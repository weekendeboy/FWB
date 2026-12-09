/**
 * 智慧型尺寸 (Smart Dimension) 游標拾取與幾何命中檢測
 * File: FreeWebCad/src/viewport/dimension/dimensionHitTest.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
} from '../../types/sketch';
import {
  arcStartPoint,
  arcEndPoint,
} from '../../utils/sketchGeometry';
import { findClosestEntityScreen } from '../interaction/hitTest';
import {
  DimensionTargetRef,
  DimensionHitItem,
} from './dimensionMath';

/** 點到線段的二維距離 */
export function distToSegment(
  p: { x: number; y: number },
  v: { x: number; y: number },
  w: { x: number; y: number }
): number {
  const l2 = Math.hypot(v.x - w.x, v.y - w.y) ** 2;
  if (l2 === 0) return Math.hypot(p.x - v.x, p.y - v.y);
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (v.x + t * (w.x - v.x)), p.y - (v.y + t * (w.y - v.y)));
}

/** 尋找游標鄰近的幾何拾取目標 (優先端點/關鍵點，其次線條與圓弧) */
export function findDimensionHoverTarget(
  sx: number,
  sy: number,
  entities: Record<string, SketchEntity>,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  screenToSketch: (sx: number, sy: number) => Point2D | null,
  target1: DimensionTargetRef | null
): DimensionTargetRef | null {
  void screenToSketch;
  const POINT_THRESHOLD = 12;
  const LINE_THRESHOLD = 10;

  // 若已選定第一條直線，優先檢查距離最近的其他線段本體 (夾角標註優先，避免端點誤判)
  if (target1 && target1.type === 'LINE') {
    let bestLineId: string | null = null;
    let bestLineDist = Infinity;
    for (const entity of Object.values(entities)) {
      if (entity.type === 'LINE' && entity.id !== target1.entityId) {
        const l = entity as SketchLineEntity;
        const sScr = sketchToScreen(l.start);
        const eScr = sketchToScreen(l.end);
        if (sScr && eScr) {
          const d = distToSegment({ x: sx, y: sy }, sScr, eScr);
          if (d <= LINE_THRESHOLD + 4 && d < bestLineDist) {
            bestLineDist = d;
            bestLineId = l.id;
          }
        }
      }
    }
    if (bestLineId) {
      return { entityId: bestLineId, type: 'LINE' };
    }
  }

  // 0 & 1. 優先檢查原點及所有頂點與端點 (依最近距離挑選)
  let bestPtHit: DimensionTargetRef | null = null;
  let bestPtDist = Infinity;

  const considerPt = (worldPt: Point2D, target: DimensionTargetRef) => {
    const scr = sketchToScreen(worldPt);
    if (!scr) return;
    const d = Math.hypot(scr.x - sx, scr.y - sy);
    if (d > POINT_THRESHOLD) return;
    if (!bestPtHit) {
      bestPtHit = target;
      bestPtDist = d;
    } else if (d < bestPtDist - 0.5) {
      bestPtHit = target;
      bestPtDist = d;
    }
  };

  considerPt({ x: 0, y: 0 }, { entityId: 'ORIGIN', subIndex: 0, type: 'POINT', point: { x: 0, y: 0 } });

  for (const entity of Object.values(entities)) {
    if (entity.type === 'POINT') {
      considerPt(entity.position, { entityId: entity.id, type: 'POINT', point: entity.position });
    } else if (entity.type === 'LINE') {
      const l = entity as SketchLineEntity;
      considerPt(l.start, { entityId: l.id, subIndex: 0, type: 'POINT', point: l.start });
      considerPt(l.end, { entityId: l.id, subIndex: 1, type: 'POINT', point: l.end });
    } else if (entity.type === 'CIRCLE') {
      const c = entity as SketchCircleEntity;
      considerPt(c.center, { entityId: c.id, subIndex: 2, type: 'POINT', point: c.center });
    } else if (entity.type === 'ARC') {
      const a = entity as SketchArcEntity;
      const sp = arcStartPoint(a);
      const ep = arcEndPoint(a);
      considerPt(sp, { entityId: a.id, subIndex: 0, type: 'POINT', point: sp });
      considerPt(ep, { entityId: a.id, subIndex: 1, type: 'POINT', point: ep });
      considerPt(a.center, { entityId: a.id, subIndex: 2, type: 'POINT', point: a.center });
    } else if (entity.type === 'SLOT') {
      const s = entity as SketchSlotEntity;
      considerPt(s.center1, { entityId: s.id, subIndex: 0, type: 'POINT', point: s.center1 });
      considerPt(s.center2, { entityId: s.id, subIndex: 1, type: 'POINT', point: s.center2 });
    } else if (entity.type === 'ELLIPSE') {
      const el = entity as SketchEllipseEntity;
      const cos = Math.cos(el.rotation);
      const sin = Math.sin(el.rotation);
      const a = el.majorRadius;
      const b = el.minorRadius;
      const c = Math.sqrt(Math.max(0, Math.abs(a * a - b * b)));
      const fLocal = a >= b ? { x: c, y: 0 } : { x: 0, y: c };
      const pts: Array<{ pt: Point2D; subIndex: number }> = [
        { pt: el.center, subIndex: 2 },
        { pt: { x: el.center.x + a * cos, y: el.center.y + a * sin }, subIndex: 0 },
        { pt: { x: el.center.x - a * cos, y: el.center.y - a * sin }, subIndex: 1 },
        {
          pt: {
            x: el.center.x + fLocal.x * cos - fLocal.y * sin,
            y: el.center.y + fLocal.x * sin + fLocal.y * cos,
          },
          subIndex: 5,
        },
      ];
      for (const item of pts) {
        considerPt(item.pt, { entityId: el.id, subIndex: item.subIndex, type: 'POINT', point: item.pt });
      }
    } else if (entity.type === 'ARC_OF_ELLIPSE') {
      const ael = entity as SketchArcOfEllipseEntity;
      const cos = Math.cos(ael.rotation);
      const sin = Math.sin(ael.rotation);
      const evalPt = (ang: number): Point2D => {
        const lx = ael.majorRadius * Math.cos(ang);
        const ly = ael.minorRadius * Math.sin(ang);
        return { x: ael.center.x + lx * cos - ly * sin, y: ael.center.y + lx * sin + ly * cos };
      };
      const a = ael.majorRadius;
      const b = ael.minorRadius;
      const c = Math.sqrt(Math.max(0, Math.abs(a * a - b * b)));
      const fLocal = a >= b ? { x: c, y: 0 } : { x: 0, y: c };
      const pts: Array<{ pt: Point2D; subIndex: number }> = [
        { pt: evalPt(ael.startAngle), subIndex: 0 },
        { pt: evalPt(ael.endAngle), subIndex: 1 },
        { pt: ael.center, subIndex: 2 },
        {
          pt: {
            x: ael.center.x + fLocal.x * cos - fLocal.y * sin,
            y: ael.center.y + fLocal.x * sin + fLocal.y * cos,
          },
          subIndex: 5,
        },
      ];
      for (const item of pts) {
        considerPt(item.pt, { entityId: ael.id, subIndex: item.subIndex, type: 'POINT', point: item.pt });
      }
    } else if (entity.type === 'PARABOLA' || entity.type === 'ARC_OF_PARABOLA') {
      const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
      const cos = Math.cos(par.rotation);
      const sin = Math.sin(par.rotation);
      const pts: Array<{ pt: Point2D; subIndex: number }> = [
        { pt: par.vertex, subIndex: 2 },
        {
          pt: { x: par.vertex.x + par.focalLength * cos, y: par.vertex.y + par.focalLength * sin },
          subIndex: 5,
        },
      ];
      if ('startParam' in par) {
        const evalPar = (v: number): Point2D => {
          const u = (v * v) / (4 * Math.max(1e-4, par.focalLength));
          return { x: par.vertex.x + u * cos - v * sin, y: par.vertex.y + u * sin + v * cos };
        };
        pts.unshift(
          { pt: evalPar(par.startParam), subIndex: 0 },
          { pt: evalPar(par.endParam), subIndex: 1 }
        );
      }
      for (const item of pts) {
        considerPt(item.pt, { entityId: par.id, subIndex: item.subIndex, type: 'POINT', point: item.pt });
      }
    } else if (entity.type === 'HYPERBOLA' || entity.type === 'ARC_OF_HYPERBOLA') {
      const hyp = entity as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
      const cos = Math.cos(hyp.rotation);
      const sin = Math.sin(hyp.rotation);
      const c = Math.hypot(hyp.majorRadius, hyp.minorRadius);
      const pts: Array<{ pt: Point2D; subIndex: number }> = [
        { pt: hyp.center, subIndex: 2 },
        { pt: { x: hyp.center.x + c * cos, y: hyp.center.y + c * sin }, subIndex: 5 },
      ];
      if ('startParam' in hyp) {
        const evalHyp = (t: number): Point2D => {
          const lx = hyp.majorRadius * Math.cosh(t);
          const ly = hyp.minorRadius * Math.sinh(t);
          return { x: hyp.center.x + lx * cos - ly * sin, y: hyp.center.y + lx * sin + ly * cos };
        };
        pts.unshift(
          { pt: evalHyp(hyp.startParam), subIndex: 0 },
          { pt: evalHyp(hyp.endParam), subIndex: 1 }
        );
      }
      for (const item of pts) {
        considerPt(item.pt, { entityId: hyp.id, subIndex: item.subIndex, type: 'POINT', point: item.pt });
      }
    } else if (entity.type === 'BSPLINE') {
      const bsp = entity as SketchBSplineEntity;
      for (let i = 0; i < bsp.poles.length; i++) {
        considerPt(bsp.poles[i], { entityId: bsp.id, subIndex: i, type: 'POINT', point: bsp.poles[i] });
      }
    }
  }

  const closest = findClosestEntityScreen(entities, { x: sx, y: sy }, sketchToScreen, LINE_THRESHOLD);
  const ptHit = bestPtHit as DimensionTargetRef | null;
  if (ptHit) {
    // 若游標精準落在曲線（含小半徑圓/圓弧）圓周中段，優先選取曲線本體而非遠距端點或圓心控制點
    const isSameCurveCenter =
      closest !== null &&
      ptHit.subIndex === 2 &&
      ptHit.entityId === closest.entity.id;
    const preferCurveOverPoint =
      closest !== null &&
      closest.entity.type !== 'POINT' &&
      ((closest.distance <= 4 && bestPtDist >= 7 && closest.distance < bestPtDist - 4) ||
        (isSameCurveCenter &&
          closest.distance <= 3 &&
          bestPtDist >= 4.5 &&
          closest.distance < bestPtDist - 3));
    if (preferCurveOverPoint && closest) {
      return { entityId: closest.entity.id, type: closest.entity.type };
    }
    return ptHit;
  }

  // 2. 檢查最近本體 (線段、圓、圓弧、槽口等)
  if (closest) {
    return { entityId: closest.entity.id, type: closest.entity.type };
  }

  return null;
}

/** 檢查是否點擊在既有尺寸標籤或尺寸線/弧線上 */
export function hitTestExistingDimensionItem(
  dimensionHits: DimensionHitItem[],
  sx: number,
  sy: number
): DimensionHitItem | null {
  for (const item of dimensionHits) {
    const b = item.badgeRect;
    const hitBadge =
      sx >= b.x - 4 && sx <= b.x + b.width + 4 && sy >= b.y - 4 && sy <= b.y + b.height + 4;
    const hitLine =
      item.lineSegment &&
      distToSegment({ x: sx, y: sy }, item.lineSegment.p1, item.lineSegment.p2) <= 8;
    const hitArc =
      item.arcCenter &&
      item.arcRadius &&
      Math.abs(Math.hypot(sx - item.arcCenter.x, sy - item.arcCenter.y) - item.arcRadius) <= 8;

    if (hitBadge || hitLine || hitArc) {
      return item;
    }
  }
  return null;
}
