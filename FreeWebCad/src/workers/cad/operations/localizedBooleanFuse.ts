/**
 * 局部面濾除布林聯集加速引擎 (Localized Face-Filtered Boolean Fuse)
 * File: FreeWebCad/src/workers/cad/operations/localizedBooleanFuse.ts
 *
 * 演算法原理：
 * 當大型複雜實體（如含大量高階 NURBS / 掃掠螺紋面之瓶身）與局部高面數複合工具體
 * （如多字元弧形向量文字伸長體，>30 面）執行 FUSE 時，原生 `BRepAlgoAPI_Fuse_3`
 * 會因工具包圍盒落於母體大面積 NURBS 面包圍盒內部，對所有遠距離 NURBS 面進行
 * O(M * N) 極值干涉檢索，於單執行緒 WASM 導致 >200 秒逾時。
 *
 * 本模組採用嚴格拓撲守恆的局部化布林策略：
 * 1. 二階段空間濾除：先以總包圍盒粗篩，再以空間分群緊湊包圍盒精篩，僅保留真正鄰近工具體之 activeFaces。
 * 2. 邊界環拓撲閉合守衛：若 activeFaces 與 passiveFaces 的交界邊落於工具體鄰近範圍內，
 *    迭代將相鄰 passiveFace 提升為 activeFace，數學上保證 passiveFaces 絕不被切割。
 * 3. 局部 General Fuse (`BRepAlgoAPI_BuilderAlgo_1`)：僅對 `[activeFaces, toolShape]` 進行相互裁切。
 * 4. 拓撲連通分量分類：沿非交線邊將裁切後的工具體面片分群，每個連通分量僅呼叫一次
 *    `BRepClass3d_SolidClassifier_2`，大幅降低對母體實體的射線分類開銷。
 * 5. 水密縫合與嚴格驗證守衛：`BRepBuilderAPI_Sewing` 要求 `NbFreeEdges === 0` 且無多重邊，
 *    重建單一封閉實體並通過 `BRepLib.OrientClosedSolid`、`BRepCheck_Analyzer` 與體積範圍守衛；
 *    任何邊界條件（如共面重疊 `TopAbs_ON` 或縫合異常）均立即安全回退標準 `BRepAlgoAPI_Fuse_3`。
 *
 * 嚴格遵守 GEMINI.md 鐵律一、二、三：
 * - 零硬編碼題目座標、面數或特徵名稱
 * - 嚴格 TypeScript（零 any）
 * - 100% 透過內部 OCCTScope 釋放所有暫存 C++ 實例
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Solid,
  TopTools_ListOfShape,
  gp_Pnt,
  GProp_GProps,
  BRepClass3d_SolidClassifier,
  BRepBuilderAPI_Sewing,
} from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';
import { isKernelProfilerEnabled, profileProcedure } from '../profiler';
import {
  createBRepBuilder,
  createProgressRange,
  createTopoDSCompound,
  getFaceTriangulation,
} from '../occtCompat';
import { createConfiguredBooleanOp } from './booleanOps/booleanTypesAndConfig';
import { validateGeometry, type GeometryValidationReport } from './geometryValidation';

type AABB = [number, number, number, number, number, number];

interface TopoListOps {
  Size?: () => number;
  First_1?: () => TopoDS_Shape;
  Assign?: (other: TopTools_ListOfShape) => void;
  RemoveFirst?: () => void;
}

interface HashableShape {
  HashCode?: (upper: number) => number;
  IsSame?: (other: TopoDS_Shape) => boolean;
}

interface PolyTriangulationLike {
  NbTriangles: () => number;
  HasUVNodes?: () => boolean;
  Triangle: (index: number) => {
    Value: (i: number) => number;
    delete?: () => void;
  };
  Node: (index: number) => gp_Pnt;
  UVNode?: (index: number) => {
    X: () => number;
    Y: () => number;
    delete?: () => void;
  };
}

interface SewingWithMultipleEdges extends BRepBuilderAPI_Sewing {
  NbMultipleEdges?: () => number;
}

export interface LocalizedBooleanFuseOptions {
  knownBaseVolume?: number;
  knownToolVolume?: number;
  outMeta?: {
    brepValid?: boolean;
    signedVolume?: number;
  };
}

type SurfacePropertiesAdaptiveFn = (
  shape: TopoDS_Shape,
  props: GProp_GProps,
  eps: number,
  onlyClosed?: boolean
) => number;

interface BRepAdaptorSurfaceWithD1 {
  Value?: (u: number, v: number) => gp_Pnt;
  D1?: (u: number, v: number, p: gp_Pnt, d1u: unknown, d1v: unknown) => void;
}

const HASH_UPPER = 1_048_575;
const MIN_BASE_FACES = 15;
const MIN_TOOL_FACES = 30;
const HIGH_FACE_BASE_MIN_FACES = 40;
const HIGH_FACE_BASE_MIN_TOOL_FACES = 6;
const MAX_ACTIVE_FACE_RATIO = 0.6;
const MIN_PASSIVE_FACES = 8;
const ACTIVE_CONTACT_MARGIN = 0.08;
const BOUNDARY_MARGIN = 0.08;
const MAX_EDGE_TOL_MARGIN = 0.25;
const MAX_DIRECT_TOOL_FACES_FILTER = 200;
const CLUSTER_COUNT = 8;

function getEnumVal(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
}

function shapeHash(s: TopoDS_Shape): number {
  const h = s as unknown as HashableShape;
  if (typeof h.HashCode === 'function') {
    try {
      return h.HashCode(HASH_UPPER);
    } catch {
      return 0;
    }
  }
  return 0;
}

function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  const ha = a as unknown as HashableShape;
  return typeof ha.IsSame === 'function' ? ha.IsSame(b) : a === b;
}

function ensureCompoundCtors(oc: OpenCascadeInstance): void {
  const rec = oc as unknown as Record<string, unknown>;
  if (!rec.BRep_Builder_1 && typeof rec.BRep_Builder === 'function') {
    rec.BRep_Builder_1 = rec.BRep_Builder;
  }
  if (!rec.TopoDS_Compound_1 && typeof rec.TopoDS_Compound === 'function') {
    rec.TopoDS_Compound_1 = rec.TopoDS_Compound;
  }
}

function computeAABB(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): AABB | null {
  try {
    const box = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, box, false);
    if (box.IsVoid()) return null;
    const mn = scope.track(box.CornerMin());
    const mx = scope.track(box.CornerMax());
    const coords: AABB = [mn.X(), mn.Y(), mn.Z(), mx.X(), mx.Y(), mx.Z()];
    return coords.every((v) => Number.isFinite(v)) ? coords : null;
  } catch {
    return null;
  }
}

function boxesOverlap(a: AABB, b: AABB, tol: number): boolean {
  return !(
    a[3] + tol < b[0] ||
    b[3] + tol < a[0] ||
    a[4] + tol < b[1] ||
    b[4] + tol < a[1] ||
    a[5] + tol < b[2] ||
    b[5] + tol < a[2]
  );
}

function mergeAABBs(boxes: AABB[]): AABB {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const b of boxes) {
    if (b[0] < minX) minX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[2] < minZ) minZ = b[2];
    if (b[3] > maxX) maxX = b[3];
    if (b[4] > maxY) maxY = b[4];
    if (b[5] > maxZ) maxZ = b[5];
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function measureSignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    try {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
    }
    const v = props.Mass();
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

function measureFaceAreaApprox(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): number {
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    const adaptive = oc.BRepGProp['SurfaceProperties_2'];
    if (typeof adaptive === 'function') {
      (adaptive as SurfacePropertiesAdaptiveFn)(face, props, 0.1, false);
    } else {
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    }
    const a = props.Mass();
    return Number.isFinite(a) ? Math.abs(a) : 0;
  } catch {
    return 0;
  }
}

function extractListShapes(
  oc: OpenCascadeInstance,
  list: TopTools_ListOfShape | undefined,
  scope: OCCTScope
): TopoDS_Shape[] {
  const out: TopoDS_Shape[] = [];
  if (!list) return out;
  const ops = list as unknown as TopoListOps;
  const size = typeof ops.Size === 'function' ? ops.Size() : 0;
  if (size === 0) return out;
  if (size === 1 && typeof ops.First_1 === 'function') {
    const first = ops.First_1();
    if (first && !first.IsNull()) {
      out.push(scope.track(first));
    }
    return out;
  }
  if (typeof ops.Assign === 'function' && typeof ops.RemoveFirst === 'function') {
    const copy = scope.track(new oc.TopTools_ListOfShape_1());
    const copyOps = copy as unknown as TopoListOps;
    copyOps.Assign?.(list);
    while ((copyOps.Size?.() ?? 0) > 0) {
      const item = copyOps.First_1?.();
      if (item && !item.IsNull()) {
        out.push(scope.track(item));
      }
      copyOps.RemoveFirst?.();
    }
  }
  return out;
}

interface InteriorPointAndNormal {
  point: gp_Pnt;
  normal: [number, number, number] | null;
}

function sampleInteriorPointAndNormalOnFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope,
  needNormal: boolean
): InteriorPointAndNormal | null {
  try {
    const loc = scope.track(new oc.TopLoc_Location_1());
    let sampleFace = face;
    let triHandle = getFaceTriangulation(oc, sampleFace, loc);
    if (triHandle.IsNull()) {
      scope.track(triHandle);
      // 建立無網格複本執行採樣網格化，絕不就地污染 ShapeRegistry 共享面
      if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
        const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(face, false, false));
        if (copier.IsDone()) {
          const copied = scope.track(copier.Shape());
          if (copied && !copied.IsNull()) {
            sampleFace = scope.track(oc.TopoDS.Face_1(copied));
          }
        }
      }
      scope.track(new oc.BRepMesh_IncrementalMesh_2(sampleFace, 0.25, false, 0.5, false));
      triHandle = getFaceTriangulation(oc, sampleFace, loc);
    }
    scope.track(triHandle);
    if (triHandle.IsNull()) return null;

    const poly = triHandle.get() as unknown as PolyTriangulationLike;
    const nbTri = poly.NbTriangles();
    if (nbTri <= 0) return null;

    const trsf = scope.track(loc.Transformation());
    let bestArea2 = -1;
    let bestTriIdx = 1;
    let bestCentroid: [number, number, number] | null = null;
    let bestTriNormal: [number, number, number] | null = null;

    const triScope = new OCCTScope();
    try {
      for (let t = 1; t <= nbTri; t++) {
        const triangle = poly.Triangle(t);
        const n1 = triangle.Value(1);
        const n2 = triangle.Value(2);
        const n3 = triangle.Value(3);
        if (typeof triangle.delete === 'function') triangle.delete();

        const raw1 = poly.Node(n1);
        const raw2 = poly.Node(n2);
        const raw3 = poly.Node(n3);
        const p1 = triScope.track(raw1.Transformed(trsf));
        const p2 = triScope.track(raw2.Transformed(trsf));
        const p3 = triScope.track(raw3.Transformed(trsf));
        if (typeof (raw1 as unknown as { delete?: () => void }).delete === 'function') {
          (raw1 as unknown as { delete: () => void }).delete();
        }
        if (typeof (raw2 as unknown as { delete?: () => void }).delete === 'function') {
          (raw2 as unknown as { delete: () => void }).delete();
        }
        if (typeof (raw3 as unknown as { delete?: () => void }).delete === 'function') {
          (raw3 as unknown as { delete: () => void }).delete();
        }

        const ux = p2.X() - p1.X();
        const uy = p2.Y() - p1.Y();
        const uz = p2.Z() - p1.Z();
        const vx = p3.X() - p1.X();
        const vy = p3.Y() - p1.Y();
        const vz = p3.Z() - p1.Z();
        const cx = uy * vz - uz * vy;
        const cy = uz * vx - ux * vz;
        const cz = ux * vy - uy * vx;
        const area2 = cx * cx + cy * cy + cz * cz;
        if (area2 > bestArea2) {
          bestArea2 = area2;
          bestTriIdx = t;
          bestCentroid = [
            (p1.X() + p2.X() + p3.X()) / 3,
            (p1.Y() + p2.Y() + p3.Y()) / 3,
            (p1.Z() + p2.Z() + p3.Z()) / 3,
          ];
          if (needNormal && area2 > 1e-24) {
            const len = Math.sqrt(area2);
            bestTriNormal = [cx / len, cy / len, cz / len];
          }
        }
      }
    } finally {
      triScope.dispose();
    }

    if (!bestCentroid) return null;

    if (typeof poly.HasUVNodes === 'function' && poly.HasUVNodes() && typeof poly.UVNode === 'function') {
      const triangle = poly.Triangle(bestTriIdx);
      const n1 = triangle.Value(1);
      const n2 = triangle.Value(2);
      const n3 = triangle.Value(3);
      if (typeof triangle.delete === 'function') triangle.delete();

      const uv1 = poly.UVNode(n1);
      const uv2 = poly.UVNode(n2);
      const uv3 = poly.UVNode(n3);
      const u = (uv1.X() + uv2.X() + uv3.X()) / 3;
      const v = (uv1.Y() + uv2.Y() + uv3.Y()) / 3;
      if (typeof uv1.delete === 'function') uv1.delete();
      if (typeof uv2.delete === 'function') uv2.delete();
      if (typeof uv3.delete === 'function') uv3.delete();

      if (needNormal && typeof oc.BRepGProp_Face_2 === 'function') {
        const propFace = scope.track(new oc.BRepGProp_Face_2(face, false));
        const pSurf = scope.track(new oc.gp_Pnt_1());
        const vNor = scope.track(new oc.gp_Vec_1());
        propFace.Normal(u, v, pSurf, vNor);
        const mag = vNor.Magnitude();
        if (Number.isFinite(mag) && mag > 1e-12) {
          return {
            point: pSurf,
            normal: [vNor.X() / mag, vNor.Y() / mag, vNor.Z() / mag],
          };
        }
      }

      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const surfOps = surf as unknown as BRepAdaptorSurfaceWithD1;
      if (needNormal && typeof surfOps.D1 === 'function') {
        const pSurf = scope.track(new oc.gp_Pnt_1());
        const d1u = scope.track(new oc.gp_Vec_1());
        const d1v = scope.track(new oc.gp_Vec_1());
        surfOps.D1(u, v, pSurf, d1u, d1v);
        const nx = d1u.Y() * d1v.Z() - d1u.Z() * d1v.Y();
        const ny = d1u.Z() * d1v.X() - d1u.X() * d1v.Z();
        const nz = d1u.X() * d1v.Y() - d1u.Y() * d1v.X();
        const nLen = Math.hypot(nx, ny, nz);
        if (Number.isFinite(nLen) && nLen > 1e-12) {
          return {
            point: pSurf,
            normal: [nx / nLen, ny / nLen, nz / nLen],
          };
        }
      }
      if (typeof surfOps.Value === 'function') {
        return {
          point: scope.track(surfOps.Value(u, v)),
          normal: bestTriNormal,
        };
      }
    }

    return {
      point: scope.track(new oc.gp_Pnt_3(bestCentroid[0], bestCentroid[1], bestCentroid[2])),
      normal: bestTriNormal,
    };
  } catch {
    return null;
  }
}

function sampleInteriorPointOnFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): gp_Pnt | null {
  const res = sampleInteriorPointAndNormalOnFace(oc, face, scope, false);
  return res ? res.point : null;
}

type CoincidentFaceDecision = 'DROP' | 'KEEP' | 'AMBIGUOUS';

/**
 * 對共面貼合（TopAbs_ON）之裁切面片進行雙側法向探針分類：
 * - 若面片兩側 (pt ± eps·N) 均落於聯集 A ∪ B 內部，則為兩實體貼合介面之內部隔膜 → DROP。
 * - 若恰有一側在 A ∪ B 內部、另一側嚴格在 A ∪ B 外部，則為共面外表面 → KEEP（單次保留）。
 * - 若雙側均在外部或任一側仍落於邊界 ON → AMBIGUOUS，交由呼叫端回退標準 BRepAlgoAPI_Fuse。
 */
function classifyCoincidentFacePiece(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  baseClassifier: BRepClass3d_SolidClassifier,
  toolClassifiers: BRepClass3d_SolidClassifier[],
  stateIn: number,
  stateOut: number,
  scope: OCCTScope
): CoincidentFaceDecision {
  const sample = sampleInteriorPointAndNormalOnFace(oc, face, scope, true);
  if (!sample || !sample.normal) return 'AMBIGUOUS';

  const px = sample.point.X();
  const py = sample.point.Y();
  const pz = sample.point.Z();
  const [nx, ny, nz] = sample.normal;

  const classifyUnionPoint = (
    x: number,
    y: number,
    z: number,
    probeScope: OCCTScope
  ): 'IN' | 'OUT' | 'AMBIGUOUS' => {
    const pnt = probeScope.track(new oc.gp_Pnt_3(x, y, z));
    baseClassifier.Perform(pnt, 1e-5);
    const bSt = getEnumVal(baseClassifier.State());
    if (bSt === stateIn) return 'IN';
    let anyAmbiguous = bSt !== stateOut;
    for (let ti = 0; ti < toolClassifiers.length; ti++) {
      toolClassifiers[ti].Perform(pnt, 1e-5);
      const tSt = getEnumVal(toolClassifiers[ti].State());
      if (tSt === stateIn) return 'IN';
      if (tSt !== stateOut) anyAmbiguous = true;
    }
    return anyAmbiguous ? 'AMBIGUOUS' : 'OUT';
  };

  const probeOffsets = [0.01, 0.002];
  for (const eps of probeOffsets) {
    const probeScope = new OCCTScope();
    try {
      const plusState = classifyUnionPoint(
        px + nx * eps,
        py + ny * eps,
        pz + nz * eps,
        probeScope
      );
      const minusState = classifyUnionPoint(
        px - nx * eps,
        py - ny * eps,
        pz - nz * eps,
        probeScope
      );
      if (plusState === 'AMBIGUOUS' || minusState === 'AMBIGUOUS') {
        continue;
      }
      if (plusState === 'IN' && minusState === 'IN') {
        return 'DROP';
      }
      if (
        (plusState === 'OUT' && minusState === 'IN') ||
        (plusState === 'IN' && minusState === 'OUT')
      ) {
        return 'KEEP';
      }
      return 'AMBIGUOUS';
    } finally {
      probeScope.dispose();
    }
  }
  return 'AMBIGUOUS';
}

function measureMinDistToShape(
  oc: OpenCascadeInstance,
  s1: TopoDS_Shape,
  s2: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo
  ) {
    return Infinity;
  }
  try {
    const extFlag =
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MIN ?? oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX;
    const dist = scope.track(
      new oc.BRepExtrema_DistShapeShape_2(
        s1,
        s2,
        extFlag,
        oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
      )
    );
    if (!dist.IsDone()) return Infinity;
    const val = dist.Value();
    return Number.isFinite(val) ? val : Infinity;
  } catch {
    return Infinity;
  }
}

export interface CoarseFaceTriMesh {
  triAABBs: Float64Array;
  triVerts: Float64Array;
  bbox: AABB;
}

const COARSE_MESH_LIN_DEFL = 0.08;
const COARSE_MESH_ANG_DEFL = 0.5;
const BASE_TOOL_CHORD_MARGIN = COARSE_MESH_LIN_DEFL * 2 + 0.02;
const EDGE_TOOL_CHORD_MARGIN = COARSE_MESH_LIN_DEFL + 0.02;

function safeDeleteObj(obj: unknown): void {
  if (obj && typeof (obj as { delete?: () => void }).delete === 'function') {
    try {
      (obj as { delete: () => void }).delete();
    } catch {
      // ignore already-deleted Embind wrapper
    }
  }
}

export function buildCoarseFaceTriAABBs(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  expectedFaceCount: number,
  linDefl: number,
  angDefl: number
): Array<CoarseFaceTriMesh | null> | null {
  if (
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function' ||
    typeof oc.BRepMesh_IncrementalMesh_2 !== 'function'
  ) {
    return null;
  }

  const localScope = new OCCTScope();
  try {
    const copier = localScope.track(new oc.BRepBuilderAPI_Copy_2(shape, false, false));
    if (!copier.IsDone()) return null;
    const copiedShape = localScope.track(copier.Shape());
    if (!copiedShape || copiedShape.IsNull()) return null;

    localScope.track(new oc.BRepMesh_IncrementalMesh_2(copiedShape, linDefl, false, angDefl, false));

    const copiedFaces = collectUniqueSubShapes(
      oc,
      copiedShape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      (s) => oc.TopoDS.Face_1(s),
      localScope
    );
    if (copiedFaces.length !== expectedFaceCount) {
      return null;
    }

    const result: Array<CoarseFaceTriMesh | null> = new Array(copiedFaces.length);
    for (let f = 0; f < copiedFaces.length; f++) {
      const faceScope = new OCCTScope();
      try {
        const loc = faceScope.track(new oc.TopLoc_Location_1());
        const triHandle = faceScope.track(getFaceTriangulation(oc, copiedFaces[f], loc));
        if (triHandle.IsNull()) {
          result[f] = null;
          continue;
        }
        const poly = triHandle.get() as unknown as PolyTriangulationLike;
        const nbTri = poly.NbTriangles();
        if (!Number.isFinite(nbTri) || nbTri <= 0) {
          result[f] = null;
          continue;
        }

        const isIdentity = typeof loc.IsIdentity === 'function' ? loc.IsIdentity() : false;
        const trsf = isIdentity ? null : faceScope.track(loc.Transformation());
        const triAABBs = new Float64Array(nbTri * 6);
        const triVerts = new Float64Array(nbTri * 9);
        let fMinX = Infinity;
        let fMinY = Infinity;
        let fMinZ = Infinity;
        let fMaxX = -Infinity;
        let fMaxY = -Infinity;
        let fMaxZ = -Infinity;
        let valid = true;

        for (let t = 1; t <= nbTri; t++) {
          const tri = poly.Triangle(t);
          let n1: number;
          let n2: number;
          let n3: number;
          try {
            n1 = tri.Value(1);
            n2 = tri.Value(2);
            n3 = tri.Value(3);
          } finally {
            safeDeleteObj(tri);
          }

          let raw1: gp_Pnt | undefined;
          let raw2: gp_Pnt | undefined;
          let raw3: gp_Pnt | undefined;
          let p1: gp_Pnt | undefined;
          let p2: gp_Pnt | undefined;
          let p3: gp_Pnt | undefined;
          try {
            raw1 = poly.Node(n1);
            raw2 = poly.Node(n2);
            raw3 = poly.Node(n3);
            if (trsf) {
              p1 = raw1.Transformed(trsf);
              p2 = raw2.Transformed(trsf);
              p3 = raw3.Transformed(trsf);
            } else {
              p1 = raw1;
              p2 = raw2;
              p3 = raw3;
            }
            const x1 = p1.X();
            const y1 = p1.Y();
            const z1 = p1.Z();
            const x2 = p2.X();
            const y2 = p2.Y();
            const z2 = p2.Z();
            const x3 = p3.X();
            const y3 = p3.Y();
            const z3 = p3.Z();
            const mnX = x1 < x2 ? (x1 < x3 ? x1 : x3) : x2 < x3 ? x2 : x3;
            const mnY = y1 < y2 ? (y1 < y3 ? y1 : y3) : y2 < y3 ? y2 : y3;
            const mnZ = z1 < z2 ? (z1 < z3 ? z1 : z3) : z2 < z3 ? z2 : z3;
            const mxX = x1 > x2 ? (x1 > x3 ? x1 : x3) : x2 > x3 ? x2 : x3;
            const mxY = y1 > y2 ? (y1 > y3 ? y1 : y3) : y2 > y3 ? y2 : y3;
            const mxZ = z1 > z2 ? (z1 > z3 ? z1 : z3) : z2 > z3 ? z2 : z3;
            if (
              !Number.isFinite(mnX) ||
              !Number.isFinite(mnY) ||
              !Number.isFinite(mnZ) ||
              !Number.isFinite(mxX) ||
              !Number.isFinite(mxY) ||
              !Number.isFinite(mxZ)
            ) {
              valid = false;
              break;
            }
            const off = (t - 1) * 6;
            triAABBs[off] = mnX;
            triAABBs[off + 1] = mnY;
            triAABBs[off + 2] = mnZ;
            triAABBs[off + 3] = mxX;
            triAABBs[off + 4] = mxY;
            triAABBs[off + 5] = mxZ;
            const vOff = (t - 1) * 9;
            triVerts[vOff] = x1;
            triVerts[vOff + 1] = y1;
            triVerts[vOff + 2] = z1;
            triVerts[vOff + 3] = x2;
            triVerts[vOff + 4] = y2;
            triVerts[vOff + 5] = z2;
            triVerts[vOff + 6] = x3;
            triVerts[vOff + 7] = y3;
            triVerts[vOff + 8] = z3;
            if (mnX < fMinX) fMinX = mnX;
            if (mnY < fMinY) fMinY = mnY;
            if (mnZ < fMinZ) fMinZ = mnZ;
            if (mxX > fMaxX) fMaxX = mxX;
            if (mxY > fMaxY) fMaxY = mxY;
            if (mxZ > fMaxZ) fMaxZ = mxZ;
          } finally {
            if (trsf) {
              safeDeleteObj(p3);
              safeDeleteObj(p2);
              safeDeleteObj(p1);
            }
            safeDeleteObj(raw3);
            safeDeleteObj(raw2);
            safeDeleteObj(raw1);
          }
        }

        result[f] =
          valid && Number.isFinite(fMinX)
            ? { triAABBs, triVerts, bbox: [fMinX, fMinY, fMinZ, fMaxX, fMaxY, fMaxZ] }
            : null;
      } catch {
        result[f] = null;
      } finally {
        faceScope.dispose();
      }
    }

    return result;
  } catch {
    return null;
  } finally {
    localScope.dispose();
  }
}

function pointSegmentDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;
  const abLenSq = abx * abx + aby * aby + abz * abz;
  let t = 0;
  if (abLenSq > 1e-24) {
    t = (apx * abx + apy * aby + apz * abz) / abLenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const dx = ax + t * abx - px;
  const dy = ay + t * aby - py;
  const dz = az + t * abz - pz;
  return dx * dx + dy * dy + dz * dz;
}

/** Ericson §5.1.5: exact squared distance from point P to triangle ABC (zero allocations). */
function pointTriangleDistSq(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const abz = bz - az;
  const acx = cx - ax;
  const acy = cy - ay;
  const acz = cz - az;
  const apx = px - ax;
  const apy = py - ay;
  const apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) {
    return apx * apx + apy * apy + apz * apz;
  }

  const bpx = px - bx;
  const bpy = py - by;
  const bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) {
    return bpx * bpx + bpy * bpy + bpz * bpz;
  }

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const denomAB = d1 - d3;
    const v = denomAB > 1e-24 ? d1 / denomAB : 0;
    const dx = ax + v * abx - px;
    const dy = ay + v * aby - py;
    const dz = az + v * abz - pz;
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx;
  const cpy = py - cy;
  const cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) {
    return cpx * cpx + cpy * cpy + cpz * cpz;
  }

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const denomAC = d2 - d6;
    const w = denomAC > 1e-24 ? d2 / denomAC : 0;
    const dx = ax + w * acx - px;
    const dy = ay + w * acy - py;
    const dz = az + w * acz - pz;
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  const d43 = d4 - d3;
  const d56 = d5 - d6;
  if (va <= 0 && d43 >= 0 && d56 >= 0) {
    const denomBC = d43 + d56;
    const w = denomBC > 1e-24 ? d43 / denomBC : 0;
    const dx = bx + w * (cx - bx) - px;
    const dy = by + w * (cy - by) - py;
    const dz = bz + w * (cz - bz) - pz;
    return dx * dx + dy * dy + dz * dz;
  }

  const denom = va + vb + vc;
  if (!(denom > 1e-30)) {
    const dab = pointSegmentDistSq(px, py, pz, ax, ay, az, bx, by, bz);
    const dac = pointSegmentDistSq(px, py, pz, ax, ay, az, cx, cy, cz);
    const dbc = pointSegmentDistSq(px, py, pz, bx, by, bz, cx, cy, cz);
    return Math.min(dab, dac, dbc);
  }
  const invDenom = 1 / denom;
  const v = vb * invDenom;
  const w = vc * invDenom;
  const dx = ax + v * abx + w * acx - px;
  const dy = ay + v * aby + w * acy - py;
  const dz = az + v * abz + w * acz - pz;
  return dx * dx + dy * dy + dz * dz;
}

/** Ericson §5.1.9: exact squared distance between segments P1Q1 and P2Q2 (zero allocations). */
function segmentSegmentDistSq(
  p1x: number,
  p1y: number,
  p1z: number,
  q1x: number,
  q1y: number,
  q1z: number,
  p2x: number,
  p2y: number,
  p2z: number,
  q2x: number,
  q2y: number,
  q2z: number
): number {
  const EPS = 1e-12;
  const d1x = q1x - p1x;
  const d1y = q1y - p1y;
  const d1z = q1z - p1z;
  const d2x = q2x - p2x;
  const d2y = q2y - p2y;
  const d2z = q2z - p2z;
  const rx = p1x - p2x;
  const ry = p1y - p2y;
  const rz = p1z - p2z;
  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0;
  let t = 0;
  if (a <= EPS && e <= EPS) {
    return rx * rx + ry * ry + rz * rz;
  }
  if (a <= EPS) {
    s = 0;
    t = f / e;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= EPS) {
      t = 0;
      s = -c / a;
      if (s < 0) s = 0;
      else if (s > 1) s = 1;
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      if (denom > EPS) {
        s = (b * f - c * e) / denom;
        if (s < 0) s = 0;
        else if (s > 1) s = 1;
      } else {
        s = 0;
      }
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = -c / a;
        if (s < 0) s = 0;
        else if (s > 1) s = 1;
      } else if (t > 1) {
        t = 1;
        s = (b - c) / a;
        if (s < 0) s = 0;
        else if (s > 1) s = 1;
      }
    }
  }

  const dx = rx + d1x * s - d2x * t;
  const dy = ry + d1y * s - d2y * t;
  const dz = rz + d1z * s - d2z * t;
  return dx * dx + dy * dy + dz * dz;
}

/** Möller–Trumbore segment PQ vs triangle ABC intersection test (zero allocations). */
function segmentIntersectsTriangle(
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number
): boolean {
  const dx = qx - px;
  const dy = qy - py;
  const dz = qz - pz;
  const e1x = bx - ax;
  const e1y = by - ay;
  const e1z = bz - az;
  const e2x = cx - ax;
  const e2y = cy - ay;
  const e2z = cz - az;

  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (det > -1e-12 && det < 1e-12) return false;

  const invDet = 1 / det;
  const sx = px - ax;
  const sy = py - ay;
  const sz = pz - az;
  const u = invDet * (sx * hx + sy * hy + sz * hz);
  if (u < -1e-9 || u > 1 + 1e-9) return false;

  const q2x = sy * e1z - sz * e1y;
  const q2y = sz * e1x - sx * e1z;
  const q2z = sx * e1y - sy * e1x;
  const v = invDet * (dx * q2x + dy * q2y + dz * q2z);
  if (v < -1e-9 || u + v > 1 + 1e-9) return false;

  const t = invDet * (e2x * q2x + e2y * q2y + e2z * q2z);
  return t >= -1e-9 && t <= 1 + 1e-9;
}

function trianglesWithinDistSq(
  va: Float64Array,
  offA: number,
  vb: Float64Array,
  offB: number,
  marginSq: number
): boolean {
  const ax = va[offA];
  const ay = va[offA + 1];
  const az = va[offA + 2];
  const bx = va[offA + 3];
  const by = va[offA + 4];
  const bz = va[offA + 5];
  const cx = va[offA + 6];
  const cy = va[offA + 7];
  const cz = va[offA + 8];

  const px = vb[offB];
  const py = vb[offB + 1];
  const pz = vb[offB + 2];
  const qx = vb[offB + 3];
  const qy = vb[offB + 4];
  const qz = vb[offB + 5];
  const rx = vb[offB + 6];
  const ry = vb[offB + 7];
  const rz = vb[offB + 8];

  // 6 vertex-to-triangle checks
  if (pointTriangleDistSq(ax, ay, az, px, py, pz, qx, qy, qz, rx, ry, rz) <= marginSq) return true;
  if (pointTriangleDistSq(bx, by, bz, px, py, pz, qx, qy, qz, rx, ry, rz) <= marginSq) return true;
  if (pointTriangleDistSq(cx, cy, cz, px, py, pz, qx, qy, qz, rx, ry, rz) <= marginSq) return true;
  if (pointTriangleDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) <= marginSq) return true;
  if (pointTriangleDistSq(qx, qy, qz, ax, ay, az, bx, by, bz, cx, cy, cz) <= marginSq) return true;
  if (pointTriangleDistSq(rx, ry, rz, ax, ay, az, bx, by, bz, cx, cy, cz) <= marginSq) return true;

  // 9 edge-to-edge checks
  if (segmentSegmentDistSq(ax, ay, az, bx, by, bz, px, py, pz, qx, qy, qz) <= marginSq) return true;
  if (segmentSegmentDistSq(ax, ay, az, bx, by, bz, qx, qy, qz, rx, ry, rz) <= marginSq) return true;
  if (segmentSegmentDistSq(ax, ay, az, bx, by, bz, rx, ry, rz, px, py, pz) <= marginSq) return true;
  if (segmentSegmentDistSq(bx, by, bz, cx, cy, cz, px, py, pz, qx, qy, qz) <= marginSq) return true;
  if (segmentSegmentDistSq(bx, by, bz, cx, cy, cz, qx, qy, qz, rx, ry, rz) <= marginSq) return true;
  if (segmentSegmentDistSq(bx, by, bz, cx, cy, cz, rx, ry, rz, px, py, pz) <= marginSq) return true;
  if (segmentSegmentDistSq(cx, cy, cz, ax, ay, az, px, py, pz, qx, qy, qz) <= marginSq) return true;
  if (segmentSegmentDistSq(cx, cy, cz, ax, ay, az, qx, qy, qz, rx, ry, rz) <= marginSq) return true;
  if (segmentSegmentDistSq(cx, cy, cz, ax, ay, az, rx, ry, rz, px, py, pz) <= marginSq) return true;

  // 6 piercing edge-vs-triangle checks
  if (segmentIntersectsTriangle(ax, ay, az, bx, by, bz, px, py, pz, qx, qy, qz, rx, ry, rz)) return true;
  if (segmentIntersectsTriangle(bx, by, bz, cx, cy, cz, px, py, pz, qx, qy, qz, rx, ry, rz)) return true;
  if (segmentIntersectsTriangle(cx, cy, cz, ax, ay, az, px, py, pz, qx, qy, qz, rx, ry, rz)) return true;
  if (segmentIntersectsTriangle(px, py, pz, qx, qy, qz, ax, ay, az, bx, by, bz, cx, cy, cz)) return true;
  if (segmentIntersectsTriangle(qx, qy, qz, rx, ry, rz, ax, ay, az, bx, by, bz, cx, cy, cz)) return true;
  if (segmentIntersectsTriangle(rx, ry, rz, px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz)) return true;

  return false;
}

export function coarseFaceMeshesWithinMargin(
  meshA: CoarseFaceTriMesh,
  meshB: CoarseFaceTriMesh,
  margin: number
): boolean {
  if (!boxesOverlap(meshA.bbox, meshB.bbox, margin)) return false;
  const a = meshA.triAABBs;
  const b = meshB.triAABBs;
  const va = meshA.triVerts;
  const vb = meshB.triVerts;
  const marginSq = margin * margin;
  const bMinX = meshB.bbox[0] - margin;
  const bMinY = meshB.bbox[1] - margin;
  const bMinZ = meshB.bbox[2] - margin;
  const bMaxX = meshB.bbox[3] + margin;
  const bMaxY = meshB.bbox[4] + margin;
  const bMaxZ = meshB.bbox[5] + margin;
  const lenA = a.length;
  const lenB = b.length;

  for (let i = 0, offA9 = 0; i < lenA; i += 6, offA9 += 9) {
    const a0 = a[i];
    const a1 = a[i + 1];
    const a2 = a[i + 2];
    const a3 = a[i + 3];
    const a4 = a[i + 4];
    const a5 = a[i + 5];
    if (
      a3 < bMinX ||
      a0 > bMaxX ||
      a4 < bMinY ||
      a1 > bMaxY ||
      a5 < bMinZ ||
      a2 > bMaxZ
    ) {
      continue;
    }
    const qMinX = a0 - margin;
    const qMinY = a1 - margin;
    const qMinZ = a2 - margin;
    const qMaxX = a3 + margin;
    const qMaxY = a4 + margin;
    const qMaxZ = a5 + margin;
    for (let j = 0, offB9 = 0; j < lenB; j += 6, offB9 += 9) {
      if (
        !(
          qMaxX < b[j] ||
          b[j + 3] < qMinX ||
          qMaxY < b[j + 1] ||
          b[j + 4] < qMinY ||
          qMaxZ < b[j + 2] ||
          b[j + 5] < qMinZ
        )
      ) {
        if (trianglesWithinDistSq(va, offA9, vb, offB9, marginSq)) {
          return true;
        }
      }
    }
  }
  return false;
}

function aabbOverlapsTriAABBsWithin(
  box: AABB,
  mesh: CoarseFaceTriMesh,
  margin: number
): boolean {
  if (!boxesOverlap(box, mesh.bbox, margin)) return false;
  const qMinX = box[0] - margin;
  const qMinY = box[1] - margin;
  const qMinZ = box[2] - margin;
  const qMaxX = box[3] + margin;
  const qMaxY = box[4] + margin;
  const qMaxZ = box[5] + margin;
  const t = mesh.triAABBs;
  const len = t.length;
  for (let j = 0; j < len; j += 6) {
    if (
      !(
        qMaxX < t[j] ||
        t[j + 3] < qMinX ||
        qMaxY < t[j + 1] ||
        t[j + 4] < qMinY ||
        qMaxZ < t[j + 2] ||
        t[j + 5] < qMinZ
      )
    ) {
      return true;
    }
  }
  return false;
}

interface ToolFaceCluster {
  bbox: AABB;
  compound: TopoDS_Shape;
}

function buildToolFaceClusters(
  oc: OpenCascadeInstance,
  toolFaces: TopoDS_Face[],
  toolFaceBBoxes: AABB[],
  scope: OCCTScope
): ToolFaceCluster[] {
  const combined = mergeAABBs(toolFaceBBoxes);
  const spans = [
    combined[3] - combined[0],
    combined[4] - combined[1],
    combined[5] - combined[2],
  ];
  let axis = 0;
  if (spans[1] > spans[axis]) axis = 1;
  if (spans[2] > spans[axis]) axis = 2;

  const order = toolFaces.map((_, idx) => idx);
  order.sort(
    (a, b) =>
      (toolFaceBBoxes[a][axis] + toolFaceBBoxes[a][axis + 3]) * 0.5 -
      (toolFaceBBoxes[b][axis] + toolFaceBBoxes[b][axis + 3]) * 0.5
  );

  const builder = scope.track(createBRepBuilder(oc));
  const clusters: ToolFaceCluster[] = [];
  const step = Math.max(1, Math.ceil(order.length / CLUSTER_COUNT));
  for (let i = 0; i < order.length; i += step) {
    const slice = order.slice(i, i + step);
    const comp = scope.track(createTopoDSCompound(oc));
    builder.MakeCompound(comp);
    const bbs: AABB[] = [];
    for (const idx of slice) {
      builder.Add(comp, toolFaces[idx]);
      bbs.push(toolFaceBBoxes[idx]);
    }
    clusters.push({ bbox: mergeAABBs(bbs), compound: comp });
  }
  return clusters;
}

function measureMinDistToNearbyToolFaces(
  oc: OpenCascadeInstance,
  queryShape: TopoDS_Shape,
  queryBB: AABB,
  margin: number,
  toolFaces: TopoDS_Face[],
  toolFaceBBoxes: AABB[],
  toolFaceClusters: ToolFaceCluster[] | null
): number {
  if (toolFaceClusters) {
    let minD = Infinity;
    for (const cl of toolFaceClusters) {
      if (!boxesOverlap(queryBB, cl.bbox, margin)) continue;
      const localScope = new OCCTScope();
      try {
        const d = measureMinDistToShape(oc, queryShape, cl.compound, localScope);
        if (d < minD) minD = d;
        if (minD <= margin) return minD;
      } finally {
        localScope.dispose();
      }
    }
    return minD;
  }

  const overlappingIndices: number[] = [];
  for (let j = 0; j < toolFaceBBoxes.length; j++) {
    if (boxesOverlap(queryBB, toolFaceBBoxes[j], margin)) {
      overlappingIndices.push(j);
    }
  }
  if (overlappingIndices.length === 0) return Infinity;

  const localScope = new OCCTScope();
  try {
    if (overlappingIndices.length === 1) {
      return measureMinDistToShape(oc, queryShape, toolFaces[overlappingIndices[0]], localScope);
    }
    const builder = localScope.track(createBRepBuilder(oc));
    const nearbyComp = localScope.track(createTopoDSCompound(oc));
    builder.MakeCompound(nearbyComp);
    for (const idx of overlappingIndices) {
      builder.Add(nearbyComp, toolFaces[idx]);
    }
    return measureMinDistToShape(oc, queryShape, nearbyComp, localScope);
  } finally {
    localScope.dispose();
  }
}

class ShapeBucketSet {
  private buckets = new Map<number, TopoDS_Shape[]>();

  add(shape: TopoDS_Shape): boolean {
    const h = shapeHash(shape);
    const list = this.buckets.get(h);
    if (list) {
      for (const existing of list) {
        if (isSameShape(existing, shape)) return false;
      }
      list.push(shape);
      return true;
    }
    this.buckets.set(h, [shape]);
    return true;
  }

  has(shape: TopoDS_Shape): boolean {
    const list = this.buckets.get(shapeHash(shape));
    if (!list) return false;
    for (const existing of list) {
      if (isSameShape(existing, shape)) return true;
    }
    return false;
  }
}

function collectUniqueSubShapes<T extends TopoDS_Shape>(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  shapeType: unknown,
  cast: (s: TopoDS_Shape) => T,
  scope: OCCTScope
): T[] {
  const out: T[] = [];
  const seen = new ShapeBucketSet();
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      shapeType as typeof oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const raw = scope.track(exp.Current());
    if (raw && !raw.IsNull() && seen.add(raw)) {
      const typed = scope.track(cast(raw));
      if (!typed.IsNull()) {
        out.push(typed);
      }
    }
    exp.Next();
  }
  return out;
}

/**
 * 嘗試執行局部面濾除布林聯集。
 * - 若符合加速條件且完整通過邊界閉合、水密縫合 (`freeEdges===0`)、`BRepCheck_Analyzer`
 *   與體積守衛，回傳新建之 `TopoDS_Solid`（未納入 internalScope，由呼叫者管理生命週期）。
 * - 若不符合資格或任何守衛未通過，立即釋放所有暫存物件並回傳 `null` 交由標準 `BRepAlgoAPI_Fuse_3` 處理。
 */
export function tryLocalizedBooleanFuse(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  options?: LocalizedBooleanFuseOptions
): TopoDS_Shape | null {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'tryLocalizedBooleanFuse',
      'BOOLEAN_PIPELINE',
      'localizedBooleanFuse',
      () => tryLocalizedBooleanFuseImpl(oc, baseShape, toolShape, options),
      { inputShapes: [baseShape, toolShape] }
    );
  }
  return tryLocalizedBooleanFuseImpl(oc, baseShape, toolShape, options);
}

function tryLocalizedBooleanFuseImpl(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  options?: LocalizedBooleanFuseOptions
): TopoDS_Shape | null {
  if (
    typeof oc.BRepAlgoAPI_BuilderAlgo_1 !== 'function' ||
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' ||
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function' ||
    typeof oc.BRepCheck_Analyzer !== 'function' ||
    !oc.BRepLib ||
    typeof oc.BRepLib.OrientClosedSolid !== 'function' ||
    !oc.TopAbs_State
  ) {
    return null;
  }

  ensureCompoundCtors(oc);
  const scope = new OCCTScope();

  try {
    // 1. 資格檢驗：支援「高面數工具體 (>=30 面) + 母體 (>=15 面)」或「高面數母體 (>=40 面) + 局部工具體 (>=6 面)」；
    //    若母體為多實體複合體，依聯集結合律先合併彼此包圍盒重疊之母體實體，再僅對與工具體相交之單一目標實體局部化
    const toolFaces = collectUniqueSubShapes(
      oc,
      toolShape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      (s) => oc.TopoDS.Face_1(s),
      scope
    );
    if (toolFaces.length < HIGH_FACE_BASE_MIN_TOOL_FACES) return null;

    const toolSolids = collectUniqueSubShapes(
      oc,
      toolShape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      (s) => oc.TopoDS.Solid_1(s),
      scope
    );
    if (toolSolids.length === 0) return null;

    const toolBBoxes: AABB[] = [];
    for (const ts of toolSolids) {
      const bb = computeAABB(oc, ts, scope);
      if (!bb) return null;
      toolBBoxes.push(bb);
    }
    const combToolBB = mergeAABBs(toolBBoxes);

    const candidateBaseSolids: TopoDS_Shape[] = collectUniqueSubShapes(
      oc,
      baseShape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      (s) => oc.TopoDS.Solid_1(s),
      scope
    );
    if (candidateBaseSolids.length === 0 || candidateBaseSolids.length > 8) {
      return null;
    }

    // 若母體含多個實體且彼此包圍盒相交（如先前未合併之螺紋/凸台與主體接觸），
    // 先在不帶入高面數工具體的情況下將相交母體實體快速合併，保持與標準 BRepAlgoAPI_Fuse_3 完全等價之聯集結合律
    if (candidateBaseSolids.length > 1) {
      let mergedAny = true;
      while (mergedAny && candidateBaseSolids.length > 1) {
        mergedAny = false;
        const bbs = candidateBaseSolids.map((s) => computeAABB(oc, s, scope));
        outer: for (let i = 0; i < candidateBaseSolids.length; i++) {
          const bbi = bbs[i];
          if (!bbi) continue;
          for (let j = i + 1; j < candidateBaseSolids.length; j++) {
            const bbj = bbs[j];
            if (!bbj || !boxesOverlap(bbi, bbj, 1e-3)) continue;
            const mkPre = createConfiguredBooleanOp(
              oc,
              'FUSE',
              candidateBaseSolids[i],
              candidateBaseSolids[j],
              'OFF',
              scope
            );
            if (!mkPre.IsDone()) return null;
            const preRes = scope.track(mkPre.Shape());
            if (!preRes || preRes.IsNull()) return null;
            const preSolids = collectUniqueSubShapes(
              oc,
              preRes,
              oc.TopAbs_ShapeEnum.TopAbs_SOLID,
              (s) => oc.TopoDS.Solid_1(s),
              scope
            );
            if (preSolids.length === 0) return null;
            if (preSolids.length < 2) {
              candidateBaseSolids.splice(j, 1);
              candidateBaseSolids.splice(i, 1, ...preSolids);
              mergedAny = true;
              break outer;
            }
          }
        }
      }
    }

    const overlappingBaseSolids: TopoDS_Solid[] = [];
    const disjointBaseSolids: TopoDS_Shape[] = [];
    for (const bs of candidateBaseSolids) {
      const bbb = computeAABB(oc, bs, scope);
      if (bbb && boxesOverlap(bbb, combToolBB, ACTIVE_CONTACT_MARGIN)) {
        overlappingBaseSolids.push(scope.track(oc.TopoDS.Solid_1(bs)));
      } else {
        disjointBaseSolids.push(bs);
      }
    }
    if (overlappingBaseSolids.length !== 1) {
      return null;
    }
    const baseSolid = overlappingBaseSolids[0];

    const baseShells = collectUniqueSubShapes(
      oc,
      baseSolid,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      (s) => s,
      scope
    );
    if (baseShells.length !== 1) return null;

    const baseFaces = collectUniqueSubShapes(
      oc,
      baseSolid,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      (s) => oc.TopoDS.Face_1(s),
      scope
    );
    const qualifiesByToolFaces =
      baseFaces.length >= MIN_BASE_FACES && toolFaces.length >= MIN_TOOL_FACES;
    const qualifiesByHighFaceBase =
      baseFaces.length >= HIGH_FACE_BASE_MIN_FACES &&
      toolFaces.length >= HIGH_FACE_BASE_MIN_TOOL_FACES;
    if (!qualifiesByToolFaces && !qualifiesByHighFaceBase) return null;

    const canReuseBaseVol =
      disjointBaseSolids.length === 0 &&
      candidateBaseSolids.length === 1 &&
      options?.knownBaseVolume !== undefined &&
      Number.isFinite(options.knownBaseVolume) &&
      options.knownBaseVolume > 1e-3;
    const baseVol = canReuseBaseVol
      ? options.knownBaseVolume!
      : Math.abs(measureSignedVolume(oc, baseSolid, scope));
    const toolVol =
      options?.knownToolVolume !== undefined &&
      Number.isFinite(options.knownToolVolume) &&
      options.knownToolVolume > 1e-7
        ? options.knownToolVolume
        : Math.abs(measureSignedVolume(oc, toolShape, scope));
    if (!(baseVol > 1e-3) || !(toolVol > 1e-7)) return null;

    const toolFaceBBoxes: AABB[] = [];
    for (const tf of toolFaces) {
      const tbb = computeAABB(oc, tf, scope);
      if (!tbb) return null;
      toolFaceBBoxes.push(tbb);
    }
    const toolFaceClusters =
      toolFaces.length > MAX_DIRECT_TOOL_FACES_FILTER
        ? buildToolFaceClusters(oc, toolFaces, toolFaceBBoxes, scope)
        : null;

    // 2. 面級緊湊空間濾除：先以總包圍盒與工具面 AABB 快速剔除遠距面，
    //    再以複本粗網格三角形精確距離（含弦高誤差裕度，零污染原 Shape、零昂貴 2D-2D Extrema）保守濾除，
    //    僅於網格缺失時回退精確 BRepExtrema_DistShapeShape 量測
    const activeIdx = new Set<number>();
    const maxAllowedActiveFaces = Math.min(
      Math.floor(baseFaces.length * MAX_ACTIVE_FACE_RATIO),
      baseFaces.length - MIN_PASSIVE_FACES
    );
    if (maxAllowedActiveFaces < 1) return null;

    const baseMeshes = buildCoarseFaceTriAABBs(
      oc,
      baseSolid,
      baseFaces.length,
      COARSE_MESH_LIN_DEFL,
      COARSE_MESH_ANG_DEFL
    );
    const toolMeshes = buildCoarseFaceTriAABBs(
      oc,
      toolShape,
      toolFaces.length,
      COARSE_MESH_LIN_DEFL,
      COARSE_MESH_ANG_DEFL
    );
    const validToolMeshes: CoarseFaceTriMesh[] | null =
      toolMeshes && toolMeshes.every((m): m is CoarseFaceTriMesh => m !== null)
        ? toolMeshes
        : null;

    for (let i = 0; i < baseFaces.length; i++) {
      const fbb = computeAABB(oc, baseFaces[i], scope);
      if (!fbb || !boxesOverlap(fbb, combToolBB, ACTIVE_CONTACT_MARGIN)) continue;

      const bMesh = baseMeshes ? baseMeshes[i] : null;
      if (bMesh && validToolMeshes) {
        const meshMargin = ACTIVE_CONTACT_MARGIN + BASE_TOOL_CHORD_MARGIN;
        let nearAnyTool = false;
        for (let j = 0; j < validToolMeshes.length; j++) {
          if (
            boxesOverlap(fbb, toolFaceBBoxes[j], ACTIVE_CONTACT_MARGIN) &&
            coarseFaceMeshesWithinMargin(bMesh, validToolMeshes[j], meshMargin)
          ) {
            nearAnyTool = true;
            break;
          }
        }
        if (!nearAnyTool) continue;
      } else {
        const exactDist = measureMinDistToNearbyToolFaces(
          oc,
          baseFaces[i],
          fbb,
          ACTIVE_CONTACT_MARGIN,
          toolFaces,
          toolFaceBBoxes,
          toolFaceClusters
        );
        if (exactDist > ACTIVE_CONTACT_MARGIN) continue;
      }

      activeIdx.add(i);
      if (activeIdx.size > maxAllowedActiveFaces) {
        return null;
      }
    }

    if (activeIdx.size === 0) {
      return null;
    }

    // 3. 邊界環拓撲閉合守衛：若 active/passive 交界邊距真實工具面 <= edgeMargin，
    //    將相鄰 passiveFace 提升為 activeFace，保證 passiveFaces 拓撲邊界絕不被切開
    const edgeToBaseFaces = new Map<
      number,
      Array<{ edge: TopoDS_Edge; faceIndices: number[]; bbox?: AABB | null }>
    >();
    for (let fIdx = 0; fIdx < baseFaces.length; fIdx++) {
      const faceEdges = collectUniqueSubShapes(
        oc,
        baseFaces[fIdx],
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        (s) => oc.TopoDS.Edge_1(s),
        scope
      );
      for (const edge of faceEdges) {
        const h = shapeHash(edge);
        let bucket = edgeToBaseFaces.get(h);
        if (!bucket) {
          bucket = [];
          edgeToBaseFaces.set(h, bucket);
        }
        let entry = bucket.find((item) => isSameShape(item.edge, edge));
        if (!entry) {
          entry = { edge, faceIndices: [] };
          bucket.push(entry);
        }
        entry.faceIndices.push(fIdx);
      }
    }

    let promoted = true;
    while (promoted) {
      promoted = false;
      for (const bucket of edgeToBaseFaces.values()) {
        for (const entry of bucket) {
          let hasActive = false;
          let hasPassive = false;
          for (const fi of entry.faceIndices) {
            if (activeIdx.has(fi)) hasActive = true;
            else hasPassive = true;
          }
          if (!hasActive || !hasPassive) continue;

          if (entry.bbox === undefined) {
            entry.bbox = computeAABB(oc, entry.edge, scope);
          }
          const ebb = entry.bbox;
          const edgeTol =
            typeof oc.BRep_Tool?.Tolerance_2 === 'function'
              ? oc.BRep_Tool.Tolerance_2(entry.edge)
              : 0;
          const edgeMargin = Math.min(
            MAX_EDGE_TOL_MARGIN,
            Math.max(BOUNDARY_MARGIN, Number.isFinite(edgeTol) ? edgeTol * 4 : 0)
          );
          if (!ebb || !boxesOverlap(ebb, combToolBB, edgeMargin)) continue;

          if (validToolMeshes) {
            const edgeMeshMargin = edgeMargin + EDGE_TOOL_CHORD_MARGIN;
            let nearAnyTool = false;
            for (let j = 0; j < validToolMeshes.length; j++) {
              if (
                boxesOverlap(ebb, toolFaceBBoxes[j], edgeMargin) &&
                aabbOverlapsTriAABBsWithin(ebb, validToolMeshes[j], edgeMeshMargin)
              ) {
                nearAnyTool = true;
                break;
              }
            }
            if (!nearAnyTool) continue;
          }

          const dEdge = measureMinDistToNearbyToolFaces(
            oc,
            entry.edge,
            ebb,
            edgeMargin,
            toolFaces,
            toolFaceBBoxes,
            toolFaceClusters
          );
          if (dEdge <= edgeMargin) {
            for (const fi of entry.faceIndices) {
              if (!activeIdx.has(fi)) {
                activeIdx.add(fi);
                promoted = true;
              }
            }
          }
        }
      }
      if (activeIdx.size > maxAllowedActiveFaces) {
        return null;
      }
    }

    // 4. 局部 General Fuse (BRepAlgoAPI_BuilderAlgo_1)：相互裁切 activeFaces 與 toolShape
    const builder = scope.track(createBRepBuilder(oc));
    const activeComp = scope.track(createTopoDSCompound(oc));
    builder.MakeCompound(activeComp);
    for (const fi of activeIdx) {
      builder.Add(activeComp, baseFaces[fi]);
    }

    const gf = scope.track(new oc.BRepAlgoAPI_BuilderAlgo_1());
    const args = scope.track(new oc.TopTools_ListOfShape_1());
    args.Append_1(activeComp);
    args.Append_1(toolShape);
    gf.SetArguments(args);
    gf.Build();
    if (!gf.IsDone()) return null;

    const gfShape = scope.track(gf.Shape());
    if (!gfShape || gfShape.IsNull()) return null;

    // 預先對局部裁切結果整體三角化一次，避免後續逐面重複呼叫 IncrementalMesh
    try {
      scope.track(new oc.BRepMesh_IncrementalMesh_2(gfShape, 0.25, false, 0.5, false));
    } catch {
      // 若整體三角化略過，sampleInteriorPointOnFace 會按需單面三角化
    }

    const stateIn = getEnumVal(oc.TopAbs_State.TopAbs_IN);
    const stateOut = getEnumVal(oc.TopAbs_State.TopAbs_OUT);
    const stateOn = getEnumVal(oc.TopAbs_State.TopAbs_ON);
    if (stateIn === undefined || stateOut === undefined || stateOn === undefined) {
      return null;
    }

    // 5. 分類 activeFaces 裁切面片（支援嚴格外部保留、嚴格內部剔除、以及 TopAbs_ON 共面雙側法向判定），同時收集 active 交界邊集合
    const baseClassifier = scope.track(new oc.BRepClass3d_SolidClassifier_2(baseSolid));
    const toolClassifiers: BRepClass3d_SolidClassifier[] = toolSolids.map((s) =>
      scope.track(new oc.BRepClass3d_SolidClassifier_2!(s))
    );
    const keptActiveFaces: TopoDS_Face[] = [];
    const activeCutEdgeSet = new ShapeBucketSet();
    const activeHandledSet = new ShapeBucketSet();
    const keptFaceSet = new ShapeBucketSet();

    for (const fi of activeIdx) {
      const origFace = baseFaces[fi];
      if (typeof gf.IsDeleted === 'function' && gf.IsDeleted(origFace)) continue;
      const modShapes = extractListShapes(oc, gf.Modified?.(origFace), scope);
      const pieces: TopoDS_Face[] =
        modShapes.length > 0
          ? modShapes.map((s) => scope.track(oc.TopoDS.Face_1(s)))
          : [origFace];

      for (const pf of pieces) {
        const pieceEdges = collectUniqueSubShapes(
          oc,
          pf,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          (s) => oc.TopoDS.Edge_1(s),
          scope
        );
        for (const pe of pieceEdges) {
          activeCutEdgeSet.add(pe);
        }

        if (!activeHandledSet.add(pf)) {
          continue;
        }

        const pt = sampleInteriorPointOnFace(oc, pf, scope);
        if (!pt) return null;
        const pbb = computeAABB(oc, pf, scope);

        let insideAnyTool = false;
        let onAnyTool = false;
        for (let ti = 0; ti < toolSolids.length; ti++) {
          if (pbb && !boxesOverlap(pbb, toolBBoxes[ti], 0.05)) continue;
          toolClassifiers[ti].Perform(pt, 1e-5);
          const st = getEnumVal(toolClassifiers[ti].State());
          if (st === stateIn) {
            insideAnyTool = true;
            break;
          }
          if (st === stateOn) {
            onAnyTool = true;
          }
        }
        if (insideAnyTool) {
          continue;
        }
        if (onAnyTool) {
          const decision = classifyCoincidentFacePiece(
            oc,
            pf,
            baseClassifier,
            toolClassifiers,
            stateIn,
            stateOut,
            scope
          );
          if (decision === 'AMBIGUOUS') {
            return null;
          }
          if (decision === 'KEEP' && keptFaceSet.add(pf)) {
            keptActiveFaces.push(pf);
          }
          continue;
        }
        if (keptFaceSet.add(pf)) {
          keptActiveFaces.push(pf);
        }
      }
    }

    // 6. 收集工具體裁切面片（略過已於 Step 5 判定之共用共面面片），依非交界邊建立拓撲連通分量，每個連通分量僅呼叫 1 次母體分類器
    const toolPieces: TopoDS_Face[] = [];
    const seenToolPieces = new ShapeBucketSet();
    for (const origTF of toolFaces) {
      if (typeof gf.IsDeleted === 'function' && gf.IsDeleted(origTF)) continue;
      const modShapes = extractListShapes(oc, gf.Modified?.(origTF), scope);
      const pieces: TopoDS_Face[] =
        modShapes.length > 0
          ? modShapes.map((s) => scope.track(oc.TopoDS.Face_1(s)))
          : [origTF];
      for (const pf of pieces) {
        if (activeHandledSet.has(pf)) continue;
        if (seenToolPieces.add(pf)) {
          toolPieces.push(pf);
        }
      }
    }
    if (toolPieces.length === 0) return null;

    // 構建工具面片跨「非 active 交線邊」之鄰接圖
    const nonCutEdgeToPieces = new Map<number, Array<{ edge: TopoDS_Edge; pieceIndices: number[] }>>();
    for (let pi = 0; pi < toolPieces.length; pi++) {
      const pEdges = collectUniqueSubShapes(
        oc,
        toolPieces[pi],
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        (s) => oc.TopoDS.Edge_1(s),
        scope
      );
      for (const pe of pEdges) {
        if (activeCutEdgeSet.has(pe)) continue;
        const h = shapeHash(pe);
        let bucket = nonCutEdgeToPieces.get(h);
        if (!bucket) {
          bucket = [];
          nonCutEdgeToPieces.set(h, bucket);
        }
        let entry = bucket.find((item) => isSameShape(item.edge, pe));
        if (!entry) {
          entry = { edge: pe, pieceIndices: [] };
          bucket.push(entry);
        }
        entry.pieceIndices.push(pi);
      }
    }

    const adj: number[][] = Array.from({ length: toolPieces.length }, () => []);
    for (const bucket of nonCutEdgeToPieces.values()) {
      for (const entry of bucket) {
        const list = entry.pieceIndices;
        if (list.length < 2) continue;
        const first = list[0];
        for (let k = 1; k < list.length; k++) {
          const other = list[k];
          adj[first].push(other);
          adj[other].push(first);
        }
      }
    }

    const visited = new Uint8Array(toolPieces.length);
    const keptToolFaces: TopoDS_Face[] = [];

    for (let start = 0; start < toolPieces.length; start++) {
      if (visited[start]) continue;
      const compIndices: number[] = [];
      const queue: number[] = [start];
      visited[start] = 1;
      while (queue.length > 0) {
        const cur = queue.pop()!;
        compIndices.push(cur);
        for (const nxt of adj[cur]) {
          if (!visited[nxt]) {
            visited[nxt] = 1;
            queue.push(nxt);
          }
        }
      }

      // 選取該連通分量中面積最大之面片作為代表點進行 1 次母體點位分類
      let repIdx = compIndices[0];
      let bestArea = -1;
      if (compIndices.length > 1) {
        for (const ci of compIndices) {
          const area = measureFaceAreaApprox(oc, toolPieces[ci], scope);
          if (area > bestArea) {
            bestArea = area;
            repIdx = ci;
          }
        }
      }

      const pt = sampleInteriorPointOnFace(oc, toolPieces[repIdx], scope);
      if (!pt) return null;
      baseClassifier.Perform(pt, 1e-5);
      const st = getEnumVal(baseClassifier.State());
      if (st === stateOn) {
        // 共面連通分量改逐片執行嚴格雙側法向判定：內部隔膜捨棄、共面外表面保留、不確定即安全回退
        for (const ci of compIndices) {
          const tf = toolPieces[ci];
          const decision = classifyCoincidentFacePiece(
            oc,
            tf,
            baseClassifier,
            toolClassifiers,
            stateIn,
            stateOut,
            scope
          );
          if (decision === 'AMBIGUOUS') {
            return null;
          }
          if (decision === 'KEEP' && keptFaceSet.add(tf)) {
            keptToolFaces.push(tf);
          }
        }
      } else if (st === stateOut) {
        for (const ci of compIndices) {
          const tf = toolPieces[ci];
          if (keptFaceSet.add(tf)) {
            keptToolFaces.push(tf);
          }
        }
      }
    }

    // 7. 水密縫合 passiveFaces + keptActiveFaces + keptToolFaces 並重建單一封閉實體
    const sew = scope.track(
      new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false)
    ) as SewingWithMultipleEdges;
    for (let i = 0; i < baseFaces.length; i++) {
      if (!activeIdx.has(i)) {
        sew.Add(baseFaces[i]);
      }
    }
    for (const f of keptActiveFaces) sew.Add(f);
    for (const f of keptToolFaces) sew.Add(f);

    const prog = createProgressRange(oc, scope);
    sew.Perform(prog);

    const nbFree = sew.NbFreeEdges();
    const nbMult = typeof sew.NbMultipleEdges === 'function' ? sew.NbMultipleEdges() : 0;
    if (nbFree !== 0 || nbMult !== 0) {
      return null;
    }

    const sewedShape = scope.track(sew.SewedShape());
    if (!sewedShape || sewedShape.IsNull()) return null;

    const shells = collectUniqueSubShapes(
      oc,
      sewedShape,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      (s) => oc.TopoDS.Shell_1(s),
      scope
    );
    if (shells.length !== 1) return null;

    const mkSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3(shells[0]));
    if (!mkSolid.IsDone()) return null;

    const outSolid: TopoDS_Solid = scope.track(mkSolid.Solid());
    if (!outSolid || outSolid.IsNull()) return null;
    oc.BRepLib.OrientClosedSolid(outSolid);

    // 8. 嚴格拓撲與體積守衛：以獨立 OCCTScope 呼叫 1.1 共用驗證契約 validateGeometry，
    //    確認零開邊、零同向翻面邊、零非流形邊、零捏合頂點、零跨實體接觸且 BRepCheck 與體積有效
    const checkScope = new OCCTScope();
    let outReport: GeometryValidationReport;
    try {
      outReport = validateGeometry(oc, outSolid, checkScope, {
        expectedKind: 'SOLID',
        operation: 'FUSE',
        forbidCrossSolidContact: true,
        allowMultipleShellsPerSolid: true,
      });
    } finally {
      checkScope.dispose();
    }
    if (!outReport.valid) {
      return null;
    }

    const outSignedVol = outReport.totalVolume;
    if (
      outSignedVol <= 0 ||
      outSignedVol < baseVol * 0.98 ||
      outSignedVol > baseVol + toolVol * 1.05 + 1.0
    ) {
      return null;
    }

    if (disjointBaseSolids.length > 0) {
      const outComp = scope.track(createTopoDSCompound(oc));
      builder.MakeCompound(outComp);
      builder.Add(outComp, outSolid);
      for (const ds of disjointBaseSolids) {
        builder.Add(outComp, ds);
      }
      const compCheckScope = new OCCTScope();
      let compReport: GeometryValidationReport;
      try {
        compReport = validateGeometry(oc, outComp, compCheckScope, {
          expectedKind: 'MULTI_SOLID',
          operation: 'FUSE',
          forbidCrossSolidContact: true,
          allowMultipleShellsPerSolid: true,
        });
      } finally {
        compCheckScope.dispose();
      }
      if (!compReport.valid) {
        return null;
      }
      scope.untrack(outComp);
      return outComp;
    }

    if (options?.outMeta) {
      options.outMeta.brepValid = true;
      options.outMeta.signedVolume = outSignedVol;
    }

    scope.untrack(outSolid);
    return outSolid;
  } catch {
    return null;
  } finally {
    scope.dispose();
  }
}
