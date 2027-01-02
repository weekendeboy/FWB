/**
 * Headless Geometry Transaction Pipeline — HELIX 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/helixAdapter.ts
 *
 * 支援 3D 螺旋曲線建構（PITCH_AND_REVOLUTIONS / HEIGHT_AND_REVOLUTIONS / HEIGHT_AND_PITCH / VARIABLE_PITCH），
 * 重用 makeHelix 與 DAGEngine（producesSolid: false，不覆蓋 Body tipFeatureId）。
 * PREVIEW 產出之 TopoDS_Wire 納入呼叫端 OCCTScope 自動釋放，確保零記憶體洩漏。
 */

import type {
  HelixCurveFeature,
  HelixDefinitionMode,
  VariablePitchRegion,
} from '../../../../types/features';
import type {
  HeadlessErrorCode,
  HeadlessHelixOperation,
} from '../../../../types/headless';
import type { BoundingBox3D, Vector3D } from '../../../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import { OCCTScope } from '../../OCCTScope';
import { makeHelix, resolveHelixParameters } from '../../operations/makeHelix';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  resolveHeadlessPlaneToDatumRef,
  resolveSingleTopoSelector,
} from './datumGeometryHelper';

function getHelixFeatureId(commandId: string, op: HeadlessHelixOperation): string {
  return op.featureId ?? `helix-${commandId}`;
}

function computeWireBoundingBox(
  oc: OpenCascadeInstance,
  wire: TopoDS_Shape,
  scope: OCCTScope
): BoundingBox3D | null {
  if (typeof oc.Bnd_Box_1 !== 'function' || !oc.BRepBndLib || typeof oc.BRepBndLib.Add !== 'function') {
    return null;
  }
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(wire, box, false);
  if (box.IsVoid()) return null;
  const cMin = scope.track(box.CornerMin());
  const cMax = scope.track(box.CornerMax());
  return {
    min: { x: cMin.X(), y: cMin.Y(), z: cMin.Z() },
    max: { x: cMax.X(), y: cMax.Y(), z: cMax.Z() },
  };
}

function computeSampledPolylineLength(points: readonly Vector3D[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    total += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }
  return total;
}

function buildHelixFeatureNode(params: {
  featureId: string;
  baseFeatureId: string;
  operation: HeadlessHelixOperation;
  namedRefs?: Record<string, TopoSubShapeRef>;
  ctx: ReturnType<typeof buildDatumEvalContextFromFeatures>;
}):
  | { ok: true; feature: HelixCurveFeature }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { featureId, baseFeatureId, operation, namedRefs, ctx } = params;

  if (!Number.isFinite(operation.radius) || operation.radius <= 1e-4) {
    return {
      ok: false,
      code: 'HELIX_PARAMS_INVALID',
      message: `HELIX radius must be a finite number > 0.0001 (got ${String(operation.radius)}).`,
    };
  }

  if (
    operation.taperAngleDeg !== undefined &&
    (!Number.isFinite(operation.taperAngleDeg) ||
      Math.abs(operation.taperAngleDeg) >= 85)
  ) {
    return {
      ok: false,
      code: 'HELIX_PARAMS_INVALID',
      message: `HELIX taperAngleDeg must be strictly within (-85, 85) (got ${String(operation.taperAngleDeg)}).`,
    };
  }

  let basePlaneOrFaceRef: string | TopoSubShapeRef = 'plane-front';
  if (operation.basePlane) {
    const planeRes = resolveHeadlessPlaneToDatumRef({
      spec: operation.basePlane,
      ctx,
      resolvedFaceRef: namedRefs?.baseFace,
      label: 'HELIX.basePlane',
    });
    if (!planeRes.ok) return planeRes;
    if (planeRes.hasAttachment) {
      return {
        ok: false,
        code: 'HELIX_PARAMS_INVALID',
        message: 'HELIX.basePlane does not support non-zero offset/reversed attachment; create a DATUM_PLANE first.',
      };
    }
    basePlaneOrFaceRef = planeRes.faceRef ?? planeRes.refId ?? 'plane-front';
  }

  let definitionMode: HelixDefinitionMode = 'PITCH_AND_REVOLUTIONS';
  let pitch = operation.pitch ?? 5;
  let height = operation.height ?? 20;
  let revolutions = operation.revolutions ?? 4;
  let isVariablePitch = false;
  let variablePitchRegions: VariablePitchRegion[] | undefined;

  if (operation.definitionMode === 'PITCH_AND_REVOLUTIONS') {
    if (!Number.isFinite(operation.pitch) || (operation.pitch as number) <= 0) {
      return {
        ok: false,
        code: 'HELIX_PARAMS_INVALID',
        message: 'HELIX PITCH_AND_REVOLUTIONS requires pitch > 0.',
      };
    }
    if (!Number.isFinite(operation.revolutions) || (operation.revolutions as number) <= 0) {
      return {
        ok: false,
        code: 'HELIX_PARAMS_INVALID',
        message: 'HELIX PITCH_AND_REVOLUTIONS requires revolutions > 0.',
      };
    }
    definitionMode = 'PITCH_AND_REVOLUTIONS';
    pitch = operation.pitch as number;
    revolutions = operation.revolutions as number;
    height = pitch * revolutions;
  } else if (operation.definitionMode === 'HEIGHT_AND_REVOLUTIONS') {
    if (!Number.isFinite(operation.height) || (operation.height as number) <= 0) {
      return {
        ok: false,
        code: 'HELIX_PARAMS_INVALID',
        message: 'HELIX HEIGHT_AND_REVOLUTIONS requires height > 0.',
      };
    }
    if (!Number.isFinite(operation.revolutions) || (operation.revolutions as number) <= 0) {
      return {
        ok: false,
        code: 'HELIX_PARAMS_INVALID',
        message: 'HELIX HEIGHT_AND_REVOLUTIONS requires revolutions > 0.',
      };
    }
    definitionMode = 'HEIGHT_AND_REVOLUTIONS';
    height = operation.height as number;
    revolutions = operation.revolutions as number;
    pitch = height / revolutions;
  } else if (operation.definitionMode === 'HEIGHT_AND_PITCH') {
    if (!Number.isFinite(operation.height) || (operation.height as number) <= 0) {
      return {
        ok: false,
        code: 'HELIX_PARAMS_INVALID',
        message: 'HELIX HEIGHT_AND_PITCH requires height > 0.',
      };
    }
    if (!Number.isFinite(operation.pitch) || (operation.pitch as number) <= 0) {
      return {
        ok: false,
        code: 'HELIX_PARAMS_INVALID',
        message: 'HELIX HEIGHT_AND_PITCH requires pitch > 0.',
      };
    }
    definitionMode = 'HEIGHT_AND_PITCH';
    height = operation.height as number;
    pitch = operation.pitch as number;
    revolutions = height / pitch;
  } else if (operation.definitionMode === 'VARIABLE_PITCH') {
    const regs = operation.variablePitchRegions;
    if (!Array.isArray(regs) || regs.length < 2) {
      return {
        ok: false,
        code: 'HELIX_PARAMS_INVALID',
        message: 'HELIX VARIABLE_PITCH requires variablePitchRegions with at least 2 entries.',
      };
    }
    variablePitchRegions = [];
    let prevRev = -Infinity;
    for (let i = 0; i < regs.length; i += 1) {
      const r = regs[i];
      if (!Number.isFinite(r.revolution) || r.revolution < 0 || r.revolution <= prevRev) {
        return {
          ok: false,
          code: 'HELIX_PARAMS_INVALID',
          message: `HELIX variablePitchRegions[${i}].revolution must be strictly increasing and >= 0.`,
        };
      }
      if (!Number.isFinite(r.pitch) || r.pitch <= 0) {
        return {
          ok: false,
          code: 'HELIX_PARAMS_INVALID',
          message: `HELIX variablePitchRegions[${i}].pitch must be > 0.`,
        };
      }
      const regRadius =
        r.diameter !== undefined ? r.diameter / 2 : operation.radius;
      if (!Number.isFinite(regRadius) || regRadius <= 1e-4) {
        return {
          ok: false,
          code: 'HELIX_PARAMS_INVALID',
          message: `HELIX variablePitchRegions[${i}].diameter must be > 0.0002.`,
        };
      }
      prevRev = r.revolution;
      variablePitchRegions.push({
        revolution: r.revolution,
        pitch: r.pitch,
        radius: regRadius,
      });
    }
    isVariablePitch = true;
    definitionMode = 'PITCH_AND_REVOLUTIONS';
    revolutions = variablePitchRegions[variablePitchRegions.length - 1].revolution;
    pitch = variablePitchRegions[0].pitch;
    height = pitch * revolutions;
  }

  const feature: HelixCurveFeature = {
    id: featureId,
    name: operation.name ?? `Helix_${featureId}`,
    type: 'HELIX',
    isVisible: true,
    isSuppressed: false,
    ...(baseFeatureId && typeof basePlaneOrFaceRef === 'object'
      ? { parentFeatureId: baseFeatureId }
      : {}),
    definitionMode,
    basePlaneOrFaceRef,
    ...(operation.center2D ? { centerOffset: { u: operation.center2D.x, v: operation.center2D.y } } : {}),
    radius: operation.radius,
    pitch,
    height,
    revolutions,
    startAngleDeg: operation.startAngleDeg ?? 0,
    handedness: operation.handedness ?? 'RIGHT_HAND',
    ...(operation.taperAngleDeg !== undefined ? { taperAngleDeg: operation.taperAngleDeg } : {}),
    ...(operation.taperOutward !== undefined ? { taperOutward: operation.taperOutward } : {}),
    ...(isVariablePitch ? { isVariablePitch: true, variablePitchRegions } : {}),
    ...(operation.reverseDirection ? { isReversed: true } : {}),
  };

  return { ok: true, feature };
}

export const helixAdapter: HeadlessOperationAdapter<
  HeadlessHelixOperation,
  TopoDS_Shape | null
> = {
  type: 'HELIX',
  requiresBaseSolid: false,
  producesSolid: false,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    if (!operation.basePlane || operation.basePlane.kind !== 'FACE') {
      return { ok: true, refs: [], outcomes: [] };
    }
    const res = resolveSingleTopoSelector({
      oc,
      baseShape,
      baseFeatureId,
      selector: operation.basePlane.selector,
      expectedSubType: 'FACE',
      label: 'HELIX.basePlane',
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
      namedRefs: { baseFace: res.ref },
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
    const featureId = getHelixFeatureId(commandId, operation);
    const built = buildHelixFeatureNode({
      featureId,
      baseFeatureId: '',
      operation,
      namedRefs,
      ctx,
    });
    if (!built.ok) {
      return { ok: false, code: built.code, message: built.message };
    }

    try {
      const helixRes = makeHelix(
        built.feature,
        {
          oc,
          currentSolid: baseShape && !baseShape.IsNull() ? baseShape : undefined,
          evaluatedDatumPlanes: ctx.evaluatedDatumPlanes,
          evaluatedDatumLines: ctx.evaluatedDatumLines,
          evaluatedCoordSystems: ctx.evaluatedCoordSystems,
          resolveShapeByFeatureId: (id) => getFeatureShape?.(id),
        },
        scope
      );
      scope.track(helixRes.wire);
      const boundingBox = computeWireBoundingBox(oc, helixRes.wire, scope);
      const startPoint = helixRes.samplePoints[0] ?? helixRes.frame.origin;
      const endPoint =
        helixRes.samplePoints[helixRes.samplePoints.length - 1] ?? helixRes.frame.origin;
      const approxLength = computeSampledPolylineLength(helixRes.samplePoints);

      return {
        ok: true,
        shape: null,
        data: {
          featureId,
          kind: 'HELIX',
          definitionMode: operation.definitionMode,
          radius: helixRes.params.radius,
          pitch: helixRes.params.pitch,
          height: helixRes.params.height,
          revolutions: helixRes.params.revolutions,
          handedness: helixRes.params.handedness,
          approxLength,
          sampleCount: helixRes.samplePoints.length,
          startPoint,
          endPoint,
          boundingBox,
        },
      };
    } catch (err) {
      const msg = formatErrorMessage(err);
      const isParamErr =
        msg.includes('必須') || msg.includes('不可') || msg.includes('半徑') || msg.includes('螺距');
      return {
        ok: false,
        code: isParamErr ? 'HELIX_PARAMS_INVALID' : 'HELIX_KERNEL_FAILED',
        message: msg,
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, namedRefs, oc, baseShape, bodyFeatures }) {
    if (!oc) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: 'HELIX buildFeature requires an OpenCASCADE instance.',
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
      const featureId = getHelixFeatureId(commandId, operation);
      const built = buildHelixFeatureNode({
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

  extractCommitData({ oc, featureId, operation, bodyFeatures, getFeatureShape, scope }) {
    const feat = bodyFeatures.find(
      (f): f is HelixCurveFeature => f.type === 'HELIX' && f.id === featureId
    );
    const wire = getFeatureShape(featureId);
    if (!feat || !wire || wire.IsNull()) return undefined;
    const resolved = resolveHelixParameters(feat);
    const boundingBox = computeWireBoundingBox(oc, wire, scope);
    return {
      featureId,
      kind: 'HELIX',
      definitionMode: operation.definitionMode,
      radius: resolved.radius,
      pitch: resolved.pitch,
      height: resolved.height,
      revolutions: resolved.revolutions,
      handedness: resolved.handedness,
      boundingBox,
    };
  },
};
