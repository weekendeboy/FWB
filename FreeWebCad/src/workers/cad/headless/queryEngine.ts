/**
 * Headless Geometry Transaction Pipeline — 唯讀幾何查詢核心 (Batch 3)
 * File: FreeWebCad/src/workers/cad/headless/queryEngine.ts
 *
 * 提供 MEASURE / CLEARANCE / DRAFT_ANALYSIS 三項 100% 純前端 OCCT WASM 唯讀查詢：
 * - 絕不修改 DocumentTree、不遞增 Revision、不釋放外部傳入快取 Shape
 * - 所有暫存 OCCT 物件一律由本地 OCCTScope 於 finally 逆序釋放
 * - 重用 interferenceKernel.ts / draftGeometryProbe.ts / datumGeometryHelper.ts / modelInspector.ts
 */

import type { InterferenceClassification } from '../../../types/assembly';
import type { PartBody } from '../../../types/document';
import type {
  HeadlessClearanceOperation,
  HeadlessClearanceTarget,
  HeadlessDraftAnalysisOperation,
  HeadlessDraftPullDirectionSpec,
  HeadlessErrorCode,
  HeadlessFeatureTargetRef,
  HeadlessMeasureOperation,
  HeadlessMeasureTarget,
  HeadlessRevisionId,
  HeadlessTransactionResult,
  SemanticResolveOutcome,
  SemanticSubShapeType,
} from '../../../types/headless';
import type { BoundingBox3D, Matrix4x4, Vector3D } from '../../../types/math';
import type { OpenCascadeInstance, TopoDS_Face, TopoDS_Shape } from '../../../types/occ';
import type { CurveType, SurfaceType, TopoSubShapeRef } from '../../../types/tnp';
import { IDENTITY_MATRIX4X4 } from '../../../utils/assemblyMath';
import { crossVec, dotVec, normalizeVec, subVec } from '../../../utils/sketchPlaneMath';
import {
  checkPairInterferenceOCCT,
  computePairClearanceOCCT,
} from '../assembly/interferenceKernel';
import { getEnumNumericValue } from '../dagReferenceResolver';
import { getOcctEnumToken } from '../occtCompat';
import { OCCTScope } from '../OCCTScope';
import {
  checkFaceDraftability,
  computeBBoxInfo,
} from '../operations/draft/draftGeometryProbe';
import { buildSubShapeIndex } from '../operations/tesselate';
import { createTopoSubShapeRef } from '../TNPEngine';
import {
  buildDatumEvalContextFromFeatures,
  formatErrorMessage,
  isFiniteVec3,
  resolveHeadlessAxisRef,
  resolveHeadlessPlaneToDatumRef,
  resolveSingleTopoSelector,
} from './adapters/datumGeometryHelper';
import { resolveSemanticSelectors } from './semanticTopoResolver';

export interface HeadlessQueryExecutionContext {
  oc: OpenCascadeInstance;
  targetBody: PartBody;
  currentRevision: HeadlessRevisionId;
  commandId: string;
  baseRevision: HeadlessRevisionId;
  mode: 'PREVIEW' | 'COMMIT';
  resolveBaseSolid: (body: PartBody) => { featureId: string; shape: TopoDS_Shape } | null;
  getFeatureShape: (featureId: string) => TopoDS_Shape | undefined;
  getFeatureTool?: (featureId: string) => { shape?: TopoDS_Shape; op?: string } | undefined;
}

const RAD_TO_DEG = 180 / Math.PI;
const D1_GRID_FRACTIONS: readonly number[] = [0.25, 0.5, 0.75];
const MAX_SANE_PARAM_ABS = 1e10;

function cleanNum(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Object.is(v, -0) ? 0 : Number(v.toFixed(6));
}

function cleanVec(v: Vector3D): Vector3D {
  return {
    x: cleanNum(v.x),
    y: cleanNum(v.y),
    z: cleanNum(v.z),
  };
}

function cleanBBox(min: Vector3D, max: Vector3D): BoundingBox3D {
  return {
    min: cleanVec(min),
    max: cleanVec(max),
  };
}

function queryError(
  ctx: HeadlessQueryExecutionContext,
  operationType: 'MEASURE' | 'CLEARANCE' | 'DRAFT_ANALYSIS',
  code: HeadlessErrorCode,
  message: string,
  extra?: {
    resolvedTargets?: SemanticResolveOutcome[];
    details?: Record<string, unknown>;
  }
): HeadlessTransactionResult {
  return {
    ok: false,
    mode: ctx.mode,
    commandId: ctx.commandId,
    operationType,
    baseRevision: ctx.baseRevision,
    newRevision: ctx.currentRevision,
    ...(extra?.resolvedTargets ? { resolvedTargets: extra.resolvedTargets } : {}),
    error: {
      code,
      message,
      ...(extra?.details ? { details: extra.details } : {}),
    },
    rolledBack: false,
  };
}

function resolveSolidForFeatureRef(
  ctx: HeadlessQueryExecutionContext,
  featureRef: HeadlessFeatureTargetRef | undefined,
  label: string
):
  | { ok: true; featureId: string; shape: TopoDS_Shape }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  if (featureRef === undefined) {
    const baseSolid = ctx.resolveBaseSolid(ctx.targetBody);
    if (!baseSolid) {
      return {
        ok: false,
        code: 'BASE_SOLID_MISSING',
        message: `${label}: no valid solid shape found in body "${ctx.targetBody.id}".`,
      };
    }
    return { ok: true, featureId: baseSolid.featureId, shape: baseSolid.shape };
  }
  if (typeof featureRef !== 'string') {
    return {
      ok: false,
      code: 'REF_RESOLUTION_ERROR',
      message: `${label}: unresolved $ref "${featureRef.$ref}".`,
    };
  }
  const feat = ctx.targetBody.features.find((f) => f.id === featureRef);
  if (!feat) {
    return {
      ok: false,
      code: 'FEATURE_NOT_FOUND',
      message: `${label}: feature "${featureRef}" was not found in body "${ctx.targetBody.id}".`,
    };
  }
  if (feat.isSuppressed) {
    return {
      ok: false,
      code: 'BASE_SOLID_MISSING',
      message: `${label}: feature "${featureRef}" is suppressed.`,
    };
  }
  const shape = ctx.getFeatureShape(feat.id);
  if (!shape || shape.IsNull()) {
    return {
      ok: false,
      code: 'BASE_SOLID_MISSING',
      message: `${label}: feature "${featureRef}" has no valid solid shape.`,
    };
  }
  return { ok: true, featureId: feat.id, shape };
}

function resolveClearanceFeatureSolid(
  ctx: HeadlessQueryExecutionContext,
  featureRef: HeadlessFeatureTargetRef | undefined,
  label: string
):
  | { ok: true; featureId: string; shape: TopoDS_Shape }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const res = resolveSolidForFeatureRef(ctx, featureRef, label);
  if (!res.ok) return res;
  const feat = ctx.targetBody.features.find((f) => f.id === res.featureId);
  if (feat && 'mergeSolids' in feat && (feat as { mergeSolids?: boolean }).mergeSolids === false) {
    const tool = ctx.getFeatureTool?.(feat.id);
    if (tool?.shape && !tool.shape.IsNull()) {
      return { ok: true, featureId: feat.id, shape: tool.shape };
    }
  }
  return res;
}

function getSubShapeFromIndex(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  subType: SemanticSubShapeType,
  localIndex: number,
  scope: OCCTScope
): TopoDS_Shape | null {
  const subIndex = buildSubShapeIndex(oc, solid, scope);
  if (subType === 'FACE') return subIndex.faces[localIndex] ?? null;
  if (subType === 'EDGE') return subIndex.edges[localIndex] ?? null;
  return subIndex.vertices[localIndex] ?? null;
}

function computeDistBetweenOcctShapes(
  oc: OpenCascadeInstance,
  shapeA: TopoDS_Shape,
  shapeB: TopoDS_Shape,
  scope: OCCTScope
): { distance: number; point1: Vector3D; point2: Vector3D } | null {
  if (typeof oc.BRepExtrema_DistShapeShape_2 !== 'function') {
    return null;
  }
  const extrema = scope.track(
    new oc.BRepExtrema_DistShapeShape_2(
      shapeA,
      shapeB,
      oc.Extrema_ExtFlag?.Extrema_ExtFlag_MIN,
      oc.Extrema_ExtAlgo?.Extrema_ExtAlgo_Grad,
      oc.Message_ProgressRange_1 ? scope.track(new oc.Message_ProgressRange_1()) : undefined
    )
  );
  if (!extrema.IsDone()) {
    return null;
  }
  const distance = extrema.Value();
  if (!Number.isFinite(distance)) {
    return null;
  }
  let point1: Vector3D = { x: 0, y: 0, z: 0 };
  let point2: Vector3D = { x: 0, y: 0, z: 0 };
  if (typeof extrema.PointOnShape1 === 'function') {
    const p1 = scope.track(extrema.PointOnShape1(1));
    point1 = { x: p1.X(), y: p1.Y(), z: p1.Z() };
  }
  if (typeof extrema.PointOnShape2 === 'function') {
    const p2 = scope.track(extrema.PointOnShape2(1));
    point2 = { x: p2.X(), y: p2.Y(), z: p2.Z() };
  }
  return { distance, point1, point2 };
}

interface ResolvedMeasureEntity {
  summary: Record<string, unknown>;
  kind: 'FACE' | 'EDGE' | 'VERTEX' | 'DATUM_PLANE' | 'DATUM_LINE' | 'DATUM_POINT' | 'POINT3D';
  point: Vector3D;
  normal?: Vector3D;
  direction?: Vector3D;
  isPlanar?: boolean;
  area?: number;
  length?: number;
  radius?: number;
  boundingBox?: BoundingBox3D;
  shape?: TopoDS_Shape;
}

function makeVertexShape(
  oc: OpenCascadeInstance,
  pt: Vector3D,
  scope: OCCTScope
): TopoDS_Shape | undefined {
  if (typeof oc.BRepBuilderAPI_MakeVertex !== 'function' || typeof oc.gp_Pnt_3 !== 'function') {
    return undefined;
  }
  const gp = scope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
  const builder = scope.track(new oc.BRepBuilderAPI_MakeVertex(gp));
  if (!builder.IsDone()) return undefined;
  return scope.track(builder.Vertex());
}

function extractEdgeRadius(
  oc: OpenCascadeInstance,
  edgeShape: TopoDS_Shape,
  scope: OCCTScope
): number | undefined {
  try {
    const edge = scope.track(oc.TopoDS.Edge_1(edgeShape));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown> | undefined;
    const cType = typeof curve.GetType === 'function' ? getOcctEnumToken(curve.GetType()) : undefined;
    if (
      cType !== undefined &&
      cType === getEnumNumericValue(curveEnum, 'GeomAbs_Circle') &&
      typeof curve.Circle === 'function'
    ) {
      const circ = scope.track(curve.Circle());
      const r = circ.Radius();
      return Number.isFinite(r) ? r : undefined;
    }
  } catch {
    // ignore non-circular edges
  }
  return undefined;
}

function extractFaceRadiusAndAxis(
  oc: OpenCascadeInstance,
  faceShape: TopoDS_Shape,
  scope: OCCTScope
): { radius?: number; axisDirection?: Vector3D } {
  try {
    const face = scope.track(oc.TopoDS.Face_1(faceShape));
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
    const sType = typeof surf.GetType === 'function' ? getOcctEnumToken(surf.GetType()) : undefined;
    if (
      sType !== undefined &&
      sType === getEnumNumericValue(surfEnum, 'GeomAbs_Cylinder') &&
      typeof surf.Cylinder === 'function'
    ) {
      const cyl = scope.track(surf.Cylinder());
      const r = cyl.Radius();
      const ax = scope.track(cyl.Axis());
      const dir = scope.track(ax.Direction());
      return {
        ...(Number.isFinite(r) ? { radius: r } : {}),
        axisDirection: normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() }),
      };
    }
    if (sType !== undefined && sType === getEnumNumericValue(surfEnum, 'GeomAbs_Sphere')) {
      if (typeof surf.Sphere === 'function') {
        const sph = scope.track(surf.Sphere());
        const r = sph.Radius();
        return Number.isFinite(r) ? { radius: r } : {};
      }
    }
    if (sType !== undefined && sType === getEnumNumericValue(surfEnum, 'GeomAbs_Cone')) {
      if (typeof surf.Cone === 'function') {
        const cone = scope.track(surf.Cone());
        const ax = scope.track(cone.Axis());
        const dir = scope.track(ax.Direction());
        return {
          axisDirection: normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() }),
        };
      }
    }
  } catch {
    // ignore
  }
  return {};
}

function resolveMeasureTarget(
  ctx: HeadlessQueryExecutionContext,
  target: HeadlessMeasureTarget,
  targetIndex: number,
  datumCtx: ReturnType<typeof buildDatumEvalContextFromFeatures>,
  scope: OCCTScope,
  outcomesOut: SemanticResolveOutcome[]
):
  | { ok: true; entity: ResolvedMeasureEntity }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  const label = `MEASURE.targets[${targetIndex}]`;

  if (target.kind === 'POINT3D') {
    if (!isFiniteVec3(target.point)) {
      return {
        ok: false,
        code: 'MEASURE_TARGETS_INVALID',
        message: `${label}.point must have finite x, y, z coordinates.`,
      };
    }
    const pt = { ...target.point };
    return {
      ok: true,
      entity: {
        kind: 'POINT3D',
        point: pt,
        shape: makeVertexShape(ctx.oc, pt, scope),
        summary: {
          kind: 'POINT3D',
          point: cleanVec(pt),
        },
      },
    };
  }

  if (target.kind === 'DATUM_POINT') {
    if (typeof target.pointId !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `${label}.pointId contains an unresolved $ref.`,
      };
    }
    let pt: Vector3D | undefined;
    if (target.pointId === 'origin') {
      pt = { x: 0, y: 0, z: 0 };
    } else {
      const evaluated = datumCtx.evaluatedDatumPoints.get(target.pointId);
      if (evaluated) {
        pt = { ...evaluated.position };
      }
    }
    if (!pt) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `${label}: datum point "${target.pointId}" was not found or is suppressed.`,
      };
    }
    return {
      ok: true,
      entity: {
        kind: 'DATUM_POINT',
        point: pt,
        shape: makeVertexShape(ctx.oc, pt, scope),
        summary: {
          kind: 'DATUM_POINT',
          pointId: target.pointId,
          point: cleanVec(pt),
        },
      },
    };
  }

  if (target.kind === 'DATUM_PLANE') {
    if (typeof target.planeId !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `${label}.planeId contains an unresolved $ref.`,
      };
    }
    const plane = datumCtx.evaluatedDatumPlanes.get(target.planeId);
    if (!plane) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `${label}: datum plane "${target.planeId}" was not found or is suppressed.`,
      };
    }
    const normal = normalizeVec(plane.normal);
    return {
      ok: true,
      entity: {
        kind: 'DATUM_PLANE',
        point: { ...plane.origin },
        normal,
        isPlanar: true,
        summary: {
          kind: 'DATUM_PLANE',
          planeId: target.planeId,
          origin: cleanVec(plane.origin),
          normal: cleanVec(normal),
        },
      },
    };
  }

  if (target.kind === 'DATUM_LINE') {
    if (typeof target.lineId !== 'string') {
      return {
        ok: false,
        code: 'REF_RESOLUTION_ERROR',
        message: `${label}.lineId contains an unresolved $ref.`,
      };
    }
    const line = datumCtx.evaluatedDatumLines.get(target.lineId);
    if (!line) {
      return {
        ok: false,
        code: 'DATUM_REF_NOT_FOUND',
        message: `${label}: datum line "${target.lineId}" was not found or is suppressed.`,
      };
    }
    const direction = normalizeVec(line.direction);
    return {
      ok: true,
      entity: {
        kind: 'DATUM_LINE',
        point: { ...line.origin },
        direction,
        summary: {
          kind: 'DATUM_LINE',
          lineId: target.lineId,
          origin: cleanVec(line.origin),
          direction: cleanVec(direction),
        },
      },
    };
  }

  // kind === 'TOPO'
  const solidRes = resolveSolidForFeatureRef(ctx, target.featureId, label);
  if (!solidRes.ok) {
    return solidRes;
  }

  const selRes = resolveSingleTopoSelector({
    oc: ctx.oc,
    baseShape: solidRes.shape,
    baseFeatureId: solidRes.featureId,
    selector: target.selector,
    expectedSubType: target.selector.subType,
    label,
  });
  outcomesOut.push(...selRes.outcomes);
  if (!selRes.ok) {
    return { ok: false, code: selRes.errorCode, message: selRes.errorMessage };
  }

  const ref = selRes.ref;
  const subShape = getSubShapeFromIndex(
    ctx.oc,
    solidRes.shape,
    ref.subType as SemanticSubShapeType,
    ref.localIndex,
    scope
  );
  if (!subShape || subShape.IsNull()) {
    return {
      ok: false,
      code: 'TOPO_REF_MISSING',
      message: `${label}: resolved ${ref.subType} index ${ref.localIndex} was not found on solid "${solidRes.featureId}".`,
    };
  }

  const boxInfo = computeBBoxInfo(ctx.oc, subShape, scope);
  const boundingBox = cleanBBox(boxInfo.min, boxInfo.max);
  const fp = ref.fingerprint;

  if (ref.subType === 'FACE') {
    const surfaceType: SurfaceType | undefined = fp.surfaceType;
    const isPlanar = surfaceType === 'PLANE';
    const extra = extractFaceRadiusAndAxis(ctx.oc, subShape, scope);
    const normal = isPlanar && fp.normalOrDirection ? normalizeVec(fp.normalOrDirection) : undefined;
    const direction = !isPlanar ? extra.axisDirection : undefined;
    return {
      ok: true,
      entity: {
        kind: 'FACE',
        point: { ...fp.centroid },
        ...(normal ? { normal } : {}),
        ...(direction ? { direction } : {}),
        isPlanar,
        area: fp.areaOrLength,
        ...(extra.radius !== undefined ? { radius: extra.radius } : {}),
        boundingBox,
        shape: subShape,
        summary: {
          kind: 'FACE',
          featureId: solidRes.featureId,
          localIndex: ref.localIndex,
          persistentId: ref.persistentId,
          ...(surfaceType ? { surfaceType } : {}),
          area: cleanNum(fp.areaOrLength),
          centroid: cleanVec(fp.centroid),
          ...(normal ? { normal: cleanVec(normal) } : {}),
          ...(direction ? { axisDirection: cleanVec(direction) } : {}),
          ...(extra.radius !== undefined ? { radius: cleanNum(extra.radius) } : {}),
          boundingBox,
        },
      },
    };
  }

  if (ref.subType === 'EDGE') {
    const curveType: CurveType | undefined = fp.curveType;
    const direction =
      curveType === 'LINE' && fp.normalOrDirection
        ? normalizeVec(fp.normalOrDirection)
        : undefined;
    const radius = extractEdgeRadius(ctx.oc, subShape, scope);
    return {
      ok: true,
      entity: {
        kind: 'EDGE',
        point: { ...fp.centroid },
        ...(direction ? { direction } : {}),
        length: fp.areaOrLength,
        ...(radius !== undefined ? { radius } : {}),
        boundingBox,
        shape: subShape,
        summary: {
          kind: 'EDGE',
          featureId: solidRes.featureId,
          localIndex: ref.localIndex,
          persistentId: ref.persistentId,
          ...(curveType ? { curveType } : {}),
          length: cleanNum(fp.areaOrLength),
          centroid: cleanVec(fp.centroid),
          ...(direction ? { direction: cleanVec(direction) } : {}),
          ...(radius !== undefined ? { radius: cleanNum(radius) } : {}),
          boundingBox,
        },
      },
    };
  }

  // VERTEX
  let pt: Vector3D = { ...fp.centroid };
  try {
    const vtx = scope.track(ctx.oc.TopoDS.Vertex_1(subShape));
    const gp = scope.track(ctx.oc.BRep_Tool.Pnt(vtx));
    pt = { x: gp.X(), y: gp.Y(), z: gp.Z() };
  } catch {
    // fallback to fingerprint centroid
  }
  return {
    ok: true,
    entity: {
      kind: 'VERTEX',
      point: pt,
      boundingBox,
      shape: subShape,
      summary: {
        kind: 'VERTEX',
        featureId: solidRes.featureId,
        localIndex: ref.localIndex,
        persistentId: ref.persistentId,
        point: cleanVec(pt),
      },
    },
  };
}

function computeLineToLineClosestPoints(
  p1: Vector3D,
  d1Raw: Vector3D,
  p2: Vector3D,
  d2Raw: Vector3D
): { distance: number; point1: Vector3D; point2: Vector3D } {
  const d1 = normalizeVec(d1Raw);
  const d2 = normalizeVec(d2Raw);
  const r = subVec(p1, p2);
  const b = dotVec(d1, d2);
  const c = dotVec(d1, r);
  const f = dotVec(d2, r);
  const denom = 1 - b * b;
  let s = 0;
  let t = 0;
  if (denom < 1e-10) {
    // Parallel lines
    s = 0;
    t = f;
  } else {
    s = (b * f - c) / denom;
    t = (f - b * c) / denom;
  }
  const point1: Vector3D = {
    x: p1.x + d1.x * s,
    y: p1.y + d1.y * s,
    z: p1.z + d1.z * s,
  };
  const point2: Vector3D = {
    x: p2.x + d2.x * t,
    y: p2.y + d2.y * t,
    z: p2.z + d2.z * t,
  };
  const diff = subVec(point2, point1);
  return {
    distance: Math.hypot(diff.x, diff.y, diff.z),
    point1,
    point2,
  };
}

function computeAnalyticPairDistance(
  a: ResolvedMeasureEntity,
  b: ResolvedMeasureEntity
): { distance: number; point1: Vector3D; point2: Vector3D } {
  // Plane - Plane
  if (a.isPlanar && a.normal && b.isPlanar && b.normal) {
    const absDot = Math.abs(dotVec(a.normal, b.normal));
    if (absDot >= 0.9995) {
      const signed = dotVec(subVec(b.point, a.point), a.normal);
      const projOnB: Vector3D = {
        x: a.point.x + a.normal.x * signed,
        y: a.point.y + a.normal.y * signed,
        z: a.point.z + a.normal.z * signed,
      };
      return { distance: Math.abs(signed), point1: a.point, point2: projOnB };
    }
    // Non-parallel infinite datum planes intersect at distance 0
    return { distance: 0, point1: a.point, point2: b.point };
  }

  // Plane - Line
  if (a.isPlanar && a.normal && b.kind === 'DATUM_LINE' && b.direction) {
    const dn = dotVec(b.direction, a.normal);
    if (Math.abs(dn) < 1e-6) {
      const signed = dotVec(subVec(b.point, a.point), a.normal);
      const p1: Vector3D = {
        x: b.point.x - a.normal.x * signed,
        y: b.point.y - a.normal.y * signed,
        z: b.point.z - a.normal.z * signed,
      };
      return { distance: Math.abs(signed), point1: p1, point2: b.point };
    }
    const t = -dotVec(subVec(b.point, a.point), a.normal) / dn;
    const hit: Vector3D = {
      x: b.point.x + b.direction.x * t,
      y: b.point.y + b.direction.y * t,
      z: b.point.z + b.direction.z * t,
    };
    return { distance: 0, point1: hit, point2: hit };
  }
  if (b.isPlanar && b.normal && a.kind === 'DATUM_LINE' && a.direction) {
    const rev = computeAnalyticPairDistance(b, a);
    return { distance: rev.distance, point1: rev.point2, point2: rev.point1 };
  }

  // Plane - Point / general centroid
  if (a.kind === 'DATUM_PLANE' && a.normal) {
    const signed = dotVec(subVec(b.point, a.point), a.normal);
    const p1: Vector3D = {
      x: b.point.x - a.normal.x * signed,
      y: b.point.y - a.normal.y * signed,
      z: b.point.z - a.normal.z * signed,
    };
    return { distance: Math.abs(signed), point1: p1, point2: b.point };
  }
  if (b.kind === 'DATUM_PLANE' && b.normal) {
    const signed = dotVec(subVec(a.point, b.point), b.normal);
    const p2: Vector3D = {
      x: a.point.x - b.normal.x * signed,
      y: a.point.y - b.normal.y * signed,
      z: a.point.z - b.normal.z * signed,
    };
    return { distance: Math.abs(signed), point1: a.point, point2: p2 };
  }

  // Line - Line
  if (a.kind === 'DATUM_LINE' && a.direction && b.kind === 'DATUM_LINE' && b.direction) {
    return computeLineToLineClosestPoints(a.point, a.direction, b.point, b.direction);
  }

  // Line - Point / centroid
  if (a.kind === 'DATUM_LINE' && a.direction) {
    const t = dotVec(subVec(b.point, a.point), a.direction);
    const p1: Vector3D = {
      x: a.point.x + a.direction.x * t,
      y: a.point.y + a.direction.y * t,
      z: a.point.z + a.direction.z * t,
    };
    const diff = subVec(b.point, p1);
    return { distance: Math.hypot(diff.x, diff.y, diff.z), point1: p1, point2: b.point };
  }
  if (b.kind === 'DATUM_LINE' && b.direction) {
    const t = dotVec(subVec(a.point, b.point), b.direction);
    const p2: Vector3D = {
      x: b.point.x + b.direction.x * t,
      y: b.point.y + b.direction.y * t,
      z: b.point.z + b.direction.z * t,
    };
    const diff = subVec(p2, a.point);
    return { distance: Math.hypot(diff.x, diff.y, diff.z), point1: a.point, point2: p2 };
  }

  const diff = subVec(b.point, a.point);
  return { distance: Math.hypot(diff.x, diff.y, diff.z), point1: a.point, point2: b.point };
}

function computeEntityAngleDeg(a: ResolvedMeasureEntity, b: ResolvedMeasureEntity): number | undefined {
  const aVec = a.normal ?? a.direction;
  const bVec = b.normal ?? b.direction;
  if (!aVec || !bVec) return undefined;

  const aIsPlane = Boolean(a.isPlanar && a.normal);
  const bIsPlane = Boolean(b.isPlanar && b.normal);
  const rawAbsDot = Math.min(1, Math.abs(dotVec(normalizeVec(aVec), normalizeVec(bVec))));

  if (aIsPlane !== bIsPlane) {
    // Angle between a line/axis and a plane
    return Math.asin(rawAbsDot) * RAD_TO_DEG;
  }
  return Math.acos(rawAbsDot) * RAD_TO_DEG;
}

/**
 * 執行 MEASURE 唯讀幾何測量查詢
 */
export function executeMeasureQuery(
  ctx: HeadlessQueryExecutionContext,
  op: HeadlessMeasureOperation
): HeadlessTransactionResult {
  const measureType = op.measureType ?? 'AUTO';
  const scope = new OCCTScope();
  const outcomes: SemanticResolveOutcome[] = [];

  try {
    const baseSolid = ctx.resolveBaseSolid(ctx.targetBody);
    const datumCtx = buildDatumEvalContextFromFeatures({
      oc: ctx.oc,
      bodyFeatures: ctx.targetBody.features,
      baseShape: baseSolid?.shape ?? null,
      getFeatureShape: ctx.getFeatureShape,
      scope,
    });

    const resolvedEntities: ResolvedMeasureEntity[] = [];
    for (let i = 0; i < op.targets.length; i += 1) {
      const res = resolveMeasureTarget(ctx, op.targets[i], i, datumCtx, scope, outcomes);
      if (!res.ok) {
        return queryError(ctx, 'MEASURE', res.code, res.message, {
          ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
        });
      }
      resolvedEntities.push(res.entity);
    }

    if (resolvedEntities.length === 1) {
      if (measureType === 'DISTANCE' || measureType === 'ANGLE') {
        return queryError(
          ctx,
          'MEASURE',
          'MEASURE_TARGETS_INVALID',
          `MEASURE with measureType "${measureType}" requires exactly 2 targets (received 1).`,
          { ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}) }
        );
      }
      const ent = resolvedEntities[0];
      return {
        ok: true,
        mode: ctx.mode,
        commandId: ctx.commandId,
        operationType: 'MEASURE',
        baseRevision: ctx.baseRevision,
        newRevision: ctx.currentRevision,
        ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
        data: {
          measureType: 'PROPERTIES',
          targetCount: 1,
          targets: [ent.summary],
          point: cleanVec(ent.point),
          ...(ent.area !== undefined ? { area: cleanNum(ent.area) } : {}),
          ...(ent.length !== undefined ? { length: cleanNum(ent.length) } : {}),
          ...(ent.radius !== undefined ? { radius: cleanNum(ent.radius) } : {}),
          ...(ent.normal ? { normal: cleanVec(ent.normal) } : {}),
          ...(ent.direction ? { direction: cleanVec(ent.direction) } : {}),
          ...(ent.boundingBox ? { boundingBox: ent.boundingBox } : {}),
        },
        rolledBack: false,
      };
    }

    // Two targets
    const [a, b] = resolvedEntities;
    let pairDist: { distance: number; point1: Vector3D; point2: Vector3D } | null = null;
    if (a.shape && b.shape) {
      pairDist = computeDistBetweenOcctShapes(ctx.oc, a.shape, b.shape, scope);
      if (!pairDist) {
        return queryError(
          ctx,
          'MEASURE',
          'MEASURE_KERNEL_FAILED',
          'OCCT BRepExtrema_DistShapeShape failed to compute distance between targets.',
          { ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}) }
        );
      }
    } else {
      pairDist = computeAnalyticPairDistance(a, b);
    }

    const angleDeg = computeEntityAngleDeg(a, b);
    if (measureType === 'ANGLE' && angleDeg === undefined) {
      return queryError(
        ctx,
        'MEASURE',
        'MEASURE_TARGETS_INVALID',
        'MEASURE with measureType "ANGLE" requires two targets with well-defined normals or directions (planar faces, datum planes, linear edges, datum lines, or cylindrical/conical axes).',
        { ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}) }
      );
    }

    const delta: Vector3D = {
      x: Math.abs(pairDist.point2.x - pairDist.point1.x),
      y: Math.abs(pairDist.point2.y - pairDist.point1.y),
      z: Math.abs(pairDist.point2.z - pairDist.point1.z),
    };

    let parallelPlaneDistance: number | undefined;
    let pointToPlaneDistance: number | undefined;
    if (a.isPlanar && a.normal && b.isPlanar && b.normal) {
      if (Math.abs(dotVec(a.normal, b.normal)) >= 0.9995) {
        parallelPlaneDistance = Math.abs(dotVec(subVec(b.point, a.point), a.normal));
      }
    } else if (a.isPlanar && a.normal && (b.kind === 'VERTEX' || b.kind === 'POINT3D' || b.kind === 'DATUM_POINT')) {
      pointToPlaneDistance = Math.abs(dotVec(subVec(b.point, a.point), a.normal));
    } else if (b.isPlanar && b.normal && (a.kind === 'VERTEX' || a.kind === 'POINT3D' || a.kind === 'DATUM_POINT')) {
      pointToPlaneDistance = Math.abs(dotVec(subVec(a.point, b.point), b.normal));
    }

    return {
      ok: true,
      mode: ctx.mode,
      commandId: ctx.commandId,
      operationType: 'MEASURE',
      baseRevision: ctx.baseRevision,
      newRevision: ctx.currentRevision,
      ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
      data: {
        measureType: measureType === 'AUTO' ? 'DISTANCE' : measureType,
        targetCount: 2,
        targets: [a.summary, b.summary],
        distance: cleanNum(pairDist.distance),
        delta: cleanVec(delta),
        closestPoint1: cleanVec(pairDist.point1),
        closestPoint2: cleanVec(pairDist.point2),
        ...(angleDeg !== undefined ? { angleDeg: cleanNum(angleDeg) } : {}),
        ...(parallelPlaneDistance !== undefined
          ? { parallelPlaneDistance: cleanNum(parallelPlaneDistance) }
          : {}),
        ...(pointToPlaneDistance !== undefined
          ? { pointToPlaneDistance: cleanNum(pointToPlaneDistance) }
          : {}),
      },
      rolledBack: false,
    };
  } catch (err) {
    return queryError(
      ctx,
      'MEASURE',
      'MEASURE_KERNEL_FAILED',
      `MEASURE failed: ${formatErrorMessage(err)}`
    );
  } finally {
    scope.dispose();
  }
}

interface ResolvedClearanceItem {
  label: string;
  shape: TopoDS_Shape;
  isSolid: boolean;
}

function resolveClearanceTargetItem(
  ctx: HeadlessQueryExecutionContext,
  target: HeadlessClearanceTarget,
  fieldLabel: string,
  scope: OCCTScope,
  outcomesOut: SemanticResolveOutcome[]
):
  | { ok: true; item: ResolvedClearanceItem }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  if (target.kind === 'FEATURE_SOLID') {
    const solidRes = resolveClearanceFeatureSolid(ctx, target.featureId, fieldLabel);
    if (!solidRes.ok) return solidRes;
    return {
      ok: true,
      item: {
        label: solidRes.featureId,
        shape: solidRes.shape,
        isSolid: true,
      },
    };
  }

  const solidRes = resolveSolidForFeatureRef(ctx, target.featureId, fieldLabel);
  if (!solidRes.ok) return solidRes;
  const selRes = resolveSingleTopoSelector({
    oc: ctx.oc,
    baseShape: solidRes.shape,
    baseFeatureId: solidRes.featureId,
    selector: target.selector,
    expectedSubType: target.selector.subType,
    label: fieldLabel,
  });
  outcomesOut.push(...selRes.outcomes);
  if (!selRes.ok) {
    return { ok: false, code: selRes.errorCode, message: selRes.errorMessage };
  }
  const subShape = getSubShapeFromIndex(
    ctx.oc,
    solidRes.shape,
    selRes.ref.subType as SemanticSubShapeType,
    selRes.ref.localIndex,
    scope
  );
  if (!subShape || subShape.IsNull()) {
    return {
      ok: false,
      code: 'TOPO_REF_MISSING',
      message: `${fieldLabel}: resolved sub-shape not found.`,
    };
  }
  return {
    ok: true,
    item: {
      label: selRes.ref.persistentId,
      shape: subShape,
      isSolid: false,
    },
  };
}

/**
 * 執行 CLEARANCE 唯讀間隙與干涉查詢
 */
export function executeClearanceQuery(
  ctx: HeadlessQueryExecutionContext,
  op: HeadlessClearanceOperation
): HeadlessTransactionResult {
  const minClearance = op.minClearance ?? 0;
  const fuzzyToleranceMm = op.fuzzyToleranceMm ?? 1e-4;
  const scope = new OCCTScope();
  const outcomes: SemanticResolveOutcome[] = [];

  try {
    const items: ResolvedClearanceItem[] = [];

    if (op.targetA || op.targetB) {
      if (!op.targetA || !op.targetB) {
        return queryError(
          ctx,
          'CLEARANCE',
          'CLEARANCE_TARGETS_INVALID',
          'CLEARANCE requires both targetA and targetB when using explicit pair targets.'
        );
      }
      const resA = resolveClearanceTargetItem(ctx, op.targetA, 'CLEARANCE.targetA', scope, outcomes);
      if (!resA.ok) {
        return queryError(ctx, 'CLEARANCE', resA.code, resA.message, {
          ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
        });
      }
      const resB = resolveClearanceTargetItem(ctx, op.targetB, 'CLEARANCE.targetB', scope, outcomes);
      if (!resB.ok) {
        return queryError(ctx, 'CLEARANCE', resB.code, resB.message, {
          ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
        });
      }
      items.push(resA.item, resB.item);
    } else if (op.featureIds && op.featureIds.length > 0) {
      if (op.featureIds.length < 2) {
        return queryError(
          ctx,
          'CLEARANCE',
          'CLEARANCE_TARGETS_INVALID',
          'CLEARANCE.featureIds must contain at least 2 distinct feature IDs.'
        );
      }
      const seenIds = new Set<string>();
      for (let i = 0; i < op.featureIds.length; i += 1) {
        const res = resolveClearanceFeatureSolid(ctx, op.featureIds[i], `CLEARANCE.featureIds[${i}]`);
        if (!res.ok) {
          return queryError(ctx, 'CLEARANCE', res.code, res.message);
        }
        if (seenIds.has(res.featureId)) {
          return queryError(
            ctx,
            'CLEARANCE',
            'CLEARANCE_TARGETS_INVALID',
            `CLEARANCE.featureIds contains duplicate featureId "${res.featureId}".`
          );
        }
        seenIds.add(res.featureId);
        items.push({ label: res.featureId, shape: res.shape, isSolid: true });
      }
    } else {
      // Auto mode: extract distinct solids from active body tip shape
      const baseSolid = ctx.resolveBaseSolid(ctx.targetBody);
      if (!baseSolid) {
        return queryError(
          ctx,
          'CLEARANCE',
          'BASE_SOLID_MISSING',
          `No valid solid shape found in body "${ctx.targetBody.id}".`
        );
      }
      const exp = scope.track(
        new ctx.oc.TopExp_Explorer_2(
          baseSolid.shape,
          ctx.oc.TopAbs_ShapeEnum.TopAbs_SOLID,
          ctx.oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      let solidIdx = 0;
      while (exp.More()) {
        const solidShape = scope.track(exp.Current());
        items.push({
          label: `${baseSolid.featureId}:SOLID:${solidIdx}`,
          shape: solidShape,
          isSolid: true,
        });
        solidIdx += 1;
        exp.Next();
      }
      if (items.length < 2) {
        return queryError(
          ctx,
          'CLEARANCE',
          'CLEARANCE_TARGETS_INVALID',
          `Active body tip solid "${baseSolid.featureId}" contains only ${items.length} solid(s); provide featureIds or targetA/targetB to check clearance.`
        );
      }
    }

    const idMat: Matrix4x4 = [...IDENTITY_MATRIX4X4] as Matrix4x4;
    const pairs: Array<Record<string, unknown>> = [];
    let minClearanceMm = Infinity;
    let violationsCount = 0;
    let interferenceCount = 0;
    let touchingCount = 0;

    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        const itemA = items[i];
        const itemB = items[j];

        let classification: InterferenceClassification = 'CLEAR';
        let volumeMm3 = 0;
        let hasCollision = false;

        if (itemA.isSolid && itemB.isSolid) {
          const inter = checkPairInterferenceOCCT(
            ctx.oc,
            itemA.shape,
            idMat,
            itemB.shape,
            idMat,
            { fuzzyToleranceMm, includeMesh: false }
          );
          classification = inter.classification;
          volumeMm3 = inter.volumeMm3;
          hasCollision = inter.hasCollision;
        }

        let clearanceMm = 0;
        let closestPoint1: Vector3D | undefined;
        let closestPoint2: Vector3D | undefined;

        if (classification !== 'INTERFERENCE') {
          if (itemA.isSolid && itemB.isSolid) {
            const cl = computePairClearanceOCCT(ctx.oc, itemA.shape, idMat, itemB.shape, idMat);
            if (!cl) {
              return queryError(
                ctx,
                'CLEARANCE',
                'CLEARANCE_KERNEL_FAILED',
                `OCCT clearance calculation failed between "${itemA.label}" and "${itemB.label}".`
              );
            }
            clearanceMm = cl.clearanceMm;
            closestPoint1 = cl.closestPoint1;
            closestPoint2 = cl.closestPoint2;
          } else {
            const dist = computeDistBetweenOcctShapes(ctx.oc, itemA.shape, itemB.shape, scope);
            if (!dist) {
              return queryError(
                ctx,
                'CLEARANCE',
                'CLEARANCE_KERNEL_FAILED',
                `OCCT clearance distance failed between "${itemA.label}" and "${itemB.label}".`
              );
            }
            clearanceMm = dist.distance;
            closestPoint1 = dist.point1;
            closestPoint2 = dist.point2;
            if (clearanceMm <= fuzzyToleranceMm) {
              classification = 'TOUCHING';
            }
          }
        }

        if (classification === 'INTERFERENCE') {
          interferenceCount += 1;
          clearanceMm = 0;
        } else if (classification === 'TOUCHING') {
          touchingCount += 1;
        }

        const violatesClearance =
          classification === 'INTERFERENCE' ||
          classification === 'ERROR' ||
          (minClearance > 0 && clearanceMm < minClearance - 1e-6);
        if (violatesClearance) {
          violationsCount += 1;
        }
        if (clearanceMm < minClearanceMm) {
          minClearanceMm = clearanceMm;
        }

        pairs.push({
          targetA: itemA.label,
          targetB: itemB.label,
          classification,
          hasCollision,
          clearanceMm: cleanNum(clearanceMm),
          violatesClearance,
          ...(volumeMm3 > 0 ? { volumeMm3: cleanNum(volumeMm3) } : {}),
          ...(closestPoint1 ? { closestPoint1: cleanVec(closestPoint1) } : {}),
          ...(closestPoint2 ? { closestPoint2: cleanVec(closestPoint2) } : {}),
        });
      }
    }

    const finalMinClearance = Number.isFinite(minClearanceMm) ? cleanNum(minClearanceMm) : 0;

    return {
      ok: true,
      mode: ctx.mode,
      commandId: ctx.commandId,
      operationType: 'CLEARANCE',
      baseRevision: ctx.baseRevision,
      newRevision: ctx.currentRevision,
      ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
      data: {
        minClearanceMm: finalMinClearance,
        thresholdMm: cleanNum(minClearance),
        passed: violationsCount === 0,
        pairCount: pairs.length,
        violationsCount,
        interferenceCount,
        touchingCount,
        pairs,
      },
      rolledBack: false,
    };
  } catch (err) {
    return queryError(
      ctx,
      'CLEARANCE',
      'CLEARANCE_KERNEL_FAILED',
      `CLEARANCE failed: ${formatErrorMessage(err)}`
    );
  } finally {
    scope.dispose();
  }
}

function resolvePullDirectionSpec(
  ctx: HeadlessQueryExecutionContext,
  spec: HeadlessDraftPullDirectionSpec,
  targetSolid: TopoDS_Shape,
  targetFeatureId: string,
  datumCtx: ReturnType<typeof buildDatumEvalContextFromFeatures>,
  outcomesOut: SemanticResolveOutcome[]
):
  | { ok: true; direction: Vector3D }
  | { ok: false; code: HeadlessErrorCode; message: string } {
  if (spec.kind === 'AXIS_VECTOR' || spec.kind === 'DATUM_LINE' || spec.kind === 'EDGE') {
    let edgeRef: TopoSubShapeRef | undefined;
    if (spec.kind === 'EDGE') {
      const selRes = resolveSingleTopoSelector({
        oc: ctx.oc,
        baseShape: targetSolid,
        baseFeatureId: targetFeatureId,
        selector: spec.selector,
        expectedSubType: 'EDGE',
        label: 'DRAFT_ANALYSIS.pullDirection',
      });
      outcomesOut.push(...selRes.outcomes);
      if (!selRes.ok) {
        return { ok: false, code: selRes.errorCode, message: selRes.errorMessage };
      }
      edgeRef = selRes.ref;
    }
    const axisRes = resolveHeadlessAxisRef({
      ref: spec,
      ctx: datumCtx,
      resolvedEdgeRef: edgeRef,
      label: 'DRAFT_ANALYSIS.pullDirection',
    });
    if (!axisRes.ok) {
      return {
        ok: false,
        code: axisRes.code === 'DATUM_PARAMS_INVALID' ? 'DRAFT_ANALYSIS_PARAMS_INVALID' : axisRes.code,
        message: axisRes.message,
      };
    }
    return { ok: true, direction: normalizeVec(axisRes.direction) };
  }

  // Plane spec -> pull direction is plane normal
  let faceRef: TopoSubShapeRef | undefined;
  if (spec.kind === 'FACE') {
    const selRes = resolveSingleTopoSelector({
      oc: ctx.oc,
      baseShape: targetSolid,
      baseFeatureId: targetFeatureId,
      selector: spec.selector,
      expectedSubType: 'FACE',
      label: 'DRAFT_ANALYSIS.pullDirection',
    });
    outcomesOut.push(...selRes.outcomes);
    if (!selRes.ok) {
      return { ok: false, code: selRes.errorCode, message: selRes.errorMessage };
    }
    faceRef = selRes.ref;
  }
  const planeRes = resolveHeadlessPlaneToDatumRef({
    spec,
    ctx: datumCtx,
    resolvedFaceRef: faceRef,
    label: 'DRAFT_ANALYSIS.pullDirection',
  });
  if (!planeRes.ok) {
    return {
      ok: false,
      code: planeRes.code === 'DATUM_PARAMS_INVALID' ? 'DRAFT_ANALYSIS_PARAMS_INVALID' : planeRes.code,
      message: planeRes.message,
    };
  }
  return { ok: true, direction: normalizeVec(planeRes.plane.normal) };
}

function getFaceOrientationSign(oc: OpenCascadeInstance, face: TopoDS_Face): 1 | -1 {
  const revEnumVal = getEnumNumericValue(
    oc.TopAbs_Orientation as unknown as Record<string, unknown> | undefined,
    'TopAbs_REVERSED'
  );
  const rawOri =
    typeof face.Orientation_1 === 'function' ? face.Orientation_1() : face.Orientation();
  const oriVal = getOcctEnumToken(rawOri);
  return (revEnumVal !== undefined ? oriVal === revEnumVal : oriVal === 1) ? -1 : 1;
}

function sampleFaceDraftAnglesDeg(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pullDir: Vector3D,
  fallbackNormal: Vector3D | undefined,
  scope: OCCTScope
): { minAngleDeg: number; maxAngleDeg: number; avgAngleDeg: number; normal: Vector3D } {
  const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
  const surfTypeVal = typeof surf.GetType === 'function' ? getOcctEnumToken(surf.GetType()) : undefined;
  const oriSign = getFaceOrientationSign(oc, face);

  if (surfTypeVal !== undefined && surfTypeVal === getEnumNumericValue(surfEnum, 'GeomAbs_Plane')) {
    const pln = scope.track(surf.Plane());
    const pos = scope.track(pln.Position());
    const dir = scope.track(pos.Direction());
    const n = normalizeVec({
      x: dir.X() * oriSign,
      y: dir.Y() * oriSign,
      z: dir.Z() * oriSign,
    });
    const angle = Math.asin(Math.max(-1, Math.min(1, dotVec(n, pullDir)))) * RAD_TO_DEG;
    return { minAngleDeg: angle, maxAngleDeg: angle, avgAngleDeg: angle, normal: n };
  }

  // Curved surfaces: sample 3x3 D1 interior grid for true outward normal draft angle range
  if (
    typeof surf.D1 === 'function' &&
    typeof surf.FirstUParameter === 'function' &&
    typeof surf.LastUParameter === 'function' &&
    typeof surf.FirstVParameter === 'function' &&
    typeof surf.LastVParameter === 'function' &&
    typeof oc.gp_Pnt_1 === 'function' &&
    typeof oc.gp_Vec_1 === 'function'
  ) {
    const uMin = surf.FirstUParameter();
    const uMax = surf.LastUParameter();
    const vMin = surf.FirstVParameter();
    const vMax = surf.LastVParameter();
    if (
      Number.isFinite(uMin) &&
      Number.isFinite(uMax) &&
      Number.isFinite(vMin) &&
      Number.isFinite(vMax) &&
      Math.abs(uMin) <= MAX_SANE_PARAM_ABS &&
      Math.abs(uMax) <= MAX_SANE_PARAM_ABS &&
      Math.abs(vMin) <= MAX_SANE_PARAM_ABS &&
      Math.abs(vMax) <= MAX_SANE_PARAM_ABS &&
      uMax - uMin > 1e-12 &&
      vMax - vMin > 1e-12
    ) {
      const gpPnt = scope.track(new oc.gp_Pnt_1());
      const gpD1u = scope.track(new oc.gp_Vec_1());
      const gpD1v = scope.track(new oc.gp_Vec_1());
      const angles: number[] = [];
      let sumX = 0;
      let sumY = 0;
      let sumZ = 0;

      for (const fu of D1_GRID_FRACTIONS) {
        const u = uMin + (uMax - uMin) * fu;
        for (const fv of D1_GRID_FRACTIONS) {
          const v = vMin + (vMax - vMin) * fv;
          surf.D1(u, v, gpPnt, gpD1u, gpD1v);
          const raw = crossVec(
            { x: gpD1u.X(), y: gpD1u.Y(), z: gpD1u.Z() },
            { x: gpD1v.X(), y: gpD1v.Y(), z: gpD1v.Z() }
          );
          const len = Math.hypot(raw.x, raw.y, raw.z);
          if (!Number.isFinite(len) || len < 1e-10) continue;
          const n: Vector3D = {
            x: (raw.x / len) * oriSign,
            y: (raw.y / len) * oriSign,
            z: (raw.z / len) * oriSign,
          };
          const a = Math.asin(Math.max(-1, Math.min(1, dotVec(n, pullDir)))) * RAD_TO_DEG;
          angles.push(a);
          sumX += n.x;
          sumY += n.y;
          sumZ += n.z;
        }
      }

      if (angles.length > 0) {
        let minA = Infinity;
        let maxA = -Infinity;
        let sumA = 0;
        for (const a of angles) {
          if (a < minA) minA = a;
          if (a > maxA) maxA = a;
          sumA += a;
        }
        const avgNormalLen = Math.hypot(sumX, sumY, sumZ);
        const normal =
          avgNormalLen > 1e-9
            ? { x: sumX / avgNormalLen, y: sumY / avgNormalLen, z: sumZ / avgNormalLen }
            : fallbackNormal ?? { x: 0, y: 0, z: 0 };
        return {
          minAngleDeg: minA,
          maxAngleDeg: maxA,
          avgAngleDeg: sumA / angles.length,
          normal,
        };
      }
    }
  }

  const n = fallbackNormal ? normalizeVec(fallbackNormal) : { x: 0, y: 0, z: 0 };
  const angle = Math.asin(Math.max(-1, Math.min(1, dotVec(n, pullDir)))) * RAD_TO_DEG;
  return { minAngleDeg: angle, maxAngleDeg: angle, avgAngleDeg: angle, normal: n };
}

type DraftFaceClassification =
  | 'POSITIVE_DRAFT'
  | 'NEGATIVE_DRAFT'
  | 'REQUIRES_DRAFT'
  | 'STRADDLE';

function classifyDraftAngleRange(
  minAngleDeg: number,
  maxAngleDeg: number,
  minDraftAngleDeg: number,
  tolDeg: number
): DraftFaceClassification {
  if (minAngleDeg < -tolDeg && maxAngleDeg > tolDeg) {
    return 'STRADDLE';
  }
  if (minAngleDeg >= minDraftAngleDeg - tolDeg) {
    return 'POSITIVE_DRAFT';
  }
  if (maxAngleDeg <= -minDraftAngleDeg + tolDeg) {
    return 'NEGATIVE_DRAFT';
  }
  return 'REQUIRES_DRAFT';
}

/**
 * 執行 DRAFT_ANALYSIS 唯讀拔模斜度分析查詢
 */
export function executeDraftAnalysisQuery(
  ctx: HeadlessQueryExecutionContext,
  op: HeadlessDraftAnalysisOperation
): HeadlessTransactionResult {
  const minDraftAngleDeg = op.minDraftAngleDeg ?? 1.0;
  const angleToleranceDeg = op.angleToleranceDeg ?? 0.05;
  const scope = new OCCTScope();
  const outcomes: SemanticResolveOutcome[] = [];

  try {
    const solidRes = resolveSolidForFeatureRef(ctx, op.featureId, 'DRAFT_ANALYSIS');
    if (!solidRes.ok) {
      return queryError(ctx, 'DRAFT_ANALYSIS', solidRes.code, solidRes.message);
    }

    const datumCtx = buildDatumEvalContextFromFeatures({
      oc: ctx.oc,
      bodyFeatures: ctx.targetBody.features,
      baseShape: solidRes.shape,
      getFeatureShape: ctx.getFeatureShape,
      scope,
    });

    const pullRes = resolvePullDirectionSpec(
      ctx,
      op.pullDirection,
      solidRes.shape,
      solidRes.featureId,
      datumCtx,
      outcomes
    );
    if (!pullRes.ok) {
      return queryError(ctx, 'DRAFT_ANALYSIS', pullRes.code, pullRes.message, {
        ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
      });
    }

    const pullDir: Vector3D = op.reversePullDirection
      ? { x: -pullRes.direction.x, y: -pullRes.direction.y, z: -pullRes.direction.z }
      : pullRes.direction;

    const subIndex = buildSubShapeIndex(ctx.oc, solidRes.shape, scope);
    let targetFaceIndices: number[];

    if (op.faces && op.faces.length > 0) {
      const selRes = resolveSemanticSelectors(
        ctx.oc,
        solidRes.shape,
        solidRes.featureId,
        op.faces
      );
      outcomes.push(...selRes.outcomes);
      if (!selRes.ok) {
        return queryError(
          ctx,
          'DRAFT_ANALYSIS',
          selRes.errorCode ?? 'TOPO_REF_MISSING',
          selRes.errorMessage ?? 'Failed to resolve DRAFT_ANALYSIS.faces selectors.',
          { resolvedTargets: outcomes }
        );
      }
      const uniqueIndices = new Set<number>();
      for (const r of selRes.refs) {
        uniqueIndices.add(r.localIndex);
      }
      targetFaceIndices = Array.from(uniqueIndices).sort((a, b) => a - b);
    } else {
      targetFaceIndices = Array.from({ length: subIndex.faceCount }, (_, idx) => idx);
    }

    let positiveCount = 0;
    let negativeCount = 0;
    let requiresDraftCount = 0;
    let straddleCount = 0;
    let undercutCount = 0;
    let minFound = Infinity;
    let maxFound = -Infinity;

    const faceReports: Array<Record<string, unknown>> = [];

    for (const localIndex of targetFaceIndices) {
      const faceShape = subIndex.faces[localIndex];
      if (!faceShape || faceShape.IsNull()) continue;

      const ref = createTopoSubShapeRef(
        ctx.oc,
        solidRes.shape,
        'FACE',
        localIndex,
        solidRes.featureId,
        `${solidRes.featureId}:FACE`,
        scope,
        { status: 'MATCHED' }
      );
      const face = scope.track(ctx.oc.TopoDS.Face_1(faceShape));
      const draftCheck = checkFaceDraftability(ctx.oc, face, pullDir, scope);
      const sampled = sampleFaceDraftAnglesDeg(
        ctx.oc,
        face,
        pullDir,
        ref.fingerprint.normalOrDirection,
        scope
      );

      const classification = classifyDraftAngleRange(
        sampled.minAngleDeg,
        sampled.maxAngleDeg,
        minDraftAngleDeg,
        angleToleranceDeg
      );

      if (classification === 'POSITIVE_DRAFT') positiveCount += 1;
      else if (classification === 'NEGATIVE_DRAFT') negativeCount += 1;
      else if (classification === 'STRADDLE') straddleCount += 1;
      else requiresDraftCount += 1;

      if (sampled.minAngleDeg < -angleToleranceDeg) {
        undercutCount += 1;
      }
      if (sampled.minAngleDeg < minFound) minFound = sampled.minAngleDeg;
      if (sampled.maxAngleDeg > maxFound) maxFound = sampled.maxAngleDeg;

      faceReports.push({
        localIndex,
        persistentId: ref.persistentId,
        surfaceType: ref.fingerprint.surfaceType ?? draftCheck.faceSurfaceType,
        area: cleanNum(ref.fingerprint.areaOrLength),
        centroid: cleanVec(ref.fingerprint.centroid),
        normal: cleanVec(sampled.normal),
        minAngleDeg: cleanNum(sampled.minAngleDeg),
        maxAngleDeg: cleanNum(sampled.maxAngleDeg),
        avgAngleDeg: cleanNum(sampled.avgAngleDeg),
        classification,
        draftable: draftCheck.draftable,
      });
    }

    return {
      ok: true,
      mode: ctx.mode,
      commandId: ctx.commandId,
      operationType: 'DRAFT_ANALYSIS',
      baseRevision: ctx.baseRevision,
      newRevision: ctx.currentRevision,
      featureId: solidRes.featureId,
      ...(outcomes.length > 0 ? { resolvedTargets: outcomes } : {}),
      data: {
        featureId: solidRes.featureId,
        pullDirection: cleanVec(pullDir),
        minDraftAngleDeg: cleanNum(minDraftAngleDeg),
        angleToleranceDeg: cleanNum(angleToleranceDeg),
        faceCount: faceReports.length,
        summary: {
          positiveCount,
          negativeCount,
          requiresDraftCount,
          straddleCount,
          undercutCount,
          minDraftAngleDegFound: Number.isFinite(minFound) ? cleanNum(minFound) : 0,
          maxDraftAngleDegFound: Number.isFinite(maxFound) ? cleanNum(maxFound) : 0,
          allFacesPassPositiveDraft:
            requiresDraftCount === 0 && negativeCount === 0 && straddleCount === 0,
        },
        faces: faceReports,
      },
      rolledBack: false,
    };
  } catch (err) {
    return queryError(
      ctx,
      'DRAFT_ANALYSIS',
      'DRAFT_ANALYSIS_FAILED',
      `DRAFT_ANALYSIS failed: ${formatErrorMessage(err)}`
    );
  } finally {
    scope.dispose();
  }
}
