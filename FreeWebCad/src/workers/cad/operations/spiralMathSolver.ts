/**
 * 平面蝸線參數解析、自適應取樣與 Clamped B-Spline 求解器
 * File: FreeWebCad/src/workers/cad/operations/spiralMathSolver.ts
 */

import type {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../types/occ';
import type {
  SpiralCurveFeature,
  SpiralDirection,
  SpiralHandedness,
  SpiralLawType,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import {
  SketchPlaneDefinition,
  addVec,
  crossVec,
  normalizeVec,
  rotateVecByQuaternion,
  scaleVec,
} from '../../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { OCCTScope } from '../OCCTScope';
import { resolveSubShapeRef } from '../TNPEngine';
import { extractPlaneFromSolidFace } from '../dagReferenceResolver';
import { buildSubShapeIndex, getSubShape } from './tesselate';
import type { Vector3D } from '../../../types/math';

export interface SpiralEvalContext {
  oc: OpenCascadeInstance;
  currentSolid?: TopoDS_Shape;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  resolveShapeByFeatureId: (featureId: string) => TopoDS_Shape | undefined;
}

/** 校驗與正規化後之平面蝸線參數 */
export interface ResolvedSpiralParams {
  lawType: SpiralLawType;
  startRadius: number;
  endRadius: number;
  pitch: number;
  growthRate: number;
  revolutions: number;
  startAngleDeg: number;
  direction: SpiralDirection;
  handedness: SpiralHandedness;
  isReversed: boolean;
}

/** 蝸線所屬局部右手座標系 (Origin, xDir, yDir, zDir = xDir × yDir) */
export interface SpiralFrame {
  origin: Vector3D;
  xDir: Vector3D;
  yDir: Vector3D;
  zDir: Vector3D;
}

/** 單一參數取樣點（含嚴格共面 3D 位置、單位切向量、平面內法向、瞬時曲率與半徑） */
export interface SpiralSamplePoint {
  theta: number;
  radius: number;
  point: Vector3D;
  unitTangent: Vector3D;
  unitNormal: Vector3D;
  curvature: number;
}

/** Clamped Cubic C² B-Spline 數學解（純 TS 陣列，可直接寫入 OCCT 1-based 容器） */
export interface ClampedCubicBSplineData {
  poles: Vector3D[];
  knots: number[];
  mults: number[];
  degree: 3;
}

export type SpiralStripCapStyle = 'FLAT' | 'ROUND';

/** makeSpiral 輸出結果（wire 為 untracked，由呼叫端或 ShapeRegistry 接管生命週期） */
export interface MakeSpiralResult {
  wire: TopoDS_Wire;
  frame: SpiralFrame;
  params: ResolvedSpiralParams;
  arcLength: number;
  minRadiusOfCurvature: number;
  edgeCount: number;
  samplePoints: Vector3D[];
  repairedBasePlaneOrFaceRef?: TopoSubShapeRef;
}

/** makeSpiralStripFace 輸出結果（face 為 untracked，由呼叫端或 ShapeRegistry 接管生命週期） */
export interface MakeSpiralStripFaceResult {
  face: TopoDS_Face;
  frame: SpiralFrame;
  params: ResolvedSpiralParams;
  area: number;
  centerlineLength: number;
}

export const MAX_REVS_PER_SEGMENT = 4;
export const MAX_SAMPLES_PER_SEGMENT = 180;

/**
 * 1. 參數防呆校驗與正規化
 */
export function resolveSpiralParameters(spiral: SpiralCurveFeature): ResolvedSpiralParams {
  const startRadius = Number(spiral.startRadius);
  if (!Number.isFinite(startRadius) || startRadius < 1e-3) {
    throw new Error(`平面蝸線「${spiral.name}」起始半徑 r0 必須大於等於 0.001 mm。`);
  }

  const revolutions = Number(spiral.revolutions);
  if (!Number.isFinite(revolutions) || revolutions <= 1e-4) {
    throw new Error(`平面蝸線「${spiral.name}」總圈數必須大於 0.0001。`);
  }

  const lawType: SpiralLawType = spiral.lawType;
  const direction: SpiralDirection = spiral.direction ?? 'OUTWARD';
  const handedness: SpiralHandedness = spiral.handedness ?? 'CCW';
  const startAngleDeg = Number.isFinite(spiral.startAngleDeg) ? spiral.startAngleDeg : 0;
  const isReversed = Boolean(spiral.isReversed);
  const totalTheta = 2 * Math.PI * revolutions;

  if (lawType === 'ARCHIMEDEAN') {
    const pitch = Number(spiral.pitch);
    if (!Number.isFinite(pitch) || pitch <= 1e-4) {
      throw new Error(`阿基米德平面蝸線「${spiral.name}」的每圈間距 pitch 必須大於 0.0001 mm。`);
    }
    const endRadius =
      direction === 'OUTWARD'
        ? startRadius + pitch * revolutions
        : startRadius - pitch * revolutions;
    if (direction === 'INWARD' && endRadius < 1e-3) {
      throw new Error(
        `平面蝸線「${spiral.name}」向內收斂導致終點半徑 (${endRadius.toFixed(4)} mm) 穿越或過於接近原點，請減小圈數、縮小間距或增大起始半徑。`
      );
    }
    return {
      lawType,
      startRadius,
      endRadius,
      pitch,
      growthRate: 0,
      revolutions,
      startAngleDeg,
      direction,
      handedness,
      isReversed,
    };
  }

  if (lawType === 'LOGARITHMIC') {
    const growthRate = Number(spiral.growthRate);
    if (!Number.isFinite(growthRate) || growthRate <= 1e-6) {
      throw new Error(`對數平面蝸線「${spiral.name}」增長因子 growthRate 必須大於 1e-6。`);
    }
    const dirSign = direction === 'OUTWARD' ? 1 : -1;
    const endRadius = startRadius * Math.exp(dirSign * growthRate * totalTheta);
    if (direction === 'INWARD' && (!Number.isFinite(endRadius) || endRadius < 1e-3)) {
      throw new Error(
        `對數平面蝸線「${spiral.name}」向內收斂導致終點半徑小於 0.001 mm，請減小圈數或增長因子。`
      );
    }
    const pitch = Number.isFinite(spiral.pitch) && spiral.pitch > 0 ? Number(spiral.pitch) : 0;
    return {
      lawType,
      startRadius,
      endRadius,
      pitch,
      growthRate,
      revolutions,
      startAngleDeg,
      direction,
      handedness,
      isReversed,
    };
  }

  if (lawType === 'INVOLUTE') {
    const endRadius = startRadius * Math.hypot(1, totalTheta);
    const pitch = Number.isFinite(spiral.pitch) && spiral.pitch > 0 ? Number(spiral.pitch) : 0;
    return {
      lawType,
      startRadius,
      endRadius,
      pitch,
      growthRate: 0,
      revolutions,
      startAngleDeg,
      direction,
      handedness,
      isReversed,
    };
  }

  throw new Error(`平面蝸線「${spiral.name}」包含不支援的蝸線定律：${String(lawType)}`);
}

/**
 * 2. 解析平面蝸線局部右手座標系 (Origin, xDir, yDir, zDir)
 */
export function resolveSpiralFrame(
  spiral: SpiralCurveFeature,
  ctx: SpiralEvalContext,
  scope: OCCTScope
): { frame: SpiralFrame; repairedBasePlaneOrFaceRef?: TopoSubShapeRef } {
  let basePlane: SketchPlaneDefinition | null = null;
  let repairedRef: TopoSubShapeRef | undefined;

  const ref = spiral.basePlaneOrFaceRef;
  if (typeof ref === 'string') {
    basePlane = ctx.evaluatedDatumPlanes.get(ref) ?? null;
    if (!basePlane) {
      const defaults = getDefaultDatumPlanes();
      const def = defaults.find((d) => d.id === ref);
      if (def) {
        const rot = def.placement.rotation;
        basePlane = {
          id: def.id,
          name: def.name,
          origin: { ...def.placement.position },
          normal: normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot)),
          xDir: normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot)),
          yDir: normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot)),
        };
      }
    }
    if (!basePlane) {
      throw new Error(`找不到平面蝸線基準面「${ref}」。`);
    }
  } else if (ref && typeof ref === 'object') {
    const targetSolid =
      (ref.sourceFeatureId ? ctx.resolveShapeByFeatureId(ref.sourceFeatureId) : undefined) ??
      ctx.currentSolid;
    if (!targetSolid || targetSolid.IsNull()) {
      throw new Error(`找不到平面蝸線起點面「${ref.persistentId}」對應之 3D 實體。`);
    }

    const resolved = resolveSubShapeRef(ctx.oc, targetSolid, ref, scope);
    let faceIdx = ref.localIndex;
    if (resolved) {
      faceIdx = resolved.resolvedIndex;
      if (resolved.resolvedIndex !== ref.localIndex) {
        repairedRef = resolved.updatedRef;
      }
    } else {
      const subIdx = buildSubShapeIndex(ctx.oc, targetSolid, scope);
      if (faceIdx < 0 || faceIdx >= subIdx.faceCount) {
        throw new Error(`無法解析平面蝸線起點面參照「${ref.persistentId}」。`);
      }
      getSubShape(ctx.oc, subIdx, 'FACE', faceIdx);
    }

    basePlane = extractPlaneFromSolidFace(ctx.oc, targetSolid, faceIdx, 0, false, scope);
    if (!basePlane) {
      throw new Error(`無法從參考面「${ref.persistentId}」萃取平坦平面蝸線基準面。`);
    }
  } else {
    throw new Error(`平面蝸線「${spiral.name}」缺少基準面或實體平坦面參考。`);
  }

  let origin = { ...basePlane.origin };
  const xDir = normalizeVec(basePlane.xDir);
  let zDir = normalizeVec(basePlane.normal);

  if (spiral.centerOffset) {
    const u = Number.isFinite(spiral.centerOffset.u) ? spiral.centerOffset.u : 0;
    const v = Number.isFinite(spiral.centerOffset.v) ? spiral.centerOffset.v : 0;
    const baseY = normalizeVec(crossVec(zDir, xDir));
    origin = addVec(origin, addVec(scaleVec(xDir, u), scaleVec(baseY, v)));
  }

  if (spiral.isReversed) {
    zDir = scaleVec(zDir, -1);
  }

  const yDir = normalizeVec(crossVec(zDir, xDir));
  return {
    frame: { origin, xDir, yDir, zDir },
    repairedBasePlaneOrFaceRef: repairedRef,
  };
}

export function liftPlanarVec(frame: SpiralFrame, u: number, v: number, withOrigin: boolean): Vector3D {
  const vec = addVec(scaleVec(frame.xDir, u), scaleVec(frame.yDir, v));
  return withOrigin ? addVec(frame.origin, vec) : vec;
}

/**
 * 3. 三種蝸線定律之精確解析位置、單位切向量與局部曲率求值器（純 TS，無 OCCT 依賴）
 */
export function evaluateSpiralPointAndDerivative(
  params: ResolvedSpiralParams,
  frame: SpiralFrame,
  theta: number
): SpiralSamplePoint {
  const s = params.handedness === 'CW' ? -1 : 1;
  const d = params.direction === 'INWARD' ? -1 : 1;
  const phi0 = (params.startAngleDeg * Math.PI) / 180;
  const totalTheta = 2 * Math.PI * params.revolutions;

  let u = 0;
  let v = 0;
  let tu = 1;
  let tv = 0;
  let radius = params.startRadius;
  let curvature = 0;

  if (params.lawType === 'ARCHIMEDEAN') {
    const a = (d * params.pitch) / (2 * Math.PI);
    const r = Math.max(1e-6, params.startRadius + a * theta);
    const dr = a;
    const alpha = phi0 + s * theta;
    const cosA = Math.cos(alpha);
    const sinA = Math.sin(alpha);

    u = r * cosA;
    v = r * sinA;
    const du = dr * cosA - r * s * sinA;
    const dv = dr * sinA + r * s * cosA;
    const speed = Math.hypot(du, dv);
    tu = speed > 1e-14 ? du / speed : cosA;
    tv = speed > 1e-14 ? dv / speed : sinA;
    radius = r;
    curvature = (r * r + 2 * a * a) / Math.pow(r * r + a * a, 1.5);
  } else if (params.lawType === 'LOGARITHMIC') {
    const k = params.growthRate;
    const dk = d * k;
    const r = Math.max(1e-6, params.startRadius * Math.exp(dk * theta));
    const dr = dk * r;
    const alpha = phi0 + s * theta;
    const cosA = Math.cos(alpha);
    const sinA = Math.sin(alpha);

    u = r * cosA;
    v = r * sinA;
    const du = dr * cosA - r * s * sinA;
    const dv = dr * sinA + r * s * cosA;
    const speed = Math.hypot(du, dv);
    tu = speed > 1e-14 ? du / speed : cosA;
    tv = speed > 1e-14 ? dv / speed : sinA;
    radius = r;
    curvature = 1 / (r * Math.hypot(1, k));
  } else {
    // 圓漸開線 INVOLUTE：OUTWARD 時 τ = θ；INWARD 時反序遍歷 τ = totalTheta - θ
    const tau = d > 0 ? Math.max(0, theta) : Math.max(0, totalTheta - theta);
    const r0 = params.startRadius;
    const alpha = phi0 + s * tau;
    const cosA = Math.cos(alpha);
    const sinA = Math.sin(alpha);

    u = r0 * (cosA + s * tau * sinA);
    v = r0 * (sinA - s * tau * cosA);
    radius = Math.hypot(u, v);

    if (tau < 1e-7) {
      // θ -> 0+ 奇異極限：解析單位切向為 d*(cos φ0, sin φ0)，徹底避免零向量退化
      tu = d * Math.cos(phi0);
      tv = d * Math.sin(phi0);
      curvature = 0;
    } else {
      tu = d * cosA;
      tv = d * sinA;
      curvature = tau >= 1e-5 ? 1 / (r0 * tau) : 0;
    }
  }

  const point = liftPlanarVec(frame, u, v, true);
  const unitTangent = normalizeVec(liftPlanarVec(frame, tu, tv, false));
  const unitNormal = normalizeVec(crossVec(frame.zDir, unitTangent));

  return {
    theta,
    radius,
    point,
    unitTangent,
    unitNormal,
    curvature,
  };
}

export function evalInstantRadius(params: ResolvedSpiralParams, theta: number): number {
  const totalTheta = 2 * Math.PI * params.revolutions;
  if (params.lawType === 'ARCHIMEDEAN') {
    const dirSign = params.direction === 'INWARD' ? -1 : 1;
    return Math.max(1e-3, params.startRadius + dirSign * (params.pitch / (2 * Math.PI)) * theta);
  }
  if (params.lawType === 'LOGARITHMIC') {
    const dirSign = params.direction === 'INWARD' ? -1 : 1;
    return Math.max(1e-3, params.startRadius * Math.exp(dirSign * params.growthRate * theta));
  }
  const tau = params.direction === 'INWARD' ? Math.max(0, totalTheta - theta) : Math.max(0, theta);
  return params.startRadius * Math.hypot(1, tau);
}

/**
 * 4. 弦高自適應取樣與退化重複點濾除（純 TS）
 */
export function computeAdaptiveSpiralSamples(
  params: ResolvedSpiralParams,
  frame: SpiralFrame,
  thetaStart: number,
  thetaEnd: number,
  sagTolerance = 1e-3
): { samples: SpiralSamplePoint[]; minRadiusOfCurvature: number } {
  const sagTol = Math.max(1e-6, sagTolerance);
  const minStepRad = (0.5 * Math.PI) / 180;
  const maxStepRad = (10 * Math.PI) / 180;

  const rawSamples: SpiralSamplePoint[] = [];
  let theta = thetaStart;
  rawSamples.push(evaluateSpiralPointAndDerivative(params, frame, theta));

  while (theta < thetaEnd - 1e-12) {
    const r = evalInstantRadius(params, theta);
    const rawDelta = Math.sqrt((8 * sagTol) / Math.max(r, 0.1));
    const delta = Math.max(minStepRad, Math.min(maxStepRad, rawDelta));
    theta = Math.min(thetaEnd, theta + delta);
    if (thetaEnd - theta < 0.25 * minStepRad && theta < thetaEnd) {
      theta = thetaEnd;
    }
    rawSamples.push(evaluateSpiralPointAndDerivative(params, frame, theta));
  }

  if (rawSamples.length === 1 && Math.abs(thetaEnd - thetaStart) > 1e-12) {
    rawSamples.push(evaluateSpiralPointAndDerivative(params, frame, thetaEnd));
  }

  // 濾除與前點距離 < 1e-4 mm 之重複點，強制保留起終點
  const samples: SpiralSamplePoint[] = [rawSamples[0]];
  for (let i = 1; i + 1 < rawSamples.length; i++) {
    const prev = samples[samples.length - 1].point;
    const cur = rawSamples[i].point;
    if (Math.hypot(cur.x - prev.x, cur.y - prev.y, cur.z - prev.z) >= 1e-4) {
      samples.push(rawSamples[i]);
    }
  }
  if (rawSamples.length >= 2) {
    const endSample = rawSamples[rawSamples.length - 1];
    while (samples.length > 1) {
      const prev = samples[samples.length - 1].point;
      const distToEnd = Math.hypot(
        endSample.point.x - prev.x,
        endSample.point.y - prev.y,
        endSample.point.z - prev.z
      );
      if (distToEnd < 1e-4) {
        samples.pop();
      } else {
        break;
      }
    }
    samples.push(endSample);
  }

  let minRadiusOfCurvature = Infinity;
  for (const s of samples) {
    if (s.curvature > 1e-12) {
      const rCurv = 1 / s.curvature;
      if (rCurv < minRadiusOfCurvature) {
        minRadiusOfCurvature = rCurv;
      }
    }
  }
  if (!Number.isFinite(minRadiusOfCurvature)) {
    minRadiusOfCurvature = params.startRadius;
  }

  return { samples, minRadiusOfCurvature };
}

/**
 * Cox-de Boor 求節點 span 下非零 3 次基底函數 N_{span-p, p} .. N_{span, p}
 */
export function evaluateBSplineBasisAtSpan(
  span: number,
  u: number,
  degree: number,
  knotsU: number[]
): number[] {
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

/**
 * 5. 非均勻弦長參數化 Clamped Cubic C² B-Spline 求解器（O(M) Thomas Algorithm）
 */
export function solveClampedCubicBSpline(
  points: Vector3D[],
  startTangent: Vector3D,
  endTangent: Vector3D
): ClampedCubicBSplineData {
  if (points.length < 2) {
    throw new Error('solveClampedCubicBSpline: 至少需要 2 個取樣點。');
  }

  const t0Vec = normalizeVec(startTangent);
  const tmVec = normalizeVec(endTangent);
  const m = points.length - 1;

  const t = new Array<number>(m + 1);
  t[0] = 0;
  for (let i = 0; i < m; i++) {
    const chord = Math.hypot(
      points[i + 1].x - points[i].x,
      points[i + 1].y - points[i].y,
      points[i + 1].z - points[i].z
    );
    t[i + 1] = t[i] + Math.max(1e-9, chord);
  }

  if (m === 1) {
    const segLen = t[1] - t[0];
    const p0 = { ...points[0] };
    const p3 = { ...points[1] };
    const p1 = addVec(p0, scaleVec(t0Vec, segLen / 3));
    const p2 = addVec(p3, scaleVec(tmVec, -segLen / 3));
    return {
      poles: [p0, p1, p2, p3],
      knots: [t[0], t[1]],
      mults: [4, 4],
      degree: 3,
    };
  }

  const mults = new Array<number>(m + 1).fill(1);
  mults[0] = 4;
  mults[m] = 4;

  // 展開完整節點向量 U，長度 m + 7：U[i + 3] = t[i]
  const knotsU: number[] = [t[0], t[0], t[0], t[0]];
  for (let i = 1; i < m; i++) {
    knotsU.push(t[i]);
  }
  knotsU.push(t[m], t[m], t[m], t[m]);

  const p0 = { ...points[0] };
  const pLast = { ...points[m] };
  const p1 = addVec(p0, scaleVec(t0Vec, (t[1] - t[0]) / 3));
  const pPenult = addVec(pLast, scaleVec(tmVec, -(t[m] - t[m - 1]) / 3));

  const interiorCount = m - 1;
  const sub = new Array<number>(interiorCount).fill(0);
  const diag = new Array<number>(interiorCount).fill(1);
  const sup = new Array<number>(interiorCount).fill(0);
  const rhsX = new Array<number>(interiorCount).fill(0);
  const rhsY = new Array<number>(interiorCount).fill(0);
  const rhsZ = new Array<number>(interiorCount).fill(0);

  for (let r = 0; r < interiorCount; r++) {
    const i = r + 1;
    const span = i + 3;
    const basis = evaluateBSplineBasisAtSpan(span, t[i], 3, knotsU);
    // 於 t_i = U[i+3]，僅 N_{i,3}(t_i), N_{i+1,3}(t_i), N_{i+2,3}(t_i) 非零
    const wPrev = basis[0];
    const wCurr = basis[1];
    const wNext = basis[2];

    diag[r] = wCurr;
    let rx = points[i].x;
    let ry = points[i].y;
    let rz = points[i].z;

    if (r === 0) {
      rx -= wPrev * p1.x;
      ry -= wPrev * p1.y;
      rz -= wPrev * p1.z;
    } else {
      sub[r] = wPrev;
    }

    if (r === interiorCount - 1) {
      rx -= wNext * pPenult.x;
      ry -= wNext * pPenult.y;
      rz -= wNext * pPenult.z;
    } else {
      sup[r] = wNext;
    }

    rhsX[r] = rx;
    rhsY[r] = ry;
    rhsZ[r] = rz;
  }

  // O(M) Thomas Algorithm 三對角求解
  for (let r = 1; r < interiorCount; r++) {
    const factor = Math.abs(diag[r - 1]) > 1e-14 ? sub[r] / diag[r - 1] : 0;
    diag[r] -= factor * sup[r - 1];
    rhsX[r] -= factor * rhsX[r - 1];
    rhsY[r] -= factor * rhsY[r - 1];
    rhsZ[r] -= factor * rhsZ[r - 1];
  }

  const interiorPoles: Vector3D[] = new Array<Vector3D>(interiorCount);
  const lastR = interiorCount - 1;
  const lastDenom = Math.abs(diag[lastR]) > 1e-14 ? diag[lastR] : 1;
  interiorPoles[lastR] = {
    x: rhsX[lastR] / lastDenom,
    y: rhsY[lastR] / lastDenom,
    z: rhsZ[lastR] / lastDenom,
  };
  for (let r = lastR - 1; r >= 0; r--) {
    const denom = Math.abs(diag[r]) > 1e-14 ? diag[r] : 1;
    interiorPoles[r] = {
      x: (rhsX[r] - sup[r] * interiorPoles[r + 1].x) / denom,
      y: (rhsY[r] - sup[r] * interiorPoles[r + 1].y) / denom,
      z: (rhsZ[r] - sup[r] * interiorPoles[r + 1].z) / denom,
    };
  }

  return {
    poles: [p0, p1, ...interiorPoles, pPenult, pLast],
    knots: t,
    mults,
    degree: 3,
  };
}
