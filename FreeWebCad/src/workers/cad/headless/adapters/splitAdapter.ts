/**
 * Headless Geometry Transaction Pipeline — SPLIT 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/splitAdapter.ts
 *
 * 支援 SPLIT / SLICE_APART / BOOLEAN_FRAGMENTS 三種分割模式，
 * 切割工具支援 DEFAULT_PLANE / DATUM_PLANE / FACE / SKETCH。
 * 重用既有 executeSplitBodyFeature 與 DAGEngine，回傳結構化碎片資訊（chunks / keptBodyCount / allChunkCount）。
 * 所有暫存與預覽 OCCT 形體皆納入呼叫端 OCCTScope 並於 finally 自動釋放。
 */

import {
  isSolidFeature,
  type DatumPlaneFeature,
  type FeatureNode,
  type SketchFeature,
  type SplitBodyFeature,
  type SplitBodyMode,
  type SplitBodyToolRef,
} from '../../../../types/features';
import type {
  HeadlessErrorCode,
  HeadlessSplitOperation,
  SemanticResolveOutcome,
} from '../../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type { SketchPlaneDefinition } from '../../../../types/sketch';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import { computeOffsetDatumPlane } from '../../../../utils/datumPlanes';
import { datumPlaneFeatureToSketchPlane } from '../../dagMeshAndHistoryHelpers';
import { executeSplitBodyFeature } from '../../executors/scopedPatternAndSplitExecutor';
import { OCCTScope } from '../../OCCTScope';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { buildHeadlessSketchFeature } from '../sketchProfileBuilder';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  resolveHeadlessPlaneToDatumRef,
  resolveSingleTopoSelector,
} from './datumGeometryHelper';

export const SPLIT_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
  allowSharedSolidBoundaryEdges: true,
};

function getSplitFeatureId(commandId: string, op: HeadlessSplitOperation): string {
  return op.featureId ?? `split-${commandId}`;
}

function resolveTargetSolidIds(
  operation: HeadlessSplitOperation,
  bodyFeatures?: readonly FeatureNode[]
): { ok: true; ids?: string[] } | { ok: false; code: HeadlessErrorCode; message: string } {
  if (!operation.targetSolidFeatureIds || operation.targetSolidFeatureIds.length === 0) {
    return { ok: true };
  }
  const byId = bodyFeatures ? new Map(bodyFeatures.map((f) => [f.id, f])) : null;
  const ids: string[] = [];
  for (let i = 0; i < operation.targetSolidFeatureIds.length; i += 1) {
    const raw = operation.targetSolidFeatureIds[i];
    if (typeof raw !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `SPLIT.targetSolidFeatureIds[${i}] contains an unresolved $ref expression.`,
      };
    }
    const id = raw.trim();
    if (!id) {
      return {
        ok: false,
        code: 'SPLIT_TOOLS_INVALID',
        message: `SPLIT.targetSolidFeatureIds[${i}] must be a non-empty feature ID.`,
      };
    }
    if (byId) {
      const feat = byId.get(id);
      if (!feat || feat.isSuppressed || !isSolidFeature(feat)) {
        return {
          ok: false,
          code: 'FEATURE_NOT_FOUND',
          message: `SPLIT targetSolidFeatureIds[${i}] ("${id}") was not found as an active solid feature.`,
        };
      }
    }
    if (!ids.includes(id)) ids.push(id);
  }
  return { ok: true, ids };
}

function buildSplitToolsAndFeatures(params: {
  oc: OpenCascadeInstance;
  featureId: string;
  baseFeatureId: string;
  baseShape: TopoDS_Shape;
  operation: HeadlessSplitOperation;
  namedRefs?: Record<string, TopoSubShapeRef>;
  bodyFeatures?: readonly FeatureNode[];
  getFeatureShape?: (id: string) => TopoDS_Shape | undefined;
  scope: OCCTScope;
}):
  | {
      ok: true;
      helperFeatures: FeatureNode[];
      splitFeature: SplitBodyFeature;
      evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
      evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
    }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const {
    oc,
    featureId,
    baseFeatureId,
    baseShape,
    operation,
    namedRefs,
    bodyFeatures,
    getFeatureShape,
    scope,
  } = params;

  if (!Array.isArray(operation.tools) || operation.tools.length === 0) {
    return {
      ok: false,
      code: 'SPLIT_TOOLS_INVALID',
      message: 'SPLIT requires at least one cutting tool in tools.',
    };
  }

  if (operation.keptBodyIndices !== undefined) {
    if (operation.keptBodyIndices.length === 0) {
      return {
        ok: false,
        code: 'SPLIT_TOOLS_INVALID',
        message: 'SPLIT keptBodyIndices must be non-empty when provided.',
      };
    }
    for (let i = 0; i < operation.keptBodyIndices.length; i += 1) {
      const idx = operation.keptBodyIndices[i];
      if (!Number.isInteger(idx) || idx < 0) {
        return {
          ok: false,
          code: 'SPLIT_TOOLS_INVALID',
          message: `SPLIT keptBodyIndices[${i}] must be a non-negative integer (got ${String(idx)}).`,
        };
      }
    }
  }

  const targetsRes = resolveTargetSolidIds(operation, bodyFeatures);
  if (!targetsRes.ok) return targetsRes;

  const ctx = buildDatumEvalContextFromFeatures({
    oc,
    bodyFeatures,
    baseShape,
    getFeatureShape,
    scope,
  });

  const helperFeatures: FeatureNode[] = [];
  const toolRefs: SplitBodyToolRef[] = [];

  for (let i = 0; i < operation.tools.length; i += 1) {
    const tool = operation.tools[i];
    const toolId = `${featureId}-tool-${i + 1}`;

    if (tool.kind === 'DEFAULT_PLANE' || tool.kind === 'DATUM_PLANE') {
      const resolved = resolveHeadlessPlaneToDatumRef({
        spec: tool,
        ctx,
        label: `SPLIT.tools[${i}]`,
      });
      if (!resolved.ok) {
        return {
          ok: false,
          code:
            resolved.code === 'DATUM_PARAMS_INVALID' ? 'SPLIT_TOOLS_INVALID' : resolved.code,
          message: resolved.message,
        };
      }

      if (resolved.hasAttachment) {
        const baseRefId = resolved.refId!;
        const basePlane = ctx.evaluatedDatumPlanes.get(baseRefId)!;
        const off = tool.offset ?? 0;
        const rev = tool.reversed ?? false;
        const computed = computeOffsetDatumPlane(
          basePlane.origin,
          basePlane.normal,
          off,
          rev,
          basePlane.xDir
        );
        const helperPlaneId = `${featureId}-plane-${i + 1}`;
        const helperPlane: DatumPlaneFeature = {
          id: helperPlaneId,
          name: `SplitPlane_${featureId}_${i + 1}`,
          type: 'DATUM_PLANE',
          isVisible: false,
          isSuppressed: false,
          placement: {
            position: { ...computed.position },
            rotation: { ...computed.rotation },
          },
          referenceMode: 'OFFSET',
          referencePlaneId: baseRefId,
          offsetDistance: off,
          ...(rev ? { isReversed: true } : {}),
        };
        helperFeatures.push(helperPlane);
        ctx.evaluatedDatumPlanes.set(helperPlaneId, datumPlaneFeatureToSketchPlane(helperPlane));
        toolRefs.push({
          id: toolId,
          toolType: 'DATUM_PLANE',
          featureId: helperPlaneId,
        });
      } else {
        toolRefs.push({
          id: toolId,
          toolType: 'DATUM_PLANE',
          featureId: resolved.refId!,
        });
      }
    } else if (tool.kind === 'FACE') {
      const faceRef = namedRefs?.[`toolFace_${i}`];
      if (!faceRef) {
        return {
          ok: false,
          code: 'TOPO_REF_MISSING',
          message: `SPLIT.tools[${i}] FACE selector was not resolved.`,
        };
      }
      toolRefs.push({
        id: toolId,
        toolType: 'FACE',
        featureId: faceRef.sourceFeatureId ?? baseFeatureId,
        subShapeRef: structuredClone(faceRef),
      });
    } else {
      // SKETCH
      const sketchId = `${featureId}-sketch-${i + 1}`;
      const sketchRes = buildHeadlessSketchFeature({
        sketchId,
        name: `SplitSketch_${featureId}_${i + 1}`,
        planeSpec: tool.plane,
        profile: tool.profile,
        baseFeatureId: baseFeatureId || undefined,
        oc,
        baseShape,
        supportFaceRef: namedRefs?.[`toolSketchFace_${i}`],
        bodyFeatures,
        scope,
      });
      if (!sketchRes.ok) {
        return {
          ok: false,
          code: sketchRes.code === 'PRECHECK_FAILED' ? 'SPLIT_TOOLS_INVALID' : sketchRes.code,
          message: `SPLIT.tools[${i}]: ${sketchRes.message}`,
        };
      }
      const skFeat: SketchFeature = sketchRes.feature;
      helperFeatures.push(skFeat);
      const sketchPlanesMap =
        ctx.evaluatedSketchPlanes ?? new Map<string, SketchPlaneDefinition>();
      ctx.evaluatedSketchPlanes = sketchPlanesMap;
      sketchPlanesMap.set(skFeat.id, skFeat.plane);
      toolRefs.push({
        id: toolId,
        toolType: 'SKETCH',
        featureId: skFeat.id,
      });
    }
  }

  const mode: SplitBodyMode = operation.mode ?? 'SPLIT';
  const splitFeature: SplitBodyFeature = {
    id: featureId,
    name: operation.name ?? `Split_${featureId}`,
    type: 'SPLIT_BODY',
    isVisible: true,
    isSuppressed: false,
    ...(baseFeatureId ? { parentFeatureId: baseFeatureId } : {}),
    mode,
    ...(targetsRes.ids ? { targetSolidFeatureIds: targetsRes.ids } : {}),
    tools: toolRefs,
    ...(operation.keptBodyIndices ? { keptBodyIndices: [...operation.keptBodyIndices] } : {}),
    consumeCuttingSurfaces: operation.consumeCutBodies ?? true,
    autoExtendTools: true,
  };

  return {
    ok: true,
    helperFeatures,
    splitFeature,
    evaluatedDatumPlanes: ctx.evaluatedDatumPlanes,
    evaluatedSketchPlanes: ctx.evaluatedSketchPlanes ?? new Map<string, SketchPlaneDefinition>(),
  };
}

export const splitAdapter: HeadlessOperationAdapter<HeadlessSplitOperation> = {
  type: 'SPLIT',
  requiresBaseSolid: true,
  evidenceGateRules: SPLIT_EVIDENCE_GATE_RULES,

  getValidationIntent(operation) {
    const mode = operation.mode ?? 'SPLIT';
    if (mode === 'BOOLEAN_FRAGMENTS') {
      return {
        expectedKind: 'MULTI_SOLID',
        expectedSolidCount: { min: 1 },
        forbidCrossSolidContact: false,
      };
    }
    if (mode === 'SLICE_APART' || !operation.keptBodyIndices || operation.keptBodyIndices.length !== 1) {
      return {
        expectedKind: 'MULTI_SOLID',
        expectedSolidCount: { min: 1 },
        forbidCrossSolidContact: false,
      };
    }
    return {
      expectedKind: 'SOLID',
      expectedSolidCount: 1,
    };
  },

  resolveTargets({ oc, baseShape, baseFeatureId, operation, bodyFeatures }) {
    const targetsRes = resolveTargetSolidIds(operation, bodyFeatures);
    if (!targetsRes.ok) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: targetsRes.code,
        errorMessage: targetsRes.message,
      };
    }

    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    const namedRefs: Record<string, TopoSubShapeRef> = {};

    for (let i = 0; i < operation.tools.length; i += 1) {
      const tool = operation.tools[i];
      if (tool.kind === 'FACE') {
        const res = resolveSingleTopoSelector({
          oc,
          baseShape,
          baseFeatureId,
          selector: tool.selector,
          expectedSubType: 'FACE',
          label: `SPLIT.tools[${i}]`,
        });
        outcomes.push(...res.outcomes);
        if (!res.ok) {
          return { ok: false, refs, outcomes, errorCode: res.errorCode, errorMessage: res.errorMessage };
        }
        refs.push(res.ref);
        namedRefs[`toolFace_${i}`] = res.ref;
      } else if (tool.kind === 'SKETCH' && tool.plane.kind === 'FACE') {
        const res = resolveSingleTopoSelector({
          oc,
          baseShape,
          baseFeatureId,
          selector: tool.plane.selector,
          expectedSubType: 'FACE',
          label: `SPLIT.tools[${i}].plane`,
        });
        outcomes.push(...res.outcomes);
        if (!res.ok) {
          return { ok: false, refs, outcomes, errorCode: res.errorCode, errorMessage: res.errorMessage };
        }
        refs.push(res.ref);
        namedRefs[`toolSketchFace_${i}`] = res.ref;
      }
    }

    return {
      ok: true,
      refs,
      outcomes,
      ...(Object.keys(namedRefs).length > 0 ? { namedRefs } : {}),
    };
  },

  preview({
    oc,
    commandId,
    baseShape,
    operation,
    namedRefs,
    bodyFeatures,
    getFeatureShape,
    getFeatureTool,
    scope,
  }) {
    const featureId = getSplitFeatureId(commandId, operation);
    const built = buildSplitToolsAndFeatures({
      oc,
      featureId,
      baseFeatureId: '',
      baseShape,
      operation,
      namedRefs,
      bodyFeatures,
      getFeatureShape,
      scope,
    });
    if (!built.ok) return built;

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
    try {
      const splitExec = executeSplitBodyFeature(
        oc,
        built.splitFeature,
        clonedBase,
        [...(bodyFeatures ?? []), ...built.helperFeatures, built.splitFeature],
        built.evaluatedSketchPlanes,
        built.evaluatedDatumPlanes,
        (id) => getFeatureShape?.(id),
        (id) => getFeatureTool?.(id),
        scope
      );
      scope.track(splitExec.shape);
      return {
        ok: true,
        shape: splitExec.shape,
        data: {
          featureId,
          mode: built.splitFeature.mode,
          allChunkCount: splitExec.allChunkCount,
          keptBodyCount: splitExec.keptBodyCount,
          chunks: splitExec.chunks,
        },
      };
    } catch (err) {
      return {
        ok: false,
        code: 'SPLIT_KERNEL_FAILED',
        message: formatErrorMessage(err),
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    if (!oc || !baseShape || baseShape.IsNull()) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: 'SPLIT buildFeature requires an OpenCASCADE instance and base solid shape.',
      };
    }
    const localScope = new OCCTScope();
    try {
      const featureId = getSplitFeatureId(commandId, operation);
      const built = buildSplitToolsAndFeatures({
        oc,
        featureId,
        baseFeatureId,
        baseShape,
        operation,
        namedRefs,
        bodyFeatures,
        scope: localScope,
      });
      if (!built.ok) return built;

      const allEmitted: FeatureNode[] = [...built.helperFeatures, built.splitFeature];
      return {
        ok: true,
        featureId,
        features: allEmitted,
      };
    } finally {
      localScope.dispose();
    }
  },

  extractCommitData({ featureId, bodyFeatures }) {
    const feat = bodyFeatures.find(
      (f): f is SplitBodyFeature => f.type === 'SPLIT_BODY' && f.id === featureId
    );
    if (!feat) return undefined;
    const chunks = feat.chunkMetadata ?? [];
    return {
      featureId,
      mode: feat.mode,
      allChunkCount: chunks.length,
      keptBodyCount: feat.resultBodyCount ?? chunks.length,
      chunks,
    };
  },
};
