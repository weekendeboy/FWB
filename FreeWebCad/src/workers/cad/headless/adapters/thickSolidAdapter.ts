/**
 * Headless Geometry Transaction Pipeline — THICK_SOLID 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/thickSolidAdapter.ts
 *
 * 第一個面級（FACE 語意選取）操作配接器，重用既有 makeThickSolid 與 DAGEngine 之 THICK_SOLID 執行路徑。
 * 所有暫存與預覽 OCCT 形體均註冊於呼叫端傳入之 OCCTScope 並於 finally 釋放。
 */

import type { ThickSolidFeature } from '../../../../types/features';
import type { HeadlessThickSolidOperation } from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import { makeThickSolid } from '../../operations/makeThickSolid';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';

export const THICK_SOLID_EVIDENCE_GATE_RULES: EvidenceGateRules = {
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

export const thickSolidAdapter: HeadlessOperationAdapter<HeadlessThickSolidOperation> = {
  type: 'THICK_SOLID',
  evidenceGateRules: THICK_SOLID_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    for (let i = 0; i < operation.openingFaces.length; i += 1) {
      const sel = operation.openingFaces[i];
      if (sel.subType !== 'FACE') {
        return {
          ok: false,
          refs: [],
          outcomes: [],
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: `THICK_SOLID openingFaces[${i}] selector must have subType "FACE", received "${sel.subType}".`,
        };
      }
    }

    const res = resolveSemanticSelectors(oc, baseShape, baseFeatureId, operation.openingFaces);
    if (!res.ok) {
      return res;
    }

    if (res.refs.length === 0) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'THICK_SOLID openingFaces selectors resolved to zero faces.',
      };
    }

    return res;
  },

  preview({ oc, baseShape, operation, resolvedRefs, scope }) {
    if (!Number.isFinite(operation.thickness) || operation.thickness === 0) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `ThickSolid thickness must be a finite non-zero number (got ${String(operation.thickness)}).`,
      };
    }

    const absThickness = Math.abs(operation.thickness);
    const effectiveIsOutward = operation.thickness < 0 ? false : Boolean(operation.isOutward);
    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);

    let previewSolid: TopoDS_Shape;
    try {
      previewSolid = makeThickSolid(
        oc,
        {
          baseShape: clonedBase,
          thickness: absThickness,
          openingFaces: structuredClone(resolvedRefs),
          isOutward: effectiveIsOutward,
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

  buildFeature({ commandId, baseFeatureId, operation, resolvedRefs }) {
    const featureId = operation.featureId ?? `thick-solid-${commandId}`;
    const absThickness = Math.abs(operation.thickness);
    const effectiveIsOutward = operation.thickness < 0 ? false : Boolean(operation.isOutward);
    const newFeature: ThickSolidFeature = {
      id: featureId,
      name: operation.name ?? `Shell_${featureId}`,
      type: 'THICK_SOLID',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: baseFeatureId,
      thickness: absThickness,
      openingFaces: structuredClone(resolvedRefs),
      isOutward: effectiveIsOutward,
    };

    return {
      ok: true,
      featureId,
      feature: newFeature,
    };
  },
};
