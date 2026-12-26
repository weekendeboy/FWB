/**
 * File: FreeWebCad/src/workers/cad/executors/sweepLoftExecutor.ts
 */

import { Vector3D } from '../../../types/math';
import {
  SweepFeature,
  SurfaceSweepFeature,
  SweepOrientationMode,
  SweepTransitionMode,
  SurfaceSweepScalingMode,
  LoftFeature,
} from '../../../types/features';
import {
  DAGRepairedFeatureUpdate,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
  FeatureCheckStatus,
  FeatureValidationDiagnostic,
} from '../../../types/worker-rpc';
import {
  makeSweep,
  makeSweepToolShape,
  type MakeSweepCurvatureOptions,
} from '../operations/makeSweep';
import {
  makeLoft,
  makeLoftToolShape,
  resolveLoftSpineAxis,
  cutLoftWithCoplanarFallback,
} from '../operations/makeLoft';
import {
  cloneShape,
} from '../operations/makeTransform';
import {
  registerStandaloneSolids,
  syncRegistryFromCompoundFallback,
} from '../solidScopeEngine';
import { FeatureExecutionContext, FeatureExecutionResult } from './executorTypes';
import { applyScopedSolidBoolean } from './scopedBooleanExecutor';
import {
  buildAdvancedLoftToolShape,
  hasAdvancedLoftParameters,
  validateLoftParameterCompleteness,
  wrapLoftErrorWithDiagnostic,
} from './advancedLoftBoundaryAdapter';
import {
  type SweepGeometryValidationReport,
  SweepGeometryValidationError,
  validateSweepGeometry,
} from '../operations/sweepGeometryValidation';
import { SweepCurvatureSafetyError } from '../operations/surfaceSweep/sweepFrameAndGuideMath';

const VALID_SWEEP_TRANSITION_MODES = new Set<SweepTransitionMode>([
  'TRANSFORMED',
  'RIGHT_CORNER',
  'ROUND_CORNER',
]);

const VALID_SWEEP_ORIENTATION_MODES = new Set<SweepOrientationMode>([
  'STANDARD',
  'FRENET',
  'FIXED',
  'BINORMAL',
  'AUXILIARY_SPINE',
]);

const VALID_SURFACE_SWEEP_SCALING_MODES = new Set<SurfaceSweepScalingMode>([
  'NONE',
  'LINEAR_UNIFORM',
  'QUADRATIC_UNIFORM',
  'GUIDE_UNIFORM',
  'DUAL_GUIDE_ANISOTROPIC',
]);

export const PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE = '預覽已略過全域自交檢查';

export class SweepDiagnosticError extends Error {
  public readonly diagnostic: FeatureValidationDiagnostic;
  public readonly checkStatus: FeatureCheckStatus;
  public readonly report?: SweepGeometryValidationReport;

  constructor(
    message: string,
    diagnostic: FeatureValidationDiagnostic,
    report?: SweepGeometryValidationReport
  ) {
    super(message);
    this.name = 'SweepDiagnosticError';
    this.diagnostic = diagnostic;
    this.checkStatus = diagnostic.checkStatus;
    this.report = report;
  }
}

export function buildSweepCurvatureOptions(mode: 'PREVIEW' | 'COMMIT'): MakeSweepCurvatureOptions {
  if (mode === 'PREVIEW') {
    return {
      enableCurvatureCheck: true,
      previewMode: true,
      enableSelfIntersectionCheck: false,
      enableSingleFaceFoldCheck: false,
    };
  }
  return {
    enableCurvatureCheck: true,
    previewMode: false,
    enableSelfIntersectionCheck: true,
    enableSingleFaceFoldCheck: true,
  };
}

export function validateSweepFeatureParameters(
  sw: SweepFeature,
  mode: 'PREVIEW' | 'COMMIT'
): void {
  if (!sw.profileSketchId || sw.profileSketchId.trim().length === 0) {
    const msg = `SWEEP ${sw.id}: 缺少掃掠截面草圖 (profileSketchId)。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'MISSING_PROFILE',
      reason: msg,
    });
  }

  const hasPath =
    Boolean(sw.pathSketchId && sw.pathSketchId.trim().length > 0) ||
    Boolean(sw.pathEdgeRefs && sw.pathEdgeRefs.length > 0) ||
    Boolean(sw.pathHelixId && sw.pathHelixId.trim().length > 0) ||
    Boolean(sw.pathSpiralId && sw.pathSpiralId.trim().length > 0) ||
    Boolean(sw.pathCurveFeatureId && sw.pathCurveFeatureId.trim().length > 0);
  if (!hasPath) {
    const msg = `SWEEP ${sw.id}: 缺少掃掠路徑（pathSketchId / pathEdgeRefs / pathHelixId / pathSpiralId / pathCurveFeatureId）。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'MISSING_PATH',
      reason: msg,
    });
  }

  if (sw.transitionMode !== undefined && !VALID_SWEEP_TRANSITION_MODES.has(sw.transitionMode)) {
    const msg = `SWEEP ${sw.id}: 不支援的尖角轉角處理模式 (${String(sw.transitionMode)})。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_TRANSITION_MODE',
      reason: msg,
    });
  }

  if (
    sw.orientationMode !== undefined &&
    !VALID_SWEEP_ORIENTATION_MODES.has(sw.orientationMode)
  ) {
    const msg = `SWEEP ${sw.id}: 不支援的掃掠姿態模式 (${String(sw.orientationMode)})。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_ORIENTATION_MODE',
      reason: msg,
    });
  }

  if (sw.orientationMode === 'BINORMAL' && sw.binormalVector !== undefined) {
    const bv = sw.binormalVector;
    if (
      !Number.isFinite(bv.x) ||
      !Number.isFinite(bv.y) ||
      !Number.isFinite(bv.z) ||
      Math.hypot(bv.x, bv.y, bv.z) <= 1e-6
    ) {
      const msg = `SWEEP ${sw.id}: BINORMAL 模式之副法線向量不可為零向量或非有限值。`;
      throw new SweepDiagnosticError(msg, {
        featureId: sw.id,
        featureType: 'SWEEP',
        mode,
        checkStatus: 'FAILED',
        failureType: 'INVALID_BINORMAL_VECTOR',
        reason: msg,
      });
    }
  }
}

export function validateSurfaceSweepFeatureParameters(
  sw: SurfaceSweepFeature,
  mode: 'PREVIEW' | 'COMMIT'
): void {
  const hasProfile =
    Boolean(sw.profiles && sw.profiles.length > 0) ||
    Boolean(sw.profileSketchId && sw.profileSketchId.trim().length > 0) ||
    Boolean(sw.profileEdgeRefs && sw.profileEdgeRefs.length > 0);
  if (!hasProfile) {
    const msg = `SURFACE_SWEEP ${sw.id}: 至少需指定一個掃出輪廓截面。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SURFACE_SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'MISSING_PROFILE',
      reason: msg,
    });
  }

  const hasPath =
    Boolean(sw.pathCurveFeatureId && sw.pathCurveFeatureId.trim().length > 0) ||
    Boolean(sw.pathHelixId && sw.pathHelixId.trim().length > 0) ||
    Boolean(sw.pathEdgeRefs && sw.pathEdgeRefs.length > 0) ||
    Boolean(sw.pathSketchId && sw.pathSketchId.trim().length > 0);
  if (!hasPath) {
    const msg = `SURFACE_SWEEP ${sw.id}: 必須指定掃出脊線路徑。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SURFACE_SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'MISSING_PATH',
      reason: msg,
    });
  }

  if (sw.twistAngleDeg !== undefined && !Number.isFinite(sw.twistAngleDeg)) {
    const msg = `SURFACE_SWEEP ${sw.id}: 扭轉角 (twistAngleDeg=${String(sw.twistAngleDeg)}) 必須為有限數值。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SURFACE_SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_TWIST_ANGLE',
      reason: msg,
    });
  }

  const scalingMode: SurfaceSweepScalingMode = sw.scalingMode ?? 'NONE';
  if (!VALID_SURFACE_SWEEP_SCALING_MODES.has(scalingMode)) {
    const msg = `SURFACE_SWEEP ${sw.id}: 不支援的縮放法則 (${String(scalingMode)})。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SURFACE_SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_SCALING_MODE',
      reason: msg,
    });
  }

  const guideRefs = sw.guideCurveRefs ?? [];
  for (let gIdx = 0; gIdx < guideRefs.length; gIdx++) {
    const g = guideRefs[gIdx];
    const valid =
      g.refType === 'CURVE_FEATURE'
        ? Boolean(g.curveFeatureId && g.curveFeatureId.trim().length > 0)
        : g.refType === 'EDGE_CHAIN'
          ? Boolean(g.edgeRefs && g.edgeRefs.length > 0)
          : Boolean(g.sketchId && g.sketchId.trim().length > 0);
    if (!valid) {
      const msg = `SURFACE_SWEEP ${sw.id}: 導引線 #${gIdx} 參照不完整，禁止靜默丟棄導引線。`;
      throw new SweepDiagnosticError(msg, {
        featureId: sw.id,
        featureType: 'SURFACE_SWEEP',
        mode,
        checkStatus: 'FAILED',
        failureType: 'INVALID_GUIDE_CURVE_REF',
        guideIndex: gIdx,
        reason: msg,
      });
    }
  }

  if (scalingMode === 'LINEAR_UNIFORM' || scalingMode === 'QUADRATIC_UNIFORM') {
    if (
      sw.endScaleFactor === undefined ||
      !Number.isFinite(sw.endScaleFactor) ||
      sw.endScaleFactor <= 0.01
    ) {
      const msg = `SURFACE_SWEEP ${sw.id}: 縮放法則 ${scalingMode} 需要有效的終端縮放倍率 (endScaleFactor=${String(sw.endScaleFactor)}，必須 > 0.01)。`;
      throw new SweepDiagnosticError(msg, {
        featureId: sw.id,
        featureType: 'SURFACE_SWEEP',
        mode,
        checkStatus: 'FAILED',
        failureType: 'INVALID_SCALING_FACTOR',
        reason: msg,
      });
    }
  } else if (scalingMode === 'GUIDE_UNIFORM' && guideRefs.length < 1) {
    const msg = `SURFACE_SWEEP ${sw.id}: 縮放法則 GUIDE_UNIFORM 至少需要 1 條導引線（目前 ${guideRefs.length} 條）。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SURFACE_SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INSUFFICIENT_GUIDE_CURVES',
      reason: msg,
    });
  } else if (scalingMode === 'DUAL_GUIDE_ANISOTROPIC' && guideRefs.length < 2) {
    const msg = `SURFACE_SWEEP ${sw.id}: 縮放法則 DUAL_GUIDE_ANISOTROPIC 至少需要 2 條導引線（目前 ${guideRefs.length} 條）。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SURFACE_SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INSUFFICIENT_GUIDE_CURVES',
      reason: msg,
    });
  }

  if (sw.transitionMode !== undefined && !VALID_SWEEP_TRANSITION_MODES.has(sw.transitionMode)) {
    const msg = `SURFACE_SWEEP ${sw.id}: 不支援的尖角轉角處理模式 (${String(sw.transitionMode)})。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SURFACE_SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_TRANSITION_MODE',
      reason: msg,
    });
  }

  if (
    sw.cornerFilletRadius !== undefined &&
    (!Number.isFinite(sw.cornerFilletRadius) || sw.cornerFilletRadius <= 0)
  ) {
    const msg = `SURFACE_SWEEP ${sw.id}: 尖角圓角半徑 (cornerFilletRadius=${String(sw.cornerFilletRadius)}) 必須為正有限值。`;
    throw new SweepDiagnosticError(msg, {
      featureId: sw.id,
      featureType: 'SURFACE_SWEEP',
      mode,
      checkStatus: 'FAILED',
      failureType: 'INVALID_CORNER_FILLET_RADIUS',
      reason: msg,
    });
  }

  if (sw.orientationMode === 'BINORMAL' && sw.binormalVector !== undefined) {
    const bv = sw.binormalVector;
    if (
      !Number.isFinite(bv.x) ||
      !Number.isFinite(bv.y) ||
      !Number.isFinite(bv.z) ||
      Math.hypot(bv.x, bv.y, bv.z) <= 1e-6
    ) {
      const msg = `SURFACE_SWEEP ${sw.id}: BINORMAL 模式之副法線向量不可為零向量或非有限值。`;
      throw new SweepDiagnosticError(msg, {
        featureId: sw.id,
        featureType: 'SURFACE_SWEEP',
        mode,
        checkStatus: 'FAILED',
        failureType: 'INVALID_BINORMAL_VECTOR',
        reason: msg,
      });
    }
  }
}

export function buildSweepValidationDiagnostic(
  report: SweepGeometryValidationReport,
  featureId: string,
  featureType: 'SWEEP' | 'SURFACE_SWEEP',
  mode: 'PREVIEW' | 'COMMIT'
): FeatureValidationDiagnostic {
  const skippedGlobalInPreview =
    mode === 'PREVIEW' &&
    report.status !== 'FAILED' &&
    (report.selfIntersectionStatus === 'SKIPPED' ||
      report.singleFaceFoldStatus === 'SKIPPED' ||
      report.status === 'INCOMPLETE');

  const checkStatus: FeatureCheckStatus = skippedGlobalInPreview ? 'INCOMPLETE' : report.status;
  const incompleteReason = skippedGlobalInPreview
    ? report.incompleteReason &&
      report.incompleteReason.includes(PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE)
      ? report.incompleteReason
      : report.incompleteReason
        ? `${PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE}（${report.incompleteReason}）`
        : `${PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE}，正式提交前將補做完整 S5-4 自交與單面反摺驗證。`
    : report.incompleteReason;

  const warnings = [...report.warnings];
  if (
    skippedGlobalInPreview &&
    !warnings.some((w) => w.includes(PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE))
  ) {
    warnings.push(PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE);
  }

  return {
    featureId,
    featureType,
    mode,
    checkStatus,
    failureType: skippedGlobalInPreview
      ? 'PREVIEW_SKIPPED_GLOBAL_CHECK'
      : report.failureStage !== 'PASSED'
        ? report.failureStage
        : undefined,
    ...(report.offendingFaceIndices.length > 0
      ? { failedFaceIds: [...report.offendingFaceIndices] }
      : {}),
    ...(report.offendingStationRange
      ? {
          stationRange: { ...report.offendingStationRange },
          ...(report.offendingStationRange.startIndex !== undefined
            ? { stationIndex: report.offendingStationRange.startIndex }
            : {}),
          pathParameter: report.offendingStationRange.startRatio,
        }
      : {}),
    ...(report.worstDeviation !== undefined ? { worstDeviation: report.worstDeviation } : {}),
    ...(incompleteReason ? { incompleteReason } : {}),
    ...(report.reason ? { reason: report.reason } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

export type WrappedSweepError =
  | SweepDiagnosticError
  | (SweepGeometryValidationError & { readonly diagnostic: FeatureValidationDiagnostic });

export function wrapSweepErrorWithDiagnostic(
  err: unknown,
  featureId: string,
  featureType: 'SWEEP' | 'SURFACE_SWEEP',
  mode: 'PREVIEW' | 'COMMIT'
): WrappedSweepError {
  if (err instanceof SweepDiagnosticError) {
    if (err.diagnostic.mode === mode && err.diagnostic.featureType === featureType) {
      return err;
    }
    return new SweepDiagnosticError(
      err.message,
      {
        ...err.diagnostic,
        featureId: err.diagnostic.featureId ?? featureId,
        featureType,
        mode,
      },
      err.report
    );
  }

  if (err instanceof SweepGeometryValidationError) {
    const diag = buildSweepValidationDiagnostic(err.report, featureId, featureType, mode);
    err.diagnostic = diag;
    return err as SweepGeometryValidationError & {
      readonly diagnostic: FeatureValidationDiagnostic;
    };
  }

  if (err instanceof SweepCurvatureSafetyError) {
    const d = err.diagnostics;
    const zone = d.firstOffendingZone;
    const diag: FeatureValidationDiagnostic = {
      featureId,
      featureType,
      mode,
      checkStatus: 'FAILED',
      failureType: d.reason ?? zone?.reason ?? 'CURVATURE_OR_CORNER_PRECHECK_FAILED',
      stationIndex: zone?.stationIndex ?? d.offendingStationIndex,
      ...(zone?.pathParameter !== undefined
        ? { pathParameter: zone.pathParameter }
        : d.pathParameter !== undefined
          ? { pathParameter: d.pathParameter }
          : {}),
      ...(zone
        ? {
            stationRange: {
              startRatio: zone.pathParameter,
              endRatio: zone.pathParameter,
              startIndex: zone.stationIndex,
              endIndex: zone.stationIndex,
            },
          }
        : {}),
      ...(Number.isFinite(d.minJacobianRatio) ? { worstDeviation: 1 - d.minJacobianRatio } : {}),
      reason: err.message,
    };
    return new SweepDiagnosticError(err.message, diag);
  }

  const msg = err instanceof Error ? err.message : String(err);
  const isIncomplete = /\[INCOMPLETE\]|INCOMPLETE|未完成/i.test(msg);
  return new SweepDiagnosticError(msg, {
    featureId,
    featureType,
    mode,
    checkStatus: isIncomplete ? 'INCOMPLETE' : 'FAILED',
    failureType: isIncomplete ? 'SWEEP_VALIDATION_INCOMPLETE' : 'SWEEP_EXECUTION_FAILED',
    ...(isIncomplete ? { incompleteReason: msg } : {}),
    reason: msg,
  });
}

export function executeSweepLoftFeature(ctx: FeatureExecutionContext): FeatureExecutionResult | undefined {
  const {
    oc, feat, allFeatures, currentSolid, evaluatedSketchPlanes, evaluatedDatumPlanes,
    evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>(),
    evaluatedDatumPoints = new Map<string, EvaluatedDatumPointPose>(),
    evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>(),
    shapeRegistry, setFeatureTool, scope, bodyId, solidRegistry,
  } = ctx;
  switch (feat.type) {
    case 'SWEEP': {
      const sw = feat as SweepFeature;
      validateSweepFeatureParameters(sw, 'COMMIT');

      const datumPointsVec = new Map<string, Vector3D>();
      for (const [k, v] of evaluatedDatumPoints.entries()) {
        datumPointsVec.set(k, v.position);
      }
      const commitCurvatureOptions = buildSweepCurvatureOptions('COMMIT');

      try {
        if (solidRegistry && bodyId && sw.scopeMode !== undefined) {
          const { toolShape: toolRaw, repairedPathEdgeRefs, validation: toolValidation } = makeSweepToolShape(
            oc,
            {
              sweep: sw,
              baseShape: currentSolid,
              allFeatures,
              evaluatedSketchPlanes,
              evaluatedDatumPlanes,
              evaluatedDatumLines,
              evaluatedDatumPoints: datumPointsVec,
              evaluatedCoordSystems,
              resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
            },
            scope,
            commitCurvatureOptions
          );
          const toolShape = scope.track(toolRaw);
          const effectiveToolValidation =
            toolValidation ??
            validateSweepGeometry(oc, toolShape, {
              previewMode: false,
              expectedKind: 'SOLID',
              enableSelfIntersectionCheck: true,
              enableSingleFaceFoldCheck: true,
            });
          if (effectiveToolValidation.status !== 'PASSED') {
            throw new SweepGeometryValidationError(effectiveToolValidation, `SWEEP ${sw.id}`);
          }

          const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
            oc,
            featureId: sw.id,
            featureName: sw.name,
            operation: sw.operation === 'SUBTRACT' ? 'CUT' : 'FUSE',
            toolShape,
            currentSolid,
            mergeSolids: sw.mergeSolids !== false,
            scopeConfig: sw,
            bodyId,
            solidRegistry,
            scope,
          });

          if (!resultSolid || resultSolid.IsNull()) {
            throw new Error(`路徑掃掠「${sw.name}」未能產生有效的 3D 實體。`);
          }

          // 僅在驗證與布林皆成功後才回寫參照、工具快取與 shapeRegistry，失敗時完整保留原模型狀態
          if (repairedPathEdgeRefs) {
            try {
              sw.pathEdgeRefs = repairedPathEdgeRefs;
            } catch {
              // Safe against frozen object
            }
          }
          const toolCopy = cloneShape(oc, toolShape, scope);
          setFeatureTool(sw.id, sw.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);

          shapeRegistry.set(sw.id, resultSolid);
          const repairedSw: DAGRepairedFeatureUpdate | undefined =
            redirectedTargetKeys || repairedPathEdgeRefs
              ? {
                  featureId: sw.id,
                  ...(repairedPathEdgeRefs ? { pathEdgeRefs: repairedPathEdgeRefs } : {}),
                  ...(redirectedTargetKeys ? { targetSolidKeys: redirectedTargetKeys } : {}),
                }
              : undefined;
          return {
            newSolid: resultSolid,
            lastSolidId: sw.id,
            ...(repairedSw ? { repairedFeature: repairedSw } : {}),
          };
        }

        const { toolShape, resultSolid, repairedPathEdgeRefs, validation } = makeSweep(
          oc,
          {
            sweep: sw,
            baseShape: currentSolid,
            allFeatures,
            evaluatedSketchPlanes,
            evaluatedDatumPlanes,
            evaluatedDatumLines,
            evaluatedDatumPoints: datumPointsVec,
            evaluatedCoordSystems,
            resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
          },
          scope,
          commitCurvatureOptions
        );

        const effectiveValidation =
          validation ??
          validateSweepGeometry(oc, toolShape, {
            previewMode: false,
            expectedKind: 'SOLID',
            enableSelfIntersectionCheck: true,
            enableSingleFaceFoldCheck: true,
          });
        if (effectiveValidation.status !== 'PASSED') {
          scope.track(resultSolid);
          throw new SweepGeometryValidationError(effectiveValidation, `SWEEP ${sw.id}`);
        }

        if (!resultSolid || resultSolid.IsNull()) {
          throw new Error(`路徑掃掠「${sw.name}」未能產生有效的 3D 實體。`);
        }

        if (repairedPathEdgeRefs) {
          try {
            sw.pathEdgeRefs = repairedPathEdgeRefs;
          } catch {
            // Safe against frozen object
          }
        }

        const toolCopy = cloneShape(oc, toolShape, scope);
        setFeatureTool(sw.id, sw.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);

        if (solidRegistry && bodyId) {
          if (!currentSolid || currentSolid.IsNull() || (sw.operation !== 'SUBTRACT' && sw.mergeSolids === false)) {
            registerStandaloneSolids(oc, bodyId, sw.id, sw.name, toolShape, solidRegistry, scope);
          } else {
            syncRegistryFromCompoundFallback(
              oc,
              bodyId,
              sw.id,
              sw.name,
              resultSolid,
              solidRegistry,
              scope
            );
          }
        }

        scope.untrack(resultSolid);
        shapeRegistry.set(sw.id, resultSolid);
        return {
          newSolid: resultSolid,
          lastSolidId: sw.id,
          ...(repairedPathEdgeRefs
            ? { repairedFeature: { featureId: sw.id, pathEdgeRefs: repairedPathEdgeRefs } }
            : {}),
        };
      } catch (err) {
        throw wrapSweepErrorWithDiagnostic(err, sw.id, 'SWEEP', 'COMMIT');
      }
    }

    case 'LOFT': {
      const loft = feat as LoftFeature;
      validateLoftParameterCompleteness(loft, 'COMMIT');
      const hasAdvancedLoft = hasAdvancedLoftParameters(loft);

      try {
        if (!hasAdvancedLoft) {
          if (solidRegistry && bodyId && loft.scopeMode !== undefined) {
            const loftParams = {
              loft,
              baseShape: currentSolid,
              allFeatures,
              evaluatedSketchPlanes,
              evaluatedDatumPoints,
            };
            const toolRaw = makeLoftToolShape(oc, loftParams, scope);
            const toolShape = scope.track(toolRaw);
            const spineAxis =
              loft.operation === 'SUBTRACT' ? resolveLoftSpineAxis(loftParams) : undefined;

            const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
              oc,
              featureId: loft.id,
              featureName: loft.name,
              operation: loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE',
              toolShape,
              currentSolid,
              mergeSolids: loft.mergeSolids !== false && loft.isSolid !== false,
              scopeConfig: loft,
              bodyId,
              solidRegistry,
              scope,
              ...(spineAxis
                ? {
                    cutShapeFn: (ocInst, base, tool, sc) =>
                      cutLoftWithCoplanarFallback(ocInst, base, tool, spineAxis, sc),
                  }
                : {}),
            });

            if (!resultSolid || resultSolid.IsNull()) {
              throw new Error(`放樣「${loft.name}」未能產生有效的 3D 實體。`);
            }

            const toolCopy = cloneShape(oc, toolShape, scope);
            setFeatureTool(loft.id, loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);
            shapeRegistry.set(loft.id, resultSolid);
            return {
              newSolid: resultSolid,
              lastSolidId: loft.id,
              ...(redirectedTargetKeys
                ? { repairedFeature: { featureId: loft.id, targetSolidKeys: redirectedTargetKeys } }
                : {}),
            };
          }

          const { toolShape, resultSolid } = makeLoft(
            oc,
            {
              loft,
              baseShape: currentSolid,
              allFeatures,
              evaluatedSketchPlanes,
              evaluatedDatumPoints,
            },
            scope
          );

          if (!resultSolid || resultSolid.IsNull()) {
            throw new Error(`放樣「${loft.name}」未能產生有效的 3D 實體。`);
          }

          const toolCopy = cloneShape(oc, toolShape, scope);
          setFeatureTool(loft.id, loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);

          if (solidRegistry && bodyId) {
            if (
              !currentSolid ||
              currentSolid.IsNull() ||
              (loft.operation !== 'SUBTRACT' && (loft.mergeSolids === false || loft.isSolid === false))
            ) {
              registerStandaloneSolids(oc, bodyId, loft.id, loft.name, toolShape, solidRegistry, scope);
            } else {
              syncRegistryFromCompoundFallback(
                oc,
                bodyId,
                loft.id,
                loft.name,
                resultSolid,
                solidRegistry,
                scope
              );
            }
          }

          scope.untrack(resultSolid);
          shapeRegistry.set(loft.id, resultSolid);
          return { newSolid: resultSolid, lastSolidId: loft.id };
        }

        const advLoft = buildAdvancedLoftToolShape(ctx, loft, false);
        const toolShape = advLoft.shape;

        const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
          oc,
          featureId: loft.id,
          featureName: loft.name,
          operation: loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE',
          toolShape,
          currentSolid,
          mergeSolids: loft.mergeSolids !== false && loft.isSolid !== false,
          scopeConfig: loft,
          bodyId,
          solidRegistry,
          scope,
        });

        if (!resultSolid || resultSolid.IsNull()) {
          throw new Error(`進階放樣「${loft.name}」未能產生有效的 3D 實體。`);
        }

        const toolCopy = cloneShape(oc, toolShape, scope);
        setFeatureTool(loft.id, loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);

        const hasLoftRepair = Boolean(
          redirectedTargetKeys ||
            advLoft.repairedGuideCurves ||
            advLoft.repairedStartConstraint ||
            advLoft.repairedEndConstraint
        );

        shapeRegistry.set(loft.id, resultSolid);
        return {
          newSolid: resultSolid,
          lastSolidId: loft.id,
          ...(hasLoftRepair
            ? {
                repairedFeature: {
                  featureId: loft.id,
                  ...(redirectedTargetKeys ? { targetSolidKeys: redirectedTargetKeys } : {}),
                  ...(advLoft.repairedGuideCurves ? { guideCurves: advLoft.repairedGuideCurves } : {}),
                  ...(advLoft.repairedStartConstraint
                    ? { startConstraint: advLoft.repairedStartConstraint }
                    : {}),
                  ...(advLoft.repairedEndConstraint
                    ? { endConstraint: advLoft.repairedEndConstraint }
                    : {}),
                },
              }
            : {}),
        };
      } catch (err) {
        throw wrapLoftErrorWithDiagnostic(err, loft, 'COMMIT');
      }
    }
    default:
      return undefined;
  }
}
