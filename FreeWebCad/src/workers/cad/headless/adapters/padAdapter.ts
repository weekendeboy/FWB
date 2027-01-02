/**
 * Headless Geometry Transaction Pipeline — PAD 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/padAdapter.ts
 *
 * 支援從完全空白的 DocumentTree（無基底實體）起手建立第一個實體，
 * 或在既有實體的平坦面上長出凸台（Boss）並透過 fuseShapes 聯集。
 * COMMIT 一次原子化回傳 [SketchFeature, PadFeature]。
 */

import type { PadFeature } from '../../../../types/features';
import type { HeadlessPadOperation } from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import { fuseShapes } from '../../operations/booleanOps';
import { makePrism } from '../../operations/makePrism';
import { makeWireFaces } from '../../operations/makeWireFace';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';
import {
  buildHeadlessSketchFeature,
  resolveReferencedSketchFeature,
} from '../sketchProfileBuilder';

export const PAD_EVIDENCE_GATE_RULES: EvidenceGateRules = {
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

function getPadFeatureId(commandId: string, operation: HeadlessPadOperation): string {
  return operation.featureId ?? `pad-${commandId}`;
}

function getSketchId(featureId: string, operation: HeadlessPadOperation): string {
  return operation.sketchId ?? `sketch-${featureId}`;
}

export const padAdapter: HeadlessOperationAdapter<HeadlessPadOperation, TopoDS_Shape | null> = {
  type: 'PAD',
  requiresBaseSolid: false,
  evidenceGateRules: PAD_EVIDENCE_GATE_RULES,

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
        errorMessage: 'PAD requires plane when profile is not SKETCH_REF.',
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
        errorMessage: `PAD plane selector must have subType "FACE", received "${operation.plane.selector.subType}".`,
      };
    }

    if (!baseShape || baseShape.IsNull()) {
      return {
        ok: false,
        refs: [],
        outcomes: [],
        errorCode: 'TOPO_REF_MISSING',
        errorMessage: 'PAD with plane kind "FACE" requires an existing base solid shape.',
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
        errorMessage: 'PAD plane FACE selector resolved to zero faces.',
      };
    }

    if (res.refs.length > 1) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        errorMessage: `PAD plane FACE selector must resolve to exactly 1 face (got ${res.refs.length}).`,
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
    if (!Number.isFinite(operation.depth) || operation.depth <= 0) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `PAD depth must be a finite number greater than 0 (got ${String(operation.depth)}).`,
      };
    }

    if (
      operation.depth2 !== undefined &&
      (!Number.isFinite(operation.depth2) || operation.depth2 <= 0)
    ) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `PAD depth2 must be a finite number greater than 0 when provided (got ${String(operation.depth2)}).`,
      };
    }

    const featureId = getPadFeatureId(commandId, operation);
    const sketchId = getSketchId(featureId, operation);
    const supportFaceRef = namedRefs?.supportFace ?? resolvedRefs[0];

    const isSketchRef = operation.profile.kind === 'SKETCH_REF';
    let sketchFeature;
    if (isSketchRef) {
      const refRes = resolveReferencedSketchFeature(bodyFeatures, operation.profile);
      if (!refRes.ok) {
        return {
          ok: false,
          code: refRes.code,
          message: refRes.message,
        };
      }
      sketchFeature = refRes.feature;
    } else {
      if (!operation.plane) {
        return {
          ok: false,
          code: 'PRECHECK_FAILED',
          message: 'PAD requires plane when profile is not SKETCH_REF.',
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
      sketchFeature = sketchRes.feature;
    }

    let profileShape: TopoDS_Shape;
    try {
      const faces = makeWireFaces(oc, sketchFeature.entities, sketchFeature.plane, scope);
      if (faces.length === 0) {
        return {
          ok: false,
          code: 'PRECHECK_FAILED',
          message: 'PAD sketch profile produced no valid closed faces.',
        };
      }
      if (faces.length === 1) {
        profileShape = faces[0];
      } else {
        if (
          typeof oc.BRep_Builder !== 'function' ||
          typeof oc.TopoDS_Compound !== 'function'
        ) {
          return {
            ok: false,
            code: 'KERNEL_EXECUTION_FAILED',
            message: 'OCCT compound builder constructors are unavailable for multi-face PAD profile.',
          };
        }
        const builder = scope.track(new oc.BRep_Builder());
        const compound = scope.track(new oc.TopoDS_Compound());
        builder.MakeCompound(compound);
        for (const face of faces) {
          builder.Add(compound, face);
        }
        profileShape = compound;
      }
    } catch (err) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: formatErrorMessage(err),
      };
    }

    let toolPrism: TopoDS_Shape;
    try {
      toolPrism = makePrism(
        oc,
        {
          profileShape,
          normal: sketchFeature.plane.normal,
          depth: operation.depth,
          ...(operation.depth2 !== undefined ? { depth2: operation.depth2 } : {}),
          isSymmetric: operation.isSymmetric ?? false,
          isReversed: operation.isReversed ?? false,
          planeOrigin: sketchFeature.plane.origin,
        },
        scope
      );
      scope.track(toolPrism);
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
        shape: toolPrism,
      };
    }

    try {
      const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
      const fused = fuseShapes(oc, clonedBase, toolPrism, scope);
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
    const featureId = getPadFeatureId(commandId, operation);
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
      const padFeature: PadFeature = {
        id: featureId,
        name: operation.name ?? `Pad_${featureId}`,
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: refRes.feature.id,
        sketchId: refRes.feature.id,
        depth: operation.depth,
        ...(operation.depth2 !== undefined ? { depth2: operation.depth2 } : {}),
        isSymmetric: operation.isSymmetric ?? false,
        isReversed: operation.isReversed ?? false,
        ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
      };
      return {
        ok: true,
        featureId,
        feature: padFeature,
      };
    }

    if (!operation.plane) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: 'PAD requires plane when profile is not SKETCH_REF.',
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

    const padFeature: PadFeature = {
      id: featureId,
      name: operation.name ?? `Pad_${featureId}`,
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: sketchId,
      sketchId,
      depth: operation.depth,
      ...(operation.depth2 !== undefined ? { depth2: operation.depth2 } : {}),
      isSymmetric: operation.isSymmetric ?? false,
      isReversed: operation.isReversed ?? false,
      ...(operation.mergeSolids !== undefined ? { mergeSolids: operation.mergeSolids } : {}),
    };

    return {
      ok: true,
      featureId,
      features: [sketchRes.feature, padFeature],
    };
  },
};
