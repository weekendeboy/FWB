/**
 * Headless Geometry Transaction Pipeline — 參考幾何解析共用輔助模組
 * File: FreeWebCad/src/workers/cad/headless/adapters/datumGeometryHelper.ts
 *
 * 提供 DATUM_PLANE / DATUM_LINE / DATUM_POINT / HELIX 共用之：
 * 1. DatumEvalContext 建構（重用 getDefaultDatumPlanes / datumPlaneFeatureToSketchPlane）
 * 2. HeadlessSketchPlaneSpec / HeadlessPointRef / HeadlessAxisRef 解析
 * 3. 單一語意拓撲選取器（FACE / EDGE / VERTEX）嚴格解析
 * 所有暫存 OCCT 物件一律由呼叫端 OCCTScope 管理。
 */

import type {
  DatumLineFeature,
  DatumPlaneFeature,
  DatumPointFeature,
  DatumPointRef,
  FeatureNode,
  SketchFeature,
} from '../../../../types/features';
import type {
  HeadlessAxisRef,
  HeadlessErrorCode,
  HeadlessPointRef,
  HeadlessSketchPlaneSpec,
  SemanticResolveOutcome,
  SemanticSubShapeType,
  SemanticTopoSelector,
} from '../../../../types/headless';
import type { Vector3D } from '../../../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type { SketchPlaneDefinition } from '../../../../types/sketch';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type {
  EvaluatedCoordSystemPose,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
} from '../../../../types/worker-rpc';
import { getDefaultDatumPlanes } from '../../../../utils/datumPlanes';
import { applySketchPlaneAttachment, normalizeVec } from '../../../../utils/sketchPlaneMath';
import { datumPlaneFeatureToSketchPlane } from '../../dagMeshAndHistoryHelpers';
import {
  extractEdgeAxisFromSolid,
  extractPlaneFromSolidFace,
} from '../../dagReferenceResolver';
import type { OCCTScope } from '../../OCCTScope';
import {
  evaluateDatumLine,
  evaluateDatumPoint,
  type DatumEvalContext,
} from '../../operations/makeDatum';
import { resolveSemanticSelectors } from '../semanticTopoResolver';

export function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

export function isFiniteVec3(v: Vector3D | undefined): v is Vector3D {
  return Boolean(v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z));
}

export function resolveSingleTopoSelector(params: {
  oc: OpenCascadeInstance;
  baseShape: TopoDS_Shape | null;
  baseFeatureId: string;
  selector: SemanticTopoSelector;
  expectedSubType: SemanticSubShapeType;
  label: string;
}):
  | { ok: true; ref: TopoSubShapeRef; outcomes: SemanticResolveOutcome[] }
  | {
      ok: false;
      errorCode: HeadlessErrorCode;
      errorMessage: string;
      outcomes: SemanticResolveOutcome[];
    } {
  const { oc, baseShape, baseFeatureId, selector, expectedSubType, label } = params;
  if (selector.subType !== expectedSubType) {
    return {
      ok: false,
      errorCode: 'TOPO_REF_MISSING',
      errorMessage: `${label} selector must have subType "${expectedSubType}", received "${selector.subType}".`,
      outcomes: [],
    };
  }
  if (!baseShape || baseShape.IsNull()) {
    return {
      ok: false,
      errorCode: 'BASE_SOLID_MISSING',
      errorMessage: `${label} requires an existing base solid shape to resolve ${expectedSubType} selector.`,
      outcomes: [],
    };
  }
  const res = resolveSemanticSelectors(oc, baseShape, baseFeatureId, [selector]);
  if (!res.ok) {
    return {
      ok: false,
      errorCode: res.errorCode ?? 'TOPO_REF_MISSING',
      errorMessage: res.errorMessage ?? `Failed to resolve ${label} selector.`,
      outcomes: res.outcomes,
    };
  }
  if (res.refs.length === 0) {
    return {
      ok: false,
      errorCode: 'TOPO_REF_MISSING',
      errorMessage: `${label} selector resolved to zero ${expectedSubType.toLowerCase()}s.`,
      outcomes: res.outcomes,
    };
  }
  if (res.refs.length > 1) {
    return {
      ok: false,
      errorCode: 'TOPO_REF_AMBIGUOUS',
      errorMessage: `${label} selector must resolve to exactly 1 ${expectedSubType.toLowerCase()} (got ${res.refs.length}).`,
      outcomes: res.outcomes,
    };
  }
  return {
    ok: true,
    ref: res.refs[0],
    outcomes: res.outcomes,
  };
}

export function buildDatumEvalContextFromFeatures(params: {
  oc: OpenCascadeInstance;
  bodyFeatures?: readonly FeatureNode[];
  baseShape: TopoDS_Shape | null;
  getFeatureShape?: (id: string) => TopoDS_Shape | undefined;
  scope: OCCTScope;
}): DatumEvalContext {
  const { oc, bodyFeatures = [], baseShape, getFeatureShape, scope } = params;
  const evaluatedDatumPlanes = new Map<string, SketchPlaneDefinition>();
  const evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>();
  const evaluatedDatumPoints = new Map<string, EvaluatedDatumPointPose>();
  const evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>();
  const evaluatedSketchPlanes = new Map<string, SketchPlaneDefinition>();

  for (const dp of getDefaultDatumPlanes()) {
    evaluatedDatumPlanes.set(dp.id, datumPlaneFeatureToSketchPlane(dp));
  }

  const allFeatures = [...bodyFeatures];
  const ctx: DatumEvalContext = {
    oc,
    allFeatures,
    currentSolid: baseShape && !baseShape.IsNull() ? baseShape : undefined,
    evaluatedDatumPlanes,
    evaluatedDatumLines,
    evaluatedDatumPoints,
    evaluatedCoordSystems,
    evaluatedSketchPlanes,
    getShape: (id) => getFeatureShape?.(id),
    scope,
  };

  for (const feat of allFeatures) {
    if (feat.isSuppressed) continue;
    if (feat.type === 'DATUM_PLANE') {
      evaluatedDatumPlanes.set(feat.id, datumPlaneFeatureToSketchPlane(feat as DatumPlaneFeature));
    } else if (feat.type === 'SKETCH') {
      evaluatedSketchPlanes.set(feat.id, (feat as SketchFeature).plane);
    } else if (feat.type === 'DATUM_LINE') {
      const dl = feat as DatumLineFeature;
      try {
        evaluatedDatumLines.set(dl.id, evaluateDatumLine(dl, ctx));
      } catch {
        evaluatedDatumLines.set(dl.id, {
          origin: { ...dl.origin },
          direction: normalizeVec(dl.direction),
        });
      }
    } else if (feat.type === 'DATUM_POINT') {
      const dpt = feat as DatumPointFeature;
      try {
        evaluatedDatumPoints.set(dpt.id, evaluateDatumPoint(dpt, ctx));
      } catch {
        evaluatedDatumPoints.set(dpt.id, { position: { ...dpt.position } });
      }
    }
  }

  return ctx;
}

export type ResolvedHeadlessPlaneRef =
  | {
      ok: true;
      plane: SketchPlaneDefinition;
      refId?: string;
      faceRef?: TopoSubShapeRef;
      hasAttachment: boolean;
    }
  | { ok: false; code: HeadlessErrorCode; message: string };

export function resolveHeadlessPlaneToDatumRef(params: {
  spec: HeadlessSketchPlaneSpec;
  ctx: DatumEvalContext;
  resolvedFaceRef?: TopoSubShapeRef;
  label: string;
}): ResolvedHeadlessPlaneRef {
  const { spec, ctx, resolvedFaceRef, label } = params;
  const offset = spec.offset ?? 0;
  const reversed = spec.reversed ?? false;
  if (!Number.isFinite(offset)) {
    return {
      ok: false,
      code: 'DATUM_PARAMS_INVALID',
      message: `${label}.offset must be a finite number.`,
    };
  }
  const hasAttachment = Math.abs(offset) > 1e-12 || reversed;

  if (spec.kind === 'DEFAULT_PLANE') {
    const base = ctx.evaluatedDatumPlanes.get(spec.planeId);
    if (!base) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `${label} references unknown default plane "${spec.planeId}".`,
      };
    }
    const plane = hasAttachment ? applySketchPlaneAttachment(base, offset, reversed) : base;
    return { ok: true, plane, refId: spec.planeId, hasAttachment };
  }

  if (spec.kind === 'DATUM_PLANE') {
    if (typeof spec.planeId !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `${label}.planeId contains an unresolved $ref expression.`,
      };
    }
    let base = ctx.evaluatedDatumPlanes.get(spec.planeId);
    let resolvedRefId = spec.planeId;
    if (!base) {
      const byName = ctx.allFeatures.find(
        (f): f is DatumPlaneFeature =>
          f.type === 'DATUM_PLANE' && f.name === spec.planeId && !f.isSuppressed
      );
      if (byName) {
        base = ctx.evaluatedDatumPlanes.get(byName.id);
        resolvedRefId = byName.id;
      }
    }
    if (!base) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `${label} datum plane "${spec.planeId}" was not found or is suppressed.`,
      };
    }
    const plane = hasAttachment ? applySketchPlaneAttachment(base, offset, reversed) : base;
    return { ok: true, plane, refId: resolvedRefId, hasAttachment };
  }

  if (!resolvedFaceRef) {
    return {
      ok: false,
      code: 'TOPO_REF_MISSING',
      message: `${label} FACE selector was not resolved to a valid face reference.`,
    };
  }
  const targetSolid =
    (resolvedFaceRef.sourceFeatureId && ctx.getShape(resolvedFaceRef.sourceFeatureId)) ||
    ctx.currentSolid;
  if (!targetSolid || targetSolid.IsNull()) {
    return {
      ok: false,
      code: 'BASE_SOLID_MISSING',
      message: `${label} requires a valid solid shape to extract face plane.`,
    };
  }
  const extracted = extractPlaneFromSolidFace(
    ctx.oc,
    targetSolid,
    resolvedFaceRef.localIndex,
    offset,
    reversed,
    ctx.scope
  );
  if (!extracted) {
    return {
      ok: false,
      code: 'DATUM_PARAMS_INVALID',
      message: `${label} resolved face (localIndex=${resolvedFaceRef.localIndex}) is not planar.`,
    };
  }
  return {
    ok: true,
    plane: extracted,
    faceRef: structuredClone(resolvedFaceRef),
    hasAttachment,
  };
}

export function resolveHeadlessPointRefToFeatureRef(params: {
  ref: HeadlessPointRef;
  ctx: DatumEvalContext;
  resolvedVertexRef?: TopoSubShapeRef;
  label: string;
}):
  | { ok: true; featureRef: DatumPointRef }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { ref, ctx, resolvedVertexRef, label } = params;
  if (ref.kind === 'POINT3D') {
    if (!isFiniteVec3(ref.point)) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: `${label}.point must have finite x, y, z coordinates.`,
      };
    }
    return { ok: true, featureRef: { ...ref.point } };
  }
  if (ref.kind === 'DATUM_POINT') {
    if (typeof ref.pointId !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `${label}.pointId contains an unresolved $ref expression.`,
      };
    }
    if (ref.pointId !== 'origin' && !ctx.evaluatedDatumPoints.has(ref.pointId)) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `${label} datum point "${ref.pointId}" was not found or is suppressed.`,
      };
    }
    return { ok: true, featureRef: ref.pointId };
  }
  if (!resolvedVertexRef) {
    return {
      ok: false,
      code: 'TOPO_REF_MISSING',
      message: `${label} VERTEX selector was not resolved to a valid vertex reference.`,
    };
  }
  return { ok: true, featureRef: structuredClone(resolvedVertexRef) };
}

export function resolveHeadlessAxisRef(params: {
  ref: HeadlessAxisRef;
  ctx: DatumEvalContext;
  resolvedEdgeRef?: TopoSubShapeRef;
  label: string;
}):
  | { ok: true; origin: Vector3D; direction: Vector3D; edgeRef?: TopoSubShapeRef }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const { ref, ctx, resolvedEdgeRef, label } = params;
  if (ref.kind === 'AXIS_VECTOR') {
    if (!isFiniteVec3(ref.direction)) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: `${label}.direction must have finite x, y, z components.`,
      };
    }
    const len = Math.hypot(ref.direction.x, ref.direction.y, ref.direction.z);
    if (len <= 1e-9) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: `${label}.direction must be a non-zero vector.`,
      };
    }
    const origin = ref.origin ?? { x: 0, y: 0, z: 0 };
    if (!isFiniteVec3(origin)) {
      return {
        ok: false,
        code: 'DATUM_PARAMS_INVALID',
        message: `${label}.origin must have finite x, y, z coordinates.`,
      };
    }
    return {
      ok: true,
      origin: { ...origin },
      direction: { x: ref.direction.x / len, y: ref.direction.y / len, z: ref.direction.z / len },
    };
  }

  if (ref.kind === 'DATUM_LINE') {
    if (typeof ref.lineId !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `${label}.lineId contains an unresolved $ref expression.`,
      };
    }
    const line = ctx.evaluatedDatumLines.get(ref.lineId);
    if (!line) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `${label} datum line "${ref.lineId}" was not found or is suppressed.`,
      };
    }
    return {
      ok: true,
      origin: { ...line.origin },
      direction: normalizeVec(line.direction),
    };
  }

  if (!resolvedEdgeRef) {
    return {
      ok: false,
      code: 'TOPO_REF_MISSING',
      message: `${label} EDGE selector was not resolved to a valid edge reference.`,
    };
  }
  const targetSolid =
    (resolvedEdgeRef.sourceFeatureId && ctx.getShape(resolvedEdgeRef.sourceFeatureId)) ||
    ctx.currentSolid;
  if (!targetSolid || targetSolid.IsNull()) {
    return {
      ok: false,
      code: 'BASE_SOLID_MISSING',
      message: `${label} requires a valid solid shape to extract edge axis.`,
    };
  }
  const axis = extractEdgeAxisFromSolid(ctx.oc, targetSolid, resolvedEdgeRef.localIndex, ctx.scope);
  if (!axis) {
    return {
      ok: false,
      code: 'DATUM_PARAMS_INVALID',
      message: `${label} resolved edge (localIndex=${resolvedEdgeRef.localIndex}) is not linear.`,
    };
  }
  return {
    ok: true,
    origin: axis.origin,
    direction: normalizeVec(axis.direction),
    edgeRef: structuredClone(resolvedEdgeRef),
  };
}
