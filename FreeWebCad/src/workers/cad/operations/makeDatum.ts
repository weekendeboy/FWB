import { getOcctEnumToken } from '../occtCompat';
/**
 * OpenCASCADE 參考基準幾何求值引擎 (DatumLine, DatumPoint, CoordinateSystem)
 * File: FreeWebCad/src/workers/cad/operations/makeDatum.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 所有 OCCT WASM 暫存物件必須透過傳入之 OCCTScope RAII 管理釋放，確保零洩漏。
 * 2. 嚴格模式，零 any。
 * 3. 提供兩平面交線 (TWO_PLANES)、三平面交點 (THREE_PLANES)、圓柱/圓錐面軸心 (CYLINDER_AXIS)、
 *    面質心/圓心 (CENTER_OF_MASS)、曲線比例取點 (ON_CURVE_RATIO) 與局部座標系 (ORIGIN_AXES / OFFSET_EULER)。
 */

import { Vector3D, Quaternion, Placement } from '../../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
  gp_Ax1,
} from '../../../types/occ';
import {
  DatumLineFeature,
  DatumPointFeature,
  CoordinateSystemFeature,
  DatumPointRef,
  FeatureNode,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import {
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import { SketchPlaneDefinition, normalizeVec, crossVec, dotVec, subVec, addVec, scaleVec, rotateVecByQuaternion } from '../../../utils/sketchPlaneMath';
import {
  cleanZero,
  chooseOrthogonalVector,
  computeRotationFromNormalAndXDir,
  multiplyQuaternions,
  getDefaultDatumPlanes,
} from '../../../utils/datumPlanes';
import { OCCTScope } from '../OCCTScope';
import { findMatchingSubShape, requireMatchingSubShape } from '../TNPEngine';
import { buildSubShapeIndex, getSubShape } from './tesselate';
import {
  extractPlaneFromSolidFace,
  extractEdgeAxisFromSolid,
  getEnumNumericValue,
} from '../dagReferenceResolver';

export interface PlaneEquationData {
  origin: Vector3D;
  normal: Vector3D;
}

export interface DatumEvalContext {
  oc: OpenCascadeInstance;
  allFeatures: FeatureNode[];
  currentSolid?: TopoDS_Shape;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines: Map<string, EvaluatedDatumLinePose>;
  evaluatedDatumPoints: Map<string, EvaluatedDatumPointPose>;
  evaluatedCoordSystems: Map<string, EvaluatedCoordSystemPose>;
  evaluatedSketchPlanes?: Map<string, SketchPlaneDefinition>;
  getShape: (featureId: string) => TopoDS_Shape | undefined;
  scope: OCCTScope;
}

function cleanVec(v: Vector3D): Vector3D {
  return {
    x: cleanZero(v.x),
    y: cleanZero(v.y),
    z: cleanZero(v.z),
  };
}

function isVector3DLike(val: unknown): val is Vector3D {
  return (
    typeof val === 'object' &&
    val !== null &&
    'x' in val &&
    'y' in val &&
    'z' in val &&
    typeof (val as Vector3D).x === 'number' &&
    typeof (val as Vector3D).y === 'number' &&
    typeof (val as Vector3D).z === 'number' &&
    !('subType' in val)
  );
}

/**
 * 3x3 線性聯立方程組求解器 (Cramer's Rule)
 * 解 row1 · P = rhs.x, row2 · P = rhs.y, row3 · P = rhs.z
 */
export function solveLinearSystem3x3(
  row1: Vector3D,
  row2: Vector3D,
  row3: Vector3D,
  rhs: Vector3D,
  detEpsilon = 1e-9
): Vector3D | null {
  const det = dotVec(row1, crossVec(row2, row3));
  if (!Number.isFinite(det) || Math.abs(det) < detEpsilon) {
    return null;
  }

  // 行列式 D = det([c0, c1, c2])，其中 c0, c1, c2 為三欄向量
  const c0: Vector3D = { x: row1.x, y: row2.x, z: row3.x };
  const c1: Vector3D = { x: row1.y, y: row2.y, z: row3.y };
  const c2: Vector3D = { x: row1.z, y: row2.z, z: row3.z };

  const dx = dotVec(rhs, crossVec(c1, c2));
  const dy = dotVec(c0, crossVec(rhs, c2));
  const dz = dotVec(c0, crossVec(c1, rhs));

  return {
    x: dx / det,
    y: dy / det,
    z: dz / det,
  };
}

/**
 * 兩平面求交線 (TWO_PLANES)
 */
export function intersectTwoPlanes(
  plane1: PlaneEquationData,
  plane2: PlaneEquationData
): EvaluatedDatumLinePose {
  const n1 = normalizeVec(plane1.normal);
  const n2 = normalizeVec(plane2.normal);
  const cross = crossVec(n1, n2);
  const crossLen = Math.hypot(cross.x, cross.y, cross.z);

  if (crossLen < 1e-6) {
    throw new Error('兩平面平行或重合，無法相交產生基準軸');
  }

  const dHat: Vector3D = {
    x: cross.x / crossLen,
    y: cross.y / crossLen,
    z: cross.z / crossLen,
  };

  const d1 = dotVec(n1, plane1.origin);
  const d2 = dotVec(n2, plane2.origin);

  const pt = solveLinearSystem3x3(n1, n2, dHat, { x: d1, y: d2, z: 0 });
  if (!pt) {
    throw new Error('兩平面交線聯立方程組奇異，無法求解基準軸');
  }

  return {
    origin: cleanVec(pt),
    direction: cleanVec(dHat),
  };
}

/**
 * 三平面求唯一交點 (THREE_PLANES)
 */
export function intersectThreePlanes(
  plane1: PlaneEquationData,
  plane2: PlaneEquationData,
  plane3: PlaneEquationData
): Vector3D {
  const n1 = normalizeVec(plane1.normal);
  const n2 = normalizeVec(plane2.normal);
  const n3 = normalizeVec(plane3.normal);

  const rhs: Vector3D = {
    x: dotVec(n1, plane1.origin),
    y: dotVec(n2, plane2.origin),
    z: dotVec(n3, plane3.origin),
  };

  const pt = solveLinearSystem3x3(n1, n2, n3, rhs, 1e-6);
  if (!pt) {
    throw new Error('三個平面平行、重合或共軸，無法交於單一點');
  }

  return cleanVec(pt);
}

/**
 * 尤拉角 (XYZ, 度) 轉單位四元數
 */
export function eulerDegreesToQuaternion(rotXDeg: number, rotYDeg: number, rotZDeg: number): Quaternion {
  const degToRad = Math.PI / 180;
  const hx = (rotXDeg * degToRad) / 2;
  const hy = (rotYDeg * degToRad) / 2;
  const hz = (rotZDeg * degToRad) / 2;

  const c1 = Math.cos(hx);
  const c2 = Math.cos(hy);
  const c3 = Math.cos(hz);
  const s1 = Math.sin(hx);
  const s2 = Math.sin(hy);
  const s3 = Math.sin(hz);

  return {
    x: cleanZero(s1 * c2 * c3 + c1 * s2 * s3),
    y: cleanZero(c1 * s2 * c3 - s1 * c2 * s3),
    z: cleanZero(c1 * c2 * s3 + s1 * s2 * c3),
    w: cleanZero(c1 * c2 * c3 - s1 * s2 * s3),
  };
}

/**
 * 從 Placement 四元數計算正交局部座標系三軸基底
 */
export function getCoordSystemAxesFromPlacement(placement: Placement): EvaluatedCoordSystemPose {
  const rot = placement.rotation;
  const xDir = cleanVec(normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot)));
  const yDir = cleanVec(normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot)));
  const zDir = cleanVec(normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot)));
  return {
    placement: {
      position: cleanVec(placement.position),
      rotation: { ...rot },
    },
    xDir,
    yDir,
    zDir,
  };
}

function resolveTargetSolid(
  ref: { sourceFeatureId?: string } | undefined,
  ctx: DatumEvalContext
): TopoDS_Shape | undefined {
  if (ref?.sourceFeatureId) {
    const s = ctx.getShape(ref.sourceFeatureId);
    if (s && !s.IsNull()) return s;
  }
  if (ctx.currentSolid && !ctx.currentSolid.IsNull()) {
    return ctx.currentSolid;
  }
  return undefined;
}

function resolvePlaneRef(
  ref: string | TopoSubShapeRef | undefined,
  ctx: DatumEvalContext
): PlaneEquationData {
  if (!ref) {
    throw new Error('缺少平面參考 (Plane Reference)');
  }

  if (typeof ref === 'string') {
    const fromEval = ctx.evaluatedDatumPlanes.get(ref);
    if (fromEval) {
      return { origin: fromEval.origin, normal: fromEval.normal };
    }
    const fromSketch = ctx.evaluatedSketchPlanes?.get(ref);
    if (fromSketch) {
      return { origin: fromSketch.origin, normal: fromSketch.normal };
    }
    const csPlaneMatch = ref.match(/^(.+):(XY|XZ|YZ)$/i);
    if (csPlaneMatch) {
      const cs = ctx.evaluatedCoordSystems.get(csPlaneMatch[1]);
      if (cs) {
        const planeTag = csPlaneMatch[2].toUpperCase();
        if (planeTag === 'XY') return { origin: cs.placement.position, normal: cs.zDir };
        if (planeTag === 'XZ') return { origin: cs.placement.position, normal: cs.yDir };
        if (planeTag === 'YZ') return { origin: cs.placement.position, normal: cs.xDir };
      }
    }
    const defPlane = getDefaultDatumPlanes().find((dp) => dp.id === ref);
    if (defPlane) {
      const n = normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, defPlane.placement.rotation));
      return { origin: defPlane.placement.position, normal: n };
    }
    throw new Error(`找不到指定的基準面參考: ${ref}`);
  }

  const solid = resolveTargetSolid(ref, ctx);
  if (!solid) {
    throw new Error(`找不到平面參考所屬實體: ${ref.sourceFeatureId}`);
  }
  const extracted = extractPlaneFromSolidFace(ctx.oc, solid, ref, ctx.scope);
  if (!extracted) {
    throw new Error(`選取的幾何面 (${ref.persistentId}) 非平坦表面，無法作為平面參考`);
  }
  return { origin: extracted.origin, normal: extracted.normal };
}

function extractSubShapePoint(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  scope: OCCTScope
): Vector3D {
  const subIndex = buildSubShapeIndex(oc, solid, scope);
  const matched = requireMatchingSubShape(oc, solid, ref, '基準點 (DatumPoint)', scope);
  const idx = matched.resolvedIndex;

  if (ref.subType === 'VERTEX') {
    if (idx < 0 || idx >= subIndex.vertexCount) {
      throw new Error(`頂點索引超出範圍 (${idx})`);
    }
    const vertShape = getSubShape(oc, subIndex, 'VERTEX', idx);
    const topoVert = scope.track(oc.TopoDS.Vertex_1(vertShape));
    const pnt = scope.track(oc.BRep_Tool.Pnt(topoVert));
    return cleanVec({ x: pnt.X(), y: pnt.Y(), z: pnt.Z() });
  }

  if (ref.subType === 'EDGE') {
    if (idx < 0 || idx >= subIndex.edgeCount) {
      throw new Error(`邊線索引超出範圍 (${idx})`);
    }
    const edgeShape = getSubShape(oc, subIndex, 'EDGE', idx);
    const topoEdge = scope.track(oc.TopoDS.Edge_1(edgeShape));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
    const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown> | undefined;
    const circleVal = getEnumNumericValue(curveEnum, 'GeomAbs_Circle');
    const curveTypeVal = typeof curve.GetType === 'function' ? getOcctEnumToken(curve.GetType()) : undefined;

    if (circleVal !== undefined && curveTypeVal === circleVal && typeof curve.Circle === 'function') {
      const circ = scope.track(curve.Circle());
      const loc = scope.track(circ.Location());
      return cleanVec({ x: loc.X(), y: loc.Y(), z: loc.Z() });
    }

    const uMid = (curve.FirstParameter() + curve.LastParameter()) / 2;
    const pMid = scope.track(curve.Value(uMid));
    return cleanVec({ x: pMid.X(), y: pMid.Y(), z: pMid.Z() });
  }

  if (ref.subType === 'FACE') {
    if (idx < 0 || idx >= subIndex.faceCount) {
      throw new Error(`表面索引超出範圍 (${idx})`);
    }
    const faceShape = getSubShape(oc, subIndex, 'FACE', idx);
    const topoFace = scope.track(oc.TopoDS.Face_1(faceShape));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(topoFace, props, false, false);
    const com = scope.track(props.CentreOfMass());
    return cleanVec({ x: com.X(), y: com.Y(), z: com.Z() });
  }

  throw new Error(`不支援的子圖元點類型: ${ref.subType}`);
}

export function resolvePointRef(
  ref: DatumPointRef | undefined,
  ctx: DatumEvalContext
): Vector3D {
  if (!ref) {
    throw new Error('缺少點參照 (Point Reference)');
  }

  if (isVector3DLike(ref)) {
    return cleanVec(ref);
  }

  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    if (trimmed === 'origin' || trimmed === 'world-origin') {
      return { x: 0, y: 0, z: 0 };
    }
    const dp = ctx.evaluatedDatumPoints.get(trimmed);
    if (dp) return { ...dp.position };

    const cs = ctx.evaluatedCoordSystems.get(trimmed);
    if (cs) return { ...cs.placement.position };

    // 支援特徵清單內既有的 DatumPoint 或 CoordinateSystem
    const feat = ctx.allFeatures.find((f) => f.id === trimmed);
    if (feat?.type === 'DATUM_POINT') return { ...feat.position };
    if (feat?.type === 'COORDINATE_SYSTEM') return { ...feat.placement.position };

    const vertMatch = trimmed.match(/^([^:]+):Vertex:(\d+)$/i);
    if (vertMatch) {
      const solid = ctx.getShape(vertMatch[1]) ?? ctx.currentSolid;
      if (solid && !solid.IsNull()) {
        const idx = parseInt(vertMatch[2], 10);
        const subIndex = buildSubShapeIndex(ctx.oc, solid, ctx.scope);
        if (idx >= 0 && idx < subIndex.vertexCount) {
          const vShape = getSubShape(ctx.oc, subIndex, 'VERTEX', idx);
          const topoV = ctx.scope.track(ctx.oc.TopoDS.Vertex_1(vShape));
          const pnt = ctx.scope.track(ctx.oc.BRep_Tool.Pnt(topoV));
          return cleanVec({ x: pnt.X(), y: pnt.Y(), z: pnt.Z() });
        }
      }
    }

    throw new Error(`找不到指定的基準點參照: ${ref}`);
  }

  const solid = resolveTargetSolid(ref, ctx);
  if (!solid) {
    throw new Error(`找不到幾何點所屬實體: ${ref.sourceFeatureId}`);
  }
  return extractSubShapePoint(ctx.oc, solid, ref, ctx.scope);
}

function extractCylinderOrConeAxis(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  ref: TopoSubShapeRef,
  scope: OCCTScope
): EvaluatedDatumLinePose {
  const subIndex = buildSubShapeIndex(oc, solid, scope);
  const matched = requireMatchingSubShape(oc, solid, ref, '基準軸 (DatumLine)', scope);
  const idx = matched.resolvedIndex;

  if (ref.subType === 'EDGE') {
    if (idx < 0 || idx >= subIndex.edgeCount) {
      throw new Error(`邊線索引超出範圍 (${idx})`);
    }
    const edgeShape = getSubShape(oc, subIndex, 'EDGE', idx);
    const topoEdge = scope.track(oc.TopoDS.Edge_1(edgeShape));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
    const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown> | undefined;
    const circleVal = getEnumNumericValue(curveEnum, 'GeomAbs_Circle');
    const curveTypeVal = typeof curve.GetType === 'function' ? getOcctEnumToken(curve.GetType()) : undefined;
    if (circleVal !== undefined && curveTypeVal === circleVal && typeof curve.Circle === 'function') {
      const circ = scope.track(curve.Circle());
      const ax = scope.track(circ.Axis());
      const loc = scope.track(ax.Location());
      const dir = scope.track(ax.Direction());
      return {
        origin: cleanVec({ x: loc.X(), y: loc.Y(), z: loc.Z() }),
        direction: cleanVec(normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() })),
      };
    }
    throw new Error('選取的邊線不是圓/圓弧，無法提取中心軸');
  }

  if (ref.subType !== 'FACE') {
    throw new Error('圓柱/圓錐軸線模式需要選取圓柱面、圓錐面或圓形邊線');
  }

  if (idx < 0 || idx >= subIndex.faceCount) {
    throw new Error(`表面索引超出範圍 (${idx})`);
  }

  const faceShape = getSubShape(oc, subIndex, 'FACE', idx);
  const topoFace = scope.track(oc.TopoDS.Face_1(faceShape));
  const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(topoFace, true));
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
  const cylVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cylinder');
  const coneVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cone');
  const surfTypeVal = typeof surfAdaptor.GetType === 'function' ? getOcctEnumToken(surfAdaptor.GetType()) : undefined;

  if (cylVal !== undefined && surfTypeVal === cylVal && typeof surfAdaptor.Cylinder === 'function') {
    const cyl = scope.track(surfAdaptor.Cylinder());
    const ax = scope.track(cyl.Axis());
    const loc = scope.track(ax.Location());
    const dir = scope.track(ax.Direction());
    return {
      origin: cleanVec({ x: loc.X(), y: loc.Y(), z: loc.Z() }),
      direction: cleanVec(normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() })),
    };
  }

  const coneAdaptor = surfAdaptor as unknown as {
    Cone?: () => { Axis?: () => gp_Ax1; delete: () => void };
  };
  if (coneVal !== undefined && surfTypeVal === coneVal && typeof coneAdaptor.Cone === 'function') {
    const cone = scope.track(coneAdaptor.Cone());
    if (typeof cone.Axis === 'function') {
      const ax = scope.track(cone.Axis());
      const loc = scope.track(ax.Location());
      const dir = scope.track(ax.Direction());
      return {
        origin: cleanVec({ x: loc.X(), y: loc.Y(), z: loc.Z() }),
        direction: cleanVec(normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() })),
      };
    }
  }

  throw new Error('選取的表面不是圓柱面或圓錐面，無法提取中心軸');
}

function resolveAxisDirectionRef(
  ref: string | TopoSubShapeRef | undefined,
  ctx: DatumEvalContext
): Vector3D {
  if (!ref) {
    throw new Error('缺少軸向參考');
  }

  if (typeof ref === 'string') {
    const trimmed = ref.trim();
    if (trimmed === 'axis-x') return { x: 1, y: 0, z: 0 };
    if (trimmed === 'axis-y') return { x: 0, y: 1, z: 0 };
    if (trimmed === 'axis-z') return { x: 0, y: 0, z: 1 };

    const dl = ctx.evaluatedDatumLines.get(trimmed);
    if (dl) return normalizeVec(dl.direction);

    const csMatch = trimmed.match(/^(.+):(X|Y|Z)$/i);
    if (csMatch) {
      const cs = ctx.evaluatedCoordSystems.get(csMatch[1]);
      if (cs) {
        const axis = csMatch[2].toUpperCase();
        if (axis === 'X') return cs.xDir;
        if (axis === 'Y') return cs.yDir;
        return cs.zDir;
      }
    }

    if (ctx.evaluatedDatumPlanes.has(trimmed)) {
      return normalizeVec(ctx.evaluatedDatumPlanes.get(trimmed)!.normal);
    }

    const feat = ctx.allFeatures.find((f) => f.id === trimmed);
    if (feat?.type === 'DATUM_LINE') return normalizeVec(feat.direction);

    throw new Error(`找不到軸向或法向參考: ${ref}`);
  }

  const solid = resolveTargetSolid(ref, ctx);
  if (!solid) {
    throw new Error(`找不到幾何參考所屬實體: ${ref.sourceFeatureId}`);
  }

  if (ref.subType === 'FACE') {
    const pln = extractPlaneFromSolidFace(ctx.oc, solid, ref, ctx.scope);
    if (pln) return normalizeVec(pln.normal);
    const cylAxis = extractCylinderOrConeAxis(ctx.oc, solid, ref, ctx.scope);
    return normalizeVec(cylAxis.direction);
  }

  if (ref.subType === 'EDGE') {
    const axis = extractEdgeAxisFromSolid(ctx.oc, solid, ref, ctx.scope);
    if (axis) return normalizeVec(axis.direction);
  }

  throw new Error(`無法從幾何參考 (${ref.persistentId}) 提取方向向量`);
}

/**
 * 求值獨立基準軸 (DATUM_LINE)
 */
export function evaluateDatumLine(
  feat: DatumLineFeature,
  ctx: DatumEvalContext
): EvaluatedDatumLinePose {
  let result: EvaluatedDatumLinePose;

  switch (feat.mode) {
    case 'TWO_POINTS': {
      const p1 = resolvePointRef(feat.pointRef1, ctx);
      const p2 = resolvePointRef(feat.pointRef2, ctx);
      const diff = subVec(p2, p1);
      const len = Math.hypot(diff.x, diff.y, diff.z);
      if (len < 1e-6) {
        throw new Error('兩點重合，無法建立基準軸');
      }
      result = {
        origin: cleanVec(p1),
        direction: cleanVec({ x: diff.x / len, y: diff.y / len, z: diff.z / len }),
      };
      break;
    }

    case 'TWO_PLANES': {
      const pln1 = resolvePlaneRef(feat.planeRef1, ctx);
      const pln2 = resolvePlaneRef(feat.planeRef2, ctx);
      result = intersectTwoPlanes(pln1, pln2);
      break;
    }

    case 'CYLINDER_AXIS': {
      if (!feat.targetRef) {
        throw new Error('圓柱/圓錐軸線模式需要指定目標曲面');
      }
      const solid = resolveTargetSolid(feat.targetRef, ctx);
      if (!solid) {
        throw new Error(`找不到目標實體: ${feat.targetRef.sourceFeatureId}`);
      }
      result = extractCylinderOrConeAxis(ctx.oc, solid, feat.targetRef, ctx.scope);
      break;
    }

    case 'POINT_NORMAL': {
      const pt = feat.pointRef1 ? resolvePointRef(feat.pointRef1, ctx) : { x: 0, y: 0, z: 0 };
      const dirRef = feat.normalRef ?? feat.planeRef1 ?? feat.targetRef;
      const dir = resolveAxisDirectionRef(dirRef, ctx);
      result = {
        origin: cleanVec(pt),
        direction: cleanVec(normalizeVec(dir)),
      };
      break;
    }

    case 'EDGE': {
      if (feat.targetRef) {
        const solid = resolveTargetSolid(feat.targetRef, ctx);
        if (!solid) {
          throw new Error(`找不到邊線所屬實體: ${feat.targetRef.sourceFeatureId}`);
        }
        const edgeAxis = extractEdgeAxisFromSolid(ctx.oc, solid, feat.targetRef, ctx.scope);
        if (!edgeAxis) {
          throw new Error('選取的邊線必須為直線或圓弧/圓才能作為基準軸');
        }
        result = {
          origin: cleanVec(edgeAxis.origin),
          direction: cleanVec(normalizeVec(edgeAxis.direction)),
        };
      } else if (feat.planeRef1 && typeof feat.planeRef1 === 'string') {
        const dir = resolveAxisDirectionRef(feat.planeRef1, ctx);
        result = { origin: { x: 0, y: 0, z: 0 }, direction: cleanVec(dir) };
      } else {
        throw new Error('邊線模式需要指定一條直線邊線或圓弧邊');
      }
      break;
    }

    default:
      throw new Error(`不支援的基準軸模式: ${String(feat.mode)}`);
  }

  if (feat.isReversed) {
    result = {
      origin: result.origin,
      direction: cleanVec({
        x: -result.direction.x,
        y: -result.direction.y,
        z: -result.direction.z,
      }),
    };
  }

  return result;
}

/**
 * 求值獨立基準點 (DATUM_POINT)
 */
export function evaluateDatumPoint(
  feat: DatumPointFeature,
  ctx: DatumEvalContext
): EvaluatedDatumPointPose {
  switch (feat.mode) {
    case 'COORDINATES': {
      const coords = feat.coordinates ?? { x: 0, y: 0, z: 0 };
      if (feat.baseCoordSystemId && feat.baseCoordSystemId !== 'world') {
        const cs = ctx.evaluatedCoordSystems.get(feat.baseCoordSystemId);
        if (!cs) {
          throw new Error(`找不到局部座標系: ${feat.baseCoordSystemId}`);
        }
        const worldPos = addVec(
          cs.placement.position,
          addVec(
            scaleVec(cs.xDir, coords.x),
            addVec(scaleVec(cs.yDir, coords.y), scaleVec(cs.zDir, coords.z))
          )
        );
        return { position: cleanVec(worldPos) };
      }
      return { position: cleanVec(coords) };
    }

    case 'CENTER_OF_MASS': {
      if (!feat.targetRef) {
        if (ctx.currentSolid && !ctx.currentSolid.IsNull()) {
          const props = ctx.scope.track(new ctx.oc.GProp_GProps_1());
          const volFn = ctx.oc.BRepGProp.VolumeProperties_1 as unknown as (
            s: TopoDS_Shape,
            p: unknown,
            a?: boolean,
            b?: boolean,
            c?: boolean
          ) => number;
          try {
            volFn(ctx.currentSolid, props, false, false, false);
          } catch {
            volFn(ctx.currentSolid, props, false, false);
          }
          const com = ctx.scope.track(props.CentreOfMass());
          return { position: cleanVec({ x: com.X(), y: com.Y(), z: com.Z() }) };
        }
        throw new Error('質心/圓心模式需要選取幾何面或圓弧邊線');
      }
      const solid = resolveTargetSolid(feat.targetRef, ctx);
      if (!solid) {
        throw new Error(`找不到幾何對象所屬實體: ${feat.targetRef.sourceFeatureId}`);
      }
      return {
        position: extractSubShapePoint(ctx.oc, solid, feat.targetRef, ctx.scope),
      };
    }

    case 'ON_CURVE_RATIO': {
      const t = Math.max(0, Math.min(1, feat.ratio ?? 0.5));

      if (feat.datumLineId) {
        const dl = ctx.evaluatedDatumLines.get(feat.datumLineId);
        if (!dl) {
          throw new Error(`找不到基準軸: ${feat.datumLineId}`);
        }
        const dlFeat = ctx.allFeatures.find(
          (f): f is DatumLineFeature => f.id === feat.datumLineId && f.type === 'DATUM_LINE'
        );
        const span = dlFeat?.displayLength ?? 100;
        const pos = addVec(dl.origin, scaleVec(dl.direction, (t - 0.5) * span));
        return { position: cleanVec(pos) };
      }

      if (!feat.targetRef || feat.targetRef.subType !== 'EDGE') {
        throw new Error('曲線比例模式需要選取邊線或基準軸');
      }
      const solid = resolveTargetSolid(feat.targetRef, ctx);
      if (!solid) {
        throw new Error(`找不到邊線所屬實體: ${feat.targetRef.sourceFeatureId}`);
      }
      const subIndex = buildSubShapeIndex(ctx.oc, solid, ctx.scope);
      const matched = findMatchingSubShape(ctx.oc, solid, feat.targetRef, ctx.scope);
      const idx = matched ? matched.resolvedIndex : feat.targetRef.localIndex;
      if (idx < 0 || idx >= subIndex.edgeCount) {
        throw new Error(`邊線索引超出範圍 (${idx})`);
      }
      const edgeShape = getSubShape(ctx.oc, subIndex, 'EDGE', idx);
      const topoEdge = ctx.scope.track(ctx.oc.TopoDS.Edge_1(edgeShape));
      const curve = ctx.scope.track(new ctx.oc.BRepAdaptor_Curve_2(topoEdge));
      const first = curve.FirstParameter();
      const last = curve.LastParameter();
      const u = first + t * (last - first);
      const pnt = ctx.scope.track(curve.Value(u));
      return { position: cleanVec({ x: pnt.X(), y: pnt.Y(), z: pnt.Z() }) };
    }

    case 'THREE_PLANES': {
      const refs = feat.planeRefs ?? [];
      if (refs.length < 3) {
        throw new Error('三平面交點模式必須指定 3 個基準面或平坦表面');
      }
      const p1 = resolvePlaneRef(refs[0], ctx);
      const p2 = resolvePlaneRef(refs[1], ctx);
      const p3 = resolvePlaneRef(refs[2], ctx);
      return { position: intersectThreePlanes(p1, p2, p3) };
    }

    case 'MIDPOINT': {
      if (feat.pointRef1 && feat.pointRef2) {
        const p1 = resolvePointRef(feat.pointRef1, ctx);
        const p2 = resolvePointRef(feat.pointRef2, ctx);
        return {
          position: cleanVec({
            x: (p1.x + p2.x) / 2,
            y: (p1.y + p2.y) / 2,
            z: (p1.z + p2.z) / 2,
          }),
        };
      }
      if (feat.targetRef && feat.targetRef.subType === 'EDGE') {
        const solid = resolveTargetSolid(feat.targetRef, ctx);
        if (!solid) {
          throw new Error(`找不到邊線所屬實體: ${feat.targetRef.sourceFeatureId}`);
        }
        const subIndex = buildSubShapeIndex(ctx.oc, solid, ctx.scope);
        const matched = findMatchingSubShape(ctx.oc, solid, feat.targetRef, ctx.scope);
        const idx = matched ? matched.resolvedIndex : feat.targetRef.localIndex;
        if (idx < 0 || idx >= subIndex.edgeCount) {
          throw new Error(`邊線索引超出範圍 (${idx})`);
        }
        const edgeShape = getSubShape(ctx.oc, subIndex, 'EDGE', idx);
        const topoEdge = ctx.scope.track(ctx.oc.TopoDS.Edge_1(edgeShape));
        const curve = ctx.scope.track(new ctx.oc.BRepAdaptor_Curve_2(topoEdge));
        const uMid = (curve.FirstParameter() + curve.LastParameter()) / 2;
        const pnt = ctx.scope.track(curve.Value(uMid));
        return { position: cleanVec({ x: pnt.X(), y: pnt.Y(), z: pnt.Z() }) };
      }
      throw new Error('中點模式需要指定一條邊線或兩個參考點');
    }

    default:
      throw new Error(`不支援的基準點模式: ${String(feat.mode)}`);
  }
}

/**
 * 求值局部座標系 (COORDINATE_SYSTEM)
 */
export function evaluateCoordinateSystem(
  feat: CoordinateSystemFeature,
  ctx: DatumEvalContext
): EvaluatedCoordSystemPose {
  if (feat.mode === 'OFFSET_EULER') {
    let baseOrigin: Vector3D = { x: 0, y: 0, z: 0 };
    let baseQuat: Quaternion = { x: 0, y: 0, z: 0, w: 1 };
    let baseX: Vector3D = { x: 1, y: 0, z: 0 };
    let baseY: Vector3D = { x: 0, y: 1, z: 0 };
    let baseZ: Vector3D = { x: 0, y: 0, z: 1 };

    if (feat.baseCoordSystemId && feat.baseCoordSystemId !== 'world') {
      const baseCs = ctx.evaluatedCoordSystems.get(feat.baseCoordSystemId);
      if (!baseCs) {
        throw new Error(`找不到基準局部座標系: ${feat.baseCoordSystemId}`);
      }
      baseOrigin = baseCs.placement.position;
      baseQuat = baseCs.placement.rotation;
      baseX = baseCs.xDir;
      baseY = baseCs.yDir;
      baseZ = baseCs.zDir;
    }

    const ox = feat.offsetX ?? 0;
    const oy = feat.offsetY ?? 0;
    const oz = feat.offsetZ ?? 0;

    const position = addVec(
      baseOrigin,
      addVec(scaleVec(baseX, ox), addVec(scaleVec(baseY, oy), scaleVec(baseZ, oz)))
    );

    const eulerQuat = eulerDegreesToQuaternion(
      feat.rotX ?? 0,
      feat.rotY ?? 0,
      feat.rotZ ?? 0
    );
    const finalQuat = multiplyQuaternions(baseQuat, eulerQuat);

    return getCoordSystemAxesFromPlacement({
      position: cleanVec(position),
      rotation: {
        x: cleanZero(finalQuat.x),
        y: cleanZero(finalQuat.y),
        z: cleanZero(finalQuat.z),
        w: cleanZero(finalQuat.w),
      },
    });
  }

  // ORIGIN_AXES 模式
  const origin = feat.originRef
    ? resolvePointRef(feat.originRef, ctx)
    : { x: 0, y: 0, z: 0 };

  const rawZ = feat.zAxisRef
    ? resolveAxisDirectionRef(feat.zAxisRef, ctx)
    : { x: 0, y: 0, z: 1 };
  const zDir = normalizeVec(rawZ);

  let xCandidate = feat.xAxisRef
    ? resolveAxisDirectionRef(feat.xAxisRef, ctx)
    : { x: 1, y: 0, z: 0 };

  // Gram-Schmidt 正交化 X 軸（投影至垂直於 Z 的平面）
  const proj = subVec(xCandidate, scaleVec(zDir, dotVec(xCandidate, zDir)));
  if (Math.hypot(proj.x, proj.y, proj.z) < 1e-6) {
    xCandidate = chooseOrthogonalVector(zDir);
  } else {
    xCandidate = normalizeVec(proj);
  }

  const rotation = computeRotationFromNormalAndXDir(zDir, xCandidate);
  return getCoordSystemAxesFromPlacement({
    position: cleanVec(origin),
    rotation,
  });
}
