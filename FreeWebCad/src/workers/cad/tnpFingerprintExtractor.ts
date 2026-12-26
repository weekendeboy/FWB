/**
 * TNP 子圖元幾何指紋提取與類型相容性檢查
 * File: FreeWebCad/src/workers/cad/tnpFingerprintExtractor.ts
 */

import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Vertex,
  BRepAdaptor_Curve,
} from '../../types/occ';
import type {
  TopoFingerprint,
  TopoSubShapeRef,
  TopoShapeType,
  SurfaceType,
  CurveType,
  TnpResolutionStatus,
  TnpSelectionIntent,
} from '../../types/tnp';
import type { Vector3D } from '../../types/math';
import { OCCTScope } from './OCCTScope';
import { buildSubShapeIndex, getSubShape, SubShapeKind } from './operations/tesselate';

export type { TnpResolutionStatus };
/** @deprecated 請改用 types/tnp.ts 之 TnpResolutionStatus（保留相容舊匯出） */
export type TNPResolutionStatus = TnpResolutionStatus;

const SHAPE_HASH_UPPER = 0x3fffffff;
const MAX_ADJACENT_FACES = 8;
const MAX_INCIDENT_EDGES = 8;

function roundNum(val: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function safeShapeHash(shape: TopoDS_Shape): number {
  if (typeof shape.HashCode !== 'function') return 0;
  try {
    return shape.HashCode(SHAPE_HASH_UPPER);
  } catch {
    return 0;
  }
}

function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  try {
    return typeof a.IsSame === 'function' ? a.IsSame(b) : a === b;
  } catch {
    return false;
  }
}

function classifyCurveTypeFromAdaptor(
  oc: OpenCascadeInstance,
  curveAdaptor: BRepAdaptor_Curve
): CurveType | undefined {
  const typeVal = curveAdaptor.GetType()?.value;
  const curveEnum = oc.GeomAbs_CurveType as Record<string, unknown> | undefined;
  if (!curveEnum) return undefined;

  const lineVal = getEnumVal(curveEnum, 'GeomAbs_Line');
  const circleVal = getEnumVal(curveEnum, 'GeomAbs_Circle');
  const ellipseVal = getEnumVal(curveEnum, 'GeomAbs_Ellipse');
  const hyperbolaVal = getEnumVal(curveEnum, 'GeomAbs_Hyperbola');
  const parabolaVal = getEnumVal(curveEnum, 'GeomAbs_Parabola');
  const bezierVal = getEnumVal(curveEnum, 'GeomAbs_BezierCurve');
  const bsplineVal = getEnumVal(curveEnum, 'GeomAbs_BSplineCurve');

  if (lineVal !== undefined && typeVal === lineVal) return 'LINE';
  if (circleVal !== undefined && typeVal === circleVal) return 'CIRCLE';
  if (ellipseVal !== undefined && typeVal === ellipseVal) return 'ELLIPSE';
  if (hyperbolaVal !== undefined && typeVal === hyperbolaVal) return 'HYPERBOLA';
  if (parabolaVal !== undefined && typeVal === parabolaVal) return 'PARABOLA';
  if (
    (bsplineVal !== undefined && typeVal === bsplineVal) ||
    (bezierVal !== undefined && typeVal === bezierVal)
  ) {
    return 'BSPLINE';
  }
  return 'OTHER';
}

function normalizeVec(dx: number, dy: number, dz: number): Vector3D | undefined {
  const len = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(len) || len <= 1e-9) return undefined;
  return { x: dx / len, y: dy / len, z: dz / len };
}

function computeEdgeEndpointDirections(
  curveAdaptor: BRepAdaptor_Curve,
  u1: number,
  u2: number,
  scope: OCCTScope
): { startDir?: Vector3D; endDir?: Vector3D } {
  if (!Number.isFinite(u1) || !Number.isFinite(u2)) return {};
  const du = u2 - u1;
  if (Math.abs(du) <= 1e-9) return {};

  const eps = Math.min(Math.abs(du) * 0.25, Math.max(1e-5, Math.abs(du) * 1e-3));
  const step = du > 0 ? eps : -eps;

  const pStart = scope.track(curveAdaptor.Value(u1));
  const pStartNext = scope.track(curveAdaptor.Value(u1 + step));
  const startDir = normalizeVec(
    pStartNext.X() - pStart.X(),
    pStartNext.Y() - pStart.Y(),
    pStartNext.Z() - pStart.Z()
  );

  const pEnd = scope.track(curveAdaptor.Value(u2));
  const pEndPrev = scope.track(curveAdaptor.Value(u2 - step));
  // 端點前進方向（由 u2-step 指向 u2）
  const endDir = normalizeVec(
    pEnd.X() - pEndPrev.X(),
    pEnd.Y() - pEndPrev.Y(),
    pEnd.Z() - pEndPrev.Z()
  );

  return { startDir, endDir };
}

function extractFaceSurfaceInfo(
  oc: OpenCascadeInstance,
  topoFace: TopoDS_Face,
  scope: OCCTScope
): { surfaceType?: SurfaceType; normalOrDirection?: Vector3D } {
  let surfaceType: SurfaceType | undefined = undefined;
  let normalOrDirection: Vector3D | undefined = undefined;

  try {
    const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(topoFace, true));
    const typeVal = surfAdaptor.GetType()?.value;
    const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown> | undefined;

    if (surfEnum) {
      const planeVal = getEnumVal(surfEnum, 'GeomAbs_Plane');
      const cylVal = getEnumVal(surfEnum, 'GeomAbs_Cylinder');
      const coneVal = getEnumVal(surfEnum, 'GeomAbs_Cone');
      const sphereVal = getEnumVal(surfEnum, 'GeomAbs_Sphere');
      const torusVal = getEnumVal(surfEnum, 'GeomAbs_Torus');
      const bezierVal = getEnumVal(surfEnum, 'GeomAbs_BezierSurface');
      const bsplineVal = getEnumVal(surfEnum, 'GeomAbs_BSplineSurface');
      const revVal = getEnumVal(surfEnum, 'GeomAbs_SurfaceOfRevolution');
      const extVal = getEnumVal(surfEnum, 'GeomAbs_SurfaceOfExtrusion');

      if (planeVal !== undefined && typeVal === planeVal) {
        surfaceType = 'PLANE';
        const pln = scope.track(surfAdaptor.Plane());
        const pos = scope.track(pln.Position());
        const dir = scope.track(pos.Direction());
        let nx = dir.X();
        let ny = dir.Y();
        let nz = dir.Z();

        // 左手系 gp_Ax3 (!pos.Direct()) 時 UV 參變法向為 X×Y = -Direction，必須先翻轉再乘 TopAbs_REVERSED，否則將與網格真實外法向相反 (180° / score=3.0)
        if (typeof pos.Direct === 'function' && !pos.Direct()) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }

        // 檢查表面法向方向性 (Reversed 需取反)
        const ori =
          typeof topoFace.Orientation_1 === 'function'
            ? topoFace.Orientation_1()
            : topoFace.Orientation();
        const revEnumVal = getEnumVal(
          oc.TopAbs_Orientation as unknown as Record<string, unknown> | undefined,
          'TopAbs_REVERSED'
        );
        const oriVal =
          typeof ori === 'object' && ori !== null && 'value' in ori
            ? (ori as { value: number }).value
            : Number(ori);
        const isReversed = revEnumVal !== undefined ? oriVal === revEnumVal : oriVal === 1;
        if (isReversed) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        normalOrDirection = { x: nx, y: ny, z: nz };
      } else if (cylVal !== undefined && typeVal === cylVal) {
        surfaceType = 'CYLINDER';
      } else if (coneVal !== undefined && typeVal === coneVal) {
        surfaceType = 'CONE';
      } else if (sphereVal !== undefined && typeVal === sphereVal) {
        surfaceType = 'SPHERE';
      } else if (torusVal !== undefined && typeVal === torusVal) {
        surfaceType = 'TORUS';
      } else if (
        (bsplineVal !== undefined && typeVal === bsplineVal) ||
        (bezierVal !== undefined && typeVal === bezierVal)
      ) {
        surfaceType = 'BSPLINE_SURFACE';
      } else if (revVal !== undefined && typeVal === revVal) {
        surfaceType = 'REVOLUTION';
      } else if (extVal !== undefined && typeVal === extVal) {
        surfaceType = 'EXTRUSION';
      } else {
        surfaceType = 'OTHER';
      }
    }
  } catch {
    surfaceType = undefined;
  }

  return { surfaceType, normalOrDirection };
}

interface EdgeFaceAdjacencyCacheEntry {
  edgeBuckets: Map<number, Array<{ edge: TopoDS_Shape; faceIndices: number[] }>>;
  faceSummaries: Array<string | null>;
}

const edgeFaceAdjacencyCache = new WeakMap<
  OCCTScope,
  WeakMap<TopoDS_Shape, EdgeFaceAdjacencyCacheEntry>
>();

function getOrBuildEdgeFaceAdjacency(
  oc: OpenCascadeInstance,
  parentSolid: TopoDS_Shape,
  outerScope: OCCTScope
): EdgeFaceAdjacencyCacheEntry {
  let perScope = edgeFaceAdjacencyCache.get(outerScope);
  const existing = perScope?.get(parentSolid);
  if (existing) {
    return existing;
  }

  const subIndex = buildSubShapeIndex(oc, parentSolid, outerScope);
  const edgeBuckets = new Map<number, Array<{ edge: TopoDS_Shape; faceIndices: number[] }>>();
  for (let eIdx = 0; eIdx < subIndex.edges.length; eIdx++) {
    const eShape = subIndex.edges[eIdx];
    const h = safeShapeHash(eShape);
    const list = edgeBuckets.get(h);
    if (list) {
      list.push({ edge: eShape, faceIndices: [] });
    } else {
      edgeBuckets.set(h, [{ edge: eShape, faceIndices: [] }]);
    }
  }

  for (let fIdx = 0; fIdx < subIndex.faces.length; fIdx++) {
    const faceShape = subIndex.faces[fIdx];
    const faceScope = new OCCTScope();
    try {
      const edgeExp = faceScope.track(
        new oc.TopExp_Explorer_2(
          faceShape,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (edgeExp.More()) {
        const eShape = faceScope.track(edgeExp.Current());
        const bucket = edgeBuckets.get(safeShapeHash(eShape));
        if (bucket) {
          for (const item of bucket) {
            if (isSameShape(item.edge, eShape)) {
              const idxs = item.faceIndices;
              if (idxs.length < MAX_ADJACENT_FACES && idxs[idxs.length - 1] !== fIdx) {
                idxs.push(fIdx);
              }
              break;
            }
          }
        }
        edgeExp.Next();
      }
    } catch {
      // 忽略單一面邊線走訪失敗，維持其他鄰面建表
    } finally {
      faceScope.dispose();
    }
  }

  const entry: EdgeFaceAdjacencyCacheEntry = {
    edgeBuckets,
    faceSummaries: new Array<string | null>(subIndex.faces.length).fill(null),
  };

  if (!perScope) {
    perScope = new WeakMap<TopoDS_Shape, EdgeFaceAdjacencyCacheEntry>();
    edgeFaceAdjacencyCache.set(outerScope, perScope);
    outerScope.onDispose(() => {
      edgeFaceAdjacencyCache.delete(outerScope);
    });
  }
  perScope.set(parentSolid, entry);
  return entry;
}

function collectAdjacentSupportFacesForEdge(
  oc: OpenCascadeInstance,
  topoEdge: TopoDS_Edge,
  parentSolid: TopoDS_Shape,
  outerScope: OCCTScope,
  sourceFeatureId?: string
): string[] {
  const results: string[] = [];
  if (!parentSolid || parentSolid.IsNull()) return results;

  const entry = getOrBuildEdgeFaceAdjacency(oc, parentSolid, outerScope);
  const bucket = entry.edgeBuckets.get(safeShapeHash(topoEdge));
  if (!bucket) return results;

  let faceIndices: number[] | null = null;
  for (const item of bucket) {
    if (isSameShape(item.edge, topoEdge)) {
      faceIndices = item.faceIndices;
      break;
    }
  }
  if (!faceIndices || faceIndices.length === 0) return results;

  const subIndex = buildSubShapeIndex(oc, parentSolid, outerScope);
  const prefix = sourceFeatureId ? `${sourceFeatureId}:Face:` : 'Face:';

  for (const fIdx of faceIndices) {
    if (results.length >= MAX_ADJACENT_FACES) break;
    let summary = entry.faceSummaries[fIdx];
    if (summary === null) {
      const faceShape = subIndex.faces[fIdx];
      const faceScope = new OCCTScope();
      try {
        const tFace = faceScope.track(oc.TopoDS.Face_1(faceShape));
        const fProps = faceScope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(tFace, fProps, false, false);
        const area = roundNum(fProps.Mass(), 1);
        const { surfaceType, normalOrDirection } = extractFaceSurfaceInfo(oc, tFace, faceScope);
        if (normalOrDirection) {
          const nx = roundNum(normalOrDirection.x, 3);
          const ny = roundNum(normalOrDirection.y, 3);
          const nz = roundNum(normalOrDirection.z, 3);
          summary = `${fIdx}|n(${nx},${ny},${nz})|a(${area})`;
        } else {
          summary = `${fIdx}|type(${surfaceType ?? 'OTHER'})|a(${area})`;
        }
      } catch {
        // 忽略單一面摘要失敗，維持其他鄰面擷取
        summary = '';
      } finally {
        faceScope.dispose();
      }
      entry.faceSummaries[fIdx] = summary;
    }
    if (summary.length > 0) {
      results.push(`${prefix}${summary}`);
    }
  }

  return results;
}

function collectIncidentEdgeHintsForVertex(
  oc: OpenCascadeInstance,
  topoVertex: TopoDS_Vertex,
  vertexCoord: Vector3D,
  parentSolid: TopoDS_Shape,
  outerScope: OCCTScope
): { hints: string[]; meanDirection?: Vector3D } {
  const hints: string[] = [];
  if (!parentSolid || parentSolid.IsNull()) return { hints };

  const vertexHash = safeShapeHash(topoVertex);
  const subIndex = buildSubShapeIndex(oc, parentSolid, outerScope);

  let sumX = 0;
  let sumY = 0;
  let sumZ = 0;
  let firstDir: Vector3D | undefined = undefined;

  for (let eIdx = 0; eIdx < subIndex.edges.length; eIdx++) {
    if (hints.length >= MAX_INCIDENT_EDGES) break;
    const edgeShape = subIndex.edges[eIdx];
    const edgeScope = new OCCTScope();
    try {
      let touchesVertex = false;
      const vertExp = edgeScope.track(
        new oc.TopExp_Explorer_2(
          edgeShape,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (vertExp.More()) {
        const vShape = edgeScope.track(vertExp.Current());
        if (safeShapeHash(vShape) === vertexHash && isSameShape(vShape, topoVertex)) {
          touchesVertex = true;
          break;
        }
        vertExp.Next();
      }
      if (!touchesVertex) continue;

      const tEdge = edgeScope.track(oc.TopoDS.Edge_1(edgeShape));
      const eProps = edgeScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(tEdge, eProps, false, false);
      const len = roundNum(eProps.Mass(), 2);

      let curveTag: CurveType = 'OTHER';
      let outgoingDir: Vector3D | undefined = undefined;
      try {
        const curveAdaptor = edgeScope.track(new oc.BRepAdaptor_Curve_2(tEdge));
        curveTag = classifyCurveTypeFromAdaptor(oc, curveAdaptor) ?? 'OTHER';
        const u1 = curveAdaptor.FirstParameter();
        const u2 = curveAdaptor.LastParameter();
        const p1 = edgeScope.track(curveAdaptor.Value(u1));
        const p2 = edgeScope.track(curveAdaptor.Value(u2));
        const d1 = Math.hypot(
          p1.X() - vertexCoord.x,
          p1.Y() - vertexCoord.y,
          p1.Z() - vertexCoord.z
        );
        const d2 = Math.hypot(
          p2.X() - vertexCoord.x,
          p2.Y() - vertexCoord.y,
          p2.Z() - vertexCoord.z
        );
        const { startDir, endDir } = computeEdgeEndpointDirections(curveAdaptor, u1, u2, edgeScope);
        if (d2 < d1 && endDir) {
          outgoingDir = { x: -endDir.x, y: -endDir.y, z: -endDir.z };
        } else if (startDir) {
          outgoingDir = startDir;
        } else {
          outgoingDir = normalizeVec(p2.X() - p1.X(), p2.Y() - p1.Y(), p2.Z() - p1.Z());
        }
      } catch {
        // 忽略曲線轉接失敗，保留長度摘要
      }

      if (outgoingDir) {
        if (!firstDir) firstDir = outgoingDir;
        sumX += outgoingDir.x;
        sumY += outgoingDir.y;
        sumZ += outgoingDir.z;
        const dx = roundNum(outgoingDir.x, 3);
        const dy = roundNum(outgoingDir.y, 3);
        const dz = roundNum(outgoingDir.z, 3);
        hints.push(`E:${eIdx}|dir(${dx},${dy},${dz})|len(${len})|type(${curveTag})`);
      } else {
        hints.push(`E:${eIdx}|len(${len})|type(${curveTag})`);
      }
    } catch {
      // 忽略單一邊摘要失敗
    } finally {
      edgeScope.dispose();
    }
  }

  let meanDirection: Vector3D | undefined = undefined;
  if (hints.length > 0) {
    meanDirection = normalizeVec(sumX, sumY, sumZ) ?? firstDir;
  }

  return { hints, meanDirection };
}

export function getEnumVal(enumObj: Record<string, unknown> | undefined, key: string): number | undefined {
  if (!enumObj) return undefined;
  const entry = enumObj[key];
  if (typeof entry === 'number') return entry;
  if (typeof entry === 'object' && entry !== null && 'value' in entry) {
    const val = (entry as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

export function toSubShapeKind(subType: TopoShapeType): SubShapeKind {
  if (subType === 'FACE') return 'FACE';
  if (subType === 'EDGE') return 'EDGE';
  return 'VERTEX';
}

/**
 * 檢查兩表面類型是否相容 (相容 'BSPLINE' 與 'BSPLINE_SURFACE')
 */
export function areSurfaceTypesCompatible(target?: SurfaceType, candidate?: SurfaceType): boolean {
  if (!target || !candidate) return true;
  if (target === candidate) return true;
  if (
    (target === 'BSPLINE' || target === 'BSPLINE_SURFACE') &&
    (candidate === 'BSPLINE' || candidate === 'BSPLINE_SURFACE')
  ) {
    return true;
  }
  return false;
}

/**
 * 檢查兩曲線類型是否相容
 * (3D 網格細分僅能擬合出 LINE 或 CIRCLE，無法區分圓弧、橢圓與 NURBS B-Spline，
 *  因此允許所有彎曲曲線家族互通並交由幾何評分篩選，同時嚴格維持直線 LINE 與彎曲曲線隔離。)
 */
export function areCurveTypesCompatible(target?: CurveType, candidate?: CurveType): boolean {
  if (!target || !candidate) return true;
  if (target === candidate) return true;
  if (target === 'LINE' || candidate === 'LINE') return false;
  const curvedTypes = new Set<CurveType>([
    'CIRCLE',
    'ELLIPSE',
    'HYPERBOLA',
    'PARABOLA',
    'BSPLINE',
    'OTHER',
  ]);
  return curvedTypes.has(target) && curvedTypes.has(candidate);
}

/**
 * 取得參照中的幾何指紋 (相容 ref.fingerprint 與 ref.persistentFingerprint)
 */
export function getFingerprintFromRef(ref: TopoSubShapeRef): TopoFingerprint | undefined {
  return (
    ref.fingerprint ||
    (ref as { persistentFingerprint?: TopoFingerprint }).persistentFingerprint
  );
}

/**
 * 為單一子圖元 (FACE, EDGE, VERTEX) 提取空間幾何特徵指紋
 */
export function computeSubShapeFingerprint(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  subType: TopoShapeType,
  scope: OCCTScope,
  parentSolid?: TopoDS_Shape,
  sourceFeatureId?: string
): TopoFingerprint {
  if (!shape || shape.IsNull()) {
    throw new Error('computeSubShapeFingerprint: shape is null or undefined.');
  }

  if (subType === 'FACE') {
    const topoFace: TopoDS_Face = scope.track(oc.TopoDS.Face_1(shape));
    const props = scope.track(new oc.GProp_GProps_1());

    // 依據 Task 3.5 規範：強制傳入 4 個參數 (shape, props, false, false)
    oc.BRepGProp.SurfaceProperties_1(topoFace, props, false, false);
    const area = props.Mass();
    const com = scope.track(props.CentreOfMass());
    const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

    const { surfaceType, normalOrDirection } = extractFaceSurfaceInfo(oc, topoFace, scope);

    const adjacentSubShapeHashes: string[] = [];
    try {
      const edgeExp = scope.track(
        new oc.TopExp_Explorer_2(
          topoFace,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (edgeExp.More()) {
        const eShape = scope.track(edgeExp.Current());
        const tEdge = scope.track(oc.TopoDS.Edge_1(eShape));
        const eProps = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.LinearProperties(tEdge, eProps, false, false);
        const eLen = eProps.Mass();
        adjacentSubShapeHashes.push(`E:${eLen.toFixed(2)}`);
        edgeExp.Next();
      }
    } catch {
      // fallback if edge extraction fails
    }

    return {
      surfaceType,
      areaOrLength: area,
      centroid,
      normalOrDirection,
      adjacentSubShapeHashes,
    };
  } else if (subType === 'EDGE') {
    const topoEdge: TopoDS_Edge = scope.track(oc.TopoDS.Edge_1(shape));
    const props = scope.track(new oc.GProp_GProps_1());

    // 依據 Task 3.5 規範：強制傳入 4 個參數 (shape, props, false, false)
    oc.BRepGProp.LinearProperties(topoEdge, props, false, false);
    const length = props.Mass();
    const com = scope.track(props.CentreOfMass());
    const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

    let curveType: CurveType | undefined = undefined;
    let normalOrDirection: Vector3D | undefined = undefined;
    let curvatureExtrema: Vector3D | undefined = undefined;
    const endpointDirHashes: string[] = [];

    try {
      const curveAdaptor = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
      curveType = classifyCurveTypeFromAdaptor(oc, curveAdaptor);

      curvatureExtrema = undefined;
      const u1 = curveAdaptor.FirstParameter();
      const u2 = curveAdaptor.LastParameter();
      const p1 = scope.track(curveAdaptor.Value(u1));
      const p2 = scope.track(curveAdaptor.Value(u2));

      if (Number.isFinite(u1) && Number.isFinite(u2) && u2 > u1) {
        const uMid = (u1 + u2) * 0.5;
        const pMid = scope.track(curveAdaptor.Value(uMid));
        curvatureExtrema = { x: pMid.X(), y: pMid.Y(), z: pMid.Z() };
      }

      const { startDir, endDir } = computeEdgeEndpointDirections(curveAdaptor, u1, u2, scope);
      if (startDir) {
        endpointDirHashes.push(
          `T0:${roundNum(startDir.x, 3)},${roundNum(startDir.y, 3)},${roundNum(startDir.z, 3)}`
        );
      }
      if (endDir) {
        endpointDirHashes.push(
          `T1:${roundNum(endDir.x, 3)},${roundNum(endDir.y, 3)},${roundNum(endDir.z, 3)}`
        );
      }

      const dx = p2.X() - p1.X();
      const dy = p2.Y() - p1.Y();
      const dz = p2.Z() - p1.Z();
      const chordLen = Math.hypot(dx, dy, dz);
      if (chordLen > 1e-6) {
        normalOrDirection = { x: dx / chordLen, y: dy / chordLen, z: dz / chordLen };
      } else if (Number.isFinite(u1) && Number.isFinite(u2) && Math.abs(u2 - u1) > 1e-9) {
        // 封閉圓弧/圓邊 (p1 ≈ p2)：改以三等分點法向 (圓心軸向) 作為特徵方向；共線時退回中點切線
        const du = u2 - u1;
        const q1 = scope.track(curveAdaptor.Value(u1 + du / 3));
        const q2 = scope.track(curveAdaptor.Value(u1 + (2 * du) / 3));
        const ax = q1.X() - p1.X();
        const ay = q1.Y() - p1.Y();
        const az = q1.Z() - p1.Z();
        const bx = q2.X() - p1.X();
        const by = q2.Y() - p1.Y();
        const bz = q2.Z() - p1.Z();
        const nx = ay * bz - az * by;
        const ny = az * bx - ax * bz;
        const nz = ax * by - ay * bx;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-9) {
          normalOrDirection = { x: nx / nLen, y: ny / nLen, z: nz / nLen };
        } else {
          const uMid = u1 + du * 0.5;
          const eps = Math.max(1e-5, Math.abs(du) * 1e-3);
          const pm1 = scope.track(curveAdaptor.Value(uMid - eps));
          const pm2 = scope.track(curveAdaptor.Value(uMid + eps));
          normalOrDirection =
            normalizeVec(pm2.X() - pm1.X(), pm2.Y() - pm1.Y(), pm2.Z() - pm1.Z()) ?? startDir;
        }
      } else if (startDir) {
        normalOrDirection = startDir;
      }
    } catch {
      curveType = undefined;
    }

    const adjacentSubShapeHashes: string[] = [];
    try {
      const vertExp = scope.track(
        new oc.TopExp_Explorer_2(
          topoEdge,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (vertExp.More()) {
        const vShape = scope.track(vertExp.Current());
        const tVert = scope.track(oc.TopoDS.Vertex_1(vShape));
        const pnt = scope.track(oc.BRep_Tool.Pnt(tVert));
        adjacentSubShapeHashes.push(
          `V:${pnt.X().toFixed(2)},${pnt.Y().toFixed(2)},${pnt.Z().toFixed(2)}`
        );
        vertExp.Next();
      }
    } catch {
      // fallback
    }

    const adjacentSupportFaces =
      parentSolid && !parentSolid.IsNull()
        ? collectAdjacentSupportFacesForEdge(oc, topoEdge, parentSolid, scope, sourceFeatureId)
        : [];

    return {
      curveType,
      areaOrLength: length,
      centroid,
      normalOrDirection,
      adjacentSubShapeHashes,
      curvatureExtrema,
      ...(adjacentSupportFaces.length > 0 ? { adjacentSupportFaces } : {}),
      ...(endpointDirHashes.length > 0 ? { incidentEdgeHints: endpointDirHashes } : {}),
    };
  } else {
    // VERTEX
    const topoVertex: TopoDS_Vertex = scope.track(oc.TopoDS.Vertex_1(shape));
    const pnt = scope.track(oc.BRep_Tool.Pnt(topoVertex));
    const centroid: Vector3D = { x: pnt.X(), y: pnt.Y(), z: pnt.Z() };

    const incidentInfo =
      parentSolid && !parentSolid.IsNull()
        ? collectIncidentEdgeHintsForVertex(oc, topoVertex, centroid, parentSolid, scope)
        : { hints: [] as string[], meanDirection: undefined };

    return {
      areaOrLength: 0,
      centroid,
      ...(incidentInfo.meanDirection ? { normalOrDirection: incidentInfo.meanDirection } : {}),
      adjacentSubShapeHashes: [],
      ...(incidentInfo.hints.length > 0 ? { incidentEdgeHints: incidentInfo.hints } : {}),
    };
  }
}

export interface CreateTopoSubShapeRefOptions {
  sourceSolidKey?: string;
  sketchEntityId?: string;
  pickPoint?: Vector3D;
  edgePickParam?: number;
  selectionIntent?: TnpSelectionIntent;
  adjacentSupportFaces?: string[];
  incidentEdgeHints?: string[];
  status?: TnpResolutionStatus;
}

/**
 * 建立一個完整的 TopoSubShapeRef (含幾何指紋與選用意圖欄位)
 */
export function createTopoSubShapeRef(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  subType: TopoShapeType,
  localIndex: number,
  sourceFeatureId: string,
  persistentIdPrefix: string,
  scope: OCCTScope,
  options?: CreateTopoSubShapeRefOptions
): TopoSubShapeRef {
  const subIndex = buildSubShapeIndex(oc, solidShape, scope);
  const shape = getSubShape(oc, subIndex, toSubShapeKind(subType), localIndex);
  const fingerprint = computeSubShapeFingerprint(
    oc,
    shape,
    subType,
    scope,
    solidShape,
    sourceFeatureId
  );

  const adjacentSupportFaces =
    options?.adjacentSupportFaces && options.adjacentSupportFaces.length > 0
      ? [...options.adjacentSupportFaces]
      : fingerprint.adjacentSupportFaces
      ? [...fingerprint.adjacentSupportFaces]
      : undefined;

  const incidentEdgeHints =
    options?.incidentEdgeHints && options.incidentEdgeHints.length > 0
      ? [...options.incidentEdgeHints]
      : fingerprint.incidentEdgeHints
      ? [...fingerprint.incidentEdgeHints]
      : undefined;

  if (adjacentSupportFaces && !fingerprint.adjacentSupportFaces) {
    fingerprint.adjacentSupportFaces = [...adjacentSupportFaces];
  }
  if (incidentEdgeHints && !fingerprint.incidentEdgeHints) {
    fingerprint.incidentEdgeHints = [...incidentEdgeHints];
  }

  const resolvedStatus: TnpResolutionStatus = options?.status ?? 'MATCHED';

  const ref: TopoSubShapeRef = {
    persistentId: `${persistentIdPrefix}:${localIndex}`,
    sourceFeatureId,
    subType,
    localIndex,
    fingerprint,
    ...(options?.sourceSolidKey !== undefined ? { sourceSolidKey: options.sourceSolidKey } : {}),
    ...(options?.sketchEntityId !== undefined ? { sketchEntityId: options.sketchEntityId } : {}),
    ...(options?.pickPoint !== undefined
      ? {
          pickPoint: {
            x: options.pickPoint.x,
            y: options.pickPoint.y,
            z: options.pickPoint.z,
          },
        }
      : {}),
    ...(options?.edgePickParam !== undefined ? { edgePickParam: options.edgePickParam } : {}),
    ...(options?.selectionIntent !== undefined
      ? { selectionIntent: options.selectionIntent }
      : {}),
    ...(adjacentSupportFaces ? { adjacentSupportFaces } : {}),
    ...(incidentEdgeHints ? { incidentEdgeHints } : {}),
    status: resolvedStatus,
  };
  (ref as { persistentFingerprint?: TopoFingerprint }).persistentFingerprint = fingerprint;

  return ref;
}
