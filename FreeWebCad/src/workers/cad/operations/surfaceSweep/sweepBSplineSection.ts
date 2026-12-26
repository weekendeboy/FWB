/**
 * 掃出曲面各向異性截面取樣、B-Spline 擬合與曲率品質檢查
 * File: FreeWebCad/src/workers/cad/operations/surfaceSweep/sweepBSplineSection.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Wire,
  TopoDS_Face,
} from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import {
  addVec,
  crossVec,
  dotVec,
  normalizeVec,
  scaleVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { chooseOrthogonalVector } from '../../../../utils/datumPlanes';
import { OCCTScope } from '../../OCCTScope';
import { createProgressRange } from '../../occtCompat';
import {
  type SweepCheckStatus,
  type SweepSelfIntersectionCheckStatus,
  type SurfaceSweepQualityReport,
  type SweepFrame,
  type SweepCurvatureCheckOptions,
  type SweepCurvatureCheckResultExtended,
  type SweepCurvatureFailureReason,
  type SweepOffendingZone,
  SweepCurvatureSafetyError,
  vecDist,
  resolveSurfaceSweepRuntimeApis,
  transformProfilePointsToStation,
} from './sweepFrameAndGuideMath';
import type { OpenCascadeInstance } from '../../../../types/occ';

export {
  type SweepCurvatureCheckOptions,
  type SweepCurvatureCheckResultExtended,
  type SweepCurvatureFailureReason,
  type SweepOffendingZone,
  SweepCurvatureSafetyError,
};

export function computeAnisotropicSectionPoints(
  baseProfilePoints: readonly Vector3D[],
  baseGuide1: Vector3D,
  baseGuide2: Vector3D,
  baseNormalHint: Vector3D,
  targetGuide1: Vector3D,
  targetGuide2: Vector3D,
  targetNormalHint: Vector3D
): Vector3D[] {
  const diff0 = subVec(baseGuide2, baseGuide1);
  const L0 = Math.max(1e-9, Math.hypot(diff0.x, diff0.y, diff0.z));
  const u0 = scaleVec(diff0, 1 / L0);

  const n0Proj = subVec(baseNormalHint, scaleVec(u0, dotVec(baseNormalHint, u0)));
  const n0Mag = Math.hypot(n0Proj.x, n0Proj.y, n0Proj.z);
  const n0 = n0Mag > 1e-6 ? scaleVec(n0Proj, 1 / n0Mag) : normalizeVec(chooseOrthogonalVector(u0));
  const w0 = normalizeVec(crossVec(u0, n0));

  const diff1 = subVec(targetGuide2, targetGuide1);
  const L1 = Math.max(1e-9, Math.hypot(diff1.x, diff1.y, diff1.z));
  const u1 = scaleVec(diff1, 1 / L1);

  const n1Proj = subVec(targetNormalHint, scaleVec(u1, dotVec(targetNormalHint, u1)));
  const n1Mag = Math.hypot(n1Proj.x, n1Proj.y, n1Proj.z);
  const n1 = n1Mag > 1e-6 ? scaleVec(n1Proj, 1 / n1Mag) : normalizeVec(chooseOrthogonalVector(u1));
  const w1 = normalizeVec(crossVec(u1, n1));

  return baseProfilePoints.map((q) => {
    const rel = subVec(q, baseGuide1);
    const alpha = dotVec(rel, u0) / L0;
    const h = dotVec(rel, n0);
    const depth = dotVec(rel, w0);

    return addVec(
      targetGuide1,
      addVec(scaleVec(u1, alpha * L1), addVec(scaleVec(n1, h), scaleVec(w1, depth)))
    );
  });
}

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

function solveClampedCubicBSpline3D(points: readonly Vector3D[]): {
  poles: Vector3D[];
  knots: number[];
  mults: number[];
  degree: 3;
} {
  const nPts = points.length;
  const m = nPts - 1;
  const t = new Array<number>(m + 1);
  t[0] = 0;
  for (let i = 0; i < m; i++) {
    t[i + 1] = t[i] + Math.max(1e-9, vecDist(points[i + 1], points[i]));
  }

  const estTan = (isStart: boolean): Vector3D => {
    if (m === 1) return normalizeVec(subVec(points[1], points[0]));
    if (isStart) {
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
      knots: [t[0], t[1]],
      mults: [4, 4],
      degree: 3,
    };
  }

  const mults = new Array<number>(m + 1).fill(1);
  mults[0] = 4;
  mults[m] = 4;
  const knotsU: number[] = [t[0], t[0], t[0], t[0]];
  for (let i = 1; i < m; i++) knotsU.push(t[i]);
  knotsU.push(t[m], t[m], t[m], t[m]);

  const p0 = points[0];
  const pLast = points[m];
  const p1 = addVec(p0, scaleVec(t0Vec, (t[1] - t[0]) / 3));
  const pPenult = addVec(pLast, scaleVec(tmVec, -(t[m] - t[m - 1]) / 3));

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

  for (let r = 1; r < interiorCount; r++) {
    const f = Math.abs(diag[r - 1]) > 1e-14 ? sub[r] / diag[r - 1] : 0;
    diag[r] -= f * sup[r - 1];
    rx[r] -= f * rx[r - 1];
    ry[r] -= f * ry[r - 1];
    rz[r] -= f * rz[r - 1];
  }

  const interior: Vector3D[] = new Array(interiorCount);
  const lastR = interiorCount - 1;
  const lastDen = Math.abs(diag[lastR]) > 1e-14 ? diag[lastR] : 1;
  interior[lastR] = { x: rx[lastR] / lastDen, y: ry[lastR] / lastDen, z: rz[lastR] / lastDen };
  for (let r = lastR - 1; r >= 0; r--) {
    const den = Math.abs(diag[r]) > 1e-14 ? diag[r] : 1;
    interior[r] = {
      x: (rx[r] - sup[r] * interior[r + 1].x) / den,
      y: (ry[r] - sup[r] * interior[r + 1].y) / den,
      z: (rz[r] - sup[r] * interior[r + 1].z) / den,
    };
  }

  return { poles: [p0, p1, ...interior, pPenult, pLast], knots: t, mults, degree: 3 };
}

/**
 * 8. 由 3D 空間點列建立 3 次（或低點數降階）C2 Clamped B-Spline Wire
 */
export function buildBSplineWireFromPoints(
  oc: OpenCascadeInstance,
  points: readonly Vector3D[],
  isClosed: boolean,
  scope: OCCTScope
): TopoDS_Wire {
  if (points.length < 2) {
    throw new Error('buildBSplineWireFromPoints: 至少需要 2 個空間點。');
  }

  const cleaned: Vector3D[] = [points[0]];
  for (let i = 1; i + 1 < points.length; i++) {
    if (vecDist(points[i], cleaned[cleaned.length - 1]) >= 1e-5) {
      cleaned.push(points[i]);
    }
  }
  const endPt = points[points.length - 1];
  if (isClosed) {
    if (vecDist(endPt, cleaned[0]) >= 1e-5) {
      cleaned.push(endPt);
      cleaned.push(cleaned[0]);
    } else {
      cleaned.push(cleaned[0]);
    }
  } else {
    if (vecDist(endPt, cleaned[cleaned.length - 1]) >= 1e-5) {
      cleaned.push(endPt);
    } else if (cleaned.length > 1) {
      cleaned[cleaned.length - 1] = endPt;
    }
  }

  if (cleaned.length < 2) {
    throw new Error('buildBSplineWireFromPoints: 濾除退化重合點後點數不足。');
  }

  if (cleaned.length === 2) {
    const p1 = scope.track(new oc.gp_Pnt_3(cleaned[0].x, cleaned[0].y, cleaned[0].z));
    const p2 = scope.track(new oc.gp_Pnt_3(cleaned[1].x, cleaned[1].y, cleaned[1].z));
    const mkE = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    const e = scope.track(mkE.Edge());
    const mkW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkW.Add_1(e);
    return scope.track(mkW.Wire());
  }

  const spline = solveClampedCubicBSpline3D(cleaned);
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

  const bspline = scope.trackTransient(
    new oc.Geom_BSplineCurve_1(ocPoles, ocKnots, ocMults, spline.degree, false)
  );
  const hCurve = scope.track(new oc.Handle_Geom_Curve_2(bspline));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
  if (!mkEdge.IsDone()) {
    throw new Error('buildBSplineWireFromPoints: BRepBuilderAPI_MakeEdge_24 建邊失敗。');
  }
  const edge = scope.track(mkEdge.Edge());
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  mkWire.Add_1(edge);
  if (!mkWire.IsDone()) {
    throw new Error('buildBSplineWireFromPoints: BRepBuilderAPI_MakeWire 組裝失敗。');
  }
  return scope.track(mkWire.Wire());
}

function formatCurvatureFailureMessage(zone: SweepOffendingZone): string {
  const posStr = `(${zone.position.x.toFixed(3)}, ${zone.position.y.toFixed(3)}, ${zone.position.z.toFixed(3)})`;
  if (zone.reason === 'CORNER_REVERSAL') {
    const deg = zone.cornerAngleRad !== undefined ? (zone.cornerAngleRad * 180) / Math.PI : 180;
    return (
      `掃掠脊線尖角反摺將導致幾何自交 [FAILED]：` +
      `首個超限區 station=${zone.stationIndex}，t=${zone.pathParameter.toFixed(4)}，` +
      `座標 ${posStr}，轉角 ${deg.toFixed(1)}°，` +
      `最小曲率半徑 ${zone.radiusOfCurvature.toFixed(3)} mm，` +
      `截面內凹偏移 d_in=${zone.inwardOffset.toFixed(3)} mm，` +
      `Jacobian J=${zone.jacobian.toFixed(3)} ≤ 0.05。`
    );
  }
  if (zone.reason === 'CORNER_MITER_FOLD') {
    const deg = zone.cornerAngleRad !== undefined ? (zone.cornerAngleRad * 180) / Math.PI : 0;
    const minLenStr =
      zone.adjacentMinLength !== undefined ? `，相鄰最短段長 ${zone.adjacentMinLength.toFixed(3)} mm` : '';
    return (
      `掃掠尖角斜接轉折過急將導致幾何反摺／自交 [FAILED]：` +
      `首個超限區 station=${zone.stationIndex}，t=${zone.pathParameter.toFixed(4)}，` +
      `座標 ${posStr}，轉角 ${deg.toFixed(1)}°${minLenStr}，` +
      `等價最小曲率半徑 ${zone.radiusOfCurvature.toFixed(3)} mm，` +
      `截面內凹偏移 d_in=${zone.inwardOffset.toFixed(3)} mm，` +
      `Jacobian J=${zone.jacobian.toFixed(3)} ≤ 0.05。`
    );
  }
  return (
    `掃出曲面／實體內凹曲率過急將導致幾何自交 [FAILED]：` +
    `首個超限區 station=${zone.stationIndex}，t=${zone.pathParameter.toFixed(4)}，` +
    `座標 ${posStr}，最小曲率半徑 ${zone.radiusOfCurvature.toFixed(3)} mm，` +
    `截面內凹偏移 d_in=${zone.inwardOffset.toFixed(3)} mm，` +
    `Jacobian J=${zone.jacobian.toFixed(3)} ≤ 0.05，` +
    `請減小截面內側寬度、縮減沿程放大倍率或加大脊線轉彎半徑。`
  );
}

/**
 * 9. 實體與開放曲面共用之逐站點曲率與尖角轉接預檢
 *    依各站點實際姿態 (frame)、扭轉 (twist)、縮放 (scale) 及導引曲線變形後的截面點
 *    計算內凹偏移 d_in 與當地曲率 κ；J = 1 - κ · d_in <= 0.05 時立即回報結構化 FAILED 診斷
 */
export function checkSweepCurvatureSafety(
  frames: readonly SweepFrame[],
  profilePointsInBaseFrame: readonly Vector3D[],
  baseFrame: SweepFrame,
  options?: SweepCurvatureCheckOptions
): SweepCurvatureCheckResultExtended {
  const hasStationPoints = Boolean(
    options?.stationProfilePoints && options.stationProfilePoints.length > 0
  );
  if (frames.length < 2 || (profilePointsInBaseFrame.length === 0 && !hasStationPoints)) {
    return {
      safe: true,
      status: 'PASSED',
      minRadiusOfCurvature: Infinity,
      maxInwardProfileOffset: 0,
      minJacobianRatio: 1,
      offendingStationIndex: -1,
      stationSamplesChecked: 0,
    };
  }

  const threshold = options?.jacobianThreshold ?? 0.05;
  const corners = options?.corners ?? [];
  const totalArcLen = Math.max(1e-9, frames[frames.length - 1].arcLength - frames[0].arcLength);
  const avgStepArc = totalArcLen / Math.max(1, frames.length - 1);
  const isClosedLoop = vecDist(frames[0].origin, frames[frames.length - 1].origin) <= 1e-4;

  // 判斷站點是否落於已知 G0/G1 尖角的差分模板視窗內（避免離散切線跳變產生假曲率尖峰，改由尖角專屬檢查判定）
  const isNearSharpCorner = (arcLen: number): boolean => {
    if (corners.length === 0) return false;
    const windowHalf = avgStepArc * 1.5 + 1e-5;
    for (const c of corners) {
      if (Math.abs(arcLen - c.arcLength) <= windowHalf) return true;
      if (isClosedLoop && Math.abs(Math.abs(arcLen - c.arcLength) - totalArcLen) <= windowHalf) {
        return true;
      }
    }
    return false;
  };

  const computeDiscreteCurvDir = (idx: number): Vector3D | null => {
    let dt: Vector3D | null = null;
    if (idx > 0 && idx + 1 < frames.length) {
      dt = subVec(frames[idx + 1].tangent, frames[idx - 1].tangent);
    } else if (isClosedLoop && frames.length >= 3) {
      if (idx === 0) {
        dt = subVec(frames[1].tangent, frames[frames.length - 2].tangent);
      } else {
        dt = subVec(frames[1].tangent, frames[idx - 1].tangent);
      }
    } else if (idx === 0) {
      dt = subVec(frames[1].tangent, frames[0].tangent);
    } else if (idx === frames.length - 1) {
      dt = subVec(frames[idx].tangent, frames[idx - 1].tangent);
    }
    if (!dt) return null;
    const mag = Math.hypot(dt.x, dt.y, dt.z);
    return mag > 1e-8 ? scaleVec(dt, 1 / mag) : null;
  };

  const resolveStationPoints = (
    idx: number,
    curvDir: Vector3D | null
  ): readonly Vector3D[] => {
    const provided = options?.stationProfilePoints?.[idx];
    if (provided && provided.length > 0) {
      return provided;
    }
    const f = frames[idx];
    const scaleFactor =
      options?.stationScales?.[idx] ?? options?.scaleFactorAt?.(f.s, idx, f) ?? 1.0;
    const twistAngleRad =
      options?.stationTwistAnglesRad?.[idx] ?? options?.twistAngleRadAt?.(f.s, idx, f) ?? 0.0;
    return transformProfilePointsToStation(profilePointsInBaseFrame, baseFrame, f, {
      scaleFactor,
      twistAngleRad,
      orientationMode: options?.orientationMode,
      binormalVector: options?.binormalVector,
      frenetPrincipalNormal: curvDir,
    });
  };

  let maxKappa = 0;
  let minJacobianRatio = 1;
  let maxInwardAtMin = 0;
  const offendingZones: SweepOffendingZone[] = [];

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (f.curvature <= 1e-8) continue;
    if (isNearSharpCorner(f.arcLength)) continue;

    if (f.curvature > maxKappa) maxKappa = f.curvature;

    const curvDir = computeDiscreteCurvDir(i);
    if (!curvDir) continue;

    // 投影至垂直於當地切向 f.tangent 的法平面並單位化，去除單側差分切向殘餘分量
    const inPlane = subVec(curvDir, scaleVec(f.tangent, dotVec(curvDir, f.tangent)));
    const projMag = Math.hypot(inPlane.x, inPlane.y, inPlane.z);
    if (projMag <= 1e-8) continue;
    const inwardUnit = scaleVec(inPlane, 1 / projMag);

    const stationPts = resolveStationPoints(i, inwardUnit);
    let maxDIn = 0;
    for (const pt of stationPts) {
      const rel = subVec(pt, f.origin);
      const dIn = dotVec(rel, inwardUnit);
      if (dIn > maxDIn) maxDIn = dIn;
    }

    const jacobian = 1 - f.curvature * maxDIn;
    if (jacobian < minJacobianRatio) {
      minJacobianRatio = jacobian;
      maxInwardAtMin = maxDIn;
    }

    if (jacobian <= threshold) {
      offendingZones.push({
        status: 'FAILED',
        reason: 'CURVATURE_FOLD',
        stationIndex: i,
        pathParameter: f.s,
        arcLength: f.arcLength,
        position: { ...f.origin },
        curvature: f.curvature,
        radiusOfCurvature: 1 / f.curvature,
        inwardOffset: maxDIn,
        jacobian,
      });
      // 記錄首個光滑曲率超限站點即可，仍保留後面尖角檢查以確保選出路徑最靠前之超限區
      break;
    }
  }

  // 尖角與 G0/G1 不連續轉折處專屬檢查：轉角反摺、顯式圓角半徑與斜接退化風險
  const hairpinThreshRad = (175 * Math.PI) / 180;
  for (const corner of corners) {
    if (corner.turnAngleRad <= (2 * Math.PI) / 180) continue;

    const sIdx = Math.max(0, Math.min(frames.length - 1, corner.stationIndex));
    const fCorner = frames[sIdx];
    const stationPts = resolveStationPoints(sIdx, null);

    // 內彎方向由 (t_in - t_out) 投影至截面法平面求得；若趨近 180° 折返則取截面最大半徑
    const rawInward = subVec(corner.inTangent, corner.outTangent);
    const inPlane = subVec(rawInward, scaleVec(fCorner.tangent, dotVec(rawInward, fCorner.tangent)));
    const projMag = Math.hypot(inPlane.x, inPlane.y, inPlane.z);

    let maxDIn = 0;
    if (projMag > 1e-6) {
      const inwardUnit = scaleVec(inPlane, 1 / projMag);
      for (const pt of stationPts) {
        const dIn = dotVec(subVec(pt, fCorner.origin), inwardUnit);
        if (dIn > maxDIn) maxDIn = dIn;
      }
    } else {
      for (const pt of stationPts) {
        const dist = vecDist(pt, fCorner.origin);
        if (dist > maxDIn) maxDIn = dist;
      }
    }

    if (maxDIn <= 1e-6) continue;

    const safeMinLen = Math.max(1e-6, corner.adjacentMinLength);

    // (1) 近 180° 折返 / 尖銳回頭彎必然發生斜接暴衝與自相交
    if (corner.turnAngleRad >= hairpinThreshRad) {
      const clampedTan = Math.tan(Math.min(Math.PI * 0.499, 0.5 * corner.turnAngleRad));
      const effR = safeMinLen / Math.max(1e-9, clampedTan);
      const cornerJ = 1 - maxDIn / Math.max(1e-9, effR);
      offendingZones.push({
        status: 'FAILED',
        reason: 'CORNER_REVERSAL',
        stationIndex: sIdx,
        pathParameter: corner.pathParameter,
        arcLength: corner.arcLength,
        position: { ...corner.position },
        curvature: 1 / Math.max(1e-9, effR),
        radiusOfCurvature: effR,
        inwardOffset: maxDIn,
        jacobian: cornerJ,
        cornerAngleRad: corner.turnAngleRad,
        cornerIndex: corner.cornerIndex,
        adjacentMinLength: corner.adjacentMinLength,
      });
      continue;
    }

    // (2) ROUND_CORNER 明確指定圓角半徑時，檢驗圓弧內彎是否滿足 J > threshold
    const explicitFilletR = corner.cornerFilletRadius ?? options?.cornerFilletRadius;
    if (
      options?.transitionMode === 'ROUND_CORNER' &&
      explicitFilletR !== undefined &&
      Number.isFinite(explicitFilletR) &&
      explicitFilletR > 1e-6
    ) {
      const filletKappa = 1 / explicitFilletR;
      const filletJ = 1 - filletKappa * maxDIn;
      if (filletKappa > maxKappa) maxKappa = filletKappa;
      if (filletJ < minJacobianRatio) {
        minJacobianRatio = filletJ;
        maxInwardAtMin = maxDIn;
      }
      if (filletJ <= threshold) {
        offendingZones.push({
          status: 'FAILED',
          reason: 'CURVATURE_FOLD',
          stationIndex: sIdx,
          pathParameter: corner.pathParameter,
          arcLength: corner.arcLength,
          position: { ...corner.position },
          curvature: filletKappa,
          radiusOfCurvature: explicitFilletR,
          inwardOffset: maxDIn,
          jacobian: filletJ,
          cornerAngleRad: corner.turnAngleRad,
          cornerIndex: corner.cornerIndex,
          adjacentMinLength: corner.adjacentMinLength,
        });
      }
      continue;
    }

    // (3) RIGHT_CORNER / TRANSFORMED 尖角斜接退化與反摺預檢：d_in · tan(α/2) 不可吞沒相鄰邊段
    const tanHalf = Math.tan(0.5 * corner.turnAngleRad);
    const miterSetback = maxDIn * tanHalf;
    const effR = safeMinLen / Math.max(1e-9, tanHalf);
    const miterKappa = 1 / Math.max(1e-9, effR);
    const miterJ = 1 - miterSetback / safeMinLen;
    if (miterKappa > maxKappa) maxKappa = miterKappa;
    if (miterJ < minJacobianRatio) {
      minJacobianRatio = miterJ;
      maxInwardAtMin = maxDIn;
    }
    if (miterJ <= threshold) {
      offendingZones.push({
        status: 'FAILED',
        reason: 'CORNER_MITER_FOLD',
        stationIndex: sIdx,
        pathParameter: corner.pathParameter,
        arcLength: corner.arcLength,
        position: { ...corner.position },
        curvature: miterKappa,
        radiusOfCurvature: effR,
        inwardOffset: maxDIn,
        jacobian: miterJ,
        cornerAngleRad: corner.turnAngleRad,
        cornerIndex: corner.cornerIndex,
        adjacentMinLength: corner.adjacentMinLength,
      });
    }
  }

  if (offendingZones.length > 0) {
    offendingZones.sort((a, b) => {
      if (a.stationIndex !== b.stationIndex) return a.stationIndex - b.stationIndex;
      return a.jacobian - b.jacobian;
    });
    const first = offendingZones[0];
    const result: SweepCurvatureCheckResultExtended = {
      safe: false,
      status: 'FAILED',
      reason: first.reason,
      minRadiusOfCurvature: first.radiusOfCurvature,
      maxInwardProfileOffset: first.inwardOffset,
      minJacobianRatio: first.jacobian,
      offendingStationIndex: first.stationIndex,
      pathParameter: first.pathParameter,
      arcLength: first.arcLength,
      position: first.position,
      ...(first.cornerAngleRad !== undefined
        ? {
            cornerAngleRad: first.cornerAngleRad,
            effectiveCornerRadius: first.radiusOfCurvature,
          }
        : {}),
      stationSamplesChecked: frames.length,
      firstOffendingZone: first,
    };
    result.message = formatCurvatureFailureMessage(first);
    return result;
  }

  const minR = maxKappa > 1e-8 ? 1 / maxKappa : Infinity;
  return {
    safe: true,
    status: 'PASSED',
    minRadiusOfCurvature: minR,
    maxInwardProfileOffset: maxInwardAtMin,
    minJacobianRatio,
    offendingStationIndex: -1,
    stationSamplesChecked: frames.length,
  };
}

/**
 * 10. 掃出後開殼品質與非鄰接面自交檢查
 */
export function inspectSurfaceSweepQuality(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  checkSelfIntersection: boolean,
  scope: OCCTScope
): SurfaceSweepQualityReport {
  const apis = resolveSurfaceSweepRuntimeApis(oc);
  const warnings: string[] = [];

  let solidCount = 0;
  const sExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (sExp.More()) {
    solidCount++;
    sExp.Next();
  }

  const faces: TopoDS_Face[] = [];
  const fExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (fExp.More()) {
    const cur = scope.track(fExp.Current());
    const f = scope.track(oc.TopoDS.Face_1(cur));
    if (!faces.some((existing) => existing.IsSame?.(f))) {
      faces.push(f);
    }
    fExp.Next();
  }

  const aProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, aProps, false, false);
  const totalArea = Math.abs(aProps.Mass());

  let isValid = true;
  let checkError: string | undefined;
  let brepCheckIncomplete = false;
  if (typeof oc.BRepCheck_Analyzer === 'function') {
    try {
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
      isValid = analyzer.IsValid_2();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      isValid = false;
      brepCheckIncomplete = true;
      checkError = `BRepCheck_Analyzer 檢查拋出例外: ${msg}`;
      warnings.push(checkError);
    }
  }

  let freeEdgeCount = 0;
  if (apis.hasSewing && typeof oc.BRepBuilderAPI_Sewing === 'function') {
    const sew = scope.track(new oc.BRepBuilderAPI_Sewing(1e-4, false, true, true, false));
    sew.Add(shape);
    const pi = createProgressRange(oc, scope);
    sew.Perform(pi);
    freeEdgeCount = sew.NbFreeEdges();
  }

  let selfIntersectionDetected = false;
  let selfIntersectionCheckStatus: SweepSelfIntersectionCheckStatus = checkSelfIntersection
    ? 'PASSED'
    : 'SKIPPED';
  let selfIntersectionError: string | undefined;

  if (checkSelfIntersection && faces.length > 2) {
    if (!apis.hasSection3 || !oc.BRepAlgoAPI_Section_3) {
      selfIntersectionCheckStatus = 'INCOMPLETE';
      selfIntersectionError =
        '缺少 BRepAlgoAPI_Section_3 WASM 綁定，無法執行非相鄰曲面自交檢查。';
      checkError = checkError ?? selfIntersectionError;
      warnings.push(selfIntersectionError);
    } else {
      // 為每個 Face 記錄其頂點清單以判定是否拓撲相鄰（非鄰接才檢驗截面交線）
      const faceVertices: Vector3D[][] = faces.map((f) => {
        const pts: Vector3D[] = [];
        const vExp = scope.track(
          new oc.TopExp_Explorer_2(
            f,
            oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (vExp.More()) {
          const cv = scope.track(vExp.Current());
          const vtx = scope.track(oc.TopoDS.Vertex_1(cv));
          const gp = scope.track(oc.BRep_Tool.Pnt(vtx));
          pts.push({ x: gp.X(), y: gp.Y(), z: gp.Z() });
          vExp.Next();
        }
        return pts;
      });

      const areAdjacent = (i: number, j: number): boolean => {
        for (const a of faceVertices[i]) {
          for (const b of faceVertices[j]) {
            if (vecDist(a, b) <= 1e-3) return true;
          }
        }
        return false;
      };

      for (let i = 0; i < faces.length && !selfIntersectionDetected; i++) {
        for (let j = i + 2; j < faces.length; j++) {
          if (areAdjacent(i, j)) continue;
          const inner = new OCCTScope();
          try {
            const sec = inner.track(new oc.BRepAlgoAPI_Section_3(faces[i], faces[j], false));
            sec.Build();
            if (!sec.IsDone()) {
              const msg = `非相鄰曲面 (Face ${i}, Face ${j}) 自交檢查未完成 (BRepAlgoAPI_Section_3 IsDone=false)。`;
              selfIntersectionError = selfIntersectionError ?? msg;
              warnings.push(msg);
              continue;
            }
            const sShape = inner.track(sec.Shape());
            const eExp = inner.track(
              new oc.TopExp_Explorer_2(
                sShape,
                oc.TopAbs_ShapeEnum.TopAbs_EDGE,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            if (eExp.More()) {
              selfIntersectionDetected = true;
              warnings.push(`偵測到非相鄰曲面 (Face ${i}, Face ${j}) 存在自相交交線。`);
              break;
            }
          } catch (err: unknown) {
            const detail = err instanceof Error ? err.message : String(err);
            const msg = `非相鄰曲面 (Face ${i}, Face ${j}) 自交檢查拋出例外: ${detail}`;
            selfIntersectionError = selfIntersectionError ?? msg;
            warnings.push(msg);
          } finally {
            inner.dispose();
          }
        }
      }

      if (selfIntersectionDetected) {
        selfIntersectionCheckStatus = 'FAILED';
      } else if (selfIntersectionError) {
        selfIntersectionCheckStatus = 'INCOMPLETE';
        checkError = checkError ?? selfIntersectionError;
      } else {
        selfIntersectionCheckStatus = 'PASSED';
      }
    }
  }

  const failureReasons: string[] = [];
  if (solidCount > 0) {
    failureReasons.push(`開殼曲面異常產出實體 (solidCount=${solidCount})`);
  }
  if (faces.length === 0) {
    failureReasons.push('掃出曲面未產生任何有效拓撲面 (faceCount=0)');
  }
  if (!isValid && !brepCheckIncomplete) {
    failureReasons.push('掃出曲面未通過 BRepCheck_Analyzer 拓撲有效性檢查');
  }
  if (selfIntersectionDetected) {
    failureReasons.push('偵測到掃出曲面非相鄰面自相交');
  }

  let checkStatus: SweepCheckStatus;
  let failureReason: string | undefined;
  if (failureReasons.length > 0) {
    checkStatus = 'FAILED';
    failureReason = failureReasons.join('；');
  } else if (brepCheckIncomplete || selfIntersectionCheckStatus === 'INCOMPLETE') {
    checkStatus = 'INCOMPLETE';
    failureReason = checkError ?? selfIntersectionError ?? '掃出曲面品質檢查未完成。';
  } else {
    checkStatus = 'PASSED';
  }

  return {
    isValid,
    solidCount,
    faceCount: faces.length,
    freeEdgeCount,
    totalArea,
    selfIntersectionDetected,
    warnings,
    checkStatus,
    selfIntersectionCheckStatus,
    ...(checkError !== undefined ? { checkError } : {}),
    ...(failureReason !== undefined ? { failureReason } : {}),
  };
}

/**
 * 11. G0 尖角策略 A（ROUND_CORNER）：於折角處插入 C1 相切圓弧，平滑為 G1 Wire
 */