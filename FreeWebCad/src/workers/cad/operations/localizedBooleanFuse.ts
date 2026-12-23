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

interface BRepAdaptorSurfaceWithValue {
  Value?: (u: number, v: number) => gp_Pnt;
}

const HASH_UPPER = 1_048_575;
const MIN_BASE_FACES = 15;
const MIN_TOOL_FACES = 30;
const MAX_ACTIVE_FACE_RATIO = 0.45;
const PROXIMITY_MARGIN = 0.15;
const CLUSTER_COUNT = 4;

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

function buildBoxShape(
  oc: OpenCascadeInstance,
  bb: AABB,
  margin: number,
  scope: OCCTScope
): TopoDS_Shape {
  const dx = Math.max(1e-3, bb[3] - bb[0] + margin * 2);
  const dy = Math.max(1e-3, bb[4] - bb[1] + margin * 2);
  const dz = Math.max(1e-3, bb[5] - bb[2] + margin * 2);
  const origin = scope.track(new oc.gp_Pnt_3(bb[0] - margin, bb[1] - margin, bb[2] - margin));
  const mkBox = scope.track(
    typeof oc.BRepPrimAPI_MakeBox_3 === 'function'
      ? new oc.BRepPrimAPI_MakeBox_3(origin, dx, dy, dz)
      : new oc.BRepPrimAPI_MakeBox_2(origin, dx, dy, dz)
  );
  return scope.track(mkBox.Shape());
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

function measureFaceArea(oc: OpenCascadeInstance, face: TopoDS_Face, scope: OCCTScope): number {
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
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

function sampleInteriorPointOnFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): gp_Pnt | null {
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

    for (let t = 1; t <= nbTri; t++) {
      const triangle = poly.Triangle(t);
      const n1 = triangle.Value(1);
      const n2 = triangle.Value(2);
      const n3 = triangle.Value(3);
      if (typeof triangle.delete === 'function') triangle.delete();

      const raw1 = poly.Node(n1);
      const raw2 = poly.Node(n2);
      const raw3 = poly.Node(n3);
      const p1 = scope.track(raw1.Transformed(trsf));
      const p2 = scope.track(raw2.Transformed(trsf));
      const p3 = scope.track(raw3.Transformed(trsf));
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
      }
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

      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const surfWithVal = surf as unknown as BRepAdaptorSurfaceWithValue;
      if (typeof surfWithVal.Value === 'function') {
        return scope.track(surfWithVal.Value(u, v));
      }
    }

    return scope.track(new oc.gp_Pnt_3(bestCentroid[0], bestCentroid[1], bestCentroid[2]));
  } catch {
    return null;
  }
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
    const dist = scope.track(
      new oc.BRepExtrema_DistShapeShape_2(
        s1,
        s2,
        oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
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

function buildSpatialClusterBoxes(
  oc: OpenCascadeInstance,
  toolBBoxes: AABB[],
  margin: number,
  scope: OCCTScope
): { clusterBoxes: AABB[]; clusterCompound: TopoDS_Shape } {
  const builder = scope.track(createBRepBuilder(oc));
  const comp = scope.track(createTopoDSCompound(oc));
  builder.MakeCompound(comp);

  if (toolBBoxes.length <= CLUSTER_COUNT) {
    for (const bb of toolBBoxes) {
      builder.Add(comp, buildBoxShape(oc, bb, margin, scope));
    }
    return { clusterBoxes: toolBBoxes, clusterCompound: comp };
  }

  // 沿總包圍盒最長軸排序並均分為 CLUSTER_COUNT 群，使包圍盒緊貼弧形/長條形工具群
  const combined = mergeAABBs(toolBBoxes);
  const spans = [
    combined[3] - combined[0],
    combined[4] - combined[1],
    combined[5] - combined[2],
  ];
  let axis = 0;
  if (spans[1] > spans[axis]) axis = 1;
  if (spans[2] > spans[axis]) axis = 2;

  const sorted = [...toolBBoxes].sort(
    (a, b) => (a[axis] + a[axis + 3]) * 0.5 - (b[axis] + b[axis + 3]) * 0.5
  );

  const clusterBoxes: AABB[] = [];
  const step = Math.ceil(sorted.length / CLUSTER_COUNT);
  for (let i = 0; i < sorted.length; i += step) {
    const group = sorted.slice(i, i + step);
    const merged = mergeAABBs(group);
    clusterBoxes.push(merged);
    builder.Add(comp, buildBoxShape(oc, merged, margin, scope));
  }

  return { clusterBoxes, clusterCompound: comp };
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
  toolShape: TopoDS_Shape
): TopoDS_Shape | null {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'tryLocalizedBooleanFuse',
      'BOOLEAN_PIPELINE',
      'localizedBooleanFuse',
      () => tryLocalizedBooleanFuseImpl(oc, baseShape, toolShape),
      { inputShapes: [baseShape, toolShape] }
    );
  }
  return tryLocalizedBooleanFuseImpl(oc, baseShape, toolShape);
}

function tryLocalizedBooleanFuseImpl(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShape: TopoDS_Shape
): TopoDS_Shape | null {
  if (
    typeof oc.BRepAlgoAPI_BuilderAlgo_1 !== 'function' ||
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' ||
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function' ||
    typeof oc.BRepPrimAPI_MakeBox_2 !== 'function' ||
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
    // 1. 資格檢驗：工具體需為高面數複合/實體；若母體為多實體複合體，依聯集結合律先合併彼此包圍盒重疊之母體實體，
    //    再僅對與工具體包圍盒相交之單一目標實體執行局部面濾除聯集（遠距未交母體實體原樣保留）
    const toolFaces = collectUniqueSubShapes(
      oc,
      toolShape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      (s) => oc.TopoDS.Face_1(s),
      scope
    );
    if (toolFaces.length < MIN_TOOL_FACES) return null;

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
      if (bbb && boxesOverlap(bbb, combToolBB, PROXIMITY_MARGIN)) {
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
    if (baseFaces.length < MIN_BASE_FACES) return null;

    const baseVol = Math.abs(measureSignedVolume(oc, baseSolid, scope));
    const toolVol = Math.abs(measureSignedVolume(oc, toolShape, scope));
    if (!(baseVol > 1e-3) || !(toolVol > 1e-7)) return null;

    const combBoxShape = buildBoxShape(oc, combToolBB, PROXIMITY_MARGIN, scope);
    const { clusterBoxes, clusterCompound } = buildSpatialClusterBoxes(
      oc,
      toolBBoxes,
      PROXIMITY_MARGIN,
      scope
    );

    // 2. 二階段空間濾除：AABB -> 總包圍盒粗篩 -> 空間分群緊湊包圍盒精篩
    const activeIdx = new Set<number>();
    for (let i = 0; i < baseFaces.length; i++) {
      const fbb = computeAABB(oc, baseFaces[i], scope);
      if (!fbb || !boxesOverlap(fbb, combToolBB, PROXIMITY_MARGIN)) continue;
      if (!clusterBoxes.some((cb) => boxesOverlap(fbb, cb, PROXIMITY_MARGIN))) continue;

      const coarseDist = measureMinDistToShape(oc, baseFaces[i], combBoxShape, scope);
      if (coarseDist > PROXIMITY_MARGIN) continue;

      if (clusterBoxes.length > 1) {
        const fineDist = measureMinDistToShape(oc, baseFaces[i], clusterCompound, scope);
        if (fineDist > PROXIMITY_MARGIN) continue;
      }
      activeIdx.add(i);
    }

    if (activeIdx.size === 0 || activeIdx.size >= baseFaces.length * MAX_ACTIVE_FACE_RATIO) {
      return null;
    }

    // 3. 邊界環拓撲閉合守衛：若 active/passive 交界邊距工具分群包圍盒 <= PROXIMITY_MARGIN，
    //    將相鄰 passiveFace 提升為 activeFace，保證 passiveFaces 拓撲邊界絕不被切開
    const edgeToBaseFaces = new Map<number, Array<{ edge: TopoDS_Edge; faceIndices: number[] }>>();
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

          const ebb = computeAABB(oc, entry.edge, scope);
          if (!ebb || !boxesOverlap(ebb, combToolBB, PROXIMITY_MARGIN)) continue;
          const dEdge = measureMinDistToShape(oc, entry.edge, clusterCompound, scope);
          if (dEdge <= PROXIMITY_MARGIN) {
            for (const fi of entry.faceIndices) {
              if (!activeIdx.has(fi)) {
                activeIdx.add(fi);
                promoted = true;
              }
            }
          }
        }
      }
      if (activeIdx.size >= baseFaces.length * MAX_ACTIVE_FACE_RATIO) {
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

    // 5. 分類 activeFaces 裁切面片（僅保留不在任一 toolSolid 內之面片），同時收集 active 交界邊集合
    const toolClassifiers: BRepClass3d_SolidClassifier[] = toolSolids.map((s) =>
      scope.track(new oc.BRepClass3d_SolidClassifier_2!(s))
    );
    const keptActiveFaces: TopoDS_Face[] = [];
    const activeCutEdgeSet = new ShapeBucketSet();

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

        const pt = sampleInteriorPointOnFace(oc, pf, scope);
        if (!pt) return null;
        const pbb = computeAABB(oc, pf, scope);

        let insideAnyTool = false;
        for (let ti = 0; ti < toolSolids.length; ti++) {
          if (pbb && !boxesOverlap(pbb, toolBBoxes[ti], 0.05)) continue;
          toolClassifiers[ti].Perform(pt, 1e-5);
          const st = getEnumVal(toolClassifiers[ti].State());
          if (st === stateOn) {
            // 共面重疊情境安全回退標準布林運算
            return null;
          }
          if (st === stateIn) {
            insideAnyTool = true;
            break;
          }
        }
        if (!insideAnyTool) {
          keptActiveFaces.push(pf);
        }
      }
    }

    // 6. 收集工具體裁切面片，依非交界邊建立拓撲連通分量，每個連通分量僅呼叫 1 次母體分類器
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

    const baseClassifier = scope.track(new oc.BRepClass3d_SolidClassifier_2(baseSolid));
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
      for (const ci of compIndices) {
        const area = measureFaceArea(oc, toolPieces[ci], scope);
        if (area > bestArea) {
          bestArea = area;
          repIdx = ci;
        }
      }

      const pt = sampleInteriorPointOnFace(oc, toolPieces[repIdx], scope);
      if (!pt) return null;
      baseClassifier.Perform(pt, 1e-5);
      const st = getEnumVal(baseClassifier.State());
      if (st === stateOn) {
        return null;
      }
      if (st === stateOut) {
        for (const ci of compIndices) {
          keptToolFaces.push(toolPieces[ci]);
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

    scope.untrack(outSolid);
    return outSolid;
  } catch {
    return null;
  } finally {
    scope.dispose();
  }
}
