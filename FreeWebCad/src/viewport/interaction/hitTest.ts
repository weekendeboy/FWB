/**
 * 2D 草圖圖元幾何命中檢測與最近點投影計算器 (Hit Test & Closest Point Engine)
 * File: FreeWebCad/src/viewport/interaction/hitTest.ts
 *
 * 規格說明：
 * 1. 支援所有 2D 草圖圖元之世界座標與螢幕座標精確命中測試 (Hit Test)：
 *    - 直線 (LINE)、圓形 (CIRCLE)、圓弧 (ARC)、槽口 (SLOT)
 *    - 橢圓 (ELLIPSE)、部分橢圓弧 (ARC_OF_ELLIPSE)
 *    - 拋物線/雙曲線 (PARABOLA / ARC_OF_PARABOLA / HYPERBOLA)
 *    - B-Spline 自由曲線 (BSPLINE，以 De Boor 演算法精確採樣與迭代求最近點)
 * 2. 螢幕像素半徑預設為 8px，支援自適應縮放解析度。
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
  SketchBSplineEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
} from '../../types/sketch';

function localArcStartPoint(arc: SketchArcEntity): Point2D {
  return {
    x: arc.center.x + arc.radius * Math.cos(arc.startAngle),
    y: arc.center.y + arc.radius * Math.sin(arc.startAngle),
  };
}

function localArcEndPoint(arc: SketchArcEntity): Point2D {
  return {
    x: arc.center.x + arc.radius * Math.cos(arc.endAngle),
    y: arc.center.y + arc.radius * Math.sin(arc.endAngle),
  };
}

/**
 * 點到線段之最近點與距離
 */
export function distancePointToLineSegment(
  p: Point2D,
  a: Point2D,
  b: Point2D
): { distance: number; projection: Point2D; t: number } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) {
    return {
      distance: Math.hypot(p.x - a.x, p.y - a.y),
      projection: { x: a.x, y: a.y },
      t: 0,
    };
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const proj = { x: a.x + t * dx, y: a.y + t * dy };
  return {
    distance: Math.hypot(p.x - proj.x, p.y - proj.y),
    projection: proj,
    t,
  };
}

/**
 * 計算點至橢圓之最近點 (Closest Point on Ellipse)
 */
export function closestPointOnEllipse(
  p: Point2D,
  center: Point2D,
  majorRadius: number,
  minorRadius: number,
  rotation: number
): { distance: number; point: Point2D; angle: number } {
  const a = Math.max(1e-6, Math.abs(majorRadius));
  const b = Math.max(1e-6, Math.abs(minorRadius));
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  // 轉換至橢圓中心局部主軸座標系
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  const u = dx * cos + dy * sin;
  const v = -dx * sin + dy * cos;

  if (Math.hypot(u, v) < 1e-9) {
    const pt = {
      x: center.x + a * cos,
      y: center.y + a * sin,
    };
    return { distance: Math.hypot(p.x - pt.x, p.y - pt.y), point: pt, angle: 0 };
  }

  // 初始參數角度猜測值
  let t = Math.atan2(v / b, u / a);

  // Newton-Raphson 迭代求正交最近點 (4 次迭代足達微米級)
  for (let iter = 0; iter < 4; iter++) {
    const cost = Math.cos(t);
    const sint = Math.sin(t);
    const f = (a * a - b * b) * sint * cost - u * a * sint + v * b * cost;
    const fPrime = (a * a - b * b) * (cost * cost - sint * sint) - u * a * cost - v * b * sint;
    if (Math.abs(fPrime) < 1e-10) break;
    const delta = f / fPrime;
    t -= delta;
    if (Math.abs(delta) < 1e-7) break;
  }

  const localX = a * Math.cos(t);
  const localY = b * Math.sin(t);

  const worldX = center.x + localX * cos - localY * sin;
  const worldY = center.y + localX * sin + localY * cos;
  const worldPt = { x: worldX, y: worldY };

  return {
    distance: Math.hypot(p.x - worldX, p.y - worldY),
    point: worldPt,
    angle: t,
  };
}

/**
 * 計算點至部分橢圓弧之最近點 (Closest Point on Arc of Ellipse)
 */
export function closestPointOnArcOfEllipse(
  p: Point2D,
  center: Point2D,
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  startAngle: number,
  endAngle: number
): { distance: number; point: Point2D; angle: number } {
  const fullRes = closestPointOnEllipse(p, center, majorRadius, minorRadius, rotation);
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const a = Math.max(1e-6, Math.abs(majorRadius));
  const b = Math.max(1e-6, Math.abs(minorRadius));

  // 檢查 angle 是否在 [startAngle, endAngle] 逆時針區間內
  const sweep = ((endAngle - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
  const diff = ((fullRes.angle - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);

  if (diff <= effectiveSweep + 1e-4) {
    return fullRes;
  }

  // 落在弧外，則最近點必為兩端點之一
  const pStartLocal = { x: a * Math.cos(startAngle), y: b * Math.sin(startAngle) };
  const pEndLocal = { x: a * Math.cos(endAngle), y: b * Math.sin(endAngle) };

  const startPt: Point2D = {
    x: center.x + pStartLocal.x * cos - pStartLocal.y * sin,
    y: center.y + pStartLocal.x * sin + pStartLocal.y * cos,
  };
  const endPt: Point2D = {
    x: center.x + pEndLocal.x * cos - pEndLocal.y * sin,
    y: center.y + pEndLocal.x * sin + pEndLocal.y * cos,
  };

  const dStart = Math.hypot(p.x - startPt.x, p.y - startPt.y);
  const dEnd = Math.hypot(p.x - endPt.x, p.y - endPt.y);

  if (dStart <= dEnd) {
    return { distance: dStart, point: startPt, angle: startAngle };
  } else {
    return { distance: dEnd, point: endPt, angle: endAngle };
  }
}

/**
 * 計算點至拋物線弧之最近點 (Closest Point on Parabola Arc)
 * 拋物線標準方程 (局部座標): u = v^2 / (4p)
 */
export function closestPointOnParabola(
  p: Point2D,
  vertex: Point2D,
  focalLength: number,
  rotation: number,
  startParam = -50,
  endParam = 50
): { distance: number; point: Point2D; param: number } {
  const pVal = Math.max(1e-4, Math.abs(focalLength));
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  const dx = p.x - vertex.x;
  const dy = p.y - vertex.y;
  const u0 = dx * cos + dy * sin;
  const v0 = -dx * sin + dy * cos;

  // 對應 v 參數之 Newton-Raphson 求解
  let v = Math.max(Math.min(startParam, endParam), Math.min(Math.max(startParam, endParam), v0));
  for (let i = 0; i < 5; i++) {
    const f = (v * v * v) / (4 * pVal * pVal) + (1 - u0 / (2 * pVal)) * v - v0;
    const fPrime = (3 * v * v) / (4 * pVal * pVal) + (1 - u0 / (2 * pVal));
    if (Math.abs(fPrime) < 1e-10) break;
    const dv = f / fPrime;
    v -= dv;
    if (Math.abs(dv) < 1e-6) break;
  }

  const minP = Math.min(startParam, endParam);
  const maxP = Math.max(startParam, endParam);
  v = Math.max(minP, Math.min(maxP, v));

  const u = (v * v) / (4 * pVal);
  const worldX = vertex.x + u * cos - v * sin;
  const worldY = vertex.y + u * sin + v * cos;
  const worldPt = { x: worldX, y: worldY };

  return {
    distance: Math.hypot(p.x - worldX, p.y - worldY),
    point: worldPt,
    param: v,
  };
}

/**
 * 計算點至雙曲線弧之最近點 (Closest Point on Hyperbola)
 * 局部座標：u = a * cosh(t), v = b * sinh(t)
 */
export function closestPointOnHyperbola(
  p: Point2D,
  center: Point2D,
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  startParam = -2,
  endParam = 2
): { distance: number; point: Point2D; param: number } {
  const a = Math.max(1e-4, Math.abs(majorRadius));
  const b = Math.max(1e-4, Math.abs(minorRadius));
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);

  const dx = p.x - center.x;
  const dy = p.y - center.y;
  const u0 = dx * cos + dy * sin;
  const v0 = -dx * sin + dy * cos;

  // 採樣尋優
  let bestDist = Infinity;
  let bestT = 0;
  let bestPt: Point2D = { x: center.x, y: center.y };
  const SAMPLES = 32;
  const tMin = Math.min(startParam, endParam);
  const tMax = Math.max(startParam, endParam);

  for (let i = 0; i <= SAMPLES; i++) {
    const t = tMin + ((tMax - tMin) * i) / SAMPLES;
    const u = a * Math.cosh(t);
    const v = b * Math.sinh(t);
    const d = Math.hypot(u - u0, v - v0);
    if (d < bestDist) {
      bestDist = d;
      bestT = t;
      bestPt = {
        x: center.x + u * cos - v * sin,
        y: center.y + u * sin + v * cos,
      };
    }
  }

  return { distance: Math.hypot(p.x - bestPt.x, p.y - bestPt.y), point: bestPt, param: bestT };
}

/**
 * 建立標準 Clamped Uniform Knot Vector
 */
export function buildClampedKnotVector(numPoles: number, degree: number): number[] {
  const p = Math.max(1, Math.min(degree, numPoles - 1));
  const n = numPoles - 1;
  const m = n + p + 1;
  const knots: number[] = new Array(m + 1);

  for (let i = 0; i <= p; i++) {
    knots[i] = 0;
  }
  const numInternal = m - 2 * p;
  for (let i = 1; i < numInternal; i++) {
    knots[p + i] = i / numInternal;
  }
  for (let i = m - p; i <= m; i++) {
    knots[i] = 1;
  }
  return knots;
}

/**
 * De Boor 演算法單點求值
 */
export function evaluateBSplinePoint(
  u: number,
  poles: Point2D[],
  degree: number,
  knots?: number[],
  _periodic = false
): Point2D {
  if (poles.length === 0) return { x: 0, y: 0 };
  if (poles.length === 1) return { ...poles[0] };

  const p = Math.max(1, Math.min(degree, poles.length - 1));
  const knotVec = knots && knots.length === poles.length + p + 1 ? knots : buildClampedKnotVector(poles.length, p);

  const clampedU = Math.max(knotVec[0], Math.min(knotVec[knotVec.length - 1], u));

  // 尋找 knot span k 使得 knots[k] <= u < knots[k+1]
  const n = poles.length - 1;
  let k = p;
  if (clampedU >= knotVec[n + 1]) {
    k = n;
  } else {
    for (let i = p; i <= n; i++) {
      if (clampedU >= knotVec[i] && clampedU < knotVec[i + 1]) {
        k = i;
        break;
      }
    }
  }

  const d: Point2D[] = [];
  for (let j = 0; j <= p; j++) {
    d[j] = { ...poles[k - p + j] };
  }

  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const idx = k - p + j;
      const denom = knotVec[idx + p - r + 1] - knotVec[idx];
      const alpha = denom === 0 ? 0 : (clampedU - knotVec[idx]) / denom;
      d[j] = {
        x: (1 - alpha) * d[j - 1].x + alpha * d[j].x,
        y: (1 - alpha) * d[j - 1].y + alpha * d[j].y,
      };
    }
  }

  return d[p];
}

/**
 * B-Spline 整曲線採樣點生成
 */
export function evaluateBSplineSamples(
  poles: Point2D[],
  degree: number,
  knots?: number[],
  periodic = false,
  numSamples = 64
): Point2D[] {
  if (poles.length === 0) return [];
  if (poles.length === 1) return [{ ...poles[0] }];
  const steps = Math.max(8, numSamples);
  const pts: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    pts.push(evaluateBSplinePoint(u, poles, degree, knots, periodic));
  }
  return pts;
}

/**
 * 計算點至 B-Spline 之最近點 (Closest Point on BSpline)
 */
export function closestPointOnBSpline(
  p: Point2D,
  poles: Point2D[],
  degree: number,
  knots?: number[],
  periodic = false,
  numSamples = 64
): { distance: number; point: Point2D; param: number } {
  if (poles.length === 0) {
    return { distance: Infinity, point: { x: 0, y: 0 }, param: 0 };
  }
  if (poles.length === 1) {
    return {
      distance: Math.hypot(p.x - poles[0].x, p.y - poles[0].y),
      point: { ...poles[0] },
      param: 0,
    };
  }

  const samples = evaluateBSplineSamples(poles, degree, knots, periodic, numSamples);
  let bestDist = Infinity;
  let bestProj: Point2D = samples[0];
  let bestU = 0;

  for (let i = 0; i < samples.length - 1; i++) {
    const res = distancePointToLineSegment(p, samples[i], samples[i + 1]);
    if (res.distance < bestDist) {
      bestDist = res.distance;
      bestProj = res.projection;
      bestU = (i + res.t) / (samples.length - 1);
    }
  }

  // 局部微調優化 2 步
  const step = 0.5 / (samples.length - 1);
  const u1 = Math.max(0, bestU - step);
  const u2 = Math.min(1, bestU + step);
  const pt1 = evaluateBSplinePoint(u1, poles, degree, knots, periodic);
  const pt2 = evaluateBSplinePoint(u2, poles, degree, knots, periodic);
  const d1 = Math.hypot(p.x - pt1.x, p.y - pt1.y);
  const d2 = Math.hypot(p.x - pt2.x, p.y - pt2.y);

  if (d1 < bestDist) {
    bestDist = d1;
    bestProj = pt1;
    bestU = u1;
  }
  if (d2 < bestDist) {
    bestDist = d2;
    bestProj = pt2;
    bestU = u2;
  }

  return { distance: bestDist, point: bestProj, param: bestU };
}

/**
 * 統一通用圖元命中檢測
 */
export function hitTestEntity(
  entity: SketchEntity,
  pt: Point2D,
  threshold: number
): { hit: boolean; distance: number; closestPoint: Point2D } {
  switch (entity.type) {
    case 'POINT': {
      const p = entity as { position: Point2D };
      const d = Math.hypot(pt.x - p.position.x, pt.y - p.position.y);
      return { hit: d <= threshold, distance: d, closestPoint: { ...p.position } };
    }
    case 'LINE': {
      const l = entity as SketchLineEntity;
      const res = distancePointToLineSegment(pt, l.start, l.end);
      return { hit: res.distance <= threshold, distance: res.distance, closestPoint: res.projection };
    }
    case 'CIRCLE': {
      const c = entity as SketchCircleEntity;
      const cd = Math.hypot(pt.x - c.center.x, pt.y - c.center.y);
      const d = Math.abs(cd - c.radius);
      const ang = Math.atan2(pt.y - c.center.y, pt.x - c.center.x);
      const proj = {
        x: c.center.x + c.radius * Math.cos(ang),
        y: c.center.y + c.radius * Math.sin(ang),
      };
      return { hit: d <= threshold, distance: d, closestPoint: proj };
    }
    case 'ARC': {
      const a = entity as SketchArcEntity;
      const cd = Math.hypot(pt.x - a.center.x, pt.y - a.center.y);
      const dCirc = Math.abs(cd - a.radius);
      const ang = Math.atan2(pt.y - a.center.y, pt.x - a.center.x);

      const sweep = ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
      const diff = ((ang - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);

      if (diff <= effectiveSweep + 1e-4) {
        const proj = {
          x: a.center.x + a.radius * Math.cos(ang),
          y: a.center.y + a.radius * Math.sin(ang),
        };
        return { hit: dCirc <= threshold, distance: dCirc, closestPoint: proj };
      }

      const sp = localArcStartPoint(a);
      const ep = localArcEndPoint(a);
      const dS = Math.hypot(pt.x - sp.x, pt.y - sp.y);
      const dE = Math.hypot(pt.x - ep.x, pt.y - ep.y);
      if (dS <= dE) {
        return { hit: dS <= threshold, distance: dS, closestPoint: sp };
      } else {
        return { hit: dE <= threshold, distance: dE, closestPoint: ep };
      }
    }
    case 'SLOT': {
      const s = entity as SketchSlotEntity;
      const c1 = s.center1;
      const c2 = s.center2;
      const r = s.radius;
      const lineRes = distancePointToLineSegment(pt, c1, c2);
      const d = Math.abs(lineRes.distance - r);
      // 外框法向投影
      return { hit: d <= threshold, distance: d, closestPoint: lineRes.projection };
    }
    case 'ELLIPSE': {
      const el = entity as SketchEllipseEntity;
      const res = closestPointOnEllipse(pt, el.center, el.majorRadius, el.minorRadius, el.rotation);
      return { hit: res.distance <= threshold, distance: res.distance, closestPoint: res.point };
    }
    case 'ARC_OF_ELLIPSE': {
      const ael = entity as SketchArcOfEllipseEntity;
      const res = closestPointOnArcOfEllipse(
        pt,
        ael.center,
        ael.majorRadius,
        ael.minorRadius,
        ael.rotation,
        ael.startAngle,
        ael.endAngle
      );
      return { hit: res.distance <= threshold, distance: res.distance, closestPoint: res.point };
    }
    case 'PARABOLA':
    case 'ARC_OF_PARABOLA': {
      const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
      const sp = 'startParam' in par ? par.startParam : -50;
      const ep = 'endParam' in par ? par.endParam : 50;
      const res = closestPointOnParabola(pt, par.vertex, par.focalLength, par.rotation, sp, ep);
      return { hit: res.distance <= threshold, distance: res.distance, closestPoint: res.point };
    }
    case 'HYPERBOLA':
    case 'ARC_OF_HYPERBOLA': {
      const hyp = entity as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
      const sp = 'startParam' in hyp ? hyp.startParam : -2;
      const ep = 'endParam' in hyp ? hyp.endParam : 2;
      const res = closestPointOnHyperbola(pt, hyp.center, hyp.majorRadius, hyp.minorRadius, hyp.rotation, sp, ep);
      return { hit: res.distance <= threshold, distance: res.distance, closestPoint: res.point };
    }
    case 'BSPLINE': {
      const bsp = entity as SketchBSplineEntity;
      const res = closestPointOnBSpline(pt, bsp.poles, bsp.degree, bsp.knots, bsp.periodic);
      return { hit: res.distance <= threshold, distance: res.distance, closestPoint: res.point };
    }
    default:
      return { hit: false, distance: Infinity, closestPoint: { x: 0, y: 0 } };
  }
}

export interface HitTestScreenOptions {
  thresholdPixels?: number;
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null;
  screenToSketch?: (sx: number, sy: number) => Point2D | null;
  sketchCursor?: Point2D | null;
}

export interface ClosestEntityHit {
  entity: SketchEntity;
  distance: number;
}

/**
 * 計算螢幕點到單一草圖圖元的最小螢幕距離（px），支援全 12 種草圖圖元
 */
export function computeScreenDistanceToEntity(
  entity: SketchEntity,
  screenPt: Point2D,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
): number {
  if (entity.type === 'POINT') {
    const p = entity as { position: Point2D };
    const scr = sketchToScreen(p.position);
    return scr ? Math.hypot(scr.x - screenPt.x, scr.y - screenPt.y) : Infinity;
  }

  // 多點採樣至螢幕判定
  const SAMPLES = entity.type === 'BSPLINE' ? 64 : 32;
  const samplePts: Point2D[] = [];

  switch (entity.type) {
    case 'LINE': {
      const l = entity as SketchLineEntity;
      samplePts.push(l.start, l.end);
      break;
    }
    case 'CIRCLE': {
      const c = entity as SketchCircleEntity;
      for (let i = 0; i <= SAMPLES; i++) {
        const ang = (i * 2 * Math.PI) / SAMPLES;
        samplePts.push({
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
      for (let i = 0; i <= SAMPLES; i++) {
        const ang = a.startAngle + (effSweep * i) / SAMPLES;
        samplePts.push({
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
        for (let i = 0; i <= SAMPLES; i++) {
          const ang = (i * 2 * Math.PI) / SAMPLES;
          samplePts.push({
            x: s.center1.x + s.radius * Math.cos(ang),
            y: s.center1.y + s.radius * Math.sin(ang),
          });
        }
      } else {
        const baseAng = Math.atan2(dy, dx);
        const capSteps = 16;
        // 半圓端蓋 2 (center2: baseAng - PI/2 -> baseAng + PI/2)
        for (let i = 0; i <= capSteps; i++) {
          const ang = baseAng - Math.PI / 2 + (Math.PI * i) / capSteps;
          samplePts.push({
            x: s.center2.x + s.radius * Math.cos(ang),
            y: s.center2.y + s.radius * Math.sin(ang),
          });
        }
        // 半圓端蓋 1 (center1: baseAng + PI/2 -> baseAng + 3*PI/2)
        for (let i = 0; i <= capSteps; i++) {
          const ang = baseAng + Math.PI / 2 + (Math.PI * i) / capSteps;
          samplePts.push({
            x: s.center1.x + s.radius * Math.cos(ang),
            y: s.center1.y + s.radius * Math.sin(ang),
          });
        }
        if (samplePts.length > 0) {
          samplePts.push({ ...samplePts[0] });
        }
      }
      break;
    }
    case 'ELLIPSE': {
      const el = entity as SketchEllipseEntity;
      const cos = Math.cos(el.rotation);
      const sin = Math.sin(el.rotation);
      for (let i = 0; i <= SAMPLES; i++) {
        const ang = (i * 2 * Math.PI) / SAMPLES;
        const lx = el.majorRadius * Math.cos(ang);
        const ly = el.minorRadius * Math.sin(ang);
        samplePts.push({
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
      for (let i = 0; i <= SAMPLES; i++) {
        const ang = ael.startAngle + (effSweep * i) / SAMPLES;
        const lx = ael.majorRadius * Math.cos(ang);
        const ly = ael.minorRadius * Math.sin(ang);
        samplePts.push({
          x: ael.center.x + lx * cos - ly * sin,
          y: ael.center.y + lx * sin + ly * cos,
        });
      }
      break;
    }
    case 'PARABOLA':
    case 'ARC_OF_PARABOLA': {
      const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
      const sp = 'startParam' in par ? par.startParam : -40;
      const ep = 'endParam' in par ? par.endParam : 40;
      const cos = Math.cos(par.rotation);
      const sin = Math.sin(par.rotation);
      for (let i = 0; i <= SAMPLES; i++) {
        const v = sp + ((ep - sp) * i) / SAMPLES;
        const u = (v * v) / (4 * Math.max(1e-4, par.focalLength));
        samplePts.push({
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
      for (let i = 0; i <= SAMPLES; i++) {
        const t = sp + ((ep - sp) * i) / SAMPLES;
        const lx = hyp.majorRadius * Math.cosh(t);
        const ly = hyp.minorRadius * Math.sinh(t);
        samplePts.push({
          x: hyp.center.x + lx * cos - ly * sin,
          y: hyp.center.y + lx * sin + ly * cos,
        });
      }
      break;
    }
    case 'BSPLINE': {
      const bsp = entity as SketchBSplineEntity;
      const pts = evaluateBSplineSamples(bsp.poles, bsp.degree, bsp.knots, bsp.periodic, SAMPLES);
      samplePts.push(...pts);
      if (bsp.periodic && pts.length > 1) {
        samplePts.push({ ...pts[0] });
      }
      break;
    }
    default:
      break;
  }

  let minDist = Infinity;
  for (let i = 0; i < samplePts.length - 1; i++) {
    const s1 = sketchToScreen(samplePts[i]);
    const s2 = sketchToScreen(samplePts[i + 1]);
    if (s1 && s2) {
      const d = distancePointToLineSegment(screenPt, s1, s2).distance;
      if (d < minDist) {
        minDist = d;
      }
    }
  }

  return minDist;
}

/**
 * 搜尋距離螢幕點擊座標最近的草圖圖元；距離門檻內若差值 <= 0.5px 則優先回傳較晚建立者
 */
export function findClosestEntityScreen(
  entities: Record<string, SketchEntity> | SketchEntity[],
  screenPt: Point2D,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  thresholdPixels = 8,
  filter?: (entity: SketchEntity) => boolean
): ClosestEntityHit | null {
  const list = Array.isArray(entities) ? entities : Object.values(entities);
  let best: ClosestEntityHit | null = null;
  let minDist = Infinity;

  for (const entity of list) {
    if (filter && !filter(entity)) continue;
    const dist = computeScreenDistanceToEntity(entity, screenPt, sketchToScreen);
    if (dist > thresholdPixels) continue;

    if (!best) {
      best = { entity, distance: dist };
      minDist = dist;
    } else if (dist < minDist - 0.5) {
      best = { entity, distance: dist };
      minDist = dist;
    } else if (dist <= minDist + 0.5) {
      // 在 0.5px 誤差帶內優先選擇較晚建立的圖元
      best = { entity, distance: dist };
      if (dist < minDist) minDist = dist;
    }
  }

  return best;
}

/**
 * 2D 螢幕像素級草圖圖元命中測試 (統一支援全 12 種草圖圖元與雙簽章多載)
 */
export function hitTestSketchEntityScreen(
  entity: SketchEntity,
  screenPt: Point2D,
  options: HitTestScreenOptions
): boolean;
export function hitTestSketchEntityScreen(
  entity: SketchEntity,
  screenPt: Point2D,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  pixelThreshold?: number
): boolean;
export function hitTestSketchEntityScreen(
  entity: SketchEntity,
  screenPt: Point2D,
  optionsOrSketchToScreen:
    | HitTestScreenOptions
    | ((p: Point2D) => { x: number; y: number } | null),
  pixelThreshold = 8
): boolean {
  const sketchToScreen =
    typeof optionsOrSketchToScreen === 'function'
      ? optionsOrSketchToScreen
      : optionsOrSketchToScreen.sketchToScreen;
  const effectiveThreshold =
    typeof optionsOrSketchToScreen === 'function'
      ? pixelThreshold
      : (optionsOrSketchToScreen.thresholdPixels ?? 8);

  return computeScreenDistanceToEntity(entity, screenPt, sketchToScreen) <= effectiveThreshold;
}
