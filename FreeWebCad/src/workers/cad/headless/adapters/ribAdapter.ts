/**
 * Headless Geometry Transaction Pipeline — RIB 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/ribAdapter.ts
 *
 * 支援開放線段/折線/圓弧與封閉草圖之加強肋（PARALLEL_TO_SKETCH / NORMAL_TO_SKETCH），
 * 重用既有 makeRib 與 DAGEngine。COMMIT 原子化回傳 [SketchFeature, RibFeature]。
 * 所有暫存與預覽 OCCT 形體皆納入呼叫端 OCCTScope 並於 finally 自動釋放。
 */

import type {
  RibExtrudeMode,
  RibFeature,
  RibThicknessMode,
} from '../../../../types/features';
import type {
  HeadlessErrorCode,
  HeadlessRibOperation,
  HeadlessRibThicknessSide,
} from '../../../../types/headless';
import type { SketchPlaneDefinition } from '../../../../types/sketch';
import { makeRib } from '../../operations/makeRib';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';
import {
  buildHeadlessSketchFeature,
  resolveReferencedSketchFeature,
} from '../sketchProfileBuilder';

export const RIB_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function getRibFeatureId(commandId: string, operation: HeadlessRibOperation): string {
  return operation.featureId ?? `rib-${commandId}`;
}

function getRibSketchId(featureId: string): string {
  return `${featureId}-sketch`;
}

function mapThicknessMode(side?: HeadlessRibThicknessSide): RibThicknessMode {
  if (side === 'FIRST') return 'FIRST_SIDE';
  if (side === 'SECOND') return 'SECOND_SIDE';
  return 'BOTH_SIDES';
}

function validateRibParams(
  operation: HeadlessRibOperation
): { ok: true } | { ok: false; code: HeadlessErrorCode; message: string } {
  if (!Number.isFinite(operation.thickness) || operation.thickness <= 0) {
    return {
      ok: false,
      code: 'RIB_PARAMS_INVALID',
      message: `RIB thickness must be a finite number > 0 (got ${String(operation.thickness)}).`,
    };
  }
  if (
    operation.draftAngle !== undefined &&
    (!Number.isFinite(operation.draftAngle) ||
      operation.draftAngle < 0 ||
      operation.draftAngle > 45)
  ) {
    return {
      ok: false,
      code: 'RIB_PARAMS_INVALID',
      message: `RIB draftAngle must be in [0, 45] degrees (got ${String(operation.draftAngle)}).`,
    };
  }
  return { ok: true };
}

export const ribAdapter: HeadlessOperationAdapter<HeadlessRibOperation> = {
  type: 'RIB',
  requiresBaseSolid: true,
  evidenceGateRules: RIB_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    if (operation.profile.kind === 'SKETCH_REF') {
      return { ok: true, refs: [], outcomes: [] };
    }
    if (!operation.plane) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'RIB_PARAMS_INVALID',
        errorMessage: 'RIB requires plane when profile is not SKETCH_REF.',
      };
    }
    if (operation.plane.kind === 'DEFAULT_PLANE' || operation.plane.kind === 'DATUM_PLANE') {
      return { ok: true, refs: [], outcomes: [] };
    }
    if (operation.plane.selector.subType !== 'FACE') {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: `RIB plane selector must have subType "FACE", received "${operation.plane.selector.subType}".`,
      };
    }
    const res = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [operation.plane.selector]);
    if (!res.ok) return res;
    if (res.refs.length === 0) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'RIB plane FACE selector resolved to zero faces.',
      };
    }
    if (res.refs.length > 1) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        errorMessage: `RIB plane FACE selector must resolve to exactly 1 face (got ${res.refs.length}).`,
      };
    }
    return {
      ok: true,
      refs: res.refs,
      outcomes: res.outcomes,
      namedRefs: { supportFace: res.refs[0] },
    };
  },

  preview({ oc, commandId, baseShape, operation, resolvedRefs, namedRefs, bodyFeatures, scope }) {
    const paramCheck = validateRibParams(operation);
    if (!paramCheck.ok) return paramCheck;

    const featureId = getRibFeatureId(commandId, operation);
    const sketchId = getRibSketchId(featureId);
    const supportFaceRef = namedRefs?.supportFace ?? resolvedRefs[0];

    let sketchFeature;
    let effectiveSketchId = sketchId;
    let allFeaturesForRib = [...(bodyFeatures ?? [])];

    if (operation.profile.kind === 'SKETCH_REF') {
      const refRes = resolveReferencedSketchFeature(bodyFeatures, operation.profile);
      if (!refRes.ok) {
        return {
          ok: false,
          code: refRes.code,
          message: refRes.message,
        };
      }
      sketchFeature = refRes.feature;
      effectiveSketchId = refRes.feature.id;
    } else {
      if (!operation.plane) {
        return {
          ok: false,
          code: 'RIB_PARAMS_INVALID',
          message: 'RIB requires plane when profile is not SKETCH_REF.',
        };
      }
      const sketchRes = buildHeadlessSketchFeature({
        sketchId,
        name: operation.sketchName ?? `Sketch_${featureId}`,
        planeSpec: operation.plane,
        profile: operation.profile,
        oc,
        baseShape,
        supportFaceRef,
        bodyFeatures,
        scope,
      });
      if (!sketchRes.ok) {
        return {
          ok: false,
          code: sketchRes.code === 'PRECHECK_FAILED' ? 'RIB_PARAMS_INVALID' : sketchRes.code,
          message: sketchRes.message,
        };
      }
      sketchFeature = sketchRes.feature;
      allFeaturesForRib.push(sketchRes.feature);
    }

    const extrudeMode: RibExtrudeMode = operation.extrusionMode ?? 'PARALLEL_TO_SKETCH';
    const ribFeature: RibFeature = {
      id: featureId,
      name: operation.name ?? `Rib_${featureId}`,
      type: 'RIB',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: effectiveSketchId,
      sketchId: effectiveSketchId,
      thickness: operation.thickness,
      thicknessMode: mapThicknessMode(operation.thicknessSide),
      extrudeMode,
      ...(operation.draftAngle !== undefined && operation.draftAngle > 0
        ? { draftAngle: operation.draftAngle }
        : {}),
      ...(operation.flipMaterialSide ? { isReversed: true } : {}),
    };

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
    const evaluatedSketchPlanes = new Map<string, SketchPlaneDefinition>([
      [effectiveSketchId, sketchFeature.plane],
    ]);

    try {
      const ribRes = makeRib(
        oc,
        {
          rib: ribFeature,
          baseShape: clonedBase,
          allFeatures: allFeaturesForRib,
          evaluatedSketchPlanes,
        },
        scope
      );
      scope.track(ribRes.resultSolid);
      return {
        ok: true,
        shape: ribRes.resultSolid,
      };
    } catch (err) {
      return {
        ok: false,
        code: 'RIB_KERNEL_FAILED',
        message: formatErrorMessage(err),
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, resolvedRefs, namedRefs, oc, baseShape, bodyFeatures }) {
    const paramCheck = validateRibParams(operation);
    if (!paramCheck.ok) return paramCheck;

    const featureId = getRibFeatureId(commandId, operation);
    const sketchId = getRibSketchId(featureId);
    const supportFaceRef = namedRefs?.supportFace ?? resolvedRefs[0];

    if (operation.profile.kind === 'SKETCH_REF') {
      const refRes = resolveReferencedSketchFeature(bodyFeatures, operation.profile);
      if (!refRes.ok) {
        return {
          ok: false,
          code: refRes.code,
          message: refRes.message,
        };
      }
      const extrudeMode: RibExtrudeMode = operation.extrusionMode ?? 'PARALLEL_TO_SKETCH';
      const ribFeature: RibFeature = {
        id: featureId,
        name: operation.name ?? `Rib_${featureId}`,
        type: 'RIB',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: refRes.feature.id,
        sketchId: refRes.feature.id,
        thickness: operation.thickness,
        thicknessMode: mapThicknessMode(operation.thicknessSide),
        extrudeMode,
        ...(operation.draftAngle !== undefined && operation.draftAngle > 0
          ? { draftAngle: operation.draftAngle }
          : {}),
        ...(operation.flipMaterialSide ? { isReversed: true } : {}),
      };
      return {
        ok: true,
        featureId,
        feature: ribFeature,
      };
    }

    if (!operation.plane) {
      return {
        ok: false,
        code: 'RIB_PARAMS_INVALID',
        message: 'RIB requires plane when profile is not SKETCH_REF.',
      };
    }

    const sketchRes = buildHeadlessSketchFeature({
      sketchId,
      name: operation.sketchName ?? `Sketch_${featureId}`,
      planeSpec: operation.plane,
      profile: operation.profile,
      baseFeatureId: baseFeatureId || undefined,
      oc,
      baseShape,
      supportFaceRef,
      bodyFeatures,
    });
    if (!sketchRes.ok) {
      return {
        ok: false,
        code: sketchRes.code === 'PRECHECK_FAILED' ? 'RIB_PARAMS_INVALID' : sketchRes.code,
        message: sketchRes.message,
      };
    }

    const extrudeMode: RibExtrudeMode = operation.extrusionMode ?? 'PARALLEL_TO_SKETCH';
    const ribFeature: RibFeature = {
      id: featureId,
      name: operation.name ?? `Rib_${featureId}`,
      type: 'RIB',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: sketchId,
      sketchId,
      thickness: operation.thickness,
      thicknessMode: mapThicknessMode(operation.thicknessSide),
      extrudeMode,
      ...(operation.draftAngle !== undefined && operation.draftAngle > 0
        ? { draftAngle: operation.draftAngle }
        : {}),
      ...(operation.flipMaterialSide ? { isReversed: true } : {}),
    };

    return {
      ok: true,
      featureId,
      features: [sketchRes.feature, ribFeature],
    };
  },
};
