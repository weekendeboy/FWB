/**
 * 草圖曲線端點縫合與合併工具 (Sketch Join Curves / Coincident Stitching)
 * File: FreeWebCad/src/utils/sketchJoinCurves.ts
 *
 * 職責：
 * 1. 自動搜尋兩圖元或兩目標最近端點，計算間距是否在最大容差 (maxGap) 內。
 * 2. 建立端點間的 COINCIDENT 幾何約束，或將兩共線直線 (Collinear Lines) 融合成單一長直線。
 * 3. 獨立純幾何演算法模組，供 Viewport 工具與自動修復管線呼叫。
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchPointEntity,
  SketchConstraint,
  ConstraintTarget,
  Point2D,
} from '../types/sketch';
import { arcStartPoint, arcEndPoint } from './sketchGeometry';

export interface JoinCurvesOptions {
  maxGap?: number;
  mergeCollinear?: boolean;
}

export interface JoinCurvesResult {
  success: boolean;
  modifiedEntities: SketchEntity[];
  newConstraints: SketchConstraint[];
  mergedEntity?: SketchEntity;
  removedEntityIds?: string[];
  error?: string;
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

export function getEndpointCoord(ent: SketchEntity, subIndex: number): Point2D | null {
  if (ent.type === 'LINE') {
    const l = ent as SketchLineEntity;
    return subIndex === 0 ? l.start : l.end;
  }
  if (ent.type === 'ARC') {
    const a = ent as SketchArcEntity;
    return subIndex === 0 ? arcStartPoint(a) : arcEndPoint(a);
  }
  if (ent.type === 'POINT') {
    return (ent as SketchPointEntity).position;
  }
  return null;
}

function findClosestEndpoints(
  ent1: SketchEntity,
  ent2: SketchEntity
): { t1: ConstraintTarget; t2: ConstraintTarget } | null {
  const subs1 = ent1.type === 'POINT' ? [0] : [0, 1];
  const subs2 = ent2.type === 'POINT' ? [0] : [0, 1];

  let minDist = Infinity;
  let best: { t1: ConstraintTarget; t2: ConstraintTarget } | null = null;

  for (const s1 of subs1) {
    const p1 = getEndpointCoord(ent1, s1);
    if (!p1) continue;
    for (const s2 of subs2) {
      const p2 = getEndpointCoord(ent2, s2);
      if (!p2) continue;
      const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      if (d < minDist) {
        minDist = d;
        best = {
          t1: { entityId: ent1.id, subIndex: s1 },
          t2: { entityId: ent2.id, subIndex: s2 },
        };
      }
    }
  }

  return best;
}

function findClosestSubIndex(ent: SketchEntity, refPt: Point2D): number {
  if (ent.type === 'POINT') return 0;
  const p0 = getEndpointCoord(ent, 0);
  const p1 = getEndpointCoord(ent, 1);
  if (!p0 && !p1) return 0;
  if (!p0) return 1;
  if (!p1) return 0;
  const d0 = Math.hypot(p0.x - refPt.x, p0.y - refPt.y);
  const d1 = Math.hypot(p1.x - refPt.x, p1.y - refPt.y);
  return d0 <= d1 ? 0 : 1;
}

function applyEndpointCoord(ent: SketchEntity, subIndex: number, newCoord: Point2D): SketchEntity {
  if (ent.type === 'LINE') {
    const l = ent as SketchLineEntity;
    return {
      ...l,
      start: subIndex === 0 ? { ...newCoord } : { ...l.start },
      end: subIndex === 1 ? { ...newCoord } : { ...l.end },
    };
  }
  if (ent.type === 'ARC') {
    const a = ent as SketchArcEntity;
    const ang = Math.atan2(newCoord.y - a.center.y, newCoord.x - a.center.x);
    return {
      ...a,
      startAngle: subIndex === 0 ? ang : a.startAngle,
      endAngle: subIndex === 1 ? ang : a.endAngle,
    };
  }
  if (ent.type === 'POINT') {
    const p = ent as SketchPointEntity;
    return {
      ...p,
      position: { ...newCoord },
    };
  }
  return ent;
}

function checkLinesCollinear(l1: SketchLineEntity, l2: SketchLineEntity): boolean {
  const dx1 = l1.end.x - l1.start.x;
  const dy1 = l1.end.y - l1.start.y;
  const len1 = Math.hypot(dx1, dy1);

  const dx2 = l2.end.x - l2.start.x;
  const dy2 = l2.end.y - l2.start.y;
  const len2 = Math.hypot(dx2, dy2);

  if (len1 < 1e-6 || len2 < 1e-6) return false;

  const cross = Math.abs((dx1 * dy2 - dy1 * dx2) / (len1 * len2));
  return cross < 1e-3;
}

function mergeLines(
  l1: SketchLineEntity,
  l2: SketchLineEntity,
  sub1: number,
  sub2: number
): SketchLineEntity {
  const otherEnd1 = sub1 === 0 ? l1.end : l1.start;
  const otherEnd2 = sub2 === 0 ? l2.end : l2.start;

  return {
    id: generateId('line'),
    type: 'LINE',
    isConstruction: l1.isConstruction && l2.isConstruction,
    start: { ...otherEnd1 },
    end: { ...otherEnd2 },
  };
}

/**
 * 自動搜尋兩圖元或兩目標最近端點並建立 COINCIDENT 約束
 */
export function joinCurveEndpoints(
  entities: Record<string, SketchEntity> | SketchEntity[],
  constraints: Record<string, SketchConstraint> | SketchConstraint[],
  targetsOrEntityIds: string[] | ConstraintTarget[],
  options: JoinCurvesOptions = {}
): JoinCurvesResult {
  const entityMap = normalizeEntities(entities);
  const constraintList = normalizeConstraints(constraints);
  const maxGap = options.maxGap ?? 5.0;

  if (targetsOrEntityIds.length < 2) {
    return {
      success: false,
      modifiedEntities: [],
      newConstraints: [],
      error: '至少需要選取 2 個圖元或 2 個端點以執行端點縫合',
    };
  }

  let t1: ConstraintTarget;
  let t2: ConstraintTarget;

  const first = targetsOrEntityIds[0];
  const second = targetsOrEntityIds[1];

  if (typeof first === 'object' && typeof second === 'object' && 'entityId' in first && 'entityId' in second) {
    const target1 = first as ConstraintTarget;
    const target2 = second as ConstraintTarget;

    const ent1 = entityMap[target1.entityId];
    const ent2 = entityMap[target2.entityId];
    if (!ent1 || !ent2) {
      return { success: false, modifiedEntities: [], newConstraints: [], error: '找不到指定的目標圖元' };
    }

    if (target1.subIndex !== 0 && target1.subIndex !== 1) {
      const best = findClosestEndpoints(ent1, ent2);
      if (!best) return { success: false, modifiedEntities: [], newConstraints: [], error: '圖元不具備可縫合之開放端點' };
      t1 = best.t1;
      t2 = best.t2;
    } else if (target2.subIndex !== 0 && target2.subIndex !== 1) {
      const p1 = getEndpointCoord(ent1, target1.subIndex);
      if (!p1) return { success: false, modifiedEntities: [], newConstraints: [], error: '端點 1 無效' };
      const sub2 = findClosestSubIndex(ent2, p1);
      t1 = target1;
      t2 = { entityId: target2.entityId, subIndex: sub2 };
    } else {
      t1 = target1;
      t2 = target2;
    }
  } else if (typeof first === 'string' && typeof second === 'string') {
    const ent1 = entityMap[first];
    const ent2 = entityMap[second];
    if (!ent1 || !ent2) {
      return { success: false, modifiedEntities: [], newConstraints: [], error: '找不到指定的圖元' };
    }
    const best = findClosestEndpoints(ent1, ent2);
    if (!best) {
      return { success: false, modifiedEntities: [], newConstraints: [], error: '圖元不具備可縫合之開放端點' };
    }
    t1 = best.t1;
    t2 = best.t2;
  } else {
    return { success: false, modifiedEntities: [], newConstraints: [], error: '無效的選取參照' };
  }

  const ent1 = entityMap[t1.entityId];
  const ent2 = entityMap[t2.entityId];
  if (!ent1 || !ent2) {
    return { success: false, modifiedEntities: [], newConstraints: [], error: '圖元無效' };
  }

  const p1 = getEndpointCoord(ent1, t1.subIndex ?? 0);
  const p2 = getEndpointCoord(ent2, t2.subIndex ?? 0);
  if (!p1 || !p2) {
    return { success: false, modifiedEntities: [], newConstraints: [], error: '無法讀取端點座標' };
  }

  const gap = Math.hypot(p1.x - p2.x, p1.y - p2.y);
  if (gap > maxGap) {
    return {
      success: false,
      modifiedEntities: [],
      newConstraints: [],
      error: `端點間距 (${gap.toFixed(3)} mm) 超過最大縫合容差 (${maxGap} mm)`,
    };
  }

  if (options.mergeCollinear && ent1.type === 'LINE' && ent2.type === 'LINE') {
    const l1 = ent1 as SketchLineEntity;
    const l2 = ent2 as SketchLineEntity;
    const collinear = checkLinesCollinear(l1, l2);
    if (collinear) {
      const mergedLine = mergeLines(l1, l2, t1.subIndex ?? 0, t2.subIndex ?? 0);
      return {
        success: true,
        modifiedEntities: [],
        newConstraints: [],
        mergedEntity: mergedLine,
        removedEntityIds: [l1.id, l2.id],
      };
    }
  }

  const mid: Point2D = {
    x: (p1.x + p2.x) / 2,
    y: (p1.y + p2.y) / 2,
  };

  const modifiedEntities: SketchEntity[] = [];
  const newEnt1 = applyEndpointCoord(ent1, t1.subIndex ?? 0, mid);
  modifiedEntities.push(newEnt1);
  const newEnt2 = applyEndpointCoord(ent2, t2.subIndex ?? 0, mid);
  modifiedEntities.push(newEnt2);

  const alreadyCoincident = constraintList.some(
    (c) =>
      c.type === 'COINCIDENT' &&
      c.targets.length === 2 &&
      ((c.targets[0].entityId === t1.entityId &&
        c.targets[0].subIndex === t1.subIndex &&
        c.targets[1].entityId === t2.entityId &&
        c.targets[1].subIndex === t2.subIndex) ||
        (c.targets[0].entityId === t2.entityId &&
          c.targets[0].subIndex === t2.subIndex &&
          c.targets[1].entityId === t1.entityId &&
          c.targets[1].subIndex === t1.subIndex))
  );

  const newConstraints: SketchConstraint[] = [];
  if (!alreadyCoincident) {
    newConstraints.push({
      id: generateId('const-coincident'),
      type: 'COINCIDENT',
      targets: [
        { entityId: t1.entityId, subIndex: t1.subIndex },
        { entityId: t2.entityId, subIndex: t2.subIndex },
      ],
      isDriving: true,
      isActive: true,
    });
  }

  return {
    success: true,
    modifiedEntities,
    newConstraints,
  };
}
