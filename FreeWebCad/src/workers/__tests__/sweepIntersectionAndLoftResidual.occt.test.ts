/**
 * FreeWebCad Sprint 5 — Task S5-8 綜合真實 OCCT 驗收測試套件
 * 涵蓋：
 *  - D01：40×20×20 方塊、Z=10 分模、雙向 6°/10° 拔模（上下各 4 面、角度 < 0.05°、中剖面 800±0.1 mm²、頂底面積解析對照）
 *  - D02：跨圓角／曲面分模、0.2 mm 近鄰反向薄壁不誤選、第二側缺面注入原子回滾、不支援曲面回報對應面 ID
 *  - S01：彎曲半徑 R=10、圓截面 R6 成功 / R12 拒絕 / R6→R12 途中放大拒絕並指出首個超限區（實體與開放曲面雙路徑一致）
 *  - S02：U 形回折非相鄰自交拒絕、單面內部反摺拒絕、合法相鄰接縫放行、檢查例外注入回報 INCOMPLETE 且預覽／正式提交／編輯重算／.wcad 重開四路徑皆不可繞過
 *  - L01：四條非共面導引線放樣獨立點殘差 < 0.05 mm；端點吻合但中段偏離 1 mm 試件拒絕並指出導引編號與區段
 *  - L02：帶內孔多截面放樣、反向截面、中心線＋多導引組合（實體與曲面）：支援組合保留全部內環與孔位方向正確，不支援或不可保留條件拒絕（不封孔、不扭轉）
 *  - WASM 零洩漏：暖機後連續多輪重算 D/S/L 正常與失敗（含例外／回滾）路徑，驗證 HEAPU8.byteLength 增量 === 0 bytes
 *
 * File: FreeWebCad/src/workers/__tests__/sweepIntersectionAndLoftResidual.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';
import { makeDraft } from '../cad/operations/makeDraft';
import { makePartingDraftWithAtomicHooks } from '../cad/operations/draft/draftModeExecutors';
import {
  sampleSignedFaceNormal,
  findSharedSeamEdgesForFace,
  commitDualSideSingleBodyDraftAtomic,
  type DualSideRemapEntry,
} from '../cad/operations/draft/draftPartingCutBuilder';
import { getFaceGeomInfo, getEdgeGeomInfo } from '../cad/operations/draft/draftGeometryProbe';
import { makeSweepToolShape } from '../cad/operations/makeSweep';
import { makeSurfaceSweep } from '../cad/operations/makeSurfaceSweep';
import {
  validateSweepGeometry,
  SweepGeometryValidationError,
} from '../cad/operations/sweepGeometryValidation';
import { SweepCurvatureSafetyError } from '../cad/operations/surfaceSweep/sweepFrameAndGuideMath';
import {
  makeGuidedTangentLoft,
  verifyGuideCurvesFullLengthResidual,
} from '../cad/operations/makeBoundaryAndGuidedLoft';
import { verifyHollowLoftNoSealedHoles } from '../cad/operations/loftBoundary/loftSectionAndNormal';
import { measurePointToShapeDistance } from '../cad/operations/loftBoundary/cubicSplineHermiteMath';
import { makeLoftToolShape } from '../cad/operations/makeLoft';
import {
  fuseShapes,
  cutShapes,
} from '../cad/operations/booleanOps';
import {
  ensureCompoundConstructors,
  combineShapesIntoCompound,
} from '../cad/operations/makeTransform';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { DAGEngine } from '../cad/DAGEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import {
  buildSweepCurvatureOptions,
  PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE,
  SweepDiagnosticError,
} from '../cad/executors/sweepLoftExecutor';
import {
  generatePrimaryFeaturePreview,
  getLastPrimaryPreviewDiagnostic,
} from '../cad/previewPrimaryGenerator';
import {
  generateModifySurfaceFeaturePreview,
  getLastModifySurfacePreviewDiagnostic,
} from '../cad/previewModifySurfaceGenerator';
import type { FeaturePreviewContext } from '../cad/previewContext';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { WCADReader } from '../../io/wcad/WCADReader';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { datumPlaneFeatureToSketchPlane } from '../cad/DAGEngine';
import type { DocumentTree, PartBody } from '../../types/document';
import type {
  DraftFeature,
  SketchFeature,
  SweepFeature,
  SurfaceSweepFeature,
  FeatureNode,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { Vector3D } from '../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Edge,
  gp_Ax1,
} from '../../types/occ';

// ============================================================================
// 共用基準平面定義
// ============================================================================

const PLANE_XY: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'Front (XY)',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

const PLANE_XZ: SketchPlaneDefinition = {
  id: 'plane-xz',
  name: 'Top (XZ)',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: -1, z: 0 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 0, z: 1 },
};

const PLANE_YZ: SketchPlaneDefinition = {
  id: 'plane-right',
  name: 'Right (YZ)',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 1, y: 0, z: 0 },
  xDir: { x: 0, y: 1, z: 0 },
  yDir: { x: 0, y: 0, z: 1 },
};

function getEnumVal(v: unknown): OcctEnumToken | undefined {
  return getOcctEnumToken(v);
}

type MakeEdgeArcCtor = new (
  circ: unknown,
  p1: number,
  p2: number
) => { Edge(): TopoDS_Edge; delete(): void };

type GpAx1Ctor = new (
  p: unknown,
  v: unknown
) => gp_Ax1;

function makeCircArcEdge(
  oc: OpenCascadeInstance,
  circ: unknown,
  a1: number,
  a2: number,
  scope: OCCTScope
): TopoDS_Edge {
  const Ctor = (oc as unknown as { BRepBuilderAPI_MakeEdge_9: MakeEdgeArcCtor })
    .BRepBuilderAPI_MakeEdge_9;
  const maker = scope.track(new Ctor(circ, a1, a2));
  return scope.track(maker.Edge());
}

function makeGpAx1(
  oc: OpenCascadeInstance,
  origin: Vector3D,
  dir: Vector3D,
  scope: OCCTScope
): gp_Ax1 {
  const Ctor = (oc as unknown as { gp_Ax1_2: GpAx1Ctor }).gp_Ax1_2;
  return scope.track(
    new Ctor(
      scope.track(new oc.gp_Pnt_3(origin.x, origin.y, origin.z)),
      scope.track(new oc.gp_Dir_4(dir.x, dir.y, dir.z))
    )
  );
}

// ============================================================================
// 純 OCCT 幾何建構與量測輔助函式（100% 納入 OCCTScope）
// ============================================================================

interface FaceMetrics {
  face: TopoDS_Face;
  area: number;
  centroid: Vector3D;
  normal: Vector3D;
  surfType: OcctEnumToken | undefined;
}

function makeBoxSolid(
  oc: OpenCascadeInstance,
  x0: number,
  y0: number,
  z0: number,
  dx: number,
  dy: number,
  dz: number,
  scope: OCCTScope
): TopoDS_Shape {
  const p = scope.track(new oc.gp_Pnt_3(x0, y0, z0));
  const maker = scope.track(new oc.BRepPrimAPI_MakeBox_2(p, dx, dy, dz));
  return scope.track(maker.Shape());
}

function isBRepValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true, false));
  return analyzer.IsValid_2();
}

function countByEnum(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  kind: OpenCascadeInstance['TopAbs_ShapeEnum']['TopAbs_FACE'],
  scope: OCCTScope
): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, kind, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => (s.IsSame ? s.IsSame(cur) : s === cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

function collectUniqueFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Face[] {
  const out: TopoDS_Face[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const f = scope.track(oc.TopoDS.Face_1(cur));
    if (!out.some((x) => (x.IsSame ? x.IsSame(f) : x === f))) {
      out.push(f);
    }
    exp.Next();
  }
  return out;
}

function collectUniqueEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Edge[] {
  const out: TopoDS_Edge[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const e = scope.track(oc.TopoDS.Edge_1(cur));
    if (!out.some((x) => (x.IsSame ? x.IsSame(e) : x === e))) {
      out.push(e);
    }
    exp.Next();
  }
  return out;
}

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  return props.Mass();
}

function measureSurfaceArea(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
  return props.Mass();
}

function measureBBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): [number, number, number, number, number, number] {
  const box = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, box, false);
  const cMin = scope.track(box.CornerMin());
  const cMax = scope.track(box.CornerMax());
  return [cMin.X(), cMin.Y(), cMin.Z(), cMax.X(), cMax.Y(), cMax.Z()];
}

function measureFaceMetrics(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): FaceMetrics {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const area = props.Mass();
  const com = scope.track(props.CentreOfMass());
  const centroid: Vector3D = { x: com.X(), y: com.Y(), z: com.Z() };

  const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
  const uMid = 0.5 * (surf.FirstUParameter!() + surf.LastUParameter!());
  const vMid = 0.5 * (surf.FirstVParameter!() + surf.LastVParameter!());
  const p = scope.track(new oc.gp_Pnt_1());
  const d1u = scope.track(new oc.gp_Vec_1());
  const d1v = scope.track(new oc.gp_Vec_1());
  surf.D1!(uMid, vMid, p, d1u, d1v);
  const cx = d1u.Y() * d1v.Z() - d1u.Z() * d1v.Y();
  const cy = d1u.Z() * d1v.X() - d1u.X() * d1v.Z();
  const cz = d1u.X() * d1v.Y() - d1u.Y() * d1v.X();
  const len = Math.hypot(cx, cy, cz);
  let nx = len > 1e-12 ? cx / len : 0;
  let ny = len > 1e-12 ? cy / len : 0;
  let nz = len > 1e-12 ? cz / len : 1;
  if (
    getEnumVal(face.Orientation_1!()) ===
    getEnumVal(oc.TopAbs_Orientation.TopAbs_REVERSED)
  ) {
    nx = -nx;
    ny = -ny;
    nz = -nz;
  }
  const st = surf.GetType();
  const surfType = getEnumVal(st);
  return { face, area, centroid, normal: { x: nx, y: ny, z: nz }, surfType };
}

function makeCircleWire(
  oc: OpenCascadeInstance,
  center: Vector3D,
  normal: Vector3D,
  radius: number,
  scope: OCCTScope,
  reverse = false
): TopoDS_Wire {
  const ax = scope.track(
    new oc.gp_Ax2_3(
      scope.track(new oc.gp_Pnt_3(center.x, center.y, center.z)),
      scope.track(new oc.gp_Dir_4(normal.x, normal.y, normal.z))
    )
  );
  const circ = scope.track(new oc.gp_Circ_2(ax, radius));
  const edge = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ)).Edge());
  const wm = scope.track(new oc.BRepBuilderAPI_MakeWire_2!(edge));
  const wire = scope.track(wm.Wire());
  if (reverse) {
    wire.Reverse!();
  }
  return wire;
}

/**
 * 於 YZ 平面（原點 center、法向 +X、X 軸 +Y、Y 軸 +Z）建立開放圓弧 Wire
 * 當角度為 [-π/2, +π/2] 時，θ=0 頂點位於 (center.x, center.y + r, center.z)，
 * 正好指向 XY 平面 R=10 圓弧的彎曲內側 (0, +10, 0)。
 */
function makeYZOpenArcWire(
  oc: OpenCascadeInstance,
  center: Vector3D,
  radius: number,
  angleStartRad: number,
  angleEndRad: number,
  scope: OCCTScope
): TopoDS_Wire {
  const ax = scope.track(
    new oc.gp_Ax2_2(
      scope.track(new oc.gp_Pnt_3(center.x, center.y, center.z)),
      scope.track(new oc.gp_Dir_4(1, 0, 0)),
      scope.track(new oc.gp_Dir_4(0, 1, 0))
    )
  );
  const circ = scope.track(new oc.gp_Circ_2(ax, radius));
  const edge = makeCircArcEdge(oc, circ, angleStartRad, angleEndRad, scope);
  const wm = scope.track(new oc.BRepBuilderAPI_MakeWire_2!(edge));
  return scope.track(wm.Wire());
}

function makeXYArcEdge(
  oc: OpenCascadeInstance,
  center: Vector3D,
  radius: number,
  angleStartRad: number,
  angleEndRad: number,
  scope: OCCTScope
): TopoDS_Edge {
  const ax = scope.track(
    new oc.gp_Ax2_2(
      scope.track(new oc.gp_Pnt_3(center.x, center.y, center.z)),
      scope.track(new oc.gp_Dir_4(0, 0, 1)),
      scope.track(new oc.gp_Dir_4(1, 0, 0))
    )
  );
  const circ = scope.track(new oc.gp_Circ_2(ax, radius));
  return makeCircArcEdge(oc, circ, angleStartRad, angleEndRad, scope);
}

function makeXYArcWire(
  oc: OpenCascadeInstance,
  center: Vector3D,
  radius: number,
  angleStartRad: number,
  angleEndRad: number,
  scope: OCCTScope
): TopoDS_Wire {
  const edge = makeXYArcEdge(oc, center, radius, angleStartRad, angleEndRad, scope);
  const wm = scope.track(new oc.BRepBuilderAPI_MakeWire_2!(edge));
  return scope.track(wm.Wire());
}

function makePolylineWire(
  oc: OpenCascadeInstance,
  pts: readonly Vector3D[],
  scope: OCCTScope,
  closed = false
): TopoDS_Wire {
  const wm = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  const count = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < count; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const e = scope.track(
      scope.track(
        new oc.BRepBuilderAPI_MakeEdge_3(
          scope.track(new oc.gp_Pnt_3(a.x, a.y, a.z)),
          scope.track(new oc.gp_Pnt_3(b.x, b.y, b.z))
        )
      ).Edge()
    );
    wm.Add_1(e);
  }
  return scope.track(wm.Wire());
}

/**
 * 透過 GeomAPI_PointsToBSpline 建立平滑 3D 非共面 B-Spline Wire（確保精確通過起點與終點）
 */
function makeSmoothBSplineWire(
  oc: OpenCascadeInstance,
  pts: readonly Vector3D[],
  scope: OCCTScope
): TopoDS_Wire {
  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
  for (let i = 0; i < pts.length; i++) {
    const p = scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
    arr.SetValue(i + 1, p);
  }
  const interp = scope.track(
    new oc.GeomAPI_PointsToBSpline_2(
      arr,
      3,
      8,
      oc.GeomAbs_Shape.GeomAbs_C2,
      1e-4
    )
  );
  if (!interp.IsDone()) {
    throw new Error('GeomAPI_PointsToBSpline_2 failed to fit curve');
  }
  const bspHandle = scope.track(interp.Curve());
  const geomCurveHandle = scope.track(new oc.Handle_Geom_Curve_2(bspHandle.get()));
  const edge = scope.track(
    scope.track(new oc.BRepBuilderAPI_MakeEdge_24(geomCurveHandle)).Edge()
  );
  const wm = scope.track(new oc.BRepBuilderAPI_MakeWire_2!(edge));
  return scope.track(wm.Wire());
}

/**
 * 建立「C1 光滑 U 形回折路徑」（每段彎角半徑 R=6 mm > 截面半徑 r=2 mm，曲率前檢完全安全）
 * 路徑第 0 段 (0,0,0)->(0,20,0) 與非相鄰第 4 段 (6,10,0)->(-8,10,0) 於 (0,10,0) 十字互穿。
 */
function makeSmoothUFoldbackSelfIntersectingWire(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): TopoDS_Wire {
  const wm = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  const addLine = (a: Vector3D, b: Vector3D): void => {
    const e = scope.track(
      scope.track(
        new oc.BRepBuilderAPI_MakeEdge_3(
          scope.track(new oc.gp_Pnt_3(a.x, a.y, a.z)),
          scope.track(new oc.gp_Pnt_3(b.x, b.y, b.z))
        )
      ).Edge()
    );
    wm.Add_1(e);
  };
  // 第 0 段：向上直線 (0,0,0) -> (0,20,0)
  addLine({ x: 0, y: 0, z: 0 }, { x: 0, y: 20, z: 0 });
  // 第 1 段：上方 180° 順時針 U 形圓弧，圓心 (6,20,0), R=6, 從 (0,20,0) 經 (6,26,0) 到 (12,20,0)
  const arcTop = makeXYArcEdge(oc, { x: 6, y: 20, z: 0 }, 6, 0, Math.PI, scope);
  arcTop.Reverse!();
  wm.Add_1(arcTop);
  // 第 2 段：向下短直線 (12,20,0) -> (12,16,0)
  addLine({ x: 12, y: 20, z: 0 }, { x: 12, y: 16, z: 0 });
  // 第 3 段：90° 順時針圓弧，圓心 (6,16,0), R=6, 從 (12,16,0) 到 (6,10,0)
  const arcTurn = makeXYArcEdge(oc, { x: 6, y: 16, z: 0 }, 6, -Math.PI / 2, 0, scope);
  arcTurn.Reverse!();
  wm.Add_1(arcTurn);
  // 第 4 段：水平回穿直線 (6,10,0) -> (-8,10,0)，與第 0 段於 (0,10,0) 非相鄰互穿
  addLine({ x: 6, y: 10, z: 0 }, { x: -8, y: 10, z: 0 });
  return scope.track(wm.Wire());
}

/**
 * 建構包含一個 Sketch 截面、一個 Sketch 路徑及一個 SWEEP / SURFACE_SWEEP 的標準 DocumentTree
 */
function buildSweepDocument(
  kind: 'SWEEP' | 'SURFACE_SWEEP',
  opts: {
    docId: string;
    featureId: string;
    pathLength?: number;
    profileRadius?: number;
  }
): {
  doc: DocumentTree;
  body: PartBody;
  profileSketch: SketchFeature;
  pathSketch: SketchFeature;
  sweepFeature: SweepFeature | SurfaceSweepFeature;
} {
  const pathLen = opts.pathLength ?? 25;
  const radius = opts.profileRadius ?? 4;
  const profileSketch: SketchFeature = {
    id: `${opts.docId}-sk-prof`,
    name: 'SweepProfile',
    type: 'SKETCH',
    supportPlaneId: PLANE_XZ.id,
    plane: PLANE_XZ,
    entities:
      kind === 'SWEEP'
        ? {
            c1: {
              id: 'c1',
              type: 'CIRCLE',
              center: { x: 0, y: 0 },
              radius,
              isConstruction: false,
            },
          }
        : {
            l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 6 }, isConstruction: false },
            l2: { id: 'l2', type: 'LINE', start: { x: 0, y: 6 }, end: { x: 6, y: 6 }, isConstruction: false },
            l3: { id: 'l3', type: 'LINE', start: { x: 6, y: 6 }, end: { x: 6, y: 12 }, isConstruction: false },
            l4: { id: 'l4', type: 'LINE', start: { x: 6, y: 12 }, end: { x: 12, y: 12 }, isConstruction: false },
          },
    constraints: {},
    isVisible: true,
    isSuppressed: false,
  };

  const pathSketch: SketchFeature = {
    id: `${opts.docId}-sk-path`,
    name: 'SweepPath',
    type: 'SKETCH',
    supportPlaneId: PLANE_XY.id,
    plane: PLANE_XY,
    entities: {
      p1: {
        id: 'p1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 0, y: pathLen },
        isConstruction: false,
      },
    },
    constraints: {},
    isVisible: true,
    isSuppressed: false,
  };

  const sweepFeature: SweepFeature | SurfaceSweepFeature =
    kind === 'SWEEP'
      ? {
          id: opts.featureId,
          name: 'SolidSweep',
          type: 'SWEEP',
          operation: 'ADD',
          profileSketchId: profileSketch.id,
          pathSketchId: pathSketch.id,
          orientationMode: 'STANDARD',
          transitionMode: 'TRANSFORMED',
          mergeSolids: false,
          isVisible: true,
          isSuppressed: false,
        }
      : {
          id: opts.featureId,
          name: 'SurfaceSweep',
          type: 'SURFACE_SWEEP',
          profileSketchId: profileSketch.id,
          pathSketchId: pathSketch.id,
          orientationMode: 'STANDARD',
          enableCurvatureCheck: true,
          enableSelfIntersectionCheck: true,
          isVisible: true,
          isSuppressed: false,
        };

  const body: PartBody = {
    id: `${opts.docId}-body-1`,
    name: 'Body1',
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
    features: [profileSketch, pathSketch, sweepFeature],
    tipFeatureId: null,
  };

  const doc: DocumentTree = {
    id: opts.docId,
    name: opts.docId,
    unit: 'MMGS',
    activeBodyId: body.id,
    rollbackIndex: -1,
    bodies: [body],
  };

  return { doc, body, profileSketch, pathSketch, sweepFeature };
}

function buildPreviewContextForDoc(
  oc: OpenCascadeInstance,
  doc: DocumentTree,
  activeFeature: FeatureNode,
  scope: OCCTScope
): FeaturePreviewContext {
  const activeBody = doc.bodies[0];
  const allFeatures = activeBody.features;
  const previewSketchPlanes = new Map<string, SketchPlaneDefinition>();
  const previewDatumPlanes = new Map<string, SketchPlaneDefinition>();
  for (const dp of getDefaultDatumPlanes()) {
    previewDatumPlanes.set(dp.id, datumPlaneFeatureToSketchPlane(dp));
  }
  for (const f of allFeatures) {
    if (f.type === 'SKETCH' && f.plane) {
      previewSketchPlanes.set(f.id, f.plane);
    }
  }
  return {
    oc,
    doc,
    activeBody,
    activeFeature,
    allFeatures,
    previewScope: scope,
    previewSketchPlanes,
    previewDatumPlanes,
    previewDatumLines: new Map(),
    previewDatumPoints: new Map(),
    previewCoordSystems: new Map(),
    resolveBaseSolidShape: () => undefined,
    resolveCleanBaseSolid: () => undefined,
    resolvePreviewToolBodies: () => [],
    getFeatureTool: () => undefined,
    setFeatureTool: () => {},
  };
}

// ============================================================================
// 主驗收測試套件：Sprint 5 (S5-8)
// ============================================================================

describe('Sprint 5 綜合真實 OCCT 驗收測試（D01–D02 / S01–S02 / L01–L02 + WASM 零洩漏）', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    ensureCompoundConstructors(oc);
  }, 60_000);

  // ==========================================================================
  // D01：40×20×20 方塊、Z=10 分模、雙向 6°／10° 拔模
  // ==========================================================================
  it('D01：40×20×20 方塊 Z=10 分模雙向 6°/10° 拔模（上下各 4 面、<0.05°、中剖面 800±0.1 mm²、頂底面積解析對照）', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBoxSolid(oc, 0, 0, 0, 40, 20, 20, scope);
      const partingSketch: SketchFeature = {
        id: 'sk-d01-z10',
        name: 'D01_PartingZ10',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: PLANE_XZ,
        entities: {
          line1: {
            id: 'line1',
            type: 'LINE',
            start: { x: -10, y: 10 },
            end: { x: 50, y: 10 },
            isConstruction: false,
          },
        },
        constraints: {},
      };
      const draftFeat: DraftFeature = {
        id: 'draft-d01-6-10',
        name: 'D01_DualSideDraft_6_10',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 6,
        draftMode: 'PARTING_LINE',
        partingSketchId: partingSketch.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 10,
      };

      const res = makeDraft(
        oc,
        {
          draft: draftFeat,
          baseShape: box,
          allFeatures: [partingSketch, draftFeat],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
            ['plane-front', PLANE_XY],
          ]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
            [partingSketch.id, PLANE_XZ],
          ]),
        },
        scope
      );
      const outSolid = scope.track(res.resultSolid);

      expect(isBRepValid(oc, outSolid, scope)).toBe(true);
      expect(countByEnum(oc, outSolid, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(1);

      const faceMetrics = collectUniqueFaces(oc, outSolid, scope).map((f) =>
        measureFaceMetrics(oc, f, scope)
      );
      // 上側 4 面 + 下側 4 面 + 頂面 + 底面 = 10 面
      expect(faceMetrics.length).toBe(10);

      const upperLaterals = faceMetrics.filter(
        (fm) => Math.abs(fm.normal.z) < 0.9 && fm.centroid.z > 10
      );
      const lowerLaterals = faceMetrics.filter(
        (fm) => Math.abs(fm.normal.z) < 0.9 && fm.centroid.z < 10
      );
      expect(upperLaterals.length).toBe(4);
      expect(lowerLaterals.length).toBe(4);

      let maxUpperErrDeg = 0;
      for (const fm of upperLaterals) {
        const deg = (Math.asin(Math.abs(fm.normal.z)) * 180) / Math.PI;
        const err = Math.abs(deg - 6);
        if (err > maxUpperErrDeg) maxUpperErrDeg = err;
        expect(err).toBeLessThan(0.05);
      }
      let maxLowerErrDeg = 0;
      for (const fm of lowerLaterals) {
        const deg = (Math.asin(Math.abs(fm.normal.z)) * 180) / Math.PI;
        const err = Math.abs(deg - 10);
        if (err > maxLowerErrDeg) maxLowerErrDeg = err;
        expect(err).toBeLessThan(0.05);
      }

      // 頂面與底面解析對照面積
      const topFace = faceMetrics.find((fm) => fm.centroid.z > 19.9);
      const bottomFace = faceMetrics.find((fm) => fm.centroid.z < 0.1);
      expect(topFace).toBeDefined();
      expect(bottomFace).toBeDefined();

      const expectedTopArea =
        (40 - 20 * Math.tan((6 * Math.PI) / 180)) *
        (20 - 20 * Math.tan((6 * Math.PI) / 180));
      const expectedBottomArea =
        (40 - 20 * Math.tan((10 * Math.PI) / 180)) *
        (20 - 20 * Math.tan((10 * Math.PI) / 180));
      const topAreaErr = Math.abs(topFace!.area - expectedTopArea);
      const bottomAreaErr = Math.abs(bottomFace!.area - expectedBottomArea);
      expect(topAreaErr).toBeLessThan(0.1);
      expect(bottomAreaErr).toBeLessThan(0.1);

      // 以 Z=10 刀片實體切開並量測中剖面面積：必須嚴格為 800 ± 0.1 mm²
      const bladeWire = makePolylineWire(
        oc,
        [
          { x: -10, y: -10, z: 10 },
          { x: 50, y: -10, z: 10 },
          { x: 50, y: 30, z: 10 },
          { x: -10, y: 30, z: 10 },
        ],
        scope,
        true
      );
      const bladeFace = scope.track(
        scope.track(new oc.BRepBuilderAPI_MakeFace_15(bladeWire, true)).Face()
      );
      const splitter = scope.track(new oc.BRepAlgoAPI_Splitter_1!());
      const argsList = scope.track(new oc.TopTools_ListOfShape_1());
      argsList.Append_1(outSolid);
      const toolsList = scope.track(new oc.TopTools_ListOfShape_1());
      toolsList.Append_1(bladeFace);
      splitter.SetArguments(argsList);
      splitter.SetTools(toolsList);
      splitter.Build();
      expect(splitter.IsDone()).toBe(true);
      const sliced = scope.track(splitter.Shape());
      const solidExp = scope.track(
        new oc.TopExp_Explorer_2(
          sliced,
          oc.TopAbs_ShapeEnum.TopAbs_SOLID,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      expect(solidExp.More()).toBe(true);
      const halfSolid = scope.track(solidExp.Current());
      const midSectionFace = collectUniqueFaces(oc, halfSolid, scope)
        .map((f) => measureFaceMetrics(oc, f, scope))
        .find((fm) => Math.abs(fm.centroid.z - 10) < 0.05 && Math.abs(fm.normal.z) > 0.99);
      expect(midSectionFace).toBeDefined();
      const midSectionErr = Math.abs(midSectionFace!.area - 800);
      expect(midSectionErr).toBeLessThan(0.1);

      console.log(
        `[S5-8 D01] upper=4(maxErr=${maxUpperErrDeg.toExponential(2)}deg), lower=4(maxErr=${maxLowerErrDeg.toExponential(2)}deg), ` +
          `midArea=${midSectionFace!.area.toFixed(4)}mm2(err=${midSectionErr.toExponential(2)}), ` +
          `topArea=${topFace!.area.toFixed(4)}/${expectedTopArea.toFixed(4)}mm2, ` +
          `bottomArea=${bottomFace!.area.toFixed(4)}/${expectedBottomArea.toFixed(4)}mm2`
      );
    } finally {
      scope.dispose();
    }
  }, 60_000);

  // ==========================================================================
  // D02：跨圓角／曲面 + 近鄰反向薄壁 + 第二側缺面整體回滾 + 不支援曲面報面 ID
  // ==========================================================================
  it('D02：分模線跨圓角／曲面、0.2 mm 近鄰薄壁隔離、第二側缺面整體回滾、Sphere 回報對應面 ID', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBoxSolid(oc, 0, 0, 0, 40, 20, 20, scope);
      const skZ10: SketchFeature = {
        id: 'sk-d02-z10',
        name: 'D02_PartingZ10',
        type: 'SKETCH',
        isVisible: true,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: PLANE_XZ,
        entities: {
          l1: {
            id: 'l1',
            type: 'LINE',
            start: { x: -15, y: 10 },
            end: { x: 55, y: 10 },
            isConstruction: false,
          },
        },
        constraints: {},
      };

      // (A) 分模線跨四條垂直 R=4 圓角柱面 → 上下各 4 平面 + 4 圓錐面，傾角誤差 < 0.05°
      const filletMaker = scope.track(
        new oc.BRepFilletAPI_MakeFillet(box, oc.ChFi3d_FilletShape.ChFi3d_Rational)
      );
      let verticalEdgeCount = 0;
      for (const edge of collectUniqueEdges(oc, box, scope)) {
        const ad = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const p0 = scope.track(ad.Value(ad.FirstParameter()));
        const p1 = scope.track(ad.Value(ad.LastParameter()));
        if (Math.hypot(p1.X() - p0.X(), p1.Y() - p0.Y()) < 1e-4 && Math.abs(p1.Z() - p0.Z()) > 10) {
          filletMaker.Add_2(4, edge);
          verticalEdgeCount++;
        }
      }
      expect(verticalEdgeCount).toBe(4);
      filletMaker.Build();
      expect(filletMaker.IsDone()).toBe(true);
      const filletedBox = scope.track(filletMaker.Shape());
      expect(isBRepValid(oc, filletedBox, scope)).toBe(true);

      const filletDraftFeat: DraftFeature = {
        id: 'draft-d02-fillet',
        name: 'D02_FilletDraft',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 5,
        draftMode: 'PARTING_LINE',
        partingSketchId: skZ10.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 8,
      };
      const filletRes = makeDraft(
        oc,
        {
          draft: filletDraftFeat,
          baseShape: filletedBox,
          allFeatures: [skZ10, filletDraftFeat],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skZ10.id, PLANE_XZ]]),
        },
        scope
      );
      const filletedOut = scope.track(filletRes.resultSolid);
      expect(isBRepValid(oc, filletedOut, scope)).toBe(true);
      expect(countByEnum(oc, filletedOut, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(1);

      const planeType = getEnumVal(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
      const coneType = getEnumVal(oc.GeomAbs_SurfaceType.GeomAbs_Cone!);
      const filletMetrics = collectUniqueFaces(oc, filletedOut, scope).map((f) =>
        measureFaceMetrics(oc, f, scope)
      );
      const upperSide = filletMetrics.filter((m) => Math.abs(m.normal.z) < 0.9 && m.centroid.z > 10);
      const lowerSide = filletMetrics.filter((m) => Math.abs(m.normal.z) < 0.9 && m.centroid.z < 10);
      const upperPlanes = upperSide.filter((m) => m.surfType === planeType).length;
      const upperCones = upperSide.filter((m) => m.surfType === coneType).length;
      const lowerPlanes = lowerSide.filter((m) => m.surfType === planeType).length;
      const lowerCones = lowerSide.filter((m) => m.surfType === coneType).length;
      expect(upperPlanes).toBe(4);
      expect(upperCones).toBe(4);
      expect(lowerPlanes).toBe(4);
      expect(lowerCones).toBe(4);

      let maxFilletAngleErr = 0;
      for (const m of upperSide) {
        const err = Math.abs((Math.asin(Math.abs(m.normal.z)) * 180) / Math.PI - 5);
        if (err > maxFilletAngleErr) maxFilletAngleErr = err;
        expect(err).toBeLessThan(0.05);
      }
      for (const m of lowerSide) {
        const err = Math.abs((Math.asin(Math.abs(m.normal.z)) * 180) / Math.PI - 8);
        if (err > maxFilletAngleErr) maxFilletAngleErr = err;
        expect(err).toBeLessThan(0.05);
      }

      // (B) 0.2 mm 近鄰反向薄壁隔離：僅拔模 Wall A (X=19.9, +X)，Wall B (X=20.1, -X) 嚴格垂直不誤改
      const slotCutter = makeBoxSolid(oc, 19.9, 2, -1, 0.2, 16, 22, scope);
      const thinSlotSolid = scope.track(cutShapes(oc, box, slotCutter, scope));
      expect(isBRepValid(oc, thinSlotSolid, scope)).toBe(true);

      const slotSub = buildSubShapeIndex(oc, thinSlotSolid, scope);
      let wallARef: TopoSubShapeRef | null = null;
      for (let i = 0; i < slotSub.faceCount; i++) {
        const f = scope.track(oc.TopoDS.Face_1(getSubShape(oc, slotSub, 'FACE', i)));
        const m = measureFaceMetrics(oc, f, scope);
        if (m.normal.x > 0.95 && Math.abs(m.centroid.x - 19.9) < 0.05) {
          wallARef = createTopoSubShapeRef(oc, thinSlotSolid, 'FACE', i, 'slot', 'slot:WallA', scope);
          break;
        }
      }
      expect(wallARef).not.toBeNull();
      const thinWallDraft: DraftFeature = {
        id: 'draft-d02-thinwall',
        name: 'D02_ThinWall',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [wallARef!],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 4,
        draftMode: 'PARTING_LINE',
        partingSketchId: skZ10.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 6,
      };
      const thinRes = makeDraft(
        oc,
        {
          draft: thinWallDraft,
          baseShape: thinSlotSolid,
          allFeatures: [skZ10, thinWallDraft],
          evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
          evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skZ10.id, PLANE_XZ]]),
        },
        scope
      );
      const thinOut = scope.track(thinRes.resultSolid);
      expect(isBRepValid(oc, thinOut, scope)).toBe(true);
      const thinOutMetrics = collectUniqueFaces(oc, thinOut, scope).map((f) =>
        measureFaceMetrics(oc, f, scope)
      );
      const draftedUpperA = thinOutMetrics.find(
        (m) => m.normal.x > 0.9 && m.centroid.x > 18 && m.centroid.x < 20 && m.centroid.z > 10
      );
      const draftedLowerA = thinOutMetrics.find(
        (m) => m.normal.x > 0.9 && m.centroid.x > 18 && m.centroid.x < 20 && m.centroid.z < 10
      );
      const wallBPost = thinOutMetrics.filter(
        (m) => m.normal.x < -0.95 && Math.abs(m.centroid.x - 20.1) < 0.05
      );
      expect(draftedUpperA).toBeDefined();
      expect(draftedLowerA).toBeDefined();
      expect(wallBPost.length).toBeGreaterThanOrEqual(1);
      expect(
        Math.abs((Math.asin(Math.abs(draftedUpperA!.normal.z)) * 180) / Math.PI - 4)
      ).toBeLessThan(0.05);
      expect(
        Math.abs((Math.asin(Math.abs(draftedLowerA!.normal.z)) * 180) / Math.PI - 6)
      ).toBeLessThan(0.05);
      for (const wb of wallBPost) {
        expect(Math.abs(wb.normal.z)).toBeLessThan(1e-3);
      }

      // (C) 注入第二側缺面 → 整體回滾無半套寫入（涵蓋 Branch A 與 Branch B）
      const origVol = measureVolume(oc, box, scope);
      const origFaceCount = collectUniqueFaces(oc, box, scope).length;
      const origBBox = measureBBox(oc, box, scope);

      const rbDraft: DraftFeature = {
        id: 'draft-d02-rb',
        name: 'D02_Rollback',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 6,
        draftMode: 'PARTING_LINE',
        partingSketchId: skZ10.id,
        allowFaceSplit: true,
        bothSidesMode: 'ASYMMETRIC',
        angle2: 10,
      };
      let droppedIdA = '';
      let rbErrA = '';
      try {
        makePartingDraftWithAtomicHooks(
          oc,
          {
            draft: rbDraft,
            baseShape: box,
            allFeatures: [skZ10, rbDraft],
            evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
            evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skZ10.id, PLANE_XZ]]),
          },
          scope,
          {
            filterSideTargets: (side, entries) => {
              if (side === 'LOWER' && entries.length > 0) {
                droppedIdA = entries[0].expectedId;
                return entries.slice(1);
              }
              return entries;
            },
          }
        );
      } catch (err) {
        rbErrA = err instanceof Error ? err.message : String(err);
      }
      expect(droppedIdA.length).toBeGreaterThan(0);
      expect(rbErrA).toContain('回滾');
      expect(rbErrA).toContain(droppedIdA);

      // 分支 B（單體原地沿 Z=10 分模迴路切分 4 上 + 4 下側面後先拔第一側，再模擬第二側候選面遺失 1 面）亦必須整體回滾
      const pullVec: Vector3D = { x: 0, y: 0, z: 1 };
      const splitWireB = makePolylineWire(
        oc,
        [
          { x: 0, y: 0, z: 10 },
          { x: 40, y: 0, z: 10 },
          { x: 40, y: 20, z: 10 },
          { x: 0, y: 20, z: 10 },
        ],
        scope,
        true
      );
      const splitterB = scope.track(new oc.BRepAlgoAPI_Splitter_1!());
      const bArgs = scope.track(new oc.TopTools_ListOfShape_1());
      bArgs.Append_1(box);
      const bTools = scope.track(new oc.TopTools_ListOfShape_1());
      bTools.Append_1(splitWireB);
      splitterB.SetArguments(bArgs);
      splitterB.SetTools(bTools);
      splitterB.Build();
      expect(splitterB.IsDone()).toBe(true);
      const branchBBase = scope.track(splitterB.Shape());
      expect(countByEnum(oc, branchBBase, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(1);
      const bEdgeInfos = collectUniqueEdges(oc, splitWireB, scope).map((e) =>
        getEdgeGeomInfo(oc, e, pullVec, scope)
      );
      const bFaceInfos = collectUniqueFaces(oc, branchBBase, scope).map((f) =>
        getFaceGeomInfo(oc, f, pullVec, scope)
      );
      const bUpper: DualSideRemapEntry[] = [];
      const bLower: DualSideRemapEntry[] = [];
      for (let i = 0; i < bFaceInfos.length; i++) {
        const fi = bFaceInfos[i];
        if (!fi.isDraftable) continue;
        const signed = sampleSignedFaceNormal(oc, fi.face, fi, scope);
        const sharedSeams = findSharedSeamEdgesForFace(oc, fi, bEdgeInfos, scope);
        const isLower = fi.centroid.z < 10;
        const item: DualSideRemapEntry = {
          expectedId: `b-face#${i}:${isLower ? 'LOWER' : 'UPPER'}`,
          sourceIndex: i,
          side: isLower ? 'LOWER' : 'UPPER',
          face: fi.face,
          surfaceType: signed.surfaceType,
          localOutwardNormal: signed.normal,
          normalSamplePoint: signed.samplePoint,
          anchorPoint: { x: 20, y: 10, z: 10 },
          sharedSeamEdges: sharedSeams,
          bbox: fi.bbox,
          area: fi.area,
          centroid: fi.centroid,
        };
        if (isLower) bLower.push(item);
        else bUpper.push(item);
      }
      expect(bUpper.length).toBe(4);
      expect(bLower.length).toBe(4);

      let rbErrB = '';
      let droppedBranchBId = '';
      try {
        commitDualSideSingleBodyDraftAtomic(
          oc,
          branchBBase,
          bUpper,
          bLower,
          pullVec,
          { x: 0, y: 0, z: -1 },
          (6 * Math.PI) / 180,
          (10 * Math.PI) / 180,
          '6°',
          '10°',
          true,
          scope,
          {
            filterSideTargets: (side, entries) => {
              if (side === 'LOWER' && entries.length > 0) {
                droppedBranchBId = entries[entries.length - 1].expectedId;
                return entries.slice(0, entries.length - 1);
              }
              return entries;
            },
          }
        );
      } catch (err) {
        rbErrB = err instanceof Error ? err.message : String(err);
      }
      expect(droppedBranchBId.length).toBeGreaterThan(0);
      expect(rbErrB).toContain('第二側');
      expect(rbErrB).toContain(droppedBranchBId);
      expect(rbErrB).toContain('回滾');
      expect(Math.abs(measureVolume(oc, box, scope) - origVol)).toBeLessThan(1e-6);
      expect(collectUniqueFaces(oc, box, scope).length).toBe(origFaceCount);
      expect(measureBBox(oc, box, scope)).toEqual(origBBox);

      // (D) 不支援曲面（球面跨 Z=10 分模線）→ 明確拒絕並回報 Sphere、FAILED 與對應 face#ID
      const sphAx = scope.track(
        new oc.gp_Ax2_2(
          scope.track(new oc.gp_Pnt_3(40, 10, 10)),
          scope.track(new oc.gp_Dir_4(0, 1, 0)),
          scope.track(new oc.gp_Dir_4(1, 0, 0))
        )
      );
      const semiCirc = scope.track(new oc.gp_Circ_2(sphAx, 6));
      const semiArc = makeCircArcEdge(oc, semiCirc, -Math.PI / 2, Math.PI / 2, scope);
      const axisChord = scope.track(
        scope.track(
          new oc.BRepBuilderAPI_MakeEdge_3(
            scope.track(new oc.gp_Pnt_3(40, 10, 16)),
            scope.track(new oc.gp_Pnt_3(40, 10, 4))
          )
        ).Edge()
      );
      const semiWm = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      semiWm.Add_1(semiArc);
      semiWm.Add_1(axisChord);
      const semiFace = scope.track(
        scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(semiWm.Wire()), true)).Face()
      );
      const revolAx = makeGpAx1(oc, { x: 40, y: 10, z: 10 }, { x: 0, y: 0, z: 1 }, scope);
      const sphereSolid = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeRevol_2(semiFace, revolAx, false)).Shape()
      );
      const boxWithSphere = scope.track(fuseShapes(oc, box, sphereSolid, scope));
      expect(isBRepValid(oc, boxWithSphere, scope)).toBe(true);

      let unsupportedErr = '';
      try {
        makeDraft(
          oc,
          {
            draft: rbDraft,
            baseShape: boxWithSphere,
            allFeatures: [skZ10, rbDraft],
            evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
            evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skZ10.id, PLANE_XZ]]),
          },
          scope
        );
      } catch (err) {
        unsupportedErr = err instanceof Error ? err.message : String(err);
      }
      expect(unsupportedErr).toContain('Sphere');
      expect(unsupportedErr).toContain('FAILED');
      expect(unsupportedErr).toMatch(/face#\d+/);

      console.log(
        `[S5-8 D02] filletMaxErr=${maxFilletAngleErr.toExponential(2)}deg, thinWallBMaxNz=${Math.max(...wallBPost.map((w) => Math.abs(w.normal.z))).toExponential(2)}, ` +
          `rollbackA="${rbErrA.slice(0, 80)}", unsupported="${unsupportedErr.slice(0, 90)}"`
      );
    } finally {
      scope.dispose();
    }
  }, 60_000);

  // ==========================================================================
  // S01：彎曲半徑 R=10、圓截面 R6 成功 / R12 拒絕 / R6→R12 途中放大拒絕並指出首個超限區（實體與開放曲面一致）
  // ==========================================================================
  it('S01：彎曲半徑 R=10 圓截面 R6 成功、R12 拒絕、R6→R12 途中放大拒絕並指出首個超限區（實體與開放曲面一致）', () => {
    const scope = new OCCTScope();
    try {
      // 90° 彎曲半徑 R=10 圓弧脊線：圓心 (0,10,0)，起點 (0,0,0) 切向 +X，終點 (10,10,0) 切向 +Y
      const arcSpineWire = makeXYArcWire(oc, { x: 0, y: 10, z: 0 }, 10, -Math.PI / 2, 0, scope);

      const pathSketchArcR10: SketchFeature = {
        id: 'sk-s01-arc-r10',
        name: 'S01_ArcR10',
        type: 'SKETCH',
        supportPlaneId: PLANE_XY.id,
        plane: PLANE_XY,
        entities: {
          a1: {
            id: 'a1',
            type: 'ARC',
            center: { x: 0, y: 10 },
            radius: 10,
            startAngle: -Math.PI / 2,
            endAngle: 0,
            isConstruction: false,
          },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };

      const makeSolidSweepForRadius = (
        radius: number,
        curvatureOpts: Parameters<typeof makeSweepToolShape>[3]
      ) => {
        const skProf: SketchFeature = {
          id: `sk-s01-prof-r${radius}`,
          name: `ProfileR${radius}`,
          type: 'SKETCH',
          supportPlaneId: PLANE_YZ.id,
          plane: PLANE_YZ,
          entities: {
            c1: {
              id: 'c1',
              type: 'CIRCLE',
              center: { x: 0, y: 0 },
              radius,
              isConstruction: false,
            },
          },
          constraints: {},
          isVisible: true,
          isSuppressed: false,
        };
        const swFeat: SweepFeature = {
          id: `sw-s01-r${radius}`,
          name: `SolidSweepR${radius}`,
          type: 'SWEEP',
          operation: 'ADD',
          profileSketchId: skProf.id,
          pathSketchId: pathSketchArcR10.id,
          orientationMode: 'STANDARD',
          transitionMode: 'TRANSFORMED',
          mergeSolids: false,
          isVisible: true,
          isSuppressed: false,
        };
        return makeSweepToolShape(
          oc,
          {
            sweep: swFeat,
            allFeatures: [skProf, pathSketchArcR10, swFeat],
            evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
              [skProf.id, PLANE_YZ],
              [pathSketchArcR10.id, PLANE_XY],
            ]),
            resolveShapeByFeatureId: () => undefined,
          },
          scope,
          curvatureOpts
        );
      };

      // (1) R=6：實體掃掠與開放曲面掃掠雙路徑皆成功通過
      const solidR6 = makeSolidSweepForRadius(6, buildSweepCurvatureOptions('COMMIT'));
      const solidR6Shape = scope.track(solidR6.toolShape);
      expect(solidR6.validation.status).toBe('PASSED');
      expect(isBRepValid(oc, solidR6Shape, scope)).toBe(true);
      const expectedSolidVol = Math.PI * 6 * 6 * ((Math.PI / 2) * 10);
      const measuredSolidVol = measureVolume(oc, solidR6Shape, scope);
      expect(Math.abs(measuredSolidVol - expectedSolidVol) / expectedSolidVol).toBeLessThan(0.02);

      const openArcR6 = makeYZOpenArcWire(oc, { x: 0, y: 0, z: 0 }, 6, -Math.PI / 2, Math.PI / 2, scope);
      const surfR6 = makeSurfaceSweep(oc, {
        profiles: [{ wire: openArcR6, isClosed: false }],
        spineWire: arcSpineWire,
        previewMode: false,
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
      });
      const surfR6Shape = scope.track(surfR6.shape);
      expect(surfR6.validation.status).toBe('PASSED');
      expect(surfR6.quality.checkStatus).toBe('PASSED');
      expect(surfR6.quality.solidCount).toBe(0);
      expect(isBRepValid(oc, surfR6Shape, scope)).toBe(true);

      // (2) R=12：超過彎曲半徑 R=10（內側 J = 1 - 12/10 = -0.20 <= 0.05），實體與開放曲面皆拒絕
      let solidR12Err: SweepCurvatureSafetyError | null = null;
      try {
        makeSolidSweepForRadius(12, buildSweepCurvatureOptions('COMMIT'));
      } catch (err) {
        if (err instanceof SweepCurvatureSafetyError) solidR12Err = err;
        else throw err;
      }
      expect(solidR12Err).not.toBeNull();
      expect(solidR12Err!.diagnostics.minJacobianRatio).toBeLessThanOrEqual(0.05);
      expect(solidR12Err!.diagnostics.firstOffendingZone).toBeDefined();

      const openArcR12 = makeYZOpenArcWire(oc, { x: 0, y: 0, z: 0 }, 12, -Math.PI / 2, Math.PI / 2, scope);
      let surfR12Err: SweepCurvatureSafetyError | null = null;
      try {
        makeSurfaceSweep(oc, {
          profiles: [{ wire: openArcR12, isClosed: false }],
          spineWire: arcSpineWire,
          previewMode: false,
          enableCurvatureCheck: true,
          enableSelfIntersectionCheck: true,
        });
      } catch (err) {
        if (err instanceof SweepCurvatureSafetyError) surfR12Err = err;
        else throw err;
      }
      expect(surfR12Err).not.toBeNull();
      expect(surfR12Err!.diagnostics.minJacobianRatio).toBeLessThanOrEqual(0.05);
      expect(surfR12Err!.diagnostics.firstOffendingZone).toBeDefined();

      // (3) R6→R12 途中線性放大（scale 1.0 → 2.0，理論超限起點 r(t)=9.5 → t ≈ 0.583）：
      // 實體與開放曲面皆必須拒絕並精準指出首個超限區
      let solidScaleErr: SweepCurvatureSafetyError | null = null;
      try {
        makeSolidSweepForRadius(6, {
          ...buildSweepCurvatureOptions('COMMIT'),
          scalingMode: 'LINEAR_UNIFORM',
          endScaleFactor: 2.0,
        });
      } catch (err) {
        if (err instanceof SweepCurvatureSafetyError) solidScaleErr = err;
        else throw err;
      }
      expect(solidScaleErr).not.toBeNull();
      const solidZone = solidScaleErr!.diagnostics.firstOffendingZone;
      expect(solidZone).toBeDefined();
      expect(solidZone!.stationIndex).toBeGreaterThan(0);
      expect(solidZone!.pathParameter).toBeGreaterThan(0.45);
      expect(solidZone!.pathParameter).toBeLessThan(0.75);
      expect(solidZone!.jacobian).toBeLessThanOrEqual(0.05);
      expect(Math.abs(solidZone!.radiusOfCurvature - 10)).toBeLessThan(0.2);

      let surfScaleErr: SweepCurvatureSafetyError | null = null;
      try {
        makeSurfaceSweep(oc, {
          profiles: [{ wire: openArcR6, isClosed: false }],
          spineWire: arcSpineWire,
          scalingMode: 'LINEAR_UNIFORM',
          endScaleFactor: 2.0,
          previewMode: false,
          enableCurvatureCheck: true,
          enableSelfIntersectionCheck: true,
        });
      } catch (err) {
        if (err instanceof SweepCurvatureSafetyError) surfScaleErr = err;
        else throw err;
      }
      expect(surfScaleErr).not.toBeNull();
      const surfZone = surfScaleErr!.diagnostics.firstOffendingZone;
      expect(surfZone).toBeDefined();
      expect(surfZone!.stationIndex).toBeGreaterThan(0);
      expect(surfZone!.pathParameter).toBeGreaterThan(0.45);
      expect(surfZone!.pathParameter).toBeLessThan(0.75);
      expect(surfZone!.jacobian).toBeLessThanOrEqual(0.05);
      expect(Math.abs(surfZone!.radiusOfCurvature - 10)).toBeLessThan(0.2);

      // 實體與開放曲面兩條路徑超限位置高度一致
      expect(Math.abs(solidZone!.pathParameter - surfZone!.pathParameter)).toBeLessThan(0.08);

      console.log(
        `[S5-8 S01] R6 solidVol=${measuredSolidVol.toFixed(1)}/${expectedSolidVol.toFixed(1)}mm3, ` +
          `R12 minJ(solid/surf)=${solidR12Err!.diagnostics.minJacobianRatio.toFixed(3)}/${surfR12Err!.diagnostics.minJacobianRatio.toFixed(3)}, ` +
          `R6->R12 firstZone t(solid/surf)=${solidZone!.pathParameter.toFixed(3)}/${surfZone!.pathParameter.toFixed(3)} ` +
          `station(${solidZone!.stationIndex}/${surfZone!.stationIndex})`
      );
    } finally {
      scope.dispose();
    }
  }, 60_000);

  // ==========================================================================
  // S02：U 形回折自交、單面反摺、合法相鄰接縫、例外注入 INCOMPLETE 與四路徑不可繞過
  // ==========================================================================
  it('S02-1：U 形回折非相鄰互穿拒絕、單面內部反摺拒絕、合法相鄰接縫放行', () => {
    const scope = new OCCTScope();
    try {
      // (A) U 形回折兩段非相鄰路徑互穿（R_corner=6 > r_profile=2，曲率前檢完全通過，由 S02 自交檢查攔截）
      const uFoldSpine = makeSmoothUFoldbackSelfIntersectingWire(oc, scope);
      // 截面於 XZ 平面（切向 +Y），圓心 (0,0,0) 半徑 2 mm
      const smallCircleProfile = makeCircleWire(
        oc,
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
        2,
        scope
      );

      let uFoldErr: unknown = null;
      try {
        makeSurfaceSweep(oc, {
          profiles: [{ wire: smallCircleProfile, isClosed: true }],
          spineWire: uFoldSpine,
          previewMode: false,
          enableCurvatureCheck: true,
          enableSelfIntersectionCheck: true,
        });
      } catch (err) {
        uFoldErr = err;
      }
      expect(uFoldErr).not.toBeNull();
      const uFoldMsg = uFoldErr instanceof Error ? uFoldErr.message : String(uFoldErr);
      expect(uFoldMsg).toMatch(/FAILED|自相交|NON_ADJACENT_SELF_INTERSECTION/);
      if (uFoldErr instanceof SweepGeometryValidationError) {
        expect(uFoldErr.report.status).toBe('FAILED');
        expect(uFoldErr.report.failureStage).toBe('NON_ADJACENT_SELF_INTERSECTION');
        expect(uFoldErr.report.offendingFaceIndices.length).toBeGreaterThanOrEqual(2);
        expect(uFoldErr.report.collisionPoint).toBeDefined();
      }

      // (B) 單一掃掠面內部反摺 → 拒絕（FAILED / SINGLE_FACE_FOLD）
      // 建構單張反向折疊自由曲面（中間截面反相，單一面上 U×V 法向翻轉）
      const w0 = makePolylineWire(
        oc,
        [
          { x: -10, y: 0, z: 0 },
          { x: 10, y: 0, z: 0 },
        ],
        scope
      );
      const w1 = makePolylineWire(
        oc,
        [
          { x: 10, y: 0, z: 5 },
          { x: -10, y: 0, z: 5 },
        ],
        scope
      );
      const w2 = makePolylineWire(
        oc,
        [
          { x: -10, y: 0, z: 10 },
          { x: 10, y: 0, z: 10 },
        ],
        scope
      );
      const thruFold = scope.track(new oc.BRepOffsetAPI_ThruSections(false, false, 1e-4));
      thruFold.CheckCompatibility(false);
      thruFold.AddWire(w0);
      thruFold.AddWire(w1);
      thruFold.AddWire(w2);
      thruFold.Build();
      expect(thruFold.IsDone()).toBe(true);
      const foldedSingleFace = scope.track(thruFold.Shape());
      expect(countByEnum(oc, foldedSingleFace, oc.TopAbs_ShapeEnum.TopAbs_FACE, scope)).toBe(1);

      const foldReport = validateSweepGeometry(oc, foldedSingleFace, {
        previewMode: false,
        expectedKind: 'SURFACE',
        enableSelfIntersectionCheck: true,
        enableSingleFaceFoldCheck: true,
        knownBrepValid: true,
      });
      expect(foldReport.status).toBe('FAILED');
      expect(foldReport.failureStage).toBe('SINGLE_FACE_FOLD');
      expect(foldReport.singleFaceFoldStatus).toBe('FAILED');
      expect(foldReport.offendingFaceIndices).toEqual([0]);
      expect(foldReport.collisionPoint).toBeDefined();

      // (C) 合法相鄰接縫 → 放行（閉合圓管接縫 seamEdgesSkipped >= 1，以及閉合矩形管鄰接邊 adjacentPairsSkipped >= 4）
      const smoothArc = makeXYArcWire(oc, { x: 0, y: 20, z: 0 }, 20, -Math.PI / 2, 0, scope);
      const closedTubeProfile = makeCircleWire(oc, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 4, scope);
      const tubeRes = makeSurfaceSweep(oc, {
        profiles: [{ wire: closedTubeProfile, isClosed: true }],
        spineWire: smoothArc,
        previewMode: false,
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
      });
      const tubeShape = scope.track(tubeRes.shape);
      expect(tubeRes.validation.status).toBe('PASSED');
      expect(tubeRes.validation.seamEdgesSkipped).toBeGreaterThanOrEqual(1);
      expect(isBRepValid(oc, tubeShape, scope)).toBe(true);

      const rectProfile = makePolylineWire(
        oc,
        [
          { x: 0, y: -3, z: -2 },
          { x: 0, y: 3, z: -2 },
          { x: 0, y: 3, z: 2 },
          { x: 0, y: -3, z: 2 },
        ],
        scope,
        true
      );
      const rectRes = makeSurfaceSweep(oc, {
        profiles: [{ wire: rectProfile, isClosed: true }],
        spineWire: smoothArc,
        previewMode: false,
        enableCurvatureCheck: true,
        enableSelfIntersectionCheck: true,
      });
      const rectShape = scope.track(rectRes.shape);
      expect(rectRes.validation.status).toBe('PASSED');
      expect(rectRes.validation.adjacentPairsSkipped).toBeGreaterThanOrEqual(4);
      expect(isBRepValid(oc, rectShape, scope)).toBe(true);

      console.log(
        `[S5-8 S02-1] uFoldRejected=true, singleFaceFold=${foldReport.failureStage}(dev=${foldReport.worstDeviation?.toFixed(2) ?? 'n/a'}), ` +
          `legalSeamSkipped=${tubeRes.validation.seamEdgesSkipped}, legalAdjSkipped=${rectRes.validation.adjacentPairsSkipped}`
      );
    } finally {
      scope.dispose();
    }
  }, 60_000);

  it('S02-2：檢查例外注入回報 INCOMPLETE（禁止當成安全），且預覽／正式提交／編輯重算／.wcad 重開四路徑皆不可繞過', () => {
    const scope = new OCCTScope();
    const ocRec = oc as unknown as Record<string, unknown>;
    const originalSection3 = ocRec['BRepAlgoAPI_Section_3'];
    const originalChecker = ocRec['BRepCheck_Analyzer'];

    try {
      // (0) 直接驗證 validateSweepGeometry 遭遇例外時回報 INCOMPLETE（絕不回報 PASSED）
      // 兩張非相鄰面之 AABB 重疊（對角斜放不接觸），確保通過 AABB 粗篩進入 BRepAlgoAPI_Section_3
      const faceA = scope.track(
        scope.track(
          new oc.BRepBuilderAPI_MakeFace_15(
            makePolylineWire(
              oc,
              [
                { x: 0, y: 0, z: 0 },
                { x: 10, y: 4, z: 0 },
                { x: 10, y: 4, z: 10 },
                { x: 0, y: 0, z: 10 },
              ],
              scope,
              true
            ),
            true
          )
        ).Face()
      );
      const faceB = scope.track(
        scope.track(
          new oc.BRepBuilderAPI_MakeFace_15(
            makePolylineWire(
              oc,
              [
                { x: 0, y: 2, z: 0 },
                { x: 10, y: 6, z: 0 },
                { x: 10, y: 6, z: 10 },
                { x: 0, y: 2, z: 10 },
              ],
              scope,
              true
            ),
            true
          )
        ).Face()
      );
      const twoFaceComp = scope.track(combineShapesIntoCompound(oc, [faceA, faceB], scope));

      ocRec['BRepAlgoAPI_Section_3'] = class ThrowingSection3 {
        constructor() {
          throw new Error('S5_8_INJECTED_SECTION_ERR');
        }
      };
      const injectedReport = validateSweepGeometry(oc, twoFaceComp, {
        previewMode: false,
        expectedKind: 'SURFACE',
        enableSelfIntersectionCheck: true,
        enableSingleFaceFoldCheck: true,
        knownBrepValid: true,
      });
      expect(injectedReport.status).toBe('INCOMPLETE');
      expect(injectedReport.selfIntersectionStatus).toBe('INCOMPLETE');
      expect(injectedReport.incompleteReason).toContain('S5_8_INJECTED_SECTION_ERR');
      ocRec['BRepAlgoAPI_Section_3'] = originalSection3;

      // ===== 路徑 1：預覽（SWEEP 與 SURFACE_SWEEP）=====
      // 1a. 預覽模式未執行全域自交檢查時必須誠實標記 INCOMPLETE + 說明，絕不偽稱 PASSED
      const solidDocInfo = buildSweepDocument('SWEEP', {
        docId: 's02-solid-4path',
        featureId: 'sw-s02-solid',
      });
      const surfDocInfo = buildSweepDocument('SURFACE_SWEEP', {
        docId: 's02-surf-4path',
        featureId: 'ss-s02-surf',
      });

      const faceEnumVal = getEnumVal(oc.TopAbs_ShapeEnum.TopAbs_FACE);
      type OrigCheckerCtor = new (
        shape: TopoDS_Shape,
        geomControls?: boolean
      ) => { IsValid_1(s: TopoDS_Shape): boolean; IsValid_2(): boolean; delete(): void };
      const OrigChecker = originalChecker as OrigCheckerCtor;

      const prevReg = new ShapeRegistry();
      try {
        const solidPreviewRes = generatePrimaryFeaturePreview(
          buildPreviewContextForDoc(oc, solidDocInfo.doc, solidDocInfo.sweepFeature, scope)
        );
        expect(solidPreviewRes.handled).toBe(true);
        expect(solidPreviewRes.diagnostic?.checkStatus).toBe('INCOMPLETE');
        expect(solidPreviewRes.diagnostic?.incompleteReason).toContain(
          PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE
        );
        expect(getLastPrimaryPreviewDiagnostic(solidDocInfo.sweepFeature.id)?.checkStatus).toBe(
          'INCOMPLETE'
        );

        const surfPreviewRes = generateModifySurfaceFeaturePreview(
          buildPreviewContextForDoc(oc, surfDocInfo.doc, surfDocInfo.sweepFeature, scope)
        );
        expect(surfPreviewRes.handled).toBe(true);
        expect(surfPreviewRes.diagnostic?.checkStatus).toBe('INCOMPLETE');
        expect(surfPreviewRes.diagnostic?.incompleteReason).toContain(
          PREVIEW_SKIPPED_GLOBAL_SELF_INTERSECTION_NOTE
        );
        expect(getLastModifySurfacePreviewDiagnostic(surfDocInfo.sweepFeature.id)?.checkStatus).toBe(
          'INCOMPLETE'
        );

        // 1b. 預覽期間於 3D 掃掠驗證階段注入 BRepCheck_Analyzer 例外 → 回報 INCOMPLETE 且記錄注入原因（禁止當成 PASSED）
        ocRec['BRepCheck_Analyzer'] = class ThrowingSweepChecker {
          private readonly inner?: InstanceType<OrigCheckerCtor>;
          constructor(shape: TopoDS_Shape, geomControls?: boolean) {
            if (getEnumVal(shape.ShapeType()) === faceEnumVal) {
              this.inner = new OrigChecker(shape, geomControls);
              return;
            }
            throw new Error('S5_8_PREVIEW_CHECKER_ERR');
          }
          IsValid_1(s: TopoDS_Shape): boolean {
            return this.inner ? this.inner.IsValid_1(s) : false;
          }
          IsValid_2(): boolean {
            return this.inner ? this.inner.IsValid_2() : false;
          }
          delete(): void {
            this.inner?.delete();
          }
        };
        let solidPrevThrown: unknown = null;
        try {
          generatePrimaryFeaturePreview(
            buildPreviewContextForDoc(oc, solidDocInfo.doc, solidDocInfo.sweepFeature, scope)
          );
        } catch (err) {
          solidPrevThrown = err;
        }
        expect(solidPrevThrown).toBeInstanceOf(SweepDiagnosticError);
        const solidPrevDiag = getLastPrimaryPreviewDiagnostic(solidDocInfo.sweepFeature.id);
        expect(solidPrevDiag?.checkStatus).toBe('INCOMPLETE');
        expect(solidPrevDiag?.reason ?? solidPrevDiag?.incompleteReason ?? '').toContain(
          'S5_8_PREVIEW_CHECKER_ERR'
        );

        const surfPreviewErrRes = generateModifySurfaceFeaturePreview(
          buildPreviewContextForDoc(oc, surfDocInfo.doc, surfDocInfo.sweepFeature, scope)
        );
        expect(surfPreviewErrRes.diagnostic?.checkStatus).toBe('INCOMPLETE');
        expect(
          surfPreviewErrRes.diagnostic?.incompleteReason ??
            surfPreviewErrRes.diagnostic?.reason ??
            ''
        ).toContain('S5_8_PREVIEW_CHECKER_ERR');

        // 1c. 預覽期間若 BRepCheck_Analyzer 對 3D 掃掠結果回報無效 → 必須直接拋 SweepDiagnosticError (FAILED)
        ocRec['BRepCheck_Analyzer'] = class InvalidSweepChecker {
          private readonly inner?: InstanceType<OrigCheckerCtor>;
          constructor(shape: TopoDS_Shape, geomControls?: boolean) {
            if (getEnumVal(shape.ShapeType()) === faceEnumVal) {
              this.inner = new OrigChecker(shape, geomControls);
            }
          }
          IsValid_1(s: TopoDS_Shape): boolean {
            return this.inner ? this.inner.IsValid_1(s) : false;
          }
          IsValid_2(): boolean {
            return this.inner ? this.inner.IsValid_2() : false;
          }
          delete(): void {
            this.inner?.delete();
          }
        };
        expect(() =>
          generatePrimaryFeaturePreview(
            buildPreviewContextForDoc(oc, solidDocInfo.doc, solidDocInfo.sweepFeature, scope)
          )
        ).toThrow(SweepDiagnosticError);
        expect(() =>
          generateModifySurfaceFeaturePreview(
            buildPreviewContextForDoc(oc, surfDocInfo.doc, surfDocInfo.sweepFeature, scope)
          )
        ).toThrow(SweepDiagnosticError);
      } finally {
        ocRec['BRepCheck_Analyzer'] = originalChecker;
        prevReg.clear();
      }

      // ===== 路徑 2：正式提交（DAGEngine.recomputeDocument）=====
      // 在正式提交階段注入 BRepAlgoAPI_Section_3 例外 → 必須攔截 INCOMPLETE 並拒絕寫入 ShapeRegistry
      const commitReg = new ShapeRegistry();
      const commitDag = new DAGEngine(commitReg);
      try {
        ocRec['BRepAlgoAPI_Section_3'] = class ThrowingCommitSection {
          constructor() {
            throw new Error('S5_8_COMMIT_SECTION_ERR');
          }
        };
        commitDag.recomputeDocument(surfDocInfo.doc, oc);
        const commitMeta = commitDag.getLastRecomputeMetadata();
        expect(commitMeta?.featureStatuses?.[surfDocInfo.sweepFeature.id]).toBe('FAILED');
        expect(commitMeta?.featureErrors?.[surfDocInfo.sweepFeature.id]).toMatch(
          /INCOMPLETE|S5_8_COMMIT_SECTION_ERR/
        );
        expect(commitReg.get(surfDocInfo.sweepFeature.id)).toBeUndefined();

        // 實體掃掠正式提交於 3D 掃掠驗證階段注入 BRepCheck_Analyzer 例外 → 同樣不可繞過
        ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
        ocRec['BRepCheck_Analyzer'] = class ThrowingCommitChecker {
          private readonly inner?: InstanceType<OrigCheckerCtor>;
          constructor(shape: TopoDS_Shape, geomControls?: boolean) {
            if (getEnumVal(shape.ShapeType()) === faceEnumVal) {
              this.inner = new OrigChecker(shape, geomControls);
              return;
            }
            throw new Error('S5_8_SOLID_COMMIT_CHECKER_ERR');
          }
          IsValid_1(s: TopoDS_Shape): boolean {
            return this.inner ? this.inner.IsValid_1(s) : false;
          }
          IsValid_2(): boolean {
            return this.inner ? this.inner.IsValid_2() : false;
          }
          delete(): void {
            this.inner?.delete();
          }
        };
        commitDag.recomputeDocument(solidDocInfo.doc, oc);
        const solidCommitMeta = commitDag.getLastRecomputeMetadata();
        expect(solidCommitMeta?.featureStatuses?.[solidDocInfo.sweepFeature.id]).toBe('FAILED');
        expect(solidCommitMeta?.featureErrors?.[solidDocInfo.sweepFeature.id]).toMatch(
          /INCOMPLETE|S5_8_SOLID_COMMIT_CHECKER_ERR/
        );
        expect(commitReg.get(solidDocInfo.sweepFeature.id)).toBeUndefined();
      } finally {
        ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
        ocRec['BRepCheck_Analyzer'] = originalChecker;
        commitReg.clear();
      }

      // ===== 路徑 3：編輯後重算（先成功提交 → 編輯參數 → 注入例外重算必須失敗且回滾）=====
      const editReg = new ShapeRegistry();
      const editDag = new DAGEngine(editReg);
      try {
        const editDocInfo = buildSweepDocument('SURFACE_SWEEP', {
          docId: 's02-edit-doc',
          featureId: 'ss-s02-edit',
          pathLength: 20,
        });
        // 先正常提交成功
        editDag.recomputeDocument(editDocInfo.doc, oc);
        expect(editDag.getLastRecomputeMetadata()?.featureStatuses?.[editDocInfo.sweepFeature.id]).toBe(
          'SUCCESS'
        );
        const validBeforeEdit = editReg.get(editDocInfo.sweepFeature.id);
        expect(validBeforeEdit).toBeDefined();
        expect(validBeforeEdit!.IsNull()).toBe(false);

        // 編輯路徑長度 (20 -> 30) 觸發強制重算，同時注入檢查例外
        const editedPathLine = editDocInfo.pathSketch.entities['p1'];
        if (editedPathLine.type === 'LINE') {
          editedPathLine.end = { x: 0, y: 30 };
        }
        ocRec['BRepAlgoAPI_Section_3'] = class ThrowingEditSection {
          constructor() {
            throw new Error('S5_8_EDIT_RECOMPUTE_ERR');
          }
        };
        editDag.recomputeDocument(editDocInfo.doc, oc);
        const editMeta = editDag.getLastRecomputeMetadata();
        expect(editMeta?.featureStatuses?.[editDocInfo.sweepFeature.id]).toBe('FAILED');
        expect(editMeta?.featureErrors?.[editDocInfo.sweepFeature.id]).toMatch(
          /INCOMPLETE|S5_8_EDIT_RECOMPUTE_ERR/
        );
        expect(editMeta?.isGeometryStale).toBe(true);
      } finally {
        ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
        editReg.clear();
      }

      // ===== 路徑 4：.wcad 存檔後重開（無網格快取重算，不可繞過驗證）=====
      const wcadDocInfo = buildSweepDocument('SURFACE_SWEEP', {
        docId: 's02-wcad-reopen',
        featureId: 'ss-s02-wcad',
        pathLength: 22,
      });
      const serializedBuf = WCADWriter.serialize(wcadDocInfo.doc, [], undefined, {
        includeMeshCache: false,
      });
      const reopenedPkg = WCADReader.deserialize(serializedBuf);
      expect(reopenedPkg.document.bodies.length).toBe(1);

      const reopenReg = new ShapeRegistry();
      const reopenDag = new DAGEngine(reopenReg);
      try {
        ocRec['BRepAlgoAPI_Section_3'] = class ThrowingReopenSection {
          constructor() {
            throw new Error('S5_8_WCAD_REOPEN_ERR');
          }
        };
        reopenDag.recomputeDocument(reopenedPkg.document, oc);
        const reopenMeta = reopenDag.getLastRecomputeMetadata();
        expect(reopenMeta?.featureStatuses?.[wcadDocInfo.sweepFeature.id]).toBe('FAILED');
        expect(reopenMeta?.featureErrors?.[wcadDocInfo.sweepFeature.id]).toMatch(
          /INCOMPLETE|S5_8_WCAD_REOPEN_ERR/
        );
        expect(reopenReg.get(wcadDocInfo.sweepFeature.id)).toBeUndefined();

        // 移除注入例外後重新開啟重算 → 正常 PASS
        ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
        reopenDag.recomputeDocument(reopenedPkg.document, oc);
        const cleanReopenMeta = reopenDag.getLastRecomputeMetadata();
        expect(cleanReopenMeta?.featureStatuses?.[wcadDocInfo.sweepFeature.id]).toBe('SUCCESS');
        expect(reopenReg.get(wcadDocInfo.sweepFeature.id)).toBeDefined();
      } finally {
        ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
        reopenReg.clear();
      }

      console.log(
        '[S5-8 S02-2] injectedStatus=INCOMPLETE, 4-path guard verified (preview/commit/edit-recompute/.wcad-reopen)'
      );
    } finally {
      ocRec['BRepAlgoAPI_Section_3'] = originalSection3;
      ocRec['BRepCheck_Analyzer'] = originalChecker;
      scope.dispose();
    }
  }, 60_000);

  // ==========================================================================
  // L01：四條非共面導引線放樣獨立點殘差 < 0.05 mm + 端點吻合中段離模 1 mm 拒絕並報編號與區段
  // ==========================================================================
  it('L01：四條非共面導引線放樣獨立量測最大殘差 < 0.05 mm；端點吻合但中段偏離 1 mm 試件拒絕並指出導引編號與區段', () => {
    const scope = new OCCTScope();
    try {
      // (A) 建立 3 個高度截面 (Z=0, 15, 30) 與 4 條真正非共面（帶 3D 螺旋扭轉 + 非線性膨脹）之導引線
      // 每個高度 Z 上，截面為半徑 R(z) 之圓，4 條導引線於方位角 θ_k(z) = k*π/2 + 0.35 * sin(π*z/30)
      // 由於方位角隨 Z 彎曲同時半徑隨 Z 鼓脹，4 條導引線均為空間扭曲非共面 3D B-Spline！
      const zLevels = [0, 15, 30];
      const radiusAtZ = (z: number): number => 12 + 3.0 * Math.sin((Math.PI * z) / 30);
      const twistAtZ = (z: number): number => 0.32 * Math.sin((Math.PI * z) / 30);

      const sectionWires = zLevels.map((z) =>
        makeCircleWire(oc, { x: 0, y: 0, z }, { x: 0, y: 0, z: 1 }, radiusAtZ(z), scope)
      );

      const guidePtsList: Vector3D[][] = [];
      const guideWires: TopoDS_Wire[] = [];
      for (let gIdx = 0; gIdx < 4; gIdx++) {
        const baseTheta = (gIdx * Math.PI) / 2;
        const pts: Vector3D[] = [];
        for (let k = 0; k <= 12; k++) {
          const z = (30 * k) / 12;
          const r = radiusAtZ(z);
          const theta = baseTheta + twistAtZ(z);
          pts.push({
            x: r * Math.cos(theta),
            y: r * Math.sin(theta),
            z,
          });
        }
        // 驗證 4 條導引線確實非共面（四點體積矩陣行列式顯著非零）
        const p0 = pts[0];
        const v1 = { x: pts[3].x - p0.x, y: pts[3].y - p0.y, z: pts[3].z - p0.z };
        const v2 = { x: pts[6].x - p0.x, y: pts[6].y - p0.y, z: pts[6].z - p0.z };
        const v3 = { x: pts[12].x - p0.x, y: pts[12].y - p0.y, z: pts[12].z - p0.z };
        const det =
          v1.x * (v2.y * v3.z - v2.z * v3.y) -
          v1.y * (v2.x * v3.z - v2.z * v3.x) +
          v1.z * (v2.x * v3.y - v2.y * v3.x);
        expect(Math.abs(det)).toBeGreaterThan(10);

        guidePtsList.push(pts);
        guideWires.push(makeSmoothBSplineWire(oc, pts, scope));
      }

      const loftRes = makeGuidedTangentLoft(oc, {
        sections: sectionWires.map((w) => ({ wire: w, isClosed: true })),
        guideWires,
        isSolid: true,
        maxGuideResidualToleranceMm: 0.05,
      });
      const loftShape = scope.track(loftRes.shape);

      expect(isBRepValid(oc, loftShape, scope)).toBe(true);
      expect(loftRes.guideResidualReport).toBeDefined();
      expect(loftRes.guideResidualReport!.overallStatus).toBe('PASSED');
      expect(loftRes.maxGuideResidualMm).toBeLessThan(0.05);

      // 獨立外部量測：在非建構節點處（黃金分割／非等分 Z 位置）取樣 4 條導引線的 3D 點並量測至成品曲面距離
      const independentZSamples = [2.3, 5.7, 9.4, 12.1, 17.8, 21.6, 25.2, 28.4];
      let indepMaxResidualMm = 0;
      for (let gIdx = 0; gIdx < 4; gIdx++) {
        const baseTheta = (gIdx * Math.PI) / 2;
        for (const z of independentZSamples) {
          const r = radiusAtZ(z);
          const theta = baseTheta + twistAtZ(z);
          const probePt: Vector3D = {
            x: r * Math.cos(theta),
            y: r * Math.sin(theta),
            z,
          };
          const d = measurePointToShapeDistance(oc, probePt, loftShape, scope);
          if (d > indepMaxResidualMm) indepMaxResidualMm = d;
        }
      }
      expect(indepMaxResidualMm).toBeLessThan(0.05);

      // (B) 構造「端點與截面精確吻合（0 mm），但中段離開成品 1.0 mm」之試件
      // 1) 建立直筒放樣成品（Z=0 到 Z=30 半徑 10 mm，中間截面於 Z=15 半徑 10 mm）
      const cylSec0 = makeCircleWire(oc, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 10, scope);
      const cylSec1 = makeCircleWire(oc, { x: 0, y: 0, z: 15 }, { x: 0, y: 0, z: 1 }, 10, scope);
      const cylSec2 = makeCircleWire(oc, { x: 0, y: 0, z: 30 }, { x: 0, y: 0, z: 1 }, 10, scope);
      const straightLoft = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: cylSec0, isClosed: true },
          { wire: cylSec1, isClosed: true },
          { wire: cylSec2, isClosed: true },
        ],
        isSolid: true,
      });
      const straightShape = scope.track(straightLoft.shape);

      // 導引線 #1 (idx=0)：全程貼合 (10, 0, z)
      const goodGuide = makePolylineWire(
        oc,
        [
          { x: 10, y: 0, z: 0 },
          { x: 10, y: 0, z: 15 },
          { x: 10, y: 0, z: 30 },
        ],
        scope
      );
      // 導引線 #2 (idx=1)：於 Z=0, 15, 30 三截面端點均精確吻合 (0, 10, z)（誤差 = 0），
      // 但在第 2 區段 (Z∈[15, 30]) 以平滑 sin² 鐘形曲線於中點 Z=22.5 處精確向外鼓出 1.00 mm 至 (0, 11.0, 22.5)
      const midDeviatedPts: Vector3D[] = [];
      for (let k = 0; k <= 16; k++) {
        const z = (30 * k) / 16;
        const bulge =
          z <= 15
            ? 0
            : Math.pow(Math.sin((Math.PI * (z - 15)) / 15), 2);
        midDeviatedPts.push({ x: 0, y: 10.0 + 1.0 * bulge, z });
      }
      const midDeviatedGuide = makeSmoothBSplineWire(oc, midDeviatedPts, scope);

      // 確認三截面穿刺端點誤差皆為 0（僅中段離開成品 1.0 mm）
      expect(measurePointToShapeDistance(oc, { x: 0, y: 10, z: 0 }, straightShape, scope)).toBeLessThan(1e-3);
      expect(measurePointToShapeDistance(oc, { x: 0, y: 10, z: 15 }, straightShape, scope)).toBeLessThan(1e-3);
      expect(measurePointToShapeDistance(oc, { x: 0, y: 10, z: 30 }, straightShape, scope)).toBeLessThan(1e-3);

      const residualReport = verifyGuideCurvesFullLengthResidual(
        oc,
        straightShape,
        [goodGuide, midDeviatedGuide],
        [
          [0, 0.5, 1],
          [0, 0.5, 1],
        ],
        0.05,
        scope
      );
      expect(residualReport.overallStatus).toBe('FAILED');
      expect(residualReport.guides[0].status).toBe('PASSED');
      expect(residualReport.guides[1].status).toBe('FAILED');
      expect(residualReport.guides[1].guideIndex).toBe(1);
      expect(residualReport.guides[1].worstSegmentIndex).toBe(1);
      expect(residualReport.guides[1].maxResidualMm).toBeGreaterThan(0.95);
      expect(residualReport.guides[1].maxResidualMm).toBeLessThan(1.05);

      // 2) 亦驗證 makeGuidedTangentLoft 管線端到端攔截：當兩條幾乎同方位角但中段相差 1 mm 之衝突導引線注入時，
      //    放樣無法同時貼合兩者而必須拒絕並於錯誤訊息明確指出導引線編號與區段！
      const conflictGuideA = makeSmoothBSplineWire(
        oc,
        [
          { x: 10, y: 0, z: 0 },
          { x: 10, y: 0, z: 15 },
          { x: 10, y: 0, z: 30 },
        ],
        scope
      );
      const conflictAngle = 0.01; // 距離約 0.1 mm 的相鄰位置，卻在中段 Z=22.5 強迫外拉 1.0 mm
      const conflictGuideB = makeSmoothBSplineWire(
        oc,
        [
          { x: 10 * Math.cos(conflictAngle), y: 10 * Math.sin(conflictAngle), z: 0 },
          { x: 10 * Math.cos(conflictAngle), y: 10 * Math.sin(conflictAngle), z: 15 },
          { x: 11.0 * Math.cos(conflictAngle), y: 11.0 * Math.sin(conflictAngle), z: 22.5 },
          { x: 10 * Math.cos(conflictAngle), y: 10 * Math.sin(conflictAngle), z: 30 },
        ],
        scope
      );
      let pipelineRejectErr = '';
      try {
        makeGuidedTangentLoft(oc, {
          sections: [
            { wire: cylSec0, isClosed: true },
            { wire: cylSec1, isClosed: true },
            { wire: cylSec2, isClosed: true },
          ],
          guideWires: [conflictGuideA, conflictGuideB],
          isSolid: true,
          maxGuideResidualToleranceMm: 0.05,
          stationDensity: 6,
        });
      } catch (err) {
        pipelineRejectErr = err instanceof Error ? err.message : String(err);
      }
      expect(pipelineRejectErr).toMatch(/導引線 #\d+/);
      expect(pipelineRejectErr).toMatch(/區段 #\d+|FAILED|殘差/);

      console.log(
        `[S5-8 L01] 4GuideMaxResidual(internal/indep)=${loftRes.maxGuideResidualMm.toFixed(4)}/${indepMaxResidualMm.toFixed(4)}mm, ` +
          `1mmMidDev=guide#${residualReport.guides[1].guideIndex + 1}/seg#${residualReport.guides[1].worstSegmentIndex + 1} ` +
          `(${residualReport.guides[1].maxResidualMm.toFixed(4)}mm), pipelineErr="${pipelineRejectErr.slice(0, 90)}"`
      );
    } finally {
      scope.dispose();
    }
  }, 60_000);

  // ==========================================================================
  // L02：帶內孔多截面放樣、反向截面、中心線＋多導引組合（分實體與曲面）
  // ==========================================================================
  it('L02：帶內孔多截面、反向截面、中心線＋多導引組合（實體與曲面）：支援保留內環方向正確，不支援或不可保留條件拒絕', () => {
    const scope = new OCCTScope();
    try {
      // ----- (A) 帶內孔多截面放樣（實體 + 曲面）-----
      const outZ0 = makeCircleWire(oc, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 15, scope);
      const outZ15 = makeCircleWire(oc, { x: 0, y: 0, z: 15 }, { x: 0, y: 0, z: 1 }, 12, scope);
      const outZ30 = makeCircleWire(oc, { x: 0, y: 0, z: 30 }, { x: 0, y: 0, z: 1 }, 10, scope);

      const holeZ0 = makeCircleWire(oc, { x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 5, scope);
      const holeZ15 = makeCircleWire(oc, { x: 2, y: 0, z: 15 }, { x: 0, y: 0, z: 1 }, 4, scope);
      const holeZ30 = makeCircleWire(oc, { x: 2, y: 0, z: 30 }, { x: 0, y: 0, z: 1 }, 3, scope);

      // A1. 實體帶內孔多截面放樣
      const hollowSolidRes = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: outZ0, isClosed: true, holeWires: [holeZ0] },
          { wire: outZ15, isClosed: true, holeWires: [holeZ15] },
          { wire: outZ30, isClosed: true, holeWires: [holeZ30] },
        ],
        isSolid: true,
      });
      const hollowSolid = scope.track(hollowSolidRes.shape);
      expect(isBRepValid(oc, hollowSolid, scope)).toBe(true);
      expect(countByEnum(oc, hollowSolid, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(1);
      expect(hollowSolidRes.preservedHoleCount).toBe(1);

      // 對照外殼無孔體積，驗證孔洞真實貫穿而非封孔（差異 ≈ 內孔圓台體積）
      const outerOnlyRes = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: outZ0, isClosed: true },
          { wire: outZ15, isClosed: true },
          { wire: outZ30, isClosed: true },
        ],
        isSolid: true,
      });
      const outerOnlySolid = scope.track(outerOnlyRes.shape);
      const outerVol = measureVolume(oc, outerOnlySolid, scope);
      const hollowVol = measureVolume(oc, hollowSolid, scope);
      // 內孔為兩段圓台 (R=5->4 h=15, R=4->3 h=15)，體積約 15*π/3*(25+20+16 + 16+12+9) ≈ 1539.38 mm³
      const expectedHoleVol =
        ((15 * Math.PI) / 3) * (25 + 20 + 16 + 16 + 12 + 9);
      expect(Math.abs(outerVol - hollowVol - expectedHoleVol) / expectedHoleVol).toBeLessThan(0.05);
      // 獨立貫穿探針：孔軸沿線必須全數位於實體外（防靜默封孔）
      expect(() =>
        verifyHollowLoftNoSealedHoles(oc, hollowSolid, [[holeZ0, holeZ15, holeZ30]], scope)
      ).not.toThrow();

      // A2. 曲面帶內孔多截面放樣（無實體，同時保留外牆與內孔壁面）
      const hollowSurfRes = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: outZ0, isClosed: true, holeWires: [holeZ0] },
          { wire: outZ15, isClosed: true, holeWires: [holeZ15] },
          { wire: outZ30, isClosed: true, holeWires: [holeZ30] },
        ],
        isSolid: false,
      });
      const hollowSurf = scope.track(hollowSurfRes.shape);
      expect(isBRepValid(oc, hollowSurf, scope)).toBe(true);
      expect(countByEnum(oc, hollowSurf, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(0);
      expect(hollowSurfRes.preservedHoleCount).toBe(1);
      const surfArea = measureSurfaceArea(oc, hollowSurf, scope);
      // 外側壁面面積 > 2000 mm² 且內孔壁面面積 > 700 mm²，總面積必 > 2800 mm²
      expect(surfArea).toBeGreaterThan(2800);

      // ----- (B) 反向截面自動修正不扭轉（外環反向 + 內環反向）-----
      const outZ15Rev = makeCircleWire(oc, { x: 0, y: 0, z: 15 }, { x: 0, y: 0, z: 1 }, 12, scope, true);
      const holeZ15Rev = makeCircleWire(oc, { x: 2, y: 0, z: 15 }, { x: 0, y: 0, z: 1 }, 4, scope, true);
      const reversedRes = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: outZ0, isClosed: true, holeWires: [holeZ0] },
          { wire: outZ15Rev, isClosed: true, holeWires: [holeZ15Rev] },
          { wire: outZ30, isClosed: true, holeWires: [holeZ30] },
        ],
        isSolid: true,
      });
      const reversedSolid = scope.track(reversedRes.shape);
      expect(isBRepValid(oc, reversedSolid, scope)).toBe(true);
      expect(reversedRes.preservedHoleCount).toBe(1);
      const reversedVol = measureVolume(oc, reversedSolid, scope);
      expect(Math.abs(reversedVol - hollowVol) / hollowVol).toBeLessThan(0.01);
      expect(() =>
        verifyHollowLoftNoSealedHoles(oc, reversedSolid, [[holeZ0, holeZ15Rev, holeZ30]], scope)
      ).not.toThrow();

      // ----- (C) 中心線 ＋ 多導引線組合（實體與曲面，含帶內孔）-----
      // 兩端圓心位於 (0,0,0) 與 (0,0,30)，中心線於中段彎向 +X 偏移 3 mm，同時兩條外導引線跟隨中心線彎曲
      const cSec0 = makeCircleWire(oc, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 12, scope);
      const cSec1 = makeCircleWire(oc, { x: 0, y: 0, z: 30 }, { x: 0, y: 0, z: 1 }, 12, scope);
      const cHole0 = makeCircleWire(oc, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 4, scope);
      const cHole1 = makeCircleWire(oc, { x: 0, y: 0, z: 30 }, { x: 0, y: 0, z: 1 }, 4, scope);

      const centerDispX = (z: number): number => 3.0 * Math.sin((Math.PI * z) / 30);
      const makeCurveByOffset = (ox: number, oy: number): TopoDS_Wire => {
        const pts: Vector3D[] = [];
        for (let k = 0; k <= 10; k++) {
          const z = (30 * k) / 10;
          pts.push({ x: centerDispX(z) + ox, y: oy, z });
        }
        return makeSmoothBSplineWire(oc, pts, scope);
      };
      const centerlineWire = makeCurveByOffset(0, 0);
      const clGuide1 = makeCurveByOffset(12, 0);
      const clGuide2 = makeCurveByOffset(-12, 0);

      // C1. 實體：中心線 + 雙導引線 + 內孔
      const clMultiSolidRes = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: cSec0, isClosed: true, holeWires: [cHole0] },
          { wire: cSec1, isClosed: true, holeWires: [cHole1] },
        ],
        centerlineWire,
        guideWires: [clGuide1, clGuide2],
        isSolid: true,
        maxGuideResidualToleranceMm: 0.05,
      });
      const clMultiSolid = scope.track(clMultiSolidRes.shape);
      expect(isBRepValid(oc, clMultiSolid, scope)).toBe(true);
      expect(clMultiSolidRes.preservedHoleCount).toBe(1);
      expect(clMultiSolidRes.maxGuideResidualMm).toBeLessThan(0.05);
      // 驗證彎曲內孔於中段跟隨中心線偏移 (x=3, y=0, z=15) 處為空心（非封孔）
      expect(() =>
        verifyHollowLoftNoSealedHoles(
          oc,
          clMultiSolid,
          [[cHole0, cHole1]],
          scope,
          (_segIdx, t) => ({ x: 3.0 * Math.sin(Math.PI * t), y: 0, z: 0 })
        )
      ).not.toThrow();

      // C2. 曲面：中心線 + 雙導引線 + 內孔
      const clMultiSurfRes = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: cSec0, isClosed: true, holeWires: [cHole0] },
          { wire: cSec1, isClosed: true, holeWires: [cHole1] },
        ],
        centerlineWire,
        guideWires: [clGuide1, clGuide2],
        isSolid: false,
        maxGuideResidualToleranceMm: 0.05,
      });
      const clMultiSurf = scope.track(clMultiSurfRes.shape);
      expect(isBRepValid(oc, clMultiSurf, scope)).toBe(true);
      expect(countByEnum(oc, clMultiSurf, oc.TopAbs_ShapeEnum.TopAbs_SOLID, scope)).toBe(0);
      expect(clMultiSurfRes.preservedHoleCount).toBe(1);
      expect(clMultiSurfRes.maxGuideResidualMm).toBeLessThan(0.05);

      // ----- (D) 不支援或無法保留導引／內環條件時必須明確拒絕（不得封孔或扭轉）-----
      // D1. 內孔數量不一致（截面 0 有 1 孔，截面 1 無孔）→ 拒絕，不得靜默封孔
      expect(() =>
        makeGuidedTangentLoft(oc, {
          sections: [
            { wire: outZ0, isClosed: true, holeWires: [holeZ0] },
            { wire: outZ30, isClosed: true, holeWires: [] },
          ],
          isSolid: true,
        })
      ).toThrow(/內孔|內環|數量|一致|封孔/);

      // D2. 帶內孔截面與點截面 (Vertex) 混用 → 拒絕，不得靜默封孔
      const apexVertex = scope.track(
        scope.track(
          new oc.BRepBuilderAPI_MakeVertex(scope.track(new oc.gp_Pnt_3(0, 0, 35)))
        ).Vertex()
      );
      expect(() =>
        makeGuidedTangentLoft(oc, {
          sections: [
            { wire: outZ0, isClosed: true, holeWires: [holeZ0] },
            { wire: outZ15, isClosed: true, holeWires: [holeZ15] },
            { vertex: apexVertex, isClosed: true },
          ],
          isSolid: true,
        })
      ).toThrow(/內孔|內環|點截面|Vertex|不支援/);

      // D3. 閉合環形放樣 (isClosed=true) 搭配導引線 → 明確拒絕
      expect(() =>
        makeGuidedTangentLoft(oc, {
          sections: [
            { wire: cSec0, isClosed: true },
            { wire: cSec1, isClosed: true },
          ],
          guideWires: [clGuide1],
          isClosed: true,
          isSolid: true,
        })
      ).toThrow(/閉合|isClosed|導引|不支援/);

      // D4. 閉合環形放樣 (isClosed=true) 搭配中心線 → 明確拒絕
      expect(() =>
        makeGuidedTangentLoft(oc, {
          sections: [
            { wire: cSec0, isClosed: true },
            { wire: cSec1, isClosed: true },
          ],
          centerlineWire,
          isClosed: true,
          isSolid: true,
        })
      ).toThrow(/閉合|isClosed|中心線|不支援/);

      // D5. 未穿刺截面之孤立導引線 → 明確拒絕
      const detachedGuide = makePolylineWire(
        oc,
        [
          { x: 50, y: 50, z: 0 },
          { x: 50, y: 50, z: 30 },
        ],
        scope
      );
      expect(() =>
        makeGuidedTangentLoft(oc, {
          sections: [
            { wire: cSec0, isClosed: true },
            { wire: cSec1, isClosed: true },
          ],
          guideWires: [detachedGuide],
          isSolid: true,
        })
      ).toThrow(/穿刺|接觸|導引|距離/);

      // D6. 帶內孔多截面基礎放樣 makeLoftToolShape 遇孔數不匹配 → 同樣拒絕不封孔
      const skLoftA: SketchFeature = {
        id: 'sk-l02-a',
        name: 'LoftHollowA',
        type: 'SKETCH',
        supportPlaneId: PLANE_XY.id,
        plane: PLANE_XY,
        entities: {
          outer: { id: 'outer', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 14, isConstruction: false },
          inner: { id: 'inner', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5, isConstruction: false },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      const planeZ25: SketchPlaneDefinition = {
        ...PLANE_XY,
        id: 'plane-z25',
        name: 'Z25',
        origin: { x: 0, y: 0, z: 25 },
      };
      const skLoftB: SketchFeature = {
        id: 'sk-l02-b',
        name: 'LoftSolidB',
        type: 'SKETCH',
        supportPlaneId: planeZ25.id,
        plane: planeZ25,
        entities: {
          outer: { id: 'outer', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
        },
        constraints: {},
        isVisible: true,
        isSuppressed: false,
      };
      expect(() =>
        makeLoftToolShape(
          oc,
          {
            loft: {
              id: 'loft-l02-mismatch',
              name: 'HollowMismatch',
              type: 'LOFT',
              operation: 'ADD',
              sections: [
                { refType: 'SKETCH', refId: skLoftA.id },
                { refType: 'SKETCH', refId: skLoftB.id },
              ],
              isSolid: true,
              isRuled: false,
              isClosed: false,
              isVisible: true,
              isSuppressed: false,
            },
            allFeatures: [skLoftA, skLoftB],
            evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([
              [skLoftA.id, PLANE_XY],
              [skLoftB.id, planeZ25],
            ]),
          },
          scope
        )
      ).toThrow(/內孔|內環|數量|一致|封孔/);

      console.log(
        `[S5-8 L02] hollowSolidVol=${hollowVol.toFixed(1)}mm3(outer=${outerVol.toFixed(1)}), ` +
          `reversedVol=${reversedVol.toFixed(1)}mm3, hollowSurfArea=${surfArea.toFixed(1)}mm2, ` +
          `cl+2guidesRes(solid/surf)=${clMultiSolidRes.maxGuideResidualMm.toFixed(4)}/${clMultiSurfRes.maxGuideResidualMm.toFixed(4)}mm`
      );
    } finally {
      scope.dispose();
    }
  }, 60_000);

  // ==========================================================================
  // WASM 記憶體零洩漏：暖機後連續多輪 D/S/L 正常與失敗（含例外／回滾）重算
  // ==========================================================================
  it('WASM 記憶體零洩漏：暖機後連續 10 輪 D/S/L 正常＋失敗（含例外注入與雙側回滾）重算，HEAPU8 增量 === 0 bytes', async () => {
    const freshOc = await loadFreshOCCT();
    ensureCompoundConstructors(freshOc);

    const getHeapByteLength = (): number => {
      const heap = (freshOc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      if (!heap) {
        throw new Error('FRESH_OCCT_HEAPU8_UNAVAILABLE');
      }
      return heap.byteLength;
    };

    const runOneMixedCycle = (): void => {
      const iterScope = new OCCTScope();
      const ocRec = freshOc as unknown as Record<string, unknown>;
      const origSection3 = ocRec['BRepAlgoAPI_Section_3'];
      try {
        // 1. D01 正常雙側拔模 + D02 第二側缺面原子回滾失敗路徑
        const box = makeBoxSolid(freshOc, 0, 0, 0, 40, 20, 20, iterScope);
        const skZ10: SketchFeature = {
          id: 'sk-mem-z10',
          name: 'MemParting',
          type: 'SKETCH',
          isVisible: true,
          isSuppressed: false,
          supportPlaneId: 'plane-xz',
          plane: PLANE_XZ,
          entities: {
            l1: { id: 'l1', type: 'LINE', start: { x: -10, y: 10 }, end: { x: 50, y: 10 }, isConstruction: false },
          },
          constraints: {},
        };
        const draftFeat: DraftFeature = {
          id: 'draft-mem',
          name: 'MemDraft',
          type: 'DRAFT',
          isVisible: true,
          isSuppressed: false,
          targetFaces: [],
          neutralPlaneRef: 'plane-front',
          pullDirectionRef: 'axis-z',
          angle: 6,
          draftMode: 'PARTING_LINE',
          partingSketchId: skZ10.id,
          allowFaceSplit: true,
          bothSidesMode: 'ASYMMETRIC',
          angle2: 10,
        };
        const draftOk = makeDraft(
          freshOc,
          {
            draft: draftFeat,
            baseShape: box,
            allFeatures: [skZ10, draftFeat],
            evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
            evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skZ10.id, PLANE_XZ]]),
          },
          iterScope
        );
        iterScope.track(draftOk.resultSolid);

        // 回滾失敗路徑
        try {
          makePartingDraftWithAtomicHooks(
            freshOc,
            {
              draft: draftFeat,
              baseShape: box,
              allFeatures: [skZ10, draftFeat],
              evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([['plane-front', PLANE_XY]]),
              evaluatedSketchPlanes: new Map<string, SketchPlaneDefinition>([[skZ10.id, PLANE_XZ]]),
            },
            iterScope,
            {
              filterSideTargets: (side, entries) => (side === 'LOWER' ? entries.slice(1) : entries),
            }
          );
        } catch {
          // expected rollback
        }

        // 2. S01 正常 R6 曲面掃掠 + S01 R12 曲率拒絕 + S02 例外注入失敗
        const arcR10 = makeXYArcWire(freshOc, { x: 0, y: 10, z: 0 }, 10, -Math.PI / 2, 0, iterScope);
        const arcProfR6 = makeYZOpenArcWire(freshOc, { x: 0, y: 0, z: 0 }, 6, -Math.PI / 2, Math.PI / 2, iterScope);
        const surfOk = makeSurfaceSweep(freshOc, {
          profiles: [{ wire: arcProfR6, isClosed: false }],
          spineWire: arcR10,
          previewMode: false,
          enableCurvatureCheck: true,
          enableSelfIntersectionCheck: true,
        });
        iterScope.track(surfOk.shape);

        const arcProfR12 = makeYZOpenArcWire(freshOc, { x: 0, y: 0, z: 0 }, 12, -Math.PI / 2, Math.PI / 2, iterScope);
        try {
          makeSurfaceSweep(freshOc, {
            profiles: [{ wire: arcProfR12, isClosed: false }],
            spineWire: arcR10,
            previewMode: false,
            enableCurvatureCheck: true,
            enableSelfIntersectionCheck: true,
          });
        } catch {
          // expected curvature rejection
        }

        ocRec['BRepAlgoAPI_Section_3'] = class MemThrowSection {
          constructor() {
            throw new Error('MEM_CYCLE_SECTION_ERR');
          }
        };
        try {
          makeSurfaceSweep(freshOc, {
            profiles: [{ wire: arcProfR6, isClosed: false }],
            spineWire: arcR10,
            previewMode: false,
            enableCurvatureCheck: true,
            enableSelfIntersectionCheck: true,
          });
        } catch {
          // expected INCOMPLETE rejection
        } finally {
          ocRec['BRepAlgoAPI_Section_3'] = origSection3;
        }

        // 3. L01/L02 正常帶內孔導引放樣 + 失敗拒絕（孔數不匹配）
        const s0 = makeCircleWire(freshOc, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 12, iterScope);
        const s1 = makeCircleWire(freshOc, { x: 0, y: 0, z: 20 }, { x: 0, y: 0, z: 1 }, 10, iterScope);
        const h0 = makeCircleWire(freshOc, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, 4, iterScope);
        const h1 = makeCircleWire(freshOc, { x: 0, y: 0, z: 20 }, { x: 0, y: 0, z: 1 }, 3, iterScope);
        const g1 = makePolylineWire(
          freshOc,
          [
            { x: 12, y: 0, z: 0 },
            { x: 10, y: 0, z: 20 },
          ],
          iterScope
        );
        const loftOk = makeGuidedTangentLoft(freshOc, {
          sections: [
            { wire: s0, isClosed: true, holeWires: [h0] },
            { wire: s1, isClosed: true, holeWires: [h1] },
          ],
          guideWires: [g1],
          isSolid: true,
          maxGuideResidualToleranceMm: 0.05,
        });
        iterScope.track(loftOk.shape);

        try {
          makeGuidedTangentLoft(freshOc, {
            sections: [
              { wire: s0, isClosed: true, holeWires: [h0] },
              { wire: s1, isClosed: true, holeWires: [] },
            ],
            isSolid: true,
          });
        } catch {
          // expected hole mismatch rejection
        }
      } finally {
        ocRec['BRepAlgoAPI_Section_3'] = origSection3;
        iterScope.dispose();
      }
    };

    // 暖機 3 輪穩定 Emscripten allocator free-list
    for (let w = 0; w < 3; w++) {
      runOneMixedCycle();
    }
    const heapBefore = getHeapByteLength();

    // 連續 10 輪完整 D/S/L 正常＋失敗＋回滾＋例外注入循環
    const ROUNDS = 10;
    for (let r = 0; r < ROUNDS; r++) {
      runOneMixedCycle();
    }
    const heapAfter = getHeapByteLength();
    const heapDelta = heapAfter - heapBefore;

    console.log(
      `[S5-8 WASM-MEM] rounds=${ROUNDS} heapBefore=${heapBefore} heapAfter=${heapAfter} delta=${heapDelta} bytes`
    );
    expect(heapDelta).toBe(0);
  }, 120_000);
});
