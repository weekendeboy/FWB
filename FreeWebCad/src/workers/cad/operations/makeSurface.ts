/**
 * OpenCASCADE 3D 自由曲面建模核心 (Surface Modeling Operations Engine)
 * File: FreeWebCad/src/workers/cad/operations/makeSurface.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 封裝五大曲面建立特徵：
 *    - makeSurfaceExtrude (SURFACE_EXTRUDE: BRepPrimAPI_MakePrism_1 on open/closed wire)
 *    - makeSurfaceRevolve (SURFACE_REVOLVE: BRepPrimAPI_MakeRevol_1 / _2 on open/closed wire)
 *    - makeSurfaceFill (SURFACE_FILL: BRepOffsetAPI_MakeFilling 邊界 C0/G1/G2 與點約束填充)
 *    - makeSurfaceGeomFill (SURFACE_GEOMFILL: GeomFill_BSplineCurves 2~4 邊 Coons/Stretch/Curved 網格曲面)
 *    - makeSurfaceOffset (SURFACE_OFFSET: 0mm 複製面 BRepBuilderAPI_Copy/Sewing 與非零法向等距偏移 BRepOffsetAPI_MakeOffsetShape_1)
 * 2. 嚴格使用 OCCTScope RAII Disposer 管理所有臨時 C++ 實例，僅最終回傳 Shape 透過 scope.untrack 保留。
 * 3. 嚴格模式，零 any。
 */

import { Vector3D } from '../../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Edge,
  Handle_Geom_BSplineCurve,
  Handle_Message_ProgressIndicator,
  Message_ProgressRange,
} from '../../../types/occ';
import { createBRepBuilder, createMakeOffsetShape, createProgressRange, createTopoDSCompound } from '../occtCompat';
import {
  FeatureNode,
  SurfaceBoundaryContinuity,
  SurfaceGeomFillStyle,
} from '../../../types/features';
import { SketchEntity, type SelectedContours } from '../../../types/sketch';
import { SketchPlaneDefinition } from '../../../utils/sketchPlaneMath';
import {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import { OCCTScope } from '../OCCTScope';
import { buildSketchPathWire } from './wireEdgeBuilder';
import { resolveContours } from './contourResolver';
import { combineShapesIntoCompound } from './makeTransform';
import { resolveRevolutionAxis } from './makeRevol';
import { orderEdgesIntoSingleSpine } from './surfaceSweep/sweepFrameAndGuideMath';

function resolveSelectedSurfaceWire(
  oc: OpenCascadeInstance,
  entities: SketchEntity[] | Record<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  internalScope: OCCTScope,
  selectedContourIds?: string[],
  selectedContours?: SelectedContours
): TopoDS_Shape {
  if (selectedContourIds !== undefined || selectedContours !== undefined) {
    const { resolvedFaces } = resolveContours(oc, entities, plane, internalScope, {
      selectedContourIds,
      selectedContours,
    });
    if (resolvedFaces.length === 0) {
      throw new Error('resolveSelectedSurfaceWire: 未解析出任何有效選取輪廓');
    }
    if (resolvedFaces.length === 1) {
      return resolvedFaces[0].outerWire;
    }
    return combineShapesIntoCompound(
      oc,
      resolvedFaces.map((rf) => rf.outerWire),
      internalScope
    );
  }
  return buildSketchPathWire(oc, entities, plane, internalScope).wire;
}

export interface MakeSurfaceExtrudeParams {
  /** 2D 草圖圖元字典（支援開放線段、圓弧、B-Spline 或封閉輪廓） */
  entities: SketchEntity[] | Record<string, SketchEntity>;
  /** 草圖平面定義 */
  plane: SketchPlaneDefinition;
  /** 主伸長深度 (mm) */
  depth: number;
  /** 方向 2 伸長深度 (mm) */
  depth2?: number;
  /** 是否雙向對稱伸長 */
  isSymmetric?: boolean;
  /** 是否反轉伸長方向 */
  isReversed?: boolean;
  /** 共用草圖選取輪廓 ID 清單 */
  selectedContourIds?: string[];
  /** 共用草圖選取輪廓元資料 */
  selectedContours?: SelectedContours;
}

export interface MakeSurfaceRevolveParams {
  /** 2D 草圖圖元字典 */
  entities: SketchEntity[] | Record<string, SketchEntity>;
  /** 草圖平面定義 */
  plane: SketchPlaneDefinition;
  /** 旋轉軸參照字串 */
  axisRef: string;
  /** 旋轉角度 (deg, 0 < angle <= 360) */
  angle: number;
  /** 是否反轉旋轉方向 */
  isReversed?: boolean;
  /** 共用草圖選取輪廓 ID 清單 */
  selectedContourIds?: string[];
  /** 共用草圖選取輪廓元資料 */
  selectedContours?: SelectedContours;
  /** 基礎實體（供解析 3D 邊線軸） */
  baseShape?: TopoDS_Shape;
  /** 所有特徵節點（供跨草圖/基準軸解析） */
  allFeatures?: FeatureNode[];
  /** 已求值草圖平面映射 */
  evaluatedSketchPlanes?: Map<string, SketchPlaneDefinition>;
  /** 已求值基準軸映射 */
  evaluatedDatumLines?: Map<string, EvaluatedDatumLinePose>;
  /** 已求值局部座標系映射 */
  evaluatedCoordSystems?: Map<string, EvaluatedCoordSystemPose>;
}

export interface SurfaceFillBoundaryInput {
  edge: TopoDS_Edge;
  continuity: SurfaceBoundaryContinuity;
  supportFace?: TopoDS_Face;
}

export interface MakeSurfaceFillParams {
  boundaries: SurfaceFillBoundaryInput[];
  passingPoints?: Vector3D[];
  guideEdges?: TopoDS_Edge[];
  degree?: number;
  nbPtsOnCur?: number;
  nbIter?: number;
}

export interface MakeSurfaceGeomFillParams {
  edges: TopoDS_Edge[];
  fillingStyle: SurfaceGeomFillStyle;
}

export interface MakeSurfaceOffsetParams {
  targetFaces: TopoDS_Face[];
  offsetDistance: number;
  isReversed?: boolean;
}

function createProgressIndicator(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): Message_ProgressRange | Handle_Message_ProgressIndicator | undefined {
  return createProgressRange(oc, scope);
}

function resolveGeomAbsOrder(
  oc: OpenCascadeInstance,
  continuity: SurfaceBoundaryContinuity
): unknown {
  if (!oc.GeomAbs_Shape) return 0;
  switch (continuity) {
    case 'G2':
      return oc.GeomAbs_Shape.GeomAbs_G2 ?? oc.GeomAbs_Shape.GeomAbs_C0;
    case 'G1':
      return oc.GeomAbs_Shape.GeomAbs_G1 ?? oc.GeomAbs_Shape.GeomAbs_C0;
    case 'C0':
    default:
      return oc.GeomAbs_Shape.GeomAbs_C0;
  }
}

function resolveFillingStyleEnum(
  oc: OpenCascadeInstance,
  style: SurfaceGeomFillStyle
): unknown {
  const enumObj = oc.GeomFill_FillingStyle;
  if (!enumObj) return 1;
  switch (style) {
    case 'STRETCH':
      return enumObj.GeomFill_StretchStyle ?? 0;
    case 'CURVED':
      return enumObj.GeomFill_CurvedStyle ?? 2;
    case 'COONS':
    default:
      return enumObj.GeomFill_CoonsStyle ?? 1;
  }
}

function sampleEdgeEndpointsAndPoints(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  numSamples: number,
  scope: OCCTScope
): Vector3D[] {
  const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u1 = adaptor.FirstParameter();
  const u2 = adaptor.LastParameter();
  const pts: Vector3D[] = [];
  const count = Math.max(2, numSamples);
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    const u = u1 + (u2 - u1) * t;
    const pnt = scope.track(adaptor.Value(u));
    pts.push({ x: pnt.X(), y: pnt.Y(), z: pnt.Z() });
  }
  return pts;
}

function dist3D(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function pointsToBSplineHandle(
  oc: OpenCascadeInstance,
  pts: Vector3D[],
  scope: OCCTScope
): Handle_Geom_BSplineCurve {
  const n = pts.length;
  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, n));
  for (let i = 0; i < n; i++) {
    const p = scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
    arr.SetValue(i + 1, p);
  }
  const c2Enum = oc.GeomAbs_Shape?.GeomAbs_C2 ?? 2;
  const builder = scope.track(new oc.GeomAPI_PointsToBSpline_2(arr, 1, 8, c2Enum, 1e-4));
  if (!builder.IsDone()) {
    throw new Error('GeomFill: 無法將邊界曲線轉換為 B-Spline 曲線');
  }
  const curveHandle = builder.Curve();
  scope.track(curveHandle as unknown as { delete(): void });
  return curveHandle as unknown as Handle_Geom_BSplineCurve;
}

/**
 * 1. 開放/封閉輪廓拉伸曲面 (SURFACE_EXTRUDE)
 */
export function makeSurfaceExtrude(
  oc: OpenCascadeInstance,
  params: MakeSurfaceExtrudeParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    entities,
    plane,
    depth,
    depth2 = 0,
    isSymmetric = false,
    isReversed = false,
    selectedContourIds,
    selectedContours,
  } = params;
  const effDepth = Math.abs(depth);
  if (effDepth <= 1e-6) {
    throw new Error(`makeSurfaceExtrude: 拉伸深度無效 (${depth})，必須大於 0`);
  }

  const internalScope = new OCCTScope();
  try {
    const wire = resolveSelectedSurfaceWire(
      oc,
      entities,
      plane,
      internalScope,
      selectedContourIds,
      selectedContours
    );

    const nLen = Math.hypot(plane.normal.x, plane.normal.y, plane.normal.z);
    const nx = nLen > 1e-12 ? plane.normal.x / nLen : 0;
    const ny = nLen > 1e-12 ? plane.normal.y / nLen : 0;
    const nz = nLen > 1e-12 ? plane.normal.z / nLen : 1;
    const sign = isReversed ? -1 : 1;
    const dx = nx * sign;
    const dy = ny * sign;
    const dz = nz * sign;

    const extrudeWire = (sourceWire: TopoDS_Shape, vx: number, vy: number, vz: number): TopoDS_Shape => {
      const vec = internalScope.track(new oc.gp_Vec_4(vx, vy, vz));
      const prism = internalScope.track(new oc.BRepPrimAPI_MakePrism_1(sourceWire, vec, false, true));
      prism.Build();
      if (!prism.IsDone()) {
        throw new Error('makeSurfaceExtrude: BRepPrimAPI_MakePrism_1 拉伸曲面失敗');
      }
      const shape = prism.Shape();
      if (!shape || shape.IsNull()) {
        throw new Error('makeSurfaceExtrude: 拉伸曲面結果為空');
      }
      return shape;
    };

    let resultShape: TopoDS_Shape;
    if (isSymmetric) {
      const half = effDepth / 2;
      const trsf = internalScope.track(new oc.gp_Trsf_1());
      const shiftVec = internalScope.track(new oc.gp_Vec_4(-dx * half, -dy * half, -dz * half));
      trsf.SetTranslation_1(shiftVec);
      const mover = internalScope.track(new oc.BRepBuilderAPI_Transform_2(wire, trsf, false));
      const shiftedWire = internalScope.track(mover.Shape());
      resultShape = extrudeWire(shiftedWire, dx * effDepth, dy * effDepth, dz * effDepth);
      internalScope.track(resultShape);
    } else if (depth2 > 1e-6 && typeof oc.BRepBuilderAPI_Sewing === 'function') {
      const s1 = internalScope.track(extrudeWire(wire, dx * effDepth, dy * effDepth, dz * effDepth));
      const s2 = internalScope.track(extrudeWire(wire, -dx * depth2, -dy * depth2, -dz * depth2));
      const sewer = internalScope.track(new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false));
      sewer.Add(s1);
      sewer.Add(s2);
      const prog = createProgressIndicator(oc, internalScope);
      sewer.Perform(prog);
      resultShape = sewer.SewedShape();
      internalScope.track(resultShape);
    } else {
      resultShape = extrudeWire(wire, dx * effDepth, dy * effDepth, dz * effDepth);
      internalScope.track(resultShape);
    }

    internalScope.untrack(resultShape);
    return scope.track(resultShape);
  } finally {
    internalScope.dispose();
  }
}

/**
 * 2. 開放/封閉輪廓旋轉曲面 (SURFACE_REVOLVE)
 */
export function makeSurfaceRevolve(
  oc: OpenCascadeInstance,
  params: MakeSurfaceRevolveParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    entities,
    plane,
    axisRef,
    angle,
    isReversed = false,
    selectedContourIds,
    selectedContours,
    baseShape,
    allFeatures,
    evaluatedSketchPlanes,
    evaluatedDatumLines,
    evaluatedCoordSystems,
  } = params;

  const effAngle = Math.max(0.01, Math.min(360, Math.abs(angle)));
  const internalScope = new OCCTScope();
  try {
    const wire = resolveSelectedSurfaceWire(
      oc,
      entities,
      plane,
      internalScope,
      selectedContourIds,
      selectedContours
    );

    const entityRecord: Record<string, SketchEntity> = Array.isArray(entities)
      ? Object.fromEntries(entities.map((e) => [e.id, e]))
      : entities;

    const axis = resolveRevolutionAxis(
      oc,
      axisRef,
      plane,
      entityRecord,
      baseShape,
      internalScope,
      allFeatures,
      evaluatedSketchPlanes,
      evaluatedDatumLines,
      evaluatedCoordSystems
    );

    const aLen = Math.hypot(axis.direction.x, axis.direction.y, axis.direction.z);
    if (aLen <= 1e-9) {
      throw new Error('makeSurfaceRevolve: 旋轉軸方向向量長度不可為零');
    }
    const dirSign = isReversed ? -1 : 1;
    const pnt = internalScope.track(new oc.gp_Pnt_3(axis.origin.x, axis.origin.y, axis.origin.z));
    const dir = internalScope.track(
      new oc.gp_Dir_4(
        (axis.direction.x / aLen) * dirSign,
        (axis.direction.y / aLen) * dirSign,
        (axis.direction.z / aLen) * dirSign
      )
    );
    const ax1 = internalScope.track(new oc.gp_Ax1_2(pnt, dir));

    const isFull360 = Math.abs(effAngle - 360) <= 1e-4;
    const revol = isFull360
      ? internalScope.track(new oc.BRepPrimAPI_MakeRevol_2(wire, ax1, false))
      : internalScope.track(
          new oc.BRepPrimAPI_MakeRevol_1(wire, ax1, (effAngle * Math.PI) / 180, false)
        );
    revol.Build();
    if (!revol.IsDone()) {
      throw new Error('makeSurfaceRevolve: BRepPrimAPI_MakeRevol 旋轉曲面失敗');
    }
    const resultShape = revol.Shape();
    if (!resultShape || resultShape.IsNull()) {
      throw new Error('makeSurfaceRevolve: 旋轉曲面結果為空');
    }
    return scope.track(resultShape);
  } finally {
    internalScope.dispose();
  }
}

function tryBuildCoplanarPlanarFace(
  oc: OpenCascadeInstance,
  boundaries: SurfaceFillBoundaryInput[],
  internalScope: OCCTScope,
  targetScope: OCCTScope
): TopoDS_Shape | null {
  if (boundaries.length < 2 || typeof oc.BRepBuilderAPI_MakeFace_15 !== 'function') {
    return null;
  }
  if (boundaries.some((b) => b.continuity !== 'C0')) {
    return null;
  }

  const allPts: Vector3D[] = [];
  for (const b of boundaries) {
    if (!b.edge || b.edge.IsNull()) return null;
    allPts.push(...sampleEdgeEndpointsAndPoints(oc, b.edge, 9, internalScope));
  }
  if (allPts.length < 3) return null;

  const p0 = allPts[0];
  let p1 = p0;
  let maxD1 = 0;
  for (const pt of allPts) {
    const d = dist3D(p0, pt);
    if (d > maxD1) {
      maxD1 = d;
      p1 = pt;
    }
  }
  if (maxD1 <= 1e-6) return null;

  const v1 = { x: p1.x - p0.x, y: p1.y - p0.y, z: p1.z - p0.z };
  let bestNormal: Vector3D | null = null;
  let maxCross = 0;
  for (const pt of allPts) {
    const v2 = { x: pt.x - p0.x, y: pt.y - p0.y, z: pt.z - p0.z };
    const cr = {
      x: v1.y * v2.z - v1.z * v2.y,
      y: v1.z * v2.x - v1.x * v2.z,
      z: v1.x * v2.y - v1.y * v2.x,
    };
    const len = Math.hypot(cr.x, cr.y, cr.z);
    if (len > maxCross) {
      maxCross = len;
      bestNormal = { x: cr.x / len, y: cr.y / len, z: cr.z / len };
    }
  }
  if (!bestNormal || maxCross <= 1e-6) return null;

  for (const pt of allPts) {
    const signedDist =
      (pt.x - p0.x) * bestNormal.x +
      (pt.y - p0.y) * bestNormal.y +
      (pt.z - p0.z) * bestNormal.z;
    if (Math.abs(signedDist) > 1e-3) {
      return null;
    }
  }

  try {
    const ordered = orderEdgesIntoSingleSpine(
      oc,
      boundaries.map((b) => b.edge),
      1e-3,
      internalScope
    );
    if (!ordered.isClosed) {
      return null;
    }
    const mkFace = internalScope.track(new oc.BRepBuilderAPI_MakeFace_15(ordered.wire, true));
    if (!mkFace.IsDone()) {
      return null;
    }
    const face = mkFace.Face();
    if (!face || face.IsNull()) {
      return null;
    }
    const props = internalScope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    if (props.Mass() <= 1e-6) {
      return null;
    }
    if (typeof oc.BRepCheck_Analyzer === 'function') {
      const checker = internalScope.track(new oc.BRepCheck_Analyzer(face, true));
      if (!checker.IsValid_2()) {
        return null;
      }
    }
    return targetScope.track(face);
  } catch {
    return null;
  }
}

/**
 * 3. 邊界約束填充曲面 (SURFACE_FILL / BRepOffsetAPI_MakeFilling)
 */
export function makeSurfaceFill(
  oc: OpenCascadeInstance,
  params: MakeSurfaceFillParams,
  scope: OCCTScope
): TopoDS_Shape {
  const {
    boundaries,
    passingPoints = [],
    guideEdges = [],
    degree = 3,
    nbPtsOnCur = 15,
    nbIter = 2,
  } = params;

  if (!boundaries || boundaries.length === 0) {
    throw new Error('makeSurfaceFill: 填充曲面至少需要 1 條邊界曲線');
  }
  if (typeof oc.BRepOffsetAPI_MakeFilling !== 'function') {
    throw new Error('makeSurfaceFill: 當前 OCCT WASM 未匯出 BRepOffsetAPI_MakeFilling');
  }

  const internalScope = new OCCTScope();
  try {
    if (passingPoints.length === 0 && guideEdges.length === 0) {
      const planarFace = tryBuildCoplanarPlanarFace(oc, boundaries, internalScope, scope);
      if (planarFace) {
        return planarFace;
      }
    }
    const mkFill = internalScope.track(
      new oc.BRepOffsetAPI_MakeFilling(
        degree,
        nbPtsOnCur,
        nbIter,
        false,
        1e-4,
        1e-4,
        1e-2,
        0.1,
        8,
        9
      )
    );

    for (const b of boundaries) {
      const orderEnum = resolveGeomAbsOrder(oc, b.continuity);
      if ((b.continuity === 'G1' || b.continuity === 'G2') && b.supportFace && !b.supportFace.IsNull()) {
        mkFill.Add_2(b.edge, b.supportFace, orderEnum, true);
      } else {
        mkFill.Add_1(b.edge, resolveGeomAbsOrder(oc, 'C0'), true);
      }
    }

    for (const gEdge of guideEdges) {
      if (gEdge && !gEdge.IsNull()) {
        mkFill.Add_1(gEdge, resolveGeomAbsOrder(oc, 'C0'), false);
      }
    }

    for (const pt of passingPoints) {
      const gpPt = internalScope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
      mkFill.Add_4(gpPt);
    }

    mkFill.Build();
    if (!mkFill.IsDone()) {
      throw new Error('邊界曲線未構成連續封閉空間環或 G1 鄰面曲率衝突，無法建立填充曲面');
    }

    const shape = mkFill.Shape();
    if (!shape || shape.IsNull()) {
      throw new Error('邊界曲線未構成連續封閉空間環或 G1 鄰面曲率衝突，填充曲面結果為空');
    }
    return scope.track(shape);
  } finally {
    internalScope.dispose();
  }
}

/**
 * 4. Coons / 網格邊界曲面 (SURFACE_GEOMFILL / GeomFill_BSplineCurves)
 */
export function makeSurfaceGeomFill(
  oc: OpenCascadeInstance,
  params: MakeSurfaceGeomFillParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { edges, fillingStyle } = params;
  if (!edges || edges.length < 2 || edges.length > 4) {
    throw new Error(`makeSurfaceGeomFill: 網格曲面僅支援 2 至 4 條邊界曲線（目前提供 ${edges?.length ?? 0} 條）`);
  }
  if (typeof oc.GeomFill_BSplineCurves_1 !== 'function') {
    throw new Error('makeSurfaceGeomFill: 當前 OCCT WASM 未匯出 GeomFill_BSplineCurves_1');
  }
  if (typeof oc.BRepBuilderAPI_MakeFace_8 !== 'function') {
    throw new Error('makeSurfaceGeomFill: 當前 OCCT WASM 未匯出 BRepBuilderAPI_MakeFace_8');
  }

  const internalScope = new OCCTScope();
  try {
    const rawPointLists: Vector3D[][] = edges.map((e) =>
      sampleEdgeEndpointsAndPoints(oc, e, 25, internalScope)
    );

    // 自動校正相鄰邊曲線方向以避免 Coons 網格交叉扭轉
    if (rawPointLists.length === 2) {
      const p0 = rawPointLists[0];
      const p1 = rawPointLists[1];
      const dSame = dist3D(p0[0], p1[0]) + dist3D(p0[p0.length - 1], p1[p1.length - 1]);
      const dFlip = dist3D(p0[0], p1[p1.length - 1]) + dist3D(p0[p0.length - 1], p1[0]);
      if (dFlip < dSame) {
        p1.reverse();
      }
    } else if (rawPointLists.length >= 3) {
      // 依序將後續邊連接至前一條邊的尾端，確保邊界首尾順接
      for (let i = 1; i < rawPointLists.length; i++) {
        const prevEnd = rawPointLists[i - 1][rawPointLists[i - 1].length - 1];
        const cur = rawPointLists[i];
        const dStart = dist3D(prevEnd, cur[0]);
        const dEnd = dist3D(prevEnd, cur[cur.length - 1]);
        if (dEnd < dStart) {
          cur.reverse();
        }
      }
    }

    const bsplines: Handle_Geom_BSplineCurve[] = rawPointLists.map((pts) =>
      pointsToBSplineHandle(oc, pts, internalScope)
    );

    const styleEnum = resolveFillingStyleEnum(oc, fillingStyle);
    const gf = internalScope.track(new oc.GeomFill_BSplineCurves_1());
    if (bsplines.length === 2) {
      gf.Init_3(bsplines[0], bsplines[1], styleEnum);
    } else if (bsplines.length === 3) {
      gf.Init_2(bsplines[0], bsplines[1], bsplines[2], styleEnum);
    } else {
      gf.Init_1(bsplines[0], bsplines[1], bsplines[2], bsplines[3], styleEnum);
    }

    const surfHandle = gf.Surface();
    if (typeof surfHandle.delete === 'function') {
      internalScope.track(surfHandle as unknown as { delete(): void });
    }
    const hSurf = internalScope.track(new oc.Handle_Geom_Surface_2(surfHandle.get()));
    const mkFace = internalScope.track(new oc.BRepBuilderAPI_MakeFace_8(hSurf, 1e-6));
    if (!mkFace.IsDone()) {
      throw new Error('makeSurfaceGeomFill: 無法由網格曲面建立合法 TopoDS_Face');
    }
    const face = mkFace.Face();
    if (!face || face.IsNull()) {
      throw new Error('makeSurfaceGeomFill: 建立之曲面結果為空');
    }
    return scope.track(face);
  } finally {
    internalScope.dispose();
  }
}

/**
 * 5. 偏移 / 複製曲面 (SURFACE_OFFSET)
 * offsetDistance === 0 時為「複製曲面」(Copy / Extract Surface)
 */
export function makeSurfaceOffset(
  oc: OpenCascadeInstance,
  params: MakeSurfaceOffsetParams,
  scope: OCCTScope
): TopoDS_Shape {
  const { targetFaces, offsetDistance, isReversed = false } = params;
  if (!targetFaces || targetFaces.length === 0) {
    throw new Error('makeSurfaceOffset: 請至少選取 1 個目標表面');
  }

  const internalScope = new OCCTScope();
  try {
    let baseSurfaceShape: TopoDS_Shape;
    if (targetFaces.length === 1) {
      baseSurfaceShape = targetFaces[0];
    } else if (typeof oc.BRepBuilderAPI_Sewing === 'function') {
      const sewer = internalScope.track(new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false));
      for (const f of targetFaces) {
        sewer.Add(f);
      }
      const prog = createProgressIndicator(oc, internalScope);
      sewer.Perform(prog);
      baseSurfaceShape = sewer.SewedShape();
      internalScope.track(baseSurfaceShape);
    } else {
      const builder = internalScope.track(createBRepBuilder(oc));
      const comp = internalScope.track(createTopoDSCompound(oc));
      builder.MakeCompound(comp);
      for (const f of targetFaces) {
        builder.Add(comp, f);
      }
      baseSurfaceShape = comp;
    }

    if (Math.abs(offsetDistance) <= 1e-6) {
      if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
        const copier = internalScope.track(new oc.BRepBuilderAPI_Copy_2(baseSurfaceShape, true, false));
        const copied = copier.Shape();
        if (!copied || copied.IsNull()) {
          throw new Error('makeSurfaceOffset: 複製曲面結果為空');
        }
        return scope.track(copied);
      }
      if (typeof oc.BRepBuilderAPI_Copy_1 === 'function') {
        const copier = internalScope.track(new oc.BRepBuilderAPI_Copy_1());
        copier.Perform(baseSurfaceShape, true, false);
        const copied = copier.Shape();
        if (!copied || copied.IsNull()) {
          throw new Error('makeSurfaceOffset: 複製曲面結果為空');
        }
        return scope.track(copied);
      }
      internalScope.untrack(baseSurfaceShape);
      return scope.track(baseSurfaceShape);
    }

    const effOffset = isReversed ? -offsetDistance : offsetDistance;
    const skinMode = oc.BRepOffset_Mode?.BRepOffset_Skin ?? 0;
    const arcJoin = oc.GeomAbs_JoinType?.GeomAbs_Arc ?? 0;
    let resultShape: TopoDS_Shape | null = null;
    try {
      const offsetBuilder = internalScope.track(createMakeOffsetShape(oc));
      offsetBuilder.PerformByJoin(baseSurfaceShape, effOffset, 1e-4, skinMode, false, false, arcJoin, false);
      if (offsetBuilder.IsDone()) {
        resultShape = offsetBuilder.Shape();
      }
    } catch {
      resultShape = null;
    }

    if ((!resultShape || resultShape.IsNull()) && targetFaces.length > 1 && typeof oc.BRepBuilderAPI_Sewing === 'function') {
      try {
        const offsetParts: TopoDS_Shape[] = [];
        for (const f of targetFaces) {
          let part: TopoDS_Shape | null = null;
          try {
            const b = internalScope.track(createMakeOffsetShape(oc));
            b.PerformByJoin(f, effOffset, 1e-4, skinMode, false, false, arcJoin, false);
            if (b.IsDone()) {
              part = b.Shape();
            }
          } catch {
            part = null;
          }
          if (!part || part.IsNull()) {
            try {
              const bSimple = internalScope.track(createMakeOffsetShape(oc));
              if (typeof bSimple.PerformBySimple === 'function') {
                bSimple.PerformBySimple(f, effOffset);
                if (bSimple.IsDone()) {
                  part = bSimple.Shape();
                }
              }
            } catch {
              part = null;
            }
          }
          if (!part || part.IsNull()) {
            offsetParts.length = 0;
            break;
          }
          internalScope.track(part);
          offsetParts.push(part);
        }
        if (offsetParts.length === targetFaces.length) {
          const sewerOff = internalScope.track(new oc.BRepBuilderAPI_Sewing(5e-3, true, true, true, false));
          for (const p of offsetParts) {
            sewerOff.Add(p);
          }
          sewerOff.Perform(createProgressIndicator(oc, internalScope));
          const sewedOff = sewerOff.SewedShape();
          if (sewedOff && !sewedOff.IsNull()) {
            resultShape = sewedOff;
          }
        }
      } catch {
        resultShape = null;
      }
    }

    if (
      (!resultShape || resultShape.IsNull()) &&
      (typeof oc.BRepOffsetAPI_MakeOffsetShape === 'function' ||
        typeof oc.BRepOffsetAPI_MakeOffsetShape_1 === 'function')
    ) {
      try {
        const simpleBuilder = internalScope.track(createMakeOffsetShape(oc));
        if (typeof simpleBuilder.PerformBySimple === 'function') {
          simpleBuilder.PerformBySimple(baseSurfaceShape, effOffset);
          if (simpleBuilder.IsDone()) {
            resultShape = simpleBuilder.Shape();
          }
        }
      } catch {
        resultShape = null;
      }
    }

    if (!resultShape || resultShape.IsNull()) {
      throw new Error(`makeSurfaceOffset: 曲面法向偏移 (${effOffset} mm) 失敗，請檢查曲率半徑或偏移方向`);
    }
    return scope.track(resultShape);
  } finally {
    internalScope.dispose();
  }
}
