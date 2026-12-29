/**
 * OCCT 拓撲子圖元 0-based 索引建構與實體歸屬映射
 * File: FreeWebCad/src/workers/cad/operations/tessellation/subShapeIndexer.ts
 */

import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type {
  TessellationQualityPreset,
} from '../../../../types/worker-rpc';
import type { BoundingBox3D, Vector3D } from '../../../../types/math';
import { OCCTScope } from '../../OCCTScope';
import { isKernelProfilerEnabled, profileProcedure, recordCacheEvent } from '../../profiler';
import { getActiveImmutableSolidMetricsCache } from '../booleanOps/booleanTypesAndConfig';


export interface TesselateSolidMetadata {
  solidKey: string;
  volume: number;
  centroid: Vector3D;
  boundingBox: BoundingBox3D;
}

/** 全域尺度自適應偏差計算結果 */
export interface AdaptiveTessellationParams {
  quality: TessellationQualityPreset;
  diagonalLength: number;
  linearDeflection: number;
  angularDeflection: number;
  /** 嚴格維持 false（已由整體包圍盒對角線換算為統一絕對偏差） */
  isRelative: false;
  /** 單執行緒 WASM 永遠為 false */
  inParallel: false;
}

/** tesselateShape 進階選項（向下相容既有 TesselateShapeOptions 與位置參數呼叫） */
export interface TessellationOptions {
  /** 畫質檔位，預設 'QUALITY' */
  quality?: TessellationQualityPreset;
  /** 若顯式指定數值，覆寫自適應線性偏差 (mm) */
  linearDeflection?: number;
  /** 若顯式指定數值，覆寫畫質檔位角偏差 (rad) */
  angularDeflection?: number;
  /** 啟用依整體包圍盒自動換算線性偏差，預設 true（當使用 options 物件呼叫時） */
  adaptive?: boolean;
  /** 是否優先以 StdPrs_ToolTriangulatedShape.Normal 求解析光滑法線，預設 true */
  useAnalyticalNormals?: boolean;
  /** 可重用外部已建立之 SubShapeIndex（避免同一步驟重複掃描拓撲） */
  subIndex?: SubShapeIndex;
  /** 傳入多實體註冊中繼資料時，自動輸出每實體 Face/Triangle 子範圍對照表供單體選取高亮 */
  solidMetadata?: TesselateSolidMetadata[];
  /** 是否在 BRepMesh 前透過 BRepBuilderAPI_Copy_2(..., true, false) 清除既有網格快取（預設 true） */
  cleanCachedMesh?: boolean;
  /**
   * 僅於 quality === 'PREVIEW' 時生效（預設 true）：
   * 跳過非必要之逐面 BRep 面積健康檢查、共邊拓撲縫合、S6A-2 64 面局部加密、
   * 高段數曲線採樣與未渲染頂點提取；對 'QUALITY' 或顯式數值公差完全不生效。
   */
  fastPreview?: boolean;
}

export type TesselateShapeOptions = TessellationOptions;

/** 安全卸載歷史形體三角網格之結果 */
export interface CleanTriangulationResult {
  cleaned: boolean;
  skippedReason?: 'NULL_SHAPE' | 'API_UNAVAILABLE' | 'SHARED_TSHAPE_WITH_PROTECTED';
}

export type SubShapeKind = 'FACE' | 'EDGE' | 'VERTEX';

export interface SubShapeIndex {
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  faces: TopoDS_Shape[];
  edges: TopoDS_Shape[];
  vertices: TopoDS_Shape[];
}

export interface TopToolsIndexedMapLike {
  Extent(): number;
  FindKey(index: number): TopoDS_Shape;
  Clear?(): void;
  delete(): void;
}

export const HASH_UPPER_BOUND = 0x3fffffff;
const scopeIndexCache = new WeakMap<OCCTScope, WeakMap<TopoDS_Shape, SubShapeIndex>>();
const nativeMapSupportCache = new WeakMap<object, boolean>();

function probeNativeTopExpMap(oc: OpenCascadeInstance): boolean {
  const ocKey = oc as unknown as object;
  const cached = nativeMapSupportCache.get(ocKey);
  if (cached !== undefined) return cached;

  const rec = oc as unknown as {
    TopExp?: { MapShapes_1?: (s: TopoDS_Shape, t: unknown, m: TopToolsIndexedMapLike) => void };
    TopTools_IndexedMapOfShape_1?: new () => TopToolsIndexedMapLike;
  };
  const supported =
    typeof rec.TopExp?.MapShapes_1 === 'function' &&
    typeof rec.TopTools_IndexedMapOfShape_1 === 'function';
  nativeMapSupportCache.set(ocKey, supported);
  return supported;
}

function collectUniqueViaNativeMap(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  shapeTypeEnum: unknown,
  scope: OCCTScope
): TopoDS_Shape[] | null {
  if (!probeNativeTopExpMap(oc)) return null;
  const rec = oc as unknown as {
    TopExp: { MapShapes_1: (s: TopoDS_Shape, t: unknown, m: TopToolsIndexedMapLike) => void };
    TopTools_IndexedMapOfShape_1: new () => TopToolsIndexedMapLike;
  };
  let map: TopToolsIndexedMapLike | null = null;
  try {
    map = new rec.TopTools_IndexedMapOfShape_1();
    rec.TopExp.MapShapes_1(shape, shapeTypeEnum, map);
    const extent = map.Extent();
    const out: TopoDS_Shape[] = new Array<TopoDS_Shape>(extent);
    for (let i = 1; i <= extent; i++) {
      out[i - 1] = scope.track(map.FindKey(i));
    }
    return out;
  } catch {
    nativeMapSupportCache.set(oc as unknown as object, false);
    return null;
  } finally {
    try {
      map?.Clear?.();
      map?.delete();
    } catch {
      // ignore map cleanup error
    }
  }
}

function collectUniqueViaHashBuckets(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  shapeTypeEnum: number,
  scope: OCCTScope
): TopoDS_Shape[] {
  const result: TopoDS_Shape[] = [];
  const buckets = new Map<number, TopoDS_Shape[]>();
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, shapeTypeEnum, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );

  while (exp.More()) {
    const cur = exp.Current();
    let hashKey = 0;
    if (typeof cur.HashCode === 'function') {
      try {
        hashKey = cur.HashCode(HASH_UPPER_BOUND);
      } catch {
        hashKey = 0;
      }
    }

    const bucket = buckets.get(hashKey);
    const alreadyExists = bucket
      ? bucket.some((existing) => (existing.IsSame ? existing.IsSame(cur) : existing === cur))
      : false;

    if (!alreadyExists) {
      scope.track(cur);
      result.push(cur);
      if (bucket) {
        bucket.push(cur);
      } else {
        buckets.set(hashKey, [cur]);
      }
    } else if (typeof cur.delete === 'function') {
      // 立即釋放重複走訪之暫存包裝器，避免大圖元模型於 scope 內堆積冗餘 C++ wrapper
      try {
        cur.delete();
      } catch {
        // ignore
      }
    }
    exp.Next();
  }

  return result;
}

/**
 * 依據 TopExp 走訪順序建立拓撲唯一子圖元索引池 (0-based)
 * 採「原生 TopExp.MapShapes 優先 + HashCode 雜湊分桶 O(N) 降級」雙軌機制，
 * 並於同一 OCCTScope 生命週期內重用已建置索引，維持 100% 一致的 0-based 編號順序。
 */
export function buildSubShapeIndex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): SubShapeIndex {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'buildSubShapeIndex',
      'SUBSHAPE_INDEX',
      'subShapeIndexer',
      () => buildSubShapeIndexImpl(oc, shape, scope),
      { inputShapes: [shape] }
    );
  }
  return buildSubShapeIndexImpl(oc, shape, scope);
}

function buildSubShapeIndexImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): SubShapeIndex {
  if (!shape || shape.IsNull()) {
    return { faceCount: 0, edgeCount: 0, vertexCount: 0, faces: [], edges: [], vertices: [] };
  }

  let perScope = scopeIndexCache.get(scope);
  const cached = perScope?.get(shape);
  if (cached) {
    return cached;
  }

  const faceEnum = oc.TopAbs_ShapeEnum.TopAbs_FACE;
  const edgeEnum = oc.TopAbs_ShapeEnum.TopAbs_EDGE;
  const vertexEnum = oc.TopAbs_ShapeEnum.TopAbs_VERTEX;

  const faces =
    collectUniqueViaNativeMap(oc, shape, faceEnum, scope) ??
    collectUniqueViaHashBuckets(oc, shape, faceEnum as unknown as number, scope);

  const edges =
    collectUniqueViaNativeMap(oc, shape, edgeEnum, scope) ??
    collectUniqueViaHashBuckets(oc, shape, edgeEnum as unknown as number, scope);

  const vertices =
    collectUniqueViaNativeMap(oc, shape, vertexEnum, scope) ??
    collectUniqueViaHashBuckets(oc, shape, vertexEnum as unknown as number, scope);

  const built: SubShapeIndex = {
    faceCount: faces.length,
    edgeCount: edges.length,
    vertexCount: vertices.length,
    faces,
    edges,
    vertices,
  };

  if (!perScope) {
    perScope = new WeakMap<TopoDS_Shape, SubShapeIndex>();
    scopeIndexCache.set(scope, perScope);
    scope.onDispose(() => {
      scopeIndexCache.delete(scope);
    });
  }
  perScope.set(shape, built);

  return built;
}

/**
 * 依據 0-based 局部索引取得對應之唯一子圖元 TopoDS_Shape
 */
export function getSubShape(
  _oc: OpenCascadeInstance,
  index: SubShapeIndex,
  kind: SubShapeKind,
  localIndex: number
): TopoDS_Shape {
  let list: TopoDS_Shape[];
  if (kind === 'FACE') {
    list = index.faces;
  } else if (kind === 'EDGE') {
    list = index.edges;
  } else if (kind === 'VERTEX') {
    list = index.vertices;
  } else {
    throw new Error(`Unknown SubShapeKind: ${kind as string}`);
  }

  if (localIndex < 0 || localIndex >= list.length) {
    throw new Error(`Index out of bounds for ${kind}: requested index ${localIndex}, total count ${list.length}`);
  }

  return list[localIndex];
}

export function measureSolidProps(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): { volume: number; centroid: Vector3D } {
  const activeCache = getActiveImmutableSolidMetricsCache();
  if (activeCache) {
    const cached = activeCache.get(solid);
    if (
      cached &&
      typeof cached.signedVolume === 'number' &&
      Number.isFinite(cached.signedVolume) &&
      cached.centroid &&
      Number.isFinite(cached.centroid.x) &&
      Number.isFinite(cached.centroid.y) &&
      Number.isFinite(cached.centroid.z)
    ) {
      if (isKernelProfilerEnabled()) {
        recordCacheEvent('solidMassCache', true);
      }
      return {
        volume: cached.signedVolume,
        centroid: {
          x: cached.centroid.x,
          y: cached.centroid.y,
          z: cached.centroid.z,
        },
      };
    }
    if (isKernelProfilerEnabled()) {
      recordCacheEvent('solidMassCache', false);
    }
  }

  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(solid, props, false, false, false);
  const volume = props.Mass();
  const c = scope.track(props.CentreOfMass());
  const centroid: Vector3D = { x: c.X(), y: c.Y(), z: c.Z() };

  if (
    activeCache &&
    Number.isFinite(volume) &&
    Number.isFinite(centroid.x) &&
    Number.isFinite(centroid.y) &&
    Number.isFinite(centroid.z)
  ) {
    activeCache.set(oc, solid, {
      signedVolume: volume,
      volume: Math.abs(volume),
      centroid,
    });
  }

  return { volume, centroid };
}

export function buildFaceToSolidMap(
  oc: OpenCascadeInstance,
  targetShape: TopoDS_Shape,
  subIndex: SubShapeIndex,
  solidMetadata: TesselateSolidMetadata[],
  scope: OCCTScope
): { faceOwnerSolidIdx: Int32Array; matchedKeys: string[] } | null {
  if (solidMetadata.length === 0 || subIndex.faceCount === 0) return null;

  const rawSolids: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      targetShape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const dup = rawSolids.some((s) => (s.IsSame ? s.IsSame(cur) : s === cur));
    if (!dup) rawSolids.push(cur);
    exp.Next();
  }
  if (rawSolids.length === 0) return null;

  // 建立 subIndex.faces HashCode 分桶加速 O(1) 對應
  const faceBuckets = new Map<number, Array<{ fIdx: number; shape: TopoDS_Shape }>>();
  for (let fIdx = 0; fIdx < subIndex.faces.length; fIdx++) {
    const fShape = subIndex.faces[fIdx];
    let h = 0;
    try {
      h = typeof fShape.HashCode === 'function' ? fShape.HashCode(HASH_UPPER_BOUND) : 0;
    } catch {
      h = 0;
    }
    const bucket = faceBuckets.get(h);
    if (bucket) {
      bucket.push({ fIdx, shape: fShape });
    } else {
      faceBuckets.set(h, [{ fIdx, shape: fShape }]);
    }
  }

  const faceOwnerSolidIdx = new Int32Array(subIndex.faceCount);
  faceOwnerSolidIdx.fill(-1);

  const usedMetaIndices = new Set<number>();
  const matchedKeys: string[] = new Array<string>(rawSolids.length);

  const singleSolidExactMatch =
    rawSolids.length === 1 &&
    solidMetadata.length === 1 &&
    Number.isFinite(solidMetadata[0].volume) &&
    Number.isFinite(solidMetadata[0].centroid.x) &&
    Number.isFinite(solidMetadata[0].centroid.y) &&
    Number.isFinite(solidMetadata[0].centroid.z);

  for (let sIdx = 0; sIdx < rawSolids.length; sIdx++) {
    const subSolid = rawSolids[sIdx];
    if (singleSolidExactMatch) {
      usedMetaIndices.add(0);
      matchedKeys[0] = solidMetadata[0].solidKey;
    } else {
      const props = measureSolidProps(oc, subSolid, scope);

      let bestMetaIdx = -1;
      let bestScore = Infinity;
      for (let mIdx = 0; mIdx < solidMetadata.length; mIdx++) {
        if (usedMetaIndices.has(mIdx)) continue;
        const rec = solidMetadata[mIdx];
        const dist = Math.hypot(
          props.centroid.x - rec.centroid.x,
          props.centroid.y - rec.centroid.y,
          props.centroid.z - rec.centroid.z
        );
        const volDiff = Math.abs(props.volume - rec.volume);
        const score = dist + volDiff * 0.01;
        if (score < bestScore) {
          bestScore = score;
          bestMetaIdx = mIdx;
        }
      }

      if (bestMetaIdx >= 0) {
        usedMetaIndices.add(bestMetaIdx);
        matchedKeys[sIdx] = solidMetadata[bestMetaIdx].solidKey;
      } else {
        matchedKeys[sIdx] = `solid#${sIdx}`;
      }
    }

    const fExp = scope.track(
      new oc.TopExp_Explorer_2(
        subSolid,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (fExp.More()) {
      const fCur = scope.track(fExp.Current());
      let h = 0;
      try {
        h = typeof fCur.HashCode === 'function' ? fCur.HashCode(HASH_UPPER_BOUND) : 0;
      } catch {
        h = 0;
      }
      const bucket = faceBuckets.get(h);
      if (bucket) {
        for (const item of bucket) {
          if (item.shape.IsSame ? item.shape.IsSame(fCur) : item.shape === fCur) {
            faceOwnerSolidIdx[item.fIdx] = sIdx;
            break;
          }
        }
      }
      fExp.Next();
    }
  }

  return { faceOwnerSolidIdx, matchedKeys };
}

export interface FaceEdgeLink {
  edgeIndex: number;
  isSeam: boolean;
  isDegenerated: boolean;
}

export interface SharedEdgeGroup {
  solidGroup: number;
  edgeIndex: number;
  faceIndices: number[];
  hasSeam: boolean;
}

export interface SolidEdgeFaceAdjacency {
  /** 0-based solid group per face (>=0 for solids, <=-2 for shells, -1 for loose faces) */
  faceSolidGroup: Int32Array;
  /** Unique topological edge links for each face index */
  faceEdges: FaceEdgeLink[][];
  /** Edges grouped by (solidGroup, edgeIndex) for intra-solid shared-edge alignment */
  sharedEdges: SharedEdgeGroup[];
}

function getSafeShapeHash(shape: TopoDS_Shape): number {
  if (typeof shape.HashCode !== 'function') return 0;
  try {
    return shape.HashCode(HASH_UPPER_BOUND);
  } catch {
    return 0;
  }
}

function buildShapeLookupBuckets(
  shapes: TopoDS_Shape[]
): Map<number, Array<{ idx: number; shape: TopoDS_Shape }>> {
  const buckets = new Map<number, Array<{ idx: number; shape: TopoDS_Shape }>>();
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    const h = getSafeShapeHash(s);
    const bucket = buckets.get(h);
    if (bucket) {
      bucket.push({ idx: i, shape: s });
    } else {
      buckets.set(h, [{ idx: i, shape: s }]);
    }
  }
  return buckets;
}

function findShapeIndexInBuckets(
  buckets: Map<number, Array<{ idx: number; shape: TopoDS_Shape }>>,
  target: TopoDS_Shape
): number {
  const h = getSafeShapeHash(target);
  const bucket = buckets.get(h);
  if (bucket) {
    for (const entry of bucket) {
      if (typeof entry.shape.IsSame === 'function' ? entry.shape.IsSame(target) : entry.shape === target) {
        return entry.idx;
      }
    }
  }
  if (h !== 0) {
    const fallback = buckets.get(0);
    if (fallback) {
      for (const entry of fallback) {
        if (typeof entry.shape.IsSame === 'function' ? entry.shape.IsSame(target) : entry.shape === target) {
          return entry.idx;
        }
      }
    }
  }
  return -1;
}

/**
 * 按「實體 (Solid / Shell)」與「拓撲邊 (Edge)」建立嚴格實體隔離的相鄰面拓撲索引。
 * - 不同實體絕不跨界共用邊對齊；
 * - 偵測週期面（圓柱/圓錐/圓環）接縫邊 (IsClosed_2 / 同面雙次出現) 與退化邊 (Degenerated)；
 * - 所有暫存 OCCT Wrapper 100% 透過 localScope 立即回收，確保萬次細分零洩漏。
 */
export function buildSolidEdgeFaceAdjacency(
  oc: OpenCascadeInstance,
  targetShape: TopoDS_Shape,
  subIndex: SubShapeIndex,
  _scope?: OCCTScope
): SolidEdgeFaceAdjacency | null {
  if (
    !targetShape ||
    targetShape.IsNull() ||
    subIndex.faceCount === 0 ||
    subIndex.edgeCount === 0 ||
    typeof oc.TopExp_Explorer_2 !== 'function' ||
    oc.TopAbs_ShapeEnum?.TopAbs_FACE === undefined ||
    oc.TopAbs_ShapeEnum?.TopAbs_EDGE === undefined
  ) {
    return null;
  }

  const faceBuckets = buildShapeLookupBuckets(subIndex.faces);
  const edgeBuckets = buildShapeLookupBuckets(subIndex.edges);
  const faceSolidGroup = new Int32Array(subIndex.faceCount);
  faceSolidGroup.fill(-1);

  const iterScope = new OCCTScope();
  try {
    // 1. 按實體 (TopAbs_SOLID) 標記每個面的所屬實體組別
    if (oc.TopAbs_ShapeEnum.TopAbs_SOLID !== undefined) {
      const uniqueSolids: TopoDS_Shape[] = [];
      const solidExp = iterScope.track(
        new oc.TopExp_Explorer_2(
          targetShape,
          oc.TopAbs_ShapeEnum.TopAbs_SOLID,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (solidExp.More()) {
        const cur = solidExp.Current();
        const dup = uniqueSolids.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur));
        if (!dup) {
          iterScope.track(cur);
          uniqueSolids.push(cur);
        } else {
          cur.delete?.();
        }
        solidExp.Next();
      }

      for (let sIdx = 0; sIdx < uniqueSolids.length; sIdx++) {
        const fExp = iterScope.track(
          new oc.TopExp_Explorer_2(
            uniqueSolids[sIdx],
            oc.TopAbs_ShapeEnum.TopAbs_FACE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (fExp.More()) {
          const fCur = fExp.Current();
          const fIdx = findShapeIndexInBuckets(faceBuckets, fCur);
          fCur.delete?.();
          if (fIdx >= 0 && faceSolidGroup[fIdx] === -1) {
            faceSolidGroup[fIdx] = sIdx;
          }
          fExp.Next();
        }
      }
    }

    // 2. 未歸屬實體之開放殼層按 TopAbs_SHELL 分組（group <= -2）
    if (oc.TopAbs_ShapeEnum.TopAbs_SHELL !== undefined) {
      let hasUnassigned = false;
      for (let i = 0; i < faceSolidGroup.length; i++) {
        if (faceSolidGroup[i] === -1) {
          hasUnassigned = true;
          break;
        }
      }
      if (hasUnassigned) {
        const uniqueShells: TopoDS_Shape[] = [];
        const shExp = iterScope.track(
          new oc.TopExp_Explorer_2(
            targetShape,
            oc.TopAbs_ShapeEnum.TopAbs_SHELL,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (shExp.More()) {
          const cur = shExp.Current();
          const dup = uniqueShells.some((s) => (typeof s.IsSame === 'function' ? s.IsSame(cur) : s === cur));
          if (!dup) {
            iterScope.track(cur);
            uniqueShells.push(cur);
          } else {
            cur.delete?.();
          }
          shExp.Next();
        }

        for (let shIdx = 0; shIdx < uniqueShells.length; shIdx++) {
          const fExp = iterScope.track(
            new oc.TopExp_Explorer_2(
              uniqueShells[shIdx],
              oc.TopAbs_ShapeEnum.TopAbs_FACE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (fExp.More()) {
            const fCur = fExp.Current();
            const fIdx = findShapeIndexInBuckets(faceBuckets, fCur);
            fCur.delete?.();
            if (fIdx >= 0 && faceSolidGroup[fIdx] === -1) {
              faceSolidGroup[fIdx] = -(shIdx + 2);
            }
            fExp.Next();
          }
        }
      }
    }

    // 3. 逐面走訪拓撲邊，建立 faceEdges 與同實體內 sharedEdges
    const faceEdges: FaceEdgeLink[][] = new Array<FaceEdgeLink[]>(subIndex.faceCount);
    const sharedMap = new Map<string, { solidGroup: number; edgeIndex: number; faceIndices: number[]; hasSeam: boolean }>();
    const hasDegeneratedFn = typeof oc.BRep_Tool?.Degenerated === 'function';
    const hasIsClosed2Fn = typeof oc.BRep_Tool?.IsClosed_2 === 'function';

    for (let fIdx = 0; fIdx < subIndex.faceCount; fIdx++) {
      const faceShape = subIndex.faces[fIdx];
      const links: FaceEdgeLink[] = [];
      const edgeLinkByIdx = new Map<number, FaceEdgeLink>();
      const solidGroup = faceSolidGroup[fIdx];

      const faceScope = new OCCTScope();
      try {
        const topoFace = faceScope.track(oc.TopoDS.Face_1(faceShape));
        const eExp = faceScope.track(
          new oc.TopExp_Explorer_2(
            faceShape,
            oc.TopAbs_ShapeEnum.TopAbs_EDGE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (eExp.More()) {
          const eCur = eExp.Current();
          const eIdx = findShapeIndexInBuckets(edgeBuckets, eCur);
          if (eIdx >= 0) {
            const topoEdge = oc.TopoDS.Edge_1(eCur);
            const isDegen = hasDegeneratedFn ? Boolean(oc.BRep_Tool.Degenerated!(topoEdge)) : false;
            const isClosed =
              !isDegen && hasIsClosed2Fn ? Boolean(oc.BRep_Tool.IsClosed_2!(topoEdge, topoFace)) : false;
            topoEdge.delete?.();

            const existing = edgeLinkByIdx.get(eIdx);
            if (existing) {
              // 同面多次走訪同一非退化邊即為週期接縫邊 (seam edge)
              if (!isDegen) {
                existing.isSeam = true;
              }
            } else {
              const link: FaceEdgeLink = {
                edgeIndex: eIdx,
                isSeam: isClosed,
                isDegenerated: isDegen,
              };
              edgeLinkByIdx.set(eIdx, link);
              links.push(link);
            }
          }
          eCur.delete?.();
          eExp.Next();
        }
      } finally {
        faceScope.dispose();
      }

      faceEdges[fIdx] = links;

      for (const link of links) {
        if (link.isDegenerated) continue;
        const key = `${solidGroup}:${link.edgeIndex}`;
        let group = sharedMap.get(key);
        if (!group) {
          group = {
            solidGroup,
            edgeIndex: link.edgeIndex,
            faceIndices: [],
            hasSeam: false,
          };
          sharedMap.set(key, group);
        }
        group.faceIndices.push(fIdx);
        if (link.isSeam) {
          group.hasSeam = true;
        }
      }
    }

    const sharedEdges: SharedEdgeGroup[] = [];
    for (const entry of sharedMap.values()) {
      if (entry.faceIndices.length >= 2 || entry.hasSeam) {
        sharedEdges.push(entry);
      }
    }

    return {
      faceSolidGroup,
      faceEdges,
      sharedEdges,
    };
  } finally {
    iterScope.dispose();
  }
}

