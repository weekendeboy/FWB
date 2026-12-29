import { getOcctEnumToken } from '../../occtCompat';
/**
 * 放樣截面環對齊、導引穿刺檢查與曲面法向插值
 * File: FreeWebCad/src/workers/cad/operations/loftBoundary/loftSectionAndNormal.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Edge,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import { combineShapesIntoCompound, ensureCompoundConstructors } from '../makeTransform';
import {
  type GuidePiercingReport,
  type GuidePiercingOrderViolation,
  type GuideResidualReportEntry,
  type GuideFullLengthResidualReport,
  type CenterlinePiercingReport,
  type LoftLoopPairingResult,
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
  copyShapeClean,
  measureShapePairDistance,
  measurePointToShapeDistance,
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

export type OrderedWireEdgeSegment = {
  edge: TopoDS_Edge;
  start: Vector3D;
  end: Vector3D;
  length: number;
  reversed: boolean;
};

export function evaluateOrderedWireChainAtS(
  oc: OpenCascadeInstance,
  chain: readonly OrderedWireEdgeSegment[],
  totalLength: number,
  sRaw: number,
  scope: OCCTScope
): Vector3D {
  void scope;
  const inner = new OCCTScope();
  try {
    const s = Math.max(0, Math.min(1, sRaw));
    const safeTotal = Math.max(1e-9, totalLength);
    const targetArc = s * safeTotal;
    let acc = 0;
    for (let i = 0; i < chain.length; i++) {
      const seg = chain[i];
      const nextAcc = acc + seg.length;
      if (targetArc <= nextAcc + 1e-9 || i === chain.length - 1) {
        const frac = seg.length > 1e-9 ? Math.max(0, Math.min(1, (targetArc - acc) / seg.length)) : 0;
        const ad = inner.track(new oc.BRepAdaptor_Curve_2(seg.edge));
        const u0 = ad.FirstParameter();
        const u1 = ad.LastParameter();
        const u = seg.reversed ? u1 - (u1 - u0) * frac : u0 + (u1 - u0) * frac;
        const gp = inner.track(ad.Value(u));
        return { x: gp.X(), y: gp.Y(), z: gp.Z() };
      }
      acc = nextAcc;
    }
    return { x: 0, y: 0, z: 0 };
  } finally {
    inner.dispose();
  }
}

export function evaluateOrderedWireChainPointAndTangentAtS(
  oc: OpenCascadeInstance,
  chain: readonly OrderedWireEdgeSegment[],
  totalLength: number,
  sRaw: number,
  scope: OCCTScope
): { point: Vector3D; tangent: Vector3D } {
  const s = Math.max(0, Math.min(1, sRaw));
  const pt = evaluateOrderedWireChainAtS(oc, chain, totalLength, s, scope);
  const eps = 1e-3;
  const sPrev = Math.max(0, s - eps);
  const sNext = Math.min(1, s + eps);
  const pPrev = sPrev === s ? pt : evaluateOrderedWireChainAtS(oc, chain, totalLength, sPrev, scope);
  const pNext = sNext === s ? pt : evaluateOrderedWireChainAtS(oc, chain, totalLength, sNext, scope);
  const diff = subVec(pNext, pPrev);
  const tangent = vecLen(diff) > 1e-9 ? normalizeVec(diff) : { x: 0, y: 0, z: 1 };
  return { point: pt, tangent };
}

function areCyclicOrdersDihedralEquivalent(
  orderA: readonly number[],
  orderB: readonly number[]
): boolean {
  const n = orderA.length;
  if (n !== orderB.length) return false;
  if (n <= 3) return true;
  const startIdx = orderB.indexOf(orderA[0]);
  if (startIdx < 0) return false;

  let matchFwd = true;
  let matchRev = true;
  for (let i = 0; i < n; i++) {
    if (orderB[(startIdx + i) % n] !== orderA[i]) matchFwd = false;
    if (orderB[(startIdx - i + n) % n] !== orderA[i]) matchRev = false;
  }
  return matchFwd || matchRev;
}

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
  const guideChains = guideWires.map((g) => {
    const chain = orderWireEdgesForSampling(oc, g, scope);
    const totalLength = Math.max(
      1e-9,
      chain.reduce((acc, seg) => acc + seg.length, 0)
    );
    return { chain, totalLength };
  });

  const anchorParams: number[][] = Array.from({ length: secCount }, () =>
    new Array<number>(gCount).fill(0)
  );
  const guideSectionT: number[][] = Array.from({ length: gCount }, () =>
    new Array<number>(secCount).fill(0)
  );
  const piercingPts: Vector3D[][] = Array.from({ length: secCount }, () =>
    new Array<Vector3D>(gCount)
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

      // 於局部弧長區間對導引參數 t 做黃金分割精化，消除 1/128 離散量化誤差
      const stepT = 1 / Math.max(1, gPts.length - 1);
      let loT = Math.max(0, guideSamples[gIdx].params[bestGi] - stepT);
      let hiT = Math.min(1, guideSamples[gIdx].params[bestGi] + stepT);
      const refSecPt = sPts[bestSi];
      const { chain, totalLength } = guideChains[gIdx];
      let refinedT = guideSamples[gIdx].params[bestGi];
      let refinedPt = gPts[bestGi];
      let refinedDist = Math.sqrt(bestSampleD2);

      for (let iter = 0; iter < 10; iter++) {
        const m1 = loT + (hiT - loT) / 3;
        const m2 = hiT - (hiT - loT) / 3;
        const p1 = evaluateOrderedWireChainAtS(oc, chain, totalLength, m1, scope);
        const p2 = evaluateOrderedWireChainAtS(oc, chain, totalLength, m2, scope);
        const d1 = vecDist(p1, refSecPt);
        const d2 = vecDist(p2, refSecPt);
        if (d1 <= d2) {
          hiT = m2;
          if (d1 < refinedDist) {
            refinedDist = d1;
            refinedT = m1;
            refinedPt = p1;
          }
        } else {
          loT = m1;
          if (d2 < refinedDist) {
            refinedDist = d2;
            refinedT = m2;
            refinedPt = p2;
          }
        }
      }
      // 若極接近端點 0 或 1，檢查精確端點距離以確保端點對齊
      for (const endT of [0, 1]) {
        if (Math.abs(refinedT - endT) <= stepT) {
          const ep = evaluateOrderedWireChainAtS(oc, chain, totalLength, endT, scope);
          const ed = vecDist(ep, refSecPt);
          if (ed <= refinedDist + 1e-5) {
            refinedDist = ed;
            refinedT = endT;
            refinedPt = ep;
          }
        }
      }

      if (!Number.isFinite(minDist)) {
        minDist = refinedDist;
      }

      anchorParams[sIdx][gIdx] = secSamples[sIdx].params[bestSi] % 1;
      guideSectionT[gIdx][sIdx] = refinedT;
      piercingPts[sIdx][gIdx] = refinedPt;

      if (minDist > maxDistanceMm) maxDistanceMm = minDist;
      if (minDist > tol && allPierced) {
        allPierced = false;
        failingPair = { sectionIndex: sIdx, guideIndex: gIdx, distanceMm: minDist };
      }
    }
  }

  // 校驗每條導引線是否嚴格依序單調穿刺所有截面，且多導引線無重疊或交錯編織
  let allOrdered = true;
  let orderViolation: GuidePiercingOrderViolation | undefined;

  if (secCount >= 2) {
    for (let gIdx = 0; gIdx < gCount && allOrdered; gIdx++) {
      const ts = guideSectionT[gIdx];
      const firstDelta = ts[1] - ts[0];
      if (Math.abs(firstDelta) <= 1e-4) {
        allOrdered = false;
        orderViolation = {
          guideIndex: gIdx,
          sectionIndex: 1,
          previousT: ts[0],
          currentT: ts[1],
          reason: `導引線 #${gIdx + 1} 在截面 #1 與 #2 的穿刺參數重合 (t=${ts[0].toFixed(4)} → ${ts[1].toFixed(4)})，無法確定穿刺順序。`,
        };
        break;
      }
      const dirSign = firstDelta > 0 ? 1 : -1;
      for (let sIdx = 1; sIdx < secCount - 1; sIdx++) {
        const delta = ts[sIdx + 1] - ts[sIdx];
        if (Math.abs(delta) <= 1e-4 || delta * dirSign <= 0) {
          allOrdered = false;
          orderViolation = {
            guideIndex: gIdx,
            sectionIndex: sIdx + 1,
            previousT: ts[sIdx],
            currentT: ts[sIdx + 1],
            reason: `導引線 #${gIdx + 1} 未依截面順序單調穿刺（截面 #${sIdx + 1} t=${ts[sIdx].toFixed(4)} → 截面 #${sIdx + 2} t=${ts[sIdx + 1].toFixed(4)}，與前段方向相反或折返）。`,
          };
          break;
        }
      }
    }
  }

  // 檢查同截面內不同導引線穿刺點是否重合，以及 4 條以上導引線是否發生環向交錯編織
  if (allOrdered && gCount >= 2) {
    for (let sIdx = 0; sIdx < secCount && allOrdered; sIdx++) {
      for (let gA = 0; gA < gCount && allOrdered; gA++) {
        for (let gB = gA + 1; gB < gCount; gB++) {
          const d = vecDist(piercingPts[sIdx][gA], piercingPts[sIdx][gB]);
          if (d < 1e-3) {
            allOrdered = false;
            orderViolation = {
              guideIndex: gB,
              sectionIndex: sIdx,
              previousT: guideSectionT[gA][sIdx],
              currentT: guideSectionT[gB][sIdx],
              reason: `截面 #${sIdx + 1} 上導引線 #${gA + 1} 與導引線 #${gB + 1} 穿刺點重合（距離 ${d.toFixed(5)} mm），無法區分對應順序。`,
            };
            break;
          }
        }
      }
    }

    if (allOrdered && gCount >= 4 && secCount >= 2) {
      const sortByAnchor = (sIdx: number): number[] =>
        Array.from({ length: gCount }, (_, g) => g).sort(
          (a, b) => anchorParams[sIdx][a] - anchorParams[sIdx][b]
        );
      const refOrder = sortByAnchor(0);
      for (let sIdx = 1; sIdx < secCount; sIdx++) {
        const curOrder = sortByAnchor(sIdx);
        if (!areCyclicOrdersDihedralEquivalent(refOrder, curOrder)) {
          allOrdered = false;
          orderViolation = {
            guideIndex: curOrder[0],
            sectionIndex: sIdx,
            previousT: guideSectionT[curOrder[0]][sIdx - 1],
            currentT: guideSectionT[curOrder[0]][sIdx],
            reason: `截面 #1 與截面 #${sIdx + 1} 的多條導引線環向穿刺順序發生交錯編織（[${refOrder.map((v) => v + 1).join(',')}] vs [${curOrder.map((v) => v + 1).join(',')}]），將導致曲面自交扭轉。`,
          };
          break;
        }
      }
    }
  }

  return {
    allPierced,
    allOrdered,
    maxDistanceMm,
    anchorParams,
    guideSectionT,
    failingPair,
    orderViolation,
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
  customTValues?: readonly number[];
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
    customTValues,
    guideEvaluator,
  } = input;

  const pCount = startLoop.length;
  if (pCount === 0 || endLoop.length !== pCount) {
    throw new Error('synthesizeChebyshevHermiteStations: 首尾輪廓點數必須相等且非空。');
  }

  const tValues =
    customTValues && customTValues.length >= 2
      ? customTValues.slice()
      : computeChebyshevParameters(stationCount);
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
// 11. 中心線穿刺順序校驗、統一截面接縫/法向正規化、內外環配對與全長導引殘差檢核 (S5-5)
// ============================================================================

interface LocalPlaneBasis {
  origin: Vector3D;
  uAxis: Vector3D;
  vAxis: Vector3D;
  normal: Vector3D;
}

interface Point2DLocal {
  x: number;
  y: number;
}

function buildLocalPlaneBasis(origin: Vector3D, normalRaw: Vector3D): LocalPlaneBasis {
  const normal = normalizeVec(normalRaw);
  const helper: Vector3D =
    Math.abs(normal.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
  const uAxis = normalizeVec(crossVec(helper, normal));
  const vAxis = normalizeVec(crossVec(normal, uAxis));
  return { origin, uAxis, vAxis, normal };
}

function projectPointToBasis2D(pt: Vector3D, basis: LocalPlaneBasis): Point2DLocal {
  const rel = subVec(pt, basis.origin);
  return {
    x: dotVec(rel, basis.uAxis),
    y: dotVec(rel, basis.vAxis),
  };
}

function polygonArea2D(poly: readonly Point2DLocal[]): number {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) * 0.5;
}

function isPointInPolygon2D(pt: Point2DLocal, poly: readonly Point2DLocal[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + (yj === yi ? 1e-18 : 0)) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToSegmentDist2D(p: Point2DLocal, a: Point2DLocal, b: Point2DLocal): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-18) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / lenSq));
  return Math.hypot(p.x - (a.x + abx * t), p.y - (a.y + aby * t));
}

function minPointToPolygonDist2D(pt: Point2DLocal, poly: readonly Point2DLocal[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const d = pointToSegmentDist2D(pt, poly[i], poly[(i + 1) % poly.length]);
    if (d < best) best = d;
  }
  return best;
}

function segmentsIntersect2D(
  a1: Point2DLocal,
  a2: Point2DLocal,
  b1: Point2DLocal,
  b2: Point2DLocal
): boolean {
  const cross = (o: Point2DLocal, u: Point2DLocal, v: Point2DLocal): number =>
    (u.x - o.x) * (v.y - o.y) - (u.y - o.y) * (v.x - o.x);
  const d1 = cross(a1, a2, b1);
  const d2 = cross(a1, a2, b2);
  const d3 = cross(b1, b2, a1);
  const d4 = cross(b1, b2, a2);
  if (((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9)) &&
      ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))) {
    return true;
  }
  return false;
}

function polygonsIntersectOrTouch2D(
  polyA: readonly Point2DLocal[],
  polyB: readonly Point2DLocal[],
  minClearance: number
): boolean {
  for (let i = 0; i < polyA.length; i++) {
    if (minPointToPolygonDist2D(polyA[i], polyB) <= minClearance) return true;
  }
  for (let j = 0; j < polyB.length; j++) {
    if (minPointToPolygonDist2D(polyB[j], polyA) <= minClearance) return true;
  }
  for (let i = 0; i < polyA.length; i++) {
    const a1 = polyA[i];
    const a2 = polyA[(i + 1) % polyA.length];
    for (let j = 0; j < polyB.length; j++) {
      const b1 = polyB[j];
      const b2 = polyB[(j + 1) % polyB.length];
      if (segmentsIntersect2D(a1, a2, b1, b2)) return true;
    }
  }
  return false;
}

export function verifyCenterlinePiercingOrder(
  oc: OpenCascadeInstance,
  sectionWires: readonly TopoDS_Wire[],
  centerlineWire: TopoDS_Wire,
  tolerance: number,
  scope: OCCTScope,
  sectionPlanes?: readonly ({ origin?: Vector3D; normal?: Vector3D } | undefined)[],
  isClosedSections = true
): CenterlinePiercingReport {
  void scope;
  const inner = new OCCTScope();
  try {
    const chain = orderWireEdgesForSampling(oc, centerlineWire, inner);
    if (chain.length === 0) {
      return {
        allPierced: false,
        isMonotonic: false,
        direction: 'NON_MONOTONIC',
        sectionT: [],
        sectionPoints: [],
        maxPlaneDistanceMm: Infinity,
        failingSectionIndex: 0,
        reason: '中心線不包含任何有效幾何邊線。',
      };
    }
    const totalLength = Math.max(
      1e-9,
      chain.reduce((acc, seg) => acc + seg.length, 0)
    );
    const denseCount = 256;
    const denseTs: number[] = new Array(denseCount);
    const densePts: Vector3D[] = new Array(denseCount);
    for (let i = 0; i < denseCount; i++) {
      const t = i / (denseCount - 1);
      denseTs[i] = t;
      densePts[i] = evaluateOrderedWireChainAtS(oc, chain, totalLength, t, inner);
    }

    const planeTol = Math.max(1e-2, tolerance * 10);
    const sectionCandidates: Array<Array<{ t: number; pt: Vector3D; planeDist: number; inside: boolean; radialDist: number }>> = [];

    for (let sIdx = 0; sIdx < sectionWires.length; sIdx++) {
      const sampled = sampleWireUniformByArcLength(oc, sectionWires[sIdx], 64, isClosedSections, inner);
      const stats = computeLoopGeometryStats(sampled.points);
      const origin = sectionPlanes?.[sIdx]?.origin ?? stats.centroid;
      const normal = normalizeVec(sectionPlanes?.[sIdx]?.normal ?? stats.planeNormal);
      const basis = buildLocalPlaneBasis(stats.centroid, normal);
      const poly2D = sampled.points.map((p) => projectPointToBasis2D(p, basis));
      let maxRadius = 0;
      for (const p of sampled.points) {
        const r = vecDist(p, stats.centroid);
        if (r > maxRadius) maxRadius = r;
      }

      const sd = densePts.map((p) => dotVec(subVec(p, origin), normal));
      const cands: Array<{ t: number; pt: Vector3D; planeDist: number; inside: boolean; radialDist: number }> = [];

      const pushCandidate = (tCand: number): void => {
        const pt = evaluateOrderedWireChainAtS(oc, chain, totalLength, tCand, inner);
        const planeDist = Math.abs(dotVec(subVec(pt, origin), normal));
        const radialDist = vecDist(pt, stats.centroid);
        let inside = true;
        if (isClosedSections && stats.isPlanar && poly2D.length >= 3) {
          const pt2D = projectPointToBasis2D(pt, basis);
          const boundaryTol = Math.max(0.1, 0.05 * maxRadius);
          inside =
            isPointInPolygon2D(pt2D, poly2D) ||
            minPointToPolygonDist2D(pt2D, poly2D) <= boundaryTol;
        } else {
          inside = radialDist <= Math.max(2.0, maxRadius * 1.5);
        }
        // 去除近似重複候選參數
        for (const existing of cands) {
          if (Math.abs(existing.t - tCand) < 2e-3) {
            if (planeDist < existing.planeDist) {
              existing.t = tCand;
              existing.pt = pt;
              existing.planeDist = planeDist;
              existing.inside = inside;
              existing.radialDist = radialDist;
            }
            return;
          }
        }
        cands.push({ t: tCand, pt, planeDist, inside, radialDist });
      };

      // 掃描所有穿越平面與局部最小點
      for (let i = 0; i < denseCount - 1; i++) {
        if (sd[i] === 0) {
          pushCandidate(denseTs[i]);
        } else if (sd[i] * sd[i + 1] < 0) {
          // 區間二分精化精確交點
          let a = denseTs[i];
          let b = denseTs[i + 1];
          let sa = sd[i];
          for (let iter = 0; iter < 14; iter++) {
            const m = 0.5 * (a + b);
            const pm = evaluateOrderedWireChainAtS(oc, chain, totalLength, m, inner);
            const sm = dotVec(subVec(pm, origin), normal);
            if (Math.abs(sm) < 1e-7) {
              a = m;
              b = m;
              break;
            }
            if (sa * sm <= 0) {
              b = m;
            } else {
              a = m;
              sa = sm;
            }
          }
          pushCandidate(0.5 * (a + b));
        }
      }
      // 端點與局部最小距離點（支援止於首尾截面的中心線）
      pushCandidate(0);
      pushCandidate(1);
      for (let i = 1; i < denseCount - 1; i++) {
        if (Math.abs(sd[i]) <= Math.abs(sd[i - 1]) && Math.abs(sd[i]) <= Math.abs(sd[i + 1])) {
          if (Math.abs(sd[i]) <= planeTol * 2) {
            pushCandidate(denseTs[i]);
          }
        }
      }

      const validCands = cands
        .filter((c) => c.planeDist <= planeTol && c.inside)
        .sort((a, b) => a.t - b.t);
      if (validCands.length === 0) {
        const bestAny = cands.sort((a, b) => a.planeDist - b.planeDist)[0];
        const reason =
          bestAny && bestAny.planeDist <= planeTol
            ? `中心線穿過截面 #${sIdx + 1} 平面時落於截面輪廓之外（距重心 ${bestAny.radialDist.toFixed(3)} mm），無法作為有效中心線。`
            : `中心線未穿刺／抵達截面 #${sIdx + 1} 所在平面（最小平面距離 ${(bestAny?.planeDist ?? Infinity).toFixed(4)} mm > ${planeTol.toFixed(3)} mm）。`;
        return {
          allPierced: false,
          isMonotonic: false,
          direction: 'NON_MONOTONIC',
          sectionT: [],
          sectionPoints: [],
          maxPlaneDistanceMm: bestAny?.planeDist ?? Infinity,
          failingSectionIndex: sIdx,
          reason,
        };
      }
      sectionCandidates.push(validCands);
    }

    // 嘗試找出一組嚴格單調遞增或嚴格單調遞減的候選穿刺序列
    const tryFindMonotonic = (
      dir: 'FORWARD' | 'REVERSED'
    ): Array<{ t: number; pt: Vector3D; planeDist: number }> | null => {
      const chosen: Array<{ t: number; pt: Vector3D; planeDist: number }> = [];
      const dfs = (sIdx: number, prevT: number | null): boolean => {
        if (sIdx === sectionCandidates.length) return true;
        const ordered =
          dir === 'FORWARD'
            ? sectionCandidates[sIdx]
            : [...sectionCandidates[sIdx]].reverse();
        for (const cand of ordered) {
          if (prevT !== null) {
            const ok = dir === 'FORWARD' ? cand.t > prevT + 1e-4 : cand.t < prevT - 1e-4;
            if (!ok) continue;
          }
          chosen.push(cand);
          if (dfs(sIdx + 1, cand.t)) return true;
          chosen.pop();
        }
        return false;
      };
      return dfs(0, null) ? chosen : null;
    };

    const fwdSeq = tryFindMonotonic('FORWARD');
    const revSeq = fwdSeq ? null : tryFindMonotonic('REVERSED');
    const bestSeq = fwdSeq ?? revSeq;

    if (!bestSeq) {
      const rawTs = sectionCandidates.map((list) => list[0].t);
      return {
        allPierced: true,
        isMonotonic: false,
        direction: 'NON_MONOTONIC',
        sectionT: rawTs,
        sectionPoints: sectionCandidates.map((list) => list[0].pt),
        maxPlaneDistanceMm: Math.max(...sectionCandidates.map((list) => list[0].planeDist)),
        failingSectionIndex: 1,
        reason: `中心線未依截面順序單調穿過所有截面（各截面穿刺參數 t=[${rawTs.map((v) => v.toFixed(4)).join(', ')}]），請修正截面順序或中心線。`,
      };
    }

    return {
      allPierced: true,
      isMonotonic: true,
      direction: fwdSeq ? 'FORWARD' : 'REVERSED',
      sectionT: bestSeq.map((item) => item.t),
      sectionPoints: bestSeq.map((item) => item.pt),
      maxPlaneDistanceMm: Math.max(...bestSeq.map((item) => item.planeDist)),
    };
  } finally {
    inner.dispose();
  }
}

function rebuildWireWithOrientationAndSeam(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  isClosedLoop: boolean,
  reverseWinding: boolean,
  targetSeamPoint: Vector3D | undefined,
  hasCopy2: boolean,
  scope: OCCTScope
): { wire: TopoDS_Wire; seamAligned: boolean } {
  const inner = new OCCTScope();
  try {
    const chain = orderWireEdgesForSampling(oc, wire, inner);
    if (chain.length === 0) {
      const copied = copyShapeClean(oc, wire, hasCopy2, inner);
      if (reverseWinding) {
        copied.Reverse?.();
      }
      const outWire = oc.TopoDS.Wire_1(copied);
      return { wire: scope.track(outWire), seamAligned: false };
    }

    // 情境 A：多邊閉環（矩形／多邊形／複合草圖線框）-> 100% 精確邊順序循環移位與翻轉重建
    if (isClosedLoop && chain.length >= 2) {
      const orientedChain = reverseWinding
        ? chain
            .slice()
            .reverse()
            .map((seg) => ({
              edge: seg.edge,
              start: seg.end,
              end: seg.start,
              length: seg.length,
              flipEdge: true,
            }))
        : chain.map((seg) => ({
            edge: seg.edge,
            start: seg.start,
            end: seg.end,
            length: seg.length,
            flipEdge: false,
          }));

      let bestShift = 0;
      if (targetSeamPoint) {
        let bestDist = Infinity;
        for (let i = 0; i < orientedChain.length; i++) {
          const d = vecDist(orientedChain[i].start, targetSeamPoint);
          if (d < bestDist) {
            bestDist = d;
            bestShift = i;
          }
        }
      }

      if (reverseWinding || bestShift !== 0) {
        const mkWire = inner.track(new oc.BRepBuilderAPI_MakeWire_1());
        for (let k = 0; k < orientedChain.length; k++) {
          const item = orientedChain[(bestShift + k) % orientedChain.length];
          const edgeCopy = copyShapeClean(oc, item.edge, hasCopy2, inner);
          if (item.flipEdge) {
            edgeCopy.Reverse?.();
          }
          const typedEdge = inner.track(oc.TopoDS.Edge_1(edgeCopy));
          mkWire.Add_1(typedEdge);
        }
        if (mkWire.IsDone()) {
          const rebuilt = mkWire.Wire();
          if (rebuilt && !rebuilt.IsNull()) {
            return { wire: scope.track(rebuilt), seamAligned: bestShift !== 0 };
          }
        }
      }

      const cleanCopy = copyShapeClean(oc, wire, hasCopy2, inner);
      if (reverseWinding) cleanCopy.Reverse?.();
      return { wire: scope.track(oc.TopoDS.Wire_1(cleanCopy)), seamAligned: false };
    }

    // 情境 B：單邊解析圓 -> 以旋轉後的 gp_Ax2_2 100% 精確對齊起縫與法向
    if (isClosedLoop && chain.length === 1) {
      const seg = chain[0];
      const ad = inner.track(new oc.BRepAdaptor_Curve_2(seg.edge));
      const curveType = getNumericEnum(ad.GetType());
      if (
        curveType === getNumericEnum(oc.GeomAbs_CurveType?.GeomAbs_Circle) &&
        typeof ad.Circle === 'function' &&
        typeof oc.gp_Ax2_2 === 'function' &&
        typeof oc.gp_Circ_2 === 'function' &&
        typeof oc.BRepBuilderAPI_MakeEdge_8 === 'function'
      ) {
        const circ = inner.track(ad.Circle());
        const radius = circ.Radius();
        const loc = inner.track(circ.Location());
        const ax2 = inner.track(circ.Position());
        const dir = inner.track(ax2.Direction());
        const xDir = inner.track(ax2.XDirection());
        const center: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
        const rawZ: Vector3D = { x: dir.X(), y: dir.Y(), z: dir.Z() };
        const curZ = seg.reversed ? scaleVec(rawZ, -1) : rawZ;
        const newZ = normalizeVec(reverseWinding ? scaleVec(curZ, -1) : curZ);
        let newX: Vector3D = { x: xDir.X(), y: xDir.Y(), z: xDir.Z() };
        let seamAligned = false;

        if (targetSeamPoint) {
          const rel = subVec(targetSeamPoint, center);
          const proj = subVec(rel, scaleVec(newZ, dotVec(rel, newZ)));
          if (vecLen(proj) > 1e-6) {
            const candX = normalizeVec(proj);
            if (dotVec(candX, normalizeVec(newX)) < 1 - 1e-5) {
              seamAligned = true;
            }
            newX = candX;
          }
        }
        // 確保 newX 嚴格正交於 newZ
        const orthoX = subVec(newX, scaleVec(newZ, dotVec(newX, newZ)));
        newX =
          vecLen(orthoX) > 1e-6
            ? normalizeVec(orthoX)
            : buildLocalPlaneBasis(center, newZ).uAxis;

        if (reverseWinding || seamAligned) {
          const gpCenter = inner.track(new oc.gp_Pnt_3(center.x, center.y, center.z));
          const gpZ = inner.track(new oc.gp_Dir_4(newZ.x, newZ.y, newZ.z));
          const gpX = inner.track(new oc.gp_Dir_4(newX.x, newX.y, newX.z));
          const newAx2 = inner.track(new oc.gp_Ax2_2(gpCenter, gpZ, gpX));
          const newCirc = inner.track(new oc.gp_Circ_2(newAx2, radius));
          const mkEdge = inner.track(new oc.BRepBuilderAPI_MakeEdge_8(newCirc));
          if (mkEdge.IsDone()) {
            const newEdge = inner.track(mkEdge.Edge());
            const mkWire = inner.track(new oc.BRepBuilderAPI_MakeWire_1());
            mkWire.Add_1(newEdge);
            if (mkWire.IsDone()) {
              return { wire: scope.track(mkWire.Wire()), seamAligned };
            }
          }
        }
      }
    }

    // 情境 C：單邊橢圓／樣條或開放線框 -> 乾淨複製並按需翻轉方向
    const cleanCopy = copyShapeClean(oc, wire, hasCopy2, inner);
    if (reverseWinding) {
      cleanCopy.Reverse?.();
    }
    return { wire: scope.track(oc.TopoDS.Wire_1(cleanCopy)), seamAligned: false };
  } finally {
    inner.dispose();
  }
}

export function normalizeLoftSectionWires(
  oc: OpenCascadeInstance,
  sectionWires: readonly TopoDS_Wire[],
  options: {
    isClosedLoop: boolean;
    isClosedLoft?: boolean;
    anchorPointsPerSection?: readonly (readonly Vector3D[])[];
    hasCopy2?: boolean;
  },
  scope: OCCTScope
): {
  wires: TopoDS_Wire[];
  reversedIndices: number[];
  seamAlignedIndices: number[];
  normals: Vector3D[];
  centroids: Vector3D[];
} {
  const { isClosedLoop, isClosedLoft = false, anchorPointsPerSection } = options;
  const hasCopy2 = options.hasCopy2 ?? typeof oc.BRepBuilderAPI_Copy_2 === 'function';
  const count = sectionWires.length;
  if (count === 0) {
    return { wires: [], reversedIndices: [], seamAlignedIndices: [], normals: [], centroids: [] };
  }

  const sampledPts: Vector3D[][] = [];
  const rawStats: Array<ReturnType<typeof computeLoopGeometryStats>> = [];
  const sampleScope = new OCCTScope();
  try {
    for (let i = 0; i < count; i++) {
      const s = sampleWireUniformByArcLength(oc, sectionWires[i], 48, isClosedLoop, sampleScope);
      sampledPts.push(s.points);
      rawStats.push(computeLoopGeometryStats(s.points));
    }
  } finally {
    sampleScope.dispose();
  }

  const outWires: TopoDS_Wire[] = [];
  const reversedIndices: number[] = [];
  const seamAlignedIndices: number[] = [];
  const normals: Vector3D[] = [];
  const centroids: Vector3D[] = [];
  let prevPts: Vector3D[] | null = null;
  let prevNormal: Vector3D | null = null;
  let prevStartPt: Vector3D | undefined;

  const evalTwistEnergy = (ptsA: readonly Vector3D[], ptsB: readonly Vector3D[]): { bestShift: number; energy: number } => {
    const m = ptsA.length;
    let bestShift = 0;
    let bestEnergy = Infinity;
    for (let shift = 0; shift < m; shift++) {
      let sq = 0;
      for (let k = 0; k < m; k += 2) {
        const p = ptsA[(k + shift) % m];
        const q = ptsB[k];
        const dx = p.x - q.x;
        const dy = p.y - q.y;
        const dz = p.z - q.z;
        sq += dx * dx + dy * dy + dz * dz;
      }
      if (sq < bestEnergy) {
        bestEnergy = sq;
        bestShift = shift;
      }
    }
    return { bestShift, energy: bestEnergy };
  };

  for (let i = 0; i < count; i++) {
    const raw = sampledPts[i];
    const stat = rawStats[i];
    let reverseWinding = false;
    let curNormal = stat.planeNormal;

    if (isClosedLoop) {
      if (i === 0) {
        if (count >= 2 && !isClosedLoft) {
          const prog = subVec(rawStats[1].centroid, stat.centroid);
          if (vecLen(prog) > 1e-6 && dotVec(stat.planeNormal, normalizeVec(prog)) < -0.15) {
            reverseWinding = true;
            curNormal = scaleVec(curNormal, -1);
          }
        }
      } else if (prevPts && prevNormal) {
        const dotN = dotVec(stat.planeNormal, prevNormal);
        const fwdEval = evalTwistEnergy(raw, prevPts);
        const revRaw = raw.slice().reverse();
        const revEval = evalTwistEnergy(revRaw, prevPts);

        if (Math.abs(dotN) > 0.35) {
          // 近似平行或中低角度偏轉截面：法向一致性優先
          reverseWinding = dotN < 0;
        } else {
          // 大角度彎折（>70°）：以 3D 最小扭轉能量決定繞向
          reverseWinding = revEval.energy < fwdEval.energy;
        }
        if (reverseWinding) {
          curNormal = scaleVec(curNormal, -1);
        }
      }
    } else if (prevPts) {
      const dSame = vecDist(raw[0], prevPts[0]) + vecDist(raw[raw.length - 1], prevPts[prevPts.length - 1]);
      const dFlip = vecDist(raw[0], prevPts[prevPts.length - 1]) + vecDist(raw[raw.length - 1], prevPts[0]);
      reverseWinding = dFlip < dSame;
    }

    const orientedPts = reverseWinding ? raw.slice().reverse() : raw.slice();
    const targetSeam =
      anchorPointsPerSection?.[i]?.[0] ?? (isClosedLoop ? prevStartPt : undefined);

    const rebuilt = rebuildWireWithOrientationAndSeam(
      oc,
      sectionWires[i],
      isClosedLoop,
      reverseWinding,
      targetSeam,
      hasCopy2,
      scope
    );

    if (reverseWinding) reversedIndices.push(i);
    if (rebuilt.seamAligned) seamAlignedIndices.push(i);

    // 記錄重建後的實際起點與對齊點列，作為下一截面起縫對齊參考
    const postScope = new OCCTScope();
    try {
      const postSampled = sampleWireUniformByArcLength(oc, rebuilt.wire, 48, isClosedLoop, postScope);
      prevPts = postSampled.points;
      prevStartPt = postSampled.points[0];
    } finally {
      postScope.dispose();
    }
    prevNormal = curNormal;
    outWires.push(rebuilt.wire);
    normals.push(curNormal);
    centroids.push(stat.centroid);
    void orientedPts;
  }

  return {
    wires: outWires,
    reversedIndices,
    seamAlignedIndices,
    normals,
    centroids,
  };
}

function generatePermutations(k: number): number[][] {
  const result: number[][] = [];
  const arr = Array.from({ length: k }, (_, i) => i);
  const permute = (start: number): void => {
    if (start === k) {
      result.push(arr.slice());
      return;
    }
    for (let i = start; i < k; i++) {
      const tmp = arr[start];
      arr[start] = arr[i];
      arr[i] = tmp;
      permute(start + 1);
      arr[i] = arr[start];
      arr[start] = tmp;
    }
  };
  permute(0);
  return result;
}

function minDistanceBetween3DSegments(
  a0: Vector3D,
  a1: Vector3D,
  b0: Vector3D,
  b1: Vector3D
): { dist: number; t: number } {
  // 檢核同步參數 t ∈ [0, 1] 下兩條內孔中心線的最小間距（放樣截面的同步截面空間碰撞）
  const d0 = subVec(a0, b0);
  const dv = subVec(subVec(a1, a0), subVec(b1, b0));
  const denom = dotVec(dv, dv);
  const t = denom > 1e-12 ? Math.max(0, Math.min(1, -dotVec(d0, dv) / denom)) : 0;
  const pA = addVec(a0, scaleVec(subVec(a1, a0), t));
  const pB = addVec(b0, scaleVec(subVec(b1, b0), t));
  return { dist: vecDist(pA, pB), t };
}

export function validateAndPairLoftLoops(
  oc: OpenCascadeInstance,
  sectionOuterWires: readonly TopoDS_Wire[],
  sectionHoleWires: readonly (readonly TopoDS_Wire[])[],
  options: {
    isClosedLoop?: boolean;
    isClosedLoft?: boolean;
    anchorPointsPerSection?: readonly (readonly Vector3D[])[];
    hasCopy2?: boolean;
  },
  scope: OCCTScope
): LoftLoopPairingResult {
  const secCount = sectionOuterWires.length;
  if (secCount === 0) {
    return {
      outerWires: [],
      holeGroups: [],
      holeCount: 0,
      reversedOuterSectionIndices: [],
      seamAlignedOuterSectionIndices: [],
      reversedHoleSectionIndices: [],
    };
  }

  const holeCounts = sectionHoleWires.map((h) => h.length);
  const uniqueCounts = new Set(holeCounts);
  if (uniqueCounts.size > 1) {
    throw new Error(
      `放樣各截面的內孔迴路數量不一致（${holeCounts.join(' / ')}），無法建立內外環配對，請確保所有截面具備相同數量的內孔。`
    );
  }
  const holeCount = holeCounts[0] ?? 0;
  const isClosedLoop = options.isClosedLoop !== false;

  if (holeCount > 0 && !isClosedLoop) {
    throw new Error('開放截面輪廓不支援附帶內孔迴路放樣，請改用封閉截面。');
  }

  const outerNorm = normalizeLoftSectionWires(
    oc,
    sectionOuterWires,
    {
      isClosedLoop,
      isClosedLoft: options.isClosedLoft,
      anchorPointsPerSection: options.anchorPointsPerSection,
      hasCopy2: options.hasCopy2,
    },
    scope
  );

  if (holeCount === 0) {
    return {
      outerWires: outerNorm.wires,
      holeGroups: [],
      holeCount: 0,
      reversedOuterSectionIndices: outerNorm.reversedIndices,
      seamAlignedOuterSectionIndices: outerNorm.seamAlignedIndices,
      reversedHoleSectionIndices: [],
    };
  }

  // 逐截面驗證每個內孔必為閉環、與外環共面、嚴格位於外環內部且互不相交
  interface HoleMeta {
    wire: TopoDS_Wire;
    centroid3D: Vector3D;
    minRadius: number;
    poly2D: Point2DLocal[];
  }
  const sectionHoleMetas: HoleMeta[][] = [];

  const checkScope = new OCCTScope();
  try {
    for (let sIdx = 0; sIdx < secCount; sIdx++) {
      const outerSampled = sampleWireUniformByArcLength(oc, outerNorm.wires[sIdx], 64, true, checkScope);
      const outerStats = computeLoopGeometryStats(outerSampled.points);
      const basis = buildLocalPlaneBasis(outerStats.centroid, outerNorm.normals[sIdx]);
      const outerPoly2D = outerSampled.points.map((p) => projectPointToBasis2D(p, basis));
      const outerArea = polygonArea2D(outerPoly2D);
      let outerMaxR = 0;
      for (const p of outerSampled.points) {
        const r = vecDist(p, outerStats.centroid);
        if (r > outerMaxR) outerMaxR = r;
      }

      const metas: HoleMeta[] = [];
      for (let hIdx = 0; hIdx < holeCount; hIdx++) {
        const hWire = sectionHoleWires[sIdx][hIdx];
        const hChain = orderWireEdgesForSampling(oc, hWire, checkScope);
        if (hChain.length === 0) {
          throw new Error(`截面 #${sIdx + 1} 的內孔 #${hIdx + 1} 不包含有效幾何邊線，無法配對內外環。`);
        }
        const hPerim = hChain.reduce((acc, seg) => acc + seg.length, 0);
        const closureGap = vecDist(hChain[0].start, hChain[hChain.length - 1].end);
        if (hPerim <= 1e-4 || closureGap > 5e-2) {
          throw new Error(
            `截面 #${sIdx + 1} 的內孔 #${hIdx + 1} 非有效閉合線框（首尾間隙 ${closureGap.toFixed(4)} mm），無法配對內外環。`
          );
        }

        const hSampled = sampleWireUniformByArcLength(oc, hWire, 48, true, checkScope);
        const hStats = computeLoopGeometryStats(hSampled.points);
        const coplanarTol = Math.max(0.1, 0.01 * outerMaxR);
        let maxPlaneDev = 0;
        for (const p of hSampled.points) {
          const d = Math.abs(dotVec(subVec(p, outerStats.centroid), basis.normal));
          if (d > maxPlaneDev) maxPlaneDev = d;
        }
        if (maxPlaneDev > coplanarTol) {
          throw new Error(
            `截面 #${sIdx + 1} 的內孔 #${hIdx + 1} 與外環不共面（法向偏離 ${maxPlaneDev.toFixed(3)} mm），無法配對內外環。`
          );
        }

        const holePoly2D = hSampled.points.map((p) => projectPointToBasis2D(p, basis));
        const holeArea = polygonArea2D(holePoly2D);
        if (holeArea <= 1e-6 || holeArea >= outerArea * 0.9999) {
          throw new Error(
            `截面 #${sIdx + 1} 的內孔 #${hIdx + 1} 面積異常或大於外環，無法配對內外環。`
          );
        }

        const holeCentroid2D = projectPointToBasis2D(hStats.centroid, basis);
        if (!isPointInPolygon2D(holeCentroid2D, outerPoly2D)) {
          throw new Error(
            `截面 #${sIdx + 1} 的內孔 #${hIdx + 1} 位於外環外部，無法配對內外環。`
          );
        }
        if (polygonsIntersectOrTouch2D(holePoly2D, outerPoly2D, 1e-3)) {
          throw new Error(
            `截面 #${sIdx + 1} 的內孔 #${hIdx + 1} 與外環相交或重疊，無法配對內外環。`
          );
        }

        for (let prevH = 0; prevH < metas.length; prevH++) {
          if (
            isPointInPolygon2D(holeCentroid2D, metas[prevH].poly2D) ||
            polygonsIntersectOrTouch2D(holePoly2D, metas[prevH].poly2D, 1e-3)
          ) {
            throw new Error(
              `截面 #${sIdx + 1} 的內孔 #${prevH + 1} 與內孔 #${hIdx + 1} 相交、重疊或相互嵌套，無法配對內外環。`
            );
          }
        }

        let minRadius = Infinity;
        for (const p of hSampled.points) {
          const r = vecDist(p, hStats.centroid);
          if (r < minRadius) minRadius = r;
        }
        metas.push({
          wire: hWire,
          centroid3D: hStats.centroid,
          minRadius: Number.isFinite(minRadius) ? minRadius : 0,
          poly2D: holePoly2D,
        });
      }
      sectionHoleMetas.push(metas);
    }
  } finally {
    checkScope.dispose();
  }

  // 跨截面最優無交叉內孔配對
  const alignedPerSection: HoleMeta[][] = [sectionHoleMetas[0].slice()];
  for (let sIdx = 1; sIdx < secCount; sIdx++) {
    const prev = alignedPerSection[sIdx - 1];
    const curr = sectionHoleMetas[sIdx];

    let bestPerm: number[];
    if (holeCount === 1) {
      bestPerm = [0];
    } else if (holeCount <= 8) {
      const perms = generatePermutations(holeCount);
      let bestCost = Infinity;
      let secondCost = Infinity;
      bestPerm = perms[0];
      for (const perm of perms) {
        let cost = 0;
        for (let k = 0; k < holeCount; k++) {
          cost += vecDist(prev[k].centroid3D, curr[perm[k]].centroid3D);
        }
        if (cost < bestCost) {
          secondCost = bestCost;
          bestCost = cost;
          bestPerm = perm;
        } else if (cost < secondCost) {
          secondCost = cost;
        }
      }
      // 若兩種不同內孔配對總位移完全對稱無從區分（例如雙對稱孔旋轉 90°），明確拒絕避免扭轉
      if (
        perms.length > 1 &&
        bestCost > 1e-3 &&
        Math.abs(secondCost - bestCost) <= 1e-4 * bestCost
      ) {
        throw new Error(
          `截面 #${sIdx} 至 #${sIdx + 1} 的多組內孔配對存在完全對稱歧義，無法唯一確定對應關係，已拒絕輸出以防止扭轉。`
        );
      }
    } else {
      // K > 8: 貪婪初值 + 2-opt 消除交叉
      const used = new Uint8Array(holeCount);
      bestPerm = new Array<number>(holeCount);
      for (let k = 0; k < holeCount; k++) {
        let bestC = 0;
        let bestD = Infinity;
        for (let c = 0; c < holeCount; c++) {
          if (used[c]) continue;
          const d = vecDist(prev[k].centroid3D, curr[c].centroid3D);
          if (d < bestD) {
            bestD = d;
            bestC = c;
          }
        }
        used[bestC] = 1;
        bestPerm[k] = bestC;
      }
      let improved = true;
      while (improved) {
        improved = false;
        for (let a = 0; a < holeCount; a++) {
          for (let b = a + 1; b < holeCount; b++) {
            const curCost =
              vecDist(prev[a].centroid3D, curr[bestPerm[a]].centroid3D) +
              vecDist(prev[b].centroid3D, curr[bestPerm[b]].centroid3D);
            const swapCost =
              vecDist(prev[a].centroid3D, curr[bestPerm[b]].centroid3D) +
              vecDist(prev[b].centroid3D, curr[bestPerm[a]].centroid3D);
            if (swapCost + 1e-6 < curCost) {
              const tmp = bestPerm[a];
              bestPerm[a] = bestPerm[b];
              bestPerm[b] = tmp;
              improved = true;
            }
          }
        }
      }
    }

    const matched = bestPerm.map((idx) => curr[idx]);
    // 檢查任兩組內孔放樣通道是否於同步截面間發生碰撞或交叉扭轉
    for (let a = 0; a < holeCount; a++) {
      for (let b = a + 1; b < holeCount; b++) {
        const { dist, t } = minDistanceBetween3DSegments(
          prev[a].centroid3D,
          matched[a].centroid3D,
          prev[b].centroid3D,
          matched[b].centroid3D
        );
        const rA = prev[a].minRadius * (1 - t) + matched[a].minRadius * t;
        const rB = prev[b].minRadius * (1 - t) + matched[b].minRadius * t;
        if (dist < (rA + rB) * 0.85) {
          throw new Error(
            `截面 #${sIdx} 至 #${sIdx + 1} 的內孔 #${a + 1} 與內孔 #${b + 1} 通道發生交叉或碰撞，無法安全配對放樣。`
          );
        }
      }
    }
    alignedPerSection.push(matched);
  }

  // 對每組配對後的內孔群統一執行方向與起縫對齊
  const holeGroups: TopoDS_Wire[][] = [];
  const reversedHoleSectionIndices: number[][] = [];
  for (let k = 0; k < holeCount; k++) {
    const rawGroup = alignedPerSection.map((row) => row[k].wire);
    const normGroup = normalizeLoftSectionWires(
      oc,
      rawGroup,
      {
        isClosedLoop: true,
        isClosedLoft: options.isClosedLoft,
        hasCopy2: options.hasCopy2,
      },
      scope
    );
    holeGroups.push(normGroup.wires);
    reversedHoleSectionIndices.push(normGroup.reversedIndices);
  }

  return {
    outerWires: outerNorm.wires,
    holeGroups,
    holeCount,
    reversedOuterSectionIndices: outerNorm.reversedIndices,
    seamAlignedOuterSectionIndices: outerNorm.seamAlignedIndices,
    reversedHoleSectionIndices,
  };
}

function buildFilteredLateralEvaluationShape(
  oc: OpenCascadeInstance,
  resultShape: TopoDS_Shape,
  excludePlanarCaps: readonly { origin: Vector3D; normal: Vector3D }[] | undefined,
  scope: OCCTScope
): TopoDS_Shape {
  if (!excludePlanarCaps || excludePlanarCaps.length === 0) {
    return resultShape;
  }
  const inner = new OCCTScope();
  try {
    ensureCompoundConstructors(oc);
    const faces: TopoDS_Face[] = [];
    const fExp = inner.track(
      new oc.TopExp_Explorer_2(
        resultShape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (fExp.More()) {
      const f = inner.track(oc.TopoDS.Face_1(inner.track(fExp.Current())));
      let isCap = false;
      const surf = inner.track(new oc.BRepAdaptor_Surface_2(f, true));
      if (getNumericEnum(surf.GetType()) === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Plane)) {
        const pln = inner.track(surf.Plane());
        const ax = inner.track(pln.Axis());
        const loc = inner.track(ax.Location());
        const dir = inner.track(ax.Direction());
        const fOrig: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
        const fNorm = normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() });
        for (const cap of excludePlanarCaps) {
          const capNorm = normalizeVec(cap.normal);
          if (Math.abs(dotVec(fNorm, capNorm)) > 0.999) {
            const planeDist = Math.abs(dotVec(subVec(fOrig, cap.origin), capNorm));
            if (planeDist <= 2e-2) {
              isCap = true;
              break;
            }
          }
        }
      }
      if (!isCap) {
        faces.push(scope.track(oc.TopoDS.Face_1(copyShapeClean(oc, f, typeof oc.BRepBuilderAPI_Copy_2 === 'function', inner))));
      }
      fExp.Next();
    }
    if (faces.length === 0) {
      return resultShape;
    }
    const comp = combineShapesIntoCompound(oc, faces, inner);
    return scope.track(comp);
  } finally {
    inner.dispose();
  }
}

export function verifyGuideCurvesFullLengthResidual(
  oc: OpenCascadeInstance,
  resultShape: TopoDS_Shape,
  guideWires: readonly TopoDS_Wire[],
  guideSectionT: readonly (readonly number[])[] | undefined,
  thresholdMm: number,
  scope: OCCTScope,
  options?: {
    excludePlanarCaps?: readonly { origin: Vector3D; normal: Vector3D }[];
    targetShapeOverride?: TopoDS_Shape;
  }
): GuideFullLengthResidualReport {
  void scope;
  const safeThreshold = Math.max(1e-6, thresholdMm);
  if (guideWires.length === 0) {
    return {
      thresholdMm: safeThreshold,
      overallStatus: 'PASSED',
      maxResidualMm: 0,
      guides: [],
    };
  }

  const evalScope = new OCCTScope();
  try {
    const targetEvalShape =
      options?.targetShapeOverride ??
      buildFilteredLateralEvaluationShape(oc, resultShape, options?.excludePlanarCaps, evalScope);

    const entries: GuideResidualReportEntry[] = [];
    let overallMaxResidual = 0;
    let hasIncomplete = false;
    let hasFailed = false;

    for (let gIdx = 0; gIdx < guideWires.length; gIdx++) {
      let maxResidual = 0;
      let worstParamT = 0;
      let worstSegmentIndex = 0;
      let worstPoint: Vector3D = { x: 0, y: 0, z: 0 };
      let totalSampleCount = 0;

      const gScope = new OCCTScope();
      try {
        const chain = orderWireEdgesForSampling(oc, guideWires[gIdx], gScope);
        if (chain.length === 0) {
          throw new Error(`導引線 #${gIdx + 1} 不包含任何有效邊線，無法量測全長殘差。`);
        }
        const totalLength = Math.max(
          1e-9,
          chain.reduce((acc, seg) => acc + seg.length, 0)
        );

        const rawSecTs = guideSectionT?.[gIdx];
        const segTs =
          rawSecTs && rawSecTs.length >= 2 ? rawSecTs.slice() : [0, 1];
        // 若導引線穿刺首尾極接近 0 或 1，強制納入精確端點
        if (segTs[0] > 0 && segTs[0] <= 1e-3) segTs[0] = 0;
        if (segTs[0] < 1 && 1 - segTs[0] <= 1e-3) segTs[0] = 1;
        const lastIdx = segTs.length - 1;
        if (segTs[lastIdx] > 0 && segTs[lastIdx] <= 1e-3) segTs[lastIdx] = 0;
        if (segTs[lastIdx] < 1 && 1 - segTs[lastIdx] <= 1e-3) segTs[lastIdx] = 1;

        for (let segIdx = 0; segIdx < segTs.length - 1; segIdx++) {
          const tA = segTs[segIdx];
          const tB = segTs[segIdx + 1];

          // 1) 建立基礎取樣（必含兩端截面穿刺點與中段 8 等分加密點）
          const baseDivs = 8;
          const tList: number[] = [];
          for (let k = 0; k <= baseDivs; k++) {
            tList.push(tA + ((tB - tA) * k) / baseDivs);
          }

          // 2) 曲率自適應加密：弦高偏離 > 0.02 mm 自動遞迴細分（最多 2 層，每段上限 25 點）
          const adaptiveTs: number[] = [tList[0]];
          const subdivide = (u0: number, p0: Vector3D, u1: number, p1: Vector3D, depth: number): void => {
            if (depth >= 2 || adaptiveTs.length >= 24) {
              adaptiveTs.push(u1);
              return;
            }
            const uMid = 0.5 * (u0 + u1);
            const pMid = evaluateOrderedWireChainAtS(oc, chain, totalLength, uMid, gScope);
            const chordMid = scaleVec(addVec(p0, p1), 0.5);
            if (vecDist(pMid, chordMid) > 0.02) {
              subdivide(u0, p0, uMid, pMid, depth + 1);
              subdivide(uMid, pMid, u1, p1, depth + 1);
            } else {
              adaptiveTs.push(u1);
            }
          };

          let prevU = tList[0];
          let prevP = evaluateOrderedWireChainAtS(oc, chain, totalLength, prevU, gScope);
          for (let k = 1; k < tList.length; k++) {
            const curU = tList[k];
            const curP = evaluateOrderedWireChainAtS(oc, chain, totalLength, curU, gScope);
            subdivide(prevU, prevP, curU, curP, 0);
            prevU = curU;
            prevP = curP;
          }

          // 3) 逐點量測至實際成品對應面之精確距離
          const segDists: number[] = new Array(adaptiveTs.length);
          let segWorstIdx = 0;
          let segWorstDist = -1;

          for (let i = 0; i < adaptiveTs.length; i++) {
            const u = adaptiveTs[i];
            const pt = evaluateOrderedWireChainAtS(oc, chain, totalLength, u, gScope);
            const dist = measurePointToShapeDistance(oc, pt, targetEvalShape, gScope);
            segDists[i] = dist;
            totalSampleCount++;
            if (dist > segWorstDist) {
              segWorstDist = dist;
              segWorstIdx = i;
            }
            if (dist >= maxResidual) {
              maxResidual = dist;
              worstParamT = u;
              worstSegmentIndex = segIdx;
              worstPoint = pt;
            }
          }

          // 4) 峰值局部自適應加密：圍繞該段最大殘差點左右再加密 4 點精確鎖定真實峰值
          if (segWorstDist > 0.002) {
            const refineTs: number[] = [];
            if (segWorstIdx > 0) {
              const uL = adaptiveTs[segWorstIdx - 1];
              const uC = adaptiveTs[segWorstIdx];
              refineTs.push(uL + (uC - uL) / 3, uL + (2 * (uC - uL)) / 3);
            }
            if (segWorstIdx + 1 < adaptiveTs.length) {
              const uC = adaptiveTs[segWorstIdx];
              const uR = adaptiveTs[segWorstIdx + 1];
              refineTs.push(uC + (uR - uC) / 3, uC + (2 * (uR - uC)) / 3);
            }
            for (const u of refineTs) {
              const pt = evaluateOrderedWireChainAtS(oc, chain, totalLength, u, gScope);
              const dist = measurePointToShapeDistance(oc, pt, targetEvalShape, gScope);
              totalSampleCount++;
              if (dist > maxResidual) {
                maxResidual = dist;
                worstParamT = u;
                worstSegmentIndex = segIdx;
                worstPoint = pt;
              }
            }
          }
        }

        const status = maxResidual >= safeThreshold ? 'FAILED' : 'PASSED';
        if (status === 'FAILED') hasFailed = true;
        if (maxResidual > overallMaxResidual) overallMaxResidual = maxResidual;
        entries.push({
          guideIndex: gIdx,
          maxResidualMm: maxResidual,
          worstParamT,
          worstSegmentIndex,
          worstPoint,
          sampleCount: totalSampleCount,
          status,
        });
      } catch (err) {
        hasIncomplete = true;
        const msg = err instanceof Error ? err.message : String(err);
        entries.push({
          guideIndex: gIdx,
          maxResidualMm: Number.isFinite(maxResidual) ? maxResidual : Infinity,
          worstParamT,
          worstSegmentIndex,
          worstPoint,
          sampleCount: totalSampleCount,
          status: 'INCOMPLETE',
          errorMessage: msg,
        });
      } finally {
        gScope.dispose();
      }
    }

    const overallStatus = hasIncomplete ? 'INCOMPLETE' : hasFailed ? 'FAILED' : 'PASSED';
    return {
      thresholdMm: safeThreshold,
      overallStatus,
      maxResidualMm: overallMaxResidual,
      guides: entries,
    };
  } finally {
    evalScope.dispose();
  }
}

export function verifyHollowLoftNoSealedHoles(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  holeGroups: readonly (readonly TopoDS_Wire[])[],
  scope: OCCTScope,
  centerlineDisplacement?: (segIdx: number, t: number) => Vector3D
): void {
  void scope;
  if (holeGroups.length === 0) return;
  if (typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' || !oc.TopAbs_State) {
    return;
  }

  const inner = new OCCTScope();
  try {
    const classifier = inner.track(new oc.BRepClass3d_SolidClassifier_2(solidShape));
    const inVal = getOcctEnumToken(oc.TopAbs_State.TopAbs_IN);

    for (let hIdx = 0; hIdx < holeGroups.length; hIdx++) {
      const group = holeGroups[hIdx];
      if (group.length < 2) continue;
      const centroids: Vector3D[] = group.map((w) => {
        const s = sampleWireUniformByArcLength(oc, w, 32, true, inner);
        return computeLoopGeometryStats(s.points).centroid;
      });

      for (let sIdx = 0; sIdx < centroids.length - 1; sIdx++) {
        const cA = centroids[sIdx];
        const cB = centroids[sIdx + 1];
        for (const t of [0.05, 0.5, 0.95]) {
          const baseProbe = addVec(scaleVec(cA, 1 - t), scaleVec(cB, t));
          const disp = centerlineDisplacement ? centerlineDisplacement(sIdx, t) : { x: 0, y: 0, z: 0 };
          const probe = addVec(baseProbe, disp);
          const gpPnt = inner.track(new oc.gp_Pnt_3(probe.x, probe.y, probe.z));
          classifier.Perform(gpPnt, 1e-6);
          if (getOcctEnumToken(classifier.State()) === inVal) {
            throw new Error(
              `放樣內孔 #${hIdx + 1} 在第 ${sIdx + 1} 段（t=${t.toFixed(2)}）發生封孔或內芯未貫穿，禁止靜默封孔輸出。`
            );
          }
        }
      }
    }
  } finally {
    inner.dispose();
  }
}
