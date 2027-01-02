/**
 * Headless Geometry Transaction Pipeline — GROOVE 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/grooveAdapter.ts
 *
 * 支援在既有實體上進行旋轉除料（Groove / Cut Revolve），
 * 支援標準基準軸、草圖局部軸與 LINE_2D 建構中心線軸。
 * COMMIT 一次原子化回傳 [SketchFeature, GrooveFeature]，
 * 失敗、輪廓跨軸或切空時由 Evidence Gate / TransactionEngine 自動回滾。
 */

import type { GrooveFeature, SketchFeature } from '../../../../types/features';
import type { HeadlessGrooveOperation } from '../../../../types/headless';
import { cutShapes } from '../../operations/booleanOps';
import { makeRevol } from '../../operations/makeRevol';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';
import {
  buildHeadlessSketchFeature,
  resolveReferencedSketchFeature,
} from '../sketchProfileBuilder';
import {
  attachRevolveAxisToSketch,
  buildProfileCompoundOrFace,
  validateRevolveAngle,
} from './revolveAdapter';

export const GROOVE_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
  maxVolumeDelta: 0,
};

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function getGrooveFeatureId(commandId: string, operation: HeadlessGrooveOperation): string {
  return operation.featureId ?? `groove-${commandId}`;
}

function getSketchId(featureId: string, operation: HeadlessGrooveOperation): string {
  return operation.sketchId ?? `sketch-${featureId}`;
}

export const grooveAdapter: HeadlessOperationAdapter<HeadlessGrooveOperation> = {
  type: 'GROOVE',
  requiresBaseSolid: true,
  evidenceGateRules: GROOVE_EVIDENCE_GATE_RULES,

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
        errorMessage: 'GROOVE requires plane when profile is not SKETCH_REF.',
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
        errorMessage: `GROOVE plane selector must have subType "FACE", received "${operation.plane.selector.subType}".`,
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
        errorMessage: 'GROOVE plane FACE selector resolved to zero faces.',
      };
    }

    if (res.refs.length > 1) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        errorMessage: `GROOVE plane FACE selector must resolve to exactly 1 face (got ${res.refs.length}).`,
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
    const angleErr = validateRevolveAngle(operation.angle, 'GROOVE');
    if (angleErr) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: angleErr,
      };
    }

    const effectiveAngle = operation.angle ?? 360;
    const isReversed = operation.isReversed ?? false;
    const featureId = getGrooveFeatureId(commandId, operation);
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
          message: 'GROOVE requires plane when profile is not SKETCH_REF.',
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

    const axisRes = attachRevolveAxisToSketch(baseSketchFeature, operation.axis, 'GROOVE');
    if (!axisRes.ok) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: axisRes.message,
      };
    }

    const sketchFeature = axisRes.sketchFeature;
    const profileRes = buildProfileCompoundOrFace(oc, sketchFeature, 'GROOVE', scope);
    if (!profileRes.ok) {
      return profileRes;
    }

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);

    let toolGroove;
    try {
      toolGroove = scope.track(
        makeRevol(
          oc,
          {
            profileShape: profileRes.profileShape,
            axisRef: axisRes.axisRef,
            angle: effectiveAngle,
            isReversed,
            sketchPlane: sketchFeature.plane,
            sketchEntities: sketchFeature.entities,
            baseShape: clonedBase,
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

    try {
      const cutResult = cutShapes(oc, clonedBase, toolGroove, scope);
      scope.track(cutResult);
      return {
        ok: true,
        shape: cutResult,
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
    const angleErr = validateRevolveAngle(operation.angle, 'GROOVE');
    if (angleErr) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: angleErr,
      };
    }

    const featureId = getGrooveFeatureId(commandId, operation);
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
      const axisRes = attachRevolveAxisToSketch(refRes.feature, operation.axis, 'GROOVE');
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
            'GROOVE with SKETCH_REF requires a named axis string (e.g. axis-x, axis-y, axis-z, u-axis, v-axis, or an existing construction line entity id).',
        };
      }
      const grooveFeature: GrooveFeature = {
        id: featureId,
        name: operation.name ?? `Groove_${featureId}`,
        type: 'GROOVE',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: refRes.feature.id,
        sketchId: refRes.feature.id,
        axisRef: axisRes.axisRef,
        angle: operation.angle ?? 360,
        isReversed: operation.isReversed ?? false,
      };
      return {
        ok: true,
        featureId,
        feature: grooveFeature,
      };
    }

    if (!operation.plane) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: 'GROOVE requires plane when profile is not SKETCH_REF.',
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

    const axisRes = attachRevolveAxisToSketch(sketchRes.feature, operation.axis, 'GROOVE');
    if (!axisRes.ok) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: axisRes.message,
      };
    }

    const grooveFeature: GrooveFeature = {
      id: featureId,
      name: operation.name ?? `Groove_${featureId}`,
      type: 'GROOVE',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: sketchId,
      sketchId,
      axisRef: axisRes.axisRef,
      angle: operation.angle ?? 360,
      isReversed: operation.isReversed ?? false,
    };

    return {
      ok: true,
      featureId,
      features: [axisRes.sketchFeature, grooveFeature],
    };
  },
};
