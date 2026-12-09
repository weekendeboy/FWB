/**
 * 2D 草圖幾何純運算輔助工具 (無 OCCT / WASM 依賴)
 * File: FreeWebCad/src/utils/sketchGeometry.ts
 */

import {
  Point2D,
  SketchArcEntity,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchPointEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
} from '../types/sketch';
import {
  evaluateBSplineSamples,
  hitTestSketchEntityScreen,
  type HitTestScreenOptions,
} from '../viewport/interaction/hitTest';
import {
  generateCenterRectangle,
  type CenterRectangleResult,
  type CenterRectangleOptions,
} from '../viewport/generators/centerRectangleGenerator';
import {
  decomposeStraightSlot,
  decomposeCenterPointSlot,
  type DecomposedSlotResult,
  type DecomposedSlotOptions,
} from '../viewport/generators/slotDecomposer';
import { inferHorizontalOrVertical } from '../viewport/generators/autoInference';

export {
  generateCenterRectangle,
  decomposeStraightSlot,
  decomposeCenterPointSlot,
  inferHorizontalOrVertical,
  type CenterRectangleResult,
  type CenterRectangleOptions,
  type DecomposedSlotResult,
  type DecomposedSlotOptions,
};

// 委派至專屬幾何圖元生成器 (generators)
export {
  generateRegularPolygon,
  generateRoundedRectangle,
} from './generators/polygonGenerator';

export {
  generateCenterPointSlot,
  generateArcSlot,
  generate3PointArcSlot,
} from './generators/slotGenerators';

/**
 * 計算圓弧起點 (0-based subIndex = 0)
 */
export function arcStartPoint(arc: SketchArcEntity): Point2D {
  return {
    x: arc.center.x + arc.radius * Math.cos(arc.startAngle),
    y: arc.center.y + arc.radius * Math.sin(arc.startAngle),
  };
}

/**
 * 計算圓弧終點 (0-based subIndex = 1)
 */
export function arcEndPoint(arc: SketchArcEntity): Point2D {
  return {
    x: arc.center.x + arc.radius * Math.cos(arc.endAngle),
    y: arc.center.y + arc.radius * Math.sin(arc.endAngle),
  };
}

/**
 * 給定起點、中點、終點三點，構建逆時針 (CCW) 圓弧參數
 * @param start 圓弧起點
 * @param mid 圓弧經過之中間點
 * @param end 圓弧終點
 * @returns 圓心、半徑、起角與終角；若三點共線或非逆時針走向則回傳 null
 */
export function arcFromThreePoints(
  start: Point2D,
  mid: Point2D,
  end: Point2D
): { center: Point2D; radius: number; startAngle: number; endAngle: number } | null {
  const x1 = start.x;
  const y1 = start.y;
  const x2 = mid.x;
  const y2 = mid.y;
  const x3 = end.x;
  const y3 = end.y;

  // 行列式 D = 2 * (x1*(y2 - y3) + x2*(y3 - y1) + x3*(y1 - y2))
  const D = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));

  // 三點共線 (D ~ 0) 或 非逆時針排序 (D <= 0) 則無法構成合法 CCW 圓弧
  if (D <= 1e-10) {
    return null;
  }

  const sq1 = x1 * x1 + y1 * y1;
  const sq2 = x2 * x2 + y2 * y2;
  const sq3 = x3 * x3 + y3 * y3;

  const cx = (sq1 * (y2 - y3) + sq2 * (y3 - y1) + sq3 * (y1 - y2)) / D;
  const cy = (sq1 * (x3 - x2) + sq2 * (x1 - x3) + sq3 * (x2 - x1)) / D;

  const radius = Math.hypot(x1 - cx, y1 - cy);
  if (radius < 1e-9) {
    return null;
  }

  const startAngle = Math.atan2(y1 - cy, x1 - cx);
  const endAngle = Math.atan2(y3 - cy, x3 - cx);

  return {
    center: { x: cx, y: cy },
    radius,
    startAngle,
    endAngle,
  };
}

/**
 * 依據起點、終點與圓弧經過之第三點構建合法圓弧
 * 無論第三點位於弦之順時針或逆時針側，皆能精確生成包含該點之逆時針圓弧
 */
export function arcFromStartEndAndPoint(
  start: Point2D,
  end: Point2D,
  pointOnArc: Point2D
): { center: Point2D; radius: number; startAngle: number; endAngle: number } | null {
  const x1 = start.x;
  const y1 = start.y;
  const x2 = pointOnArc.x;
  const y2 = pointOnArc.y;
  const x3 = end.x;
  const y3 = end.y;

  const D = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(D) <= 1e-10) {
    return null; // 三點共線
  }

  const sq1 = x1 * x1 + y1 * y1;
  const sq2 = x2 * x2 + y2 * y2;
  const sq3 = x3 * x3 + y3 * y3;

  const cx = (sq1 * (y2 - y3) + sq2 * (y3 - y1) + sq3 * (y1 - y2)) / D;
  const cy = (sq1 * (x3 - x2) + sq2 * (x1 - x3) + sq3 * (x2 - x1)) / D;

  const radius = Math.hypot(x1 - cx, y1 - cy);
  if (radius < 1e-9) {
    return null;
  }

  const thetaStart = Math.atan2(y1 - cy, x1 - cx);
  const thetaEnd = Math.atan2(y3 - cy, x3 - cx);
  const thetaMid = Math.atan2(y2 - cy, x2 - cx);

  const normalizeAngle = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

  const sweepTo = (from: number, to: number) => normalizeAngle(to - from);

  const sweepNormal = sweepTo(thetaStart, thetaEnd);
  const sweepMid = sweepTo(thetaStart, thetaMid);

  if (sweepMid < sweepNormal) {
    return {
      center: { x: cx, y: cy },
      radius,
      startAngle: thetaStart,
      endAngle: thetaEnd,
    };
  } else {
    return {
      center: { x: cx, y: cy },
      radius,
      startAngle: thetaEnd,
      endAngle: thetaStart,
    };
  }
}

/**
 * 依據圓周上三點構建圓形 (3-Point Circle)
 */
export function circleFromThreePoints(
  p1: Point2D,
  p2: Point2D,
  p3: Point2D
): { center: Point2D; radius: number } | null {
  const x1 = p1.x;
  const y1 = p1.y;
  const x2 = p2.x;
  const y2 = p2.y;
  const x3 = p3.x;
  const y3 = p3.y;

  const D = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2));
  if (Math.abs(D) <= 1e-10) {
    return null; // 三點共線
  }

  const sq1 = x1 * x1 + y1 * y1;
  const sq2 = x2 * x2 + y2 * y2;
  const sq3 = x3 * x3 + y3 * y3;

  const cx = (sq1 * (y2 - y3) + sq2 * (y3 - y1) + sq3 * (y1 - y2)) / D;
  const cy = (sq1 * (x3 - x2) + sq2 * (x1 - x3) + sq3 * (x2 - x1)) / D;

  const radius = Math.hypot(x1 - cx, y1 - cy);
  if (radius < 1e-9) return null;

  return {
    center: { x: cx, y: cy },
    radius,
  };
}

/**
 * 依據起點、起始切線單位向量與目標點構建相切圓弧 (Tangent Arc)
 */
export function tangentArcFromPointAndDir(
  start: Point2D,
  dir: Point2D,
  target: Point2D
): { center: Point2D; radius: number; startAngle: number; endAngle: number } | null {
  const dirLen = Math.hypot(dir.x, dir.y);
  if (dirLen < 1e-6) return null;

  const ux = dir.x / dirLen;
  const uy = dir.y / dirLen;

  // 法向量 (-uy, ux)
  const nx = -uy;
  const ny = ux;

  const vx = target.x - start.x;
  const vy = target.y - start.y;
  const vDistSq = vx * vx + vy * vy;
  if (vDistSq < 1e-6) return null;

  const vDotN = vx * nx + vy * ny;
  if (Math.abs(vDotN) < 1e-8) {
    return null; // 目標點在切線上，無法成弧
  }

  const lambda = vDistSq / (2 * vDotN);
  const radius = Math.abs(lambda);
  if (radius < 1e-4) return null;

  const center: Point2D = {
    x: start.x + lambda * nx,
    y: start.y + lambda * ny,
  };

  const aStart = Math.atan2(start.y - center.y, start.x - center.x);
  const aTarget = Math.atan2(target.y - center.y, target.x - center.x);

  const normalizeAngle = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const normStart = normalizeAngle(aStart);
  const normTarget = normalizeAngle(aTarget);

  if (lambda > 0) {
    // 逆時針方向從 start 到 target
    const sweep = normalizeAngle(normTarget - normStart) || 2 * Math.PI;
    return {
      center,
      radius,
      startAngle: normStart,
      endAngle: normStart + sweep,
    };
  } else {
    // 順時針轉向，等價於 CCW 從 target 到 start
    const sweep = normalizeAngle(normStart - normTarget) || 2 * Math.PI;
    return {
      center,
      radius,
      startAngle: normTarget,
      endAngle: normTarget + sweep,
    };
  }
}

/**
 * 檢查角度是否落在逆時針 (CCW) 圓弧角度區間 [startAngle, endAngle] 內
 */
export function isAngleBetweenCCW(angle: number, startAngle: number, endAngle: number): boolean {
  const normalize = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const a = normalize(angle);
  const s = normalize(startAngle);
  const e = normalize(endAngle);

  let sweep = normalize(e - s);
  if (sweep === 0 && Math.abs(endAngle - startAngle) > 1e-6) {
    sweep = 2 * Math.PI;
  }
  const delta = normalize(a - s);
  return delta <= sweep + 1e-5;
}

/**
 * 將任意 2D 草圖圖元依參數採樣為多段線頂點序列 (支援槽口、橢圓/弧、拋物線/弧、雙曲線/弧與 B-Spline)
 */
export function sampleSketchEntityPolyline(entity: SketchEntity, samples = 96): Point2D[] {
  const pts: Point2D[] = [];
  switch (entity.type) {
    case 'POINT': {
      const p = entity as SketchPointEntity;
      pts.push({ ...p.position });
      break;
    }
    case 'LINE': {
      const l = entity as SketchLineEntity;
      pts.push({ ...l.start }, { ...l.end });
      break;
    }
    case 'CIRCLE': {
      const c = entity as SketchCircleEntity;
      for (let i = 0; i <= samples; i++) {
        const ang = (i * 2 * Math.PI) / samples;
        pts.push({
          x: c.center.x + c.radius * Math.cos(ang),
          y: c.center.y + c.radius * Math.sin(ang),
        });
      }
      break;
    }
    case 'ARC': {
      const a = entity as SketchArcEntity;
      const sweep = ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const effSweep = sweep === 0 ? 2 * Math.PI : sweep;
      for (let i = 0; i <= samples; i++) {
        const ang = a.startAngle + (effSweep * i) / samples;
        pts.push({
          x: a.center.x + a.radius * Math.cos(ang),
          y: a.center.y + a.radius * Math.sin(ang),
        });
      }
      break;
    }
    case 'SLOT': {
      const s = entity as SketchSlotEntity;
      const dx = s.center2.x - s.center1.x;
      const dy = s.center2.y - s.center1.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) {
        for (let i = 0; i <= samples; i++) {
          const ang = (i * 2 * Math.PI) / samples;
          pts.push({
            x: s.center1.x + s.radius * Math.cos(ang),
            y: s.center1.y + s.radius * Math.sin(ang),
          });
        }
      } else {
        const baseAng = Math.atan2(dy, dx);
        const capSteps = Math.max(12, Math.floor(samples / 3));
        for (let i = 0; i <= capSteps; i++) {
          const ang = baseAng - Math.PI / 2 + (Math.PI * i) / capSteps;
          pts.push({
            x: s.center2.x + s.radius * Math.cos(ang),
            y: s.center2.y + s.radius * Math.sin(ang),
          });
        }
        for (let i = 0; i <= capSteps; i++) {
          const ang = baseAng + Math.PI / 2 + (Math.PI * i) / capSteps;
          pts.push({
            x: s.center1.x + s.radius * Math.cos(ang),
            y: s.center1.y + s.radius * Math.sin(ang),
          });
        }
        if (pts.length > 0) {
          pts.push({ ...pts[0] });
        }
      }
      break;
    }
    case 'ELLIPSE': {
      const el = entity as SketchEllipseEntity;
      const cos = Math.cos(el.rotation);
      const sin = Math.sin(el.rotation);
      for (let i = 0; i <= samples; i++) {
        const ang = (i * 2 * Math.PI) / samples;
        const lx = el.majorRadius * Math.cos(ang);
        const ly = el.minorRadius * Math.sin(ang);
        pts.push({
          x: el.center.x + lx * cos - ly * sin,
          y: el.center.y + lx * sin + ly * cos,
        });
      }
      break;
    }
    case 'ARC_OF_ELLIPSE': {
      const ael = entity as SketchArcOfEllipseEntity;
      const cos = Math.cos(ael.rotation);
      const sin = Math.sin(ael.rotation);
      const sweep = ((ael.endAngle - ael.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const effSweep = sweep === 0 ? 2 * Math.PI : sweep;
      for (let i = 0; i <= samples; i++) {
        const ang = ael.startAngle + (effSweep * i) / samples;
        const lx = ael.majorRadius * Math.cos(ang);
        const ly = ael.minorRadius * Math.sin(ang);
        pts.push({
          x: ael.center.x + lx * cos - ly * sin,
          y: ael.center.y + lx * sin + ly * cos,
        });
      }
      break;
    }
    case 'PARABOLA':
    case 'ARC_OF_PARABOLA': {
      const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
      const sp = 'startParam' in par ? par.startParam : -50;
      const ep = 'endParam' in par ? par.endParam : 50;
      const cos = Math.cos(par.rotation);
      const sin = Math.sin(par.rotation);
      for (let i = 0; i <= samples; i++) {
        const v = sp + ((ep - sp) * i) / samples;
        const u = (v * v) / (4 * Math.max(1e-4, par.focalLength));
        pts.push({
          x: par.vertex.x + u * cos - v * sin,
          y: par.vertex.y + u * sin + v * cos,
        });
      }
      break;
    }
    case 'HYPERBOLA':
    case 'ARC_OF_HYPERBOLA': {
      const hyp = entity as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
      const sp = 'startParam' in hyp ? hyp.startParam : -2;
      const ep = 'endParam' in hyp ? hyp.endParam : 2;
      const cos = Math.cos(hyp.rotation);
      const sin = Math.sin(hyp.rotation);
      for (let i = 0; i <= samples; i++) {
        const t = sp + ((ep - sp) * i) / samples;
        const lx = hyp.majorRadius * Math.cosh(t);
        const ly = hyp.minorRadius * Math.sinh(t);
        pts.push({
          x: hyp.center.x + lx * cos - ly * sin,
          y: hyp.center.y + lx * sin + ly * cos,
        });
      }
      break;
    }
    case 'BSPLINE': {
      const bsp = entity as SketchBSplineEntity;
      const bspPts = evaluateBSplineSamples(
        bsp.poles,
        bsp.degree,
        bsp.knots,
        bsp.periodic,
        Math.max(64, samples)
      );
      pts.push(...bspPts);
      if (bsp.periodic && bspPts.length > 1) {
        pts.push({ ...bspPts[0] });
      }
      break;
    }
    default:
      break;
  }
  return pts;
}

/**
 * 計算水平射線 (y = coord) 或垂直射線 (x = coord) 與目標圖元之精確幾何交點
 */
export function intersectRayWithEntity(
  entity: SketchEntity,
  ray: { axis: 'HORIZONTAL' | 'VERTICAL'; coord: number }
): Point2D[] {
  if (entity.type === 'LINE') {
    const l = entity as SketchLineEntity;
    if (ray.axis === 'HORIZONTAL') {
      const yRef = ray.coord;
      const minY = Math.min(l.start.y, l.end.y);
      const maxY = Math.max(l.start.y, l.end.y);
      if (yRef < minY - 1e-5 || yRef > maxY + 1e-5) return [];
      const dy = l.end.y - l.start.y;
      if (Math.abs(dy) < 1e-6) {
        // 水平線段重合於 yRef
        return [{ x: (l.start.x + l.end.x) / 2, y: yRef }];
      }
      const t = (yRef - l.start.y) / dy;
      if (t >= -1e-5 && t <= 1 + 1e-5) {
        const clampedT = Math.max(0, Math.min(1, t));
        return [{ x: l.start.x + clampedT * (l.end.x - l.start.x), y: yRef }];
      }
      return [];
    } else {
      const xRef = ray.coord;
      const minX = Math.min(l.start.x, l.end.x);
      const maxX = Math.max(l.start.x, l.end.x);
      if (xRef < minX - 1e-5 || xRef > maxX + 1e-5) return [];
      const dx = l.end.x - l.start.x;
      if (Math.abs(dx) < 1e-6) {
        // 垂直線段重合於 xRef
        return [{ x: xRef, y: (l.start.y + l.end.y) / 2 }];
      }
      const t = (xRef - l.start.x) / dx;
      if (t >= -1e-5 && t <= 1 + 1e-5) {
        const clampedT = Math.max(0, Math.min(1, t));
        return [{ x: xRef, y: l.start.y + clampedT * (l.end.y - l.start.y) }];
      }
      return [];
    }
  }

  if (entity.type === 'CIRCLE') {
    const c = entity as SketchCircleEntity;
    if (ray.axis === 'HORIZONTAL') {
      const dy = Math.abs(ray.coord - c.center.y);
      if (dy > c.radius + 1e-5) return [];
      const dx = Math.sqrt(Math.max(0, c.radius * c.radius - dy * dy));
      if (dx < 1e-5) {
        return [{ x: c.center.x, y: ray.coord }];
      }
      return [
        { x: c.center.x - dx, y: ray.coord },
        { x: c.center.x + dx, y: ray.coord },
      ];
    } else {
      const dx = Math.abs(ray.coord - c.center.x);
      if (dx > c.radius + 1e-5) return [];
      const dy = Math.sqrt(Math.max(0, c.radius * c.radius - dx * dx));
      if (dy < 1e-5) {
        return [{ x: ray.coord, y: c.center.y }];
      }
      return [
        { x: ray.coord, y: c.center.y - dy },
        { x: ray.coord, y: c.center.y + dy },
      ];
    }
  }

  if (entity.type === 'ARC') {
    const a = entity as SketchArcEntity;
    const candidates: Point2D[] = [];
    if (ray.axis === 'HORIZONTAL') {
      const dy = Math.abs(ray.coord - a.center.y);
      if (dy <= a.radius + 1e-5) {
        const dx = Math.sqrt(Math.max(0, a.radius * a.radius - dy * dy));
        if (dx < 1e-5) {
          candidates.push({ x: a.center.x, y: ray.coord });
        } else {
          candidates.push({ x: a.center.x - dx, y: ray.coord });
          candidates.push({ x: a.center.x + dx, y: ray.coord });
        }
      }
    } else {
      const dx = Math.abs(ray.coord - a.center.x);
      if (dx <= a.radius + 1e-5) {
        const dy = Math.sqrt(Math.max(0, a.radius * a.radius - dx * dx));
        if (dy < 1e-5) {
          candidates.push({ x: ray.coord, y: a.center.y });
        } else {
          candidates.push({ x: ray.coord, y: a.center.y - dy });
          candidates.push({ x: ray.coord, y: a.center.y + dy });
        }
      }
    }
    return candidates.filter((pt) => {
      const ang = Math.atan2(pt.y - a.center.y, pt.x - a.center.x);
      return isAngleBetweenCCW(ang, a.startAngle, a.endAngle);
    });
  }

  if (
    entity.type === 'SLOT' ||
    entity.type === 'ELLIPSE' ||
    entity.type === 'ARC_OF_ELLIPSE' ||
    entity.type === 'PARABOLA' ||
    entity.type === 'ARC_OF_PARABOLA' ||
    entity.type === 'HYPERBOLA' ||
    entity.type === 'ARC_OF_HYPERBOLA' ||
    entity.type === 'BSPLINE'
  ) {
    const polyPts = sampleSketchEntityPolyline(entity, 96);
    const hits: Point2D[] = [];
    for (let i = 0; i < polyPts.length - 1; i++) {
      const p1 = polyPts[i];
      const p2 = polyPts[i + 1];
      if (ray.axis === 'HORIZONTAL') {
        const dy1 = p1.y - ray.coord;
        const dy2 = p2.y - ray.coord;
        if ((dy1 <= 1e-6 && dy2 >= -1e-6) || (dy2 <= 1e-6 && dy1 >= -1e-6)) {
          const denom = p2.y - p1.y;
          const t = Math.abs(denom) < 1e-9 ? 0.5 : (ray.coord - p1.y) / denom;
          if (t >= -1e-4 && t <= 1 + 1e-4) {
            const ct = Math.max(0, Math.min(1, t));
            const ix = p1.x + ct * (p2.x - p1.x);
            if (!hits.some((h) => Math.hypot(h.x - ix, h.y - ray.coord) < 1e-3)) {
              hits.push({ x: ix, y: ray.coord });
            }
          }
        }
      } else {
        const dx1 = p1.x - ray.coord;
        const dx2 = p2.x - ray.coord;
        if ((dx1 <= 1e-6 && dx2 >= -1e-6) || (dx2 <= 1e-6 && dx1 >= -1e-6)) {
          const denom = p2.x - p1.x;
          const t = Math.abs(denom) < 1e-9 ? 0.5 : (ray.coord - p1.x) / denom;
          if (t >= -1e-4 && t <= 1 + 1e-4) {
            const ct = Math.max(0, Math.min(1, t));
            const iy = p1.y + ct * (p2.y - p1.y);
            if (!hits.some((h) => Math.hypot(h.x - ray.coord, h.y - iy) < 1e-3)) {
              hits.push({ x: ray.coord, y: iy });
            }
          }
        }
      }
    }
    return hits;
  }

  return [];
}

/**
 * 螢幕點至線段之垂直歐式距離 (像素)
 */
export function distToSegmentScreen(
  p: { x: number; y: number },
  v: { x: number; y: number },
  w: { x: number; y: number }
): number {
  const l2 = (w.x - v.x) ** 2 + (w.y - v.y) ** 2;
  if (l2 === 0) return Math.hypot(p.x - v.x, p.y - v.y);
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (v.x + t * (w.x - v.x)), p.y - (v.y + t * (w.y - v.y)));
}

export { hitTestSketchEntityScreen, type HitTestScreenOptions };
