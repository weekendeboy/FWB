/**
 * Headless Geometry Transaction Pipeline — DATUM_POINT 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/datumPointAdapter.ts
 *
 * 支援 COORDINATES / CENTER_OF_MASS / ON_CURVE_RATIO / THREE_PLANES / MIDPOINT 五種基準點模式
 * （producesSolid: false，重用 evaluateDatumPoint 與 DAGEngine）。
 */

import type { DatumPointFeature, DatumPointRef } from '../../../../types/features';
import type {
  HeadlessDatumPointOperation,
  HeadlessErrorCode,
  SemanticResolveOutcome,
} from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type { EvaluatedDatumPointPose } from '../../../../types/worker-rpc';
import { OCCTScope } from '../../OCCTScope';
import { evaluateDatumPoint } from '../../operations/makeDatum';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  isFiniteVec3,
  resolveHeadlessPlaneToDatumRef,
  resolveHeadlessPointRefToFeatureRef,
  resolveSingleTopoSelector,
} from './datumGeometryHelper';

function getDatumPointFeatureId(commandId: string, op: HeadlessDatumPointOperation): string {
  return op.featureId ?? `datum-point-${commandId}`;
}

function buildEvaluatedDatumPoint(params: {
  featureId: string;
  baseFeatureId: string;
  operation: HeadlessDatumPointOperation;
  namedRefs?: Record<string, TopoSubShapeRef>;
  ctx: ReturnType<typeof buildDatumEvalContextFromFeatures>;
}):
  | { ok: true; feature: DatumPointFeature; pose: EvaluatedDatumPointPose }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { featureId, baseFeatureId, operation, namedRefs, ctx } = params;

  let coordinates = operation.coordinates ? { ...operation.coordinates } : undefined;
  let targetRef: TopoSubShapeRef | undefined;
  let datumLineId: string | undefined;
  let pointRef1: DatumPointRef | undefined;
  let pointRef2: DatumPointRef | undefined;
  let ratio: number | undefined;
  let planeRefs: Array<string | TopoSubShapeRef> | undefined;

  if (operation.mode === 'COORDINATES') {
    if (!isFiniteVec3(operation.coordinates)) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_POINT COORDINATES requires finite coordinates { x, y, z }.',
      };
    }
    coordinates = { ...operation.coordinates };
  } else if (operation.mode === 'CENTER_OF_MASS') {
    if (namedRefs?.target) {
      targetRef = structuredClone(namedRefs.target);
    } else if (!ctx.currentSolid || ctx.currentSolid.IsNull()) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: 'DATUM_POINT CENTER_OF_MASS requires a base solid or a resolved target selector.',
      };
    }
  } else if (operation.mode === 'ON_CURVE_RATIO') {
    const r = operation.curveRatio ?? 0.5;
    if (!Number.isFinite(r) || r < 0 || r > 1) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: `DATUM_POINT ON_CURVE_RATIO curveRatio must be in [0, 1] (got ${String(r)}).`,
      };
    }
    ratio = r;
    if (operation.datumLineId !== undefined) {
      if (typeof operation.datumLineId !== 'string') {
        return {
          ok: false,
          code: 'REF_RESOLUTION_ERROR',
          message: 'DATUM_POINT.datumLineId contains an unresolved $ref expression.',
        };
      }
      if (!ctx.evaluatedDatumLines.has(operation.datumLineId)) {
        return {
          ok: false,
          code: 'DATUM_REF_NOT_FOUND',
          message: `DATUM_POINT datumLineId "${operation.datumLineId}" was not found or is suppressed.`,
        };
      }
      datumLineId = operation.datumLineId;
    } else if (namedRefs?.target) {
      targetRef = structuredClone(namedRefs.target);
    } else {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_POINT ON_CURVE_RATIO requires either datumLineId or an EDGE target selector.',
      };
    }
  } else if (operation.mode === 'THREE_PLANES') {
    if (!operation.planes || operation.planes.length !== 3) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_POINT THREE_PLANES requires exactly 3 planes.',
      };
    }
    planeRefs = [];
    for (let i = 0; i < 3; i += 1) {
      const pr = resolveHeadlessPlaneToDatumRef({
        spec: operation.planes[i],
        ctx,
        resolvedFaceRef: namedRefs?.[`planeFace_${i}`],
        label: `DATUM_POINT.planes[${i}]`,
      });
      if (!pr.ok) return pr;
      if (pr.hasAttachment) {
        return {
          ok: false,
          code: 'DATUM_PARAMS_INVALID',
          message: `DATUM_POINT.planes[${i}] does not support non-zero offset/reversed attachment.`,
        };
      }
      const refVal = pr.faceRef ?? pr.refId;
      if (!refVal) {
        return {
          ok: false,
          code: 'DATUM_REF_NOT_FOUND',
          message: `DATUM_POINT.planes[${i}] could not be mapped to a plane reference.`,
        };
      }
      planeRefs.push(refVal);
    }
  } else if (operation.mode === 'MIDPOINT') {
    if (!operation.point1 || !operation.point2) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_POINT MIDPOINT requires both point1 and point2.',
      };
    }
    const r1 = resolveHeadlessPointRefToFeatureRef({
      ref: operation.point1,
      ctx,
      resolvedVertexRef: namedRefs?.point1Vertex,
      label: 'DATUM_POINT.point1',
    });
    if (!r1.ok) return r1;
    const r2 = resolveHeadlessPointRefToFeatureRef({
      ref: operation.point2,
      ctx,
      resolvedVertexRef: namedRefs?.point2Vertex,
      label: 'DATUM_POINT.point2',
    });
    if (!r2.ok) return r2;
    pointRef1 = r1.featureRef;
    pointRef2 = r2.featureRef;
  }

  const feature: DatumPointFeature = {
    id: featureId,
    name: operation.name ?? `DatumPoint_${featureId}`,
    type: 'DATUM_POINT',
    isVisible: true,
    isSuppressed: false,
    ...(baseFeatureId && targetRef ? { parentFeatureId: baseFeatureId } : {}),
    mode: operation.mode,
    ...(coordinates ? { coordinates } : {}),
    ...(targetRef ? { targetRef } : {}),
    ...(datumLineId ? { datumLineId } : {}),
    ...(pointRef1 !== undefined ? { pointRef1 } : {}),
    ...(pointRef2 !== undefined ? { pointRef2 } : {}),
    ...(ratio !== undefined ? { ratio } : {}),
    ...(planeRefs ? { planeRefs } : {}),
    position: { x: 0, y: 0, z: 0 },
  };

  try {
    const pose = evaluateDatumPoint(feature, ctx);
    feature.position = { ...pose.position };
    return { ok: true, feature, pose };
  } catch (err) {
    return {
      ok: false,
      code: 'DATUM_PARAMS_INVALID',
      message: formatErrorMessage(err),
    };
  }
}

function buildDatumPointData(
  featureId: string,
  mode: HeadlessDatumPointOperation['mode'],
  pose: EvaluatedDatumPointPose
): Record<string, unknown> {
  return {
    featureId,
    kind: 'DATUM_POINT',
    mode,
    position: { ...pose.position },
  };
}

export const datumPointAdapter: HeadlessOperationAdapter<
  HeadlessDatumPointOperation,
  TopoDS_Shape | null
> = {
  type: 'DATUM_POINT',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    const refs: TopoSubShapeRef[] = [];
    const outcomes: SemanticResolveOutcome[] = [];
    const namedRefs: Record<string, TopoSubShapeRef> = {};

    const resolveOne = (
      selector: Parameters<typeof resolveSingleTopoSelector>[0]['selector'],
      expectedSubType: Parameters<typeof resolveSingleTopoSelector>[0]['expectedSubType'],
      key: string,
      label: string
    ) => {
      const res = resolveSingleTopoSelector({
        oc,
        baseShape,
        baseFeatureId,
        selector,
        expectedSubType,
        label,
      });
      outcomes.push(...res.outcomes);
      if (!res.ok) return res;
      refs.push(res.ref);
      namedRefs[key] = res.ref;
      return { ok: true as const };
    };

    if (operation.target) {
      const expected =
        operation.mode === 'ON_CURVE_RATIO'
          ? 'EDGE'
          : operation.target.subType;
      const r = resolveOne(operation.target, expected, 'target', 'DATUM_POINT.target');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.point1?.kind === 'VERTEX') {
      const r = resolveOne(operation.point1.selector, 'VERTEX', 'point1Vertex', 'DATUM_POINT.point1');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.point2?.kind === 'VERTEX') {
      const r = resolveOne(operation.point2.selector, 'VERTEX', 'point2Vertex', 'DATUM_POINT.point2');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.planes) {
      for (let i = 0; i < operation.planes.length; i += 1) {
        const p = operation.planes[i];
        if (p.kind === 'FACE') {
          const r = resolveOne(p.selector, 'FACE', `planeFace_${i}`, `DATUM_POINT.planes[${i}]`);
          if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
        }
      }
    }

    return {
      ok: true,
      refs,
      outcomes,
      ...(Object.keys(namedRefs).length > 0 ? { namedRefs } : {}),
    };
  },

  preview({ oc, commandId, baseShape, operation, namedRefs, bodyFeatures, getFeatureShape, scope }) {
    const ctx = buildDatumEvalContextFromFeatures({
      oc,
      bodyFeatures,
      baseShape,
      getFeatureShape,
      scope,
    });
    const featureId = getDatumPointFeatureId(commandId, operation);
    const built = buildEvaluatedDatumPoint({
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
      data: buildDatumPointData(featureId, operation.mode, built.pose),
    };
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    if (!oc) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: 'DATUM_POINT buildFeature requires an OpenCASCADE instance.',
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
      const featureId = getDatumPointFeatureId(commandId, operation);
      const built = buildEvaluatedDatumPoint({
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
    } finally {
      localScope.dispose();
    }
  },

  extractCommitData({ featureId, operation, bodyFeatures, dagMetadata }) {
    const pose = dagMetadata?.evaluatedDatumPoints?.[featureId];
    if (pose) {
      return buildDatumPointData(featureId, operation.mode, pose);
    }
    const feat = bodyFeatures.find(
      (f): f is DatumPointFeature => f.type === 'DATUM_POINT' && f.id === featureId
    );
    if (!feat) return undefined;
    return buildDatumPointData(featureId, operation.mode, { position: feat.position });
  },
};
