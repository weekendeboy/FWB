/**
 * Headless Geometry Transaction Pipeline — HOLE 操作配接器
 * File: FreeWebCad/src/workers/cad/headless/adapters/holeAdapter.ts
 *
 * 支援標準工程孔 SIMPLE / COUNTERBORE / COUNTERSUNK，重用既有 makeHole 與
 * validateHoleParameters。COMMIT 原子化回傳 [SketchFeature, HoleFeature]，
 * 所有暫存與預覽 OCCT 形體皆納入呼叫端 OCCTScope 並於 finally 自動釋放。
 */

import type {
  FeatureNode,
  HoleCutType,
  HoleDepthType,
  HoleDrillPointType,
  HoleFeature,
  SketchFeature,
} from '../../../../types/features';
import type { HeadlessErrorCode, HeadlessHoleOperation } from '../../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type { SketchEntity, SketchPlaneDefinition, SketchPointEntity } from '../../../../types/sketch';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import { validateHoleParameters } from '../../../../utils/holeStandards';
import type { OCCTScope } from '../../OCCTScope';
import { makeHole } from '../../operations/makeHole';
import { cloneShapeWithoutTriangulation } from '../../operations/tessellation/triangulationCleaner';
import type { EvidenceGateRules } from '../brepEvidence';
import type { HeadlessOperationAdapter } from '../operationRegistry';
import { resolveSemanticSelectors } from '../semanticTopoResolver';
import { resolveHeadlessSketchPlane } from '../sketchProfileBuilder';

export const HOLE_EVIDENCE_GATE_RULES: EvidenceGateRules = {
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

function getHoleFeatureId(commandId: string, operation: HeadlessHoleOperation): string {
  return operation.featureId ?? `hole-${commandId}`;
}

function getSketchId(featureId: string, operation: HeadlessHoleOperation): string {
  return operation.sketchId ?? `sketch-${featureId}`;
}

function mapHoleCutType(holeType: HeadlessHoleOperation['holeType']): HoleCutType {
  if (holeType === 'COUNTERBORE') {
    return 'COUNTERBORE';
  }
  if (holeType === 'COUNTERSUNK') {
    return 'COUNTERSINK';
  }
  return 'NONE';
}

function buildHoleSketchAndFeature(params: {
  featureId: string;
  sketchId: string;
  baseFeatureId: string;
  operation: HeadlessHoleOperation;
  oc?: OpenCascadeInstance;
  baseShape?: TopoDS_Shape | null;
  supportFaceRef?: TopoSubShapeRef;
  bodyFeatures?: readonly FeatureNode[];
  scope?: OCCTScope;
}):
  | { ok: true; sketchFeature: SketchFeature; holeFeature: HoleFeature }
  | {
      ok: false;
      code: HeadlessErrorCode;
      message: string;
    } {
  const { featureId, sketchId, baseFeatureId, operation, oc, baseShape, supportFaceRef, bodyFeatures, scope } =
    params;

  if (!operation.centers || operation.centers.length === 0) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: 'HOLE requires at least one center point in centers.',
    };
  }

  for (let i = 0; i < operation.centers.length; i += 1) {
    const pt = operation.centers[i];
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return {
        ok: false,
        code: 'PRECHECK_FAILED',
        message: `HOLE centers[${i}] must contain finite x and y coordinates.`,
      };
    }
  }

  const holeCutType = mapHoleCutType(operation.holeType);
  const depthType: HoleDepthType = operation.isThroughAll ? 'THROUGH_ALL' : 'DIMENSION';
  const depth = operation.isThroughAll ? (operation.depth ?? 0) : (operation.depth ?? 0);
  const drillPoint: HoleDrillPointType =
    operation.tipAngle !== undefined && operation.tipAngle < 180 ? 'ANGLED' : 'FLAT';
  const drillPointAngle = operation.tipAngle ?? 118;

  const holeCutDiameter =
    operation.holeType === 'COUNTERBORE'
      ? operation.cboreDiameter
      : operation.holeType === 'COUNTERSUNK'
        ? operation.csinkDiameter
        : undefined;
  const holeCutDepth = operation.holeType === 'COUNTERBORE' ? operation.cboreDepth : undefined;
  const holeCutAngle =
    operation.holeType === 'COUNTERSUNK' ? (operation.csinkAngle ?? 90) : undefined;

  const paramCheck = validateHoleParameters({
    diameter: operation.diameter,
    depth,
    depthType,
    holeCutType,
    holeCutDiameter,
    holeCutDepth,
    holeCutAngle,
    drillPoint,
    drillPointAngle,
  });

  if (!paramCheck.valid) {
    return {
      ok: false,
      code: 'PRECHECK_FAILED',
      message: paramCheck.error ?? 'HOLE parameters failed engineering validation.',
    };
  }

  const planeRes = resolveHeadlessSketchPlane({
    planeSpec: operation.plane,
    oc,
    baseShape,
    baseFeatureId,
    supportFaceRef,
    bodyFeatures,
    scope,
  });

  if (!planeRes.ok) {
    return {
      ok: false,
      code: planeRes.code,
      message: planeRes.message,
    };
  }

  const entities: Record<string, SketchEntity> = {};
  for (let i = 0; i < operation.centers.length; i += 1) {
    const pt = operation.centers[i];
    const pointId = `${sketchId}-p${i + 1}`;
    const pointEntity: SketchPointEntity = {
      id: pointId,
      type: 'POINT',
      isConstruction: false,
      position: { x: pt.x, y: pt.y },
    };
    entities[pointId] = pointEntity;
  }

  const sketchFeature: SketchFeature = {
    id: sketchId,
    name: `Sketch_${featureId}`,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    ...(operation.plane.kind === 'FACE' && baseFeatureId ? { parentFeatureId: baseFeatureId } : {}),
    supportPlaneId: planeRes.supportPlaneId,
    plane: planeRes.plane,
    ...(planeRes.supportFaceRef ? { supportFaceRef: structuredClone(planeRes.supportFaceRef) } : {}),
    ...(operation.plane.offset !== undefined && Math.abs(operation.plane.offset) > 1e-12
      ? { attachmentOffset: operation.plane.offset }
      : {}),
    ...(operation.plane.reversed ? { isPlaneReversed: true } : {}),
    entities,
    constraints: {},
  };

  const holeFeature: HoleFeature = {
    id: featureId,
    name: operation.name ?? `Hole_${featureId}`,
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    parentFeatureId: sketchId,
    sketchId,
    holeCutType,
    threadStandard: 'NONE',
    diameter: operation.diameter,
    depthType,
    depth,
    ...(holeCutDiameter !== undefined ? { holeCutDiameter } : {}),
    ...(holeCutDepth !== undefined ? { holeCutDepth } : {}),
    ...(holeCutAngle !== undefined ? { holeCutAngle } : {}),
    drillPoint,
    drillPointAngle,
    threaded: false,
    ...(operation.isReversed !== undefined ? { isReversed: operation.isReversed } : {}),
  };

  return {
    ok: true,
    sketchFeature,
    holeFeature,
  };
}

export const holeAdapter: HeadlessOperationAdapter<HeadlessHoleOperation> = {
  type: 'HOLE',
  requiresBaseSolid: true,
  evidenceGateRules: HOLE_EVIDENCE_GATE_RULES,

  resolveTargets({ oc, baseShape, baseFeatureId, operation }) {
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
        errorMessage: `HOLE plane selector must have subType "FACE", received "${operation.plane.selector.subType}".`,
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
        errorMessage: 'HOLE plane FACE selector resolved to zero faces.',
      };
    }

    if (res.refs.length > 1) {
      return {
        ok: false,
        refs: res.refs,
        outcomes: res.outcomes,
        errorCode: 'TOPO_REF_AMBIGUOUS',
        errorMessage: `HOLE plane FACE selector must resolve to exactly 1 face (got ${res.refs.length}).`,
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
    const featureId = getHoleFeatureId(commandId, operation);
    const sketchId = getSketchId(featureId, operation);
    const supportFaceRef = namedRefs?.supportFace ?? resolvedRefs[0];

    const built = buildHoleSketchAndFeature({
      featureId,
      sketchId,
      baseFeatureId: '',
      operation,
      oc,
      baseShape,
      supportFaceRef,
      bodyFeatures,
      scope,
    });

    if (!built.ok) {
      return {
        ok: false,
        code: built.code,
        message: built.message,
      };
    }

    const { sketchFeature, holeFeature } = built;
    const clonedBase = cloneShapeWithoutTriangulation(oc, baseShape, scope);
    const evaluatedSketchPlanes = new Map<string, SketchPlaneDefinition>([
      [sketchId, sketchFeature.plane],
    ]);

    try {
      const holeResult = makeHole(
        oc,
        {
          hole: holeFeature,
          baseShape: clonedBase,
          allFeatures: [sketchFeature],
          evaluatedSketchPlanes,
        },
        scope
      );
      scope.track(holeResult.resultSolid);

      return {
        ok: true,
        shape: holeResult.resultSolid,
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
    const featureId = getHoleFeatureId(commandId, operation);
    const sketchId = getSketchId(featureId, operation);
    const supportFaceRef = namedRefs?.supportFace ?? resolvedRefs[0];

    const built = buildHoleSketchAndFeature({
      featureId,
      sketchId,
      baseFeatureId,
      operation,
      oc,
      baseShape,
      supportFaceRef,
      bodyFeatures,
    });

    if (!built.ok) {
      return {
        ok: false,
        code: built.code,
        message: built.message,
      };
    }

    return {
      ok: true,
      featureId,
      features: [built.sketchFeature, built.holeFeature],
    };
  },
};
