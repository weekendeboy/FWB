import { getOcctEnumToken } from '../occtCompat';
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
import type { ThickSolidFaceOverride } from '../../../types/features';
import { SHELL_V2_OPTIONS } from '../../../types/worker-rpc';
import { normalizeInputIfBloated } from './booleanOps/booleanToleranceAndCutHealing';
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
  type ShellExecutionBudget,
  createShellExecutionBudget,
  remainingBudgetMs,
  isBudgetExhausted,
  computeShapeVolume,
  canSolidAccommodateThickness,
  shellSingleSolidClosed,
  isShapeValid,
  collectFacesWithTopology,
  passesThickSolidSanityChecks,
  tryMakeThickSolidWithSanityCheck,
  verifyFallbackShellGeometry,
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
  scope: OCCTScope,
  faceThicknessOverrides?: ThickSolidFaceOverride[]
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
  const inVal = getOcctEnumToken(oc.TopAbs_State.TopAbs_IN);
  const outVal = getOcctEnumToken(oc.TopAbs_State.TopAbs_OUT);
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
      let stateVal: ReturnType<typeof getOcctEnumToken>;
      if (isIdentity || !trsf) {
        cls.Perform(node, probeTol);
        stateVal = getOcctEnumToken(cls.State());
      } else {
        const pnt = node.Transformed(trsf);
        cls.Perform(pnt, probeTol);
        stateVal = getOcctEnumToken(cls.State());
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
      const stateVal = getOcctEnumToken(cls.State());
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

  const gateB = verifyFallbackShellGeometry(
    oc,
    originalSolid,
    unifiedCut,
    openFaces,
    effectiveOffset,
    faceThicknessOverrides,
    scope
  );
  if (!gateB.ok) {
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
    budget?: ShellExecutionBudget;
    optionsBitmask?: number;
    openingFaceIndices?: number[];
    faceThicknessOverrides?: ThickSolidFaceOverride[];
  }
): TopoDS_Shape {
  const internalScope = new OCCTScope();
  try {
    const budget = options?.budget ?? createShellExecutionBudget(options?.deadlineMs);
    const startMs = budget ? budget.startedAtMs : performance.now();
    const budgetMs = budget ? budget.totalBudgetMs : 0;
    const optionsBitmask = options?.optionsBitmask ?? 0;
    let lastFallbackRejectReason: string | null = null;
    let v2TriedArcNonInterOnOriginal = false;
    let v2TriedArcNonInterOnNormalized = false;
    const isStageCSolveFailure = (code: number): boolean =>
      code === -4 || code === -5 || code === -6;

    // 0. 若新版自編 WASM 已載入 FwcKernelFacade.ShellSolidV2Shape，優先走單一 C++ 預檢＋軟逾時管線
    if (
      options?.openingFaceIndices &&
      oc.FwcKernelFacade &&
      typeof oc.FwcKernelFacade.ShellSolidV2Shape === 'function'
    ) {
      if (isBudgetExhausted(budget, 150)) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded before ShellSolidV2Shape.`
        );
      }
      const v2BudgetMs = budget ? Math.max(1, Math.floor(remainingBudgetMs(budget))) : 2800;
      const v2Res = internalScope.track(
        oc.FwcKernelFacade.ShellSolidV2Shape(
          solid,
          options.openingFaceIndices.join(','),
          effectiveOffset,
          closingTolerance,
          v2BudgetMs,
          optionsBitmask
        )
      );
      if (v2Res.IsOk()) {
        const v2Shape = internalScope.track(v2Res.Shape());
        if (v2Shape && !v2Shape.IsNull()) {
          const cleaned = normalizeInputIfBloated(oc, v2Shape, internalScope);
          if (cleaned !== v2Shape) {
            internalScope.untrack(cleaned);
            return cleaned;
          }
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
      if (isStageCSolveFailure(v2Res.StatusCode())) {
        if ((optionsBitmask & SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC) !== 0) {
          v2TriedArcNonInterOnNormalized = true;
        } else {
          v2TriedArcNonInterOnOriginal = true;
        }
      }
      if (isBudgetExhausted(budget, 150)) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded after ShellSolidV2Shape.`
        );
      }
      if (
        (optionsBitmask & SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC) !== 0 &&
        !isBudgetExhausted(budget, 150)
      ) {
        const unnormBitmask = optionsBitmask & ~SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC;
        const unnormBudgetMs = budget ? Math.max(1, Math.floor(remainingBudgetMs(budget))) : 2800;
        const unnormRes = internalScope.track(
          oc.FwcKernelFacade.ShellSolidV2Shape(
            solid,
            options.openingFaceIndices.join(','),
            effectiveOffset,
            closingTolerance,
            unnormBudgetMs,
            unnormBitmask
          )
        );
        if (unnormRes.IsOk()) {
          const unnormShape = internalScope.track(unnormRes.Shape());
          if (unnormShape && !unnormShape.IsNull()) {
            const cleaned = normalizeInputIfBloated(oc, unnormShape, internalScope);
            if (cleaned !== unnormShape) {
              internalScope.untrack(cleaned);
              return cleaned;
            }
            internalScope.untrack(unnormShape);
            return unnormShape;
          }
        }
        if (unnormRes.TimedOut() || unnormRes.StatusCode() === -1) {
          throw new Error(
            unnormRes.ErrorMessage() ||
              `ThickSolid (Shell) aborted by un-normalized ShellSolidV2 guard (status=${unnormRes.StatusCode()})`
          );
        }
        if (isStageCSolveFailure(unnormRes.StatusCode())) {
          v2TriedArcNonInterOnOriginal = true;
        }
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
      if (isBudgetExhausted(budget, 150)) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded before normalization.`
        );
      }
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
    if (isBudgetExhausted(budget, 150)) {
      throw new Error(
        `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded before fast Arc attempt.`
      );
    }
    const fastArcModes: ReadonlyArray<boolean> =
      workSolid === solid
        ? v2TriedArcNonInterOnOriginal
          ? [true]
          : [false, true]
        : v2TriedArcNonInterOnNormalized
          ? [true]
          : [false, true];
    const fastArc = tryMakeThickSolidWithSanityCheck(
      oc,
      workSolid,
      workOpeningFaces,
      effectiveOffset,
      closingTolerance,
      internalScope,
      [oc.GeomAbs_JoinType.GeomAbs_Arc],
      budget,
      fastArcModes
    );
    if (fastArc) {
      return fastArc;
    }

    if (workSolid !== solid && !isBudgetExhausted(budget, 150)) {
      const fastArcUnnorm = tryMakeThickSolidWithSanityCheck(
        oc,
        solid,
        solidOpeningFaces,
        effectiveOffset,
        closingTolerance,
        internalScope,
        [oc.GeomAbs_JoinType.GeomAbs_Arc],
        budget,
        v2TriedArcNonInterOnOriginal ? [true] : [false, true]
      );
      if (fastArcUnnorm) {
        return fastArcUnnorm;
      }
    }

    if (budget) {
      budget.nativeFastFailed = true;
    }

    // 1.5 快速路徑失敗後之高風險守衛（即使未設 deadlineMs 亦不進入 20 秒級 Defeature/Intersection 瀑布）
    if (preflight.hasNonCoplanarCreaseOpening && preflight.nonAnalyticFaceCount > 0) {
      throw new Error(
        `ThickSolid (Shell) preflight guard: non-coplanar crease opening on non-analytic surface (riskFlags=${preflight.riskFlags}) blocked deep intersection cascade after ${Math.round(performance.now() - startMs)} ms.`
      );
    }

    // 僅於原生快速失敗且預算未耗盡時才允許進入 Defeature / Pocket / Flange 替代法
    if (isBudgetExhausted(budget, 150)) {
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
        internalScope,
        budget
      );

      if (isBudgetExhausted(budget, 150)) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded after flange pruning.`
        );
      }

      if (pruneRes.hasDefeaturedPrune) {
        const coreOpen = matchFacesOnShape(oc, pruneRes.coreSolid, unifiedOpen, internalScope);
        let coreRes = shellCoreWithPocketFallback(
          oc,
          pruneRes.coreSolid,
          coreOpen,
          effectiveOffset,
          closingTolerance,
          internalScope,
          undefined,
          budget
        );
        if (!coreRes && !isBudgetExhausted(budget, 150)) {
          coreRes = shellWithCollapsingFilletDefeatureFallback(
            oc,
            pruneRes.coreSolid,
            coreOpen,
            effectiveOffset,
            closingTolerance,
            internalScope,
            budget
          );
        }
        if (!coreRes && isBudgetExhausted(budget, 150)) {
          throw new Error(
            `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded during core shell fallback.`
          );
        }

        if (coreRes) {
          internalScope.track(coreRes);
          if (pruneRes.flangeExtractionValid && pruneRes.flanges.length > 0) {
            let fused: TopoDS_Shape = coreRes;
            let fuseDone = true;
            for (const fl of pruneRes.flanges) {
              if (isBudgetExhausted(budget)) {
                fuseDone = false;
                break;
              }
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
                const gateB = verifyFallbackShellGeometry(
                  oc,
                  workSolid,
                  fused,
                  workOpeningFaces,
                  effectiveOffset,
                  options?.faceThicknessOverrides,
                  internalScope
                );
                if (gateB.ok) {
                  internalScope.untrack(fused);
                  return fused;
                }
                lastFallbackRejectReason = `flange-fuse rejected: ${gateB.reasons.join('; ')}`;
              }
            }
          }

          if (isBudgetExhausted(budget, 150)) {
            throw new Error(
              `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded before cavity subtraction.`
            );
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
            internalScope,
            options?.faceThicknessOverrides
          );
          if (cavSubResult) {
            return cavSubResult;
          }
        }
      }

      // 3. 未觸發薄凸緣抽離或上述路徑未收斂時，補跑 GeomAbs_Intersection 與無凸緣容錯管線
      if (isBudgetExhausted(budget, 150)) {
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
          [oc.GeomAbs_JoinType.GeomAbs_Intersection],
          budget
        );
        if (fastInter) {
          internalScope.track(fastInter);
          const gateB = verifyFallbackShellGeometry(
            oc,
            workSolid,
            fastInter,
            workOpeningFaces,
            effectiveOffset,
            options?.faceThicknessOverrides,
            internalScope
          );
          if (gateB.ok) {
            internalScope.untrack(fastInter);
            return fastInter;
          }
          lastFallbackRejectReason = `intersection fallback rejected: ${gateB.reasons.join('; ')}`;
        }
      }

      if (isBudgetExhausted(budget, 150)) {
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
        fallbackJoinTypes,
        budget
      );
      if (!res && !isBudgetExhausted(budget, 150)) {
        res = shellWithCollapsingFilletDefeatureFallback(
          oc,
          unified,
          unifiedOpen,
          effectiveOffset,
          closingTolerance,
          internalScope,
          budget
        );
      }
      if (!res && isBudgetExhausted(budget, 150)) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded during Pocket/Defeature fallback.`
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
          const gateB = verifyFallbackShellGeometry(
            oc,
            workSolid,
            out,
            workOpeningFaces,
            effectiveOffset,
            options?.faceThicknessOverrides,
            internalScope
          );
          if (gateB.ok) {
            internalScope.untrack(out);
            return out;
          }
          lastFallbackRejectReason = `pocket/defeature fallback rejected: ${gateB.reasons.join('; ')}`;
        }
      }
    } else if (oc.GeomAbs_JoinType.GeomAbs_Intersection) {
      if (isBudgetExhausted(budget, 150)) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budgetMs} ms) exceeded before outward Intersection fallback.`
        );
      }
      const fastInter = tryMakeThickSolidWithSanityCheck(
        oc,
        workSolid,
        workOpeningFaces,
        effectiveOffset,
        closingTolerance,
        internalScope,
        [oc.GeomAbs_JoinType.GeomAbs_Intersection],
        budget
      );
      if (fastInter) {
        internalScope.track(fastInter);
        const gateB = verifyFallbackShellGeometry(
          oc,
          workSolid,
          fastInter,
          workOpeningFaces,
          effectiveOffset,
          options?.faceThicknessOverrides,
          internalScope
        );
        if (gateB.ok) {
          internalScope.untrack(fastInter);
          return fastInter;
        }
        lastFallbackRejectReason = `outward intersection fallback rejected: ${gateB.reasons.join('; ')}`;
      }
    }

    throw new Error(
      lastFallbackRejectReason
        ? `ThickSolid (Shell) operation failed verification: ${lastFallbackRejectReason}`
        : `ThickSolid (Shell) operation failed: thickness (${Math.abs(effectiveOffset)} mm) may exceed model dimensions or create self-intersections.`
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

  // 單一不可重置預算實例：全流程（原生、逐組、整批、反向、口袋/凸緣退路、多實體迴圈）共用
  const budget = createShellExecutionBudget(deadlineMs);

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

  const shellOpenWithBudget = (
    inst: OpenCascadeInstance,
    target: TopoDS_Shape,
    faces: TopoDS_Face[],
    offset: number,
    tol: number
  ): TopoDS_Shape =>
    shellSingleSolidOpen(inst, target, faces, offset, tol, { budget });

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
            shellSingleSolidOpenFn: shellOpenWithBudget,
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
          scope,
          budget
        );
      }
      return shellSingleSolidOpen(
        oc,
        targetSolid,
        resolvedOpeningFaces,
        effectiveOffset,
        closingTolerance,
        {
          budget,
          optionsBitmask,
          openingFaceIndices: resolvedOpeningIndices,
        }
      );
    }

    // 多 Solid 複合體 (P2-10)：針對各 Solid 分別套用薄殼並以 BRep_Builder 重組為 TopoDS_Compound
    const resultSolids: TopoDS_Shape[] = [];
    let processedCount = 0;

    for (const solid of solids) {
      if (isBudgetExhausted(budget, 150)) {
        throw new Error(
          `ThickSolid (Shell) soft deadline (${budget?.totalBudgetMs ?? 0} ms) exceeded during multi-solid loop.`
        );
      }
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
                    shellSingleSolidOpenFn: shellOpenWithBudget,
                  },
                  scope
                )
              : shellSingleSolidOpen(
                  oc,
                  solid,
                  solidOpeningFaces,
                  effectiveOffset,
                  closingTolerance,
                  { budget }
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
                    shellSingleSolidOpenFn: shellOpenWithBudget,
                  },
                  scope
                )
              : shellSingleSolidClosed(
                  oc,
                  solid,
                  effectiveOffset,
                  closingTolerance,
                  scope,
                  budget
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
