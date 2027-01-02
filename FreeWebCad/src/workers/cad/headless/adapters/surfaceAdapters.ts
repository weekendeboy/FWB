/**
 * Headless Geometry Transaction Pipeline — Batch 6 曲面操作配接器集
 * File: FreeWebCad/src/workers/cad/headless/adapters/surfaceAdapters.ts
 *
 * 封裝 8 項既有 OCCT 曲面核心操作（不重寫既有幾何引擎）：
 *   1. SURFACE_EXTRUDE  (makeSurfaceExtrude)
 *   2. SURFACE_REVOLVE  (makeSurfaceRevolve)
 *   3. SURFACE_SWEEP    (executeSurfaceFeatureShape -> makeSurfaceSweep)
 *   4. SURFACE_LOFT     (executeSurfaceFeatureShape -> makeLoft / makeGuidedTangentLoft)
 *   5. SURFACE_FILL     (executeSurfaceFeatureShape -> makeSurfaceFill)
 *   6. SURFACE_SEW      (sewSurfaces — tryFormSolid: true 時動態產出實體並走完整 Evidence Gate)
 *   7. SURFACE_TRIM     (executeSurfaceFeatureShape -> trimSurface)
 *   8. SURFACE_OFFSET   (makeSurfaceOffset)
 *
 * 所有暫存與預覽 OCCT 形體一律納入呼叫端 OCCTScope 並於 finally 自動逆序釋放。
 */

import type {
  DatumPlaneFeature,
  FeatureNode,
  SketchFeature,
  SurfaceBodyFeature,
  SurfaceExtrudeFeature,
  SurfaceFillBoundaryEdge,
  SurfaceFillFeature,
  SurfaceLoftFeature,
  SurfaceLoftSectionRef,
  SurfaceOffsetFeature,
  SurfaceRevolveFeature,
  SurfaceSewFeature,
  SurfaceSweepFeature,
  SurfaceTrimFeature,
} from '../../../../types/features';
import type {
  HeadlessErrorCode,
  HeadlessOperation,
  HeadlessSurfaceExtrudeOperation,
  HeadlessSurfaceFillOperation,
  HeadlessSurfaceLoftOperation,
  HeadlessSurfaceOffsetOperation,
  HeadlessSurfaceRevolveOperation,
  HeadlessSurfaceSewOperation,
  HeadlessSurfaceSweepOperation,
  HeadlessSurfaceTrimOperation,
  SemanticResolveOutcome,
} from '../../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type { SketchPlaneDefinition } from '../../../../types/sketch';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import { computeOffsetDatumPlane } from '../../../../utils/datumPlanes';
import { datumPlaneFeatureToSketchPlane } from '../../dagMeshAndHistoryHelpers';
import { executeSurfaceFeatureShape } from '../../executors/surfaceEditDispatchExecutor';
import type { FeatureExecutionContext } from '../../executors/executorTypes';
import { OCCTScope } from '../../OCCTScope';
import {
  makeSurfaceExtrude,
  makeSurfaceRevolve,
} from '../../operations/makeSurface';
import { sewSurfaces } from '../../operations/makeSurfaceOps';
import type { ShapeRegistry } from '../../ShapeRegistry';
import { extractBRepEvidence } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { buildHeadlessSketchFeature } from '../sketchProfileBuilder';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  resolveHeadlessPlaneToDatumRef,
  resolveSingleTopoSelector,
} from './datumGeometryHelper';
import { applyLoftSectionTransform } from './loftAdapter';
import { attachRevolveAxisToSketch, validateRevolveAngle } from './revolveAdapter';

function cleanNum(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Object.is(v, -0) ? 0 : Number(v.toFixed(6));
}

function summarizeSurfaceShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  opType: HeadlessOperation['type'],
  featureId: string
): Record<string, unknown> {
  const ev = extractBRepEvidence(oc, shape, {
    operationType: opType,
  });
  return {
    featureId,
    kind: opType,
    isValid: Boolean(ev.valid ?? ev.passed),
    solidCount: ev.solidCount ?? ev.after.solidCount,
    shellCount: ev.shellCount ?? ev.after.shellCount,
    faceCount: ev.faceCount ?? ev.after.faceCount,
    edgeCount: ev.edgeCount ?? ev.after.edgeCount,
    vertexCount: ev.vertexCount ?? ev.after.vertexCount,
    volume: cleanNum(ev.volume ?? ev.after.volume),
    surfaceArea: cleanNum(ev.surfaceArea ?? ev.after.surfaceArea),
    watertight: ev.after.watertight ?? ev.after.isClosed ?? false,
    freeEdgeCount: ev.after.freeEdgeCount ?? ev.edgeSummary?.openEdges ?? 0,
    boundingBox: ev.boundingBox ?? ev.after.boundingBox,
    surfaceTypeCounts: ev.surfaceTypeCounts ?? ev.after.surfaceTypeCounts ?? {},
  };
}

/**
 * 唯讀代理 ShapeRegistry：絕不對外部快取形體呼叫 .delete()，
 * 僅覆寫本次預覽新增之暫存項目（由 OCCTScope 管理生命週期）。
 */
function createReadThroughShapeRegistry(
  getFeatureShape?: (id: string) => TopoDS_Shape | undefined
): ShapeRegistry {
  const local = new Map<string, TopoDS_Shape>();
  const proxy = {
    get: (id: string) => local.get(id) ?? getFeatureShape?.(id),
    set: (id: string, shape: TopoDS_Shape) => {
      local.set(id, shape);
    },
    has: (id: string) => local.has(id) || Boolean(getFeatureShape?.(id)),
    delete: (id: string) => {
      local.delete(id);
    },
  };
  return proxy as unknown as ShapeRegistry;
}

function makeSurfaceExecCtx(params: {
  oc: OpenCascadeInstance;
  feat: FeatureNode;
  allFeatures: FeatureNode[];
  baseShape: TopoDS_Shape | null;
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  getFeatureShape?: (id: string) => TopoDS_Shape | undefined;
  scope: OCCTScope;
}): FeatureExecutionContext {
  const shapeRegistry = createReadThroughShapeRegistry(params.getFeatureShape);
  return {
    oc: params.oc,
    feat: params.feat,
    allFeatures: params.allFeatures,
    currentSolid: params.baseShape && !params.baseShape.IsNull() ? params.baseShape : undefined,
    evaluatedSketchPlanes: params.evaluatedSketchPlanes,
    evaluatedDatumPlanes: params.evaluatedDatumPlanes,
    evaluatedDatumLines: new Map(),
    evaluatedDatumPoints: new Map(),
    evaluatedCoordSystems: new Map(),
    shapeRegistry,
    getFeatureTool: () => undefined,
    setFeatureTool: () => undefined,
    scope: params.scope,
  };
}

function buildCommitExtractor(opType: HeadlessOperation['type']) {
  return ({
    oc,
    featureId,
    getFeatureShape,
  }: {
    oc: OpenCascadeInstance;
    featureId: string;
    getFeatureShape: (id: string) => TopoDS_Shape | undefined;
  }): Record<string, unknown> | undefined => {
    const shape = getFeatureShape(featureId);
    if (!shape || shape.IsNull()) return undefined;
    return summarizeSurfaceShape(oc, shape, opType, featureId);
  };
}

function resolveOptionalStringRef(
  raw: string | { $ref: string },
  label: string
): { ok: true; id: string } | { ok: false; code: HeadlessErrorCode; message: string } {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      code: 'REF_RESOLUTION_ERROR',
      message: `${label} contains an unresolved $ref expression.`,
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      code: 'SURFACE_PARAMS_INVALID',
      message: `${label} must be a non-empty feature ID.`,
    };
  }
  return { ok: true, id: trimmed };
}

function findActiveFeatureShape(params: {
  id: string;
  bodyFeatures?: readonly FeatureNode[];
  getFeatureShape?: (id: string) => TopoDS_Shape | undefined;
  label: string;
}): { ok: true; shape: TopoDS_Shape; feature?: FeatureNode } | { ok: false; code: HeadlessErrorCode; message: string } {
  const { id, bodyFeatures, getFeatureShape, label } = params;
  const feat = bodyFeatures?.find((f) => f.id === id);
  if (bodyFeatures && (!feat || feat.isSuppressed)) {
    return {
      ok: false,
      code: 'SURFACE_NOT_FOUND',
      message: `${label} feature "${id}" was not found or is suppressed.`,
    };
  }
  const shape = getFeatureShape?.(id);
  if (!shape || shape.IsNull()) {
    return {
      ok: false,
      code: 'SURFACE_NOT_FOUND',
      message: `${label} feature "${id}" has no valid shape in ShapeRegistry.`,
    };
  }
  return { ok: true, shape, feature: feat };
}

function checkNonZeroShape(shape: TopoDS_Shape | undefined): shape is TopoDS_Shape {
  return Boolean(shape && !shape.IsNull());
}

// =============================================================================
// 1. SURFACE_EXTRUDE
// =============================================================================

export const surfaceExtrudeAdapter: HeadlessOperationAdapter<
  HeadlessSurfaceExtrudeOperation,
  TopoDS_Shape | null
> = {
  type: 'SURFACE_EXTRUDE',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    if (!operation.plane || operation.plane.kind !== 'FACE') {
      return { ok: true, refs: [], outcomes: [] };
    }
    const res = resolveSingleTopoSelector({
      oc,
      baseShape,
      baseFeatureId,
      selector: operation.plane.selector,
      expectedSubType: 'FACE',
      label: 'SURFACE_EXTRUDE.plane',
    });
    if (!res.ok) {
      return { ok: false, refs: [], outcomes: res.outcomes, errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    return { ok: true, refs: [res.ref], outcomes: res.outcomes, namedRefs: { supportFace: res.ref } };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, scope }) {
    const featureId = operation.featureId ?? `surf-extrude-${commandId}`;
    const sketchId = operation.sketchId ?? `sketch-${featureId}`;
    const skRes = buildHeadlessSketchFeature({
      sketchId,
      name: `${operation.name ?? featureId}_Sketch`,
      planeSpec: operation.plane ?? { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
      profile: operation.profile,
      oc,
      baseShape,
      supportFaceRef: namedRefs?.supportFace,
      bodyFeatures,
      scope,
    });
    if (!skRes.ok) {
      return {
        ok: false,
        code: skRes.code === 'PRECHECK_FAILED' ? 'SURFACE_PARAMS_INVALID' : skRes.code,
        message: skRes.message,
      };
    }
    try {
      const shape = makeSurfaceExtrude(
        oc,
        {
          entities: skRes.feature.entities,
          plane: skRes.feature.plane,
          depth: operation.depth,
          depth2: operation.depth2,
          isSymmetric: operation.isSymmetric,
          isReversed: operation.isReversed,
        },
        scope
      );
      if (!checkNonZeroShape(shape)) {
        return {
          ok: false,
          code: 'SURFACE_KERNEL_FAILED',
          message: 'SURFACE_EXTRUDE produced an empty shape.',
        };
      }
      return {
        ok: true,
        shape: null,
        data: summarizeSurfaceShape(oc, shape, 'SURFACE_EXTRUDE', featureId),
      };
    } catch (err) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: formatErrorMessage(err) };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    const localScope = new OCCTScope();
    try {
      const featureId = operation.featureId ?? `surf-extrude-${commandId}`;
      const sketchId = operation.sketchId ?? `sketch-${featureId}`;
      const skRes = buildHeadlessSketchFeature({
        sketchId,
        name: `${operation.name ?? featureId}_Sketch`,
        planeSpec: operation.plane ?? { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        profile: operation.profile,
        baseFeatureId: baseFeatureId || undefined,
        oc,
        baseShape: baseShape ?? null,
        supportFaceRef: namedRefs?.supportFace,
        bodyFeatures,
        scope: localScope,
      });
      if (!skRes.ok) {
        return {
          ok: false,
          code: skRes.code === 'PRECHECK_FAILED' ? 'SURFACE_PARAMS_INVALID' : skRes.code,
          message: skRes.message,
        };
      }
      const feat: SurfaceExtrudeFeature = {
        id: featureId,
        name: operation.name ?? `SurfaceExtrude_${featureId}`,
        type: 'SURFACE_EXTRUDE',
        isVisible: true,
        isSuppressed: false,
        sketchId,
        depth: operation.depth,
        ...(operation.depth2 !== undefined ? { depth2: operation.depth2 } : {}),
        ...(operation.isSymmetric !== undefined ? { isSymmetric: operation.isSymmetric } : {}),
        ...(operation.isReversed !== undefined ? { isReversed: operation.isReversed } : {}),
        ...(operation.draftAngle !== undefined ? { draftAngle: operation.draftAngle } : {}),
      };
      return { ok: true, featureId, features: [skRes.feature, feat] };
    } finally {
      localScope.dispose();
    }
  },

  extractCommitData: buildCommitExtractor('SURFACE_EXTRUDE'),
};

// =============================================================================
// 2. SURFACE_REVOLVE
// =============================================================================

export const surfaceRevolveAdapter: HeadlessOperationAdapter<
  HeadlessSurfaceRevolveOperation,
  TopoDS_Shape | null
> = {
  type: 'SURFACE_REVOLVE',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    if (!operation.plane || operation.plane.kind !== 'FACE') {
      return { ok: true, refs: [], outcomes: [] };
    }
    const res = resolveSingleTopoSelector({
      oc,
      baseShape,
      baseFeatureId,
      selector: operation.plane.selector,
      expectedSubType: 'FACE',
      label: 'SURFACE_REVOLVE.plane',
    });
    if (!res.ok) {
      return { ok: false, refs: [], outcomes: res.outcomes, errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    return { ok: true, refs: [res.ref], outcomes: res.outcomes, namedRefs: { supportFace: res.ref } };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, scope }) {
    const angleErr = validateRevolveAngle(operation.angle, 'SURFACE_REVOLVE');
    if (angleErr) {
      return { ok: false, code: 'SURFACE_PARAMS_INVALID', message: angleErr };
    }
    const featureId = operation.featureId ?? `surf-revolve-${commandId}`;
    const sketchId = operation.sketchId ?? `sketch-${featureId}`;
    const skRes = buildHeadlessSketchFeature({
      sketchId,
      name: `${operation.name ?? featureId}_Sketch`,
      planeSpec: operation.plane ?? { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
      profile: operation.profile,
      oc,
      baseShape,
      supportFaceRef: namedRefs?.supportFace,
      bodyFeatures,
      scope,
    });
    if (!skRes.ok) {
      return {
        ok: false,
        code: skRes.code === 'PRECHECK_FAILED' ? 'SURFACE_PARAMS_INVALID' : skRes.code,
        message: skRes.message,
      };
    }
    const axisRes = attachRevolveAxisToSketch(skRes.feature, operation.axis, 'SURFACE_REVOLVE');
    if (!axisRes.ok) {
      return { ok: false, code: 'SURFACE_PARAMS_INVALID', message: axisRes.message };
    }
    try {
      const shape = makeSurfaceRevolve(
        oc,
        {
          entities: axisRes.sketchFeature.entities,
          plane: axisRes.sketchFeature.plane,
          axisRef: axisRes.axisRef,
          angle: operation.angle ?? 360,
          isReversed: operation.isReversed,
          baseShape: baseShape && !baseShape.IsNull() ? baseShape : undefined,
        },
        scope
      );
      if (!checkNonZeroShape(shape)) {
        return {
          ok: false,
          code: 'SURFACE_KERNEL_FAILED',
          message: 'SURFACE_REVOLVE produced an empty shape.',
        };
      }
      return {
        ok: true,
        shape: null,
        data: summarizeSurfaceShape(oc, shape, 'SURFACE_REVOLVE', featureId),
      };
    } catch (err) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: formatErrorMessage(err) };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    const angleErr = validateRevolveAngle(operation.angle, 'SURFACE_REVOLVE');
    if (angleErr) {
      return { ok: false, code: 'SURFACE_PARAMS_INVALID', message: angleErr };
    }
    const localScope = new OCCTScope();
    try {
      const featureId = operation.featureId ?? `surf-revolve-${commandId}`;
      const sketchId = operation.sketchId ?? `sketch-${featureId}`;
      const skRes = buildHeadlessSketchFeature({
        sketchId,
        name: `${operation.name ?? featureId}_Sketch`,
        planeSpec: operation.plane ?? { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: operation.profile,
        baseFeatureId: baseFeatureId || undefined,
        oc,
        baseShape: baseShape ?? null,
        supportFaceRef: namedRefs?.supportFace,
        bodyFeatures,
        scope: localScope,
      });
      if (!skRes.ok) {
        return {
          ok: false,
          code: skRes.code === 'PRECHECK_FAILED' ? 'SURFACE_PARAMS_INVALID' : skRes.code,
          message: skRes.message,
        };
      }
      const axisRes = attachRevolveAxisToSketch(skRes.feature, operation.axis, 'SURFACE_REVOLVE');
      if (!axisRes.ok) {
        return { ok: false, code: 'SURFACE_PARAMS_INVALID', message: axisRes.message };
      }
      const feat: SurfaceRevolveFeature = {
        id: featureId,
        name: operation.name ?? `SurfaceRevolve_${featureId}`,
        type: 'SURFACE_REVOLVE',
        isVisible: true,
        isSuppressed: false,
        sketchId,
        axisRef: axisRes.axisRef,
        angle: operation.angle ?? 360,
        ...(operation.isReversed !== undefined ? { isReversed: operation.isReversed } : {}),
      };
      return { ok: true, featureId, features: [axisRes.sketchFeature, feat] };
    } finally {
      localScope.dispose();
    }
  },

  extractCommitData: buildCommitExtractor('SURFACE_REVOLVE'),
};

// =============================================================================
// 3. SURFACE_SWEEP
// =============================================================================

function buildSurfaceSweepFeatures(params: {
  oc: OpenCascadeInstance;
  commandId: string;
  baseFeatureId: string;
  baseShape: TopoDS_Shape | null;
  operation: HeadlessSurfaceSweepOperation;
  namedRefs?: Record<string, TopoSubShapeRef>;
  bodyFeatures?: readonly FeatureNode[];
  scope: OCCTScope;
}):
  | {
      ok: true;
      featureId: string;
      helperFeatures: FeatureNode[];
      feature: SurfaceSweepFeature;
      sketchPlanes: Map<string, SketchPlaneDefinition>;
    }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { oc, commandId, baseFeatureId, baseShape, operation, namedRefs, bodyFeatures, scope } = params;
  const featureId = operation.featureId ?? `surf-sweep-${commandId}`;
  const profileSketchId = operation.profileSketchId ?? `sketch-${featureId}-profile`;
  const sketchPlanes = new Map<string, SketchPlaneDefinition>();
  const helperFeatures: FeatureNode[] = [];

  const profRes = buildHeadlessSketchFeature({
    sketchId: profileSketchId,
    name: `${operation.name ?? featureId}_Profile`,
    planeSpec: operation.profilePlane,
    profile: operation.profile,
    baseFeatureId: baseFeatureId || undefined,
    oc,
    baseShape,
    supportFaceRef: namedRefs?.profileFace,
    bodyFeatures,
    scope,
  });
  if (!profRes.ok) {
    return {
      ok: false,
      code: profRes.code === 'PRECHECK_FAILED' ? 'SURFACE_PARAMS_INVALID' : profRes.code,
      message: profRes.message,
    };
  }
  helperFeatures.push(profRes.feature);
  sketchPlanes.set(profRes.feature.id, profRes.feature.plane);

  let pathSketchId: string | undefined;
  let pathEdgeRefs: TopoSubShapeRef[] | undefined;

  if (operation.path.kind === 'SKETCH') {
    const pid = operation.path.sketchId ?? `sketch-${featureId}-path`;
    const pathRes = buildHeadlessSketchFeature({
      sketchId: pid,
      name: `${operation.name ?? featureId}_Path`,
      planeSpec: operation.path.plane,
      profile: { kind: 'ENTITIES', entities: operation.path.entities },
      baseFeatureId: baseFeatureId || undefined,
      oc,
      baseShape,
      supportFaceRef: namedRefs?.pathFace,
      bodyFeatures,
      scope,
    });
    if (!pathRes.ok) {
      return {
        ok: false,
        code: pathRes.code === 'PRECHECK_FAILED' ? 'SURFACE_PARAMS_INVALID' : pathRes.code,
        message: pathRes.message,
      };
    }
    helperFeatures.push(pathRes.feature);
    sketchPlanes.set(pathRes.feature.id, pathRes.feature.plane);
    pathSketchId = pid;
  } else {
    const refs: TopoSubShapeRef[] = [];
    for (let i = 0; i < operation.path.targets.length; i += 1) {
      const ref = namedRefs?.[`pathEdge_${i}`];
      if (!ref) {
        return {
          ok: false,
          code: 'TOPO_REF_MISSING',
          message: `SURFACE_SWEEP.path.targets[${i}] was not resolved.`,
        };
      }
      refs.push(structuredClone(ref));
    }
    pathEdgeRefs = refs;
  }

  const feature: SurfaceSweepFeature = {
    id: featureId,
    name: operation.name ?? `SurfaceSweep_${featureId}`,
    type: 'SURFACE_SWEEP',
    isVisible: true,
    isSuppressed: false,
    profileSketchId,
    ...(pathSketchId ? { pathSketchId } : {}),
    ...(pathEdgeRefs ? { pathEdgeRefs } : {}),
    orientationMode: operation.orientationMode ?? 'STANDARD',
    ...(operation.binormalVector ? { binormalVector: { ...operation.binormalVector } } : {}),
    ...(operation.transitionMode ? { transitionMode: operation.transitionMode } : {}),
    ...(operation.twistAngleDeg !== undefined ? { twistAngleDeg: operation.twistAngleDeg } : {}),
    ...(operation.autoAlignProfile !== undefined ? { autoAlignProfile: operation.autoAlignProfile } : {}),
    ...(operation.flipNormal !== undefined ? { flipNormal: operation.flipNormal } : {}),
  };

  return { ok: true, featureId, helperFeatures, feature, sketchPlanes };
}

export const surfaceSweepAdapter: HeadlessOperationAdapter<
  HeadlessSurfaceSweepOperation,
  TopoDS_Shape | null
> = {
  type: 'SURFACE_SWEEP',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    const namedRefs: Record<string, TopoSubShapeRef> = {};

    if (operation.profilePlane.kind === 'FACE') {
      const r = resolveSingleTopoSelector({
        oc,
        baseShape,
        baseFeatureId,
        selector: operation.profilePlane.selector,
        expectedSubType: 'FACE',
        label: 'SURFACE_SWEEP.profilePlane',
      });
      outcomes.push(...r.outcomes);
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
      refs.push(r.ref);
      namedRefs.profileFace = r.ref;
    }

    if (operation.path.kind === 'SKETCH' && operation.path.plane.kind === 'FACE') {
      const r = resolveSingleTopoSelector({
        oc,
        baseShape,
        baseFeatureId,
        selector: operation.path.plane.selector,
        expectedSubType: 'FACE',
        label: 'SURFACE_SWEEP.path.plane',
      });
      outcomes.push(...r.outcomes);
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
      refs.push(r.ref);
      namedRefs.pathFace = r.ref;
    } else if (operation.path.kind === 'EDGES') {
      for (let i = 0; i < operation.path.targets.length; i += 1) {
        const r = resolveSingleTopoSelector({
          oc,
          baseShape,
          baseFeatureId,
          selector: operation.path.targets[i],
          expectedSubType: 'EDGE',
          label: `SURFACE_SWEEP.path.targets[${i}]`,
        });
        outcomes.push(...r.outcomes);
        if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
        refs.push(r.ref);
        namedRefs[`pathEdge_${i}`] = r.ref;
      }
    }

    return { ok: true, refs, outcomes, ...(Object.keys(namedRefs).length > 0 ? { namedRefs } : {}) };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, getFeatureShape, scope }) {
    const built = buildSurfaceSweepFeatures({
      oc,
      commandId,
      baseFeatureId: '',
      baseShape,
      operation,
      namedRefs,
      bodyFeatures,
      scope,
    });
    if (!built.ok) return built;

    try {
      const datumCtx = buildDatumEvalContextFromFeatures({
        oc,
        bodyFeatures,
        baseShape,
        getFeatureShape,
        scope,
      });
      const allFeatures: FeatureNode[] = [...(bodyFeatures ?? []), ...built.helperFeatures, built.feature];
      const execCtx = makeSurfaceExecCtx({
        oc,
        feat: built.feature,
        allFeatures,
        baseShape,
        evaluatedSketchPlanes: new Map([...(datumCtx.evaluatedSketchPlanes ?? []), ...built.sketchPlanes]),
        evaluatedDatumPlanes: datumCtx.evaluatedDatumPlanes,
        getFeatureShape,
        scope,
      });
      const res = executeSurfaceFeatureShape(execCtx, built.feature as SurfaceBodyFeature, true);
      scope.track(res.shape);
      if (res.validation && res.validation.status === 'FAILED') {
        return {
          ok: false,
          code: 'SURFACE_KERNEL_FAILED',
          message: `SURFACE_SWEEP geometry validation failed (${res.validation.status}).`,
          details: { validation: res.validation },
        };
      }
      return {
        ok: true,
        shape: null,
        data: summarizeSurfaceShape(oc, res.shape, 'SURFACE_SWEEP', built.featureId),
      };
    } catch (err) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: formatErrorMessage(err) };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    if (!oc) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: 'SURFACE_SWEEP requires OCCT instance.' };
    }
    const localScope = new OCCTScope();
    try {
      const built = buildSurfaceSweepFeatures({
        oc,
        commandId,
        baseFeatureId,
        baseShape: baseShape ?? null,
        operation,
        namedRefs,
        bodyFeatures,
        scope: localScope,
      });
      if (!built.ok) return built;
      return { ok: true, featureId: built.featureId, features: [...built.helperFeatures, built.feature] };
    } finally {
      localScope.dispose();
    }
  },

  extractCommitData: buildCommitExtractor('SURFACE_SWEEP'),
};

// =============================================================================
// 4. SURFACE_LOFT
// =============================================================================

function buildSurfaceLoftFeatures(params: {
  oc: OpenCascadeInstance;
  commandId: string;
  baseFeatureId: string;
  baseShape: TopoDS_Shape | null;
  operation: HeadlessSurfaceLoftOperation;
  namedRefs?: Record<string, TopoSubShapeRef>;
  bodyFeatures?: readonly FeatureNode[];
  scope: OCCTScope;
}):
  | {
      ok: true;
      featureId: string;
      helperFeatures: FeatureNode[];
      feature: SurfaceLoftFeature;
      sketchPlanes: Map<string, SketchPlaneDefinition>;
    }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { oc, commandId, baseFeatureId, baseShape, operation, namedRefs, bodyFeatures, scope } = params;
  const featureId = operation.featureId ?? `surf-loft-${commandId}`;
  const helperFeatures: FeatureNode[] = [];
  const sketchPlanes = new Map<string, SketchPlaneDefinition>();
  const sectionRefs: SurfaceLoftSectionRef[] = [];

  for (let i = 0; i < operation.sections.length; i += 1) {
    const sec = operation.sections[i];
    const skId = sec.sketchId ?? `sketch-${featureId}-s${i + 1}`;
    const skRes = buildHeadlessSketchFeature({
      sketchId: skId,
      name: `${operation.name ?? featureId}_S${i + 1}`,
      planeSpec: sec.plane,
      profile: sec.profile,
      baseFeatureId: baseFeatureId || undefined,
      oc,
      baseShape,
      supportFaceRef: namedRefs?.[`sectionFace_${i}`],
      bodyFeatures,
      scope,
    });
    if (!skRes.ok) {
      return {
        ok: false,
        code: skRes.code === 'PRECHECK_FAILED' ? 'SURFACE_PARAMS_INVALID' : skRes.code,
        message: `SURFACE_LOFT.sections[${i}]: ${skRes.message}`,
      };
    }
    const txRes = applyLoftSectionTransform(
      skRes.feature.entities,
      sec.transform,
      `SURFACE_LOFT.sections[${i}]`
    );
    if (!txRes.ok) {
      return { ok: false, code: 'SURFACE_PARAMS_INVALID', message: txRes.message };
    }
    const skFeat: SketchFeature = { ...skRes.feature, entities: txRes.entities };
    helperFeatures.push(skFeat);
    sketchPlanes.set(skFeat.id, skFeat.plane);
    sectionRefs.push({ refType: 'SKETCH', refId: skFeat.id });
  }

  const feature: SurfaceLoftFeature = {
    id: featureId,
    name: operation.name ?? `SurfaceLoft_${featureId}`,
    type: 'SURFACE_LOFT',
    isVisible: true,
    isSuppressed: false,
    sections: sectionRefs,
    ...(operation.isRuled !== undefined ? { isRuled: operation.isRuled } : {}),
    ...(operation.isClosed !== undefined ? { isClosed: operation.isClosed } : {}),
    ...(operation.seamlessClosed !== undefined ? { seamlessClosed: operation.seamlessClosed } : {}),
    ...(operation.useSmoothing !== undefined ? { useSmoothing: operation.useSmoothing } : {}),
    ...(operation.stationDensity !== undefined ? { stationDensity: operation.stationDensity } : {}),
    ...(operation.tolerance !== undefined ? { tolerance: operation.tolerance } : {}),
  };

  return { ok: true, featureId, helperFeatures, feature, sketchPlanes };
}

export const surfaceLoftAdapter: HeadlessOperationAdapter<
  HeadlessSurfaceLoftOperation,
  TopoDS_Shape | null
> = {
  type: 'SURFACE_LOFT',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    const namedRefs: Record<string, TopoSubShapeRef> = {};

    for (let i = 0; i < operation.sections.length; i += 1) {
      const plane = operation.sections[i].plane;
      if (plane.kind === 'FACE') {
        const r = resolveSingleTopoSelector({
          oc,
          baseShape,
          baseFeatureId,
          selector: plane.selector,
          expectedSubType: 'FACE',
          label: `SURFACE_LOFT.sections[${i}].plane`,
        });
        outcomes.push(...r.outcomes);
        if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
        refs.push(r.ref);
        namedRefs[`sectionFace_${i}`] = r.ref;
      }
    }
    return { ok: true, refs, outcomes, ...(Object.keys(namedRefs).length > 0 ? { namedRefs } : {}) };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, getFeatureShape, scope }) {
    const built = buildSurfaceLoftFeatures({
      oc,
      commandId,
      baseFeatureId: '',
      baseShape,
      operation,
      namedRefs,
      bodyFeatures,
      scope,
    });
    if (!built.ok) return built;

    try {
      const datumCtx = buildDatumEvalContextFromFeatures({
        oc,
        bodyFeatures,
        baseShape,
        getFeatureShape,
        scope,
      });
      const allFeatures: FeatureNode[] = [...(bodyFeatures ?? []), ...built.helperFeatures, built.feature];
      const execCtx = makeSurfaceExecCtx({
        oc,
        feat: built.feature,
        allFeatures,
        baseShape,
        evaluatedSketchPlanes: new Map([...(datumCtx.evaluatedSketchPlanes ?? []), ...built.sketchPlanes]),
        evaluatedDatumPlanes: datumCtx.evaluatedDatumPlanes,
        getFeatureShape,
        scope,
      });
      const res = executeSurfaceFeatureShape(execCtx, built.feature as SurfaceBodyFeature, true);
      scope.track(res.shape);
      return {
        ok: true,
        shape: null,
        data: summarizeSurfaceShape(oc, res.shape, 'SURFACE_LOFT', built.featureId),
      };
    } catch (err) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: formatErrorMessage(err) };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    if (!oc) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: 'SURFACE_LOFT requires OCCT instance.' };
    }
    const localScope = new OCCTScope();
    try {
      const built = buildSurfaceLoftFeatures({
        oc,
        commandId,
        baseFeatureId,
        baseShape: baseShape ?? null,
        operation,
        namedRefs,
        bodyFeatures,
        scope: localScope,
      });
      if (!built.ok) return built;
      return { ok: true, featureId: built.featureId, features: [...built.helperFeatures, built.feature] };
    } finally {
      localScope.dispose();
    }
  },

  extractCommitData: buildCommitExtractor('SURFACE_LOFT'),
};

// =============================================================================
// 5. SURFACE_FILL
// =============================================================================

function buildSurfaceFillFeatureNode(params: {
  commandId: string;
  operation: HeadlessSurfaceFillOperation;
  namedRefs?: Record<string, TopoSubShapeRef>;
  bodyFeatures?: readonly FeatureNode[];
}):
  | { ok: true; featureId: string; feature: SurfaceFillFeature }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { commandId, operation, namedRefs, bodyFeatures } = params;
  const featureId = operation.featureId ?? `surf-fill-${commandId}`;
  const boundaries: SurfaceFillBoundaryEdge[] = [];

  for (let i = 0; i < operation.boundaries.length; i += 1) {
    const b = operation.boundaries[i];
    let edgeRef: TopoSubShapeRef | { sketchId: string; entityId: string };
    if (b.edgeRef.kind === 'SKETCH_ENTITY') {
      const skIdRes = resolveOptionalStringRef(b.edgeRef.sketchId, `SURFACE_FILL.boundaries[${i}].edgeRef.sketchId`);
      if (!skIdRes.ok) return skIdRes;
      if (bodyFeatures) {
        const sk = bodyFeatures.find((f) => f.type === 'SKETCH' && f.id === skIdRes.id && !f.isSuppressed);
        if (!sk) {
          return {
            ok: false,
            code: 'SKETCH_NOT_FOUND',
            message: `SURFACE_FILL.boundaries[${i}] references missing sketch "${skIdRes.id}".`,
          };
        }
      }
      edgeRef = { sketchId: skIdRes.id, entityId: b.edgeRef.entityId };
    } else {
      const resolved = namedRefs?.[`boundaryEdge_${i}`];
      if (!resolved) {
        return {
          ok: false,
          code: 'TOPO_REF_MISSING',
          message: `SURFACE_FILL.boundaries[${i}].edgeRef was not resolved.`,
        };
      }
      edgeRef = structuredClone(resolved);
    }
    const supportFaceRef = namedRefs?.[`boundarySupport_${i}`];
    boundaries.push({
      edgeRef,
      continuity: b.continuity ?? 'C0',
      ...(supportFaceRef ? { supportFaceRef: structuredClone(supportFaceRef) } : {}),
    });
  }

  const feature: SurfaceFillFeature = {
    id: featureId,
    name: operation.name ?? `SurfaceFill_${featureId}`,
    type: 'SURFACE_FILL',
    isVisible: true,
    isSuppressed: false,
    boundaries,
    ...(operation.passingPoints
      ? { passingPoints: operation.passingPoints.map((coords) => ({ coords: { ...coords } })) }
      : {}),
    ...(operation.degree !== undefined ? { degree: operation.degree } : {}),
    ...(operation.nbPtsOnCur !== undefined ? { nbPtsOnCur: operation.nbPtsOnCur } : {}),
    ...(operation.nbIter !== undefined ? { nbIter: operation.nbIter } : {}),
  };

  return { ok: true, featureId, feature };
}

export const surfaceFillAdapter: HeadlessOperationAdapter<
  HeadlessSurfaceFillOperation,
  TopoDS_Shape | null
> = {
  type: 'SURFACE_FILL',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation, bodyFeatures, getFeatureShape }) {
    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    const namedRefs: Record<string, TopoSubShapeRef> = {};

    for (let i = 0; i < operation.boundaries.length; i += 1) {
      const b = operation.boundaries[i];
      let targetShape = baseShape;
      let targetFeatureId = baseFeatureId;

      if (b.edgeRef.kind === 'EDGE') {
        if (b.edgeRef.featureId !== undefined) {
          const idRes = resolveOptionalStringRef(
            b.edgeRef.featureId,
            `SURFACE_FILL.boundaries[${i}].edgeRef.featureId`
          );
          if (!idRes.ok) {
            return { ok: false, refs, outcomes, errorCode: idRes.code, errorMessage: idRes.message };
          }
          const shapeRes = findActiveFeatureShape({
            id: idRes.id,
            bodyFeatures,
            getFeatureShape,
            label: `SURFACE_FILL.boundaries[${i}].edgeRef`,
          });
          if (!shapeRes.ok) {
            return { ok: false, refs, outcomes, errorCode: shapeRes.code, errorMessage: shapeRes.message };
          }
          targetShape = shapeRes.shape;
          targetFeatureId = idRes.id;
        }
        const r = resolveSingleTopoSelector({
          oc,
          baseShape: targetShape,
          baseFeatureId: targetFeatureId,
          selector: b.edgeRef.selector,
          expectedSubType: 'EDGE',
          label: `SURFACE_FILL.boundaries[${i}].edgeRef`,
        });
        outcomes.push(...r.outcomes);
        if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
        const refWithSource: TopoSubShapeRef = {
          ...r.ref,
          sourceFeatureId: targetFeatureId || r.ref.sourceFeatureId,
        };
        refs.push(refWithSource);
        namedRefs[`boundaryEdge_${i}`] = refWithSource;
      }

      if (b.supportFace) {
        const r = resolveSingleTopoSelector({
          oc,
          baseShape: targetShape,
          baseFeatureId: targetFeatureId,
          selector: b.supportFace,
          expectedSubType: 'FACE',
          label: `SURFACE_FILL.boundaries[${i}].supportFace`,
        });
        outcomes.push(...r.outcomes);
        if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
        const refWithSource: TopoSubShapeRef = {
          ...r.ref,
          sourceFeatureId: targetFeatureId || r.ref.sourceFeatureId,
        };
        refs.push(refWithSource);
        namedRefs[`boundarySupport_${i}`] = refWithSource;
      }
    }

    return { ok: true, refs, outcomes, ...(Object.keys(namedRefs).length > 0 ? { namedRefs } : {}) };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, getFeatureShape, scope }) {
    const built = buildSurfaceFillFeatureNode({ commandId, operation, namedRefs, bodyFeatures });
    if (!built.ok) return built;
    try {
      const datumCtx = buildDatumEvalContextFromFeatures({
        oc,
        bodyFeatures,
        baseShape,
        getFeatureShape,
        scope,
      });
      const allFeatures: FeatureNode[] = [...(bodyFeatures ?? []), built.feature];
      const execCtx = makeSurfaceExecCtx({
        oc,
        feat: built.feature,
        allFeatures,
        baseShape,
        evaluatedSketchPlanes: datumCtx.evaluatedSketchPlanes ?? new Map(),
        evaluatedDatumPlanes: datumCtx.evaluatedDatumPlanes,
        getFeatureShape,
        scope,
      });
      const res = executeSurfaceFeatureShape(execCtx, built.feature as SurfaceBodyFeature, true);
      scope.track(res.shape);
      return {
        ok: true,
        shape: null,
        data: summarizeSurfaceShape(oc, res.shape, 'SURFACE_FILL', built.featureId),
      };
    } catch (err) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: formatErrorMessage(err) };
    }
  },

  buildFeature({ commandId, operation, namedRefs, bodyFeatures }) {
    const built = buildSurfaceFillFeatureNode({ commandId, operation, namedRefs, bodyFeatures });
    if (!built.ok) return built;
    return { ok: true, featureId: built.featureId, feature: built.feature };
  },

  extractCommitData: buildCommitExtractor('SURFACE_FILL'),
};

// =============================================================================
// 6. SURFACE_SEW
// =============================================================================

export const surfaceSewAdapter: HeadlessOperationAdapter<
  HeadlessSurfaceSewOperation,
  TopoDS_Shape | null
> = {
  type: 'SURFACE_SEW',
  requiresBaseSolid: false,
  producesSolid: false,
  producesSolidForOperation: (op) => op.tryFormSolid === true,
  evidenceGateRules: {
    requireValidBRep: true,
    requirePositiveVolume: true,
    forbidOpenEdges: true,
    forbidNonManifoldEdges: true,
  },

  resolveTargets({ operation, bodyFeatures, getFeatureShape }) {
    for (let i = 0; i < operation.surfaceFeatureIds.length; i += 1) {
      const idRes = resolveOptionalStringRef(
        operation.surfaceFeatureIds[i],
        `SURFACE_SEW.surfaceFeatureIds[${i}]`
      );
      if (!idRes.ok) {
        return { ok: false, refs: [], outcomes: [], errorCode: idRes.code, errorMessage: idRes.message };
      }
      const shapeRes = findActiveFeatureShape({
        id: idRes.id,
        bodyFeatures,
        getFeatureShape,
        label: `SURFACE_SEW.surfaceFeatureIds[${i}]`,
      });
      if (!shapeRes.ok) {
        return { ok: false, refs: [], outcomes: [], errorCode: shapeRes.code, errorMessage: shapeRes.message };
      }
    }
    return { ok: true, refs: [], outcomes: [] };
  },

  preview({ oc, commandId, baseShape, operation, bodyFeatures, getFeatureShape, scope }) {
    const featureId = operation.featureId ?? `surf-sew-${commandId}`;
    const surfaces: TopoDS_Shape[] = [];
    for (let i = 0; i < operation.surfaceFeatureIds.length; i += 1) {
      const idRes = resolveOptionalStringRef(
        operation.surfaceFeatureIds[i],
        `SURFACE_SEW.surfaceFeatureIds[${i}]`
      );
      if (!idRes.ok) return idRes;
      const shapeRes = findActiveFeatureShape({
        id: idRes.id,
        bodyFeatures,
        getFeatureShape,
        label: `SURFACE_SEW.surfaceFeatureIds[${i}]`,
      });
      if (!shapeRes.ok) return shapeRes;
      surfaces.push(shapeRes.shape);
    }

    try {
      const shape = sewSurfaces(
        oc,
        {
          surfaces,
          tolerance: operation.tolerance,
          tryFormSolid: operation.tryFormSolid === true,
          currentSolid: baseShape && !baseShape.IsNull() ? baseShape : undefined,
          mergeSolids: false,
        },
        scope
      );
      if (!checkNonZeroShape(shape)) {
        return {
          ok: false,
          code: 'SURFACE_KERNEL_FAILED',
          message: 'SURFACE_SEW produced an empty shape.',
        };
      }
      const data = summarizeSurfaceShape(oc, shape, 'SURFACE_SEW', featureId);
      if (operation.tryFormSolid === true) {
        return { ok: true, shape, data };
      }
      return { ok: true, shape: null, data };
    } catch (err) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: formatErrorMessage(err) };
    }
  },

  buildFeature({ commandId, operation, bodyFeatures }) {
    const featureId = operation.featureId ?? `surf-sew-${commandId}`;
    const surfaceFeatureIds: string[] = [];
    for (let i = 0; i < operation.surfaceFeatureIds.length; i += 1) {
      const idRes = resolveOptionalStringRef(
        operation.surfaceFeatureIds[i],
        `SURFACE_SEW.surfaceFeatureIds[${i}]`
      );
      if (!idRes.ok) return idRes;
      if (bodyFeatures) {
        const feat = bodyFeatures.find((f) => f.id === idRes.id && !f.isSuppressed);
        if (!feat) {
          return {
            ok: false,
            code: 'SURFACE_NOT_FOUND',
            message: `SURFACE_SEW.surfaceFeatureIds[${i}] ("${idRes.id}") was not found or is suppressed.`,
          };
        }
      }
      surfaceFeatureIds.push(idRes.id);
    }
    const feat: SurfaceSewFeature = {
      id: featureId,
      name: operation.name ?? `SurfaceSew_${featureId}`,
      type: 'SURFACE_SEW',
      isVisible: true,
      isSuppressed: false,
      surfaceFeatureIds,
      ...(operation.tolerance !== undefined ? { tolerance: operation.tolerance } : {}),
      ...(operation.tryFormSolid !== undefined ? { tryFormSolid: operation.tryFormSolid } : {}),
      ...(operation.tryFormSolid === true ? { mergeSolids: false } : {}),
    };
    return { ok: true, featureId, feature: feat };
  },

  extractCommitData: buildCommitExtractor('SURFACE_SEW'),
};

// =============================================================================
// 7. SURFACE_TRIM
// =============================================================================

function buildSurfaceTrimFeatures(params: {
  oc: OpenCascadeInstance;
  commandId: string;
  baseFeatureId: string;
  baseShape: TopoDS_Shape | null;
  operation: HeadlessSurfaceTrimOperation;
  bodyFeatures?: readonly FeatureNode[];
  getFeatureShape?: (id: string) => TopoDS_Shape | undefined;
  scope: OCCTScope;
}):
  | {
      ok: true;
      featureId: string;
      helperFeatures: FeatureNode[];
      feature: SurfaceTrimFeature;
      evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
      evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
    }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { oc, commandId, baseFeatureId, baseShape, operation, bodyFeatures, getFeatureShape, scope } = params;
  const featureId = operation.featureId ?? `surf-trim-${commandId}`;

  const targetRes = resolveOptionalStringRef(
    operation.targetSurfaceFeatureId,
    'SURFACE_TRIM.targetSurfaceFeatureId'
  );
  if (!targetRes.ok) return targetRes;

  const targetShapeCheck = findActiveFeatureShape({
    id: targetRes.id,
    bodyFeatures,
    getFeatureShape,
    label: 'SURFACE_TRIM.targetSurfaceFeatureId',
  });
  if (!targetShapeCheck.ok && getFeatureShape) return targetShapeCheck;

  const ctx = buildDatumEvalContextFromFeatures({
    oc,
    bodyFeatures,
    baseShape,
    getFeatureShape,
    scope,
  });

  const helperFeatures: FeatureNode[] = [];
  let trimToolType: SurfaceTrimFeature['trimToolType'];
  let trimToolRef: string;

  if (operation.tool.kind === 'SURFACE') {
    const toolIdRes = resolveOptionalStringRef(
      operation.tool.surfaceFeatureId,
      'SURFACE_TRIM.tool.surfaceFeatureId'
    );
    if (!toolIdRes.ok) return toolIdRes;
    if (getFeatureShape) {
      const check = findActiveFeatureShape({
        id: toolIdRes.id,
        bodyFeatures,
        getFeatureShape,
        label: 'SURFACE_TRIM.tool.surfaceFeatureId',
      });
      if (!check.ok) return check;
    }
    trimToolType = 'SURFACE';
    trimToolRef = toolIdRes.id;
  } else if (operation.tool.kind === 'DEFAULT_PLANE' || operation.tool.kind === 'DATUM_PLANE') {
    const planeRes = resolveHeadlessPlaneToDatumRef({
      spec: operation.tool,
      ctx,
      label: 'SURFACE_TRIM.tool',
    });
    if (!planeRes.ok) {
      return {
        ok: false,
        code: planeRes.code === 'DATUM_PARAMS_INVALID' ? 'SURFACE_PARAMS_INVALID' : planeRes.code,
        message: planeRes.message,
      };
    }
    if (planeRes.hasAttachment) {
      const baseRefId = planeRes.refId!;
      const basePlane = ctx.evaluatedDatumPlanes.get(baseRefId)!;
      const off = operation.tool.offset ?? 0;
      const rev = operation.tool.reversed ?? false;
      const computed = computeOffsetDatumPlane(basePlane.origin, basePlane.normal, off, rev, basePlane.xDir);
      const helperId = `${featureId}-plane`;
      const helperPlane: DatumPlaneFeature = {
        id: helperId,
        name: `TrimPlane_${featureId}`,
        type: 'DATUM_PLANE',
        isVisible: false,
        isSuppressed: false,
        placement: { position: { ...computed.position }, rotation: { ...computed.rotation } },
        referenceMode: 'OFFSET',
        referencePlaneId: baseRefId,
        offsetDistance: off,
        ...(rev ? { isReversed: true } : {}),
      };
      helperFeatures.push(helperPlane);
      ctx.evaluatedDatumPlanes.set(helperId, datumPlaneFeatureToSketchPlane(helperPlane));
      trimToolType = 'DATUM_PLANE';
      trimToolRef = helperId;
    } else {
      trimToolType = 'DATUM_PLANE';
      trimToolRef = planeRes.refId!;
    }
  } else {
    const skId = `${featureId}-tool-sketch`;
    const skRes = buildHeadlessSketchFeature({
      sketchId: skId,
      name: `TrimTool_${featureId}`,
      planeSpec: operation.tool.plane,
      profile: operation.tool.profile,
      baseFeatureId: baseFeatureId || undefined,
      oc,
      baseShape,
      bodyFeatures,
      scope,
    });
    if (!skRes.ok) {
      return {
        ok: false,
        code: skRes.code === 'PRECHECK_FAILED' ? 'SURFACE_PARAMS_INVALID' : skRes.code,
        message: skRes.message,
      };
    }
    helperFeatures.push(skRes.feature);
    const skMap = ctx.evaluatedSketchPlanes ?? new Map<string, SketchPlaneDefinition>();
    ctx.evaluatedSketchPlanes = skMap;
    skMap.set(skId, skRes.feature.plane);
    trimToolType = 'SKETCH';
    trimToolRef = skId;
  }

  const feature: SurfaceTrimFeature = {
    id: featureId,
    name: operation.name ?? `SurfaceTrim_${featureId}`,
    type: 'SURFACE_TRIM',
    isVisible: true,
    isSuppressed: false,
    targetSurfaceFeatureId: targetRes.id,
    trimToolType,
    trimToolRef,
    ...(operation.keepSeedPoint ? { keepSeedPoint: { ...operation.keepSeedPoint } } : {}),
    ...(operation.keepRegionIndex !== undefined ? { keepRegionIndex: operation.keepRegionIndex } : {}),
    ...(operation.isReversed !== undefined ? { isReversed: operation.isReversed } : {}),
  };

  return {
    ok: true,
    featureId,
    helperFeatures,
    feature,
    evaluatedDatumPlanes: ctx.evaluatedDatumPlanes,
    evaluatedSketchPlanes: ctx.evaluatedSketchPlanes ?? new Map<string, SketchPlaneDefinition>(),
  };
}

export const surfaceTrimAdapter: HeadlessOperationAdapter<
  HeadlessSurfaceTrimOperation,
  TopoDS_Shape | null
> = {
  type: 'SURFACE_TRIM',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ operation, bodyFeatures, getFeatureShape }) {
    const targetRes = resolveOptionalStringRef(
      operation.targetSurfaceFeatureId,
      'SURFACE_TRIM.targetSurfaceFeatureId'
    );
    if (!targetRes.ok) {
      return { ok: false, refs: [], outcomes: [], errorCode: targetRes.code, errorMessage: targetRes.message };
    }
    const shapeRes = findActiveFeatureShape({
      id: targetRes.id,
      bodyFeatures,
      getFeatureShape,
      label: 'SURFACE_TRIM.targetSurfaceFeatureId',
    });
    if (!shapeRes.ok) {
      return { ok: false, refs: [], outcomes: [], errorCode: shapeRes.code, errorMessage: shapeRes.message };
    }
    return { ok: true, refs: [], outcomes: [] };
  },

  preview({ oc, commandId, baseShape, operation, bodyFeatures, getFeatureShape, scope }) {
    const built = buildSurfaceTrimFeatures({
      oc,
      commandId,
      baseFeatureId: '',
      baseShape,
      operation,
      bodyFeatures,
      getFeatureShape,
      scope,
    });
    if (!built.ok) return built;
    try {
      const allFeatures: FeatureNode[] = [...(bodyFeatures ?? []), ...built.helperFeatures, built.feature];
      const execCtx = makeSurfaceExecCtx({
        oc,
        feat: built.feature,
        allFeatures,
        baseShape,
        evaluatedSketchPlanes: built.evaluatedSketchPlanes,
        evaluatedDatumPlanes: built.evaluatedDatumPlanes,
        getFeatureShape,
        scope,
      });
      const res = executeSurfaceFeatureShape(execCtx, built.feature as SurfaceBodyFeature, true);
      scope.track(res.shape);
      return {
        ok: true,
        shape: null,
        data: summarizeSurfaceShape(oc, res.shape, 'SURFACE_TRIM', built.featureId),
      };
    } catch (err) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: formatErrorMessage(err) };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, oc, baseShape, bodyFeatures }) {
    if (!oc) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: 'SURFACE_TRIM requires OCCT instance.' };
    }
    const localScope = new OCCTScope();
    try {
      const built = buildSurfaceTrimFeatures({
        oc,
        commandId,
        baseFeatureId,
        baseShape: baseShape ?? null,
        operation,
        bodyFeatures,
        scope: localScope,
      });
      if (!built.ok) return built;
      return { ok: true, featureId: built.featureId, features: [...built.helperFeatures, built.feature] };
    } finally {
      localScope.dispose();
    }
  },

  extractCommitData: buildCommitExtractor('SURFACE_TRIM'),
};

// =============================================================================
// 8. SURFACE_OFFSET
// =============================================================================

export const surfaceOffsetAdapter: HeadlessOperationAdapter<
  HeadlessSurfaceOffsetOperation,
  TopoDS_Shape | null
> = {
  type: 'SURFACE_OFFSET',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation, bodyFeatures, getFeatureShape }) {
    let targetShape = baseShape;
    let targetFeatureId = baseFeatureId;

    if (operation.sourceFeatureId !== undefined) {
      const idRes = resolveOptionalStringRef(
        operation.sourceFeatureId,
        'SURFACE_OFFSET.sourceFeatureId'
      );
      if (!idRes.ok) {
        return { ok: false, refs: [], outcomes: [], errorCode: idRes.code, errorMessage: idRes.message };
      }
      const shapeRes = findActiveFeatureShape({
        id: idRes.id,
        bodyFeatures,
        getFeatureShape,
        label: 'SURFACE_OFFSET.sourceFeatureId',
      });
      if (!shapeRes.ok) {
        return { ok: false, refs: [], outcomes: [], errorCode: shapeRes.code, errorMessage: shapeRes.message };
      }
      targetShape = shapeRes.shape;
      targetFeatureId = idRes.id;
    }

    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    for (let i = 0; i < operation.targetFaces.length; i += 1) {
      const r = resolveSingleTopoSelector({
        oc,
        baseShape: targetShape,
        baseFeatureId: targetFeatureId,
        selector: operation.targetFaces[i],
        expectedSubType: 'FACE',
        label: `SURFACE_OFFSET.targetFaces[${i}]`,
      });
      outcomes.push(...r.outcomes);
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
      refs.push({
        ...r.ref,
        sourceFeatureId: targetFeatureId || r.ref.sourceFeatureId,
      });
    }
    return { ok: true, refs, outcomes };
  },

  preview({ oc, commandId, baseShape, operation, resolvedRefs, bodyFeatures, getFeatureShape, scope }) {
    const featureId = operation.featureId ?? `surf-offset-${commandId}`;
    if (resolvedRefs.length === 0) {
      return { ok: false, code: 'TOPO_REF_MISSING', message: 'SURFACE_OFFSET resolved zero target faces.' };
    }
    try {
      const execCtx = makeSurfaceExecCtx({
        oc,
        feat: {
          id: featureId,
          name: operation.name ?? `SurfaceOffset_${featureId}`,
          type: 'SURFACE_OFFSET',
          isVisible: true,
          isSuppressed: false,
          targetFaces: resolvedRefs.map((r) => structuredClone(r)),
          offsetDistance: operation.offsetDistance,
          ...(operation.isReversed !== undefined ? { isReversed: operation.isReversed } : {}),
        },
        allFeatures: [...(bodyFeatures ?? [])],
        baseShape,
        evaluatedSketchPlanes: new Map(),
        evaluatedDatumPlanes: new Map(),
        getFeatureShape,
        scope,
      });
      // Reuse makeSurfaceOffset via executeSurfaceFeatureShape (handles sourceFeatureId automatically)
      const res = executeSurfaceFeatureShape(execCtx, execCtx.feat as SurfaceOffsetFeature, true);
      scope.track(res.shape);
      return {
        ok: true,
        shape: null,
        data: summarizeSurfaceShape(oc, res.shape, 'SURFACE_OFFSET', featureId),
      };
    } catch (err) {
      return { ok: false, code: 'SURFACE_KERNEL_FAILED', message: formatErrorMessage(err) };
    }
  },

  buildFeature({ commandId, operation, resolvedRefs }) {
    const featureId = operation.featureId ?? `surf-offset-${commandId}`;
    if (resolvedRefs.length === 0) {
      return { ok: false, code: 'TOPO_REF_MISSING', message: 'SURFACE_OFFSET resolved zero target faces.' };
    }
    const feat: SurfaceOffsetFeature = {
      id: featureId,
      name: operation.name ?? `SurfaceOffset_${featureId}`,
      type: 'SURFACE_OFFSET',
      isVisible: true,
      isSuppressed: false,
      targetFaces: resolvedRefs.map((r) => structuredClone(r)),
      offsetDistance: operation.offsetDistance,
      ...(operation.isReversed !== undefined ? { isReversed: operation.isReversed } : {}),
    };
    return { ok: true, featureId, feature: feat };
  },

  extractCommitData: buildCommitExtractor('SURFACE_OFFSET'),
};
