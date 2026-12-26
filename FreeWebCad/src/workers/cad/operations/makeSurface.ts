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
  const MakeFillingCtor = oc.BRepOffsetAPI_MakeFilling;

  const hasHigherOrderContinuity = boundaries.some(
    (b) => b.continuity === 'G1' || b.continuity === 'G2'
  );

  const runFillingPass = (
    tol2d: number,
    tol3d: number,
    maxDeg: number,
    maxSegments: number
  ): { shape: TopoDS_Shape; g0Err: number } | null => {
    const passScope = new OCCTScope();
    try {
      const mkFill = passScope.track(
        new MakeFillingCtor(
          degree,
          nbPtsOnCur,
          nbIter,
          false,
          tol2d,
          tol3d,
          1e-2,
          0.1,
          maxDeg,
          maxSegments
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
        const gpPt = passScope.track(new oc.gp_Pnt_3(pt.x, pt.y, pt.z));
        mkFill.Add_4(gpPt);
      }

      mkFill.Build();
      if (!mkFill.IsDone()) {
        return null;
      }

      const shape = mkFill.Shape();
      if (!shape || shape.IsNull()) {
        return null;
      }

      const mkFillAny = mkFill as unknown as { G0Error?: () => number };
      let g0Err: number | null =
        typeof mkFillAny.G0Error === 'function' ? mkFillAny.G0Error() : null;

      // When G0Error() is not bound in Embind WASM, measure real geometric deviation
      // against passingPoints and sampled boundary midpoints/quarters so looser
      // compact fills never slip through and cause downstream fillet tolerance blow-up.
      if (g0Err === null) {
        let maxDev = 0;
        if (typeof oc.BRep_Tool?.Tolerance_2 === 'function') {
          const eExp = passScope.track(
            new oc.TopExp_Explorer_2(
              shape,
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (eExp.More()) {
            const e = passScope.track(oc.TopoDS.Edge_1(passScope.track(eExp.Current())));
            const et = oc.BRep_Tool.Tolerance_2(e);
            if (Number.isFinite(et) && et > maxDev) maxDev = et;
            eExp.Next();
          }
        }
        const DistShapeCtor = oc.BRepExtrema_DistShapeShape_2;
        const MakeVertexCtor = oc.BRepBuilderAPI_MakeVertex;
        const extFlag = oc.Extrema_ExtFlag;
        const extAlgo = oc.Extrema_ExtAlgo;
        if (
          typeof DistShapeCtor === 'function' &&
          typeof MakeVertexCtor === 'function' &&
          extFlag &&
          extAlgo
        ) {
          const checkPt = (x: number, y: number, z: number): boolean => {
            const dScope = new OCCTScope();
            try {
              const pnt = dScope.track(new oc.gp_Pnt_3(x, y, z));
              const vtx = dScope.track(dScope.track(new MakeVertexCtor(pnt)).Vertex());
              const dss = dScope.track(
                new DistShapeCtor(
                  vtx,
                  shape,
                  extFlag.Extrema_ExtFlag_MIN,
                  extAlgo.Extrema_ExtAlgo_Grad
                )
              );
              if (!dss.IsDone()) return false;
              const d = dss.Value();
              if (Number.isFinite(d) && d > maxDev) maxDev = d;
              return true;
            } finally {
              dScope.dispose();
            }
          };
          for (const pt of passingPoints) {
            if (!checkPt(pt.x, pt.y, pt.z)) {
              maxDev = Infinity;
              break;
            }
          }
          if (Number.isFinite(maxDev) && typeof oc.BRepAdaptor_Curve_2 === 'function') {
            for (const b of boundaries) {
              if (!b.edge || b.edge.IsNull()) continue;
              const cScope = new OCCTScope();
              try {
                const ac = cScope.track(new oc.BRepAdaptor_Curve_2(b.edge));
                const ef = ac.FirstParameter();
                const el = ac.LastParameter();
                if (Number.isFinite(ef) && Number.isFinite(el) && el - ef > 1e-9) {
                  for (const frac of [0.25, 0.5, 0.75]) {
                    const p = cScope.track(ac.Value(ef + (el - ef) * frac));
                    if (!checkPt(p.X(), p.Y(), p.Z())) {
                      maxDev = Infinity;
                      break;
                    }
                  }
                }
              } finally {
                cScope.dispose();
              }
              if (!Number.isFinite(maxDev)) break;
            }
          }
        }
        g0Err = maxDev;
      }

      return { shape, g0Err };
    } catch {
      return null;
    } finally {
      passScope.dispose();
    }
  };

  const internalScope = new OCCTScope();
  try {
    if (passingPoints.length === 0 && guideEdges.length === 0) {
      const planarFace = tryBuildCoplanarPlanarFace(oc, boundaries, internalScope, scope);
      if (planarFace) {
        return planarFace;
      }
    }

    // Prefer compact deg-4/6-segment BSpline approximation first (matching SolidWorks face topology
    // and avoiding downstream deg-8x8 37x37-pole explosion after ExtendFace/OffsetSurface).
    // Only accept when real G0/edge deviation <= 0.005 mm; otherwise fall back to high-order (8, 9).
    const compactMaxDeg = hasHigherOrderContinuity ? 5 : Math.max(4, Math.min(5, degree));
    const compact = runFillingPass(1e-4, 1e-4, compactMaxDeg, 6);
    if (compact && Number.isFinite(compact.g0Err) && compact.g0Err <= 0.005) {
      return scope.track(compact.shape);
    }
    if (compact) {
      internalScope.track(compact.shape);
    }

    const legacy = runFillingPass(1e-4, 1e-4, 8, 9);
    if (!legacy) {
      throw new Error('邊界曲線未構成連續封閉空間環或 G1 鄰面曲率衝突，無法建立填充曲面');
    }
    return scope.track(legacy.shape);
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

function computeFaceNormalAtMidUV(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): [number, number, number] | null {
  try {
    const ad = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (
      typeof ad.FirstUParameter !== 'function' ||
      typeof ad.LastUParameter !== 'function' ||
      typeof ad.FirstVParameter !== 'function' ||
      typeof ad.LastVParameter !== 'function'
    ) {
      return null;
    }
    const uMid = (ad.FirstUParameter() + ad.LastUParameter()) * 0.5;
    const vMid = (ad.FirstVParameter() + ad.LastVParameter()) * 0.5;
    if (typeof oc.BRepGProp_Face_2 === 'function') {
      const pf = scope.track(new oc.BRepGProp_Face_2(face, false));
      const pnt = scope.track(new oc.gp_Pnt_1());
      const nor = scope.track(new oc.gp_Vec_1());
      pf.Normal(uMid, vMid, pnt, nor);
      const len = Math.hypot(nor.X(), nor.Y(), nor.Z());
      if (Number.isFinite(len) && len > 1e-9) {
        return [nor.X() / len, nor.Y() / len, nor.Z() / len];
      }
    }
    if (typeof ad.D1 === 'function') {
      const pnt = scope.track(new oc.gp_Pnt_1());
      const d1u = scope.track(new oc.gp_Vec_1());
      const d1v = scope.track(new oc.gp_Vec_1());
      ad.D1(uMid, vMid, pnt, d1u, d1v);
      const cx = d1u.Y() * d1v.Z() - d1u.Z() * d1v.Y();
      const cy = d1u.Z() * d1v.X() - d1u.X() * d1v.Z();
      const cz = d1u.X() * d1v.Y() - d1u.Y() * d1v.X();
      const len = Math.hypot(cx, cy, cz);
      if (Number.isFinite(len) && len > 1e-9) {
        const orientRaw = face.Orientation_1?.() as unknown;
        const orientVal =
          typeof orientRaw === 'number'
            ? orientRaw
            : typeof orientRaw === 'object' && orientRaw !== null && 'value' in orientRaw
              ? (orientRaw as { value: number }).value
              : 0;
        const revRaw = oc.TopAbs_Orientation?.TopAbs_REVERSED as unknown;
        const revVal =
          typeof revRaw === 'number'
            ? revRaw
            : typeof revRaw === 'object' && revRaw !== null && 'value' in revRaw
              ? (revRaw as { value: number }).value
              : 1;
        const sign = orientVal === revVal ? -1 : 1;
        return [(cx * sign) / len, (cy * sign) / len, (cz * sign) / len];
      }
    }
  } catch {
    return null;
  }
  return null;
}

export function buildUniformClampedCubicKnots(nPoles: number): {
  distinct: number[];
  mults: number[];
  full: number[];
} {
  const m = nPoles - 3;
  const distinct: number[] = [];
  const mults: number[] = [];
  for (let k = 0; k <= m; k++) {
    distinct.push(k / m);
    mults.push(k === 0 || k === m ? 4 : 1);
  }
  const full: number[] = [];
  for (let i = 0; i < distinct.length; i++) {
    for (let r = 0; r < mults[i]; r++) {
      full.push(distinct[i]);
    }
  }
  return { distinct, mults, full };
}

function evalUniformCubicBasis(nPoles: number, fullKnots: number[], t: number): number[] {
  const p = 3;
  const N = new Array<number>(nPoles).fill(0);
  if (t <= fullKnots[0]) {
    N[0] = 1;
    return N;
  }
  if (t >= fullKnots[nPoles]) {
    N[nPoles - 1] = 1;
    return N;
  }
  let span = p;
  for (let i = p; i < nPoles; i++) {
    if (t >= fullKnots[i] && t < fullKnots[i + 1]) {
      span = i;
      break;
    }
  }
  const left = [0, 0, 0, 0];
  const right = [0, 0, 0, 0];
  const basis = [1, 0, 0, 0];
  for (let j = 1; j <= p; j++) {
    left[j] = t - fullKnots[span + 1 - j];
    right[j] = fullKnots[span + j] - t;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom > 1e-15 ? basis[r] / denom : 0;
      basis[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    basis[j] = saved;
  }
  for (let j = 0; j <= p; j++) {
    N[span - p + j] = basis[j];
  }
  return N;
}

function solveSmallLinearSystem(A: number[][], b: number[][]): number[][] | null {
  const n = A.length;
  const cols = b[0].length;
  const M = A.map((row, i) => [...row, ...b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxAbs = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivot = r;
      }
    }
    if (maxAbs < 1e-12) return null;
    if (pivot !== col) {
      const tmp = M[col];
      M[col] = M[pivot];
      M[pivot] = tmp;
    }
    const diag = M[col][col];
    for (let j = col; j < n + cols; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j < n + cols; j++) {
        M[r][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row.slice(n));
}

/**
 * Pure-JS endpoint-pinned least-squares fit of 3D sample points onto a clamped
 * uniform cubic B-spline curve with `nPoles` control points (>= 4).
 */
export function fitUniformCubicBSplinePoles(
  pts: ReadonlyArray<readonly [number, number, number]>,
  nPoles: number
): Array<[number, number, number]> | null {
  if (nPoles < 4 || pts.length < nPoles) return null;
  const S = pts.length;
  const { full } = buildUniformClampedCubicKnots(nPoles);
  const interior = nPoles - 2;
  const ATA: number[][] = Array.from({ length: interior }, () =>
    new Array<number>(interior).fill(0)
  );
  const ATb: number[][] = Array.from({ length: interior }, () => [0, 0, 0]);
  const p0 = pts[0];
  const pLast = pts[S - 1];
  for (let k = 0; k < S; k++) {
    const t = k / (S - 1);
    const N = evalUniformCubicBasis(nPoles, full, t);
    const rx = pts[k][0] - N[0] * p0[0] - N[nPoles - 1] * pLast[0];
    const ry = pts[k][1] - N[0] * p0[1] - N[nPoles - 1] * pLast[1];
    const rz = pts[k][2] - N[0] * p0[2] - N[nPoles - 1] * pLast[2];
    for (let i = 0; i < interior; i++) {
      const ni = N[i + 1];
      ATb[i][0] += ni * rx;
      ATb[i][1] += ni * ry;
      ATb[i][2] += ni * rz;
      for (let j = 0; j < interior; j++) {
        ATA[i][j] += ni * N[j + 1];
      }
    }
  }
  const sol = solveSmallLinearSystem(ATA, ATb);
  if (!sol) return null;
  const out: Array<[number, number, number]> = [[p0[0], p0[1], p0[2]]];
  for (let i = 0; i < interior; i++) {
    out.push([sol[i][0], sol[i][1], sol[i][2]]);
  }
  out.push([pLast[0], pLast[1], pLast[2]]);
  return out;
}

export interface UniformCubicRefitOptions {
  /** Candidate grid sizes to try in ascending order (default: [8, 12]) */
  gridSizes?: number[];
  /** Maximum allowed relative surface area error (default: 0.015 = 1.5%) */
  maxAreaErrRatio?: number;
  /** Maximum allowed edge/vertex sample deviation in mm (default: 0.015) */
  maxEdgeDist?: number;
}

/**
 * Refits a single untrimmed non-closed TopoDS_Face (e.g. Geom_OffsetSurface or
 * high-pole BSplineSurface after ExtendFace) into a compact uniform-knot cubic
 * (deg 3x3) BSpline face via shared clamped knot vectors and BRepOffsetAPI_ThruSections.
 * Because all section rows share the exact same knot vector, ThruSections produces zero
 * knot-union blow-up (e.g. 8x8 = 64 poles instead of 121x13 = 1,573 poles).
 */
export function tryRefitFaceToUniformCubicBSpline(
  oc: OpenCascadeInstance,
  origFace: TopoDS_Face,
  scope: OCCTScope,
  options?: UniformCubicRefitOptions
): TopoDS_Face | null {
  const ocAny = oc as unknown as {
    BRepOffsetAPI_ThruSections?: new (
      isSolid: boolean,
      ruled: boolean,
      pres3d: number
    ) => {
      AddWire: (w: TopoDS_Shape) => void;
      SetMaxDegree?: (deg: number) => void;
      Build: () => void;
      IsDone: () => boolean;
      Shape: () => TopoDS_Shape;
      delete: () => void;
    };
    Geom_BSplineCurve_1?: new (
      poles: unknown,
      knots: unknown,
      mults: unknown,
      degree: number,
      periodic: boolean
    ) => unknown;
    Handle_Geom_Curve_2?: new (c: unknown) => { delete: () => void };
    BRepBuilderAPI_MakeEdge_24?: new (c: unknown) => {
      IsDone: () => boolean;
      Edge: () => TopoDS_Shape;
      delete: () => void;
    };
    BRepBuilderAPI_MakeWire_2?: new (e: TopoDS_Shape) => {
      IsDone: () => boolean;
      Wire: () => TopoDS_Shape;
      delete: () => void;
    };
    TColgp_Array1OfPnt_2?: new (lower: number, upper: number) => {
      SetValue: (idx: number, p: unknown) => void;
      delete: () => void;
    };
    TColStd_Array1OfReal_2?: new (lower: number, upper: number) => {
      SetValue: (idx: number, val: number) => void;
      delete: () => void;
    };
    TColStd_Array1OfInteger_2?: new (lower: number, upper: number) => {
      SetValue: (idx: number, val: number) => void;
      delete: () => void;
    };
  };

  if (
    typeof ocAny.BRepOffsetAPI_ThruSections !== 'function' ||
    typeof ocAny.Geom_BSplineCurve_1 !== 'function' ||
    typeof ocAny.Handle_Geom_Curve_2 !== 'function' ||
    typeof ocAny.BRepBuilderAPI_MakeEdge_24 !== 'function' ||
    typeof ocAny.BRepBuilderAPI_MakeWire_2 !== 'function' ||
    typeof ocAny.TColgp_Array1OfPnt_2 !== 'function' ||
    typeof ocAny.TColStd_Array1OfReal_2 !== 'function' ||
    typeof ocAny.TColStd_Array1OfInteger_2 !== 'function' ||
    typeof oc.BRepAdaptor_Surface_2 !== 'function' ||
    typeof oc.TopExp_Explorer_2 !== 'function'
  ) {
    return null;
  }

  const gridSizes = options?.gridSizes ?? [8, 12];
  const maxAreaErrRatio = options?.maxAreaErrRatio ?? 0.015;
  const maxEdgeDist = options?.maxEdgeDist ?? 0.015;

  const metaScope = new OCCTScope();
  try {
    // Require single wire (no inner holes)
    const wireExp = metaScope.track(
      new oc.TopExp_Explorer_2(
        origFace,
        oc.TopAbs_ShapeEnum.TopAbs_WIRE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    let wireCount = 0;
    while (wireExp.More()) {
      wireCount++;
      if (wireCount > 1) return null;
      wireExp.Next();
    }
    if (wireCount !== 1) return null;

    const ad = metaScope.track(new oc.BRepAdaptor_Surface_2(origFace, true));
    const adFull = metaScope.track(new oc.BRepAdaptor_Surface_2(origFace, false));
    if (
      typeof ad.FirstUParameter !== 'function' ||
      typeof ad.LastUParameter !== 'function' ||
      typeof ad.FirstVParameter !== 'function' ||
      typeof ad.LastVParameter !== 'function' ||
      typeof adFull.Value !== 'function'
    ) {
      return null;
    }

    const adFullClosed = adFull as unknown as {
      IsUClosed?: () => boolean;
      IsVClosed?: () => boolean;
    };
    if (adFullClosed.IsUClosed?.() || adFullClosed.IsVClosed?.()) {
      return null;
    }

    const u1 = ad.FirstUParameter();
    const u2 = ad.LastUParameter();
    const v1 = ad.FirstVParameter();
    const v2 = ad.LastVParameter();
    if (
      !Number.isFinite(u1) ||
      !Number.isFinite(u2) ||
      !Number.isFinite(v1) ||
      !Number.isFinite(v2) ||
      u2 - u1 <= 1e-9 ||
      v2 - v1 <= 1e-9
    ) {
      return null;
    }

    let origArea = 0;
    if (
      typeof oc.BRepGProp?.SurfaceProperties_1 === 'function' &&
      typeof oc.GProp_GProps_1 === 'function'
    ) {
      const origProps = metaScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(origFace, origProps, false, false);
      origArea = Math.abs(origProps.Mass());
      if (!Number.isFinite(origArea) || origArea <= 1e-6) return null;
    }

    const origNorm = computeFaceNormalAtMidUV(oc, origFace, metaScope);

    // Pre-sample edge points once for parameterization-independent deviation guards
    const edgeSamplePts: Array<[number, number, number]> = [];
    if (typeof oc.BRepAdaptor_Curve_2 === 'function') {
      const eExp = metaScope.track(
        new oc.TopExp_Explorer_2(
          origFace,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (eExp.More()) {
        const e = metaScope.track(oc.TopoDS.Edge_1(metaScope.track(eExp.Current())));
        const isDegen =
          typeof oc.BRep_Tool?.Degenerated === 'function' ? oc.BRep_Tool.Degenerated(e) : false;
        if (!isDegen) {
          const ac = metaScope.track(new oc.BRepAdaptor_Curve_2(e));
          const ef = ac.FirstParameter();
          const el = ac.LastParameter();
          if (Number.isFinite(ef) && Number.isFinite(el) && el - ef > 1e-9) {
            for (const frac of [0.0, 0.25, 0.5, 0.75, 1.0]) {
              const p = metaScope.track(ac.Value(ef + (el - ef) * frac));
              edgeSamplePts.push([p.X(), p.Y(), p.Z()]);
            }
          }
        }
        eExp.Next();
      }
    }

    for (const n of gridSizes) {
      if (n < 4) continue;
      const localScope = new OCCTScope();
      try {
        const { distinct, mults } = buildUniformClampedCubicKnots(n);
        const knotsArr = localScope.track(new ocAny.TColStd_Array1OfReal_2(1, distinct.length));
        const multsArr = localScope.track(new ocAny.TColStd_Array1OfInteger_2(1, mults.length));
        for (let i = 0; i < distinct.length; i++) {
          knotsArr.SetValue(i + 1, distinct[i]);
          multsArr.SetValue(i + 1, mults[i]);
        }

        const nSamples = Math.max(17, n * 2 + 1);
        const thru = localScope.track(new ocAny.BRepOffsetAPI_ThruSections(false, false, 1e-4));
        thru.SetMaxDegree?.(3);

        let rowOk = true;
        for (let iv = 0; iv < n; iv++) {
          const v = v1 + ((v2 - v1) * iv) / (n - 1);
          const pts: Array<[number, number, number]> = [];
          for (let iu = 0; iu < nSamples; iu++) {
            const u = u1 + ((u2 - u1) * iu) / (nSamples - 1);
            const p = localScope.track(adFull.Value(u, v));
            pts.push([p.X(), p.Y(), p.Z()]);
          }
          const poles = fitUniformCubicBSplinePoles(pts, n);
          if (!poles) {
            rowOk = false;
            break;
          }
          const polesArr = localScope.track(new ocAny.TColgp_Array1OfPnt_2(1, n));
          for (let i = 0; i < n; i++) {
            polesArr.SetValue(
              i + 1,
              localScope.track(new oc.gp_Pnt_3(poles[i][0], poles[i][1], poles[i][2]))
            );
          }
          // CRITICAL: Handle_Geom_Curve_2 takes ownership of the raw Geom_BSplineCurve pointer;
          // do NOT track rawCurve in OCCTScope to avoid double-free.
          const rawCurve = new ocAny.Geom_BSplineCurve_1(polesArr, knotsArr, multsArr, 3, false);
          const hCurve = localScope.track(new ocAny.Handle_Geom_Curve_2(rawCurve));
          const me = localScope.track(new ocAny.BRepBuilderAPI_MakeEdge_24(hCurve));
          if (!me.IsDone()) {
            rowOk = false;
            break;
          }
          const edge = localScope.track(me.Edge());
          const mw = localScope.track(new ocAny.BRepBuilderAPI_MakeWire_2(edge));
          if (!mw.IsDone()) {
            rowOk = false;
            break;
          }
          thru.AddWire(localScope.track(mw.Wire()));
        }
        if (!rowOk) continue;

        thru.Build();
        if (!thru.IsDone()) continue;
        const loftShape = localScope.track(thru.Shape());
        if (!loftShape || loftShape.IsNull()) continue;

        const nfExp = localScope.track(
          new oc.TopExp_Explorer_2(
            loftShape,
            oc.TopAbs_ShapeEnum.TopAbs_FACE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        if (!nfExp.More()) continue;
        const newFaceRaw = localScope.track(nfExp.Current());
        let newFace = localScope.track(oc.TopoDS.Face_1(newFaceRaw));
        if (!newFace || newFace.IsNull()) continue;

        // Area guard: rejects trimmed faces whose UV bounds exceed the actual face area
        if (origArea > 1e-6) {
          const newProps = localScope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.SurfaceProperties_1(newFace, newProps, false, false);
          const newArea = Math.abs(newProps.Mass());
          if (
            !Number.isFinite(newArea) ||
            Math.abs(newArea - origArea) / origArea > maxAreaErrRatio
          ) {
            continue;
          }
        }

        // Align face normal orientation with original face
        const newNorm = computeFaceNormalAtMidUV(oc, newFace, localScope);
        if (origNorm && newNorm) {
          const dot =
            origNorm[0] * newNorm[0] + origNorm[1] * newNorm[1] + origNorm[2] * newNorm[2];
          if (dot < 0 && typeof newFace.Reversed === 'function') {
            newFace = localScope.track(oc.TopoDS.Face_1(localScope.track(newFace.Reversed())));
          }
        }

        // Parameterization-independent deviation guard at sampled original edge points
        if (
          edgeSamplePts.length > 0 &&
          typeof oc.BRepExtrema_DistShapeShape_2 === 'function' &&
          typeof oc.BRepBuilderAPI_MakeVertex === 'function' &&
          oc.Extrema_ExtFlag &&
          oc.Extrema_ExtAlgo
        ) {
          let withinTol = true;
          for (const [ex, ey, ez] of edgeSamplePts) {
            const dScope = new OCCTScope();
            try {
              const pt = dScope.track(new oc.gp_Pnt_3(ex, ey, ez));
              const vtx = dScope.track(dScope.track(new oc.BRepBuilderAPI_MakeVertex(pt)).Vertex());
              const dss = dScope.track(
                new oc.BRepExtrema_DistShapeShape_2(
                  vtx,
                  newFace,
                  oc.Extrema_ExtFlag.Extrema_ExtFlag_MIN,
                  oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
                )
              );
              if (!dss.IsDone() || dss.Value() > maxEdgeDist) {
                withinTol = false;
                break;
              }
            } finally {
              dScope.dispose();
            }
          }
          if (!withinTol) continue;
        }

        if (typeof oc.BRepCheck_Analyzer === 'function') {
          const chk = localScope.track(new oc.BRepCheck_Analyzer(newFace, true));
          if (!chk.IsValid_1(newFace)) continue;
        }

        localScope.untrack(newFace);
        return scope.track(newFace);
      } catch {
        continue;
      } finally {
        localScope.dispose();
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    metaScope.dispose();
  }
}

/**
 * Solves exact periodic uniform cubic B-spline control points P[0..n-1] such that
 * (1/6) P[(i-1) mod n] + (2/3) P[i] + (1/6) P[(i+1) mod n] = Q[i] for all i.
 * Uses exact Sherman-Morrison cyclic tridiagonal factorization (strictly diagonally dominant).
 */
function solvePeriodicUniformCubicBSplinePoles(
  pts: ReadonlyArray<Vector3D>
): Vector3D[] | null {
  const n = pts.length;
  if (n < 4) return null;

  const solveTri = (rhs: readonly number[]): number[] | null => {
    const cp = new Array<number>(n).fill(0);
    const dp = new Array<number>(n).fill(0);
    const b0 = 0.5; // 2/3 - 1/6
    cp[0] = (1 / 6) / b0;
    dp[0] = rhs[0] / b0;
    for (let i = 1; i < n; i++) {
      const bi = i === n - 1 ? 0.5 : 2 / 3;
      const denom = bi - (1 / 6) * cp[i - 1];
      if (!Number.isFinite(denom) || Math.abs(denom) < 1e-14) return null;
      cp[i] = i < n - 1 ? (1 / 6) / denom : 0;
      dp[i] = (rhs[i] - (1 / 6) * dp[i - 1]) / denom;
    }
    const x = new Array<number>(n).fill(0);
    x[n - 1] = dp[n - 1];
    for (let i = n - 2; i >= 0; i--) {
      x[i] = dp[i] - cp[i] * x[i + 1];
    }
    return x;
  };

  const u = new Array<number>(n).fill(0);
  u[0] = 1 / 6;
  u[n - 1] = 1 / 6;
  const z = solveTri(u);
  if (!z) return null;
  const smDenom = 1 + z[0] + z[n - 1];
  if (!Number.isFinite(smDenom) || Math.abs(smDenom) < 1e-14) return null;

  const rx = solveTri(pts.map((p) => p.x));
  const ry = solveTri(pts.map((p) => p.y));
  const rz = solveTri(pts.map((p) => p.z));
  if (!rx || !ry || !rz) return null;

  const fx = (rx[0] + rx[n - 1]) / smDenom;
  const fy = (ry[0] + ry[n - 1]) / smDenom;
  const fz = (rz[0] + rz[n - 1]) / smDenom;

  const poles: Vector3D[] = new Array<Vector3D>(n);
  for (let i = 0; i < n; i++) {
    poles[i] = {
      x: rx[i] - fx * z[i],
      y: ry[i] - fy * z[i],
      z: rz[i] - fz * z[i],
    };
  }
  return poles;
}

/**
 * Refits a single untrimmed Geom_OffsetSurface face that is geometrically closed in U
 * (e.g. offset of a closed-profile multi-section loft) into a smooth C2 U-periodic
 * Geom_BSplineSurface via exact periodic cubic B-spline rings + BRepOffsetAPI_ThruSections.
 */
function tryRefitClosedUFaceToC2BSpline(
  oc: OpenCascadeInstance,
  origFace: TopoDS_Face,
  scope: OCCTScope,
  options?: {
    maxAreaErrRatio?: number;
    maxEdgeDist?: number;
    maxInteriorDist?: number;
  }
): TopoDS_Face | null {
  if (
    typeof oc.BRepOffsetAPI_ThruSections !== 'function' ||
    typeof oc.BRepAdaptor_Surface_2 !== 'function' ||
    typeof oc.TopExp_Explorer_2 !== 'function' ||
    typeof oc.gp_Pnt_3 !== 'function' ||
    typeof oc.TColgp_Array1OfPnt_2 !== 'function' ||
    typeof oc.TColStd_Array1OfReal_2 !== 'function' ||
    typeof oc.TColStd_Array1OfInteger_2 !== 'function' ||
    typeof oc.Geom_BSplineCurve_1 !== 'function' ||
    typeof oc.Handle_Geom_Curve_2 !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeEdge_24 !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeWire_1 !== 'function'
  ) {
    return null;
  }

  const maxAreaErrRatio = options?.maxAreaErrRatio ?? 0.015;
  const maxEdgeDist = options?.maxEdgeDist ?? 0.015;
  const maxInteriorDist = options?.maxInteriorDist ?? 0.02;

  const metaScope = new OCCTScope();
  try {
    // Require single wire (no inner holes)
    const wireExp = metaScope.track(
      new oc.TopExp_Explorer_2(
        origFace,
        oc.TopAbs_ShapeEnum.TopAbs_WIRE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    let wireCount = 0;
    while (wireExp.More()) {
      wireCount++;
      if (wireCount > 1) return null;
      wireExp.Next();
    }
    if (wireCount !== 1) return null;

    const ad = metaScope.track(new oc.BRepAdaptor_Surface_2(origFace, true));
    const adFull = metaScope.track(new oc.BRepAdaptor_Surface_2(origFace, false));
    if (
      typeof ad.FirstUParameter !== 'function' ||
      typeof ad.LastUParameter !== 'function' ||
      typeof ad.FirstVParameter !== 'function' ||
      typeof ad.LastVParameter !== 'function' ||
      typeof adFull.Value !== 'function'
    ) {
      return null;
    }

    const u1 = ad.FirstUParameter();
    const u2 = ad.LastUParameter();
    const v1 = ad.FirstVParameter();
    const v2 = ad.LastVParameter();
    if (
      !Number.isFinite(u1) ||
      !Number.isFinite(u2) ||
      !Number.isFinite(v1) ||
      !Number.isFinite(v2) ||
      u2 - u1 <= 1e-9 ||
      v2 - v1 <= 1e-9
    ) {
      return null;
    }

    // Verify geometrically closed in U and open in V
    for (const vf of [0.0, 0.25, 0.5, 0.75, 1.0]) {
      const v = v1 + (v2 - v1) * vf;
      const pStart = metaScope.track(adFull.Value(u1, v));
      const pEnd = metaScope.track(adFull.Value(u2, v));
      const seamGap = Math.hypot(
        pStart.X() - pEnd.X(),
        pStart.Y() - pEnd.Y(),
        pStart.Z() - pEnd.Z()
      );
      if (!Number.isFinite(seamGap) || seamGap > 1e-3) {
        return null;
      }
    }
    const uMid = (u1 + u2) * 0.5;
    const pV1 = metaScope.track(adFull.Value(uMid, v1));
    const pV2 = metaScope.track(adFull.Value(uMid, v2));
    const vSpan = Math.hypot(pV1.X() - pV2.X(), pV1.Y() - pV2.Y(), pV1.Z() - pV2.Z());
    if (!Number.isFinite(vSpan) || vSpan <= 1e-2) {
      return null;
    }

    let origArea = 0;
    if (
      typeof oc.BRepGProp?.SurfaceProperties_1 === 'function' &&
      typeof oc.GProp_GProps_1 === 'function'
    ) {
      const origProps = metaScope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(origFace, origProps, false, false);
      origArea = Math.abs(origProps.Mass());
      if (!Number.isFinite(origArea) || origArea <= 1e-6) return null;
    }

    const origNorm = computeFaceNormalAtMidUV(oc, origFace, metaScope);

    const edgeSamplePts: Array<[number, number, number]> = [];
    if (typeof oc.BRepAdaptor_Curve_2 === 'function') {
      const eExp = metaScope.track(
        new oc.TopExp_Explorer_2(
          origFace,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (eExp.More()) {
        const e = metaScope.track(oc.TopoDS.Edge_1(metaScope.track(eExp.Current())));
        const isDegen =
          typeof oc.BRep_Tool?.Degenerated === 'function' ? oc.BRep_Tool.Degenerated(e) : false;
        if (!isDegen) {
          const ac = metaScope.track(new oc.BRepAdaptor_Curve_2(e));
          const ef = ac.FirstParameter();
          const el = ac.LastParameter();
          if (Number.isFinite(ef) && Number.isFinite(el) && el - ef > 1e-9) {
            for (const frac of [0.0, 0.25, 0.5, 0.75, 1.0]) {
              const p = metaScope.track(ac.Value(ef + (el - ef) * frac));
              edgeSamplePts.push([p.X(), p.Y(), p.Z()]);
            }
          }
        }
        eExp.Next();
      }
    }

    const interiorSamplePts: Array<[number, number, number]> = [];
    for (const vf of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const v = v1 + (v2 - v1) * vf;
      for (const uf of [0.1, 0.3, 0.5, 0.7, 0.9]) {
        const u = u1 + (u2 - u1) * uf;
        const p = metaScope.track(adFull.Value(u, v));
        interiorSamplePts.push([p.X(), p.Y(), p.Z()]);
      }
    }

    const configs: ReadonlyArray<{ nu: number; nv: number; maxDegree: number }> = [
      { nu: 36, nv: 36, maxDegree: 5 },
      { nu: 44, nv: 44, maxDegree: 5 },
    ];

    const checkPointCloudWithinTol = (
      pts: ReadonlyArray<[number, number, number]>,
      face: TopoDS_Face,
      tol: number
    ): boolean => {
      const DistCtor = oc.BRepExtrema_DistShapeShape_2;
      const MakeVertexCtor = oc.BRepBuilderAPI_MakeVertex;
      const extFlag = oc.Extrema_ExtFlag;
      const extAlgo = oc.Extrema_ExtAlgo;
      if (
        typeof DistCtor !== 'function' ||
        typeof MakeVertexCtor !== 'function' ||
        !extFlag ||
        !extAlgo ||
        pts.length === 0
      ) {
        return true;
      }
      for (const [px, py, pz] of pts) {
        const dScope = new OCCTScope();
        try {
          const pt = dScope.track(new oc.gp_Pnt_3(px, py, pz));
          const vtx = dScope.track(dScope.track(new MakeVertexCtor(pt)).Vertex());
          const dss = dScope.track(
            new DistCtor(vtx, face, extFlag.Extrema_ExtFlag_MIN, extAlgo.Extrema_ExtAlgo_Grad)
          );
          if (!dss.IsDone() || dss.Value() > tol) {
            return false;
          }
        } finally {
          dScope.dispose();
        }
      }
      return true;
    };

    for (const cfg of configs) {
      const localScope = new OCCTScope();
      try {
        const thru = localScope.track(new oc.BRepOffsetAPI_ThruSections(false, false, 1e-4));
        thru.CheckCompatibility(false);
        if (oc.Approx_ParametrizationType?.Approx_ChordLength !== undefined) {
          thru.SetParType?.(oc.Approx_ParametrizationType.Approx_ChordLength);
        }
        if (oc.GeomAbs_Shape?.GeomAbs_C2 !== undefined) {
          thru.SetContinuity?.(oc.GeomAbs_Shape.GeomAbs_C2);
        }
        thru.SetMaxDegree?.(cfg.maxDegree);

        const ocKnots = localScope.track(new oc.TColStd_Array1OfReal_2(1, cfg.nu + 1));
        const ocMults = localScope.track(new oc.TColStd_Array1OfInteger_2(1, cfg.nu + 1));
        for (let i = 0; i <= cfg.nu; i++) {
          ocKnots.SetValue(i + 1, i / cfg.nu);
          ocMults.SetValue(i + 1, 1);
        }

        let rowsOk = true;
        for (let iv = 0; iv < cfg.nv; iv++) {
          const v = v1 + ((v2 - v1) * iv) / (cfg.nv - 1);
          const ringPts: Vector3D[] = [];
          for (let iu = 0; iu < cfg.nu; iu++) {
            const uf = (iu / cfg.nu + 0.25) % 1;
            const u = u1 + (u2 - u1) * uf;
            const p = localScope.track(adFull.Value(u, v));
            ringPts.push({ x: p.X(), y: p.Y(), z: p.Z() });
          }
          const poles = solvePeriodicUniformCubicBSplinePoles(ringPts);
          if (!poles) {
            rowsOk = false;
            break;
          }
          const ocPoles = localScope.track(new oc.TColgp_Array1OfPnt_2(1, cfg.nu));
          // OCCT periodic cubic B-spline evaluates C(t_0) = (P_1 + 4 P_2 + P_3)/6,
          // so shifting poles by (nu - 1) aligns C(0) exactly with ringPts[0].
          for (let iu = 0; iu < cfg.nu; iu++) {
            const p = poles[(iu + cfg.nu - 1) % cfg.nu];
            ocPoles.SetValue(iu + 1, localScope.track(new oc.gp_Pnt_3(p.x, p.y, p.z)));
          }
          const bspline = localScope.trackTransient(
            new oc.Geom_BSplineCurve_1(ocPoles, ocKnots, ocMults, 3, true)
          );
          const hCurve = localScope.track(new oc.Handle_Geom_Curve_2(bspline));
          const mkEdge = localScope.track(new oc.BRepBuilderAPI_MakeEdge_24(hCurve));
          if (!mkEdge.IsDone()) {
            rowsOk = false;
            break;
          }
          const edge = localScope.track(mkEdge.Edge());
          const mkWire = localScope.track(new oc.BRepBuilderAPI_MakeWire_1());
          mkWire.Add_1(edge);
          if (!mkWire.IsDone()) {
            rowsOk = false;
            break;
          }
          thru.AddWire(localScope.track(mkWire.Wire()));
        }
        if (!rowsOk) continue;

        thru.Build();
        if (!thru.IsDone()) continue;
        const loftShape = localScope.track(thru.Shape());
        if (!loftShape || loftShape.IsNull()) continue;

        const nfExp = localScope.track(
          new oc.TopExp_Explorer_2(
            loftShape,
            oc.TopAbs_ShapeEnum.TopAbs_FACE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        if (!nfExp.More()) continue;
        const newFaceRaw = localScope.track(nfExp.Current());
        let newFace = localScope.track(oc.TopoDS.Face_1(newFaceRaw));
        if (!newFace || newFace.IsNull()) continue;

        if (origArea > 1e-6) {
          const newProps = localScope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.SurfaceProperties_1(newFace, newProps, false, false);
          const newArea = Math.abs(newProps.Mass());
          if (
            !Number.isFinite(newArea) ||
            Math.abs(newArea - origArea) / origArea > maxAreaErrRatio
          ) {
            continue;
          }
        }

        const newNorm = computeFaceNormalAtMidUV(oc, newFace, localScope);
        if (origNorm && newNorm) {
          const dot =
            origNorm[0] * newNorm[0] + origNorm[1] * newNorm[1] + origNorm[2] * newNorm[2];
          if (dot < 0 && typeof newFace.Reversed === 'function') {
            newFace = localScope.track(oc.TopoDS.Face_1(localScope.track(newFace.Reversed())));
          }
        }

        if (!checkPointCloudWithinTol(edgeSamplePts, newFace, maxEdgeDist)) continue;
        if (!checkPointCloudWithinTol(interiorSamplePts, newFace, maxInteriorDist)) continue;

        if (typeof oc.BRepCheck_Analyzer === 'function') {
          const chk = localScope.track(new oc.BRepCheck_Analyzer(newFace, true));
          if (!chk.IsValid_1(newFace)) continue;
        }

        localScope.untrack(newFace);
        return scope.track(newFace);
      } catch {
        continue;
      } finally {
        localScope.dispose();
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    metaScope.dispose();
  }
}

function isHighComplexityBSplineFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face | undefined,
  _scope: OCCTScope
): boolean {
  if (!face || face.IsNull() || typeof oc.BRepAdaptor_Surface_2 !== 'function') {
    return false;
  }
  const bspEnumRaw = oc.GeomAbs_SurfaceType?.GeomAbs_BSplineSurface as unknown;
  const bspEnumVal =
    typeof bspEnumRaw === 'number'
      ? bspEnumRaw
      : typeof bspEnumRaw === 'object' && bspEnumRaw !== null && 'value' in bspEnumRaw
        ? (bspEnumRaw as { value: number }).value
        : undefined;
  if (bspEnumVal === undefined) {
    return false;
  }
  const inner = new OCCTScope();
  try {
    const ad = inner.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (ad.GetType().value !== bspEnumVal) {
      return false;
    }
    const adTyped = ad as unknown as {
      BSpline?: () => {
        get(): {
          UDegree?(): number;
          VDegree?(): number;
          NbUPoles?(): number;
          NbVPoles?(): number;
        };
        delete(): void;
      };
    };
    if (typeof adTyped.BSpline !== 'function') {
      return false;
    }
    const hBs = inner.track(adTyped.BSpline());
    const bs = hBs.get();
    const nbU = typeof bs.NbUPoles === 'function' ? bs.NbUPoles() : 0;
    const nbV = typeof bs.NbVPoles === 'function' ? bs.NbVPoles() : 0;
    return nbU > 20 && nbV > 20;
  } catch {
    return false;
  } finally {
    inner.dispose();
  }
}

/**
 * Bakes a single untrimmed non-closed Geom_OffsetSurface face into an equivalent
 * compact uniform-knot cubic (deg 3x3) Geom_BSplineSurface face so downstream Booleans,
 * mass properties, and STEP export avoid expensive OffsetSurface evaluations.
 * Falls back to a C2 periodic-seam BSpline refit when the face is geometrically closed in U
 * and originates from a high-complexity BSpline surface (avoiding unnecessary refit on
 * simple low-degree closed lofts).
 */
function tryBakeOffsetFaceToCubicBSpline(
  oc: OpenCascadeInstance,
  offsetShape: TopoDS_Shape,
  scope: OCCTScope,
  sourceFace?: TopoDS_Face
): TopoDS_Face | null {
  const offEnumRaw = oc.GeomAbs_SurfaceType?.GeomAbs_OffsetSurface as unknown;
  const offEnumVal =
    typeof offEnumRaw === 'number'
      ? offEnumRaw
      : typeof offEnumRaw === 'object' && offEnumRaw !== null && 'value' in offEnumRaw
        ? (offEnumRaw as { value: number }).value
        : undefined;
  if (offEnumVal === undefined || typeof oc.TopExp_Explorer_2 !== 'function') {
    return null;
  }

  const localScope = new OCCTScope();
  try {
    const faceExp = localScope.track(
      new oc.TopExp_Explorer_2(
        offsetShape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    if (!faceExp.More()) return null;
    const firstFaceRaw = localScope.track(faceExp.Current());
    faceExp.Next();
    if (faceExp.More()) return null; // Must be exactly 1 face

    const offFace = localScope.track(oc.TopoDS.Face_1(firstFaceRaw));
    const ad = localScope.track(new oc.BRepAdaptor_Surface_2(offFace, true));
    if (ad.GetType().value !== offEnumVal) return null;

    const uniformRefit = tryRefitFaceToUniformCubicBSpline(oc, offFace, scope, {
      gridSizes: [8, 12],
      maxAreaErrRatio: 0.015,
      maxEdgeDist: 0.015,
    });
    if (uniformRefit) {
      return uniformRefit;
    }

    if (!isHighComplexityBSplineFace(oc, sourceFace, localScope)) {
      return null;
    }

    return tryRefitClosedUFaceToC2BSpline(oc, offFace, scope, {
      maxAreaErrRatio: 0.015,
      maxEdgeDist: 0.015,
      maxInteriorDist: 0.02,
    });
  } catch {
    return null;
  } finally {
    localScope.dispose();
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
    const baked = tryBakeOffsetFaceToCubicBSpline(
      oc,
      resultShape,
      scope,
      targetFaces.length === 1 ? targetFaces[0] : undefined
    );
    if (baked) {
      internalScope.track(resultShape);
      return baked;
    }
    return scope.track(resultShape);
  } finally {
    internalScope.dispose();
  }
}
