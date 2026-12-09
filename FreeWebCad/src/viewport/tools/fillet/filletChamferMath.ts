/**
 * SolidWorks Fillet & Chamfer 幾何求交、端點匹配與角隅約束無損遷移
 * File: FreeWebCad/src/viewport/tools/fillet/filletChamferMath.ts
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
import {
  intersectSegmentWithCircle,
  intersectCircleWithCircle,
} from '../../../utils/curveIntersections';

export type FilletableEntity = SketchLineEntity | SketchArcEntity | SketchCircleEntity;

export const EPSILON = 1e-4;

export function normalizeAngle(a: number): number {
  return ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
}

export function getArcSweep(arc: SketchArcEntity): number {
  const s = normalizeAngle(arc.endAngle - arc.startAngle);
  return s < 1e-6 ? 2 * Math.PI : s;
}

export function isPointOnArc(pt: Point2D, arc: SketchArcEntity): boolean {
  const ang = normalizeAngle(Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x));
  const normStart = normalizeAngle(arc.startAngle);
  const sweep = getArcSweep(arc);
  const diff = normalizeAngle(ang - normStart);
  return diff <= sweep + 1e-4;
}

/**
 * 無限長直線與整圓求交點
 */
export function intersectInfiniteLineWithCircle(
  p1: Point2D,
  p2: Point2D,
  center: Point2D,
  radius: number
): Point2D[] {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return [];
  const ux = dx / len;
  const uy = dy / len;
  const fx = p1.x - center.x;
  const fy = p1.y - center.y;
  const b = 2 * (fx * ux + fy * uy);
  const c = fx * fx + fy * fy - radius * radius;
  const disc = b * b - 4 * c;
  if (disc < -1e-4) return [];
  const sqrtD = Math.sqrt(Math.max(0, disc));
  const t1 = (-b - sqrtD) / 2;
  const t2 = (-b + sqrtD) / 2;
  const pts: Point2D[] = [{ x: p1.x + t1 * ux, y: p1.y + t1 * uy }];
  if (Math.abs(t2 - t1) > 1e-6) {
    pts.push({ x: p1.x + t2 * ux, y: p1.y + t2 * uy });
  }
  return pts;
}

export interface CurveIntersectionInfo {
  intersection: Point2D;
  l1End: 0 | 1;
  l2End: 0 | 1;
  e1End: 0 | 1;
  e2End: 0 | 1;
  isExplicitShared: boolean;
  hasUnderlyingIntersection?: boolean;
}

/**
 * 尋找兩線的共用交點或幾何交點
 */
export function findIntersectionOrSharedEndpoint(
  l1: SketchLineEntity,
  l2: SketchLineEntity
): {
  intersection: Point2D;
  l1End: 0 | 1;
  l2End: 0 | 1;
  isExplicitShared: boolean;
} | null {
  return findCurveIntersectionOrSharedEndpoint(l1, l2);
}

/**
 * 尋找兩任意 2D 曲線 (LINE、ARC 或 CIRCLE) 的共用交點、實際交點、虛擬延伸交點或最近參考點 (P1-03)
 */
export function findCurveIntersectionOrSharedEndpoint(
  e1: FilletableEntity,
  e2: FilletableEntity,
  hintPoint?: Point2D
): CurveIntersectionInfo | null {
  const dist = (p1: Point2D, p2: Point2D) => Math.hypot(p1.x - p2.x, p1.y - p2.y);

  const p1_0 = e1.type === 'LINE' ? e1.start : e1.type === 'ARC' ? arcStartPoint(e1) : null;
  const p1_1 = e1.type === 'LINE' ? e1.end : e1.type === 'ARC' ? arcEndPoint(e1) : null;
  const p2_0 = e2.type === 'LINE' ? e2.start : e2.type === 'ARC' ? arcStartPoint(e2) : null;
  const p2_1 = e2.type === 'LINE' ? e2.end : e2.type === 'ARC' ? arcEndPoint(e2) : null;

  // 1. 檢查是否有顯式共用端點 (僅適用於具有開放端點的 LINE/ARC)
  if (p1_0 && p1_1 && p2_0 && p2_1) {
    if (dist(p1_0, p2_0) < EPSILON) {
      return { intersection: { ...p1_0 }, l1End: 0, l2End: 0, e1End: 0, e2End: 0, isExplicitShared: true, hasUnderlyingIntersection: true };
    }
    if (dist(p1_0, p2_1) < EPSILON) {
      return { intersection: { ...p1_0 }, l1End: 0, l2End: 1, e1End: 0, e2End: 1, isExplicitShared: true, hasUnderlyingIntersection: true };
    }
    if (dist(p1_1, p2_0) < EPSILON) {
      return { intersection: { ...p1_1 }, l1End: 1, l2End: 0, e1End: 1, e2End: 0, isExplicitShared: true, hasUnderlyingIntersection: true };
    }
    if (dist(p1_1, p2_1) < EPSILON) {
      return { intersection: { ...p1_1 }, l1End: 1, l2End: 1, e1End: 1, e2End: 1, isExplicitShared: true, hasUnderlyingIntersection: true };
    }
  }

  const pickBestIntersection = (pts: Point2D[]): Point2D => {
    if (pts.length === 1) return pts[0];
    let best = pts[0];
    let bestScore = Infinity;
    for (const pt of pts) {
      const s1 = p1_0 && p1_1 ? Math.min(dist(pt, p1_0), dist(pt, p1_1)) : 0;
      const s2 = p2_0 && p2_1 ? Math.min(dist(pt, p2_0), dist(pt, p2_1)) : 0;
      const score = hintPoint ? dist(pt, hintPoint) : s1 + s2;
      if (score < bestScore) {
        bestScore = score;
        best = pt;
      }
    }
    return best;
  };

  // 2. LINE + LINE：無限直線交點
  if (e1.type === 'LINE' && e2.type === 'LINE') {
    const d1x = e1.end.x - e1.start.x;
    const d1y = e1.end.y - e1.start.y;
    const d2x = e2.end.x - e2.start.x;
    const d2y = e2.end.y - e2.start.y;

    const cross = d1x * d2y - d1y * d2x;
    if (Math.abs(cross) < 1e-8) {
      return null; // 平行或共線
    }

    const t = ((e2.start.x - e1.start.x) * d2y - (e2.start.y - e1.start.y) * d2x) / cross;
    const inter: Point2D = { x: e1.start.x + t * d1x, y: e1.start.y + t * d1y };

    const l1End: 0 | 1 = dist(inter, e1.start) < dist(inter, e1.end) ? 0 : 1;
    const l2End: 0 | 1 = dist(inter, e2.start) < dist(inter, e2.end) ? 0 : 1;
    return {
      intersection: inter,
      l1End,
      l2End,
      e1End: l1End,
      e2End: l2End,
      isExplicitShared: false,
      hasUnderlyingIntersection: true,
    };
  }

  // 3. LINE + (ARC | CIRCLE) / (ARC | CIRCLE) + LINE
  if (
    (e1.type === 'LINE' && (e2.type === 'ARC' || e2.type === 'CIRCLE')) ||
    ((e1.type === 'ARC' || e1.type === 'CIRCLE') && e2.type === 'LINE')
  ) {
    const lineEnt: SketchLineEntity = e1.type === 'LINE' ? e1 : (e2 as SketchLineEntity);
    const arcOrCircleEnt: SketchArcEntity | SketchCircleEntity =
      e1.type === 'LINE' ? (e2 as SketchArcEntity | SketchCircleEntity) : e1;

    const segHits = intersectSegmentWithCircle(
      lineEnt.start,
      lineEnt.end,
      arcOrCircleEnt.center,
      arcOrCircleEnt.radius
    )
      .filter((h) => arcOrCircleEnt.type === 'CIRCLE' || isPointOnArc(h.point, arcOrCircleEnt))
      .map((h) => h.point);

    let inter: Point2D | null = null;
    let hasUnderlyingIntersection = false;

    if (segHits.length > 0) {
      inter = pickBestIntersection(segHits);
      hasUnderlyingIntersection = true;
    } else {
      const infHits = intersectInfiniteLineWithCircle(
        lineEnt.start,
        lineEnt.end,
        arcOrCircleEnt.center,
        arcOrCircleEnt.radius
      );
      if (infHits.length > 0) {
        inter = pickBestIntersection(infHits);
        hasUnderlyingIntersection = true;
      }
    }

    if (!inter) {
      // 無線圓交點（線段與圓弧/整圓完全分離）：取圓心到直線投影點與最近圓周點之中點作為虛擬參考角點
      const dx = lineEnt.end.x - lineEnt.start.x;
      const dy = lineEnt.end.y - lineEnt.start.y;
      const lenSq = dx * dx + dy * dy || 1;
      const t =
        ((arcOrCircleEnt.center.x - lineEnt.start.x) * dx +
          (arcOrCircleEnt.center.y - lineEnt.start.y) * dy) /
        lenSq;
      const proj = { x: lineEnt.start.x + t * dx, y: lineEnt.start.y + t * dy };
      const dProj = dist(proj, arcOrCircleEnt.center) || 1;
      const onCirc = {
        x: arcOrCircleEnt.center.x + (arcOrCircleEnt.radius * (proj.x - arcOrCircleEnt.center.x)) / dProj,
        y: arcOrCircleEnt.center.y + (arcOrCircleEnt.radius * (proj.y - arcOrCircleEnt.center.y)) / dProj,
      };
      inter = { x: (proj.x + onCirc.x) * 0.5, y: (proj.y + onCirc.y) * 0.5 };
      hasUnderlyingIntersection = false;
    }

    const e1End: 0 | 1 = p1_0 && p1_1 ? (dist(inter, p1_0) < dist(inter, p1_1) ? 0 : 1) : 0;
    const e2End: 0 | 1 = p2_0 && p2_1 ? (dist(inter, p2_0) < dist(inter, p2_1) ? 0 : 1) : 0;
    return {
      intersection: inter,
      l1End: e1End,
      l2End: e2End,
      e1End,
      e2End,
      isExplicitShared: false,
      hasUnderlyingIntersection,
    };
  }

  // 4. (ARC | CIRCLE) + (ARC | CIRCLE)
  if (
    (e1.type === 'ARC' || e1.type === 'CIRCLE') &&
    (e2.type === 'ARC' || e2.type === 'CIRCLE')
  ) {
    const circleHits = intersectCircleWithCircle(e1.center, e1.radius, e2.center, e2.radius);
    const arcHits = circleHits.filter(
      (pt) =>
        (e1.type === 'CIRCLE' || isPointOnArc(pt, e1)) &&
        (e2.type === 'CIRCLE' || isPointOnArc(pt, e2))
    );

    let inter: Point2D | null = null;
    let hasUnderlyingIntersection = false;

    if (arcHits.length > 0) {
      inter = pickBestIntersection(arcHits);
      hasUnderlyingIntersection = true;
    } else if (circleHits.length > 0) {
      inter = pickBestIntersection(circleHits);
      hasUnderlyingIntersection = true;
    } else {
      const dx = e2.center.x - e1.center.x;
      const dy = e2.center.y - e1.center.y;
      const d = Math.hypot(dx, dy);
      if (d < 1e-6) return null; // 同心圓/弧無過渡圓角
      const ux = dx / d;
      const uy = dy / d;
      const q1 = { x: e1.center.x + e1.radius * ux, y: e1.center.y + e1.radius * uy };
      const q2 = { x: e2.center.x - e2.radius * ux, y: e2.center.y - e2.radius * uy };
      inter = { x: (q1.x + q2.x) * 0.5, y: (q1.y + q2.y) * 0.5 };
      hasUnderlyingIntersection = false;
    }

    const e1End: 0 | 1 = p1_0 && p1_1 ? (dist(inter, p1_0) < dist(inter, p1_1) ? 0 : 1) : 0;
    const e2End: 0 | 1 = p2_0 && p2_1 ? (dist(inter, p2_0) < dist(inter, p2_1) ? 0 : 1) : 0;
    return {
      intersection: inter,
      l1End: e1End,
      l2End: e2End,
      e1End,
      e2End,
      isExplicitShared: false,
      hasUnderlyingIntersection,
    };
  }

  return null;
}

/**
 * 角隅約束無損遷移核心輔助函式 (對齊 FreeCAD SketchObject::fillet preserveCorner 規範)
 */
export function migrateCornerConstraints(
  entity1: FilletableEntity,
  entity2: FilletableEntity,
  l1End: 0 | 1,
  l2End: 0 | 1,
  T1: Point2D,
  T2: Point2D,
  existingConstraints: Record<string, SketchConstraint>,
  virtualCornerPoint?: SketchPointEntity
): SketchConstraint[] {
  const migratedConstraints: SketchConstraint[] = [];
  const otherEnd1: 0 | 1 = l1End === 0 ? 1 : 0;
  const otherEnd2: 0 | 1 = l2End === 0 ? 1 : 0;

  for (const c of Object.values(existingConstraints)) {
    const touchesCorner1 =
      entity1.type !== 'CIRCLE' &&
      c.targets.some((t) => t.entityId === entity1.id && t.subIndex === l1End);
    const touchesCorner2 =
      entity2.type !== 'CIRCLE' &&
      c.targets.some((t) => t.entityId === entity2.id && t.subIndex === l2End);

    // 1. 原兩線在角隅處的直接 COINCIDENT 已被新圓弧/倒角線兩端 COINCIDENT 取代
    if (c.type === 'COINCIDENT' && touchesCorner1 && touchesCorner2 && c.targets.length === 2) {
      continue;
    }

    if (virtualCornerPoint) {
      // 2. preserveCorner = true：
      // (a) 若為針對單一圖元全長之尺寸約束 (DISTANCE / DISTANCE_X / DISTANCE_Y)，轉為另一端點到虛擬角隅點的距離約束
      if (
        (c.type === 'DISTANCE' || c.type === 'DISTANCE_X' || c.type === 'DISTANCE_Y') &&
        c.targets.length === 1 &&
        (c.targets[0].subIndex === undefined || c.targets[0].subIndex === -1)
      ) {
        if (c.targets[0].entityId === entity1.id && entity1.type === 'LINE') {
          migratedConstraints.push({
            ...c,
            targets: [
              { entityId: entity1.id, subIndex: otherEnd1 },
              { entityId: virtualCornerPoint.id, subIndex: 0 },
            ],
          });
          continue;
        }
        if (c.targets[0].entityId === entity2.id && entity2.type === 'LINE') {
          migratedConstraints.push({
            ...c,
            targets: [
              { entityId: entity2.id, subIndex: otherEnd2 },
              { entityId: virtualCornerPoint.id, subIndex: 0 },
            ],
          });
          continue;
        }
      }

      // (b) 任何指向被裁切角隅端點的約束目標，無損遷移至 virtualCornerPoint
      if (touchesCorner1 || touchesCorner2) {
        const nextTargets = c.targets.map((t) => {
          if (
            (t.entityId === entity1.id && t.subIndex === l1End) ||
            (t.entityId === entity2.id && t.subIndex === l2End)
          ) {
            return { entityId: virtualCornerPoint.id, subIndex: 0 };
          }
          return { ...t };
        });
        migratedConstraints.push({
          ...c,
          targets: nextTargets,
        });
        continue;
      }
    } else {
      // 3. preserveCorner = false：
      // 移除被裁切角隅端點上的 FIXED 約束以免鎖死退縮端點
      if (c.type === 'FIXED' && (touchesCorner1 || touchesCorner2)) {
        continue;
      }
      // 若直線上有全長 DISTANCE 約束，更新其數值為裁切後的新線段長度以避免衝突
      if (
        c.type === 'DISTANCE' &&
        c.targets.length === 1 &&
        (c.targets[0].subIndex === undefined || c.targets[0].subIndex === -1)
      ) {
        if (c.targets[0].entityId === entity1.id && entity1.type === 'LINE') {
          const pOther = otherEnd1 === 0 ? entity1.start : entity1.end;
          migratedConstraints.push({
            ...c,
            value: Math.hypot(T1.x - pOther.x, T1.y - pOther.y),
          });
          continue;
        }
        if (c.targets[0].entityId === entity2.id && entity2.type === 'LINE') {
          const pOther = otherEnd2 === 0 ? entity2.start : entity2.end;
          migratedConstraints.push({
            ...c,
            value: Math.hypot(T2.x - pOther.x, T2.y - pOther.y),
          });
          continue;
        }
      }
    }

    migratedConstraints.push(c);
  }

  return migratedConstraints;
}
