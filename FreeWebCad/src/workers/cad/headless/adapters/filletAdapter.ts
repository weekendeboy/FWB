/**
 * Headless Geometry Transaction Pipeline — FILLET 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/filletAdapter.ts
 *
 * 將 FILLET 之語意拓撲解析、預檢、沙盒預覽建構與 FilletFeature 產生抽離為獨立配接器。
 * 所有暫存 OCCT 形體均註冊於呼叫端傳入之 OCCTScope 並於 finally 釋放。
 */

import type { FilletFeature } from '../../../../types/features';
import type { HeadlessFilletOperation } from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import { validateAndPrecheckFilletInput } from '../../executors/dressupModifyExecutor';
import { makeFilletChamfer } from '../../operations/makeFilletChamfer';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';

export const FILLET_EVIDENCE_GATE_RULES: EvidenceGateRules = {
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

export const filletAdapter: HeadlessOperationAdapter<HeadlessFilletOperation> = {
  type: 'FILLET',
  evidenceGateRules: FILLET_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    return resolveSemanticSelectors(oc, baseShape, baseFeatureId, operation.targets);
  },

  preview({ oc, commandId, baseShape, operation, resolvedRefs, scope }) {
    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);

    try {
      validateAndPrecheckFilletInput(oc, {
        baseShape: clonedBase,
        mode: operation.mode ?? 'CONSTANT',
        radius: operation.radius,
        targetEdges: resolvedRefs,
        scope,
        prefix: `HeadlessFilletPreview(${commandId})`,
        resolveTnpRefs: true,
      });
    } catch (err) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: formatErrorMessage(err),
      };
    }

    let previewSolid: TopoDS_Shape;
    try {
      previewSolid = makeFilletChamfer(
        oc,
        {
          type: 'FILLET',
          baseShape: clonedBase,
          mode: operation.mode ?? 'CONSTANT',
          radius: operation.radius,
          targetEdges: resolvedRefs,
          ...(operation.tangentPropagation !== undefined
            ? { tangentPropagation: operation.tangentPropagation }
            : {}),
        },
        scope
      );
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

  buildFeature({ commandId, baseFeatureId, operation, resolvedRefs }) {
    const featureId = operation.featureId ?? `fillet-${commandId}`;
    const newFeature: FilletFeature = {
      id: featureId,
      name: operation.name ?? `Fillet_${featureId}`,
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: baseFeatureId,
      mode: operation.mode ?? 'CONSTANT',
      radius: operation.radius,
      targetEdges: resolvedRefs,
      ...(operation.tangentPropagation !== undefined
        ? { tangentPropagation: operation.tangentPropagation }
        : {}),
    };

    return {
      ok: true,
      featureId,
      feature: newFeature,
    };
  },
};
