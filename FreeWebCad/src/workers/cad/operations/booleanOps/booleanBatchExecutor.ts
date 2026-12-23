/**
 * 多實體批次布林與逐工具覆蓋驗證執行引擎 (Sprint 1 — S1-4a)
 * File: FreeWebCad/src/workers/cad/operations/booleanOps/booleanBatchExecutor.ts
 *
 * 設計規範：
 * 1. 所有批次（含 Glue 路徑）與逐件迴圈結果皆必須通過 `validateGeometry`（1.1 契約）。
 * 2. CUT 批次與逐件路徑皆執行 `verifyBatchCutCoverage`：
 *    - 互不重疊應生效工具：逐工具殘留交集 `COMMON(result, tool_i) <= max(1e-4, expectedOverlap_i * 1e-3)`
 *      且總減量與各工具預期交集總和一致；
 *    - 彼此重疊工具組：改採聯集覆蓋驗證（各應生效工具殘留交集趨近於 0，總減量落於合理聯集範圍內）。
 * 3. 若批次（或 Glue）結果拓撲無效或漏切任一有效工具，自動安全退回 `runSequentialBooleanLoop`
 *    （每步走 `runSingleBooleanOp` / `executeClassifiedBooleanOp`，具備 1.1 + 1.2 + 1.3 防護），
 *    完成後再執行全批 `validateGeometry` + `verifyBatchCutCoverage` 覆核；仍不符時明確拋錯。
 * 4. 所有 OCCT 暫存實例 100% 納入本地 `OCCTScope` 釋放，絕不呼叫 `TopExp.MapShapes_*`。
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../../types/occ';
import { BooleanOperationType } from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { captureActiveBuilderEvolution, TopoHistoryProvider } from '../../TNPEngine';
import {
  validateGeometry,
  type GeometryValidationIntent,
  type GeometryValidationReport,
} from '../geometryValidation';
import { isKernelProfilerEnabled, profileProcedure } from '../../profiler';
import {
  type BooleanGlueMode,
  type OCCTHistoryProvider,
  type BooleanOpOptions,
  type BatchBooleanResult,
  BOOLEAN_FUZZY_RETRY_LADDER,
  isGlueEnabled,
  configureBooleanOp,
  createConfiguredBooleanOp,
  shouldFillBooleanHistory,
  checkGluePrecondition,
  computeSafeBooleanFuzzyCeiling,
  measureSolidVolume,
  extractSolidsFromShape,
  buildCompoundFromSolids,
  filterDegenerateSliverSolids,
  getNumericEnum,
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
  areAllNonManifoldEdgesBalanced,
  finalizeBooleanResult,
  runSingleBooleanOp,
} from './booleanCoreExecutor';

const EFFECTIVE_TOOL_OVERLAP_MIN_MM3 = 1e-6;
const AABB_DISJOINT_MARGIN_MM = 1e-4;

interface ShapeBBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface BatchCutToolCoverageEntry {
  toolIndex: number;
  expectedOverlapMm3: number;
  residualOverlapMm3: number;
  effective: boolean;
  covered: boolean;
  residualToleranceMm3: number;
}

export interface BatchCutCoverageReport {
  ok: boolean;
  effectiveToolIndices: number[];
  missingToolIndices: number[];
  toolsOverlapEachOther: boolean;
  baseVolumeMm3: number;
  resultVolumeMm3: number;
  actualVolumeLossMm3: number;
  expectedSumOverlapMm3: number;
  volumeLossConsistent: boolean;
  entries: BatchCutToolCoverageEntry[];
  reason: string;
}

export interface PrecomputedCutCoverageContext {
  baseBBox: ShapeBBox | null;
  baseVolumeMm3: number;
  toolBBoxes: Array<ShapeBBox | null>;
  expectedOverlapsMm3: number[];
  effectiveToolIndices: number[];
  expectedSumOverlapMm3: number;
  maxSingleExpectedOverlapMm3: number;
  toolsOverlapEachOther: boolean;
}

interface BatchCandidateEvaluation {
  ok: boolean;
  validation: GeometryValidationReport;
  coverage: BatchCutCoverageReport | null;
  isCrossSolidContact: boolean;
  reason: string;
}

function computeShapeBBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): ShapeBBox | null {
  if (
    !shape ||
    shape.IsNull() ||
    typeof oc.Bnd_Box_1 !== 'function' ||
    !oc.BRepBndLib ||
    typeof oc.BRepBndLib.Add !== 'function'
  ) {
    return null;
  }
  const localScope = new OCCTScope();
  try {
    const box = localScope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, box, false);
    if (box.IsVoid()) {
      return null;
    }
    const cMin = localScope.track(box.CornerMin());
    const cMax = localScope.track(box.CornerMax());
    const minX = cMin.X();
    const minY = cMin.Y();
    const minZ = cMin.Z();
    const maxX = cMax.X();
    const maxY = cMax.Y();
    const maxZ = cMax.Z();
    if (
      !Number.isFinite(minX) ||
      !Number.isFinite(minY) ||
      !Number.isFinite(minZ) ||
      !Number.isFinite(maxX) ||
      !Number.isFinite(maxY) ||
      !Number.isFinite(maxZ)
    ) {
      return null;
    }
    return { minX, minY, minZ, maxX, maxY, maxZ };
  } catch {
    return null;
  } finally {
    localScope.dispose();
  }
}

function bboxesOverlap(a: ShapeBBox | null, b: ShapeBBox | null, margin = AABB_DISJOINT_MARGIN_MM): boolean {
  if (!a || !b) {
    return true;
  }
  if (a.maxX < b.minX - margin || b.maxX < a.minX - margin) return false;
  if (a.maxY < b.minY - margin || b.maxY < a.minY - margin) return false;
  if (a.maxZ < b.minZ - margin || b.maxZ < a.minZ - margin) return false;
  return true;
}

/**
 * 以獨立非破壞 OCCTScope 量測兩形體之真實交集實體體積 (不污染 TNP 演化歷史與上游網格)。
 * 先經 AABB 快篩；若 COMMON 結果不含任何 3D Solid（如純表面貼合），回傳 0。
 */
function measurePairCommonSolidVolume(
  oc: OpenCascadeInstance,
  shapeA: TopoDS_Shape,
  shapeB: TopoDS_Shape,
  bboxA: ShapeBBox | null,
  bboxB: ShapeBBox | null
): number | null {
  if (!shapeA || shapeA.IsNull() || !shapeB || shapeB.IsNull()) {
    return 0;
  }
  if (!bboxesOverlap(bboxA, bboxB, AABB_DISJOINT_MARGIN_MM)) {
    return 0;
  }

  const runCommonOnce = (fuzzyValue?: number): number | null => {
    const localScope = new OCCTScope();
    try {
      const mkCommon = createConfiguredBooleanOp(
        oc,
        'COMMON',
        shapeA,
        shapeB,
        'OFF',
        localScope,
        {
          nonDestructive: true,
          fillHistory: false,
          ...(fuzzyValue !== undefined ? { fuzzyValue } : {}),
        }
      );
      if (!mkCommon.IsDone()) {
        return null;
      }
      const commonShape = mkCommon.Shape();
      if (!commonShape || commonShape.IsNull()) {
        return 0;
      }
      localScope.track(commonShape);
      const solids = extractSolidsFromShape(oc, commonShape, localScope);
      if (solids.length === 0) {
        return 0;
      }
      let totalVol = 0;
      for (const s of solids) {
        const vol = measureSolidVolume(oc, s, localScope);
        if (Number.isFinite(vol) && vol > 0) {
          totalVol += vol;
        }
      }
      return totalVol;
    } catch {
      return null;
    } finally {
      localScope.dispose();
    }
  };

  const primary = runCommonOnce(undefined);
  if (primary !== null) {
    return primary;
  }
  return runCommonOnce(1e-6);
}

/**
 * 預先分析 CUT 批次之各工具預期交集體積與工具間是否彼此重疊，
 * 供批次/Glue/模糊重試/逐件退回共用，避免重複計算 `COMMON(base, tool_i)`。
 */
export function precomputeCutCoverageContext(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: TopoDS_Shape[],
  scope: OCCTScope
): PrecomputedCutCoverageContext {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'precomputeCutCoverageContext',
      'COVERAGE',
      'booleanBatchExecutor',
      () => precomputeCutCoverageContextImpl(oc, baseShape, toolShapes, scope),
      {
        inputShapes: [baseShape, ...toolShapes],
        params: { toolCount: toolShapes.length },
      }
    );
  }
  return precomputeCutCoverageContextImpl(oc, baseShape, toolShapes, scope);
}

function precomputeCutCoverageContextImpl(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: TopoDS_Shape[],
  scope: OCCTScope
): PrecomputedCutCoverageContext {
  void scope;
  const localScope = new OCCTScope();
  try {
    const baseBBox = computeShapeBBox(oc, baseShape);
    const baseVolumeMm3 = measureSolidVolume(oc, baseShape, localScope);
    const toolBBoxes = toolShapes.map((tool) => computeShapeBBox(oc, tool));
    const expectedOverlapsMm3: number[] = [];
    const effectiveToolIndices: number[] = [];
    let expectedSumOverlapMm3 = 0;
    let maxSingleExpectedOverlapMm3 = 0;

    for (let i = 0; i < toolShapes.length; i++) {
      const overlap = measurePairCommonSolidVolume(
        oc,
        baseShape,
        toolShapes[i],
        baseBBox,
        toolBBoxes[i]
      );
      const expectedVol = overlap !== null && overlap > 0 ? overlap : 0;
      expectedOverlapsMm3.push(expectedVol);
      if (expectedVol > EFFECTIVE_TOOL_OVERLAP_MIN_MM3) {
        effectiveToolIndices.push(i);
        expectedSumOverlapMm3 += expectedVol;
        if (expectedVol > maxSingleExpectedOverlapMm3) {
          maxSingleExpectedOverlapMm3 = expectedVol;
        }
      }
    }

    let toolsOverlapEachOther = false;
    for (let a = 0; a < effectiveToolIndices.length && !toolsOverlapEachOther; a++) {
      const idxA = effectiveToolIndices[a];
      for (let b = a + 1; b < effectiveToolIndices.length; b++) {
        const idxB = effectiveToolIndices[b];
        if (!bboxesOverlap(toolBBoxes[idxA], toolBBoxes[idxB], AABB_DISJOINT_MARGIN_MM)) {
          continue;
        }
        const pairVol = measurePairCommonSolidVolume(
          oc,
          toolShapes[idxA],
          toolShapes[idxB],
          toolBBoxes[idxA],
          toolBBoxes[idxB]
        );
        if (pairVol === null || pairVol > EFFECTIVE_TOOL_OVERLAP_MIN_MM3) {
          toolsOverlapEachOther = true;
          break;
        }
      }
    }

    return {
      baseBBox,
      baseVolumeMm3,
      toolBBoxes,
      expectedOverlapsMm3,
      effectiveToolIndices,
      expectedSumOverlapMm3,
      maxSingleExpectedOverlapMm3,
      toolsOverlapEachOther,
    };
  } finally {
    localScope.dispose();
  }
}

/**
 * 批次 CUT 逐工具生效與聯集覆蓋驗證契約 (Sprint 1 — S1-4a)：
 * - 互不重疊應生效工具：逐工具殘留交集 `COMMON(result, tool_i) <= max(1e-4, expectedOverlap_i * 1e-3)`
 *   且總體積減量與各工具預期交集總和一致；
 * - 彼此重疊工具組：改採聯集覆蓋驗證（每個應生效工具之殘留交集趨近 0，且總減量落於聯集合理範圍內）。
 */
export function verifyBatchCutCoverage(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: TopoDS_Shape[],
  candidateResult: TopoDS_Shape,
  scope: OCCTScope,
  options?: {
    precomputed?: PrecomputedCutCoverageContext;
    knownResultVolumeMm3?: number;
  }
): BatchCutCoverageReport {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'verifyBatchCutCoverage',
      'COVERAGE',
      'booleanBatchExecutor',
      () => verifyBatchCutCoverageImpl(oc, baseShape, toolShapes, candidateResult, scope, options),
      {
        inputShapes: [baseShape, ...toolShapes, candidateResult],
        params: { toolCount: toolShapes.length, hasPrecomputed: Boolean(options?.precomputed) },
      }
    );
  }
  return verifyBatchCutCoverageImpl(oc, baseShape, toolShapes, candidateResult, scope, options);
}

function verifyBatchCutCoverageImpl(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: TopoDS_Shape[],
  candidateResult: TopoDS_Shape,
  scope: OCCTScope,
  options?: {
    precomputed?: PrecomputedCutCoverageContext;
    knownResultVolumeMm3?: number;
  }
): BatchCutCoverageReport {
  void scope;
  const localScope = new OCCTScope();
  try {
    const ctx =
      options?.precomputed ??
      precomputeCutCoverageContext(oc, baseShape, toolShapes, localScope);

    const resultNull = !candidateResult || candidateResult.IsNull();
    const resultVolumeMm3 = resultNull
      ? 0
      : options?.knownResultVolumeMm3 !== undefined
        ? options.knownResultVolumeMm3
        : measureSolidVolume(oc, candidateResult, localScope);
    const actualVolumeLossMm3 = ctx.baseVolumeMm3 - resultVolumeMm3;

    const entries: BatchCutToolCoverageEntry[] = [];
    const missingToolIndices: number[] = [];

    // 互不重疊工具之嚴格體積守恆快速路徑：
    // 僅當工具兩兩不重疊且實際減量嚴格等於預期交集總和（同時小於 max(1e-4, sum*1e-4) 與最小有效工具之 50%）時，
    // 數學上可保證無單一有效工具漏切，免逐工具對高面數基底重跑 COMMON(result, tool_i)。
    let verifiedByDisjointVolumeBalance = false;
    if (!resultNull && ctx.effectiveToolIndices.length > 0 && !ctx.toolsOverlapEachOther) {
      let minEffectiveExpectedOverlapMm3 = Number.POSITIVE_INFINITY;
      for (const idx of ctx.effectiveToolIndices) {
        const exp = ctx.expectedOverlapsMm3[idx] ?? 0;
        if (exp < minEffectiveExpectedOverlapMm3) {
          minEffectiveExpectedOverlapMm3 = exp;
        }
      }
      const exactSumTolMm3 = Math.min(
        Math.max(1e-4, ctx.expectedSumOverlapMm3 * 1e-4),
        minEffectiveExpectedOverlapMm3 * 0.5
      );
      if (
        Number.isFinite(actualVolumeLossMm3) &&
        actualVolumeLossMm3 > 0 &&
        Math.abs(actualVolumeLossMm3 - ctx.expectedSumOverlapMm3) <= exactSumTolMm3
      ) {
        verifiedByDisjointVolumeBalance = true;
        for (let i = 0; i < toolShapes.length; i++) {
          const expectedOverlapMm3 = ctx.expectedOverlapsMm3[i] ?? 0;
          const effective = expectedOverlapMm3 > EFFECTIVE_TOOL_OVERLAP_MIN_MM3;
          entries.push({
            toolIndex: i,
            expectedOverlapMm3,
            residualOverlapMm3: 0,
            effective,
            covered: true,
            residualToleranceMm3: effective ? Math.max(1e-4, expectedOverlapMm3 * 1e-3) : 0,
          });
        }
      }
    }

    if (!verifiedByDisjointVolumeBalance) {
      const resultBBox = resultNull ? null : computeShapeBBox(oc, candidateResult);
      for (let i = 0; i < toolShapes.length; i++) {
        const expectedOverlapMm3 = ctx.expectedOverlapsMm3[i] ?? 0;
        const effective = expectedOverlapMm3 > EFFECTIVE_TOOL_OVERLAP_MIN_MM3;
        if (!effective) {
          entries.push({
            toolIndex: i,
            expectedOverlapMm3,
            residualOverlapMm3: 0,
            effective: false,
            covered: true,
            residualToleranceMm3: 0,
          });
          continue;
        }

        const residualToleranceMm3 = Math.max(1e-4, expectedOverlapMm3 * 1e-3);
        const residualMeasured = resultNull
          ? 0
          : measurePairCommonSolidVolume(
              oc,
              candidateResult,
              toolShapes[i],
              resultBBox,
              ctx.toolBBoxes[i]
            );
        const residualOverlapMm3 =
          residualMeasured !== null ? residualMeasured : expectedOverlapMm3;
        const covered = residualMeasured !== null && residualOverlapMm3 <= residualToleranceMm3;

        if (!covered) {
          missingToolIndices.push(i);
        }

        entries.push({
          toolIndex: i,
          expectedOverlapMm3,
          residualOverlapMm3,
          effective: true,
          covered,
          residualToleranceMm3,
        });
      }
    }

    let volumeLossConsistent = true;
    if (verifiedByDisjointVolumeBalance) {
      volumeLossConsistent = true;
    } else if (ctx.effectiveToolIndices.length === 0) {
      const noopTol = Math.max(1e-3, ctx.baseVolumeMm3 * 1e-4);
      volumeLossConsistent = Math.abs(actualVolumeLossMm3) <= noopTol;
    } else if (!ctx.toolsOverlapEachOther) {
      const sumTol = Math.max(1e-2, ctx.expectedSumOverlapMm3 * 1e-3, ctx.baseVolumeMm3 * 1e-5);
      volumeLossConsistent = Math.abs(actualVolumeLossMm3 - ctx.expectedSumOverlapMm3) <= sumTol;
    } else {
      const minTol = Math.max(1e-2, ctx.maxSingleExpectedOverlapMm3 * 1e-3);
      const maxTol = Math.max(1e-2, ctx.expectedSumOverlapMm3 * 1e-3, ctx.baseVolumeMm3 * 1e-5);
      volumeLossConsistent =
        actualVolumeLossMm3 >= ctx.maxSingleExpectedOverlapMm3 - minTol &&
        actualVolumeLossMm3 <= ctx.expectedSumOverlapMm3 + maxTol;
    }

    const ok = missingToolIndices.length === 0 && volumeLossConsistent;
    let reason: string;
    if (ok) {
      reason = ctx.toolsOverlapEachOther
        ? `Batch CUT union coverage verified (${ctx.effectiveToolIndices.length} overlapping effective tools, actualLoss=${actualVolumeLossMm3.toFixed(4)} mm³)`
        : verifiedByDisjointVolumeBalance
          ? `Batch CUT disjoint coverage verified via exact volume balance (${ctx.effectiveToolIndices.length} effective tools, actualLoss=${actualVolumeLossMm3.toFixed(4)} mm³, expectedSum=${ctx.expectedSumOverlapMm3.toFixed(4)} mm³)`
          : `Batch CUT disjoint coverage verified (${ctx.effectiveToolIndices.length} effective tools, actualLoss=${actualVolumeLossMm3.toFixed(4)} mm³, expectedSum=${ctx.expectedSumOverlapMm3.toFixed(4)} mm³)`;
    } else {
      const parts: string[] = [];
      if (missingToolIndices.length > 0) {
        const detail = missingToolIndices
          .map((idx) => {
            const e = entries[idx];
            return `#${idx}(residual=${e.residualOverlapMm3.toFixed(4)} > tol=${e.residualToleranceMm3.toFixed(4)}, expected=${e.expectedOverlapMm3.toFixed(4)})`;
          })
          .join(', ');
        parts.push(`missing cut tools [${missingToolIndices.join(', ')}]: ${detail}`);
      }
      if (!volumeLossConsistent) {
        parts.push(
          ctx.toolsOverlapEachOther
            ? `union volume loss out of range (actualLoss=${actualVolumeLossMm3.toFixed(4)}, minSingle=${ctx.maxSingleExpectedOverlapMm3.toFixed(4)}, maxSum=${ctx.expectedSumOverlapMm3.toFixed(4)})`
            : `total volume loss mismatch (actualLoss=${actualVolumeLossMm3.toFixed(4)}, expectedSum=${ctx.expectedSumOverlapMm3.toFixed(4)})`
        );
      }
      reason = `Batch CUT coverage check failed: ${parts.join('; ')}`;
    }

    return {
      ok,
      effectiveToolIndices: [...ctx.effectiveToolIndices],
      missingToolIndices,
      toolsOverlapEachOther: ctx.toolsOverlapEachOther,
      baseVolumeMm3: ctx.baseVolumeMm3,
      resultVolumeMm3,
      actualVolumeLossMm3,
      expectedSumOverlapMm3: ctx.expectedSumOverlapMm3,
      volumeLossConsistent,
      entries,
      reason,
    };
  } finally {
    localScope.dispose();
  }
}

function buildBatchValidationIntent(operation: BooleanOperationType): GeometryValidationIntent {
  return {
    expectedKind: 'MULTI_SOLID',
    operation,
    forbidCrossSolidContact: true,
    allowMultipleShellsPerSolid: true,
    allowEmpty: false,
  };
}

function computeBatchSafeFuzzyCeilingMm(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: TopoDS_Shape[],
  scope: OCCTScope
): number {
  let minCeiling = 1e-3;
  for (const tool of toolShapes) {
    const report = computeSafeBooleanFuzzyCeiling(oc, baseShape, tool, scope);
    if (report.maxSafeFuzzyMm < minCeiling) {
      minCeiling = report.maxSafeFuzzyMm;
    }
  }
  return minCeiling;
}

function evaluateBatchCandidate(
  oc: OpenCascadeInstance,
  operation: BooleanOperationType,
  effectiveBase: TopoDS_Shape,
  normalizedTools: TopoDS_Shape[],
  candidateShape: TopoDS_Shape,
  baseVol: number,
  cutCoverageCtx: PrecomputedCutCoverageContext | null,
  scope: OCCTScope,
  options?: { verifiedPerStep?: boolean }
): BatchCandidateEvaluation {
  const validation = validateGeometry(
    oc,
    candidateShape,
    scope,
    buildBatchValidationIntent(operation)
  );
  const isCrossSolidContact =
    validation.reasons.includes('CROSS_SOLID_SHARED_EDGE') ||
    validation.reasons.includes('CROSS_SOLID_SHARED_VERTEX');

  if (!validation.valid) {
    const canAllowBalancedAxialCrease = (() => {
      if (
        operation !== 'FUSE' ||
        validation.reasons.length !== 1 ||
        validation.reasons[0] !== 'NON_MANIFOLD_EDGE' ||
        !validation.brepValid ||
        validation.solidCount !== 1 ||
        validation.crossSolidContact.hasZeroThicknessContact ||
        validation.edgeSummary.openEdges !== 0 ||
        validation.edgeSummary.sameOrientationEdges !== 0 ||
        validation.vertexSummary.pinchVertices !== 0
      ) {
        return false;
      }
      if (!areAllNonManifoldEdgesBalanced(oc, candidateShape, scope)) {
        return false;
      }
      if (!options?.verifiedPerStep) {
        const baseBox = computeShapeBBox(oc, effectiveBase);
        const allToolsOverlapBase =
          normalizedTools.length > 0 &&
          normalizedTools.every((tool) => {
            const toolBox = computeShapeBBox(oc, tool);
            const overlapVol = measurePairCommonSolidVolume(
              oc,
              effectiveBase,
              tool,
              baseBox,
              toolBox
            );
            return overlapVol !== null && overlapVol > EFFECTIVE_TOOL_OVERLAP_MIN_MM3;
          });
        if (!allToolsOverlapBase) {
          return false;
        }
      }
      return true;
    })();

    if (!canAllowBalancedAxialCrease) {
      return {
        ok: false,
        validation,
        coverage: null,
        isCrossSolidContact,
        reason: `Geometry validation failed (${operation}): [${validation.reasons.join(', ')}] (solids=${validation.solidCount}, openEdges=${validation.edgeSummary.openEdges}, nonManifoldEdges=${validation.edgeSummary.nonManifoldEdges})`,
      };
    }
  }

  if (operation === 'FUSE') {
    const volGuardTol = Math.max(1e-3, baseVol * 1e-4);
    if (baseVol > 1e-3 && validation.totalVolume < baseVol - volGuardTol) {
      return {
        ok: false,
        validation,
        coverage: null,
        isCrossSolidContact: false,
        reason: `Batch FUSE volume collapse (${baseVol.toFixed(4)} -> ${validation.totalVolume.toFixed(4)} mm³)`,
      };
    }
    return {
      ok: true,
      validation,
      coverage: null,
      isCrossSolidContact: false,
      reason: 'OK',
    };
  }

  if (operation === 'CUT') {
    const knownResultVolumeMm3 =
      !validation.isEmpty &&
      validation.solidCount > 0 &&
      validation.solids.every((s) => s.signedVolume > 0)
        ? validation.totalVolume
        : undefined;
    const coverage = verifyBatchCutCoverage(
      oc,
      effectiveBase,
      normalizedTools,
      candidateShape,
      scope,
      {
        ...(cutCoverageCtx ? { precomputed: cutCoverageCtx } : {}),
        ...(knownResultVolumeMm3 !== undefined ? { knownResultVolumeMm3 } : {}),
      }
    );
    if (!coverage.ok) {
      return {
        ok: false,
        validation,
        coverage,
        isCrossSolidContact: false,
        reason: coverage.reason,
      };
    }
    return {
      ok: true,
      validation,
      coverage,
      isCrossSolidContact: false,
      reason: 'OK',
    };
  }

  return {
    ok: true,
    validation,
    coverage: null,
    isCrossSolidContact: false,
    reason: 'OK',
  };
}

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
    if (next !== acc && acc !== effectiveBase && acc !== baseShape) {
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
 * 單次批次多工具布林引擎 (Sprint 1 — S1-4a)：
 * - 透過 `TopTools_ListOfShape_1` 一次填入 `SetArguments([effectiveBase])` 與 `SetTools(normalizedTools)`，
 *   一律開啟 `SetNonDestructive(options?.nonDestructive !== false)`；
 * - 批次結果（含 Glue 路徑）與逐件迴圈結果一律通過 `validateGeometry`（1.1）及
 *   CUT 專用 `verifyBatchCutCoverage`（逐工具覆蓋＋體積減量／聯集覆蓋驗證）；
 * - 若批次（或 Glue）路徑拓撲無效或漏切任一應生效工具，自動退回逐件重試（每步走 `runSingleBooleanOp` /
 *   `executeClassifiedBooleanOp`）並於整批完成後再次以同一驗證契約覆核，仍失敗則拋出明確錯誤。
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
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'batchBooleanShapes',
      'BOOLEAN_PIPELINE',
      'booleanBatchExecutor',
      () => batchBooleanShapesImpl(oc, baseShape, toolShapes, operation, simplify, scope, options),
      {
        inputShapes: [baseShape, ...toolShapes],
        params: {
          operation,
          simplify,
          toolCount: toolShapes.length,
          glueMode: options?.glueMode ?? 'OFF',
        },
        tolerance: options?.fuzzyValue ?? null,
      }
    );
  }
  return batchBooleanShapesImpl(oc, baseShape, toolShapes, operation, simplify, scope, options);
}

function batchBooleanShapesImpl(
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

    const cutCoverageCtx =
      operation === 'CUT'
        ? precomputeCutCoverageContext(oc, effectiveBase, normalizedTools, innerScope)
        : null;
    const baseVol =
      cutCoverageCtx !== null
        ? cutCoverageCtx.baseVolumeMm3
        : measureSolidVolume(oc, effectiveBase, innerScope);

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

    const clampedExplicitFuzzy =
      options?.fuzzyValue !== undefined && Number.isFinite(options.fuzzyValue) && options.fuzzyValue > 0
        ? Math.min(
            options.fuzzyValue,
            computeBatchSafeFuzzyCeilingMm(oc, effectiveBase, normalizedTools, innerScope)
          )
        : options?.fuzzyValue;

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
      const effectiveFuzzy = fuzzyOverride !== undefined ? fuzzyOverride : clampedExplicitFuzzy;
      configureBooleanOp(oc, mkOp, glueToApply, {
        ...options,
        nonDestructive: options?.nonDestructive ?? true,
        ...(effectiveFuzzy !== undefined ? { fuzzyValue: effectiveFuzzy } : {}),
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

      const protectedInputs = [effectiveBase, ...normalizedTools];
      let finalShape = rawShape;
      if (simplify) {
        const unified =
          operation === 'CUT'
            ? unifyBooleanShape(oc, rawShape, innerScope, options?.keepShapes, {
                operation: 'CUT',
              })
            : countFaces(oc, rawShape, innerScope) > 120
              ? rawShape
              : unifySameDomain(oc, rawShape, innerScope, {
                  unifyEdges: true,
                  unifyFaces: true,
                  concatBSplines: false,
                  safeInputMode: true,
                  keepShapes: options?.keepShapes,
                });
        const cleaned = filterDegenerateSliverSolids(
          oc,
          unified,
          innerScope,
          1e-3,
          protectedInputs
        );
        if (operation === 'CUT' && preSimplifyRaw) {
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
        const outVol = measureSolidVolume(oc, finalShape, innerScope);
        if (baseVol > 1e-3 && outVol < baseVol * 0.9) {
          innerScope.track(finalShape);
          throw new Error(`批次布林聯集產生體積潰縮 (${baseVol.toFixed(3)} -> ${outVol.toFixed(6)})`);
        }
      }

      const finalized = finalizeBooleanResult(
        oc,
        finalShape,
        protectedInputs,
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

    const runAndValidateSequential = (
      glueForSeq: BooleanGlueMode,
      fellBackFromBatch: boolean
    ): BatchBooleanResult => {
      const seqShape = runSequentialBooleanLoop(
        oc,
        effectiveBase,
        baseShape,
        normalizedTools,
        operation,
        simplify,
        innerScope,
        { ...options, glueMode: glueForSeq }
      );
      const seqEval = evaluateBatchCandidate(
        oc,
        operation,
        effectiveBase,
        normalizedTools,
        seqShape,
        baseVol,
        cutCoverageCtx,
        innerScope,
        { verifiedPerStep: true }
      );
      if (!seqEval.ok) {
        if (seqShape !== effectiveBase && seqShape !== baseShape) {
          innerScope.track(seqShape);
        }
        throw new Error(
          `批次布林逐件驗證失敗 (${operation}${fellBackFromBatch ? ', after batch fallback' : ''})：${seqEval.reason}`
        );
      }
      innerScope.untrack(seqShape);
      return {
        shape: seqShape,
        usedBatchPath: false,
        glueApplied: isGlueEnabled(glueForSeq) ? glueForSeq : 'OFF',
        fellBackFromGlue,
        fellBackFromBatch,
      };
    };

    if (canUseBatch) {
      try {
        let shapeResult = executeBatchPass(effectiveGlue);
        let glueApplied: BooleanGlueMode = isGlueEnabled(effectiveGlue) ? effectiveGlue : 'OFF';

        let evalRes = evaluateBatchCandidate(
          oc,
          operation,
          effectiveBase,
          normalizedTools,
          shapeResult,
          baseVol,
          cutCoverageCtx,
          innerScope
        );

        if (isGlueEnabled(glueApplied) && guardGlue && !evalRes.ok) {
          if (shapeResult !== effectiveBase && shapeResult !== baseShape) {
            innerScope.track(shapeResult);
          }
          fellBackFromGlue = true;
          glueApplied = 'OFF';
          shapeResult = executeBatchPass('OFF');
          evalRes = evaluateBatchCandidate(
            oc,
            operation,
            effectiveBase,
            normalizedTools,
            shapeResult,
            baseVol,
            cutCoverageCtx,
            innerScope
          );
        }

        if (
          operation === 'CUT' &&
          !evalRes.ok &&
          baseVol > 1e-3 &&
          options?.fuzzyValue === undefined
        ) {
          const safeCeilingMm = computeBatchSafeFuzzyCeilingMm(
            oc,
            effectiveBase,
            normalizedTools,
            innerScope
          );
          const safeLadder = BOOLEAN_FUZZY_RETRY_LADDER.filter((fv) => fv <= safeCeilingMm);
          for (const fuzzyVal of safeLadder) {
            try {
              const fuzzyCand = executeBatchPass('OFF', fuzzyVal);
              const fuzzyEval = evaluateBatchCandidate(
                oc,
                operation,
                effectiveBase,
                normalizedTools,
                fuzzyCand,
                baseVol,
                cutCoverageCtx,
                innerScope
              );
              if (fuzzyEval.ok) {
                if (shapeResult !== effectiveBase && shapeResult !== baseShape) {
                  innerScope.track(shapeResult);
                }
                shapeResult = fuzzyCand;
                evalRes = fuzzyEval;
                glueApplied = 'OFF';
                break;
              }
              if (fuzzyCand !== effectiveBase && fuzzyCand !== baseShape) {
                innerScope.track(fuzzyCand);
              }
            } catch {
              // 繼續嘗試下一級安全模糊容差
            }
          }
        }

        if (!evalRes.ok) {
          if (shapeResult !== effectiveBase && shapeResult !== baseShape) {
            innerScope.track(shapeResult);
          }
          throw new Error(`批次布林驗證未通過 (${operation})：${evalRes.reason}`);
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
        // 批次路徑失敗、拓撲無效或漏切工具時，自動無縫退回逐件重試並覆核全批契約
        return runAndValidateSequential(effectiveGlue, true);
      }
    }

    return runAndValidateSequential(effectiveGlue, false);
  } finally {
    innerScope.dispose();
  }
}

/**
 * 多實體布林組合運算 (Multi-Body Boolean: Fuse / Cut / Common)
 * 支援由 TopoDS_Compound 識別分離獨立本體，多工具時複用單次批次多工具加速路徑，
 * 且批次與逐件路徑皆受 `validateGeometry` 與 `verifyBatchCutCoverage` 保護。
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
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'multiBooleanShapes',
      'BOOLEAN_PIPELINE',
      'booleanBatchExecutor',
      () => multiBooleanShapesImpl(oc, baseShape, toolShapes, operation, simplify, scope, options),
      {
        inputShapes: [baseShape, ...toolShapes],
        params: { operation, simplify, toolCount: toolShapes.length },
      }
    );
  }
  return multiBooleanShapesImpl(oc, baseShape, toolShapes, operation, simplify, scope, options);
}

function multiBooleanShapesImpl(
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

  const preferBatch =
    options?.useBatch !== false && (validTools.length >= 2 || options?.useBatch === true);
  const batchRes = batchBooleanShapes(
    oc,
    baseShape,
    validTools,
    operation,
    simplify,
    scope,
    preferBatch ? options : { ...options, useBatch: false }
  );
  return batchRes.shape;
}
