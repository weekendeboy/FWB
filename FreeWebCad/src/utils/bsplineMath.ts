/**
 * 2D B-Spline 自由曲線數學運算與求交函式庫 (bsplineMath)
 * File: FreeWebCad/src/utils/bsplineMath.ts
 *
 * 封裝 B-Spline 節點向量展開、de Boor 數值求值、導數、Boehm 節點插入法、
 * 參數精確分割 (splitBSplineAtParam) 與線段/圓/圓弧求交運算。
 */

import { Point2D, SketchArcEntity, SketchBSplineEntity } from '../types/sketch';
import {
  intersectSegmentWithSegment,
  isPointOnArc,
} from './curveIntersections';

function generateBSplineId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createClampedKnotVector(degree: number, numPoles: number): number[] {
  const p = Math.max(1, degree);
  const n = numPoles;
  const m = n + p + 1;
  const knots = new Array<number>(m);

  for (let i = 0; i <= p; i++) knots[i] = 0;
  for (let i = n; i < m; i++) knots[i] = 1;

  const interior = n - p - 1;
  for (let j = 1; j <= interior; j++) {
    knots[p + j] = j / (interior + 1);
  }

  return knots;
}

export function getFlatKnotVector(bspline: SketchBSplineEntity): number[] {
  const p = Math.max(1, bspline.degree);
  const numPoles = bspline.poles.length;
  const expectedLen = numPoles + p + 1;

  if (bspline.knots && bspline.mults && bspline.knots.length === bspline.mults.length) {
    const flat: number[] = [];
    for (let i = 0; i < bspline.knots.length; i++) {
      const k = bspline.knots[i];
      const m = bspline.mults[i];
      for (let j = 0; j < m; j++) flat.push(k);
    }
    if (flat.length === expectedLen) return flat;
  }

  if (bspline.knots && bspline.knots.length === expectedLen) {
    return [...bspline.knots];
  }

  return createClampedKnotVector(p, numPoles);
}

export function evaluateBSpline(bspline: SketchBSplineEntity, t: number): Point2D {
  const p = Math.max(1, bspline.degree);
  const poles = bspline.poles;
  const N = poles.length;
  const hasExplicitFlat =
    (bspline.knots && bspline.mults && bspline.knots.length === bspline.mults.length) ||
    (bspline.knots && bspline.knots.length === N + p + 1);

  if (bspline.periodic && !hasExplicitFlat && N >= 2) {
    const effP = Math.max(1, Math.min(p, N - 1));
    const clampedT = Math.max(0, Math.min(1, t));
    const u = effP + clampedT * N;
    const k = Math.min(N + effP - 1, Math.max(effP, Math.floor(u)));

    const d: { x: number; y: number; w: number }[] = [];
    for (let i = 0; i <= effP; i++) {
      const rawIdx = k - effP + i;
      const wrappedIdx = ((rawIdx % N) + N) % N;
      const w =
        bspline.weights && bspline.weights[wrappedIdx] !== undefined
          ? bspline.weights[wrappedIdx]
          : 1;
      d.push({
        x: poles[wrappedIdx].x * w,
        y: poles[wrappedIdx].y * w,
        w,
      });
    }

    for (let r = 1; r <= effP; r++) {
      for (let m = effP; m >= r; m--) {
        const knotIdx = k - effP + m;
        const denom = effP + 1 - r;
        const alpha = denom > 1e-12 ? (u - knotIdx) / denom : 0;
        d[m] = {
          x: (1 - alpha) * d[m - 1].x + alpha * d[m].x,
          y: (1 - alpha) * d[m - 1].y + alpha * d[m].y,
          w: (1 - alpha) * d[m - 1].w + alpha * d[m].w,
        };
      }
    }

    const res = d[effP];
    const wSafe = Math.abs(res.w) > 1e-12 ? res.w : 1;
    return { x: res.x / wSafe, y: res.y / wSafe };
  }

  const U = getFlatKnotVector(bspline);

  const uMin = U[p];
  const uMax = U[N];
  const clampedT = Math.max(uMin, Math.min(uMax, t));

  let k = p;
  while (k < N && U[k + 1] <= clampedT) {
    k++;
  }
  if (k >= N) k = N - 1;

  const d: { x: number; y: number; w: number }[] = [];
  for (let i = 0; i <= p; i++) {
    const j = k - p + i;
    const w = bspline.weights && bspline.weights[j] !== undefined ? bspline.weights[j] : 1;
    d.push({
      x: poles[j].x * w,
      y: poles[j].y * w,
      w,
    });
  }

  for (let r = 1; r <= p; r++) {
    for (let m = p; m >= r; m--) {
      const knotIdx = k - p + m;
      const denom = U[knotIdx + p + 1 - r] - U[knotIdx];
      const alpha = denom > 1e-12 ? (clampedT - U[knotIdx]) / denom : 0;
      d[m] = {
        x: (1 - alpha) * d[m - 1].x + alpha * d[m].x,
        y: (1 - alpha) * d[m - 1].y + alpha * d[m].y,
        w: (1 - alpha) * d[m - 1].w + alpha * d[m].w,
      };
    }
  }

  const res = d[p];
  const wSafe = Math.abs(res.w) > 1e-12 ? res.w : 1;
  return { x: res.x / wSafe, y: res.y / wSafe };
}

export function evaluateBSplineDerivative(bspline: SketchBSplineEntity, t: number): Point2D {
  const delta = 1e-5;
  const pPlus = evaluateBSpline(bspline, t + delta);
  const pMinus = evaluateBSpline(bspline, t - delta);
  return {
    x: (pPlus.x - pMinus.x) / (2 * delta),
    y: (pPlus.y - pMinus.y) / (2 * delta),
  };
}

export function insertKnotBoehm(bspline: SketchBSplineEntity, uBar: number): SketchBSplineEntity {
  const p = Math.max(1, bspline.degree);
  const poles = bspline.poles;
  const N = poles.length;
  const U = getFlatKnotVector(bspline);

  let k = p;
  while (k < N && U[k + 1] <= uBar) {
    k++;
  }
  if (k >= N) k = N - 1;

  const newU = [...U.slice(0, k + 1), uBar, ...U.slice(k + 1)];
  const newPoles: Point2D[] = [];
  const newWeights: number[] = [];

  const getPW = (idx: number) => {
    const w = bspline.weights && bspline.weights[idx] !== undefined ? bspline.weights[idx] : 1;
    return { x: poles[idx].x * w, y: poles[idx].y * w, w };
  };

  for (let i = 0; i <= N; i++) {
    if (i <= k - p) {
      const pw = getPW(i);
      newPoles.push({ x: pw.x / pw.w, y: pw.y / pw.w });
      newWeights.push(pw.w);
    } else if (i <= k) {
      const denom = U[i + p] - U[i];
      const alpha = denom > 1e-12 ? (uBar - U[i]) / denom : 0;
      const pwPrev = getPW(i - 1);
      const pwCur = getPW(i);
      const wNew = (1 - alpha) * pwPrev.w + alpha * pwCur.w;
      const xNew = (1 - alpha) * pwPrev.x + alpha * pwCur.x;
      const yNew = (1 - alpha) * pwPrev.y + alpha * pwCur.y;
      const wSafe = Math.abs(wNew) > 1e-12 ? wNew : 1;
      newPoles.push({ x: xNew / wSafe, y: yNew / wSafe });
      newWeights.push(wNew);
    } else {
      const pw = getPW(i - 1);
      newPoles.push({ x: pw.x / pw.w, y: pw.y / pw.w });
      newWeights.push(pw.w);
    }
  }

  return {
    ...bspline,
    poles: newPoles,
    knots: newU,
    mults: undefined,
    weights: bspline.weights ? newWeights : undefined,
  };
}

export function splitBSplineAtParam(
  bspline: SketchBSplineEntity,
  tCut: number
): [SketchBSplineEntity, SketchBSplineEntity] {
  const p = Math.max(1, bspline.degree);
  const U = getFlatKnotVector(bspline);
  const uMin = U[p];
  const uMax = U[bspline.poles.length];

  const clampedCut = Math.max(uMin + 1e-4, Math.min(uMax - 1e-4, tCut));

  let current = bspline;
  let mult = 0;
  for (const u of getFlatKnotVector(current)) {
    if (Math.abs(u - clampedCut) < 1e-6) mult++;
  }

  const needed = Math.max(0, p - mult);
  for (let step = 0; step < needed; step++) {
    current = insertKnotBoehm(current, clampedCut);
  }

  const finalU = getFlatKnotVector(current);
  const finalPoles = current.poles;
  const finalWeights = current.weights;

  let firstIdx = -1;
  for (let i = 0; i < finalU.length; i++) {
    if (Math.abs(finalU[i] - clampedCut) < 1e-6) {
      firstIdx = i;
      break;
    }
  }

  const leftPoles = finalPoles.slice(0, firstIdx);
  const leftKnotsRaw = [...finalU.slice(0, firstIdx + p), clampedCut];
  const leftRange = clampedCut - uMin;
  const leftKnots = leftKnotsRaw.map((u) => (leftRange > 1e-12 ? (u - uMin) / leftRange : 0));
  const leftWeights = finalWeights ? finalWeights.slice(0, firstIdx) : undefined;

  const leftBSpline: SketchBSplineEntity = {
    id: generateBSplineId('bsp-left'),
    type: 'BSPLINE',
    degree: p,
    poles: leftPoles,
    knots: leftKnots,
    weights: leftWeights,
    periodic: false,
    isConstruction: bspline.isConstruction,
  };

  const rightPoles = finalPoles.slice(firstIdx - 1);
  const rightKnotsRaw = [clampedCut, ...finalU.slice(firstIdx, firstIdx + rightPoles.length + p)];
  const rightRange = uMax - clampedCut;
  const rightKnots = rightKnotsRaw.map((u) => (rightRange > 1e-12 ? (u - clampedCut) / rightRange : 0));
  const rightWeights = finalWeights ? finalWeights.slice(firstIdx - 1) : undefined;

  const rightBSpline: SketchBSplineEntity = {
    id: generateBSplineId('bsp-right'),
    type: 'BSPLINE',
    degree: p,
    poles: rightPoles,
    knots: rightKnots,
    weights: rightWeights,
    periodic: false,
    isConstruction: bspline.isConstruction,
  };

  return [leftBSpline, rightBSpline];
}

export function intersectSegmentWithBSpline(
  p1: Point2D,
  p2: Point2D,
  bspline: SketchBSplineEntity
): { point: Point2D; tSeg: number; tBSpline: number }[] {
  const steps = 64;
  const samples: Point2D[] = [];
  for (let i = 0; i <= steps; i++) {
    samples.push(evaluateBSpline(bspline, i / steps));
  }

  const results: { point: Point2D; tSeg: number; tBSpline: number }[] = [];

  for (let i = 0; i < steps; i++) {
    const s1 = samples[i];
    const s2 = samples[i + 1];
    const inter = intersectSegmentWithSegment(p1, p2, s1, s2);
    if (inter) {
      let tLow = i / steps;
      let tHigh = (i + 1) / steps;

      const g = (t: number) => {
        const pt = evaluateBSpline(bspline, t);
        return (p2.y - p1.y) * (pt.x - p1.x) - (p2.x - p1.x) * (pt.y - p1.y);
      };

      let gLow = g(tLow);
      for (let iter = 0; iter < 16; iter++) {
        const mid = (tLow + tHigh) / 2;
        const gMid = g(mid);
        if (Math.abs(gMid) < 1e-9) {
          tLow = mid;
          break;
        }
        if (gLow * gMid <= 0) {
          tHigh = mid;
        } else {
          tLow = mid;
          gLow = gMid;
        }
      }

      const tBSpline = (tLow + tHigh) / 2;
      const pt = evaluateBSpline(bspline, tBSpline);

      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const lenSq = dx * dx + dy * dy;
      const tSeg = lenSq > 1e-12 ? ((pt.x - p1.x) * dx + (pt.y - p1.y) * dy) / lenSq : 0;

      if (tSeg >= -1e-4 && tSeg <= 1 + 1e-4) {
        if (!results.some((r) => Math.hypot(r.point.x - pt.x, r.point.y - pt.y) < 1e-3)) {
          results.push({
            point: pt,
            tSeg: Math.max(0, Math.min(1, tSeg)),
            tBSpline,
          });
        }
      }
    }
  }

  return results;
}

export function intersectCircleWithBSpline(
  center: Point2D,
  radius: number,
  bspline: SketchBSplineEntity
): { point: Point2D; tBSpline: number }[] {
  const steps = 64;
  const f = (t: number) => {
    const pt = evaluateBSpline(bspline, t);
    const dx = pt.x - center.x;
    const dy = pt.y - center.y;
    return dx * dx + dy * dy - radius * radius;
  };

  const results: { point: Point2D; tBSpline: number }[] = [];
  let prevVal = f(0);

  for (let i = 0; i < steps; i++) {
    const t0 = i / steps;
    const t1 = (i + 1) / steps;
    const val1 = f(t1);

    if (prevVal * val1 <= 0) {
      let low = t0;
      let high = t1;
      let fLow = prevVal;
      for (let iter = 0; iter < 16; iter++) {
        const mid = (low + high) / 2;
        const fMid = f(mid);
        if (Math.abs(fMid) < 1e-9) {
          low = mid;
          break;
        }
        if (fLow * fMid <= 0) {
          high = mid;
        } else {
          low = mid;
          fLow = fMid;
        }
      }
      const tBSpline = (low + high) / 2;
      const pt = evaluateBSpline(bspline, tBSpline);
      if (!results.some((r) => Math.hypot(r.point.x - pt.x, r.point.y - pt.y) < 1e-3)) {
        results.push({ point: pt, tBSpline });
      }
    }
    prevVal = val1;
  }

  return results;
}

export function intersectArcWithBSpline(
  arc: SketchArcEntity,
  bspline: SketchBSplineEntity
): { point: Point2D; tBSpline: number }[] {
  const circInter = intersectCircleWithBSpline(arc.center, arc.radius, bspline);
  return circInter.filter((item) => isPointOnArc(item.point, arc));
}
