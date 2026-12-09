/**
 * 草圖修剪幾何交點、投影與子段輔助運算函式庫 (trimGeometryUtils)
 * File: FreeWebCad/src/viewport/tools/trim/trimGeometryUtils.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
} from '../../../types/sketch';
import { decomposeStraightSlot } from '../../generators/slotDecomposer';
import {
  isPointOnArc,
  intersectSegmentWithSegment,
  intersectSegmentWithCircle,
  intersectSegmentWithArc,
  intersectCircleWithCircle,
  intersectSegmentWithEllipse,
  intersectCircleWithEllipse,
  intersectArcWithEllipse,
  intersectEllipseWithEllipse,
} from '../../../utils/curveIntersections';
import {
  intersectSegmentWithBSpline,
  intersectCircleWithBSpline,
  intersectArcWithBSpline,
} from '../../../utils/bsplineMath';

export function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export interface SubSegment {
  entityId: string;
  type: 'LINE' | 'ARC' | 'ARC_OF_ELLIPSE' | 'BSPLINE';
  entity: SketchLineEntity | SketchArcEntity | SketchArcOfEllipseEntity | SketchBSplineEntity;
}

/**
 * 輔助函式：計算點到線段的距離與投影參數 t
 */
export function pointDistanceToSegment(
  pt: Point2D,
  segA: Point2D,
  segB: Point2D
): { dist: number; t: number } {
  const dx = segB.x - segA.x;
  const dy = segB.y - segA.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return { dist: Math.hypot(pt.x - segA.x, pt.y - segA.y), t: 0 };
  }
  const t = Math.max(0, Math.min(1, ((pt.x - segA.x) * dx + (pt.y - segA.y) * dy) / lenSq));
  const projX = segA.x + t * dx;
  const projY = segA.y + t * dy;
  return { dist: Math.hypot(pt.x - projX, pt.y - projY), t };
}

export function isPointOnArcCurve(pt: Point2D, arc: SketchArcEntity, tol = 1e-4): boolean {
  const dCenter = Math.hypot(pt.x - arc.center.x, pt.y - arc.center.y);
  if (Math.abs(dCenter - arc.radius) > tol) return false;
  return isPointOnArc(pt, arc);
}

/**
 * 檢查兩圖元（可含 SLOT）之間是否存在幾何交點
 */
export function doEntitiesIntersect(a: SketchEntity, b: SketchEntity): boolean {
  const aParts =
    a.type === 'SLOT'
      ? (() => {
          const dec = decomposeStraightSlot(a.center1, a.center2, a.radius, {
            isConstruction: a.isConstruction,
            autoInference: false,
          });
          return [dec.topLine, dec.bottomLine, dec.leftArc, dec.rightArc];
        })()
      : [a];
  const bParts =
    b.type === 'SLOT'
      ? (() => {
          const dec = decomposeStraightSlot(b.center1, b.center2, b.radius, {
            isConstruction: b.isConstruction,
            autoInference: false,
          });
          return [dec.topLine, dec.bottomLine, dec.leftArc, dec.rightArc];
        })()
      : [b];

  for (const pa of aParts) {
    for (const pb of bParts) {
      if (pa.type === 'LINE' && pb.type === 'LINE') {
        if (intersectSegmentWithSegment(pa.start, pa.end, pb.start, pb.end)) return true;
      } else if (pa.type === 'LINE' && pb.type === 'CIRCLE') {
        if (intersectSegmentWithCircle(pa.start, pa.end, pb.center, pb.radius).length > 0) return true;
      } else if (pa.type === 'CIRCLE' && pb.type === 'LINE') {
        if (intersectSegmentWithCircle(pb.start, pb.end, pa.center, pa.radius).length > 0) return true;
      } else if (pa.type === 'LINE' && pb.type === 'ARC') {
        if (intersectSegmentWithArc(pa.start, pa.end, pb).length > 0) return true;
      } else if (pa.type === 'ARC' && pb.type === 'LINE') {
        if (intersectSegmentWithArc(pb.start, pb.end, pa).length > 0) return true;
      } else if (pa.type === 'CIRCLE' && pb.type === 'CIRCLE') {
        if (intersectCircleWithCircle(pa.center, pa.radius, pb.center, pb.radius).length > 0) return true;
      } else if (pa.type === 'CIRCLE' && pb.type === 'ARC') {
        const pts = intersectCircleWithCircle(pa.center, pa.radius, pb.center, pb.radius);
        if (pts.some((pt) => isPointOnArc(pt, pb))) return true;
      } else if (pa.type === 'ARC' && pb.type === 'CIRCLE') {
        const pts = intersectCircleWithCircle(pa.center, pa.radius, pb.center, pb.radius);
        if (pts.some((pt) => isPointOnArc(pt, pa))) return true;
      } else if (pa.type === 'ARC' && pb.type === 'ARC') {
        const pts = intersectCircleWithCircle(pa.center, pa.radius, pb.center, pb.radius);
        if (pts.some((pt) => isPointOnArc(pt, pa) && isPointOnArc(pt, pb))) return true;
      } else if (pa.type === 'LINE' && (pb.type === 'ELLIPSE' || pb.type === 'ARC_OF_ELLIPSE')) {
        if (intersectSegmentWithEllipse(pa.start, pa.end, pb).length > 0) return true;
      } else if ((pa.type === 'ELLIPSE' || pa.type === 'ARC_OF_ELLIPSE') && pb.type === 'LINE') {
        if (intersectSegmentWithEllipse(pb.start, pb.end, pa).length > 0) return true;
      } else if (pa.type === 'CIRCLE' && (pb.type === 'ELLIPSE' || pb.type === 'ARC_OF_ELLIPSE')) {
        if (intersectCircleWithEllipse(pa.center, pa.radius, pb).length > 0) return true;
      } else if ((pa.type === 'ELLIPSE' || pa.type === 'ARC_OF_ELLIPSE') && pb.type === 'CIRCLE') {
        if (intersectCircleWithEllipse(pb.center, pb.radius, pa).length > 0) return true;
      } else if (pa.type === 'ARC' && (pb.type === 'ELLIPSE' || pb.type === 'ARC_OF_ELLIPSE')) {
        if (intersectArcWithEllipse(pa, pb).length > 0) return true;
      } else if ((pa.type === 'ELLIPSE' || pa.type === 'ARC_OF_ELLIPSE') && pb.type === 'ARC') {
        if (intersectArcWithEllipse(pb, pa).length > 0) return true;
      } else if (
        (pa.type === 'ELLIPSE' || pa.type === 'ARC_OF_ELLIPSE') &&
        (pb.type === 'ELLIPSE' || pb.type === 'ARC_OF_ELLIPSE')
      ) {
        if (intersectEllipseWithEllipse(pa, pb).length > 0) return true;
      } else if (pa.type === 'LINE' && pb.type === 'BSPLINE') {
        if (intersectSegmentWithBSpline(pa.start, pa.end, pb).length > 0) return true;
      } else if (pa.type === 'BSPLINE' && pb.type === 'LINE') {
        if (intersectSegmentWithBSpline(pb.start, pb.end, pa).length > 0) return true;
      } else if (pa.type === 'CIRCLE' && pb.type === 'BSPLINE') {
        if (intersectCircleWithBSpline(pa.center, pa.radius, pb).length > 0) return true;
      } else if (pa.type === 'BSPLINE' && pb.type === 'CIRCLE') {
        if (intersectCircleWithBSpline(pb.center, pb.radius, pa).length > 0) return true;
      } else if (pa.type === 'ARC' && pb.type === 'BSPLINE') {
        if (intersectArcWithBSpline(pa, pb).length > 0) return true;
      } else if (pa.type === 'BSPLINE' && pb.type === 'ARC') {
        if (intersectArcWithBSpline(pb, pa).length > 0) return true;
      }
    }
  }
  return false;
}

/**
 * 判定滑鼠筆觸線段 (P1, P2) 是否與某個子圖元相交
 */
export function doesStrokeIntersectSubSegment(
  strokeStart: Point2D,
  strokeEnd: Point2D,
  subSeg: SubSegment
): boolean {
  if (subSeg.type === 'LINE') {
    const l = subSeg.entity as SketchLineEntity;
    return intersectSegmentWithSegment(strokeStart, strokeEnd, l.start, l.end) !== null;
  }
  if (subSeg.type === 'ARC') {
    const a = subSeg.entity as SketchArcEntity;
    return intersectSegmentWithArc(strokeStart, strokeEnd, a).length > 0;
  }
  if (subSeg.type === 'ARC_OF_ELLIPSE') {
    const el = subSeg.entity as SketchArcOfEllipseEntity;
    return intersectSegmentWithEllipse(strokeStart, strokeEnd, el).length > 0;
  }
  if (subSeg.type === 'BSPLINE') {
    const bsp = subSeg.entity as SketchBSplineEntity;
    return intersectSegmentWithBSpline(strokeStart, strokeEnd, bsp).length > 0;
  }
  return false;
}
