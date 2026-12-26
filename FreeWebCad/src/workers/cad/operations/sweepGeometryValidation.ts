/**
 * 掃掠幾何成品驗證契約（Sprint 5 — 任務 S5-4 / 計畫 5.3）
 * File: FreeWebCad/src/workers/cad/operations/sweepGeometryValidation.ts
 *
 * 職責：
 * 1. 提供統一三態結果契約 (`status: 'PASSED' | 'FAILED' | 'INCOMPLETE'`)，結構化回報
 *    `failureStage`、`offendingFaceIndices`、`offendingStationRange`、`collisionPoint`、
 *    `worstDeviation`、`warnings`、`reason`、`incompleteReason`。
 * 2. 實作兩項掃掠成品檢查：
 *    - 非相鄰區段自交檢查 (`NON_ADJACENT_SELF_INTERSECTION`)：
 *      先以各面緊密包圍盒 (`BRepBndLib.Add` + `Bnd_Box_1`) 篩選重疊候選面組，
 *      嚴格排除拓撲共邊／共頂點之相鄰面與合法閉合接縫（含 `BRep_Tool.IsClosed_2` 接縫邊
 *      與重合邊界接觸），再以 `BRepAlgoAPI_Section_3`（及 `BRepExtrema_DistShapeShape_2`
 *      距離／碰撞點輔助）判定真實穿透。
 *    - 單面內部反摺檢查 (`SINGLE_FACE_FOLD`)：
 *      於單一掃掠面裁切參數域 `U × V` 網格取樣 `BRepAdaptor_Surface_2.D1`，
 *      檢查法向點積翻轉（含局部二分複核以區分真實反摺與高扭轉光滑曲面）、
 *      局部雅可比符號反轉／退化褶皺與微三角形法向翻轉。
 * 3. 嚴禁吞錯：任何檢查拋出例外、缺少綁定或 `!IsDone()` 一律回報 `status: 'INCOMPLETE'`。
 * 4. 支援區分「預覽快速模式 (`previewMode: true`)」與「正式提交模式 (`previewMode: false`)」：
 *    預覽模式可標記省略高成本全域檢查並回傳 `incompleteReason`，但快速檢查失敗仍回報 `FAILED`。
 *
 * 嚴格遵守 GEMINI.md 鐵律二（OCCTScope 零洩漏）與 TypeScript Strict Mode（零 `any`）。
 */

import type { Vector3D } from '../../../types/math';
import type { FeatureValidationDiagnostic } from '../../../types/worker-rpc';
import type {
  BRepAdaptor_Surface,
  OpenCascadeInstance,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';

const SHAPE_HASH_BOUND = 1_000_003;

export type SweepValidationStatus = 'PASSED' | 'FAILED' | 'INCOMPLETE';

export type SweepSubCheckStatus = 'PASSED' | 'FAILED' | 'INCOMPLETE' | 'SKIPPED';

export type SweepValidationStage =
  | 'PRECHECK'
  | 'TOPOLOGY'
  | 'NON_ADJACENT_SELF_INTERSECTION'
  | 'SINGLE_FACE_FOLD'
  | 'PREVIEW_SKIPPED'
  | 'PASSED';

export type SweepExpectedTopologyKind = 'SURFACE' | 'SOLID' | 'ANY';

export interface SweepStationRange {
  startRatio: number;
  endRatio: number;
  startIndex?: number;
  endIndex?: number;
}

export interface SweepGeometryValidationReport {
  status: SweepValidationStatus;
  failureStage: SweepValidationStage;
  offendingFaceIndices: number[];
  offendingStationRange?: SweepStationRange;
  collisionPoint?: Vector3D;
  /** 最嚴重偏差量：單面反摺時為 `1 - minNormalDot`（0~2，越大越嚴重）；自交穿透時為邊界內深入距離（mm） */
  worstDeviation?: number;
  warnings: string[];
  reason?: string;
  incompleteReason?: string;
  isPreviewMode: boolean;
  checkedFaceCount: number;
  candidateFacePairsChecked: number;
  adjacentPairsSkipped: number;
  seamEdgesSkipped: number;
  selfIntersectionStatus: SweepSubCheckStatus;
  singleFaceFoldStatus: SweepSubCheckStatus;
  brepCheckStatus: SweepSubCheckStatus;
  brepValid: boolean;
  solidCount: number;
  faceCount: number;
}

export interface SweepGeometryValidationOptions {
  /** 是否為預覽快速模式（true 時可略過高成本全域自交與細網格反摺檢查，並回傳 incompleteReason） */
  previewMode?: boolean;
  /** 預期拓撲種類（預設 `'ANY'`） */
  expectedKind?: SweepExpectedTopologyKind;
  /** 是否執行非相鄰面自交檢查（正式模式預設 `true`；預覽模式預設 `false`） */
  enableSelfIntersectionCheck?: boolean;
  /** 是否執行單面內部反摺檢查（正式模式預設 `true`；預覽模式預設 `false`） */
  enableSingleFaceFoldCheck?: boolean;
  /** 若外層已對同形體通過 `BRepCheck_Analyzer(shape, true)`，可透傳 `true` 避免重複執行 */
  knownBrepValid?: boolean;
  /** 幾何容差（mm，預設 `1e-4`） */
  tolerance?: number;
  /** 自由曲面單面反摺 U 方向採樣格數（預設 `10`） */
  foldGridU?: number;
  /** 自由曲面單面反摺 V 方向採樣格數（預設 `10`） */
  foldGridV?: number;
  /** 預估總站點數（供回報 `offendingStationRange` 參考） */
  stationCount?: number;
}

export class SweepGeometryValidationError extends Error {
  public readonly report: SweepGeometryValidationReport;
  public readonly checkStatus: SweepValidationStatus;
  public diagnostic?: FeatureValidationDiagnostic;

  constructor(
    report: SweepGeometryValidationReport,
    prefix = '掃掠幾何驗證',
    diagnostic?: FeatureValidationDiagnostic
  ) {
    const detail = report.reason ?? report.incompleteReason ?? '未通過幾何完整性檢查。';
    const faceInfo =
      report.offendingFaceIndices.length > 0
        ? ` [faces=${report.offendingFaceIndices.join(',')}]`
        : '';
    super(`${prefix} [${report.status}/${report.failureStage}]${faceInfo}：${detail}`);
    this.name = 'SweepGeometryValidationError';
    this.report = report;
    this.checkStatus = report.status;
    this.diagnostic = diagnostic;
  }
}

interface AABB3D {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

interface FaceIndexEntry {
  index: number;
  face: TopoDS_Face;
  bbox: AABB3D | null;
  edgeBuckets: Map<number, TopoDS_Edge[]>;
  edges: TopoDS_Edge[];
  edgeCurves: SampledEdgePolyline[];
  seamEdgeCount: number;
  vertexBuckets: Map<number, TopoDS_Shape[]>;
}

interface SampledEdgePolyline {
  points: Vector3D[];
  bbox: AABB3D;
}

interface SurfaceGridSample {
  u: number;
  v: number;
  p: Vector3D;
  d1u: Vector3D;
  d1v: Vector3D;
  d1uLen: number;
  d1vLen: number;
  normal: Vector3D | null;
  sinAngle: number;
}

interface SingleFaceFoldOutcome {
  status: 'PASSED' | 'FAILED' | 'INCOMPLETE';
  offendingFaceIndices: number[];
  offendingStationRange?: SweepStationRange;
  collisionPoint?: Vector3D;
  worstDeviation?: number;
  warnings: string[];
  reason?: string;
  incompleteReason?: string;
}

interface SelfIntersectionOutcome {
  status: 'PASSED' | 'FAILED' | 'INCOMPLETE' | 'SKIPPED';
  candidateFacePairsChecked: number;
  adjacentPairsSkipped: number;
  seamEdgesSkipped: number;
  offendingFaceIndices: number[];
  offendingStationRange?: SweepStationRange;
  collisionPoint?: Vector3D;
  worstDeviation?: number;
  warnings: string[];
  reason?: string;
  incompleteReason?: string;
}

function getNumericEnumValue(raw: unknown): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'object' && raw !== null && 'value' in raw) {
    const val = (raw as { value: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return undefined;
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

function vecSub(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function vecCross(a: Vector3D, b: Vector3D): Vector3D {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function vecDot(a: Vector3D, b: Vector3D): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function vecLen(v: Vector3D): number {
  return Math.hypot(v.x, v.y, v.z);
}

function vecDist(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function isFiniteVec(v: Vector3D): boolean {
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

function distPointToSegment(p: Vector3D, a: Vector3D, b: Vector3D): number {
  const ab = vecSub(b, a);
  const lenSq = vecDot(ab, ab);
  if (lenSq <= 1e-18) return vecDist(p, a);
  const ap = vecSub(p, a);
  const t = Math.max(0, Math.min(1, vecDot(ap, ab) / lenSq));
  const proj: Vector3D = {
    x: a.x + ab.x * t,
    y: a.y + ab.y * t,
    z: a.z + ab.z * t,
  };
  return vecDist(p, proj);
}

function bboxOverlaps(a: AABB3D, b: AABB3D, margin: number): boolean {
  return (
    a.minX - margin <= b.maxX &&
    a.maxX + margin >= b.minX &&
    a.minY - margin <= b.maxY &&
    a.maxY + margin >= b.minY &&
    a.minZ - margin <= b.maxZ &&
    a.maxZ + margin >= b.minZ
  );
}

function pointInBBox(p: Vector3D, b: AABB3D, margin: number): boolean {
  return (
    p.x >= b.minX - margin &&
    p.x <= b.maxX + margin &&
    p.y >= b.minY - margin &&
    p.y <= b.maxY + margin &&
    p.z >= b.minZ - margin &&
    p.z <= b.maxZ + margin
  );
}

function computePointsBBox(points: readonly Vector3D[]): AABB3D {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

function getEdgeDegenerated(oc: OpenCascadeInstance, edge: TopoDS_Edge): boolean {
  if (typeof oc.BRep_Tool?.Degenerated !== 'function') return false;
  try {
    return Boolean(oc.BRep_Tool.Degenerated(edge));
  } catch {
    return false;
  }
}

function isEdgeSeamOnFace(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  face: TopoDS_Face
): boolean {
  if (typeof oc.BRep_Tool?.IsClosed_2 !== 'function') return false;
  try {
    return Boolean(oc.BRep_Tool.IsClosed_2(edge, face));
  } catch {
    return false;
  }
}

function insertIntoBucket<T extends TopoDS_Shape>(
  buckets: Map<number, T[]>,
  item: T
): boolean {
  const hash = getShapeHash(item);
  let bucket = buckets.get(hash);
  if (bucket) {
    if (bucket.some((existing) => isSameShape(existing, item))) {
      return false;
    }
    bucket.push(item);
    return true;
  }
  bucket = [item];
  buckets.set(hash, bucket);
  return true;
}

function bucketsShareSameShape<T extends TopoDS_Shape>(
  a: Map<number, T[]>,
  b: Map<number, T[]>
): boolean {
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  for (const [hash, listA] of smaller.entries()) {
    const listB = larger.get(hash);
    if (!listB) continue;
    for (const sa of listA) {
      for (const sb of listB) {
        if (isSameShape(sa, sb)) return true;
      }
    }
  }
  return false;
}

function sampleEdgePolyline(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  sampleCount: number,
  scope: OCCTScope
): SampledEdgePolyline | null {
  if (typeof oc.BRepAdaptor_Curve_2 !== 'function') return null;
  const local = new OCCTScope();
  try {
    const curve = local.track(new oc.BRepAdaptor_Curve_2(edge));
    const u0 = curve.FirstParameter();
    const u1 = curve.LastParameter();
    if (!Number.isFinite(u0) || !Number.isFinite(u1) || Math.abs(u1 - u0) <= 1e-12) {
      return null;
    }
    const pts: Vector3D[] = [];
    const steps = Math.max(2, sampleCount);
    for (let k = 0; k <= steps; k++) {
      const u = u0 + ((u1 - u0) * k) / steps;
      const gp = local.track(curve.Value(u));
      const p: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };
      if (isFiniteVec(p)) {
        pts.push(p);
      }
    }
    if (pts.length === 0) return null;
    return { points: pts, bbox: computePointsBBox(pts) };
  } catch {
    void scope;
    return null;
  } finally {
    local.dispose();
  }
}

function minDistancePointToFaceBoundaries(
  p: Vector3D,
  faceEntry: FaceIndexEntry,
  capMargin: number
): number {
  let minDist = Infinity;
  for (const poly of faceEntry.edgeCurves) {
    if (!pointInBBox(p, poly.bbox, Math.min(capMargin, minDist))) {
      continue;
    }
    if (poly.points.length === 1) {
      const d = vecDist(p, poly.points[0]);
      if (d < minDist) minDist = d;
      continue;
    }
    for (let k = 0; k + 1 < poly.points.length; k++) {
      const d = distPointToSegment(p, poly.points[k], poly.points[k + 1]);
      if (d < minDist) minDist = d;
    }
  }
  return minDist;
}

function computeFaceBBox(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): { bbox: AABB3D | null; warning?: string } {
  if (
    typeof oc.Bnd_Box_1 !== 'function' ||
    !oc.BRepBndLib ||
    typeof oc.BRepBndLib.Add !== 'function'
  ) {
    return { bbox: null, warning: '缺少 BRepBndLib.Add 或 Bnd_Box_1 綁定，無法建立面級緊密包圍盒。' };
  }
  const local = new OCCTScope();
  try {
    const box = local.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(face, box, false);
    if (box.IsVoid()) {
      return { bbox: null };
    }
    const cMin = local.track(box.CornerMin());
    const cMax = local.track(box.CornerMax());
    const bbox: AABB3D = {
      minX: cMin.X(),
      minY: cMin.Y(),
      minZ: cMin.Z(),
      maxX: cMax.X(),
      maxY: cMax.Y(),
      maxZ: cMax.Z(),
    };
    if (
      !Number.isFinite(bbox.minX) ||
      !Number.isFinite(bbox.minY) ||
      !Number.isFinite(bbox.minZ) ||
      !Number.isFinite(bbox.maxX) ||
      !Number.isFinite(bbox.maxY) ||
      !Number.isFinite(bbox.maxZ)
    ) {
      return { bbox: null };
    }
    return { bbox };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    void scope;
    return { bbox: null, warning: `BRepBndLib.Add 計算包圍盒拋出例外: ${msg}` };
  } finally {
    local.dispose();
  }
}

function buildFaceIndexEntries(
  oc: OpenCascadeInstance,
  faces: readonly TopoDS_Face[],
  scope: OCCTScope
): { entries: FaceIndexEntry[]; seamEdgesSkipped: number; bboxWarnings: string[] } {
  const entries: FaceIndexEntry[] = [];
  const bboxWarnings: string[] = [];
  let seamEdgesSkipped = 0;

  for (let i = 0; i < faces.length; i++) {
    const face = faces[i];
    const bboxRes = computeFaceBBox(oc, face, scope);
    if (bboxRes.warning) {
      bboxWarnings.push(`Face ${i}: ${bboxRes.warning}`);
    }

    const edgeBuckets = new Map<number, TopoDS_Edge[]>();
    const edges: TopoDS_Edge[] = [];
    let seamEdgeCount = 0;

    const eExp = scope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (eExp.More()) {
      const ce = scope.track(eExp.Current());
      const edge = scope.track(oc.TopoDS.Edge_1(ce));
      if (!getEdgeDegenerated(oc, edge)) {
        if (isEdgeSeamOnFace(oc, edge, face)) {
          seamEdgeCount++;
          seamEdgesSkipped++;
        }
        if (insertIntoBucket(edgeBuckets, edge)) {
          edges.push(edge);
        }
      }
      eExp.Next();
    }

    const vertexBuckets = new Map<number, TopoDS_Shape[]>();
    const vExp = scope.track(
      new oc.TopExp_Explorer_2(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_VERTEX,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (vExp.More()) {
      const cv = scope.track(vExp.Current());
      const vtx = scope.track(oc.TopoDS.Vertex_1(cv));
      insertIntoBucket(vertexBuckets, vtx);
      vExp.Next();
    }

    entries.push({
      index: i,
      face,
      bbox: bboxRes.bbox,
      edgeBuckets,
      edges,
      edgeCurves: [],
      seamEdgeCount,
      vertexBuckets,
    });
  }

  return { entries, seamEdgesSkipped, bboxWarnings };
}

function ensureFaceEdgeCurves(
  oc: OpenCascadeInstance,
  entry: FaceIndexEntry,
  scope: OCCTScope
): void {
  if (entry.edgeCurves.length > 0 || entry.edges.length === 0) return;
  for (const edge of entry.edges) {
    const poly = sampleEdgePolyline(oc, edge, 16, scope);
    if (poly) entry.edgeCurves.push(poly);
  }
}

function isAnalyticSurfaceType(oc: OpenCascadeInstance, typeVal: number): boolean {
  const st = oc.GeomAbs_SurfaceType;
  if (!st) return false;
  const analyticValues = [
    st.GeomAbs_Plane?.value,
    st.GeomAbs_Cylinder?.value,
    st.GeomAbs_Cone?.value,
    st.GeomAbs_Sphere?.value,
    st.GeomAbs_Torus?.value,
  ];
  return analyticValues.includes(typeVal);
}

function evaluateSurfaceSample(
  oc: OpenCascadeInstance,
  surf: BRepAdaptor_Surface,
  u: number,
  v: number,
  scope: OCCTScope
): SurfaceGridSample | null {
  if (typeof surf.D1 !== 'function') return null;
  const gp = scope.track(new oc.gp_Pnt_1());
  const gdu = scope.track(new oc.gp_Vec_1());
  const gdv = scope.track(new oc.gp_Vec_1());
  surf.D1(u, v, gp, gdu, gdv);

  const p: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };
  const d1u: Vector3D = { x: gdu.X(), y: gdu.Y(), z: gdu.Z() };
  const d1v: Vector3D = { x: gdv.X(), y: gdv.Y(), z: gdv.Z() };
  if (!isFiniteVec(p) || !isFiniteVec(d1u) || !isFiniteVec(d1v)) {
    return null;
  }
  const d1uLen = vecLen(d1u);
  const d1vLen = vecLen(d1v);
  const nRaw = vecCross(d1u, d1v);
  const nLen = vecLen(nRaw);
  const denom = d1uLen * d1vLen;
  const sinAngle = denom > 1e-18 ? Math.min(1, nLen / denom) : 0;
  const normal =
    nLen > 1e-12
      ? { x: nRaw.x / nLen, y: nRaw.y / nLen, z: nRaw.z / nLen }
      : null;

  return { u, v, p, d1u, d1v, d1uLen, d1vLen, normal, sinAngle };
}

function verifyNormalFlipWithBisection(
  oc: OpenCascadeInstance,
  surf: BRepAdaptor_Surface,
  a: SurfaceGridSample,
  b: SurfaceGridSample,
  maxDepth: number,
  scope: OCCTScope
): { confirmedFlip: boolean; minDot: number; point: Vector3D; u: number; v: number } {
  if (!a.normal || !b.normal) {
    return {
      confirmedFlip: false,
      minDot: 1,
      point: a.p,
      u: (a.u + b.u) * 0.5,
      v: (a.v + b.v) * 0.5,
    };
  }
  const directDot = vecDot(a.normal, b.normal);
  if (directDot >= 0.25) {
    return {
      confirmedFlip: false,
      minDot: directDot,
      point: a.p,
      u: (a.u + b.u) * 0.5,
      v: (a.v + b.v) * 0.5,
    };
  }
  if (maxDepth <= 0) {
    return {
      confirmedFlip: directDot < -0.15,
      minDot: directDot,
      point: {
        x: (a.p.x + b.p.x) * 0.5,
        y: (a.p.y + b.p.y) * 0.5,
        z: (a.p.z + b.p.z) * 0.5,
      },
      u: (a.u + b.u) * 0.5,
      v: (a.v + b.v) * 0.5,
    };
  }
  const midU = (a.u + b.u) * 0.5;
  const midV = (a.v + b.v) * 0.5;
  const mid = evaluateSurfaceSample(oc, surf, midU, midV, scope);
  if (!mid || !mid.normal) {
    // 二分中點法向退化或奇異，確認存在摺痕/反摺
    return {
      confirmedFlip: true,
      minDot: Math.min(directDot, -1),
      point: mid?.p ?? a.p,
      u: midU,
      v: midV,
    };
  }
  const left = verifyNormalFlipWithBisection(oc, surf, a, mid, maxDepth - 1, scope);
  const right = verifyNormalFlipWithBisection(oc, surf, mid, b, maxDepth - 1, scope);
  const worst = left.minDot <= right.minDot ? left : right;
  return {
    confirmedFlip: left.confirmedFlip || right.confirmedFlip,
    minDot: worst.minDot,
    point: worst.point,
    u: worst.u,
    v: worst.v,
  };
}

function ratioRangeFromParam(
  u: number,
  uMin: number,
  uMax: number,
  v: number,
  vMin: number,
  vMax: number,
  stationCount?: number
): SweepStationRange {
  const uSpan = Math.max(1e-12, uMax - uMin);
  const vSpan = Math.max(1e-12, vMax - vMin);
  const uRatio = Math.max(0, Math.min(1, (u - uMin) / uSpan));
  const vRatio = Math.max(0, Math.min(1, (v - vMin) / vSpan));
  const dominant = vSpan >= uSpan ? vRatio : uRatio;
  const half = stationCount && stationCount > 1 ? 1 / stationCount : 0.05;
  const startRatio = Math.max(0, dominant - half);
  const endRatio = Math.min(1, dominant + half);
  return {
    startRatio,
    endRatio,
    ...(stationCount && stationCount > 1
      ? {
          startIndex: Math.floor(startRatio * (stationCount - 1)),
          endIndex: Math.ceil(endRatio * (stationCount - 1)),
        }
      : {}),
  };
}

function checkSingleFaceInternalFolds(
  oc: OpenCascadeInstance,
  faces: readonly TopoDS_Face[],
  options: {
    foldGridU: number;
    foldGridV: number;
    stationCount?: number;
  }
): SingleFaceFoldOutcome {
  const warnings: string[] = [];
  if (typeof oc.BRepAdaptor_Surface_2 !== 'function') {
    const msg = '缺少 BRepAdaptor_Surface_2 WASM 綁定，無法執行單面內部反摺檢查。';
    warnings.push(msg);
    return { status: 'INCOMPLETE', offendingFaceIndices: [], warnings, incompleteReason: msg };
  }

  let incompleteReason: string | undefined;

  for (let faceIdx = 0; faceIdx < faces.length; faceIdx++) {
    const faceScope = new OCCTScope();
    try {
      const surf = faceScope.track(new oc.BRepAdaptor_Surface_2(faces[faceIdx], true));
      if (typeof surf.D1 !== 'function') {
        const msg = `Face ${faceIdx}: BRepAdaptor_Surface 缺少 D1 方法，無法取樣法向與雅可比。`;
        incompleteReason = incompleteReason ?? msg;
        warnings.push(msg);
        continue;
      }

      const surfType = getNumericEnumValue(surf.GetType());
      if (surfType !== undefined && surfType === oc.GeomAbs_SurfaceType?.GeomAbs_Plane?.value) {
        // 平面無法產生內部幾何反摺，仍採樣中心點驗證數值有效
        const uMinP = surf.FirstUParameter?.();
        const uMaxP = surf.LastUParameter?.();
        const vMinP = surf.FirstVParameter?.();
        const vMaxP = surf.LastVParameter?.();
        if (
          uMinP !== undefined &&
          uMaxP !== undefined &&
          vMinP !== undefined &&
          vMaxP !== undefined &&
          Number.isFinite(uMinP) &&
          Number.isFinite(uMaxP) &&
          Number.isFinite(vMinP) &&
          Number.isFinite(vMaxP)
        ) {
          const mid = evaluateSurfaceSample(
            oc,
            surf,
            (uMinP + uMaxP) * 0.5,
            (vMinP + vMaxP) * 0.5,
            faceScope
          );
          if (!mid) {
            return {
              status: 'FAILED',
              offendingFaceIndices: [faceIdx],
              warnings: [...warnings, `Face ${faceIdx}: 平面參數域 D1 求值產生非有限數值。`],
              reason: `Face ${faceIdx}: 單面參數取樣產生 NaN/Infinity。`,
            };
          }
        }
        continue;
      }

      const uMin = surf.FirstUParameter?.();
      const uMax = surf.LastUParameter?.();
      const vMin = surf.FirstVParameter?.();
      const vMax = surf.LastVParameter?.();
      if (
        uMin === undefined ||
        uMax === undefined ||
        vMin === undefined ||
        vMax === undefined ||
        !Number.isFinite(uMin) ||
        !Number.isFinite(uMax) ||
        !Number.isFinite(vMin) ||
        !Number.isFinite(vMax)
      ) {
        const msg = `Face ${faceIdx}: 無法讀取有限 UV 參數邊界，單面反摺檢查未完成。`;
        incompleteReason = incompleteReason ?? msg;
        warnings.push(msg);
        continue;
      }

      const uSpan = uMax - uMin;
      const vSpan = vMax - vMin;
      if (Math.abs(uSpan) <= 1e-12 || Math.abs(vSpan) <= 1e-12) {
        const msg = `Face ${faceIdx}: 偵測到退化 UV 參數域 (ΔU=${uSpan.toExponential(2)}, ΔV=${vSpan.toExponential(2)})。`;
        warnings.push(msg);
        return {
          status: 'FAILED',
          offendingFaceIndices: [faceIdx],
          worstDeviation: 1,
          warnings,
          reason: msg,
        };
      }

      const isAnalytic = surfType !== undefined && isAnalyticSurfaceType(oc, surfType);
      const uSteps = isAnalytic ? 4 : Math.max(4, options.foldGridU);
      const vSteps = isAnalytic ? 4 : Math.max(4, options.foldGridV);
      const eps = 0.01;

      const grid: Array<Array<SurfaceGridSample | null>> = [];
      let minValidSinAngle = 1;
      let worstDegenerateSample: SurfaceGridSample | null = null;
      let degenerateCount = 0;

      for (let iu = 0; iu <= uSteps; iu++) {
        const uRatio = eps + (1 - 2 * eps) * (iu / uSteps);
        const u = uMin + uSpan * uRatio;
        const row: Array<SurfaceGridSample | null> = [];
        for (let iv = 0; iv <= vSteps; iv++) {
          const vRatio = eps + (1 - 2 * eps) * (iv / vSteps);
          const v = vMin + vSpan * vRatio;
          const sample = evaluateSurfaceSample(oc, surf, u, v, faceScope);
          if (!sample) {
            const msg = `Face ${faceIdx}: UV=(${u.toFixed(4)}, ${v.toFixed(4)}) D1 求值異常或產生非有限數值。`;
            warnings.push(msg);
            return {
              status: 'FAILED',
              offendingFaceIndices: [faceIdx],
              offendingStationRange: ratioRangeFromParam(u, uMin, uMax, v, vMin, vMax, options.stationCount),
              warnings,
              reason: msg,
            };
          }
          row.push(sample);
          // 僅對非極點（d1u 與 d1v 皆明顯非零）判定局部雅可比退化褶皺
          if (sample.d1uLen > 1e-6 && sample.d1vLen > 1e-6) {
            if (sample.sinAngle < minValidSinAngle) {
              minValidSinAngle = sample.sinAngle;
            }
            if (sample.sinAngle < 1e-3) {
              degenerateCount++;
              if (!worstDegenerateSample || sample.sinAngle < worstDegenerateSample.sinAngle) {
                worstDegenerateSample = sample;
              }
            }
          }
        }
        grid.push(row);
      }

      if (worstDegenerateSample && degenerateCount >= 1) {
        const dev = 1 - worstDegenerateSample.sinAngle;
        const msg =
          `Face ${faceIdx}: 單面內部出現局部雅可比退化／摺痕 ` +
          `(sin∠=${worstDegenerateSample.sinAngle.toExponential(2)}, count=${degenerateCount})。`;
        warnings.push(msg);
        return {
          status: 'FAILED',
          offendingFaceIndices: [faceIdx],
          offendingStationRange: ratioRangeFromParam(
            worstDegenerateSample.u,
            uMin,
            uMax,
            worstDegenerateSample.v,
            vMin,
            vMax,
            options.stationCount
          ),
          collisionPoint: worstDegenerateSample.p,
          worstDeviation: dev,
          warnings,
          reason: msg,
        };
      }

      // 檢查相鄰 U/V 網格點法向翻轉（含局部二分確認）與切線-弦向符號反轉
      for (let iu = 0; iu <= uSteps; iu++) {
        for (let iv = 0; iv <= vSteps; iv++) {
          const cur = grid[iu][iv];
          if (!cur) continue;

          if (iu < uSteps) {
            const nextU = grid[iu + 1][iv];
            if (nextU && cur.normal && nextU.normal) {
              const nDot = vecDot(cur.normal, nextU.normal);
              if (nDot < 0.25) {
                const check = verifyNormalFlipWithBisection(oc, surf, cur, nextU, 8, faceScope);
                if (check.confirmedFlip) {
                  const dev = 1 - check.minDot;
                  const msg =
                    `Face ${faceIdx}: 單面內部沿 U 方向偵測到法向翻轉反摺 ` +
                    `(minDot=${check.minDot.toFixed(3)})。`;
                  warnings.push(msg);
                  return {
                    status: 'FAILED',
                    offendingFaceIndices: [faceIdx],
                    offendingStationRange: ratioRangeFromParam(
                      check.u,
                      uMin,
                      uMax,
                      check.v,
                      vMin,
                      vMax,
                      options.stationCount
                    ),
                    collisionPoint: check.point,
                    worstDeviation: dev,
                    warnings,
                    reason: msg,
                  };
                }
              }
            }
            // 僅於非解析自由曲面檢查弦向與 d1u 反向（局部參數回折／尖刺）
            if (!isAnalytic && nextU) {
              const chord = vecSub(nextU.p, cur.p);
              const chordLen = vecLen(chord);
              if (chordLen > 1e-4 && cur.d1uLen > 1e-6 && nextU.d1uLen > 1e-6) {
                const duSign = uSpan >= 0 ? 1 : -1;
                const dDot0 = (duSign * vecDot(chord, cur.d1u)) / (chordLen * cur.d1uLen);
                const dDot1 = (duSign * vecDot(chord, nextU.d1u)) / (chordLen * nextU.d1uLen);
                if (dDot0 < -0.3 || dDot1 < -0.3) {
                  const worst = Math.min(dDot0, dDot1);
                  const midU = (cur.u + nextU.u) * 0.5;
                  const midV = (cur.v + nextU.v) * 0.5;
                  const mid = evaluateSurfaceSample(oc, surf, midU, midV, faceScope);
                  const confirmed =
                    !mid ||
                    !mid.normal ||
                    (mid.d1uLen > 1e-6 &&
                      (duSign * vecDot(chord, mid.d1u)) / (chordLen * mid.d1uLen) < -0.15);
                  if (confirmed) {
                    const msg =
                      `Face ${faceIdx}: 單面內部沿 U 方向出現局部參數回折反轉 ` +
                      `(cos=${worst.toFixed(3)})。`;
                    warnings.push(msg);
                    return {
                      status: 'FAILED',
                      offendingFaceIndices: [faceIdx],
                      offendingStationRange: ratioRangeFromParam(
                        midU,
                        uMin,
                        uMax,
                        midV,
                        vMin,
                        vMax,
                        options.stationCount
                      ),
                      collisionPoint: mid?.p ?? cur.p,
                      worstDeviation: 1 - worst,
                      warnings,
                      reason: msg,
                    };
                  }
                }
              }
            }
          }

          if (iv < vSteps) {
            const nextV = grid[iu][iv + 1];
            if (nextV && cur.normal && nextV.normal) {
              const nDot = vecDot(cur.normal, nextV.normal);
              if (nDot < 0.25) {
                const check = verifyNormalFlipWithBisection(oc, surf, cur, nextV, 8, faceScope);
                if (check.confirmedFlip) {
                  const dev = 1 - check.minDot;
                  const msg =
                    `Face ${faceIdx}: 單面內部沿 V 方向偵測到法向翻轉反摺 ` +
                    `(minDot=${check.minDot.toFixed(3)})。`;
                  warnings.push(msg);
                  return {
                    status: 'FAILED',
                    offendingFaceIndices: [faceIdx],
                    offendingStationRange: ratioRangeFromParam(
                      check.u,
                      uMin,
                      uMax,
                      check.v,
                      vMin,
                      vMax,
                      options.stationCount
                    ),
                    collisionPoint: check.point,
                    worstDeviation: dev,
                    warnings,
                    reason: msg,
                  };
                }
              }
            }
            if (!isAnalytic && nextV) {
              const chord = vecSub(nextV.p, cur.p);
              const chordLen = vecLen(chord);
              if (chordLen > 1e-4 && cur.d1vLen > 1e-6 && nextV.d1vLen > 1e-6) {
                const dvSign = vSpan >= 0 ? 1 : -1;
                const dDot0 = (dvSign * vecDot(chord, cur.d1v)) / (chordLen * cur.d1vLen);
                const dDot1 = (dvSign * vecDot(chord, nextV.d1v)) / (chordLen * nextV.d1vLen);
                if (dDot0 < -0.3 || dDot1 < -0.3) {
                  const worst = Math.min(dDot0, dDot1);
                  const midU = (cur.u + nextV.u) * 0.5;
                  const midV = (cur.v + nextV.v) * 0.5;
                  const mid = evaluateSurfaceSample(oc, surf, midU, midV, faceScope);
                  const confirmed =
                    !mid ||
                    !mid.normal ||
                    (mid.d1vLen > 1e-6 &&
                      (dvSign * vecDot(chord, mid.d1v)) / (chordLen * mid.d1vLen) < -0.15);
                  if (confirmed) {
                    const msg =
                      `Face ${faceIdx}: 單面內部沿 V 方向出現局部參數回折反轉 ` +
                      `(cos=${worst.toFixed(3)})。`;
                    warnings.push(msg);
                    return {
                      status: 'FAILED',
                      offendingFaceIndices: [faceIdx],
                      offendingStationRange: ratioRangeFromParam(
                        midU,
                        uMin,
                        uMax,
                        midV,
                        vMin,
                        vMax,
                        options.stationCount
                      ),
                      collisionPoint: mid?.p ?? cur.p,
                      worstDeviation: 1 - worst,
                      warnings,
                      reason: msg,
                    };
                  }
                }
              }
            }
          }

          // 微單元三角形法向與解析法向符號一致性檢查（攔截網格級反摺）
          if (!isAnalytic && iu < uSteps && iv < vSteps) {
            const s10 = grid[iu + 1][iv];
            const s01 = grid[iu][iv + 1];
            const s11 = grid[iu + 1][iv + 1];
            if (s10 && s01 && s11 && cur.normal) {
              const e1 = vecSub(s10.p, cur.p);
              const e2 = vecSub(s01.p, cur.p);
              const triN1 = vecCross(e1, e2);
              const triLen1 = vecLen(triN1);
              const expectedSign = uSpan * vSpan >= 0 ? 1 : -1;
              if (triLen1 > 1e-8) {
                const dot1 = (expectedSign * vecDot(triN1, cur.normal)) / triLen1;
                if (dot1 < -0.35) {
                  const midU = (cur.u + s11.u) * 0.5;
                  const midV = (cur.v + s11.v) * 0.5;
                  const mid = evaluateSurfaceSample(oc, surf, midU, midV, faceScope);
                  if (mid && mid.normal) {
                    const checkDot = (expectedSign * vecDot(triN1, mid.normal)) / triLen1;
                    if (checkDot < -0.2) {
                      const msg =
                        `Face ${faceIdx}: 單面參數網格單元出現退化／反摺三角 (dot=${checkDot.toFixed(3)})。`;
                      warnings.push(msg);
                      return {
                        status: 'FAILED',
                        offendingFaceIndices: [faceIdx],
                        offendingStationRange: ratioRangeFromParam(
                          midU,
                          uMin,
                          uMax,
                          midV,
                          vMin,
                          vMax,
                          options.stationCount
                        ),
                        collisionPoint: mid.p,
                        worstDeviation: 1 - checkDot,
                        warnings,
                        reason: msg,
                      };
                    }
                  }
                }
              }
            }
          }
        }
      }
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      const msg = `Face ${faceIdx}: 單面反摺檢查拋出例外: ${detail}`;
      incompleteReason = incompleteReason ?? msg;
      warnings.push(msg);
    } finally {
      faceScope.dispose();
    }
  }

  if (incompleteReason) {
    return {
      status: 'INCOMPLETE',
      offendingFaceIndices: [],
      warnings,
      incompleteReason,
    };
  }
  return { status: 'PASSED', offendingFaceIndices: [], warnings };
}

function classifySectionEdgeAgainstBoundaries(
  oc: OpenCascadeInstance,
  sectionEdge: TopoDS_Edge,
  faceA: FaceIndexEntry,
  faceB: FaceIndexEntry,
  seamTol: number,
  scope: OCCTScope
): { isLegalSeam: boolean; penetrationPoint?: Vector3D; maxInteriorDepth: number } {
  const poly = sampleEdgePolyline(oc, sectionEdge, 10, scope);
  if (!poly || poly.points.length === 0) {
    // 若無法取樣交線，保守判定為非接縫穿透（避免漏檢）
    return { isLegalSeam: false, maxInteriorDepth: 0 };
  }

  ensureFaceEdgeCurves(oc, faceA, scope);
  ensureFaceEdgeCurves(oc, faceB, scope);

  const searchCap = Math.max(seamTol * 20, 1.0);
  let maxDistA = 0;
  let maxDistB = 0;
  let worstPoint: Vector3D = poly.points[Math.floor(poly.points.length / 2)];
  let worstDepth = 0;
  let allOnSeam = true;

  for (const pt of poly.points) {
    const dA = minDistancePointToFaceBoundaries(pt, faceA, searchCap);
    const dB = minDistancePointToFaceBoundaries(pt, faceB, searchCap);
    if (dA > maxDistA) maxDistA = dA;
    if (dB > maxDistB) maxDistB = dB;
    const depth = Math.max(dA, dB);
    if (depth > worstDepth) {
      worstDepth = depth;
      worstPoint = pt;
    }
    if (dA > seamTol || dB > seamTol) {
      allOnSeam = false;
    }
  }

  return {
    isLegalSeam: allOnSeam,
    penetrationPoint: worstPoint,
    maxInteriorDepth: worstDepth,
  };
}

function tryMeasureFacePairMinDistance(
  oc: OpenCascadeInstance,
  faceA: TopoDS_Face,
  faceB: TopoDS_Face,
  scope: OCCTScope
): {
  ok: boolean;
  distance?: number;
  pointA?: Vector3D;
  pointB?: Vector3D;
  error?: string;
} {
  if (
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo
  ) {
    return { ok: false, error: '缺少 BRepExtrema_DistShapeShape_2 或 Extrema 列舉綁定。' };
  }
  const local = new OCCTScope();
  try {
    const extFlag =
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MIN ?? oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX;
    const dist = local.track(
      new oc.BRepExtrema_DistShapeShape_2(
        faceA,
        faceB,
        extFlag,
        oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
      )
    );
    if (!dist.IsDone()) {
      return { ok: false, error: 'BRepExtrema_DistShapeShape_2 IsDone=false。' };
    }
    const val = dist.Value();
    if (!Number.isFinite(val)) {
      return { ok: false, error: 'BRepExtrema_DistShapeShape_2 回傳非有限距離。' };
    }
    let pointA: Vector3D | undefined;
    let pointB: Vector3D | undefined;
    if (typeof dist.PointOnShape1 === 'function') {
      const p1 = local.track(dist.PointOnShape1(1));
      pointA = { x: p1.X(), y: p1.Y(), z: p1.Z() };
    }
    if (typeof dist.PointOnShape2 === 'function') {
      const p2 = local.track(dist.PointOnShape2(1));
      pointB = { x: p2.X(), y: p2.Y(), z: p2.Z() };
    }
    void scope;
    return { ok: true, distance: val, pointA, pointB };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `BRepExtrema_DistShapeShape_2 拋出例外: ${msg}` };
  } finally {
    local.dispose();
  }
}

function checkNonAdjacentSelfIntersection(
  oc: OpenCascadeInstance,
  faces: readonly TopoDS_Face[],
  tolerance: number,
  stationCount: number | undefined,
  outerScope: OCCTScope
): SelfIntersectionOutcome {
  const warnings: string[] = [];
  if (faces.length < 2) {
    let seamEdgesSkipped = 0;
    if (faces.length === 1) {
      const f = faces[0];
      const eExp = outerScope.track(
        new oc.TopExp_Explorer_2(
          f,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (eExp.More()) {
        const ce = outerScope.track(eExp.Current());
        const edge = outerScope.track(oc.TopoDS.Edge_1(ce));
        if (!getEdgeDegenerated(oc, edge) && isEdgeSeamOnFace(oc, edge, f)) {
          seamEdgesSkipped++;
        }
        eExp.Next();
      }
    }
    return {
      status: 'PASSED',
      candidateFacePairsChecked: 0,
      adjacentPairsSkipped: 0,
      seamEdgesSkipped,
      offendingFaceIndices: [],
      warnings,
    };
  }

  const hasSection3 = typeof oc.BRepAlgoAPI_Section_3 === 'function';
  const hasExtrema =
    typeof oc.BRepExtrema_DistShapeShape_2 === 'function' &&
    Boolean(oc.Extrema_ExtFlag) &&
    Boolean(oc.Extrema_ExtAlgo);

  const indexResult = buildFaceIndexEntries(oc, faces, outerScope);
  const { entries, seamEdgesSkipped, bboxWarnings } = indexResult;
  warnings.push(...bboxWarnings);

  const aabbMargin = Math.max(1e-4, tolerance * 2);
  const seamTol = Math.max(1e-3, tolerance * 10);

  let adjacentPairsSkipped = 0;
  let candidateFacePairsChecked = 0;
  let incompleteReason: string | undefined;

  // 預檢所有非相鄰配對；若存在至少一組非相鄰面且缺乏交線與距離綁定，回報 INCOMPLETE
  const candidatePairs: Array<[FaceIndexEntry, FaceIndexEntry]> = [];
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i];
      const b = entries[j];
      if (
        bucketsShareSameShape(a.edgeBuckets, b.edgeBuckets) ||
        bucketsShareSameShape(a.vertexBuckets, b.vertexBuckets)
      ) {
        adjacentPairsSkipped++;
        continue;
      }
      if (a.bbox && b.bbox && !bboxOverlaps(a.bbox, b.bbox, aabbMargin)) {
        continue;
      }
      candidatePairs.push([a, b]);
    }
  }

  if (candidatePairs.length === 0) {
    // 仍確保缺少 BRepAlgoAPI_Section_3 綁定在多面形體上不被無聲掩蓋（若非全相鄰）
    if (!hasSection3 && !hasExtrema && entries.length > 2) {
      const msg = '缺少 BRepAlgoAPI_Section_3 與 BRepExtrema_DistShapeShape_2 綁定，無法執行非相鄰自交檢查。';
      warnings.push(msg);
      return {
        status: 'INCOMPLETE',
        candidateFacePairsChecked: 0,
        adjacentPairsSkipped,
        seamEdgesSkipped,
        offendingFaceIndices: [],
        warnings,
        incompleteReason: msg,
      };
    }
    return {
      status: 'PASSED',
      candidateFacePairsChecked: 0,
      adjacentPairsSkipped,
      seamEdgesSkipped,
      offendingFaceIndices: [],
      warnings,
    };
  }

  if (!hasSection3) {
    const msg = '缺少 BRepAlgoAPI_Section_3 WASM 綁定，無法執行完整非相鄰曲面自交檢查。';
    warnings.push(msg);
    incompleteReason = msg;
    // 若具備距離綁定，仍嘗試額外篩檢明顯穿透
    if (!hasExtrema) {
      return {
        status: 'INCOMPLETE',
        candidateFacePairsChecked: 0,
        adjacentPairsSkipped,
        seamEdgesSkipped,
        offendingFaceIndices: [],
        warnings,
        incompleteReason,
      };
    }
  }

  for (const [entryA, entryB] of candidatePairs) {
    candidateFacePairsChecked++;
    const pairScope = new OCCTScope();
    try {
      if (hasSection3 && oc.BRepAlgoAPI_Section_3) {
        const sec = pairScope.track(
          new oc.BRepAlgoAPI_Section_3(entryA.face, entryB.face, false)
        );
        sec.Build();
        if (!sec.IsDone()) {
          const msg = `非相鄰面 (Face ${entryA.index}, Face ${entryB.index}) 自交檢查未完成 (BRepAlgoAPI_Section_3 IsDone=false)。`;
          incompleteReason = incompleteReason ?? msg;
          warnings.push(msg);
          continue;
        }
        const sShape = pairScope.track(sec.Shape());
        const eExp = pairScope.track(
          new oc.TopExp_Explorer_2(
            sShape,
            oc.TopAbs_ShapeEnum.TopAbs_EDGE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (eExp.More()) {
          const ce = pairScope.track(eExp.Current());
          const secEdge = pairScope.track(oc.TopoDS.Edge_1(ce));
          const cls = classifySectionEdgeAgainstBoundaries(
            oc,
            secEdge,
            entryA,
            entryB,
            seamTol,
            pairScope
          );
          if (!cls.isLegalSeam) {
            const msg = `偵測到非相鄰面 (Face ${entryA.index}, Face ${entryB.index}) 存在自相交穿透。`;
            warnings.push(msg);
            const totalF = Math.max(1, faces.length - 1);
            const rA = entryA.index / totalF;
            const rB = entryB.index / totalF;
            return {
              status: 'FAILED',
              candidateFacePairsChecked,
              adjacentPairsSkipped,
              seamEdgesSkipped,
              offendingFaceIndices: [entryA.index, entryB.index],
              offendingStationRange: {
                startRatio: Math.min(rA, rB),
                endRatio: Math.max(rA, rB),
                ...(stationCount && stationCount > 1
                  ? {
                      startIndex: Math.floor(Math.min(rA, rB) * (stationCount - 1)),
                      endIndex: Math.ceil(Math.max(rA, rB) * (stationCount - 1)),
                    }
                  : {}),
              },
              ...(cls.penetrationPoint ? { collisionPoint: cls.penetrationPoint } : {}),
              worstDeviation: cls.maxInteriorDepth,
              warnings,
              reason: msg,
            };
          }
          eExp.Next();
        }
      } else if (hasExtrema) {
        const distRes = tryMeasureFacePairMinDistance(oc, entryA.face, entryB.face, pairScope);
        if (!distRes.ok || distRes.distance === undefined) {
          const msg = `非相鄰面 (Face ${entryA.index}, Face ${entryB.index}) 最小距離檢查未完成: ${distRes.error ?? '未知錯誤'}`;
          incompleteReason = incompleteReason ?? msg;
          warnings.push(msg);
          continue;
        }
        if (distRes.distance <= Math.max(1e-5, tolerance * 0.5) && distRes.pointA && distRes.pointB) {
          ensureFaceEdgeCurves(oc, entryA, pairScope);
          ensureFaceEdgeCurves(oc, entryB, pairScope);
          const cap = Math.max(seamTol * 20, 1.0);
          const dA = minDistancePointToFaceBoundaries(distRes.pointA, entryA, cap);
          const dB = minDistancePointToFaceBoundaries(distRes.pointB, entryB, cap);
          if (dA > seamTol || dB > seamTol) {
            const msg = `偵測到非相鄰面 (Face ${entryA.index}, Face ${entryB.index}) 最小距離接觸／穿透 (dist=${distRes.distance.toExponential(2)} mm)。`;
            warnings.push(msg);
            return {
              status: 'FAILED',
              candidateFacePairsChecked,
              adjacentPairsSkipped,
              seamEdgesSkipped,
              offendingFaceIndices: [entryA.index, entryB.index],
              collisionPoint: distRes.pointA,
              worstDeviation: Math.max(dA, dB),
              warnings,
              reason: msg,
            };
          }
        }
      }
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      const msg = `非相鄰面 (Face ${entryA.index}, Face ${entryB.index}) 自交檢查拋出例外: ${detail}`;
      incompleteReason = incompleteReason ?? msg;
      warnings.push(msg);
    } finally {
      pairScope.dispose();
    }
  }

  if (incompleteReason) {
    return {
      status: 'INCOMPLETE',
      candidateFacePairsChecked,
      adjacentPairsSkipped,
      seamEdgesSkipped,
      offendingFaceIndices: [],
      warnings,
      incompleteReason,
    };
  }

  return {
    status: 'PASSED',
    candidateFacePairsChecked,
    adjacentPairsSkipped,
    seamEdgesSkipped,
    offendingFaceIndices: [],
    warnings,
  };
}

/**
 * 執行掃掠成品統一幾何驗證（支援預覽快速模式與正式提交完整模式）
 * 所有暫存 OCCT 物件 100% 納入本地 `OCCTScope` 管理並於 `finally` 逆序釋放。
 */
export function validateSweepGeometry(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape | undefined | null,
  options: SweepGeometryValidationOptions = {}
): SweepGeometryValidationReport {
  const previewMode = Boolean(options.previewMode);
  const expectedKind: SweepExpectedTopologyKind = options.expectedKind ?? 'ANY';
  const tolerance = Math.max(1e-6, Math.min(1e-1, options.tolerance ?? 1e-4));
  const enableSelfIntersection = options.enableSelfIntersectionCheck ?? !previewMode;
  const enableSingleFaceFold = options.enableSingleFaceFoldCheck ?? !previewMode;
  const warnings: string[] = [];

  if (!shape || shape.IsNull()) {
    return {
      status: 'FAILED',
      failureStage: 'PRECHECK',
      offendingFaceIndices: [],
      warnings: ['掃掠結果形體為空 (null / IsNull)。'],
      reason: '掃掠結果形體為空，無法提交。',
      isPreviewMode: previewMode,
      checkedFaceCount: 0,
      candidateFacePairsChecked: 0,
      adjacentPairsSkipped: 0,
      seamEdgesSkipped: 0,
      selfIntersectionStatus: 'SKIPPED',
      singleFaceFoldStatus: 'SKIPPED',
      brepCheckStatus: 'SKIPPED',
      brepValid: false,
      solidCount: 0,
      faceCount: 0,
    };
  }

  const scope = new OCCTScope();
  try {
    // 1. 收集實體數與去重面清單
    let solidCount = 0;
    const sExp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (sExp.More()) {
      solidCount++;
      sExp.Next();
    }

    const faceBuckets = new Map<number, TopoDS_Face[]>();
    const faces: TopoDS_Face[] = [];
    const fExp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (fExp.More()) {
      const cf = scope.track(fExp.Current());
      const face = scope.track(oc.TopoDS.Face_1(cf));
      if (insertIntoBucket(faceBuckets, face)) {
        faces.push(face);
      }
      fExp.Next();
    }

    // 2. 基礎拓撲檢查（faceCount / solidCount / BRepCheck_Analyzer）
    let brepValid = true;
    let brepCheckStatus: SweepSubCheckStatus = 'SKIPPED';
    let brepIncompleteReason: string | undefined;

    if (options.knownBrepValid === true) {
      brepValid = true;
      brepCheckStatus = 'PASSED';
    } else if (typeof oc.BRepCheck_Analyzer === 'function') {
      try {
        const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
        brepValid = analyzer.IsValid_2();
        brepCheckStatus = brepValid ? 'PASSED' : 'FAILED';
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        brepValid = false;
        brepCheckStatus = 'INCOMPLETE';
        brepIncompleteReason = `BRepCheck_Analyzer 檢查拋出例外: ${msg}`;
        warnings.push(brepIncompleteReason);
      }
    } else {
      brepCheckStatus = 'INCOMPLETE';
      brepIncompleteReason = '缺少 BRepCheck_Analyzer WASM 綁定，無法完成拓撲有效性驗證。';
      warnings.push(brepIncompleteReason);
    }

    const topologyFailureReasons: string[] = [];
    if (faces.length === 0) {
      topologyFailureReasons.push('掃掠結果未包含任何有效拓撲面 (faceCount=0)');
    }
    if (expectedKind === 'SURFACE' && solidCount > 0) {
      topologyFailureReasons.push(`開殼曲面掃掠異常產出實體 (solidCount=${solidCount})`);
    }
    if (expectedKind === 'SOLID' && solidCount === 0) {
      topologyFailureReasons.push('實體掃掠未能產生封閉實體 (solidCount=0)');
    }
    if (brepCheckStatus === 'FAILED') {
      topologyFailureReasons.push('未通過 BRepCheck_Analyzer 拓撲有效性驗證');
    }

    if (topologyFailureReasons.length > 0) {
      const reason = topologyFailureReasons.join('；');
      return {
        status: 'FAILED',
        failureStage: 'TOPOLOGY',
        offendingFaceIndices: [],
        warnings: [...warnings, reason],
        reason,
        isPreviewMode: previewMode,
        checkedFaceCount: faces.length,
        candidateFacePairsChecked: 0,
        adjacentPairsSkipped: 0,
        seamEdgesSkipped: 0,
        selfIntersectionStatus: 'SKIPPED',
        singleFaceFoldStatus: 'SKIPPED',
        brepCheckStatus,
        brepValid,
        solidCount,
        faceCount: faces.length,
      };
    }

    // 3. 單面內部反摺檢查
    let singleFaceFoldStatus: SweepSubCheckStatus = 'SKIPPED';
    let foldOutcome: SingleFaceFoldOutcome | undefined;
    const skippedReasons: string[] = [];

    if (enableSingleFaceFold) {
      foldOutcome = checkSingleFaceInternalFolds(oc, faces, {
        foldGridU: options.foldGridU ?? 10,
        foldGridV: options.foldGridV ?? 10,
        stationCount: options.stationCount,
      });
      singleFaceFoldStatus = foldOutcome.status;
      warnings.push(...foldOutcome.warnings);
    } else if (previewMode) {
      skippedReasons.push('預覽快速模式省略單面內部反摺細網格檢查');
    } else {
      skippedReasons.push('未啟用單面內部反摺檢查');
    }

    // 4. 非相鄰區段自交檢查（僅於單面尚未確定 FAILED 時繼續執行，避免重複高成本運算）
    let selfIntersectionStatus: SweepSubCheckStatus = 'SKIPPED';
    let selfOutcome: SelfIntersectionOutcome | undefined;

    if (enableSelfIntersection && singleFaceFoldStatus !== 'FAILED') {
      selfOutcome = checkNonAdjacentSelfIntersection(
        oc,
        faces,
        tolerance,
        options.stationCount,
        scope
      );
      selfIntersectionStatus = selfOutcome.status;
      warnings.push(...selfOutcome.warnings);
    } else if (!enableSelfIntersection) {
      if (previewMode) {
        skippedReasons.push('預覽快速模式省略非相鄰區段全域自交檢查');
      } else {
        skippedReasons.push('未啟用非相鄰區段全域自交檢查');
      }
    }

    const candidateFacePairsChecked = selfOutcome?.candidateFacePairsChecked ?? 0;
    const adjacentPairsSkipped = selfOutcome?.adjacentPairsSkipped ?? 0;
    const seamEdgesSkipped = selfOutcome?.seamEdgesSkipped ?? 0;

    // 5. 嚴格三態彙總：FAILED > INCOMPLETE > PASSED
    if (foldOutcome?.status === 'FAILED') {
      return {
        status: 'FAILED',
        failureStage: 'SINGLE_FACE_FOLD',
        offendingFaceIndices: foldOutcome.offendingFaceIndices,
        ...(foldOutcome.offendingStationRange
          ? { offendingStationRange: foldOutcome.offendingStationRange }
          : {}),
        ...(foldOutcome.collisionPoint ? { collisionPoint: foldOutcome.collisionPoint } : {}),
        ...(foldOutcome.worstDeviation !== undefined
          ? { worstDeviation: foldOutcome.worstDeviation }
          : {}),
        warnings,
        reason: foldOutcome.reason,
        isPreviewMode: previewMode,
        checkedFaceCount: faces.length,
        candidateFacePairsChecked,
        adjacentPairsSkipped,
        seamEdgesSkipped,
        selfIntersectionStatus,
        singleFaceFoldStatus,
        brepCheckStatus,
        brepValid,
        solidCount,
        faceCount: faces.length,
      };
    }

    if (selfOutcome?.status === 'FAILED') {
      return {
        status: 'FAILED',
        failureStage: 'NON_ADJACENT_SELF_INTERSECTION',
        offendingFaceIndices: selfOutcome.offendingFaceIndices,
        ...(selfOutcome.offendingStationRange
          ? { offendingStationRange: selfOutcome.offendingStationRange }
          : {}),
        ...(selfOutcome.collisionPoint ? { collisionPoint: selfOutcome.collisionPoint } : {}),
        ...(selfOutcome.worstDeviation !== undefined
          ? { worstDeviation: selfOutcome.worstDeviation }
          : {}),
        warnings,
        reason: selfOutcome.reason,
        isPreviewMode: previewMode,
        checkedFaceCount: faces.length,
        candidateFacePairsChecked,
        adjacentPairsSkipped,
        seamEdgesSkipped,
        selfIntersectionStatus,
        singleFaceFoldStatus,
        brepCheckStatus,
        brepValid,
        solidCount,
        faceCount: faces.length,
      };
    }

    if (brepIncompleteReason) {
      return {
        status: 'INCOMPLETE',
        failureStage: 'TOPOLOGY',
        offendingFaceIndices: [],
        warnings,
        incompleteReason: brepIncompleteReason,
        reason: brepIncompleteReason,
        isPreviewMode: previewMode,
        checkedFaceCount: faces.length,
        candidateFacePairsChecked,
        adjacentPairsSkipped,
        seamEdgesSkipped,
        selfIntersectionStatus,
        singleFaceFoldStatus,
        brepCheckStatus,
        brepValid,
        solidCount,
        faceCount: faces.length,
      };
    }

    if (foldOutcome?.status === 'INCOMPLETE') {
      return {
        status: 'INCOMPLETE',
        failureStage: 'SINGLE_FACE_FOLD',
        offendingFaceIndices: foldOutcome.offendingFaceIndices,
        warnings,
        incompleteReason: foldOutcome.incompleteReason,
        reason: foldOutcome.incompleteReason,
        isPreviewMode: previewMode,
        checkedFaceCount: faces.length,
        candidateFacePairsChecked,
        adjacentPairsSkipped,
        seamEdgesSkipped,
        selfIntersectionStatus,
        singleFaceFoldStatus,
        brepCheckStatus,
        brepValid,
        solidCount,
        faceCount: faces.length,
      };
    }

    if (selfOutcome?.status === 'INCOMPLETE') {
      return {
        status: 'INCOMPLETE',
        failureStage: 'NON_ADJACENT_SELF_INTERSECTION',
        offendingFaceIndices: selfOutcome.offendingFaceIndices,
        warnings,
        incompleteReason: selfOutcome.incompleteReason,
        reason: selfOutcome.incompleteReason,
        isPreviewMode: previewMode,
        checkedFaceCount: faces.length,
        candidateFacePairsChecked,
        adjacentPairsSkipped,
        seamEdgesSkipped,
        selfIntersectionStatus,
        singleFaceFoldStatus,
        brepCheckStatus,
        brepValid,
        solidCount,
        faceCount: faces.length,
      };
    }

    if (skippedReasons.length > 0) {
      const incompleteReason = skippedReasons.join('；');
      return {
        status: 'INCOMPLETE',
        failureStage: 'PREVIEW_SKIPPED',
        offendingFaceIndices: [],
        warnings: [...warnings, incompleteReason],
        incompleteReason,
        isPreviewMode: previewMode,
        checkedFaceCount: faces.length,
        candidateFacePairsChecked,
        adjacentPairsSkipped,
        seamEdgesSkipped,
        selfIntersectionStatus,
        singleFaceFoldStatus,
        brepCheckStatus,
        brepValid,
        solidCount,
        faceCount: faces.length,
      };
    }

    return {
      status: 'PASSED',
      failureStage: 'PASSED',
      offendingFaceIndices: [],
      warnings,
      isPreviewMode: previewMode,
      checkedFaceCount: faces.length,
      candidateFacePairsChecked,
      adjacentPairsSkipped,
      seamEdgesSkipped,
      selfIntersectionStatus,
      singleFaceFoldStatus,
      brepCheckStatus,
      brepValid,
      solidCount,
      faceCount: faces.length,
    };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    const msg = `掃掠幾何驗證過程拋出未預期例外: ${detail}`;
    return {
      status: 'INCOMPLETE',
      failureStage: 'PRECHECK',
      offendingFaceIndices: [],
      warnings: [...warnings, msg],
      incompleteReason: msg,
      reason: msg,
      isPreviewMode: previewMode,
      checkedFaceCount: 0,
      candidateFacePairsChecked: 0,
      adjacentPairsSkipped: 0,
      seamEdgesSkipped: 0,
      selfIntersectionStatus: 'INCOMPLETE',
      singleFaceFoldStatus: 'INCOMPLETE',
      brepCheckStatus: 'INCOMPLETE',
      brepValid: false,
      solidCount: 0,
      faceCount: 0,
    };
  } finally {
    scope.dispose();
  }
}
