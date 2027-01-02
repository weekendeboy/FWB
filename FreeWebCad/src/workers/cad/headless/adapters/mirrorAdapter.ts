/**
 * Headless Geometry Transaction Pipeline — MIRROR 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/mirrorAdapter.ts
 *
 * 支援依 DEFAULT_PLANE / DATUM_PLANE / FACE 鏡射整個實體或指定 sourceFeatureIds。
 * 嚴格維持既有 mergeSolids 語意不變（僅原樣透傳給 MirroredFeature 與 makeMirrored）。
 * 所有暫存與預覽 OCCT 形體納入呼叫端 OCCTScope 並於 finally 自動釋放。
 */

import { isSolidFeature, type FeatureNode, type MirroredFeature } from '../../../../types/features';
import type {
  HeadlessErrorCode,
  HeadlessMirrorOperation,
} from '../../../../types/headless';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import { OCCTScope } from '../../OCCTScope';
import { makeMirrored, type FeatureToolItem } from '../../operations/makeTransform';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  resolveHeadlessPlaneToDatumRef,
  resolveSingleTopoSelector,
} from './datumGeometryHelper';

export const MIRROR_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

function getMirrorFeatureId(commandId: string, op: HeadlessMirrorOperation): string {
  return op.featureId ?? `mirror-${commandId}`;
}

function resolveMirrorSourceIds(
  operation: HeadlessMirrorOperation,
  bodyFeatures?: readonly FeatureNode[]
): { ok: true; sourceIds: string[] } | { ok: false; code: HeadlessErrorCode; message: string } {
  if (!operation.sourceFeatureIds || operation.sourceFeatureIds.length === 0) {
    return { ok: true, sourceIds: [] };
  }
  const sourceIds: string[] = [];
  const seen = new Set<string>();
  const byId = bodyFeatures ? new Map(bodyFeatures.map((f) => [f.id, f])) : null;

  for (let i = 0; i < operation.sourceFeatureIds.length; i += 1) {
    const raw = operation.sourceFeatureIds[i];
    if (typeof raw !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `MIRROR.sourceFeatureIds[${i}] contains an unresolved $ref expression.`,
      };
    }
    const id = raw.trim();
    if (!id) {
      return {
        ok: false,
        code: 'MIRROR_PARAMS_INVALID',
        message: `MIRROR.sourceFeatureIds[${i}] must be a non-empty feature ID.`,
      };
    }
    if (byId) {
      const feat = byId.get(id);
      if (!feat || feat.isSuppressed || !isSolidFeature(feat)) {
        return {
          ok: false,
          code: 'FEATURE_NOT_FOUND',
          message: `MIRROR sourceFeatureIds[${i}] ("${id}") was not found as an active solid feature.`,
        };
      }
    }
    if (!seen.has(id)) {
      seen.add(id);
      sourceIds.push(id);
    }
  }
  return { ok: true, sourceIds };
}

export const mirrorAdapter: HeadlessOperationAdapter<HeadlessMirrorOperation> = {
  type: 'MIRROR',
  requiresBaseSolid: true,
  evidenceGateRules: MIRROR_EVIDENCE_GATE_RULES,

  getValidationIntent() {
    return {
      expectedKind: 'MULTI_SOLID',
      expectedSolidCount: { min: 1 },
    };
  },

  resolveTargets({ oc, baseShape, baseFeatureId, operation, bodyFeatures }) {
    if (operation.mirrorPlane.offset !== undefined && Math.abs(operation.mirrorPlane.offset) > 1e-12) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'MIRROR_PARAMS_INVALID',
        errorMessage: 'MIRROR.mirrorPlane does not support non-zero offset; create an offset DATUM_PLANE first.',
      };
    }
    const srcCheck = resolveMirrorSourceIds(operation, bodyFeatures);
    if (!srcCheck.ok) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: srcCheck.code,
        errorMessage: srcCheck.message,
      };
    }

    if (operation.mirrorPlane.kind !== 'FACE') {
      return { ok: true, refs: [], outcomes: [] };
    }

    const res = resolveSingleTopoSelector({
      oc,
      baseShape,
      baseFeatureId,
      selector: operation.mirrorPlane.selector,
      expectedSubType: 'FACE',
      label: 'MIRROR.mirrorPlane',
    });
    if (!res.ok) {
      return {
        ok: false,
        refs: [],
        outcomes: res.outcomes,
        errorCode: res.errorCode,
        errorMessage: res.errorMessage,
      };
    }
    return {
      ok: true,
      refs: [res.ref],
      outcomes: res.outcomes,
      namedRefs: { mirrorFace: res.ref },
    };
  },

  preview({
    oc,
    baseShape,
    operation,
    resolvedRefs,
    namedRefs,
    bodyFeatures,
    getFeatureTool,
    getFeatureShape,
    scope,
  }) {
    if (operation.mirrorPlane.offset !== undefined && Math.abs(operation.mirrorPlane.offset) > 1e-12) {
      return {
        ok: false,
        code: 'MIRROR_PARAMS_INVALID',
        message: 'MIRROR.mirrorPlane does not support non-zero offset; create an offset DATUM_PLANE first.',
      };
    }
    const srcCheck = resolveMirrorSourceIds(operation, bodyFeatures);
    if (!srcCheck.ok) return srcCheck;

    const ctx = buildDatumEvalContextFromFeatures({
      oc,
      bodyFeatures,
      baseShape,
      getFeatureShape,
      scope,
    });
    const planeRes = resolveHeadlessPlaneToDatumRef({
      spec: operation.mirrorPlane,
      ctx,
      resolvedFaceRef: namedRefs?.mirrorFace ?? resolvedRefs[0],
      label: 'MIRROR.mirrorPlane',
    });
    if (!planeRes.ok) return planeRes;

    const toolBodies: FeatureToolItem[] = [];
    for (const srcId of srcCheck.sourceIds) {
      const tool = getFeatureTool?.(srcId);
      if (tool && tool.shape && !tool.shape.IsNull()) {
        toolBodies.push(tool);
      } else {
        const s = getFeatureShape?.(srcId);
        if (s && !s.IsNull()) {
          toolBodies.push({ op: 'FUSE', shape: s });
        }
      }
    }

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
    try {
      const mirrored = makeMirrored(
        oc,
        {
          type: 'MIRRORED',
          baseShape: clonedBase,
          ...(toolBodies.length > 0 ? { toolBodies } : {}),
          mirrorPlaneOrigin: planeRes.plane.origin,
          mirrorPlaneNormal: planeRes.plane.normal,
          ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
        },
        scope
      );
      if (mirrored !== clonedBase) {
        scope.track(mirrored);
      }
      return {
        ok: true,
        shape: mirrored,
      };
    } catch (err) {
      return {
        ok: false,
        code: 'MIRROR_KERNEL_FAILED',
        message: formatErrorMessage(err),
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, resolvedRefs, namedRefs, oc, baseShape, bodyFeatures }) {
    if (operation.mirrorPlane.offset !== undefined && Math.abs(operation.mirrorPlane.offset) > 1e-12) {
      return {
        ok: false,
        code: 'MIRROR_PARAMS_INVALID',
        message: 'MIRROR.mirrorPlane does not support non-zero offset; create an offset DATUM_PLANE first.',
      };
    }
    const srcCheck = resolveMirrorSourceIds(operation, bodyFeatures);
    if (!srcCheck.ok) return srcCheck;

    let mirrorPlaneRef: string | TopoSubShapeRef;
    if (operation.mirrorPlane.kind === 'DEFAULT_PLANE') {
      mirrorPlaneRef = operation.mirrorPlane.planeId;
    } else if (operation.mirrorPlane.kind === 'DATUM_PLANE') {
      if (typeof operation.mirrorPlane.planeId !== 'string') {
        return {
          ok: false,
          code: 'REF_RESOLUTION_ERROR',
          message: 'MIRROR.mirrorPlane.planeId contains an unresolved $ref expression.',
        };
      }
      if (oc) {
        const localScope = new OCCTScope();
        try {
          const ctx = buildDatumEvalContextFromFeatures({
            oc,
            bodyFeatures,
            baseShape: baseShape ?? null,
            scope: localScope,
          });
          const planeRes = resolveHeadlessPlaneToDatumRef({
            spec: operation.mirrorPlane,
            ctx,
            label: 'MIRROR.mirrorPlane',
          });
          if (!planeRes.ok) return planeRes;
        } finally {
          localScope.dispose();
        }
      }
      mirrorPlaneRef = operation.mirrorPlane.planeId;
    } else {
      const faceRef = namedRefs?.mirrorFace ?? resolvedRefs[0];
      if (!faceRef) {
        return {
          ok: false,
          code: 'TOPO_REF_MISSING',
          message: 'MIRROR.mirrorPlane FACE selector was not resolved to a valid face reference.',
        };
      }
      mirrorPlaneRef = structuredClone(faceRef);
    }

    const featureId = getMirrorFeatureId(commandId, operation);
    const feature: MirroredFeature = {
      id: featureId,
      name: operation.name ?? `Mirror_${featureId}`,
      type: 'MIRRORED',
      isVisible: true,
      isSuppressed: false,
      ...(baseFeatureId ? { parentFeatureId: baseFeatureId } : {}),
      sourceFeatureIds: srcCheck.sourceIds,
      mirrorPlaneRef,
      ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
    };

    return {
      ok: true,
      featureId,
      feature,
    };
  },
};
