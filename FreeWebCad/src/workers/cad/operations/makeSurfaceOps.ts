/**
 * OpenCASCADE 3D 進階曲面編修與實體曲面混合造型核心 (Surface Edit & Hybrid Solid-Surface Operations)
 * File: FreeWebCad/src/workers/cad/operations/makeSurfaceOps.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 封裝六大進階曲面與混合特徵：
 *    - extendSurface (SURFACE_EXTEND: BRepLib.ExtendFace)
 *    - trimSurface (SURFACE_TRIM: BRepAlgoAPI_Splitter_1)
 *    - sewSurfaces (SURFACE_SEW: BRepBuilderAPI_Sewing + Handle_Message_ProgressIndicator_1 + MakeSolid_3 + OrientClosedSolid)
 *    - thickenSurface (SURFACE_THICKEN: BRepOffsetAPI_MakeThickSolid_1.MakeThickSolidBySimple + OrientClosedSolid)
 *    - cutSolidWithSurface (CUT_WITH_SURFACE: 自動延伸 + BRepAlgoAPI_Splitter_1 + 法向投影保留側)
 *    - replaceFaceOnSolid (REPLACE_FACE: 內削與外長雙向相容 + BRepAlgoAPI_Splitter_1 + unifySameDomain)
 * 2. 嚴格使用 OCCTScope RAII Disposer 管理所有臨時 C++ 實例，僅最終回傳 Shape 透過 scope.untrack 保留。
 * 3. 嚴格模式，零 any。
 */

import { Vector3D } from '../../../types/math';
import { SketchPlaneDefinition } from '../../../types/sketch';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
} from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';
import {
  createMakeOffsetShape,
  createMakeThickSolid,
  createProgressRange,
  getFaceTriangulation,
  getOcctEnumToken,
  isSameOcctEnum,
  OcctEnumToken,
} from '../occtCompat';
import { applyHistoryOption, fuseShapes, unifySameDomain } from './booleanOps';

export interface ExtendSurfaceParams {
  targetSurface: TopoDS_Shape;
  distance: number;
  targetEdges?: TopoDS_Edge[];
  uMin?: boolean;
  uMax?: boolean;
  vMin?: boolean;
  vMax?: boolean;
}

export interface TrimSurfaceParams {
  targetSurface: TopoDS_Shape;
  toolShape: TopoDS_Shape;
  keepSeedPoint?: Vector3D;
  keepRegionIndex?: number;
  isReversed?: boolean;
}

export interface SewSurfacesParams {
  surfaces: TopoDS_Shape[];
  tolerance?: number;
  tryFormSolid?: boolean;
  currentSolid?: TopoDS_Shape;
  mergeSolids?: boolean;
}

export interface ThickenSurfaceParams {
  surface: TopoDS_Shape;
  thickness: number;
  thicknessSide: 'SIDE_1' | 'SIDE_2' | 'BOTH_SIDES';
  currentSolid?: TopoDS_Shape;
  mergeSolids?: boolean;
}

export interface CutWithSurfaceParams {
  baseSolid: TopoDS_Shape;
  toolSurface: TopoDS_Shape;
  isReversed?: boolean;
  autoExtendSurface?: boolean;
}

export interface ReplaceFaceParams {
  baseSolid: TopoDS_Shape;
  targetFaces: TopoDS_Face[];
  replacingSurface: TopoDS_Shape;
  isReversed?: boolean;
}

export function collectFaces(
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
    faces.push(scope.track(oc.TopoDS.Face_1(cur)));
    exp.Next();
  }
  return faces;
}

export function buildPlaneEnvelopeFace(
  oc: OpenCascadeInstance,
  plane: SketchPlaneDefinition,
  halfSize: number,
  scope: OCCTScope
): TopoDS_Face {
  const o = plane.origin;
  const x = plane.xDir;
  const y = plane.yDir;
  const corners: [number, number, number][] = [
    [o.x - x.x * halfSize - y.x * halfSize, o.y - x.y * halfSize - y.y * halfSize, o.z - x.z * halfSize - y.z * halfSize],
    [o.x + x.x * halfSize - y.x * halfSize, o.y + x.y * halfSize - y.y * halfSize, o.z + x.z * halfSize - y.z * halfSize],
    [o.x + x.x * halfSize + y.x * halfSize, o.y + x.y * halfSize + y.y * halfSize, o.z + x.z * halfSize + y.z * halfSize],
    [o.x - x.x * halfSize + y.x * halfSize, o.y - x.y * halfSize + y.y * halfSize, o.z - x.z * halfSize + y.z * halfSize],
  ];
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2]));
    const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkEdge.Edge()));
  }
  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkWire.Wire()), true));
  return scope.track(mkFace.Face());
}

export function collectSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  const solids: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    solids.push(scope.track(exp.Current()));
    exp.Next();
  }
  return solids;
}

function getShapeOrientation(shape: TopoDS_Shape): OcctEnumToken | undefined {
  if (typeof shape.Orientation_1 === 'function') {
    return getOcctEnumToken(shape.Orientation_1());
  }
  if (typeof shape.Orientation === 'function') {
    return getOcctEnumToken(shape.Orientation());
  }
  return undefined;
}

function collectSolidShells(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  const shells: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      solidShape,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!shells.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur))) {
      shells.push(cur);
    }
    exp.Next();
  }
  return shells;
}

function buildForwardSolidFromShells(
  oc: OpenCascadeInstance,
  shells: TopoDS_Shape[],
  reverseShells: boolean,
  scope: OCCTScope
): TopoDS_Shape | null {
  if (shells.length === 0 || typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function') {
    return null;
  }
  const localScope = new OCCTScope();
  try {
    const rev0 = shells[0].Reversed;
    const firstRaw =
      reverseShells && typeof rev0 === 'function'
        ? localScope.track(rev0.call(shells[0]))
        : shells[0];
    const firstShell = localScope.track(oc.TopoDS.Shell_1(firstRaw));
    const mkSolid = localScope.track(new oc.BRepBuilderAPI_MakeSolid_3(firstShell));
    for (let i = 1; i < shells.length; i++) {
      const revNext = shells[i].Reversed;
      const nextRaw =
        reverseShells && typeof revNext === 'function'
          ? localScope.track(revNext.call(shells[i]))
          : shells[i];
      const nextShell = localScope.track(oc.TopoDS.Shell_1(nextRaw));
      if (typeof mkSolid.Add === 'function') {
        mkSolid.Add(nextShell);
      }
    }
    if (!mkSolid.IsDone()) return null;
    const rawSolid = localScope.track(mkSolid.Shape());
    const solid = localScope.track(oc.TopoDS.Solid_1(rawSolid));
    oc.BRepLib.OrientClosedSolid(solid);
    const { mass } = computeSolidCentroid(oc, solid, localScope);
    const checker = localScope.track(new oc.BRepCheck_Analyzer(solid, true));
    if (
      isSameOcctEnum(getShapeOrientation(solid), oc.TopAbs_Orientation?.TopAbs_FORWARD) &&
      Number.isFinite(mass) &&
      mass > 0 &&
      checker.IsValid_1(solid)
    ) {
      localScope.untrack(solid);
      scope.track(solid);
      return solid;
    }
    return null;
  } catch {
    return null;
  } finally {
    localScope.dispose();
  }
}

export function normalizeClosedSolidForward(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (!isSameOcctEnum(solidShape.ShapeType(), oc.TopAbs_ShapeEnum.TopAbs_SOLID)) {
    return solidShape;
  }
  const { mass } = computeSolidCentroid(oc, solidShape, scope);
  if (
    isSameOcctEnum(getShapeOrientation(solidShape), oc.TopAbs_Orientation?.TopAbs_FORWARD) &&
    Number.isFinite(mass) &&
    mass > 0
  ) {
    const checker = scope.track(new oc.BRepCheck_Analyzer(solidShape, true));
    if (checker.IsValid_1(solidShape)) {
      return solidShape;
    }
  }
  const shells = collectSolidShells(oc, solidShape, scope);
  const direct = buildForwardSolidFromShells(oc, shells, false, scope);
  if (direct) return direct;
  const reversed = buildForwardSolidFromShells(oc, shells, true, scope);
  if (reversed) return reversed;
  console.warn('[makeSurfaceOps] normalizeClosedSolidForward: unable to rebuild FORWARD solid, keeping original');
  return solidShape;
}

export function orientAllSolids(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): void {
  if (isSameOcctEnum(shape.ShapeType(), oc.TopAbs_ShapeEnum.TopAbs_SOLID)) {
    const solid = scope.track(oc.TopoDS.Solid_1(shape));
    oc.BRepLib.OrientClosedSolid(solid);
    const { mass } = computeSolidCentroid(oc, shape, scope);
    if (mass < 0 && typeof shape.Reverse === 'function') {
      shape.Reverse();
    }
    return;
  }
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const solid = scope.track(oc.TopoDS.Solid_1(cur));
    oc.BRepLib.OrientClosedSolid(solid);
    exp.Next();
  }
}

export function getShapeBoundingBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { min: Vector3D; max: Vector3D } | null {
  if (typeof oc.Bnd_Box_1 !== 'function' || !oc.BRepBndLib) {
    return null;
  }
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  if (box.IsVoid()) return null;
  const cMin = scope.track(box.CornerMin());
  const cMax = scope.track(box.CornerMax());
  return {
    min: { x: cMin.X(), y: cMin.Y(), z: cMin.Z() },
    max: { x: cMax.X(), y: cMax.Y(), z: cMax.Z() },
  };
}

export function computeFaceCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Vector3D {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
  const com = scope.track(props.CentreOfMass());
  return { x: com.X(), y: com.Y(), z: com.Z() };
}

export function computeSolidCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { mass: number; centroid: Vector3D } {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  const com = scope.track(props.CentreOfMass());
  return {
    mass: props.Mass(),
    centroid: { x: com.X(), y: com.Y(), z: com.Z() },
  };
}

export function computeAverageSurfaceNormal(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Vector3D {
  const mesh = scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.5, false, 0.5, false));
  void mesh;
  const faces = collectFaces(oc, shape, scope);
  let nx = 0;
  let ny = 0;
  let nz = 0;

  for (const face of faces) {
    const loc = scope.track(new oc.TopLoc_Location_1());
    const hTri = scope.track(getFaceTriangulation(oc, face, loc));
    if (!hTri || hTri.IsNull()) continue;
    const tri = hTri.get();
    const nbTris = tri.NbTriangles();
    const trsf = scope.track(loc.Transformation());
    const isIdentity = loc.IsIdentity();
    const isReversed = isSameOcctEnum(
      getShapeOrientation(face),
      oc.TopAbs_Orientation?.TopAbs_REVERSED
    );

    for (let t = 1; t <= nbTris; t++) {
      const triangle = tri.Triangle(t);
      const i1 = triangle.Value(1);
      const i2 = triangle.Value(2);
      const i3 = triangle.Value(3);
      const raw1 = scope.track(tri.Node(i1));
      const raw2 = scope.track(tri.Node(i2));
      const raw3 = scope.track(tri.Node(i3));
      const p1 = isIdentity ? raw1 : scope.track(raw1.Transformed(trsf));
      const p2 = isIdentity ? raw2 : scope.track(raw2.Transformed(trsf));
      const p3 = isIdentity ? raw3 : scope.track(raw3.Transformed(trsf));

      const ax = p2.X() - p1.X();
      const ay = p2.Y() - p1.Y();
      const az = p2.Z() - p1.Z();
      const bx = p3.X() - p1.X();
      const by = p3.Y() - p1.Y();
      const bz = p3.Z() - p1.Z();

      let cx = ay * bz - az * by;
      let cy = az * bx - ax * bz;
      let cz = ax * by - ay * bx;
      if (isReversed) {
        cx = -cx;
        cy = -cy;
        cz = -cz;
      }
      nx += cx;
      ny += cy;
      nz += cz;
    }
  }

  const len = Math.hypot(nx, ny, nz);
  if (len > 1e-8) {
    return { x: nx / len, y: ny / len, z: nz / len };
  }

  if (faces.length > 0) {
    try {
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(faces[0], true));
      const pln = scope.track(surf.Plane());
      const ax1 = scope.track(pln.Axis());
      const dir = scope.track(ax1.Direction());
      const sign = isSameOcctEnum(
        getShapeOrientation(faces[0]),
        oc.TopAbs_Orientation?.TopAbs_REVERSED
      )
        ? -1
        : 1;
      return { x: dir.X() * sign, y: dir.Y() * sign, z: dir.Z() * sign };
    } catch {
      // Fallback
    }
  }

  return { x: 0, y: 1, z: 0 };
}

export function runSplitter(
  oc: OpenCascadeInstance,
  argShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (typeof oc.BRepAlgoAPI_Splitter_1 !== 'function') {
    throw new Error('當前 OCCT WASM 環境不支援 BRepAlgoAPI_Splitter_1');
  }
  const splitter = scope.track(new oc.BRepAlgoAPI_Splitter_1());
  const args = scope.track(new oc.TopTools_ListOfShape_1());
  args.Append_1(argShape);
  const tools = scope.track(new oc.TopTools_ListOfShape_1());
  tools.Append_1(toolShape);
  splitter.SetArguments(args);
  splitter.SetTools(tools);
  applyHistoryOption(splitter, undefined);
  splitter.Build();
  if (!splitter.IsDone()) {
    throw new Error('曲面分割運算 (BRepAlgoAPI_Splitter) 未完成');
  }
  const res = scope.track(splitter.Shape());
  if (!res || res.IsNull()) {
    throw new Error('曲面分割運算產生空形體');
  }
  return res;
}

/**
 * 1. 延伸曲面 (SURFACE_EXTEND)
 */
export function extendSurface(
  oc: OpenCascadeInstance,
  params: ExtendSurfaceParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { targetSurface, distance, targetEdges } = params;
  if (!targetSurface || targetSurface.IsNull()) {
    throw new Error('延伸曲面失敗：目標曲面為空');
  }
  if (!Number.isFinite(distance) || distance <= 0) {
    throw new Error('延伸曲面失敗：延伸距離必須大於 0 mm');
  }
  if (typeof oc.TopoDS_Face !== 'function') {
    throw new Error('當前 OCCT WASM 環境不支援 TopoDS_Face 無參數建構子');
  }

  const faces = collectFaces(oc, targetSurface, scope);
  if (faces.length === 0) {
    throw new Error('延伸曲面失敗：目標曲面不包含有效的拓撲面 (Face)');
  }

  const hasExplicitUV =
    Boolean(params.uMin) || Boolean(params.uMax) || Boolean(params.vMin) || Boolean(params.vMax);
  const uMin = hasExplicitUV ? Boolean(params.uMin) : true;
  const uMax = hasExplicitUV ? Boolean(params.uMax) : true;
  const vMin = hasExplicitUV ? Boolean(params.vMin) : true;
  const vMax = hasExplicitUV ? Boolean(params.vMax) : true;

  // 判斷多面殼中哪些面需延伸
  const edgeMidpoints: Vector3D[] = [];
  if (targetEdges && targetEdges.length > 0) {
    for (const edge of targetEdges) {
      const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const u1 = adaptor.FirstParameter();
      const u2 = adaptor.LastParameter();
      const midPnt = scope.track(adaptor.Value((u1 + u2) * 0.5));
      edgeMidpoints.push({ x: midPnt.X(), y: midPnt.Y(), z: midPnt.Z() });
    }
  }

  const extendedFaces: TopoDS_Face[] = [];
  for (const face of faces) {
    let shouldExtend = faces.length === 1 || edgeMidpoints.length === 0;
    if (!shouldExtend) {
      const faceBox = getShapeBoundingBox(oc, face, scope);
      if (faceBox) {
        shouldExtend = edgeMidpoints.some(
          (pt) =>
            pt.x >= faceBox.min.x - 0.1 &&
            pt.x <= faceBox.max.x + 0.1 &&
            pt.y >= faceBox.min.y - 0.1 &&
            pt.y <= faceBox.max.y + 0.1 &&
            pt.z >= faceBox.min.z - 0.1 &&
            pt.z <= faceBox.max.z + 0.1
        );
      }
    }

    if (shouldExtend) {
      const outFace = scope.track(new oc.TopoDS_Face());
      oc.BRepLib.ExtendFace(face, distance, uMin, uMax, vMin, vMax, outFace);
      if (outFace.IsNull()) {
        throw new Error('延伸曲面失敗：BRepLib.ExtendFace 產生空曲面');
      }
      extendedFaces.push(outFace);
    } else {
      extendedFaces.push(face);
    }
  }

  if (extendedFaces.length === 1) {
    scope.untrack(extendedFaces[0]);
    return extendedFaces[0];
  }

  if (typeof oc.BRepBuilderAPI_Sewing !== 'function') {
    throw new Error('延伸多面殼體失敗：缺乏 BRepBuilderAPI_Sewing 支援');
  }
  const sew = scope.track(new oc.BRepBuilderAPI_Sewing(1e-3, true, true, true, false));
  for (const f of extendedFaces) {
    sew.Add(f);
  }
  const prog = createProgressRange(oc, scope);
  sew.Perform(prog);
  const sewed = scope.track(sew.SewedShape());
  if (!sewed || sewed.IsNull()) {
    throw new Error('延伸多面殼體失敗：縫合回連續殼體時產生空形體');
  }
  scope.untrack(sewed);
  return sewed;
}

function minDistancePointToShape(
  oc: OpenCascadeInstance,
  pt: Vector3D,
  targetShape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo
  ) {
    return Infinity;
  }
  const gpPt = scope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
  const mkV = scope.track(new oc.BRepBuilderAPI_MakeVertex(gpPt));
  const vtx = scope.track(mkV.Vertex());
  const dss = scope.track(
    new oc.BRepExtrema_DistShapeShape_2(
      vtx,
      targetShape,
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
      oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
    )
  );
  if (!dss.IsDone()) return Infinity;
  return dss.Value();
}

function collectFaceEdges(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): TopoDS_Edge[] {
  const edges: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      face,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const edge = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    if (!edges.some((e) => e.IsSame?.(edge))) {
      edges.push(edge);
    }
    exp.Next();
  }
  return edges;
}

function getEdgeSampleTriplet(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): [Vector3D, Vector3D, Vector3D] {
  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u0 = adaptor.FirstParameter();
  const u1 = adaptor.LastParameter();
  const sampleAt = (t: number): Vector3D => {
    const p = scope.track(adaptor.Value(u0 + (u1 - u0) * t));
    return { x: p.X(), y: p.Y(), z: p.Z() };
  };
  return [sampleAt(0.2), sampleAt(0.5), sampleAt(0.8)];
}

function areEdgesMatching(
  eA: TopoDS_Edge,
  ptsA: [Vector3D, Vector3D, Vector3D],
  eB: TopoDS_Edge,
  ptsB: [Vector3D, Vector3D, Vector3D]
): boolean {
  if (eA.IsSame?.(eB)) return true;
  const dist = (p: Vector3D, q: Vector3D) =>
    Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
  if (dist(ptsA[1], ptsB[1]) > 1e-2) return false;
  const sameDir = dist(ptsA[0], ptsB[0]) <= 1e-2 && dist(ptsA[2], ptsB[2]) <= 1e-2;
  const revDir = dist(ptsA[0], ptsB[2]) <= 1e-2 && dist(ptsA[2], ptsB[0]) <= 1e-2;
  return sameDir || revDir;
}

/**
 * 2. 修剪曲面 (SURFACE_TRIM)
 * 支援單面曲面及多面縫合曲面 (Multi-Face Shell) 修剪，保留所選區域的全部連通曲面
 */
export function trimSurface(
  oc: OpenCascadeInstance,
  params: TrimSurfaceParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { targetSurface, toolShape, keepSeedPoint, keepRegionIndex, isReversed } = params;
  if (!targetSurface || targetSurface.IsNull()) {
    throw new Error('修剪曲面失敗：目標曲面為空');
  }
  if (!toolShape || toolShape.IsNull()) {
    throw new Error('修剪曲面失敗：修剪工具為空');
  }

  const inputFaces = collectFaces(oc, targetSurface, scope);
  const splitResult = runSplitter(oc, targetSurface, toolShape, scope);
  const faces = collectFaces(oc, splitResult, scope);

  if (inputFaces.length <= 1) {
    if (faces.length < 2) {
      throw new Error('修剪曲面失敗：修剪工具未能完全貫穿目標曲面，請確認工具與曲面完全相交');
    }

    let selectedIndex = 0;
    if (keepSeedPoint) {
      const dists = faces.map((f, idx) => {
        const dExact = minDistancePointToShape(oc, keepSeedPoint, f, scope);
        const c = computeFaceCentroid(oc, f, scope);
        const dCentroid = Math.hypot(
          c.x - keepSeedPoint.x,
          c.y - keepSeedPoint.y,
          c.z - keepSeedPoint.z
        );
        return { idx, d: Number.isFinite(dExact) ? dExact : dCentroid };
      });
      dists.sort((a, b) => a.d - b.d);
      selectedIndex = isReversed ? dists[dists.length - 1].idx : dists[0].idx;
    } else {
      const baseIdx = Math.max(0, Math.min(faces.length - 1, keepRegionIndex ?? 0));
      selectedIndex = isReversed ? (baseIdx + 1) % faces.length : baseIdx;
    }

    const keptFace = faces[selectedIndex];
    scope.untrack(keptFace);
    return keptFace;
  }

  // 多面殼體修剪：識別貼合切割工具之阻隔邊線 (barrier edges)，並以非阻隔共邊組裝連通區域
  const faceEdges = faces.map((f) => {
    const edges = collectFaceEdges(oc, f, scope);
    return edges.map((edge) => {
      const pts = getEdgeSampleTriplet(oc, edge, scope);
      const isBarrier =
        pts.every((pt) => minDistancePointToShape(oc, pt, toolShape, scope) <= 0.02);
      return { edge, pts, isBarrier };
    });
  });

  const adj: number[][] = faces.map(() => []);
  for (let i = 0; i < faces.length; i++) {
    for (let j = i + 1; j < faces.length; j++) {
      let connected = false;
      for (const eA of faceEdges[i]) {
        if (eA.isBarrier) continue;
        for (const eB of faceEdges[j]) {
          if (eB.isBarrier) continue;
          if (areEdgesMatching(eA.edge, eA.pts, eB.edge, eB.pts)) {
            connected = true;
            break;
          }
        }
        if (connected) break;
      }
      if (connected) {
        adj[i].push(j);
        adj[j].push(i);
      }
    }
  }

  const visited = new Array<boolean>(faces.length).fill(false);
  const regions: number[][] = [];
  for (let i = 0; i < faces.length; i++) {
    if (visited[i]) continue;
    const comp: number[] = [];
    const queue: number[] = [i];
    visited[i] = true;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.push(cur);
      for (const nxt of adj[cur]) {
        if (!visited[nxt]) {
          visited[nxt] = true;
          queue.push(nxt);
        }
      }
    }
    regions.push(comp);
  }

  if (regions.length < 2) {
    throw new Error('修剪曲面失敗：修剪工具未能完全貫穿多面曲面，請確認工具與曲面完全相交');
  }

  let selectedRegionIdx = 0;
  if (keepSeedPoint) {
    const scored = regions.map((comp, rIdx) => {
      let minD = Infinity;
      for (const fIdx of comp) {
        const dExact = minDistancePointToShape(oc, keepSeedPoint, faces[fIdx], scope);
        if (Number.isFinite(dExact) && dExact < minD) {
          minD = dExact;
        } else if (!Number.isFinite(dExact)) {
          const c = computeFaceCentroid(oc, faces[fIdx], scope);
          const dc = Math.hypot(
            c.x - keepSeedPoint.x,
            c.y - keepSeedPoint.y,
            c.z - keepSeedPoint.z
          );
          if (dc < minD) minD = dc;
        }
      }
      return { rIdx, d: minD };
    });
    scored.sort((a, b) => a.d - b.d);
    selectedRegionIdx = isReversed ? scored[scored.length - 1].rIdx : scored[0].rIdx;
  } else {
    const baseIdx = Math.max(0, Math.min(regions.length - 1, keepRegionIndex ?? 0));
    selectedRegionIdx = isReversed ? (baseIdx + 1) % regions.length : baseIdx;
  }

  const keptIndices = regions[selectedRegionIdx];
  if (keptIndices.length === 1) {
    const singleFace = faces[keptIndices[0]];
    scope.untrack(singleFace);
    return singleFace;
  }

  return sewSurfaces(
    oc,
    {
      surfaces: keptIndices.map((idx) => faces[idx]),
      tolerance: 1e-4,
      tryFormSolid: false,
    },
    scope
  );
}

/**
 * 3. 縫合曲面 / 轉成實體 (SURFACE_SEW)
 */
export function sewSurfaces(
  oc: OpenCascadeInstance,
  params: SewSurfacesParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { surfaces, tolerance, tryFormSolid, currentSolid, mergeSolids } = params;
  if (!surfaces || surfaces.length === 0) {
    throw new Error('縫合曲面失敗：請至少選取 1 個曲面本體');
  }
  if (typeof oc.BRepBuilderAPI_Sewing !== 'function') {
    throw new Error('當前 OCCT WASM 環境不支援 BRepBuilderAPI_Sewing');
  }

  const tol = tolerance && tolerance > 0 ? tolerance : 1e-3;
  const sew = scope.track(new oc.BRepBuilderAPI_Sewing(tol, true, true, true, false));
  for (const surf of surfaces) {
    if (surf && !surf.IsNull()) {
      sew.Add(surf);
    }
  }
  const prog = createProgressRange(oc, scope);
  sew.Perform(prog);

  const sewed = scope.track(sew.SewedShape());
  if (!sewed || sewed.IsNull()) {
    throw new Error('縫合曲面失敗：縫合後未產生有效形體');
  }

  if (tryFormSolid) {
    const freeEdges = sew.NbFreeEdges();
    if (freeEdges > 0) {
      const suggestedTol = Math.max(tol * 10, 0.01);
      throw new Error(
        `曲面縫合轉實體失敗：尚存 ${freeEdges} 條未閉合自由邊，請確認曲面群完全圍合或調大縫合公差（建議 ${suggestedTol} mm）`
      );
    }
    if (typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function') {
      throw new Error('當前 OCCT WASM 環境不支援 BRepBuilderAPI_MakeSolid_3');
    }

    let targetShell = sewed;
    if (!isSameOcctEnum(sewed.ShapeType(), oc.TopAbs_ShapeEnum.TopAbs_SHELL)) {
      const shellExp = scope.track(
        new oc.TopExp_Explorer_2(
          sewed,
          oc.TopAbs_ShapeEnum.TopAbs_SHELL,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      if (shellExp.More()) {
        targetShell = scope.track(shellExp.Current());
      } else {
        throw new Error('曲面縫合轉實體失敗：縫合結果不是有效的封閉殼體 (Shell)');
      }
    }

    const mkSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3(oc.TopoDS.Shell_1(targetShell)));
    if (!mkSolid.IsDone()) {
      throw new Error('曲面縫合轉實體失敗：BRepBuilderAPI_MakeSolid 無法封裝為實體');
    }
    const rawSolid = scope.track(mkSolid.Shape());
    const solid = scope.track(oc.TopoDS.Solid_1(rawSolid));
    oc.BRepLib.OrientClosedSolid(solid);
    const normalizedSolid = normalizeClosedSolidForward(oc, solid, scope);

    const checker = scope.track(new oc.BRepCheck_Analyzer(normalizedSolid, true));
    if (!checker.IsValid_1(normalizedSolid)) {
      throw new Error('曲面縫合轉實體失敗：生成的封閉實體未通過拓撲合法性驗證');
    }

    if (mergeSolids && currentSolid && !currentSolid.IsNull()) {
      const fused = fuseShapes(oc, currentSolid, normalizedSolid, scope);
      scope.untrack(fused);
      return fused;
    }

    scope.untrack(normalizedSolid);
    return normalizedSolid;
  }

  scope.untrack(sewed);
  return sewed;
}

/**
 * 4. 曲面加厚 (SURFACE_THICKEN)
 */
export function thickenSurface(
  oc: OpenCascadeInstance,
  params: ThickenSurfaceParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { surface, thickness, thicknessSide, currentSolid, mergeSolids } = params;
  if (!surface || surface.IsNull()) {
    throw new Error('曲面加厚失敗：目標曲面為空');
  }
  if (!Number.isFinite(thickness) || thickness <= 0) {
    throw new Error('曲面加厚失敗：加厚厚度必須大於 0 mm');
  }

  const runSimpleThicken = (srcShape: TopoDS_Shape, signedOffset: number): TopoDS_Shape => {
    const thick = scope.track(createMakeThickSolid(oc));
    thick.MakeThickSolidBySimple(srcShape, signedOffset);
    if (typeof thick.Build === 'function') {
      thick.Build();
    }
    if (!thick.IsDone()) {
      throw new Error(`曲面加厚失敗 (offset=${signedOffset} mm)：OCCT 無法建構實體`);
    }
    const res = scope.track(thick.Shape());
    if (!res || res.IsNull()) {
      throw new Error('曲面加厚失敗：輸出形體為空');
    }
    orientAllSolids(oc, res, scope);
    return res;
  };

  let thickResult: TopoDS_Shape;
  if (thicknessSide === 'SIDE_1') {
    thickResult = runSimpleThicken(surface, Math.abs(thickness));
  } else if (thicknessSide === 'SIDE_2') {
    thickResult = runSimpleThicken(surface, -Math.abs(thickness));
  } else {
    // BOTH_SIDES：優先嘗試將基礎面先偏移 -thickness/2 再一次 MakeThickSolidBySimple(+thickness)，避免共面誤差
    const half = Math.abs(thickness) * 0.5;
    let offsetWorked = false;
    let candidate: TopoDS_Shape | null = null;
    if (
      typeof oc.BRepOffsetAPI_MakeOffsetShape === 'function' ||
      typeof oc.BRepOffsetAPI_MakeOffsetShape_1 === 'function'
    ) {
      try {
        const mkOffset = scope.track(createMakeOffsetShape(oc));
        if (typeof mkOffset.PerformBySimple === 'function') {
          mkOffset.PerformBySimple(surface, -half);
        } else {
          mkOffset.PerformByJoin(
            surface,
            -half,
            1e-4,
            oc.BRepOffset_Mode.BRepOffset_Skin,
            false,
            false,
            oc.GeomAbs_JoinType.GeomAbs_Arc,
            false
          );
        }
        if (mkOffset.IsDone()) {
          const offsetSurf = scope.track(mkOffset.Shape());
          if (offsetSurf && !offsetSurf.IsNull()) {
            candidate = runSimpleThicken(offsetSurf, Math.abs(thickness));
            offsetWorked = true;
          }
        }
      } catch {
        offsetWorked = false;
      }
    }

    if (offsetWorked && candidate) {
      thickResult = candidate;
    } else {
      const posSolid = runSimpleThicken(surface, half);
      const negSolid = runSimpleThicken(surface, -half);
      thickResult = fuseShapes(oc, posSolid, negSolid, scope);
      orientAllSolids(oc, thickResult, scope);
    }
  }

  const checker = scope.track(new oc.BRepCheck_Analyzer(thickResult, true));
  if (!checker.IsValid_1(thickResult)) {
    throw new Error('曲面加厚失敗：加厚後實體未通過拓撲合法性驗證');
  }

  if (mergeSolids && currentSolid && !currentSolid.IsNull()) {
    const fused = fuseShapes(oc, currentSolid, thickResult, scope);
    scope.untrack(fused);
    return fused;
  }

  scope.untrack(thickResult);
  return thickResult;
}

/**
 * 5. 使用曲面切除實體 (CUT_WITH_SURFACE)
 */
export function cutSolidWithSurface(
  oc: OpenCascadeInstance,
  params: CutWithSurfaceParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { baseSolid, toolSurface, isReversed, autoExtendSurface } = params;
  if (!baseSolid || baseSolid.IsNull()) {
    throw new Error('曲面切除實體失敗：找不到目標實體');
  }
  if (!toolSurface || toolSurface.IsNull()) {
    throw new Error('曲面切除實體失敗：找不到切割工具曲面');
  }

  let effectiveTool = toolSurface;
  if (autoExtendSurface !== false) {
    const toolFaces = collectFaces(oc, toolSurface, scope);
    const solidBox = getShapeBoundingBox(oc, baseSolid, scope);
    const toolBox = getShapeBoundingBox(oc, toolSurface, scope);
    if (toolFaces.length === 1 && solidBox && toolBox && typeof oc.TopoDS_Face === 'function') {
      const margin = 2.0;
      const needsExtend =
        toolBox.min.x > solidBox.min.x - margin ||
        toolBox.max.x < solidBox.max.x + margin ||
        toolBox.min.y > solidBox.min.y - margin ||
        toolBox.max.y < solidBox.max.y + margin ||
        toolBox.min.z > solidBox.min.z - margin ||
        toolBox.max.z < solidBox.max.z + margin;

      if (needsExtend) {
        const solidDiag = Math.hypot(
          solidBox.max.x - solidBox.min.x,
          solidBox.max.y - solidBox.min.y,
          solidBox.max.z - solidBox.min.z
        );
        const extDist = Math.max(5.0, solidDiag * 0.35);
        try {
          const outFace = scope.track(new oc.TopoDS_Face());
          oc.BRepLib.ExtendFace(toolFaces[0], extDist, true, true, true, true, outFace);
          if (!outFace.IsNull()) {
            effectiveTool = outFace;
          }
        } catch {
          // 若該曲面類型無法延伸，仍以原曲面嘗試分割
        }
      }
    }
  }

  const splitResult = runSplitter(oc, baseSolid, effectiveTool, scope);
  const solids = collectSolids(oc, splitResult, scope);
  if (solids.length < 2) {
    throw new Error(
      '曲面切除實體失敗：切割曲面未能完全貫穿實體並將其分割為兩半，請延伸曲面或調整曲面位置'
    );
  }

  const surfNormal = computeAverageSurfaceNormal(oc, effectiveTool, scope);
  const surfCenter = computeFaceCentroid(oc, effectiveTool, scope);

  const ranked = solids.map((s) => {
    const { centroid } = computeSolidCentroid(oc, s, scope);
    const proj =
      (centroid.x - surfCenter.x) * surfNormal.x +
      (centroid.y - surfCenter.y) * surfNormal.y +
      (centroid.z - surfCenter.z) * surfNormal.z;
    return { solid: s, proj };
  });
  ranked.sort((a, b) => a.proj - b.proj);

  // 預設切除 +N 側、保留 -N 側 (ranked[0])；isReversed 時保留 +N 側 (ranked[ranked.length - 1])
  const kept = isReversed ? ranked[ranked.length - 1].solid : ranked[0].solid;
  orientAllSolids(oc, kept, scope);
  const unified = unifySameDomain(oc, kept, scope);

  scope.untrack(unified);
  return unified;
}

/**
 * 6. 替換面 (REPLACE_FACE)
 */
export function replaceFaceOnSolid(
  oc: OpenCascadeInstance,
  params: ReplaceFaceParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { baseSolid, targetFaces, replacingSurface, isReversed } = params;
  if (!baseSolid || baseSolid.IsNull()) {
    throw new Error('替換面失敗：找不到目標實體');
  }
  if (!targetFaces || targetFaces.length === 0) {
    throw new Error('替換面失敗：請至少選取 1 個欲替換之實體表面');
  }
  if (!replacingSurface || replacingSurface.IsNull()) {
    throw new Error('替換面失敗：找不到替換用自由曲面');
  }

  const solidBox = getShapeBoundingBox(oc, baseSolid, scope);
  const surfBox = getShapeBoundingBox(oc, replacingSurface, scope);
  if (!solidBox || !surfBox) {
    throw new Error('替換面失敗：無法計算實體或替換曲面的包圍盒');
  }

  // 1. 計算被替換目標面之平均外法向與質心
  const targetNormal = computeAverageSurfaceNormal(oc, targetFaces[0], scope);
  const targetCenter = computeFaceCentroid(oc, targetFaces[0], scope);

  // 2. 計算替換曲面相對於目標面沿目標外法向之最大凸出距離，決定是否需要先外長毛坯
  const corners: Vector3D[] = [
    { x: surfBox.min.x, y: surfBox.min.y, z: surfBox.min.z },
    { x: surfBox.max.x, y: surfBox.min.y, z: surfBox.min.z },
    { x: surfBox.min.x, y: surfBox.max.y, z: surfBox.min.z },
    { x: surfBox.max.x, y: surfBox.max.y, z: surfBox.min.z },
    { x: surfBox.min.x, y: surfBox.min.y, z: surfBox.max.z },
    { x: surfBox.max.x, y: surfBox.min.y, z: surfBox.max.z },
    { x: surfBox.min.x, y: surfBox.max.y, z: surfBox.max.z },
    { x: surfBox.max.x, y: surfBox.max.y, z: surfBox.max.z },
  ];
  let maxOuterProj = -Infinity;
  for (const c of corners) {
    const p =
      (c.x - targetCenter.x) * targetNormal.x +
      (c.y - targetCenter.y) * targetNormal.y +
      (c.z - targetCenter.z) * targetNormal.z;
    if (p > maxOuterProj) maxOuterProj = p;
  }

  let blankSolid = baseSolid;
  if (maxOuterProj > -0.5) {
    const extrudeDist = Math.max(5.0, maxOuterProj + 5.0);
    const extVec = scope.track(
      new oc.gp_Vec_4(
        targetNormal.x * extrudeDist,
        targetNormal.y * extrudeDist,
        targetNormal.z * extrudeDist
      )
    );
    for (const tf of targetFaces) {
      const prism = scope.track(new oc.BRepPrimAPI_MakePrism_1(tf, extVec, false, true));
      prism.Build();
      if (prism.IsDone()) {
        const extBoss = scope.track(prism.Shape());
        if (extBoss && !extBoss.IsNull()) {
          orientAllSolids(oc, extBoss, scope);
          blankSolid = fuseShapes(oc, blankSolid, extBoss, scope);
        }
      }
    }
  }

  // 3. 若替換曲面為單面且未完全包覆毛坯，自動延伸確保完整貫穿分割
  let effectiveReplacing = replacingSurface;
  const repFaces = collectFaces(oc, replacingSurface, scope);
  const blankBox = getShapeBoundingBox(oc, blankSolid, scope);
  if (repFaces.length === 1 && blankBox && typeof oc.TopoDS_Face === 'function') {
    const blankDiag = Math.hypot(
      blankBox.max.x - blankBox.min.x,
      blankBox.max.y - blankBox.min.y,
      blankBox.max.z - blankBox.min.z
    );
    const extDist = Math.max(5.0, blankDiag * 0.35);
    try {
      const outFace = scope.track(new oc.TopoDS_Face());
      oc.BRepLib.ExtendFace(repFaces[0], extDist, true, true, true, true, outFace);
      if (!outFace.IsNull()) {
        effectiveReplacing = outFace;
      }
    } catch {
      // 若無法延伸則使用原替換面
    }
  }

  // 4. 以擴張後替換曲面分割毛坯實體
  const splitResult = runSplitter(oc, blankSolid, effectiveReplacing, scope);
  const solids = collectSolids(oc, splitResult, scope);
  if (solids.length < 2) {
    throw new Error('替換面失敗：替換曲面未能完整橫跨目標面將實體分割');
  }

  // 5. 依據原目標面外法向挑選保留主體（保留背離目標面法向 -N_target 側之實體）
  const repCenter = computeFaceCentroid(oc, effectiveReplacing, scope);
  const ranked = solids.map((s) => {
    const { centroid } = computeSolidCentroid(oc, s, scope);
    const proj =
      (centroid.x - repCenter.x) * targetNormal.x +
      (centroid.y - repCenter.y) * targetNormal.y +
      (centroid.z - repCenter.z) * targetNormal.z;
    return { solid: s, proj };
  });
  ranked.sort((a, b) => a.proj - b.proj);

  const kept = isReversed ? ranked[ranked.length - 1].solid : ranked[0].solid;
  orientAllSolids(oc, kept, scope);
  const unified = unifySameDomain(oc, kept, scope);

  const checker = scope.track(new oc.BRepCheck_Analyzer(unified, true));
  if (!checker.IsValid_1(unified)) {
    throw new Error('替換面失敗：合模後實體未通過拓撲合法性驗證');
  }

  scope.untrack(unified);
  return unified;
}
