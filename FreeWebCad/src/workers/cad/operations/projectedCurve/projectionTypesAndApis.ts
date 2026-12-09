/**
 * 3D 空間投影曲線 BFGS-LM 曲面反求與 Clamped B-Spline 求解器
 * File: FreeWebCad/src/workers/cad/operations/projectedCurve/projectionMathSolver.ts
 */

import {
  BRepExtrema_DistShapeShape,
  BRepProj_Projection,
  OpenCascadeInstance,
  ShapeFix_Shape,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../../types/occ';
import type {
  FeatureNode,
  ProjectedCurveMode,
  SketchFeature,
} from '../../../../types/features';
import type { TopoSubShapeRef } from '../../../../types/tnp';
import {
  SketchPlaneDefinition,
} from '../../../../utils/sketchPlaneMath';
import type { Vector3D } from '../../../../types/math';
import type { BRepAlgoAPI_Section } from '../../../../types/occ';

export interface ProjectionRuntimeApis {
  BRepProj_Projection_1?: new (
    wire: TopoDS_Shape,
    shape: TopoDS_Shape,
    dir: InstanceType<OpenCascadeInstance['gp_Dir_4']>
  ) => BRepProj_Projection;
  BRepAlgoAPI_Section_3?: new (
    s1: TopoDS_Shape,
    s2: TopoDS_Shape,
    performNow?: boolean
  ) => BRepAlgoAPI_Section;
  BRepExtrema_DistShapeShape_2?: new (
    s1: TopoDS_Shape,
    s2: TopoDS_Shape,
    flag?: OpenCascadeInstance['Extrema_ExtFlag'] extends infer F
      ? F extends { Extrema_ExtFlag_MINMAX?: infer M }
        ? M
        : unknown
      : unknown,
    algo?: unknown
  ) => BRepExtrema_DistShapeShape;
  ShapeFix_Shape_2?: new (shape: TopoDS_Shape) => ShapeFix_Shape;
  Geom2d_BSplineCurve_1?: OpenCascadeInstance['Geom2d_BSplineCurve_1'];
}

/** 投影曲線評估上下文 */
export interface ProjectedCurveEvalContext {
  oc: OpenCascadeInstance;
  allFeatures: FeatureNode[];
  sketchMap: Map<string, SketchFeature>;
  currentSolid?: TopoDS_Shape;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines: Map<string, { origin: Vector3D; direction: Vector3D }>;
  evaluatedDatumPoints: Map<string, Vector3D>;
  resolveShapeByFeatureId: (featureId: string) => TopoDS_Shape | undefined;
}

/** 純 TS 2x2 BFGS-LM（僅需 D1）曲面最近點求解結果 */
export interface SurfaceClosestPointResult {
  u: number;
  v: number;
  point: Vector3D;
  normal: Vector3D;
  distance: number;
  onFace: boolean;
  converged: boolean;
  iterations: number;
}

/** Clamped Cubic C² 3D B-Spline 數學解 */
export interface ClampedCubicBSpline3DData {
  poles: Vector3D[];
  knots: number[];
  mults: number[];
  degree: 3;
}

/** Clamped Cubic C² 2D UV B-Spline 數學解 */
export interface ClampedCubicBSpline2DData {
  poles: Array<{ u: number; v: number }>;
  knots: number[];
  mults: number[];
  degree: 3;
}

/** 兩階段無序斷邊鏈接器結果 */
export interface ChainedWireResult {
  wires: TopoDS_Wire[];
  edgeCounts: number[];
  closedFlags: boolean[];
  bridgedGapCount: number;
}

/** makeProjectedCurve 主輸出結果（shape 為 untracked） */
export interface MakeProjectedCurveResult {
  shape: TopoDS_Shape;
  mode: ProjectedCurveMode;
  wireCount: number;
  edgeCount: number;
  totalLength: number;
  isClosed: boolean;
  samplePoints: Vector3D[];
  repairedTargetFaces?: TopoSubShapeRef[];
}

export function getNumericEnumVal(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && 'value' in v) {
    return Number((v as { value: number }).value);
  }
  return 0;
}

export function getNumericOrientation(shape: TopoDS_Shape): number {
  const raw =
    typeof shape.Orientation === 'function'
      ? shape.Orientation()
      : shape.Orientation_1?.();
  return getNumericEnumVal(raw);
}

export function isShapeReversed(oc: OpenCascadeInstance, shape: TopoDS_Shape): boolean {
  return getNumericOrientation(shape) === getNumericEnumVal(oc.TopAbs_Orientation.TopAbs_REVERSED);
}

export function isWireShape(oc: OpenCascadeInstance, shape: TopoDS_Shape): boolean {
  return getNumericEnumVal(shape.ShapeType()) === getNumericEnumVal(oc.TopAbs_ShapeEnum.TopAbs_WIRE);
}

export function vecDist(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

/**
 * 1. 執行期能力偵測（零 any）
 */
export function resolveProjectionApis(oc: OpenCascadeInstance): ProjectionRuntimeApis {
  const apis: ProjectionRuntimeApis = {
    BRepProj_Projection_1:
      typeof oc.BRepProj_Projection_1 === 'function' ? oc.BRepProj_Projection_1 : undefined,
    BRepAlgoAPI_Section_3:
      typeof oc.BRepAlgoAPI_Section_3 === 'function' ? oc.BRepAlgoAPI_Section_3 : undefined,
    BRepExtrema_DistShapeShape_2:
      typeof oc.BRepExtrema_DistShapeShape_2 === 'function'
        ? (oc.BRepExtrema_DistShapeShape_2 as ProjectionRuntimeApis['BRepExtrema_DistShapeShape_2'])
        : undefined,
    ShapeFix_Shape_2:
      typeof oc.ShapeFix_Shape_2 === 'function' ? oc.ShapeFix_Shape_2 : undefined,
    Geom2d_BSplineCurve_1:
      typeof oc.Geom2d_BSplineCurve_1 === 'function'
        ? (oc.Geom2d_BSplineCurve_1 as ProjectionRuntimeApis['Geom2d_BSplineCurve_1'])
        : undefined,
  };

  if (!apis.BRepProj_Projection_1) {
    throw new Error('OCCT WASM 缺少 BRepProj_Projection_1 綁定，無法執行空間投影運算。');
  }
  if (!apis.BRepAlgoAPI_Section_3) {
    throw new Error('OCCT WASM 缺少 BRepAlgoAPI_Section_3 綁定，無法執行曲面求交運算。');
  }
  if (!apis.BRepExtrema_DistShapeShape_2) {
    throw new Error('OCCT WASM 缺少 BRepExtrema_DistShapeShape_2 綁定，無法執行極值距離檢驗。');
  }

  return apis;
}

/**
 * 2. 純 TS 多起點 9×9 Top-3 + 2×2 BFGS-LM（嚴格僅呼叫 BRepAdaptor_Surface.D1，絕不呼 D2）
 */