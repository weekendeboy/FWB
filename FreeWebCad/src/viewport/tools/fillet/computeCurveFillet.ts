/**
 * SolidWorks Fillet 曲線過渡圓角生成器 (支援 LINE+ARC 與 ARC+ARC)
 * File: FreeWebCad/src/viewport/tools/fillet/computeCurveFillet.ts
 */

import {
  Point2D,
  SketchPointEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchConstraint,
} from '../../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../../utils/sketchGeometry';
import { intersectCircleWithCircle } from '../../../utils/curveIntersections';
import { generateId } from '../trim/splitEntity';
import {
  FilletableEntity,
  CurveIntersectionInfo,
  normalizeAngle,
  getArcSweep,
  findCurveIntersectionOrSharedEndpoint,
  migrateCornerConstraints,
} from './filletChamferMath';
import type { FilletOptions, FilletResult } from '../FilletChamferTool';

export function resolveLineFilletTrimOrExtend(
  line: SketchLineEntity,
  T: Point2D,
  cornerInfo: CurveIntersectionInfo,
  defaultEnd: 0 | 1
): { endIndex: 0 | 1; trimmedLine: SketchLineEntity } | null {
  const dx = line.end.x - line.start.x;
  const dy = line.end.y - line.start.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-8) return null;

  const t = ((T.x - line.start.x) * dx + (T.y - line.start.y) * dy) / lenSq;

  let endIndex: 0 | 1;
  if (cornerInfo.isExplicitShared) {
    endIndex = defaultEnd;
  } else if (t < -1e-4) {
    endIndex = 0; // 向 start 側延伸
  } else if (t > 1 + 1e-4) {
    endIndex = 1; // 向 end 側延伸
  } else if (cornerInfo.hasUnderlyingIntersection) {
    const d0 = Math.hypot(cornerInfo.intersection.x - line.start.x, cornerInfo.intersection.y - line.start.y);
    const d1 = Math.hypot(cornerInfo.intersection.x - line.end.x, cornerInfo.intersection.y - line.end.y);
    endIndex = d0 < d1 ? 0 : 1;
  } else {
    const d0 = Math.hypot(T.x - line.start.x, T.y - line.start.y);
    const d1 = Math.hypot(T.x - line.end.x, T.y - line.end.y);
    endIndex = d0 < d1 ? 0 : 1;
  }

  const fixedPt = endIndex === 0 ? line.end : line.start;
  const oldMovingPt = endIndex === 0 ? line.start : line.end;
  const oldVec = { x: oldMovingPt.x - fixedPt.x, y: oldMovingPt.y - fixedPt.y };
  const newVec = { x: T.x - fixedPt.x, y: T.y - fixedPt.y };

  if (Math.hypot(newVec.x, newVec.y) < 1e-3) return null;
  if (oldVec.x * newVec.x + oldVec.y * newVec.y <= 1e-4) return null;

  return {
    endIndex,
    trimmedLine: {
      ...line,
      start: endIndex === 0 ? { ...T } : { ...line.start },
      end: endIndex === 1 ? { ...T } : { ...line.end },
    },
  };
}

/**
 * 依據候選切點判定圓弧應修剪或延伸之端點，並重算起訖弧角
 */
export function resolveArcFilletTrimOrExtend(
  arc: SketchArcEntity,
  T: Point2D,
  cornerInfo: CurveIntersectionInfo,
  defaultEnd: 0 | 1
): { endIndex: 0 | 1; trimmedArc: SketchArcEntity } | null {
  const angT = normalizeAngle(Math.atan2(T.y - arc.center.y, T.x - arc.center.x));
  const normStart = normalizeAngle(arc.startAngle);
  const sweep = getArcSweep(arc);
  const normEnd = normalizeAngle(normStart + sweep);
  const diffFromStart = normalizeAngle(angT - normStart);
  const onArc = diffFromStart <= sweep + 1e-4;

  let endIndex: 0 | 1;
  if (cornerInfo.isExplicitShared) {
    endIndex = defaultEnd;
  } else if (onArc) {
    if (cornerInfo.hasUnderlyingIntersection) {
      const sp = arcStartPoint(arc);
      const ep = arcEndPoint(arc);
      const d0 = Math.hypot(cornerInfo.intersection.x - sp.x, cornerInfo.intersection.y - sp.y);
      const d1 = Math.hypot(cornerInfo.intersection.x - ep.x, cornerInfo.intersection.y - ep.y);
      endIndex = d0 < d1 ? 0 : 1;
    } else {
      endIndex = diffFromStart < sweep - diffFromStart ? 0 : 1;
    }
  } else {
    // T 在現有圓弧外部：選擇延伸角度較小的一端延伸至 angT
    const extStart = normalizeAngle(normStart - angT);
    const extEnd = normalizeAngle(angT - normEnd);
    endIndex = extStart < extEnd ? 0 : 1;
  }

  let newStartAngle: number;
  let newEndAngle: number;
  let newSweep: number;

  if (endIndex === 0) {
    newStartAngle = angT;
    newSweep = normalizeAngle(normEnd - angT);
    newEndAngle = newStartAngle + newSweep;
  } else {
    newStartAngle = normStart;
    newSweep = normalizeAngle(angT - normStart);
    newEndAngle = newStartAngle + newSweep;
  }

  if (newSweep < 1e-3 || newSweep > 2 * Math.PI - 1e-3) return null;
  if (!onArc && newSweep - sweep > Math.PI + 1e-3) return null;

  return {
    endIndex,
    trimmedArc: {
      ...arc,
      startAngle: newStartAngle,
      endAngle: newEndAngle,
    },
  };
}

/**
 * 計算曲線過渡圓角 (支援 LINE+ARC 與 ARC+ARC，含虛擬延伸與分離雙弧過渡) (P1-03 / DEF-09)
 */
export function computeCurveFillet(
  entity1: FilletableEntity,
  entity2: FilletableEntity,
  radius: number,
  existingConstraints: Record<string, SketchConstraint> = {},
  options?: FilletOptions
): FilletResult | null {
  if (radius <= 1e-4) return null;

  const cornerInfo = findCurveIntersectionOrSharedEndpoint(entity1, entity2, options?.hintPoint);
  if (!cornerInfo) return null;

  const P = cornerInfo.intersection;
  const candidateCenters: Point2D[] = [];

  const getArcOffsetRadii = (arc: SketchArcEntity | SketchCircleEntity): number[] => {
    const list = [arc.radius + radius];
    if (arc.radius > radius + 1e-4) list.push(arc.radius - radius);
    else if (radius > arc.radius + 1e-4) list.push(radius - arc.radius);
    return list;
  };

  if (
    (entity1.type === 'LINE' && (entity2.type === 'ARC' || entity2.type === 'CIRCLE')) ||
    ((entity1.type === 'ARC' || entity1.type === 'CIRCLE') && entity2.type === 'LINE')
  ) {
    const lineEnt = entity1.type === 'LINE' ? entity1 : (entity2 as SketchLineEntity);
    const arcEnt =
      entity1.type === 'ARC' || entity1.type === 'CIRCLE'
        ? entity1
        : (entity2 as SketchArcEntity | SketchCircleEntity);

    const dx = lineEnt.end.x - lineEnt.start.x;
    const dy = lineEnt.end.y - lineEnt.start.y;
    const dirLen = Math.hypot(dx, dy);
    if (dirLen < 1e-6) return null;

    const uDir = { x: dx / dirLen, y: dy / dirLen };
    const nLine = { x: -uDir.y, y: uDir.x };
    const lineOffsets = [
      { pt: { x: lineEnt.start.x + radius * nLine.x, y: lineEnt.start.y + radius * nLine.y } },
      { pt: { x: lineEnt.start.x - radius * nLine.x, y: lineEnt.start.y - radius * nLine.y } },
    ];
    const arcRadii = getArcOffsetRadii(arcEnt);

    for (const lo of lineOffsets) {
      for (const rc of arcRadii) {
        const Q = { x: lo.pt.x - arcEnt.center.x, y: lo.pt.y - arcEnt.center.y };
        const b = 2 * (Q.x * uDir.x + Q.y * uDir.y);
        const c = Q.x * Q.x + Q.y * Q.y - rc * rc;
        const disc = b * b - 4 * c;
        if (disc >= -1e-4) {
          const sqrtD = Math.sqrt(Math.max(0, disc));
          for (const sign of [-1, 1]) {
            const t = (-b + sign * sqrtD) / 2;
            candidateCenters.push({
              x: lo.pt.x + t * uDir.x,
              y: lo.pt.y + t * uDir.y,
            });
          }
        }
      }
    }
  } else if (
    (entity1.type === 'ARC' || entity1.type === 'CIRCLE') &&
    (entity2.type === 'ARC' || entity2.type === 'CIRCLE')
  ) {
    const arc1 = entity1 as SketchArcEntity | SketchCircleEntity;
    const arc2 = entity2 as SketchArcEntity | SketchCircleEntity;
    const r1List = getArcOffsetRadii(arc1);
    const r2List = getArcOffsetRadii(arc2);

    for (const r1 of r1List) {
      for (const r2 of r2List) {
        const pts = intersectCircleWithCircle(arc1.center, r1, arc2.center, r2);
        for (const pt of pts) candidateCenters.push(pt);
      }
    }
  }

  let bestCandidate: {
    center: Point2D;
    T1: Point2D;
    T2: Point2D;
    startAngle: number;
    endAngle: number;
    arcStartIsT1: boolean;
    trimmed1: SketchLineEntity | SketchArcEntity | null;
    trimmed2: SketchLineEntity | SketchArcEntity | null;
    e1End: 0 | 1;
    e2End: 0 | 1;
    score: number;
  } | null = null;

  const refTarget = options?.hintPoint ?? P;

  for (const cand of candidateCenters) {
    let T1: Point2D;
    if (entity1.type === 'LINE') {
      const vx = entity1.end.x - entity1.start.x;
      const vy = entity1.end.y - entity1.start.y;
      const lenSq = vx * vx + vy * vy;
      if (lenSq < 1e-8) continue;
      const t = ((cand.x - entity1.start.x) * vx + (cand.y - entity1.start.y) * vy) / lenSq;
      T1 = { x: entity1.start.x + t * vx, y: entity1.start.y + t * vy };
    } else {
      const d1 = Math.hypot(cand.x - entity1.center.x, cand.y - entity1.center.y);
      if (d1 < 1e-6) continue;
      T1 = {
        x: entity1.center.x + (entity1.radius * (cand.x - entity1.center.x)) / d1,
        y: entity1.center.y + (entity1.radius * (cand.y - entity1.center.y)) / d1,
      };
    }
    if (Math.abs(Math.hypot(T1.x - cand.x, T1.y - cand.y) - radius) > 1e-2) continue;

    let T2: Point2D;
    if (entity2.type === 'LINE') {
      const vx = entity2.end.x - entity2.start.x;
      const vy = entity2.end.y - entity2.start.y;
      const lenSq = vx * vx + vy * vy;
      if (lenSq < 1e-8) continue;
      const t = ((cand.x - entity2.start.x) * vx + (cand.y - entity2.start.y) * vy) / lenSq;
      T2 = { x: entity2.start.x + t * vx, y: entity2.start.y + t * vy };
    } else {
      const d2 = Math.hypot(cand.x - entity2.center.x, cand.y - entity2.center.y);
      if (d2 < 1e-6) continue;
      T2 = {
        x: entity2.center.x + (entity2.radius * (cand.x - entity2.center.x)) / d2,
        y: entity2.center.y + (entity2.radius * (cand.y - entity2.center.y)) / d2,
      };
    }
    if (Math.abs(Math.hypot(T2.x - cand.x, T2.y - cand.y) - radius) > 1e-2) continue;

    if (Math.hypot(T1.x - T2.x, T1.y - T2.y) < 1e-3) continue;

    const resolved1 =
      entity1.type === 'CIRCLE'
        ? null
        : entity1.type === 'LINE'
          ? resolveLineFilletTrimOrExtend(entity1, T1, cornerInfo, cornerInfo.e1End)
          : resolveArcFilletTrimOrExtend(entity1, T1, cornerInfo, cornerInfo.e1End);
    if (entity1.type !== 'CIRCLE' && !resolved1) continue;

    const resolved2 =
      entity2.type === 'CIRCLE'
        ? null
        : entity2.type === 'LINE'
          ? resolveLineFilletTrimOrExtend(entity2, T2, cornerInfo, cornerInfo.e2End)
          : resolveArcFilletTrimOrExtend(entity2, T2, cornerInfo, cornerInfo.e2End);
    if (entity2.type !== 'CIRCLE' && !resolved2) continue;

    const normA1 = normalizeAngle(Math.atan2(T1.y - cand.y, T1.x - cand.x));
    const normA2 = normalizeAngle(Math.atan2(T2.y - cand.y, T2.x - cand.x));

    const sweep1 = normalizeAngle(normA2 - normA1) || 2 * Math.PI;
    const mid1 = {
      x: cand.x + radius * Math.cos(normA1 + sweep1 / 2),
      y: cand.y + radius * Math.sin(normA1 + sweep1 / 2),
    };

    const sweep2 = normalizeAngle(normA1 - normA2) || 2 * Math.PI;
    const mid2 = {
      x: cand.x + radius * Math.cos(normA2 + sweep2 / 2),
      y: cand.y + radius * Math.sin(normA2 + sweep2 / 2),
    };

    let arcStartAngle: number;
    let arcEndAngle: number;
    let arcStartIsT1: boolean;
    let activeSweep: number;
    let activeMid: Point2D;

    if (cornerInfo.isExplicitShared || cornerInfo.hasUnderlyingIntersection) {
      const distMid1ToP = Math.hypot(mid1.x - P.x, mid1.y - P.y);
      const distMid2ToP = Math.hypot(mid2.x - P.x, mid2.y - P.y);
      if (distMid1ToP < distMid2ToP) {
        arcStartAngle = normA1;
        arcEndAngle = normA1 + sweep1;
        arcStartIsT1 = true;
        activeSweep = sweep1;
        activeMid = mid1;
      } else {
        arcStartAngle = normA2;
        arcEndAngle = normA2 + sweep2;
        arcStartIsT1 = false;
        activeSweep = sweep2;
        activeMid = mid2;
      }
      if (activeSweep >= Math.PI - 1e-4) continue;
    } else {
      // 分離雙曲線：取劣弧 (< π) 進行平滑過渡
      if (sweep1 <= sweep2) {
        arcStartAngle = normA1;
        arcEndAngle = normA1 + sweep1;
        arcStartIsT1 = true;
        activeSweep = sweep1;
        activeMid = mid1;
      } else {
        arcStartAngle = normA2;
        arcEndAngle = normA2 + sweep2;
        arcStartIsT1 = false;
        activeSweep = sweep2;
        activeMid = mid2;
      }
      if (activeSweep < 1e-3 || activeSweep > Math.PI + 1e-4) continue;
    }

    const isPointOnTrimTarget = (ent: FilletableEntity, pt: Point2D): boolean => {
      if (ent.type === 'CIRCLE') return true;
      if (ent.type === 'LINE') {
        const vx = ent.end.x - ent.start.x;
        const vy = ent.end.y - ent.start.y;
        const lSq = vx * vx + vy * vy;
        if (lSq < 1e-8) return false;
        const t = ((pt.x - ent.start.x) * vx + (pt.y - ent.start.y) * vy) / lSq;
        return t >= -1e-4 && t <= 1 + 1e-4;
      }
      const ang = normalizeAngle(Math.atan2(pt.y - ent.center.y, pt.x - ent.center.x));
      const ns = normalizeAngle(ent.startAngle);
      const sw = getArcSweep(ent);
      return normalizeAngle(ang - ns) <= sw + 1e-4;
    };

    const hasCorner = cornerInfo.isExplicitShared || cornerInfo.hasUnderlyingIntersection;
    const onEntityPenalty =
      hasCorner
        ? (isPointOnTrimTarget(entity1, T1) ? 0 : 1000) +
          (isPointOnTrimTarget(entity2, T2) ? 0 : 1000)
        : 0;

    const baseScore = options?.hintPoint
      ? Math.hypot(activeMid.x - refTarget.x, activeMid.y - refTarget.y) +
        0.25 * (Math.hypot(T1.x - refTarget.x, T1.y - refTarget.y) + Math.hypot(T2.x - refTarget.x, T2.y - refTarget.y))
      : Math.hypot(T1.x - P.x, T1.y - P.y) + Math.hypot(T2.x - P.x, T2.y - P.y);
    const score = baseScore + onEntityPenalty;

    if (!bestCandidate || score < bestCandidate.score) {
      bestCandidate = {
        center: cand,
        T1,
        T2,
        startAngle: arcStartAngle,
        endAngle: arcEndAngle,
        arcStartIsT1,
        trimmed1: !resolved1
          ? null
          : 'trimmedLine' in resolved1
            ? resolved1.trimmedLine
            : resolved1.trimmedArc,
        trimmed2: !resolved2
          ? null
          : 'trimmedLine' in resolved2
            ? resolved2.trimmedLine
            : resolved2.trimmedArc,
        e1End: resolved1 ? resolved1.endIndex : 0,
        e2End: resolved2 ? resolved2.endIndex : 0,
        score,
      };
    }
  }

  if (!bestCandidate) return null;

  const { center, T1, T2, startAngle, endAngle, arcStartIsT1, trimmed1, trimmed2, e1End, e2End } =
    bestCandidate;

  const arcId = generateId('fillet-arc');
  const newArc: SketchArcEntity = {
    id: arcId,
    type: 'ARC',
    center,
    radius,
    startAngle,
    endAngle,
    isConstruction: false,
  };

  const arcT1SubIndex = arcStartIsT1 ? 0 : 1;
  const arcT2SubIndex = arcStartIsT1 ? 1 : 0;

  const newConstraints: SketchConstraint[] = [
    entity1.type === 'CIRCLE'
      ? {
          id: generateId('c-fillet-oncirc1'),
          type: 'POINT_ON_CURVE',
          targets: [
            { entityId: arcId, subIndex: arcT1SubIndex },
            { entityId: entity1.id, subIndex: -1 },
          ],
          isDriving: true,
        }
      : {
          id: generateId('c-fillet-coinc1'),
          type: 'COINCIDENT',
          targets: [
            { entityId: arcId, subIndex: arcT1SubIndex },
            { entityId: entity1.id, subIndex: e1End },
          ],
          isDriving: true,
        },
    entity2.type === 'CIRCLE'
      ? {
          id: generateId('c-fillet-oncirc2'),
          type: 'POINT_ON_CURVE',
          targets: [
            { entityId: arcId, subIndex: arcT2SubIndex },
            { entityId: entity2.id, subIndex: -1 },
          ],
          isDriving: true,
        }
      : {
          id: generateId('c-fillet-coinc2'),
          type: 'COINCIDENT',
          targets: [
            { entityId: arcId, subIndex: arcT2SubIndex },
            { entityId: entity2.id, subIndex: e2End },
          ],
          isDriving: true,
        },
    {
      id: generateId('c-fillet-tan1'),
      type: 'TANGENT',
      targets: [
        { entityId: arcId, subIndex: -1 },
        { entityId: entity1.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: generateId('c-fillet-tan2'),
      type: 'TANGENT',
      targets: [
        { entityId: arcId, subIndex: -1 },
        { entityId: entity2.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: generateId('c-fillet-rad'),
      type: 'DISTANCE',
      targets: [{ entityId: arcId, subIndex: -1 }],
      value: radius,
      isDriving: true,
    },
  ];

  let virtualCornerPoint: SketchPointEntity | undefined;
  if (
    options?.preserveCorner &&
    entity1.type !== 'CIRCLE' &&
    entity2.type !== 'CIRCLE' &&
    (cornerInfo.isExplicitShared || cornerInfo.hasUnderlyingIntersection)
  ) {
    virtualCornerPoint = {
      id: generateId('pt-corner'),
      type: 'POINT',
      position: { x: P.x, y: P.y },
      isConstruction: true,
    };
    newConstraints.push(
      {
        id: generateId('c-fillet-poc1'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: virtualCornerPoint.id, subIndex: 0 },
          { entityId: entity1.id, subIndex: -1 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-fillet-poc2'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: virtualCornerPoint.id, subIndex: 0 },
          { entityId: entity2.id, subIndex: -1 },
        ],
        isDriving: true,
      }
    );
  }

  const migratedConstraints = migrateCornerConstraints(
    entity1,
    entity2,
    e1End,
    e2End,
    T1,
    T2,
    existingConstraints,
    virtualCornerPoint
  );

  const trimmedEntities = [trimmed1, trimmed2].filter(
    (e): e is SketchLineEntity | SketchArcEntity => e !== null
  );

  return {
    newArc,
    trimmedLines: trimmedEntities.filter((e): e is SketchLineEntity => e.type === 'LINE'),
    trimmedEntities,
    newConstraints,
    migratedConstraints,
    virtualCornerPoint,
  };
}
