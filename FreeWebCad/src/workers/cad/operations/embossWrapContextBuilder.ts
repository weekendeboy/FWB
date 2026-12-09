/**
 * 曲面包覆/浮雕 2D 輪廓正規化與 UV 展開上下文建構器
 * File: FreeWebCad/src/workers/cad/operations/embossWrapContextBuilder.ts
 */

import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
  Handle_Geom_Surface,
} from '../../../types/occ';
import type {
  EmbossWrapFeature,
  FeatureNode,
  SketchFeature,
  WrapType,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { Point2D } from '../../../types/sketch';
import type {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import {
  SketchPlaneDefinition,
  normalizeVec,
  crossVec,
  dotVec,
  subVec,
  addVec,
  scaleVec,
} from '../../../utils/sketchPlaneMath';
import { OCCTScope } from '../OCCTScope';
import { resolveSubShapeRef } from '../TNPEngine';
import { getEnumNumericValue } from '../dagReferenceResolver';
import { buildSubShapeIndex, getSubShape } from './tesselate';
import {
  normalizeSketchEntities,
  buildEdgeSegmentsAndLoops,
  ClassifiedLoop,
} from './wireEdgeBuilder';
import {
  computePolygonSignedArea,
  computePolygonBBox,
  getInteriorTestPoint,
  isPointInPolygon,
} from './wireFaceNesting';
import {
  extractSolidsFromShape,
} from './booleanOps';

export interface MakeEmbossWrapParams {
  feature: EmbossWrapFeature;
  baseShape: TopoDS_Shape;
  allFeatures: FeatureNode[];
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumPlanes?: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
  resolveShapeByFeatureId?: (featureId: string) => TopoDS_Shape | undefined;
}

export interface MakeEmbossWrapResult {
  resultShape: TopoDS_Shape;
  toolShape?: TopoDS_Shape;
  repairedTargetFaces?: TopoSubShapeRef[];
}

export interface SketchLoopGroup2D {
  outer: Point2D[];
  holes: Point2D[][];
}

export interface UVWireAndFace {
  wire: TopoDS_Wire;
  face: TopoDS_Face;
}

export type SurfaceKind = 'CYLINDER' | 'CONE' | 'PLANE' | 'FREEFORM';

export interface SurfaceWrapContext {
  face: TopoDS_Face;
  kind: SurfaceKind;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  uMid: number;
  vMid: number;
  outwardSign: number;
  subdivideToleranceMm: number | null;
  mapPointToUV: (tx: number, ty: number) => Point2D;
  buildOffsetSurfaceHandle: (signedNormalDeltaMm: number) => Handle_Geom_Surface;
}

export const WIRE_JOIN_TOL = 1e-3;
export const UV_SEG_MIN_LEN = 1e-6;

export function clampVal(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function cleanClosedPolygon2D(pts: Point2D[], eps = 1e-5): Point2D[] {
  const cleaned: Point2D[] = [];
  for (const p of pts) {
    if (
      cleaned.length === 0 ||
      Math.hypot(p.x - cleaned[cleaned.length - 1].x, p.y - cleaned[cleaned.length - 1].y) > eps
    ) {
      cleaned.push({ x: p.x, y: p.y });
    }
  }
  while (
    cleaned.length > 1 &&
    Math.hypot(cleaned[0].x - cleaned[cleaned.length - 1].x, cleaned[0].y - cleaned[cleaned.length - 1].y) <= eps
  ) {
    cleaned.pop();
  }
  return cleaned;
}

export function subdivideClosedPolygon2D(pts: Point2D[], maxSegLenMm: number): Point2D[] {
  if (pts.length < 3 || maxSegLenMm <= 0) return pts;
  const out: Point2D[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const segLen = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(segLen / maxSegLenMm));
    for (let s = 0; s < steps; s++) {
      const t = s / steps;
      out.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
      });
    }
  }
  return out;
}

export function measureSolidSignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

export function resolveTargetFaces(
  oc: OpenCascadeInstance,
  feature: EmbossWrapFeature,
  baseShape: TopoDS_Shape,
  resolveShapeByFeatureId: ((id: string) => TopoDS_Shape | undefined) | undefined,
  internalScope: OCCTScope
): { faces: TopoDS_Face[]; repairedTargetFaces?: TopoSubShapeRef[] } {
  const faces: TopoDS_Face[] = [];
  const refs = feature.targetFaces ?? [];

  if (refs.length > 0) {
    let anyRepaired = false;
    const repaired: TopoSubShapeRef[] = [];

    for (const ref of refs) {
      const ownerShape =
        (ref.sourceFeatureId && resolveShapeByFeatureId?.(ref.sourceFeatureId)) || baseShape;
      if (!ownerShape || ownerShape.IsNull()) {
        throw new Error(`EMBOSS_WRAP「${feature.name}」找不到目標曲面所屬實體。`);
      }
      const match = resolveSubShapeRef(oc, ownerShape, ref, internalScope);
      if (!match || !match.resolvedShape || match.resolvedShape.IsNull()) {
        throw new Error(
          `EMBOSS_WRAP「${feature.name}」無法解析目標曲面 (${ref.persistentId})。`
        );
      }
      const face = internalScope.track(oc.TopoDS.Face_1(match.resolvedShape));
      faces.push(face);
      if (match.resolvedIndex !== ref.localIndex) {
        anyRepaired = true;
      }
      repaired.push(match.updatedRef);
    }
    return {
      faces,
      repairedTargetFaces: anyRepaired ? repaired : undefined,
    };
  }

  // 未顯式指定 targetFaces 時，回退萃取 baseShape 中首個可用表面（曲面主體或圓柱面優先）
  const idx = buildSubShapeIndex(oc, baseShape, internalScope);
  if (idx.faceCount === 0) {
    throw new Error(`EMBOSS_WRAP「${feature.name}」目標幾何不含任何可供包覆之表面。`);
  }
  const face = internalScope.track(oc.TopoDS.Face_1(getSubShape(oc, idx, 'FACE', 0)));
  faces.push(face);
  return { faces };
}

/**
 * 萃取並以 Bullseye 奇偶規則分群草圖之所有外環與孔島輪廓（轉置於包圍盒中心且套用偏移/旋轉）
 */
export function extractCenteredSketchLoopGroups(
  oc: OpenCascadeInstance,
  feature: EmbossWrapFeature,
  allFeatures: FeatureNode[],
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>,
  internalScope: OCCTScope
): SketchLoopGroup2D[] {
  const sketch = allFeatures.find(
    (f): f is SketchFeature => f.type === 'SKETCH' && f.id === feature.sourceSketchId
  );
  if (!sketch) {
    throw new Error(
      `EMBOSS_WRAP「${feature.name}」找不到來源 2D 草圖 (${feature.sourceSketchId})。`
    );
  }
  const plane = evaluatedSketchPlanes.get(sketch.id) ?? sketch.plane;
  const normalized = normalizeSketchEntities(sketch.entities);
  const { closedLoops, segments } = buildEdgeSegmentsAndLoops(
    oc,
    normalized,
    plane,
    internalScope
  );

  // 串接開放圖元線段為封閉多邊形環
  const used = new Uint8Array(segments.length);
  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkWire.Add_1(segments[i].edge);
    used[i] = 1;

    const loopStart = segments[i].start;
    let currentEnd = segments[i].end;
    const loopPolygon: Point2D[] = [...segments[i].samples];

    let foundNext = true;
    while (foundNext) {
      if (Math.hypot(currentEnd.x - loopStart.x, currentEnd.y - loopStart.y) <= WIRE_JOIN_TOL) {
        break;
      }
      foundNext = false;
      for (let j = 0; j < segments.length; j++) {
        if (used[j]) continue;
        if (Math.hypot(segments[j].start.x - currentEnd.x, segments[j].start.y - currentEnd.y) <= WIRE_JOIN_TOL) {
          mkWire.Add_1(segments[j].edge);
          currentEnd = segments[j].end;
          loopPolygon.push(...segments[j].samples.slice(1));
          used[j] = 1;
          foundNext = true;
          break;
        }
        if (Math.hypot(segments[j].end.x - currentEnd.x, segments[j].end.y - currentEnd.y) <= WIRE_JOIN_TOL) {
          mkWire.Add_1(segments[j].edge);
          currentEnd = segments[j].start;
          loopPolygon.push(...[...segments[j].samples].reverse().slice(1));
          used[j] = 1;
          foundNext = true;
          break;
        }
      }
    }

    if (
      Math.hypot(currentEnd.x - loopStart.x, currentEnd.y - loopStart.y) <= WIRE_JOIN_TOL &&
      mkWire.IsDone()
    ) {
      const cleaned = cleanClosedPolygon2D(loopPolygon, 1e-5);
      if (cleaned.length < 3) continue;
      const signedArea = computePolygonSignedArea(cleaned);
      if (Math.abs(signedArea) <= 1e-6) continue;
      const bbox = computePolygonBBox(cleaned);
      const testPoint = getInteriorTestPoint(cleaned, bbox);
      const wire = internalScope.track(mkWire.Wire());
      const clLoop: ClassifiedLoop = {
        wire,
        polygon: cleaned,
        bbox,
        signedArea,
        testPoint,
        depth: 0,
      };
      closedLoops.push(clLoop);
    }
  }

  // 對既有 closedLoops（如圓/橢圓）也規範化頂點去重與 bbox
  const validLoops: ClassifiedLoop[] = [];
  for (const loop of closedLoops) {
    const cleaned = cleanClosedPolygon2D(loop.polygon, 1e-5);
    if (cleaned.length < 3) continue;
    const area = computePolygonSignedArea(cleaned);
    if (Math.abs(area) <= 1e-6) continue;
    const bbox = computePolygonBBox(cleaned);
    const testPoint = getInteriorTestPoint(cleaned, bbox);
    validLoops.push({
      wire: loop.wire,
      polygon: cleaned,
      bbox,
      signedArea: area,
      testPoint,
      depth: 0,
    });
  }

  if (validLoops.length === 0) {
    throw new Error(
      `EMBOSS_WRAP「${feature.name}」的來源草圖「${sketch.name}」不包含任何有效的封閉輪廓。`
    );
  }

  // Bullseye 嵌套深度分析
  for (let i = 0; i < validLoops.length; i++) {
    for (let j = 0; j < validLoops.length; j++) {
      if (i === j) continue;
      const ob = validLoops[j].bbox;
      const ib = validLoops[i].bbox;
      if (
        Math.abs(validLoops[j].signedArea) > Math.abs(validLoops[i].signedArea) &&
        ob.minX <= ib.minX + 1e-4 &&
        ob.minY <= ib.minY + 1e-4 &&
        ob.maxX >= ib.maxX - 1e-4 &&
        ob.maxY >= ib.maxY - 1e-4 &&
        isPointInPolygon(validLoops[i].testPoint, validLoops[j].polygon)
      ) {
        validLoops[i].depth += 1;
      }
    }
  }

  const outerLoops = validLoops
    .filter((l) => l.depth % 2 === 0)
    .sort((a, b) => Math.abs(b.signedArea) - Math.abs(a.signedArea));

  if (outerLoops.length === 0) {
    throw new Error(
      `EMBOSS_WRAP「${feature.name}」無法於草圖「${sketch.name}」識別有效外圍輪廓。`
    );
  }

  // 計算全部外框之全域包圍盒中心 (xc, yc)
  let gMinX = Infinity;
  let gMinY = Infinity;
  let gMaxX = -Infinity;
  let gMaxY = -Infinity;
  for (const ol of outerLoops) {
    if (ol.bbox.minX < gMinX) gMinX = ol.bbox.minX;
    if (ol.bbox.minY < gMinY) gMinY = ol.bbox.minY;
    if (ol.bbox.maxX > gMaxX) gMaxX = ol.bbox.maxX;
    if (ol.bbox.maxY > gMaxY) gMaxY = ol.bbox.maxY;
  }
  const xc = 0.5 * (gMinX + gMaxX);
  const yc = 0.5 * (gMinY + gMaxY);

  const rotRad = ((feature.rotationDeg ?? 0) * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);
  const offX = feature.originOffsetX ?? 0;
  const offY = feature.originOffsetY ?? 0;

  const transformPt = (p: Point2D): Point2D => {
    const dx = p.x - xc;
    const dy = p.y - yc;
    return {
      x: dx * cosR - dy * sinR + offX,
      y: dx * sinR + dy * cosR + offY,
    };
  };

  const groups: SketchLoopGroup2D[] = [];
  for (const outer of outerLoops) {
    const holes = validLoops.filter((l) => {
      if (l.depth !== outer.depth + 1) return false;
      const ob = outer.bbox;
      const hb = l.bbox;
      if (
        ob.minX <= hb.minX + 1e-4 &&
        ob.minY <= hb.minY + 1e-4 &&
        ob.maxX >= hb.maxX - 1e-4 &&
        ob.maxY >= hb.maxY - 1e-4
      ) {
        return isPointInPolygon(l.testPoint, outer.polygon);
      }
      return false;
    });

    const outerPts = outer.polygon.map(transformPt);
    const holesPts = holes.map((h) => h.polygon.map(transformPt));
    groups.push({ outer: outerPts, holes: holesPts });
  }

  return groups;
}

/**
 * 檢查沿 D1(u, v) = (d1u x d1v) 方向是否指向實體外側（支援外圓柱面與內孔壁）
 */
export function detectOutwardSignOnFace(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  hasSolids: boolean,
  targetFace: TopoDS_Face,
  pMid: Vector3D,
  geomNormal: Vector3D,
  scope: OCCTScope
): number {
  const nLen = Math.hypot(geomNormal.x, geomNormal.y, geomNormal.z);
  if (nLen <= 1e-9) return 1;
  const nUnit = { x: geomNormal.x / nLen, y: geomNormal.y / nLen, z: geomNormal.z / nLen };

  if (hasSolids && typeof oc.BRepClass3d_SolidClassifier_2 === 'function') {
    const outVal = oc.TopAbs_State?.TopAbs_OUT?.value ?? 1;
    const inVal = oc.TopAbs_State?.TopAbs_IN?.value ?? 0;
    const solids = extractSolidsFromShape(oc, baseShape, scope);
    if (solids.length > 0) {
      const eps = 0.05;
      const pPlus = addVec(pMid, scaleVec(nUnit, eps));
      const pMinus = addVec(pMid, scaleVec(nUnit, -eps));
      const gpPlus = scope.track(new oc.gp_Pnt_3(pPlus.x, pPlus.y, pPlus.z));
      const gpMinus = scope.track(new oc.gp_Pnt_3(pMinus.x, pMinus.y, pMinus.z));

      let plusInAnySolid = false;
      let minusInAnySolid = false;
      let plusOutAll = true;
      let minusOutAll = true;

      for (const s of solids) {
        const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(s));
        cls.Perform(gpPlus, 1e-5);
        const sPlus = cls.State().value;
        cls.Perform(gpMinus, 1e-5);
        const sMinus = cls.State().value;
        if (sPlus === inVal) plusInAnySolid = true;
        if (sMinus === inVal) minusInAnySolid = true;
        if (sPlus !== outVal) plusOutAll = false;
        if (sMinus !== outVal) minusOutAll = false;
      }

      if (plusOutAll && minusInAnySolid) return 1;
      if (minusOutAll && plusInAnySolid) return -1;
      if (plusInAnySolid && !minusInAnySolid) return -1;
      if (minusInAnySolid && !plusInAnySolid) return 1;
    }
  }

  // Fallback：檢查 TopoDS_Face 拓撲朝向
  if (typeof targetFace.Orientation_1 === 'function') {
    const ori = targetFace.Orientation_1();
    const oriNum = typeof ori === 'number' ? ori : ori.value;
    const revRaw = oc.TopAbs_Orientation?.TopAbs_REVERSED;
    const revNum = typeof revRaw === 'number' ? revRaw : revRaw?.value ?? 1;
    if (oriNum === revNum) return -1;
  }
  return 1;
}

/**
 * 分析單一目標曲面之參數化特性並建構等弧長/法向投影映射與偏置曲面工廠
 */
export function buildSurfaceWrapContext(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  baseShape: TopoDS_Shape,
  hasSolids: boolean,
  wrapType: WrapType,
  isReversed: boolean,
  scaleUParam: number | undefined,
  internalScope: OCCTScope
): SurfaceWrapContext {
  const adaptor = internalScope.track(new oc.BRepAdaptor_Surface_2(face, true));
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;
  const planeVal = getEnumNumericValue(surfEnum, 'GeomAbs_Plane');
  const cylVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cylinder');
  const coneVal = getEnumNumericValue(surfEnum, 'GeomAbs_Cone');
  const typeVal = adaptor.GetType().value;

  const uMin = typeof adaptor.FirstUParameter === 'function' ? adaptor.FirstUParameter() : 0;
  const uMax = typeof adaptor.LastUParameter === 'function' ? adaptor.LastUParameter() : 2 * Math.PI;
  const vMin = typeof adaptor.FirstVParameter === 'function' ? adaptor.FirstVParameter() : 0;
  const vMax = typeof adaptor.LastVParameter === 'function' ? adaptor.LastVParameter() : 10;

  const uMid = 0.5 * (uMin + uMax);
  const vMid = 0.5 * (vMin + vMax);

  const gpP0 = internalScope.track(new oc.gp_Pnt_1());
  const gpD1u = internalScope.track(new oc.gp_Vec_1());
  const gpD1v = internalScope.track(new oc.gp_Vec_1());

  let pMid: Vector3D = { x: 0, y: 0, z: 0 };
  let d1uVec: Vector3D = { x: 1, y: 0, z: 0 };
  let d1vVec: Vector3D = { x: 0, y: 1, z: 0 };

  if (typeof adaptor.D1 === 'function') {
    adaptor.D1(uMid, vMid, gpP0, gpD1u, gpD1v);
    pMid = { x: gpP0.X(), y: gpP0.Y(), z: gpP0.Z() };
    d1uVec = { x: gpD1u.X(), y: gpD1u.Y(), z: gpD1u.Z() };
    d1vVec = { x: gpD1v.X(), y: gpD1v.Y(), z: gpD1v.Z() };
  }

  const geomNormal = crossVec(d1uVec, d1vVec);
  const outwardSign = detectOutwardSignOnFace(
    oc,
    baseShape,
    hasSolids,
    face,
    pMid,
    geomNormal,
    internalScope
  );

  const uSign = isReversed ? -1 : 1;
  const scaleU = scaleUParam && Number.isFinite(scaleUParam) && scaleUParam > 0 ? scaleUParam : 1.0;

  // 1. 解析圓柱面 (GeomAbs_Cylinder)
  if (cylVal !== undefined && typeVal === cylVal && typeof adaptor.Cylinder === 'function') {
    const gpCyl = internalScope.track(adaptor.Cylinder());
    const radius = gpCyl.Radius();
    const ax3 = internalScope.track(gpCyl.Position());

    const mapPointToUV = (tx: number, ty: number): Point2D => {
      const scaledX = tx * scaleU;
      const v = vMid + ty;
      if (wrapType === 'SIMPLE_PROJECTION') {
        const ratio = clampVal(scaledX / Math.max(1e-4, radius), -0.985, 0.985);
        return {
          x: uMid + uSign * Math.asin(ratio),
          y: v,
        };
      }
      // ANALYTICAL_SPLINE：嚴格弧長守恆 Δs = R · Δu ≡ tx
      return {
        x: uMid + uSign * (scaledX / Math.max(1e-4, radius)),
        y: v,
      };
    };

    const buildOffsetSurfaceHandle = (signedNormalDeltaMm: number): Handle_Geom_Surface => {
      const effRadius = radius + signedNormalDeltaMm * outwardSign;
      if (effRadius <= 0.1) {
        throw new Error(
          `EMBOSS_WRAP 雕刻深度過大：圓柱半徑 ${radius.toFixed(2)} mm 無法向內偏置至 ${effRadius.toFixed(2)} mm。`
        );
      }
      const cylSurf = internalScope.trackTransient(new oc.Geom_CylindricalSurface_1(ax3, effRadius));
      return internalScope.track(new oc.Handle_Geom_Surface_2(cylSurf));
    };

    return {
      face,
      kind: 'CYLINDER',
      uMin,
      uMax,
      vMin,
      vMax,
      uMid,
      vMid,
      outwardSign,
      subdivideToleranceMm: wrapType === 'SIMPLE_PROJECTION' ? Math.max(0.4, radius / 16) : null,
      mapPointToUV,
      buildOffsetSurfaceHandle,
    };
  }

  // 2. 解析圓錐面 (GeomAbs_Cone)
  if (coneVal !== undefined && typeVal === coneVal && typeof adaptor.Cone === 'function') {
    const gpCone = internalScope.track(adaptor.Cone());
    const semiAngle = gpCone.SemiAngle();
    const refRadius = gpCone.RefRadius();
    const ax3 = internalScope.track(gpCone.Position());
    const sinA = Math.sin(semiAngle);
    const cosA = Math.max(0.15, Math.cos(semiAngle));
    const rAnchor = Math.max(0.25, Math.abs(refRadius + vMid * sinA));

    const mapPointToUV = (tx: number, ty: number): Point2D => {
      const scaledX = tx * scaleU;
      if (wrapType === 'SIMPLE_PROJECTION') {
        const v = vMid + ty;
        const rLocal = Math.max(0.25, Math.abs(refRadius + v * sinA));
        const ratio = clampVal(scaledX / rLocal, -0.985, 0.985);
        return {
          x: uMid + uSign * Math.asin(ratio),
          y: v,
        };
      }
      // ANALYTICAL_SPLINE：圓錐等距扇形展開 (Isometric Cone Development)
      if (Math.abs(sinA) < 1e-4) {
        return {
          x: uMid + uSign * (scaledX / rAnchor),
          y: vMid + ty,
        };
      }
      const rho0 = rAnchor / Math.abs(sinA);
      const dirSign = Math.sign((refRadius + vMid * sinA) * sinA) || 1;
      const dVert = Math.max(0.5, rho0 + dirSign * ty);
      const rho = Math.hypot(scaledX, dVert);
      const v = vMid + dirSign * (rho - rho0);
      const thetaFan = Math.atan2(scaledX, dVert);
      const u = uMid + uSign * (thetaFan / Math.abs(sinA));
      return { x: u, y: v };
    };

    const buildOffsetSurfaceHandle = (signedNormalDeltaMm: number): Handle_Geom_Surface => {
      const dr0 = (signedNormalDeltaMm * outwardSign) / cosA;
      const coneSurf = internalScope.trackTransient(
        new oc.Geom_ConicalSurface_1(ax3, semiAngle, refRadius + dr0)
      );
      return internalScope.track(new oc.Handle_Geom_Surface_2(coneSurf));
    };

    return {
      face,
      kind: 'CONE',
      uMin,
      uMax,
      vMin,
      vMax,
      uMid,
      vMid,
      outwardSign,
      subdivideToleranceMm: Math.max(0.5, rAnchor / 14),
      mapPointToUV,
      buildOffsetSurfaceHandle,
    };
  }

  // 3. 自由曲面 (BSpline / Bezier / 旋轉 / 掃掠 / 平坦面)
  if (typeof oc.BRep_Tool.Surface_2 !== 'function') {
    throw new Error('當前 OCCT WASM 環境不支援 BRep_Tool.Surface_2。');
  }
  const hBaseSurf = internalScope.track(oc.BRep_Tool.Surface_2(face));

  const su0 = Math.max(1e-4, Math.hypot(d1uVec.x, d1uVec.y, d1uVec.z));
  const sv0 = Math.max(1e-4, Math.hypot(d1vVec.x, d1vVec.y, d1vVec.z));
  const eU0 = normalizeVec(d1uVec);
  const eVRaw = subVec(d1vVec, scaleVec(eU0, dotVec(d1vVec, eU0)));
  const eV0 =
    Math.hypot(eVRaw.x, eVRaw.y, eVRaw.z) > 1e-6
      ? normalizeVec(eVRaw)
      : normalizeVec(crossVec(geomNormal, eU0));

  const padU = Math.min(1e-4, (uMax - uMin) * 1e-4);
  const padV = Math.min(1e-4, (vMax - vMin) * 1e-4);
  const isPlane = planeVal !== undefined && typeVal === planeVal;

  const mapPointToUV = (tx: number, ty: number): Point2D => {
    const scaledX = uSign * tx * scaleU;
    if (isPlane || typeof adaptor.D1 !== 'function') {
      return {
        x: clampVal(uMid + scaledX / su0, uMin + padU, uMax - padU),
        y: clampVal(vMid + ty / sv0, vMin + padV, vMax - padV),
      };
    }

    if (wrapType === 'SIMPLE_PROJECTION') {
      // 由中心切空間點 Q = P0 + scaledX*eU0 + ty*eV0，進行 3 次阻尼牛頓迭代尋找曲面最近 (u, v)
      const qTarget = addVec(pMid, addVec(scaleVec(eU0, scaledX), scaleVec(eV0, ty)));
      let u = clampVal(uMid + scaledX / su0, uMin + padU, uMax - padU);
      let v = clampVal(vMid + ty / sv0, vMin + padV, vMax - padV);

      for (let iter = 0; iter < 3; iter++) {
        adaptor.D1(u, v, gpP0, gpD1u, gpD1v);
        const rx = qTarget.x - gpP0.X();
        const ry = qTarget.y - gpP0.Y();
        const rz = qTarget.z - gpP0.Z();

        const duVec = { x: gpD1u.X(), y: gpD1u.Y(), z: gpD1u.Z() };
        const dvVec = { x: gpD1v.X(), y: gpD1v.Y(), z: gpD1v.Z() };
        const g11 = Math.max(1e-6, dotVec(duVec, duVec));
        const g12 = dotVec(duVec, dvVec);
        const g22 = Math.max(1e-6, dotVec(dvVec, dvVec));
        const det = g11 * g22 - g12 * g12;
        if (Math.abs(det) <= 1e-9) break;

        const r = { x: rx, y: ry, z: rz };
        const rhs1 = dotVec(r, duVec);
        const rhs2 = dotVec(r, dvVec);
        const duStep = (rhs1 * g22 - rhs2 * g12) / det;
        const dvStep = (g11 * rhs2 - g12 * rhs1) / det;
        u = clampVal(u + duStep, uMin + padU, uMax - padU);
        v = clampVal(v + dvStep, vMin + padV, vMax - padV);
      }
      return { x: u, y: v };
    }

    // ANALYTICAL_SPLINE (自由曲面)：沿曲面參數度量進行 4 步中點弧長數值積分
    let u = uMid;
    let v = vMid;
    const steps = 4;
    const stepX = scaledX / steps;
    const stepY = ty / steps;
    for (let s = 0; s < steps; s++) {
      adaptor.D1(u, v, gpP0, gpD1u, gpD1v);
      const su = Math.max(1e-4, Math.hypot(gpD1u.X(), gpD1u.Y(), gpD1u.Z()));
      const sv = Math.max(1e-4, Math.hypot(gpD1v.X(), gpD1v.Y(), gpD1v.Z()));
      const uHalf = clampVal(u + 0.5 * (stepX / su), uMin + padU, uMax - padU);
      const vHalf = clampVal(v + 0.5 * (stepY / sv), vMin + padV, vMax - padV);

      adaptor.D1(uHalf, vHalf, gpP0, gpD1u, gpD1v);
      const suMid = Math.max(1e-4, Math.hypot(gpD1u.X(), gpD1u.Y(), gpD1u.Z()));
      const svMid = Math.max(1e-4, Math.hypot(gpD1v.X(), gpD1v.Y(), gpD1v.Z()));
      u = clampVal(u + stepX / suMid, uMin + padU, uMax - padU);
      v = clampVal(v + stepY / svMid, vMin + padV, vMax - padV);
    }
    return { x: u, y: v };
  };

  const buildOffsetSurfaceHandle = (signedNormalDeltaMm: number): Handle_Geom_Surface => {
    if (Math.abs(signedNormalDeltaMm) < 1e-7) {
      return hBaseSurf;
    }
    if (typeof oc.Geom_OffsetSurface !== 'function') {
      throw new Error('當前 OCCT WASM 環境不支援 Geom_OffsetSurface。');
    }
    const offSurf = internalScope.trackTransient(
      new oc.Geom_OffsetSurface(hBaseSurf, signedNormalDeltaMm * outwardSign, true)
    );
    return internalScope.track(new oc.Handle_Geom_Surface_2(offSurf));
  };

  return {
    face,
    kind: isPlane ? 'PLANE' : 'FREEFORM',
    uMin,
    uMax,
    vMin,
    vMax,
    uMid,
    vMid,
    outwardSign,
    subdivideToleranceMm: isPlane ? null : 1.5,
    mapPointToUV,
    buildOffsetSurfaceHandle,
  };
}

/**
 * 將 2D (u, v) 多邊形於指定 Handle_Geom_Surface 上轉換為 100% 貼合 3D 空間邊線的 Wire 與修剪面 Face
 */