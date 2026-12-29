/**
 * OpenCASCADE 3D 曲面包覆與浮雕／凹雕／蝕刻分面引擎 (Surface Emboss / Deboss / Scribe Wrap)
 * File: FreeWebCad/src/workers/cad/operations/makeEmbossWrap.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope RAII 零洩漏）與鐵律三（Worker 隔離）：
 * 1. 擷取 2D 草圖閉合輪廓並以 Bullseye 奇偶嵌套演算法分群（保留文字 '0'/'8'/'A'/'B' 與徽章內孔）。
 * 2. 依目標曲面類型提供雙路線包覆映射：
 *    - 路徑 A（解析等弧長 UV 展開 ANALYTICAL_SPLINE）：
 *      * 圓柱面 (GeomAbs_Cylinder)：u = uAnchor + sign * (x / R), v = vAnchor + y，弧長 s ≡ R·Δu 零畸變（支援 180°/350°）。
 *      * 圓錐面 (GeomAbs_Cone)：等距展開扇形映射與斜高直紋映射。
 *      * 自由曲面 (BSpline / Bezier / 任意曲率面)：中心正交切空間 + RK2 弧長數值積分 UV 映射。
 *    - 路徑 B（法向投影 SIMPLE_PROJECTION）：
 *      * 解析柱/錐面正交弦投影 (arcsin) 與自由曲面 D1 牛頓法向投影求交。
 * 3. 三大工程成形模式：
 *    - SCRIBE：BRepFeat_SplitShape_2 / BRepAlgoAPI_Splitter_1 沿貼合 UV 邊界線對目標面執行蝕刻分割（體積零改變）。
 *    - EMBOSS / DEBOSS：透過同心圓柱/錐面或 Geom_OffsetSurface 建構內外等距包覆面 + Geom2d_BSplineCurve +
 *      BRepBuilderAPI_MakeEdge_31 + BRepLib.BuildCurve3d + BRepOffsetAPI_ThruSections + Sewing + MakeSolid_3 +
 *      OrientClosedSolid 產出嚴格徑向側壁之工具實心，再減除 Bullseye 孔島並執行 fuseShapes / cutShapes。
 * 4. 所有暫存 C++ 實例 100% 納入 OCCTScope 管理釋放。
 */

import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Solid,
  TopoDS_Shell,
  Handle_Geom_Surface,
} from '../../../types/occ';
import type {
  WrapMethod,
  WrapType,
} from '../../../types/features';
import type { Point2D } from '../../../types/sketch';
import { OCCTScope } from '../OCCTScope';
import { createProgressRange, isSameOcctEnum } from '../occtCompat';
import {
  computePolygonSignedArea,
} from './wireFaceNesting';
import {
  fuseShapes,
  cutShapes,
  extractSolidsFromShape,
  unifySameDomain,
} from './booleanOps';
import {
  combineShapesIntoCompound,
  ensureCompoundConstructors,
} from './makeTransform';
import {
  type MakeEmbossWrapParams,
  type MakeEmbossWrapResult,
  type UVWireAndFace,
  type SurfaceWrapContext,
  UV_SEG_MIN_LEN,
  measureSolidSignedVolume,
  resolveTargetFaces,
  extractCenteredSketchLoopGroups,
  buildSurfaceWrapContext,
} from './embossWrapContextBuilder';
import { cleanClosedPolygon2D, subdivideClosedPolygon2D } from './embossWrapContextBuilder';

export { type MakeEmbossWrapParams, type MakeEmbossWrapResult };

function buildUVWireAndFace(
  oc: OpenCascadeInstance,
  hSurf: Handle_Geom_Surface,
  uvPolygon: Point2D[],
  internalScope: OCCTScope
): UVWireAndFace {
  if (typeof oc.Geom2d_BSplineCurve_1 !== 'function' || typeof oc.BRepBuilderAPI_MakeFace_21 !== 'function') {
    throw new Error('當前 OCCT WASM 環境缺少 Geom2d_BSplineCurve_1 或 BRepBuilderAPI_MakeFace_21。');
  }

  const deduped = cleanClosedPolygon2D(uvPolygon, 1e-6);
  if (deduped.length < 3) {
    throw new Error('EMBOSS_WRAP: 映射至曲面參數域後之輪廓退化為少於 3 個頂點。');
  }
  const areaUV = computePolygonSignedArea(deduped);
  if (Math.abs(areaUV) <= 1e-11) {
    throw new Error('EMBOSS_WRAP: 映射至曲面參數域之迴路面積為零。');
  }
  // B-Rep 參數面內部填充必須保證 UV 環為逆時針 CCW (areaUV > 0)
  const orientedUV = areaUV < 0 ? [...deduped].reverse() : deduped;

  const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
  const continuity = oc.GeomAbs_Shape?.GeomAbs_C1 ?? 1;

  for (let i = 0; i < orientedUV.length; i++) {
    const a = orientedUV[i];
    const b = orientedUV[(i + 1) % orientedUV.length];
    if (Math.hypot(b.x - a.x, b.y - a.y) < UV_SEG_MIN_LEN) continue;

    const poles = internalScope.track(new oc.TColgp_Array1OfPnt2d_2(1, 2));
    poles.SetValue(1, internalScope.track(new oc.gp_Pnt2d_3(a.x, a.y)));
    poles.SetValue(2, internalScope.track(new oc.gp_Pnt2d_3(b.x, b.y)));

    const knots = internalScope.track(new oc.TColStd_Array1OfReal_2(1, 2));
    knots.SetValue(1, 0);
    knots.SetValue(2, 1);

    const mults = internalScope.track(new oc.TColStd_Array1OfInteger_2(1, 2));
    mults.SetValue(1, 2);
    mults.SetValue(2, 2);

    const curve2d = internalScope.trackTransient(
      new oc.Geom2d_BSplineCurve_1(poles, knots, mults, 1, false)
    );
    const hCurve2d = internalScope.track(new oc.Handle_Geom2d_Curve_2(curve2d));

    const mkEdge = internalScope.track(new oc.BRepBuilderAPI_MakeEdge_31(hCurve2d, hSurf, 0, 1));
    if (!mkEdge.IsDone()) {
      throw new Error('EMBOSS_WRAP: 無法在目標曲面建立 UV 拓撲邊線。');
    }
    const edge = internalScope.track(mkEdge.Edge());
    oc.BRepLib.BuildCurve3d(edge, 1e-5, continuity, 14, 0);
    mkWire.Add_1(edge);
  }

  if (!mkWire.IsDone()) {
    throw new Error('EMBOSS_WRAP: 無法串接閉合之曲面 UV 線框。');
  }
  const wire = internalScope.track(mkWire.Wire());

  const mkFace = internalScope.track(new oc.BRepBuilderAPI_MakeFace_21(hSurf, wire, true));
  if (!mkFace.IsDone()) {
    throw new Error('EMBOSS_WRAP: BRepBuilderAPI_MakeFace_21 無法裁剪目標偏置曲面。');
  }
  const face = internalScope.track(mkFace.Face());
  return { wire, face };
}

/**
 * 依據單一閉合 UV 多邊形，於 delta1 與 delta2 兩層等距曲面之間放樣側壁並縫合為閉合指向實心 TopoDS_Solid
 */
function buildBandSolidFromLoop(
  oc: OpenCascadeInstance,
  hSurf1: Handle_Geom_Surface,
  hSurf2: Handle_Geom_Surface,
  uvPolygon: Point2D[],
  internalScope: OCCTScope
): TopoDS_Solid {
  const wf1 = buildUVWireAndFace(oc, hSurf1, uvPolygon, internalScope);
  const wf2 = buildUVWireAndFace(oc, hSurf2, uvPolygon, internalScope);

  if (
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function'
  ) {
    throw new Error('當前 OCCT WASM 環境缺少 Sewing 或 MakeSolid_3。');
  }

  const loft = internalScope.track(new oc.BRepOffsetAPI_ThruSections(false, true, 1e-4));
  loft.AddWire(wf1.wire);
  loft.AddWire(wf2.wire);
  const loftProg = createProgressRange(oc, internalScope);
  loft.Build(loftProg);
  if (!loft.IsDone()) {
    throw new Error('EMBOSS_WRAP: BRepOffsetAPI_ThruSections 放樣曲面側壁失敗。');
  }
  const sideShells = internalScope.track(loft.Shape());

  const sew = internalScope.track(new oc.BRepBuilderAPI_Sewing(1e-3, true, true, true, false));
  sew.Add(wf1.face);
  sew.Add(wf2.face);
  sew.Add(sideShells);
  const prog = createProgressRange(oc, internalScope);
  sew.Perform(prog);

  const sewed = internalScope.track(sew.SewedShape());
  let shell: TopoDS_Shell;
  const shellEnumVal = oc.TopAbs_ShapeEnum.TopAbs_SHELL;
  if (isSameOcctEnum(sewed.ShapeType(), shellEnumVal)) {
    shell = internalScope.track(oc.TopoDS.Shell_1(sewed));
  } else {
    const shExp = internalScope.track(
      new oc.TopExp_Explorer_2(sewed, shellEnumVal, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    if (!shExp.More()) {
      throw new Error('EMBOSS_WRAP: 縫合內外貼合面與側壁後未產出有效殼體 (Shell)。');
    }
    shell = internalScope.track(oc.TopoDS.Shell_1(internalScope.track(shExp.Current())));
  }

  const mkSolid = internalScope.track(new oc.BRepBuilderAPI_MakeSolid_3(shell));
  if (!mkSolid.IsDone()) {
    throw new Error('EMBOSS_WRAP: 無法將包覆殼體封裝為實心 TopoDS_Solid。');
  }
  const solid = internalScope.track(mkSolid.Solid());
  oc.BRepLib.OrientClosedSolid(solid);

  const vol = measureSolidSignedVolume(oc, solid, internalScope);
  if (vol < 0 && typeof solid.Reverse === 'function') {
    solid.Reverse();
  }
  return solid;
}

/**
 * 執行 SCRIBE（表面蝕刻分面）
 */
function executeScribeOnTarget(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  faceWirePairs: Array<{ face: TopoDS_Face; wires: TopoDS_Wire[]; ctx: SurfaceWrapContext; uvLoops: Point2D[][] }>,
  internalScope: OCCTScope
): TopoDS_Shape {
  if (typeof oc.BRepFeat_SplitShape_2 === 'function') {
    try {
      const splitter = internalScope.track(new oc.BRepFeat_SplitShape_2(baseShape));
      for (const item of faceWirePairs) {
        for (const w of item.wires) {
          splitter.Add_2(w, item.face);
        }
      }
      splitter.Build();
      if (splitter.IsDone()) {
        const res = splitter.Shape();
        if (res && !res.IsNull()) {
          return res;
        }
      }
    } catch {
      // 退回至通用 Splitter 薄帶切割路線
    }
  }

  // Fallback：使用薄帶 ThruSections + BRepAlgoAPI_Splitter_1 分割目標面
  if (typeof oc.BRepAlgoAPI_Splitter_1 !== 'function') {
    throw new Error('EMBOSS_WRAP SCRIBE: BRepFeat_SplitShape_2 無法切割目標曲面且無可用 Splitter 備援。');
  }
  const splitToolShells: TopoDS_Shape[] = [];
  for (const item of faceWirePairs) {
    const hSMinus = item.ctx.buildOffsetSurfaceHandle(-0.25);
    const hSPlus = item.ctx.buildOffsetSurfaceHandle(0.25);
    for (const uvLoop of item.uvLoops) {
      const wf1 = buildUVWireAndFace(oc, hSMinus, uvLoop, internalScope);
      const wf2 = buildUVWireAndFace(oc, hSPlus, uvLoop, internalScope);
      const loft = internalScope.track(new oc.BRepOffsetAPI_ThruSections(false, true, 1e-4));
      loft.AddWire(wf1.wire);
      loft.AddWire(wf2.wire);
      loft.Build();
      if (loft.IsDone()) {
        splitToolShells.push(internalScope.track(loft.Shape()));
      }
    }
  }
  if (splitToolShells.length === 0) {
    throw new Error('EMBOSS_WRAP SCRIBE: 無法在目標表面建構蝕刻分割線框。');
  }

  const splitter = internalScope.track(new oc.BRepAlgoAPI_Splitter_1());
  const argsList = internalScope.track(new oc.TopTools_ListOfShape_1());
  argsList.Append_1(baseShape);
  const toolsList = internalScope.track(new oc.TopTools_ListOfShape_1());
  for (const ts of splitToolShells) {
    toolsList.Append_1(ts);
  }
  splitter.SetArguments(argsList);
  splitter.SetTools(toolsList);
  splitter.SetNonDestructive(true);
  splitter.Build();
  if (!splitter.IsDone()) {
    throw new Error('EMBOSS_WRAP SCRIBE: BRepAlgoAPI_Splitter_1 執行表面蝕刻分面失敗。');
  }
  const splitRes = splitter.Shape();
  if (!splitRes || splitRes.IsNull()) {
    throw new Error('EMBOSS_WRAP SCRIBE: 蝕刻結果形體為空。');
  }
  return splitRes;
}

/**
 * 執行群組實心對基底實體的序向聯集 (EMBOSS) 或差集 (DEBOSS)
 * （Emscripten OCCT WASM 中對 TopoDS_Compound 內多顆 MakeSolid_3 實心直接整體 Fuse/Cut 可能略過部份子實心，故統一序向執行）
 */
function applyToolSolidsToBase(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolSolids: TopoDS_Solid[],
  method: WrapMethod,
  internalScope: OCCTScope
): TopoDS_Shape {
  let acc = baseShape;
  for (const s of toolSolids) {
    acc = internalScope.track(
      method === 'EMBOSS'
        ? fuseShapes(oc, acc, s, internalScope)
        : cutShapes(oc, acc, s, internalScope)
    );
  }
  return acc;
}

/**
 * 曲面包覆與浮雕／凹雕／蝕刻主入口函式
 * （回傳結果經 caller scope 追蹤管理）
 */
export function makeEmbossWrap(
  oc: OpenCascadeInstance,
  params: MakeEmbossWrapParams,
  scope: OCCTScope
): MakeEmbossWrapResult {
  const {
    feature,
    baseShape,
    allFeatures,
    evaluatedSketchPlanes,
    resolveShapeByFeatureId,
  } = params;

  if (!baseShape || baseShape.IsNull()) {
    throw new Error(`EMBOSS_WRAP「${feature.name}」找不到有效的目標實體或曲面。`);
  }

  const wrapMethod: WrapMethod = feature.wrapMethod ?? 'EMBOSS';
  const wrapType: WrapType = feature.wrapType ?? 'ANALYTICAL_SPLINE';
  const depth = Number(feature.depth ?? 0);

  if (wrapMethod !== 'SCRIBE' && (!Number.isFinite(depth) || depth <= 1e-4)) {
    throw new Error(
      `EMBOSS_WRAP「${feature.name}」在 ${wrapMethod} 模式下的浮雕/雕刻深度必須大於 0.0001 mm。`
    );
  }

  const internalScope = new OCCTScope();
  try {
    ensureCompoundConstructors(oc);

    // 1. 解析草圖閉合迴路並依 Bullseye 奇偶層次分組
    const loopGroups = extractCenteredSketchLoopGroups(
      oc,
      feature,
      allFeatures,
      evaluatedSketchPlanes,
      internalScope
    );

    // 2. 解析目標包覆曲面清單與 TNP 修復參照
    const { faces: targetFaces, repairedTargetFaces } = resolveTargetFaces(
      oc,
      feature,
      baseShape,
      resolveShapeByFeatureId,
      internalScope
    );

    const baseSolids = extractSolidsFromShape(oc, baseShape, internalScope);
    const hasBaseSolids = baseSolids.length > 0;

    // 3. 建立各目標曲面的包覆上下文
    const surfContexts = targetFaces.map((face) =>
      buildSurfaceWrapContext(
        oc,
        face,
        baseShape,
        hasBaseSolids,
        wrapType,
        Boolean(feature.isReversed),
        feature.scaleU,
        internalScope
      )
    );

    // 將單一 2D 輪廓依照曲面類型適配細分並轉為 UV 多邊形
    const mapSketchPolyToUV = (ctx: SurfaceWrapContext, rawPoly: Point2D[]): Point2D[] => {
      const subPoly = ctx.subdivideToleranceMm
        ? subdivideClosedPolygon2D(rawPoly, ctx.subdivideToleranceMm)
        : rawPoly;
      return subPoly.map((pt) => ctx.mapPointToUV(pt.x, pt.y));
    };

    // 模式一：SCRIBE 蝕刻分面
    if (wrapMethod === 'SCRIBE') {
      const faceWirePairs: Array<{
        face: TopoDS_Face;
        wires: TopoDS_Wire[];
        ctx: SurfaceWrapContext;
        uvLoops: Point2D[][];
      }> = [];

      for (const ctx of surfContexts) {
        const hBaseSurf = ctx.buildOffsetSurfaceHandle(0);
        const wires: TopoDS_Wire[] = [];
        const uvLoops: Point2D[][] = [];

        for (const grp of loopGroups) {
          const outerUV = mapSketchPolyToUV(ctx, grp.outer);
          uvLoops.push(outerUV);
          wires.push(buildUVWireAndFace(oc, hBaseSurf, outerUV, internalScope).wire);

          for (const hole of grp.holes) {
            const holeUV = mapSketchPolyToUV(ctx, hole);
            uvLoops.push(holeUV);
            wires.push(buildUVWireAndFace(oc, hBaseSurf, holeUV, internalScope).wire);
          }
        }
        faceWirePairs.push({ face: ctx.face, wires, ctx, uvLoops });
      }

      const rawSplit = executeScribeOnTarget(oc, baseShape, faceWirePairs, internalScope);
      internalScope.track(rawSplit);
      const unified = unifySameDomain(oc, rawSplit, internalScope, false, false, false);
      const finalShape = unified && !unified.IsNull() ? unified : rawSplit;

      internalScope.untrack(finalShape);
      return {
        resultShape: scope.track(finalShape),
        repairedTargetFaces,
      };
    }

    // 模式二 / 三：EMBOSS（外浮雕）與 DEBOSS（內凹雕）
    const eps = Math.min(0.15, Math.max(0.02, depth * 0.05));
    const deltaInner = wrapMethod === 'EMBOSS' ? -eps : -depth;
    const deltaOuter = wrapMethod === 'EMBOSS' ? depth : eps;

    const allToolSolids: TopoDS_Solid[] = [];

    for (const ctx of surfContexts) {
      const hInnerSurf = ctx.buildOffsetSurfaceHandle(deltaInner);
      const hOuterSurf = ctx.buildOffsetSurfaceHandle(deltaOuter);

      for (const grp of loopGroups) {
        const outerUV = mapSketchPolyToUV(ctx, grp.outer);
        const outerSolid = buildBandSolidFromLoop(
          oc,
          hInnerSurf,
          hOuterSurf,
          outerUV,
          internalScope
        );

        if (grp.holes.length === 0) {
          allToolSolids.push(outerSolid);
          continue;
        }

        // 若包含內孔（如字母 'O'/'A'/'D'/'0'/'8' 或中空徽章），延伸穿透內外包覆面並逐一差集確保徹底挖空
        const holeMargin = Math.min(0.2, Math.max(0.05, depth * 0.08));
        const hHoleInner = ctx.buildOffsetSurfaceHandle(deltaInner - holeMargin);
        const hHoleOuter = ctx.buildOffsetSurfaceHandle(deltaOuter + holeMargin);
        let hollowedGroupShape: TopoDS_Shape = outerSolid;
        for (const holePoly of grp.holes) {
          const holeSolid = buildBandSolidFromLoop(
            oc,
            hHoleInner,
            hHoleOuter,
            mapSketchPolyToUV(ctx, holePoly),
            internalScope
          );
          hollowedGroupShape = internalScope.track(
            cutShapes(oc, hollowedGroupShape, holeSolid, internalScope)
          );
        }
        const hollowedSolids = extractSolidsFromShape(oc, hollowedGroupShape, internalScope);
        for (const hs of hollowedSolids) {
          allToolSolids.push(internalScope.track(oc.TopoDS.Solid_1(hs)));
        }
      }
    }

    if (allToolSolids.length === 0) {
      throw new Error(`EMBOSS_WRAP「${feature.name}」未產出任何有效浮雕或雕刻工具實心。`);
    }

    const previewTool =
      allToolSolids.length === 1
        ? allToolSolids[0]
        : internalScope.track(combineShapesIntoCompound(oc, allToolSolids, internalScope));

    if (!hasBaseSolids) {
      // 若目標為獨立開放自由曲面而非實體，EMBOSS/DEBOSS 直接產出包覆浮雕實心本體
      internalScope.untrack(previewTool);
      return {
        resultShape: scope.track(previewTool),
        repairedTargetFaces,
      };
    }

    const finalResult = applyToolSolidsToBase(
      oc,
      baseShape,
      allToolSolids,
      wrapMethod,
      internalScope
    );

    internalScope.untrack(previewTool);
    internalScope.untrack(finalResult);
    return {
      resultShape: scope.track(finalResult),
      toolShape: scope.track(previewTool),
      repairedTargetFaces,
    };
  } finally {
    internalScope.dispose();
  }
}
