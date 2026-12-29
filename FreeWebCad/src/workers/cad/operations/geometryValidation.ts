/**
 * 共用 B-Rep 幾何與拓撲驗證契約 (Sprint 1 — 任務 S1-1)
 * File: FreeWebCad/src/workers/cad/operations/geometryValidation.ts
 *
 * 設計鐵律：
 * 1. 零 `TopExp.MapShapes_*` / `TopTools_IndexedMapOfShape` 呼叫（本專案 OCCT 7.6.2 WASM 未綁定）；
 *    所有拓撲去重一律採 `TopExp_Explorer_2` + `HashCode(1_000_003)` 分桶 + `IsSame`。
 * 2. 所有 OCCT 暫存實例 100% 納入本地 `OCCTScope` 並於 `finally` 逆序 `.delete()`，絕不釋放呼叫端形體。
 * 3. TypeScript Strict Mode，禁用 `any`。
 * 4. 預設最小正體積門檻為 `1e-9 mm³`（嚴禁 `1e-3` 門檻），合法放行 0.09 mm 微立方體 (0.000729 mm³)。
 */

import type { BoundingBox3D, Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../../types/occ';
import { OCCTScope, isDeletableDeleted } from '../OCCTScope';
import {
  isKernelProfilerEnabled,
  profileProcedure,
  recordCacheEvent,
  tagExtractedSubSolid,
} from '../profiler';

const SHAPE_HASH_BOUND = 1_000_003;
export const DEFAULT_MIN_POSITIVE_VOLUME_MM3 = 1e-9;
/** 依 OCCT 8.0.2 WASM 實測交叉點：冷形體 >= 32 面時 WriteBinShape + InspectShapeDiagnostics 快於 JS 走訪 */
export const CPP_DIAG_MIN_FACES = 32;

interface CppShapeDiagnosticsSolid {
  idx: number;
  orientation: string;
  volume: number;
}

interface CppShapeDiagnosticsPayload {
  solidCount: number;
  shellCount: number;
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  isValid: boolean;
  solids: CppShapeDiagnosticsSolid[];
  totalIssueCount: number;
  edgeIncidence: {
    inc0: number;
    inc1Free: number;
    inc2Manifold: number;
    incGe3NonManifold: number;
  };
  islandCount: number;
  freeBounds?: {
    closedLoopCount?: number;
    openLoopCount?: number;
    error?: string;
  };
}

export type GeometryExpectedKind = 'SOLID' | 'MULTI_SOLID' | 'SURFACE' | 'ANY';

export type GeometryValidationOperation = 'FUSE' | 'CUT' | 'COMMON' | 'GENERAL';

export type SolidCountExpectation =
  | number
  | {
      min?: number;
      max?: number;
    };

export type GeometryValidationReason =
  | 'NULL_OR_EMPTY'
  | 'BREP_CHECK_INVALID'
  | 'NON_POSITIVE_VOLUME'
  | 'OPEN_EDGE'
  | 'SAME_ORIENTATION_EDGE'
  | 'NON_MANIFOLD_EDGE'
  | 'PINCH_VERTEX'
  | 'CROSS_SOLID_SHARED_EDGE'
  | 'CROSS_SOLID_SHARED_VERTEX'
  | 'UNEXPECTED_SOLID_COUNT'
  | 'MULTIPLE_SHELLS_NOT_ALLOWED'
  | 'NO_FACES';

export interface GeometryValidationIntent {
  /** 預期結果拓撲種類（預設 `'SOLID'`） */
  expectedKind?: GeometryExpectedKind;
  /** 來源操作語意（預設 `'GENERAL'`） */
  operation?: GeometryValidationOperation;
  /** 顯式預期實體數量（定值或區間） */
  expectedSolidCount?: SolidCountExpectation;
  /** 是否允許合法空結果（例如完全包覆切空，預設 `false`） */
  allowEmpty?: boolean;
  /** 單一實體是否允許含多個閉合殼層（例如封閉內腔，預設 `true`） */
  allowMultipleShellsPerSolid?: boolean;
  /** 是否禁止多實體間跨實體共用非退化邊或共用頂點（零厚度接觸，預設 `true`） */
  forbidCrossSolidContact?: boolean;
  /** 單體淨體積下限（mm³，預設 `1e-9`；嚴禁提高至 `1e-3`） */
  minPositiveVolumeMm3?: number;
  /** 僅當呼叫端已對完全未改寫之同形體通過 BRepCheck_Analyzer(shape, true) 時透傳 true，避免重複 BRepCheck */
  knownBrepValid?: boolean;
  /** 若呼叫端已於同單一實體形體完成 VolumeProperties_1，可透傳有號體積以省去單體分支重複量測 */
  knownSingleSolidSignedVolume?: number;
  /** 內部覆寫 C++ InspectShapeDiagnostics 最小面數門檻（未指定時預設 CPP_DIAG_MIN_FACES） */
  minFacesForCppDiagnostics?: number;
}

export interface ResolvedGeometryValidationIntent {
  expectedKind: GeometryExpectedKind;
  operation: GeometryValidationOperation;
  expectedSolidCount?: SolidCountExpectation;
  allowEmpty: boolean;
  allowMultipleShellsPerSolid: boolean;
  forbidCrossSolidContact: boolean;
  minPositiveVolumeMm3: number;
}

export interface EdgeTopologySummary {
  totalUniqueEdges: number;
  degeneratedEdgesSkipped: number;
  seamEdgesDetected: number;
  manifoldEdges: number;
  openEdges: number;
  sameOrientationEdges: number;
  nonManifoldEdges: number;
}

export interface VertexTopologySummary {
  totalUniqueVertices: number;
  pinchVertices: number;
}

export interface SolidTopologyValidation {
  solidIndex: number;
  valid: boolean;
  reasons: GeometryValidationReason[];
  brepValid: boolean;
  shellCount: number;
  faceCount: number;
  signedVolume: number;
  edgeSummary: EdgeTopologySummary;
  vertexSummary: VertexTopologySummary;
}

export interface CrossSolidContactReport {
  checked: boolean;
  sharedEdgesAcrossSolids: number;
  sharedVerticesAcrossSolids: number;
  hasZeroThicknessContact: boolean;
}

export interface GeometryValidationReport {
  valid: boolean;
  reasons: GeometryValidationReason[];
  intent: ResolvedGeometryValidationIntent;
  isEmpty: boolean;
  brepValid: boolean;
  solidCount: number;
  faceCount: number;
  totalVolume: number;
  solids: SolidTopologyValidation[];
  edgeSummary: EdgeTopologySummary;
  vertexSummary: VertexTopologySummary;
  crossSolidContact: CrossSolidContactReport;
}

export interface ValidateSolidOptions {
  solidIndex?: number;
  allowMultipleShellsPerSolid?: boolean;
  minPositiveVolumeMm3?: number;
  /** 若外層容器已通過 BRepCheck_Analyzer(shape, true)，子實體必定合法，可免重複執行 */
  knownBrepValid?: boolean;
}

interface EdgeUsageRecord {
  id: number;
  edge: TopoDS_Shape;
  forward: number;
  reversed: number;
  otherOrientation: number;
  isSeam: boolean;
  incidentFaceIds: Set<number>;
}

interface VertexUsageRecord {
  id: number;
  vertex: TopoDS_Shape;
  incidentFaceIds: Set<number>;
  incidentEdgeIds: Set<number>;
}

import { getOcctEnumToken, isSameOcctEnum, OcctEnumToken } from '../occtCompat';

function getNumericEnum(raw: unknown): OcctEnumToken | undefined {
  return getOcctEnumToken(raw);
}

function getShapeHash(shape: TopoDS_Shape): number {
  return typeof shape.HashCode === 'function' ? shape.HashCode(SHAPE_HASH_BOUND) : 0;
}

function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  if (a === b) return true;
  if (typeof a.IsSame === 'function') {
    return a.IsSame(b);
  }
  return false;
}

function getShapeOrientation(shape: TopoDS_Shape): OcctEnumToken | undefined {
  if (typeof shape.Orientation_1 === 'function') {
    const raw = shape.Orientation_1();
    const tok = getNumericEnum(raw);
    if (tok !== undefined) return tok;
  }
  if (typeof shape.Orientation === 'function') {
    const raw: unknown = shape.Orientation();
    const tok = getNumericEnum(raw);
    if (tok !== undefined) return tok;
  }
  return undefined;
}

function isEdgeDegenerated(oc: OpenCascadeInstance, edge: TopoDS_Edge): boolean {
  if (typeof oc.BRep_Tool?.Degenerated !== 'function') {
    return false;
  }
  try {
    return Boolean(oc.BRep_Tool.Degenerated(edge));
  } catch {
    return false;
  }
}

function isEdgeClosedOnFace(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  face: TopoDS_Face
): boolean {
  if (typeof oc.BRep_Tool?.IsClosed_2 !== 'function') {
    return false;
  }
  try {
    return Boolean(oc.BRep_Tool.IsClosed_2(edge, face));
  } catch {
    return false;
  }
}

/**
 * 基於 `HashCode(1_000_003)` + `IsSame` 之拓撲去重索引容器
 */
class TopoShapeTable<T extends { shape: TopoDS_Shape }> {
  private buckets = new Map<number, T[]>();
  public readonly entries: T[] = [];

  public getOrCreate(shape: TopoDS_Shape, factory: (id: number) => T): T {
    const hash = getShapeHash(shape);
    let bucket = this.buckets.get(hash);
    if (bucket) {
      for (const existing of bucket) {
        if (isSameShape(existing.shape, shape)) {
          return existing;
        }
      }
    } else {
      bucket = [];
      this.buckets.set(hash, bucket);
    }
    const created = factory(this.entries.length);
    bucket.push(created);
    this.entries.push(created);
    return created;
  }

  public has(shape: TopoDS_Shape): boolean {
    const bucket = this.buckets.get(getShapeHash(shape));
    if (!bucket) return false;
    return bucket.some((existing) => isSameShape(existing.shape, shape));
  }
}

function addUniqueReason(
  reasons: GeometryValidationReason[],
  reason: GeometryValidationReason
): void {
  if (!reasons.includes(reason)) {
    reasons.push(reason);
  }
}

export interface ImmutableSolidMetrics {
  signedVolume?: number;
  volume: number;
  centroid?: Vector3D;
  boundingBox?: BoundingBox3D;
  brepValid?: boolean;
}

export type ImmutableSolidMetricsPatch = Partial<ImmutableSolidMetrics>;

const IMMUTABLE_METRICS_HASH_BOUND = 1_048_573;

function cloneMetricsBoundingBox(box: BoundingBox3D): BoundingBox3D {
  return {
    min: { x: box.min.x, y: box.min.y, z: box.min.z },
    max: { x: box.max.x, y: box.max.y, z: box.max.z },
  };
}

function cloneImmutableMetrics(metrics: ImmutableSolidMetrics): ImmutableSolidMetrics {
  return {
    ...(metrics.signedVolume !== undefined ? { signedVolume: metrics.signedVolume } : {}),
    volume: metrics.volume,
    ...(metrics.centroid
      ? { centroid: { x: metrics.centroid.x, y: metrics.centroid.y, z: metrics.centroid.z } }
      : {}),
    ...(metrics.boundingBox ? { boundingBox: cloneMetricsBoundingBox(metrics.boundingBox) } : {}),
    ...(metrics.brepValid !== undefined ? { brepValid: metrics.brepValid } : {}),
  };
}

function retainShallowImmutableHandle(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): TopoDS_Shape | null {
  if (!shape || isDeletableDeleted(shape) || shape.IsNull()) {
    return null;
  }
  const shapeType = getNumericEnum(shape.ShapeType?.());
  const solidEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_SOLID);
  const compoundEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_COMPOUND);
  try {
    let retained: TopoDS_Shape | null = null;
    if (solidEnum !== undefined && shapeType === solidEnum && typeof oc.TopoDS?.Solid_1 === 'function') {
      retained = oc.TopoDS.Solid_1(shape);
    } else if (
      compoundEnum !== undefined &&
      shapeType === compoundEnum &&
      typeof oc.TopoDS?.Compound_1 === 'function'
    ) {
      retained = oc.TopoDS.Compound_1(shape);
    }
    // 僅在 WASM 回傳獨立包裝器時保留（排除測試模擬將原物件原樣回傳導致誤刪）
    if (!retained || retained === shape || retained.IsNull()) {
      return null;
    }
    return retained;
  } catch {
    return null;
  }
}

/**
 * 零額外 WASM 配置之跨作用域不可變形體量測快取（WeakMap 鍵值為原 TopoDS_Shape 參照，隨 GC 自動釋放）。
 * 鐵律：絕不快取 `brepValid: false`，避免暫態破體經就地 ShapeFix 修補後讀到陳舊負值。
 */
const persistentShapeMetrics = new WeakMap<TopoDS_Shape, ImmutableSolidMetrics>();

export function getPersistentImmutableSolidMetrics(
  shape: TopoDS_Shape | undefined | null
): ImmutableSolidMetrics | undefined {
  if (!shape || isDeletableDeleted(shape) || shape.IsNull()) {
    return undefined;
  }
  return persistentShapeMetrics.get(shape);
}

export function setPersistentImmutableSolidMetrics(
  shape: TopoDS_Shape | undefined | null,
  patch: ImmutableSolidMetricsPatch
): void {
  if (!shape || isDeletableDeleted(shape) || shape.IsNull()) {
    return;
  }
  const hasFiniteVolume = patch.volume !== undefined && Number.isFinite(patch.volume);
  const hasFiniteSignedVolume =
    patch.signedVolume !== undefined && Number.isFinite(patch.signedVolume);
  const effectiveVolume = hasFiniteVolume
    ? patch.volume!
    : hasFiniteSignedVolume
      ? Math.abs(patch.signedVolume!)
      : undefined;
  const cacheBrepValidTrue = patch.brepValid === true;

  if (effectiveVolume === undefined && !cacheBrepValidTrue) {
    return;
  }

  const existing = persistentShapeMetrics.get(shape);
  if (existing) {
    if (hasFiniteSignedVolume) {
      existing.signedVolume = patch.signedVolume;
    }
    if (effectiveVolume !== undefined) {
      existing.volume = effectiveVolume;
    }
    if (patch.centroid && (effectiveVolume !== undefined || Number.isFinite(existing.volume))) {
      existing.centroid = {
        x: patch.centroid.x,
        y: patch.centroid.y,
        z: patch.centroid.z,
      };
    }
    if (patch.boundingBox) {
      existing.boundingBox = cloneMetricsBoundingBox(patch.boundingBox);
    }
    if (cacheBrepValidTrue) {
      existing.brepValid = true;
    }
    return;
  }

  const initial: ImmutableSolidMetrics = {
    ...(hasFiniteSignedVolume ? { signedVolume: patch.signedVolume } : {}),
    volume: effectiveVolume ?? Number.NaN,
    ...(patch.centroid && effectiveVolume !== undefined ? { centroid: patch.centroid } : {}),
    ...(patch.boundingBox ? { boundingBox: patch.boundingBox } : {}),
    ...(cacheBrepValidTrue ? { brepValid: true } : {}),
  };
  persistentShapeMetrics.set(shape, cloneImmutableMetrics(initial));
}

export function invalidatePersistentImmutableSolidMetrics(
  shape: TopoDS_Shape | undefined | null
): void {
  if (!shape) {
    return;
  }
  persistentShapeMetrics.delete(shape);
  getActiveImmutableSolidMetricsCache()?.invalidate(shape);
}

/**
 * 單次 DAG 重算作用域內之不可變實體量測快取（僅供已定型/提交之不變 TopoDS_Solid / TopoDS_Compound 使用）。
 * 鐵律：
 * 1. 以 `HashCode + IsEqual`（同時比對 TShape + Location + Orientation）索引，位移或翻向形體絕不誤命中；
 * 2. 以獨立 `keyScope` 持有淺拷貝 TopoDS 包裝器（零幾何複製），於作用域 `finally` 100% 逆序 `.delete()`；
 * 3. 嚴禁寫入可能被 in-place 修改（ShapeFix / LimitTolerance / Clean）之中間暫存形體。
 */
export class ImmutableSolidMetricsCache {
  private buckets = new Map<
    number,
    Array<{ shape: TopoDS_Shape; metrics: ImmutableSolidMetrics }>
  >();
  private keyScope = new OCCTScope();
  private disposed = false;

  public get(shape: TopoDS_Shape | undefined | null): ImmutableSolidMetrics | undefined {
    if (this.disposed || !shape || isDeletableDeleted(shape) || shape.IsNull()) {
      return undefined;
    }
    if (typeof shape.HashCode === 'function' && typeof shape.IsEqual === 'function') {
      const hash = shape.HashCode(IMMUTABLE_METRICS_HASH_BOUND);
      const bucket = this.buckets.get(hash);
      if (bucket) {
        for (const entry of bucket) {
          if (isDeletableDeleted(entry.shape)) {
            continue;
          }
          if (
            entry.shape === shape ||
            (typeof entry.shape.IsEqual === 'function' && entry.shape.IsEqual(shape))
          ) {
            return entry.metrics;
          }
        }
      }
    }
    return getPersistentImmutableSolidMetrics(shape);
  }

  public set(
    oc: OpenCascadeInstance,
    shape: TopoDS_Shape | undefined | null,
    patch: ImmutableSolidMetricsPatch
  ): void {
    if (this.disposed || !shape || isDeletableDeleted(shape) || shape.IsNull()) {
      return;
    }
    setPersistentImmutableSolidMetrics(shape, patch);
    if (typeof shape.HashCode !== 'function' || typeof shape.IsEqual !== 'function') {
      return;
    }
    const hasFiniteVolume = patch.volume !== undefined && Number.isFinite(patch.volume);
    const hasFiniteSignedVolume =
      patch.signedVolume !== undefined && Number.isFinite(patch.signedVolume);
    const effectiveVolume = hasFiniteVolume
      ? patch.volume!
      : hasFiniteSignedVolume
        ? Math.abs(patch.signedVolume!)
        : undefined;
    const cacheBrepValidTrue = patch.brepValid === true;

    if (effectiveVolume === undefined && !cacheBrepValidTrue) {
      return;
    }

    const hash = shape.HashCode(IMMUTABLE_METRICS_HASH_BOUND);
    let bucket = this.buckets.get(hash);
    if (bucket) {
      for (const entry of bucket) {
        if (isDeletableDeleted(entry.shape)) {
          continue;
        }
        if (
          entry.shape === shape ||
          (typeof entry.shape.IsEqual === 'function' && entry.shape.IsEqual(shape))
        ) {
          if (hasFiniteSignedVolume) {
            entry.metrics.signedVolume = patch.signedVolume;
          }
          if (effectiveVolume !== undefined) {
            entry.metrics.volume = effectiveVolume;
          }
          if (patch.centroid && (effectiveVolume !== undefined || Number.isFinite(entry.metrics.volume))) {
            entry.metrics.centroid = {
              x: patch.centroid.x,
              y: patch.centroid.y,
              z: patch.centroid.z,
            };
          }
          if (patch.boundingBox) {
            entry.metrics.boundingBox = cloneMetricsBoundingBox(patch.boundingBox);
          }
          if (cacheBrepValidTrue) {
            entry.metrics.brepValid = true;
          }
          return;
        }
      }
    }

    const retained = retainShallowImmutableHandle(oc, shape);
    if (!retained) {
      return;
    }
    this.keyScope.track(retained);
    if (!bucket) {
      bucket = [];
      this.buckets.set(hash, bucket);
    }
    const initialMetrics: ImmutableSolidMetrics = {
      ...(hasFiniteSignedVolume ? { signedVolume: patch.signedVolume } : {}),
      volume: effectiveVolume ?? Number.NaN,
      ...(patch.centroid && effectiveVolume !== undefined ? { centroid: patch.centroid } : {}),
      ...(patch.boundingBox ? { boundingBox: patch.boundingBox } : {}),
      ...(cacheBrepValidTrue ? { brepValid: true } : {}),
    };
    bucket.push({
      shape: retained,
      metrics: cloneImmutableMetrics(initialMetrics),
    });
  }

  public invalidate(shape: TopoDS_Shape | undefined | null): void {
    if (this.disposed || !shape) {
      return;
    }
    if (
      !isDeletableDeleted(shape) &&
      typeof shape.IsNull === 'function' &&
      !shape.IsNull() &&
      typeof shape.HashCode === 'function' &&
      typeof shape.IsEqual === 'function'
    ) {
      const hash = shape.HashCode(IMMUTABLE_METRICS_HASH_BOUND);
      const bucket = this.buckets.get(hash);
      if (bucket) {
        this.buckets.set(
          hash,
          bucket.filter(
            (entry) =>
              !isDeletableDeleted(entry.shape) &&
              entry.shape !== shape &&
              !(typeof entry.shape.IsEqual === 'function' && entry.shape.IsEqual(shape))
          )
        );
      }
    } else {
      for (const [hash, bucket] of this.buckets.entries()) {
        const filtered = bucket.filter(
          (entry) => !isDeletableDeleted(entry.shape) && entry.shape !== shape
        );
        if (filtered.length === 0) {
          this.buckets.delete(hash);
        } else if (filtered.length !== bucket.length) {
          this.buckets.set(hash, filtered);
        }
      }
    }
  }

  public dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.buckets.clear();
    this.keyScope.dispose();
  }
}

const immutableSolidMetricsCacheStack: ImmutableSolidMetricsCache[] = [];

export function getActiveImmutableSolidMetricsCache(): ImmutableSolidMetricsCache | null {
  return immutableSolidMetricsCacheStack.length > 0
    ? immutableSolidMetricsCacheStack[immutableSolidMetricsCacheStack.length - 1]
    : null;
}

export function runWithImmutableSolidMetricsCache<T>(
  fn: (cache: ImmutableSolidMetricsCache) => T
): T {
  const cache = new ImmutableSolidMetricsCache();
  immutableSolidMetricsCacheStack.push(cache);
  try {
    return fn(cache);
  } finally {
    immutableSolidMetricsCacheStack.pop();
    cache.dispose();
  }
}

function checkBRepValid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): boolean {
  if (!shape || shape.IsNull()) return false;
  const cached =
    getActiveImmutableSolidMetricsCache()?.get(shape) ??
    getPersistentImmutableSolidMetrics(shape);
  if (cached?.brepValid === true) {
    return true;
  }
  try {
    const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
    if (typeof analyzer.IsValid_2 === 'function') {
      return Boolean(analyzer.IsValid_2());
    }
    if (typeof analyzer.IsValid_1 === 'function') {
      return Boolean(analyzer.IsValid_1(shape));
    }
    return false;
  } catch {
    return false;
  }
}

function computeSignedVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (!shape || shape.IsNull()) return 0;
  const cached =
    getActiveImmutableSolidMetricsCache()?.get(shape) ??
    getPersistentImmutableSolidMetrics(shape);
  if (cached?.signedVolume !== undefined && Number.isFinite(cached.signedVolume)) {
    if (isKernelProfilerEnabled()) {
      recordCacheEvent('solidMassCache', true);
    }
    return cached.signedVolume;
  }
  if (!oc.BRepGProp || typeof oc.BRepGProp.VolumeProperties_1 !== 'function') {
    return 0;
  }
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  const mass = props.Mass();
  return Number.isFinite(mass) ? mass : Number.NaN;
}

function collectUniqueSubShapes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  shapeType: number,
  scope: OCCTScope
): TopoDS_Shape[] {
  const table = new TopoShapeTable<{ id: number; shape: TopoDS_Shape }>();
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, shapeType, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull()) {
      table.getOrCreate(cur, (id) => ({ id, shape: cur }));
    }
    exp.Next();
  }
  const result = table.entries.map((entry) => entry.shape);
  if (isKernelProfilerEnabled() && isSameOcctEnum(shapeType, oc.TopAbs_ShapeEnum.TopAbs_SOLID)) {
    for (let i = 0; i < result.length; i++) {
      tagExtractedSubSolid(shape, result[i], i);
    }
  }
  return result;
}

function emptyEdgeSummary(): EdgeTopologySummary {
  return {
    totalUniqueEdges: 0,
    degeneratedEdgesSkipped: 0,
    seamEdgesDetected: 0,
    manifoldEdges: 0,
    openEdges: 0,
    sameOrientationEdges: 0,
    nonManifoldEdges: 0,
  };
}

function emptyVertexSummary(): VertexTopologySummary {
  return {
    totalUniqueVertices: 0,
    pinchVertices: 0,
  };
}

function countConnectedComponentsOnVertexStar(
  incidentFaceIds: Set<number>,
  incidentEdgeIds: Set<number>,
  edgeRecords: EdgeUsageRecord[]
): number {
  if (incidentFaceIds.size <= 1) {
    return incidentFaceIds.size;
  }

  const adj = new Map<number, Set<number>>();
  for (const fId of incidentFaceIds) {
    adj.set(fId, new Set<number>());
  }

  for (const eId of incidentEdgeIds) {
    const eRec = edgeRecords[eId];
    if (!eRec) continue;
    const sharedFaces: number[] = [];
    for (const fId of eRec.incidentFaceIds) {
      if (incidentFaceIds.has(fId)) {
        sharedFaces.push(fId);
      }
    }
    for (let i = 0; i < sharedFaces.length; i++) {
      const a = sharedFaces[i];
      const setA = adj.get(a)!;
      for (let j = i + 1; j < sharedFaces.length; j++) {
        const b = sharedFaces[j];
        setA.add(b);
        adj.get(b)!.add(a);
      }
    }
  }

  const visited = new Set<number>();
  let components = 0;
  for (const startFace of incidentFaceIds) {
    if (visited.has(startFace)) continue;
    components++;
    const queue: number[] = [startFace];
    visited.add(startFace);
    let head = 0;
    while (head < queue.length) {
      const cur = queue[head++];
      const neighbors = adj.get(cur);
      if (!neighbors) continue;
      for (const next of neighbors) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
  }

  return components;
}

/**
 * 對任意形體（單一 Solid、Shell 或複合形體）進行邊有向使用計數與頂點星狀連通性分析。
 * 所有暫存 OCCT 物件納入呼叫端提供之 `scope`。
 */
function analyzeEdgesAndVertices(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  checkPinchVertices: boolean
): {
  faceCount: number;
  edgeSummary: EdgeTopologySummary;
  vertexSummary: VertexTopologySummary;
} {
  const forwardEnum = getNumericEnum(oc.TopAbs_Orientation.TopAbs_FORWARD) ?? 0;
  const reversedEnum = getNumericEnum(oc.TopAbs_Orientation.TopAbs_REVERSED) ?? 1;
  const internalEnum = getNumericEnum(oc.TopAbs_Orientation.TopAbs_INTERNAL) ?? 2;
  const externalEnum = getNumericEnum(oc.TopAbs_Orientation.TopAbs_EXTERNAL) ?? 3;

  const faceTable = new TopoShapeTable<{ id: number; shape: TopoDS_Shape }>();
  const faceExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (faceExp.More()) {
    const curFace = scope.track(faceExp.Current());
    if (curFace && !curFace.IsNull()) {
      faceTable.getOrCreate(curFace, (id) => ({ id, shape: curFace }));
    }
    faceExp.Next();
  }

  const edgeTable = new TopoShapeTable<{ id: number; shape: TopoDS_Shape; rec: EdgeUsageRecord }>();
  const degeneratedTable = new TopoShapeTable<{ id: number; shape: TopoDS_Shape }>();
  const vertexTable = new TopoShapeTable<{
    id: number;
    shape: TopoDS_Shape;
    rec: VertexUsageRecord;
  }>();

  for (const faceEntry of faceTable.entries) {
    const faceId = faceEntry.id;
    const face = scope.track(oc.TopoDS.Face_1(faceEntry.shape));

    // 記錄該面上所有出現的頂點（包含極點退化處的頂點）
    const fvExp = scope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (fvExp.More()) {
      const vRaw = scope.track(fvExp.Current());
      if (vRaw && !vRaw.IsNull()) {
        const vCast = scope.track(oc.TopoDS.Vertex_1(vRaw));
        const vEntry = vertexTable.getOrCreate(vCast, (id) => ({
          id,
          shape: vCast,
          rec: {
            id,
            vertex: vCast,
            incidentFaceIds: new Set<number>(),
            incidentEdgeIds: new Set<number>(),
          },
        }));
        vEntry.rec.incidentFaceIds.add(faceId);
      }
      fvExp.Next();
    }

    // 走訪該面上所有邊（TopExp_Explorer 自動將 Face/Wire/Edge Orientation 合成為真實有向邊）
    const faceEdgeUsage = new Map<number, { forward: number; reversed: number; isSeam: boolean }>();
    const edgeExp = scope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (edgeExp.More()) {
      const eRaw = scope.track(edgeExp.Current());
      if (!eRaw || eRaw.IsNull()) {
        edgeExp.Next();
        continue;
      }
      const edge = scope.track(oc.TopoDS.Edge_1(eRaw));
      if (isEdgeDegenerated(oc, edge)) {
        degeneratedTable.getOrCreate(edge, (id) => ({ id, shape: edge }));
        edgeExp.Next();
        continue;
      }

      const ori = getShapeOrientation(edge);
      // 位於單一面內部的 TopAbs_INTERNAL / TopAbs_EXTERNAL 輔助邊不屬流形邊界邊，不參與配對計數
      if (ori === internalEnum || ori === externalEnum) {
        edgeExp.Next();
        continue;
      }

      const seamOnFace = isEdgeClosedOnFace(oc, edge, face);
      const eEntry = edgeTable.getOrCreate(edge, (id) => ({
        id,
        shape: edge,
        rec: {
          id,
          edge,
          forward: 0,
          reversed: 0,
          otherOrientation: 0,
          isSeam: false,
          incidentFaceIds: new Set<number>(),
        },
      }));

      if (seamOnFace) {
        eEntry.rec.isSeam = true;
      }
      eEntry.rec.incidentFaceIds.add(faceId);

      if (ori === forwardEnum) {
        eEntry.rec.forward++;
      } else if (ori === reversedEnum) {
        eEntry.rec.reversed++;
      } else {
        eEntry.rec.otherOrientation++;
      }

      const localUsage = faceEdgeUsage.get(eEntry.id) ?? {
        forward: 0,
        reversed: 0,
        isSeam: seamOnFace,
      };
      if (seamOnFace) localUsage.isSeam = true;
      if (ori === forwardEnum) localUsage.forward++;
      else if (ori === reversedEnum) localUsage.reversed++;
      faceEdgeUsage.set(eEntry.id, localUsage);

      edgeExp.Next();
    }

    // 標記同面出現兩次（一正一反）之週期面接縫邊，並建立非退化邊 -> 頂點連結
    for (const [edgeId, usage] of faceEdgeUsage.entries()) {
      const eRec = edgeTable.entries[edgeId].rec;
      if (usage.isSeam || (usage.forward === 1 && usage.reversed === 1)) {
        eRec.isSeam = true;
      }
    }
  }

  // 為每條唯一非退化邊建立頂點關聯（用於頂點星狀鄰域連通性分析）
  if (checkPinchVertices) {
    for (const eEntry of edgeTable.entries) {
      const evExp = scope.track(
        new oc.TopExp_Explorer_2(
          eEntry.shape,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (evExp.More()) {
        const vRaw = scope.track(evExp.Current());
        if (vRaw && !vRaw.IsNull()) {
          const vCast = scope.track(oc.TopoDS.Vertex_1(vRaw));
          const vEntry = vertexTable.getOrCreate(vCast, (id) => ({
            id,
            shape: vCast,
            rec: {
              id,
              vertex: vCast,
              incidentFaceIds: new Set<number>(),
              incidentEdgeIds: new Set<number>(),
            },
          }));
          vEntry.rec.incidentEdgeIds.add(eEntry.id);
        }
        evExp.Next();
      }
    }
  }

  let seamEdgesDetected = 0;
  let manifoldEdges = 0;
  let openEdges = 0;
  let sameOrientationEdges = 0;
  let nonManifoldEdges = 0;

  for (const eEntry of edgeTable.entries) {
    const rec = eEntry.rec;
    if (rec.isSeam) {
      seamEdgesDetected++;
    }
    const total = rec.forward + rec.reversed + rec.otherOrientation;
    if (total === 1) {
      if (rec.isSeam) {
        // 若 IsClosed_2 明確宣告該邊為週期面自閉接縫邊，即使單次走訪亦視作閉合接縫邊而非開邊
        manifoldEdges++;
      } else {
        openEdges++;
      }
    } else if (total === 2) {
      if (rec.forward === 1 && rec.reversed === 1) {
        manifoldEdges++;
      } else {
        sameOrientationEdges++;
      }
    } else if (total > 2) {
      nonManifoldEdges++;
    }
  }

  let pinchVertices = 0;
  if (checkPinchVertices) {
    const edgeRecords = edgeTable.entries.map((e) => e.rec);
    for (const vEntry of vertexTable.entries) {
      const vRec = vEntry.rec;
      if (vRec.incidentFaceIds.size < 2) {
        continue;
      }
      const components = countConnectedComponentsOnVertexStar(
        vRec.incidentFaceIds,
        vRec.incidentEdgeIds,
        edgeRecords
      );
      if (components > 1) {
        pinchVertices++;
      }
    }
  }

  return {
    faceCount: faceTable.entries.length,
    edgeSummary: {
      totalUniqueEdges: edgeTable.entries.length,
      degeneratedEdgesSkipped: degeneratedTable.entries.length,
      seamEdgesDetected,
      manifoldEdges,
      openEdges,
      sameOrientationEdges,
      nonManifoldEdges,
    },
    vertexSummary: {
      totalUniqueVertices: vertexTable.entries.length,
      pinchVertices,
    },
  };
}

/**
 * 檢查單一 `TopoDS_Solid` 之拓撲合法性、淨體積、殼層數、非退化邊有向使用與捏合頂點。
 */
export function validateSolidTopology(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope,
  options?: ValidateSolidOptions
): SolidTopologyValidation {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'validateSolidTopology',
      'VALIDATION',
      'geometryValidation',
      () => validateSolidTopologyImpl(oc, solid, scope, options),
      {
        inputShapes: [solid],
        params: {
          solidIndex: options?.solidIndex ?? 0,
          knownBrepValid: options?.knownBrepValid ?? false,
        },
      }
    );
  }
  return validateSolidTopologyImpl(oc, solid, scope, options);
}

function validateSolidTopologyImpl(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope,
  options?: ValidateSolidOptions
): SolidTopologyValidation {
  void scope;
  const solidIndex = options?.solidIndex ?? 0;
  const allowMultipleShellsPerSolid = options?.allowMultipleShellsPerSolid ?? true;
  const minPositiveVolumeMm3 = options?.minPositiveVolumeMm3 ?? DEFAULT_MIN_POSITIVE_VOLUME_MM3;

  const localScope = new OCCTScope();
  try {
    const reasons: GeometryValidationReason[] = [];
    if (!solid || solid.IsNull()) {
      return {
        solidIndex,
        valid: false,
        reasons: ['NULL_OR_EMPTY'],
        brepValid: false,
        shellCount: 0,
        faceCount: 0,
        signedVolume: 0,
        edgeSummary: emptyEdgeSummary(),
        vertexSummary: emptyVertexSummary(),
      };
    }

    const typedSolid = localScope.track(oc.TopoDS.Solid_1(solid));
    const shells = collectUniqueSubShapes(
      oc,
      typedSolid,
      oc.TopAbs_ShapeEnum.TopAbs_SHELL,
      localScope
    );
    const shellCount = shells.length;
    // 確保每個殼層皆可正確轉型（驗證結構完整）
    for (const sh of shells) {
      localScope.track(oc.TopoDS.Shell_1(sh));
    }

    const { faceCount, edgeSummary, vertexSummary } = analyzeEdgesAndVertices(
      oc,
      typedSolid,
      localScope,
      true
    );

    const brepValid =
      options?.knownBrepValid !== undefined
        ? options.knownBrepValid
        : checkBRepValid(oc, typedSolid, localScope);
    const signedVolume = faceCount > 0 ? computeSignedVolume(oc, typedSolid, localScope) : 0;

    if (faceCount === 0) {
      addUniqueReason(reasons, 'NO_FACES');
    }
    if (!brepValid) {
      addUniqueReason(reasons, 'BREP_CHECK_INVALID');
    }
    if (!Number.isFinite(signedVolume) || signedVolume <= minPositiveVolumeMm3) {
      addUniqueReason(reasons, 'NON_POSITIVE_VOLUME');
    }
    if (!allowMultipleShellsPerSolid && shellCount > 1) {
      addUniqueReason(reasons, 'MULTIPLE_SHELLS_NOT_ALLOWED');
    }
    if (edgeSummary.openEdges > 0) {
      addUniqueReason(reasons, 'OPEN_EDGE');
    }
    if (edgeSummary.sameOrientationEdges > 0) {
      addUniqueReason(reasons, 'SAME_ORIENTATION_EDGE');
    }
    if (edgeSummary.nonManifoldEdges > 0) {
      addUniqueReason(reasons, 'NON_MANIFOLD_EDGE');
    }
    if (vertexSummary.pinchVertices > 0) {
      addUniqueReason(reasons, 'PINCH_VERTEX');
    }

    return {
      solidIndex,
      valid: reasons.length === 0,
      reasons,
      brepValid,
      shellCount,
      faceCount,
      signedVolume: Number.isFinite(signedVolume) ? signedVolume : 0,
      edgeSummary,
      vertexSummary,
    };
  } finally {
    localScope.dispose();
  }
}

/**
 * 檢查多實體集合中是否存在跨實體共用之非退化邊或頂點（零厚度接觸：外切圓柱、共點方塊、共邊方塊）。
 */
export function detectCrossSolidContact(
  oc: OpenCascadeInstance,
  solids: ReadonlyArray<TopoDS_Shape>,
  scope: OCCTScope
): CrossSolidContactReport {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'detectCrossSolidContact',
      'VALIDATION',
      'geometryValidation',
      () => detectCrossSolidContactImpl(oc, solids, scope),
      {
        inputShapes: [...solids],
        params: { solidCount: solids.length },
      }
    );
  }
  return detectCrossSolidContactImpl(oc, solids, scope);
}

function detectCrossSolidContactImpl(
  oc: OpenCascadeInstance,
  solids: ReadonlyArray<TopoDS_Shape>,
  scope: OCCTScope
): CrossSolidContactReport {
  void scope;
  if (solids.length < 2) {
    return {
      checked: false,
      sharedEdgesAcrossSolids: 0,
      sharedVerticesAcrossSolids: 0,
      hasZeroThicknessContact: false,
    };
  }

  const localScope = new OCCTScope();
  try {
    const globalEdgeUsage = new TopoShapeTable<{
      id: number;
      shape: TopoDS_Shape;
      solidCount: number;
    }>();
    const globalVertexUsage = new TopoShapeTable<{
      id: number;
      shape: TopoDS_Shape;
      solidCount: number;
    }>();

    for (const solid of solids) {
      if (!solid || solid.IsNull()) continue;

      const seenEdges = new TopoShapeTable<{ id: number; shape: TopoDS_Shape }>();
      const eExp = localScope.track(
        new oc.TopExp_Explorer_2(
          solid,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (eExp.More()) {
        const eRaw = localScope.track(eExp.Current());
        if (eRaw && !eRaw.IsNull()) {
          const edge = localScope.track(oc.TopoDS.Edge_1(eRaw));
          if (!isEdgeDegenerated(oc, edge) && !seenEdges.has(edge)) {
            seenEdges.getOrCreate(edge, (id) => ({ id, shape: edge }));
            const gEntry = globalEdgeUsage.getOrCreate(edge, (id) => ({
              id,
              shape: edge,
              solidCount: 0,
            }));
            gEntry.solidCount++;
          }
        }
        eExp.Next();
      }

      const seenVertices = new TopoShapeTable<{ id: number; shape: TopoDS_Shape }>();
      const vExp = localScope.track(
        new oc.TopExp_Explorer_2(
          solid,
          oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (vExp.More()) {
        const vRaw = localScope.track(vExp.Current());
        if (vRaw && !vRaw.IsNull()) {
          const vertex = localScope.track(oc.TopoDS.Vertex_1(vRaw));
          if (!seenVertices.has(vertex)) {
            seenVertices.getOrCreate(vertex, (id) => ({ id, shape: vertex }));
            const gEntry = globalVertexUsage.getOrCreate(vertex, (id) => ({
              id,
              shape: vertex,
              solidCount: 0,
            }));
            gEntry.solidCount++;
          }
        }
        vExp.Next();
      }
    }

    const sharedEdgesAcrossSolids = globalEdgeUsage.entries.filter((e) => e.solidCount > 1).length;
    const sharedVerticesAcrossSolids = globalVertexUsage.entries.filter(
      (v) => v.solidCount > 1
    ).length;

    return {
      checked: true,
      sharedEdgesAcrossSolids,
      sharedVerticesAcrossSolids,
      hasZeroThicknessContact: sharedEdgesAcrossSolids > 0 || sharedVerticesAcrossSolids > 0,
    };
  } finally {
    localScope.dispose();
  }
}

function resolveIntent(intent?: GeometryValidationIntent): ResolvedGeometryValidationIntent {
  return {
    expectedKind: intent?.expectedKind ?? 'SOLID',
    operation: intent?.operation ?? 'GENERAL',
    ...(intent?.expectedSolidCount !== undefined
      ? { expectedSolidCount: intent.expectedSolidCount }
      : {}),
    allowEmpty: intent?.allowEmpty ?? false,
    allowMultipleShellsPerSolid: intent?.allowMultipleShellsPerSolid ?? true,
    forbidCrossSolidContact: intent?.forbidCrossSolidContact ?? true,
    minPositiveVolumeMm3: intent?.minPositiveVolumeMm3 ?? DEFAULT_MIN_POSITIVE_VOLUME_MM3,
  };
}

function matchesSolidCountExpectation(
  solidCount: number,
  expectation: SolidCountExpectation
): boolean {
  if (typeof expectation === 'number') {
    return solidCount === expectation;
  }
  if (expectation.min !== undefined && solidCount < expectation.min) {
    return false;
  }
  if (expectation.max !== undefined && solidCount > expectation.max) {
    return false;
  }
  return true;
}

/**
 * 統一幾何與拓撲驗證入口：依據 `GeometryValidationIntent` 驗證任意 OCCT 形體並回傳結構化報告。
 */
export function validateGeometry(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  scope: OCCTScope,
  intent?: GeometryValidationIntent
): GeometryValidationReport {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'validateGeometry',
      'VALIDATION',
      'geometryValidation',
      () => validateGeometryImpl(oc, shape, scope, intent),
      {
        ...(shape ? { inputShapes: [shape] } : {}),
        params: {
          expectedKind: intent?.expectedKind ?? 'SOLID',
          operation: intent?.operation ?? 'GENERAL',
          allowEmpty: intent?.allowEmpty ?? false,
          forbidCrossSolidContact: intent?.forbidCrossSolidContact ?? true,
        },
      }
    );
  }
  return validateGeometryImpl(oc, shape, scope, intent);
}

function tryValidateGeometryWithCppDiagnostics(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  localScope: OCCTScope,
  resolved: ResolvedGeometryValidationIntent,
  intent?: GeometryValidationIntent
): GeometryValidationReport | null {
  if (resolved.expectedKind === 'SURFACE') {
    return null;
  }
  const facade = oc.FwcKernelFacade;
  if (
    !facade ||
    typeof facade.InspectShapeDiagnostics !== 'function' ||
    typeof facade.WriteBinShape !== 'function'
  ) {
    return null;
  }
  if (
    resolved.expectedSolidCount !== undefined &&
    !matchesSolidCountExpectation(1, resolved.expectedSolidCount)
  ) {
    return null;
  }

  const minFacesThreshold = intent?.minFacesForCppDiagnostics ?? CPP_DIAG_MIN_FACES;
  const cachedMetrics =
    getActiveImmutableSolidMetricsCache()?.get(shape) ??
    getPersistentImmutableSolidMetrics(shape);
  const knownBrepValid = intent?.knownBrepValid === true || cachedMetrics?.brepValid === true;
  const knownSignedVol =
    intent?.knownSingleSolidSignedVolume !== undefined &&
    Number.isFinite(intent.knownSingleSolidSignedVolume)
      ? intent.knownSingleSolidSignedVolume
      : cachedMetrics?.signedVolume !== undefined && Number.isFinite(cachedMetrics.signedVolume)
        ? cachedMetrics.signedVolume
        : undefined;

  // 若呼叫端未顯式覆寫測試門檻，且 BRepCheck 與體積皆已快取，JS 單純拓撲走訪遠快於 C++ 重算 BRepCheck + FreeBounds
  if (
    intent?.minFacesForCppDiagnostics === undefined &&
    knownBrepValid &&
    knownSignedVol !== undefined
  ) {
    return null;
  }

  let payload: CppShapeDiagnosticsPayload;
  try {
    const binBuf = localScope.track(facade.WriteBinShape(shape));
    if (
      !binBuf ||
      (typeof binBuf.ByteLength === 'function' && binBuf.ByteLength() === 0)
    ) {
      return null;
    }
    const diagRes = localScope.track(facade.InspectShapeDiagnostics(binBuf, 1e-3));
    if (!diagRes || !diagRes.IsOk() || !diagRes.IsValid()) {
      return null;
    }
    const rawJson = diagRes.DiagnosticsJson();
    if (!rawJson) {
      return null;
    }
    payload = JSON.parse(rawJson) as CppShapeDiagnosticsPayload;
  } catch {
    return null;
  }

  if (
    !payload ||
    payload.isValid !== true ||
    payload.solidCount !== 1 ||
    payload.shellCount !== 1 ||
    payload.islandCount !== 1 ||
    !Number.isFinite(payload.faceCount) ||
    payload.faceCount < minFacesThreshold ||
    payload.totalIssueCount !== 0 ||
    !payload.edgeIncidence ||
    payload.edgeIncidence.inc0 !== 0 ||
    payload.edgeIncidence.inc1Free !== 0 ||
    payload.edgeIncidence.incGe3NonManifold !== 0 ||
    !payload.freeBounds ||
    Boolean(payload.freeBounds.error) ||
    payload.freeBounds.closedLoopCount !== 0 ||
    payload.freeBounds.openLoopCount !== 0 ||
    !Array.isArray(payload.solids) ||
    payload.solids.length !== 1 ||
    payload.solids[0].orientation !== 'FORWARD'
  ) {
    return null;
  }

  const cppVol = payload.solids[0].volume;
  const signedVolume =
    knownSignedVol !== undefined
      ? knownSignedVol
      : !Number.isFinite(cppVol) || cppVol < 10
        ? computeSignedVolume(oc, shape, localScope)
        : cppVol;

  if (!Number.isFinite(signedVolume) || signedVolume <= resolved.minPositiveVolumeMm3) {
    return null;
  }

  const edgeSummary: EdgeTopologySummary = {
    totalUniqueEdges: payload.edgeCount,
    degeneratedEdgesSkipped: 0,
    seamEdgesDetected: 0,
    manifoldEdges: payload.edgeIncidence.inc2Manifold,
    openEdges: 0,
    sameOrientationEdges: 0,
    nonManifoldEdges: 0,
  };
  const vertexSummary: VertexTopologySummary = {
    totalUniqueVertices: payload.vertexCount,
    pinchVertices: 0,
  };
  const crossSolidContact: CrossSolidContactReport = {
    checked: false,
    sharedEdgesAcrossSolids: 0,
    sharedVerticesAcrossSolids: 0,
    hasZeroThicknessContact: false,
  };

  const patch: ImmutableSolidMetricsPatch = {
    signedVolume,
    volume: Math.abs(signedVolume),
    brepValid: true,
  };
  getActiveImmutableSolidMetricsCache()?.set(oc, shape, patch);
  setPersistentImmutableSolidMetrics(shape, patch);

  return {
    valid: true,
    reasons: [],
    intent: resolved,
    isEmpty: false,
    brepValid: true,
    solidCount: 1,
    faceCount: payload.faceCount,
    totalVolume: signedVolume,
    solids: [
      {
        solidIndex: 0,
        valid: true,
        reasons: [],
        brepValid: true,
        shellCount: 1,
        faceCount: payload.faceCount,
        signedVolume,
        edgeSummary,
        vertexSummary,
      },
    ],
    edgeSummary,
    vertexSummary,
    crossSolidContact,
  };
}

function validateGeometryImpl(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  scope: OCCTScope,
  intent?: GeometryValidationIntent
): GeometryValidationReport {
  void scope;
  const resolved = resolveIntent(intent);
  const localScope = new OCCTScope();

  try {
    const reasons: GeometryValidationReason[] = [];
    const emptyCrossContact: CrossSolidContactReport = {
      checked: false,
      sharedEdgesAcrossSolids: 0,
      sharedVerticesAcrossSolids: 0,
      hasZeroThicknessContact: false,
    };

    if (!shape || shape.IsNull()) {
      if (!resolved.allowEmpty) {
        addUniqueReason(reasons, 'NULL_OR_EMPTY');
      } else if (
        resolved.expectedSolidCount !== undefined &&
        !matchesSolidCountExpectation(0, resolved.expectedSolidCount)
      ) {
        addUniqueReason(reasons, 'UNEXPECTED_SOLID_COUNT');
      }
      return {
        valid: reasons.length === 0,
        reasons,
        intent: resolved,
        isEmpty: true,
        brepValid: false,
        solidCount: 0,
        faceCount: 0,
        totalVolume: 0,
        solids: [],
        edgeSummary: emptyEdgeSummary(),
        vertexSummary: emptyVertexSummary(),
        crossSolidContact: emptyCrossContact,
      };
    }

    const cppReport = tryValidateGeometryWithCppDiagnostics(
      oc,
      shape,
      localScope,
      resolved,
      intent
    );
    if (cppReport) {
      return cppReport;
    }

    return validateGeometryLegacyFallback(oc, shape, localScope, intent);
  } finally {
    localScope.dispose();
  }
}

/**
 * 保留原有 JS `TopExp_Explorer` 逐面／逐邊拓撲驗證實作，作為舊版 WASM 或非快路徑案件的安全退回。
 */
export function validateGeometryLegacyFallback(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | null | undefined,
  scope: OCCTScope,
  intent?: GeometryValidationIntent
): GeometryValidationReport {
  void scope;
  const resolved = resolveIntent(intent);
  const localScope = new OCCTScope();

  try {
    const reasons: GeometryValidationReason[] = [];
    const emptyCrossContact: CrossSolidContactReport = {
      checked: false,
      sharedEdgesAcrossSolids: 0,
      sharedVerticesAcrossSolids: 0,
      hasZeroThicknessContact: false,
    };

    if (!shape || shape.IsNull()) {
      if (!resolved.allowEmpty) {
        addUniqueReason(reasons, 'NULL_OR_EMPTY');
      } else if (
        resolved.expectedSolidCount !== undefined &&
        !matchesSolidCountExpectation(0, resolved.expectedSolidCount)
      ) {
        addUniqueReason(reasons, 'UNEXPECTED_SOLID_COUNT');
      }
      return {
        valid: reasons.length === 0,
        reasons,
        intent: resolved,
        isEmpty: true,
        brepValid: false,
        solidCount: 0,
        faceCount: 0,
        totalVolume: 0,
        solids: [],
        edgeSummary: emptyEdgeSummary(),
        vertexSummary: emptyVertexSummary(),
        crossSolidContact: emptyCrossContact,
      };
    }

    const solidShapes = collectUniqueSubShapes(
      oc,
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      localScope
    );
    const solidEnum = getNumericEnum(oc.TopAbs_ShapeEnum?.TopAbs_SOLID);
    const isSingleSolidDirect = (() => {
      if (solidShapes.length !== 1) return false;
      const shapeTypeNum = getNumericEnum(shape.ShapeType?.());
      if (solidEnum !== undefined && shapeTypeNum === solidEnum) return true;
      const hasOrphanSubShape = (toFind: number): boolean => {
        const exp = localScope.track(
          new oc.TopExp_Explorer_2(shape, toFind, oc.TopAbs_ShapeEnum.TopAbs_SOLID)
        );
        return exp.More();
      };
      return (
        !hasOrphanSubShape(oc.TopAbs_ShapeEnum.TopAbs_FACE) &&
        !hasOrphanSubShape(oc.TopAbs_ShapeEnum.TopAbs_EDGE) &&
        !hasOrphanSubShape(oc.TopAbs_ShapeEnum.TopAbs_VERTEX)
      );
    })();
    const shouldCheckPinchOnGlobal =
      resolved.expectedKind !== 'SURFACE' && (solidShapes.length === 0 || isSingleSolidDirect);
    const globalTopology = analyzeEdgesAndVertices(
      oc,
      isSingleSolidDirect ? solidShapes[0] : shape,
      localScope,
      shouldCheckPinchOnGlobal
    );
    const solidCount = solidShapes.length;
    const faceCount = globalTopology.faceCount;
    const isEmpty = solidCount === 0 && faceCount === 0;

    if (isEmpty) {
      if (!resolved.allowEmpty) {
        addUniqueReason(reasons, 'NULL_OR_EMPTY');
      } else if (
        resolved.expectedSolidCount !== undefined &&
        !matchesSolidCountExpectation(0, resolved.expectedSolidCount)
      ) {
        addUniqueReason(reasons, 'UNEXPECTED_SOLID_COUNT');
      }
      return {
        valid: reasons.length === 0,
        reasons,
        intent: resolved,
        isEmpty: true,
        brepValid: false,
        solidCount: 0,
        faceCount: 0,
        totalVolume: 0,
        solids: [],
        edgeSummary: emptyEdgeSummary(),
        vertexSummary: emptyVertexSummary(),
        crossSolidContact: emptyCrossContact,
      };
    }

    const brepValid =
      intent?.knownBrepValid === true ? true : checkBRepValid(oc, shape, localScope);

    // 曲面模式 (SURFACE)：允許開放邊界，但必須有面、BRepCheck 有效且無非流形邊
    if (resolved.expectedKind === 'SURFACE') {
      if (faceCount === 0) {
        addUniqueReason(reasons, 'NO_FACES');
      }
      if (!brepValid) {
        addUniqueReason(reasons, 'BREP_CHECK_INVALID');
      }
      if (globalTopology.edgeSummary.nonManifoldEdges > 0) {
        addUniqueReason(reasons, 'NON_MANIFOLD_EDGE');
      }
      if (
        resolved.expectedSolidCount !== undefined &&
        !matchesSolidCountExpectation(solidCount, resolved.expectedSolidCount)
      ) {
        addUniqueReason(reasons, 'UNEXPECTED_SOLID_COUNT');
      }
      return {
        valid: reasons.length === 0,
        reasons,
        intent: resolved,
        isEmpty: false,
        brepValid,
        solidCount,
        faceCount,
        totalVolume: 0,
        solids: [],
        edgeSummary: globalTopology.edgeSummary,
        vertexSummary: globalTopology.vertexSummary,
        crossSolidContact: emptyCrossContact,
      };
    }

    // 預期實體模式或 ANY：單一無游離子形體直接複用全域拓撲與 BRepCheck 結果，避免重複走訪與二次 BRepCheck_Analyzer
    const solidReports: SolidTopologyValidation[] = isSingleSolidDirect
      ? (() => {
          const typedSolid = localScope.track(oc.TopoDS.Solid_1(solidShapes[0]));
          const shells = collectUniqueSubShapes(
            oc,
            typedSolid,
            oc.TopAbs_ShapeEnum.TopAbs_SHELL,
            localScope
          );
          for (const sh of shells) {
            localScope.track(oc.TopoDS.Shell_1(sh));
          }
          const shellCount = shells.length;
          const hasKnownSingleSolidVol =
            intent?.knownSingleSolidSignedVolume !== undefined &&
            Number.isFinite(intent.knownSingleSolidSignedVolume);
          const signedVolume =
            faceCount > 0
              ? hasKnownSingleSolidVol
                ? intent.knownSingleSolidSignedVolume!
                : computeSignedVolume(oc, typedSolid, localScope)
              : 0;
          const solidReasons: GeometryValidationReason[] = [];
          if (faceCount === 0) {
            addUniqueReason(solidReasons, 'NO_FACES');
          }
          if (!brepValid) {
            addUniqueReason(solidReasons, 'BREP_CHECK_INVALID');
          }
          if (!Number.isFinite(signedVolume) || signedVolume <= resolved.minPositiveVolumeMm3) {
            addUniqueReason(solidReasons, 'NON_POSITIVE_VOLUME');
          }
          if (!resolved.allowMultipleShellsPerSolid && shellCount > 1) {
            addUniqueReason(solidReasons, 'MULTIPLE_SHELLS_NOT_ALLOWED');
          }
          if (globalTopology.edgeSummary.openEdges > 0) {
            addUniqueReason(solidReasons, 'OPEN_EDGE');
          }
          if (globalTopology.edgeSummary.sameOrientationEdges > 0) {
            addUniqueReason(solidReasons, 'SAME_ORIENTATION_EDGE');
          }
          if (globalTopology.edgeSummary.nonManifoldEdges > 0) {
            addUniqueReason(solidReasons, 'NON_MANIFOLD_EDGE');
          }
          if (globalTopology.vertexSummary.pinchVertices > 0) {
            addUniqueReason(solidReasons, 'PINCH_VERTEX');
          }
          return [
            {
              solidIndex: 0,
              valid: solidReasons.length === 0,
              reasons: solidReasons,
              brepValid,
              shellCount,
              faceCount,
              signedVolume: Number.isFinite(signedVolume) ? signedVolume : 0,
              edgeSummary: globalTopology.edgeSummary,
              vertexSummary: globalTopology.vertexSummary,
            },
          ];
        })()
      : solidShapes.map((s, idx) =>
          validateSolidTopology(oc, s, localScope, {
            solidIndex: idx,
            allowMultipleShellsPerSolid: resolved.allowMultipleShellsPerSolid,
            minPositiveVolumeMm3: resolved.minPositiveVolumeMm3,
            // OCCT BRepCheck_Analyzer(shape, true) 為遞迴檢驗；外層通過時所有子實體必合法
            ...(brepValid ? { knownBrepValid: true } : {}),
          })
        );

    const crossSolidContact = detectCrossSolidContact(oc, solidShapes, localScope);
    const totalVolume = solidReports.reduce((acc, s) => acc + s.signedVolume, 0);

    // 頂點彙總以各實體捏合頂點總和為準（保留單體內捏合頂點偵測結果）
    const totalPinchVertices =
      solidReports.length > 0
        ? solidReports.reduce((acc, s) => acc + s.vertexSummary.pinchVertices, 0)
        : globalTopology.vertexSummary.pinchVertices;
    const vertexSummary: VertexTopologySummary = {
      totalUniqueVertices: globalTopology.vertexSummary.totalUniqueVertices,
      pinchVertices: totalPinchVertices,
    };

    if (!brepValid) {
      addUniqueReason(reasons, 'BREP_CHECK_INVALID');
    }

    // 檢查實體數量意圖
    if (resolved.expectedSolidCount !== undefined) {
      if (!matchesSolidCountExpectation(solidCount, resolved.expectedSolidCount)) {
        addUniqueReason(reasons, 'UNEXPECTED_SOLID_COUNT');
      }
    } else if (resolved.expectedKind === 'SOLID') {
      if (solidCount !== 1) {
        addUniqueReason(reasons, 'UNEXPECTED_SOLID_COUNT');
      }
    } else if (resolved.expectedKind === 'MULTI_SOLID') {
      if (solidCount < 1) {
        addUniqueReason(reasons, 'UNEXPECTED_SOLID_COUNT');
      }
    }

    if (solidCount === 0) {
      // 有面但無 Solid（例如單張開放平面或未閉合殼層）
      if (resolved.expectedKind === 'ANY') {
        if (globalTopology.edgeSummary.nonManifoldEdges > 0) {
          addUniqueReason(reasons, 'NON_MANIFOLD_EDGE');
        }
      } else {
        if (globalTopology.edgeSummary.openEdges > 0) {
          addUniqueReason(reasons, 'OPEN_EDGE');
        }
        if (globalTopology.edgeSummary.sameOrientationEdges > 0) {
          addUniqueReason(reasons, 'SAME_ORIENTATION_EDGE');
        }
        if (globalTopology.edgeSummary.nonManifoldEdges > 0) {
          addUniqueReason(reasons, 'NON_MANIFOLD_EDGE');
        }
      }
    } else {
      for (const sRep of solidReports) {
        for (const r of sRep.reasons) {
          addUniqueReason(reasons, r);
        }
      }

      if (resolved.forbidCrossSolidContact && crossSolidContact.checked) {
        if (crossSolidContact.sharedEdgesAcrossSolids > 0) {
          addUniqueReason(reasons, 'CROSS_SOLID_SHARED_EDGE');
          if (globalTopology.edgeSummary.nonManifoldEdges > 0) {
            addUniqueReason(reasons, 'NON_MANIFOLD_EDGE');
          }
        }
        if (crossSolidContact.sharedVerticesAcrossSolids > 0) {
          addUniqueReason(reasons, 'CROSS_SOLID_SHARED_VERTEX');
        }
      }
    }

    if (
      reasons.length === 0 &&
      brepValid === true &&
      solidCount > 0 &&
      Number.isFinite(totalVolume) &&
      totalVolume > 0
    ) {
      const activeCache = getActiveImmutableSolidMetricsCache();
      const topPatch: ImmutableSolidMetricsPatch = {
        volume: totalVolume,
        brepValid: true,
        ...(isSingleSolidDirect && solidReports.length === 1
          ? { signedVolume: solidReports[0].signedVolume }
          : {}),
      };
      activeCache?.set(oc, shape, topPatch);
      setPersistentImmutableSolidMetrics(shape, topPatch);

      for (let i = 0; i < solidShapes.length && i < solidReports.length; i++) {
        const sRep = solidReports[i];
        if (sRep.valid && sRep.brepValid && Number.isFinite(sRep.signedVolume) && sRep.signedVolume > 0) {
          const sPatch: ImmutableSolidMetricsPatch = {
            signedVolume: sRep.signedVolume,
            volume: Math.abs(sRep.signedVolume),
            brepValid: true,
          };
          activeCache?.set(oc, solidShapes[i], sPatch);
          setPersistentImmutableSolidMetrics(solidShapes[i], sPatch);
        }
      }
    }

    return {
      valid: reasons.length === 0,
      reasons,
      intent: resolved,
      isEmpty: false,
      brepValid,
      solidCount,
      faceCount,
      totalVolume,
      solids: solidReports,
      edgeSummary: globalTopology.edgeSummary,
      vertexSummary,
      crossSolidContact,
    };
  } finally {
    localScope.dispose();
  }
}
