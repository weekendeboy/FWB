/**
 * SolidWorks 草圖圖元幾何變換與拓撲運算工具庫 (門面與基礎變換核心)
 * File: FreeWebCad/src/utils/sketchTransformUtils.ts
 *
 * 職責：
 * 1. 提供 2D 圖元平移、旋轉、縮放與內部約束映射克隆 (cloneEntitiesWithInternalConstraints)。
 * 2. 統一向後相容導出子模組：
 *    - sketchJoinCurves: 曲線端點自動縫合與合併
 *    - sketchProjection: 3D 邊線提取與外部草圖正交投影
 *    - sketchDiagnostics: 6 大 2D 拓撲即時診斷與成面預檢
 *    - sketchAutoHeal: 四階段拓撲自動癒合與微隙補齊
 *
 * 嚴格架構邊界：本模組為純演算法/資料轉換工具庫，嚴禁引入上層 Viewport/Three.js 或 Store 實體。
 */

import type {
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchBSplineEntity,
  SketchConstraint,
  Point2D,
} from '../types/sketch';

// ============================================================================
// 基礎工具函式
// ============================================================================

export function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeEntities(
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

export function normalizeConstraints(
  constraints: Record<string, SketchConstraint> | SketchConstraint[]
): SketchConstraint[] {
  if (Array.isArray(constraints)) {
    return constraints;
  }
  return Object.values(constraints);
}

// ============================================================================
// 1. 圖元克隆與內部約束拓撲映射 (Clone Entities with Internal Constraints)
// ============================================================================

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
export function cloneEntity(
  ent: SketchEntity,
  newId: string,
  delta: Point2D = { x: 0, y: 0 }
): SketchEntity {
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
    case 'ELLIPSE': {
      const el = ent as SketchEllipseEntity;
      return {
        ...el,
        id: newId,
        center: { x: el.center.x + delta.x, y: el.center.y + delta.y },
      };
    }
    case 'ARC_OF_ELLIPSE': {
      const elArc = ent as SketchArcOfEllipseEntity;
      return {
        ...elArc,
        id: newId,
        center: { x: elArc.center.x + delta.x, y: elArc.center.y + delta.y },
      };
    }
    case 'HYPERBOLA': {
      const hyp = ent as SketchHyperbolaEntity;
      return {
        ...hyp,
        id: newId,
        center: { x: hyp.center.x + delta.x, y: hyp.center.y + delta.y },
      };
    }
    case 'ARC_OF_HYPERBOLA': {
      const hypArc = ent as SketchArcOfHyperbolaEntity;
      return {
        ...hypArc,
        id: newId,
        center: { x: hypArc.center.x + delta.x, y: hypArc.center.y + delta.y },
      };
    }
    case 'PARABOLA': {
      const par = ent as SketchParabolaEntity;
      return {
        ...par,
        id: newId,
        vertex: { x: par.vertex.x + delta.x, y: par.vertex.y + delta.y },
      };
    }
    case 'ARC_OF_PARABOLA': {
      const parArc = ent as SketchArcOfParabolaEntity;
      return {
        ...parArc,
        id: newId,
        vertex: { x: parArc.vertex.x + delta.x, y: parArc.vertex.y + delta.y },
      };
    }
    case 'BSPLINE': {
      const bsp = ent as SketchBSplineEntity;
      return {
        ...bsp,
        id: newId,
        poles: bsp.poles.map((p) => ({ x: p.x + delta.x, y: p.y + delta.y })),
      };
    }
    default: {
      const _exhaustive: never = ent;
      return _exhaustive;
    }
  }
}

/**
 * 克隆指定的圖元集合及其內部的全部相對約束，並映射新 ID (供剪貼簿與 Ctrl+Drag 共用)
 */
export function cloneEntitiesWithInternalConstraints(
  entities: Record<string, SketchEntity> | SketchEntity[],
  constraints: Record<string, SketchConstraint> | SketchConstraint[],
  sourceIds: string[],
  delta: Point2D = { x: 0, y: 0 }
): {
  newEntities: SketchEntity[];
  newConstraints: SketchConstraint[];
  idMap: Map<string, string>;
} {
  const entityMap = normalizeEntities(entities);
  const constraintList = normalizeConstraints(constraints);

  const newEntities: SketchEntity[] = [];
  const newConstraints: SketchConstraint[] = [];
  const idMap = new Map<string, string>();

  // 1. 生成新圖元並建立舊 ID ⇄ 新 ID 映射
  for (const srcId of sourceIds) {
    const ent = entityMap[srcId];
    if (!ent) continue;
    const newId = generateId(ent.type.toLowerCase());
    idMap.set(srcId, newId);
    newEntities.push(cloneEntity(ent, newId, delta));
  }

  // 2. 篩選所有 target 皆在 sourceIds 內部的約束並重映射 ID
  const sourceIdSet = new Set(sourceIds);
  for (const c of constraintList) {
    if (c.targets.length === 0) continue;
    // 排除絕對錨定約束
    if (c.type === 'FIXED' || c.type === 'BLOCK' || c.type === 'LOCK') continue;

    const isInternal = c.targets.every((t) => sourceIdSet.has(t.entityId));
    if (isInternal) {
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
  }

  return { newEntities, newConstraints, idMap };
}

// ============================================================================
// 向後相容 Re-export 導出層 (確保既有模組與測試 100% 零修改零退化)
// ============================================================================

// 1. 曲線端點縫合
export {
  joinCurveEndpoints,
  getEndpointCoord,
  type JoinCurvesOptions,
  type JoinCurvesResult,
} from './sketchJoinCurves';

// 2. 3D 邊線提取與外部投影
export {
  arePointsCollinear,
  fitCircleOrArc,
  convertSingle3DEdgeToSketch,
  convert3DEdgesToSketch,
  projectOtherSketchEntitiesToPlane,
  type Edge3DData,
} from './sketchProjection';

// 3. 2D 拓撲即時診斷
export {
  computeSketchDiagnostics,
  DIAGNOSTIC_TOLERANCE,
} from './sketchDiagnostics';

// 4. 四階段自動癒合
export {
  findMissingCoincidences,
  autoRepairMissingCoincidences,
  autoHealSketchTopology,
  type MissingCoincidencePair,
  type AutoRepairMissingCoincidencesResult,
  type AutoHealTopologyOptions,
  type AutoHealTopologySummary,
  type AutoHealTopologyResult,
} from './sketchAutoHeal';
