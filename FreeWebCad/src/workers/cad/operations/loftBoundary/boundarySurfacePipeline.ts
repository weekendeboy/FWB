/**
 * 統一邊界曲面（Boundary Surface）虛擬帶狀面與 Filling 引擎
 * File: FreeWebCad/src/workers/cad/operations/loftBoundary/boundarySurfacePipeline.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Edge,
  Handle_Geom_BSplineCurve,
} from '../../../../types/occ';
import type {
  SurfaceBoundaryContinuity,
  SurfaceBoundaryStyle,
} from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import {
  ensureCompoundConstructors,
} from '../makeTransform';
import {
  type BoundarySurfaceDispatchedPath,
  type ResolvedBoundaryEdgeInput,
  type MakeBoundarySurfaceOptions,
  type MakeBoundarySurfaceResult,
  vecDist,
  copyShapeClean,
  resolveGuidedLoftBoundaryApis,
} from './cubicSplineHermiteMath';
import type { Vector3D } from '../../../../types/math';
import { type Deletable, lexicographicComparePoint } from './cubicSplineHermiteMath';
import { sampleSingleEdgePoints } from './loftSectionAndNormal';
import { makeGuidedTangentLoft } from './guidedLoftPipeline';

export {
  buildVirtualTangentRibbon,
  checkCornerNormalCompatibility,
  computeMakeFillingBudget,
  checkBaseSurfaceOrthogonality,
  measureBoundaryDeviationG0,
} from './boundaryRibbonAndCompat';
import {
  buildVirtualTangentRibbon,
  checkCornerNormalCompatibility,
  computeMakeFillingBudget,
  checkBaseSurfaceOrthogonality,
  measureBoundaryDeviationG0,
} from './boundaryRibbonAndCompat';

function orderBoundaryEdgesDeterministic(
  oc: OpenCascadeInstance,
  edges: readonly ResolvedBoundaryEdgeInput[],
  scope: OCCTScope
): ResolvedBoundaryEdgeInput[] {
  if (edges.length <= 1) return [...edges];
  const metas = edges.map((item) => {
    const ad = scope.track(new oc.BRepAdaptor_Curve_2(item.edge));
    const gpS = scope.track(ad.Value(ad.FirstParameter()));
    const gpE = scope.track(ad.Value(ad.LastParameter()));
    const pS: Vector3D = { x: gpS.X(), y: gpS.Y(), z: gpS.Z() };
    const pE: Vector3D = { x: gpE.X(), y: gpE.Y(), z: gpE.Z() };
    const minPt = lexicographicComparePoint(pS, pE) <= 0 ? pS : pE;
    return { item, pS, pE, minPt };
  });

  // 選出含字典序最小端點的邊作為第 0 條邊
  let startIdx = 0;
  for (let i = 1; i < metas.length; i++) {
    if (lexicographicComparePoint(metas[i].minPt, metas[startIdx].minPt) < 0) {
      startIdx = i;
    }
  }

  const ordered = [metas[startIdx].item];
  const used = new Array<boolean>(metas.length).fill(false);
  used[startIdx] = true;
  let tail =
    lexicographicComparePoint(metas[startIdx].pS, metas[startIdx].pE) <= 0
      ? metas[startIdx].pE
      : metas[startIdx].pS;

  for (let step = 1; step < metas.length; step++) {
    let bestIdx = -1;
    let bestDist = Infinity;
    let nextTail = tail;
    for (let j = 0; j < metas.length; j++) {
      if (used[j]) continue;
      const dS = vecDist(tail, metas[j].pS);
      const dE = vecDist(tail, metas[j].pE);
      if (dS < bestDist) {
        bestDist = dS;
        bestIdx = j;
        nextTail = metas[j].pE;
      }
      if (dE < bestDist) {
        bestDist = dE;
        bestIdx = j;
        nextTail = metas[j].pS;
      }
    }
    if (bestIdx === -1) break;
    used[bestIdx] = true;
    ordered.push(metas[bestIdx].item);
    tail = nextTail;
  }

  return ordered;
}

function buildGeomFillFaceFromOrderedEdges(
  oc: OpenCascadeInstance,
  edgeList: readonly TopoDS_Edge[],
  style: SurfaceBoundaryStyle,
  scope: OCCTScope
): TopoDS_Face {
  if (typeof oc.GeomFill_BSplineCurves_1 !== 'function' || typeof oc.BRepBuilderAPI_MakeFace_8 !== 'function') {
    throw new Error('GeomFill_BSplineCurves_1 或 BRepBuilderAPI_MakeFace_8 未綁定。');
  }
  const inner = new OCCTScope();
  try {
    const pointLists = edgeList.map((e) => sampleSingleEdgePoints(oc, e, 25, inner));

    // 對齊首尾連接並鎖定共用角點為位元完全相等座標
    if (pointLists.length === 2) {
      const p0 = pointLists[0];
      const p1 = pointLists[1];
      const dSame = vecDist(p0[0], p1[0]) + vecDist(p0[p0.length - 1], p1[p1.length - 1]);
      const dFlip = vecDist(p0[0], p1[p1.length - 1]) + vecDist(p0[p0.length - 1], p1[0]);
      if (dFlip < dSame) p1.reverse();
    } else if (pointLists.length >= 3) {
      for (let i = 1; i < pointLists.length; i++) {
        const prevEnd = pointLists[i - 1][pointLists[i - 1].length - 1];
        const cur = pointLists[i];
        if (vecDist(prevEnd, cur[cur.length - 1]) < vecDist(prevEnd, cur[0])) {
          cur.reverse();
        }
        if (vecDist(prevEnd, cur[0]) <= 1e-2) {
          cur[0] = { ...prevEnd };
        }
      }
      const firstPt = pointLists[0][0];
      const lastList = pointLists[pointLists.length - 1];
      if (vecDist(firstPt, lastList[lastList.length - 1]) <= 1e-2) {
        lastList[lastList.length - 1] = { ...firstPt };
      }
    }

    const c2Enum = oc.GeomAbs_Shape?.GeomAbs_C2 ?? 2;
    const handles: Handle_Geom_BSplineCurve[] = pointLists.map((pts) => {
      const arr = inner.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
      for (let i = 0; i < pts.length; i++) {
        const gp = inner.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
        arr.SetValue(i + 1, gp);
      }
      const bld = inner.track(new oc.GeomAPI_PointsToBSpline_2(arr, 1, 8, c2Enum, 1e-4));
      if (!bld.IsDone()) {
        throw new Error('GeomAPI_PointsToBSpline_2 轉換邊界曲線失敗。');
      }
      const h = inner.track(bld.Curve() as unknown as Deletable);
      return h as unknown as Handle_Geom_BSplineCurve;
    });

    const gfStyleMap = oc.GeomFill_FillingStyle;
    const styleEnum =
      style === 'STRETCH'
        ? (gfStyleMap?.GeomFill_StretchStyle ?? 0)
        : style === 'CURVED'
          ? (gfStyleMap?.GeomFill_CurvedStyle ?? 2)
          : (gfStyleMap?.GeomFill_CoonsStyle ?? 1);

    const gf = inner.track(new oc.GeomFill_BSplineCurves_1());
    try {
      if (handles.length === 2) {
        gf.Init_3(handles[0], handles[1], styleEnum);
      } else if (handles.length === 3) {
        gf.Init_2(handles[0], handles[1], handles[2], styleEnum);
      } else {
        gf.Init_1(handles[0], handles[1], handles[2], handles[3], styleEnum);
      }
    } catch (err) {
      const stretchEnum = gfStyleMap?.GeomFill_StretchStyle ?? 0;
      try {
        if (handles.length === 4) {
          gf.Init_1(handles[0], handles[1], handles[2], handles[3], stretchEnum);
        } else {
          throw err;
        }
      } catch (err2) {
        throw new Error(`buildGeomFillFaceFromOrderedEdges: GeomFill_BSplineCurves.Init 失敗 (${String(err)} / stretch=${String(err2)})`);
      }
    }

    const surfWrapper = gf.Surface();
    if (typeof surfWrapper.delete === 'function') {
      inner.track(surfWrapper as unknown as Deletable);
    }
    const hSurf = inner.track(new oc.Handle_Geom_Surface_2(surfWrapper.get()));
    const mkFace = inner.track(new oc.BRepBuilderAPI_MakeFace_8(hSurf, 1e-6));
    if (!mkFace.IsDone()) {
      throw new Error('BRepBuilderAPI_MakeFace_8 建立網格邊界曲面失敗。');
    }
    return scope.track(mkFace.Face());
  } finally {
    inner.dispose();
  }
}

export function makeBoundarySurface(
  oc: OpenCascadeInstance,
  options: MakeBoundarySurfaceOptions
): MakeBoundarySurfaceResult {
  const dir1 = options.direction1Curves ?? [];
  const dir2 = options.direction2Curves ?? [];
  if (dir1.length < 2) {
    throw new Error('makeBoundarySurface: 方向 1 至少需提供 2 條邊界曲線。');
  }

  const apis = resolveGuidedLoftBoundaryApis(oc);
  const style: SurfaceBoundaryStyle = options.style ?? 'AUTO';
  const tol = Math.max(1e-6, Math.min(1e-2, options.tolerance ?? 1e-4));
  const previewMode = Boolean(options.previewMode);
  const passingPoints = options.passingPoints ?? [];
  const warnings: string[] = [];

  const opScope = new OCCTScope();
  try {
    ensureCompoundConstructors(oc);

    const allSpecs = [...dir1, ...dir2];
    const allC0 = allSpecs.every((b) => b.continuity === 'C0');
    const isExplicitCoonsStyle = style === 'COONS' || style === 'STRETCH' || style === 'CURVED';

    // 路由 1：2 邊或 4 邊純 C0（且未帶通過點、或明確指定 COONS/STRETCH/CURVED）-> GeomFill 非有理無裁剪曲面
    const canRouteGeomFill2Or4 =
      allC0 &&
      passingPoints.length === 0 &&
      ((allSpecs.length === 2 && (style === 'AUTO' || isExplicitCoonsStyle)) ||
        (allSpecs.length === 4 &&
          ((dir1.length === 2 && dir2.length === 2 && (style === 'AUTO' || isExplicitCoonsStyle)) ||
            isExplicitCoonsStyle)));

    if (canRouteGeomFill2Or4 && apis.hasGeomFillBSplineCurves1 && apis.hasMakeFace8) {
      const ordered = orderBoundaryEdgesDeterministic(oc, allSpecs, opScope);
      const face = buildGeomFillFaceFromOrderedEdges(
        oc,
        ordered.map((b) => b.edge),
        style,
        opScope
      );
      const dev = measureBoundaryDeviationG0(
        oc,
        face,
        ordered.map((b) => b.edge),
        8,
        opScope
      );
      opScope.untrack(face);
      return {
        shape: face,
        dispatchedPath: 'GEOMFILL_COONS_UNTRIMMED',
        maxBoundaryDeviationMm: dev.maxDeviationMm,
        usedVirtualTangentRibbonCount: 0,
        warnings,
      };
    }

    // 路由 2：多條 U 向截面 + 可選 V 向導引線放樣曲面（非 3 邊單閉環、未指定 PLATE_FILL 且 > 2 條或帶中間截面 + V 導引）
    if (
      dir1.length >= 2 &&
      dir2.length >= 1 &&
      dir1.length > 2 &&
      allC0 &&
      passingPoints.length === 0 &&
      style === 'AUTO'
    ) {
      const sectionWires = dir1.map((d) => {
        const mk = opScope.track(new oc.BRepBuilderAPI_MakeWire_1());
        mk.Add_1(d.edge);
        return opScope.track(mk.Wire());
      });
      const guideWires = dir2.map((d) => {
        const mk = opScope.track(new oc.BRepBuilderAPI_MakeWire_1());
        mk.Add_1(d.edge);
        return opScope.track(mk.Wire());
      });
      const loftRes = makeGuidedTangentLoft(oc, {
        sections: sectionWires.map((w) => ({ wire: w, isClosed: false })),
        guideWires,
        isSolid: false,
        tolerance: tol,
        previewMode,
      });
      const out = opScope.track(loftRes.shape);
      opScope.untrack(out);
      return {
        shape: out,
        dispatchedPath: 'GUIDED_LOFT_SURFACE',
        maxBoundaryDeviationMm: loftRes.maxGuideResidualMm,
        usedVirtualTangentRibbonCount: 0,
        warnings: loftRes.warnings,
      };
    }

    // 路由 3 & 4：BRepOffsetAPI_MakeFilling（含 3 邊無奇異退化極點、虛擬相切帶狀面、混合基底正交守衛）
    if (!apis.hasMakeFilling || typeof oc.BRepOffsetAPI_MakeFilling !== 'function') {
      throw new Error('makeBoundarySurface: 當前 OCCT WASM 缺乏 BRepOffsetAPI_MakeFilling。');
    }
    if (allSpecs.length < 3) {
      throw new Error(
        'makeBoundarySurface: 啟用 G1/G2 相切連續、通過點或變分填補模式時，至少需 3 條首尾相連之閉合邊界曲線。'
      );
    }

    const ordered = orderBoundaryEdgesDeterministic(oc, allSpecs, opScope);

    // 角點法向相容性檢核（僅針對具明確 supportFace 之 G1/G2 邊）
    const compat = checkCornerNormalCompatibility(oc, ordered, opScope);
    warnings.push(...compat.warnings);
    const downgradedSet = new Set(compat.downgradedEdgeIndices);

    const effectiveContinuities: SurfaceBoundaryContinuity[] = ordered.map((b, idx) =>
      downgradedSet.has(idx) ? 'C0' : b.continuity
    );

    // 計算整體邊界包圍盒長寬比以決策 Anisotropie 與雙層算力守門員預算
    const bnd = opScope.track(new oc.Bnd_Box_1());
    for (const b of ordered) oc.BRepBndLib.Add(b.edge, bnd, false);
    const cMin = opScope.track(bnd.CornerMin());
    const cMax = opScope.track(bnd.CornerMax());
    const dims = [
      Math.max(1e-3, cMax.X() - cMin.X()),
      Math.max(1e-3, cMax.Y() - cMin.Y()),
      Math.max(1e-3, cMax.Z() - cMin.Z()),
    ].sort((a, b) => a - b);
    const aspectRatio = dims[2] / Math.max(1e-3, dims[1]);

    const budget = computeMakeFillingBudget(
      effectiveContinuities,
      aspectRatio,
      previewMode,
      compat.recommendedTolAng
    );

    const is3EdgeNonDegen =
      ordered.length === 3 &&
      effectiveContinuities.every((c) => c === 'C0') &&
      passingPoints.length === 0 &&
      style === 'AUTO';

    // 決定是否可預建 4 邊 Coons 初始基底面執行兩階段混合法 (LoadInitSurface)
    let initBaseFace: TopoDS_Face | null = null;
    if (
      !is3EdgeNonDegen &&
      !previewMode &&
      ordered.length === 4 &&
      dir1.length === 2 &&
      dir2.length === 2 &&
      apis.hasLoadInitSurface &&
      apis.hasGeomFillBSplineCurves1 &&
      apis.hasMakeFace8
    ) {
      try {
        const candBase = buildGeomFillFaceFromOrderedEdges(
          oc,
          ordered.map((b) => b.edge),
          'COONS',
          opScope
        );
        const ortho = checkBaseSurfaceOrthogonality(oc, candBase, opScope);
        if (ortho.isOrthogonal) {
          initBaseFace = candBase;
        } else {
          warnings.push(
            `混合基底面偏導正交性檢核未達標 (|Ŝu·Ŝv|=${ortho.maxAbsDot.toFixed(3)} >= 0.3)，已略過 LoadInitSurface 改採純變分薄板求解。`
          );
        }
      } catch {
        initBaseFace = null;
      }
    }

    const mkFill = opScope.track(
      new oc.BRepOffsetAPI_MakeFilling(
        budget.degree,
        budget.nbPtsOnCur,
        budget.nbIter,
        budget.anisotropie,
        budget.tol2d,
        budget.tol3d,
        budget.tolAng,
        budget.tolCurv,
        budget.maxDeg,
        budget.maxSegments
      )
    );

    let dispatchedPath: BoundarySurfaceDispatchedPath = is3EdgeNonDegen
      ? 'MAKE_FILLING_3EDGE_NONDEGEN'
      : 'MAKE_FILLING_VARIATIONAL';

    if (initBaseFace && typeof mkFill.LoadInitSurface === 'function') {
      mkFill.LoadInitSurface(initBaseFace);
      dispatchedPath = 'HYBRID_BASE_MAKE_FILLING';
    }

    const geomAbs = oc.GeomAbs_Shape;
    const orderC0 = geomAbs?.GeomAbs_C0 ?? 0;
    const orderG1 = geomAbs?.GeomAbs_G1 ?? orderC0;
    const orderG2 = geomAbs?.GeomAbs_G2 ?? orderG1;

    let usedVirtualTangentRibbonCount = 0;
    for (let i = 0; i < ordered.length; i++) {
      const b = ordered[i];
      const effC = effectiveContinuities[i];
      const orderEnum = effC === 'G2' ? orderG2 : effC === 'G1' ? orderG1 : orderC0;

      if (effC !== 'C0' && b.supportFace && !b.supportFace.IsNull()) {
        mkFill.Add_2(b.edge, b.supportFace, orderEnum, true);
      } else if (effC !== 'C0' && b.tangentDirection) {
        const ribbonLen = Math.max(1.5, Math.min(5.0, 3.0 * (b.tangentWeight ?? 1.0)));
        const { ribbonFace, ribbonEdge } = buildVirtualTangentRibbon(
          oc,
          b.edge,
          b.tangentDirection,
          ribbonLen,
          opScope
        );
        mkFill.Add_2(ribbonEdge, ribbonFace, effC === 'G2' ? orderG2 : orderG1, true);
        usedVirtualTangentRibbonCount++;
      } else {
        mkFill.Add_1(b.edge, orderC0, true);
      }
    }

    for (const pt of passingPoints) {
      const gp = opScope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
      mkFill.Add_4(gp);
    }

    mkFill.Build();
    if (!mkFill.IsDone()) {
      throw new Error('makeBoundarySurface: BRepOffsetAPI_MakeFilling 變分曲面求解失敗。');
    }

    let outShape = opScope.track(mkFill.Shape());
    if (!outShape || outShape.IsNull()) {
      throw new Error('makeBoundarySurface: 邊界曲面建構結果為空。');
    }

    // 檢核拓撲合法性並於副本進行修復
    const chk = opScope.track(new oc.BRepCheck_Analyzer(outShape, true));
    if (!chk.IsValid_2() && apis.hasShapeFix2 && typeof oc.ShapeFix_Shape_2 === 'function') {
      const copied = copyShapeClean(oc, outShape, apis.hasCopy2, opScope);
      const sfs = opScope.track(new oc.ShapeFix_Shape_2(copied));
      sfs.SetPrecision?.(tol);
      sfs.Perform();
      const fixed = opScope.track(sfs.Shape());
      if (fixed && !fixed.IsNull()) outShape = fixed;
    }

    // 若要求試圖封裝實體 (tryFormSolid === true 且縫合後形成封閉殼體)
    if (options.tryFormSolid && apis.hasSewing && apis.hasMakeSolid3 && typeof oc.BRepBuilderAPI_Sewing === 'function' && typeof oc.BRepBuilderAPI_MakeSolid_3 === 'function') {
      const sew = opScope.track(new oc.BRepBuilderAPI_Sewing(Math.max(1e-3, tol * 10), true, true, true, false));
      sew.Add(outShape);
      const prog =
        typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
          ? opScope.track(new oc.Handle_Message_ProgressIndicator_1())
          : undefined;
      sew.Perform(prog);
      if (sew.NbFreeEdges() === 0) {
        const sewed = opScope.track(sew.SewedShape());
        const shExp = opScope.track(
          new oc.TopExp_Explorer_2(
            sewed,
            oc.TopAbs_ShapeEnum.TopAbs_SHELL,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        if (shExp.More()) {
          const mkSolid = opScope.track(
            new oc.BRepBuilderAPI_MakeSolid_3(oc.TopoDS.Shell_1(opScope.track(shExp.Current())))
          );
          if (mkSolid.IsDone()) {
            const sld = opScope.track(oc.TopoDS.Solid_1(opScope.track(mkSolid.Shape())));
            oc.BRepLib.OrientClosedSolid(sld);
            outShape = sld;
          }
        }
      }
    }

    const dev = measureBoundaryDeviationG0(
      oc,
      outShape,
      ordered.map((b) => b.edge),
      previewMode ? 4 : 8,
      opScope
    );

    opScope.untrack(outShape);
    return {
      shape: outShape,
      dispatchedPath,
      maxBoundaryDeviationMm: dev.maxDeviationMm,
      dofBudget: budget,
      usedVirtualTangentRibbonCount,
      warnings,
    };
  } finally {
    opScope.dispose();
  }
}
