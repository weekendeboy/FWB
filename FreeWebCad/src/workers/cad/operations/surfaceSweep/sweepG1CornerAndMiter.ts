/**
 * 掃出曲面 G1 圓角化脊線、斜接分段掃出與縫合定向
 * File: FreeWebCad/src/workers/cad/operations/surfaceSweep/sweepG1CornerAndMiter.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Wire,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Vertex,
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
import { OCCTScope } from '../../OCCTScope';
import {
  createBRepBuilder,
  createProgressRange,
  createTopoDSCompound,
  createUnifySameDomain,
} from '../../occtCompat';
import { ensureCompoundConstructors } from '../makeTransform';
import {
  type SweepFrame,
  getNumericEnum,
  isShapeReversed,
  vecDist,
  resolveSurfaceSweepRuntimeApis,
  computeDoubleReflectionRMF,
} from './sweepFrameAndGuideMath';
import { buildBSplineWireFromPoints } from './sweepBSplineSection';
import type { OpenCascadeInstance } from '../../../../types/occ';
import { type RMFSequenceResult, readEdgeGeomMeta } from './sweepFrameAndGuideMath';

export function buildCornerRoundedG1Spine(
  oc: OpenCascadeInstance,
  orderedEdges: readonly TopoDS_Edge[],
  filletRadius: number,
  scope: OCCTScope
): TopoDS_Wire {
  if (orderedEdges.length <= 1 || filletRadius <= 1e-5) {
    const mk = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    for (const e of orderedEdges) mk.Add_1(e);
    return scope.track(mk.Wire());
  }

  const metas = orderedEdges.map((e) => readEdgeGeomMeta(oc, e, scope)!);
  const nEdges = metas.length;

  // 計算每個頂點 i (介於 edge[i] 末端與 edge[i+1] 起點) 的裁剪距離 trimDist[i]
  const trimStart = new Array<number>(nEdges).fill(0);
  const trimEnd = new Array<number>(nEdges).fill(0);

  interface CornerArcSpec {
    pA: Vector3D;
    pMid: Vector3D;
    pB: Vector3D;
  }
  const cornerArcs: Array<CornerArcSpec | null> = new Array(nEdges - 1).fill(null);

  for (let i = 0; i + 1 < nEdges; i++) {
    const mA = metas[i];
    const mB = metas[i + 1];
    const tOut = mA.endTan;
    const tIn = mB.startTan;
    const dot = Math.max(-1, Math.min(1, dotVec(tOut, tIn)));
    const alpha = Math.acos(dot);
    if (alpha <= (2 * Math.PI) / 180 || Math.PI - alpha <= 1e-4) {
      continue;
    }

    const rawTrim = filletRadius * Math.tan(0.5 * alpha);
    const maxAllowed = 0.45 * Math.min(mA.length, mB.length);
    const trim = Math.min(rawTrim, maxAllowed);
    const effRadius = trim / Math.max(1e-9, Math.tan(0.5 * alpha));

    trimEnd[i] = trim;
    trimStart[i + 1] = trim;

    // 估算裁剪點 P_a 與 P_b 與圓弧中點 P_mid
    const pA = addVec(mA.end, scaleVec(tOut, -trim));
    const pB = addVec(mB.start, scaleVec(tIn, trim));

    const vOut = scaleVec(tOut, -1);
    const vIn = tIn;
    const bisector = normalizeVec(addVec(vOut, vIn));
    const distVC = effRadius / Math.max(1e-6, Math.cos(0.5 * alpha));
    const center = addVec(mA.end, scaleVec(bisector, distVC));
    const pMid = addVec(center, scaleVec(bisector, -effRadius));

    cornerArcs[i] = { pA, pMid, pB };
  }

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < nEdges; i++) {
    const m = metas[i];
    if (trimStart[i] <= 1e-6 && trimEnd[i] <= 1e-6) {
      mkWire.Add_1(m.edge);
    } else {
      const ad = scope.track(new oc.BRepAdaptor_Curve_2(m.edge));
      const u0 = ad.FirstParameter();
      const u1 = ad.LastParameter();
      const frac0 = trimStart[i] / Math.max(1e-9, m.length);
      const frac1 = 1 - trimEnd[i] / Math.max(1e-9, m.length);
      if (frac1 - frac0 > 1e-5) {
        const rev = isShapeReversed(oc, m.edge);
        const curveType = typeof ad.GetType === 'function' ? getNumericEnum(ad.GetType()) : -1;
        const lineType = getNumericEnum(oc.GeomAbs_CurveType?.GeomAbs_Line);

        if (curveType === lineType) {
          const s0 = frac0;
          const s1 = frac1;
          const uA = rev ? u1 - (u1 - u0) * s0 : u0 + (u1 - u0) * s0;
          const uB = rev ? u1 - (u1 - u0) * s1 : u0 + (u1 - u0) * s1;
          const gpA0 = scope.track(ad.Value(uA));
          const gpB0 = scope.track(ad.Value(uB));
          const p0Vec =
            i > 0 && cornerArcs[i - 1]
              ? cornerArcs[i - 1]!.pB
              : { x: gpA0.X(), y: gpA0.Y(), z: gpA0.Z() };
          const p1Vec =
            i < nEdges - 1 && cornerArcs[i]
              ? cornerArcs[i]!.pA
              : { x: gpB0.X(), y: gpB0.Y(), z: gpB0.Z() };
          const gpLine0 = scope.track(new oc.gp_Pnt_3(p0Vec.x, p0Vec.y, p0Vec.z));
          const gpLine1 = scope.track(new oc.gp_Pnt_3(p1Vec.x, p1Vec.y, p1Vec.z));
          const mkLine = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(gpLine0, gpLine1));
          mkWire.Add_1(scope.track(mkLine.Edge()));
        } else {
          const segPts: Vector3D[] = [];
          const samples = 16;
          for (let k = 0; k <= samples; k++) {
            const s = frac0 + ((frac1 - frac0) * k) / samples;
            const u = rev ? u1 - (u1 - u0) * s : u0 + (u1 - u0) * s;
            const gp = scope.track(ad.Value(u));
            segPts.push({ x: gp.X(), y: gp.Y(), z: gp.Z() });
          }
          // 對直線/曲線邊端點精確對齊解析裁剪點，確保與圓弧端點無縫銜接
          if (i > 0 && cornerArcs[i - 1]) segPts[0] = cornerArcs[i - 1]!.pB;
          if (i < nEdges - 1 && cornerArcs[i]) segPts[segPts.length - 1] = cornerArcs[i]!.pA;
          const trimmedWire = buildBSplineWireFromPoints(oc, segPts, false, scope);
          const eExp = scope.track(
            new oc.TopExp_Explorer_2(
              trimmedWire,
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (eExp.More()) {
            const ce = scope.track(eExp.Current());
            mkWire.Add_1(scope.track(oc.TopoDS.Edge_1(ce)));
            eExp.Next();
          }
        }
      }
    }

    const arc = i < cornerArcs.length ? cornerArcs[i] : null;
    if (arc) {
      const gpA = scope.track(new oc.gp_Pnt_3(arc.pA.x, arc.pA.y, arc.pA.z));
      const gpM = scope.track(new oc.gp_Pnt_3(arc.pMid.x, arc.pMid.y, arc.pMid.z));
      const gpB = scope.track(new oc.gp_Pnt_3(arc.pB.x, arc.pB.y, arc.pB.z));
      const mkArc = scope.track(new oc.GC_MakeArcOfCircle_4(gpA, gpM, gpB));
      if (!mkArc.IsDone()) {
        throw new Error('buildCornerRoundedG1Spine: 建立折角圓弧失敗。');
      }
      const trimmedCurve = scope.track(mkArc.Value());
      const hArc = scope.track(new oc.Handle_Geom_Curve_2(trimmedCurve.get()));
      const mkArcEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(hArc));
      mkWire.Add_1(scope.track(mkArcEdge.Edge()));
    }
  }

  if (!mkWire.IsDone()) {
    throw new Error('buildCornerRoundedG1Spine: 組裝圓角 G1 脊線失敗。');
  }
  return scope.track(mkWire.Wire());
}

/**
 * 13. 多面縫合、法向一致性統一與拓撲修復
 */
export function sewAndOrientSurfaceSweep(
  oc: OpenCascadeInstance,
  rawShape: TopoDS_Shape,
  options: {
    tolerance: number;
    preserveTangency: boolean;
    flipNormal: boolean;
  },
  scope: OCCTScope
): TopoDS_Shape {
  const apis = resolveSurfaceSweepRuntimeApis(oc);
  const tol = Math.max(1e-6, options.tolerance);

  const faces: TopoDS_Face[] = [];
  const fExp = scope.track(
    new oc.TopExp_Explorer_2(
      rawShape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (fExp.More()) {
    const cur = scope.track(fExp.Current());
    const f = scope.track(oc.TopoDS.Face_1(cur));
    if (!faces.some((x) => x.IsSame?.(f))) {
      faces.push(f);
    }
    fExp.Next();
  }

  let current = rawShape;
  if (faces.length > 1 && apis.hasSewing && typeof oc.BRepBuilderAPI_Sewing === 'function') {
    const sew = scope.track(new oc.BRepBuilderAPI_Sewing(tol, true, true, true, false));
    for (const f of faces) {
      sew.Add(f);
    }
    const pi = createProgressRange(oc, scope);
    sew.Perform(pi);
    const sewed = sew.SewedShape();
    if (sewed && !sewed.IsNull()) {
      current = scope.track(sewed);
    }
  }

  if (apis.hasShapeFix && typeof oc.ShapeFix_Shape_2 === 'function') {
    let needsFix = false;
    try {
      const chk = scope.track(new oc.BRepCheck_Analyzer(current, true));
      needsFix = !chk.IsValid_2();
    } catch {
      // 保留檢查例外交由後續 inspectSurfaceSweepQuality / validateSweepGeometry 精確回報 INCOMPLETE
      needsFix = false;
    }
    if (needsFix) {
      const sfs = scope.track(new oc.ShapeFix_Shape_2(current));
      sfs.SetPrecision?.(tol);
      sfs.Perform();
      const fixed = sfs.Shape();
      if (fixed && !fixed.IsNull()) {
        current = scope.track(fixed);
      }
    }
  }

  if (options.preserveTangency && apis.hasUnifySameDomain) {
    try {
      if (typeof oc.ShapeUpgrade_UnifySameDomain_2 === 'function') {
        const u = scope.track(
          new oc.ShapeUpgrade_UnifySameDomain_2(current, true, true, false)
        );
        u.Build();
        const unified = u.Shape();
        if (unified && !unified.IsNull()) current = scope.track(unified);
      } else if (
        typeof oc.ShapeUpgrade_UnifySameDomain_2 === 'function' ||
        typeof oc.ShapeUpgrade_UnifySameDomain_1 === 'function'
      ) {
        const u = scope.track(createUnifySameDomain(oc, current, true, true, false));
        u.Build();
        const unified = u.Shape();
        if (unified && !unified.IsNull()) current = scope.track(unified);
      }
    } catch {
      // UnifySameDomain 為選配清理，失敗不阻斷結果
    }
  }

  if (options.flipNormal && typeof current.Reversed === 'function') {
    current = scope.track(current.Reversed());
  }

  return current;
}

/**
 * 12. G0 尖角策略 B（RIGHT_CORNER）：分段掃出 + ExtendFace + Splitter_1 斜接裁切再縫合
 */
export function buildMiteredSegmentedSurfaceSweep(
  oc: OpenCascadeInstance,
  orderedEdges: readonly TopoDS_Edge[],
  sweepSingleSegment: (edge: TopoDS_Edge, segScope: OCCTScope) => TopoDS_Shape,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Shape {
  const apis = resolveSurfaceSweepRuntimeApis(oc);
  if (orderedEdges.length === 0) {
    throw new Error('buildMiteredSegmentedSurfaceSweep: 脊線段不可為空。');
  }

  const segShapes: TopoDS_Shape[] = [];
  for (const edge of orderedEdges) {
    const segShape = sweepSingleSegment(edge, scope);
    segShapes.push(segShape);
  }

  if (segShapes.length === 1) {
    return segShapes[0];
  }

  const edgeMetas = orderedEdges.map((e) => readEdgeGeomMeta(oc, e, scope)!);
  const refinedFaces: TopoDS_Shape[] = [];

  for (let i = 0; i < segShapes.length; i++) {
    let curShape = segShapes[i];
    const hasPrevCorner = i > 0;
    const hasNextCorner = i + 1 < segShapes.length;

    // 判斷相鄰兩段是否直接共邊貼合，若不共邊才執行 ExtendFace + Splitter_1 斜接互切
    const needMiterTrim = (neighborIdx: number, cornerPos: Vector3D): boolean => {
      if (
        !apis.hasSection3 ||
        !apis.hasSplitter1 ||
        typeof oc.TopoDS_Face !== 'function' ||
        !oc.BRepBuilderAPI_Sewing
      ) {
        return false;
      }
      // 檢查相鄰段與本段間是否存在間隙或穿透交線
      const inner = new OCCTScope();
      try {
        const sewTest = inner.track(
          new oc.BRepBuilderAPI_Sewing(Math.max(1e-3, tolerance * 10), true, true, true, false)
        );
        sewTest.Add(curShape);
        sewTest.Add(segShapes[neighborIdx]);
        sewTest.Perform();
        const freeCnt = sewTest.NbFreeEdges();
        // 兩張獨立單面若在轉角共邊，自由邊數會少於兩者原本自由邊總和；否則視為有縫或穿插
        const countEdges = (sh: TopoDS_Shape): number => {
          let cnt = 0;
          const exp = inner.track(
            new oc.TopExp_Explorer_2(
              sh,
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (exp.More()) {
            cnt++;
            exp.Next();
          }
          return cnt;
        };
        const sumE = countEdges(curShape) + countEdges(segShapes[neighborIdx]);
        void cornerPos;
        return freeCnt >= sumE;
      } catch {
        return false;
      } finally {
        inner.dispose();
      }
    };

    const trimAgainstNeighbor = (neighborIdx: number, cornerPos: Vector3D, segAnchor: Vector3D) => {
      if (
        !needMiterTrim(neighborIdx, cornerPos) ||
        !oc.BRepAlgoAPI_Splitter_1 ||
        typeof oc.TopoDS_Face !== 'function'
      ) {
        return;
      }

      const fExpA = scope.track(
        new oc.TopExp_Explorer_2(
          curShape,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      const fExpB = scope.track(
        new oc.TopExp_Explorer_2(
          segShapes[neighborIdx],
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      if (!fExpA.More() || !fExpB.More()) return;

      const fA = scope.track(oc.TopoDS.Face_1(scope.track(fExpA.Current())));
      const fB = scope.track(oc.TopoDS.Face_1(scope.track(fExpB.Current())));

      const extA = scope.track(new oc.TopoDS_Face());
      const extB = scope.track(new oc.TopoDS_Face());
      const extDist = Math.max(2.0, edgeMetas[i].length * 0.2);
      oc.BRepLib.ExtendFace(fA, extDist, true, true, true, true, extA);
      oc.BRepLib.ExtendFace(fB, extDist, true, true, true, true, extB);
      if (extA.IsNull() || extB.IsNull()) return;

      const sp = scope.track(new oc.BRepAlgoAPI_Splitter_1());
      const args = scope.track(new oc.TopTools_ListOfShape_1());
      args.Append_1(extA);
      const tools = scope.track(new oc.TopTools_ListOfShape_1());
      tools.Append_1(extB);
      sp.SetArguments(args);
      sp.SetTools(tools);
      sp.Build();
      if (!sp.IsDone()) return;

      const splitRes = scope.track(sp.Shape());
      let bestPiece: TopoDS_Shape | null = null;
      let bestScore = Infinity;
      const pExp = scope.track(
        new oc.TopExp_Explorer_2(
          splitRes,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (pExp.More()) {
        const piece = scope.track(pExp.Current());
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(piece, props, false, false);
        const area = Math.abs(props.Mass());
        if (area > 1e-4) {
          const cm = scope.track(props.CentreOfMass());
          const dAnchor = vecDist({ x: cm.X(), y: cm.Y(), z: cm.Z() }, segAnchor);
          if (dAnchor < bestScore) {
            bestScore = dAnchor;
            bestPiece = piece;
          }
        }
        pExp.Next();
      }
      if (bestPiece) {
        curShape = bestPiece;
      }
    };

    const segMid = scaleVec(addVec(edgeMetas[i].start, edgeMetas[i].end), 0.5);
    if (hasPrevCorner) {
      trimAgainstNeighbor(i - 1, edgeMetas[i].start, segMid);
    }
    if (hasNextCorner) {
      trimAgainstNeighbor(i + 1, edgeMetas[i].end, segMid);
    }
    refinedFaces.push(curShape);
  }

  ensureCompoundConstructors(oc);
  const comp = scope.track(createTopoDSCompound(oc));
  const bld = scope.track(createBRepBuilder(oc));
  bld.MakeCompound(comp);
  for (const s of refinedFaces) bld.Add(comp, s);

  return sewAndOrientSurfaceSweep(
    oc,
    comp,
    { tolerance, preserveTangency: false, flipNormal: false },
    scope
  );
}

// ============================================================================
// 內部輔助函式：脊線與輪廓取樣 + 四路徑實作
// ============================================================================

export function extractEdgesFromWire(
  oc: OpenCascadeInstance,
  wire: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Edge[] {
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
  return edges;
}

export function sampleWirePointsAndTangents(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  stationCount: number,
  initialNormal: Vector3D | undefined,
  isClosedG1: boolean,
  scope: OCCTScope
): RMFSequenceResult {
  const edges = extractEdgesFromWire(oc, wire, scope);
  const metas = edges.map((e) => readEdgeGeomMeta(oc, e, scope)!);
  const totalLen = Math.max(
    1e-9,
    metas.reduce((acc, m) => acc + m.length, 0)
  );

  // 先對整條脊線高密度均勻取樣，然後按精確弦長重採樣為 stationCount 站
  const rawPts: Vector3D[] = [];
  const rawTans: Vector3D[] = [];
  const rawArcs: number[] = [0];
  const rawCurvs: number[] = [];

  const subPerEdge = Math.max(24, Math.ceil((stationCount * 4) / Math.max(1, metas.length)));
  for (let eIdx = 0; eIdx < metas.length; eIdx++) {
    const m = metas[eIdx];
    const ad = scope.track(new oc.BRepAdaptor_Curve_2(m.edge));
    const u0 = ad.FirstParameter();
    const u1 = ad.LastParameter();
    const rev = isShapeReversed(oc, m.edge);
    const startK = eIdx === 0 ? 0 : 1;

    for (let k = startK; k <= subPerEdge; k++) {
      const f = k / subPerEdge;
      const u = rev ? u1 - (u1 - u0) * f : u0 + (u1 - u0) * f;
      let p: Vector3D;
      let t: Vector3D;
      if (typeof ad.D1 === 'function') {
        const gp = scope.track(new oc.gp_Pnt_1());
        const gv = scope.track(new oc.gp_Vec_1());
        ad.D1(u, gp, gv);
        p = { x: gp.X(), y: gp.Y(), z: gp.Z() };
        const rawT = rev ? { x: -gv.X(), y: -gv.Y(), z: -gv.Z() } : { x: gv.X(), y: gv.Y(), z: gv.Z() };
        t = normalizeVec(rawT);
      } else {
        const vp = scope.track(ad.Value(u));
        p = { x: vp.X(), y: vp.Y(), z: vp.Z() };
        t = m.startTan;
      }
      if (rawPts.length > 0) {
        const d = vecDist(p, rawPts[rawPts.length - 1]);
        rawArcs.push(rawArcs[rawArcs.length - 1] + d);
      }
      rawPts.push(p);
      rawTans.push(t);
      rawCurvs.push(0);
    }
  }

  for (let i = 0; i < rawPts.length; i++) {
    const prevIdx = Math.max(0, i - 1);
    const nextIdx = Math.min(rawPts.length - 1, i + 1);
    const ds = rawArcs[nextIdx] - rawArcs[prevIdx];
    if (ds > 1e-8) {
      const dt = subVec(rawTans[nextIdx], rawTans[prevIdx]);
      rawCurvs[i] = Math.hypot(dt.x, dt.y, dt.z) / ds;
    }
  }

  const totalRawArc = Math.max(totalLen, rawArcs[rawArcs.length - 1]);
  const nOut = Math.max(2, stationCount);
  const outPts: Vector3D[] = [];
  const outTans: Vector3D[] = [];
  const outArcs: number[] = [];
  const outCurvs: number[] = [];

  for (let sIdx = 0; sIdx < nOut; sIdx++) {
    const targetArc = (totalRawArc * sIdx) / (nOut - 1);
    let j = 0;
    while (j + 1 < rawArcs.length - 1 && rawArcs[j + 1] < targetArc) {
      j++;
    }
    const span = Math.max(1e-12, rawArcs[j + 1] - rawArcs[j]);
    const w = Math.max(0, Math.min(1, (targetArc - rawArcs[j]) / span));
    outPts.push(addVec(scaleVec(rawPts[j], 1 - w), scaleVec(rawPts[j + 1], w)));
    outTans.push(
      normalizeVec(addVec(scaleVec(rawTans[j], 1 - w), scaleVec(rawTans[j + 1], w)))
    );
    outArcs.push(targetArc);
    outCurvs.push((1 - w) * rawCurvs[j] + w * rawCurvs[j + 1]);
  }

  return computeDoubleReflectionRMF(outPts, outTans, outArcs, {
    initialNormal,
    isClosedG1,
    curvatures: outCurvs,
  });
}

export function sampleProfileWirePoints(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  samplesPerEdge: number,
  scope: OCCTScope
): Vector3D[] {
  const edges = extractEdgesFromWire(oc, wire, scope);
  const pts: Vector3D[] = [];
  for (let eIdx = 0; eIdx < edges.length; eIdx++) {
    const edge = edges[eIdx];
    if (oc.BRepLib && typeof oc.BRepLib.BuildCurve3d === 'function') {
      try {
        oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30);
      } catch {
        // ignore
      }
    }
    const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = ad.FirstParameter();
    const u1 = ad.LastParameter();
    const rev = isShapeReversed(oc, edge);
    const startK = eIdx === 0 ? 0 : 1;
    for (let k = startK; k <= samplesPerEdge; k++) {
      const f = k / samplesPerEdge;
      const u = rev ? u1 - (u1 - u0) * f : u0 + (u1 - u0) * f;
      const p = scope.track(ad.Value(u));
      pts.push({ x: p.X(), y: p.Y(), z: p.Z() });
    }
  }
  return pts;
}

export function buildSurfaceSupportAuxSpineWire(
  oc: OpenCascadeInstance,
  frames: readonly SweepFrame[],
  supportFace: TopoDS_Face,
  scope: OCCTScope
): TopoDS_Wire {
  const surf = scope.track(new oc.BRepAdaptor_Surface_2(supportFace, true));
  const uMin = surf.FirstUParameter?.() ?? 0;
  const uMax = surf.LastUParameter?.() ?? 1;
  const vMin = surf.FirstVParameter?.() ?? 0;
  const vMax = surf.LastVParameter?.() ?? 1;
  const revFace = isShapeReversed(oc, supportFace);

  const nGrid = 7;
  const seeds: Array<{ u: number; v: number; p: Vector3D; n: Vector3D }> = [];
  for (let iu = 0; iu < nGrid; iu++) {
    const u = uMin + ((uMax - uMin) * iu) / (nGrid - 1);
    for (let iv = 0; iv < nGrid; iv++) {
      const v = vMin + ((vMax - vMin) * iv) / (nGrid - 1);
      const gp = scope.track(new oc.gp_Pnt_1());
      const d1u = scope.track(new oc.gp_Vec_1());
      const d1v = scope.track(new oc.gp_Vec_1());
      if (typeof surf.D1 === 'function') {
        surf.D1(u, v, gp, d1u, d1v);
        const su = { x: d1u.X(), y: d1u.Y(), z: d1u.Z() };
        const sv = { x: d1v.X(), y: d1v.Y(), z: d1v.Z() };
        let n = normalizeVec(crossVec(su, sv));
        if (revFace) n = scaleVec(n, -1);
        seeds.push({ u, v, p: { x: gp.X(), y: gp.Y(), z: gp.Z() }, n });
      }
    }
  }

  const auxPts: Vector3D[] = [];
  let prevN: Vector3D | null = null;
  for (const f of frames) {
    let bestSeed = seeds[0];
    let bestD = Infinity;
    for (const s of seeds) {
      const d = vecDist(s.p, f.origin);
      if (d < bestD) {
        bestD = d;
        bestSeed = s;
      }
    }

    // 簡易局部 Gauss-Newton 精煉
    let u = bestSeed?.u ?? 0.5 * (uMin + uMax);
    let v = bestSeed?.v ?? 0.5 * (vMin + vMax);
    let curNormal = bestSeed?.n ?? { x: 0, y: 0, z: 1 };

    if (typeof surf.D1 === 'function') {
      for (let it = 0; it < 6; it++) {
        const gp = scope.track(new oc.gp_Pnt_1());
        const d1u = scope.track(new oc.gp_Vec_1());
        const d1v = scope.track(new oc.gp_Vec_1());
        surf.D1(u, v, gp, d1u, d1v);
        const p = { x: gp.X(), y: gp.Y(), z: gp.Z() };
        const su = { x: d1u.X(), y: d1u.Y(), z: d1u.Z() };
        const sv = { x: d1v.X(), y: d1v.Y(), z: d1v.Z() };
        const r = subVec(p, f.origin);
        const gu = dotVec(r, su);
        const gv = dotVec(r, sv);
        const a00 = dotVec(su, su) + 1e-8;
        const a01 = dotVec(su, sv);
        const a11 = dotVec(sv, sv) + 1e-8;
        const det = a00 * a11 - a01 * a01;
        if (Math.abs(det) > 1e-14) {
          const du = -(a11 * gu - a01 * gv) / det;
          const dv = -(-a01 * gu + a00 * gv) / det;
          u = Math.max(uMin, Math.min(uMax, u + du));
          v = Math.max(vMin, Math.min(vMax, v + dv));
          if (Math.hypot(du, dv) < 1e-8) break;
        }
        let n = normalizeVec(crossVec(su, sv));
        if (revFace) n = scaleVec(n, -1);
        curNormal = n;
      }
    }

    if (prevN && dotVec(curNormal, prevN) < 0) {
      curNormal = scaleVec(curNormal, -1);
    }
    prevN = curNormal;
    auxPts.push(addVec(f.origin, curNormal));
  }

  return buildBSplineWireFromPoints(oc, auxPts, false, scope);
}

export function buildSectionThruSectionsSegment(
  oc: OpenCascadeInstance,
  sectionWires: readonly TopoDS_Wire[],
  startVertex: TopoDS_Vertex | undefined,
  endVertex: TopoDS_Vertex | undefined,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Shape {
  const thru = scope.track(new oc.BRepOffsetAPI_ThruSections(false, false, tolerance));
  thru.CheckCompatibility(false);
  thru.SetMaxDegree(5);

  if (startVertex) {
    thru.AddVertex(startVertex);
  }
  for (const w of sectionWires) {
    thru.AddWire(w);
  }
  if (endVertex) {
    thru.AddVertex(endVertex);
  }

  thru.Build();
  if (!thru.IsDone()) {
    throw new Error('ThruSections(false)::Build() 掃出曲面建構失敗。');
  }
  const shape = thru.Shape();
  if (!shape || shape.IsNull()) {
    throw new Error('ThruSections(false) 回傳空幾何曲面。');
  }
  return scope.track(shape);
}

/**
 * 14. 主入口：掃出曲面四路徑自動分流引擎（回傳 untracked shape）
 */