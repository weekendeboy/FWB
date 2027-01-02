/**
 * Headless Geometry Transaction Pipeline — BOOLEAN 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/booleanAdapter.ts
 *
 * 支援多本體布林運算 FUSE / CUT / COMMON，重用既有 executeMultiBodyBooleanFeature 與 DAGEngine。
 * 支援透過 $ref 參照前步建構之特徵 ID。所有暫存與預覽 OCCT 形體納入呼叫端 OCCTScope 自動釋放。
 */

import { isSolidFeature, type BooleanFeature, type FeatureNode } from '../../../../types/features';
import type {
  HeadlessBooleanOperation,
  HeadlessErrorCode,
  HeadlessFeatureTargetRef,
} from '../../../../types/headless';
import { executeMultiBodyBooleanFeature } from '../../executors/scopedBooleanExecutor';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';

export const BOOLEAN_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function getBooleanFeatureId(commandId: string, op: HeadlessBooleanOperation): string {
  return op.featureId ?? `boolean-${commandId}`;
}

function resolveFeatureIdRef(
  ref: HeadlessFeatureTargetRef,
  label: string
): { ok: true; id: string } | { ok: false; code: HeadlessErrorCode; message: string } {
  if (typeof ref !== 'string') {
    return {
      ok: false,
      code: 'REF_RESOLUTION_ERROR',
      message: `${label} contains an unresolved $ref expression.`,
    };
  }
  const trimmed = ref.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'BOOLEAN_TARGET_NOT_FOUND',
      message: `${label} must be a non-empty feature ID.`,
    };
  }
  return { ok: true, id: trimmed };
}

function validateBooleanTargets(
  operation: HeadlessBooleanOperation,
  bodyFeatures?: readonly FeatureNode[]
):
  | { ok: true; targetId: string; toolIds: string[] }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const targetRes = resolveFeatureIdRef(
    operation.targetBodyFeatureId,
    'BOOLEAN.targetBodyFeatureId'
  );
  if (!targetRes.ok) return targetRes;

  if (!Array.isArray(operation.toolBodyFeatureIds) || operation.toolBodyFeatureIds.length === 0) {
    return {
      ok: false,
      code: 'BOOLEAN_TARGET_NOT_FOUND',
      message: 'BOOLEAN requires at least one toolBodyFeatureIds entry.',
    };
  }

  const toolIds: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < operation.toolBodyFeatureIds.length; i += 1) {
    const r = resolveFeatureIdRef(
      operation.toolBodyFeatureIds[i],
      `BOOLEAN.toolBodyFeatureIds[${i}]`
    );
    if (!r.ok) return r;
    if (r.id === targetRes.id) {
      return {
        ok: false,
        code: 'BOOLEAN_TARGET_NOT_FOUND',
        message: `BOOLEAN toolBodyFeatureIds[${i}] ("${r.id}") cannot be the same as targetBodyFeatureId.`,
      };
    }
    if (!seen.has(r.id)) {
      seen.add(r.id);
      toolIds.push(r.id);
    }
  }

  if (bodyFeatures && bodyFeatures.length > 0) {
    const byId = new Map(bodyFeatures.map((f) => [f.id, f]));
    const targetFeat = byId.get(targetRes.id);
    if (!targetFeat || targetFeat.isSuppressed || !isSolidFeature(targetFeat)) {
      return {
        ok: false,
        code: 'BOOLEAN_TARGET_NOT_FOUND',
        message: `BOOLEAN targetBodyFeatureId "${targetRes.id}" was not found as an active solid feature.`,
      };
    }
    for (const tid of toolIds) {
      const toolFeat = byId.get(tid);
      if (!toolFeat || toolFeat.isSuppressed || !isSolidFeature(toolFeat)) {
        return {
          ok: false,
          code: 'BOOLEAN_TARGET_NOT_FOUND',
          message: `BOOLEAN toolBodyFeatureId "${tid}" was not found as an active solid feature.`,
        };
      }
    }
  }

  return { ok: true, targetId: targetRes.id, toolIds };
}

export const booleanAdapter: HeadlessOperationAdapter<HeadlessBooleanOperation> = {
  type: 'BOOLEAN',
  requiresBaseSolid: true,
  evidenceGateRules: BOOLEAN_EVIDENCE_GATE_RULES,

  getValidationIntent() {
    return {
      expectedKind: 'MULTI_SOLID',
      expectedSolidCount: { min: 1 },
    };
  },

  resolveTargets({ operation, bodyFeatures }) {
    const checked = validateBooleanTargets(operation, bodyFeatures);
    if (!checked.ok) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: checked.code,
        errorMessage: checked.message,
      };
    }
    return { ok: true, refs: [], outcomes: [] };
  },

  preview({ oc, commandId, baseShape, operation, bodyFeatures, getFeatureShape, getFeatureTool, scope }) {
    const checked = validateBooleanTargets(operation, bodyFeatures);
    if (!checked.ok) return checked;

    const featureId = getBooleanFeatureId(commandId, operation);
    const bf: BooleanFeature = {
      id: featureId,
      name: operation.name ?? `Boolean_${featureId}`,
      type: 'BOOLEAN',
      isVisible: true,
      isSuppressed: false,
      operation: operation.operation,
      targetBodyFeatureId: checked.targetId,
      toolBodyFeatureIds: checked.toolIds,
      simplifyResult: true,
    };

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
    try {
      const resultSolid = executeMultiBodyBooleanFeature(
        oc,
        bf,
        clonedBase,
        [...(bodyFeatures ?? [])],
        (id) => getFeatureShape?.(id),
        (id) => getFeatureTool?.(id),
        scope
      );
      return {
        ok: true,
        shape: resultSolid,
      };
    } catch (err) {
      return {
        ok: false,
        code: 'BOOLEAN_KERNEL_FAILED',
        message: formatErrorMessage(err),
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, bodyFeatures }) {
    const checked = validateBooleanTargets(operation, bodyFeatures);
    if (!checked.ok) return checked;

    const featureId = getBooleanFeatureId(commandId, operation);
    const bf: BooleanFeature = {
      id: featureId,
      name: operation.name ?? `Boolean_${featureId}`,
      type: 'BOOLEAN',
      isVisible: true,
      isSuppressed: false,
      ...(baseFeatureId ? { parentFeatureId: baseFeatureId } : {}),
      operation: operation.operation,
      targetBodyFeatureId: checked.targetId,
      toolBodyFeatureIds: checked.toolIds,
      simplifyResult: true,
    };

    return {
      ok: true,
      featureId,
      feature: bf,
    };
  },
};
