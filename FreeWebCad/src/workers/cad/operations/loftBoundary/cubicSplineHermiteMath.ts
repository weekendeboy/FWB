/**
 * 多導引放樣與邊界曲面共用樣條數學求解器與型別契約
 * File: FreeWebCad/src/workers/cad/operations/loftBoundary/cubicSplineHermiteMath.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Wire,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
export * from './loftBoundaryTypes';
import {
  type CubicBSpline3DData,
  addVec,
  subVec,
  scaleVec,
  vecDist,
  normalizeVec,
} from './loftBoundaryTypes';
import type { Vector3D } from '../../../../types/math';

// ============================================================================

export function computeChebyshevParameters(stationCount: number): number[] {
  const n = Math.max(2, Math.round(stationCount));
  const t = new Array<number>(n);
  for (let k = 0; k < n; k++) {
    t[k] = 0.5 * (1 - Math.cos((Math.PI * k) / (n - 1)));
  }
  t[0] = 0;
  t[n - 1] = 1;
  return t;
}

export function clampTangencyWeight(
  weight: number,
  allowLowWeight = false
): { weight: number; recommendedStationCount: number; clamped: boolean } {
  const raw = Number.isFinite(weight) ? weight : 1.0;
  const lo = allowLowWeight ? 0.4 : 0.6;
  const hi = 2.5;
  const clampedVal = Math.max(lo, Math.min(hi, raw));
  const clamped = Math.abs(clampedVal - raw) > 1e-12;
  const recommendedStationCount = clampedVal < 0.6 ? 15 : 9;
  return {
    weight: clampedVal,
    recommendedStationCount,
    clamped,
  };
}

// ============================================================================
// 4 & 9. 純 TS O(N) 三次 C² B-Spline 與週期性／夾持殘差插值求解器
// ============================================================================

function evaluateBSplineBasis(span: number, u: number, degree: number, knotsU: number[]): number[] {
  const N = new Array<number>(degree + 1).fill(0);
  const left = new Array<number>(degree + 1).fill(0);
  const right = new Array<number>(degree + 1).fill(0);
  N[0] = 1;
  for (let j = 1; j <= degree; j++) {
    left[j] = u - knotsU[span + 1 - j];
    right[j] = knotsU[span + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = Math.abs(denom) > 1e-15 ? N[r] / denom : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return N;
}

function solveTridiagonalThomas(
  sub: readonly number[],
  diag: readonly number[],
  sup: readonly number[],
  rhs: readonly number[]
): number[] {
  const n = diag.length;
  if (n === 0) return [];
  const d = diag.slice();
  const r = rhs.slice();
  for (let i = 1; i < n; i++) {
    const den = Math.abs(d[i - 1]) > 1e-15 ? d[i - 1] : 1e-15;
    const f = sub[i] / den;
    d[i] -= f * sup[i - 1];
    r[i] -= f * r[i - 1];
  }
  const x = new Array<number>(n).fill(0);
  const lastDen = Math.abs(d[n - 1]) > 1e-15 ? d[n - 1] : 1e-15;
  x[n - 1] = r[n - 1] / lastDen;
  for (let i = n - 2; i >= 0; i--) {
    const den = Math.abs(d[i]) > 1e-15 ? d[i] : 1e-15;
    x[i] = (r[i] - sup[i] * x[i + 1]) / den;
  }
  return x;
}

function solveCyclicTridiagonal(
  alpha: readonly number[],
  beta: readonly number[],
  gamma: readonly number[],
  rhs: readonly number[]
): number[] {
  const n = beta.length;
  if (n === 0) return [];
  if (n === 1) return [rhs[0] / Math.max(1e-15, beta[0])];
  if (n === 2) {
    const a01 = alpha[0] + gamma[0];
    const a10 = alpha[1] + gamma[1];
    const det = beta[0] * beta[1] - a01 * a10;
    if (Math.abs(det) < 1e-15) return [0, 0];
    return [
      (rhs[0] * beta[1] - rhs[1] * a01) / det,
      (beta[0] * rhs[1] - a10 * rhs[0]) / det,
    ];
  }

  // Sherman-Morrison 分解（嚴格對角佔優：tau = -beta[0]）
  const tau = Math.abs(beta[0]) > 1e-12 ? -beta[0] : -1;
  const diagPrime = beta.slice();
  diagPrime[0] = beta[0] - tau;
  diagPrime[n - 1] = beta[n - 1] - (alpha[0] * gamma[n - 1]) / tau;

  const u = new Array<number>(n).fill(0);
  u[0] = tau;
  u[n - 1] = gamma[n - 1];

  const y = solveTridiagonalThomas(alpha, diagPrime, gamma, rhs);
  const z = solveTridiagonalThomas(alpha, diagPrime, gamma, u);

  const v0 = 1;
  const vn = alpha[0] / tau;
  const vy = v0 * y[0] + vn * y[n - 1];
  const vz = v0 * z[0] + vn * z[n - 1];
  const factor = vy / Math.max(1e-15, 1 + vz);

  return y.map((yi, idx) => yi - factor * z[idx]);
}

interface ScalarCubicSpline1D {
  knots: number[]; // length K (開放: K 個節點; 閉合: K+1 個含 +period 終點)
  values: Vector3D[];
  moments: Vector3D[]; // 二階導數 M_k
  h: number[];
  isClosed: boolean;
}

export function fitCubicMomentSpline3D(
  sortedParams: readonly number[],
  sortedValues: readonly Vector3D[],
  isClosed: boolean
): ScalarCubicSpline1D {
  const k = sortedParams.length;
  if (k === 1) {
    return {
      knots: [sortedParams[0], sortedParams[0] + 1],
      values: [sortedValues[0], sortedValues[0]],
      moments: [
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
      ],
      h: [1],
      isClosed,
    };
  }

  if (isClosed) {
    const h = new Array<number>(k);
    for (let i = 0; i < k - 1; i++) {
      h[i] = Math.max(1e-9, sortedParams[i + 1] - sortedParams[i]);
    }
    h[k - 1] = Math.max(1e-9, sortedParams[0] + 1 - sortedParams[k - 1]);

    const alpha = new Array<number>(k);
    const beta = new Array<number>(k);
    const gamma = new Array<number>(k);
    const rx = new Array<number>(k);
    const ry = new Array<number>(k);
    const rz = new Array<number>(k);

    for (let i = 0; i < k; i++) {
      const prev = (i - 1 + k) % k;
      const next = (i + 1) % k;
      const hPrev = h[prev];
      const hCurr = h[i];
      alpha[i] = hPrev;
      beta[i] = 2 * (hPrev + hCurr);
      gamma[i] = hCurr;
      rx[i] =
        6 *
        ((sortedValues[next].x - sortedValues[i].x) / hCurr -
          (sortedValues[i].x - sortedValues[prev].x) / hPrev);
      ry[i] =
        6 *
        ((sortedValues[next].y - sortedValues[i].y) / hCurr -
          (sortedValues[i].y - sortedValues[prev].y) / hPrev);
      rz[i] =
        6 *
        ((sortedValues[next].z - sortedValues[i].z) / hCurr -
          (sortedValues[i].z - sortedValues[prev].z) / hPrev);
    }

    const mx = solveCyclicTridiagonal(alpha, beta, gamma, rx);
    const my = solveCyclicTridiagonal(alpha, beta, gamma, ry);
    const mz = solveCyclicTridiagonal(alpha, beta, gamma, rz);
    const moments: Vector3D[] = [];
    for (let i = 0; i < k; i++) {
      moments.push({ x: mx[i], y: my[i], z: mz[i] });
    }
    moments.push({ ...moments[0] });
    const knots = [...sortedParams, sortedParams[0] + 1];
    const values = [...sortedValues, sortedValues[0]];
    return { knots, values, moments, h, isClosed: true };
  }

  // 開放曲線：自然邊界三次樣條 M_0 = M_{k-1} = 0
  const h = new Array<number>(k - 1);
  for (let i = 0; i < k - 1; i++) {
    h[i] = Math.max(1e-9, sortedParams[i + 1] - sortedParams[i]);
  }
  const moments: Vector3D[] = Array.from({ length: k }, () => ({ x: 0, y: 0, z: 0 }));
  const mInt = k - 2;
  if (mInt >= 1) {
    const sub = new Array<number>(mInt).fill(0);
    const diag = new Array<number>(mInt).fill(0);
    const sup = new Array<number>(mInt).fill(0);
    const rx = new Array<number>(mInt).fill(0);
    const ry = new Array<number>(mInt).fill(0);
    const rz = new Array<number>(mInt).fill(0);
    for (let r = 0; r < mInt; r++) {
      const i = r + 1;
      sub[r] = r > 0 ? h[i - 1] : 0;
      diag[r] = 2 * (h[i - 1] + h[i]);
      sup[r] = r < mInt - 1 ? h[i] : 0;
      rx[r] =
        6 *
        ((sortedValues[i + 1].x - sortedValues[i].x) / h[i] -
          (sortedValues[i].x - sortedValues[i - 1].x) / h[i - 1]);
      ry[r] =
        6 *
        ((sortedValues[i + 1].y - sortedValues[i].y) / h[i] -
          (sortedValues[i].y - sortedValues[i - 1].y) / h[i - 1]);
      rz[r] =
        6 *
        ((sortedValues[i + 1].z - sortedValues[i].z) / h[i] -
          (sortedValues[i].z - sortedValues[i - 1].z) / h[i - 1]);
    }
    const mx = solveTridiagonalThomas(sub, diag, sup, rx);
    const my = solveTridiagonalThomas(sub, diag, sup, ry);
    const mz = solveTridiagonalThomas(sub, diag, sup, rz);
    for (let r = 0; r < mInt; r++) {
      moments[r + 1] = { x: mx[r], y: my[r], z: mz[r] };
    }
  }
  return {
    knots: [...sortedParams],
    values: [...sortedValues],
    moments,
    h,
    isClosed: false,
  };
}

export function evalCubicMomentSpline3D(
  spline: ScalarCubicSpline1D,
  sRaw: number
): { value: Vector3D; tangentVec: Vector3D } {
  const { knots, values, moments, h, isClosed } = spline;
  const nSeg = h.length;
  let s = sRaw;
  if (isClosed) {
    const t0 = knots[0];
    s = ((((sRaw - t0) % 1) + 1) % 1) + t0;
  } else {
    s = Math.max(knots[0], Math.min(knots[knots.length - 1], sRaw));
  }

  let idx = nSeg - 1;
  for (let i = 0; i < nSeg; i++) {
    if (s <= knots[i + 1] + 1e-12 || i === nSeg - 1) {
      idx = i;
      break;
    }
  }

  const hi = h[idx];
  const d0 = Math.max(0, Math.min(hi, s - knots[idx]));
  const d1 = hi - d0;
  const pA = values[idx];
  const pB = values[idx + 1];
  const mA = moments[idx];
  const mB = moments[idx + 1];

  const evalComp = (va: number, vb: number, ma: number, mb: number): [number, number] => {
    const val =
      (ma * d1 * d1 * d1 + mb * d0 * d0 * d0) / (6 * hi) +
      (va / hi - (ma * hi) / 6) * d1 +
      (vb / hi - (mb * hi) / 6) * d0;
    const deriv =
      (-ma * d1 * d1 + mb * d0 * d0) / (2 * hi) + (vb - va) / hi - ((mb - ma) * hi) / 6;
    return [val, deriv];
  };

  const [x, dx] = evalComp(pA.x, pB.x, mA.x, mB.x);
  const [y, dy] = evalComp(pA.y, pB.y, mA.y, mB.y);
  const [z, dz] = evalComp(pA.z, pB.z, mA.z, mB.z);
  return {
    value: { x, y, z },
    tangentVec: { x: dx, y: dy, z: dz },
  };
}

export function computePeriodicResidualDeformation(
  anchorParams: readonly number[],
  residuals: readonly Vector3D[],
  evalParams: readonly number[],
  isClosed: boolean
): Vector3D[] {
  if (anchorParams.length === 0 || residuals.length === 0) {
    return evalParams.map(() => ({ x: 0, y: 0, z: 0 }));
  }
  if (anchorParams.length !== residuals.length) {
    throw new Error('computePeriodicResidualDeformation: 錨點參數與殘差向量數量必須一致。');
  }

  const paired = anchorParams.map((param, idx) => ({
    s: isClosed ? ((param % 1) + 1) % 1 : Math.max(0, Math.min(1, param)),
    r: residuals[idx],
  }));
  paired.sort((a, b) => a.s - b.s);

  // 合併極近重複錨點避免奇異步距
  const uniqueParams: number[] = [];
  const uniqueVals: Vector3D[] = [];
  for (const item of paired) {
    if (uniqueParams.length === 0 || item.s - uniqueParams[uniqueParams.length - 1] > 1e-7) {
      uniqueParams.push(item.s);
      uniqueVals.push(item.r);
    }
  }
  if (
    isClosed &&
    uniqueParams.length > 1 &&
    uniqueParams[0] + 1 - uniqueParams[uniqueParams.length - 1] <= 1e-7
  ) {
    uniqueParams.pop();
    uniqueVals.pop();
  }

  const spline = fitCubicMomentSpline3D(uniqueParams, uniqueVals, isClosed);
  return evalParams.map((ep) => evalCubicMomentSpline3D(spline, ep).value);
}

function solveClampedCubicBSplineWithTangents(
  points: readonly Vector3D[],
  explicitT0?: Vector3D,
  explicitTm?: Vector3D,
  useUniformKnots = false
): CubicBSpline3DData {
  const nPts = points.length;
  const m = nPts - 1;
  const t = new Array<number>(m + 1);
  if (useUniformKnots) {
    for (let i = 0; i <= m; i++) {
      t[i] = i / Math.max(1, m);
    }
  } else {
    t[0] = 0;
    for (let i = 0; i < m; i++) {
      t[i + 1] = t[i] + Math.max(1e-9, vecDist(points[i + 1], points[i]));
    }
    const totalLen = Math.max(1e-9, t[m]);
    for (let i = 0; i <= m; i++) t[i] /= totalLen;
  }

  const estTan = (isStart: boolean): Vector3D => {
    if (m === 1) return normalizeVec(subVec(points[1], points[0]));
    if (isStart) {
      if (explicitT0) return normalizeVec(explicitT0);
      const h0 = t[1] - t[0];
      const h1 = t[2] - t[1];
      const w0 = -(2 * h0 + h1) / (h0 * (h0 + h1));
      const w1 = (h0 + h1) / (h0 * h1);
      const w2 = -h0 / (h1 * (h0 + h1));
      return normalizeVec(
        addVec(
          scaleVec(points[0], w0),
          addVec(scaleVec(points[1], w1), scaleVec(points[2], w2))
        )
      );
    }
    if (explicitTm) return normalizeVec(explicitTm);
    const h0 = t[m - 1] - t[m - 2];
    const h1 = t[m] - t[m - 1];
    const w0 = h1 / (h0 * (h0 + h1));
    const w1 = -(h0 + h1) / (h0 * h1);
    const w2 = (h0 + 2 * h1) / (h1 * (h0 + h1));
    return normalizeVec(
      addVec(
        scaleVec(points[m - 2], w0),
        addVec(scaleVec(points[m - 1], w1), scaleVec(points[m], w2))
      )
    );
  };

  const t0Vec = estTan(true);
  const tmVec = estTan(false);

  if (m === 1) {
    const segLen = t[1] - t[0];
    return {
      poles: [
        points[0],
        addVec(points[0], scaleVec(t0Vec, segLen / 3)),
        addVec(points[1], scaleVec(tmVec, -segLen / 3)),
        points[1],
      ],
      knots: [0, 1],
      mults: [4, 4],
      degree: 3,
      isPeriodic: false,
    };
  }

  const mults = new Array<number>(m + 1).fill(1);
  mults[0] = 4;
  mults[m] = 4;
  const knotsU: number[] = [t[0], t[0], t[0], t[0]];
  for (let i = 1; i < m; i++) knotsU.push(t[i]);
  knotsU.push(t[m], t[m], t[m], t[m]);

  // 切向大小依首尾弦長 / 步長比例定標，確保不與弦長尺度衝突
  const s0Scale = vecDist(points[1], points[0]) / (t[1] - t[0]);
  const smScale = vecDist(points[m], points[m - 1]) / (t[m] - t[m - 1]);
  const p0 = points[0];
  const pLast = points[m];
  const p1 = addVec(p0, scaleVec(t0Vec, ((t[1] - t[0]) / 3) * s0Scale));
  const pPenult = addVec(pLast, scaleVec(tmVec, -((t[m] - t[m - 1]) / 3) * smScale));

  const interiorCount = m - 1;
  const sub = new Array<number>(interiorCount).fill(0);
  const diag = new Array<number>(interiorCount).fill(1);
  const sup = new Array<number>(interiorCount).fill(0);
  const rx = new Array<number>(interiorCount).fill(0);
  const ry = new Array<number>(interiorCount).fill(0);
  const rz = new Array<number>(interiorCount).fill(0);

  for (let r = 0; r < interiorCount; r++) {
    const i = r + 1;
    const basis = evaluateBSplineBasis(i + 3, t[i], 3, knotsU);
    diag[r] = basis[1];
    let bx = points[i].x;
    let by = points[i].y;
    let bz = points[i].z;

    if (r === 0) {
      bx -= basis[0] * p1.x;
      by -= basis[0] * p1.y;
      bz -= basis[0] * p1.z;
    } else {
      sub[r] = basis[0];
    }

    if (r === interiorCount - 1) {
      bx -= basis[2] * pPenult.x;
      by -= basis[2] * pPenult.y;
      bz -= basis[2] * pPenult.z;
    } else {
      sup[r] = basis[2];
    }

    rx[r] = bx;
    ry[r] = by;
    rz[r] = bz;
  }

  const ix = solveTridiagonalThomas(sub, diag, sup, rx);
  const iy = solveTridiagonalThomas(sub, diag, sup, ry);
  const iz = solveTridiagonalThomas(sub, diag, sup, rz);
  const interior = ix.map((x, idx) => ({ x, y: iy[idx], z: iz[idx] }));

  return {
    poles: [p0, p1, ...interior, pPenult, pLast],
    knots: t,
    mults,
    degree: 3,
    isPeriodic: false,
  };
}

export function solveCubicBSplineInterpolant3D(
  points: readonly Vector3D[],
  isPeriodic: boolean
): CubicBSpline3DData {
  if (points.length < 2) {
    throw new Error('solveCubicBSplineInterpolant3D: 至少需要 2 個空間點。');
  }
  if (!isPeriodic) {
    return solveClampedCubicBSplineWithTangents(points);
  }

  const k = points.length;
  const chords = new Array<number>(k + 1);
  chords[0] = 0;
  for (let i = 0; i < k; i++) {
    const nxt = points[(i + 1) % k];
    chords[i + 1] = chords[i] + Math.max(1e-9, vecDist(points[i], nxt));
  }
  const perim = Math.max(1e-9, chords[k]);
  const knots = chords.map((c) => c / perim);

  // 建立週期擴展平展節點列與循環三對角系統求解週期 C2 B-Spline 控制點
  const uPrev1 = knots[k - 1] - 1;
  const uPrev2 = knots[k - 2 >= 0 ? k - 2 : k - 1] - 1;
  const uPrev3 = knots[k - 3 >= 0 ? k - 3 : 0] - 1;
  const uNext1 = knots[1] + 1;
  const uNext2 = knots[k >= 2 ? 2 : 1] + 1;
  const uNext3 = knots[k >= 3 ? 3 : 1] + 1;
  const knotsFlat = [uPrev3, uPrev2, uPrev1, ...knots, uNext1, uNext2, uNext3];

  const alpha = new Array<number>(k).fill(0);
  const beta = new Array<number>(k).fill(1);
  const gamma = new Array<number>(k).fill(0);
  const rx = new Array<number>(k);
  const ry = new Array<number>(k);
  const rz = new Array<number>(k);

  for (let i = 0; i < k; i++) {
    const basis = evaluateBSplineBasis(i + 3, knots[i], 3, knotsFlat);
    alpha[i] = basis[0];
    beta[i] = basis[1];
    gamma[i] = basis[2];
    rx[i] = points[i].x;
    ry[i] = points[i].y;
    rz[i] = points[i].z;
  }

  const px = solveCyclicTridiagonal(alpha, beta, gamma, rx);
  const py = solveCyclicTridiagonal(alpha, beta, gamma, ry);
  const pz = solveCyclicTridiagonal(alpha, beta, gamma, rz);
  const poles = px.map((x, idx) => ({ x, y: py[idx], z: pz[idx] }));
  const mults = new Array<number>(k + 1).fill(1);

  return {
    poles,
    knots,
    mults,
    degree: 3,
    isPeriodic: true,
  };
}

// ============================================================================
// 5. 建構 3 次相容 Geom_BSplineCurve_1 單邊 TopoDS_Wire
// ============================================================================

export function buildCompatibleCubicBSplineWire(
  oc: OpenCascadeInstance,
  points: readonly Vector3D[],
  isClosed: boolean,
  scope: OCCTScope
): TopoDS_Wire {
  if (points.length < 2) {
    throw new Error('buildCompatibleCubicBSplineWire: 至少需要 2 個空間點。');
  }

  const cleaned: Vector3D[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    if (vecDist(points[i], cleaned[cleaned.length - 1]) >= 1e-6) {
      cleaned.push(points[i]);
    }
  }
  if (isClosed && cleaned.length > 2 && vecDist(cleaned[cleaned.length - 1], cleaned[0]) < 1e-6) {
    cleaned.pop();
  }
  if (cleaned.length < 2) {
    throw new Error('buildCompatibleCubicBSplineWire: 濾除退化重合點後點數不足。');
  }

  if (cleaned.length === 2 && !isClosed) {
    const p1 = scope.track(new oc.gp_Pnt_3(cleaned[0].x, cleaned[0].y, cleaned[0].z));
    const p2 = scope.track(new oc.gp_Pnt_3(cleaned[1].x, cleaned[1].y, cleaned[1].z));
    const e = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2)).Edge());
    const mkW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkW.Add_1(e);
    return scope.track(mkW.Wire());
  }

  let spline: CubicBSpline3DData;
  if (isClosed) {
    // 以週期三次樣條求精確接縫切向量 t0，再以夾持閉合節點建出無相位位移且起點精確為 points[0] 的 C² 閉合曲線
    const k = cleaned.length;
    const chords = new Array<number>(k);
    chords[0] = 0;
    let total = 0;
    const segLens: number[] = [];
    for (let i = 0; i < k; i++) {
      const len = Math.max(1e-9, vecDist(cleaned[i], cleaned[(i + 1) % k]));
      segLens.push(len);
      total += len;
    }
    const params: number[] = [0];
    let acc = 0;
    for (let i = 0; i < k - 1; i++) {
      acc += segLens[i];
      params.push(acc / Math.max(1e-9, total));
    }
    const periodicSpline = fitCubicMomentSpline3D(params, cleaned, true);
    const { tangentVec: seamTan } = evalCubicMomentSpline3D(periodicSpline, 0);
    const closedPts = [...cleaned, cleaned[0]];
    // 強制使用統一均勻節點列 t[i]=i/m，避免 ThruSections 合併多站微差弦長節點造成 U 向控制點數量膨脹 M×N 倍
    spline = solveClampedCubicBSplineWithTangents(closedPts, seamTan, seamTan, true);
  } else {
    spline = solveClampedCubicBSplineWithTangents(cleaned, undefined, undefined, true);
  }

  const ocPoles = scope.track(new oc.TColgp_Array1OfPnt_2(1, spline.poles.length));
  for (let i = 0; i < spline.poles.length; i++) {
    const gp = scope.track(
      new oc.gp_Pnt_3(spline.poles[i].x, spline.poles[i].y, spline.poles[i].z)
    );
    ocPoles.SetValue(i + 1, gp);
  }
  const ocKnots = scope.track(new oc.TColStd_Array1OfReal_2(1, spline.knots.length));
  for (let i = 0; i < spline.knots.length; i++) {
    ocKnots.SetValue(i + 1, spline.knots[i]);
  }
  const ocMults = scope.track(new oc.TColStd_Array1OfInteger_2(1, spline.mults.length));
  for (let i = 0; i < spline.mults.length; i++) {
    ocMults.SetValue(i + 1, spline.mults[i]);
  }

  // **三層所有權鐵律**：Geom_BSplineCurve_1 走 trackTransient，Handle_Geom_Curve_2 走 track
  const bspline = scope.trackTransient(
    new oc.Geom_BSplineCurve_1(ocPoles, ocKnots, ocMults, spline.degree, false)
  );
  const hCurve = scope.track(new oc.Handle_Geom_Curve_2(bspline));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
  if (!mkEdge.IsDone()) {
    throw new Error('buildCompatibleCubicBSplineWire: BRepBuilderAPI_MakeEdge_24 建邊失敗。');
  }
  const edge = scope.track(mkEdge.Edge());
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkWire.Add_1(edge);
  if (!mkWire.IsDone()) {
    throw new Error('buildCompatibleCubicBSplineWire: BRepBuilderAPI_MakeWire 組裝失敗。');
  }
  return scope.track(mkWire.Wire());
}

// ============================================================================
// Wire / Edge 取樣輔助（內層獨立 OCCTScope）
// ============================================================================
