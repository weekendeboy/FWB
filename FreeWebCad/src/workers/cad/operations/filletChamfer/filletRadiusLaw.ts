/**
 * 共用圓角半徑曲線定義、求值、翻轉、退縮弧長反求與子區間重取樣模組
 * File: FreeWebCad/src/workers/cad/operations/filletChamfer/filletRadiusLaw.ts
 */

import type {
  FilletTransitionMode,
  VariableFilletControlPoint,
  VariableFilletEdgeSpec,
} from '../../../../types/features';
import type { Vector3D } from '../../../../types/math';
import type {
  BRepAdaptor_Curve,
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Shape,
} from '../../../../types/occ';
import { getNumericEnum } from '../../solidIdentityRegistry';
import { OCCTScope } from '../../OCCTScope';

export const FILLET_RADIUS_STATION_EPS = 1e-4;
export const FILLET_RADIUS_VALUE_EPS = 1e-9;
export const FILLET_SETBACK_OVERLAP_EPS = 1e-4;
export const DEFAULT_SUB_INTERVAL_SAMPLES = 9;
export const DEFAULT_ARC_LENGTH_SEGMENTS = 32;

const ARC_INVERSION_TOL = 1e-7;
const ARC_INVERSION_MAX_ITER = 32;

/** 4-point Gauss-Legendre nodes and weights on [-1, 1] */
const GL4_NODES: readonly number[] = [
  -0.8611363115940526,
  -0.3399810435848563,
  0.3399810435848563,
  0.8611363115940526,
];
const GL4_WEIGHTS: readonly number[] = [
  0.3478548451374538,
  0.6521451548625461,
  0.6521451548625461,
  0.3478548451374538,
];

export interface FilletRadiusStation {
  readonly u: number;
  readonly radius: number;
}

export interface FilletRadiusLawInput {
  startRadius: number;
  endRadius: number;
  controlPoints?: readonly VariableFilletControlPoint[];
  transitionMode?: FilletTransitionMode;
}

export interface FilletRadiusLaw {
  readonly startRadius: number;
  readonly endRadius: number;
  /** 嚴格遞增且 u 嚴格位於 (0, 1) 之內部控制站點 */
  readonly controlPoints: readonly FilletRadiusStation[];
  /** 過渡模式：'LINEAR' 或 'SMOOTH'（預設 'SMOOTH'） */
  readonly transitionMode: FilletTransitionMode;
  /** 含端點 (0, startRadius) 與 (1, endRadius) 之完整嚴格遞增站點表 */
  readonly stations: readonly FilletRadiusStation[];
}

export interface FilletRadiusLawBuildOptions {
  /** 供錯誤訊息識別邊線之標籤，例如 "變化半徑圓角第 1 條邊線" */
  edgeLabel?: string;
  /** 若為 true，允許輸入亂序 controlPoints 並先排序（仍會拒絕重複站點） */
  allowUnsorted?: boolean;
}

export interface SetbackArcIntervalOptions {
  /** 是否依邊的拓撲方向 (TopAbs_REVERSED) 解讀 start/end 退縮端點（預設 true） */
  respectOrientation?: boolean;
  /** 弧長數值積分之子區間數（預設 32） */
  segments?: number;
}

export interface SetbackIntervalResult {
  readonly totalLength: number;
  readonly startSetback: number;
  readonly endSetback: number;
  /** 保留區間於原邊正規化弧長參數 [0, 1] 之起點 */
  readonly uStart: number;
  /** 保留區間於原邊正規化弧長參數 [0, 1] 之終點 */
  readonly uEnd: number;
  /** 對應 BRepAdaptor_Curve 之保留區間起點曲線參數 */
  readonly tStart: number;
  /** 對應 BRepAdaptor_Curve 之保留區間終點曲線參數 */
  readonly tEnd: number;
  /** 物理保留弧長 (totalLength - startSetback - endSetback) */
  readonly retainedLength: number;
  /** 該邊拓撲方向是否為 TopAbs_REVERSED */
  readonly edgeReversed: boolean;
}

export interface EdgeOrientationAlignment {
  readonly edgeReversed: boolean;
  /** 曲線參數 FirstParameter 處之 3D 端點（對應 BRepFilletAPI_MakeFillet u=0） */
  readonly curveStart: Vector3D;
  /** 曲線參數 LastParameter 處之 3D 端點（對應 BRepFilletAPI_MakeFillet u=1） */
  readonly curveEnd: Vector3D;
  /** 拓撲起點（TopAbs_REVERSED 時等於 curveEnd） */
  readonly topoStart: Vector3D;
  /** 拓撲終點（TopAbs_REVERSED 時等於 curveStart） */
  readonly topoEnd: Vector3D;
  /** 已對齊至 OCCT MakeFillet 參數方向 (FirstParameter -> LastParameter) 之半徑曲線 */
  readonly alignedLaw: FilletRadiusLaw;
}

/**
 * 判斷拓撲形體方向是否為 TopAbs_REVERSED。
 */
export function isTopoShapeReversed(oc: OpenCascadeInstance, shape: TopoDS_Shape): boolean {
  if (typeof shape.Orientation_1 !== 'function') {
    return false;
  }
  const curOri = getNumericEnum(shape.Orientation_1());
  const revOri = getNumericEnum(oc.TopAbs_Orientation?.TopAbs_REVERSED);
  if (curOri === undefined || revOri === undefined) {
    return false;
  }
  return curOri === revOri;
}

/**
 * 驗證並建立正規化之 FilletRadiusLaw。
 */
export function buildFilletRadiusLaw(
  input: FilletRadiusLawInput,
  options: FilletRadiusLawBuildOptions = {}
): FilletRadiusLaw {
  const prefix = options.edgeLabel ? `變化半徑圓角${options.edgeLabel}` : '變化半徑圓角';

  if (!Number.isFinite(input.startRadius) || input.startRadius <= 0) {
    throw new Error(
      `${prefix}起點半徑 (startRadius) 必須為大於 0 之有限正數（目前為 ${input.startRadius} mm）。`
    );
  }
  if (!Number.isFinite(input.endRadius) || input.endRadius <= 0) {
    throw new Error(
      `${prefix}終點半徑 (endRadius) 必須為大於 0 之有限正數（目前為 ${input.endRadius} mm）。`
    );
  }

  const transitionMode: FilletTransitionMode = input.transitionMode ?? 'SMOOTH';
  if (transitionMode !== 'LINEAR' && transitionMode !== 'SMOOTH') {
    throw new Error(
      `${prefix}過渡模式 (transitionMode) 僅支援 'LINEAR' 或 'SMOOTH'（目前為 ${String(transitionMode)}）。`
    );
  }

  const rawCps = input.controlPoints ?? [];
  const validatedCps: FilletRadiusStation[] = [];

  for (let i = 0; i < rawCps.length; i++) {
    const cp = rawCps[i];
    if (!Number.isFinite(cp.u) || cp.u <= 0 || cp.u >= 1) {
      throw new Error(
        `${prefix}控制站點比例 u 必須嚴格介於 (0, 1) 之間（目前為 ${cp.u}）。`
      );
    }
    if (cp.u <= FILLET_RADIUS_STATION_EPS || cp.u >= 1 - FILLET_RADIUS_STATION_EPS) {
      throw new Error(
        `${prefix}控制站點比例 u 過於接近端點（目前為 ${cp.u}，需距離 0 與 1 至少 ${FILLET_RADIUS_STATION_EPS}）。`
      );
    }
    if (!Number.isFinite(cp.radius) || cp.radius <= 0) {
      throw new Error(
        `${prefix}控制站點半徑必須為大於 0 之有限正數（目前為 ${cp.radius} mm）。`
      );
    }
    validatedCps.push({ u: cp.u, radius: cp.radius });
  }

  const normalizedCps = options.allowUnsorted
    ? [...validatedCps].sort((a, b) => a.u - b.u)
    : validatedCps;

  for (let i = 1; i < normalizedCps.length; i++) {
    const prev = normalizedCps[i - 1];
    const curr = normalizedCps[i];
    if (Math.abs(curr.u - prev.u) <= FILLET_RADIUS_STATION_EPS) {
      throw new Error(
        `${prefix}控制站點比例 u 不可重複（站點 #${i} 為 ${prev.u}，站點 #${i + 1} 為 ${curr.u}）。`
      );
    }
    if (curr.u <= prev.u) {
      throw new Error(
        `${prefix}控制站點比例 u 必須嚴格遞增（站點 #${i} 為 ${prev.u}，站點 #${i + 1} 為 ${curr.u}）。`
      );
    }
  }

  const stations: FilletRadiusStation[] = [
    { u: 0, radius: input.startRadius },
    ...normalizedCps,
    { u: 1, radius: input.endRadius },
  ];

  return {
    startRadius: input.startRadius,
    endRadius: input.endRadius,
    controlPoints: normalizedCps,
    transitionMode,
    stations,
  };
}

/**
 * 自 VariableFilletEdgeSpec 建立正規化 FilletRadiusLaw。
 */
export function filletRadiusLawFromSpec(
  spec: VariableFilletEdgeSpec,
  options: FilletRadiusLawBuildOptions = {}
): FilletRadiusLaw {
  return buildFilletRadiusLaw(
    {
      startRadius: spec.startRadius,
      endRadius: spec.endRadius,
      controlPoints: spec.controlPoints,
      transitionMode: spec.transitionMode,
    },
    options
  );
}

/**
 * 對稱反轉半徑曲線：同步交換 startRadius / endRadius，並將每個控制站點映射為 u -> 1 - u。
 */
export function reverseFilletRadiusLaw(law: FilletRadiusLaw): FilletRadiusLaw {
  const reversedCps: FilletRadiusStation[] = [];
  for (let i = law.controlPoints.length - 1; i >= 0; i--) {
    const cp = law.controlPoints[i];
    reversedCps.push({
      u: 1 - cp.u,
      radius: cp.radius,
    });
  }
  return buildFilletRadiusLaw({
    startRadius: law.endRadius,
    endRadius: law.startRadius,
    controlPoints: reversedCps,
    transitionMode: law.transitionMode,
  });
}

function computePchipEndpointSlope(h0: number, h1: number, d0: number, d1: number): number {
  const m = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1);
  if (Math.sign(m) !== Math.sign(d0)) {
    return 0;
  }
  if (Math.sign(d0) !== Math.sign(d1) && Math.abs(m) > Math.abs(3 * d0)) {
    return 3 * d0;
  }
  return m;
}

/**
 * 計算 Fritsch-Carlson 單調三次 Hermite (PCHIP) 各站點斜率，
 * 保證通過全部控制站點、C1 連續、無過衝且在正半徑資料下嚴格為正。
 */
function computePchipSlopes(stations: readonly FilletRadiusStation[]): number[] {
  const n = stations.length;
  const h: number[] = new Array<number>(n - 1);
  const delta: number[] = new Array<number>(n - 1);
  for (let i = 0; i < n - 1; i++) {
    h[i] = stations[i + 1].u - stations[i].u;
    delta[i] = (stations[i + 1].radius - stations[i].radius) / h[i];
  }

  const m: number[] = new Array<number>(n).fill(0);
  if (n === 2) {
    m[0] = delta[0];
    m[1] = delta[0];
    return m;
  }

  m[0] = computePchipEndpointSlope(h[0], h[1], delta[0], delta[1]);
  m[n - 1] = computePchipEndpointSlope(h[n - 2], h[n - 3], delta[n - 2], delta[n - 3]);

  for (let i = 1; i < n - 1; i++) {
    const dPrev = delta[i - 1];
    const dCurr = delta[i];
    if (dPrev === 0 || dCurr === 0 || Math.sign(dPrev) !== Math.sign(dCurr)) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / dPrev + w2 / dCurr);
    }
  }

  return m;
}

/**
 * 於正規化參數 u ∈ [0, 1] 求取半徑曲線數值。
 * - LINEAR：分段線性內插
 * - SMOOTH：兩站點採三次 Smoothstep (3t² - 2t³)；三站點以上採單調 PCHIP 三次 Hermite 內插
 */
export function evalFilletRadiusAt(law: FilletRadiusLaw, u: number): number {
  if (!Number.isFinite(u)) {
    throw new Error(`變化半徑圓角求值參數 u 必須為有限數值（目前為 ${u}）。`);
  }
  const { stations, transitionMode } = law;
  if (u <= 0) return stations[0].radius;
  if (u >= 1) return stations[stations.length - 1].radius;

  let segIdx = 0;
  for (let i = 0; i < stations.length - 1; i++) {
    if (u <= stations[i + 1].u) {
      segIdx = i;
      break;
    }
  }

  const s0 = stations[segIdx];
  const s1 = stations[segIdx + 1];
  const span = s1.u - s0.u;
  if (span <= 1e-12) {
    return s0.radius;
  }
  const t = Math.max(0, Math.min(1, (u - s0.u) / span));

  if (transitionMode === 'LINEAR') {
    return s0.radius + (s1.radius - s0.radius) * t;
  }

  // SMOOTH mode
  if (stations.length === 2) {
    const smoothT = t * t * (3 - 2 * t);
    return s0.radius + (s1.radius - s0.radius) * smoothT;
  }

  const slopes = computePchipSlopes(stations);
  const t2 = t * t;
  const t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;
  const val =
    h00 * s0.radius + h10 * span * slopes[segIdx] + h01 * s1.radius + h11 * span * slopes[segIdx + 1];
  const minR = Math.min(s0.radius, s1.radius);
  const maxR = Math.max(s0.radius, s1.radius);
  return Math.max(FILLET_RADIUS_VALUE_EPS, Math.max(minR, Math.min(maxR, val)));
}

/**
 * 於原邊保留子區間 [uStart, uEnd] ⊆ [0, 1] 重新取樣半徑曲線與端點切點半徑。
 * 嚴禁將整條 [0, 1] 曲線壓縮進截短後的邊：對任意 v ∈ [0, 1]，
 * 回傳曲線於 v 之值對應原曲線於 u = uStart + v * (uEnd - uStart)。
 */
export function resampleRadiusLawOnSubInterval(
  law: FilletRadiusLaw,
  uStart: number,
  uEnd: number,
  samples?: number
): FilletRadiusLaw {
  if (!Number.isFinite(uStart) || !Number.isFinite(uEnd)) {
    throw new Error(
      `變化半徑圓角子區間端點必須為有限數值（uStart=${uStart}, uEnd=${uEnd}）。`
    );
  }
  if (uStart < -1e-12 || uEnd > 1 + 1e-12) {
    throw new Error(
      `變化半徑圓角子區間 [${uStart}, ${uEnd}] 超出正規化範圍 [0, 1]。`
    );
  }
  const clampedStart = Math.max(0, Math.min(1, uStart));
  const clampedEnd = Math.max(0, Math.min(1, uEnd));
  const span = clampedEnd - clampedStart;
  if (span <= FILLET_RADIUS_STATION_EPS) {
    throw new Error(
      `變化半徑圓角子區間寬度過小或無效（uStart=${uStart}, uEnd=${uEnd}）。`
    );
  }

  if (samples !== undefined && (!Number.isFinite(samples) || samples < 2)) {
    throw new Error(
      `變化半徑圓角子區間取樣數 (samples) 必須為大於等於 2 之整數（目前為 ${samples}）。`
    );
  }

  const subStartRadius = evalFilletRadiusAt(law, clampedStart);
  const subEndRadius = evalFilletRadiusAt(law, clampedEnd);

  const candidates: Array<{ v: number; radius: number; fromOriginal: boolean }> = [];

  // 1. 先保留落在 (clampedStart, clampedEnd) 內之原始控制站點，避免峰谷流失
  for (const cp of law.controlPoints) {
    if (cp.u > clampedStart + 1e-12 && cp.u < clampedEnd - 1e-12) {
      const v = (cp.u - clampedStart) / span;
      if (v > FILLET_RADIUS_STATION_EPS && v < 1 - FILLET_RADIUS_STATION_EPS) {
        candidates.push({ v, radius: cp.radius, fromOriginal: true });
      }
    }
  }

  // 2. 決定均勻內部取樣站點數（LINEAR 未指定 samples 時僅保留原始控制站點即可精確表達）
  const resolvedTotalSamples =
    samples !== undefined
      ? Math.floor(samples)
      : law.transitionMode === 'SMOOTH'
        ? DEFAULT_SUB_INTERVAL_SAMPLES
        : 2;

  for (let i = 1; i < resolvedTotalSamples - 1; i++) {
    const v = i / (resolvedTotalSamples - 1);
    if (v <= FILLET_RADIUS_STATION_EPS || v >= 1 - FILLET_RADIUS_STATION_EPS) {
      continue;
    }
    const tooCloseToOriginal = candidates.some(
      (existing) =>
        existing.fromOriginal && Math.abs(existing.v - v) <= FILLET_RADIUS_STATION_EPS * 2
    );
    if (!tooCloseToOriginal) {
      const uOrig = clampedStart + v * span;
      candidates.push({
        v,
        radius: evalFilletRadiusAt(law, uOrig),
        fromOriginal: false,
      });
    }
  }

  candidates.sort((a, b) => a.v - b.v);

  const mergedCps: VariableFilletControlPoint[] = [];
  for (const cand of candidates) {
    const prev = mergedCps[mergedCps.length - 1];
    if (prev && Math.abs(cand.v - prev.u) <= FILLET_RADIUS_STATION_EPS) {
      if (cand.fromOriginal) {
        mergedCps[mergedCps.length - 1] = { u: cand.v, radius: cand.radius };
      }
      continue;
    }
    mergedCps.push({ u: cand.v, radius: cand.radius });
  }

  return buildFilletRadiusLaw({
    startRadius: subStartRadius,
    endRadius: subEndRadius,
    controlPoints: mergedCps,
    transitionMode: law.transitionMode,
  });
}

/**
 * 依據 BRepAdaptor_Curve 之 D1（或退回弦長）以 4 點 Gauss-Legendre 積分計算 [tA, tB] 真實曲線弧長。
 */
function integrateCurveArcSegment(
  oc: OpenCascadeInstance,
  curve: BRepAdaptor_Curve,
  tA: number,
  tB: number,
  hasD1: boolean,
  scope: OCCTScope
): number {
  const half = 0.5 * (tB - tA);
  if (Math.abs(half) <= 1e-15) {
    return 0;
  }
  if (!hasD1 || typeof curve.D1 !== 'function') {
    const pA = scope.track(curve.Value(tA));
    const pB = scope.track(curve.Value(tB));
    return Math.hypot(pB.X() - pA.X(), pB.Y() - pA.Y(), pB.Z() - pA.Z());
  }

  const mid = 0.5 * (tA + tB);
  const p = scope.track(new oc.gp_Pnt_1());
  const v = scope.track(new oc.gp_Vec_1());
  let sum = 0;
  for (let i = 0; i < GL4_NODES.length; i++) {
    const t = mid + half * GL4_NODES[i];
    curve.D1(t, p, v);
    sum += GL4_WEIGHTS[i] * v.Magnitude();
  }
  return Math.abs(half) * sum;
}

/**
 * 計算邊線之真實幾何總弧長（優先使用 OCCT BRepGProp.LinearProperties，失敗時退回數值積分）。
 */
export function getEdgeArcLength(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  segments: number = DEFAULT_ARC_LENGTH_SEGMENTS
): number {
  const localScope = new OCCTScope();
  try {
    if (
      typeof oc.GProp_GProps_1 === 'function' &&
      typeof oc.BRepGProp?.LinearProperties === 'function'
    ) {
      const props = localScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      const mass = Math.abs(props.Mass());
      if (Number.isFinite(mass) && mass > 1e-12) {
        return mass;
      }
    }

    const curve = localScope.track(new oc.BRepAdaptor_Curve_2(edge));
    const t0 = curve.FirstParameter();
    const t1 = curve.LastParameter();
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) {
      throw new Error('無法計算退化或無效參數範圍邊線之弧長。');
    }
    const nSeg = Math.max(8, Math.floor(segments));
    const hasD1 = typeof curve.D1 === 'function';
    let total = 0;
    for (let i = 0; i < nSeg; i++) {
      const a = t0 + ((t1 - t0) * i) / nSeg;
      const b = t0 + ((t1 - t0) * (i + 1)) / nSeg;
      total += integrateCurveArcSegment(oc, curve, a, b, hasD1, localScope);
    }
    return total;
  } finally {
    localScope.dispose();
  }
}

/**
 * 以曲線累積弧長表與二分精煉，將距離 FirstParameter 之目標弧長反求為曲線參數 t ∈ [t0, t1]。
 */
function solveCurveParameterAtArcLength(
  oc: OpenCascadeInstance,
  curve: BRepAdaptor_Curve,
  t0: number,
  t1: number,
  cumArcs: readonly number[],
  params: readonly number[],
  targetArcFromT0: number,
  hasD1: boolean,
  scope: OCCTScope
): number {
  const totalRaw = cumArcs[cumArcs.length - 1];
  if (targetArcFromT0 <= 0) return t0;
  if (targetArcFromT0 >= totalRaw) return t1;

  let loIdx = 0;
  let hiIdx = cumArcs.length - 1;
  while (loIdx + 1 < hiIdx) {
    const midIdx = (loIdx + hiIdx) >> 1;
    if (cumArcs[midIdx] < targetArcFromT0) {
      loIdx = midIdx;
    } else {
      hiIdx = midIdx;
    }
  }

  let loT = params[loIdx];
  let hiT = params[hiIdx];
  const baseArc = cumArcs[loIdx];
  const targetLocal = targetArcFromT0 - baseArc;
  const segLen = cumArcs[hiIdx] - baseArc;
  if (segLen <= 1e-15) {
    return loT;
  }

  if (!hasD1) {
    const alpha = Math.max(0, Math.min(1, targetLocal / segLen));
    return loT + (hiT - loT) * alpha;
  }

  const origLo = loT;
  for (let iter = 0; iter < ARC_INVERSION_MAX_ITER; iter++) {
    const midT = 0.5 * (loT + hiT);
    const partial = integrateCurveArcSegment(oc, curve, origLo, midT, true, scope);
    const err = partial - targetLocal;
    if (Math.abs(err) <= ARC_INVERSION_TOL || hiT - loT <= 1e-12) {
      return midT;
    }
    if (err < 0) {
      loT = midT;
    } else {
      hiT = midT;
    }
  }
  return 0.5 * (loT + hiT);
}

/**
 * 計算邊線上兩參數 [tA, tB] 之間的真實曲線弧長（BRepAdaptor_Curve + 4 點 Gauss-Legendre 積分）。
 */
export function computeArcLengthBetweenParams(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  tA: number,
  tB: number,
  segments: number = DEFAULT_ARC_LENGTH_SEGMENTS
): number {
  const localScope = new OCCTScope();
  try {
    const curve = localScope.track(new oc.BRepAdaptor_Curve_2(edge));
    const a = Math.min(tA, tB);
    const b = Math.max(tA, tB);
    if (b - a <= 1e-15) {
      return 0;
    }
    const nSeg = Math.max(4, Math.floor(segments));
    const hasD1 = typeof curve.D1 === 'function';
    let sum = 0;
    for (let i = 0; i < nSeg; i++) {
      const s0 = a + ((b - a) * i) / nSeg;
      const s1 = a + ((b - a) * (i + 1)) / nSeg;
      sum += integrateCurveArcSegment(oc, curve, s0, s1, hasD1, localScope);
    }
    return sum;
  } finally {
    localScope.dispose();
  }
}

/**
 * 以真實曲線弧長反求起終端退縮距離所對應的原邊保留區間 [uStart, uEnd] 與曲線參數 [tStart, tEnd]。
 * 注意：此 WASM build 未匯出 GCPnts_AbscissaPoint，改以 BRepAdaptor_Curve D1 高精度 Gauss-Legendre
 * 積分搭配 BRepGProp.LinearProperties 校準及二分精煉反求，確保非均勻 BSpline 與解析曲線皆精準。
 */
export function invertSetbackDistancesToInterval(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  startSetback: number,
  endSetback: number,
  options: SetbackArcIntervalOptions = {}
): SetbackIntervalResult {
  if (!Number.isFinite(startSetback) || startSetback < 0) {
    throw new Error(
      `變化半徑圓角起點退縮距離 (startSetback) 必須為大於等於 0 之有限數值（目前為 ${startSetback} mm）。`
    );
  }
  if (!Number.isFinite(endSetback) || endSetback < 0) {
    throw new Error(
      `變化半徑圓角終點退縮距離 (endSetback) 必須為大於等於 0 之有限數值（目前為 ${endSetback} mm）。`
    );
  }

  const respectOrientation = options.respectOrientation ?? true;
  const nSeg = Math.max(8, Math.floor(options.segments ?? DEFAULT_ARC_LENGTH_SEGMENTS));
  const localScope = new OCCTScope();

  try {
    const curve = localScope.track(new oc.BRepAdaptor_Curve_2(edge));
    const t0 = curve.FirstParameter();
    const t1 = curve.LastParameter();
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) {
      throw new Error('變化半徑圓角無法反求退縮弧長：邊線參數範圍無效或退化。');
    }

    const hasD1 = typeof curve.D1 === 'function';
    const params: number[] = new Array<number>(nSeg + 1);
    const cumArcs: number[] = new Array<number>(nSeg + 1);
    params[0] = t0;
    cumArcs[0] = 0;

    for (let i = 1; i <= nSeg; i++) {
      const tPrev = params[i - 1];
      const tCurr = t0 + ((t1 - t0) * i) / nSeg;
      params[i] = tCurr;
      cumArcs[i] =
        cumArcs[i - 1] + integrateCurveArcSegment(oc, curve, tPrev, tCurr, hasD1, localScope);
    }

    const rawTotal = cumArcs[nSeg];
    if (!Number.isFinite(rawTotal) || rawTotal <= 1e-9) {
      throw new Error('變化半徑圓角無法反求退縮弧長：邊線總長度接近 0。');
    }

    let totalLength = rawTotal;
    if (
      typeof oc.GProp_GProps_1 === 'function' &&
      typeof oc.BRepGProp?.LinearProperties === 'function'
    ) {
      const props = localScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      const exactLen = Math.abs(props.Mass());
      if (Number.isFinite(exactLen) && exactLen > 1e-9) {
        totalLength = exactLen;
      }
    }

    if (startSetback + endSetback >= totalLength - FILLET_SETBACK_OVERLAP_EPS) {
      throw new Error(
        `變化半徑圓角退縮距離重疊或超出邊長（起端 ${startSetback} + 終端 ${endSetback} >= 邊長 ${totalLength.toFixed(4)} mm）。`
      );
    }

    const edgeReversed = respectOrientation ? isTopoShapeReversed(oc, edge) : false;
    const scaleToRaw = rawTotal / totalLength;

    const uStart = Math.max(0, Math.min(1, startSetback / totalLength));
    const uEnd = Math.max(0, Math.min(1, 1 - endSetback / totalLength));
    const retainedLength = totalLength - startSetback - endSetback;

    const rawStartDist = (edgeReversed ? totalLength - startSetback : startSetback) * scaleToRaw;
    const rawEndDist = (edgeReversed ? endSetback : totalLength - endSetback) * scaleToRaw;

    const tStart = solveCurveParameterAtArcLength(
      oc,
      curve,
      t0,
      t1,
      cumArcs,
      params,
      rawStartDist,
      hasD1,
      localScope
    );
    const tEnd = solveCurveParameterAtArcLength(
      oc,
      curve,
      t0,
      t1,
      cumArcs,
      params,
      rawEndDist,
      hasD1,
      localScope
    );

    return {
      totalLength,
      startSetback,
      endSetback,
      uStart,
      uEnd,
      tStart,
      tEnd,
      retainedLength,
      edgeReversed,
    };
  } finally {
    localScope.dispose();
  }
}

/**
 * 將已正規化（依拓撲方向 start -> end 定義）之半徑曲線對齊至 OCCT BRepFilletAPI_MakeFillet
 * 實際採用的參數方向 (FirstParameter -> LastParameter)。
 * 實測 OCCT WASM 中 Add_3 / Add_5 會忽略 TopAbs_REVERSED，恆將 u=0 置於 FirstParameter；
 * 因此當邊線為 TopAbs_REVERSED 時，必須同步對稱翻轉半徑曲線以對齊物理端點與控制站點。
 */
export function alignFilletRadiusLawToEdge(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  law: FilletRadiusLaw
): EdgeOrientationAlignment {
  const localScope = new OCCTScope();
  try {
    const curve = localScope.track(new oc.BRepAdaptor_Curve_2(edge));
    const t0 = curve.FirstParameter();
    const t1 = curve.LastParameter();
    if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 <= t0) {
      throw new Error('變化半徑圓角無法讀取邊線起終端點：曲線參數範圍無效。');
    }

    const p0 = localScope.track(curve.Value(t0));
    const p1 = localScope.track(curve.Value(t1));
    const curveStart: Vector3D = { x: p0.X(), y: p0.Y(), z: p0.Z() };
    const curveEnd: Vector3D = { x: p1.X(), y: p1.Y(), z: p1.Z() };
    const edgeReversed = isTopoShapeReversed(oc, edge);

    return {
      edgeReversed,
      curveStart,
      curveEnd,
      topoStart: edgeReversed ? curveEnd : curveStart,
      topoEnd: edgeReversed ? curveStart : curveEnd,
      alignedLaw: edgeReversed ? reverseFilletRadiusLaw(law) : law,
    };
  } finally {
    localScope.dispose();
  }
}

/**
 * 將 FilletRadiusLaw 密集取樣為嚴格遞增之 (u, radius) 站點表，
 * 供 OCCT BRepFilletAPI_MakeFillet::Add_5 (Law_Interpol) 精確貼合 PCHIP / LINEAR 曲線，
 * 避免稀疏站點導致 OCCT 自然樣條產生 > 0.05 mm 偏差。
 */
export function sampleFilletRadiusLawForOCCT(
  law: FilletRadiusLaw,
  sampleCount = 21
): FilletRadiusStation[] {
  const count = Math.max(2, Math.floor(sampleCount));
  const rawUs: number[] = [0, 1];
  for (let i = 1; i < count - 1; i++) {
    rawUs.push(i / (count - 1));
  }
  const requiredUs = law.stations.map((s) => s.u);
  const allUs = [...rawUs, ...requiredUs].sort((a, b) => a - b);

  const uniqueUs: number[] = [];
  for (const u of allUs) {
    const isRequired = requiredUs.some((ru) => Math.abs(ru - u) <= 1e-12);
    if (uniqueUs.length === 0) {
      uniqueUs.push(u);
      continue;
    }
    const prev = uniqueUs[uniqueUs.length - 1];
    if (Math.abs(u - prev) <= FILLET_RADIUS_STATION_EPS) {
      const prevIsRequired = requiredUs.some((ru) => Math.abs(ru - prev) <= 1e-12);
      if (isRequired && !prevIsRequired) {
        uniqueUs[uniqueUs.length - 1] = u;
      }
      continue;
    }
    uniqueUs.push(u);
  }

  return uniqueUs.map((u) => ({
    u,
    radius: evalFilletRadiusAt(law, u),
  }));
}
