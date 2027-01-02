/**
 * Headless Geometry Transaction Pipeline — DATUM_LINE 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/datumLineAdapter.ts
 *
 * 支援 TWO_POINTS / TWO_PLANES / CYLINDER_AXIS / POINT_NORMAL / EDGE 五種基準軸模式
 * （producesSolid: false，重用 evaluateDatumLine 與 DAGEngine）。
 */

import type { DatumLineFeature, DatumPointRef } from '../../../../types/features';
import type {
  HeadlessDatumLineOperation,
  HeadlessErrorCode,
  SemanticResolveOutcome,
} from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type { EvaluatedDatumLinePose } from '../../../../types/worker-rpc';
import { OCCTScope } from '../../OCCTScope';
import { evaluateDatumLine } from '../../operations/makeDatum';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  isFiniteVec3,
  resolveHeadlessPlaneToDatumRef,
  resolveHeadlessPointRefToFeatureRef,
  resolveSingleTopoSelector,
} from './datumGeometryHelper';

function getDatumLineFeatureId(commandId: string, op: HeadlessDatumLineOperation): string {
  return op.featureId ?? `datum-line-${commandId}`;
}

function buildEvaluatedDatumLine(params: {
  featureId: string;
  baseFeatureId: string;
  operation: HeadlessDatumLineOperation;
  namedRefs?: Record<string, TopoSubShapeRef>;
  ctx: ReturnType<typeof buildDatumEvalContextFromFeatures>;
}):
  | { ok: true; feature: DatumLineFeature; pose: EvaluatedDatumLinePose }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { featureId, baseFeatureId, operation, namedRefs, ctx } = params;
  const displayLength = operation.displayLength ?? 120;
  if (!Number.isFinite(displayLength) || displayLength <= 0) {
    return {
      ok: false,
      code: 'DATUM_PARAMS_INVALID',
      message: `DATUM_LINE displayLength must be a positive finite number (got ${String(displayLength)}).`,
    };
  }

  let pointRef1: DatumPointRef | undefined;
  let pointRef2: DatumPointRef | undefined;
  let planeRef1: string | TopoSubShapeRef | undefined;
  let planeRef2: string | TopoSubShapeRef | undefined;
  let targetRef: TopoSubShapeRef | undefined;
  let normalRef: string | TopoSubShapeRef | undefined;
  let effectiveMode = operation.mode;

  if (operation.mode === 'TWO_POINTS') {
    if (!operation.point1 || !operation.point2) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_LINE TWO_POINTS requires both point1 and point2.',
      };
    }
    const r1 = resolveHeadlessPointRefToFeatureRef({
      ref: operation.point1,
      ctx,
      resolvedVertexRef: namedRefs?.point1Vertex,
      label: 'DATUM_LINE.point1',
    });
    if (!r1.ok) return r1;
    const r2 = resolveHeadlessPointRefToFeatureRef({
      ref: operation.point2,
      ctx,
      resolvedVertexRef: namedRefs?.point2Vertex,
      label: 'DATUM_LINE.point2',
    });
    if (!r2.ok) return r2;
    pointRef1 = r1.featureRef;
    pointRef2 = r2.featureRef;
  } else if (operation.mode === 'TWO_PLANES') {
    if (!operation.plane1 || !operation.plane2) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_LINE TWO_PLANES requires both plane1 and plane2.',
      };
    }
    const p1 = resolveHeadlessPlaneToDatumRef({
      spec: operation.plane1,
      ctx,
      resolvedFaceRef: namedRefs?.plane1Face,
      label: 'DATUM_LINE.plane1',
    });
    if (!p1.ok) return p1;
    const p2 = resolveHeadlessPlaneToDatumRef({
      spec: operation.plane2,
      ctx,
      resolvedFaceRef: namedRefs?.plane2Face,
      label: 'DATUM_LINE.plane2',
    });
    if (!p2.ok) return p2;
    if (p1.hasAttachment || p2.hasAttachment) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_LINE TWO_PLANES does not support non-zero plane offset/reversed attachment.',
      };
    }
    planeRef1 = p1.faceRef ?? p1.refId;
    planeRef2 = p2.faceRef ?? p2.refId;
  } else if (operation.mode === 'CYLINDER_AXIS' || operation.mode === 'EDGE') {
    const resolved = namedRefs?.target;
    if (!resolved) {
      return {
        ok: false,
        code: 'TOPO_REF_MISSING',
        message: `DATUM_LINE ${operation.mode} requires a resolved target selector.`,
      };
    }
    targetRef = structuredClone(resolved);
  } else if (operation.mode === 'POINT_NORMAL') {
    if (!operation.point1) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_LINE POINT_NORMAL requires point1.',
      };
    }
    const r1 = resolveHeadlessPointRefToFeatureRef({
      ref: operation.point1,
      ctx,
      resolvedVertexRef: namedRefs?.point1Vertex,
      label: 'DATUM_LINE.point1',
    });
    if (!r1.ok) return r1;
    pointRef1 = r1.featureRef;

    if (operation.normalPlane) {
      const np = resolveHeadlessPlaneToDatumRef({
        spec: operation.normalPlane,
        ctx,
        resolvedFaceRef: namedRefs?.normalPlaneFace,
        label: 'DATUM_LINE.normalPlane',
      });
      if (!np.ok) return np;
      normalRef = np.faceRef ?? np.refId;
    } else if (operation.normalDirection) {
      if (!isFiniteVec3(operation.normalDirection)) {
        return {
          ok: false,
          code: 'DATUM_PARAMS_INVALID',
          message: 'DATUM_LINE POINT_NORMAL normalDirection must be a finite 3D vector.',
        };
      }
      const len = Math.hypot(
        operation.normalDirection.x,
        operation.normalDirection.y,
        operation.normalDirection.z
      );
      if (len <= 1e-9) {
        return {
          ok: false,
          code: 'DATUM_PARAMS_INVALID',
          message: 'DATUM_LINE POINT_NORMAL normalDirection must be non-zero.',
        };
      }
      // Represent explicit point + direction cleanly as TWO_POINTS if pointRef1 is a Vector3D,
      // or evaluate via normalized vector directly on origin+direction fallback.
      const dir = {
        x: operation.normalDirection.x / len,
        y: operation.normalDirection.y / len,
        z: operation.normalDirection.z / len,
      };
      const basePt =
        typeof pointRef1 === 'object' && 'x' in pointRef1
          ? pointRef1
          : typeof pointRef1 === 'string' && pointRef1 === 'origin'
            ? { x: 0, y: 0, z: 0 }
            : typeof pointRef1 === 'string'
              ? ctx.evaluatedDatumPoints.get(pointRef1)?.position
              : undefined;
      if (basePt) {
        effectiveMode = 'TWO_POINTS';
        pointRef2 = {
          x: basePt.x + dir.x * displayLength,
          y: basePt.y + dir.y * displayLength,
          z: basePt.z + dir.z * displayLength,
        };
      } else {
        return {
          ok: false,
          code: 'DATUM_PARAMS_INVALID',
          message:
            'DATUM_LINE POINT_NORMAL with normalDirection requires POINT3D or DATUM_POINT point1; use normalPlane for VERTEX.',
        };
      }
    } else {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: 'DATUM_LINE POINT_NORMAL requires normalPlane or normalDirection.',
      };
    }
  }

  const feature: DatumLineFeature = {
    id: featureId,
    name: operation.name ?? `DatumLine_${featureId}`,
    type: 'DATUM_LINE',
    isVisible: true,
    isSuppressed: false,
    ...(baseFeatureId && (targetRef || (typeof planeRef1 === 'object') || (typeof planeRef2 === 'object'))
      ? { parentFeatureId: baseFeatureId }
      : {}),
    mode: effectiveMode,
    ...(pointRef1 !== undefined ? { pointRef1 } : {}),
    ...(pointRef2 !== undefined ? { pointRef2 } : {}),
    ...(planeRef1 !== undefined ? { planeRef1 } : {}),
    ...(planeRef2 !== undefined ? { planeRef2 } : {}),
    ...(targetRef !== undefined ? { targetRef } : {}),
    ...(normalRef !== undefined ? { normalRef } : {}),
    ...(operation.isReversed ? { isReversed: true } : {}),
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: 1 },
    displayLength,
  };

  try {
    const pose = evaluateDatumLine(feature, ctx);
    feature.origin = { ...pose.origin };
    feature.direction = { ...pose.direction };
    return { ok: true, feature, pose };
  } catch (err) {
    return {
      ok: false,
      code: 'DATUM_PARAMS_INVALID',
      message: formatErrorMessage(err),
    };
  }
}

function buildDatumLineData(
  featureId: string,
  mode: HeadlessDatumLineOperation['mode'],
  pose: EvaluatedDatumLinePose,
  displayLength: number
): Record<string, unknown> {
  return {
    featureId,
    kind: 'DATUM_LINE',
    mode,
    origin: { ...pose.origin },
    direction: { ...pose.direction },
    displayLength,
  };
}

export const datumLineAdapter: HeadlessOperationAdapter<
  HeadlessDatumLineOperation,
  TopoDS_Shape | null
> = {
  type: 'DATUM_LINE',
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

    if (operation.point1?.kind === 'VERTEX') {
      const r = resolveOne(operation.point1.selector, 'VERTEX', 'point1Vertex', 'DATUM_LINE.point1');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.point2?.kind === 'VERTEX') {
      const r = resolveOne(operation.point2.selector, 'VERTEX', 'point2Vertex', 'DATUM_LINE.point2');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.plane1?.kind === 'FACE') {
      const r = resolveOne(operation.plane1.selector, 'FACE', 'plane1Face', 'DATUM_LINE.plane1');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.plane2?.kind === 'FACE') {
      const r = resolveOne(operation.plane2.selector, 'FACE', 'plane2Face', 'DATUM_LINE.plane2');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.normalPlane?.kind === 'FACE') {
      const r = resolveOne(
        operation.normalPlane.selector,
        'FACE',
        'normalPlaneFace',
        'DATUM_LINE.normalPlane'
      );
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.mode === 'CYLINDER_AXIS' && operation.target) {
      const r = resolveOne(operation.target, 'FACE', 'target', 'DATUM_LINE.target');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
    }
    if (operation.mode === 'EDGE' && operation.target) {
      const r = resolveOne(operation.target, 'EDGE', 'target', 'DATUM_LINE.target');
      if (!r.ok) return { ok: false, refs, outcomes, errorCode: r.errorCode, errorMessage: r.errorMessage };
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
    const featureId = getDatumLineFeatureId(commandId, operation);
    const built = buildEvaluatedDatumLine({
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
      data: buildDatumLineData(featureId, operation.mode, built.pose, built.feature.displayLength ?? 120),
    };
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    if (!oc) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: 'DATUM_LINE buildFeature requires an OpenCASCADE instance.',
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
      const featureId = getDatumLineFeatureId(commandId, operation);
      const built = buildEvaluatedDatumLine({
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
    const feat = bodyFeatures.find(
      (f): f is DatumLineFeature => f.type === 'DATUM_LINE' && f.id === featureId
    );
    const displayLength = feat?.displayLength ?? operation.displayLength ?? 120;
    const pose = dagMetadata?.evaluatedDatumLines?.[featureId];
    if (pose) {
      return buildDatumLineData(featureId, operation.mode, pose, displayLength);
    }
    if (!feat) return undefined;
    return buildDatumLineData(
      featureId,
      operation.mode,
      {
        origin: feat.origin,
        direction: feat.direction,
      },
      displayLength
    );
  },
};
