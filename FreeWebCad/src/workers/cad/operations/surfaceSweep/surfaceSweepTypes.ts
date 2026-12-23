/**
 * 掃出曲面雙反射 RMF 標架數學、脊線排序與導引線求交
 * File: FreeWebCad/src/workers/cad/operations/surfaceSweep/sweepFrameAndGuideMath.ts
 */

import {
  TopoDS_Shape,
  TopoDS_Wire,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Vertex,
  gp_Trsf,
} from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import type {
  SurfaceSweepOrientationMode,
  SurfaceSweepGuideContactMode,
  SurfaceSweepScalingMode,
  SweepTransitionMode,
} from '../../../../types/features';
import {
  crossVec,
  dotVec,
  normalizeVec,
  scaleVec,
  subVec,
} from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import { ensureCompoundConstructors } from '../makeTransform';
import type { OpenCascadeInstance } from '../../../../types/occ';

export type SurfaceSweepDispatchedPath =
  | 'PIPE_SHELL_NATIVE'
  | 'SURFACE_SUPPORT'
  | 'SINGLE_GUIDE_NATIVE'
  | 'CORNER_ENHANCED'
  | 'RMF_THRU_SECTIONS';

/** 執行期 WASM 綁定能力探針（嚴禁 any） */
export interface SurfaceSweepRuntimeApis {
  hasSetMode4: boolean;
  hasSetDiscreteMode: boolean;
  hasSetForceApproxC1: boolean;
  hasSetTolerance: boolean;
  hasContactEnum: boolean;
  hasContactOnBorderEnum: boolean;
  hasSewing: boolean;
  hasShapeFix: boolean;
  hasUnifySameDomain: boolean;
  hasSection3: boolean;
  hasSplitter1: boolean;
  hasCopy2: boolean;
  hasExtremaDist: boolean;
  hasAdaptorSurfaceD1: boolean;
  hasAdaptorCurveD1: boolean;
}

/** 離散脊線採樣站之 3D 局部正交座標系（右手系：t × r = s，即 normal × binormal = tangent） */
export interface SweepFrame {
  s: number;
  arcLength: number;
  u: number;
  origin: Vector3D;
  tangent: Vector3D;
  normal: Vector3D;
  binormal: Vector3D;
  curvature: number;
}

/** 脊線連續性與拓撲解析結果 */
export interface SpineTopologyAnalysis {
  orderedEdges: TopoDS_Edge[];
  wire: TopoDS_Wire;
  totalLength: number;
  isClosed: boolean;
  isClosedG1: boolean;
  sharpCornerIndices: number[];
  sharpCornerAnglesRad: number[];
}

/** Double-Reflection RMF 計算結果 */
export interface RMFSequenceResult {
  frames: SweepFrame[];
  holonomyAngleRad: number;
  compensatedClosed: boolean;
}

/** 曲率自交預檢報告 */
export interface SweepCurvatureCheckResult {
  safe: boolean;
  minRadiusOfCurvature: number;
  maxInwardProfileOffset: number;
  minJacobianRatio: number;
  offendingStationIndex: number;
  message?: string;
}

export type SweepCheckStatus = 'PASSED' | 'FAILED' | 'INCOMPLETE';

export type SweepSelfIntersectionCheckStatus =
  | 'PASSED'
  | 'FAILED'
  | 'INCOMPLETE'
  | 'SKIPPED';

/** 掃出後開殼幾何品質報告 */
export interface SurfaceSweepQualityReport {
  isValid: boolean;
  solidCount: number;
  faceCount: number;
  freeEdgeCount: number;
  totalArea: number;
  selfIntersectionDetected: boolean;
  warnings: string[];
  checkStatus: SweepCheckStatus;
  selfIntersectionCheckStatus: SweepSelfIntersectionCheckStatus;
  checkError?: string;
  failureReason?: string;
}

/** 單一輪廓輸入 */
export interface SurfaceSweepProfileInput {
  wire?: TopoDS_Wire;
  vertex?: TopoDS_Vertex;
  isClosed: boolean;
  stationRatio?: number;
  planeOrigin?: Vector3D;
  planeXDir?: Vector3D;
  planeYDir?: Vector3D;
  planeNormal?: Vector3D;
}

/** 核心執行參數 */
export interface SurfaceSweepOptions {
  profiles: SurfaceSweepProfileInput[];
  spineWire?: TopoDS_Wire;
  spineEdges?: TopoDS_Edge[];
  orientationMode?: SurfaceSweepOrientationMode;
  binormalVector?: Vector3D;
  supportFace?: TopoDS_Face;
  auxiliarySpineWire?: TopoDS_Wire;
  guideWires?: TopoDS_Wire[];
  guideContactMode?: SurfaceSweepGuideContactMode;
  guideCurvilinearEquivalence?: boolean;
  twistAngleDeg?: number;
  scalingMode?: SurfaceSweepScalingMode;
  endScaleFactor?: number;
  autoAlignProfile?: boolean;
  transitionMode?: SweepTransitionMode;
  cornerFilletRadius?: number;
  forceApproxC1?: boolean;
  preserveTangency?: boolean;
  flipNormal?: boolean;
  tolerance?: number;
  stationCount?: number;
  previewMode?: boolean;
  enableCurvatureCheck?: boolean;
  enableSelfIntersectionCheck?: boolean;
}

/** 核心回傳結果（shape 為 untracked） */
export interface MakeSurfaceSweepResult {
  shape: TopoDS_Shape;
  dispatchedPath: SurfaceSweepDispatchedPath;
  stationCountUsed: number;
  holonomyAngleRad: number;
  quality: SurfaceSweepQualityReport;
}

export function getNumericEnum(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v && typeof v === 'object' && 'value' in v) {
    return Number((v as { value: number }).value);
  }
  return 0;
}

export function isShapeReversed(oc: OpenCascadeInstance, shape: TopoDS_Shape): boolean {
  const ori =
    typeof shape.Orientation === 'function' ? shape.Orientation() : shape.Orientation_1?.();
  return getNumericEnum(ori) === getNumericEnum(oc.TopAbs_Orientation.TopAbs_REVERSED);
}

export function vecDist(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function rotateVecAroundAxis(v: Vector3D, axis: Vector3D, angleRad: number): Vector3D {
  if (Math.abs(angleRad) <= 1e-13) return v;
  const k = normalizeVec(axis);
  const cosA = Math.cos(angleRad);
  const sinA = Math.sin(angleRad);
  const kCrossV = crossVec(k, v);
  const kDotV = dotVec(k, v);
  return {
    x: v.x * cosA + kCrossV.x * sinA + k.x * kDotV * (1 - cosA),
    y: v.y * cosA + kCrossV.y * sinA + k.y * kDotV * (1 - cosA),
    z: v.z * cosA + kCrossV.z * sinA + k.z * kDotV * (1 - cosA),
  };
}

export function applyTrsfScale(
  oc: OpenCascadeInstance,
  trsf: gp_Trsf,
  originPt: Vector3D,
  scaleFactor: number,
  scope: OCCTScope
): void {
  const gpOrigin = scope.track(new oc.gp_Pnt_3(originPt.x, originPt.y, originPt.z));
  const trsfObj = trsf as unknown as {
    SetScale?: (p: typeof gpOrigin, s: number) => void;
    SetScale_1?: (p: typeof gpOrigin, s: number) => void;
  };
  if (typeof trsfObj.SetScale === 'function') {
    trsfObj.SetScale(gpOrigin, scaleFactor);
  } else if (typeof trsfObj.SetScale_1 === 'function') {
    trsfObj.SetScale_1(gpOrigin, scaleFactor);
  } else {
    throw new Error('OCCT WASM gp_Trsf 缺少 SetScale 方法。');
  }
}

export function copyShapeSafe(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  hasCopy2: boolean,
  scope: OCCTScope
): TopoDS_Shape {
  if (hasCopy2 && typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
    const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(shape, true, false));
    if (copier.IsDone()) {
      const copied = copier.Shape();
      if (copied && !copied.IsNull()) {
        return scope.track(copied);
      }
    }
  }
  const idTrsf = scope.track(new oc.gp_Trsf_1());
  const xf = scope.track(new oc.BRepBuilderAPI_Transform_2(shape, idTrsf, true));
  return scope.track(xf.Shape());
}

/**
 * 1. 偵測目前 WASM 模組可用的選用 API（零 any）
 */
export function resolveSurfaceSweepRuntimeApis(
  oc: OpenCascadeInstance
): SurfaceSweepRuntimeApis {
  const rec = oc as unknown as Record<string, unknown>;
  const getProto = (ctorName: string): Record<string, unknown> | undefined => {
    const ctor = rec[ctorName] as { prototype?: Record<string, unknown> } | undefined;
    return ctor?.prototype;
  };

  const pipeShellProto = getProto('BRepOffsetAPI_MakePipeShell');
  const surfProto = getProto('BRepAdaptor_Surface_2') ?? getProto('BRepAdaptor_Surface');
  const curveProto = getProto('BRepAdaptor_Curve_2') ?? getProto('BRepAdaptor_Curve');

  const contactMap = oc.BRepFill_TypeOfContact as Record<string, unknown> | undefined;

  return {
    hasSetMode4: Boolean(pipeShellProto && typeof pipeShellProto['SetMode_4'] === 'function'),
    hasSetDiscreteMode: Boolean(
      pipeShellProto && typeof pipeShellProto['SetDiscreteMode'] === 'function'
    ),
    hasSetForceApproxC1: Boolean(
      pipeShellProto && typeof pipeShellProto['SetForceApproxC1'] === 'function'
    ),
    hasSetTolerance: Boolean(
      pipeShellProto && typeof pipeShellProto['SetTolerance'] === 'function'
    ),
    hasContactEnum: Boolean(contactMap && contactMap['BRepFill_Contact'] !== undefined),
    hasContactOnBorderEnum: Boolean(
      contactMap && contactMap['BRepFill_ContactOnBorder'] !== undefined
    ),
    hasSewing: typeof oc.BRepBuilderAPI_Sewing === 'function',
    hasShapeFix: typeof oc.ShapeFix_Shape_2 === 'function',
    hasUnifySameDomain:
      typeof oc.ShapeUpgrade_UnifySameDomain_1 === 'function' ||
      typeof oc.ShapeUpgrade_UnifySameDomain_2 === 'function',
    hasSection3: typeof oc.BRepAlgoAPI_Section_3 === 'function',
    hasSplitter1: typeof oc.BRepAlgoAPI_Splitter_1 === 'function',
    hasCopy2: typeof oc.BRepBuilderAPI_Copy_2 === 'function',
    hasExtremaDist: typeof oc.BRepExtrema_DistShapeShape_2 === 'function',
    hasAdaptorSurfaceD1: Boolean(surfProto && typeof surfProto['D1'] === 'function'),
    hasAdaptorCurveD1: Boolean(curveProto && typeof curveProto['D1'] === 'function'),
  };
}

export interface EdgeGeomMeta {
  edge: TopoDS_Edge;
  start: Vector3D;
  end: Vector3D;
  startTan: Vector3D;
  endTan: Vector3D;
  length: number;
}

export function readEdgeGeomMeta(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  scope: OCCTScope
): EdgeGeomMeta | null {
  if (oc.BRepLib && typeof oc.BRepLib.BuildCurve3d === 'function') {
    try {
      oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30);
    } catch {
      // ignore if 3d curve exists
    }
  }
  const gprops = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(edge, gprops, false, false);
  const length = Math.abs(gprops.Mass());
  if (!Number.isFinite(length) || length < 1e-6) {
    return null;
  }

  const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u0 = ad.FirstParameter();
  const u1 = ad.LastParameter();

  let p0: Vector3D;
  let p1: Vector3D;
  let t0: Vector3D;
  let t1: Vector3D;

  if (typeof ad.D1 === 'function') {
    const gp0 = scope.track(new oc.gp_Pnt_1());
    const gv0 = scope.track(new oc.gp_Vec_1());
    ad.D1(u0, gp0, gv0);
    p0 = { x: gp0.X(), y: gp0.Y(), z: gp0.Z() };
    t0 = normalizeVec({ x: gv0.X(), y: gv0.Y(), z: gv0.Z() });

    const gp1 = scope.track(new oc.gp_Pnt_1());
    const gv1 = scope.track(new oc.gp_Vec_1());
    ad.D1(u1, gp1, gv1);
    p1 = { x: gp1.X(), y: gp1.Y(), z: gp1.Z() };
    t1 = normalizeVec({ x: gv1.X(), y: gv1.Y(), z: gv1.Z() });
  } else {
    const gp0 = scope.track(ad.Value(u0));
    const gp1 = scope.track(ad.Value(u1));
    p0 = { x: gp0.X(), y: gp0.Y(), z: gp0.Z() };
    p1 = { x: gp1.X(), y: gp1.Y(), z: gp1.Z() };
    const du = Math.max(1e-6, (u1 - u0) * 1e-3);
    const gn0 = scope.track(ad.Value(u0 + du));
    const gn1 = scope.track(ad.Value(u1 - du));
    t0 = normalizeVec(subVec({ x: gn0.X(), y: gn0.Y(), z: gn0.Z() }, p0));
    t1 = normalizeVec(subVec(p1, { x: gn1.X(), y: gn1.Y(), z: gn1.Z() }));
  }

  if (isShapeReversed(oc, edge)) {
    return {
      edge,
      start: p1,
      end: p0,
      startTan: scaleVec(t1, -1),
      endTan: scaleVec(t0, -1),
      length,
    };
  }
  return {
    edge,
    start: p0,
    end: p1,
    startTan: t0,
    endTan: t1,
    length,
  };
}

/**
 * 2. 將無序 3D 邊線集合驗證為單一連續無分岔脊線 Wire，並量測總長度、閉合性與 G0 折角
 */
export function orderEdgesIntoSingleSpine(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  tolerance: number,
  scope: OCCTScope
): SpineTopologyAnalysis {
  ensureCompoundConstructors(oc);
  const tol = Math.max(1e-5, tolerance);

  const items: EdgeGeomMeta[] = [];
  for (const e of edges) {
    const meta = readEdgeGeomMeta(oc, e, scope);
    if (meta) items.push(meta);
  }
  if (items.length === 0) {
    throw new Error('掃出脊線不包含任何有效長度的幾何邊線。');
  }

  // 建立頂點叢集並檢查流形度數 (度數 > 2 即非流形 T/Y 分岔)
  interface Cluster {
    center: Vector3D;
    incidences: Array<{ edgeIdx: number; isStart: boolean }>;
  }
  const clusters: Cluster[] = [];
  const edgeStartCluster = new Array<number>(items.length);
  const edgeEndCluster = new Array<number>(items.length);

  const assignCluster = (pt: Vector3D, edgeIdx: number, isStart: boolean): number => {
    for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
      if (vecDist(clusters[cIdx].center, pt) <= tol) {
        clusters[cIdx].incidences.push({ edgeIdx, isStart });
        return cIdx;
      }
    }
    const newIdx = clusters.length;
    clusters.push({ center: pt, incidences: [{ edgeIdx, isStart }] });
    return newIdx;
  };

  for (let i = 0; i < items.length; i++) {
    edgeStartCluster[i] = assignCluster(items[i].start, i, true);
    edgeEndCluster[i] = assignCluster(items[i].end, i, false);
  }

  // 自閉環單邊允許起終點落於同一叢集 (degree === 2)，度數 >= 3 必為分岔
  for (const cl of clusters) {
    if (cl.incidences.length > 2) {
      throw new Error(
        `掃出脊線拓撲不合法：於交會頂點偵測到非流形分岔分支（連接數 ${cl.incidences.length} > 2），請選取單一連續無分岔路徑。`
      );
    }
  }

  // 檢查連通性：從度數 1 端點或索引 0 走訪
  let startClusterIdx = clusters.findIndex((c) => c.incidences.length === 1);
  if (startClusterIdx === -1) {
    startClusterIdx = 0;
  }

  const visited = new Array<boolean>(items.length).fill(false);
  interface OrderedItem {
    idx: number;
    flip: boolean;
    meta: EdgeGeomMeta;
  }
  const ordered: OrderedItem[] = [];
  let curClusterIdx = startClusterIdx;

  while (ordered.length < items.length) {
    const cl = clusters[curClusterIdx];
    const nextInc = cl.incidences.find((inc) => !visited[inc.edgeIdx]);
    if (!nextInc) break;
    visited[nextInc.edgeIdx] = true;
    const flip = !nextInc.isStart;
    ordered.push({
      idx: nextInc.edgeIdx,
      flip,
      meta: items[nextInc.edgeIdx],
    });
    curClusterIdx = flip ? edgeStartCluster[nextInc.edgeIdx] : edgeEndCluster[nextInc.edgeIdx];
  }

  if (ordered.length !== items.length) {
    throw new Error(
      `掃出脊線包含多條不連通分支（已連通 ${ordered.length}/${items.length} 邊），請選擇單一連續脊線。`
    );
  }

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  const orderedEdges: TopoDS_Edge[] = [];
  let totalLength = 0;

  for (const o of ordered) {
    totalLength += o.meta.length;
    if (o.flip && typeof o.meta.edge.Reversed === 'function') {
      const revShape = scope.track(o.meta.edge.Reversed());
      const revEdge = scope.track(oc.TopoDS.Edge_1(revShape));
      mkWire.Add_1(revEdge);
      orderedEdges.push(revEdge);
    } else {
      mkWire.Add_1(o.meta.edge);
      orderedEdges.push(o.meta.edge);
    }
  }

  if (!mkWire.IsDone()) {
    throw new Error('orderEdgesIntoSingleSpine: BRepBuilderAPI_MakeWire 組裝脊線失敗。');
  }
  const wire = scope.track(mkWire.Wire());

  const firstStart = ordered[0].flip ? ordered[0].meta.end : ordered[0].meta.start;
  const lastO = ordered[ordered.length - 1];
  const lastEnd = lastO.flip ? lastO.meta.start : lastO.meta.end;
  const isClosed = vecDist(firstStart, lastEnd) <= tol;

  const sharpAngleThreshRad = (2 * Math.PI) / 180;
  const sharpCornerIndices: number[] = [];
  const sharpCornerAnglesRad: number[] = [];

  for (let i = 0; i + 1 < ordered.length; i++) {
    const a = ordered[i];
    const b = ordered[i + 1];
    const tOut = a.flip ? scaleVec(a.meta.startTan, -1) : a.meta.endTan;
    const tIn = b.flip ? scaleVec(b.meta.endTan, -1) : b.meta.startTan;
    const d = Math.max(-1, Math.min(1, dotVec(tOut, tIn)));
    const ang = Math.acos(d);
    if (ang > sharpAngleThreshRad) {
      sharpCornerIndices.push(i);
      sharpCornerAnglesRad.push(ang);
    }
  }

  let isClosedG1 = false;
  if (isClosed) {
    const a = ordered[ordered.length - 1];
    const b = ordered[0];
    const tOut = a.flip ? scaleVec(a.meta.startTan, -1) : a.meta.endTan;
    const tIn = b.flip ? scaleVec(b.meta.endTan, -1) : b.meta.startTan;
    const d = Math.max(-1, Math.min(1, dotVec(tOut, tIn)));
    const wrapAng = Math.acos(d);
    isClosedG1 = wrapAng <= sharpAngleThreshRad;
  }

  return {
    orderedEdges,
    wire,
    totalLength,
    isClosed,
    isClosedG1,
    sharpCornerIndices,
    sharpCornerAnglesRad,
  };
}

/**
 * 3. 純 TS Double-Reflection RMF（Wang et al. 2008）計算引擎 + 閉環 Holonomy 均勻補償
 */