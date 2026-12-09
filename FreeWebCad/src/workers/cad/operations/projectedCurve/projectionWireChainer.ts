/**
 * 投影曲線拓撲邊線鏈接、採樣與法向輔助脊線建構
 * File: FreeWebCad/src/workers/cad/operations/projectedCurve/projectionWireChainer.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../../types/occ';
import {
  addVec,
  dotVec,
  normalizeVec,
  scaleVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import {
  type ChainedWireResult,
  isShapeReversed,
  vecDist,
  buildBSplineWireFrom3DPoints,
} from './projectionMathSolver';
import type { Vector3D } from '../../../../types/math';
import { type SurfaceClosestPointResult, isWireShape, projectPointOntoSurfaceBFGSLM } from './projectionMathSolver';

interface EdgeChainMeta {
  edge: TopoDS_Edge;
  start: Vector3D;
  end: Vector3D;
  startTan: Vector3D;
  endTan: Vector3D;
  length: number;
}

function extractEdgeChainMeta(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): EdgeChainMeta | null {
  if (oc.BRepLib && typeof oc.BRepLib.BuildCurve3d === 'function') {
    try {
      oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30);
    } catch {
      // ignore if curve already exists
    }
  }

  const gprops = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(edge, gprops, false, false);
  const length = Math.abs(gprops.Mass());
  if (!Number.isFinite(length) || length < 1e-6) {
    return null;
  }

  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const uFirst = adaptor.FirstParameter();
  const uLast = adaptor.LastParameter();

  let p1: Vector3D;
  let p2: Vector3D;
  let v1: Vector3D;
  let v2: Vector3D;

  if (typeof adaptor.D1 === 'function') {
    const gpP1 = scope.track(new oc.gp_Pnt_1());
    const gpV1 = scope.track(new oc.gp_Vec_1());
    adaptor.D1(uFirst, gpP1, gpV1);
    p1 = { x: gpP1.X(), y: gpP1.Y(), z: gpP1.Z() };
    v1 = normalizeVec({ x: gpV1.X(), y: gpV1.Y(), z: gpV1.Z() });

    const gpP2 = scope.track(new oc.gp_Pnt_1());
    const gpV2 = scope.track(new oc.gp_Vec_1());
    adaptor.D1(uLast, gpP2, gpV2);
    p2 = { x: gpP2.X(), y: gpP2.Y(), z: gpP2.Z() };
    v2 = normalizeVec({ x: gpV2.X(), y: gpV2.Y(), z: gpV2.Z() });
  } else {
    const gpP1 = scope.track(adaptor.Value(uFirst));
    const gpP2 = scope.track(adaptor.Value(uLast));
    p1 = { x: gpP1.X(), y: gpP1.Y(), z: gpP1.Z() };
    p2 = { x: gpP2.X(), y: gpP2.Y(), z: gpP2.Z() };
    const du = Math.max(1e-6, (uLast - uFirst) * 1e-3);
    const gpN1 = scope.track(adaptor.Value(uFirst + du));
    const gpN2 = scope.track(adaptor.Value(uLast - du));
    v1 = normalizeVec(subVec({ x: gpN1.X(), y: gpN1.Y(), z: gpN1.Z() }, p1));
    v2 = normalizeVec(subVec(p2, { x: gpN2.X(), y: gpN2.Y(), z: gpN2.Z() }));
  }

  // 嚴格處理 TopAbs_REVERSED 拓撲方向
  if (isShapeReversed(oc, edge)) {
    return {
      edge,
      start: p2,
      end: p1,
      startTan: scaleVec(v2, -1),
      endTan: scaleVec(v1, -1),
      length,
    };
  }

  return {
    edge,
    start: p1,
    end: p2,
    startTan: v1,
    endTan: v2,
    length,
  };
}

/**
 * 5. 兩階段無序斷邊拓撲鏈接器
 */
export function chainEdgesToWires(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope,
  options?: {
    strictTolerance?: number;
    relaxTolerance?: number;
    preserveDirectionHint?: Vector3D;
  }
): ChainedWireResult {
  const strictTol = Math.max(1e-6, options?.strictTolerance ?? 1e-4);
  const relaxTol = Math.max(strictTol, options?.relaxTolerance ?? 1e-3);

  const items: EdgeChainMeta[] = [];
  for (const edge of edges) {
    const meta = extractEdgeChainMeta(oc, edge, scope);
    if (meta) items.push(meta);
  }

  if (items.length === 0) {
    throw new Error('chainEdgesToWires: 沒有可供鏈接的有效非零長度邊線。');
  }

  const used = new Array<boolean>(items.length).fill(false);
  interface ChainNode {
    idx: number;
    flip: boolean;
    start: Vector3D;
    end: Vector3D;
    startTan: Vector3D;
    endTan: Vector3D;
  }

  const pickBestNext = (
    anchorPt: Vector3D,
    anchorTan: Vector3D,
    extendForward: boolean
  ): { idx: number; flip: boolean; gap: number; isStrict: boolean } | null => {
    const findWithin = (
      tol: number
    ): { idx: number; flip: boolean; gap: number; dotScore: number } | null => {
      let best: { idx: number; flip: boolean; gap: number; dotScore: number } | null = null;
      for (let i = 0; i < items.length; i++) {
        if (used[i]) continue;
        const m = items[i];
        const dStart = vecDist(anchorPt, m.start);
        const dEnd = vecDist(anchorPt, m.end);

        const tryCand = (matchStart: boolean, gap: number) => {
          if (gap > tol) return;
          const flip = extendForward ? !matchStart : matchStart;
          const candTan = extendForward
            ? flip
              ? scaleVec(m.endTan, -1)
              : m.startTan
            : flip
              ? scaleVec(m.startTan, -1)
              : m.endTan;
          const dotScore = dotVec(anchorTan, candTan);
          if (
            !best ||
            dotScore > best.dotScore + 1e-4 ||
            (Math.abs(dotScore - best.dotScore) <= 1e-4 && gap < best.gap)
          ) {
            best = { idx: i, flip, gap, dotScore };
          }
        };

        tryCand(true, dStart);
        tryCand(false, dEnd);
      }
      return best;
    };

    const strictHit = findWithin(strictTol);
    if (strictHit) {
      return { ...strictHit, isStrict: true };
    }
    const relaxHit = findWithin(relaxTol);
    if (relaxHit) {
      return { ...relaxHit, isStrict: false };
    }
    return null;
  };

  const chains: ChainNode[][] = [];

  for (let seed = 0; seed < items.length; seed++) {
    if (used[seed]) continue;
    used[seed] = true;
    const s = items[seed];
    const chain: ChainNode[] = [
      {
        idx: seed,
        flip: false,
        start: s.start,
        end: s.end,
        startTan: s.startTan,
        endTan: s.endTan,
      },
    ];

    // 向後延伸
    while (true) {
      const tail = chain[chain.length - 1];
      if (vecDist(tail.end, chain[0].start) <= strictTol && chain.length > 0) {
        break;
      }
      const next = pickBestNext(tail.end, tail.endTan, true);
      if (!next) break;
      used[next.idx] = true;
      const m = items[next.idx];
      chain.push({
        idx: next.idx,
        flip: next.flip,
        start: next.flip ? m.end : m.start,
        end: next.flip ? m.start : m.end,
        startTan: next.flip ? scaleVec(m.endTan, -1) : m.startTan,
        endTan: next.flip ? scaleVec(m.startTan, -1) : m.endTan,
      });
    }

    // 向前延伸
    while (true) {
      const head = chain[0];
      const tail = chain[chain.length - 1];
      if (vecDist(tail.end, head.start) <= strictTol && chain.length > 0) {
        break;
      }
      const prev = pickBestNext(head.start, head.startTan, false);
      if (!prev) break;
      used[prev.idx] = true;
      const m = items[prev.idx];
      chain.unshift({
        idx: prev.idx,
        flip: prev.flip,
        start: prev.flip ? m.end : m.start,
        end: prev.flip ? m.start : m.end,
        startTan: prev.flip ? scaleVec(m.endTan, -1) : m.startTan,
        endTan: prev.flip ? scaleVec(m.startTan, -1) : m.endTan,
      });
    }

    chains.push(chain);
  }

  const wires: TopoDS_Wire[] = [];
  const edgeCounts: number[] = [];
  const closedFlags: boolean[] = [];
  let bridgedGapCount = 0;

  for (const chain of chains) {
    const startPt = chain[0].start;
    const endPt = chain[chain.length - 1].end;
    const isClosed = vecDist(startPt, endPt) <= relaxTol;

    let orderedChain = chain;
    if (!isClosed && options?.preserveDirectionHint) {
      const chainVec = subVec(endPt, startPt);
      if (dotVec(chainVec, options.preserveDirectionHint) < 0) {
        orderedChain = [...chain].reverse().map((node) => ({
          ...node,
          flip: !node.flip,
          start: node.end,
          end: node.start,
          startTan: scaleVec(node.endTan, -1),
          endTan: scaleVec(node.startTan, -1),
        }));
      }
    }

    const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    let localEdgeCount = 0;

    for (let k = 0; k < orderedChain.length; k++) {
      if (k > 0) {
        const gap = vecDist(orderedChain[k - 1].end, orderedChain[k].start);
        if (gap > 1e-5 && gap <= relaxTol) {
          const pA = scope.track(
            new oc.gp_Pnt_3(
              orderedChain[k - 1].end.x,
              orderedChain[k - 1].end.y,
              orderedChain[k - 1].end.z
            )
          );
          const pB = scope.track(
            new oc.gp_Pnt_3(
              orderedChain[k].start.x,
              orderedChain[k].start.y,
              orderedChain[k].start.z
            )
          );
          const mkBridge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(pA, pB));
          if (mkBridge.IsDone()) {
            mkWire.Add_1(scope.track(mkBridge.Edge()));
            localEdgeCount++;
            bridgedGapCount++;
          }
        }
      }

      const rawEdge = items[orderedChain[k].idx].edge;
      if (orderedChain[k].flip && typeof rawEdge.Reversed === 'function') {
        const revShape = scope.track(rawEdge.Reversed());
        const revEdge = scope.track(oc.TopoDS.Edge_1(revShape));
        mkWire.Add_1(revEdge);
      } else {
        mkWire.Add_1(rawEdge);
      }
      localEdgeCount++;
    }

    // 若幾何近乎閉合但存在微小縫隙 (> 1e-5, <= relaxTol)，補一段橋接邊封口
    if (isClosed) {
      const closeGap = vecDist(
        orderedChain[orderedChain.length - 1].end,
        orderedChain[0].start
      );
      if (closeGap > 1e-5 && closeGap <= relaxTol) {
        const pA = scope.track(
          new oc.gp_Pnt_3(
            orderedChain[orderedChain.length - 1].end.x,
            orderedChain[orderedChain.length - 1].end.y,
            orderedChain[orderedChain.length - 1].end.z
          )
        );
        const pB = scope.track(
          new oc.gp_Pnt_3(
            orderedChain[0].start.x,
            orderedChain[0].start.y,
            orderedChain[0].start.z
          )
        );
        const mkBridge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(pA, pB));
        if (mkBridge.IsDone()) {
          mkWire.Add_1(scope.track(mkBridge.Edge()));
          localEdgeCount++;
          bridgedGapCount++;
        }
      }
    }

    if (!mkWire.IsDone()) {
      throw new Error('chainEdgesToWires: BRepBuilderAPI_MakeWire 串接交線邊失敗。');
    }
    const wire = mkWire.Wire(); // untracked 回傳給呼叫者
    wires.push(wire);
    edgeCounts.push(localEdgeCount);
    closedFlags.push(isClosed);
  }

  return {
    wires,
    edgeCounts,
    closedFlags,
    bridgedGapCount,
  };
}

export function collectOrderedWirePoints(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  minSamples: number,
  scope: OCCTScope
): Vector3D[] {
  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      wire,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    edges.push(scope.track(oc.TopoDS.Edge_1(cur)));
    exp.Next();
  }
  if (edges.length === 0) return [];

  const stepsPerEdge = Math.max(8, Math.ceil(minSamples / edges.length));
  const points: Vector3D[] = [];

  for (let eIdx = 0; eIdx < edges.length; eIdx++) {
    const edge = edges[eIdx];
    if (oc.BRepLib && typeof oc.BRepLib.BuildCurve3d === 'function') {
      try {
        oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30);
      } catch {
        // ignore
      }
    }
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const uMin = adaptor.FirstParameter();
    const uMax = adaptor.LastParameter();
    const reversed = isShapeReversed(oc, edge);

    const startStep = eIdx === 0 ? 0 : 1;
    for (let i = startStep; i <= stepsPerEdge; i++) {
      const t = i / stepsPerEdge;
      const u = reversed
        ? uMax - (uMax - uMin) * t
        : uMin + (uMax - uMin) * t;
      const pnt = scope.track(adaptor.Value(u));
      points.push({ x: pnt.X(), y: pnt.Y(), z: pnt.Z() });
    }
  }

  return points;
}

/**
 * 7. 對投影曲線（TopoDS_Wire 或 TopoDS_Compound）取樣離散 3D 座標
 */
export function sampleProjectedCurvePoints(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  minSamplesPerWire: number,
  scope: OCCTScope
): Vector3D[] {
  if (!shape || shape.IsNull()) return [];

  if (isWireShape(oc, shape)) {
    const w = scope.track(oc.TopoDS.Wire_1(shape));
    return collectOrderedWirePoints(oc, w, minSamplesPerWire, scope);
  }

  const allPts: Vector3D[] = [];
  const wireExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_WIRE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  let hasWires = false;
  while (wireExp.More()) {
    hasWires = true;
    const cur = scope.track(wireExp.Current());
    const w = scope.track(oc.TopoDS.Wire_1(cur));
    const pts = collectOrderedWirePoints(oc, w, minSamplesPerWire, scope);
    for (const p of pts) allPts.push(p);
    wireExp.Next();
  }

  if (!hasWires) {
    const edgeExp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (edgeExp.More()) {
      const cur = scope.track(edgeExp.Current());
      const e = scope.track(oc.TopoDS.Edge_1(cur));
      const ad = scope.track(new oc.BRepAdaptor_Curve_2(e));
      const u0 = ad.FirstParameter();
      const u1 = ad.LastParameter();
      const steps = Math.max(8, minSamplesPerWire);
      for (let i = 0; i <= steps; i++) {
        const u = u0 + ((u1 - u0) * i) / steps;
        const p = scope.track(ad.Value(u));
        allPts.push({ x: p.X(), y: p.Y(), z: p.Z() });
      }
      edgeExp.Next();
    }
  }

  return allPts;
}

/**
 * 6. 下游「沿目標曲面法向無扭轉掃掠」輔助脊線生成器（回傳 untracked TopoDS_Wire）
 */
export function buildSurfaceNormalAuxSpineWire(
  oc: OpenCascadeInstance,
  spineWire: TopoDS_Wire,
  targetFaces: TopoDS_Face[],
  _scope: OCCTScope,
  options?: {
    offsetMm?: number;
    sampleCount?: number;
  }
): TopoDS_Wire {
  if (targetFaces.length === 0) {
    throw new Error('buildSurfaceNormalAuxSpineWire: 缺少目標參考面。');
  }

  const offsetMm = options?.offsetMm ?? 1.0;
  const sampleCount = Math.max(12, options?.sampleCount ?? 48);

  const internalScope = new OCCTScope();
  try {
    const spinePts = collectOrderedWirePoints(oc, spineWire, sampleCount, internalScope);
    if (spinePts.length < 2) {
      throw new Error('buildSurfaceNormalAuxSpineWire: 脊線線框有效取樣點不足。');
    }

    const prevUVByFace = new Map<number, { u: number; v: number }>();
    const auxPts: Vector3D[] = [];
    let prevNormal: Vector3D | null = null;

    for (const p of spinePts) {
      let bestRes: SurfaceClosestPointResult | null = null;
      let bestFaceIdx = 0;

      for (let fIdx = 0; fIdx < targetFaces.length; fIdx++) {
        const res = projectPointOntoSurfaceBFGSLM(oc, targetFaces[fIdx], p, {
          prevUV: prevUVByFace.get(fIdx),
        });
        prevUVByFace.set(fIdx, { u: res.u, v: res.v });
        if (
          !bestRes ||
          (res.onFace && !bestRes.onFace && res.distance <= bestRes.distance + 1e-2) ||
          res.distance < bestRes.distance
        ) {
          bestRes = res;
          bestFaceIdx = fIdx;
        }
      }

      void bestFaceIdx;
      let n = bestRes ? bestRes.normal : { x: 0, y: 0, z: 1 };
      if (prevNormal && dotVec(n, prevNormal) < 0) {
        n = scaleVec(n, -1);
      }
      prevNormal = n;
      auxPts.push(addVec(p, scaleVec(n, offsetMm)));
    }

    // 濾除重複鄰近點（保留起終點）
    const deduped: Vector3D[] = [auxPts[0]];
    for (let i = 1; i + 1 < auxPts.length; i++) {
      if (vecDist(auxPts[i], deduped[deduped.length - 1]) >= 1e-4) {
        deduped.push(auxPts[i]);
      }
    }
    const lastAux = auxPts[auxPts.length - 1];
    if (deduped.length === 1 || vecDist(lastAux, deduped[deduped.length - 1]) >= 1e-4) {
      deduped.push(lastAux);
    } else if (deduped.length > 1) {
      deduped[deduped.length - 1] = lastAux;
    }

    const untrackedScope = new OCCTScope();
    try {
      const auxWire = buildBSplineWireFrom3DPoints(oc, deduped, untrackedScope);
      untrackedScope.untrack(auxWire);
      return auxWire;
    } finally {
      untrackedScope.dispose();
    }
  } finally {
    internalScope.dispose();
  }
}
