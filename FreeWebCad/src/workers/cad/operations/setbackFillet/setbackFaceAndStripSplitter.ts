/**
 * 圓角條帶正交截斷、局部裁切邊線與保留內孔之原始面重建
 * File: FreeWebCad/src/workers/cad/operations/setbackFillet/setbackFaceAndStripSplitter.ts
 */

import {
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Edge,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import {
  getNumericEnum,
  subVec,
  dotVec,
  vecDist,
  normalizeVec,
  isSameShape,
} from './setbackValidation';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import { type Deletable, copyShapeClean, getEdgeEndpointsAndLength } from './setbackValidation';
import { evaluateFaceUnitNormalAtPoint } from './setbackUVAndBridge';

export function computeFaceOutwardNormalAtPoint(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pt: Vector3D,
  scope: OCCTScope
): Vector3D {
  void scope;
  return evaluateFaceUnitNormalAtPoint(oc, face, pt).normal;
}

export function collectFacesOfShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Face[] {
  const faces: TopoDS_Face[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const f = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
    if (!faces.some((x) => isSameShape(x, f))) {
      faces.push(f);
    }
    exp.Next();
  }
  return faces;
}

export function splitFilletStripByOrthogonalPlane(
  oc: OpenCascadeInstance,
  stripFace: TopoDS_Face,
  cutOrigin: Vector3D,
  keepTowardDir: Vector3D,
  farEndAnchor: Vector3D,
  scope: OCCTScope
): { truncatedFace: TopoDS_Face; cutArcEdge: TopoDS_Edge } {
  if (!oc.BRepBuilderAPI_MakeFace_9 || !oc.BRepAlgoAPI_Splitter_1) {
    throw new Error('splitFilletStripByOrthogonalPlane: 缺乏 MakeFace_9 或 BRepAlgoAPI_Splitter_1。');
  }
  const inner = new OCCTScope();
  try {
    const bnd = inner.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(stripFace, bnd, false);
    const cMin = inner.track(bnd.CornerMin());
    const cMax = inner.track(bnd.CornerMax());
    const diag = Math.hypot(cMax.X() - cMin.X(), cMax.Y() - cMin.Y(), cMax.Z() - cMin.Z());
    const envHalf = Math.max(25, diag * 2);

    const nDir = normalizeVec(keepTowardDir);
    const gpO = inner.track(new oc.gp_Pnt_3(cutOrigin.x, cutOrigin.y, cutOrigin.z));
    const gpN = inner.track(new oc.gp_Dir_4(nDir.x, nDir.y, nDir.z));
    const pln = inner.track(new oc.gp_Pln_3(gpO, gpN));
    const mkCutFace = inner.track(
      new oc.BRepBuilderAPI_MakeFace_9(pln, -envHalf, envHalf, -envHalf, envHalf)
    );
    if (!mkCutFace.IsDone()) {
      throw new Error('splitFilletStripByOrthogonalPlane: 建立正交截斷平面失敗。');
    }
    const cutPlaneFace = inner.track(mkCutFace.Face());

    const sp = inner.track(new oc.BRepAlgoAPI_Splitter_1());
    const args = inner.track(new oc.TopTools_ListOfShape_1());
    args.Append_1(stripFace);
    const tools = inner.track(new oc.TopTools_ListOfShape_1());
    tools.Append_1(cutPlaneFace);
    sp.SetArguments(args);
    sp.SetTools(tools);
    sp.Build();
    if (!sp.IsDone()) {
      throw new Error('splitFilletStripByOrthogonalPlane: 正交平面截斷圓角條帶失敗。');
    }

    const splitRes = inner.track(sp.Shape());
    const pieces = collectFacesOfShape(oc, splitRes, inner);
    if (pieces.length === 0) {
      throw new Error('splitFilletStripByOrthogonalPlane: 截斷後未產生任何有效面片。');
    }

    // 選擇距離遠端基準點較近（或質心投影於 keepTowardDir > 0）的有效面片
    let bestPiece: TopoDS_Face | null = null;
    let bestScore = -Infinity;
    for (const f of pieces) {
      const gp = inner.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(f, gp, false, false);
      const area = Math.abs(gp.Mass());
      if (area < 1e-6) continue;
      const cm = inner.track(gp.CentreOfMass());
      const cPt: Vector3D = { x: cm.X(), y: cm.Y(), z: cm.Z() };
      const proj = dotVec(subVec(cPt, cutOrigin), nDir);
      const distFar = vecDist(cPt, farEndAnchor);
      const score = proj * 10 - distFar * 0.1;
      if (score > bestScore) {
        bestScore = score;
        bestPiece = f;
      }
    }
    if (!bestPiece) {
      throw new Error('splitFilletStripByOrthogonalPlane: 截斷後所有面片面積皆退化。');
    }

    // 自截斷後條帶面找出貼合截斷平面且正對 cutOrigin 之端弧邊 C_i
    let bestArc: TopoDS_Edge | null = null;
    let bestPlaneDev = Infinity;
    const eExp = inner.track(
      new oc.TopExp_Explorer_2(
        bestPiece,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (eExp.More()) {
      const e = inner.track(oc.TopoDS.Edge_1(inner.track(eExp.Current())));
      const meta = getEdgeEndpointsAndLength(oc, e, inner);
      if (meta.length >= 1e-4) {
        const dStart = Math.abs(dotVec(subVec(meta.start, cutOrigin), nDir));
        const dMid = Math.abs(dotVec(subVec(meta.midpoint, cutOrigin), nDir));
        const dEnd = Math.abs(dotVec(subVec(meta.end, cutOrigin), nDir));
        const dev = dStart + dMid + dEnd + 1e-4 * vecDist(meta.midpoint, cutOrigin);
        if (dev < bestPlaneDev) {
          bestPlaneDev = dev;
          bestArc = e;
        }
      }
      eExp.Next();
    }
    if (!bestArc || bestPlaneDev > 0.5) {
      throw new Error('splitFilletStripByOrthogonalPlane: 無法自截斷圓角帶萃取橫切端弧邊線。');
    }

    const hasCopy2 = typeof oc.BRepBuilderAPI_Copy_2 === 'function';
    const outFace = inner.track(oc.TopoDS.Face_1(copyShapeClean(oc, bestPiece, hasCopy2, inner)));
    if (outFace.IsNull()) {
      throw new Error('splitFilletStripByOrthogonalPlane: 複製截斷圓角面失敗。');
    }
    // 直接自 outFace 萃取帶有關聯 PCurve 之 cutArcEdge（嚴禁對邊線二次 Copy 導致 PCurve 與 truncatedFace 脫鉤）
    let outArc: TopoDS_Edge | null = null;
    let bestOutArcDist = Infinity;
    const targetMeta = getEdgeEndpointsAndLength(oc, bestArc, inner);
    const eExpOut = inner.track(
      new oc.TopExp_Explorer_2(
        outFace,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (eExpOut.More()) {
      const curShape = inner.track(eExpOut.Current());
      const candEdge = inner.track(oc.TopoDS.Edge_1(curShape));
      const meta = getEdgeEndpointsAndLength(oc, candEdge, inner);
      const midDist = vecDist(meta.midpoint, targetMeta.midpoint);
      const lenDiff = Math.abs(meta.length - targetMeta.length);
      const planeDev =
        Math.abs(dotVec(subVec(meta.start, cutOrigin), nDir)) +
        Math.abs(dotVec(subVec(meta.midpoint, cutOrigin), nDir)) +
        Math.abs(dotVec(subVec(meta.end, cutOrigin), nDir));
      const score = midDist + 0.1 * lenDiff + 0.1 * planeDev;
      if (midDist < 1e-2 && score < bestOutArcDist) {
        bestOutArcDist = score;
        outArc = candEdge;
      }
      eExpOut.Next();
    }

    const finalArc =
      outArc ?? inner.track(oc.TopoDS.Edge_1(copyShapeClean(oc, bestArc, hasCopy2, inner)));
    if (finalArc.IsNull()) {
      throw new Error('splitFilletStripByOrthogonalPlane: 萃取橫切端弧邊結果為空。');
    }

    // 僅於全數成功時才將最終物件所有權移交至呼叫端 scope，避免失敗殘留
    inner.transferOwnership(outFace, scope);
    inner.transferOwnership(finalArc, scope);
    return {
      truncatedFace: outFace,
      cutArcEdge: finalArc,
    };
  } finally {
    inner.dispose();
  }
}

export function buildTrimmedEdgePortion(
  oc: OpenCascadeInstance,
  origEdge: TopoDS_Edge,
  keepStartPt: Vector3D,
  keepEndPt: Vector3D,
  scope: OCCTScope
): TopoDS_Edge {
  if (vecDist(keepStartPt, keepEndPt) < 1e-6) {
    throw new Error('buildTrimmedEdgePortion: 裁切後起終點重合，無法建立退化邊線。');
  }
  const inner = new OCCTScope();
  try {
    const ad = inner.track(new oc.BRepAdaptor_Curve_2(origEdge));
    const u0 = ad.FirstParameter();
    const u1 = ad.LastParameter();

    const findParamForPt = (pt: Vector3D): number => {
      let bestU = u0;
      let bestD2 = Infinity;
      const steps = 64;
      for (let i = 0; i <= steps; i++) {
        const u = u0 + ((u1 - u0) * i) / steps;
        const gp = inner.track(ad.Value(u));
        const d2 = (gp.X() - pt.x) ** 2 + (gp.Y() - pt.y) ** 2 + (gp.Z() - pt.z) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestU = u;
        }
      }
      // 黃金分割細化
      let lo = Math.max(u0, bestU - (u1 - u0) / steps);
      let hi = Math.min(u1, bestU + (u1 - u0) / steps);
      const phi = (Math.sqrt(5) - 1) / 2;
      for (let iter = 0; iter < 24; iter++) {
        const m1 = hi - phi * (hi - lo);
        const m2 = lo + phi * (hi - lo);
        const g1 = inner.track(ad.Value(m1));
        const g2 = inner.track(ad.Value(m2));
        const d1 = (g1.X() - pt.x) ** 2 + (g1.Y() - pt.y) ** 2 + (g1.Z() - pt.z) ** 2;
        const d2 = (g2.X() - pt.x) ** 2 + (g2.Y() - pt.y) ** 2 + (g2.Z() - pt.z) ** 2;
        if (d1 < d2) hi = m2;
        else lo = m1;
      }
      return 0.5 * (lo + hi);
    };

    const ua = findParamForPt(keepStartPt);
    const ub = findParamForPt(keepEndPt);
    const uMin = Math.min(ua, ub);
    const uMax = Math.max(ua, ub);

    // 若原邊為直線則直建精確線邊，否則萃取 3D 曲線截段
    const gType = typeof ad.GetType === 'function' ? getNumericEnum(ad.GetType()) : -1;
    if (gType === getNumericEnum(oc.GeomAbs_CurveType?.GeomAbs_Line)) {
      const gp1 = inner.track(new oc.gp_Pnt_3(keepStartPt.x, keepStartPt.y, keepStartPt.z));
      const gp2 = inner.track(new oc.gp_Pnt_3(keepEndPt.x, keepEndPt.y, keepEndPt.z));
      const mkE = inner.track(new oc.BRepBuilderAPI_MakeEdge_3(gp1, gp2));
      if (!mkE.IsDone()) {
        throw new Error('buildTrimmedEdgePortion: 建立直線裁切邊失敗。');
      }
      return scope.track(mkE.Edge());
    }

    const pts: Vector3D[] = [];
    for (let i = 0; i <= 16; i++) {
      const u = ua + ((ub - ua) * i) / 16;
      const gp = inner.track(ad.Value(u));
      pts.push({ x: gp.X(), y: gp.Y(), z: gp.Z() });
    }
    pts[0] = keepStartPt;
    pts[pts.length - 1] = keepEndPt;
    void uMin;
    void uMax;

    const arr = inner.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
    for (let i = 0; i < pts.length; i++) {
      arr.SetValue(i + 1, inner.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z)));
    }
    const fit = inner.track(
      new oc.GeomAPI_PointsToBSpline_2(arr, 1, 5, oc.GeomAbs_Shape?.GeomAbs_C2 ?? 2, 1e-5)
    );
    if (fit.IsDone()) {
      const h = inner.track(fit.Curve() as unknown as Deletable);
      const hCurve = inner.track(
        new oc.Handle_Geom_Curve_2((h as unknown as { get(): unknown }).get())
      );
      const mkE = inner.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
      if (mkE.IsDone()) return scope.track(mkE.Edge());
    }
    const gp1 = inner.track(new oc.gp_Pnt_3(keepStartPt.x, keepStartPt.y, keepStartPt.z));
    const gp2 = inner.track(new oc.gp_Pnt_3(keepEndPt.x, keepEndPt.y, keepEndPt.z));
    const mkFallback = inner.track(new oc.BRepBuilderAPI_MakeEdge_3(gp1, gp2));
    if (!mkFallback.IsDone()) {
      throw new Error('buildTrimmedEdgePortion: 建立退回直線裁切邊失敗。');
    }
    return scope.track(mkFallback.Edge());
  } finally {
    inner.dispose();
  }
}

export function buildBSplineEdge3D(
  oc: OpenCascadeInstance,
  points: readonly Vector3D[],
  scope: OCCTScope
): TopoDS_Edge {
  if (points.length < 2) {
    throw new Error('buildBSplineEdge3D: 至少需要 2 個控制點。');
  }
  const inner = new OCCTScope();
  try {
    if (points.length === 2) {
      const p1 = inner.track(new oc.gp_Pnt_3(points[0].x, points[0].y, points[0].z));
      const p2 = inner.track(new oc.gp_Pnt_3(points[1].x, points[1].y, points[1].z));
      const mkLine = inner.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
      if (!mkLine.IsDone()) {
        throw new Error('buildBSplineEdge3D: 建立兩點直線邊失敗。');
      }
      return scope.track(mkLine.Edge());
    }
    const arr = inner.track(new oc.TColgp_Array1OfPnt_2(1, points.length));
    for (let i = 0; i < points.length; i++) {
      arr.SetValue(i + 1, inner.track(new oc.gp_Pnt_3(points[i].x, points[i].y, points[i].z)));
    }
    const fit = inner.track(
      new oc.GeomAPI_PointsToBSpline_2(arr, 1, 5, oc.GeomAbs_Shape?.GeomAbs_C2 ?? 2, 1e-5)
    );
    if (!fit.IsDone()) {
      throw new Error('buildBSplineEdge3D: GeomAPI_PointsToBSpline_2 失敗。');
    }
    const h = inner.track(fit.Curve() as unknown as Deletable);
    const hCurve = inner.track(
      new oc.Handle_Geom_Curve_2((h as unknown as { get(): unknown }).get())
    );
    const mk = inner.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
    if (!mk.IsDone()) {
      throw new Error('buildBSplineEdge3D: BRepBuilderAPI_MakeEdge_24 失敗。');
    }
    return scope.track(mk.Edge());
  } finally {
    inner.dispose();
  }
}

export function buildOrderedClosedWireFromEdges(
  oc: OpenCascadeInstance,
  edges: readonly TopoDS_Edge[],
  tol: number,
  scope: OCCTScope
): TopoDS_Wire {
  if (edges.length === 0) {
    throw new Error('buildOrderedClosedWireFromEdges: 邊線陣列為空，無法組裝閉合線框。');
  }
  const inner = new OCCTScope();
  try {
    const metas = edges.map((e) => ({
      edge: e,
      ...getEdgeEndpointsAndLength(oc, e, inner),
    }));
    const ordered: TopoDS_Edge[] = [metas[0].edge];
    const used = new Array<boolean>(metas.length).fill(false);
    used[0] = true;
    let tail = metas[0].end;
    const maxStepGap = Math.max(tol * 200, 0.5);

    for (let step = 1; step < metas.length; step++) {
      let bestIdx = -1;
      let bestDist = Infinity;
      let flip = false;
      for (let j = 0; j < metas.length; j++) {
        if (used[j]) continue;
        const dS = vecDist(tail, metas[j].start);
        const dE = vecDist(tail, metas[j].end);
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
      if (bestIdx === -1 || bestDist > maxStepGap) {
        throw new Error(
          `buildOrderedClosedWireFromEdges: 外迴路邊線不連續（第 ${step} 步間隙=${bestDist.toFixed(4)} mm，容許上限=${maxStepGap.toFixed(4)} mm）。`
        );
      }
      used[bestIdx] = true;
      ordered.push(metas[bestIdx].edge);
      tail = flip ? metas[bestIdx].start : metas[bestIdx].end;
    }

    const closingGap = vecDist(tail, metas[0].start);
    if (closingGap > maxStepGap) {
      throw new Error(
        `buildOrderedClosedWireFromEdges: 外迴路未閉合（首尾間隙=${closingGap.toFixed(4)} mm，容許上限=${maxStepGap.toFixed(4)} mm）。`
      );
    }

    const mkWire = inner.track(new oc.BRepBuilderAPI_MakeWire_1());
    for (const e of ordered) {
      mkWire.Add_1(e);
    }
    if (!mkWire.IsDone()) {
      throw new Error(
        `buildOrderedClosedWireFromEdges: BRepBuilderAPI_MakeWire 組裝外迴路失敗（首尾間隙=${closingGap.toFixed(4)} mm，tol=${tol}）。`
      );
    }
    return scope.track(mkWire.Wire());
  } finally {
    inner.dispose();
  }
}

export function rebuildFacePreservingHoles(
  oc: OpenCascadeInstance,
  origFace: TopoDS_Face,
  newOuterEdges: readonly TopoDS_Edge[],
  expectedOutwardNormal: Vector3D,
  sampleInteriorHint: Vector3D,
  scope: OCCTScope
): TopoDS_Face {
  const inner = new OCCTScope();
  try {
    const outerWire = buildOrderedClosedWireFromEdges(oc, newOuterEdges, 1e-3, inner);

    // 擷取原始面之所有內孔線框
    const innerWires: TopoDS_Wire[] = [];
    if (oc.BRepTools && typeof oc.BRepTools.OuterWire === 'function') {
      const origOuter = inner.track(oc.BRepTools.OuterWire(origFace));
      const wExp = inner.track(
        new oc.TopExp_Explorer_2(
          origFace,
          oc.TopAbs_ShapeEnum.TopAbs_WIRE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (wExp.More()) {
        const w = inner.track(oc.TopoDS.Wire_1(inner.track(wExp.Current())));
        if (!isSameShape(w, origOuter)) {
          innerWires.push(w);
        }
        wExp.Next();
      }
    }

    const ad = inner.track(new oc.BRepAdaptor_Surface_2(origFace, true));
    const isPlane = getNumericEnum(ad.GetType()) === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);

    const createMkFace = (w: TopoDS_Wire) => {
      if (isPlane && typeof oc.BRepBuilderAPI_MakeFace_16 === 'function') {
        const pln = inner.track(ad.Plane());
        const mk = inner.track(new oc.BRepBuilderAPI_MakeFace_16(pln, w, true));
        if (mk.IsDone()) return mk;
      }
      if (typeof oc.BRepBuilderAPI_MakeFace_21 === 'function' && oc.BRep_Tool?.Surface_2) {
        const hSurf = inner.track(oc.BRep_Tool.Surface_2(origFace));
        const mk = inner.track(new oc.BRepBuilderAPI_MakeFace_21(hSurf, w, true));
        if (mk.IsDone()) return mk;
      }
      const mk = inner.track(new oc.BRepBuilderAPI_MakeFace_15(w, isPlane));
      if (!mk.IsDone()) {
        throw new Error('rebuildFacePreservingHoles: 重建裁切支撐面失敗。');
      }
      return mk;
    };

    let mkBuilder = createMkFace(outerWire);
    const outerOnlyFace = inner.track(mkBuilder.Face());
    const curN = computeFaceOutwardNormalAtPoint(oc, outerOnlyFace, sampleInteriorHint, inner);
    if (dotVec(curN, expectedOutwardNormal) < 0 && typeof outerWire.Reversed === 'function') {
      const revOuter = inner.track(oc.TopoDS.Wire_1(inner.track(outerWire.Reversed())));
      mkBuilder = createMkFace(revOuter);
    }

    // 直接透過 MakeFace.Add(iw) 補回所有原始內孔線框（避免 MakeFace_17 參數數量版本差異）
    for (const iw of innerWires) {
      if (typeof mkBuilder.Add === 'function') {
        mkBuilder.Add(iw);
        if (!mkBuilder.IsDone()) {
          throw new Error('rebuildFacePreservingHoles: 補回原始內孔線框後重建面失敗。');
        }
      }
    }

    let activeFace = inner.track(mkBuilder.Face());

    // 二次驗證保留內孔後之外法向
    const finalN = computeFaceOutwardNormalAtPoint(oc, activeFace, sampleInteriorHint, inner);
    if (dotVec(finalN, expectedOutwardNormal) < 0 && typeof activeFace.Reversed === 'function') {
      activeFace = inner.track(oc.TopoDS.Face_1(inner.track(activeFace.Reversed())));
    }

    return scope.track(
      oc.TopoDS.Face_1(
        copyShapeClean(oc, activeFace, typeof oc.BRepBuilderAPI_Copy_2 === 'function', inner)
      )
    );
  } finally {
    inner.dispose();
  }
}
