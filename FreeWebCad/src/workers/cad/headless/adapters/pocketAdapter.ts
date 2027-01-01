/**
 * Headless Geometry Transaction Pipeline — POCKET 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/pocketAdapter.ts
 *
 * 支援盲孔與完全貫穿（isThroughAll）除料操作，方向正負號、isThroughAll
 * 與 computePocketStartClearance 行為 100% 對齊 DAGEngine（extrudeHoleRevolveExecutor.ts）。
 * COMMIT 一次原子化回傳 [SketchFeature, PocketFeature]，切空或失敗由 Evidence Gate 攔截並回滾。
 */

import type { PocketFeature } from '../../../../types/features';
import type { HeadlessPocketOperation } from '../../../../types/headless';
import type { TopoDS_Shape } from '../../../../types/occ';
import { cutShapes } from '../../operations/booleanOps';
import { computePocketStartClearance, makePrism } from '../../operations/makePrism';
import { makeWireFaces } from '../../operations/makeWireFace';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';
import {
  buildHeadlessSketchFeature,
  resolveReferencedSketchFeature,
} from '../sketchProfileBuilder';

export const POCKET_EVIDENCE_GATE_RULES: EvidenceGateRules = {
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

function getPocketFeatureId(commandId: string, operation: HeadlessPocketOperation): string {
  return operation.featureId ?? `pocket-${commandId}`;
}

function getSketchId(featureId: string, operation: HeadlessPocketOperation): string {
  return operation.sketchId ?? `sketch-${featureId}`;
}

export const pocketAdapter: HeadlessOperationAdapter<HeadlessPocketOperation> = {
  type: 'POCKET',
  requiresBaseSolid: true,
  evidenceGateRules: POCKET_EVIDENCE_GATE_RULES,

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
        errorMessage: 'POCKET requires plane when profile is not SKETCH_REF.',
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
        errorMessage: `POCKET plane selector must have subType "FACE", received "${operation.plane.selector.subType}".`,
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
        errorMessage: 'POCKET plane FACE selector resolved to zero faces.',
      };
    }

    if (res.refs.length > 1) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        errorMessage: `POCKET plane FACE selector must resolve to exactly 1 face (got ${res.refs.length}).`,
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
    const isThroughAll = operation.isThroughAll ?? false;
    const isSymmetric = operation.isSymmetric ?? false;
    const isReversed = operation.isReversed ?? false;
    const depth = operation.depth ?? 0;

    if (!isThroughAll && (!Number.isFinite(depth) || depth <= 0)) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `POCKET depth must be a finite number greater than 0 when isThroughAll is not true (got ${String(operation.depth)}).`,
      };
    }

    if (isThroughAll && operation.depth !== undefined && (!Number.isFinite(operation.depth) || operation.depth < 0)) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `POCKET depth must be a finite non-negative number when isThroughAll is true (got ${String(operation.depth)}).`,
      };
    }

    const featureId = getPocketFeatureId(commandId, operation);
    const sketchId = getSketchId(featureId, operation);
    const supportFaceRef = namedRefs?.supportFace ?? resolvedRefs[0];

    let sketchFeature;
    if (operation.profile.kind === 'SKETCH_REF') {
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
          message: 'POCKET requires plane when profile is not SKETCH_REF.',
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
          message: 'POCKET sketch profile produced no valid closed faces.',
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
            message: 'OCCT compound builder constructors are unavailable for multi-face POCKET profile.',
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

    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);

    let toolPrism: TopoDS_Shape;
    try {
      // 對齊 DAGEngine resolveExtrudeToolPrism 之 POCKET 方向、startClearance 與 isThroughAll 行為
      const startClearance = !isSymmetric
        ? computePocketStartClearance(
            oc,
            profileShape,
            sketchFeature.plane.normal,
            isReversed,
            clonedBase,
            scope
          )
        : 0;

      toolPrism = makePrism(
        oc,
        {
          profileShape,
          normal: sketchFeature.plane.normal,
          depth,
          isThroughAll,
          isSymmetric,
          isReversed,
          planeOrigin: sketchFeature.plane.origin,
          baseShapeForThroughAll: clonedBase,
          startClearance,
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

    try {
      const cutResult = cutShapes(oc, clonedBase, toolPrism, scope);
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
    const isThroughAll = operation.isThroughAll ?? false;
    const isSymmetric = operation.isSymmetric ?? false;
    const isReversed = operation.isReversed ?? false;
    const depth = operation.depth ?? 0;

    const featureId = getPocketFeatureId(commandId, operation);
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
      const pocketFeature: PocketFeature = {
        id: featureId,
        name: operation.name ?? `Pocket_${featureId}`,
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        parentFeatureId: refRes.feature.id,
        sketchId: refRes.feature.id,
        depth,
        isThroughAll,
        isSymmetric,
        isReversed,
      };
      return {
        ok: true,
        featureId,
        feature: pocketFeature,
      };
    }

    if (!operation.plane) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: 'POCKET requires plane when profile is not SKETCH_REF.',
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

    const pocketFeature: PocketFeature = {
      id: featureId,
      name: operation.name ?? `Pocket_${featureId}`,
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: sketchId,
      sketchId,
      depth,
      isThroughAll,
      isSymmetric,
      isReversed,
    };

    return {
      ok: true,
      featureId,
      features: [sketchRes.feature, pocketFeature],
    };
  },
};
