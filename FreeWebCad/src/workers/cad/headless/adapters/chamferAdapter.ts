/**
 * Headless Geometry Transaction Pipeline — CHAMFER 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/chamferAdapter.ts
 *
 * 支援等距倒角與 distance + distance2 雙距離倒角（含可選語意 refFace 解析），
 * 重用既有 makeFilletChamfer 與 DAGEngine 之 CHAMFER 執行器。
 * 所有暫存與預覽 OCCT 形體均註冊於呼叫端傳入之 OCCTScope 並於 finally 釋放。
 */

import type { ChamferFeature } from '../../../../types/features';
import type { HeadlessChamferOperation } from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import { makeFilletChamfer } from '../../operations/makeFilletChamfer';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';

export const CHAMFER_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

export const chamferAdapter: HeadlessOperationAdapter<HeadlessChamferOperation> = {
  type: 'CHAMFER',
  evidenceGateRules: CHAMFER_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    const targetRes = resolveSemanticSelectors(oc, baseShape, baseFeatureId, operation.targets);
    if (!operation.refFace) {
      return targetRes;
    }

    if (operation.refFace.subType !== 'FACE') {
      return {
        ok: false,
        refs: targetRes.refs,
        outcomes: targetRes.outcomes,
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: `Chamfer refFace selector must have subType "FACE", received "${operation.refFace.subType}".`,
      };
    }

    const faceRes = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [operation.refFace]);
    const outcomes = [...targetRes.outcomes, ...faceRes.outcomes];

    if (!targetRes.ok) {
      return {
        ok: false,
        refs: targetRes.refs,
        outcomes,
        errorCode: targetRes.errorCode ?? 'TOPO_REF_MISSING',
        errorMessage: targetRes.errorMessage,
      };
    }

    if (!faceRes.ok) {
      return {
        ok: false,
        refs: targetRes.refs,
        outcomes,
        errorCode: faceRes.errorCode ?? 'TOPO_REF_MISSING',
        errorMessage: faceRes.errorMessage ?? 'Failed to resolve chamfer refFace.',
      };
    }

    if (faceRes.refs.length === 0) {
      return {
        ok: false,
        refs: targetRes.refs,
        outcomes,
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'Chamfer refFace selector resolved to zero faces.',
      };
    }

    if (faceRes.refs.length > 1) {
      return {
        ok: false,
        refs: targetRes.refs,
        outcomes,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        errorMessage: `Chamfer refFace selector must resolve to exactly 1 face (got ${faceRes.refs.length}).`,
      };
    }

    return {
      ok: true,
      refs: targetRes.refs,
      outcomes,
      namedRefs: {
        refFace: faceRes.refs[0],
      },
    };
  },

  preview({ oc, baseShape, operation, resolvedRefs, namedRefs, scope }) {
    if (!Number.isFinite(operation.distance) || operation.distance <= 0) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `Chamfer distance must be a finite number greater than 0 (got ${String(operation.distance)}).`,
      };
    }
    if (
      operation.distance2 !== undefined &&
      (!Number.isFinite(operation.distance2) || operation.distance2 <= 0)
    ) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `Chamfer distance2 must be a finite number greater than 0 (got ${String(operation.distance2)}).`,
      };
    }

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
    const refFaceSubShapeRef = namedRefs?.refFace;

    let previewSolid: TopoDS_Shape;
    try {
      previewSolid = makeFilletChamfer(
        oc,
        {
          type: 'CHAMFER',
          baseShape: clonedBase,
          distance: operation.distance,
          ...(operation.distance2 !== undefined ? { distance2: operation.distance2 } : {}),
          targetEdges: structuredClone(resolvedRefs),
          ...(refFaceSubShapeRef
            ? { refFaceSubShapeRef: structuredClone(refFaceSubShapeRef) }
            : {}),
        },
        scope
      );
      scope.track(previewSolid);
    } catch (err) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: formatErrorMessage(err),
      };
    }

    return {
      ok: true,
      shape: previewSolid,
    };
  },

  buildFeature({ commandId, baseFeatureId, operation, resolvedRefs, namedRefs }) {
    const featureId = operation.featureId ?? `chamfer-${commandId}`;
    const refFaceSubShapeRef = namedRefs?.refFace;
    const newFeature: ChamferFeature = {
      id: featureId,
      name: operation.name ?? `Chamfer_${featureId}`,
      type: 'CHAMFER',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: baseFeatureId,
      distance: operation.distance,
      ...(operation.distance2 !== undefined ? { distance2: operation.distance2 } : {}),
      targetEdges: structuredClone(resolvedRefs),
      ...(refFaceSubShapeRef
        ? { refFaceSubShapeRef: structuredClone(refFaceSubShapeRef) }
        : {}),
    };

    return {
      ok: true,
      featureId,
      feature: newFeature,
    };
  },
};
