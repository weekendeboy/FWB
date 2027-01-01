/**
 * Headless Geometry Transaction Pipeline — REVOLVE 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/revolveAdapter.ts
 *
 * 支援從完全空白的 DocumentTree（無基底實體）起手建立第一個旋轉實體，
 * 或在既有實體上新增旋轉凸台（Boss）並透過 fuseShapes 聯集。
 * 支援標準基準軸、草圖局部軸與 LINE_2D 建構中心線軸。
 * COMMIT 一次原子化回傳 [SketchFeature, RevolveFeature]。
 */

import type { RevolveFeature, SketchFeature } from '../../../../types/features';
import type {
  HeadlessRevolveAxisSpec,
  HeadlessRevolveOperation,
} from '../../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type { SketchLineEntity } from '../../../../types/sketch';
import type { OCCTScope } from '../../OCCTScope';
import { fuseShapes } from '../../operations/booleanOps';
import { makeRevol } from '../../operations/makeRevol';
import { makeWireFaces } from '../../operations/makeWireFace';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';
import {
  buildHeadlessSketchFeature,
  resolveReferencedSketchFeature,
} from '../sketchProfileBuilder';

const MIN_AXIS_LENGTH_EPS = 1e-6;

export const REVOLVE_EVIDENCE_GATE_RULES: EvidenceGateRules = {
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

function getRevolveFeatureId(commandId: string, operation: HeadlessRevolveOperation): string {
  return operation.featureId ?? `revolve-${commandId}`;
}

function getSketchId(featureId: string, operation: HeadlessRevolveOperation): string {
  return operation.sketchId ?? `sketch-${featureId}`;
}

export function validateRevolveAngle(angle: number | undefined, opLabel: string): string | null {
  const effectiveAngle = angle ?? 360;
  if (!Number.isFinite(effectiveAngle) || effectiveAngle <= 0 || effectiveAngle > 360) {
    return `${opLabel} angle must be a finite number strictly in (0, 360] (got ${String(angle)}).`;
  }
  return null;
}

export function attachRevolveAxisToSketch(
  sketchFeature: SketchFeature,
  axis: HeadlessRevolveAxisSpec,
  opLabel: string
): { ok: true; axisRef: string; sketchFeature: SketchFeature } | { ok: false; message: string } {
  if (typeof axis === 'string') {
    return { ok: true, axisRef: axis, sketchFeature };
  }

  const { start, end } = axis;
  if (
    !Number.isFinite(start.x) ||
    !Number.isFinite(start.y) ||
    !Number.isFinite(end.x) ||
    !Number.isFinite(end.y)
  ) {
    return {
      ok: false,
      message: `${opLabel} LINE_2D axis start/end coordinates must be finite numbers.`,
    };
  }

  const dist = Math.hypot(end.x - start.x, end.y - start.y);
  if (!Number.isFinite(dist) || dist <= MIN_AXIS_LENGTH_EPS) {
    return {
      ok: false,
      message: `${opLabel} LINE_2D axis length must be greater than ${MIN_AXIS_LENGTH_EPS} (got ${String(dist)}).`,
    };
  }

  const axisEntityId = `${sketchFeature.id}-axis`;
  const axisEntity: SketchLineEntity = {
    id: axisEntityId,
    type: 'LINE',
    isConstruction: true,
    start: { x: start.x, y: start.y },
    end: { x: end.x, y: end.y },
  };

  return {
    ok: true,
    axisRef: axisEntityId,
    sketchFeature: {
      ...sketchFeature,
      entities: {
        ...sketchFeature.entities,
        [axisEntityId]: axisEntity,
      },
    },
  };
}

export function buildProfileCompoundOrFace(
  oc: OpenCascadeInstance,
  sketchFeature: SketchFeature,
  opLabel: string,
  scope: OCCTScope
):
  | { ok: true; profileShape: TopoDS_Shape }
  | { ok: false; code: 'PRECHECK_FAILED' | 'KERNEL_EXECUTION_FAILED'; message: string } {
  try {
    const faces = makeWireFaces(
      oc,
      sketchFeature.entities,
      sketchFeature.plane,
      scope
    );
    if (faces.length === 0) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `${opLabel} sketch profile produced no valid closed faces.`,
      };
    }
    if (faces.length === 1) {
      return { ok: true, profileShape: faces[0] };
    }
    if (
      typeof oc.BRep_Builder !== 'function' ||
      typeof oc.TopoDS_Compound !== 'function'
    ) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: `OCCT compound builder constructors are unavailable for multi-face ${opLabel} profile.`,
      };
    }
    const builder = scope.track(new oc.BRep_Builder());
    const compound = scope.track(new oc.TopoDS_Compound());
    builder.MakeCompound(compound);
    for (const face of faces) {
      builder.Add(compound, face);
    }
    return { ok: true, profileShape: compound };
  } catch (err) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: formatErrorMessage(err),
    };
  }
}

export const revolveAdapter: HeadlessOperationAdapter<
  HeadlessRevolveOperation,
  TopoDS_Shape | null
> = {
  type: 'REVOLVE',
  requiresBaseSolid: false,
  evidenceGateRules: REVOLVE_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
    if (operation.profile.kind === 'SKETCH_REF') {
      return {
        ok: true,
        refs: [],
        outcomes: [],
      };
    }

    if (!operation.plane) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'PRECHECK_FAILED',
        errorMessage: 'REVOLVE requires plane when profile is not SKETCH_REF.',
      };
    }

    if (operation.plane.kind === 'DEFAULT_PLANE' || operation.plane.kind === 'DATUM_PLANE') {
      return {
        ok: true,
        refs: [],
        outcomes: [],
      };
    }

    if (operation.plane.selector.subType !== 'FACE') {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: `REVOLVE plane selector must have subType "FACE", received "${operation.plane.selector.subType}".`,
      };
    }

    if (!baseShape || baseShape.IsNull()) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'REVOLVE with plane kind "FACE" requires an existing base solid shape.',
      };
    }

    const res = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [operation.plane.selector]);
    if (!res.ok) {
      return res;
    }

    if (res.refs.length === 0) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'REVOLVE plane FACE selector resolved to zero faces.',
      };
    }

    if (res.refs.length > 1) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        errorMessage: `REVOLVE plane FACE selector must resolve to exactly 1 face (got ${res.refs.length}).`,
      };
    }

    return {
      ok: true,
      refs: res.refs,
      outcomes: res.outcomes,
      namedRefs: {
        supportFace: res.refs[0],
      },
    };
  },

  preview({ oc, commandId, baseShape, operation, resolvedRefs, namedRefs, bodyFeatures, scope }) {
    const angleErr = validateRevolveAngle(operation.angle, 'REVOLVE');
    if (angleErr) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: angleErr,
      };
    }

    const effectiveAngle = operation.angle ?? 360;
    const isReversed = operation.isReversed ?? false;
    const featureId = getRevolveFeatureId(commandId, operation);
    const sketchId = getSketchId(featureId, operation);
    const supportFaceRef = namedRefs?.supportFace ?? resolvedRefs[0];

    let baseSketchFeature: SketchFeature;
    if (operation.profile.kind === 'SKETCH_REF') {
      const refRes = resolveReferencedSketchFeature(bodyFeatures, operation.profile);
      if (!refRes.ok) {
        return {
          ok: false,
          code: refRes.code,
          message: refRes.message,
        };
      }
      baseSketchFeature = refRes.feature;
    } else {
      if (!operation.plane) {
        return {
          ok: false,
          code: 'PRECHECK_FAILED',
          message: 'REVOLVE requires plane when profile is not SKETCH_REF.',
        };
      }
      const sketchRes = buildHeadlessSketchFeature({
        sketchId,
        name: `Sketch_${featureId}`,
        planeSpec: operation.plane,
        profile: operation.profile,
        oc,
        baseShape,
        supportFaceRef,
        bodyFeatures,
        scope,
      });

      if (!sketchRes.ok) {
        return {
          ok: false,
          code: sketchRes.code,
          message: sketchRes.message,
        };
      }
      baseSketchFeature = sketchRes.feature;
    }

    const axisRes = attachRevolveAxisToSketch(baseSketchFeature, operation.axis, 'REVOLVE');
    if (!axisRes.ok) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: axisRes.message,
      };
    }

    const sketchFeature = axisRes.sketchFeature;
    const profileRes = buildProfileCompoundOrFace(oc, sketchFeature, 'REVOLVE', scope);
    if (!profileRes.ok) {
      return profileRes;
    }

    let toolRevol: TopoDS_Shape;
    try {
      toolRevol = scope.track(
        makeRevol(
          oc,
          {
            profileShape: profileRes.profileShape,
            axisRef: axisRes.axisRef,
            angle: effectiveAngle,
            isReversed,
            sketchPlane: sketchFeature.plane,
            sketchEntities: sketchFeature.entities,
            baseShape: baseShape && !baseShape.IsNull() ? baseShape : undefined,
          },
          scope
        )
      );
    } catch (err) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: formatErrorMessage(err),
      };
    }

    const shouldMerge =
      baseShape !== null && !baseShape.IsNull() && operation.mergeSolids !== false;
    if (!shouldMerge) {
      return {
        ok: true,
        shape: toolRevol,
      };
    }

    try {
      const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
      const fused = fuseShapes(oc, clonedBase, toolRevol, scope);
      scope.track(fused);
      return {
        ok: true,
        shape: fused,
      };
    } catch (err) {
      return {
        ok: false,
        code: 'KERNEL_EXECUTION_FAILED',
        message: formatErrorMessage(err),
      };
    }
  },

  buildFeature({ commandId, baseFeatureId, operation, resolvedRefs, namedRefs, oc, baseShape, bodyFeatures }) {
    const angleErr = validateRevolveAngle(operation.angle, 'REVOLVE');
    if (angleErr) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: angleErr,
      };
    }

    const featureId = getRevolveFeatureId(commandId, operation);
    const sketchId = getSketchId(featureId, operation);
    const supportFaceRef = namedRefs?.supportFace ?? resolvedRefs[0];

    if (operation.profile.kind === 'SKETCH_REF') {
      const refRes = resolveReferencedSketchFeature(bodyFeatures, operation.profile);
      if (!refRes.ok) {
        return {
          ok: false,
          code: refRes.code,
          message: refRes.message,
        };
      }
      const axisRes = attachRevolveAxisToSketch(refRes.feature, operation.axis, 'REVOLVE');
      if (!axisRes.ok) {
        return {
          ok: false,
          code: 'PRECHECK_FAILED',
          message: axisRes.message,
        };
      }
      if (typeof operation.axis !== 'string') {
        return {
          ok: false,
          code: 'SKETCH_PARAMS_INVALID',
          message:
            'REVOLVE with SKETCH_REF requires a named axis string (e.g. axis-x, axis-y, axis-z, u-axis, v-axis, or an existing construction line entity id).',
        };
      }
      const revolveFeature: RevolveFeature = {
        id: featureId,
        name: operation.name ?? `Revolve_${featureId}`,
        type: 'REVOLVE',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: refRes.feature.id,
        sketchId: refRes.feature.id,
        axisRef: axisRes.axisRef,
        angle: operation.angle ?? 360,
        isReversed: operation.isReversed ?? false,
        ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
      };
      return {
        ok: true,
        featureId,
        feature: revolveFeature,
      };
    }

    if (!operation.plane) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: 'REVOLVE requires plane when profile is not SKETCH_REF.',
      };
    }

    const sketchRes = buildHeadlessSketchFeature({
      sketchId,
      name: `Sketch_${featureId}`,
      planeSpec: operation.plane,
      profile: operation.profile,
      baseFeatureId: baseFeatureId || undefined,
      oc,
      baseShape,
      supportFaceRef,
      bodyFeatures,
    });

    if (!sketchRes.ok) {
      return {
        ok: false,
        code: sketchRes.code,
        message: sketchRes.message,
      };
    }

    const axisRes = attachRevolveAxisToSketch(sketchRes.feature, operation.axis, 'REVOLVE');
    if (!axisRes.ok) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: axisRes.message,
      };
    }

    const revolveFeature: RevolveFeature = {
      id: featureId,
      name: operation.name ?? `Revolve_${featureId}`,
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: sketchId,
      sketchId,
      axisRef: axisRes.axisRef,
      angle: operation.angle ?? 360,
      isReversed: operation.isReversed ?? false,
      ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
    };

    return {
      ok: true,
      featureId,
      features: [axisRes.sketchFeature, revolveFeature],
    };
  },
};
