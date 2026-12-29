/**
 * 布林 Fuse / Cut / Common 與多實體批次布林執行引擎
 * File: FreeWebCad/src/workers/cad/operations/booleanOps/booleanCoreExecutor.ts
 */

import type { Vector3D } from '../../../../types/math';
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
  validateGeometry,
  type GeometryValidationReport,
} from '../geometryValidation';
import { isKernelProfilerEnabled, profileProcedure, recordCacheEvent } from '../../profiler';
import {
  getNumericEnum,
  type BooleanClassifyOptions,
  type BooleanGlueMode,
  type BooleanOpOptions,
  type BooleanOutcomeReport,
  type SafeBooleanFuzzyCeilingReport,
  BOOLEAN_FUZZY_RETRY_LADDER,
  computeSafeBooleanFuzzyCeiling,
  isPlanarOnlyShape,
  isGlueEnabled,
  createConfiguredBooleanOp,
  shouldFillBooleanHistory,
  runWithBooleanFillHistory,
  measureShapeAABB,
  measureSignedVolume,
  measureSignedVolumeAndCentroid,
  measureSolidVolume,
  filterDegenerateSliverSolids,
  getActiveImmutableSolidMetricsCache,
} from './booleanTypesAndConfig';
import {
  trySimplifyBooleanOp,
  unifyBooleanShape,
  unifySameDomain,
  countFaces,
  healInvalidBooleanCut,
  normalizeInputIfBloated,
  sanitizeInflatedBooleanTolerances,
  runShapeFix,
  unifySameDomainKeepingPinchedCylinderSeams,
  type UnifyBooleanShapeResolvedMetrics,
} from './booleanToleranceAndCutHealing';
import {
  healDegenerateSliverFaces,
  stripStrayOpenInternalShells,
} from './booleanSliverAndShellHealing';

interface CutAttemptOutcome {
  shape: TopoDS_Shape | null;
  healthy: boolean;
  isDone: boolean;
  hasWarnings: boolean;
  signedVol: number;
  hasKnownSignedVol?: boolean;
  centroid?: Vector3D;
  brepValid?: boolean;
}

interface IsolatedOverlapResult {
  done: boolean;
  volume: number;
  aabbDisjoint: boolean;
}

interface FusePairCheckCache {
  baseVolume?: number;
  toolVolume?: number;
  overlap?: IsolatedOverlapResult;
}

const CREASE_EDGE_HASH_BOUND = 1_000_003;

import { getOcctEnumToken, OcctEnumToken } from '../../occtCompat';

function getEdgeOrientationNumeric(shape: TopoDS_Shape): OcctEnumToken | undefined {
  if (typeof shape.Orientation_1 === 'function') {
    return getNumericEnum(shape.Orientation_1());
  }
  if (typeof shape.Orientation === 'function') {
    const raw: unknown = shape.Orientation();
    return getNumericEnum(raw);
  }
  return undefined;
}

/**
 * 檢查單一實體內所有非流形邊是否皆為「偶數且正反向配對平衡」的跨相異面軸向折線邊
 * （例如雙對角放樣星瓣共同融合於同一圓柱底座且有實質 3D 重疊體積時於中心軸形成的 4 面平衡共邊）。
 * 若存在任何奇數度（T 形肋/內部片）、正反向失衡、或未配對輔助異常，立即回傳 false。
 */
export function areAllNonManifoldEdgesBalanced(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'areAllNonManifoldEdgesBalanced',
      'VALIDATION',
      'booleanCoreExecutor',
      () => areAllNonManifoldEdgesBalancedImpl(oc, shape, scope),
      { inputShapes: [shape] }
    );
  }
  return areAllNonManifoldEdgesBalancedImpl(oc, shape, scope);
}

function areAllNonManifoldEdgesBalancedImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  void scope;
  const localScope = new OCCTScope();
  try {
    const forwardEnum = getNumericEnum(oc.TopAbs_Orientation.TopAbs_FORWARD) ?? 0;
    const reversedEnum = getNumericEnum(oc.TopAbs_Orientation.TopAbs_REVERSED) ?? 1;
    const internalEnum = getNumericEnum(oc.TopAbs_Orientation.TopAbs_INTERNAL) ?? 2;
    const externalEnum = getNumericEnum(oc.TopAbs_Orientation.TopAbs_EXTERNAL) ?? 3;

    const faces: TopoDS_Shape[] = [];
    const faceBuckets = new Map<number, TopoDS_Shape[]>();
    const faceExp = localScope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (faceExp.More()) {
      const f = localScope.track(faceExp.Current());
      if (f && !f.IsNull()) {
        const h = typeof f.HashCode === 'function' ? f.HashCode(CREASE_EDGE_HASH_BOUND) : 0;
        let bucket = faceBuckets.get(h);
        if (!bucket) {
          bucket = [];
          faceBuckets.set(h, bucket);
        }
        if (!bucket.some((existing) => (typeof existing.IsSame === 'function' ? existing.IsSame(f) : existing === f))) {
          bucket.push(f);
          faces.push(f);
        }
      }
      faceExp.Next();
    }

    interface EdgeBalanceEntry {
      edge: TopoDS_Shape;
      forward: number;
      reversed: number;
      other: number;
      incidentFaceIds: Set<number>;
    }
    const edgeBuckets = new Map<number, EdgeBalanceEntry[]>();
    const allEdges: EdgeBalanceEntry[] = [];

    for (let faceId = 0; faceId < faces.length; faceId++) {
      const face = localScope.track(oc.TopoDS.Face_1(faces[faceId]));
      const edgeExp = localScope.track(
        new oc.TopExp_Explorer_2(
          face,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (edgeExp.More()) {
        const eRaw = localScope.track(edgeExp.Current());
        if (!eRaw || eRaw.IsNull()) {
          edgeExp.Next();
          continue;
        }
        const edge = localScope.track(oc.TopoDS.Edge_1(eRaw));
        if (typeof oc.BRep_Tool?.Degenerated === 'function' && oc.BRep_Tool.Degenerated(edge)) {
          edgeExp.Next();
          continue;
        }
        const ori = getEdgeOrientationNumeric(edge);
        if (ori === internalEnum || ori === externalEnum) {
          edgeExp.Next();
          continue;
        }
        const h = typeof edge.HashCode === 'function' ? edge.HashCode(CREASE_EDGE_HASH_BOUND) : 0;
        let bucket = edgeBuckets.get(h);
        if (!bucket) {
          bucket = [];
          edgeBuckets.set(h, bucket);
        }
        let rec = bucket.find((item) => (typeof item.edge.IsSame === 'function' ? item.edge.IsSame(edge) : item.edge === edge));
        if (!rec) {
          rec = { edge, forward: 0, reversed: 0, other: 0, incidentFaceIds: new Set<number>() };
          bucket.push(rec);
          allEdges.push(rec);
        }
        rec.incidentFaceIds.add(faceId);
        if (ori === forwardEnum) rec.forward++;
        else if (ori === reversedEnum) rec.reversed++;
        else rec.other++;
        edgeExp.Next();
      }
    }

    let nonManifoldCount = 0;
    for (const rec of allEdges) {
      const total = rec.forward + rec.reversed + rec.other;
      if (total <= 2) continue;
      nonManifoldCount++;
      if (
        rec.other !== 0 ||
        rec.forward < 2 ||
        rec.forward !== rec.reversed ||
        total % 2 !== 0 ||
        rec.incidentFaceIds.size !== total
      ) {
        return false;
      }
    }
    return nonManifoldCount > 0;
  } finally {
    localScope.dispose();
  }
}

function isValidOverlappingSingleSolidAxialCreaseFuse(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  candidateShape: TopoDS_Shape,
  validation: GeometryValidationReport,
  baseVolume: number,
  resultVolume: number,
  scope: OCCTScope,
  pairCache?: FusePairCheckCache
): boolean {
  if (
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

  // 先執行純拓撲偶數平衡共邊檢查，不通過時直接早退，避免無謂觸發昂貴之 BRepAlgoAPI_Common_3
  if (!areAllNonManifoldEdgesBalanced(oc, candidateShape, scope)) {
    return false;
  }

  const hasToolVolHit = pairCache?.toolVolume !== undefined;
  if (pairCache && isKernelProfilerEnabled()) {
    recordCacheEvent('fusePairCheckCache', hasToolVolHit);
  }
  const toolVolume = hasToolVolHit
    ? pairCache.toolVolume!
    : measureSolidVolume(oc, toolShape, scope);
  if (pairCache && pairCache.toolVolume === undefined) {
    pairCache.toolVolume = toolVolume;
  }
  if (!(baseVolume > 1e-6) || !(toolVolume > 1e-6) || !(resultVolume > 1e-6)) {
    return false;
  }

  const hasOverlapHit = pairCache?.overlap !== undefined;
  if (pairCache && isKernelProfilerEnabled()) {
    recordCacheEvent('fusePairCheckCache', hasOverlapHit);
  }
  const overlap =
    pairCache?.overlap ?? measureCommonOverlapVolumeIsolated(oc, baseShape, toolShape);
  if (pairCache && !pairCache.overlap) {
    pairCache.overlap = overlap;
  }
  if (!overlap.done || overlap.aabbDisjoint || !(overlap.volume > 1e-6)) {
    return false;
  }

  // 當基底本身已含軸向折線共邊時，獨立 COMMON 可能只回傳部分交集體積；
  // 以集合聯集嚴格上下界 max(|A|, |B|) <= |A ∪ B| <= |A| + |B| - |C_found| 驗證體積守恆
  const volTol = Math.max(1e-4, (baseVolume + toolVolume) * 1e-3);
  const minUnionVolume = Math.max(baseVolume, toolVolume) - volTol;
  const maxUnionVolume = baseVolume + toolVolume - overlap.volume + volTol;
  if (resultVolume < minUnionVolume || resultVolume > maxUnionVolume) {
    return false;
  }

  return true;
}

function hasZeroThicknessReason(validation: GeometryValidationReport | null): boolean {
  if (!validation) return false;
  if (validation.crossSolidContact.hasZeroThicknessContact) return true;
  return validation.reasons.some(
    (r) =>
      r === 'CROSS_SOLID_SHARED_EDGE' ||
      r === 'CROSS_SOLID_SHARED_VERTEX' ||
      r === 'NON_MANIFOLD_EDGE' ||
      r === 'PINCH_VERTEX'
  );
}

function isAcceptedOutcomeStatus(status: BooleanOutcomeReport['status']): boolean {
  return (
    status === 'VALID_CHANGE' ||
    status === 'PROVEN_NO_INTERSECTION' ||
    status === 'LEGAL_FULL_CUT'
  );
}

function formatSafeFuzzyCeilingNote(ceiling: SafeBooleanFuzzyCeilingReport): string {
  const factorDetail =
    ceiling.limitingFactor === 'INTER_SHAPE_GAP' && ceiling.interShapeGapMm !== null
      ? `INTER_SHAPE_GAP=${ceiling.interShapeGapMm.toFixed(6)}mm`
      : ceiling.limitingFactor === 'MIN_FEATURE_SIZE' && ceiling.minProtectedFeatureSizeMm !== null
        ? `MIN_FEATURE_SIZE=${ceiling.minProtectedFeatureSizeMm.toFixed(6)}mm`
        : 'DEFAULT_LADDER_CAP';
  return `safe fuzzy ceiling=${ceiling.maxSafeFuzzyMm.toExponential(3)}mm (${factorDetail})`;
}

function resolveClampedExplicitFuzzy(
  oc: OpenCascadeInstance,
  safeBase: TopoDS_Shape,
  safeTool: TopoDS_Shape,
  requestedFuzzy: number | undefined,
  scope: OCCTScope
): {
  effectiveFuzzy: number | undefined;
  wasClamped: boolean;
  ceiling: SafeBooleanFuzzyCeilingReport | null;
} {
  if (requestedFuzzy === undefined || !Number.isFinite(requestedFuzzy) || requestedFuzzy <= 0) {
    return { effectiveFuzzy: requestedFuzzy, wasClamped: false, ceiling: null };
  }
  const ceiling = computeSafeBooleanFuzzyCeiling(oc, safeBase, safeTool, scope);
  if (requestedFuzzy > ceiling.maxSafeFuzzyMm) {
    return {
      effectiveFuzzy: ceiling.maxSafeFuzzyMm > 0 ? ceiling.maxSafeFuzzyMm : 0,
      wasClamped: true,
      ceiling,
    };
  }
  return { effectiveFuzzy: requestedFuzzy, wasClamped: false, ceiling };
}

/**
 * 在獨立暫存 OCCTScope 內以非破壞、關閉歷史的方式量測 `COMMON(baseShape, toolShape)` 之實際 3D 交集體積；
 * 先行執行嚴格 3D AABB 分離快速路徑，避免無交集情況觸發額外 BOP 開銷。
 * 所有中間 C++ 實例皆於 finally 中完整釋放，零 WASM 洩漏且不污染 TNP 演化歷史。
 */
function measureCommonOverlapVolumeIsolated(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape
): IsolatedOverlapResult {
  const innerScope = new OCCTScope();
  try {
    const baseBox = measureShapeAABB(oc, baseShape, innerScope);
    const toolBox = measureShapeAABB(oc, toolShape, innerScope);
    if (baseBox && toolBox) {
      const eps = 1e-6;
      const disjoint =
        baseBox.maxX < toolBox.minX - eps ||
        toolBox.maxX < baseBox.minX - eps ||
        baseBox.maxY < toolBox.minY - eps ||
        toolBox.maxY < baseBox.minY - eps ||
        baseBox.maxZ < toolBox.minZ - eps ||
        toolBox.maxZ < baseBox.minZ - eps;
      if (disjoint) {
        return { done: true, volume: 0, aabbDisjoint: true };
      }
    }

    const mkCommon = createConfiguredBooleanOp(
      oc,
      'COMMON',
      baseShape,
      toolShape,
      'OFF',
      innerScope,
      { fillHistory: false, nonDestructive: true }
    );
    if (!mkCommon.IsDone()) {
      return { done: false, volume: 0, aabbDisjoint: false };
    }
    const commonShape = mkCommon.Shape();
    if (!commonShape || commonShape.IsNull()) {
      if (commonShape) {
        innerScope.track(commonShape);
      }
      return { done: true, volume: 0, aabbDisjoint: false };
    }
    innerScope.track(commonShape);
    if (countFaces(oc, commonShape, innerScope) === 0) {
      return { done: true, volume: 0, aabbDisjoint: false };
    }
    const volume = measureSolidVolume(oc, commonShape, innerScope);
    return { done: true, volume, aabbDisjoint: false };
  } catch {
    return { done: false, volume: 0, aabbDisjoint: false };
  } finally {
    innerScope.dispose();
  }
}

/**
 * 單次布林結果統一分類器 (Sprint 1 — S1-2)：
 * 即使 OCCT `HasWarnings() === false`，仍一律執行 `validateGeometry` 與體積核對：
 * - `FUSE`：攔截零厚度非流形接觸（外切圓柱、共點/共邊方塊）並合法保留整面貼合單體、重疊單體與完全分離多實體；
 * - `CUT`：透過獨立 `COMMON(base, tool)` 嚴格區分 `VALID_CHANGE`、`LEGAL_FULL_CUT`、
 *          `PROVEN_NO_INTERSECTION`、`EXPECTED_CUT_NO_VOLUME_LOSS`、`INVALID` 與 `INDETERMINATE`；
 * - `COMMON`：區分 `VALID_CHANGE`、`PROVEN_NO_INTERSECTION`（空交集）與 `INVALID`。
 *
 * 本函式不接管 `baseShape`、`toolShape` 或 `candidateShape` 的生命週期；
 * 所有檢驗期間產生的暫存 OCCT 物件一律於本地 `checkScope` 釋放。
 */
export function classifySingleBooleanOutcome(
  oc: OpenCascadeInstance,
  operation: BooleanOperationType,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  candidateShape: TopoDS_Shape | null,
  scope: OCCTScope,
  options?: BooleanClassifyOptions,
  pairCache?: FusePairCheckCache
): BooleanOutcomeReport {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'classifySingleBooleanOutcome',
      'CLASSIFICATION',
      'booleanCoreExecutor',
      () =>
        classifySingleBooleanOutcomeImpl(
          oc,
          operation,
          baseShape,
          toolShape,
          candidateShape,
          scope,
          options,
          pairCache
        ),
      {
        inputShapes: candidateShape ? [baseShape, toolShape, candidateShape] : [baseShape, toolShape],
        params: {
          operation,
          allowFullCut: options?.allowFullCut ?? true,
          attempts: options?.attempts ?? 1,
        },
        tolerance: options?.fuzzyUsed ?? 0,
      }
    );
  }
  return classifySingleBooleanOutcomeImpl(
    oc,
    operation,
    baseShape,
    toolShape,
    candidateShape,
    scope,
    options,
    pairCache
  );
}

function classifySingleBooleanOutcomeImpl(
  oc: OpenCascadeInstance,
  operation: BooleanOperationType,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  candidateShape: TopoDS_Shape | null,
  scope: OCCTScope,
  options?: BooleanClassifyOptions,
  pairCache?: FusePairCheckCache
): BooleanOutcomeReport {
  void scope;
  const allowFullCut = options?.allowFullCut ?? true;
  const forbidCrossSolidContact = options?.forbidCrossSolidContact ?? true;
  const fuzzyUsed = options?.fuzzyUsed ?? 0;
  const attempts = options?.attempts ?? 1;
  const hadWarnings = options?.hadWarnings ?? false;

  const checkScope = new OCCTScope();
  try {
    const hasBaseVolHit = pairCache?.baseVolume !== undefined;
    if (pairCache && isKernelProfilerEnabled()) {
      recordCacheEvent('fusePairCheckCache', hasBaseVolHit);
    }
    const baseVolume = hasBaseVolHit
      ? pairCache.baseVolume!
      : measureSolidVolume(oc, baseShape, checkScope);
    const hasCandidate = Boolean(candidateShape && !candidateShape.IsNull());
    const resolveCandidateVolume = (validation: GeometryValidationReport): number => {
      if (!hasCandidate || validation.isEmpty || !candidateShape) return 0;
      if (
        validation.solidCount > 0 &&
        validation.solids.length === validation.solidCount &&
        validation.solids.every((s) => s.signedVolume > 0)
      ) {
        return validation.totalVolume;
      }
      return measureSolidVolume(oc, candidateShape, checkScope);
    };

    const knownValidationHints = {
      ...(options?.knownCandidateBrepValid === true ? { knownBrepValid: true } : {}),
      ...(options?.knownCandidateSignedVolume !== undefined &&
      Number.isFinite(options.knownCandidateSignedVolume)
        ? { knownSingleSolidSignedVolume: options.knownCandidateSignedVolume }
        : {}),
    };

    if (operation === 'FUSE') {
      const validation = validateGeometry(oc, candidateShape, checkScope, {
        expectedKind: 'MULTI_SOLID',
        operation: 'FUSE',
        allowEmpty: false,
        forbidCrossSolidContact,
        allowMultipleShellsPerSolid: true,
        ...knownValidationHints,
      });
      const resultVolume = resolveCandidateVolume(validation);
      const volumeDelta = resultVolume - baseVolume;

      if (!validation.valid) {
        const allowOverlappingAxialCrease =
          hasCandidate &&
          candidateShape !== null &&
          isValidOverlappingSingleSolidAxialCreaseFuse(
            oc,
            baseShape,
            toolShape,
            candidateShape,
            validation,
            baseVolume,
            resultVolume,
            checkScope,
            pairCache
          );
        if (!allowOverlappingAxialCrease) {
          const isZeroThickness = hasZeroThicknessReason(validation);
          const reason = isZeroThickness
            ? `FUSE rejected zero-thickness non-manifold contact (${validation.reasons.join(', ')})`
            : validation.isEmpty
              ? 'FUSE produced null or empty result'
              : `FUSE topology validation failed (${validation.reasons.join(', ')})`;
          return {
            status: 'INVALID',
            operation,
            shape: candidateShape,
            validation,
            baseVolume,
            resultVolume,
            volumeDelta,
            fuzzyUsed,
            attempts,
            hadWarnings,
            reason,
          };
        }
      }

      if (baseVolume > 1e-9 && resultVolume < baseVolume * 0.9) {
        return {
          status: 'INVALID',
          operation,
          shape: candidateShape,
          validation,
          baseVolume,
          resultVolume,
          volumeDelta,
          fuzzyUsed,
          attempts,
          hadWarnings,
          reason: `FUSE produced collapsed union volume (baseVol=${baseVolume.toFixed(6)}, resultVol=${resultVolume.toFixed(6)})`,
        };
      }

      return {
        status: 'VALID_CHANGE',
        operation,
        shape: candidateShape,
        validation,
        baseVolume,
        resultVolume,
        volumeDelta,
        fuzzyUsed,
        attempts,
        hadWarnings,
        reason:
          validation.solidCount > 1
            ? `FUSE produced ${validation.solidCount} valid disjoint solids without zero-thickness contact`
            : `FUSE produced valid merged solid (volume=${resultVolume.toFixed(6)})`,
      };
    }

    if (operation === 'CUT') {
      const validation = validateGeometry(oc, candidateShape, checkScope, {
        expectedKind: 'MULTI_SOLID',
        operation: 'CUT',
        allowEmpty: true,
        forbidCrossSolidContact,
        allowMultipleShellsPerSolid: true,
        ...knownValidationHints,
      });
      const resultVolume = resolveCandidateVolume(validation);
      const volumeDelta = resultVolume - baseVolume;

      // 1) 空結果：以獨立 COMMON(base, tool) 判定合法完全切空 vs 異常空形體
      if (!hasCandidate || validation.isEmpty) {
        if (baseVolume <= 1e-9) {
          return {
            status: allowFullCut ? 'LEGAL_FULL_CUT' : 'INVALID',
            operation,
            shape: candidateShape,
            validation,
            baseVolume,
            resultVolume: 0,
            volumeDelta: -baseVolume,
            fuzzyUsed,
            attempts,
            hadWarnings,
            reason: allowFullCut
              ? 'CUT produced empty result on zero-volume base (LEGAL_FULL_CUT)'
              : 'CUT produced empty result but allowFullCut is false',
          };
        }
        const overlap = measureCommonOverlapVolumeIsolated(oc, baseShape, toolShape);
        const fullCutTol = Math.max(1e-4, baseVolume * 1e-4);
        if (overlap.done && Math.abs(overlap.volume - baseVolume) <= fullCutTol) {
          return {
            status: allowFullCut ? 'LEGAL_FULL_CUT' : 'INVALID',
            operation,
            shape: candidateShape,
            validation,
            baseVolume,
            resultVolume: 0,
            volumeDelta: -baseVolume,
            fuzzyUsed,
            attempts,
            hadWarnings,
            reason: allowFullCut
              ? `CUT legally removed entire base solid (commonVol=${overlap.volume.toFixed(6)}, baseVol=${baseVolume.toFixed(6)})`
              : `CUT removed entire base solid (commonVol=${overlap.volume.toFixed(6)}) but allowFullCut is false`,
          };
        }
        return {
          status: 'INDETERMINATE',
          operation,
          shape: candidateShape,
          validation,
          baseVolume,
          resultVolume: 0,
          volumeDelta: -baseVolume,
          fuzzyUsed,
          attempts,
          hadWarnings,
          reason: `CUT produced empty result despite base not enveloped by tool (commonVol=${overlap.done ? overlap.volume.toFixed(6) : 'failed'}, baseVol=${baseVolume.toFixed(6)})`,
        };
      }

      // 2) 非空結果拓撲驗證
      if (!validation.valid) {
        return {
          status: 'INVALID',
          operation,
          shape: candidateShape,
          validation,
          baseVolume,
          resultVolume,
          volumeDelta,
          fuzzyUsed,
          attempts,
          hadWarnings,
          reason: `CUT topology validation failed (${validation.reasons.join(', ')})`,
        };
      }

      // 3) 體積膨脹異常守衛
      if (baseVolume > 1e-9 && resultVolume > baseVolume + Math.max(1e-2, baseVolume * 1e-3)) {
        return {
          status: 'INVALID',
          operation,
          shape: candidateShape,
          validation,
          baseVolume,
          resultVolume,
          volumeDelta,
          fuzzyUsed,
          attempts,
          hadWarnings,
          reason: `CUT result volume (${resultVolume.toFixed(6)}) exceeded baseVolume (${baseVolume.toFixed(6)})`,
        };
      }

      // 4) 幾乎無體積損失：即使 hadWarnings === false，仍須經獨立 COMMON 驗證是否真無交集
      const volumeLoss = baseVolume - resultVolume;
      const noLossTol = Math.max(1e-6, baseVolume * 1e-7);
      if (volumeLoss <= noLossTol) {
        const overlap = measureCommonOverlapVolumeIsolated(oc, baseShape, toolShape);
        if (overlap.aabbDisjoint || (overlap.done && overlap.volume <= 1e-7)) {
          return {
            status: 'PROVEN_NO_INTERSECTION',
            operation,
            shape: candidateShape,
            validation,
            baseVolume,
            resultVolume,
            volumeDelta,
            fuzzyUsed,
            attempts,
            hadWarnings,
            reason: overlap.aabbDisjoint
              ? 'CUT proven no intersection (AABB disjoint; base preserved)'
              : `CUT proven no intersection (independent COMMON volume=${overlap.volume.toFixed(9)} <= 1e-7; base preserved)`,
          };
        }
        const significantOverlapTol = Math.min(1e-6, Math.max(1e-7, baseVolume * 1e-7));
        if (overlap.done && overlap.volume > significantOverlapTol) {
          return {
            status: 'EXPECTED_CUT_NO_VOLUME_LOSS',
            operation,
            shape: candidateShape,
            validation,
            baseVolume,
            resultVolume,
            volumeDelta,
            fuzzyUsed,
            attempts,
            hadWarnings,
            reason: `CUT lost negligible volume (loss=${volumeLoss.toFixed(9)}, hadWarnings=${String(hadWarnings)}) despite proven COMMON overlap volume=${overlap.volume.toFixed(6)}`,
          };
        }
        if (options?.expectedVolumeReduction || !overlap.done) {
          return {
            status: 'INDETERMINATE',
            operation,
            shape: candidateShape,
            validation,
            baseVolume,
            resultVolume,
            volumeDelta,
            fuzzyUsed,
            attempts,
            hadWarnings,
            reason: `CUT lost negligible volume (loss=${volumeLoss.toFixed(9)}) and overlap verification was indeterminate`,
          };
        }
        return {
          status: 'PROVEN_NO_INTERSECTION',
          operation,
          shape: candidateShape,
          validation,
          baseVolume,
          resultVolume,
          volumeDelta,
          fuzzyUsed,
          attempts,
          hadWarnings,
          reason: `CUT independent COMMON volume=${overlap.volume.toFixed(9)} within non-intersection tolerance`,
        };
      }

      return {
        status: 'VALID_CHANGE',
        operation,
        shape: candidateShape,
        validation,
        baseVolume,
        resultVolume,
        volumeDelta,
        fuzzyUsed,
        attempts,
        hadWarnings,
        reason: `CUT succeeded with valid topology and volumeLoss=${volumeLoss.toFixed(6)}`,
      };
    }

    // COMMON
    const validation = validateGeometry(oc, candidateShape, checkScope, {
      expectedKind: 'MULTI_SOLID',
      operation: 'COMMON',
      allowEmpty: true,
      forbidCrossSolidContact,
      allowMultipleShellsPerSolid: true,
      ...knownValidationHints,
    });
    const resultVolume = resolveCandidateVolume(validation);
    const volumeDelta = resultVolume - baseVolume;

    if (!hasCandidate || validation.isEmpty) {
      return {
        status: 'PROVEN_NO_INTERSECTION',
        operation,
        shape: candidateShape,
        validation,
        baseVolume,
        resultVolume: 0,
        volumeDelta: -baseVolume,
        fuzzyUsed,
        attempts,
        hadWarnings,
        reason: 'COMMON produced empty intersection',
      };
    }

    if (!validation.valid) {
      return {
        status: 'INVALID',
        operation,
        shape: candidateShape,
        validation,
        baseVolume,
        resultVolume,
        volumeDelta,
        fuzzyUsed,
        attempts,
        hadWarnings,
        reason: `COMMON topology validation failed (${validation.reasons.join(', ')})`,
      };
    }

    return {
      status: 'VALID_CHANGE',
      operation,
      shape: candidateShape,
      validation,
      baseVolume,
      resultVolume,
      volumeDelta,
      fuzzyUsed,
      attempts,
      hadWarnings,
      reason: `COMMON produced valid intersection (volume=${resultVolume.toFixed(6)})`,
    };
  } finally {
    checkScope.dispose();
  }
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
    if (baseVol > 1e-9 && countFaces(oc, preSimplifyRaw, attemptScope) === 0) {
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
    const rawMeasured =
      rawFaces > 0 ? measureSignedVolumeAndCentroid(oc, rawShape, attemptScope) : null;
    const rawSignedVol = rawMeasured
      ? rawMeasured.signedVolume
      : rawFaces > 0
        ? measureSignedVolume(oc, rawShape, attemptScope)
        : 0;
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
    let healMetrics: UnifyBooleanShapeResolvedMetrics | undefined;
    if (simplify) {
      let unifyMetrics: UnifyBooleanShapeResolvedMetrics | undefined;
      const unified = rawHasValidPositiveVol
        ? unifyBooleanShape(oc, rawShape, attemptScope, options?.keepShapes, {
            operation: 'CUT',
            knownInputVolume: rawFaces > 0 ? Math.abs(rawSignedVol) : undefined,
            onResolvedMetrics: (m) => {
              unifyMetrics = m;
            },
          })
        : runWithBooleanFillHistory(false, () =>
            unifyBooleanShape(oc, rawShape, attemptScope, options?.keepShapes, {
              operation: 'CUT',
              knownInputVolume: rawFaces > 0 ? Math.abs(rawSignedVol) : undefined,
              onResolvedMetrics: (m) => {
                unifyMetrics = m;
              },
            })
          );
      if (unified === rawShape && rawFaces > 0) {
        unifyMetrics = {
          signedVolume: rawSignedVol,
          centroid: rawMeasured?.centroid,
        };
      }
      const cleaned = filterDegenerateSliverSolids(
        oc,
        unified,
        attemptScope,
        1e-3,
        [safeBase, safeTool]
      );
      if (cleaned !== unified && unified !== rawShape && unified !== preSimplifyRaw) {
        attemptScope.track(unified);
      }
      const cleanedMatchesUnified = cleaned === unified;
      candidate = healInvalidBooleanCut(oc, cleaned, preSimplifyRaw, rawShape, baseVol, attemptScope, {
        ...(cleanedMatchesUnified && unifyMetrics?.signedVolume !== undefined
          ? {
              knownCandidateSignedVolume: unifyMetrics.signedVolume,
              knownCandidateCentroid: unifyMetrics.centroid,
              knownCandidateBrepValid: unifyMetrics.brepValid,
            }
          : {}),
        ...(rawFaces > 0
          ? {
              knownRawSignedVolume: rawSignedVol,
              knownRawCentroid: rawMeasured?.centroid,
            }
          : {}),
        onResolvedMetrics: (m) => {
          healMetrics = m;
        },
      });
    } else {
      candidate = healInvalidBooleanCut(oc, rawShape, preSimplifyRaw, rawShape, baseVol, attemptScope, {
        ...(rawFaces > 0
          ? {
              knownCandidateSignedVolume: rawSignedVol,
              knownCandidateCentroid: rawMeasured?.centroid,
              knownRawSignedVolume: rawSignedVol,
              knownRawCentroid: rawMeasured?.centroid,
            }
          : {}),
        onResolvedMetrics: (m) => {
          healMetrics = m;
        },
      });
    }

    attemptScope.untrack(candidate);
    if (preSimplifyRaw !== candidate && !preSimplifyRaw.IsNull()) {
      attemptScope.track(preSimplifyRaw);
    }
    if (rawShape !== candidate && rawShape !== preSimplifyRaw && !rawShape.IsNull()) {
      attemptScope.track(rawShape);
    }
    const hasKnownSignedVol =
      healMetrics?.signedVolume !== undefined && Number.isFinite(healMetrics.signedVolume);
    return {
      shape: candidate,
      healthy: true,
      isDone: true,
      hasWarnings,
      signedVol: hasKnownSignedVol ? healMetrics!.signedVolume! : 0,
      hasKnownSignedVol,
      centroid: healMetrics?.centroid,
      brepValid: healMetrics?.brepValid === true,
    };
  } catch {
    return { shape: null, healthy: false, isDone: false, hasWarnings: false, signedVol: 0 };
  } finally {
    attemptScope.dispose();
  }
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
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'finalizeBooleanResult',
      'HEALING',
      'booleanCoreExecutor',
      () => finalizeBooleanResultImpl(oc, candidate, inputShapes, scope, keepShapes),
      { inputShapes: [candidate] }
    );
  }
  return finalizeBooleanResultImpl(oc, candidate, inputShapes, scope, keepShapes);
}

function finalizeBooleanResultImpl(
  oc: OpenCascadeInstance,
  candidate: TopoDS_Shape,
  inputShapes: TopoDS_Shape[],
  scope: OCCTScope,
  keepShapes?: TopoDS_Shape[]
): TopoDS_Shape {
  if (!candidate || candidate.IsNull()) {
    return candidate;
  }
  const cleaned = filterDegenerateSliverSolids(oc, candidate, scope, 1e-3, inputShapes);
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

function finalizeCandidateIfNonEmpty(
  oc: OpenCascadeInstance,
  candidate: TopoDS_Shape | null,
  inputShapes: TopoDS_Shape[],
  scope: OCCTScope,
  keepShapes?: TopoDS_Shape[]
): TopoDS_Shape | null {
  if (!candidate || candidate.IsNull()) {
    return candidate;
  }
  if (countFaces(oc, candidate, scope) === 0) {
    return candidate;
  }
  return finalizeBooleanResult(oc, candidate, inputShapes, scope, keepShapes);
}

/**
 * 執行單次 FUSE 並回傳結構化分類報告；
 * 遇到零厚度非流形接觸（`CROSS_SOLID_SHARED_EDGE` / `CROSS_SOLID_SHARED_VERTEX` / `NON_MANIFOLD_EDGE` / `PINCH_VERTEX`）
 * 立即拒絕並釋放候選形體，絕不進入模糊容差重試階梯或條件式 SetGlue 焊合。
 */
function resolveInputVolumeWithCache(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  knownVolume: number | undefined,
  canSeedImmutableCache: boolean
): number {
  if (knownVolume !== undefined && Number.isFinite(knownVolume)) {
    return Math.abs(knownVolume);
  }
  const activeCache = canSeedImmutableCache ? getActiveImmutableSolidMetricsCache() : null;
  if (activeCache) {
    const cached = activeCache.get(shape);
    if (cached && Number.isFinite(cached.volume)) {
      if (isKernelProfilerEnabled()) {
        recordCacheEvent('solidMassCache', true);
      }
      return cached.volume;
    }
  }
  const measured = activeCache ? measureSignedVolumeAndCentroid(oc, shape, scope) : null;
  const signedVol = measured ? measured.signedVolume : measureSignedVolume(oc, shape, scope);
  const vol = Math.abs(signedVol);
  if (activeCache && measured) {
    activeCache.set(oc, shape, {
      signedVolume: measured.signedVolume,
      volume: vol,
      centroid: measured.centroid,
    });
  }
  return vol;
}

function seedAcceptedBooleanResultMetrics(
  oc: OpenCascadeInstance,
  report: BooleanOutcomeReport,
  resolved: { shape: TopoDS_Shape; signedVolume: number; centroid?: Vector3D } | null
): void {
  if (
    !resolved ||
    !resolved.centroid ||
    !isAcceptedOutcomeStatus(report.status) ||
    !report.shape ||
    report.shape.IsNull() ||
    report.shape !== resolved.shape ||
    !Number.isFinite(resolved.signedVolume)
  ) {
    return;
  }
  const activeCache = getActiveImmutableSolidMetricsCache();
  if (!activeCache) {
    return;
  }
  activeCache.set(oc, report.shape, {
    signedVolume: resolved.signedVolume,
    volume: Math.abs(resolved.signedVolume),
    centroid: resolved.centroid,
  });
}

function executeClassifiedFuseOp(
  oc: OpenCascadeInstance,
  safeBase: TopoDS_Shape,
  safeTool: TopoDS_Shape,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions & BooleanClassifyOptions,
  canSeedBase = false,
  canSeedTool = false
): BooleanOutcomeReport {
  const baseVol = resolveInputVolumeWithCache(oc, safeBase, scope, options?.knownBaseVolume, canSeedBase);
  const toolVol = resolveInputVolumeWithCache(oc, safeTool, scope, options?.knownToolVolume, canSeedTool);
  const pairCache: FusePairCheckCache = { baseVolume: baseVol, toolVolume: toolVol };
  const classifyBaseOpts: BooleanClassifyOptions = {
    allowFullCut: options?.allowFullCut,
    forbidCrossSolidContact: options?.forbidCrossSolidContact,
    expectedVolumeReduction: options?.expectedVolumeReduction,
  };

  if (baseVol > 1e-3 && toolVol <= 1e-7) {
    return {
      status: 'INVALID',
      operation: 'FUSE',
      shape: null,
      validation: null,
      baseVolume: baseVol,
      resultVolume: 0,
      volumeDelta: -baseVol,
      fuzzyUsed: options?.fuzzyValue ?? 0,
      attempts: 1,
      hadWarnings: false,
      reason: 'fuseShapes: toolShape has zero or degenerate volume; aborting union to protect base solid',
    };
  }

  // 對大型複雜實體與局部工具體，優先以局部面濾除布林聯集加速；仍須經統一分類驗證
  if (!isGlueEnabled(options?.glueMode)) {
    const localizedMeta: { brepValid?: boolean; signedVolume?: number } = {};
    const localized = tryLocalizedBooleanFuse(oc, safeBase, safeTool, {
      knownBaseVolume: baseVol,
      knownToolVolume: toolVol,
      outMeta: localizedMeta,
    });
    if (localized && !localized.IsNull()) {
      const finalizedLoc = finalizeBooleanResult(
        oc,
        localized,
        [safeBase, safeTool],
        scope,
        options?.keepShapes
      );
      const unchangedFromLocalized = finalizedLoc === localized;
      const locReport = classifySingleBooleanOutcome(
        oc,
        'FUSE',
        safeBase,
        safeTool,
        finalizedLoc,
        scope,
        {
          ...classifyBaseOpts,
          fuzzyUsed: 0,
          attempts: 1,
          hadWarnings: false,
          ...(unchangedFromLocalized && localizedMeta.brepValid === true
            ? { knownCandidateBrepValid: true }
            : {}),
          ...(unchangedFromLocalized &&
          localizedMeta.signedVolume !== undefined &&
          Number.isFinite(localizedMeta.signedVolume)
            ? { knownCandidateSignedVolume: localizedMeta.signedVolume }
            : {}),
        },
        pairCache
      );
      if (locReport.status === 'VALID_CHANGE') {
        if (shouldFillBooleanHistory(options?.fillHistory)) {
          captureActiveBuilderEvolution(oc, safeBase, finalizedLoc, undefined, scope);
        }
        return locReport;
      }
      scope.track(finalizedLoc);
      if (hasZeroThicknessReason(locReport.validation)) {
        return { ...locReport, shape: null };
      }
    }
  }

  const explicitFuzzyGuard = resolveClampedExplicitFuzzy(
    oc,
    safeBase,
    safeTool,
    options?.fuzzyValue,
    scope
  );
  const clampedPrimaryOptions: BooleanOpOptions | undefined = explicitFuzzyGuard.wasClamped
    ? { ...options, fuzzyValue: explicitFuzzyGuard.effectiveFuzzy }
    : options;

  const runFusePass = (
    glueMode: BooleanGlueMode | undefined,
    fuzzyOverride: number | undefined,
    attemptIndex: number
  ): BooleanOutcomeReport => {
    const fuzzyUsed = fuzzyOverride ?? clampedPrimaryOptions?.fuzzyValue ?? 0;
    const passOptions: BooleanOpOptions | undefined =
      fuzzyOverride !== undefined
        ? { ...clampedPrimaryOptions, fuzzyValue: fuzzyOverride }
        : clampedPrimaryOptions;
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
      return {
        status: 'INDETERMINATE',
        operation: 'FUSE',
        shape: null,
        validation: null,
        baseVolume: baseVol,
        resultVolume: 0,
        volumeDelta: -baseVol,
        fuzzyUsed,
        attempts: attemptIndex,
        hadWarnings: false,
        reason: 'BRepAlgoAPI_Fuse_3 failed to compute solid union (IsDone() === false)',
      };
    }
    const hadWarnings = Boolean(
      (mkFuse as unknown as { HasWarnings?: () => boolean }).HasWarnings?.()
    );
    let rawShape = mkFuse.Shape();
    if (!rawShape || rawShape.IsNull()) {
      if (rawShape) scope.track(rawShape);
      return classifySingleBooleanOutcome(
        oc,
        'FUSE',
        safeBase,
        safeTool,
        null,
        scope,
        {
          ...classifyBaseOpts,
          fuzzyUsed,
          attempts: attemptIndex,
          hadWarnings,
        },
        pairCache
      );
    }

    const rawFaceCount = countFaces(oc, rawShape, scope);
    if (simplify && rawFaceCount > 120) {
      // 對超大型複合結果（>120 面）以 SimplifyResult 取代 O(N^2) 全域 UnifySameDomain
      scope.track(rawShape);
      trySimplifyBooleanOp(mkFuse);
      rawShape = mkFuse.Shape();
      if (!rawShape || rawShape.IsNull()) {
        if (rawShape) scope.track(rawShape);
        return classifySingleBooleanOutcome(
          oc,
          'FUSE',
          safeBase,
          safeTool,
          null,
          scope,
          {
            ...classifyBaseOpts,
            fuzzyUsed,
            attempts: attemptIndex,
            hadWarnings,
          },
          pairCache
        );
      }
    }

    const rawMeasured = measureSignedVolumeAndCentroid(oc, rawShape, scope);
    const rawSignedVol = rawMeasured
      ? rawMeasured.signedVolume
      : measureSignedVolume(oc, rawShape, scope);
    const rawVol = Math.abs(rawSignedVol);
    if (baseVol > 1e-3 && rawVol < baseVol * 0.9) {
      const collapsedReport = classifySingleBooleanOutcome(
        oc,
        'FUSE',
        safeBase,
        safeTool,
        rawShape,
        scope,
        {
          ...classifyBaseOpts,
          fuzzyUsed,
          attempts: attemptIndex,
          hadWarnings,
          knownCandidateSignedVolume: rawSignedVol,
        },
        pairCache
      );
      scope.track(rawShape);
      return {
        ...collapsedReport,
        status: 'INVALID',
        shape: null,
        reason: `BRepAlgoAPI_Fuse_3 produced collapsed union (baseVol=${baseVol.toFixed(3)}, outVol=${rawVol.toFixed(6)})`,
      };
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

    let preFinal: TopoDS_Shape = rawShape;
    let preFinalReport: BooleanOutcomeReport | null = null;
    let preFinalMetrics: UnifyBooleanShapeResolvedMetrics = {
      signedVolume: rawSignedVol,
      centroid: rawMeasured?.centroid,
    };
    if (simplify && rawFaceCount <= 120) {
      const beforeUnifyCheckpoint = captureActiveEvolutionCheckpoint();
      let unifyMetrics: UnifyBooleanShapeResolvedMetrics | undefined;
      const unified = unifyBooleanShape(oc, rawShape, scope, options?.keepShapes, {
        operation: 'FUSE',
        knownInputVolume: rawVol,
        onResolvedMetrics: (m) => {
          unifyMetrics = m;
        },
      });
      if (unified !== rawShape) {
        const unifiedSignedVol =
          unifyMetrics?.signedVolume !== undefined && Number.isFinite(unifyMetrics.signedVolume)
            ? unifyMetrics.signedVolume
            : measureSignedVolume(oc, unified, scope);
        const unifiedVol = Math.abs(unifiedSignedVol);
        if (baseVol > 1e-3 && unifiedVol < baseVol * 0.9) {
          restoreActiveEvolutionCheckpoint(beforeUnifyCheckpoint);
          scope.track(unified);
          preFinal = rawShape;
        } else {
          const unifiedReport = classifySingleBooleanOutcome(
            oc,
            'FUSE',
            safeBase,
            safeTool,
            unified,
            scope,
            {
              ...classifyBaseOpts,
              fuzzyUsed,
              attempts: attemptIndex,
              hadWarnings,
              knownCandidateSignedVolume: unifiedSignedVol,
              ...(unifyMetrics?.brepValid === true ? { knownCandidateBrepValid: true } : {}),
            },
            pairCache
          );
          if (unifiedReport.status === 'VALID_CHANGE') {
            scope.track(rawShape);
            preFinal = unified;
            preFinalReport = unifiedReport;
            preFinalMetrics = {
              signedVolume: unifiedSignedVol,
              centroid: unifyMetrics?.centroid,
              brepValid: unifiedReport.validation?.brepValid,
            };
          } else {
            const rawReport = classifySingleBooleanOutcome(
              oc,
              'FUSE',
              safeBase,
              safeTool,
              rawShape,
              scope,
              {
                ...classifyBaseOpts,
                fuzzyUsed,
                attempts: attemptIndex,
                hadWarnings,
                knownCandidateSignedVolume: rawSignedVol,
              },
              pairCache
            );
            const rawIsStrictlySafer =
              rawReport.status === 'VALID_CHANGE' ||
              (Boolean(rawReport.validation?.brepValid) && !unifiedReport.validation?.brepValid);
            if (rawIsStrictlySafer) {
              // unifySameDomain 偶爾會產生幾何公差/PCurve 瑕疵（BRepCheck(false)=true 但 BRepCheck(true)=false），
              // 先於複本上嘗試一次 ShapeFix_Shape_2 癒合；僅在完全通過 validateGeometry 且面數與體積守恆時採用，否則安全回退 rawShape。
              let healedUnified: TopoDS_Shape | null = null;
              let healedUnifiedReport: BooleanOutcomeReport | null = null;
              if (!unifiedReport.validation?.brepValid) {
                const healScope = new OCCTScope();
                try {
                  let fixInput: TopoDS_Shape = unified;
                  let copiedOk = false;
                  if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
                    const copyOp = healScope.track(new oc.BRepBuilderAPI_Copy_2(unified, true, false));
                    if (copyOp.IsDone()) {
                      const copied = healScope.track(copyOp.Shape());
                      if (copied && !copied.IsNull()) {
                        fixInput = copied;
                        copiedOk = true;
                      }
                    }
                  }
                  const fixed = copiedOk ? runShapeFix(oc, fixInput, healScope) : null;
                  const candidates: TopoDS_Shape[] = [];
                  if (fixed && !fixed.IsNull() && fixed !== unified) {
                    candidates.push(fixed);
                  }
                  const unifiedFaces = countFaces(oc, unified, healScope);
                  const volTol = Math.max(1e-2, Math.abs(rawVol) * 1e-3);
                  for (const cand of candidates) {
                    const fixedReport = classifySingleBooleanOutcome(
                      oc,
                      'FUSE',
                      safeBase,
                      safeTool,
                      cand,
                      healScope,
                      {
                        ...classifyBaseOpts,
                        fuzzyUsed,
                        attempts: attemptIndex,
                        hadWarnings,
                      },
                      pairCache
                    );
                    const fixedFaces = countFaces(oc, cand, healScope);
                    if (
                      fixedReport.status === 'VALID_CHANGE' &&
                      fixedFaces === unifiedFaces &&
                      Math.abs(fixedReport.resultVolume - rawVol) <= volTol
                    ) {
                      healScope.untrack(cand);
                      healedUnified = cand;
                      healedUnifiedReport = fixedReport;
                      break;
                    } else if (cand !== fixInput) {
                      healScope.track(cand);
                    }
                  }
                  let healedMetrics: UnifyBooleanShapeResolvedMetrics | undefined;
                  if (!healedUnified) {
                    let seamMetrics:
                      | { signedVolume: number; centroid?: Vector3D; brepValid: boolean }
                      | undefined;
                    const seamHealed = unifySameDomainKeepingPinchedCylinderSeams(
                      oc,
                      rawShape,
                      unified,
                      healScope,
                      rawVol,
                      (m) => {
                        seamMetrics = m;
                      }
                    );
                    if (seamHealed && !seamHealed.IsNull() && seamHealed !== unified) {
                      const seamReport = classifySingleBooleanOutcome(
                        oc,
                        'FUSE',
                        safeBase,
                        safeTool,
                        seamHealed,
                        healScope,
                        {
                          ...classifyBaseOpts,
                          fuzzyUsed,
                          attempts: attemptIndex,
                          hadWarnings,
                          ...(seamMetrics
                            ? {
                                knownCandidateSignedVolume: seamMetrics.signedVolume,
                                knownCandidateBrepValid: seamMetrics.brepValid,
                              }
                            : {}),
                        },
                        pairCache
                      );
                      const seamFaces = countFaces(oc, seamHealed, healScope);
                      if (
                        seamReport.status === 'VALID_CHANGE' &&
                        seamFaces < rawFaceCount &&
                        seamFaces >= unifiedFaces &&
                        Math.abs(seamReport.resultVolume - rawVol) <= volTol
                      ) {
                        healScope.untrack(seamHealed);
                        healedUnified = seamHealed;
                        healedUnifiedReport = seamReport;
                        healedMetrics = seamMetrics;
                      }
                    }
                  }
                  if (healedUnified && healedMetrics) {
                    preFinalMetrics = healedMetrics;
                  } else if (healedUnified) {
                    preFinalMetrics = {};
                  }
                } catch {
                  // ShapeFix 失敗時安全回退 rawShape
                } finally {
                  healScope.dispose();
                }
              }

              if (healedUnified && healedUnifiedReport) {
                if (healedUnified !== unified) {
                  scope.track(unified);
                }
                scope.track(rawShape);
                preFinal = healedUnified;
                preFinalReport = healedUnifiedReport;
              } else {
                restoreActiveEvolutionCheckpoint(beforeUnifyCheckpoint);
                scope.track(unified);
                preFinal = rawShape;
                preFinalReport = rawReport;
                preFinalMetrics = {
                  signedVolume: rawSignedVol,
                  centroid: rawMeasured?.centroid,
                  brepValid: rawReport.validation?.brepValid,
                };
              }
            } else {
              scope.track(rawShape);
              preFinal = unified;
              preFinalReport = unifiedReport;
              preFinalMetrics = {
                signedVolume: unifiedSignedVol,
                centroid: unifyMetrics?.centroid,
                brepValid: unifiedReport.validation?.brepValid,
              };
            }
          }
        }
      }
    }

    const finalized = finalizeBooleanResult(
      oc,
      preFinal,
      [safeBase, safeTool],
      scope,
      options?.keepShapes
    );
    if (finalized === preFinal && preFinalReport) {
      if (preFinalMetrics.signedVolume !== undefined && preFinalMetrics.centroid) {
        seedAcceptedBooleanResultMetrics(oc, preFinalReport, {
          shape: preFinal,
          signedVolume: preFinalMetrics.signedVolume,
          centroid: preFinalMetrics.centroid,
        });
      }
      return preFinalReport;
    }

    const finalizedMatchesPreFinal = finalized === preFinal;
    const finalizedReport = classifySingleBooleanOutcome(
      oc,
      'FUSE',
      safeBase,
      safeTool,
      finalized,
      scope,
      {
        ...classifyBaseOpts,
        fuzzyUsed,
        attempts: attemptIndex,
        hadWarnings,
        ...(finalizedMatchesPreFinal && preFinalMetrics.signedVolume !== undefined
          ? { knownCandidateSignedVolume: preFinalMetrics.signedVolume }
          : {}),
        ...(finalizedMatchesPreFinal && preFinalMetrics.brepValid === true
          ? { knownCandidateBrepValid: true }
          : {}),
      },
      pairCache
    );
    if (finalizedMatchesPreFinal && preFinalMetrics.signedVolume !== undefined && preFinalMetrics.centroid) {
      seedAcceptedBooleanResultMetrics(oc, finalizedReport, {
        shape: finalized,
        signedVolume: preFinalMetrics.signedVolume,
        centroid: preFinalMetrics.centroid,
      });
    }
    if (finalized !== preFinal && finalizedReport.status !== 'VALID_CHANGE') {
      const fallbackPreFinalReport =
        preFinalReport ??
        classifySingleBooleanOutcome(
          oc,
          'FUSE',
          safeBase,
          safeTool,
          preFinal,
          scope,
          {
            ...classifyBaseOpts,
            fuzzyUsed,
            attempts: attemptIndex,
            hadWarnings,
            ...(preFinalMetrics.signedVolume !== undefined
              ? { knownCandidateSignedVolume: preFinalMetrics.signedVolume }
              : {}),
            ...(preFinalMetrics.brepValid === true ? { knownCandidateBrepValid: true } : {}),
          },
          pairCache
        );
      const preFinalIsStrictlySafer =
        fallbackPreFinalReport.status === 'VALID_CHANGE' ||
        (Boolean(fallbackPreFinalReport.validation?.brepValid) &&
          !finalizedReport.validation?.brepValid);
      if (preFinalIsStrictlySafer) {
        scope.untrack(preFinal);
        scope.track(finalized);
        if (preFinalMetrics.signedVolume !== undefined && preFinalMetrics.centroid) {
          seedAcceptedBooleanResultMetrics(oc, fallbackPreFinalReport, {
            shape: preFinal,
            signedVolume: preFinalMetrics.signedVolume,
            centroid: preFinalMetrics.centroid,
          });
        }
        return fallbackPreFinalReport;
      }
    }
    return finalizedReport;
  };

  const runFuseWithFuzzyFallback = (): BooleanOutcomeReport => {
    const beforeFuseCheckpoint = captureActiveEvolutionCheckpoint();
    let attempts = 1;
    let primaryReport: BooleanOutcomeReport;
    try {
      primaryReport = runFusePass('OFF', undefined, attempts);
    } catch (err) {
      primaryReport = {
        status: 'INDETERMINATE',
        operation: 'FUSE',
        shape: null,
        validation: null,
        baseVolume: baseVol,
        resultVolume: 0,
        volumeDelta: -baseVol,
        fuzzyUsed: options?.fuzzyValue ?? 0,
        attempts,
        hadWarnings: false,
        reason: err instanceof Error ? err.message : String(err),
      };
    }

    if (primaryReport.status === 'VALID_CHANGE') {
      return primaryReport;
    }

    if (primaryReport.shape) {
      scope.track(primaryReport.shape);
    }

    // 零厚度非流形接觸（外切圓柱、共點/共邊方塊）嚴禁啟用模糊容差重試焊合，立即拒絕並還原歷史
    if (hasZeroThicknessReason(primaryReport.validation)) {
      restoreActiveEvolutionCheckpoint(beforeFuseCheckpoint);
      return { ...primaryReport, shape: null };
    }

    let lastReport: BooleanOutcomeReport = { ...primaryReport, shape: null };
    if (explicitFuzzyGuard.wasClamped && explicitFuzzyGuard.ceiling) {
      lastReport = {
        ...lastReport,
        reason: `${lastReport.reason}; clamped requested fuzzyValue=${options?.fuzzyValue} to ${formatSafeFuzzyCeilingNote(explicitFuzzyGuard.ceiling)}`,
      };
    }

    if (options?.fuzzyValue === undefined && baseVol > 1e-9) {
      const ceiling = computeSafeBooleanFuzzyCeiling(oc, safeBase, safeTool, scope);
      const safeLadder = BOOLEAN_FUZZY_RETRY_LADDER.filter((fv) => fv <= ceiling.maxSafeFuzzyMm);
      for (const fuzzyValue of safeLadder) {
        attempts++;
        restoreActiveEvolutionCheckpoint(beforeFuseCheckpoint);
        try {
          const retryReport = runFusePass('OFF', fuzzyValue, attempts);
          if (retryReport.status === 'VALID_CHANGE') {
            return retryReport;
          }
          if (retryReport.shape) {
            scope.track(retryReport.shape);
          }
          lastReport = { ...retryReport, shape: null };
          if (hasZeroThicknessReason(retryReport.validation)) {
            restoreActiveEvolutionCheckpoint(beforeFuseCheckpoint);
            return lastReport;
          }
        } catch (err) {
          lastReport = {
            ...lastReport,
            fuzzyUsed: fuzzyValue,
            attempts,
            reason: err instanceof Error ? err.message : String(err),
          };
        }
      }
      if (safeLadder.length < BOOLEAN_FUZZY_RETRY_LADDER.length) {
        lastReport = {
          ...lastReport,
          reason: `${lastReport.reason}; stopped at ${formatSafeFuzzyCeilingNote(ceiling)}`,
        };
      }
    }

    restoreActiveEvolutionCheckpoint(beforeFuseCheckpoint);
    return { ...lastReport, shape: null, attempts };
  };

  // 條件式 SetGlue：僅在純平面實體且顯式請求 glueMode 時試用，並以 <= 0.01% 體積誤差＋完整分類守衛
  const requestedGlue = options?.glueMode;
  if (
    isGlueEnabled(requestedGlue) &&
    isPlanarOnlyShape(oc, safeBase, scope) &&
    isPlanarOnlyShape(oc, safeTool, scope)
  ) {
    const stdReport = runFuseWithFuzzyFallback();
    if (hasZeroThicknessReason(stdReport.validation)) {
      return stdReport;
    }
    try {
      const gluedReport = runFusePass(requestedGlue, undefined, stdReport.attempts + 1);
      if (gluedReport.status === 'VALID_CHANGE' && gluedReport.shape && !gluedReport.shape.IsNull()) {
        if (stdReport.status !== 'VALID_CHANGE' || !stdReport.shape || stdReport.shape.IsNull()) {
          return gluedReport;
        }
        const stdVol = stdReport.resultVolume;
        const gluedVol = gluedReport.resultVolume;
        const relDiff =
          stdVol > 1e-6 ? Math.abs(gluedVol - stdVol) / stdVol : Math.abs(gluedVol - stdVol);
        if (relDiff <= 1e-4) {
          scope.track(stdReport.shape);
          return gluedReport;
        }
      }
      if (gluedReport.shape) {
        scope.track(gluedReport.shape);
      }
    } catch {
      // 條件式 SetGlue 失敗時安全回退標準非 Glue 路徑
    }
    return stdReport;
  }

  return runFuseWithFuzzyFallback();
}

/**
 * 執行單次 CUT 並回傳結構化分類報告：
 * - 即使 `HasWarnings() === false`，仍一律執行 `classifySingleBooleanOutcome`；
 * - 命中 `VALID_CHANGE` / `PROVEN_NO_INTERSECTION` / `LEGAL_FULL_CUT` 立即止步（`LEGAL_FULL_CUT` 不浪費模糊重試）；
 * - 命中 `EXPECTED_CUT_NO_VOLUME_LOSS` / `INVALID` / `INDETERMINATE` 時啟動 `BOOLEAN_FUZZY_RETRY_LADDER`；
 * - 若所有嘗試仍無法復原，釋放候選形體並回傳 `shape: null` 附完整診斷證據，絕不靜默回傳未切除原形。
 */
function executeClassifiedCutOp(
  oc: OpenCascadeInstance,
  safeBase: TopoDS_Shape,
  safeTool: TopoDS_Shape,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions & BooleanClassifyOptions,
  canSeedBase = false
): BooleanOutcomeReport {
  const baseVol = resolveInputVolumeWithCache(oc, safeBase, scope, options?.knownBaseVolume, canSeedBase);
  const pairCache: FusePairCheckCache = { baseVolume: baseVol };
  const useCutGlue =
    isGlueEnabled(options?.glueMode) &&
    isPlanarOnlyShape(oc, safeBase, scope) &&
    isPlanarOnlyShape(oc, safeTool, scope);
  const primaryGlue: BooleanGlueMode = useCutGlue && options?.glueMode ? options.glueMode : 'OFF';
  const classifyBaseOpts: BooleanClassifyOptions = {
    allowFullCut: options?.allowFullCut,
    forbidCrossSolidContact: options?.forbidCrossSolidContact,
    expectedVolumeReduction: options?.expectedVolumeReduction,
  };

  const explicitFuzzyGuard = resolveClampedExplicitFuzzy(
    oc,
    safeBase,
    safeTool,
    options?.fuzzyValue,
    scope
  );
  const clampedPrimaryOptions: BooleanOpOptions | undefined = explicitFuzzyGuard.wasClamped
    ? { ...options, fuzzyValue: explicitFuzzyGuard.effectiveFuzzy }
    : options;

  const beforeBestCheckpoint = captureActiveEvolutionCheckpoint();
  let attempts = 1;
  const primaryFuzzy = clampedPrimaryOptions?.fuzzyValue ?? 0;

  const attempt1 = runSingleCutAttempt(
    oc,
    safeBase,
    safeTool,
    baseVol,
    primaryGlue,
    simplify,
    clampedPrimaryOptions
  );

  let bestShape: TopoDS_Shape | null = null;
  let bestReport: BooleanOutcomeReport;

  if (!attempt1.isDone) {
    if (attempt1.shape) scope.track(attempt1.shape);
    bestReport = {
      status: 'INDETERMINATE',
      operation: 'CUT',
      shape: null,
      validation: null,
      baseVolume: baseVol,
      resultVolume: 0,
      volumeDelta: -baseVol,
      fuzzyUsed: primaryFuzzy,
      attempts,
      hadWarnings: attempt1.hasWarnings,
      reason: 'BRepAlgoAPI_Cut_3 failed to compute solid subtraction (IsDone() === false)',
    };
  } else {
    bestShape = finalizeCandidateIfNonEmpty(
      oc,
      attempt1.shape,
      [safeBase, safeTool],
      scope,
      options?.keepShapes
    );
    const attempt1Unchanged = bestShape !== null && bestShape === attempt1.shape;
    bestReport = classifySingleBooleanOutcome(
      oc,
      'CUT',
      safeBase,
      safeTool,
      bestShape,
      scope,
      {
        ...classifyBaseOpts,
        fuzzyUsed: primaryFuzzy,
        attempts,
        hadWarnings: attempt1.hasWarnings,
        ...(attempt1Unchanged && attempt1.hasKnownSignedVol
          ? { knownCandidateSignedVolume: attempt1.signedVol }
          : {}),
        ...(attempt1Unchanged && attempt1.brepValid ? { knownCandidateBrepValid: true } : {}),
      },
      pairCache
    );
  }

function hasCoplanarMicroStep(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  void scope;
  const planeTok = getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
  const ocAny = oc as unknown as {
    TopTools_IndexedMapOfShape_1?: new () => {
      Extent: () => number;
      FindKey: (idx: number) => TopoDS_Shape;
      delete: () => void;
    };
    TopExp?: {
      MapShapes_1?: (s: TopoDS_Shape, t: unknown, m: unknown) => void;
    };
  };
  if (
    planeTok === undefined ||
    typeof ocAny.TopTools_IndexedMapOfShape_1 !== 'function' ||
    typeof ocAny.TopExp?.MapShapes_1 !== 'function' ||
    typeof oc.BRepAdaptor_Surface_2 !== 'function'
  ) {
    return false;
  }
  const localScope = new OCCTScope();
  try {
    const faceMap = localScope.track(new ocAny.TopTools_IndexedMapOfShape_1());
    ocAny.TopExp.MapShapes_1(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, faceMap);
    const faceCount = faceMap.Extent();
    if (faceCount <= 1 || faceCount > 120) return false;
    const planes: Array<{ nx: number; ny: number; nz: number; d: number }> = [];
    for (let i = 1; i <= faceCount; i++) {
      const f = localScope.track(oc.TopoDS.Face_1(faceMap.FindKey(i)));
      const ad = localScope.track(new oc.BRepAdaptor_Surface_2(f, true));
      if (getOcctEnumToken(ad.GetType()) !== planeTok) continue;
      const pln = localScope.track(ad.Plane());
      const axis = localScope.track(pln.Axis());
      const dir = localScope.track(axis.Direction());
      const loc = localScope.track(pln.Location());
      let nx = dir.X();
      let ny = dir.Y();
      let nz = dir.Z();
      if (
        nx < -1e-6 ||
        (Math.abs(nx) <= 1e-6 && ny < -1e-6) ||
        (Math.abs(nx) <= 1e-6 && Math.abs(ny) <= 1e-6 && nz < 0)
      ) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const d = nx * loc.X() + ny * loc.Y() + nz * loc.Z();
      planes.push({ nx, ny, nz, d });
    }
    for (let a = 0; a < planes.length; a++) {
      const pa = planes[a];
      for (let b = a + 1; b < planes.length; b++) {
        const pb = planes[b];
        const dot = pa.nx * pb.nx + pa.ny * pb.ny + pa.nz * pb.nz;
        const dd = Math.abs(pa.d - pb.d);
        if (dot > 0.99999 && dd > 1e-9 && dd < 2e-5) {
          return true;
        }
      }
    }
    return false;
  } catch {
    return false;
  } finally {
    localScope.dispose();
  }
}

  if (isAcceptedOutcomeStatus(bestReport.status)) {
    // 偵測 planegcs 1e-6 等級殘差造成的共面微階差（如 5.37e-7 mm 產生多餘平面）：
    // 若存在且安全上限允許，以 fuzzy=1e-5 重試一次，僅在面數確實減少且體積守恆時採用。
    if (
      simplify &&
      options?.fuzzyValue === undefined &&
      bestShape &&
      baseVol > 1e-9 &&
      hasCoplanarMicroStep(oc, bestShape, scope)
    ) {
      const ceiling = computeSafeBooleanFuzzyCeiling(oc, safeBase, safeTool, scope);
      const retryFuzzy = Math.min(1e-5, ceiling.maxSafeFuzzyMm);
      if (retryFuzzy >= 5e-6) {
        const afterAttempt1Checkpoint = captureActiveEvolutionCheckpoint();
        const attempt1Faces = countFaces(oc, bestShape, scope);
        const attempt1SignedVol =
          bestShape === attempt1.shape && attempt1.hasKnownSignedVol
            ? attempt1.signedVol
            : measureSignedVolume(oc, bestShape, scope);
        restoreActiveEvolutionCheckpoint(beforeBestCheckpoint);
        const microRetry = runSingleCutAttempt(
          oc,
          safeBase,
          safeTool,
          baseVol,
          'OFF',
          simplify,
          { ...options, fuzzyValue: retryFuzzy }
        );
        if (microRetry.isDone && microRetry.shape) {
          const retryShape = finalizeCandidateIfNonEmpty(
            oc,
            microRetry.shape,
            [safeBase, safeTool],
            scope,
            options?.keepShapes
          );
          if (retryShape) {
            const retryUnchanged = retryShape === microRetry.shape;
            const retryFaces = countFaces(oc, retryShape, scope);
            const retrySignedVol =
              retryUnchanged && microRetry.hasKnownSignedVol
                ? microRetry.signedVol
                : measureSignedVolume(oc, retryShape, scope);
            const volTol = Math.max(1e-3, Math.abs(attempt1SignedVol) * 1e-4);
            if (
              retryFaces < attempt1Faces &&
              Math.abs(retrySignedVol - attempt1SignedVol) <= volTol
            ) {
              const retryReport = classifySingleBooleanOutcome(
                oc,
                'CUT',
                safeBase,
                safeTool,
                retryShape,
                scope,
                {
                  ...classifyBaseOpts,
                  fuzzyUsed: retryFuzzy,
                  attempts: attempts + 1,
                  hadWarnings: microRetry.hasWarnings,
                  ...(retryUnchanged && microRetry.hasKnownSignedVol
                    ? { knownCandidateSignedVolume: microRetry.signedVol }
                    : {}),
                  ...(retryUnchanged && microRetry.brepValid
                    ? { knownCandidateBrepValid: true }
                    : {}),
                },
                pairCache
              );
              if (isAcceptedOutcomeStatus(retryReport.status)) {
                if (
                  retryUnchanged &&
                  microRetry.hasKnownSignedVol &&
                  microRetry.centroid
                ) {
                  seedAcceptedBooleanResultMetrics(oc, retryReport, {
                    shape: retryShape,
                    signedVolume: microRetry.signedVol,
                    centroid: microRetry.centroid,
                  });
                }
                return retryReport;
              }
            }
          }
        }
        restoreActiveEvolutionCheckpoint(afterAttempt1Checkpoint);
      }
    }
    if (bestShape && bestShape === attempt1.shape && attempt1.hasKnownSignedVol && attempt1.centroid) {
      seedAcceptedBooleanResultMetrics(oc, bestReport, {
        shape: bestShape,
        signedVolume: attempt1.signedVol,
        centroid: attempt1.centroid,
      });
    }
    return bestReport;
  }

  // 若為明確禁止完全切空 (`allowFullCut === false`) 所拒絕，重試模糊容差無意義，直接回傳拒絕報告
  const disallowedFullCut =
    bestReport.status === 'INVALID' &&
    Boolean(bestReport.validation?.isEmpty) &&
    options?.allowFullCut === false;

  if (explicitFuzzyGuard.wasClamped && explicitFuzzyGuard.ceiling) {
    bestReport = {
      ...bestReport,
      reason: `${bestReport.reason}; clamped requested fuzzyValue=${options?.fuzzyValue} to ${formatSafeFuzzyCeilingNote(explicitFuzzyGuard.ceiling)}`,
    };
  }

  if (!disallowedFullCut && baseVol > 1e-9 && options?.fuzzyValue === undefined) {
    const ceiling = computeSafeBooleanFuzzyCeiling(oc, safeBase, safeTool, scope);
    const safeLadder = BOOLEAN_FUZZY_RETRY_LADDER.filter((fv) => fv <= ceiling.maxSafeFuzzyMm);
    for (const fuzzyValue of safeLadder) {
      attempts++;
      restoreActiveEvolutionCheckpoint(beforeBestCheckpoint);
      const retry = runSingleCutAttempt(oc, safeBase, safeTool, baseVol, 'OFF', simplify, {
        ...options,
        fuzzyValue,
      });
      if (!retry.isDone) {
        if (retry.shape) scope.track(retry.shape);
        continue;
      }
      const retryCandidate = finalizeCandidateIfNonEmpty(
        oc,
        retry.shape,
        [safeBase, safeTool],
        scope,
        options?.keepShapes
      );
      const retryUnchanged = retryCandidate !== null && retryCandidate === retry.shape;
      const retryReport = classifySingleBooleanOutcome(
        oc,
        'CUT',
        safeBase,
        safeTool,
        retryCandidate,
        scope,
        {
          ...classifyBaseOpts,
          fuzzyUsed: fuzzyValue,
          attempts,
          hadWarnings: retry.hasWarnings,
          ...(retryUnchanged && retry.hasKnownSignedVol
            ? { knownCandidateSignedVolume: retry.signedVol }
            : {}),
          ...(retryUnchanged && retry.brepValid ? { knownCandidateBrepValid: true } : {}),
        },
        pairCache
      );
      if (isAcceptedOutcomeStatus(retryReport.status)) {
        if (bestShape) {
          scope.track(bestShape);
        }
        if (retryCandidate && retryUnchanged && retry.hasKnownSignedVol && retry.centroid) {
          seedAcceptedBooleanResultMetrics(oc, retryReport, {
            shape: retryCandidate,
            signedVolume: retry.signedVol,
            centroid: retry.centroid,
          });
        }
        return retryReport;
      }
      if (retryCandidate) {
        scope.track(retryCandidate);
      }
      bestReport = { ...retryReport, shape: null, attempts };
    }
    if (safeLadder.length < BOOLEAN_FUZZY_RETRY_LADDER.length) {
      bestReport = {
        ...bestReport,
        reason: `${bestReport.reason}; stopped at ${formatSafeFuzzyCeilingNote(ceiling)}`,
      };
    }
  }

  restoreActiveEvolutionCheckpoint(beforeBestCheckpoint);
  if (bestShape) {
    scope.track(bestShape);
  }
  return { ...bestReport, shape: null, attempts };
}

/**
 * 執行單次 COMMON 並回傳結構化分類報告
 */
function executeClassifiedCommonOp(
  oc: OpenCascadeInstance,
  safeBase: TopoDS_Shape,
  safeTool: TopoDS_Shape,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions & BooleanClassifyOptions,
  canSeedBase = false
): BooleanOutcomeReport {
  const baseVol = resolveInputVolumeWithCache(oc, safeBase, scope, options?.knownBaseVolume, canSeedBase);
  const pairCache: FusePairCheckCache = { baseVolume: baseVol };
  const explicitFuzzyGuard = resolveClampedExplicitFuzzy(
    oc,
    safeBase,
    safeTool,
    options?.fuzzyValue,
    scope
  );
  const clampedOptions: BooleanOpOptions | undefined = explicitFuzzyGuard.wasClamped
    ? { ...options, fuzzyValue: explicitFuzzyGuard.effectiveFuzzy }
    : options;
  const fuzzyUsed = clampedOptions?.fuzzyValue ?? 0;
  const classifyBaseOpts: BooleanClassifyOptions = {
    allowFullCut: options?.allowFullCut,
    forbidCrossSolidContact: options?.forbidCrossSolidContact,
    expectedVolumeReduction: options?.expectedVolumeReduction,
  };
  const beforeCheckpoint = captureActiveEvolutionCheckpoint();

  const mkCommon = createConfiguredBooleanOp(
    oc,
    'COMMON',
    safeBase,
    safeTool,
    'OFF',
    scope,
    clampedOptions
  );
  if (!mkCommon.IsDone()) {
    return {
      status: 'INDETERMINATE',
      operation: 'COMMON',
      shape: null,
      validation: null,
      baseVolume: baseVol,
      resultVolume: 0,
      volumeDelta: -baseVol,
      fuzzyUsed,
      attempts: 1,
      hadWarnings: false,
      reason: 'BRepAlgoAPI_Common_3 failed to compute solid intersection (IsDone() === false)',
    };
  }

  const hadWarnings = Boolean(
    (mkCommon as unknown as { HasWarnings?: () => boolean }).HasWarnings?.()
  );
  if (simplify) {
    trySimplifyBooleanOp(mkCommon);
  }
  const rawShape = mkCommon.Shape();
  if (!rawShape || rawShape.IsNull()) {
    return classifySingleBooleanOutcome(
      oc,
      'COMMON',
      safeBase,
      safeTool,
      rawShape ?? null,
      scope,
      {
        ...classifyBaseOpts,
        fuzzyUsed,
        attempts: 1,
        hadWarnings,
      },
      pairCache
    );
  }

  const rawFaceCount = countFaces(oc, rawShape, scope);
  if (rawFaceCount === 0) {
    return classifySingleBooleanOutcome(
      oc,
      'COMMON',
      safeBase,
      safeTool,
      rawShape,
      scope,
      {
        ...classifyBaseOpts,
        fuzzyUsed,
        attempts: 1,
        hadWarnings,
      },
      pairCache
    );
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

  let preFinal: TopoDS_Shape = rawShape;
  let unifiedSignedVol: number | undefined;
  let unifiedCentroid: Vector3D | undefined;
  if (simplify && rawFaceCount <= 120) {
    const unified = unifySameDomain(oc, rawShape, scope, {
      unifyEdges: true,
      unifyFaces: true,
      concatBSplines: false,
      safeInputMode: true,
      keepShapes: options?.keepShapes,
      onResultSignedVolume: (sv, c) => {
        unifiedSignedVol = sv;
        unifiedCentroid = c;
      },
    });
    if (unified !== rawShape) {
      scope.track(rawShape);
      preFinal = unified;
    } else {
      unifiedSignedVol = undefined;
      unifiedCentroid = undefined;
    }
  }

  const finalized = finalizeBooleanResult(
    oc,
    preFinal,
    [safeBase, safeTool],
    scope,
    options?.keepShapes
  );
  const finalizedHasKnownUnifiedMetrics =
    finalized === preFinal && preFinal !== rawShape && unifiedSignedVol !== undefined;
  const report = classifySingleBooleanOutcome(
    oc,
    'COMMON',
    safeBase,
    safeTool,
    finalized,
    scope,
    {
      ...classifyBaseOpts,
      fuzzyUsed,
      attempts: 1,
      hadWarnings,
      ...(finalizedHasKnownUnifiedMetrics
        ? { knownCandidateSignedVolume: unifiedSignedVol }
        : {}),
    },
    pairCache
  );
  if (!isAcceptedOutcomeStatus(report.status)) {
    scope.track(finalized);
    restoreActiveEvolutionCheckpoint(beforeCheckpoint);
    return { ...report, shape: null };
  }
  if (finalizedHasKnownUnifiedMetrics && unifiedSignedVol !== undefined && unifiedCentroid) {
    seedAcceptedBooleanResultMetrics(oc, report, {
      shape: finalized,
      signedVolume: unifiedSignedVol,
      centroid: unifiedCentroid,
    });
  }
  return report;
}

/**
 * 單次布林分類執行入口 (Sprint 1 — S1-2)：
 * 統一整合輸入正規化、BOP 執行、後置防禦管線、模糊容差重試（不焊合零厚度接觸）與結構化結果分類。
 *
 * 記憶體所有權契約：
 * - 當 `report.status` 為 `VALID_CHANGE`、`PROVEN_NO_INTERSECTION` 或 `LEGAL_FULL_CUT` 時，
 *   非空之 `report.shape` 未受內部 scope 追蹤，由呼叫端接管釋放責任；
 * - 當 `report.status` 為 `INVALID`、`EXPECTED_CUT_NO_VOLUME_LOSS` 或 `INDETERMINATE` 時，
 *   所有候選形體均已於內部交由 `scope` 釋放，且 `report.shape === null`。
 */
export function executeClassifiedBooleanOp(
  oc: OpenCascadeInstance,
  operation: BooleanOperationType,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope,
  options?: BooleanOpOptions & BooleanClassifyOptions & { simplify?: boolean }
): BooleanOutcomeReport {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'executeClassifiedBooleanOp',
      'BOOLEAN_PIPELINE',
      'booleanCoreExecutor',
      () => executeClassifiedBooleanOpImpl(oc, operation, baseShape, toolShape, scope, options),
      {
        inputShapes: [baseShape, toolShape],
        params: {
          operation,
          simplify: options?.simplify ?? true,
          glueMode: options?.glueMode ?? 'OFF',
        },
        tolerance: options?.fuzzyValue ?? null,
      }
    );
  }
  return executeClassifiedBooleanOpImpl(oc, operation, baseShape, toolShape, scope, options);
}

function executeClassifiedBooleanOpImpl(
  oc: OpenCascadeInstance,
  operation: BooleanOperationType,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope,
  options?: BooleanOpOptions & BooleanClassifyOptions & { simplify?: boolean }
): BooleanOutcomeReport {
  if (!baseShape || baseShape.IsNull()) {
    return {
      status: 'INVALID',
      operation,
      shape: null,
      validation: null,
      baseVolume: 0,
      resultVolume: 0,
      volumeDelta: 0,
      fuzzyUsed: options?.fuzzyValue ?? 0,
      attempts: 0,
      hadWarnings: false,
      reason: `executeClassifiedBooleanOp(${operation}): baseShape is null or empty`,
    };
  }
  if (!toolShape || toolShape.IsNull()) {
    const baseVolume = measureSolidVolume(oc, baseShape, scope);
    return {
      status: 'INVALID',
      operation,
      shape: null,
      validation: null,
      baseVolume,
      resultVolume: 0,
      volumeDelta: -baseVolume,
      fuzzyUsed: options?.fuzzyValue ?? 0,
      attempts: 0,
      hadWarnings: false,
      reason: `executeClassifiedBooleanOp(${operation}): toolShape is null or empty`,
    };
  }

  const safeBase = normalizeInputIfBloated(oc, baseShape, scope);
  const safeTool = normalizeInputIfBloated(oc, toolShape, scope);
  const simplify = options?.simplify ?? true;
  const canSeedBase = safeBase === baseShape;
  const canSeedTool = safeTool === toolShape;
  const effectiveOptions =
    !canSeedBase || !canSeedTool
      ? {
          ...options,
          ...(canSeedBase ? {} : { knownBaseVolume: undefined }),
          ...(canSeedTool ? {} : { knownToolVolume: undefined }),
        }
      : options;

  if (operation === 'FUSE') {
    return executeClassifiedFuseOp(
      oc,
      safeBase,
      safeTool,
      simplify,
      scope,
      effectiveOptions,
      canSeedBase,
      canSeedTool
    );
  }
  if (operation === 'CUT') {
    return executeClassifiedCutOp(
      oc,
      safeBase,
      safeTool,
      simplify,
      scope,
      effectiveOptions,
      canSeedBase
    );
  }
  return executeClassifiedCommonOp(
    oc,
    safeBase,
    safeTool,
    simplify,
    scope,
    effectiveOptions,
    canSeedBase
  );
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

  const report = executeClassifiedBooleanOp(oc, 'FUSE', baseShape, toolShape, scope, {
    ...options,
    simplify: true,
  });
  if (report.status !== 'VALID_CHANGE' || !report.shape || report.shape.IsNull()) {
    throw new Error(`fuseShapes rejected [${report.status}]: ${report.reason}`);
  }
  return report.shape;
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

  const report = executeClassifiedBooleanOp(oc, 'CUT', baseShape, toolShape, scope, {
    ...options,
    simplify: true,
  });
  if (!isAcceptedOutcomeStatus(report.status) || !report.shape) {
    throw new Error(`cutShapes rejected [${report.status}]: ${report.reason}`);
  }
  return report.shape;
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

  const report = executeClassifiedBooleanOp(oc, 'COMMON', baseShape, toolShape, scope, {
    ...options,
    simplify: true,
  });
  if (!isAcceptedOutcomeStatus(report.status) || !report.shape) {
    throw new Error(`commonShapes rejected [${report.status}]: ${report.reason}`);
  }
  return report.shape;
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
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'runSingleBooleanOp',
      'BOOLEAN_PIPELINE',
      'booleanCoreExecutor',
      () => runSingleBooleanOpImpl(oc, left, right, operation, simplify, scope, options),
      {
        inputShapes: [left, right],
        params: { operation, simplify, glueMode: options?.glueMode ?? 'OFF' },
        tolerance: options?.fuzzyValue ?? null,
      }
    );
  }
  return runSingleBooleanOpImpl(oc, left, right, operation, simplify, scope, options);
}

function runSingleBooleanOpImpl(
  oc: OpenCascadeInstance,
  left: TopoDS_Shape,
  right: TopoDS_Shape,
  operation: BooleanOperationType,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions
): TopoDS_Shape {
  if (!left || left.IsNull()) {
    throw new Error(`布林運算 (${operation}) 失敗：基底形體為空`);
  }
  if (!right || right.IsNull()) {
    throw new Error(`布林運算 (${operation}) 失敗：工具形體為空`);
  }

  const report = executeClassifiedBooleanOp(oc, operation, left, right, scope, {
    ...options,
    simplify,
  });
  if (!isAcceptedOutcomeStatus(report.status) || !report.shape || report.shape.IsNull()) {
    throw new Error(`布林運算 (${operation}) 拒絕 [${report.status}]：${report.reason}`);
  }
  return report.shape;
}

export { batchBooleanShapes, multiBooleanShapes } from './booleanBatchExecutor';