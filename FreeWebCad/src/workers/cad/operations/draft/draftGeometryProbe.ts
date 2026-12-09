/**
 * 拔模幾何資訊探測、拉拔方向與可拔模性驗證
 * File: FreeWebCad/src/workers/cad/operations/draft/draftGeometryProbe.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
} from '../../../../types/occ';
import type {
  DraftFeature,
  FeatureNode,
  DatumPlaneFeature,
} from '../../../../types/features';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../../types/worker-rpc';
import {
  SketchPlaneDefinition,
  normalizeVec,
  dotVec,
  subVec,
  rotateVecByQuaternion,
} from '../../../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../../../utils/datumPlanes';
import { OCCTScope } from '../../OCCTScope';
import {
  extractPlaneFromSolidFace,
  extractEdgeAxisFromSolid,
  extractAxisFromSubShapeRef,
  resolveDirectionFromRef,
  getEnumNumericValue,
} from '../../dagReferenceResolver';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';

export interface MakeDraftParams {
  draft: DraftFeature;
  baseShape: TopoDS_Shape;
  allFeatures: FeatureNode[];
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
  evaluatedSketchPlanes?: Map<string, SketchPlaneDefinition>;
  resolveShapeByFeatureId?: (featureId: string) => TopoDS_Shape | undefined;
}

export interface MakeDraftResult {
  resultSolid: TopoDS_Shape;
  repairedTargetFaces?: TopoSubShapeRef[];
  repairedPartingEdges?: TopoSubShapeRef[];
}

export interface Box3D {
  min: Vector3D;
  max: Vector3D;
  center: Vector3D;
  diag: number;
}

export interface EdgeGeomInfo {
  edge: TopoDS_Edge;
  start: Vector3D;
  end: Vector3D;
  midpoint: Vector3D;
  centroid: Vector3D;
  length: number;
  direction: Vector3D;
  pMin: number;
  pMax: number;
  pAvg: number;
  isVerticalStep: boolean;
  samples: Vector3D[];
}

export interface FaceGeomInfo {
  face: TopoDS_Face;
  centroid: Vector3D;
  area: number;
  normal: Vector3D;
  isDraftable: boolean;
  bbox: Box3D;
  pMin: number;
  pMax: number;
  boundaryEdges: TopoDS_Edge[];
}

export interface TargetFaceDescriptor {
  normal: Vector3D;
  centroid: Vector3D;
  bbox: Box3D;
}

export function datumPlaneToSketchPlane(dp: DatumPlaneFeature): SketchPlaneDefinition {
  const rot = dp.placement.rotation;
  return {
    id: dp.id,
    name: dp.name,
    origin: { ...dp.placement.position },
    normal: normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot)),
    xDir: normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot)),
    yDir: normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot)),
  };
}

export function resolveNeutralPlane(
  oc: OpenCascadeInstance,
  ref: string | TopoSubShapeRef,
  baseShape: TopoDS_Shape,
  params: MakeDraftParams,
  scope: OCCTScope
): { origin: Vector3D; normal: Vector3D } {
  const {
    evaluatedDatumPlanes,
    evaluatedSketchPlanes,
    evaluatedCoordSystems,
    resolveShapeByFeatureId,
  } = params;

  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    const fromDatum = evaluatedDatumPlanes.get(trimmed);
    if (fromDatum) {
      return { origin: fromDatum.origin, normal: normalizeVec(fromDatum.normal) };
    }
    const fromSketch = evaluatedSketchPlanes?.get(trimmed);
    if (fromSketch) {
      return { origin: fromSketch.origin, normal: normalizeVec(fromSketch.normal) };
    }
    const csPlaneMatch = trimmed.match(/^(.+):(XY|XZ|YZ)$/i);
    if (csPlaneMatch && evaluatedCoordSystems) {
      const cs = evaluatedCoordSystems.get(csPlaneMatch[1]);
      if (cs) {
        const tag = csPlaneMatch[2].toUpperCase();
        if (tag === 'XY') return { origin: cs.placement.position, normal: normalizeVec(cs.zDir) };
        if (tag === 'XZ') return { origin: cs.placement.position, normal: normalizeVec(cs.yDir) };
        if (tag === 'YZ') return { origin: cs.placement.position, normal: normalizeVec(cs.xDir) };
      }
    }
    const defPlane = getDefaultDatumPlanes().find((dp) => dp.id === trimmed);
    if (defPlane) {
      const converted = datumPlaneToSketchPlane(defPlane);
      return { origin: converted.origin, normal: converted.normal };
    }
    throw new Error(`找不到指定的中性平面參考: ${trimmed}`);
  }

  const targetSolid =
    (ref.sourceFeatureId && resolveShapeByFeatureId?.(ref.sourceFeatureId)) || baseShape;
  const extracted = extractPlaneFromSolidFace(oc, targetSolid, ref, scope);
  if (!extracted) {
    throw new Error(`選取的中性平面 (${ref.persistentId}) 必須為平坦表面`);
  }
  return { origin: extracted.origin, normal: normalizeVec(extracted.normal) };
}

export function resolvePullDirection(
  oc: OpenCascadeInstance,
  ref: string | TopoSubShapeRef | undefined,
  fallbackNormal: Vector3D,
  baseShape: TopoDS_Shape,
  params: MakeDraftParams,
  scope: OCCTScope
): Vector3D {
  if (!ref || (typeof ref === 'string' && ref.trim().length === 0)) {
    return normalizeVec(fallbackNormal);
  }

  const {
    allFeatures,
    evaluatedDatumPlanes,
    evaluatedDatumLines,
    evaluatedCoordSystems,
    evaluatedSketchPlanes,
    resolveShapeByFeatureId,
  } = params;

  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    const dp = evaluatedDatumPlanes.get(trimmed);
    if (dp) return normalizeVec(dp.normal);

    const sp = evaluatedSketchPlanes?.get(trimmed);
    if (sp) return normalizeVec(sp.normal);

    const defDp = getDefaultDatumPlanes().find((d) => d.id === trimmed);
    if (defDp) {
      return datumPlaneToSketchPlane(defDp).normal;
    }

    return resolveDirectionFromRef(
      oc,
      trimmed,
      fallbackNormal,
      allFeatures,
      evaluatedSketchPlanes ?? new Map<string, SketchPlaneDefinition>(),
      (srcId) => (srcId ? resolveShapeByFeatureId?.(srcId) ?? baseShape : baseShape),
      scope,
      evaluatedDatumLines,
      evaluatedCoordSystems
    );
  }

  const targetSolid =
    (ref.sourceFeatureId && resolveShapeByFeatureId?.(ref.sourceFeatureId)) || baseShape;

  if (ref.subType === 'FACE') {
    const pln = extractPlaneFromSolidFace(oc, targetSolid, ref, scope);
    if (pln) return normalizeVec(pln.normal);
    const axis = extractAxisFromSubShapeRef(oc, targetSolid, ref, scope);
    if (axis) return normalizeVec(axis.direction);
    throw new Error(`拉拔方向參照表面 (${ref.persistentId}) 必須為平面或圓柱/圓錐面`);
  }

  if (ref.subType === 'EDGE') {
    const axis = extractEdgeAxisFromSolid(oc, targetSolid, ref, scope);
    if (axis) return normalizeVec(axis.direction);
    throw new Error(`拉拔方向參照邊線 (${ref.persistentId}) 必須為直線邊或圓弧軸線`);
  }

  return normalizeVec(fallbackNormal);
}

/**
 * 檢查表面是否可沿 pullDir 施加拔模斜度（禁止面法向平行於拉拔方向）
 */
export function checkFaceDraftability(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pullDir: Vector3D,
  scope: OCCTScope
): { draftable: boolean; outwardNormal: Vector3D; reason?: string } {
  const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
  const planeVal = getEnumNumericValue(surfEnum, 'GeomAbs_Plane');
  const cylVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cylinder');
  const coneVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cone');
  const surfTypeVal = typeof surf.GetType === 'function' ? surf.GetType()?.value : undefined;

  const revEnumVal = getEnumNumericValue(
    oc.TopAbs_Orientation as unknown as Record<string, unknown> | undefined,
    'TopAbs_REVERSED'
  );
  const rawOri =
    typeof face.Orientation_1 === 'function' ? face.Orientation_1() : face.Orientation();
  const oriVal =
    typeof rawOri === 'object' && rawOri !== null && 'value' in rawOri
      ? (rawOri as { value: number }).value
      : Number(rawOri);
  const oriSign = (revEnumVal !== undefined ? oriVal === revEnumVal : oriVal === 1) ? -1 : 1;

  if (planeVal !== undefined && surfTypeVal === planeVal) {
    const pln = scope.track(surf.Plane());
    const pos = scope.track(pln.Position());
    const faceDir = scope.track(pos.Direction());
    const nx = faceDir.X() * oriSign;
    const ny = faceDir.Y() * oriSign;
    const nz = faceDir.Z() * oriSign;
    const outwardNormal = normalizeVec({ x: nx, y: ny, z: nz });
    const dot = Math.abs(
      outwardNormal.x * pullDir.x + outwardNormal.y * pullDir.y + outwardNormal.z * pullDir.z
    );
    if (dot > 0.995) {
      return {
        draftable: false,
        outwardNormal,
        reason: '平行於中性平面（表面法向與拉拔方向共線），無法施加拔模斜度',
      };
    }
    return { draftable: true, outwardNormal };
  }

  if (cylVal !== undefined && surfTypeVal === cylVal && typeof surf.Cylinder === 'function') {
    const cyl = scope.track(surf.Cylinder());
    const ax = scope.track(cyl.Axis());
    const axDir = scope.track(ax.Direction());
    const axVec = normalizeVec({ x: axDir.X(), y: axDir.Y(), z: axDir.Z() });
    const dot = Math.abs(dotVec(axVec, pullDir));
    if (dot < 0.1) {
      return {
        draftable: false,
        outwardNormal: axVec,
        reason: '圓柱面軸線垂直於拉拔方向，無法施加拔模斜度',
      };
    }
    return { draftable: true, outwardNormal: axVec };
  }

  if (coneVal !== undefined && surfTypeVal === coneVal && typeof surf.Cone === 'function') {
    const cone = scope.track(surf.Cone());
    const ax = scope.track(cone.Axis());
    const axDir = scope.track(ax.Direction());
    const axVec = normalizeVec({ x: axDir.X(), y: axDir.Y(), z: axDir.Z() });
    const dot = Math.abs(dotVec(axVec, pullDir));
    if (dot < 0.1) {
      return {
        draftable: false,
        outwardNormal: axVec,
        reason: '圓錐面軸線垂直於拉拔方向，無法施加拔模斜度',
      };
    }
    return { draftable: true, outwardNormal: axVec };
  }

  return { draftable: true, outwardNormal: { x: 1, y: 0, z: 0 } };
}

export function validateDraftableFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pullDir: Vector3D,
  persistentId: string,
  scope: OCCTScope
): void {
  const check = checkFaceDraftability(oc, face, pullDir, scope);
  if (!check.draftable) {
    throw new Error(`所選表面 (${persistentId}) ${check.reason ?? '無法施加拔模斜度'}`);
  }
}

export function measureShapeVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (!oc.BRepGProp) return 0;
  const volProps = scope.track(new oc.GProp_GProps_1());
  if (typeof oc.BRepGProp.VolumeProperties_2 === 'function') {
    oc.BRepGProp.VolumeProperties_2(shape, volProps, 1e-4, false, false);
  } else if (typeof oc.BRepGProp.VolumeProperties_1 === 'function') {
    try {
      oc.BRepGProp.VolumeProperties_1(shape, volProps, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, volProps, false, false);
    }
  }
  return volProps.Mass();
}

export function validateDraftResultSolid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  angleLabel: string,
  scope: OCCTScope
): void {
  if (!shape || shape.IsNull()) {
    throw new Error(`拔模 (${angleLabel}) 產生無效空實體`);
  }
  if (typeof oc.BRepCheck_Analyzer === 'function') {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    if (!analyzer.IsValid_1(shape)) {
      throw new Error(`拔模角度 (${angleLabel}) 過大或幾何干涉導致實體拓撲無效`);
    }
  }
  const mass = measureShapeVolume(oc, shape, scope);
  if (mass <= 1e-6) {
    throw new Error(`拔模角度 (${angleLabel}) 過大導致實體體積塌陷`);
  }
}

export function computeBBoxInfo(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Box3D {
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  if (box.IsVoid()) {
    return {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 0, y: 0, z: 0 },
      center: { x: 0, y: 0, z: 0 },
      diag: 100,
    };
  }
  const cMin = scope.track(box.CornerMin());
  const cMax = scope.track(box.CornerMax());
  const min = { x: cMin.X(), y: cMin.Y(), z: cMin.Z() };
  const max = { x: cMax.X(), y: cMax.Y(), z: cMax.Z() };
  const dx = max.x - min.x;
  const dy = max.y - min.y;
  const dz = max.z - min.z;
  return {
    min,
    max,
    center: {
      x: (min.x + max.x) * 0.5,
      y: (min.y + max.y) * 0.5,
      z: (min.z + max.z) * 0.5,
    },
    diag: Math.max(20, Math.hypot(dx, dy, dz)),
  };
}

export function collectUniqueFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Face[] {
  const faces: TopoDS_Face[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const face = scope.track(oc.TopoDS.Face_1(cur));
    if (!faces.some((f) => (f.IsSame ? f.IsSame(face) : f === face))) {
      faces.push(face);
    }
    exp.Next();
  }
  return faces;
}

export function collectUniqueEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Edge[] {
  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const edge = scope.track(oc.TopoDS.Edge_1(cur));
    if (!edges.some((e) => (e.IsSame ? e.IsSame(edge) : e === edge))) {
      edges.push(edge);
    }
    exp.Next();
  }
  return edges;
}

export function computeBoxProjectionRange(
  box: Box3D,
  pullVec: Vector3D
): { pMin: number; pMax: number } {
  const corners: Vector3D[] = [
    { x: box.min.x, y: box.min.y, z: box.min.z },
    { x: box.max.x, y: box.min.y, z: box.min.z },
    { x: box.min.x, y: box.max.y, z: box.min.z },
    { x: box.max.x, y: box.max.y, z: box.min.z },
    { x: box.min.x, y: box.min.y, z: box.max.z },
    { x: box.max.x, y: box.min.y, z: box.max.z },
    { x: box.min.x, y: box.max.y, z: box.max.z },
    { x: box.max.x, y: box.max.y, z: box.max.z },
  ];
  let pMin = Infinity;
  let pMax = -Infinity;
  for (const c of corners) {
    const p = dotVec(c, pullVec);
    if (p < pMin) pMin = p;
    if (p > pMax) pMax = p;
  }
  return { pMin, pMax };
}

export function getEdgeGeomInfo(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  pullVec: Vector3D,
  scope: OCCTScope
): EdgeGeomInfo {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(edge, props, false, false);
  const length = props.Mass();
  const com = scope.track(props.CentreOfMass());
  const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u1 = adaptor.FirstParameter();
  const u2 = adaptor.LastParameter();
  const pStart = scope.track(adaptor.Value(u1));
  const pEnd = scope.track(adaptor.Value(u2));
  const pMid = scope.track(adaptor.Value((u1 + u2) * 0.5));

  const start: Vector3D = { x: pStart.X(), y: pStart.Y(), z: pStart.Z() };
  const end: Vector3D = { x: pEnd.X(), y: pEnd.Y(), z: pEnd.Z() };
  const midpoint: Vector3D = { x: pMid.X(), y: pMid.Y(), z: pMid.Z() };

  const samples: Vector3D[] = [];
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    const u = u1 + (u2 - u1) * t;
    const pt = scope.track(adaptor.Value(u));
    samples.push({ x: pt.X(), y: pt.Y(), z: pt.Z() });
  }

  let rawDir = subVec(end, start);
  if (Math.hypot(rawDir.x, rawDir.y, rawDir.z) < 1e-5) {
    // 閉合圓弧等起終點重合時取四分之一弧點方向
    const pQ = samples[1] ?? midpoint;
    rawDir = subVec(pQ, start);
  }
  const direction = normalizeVec(rawDir);

  let pMin = Infinity;
  let pMax = -Infinity;
  for (const s of samples) {
    const p = dotVec(s, pullVec);
    if (p < pMin) pMin = p;
    if (p > pMax) pMax = p;
  }
  const pAvg = dotVec(midpoint, pullVec);
  const chordDot = Math.abs(dotVec(direction, pullVec));
  const isVerticalStep = chordDot >= 0.85;

  return {
    edge,
    start,
    end,
    midpoint,
    centroid,
    length,
    direction,
    pMin,
    pMax,
    pAvg,
    isVerticalStep,
    samples,
  };
}

export function getFaceGeomInfo(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  pullVec: Vector3D,
  scope: OCCTScope
): FaceGeomInfo {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const area = props.Mass();
  const com = scope.track(props.CentreOfMass());
  const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

  const draftCheck = checkFaceDraftability(oc, face, pullVec, scope);
  const bbox = computeBoxInfoFromShape(oc, face, scope);
  const { pMin, pMax } = computeBoxProjectionRange(bbox, pullVec);
  const boundaryEdges = collectUniqueEdges(oc, face, scope);

  return {
    face,
    centroid,
    area,
    normal: draftCheck.outwardNormal,
    isDraftable: draftCheck.draftable,
    bbox,
    pMin,
    pMax,
    boundaryEdges,
  };
}

export function computeBoxInfoFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Box3D {
  return computeBBoxInfo(oc, shape, scope);
}

export function distSq(a: Vector3D, b: Vector3D): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

export function pointToSegmentDist(p: Vector3D, a: Vector3D, b: Vector3D): number {
  const ab = subVec(b, a);
  const lenSq = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
  if (lenSq < 1e-12) return Math.sqrt(distSq(p, a));
  const ap = subVec(p, a);
  const t = Math.max(0, Math.min(1, dotVec(ap, ab) / lenSq));
  const proj: Vector3D = {
    x: a.x + ab.x * t,
    y: a.y + ab.y * t,
    z: a.z + ab.z * t,
  };
  return Math.sqrt(distSq(p, proj));
}

export function isSameEdge(eA: TopoDS_Edge, eB: TopoDS_Edge): boolean {
  return typeof eA.IsSame === 'function' ? eA.IsSame(eB) : eA === eB;
}

export function isEdgeNearFaceBoundary(
  edgeInfo: EdgeGeomInfo,
  faceInfo: FaceGeomInfo,
  oc: OpenCascadeInstance,
  scope: OCCTScope,
  tol = 0.08
): boolean {
  if (faceInfo.boundaryEdges.some((be) => isSameEdge(be, edgeInfo.edge))) {
    return true;
  }
  const tolSq = tol * tol;
  // 若邊線中點或多個取樣點落於該面的任一條邊界邊上，亦判定為鄰接分模邊
  for (const bEdge of faceInfo.boundaryEdges) {
    const bAdapt = scope.track(new oc.BRepAdaptor_Curve_2(bEdge));
    const bu1 = bAdapt.FirstParameter();
    const bu2 = bAdapt.LastParameter();
    const bStartPt = scope.track(bAdapt.Value(bu1));
    const bEndPt = scope.track(bAdapt.Value(bu2));
    const bMidPt = scope.track(bAdapt.Value((bu1 + bu2) * 0.5));
    const bStart: Vector3D = { x: bStartPt.X(), y: bStartPt.Y(), z: bStartPt.Z() };
    const bEnd: Vector3D = { x: bEndPt.X(), y: bEndPt.Y(), z: bEndPt.Z() };
    const bMid: Vector3D = { x: bMidPt.X(), y: bMidPt.Y(), z: bMidPt.Z() };

    if (
      distSq(edgeInfo.midpoint, bMid) <= tolSq ||
      (pointToSegmentDist(edgeInfo.midpoint, bStart, bEnd) <= tol &&
        pointToSegmentDist(edgeInfo.start, bStart, bEnd) <= tol * 2 &&
        pointToSegmentDist(edgeInfo.end, bStart, bEnd) <= tol * 2)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 嘗試使用 BRepProj_Projection_1 與 BRepFeat_SplitShape_2 沿指定方向投影 Wire 並切割實體表面
 */