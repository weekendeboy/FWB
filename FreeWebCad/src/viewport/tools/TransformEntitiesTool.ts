/**
 * SolidWorks 草圖圖元變換引擎 (Move / Rotate / Scale / Clone)
 * File: FreeWebCad/src/viewport/tools/TransformEntitiesTool.ts
 *
 * 規格說明：
 * 1. 移動 (Move Entities - B10)：
 *    - 支援選取圖元平移 (+Δx, +Δy)。
 *    - copy = false: 變更原圖元控制點。若 keepRelations = false，移除外部錨定與相交約束，防止被舊錨點拉回。
 *    - copy = true: 分配新 ID 並平移，完整復刻內部相對約束 (COINCIDENT, PARALLEL, PERPENDICULAR, EQUAL_*, DISTANCE, ANGLE 等)。
 * 2. 旋轉 (Rotate Entities - B11)：
 *    - 給定旋轉中心 C 與角度 θ (deg)。
 *    - ARC 圓心繞 C 旋轉，半徑不變，startAngle / endAngle 同步加 θ (CCW 逆時針方向保持不變，絕不翻轉)。
 *    - 旋轉非 360° 倍數時，自動解除 HORIZONTAL, VERTICAL, DISTANCE_X, DISTANCE_Y, FIXED 等絕對軸向約束。
 * 3. 縮放 (Scale Entities - B12)：
 *    - 給定基準點 B 與倍率 k (k > 1e-4)。
 *    - 各控制點等比縮放，CIRCLE / ARC / SLOT 半徑乘以 k (保護 >= 1e-4)。
 *    - 內部尺寸距離約束 (DISTANCE, DISTANCE_X, DISTANCE_Y, ARC_LENGTH) 的數值同步乘以 k，確保收斂。
 * 4. 剪貼簿與 Ctrl+拖曳複製 (B16 / A12)：
 *    - cloneEntitiesWithInternalConstraints 提供零拷貝安全克隆與內部約束拓撲完整映射。
 */

import {
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchConstraint,
  Point2D,
} from '../../types/sketch';

export interface TransformOptions {
  copy?: boolean;
  keepRelations?: boolean;
}

export interface TransformResult {
  newEntities: SketchEntity[];
  modifiedEntities: SketchEntity[];
  newConstraints: SketchConstraint[];
  modifiedConstraints?: SketchConstraint[];
  removedConstraintIds: string[];
  idMap?: Map<string, string>;
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeEntities(
  entities: Record<string, SketchEntity> | SketchEntity[]
): Record<string, SketchEntity> {
  if (Array.isArray(entities)) {
    const map: Record<string, SketchEntity> = {};
    for (const ent of entities) {
      map[ent.id] = ent;
    }
    return map;
  }
  return entities;
}

function normalizeConstraints(
  constraints: Record<string, SketchConstraint> | SketchConstraint[]
): SketchConstraint[] {
  if (Array.isArray(constraints)) {
    return constraints;
  }
  return Object.values(constraints);
}

/**
 * 旋轉二維點 P 繞中心點 center 逆時針 rad 弧度
 */
export function rotatePoint(p: Point2D, center: Point2D, rad: number): Point2D {
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  };
}

/**
 * 縮放二維點 P 繞基準點 base 倍率 k
 */
export function scalePoint(p: Point2D, base: Point2D, k: number): Point2D {
  return {
    x: base.x + k * (p.x - base.x),
    y: base.y + k * (p.y - base.y),
  };
}

/**
 * 深拷貝圖元並指派新 ID (包含座標偏移)
 */
export function cloneEntity(ent: SketchEntity, newId: string, delta: Point2D = { x: 0, y: 0 }): SketchEntity {
  switch (ent.type) {
    case 'POINT': {
      const p = ent as SketchPointEntity;
      return {
        ...p,
        id: newId,
        position: { x: p.position.x + delta.x, y: p.position.y + delta.y },
      };
    }
    case 'LINE': {
      const l = ent as SketchLineEntity;
      return {
        ...l,
        id: newId,
        start: { x: l.start.x + delta.x, y: l.start.y + delta.y },
        end: { x: l.end.x + delta.x, y: l.end.y + delta.y },
      };
    }
    case 'CIRCLE': {
      const c = ent as SketchCircleEntity;
      return {
        ...c,
        id: newId,
        center: { x: c.center.x + delta.x, y: c.center.y + delta.y },
      };
    }
    case 'ARC': {
      const a = ent as SketchArcEntity;
      return {
        ...a,
        id: newId,
        center: { x: a.center.x + delta.x, y: a.center.y + delta.y },
      };
    }
    case 'SLOT': {
      const s = ent as SketchSlotEntity;
      return {
        ...s,
        id: newId,
        center1: { x: s.center1.x + delta.x, y: s.center1.y + delta.y },
        center2: { x: s.center2.x + delta.x, y: s.center2.y + delta.y },
      };
    }
    default:
      return { ...ent, id: newId };
  }
}

import { cloneEntitiesWithInternalConstraints } from '../../utils/sketchTransformUtils';
export { cloneEntitiesWithInternalConstraints };

/**
 * 平移移動圖元 (Move Entities - B10)
 */
export function moveEntities(
  entities: Record<string, SketchEntity> | SketchEntity[],
  constraints: Record<string, SketchConstraint> | SketchConstraint[],
  selectedIds: string[],
  delta: Point2D,
  options: TransformOptions = {}
): TransformResult {
  const entityMap = normalizeEntities(entities);
  const constraintList = normalizeConstraints(constraints);
  const copy = options.copy ?? false;
  const keepRelations = options.keepRelations ?? false;

  if (copy) {
    const { newEntities, newConstraints, idMap } = cloneEntitiesWithInternalConstraints(
      entityMap,
      constraintList,
      selectedIds,
      delta
    );
    return {
      newEntities,
      modifiedEntities: [],
      newConstraints,
      removedConstraintIds: [],
      idMap,
    };
  }

  // 非複製模式：平移現有圖元控制點
  const modifiedEntities: SketchEntity[] = [];
  for (const id of selectedIds) {
    const ent = entityMap[id];
    if (!ent) continue;
    modifiedEntities.push(cloneEntity(ent, ent.id, delta));
  }

  const removedConstraintIds: string[] = [];
  if (!keepRelations) {
    const selSet = new Set(selectedIds);
    for (const c of constraintList) {
      const targetsInSel = c.targets.filter((t) => selSet.has(t.entityId));
      if (targetsInSel.length === 0) continue;

      // 若約束為 FIXED / BLOCK / LOCK，直接解除
      if (c.type === 'FIXED' || c.type === 'BLOCK' || c.type === 'LOCK') {
        removedConstraintIds.push(c.id);
        continue;
      }

      // 若為跨越外部圖元的約束 (例如選取直線端點與外部線段端點重合)，解除以防被拉回
      const targetsOutSel = c.targets.filter((t) => !selSet.has(t.entityId));
      if (targetsOutSel.length > 0) {
        removedConstraintIds.push(c.id);
      }
    }
  }

  return {
    newEntities: [],
    modifiedEntities,
    newConstraints: [],
    removedConstraintIds,
  };
}

const AXIS_TIED_TYPES: readonly string[] = [
  'HORIZONTAL',
  'VERTICAL',
  'DISTANCE_X',
  'DISTANCE_Y',
  'FIXED',
  'LOCK',
  'BLOCK',
];

/**
 * 旋轉圖元 (Rotate Entities - B11)
 */
export function rotateEntities(
  entities: Record<string, SketchEntity> | SketchEntity[],
  constraints: Record<string, SketchConstraint> | SketchConstraint[],
  selectedIds: string[],
  center: Point2D,
  angleDeg: number,
  options: TransformOptions = {}
): TransformResult {
  const entityMap = normalizeEntities(entities);
  const constraintList = normalizeConstraints(constraints);
  const copy = options.copy ?? false;

  const angleRad = (angleDeg * Math.PI) / 180;
  const normDeg = ((angleDeg % 360) + 360) % 360;
  const isZeroMod360 = normDeg < 1e-4 || Math.abs(normDeg - 360) < 1e-4;

  const rotateSingleEntity = (ent: SketchEntity, newId: string): SketchEntity => {
    switch (ent.type) {
      case 'POINT': {
        const p = ent as SketchPointEntity;
        return {
          ...p,
          id: newId,
          position: rotatePoint(p.position, center, angleRad),
        };
      }
      case 'LINE': {
        const l = ent as SketchLineEntity;
        return {
          ...l,
          id: newId,
          start: rotatePoint(l.start, center, angleRad),
          end: rotatePoint(l.end, center, angleRad),
        };
      }
      case 'CIRCLE': {
        const c = ent as SketchCircleEntity;
        return {
          ...c,
          id: newId,
          center: rotatePoint(c.center, center, angleRad),
        };
      }
      case 'ARC': {
        const a = ent as SketchArcEntity;
        return {
          ...a,
          id: newId,
          center: rotatePoint(a.center, center, angleRad),
          startAngle: a.startAngle + angleRad,
          endAngle: a.endAngle + angleRad,
        };
      }
      case 'SLOT': {
        const s = ent as SketchSlotEntity;
        return {
          ...s,
          id: newId,
          center1: rotatePoint(s.center1, center, angleRad),
          center2: rotatePoint(s.center2, center, angleRad),
        };
      }
      default:
        return { ...ent, id: newId };
    }
  };

  if (copy) {
    const newEntities: SketchEntity[] = [];
    const newConstraints: SketchConstraint[] = [];
    const idMap = new Map<string, string>();

    for (const srcId of selectedIds) {
      const ent = entityMap[srcId];
      if (!ent) continue;
      const newId = generateId(ent.type.toLowerCase());
      idMap.set(srcId, newId);
      newEntities.push(rotateSingleEntity(ent, newId));
    }

    const selSet = new Set(selectedIds);
    for (const c of constraintList) {
      if (c.targets.length === 0) continue;
      const isInternal = c.targets.every((t) => selSet.has(t.entityId));
      if (!isInternal) continue;

      // 旋轉非 360° 時，不復刻絕對軸向約束
      if (!isZeroMod360 && AXIS_TIED_TYPES.includes(c.type)) continue;

      const newConstraintId = generateId(`const-${c.type.toLowerCase()}`);
      newConstraints.push({
        ...c,
        id: newConstraintId,
        targets: c.targets.map((t) => ({
          entityId: idMap.get(t.entityId) ?? t.entityId,
          subIndex: t.subIndex,
        })),
        isActive: c.isActive ?? true,
      });
    }

    return {
      newEntities,
      modifiedEntities: [],
      newConstraints,
      removedConstraintIds: [],
      idMap,
    };
  }

  // 非複製模式
  const modifiedEntities: SketchEntity[] = [];
  for (const id of selectedIds) {
    const ent = entityMap[id];
    if (!ent) continue;
    modifiedEntities.push(rotateSingleEntity(ent, ent.id));
  }

  const removedConstraintIds: string[] = [];
  const selSet = new Set(selectedIds);
  for (const c of constraintList) {
    const targetsInSel = c.targets.filter((t) => selSet.has(t.entityId));
    if (targetsInSel.length === 0) continue;

    // 旋轉非 360° 時，移除絕對軸向約束
    if (!isZeroMod360 && AXIS_TIED_TYPES.includes(c.type)) {
      removedConstraintIds.push(c.id);
      continue;
    }

    // 移除與外部未選取圖元的拘束
    const targetsOutSel = c.targets.filter((t) => !selSet.has(t.entityId));
    if (targetsOutSel.length > 0) {
      removedConstraintIds.push(c.id);
    }
  }

  return {
    newEntities: [],
    modifiedEntities,
    newConstraints: [],
    removedConstraintIds,
  };
}

const DISTANCE_TYPES: readonly string[] = ['DISTANCE', 'DISTANCE_X', 'DISTANCE_Y', 'ARC_LENGTH'];

/**
 * 等比縮放圖元 (Scale Entities - B12)
 */
export function scaleEntities(
  entities: Record<string, SketchEntity> | SketchEntity[],
  constraints: Record<string, SketchConstraint> | SketchConstraint[],
  selectedIds: string[],
  basePoint: Point2D,
  scaleFactor: number,
  options: TransformOptions = {}
): TransformResult {
  const entityMap = normalizeEntities(entities);
  const constraintList = normalizeConstraints(constraints);
  const copy = options.copy ?? false;

  const k = Math.max(1e-4, Math.abs(scaleFactor) < 1e-4 ? 1.0 : scaleFactor);

  const scaleSingleEntity = (ent: SketchEntity, newId: string): SketchEntity => {
    switch (ent.type) {
      case 'POINT': {
        const p = ent as SketchPointEntity;
        return {
          ...p,
          id: newId,
          position: scalePoint(p.position, basePoint, k),
        };
      }
      case 'LINE': {
        const l = ent as SketchLineEntity;
        return {
          ...l,
          id: newId,
          start: scalePoint(l.start, basePoint, k),
          end: scalePoint(l.end, basePoint, k),
        };
      }
      case 'CIRCLE': {
        const c = ent as SketchCircleEntity;
        return {
          ...c,
          id: newId,
          center: scalePoint(c.center, basePoint, k),
          radius: Math.max(1e-4, c.radius * k),
        };
      }
      case 'ARC': {
        const a = ent as SketchArcEntity;
        return {
          ...a,
          id: newId,
          center: scalePoint(a.center, basePoint, k),
          radius: Math.max(1e-4, a.radius * k),
        };
      }
      case 'SLOT': {
        const s = ent as SketchSlotEntity;
        return {
          ...s,
          id: newId,
          center1: scalePoint(s.center1, basePoint, k),
          center2: scalePoint(s.center2, basePoint, k),
          radius: Math.max(1e-4, s.radius * k),
        };
      }
      default:
        return { ...ent, id: newId };
    }
  };

  if (copy) {
    const newEntities: SketchEntity[] = [];
    const newConstraints: SketchConstraint[] = [];
    const idMap = new Map<string, string>();

    for (const srcId of selectedIds) {
      const ent = entityMap[srcId];
      if (!ent) continue;
      const newId = generateId(ent.type.toLowerCase());
      idMap.set(srcId, newId);
      newEntities.push(scaleSingleEntity(ent, newId));
    }

    const selSet = new Set(selectedIds);
    for (const c of constraintList) {
      if (c.targets.length === 0) continue;
      if (c.type === 'FIXED' || c.type === 'BLOCK' || c.type === 'LOCK') continue;

      const isInternal = c.targets.every((t) => selSet.has(t.entityId));
      if (!isInternal) continue;

      const newConstraintId = generateId(`const-${c.type.toLowerCase()}`);
      const scaledValue =
        c.value != null && DISTANCE_TYPES.includes(c.type) ? c.value * k : c.value;

      newConstraints.push({
        ...c,
        id: newConstraintId,
        targets: c.targets.map((t) => ({
          entityId: idMap.get(t.entityId) ?? t.entityId,
          subIndex: t.subIndex,
        })),
        value: scaledValue,
        isActive: c.isActive ?? true,
      });
    }

    return {
      newEntities,
      modifiedEntities: [],
      newConstraints,
      removedConstraintIds: [],
      idMap,
    };
  }

  // 非複製模式
  const modifiedEntities: SketchEntity[] = [];
  for (const id of selectedIds) {
    const ent = entityMap[id];
    if (!ent) continue;
    modifiedEntities.push(scaleSingleEntity(ent, ent.id));
  }

  const modifiedConstraints: SketchConstraint[] = [];
  const removedConstraintIds: string[] = [];
  const selSet = new Set(selectedIds);

  for (const c of constraintList) {
    const targetsInSel = c.targets.filter((t) => selSet.has(t.entityId));
    if (targetsInSel.length === 0) continue;

    // 解除絕對鎖定
    if (c.type === 'FIXED' || c.type === 'BLOCK' || c.type === 'LOCK') {
      removedConstraintIds.push(c.id);
      continue;
    }

    // 解除跨外部約束
    const targetsOutSel = c.targets.filter((t) => !selSet.has(t.entityId));
    if (targetsOutSel.length > 0) {
      removedConstraintIds.push(c.id);
      continue;
    }

    // 內部尺寸約束數值等比縮放
    if (c.value != null && DISTANCE_TYPES.includes(c.type)) {
      modifiedConstraints.push({
        ...c,
        value: c.value * k,
      });
    }
  }

  return {
    newEntities: [],
    modifiedEntities,
    newConstraints: [],
    modifiedConstraints,
    removedConstraintIds,
  };
}
