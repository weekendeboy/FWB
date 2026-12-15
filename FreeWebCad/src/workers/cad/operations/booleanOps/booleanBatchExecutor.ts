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
import {
  type BooleanOpOptions,
  type BatchBooleanResult,
  BOOLEAN_FUZZY_RETRY_LADDER,
  isGlueEnabled,
  configureBooleanOp,
  shouldFillBooleanHistory,
  isShapeTopologicallyValid,
  isHealthyCutShape,
  checkGluePrecondition,
  measureSolidVolume,
  extractSolidsFromShape,
  buildCompoundFromSolids,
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
import { type BooleanGlueMode, type OCCTHistoryProvider, getNumericEnum } from './booleanTypesAndConfig';
import { finalizeBooleanResult, runSingleBooleanOp } from './booleanCoreExecutor';

function stripSelfToolsFromCompound(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  validTools: TopoDS_Shape[],
  scope: OCCTScope
): TopoDS_Shape {
  let effectiveBase = baseShape;
  const compEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_COMPOUND);
  const baseType = getNumericEnum(baseShape.ShapeType?.());
  if (compEnum !== undefined && baseType === compEnum) {
    const baseSolids = extractSolidsFromShape(oc, baseShape, scope);
    if (baseSolids.length > 1) {
      const toolSubSolids: TopoDS_Shape[] = [];
      for (const t of validTools) {
        toolSubSolids.push(...extractSolidsFromShape(oc, t, scope));
      }
      const remaining = baseSolids.filter(
        (bs) =>
          !toolSubSolids.some((ts) =>
            typeof bs.IsSame === 'function' ? bs.IsSame(ts) : bs === ts
          )
      );
      if (remaining.length > 0 && remaining.length < baseSolids.length) {
        effectiveBase =
          remaining.length === 1
            ? remaining[0]
            : scope.track(buildCompoundFromSolids(oc, remaining, scope));
      }
    }
  }
  return effectiveBase;
}

function runSequentialBooleanLoop(
  oc: OpenCascadeInstance,
  effectiveBase: TopoDS_Shape,
  baseShape: TopoDS_Shape,
  validTools: TopoDS_Shape[],
  operation: BooleanOperationType,
  simplify: boolean,
  innerScope: OCCTScope,
  options?: BooleanOpOptions
): TopoDS_Shape {
  let acc = effectiveBase;
  for (let i = 0; i < validTools.length; i++) {
    const next = runSingleBooleanOp(oc, acc, validTools[i], operation, simplify, innerScope, options);
    if (acc !== effectiveBase && acc !== baseShape) {
      innerScope.track(acc);
    }
    acc = next;
  }

  const resSolids = extractSolidsFromShape(oc, acc, innerScope);
  if (resSolids.length === 0) {
    if (acc !== effectiveBase && acc !== baseShape) {
      innerScope.track(acc);
    }
    if (operation === 'COMMON') {
      throw new Error('布林交集 (Common) 結果為空：選定的實體之間沒有重疊體積。');
    }
    if (operation === 'CUT') {
      throw new Error('布林差集 (Cut) 結果為空：基底實體已被完全切除。');
    }
    throw new Error(`布林運算 (${operation}) 未產生有效的 3D 實體。`);
  }

  return acc;
}

/**
 * 2. 單次批次多工具布林引擎：
 *    - 當 operation 為 'FUSE' | 'CUT' | 'COMMON' 且 WASM 支援對應 BRepAlgoAPI_*_1 時，
 *      透過 TopTools_ListOfShape_1 一次填入 SetArguments([effectiveBase]) 與 SetTools(validTools)，
 *      一律開啟 SetNonDestructive(options?.nonDestructive !== false)；
 *    - 若啟用 glueMode !== 'OFF' 且 guardGlue !== false，先經 checkGluePrecondition 驗證；
 *      若進入 Glue 模式但運算後 BRepCheck_Analyzer 失敗或體積異常，自動降級為 glueMode = 'OFF' 重算；
 *    - 若批次運算拋錯或 IsDone() 為 false，無縫回退既有逐一執行路徑並標記 fellBackFromBatch = true；
 *    - 回傳結果形體（不納入呼叫端 scope，由呼叫端接管所有權）。
 */
export function batchBooleanShapes(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: TopoDS_Shape[],
  operation: BooleanOperationType,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions
): BatchBooleanResult {
  void scope;
  if (!baseShape || baseShape.IsNull()) {
    throw new Error('batchBooleanShapes: 基底實體 (baseShape) 為空');
  }
  const validTools = toolShapes.filter((t) => t && !t.IsNull());
  if (validTools.length === 0) {
    throw new Error('batchBooleanShapes: 至少需要一個有效工具實體 (toolShapes)');
  }

  const innerScope = new OCCTScope();
  try {
    const strippedBase = stripSelfToolsFromCompound(oc, baseShape, validTools, innerScope);
    const effectiveBase = normalizeInputIfBloated(oc, strippedBase, innerScope);
    const normalizedTools = validTools.map((t) => normalizeInputIfBloated(oc, t, innerScope));
    const requestedGlue = options?.glueMode ?? 'OFF';
    const guardGlue = options?.guardGlue !== false;

    let effectiveGlue: BooleanGlueMode = requestedGlue;
    let fellBackFromGlue = false;

    if (isGlueEnabled(requestedGlue) && guardGlue) {
      if (operation === 'COMMON') {
        effectiveGlue = 'OFF';
        fellBackFromGlue = true;
      } else {
        const pre = checkGluePrecondition(oc, effectiveBase, normalizedTools, requestedGlue, innerScope);
        if (!pre.safeToGlue) {
          effectiveGlue = 'OFF';
          fellBackFromGlue = true;
        }
      }
    }

    const BatchCtor =
      operation === 'FUSE'
        ? oc.BRepAlgoAPI_Fuse_1
        : operation === 'CUT'
          ? oc.BRepAlgoAPI_Cut_1
          : oc.BRepAlgoAPI_Common_1;

    const canUseBatch =
      options?.useBatch !== false &&
      typeof BatchCtor === 'function' &&
      typeof oc.TopTools_ListOfShape_1 === 'function';

    const executeBatchPass = (glueToApply: BooleanGlueMode, fuzzyOverride?: number): TopoDS_Shape => {
      const argsList = innerScope.track(new oc.TopTools_ListOfShape_1());
      argsList.Append_1(effectiveBase);
      const toolsList = innerScope.track(new oc.TopTools_ListOfShape_1());
      for (const tool of normalizedTools) {
        toolsList.Append_1(tool);
      }

      const mkOp = innerScope.track(new BatchCtor!());
      mkOp.SetArguments?.(argsList);
      mkOp.SetTools?.(toolsList);
      configureBooleanOp(oc, mkOp, glueToApply, {
        ...options,
        nonDestructive: options?.nonDestructive ?? true,
        ...(fuzzyOverride !== undefined ? { fuzzyValue: fuzzyOverride } : {}),
      });
      mkOp.Build();
      if (!mkOp.IsDone()) {
        throw new Error(`批次布林運算 (${operation}) 失敗：BRepAlgoAPI.IsDone() 為 false`);
      }

      const preSimplifyRaw = operation === 'CUT' ? mkOp.Shape() : undefined;
      if (simplify) {
        const checkRaw = mkOp.Shape();
        if (checkRaw && !checkRaw.IsNull()) {
          const fc = countFaces(oc, checkRaw, innerScope);
          innerScope.track(checkRaw);
          if (fc > 120) {
            trySimplifyBooleanOp(mkOp);
          }
        }
      }

      const rawShape = mkOp.Shape();
      if (!rawShape || rawShape.IsNull()) {
        if (preSimplifyRaw && !preSimplifyRaw.IsNull()) innerScope.track(preSimplifyRaw);
        throw new Error(`批次布林運算 (${operation}) 產生空形體`);
      }

      if (shouldFillBooleanHistory(options?.fillHistory) && !isGlueEnabled(glueToApply)) {
        captureActiveBuilderEvolution(
          oc,
          effectiveBase,
          rawShape,
          mkOp as unknown as TopoHistoryProvider,
          innerScope
        );
      }

      let finalShape = rawShape;
      if (simplify) {
        const unified =
          operation === 'CUT'
            ? unifyBooleanShape(oc, rawShape, innerScope, options?.keepShapes)
            : countFaces(oc, rawShape, innerScope) > 120
              ? rawShape
              : unifySameDomain(oc, rawShape, innerScope, {
                  unifyEdges: true,
                  unifyFaces: true,
                  concatBSplines: false,
                  safeInputMode: true,
                  keepShapes: options?.keepShapes,
                });
        const cleaned = filterDegenerateSliverSolids(oc, unified, innerScope);
        if (operation === 'CUT' && preSimplifyRaw) {
          const baseVol = measureSolidVolume(oc, effectiveBase, innerScope);
          if (cleaned !== unified && unified !== rawShape && unified !== preSimplifyRaw) {
            innerScope.track(unified);
          }
          finalShape = healInvalidBooleanCut(
            oc,
            cleaned,
            preSimplifyRaw,
            rawShape,
            baseVol,
            innerScope
          );
        } else {
          if (unified !== rawShape) {
            innerScope.track(rawShape);
          }
          if (cleaned !== unified) {
            innerScope.track(unified);
          }
          finalShape = cleaned;
        }
      } else {
        if (operation === 'CUT' && preSimplifyRaw) {
          const baseVol = measureSolidVolume(oc, effectiveBase, innerScope);
          finalShape = healInvalidBooleanCut(
            oc,
            rawShape,
            preSimplifyRaw,
            rawShape,
            baseVol,
            innerScope
          );
        } else {
          if (preSimplifyRaw && preSimplifyRaw !== rawShape) {
            innerScope.track(preSimplifyRaw);
          }
          finalShape = rawShape;
        }
      }

      if (operation === 'FUSE') {
        const baseVol = measureSolidVolume(oc, effectiveBase, innerScope);
        const outVol = measureSolidVolume(oc, finalShape, innerScope);
        if (baseVol > 1e-3 && outVol < baseVol * 0.9) {
          innerScope.track(finalShape);
          throw new Error(`批次布林聯集產生體積潰縮 (${baseVol.toFixed(3)} -> ${outVol.toFixed(6)})`);
        }
      }

      const finalized = finalizeBooleanResult(
        oc,
        finalShape,
        [effectiveBase, ...normalizedTools],
        innerScope,
        options?.keepShapes
      );
      if (finalized !== finalShape) {
        innerScope.track(finalShape);
        finalShape = finalized;
      }

      if (typeof options?.onHistory === 'function') {
        options.onHistory(mkOp as unknown as OCCTHistoryProvider, finalShape);
      }

      return finalShape;
    };

    if (canUseBatch) {
      try {
        let shapeResult = executeBatchPass(effectiveGlue);
        let glueApplied: BooleanGlueMode = isGlueEnabled(effectiveGlue) ? effectiveGlue : 'OFF';

        const baseVol = measureSolidVolume(oc, effectiveBase, innerScope);
        const resSolids = extractSolidsFromShape(oc, shapeResult, innerScope);
        const glueInvalid =
          isGlueEnabled(glueApplied) &&
          guardGlue &&
          (!isShapeTopologicallyValid(oc, shapeResult, innerScope) ||
            resSolids.length === 0 ||
            (operation === 'FUSE' &&
              baseVol > 1e-3 &&
              measureSolidVolume(oc, shapeResult, innerScope) < baseVol - 1e-3));

        if (glueInvalid) {
          if (shapeResult !== effectiveBase && shapeResult !== baseShape) {
            innerScope.track(shapeResult);
          }
          fellBackFromGlue = true;
          glueApplied = 'OFF';
          shapeResult = executeBatchPass('OFF');
        }

        let outSolids = extractSolidsFromShape(oc, shapeResult, innerScope);
        const batchCutUnhealthy =
          operation === 'CUT' &&
          baseVol > 1e-3 &&
          (outSolids.length === 0 || !isHealthyCutShape(oc, shapeResult, baseVol, innerScope));

        if (
          batchCutUnhealthy &&
          options?.fuzzyValue === undefined
        ) {
          for (const fuzzyVal of BOOLEAN_FUZZY_RETRY_LADDER) {
            try {
              const fuzzyCand = executeBatchPass('OFF', fuzzyVal);
              const fuzzySolids = extractSolidsFromShape(oc, fuzzyCand, innerScope);
              if (
                fuzzySolids.length > 0 &&
                isHealthyCutShape(oc, fuzzyCand, baseVol, innerScope)
              ) {
                if (shapeResult !== effectiveBase && shapeResult !== baseShape) {
                  innerScope.track(shapeResult);
                }
                shapeResult = fuzzyCand;
                outSolids = fuzzySolids;
                glueApplied = 'OFF';
                break;
              }
              if (fuzzyCand !== effectiveBase && fuzzyCand !== baseShape) {
                innerScope.track(fuzzyCand);
              }
            } catch {
              // 繼續嘗試下一級模糊容差
            }
          }
        }

        if (outSolids.length === 0) {
          if (shapeResult !== effectiveBase && shapeResult !== baseShape) {
            innerScope.track(shapeResult);
          }
          throw new Error(`批次布林運算 (${operation}) 未產生有效的 3D 實體`);
        }

        innerScope.untrack(shapeResult);
        return {
          shape: shapeResult,
          usedBatchPath: true,
          glueApplied,
          fellBackFromGlue,
          fellBackFromBatch: false,
        };
      } catch {
        // 批次路徑失敗時自動無縫回退逐一模式
        const seqShape = runSequentialBooleanLoop(
          oc,
          effectiveBase,
          baseShape,
          normalizedTools,
          operation,
          simplify,
          innerScope,
          { ...options, glueMode: effectiveGlue }
        );
        innerScope.untrack(seqShape);
        return {
          shape: seqShape,
          usedBatchPath: false,
          glueApplied: isGlueEnabled(effectiveGlue) ? effectiveGlue : 'OFF',
          fellBackFromGlue,
          fellBackFromBatch: true,
        };
      }
    }

    const seqShape = runSequentialBooleanLoop(
      oc,
      effectiveBase,
      baseShape,
      normalizedTools,
      operation,
      simplify,
      innerScope,
      { ...options, glueMode: effectiveGlue }
    );
    innerScope.untrack(seqShape);
    return {
      shape: seqShape,
      usedBatchPath: false,
      glueApplied: isGlueEnabled(effectiveGlue) ? effectiveGlue : 'OFF',
      fellBackFromGlue,
      fellBackFromBatch: false,
    };
  } finally {
    innerScope.dispose();
  }
}

/**
 * 多實體布林組合運算 (Multi-Body Boolean: Fuse / Cut / Common)
 * 支援由 TopoDS_Compound 識別分離獨立本體，多工具時複用單次批次多工具加速路徑。
 */
export function multiBooleanShapes(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: TopoDS_Shape[],
  operation: BooleanOperationType,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions
): TopoDS_Shape {
  if (!baseShape || baseShape.IsNull()) {
    throw new Error('multiBooleanShapes: 基底實體 (baseShape) 為空');
  }
  const validTools = toolShapes.filter((t) => t && !t.IsNull());
  if (validTools.length === 0) {
    throw new Error('multiBooleanShapes: 至少需要一個有效工具實體 (toolShapes)');
  }

  if (options?.useBatch !== false && (validTools.length >= 2 || options?.useBatch === true)) {
    const batchRes = batchBooleanShapes(
      oc,
      baseShape,
      validTools,
      operation,
      simplify,
      scope,
      options
    );
    return batchRes.shape;
  }

  const effectiveBase = stripSelfToolsFromCompound(oc, baseShape, validTools, scope);
  return runSequentialBooleanLoop(
    oc,
    effectiveBase,
    baseShape,
    validTools,
    operation,
    simplify,
    scope,
    options
  );
}
