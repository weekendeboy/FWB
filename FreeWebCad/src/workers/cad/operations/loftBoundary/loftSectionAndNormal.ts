/**
 * 放樣截面環對齊、導引穿刺檢查與曲面法向插值
 * File: FreeWebCad/src/workers/cad/operations/loftBoundary/loftSectionAndNormal.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Edge,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import {
  type GuidePiercingReport,
  type AlignedSectionLoop,
  getNumericEnum,
  addVec,
  subVec,
  scaleVec,
  dotVec,
  crossVec,
  vecLen,
  vecDist,
  normalizeVec,
  isShapeReversed,
  measureShapePairDistance,
  computeChebyshevParameters,
} from './cubicSplineHermiteMath';
import type { Vector3D } from '../../../../types/math';
import { fitCubicMomentSpline3D, evalCubicMomentSpline3D, computePeriodicResidualDeformation } from './cubicSplineHermiteMath';

export function orderWireEdgesForSampling(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  scope: OCCTScope
): Array<{ edge: TopoDS_Edge; start: Vector3D; end: Vector3D; length: number; reversed: boolean }> {
  const raw: Array<{
    edge: TopoDS_Edge;
    start: Vector3D;
    end: Vector3D;
    length: number;
    reversed: boolean;
  }> = [];

  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      wire,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const e = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    const gp = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(e, gp, false, false);
    const len = Math.abs(gp.Mass());
    if (len >= 1e-7) {
      const ad = scope.track(new oc.BRepAdaptor_Curve_2(e));
      const u0 = ad.FirstParameter();
      const u1 = ad.LastParameter();
      const p0g = scope.track(ad.Value(u0));
      const p1g = scope.track(ad.Value(u1));
      const p0: Vector3D = { x: p0g.X(), y: p0g.Y(), z: p0g.Z() };
      const p1: Vector3D = { x: p1g.X(), y: p1g.Y(), z: p1g.Z() };
      const rev = isShapeReversed(oc, e);
      raw.push({
        edge: e,
        start: rev ? p1 : p0,
        end: rev ? p0 : p1,
        length: len,
        reversed: rev,
      });
    }
    exp.Next();
  }
  if (raw.length <= 1) return raw;

  // 若依頂點重合需要重排則串接為單一連續順序
  const ordered = [raw[0]];
  const used = new Array<boolean>(raw.length).fill(false);
  used[0] = true;
  let tail = ordered[0].end;
  for (let step = 1; step < raw.length; step++) {
    let bestIdx = -1;
    let bestDist = Infinity;
    let flip = false;
    for (let j = 0; j < raw.length; j++) {
      if (used[j]) continue;
      const dS = vecDist(tail, raw[j].start);
      const dE = vecDist(tail, raw[j].end);
      if (dS < bestDist) {
        bestDist = dS;
        bestIdx = j;
        flip = false;
      }
      if (dE < bestDist) {
        bestDist = dE;
        bestIdx = j;
        flip = true;
      }
    }
    if (bestIdx === -1) break;
    used[bestIdx] = true;
    const item = raw[bestIdx];
    const nextItem = flip
      ? {
          edge: item.edge,
          start: item.end,
          end: item.start,
          length: item.length,
          reversed: !item.reversed,
        }
      : item;
    ordered.push(nextItem);
    tail = nextItem.end;
  }
  return ordered;
}

export function sampleWireUniformByArcLength(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  sampleCount: number,
  excludeClosingEnd: boolean,
  scope: OCCTScope
): { points: Vector3D[]; params: number[]; totalLength: number } {
  void scope;
  const inner = new OCCTScope();
  try {
    const chain = orderWireEdgesForSampling(oc, wire, inner);
    if (chain.length === 0) {
      throw new Error('Wire 不包含任何有效長度的幾何邊線。');
    }

    const totalLength = chain.reduce((acc, item) => acc + item.length, 0);
    // 先沿每條邊建立密集弧長表再均勻插值
    const densePts: Vector3D[] = [];
    const denseArcs: number[] = [];
    let cumArc = 0;

    for (const seg of chain) {
      const ad = inner.track(new oc.BRepAdaptor_Curve_2(seg.edge));
      const u0 = ad.FirstParameter();
      const u1 = ad.LastParameter();
      const steps = Math.max(16, Math.ceil((sampleCount * 2) / chain.length));
      for (let i = 0; i <= steps; i++) {
        if (densePts.length > 0 && i === 0) continue;
        const frac = i / steps;
        const u = seg.reversed ? u1 - (u1 - u0) * frac : u0 + (u1 - u0) * frac;
        const gp = inner.track(ad.Value(u));
        const pt: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };
        if (densePts.length > 0) {
          cumArc += vecDist(densePts[densePts.length - 1], pt);
        }
        densePts.push(pt);
        denseArcs.push(cumArc);
      }
    }

    const trueTotalArc = Math.max(1e-9, denseArcs[denseArcs.length - 1]);
    const outCount = Math.max(2, sampleCount);
    const points: Vector3D[] = new Array(outCount);
    const params: number[] = new Array(outCount);

    let cursor = 0;
    for (let k = 0; k < outCount; k++) {
      const s = excludeClosingEnd ? k / outCount : k / (outCount - 1);
      params[k] = s;
      const targetArc = s * trueTotalArc;
      while (cursor + 1 < denseArcs.length - 1 && denseArcs[cursor + 1] < targetArc) {
        cursor++;
      }
      const a0 = denseArcs[cursor];
      const a1 = denseArcs[Math.min(cursor + 1, denseArcs.length - 1)];
      const alpha = a1 > a0 + 1e-12 ? (targetArc - a0) / (a1 - a0) : 0;
      const pA = densePts[cursor];
      const pB = densePts[Math.min(cursor + 1, densePts.length - 1)];
      points[k] = {
        x: pA.x + (pB.x - pA.x) * alpha,
        y: pA.y + (pB.y - pA.y) * alpha,
        z: pA.z + (pB.z - pA.z) * alpha,
      };
    }
    return { points, params, totalLength: Math.max(totalLength, trueTotalArc) };
  } finally {
    inner.dispose();
  }
}

export function sampleSingleEdgePoints(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  count: number,
  scope: OCCTScope
): Vector3D[] {
  void scope;
  const inner = new OCCTScope();
  try {
    const ad = inner.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = ad.FirstParameter();
    const u1 = ad.LastParameter();
    const rev = isShapeReversed(oc, edge);
    const n = Math.max(2, count);
    const pts: Vector3D[] = [];
    for (let i = 0; i < n; i++) {
      const frac = i / (n - 1);
      const u = rev ? u1 - (u1 - u0) * frac : u0 + (u1 - u0) * frac;
      const gp = inner.track(ad.Value(u));
      pts.push({ x: gp.X(), y: gp.Y(), z: gp.Z() });
    }
    return pts;
  } finally {
    inner.dispose();
  }
}

export function findEdgeMidpoint(oc: OpenCascadeInstance, edge: TopoDS_Edge, scope: OCCTScope): Vector3D {
  void scope;
  const inner = new OCCTScope();
  try {
    const ad = inner.track(new oc.BRepAdaptor_Curve_2(edge));
    const uMid = 0.5 * (ad.FirstParameter() + ad.LastParameter());
    const gp = inner.track(ad.Value(uMid));
    return { x: gp.X(), y: gp.Y(), z: gp.Z() };
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 6. 導引線與截面穿刺接觸前置檢核
// ============================================================================

export function verifyGuideCurvePiercing(
  oc: OpenCascadeInstance,
  sectionWires: readonly TopoDS_Wire[],
  guideWires: readonly TopoDS_Wire[],
  tolerance: number,
  scope: OCCTScope
): GuidePiercingReport {
  const tol = Math.max(1e-6, tolerance);
  const secCount = sectionWires.length;
  const gCount = guideWires.length;

  const secSamples = sectionWires.map((w) => sampleWireUniformByArcLength(oc, w, 128, false, scope));
  const guideSamples = guideWires.map((g) => sampleWireUniformByArcLength(oc, g, 128, false, scope));

  const anchorParams: number[][] = Array.from({ length: secCount }, () =>
    new Array<number>(gCount).fill(0)
  );
  const guideSectionT: number[][] = Array.from({ length: gCount }, () =>
    new Array<number>(secCount).fill(0)
  );

  let maxDistanceMm = 0;
  let allPierced = true;
  let failingPair: GuidePiercingReport['failingPair'];

  for (let sIdx = 0; sIdx < secCount; sIdx++) {
    for (let gIdx = 0; gIdx < gCount; gIdx++) {
      let minDist = Infinity;
      const inner = new OCCTScope();
      try {
        const dVal = measureShapePairDistance(oc, sectionWires[sIdx], guideWires[gIdx], inner);
        if (dVal !== null) minDist = dVal;
      } finally {
        inner.dispose();
      }

      // 定位最佳穿刺參數 s ∈ [0, 1) 與導引線弧長位置 t ∈ [0, 1]
      const sPts = secSamples[sIdx].points;
      const gPts = guideSamples[gIdx].points;
      let bestSi = 0;
      let bestGi = 0;
      let bestSampleD2 = Infinity;
      for (let i = 0; i < sPts.length; i++) {
        const sp = sPts[i];
        for (let j = 0; j < gPts.length; j++) {
          const gp = gPts[j];
          const dx = sp.x - gp.x;
          const dy = sp.y - gp.y;
          const dz = sp.z - gp.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < bestSampleD2) {
            bestSampleD2 = d2;
            bestSi = i;
            bestGi = j;
          }
        }
      }
      if (!Number.isFinite(minDist)) {
        minDist = Math.sqrt(bestSampleD2);
      }

      anchorParams[sIdx][gIdx] = secSamples[sIdx].params[bestSi] % 1;
      guideSectionT[gIdx][sIdx] = guideSamples[gIdx].params[bestGi];

      if (minDist > maxDistanceMm) maxDistanceMm = minDist;
      if (minDist > tol && allPierced) {
        allPierced = false;
        failingPair = { sectionIndex: sIdx, guideIndex: gIdx, distanceMm: minDist };
      }
    }
  }

  return {
    allPierced,
    maxDistanceMm,
    anchorParams,
    guideSectionT,
    failingPair,
  };
}

// ============================================================================
// 7. 截面接縫鎖定與繞向全域正規化
// ============================================================================

export function computeLoopGeometryStats(points: readonly Vector3D[]): {
  centroid: Vector3D;
  planeNormal: Vector3D;
  isPlanar: boolean;
  maxPlanarityDeviationMm: number;
} {
  const n = points.length;
  const sum = points.reduce((acc, p) => addVec(acc, p), { x: 0, y: 0, z: 0 });
  const centroid = scaleVec(sum, 1 / Math.max(1, n));

  // Newell 多邊形法向量
  let nx = 0;
  let ny = 0;
  let nz = 0;
  for (let i = 0; i < n; i++) {
    const p1 = subVec(points[i], centroid);
    const p2 = subVec(points[(i + 1) % n], centroid);
    nx += (p1.y - p2.y) * (p1.z + p2.z);
    ny += (p1.z - p2.z) * (p1.x + p2.x);
    nz += (p1.x - p2.x) * (p1.y + p2.y);
  }
  const nLen = Math.hypot(nx, ny, nz);
  const planeNormal =
    nLen > 1e-9 ? { x: nx / nLen, y: ny / nLen, z: nz / nLen } : { x: 0, y: 0, z: 1 };

  let maxDev = 0;
  for (const p of points) {
    const dev = Math.abs(dotVec(subVec(p, centroid), planeNormal));
    if (dev > maxDev) maxDev = dev;
  }

  return {
    centroid,
    planeNormal,
    isPlanar: maxDev <= 1e-2,
    maxPlanarityDeviationMm: maxDev,
  };
}

export function alignAndNormalizeSectionLoops(
  oc: OpenCascadeInstance,
  sectionWires: readonly TopoDS_Wire[],
  isClosed: boolean,
  sampleCount: number,
  anchorPointsPerSection: readonly (readonly Vector3D[])[] | undefined,
  scope: OCCTScope
): AlignedSectionLoop[] {
  const n = Math.max(4, sampleCount);
  const result: AlignedSectionLoop[] = [];

  const alignClosedCandidate = (
    rawPts: readonly Vector3D[],
    prevPts: readonly Vector3D[] | null,
    anchorsCur: readonly Vector3D[] | undefined,
    anchorsPrev: readonly Vector3D[] | undefined
  ): { aligned: Vector3D[]; energy: number; anchorMismatch: number } => {
    const anchor0 = anchorsCur?.[0];
    let bestShift = 0;
    if (anchor0) {
      let bestD = Infinity;
      for (let k = 0; k < rawPts.length; k++) {
        const d = vecDist(rawPts[k], anchor0);
        if (d < bestD) {
          bestD = d;
          bestShift = k;
        }
      }
    } else if (prevPts) {
      let bestSq = Infinity;
      for (let shift = 0; shift < rawPts.length; shift++) {
        let sq = 0;
        for (let k = 0; k < rawPts.length; k += 2) {
          const p = rawPts[(k + shift) % rawPts.length];
          const q = prevPts[k];
          const dx = p.x - q.x;
          const dy = p.y - q.y;
          const dz = p.z - q.z;
          sq += dx * dx + dy * dy + dz * dz;
        }
        if (sq < bestSq) {
          bestSq = sq;
          bestShift = shift;
        }
      }
    }

    const aligned =
      bestShift !== 0
        ? [...rawPts.slice(bestShift), ...rawPts.slice(0, bestShift)]
        : rawPts.slice();
    if (anchor0 && vecDist(aligned[0], anchor0) < 0.05) {
      aligned[0] = anchor0;
    }

    let energy = 0;
    if (prevPts) {
      for (let k = 0; k < aligned.length; k++) {
        const dx = aligned[k].x - prevPts[k].x;
        const dy = aligned[k].y - prevPts[k].y;
        const dz = aligned[k].z - prevPts[k].z;
        energy += dx * dx + dy * dy + dz * dz;
      }
      energy /= Math.max(1, aligned.length);
    }

    let anchorMismatch = 0;
    if (prevPts && anchorsCur && anchorsPrev && anchorsCur.length >= 2 && anchorsPrev.length >= 2) {
      const m = Math.min(anchorsCur.length, anchorsPrev.length);
      for (let g = 1; g < m; g++) {
        let idxCur = 0;
        let dCur = Infinity;
        let idxPrev = 0;
        let dPrev = Infinity;
        for (let k = 0; k < aligned.length; k++) {
          const dc = vecDist(aligned[k], anchorsCur[g]);
          if (dc < dCur) {
            dCur = dc;
            idxCur = k;
          }
          const dp = vecDist(prevPts[k], anchorsPrev[g]);
          if (dp < dPrev) {
            dPrev = dp;
            idxPrev = k;
          }
        }
        const sCur = idxCur / aligned.length;
        const sPrev = idxPrev / prevPts.length;
        const rawDiff = Math.abs(sCur - sPrev);
        anchorMismatch += Math.min(rawDiff, 1 - rawDiff);
      }
    }

    return { aligned, energy, anchorMismatch };
  };

  for (let sIdx = 0; sIdx < sectionWires.length; sIdx++) {
    const sampled = sampleWireUniformByArcLength(oc, sectionWires[sIdx], n, isClosed, scope);
    let pts = sampled.points.slice();
    const stats = computeLoopGeometryStats(pts);
    let normal = stats.planeNormal;

    if (isClosed) {
      const prevLoop = result.length > 0 ? result[result.length - 1] : null;
      const anchorsCur = anchorPointsPerSection?.[sIdx];
      const anchorsPrev = sIdx > 0 ? anchorPointsPerSection?.[sIdx - 1] : undefined;

      if (!prevLoop) {
        pts = alignClosedCandidate(pts, null, anchorsCur, undefined).aligned;
      } else {
        // 同時評估正反兩向的 3D 最小扭轉能量與多導引錨點參數一致性，支援任意 >90° / 180° 大角度彎折而不翻轉繞向
        const fwd = alignClosedCandidate(pts, prevLoop.samples, anchorsCur, anchorsPrev);
        const rev = alignClosedCandidate(
          pts.slice().reverse(),
          prevLoop.samples,
          anchorsCur,
          anchorsPrev
        );
        const hasMultiAnchor =
          Boolean(anchorsCur && anchorsPrev && anchorsCur.length >= 2 && anchorsPrev.length >= 2);
        const preferRev = hasMultiAnchor
          ? rev.anchorMismatch + 0.05 < fwd.anchorMismatch ||
            (Math.abs(rev.anchorMismatch - fwd.anchorMismatch) <= 0.05 && rev.energy < fwd.energy)
          : rev.energy < fwd.energy;

        if (preferRev) {
          pts = rev.aligned;
          normal = scaleVec(normal, -1);
        } else {
          pts = fwd.aligned;
        }
      }
    } else if (result.length > 0) {
      // 開放輪廓：檢查起終方向，翻轉若反向更貼合前一站
      const prevPts = result[result.length - 1].samples;
      const dSame = vecDist(pts[0], prevPts[0]) + vecDist(pts[pts.length - 1], prevPts[prevPts.length - 1]);
      const dFlip = vecDist(pts[0], prevPts[prevPts.length - 1]) + vecDist(pts[pts.length - 1], prevPts[0]);
      if (dFlip < dSame) {
        pts.reverse();
      }
    }

    const params = pts.map((_, idx) => (isClosed ? idx / pts.length : idx / (pts.length - 1)));
    const finalStats = computeLoopGeometryStats(pts);
    result.push({
      sectionIndex: sIdx,
      isClosed,
      samples: pts,
      params,
      centroid: finalStats.centroid,
      planeNormal: normal,
      isPlanar: finalStats.isPlanar,
      maxPlanarityDeviationMm: finalStats.maxPlanarityDeviationMm,
    });
  }

  return result;
}

// ============================================================================
// 8. 支撐面精確單位法向求取（解析閉式 + 自由曲面高斯—牛頓 D1）
// ============================================================================

export function computeSurfaceNormalAtPointGN(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  queryPoint: Vector3D,
  scope: OCCTScope
): { normal: Vector3D; point: Vector3D; distance: number; method: 'ANALYTICAL' | 'GAUSS_NEWTON' } {
  void scope;
  const inner = new OCCTScope();
  try {
    const surf = inner.track(new oc.BRepAdaptor_Surface_2(face, true));
    const st = getNumericEnum(surf.GetType());
    const reversed = isShapeReversed(oc, face);
    const revSign = reversed ? -1 : 1;

    // 解析平面
    if (st === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Plane)) {
      const pln = inner.track(surf.Plane());
      const ax = inner.track(pln.Axis());
      const loc = inner.track(ax.Location());
      const dir = inner.track(ax.Direction());
      const nRaw: Vector3D = { x: dir.X(), y: dir.Y(), z: dir.Z() };
      const n = scaleVec(normalizeVec(nRaw), revSign);
      const orig: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
      const signedD = dotVec(subVec(queryPoint, orig), n);
      const proj = subVec(queryPoint, scaleVec(n, signedD));
      return {
        normal: n,
        point: proj,
        distance: Math.abs(signedD),
        method: 'ANALYTICAL',
      };
    }

    // 解析圓柱面
    if (
      st === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder) &&
      typeof surf.Cylinder === 'function'
    ) {
      const cyl = inner.track(surf.Cylinder());
      const ax = inner.track(cyl.Axis());
      const loc = inner.track(ax.Location());
      const dir = inner.track(ax.Direction());
      const radius = cyl.Radius();
      const orig: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
      const axisDir = normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() });
      const rel = subVec(queryPoint, orig);
      const axial = dotVec(rel, axisDir);
      const radialVec = subVec(rel, scaleVec(axisDir, axial));
      const rMag = vecLen(radialVec);
      const radialDir = rMag > 1e-12 ? scaleVec(radialVec, 1 / rMag) : { x: 1, y: 0, z: 0 };
      const surfPt = addVec(orig, addVec(scaleVec(axisDir, axial), scaleVec(radialDir, radius)));
      return {
        normal: scaleVec(radialDir, revSign),
        point: surfPt,
        distance: Math.abs(rMag - radius),
        method: 'ANALYTICAL',
      };
    }

    // 自由曲面（或圓錐／球／環面等通用參數面）：10x10 粗網格 + 高斯—牛頓 D1 反算
    const uMin = typeof surf.FirstUParameter === 'function' ? surf.FirstUParameter() : 0;
    const uMax = typeof surf.LastUParameter === 'function' ? surf.LastUParameter() : 1;
    const vMin = typeof surf.FirstVParameter === 'function' ? surf.FirstVParameter() : 0;
    const vMax = typeof surf.LastVParameter === 'function' ? surf.LastVParameter() : 1;

    const pBuf = inner.track(new oc.gp_Pnt_1());
    const d1UBuf = inner.track(new oc.gp_Vec_1());
    const d1VBuf = inner.track(new oc.gp_Vec_1());

    const evalSurf = (
      u: number,
      v: number
    ): { p: Vector3D; su: Vector3D; sv: Vector3D } => {
      if (typeof surf.D1 === 'function') {
        surf.D1(u, v, pBuf, d1UBuf, d1VBuf);
        return {
          p: { x: pBuf.X(), y: pBuf.Y(), z: pBuf.Z() },
          su: { x: d1UBuf.X(), y: d1UBuf.Y(), z: d1UBuf.Z() },
          sv: { x: d1VBuf.X(), y: d1VBuf.Y(), z: d1VBuf.Z() },
        };
      }
      if (typeof surf.Value !== 'function') {
        throw new Error('computeSurfaceNormalAtPointGN: BRepAdaptor_Surface 缺少 D1 與 Value。');
      }
      const val = inner.track(surf.Value(u, v));
      const epsU = Math.max(1e-6, (uMax - uMin) * 1e-4);
      const epsV = Math.max(1e-6, (vMax - vMin) * 1e-4);
      const vU = inner.track(surf.Value(Math.min(uMax, u + epsU), v));
      const vV = inner.track(surf.Value(u, Math.min(vMax, v + epsV)));
      const p = { x: val.X(), y: val.Y(), z: val.Z() };
      return {
        p,
        su: scaleVec(subVec({ x: vU.X(), y: vU.Y(), z: vU.Z() }, p), 1 / epsU),
        sv: scaleVec(subVec({ x: vV.X(), y: vV.Y(), z: vV.Z() }, p), 1 / epsV),
      };
    };

    let bestU = 0.5 * (uMin + uMax);
    let bestV = 0.5 * (vMin + vMax);
    let bestD2 = Infinity;
    const gridN = 10;
    for (let iu = 0; iu <= gridN; iu++) {
      const u = uMin + ((uMax - uMin) * iu) / gridN;
      for (let iv = 0; iv <= gridN; iv++) {
        const v = vMin + ((vMax - vMin) * iv) / gridN;
        const { p } = evalSurf(u, v);
        const dx = p.x - queryPoint.x;
        const dy = p.y - queryPoint.y;
        const dz = p.z - queryPoint.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestU = u;
          bestV = v;
        }
      }
    }

    // 6 步阻尼高斯—牛頓法
    let u = bestU;
    let v = bestV;
    let curEval = evalSurf(u, v);
    let curD2 = vecDist(curEval.p, queryPoint) ** 2;

    for (let iter = 0; iter < 6; iter++) {
      const res = subVec(curEval.p, queryPoint);
      const g11 = dotVec(curEval.su, curEval.su) + 1e-10;
      const g12 = dotVec(curEval.su, curEval.sv);
      const g22 = dotVec(curEval.sv, curEval.sv) + 1e-10;
      const rhsU = -dotVec(curEval.su, res);
      const rhsV = -dotVec(curEval.sv, res);
      const det = g11 * g22 - g12 * g12;
      if (Math.abs(det) < 1e-18) break;

      const du = (g22 * rhsU - g12 * rhsV) / det;
      const dv = (g11 * rhsV - g12 * rhsU) / det;

      let step = 1.0;
      let accepted = false;
      for (let ls = 0; ls < 5; ls++) {
        const uCand = Math.max(uMin, Math.min(uMax, u + step * du));
        const vCand = Math.max(vMin, Math.min(vMax, v + step * dv));
        const candEval = evalSurf(uCand, vCand);
        const candD2 = vecDist(candEval.p, queryPoint) ** 2;
        if (candD2 <= curD2) {
          u = uCand;
          v = vCand;
          curEval = candEval;
          curD2 = candD2;
          accepted = true;
          break;
        }
        step *= 0.5;
      }
      if (!accepted || Math.hypot(du * step, dv * step) < 1e-9) break;
    }

    const crossN = crossVec(curEval.su, curEval.sv);
    const nUnit = scaleVec(normalizeVec(crossN), revSign);
    return {
      normal: nUnit,
      point: curEval.p,
      distance: Math.sqrt(curD2),
      method: 'GAUSS_NEWTON',
    };
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 10. 切比雪夫加密三次 Hermite 截面合成（支援可選多導引殘差場疊加）
// ============================================================================

export function synthesizeChebyshevHermiteStations(input: {
  startLoop: readonly Vector3D[];
  endLoop: readonly Vector3D[];
  startTangents: readonly Vector3D[];
  endTangents: readonly Vector3D[];
  startWeight: number;
  endWeight: number;
  stationCount: number;
  isClosed: boolean;
  guideEvaluator?: {
    anchorParams: readonly number[];
    evaluateAtT: (t: number) => Vector3D[];
  };
}): { tValues: number[]; stations: Vector3D[][] } {
  const {
    startLoop,
    endLoop,
    startTangents,
    endTangents,
    startWeight,
    endWeight,
    stationCount,
    isClosed,
    guideEvaluator,
  } = input;

  const pCount = startLoop.length;
  if (pCount === 0 || endLoop.length !== pCount) {
    throw new Error('synthesizeChebyshevHermiteStations: 首尾輪廓點數必須相等且非空。');
  }

  const tValues = computeChebyshevParameters(stationCount);
  const loopParams = startLoop.map((_, j) => (isClosed ? j / pCount : j / Math.max(1, pCount - 1)));
  const startSpl =
    guideEvaluator && pCount >= 3
      ? fitCubicMomentSpline3D(loopParams, startLoop, isClosed)
      : null;
  const endSpl =
    guideEvaluator && pCount >= 3
      ? fitCubicMomentSpline3D(loopParams, endLoop, isClosed)
      : null;

  const chordLengths = startLoop.map((p0, j) => vecDist(p0, endLoop[j]));
  const stations: Vector3D[][] = new Array(tValues.length);

  for (let sIdx = 0; sIdx < tValues.length; sIdx++) {
    const t = tValues[sIdx];
    const t2 = t * t;
    const t3 = t2 * t;
    const h00 = 2 * t3 - 3 * t2 + 1;
    const h10 = t3 - 2 * t2 + t;
    const h01 = -2 * t3 + 3 * t2;
    const h11 = t3 - t2;

    const baseRow: Vector3D[] = new Array(pCount);
    for (let j = 0; j < pCount; j++) {
      const l = chordLengths[j];
      const tan0 = scaleVec(normalizeVec(startTangents[j]), startWeight * l);
      const tan1 = scaleVec(normalizeVec(endTangents[j]), endWeight * l);
      baseRow[j] = {
        x:
          h00 * startLoop[j].x +
          h10 * tan0.x +
          h01 * endLoop[j].x +
          h11 * tan1.x,
        y:
          h00 * startLoop[j].y +
          h10 * tan0.y +
          h01 * endLoop[j].y +
          h11 * tan1.y,
        z:
          h00 * startLoop[j].z +
          h10 * tan0.z +
          h01 * endLoop[j].z +
          h11 * tan1.z,
      };
    }

    if (guideEvaluator && guideEvaluator.anchorParams.length > 0 && sIdx > 0 && sIdx < tValues.length - 1) {
      const targetGuidePts = guideEvaluator.evaluateAtT(t);
      if (targetGuidePts.length === guideEvaluator.anchorParams.length) {
        const anchorResiduals: Vector3D[] = [];
        for (let g = 0; g < guideEvaluator.anchorParams.length; g++) {
          const sAnchor = guideEvaluator.anchorParams[g];
          // 於基底截面曲線在 sAnchor 處取基準點
          let baseAtAnchor: Vector3D;
          if (startSpl && endSpl) {
            const pA = evalCubicMomentSpline3D(startSpl, sAnchor).value;
            const pB = evalCubicMomentSpline3D(endSpl, sAnchor).value;
            const anchorIdx = Math.round((isClosed ? ((sAnchor % 1) + 1) % 1 : sAnchor) * (isClosed ? pCount : pCount - 1)) % pCount;
            const lA = vecDist(pA, pB);
            const tA = scaleVec(normalizeVec(startTangents[anchorIdx]), startWeight * lA);
            const tB = scaleVec(normalizeVec(endTangents[anchorIdx]), endWeight * lA);
            baseAtAnchor = {
              x: h00 * pA.x + h10 * tA.x + h01 * pB.x + h11 * tB.x,
              y: h00 * pA.y + h10 * tA.y + h01 * pB.y + h11 * tB.y,
              z: h00 * pA.z + h10 * tA.z + h01 * pB.z + h11 * tB.z,
            };
          } else {
            const kFloat = isClosed
              ? (((sAnchor % 1) + 1) % 1) * pCount
              : sAnchor * Math.max(1, pCount - 1);
            const idx0 = Math.floor(kFloat) % pCount;
            baseAtAnchor = baseRow[idx0];
          }
          anchorResiduals.push(subVec(targetGuidePts[g], baseAtAnchor));
        }

        const field = computePeriodicResidualDeformation(
          guideEvaluator.anchorParams,
          anchorResiduals,
          loopParams,
          isClosed
        );
        for (let j = 0; j < pCount; j++) {
          baseRow[j] = addVec(baseRow[j], field[j]);
        }
      }
    }

    stations[sIdx] = sIdx === 0 ? startLoop.slice() : sIdx === tValues.length - 1 ? endLoop.slice() : baseRow;
  }

  return { tValues, stations };
}

// ============================================================================
// 11. 虛擬相切帶狀面生成器 (Virtual Tangent Ribbon)
// ============================================================================
