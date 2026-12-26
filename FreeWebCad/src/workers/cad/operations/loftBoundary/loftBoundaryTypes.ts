/**
 * 多導引放樣與邊界曲面共用樣條數學求解器與型別契約
 * File: FreeWebCad/src/workers/cad/operations/loftBoundary/cubicSplineHermiteMath.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Edge,
  TopoDS_Vertex,
} from '../../../../types/occ';
import type {
  LoftTangencyType,
  SurfaceBoundaryContinuity,
  SurfaceBoundaryStyle,
} from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import {
  cloneShape,
} from '../makeTransform';
import type { Vector3D } from '../../../../types/math';

export interface Deletable {
  delete(): void;
}

export type GuidedLoftDispatchedPath =
  | 'THRU_SECTIONS_NATIVE'
  | 'PIPE_SHELL_DUAL_RAIL'
  | 'TS_HERMITE_RESIDUAL_LOFT'
  | 'SEAMLESS_CLOSED_HALF_LOFT';

export type BoundarySurfaceDispatchedPath =
  | 'GEOMFILL_COONS_UNTRIMMED'
  | 'MAKE_FILLING_3EDGE_NONDEGEN'
  | 'MAKE_FILLING_VARIATIONAL'
  | 'HYBRID_BASE_MAKE_FILLING'
  | 'GUIDED_LOFT_SURFACE';

export interface GuidedLoftBoundaryRuntimeApis {
  hasMakeFilling: boolean;
  hasLoadInitSurface: boolean;
  hasGeomFillBSplineCurves1: boolean;
  hasMakeFace8: boolean;
  hasSewing: boolean;
  hasMakeSolid3: boolean;
  hasShapeFix2: boolean;
  hasCopy2: boolean;
  hasExtremaDist2: boolean;
  hasAdaptorSurfaceD1: boolean;
  hasAdaptorCurveD1: boolean;
  hasForceApproxC1: boolean;
  hasContactEnum: boolean;
  hasContactOnBorderEnum: boolean;
  hasOuterWire: boolean;
}

export interface CubicBSpline3DData {
  poles: Vector3D[];
  knots: number[];
  mults: number[];
  degree: number;
  isPeriodic: boolean;
}

export type GuideResidualStatus = 'PASSED' | 'FAILED' | 'INCOMPLETE';

export interface GuideResidualReportEntry {
  guideIndex: number;
  maxResidualMm: number;
  worstParamT: number;
  worstSegmentIndex: number;
  worstPoint: Vector3D;
  sampleCount: number;
  status: GuideResidualStatus;
  errorMessage?: string;
}

export interface GuideFullLengthResidualReport {
  thresholdMm: number;
  overallStatus: GuideResidualStatus;
  maxResidualMm: number;
  guides: GuideResidualReportEntry[];
}

export interface GuidePiercingOrderViolation {
  guideIndex: number;
  sectionIndex: number;
  previousT: number;
  currentT: number;
  reason: string;
}

export interface GuidePiercingReport {
  allPierced: boolean;
  allOrdered?: boolean;
  maxDistanceMm: number;
  anchorParams: number[][];
  guideSectionT: number[][];
  failingPair?: { sectionIndex: number; guideIndex: number; distanceMm: number };
  orderViolation?: GuidePiercingOrderViolation;
}

export interface CenterlinePiercingReport {
  allPierced: boolean;
  isMonotonic: boolean;
  direction: 'FORWARD' | 'REVERSED' | 'NON_MONOTONIC';
  sectionT: number[];
  sectionPoints: Vector3D[];
  maxPlaneDistanceMm: number;
  failingSectionIndex?: number;
  reason?: string;
}

export interface LoftLoopPairingResult {
  outerWires: TopoDS_Wire[];
  holeGroups: TopoDS_Wire[][];
  holeCount: number;
  reversedOuterSectionIndices: number[];
  seamAlignedOuterSectionIndices: number[];
  reversedHoleSectionIndices: number[][];
}

export interface AlignedSectionLoop {
  sectionIndex: number;
  isClosed: boolean;
  samples: Vector3D[];
  params: number[];
  centroid: Vector3D;
  planeNormal: Vector3D;
  isPlanar: boolean;
  maxPlanarityDeviationMm: number;
}

export interface GuidedLoftSectionInput {
  wire?: TopoDS_Wire;
  holeWires?: TopoDS_Wire[];
  vertex?: TopoDS_Vertex;
  isClosed: boolean;
  planeNormal?: Vector3D;
  planeOrigin?: Vector3D;
  adjacentSupportFaces?: TopoDS_Face[];
}

export interface ResolvedLoftEndConstraint {
  type: LoftTangencyType;
  weight: number;
  directionVector?: Vector3D;
  supportFaces?: TopoDS_Face[];
  isReversed?: boolean;
}

export interface MakeGuidedTangentLoftOptions {
  sections: GuidedLoftSectionInput[];
  guideWires?: TopoDS_Wire[];
  centerlineWire?: TopoDS_Wire;
  startConstraint?: ResolvedLoftEndConstraint;
  endConstraint?: ResolvedLoftEndConstraint;
  isSolid: boolean;
  isRuled?: boolean;
  isClosed?: boolean;
  seamlessClosed?: boolean;
  useSmoothing?: boolean;
  stationDensity?: number;
  samplesPerSection?: number;
  tolerance?: number;
  maxGuideResidualToleranceMm?: number;
  previewMode?: boolean;
}

export interface MakeGuidedLoftResult {
  shape: TopoDS_Shape;
  dispatchedPath: GuidedLoftDispatchedPath;
  stationCountUsed: number;
  maxGuideResidualMm: number;
  guideResidualReport?: GuideFullLengthResidualReport;
  preservedHoleCount?: number;
  usedNonPlanarEndCaps: boolean;
  warnings: string[];
}

export interface ResolvedBoundaryEdgeInput {
  edge: TopoDS_Edge;
  continuity: SurfaceBoundaryContinuity;
  supportFace?: TopoDS_Face;
  tangentDirection?: Vector3D;
  tangentWeight?: number;
}

export interface MakeFillingBudget {
  degree: number;
  nbPtsOnCur: number;
  nbIter: number;
  anisotropie: boolean;
  tol2d: number;
  tol3d: number;
  tolAng: number;
  tolCurv: number;
  maxDeg: number;
  maxSegments: number;
  estimatedBaseDoF: number;
  estimatedPeakN: number;
  wasBudgetClamped: boolean;
}

export interface CornerCompatibilityReport {
  recommendedTolAng: number;
  downgradedEdgeIndices: number[];
  maxCornerAngleDeg: number;
  warnings: string[];
}

export interface MakeBoundarySurfaceOptions {
  direction1Curves: ResolvedBoundaryEdgeInput[];
  direction2Curves?: ResolvedBoundaryEdgeInput[];
  passingPoints?: Vector3D[];
  style?: SurfaceBoundaryStyle;
  tryFormSolid?: boolean;
  tolerance?: number;
  previewMode?: boolean;
}

export interface MakeBoundarySurfaceResult {
  shape: TopoDS_Shape;
  dispatchedPath: BoundarySurfaceDispatchedPath;
  maxBoundaryDeviationMm: number;
  dofBudget?: MakeFillingBudget;
  usedVirtualTangentRibbonCount: number;
  warnings: string[];
}

// ============================================================================
// 內部向量與幾何輔助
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

export function vecLen(v: Vector3D): number {
  return Math.hypot(v.x, v.y, v.z);
}

export function vecDist(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function normalizeVec(v: Vector3D): Vector3D {
  const m = Math.hypot(v.x, v.y, v.z);
  if (!Number.isFinite(m) || m < 1e-12) return { x: 0, y: 0, z: 1 };
  return { x: v.x / m, y: v.y / m, z: v.z / m };
}

export function isShapeReversed(oc: OpenCascadeInstance, shape: TopoDS_Shape): boolean {
  if (typeof shape.Orientation_1 !== 'function') return false;
  return (
    getNumericEnum(shape.Orientation_1()) ===
    getNumericEnum(oc.TopAbs_Orientation?.TopAbs_REVERSED)
  );
}

export function lexicographicComparePoint(a: Vector3D, b: Vector3D, tol = 1e-5): number {
  if (Math.abs(a.x - b.x) > tol) return a.x - b.x;
  if (Math.abs(a.y - b.y) > tol) return a.y - b.y;
  return a.z - b.z;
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

export function measureShapePairDistance(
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
  const ext = scope.track(
    new oc.BRepExtrema_DistShapeShape_2(
      s1,
      s2,
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
      oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
    )
  );
  ext.Perform?.();
  return ext.IsDone() ? ext.Value() : null;
}

export function measurePointToShapeDistance(
  oc: OpenCascadeInstance,
  point: Vector3D,
  targetShape: TopoDS_Shape,
  scope: OCCTScope
): number {
  void scope;
  if (
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeVertex !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo
  ) {
    throw new Error('measurePointToShapeDistance: 當前 OCCT WASM 缺少 BRepExtrema_DistShapeShape_2 或 BRepBuilderAPI_MakeVertex。');
  }
  const inner = new OCCTScope();
  try {
    const gpPnt = inner.track(new oc.gp_Pnt_3(point.x, point.y, point.z));
    const mkVert = inner.track(new oc.BRepBuilderAPI_MakeVertex(gpPnt));
    if (!mkVert.IsDone()) {
      throw new Error('measurePointToShapeDistance: 無法建立量測頂點。');
    }
    const vert = inner.track(mkVert.Vertex());
    const ext = inner.track(
      new oc.BRepExtrema_DistShapeShape_2(
        vert,
        targetShape,
        oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
        oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
      )
    );
    ext.Perform?.();
    if (!ext.IsDone()) {
      throw new Error('measurePointToShapeDistance: BRepExtrema_DistShapeShape 未能收斂完成。');
    }
    const val = ext.Value();
    if (!Number.isFinite(val) || val < 0) {
      throw new Error(`measurePointToShapeDistance: 距離量測結果無效 (${String(val)})。`);
    }
    return val;
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 1. WASM 能力探針
// ============================================================================

export function resolveGuidedLoftBoundaryApis(
  oc: OpenCascadeInstance
): GuidedLoftBoundaryRuntimeApis {
  const mfProto = oc.BRepOffsetAPI_MakeFilling?.prototype as
    | { LoadInitSurface?: unknown }
    | undefined;
  const psProto = oc.BRepOffsetAPI_MakePipeShell?.prototype as
    | { SetForceApproxC1?: unknown }
    | undefined;
  const surfProto = oc.BRepAdaptor_Surface_2?.prototype as { D1?: unknown } | undefined;
  const curProto = oc.BRepAdaptor_Curve_2?.prototype as { D1?: unknown } | undefined;
  const contactObj = oc.BRepFill_TypeOfContact as Record<string, unknown> | undefined;

  return {
    hasMakeFilling: typeof oc.BRepOffsetAPI_MakeFilling === 'function',
    hasLoadInitSurface: Boolean(mfProto && typeof mfProto.LoadInitSurface === 'function'),
    hasGeomFillBSplineCurves1: typeof oc.GeomFill_BSplineCurves_1 === 'function',
    hasMakeFace8: typeof oc.BRepBuilderAPI_MakeFace_8 === 'function',
    hasSewing: typeof oc.BRepBuilderAPI_Sewing === 'function',
    hasMakeSolid3: typeof oc.BRepBuilderAPI_MakeSolid_3 === 'function',
    hasShapeFix2: typeof oc.ShapeFix_Shape_2 === 'function',
    hasCopy2: typeof oc.BRepBuilderAPI_Copy_2 === 'function',
    hasExtremaDist2: typeof oc.BRepExtrema_DistShapeShape_2 === 'function',
    hasAdaptorSurfaceD1: Boolean(surfProto && typeof surfProto.D1 === 'function'),
    hasAdaptorCurveD1: Boolean(curProto && typeof curProto.D1 === 'function'),
    hasForceApproxC1: Boolean(psProto && typeof psProto.SetForceApproxC1 === 'function'),
    hasContactEnum: Boolean(contactObj && contactObj.BRepFill_Contact !== undefined),
    hasContactOnBorderEnum: Boolean(
      contactObj && contactObj.BRepFill_ContactOnBorder !== undefined
    ),
    hasOuterWire: Boolean(oc.BRepTools && typeof oc.BRepTools.OuterWire === 'function'),
  };
}

// ============================================================================
// 2 & 3. 切比雪夫節點與相切權重夾限