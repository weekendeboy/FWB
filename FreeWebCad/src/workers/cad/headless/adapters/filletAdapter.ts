/**
 * Headless Geometry Transaction Pipeline — FILLET 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/filletAdapter.ts
 *
 * 將 FILLET 之語意拓撲解析、預檢、沙盒預覽建構與 FilletFeature 產生抽離為獨立配接器。
 * 所有暫存 OCCT 形體均註冊於呼叫端傳入之 OCCTScope 並於 finally 釋放。
 */

import type { FilletFeature, VariableFilletEdgeSpec } from '../../../../types/features';
import type { HeadlessFilletOperation, SemanticResolveOutcome } from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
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

function buildResolvedVariableSpecs(
  operation: HeadlessFilletOperation,
  resolvedRefs: TopoSubShapeRef[]
): VariableFilletEdgeSpec[] {
  const specs = operation.variableSpecs ?? [];
  return specs.map((spec, idx) => ({
    edgeRef: structuredClone(resolvedRefs[idx]),
    startRadius: spec.startRadius,
    endRadius: spec.endRadius,
    ...(spec.controlPoints
      ? { controlPoints: spec.controlPoints.map((cp) => ({ u: cp.u, radius: cp.radius })) }
      : {}),
    ...(spec.transitionMode !== undefined ? { transitionMode: spec.transitionMode } : {}),
  }));
}

function getEffectiveFilletRadius(operation: HeadlessFilletOperation): number {
  if (operation.radius !== undefined && Number.isFinite(operation.radius) && operation.radius > 0) {
    return operation.radius;
  }
  const firstSpec = operation.variableSpecs?.[0];
  if (firstSpec) {
    return firstSpec.startRadius;
  }
  return 0;
}

export const filletAdapter: HeadlessOperationAdapter<HeadlessFilletOperation> = {
  type: 'FILLET',
  evidenceGateRules: FILLET_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    if (operation.mode === 'VARIABLE') {
      const specs = operation.variableSpecs ?? [];
      if (specs.length === 0) {
        return {
          ok: false,
          refs: [],
          outcomes: [],
          errorCode: 'TOPO_REF_MISSING',
          errorMessage: 'FILLET mode "VARIABLE" requires at least one entry in variableSpecs.',
        };
      }

      const refs: TopoSubShapeRef[] = [];
      const outcomes: SemanticResolveOutcome[] = [];

      for (let i = 0; i < specs.length; i += 1) {
        const target = specs[i].target;
        if (target.subType !== 'EDGE') {
          return {
            ok: false,
            refs: [],
            outcomes,
            errorCode: 'TOPO_REF_MISSING',
            errorMessage: `FILLET variableSpecs[${i}].target must have subType "EDGE", received "${target.subType}".`,
          };
        }

        const res = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [target]);
        outcomes.push(...res.outcomes);
        if (!res.ok) {
          return {
            ok: false,
            refs: [],
            outcomes,
            errorCode: res.errorCode,
            errorMessage: res.errorMessage,
          };
        }
        if (res.refs.length === 0) {
          return {
            ok: false,
            refs: [],
            outcomes,
            errorCode: 'TOPO_REF_MISSING',
            errorMessage: `FILLET variableSpecs[${i}].target resolved to zero edges.`,
          };
        }
        if (res.refs.length > 1) {
          return {
            ok: false,
            refs: [],
            outcomes,
            errorCode: 'TOPO_REF_AMBIGUOUS',
            errorMessage: `FILLET variableSpecs[${i}].target must resolve to exactly 1 edge (got ${res.refs.length}).`,
          };
        }
        refs.push(res.refs[0]);
      }

      return {
        ok: true,
        refs,
        outcomes,
      };
    }

    const targets = operation.targets ?? [];
    if (targets.length === 0) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'FILLET mode "CONSTANT" requires at least one selector in targets.',
      };
    }

    return resolveSemanticSelectors(oc, baseShape, baseFeatureId, targets);
  },

  preview({ oc, commandId, baseShape, operation, resolvedRefs, scope }) {
    const mode = operation.mode ?? 'CONSTANT';
    const effectiveRadius = getEffectiveFilletRadius(operation);
    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);

    let variableSpecs: VariableFilletEdgeSpec[] | undefined;
    if (mode === 'VARIABLE') {
      const opSpecs = operation.variableSpecs ?? [];
      if (opSpecs.length === 0 || resolvedRefs.length !== opSpecs.length) {
        return {
          ok: false,
          code: 'PRECHECK_FAILED',
          message: `FILLET VARIABLE requires matching resolved edge refs (specs=${opSpecs.length}, refs=${resolvedRefs.length}).`,
        };
      }
      variableSpecs = buildResolvedVariableSpecs(operation, resolvedRefs);
    }

    try {
      validateAndPrecheckFilletInput(oc, {
        baseShape: clonedBase,
        mode,
        radius: effectiveRadius,
        targetEdges: resolvedRefs,
        ...(variableSpecs ? { variableSpecs } : {}),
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
          mode,
          radius: effectiveRadius,
          targetEdges: resolvedRefs,
          ...(variableSpecs ? { variableSpecs } : {}),
          ...(operation.tangentPropagation !== undefined
            ? { tangentPropagation: operation.tangentPropagation }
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

  buildFeature({ commandId, baseFeatureId, operation, resolvedRefs }) {
    const featureId = operation.featureId ?? `fillet-${commandId}`;
    const mode = operation.mode ?? 'CONSTANT';
    const effectiveRadius = getEffectiveFilletRadius(operation);

    if (mode === 'VARIABLE') {
      const opSpecs = operation.variableSpecs ?? [];
      if (opSpecs.length === 0 || resolvedRefs.length !== opSpecs.length) {
        return {
          ok: false,
          code: 'PRECHECK_FAILED',
          message: `FILLET VARIABLE requires matching resolved edge refs (specs=${opSpecs.length}, refs=${resolvedRefs.length}).`,
        };
      }
    }

    const variableSpecs =
      mode === 'VARIABLE' ? buildResolvedVariableSpecs(operation, resolvedRefs) : undefined;

    const newFeature: FilletFeature = {
      id: featureId,
      name: operation.name ?? `Fillet_${featureId}`,
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: baseFeatureId,
      mode,
      radius: effectiveRadius,
      targetEdges: structuredClone(resolvedRefs),
      ...(variableSpecs ? { variableSpecs } : {}),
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
