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
import { SubShapeIndex } from '../tesselate';
import { cloneShape } from '../makeTransform';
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

export interface PatchBoundaryContinuityReport {
  maxG0GapMm: number;
  maxG1AngleDeg: number;
  perEdgeMaxG0Mm: number[];
  perEdgeMaxG1Deg: number[];
  passedG0: boolean;
  passedG1: boolean;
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
