/**
 * Headless Geometry Transaction Pipeline — DATUM_PLANE 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/datumPlaneAdapter.ts
 *
 * 支援 OFFSET / ANGLE / MIDPLANE 三種基準面模式（producesSolid: false，不覆蓋 Body tipFeatureId）。
 * 可於空白文件或既有實體上執行，產出之 DatumPlaneFeature 可供下游 PAD / POCKET / RIB / SPLIT / MIRROR 參照。
 */

import type { DatumPlaneFeature } from '../../../../types/features';
import type {
  HeadlessDatumPlaneOperation,
  HeadlessErrorCode,
  SemanticResolveOutcome,
} from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import {
  computeAngleDatumPlane,
  computeMidPlane,
  computeOffsetDatumPlane,
  type ComputedDatumPlaneResult,
} from '../../../../utils/datumPlanes';
import { datumPlaneFeatureToSketchPlane } from '../../dagMeshAndHistoryHelpers';
import { OCCTScope } from '../../OCCTScope';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  resolveHeadlessAxisRef,
  resolveHeadlessPlaneToDatumRef,
  resolveSingleTopoSelector,
} from './datumGeometryHelper';

function getDatumPlaneFeatureId(commandId: string, op: HeadlessDatumPlaneOperation): string {
  return op.featureId ?? `datum-plane-${commandId}`;
}

function buildEvaluatedDatumPlane(params: {
  featureId: string;
  baseFeatureId: string;
  operation: HeadlessDatumPlaneOperation;
  namedRefs?: Record<string, TopoSubShapeRef>;
  ctx: ReturnType<typeof buildDatumEvalContextFromFeatures>;
}):
  | { ok: true; feature: DatumPlaneFeature; computed: ComputedDatumPlaneResult }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { featureId, baseFeatureId, operation, namedRefs, ctx } = params;

  const baseRes = resolveHeadlessPlaneToDatumRef({
    spec: operation.basePlane,
    ctx,
    resolvedFaceRef: namedRefs?.baseFace,
    label: 'DATUM_PLANE.basePlane',
  });
  if (!baseRes.ok) {
    return baseRes;
  }

  const flipNormal = operation.flipNormal ?? false;
  const base = baseRes.plane;
  let computed: ComputedDatumPlaneResult;
  let referencePlaneId: string | undefined;
  let referenceFace: TopoSubShapeRef | undefined;
  let referencePlaneId2: string | undefined;
  let referenceFace2: TopoSubShapeRef | undefined;
  let referenceEdge: TopoSubShapeRef | undefined;
  let offsetDistance = 0;
  let angle: number | undefined;

  if (operation.mode === 'OFFSET') {
    const off = operation.offset ?? 0;
    if (!Number.isFinite(off)) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: `DATUM_PLANE OFFSET offset must be a finite number (got ${String(operation.offset)}).`,
      };
    }
    offsetDistance = off;
    computed = computeOffsetDatumPlane(base.origin, base.normal, off, flipNormal, base.xDir);
    if (!baseRes.hasAttachment) {
      referencePlaneId = baseRes.refId;
      referenceFace = baseRes.faceRef;
    }
  } else if (operation.mode === 'ANGLE') {
    const angleDeg = operation.angle;
    if (angleDeg === undefined || !Number.isFinite(angleDeg) || Math.abs(angleDeg) > 360) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: `DATUM_PLANE ANGLE requires a finite angle in [-360, 360] (got ${String(angleDeg)}).`,
      };
    }
    let axisOrigin = base.origin;
    let axisDir = base.xDir;
    if (operation.rotationAxis) {
      const axisRes = resolveHeadlessAxisRef({
        ref: operation.rotationAxis,
        ctx,
        resolvedEdgeRef: namedRefs?.rotationAxisEdge,
        label: 'DATUM_PLANE.rotationAxis',
      });
      if (!axisRes.ok) {
        return axisRes;
      }
      axisOrigin = axisRes.origin;
      axisDir = axisRes.direction;
      referenceEdge = axisRes.edgeRef;
    }
    angle = angleDeg;
    computed = computeAngleDatumPlane(
      base.origin,
      base.normal,
      axisOrigin,
      axisDir,
      angleDeg,
      flipNormal,
      base.xDir
    );
    if (!baseRes.hasAttachment) {
      referencePlaneId = baseRes.refId;
      referenceFace = baseRes.faceRef;
    }
  } else {
    // MIDPLANE
    if (!operation.secondPlane) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_PLANE MIDPLANE requires secondPlane.',
      };
    }
    const secondRes = resolveHeadlessPlaneToDatumRef({
      spec: operation.secondPlane,
      ctx,
      resolvedFaceRef: namedRefs?.secondFace,
      label: 'DATUM_PLANE.secondPlane',
    });
    if (!secondRes.ok) {
      return secondRes;
    }
    computed = computeMidPlane(
      { origin: base.origin, normal: base.normal, xDir: base.xDir },
      { origin: secondRes.plane.origin, normal: secondRes.plane.normal, xDir: secondRes.plane.xDir },
      flipNormal
    );
    if (!baseRes.hasAttachment && !secondRes.hasAttachment) {
      if (baseRes.faceRef && secondRes.faceRef) {
        referenceFace = baseRes.faceRef;
        referenceFace2 = secondRes.faceRef;
      } else if (baseRes.refId && secondRes.refId) {
        referencePlaneId = baseRes.refId;
        referencePlaneId2 = secondRes.refId;
      }
    }
  }

  const feature: DatumPlaneFeature = {
    id: featureId,
    name: operation.name ?? `DatumPlane_${featureId}`,
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    ...(baseFeatureId && (referenceFace || referenceFace2 || referenceEdge)
      ? { parentFeatureId: baseFeatureId }
      : {}),
    placement: {
      position: { ...computed.position },
      rotation: { ...computed.rotation },
    },
    referenceMode: operation.mode,
    ...(referencePlaneId ? { referencePlaneId } : {}),
    ...(referenceFace ? { referenceFace } : {}),
    ...(referencePlaneId2 ? { referencePlaneId2 } : {}),
    ...(referenceFace2 ? { referenceFace2 } : {}),
    ...(referenceEdge ? { referenceEdge } : {}),
    offsetDistance,
    ...(angle !== undefined ? { angle } : {}),
    ...(flipNormal ? { isReversed: true } : {}),
  };

  return { ok: true, feature, computed };
}

function buildDatumPlaneData(
  featureId: string,
  mode: HeadlessDatumPlaneOperation['mode'],
  computed: { position: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number }; xDir: { x: number; y: number; z: number }; yDir: { x: number; y: number; z: number } }
): Record<string, unknown> {
  return {
    featureId,
    kind: 'DATUM_PLANE',
    mode,
    origin: { ...computed.position },
    normal: { ...computed.normal },
    xDir: { ...computed.xDir },
    yDir: { ...computed.yDir },
  };
}

export const datumPlaneAdapter: HeadlessOperationAdapter<
  HeadlessDatumPlaneOperation,
  TopoDS_Shape | null
> = {
  type: 'DATUM_PLANE',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    const namedRefs: Record<string, TopoSubShapeRef> = {};

    if (operation.basePlane.kind === 'FACE') {
      const res = resolveSingleTopoSelector({
        oc,
        baseShape,
        baseFeatureId,
        selector: operation.basePlane.selector,
        expectedSubType: 'FACE',
        label: 'DATUM_PLANE.basePlane',
      });
      outcomes.push(...res.outcomes);
      if (!res.ok) {
        return { ok: false, refs, outcomes, errorCode: res.errorCode, errorMessage: res.errorMessage };
      }
      refs.push(res.ref);
      namedRefs.baseFace = res.ref;
    }

    if (operation.mode === 'MIDPLANE' && operation.secondPlane?.kind === 'FACE') {
      const res = resolveSingleTopoSelector({
        oc,
        baseShape,
        baseFeatureId,
        selector: operation.secondPlane.selector,
        expectedSubType: 'FACE',
        label: 'DATUM_PLANE.secondPlane',
      });
      outcomes.push(...res.outcomes);
      if (!res.ok) {
        return { ok: false, refs, outcomes, errorCode: res.errorCode, errorMessage: res.errorMessage };
      }
      refs.push(res.ref);
      namedRefs.secondFace = res.ref;
    }

    if (operation.mode === 'ANGLE' && operation.rotationAxis?.kind === 'EDGE') {
      const res = resolveSingleTopoSelector({
        oc,
        baseShape,
        baseFeatureId,
        selector: operation.rotationAxis.selector,
        expectedSubType: 'EDGE',
        label: 'DATUM_PLANE.rotationAxis',
      });
      outcomes.push(...res.outcomes);
      if (!res.ok) {
        return { ok: false, refs, outcomes, errorCode: res.errorCode, errorMessage: res.errorMessage };
      }
      refs.push(res.ref);
      namedRefs.rotationAxisEdge = res.ref;
    }

    return {
      ok: true,
      refs,
      outcomes,
      ...(Object.keys(namedRefs).length > 0 ? { namedRefs } : {}),
    };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, getFeatureShape, scope }) {
    try {
      const ctx = buildDatumEvalContextFromFeatures({
        oc,
        bodyFeatures,
        baseShape,
        getFeatureShape,
        scope,
      });
      const featureId = getDatumPlaneFeatureId(commandId, operation);
      const built = buildEvaluatedDatumPlane({
        featureId,
        baseFeatureId: '',
        operation,
        namedRefs,
        ctx,
      });
      if (!built.ok) {
        return { ok: false, code: built.code, message: built.message };
      }
      return {
        ok: true,
        shape: null,
        data: buildDatumPlaneData(featureId, operation.mode, built.computed),
      };
    } catch (err) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: formatErrorMessage(err),
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    if (!oc) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: 'DATUM_PLANE buildFeature requires an OpenCASCADE instance.',
      };
    }
    const localScope = new OCCTScope();
    try {
      const ctx = buildDatumEvalContextFromFeatures({
        oc,
        bodyFeatures,
        baseShape: baseShape ?? null,
        scope: localScope,
      });
      const featureId = getDatumPlaneFeatureId(commandId, operation);
      const built = buildEvaluatedDatumPlane({
        featureId,
        baseFeatureId,
        operation,
        namedRefs,
        ctx,
      });
      if (!built.ok) {
        return { ok: false, code: built.code, message: built.message };
      }
      return {
        ok: true,
        featureId,
        feature: built.feature,
      };
    } catch (err) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: formatErrorMessage(err),
      };
    } finally {
      localScope.dispose();
    }
  },

  extractCommitData({ featureId, operation, bodyFeatures }) {
    const feat = bodyFeatures.find(
      (f): f is DatumPlaneFeature => f.type === 'DATUM_PLANE' && f.id === featureId
    );
    if (!feat) return undefined;
    const sp = datumPlaneFeatureToSketchPlane(feat);
    return buildDatumPlaneData(featureId, operation.mode, {
      position: sp.origin,
      normal: sp.normal,
      xDir: sp.xDir,
      yDir: sp.yDir,
    });
  },
};
