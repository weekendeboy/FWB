/**
 * Headless Geometry Transaction Pipeline — DRAFT 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/draftAdapter.ts
 *
 * 支援中性面拔模（NEUTRAL_PLANE），重用既有 makeDraft 與 DAGEngine 執行路徑。
 * 所有暫存與預覽 OCCT 形體皆納入呼叫端 OCCTScope 並於 finally 自動釋放。
 */

import type { DatumPlaneFeature, DraftFeature, FeatureNode } from '../../../../types/features';
import type { HeadlessDraftOperation, HeadlessErrorCode } from '../../../../types/headless';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type { SketchPlaneDefinition } from '../../../../utils/sketchPlaneMath';
import { datumPlaneFeatureToSketchPlane } from '../../dagMeshAndHistoryHelpers';
import { makeDraft } from '../../operations/makeDraft';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';

export const DRAFT_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

const MIN_DRAFT_ANGLE = 0.1;
const MAX_DRAFT_ANGLE = 45;

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function getDraftFeatureId(commandId: string, operation: HeadlessDraftOperation): string {
  return operation.featureId ?? `draft-${commandId}`;
}

function buildDraftFeature(params: {
  featureId: string;
  baseFeatureId: string;
  operation: HeadlessDraftOperation;
  targetRefs: TopoSubShapeRef[];
  neutralPlaneFaceRef?: TopoSubShapeRef;
  bodyFeatures?: readonly FeatureNode[];
}):
  | { ok: true; feature: DraftFeature }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { featureId, baseFeatureId, operation, targetRefs, neutralPlaneFaceRef, bodyFeatures } = params;

  if (!Number.isFinite(operation.angle) || operation.angle < MIN_DRAFT_ANGLE || operation.angle > MAX_DRAFT_ANGLE) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: `DRAFT angle must be a finite number in [${MIN_DRAFT_ANGLE}, ${MAX_DRAFT_ANGLE}] (got ${String(operation.angle)}).`,
    };
  }

  if (operation.neutralPlane.offset !== undefined && operation.neutralPlane.offset !== 0) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: `DRAFT neutralPlane does not support non-zero offset (got ${String(operation.neutralPlane.offset)}).`,
    };
  }

  let neutralPlaneRef: string | TopoSubShapeRef;
  if (operation.neutralPlane.kind === 'DEFAULT_PLANE') {
    neutralPlaneRef = operation.neutralPlane.planeId;
  } else if (operation.neutralPlane.kind === 'DATUM_PLANE') {
    if (typeof operation.neutralPlane.planeId !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: 'DRAFT neutralPlane planeId contains an unresolved $ref expression.',
      };
    }
    const datumPlaneId = operation.neutralPlane.planeId;
    const found = (bodyFeatures ?? []).find(
      (f): f is DatumPlaneFeature =>
        f.type === 'DATUM_PLANE' && f.id === datumPlaneId && !f.isSuppressed
    );
    if (!found) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `DRAFT neutralPlane datum plane "${datumPlaneId}" was not found or is suppressed.`,
      };
    }
    neutralPlaneRef = found.id;
  } else {
    if (!neutralPlaneFaceRef) {
      return {
        ok: false,
        code: 'TOPO_REF_MISSING',
        message: 'DRAFT neutralPlane FACE selector was not resolved to a valid face reference.',
      };
    }
    neutralPlaneRef = structuredClone(neutralPlaneFaceRef);
  }

  const effectiveIsReversed =
    (operation.isReversed ?? false) !== (operation.neutralPlane.reversed ?? false);

  const feature: DraftFeature = {
    id: featureId,
    name: operation.name ?? `Draft_${featureId}`,
    type: 'DRAFT',
    isVisible: true,
    isSuppressed: false,
    ...(baseFeatureId ? { parentFeatureId: baseFeatureId } : {}),
    draftMode: 'NEUTRAL_PLANE',
    targetFaces: structuredClone(targetRefs),
    neutralPlaneRef,
    angle: operation.angle,
    ...(effectiveIsReversed ? { isReversed: true } : {}),
  };

  return {
    ok: true,
    feature,
  };
}

export const draftAdapter: HeadlessOperationAdapter<HeadlessDraftOperation> = {
  type: 'DRAFT',
  requiresBaseSolid: true,
  evidenceGateRules: DRAFT_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    for (let i = 0; i < operation.targetFaces.length; i += 1) {
      const sel = operation.targetFaces[i];
      if (sel.subType !== 'FACE') {
        return {
          ok: false,
          refs: [],
          outcomes: [],
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `DRAFT targetFaces[${i}] selector must have subType "FACE", received "${sel.subType}".`,
        };
      }
    }

    const targetRes = resolveSemanticSelectors(oc, baseShape, baseFeatureId, operation.targetFaces);
    if (!targetRes.ok) {
      return targetRes;
    }

    if (targetRes.refs.length === 0) {
      return {
        ok: false,
        refs: targetRes.refs,
        outcomes: targetRes.outcomes,
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'DRAFT targetFaces selectors resolved to zero faces.',
      };
    }

    if (
      operation.neutralPlane.kind === 'DEFAULT_PLANE' ||
      operation.neutralPlane.kind === 'DATUM_PLANE'
    ) {
      return targetRes;
    }

    if (operation.neutralPlane.selector.subType !== 'FACE') {
      return {
        ok: false,
        refs: [],
        outcomes: targetRes.outcomes,
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: `DRAFT neutralPlane selector must have subType "FACE", received "${operation.neutralPlane.selector.subType}".`,
      };
    }

    const npRes = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [
      operation.neutralPlane.selector,
    ]);
    if (!npRes.ok) {
      return {
        ok: false,
        refs: [],
        outcomes: [...targetRes.outcomes, ...npRes.outcomes],
        errorCode: npRes.errorCode,
        errorMessage: npRes.errorMessage,
      };
    }

    if (npRes.refs.length === 0) {
      return {
        ok: false,
        refs: [],
        outcomes: [...targetRes.outcomes, ...npRes.outcomes],
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'DRAFT neutralPlane FACE selector resolved to zero faces.',
      };
    }

    if (npRes.refs.length > 1) {
      return {
        ok: false,
        refs: [],
        outcomes: [...targetRes.outcomes, ...npRes.outcomes],
        errorCode: 'TOPO_REF_AMBIGUOUS',
        errorMessage: `DRAFT neutralPlane FACE selector must resolve to exactly 1 face (got ${npRes.refs.length}).`,
      };
    }

    return {
      ok: true,
      refs: targetRes.refs,
      outcomes: [...targetRes.outcomes, ...npRes.outcomes],
      namedRefs: {
        neutralPlaneFace: npRes.refs[0],
      },
    };
  },

  preview({ oc, commandId, baseShape, operation, resolvedRefs, namedRefs, bodyFeatures, scope }) {
    if (resolvedRefs.length === 0) {
      return {
        ok: false,
        code: 'TOPO_REF_MISSING',
        message: 'DRAFT requires at least one resolved target face.',
      };
    }

    const featureId = getDraftFeatureId(commandId, operation);
    const built = buildDraftFeature({
      featureId,
      baseFeatureId: '',
      operation,
      targetRefs: resolvedRefs,
      neutralPlaneFaceRef: namedRefs?.neutralPlaneFace,
      bodyFeatures,
    });

    if (!built.ok) {
      return {
        ok: false,
        code: built.code,
        message: built.message,
      };
    }

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
    const evaluatedDatumPlanes = new Map<string, SketchPlaneDefinition>();
    for (const f of bodyFeatures ?? []) {
      if (f.type === 'DATUM_PLANE' && !f.isSuppressed) {
        evaluatedDatumPlanes.set(f.id, datumPlaneFeatureToSketchPlane(f));
      }
    }

    try {
      const draftRes = makeDraft(
        oc,
        {
          draft: built.feature,
          baseShape: clonedBase,
          allFeatures: [...(bodyFeatures ?? [])],
          evaluatedDatumPlanes,
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>(),
        },
        scope
      );
      scope.track(draftRes.resultSolid);

      return {
        ok: true,
        shape: draftRes.resultSolid,
      };
    } catch (err) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: formatErrorMessage(err),
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, resolvedRefs, namedRefs, bodyFeatures }) {
    const featureId = getDraftFeatureId(commandId, operation);
    const built = buildDraftFeature({
      featureId,
      baseFeatureId,
      operation,
      targetRefs: resolvedRefs,
      neutralPlaneFaceRef: namedRefs?.neutralPlaneFace,
      bodyFeatures,
    });

    if (!built.ok) {
      return {
        ok: false,
        code: built.code,
        message: built.message,
      };
    }

    return {
      ok: true,
      featureId,
      feature: built.feature,
    };
  },
};
