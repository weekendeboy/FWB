/**
 * 縮進圓角阻尼 LM 曲面 UV 反求與 2D/3D Bézier 橋接邊建構
 * File: FreeWebCad/src/workers/cad/operations/setbackFillet/setbackUVAndBridge.ts
 */

import {
  TopoDS_Face,
  TopoDS_Edge,
  BRepAdaptor_Surface,
  Handle_Geom2d_Curve,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import {
  type VertexCornerConvexity,
  type SurfaceUVInversionResult,
  type BridgeBezier2DResult,
  type SetbackBridgeEdgeResult,
  type SetbackCenterGuideResult,
  type QuadRadialSubdivisionTopology,
  type PatchBoundaryContinuityReport,
  getNumericEnum,
  addVec,
  subVec,
  scaleVec,
  dotVec,
  crossVec,
  vecDist,
  normalizeVec,
  isShapeReversed,
  solve3x3Linear,
} from './setbackValidation';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import { getEdgeEndpointsAndLength } from './setbackValidation';

export function computeCubicBezierBridge2D(input: {
  p0: { u: number; v: number };
  t0: { u: number; v: number };
  p3: { u: number; v: number };
  t3: { u: number; v: number };
  shoulderRatio?: number;
}): BridgeBezier2DResult {
  const { p0, p3 } = input;
  const k = Math.max(0.35, Math.min(0.9, input.shoulderRatio ?? 0.65));

  const norm2 = (v: { u: number; v: number }) => {
    const m = Math.hypot(v.u, v.v);
    return m > 1e-12 ? { u: v.u / m, v: v.v / m } : { u: 1, v: 0 };
  };
  const d0 = norm2(input.t0);
  const d3 = norm2(input.t3);

  const du = p3.u - p0.u;
  const dv = p3.v - p0.v;
  const chord = Math.hypot(du, dv);

  // 求解 p0 + λ0 d0 = p3 + λ3 d3
  const det = -d0.u * d3.v + d0.v * d3.u;
  let usedRayIntersection = false;
  let p1 = { u: p0.u, v: p0.v };
  let p2 = { u: p3.u, v: p3.v };

  if (Math.abs(det) > 1e-6 && chord > 1e-9) {
    const lam0 = (-du * d3.v + dv * d3.u) / det;
    const lam3 = (d0.u * dv - d0.v * du) / det;
    if (lam0 > 1e-6 && lam3 > 1e-6 && lam0 <= 12 * chord && lam3 <= 12 * chord) {
      const qU = p0.u + lam0 * d0.u;
      const qV = p0.v + lam0 * d0.v;
      p1 = { u: p0.u + k * (qU - p0.u), v: p0.v + k * (qV - p0.v) };
      p2 = { u: p3.u + k * (qU - p3.u), v: p3.v + k * (qV - p3.v) };
      usedRayIntersection = true;
    }
  }

  if (!usedRayIntersection) {
    // 平行／鈍角／雙曲無前向交點：弦長 Hermite 縮放（帶肩比調整係數）
    const scale = (chord / 3) * (k / 0.65);
    p1 = { u: p0.u + scale * d0.u, v: p0.v + scale * d0.v };
    p2 = { u: p3.u + scale * d3.u, v: p3.v + scale * d3.v };
  }

  const poles2d: BridgeBezier2DResult['poles2d'] = [
    { u: p0.u, v: p0.v },
    p1,
    p2,
    { u: p3.u, v: p3.v },
  ];

  // 計算 Bézier 一階與二階導數及 2D 曲率 κ(t)
  const evalCurvature = (t: number): number => {
    const mt = 1 - t;
    const b1x =
      3 * mt * mt * (p1.u - p0.u) +
      6 * mt * t * (p2.u - p1.u) +
      3 * t * t * (p3.u - p2.u);
    const b1y =
      3 * mt * mt * (p1.v - p0.v) +
      6 * mt * t * (p2.v - p1.v) +
      3 * t * t * (p3.v - p2.v);
    const b2x =
      6 * mt * (p2.u - 2 * p1.u + p0.u) + 6 * t * (p3.u - 2 * p2.u + p1.u);
    const b2y =
      6 * mt * (p2.v - 2 * p1.v + p0.v) + 6 * t * (p3.v - 2 * p2.v + p1.v);
    const speed = Math.hypot(b1x, b1y);
    if (speed < 1e-12) return 0;
    return Math.abs(b1x * b2y - b1y * b2x) / Math.pow(speed, 3);
  };

  const startCurvature2D = evalCurvature(0);
  const endCurvature2D = evalCurvature(1);
  let maxCurvature2D = Math.max(startCurvature2D, endCurvature2D);
  for (let i = 1; i < 100; i++) {
    const kVal = evalCurvature(i / 100);
    if (kVal > maxCurvature2D) maxCurvature2D = kVal;
  }

  return {
    poles2d,
    usedRayIntersection,
    startCurvature2D,
    endCurvature2D,
    maxCurvature2D,
    minRadiusOfCurvature2D: maxCurvature2D > 1e-12 ? 1 / maxCurvature2D : Infinity,
  };
}

// ============================================================================
// 5. 頂點凹凸分類與折衷中心導引點
// ============================================================================

export function computeSetbackCenterGuidePoint(input: {
  cornerConvexity: VertexCornerConvexity;
  arcMidpoints: readonly Vector3D[];
  arcMidNormals: readonly Vector3D[];
  boundaryKeypoints: readonly Vector3D[];
}): SetbackCenterGuideResult {
  const { cornerConvexity, arcMidpoints, arcMidNormals, boundaryKeypoints } = input;
  const kpCount = Math.max(1, boundaryKeypoints.length);
  const cSum = boundaryKeypoints.reduce((acc, p) => addVec(acc, p), { x: 0, y: 0, z: 0 });
  const boundaryCentroid = scaleVec(cSum, 1 / kpCount);

  const unitNormals = arcMidNormals.map((n) => normalizeVec(n));
  const avgRaw = unitNormals.reduce((acc, n) => addVec(acc, n), { x: 0, y: 0, z: 0 });
  const averageNormal = normalizeVec(avgRaw);

  let minNormalDot = 1;
  for (const n of unitNormals) {
    const d = dotVec(n, averageNormal);
    if (d < minNormalDot) minNormalDot = d;
  }
  const bijectiveProjectionSafe = minNormalDot > 0.1;

  if (cornerConvexity === 'MIXED_SADDLE' || !bijectiveProjectionSafe || arcMidpoints.length === 0) {
    return {
      useCenterPoint: false,
      centerPoint: boundaryCentroid,
      boundaryCentroid,
      averageNormal,
      minNormalDot,
      bijectiveProjectionSafe,
    };
  }

  // 純凸或純凹角：求解最小平方切面交匯頂點 A_apex，取 P_center = 0.5 * (C_b + A_apex)
  const M: number[][] = [
    [1e-8, 0, 0],
    [0, 1e-8, 0],
    [0, 0, 1e-8],
  ];
  const rhs = [1e-8 * boundaryCentroid.x, 1e-8 * boundaryCentroid.y, 1e-8 * boundaryCentroid.z];

  for (let i = 0; i < arcMidpoints.length && i < unitNormals.length; i++) {
    const n = unitNormals[i];
    const p = arcMidpoints[i];
    const np = dotVec(n, p);
    const nArr = [n.x, n.y, n.z];
    for (let r = 0; r < 3; r++) {
      rhs[r] += np * nArr[r];
      for (let c = 0; c < 3; c++) {
        M[r][c] += nArr[r] * nArr[c];
      }
    }
  }

  const apex = solve3x3Linear(M, rhs) ?? boundaryCentroid;
  let maxKeypointSpan = 0;
  for (const kp of boundaryKeypoints) {
    const d = vecDist(kp, boundaryCentroid);
    if (d > maxKeypointSpan) maxKeypointSpan = d;
  }
  if (
    !Number.isFinite(apex.x) ||
    !Number.isFinite(apex.y) ||
    !Number.isFinite(apex.z) ||
    (maxKeypointSpan > 1e-6 && vecDist(apex, boundaryCentroid) > maxKeypointSpan * 5)
  ) {
    return {
      useCenterPoint: false,
      centerPoint: boundaryCentroid,
      boundaryCentroid,
      averageNormal,
      minNormalDot,
      bijectiveProjectionSafe: false,
    };
  }
  const centerPoint = scaleVec(addVec(boundaryCentroid, apex), 0.5);

  return {
    useCenterPoint: true,
    centerPoint,
    apexPoint: apex,
    boundaryCentroid,
    averageNormal,
    minNormalDot,
    bijectiveProjectionSafe,
  };
}

// ============================================================================
// 6. 2N 四邊形放射細分歐拉拓撲 (V=4N+1, E=6N, F=2N, χ=1)
// ============================================================================

export function computeQuadRadialSubdivisionTopology(
  valenceN: number
): QuadRadialSubdivisionTopology {
  const n = Math.max(3, Math.round(valenceN));
  const quadCount = 2 * n;
  const outerVerts = 4 * n;
  const vertexCount = outerVerts + 1;
  const edgeCount = 6 * n;
  const faceCount = quadCount;
  const eulerCharacteristic = vertexCount - edgeCount + faceCount;

  const quadCornerIndices: Array<[number, number, number, number]> = [];
  for (let k = 0; k < quadCount; k++) {
    const a = 1 + 2 * k;
    const b = 1 + (2 * k + 1);
    const c = 1 + ((2 * k + 2) % outerVerts);
    quadCornerIndices.push([0, a, b, c]);
  }

  return {
    valenceN: n,
    vertexCount,
    edgeCount,
    faceCount,
    eulerCharacteristic,
    quadCornerIndices,
  };
}

// ============================================================================
// 7 & 8. 無 GeomProjLib 之阻尼 LM UV 反算與第一基本形式映射
// ============================================================================

export function invertSurfaceUVDampedLM(
  oc: OpenCascadeInstance,
  adaptor: BRepAdaptor_Surface,
  targetPoint: Vector3D,
  scope: OCCTScope,
  initialGuess?: { u: number; v: number }
): SurfaceUVInversionResult {
  void scope;
  const inner = new OCCTScope();
  try {
    const rawU0 = typeof adaptor.FirstUParameter === 'function' ? adaptor.FirstUParameter() : 0;
    const rawU1 = typeof adaptor.LastUParameter === 'function' ? adaptor.LastUParameter() : 1;
    const rawV0 = typeof adaptor.FirstVParameter === 'function' ? adaptor.FirstVParameter() : 0;
    const rawV1 = typeof adaptor.LastVParameter === 'function' ? adaptor.LastVParameter() : 1;

    const clampFinite = (val: number, fallback: number): number =>
      Number.isFinite(val) && Math.abs(val) < 1e6 ? val : fallback;

    const uMin = clampFinite(rawU0, -500);
    const uMax = clampFinite(rawU1, 500);
    const vMin = clampFinite(rawV0, -500);
    const vMax = clampFinite(rawV1, 500);

    const pBuf = inner.track(new oc.gp_Pnt_1());
    const d1UBuf = inner.track(new oc.gp_Vec_1());
    const d1VBuf = inner.track(new oc.gp_Vec_1());

    const evalSurf = (u: number, v: number): { p: Vector3D; su: Vector3D; sv: Vector3D } => {
      if (typeof adaptor.D1 === 'function') {
        adaptor.D1(u, v, pBuf, d1UBuf, d1VBuf);
        return {
          p: { x: pBuf.X(), y: pBuf.Y(), z: pBuf.Z() },
          su: { x: d1UBuf.X(), y: d1UBuf.Y(), z: d1UBuf.Z() },
          sv: { x: d1VBuf.X(), y: d1VBuf.Y(), z: d1VBuf.Z() },
        };
      }
      if (typeof adaptor.Value !== 'function') {
        throw new Error('invertSurfaceUVDampedLM: BRepAdaptor_Surface 缺少 D1 與 Value。');
      }
      const val = inner.track(adaptor.Value(u, v));
      const p: Vector3D = { x: val.X(), y: val.Y(), z: val.Z() };
      const epsU = 1e-5;
      const epsV = 1e-5;
      const vu = inner.track(adaptor.Value(u + epsU, v));
      const vv = inner.track(adaptor.Value(u, v + epsV));
      return {
        p,
        su: scaleVec(subVec({ x: vu.X(), y: vu.Y(), z: vu.Z() }, p), 1 / epsU),
        sv: scaleVec(subVec({ x: vv.X(), y: vv.Y(), z: vv.Z() }, p), 1 / epsV),
      };
    };

    // 先檢查解析曲面初值（特別保護無界圓柱 / 圓錐）
    let bestU = 0.5 * (uMin + uMax);
    let bestV = 0.5 * (vMin + vMax);
    let bestD2 = Infinity;

    if (initialGuess) {
      bestU = initialGuess.u;
      bestV = initialGuess.v;
      bestD2 = vecDist(evalSurf(bestU, bestV).p, targetPoint) ** 2;
    } else {
      const sType = getNumericEnum(adaptor.GetType());
      if (sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Plane)) {
        const pln = inner.track(adaptor.Plane());
        const ax3 = inner.track(pln.Position());
        const loc = inner.track(ax3.Location());
        const xDir = inner.track(ax3.XDirection());
        const yDir = typeof ax3.YDirection === 'function' ? inner.track(ax3.YDirection()) : null;
        const nDir = inner.track(ax3.Direction());
        const origin: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
        const ex = normalizeVec({ x: xDir.X(), y: xDir.Y(), z: xDir.Z() });
        const en = normalizeVec({ x: nDir.X(), y: nDir.Y(), z: nDir.Z() });
        const ey = yDir
          ? normalizeVec({ x: yDir.X(), y: yDir.Y(), z: yDir.Z() })
          : normalizeVec(crossVec(en, ex));
        const rel = subVec(targetPoint, origin);
        bestU = dotVec(rel, ex);
        bestV = dotVec(rel, ey);
        bestD2 = vecDist(evalSurf(bestU, bestV).p, targetPoint) ** 2;
      } else if (
        sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder) &&
        typeof adaptor.Cylinder === 'function'
      ) {
        const cyl = inner.track(adaptor.Cylinder());
        const ax3 = inner.track(cyl.Position());
        const loc = inner.track(ax3.Location());
        const xDir = inner.track(ax3.XDirection());
        const yDir = typeof ax3.YDirection === 'function' ? inner.track(ax3.YDirection()) : null;
        const nDir = inner.track(ax3.Direction());
        const origin: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
        const ex = normalizeVec({ x: xDir.X(), y: xDir.Y(), z: xDir.Z() });
        const ez = normalizeVec({ x: nDir.X(), y: nDir.Y(), z: nDir.Z() });
        const ey = yDir
          ? normalizeVec({ x: yDir.X(), y: yDir.Y(), z: yDir.Z() })
          : normalizeVec(crossVec(ez, ex));
        const rel = subVec(targetPoint, origin);
        let uBase = Math.atan2(dotVec(rel, ey), dotVec(rel, ex));
        if (uBase < 0) uBase += 2 * Math.PI;
        bestV = dotVec(rel, ez);
        const uCands = [uBase, uBase - 2 * Math.PI, uBase + 2 * Math.PI];
        for (const uCand of uCands) {
          const d2 = vecDist(evalSurf(uCand, bestV).p, targetPoint) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestU = uCand;
          }
        }
      } else {
        // 13x13 粗網格尋優（僅在合理邊界內取樣）
        const scanU0 = Number.isFinite(rawU0) && Math.abs(rawU0) < 1e6 ? rawU0 : -50;
        const scanU1 = Number.isFinite(rawU1) && Math.abs(rawU1) < 1e6 ? rawU1 : 50;
        const scanV0 = Number.isFinite(rawV0) && Math.abs(rawV0) < 1e6 ? rawV0 : -50;
        const scanV1 = Number.isFinite(rawV1) && Math.abs(rawV1) < 1e6 ? rawV1 : 50;
        for (let iu = 0; iu <= 12; iu++) {
          const u = scanU0 + ((scanU1 - scanU0) * iu) / 12;
          for (let iv = 0; iv <= 12; iv++) {
            const v = scanV0 + ((scanV1 - scanV0) * iv) / 12;
            const p = evalSurf(u, v).p;
            const d2 = vecDist(p, targetPoint) ** 2;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestU = u;
              bestV = v;
            }
          }
        }
      }
    }

    // 阻尼 Levenberg-Marquardt 疊代
    let u = bestU;
    let v = bestV;
    let curEval = evalSurf(u, v);
    let curD2 = vecDist(curEval.p, targetPoint) ** 2;
    let lambda = 1e-8;
    let iterations = 0;

    for (let iter = 0; iter < 40; iter++) {
      iterations = iter + 1;
      if (Math.sqrt(curD2) < 1e-12) break;

      const res = subVec(curEval.p, targetPoint);
      const g11 = dotVec(curEval.su, curEval.su) + lambda;
      const g12 = dotVec(curEval.su, curEval.sv);
      const g22 = dotVec(curEval.sv, curEval.sv) + lambda;
      const det = g11 * g22 - g12 * g12;
      if (Math.abs(det) < 1e-24) break;

      const rhsU = -dotVec(curEval.su, res);
      const rhsV = -dotVec(curEval.sv, res);
      const du = (g22 * rhsU - g12 * rhsV) / det;
      const dv = (g11 * rhsV - g12 * rhsU) / det;

      if (Math.hypot(du, dv) < 1e-13) break;

      const uCand = Math.max(uMin - 1e-2, Math.min(uMax + 1e-2, u + du));
      const vCand = Math.max(vMin - 1e-2, Math.min(vMax + 1e-2, v + dv));
      const candEval = evalSurf(uCand, vCand);
      const candD2 = vecDist(candEval.p, targetPoint) ** 2;

      if (candD2 < curD2) {
        u = uCand;
        v = vCand;
        curEval = candEval;
        curD2 = candD2;
        lambda = Math.max(1e-12, lambda * 0.25);
      } else {
        lambda *= 10;
        if (lambda > 1e8) break;
      }
    }

    const residualMm = Math.sqrt(curD2);
    return {
      u,
      v,
      point3D: curEval.p,
      residualMm,
      iterations,
      converged: residualMm < 1e-5,
    };
  } finally {
    inner.dispose();
  }
}

export function map3DTangentToSurfaceUV(
  tangent3D: Vector3D,
  dSu: Vector3D,
  dSv: Vector3D
): { u: number; v: number } {
  const g11 = dotVec(dSu, dSu);
  const g12 = dotVec(dSu, dSv);
  const g22 = dotVec(dSv, dSv);
  const det = g11 * g22 - g12 * g12;
  const bu = dotVec(tangent3D, dSu);
  const bv = dotVec(tangent3D, dSv);

  if (Math.abs(det) < 1e-16) {
    return {
      u: g11 > 1e-12 ? bu / g11 : 0,
      v: g22 > 1e-12 ? bv / g22 : 0,
    };
  }
  return {
    u: (g22 * bu - g12 * bv) / det,
    v: (g11 * bv - g12 * bu) / det,
  };
}

// ============================================================================
// 9. 於目標面直建具合法 PCurve + 3D 曲線之 G1 三次 Bézier 橋接邊
// ============================================================================

export function buildSetbackBridgeEdgeOnFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  startPoint: Vector3D,
  startTangentTowardCorner: Vector3D,
  endPoint: Vector3D,
  endTangentTowardCorner: Vector3D,
  shoulderRatio: number,
  scope: OCCTScope
): SetbackBridgeEdgeResult {
  if (typeof oc.Geom2d_BSplineCurve_1 !== 'function' || !oc.BRep_Tool?.Surface_2) {
    throw new Error('buildSetbackBridgeEdgeOnFace: 缺少 Geom2d_BSplineCurve_1 或 BRep_Tool.Surface_2。');
  }

  const inner = new OCCTScope();
  try {
    const adaptor = inner.track(new oc.BRepAdaptor_Surface_2(face, true));
    const invA = invertSurfaceUVDampedLM(oc, adaptor, startPoint, inner);
    const invB = invertSurfaceUVDampedLM(oc, adaptor, endPoint, inner);
    if (invA.residualMm > 0.1 || invB.residualMm > 0.1) {
      throw new Error(
        `buildSetbackBridgeEdgeOnFace: 橋接端點 UV 反算殘差過大 (start=${invA.residualMm.toFixed(4)} mm, end=${invB.residualMm.toFixed(4)} mm)。`
      );
    }

    const uA = invA.u;
    const vA = invA.v;
    let uB = invB.u;
    let vB = invB.v;
    let unwrappedPeriodicSeam = false;

    const sType = getNumericEnum(adaptor.GetType());
    const isPeriodicU =
      sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder) ||
      sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cone) ||
      sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Sphere) ||
      sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Torus);

    if (isPeriodicU) {
      while (uB - uA > Math.PI) {
        uB -= 2 * Math.PI;
        unwrappedPeriodicSeam = true;
      }
      while (uA - uB > Math.PI) {
        uB += 2 * Math.PI;
        unwrappedPeriodicSeam = true;
      }
    }
    if (sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Torus)) {
      while (vB - vA > Math.PI) {
        vB -= 2 * Math.PI;
        unwrappedPeriodicSeam = true;
      }
      while (vA - vB > Math.PI) {
        vB += 2 * Math.PI;
        unwrappedPeriodicSeam = true;
      }
    }

    const pBuf = inner.track(new oc.gp_Pnt_1());
    const suBuf = inner.track(new oc.gp_Vec_1());
    const svBuf = inner.track(new oc.gp_Vec_1());
    const getD1 = (u: number, v: number): { su: Vector3D; sv: Vector3D } => {
      if (typeof adaptor.D1 === 'function') {
        adaptor.D1(u, v, pBuf, suBuf, svBuf);
        return {
          su: { x: suBuf.X(), y: suBuf.Y(), z: suBuf.Z() },
          sv: { x: svBuf.X(), y: svBuf.Y(), z: svBuf.Z() },
        };
      }
      return { su: { x: 1, y: 0, z: 0 }, sv: { x: 0, y: 1, z: 0 } };
    };

    const d1A = getD1(uA, vA);
    const d1B = getD1(uB, vB);

    const rawTA = map3DTangentToSurfaceUV(normalizeVec(startTangentTowardCorner), d1A.su, d1A.sv);
    const rawTB = map3DTangentToSurfaceUV(normalizeVec(endTangentTowardCorner), d1B.su, d1B.sv);
    const chordU = uB - uA;
    const chordV = vB - vA;
    const tA_uv =
      Math.hypot(rawTA.u, rawTA.v) > 1e-9 ? rawTA : { u: chordU, v: chordV };
    const tB_uv =
      Math.hypot(rawTB.u, rawTB.v) > 1e-9 ? rawTB : { u: -chordU, v: -chordV };

    const bez2d = computeCubicBezierBridge2D({
      p0: { u: uA, v: vA },
      t0: tA_uv,
      p3: { u: uB, v: vB },
      t3: tB_uv,
      shoulderRatio,
    });

    const ocPoles = inner.track(new oc.TColgp_Array1OfPnt2d_2(1, 4));
    for (let i = 0; i < 4; i++) {
      const gp2 = inner.track(new oc.gp_Pnt2d_3(bez2d.poles2d[i].u, bez2d.poles2d[i].v));
      ocPoles.SetValue(i + 1, gp2);
    }
    const ocKnots = inner.track(new oc.TColStd_Array1OfReal_2(1, 2));
    ocKnots.SetValue(1, 0.0);
    ocKnots.SetValue(2, 1.0);
    const ocMults = inner.track(new oc.TColStd_Array1OfInteger_2(1, 2));
    ocMults.SetValue(1, 4);
    ocMults.SetValue(2, 4);

    // 裸指標走 trackTransient，Handle 外殼走 track
    const geom2d = inner.trackTransient(
      new oc.Geom2d_BSplineCurve_1(ocPoles, ocKnots, ocMults, 3, false)
    );
    const hC2d: Handle_Geom2d_Curve = inner.track(new oc.Handle_Geom2d_Curve_2(geom2d));
    const hSurf = inner.track(oc.BRep_Tool.Surface_2(face));
    const mkEdge = inner.track(new oc.BRepBuilderAPI_MakeEdge_31(hC2d, hSurf, 0.0, 1.0));
    if (!mkEdge.IsDone()) {
      throw new Error('buildSetbackBridgeEdgeOnFace: BRepBuilderAPI_MakeEdge_31 建立 PCurve 邊失敗。');
    }

    const edge = inner.track(mkEdge.Edge());
    oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 0);

    // 驗證 3D 弧長與首尾 G1 切向誤差
    const edgeProps = getEdgeEndpointsAndLength(oc, edge, inner);
    if (!Number.isFinite(edgeProps.length) || edgeProps.length <= 1e-6) {
      throw new Error('buildSetbackBridgeEdgeOnFace: 建立之橋接邊弧長無效或退化。');
    }
    const targetStartTan = normalizeVec(startTangentTowardCorner);
    const targetEndTan = scaleVec(normalizeVec(endTangentTowardCorner), -1);
    const cosStart = Math.max(-1, Math.min(1, dotVec(edgeProps.startTan, targetStartTan)));
    const cosEnd = Math.max(-1, Math.min(1, dotVec(edgeProps.endTan, targetEndTan)));
    const startTangentErrorDeg = (Math.acos(cosStart) * 180) / Math.PI;
    const endTangentErrorDeg = (Math.acos(cosEnd) * 180) / Math.PI;

    // 全數驗證成功後才將最終邊線移交予呼叫端 scope
    inner.transferOwnership(edge, scope);
    return {
      edge,
      poles2d: bez2d.poles2d,
      arcLengthMm: edgeProps.length,
      startTangentErrorDeg,
      endTangentErrorDeg,
      unwrappedPeriodicSeam,
    };
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 10. TS 端 2N 邊界 G0 間隙與 G1 法向夾角 7 點採樣驗收
// ============================================================================

export function evaluateFaceUnitNormalAtPoint(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pt: Vector3D
): { normal: Vector3D; residualMm: number } {
  const inner = new OCCTScope();
  try {
    const adaptor = inner.track(new oc.BRepAdaptor_Surface_2(face, true));
    const inv = invertSurfaceUVDampedLM(oc, adaptor, pt, inner);
    const pBuf = inner.track(new oc.gp_Pnt_1());
    const dUBuf = inner.track(new oc.gp_Vec_1());
    const dVBuf = inner.track(new oc.gp_Vec_1());

    let normal: Vector3D;
    if (typeof adaptor.D1 === 'function') {
      adaptor.D1(inv.u, inv.v, pBuf, dUBuf, dVBuf);
      normal = normalizeVec(
        crossVec(
          { x: dUBuf.X(), y: dUBuf.Y(), z: dUBuf.Z() },
          { x: dVBuf.X(), y: dVBuf.Y(), z: dVBuf.Z() }
        )
      );
    } else {
      normal = { x: 0, y: 0, z: 1 };
    }
    if (isShapeReversed(oc, face)) {
      normal = scaleVec(normal, -1);
    }
    return { normal, residualMm: inv.residualMm };
  } finally {
    inner.dispose();
  }
}

export interface PatchBoundaryConstraintItem {
  edge: TopoDS_Edge;
  supportFace: TopoDS_Face;
}

export interface MultiPatchContinuityEntry {
  patchFace: TopoDS_Face;
  constraints: readonly PatchBoundaryConstraintItem[];
}

export interface PatchInternalSeamItem {
  edge: TopoDS_Edge;
  faceA: TopoDS_Face;
  faceB: TopoDS_Face;
}

function measureSingleEdgePairContinuity(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  faceA: TopoDS_Face,
  faceB: TopoDS_Face,
  samplesPerEdge: number
): { maxG0: number; maxG1: number } {
  const n = Math.max(3, samplesPerEdge);
  const inner = new OCCTScope();
  try {
    const ad = inner.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = ad.FirstParameter();
    const u1 = ad.LastParameter();
    let edgeMaxG0 = 0;
    let edgeMaxG1 = 0;

    for (let k = 0; k < n; k++) {
      const frac = n === 1 ? 0.5 : k / (n - 1);
      const u = u0 + (u1 - u0) * frac;
      const gp = inner.track(ad.Value(u));
      const pt: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };

      const pEval = evaluateFaceUnitNormalAtPoint(oc, faceA, pt);
      const sEval = evaluateFaceUnitNormalAtPoint(oc, faceB, pt);
      const g0 = Math.max(pEval.residualMm, sEval.residualMm);
      if (g0 > edgeMaxG0) edgeMaxG0 = g0;

      // 端點處略微避開奇異角點法向震盪，於 [0.02, 0.98] 內測 G1（對齊縫合後驗證之近端點密度）
      if (frac >= 0.02 && frac <= 0.98) {
        const absDot = Math.max(-1, Math.min(1, Math.abs(dotVec(pEval.normal, sEval.normal))));
        const angDeg = (Math.acos(absDot) * 180) / Math.PI;
        if (angDeg > edgeMaxG1) edgeMaxG1 = angDeg;
      }
    }

    return { maxG0: edgeMaxG0, maxG1: edgeMaxG1 };
  } finally {
    inner.dispose();
  }
}

export function measurePatchBoundaryContinuity(
  oc: OpenCascadeInstance,
  patchFace: TopoDS_Face,
  boundaryConstraints: ReadonlyArray<PatchBoundaryConstraintItem>,
  samplesPerEdge: number,
  scope: OCCTScope,
  tolerances?: { maxG0TolMm?: number; maxG1TolDeg?: number }
): PatchBoundaryContinuityReport {
  void scope;
  const g0Tol = tolerances?.maxG0TolMm ?? 0.01;
  const g1Tol = tolerances?.maxG1TolDeg ?? 0.5;
  const perEdgeMaxG0Mm: number[] = [];
  const perEdgeMaxG1Deg: number[] = [];
  let maxG0GapMm = 0;
  let maxG1AngleDeg = 0;

  for (const item of boundaryConstraints) {
    const res = measureSingleEdgePairContinuity(
      oc,
      item.edge,
      patchFace,
      item.supportFace,
      samplesPerEdge
    );
    perEdgeMaxG0Mm.push(res.maxG0);
    perEdgeMaxG1Deg.push(res.maxG1);
    maxG0GapMm = Math.max(maxG0GapMm, res.maxG0);
    maxG1AngleDeg = Math.max(maxG1AngleDeg, res.maxG1);
  }

  return {
    maxG0GapMm,
    maxG1AngleDeg,
    perEdgeMaxG0Mm,
    perEdgeMaxG1Deg,
    passedG0: maxG0GapMm <= g0Tol,
    passedG1: maxG1AngleDeg <= g1Tol,
  };
}

export function measureMultiPatchBoundaryContinuity(
  oc: OpenCascadeInstance,
  patchEntries: ReadonlyArray<MultiPatchContinuityEntry>,
  internalSeams: ReadonlyArray<PatchInternalSeamItem>,
  samplesPerEdge: number,
  scope: OCCTScope,
  tolerances?: { maxG0TolMm?: number; maxG1TolDeg?: number }
): PatchBoundaryContinuityReport {
  void scope;
  const g0Tol = tolerances?.maxG0TolMm ?? 0.01;
  const g1Tol = tolerances?.maxG1TolDeg ?? 0.5;
  const perEdgeMaxG0Mm: number[] = [];
  const perEdgeMaxG1Deg: number[] = [];
  let maxG0GapMm = 0;
  let maxG1AngleDeg = 0;

  for (const entry of patchEntries) {
    for (const item of entry.constraints) {
      const res = measureSingleEdgePairContinuity(
        oc,
        item.edge,
        entry.patchFace,
        item.supportFace,
        samplesPerEdge
      );
      perEdgeMaxG0Mm.push(res.maxG0);
      perEdgeMaxG1Deg.push(res.maxG1);
      maxG0GapMm = Math.max(maxG0GapMm, res.maxG0);
      maxG1AngleDeg = Math.max(maxG1AngleDeg, res.maxG1);
    }
  }

  for (const seam of internalSeams) {
    const res = measureSingleEdgePairContinuity(
      oc,
      seam.edge,
      seam.faceA,
      seam.faceB,
      samplesPerEdge
    );
    perEdgeMaxG0Mm.push(res.maxG0);
    perEdgeMaxG1Deg.push(res.maxG1);
    maxG0GapMm = Math.max(maxG0GapMm, res.maxG0);
    maxG1AngleDeg = Math.max(maxG1AngleDeg, res.maxG1);
  }

  return {
    maxG0GapMm,
    maxG1AngleDeg,
    perEdgeMaxG0Mm,
    perEdgeMaxG1Deg,
    passedG0: maxG0GapMm <= g0Tol,
    passedG1: maxG1AngleDeg <= g1Tol,
  };
}

// ============================================================================
// 階段 1/3/5/6/7 內部核心實作
// ============================================================================
