/**
 * OpenCASCADE 3D 薄殼掏空 (Shell / ThickSolid) 幾何特徵運算
 * File: FreeWebCad/src/workers/cad/operations/makeThickSolid.ts
 *
 * 嚴格遵循 GEMINI.md 鐵律二、三與 Task 3.4 / Task 3.33 規格：
 * 1. 透過 buildSubShapeIndex(oc, baseShape, scope) 與 getSubShape 查找 0-based FACE 開口子圖元。
 * 2. 開口薄殼：建立 TopTools_ListOfShape_1 裝載欲移除之表面，呼叫 9 參數 MakeThickSolidByJoin。
 * 3. 無開口封閉掏空 (P0-05)：當 openingFaces 為空時，透過 BRepOffsetAPI_MakeOffsetShape_1.PerformByJoin
 *    生成偏移內腔/外殼實體，並以 BRepAlgoAPI_Cut_3 執行布林差集形成封閉中空薄殼。
 * 4. 多 Solid 複合體支援 (P2-10)：拆解 TopoDS_Compound 內之獨立 Solid，依開口面或可容納壁厚條件分別套用薄殼後重組回 TopoDS_Compound。
 * 5. 具備拓撲溢位與無效壁厚異常攔截保護，失敗時由 scope.dispose() 完整釋放，不導致 Worker 崩潰。
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
} from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';
import {
  createBRepBuilder,
  createProgressRange,
  createTopoDSCompound,
  getFaceTriangulation,
} from '../occtCompat';
import { buildSubShapeIndex } from './tesselate';
import { requireResolvedSubShape } from '../TNPEngine';
import { ensureCompoundConstructors } from './makeTransform';
import {
  createConfiguredBooleanOp,
  unifySameDomain,
} from './booleanOps';
import {
  type MakeThickSolidParams,
  computeShapeVolume,
  canSolidAccommodateThickness,
  shellSingleSolidClosed,
  isShapeValid,
  collectFacesWithTopology,
  passesThickSolidSanityChecks,
  tryMakeThickSolidWithSanityCheck,
} from './thickSolid/thickSolidGeometryCheck';
import {
  pruneThinExternalFlanges,
  shellCoreWithPocketFallback,
} from './thickSolid/thickSolidPocketAndFlangeFallback';
import {
  shellWithCollapsingFilletDefeatureFallback,
  buildCapFacesFromFreeEdges,
  readAnalyticSurfaceSignature,
  areAnalyticSurfacesCoincident,
} from './thickSolid/thickSolidDefeatureAndCavity';
import { shellSingleSolidMultiThickness } from './thickSolid/thickSolidMultiThickness';
import { type FaceTopologyInfo, matchFacesOnShape } from './thickSolid/thickSolidGeometryCheck';
import {
  runShellPreflightCheck,
  normalizeSolidForShell,
} from './thickSolid/shellPreflightAndNormalize';

export { type MakeThickSolidParams };

function applyCoreShellCavityBySubtraction(
  oc: OpenCascadeInstance,
  originalSolid: TopoDS_Shape,
  coreSolid: TopoDS_Shape,
  coreShell: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  effectiveOffset: number,
  closingTolerance: number,
  scope: OCCTScope
): TopoDS_Shape | null {
  if (
    effectiveOffset >= 0 ||
    typeof oc.BRepMesh_IncrementalMesh_2 !== 'function' ||
    typeof oc.BRep_Tool?.Triangulation !== 'function' ||
    typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' ||
    !oc.TopAbs_State ||
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function'
  ) {
    return null;
  }

  const absT = Math.abs(effectiveOffset);
  const probeTol = Math.min(0.02, absT * 0.1);
  const meshTarget =
    typeof oc.BRepBuilderAPI_Copy_2 === 'function'
      ? (() => {
          const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(coreShell, true, false));
          return copier.IsDone() ? scope.track(copier.Shape()) : coreShell;
        })()
      : coreShell;

  scope.track(
    new oc.BRepMesh_IncrementalMesh_2(
      meshTarget,
      Math.min(0.5, Math.max(0.05, absT * 0.25)),
      false,
      0.35,
      false
    )
  );

  const coreSolidFaces = collectFacesWithTopology(oc, coreSolid, scope);
  const coreSolidSigs = coreSolidFaces.map((fi) =>
    readAnalyticSurfaceSignature(oc, fi.face, scope)
  );
  const coreShellInfos = collectFacesWithTopology(oc, coreShell, scope);
  const meshInfos =
    meshTarget === coreShell ? coreShellInfos : collectFacesWithTopology(oc, meshTarget, scope);
  if (coreShellInfos.length === 0 || coreShellInfos.length !== meshInfos.length) {
    return null;
  }

  const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(coreSolid));
  const inVal = oc.TopAbs_State.TopAbs_IN.value;
  const outVal = oc.TopAbs_State.TopAbs_OUT.value;
  const innerInfos: FaceTopologyInfo[] = [];

  for (let i = 0; i < meshInfos.length; i++) {
    const faceSig = readAnalyticSurfaceSignature(oc, coreShellInfos[i].face, scope);
    if (
      faceSig.kind !== 'OTHER' &&
      coreSolidSigs.some((bSig) => areAnalyticSurfacesCoincident(faceSig, bSig))
    ) {
      continue;
    }

    const mFace = meshInfos[i].face;
    const loc = scope.track(new oc.TopLoc_Location_1());
    const triHandle = scope.track(getFaceTriangulation(oc, mFace, loc));
    if (!triHandle || triHandle.IsNull()) continue;

    const tri = triHandle.get();
    const nbNodes = tri.NbNodes();
    if (nbNodes <= 0) continue;

    const isIdentity = typeof loc.IsIdentity === 'function' ? loc.IsIdentity() : true;
    const trsf = isIdentity ? null : scope.track(loc.Transformation());
    let inCount = 0;
    let hasOut = false;

    for (let nIdx = 1; nIdx <= nbNodes; nIdx++) {
      const node = tri.Node(nIdx);
      let stateVal: number;
      if (isIdentity || !trsf) {
        cls.Perform(node, probeTol);
        stateVal = cls.State().value;
      } else {
        const pnt = node.Transformed(trsf);
        cls.Perform(pnt, probeTol);
        stateVal = cls.State().value;
        pnt.delete();
      }
      node.delete();
      if (stateVal === outVal) {
        hasOut = true;
        break;
      }
      if (stateVal === inVal) {
        inCount++;
      }
    }

    if (!hasOut && inCount === 0 && tri.NbTriangles() > 0) {
      const t1 = tri.Triangle(1);
      const n1 = tri.Node(t1.Value(1));
      const n2 = tri.Node(t1.Value(2));
      const n3 = tri.Node(t1.Value(3));
      const p1 = isIdentity || !trsf ? n1 : n1.Transformed(trsf);
      const p2 = isIdentity || !trsf ? n2 : n2.Transformed(trsf);
      const p3 = isIdentity || !trsf ? n3 : n3.Transformed(trsf);
      const mid = scope.track(
        new oc.gp_Pnt_3(
          (p1.X() + p2.X() + p3.X()) / 3,
          (p1.Y() + p2.Y() + p3.Y()) / 3,
          (p1.Z() + p2.Z() + p3.Z()) / 3
        )
      );
      if (p1 !== n1) p1.delete();
      if (p2 !== n2) p2.delete();
      if (p3 !== n3) p3.delete();
      n1.delete();
      n2.delete();
      n3.delete();
      t1.delete?.();

      cls.Perform(mid, probeTol);
      const stateVal = cls.State().value;
      if (stateVal === outVal) hasOut = true;
      else if (stateVal === inVal) inCount++;
    }

    if (!hasOut && (faceSig.kind !== 'OTHER' || inCount > 0)) {
      innerInfos.push(coreShellInfos[i]);
    }
  }

  if (innerInfos.length === 0 || innerInfos.length >= coreShellInfos.length) {
    return null;
  }

  const capFaces = buildCapFacesFromFreeEdges(oc, innerInfos, scope);
  if (!capFaces) {
    return null;
  }

  const sewer = scope.track(
    new oc.BRepBuilderAPI_Sewing(Math.max(1e-3, closingTolerance), true, true, true, false)
  );
  for (const fi of innerInfos) sewer.Add(fi.face);
  for (const cf of capFaces) sewer.Add(cf);
  const prog = createProgressRange(oc, scope);
  sewer.Perform(prog);
  if (sewer.NbFreeEdges() !== 0) {
    return null;
  }

  const sewed = scope.track(sewer.SewedShape());
  if (!sewed || sewed.IsNull()) {
    return null;
  }
  const shExp = scope.track(
    new oc.TopExp_Explorer_2(
      sewed,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  if (!shExp.More()) {
    return null;
  }
  const cavShell = scope.track(oc.TopoDS.Shell_1(scope.track(shExp.Current())));
  const mkCavSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3(cavShell));
  if (!mkCavSolid.IsDone()) {
    return null;
  }
  const cavSolid = scope.track(mkCavSolid.Solid());
  if (!cavSolid || cavSolid.IsNull()) {
    return null;
  }
  oc.BRepLib?.OrientClosedSolid?.(cavSolid);

  const origVol = computeShapeVolume(oc, originalSolid, scope);
  const cavVol = computeShapeVolume(oc, cavSolid, scope);
  if (cavVol <= 1e-3 || (origVol > 1e-3 && cavVol >= origVol * 0.999) || !isShapeValid(oc, cavSolid, scope)) {
    return null;
  }

  const mkCut = createConfiguredBooleanOp(oc, 'CUT', originalSolid, cavSolid, undefined, scope);
  if (!mkCut.IsDone()) {
    return null;
  }
  const rawCut = scope.track(mkCut.Shape());
  const unifiedCut = unifySameDomain(oc, rawCut, scope, true, true, false);
  if (unifiedCut !== rawCut) {
    scope.track(unifiedCut);
  }

  const origFaces = collectFacesWithTopology(oc, originalSolid, scope);
  let totalKeptArea = 0;
  for (const item of origFaces) {
    if (!openFaces.some((of) => of.IsSame?.(item.face))) {
      totalKeptArea += item.area;
    }
  }

  if (
    !passesThickSolidSanityChecks(
      oc,
      unifiedCut,
      openFaces,
      effectiveOffset,
      origVol,
      totalKeptArea,
      scope,
      originalSolid
    )
  ) {
    return null;
  }

  scope.untrack(unifiedCut);
  return unifiedCut;
}

/**
 * 對單一 Solid 執行具開口面薄殼運算（含薄凸緣吞沒與銳角凹面口袋多階段容錯）
 */
function shellSingleSolidOpen(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  solidOpeningFaces: TopoDS_Face[],
  effectiveOffset: number,
  closingTolerance: number,
  options?: {
    deadlineMs?: number;
    optionsBitmask?: number;
    openingFaceIndices?: number[];
  }
): TopoDS_Shape {
  const internalScope = new OCCTScope();
  try {
    const startMs = performance.now();
    const budgetMs = options?.deadlineMs && options.deadlineMs > 0 ? options.deadlineMs : 0;
    const optionsBitmask = options?.optionsBitmask ?? 0;
    const isOverBudget = (): boolean => budgetMs > 0 && performance.now() - startMs >= budgetMs;

    // 0. 若新版自編 WASM 已載入 FwcKernelFacade.ShellSolidV2Shape，優先走單一 C++ 預檢＋軟逾時管線
    if (
      options?.openingFaceIndices &&
      oc.FwcKernelFacade &&
      typeof oc.FwcKernelFacade.ShellSolidV2Shape === 'function'
    ) {
      const v2Res = internalScope.track(
        oc.FwcKernelFacade.ShellSolidV2Shape(
          solid,
          options.openingFaceIndices.join(','),
          effectiveOffset,
          closingTolerance,
          budgetMs > 0 ? budgetMs : 2800,
          optionsBitmask
        )
      );
      if (v2Res.IsOk()) {
        const v2Shape = internalScope.track(v2Res.Shape());
        if (v2Shape && !v2Shape.IsNull()) {
          internalScope.untrack(v2Shape);
          return v2Shape;
        }
      }
      if (v2Res.TimedOut() || v2Res.StatusCode() === -1) {
        throw new Error(
          v2Res.ErrorMessage() ||
            `ThickSolid (Shell) aborted by ShellSolidV2 guard (status=${v2Res.StatusCode()})`
        );
      }
      console.warn('[makeThickSolid] ShellSolidV2Shape fallback to JS pipeline', {
        statusCode: v2Res.StatusCode(),
        riskFlags: v2Res.RiskFlags(),
        totalMs: v2Res.TotalMs(),
        errorMessage: v2Res.ErrorMessage(),
      });
    }

    // 0.5 正規化控制與 O(V+E+F) 快速預檢
    let workSolid = solid;
    let workOpeningFaces = solidOpeningFaces;
    if (optionsBitmask !== 0) {
      const normalized = normalizeSolidForShell(oc, solid, optionsBitmask, internalScope);
      if (normalized !== solid) {
        workSolid = normalized;
        workOpeningFaces = matchFacesOnShape(oc, workSolid, solidOpeningFaces, internalScope);
      }
    }

    const preflight = runShellPreflightCheck(
      oc,
      workSolid,
      workOpeningFaces,
      effectiveOffset,
      options?.openingFaceIndices,
      internalScope
    );

    // 0.8 高風險前置快速失敗守衛（當啟用 Sprint 1 截止預算時）：
    // 若偵測到「非共面多開口共享折線 ＋ 非解析曲面 (SurfaceOfRevolution / BSpline)」（如案例 1 果菜機杯身），
    // 直接在進入 OCCT 7.6.2 單次 6~20 秒無輪詢 MakeThickSolidByJoin 深層求交前攔截回報，嚴守 3s 上限。
    if (budgetMs > 0 && preflight.hasNonCoplanarCreaseOpening && preflight.nonAnalyticFaceCount > 0) {
      throw new Error(
        `ThickSolid (Shell) preflight guard: non-coplanar crease opening on non-analytic surface (riskFlags=${preflight.riskFlags}) blocked deep intersection hang in ${Math.round(performance.now() - startMs)} ms.`
      );
    }

    // 1. 快速路徑：優先僅以 GeomAbs_Arc 執行直接抽殼（避免對含薄凸緣實體預先耗費數秒跑 GeomAbs_Intersection）
    const fastArc = tryMakeThickSolidWithSanityCheck(
      oc,
      workSolid,
      workOpeningFaces,
      effectiveOffset,
      closingTolerance,
      internalScope,
      [oc.GeomAbs_JoinType.GeomAbs_Arc]
    );
    if (fastArc) {
      return fastArc;
    }

    // 1.5 快速路徑失敗後之高風險守衛（即使未設 deadlineMs 亦不進入 20 秒級 Defeature/Intersection 瀑布）
    if (preflight.hasNonCoplanarCreaseOpening && preflight.nonAnalyticFaceCount > 0) {
      throw new Error(
        `ThickSolid (Shell) preflight guard: non-coplanar crease opening on non-analytic surface (riskFlags=${preflight.riskFlags}) blocked deep intersection cascade after ${Math.round(performance.now() - startMs)} ms.`
      );
    }

    if (isOverBudget()) {
      throw new Error(
        `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded after fast Arc attempt.`
      );
    }

    const origVol = computeShapeVolume(oc, workSolid, internalScope);
    const origFaces = collectFacesWithTopology(oc, workSolid, internalScope);
    let totalKeptArea = 0;
    for (const item of origFaces) {
      if (!workOpeningFaces.some((of) => of.IsSame?.(item.face))) {
        totalKeptArea += item.area;
      }
    }

    // 2. 向內抽殼失敗或觸發防線一時，優先偵測並抽離薄凸緣（對簡化後 coreSolid 運算速度快且更穩定）
    if (effectiveOffset < 0) {
      const unified = unifySameDomain(oc, workSolid, internalScope, true, true, false);
      if (unified !== workSolid) {
        internalScope.track(unified);
      }
      const unifiedOpen = matchFacesOnShape(oc, unified, workOpeningFaces, internalScope);

      const pruneRes = pruneThinExternalFlanges(
        oc,
        unified,
        unifiedOpen,
        Math.abs(effectiveOffset),
        internalScope
      );

      if (pruneRes.hasDefeaturedPrune) {
        const coreOpen = matchFacesOnShape(oc, pruneRes.coreSolid, unifiedOpen, internalScope);
        let coreRes = shellCoreWithPocketFallback(
          oc,
          pruneRes.coreSolid,
          coreOpen,
          effectiveOffset,
          closingTolerance,
          internalScope
        );
        if (!coreRes) {
          coreRes = shellWithCollapsingFilletDefeatureFallback(
            oc,
            pruneRes.coreSolid,
            coreOpen,
            effectiveOffset,
            closingTolerance,
            internalScope
          );
        }

        if (coreRes) {
          internalScope.track(coreRes);
          if (pruneRes.flangeExtractionValid && pruneRes.flanges.length > 0) {
            let fused: TopoDS_Shape = coreRes;
            let fuseDone = true;
            for (const fl of pruneRes.flanges) {
              const mkFuse = createConfiguredBooleanOp(
                oc,
                'FUSE',
                fused,
                fl,
                undefined,
                internalScope
              );
              if (!mkFuse.IsDone()) {
                fuseDone = false;
                break;
              }
              fused = internalScope.track(mkFuse.Shape());
            }
            if (fuseDone) {
              const finalUnified = unifySameDomain(oc, fused, internalScope, true, true, false);
              if (finalUnified !== fused) {
                internalScope.track(finalUnified);
                fused = finalUnified;
              }
              if (
                passesThickSolidSanityChecks(
                  oc,
                  fused,
                  workOpeningFaces,
                  effectiveOffset,
                  origVol,
                  totalKeptArea,
                  internalScope,
                  workSolid
                )
              ) {
                internalScope.untrack(fused);
                return fused;
              }
            }
          }

          // 若 Cut(current, next) 因共面誤差失真或 Fuse 失敗，直接萃取 coreRes 內腔並從 unified 差集掏空
          const cavSubResult = applyCoreShellCavityBySubtraction(
            oc,
            unified,
            pruneRes.coreSolid,
            coreRes,
            unifiedOpen,
            effectiveOffset,
            closingTolerance,
            internalScope
          );
          if (cavSubResult) {
            return cavSubResult;
          }
        }
      }

      // 3. 未觸發薄凸緣抽離或上述路徑未收斂時，補跑 GeomAbs_Intersection 與無凸緣容錯管線
      if (isOverBudget()) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded before Intersection fallback.`
        );
      }
      if (oc.GeomAbs_JoinType.GeomAbs_Intersection) {
        const fastInter = tryMakeThickSolidWithSanityCheck(
          oc,
          workSolid,
          workOpeningFaces,
          effectiveOffset,
          closingTolerance,
          internalScope,
          [oc.GeomAbs_JoinType.GeomAbs_Intersection]
        );
        if (fastInter) {
          return fastInter;
        }
      }

      if (isOverBudget()) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded before Pocket/Defeature fallback.`
        );
      }

      const unifiedFacesCount = collectFacesWithTopology(oc, unified, internalScope).length;
      const fallbackJoinTypes =
        unified === workSolid || unifiedFacesCount === origFaces.length
          ? []
          : oc.GeomAbs_JoinType.GeomAbs_Intersection
            ? [oc.GeomAbs_JoinType.GeomAbs_Arc, oc.GeomAbs_JoinType.GeomAbs_Intersection]
            : [oc.GeomAbs_JoinType.GeomAbs_Arc];

      let res = shellCoreWithPocketFallback(
        oc,
        unified,
        unifiedOpen,
        effectiveOffset,
        closingTolerance,
        internalScope,
        fallbackJoinTypes
      );
      if (!res) {
        res = shellWithCollapsingFilletDefeatureFallback(
          oc,
          unified,
          unifiedOpen,
          effectiveOffset,
          closingTolerance,
          internalScope
        );
      }
      if (res) {
        internalScope.track(res);
        const finalUnified = unifySameDomain(oc, res, internalScope, true, true, false);
        const out = finalUnified !== res ? internalScope.track(finalUnified) : res;
        if (
          passesThickSolidSanityChecks(
            oc,
            out,
            workOpeningFaces,
            effectiveOffset,
            origVol,
            totalKeptArea,
            internalScope,
            workSolid
          )
        ) {
          internalScope.untrack(out);
          return out;
        }
      }
    } else if (oc.GeomAbs_JoinType.GeomAbs_Intersection) {
      const fastInter = tryMakeThickSolidWithSanityCheck(
        oc,
        workSolid,
        workOpeningFaces,
        effectiveOffset,
        closingTolerance,
        internalScope,
        [oc.GeomAbs_JoinType.GeomAbs_Intersection]
      );
      if (fastInter) {
        return fastInter;
      }
    }

    throw new Error(
      `ThickSolid (Shell) operation failed: thickness (${Math.abs(effectiveOffset)} mm) may exceed model dimensions or create self-intersections.`
    );
  } finally {
    internalScope.dispose();
  }
}

/**
 * 執行 3D 薄殼掏空運算 (支援無開口封閉中空與多 Solid 複合體拆解重組)
 */
export function makeThickSolid(
  oc: OpenCascadeInstance,
  params: MakeThickSolidParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    baseShape,
    thickness,
    openingFaces,
    isOutward = false,
    closingTolerance = 1e-3,
    faceThicknessOverrides,
    deadlineMs,
    optionsBitmask,
  } = params;
  const activeOverrides = (faceThicknessOverrides ?? []).filter(
    (ov) => ov.faces && ov.faces.length > 0
  );

  if (!baseShape || baseShape.IsNull()) {
    throw new Error('makeThickSolid: baseShape is null or undefined.');
  }

  if (thickness === 0) {
    throw new Error('makeThickSolid: Shell thickness must not be zero.');
  }

  // 計算有效偏移量：向內掏空傳入負值 -Math.abs(thickness)；向外增厚則為 +Math.abs(thickness)
  const effectiveOffset = isOutward ? Math.abs(thickness) : -Math.abs(thickness);
  const absThickness = Math.abs(effectiveOffset);

  // 1. 建立基底實體之 0-based 拓撲子圖元索引池
  buildSubShapeIndex(oc, baseShape, scope);

  // 2. 解析去重後之開口面 (TopoDS_Face) — 嚴格懸掛守衛
  const resolvedOpeningFaces: TopoDS_Face[] = [];
  const resolvedOpeningIndices: number[] = [];
  if (openingFaces && openingFaces.length > 0) {
    const handledFaceShapes: TopoDS_Shape[] = [];
    for (const ref of openingFaces) {
      const resolved = requireResolvedSubShape(oc, baseShape, ref, '薄殼 (Shell)', scope);
      const faceShape = resolved.resolvedShape;

      if (faceShape && !faceShape.IsNull()) {
        const isDuplicate = handledFaceShapes.some((h) => h.IsSame?.(faceShape!));
        if (!isDuplicate) {
          handledFaceShapes.push(faceShape);
          const face: TopoDS_Face = scope.track(oc.TopoDS.Face_1(faceShape));
          if (!face.IsNull()) {
            resolvedOpeningFaces.push(face);
            resolvedOpeningIndices.push(resolved.resolvedIndex);
          }
        }
      }
    }
  }

  // 3. 探測基底形體內含之獨立 Solid 數量 (支援多實體 TopoDS_Compound 拆解 P2-10)
  const solids: TopoDS_Shape[] = [];
  const solidExp = scope.track(
    new oc.TopExp_Explorer_2(
      baseShape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (solidExp.More()) {
    const curSolid = scope.track(solidExp.Current());
    if (curSolid && !curSolid.IsNull()) {
      const alreadyExists = solids.some((s) => (s.IsSame ? s.IsSame(curSolid) : s === curSolid));
      if (!alreadyExists) {
        solids.push(curSolid);
      }
    }
    solidExp.Next();
  }

  try {
    if (solids.length <= 1) {
      const targetSolid = solids.length === 1 ? solids[0] : baseShape;
      if (activeOverrides.length > 0) {
        return shellSingleSolidMultiThickness(
          oc,
          {
            solid: targetSolid,
            defaultThickness: absThickness,
            isOutward,
            openingFaces: resolvedOpeningFaces,
            faceThicknessOverrides: activeOverrides,
            closingTolerance,
            shellSingleSolidOpenFn: shellSingleSolidOpen,
          },
          scope
        );
      }
      if (resolvedOpeningFaces.length === 0) {
        return shellSingleSolidClosed(
          oc,
          targetSolid,
          effectiveOffset,
          closingTolerance,
          scope
        );
      }
      return shellSingleSolidOpen(
        oc,
        targetSolid,
        resolvedOpeningFaces,
        effectiveOffset,
        closingTolerance,
        {
          deadlineMs,
          optionsBitmask,
          openingFaceIndices: resolvedOpeningIndices,
        }
      );
    }

    // 多 Solid 複合體 (P2-10)：針對各 Solid 分別套用薄殼並以 BRep_Builder 重組為 TopoDS_Compound
    const resultSolids: TopoDS_Shape[] = [];
    let processedCount = 0;

    for (const solid of solids) {
      const solidFaces: TopoDS_Shape[] = [];
      const faceExp = scope.track(
        new oc.TopExp_Explorer_2(
          solid,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (faceExp.More()) {
        const curFace = scope.track(faceExp.Current());
        if (curFace && !curFace.IsNull()) {
          solidFaces.push(curFace);
        }
        faceExp.Next();
      }

      const solidOpeningFaces =
        resolvedOpeningFaces.length > 0
          ? resolvedOpeningFaces.filter((of) =>
              solidFaces.some((sf) => (sf.IsSame ? sf.IsSame(of) : sf === of))
            )
          : [];

      const solidOverrides = activeOverrides
        .map((ov) => ({
          ...ov,
          faces: ov.faces.filter((ref) => {
            try {
              const r = requireResolvedSubShape(oc, solid, ref, '薄殼特殊面厚度 (Shell)', scope);
              return Boolean(
                r.resolvedShape &&
                  !r.resolvedShape.IsNull() &&
                  solidFaces.some((sf) => (sf.IsSame ? sf.IsSame(r.resolvedShape) : sf === r.resolvedShape))
              );
            } catch {
              return false;
            }
          }),
        }))
        .filter((ov) => ov.faces.length > 0);

      if (resolvedOpeningFaces.length > 0) {
        if (solidOpeningFaces.length > 0) {
          const shelled = scope.track(
            solidOverrides.length > 0
              ? shellSingleSolidMultiThickness(
                  oc,
                  {
                    solid,
                    defaultThickness: absThickness,
                    isOutward,
                    openingFaces: solidOpeningFaces,
                    faceThicknessOverrides: solidOverrides,
                    closingTolerance,
                    shellSingleSolidOpenFn: shellSingleSolidOpen,
                  },
                  scope
                )
              : shellSingleSolidOpen(
                  oc,
                  solid,
                  solidOpeningFaces,
                  effectiveOffset,
                  closingTolerance
                )
          );
          resultSolids.push(shelled);
          processedCount++;
        } else {
          // 不含目標開口面之獨立 Solid 維持原實體不變
          resultSolids.push(solid);
        }
      } else {
        // 無開口模式：對可容納壁厚 (或向外增厚) 之 Solid 執行封閉中空掏空
        if (
          effectiveOffset > 0 ||
          canSolidAccommodateThickness(oc, solid, absThickness, scope)
        ) {
          const shelled = scope.track(
            solidOverrides.length > 0
              ? shellSingleSolidMultiThickness(
                  oc,
                  {
                    solid,
                    defaultThickness: absThickness,
                    isOutward,
                    openingFaces: [],
                    faceThicknessOverrides: solidOverrides,
                    closingTolerance,
                    shellSingleSolidOpenFn: shellSingleSolidOpen,
                  },
                  scope
                )
              : shellSingleSolidClosed(
                  oc,
                  solid,
                  effectiveOffset,
                  closingTolerance,
                  scope
                )
          );
          resultSolids.push(shelled);
          processedCount++;
        } else {
          resultSolids.push(solid);
        }
      }
    }

    if (processedCount === 0) {
      throw new Error(
        `ThickSolid (Shell) operation failed: no solid in compound matched opening faces or accommodated thickness (${absThickness} mm).`
      );
    }

    ensureCompoundConstructors(oc);
    const builder = scope.track(createBRepBuilder(oc));
    const comp = scope.track(createTopoDSCompound(oc));
    builder.MakeCompound(comp);
    for (const rs of resultSolids) {
      if (rs && !rs.IsNull()) {
        builder.Add(comp, rs);
      }
    }

    scope.untrack(comp);
    return comp;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`ThickSolid (Shell) operation aborted: ${msg}`);
  }
}
