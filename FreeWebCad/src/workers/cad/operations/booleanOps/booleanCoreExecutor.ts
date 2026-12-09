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
import { captureActiveBuilderEvolution, TopoHistoryProvider } from '../../TNPEngine';
import { tryLocalizedBooleanFuse } from '../localizedBooleanFuse';
import {
  type BooleanOpOptions,
  isPlanarOnlyShape,
  isGlueEnabled,
  createConfiguredBooleanOp,
  shouldFillBooleanHistory,
  isShapeTopologicallyValid,
  measureSolidVolume,
  filterDegenerateSliverSolids,
} from './booleanTypesAndConfig';
import {
  trySimplifyBooleanOp,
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

  const runFusePass = (glueMode?: BooleanGlueMode): TopoDS_Shape => {
    const mkFuse = createConfiguredBooleanOp(
      oc,
      'FUSE',
      safeBase,
      safeTool,
      glueMode,
      scope,
      options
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

  // 條件式 SetGlue：僅在純平面實體且顯式請求 glueMode 時試用，並以 <= 0.01% 體積誤差＋BRepCheck 守衛
  const requestedGlue = options?.glueMode;
  if (
    isGlueEnabled(requestedGlue) &&
    isPlanarOnlyShape(oc, safeBase, scope) &&
    isPlanarOnlyShape(oc, safeTool, scope)
  ) {
    let stdShape: TopoDS_Shape | null = null;
    try {
      stdShape = runFusePass('OFF');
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

  return runFusePass('OFF');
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
  const mkCut = createConfiguredBooleanOp(
    oc,
    'CUT',
    safeBase,
    safeTool,
    useCutGlue ? options?.glueMode : 'OFF',
    scope,
    options
  );
  if (!mkCut.IsDone()) {
    throw new Error('BRepAlgoAPI_Cut_3 failed to compute solid subtraction');
  }
  const preSimplifyRaw = mkCut.Shape();
  trySimplifyBooleanOp(mkCut);
  const rawShape = mkCut.Shape();
  if (!rawShape || rawShape.IsNull()) {
    if (preSimplifyRaw && !preSimplifyRaw.IsNull()) scope.track(preSimplifyRaw);
    return rawShape;
  }
  if (shouldFillBooleanHistory(options?.fillHistory)) {
    captureActiveBuilderEvolution(
      oc,
      safeBase,
      rawShape,
      mkCut as unknown as TopoHistoryProvider,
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
  const cleaned = filterDegenerateSliverSolids(oc, unified, scope);
  if (cleaned !== unified && unified !== rawShape && unified !== preSimplifyRaw) {
    scope.track(unified);
  }
  const healed = healInvalidBooleanCut(oc, cleaned, preSimplifyRaw, rawShape, baseVol, scope);
  return finalizeBooleanResult(oc, healed, [safeBase, safeTool], scope, options?.keepShapes);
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

  const preSimplifyRaw = operation === 'CUT' ? mkOp.Shape() : undefined;
  if (simplify) {
    trySimplifyBooleanOp(mkOp);
  }

  const rawShape = mkOp.Shape();
  if (!rawShape || rawShape.IsNull()) {
    if (preSimplifyRaw && !preSimplifyRaw.IsNull()) scope.track(preSimplifyRaw);
    throw new Error(`布林運算 (${operation}) 產生空形體`);
  }

  if (operation === 'FUSE' && leftVol > 1e-3) {
    const outVol = measureSolidVolume(oc, rawShape, scope);
    if (outVol < leftVol * 0.9) {
      if (preSimplifyRaw && !preSimplifyRaw.IsNull()) scope.track(preSimplifyRaw);
      scope.track(rawShape);
      throw new Error(
        `布林聯集產生體積潰縮 (baseVol=${leftVol.toFixed(3)}, outVol=${outVol.toFixed(6)})`
      );
    }
  }

  if (!simplify) {
    if (operation === 'CUT' && preSimplifyRaw) {
      const healedCut = healInvalidBooleanCut(oc, rawShape, preSimplifyRaw, rawShape, leftVol, scope);
      return finalizeBooleanResult(oc, healedCut, [safeLeft, safeRight], scope, options?.keepShapes);
    }
    if (preSimplifyRaw && preSimplifyRaw !== rawShape) {
      scope.track(preSimplifyRaw);
    }
    return finalizeBooleanResult(oc, rawShape, [safeLeft, safeRight], scope, options?.keepShapes);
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
  if (operation === 'CUT' && preSimplifyRaw) {
    const cleaned = filterDegenerateSliverSolids(oc, unified, scope);
    if (cleaned !== unified && unified !== rawShape && unified !== preSimplifyRaw) {
      scope.track(unified);
    }
    const healed = healInvalidBooleanCut(oc, cleaned, preSimplifyRaw, rawShape, leftVol, scope);
    return finalizeBooleanResult(oc, healed, [safeLeft, safeRight], scope, options?.keepShapes);
  }
  if (unified !== rawShape) {
    scope.track(rawShape);
  }
  return finalizeBooleanResult(oc, unified, [safeLeft, safeRight], scope, options?.keepShapes);
}



export { batchBooleanShapes, multiBooleanShapes } from './booleanBatchExecutor';