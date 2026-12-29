import { getOcctEnumToken } from '../../occtCompat';
/**
 * 自適應網格細分參數計算與歷史 Poly_Triangulation 安全回收
 * File: FreeWebCad/src/workers/cad/operations/tessellation/triangulationCleaner.ts
 */

import type { OpenCascadeInstance, TopoDS_Edge, TopoDS_Shape, TopoDS_Vertex } from '../../../../types/occ';
import type {
  TessellationQualityPreset,
} from '../../../../types/worker-rpc';
import { OCCTScope } from '../../OCCTScope';
import { cleanShapeTriangulation as cleanBRepTriangulation, getFaceTriangulation } from '../../occtCompat';

import {
  type CleanTriangulationResult,
  type AdaptiveTessellationParams,
  type SubShapeIndex,
  type SolidEdgeFaceAdjacency,
  HASH_UPPER_BOUND,
} from './subShapeIndexer';

export function shapeHasCachedTriangulation(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (
    typeof oc.TopExp_Explorer_2 !== 'function' ||
    typeof oc.TopLoc_Location_1 !== 'function' ||
    typeof oc.BRep_Tool?.Triangulation !== 'function'
  ) {
    return false;
  }
  const fExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  const loc = scope.track(new oc.TopLoc_Location_1());
  while (fExp.More()) {
    const faceShape = scope.track(fExp.Current());
    const face = scope.track(oc.TopoDS.Face_1(faceShape));
    const triHandle = scope.track(getFaceTriangulation(oc, face, loc));
    if (triHandle && !triHandle.IsNull()) {
      return true;
    }
    fExp.Next();
  }
  return false;
}

export function getShapeHash(shape: TopoDS_Shape): number {
  if (typeof shape.HashCode !== 'function') return 0;
  try {
    return shape.HashCode(HASH_UPPER_BOUND);
  } catch {
    return 0;
  }
}

/**
 * 1. 全域尺度自適應偏差計算：
 *    - 以 Bnd_Box_1 + BRepBndLib.Add(shape, bnd, false) 計算整體包圍盒對角線 D
 *    - 'QUALITY' 預設：coeff = 0.001, angDeflection = 0.35 rad (≈ 20°), lin ∈ [0.005, 2.0] mm
 *    - 'PREVIEW' 預設：coeff = 0.0025, angDeflection = 0.50 rad (≈ 28.6°), lin ∈ [0.02, 5.0] mm
 *    - 固定輸出 isRelative: false, inParallel: false
 */
export function computeAdaptiveTessellationParams(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  quality: TessellationQualityPreset = 'QUALITY',
  scope?: OCCTScope,
  overrides?: { linearDeflection?: number; angularDeflection?: number }
): AdaptiveTessellationParams {
  const isPreview = quality === 'PREVIEW';
  const coeff = isPreview ? 0.0025 : 0.001;
  const minLin = isPreview ? 0.02 : 0.005;
  const maxLin = isPreview ? 5.0 : 2.0;
  const defaultAng = isPreview ? 0.5 : 0.35;

  let diagonalLength = 100;
  if (
    shape &&
    !shape.IsNull() &&
    typeof oc.Bnd_Box_1 === 'function' &&
    typeof oc.BRepBndLib?.Add === 'function'
  ) {
    const localScope = scope ? null : new OCCTScope();
    const activeScope = scope ?? localScope!;
    try {
      const bnd = activeScope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(shape, bnd, false);
      if (!bnd.IsVoid()) {
        const cMin = activeScope.track(bnd.CornerMin());
        const cMax = activeScope.track(bnd.CornerMax());
        const d = Math.hypot(
          cMax.X() - cMin.X(),
          cMax.Y() - cMin.Y(),
          cMax.Z() - cMin.Z()
        );
        if (Number.isFinite(d) && d > 1e-6) {
          diagonalLength = d;
        }
      }
    } catch {
      diagonalLength = 100;
    } finally {
      localScope?.dispose();
    }
  }

  const rawLin = diagonalLength * coeff;
  const adaptiveLin = Math.min(maxLin, Math.max(minLin, rawLin));
  const linearDeflection =
    overrides?.linearDeflection !== undefined && overrides.linearDeflection > 0
      ? overrides.linearDeflection
      : adaptiveLin;
  const angularDeflection =
    overrides?.angularDeflection !== undefined && overrides.angularDeflection > 0
      ? overrides.angularDeflection
      : defaultAng;

  return {
    quality,
    diagonalLength,
    linearDeflection,
    angularDeflection,
    isRelative: false,
    inParallel: false,
  };
}

/**
 * 3. 安全卸載非活躍形體之 Poly_Triangulation（封裝 BRepTools.Clean）：
 *    - 先對 protectedShapes 逐一檢查 top-level 與子面之 IsPartner() 共享關係；
 *    - 只要任一受保護活躍實體（或其子面）與目標 shape 共用同一底層 TopoDS_TShape，
 *      立即略過清理並回傳 { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' }；
 *    - 確認無共享後呼叫 oc.BRepTools.Clean(shape) 釋放三角網格記憶體。
 */
export function cleanShapeTriangulation(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  protectedShapes: ReadonlyArray<TopoDS_Shape> = [],
  scope?: OCCTScope
): CleanTriangulationResult {
  void scope;
  if (!shape || shape.IsNull()) {
    return { cleaned: false, skippedReason: 'NULL_SHAPE' };
  }
  if (typeof oc.BRepTools?.Clean !== 'function') {
    return { cleaned: false, skippedReason: 'API_UNAVAILABLE' };
  }

  if (protectedShapes.length > 0 && typeof shape.IsPartner === 'function') {
    for (const p of protectedShapes) {
      if (p && !p.IsNull() && shape.IsPartner(p)) {
        return { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' };
      }
    }

    if (typeof oc.TopExp_Explorer_2 === 'function' && oc.TopAbs_ShapeEnum) {
      const localScope = new OCCTScope();
      try {
        const protectedBuckets = new Map<number, TopoDS_Shape[]>();
        for (const p of protectedShapes) {
          if (!p || p.IsNull()) continue;
          const pExp = localScope.track(
            new oc.TopExp_Explorer_2(
              p,
              oc.TopAbs_ShapeEnum.TopAbs_FACE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (pExp.More()) {
            const pFace = localScope.track(pExp.Current());
            const h = getShapeHash(pFace);
            const bucket = protectedBuckets.get(h);
            if (bucket) {
              bucket.push(pFace);
            } else {
              protectedBuckets.set(h, [pFace]);
            }
            pExp.Next();
          }
        }

        if (protectedBuckets.size > 0) {
          const sExp = localScope.track(
            new oc.TopExp_Explorer_2(
              shape,
              oc.TopAbs_ShapeEnum.TopAbs_FACE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (sExp.More()) {
            const sFace = localScope.track(sExp.Current());
            const h = getShapeHash(sFace);
            const bucket = protectedBuckets.get(h);
            if (bucket) {
              for (const pFace of bucket) {
                if (typeof sFace.IsPartner === 'function' && sFace.IsPartner(pFace)) {
                  return { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' };
                }
              }
            } else {
              // 若目標或保護實體之 HashCode 不可用，降級於 bucket 0 比對
              const fallbackBucket = protectedBuckets.get(0);
              if (fallbackBucket && h === 0) {
                for (const pFace of fallbackBucket) {
                  if (typeof sFace.IsPartner === 'function' && sFace.IsPartner(pFace)) {
                    return { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' };
                  }
                }
              }
            }
            sExp.Next();
          }
        }
      } finally {
        localScope.dispose();
      }
    }
  }

  cleanBRepTriangulation(oc, shape, true);
  return { cleaned: true };
}

/**
 * 若形體已掛載 Poly_Triangulation，回傳 copyMesh=false 之潔淨副本供預覽或幾何運算使用，
 * 確保快取之多邊形網格不干擾 B-Rep 重建，且不原地更改 shapeRegistry 快取形體。
 */
export function cloneShapeWithoutTriangulation(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape {
  if (
    !shape ||
    shape.IsNull() ||
    typeof oc.BRepBuilderAPI_Copy_2 !== 'function' ||
    !shapeHasCachedTriangulation(oc, shape, scope)
  ) {
    return shape;
  }
  const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
  if (copier.IsDone()) {
    const copied = scope.track(copier.Shape());
    if (copied && !copied.IsNull()) {
      return copied;
    }
  }
  return shape;
}

export interface FaceSpanMetrics {
  diag: number;
  minPositiveSpan: number;
}

/**
 * 計算單面之拓撲迴圈 (Wire) 數量，供內環（貫穿孔洞）保護檢查使用。
 */
export function countFaceWires(
  oc: OpenCascadeInstance,
  face: TopoDS_Shape,
  _scope?: OCCTScope
): number {
  if (
    !face ||
    face.IsNull() ||
    typeof oc.TopExp_Explorer_2 !== 'function' ||
    oc.TopAbs_ShapeEnum?.TopAbs_WIRE === undefined
  ) {
    return 0;
  }
  const localScope = new OCCTScope();
  try {
    const wExp = localScope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_WIRE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    const seen: TopoDS_Shape[] = [];
    while (wExp.More()) {
      const w = wExp.Current();
      const dup = seen.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(w) : s === w));
      if (!dup) {
        localScope.track(w);
        seen.push(w);
      } else {
        w.delete?.();
      }
      wExp.Next();
    }
    return seen.length;
  } catch {
    return 0;
  } finally {
    localScope.dispose();
  }
}

/**
 * 計算單面局部包圍盒對角線與最小正跨距／最短邊長，供狹長面 (sliver/narrow face) 細分保護使用。
 */
export function computeFaceSpanMetrics(
  oc: OpenCascadeInstance,
  face: TopoDS_Shape
): FaceSpanMetrics {
  const fallback: FaceSpanMetrics = { diag: 0, minPositiveSpan: 0 };
  if (!face || face.IsNull()) return fallback;

  const localScope = new OCCTScope();
  try {
    let diag = 0;
    let minAxis = Infinity;

    if (typeof oc.Bnd_Box_1 === 'function' && typeof oc.BRepBndLib?.Add === 'function') {
      const bnd = localScope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(face, bnd, false);
      if (!bnd.IsVoid()) {
        const cMin = localScope.track(bnd.CornerMin());
        const cMax = localScope.track(bnd.CornerMax());
        const dx = Math.abs(cMax.X() - cMin.X());
        const dy = Math.abs(cMax.Y() - cMin.Y());
        const dz = Math.abs(cMax.Z() - cMin.Z());
        diag = Math.hypot(dx, dy, dz);
        for (const span of [dx, dy, dz]) {
          if (span > 1e-6 && span < minAxis) {
            minAxis = span;
          }
        }
      }
    }

    let minEdgeLen = Infinity;
    if (
      typeof oc.TopExp_Explorer_2 === 'function' &&
      oc.TopAbs_ShapeEnum?.TopAbs_EDGE !== undefined &&
      typeof oc.BRepGProp?.LinearProperties === 'function' &&
      typeof oc.GProp_GProps_1 === 'function'
    ) {
      const hasDegen = typeof oc.BRep_Tool?.Degenerated === 'function';
      const eExp = localScope.track(
        new oc.TopExp_Explorer_2(
          face,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (eExp.More()) {
        const eCur = eExp.Current();
        const edge = oc.TopoDS.Edge_1(eCur);
        const isDegen = hasDegen ? Boolean(oc.BRep_Tool.Degenerated!(edge)) : false;
        if (!isDegen) {
          const edgePropScope = new OCCTScope();
          try {
            const gp = edgePropScope.track(new oc.GProp_GProps_1());
            oc.BRepGProp.LinearProperties(edge, gp, false, false);
            const len = gp.Mass();
            if (Number.isFinite(len) && len > 1e-6 && len < minEdgeLen) {
              minEdgeLen = len;
            }
          } finally {
            edgePropScope.dispose();
          }
        }
        edge.delete?.();
        eCur.delete?.();
        eExp.Next();
      }
    }

    const minPositiveSpan = Math.min(minAxis, minEdgeLen);
    return {
      diag: Number.isFinite(diag) ? diag : 0,
      minPositiveSpan: Number.isFinite(minPositiveSpan) ? minPositiveSpan : 0,
    };
  } catch {
    return fallback;
  } finally {
    localScope.dispose();
  }
}

export interface FaceMeshData {
  faceIndex: number;
  solidGroup: number;
  ownerSolidIdx: number;
  positions: number[];
  normals: number[];
  triangles: number[];
  uvs: number[];
  wasRecovered: boolean;
}

interface BoundaryHalfEdge {
  a: number;
  b: number;
  opp: number;
  triIdx: number;
}

interface Point3Tuple {
  x: number;
  y: number;
  z: number;
}

interface EdgeCurveInfo {
  edgeIndex: number;
  uFirst: number;
  uLast: number;
  isLine: boolean;
  isClosedEdge: boolean;
  edgeTol: number;
  startPnt: Point3Tuple;
  endPnt: Point3Tuple;
  sampleUs: number[];
  samplePts: Point3Tuple[];
}

interface FaceEdgeChain {
  faceIndex: number;
  edgeIndex: number;
  wasRecovered: boolean;
  /** Ordered local vertex indices from uFirst -> uLast (length >= 2) */
  verts: number[];
  /** Corresponding monotonically non-decreasing parameters on edge curve */
  us: number[];
  /** True if the face's directed boundary half-edges ran opposite to uFirst -> uLast */
  reversed: boolean;
}

function heKey(a: number, b: number): string {
  return `${a}:${b}`;
}

function quantizeCoordKey(x: number, y: number, z: number): string {
  return `${Math.fround(x)},${Math.fround(y)},${Math.fround(z)}`;
}

function distSq3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  const dz = az - bz;
  return dx * dx + dy * dy + dz * dz;
}

function extractBoundaryHalfEdges(faceMesh: FaceMeshData): {
  boundaryList: BoundaryHalfEdge[];
  boundaryMap: Map<string, BoundaryHalfEdge>;
} {
  const tris = faceMesh.triangles;
  const pos = faceMesh.positions;
  const edgeCounts = new Map<string, number>();
  const edgeOwner = new Map<string, BoundaryHalfEdge>();
  const nbTris = Math.floor(tris.length / 3);

  for (let t = 0; t < nbTris; t++) {
    const i0 = tris[t * 3];
    const i1 = tris[t * 3 + 1];
    const i2 = tris[t * 3 + 2];
    const pairs: Array<[number, number, number]> = [
      [i0, i1, i2],
      [i1, i2, i0],
      [i2, i0, i1],
    ];
    for (const [a, b, opp] of pairs) {
      if (a === b) continue;
      const k = heKey(a, b);
      edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
      if (!edgeOwner.has(k)) {
        edgeOwner.set(k, { a, b, opp, triIdx: t });
      }
    }
  }

  const boundaryList: BoundaryHalfEdge[] = [];
  const boundaryMap = new Map<string, BoundaryHalfEdge>();

  for (const [k, count] of edgeCounts) {
    const entry = edgeOwner.get(k);
    if (!entry) continue;
    const revCount = edgeCounts.get(heKey(entry.b, entry.a)) ?? 0;
    if (count > revCount) {
      const lenSq = distSq3(
        pos[entry.a * 3],
        pos[entry.a * 3 + 1],
        pos[entry.a * 3 + 2],
        pos[entry.b * 3],
        pos[entry.b * 3 + 1],
        pos[entry.b * 3 + 2]
      );
      // 略過退化零長邊（如圓錐頂點極點）
      if (lenSq > 1e-24) {
        boundaryList.push(entry);
        boundaryMap.set(k, entry);
      }
    }
  }

  return { boundaryList, boundaryMap };
}

function hasUnmatchedBoundaryHalfEdges(
  faces: FaceMeshData[],
  boundaryByFace: Map<number, BoundaryHalfEdge[]>
): boolean {
  const directedCounts = new Map<string, { revKey: string; count: number }>();

  for (const f of faces) {
    const bhList = boundaryByFace.get(f.faceIndex);
    if (!bhList) continue;
    const pos = f.positions;
    for (const bh of bhList) {
      const ka = quantizeCoordKey(pos[bh.a * 3], pos[bh.a * 3 + 1], pos[bh.a * 3 + 2]);
      const kb = quantizeCoordKey(pos[bh.b * 3], pos[bh.b * 3 + 1], pos[bh.b * 3 + 2]);
      if (ka === kb) continue;
      const fwdKey = `${ka}|${kb}`;
      const existing = directedCounts.get(fwdKey);
      if (existing) {
        existing.count++;
      } else {
        directedCounts.set(fwdKey, { revKey: `${kb}|${ka}`, count: 1 });
      }
    }
  }

  for (const entry of directedCounts.values()) {
    const rev = directedCounts.get(entry.revKey);
    if (!rev || rev.count !== entry.count) {
      return true;
    }
  }
  return false;
}

function sampleEdgeCurve(
  oc: OpenCascadeInstance,
  edgeShape: TopoDS_Shape,
  edgeIndex: number
): EdgeCurveInfo | null {
  if (typeof oc.BRepAdaptor_Curve_2 !== 'function') return null;

  const edgeScope = new OCCTScope();
  try {
    const edge: TopoDS_Edge = edgeScope.track(oc.TopoDS.Edge_1(edgeShape));
    const curve = edgeScope.track(new oc.BRepAdaptor_Curve_2(edge));
    const uFirst = curve.FirstParameter();
    const uLast = curve.LastParameter();
    if (!Number.isFinite(uFirst) || !Number.isFinite(uLast) || uLast - uFirst <= 1e-12) {
      return null;
    }

    const lineTypeVal = getOcctEnumToken(oc.GeomAbs_CurveType?.GeomAbs_Line);
    const isLine = lineTypeVal !== undefined && getOcctEnumToken(curve.GetType()) === lineTypeVal;

    const bToolAny = oc.BRep_Tool as unknown as {
      Tolerance_2?: (e: TopoDS_Edge) => number;
    };
    let edgeTol = 1e-5;
    if (typeof bToolAny?.Tolerance_2 === 'function') {
      try {
        const t = bToolAny.Tolerance_2(edge);
        if (Number.isFinite(t) && t > 0) edgeTol = t;
      } catch {
        edgeTol = 1e-5;
      }
    }

    const steps = isLine ? 1 : 32;
    const sampleUs: number[] = new Array<number>(steps + 1);
    const samplePts: Point3Tuple[] = new Array<Point3Tuple>(steps + 1);

    for (let k = 0; k <= steps; k++) {
      const u = uFirst + ((uLast - uFirst) * k) / steps;
      const p = curve.Value(u);
      sampleUs[k] = u;
      samplePts[k] = { x: p.X(), y: p.Y(), z: p.Z() };
      p.delete();
    }

    // 讀取拓撲端點頂點精確座標（確保匯聚於同一角點的多條邊鎖定完全相同的頂點座標）
    let startPnt: Point3Tuple = { ...samplePts[0] };
    let endPnt: Point3Tuple = { ...samplePts[steps] };
    const endSnapTol = Math.max(edgeTol * 8, 1e-3);
    const endSnapTolSq = endSnapTol * endSnapTol;

    if (
      typeof oc.TopExp_Explorer_2 === 'function' &&
      oc.TopAbs_ShapeEnum?.TopAbs_VERTEX !== undefined &&
      typeof oc.BRep_Tool?.Pnt === 'function'
    ) {
      const vExp = edgeScope.track(
        new oc.TopExp_Explorer_2(
          edge,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      const vertPts: Point3Tuple[] = [];
      while (vExp.More()) {
        const vCur = vExp.Current();
        const vert: TopoDS_Vertex = oc.TopoDS.Vertex_1(vCur);
        const vp = oc.BRep_Tool.Pnt(vert);
        vertPts.push({ x: vp.X(), y: vp.Y(), z: vp.Z() });
        vp.delete();
        vert.delete?.();
        vCur.delete?.();
        vExp.Next();
      }
      let bestStartSq = endSnapTolSq;
      let bestEndSq = endSnapTolSq;
      for (const vp of vertPts) {
        const dStart = distSq3(vp.x, vp.y, vp.z, samplePts[0].x, samplePts[0].y, samplePts[0].z);
        if (dStart < bestStartSq) {
          bestStartSq = dStart;
          startPnt = vp;
        }
        const dEnd = distSq3(vp.x, vp.y, vp.z, samplePts[steps].x, samplePts[steps].y, samplePts[steps].z);
        if (dEnd < bestEndSq) {
          bestEndSq = dEnd;
          endPnt = vp;
        }
      }
    }

    const closeDistSq = distSq3(startPnt.x, startPnt.y, startPnt.z, endPnt.x, endPnt.y, endPnt.z);
    const isClosedEdge = closeDistSq <= Math.pow(Math.max(1e-5, edgeTol * 4), 2);

    return {
      edgeIndex,
      uFirst,
      uLast,
      isLine,
      isClosedEdge,
      edgeTol,
      startPnt,
      endPnt,
      sampleUs,
      samplePts,
    };
  } catch {
    return null;
  } finally {
    edgeScope.dispose();
  }
}

function projectPointToEdgePolyline(
  px: number,
  py: number,
  pz: number,
  edge: EdgeCurveInfo,
  skipBoundaryTie = false
): { u: number; dist: number; tx: number; ty: number; tz: number } {
  const pts = edge.samplePts;
  const us = edge.sampleUs;
  let bestDistSq = Infinity;
  let bestU = us[0];
  let bestTx = 1;
  let bestTy = 0;
  let bestTz = 0;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const abx = b.x - a.x;
    const aby = b.y - a.y;
    const abz = b.z - a.z;
    const abLenSq = abx * abx + aby * aby + abz * abz;
    let t = 0;
    if (abLenSq > 1e-24) {
      t = ((px - a.x) * abx + (py - a.y) * aby + (pz - a.z) * abz) / abLenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    if (skipBoundaryTie && edge.isClosedEdge) {
      if (i === 0 && t < 1e-6) continue;
      if (i === pts.length - 2 && t > 1 - 1e-6) continue;
    }
    const qx = a.x + t * abx;
    const qy = a.y + t * aby;
    const qz = a.z + t * abz;
    const dSq = distSq3(px, py, pz, qx, qy, qz);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestU = us[i] + t * (us[i + 1] - us[i]);
      const abLen = Math.sqrt(abLenSq);
      if (abLen > 1e-12) {
        bestTx = abx / abLen;
        bestTy = aby / abLen;
        bestTz = abz / abLen;
      }
    }
  }

  return {
    u: bestU,
    dist: Math.sqrt(bestDistSq),
    tx: bestTx,
    ty: bestTy,
    tz: bestTz,
  };
}

function traceFaceEdgeChains(
  faceMesh: FaceMeshData,
  halfEdges: BoundaryHalfEdge[],
  edgeInfo: EdgeCurveInfo
): FaceEdgeChain[] {
  if (halfEdges.length === 0) return [];

  const outgoing = new Map<number, BoundaryHalfEdge[]>();
  const inCount = new Map<number, number>();
  for (const bh of halfEdges) {
    const list = outgoing.get(bh.a);
    if (list) list.push(bh);
    else outgoing.set(bh.a, [bh]);
    inCount.set(bh.b, (inCount.get(bh.b) ?? 0) + 1);
  }

  const visited = new Set<BoundaryHalfEdge>();
  const rawVertexChains: number[][] = [];

  // 1. 優先從非封閉鏈起點 (inDegree === 0) 追蹤開放路徑（可天然分離週期面 u=0 與 u=2π 雙側接縫鏈）
  for (const bh of halfEdges) {
    if (visited.has(bh)) continue;
    if ((inCount.get(bh.a) ?? 0) === 0) {
      const verts: number[] = [bh.a];
      let curr: BoundaryHalfEdge | undefined = bh;
      while (curr && !visited.has(curr)) {
        visited.add(curr);
        verts.push(curr.b);
        const nextList: BoundaryHalfEdge[] | undefined = outgoing.get(curr.b);
        curr = nextList?.find((cand) => !visited.has(cand));
      }
      if (verts.length >= 2) rawVertexChains.push(verts);
    }
  }

  // 2. 追蹤剩餘封閉迴圈（如完整圓形孔緣）
  for (const bh of halfEdges) {
    if (visited.has(bh)) continue;
    const cycleEdges: BoundaryHalfEdge[] = [];
    let curr: BoundaryHalfEdge | undefined = bh;
    while (curr && !visited.has(curr)) {
      visited.add(curr);
      cycleEdges.push(curr);
      const nextList: BoundaryHalfEdge[] | undefined = outgoing.get(curr.b);
      curr = nextList?.find((cand) => !visited.has(cand));
    }
    if (cycleEdges.length > 0) {
      // 若為閉環，將起點旋轉至最接近 edgeInfo.startPnt 的頂點
      const pos = faceMesh.positions;
      let startIdx = 0;
      if (cycleEdges[0].a === cycleEdges[cycleEdges.length - 1].b) {
        let bestSq = Infinity;
        for (let i = 0; i < cycleEdges.length; i++) {
          const vi = cycleEdges[i].a;
          const dSq = distSq3(
            pos[vi * 3],
            pos[vi * 3 + 1],
            pos[vi * 3 + 2],
            edgeInfo.startPnt.x,
            edgeInfo.startPnt.y,
            edgeInfo.startPnt.z
          );
          if (dSq < bestSq) {
            bestSq = dSq;
            startIdx = i;
          }
        }
      }
      const verts: number[] = [];
      for (let i = 0; i < cycleEdges.length; i++) {
        verts.push(cycleEdges[(startIdx + i) % cycleEdges.length].a);
      }
      verts.push(cycleEdges[(startIdx + cycleEdges.length - 1) % cycleEdges.length].b);
      if (verts.length >= 2) rawVertexChains.push(verts);
    }
  }

  const pos = faceMesh.positions;
  const chains: FaceEdgeChain[] = [];

  for (const rawVerts of rawVertexChains) {
    const m = rawVerts.length;
    const us: number[] = new Array<number>(m);

    if (edgeInfo.isClosedEdge && m >= 3) {
      // 封閉曲線：內部點避開 0/2π 接縫奇異點進行投影
      for (let i = 1; i < m - 1; i++) {
        const vi = rawVerts[i];
        us[i] = projectPointToEdgePolyline(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2], edgeInfo, true).u;
      }
      let increasing = true;
      if (m >= 4) {
        increasing = us[1] <= us[m - 2];
      } else {
        // m === 3: 比對首段向量與起點切線方向
        const v0 = rawVerts[0];
        const v1 = rawVerts[1];
        const t0 = {
          x: edgeInfo.samplePts[1].x - edgeInfo.samplePts[0].x,
          y: edgeInfo.samplePts[1].y - edgeInfo.samplePts[0].y,
          z: edgeInfo.samplePts[1].z - edgeInfo.samplePts[0].z,
        };
        const d0x = pos[v1 * 3] - pos[v0 * 3];
        const d0y = pos[v1 * 3 + 1] - pos[v0 * 3 + 1];
        const d0z = pos[v1 * 3 + 2] - pos[v0 * 3 + 2];
        increasing = d0x * t0.x + d0y * t0.y + d0z * t0.z >= 0;
      }
      if (increasing) {
        us[0] = edgeInfo.uFirst;
        us[m - 1] = edgeInfo.uLast;
      } else {
        us[0] = edgeInfo.uLast;
        us[m - 1] = edgeInfo.uFirst;
      }
    } else {
      for (let i = 0; i < m; i++) {
        const vi = rawVerts[i];
        us[i] = projectPointToEdgePolyline(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2], edgeInfo, false).u;
      }
    }

    const reversed = us[0] > us[m - 1];
    const orderedVerts = reversed ? [...rawVerts].reverse() : [...rawVerts];
    const orderedUs = reversed ? [...us].reverse() : [...us];

    // 嚴格確保單調非遞減（消弭曲線數值微小抖動）
    orderedUs[0] = Math.max(edgeInfo.uFirst, Math.min(edgeInfo.uLast, orderedUs[0]));
    for (let i = 1; i < orderedUs.length; i++) {
      orderedUs[i] = Math.max(orderedUs[i - 1], Math.min(edgeInfo.uLast, orderedUs[i]));
    }

    chains.push({
      faceIndex: faceMesh.faceIndex,
      edgeIndex: edgeInfo.edgeIndex,
      wasRecovered: faceMesh.wasRecovered,
      verts: orderedVerts,
      us: orderedUs,
      reversed,
    });
  }

  return chains;
}

function chainsAlreadyMatchExactly(chains: FaceEdgeChain[], faceMeshes: FaceMeshData[]): boolean {
  if (chains.length < 2) return true;
  const ref = chains[0];
  const refPos = faceMeshes[ref.faceIndex].positions;
  const len = ref.verts.length;

  for (let c = 1; c < chains.length; c++) {
    const ch = chains[c];
    if (ch.verts.length !== len) return false;
    const chPos = faceMeshes[ch.faceIndex].positions;
    for (let i = 0; i < len; i++) {
      const va = ref.verts[i] * 3;
      const vb = ch.verts[i] * 3;
      if (
        Math.fround(refPos[va]) !== Math.fround(chPos[vb]) ||
        Math.fround(refPos[va + 1]) !== Math.fround(chPos[vb + 1]) ||
        Math.fround(refPos[va + 2]) !== Math.fround(chPos[vb + 2])
      ) {
        return false;
      }
    }
  }
  return true;
}

function buildUnifiedEdgeSamples(
  oc: OpenCascadeInstance,
  edgeShape: TopoDS_Shape,
  edgeInfo: EdgeCurveInfo,
  chains: FaceEdgeChain[],
  faceMeshes: FaceMeshData[],
  effectiveLinDeflection: number
): { us: number[]; pts: Point3Tuple[]; epsU: number } {
  const paramSpan = edgeInfo.uLast - edgeInfo.uFirst;
  let minSegDU = Infinity;
  for (const ch of chains) {
    for (let i = 0; i < ch.us.length - 1; i++) {
      const du = ch.us[i + 1] - ch.us[i];
      if (du > 1e-11 && du < minSegDU) {
        minSegDU = du;
      }
    }
  }
  const epsU = Math.max(
    1e-11,
    Math.min(paramSpan * 1e-5, Number.isFinite(minSegDU) ? minSegDU * 0.25 : paramSpan * 1e-5)
  );

  interface SampleCandidate {
    u: number;
    pt: Point3Tuple;
    priority: number;
  }
  const rawSamples: SampleCandidate[] = [];

  for (const ch of chains) {
    const pos = faceMeshes[ch.faceIndex].positions;
    const priority = ch.wasRecovered ? 1 : 2;
    for (let i = 0; i < ch.verts.length; i++) {
      const vi = ch.verts[i] * 3;
      rawSamples.push({
        u: ch.us[i],
        pt: { x: pos[vi], y: pos[vi + 1], z: pos[vi + 2] },
        priority,
      });
    }
  }

  rawSamples.sort((a, b) => a.u - b.u);

  const mergedUs: number[] = [];
  const mergedPts: Point3Tuple[] = [];
  const mergedPriority: number[] = [];

  for (const s of rawSamples) {
    const lastIdx = mergedUs.length - 1;
    if (lastIdx >= 0 && Math.abs(s.u - mergedUs[lastIdx]) <= epsU) {
      if (s.priority > mergedPriority[lastIdx]) {
        mergedPts[lastIdx] = s.pt;
        mergedPriority[lastIdx] = s.priority;
      }
    } else {
      mergedUs.push(s.u);
      mergedPts.push(s.pt);
      mergedPriority.push(s.priority);
    }
  }

  // 將首尾端點鎖定於精確 B-Rep 拓撲頂點座標（在合理容差內）
  const anchorTolSq = Math.pow(Math.max(edgeInfo.edgeTol * 8, effectiveLinDeflection * 2, 1e-3), 2);
  if (mergedPts.length > 0) {
    if (
      Math.abs(mergedUs[0] - edgeInfo.uFirst) <= epsU * 4 &&
      distSq3(
        mergedPts[0].x,
        mergedPts[0].y,
        mergedPts[0].z,
        edgeInfo.startPnt.x,
        edgeInfo.startPnt.y,
        edgeInfo.startPnt.z
      ) <= anchorTolSq
    ) {
      mergedUs[0] = edgeInfo.uFirst;
      mergedPts[0] = { ...edgeInfo.startPnt };
    }
    const lastIdx = mergedPts.length - 1;
    if (
      Math.abs(mergedUs[lastIdx] - edgeInfo.uLast) <= epsU * 4 &&
      distSq3(
        mergedPts[lastIdx].x,
        mergedPts[lastIdx].y,
        mergedPts[lastIdx].z,
        edgeInfo.endPnt.x,
        edgeInfo.endPnt.y,
        edgeInfo.endPnt.z
      ) <= anchorTolSq
    ) {
      mergedUs[lastIdx] = edgeInfo.uLast;
      mergedPts[lastIdx] = { ...edgeInfo.endPnt };
    }
  }

  // 若為曲線邊且部分取樣僅來自復原面，視需要用精確 BRepAdaptor_Curve_2 校準至幾何曲線上
  const needsCurveRefine =
    !edgeInfo.isLine &&
    typeof oc.BRepAdaptor_Curve_2 === 'function' &&
    mergedPriority.some((p) => p < 2);
  if (needsCurveRefine) {
    const refineScope = new OCCTScope();
    try {
      const edge: TopoDS_Edge = refineScope.track(oc.TopoDS.Edge_1(edgeShape));
      const curve = refineScope.track(new oc.BRepAdaptor_Curve_2(edge));
      for (let i = 1; i < mergedUs.length - 1; i++) {
        if (mergedPriority[i] < 2) {
          const p = curve.Value(mergedUs[i]);
          const cx = p.X();
          const cy = p.Y();
          const cz = p.Z();
          p.delete();
          if (distSq3(mergedPts[i].x, mergedPts[i].y, mergedPts[i].z, cx, cy, cz) <= anchorTolSq) {
            mergedPts[i] = { x: cx, y: cy, z: cz };
          }
        }
      }
    } catch {
      // 保留現有高優先級取樣點
    } finally {
      refineScope.dispose();
    }
  }

  return { us: mergedUs, pts: mergedPts, epsU };
}

function alignChainWithConformingSubdivision(
  faceMesh: FaceMeshData,
  boundaryMap: Map<string, BoundaryHalfEdge>,
  chain: FaceEdgeChain,
  unifiedUs: number[],
  unifiedPts: Point3Tuple[],
  epsU: number
): void {
  const pos = faceMesh.positions;
  const norms = faceMesh.normals;
  const tris = faceMesh.triangles;
  const uvs = faceMesh.uvs;
  const hasUV = uvs.length > 0;

  // 1. 依參數匹配對應統一節點並精確對齊現有頂點座標（不動法線，保留銳角稜線著色）
  const matchedUnifiedIdx: number[] = new Array<number>(chain.verts.length);
  let uCursor = 0;

  for (let i = 0; i < chain.verts.length; i++) {
    const targetU = chain.us[i];
    while (uCursor + 1 < unifiedUs.length && Math.abs(unifiedUs[uCursor + 1] - targetU) <= Math.abs(unifiedUs[uCursor] - targetU)) {
      uCursor++;
    }
    matchedUnifiedIdx[i] = uCursor;
    const vi = chain.verts[i];
    const p = unifiedPts[uCursor];
    pos[vi * 3] = p.x;
    pos[vi * 3 + 1] = p.y;
    pos[vi * 3 + 2] = p.z;
  }

  // 2. 若共邊區段存在更細緻的相鄰面中間取樣點，對本面邊界三角形執行共形扇形細分以消除 T-junction
  for (let i = 0; i < chain.verts.length - 1; i++) {
    const uIdxStart = matchedUnifiedIdx[i];
    const uIdxEnd = matchedUnifiedIdx[i + 1];
    if (uIdxEnd <= uIdxStart + 1) continue;

    const uA = chain.us[i];
    const uB = chain.us[i + 1];
    const vStart = chain.verts[i];
    const vEnd = chain.verts[i + 1];

    // 找出嚴格落於區段內且不與端點幾何重複之中間點索引
    const midIndices: number[] = [];
    for (let k = uIdxStart + 1; k < uIdxEnd; k++) {
      if (unifiedUs[k] <= uA + epsU || unifiedUs[k] >= uB - epsU) continue;
      const pk = unifiedPts[k];
      if (
        distSq3(pk.x, pk.y, pk.z, pos[vStart * 3], pos[vStart * 3 + 1], pos[vStart * 3 + 2]) < 1e-18 ||
        distSq3(pk.x, pk.y, pk.z, pos[vEnd * 3], pos[vEnd * 3 + 1], pos[vEnd * 3 + 2]) < 1e-18
      ) {
        continue;
      }
      midIndices.push(k);
    }
    if (midIndices.length === 0) continue;

    // 依照三角形原始半邊方向 (a -> b) 排列插入點
    const a = chain.reversed ? vEnd : vStart;
    const b = chain.reversed ? vStart : vEnd;
    const orderedMids = chain.reversed ? [...midIndices].reverse() : midIndices;
    const uDirStart = chain.reversed ? uB : uA;
    const uDirSpan = (chain.reversed ? uA : uB) - uDirStart;

    const he = boundaryMap.get(heKey(a, b));
    if (!he) continue;

    const opp = he.opp;
    const triIdx = he.triIdx;
    boundaryMap.delete(heKey(a, b));

    const nax = norms[a * 3];
    const nay = norms[a * 3 + 1];
    const naz = norms[a * 3 + 2];
    const nbx = norms[b * 3];
    const nby = norms[b * 3 + 1];
    const nbz = norms[b * 3 + 2];

    const newVertIds: number[] = new Array<number>(orderedMids.length);
    for (let m = 0; m < orderedMids.length; m++) {
      const uIdx = orderedMids[m];
      const pt = unifiedPts[uIdx];
      const t = Math.abs(uDirSpan) > 1e-12 ? Math.max(0, Math.min(1, (unifiedUs[uIdx] - uDirStart) / uDirSpan)) : 0.5;

      const newV = pos.length / 3;
      pos.push(pt.x, pt.y, pt.z);

      let nx = nax + t * (nbx - nax);
      let ny = nay + t * (nby - nay);
      let nz = naz + t * (nbz - naz);
      const nLen = Math.hypot(nx, ny, nz);
      if (nLen > 1e-9) {
        nx /= nLen;
        ny /= nLen;
        nz /= nLen;
      } else {
        nx = nax;
        ny = nay;
        nz = naz;
      }
      norms.push(nx, ny, nz);

      if (hasUV) {
        const ua = uvs[a * 2];
        const va = uvs[a * 2 + 1];
        const ub = uvs[b * 2];
        const vb = uvs[b * 2 + 1];
        uvs.push(ua + t * (ub - ua), va + t * (vb - va));
      }

      newVertIds[m] = newV;
    }

    // 就地覆寫 triIdx 為 (a, w0, opp)，並依序附加 (w0, w1, opp) ... (w_{r-1}, b, opp)
    const firstW = newVertIds[0];
    const lastW = newVertIds[newVertIds.length - 1];

    tris[triIdx * 3] = a;
    tris[triIdx * 3 + 1] = firstW;
    tris[triIdx * 3 + 2] = opp;
    boundaryMap.set(heKey(a, firstW), { a, b: firstW, opp, triIdx });

    let lastTriIdx = triIdx;
    for (let m = 0; m < newVertIds.length - 1; m++) {
      const w0 = newVertIds[m];
      const w1 = newVertIds[m + 1];
      const addedTriIdx = tris.length / 3;
      tris.push(w0, w1, opp);
      boundaryMap.set(heKey(w0, w1), { a: w0, b: w1, opp, triIdx: addedTriIdx });
      lastTriIdx = addedTriIdx;
    }

    const tailTriIdx = tris.length / 3;
    tris.push(lastW, b, opp);
    boundaryMap.set(heKey(lastW, b), { a: lastW, b, opp, triIdx: tailTriIdx });
    lastTriIdx = tailTriIdx;

    // 同步維護同一三角形其餘兩條潛在邊界半邊之映射，確保連續多邊細分不互相錯位
    const oppToA = boundaryMap.get(heKey(opp, a));
    if (oppToA && oppToA.triIdx === triIdx) {
      oppToA.opp = firstW;
    }
    const bToOpp = boundaryMap.get(heKey(b, opp));
    if (bToOpp && bToOpp.triIdx === triIdx) {
      bToOpp.triIdx = lastTriIdx;
      bToOpp.opp = lastW;
    }
  }
}

/**
 * S6A-1 核心管線：按「實體 (Solid/Shell)」與「拓撲邊 (Edge)」對齊相鄰面共邊取樣點與座標：
 * - 嚴格實體隔離：不同 Solid 與薄壁兩側絕不以全域距離公差合併焊接；
 * - 銳角保護：僅統一位置座標與沿邊取樣，完全保留各面獨立解析／平滑法向；
 * - 保護週期接縫邊 (Cylinder/Cone/Torus)、內環孔洞與狹長面；
 * - 潔淨水密實體走零配置快速檢查跳過，確保 30,000 次壓測零洩漏與高效能。
 */
export function alignSharedEdgesAcrossFaces(
  oc: OpenCascadeInstance,
  subIndex: SubShapeIndex,
  adjacency: SolidEdgeFaceAdjacency | null,
  faceMeshes: FaceMeshData[],
  effectiveLinDeflection: number
): void {
  if (!adjacency || faceMeshes.length === 0 || adjacency.sharedEdges.length === 0) {
    return;
  }

  const facesBySolid = new Map<number, FaceMeshData[]>();
  for (const fm of faceMeshes) {
    if (fm.triangles.length === 0) continue;
    const list = facesBySolid.get(fm.solidGroup);
    if (list) list.push(fm);
    else facesBySolid.set(fm.solidGroup, [fm]);
  }

  const sharedBySolid = new Map<number, typeof adjacency.sharedEdges>();
  for (const sg of adjacency.sharedEdges) {
    const list = sharedBySolid.get(sg.solidGroup);
    if (list) list.push(sg);
    else sharedBySolid.set(sg.solidGroup, [sg]);
  }

  for (const [solidGroup, facesInSolid] of facesBySolid) {
    const sharedGroups = sharedBySolid.get(solidGroup);
    if (!sharedGroups || sharedGroups.length === 0) continue;

    const boundaryListByFace = new Map<number, BoundaryHalfEdge[]>();
    const boundaryMapByFace = new Map<number, Map<string, BoundaryHalfEdge>>();

    for (const fm of facesInSolid) {
      const { boundaryList, boundaryMap } = extractBoundaryHalfEdges(fm);
      boundaryListByFace.set(fm.faceIndex, boundaryList);
      boundaryMapByFace.set(fm.faceIndex, boundaryMap);
    }

    const anyRecovered = facesInSolid.some((fm) => fm.wasRecovered);
    if (!anyRecovered && !hasUnmatchedBoundaryHalfEdges(facesInSolid, boundaryListByFace)) {
      continue;
    }

    // 1. 僅對此實體內涉及共邊／接縫邊的拓撲邊進行一次曲線採樣
    const edgeInfoMap = new Map<number, EdgeCurveInfo>();
    const candidateEdgeSet = new Set<number>();
    for (const sg of sharedGroups) {
      candidateEdgeSet.add(sg.edgeIndex);
    }
    for (const fm of facesInSolid) {
      const links = adjacency.faceEdges[fm.faceIndex] ?? [];
      for (const link of links) {
        if (!link.isDegenerated) {
          candidateEdgeSet.add(link.edgeIndex);
        }
      }
    }

    for (const eIdx of candidateEdgeSet) {
      const info = sampleEdgeCurve(oc, subIndex.edges[eIdx], eIdx);
      if (info) {
        edgeInfoMap.set(eIdx, info);
      }
    }

    // 2. 將每個面的邊界半邊精準分配給該面自屬之拓撲邊（嚴禁跨面或以全域距離誤吸薄壁對側）
    const chainsByEdge = new Map<number, FaceEdgeChain[]>();

    for (const fm of facesInSolid) {
      const bhList = boundaryListByFace.get(fm.faceIndex);
      if (!bhList || bhList.length === 0) continue;
      const faceLinks = (adjacency.faceEdges[fm.faceIndex] ?? []).filter((l) => !l.isDegenerated);
      if (faceLinks.length === 0) continue;

      const pos = fm.positions;
      const assignedByEdge = new Map<number, BoundaryHalfEdge[]>();

      for (const bh of bhList) {
        const ax = pos[bh.a * 3];
        const ay = pos[bh.a * 3 + 1];
        const az = pos[bh.a * 3 + 2];
        const bx = pos[bh.b * 3];
        const by = pos[bh.b * 3 + 1];
        const bz = pos[bh.b * 3 + 2];
        const mx = 0.5 * (ax + bx);
        const my = 0.5 * (ay + by);
        const mz = 0.5 * (az + bz);
        const segLen = Math.hypot(bx - ax, by - ay, bz - az);
        if (segLen <= 1e-12) continue;
        const dx = (bx - ax) / segLen;
        const dy = (by - ay) / segLen;
        const dz = (bz - az) / segLen;

        let bestEdgeIdx = -1;
        let bestScore = Infinity;
        let bestMidDist = Infinity;
        let bestSanityCap = 0;

        for (const link of faceLinks) {
          const eInfo = edgeInfoMap.get(link.edgeIndex);
          if (!eInfo) continue;
          const pa = projectPointToEdgePolyline(ax, ay, az, eInfo, false);
          const pb = projectPointToEdgePolyline(bx, by, bz, eInfo, false);
          const pm = projectPointToEdgePolyline(mx, my, mz, eInfo, false);
          const cosTheta = Math.abs(dx * pm.tx + dy * pm.ty + dz * pm.tz);
          const score = pa.dist + pb.dist + 2 * pm.dist + 0.05 * segLen * (1 - cosTheta);
          if (score < bestScore) {
            bestScore = score;
            bestEdgeIdx = link.edgeIndex;
            bestMidDist = pm.dist;
            bestSanityCap = Math.max(eInfo.edgeTol * 8, effectiveLinDeflection * 3, 0.05);
          }
        }

        if (bestEdgeIdx >= 0 && bestMidDist <= bestSanityCap) {
          const bucket = assignedByEdge.get(bestEdgeIdx);
          if (bucket) bucket.push(bh);
          else assignedByEdge.set(bestEdgeIdx, [bh]);
        }
      }

      for (const [eIdx, edgeHalfEdges] of assignedByEdge) {
        const eInfo = edgeInfoMap.get(eIdx);
        if (!eInfo) continue;
        const chains = traceFaceEdgeChains(fm, edgeHalfEdges, eInfo);
        if (chains.length > 0) {
          const list = chainsByEdge.get(eIdx);
          if (list) list.push(...chains);
          else chainsByEdge.set(eIdx, chains);
        }
      }
    }

    // 3. 針對每條共邊／接縫邊，統一取樣序列並共形細分／對齊座標
    for (const sg of sharedGroups) {
      const chains = chainsByEdge.get(sg.edgeIndex);
      if (!chains || chains.length < 2) continue;
      if (chainsAlreadyMatchExactly(chains, faceMeshes)) continue;

      const eInfo = edgeInfoMap.get(sg.edgeIndex);
      if (!eInfo) continue;

      const unified = buildUnifiedEdgeSamples(
        oc,
        subIndex.edges[sg.edgeIndex],
        eInfo,
        chains,
        faceMeshes,
        effectiveLinDeflection
      );
      if (unified.pts.length < 2) continue;

      for (const ch of chains) {
        const fm = faceMeshes[ch.faceIndex];
        const bMap = boundaryMapByFace.get(ch.faceIndex);
        if (!fm || !bMap) continue;
        alignChainWithConformingSubdivision(fm, bMap, ch, unified.us, unified.pts, unified.epsU);
      }
    }
  }
}