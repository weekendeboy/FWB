/**
 * 縮進圓角型別契約、向量幾何輔助與自然停止距離預檢
 * File: FreeWebCad/src/workers/cad/operations/setbackFillet/setbackValidation.ts
 */

import {
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Vertex,
} from '../../../../types/occ';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import type {
  FilletMode,
  SetbackVertexSpec,
  VariableFilletEdgeSpec,
} from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import { buildSubShapeIndex, SubShapeIndex } from '../tesselate';
import { cloneShape } from '../makeTransform';
import {
  type SeamEdgeDescriptor,
  type RelocateSeamEdgesOptions,
  relocateSeamEdgesOnFinalShape,
} from '../filletRecovery/filletShapeHealer';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';

export type EdgeConvexity = 'CONVEX' | 'CONCAVE' | 'SMOOTH';
export type VertexCornerConvexity = 'ALL_CONVEX' | 'ALL_CONCAVE' | 'MIXED_SADDLE';

export type SetbackPatchStrategy =
  | 'VARIATIONAL_2N_G2'
  | 'VARIATIONAL_2N_G1'
  | 'QUAD_RADIAL_FILLING'
  | 'QUAD_RADIAL_COONS_FALLBACK';

export interface SetbackFilletRuntimeApis {
  hasCopy2: boolean;
  hasSplitter1: boolean;
  hasSection3: boolean;
  hasMakeFace8: boolean;
  hasMakeFace9: boolean;
  hasMakeFace16: boolean;
  hasMakeFace21: boolean;
  hasGeom2dBSpline1: boolean;
  hasMakeFilling: boolean;
  hasLoadInitSurface: boolean;
  hasGeomFillBSplineCurves4: boolean;
  hasGeomFillBSplineCurves1: boolean;
  hasSewing: boolean;
  hasMakeSolid3: boolean;
  hasShapeFix2: boolean;
  hasExtremaDist2: boolean;
  hasOuterWire: boolean;
  hasSurface2: boolean;
  hasAdaptorSurfaceD1: boolean;
  hasAdaptorCurveD1: boolean;
}

export interface IncidentEdgeRecord {
  edgeIndexInSolid: number;
  edge: TopoDS_Edge;
  edgeLength: number;
  outgoingTangent: Vector3D;
  leftFaceIndex: number;
  rightFaceIndex: number;
  internalDihedralRad: number;
  convexity: EdgeConvexity;
  filletRadius: number;
  setbackDistance: number;
  isFilleted: boolean;
}

export interface VertexCyclicNeighborhood {
  vertex: TopoDS_Vertex;
  vertexPoint: Vector3D;
  averageOutwardNormal: Vector3D;
  orderedEdges: IncidentEdgeRecord[];
  orderedFaces: TopoDS_Face[];
  orderedFaceIndices: number[];
  inFaceAnglesRad: number[];
  cornerConvexity: VertexCornerConvexity;
}

export interface EdgeSetbackValidationEntry {
  edgeIndex: number;
  filletRadius: number;
  requestedSetback: number;
  naturalStopDistance: number;
  minSafeSetback: number;
  maxAllowedByLength: number;
  valid: boolean;
  reason?: string;
}

export interface SetbackDistanceValidationReport {
  allValid: boolean;
  entries: EdgeSetbackValidationEntry[];
  firstErrorMessage?: string;
}

export interface SurfaceUVInversionResult {
  u: number;
  v: number;
  point3D: Vector3D;
  residualMm: number;
  iterations: number;
  converged: boolean;
}

export interface BridgeBezier2DResult {
  poles2d: [
    { u: number; v: number },
    { u: number; v: number },
    { u: number; v: number },
    { u: number; v: number },
  ];
  usedRayIntersection: boolean;
  startCurvature2D: number;
  endCurvature2D: number;
  maxCurvature2D: number;
  minRadiusOfCurvature2D: number;
}

export interface SetbackBridgeEdgeResult {
  edge: TopoDS_Edge;
  poles2d: BridgeBezier2DResult['poles2d'];
  arcLengthMm: number;
  startTangentErrorDeg: number;
  endTangentErrorDeg: number;
  unwrappedPeriodicSeam: boolean;
}

export interface SetbackCenterGuideResult {
  useCenterPoint: boolean;
  centerPoint: Vector3D;
  apexPoint?: Vector3D;
  boundaryCentroid: Vector3D;
  averageNormal: Vector3D;
  minNormalDot: number;
  bijectiveProjectionSafe: boolean;
}

export interface QuadRadialSubdivisionTopology {
  valenceN: number;
  vertexCount: number;
  edgeCount: number;
  faceCount: number;
  eulerCharacteristic: number;
  quadCornerIndices: Array<[number, number, number, number]>;
}

export type G2VerificationStatus = 'VERIFIED' | 'FAILED' | 'UNSUPPORTED';

export interface PatchBoundaryContinuityReport {
  maxG0GapMm: number;
  maxG1AngleDeg: number;
  perEdgeMaxG0Mm: number[];
  perEdgeMaxG1Deg: number[];
  passedG0: boolean;
  passedG1: boolean;
  /** G2 獨立曲率連續性驗證狀態（嚴禁僅憑 G1 達標放行 G2） */
  g2Status?: G2VerificationStatus;
  /** 最大曲率差異（僅於確實完成可靠 G2 曲率量測時填入） */
  maxG2CurvatureDiff?: number;
  /** 是否通過 G2 曲率連續性驗證；不支援可靠量測時固定為 false */
  passedG2?: boolean;
  /** G2 驗證說明（不支援時明確標示「不支援 / 未完成 G2 驗證」） */
  g2Message?: string;
}

export interface SetbackVertexPatchReport {
  vertexPoint: Vector3D;
  valenceN: number;
  cornerConvexity: VertexCornerConvexity;
  strategyUsed: SetbackPatchStrategy;
  usedCenterGuidePoint: boolean;
  patchAreaMm2: number;
  bridgeLengthsMm: number[];
  filletStripRemainingLengthsMm: number[];
  continuity: PatchBoundaryContinuityReport;
  /** 縫合與修復完成後，於最終成品拓撲重定位接縫所得之獨立幾何驗證報告 */
  postHealVerification?: PostHealContinuityValidationReport;
  warnings: string[];
}

export interface MakeSetbackFilletOptions {
  baseShape: TopoDS_Shape;
  mode?: FilletMode;
  radius: number;
  targetEdges: TopoSubShapeRef[];
  variableSpecs?: VariableFilletEdgeSpec[];
  tangentPropagation?: boolean;
  setbackVertices: SetbackVertexSpec[];
  subIndex?: SubShapeIndex;
  previewMode?: boolean;
}

export interface MakeSetbackFilletResult {
  shape: TopoDS_Shape;
  vertexReports: SetbackVertexPatchReport[];
  isolatedSolidIndex: number;
  totalSolidCount: number;
  sewingToleranceUsed: number;
  warnings: string[];
}

export interface Deletable {
  delete(): void;
}

// ============================================================================
// 基礎向量與幾何運算輔助
// ============================================================================

export function getNumericEnum(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'object' && v !== null && 'value' in v) {
    const val = (v as { value?: unknown }).value;
    if (typeof val === 'number') return val;
  }
  return -1;
}

export function addVec(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

export function subVec(a: Vector3D, b: Vector3D): Vector3D {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

export function scaleVec(v: Vector3D, s: number): Vector3D {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

export function dotVec(a: Vector3D, b: Vector3D): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

export function crossVec(a: Vector3D, b: Vector3D): Vector3D {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

export function vecDist(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function normalizeVec(v: Vector3D): Vector3D {
  const m = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(m) || m < 1e-12) return { x: 0, y: 0, z: 1 };
  return { x: v.x / m, y: v.y / m, z: v.z / m };
}

export function isSameShape(a: TopoDS_Shape, b: TopoDS_Shape): boolean {
  return a.IsSame ? a.IsSame(b) : a === b;
}

export function isShapeReversed(oc: OpenCascadeInstance, shape: TopoDS_Shape): boolean {
  if (typeof shape.Orientation_1 !== 'function') return false;
  return (
    getNumericEnum(shape.Orientation_1()) ===
    getNumericEnum(oc.TopAbs_Orientation?.TopAbs_REVERSED)
  );
}

export function copyShapeClean(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  hasCopy2: boolean,
  scope: OCCTScope
): TopoDS_Shape {
  if (hasCopy2 && typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
    return scope.track(copier.Shape());
  }
  return cloneShape(oc, shape, scope);
}

export function solve3x3Linear(M: readonly number[][], rhs: readonly number[]): Vector3D | null {
  const A = M.map((row, idx) => [...row, rhs[idx]]);
  for (let col = 0; col < 3; col++) {
    let piv = col;
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    }
    if (Math.abs(A[piv][col]) < 1e-12) return null;
    if (piv !== col) {
      const tmp = A[col];
      A[col] = A[piv];
      A[piv] = tmp;
    }
    const div = A[col][col];
    for (let j = col; j < 4; j++) A[col][j] /= div;
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const factor = A[r][col];
      for (let j = col; j < 4; j++) A[r][j] -= factor * A[col][j];
    }
  }
  return { x: A[0][3], y: A[1][3], z: A[2][3] };
}

export function measureShapePairDist(
  oc: OpenCascadeInstance,
  s1: TopoDS_Shape,
  s2: TopoDS_Shape,
  scope: OCCTScope
): number | null {
  if (
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo
  ) {
    return null;
  }
  const dss = scope.track(
    new oc.BRepExtrema_DistShapeShape_2(
      s1,
      s2,
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
      oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
    )
  );
  dss.Perform?.();
  return dss.IsDone() ? dss.Value() : null;
}

export function getEdgeEndpointsAndLength(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): {
  start: Vector3D;
  end: Vector3D;
  startTan: Vector3D;
  endTan: Vector3D;
  midpoint: Vector3D;
  length: number;
} {
  const gp = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(edge, gp, false, false);
  const length = Math.abs(gp.Mass());

  const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u0 = ad.FirstParameter();
  const u1 = ad.LastParameter();
  const p0g = scope.track(ad.Value(u0));
  const p1g = scope.track(ad.Value(u1));
  const pMidg = scope.track(ad.Value(0.5 * (u0 + u1)));
  const du = Math.max(1e-6, (u1 - u0) * 1e-4);
  const p0n = scope.track(ad.Value(u0 + du));
  const p1p = scope.track(ad.Value(u1 - du));

  const p0: Vector3D = { x: p0g.X(), y: p0g.Y(), z: p0g.Z() };
  const p1: Vector3D = { x: p1g.X(), y: p1g.Y(), z: p1g.Z() };
  const midpoint: Vector3D = { x: pMidg.X(), y: pMidg.Y(), z: pMidg.Z() };
  const t0 = normalizeVec(subVec({ x: p0n.X(), y: p0n.Y(), z: p0n.Z() }, p0));
  const t1 = normalizeVec(subVec(p1, { x: p1p.X(), y: p1p.Y(), z: p1p.Z() }));

  if (isShapeReversed(oc, edge)) {
    return {
      start: p1,
      end: p0,
      startTan: scaleVec(t1, -1),
      endTan: scaleVec(t0, -1),
      midpoint,
      length,
    };
  }
  return {
    start: p0,
    end: p1,
    startTan: t0,
    endTan: t1,
    midpoint,
    length,
  };
}

export function getEdgePointAtArcDistanceFromVertex(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  vertexPt: Vector3D,
  distance: number,
  scope: OCCTScope
): { point: Vector3D; outgoingTangent: Vector3D; fraction: number } {
  const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u0 = ad.FirstParameter();
  const u1 = ad.LastParameter();
  const g0 = scope.track(ad.Value(u0));
  const g1 = scope.track(ad.Value(u1));
  const p0: Vector3D = { x: g0.X(), y: g0.Y(), z: g0.Z() };
  const p1: Vector3D = { x: g1.X(), y: g1.Y(), z: g1.Z() };
  const startAtU0 = vecDist(p0, vertexPt) <= vecDist(p1, vertexPt);

  const steps = 64;
  const pts: Vector3D[] = [];
  const arcs: number[] = [0];
  for (let i = 0; i <= steps; i++) {
    const frac = i / steps;
    const u = startAtU0 ? u0 + (u1 - u0) * frac : u1 - (u1 - u0) * frac;
    const gp = scope.track(ad.Value(u));
    const pt: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };
    if (i > 0) arcs.push(arcs[i - 1] + vecDist(pts[i - 1], pt));
    pts.push(pt);
  }
  const totalArc = Math.max(1e-9, arcs[steps]);
  const targetArc = Math.max(0, Math.min(totalArc, distance));
  let idx = 0;
  while (idx + 1 < steps && arcs[idx + 1] < targetArc) idx++;
  const aA = arcs[idx];
  const aB = arcs[idx + 1];
  const alpha = aB > aA + 1e-12 ? (targetArc - aA) / (aB - aA) : 0;
  const pt = addVec(scaleVec(pts[idx], 1 - alpha), scaleVec(pts[idx + 1], alpha));
  const dirVec = normalizeVec(subVec(pts[idx + 1], pts[idx]));
  return {
    point: pt,
    outgoingTangent: dirVec,
    fraction: targetArc / totalArc,
  };
}

// ============================================================================
// 1. 執行期 WASM 綁定能力探針
// ============================================================================

export function resolveSetbackFilletRuntimeApis(
  oc: OpenCascadeInstance
): SetbackFilletRuntimeApis {
  const mfProto = oc.BRepOffsetAPI_MakeFilling?.prototype as
    | { LoadInitSurface?: unknown }
    | undefined;
  const surfProto = oc.BRepAdaptor_Surface_2?.prototype as { D1?: unknown } | undefined;
  const curProto = oc.BRepAdaptor_Curve_2?.prototype as { D1?: unknown } | undefined;

  return {
    hasCopy2: typeof oc.BRepBuilderAPI_Copy_2 === 'function',
    hasSplitter1: typeof oc.BRepAlgoAPI_Splitter_1 === 'function',
    hasSection3: typeof oc.BRepAlgoAPI_Section_3 === 'function',
    hasMakeFace8: typeof oc.BRepBuilderAPI_MakeFace_8 === 'function',
    hasMakeFace9: typeof oc.BRepBuilderAPI_MakeFace_9 === 'function',
    hasMakeFace16: typeof oc.BRepBuilderAPI_MakeFace_16 === 'function',
    hasMakeFace21: typeof oc.BRepBuilderAPI_MakeFace_21 === 'function',
    hasGeom2dBSpline1: typeof oc.Geom2d_BSplineCurve_1 === 'function',
    hasMakeFilling: typeof oc.BRepOffsetAPI_MakeFilling === 'function',
    hasLoadInitSurface: Boolean(mfProto && typeof mfProto.LoadInitSurface === 'function'),
    hasGeomFillBSplineCurves4: typeof oc.GeomFill_BSplineCurves_4 === 'function',
    hasGeomFillBSplineCurves1: typeof oc.GeomFill_BSplineCurves_1 === 'function',
    hasSewing: typeof oc.BRepBuilderAPI_Sewing === 'function',
    hasMakeSolid3: typeof oc.BRepBuilderAPI_MakeSolid_3 === 'function',
    hasShapeFix2: typeof oc.ShapeFix_Shape_2 === 'function',
    hasExtremaDist2: typeof oc.BRepExtrema_DistShapeShape_2 === 'function',
    hasOuterWire: Boolean(oc.BRepTools && typeof oc.BRepTools.OuterWire === 'function'),
    hasSurface2: Boolean(oc.BRep_Tool && typeof oc.BRep_Tool.Surface_2 === 'function'),
    hasAdaptorSurfaceD1: Boolean(surfProto && typeof surfProto.D1 === 'function'),
    hasAdaptorCurveD1: Boolean(curProto && typeof curProto.D1 === 'function'),
  };
}

// ============================================================================
// 2 & 3. 自然停止距離公式與多邊縮進安全預檢
// ============================================================================

export function computeNaturalStopDistanceOnFace(input: {
  radiusI: number;
  radiusJ: number;
  dihedralI: number;
  dihedralJ: number;
  inFaceAngleRad: number;
}): { widthI: number; widthJ: number; stopI: number; stopJ: number } {
  const { radiusI, radiusJ, dihedralI, dihedralJ, inFaceAngleRad } = input;
  const cot = (theta: number): number => {
    const half = Math.max(1e-4, Math.min(Math.PI - 1e-4, theta * 0.5));
    return Math.cos(half) / Math.sin(half);
  };

  // 使用邊半徑與凹凸補正確保寬度取正值
  const wI = Math.abs(radiusI * cot(dihedralI));
  const wJ = Math.abs(radiusJ * cot(dihedralJ));
  const alpha = Math.max(1e-3, Math.min(Math.PI - 1e-3, inFaceAngleRad));
  const sinA = Math.sin(alpha);
  const cosA = Math.cos(alpha);

  const stopI = Math.max(0, (wJ + wI * cosA) / sinA);
  const stopJ = Math.max(0, (wI + wJ * cosA) / sinA);

  return {
    widthI: wI,
    widthJ: wJ,
    stopI,
    stopJ,
  };
}

export function validateVertexSetbackDistances(
  edges: ReadonlyArray<{
    edgeIndex: number;
    edgeLength: number;
    filletRadius: number;
    internalDihedralRad: number;
    requestedSetback: number;
    oppositeEndSetback?: number;
  }>,
  inFaceAnglesRad: readonly number[],
  safetyRatio = 0.05
): SetbackDistanceValidationReport {
  const n = edges.length;
  if (n < 2 || inFaceAnglesRad.length !== n) {
    throw new Error('validateVertexSetbackDistances: 匯聚邊與面內夾角陣列長度必須相等且至少 2 條。');
  }

  const naturalStops = new Array<number>(n).fill(0);
  const maxAdjRadii = edges.map((e) => e.filletRadius);

  for (let k = 0; k < n; k++) {
    const i = k;
    const j = (k + 1) % n;
    const ei = edges[i];
    const ej = edges[j];
    const res = computeNaturalStopDistanceOnFace({
      radiusI: ei.filletRadius,
      radiusJ: ej.filletRadius,
      dihedralI: ei.internalDihedralRad,
      dihedralJ: ej.internalDihedralRad,
      inFaceAngleRad: inFaceAnglesRad[k],
    });
    naturalStops[i] = Math.max(naturalStops[i], res.stopI);
    naturalStops[j] = Math.max(naturalStops[j], res.stopJ);
    maxAdjRadii[i] = Math.max(maxAdjRadii[i], ej.filletRadius);
    maxAdjRadii[j] = Math.max(maxAdjRadii[j], ei.filletRadius);
  }

  let allValid = true;
  let firstErrorMessage: string | undefined;

  const entries: EdgeSetbackValidationEntry[] = edges.map((e, i) => {
    const nat = naturalStops[i];
    const minSafe = nat + safetyRatio * maxAdjRadii[i];
    const opp = e.oppositeEndSetback ?? 0;
    const maxLen = Math.max(0, e.edgeLength - opp - 1e-2);

    let valid = true;
    let reason: string | undefined;

    if (!Number.isFinite(e.requestedSetback) || e.requestedSetback < minSafe - 1e-9) {
      valid = false;
      reason = `邊 #${e.edgeIndex} 縮進距離 (${e.requestedSetback.toFixed(3)} mm) 低於自然停止距離安全下限 (${minSafe.toFixed(3)} mm，自然極限 ${nat.toFixed(3)} mm)。`;
    } else if (e.requestedSetback > maxLen + 1e-9) {
      valid = false;
      reason = `邊 #${e.edgeIndex} 縮進距離 (${e.requestedSetback.toFixed(3)} mm) 超過可用邊長上限 (${maxLen.toFixed(3)} mm，可能與對端縮進重疊)。`;
    }

    if (!valid) {
      allValid = false;
      if (!firstErrorMessage) firstErrorMessage = reason;
    }

    return {
      edgeIndex: e.edgeIndex,
      filletRadius: e.filletRadius,
      requestedSetback: e.requestedSetback,
      naturalStopDistance: nat,
      minSafeSetback: minSafe,
      maxAllowedByLength: maxLen,
      valid,
      reason,
    };
  });

  return {
    allValid,
    entries,
    firstErrorMessage,
  };
}

// ============================================================================
// 4. 2D 參數域三次 Bézier 橋接曲線與肩比曲率解析
// ============================================================================

// ============================================================================
// 5. Sprint 4 S4-4：局部空間預檢、碰撞定位與禁止自動縮半徑
// ============================================================================

export type FilletClearanceConflictReason =
  | 'INSUFFICIENT_CLEARANCE'
  | 'HOLE_EROSION'
  | 'STEP_FACE_EROSION'
  | 'SHORT_EDGE_OVERFLOW'
  | 'SHARP_CORNER_OVERFLOW';

export interface FilletClearanceConflictDiagnostic {
  /** 衝突邊識別碼（如 persistentId 或 Edge:<localIndex>） */
  edgeId: string;
  /** 衝突邊於 SubShapeIndex 之 0-based 索引（無法映射時為 -1） */
  edgeIndex: number;
  /** 碰撞／侵蝕發生之 3D 世界座標 */
  collisionPoint: Vector3D;
  /** 取樣於邊上之正規化參數 t ∈ [0, 1] */
  sampleParamU: number;
  /** 使用者指定（或變半徑 law 該站點求得）之圓角半徑 (mm) */
  requestedRadiusMm: number;
  /** 依局部內角 θ 估算之切點理論占用長度 R * cot(θ / 2) (mm) */
  requiredOccupancyMm: number;
  /** 量測到之相鄰可用寬度 (mm) */
  availableWidthMm: number;
  /** 由可用寬度反推之建議半徑上限 (mm)，嚴格 <= availableWidth / cot(θ/2) */
  recommendedMaxRadiusMm: number;
  /** 該取樣位置之局部截面內角 θ (rad) */
  internalAngleRad: number;
  /** 衝突分類 */
  reason: FilletClearanceConflictReason;
  /** 發生衝突之受保護面索引（若涉及孔／台階或對側邊） */
  obstacleFaceIndex?: number;
  /** 是否在該邊啟用加密取樣（曲面／尖角／變半徑峰值／短邊） */
  denseSampled: boolean;
  /** 人類可讀中文診斷說明 */
  message: string;
}

export interface FilletEdgeClearanceSummary {
  edgeId: string;
  edgeIndex: number;
  edgeLengthMm: number;
  maxRequestedRadiusMm: number;
  maxRequiredOccupancyMm: number;
  minAvailableWidthMm: number;
  minInternalAngleRad: number;
  recommendedMaxRadiusMm: number;
  denseSampled: boolean;
  sampleCount: number;
  passed: boolean;
}

export interface FilletLocalClearanceReport {
  valid: boolean;
  conflicts: FilletClearanceConflictDiagnostic[];
  edgeSummaries: FilletEdgeClearanceSummary[];
  firstConflict?: FilletClearanceConflictDiagnostic;
  firstErrorMessage?: string;
}

export class FilletLocalClearanceError extends Error {
  public readonly code = 'FILLET_LOCAL_CLEARANCE_INSUFFICIENT';
  public readonly report: FilletLocalClearanceReport;
  public readonly conflict: FilletClearanceConflictDiagnostic;

  constructor(report: FilletLocalClearanceReport, prefix = 'makeFilletChamfer') {
    const c = report.firstConflict!;
    const msg =
      `${prefix}: Fillet operation failed [FILLET_LOCAL_CLEARANCE_INSUFFICIENT] 局部空間不足或侵蝕受保護幾何：` +
      `衝突邊=${c.edgeId}，原因=${c.reason}，` +
      `碰撞座標=(${c.collisionPoint.x.toFixed(3)}, ${c.collisionPoint.y.toFixed(3)}, ${c.collisionPoint.z.toFixed(3)})，` +
      `指定半徑=${c.requestedRadiusMm.toFixed(3)} mm，理論占用=${c.requiredOccupancyMm.toFixed(3)} mm，` +
      `可用寬度=${c.availableWidthMm.toFixed(3)} mm，建議半徑上限=${c.recommendedMaxRadiusMm.toFixed(3)} mm。`;
    super(msg);
    this.name = 'FilletLocalClearanceError';
    this.report = report;
    this.conflict = c;
  }
}

export interface FilletEdgePrecheckTarget {
  edge: TopoDS_Edge;
  edgeId: string;
  edgeIndex: number;
  radius: number;
  /** 若為變半徑圓角，提供曲線參數正規化 t ∈ [0, 1] -> R(t) */
  variableRadiusAt?: (tNormalized: number) => number;
  /** 控制站點正規化參數 u ∈ (0, 1) */
  controlPointUs?: readonly number[];
  maxRadiusHint?: number;
}

export interface PrecheckFilletClearanceOptions {
  baseShape: TopoDS_Shape;
  targets: readonly FilletEdgePrecheckTarget[];
  subIndex?: SubShapeIndex;
  /** 浮點比對容差（預設 1e-3 mm） */
  toleranceMm?: number;
  /** 是否啟用孔洞與台階面保護（預設 true） */
  protectHolesAndSteps?: boolean;
}

/**
 * 直線平面截面依內角 θ (rad) 估算切點理論占用長度：
 *   d = R * cot(θ / 2)
 * 例如 θ = 60° (π/3)、R = 5 mm 時，理論占用長度 ≈ 8.660254 mm。
 */
export function computePlanarTangentOccupancy(
  radius: number,
  internalAngleRad: number
): number {
  if (!Number.isFinite(radius) || radius <= 0) {
    return 0;
  }
  if (!Number.isFinite(internalAngleRad)) {
    return radius;
  }
  const twoPi = 2 * Math.PI;
  const wrapped = ((internalAngleRad % twoPi) + twoPi) % twoPi;
  const effTheta = wrapped > Math.PI ? twoPi - wrapped : wrapped;
  if (effTheta >= Math.PI - 1e-6) {
    return 0;
  }
  const clamped = Math.max(1e-4, Math.min(Math.PI - 1e-6, effTheta));
  const half = clamped * 0.5;
  return Math.abs(radius * (Math.cos(half) / Math.sin(half)));
}

/**
 * 依局部可用寬度與內角 θ (rad) 反推理論最大建議半徑上限：
 *   R_max = availableWidth / cot(θ / 2) = availableWidth * tan(θ / 2)
 */
export function computeMaxRadiusFromAvailableWidth(
  availableWidthMm: number,
  internalAngleRad: number
): number {
  if (!Number.isFinite(availableWidthMm) || availableWidthMm <= 0) {
    return 0;
  }
  const unitOcc = computePlanarTangentOccupancy(1, internalAngleRad);
  if (!Number.isFinite(unitOcc) || unitOcc <= 1e-6) {
    return availableWidthMm;
  }
  return availableWidthMm / unitOcc;
}

function roundDownRadiusLimit(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 0;
  return Math.max(0, Math.floor(rawMax * 10000) / 10000);
}

export interface AdaptiveSampleParamsInput {
  edgeLengthMm: number;
  isCurvedEdge: boolean;
  hasCurvedAdjacentFace: boolean;
  maxRadiusMm: number;
  variableRadiusAt?: (tNormalized: number) => number;
  controlPointUs?: readonly number[];
  sharpAngleHint?: boolean;
  extraFocusUs?: readonly number[];
}

/**
 * 產生自適應加密取樣參數 t ∈ [0.02, 0.98]：
 * 在曲面、尖角、變半徑峰值與短邊附近加密取樣。
 */
export function buildAdaptiveEdgeSampleParams(input: AdaptiveSampleParamsInput): {
  params: number[];
  denseSampled: boolean;
  isShortEdge: boolean;
} {
  const candidates: number[] = [0.05, 0.25, 0.5, 0.75, 0.95];
  let denseSampled = false;

  const isShortEdge =
    Number.isFinite(input.edgeLengthMm) &&
    input.edgeLengthMm > 0 &&
    input.edgeLengthMm < Math.max(input.maxRadiusMm * 3.0, 10.0);

  if (input.isCurvedEdge || input.hasCurvedAdjacentFace) {
    denseSampled = true;
    const count = 17;
    for (let i = 0; i < count; i++) {
      candidates.push(0.03 + (0.94 * i) / (count - 1));
    }
  }

  if (isShortEdge) {
    denseSampled = true;
    const count = 17;
    for (let i = 0; i < count; i++) {
      candidates.push(0.02 + (0.96 * i) / (count - 1));
    }
  }

  if (input.sharpAngleHint) {
    denseSampled = true;
    candidates.push(0.02, 0.06, 0.1, 0.15, 0.85, 0.9, 0.94, 0.98);
  }

  if (input.extraFocusUs && input.extraFocusUs.length > 0) {
    denseSampled = true;
    for (const u of input.extraFocusUs) {
      if (Number.isFinite(u)) {
        candidates.push(u, u - 0.02, u + 0.02);
      }
    }
  }

  if (input.variableRadiusAt) {
    denseSampled = true;
    if (input.controlPointUs) {
      for (const u of input.controlPointUs) {
        if (Number.isFinite(u)) {
          candidates.push(u, u - 0.03, u + 0.03, u - 0.015, u + 0.015);
        }
      }
    }
    const scanCount = 33;
    const scanUs: number[] = [];
    const scanRs: number[] = [];
    let minR = Infinity;
    let maxR = -Infinity;
    let peakU = 0.5;
    for (let i = 0; i < scanCount; i++) {
      const u = i / (scanCount - 1);
      const r = input.variableRadiusAt(u);
      scanUs.push(u);
      scanRs.push(r);
      if (r < minR) minR = r;
      if (r > maxR) {
        maxR = r;
        peakU = u;
      }
    }
    if (maxR > minR + 1e-6) {
      candidates.push(peakU, peakU - 0.03, peakU + 0.03, peakU - 0.015, peakU + 0.015);
      for (let i = 1; i < scanCount - 1; i++) {
        if (
          scanRs[i] >= scanRs[i - 1] &&
          scanRs[i] >= scanRs[i + 1] &&
          scanRs[i] > minR + 1e-6
        ) {
          const u = scanUs[i];
          candidates.push(u, u - 0.03, u + 0.03, u - 0.015, u + 0.015);
        }
      }
    }
  }

  const clampedSorted = candidates
    .filter((u) => Number.isFinite(u))
    .map((u) => Math.max(0.02, Math.min(0.98, u)))
    .sort((a, b) => a - b);

  const deduped: number[] = [];
  for (const u of clampedSorted) {
    if (deduped.length === 0 || Math.abs(u - deduped[deduped.length - 1]) > 1e-3) {
      deduped.push(u);
    }
  }

  // 若樣本數超過上限 41，等步長抽樣並保留頭尾
  if (deduped.length > 41) {
    const capped: number[] = [];
    for (let i = 0; i < 41; i++) {
      const idx = Math.round((i * (deduped.length - 1)) / 40);
      capped.push(deduped[idx]);
    }
    return { params: capped, denseSampled, isShortEdge };
  }

  return { params: deduped, denseSampled, isShortEdge };
}

interface CachedFaceInfo {
  index: number;
  face: TopoDS_Face;
  surfType: number;
  isPlanar: boolean;
  isCylindrical: boolean;
  planeOrigin?: Vector3D;
  planeNormal?: Vector3D;
  cylAxisLoc?: Vector3D;
  cylAxisDir?: Vector3D;
  cylRadius?: number;
  centroid: Vector3D;
  isConcaveHoleFace: boolean;
  allEdgeIndices: number[];
  outerEdgeIndices: Set<number>;
  innerEdgeIndices: Set<number>;
}

interface CachedEdgeInfo {
  index: number;
  edge: TopoDS_Edge;
  isCurved: boolean;
  isClosedCircle: boolean;
  circleCenter?: Vector3D;
  circleRadius?: number;
  length: number;
  startPt: Vector3D;
  endPt: Vector3D;
  polyline: Vector3D[];
  adjFaceIndices: number[];
  isSeamEdge: boolean;
}

function getEdgeOrientationInFace(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  face: TopoDS_Face,
  scope: OCCTScope
): number | null {
  const revEnum = getNumericEnum(oc.TopAbs_Orientation?.TopAbs_REVERSED);
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      face,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const fe = scope.track(oc.TopoDS.Edge_1(scope.track(exp.Current())));
    if (isSameShape(fe, edge)) {
      const ori = typeof fe.Orientation_1 === 'function' ? getNumericEnum(fe.Orientation_1()) : -1;
      return ori === revEnum ? -1 : 1;
    }
    exp.Next();
  }
  return null;
}

function sampleFaceOutwardNormalAt(
  oc: OpenCascadeInstance,
  faceInfo: CachedFaceInfo,
  pt: Vector3D,
  scope: OCCTScope
): Vector3D {
  if (faceInfo.isPlanar && faceInfo.planeNormal) {
    return faceInfo.planeNormal;
  }

  const face = faceInfo.face;
  const revEnum = getNumericEnum(oc.TopAbs_Orientation?.TopAbs_REVERSED);
  const faceIsRev =
    typeof face.Orientation_1 === 'function' && getNumericEnum(face.Orientation_1()) === revEnum;
  const sign = faceIsRev ? -1 : 1;

  if (faceInfo.isCylindrical && faceInfo.cylAxisLoc && faceInfo.cylAxisDir) {
    const delta = subVec(pt, faceInfo.cylAxisLoc);
    const axialProj = dotVec(delta, faceInfo.cylAxisDir);
    const radial = subVec(delta, scaleVec(faceInfo.cylAxisDir, axialProj));
    if (Math.hypot(radial.x, radial.y, radial.z) > 1e-9) {
      return scaleVec(normalizeVec(radial), sign);
    }
  }

  const ad = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
  if (
    typeof ad.FirstUParameter === 'function' &&
    typeof ad.LastUParameter === 'function' &&
    typeof ad.FirstVParameter === 'function' &&
    typeof ad.LastVParameter === 'function' &&
    typeof ad.Value === 'function' &&
    typeof ad.D1 === 'function'
  ) {
    const u0 = ad.FirstUParameter();
    const u1 = ad.LastUParameter();
    const v0 = ad.FirstVParameter();
    const v1 = ad.LastVParameter();
    if ([u0, u1, v0, v1].every(Number.isFinite) && u1 > u0 && v1 > v0) {
      let bestU = 0.5 * (u0 + u1);
      let bestV = 0.5 * (v0 + v1);
      let bestD2 = Infinity;
      for (let pass = 0; pass < 2; pass++) {
        const steps = 6;
        const uLo = pass === 0 ? u0 : Math.max(u0, bestU - (u1 - u0) * 0.18);
        const uHi = pass === 0 ? u1 : Math.min(u1, bestU + (u1 - u0) * 0.18);
        const vLo = pass === 0 ? v0 : Math.max(v0, bestV - (v1 - v0) * 0.18);
        const vHi = pass === 0 ? v1 : Math.min(v1, bestV + (v1 - v0) * 0.18);
        for (let iu = 0; iu <= steps; iu++) {
          const u = uLo + ((uHi - uLo) * iu) / steps;
          for (let iv = 0; iv <= steps; iv++) {
            const v = vLo + ((vHi - vLo) * iv) / steps;
            const gp = scope.track(ad.Value(u, v));
            const dx = gp.X() - pt.x;
            const dy = gp.Y() - pt.y;
            const dz = gp.Z() - pt.z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestU = u;
              bestV = v;
            }
          }
        }
      }
      const pTmp = scope.track(new oc.gp_Pnt_1());
      const d1u = scope.track(new oc.gp_Vec_1());
      const d1v = scope.track(new oc.gp_Vec_1());
      ad.D1(bestU, bestV, pTmp, d1u, d1v);
      const nVec = crossVec(
        { x: d1u.X(), y: d1u.Y(), z: d1u.Z() },
        { x: d1v.X(), y: d1v.Y(), z: d1v.Z() }
      );
      if (Math.hypot(nVec.x, nVec.y, nVec.z) > 1e-12) {
        return scaleVec(normalizeVec(nVec), sign);
      }
    }
  }

  return normalizeVec(subVec(pt, faceInfo.centroid));
}

function pointInPolygon2D(
  px: number,
  py: number,
  segments: ReadonlyArray<{ ax: number; ay: number; bx: number; by: number }>
): boolean {
  let inside = false;
  for (const s of segments) {
    const condY = (s.ay > py) !== (s.by > py);
    if (!condY) continue;
    const xCross = s.ax + ((py - s.ay) * (s.bx - s.ax)) / (s.by - s.ay);
    if (px < xCross) {
      inside = !inside;
    }
  }
  return inside;
}

function closestPointOnSegment3D(p: Vector3D, a: Vector3D, b: Vector3D): { pt: Vector3D; t: number; dist: number } {
  const ab = subVec(b, a);
  const lenSq = dotVec(ab, ab);
  if (lenSq <= 1e-16) {
    return { pt: a, t: 0, dist: vecDist(p, a) };
  }
  const t = Math.max(0, Math.min(1, dotVec(subVec(p, a), ab) / lenSq));
  const pt = addVec(a, scaleVec(ab, t));
  return { pt, t, dist: vecDist(p, pt) };
}

function isEdgeIncidentToEdge(a: CachedEdgeInfo, b: CachedEdgeInfo, tol = 1e-3): boolean {
  return (
    vecDist(a.startPt, b.startPt) <= tol ||
    vecDist(a.startPt, b.endPt) <= tol ||
    vecDist(a.endPt, b.startPt) <= tol ||
    vecDist(a.endPt, b.endPt) <= tol
  );
}

/**
 * 執行 S4-4 局部空間預檢、碰撞座標定位與受保護孔／台階面侵蝕偵測。
 * 絕不修改或縮小使用者指定半徑；若發現任何衝突即回報結構化診斷。
 */
export function precheckFilletLocalClearance(
  oc: OpenCascadeInstance,
  options: PrecheckFilletClearanceOptions
): FilletLocalClearanceReport {
  const { baseShape, targets } = options;
  const tol = options.toleranceMm ?? 1e-3;
  const protectHolesAndSteps = options.protectHolesAndSteps ?? true;

  if (!baseShape || baseShape.IsNull() || targets.length === 0) {
    return { valid: true, conflicts: [], edgeSummaries: [] };
  }

  const localScope = new OCCTScope();
  try {
    const subIndex = options.subIndex ?? buildSubShapeIndex(oc, baseShape, localScope);
    if (subIndex.faceCount === 0 || subIndex.edgeCount === 0) {
      return { valid: true, conflicts: [], edgeSummaries: [] };
    }

    const planeTypeVal = getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
    const cylTypeVal = getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder);
    const coneTypeVal = getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cone);
    const lineCurveVal = getNumericEnum(oc.GeomAbs_CurveType?.GeomAbs_Line);
    const circleCurveVal = getNumericEnum(oc.GeomAbs_CurveType?.GeomAbs_Circle);
    const revEnum = getNumericEnum(oc.TopAbs_Orientation?.TopAbs_REVERSED);
    const hasOuterWire = Boolean(oc.BRepTools && typeof oc.BRepTools.OuterWire === 'function');

    // ---- 1. 快取所有邊線資訊（折線取樣、端點、弧長、曲線類型） ----
    const edgeInfos: CachedEdgeInfo[] = [];
    for (let ei = 0; ei < subIndex.edgeCount; ei++) {
      const edge = localScope.track(oc.TopoDS.Edge_1(subIndex.edges[ei]));
      const ad = localScope.track(new oc.BRepAdaptor_Curve_2(edge));
      const cType = getNumericEnum(ad.GetType());
      const u0 = ad.FirstParameter();
      const u1 = ad.LastParameter();
      const isLine = cType === lineCurveVal;
      const isCircle = cType === circleCurveVal;
      const isClosedCircle = isCircle && Number.isFinite(u0) && Number.isFinite(u1) && Math.abs(u1 - u0) > 2 * Math.PI - 1e-3;

      let circleCenter: Vector3D | undefined;
      let circleRadius: number | undefined;
      if (isCircle && typeof ad.Circle === 'function') {
        try {
          const circ = localScope.track(ad.Circle());
          const cLoc = localScope.track(circ.Location());
          circleCenter = { x: cLoc.X(), y: cLoc.Y(), z: cLoc.Z() };
          circleRadius = circ.Radius();
        } catch {
          circleCenter = undefined;
          circleRadius = undefined;
        }
      }

      const gp = localScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, gp, false, false);
      let length = Math.abs(gp.Mass());

      const polyline: Vector3D[] = [];
      if (Number.isFinite(u0) && Number.isFinite(u1) && u1 > u0) {
        const segSamples = isLine ? 1 : isClosedCircle ? 32 : 16;
        for (let k = 0; k <= segSamples; k++) {
          const u = u0 + ((u1 - u0) * k) / segSamples;
          const p = localScope.track(ad.Value(u));
          polyline.push({ x: p.X(), y: p.Y(), z: p.Z() });
        }
      }

      if ((!Number.isFinite(length) || length <= 1e-9) && polyline.length >= 2) {
        let polyLen = 0;
        for (let k = 1; k < polyline.length; k++) {
          polyLen += vecDist(polyline[k - 1], polyline[k]);
        }
        length = polyLen;
      }

      const startPt = polyline[0] ?? { x: 0, y: 0, z: 0 };
      const endPt = polyline[polyline.length - 1] ?? startPt;

      edgeInfos.push({
        index: ei,
        edge,
        isCurved: !isLine,
        isClosedCircle,
        circleCenter,
        circleRadius,
        length,
        startPt,
        endPt,
        polyline,
        adjFaceIndices: [],
        isSeamEdge: false,
      });
    }

    const findEdgeIdx = (edgeShape: TopoDS_Shape): number => {
      for (let i = 0; i < edgeInfos.length; i++) {
        if (isSameShape(edgeInfos[i].edge, edgeShape)) {
          return i;
        }
      }
      return -1;
    };

    // ---- 2. 快取所有面資訊（曲面類型、外法向、外/內線框邊集、凹孔分類） ----
    const faceInfos: CachedFaceInfo[] = [];
    const edgeOccurrencesPerFace = new Int32Array(edgeInfos.length);

    for (let fi = 0; fi < subIndex.faceCount; fi++) {
      const face = localScope.track(oc.TopoDS.Face_1(subIndex.faces[fi]));
      const ad = localScope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const sType = getNumericEnum(ad.GetType());
      const isPlanar = sType === planeTypeVal;
      const isCylindrical = sType === cylTypeVal;
      const isConical = sType === coneTypeVal;
      const faceIsRev =
        typeof face.Orientation_1 === 'function' && getNumericEnum(face.Orientation_1()) === revEnum;
      const sign = faceIsRev ? -1 : 1;

      const fgp = localScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, fgp, false, false);
      const fcm = localScope.track(fgp.CentreOfMass());
      const centroid: Vector3D = { x: fcm.X(), y: fcm.Y(), z: fcm.Z() };

      let planeOrigin: Vector3D | undefined;
      let planeNormal: Vector3D | undefined;
      if (isPlanar) {
        const pln = localScope.track(ad.Plane());
        const ax = localScope.track(pln.Position());
        const loc = localScope.track(ax.Location());
        const dir = localScope.track(ax.Direction());
        planeOrigin = { x: loc.X(), y: loc.Y(), z: loc.Z() };
        planeNormal = scaleVec(normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() }), sign);
      }

      let cylAxisLoc: Vector3D | undefined;
      let cylAxisDir: Vector3D | undefined;
      let cylRadius: number | undefined;
      let isConcaveHoleFace = false;

      if (isCylindrical && typeof ad.Cylinder === 'function') {
        const cyl = localScope.track(ad.Cylinder());
        const ax = localScope.track(cyl.Axis());
        const loc = localScope.track(ax.Location());
        const dir = localScope.track(ax.Direction());
        cylAxisLoc = { x: loc.X(), y: loc.Y(), z: loc.Z() };
        cylAxisDir = normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() });
        cylRadius = cyl.Radius();

        // 以軸線外法向判定內凹孔壁面（圓柱面朝軸線指入代表為孔）
        if (
          typeof ad.FirstUParameter === 'function' &&
          typeof ad.LastUParameter === 'function' &&
          typeof ad.FirstVParameter === 'function' &&
          typeof ad.LastVParameter === 'function' &&
          typeof ad.Value === 'function' &&
          typeof ad.D1 === 'function'
        ) {
          const uMid = 0.5 * (ad.FirstUParameter() + ad.LastUParameter());
          const vMid = 0.5 * (ad.FirstVParameter() + ad.LastVParameter());
          const pMid = localScope.track(ad.Value(uMid, vMid));
          const pTmp = localScope.track(new oc.gp_Pnt_1());
          const d1u = localScope.track(new oc.gp_Vec_1());
          const d1v = localScope.track(new oc.gp_Vec_1());
          ad.D1(uMid, vMid, pTmp, d1u, d1v);
          const nRaw = scaleVec(
            normalizeVec(
              crossVec(
                { x: d1u.X(), y: d1u.Y(), z: d1u.Z() },
                { x: d1v.X(), y: d1v.Y(), z: d1v.Z() }
              )
            ),
            sign
          );
          const delta = subVec({ x: pMid.X(), y: pMid.Y(), z: pMid.Z() }, cylAxisLoc);
          const radial = normalizeVec(subVec(delta, scaleVec(cylAxisDir, dotVec(delta, cylAxisDir))));
          if (dotVec(nRaw, radial) < -0.5) {
            isConcaveHoleFace = true;
          }
        }
      } else if (isConical && typeof ad.Cone === 'function') {
        const cone = localScope.track(ad.Cone());
        const ax = localScope.track(cone.Axis());
        const loc = localScope.track(ax.Location());
        const dir = localScope.track(ax.Direction());
        const cAxLoc: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
        const cAxDir = normalizeVec({ x: dir.X(), y: dir.Y(), z: dir.Z() });
        if (
          typeof ad.FirstUParameter === 'function' &&
          typeof ad.LastUParameter === 'function' &&
          typeof ad.FirstVParameter === 'function' &&
          typeof ad.LastVParameter === 'function' &&
          typeof ad.Value === 'function' &&
          typeof ad.D1 === 'function'
        ) {
          const uMid = 0.5 * (ad.FirstUParameter() + ad.LastUParameter());
          const vMid = 0.5 * (ad.FirstVParameter() + ad.LastVParameter());
          const pMid = localScope.track(ad.Value(uMid, vMid));
          const pTmp = localScope.track(new oc.gp_Pnt_1());
          const d1u = localScope.track(new oc.gp_Vec_1());
          const d1v = localScope.track(new oc.gp_Vec_1());
          ad.D1(uMid, vMid, pTmp, d1u, d1v);
          const nRaw = scaleVec(
            normalizeVec(
              crossVec(
                { x: d1u.X(), y: d1u.Y(), z: d1u.Z() },
                { x: d1v.X(), y: d1v.Y(), z: d1v.Z() }
              )
            ),
            sign
          );
          const delta = subVec({ x: pMid.X(), y: pMid.Y(), z: pMid.Z() }, cAxLoc);
          const radial = normalizeVec(subVec(delta, scaleVec(cAxDir, dotVec(delta, cAxDir))));
          if (dotVec(nRaw, radial) < -0.5) {
            isConcaveHoleFace = true;
          }
        }
      }

      const outerEdgeIndices = new Set<number>();
      if (hasOuterWire) {
        try {
          const ow = localScope.track(oc.BRepTools.OuterWire!(face));
          if (ow && !ow.IsNull()) {
            const owExp = localScope.track(
              new oc.TopExp_Explorer_2(
                ow,
                oc.TopAbs_ShapeEnum.TopAbs_EDGE,
                oc.TopAbs_ShapeEnum.TopAbs_SHAPE
              )
            );
            while (owExp.More()) {
              const eShape = localScope.track(owExp.Current());
              const eIdx = findEdgeIdx(eShape);
              if (eIdx >= 0) outerEdgeIndices.add(eIdx);
              owExp.Next();
            }
          }
        } catch {
          // 若 OuterWire 不可用，後續退回全部邊皆視為外線框
        }
      }

      const allEdgeIndices: number[] = [];
      const innerEdgeIndices = new Set<number>();
      const localOcc = new Map<number, number>();
      const fExp = localScope.track(
        new oc.TopExp_Explorer_2(
          face,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (fExp.More()) {
        const eShape = localScope.track(fExp.Current());
        const eIdx = findEdgeIdx(eShape);
        if (eIdx >= 0) {
          localOcc.set(eIdx, (localOcc.get(eIdx) ?? 0) + 1);
          if (!allEdgeIndices.includes(eIdx)) {
            allEdgeIndices.push(eIdx);
            if (!edgeInfos[eIdx].adjFaceIndices.includes(fi)) {
              edgeInfos[eIdx].adjFaceIndices.push(fi);
            }
            if (outerEdgeIndices.size === 0) {
              // fallback: 無外線框資料時不誤標內孔
            } else if (!outerEdgeIndices.has(eIdx)) {
              innerEdgeIndices.add(eIdx);
            }
          }
        }
        fExp.Next();
      }
      for (const [eIdx, cnt] of localOcc.entries()) {
        if (cnt >= 2) {
          edgeOccurrencesPerFace[eIdx] = Math.max(edgeOccurrencesPerFace[eIdx], cnt);
        }
      }

      faceInfos.push({
        index: fi,
        face,
        surfType: sType,
        isPlanar,
        isCylindrical,
        planeOrigin,
        planeNormal,
        cylAxisLoc,
        cylAxisDir,
        cylRadius,
        centroid,
        isConcaveHoleFace,
        allEdgeIndices,
        outerEdgeIndices: outerEdgeIndices.size > 0 ? outerEdgeIndices : new Set(allEdgeIndices),
        innerEdgeIndices,
      });
    }

    for (const ei of edgeInfos) {
      if (ei.adjFaceIndices.length === 1 && edgeOccurrencesPerFace[ei.index] >= 2) {
        ei.isSeamEdge = true;
      }
    }

    // ---- 3. 目標邊索引映射（支援對側同批次圓角邊合併占用計算） ----
    const targetByEdgeIdx = new Map<number, FilletEdgePrecheckTarget>();
    const resolvedTargets: Array<{ target: FilletEdgePrecheckTarget; edgeIdx: number }> = [];
    for (const tgt of targets) {
      let eIdx = tgt.edgeIndex;
      if (eIdx < 0 || eIdx >= edgeInfos.length || !isSameShape(edgeInfos[eIdx].edge, tgt.edge)) {
        eIdx = findEdgeIdx(tgt.edge);
      }
      if (eIdx >= 0) {
        targetByEdgeIdx.set(eIdx, tgt);
        resolvedTargets.push({ target: tgt, edgeIdx: eIdx });
      }
    }

    const isStepBoundaryEdgeOnFace = (faceObj: CachedFaceInfo, edgeIdx: number): { isStep: boolean; otherFaceIdx?: number } => {
      if (!protectHolesAndSteps) return { isStep: false };
      const eObj = edgeInfos[edgeIdx];
      const otherFaceIdx = eObj.adjFaceIndices.find((fi) => fi !== faceObj.index);
      if (otherFaceIdx === undefined) return { isStep: false };
      const otherFace = faceInfos[otherFaceIdx];
      const midPt =
        eObj.polyline.length > 0
          ? eObj.polyline[Math.floor(eObj.polyline.length / 2)]
          : eObj.startPt;
      const nF = sampleFaceOutwardNormalAt(oc, faceObj, midPt, localScope);
      const nOther = sampleFaceOutwardNormalAt(oc, otherFace, midPt, localScope);
      // 平滑相切或共面分割線不屬於台階
      if (dotVec(nF, nOther) > 0.99) {
        return { isStep: false };
      }
      // 曲面之全域重心不落在切平面上，僅對雙平面邊界使用重心側判定台階壁面
      if (!faceObj.isPlanar || !otherFace.isPlanar) {
        return { isStep: false, otherFaceIdx };
      }
      // 鄰面位於本面外法向正側 -> 凸起台階／凸肩壁面（凹二面角）
      const sideSign = dotVec(subVec(otherFace.centroid, midPt), nF);
      if (sideSign > 1e-2) {
        return { isStep: true, otherFaceIdx };
      }
      return { isStep: false, otherFaceIdx };
    };

    const conflicts: FilletClearanceConflictDiagnostic[] = [];
    const edgeSummaries: FilletEdgeClearanceSummary[] = [];

    // ---- 4. 逐目標邊執行局部空間預檢 ----
    for (const { target, edgeIdx } of resolvedTargets) {
      const eObj = edgeInfos[edgeIdx];
      if (eObj.isSeamEdge || eObj.adjFaceIndices.length < 2) {
        continue;
      }

      const fA = faceInfos[eObj.adjFaceIndices[0]];
      const fB = faceInfos[eObj.adjFaceIndices[1]];
      // 非雙平面邊界（含圓柱／環面／B-Spline／球面）不適用平面直線 R·cot(θ/2) 占用模型，
      // 交由滾動球圓角核心與混合修復處理，僅保留對雙平面（含內孔與台階）之嚴格預檢
      const hasCurvedAdjacentFace = !fA.isPlanar || !fB.isPlanar;
      if (hasCurvedAdjacentFace) {
        continue;
      }
      const curve = localScope.track(new oc.BRepAdaptor_Curve_2(eObj.edge));
      const u0 = curve.FirstParameter();
      const u1 = curve.LastParameter();
      if (!Number.isFinite(u0) || !Number.isFinite(u1) || u1 <= u0) {
        continue;
      }

      let maxRequestedRadiusMm = target.maxRadiusHint ?? target.radius;
      if (target.variableRadiusAt) {
        for (let i = 0; i <= 16; i++) {
          const r = target.variableRadiusAt(i / 16);
          if (r > maxRequestedRadiusMm) maxRequestedRadiusMm = r;
        }
      }

      // 探測端點與中點是否具尖角 (< 75°)
      let sharpAngleHint = false;
      for (const probeT of [0.05, 0.5, 0.95]) {
        const gp = localScope.track(curve.Value(u0 + (u1 - u0) * probeT));
        const p: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };
        const nA = sampleFaceOutwardNormalAt(oc, fA, p, localScope);
        const nB = sampleFaceOutwardNormalAt(oc, fB, p, localScope);
        const theta = Math.PI - Math.acos(Math.max(-1, Math.min(1, dotVec(nA, nB))));
        if (theta < (75 * Math.PI) / 180) {
          sharpAngleHint = true;
          break;
        }
      }

      // 針對相鄰面所有內孔邊線，投影其最近點回目標邊參數 t，避免漏檢微小孔洞
      const extraFocusUs: number[] = [];
      if (protectHolesAndSteps) {
        const holeEdgeSet = new Set<number>([...fA.innerEdgeIndices, ...fB.innerEdgeIndices]);
        for (const hIdx of holeEdgeSet) {
          const hObj = edgeInfos[hIdx];
          let bestDist = Infinity;
          let bestT = -1;
          for (const hp of hObj.polyline) {
            for (let k = 0; k < eObj.polyline.length - 1; k++) {
              const cp = closestPointOnSegment3D(hp, eObj.polyline[k], eObj.polyline[k + 1]);
              if (cp.dist < bestDist) {
                bestDist = cp.dist;
                bestT = (k + cp.t) / Math.max(1, eObj.polyline.length - 1);
              }
            }
          }
          if (bestT >= 0 && bestT <= 1) {
            extraFocusUs.push(bestT);
          }
        }
      }

      const samplePlan = buildAdaptiveEdgeSampleParams({
        edgeLengthMm: eObj.length,
        isCurvedEdge: eObj.isCurved,
        hasCurvedAdjacentFace,
        maxRadiusMm: maxRequestedRadiusMm,
        variableRadiusAt: target.variableRadiusAt,
        controlPointUs: target.controlPointUs,
        sharpAngleHint,
        extraFocusUs,
      });

      const edgeOriInFA = getEdgeOrientationInFace(oc, eObj.edge, fA.face, localScope);
      const edgeOriInFB = getEdgeOrientationInFace(oc, eObj.edge, fB.face, localScope);

      // 預先取得兩張相鄰面的外框邊線段，供平面內點判定
      const buildFaceLoopSegments = (fObj: CachedFaceInfo, origin: Vector3D, uAxis: Vector3D, vAxis: Vector3D) => {
        const segs: Array<{ ax: number; ay: number; bx: number; by: number }> = [];
        for (const oeIdx of fObj.outerEdgeIndices) {
          const pl = edgeInfos[oeIdx].polyline;
          for (let k = 0; k < pl.length - 1; k++) {
            const da = subVec(pl[k], origin);
            const db = subVec(pl[k + 1], origin);
            segs.push({
              ax: dotVec(da, uAxis),
              ay: dotVec(da, vAxis),
              bx: dotVec(db, uAxis),
              by: dotVec(db, vAxis),
            });
          }
        }
        return segs;
      };

      let maxReqOcc = 0;
      let minAvailWidth = Infinity;
      let minInternalAngle = Math.PI;
      let worstRecMaxRadius = Infinity;
      let worstConflict: FilletClearanceConflictDiagnostic | null = null;

      // 依序量測每個取樣站點
      const evalPts: number[] = [...samplePlan.params];
      const visitedUs = new Set<number>(evalPts.map((v) => Math.round(v * 1000)));
      let extraSharpRefined = false;

      for (let sIdx = 0; sIdx < evalPts.length; sIdx++) {
        const tNorm = evalPts[sIdx];
        const uParam = u0 + (u1 - u0) * tNorm;

        let samplePt: Vector3D;
        let sampleTan: Vector3D;
        if (typeof curve.D1 === 'function') {
          const gp = localScope.track(new oc.gp_Pnt_1());
          const gv = localScope.track(new oc.gp_Vec_1());
          curve.D1(uParam, gp, gv);
          samplePt = { x: gp.X(), y: gp.Y(), z: gp.Z() };
          const mag = gv.Magnitude();
          if (mag > 1e-12) {
            sampleTan = { x: gv.X() / mag, y: gv.Y() / mag, z: gv.Z() / mag };
          } else {
            const pN = localScope.track(curve.Value(Math.min(u1, uParam + (u1 - u0) * 1e-3)));
            sampleTan = normalizeVec(subVec({ x: pN.X(), y: pN.Y(), z: pN.Z() }, samplePt));
          }
        } else {
          const gp = localScope.track(curve.Value(uParam));
          samplePt = { x: gp.X(), y: gp.Y(), z: gp.Z() };
          const epsU = (u1 - u0) * 1e-3;
          const pN = localScope.track(
            curve.Value(uParam + epsU <= u1 ? uParam + epsU : uParam - epsU)
          );
          const rawDir = subVec({ x: pN.X(), y: pN.Y(), z: pN.Z() }, samplePt);
          sampleTan = normalizeVec(uParam + epsU <= u1 ? rawDir : scaleVec(rawDir, -1));
        }

        const nA = sampleFaceOutwardNormalAt(oc, fA, samplePt, localScope);
        const nB = sampleFaceOutwardNormalAt(oc, fB, samplePt, localScope);
        const cosN = Math.max(-1, Math.min(1, dotVec(nA, nB)));
        const theta = Math.PI - Math.acos(cosN);

        // 動態偵測尖角並在該點附近補做一次加密取樣
        if (!extraSharpRefined && theta < (75 * Math.PI) / 180) {
          extraSharpRefined = true;
          for (const delta of [-0.04, -0.02, -0.01, 0.01, 0.02, 0.04]) {
            const nt = Math.max(0.02, Math.min(0.98, tNorm + delta));
            const key = Math.round(nt * 1000);
            if (!visitedUs.has(key) && evalPts.length < 41) {
              visitedUs.add(key);
              evalPts.push(nt);
            }
          }
        }

        if (theta < minInternalAngle) minInternalAngle = theta;
        // 平滑切線接縫（> 175°）理論切點占用接近 0，不作為碰撞基準
        if (theta > (175 * Math.PI) / 180) {
          continue;
        }

        const rLocal = target.variableRadiusAt
          ? target.variableRadiusAt(tNorm)
          : target.radius;
        if (!Number.isFinite(rLocal) || rLocal <= 0) continue;

        const requiredOcc = computePlanarTangentOccupancy(rLocal, theta);
        if (requiredOcc > maxReqOcc) maxReqOcc = requiredOcc;

        const adjacentConfigs: Array<{ faceObj: CachedFaceInfo; faceNormal: Vector3D; edgeOri: number | null }> = [
          { faceObj: fA, faceNormal: nA, edgeOri: edgeOriInFA },
          { faceObj: fB, faceNormal: nB, edgeOri: edgeOriInFB },
        ];

        for (const { faceObj, faceNormal, edgeOri } of adjacentConfigs) {
          // 決定指向該相鄰面內部、垂直於目標邊之單位切向量 dirIn
          const rawCross = normalizeVec(crossVec(faceNormal, sampleTan));
          let dirIn = edgeOri !== null ? scaleVec(rawCross, edgeOri) : rawCross;

          if (faceObj.isPlanar) {
            const segs = buildFaceLoopSegments(faceObj, samplePt, sampleTan, dirIn);
            const epsIn = Math.max(1e-3, Math.min(0.05, eObj.length * 0.01));
            const inPlus = pointInPolygon2D(0, epsIn, segs);
            const inMinus = pointInPolygon2D(0, -epsIn, segs);
            if (!inPlus && inMinus) {
              dirIn = scaleVec(dirIn, -1);
            } else if (!inPlus && !inMinus) {
              const hint = subVec(faceObj.centroid, samplePt);
              if (dotVec(dirIn, hint) < 0) {
                dirIn = scaleVec(dirIn, -1);
              }
            }
          } else {
            // 曲面若缺乏明確半邊方向，以質心方向輔助
            if (edgeOri === null) {
              const hint = subVec(faceObj.centroid, samplePt);
              if (dotVec(dirIn, hint) < 0) {
                dirIn = scaleVec(dirIn, -1);
              }
            }
          }

          let localBestAvail = Infinity;
          let localBestEffectiveAvail = Infinity;
          let localBestCollisionPt: Vector3D | null = null;
          let localBestReason: FilletClearanceConflictReason = 'INSUFFICIENT_CLEARANCE';
          let localBestObstacleFace: number | undefined;

          // 特例：封閉圓形平面端蓋（例如圓柱頂面僅含單一圓邊，圓心即退化上限）
          if (
            faceObj.isPlanar &&
            eObj.isClosedCircle &&
            eObj.circleCenter &&
            eObj.circleRadius !== undefined &&
            faceObj.outerEdgeIndices.size === 1
          ) {
            const avail = eObj.circleRadius;
            if (avail < localBestAvail) {
              localBestAvail = avail;
              localBestEffectiveAvail = avail;
              localBestCollisionPt = eObj.circleCenter;
              localBestReason = samplePlan.isShortEdge
                ? 'SHORT_EDGE_OVERFLOW'
                : 'INSUFFICIENT_CLEARANCE';
              localBestObstacleFace = faceObj.index;
            }
          }

          for (const oeIdx of faceObj.allEdgeIndices) {
            if (oeIdx === edgeIdx) continue;
            const oe = edgeInfos[oeIdx];
            if (oe.isSeamEdge) continue;

            const isInnerWire = protectHolesAndSteps && faceObj.innerEdgeIndices.has(oeIdx);
            const isIncident = isEdgeIncidentToEdge(eObj, oe, 1e-3);
            // 外線框相鄰角邊由圓角／倒角自然修剪收邊（如 60° 菱柱頂緣單邊圓角），不誤判為對側阻擋；
            // 內孔邊（inner wire）即使貼近端點亦一律受保護檢核。
            if (!isInnerWire && isIncident) {
              continue;
            }

            const pl = oe.polyline;
            if (pl.length < 2) continue;

            let hitDist = Infinity;
            let hitPt: Vector3D | null = null;

            if (faceObj.isPlanar) {
              // 2D 射線 (u=0, v>0) 與線段交點，對內孔邊額外納入窄橫向距離
              for (let k = 0; k < pl.length - 1; k++) {
                const pA = pl[k];
                const pB = pl[k + 1];
                const dA = subVec(pA, samplePt);
                const dB = subVec(pB, samplePt);
                const uA = dotVec(dA, sampleTan);
                const vA = dotVec(dA, dirIn);
                const uB = dotVec(dB, sampleTan);
                const vB = dotVec(dB, dirIn);

                if (
                  (uA <= 1e-5 && uB >= -1e-5) ||
                  (uB <= 1e-5 && uA >= -1e-5)
                ) {
                  const du = uB - uA;
                  if (Math.abs(du) > 1e-12) {
                    const frac = Math.max(0, Math.min(1, -uA / du));
                    const vHit = vA + (vB - vA) * frac;
                    if (vHit > 1e-4 && vHit < hitDist) {
                      hitDist = vHit;
                      hitPt = addVec(pA, scaleVec(subVec(pB, pA), frac));
                    }
                  } else if (Math.abs(uA) <= 1e-5) {
                    const candV = Math.min(vA > 1e-4 ? vA : Infinity, vB > 1e-4 ? vB : Infinity);
                    if (candV < hitDist) {
                      hitDist = candV;
                      hitPt = Math.abs(vA - candV) < Math.abs(vB - candV) ? pA : pB;
                    }
                  }
                } else if (isInnerWire) {
                  // 若內孔線段在射線左右極近處仍檢查最短距離
                  const cp = closestPointOnSegment3D(samplePt, pA, pB);
                  const cpD = subVec(cp.pt, samplePt);
                  const cpV = dotVec(cpD, dirIn);
                  const cpU = Math.abs(dotVec(cpD, sampleTan));
                  if (cpV > 1e-4 && cpU <= Math.max(0.25, rLocal * 0.15) && cp.dist < hitDist) {
                    hitDist = cp.dist;
                    hitPt = cp.pt;
                  }
                }
              }
            } else {
              // 曲面：量測至內孔邊與非相鄰對側邊的最小弧長／弦長距離
              for (let k = 0; k < pl.length - 1; k++) {
                const cp = closestPointOnSegment3D(samplePt, pl[k], pl[k + 1]);
                const delta = subVec(cp.pt, samplePt);
                const forwardProj = dotVec(delta, dirIn);
                if (forwardProj <= 1e-3) continue;
                const transOffset = Math.abs(dotVec(delta, sampleTan));
                const crossesNormalPlane =
                  dotVec(subVec(pl[k], samplePt), sampleTan) *
                    dotVec(subVec(pl[k + 1], samplePt), sampleTan) <=
                  0;
                if (!isInnerWire && !crossesNormalPlane && transOffset > Math.max(0.5, cp.dist * 0.35)) {
                  continue;
                }
                let arcDist = cp.dist;
                if (
                  faceObj.isCylindrical &&
                  faceObj.cylRadius !== undefined &&
                  faceObj.cylRadius > 1e-6 &&
                  faceObj.cylAxisDir
                ) {
                  const axialComp = dotVec(delta, faceObj.cylAxisDir);
                  const perpChord = Math.hypot(
                    delta.x - axialComp * faceObj.cylAxisDir.x,
                    delta.y - axialComp * faceObj.cylAxisDir.y,
                    delta.z - axialComp * faceObj.cylAxisDir.z
                  );
                  const ratio = Math.min(1, perpChord / (2 * faceObj.cylRadius));
                  const circArc = 2 * faceObj.cylRadius * Math.asin(ratio);
                  arcDist = Math.hypot(axialComp, circArc);
                }
                if (arcDist > 1e-4 && arcDist < hitDist) {
                  hitDist = arcDist;
                  hitPt = cp.pt;
                }
              }
            }

            if (!hitPt || !Number.isFinite(hitDist)) continue;

            // 若對側邊亦為本批次圓角目標邊，須合併兩端切點理論占用量
            let effectiveAvail = hitDist;
            const oppTarget = targetByEdgeIdx.get(oeIdx);
            if (oppTarget && !isInnerWire && !isIncident) {
              const oppOcc = computePlanarTangentOccupancy(
                oppTarget.maxRadiusHint ?? oppTarget.radius,
                theta
              );
              const totalReq = requiredOcc + oppOcc;
              if (totalReq > 1e-9) {
                effectiveAvail = hitDist * (requiredOcc / totalReq);
              }
            }

            const otherAdjIdx = oe.adjFaceIndices.find((fi) => fi !== faceObj.index);
            const otherAdjFace = otherAdjIdx !== undefined ? faceInfos[otherAdjIdx] : undefined;
            const isHoleFace = Boolean(otherAdjFace?.isConcaveHoleFace);
            const stepCheck = isStepBoundaryEdgeOnFace(faceObj, oeIdx);
            const otherSideSign =
              otherAdjFace && faceObj.isPlanar
                ? dotVec(subVec(otherAdjFace.centroid, hitPt), faceNormal)
                : 0;
            const isProtrudingBossInnerWire =
              isInnerWire && !isHoleFace && Boolean(otherAdjFace) && otherSideSign > 1e-2;
            const isTrueHoleInnerWire = isInnerWire && !isProtrudingBossInnerWire;

            // 允許圓角淺幅切入「凸起曲面凸台／凸肋島狀內環」裙部（如 308-3-3.stp R5 切入 R4 凸肋 0.118 mm），
            // 同時嚴格保留凹孔 (HOLE_EROSION)、平面台階 (STEP_FACE_EROSION)、尖角 (<75°) 與外框碰撞保護。
            const isShallowGrazingCurvedBoss =
              isProtrudingBossInnerWire &&
              Boolean(otherAdjFace && !otherAdjFace.isPlanar) &&
              theta >= (75 * Math.PI) / 180 &&
              effectiveAvail >= 0.5 * requiredOcc &&
              requiredOcc > effectiveAvail &&
              rLocal - Math.sqrt(Math.max(0, rLocal * rLocal - (requiredOcc - effectiveAvail) ** 2)) <=
                0.25 * rLocal;
            if (isShallowGrazingCurvedBoss) {
              continue;
            }

            if (effectiveAvail < localBestEffectiveAvail) {
              localBestAvail = hitDist;
              localBestEffectiveAvail = effectiveAvail;
              localBestCollisionPt = hitPt;

              if (protectHolesAndSteps && (isTrueHoleInnerWire || isHoleFace)) {
                localBestReason = 'HOLE_EROSION';
                localBestObstacleFace = otherAdjIdx ?? faceObj.index;
              } else if (protectHolesAndSteps && (stepCheck.isStep || isProtrudingBossInnerWire)) {
                localBestReason = 'STEP_FACE_EROSION';
                localBestObstacleFace = stepCheck.otherFaceIdx ?? otherAdjIdx ?? faceObj.index;
              } else if (theta < (75 * Math.PI) / 180) {
                localBestReason = 'SHARP_CORNER_OVERFLOW';
                localBestObstacleFace = otherAdjIdx;
              } else if (samplePlan.isShortEdge) {
                localBestReason = 'SHORT_EDGE_OVERFLOW';
                localBestObstacleFace = otherAdjIdx;
              } else {
                localBestReason = 'INSUFFICIENT_CLEARANCE';
                localBestObstacleFace = otherAdjIdx;
              }
            }
          }

          if (localBestEffectiveAvail < minAvailWidth) {
            minAvailWidth = localBestEffectiveAvail;
          }
          const recMax = computeMaxRadiusFromAvailableWidth(localBestEffectiveAvail, theta);
          if (recMax < worstRecMaxRadius) {
            worstRecMaxRadius = recMax;
          }

          if (
            localBestCollisionPt &&
            requiredOcc > localBestEffectiveAvail + tol
          ) {
            const safeMaxRadius = roundDownRadiusLimit(recMax);
            const diag: FilletClearanceConflictDiagnostic = {
              edgeId: target.edgeId,
              edgeIndex: eObj.index,
              collisionPoint: localBestCollisionPt,
              sampleParamU: tNorm,
              requestedRadiusMm: rLocal,
              requiredOccupancyMm: requiredOcc,
              availableWidthMm: localBestEffectiveAvail,
              recommendedMaxRadiusMm: safeMaxRadius,
              internalAngleRad: theta,
              reason: localBestReason,
              ...(localBestObstacleFace !== undefined
                ? { obstacleFaceIndex: localBestObstacleFace }
                : {}),
              denseSampled: samplePlan.denseSampled,
              message:
                `邊 ${target.edgeId} 於 (${localBestCollisionPt.x.toFixed(3)}, ${localBestCollisionPt.y.toFixed(3)}, ${localBestCollisionPt.z.toFixed(3)}) ` +
                `空間不足 (${localBestReason})：要求占用 ${requiredOcc.toFixed(3)} mm > 可用寬度 ${localBestEffectiveAvail.toFixed(3)} mm，` +
                `建議半徑上限 ${safeMaxRadius.toFixed(3)} mm。`,
            };
            // 每條邊保留最嚴重衝突（availableWidth - requiredOccupancy 最小者）
            if (
              !worstConflict ||
              diag.availableWidthMm - diag.requiredOccupancyMm <
                worstConflict.availableWidthMm - worstConflict.requiredOccupancyMm
            ) {
              worstConflict = diag;
            }
          }
        }
      }

      if (worstConflict) {
        conflicts.push(worstConflict);
      }

      edgeSummaries.push({
        edgeId: target.edgeId,
        edgeIndex: eObj.index,
        edgeLengthMm: eObj.length,
        maxRequestedRadiusMm,
        maxRequiredOccupancyMm: maxReqOcc,
        minAvailableWidthMm: Number.isFinite(minAvailWidth) ? minAvailWidth : Infinity,
        minInternalAngleRad: minInternalAngle,
        recommendedMaxRadiusMm: Number.isFinite(worstRecMaxRadius)
          ? roundDownRadiusLimit(worstRecMaxRadius)
          : Infinity,
        denseSampled: samplePlan.denseSampled,
        sampleCount: evalPts.length,
        passed: !worstConflict,
      });
    }

    if (conflicts.length > 0) {
      return {
        valid: false,
        conflicts,
        edgeSummaries,
        firstConflict: conflicts[0],
        firstErrorMessage: conflicts[0].message,
      };
    }

    return {
      valid: true,
      conflicts: [],
      edgeSummaries,
    };
  } finally {
    localScope.dispose();
  }
}

// ============================================================================
// 6. Sprint 4 S4-6：縫合後接縫重定位、自適應 G0/G1/G2 與閉合/內腔獨立驗證
// ============================================================================

export const DEFAULT_SEAM_G0_TOL_MM = 0.01;
export const DEFAULT_SEAM_G1_TOL_DEG = 0.5;
export const DEFAULT_SEAM_MIN_INTERIOR_SAMPLES = 7;

export const G2_UNSUPPORTED_MESSAGE =
  '不支援 / 未完成 G2 驗證：當前 OCCT WASM 綁定缺少可靠的曲面二階導數 / 主曲率量測介面（BRepLProp_SLProps / GeomLProp_SLProps / BRepAdaptor_Surface.D2），嚴禁僅憑 G1 達標放行 G2。';

export interface G2CurvatureCapabilityReport {
  supported: boolean;
  provider?: 'BRepLProp_SLProps' | 'GeomLProp_SLProps' | 'BRepAdaptor_Surface.D2';
  reason: string;
}

export interface SeamCurveTangentSample {
  t: number;
  point: Vector3D;
  tangent: Vector3D;
}

export interface SeamAdaptiveSamplePlanInput {
  minInteriorSamples?: number;
  curveTangents?: readonly SeamCurveTangentSample[];
  edgeLengthMm?: number;
  maxSamples?: number;
}

export interface SeamAdaptiveSamplePlan {
  params: number[];
  refinedNearEndpoints: boolean;
  refinedAtCurvaturePeaks: number[];
}

export interface SeamContinuitySampleMeasurement {
  tNormalized: number;
  point: Vector3D;
  g0GapMm: number;
  distToFaceAMm: number;
  distToFaceBMm: number;
  g1AngleDeg: number;
  normalA: Vector3D;
  normalB: Vector3D;
  passedG0: boolean;
  passedG1: boolean;
}

export interface RelocatedSeamContinuityResult {
  label?: string;
  relocated: boolean;
  edgeIndexInFinalShape: number;
  matchErrorMm: number;
  adjacentFaceCount: number;
  sampleCount: number;
  interiorSampleCount: number;
  refinedNearEndpoints: boolean;
  refinedAtCurvaturePeaks: number[];
  maxG0GapMm: number;
  maxG1AngleDeg: number;
  worstG0Point?: Vector3D;
  worstG1Point?: Vector3D;
  passedG0: boolean;
  passedG1: boolean;
  g2Status: G2VerificationStatus;
  maxG2CurvatureDiff?: number;
  passedG2: boolean;
  g2Message: string;
  samples: SeamContinuitySampleMeasurement[];
  failureReason?: string;
}

export interface SolidClosureAndCavityOptions {
  expectedSolidCount?: number;
  referenceShape?: TopoDS_Shape;
  maxVolumeDriftRatio?: number;
  expectedCavityShellCount?: number;
  minFaceAreaMm2?: number;
}

export interface SolidClosureAndCavityReport {
  brepValid: boolean;
  solidCount: number;
  shellCount: number;
  outerShellCount: number;
  cavityShellCount: number;
  freeEdgeCount: number;
  nonManifoldEdgeCount: number;
  zeroAreaFaceCount: number;
  totalSignedVolume: number;
  totalAbsVolume: number;
  allShellsClosed: boolean;
  cavitiesValid: boolean;
  unexpectedCutThrough: boolean;
  passed: boolean;
  failureReasons: string[];
}

export interface ValidatePostHealSeamContinuityOptions extends SolidClosureAndCavityOptions {
  requiredContinuity?: 'G0' | 'G1' | 'G2';
  g0TolMm?: number;
  g1TolDeg?: number;
  minInteriorSamples?: number;
  relocationOptions?: RelocateSeamEdgesOptions;
}

export interface PostHealContinuityValidationReport {
  passed: boolean;
  passedG0: boolean;
  passedG1: boolean;
  passedG2: boolean;
  passedClosureAndCavity: boolean;
  requiredContinuity: 'G0' | 'G1' | 'G2';
  g0TolMm: number;
  g1TolDeg: number;
  maxG0GapMm: number;
  maxG1AngleDeg: number;
  g2Status: G2VerificationStatus;
  maxG2CurvatureDiff?: number;
  g2Message: string;
  relocatedSeamCount: number;
  missingSeamCount: number;
  seamResults: RelocatedSeamContinuityResult[];
  closureAndCavity: SolidClosureAndCavityReport;
  failureReasons: string[];
}

/**
 * 探測當前 OCCT WASM 執行環境是否具備可靠的曲面二階導數／主曲率量測 API。
 * 若缺失則明確回報不支援，絕不以 G1 結果偽裝或放行 G2。
 */
export function probeReliableG2CurvatureCapability(
  oc: OpenCascadeInstance
): G2CurvatureCapabilityReport {
  const ocRecord = oc as unknown as Record<string, unknown>;
  if (typeof ocRecord['BRepLProp_SLProps'] === 'function') {
    return {
      supported: true,
      provider: 'BRepLProp_SLProps',
      reason: '具備 BRepLProp_SLProps 主曲率量測介面。',
    };
  }
  if (typeof ocRecord['GeomLProp_SLProps'] === 'function') {
    return {
      supported: true,
      provider: 'GeomLProp_SLProps',
      reason: '具備 GeomLProp_SLProps 主曲率量測介面。',
    };
  }
  const surfProto = oc.BRepAdaptor_Surface_2?.prototype as Record<string, unknown> | undefined;
  if (surfProto && typeof surfProto['D2'] === 'function') {
    return {
      supported: true,
      provider: 'BRepAdaptor_Surface.D2',
      reason: '具備 BRepAdaptor_Surface.D2 曲面二階導數介面。',
    };
  }
  return {
    supported: false,
    reason: G2_UNSUPPORTED_MESSAGE,
  };
}

/**
 * 產生接縫邊自適應內部量測點參數 t ∈ (0, 1)：
 * - 保證至少 7 個嚴格內部量測點
 * - 固定於近端點加密（避開奇異角點 t=0, 1）
 * - 於曲線切向轉角／曲率變化劇烈處自動插入加密點
 */
export function buildSeamAdaptiveSampleParams(
  input: SeamAdaptiveSamplePlanInput = {}
): SeamAdaptiveSamplePlan {
  const minInterior = Math.max(
    DEFAULT_SEAM_MIN_INTERIOR_SAMPLES,
    Math.floor(input.minInteriorSamples ?? DEFAULT_SEAM_MIN_INTERIOR_SAMPLES)
  );
  const maxSamples = Math.max(minInterior + 6, Math.floor(input.maxSamples ?? 41));
  const lo = 0.05;
  const hi = 0.95;

  const candidates: number[] = [];
  // 基礎均勻內部點（涵蓋主體至少 minInterior 個點）
  for (let i = 0; i < minInterior; i++) {
    const t = lo + ((hi - lo) * i) / (minInterior - 1);
    candidates.push(t);
  }

  // 近端點加密取樣（嚴格內部，避開 t=0 與 t=1 之奇異頂點）
  candidates.push(0.05, 0.08, 0.12, 0.88, 0.92, 0.95);
  const refinedNearEndpoints = true;

  // 依曲線離散切向變化率（曲率劇變）進行加密
  const refinedAtCurvaturePeaks: number[] = [];
  const tangents = input.curveTangents;
  if (tangents && tangents.length >= 5) {
    const localCurvs: Array<{ t: number; turnDeg: number; kappa: number }> = [];
    for (let i = 1; i < tangents.length - 1; i++) {
      const prev = tangents[i - 1];
      const curr = tangents[i];
      const next = tangents[i + 1];
      const ds = Math.max(1e-9, vecDist(prev.point, curr.point) + vecDist(curr.point, next.point));
      const c = Math.max(-1, Math.min(1, dotVec(normalizeVec(prev.tangent), normalizeVec(next.tangent))));
      const turnRad = Math.acos(c);
      localCurvs.push({
        t: curr.t,
        turnDeg: (turnRad * 180) / Math.PI,
        kappa: turnRad / ds,
      });
    }

    const sortedK = localCurvs.map((x) => x.kappa).sort((a, b) => a - b);
    const medianK = sortedK[Math.floor(sortedK.length / 2)] ?? 0;

    for (let i = 0; i < localCurvs.length; i++) {
      const item = localCurvs[i];
      const prevK = i > 0 ? localCurvs[i - 1].kappa : item.kappa;
      const nextK = i + 1 < localCurvs.length ? localCurvs[i + 1].kappa : item.kappa;
      const dk = Math.max(Math.abs(item.kappa - prevK), Math.abs(nextK - item.kappa));
      const isHighTurn = item.turnDeg >= 4.0;
      const isCurvPeak =
        item.kappa > Math.max(medianK * 1.8, 1e-4) &&
        item.kappa >= prevK &&
        item.kappa >= nextK;
      const isRapidChange = dk > Math.max(medianK * 1.2, 5e-3) && item.turnDeg >= 1.5;

      if (isHighTurn || isCurvPeak || isRapidChange) {
        refinedAtCurvaturePeaks.push(item.t);
        candidates.push(item.t - 0.025, item.t - 0.012, item.t, item.t + 0.012, item.t + 0.025);
      }
    }
  }

  const clampedSorted = candidates
    .filter((t) => Number.isFinite(t))
    .map((t) => Math.max(lo, Math.min(hi, t)))
    .sort((a, b) => a - b);

  const deduped: number[] = [];
  for (const t of clampedSorted) {
    if (deduped.length === 0 || Math.abs(t - deduped[deduped.length - 1]) > 1e-3) {
      deduped.push(t);
    }
  }

  if (deduped.length <= maxSamples) {
    return {
      params: deduped,
      refinedNearEndpoints,
      refinedAtCurvaturePeaks,
    };
  }

  const capped: number[] = [];
  for (let i = 0; i < maxSamples; i++) {
    const idx = Math.round((i * (deduped.length - 1)) / (maxSamples - 1));
    const val = deduped[idx];
    if (capped.length === 0 || Math.abs(val - capped[capped.length - 1]) > 1e-6) {
      capped.push(val);
    }
  }
  return {
    params: capped,
    refinedNearEndpoints,
    refinedAtCurvaturePeaks,
  };
}

interface FacePointNormalEval {
  point: Vector3D;
  normal: Vector3D;
  residualMm: number;
  distanceMm: number;
}

function measurePointToFaceExtremaDist(
  oc: OpenCascadeInstance,
  pt: Vector3D,
  face: TopoDS_Face,
  scope: OCCTScope
): number | null {
  if (
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo
  ) {
    return null;
  }
  const gp = scope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
  const mkV = scope.track(new oc.BRepBuilderAPI_MakeVertex(gp));
  const vtx = scope.track(mkV.Vertex());
  const dss = scope.track(
    new oc.BRepExtrema_DistShapeShape_2(
      vtx,
      face,
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
      oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
    )
  );
  dss.Perform?.();
  return dss.IsDone() ? dss.Value() : null;
}

function evaluateFacePointAndNormalForSeam(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  targetPoint: Vector3D,
  scope: OCCTScope
): FacePointNormalEval {
  const inner = new OCCTScope();
  try {
    const adaptor = inner.track(new oc.BRepAdaptor_Surface_2(face, true));
    const rawU0 = typeof adaptor.FirstUParameter === 'function' ? adaptor.FirstUParameter() : 0;
    const rawU1 = typeof adaptor.LastUParameter === 'function' ? adaptor.LastUParameter() : 1;
    const rawV0 = typeof adaptor.FirstVParameter === 'function' ? adaptor.FirstVParameter() : 0;
    const rawV1 = typeof adaptor.LastVParameter === 'function' ? adaptor.LastVParameter() : 1;

    const clampFinite = (val: number, fallback: number): number =>
      Number.isFinite(val) && Math.abs(val) < 1e6 ? val : fallback;
    const uMin = clampFinite(rawU0, -500);
    const uMax = clampFinite(rawU1, 500);
    const vMin = clampFinite(rawV0, -500);
    const vMax = clampFinite(rawV1, 500);

    const pBuf = inner.track(new oc.gp_Pnt_1());
    const suBuf = inner.track(new oc.gp_Vec_1());
    const svBuf = inner.track(new oc.gp_Vec_1());

    const evalSurf = (u: number, v: number): { p: Vector3D; su: Vector3D; sv: Vector3D } => {
      if (typeof adaptor.D1 === 'function') {
        adaptor.D1(u, v, pBuf, suBuf, svBuf);
        return {
          p: { x: pBuf.X(), y: pBuf.Y(), z: pBuf.Z() },
          su: { x: suBuf.X(), y: suBuf.Y(), z: suBuf.Z() },
          sv: { x: svBuf.X(), y: svBuf.Y(), z: svBuf.Z() },
        };
      }
      if (typeof adaptor.Value === 'function') {
        const val = inner.track(adaptor.Value(u, v));
        const p: Vector3D = { x: val.X(), y: val.Y(), z: val.Z() };
        const eps = 1e-5;
        const vu = inner.track(adaptor.Value(u + eps, v));
        const vv = inner.track(adaptor.Value(u, v + eps));
        return {
          p,
          su: scaleVec(subVec({ x: vu.X(), y: vu.Y(), z: vu.Z() }, p), 1 / eps),
          sv: scaleVec(subVec({ x: vv.X(), y: vv.Y(), z: vv.Z() }, p), 1 / eps),
        };
      }
      return {
        p: targetPoint,
        su: { x: 1, y: 0, z: 0 },
        sv: { x: 0, y: 1, z: 0 },
      };
    };

    let bestU = 0.5 * (uMin + uMax);
    let bestV = 0.5 * (vMin + vMax);
    let bestD2 = Infinity;
    const sType = getNumericEnum(adaptor.GetType());

    if (sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Plane)) {
      const pln = inner.track(adaptor.Plane());
      const ax3 = inner.track(pln.Position());
      const loc = inner.track(ax3.Location());
      const xDir = inner.track(ax3.XDirection());
      const yDir = typeof ax3.YDirection === 'function' ? inner.track(ax3.YDirection()) : null;
      const nDir = inner.track(ax3.Direction());
      const origin: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
      const ex = normalizeVec({ x: xDir.X(), y: xDir.Y(), z: xDir.Z() });
      const en = normalizeVec({ x: nDir.X(), y: nDir.Y(), z: nDir.Z() });
      const ey = yDir
        ? normalizeVec({ x: yDir.X(), y: yDir.Y(), z: yDir.Z() })
        : normalizeVec(crossVec(en, ex));
      const rel = subVec(targetPoint, origin);
      bestU = dotVec(rel, ex);
      bestV = dotVec(rel, ey);
      bestD2 = vecDist(evalSurf(bestU, bestV).p, targetPoint) ** 2;
    } else if (
      sType === getNumericEnum(oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder) &&
      typeof adaptor.Cylinder === 'function'
    ) {
      const cyl = inner.track(adaptor.Cylinder());
      const ax3 = inner.track(cyl.Position());
      const loc = inner.track(ax3.Location());
      const xDir = inner.track(ax3.XDirection());
      const yDir = typeof ax3.YDirection === 'function' ? inner.track(ax3.YDirection()) : null;
      const nDir = inner.track(ax3.Direction());
      const origin: Vector3D = { x: loc.X(), y: loc.Y(), z: loc.Z() };
      const ex = normalizeVec({ x: xDir.X(), y: xDir.Y(), z: xDir.Z() });
      const ez = normalizeVec({ x: nDir.X(), y: nDir.Y(), z: nDir.Z() });
      const ey = yDir
        ? normalizeVec({ x: yDir.X(), y: yDir.Y(), z: yDir.Z() })
        : normalizeVec(crossVec(ez, ex));
      const rel = subVec(targetPoint, origin);
      let uBase = Math.atan2(dotVec(rel, ey), dotVec(rel, ex));
      if (uBase < 0) uBase += 2 * Math.PI;
      bestV = dotVec(rel, ez);
      for (const uCand of [uBase, uBase - 2 * Math.PI, uBase + 2 * Math.PI]) {
        const d2 = vecDist(evalSurf(uCand, bestV).p, targetPoint) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestU = uCand;
        }
      }
    } else {
      const scanU0 = Number.isFinite(rawU0) && Math.abs(rawU0) < 1e6 ? rawU0 : -50;
      const scanU1 = Number.isFinite(rawU1) && Math.abs(rawU1) < 1e6 ? rawU1 : 50;
      const scanV0 = Number.isFinite(rawV0) && Math.abs(rawV0) < 1e6 ? rawV0 : -50;
      const scanV1 = Number.isFinite(rawV1) && Math.abs(rawV1) < 1e6 ? rawV1 : 50;
      for (let iu = 0; iu <= 12; iu++) {
        const u = scanU0 + ((scanU1 - scanU0) * iu) / 12;
        for (let iv = 0; iv <= 12; iv++) {
          const v = scanV0 + ((scanV1 - scanV0) * iv) / 12;
          const d2 = vecDist(evalSurf(u, v).p, targetPoint) ** 2;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestU = u;
            bestV = v;
          }
        }
      }
    }

    let u = bestU;
    let v = bestV;
    let cur = evalSurf(u, v);
    let curD2 = vecDist(cur.p, targetPoint) ** 2;
    let lambda = 1e-8;
    for (let iter = 0; iter < 40; iter++) {
      if (Math.sqrt(curD2) < 1e-12) break;
      const res = subVec(cur.p, targetPoint);
      const g11 = dotVec(cur.su, cur.su) + lambda;
      const g12 = dotVec(cur.su, cur.sv);
      const g22 = dotVec(cur.sv, cur.sv) + lambda;
      const det = g11 * g22 - g12 * g12;
      if (Math.abs(det) < 1e-24) break;
      const rhsU = -dotVec(cur.su, res);
      const rhsV = -dotVec(cur.sv, res);
      const du = (g22 * rhsU - g12 * rhsV) / det;
      const dv = (g11 * rhsV - g12 * rhsU) / det;
      if (Math.hypot(du, dv) < 1e-13) break;
      const uCand = Math.max(uMin - 1e-2, Math.min(uMax + 1e-2, u + du));
      const vCand = Math.max(vMin - 1e-2, Math.min(vMax + 1e-2, v + dv));
      const cand = evalSurf(uCand, vCand);
      const candD2 = vecDist(cand.p, targetPoint) ** 2;
      if (candD2 < curD2) {
        u = uCand;
        v = vCand;
        cur = cand;
        curD2 = candD2;
        lambda = Math.max(1e-12, lambda * 0.25);
      } else {
        lambda *= 10;
        if (lambda > 1e8) break;
      }
    }

    const residualMm = Math.sqrt(curD2);
    let normal = normalizeVec(crossVec(cur.su, cur.sv));
    if (isShapeReversed(oc, face)) {
      normal = scaleVec(normal, -1);
    }

    let distanceMm = residualMm;
    if (distanceMm > 0.005) {
      const extDist = measurePointToFaceExtremaDist(oc, targetPoint, face, inner);
      if (extDist !== null && Number.isFinite(extDist)) {
        distanceMm = Math.min(distanceMm, extDist);
      }
    }
    void scope;
    return {
      point: cur.p,
      normal,
      residualMm,
      distanceMm,
    };
  } finally {
    inner.dispose();
  }
}

function collectShapeShellMetrics(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): {
  solidCount: number;
  shellCount: number;
  outerShellCount: number;
  cavityShellCount: number;
  allShellsClosed: boolean;
  cavityShellVolumes: number[];
  totalSignedVolume: number;
  totalAbsVolume: number;
  bbox: [number, number, number, number, number, number] | null;
} {
  const localScope = new OCCTScope();
  try {
    const solids: TopoDS_Shape[] = [];
    const sExp = localScope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (sExp.More()) {
      const cur = localScope.track(sExp.Current());
      if (!solids.some((s) => isSameShape(s, cur))) {
        solids.push(cur);
      }
      sExp.Next();
    }

    const shells: TopoDS_Shape[] = [];
    const shExp = localScope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_SHELL,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (shExp.More()) {
      const cur = localScope.track(shExp.Current());
      if (!shells.some((sh) => isSameShape(sh, cur))) {
        shells.push(cur);
      }
      shExp.Next();
    }

    let totalSignedVolume = 0;
    const vProps = localScope.track(new oc.GProp_GProps_1());
    if (typeof oc.BRepGProp?.VolumeProperties_1 === 'function') {
      oc.BRepGProp.VolumeProperties_1(shape, vProps, false, false, false);
      totalSignedVolume = vProps.Mass();
    }
    const totalAbsVolume = Number.isFinite(totalSignedVolume) ? Math.abs(totalSignedVolume) : 0;

    let allShellsClosed = shells.length > 0;
    let outerShellCount = 0;
    let cavityShellCount = 0;
    const cavityShellVolumes: number[] = [];

    // 針對每個實體清查其外殼與內腔殼層，確認所有內腔皆閉合且非退化
    const containers = solids.length > 0 ? solids : [shape];
    for (const cont of containers) {
      const contShells: TopoDS_Shape[] = [];
      const cExp = localScope.track(
        new oc.TopExp_Explorer_2(
          cont,
          oc.TopAbs_ShapeEnum.TopAbs_SHELL,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (cExp.More()) {
        const sh = localScope.track(cExp.Current());
        if (!contShells.some((x) => isSameShape(x, sh))) {
          contShells.push(sh);
        }
        cExp.Next();
      }
      if (contShells.length === 0) {
        allShellsClosed = false;
        continue;
      }

      const shellVolEntries: Array<{ shell: TopoDS_Shape; absVol: number; closedAndValid: boolean }> = [];
      for (const sh of contShells) {
        let closedAndValid = true;
        if (typeof oc.BRepCheck_Analyzer === 'function') {
          const chk = localScope.track(new oc.BRepCheck_Analyzer(sh, true));
          closedAndValid = chk.IsValid_1(sh);
        }
        let absVol = 0;
        if (
          typeof oc.BRepBuilderAPI_MakeSolid_3 === 'function' &&
          typeof oc.BRepGProp?.VolumeProperties_1 === 'function'
        ) {
          try {
            const castSh = localScope.track(oc.TopoDS.Shell_1(sh));
            const mkSol = localScope.track(new oc.BRepBuilderAPI_MakeSolid_3(castSh));
            if (mkSol.IsDone()) {
              const tmpSol = localScope.track(mkSol.Shape());
              const sVp = localScope.track(new oc.GProp_GProps_1());
              oc.BRepGProp.VolumeProperties_1(tmpSol, sVp, false, false, false);
              const m = sVp.Mass();
              if (Number.isFinite(m)) {
                absVol = Math.abs(m);
              }
            } else {
              closedAndValid = false;
            }
          } catch {
            closedAndValid = false;
          }
        }
        if (!closedAndValid) {
          allShellsClosed = false;
        }
        shellVolEntries.push({ shell: sh, absVol, closedAndValid });
      }

      shellVolEntries.sort((a, b) => b.absVol - a.absVol);
      outerShellCount += 1;
      for (let i = 1; i < shellVolEntries.length; i++) {
        cavityShellCount += 1;
        cavityShellVolumes.push(shellVolEntries[i].absVol);
      }
    }

    let bbox: [number, number, number, number, number, number] | null = null;
    if (typeof oc.Bnd_Box_1 === 'function' && typeof oc.BRepBndLib?.Add === 'function') {
      const box = localScope.track(new oc.Bnd_Box_1());
      let usedTrimmedMesh = false;
      if (
        typeof oc.BRepBuilderAPI_Copy_2 === 'function' &&
        typeof oc.BRepMesh_IncrementalMesh_2 === 'function'
      ) {
        const copier = localScope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
        const copied = localScope.track(copier.Shape());
        if (!copied.IsNull()) {
          localScope.track(new oc.BRepMesh_IncrementalMesh_2(copied, 0.25, false, 0.35, false));
          oc.BRepBndLib.Add(copied, box, true);
          usedTrimmedMesh = true;
        }
      }
      if (!usedTrimmedMesh) {
        oc.BRepBndLib.Add(shape, box, false);
      }
      if (typeof box.IsVoid !== 'function' || !box.IsVoid()) {
        const mn = localScope.track(box.CornerMin());
        const mx = localScope.track(box.CornerMax());
        bbox = [mn.X(), mn.Y(), mn.Z(), mx.X(), mx.Y(), mx.Z()];
      }
    }

    void scope;
    return {
      solidCount: solids.length,
      shellCount: shells.length,
      outerShellCount,
      cavityShellCount,
      allShellsClosed,
      cavityShellVolumes,
      totalSignedVolume,
      totalAbsVolume,
      bbox,
    };
  } finally {
    localScope.dispose();
  }
}

/**
 * 檢查最終成品實體是否閉合水密、無破面／自由邊／非流形邊、無非預期切穿且內腔（若存在）維持有效。
 */
export function verifySolidClosureAndCavity(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  options: SolidClosureAndCavityOptions = {}
): SolidClosureAndCavityReport {
  void scope;
  const failureReasons: string[] = [];
  if (!shape || shape.IsNull()) {
    return {
      brepValid: false,
      solidCount: 0,
      shellCount: 0,
      outerShellCount: 0,
      cavityShellCount: 0,
      freeEdgeCount: 0,
      nonManifoldEdgeCount: 0,
      zeroAreaFaceCount: 0,
      totalSignedVolume: 0,
      totalAbsVolume: 0,
      allShellsClosed: false,
      cavitiesValid: false,
      unexpectedCutThrough: true,
      passed: false,
      failureReasons: ['最終形體為空 (Null Shape)。'],
    };
  }

  const localScope = new OCCTScope();
  try {
    let brepValid = true;
    if (typeof oc.BRepCheck_Analyzer === 'function') {
      const checker = localScope.track(new oc.BRepCheck_Analyzer(shape, true));
      brepValid = checker.IsValid_1(shape);
    }
    if (!brepValid) {
      failureReasons.push('BRepCheck_Analyzer 判定最終實體拓撲無效。');
    }

    const metrics = collectShapeShellMetrics(oc, shape, localScope);

    // 收集所有唯一邊與面，清查自由邊、非流形邊與零面積破面
    const uniqueEdges: TopoDS_Edge[] = [];
    const eExp = localScope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (eExp.More()) {
      const edge = localScope.track(oc.TopoDS.Edge_1(localScope.track(eExp.Current())));
      if (!uniqueEdges.some((x) => isSameShape(x, edge))) {
        uniqueEdges.push(edge);
      }
      eExp.Next();
    }

    const uniqueFaces: TopoDS_Face[] = [];
    const fExp = localScope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (fExp.More()) {
      const face = localScope.track(oc.TopoDS.Face_1(localScope.track(fExp.Current())));
      if (!uniqueFaces.some((x) => isSameShape(x, face))) {
        uniqueFaces.push(face);
      }
      fExp.Next();
    }

    const edgeUseCount = new Int32Array(uniqueEdges.length);
    let zeroAreaFaceCount = 0;
    const minFaceArea = options.minFaceAreaMm2 ?? 1e-9;
    const areaProps = localScope.track(new oc.GProp_GProps_1());

    for (const face of uniqueFaces) {
      if (typeof oc.BRepGProp?.SurfaceProperties_1 === 'function') {
        oc.BRepGProp.SurfaceProperties_1(face, areaProps, false, false);
        const fArea = Math.abs(areaProps.Mass());
        if (!Number.isFinite(fArea) || fArea <= minFaceArea) {
          zeroAreaFaceCount++;
        }
      }

      const faceEdgeOccurrences = new Map<number, number>();
      const feExp = localScope.track(
        new oc.TopExp_Explorer_2(
          face,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (feExp.More()) {
        const fe = localScope.track(oc.TopoDS.Edge_1(localScope.track(feExp.Current())));
        for (let ei = 0; ei < uniqueEdges.length; ei++) {
          if (isSameShape(fe, uniqueEdges[ei])) {
            faceEdgeOccurrences.set(ei, (faceEdgeOccurrences.get(ei) ?? 0) + 1);
            break;
          }
        }
        feExp.Next();
      }
      for (const [ei, rawCnt] of faceEdgeOccurrences.entries()) {
        let isClosedSeam = false;
        if (typeof oc.BRep_Tool?.IsClosed_2 === 'function') {
          try {
            isClosedSeam = oc.BRep_Tool.IsClosed_2(uniqueEdges[ei], face);
          } catch {
            isClosedSeam = false;
          }
        }
        edgeUseCount[ei] += isClosedSeam && rawCnt === 1 ? 2 : rawCnt;
      }
    }

    let freeEdgeCount = 0;
    let nonManifoldEdgeCount = 0;
    for (let ei = 0; ei < uniqueEdges.length; ei++) {
      let isDeg = false;
      if (typeof oc.BRep_Tool?.Degenerated === 'function') {
        try {
          isDeg = oc.BRep_Tool.Degenerated(uniqueEdges[ei]);
        } catch {
          isDeg = false;
        }
      }
      if (isDeg) continue;
      if (edgeUseCount[ei] < 2) freeEdgeCount++;
      else if (edgeUseCount[ei] > 2) nonManifoldEdgeCount++;
    }

    if (freeEdgeCount > 0) {
      failureReasons.push(`實體未閉合，偵測到 ${freeEdgeCount} 條自由邊（破面／開口）。`);
    }
    if (nonManifoldEdgeCount > 0) {
      failureReasons.push(`偵測到 ${nonManifoldEdgeCount} 條非流形邊（超過 2 個面共用）。`);
    }
    if (zeroAreaFaceCount > 0) {
      failureReasons.push(`偵測到 ${zeroAreaFaceCount} 張零面積或無效破面。`);
    }
    if (!metrics.allShellsClosed) {
      failureReasons.push('至少有一個殼層未閉合或拓撲檢查失敗。');
    }
    if (metrics.solidCount === 0) {
      failureReasons.push('最終形體不包含任何有效 TopoDS_Solid。');
    }
    if (!Number.isFinite(metrics.totalAbsVolume) || metrics.totalAbsVolume <= 1e-6) {
      failureReasons.push(`最終實體體積無效（${metrics.totalAbsVolume} mm³）。`);
    }

    let unexpectedCutThrough = false;
    let cavitiesValid = true;

    if (
      options.expectedSolidCount !== undefined &&
      metrics.solidCount !== options.expectedSolidCount
    ) {
      unexpectedCutThrough = true;
      failureReasons.push(
        `最終實體數 (${metrics.solidCount}) 與預期 (${options.expectedSolidCount}) 不符，疑有非預期切穿或分裂。`
      );
    }

    if (
      options.expectedCavityShellCount !== undefined &&
      metrics.cavityShellCount !== options.expectedCavityShellCount
    ) {
      cavitiesValid = false;
      failureReasons.push(
        `內腔殼層數 (${metrics.cavityShellCount}) 與預期 (${options.expectedCavityShellCount}) 不符。`
      );
    }

    for (let i = 0; i < metrics.cavityShellVolumes.length; i++) {
      if (!Number.isFinite(metrics.cavityShellVolumes[i]) || metrics.cavityShellVolumes[i] <= 1e-6) {
        cavitiesValid = false;
        failureReasons.push(`第 ${i + 1} 個內腔殼層體積無效或已坍塌。`);
      }
    }

    if (options.referenceShape && !options.referenceShape.IsNull()) {
      const refMetrics = collectShapeShellMetrics(oc, options.referenceShape, localScope);
      const maxDrift = options.maxVolumeDriftRatio ?? 0.25;
      if (
        options.expectedSolidCount === undefined &&
        refMetrics.solidCount > 0 &&
        metrics.solidCount !== refMetrics.solidCount
      ) {
        unexpectedCutThrough = true;
        failureReasons.push(
          `實體數由 ${refMetrics.solidCount} 變為 ${metrics.solidCount}，疑發生非預期切穿。`
        );
      }
      if (refMetrics.totalAbsVolume > 1e-6) {
        const volDrift =
          Math.abs(metrics.totalAbsVolume - refMetrics.totalAbsVolume) / refMetrics.totalAbsVolume;
        if (volDrift > maxDrift) {
          unexpectedCutThrough = true;
          failureReasons.push(
            `體積變化率 ${(volDrift * 100).toFixed(2)}% 超過上限 ${(maxDrift * 100).toFixed(2)}%，疑有非預期切穿或破面漏體。`
          );
        }
      }
      if (
        options.expectedCavityShellCount === undefined &&
        refMetrics.cavityShellCount !== metrics.cavityShellCount
      ) {
        cavitiesValid = false;
        failureReasons.push(
          `內腔殼層數由參考形體之 ${refMetrics.cavityShellCount} 變為 ${metrics.cavityShellCount}，內腔未維持有效。`
        );
      } else if (refMetrics.cavityShellVolumes.length === metrics.cavityShellVolumes.length) {
        for (let i = 0; i < refMetrics.cavityShellVolumes.length; i++) {
          const refCav = refMetrics.cavityShellVolumes[i];
          const curCav = metrics.cavityShellVolumes[i];
          if (refCav > 1e-6 && Math.abs(curCav - refCav) / refCav > maxDrift) {
            cavitiesValid = false;
            failureReasons.push(
              `第 ${i + 1} 個內腔體積由 ${refCav.toFixed(3)} 變為 ${curCav.toFixed(3)} mm³，超出容許變化範圍。`
            );
          }
        }
      }
      if (refMetrics.bbox && metrics.bbox) {
        const axisNames = ['X', 'Y', 'Z'] as const;
        for (let axis = 0; axis < 3; axis++) {
          const refMin = refMetrics.bbox[axis];
          const refMax = refMetrics.bbox[axis + 3];
          const curMin = metrics.bbox[axis];
          const curMax = metrics.bbox[axis + 3];
          const refSpan = refMax - refMin;
          const curSpan = curMax - curMin;
          const minOvershoot = refMin - curMin;
          const maxOvershoot = curMax - refMax;
          if (minOvershoot > 0.5 || maxOvershoot > 0.5) {
            const overshoot = Math.max(minOvershoot, maxOvershoot);
            unexpectedCutThrough = true;
            failureReasons.push(
              `最終包圍盒 ${axisNames[axis]} 軸向外越界 ${overshoot.toFixed(3)} mm（> 0.5 mm），疑發生非預期延伸或幾何異常。`
            );
            break;
          }
          if (refSpan > 1.0 && curSpan < refSpan * 0.5) {
            unexpectedCutThrough = true;
            failureReasons.push(
              `最終包圍盒 ${axisNames[axis]} 軸跨度由 ${refSpan.toFixed(3)} mm 坍塌為 ${curSpan.toFixed(3)} mm，疑發生非預期切穿。`
            );
            break;
          }
        }
      }
    }

    const passed =
      brepValid &&
      metrics.solidCount > 0 &&
      metrics.allShellsClosed &&
      freeEdgeCount === 0 &&
      nonManifoldEdgeCount === 0 &&
      zeroAreaFaceCount === 0 &&
      cavitiesValid &&
      !unexpectedCutThrough &&
      Number.isFinite(metrics.totalAbsVolume) &&
      metrics.totalAbsVolume > 1e-6;

    return {
      brepValid,
      solidCount: metrics.solidCount,
      shellCount: metrics.shellCount,
      outerShellCount: metrics.outerShellCount,
      cavityShellCount: metrics.cavityShellCount,
      freeEdgeCount,
      nonManifoldEdgeCount,
      zeroAreaFaceCount,
      totalSignedVolume: metrics.totalSignedVolume,
      totalAbsVolume: metrics.totalAbsVolume,
      allShellsClosed: metrics.allShellsClosed,
      cavitiesValid,
      unexpectedCutThrough,
      passed,
      failureReasons,
    };
  } finally {
    localScope.dispose();
  }
}

/**
 * 縫合與形狀修復完成後的獨立幾何驗證：
 * 1. 於最終成品拓撲上重新定位全部接縫邊（絕不沿用修復前索引）
 * 2. 每條接縫至少取樣 7 個嚴格內部點，並於近端點與曲率劇變處加密：
 *    - G0：點距 ≤ 0.01 mm
 *    - G1：兩側法向夾角 ≤ 0.5°（刻意 0.7° 偏差必被拒絕）
 * 3. G2 連續性必須另行驗證曲率差異；若執行期缺乏可靠曲率量測 API，明確回報「不支援 / 未完成 G2 驗證」，
 *    嚴禁僅憑 G1 達標放行 G2。
 * 4. 驗證實體閉合、無破面、無非預期切穿且內腔（若存在）維持有效。
 */
export function validatePostHealSeamContinuity(
  oc: OpenCascadeInstance,
  finalShape: TopoDS_Shape,
  seamDescriptors: readonly SeamEdgeDescriptor[],
  options: ValidatePostHealSeamContinuityOptions = {}
): PostHealContinuityValidationReport {
  const requiredContinuity = options.requiredContinuity ?? 'G1';
  const g0TolMm = options.g0TolMm ?? DEFAULT_SEAM_G0_TOL_MM;
  const g1TolDeg = options.g1TolDeg ?? DEFAULT_SEAM_G1_TOL_DEG;
  const minInteriorSamples = Math.max(
    DEFAULT_SEAM_MIN_INTERIOR_SAMPLES,
    Math.floor(options.minInteriorSamples ?? DEFAULT_SEAM_MIN_INTERIOR_SAMPLES)
  );
  const g2Cap = probeReliableG2CurvatureCapability(oc);
  const g2Status: G2VerificationStatus = g2Cap.supported ? 'FAILED' : 'UNSUPPORTED';
  const g2Message = g2Cap.supported
    ? '不支援 / 未完成 G2 驗證：尚未實作獨立曲面主曲率差異比對，嚴禁僅憑 G1 達標放行 G2。'
    : g2Cap.reason;

  const localScope = new OCCTScope();
  try {
    const closureAndCavity = verifySolidClosureAndCavity(oc, finalShape, localScope, {
      expectedSolidCount: options.expectedSolidCount,
      referenceShape: options.referenceShape,
      maxVolumeDriftRatio: options.maxVolumeDriftRatio,
      expectedCavityShellCount: options.expectedCavityShellCount,
      minFaceAreaMm2: options.minFaceAreaMm2,
    });

    const failureReasons: string[] = [...closureAndCavity.failureReasons];

    // 直接於最終成品拓撲上重新收集面表（用於對照重定位後回傳的 adjacentFaceIndices）
    const finalFaces: TopoDS_Face[] = [];
    if (finalShape && !finalShape.IsNull()) {
      const fExp = localScope.track(
        new oc.TopExp_Explorer_2(
          finalShape,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (fExp.More()) {
        const f = localScope.track(oc.TopoDS.Face_1(localScope.track(fExp.Current())));
        if (!finalFaces.some((x) => isSameShape(x, f))) {
          finalFaces.push(f);
        }
        fExp.Next();
      }
    }

    // 100% 於最終成品拓撲上重新定位接縫邊
    const relocated = relocateSeamEdgesOnFinalShape(
      oc,
      finalShape,
      seamDescriptors,
      localScope,
      options.relocationOptions
    );

    const seamResults: RelocatedSeamContinuityResult[] = [];
    let relocatedSeamCount = 0;
    let missingSeamCount = 0;
    let globalMaxG0 = 0;
    let globalMaxG1 = 0;

    for (let sIdx = 0; sIdx < relocated.length; sIdx++) {
      const rel = relocated[sIdx];
      const label = rel.descriptor.label ?? `seam_${sIdx}`;
      if (!rel.found || !rel.edge) {
        missingSeamCount++;
        const reason = `接縫 ${label} 無法在修復後最終拓撲上重新定位（可能已斷裂、消失或偏移超過容差）。`;
        failureReasons.push(reason);
        seamResults.push({
          label,
          relocated: false,
          edgeIndexInFinalShape: -1,
          matchErrorMm: Infinity,
          adjacentFaceCount: 0,
          sampleCount: 0,
          interiorSampleCount: 0,
          refinedNearEndpoints: false,
          refinedAtCurvaturePeaks: [],
          maxG0GapMm: Infinity,
          maxG1AngleDeg: Infinity,
          passedG0: false,
          passedG1: false,
          g2Status: 'UNSUPPORTED',
          passedG2: false,
          g2Message,
          samples: [],
          failureReason: reason,
        });
        continue;
      }

      relocatedSeamCount++;
      if (rel.adjacentFaceIndices.length !== 2) {
        const reason = `接縫 ${label} 於最終拓撲上相鄰面數量為 ${rel.adjacentFaceIndices.length}（預期為 2）。`;
        failureReasons.push(reason);
        seamResults.push({
          label,
          relocated: true,
          edgeIndexInFinalShape: rel.edgeIndexInFinalShape,
          matchErrorMm: rel.matchErrorMm,
          adjacentFaceCount: rel.adjacentFaceIndices.length,
          sampleCount: 0,
          interiorSampleCount: 0,
          refinedNearEndpoints: false,
          refinedAtCurvaturePeaks: [],
          maxG0GapMm: Infinity,
          maxG1AngleDeg: Infinity,
          passedG0: false,
          passedG1: false,
          g2Status: 'UNSUPPORTED',
          passedG2: false,
          g2Message,
          samples: [],
          failureReason: reason,
        });
        continue;
      }

      const faceA = finalFaces[rel.adjacentFaceIndices[0]];
      const faceB = finalFaces[rel.adjacentFaceIndices[1]];
      const curve = localScope.track(new oc.BRepAdaptor_Curve_2(rel.edge));
      const u0 = curve.FirstParameter();
      const u1 = curve.LastParameter();

      // 預掃描 33 點切向以偵測曲率劇變區域
      const scanTangents: SeamCurveTangentSample[] = [];
      if (Number.isFinite(u0) && Number.isFinite(u1) && u1 > u0) {
        const scanCount = 33;
        const pBuf = localScope.track(new oc.gp_Pnt_1());
        const vBuf = localScope.track(new oc.gp_Vec_1());
        for (let k = 0; k < scanCount; k++) {
          const t = 0.05 + (0.9 * k) / (scanCount - 1);
          const u = u0 + (u1 - u0) * t;
          let pt: Vector3D;
          let tan: Vector3D;
          if (typeof curve.D1 === 'function') {
            curve.D1(u, pBuf, vBuf);
            pt = { x: pBuf.X(), y: pBuf.Y(), z: pBuf.Z() };
            tan = normalizeVec({ x: vBuf.X(), y: vBuf.Y(), z: vBuf.Z() });
          } else {
            const gp = localScope.track(curve.Value(u));
            pt = { x: gp.X(), y: gp.Y(), z: gp.Z() };
            const eps = (u1 - u0) * 1e-3;
            const uNext = u + eps <= u1 ? u + eps : u - eps;
            const gpN = localScope.track(curve.Value(uNext));
            const diff = subVec({ x: gpN.X(), y: gpN.Y(), z: gpN.Z() }, pt);
            tan = normalizeVec(u + eps <= u1 ? diff : scaleVec(diff, -1));
          }
          scanTangents.push({ t, point: pt, tangent: tan });
        }
      }

      const plan = buildSeamAdaptiveSampleParams({
        minInteriorSamples,
        curveTangents: scanTangents,
        edgeLengthMm: rel.descriptor.length,
      });

      const samples: SeamContinuitySampleMeasurement[] = [];
      let seamMaxG0 = 0;
      let seamMaxG1 = 0;
      let worstG0Point: Vector3D | undefined;
      let worstG1Point: Vector3D | undefined;

      for (const tNorm of plan.params) {
        const u = u0 + (u1 - u0) * tNorm;
        const gp = localScope.track(curve.Value(u));
        const pt: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };

        const evalA = evaluateFacePointAndNormalForSeam(oc, faceA, pt, localScope);
        const evalB = evaluateFacePointAndNormalForSeam(oc, faceB, pt, localScope);
        const g0GapMm = Math.max(evalA.distanceMm, evalB.distanceMm);
        const cosN = Math.max(-1, Math.min(1, dotVec(evalA.normal, evalB.normal)));
        const g1AngleDeg = (Math.acos(cosN) * 180) / Math.PI;

        if (g0GapMm > seamMaxG0) {
          seamMaxG0 = g0GapMm;
          worstG0Point = pt;
        }
        if (g1AngleDeg > seamMaxG1) {
          seamMaxG1 = g1AngleDeg;
          worstG1Point = pt;
        }

        samples.push({
          tNormalized: tNorm,
          point: pt,
          g0GapMm,
          distToFaceAMm: evalA.distanceMm,
          distToFaceBMm: evalB.distanceMm,
          g1AngleDeg,
          normalA: evalA.normal,
          normalB: evalB.normal,
          passedG0: g0GapMm <= g0TolMm,
          passedG1: g1AngleDeg <= g1TolDeg,
        });
      }

      // 若任一相鄰取樣點之法向變化劇烈 (> 5°)，額外補測中點以加密曲率劇變區
      const extraMidTs: number[] = [];
      for (let i = 1; i < samples.length; i++) {
        const prev = samples[i - 1];
        const cur = samples[i];
        const turnA = (Math.acos(Math.max(-1, Math.min(1, dotVec(prev.normalA, cur.normalA)))) * 180) / Math.PI;
        const turnB = (Math.acos(Math.max(-1, Math.min(1, dotVec(prev.normalB, cur.normalB)))) * 180) / Math.PI;
        if (Math.max(turnA, turnB) > 5.0 && cur.tNormalized - prev.tNormalized > 0.015) {
          extraMidTs.push(0.5 * (prev.tNormalized + cur.tNormalized));
        }
      }
      for (const tMid of extraMidTs) {
        const u = u0 + (u1 - u0) * tMid;
        const gp = localScope.track(curve.Value(u));
        const pt: Vector3D = { x: gp.X(), y: gp.Y(), z: gp.Z() };
        const evalA = evaluateFacePointAndNormalForSeam(oc, faceA, pt, localScope);
        const evalB = evaluateFacePointAndNormalForSeam(oc, faceB, pt, localScope);
        const g0GapMm = Math.max(evalA.distanceMm, evalB.distanceMm);
        const cosN = Math.max(-1, Math.min(1, dotVec(evalA.normal, evalB.normal)));
        const g1AngleDeg = (Math.acos(cosN) * 180) / Math.PI;
        if (g0GapMm > seamMaxG0) {
          seamMaxG0 = g0GapMm;
          worstG0Point = pt;
        }
        if (g1AngleDeg > seamMaxG1) {
          seamMaxG1 = g1AngleDeg;
          worstG1Point = pt;
        }
        samples.push({
          tNormalized: tMid,
          point: pt,
          g0GapMm,
          distToFaceAMm: evalA.distanceMm,
          distToFaceBMm: evalB.distanceMm,
          g1AngleDeg,
          normalA: evalA.normal,
          normalB: evalB.normal,
          passedG0: g0GapMm <= g0TolMm,
          passedG1: g1AngleDeg <= g1TolDeg,
        });
      }
      if (extraMidTs.length > 0) {
        samples.sort((a, b) => a.tNormalized - b.tNormalized);
      }

      globalMaxG0 = Math.max(globalMaxG0, seamMaxG0);
      globalMaxG1 = Math.max(globalMaxG1, seamMaxG1);

      const passedG0 = seamMaxG0 <= g0TolMm;
      const passedG1 = seamMaxG1 <= g1TolDeg;
      const seamFailures: string[] = [];
      if (!passedG0) {
        seamFailures.push(
          `接縫 ${label} G0 點距 ${seamMaxG0.toFixed(5)} mm 超過上限 ${g0TolMm.toFixed(5)} mm`
        );
      }
      if (!passedG1) {
        seamFailures.push(
          `接縫 ${label} G1 法向夾角 ${seamMaxG1.toFixed(3)}° 超過上限 ${g1TolDeg.toFixed(3)}°`
        );
      }
      if (seamFailures.length > 0) {
        failureReasons.push(...seamFailures);
      }

      const interiorSampleCount = samples.filter(
        (s) => s.tNormalized > 0 && s.tNormalized < 1
      ).length;

      seamResults.push({
        label,
        relocated: true,
        edgeIndexInFinalShape: rel.edgeIndexInFinalShape,
        matchErrorMm: rel.matchErrorMm,
        adjacentFaceCount: rel.adjacentFaceIndices.length,
        sampleCount: samples.length,
        interiorSampleCount,
        refinedNearEndpoints: plan.refinedNearEndpoints,
        refinedAtCurvaturePeaks: plan.refinedAtCurvaturePeaks,
        maxG0GapMm: seamMaxG0,
        maxG1AngleDeg: seamMaxG1,
        worstG0Point,
        worstG1Point,
        passedG0,
        passedG1,
        g2Status: 'UNSUPPORTED',
        passedG2: false,
        g2Message,
        samples,
        ...(seamFailures.length > 0 ? { failureReason: seamFailures.join('；') } : {}),
      });
    }

    const passedG0 = missingSeamCount === 0 && globalMaxG0 <= g0TolMm && seamResults.every((r) => r.passedG0);
    const passedG1 =
      missingSeamCount === 0 &&
      globalMaxG1 <= g1TolDeg &&
      seamResults.every((r) => r.passedG1);
    const passedG2 = false;

    if (requiredContinuity === 'G2') {
      failureReasons.push(g2Message);
    }

    const passed =
      closureAndCavity.passed &&
      missingSeamCount === 0 &&
      passedG0 &&
      (requiredContinuity === 'G0' || passedG1) &&
      (requiredContinuity !== 'G2' || passedG2);

    return {
      passed,
      passedG0,
      passedG1,
      passedG2,
      passedClosureAndCavity: closureAndCavity.passed,
      requiredContinuity,
      g0TolMm,
      g1TolDeg,
      maxG0GapMm: missingSeamCount > 0 ? Infinity : globalMaxG0,
      maxG1AngleDeg: missingSeamCount > 0 ? Infinity : globalMaxG1,
      g2Status,
      g2Message,
      relocatedSeamCount,
      missingSeamCount,
      seamResults,
      closureAndCavity,
      failureReasons,
    };
  } finally {
    localScope.dispose();
  }
}
