/**
 * 布林 Fuse / Cut / Common 與多實體批次布林執行引擎
 * File: FreeWebCad/src/workers/cad/operations/booleanOps/booleanCoreExecutor.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../../types/occ';
import { BooleanOperationType } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import {
  captureActiveBuilderEvolution,
  captureActiveEvolutionCheckpoint,
  restoreActiveEvolutionCheckpoint,
  TopoHistoryProvider,
} from '../../TNPEngine';
import { tryLocalizedBooleanFuse } from '../localizedBooleanFuse';
import {
  type BooleanOpOptions,
  BOOLEAN_FUZZY_RETRY_LADDER,
  isPlanarOnlyShape,
  isGlueEnabled,
  createConfiguredBooleanOp,
  shouldFillBooleanHistory,
  runWithBooleanFillHistory,
  isShapeTopologicallyValid,
  isHealthyCutShape,
  measureSignedVolume,
  measureSolidVolume,
  filterDegenerateSliverSolids,
} from './booleanTypesAndConfig';
import {
  trySimplifyBooleanOp,
  unifyBooleanShape,
  unifySameDomain,
  countFaces,
  healInvalidBooleanCut,
  normalizeInputIfBloated,
} from './booleanToleranceAndCutHealing';
import {
  healDegenerateSliverFaces,
  stripStrayOpenInternalShells,
} from './booleanSliverAndShellHealing';
import { type BooleanGlueMode } from './booleanTypesAndConfig';
import { sanitizeInflatedBooleanTolerances } from './booleanToleranceAndCutHealing';

interface CutAttemptOutcome {
  shape: TopoDS_Shape | null;
  healthy: boolean;
  isDone: boolean;
  hasWarnings: boolean;
  signedVol: number;
}

/**
 * 執行單次布林差集嘗試，所有暫存建構器與中間形體統一由本地 attemptScope 釋放；
 * 回傳之 `shape` 未受 attemptScope 追蹤，由呼叫端接管生命週期。
 * 當基底具正體積且 BOPAlgo 原始結果即退化為 0 面空 Compound 時立即早退，
 * 避免污染 TNP 演化歷史或浪費 Unify / Sewing 運算。
 */
function runSingleCutAttempt(
  oc: OpenCascadeInstance,
  safeBase: TopoDS_Shape,
  safeTool: TopoDS_Shape,
  baseVol: number,
  glueMode: BooleanGlueMode,
  simplify: boolean,
  options?: BooleanOpOptions
): CutAttemptOutcome {
  const attemptScope = new OCCTScope();
  try {
    const mkCut = createConfiguredBooleanOp(
      oc,
      'CUT',
      safeBase,
      safeTool,
      glueMode,
      attemptScope,
      options
    );
    if (!mkCut.IsDone()) {
      return { shape: null, healthy: false, isDone: false, hasWarnings: false, signedVol: 0 };
    }
    const hasWarnings = Boolean(
      (mkCut as unknown as { HasWarnings?: () => boolean }).HasWarnings?.()
    );
    const preSimplifyRaw = mkCut.Shape();
    if (!preSimplifyRaw || preSimplifyRaw.IsNull()) {
      return { shape: preSimplifyRaw ?? null, healthy: false, isDone: true, hasWarnings, signedVol: 0 };
    }
    if (baseVol > 1e-3 && countFaces(oc, preSimplifyRaw, attemptScope) === 0) {
      return { shape: preSimplifyRaw, healthy: false, isDone: true, hasWarnings, signedVol: 0 };
    }

    if (simplify) {
      trySimplifyBooleanOp(mkCut);
    }
    const rawShape = mkCut.Shape();
    if (!rawShape || rawShape.IsNull()) {
      if (preSimplifyRaw !== rawShape) {
        attemptScope.track(preSimplifyRaw);
      }
      return { shape: rawShape ?? null, healthy: false, isDone: true, hasWarnings, signedVol: 0 };
    }

    const rawFaces = countFaces(oc, rawShape, attemptScope);
    const rawSignedVol = rawFaces > 0 ? measureSignedVolume(oc, rawShape, attemptScope) : 0;
    const rawHasValidPositiveVol =
      rawFaces > 0 && rawSignedVol > 0 && (baseVol <= 1e-3 || rawSignedVol <= baseVol + 1e-2);

    if (shouldFillBooleanHistory(options?.fillHistory) && rawHasValidPositiveVol) {
      captureActiveBuilderEvolution(
        oc,
        safeBase,
        rawShape,
        mkCut as unknown as TopoHistoryProvider,
        attemptScope
      );
    }

    let candidate: TopoDS_Shape;
    if (simplify) {
      const unified = rawHasValidPositiveVol
        ? unifyBooleanShape(oc, rawShape, attemptScope, options?.keepShapes)
        : runWithBooleanFillHistory(false, () =>
            unifyBooleanShape(oc, rawShape, attemptScope, options?.keepShapes)
          );
      const cleaned = filterDegenerateSliverSolids(oc, unified, attemptScope);
      if (cleaned !== unified && unified !== rawShape && unified !== preSimplifyRaw) {
        attemptScope.track(unified);
      }
      candidate = healInvalidBooleanCut(oc, cleaned, preSimplifyRaw, rawShape, baseVol, attemptScope);
    } else {
      candidate = healInvalidBooleanCut(oc, rawShape, preSimplifyRaw, rawShape, baseVol, attemptScope);
    }

    const healthy = isHealthyCutShape(oc, candidate, baseVol, attemptScope);
    const signedVol = healthy ? measureSignedVolume(oc, candidate, attemptScope) : 0;
    attemptScope.untrack(candidate);
    if (preSimplifyRaw !== candidate && !preSimplifyRaw.IsNull()) {
      attemptScope.track(preSimplifyRaw);
    }
    if (rawShape !== candidate && rawShape !== preSimplifyRaw && !rawShape.IsNull()) {
      attemptScope.track(rawShape);
    }
    return { shape: candidate, healthy, isDone: true, hasWarnings, signedVol };
  } catch {
    return { shape: null, healthy: false, isDone: false, hasWarnings: false, signedVol: 0 };
  } finally {
    attemptScope.dispose();
  }
}

/**
 * 執行布林差集主路徑與漸進式模糊容差 (SetFuzzyValue) 復原階梯：
 * 預設先以精確容差 (FuzzyValue = 0) 運算，零額外開銷；
 * 若結果為空 Compound / 負體積 / 拓撲無效，或因近共面容差警告導致靜默未切除 (`HasWarnings` 且體積與基底幾乎相等)，
 * 依序嘗試 BOOLEAN_FUZZY_RETRY_LADDER，命中首個健康且有效切除之正向實體即採用。
 */
function executeCutWithFuzzyFallback(
  oc: OpenCascadeInstance,
  safeBase: TopoDS_Shape,
  safeTool: TopoDS_Shape,
  baseVol: number,
  primaryGlue: BooleanGlueMode,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions
): CutAttemptOutcome {
  const beforeBestCheckpoint = captureActiveEvolutionCheckpoint();
  let best = runSingleCutAttempt(oc, safeBase, safeTool, baseVol, primaryGlue, simplify, options);
  const noOpTol = Math.max(2e-3, baseVol * 2e-8);
  const isSuspiciousNoOpCut =
    best.healthy &&
    best.hasWarnings &&
    baseVol > 1e-3 &&
    Math.abs(baseVol - best.signedVol) <= noOpTol;

  if ((!best.healthy || isSuspiciousNoOpCut) && baseVol > 1e-3 && options?.fuzzyValue === undefined) {
    const afterBestCheckpoint = isSuspiciousNoOpCut ? captureActiveEvolutionCheckpoint() : null;
    let recovered = false;
    for (const fuzzyValue of BOOLEAN_FUZZY_RETRY_LADDER) {
      restoreActiveEvolutionCheckpoint(beforeBestCheckpoint);
      const retry = runSingleCutAttempt(oc, safeBase, safeTool, baseVol, 'OFF', simplify, {
        ...options,
        fuzzyValue,
      });
      const recoversInvalid = !best.healthy && retry.healthy;
      const recoversNoOp =
        isSuspiciousNoOpCut &&
        retry.healthy &&
        !retry.hasWarnings &&
        retry.signedVol < baseVol - noOpTol;
      if ((recoversInvalid || recoversNoOp) && retry.shape && !retry.shape.IsNull()) {
        if (best.shape && !best.shape.IsNull()) {
          scope.track(best.shape);
        }
        best = retry;
        recovered = true;
        break;
      }
      if (retry.shape && !retry.shape.IsNull()) {
        scope.track(retry.shape);
      }
    }
    if (!recovered && afterBestCheckpoint) {
      restoreActiveEvolutionCheckpoint(afterBestCheckpoint);
    }
  }

  return best;
}

/**
 * 統一 5 大布林運算入口的後置收尾與拓撲防禦管線：
 * 1) 過濾退化細長實體 (`filterDegenerateSliverSolids`)
 * 2) 癒合零面積/極窄條狀退化面 (`healDegenerateSliverFaces`)
 * 3) 清理異常未閉合 INTERNAL/EXTERNAL 游離殼 (`stripStrayOpenInternalShells`)
 * 4) 收斂異常膨脹頂點/邊容差 (`sanitizeInflatedBooleanTolerances`)
 *
 * 回傳值為**未納入 `scope`** 之最終形體，所有被取代之中間產物皆安全交由 `scope` 釋放。
 */
export function finalizeBooleanResult(
  oc: OpenCascadeInstance,
  candidate: TopoDS_Shape,
  inputShapes: TopoDS_Shape[],
  scope: OCCTScope,
  keepShapes?: TopoDS_Shape[]
): TopoDS_Shape {
  if (!candidate || candidate.IsNull()) {
    return candidate;
  }
  const cleaned = filterDegenerateSliverSolids(oc, candidate, scope);
  if (cleaned !== candidate) {
    scope.track(candidate);
  }
  const sliverFaceHealed = healDegenerateSliverFaces(oc, cleaned, scope);
  if (sliverFaceHealed !== cleaned) {
    scope.track(cleaned);
  }
  const shellCleaned = stripStrayOpenInternalShells(oc, sliverFaceHealed, scope, keepShapes);
  if (shellCleaned !== sliverFaceHealed) {
    scope.track(sliverFaceHealed);
  }
  const tolCleaned = sanitizeInflatedBooleanTolerances(
    oc,
    shellCleaned,
    inputShapes,
    scope
  );
  if (tolCleaned !== shellCleaned) {
    scope.track(shellCleaned);
  }
  return tolCleaned;
}

export function fuseShapes(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope,
  options?: BooleanOpOptions
): TopoDS_Shape {
  if (!baseShape || baseShape.IsNull()) {
    throw new Error('fuseShapes: baseShape is null or empty');
  }
  if (!toolShape || toolShape.IsNull()) {
    throw new Error('fuseShapes: toolShape is null or empty');
  }

  const safeBase = normalizeInputIfBloated(oc, baseShape, scope);
  const safeTool = normalizeInputIfBloated(oc, toolShape, scope);
  const baseVol = measureSolidVolume(oc, safeBase, scope);
  const toolVol = measureSolidVolume(oc, safeTool, scope);
  if (baseVol > 1e-3 && toolVol <= 1e-7) {
    throw new Error('fuseShapes: toolShape has zero or degenerate volume; aborting union to protect base solid');
  }

  // 對大型複雜實體與高面數工具體（如多字元弧形文字伸長體），優先以局部面濾除布林聯集加速；
  // 僅於通過邊界閉合、freeEdges===0、BRepCheck 與體積守衛時採用，否則安全回退標準 BRepAlgoAPI_Fuse_3
  if (!isGlueEnabled(options?.glueMode)) {
    const localized = tryLocalizedBooleanFuse(oc, safeBase, safeTool);
    if (localized && !localized.IsNull()) {
      const finalizedLoc = finalizeBooleanResult(
        oc,
        localized,
        [safeBase, safeTool],
        scope,
        options?.keepShapes
      );
      if (shouldFillBooleanHistory(options?.fillHistory)) {
        captureActiveBuilderEvolution(oc, safeBase, finalizedLoc, undefined, scope);
      }
      return finalizedLoc;
    }
  }

  const finalizeFuseCandidate = (cand: TopoDS_Shape): TopoDS_Shape =>
    finalizeBooleanResult(oc, cand, [safeBase, safeTool], scope, options?.keepShapes);

  const runFusePass = (glueMode?: BooleanGlueMode, fuzzyOverride?: number): TopoDS_Shape => {
    const passOptions: BooleanOpOptions | undefined =
      fuzzyOverride !== undefined ? { ...options, fuzzyValue: fuzzyOverride } : options;
    const mkFuse = createConfiguredBooleanOp(
      oc,
      'FUSE',
      safeBase,
      safeTool,
      glueMode,
      scope,
      passOptions
    );
    if (!mkFuse.IsDone()) {
      throw new Error('BRepAlgoAPI_Fuse_3 failed to compute solid union');
    }
    let rawShape = mkFuse.Shape();
    if (!rawShape || rawShape.IsNull()) {
      return rawShape;
    }
    const rawFaceCount = countFaces(oc, rawShape, scope);
    if (rawFaceCount > 120) {
      // 對超大型複合結果（如 20+ 字元向量文字聯集後 >120 面）以 SimplifyResult 取代 O(N^2) 全域 UnifySameDomain
      scope.track(rawShape);
      trySimplifyBooleanOp(mkFuse);
      rawShape = mkFuse.Shape();
      if (!rawShape || rawShape.IsNull()) {
        return rawShape;
      }
    }
    const rawVol = measureSolidVolume(oc, rawShape, scope);
    if (baseVol > 1e-3 && rawVol < baseVol * 0.9) {
      scope.track(rawShape);
      throw new Error(
        `BRepAlgoAPI_Fuse_3 produced collapsed union (baseVol=${baseVol.toFixed(3)}, outVol=${rawVol.toFixed(6)})`
      );
    }
    if (shouldFillBooleanHistory(options?.fillHistory) && !isGlueEnabled(glueMode)) {
      captureActiveBuilderEvolution(
        oc,
        safeBase,
        rawShape,
        mkFuse as unknown as TopoHistoryProvider,
        scope
      );
    }
    const unified =
      rawFaceCount > 120
        ? rawShape
        : unifySameDomain(oc, rawShape, scope, {
            unifyEdges: true,
            unifyFaces: true,
            concatBSplines: false,
            safeInputMode: true,
            keepShapes: options?.keepShapes,
          });
    if (unified !== rawShape) {
      const unifiedVol = measureSolidVolume(oc, unified, scope);
      if (baseVol > 1e-3 && unifiedVol < baseVol * 0.9) {
        scope.track(unified);
        return finalizeFuseCandidate(rawShape);
      }
      scope.track(rawShape);
    }
    return finalizeFuseCandidate(unified);
  };

  const runFuseWithFuzzyFallback = (): TopoDS_Shape => {
    const beforeFuseCheckpoint = captureActiveEvolutionCheckpoint();
    try {
      return runFusePass('OFF');
    } catch (primaryErr) {
      if (options?.fuzzyValue === undefined && baseVol > 1e-3) {
        for (const fuzzyValue of BOOLEAN_FUZZY_RETRY_LADDER) {
          restoreActiveEvolutionCheckpoint(beforeFuseCheckpoint);
          try {
            const candidate = runFusePass('OFF', fuzzyValue);
            if (candidate && !candidate.IsNull() && isShapeTopologicallyValid(oc, candidate, scope)) {
              return candidate;
            }
            if (candidate && !candidate.IsNull()) {
              scope.track(candidate);
            }
          } catch {
            // 繼續嘗試下一級模糊容差
          }
        }
      }
      throw primaryErr;
    }
  };

  // 條件式 SetGlue：僅在純平面實體且顯式請求 glueMode 時試用，並以 <= 0.01% 體積誤差＋BRepCheck 守衛
  const requestedGlue = options?.glueMode;
  if (
    isGlueEnabled(requestedGlue) &&
    isPlanarOnlyShape(oc, safeBase, scope) &&
    isPlanarOnlyShape(oc, safeTool, scope)
  ) {
    let stdShape: TopoDS_Shape | null = null;
    try {
      stdShape = runFuseWithFuzzyFallback();
    } catch {
      stdShape = null;
    }
    try {
      const gluedShape = runFusePass(requestedGlue);
      if (gluedShape && !gluedShape.IsNull() && isShapeTopologicallyValid(oc, gluedShape, scope)) {
        if (!stdShape || stdShape.IsNull()) {
          return gluedShape;
        }
        const stdVol = measureSolidVolume(oc, stdShape, scope);
        const gluedVol = measureSolidVolume(oc, gluedShape, scope);
        const relDiff = stdVol > 1e-6 ? Math.abs(gluedVol - stdVol) / stdVol : Math.abs(gluedVol - stdVol);
        if (relDiff <= 1e-4) {
          scope.track(stdShape);
          return gluedShape;
        }
      }
      if (gluedShape && !gluedShape.IsNull()) {
        scope.track(gluedShape);
      }
    } catch {
      // 條件式 SetGlue 失敗時安全回退標準非 Glue 路徑
    }
    if (stdShape && !stdShape.IsNull()) {
      return stdShape;
    }
  }

  return runFuseWithFuzzyFallback();
}

/**
 * 實體布林差集 (Cut)
 * 對應 FreeCAD Part::Cut / FeaturePocket / BRepAlgoAPI_Cut_3，並自動消除同域接縫
 */
export function cutShapes(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope,
  options?: BooleanOpOptions
): TopoDS_Shape {
  if (!baseShape || baseShape.IsNull()) {
    throw new Error('cutShapes: baseShape is null or empty');
  }
  if (!toolShape || toolShape.IsNull()) {
    throw new Error('cutShapes: toolShape is null or empty');
  }

  const safeBase = normalizeInputIfBloated(oc, baseShape, scope);
  const safeTool = normalizeInputIfBloated(oc, toolShape, scope);
  const baseVol = measureSolidVolume(oc, safeBase, scope);
  const useCutGlue =
    isGlueEnabled(options?.glueMode) &&
    isPlanarOnlyShape(oc, safeBase, scope) &&
    isPlanarOnlyShape(oc, safeTool, scope);
  const primaryGlue: BooleanGlueMode = useCutGlue && options?.glueMode ? options.glueMode : 'OFF';

  const outcome = executeCutWithFuzzyFallback(
    oc,
    safeBase,
    safeTool,
    baseVol,
    primaryGlue,
    true,
    scope,
    options
  );
  if (!outcome.isDone || !outcome.shape) {
    if (outcome.shape && !outcome.shape.IsNull()) {
      scope.track(outcome.shape);
    }
    throw new Error('BRepAlgoAPI_Cut_3 failed to compute solid subtraction');
  }
  if (outcome.shape.IsNull()) {
    return outcome.shape;
  }
  return finalizeBooleanResult(oc, outcome.shape, [safeBase, safeTool], scope, options?.keepShapes);
}

/**
 * 實體布林交集 (Common)
 * 對應 FreeCAD Part::Common / 實體碰撞干涉檢查 / BRepAlgoAPI_Common_3，並自動消除同域接縫
 */
export function commonShapes(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope,
  options?: BooleanOpOptions
): TopoDS_Shape {
  if (!baseShape || baseShape.IsNull()) {
    throw new Error('commonShapes: baseShape is null or empty');
  }
  if (!toolShape || toolShape.IsNull()) {
    throw new Error('commonShapes: toolShape is null or empty');
  }

  const safeBase = normalizeInputIfBloated(oc, baseShape, scope);
  const safeTool = normalizeInputIfBloated(oc, toolShape, scope);
  const mkCommon = createConfiguredBooleanOp(
    oc,
    'COMMON',
    safeBase,
    safeTool,
    'OFF',
    scope,
    options
  );
  if (!mkCommon.IsDone()) {
    throw new Error('BRepAlgoAPI_Common_3 failed to compute solid intersection');
  }
  trySimplifyBooleanOp(mkCommon);
  const rawShape = mkCommon.Shape();
  if (!rawShape || rawShape.IsNull()) {
    return rawShape;
  }
  if (shouldFillBooleanHistory(options?.fillHistory)) {
    captureActiveBuilderEvolution(
      oc,
      safeBase,
      rawShape,
      mkCommon as unknown as TopoHistoryProvider,
      scope
    );
  }
  // 對超大型複合結果（如 20+ 字元向量文字聯集後 >120 面）跳過 O(N^2) 全域 UnifySameDomain，
  // 因 trySimplifyBooleanOp 已完成布林結果簡化，避免 WASM 單執行緒耗時暴增
  const rawFaceCount = countFaces(oc, rawShape, scope);
  const unified =
    rawFaceCount > 120
      ? rawShape
      : unifySameDomain(oc, rawShape, scope, {
          unifyEdges: true,
          unifyFaces: true,
          concatBSplines: false,
          safeInputMode: true,
          keepShapes: options?.keepShapes,
        });
  if (unified !== rawShape) {
    scope.track(rawShape);
  }
  return finalizeBooleanResult(oc, unified, [safeBase, safeTool], scope, options?.keepShapes);
}

export function runSingleBooleanOp(
  oc: OpenCascadeInstance,
  left: TopoDS_Shape,
  right: TopoDS_Shape,
  operation: BooleanOperationType,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions
): TopoDS_Shape {
  const safeLeft = normalizeInputIfBloated(oc, left, scope);
  const safeRight = normalizeInputIfBloated(oc, right, scope);
  const leftVol = measureSolidVolume(oc, safeLeft, scope);

  if (operation === 'FUSE' && !isGlueEnabled(options?.glueMode)) {
    const localized = tryLocalizedBooleanFuse(oc, safeLeft, safeRight);
    if (localized && !localized.IsNull()) {
      return finalizeBooleanResult(oc, localized, [safeLeft, safeRight], scope, options?.keepShapes);
    }
  }
  const useSingleGlue =
    isGlueEnabled(options?.glueMode) &&
    operation !== 'COMMON' &&
    isPlanarOnlyShape(oc, safeLeft, scope) &&
    isPlanarOnlyShape(oc, safeRight, scope);

  if (operation === 'CUT') {
    const primaryGlue: BooleanGlueMode =
      useSingleGlue && options?.glueMode ? options.glueMode : 'OFF';
    const outcome = executeCutWithFuzzyFallback(
      oc,
      safeLeft,
      safeRight,
      leftVol,
      primaryGlue,
      simplify,
      scope,
      options
    );
    if (!outcome.isDone) {
      if (outcome.shape && !outcome.shape.IsNull()) scope.track(outcome.shape);
      throw new Error(`布林運算 (${operation}) 失敗：BRepAlgoAPI.IsDone() 為 false`);
    }
    if (!outcome.shape || outcome.shape.IsNull()) {
      throw new Error(`布林運算 (${operation}) 產生空形體`);
    }
    return finalizeBooleanResult(oc, outcome.shape, [safeLeft, safeRight], scope, options?.keepShapes);
  }

  const mkOp = createConfiguredBooleanOp(
    oc,
    operation,
    safeLeft,
    safeRight,
    useSingleGlue ? options?.glueMode : 'OFF',
    scope,
    options
  );
  if (!mkOp.IsDone()) {
    throw new Error(`布林運算 (${operation}) 失敗：BRepAlgoAPI.IsDone() 為 false`);
  }

  if (simplify) {
    trySimplifyBooleanOp(mkOp);
  }

  const rawShape = mkOp.Shape();
  if (!rawShape || rawShape.IsNull()) {
    throw new Error(`布林運算 (${operation}) 產生空形體`);
  }

  if (operation === 'FUSE' && leftVol > 1e-3) {
    const outVol = measureSolidVolume(oc, rawShape, scope);
    if (outVol < leftVol * 0.9) {
      scope.track(rawShape);
      throw new Error(
        `布林聯集產生體積潰縮 (baseVol=${leftVol.toFixed(3)}, outVol=${outVol.toFixed(6)})`
      );
    }
  }

  if (!simplify) {
    return finalizeBooleanResult(oc, rawShape, [safeLeft, safeRight], scope, options?.keepShapes);
  }

  // 對超大型複合結果（如 20+ 字元向量文字聯集後 >120 面）跳過 O(N^2) 全域 UnifySameDomain，
  // 因 trySimplifyBooleanOp 已完成布林結果簡化，避免 WASM 單執行緒耗時暴增
  const unified =
    countFaces(oc, rawShape, scope) > 120
      ? rawShape
      : unifySameDomain(oc, rawShape, scope, {
          unifyEdges: true,
          unifyFaces: true,
          concatBSplines: false,
          safeInputMode: true,
          keepShapes: options?.keepShapes,
        });
  if (unified !== rawShape) {
    scope.track(rawShape);
  }
  return finalizeBooleanResult(oc, unified, [safeLeft, safeRight], scope, options?.keepShapes);
}



export { batchBooleanShapes, multiBooleanShapes } from './booleanBatchExecutor';