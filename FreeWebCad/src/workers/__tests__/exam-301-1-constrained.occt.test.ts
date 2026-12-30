/**
 * 階段 1B：無頭全約束驗證測試 — 試題 15200-1060301 1/3 (水龍頭把手)
 * File: FreeWebCad/src/workers/__tests__/exam-301-1-constrained.occt.test.ts
 *
 * 驗證目標：
 * 1. 針對 Exam 301-1 全部 9 份草圖（Stage 1 草圖1~3、Stage 2 草圖4~7、Stage 3 草圖8~9）
 *    建立真實幾何約束（COINCIDENT / HORIZONTAL / VERTICAL / CONCENTRIC / TANGENT）
 *    與 SmartDimension 尺寸約束（DISTANCE / DISTANCE_X / DISTANCE_Y / DIAMETER），禁用非原點 FIXED。
 * 2. 對所有草圖施加真實初始座標擾動（±0.3 ~ ±0.5 mm），透過專案正式 PlaneGCSSolver WASM 進行無頭求解，
 *    嚴格驗證每一份草圖皆滿足：
 *    - status === 'FULLY_CONSTRAINED'
 *    - dof === 0
 *    - conflictingConstraints.length === 0
 *    - redundantConstraints.length === 0 且 partiallyRedundantConstraints.length === 0
 *    - 封閉輪廓未斷開（extractOpenProfileDetails === 0、相鄰端點殘差 < 1e-6 mm）
 *    - 封閉輪廓未翻轉或自交（computeSketchDiagnostics.selfIntersections === 0 且有號面積與預期同號一致）
 * 3. 將 PlaneGCS 求解後之完整帶約束草圖（含實際求解殘差）直接送入 DocumentTree + DAGEngine 執行 OCCT 建模，
 *    對齊標準檔 301-1-1.stp / 301-1-2.stp / 301-1-3.stp 之 solids / faces / 曲面分類 / volume / sortedSpans。
 * 4. 支援環境變數 EXPORT_WCAD=1（或指定路徑如 EXPORT_WCAD=docs/handoff/exam-301-1-constrained.wcad）
 *    透過專案正式 WCADWriter.serialize 將含完整約束與細分網格快取之 DocumentTree 匯出為 .wcad 檔，
 *    並以 WCADReader.deserialize 驗證往返完整性。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  DatumPlaneFeature,
  SketchFeature,
  PadFeature,
  PocketFeature,
  SweepFeature,
  BooleanFeature,
  ThickSolidFeature,
  FilletFeature,
  GrooveFeature,
  SurfaceOffsetFeature,
  CutWithSurfaceFeature,
  VariableFilletEdgeSpec,
} from '../../types/features';
import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchConstraint,
  SketchPlaneDefinition,
  SketchSolveResult,
} from '../../types/sketch';
import { TopoSubShapeRef } from '../../types/tnp';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
} from '../../utils/sketchPlaneMath';
import { computeOffsetDatumPlane } from '../../utils/datumPlanes';
import { computeSketchDiagnostics } from '../../viewport/SketchDiagnostics';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { WCADReader } from '../../io/wcad/WCADReader';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape, tesselateShape } from '../cad/operations/tesselate';
import { extractOpenProfileDetails } from '../cad/operations/wireEdge/sketchLoopBuilder2D';
import { readStepStream } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';

interface StepMetrics {
  solids: number;
  faces: number;
  planes: number;
  cylinders: number;
  cones: number;
  tori: number;
  bsplines: number;
  revolutions: number;
  volume: number;
  sortedSpans: [number, number, number];
}

interface FaceDescriptor {
  index: number;
  surfType: OcctEnumToken | number;
  area: number;
  centroid: { x: number; y: number; z: number };
  min: { x: number; y: number; z: number };
  max: { x: number; y: number; z: number };
  radius?: number;
  majorRadius?: number;
  minorRadius?: number;
  normal?: { x: number; y: number; z: number };
}

interface EdgeDescriptor {
  index: number;
  curveType: OcctEnumToken | number;
  length: number;
  pStart: { x: number; y: number; z: number };
  pMid: { x: number; y: number; z: number };
  pEnd: { x: number; y: number; z: number };
  radius?: number;
}

interface ConstrainedSketchCheck {
  sketch: SketchFeature;
  solveResult: SketchSolveResult;
  signedArea: number;
  maxGap: number;
}

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

// 名義工程常數（僅用於施加 ±0.3 ~ ±0.5 mm 擾動之初猜與預期面積對照；最終座標 100% 由 PlaneGCS 求解產生）
const NOMINAL_X_ARC_CENTER = -26 + Math.sqrt(210 * 210 - 184 * 184); // ≈ 75.212647427
const NOMINAL_Y_ARC_CENTER = -164;
const NOMINAL_X_PATH_RIGHT = 100;
const NOMINAL_Y_PATH_RIGHT =
  NOMINAL_Y_ARC_CENTER + Math.sqrt(210 * 210 - (NOMINAL_X_PATH_RIGHT - NOMINAL_X_ARC_CENTER) ** 2);
const NOMINAL_Y_SIDE_TOP = -54 + Math.sqrt(100 * 100 - 30 * 30);
const NOMINAL_Y_SIDE_BOT = -54 + Math.sqrt(94 * 94 - 30 * 30);
const NOMINAL_X_NECK_TANGENT = Math.sqrt(26 * 26 - 20 * 20);
const NOMINAL_X_TIP_CORNER = -10 + Math.sqrt(100 * 100 - 12.5 * 12.5);
const NOMINAL_XC5 = -Math.sqrt(19 * 19 - 7 * 7);
const NOMINAL_T24 = Math.atan2(7, NOMINAL_XC5);
const NOMINAL_X24_TOP = 24 * Math.cos(NOMINAL_T24);
const NOMINAL_Y24_TOP = 24 * Math.sin(NOMINAL_T24);

// =============================================================================
// OCCT 幾何量測與 STEP 對齊輔助函式
// =============================================================================

function measureSolidMetrics(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): {
  volume: number;
  sortedSpans: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
} {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = props.Mass();

    scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.05, false, 0.2, false));
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (exp.More()) {
      const f = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
      const loc = scope.track(new oc.TopLoc_Location_1());
      const tri = scope.track(oc.BRep_Tool.Triangulation(f, loc));
      if (!tri.IsNull()) {
        const t = tri.get();
        const trsf = scope.track(loc.Transformation());
        const n = t.NbNodes();
        for (let i = 1; i <= n; i++) {
          const p = scope.track(scope.track(t.Node(i)).Transformed(trsf));
          const x = p.X();
          const y = p.Y();
          const z = p.Z();
          if (x < min[0]) min[0] = x;
          if (x > max[0]) max[0] = x;
          if (y < min[1]) min[1] = y;
          if (y > max[1]) max[1] = y;
          if (z < min[2]) min[2] = z;
          if (z > max[2]) max[2] = z;
        }
      }
      exp.Next();
    }
    const spans: [number, number, number] = [
      max[0] - min[0],
      max[1] - min[1],
      max[2] - min[2],
    ];
    spans.sort((a, b) => a - b);
    return { volume, sortedSpans: spans, min, max };
  } finally {
    scope.dispose();
  }
}

function inspectFaces(oc: OpenCascadeInstance, shape: TopoDS_Shape): FaceDescriptor[] {
  const scope = new OCCTScope();
  try {
    const subIdx = buildSubShapeIndex(oc, shape, scope);
    const out: FaceDescriptor[] = [];
    for (let i = 0; i < subIdx.faceCount; i++) {
      const f = scope.track(oc.TopoDS.Face_1(getSubShape(oc, subIdx, 'FACE', i)));
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
      const st = getOcctEnumToken(surf.GetType()) ?? -1;
      const gp = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(f, gp, false, false);
      const com = scope.track(gp.CentreOfMass());

      scope.track(new oc.BRepMesh_IncrementalMesh_2(f, 0.1, false, 0.5, false));
      const loc = scope.track(new oc.TopLoc_Location_1());
      const tri = scope.track(oc.BRep_Tool.Triangulation(f, loc));
      const min = { x: Infinity, y: Infinity, z: Infinity };
      const max = { x: -Infinity, y: -Infinity, z: -Infinity };
      if (!tri.IsNull()) {
        const t = tri.get();
        const trsf = scope.track(loc.Transformation());
        for (let k = 1; k <= t.NbNodes(); k++) {
          const p = scope.track(scope.track(t.Node(k)).Transformed(trsf));
          if (p.X() < min.x) min.x = p.X();
          if (p.X() > max.x) max.x = p.X();
          if (p.Y() < min.y) min.y = p.Y();
          if (p.Y() > max.y) max.y = p.Y();
          if (p.Z() < min.z) min.z = p.Z();
          if (p.Z() > max.z) max.z = p.Z();
        }
      }

      const desc: FaceDescriptor = {
        index: i,
        surfType: st,
        area: gp.Mass(),
        centroid: { x: com.X(), y: com.Y(), z: com.Z() },
        min,
        max,
      };
      if (st === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) && surf.Cylinder) {
        const cyl = scope.track(surf.Cylinder());
        desc.radius = cyl.Radius();
      } else if (st === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Torus) && surf.Torus) {
        const tor = scope.track(surf.Torus());
        desc.majorRadius = tor.MajorRadius();
        desc.minorRadius = tor.MinorRadius();
      } else if (st === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane)) {
        const pln = scope.track(surf.Plane());
        const pos = scope.track(pln.Position());
        const dir = scope.track(pos.Direction());
        desc.normal = { x: dir.X(), y: dir.Y(), z: dir.Z() };
      }
      out.push(desc);
    }
    return out;
  } finally {
    scope.dispose();
  }
}

function inspectEdges(oc: OpenCascadeInstance, shape: TopoDS_Shape): EdgeDescriptor[] {
  const scope = new OCCTScope();
  try {
    const subIdx = buildSubShapeIndex(oc, shape, scope);
    const out: EdgeDescriptor[] = [];
    for (let i = 0; i < subIdx.edgeCount; i++) {
      const e = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, subIdx, 'EDGE', i)));
      const curve = scope.track(new oc.BRepAdaptor_Curve_2(e));
      const ct = getOcctEnumToken(curve.GetType()) ?? -1;
      const u1 = curve.FirstParameter();
      const u2 = curve.LastParameter();
      const p1 = scope.track(curve.Value(u1));
      const pm = scope.track(curve.Value((u1 + u2) * 0.5));
      const p2 = scope.track(curve.Value(u2));
      const gp = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(e, gp, false, false);
      const desc: EdgeDescriptor = {
        index: i,
        curveType: ct,
        length: gp.Mass(),
        pStart: { x: p1.X(), y: p1.Y(), z: p1.Z() },
        pMid: { x: pm.X(), y: pm.Y(), z: pm.Z() },
        pEnd: { x: p2.X(), y: p2.Y(), z: p2.Z() },
      };
      if (ct === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle) && curve.Circle) {
        const circ = scope.track(curve.Circle());
        desc.radius = circ.Radius();
      }
      out.push(desc);
    }
    return out;
  } finally {
    scope.dispose();
  }
}

function parseStepTextCounts(
  stepData: string | Uint8Array
): Omit<StepMetrics, 'volume' | 'sortedSpans'> {
  const stepStr = typeof stepData === 'string' ? stepData : Buffer.from(stepData).toString('utf8');
  const count = (re: RegExp) => (stepStr.match(re) || []).length;
  return {
    solids: count(/MANIFOLD_SOLID_BREP/g),
    faces: count(/ADVANCED_FACE/g),
    planes: count(/PLANE\s*\(/g),
    cylinders: count(/CYLINDRICAL_SURFACE\s*\(/g),
    cones: count(/CONICAL_SURFACE\s*\(/g),
    tori: count(/TOROIDAL_SURFACE\s*\(/g),
    bsplines: count(/B_SPLINE_SURFACE/g),
    revolutions: count(/SURFACE_OF_REVOLUTION\s*\(/g),
  };
}

function measureStepBytes(oc: OpenCascadeInstance, stepData: string | Uint8Array): StepMetrics {
  const bytes = typeof stepData === 'string' ? Buffer.from(stepData, 'utf8') : stepData;
  const counts = parseStepTextCounts(bytes);
  const shape = readStepStream(oc, new Uint8Array(bytes));
  try {
    const { volume, sortedSpans } = measureSolidMetrics(oc, shape);
    const faces = inspectFaces(oc, shape);
    let planes = 0;
    let cylinders = 0;
    let cones = 0;
    let tori = 0;
    let bsplines = 0;
    let revolutions = 0;
    const planeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
    const cylVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder);
    const coneVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cone);
    const torusVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Torus);
    const bspVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface);
    const bezVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BezierSurface);
    const offVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_OffsetSurface);
    const revVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_SurfaceOfRevolution);
    for (const f of faces) {
      if (f.surfType === planeVal) planes++;
      else if (f.surfType === cylVal) cylinders++;
      else if (f.surfType === coneVal) cones++;
      else if (f.surfType === torusVal) tori++;
      else if (f.surfType === bspVal || f.surfType === bezVal || f.surfType === offVal) bsplines++;
      else if (f.surfType === revVal) revolutions++;
    }
    return {
      solids: counts.solids,
      faces: faces.length,
      planes,
      cylinders,
      cones,
      tori,
      bsplines,
      revolutions,
      volume,
      sortedSpans,
    };
  } finally {
    shape.delete();
  }
}

function measureGroundTruthStep(oc: OpenCascadeInstance, filename: string): StepMetrics {
  const filePath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const buf = fs.readFileSync(filePath);
  return measureStepBytes(oc, new Uint8Array(buf));
}

function makeFaceRef(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceId: string,
  faceIndex: number
): TopoSubShapeRef {
  const scope = new OCCTScope();
  try {
    return createTopoSubShapeRef(oc, shape, 'FACE', faceIndex, sourceId, `${sourceId}:Face`, scope);
  } finally {
    scope.dispose();
  }
}

function makeEdgeRef(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceId: string,
  edgeIndex: number
): TopoSubShapeRef {
  const scope = new OCCTScope();
  try {
    return createTopoSubShapeRef(oc, shape, 'EDGE', edgeIndex, sourceId, `${sourceId}:Edge`, scope);
  } finally {
    scope.dispose();
  }
}

function makeDoc(id: string, features: FeatureNode[]): DocumentTree {
  return {
    id,
    name: 'Exam-301-1-Constrained',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: '水龍頭把手',
        placement: DEFAULT_PLACEMENT,
        tipFeatureId: features[features.length - 1]?.id ?? '',
        features,
      },
    ],
  };
}

// =============================================================================
// 草圖圖元與約束建構工具 + PlaneGCS 嚴格求解斷言閘門
// =============================================================================

function makeLine(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  isConstruction = false
): SketchLineEntity {
  return { id, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, isConstruction };
}

function makeCircle(
  id: string,
  cx: number,
  cy: number,
  radius: number,
  isConstruction = false
): SketchCircleEntity {
  return { id, type: 'CIRCLE', center: { x: cx, y: cy }, radius, isConstruction };
}

function makeArcByStartEnd(
  id: string,
  cx: number,
  cy: number,
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  ccw = true,
  isConstruction = false
): SketchArcEntity {
  const radius = Math.hypot(sx - cx, sy - cy);
  let startAngle = Math.atan2(sy - cy, sx - cx);
  let endAngle = Math.atan2(ey - cy, ex - cx);
  if (ccw) {
    while (endAngle <= startAngle) endAngle += Math.PI * 2;
  } else {
    while (endAngle >= startAngle) endAngle -= Math.PI * 2;
  }
  return { id, type: 'ARC', center: { x: cx, y: cy }, radius, startAngle, endAngle, isConstruction };
}

function addConstraint(
  map: Record<string, SketchConstraint>,
  c: Omit<SketchConstraint, 'isDriving'> & { isDriving?: boolean }
): void {
  if (map[c.id]) {
    throw new Error(`Duplicate constraint id: ${c.id}`);
  }
  map[c.id] = {
    isActive: true,
    ...c,
    isDriving: c.isDriving ?? true,
  };
}

function computeClosedPolygonSignedArea(points: Point2D[]): number {
  let area2 = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2 * 0.5;
}

function assertLoopChainClosed(
  entities: Record<string, SketchEntity>,
  orderedIds: string[],
  maxTol = 1e-6
): number {
  const getEnd = (ent: SketchEntity, which: 0 | 1): Point2D => {
    if (ent.type === 'LINE') return which === 0 ? ent.start : ent.end;
    if (ent.type === 'ARC') {
      const ang = which === 0 ? ent.startAngle : ent.endAngle;
      return {
        x: ent.center.x + ent.radius * Math.cos(ang),
        y: ent.center.y + ent.radius * Math.sin(ang),
      };
    }
    throw new Error(`Unsupported loop entity type: ${ent.type}`);
  };

  let maxGap = 0;
  for (let i = 0; i < orderedIds.length; i++) {
    const curr = entities[orderedIds[i]];
    const next = entities[orderedIds[(i + 1) % orderedIds.length]];
    const c0 = getEnd(curr, 0);
    const c1 = getEnd(curr, 1);
    const n0 = getEnd(next, 0);
    const n1 = getEnd(next, 1);
    const d = Math.min(
      Math.hypot(c1.x - n0.x, c1.y - n0.y),
      Math.hypot(c1.x - n1.x, c1.y - n1.y),
      Math.hypot(c0.x - n0.x, c0.y - n0.y),
      Math.hypot(c0.x - n1.x, c0.y - n1.y)
    );
    if (d > maxGap) maxGap = d;
  }
  expect(maxGap).toBeLessThan(maxTol);
  return maxGap;
}

function solveAndAssertFullyConstrained(
  solver: PlaneGCSSolver,
  sketchSpec: {
    id: string;
    name: string;
    supportPlaneId: string;
    plane: SketchPlaneDefinition;
    entitiesList: SketchEntity[];
    constraints: Record<string, SketchConstraint>;
    expectedClosedProfile?: boolean;
    expectedArea?: { value: number; tol: number; sign?: 1 | -1 };
    orderedLoopIds?: Array<{ id: string; reverse?: boolean }>;
  }
): ConstrainedSketchCheck {
  const initialEntities: Record<string, SketchEntity> = {};
  for (const e of sketchSpec.entitiesList) {
    initialEntities[e.id] = e;
  }

  // 嚴禁使用非原點 FIXED 偷渡
  for (const c of Object.values(sketchSpec.constraints)) {
    expect(c.type, `${sketchSpec.name} 禁止使用 FIXED 約束 (${c.id})`).not.toBe('FIXED');
  }

  const res = solver.solve(initialEntities, sketchSpec.constraints);
  const partialRedundants = res.partiallyRedundantConstraints ?? [];

  if (
    res.status !== 'FULLY_CONSTRAINED' ||
    res.dof !== 0 ||
    res.conflictingConstraints.length > 0 ||
    res.redundantConstraints.length > 0 ||
    partialRedundants.length > 0
  ) {
    console.error(`[PlaneGCS FAIL ${sketchSpec.id} (${sketchSpec.name})]`, {
      status: res.status,
      dof: res.dof,
      conflicting: res.conflictingConstraints,
      redundant: res.redundantConstraints,
      partiallyRedundant: partialRedundants,
      entityDofMap: res.entityDofMap,
    });
  }

  expect(res.status, `${sketchSpec.name} 必須完全約束 (FULLY_CONSTRAINED)`).toBe(
    'FULLY_CONSTRAINED'
  );
  expect(res.dof, `${sketchSpec.name} 自由度 DOF 必須為 0`).toBe(0);
  expect(res.conflictingConstraints, `${sketchSpec.name} 不可有衝突約束`).toEqual([]);
  expect(res.redundantConstraints, `${sketchSpec.name} 不可有過約束/冗餘約束`).toEqual([]);
  expect(partialRedundants, `${sketchSpec.name} 不可有部分冗餘約束`).toEqual([]);

  let signedArea = 0;
  let maxGap = 0;

  if (sketchSpec.expectedClosedProfile) {
    const openDetails = extractOpenProfileDetails(res.entities);
    expect(openDetails, `${sketchSpec.name} 不可出現未閉合斷開端點`).toHaveLength(0);

    const diag = computeSketchDiagnostics(res.entities);
    expect(diag.openVertices, `${sketchSpec.name} SketchDiagnostics 不可有開放端點`).toHaveLength(0);
    expect(
      diag.selfIntersections,
      `${sketchSpec.name} SketchDiagnostics 不可出現輪廓翻轉自交`
    ).toHaveLength(0);
    expect(diag.canMakeWireFace, `${sketchSpec.name} 必須判定為可成面`).toBe(true);

    if (sketchSpec.orderedLoopIds && sketchSpec.orderedLoopIds.length >= 3) {
      maxGap = assertLoopChainClosed(
        res.entities,
        sketchSpec.orderedLoopIds.map((item) => item.id),
        1e-6
      );

      const polyPts: Point2D[] = [];
      for (const item of sketchSpec.orderedLoopIds) {
        const ent = res.entities[item.id];
        if (ent.type === 'LINE') {
          polyPts.push(item.reverse ? ent.end : ent.start);
        } else if (ent.type === 'ARC') {
          const steps = 16;
          let sweep = (ent.endAngle - ent.startAngle) % (Math.PI * 2);
          if (sweep <= 0) sweep += Math.PI * 2;
          for (let s = 0; s < steps; s++) {
            const frac = item.reverse ? 1 - s / steps : s / steps;
            const a = ent.startAngle + sweep * frac;
            polyPts.push({
              x: ent.center.x + ent.radius * Math.cos(a),
              y: ent.center.y + ent.radius * Math.sin(a),
            });
          }
        }
      }
      signedArea = computeClosedPolygonSignedArea(polyPts);
      if (sketchSpec.expectedArea) {
        if (sketchSpec.expectedArea.sign) {
          expect(Math.sign(signedArea)).toBe(sketchSpec.expectedArea.sign);
        }
        expect(Math.abs(Math.abs(signedArea) - sketchSpec.expectedArea.value)).toBeLessThanOrEqual(
          sketchSpec.expectedArea.tol
        );
      }
    }
  }

  const sketch: SketchFeature = {
    id: sketchSpec.id,
    name: sketchSpec.name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: sketchSpec.supportPlaneId,
    plane: sketchSpec.plane,
    entities: res.entities,
    constraints: sketchSpec.constraints,
  };

  return { sketch, solveResult: res, signedArea, maxGap };
}

// =============================================================================
// Exam 301-1 全部 9 份全約束草圖建構器（施加 ±0.3 ~ ±0.5 mm 初始擾動）
// =============================================================================

/**
 * 草圖 1（前基準面 XY）：R210 頂拱路徑弧（1 弧 = 5 DOF）
 * - 5 個獨立約束：R=210、左端 (-26, 20)、右端 x=100、圓心 y=-164（頂點 y=46）
 */
function buildConstrainedSketch1SweepPath(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeArcByStartEnd(
      'arc-path',
      NOMINAL_X_ARC_CENTER + 0.42,
      NOMINAL_Y_ARC_CENTER - 0.38,
      NOMINAL_X_PATH_RIGHT + 0.45,
      NOMINAL_Y_PATH_RIGHT - 0.35,
      -26 - 0.4,
      20 + 0.36,
      true
    ),
  ];

  const constraints: Record<string, SketchConstraint> = {};
  addConstraint(constraints, {
    id: 'c-s1-r210',
    type: 'DISTANCE',
    targets: [{ entityId: 'arc-path' }],
    value: 210,
  });
  addConstraint(constraints, {
    id: 'c-s1-left-x',
    type: 'DISTANCE_X',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-path', subIndex: 1 }],
    value: 26,
    direction: -1,
  });
  addConstraint(constraints, {
    id: 'c-s1-left-y',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-path', subIndex: 1 }],
    value: 20,
    direction: 1,
  });
  addConstraint(constraints, {
    id: 'c-s1-right-x',
    type: 'DISTANCE_X',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-path', subIndex: 0 }],
    value: 100,
    direction: 1,
  });
  addConstraint(constraints, {
    id: 'c-s1-cy',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-path', subIndex: 2 }],
    value: 164,
    direction: -1,
  });

  const check = solveAndAssertFullyConstrained(solver, {
    id: 'sk-sweep-path',
    name: '草圖-掃出路徑',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints,
    expectedClosedProfile: false,
  });

  const arc = check.sketch.entities['arc-path'] as SketchArcEntity;
  expect(Math.abs(arc.radius - 210)).toBeLessThan(1e-7);
  expect(Math.abs(arc.center.x - NOMINAL_X_ARC_CENTER)).toBeLessThan(1e-6);
  expect(Math.abs(arc.center.y - NOMINAL_Y_ARC_CENTER)).toBeLessThan(1e-7);
  return check;
}

/**
 * 草圖 2（基準面4，右基準面偏移至草圖1頂點 X）：R100 / R94 / 6 mm 環形段封閉輪廓（18 DOF）
 * - 截面半寬採 30 mm（總寬 60 mm，大於 Ø52 軸座半徑 26 mm），避免掃出毛胚側面與 R26 圓柱在 PlaneGCS
 *   浮點微殘差下發生切線擦邊（COMMON 交集後仍精確裁切為 52.000 mm）。
 * - 4 端點重合 (8) + 2 垂直 (2) + 左右距離原點 30 (2) + 同心 (2) + R100/R94 (2) + 圓心在原點垂直線上且 y=-54 (2) = 18
 */
function buildConstrainedSketch2SweepProf(
  solver: PlaneGCSSolver,
  peakPlane: SketchPlaneDefinition
): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeArcByStartEnd(
      'arc-top',
      0.38,
      -54 + 0.44,
      30 + 0.42,
      NOMINAL_Y_SIDE_TOP - 0.36,
      -30 - 0.35,
      NOMINAL_Y_SIDE_TOP + 0.34,
      true
    ),
    makeLine(
      'line-left',
      -30 + 0.32,
      NOMINAL_Y_SIDE_TOP - 0.41,
      -30 - 0.37,
      NOMINAL_Y_SIDE_BOT + 0.39
    ),
    makeArcByStartEnd(
      'arc-bot',
      -0.34,
      -54 - 0.4,
      30 - 0.38,
      NOMINAL_Y_SIDE_BOT + 0.33,
      -30 + 0.41,
      NOMINAL_Y_SIDE_BOT - 0.37,
      true
    ),
    makeLine(
      'line-right',
      30 + 0.35,
      NOMINAL_Y_SIDE_BOT - 0.34,
      30 - 0.39,
      NOMINAL_Y_SIDE_TOP + 0.38
    ),
  ];

  const constraints: Record<string, SketchConstraint> = {};
  addConstraint(constraints, {
    id: 'c-s2-coin-tl',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'arc-top', subIndex: 1 },
      { entityId: 'line-left', subIndex: 0 },
    ],
  });
  addConstraint(constraints, {
    id: 'c-s2-coin-bl',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'line-left', subIndex: 1 },
      { entityId: 'arc-bot', subIndex: 1 },
    ],
  });
  addConstraint(constraints, {
    id: 'c-s2-coin-br',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'arc-bot', subIndex: 0 },
      { entityId: 'line-right', subIndex: 0 },
    ],
  });
  addConstraint(constraints, {
    id: 'c-s2-coin-tr',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'line-right', subIndex: 1 },
      { entityId: 'arc-top', subIndex: 0 },
    ],
  });
  addConstraint(constraints, {
    id: 'c-s2-vert-l',
    type: 'VERTICAL',
    targets: [{ entityId: 'line-left' }],
  });
  addConstraint(constraints, {
    id: 'c-s2-vert-r',
    type: 'VERTICAL',
    targets: [{ entityId: 'line-right' }],
  });
  addConstraint(constraints, {
    id: 'c-s2-dx-l',
    type: 'DISTANCE_X',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'line-left', subIndex: 0 }],
    value: 30,
    direction: -1,
  });
  addConstraint(constraints, {
    id: 'c-s2-dx-r',
    type: 'DISTANCE_X',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'line-right', subIndex: 0 }],
    value: 30,
    direction: 1,
  });
  addConstraint(constraints, {
    id: 'c-s2-conc',
    type: 'CONCENTRIC',
    targets: [{ entityId: 'arc-top' }, { entityId: 'arc-bot' }],
  });
  addConstraint(constraints, {
    id: 'c-s2-r100',
    type: 'DISTANCE',
    targets: [{ entityId: 'arc-top' }],
    value: 100,
  });
  addConstraint(constraints, {
    id: 'c-s2-r94',
    type: 'DISTANCE',
    targets: [{ entityId: 'arc-bot' }],
    value: 94,
  });
  addConstraint(constraints, {
    id: 'c-s2-cx',
    type: 'VERTICAL',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-top', subIndex: 2 }],
  });
  addConstraint(constraints, {
    id: 'c-s2-cy',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-top', subIndex: 2 }],
    value: 54,
    direction: -1,
  });

  // 環形扇區截面積 ≈ ∫_{-30}^{30} (sqrt(100²-u²) - sqrt(94²-u²)) du ≈ 366.77 mm²
  const check = solveAndAssertFullyConstrained(solver, {
    id: 'sk-sweep-prof',
    name: '草圖-掃出截面',
    supportPlaneId: 'datum-peak',
    plane: peakPlane,
    entitiesList,
    constraints,
    expectedClosedProfile: true,
    expectedArea: { value: 366.77, tol: 2.0, sign: 1 },
    orderedLoopIds: [
      { id: 'arc-top' },
      { id: 'line-left' },
      { id: 'arc-bot', reverse: true },
      { id: 'line-right' },
    ],
  });

  const arcTop = check.sketch.entities['arc-top'] as SketchArcEntity;
  expect(Math.abs(arcTop.center.x)).toBeLessThan(1e-7);
  expect(Math.abs(arcTop.center.y + 54)).toBeLessThan(1e-7);
  return check;
}

/**
 * 草圖 3（上基準面 Y=0, U=+X, V=-Z）：俯視交集外框（18 DOF）
 * - 4 端點重合 (8) + arc-hub 圓心原點 (2) + R26 (1) + 頸部 y=±20 (2)
 *   + arc-tip R100 (1) + arc-tip 圓心 (-10, 0) (2) + 尖端 y=±12.5 (2) = 18
 */
function buildConstrainedSketch3Intersect(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeArcByStartEnd(
      'arc-hub',
      0.35,
      -0.38,
      NOMINAL_X_NECK_TANGENT + 0.42,
      20 - 0.34,
      NOMINAL_X_NECK_TANGENT - 0.39,
      -20 + 0.36,
      true
    ),
    makeLine(
      'line-bot',
      NOMINAL_X_NECK_TANGENT + 0.32,
      -20 - 0.4,
      NOMINAL_X_TIP_CORNER - 0.38,
      -12.5 + 0.35
    ),
    makeArcByStartEnd(
      'arc-tip',
      -10 + 0.44,
      -0.36,
      NOMINAL_X_TIP_CORNER + 0.37,
      -12.5 - 0.33,
      NOMINAL_X_TIP_CORNER - 0.35,
      12.5 + 0.41,
      true
    ),
    makeLine(
      'line-top',
      NOMINAL_X_TIP_CORNER + 0.33,
      12.5 - 0.37,
      NOMINAL_X_NECK_TANGENT - 0.36,
      20 + 0.4
    ),
  ];

  const constraints: Record<string, SketchConstraint> = {};
  addConstraint(constraints, {
    id: 'c-s3-coin-1',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'arc-hub', subIndex: 1 },
      { entityId: 'line-bot', subIndex: 0 },
    ],
  });
  addConstraint(constraints, {
    id: 'c-s3-coin-2',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'line-bot', subIndex: 1 },
      { entityId: 'arc-tip', subIndex: 0 },
    ],
  });
  addConstraint(constraints, {
    id: 'c-s3-coin-3',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'arc-tip', subIndex: 1 },
      { entityId: 'line-top', subIndex: 0 },
    ],
  });
  addConstraint(constraints, {
    id: 'c-s3-coin-4',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'line-top', subIndex: 1 },
      { entityId: 'arc-hub', subIndex: 0 },
    ],
  });
  addConstraint(constraints, {
    id: 'c-s3-hub-orig',
    type: 'COINCIDENT',
    targets: [{ entityId: 'arc-hub', subIndex: 2 }, { entityId: 'ORIGIN' }],
  });
  addConstraint(constraints, {
    id: 'c-s3-r26',
    type: 'DISTANCE',
    targets: [{ entityId: 'arc-hub' }],
    value: 26,
  });
  addConstraint(constraints, {
    id: 'c-s3-ny-pos',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-hub', subIndex: 0 }],
    value: 20,
    direction: 1,
  });
  addConstraint(constraints, {
    id: 'c-s3-ny-neg',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-hub', subIndex: 1 }],
    value: 20,
    direction: -1,
  });
  addConstraint(constraints, {
    id: 'c-s3-r100',
    type: 'DISTANCE',
    targets: [{ entityId: 'arc-tip' }],
    value: 100,
  });
  addConstraint(constraints, {
    id: 'c-s3-tip-cx',
    type: 'DISTANCE_X',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-tip', subIndex: 2 }],
    value: 10,
    direction: -1,
  });
  addConstraint(constraints, {
    id: 'c-s3-tip-cy',
    type: 'HORIZONTAL',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-tip', subIndex: 2 }],
  });
  addConstraint(constraints, {
    id: 'c-s3-ty-pos',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-tip', subIndex: 1 }],
    value: 12.5,
    direction: 1,
  });
  addConstraint(constraints, {
    id: 'c-s3-ty-neg',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'arc-tip', subIndex: 0 }],
    value: 12.5,
    direction: -1,
  });

  // 面積 ≈ R26 大扇形 + 梯形 (x=16.61..89.22, 寬 40→25) + R100 尖端弓形 ≈ 4230 mm²
  const check = solveAndAssertFullyConstrained(solver, {
    id: 'sk-intersect',
    name: '草圖-相交輪廓',
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entitiesList,
    constraints,
    expectedClosedProfile: true,
    expectedArea: { value: 4230, tol: 40, sign: 1 },
    orderedLoopIds: [
      { id: 'arc-hub' },
      { id: 'line-bot' },
      { id: 'arc-tip' },
      { id: 'line-top' },
    ],
  });

  const arcTip = check.sketch.entities['arc-tip'] as SketchArcEntity;
  expect(Math.abs(arcTip.center.x + 10)).toBeLessThan(1e-7);
  expect(Math.abs(arcTip.center.y)).toBeLessThan(1e-7);
  return check;
}

/**
 * 通用原點同心圓全約束草圖建構器（草圖4 Ø52 / 草圖5 Ø47 / 草圖6 Ø20）
 */
function buildConstrainedOriginCircleSketch(
  solver: PlaneGCSSolver,
  id: string,
  name: string,
  circleId: string,
  diameter: number,
  perturb: { dx: number; dy: number; dr: number }
): ConstrainedSketchCheck {
  const r = diameter / 2;
  const entitiesList: SketchEntity[] = [
    makeCircle(circleId, perturb.dx, perturb.dy, r + perturb.dr),
  ];
  const constraints: Record<string, SketchConstraint> = {};
  addConstraint(constraints, {
    id: `c-${circleId}-orig`,
    type: 'COINCIDENT',
    targets: [{ entityId: circleId, subIndex: 2 }, { entityId: 'ORIGIN' }],
  });
  addConstraint(constraints, {
    id: `c-${circleId}-dia`,
    type: 'DIAMETER',
    targets: [{ entityId: circleId }],
    value: diameter,
  });

  const check = solveAndAssertFullyConstrained(solver, {
    id,
    name,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entitiesList,
    constraints,
    expectedClosedProfile: true,
  });

  const circ = check.sketch.entities[circleId] as SketchCircleEntity;
  expect(Math.hypot(circ.center.x, circ.center.y)).toBeLessThan(1e-7);
  expect(Math.abs(circ.radius - r)).toBeLessThan(1e-7);
  return check;
}

/**
 * 草圖 7（上基準面）：12×12 中心方孔（4 直線 = 16 DOF）
 */
function buildConstrainedSketch7Square12(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeLine('sq-1', -6 - 0.38, -6 + 0.35, 6 + 0.42, -6 - 0.34),
    makeLine('sq-2', 6 - 0.36, -6 + 0.41, 6 + 0.33, 6 - 0.39),
    makeLine('sq-3', 6 + 0.37, 6 + 0.32, -6 - 0.35, 6 - 0.4),
    makeLine('sq-4', -6 + 0.34, 6 - 0.36, -6 - 0.41, -6 + 0.38),
  ];

  const constraints: Record<string, SketchConstraint> = {};
  const loop = ['sq-1', 'sq-2', 'sq-3', 'sq-4'];
  for (let i = 0; i < 4; i++) {
    addConstraint(constraints, {
      id: `c-s7-coin-${i}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: loop[i], subIndex: 1 },
        { entityId: loop[(i + 1) % 4], subIndex: 0 },
      ],
    });
  }
  addConstraint(constraints, { id: 'c-s7-h1', type: 'HORIZONTAL', targets: [{ entityId: 'sq-1' }] });
  addConstraint(constraints, { id: 'c-s7-v2', type: 'VERTICAL', targets: [{ entityId: 'sq-2' }] });
  addConstraint(constraints, { id: 'c-s7-h3', type: 'HORIZONTAL', targets: [{ entityId: 'sq-3' }] });
  addConstraint(constraints, { id: 'c-s7-v4', type: 'VERTICAL', targets: [{ entityId: 'sq-4' }] });
  addConstraint(constraints, {
    id: 'c-s7-x-neg',
    type: 'DISTANCE_X',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'sq-1', subIndex: 0 }],
    value: 6,
    direction: -1,
  });
  addConstraint(constraints, {
    id: 'c-s7-x-pos',
    type: 'DISTANCE_X',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'sq-1', subIndex: 1 }],
    value: 6,
    direction: 1,
  });
  addConstraint(constraints, {
    id: 'c-s7-y-neg',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'sq-1', subIndex: 0 }],
    value: 6,
    direction: -1,
  });
  addConstraint(constraints, {
    id: 'c-s7-y-pos',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'sq-3', subIndex: 0 }],
    value: 6,
    direction: 1,
  });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-square12',
    name: '草圖-方孔12',
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entitiesList,
    constraints,
    expectedClosedProfile: true,
    expectedArea: { value: 144, tol: 0.05, sign: 1 },
    orderedLoopIds: [{ id: 'sq-1' }, { id: 'sq-2' }, { id: 'sq-3' }, { id: 'sq-4' }],
  });
}

/**
 * 草圖 8（上基準面）：頂部 0.5 mm 凹雕輪廓（4 弧 + 2 直線 = 28 DOF）
 * - 純工程圖幾何約束：R12/R24 同原點 + 兩水平邊 + 兩個 R5 內相切圓角（6 重合 + 2 原點 + 4 半徑 + 2 水平 + 6 相切 = 28 DOF）
 */
function buildConstrainedSketch8Deboss(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeArcByStartEnd('db-r12', 0.36, -0.34, 0.32, -12 - 0.38, -0.35, 12 + 0.4, true),
    makeLine('db-top', 0.38, 12 - 0.35, NOMINAL_XC5 + 0.41, 12 + 0.34),
    makeArcByStartEnd(
      'db-r5-top',
      NOMINAL_XC5 - 0.35,
      7 + 0.38,
      NOMINAL_XC5 + 0.34,
      12 - 0.36,
      NOMINAL_X24_TOP - 0.37,
      NOMINAL_Y24_TOP + 0.35,
      true
    ),
    makeArcByStartEnd(
      'db-r24',
      -0.37,
      0.39,
      NOMINAL_X24_TOP + 0.34,
      NOMINAL_Y24_TOP - 0.36,
      NOMINAL_X24_TOP - 0.38,
      -NOMINAL_Y24_TOP + 0.37,
      true
    ),
    makeArcByStartEnd(
      'db-r5-bot',
      NOMINAL_XC5 + 0.36,
      -7 - 0.35,
      NOMINAL_X24_TOP + 0.33,
      -NOMINAL_Y24_TOP - 0.34,
      NOMINAL_XC5 - 0.37,
      -12 + 0.36,
      true
    ),
    makeLine('db-bot', NOMINAL_XC5 + 0.34, -12 - 0.37, -0.36, -12 + 0.35),
  ];

  const constraints: Record<string, SketchConstraint> = {};
  const loop = ['db-r12', 'db-top', 'db-r5-top', 'db-r24', 'db-r5-bot', 'db-bot'];
  for (let i = 0; i < loop.length; i++) {
    addConstraint(constraints, {
      id: `c-s8-coin-${i}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: loop[i], subIndex: 1 },
        { entityId: loop[(i + 1) % loop.length], subIndex: 0 },
      ],
    });
  }
  addConstraint(constraints, {
    id: 'c-s8-r12-orig',
    type: 'COINCIDENT',
    targets: [{ entityId: 'db-r12', subIndex: 2 }, { entityId: 'ORIGIN' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-r24-orig',
    type: 'COINCIDENT',
    targets: [{ entityId: 'db-r24', subIndex: 2 }, { entityId: 'ORIGIN' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-r12',
    type: 'DISTANCE',
    targets: [{ entityId: 'db-r12' }],
    value: 12,
  });
  addConstraint(constraints, {
    id: 'c-s8-r24',
    type: 'DISTANCE',
    targets: [{ entityId: 'db-r24' }],
    value: 24,
  });
  addConstraint(constraints, {
    id: 'c-s8-r5-top',
    type: 'DISTANCE',
    targets: [{ entityId: 'db-r5-top' }],
    value: 5,
  });
  addConstraint(constraints, {
    id: 'c-s8-r5-bot',
    type: 'DISTANCE',
    targets: [{ entityId: 'db-r5-bot' }],
    value: 5,
  });
  addConstraint(constraints, {
    id: 'c-s8-h-top',
    type: 'HORIZONTAL',
    targets: [{ entityId: 'db-top' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-h-bot',
    type: 'HORIZONTAL',
    targets: [{ entityId: 'db-bot' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-tan-1',
    type: 'TANGENT',
    targets: [{ entityId: 'db-r12' }, { entityId: 'db-top' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-tan-2',
    type: 'TANGENT',
    targets: [{ entityId: 'db-top' }, { entityId: 'db-r5-top' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-tan-3',
    type: 'TANGENT',
    targets: [{ entityId: 'db-r5-top' }, { entityId: 'db-r24' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-tan-4',
    type: 'TANGENT',
    targets: [{ entityId: 'db-r24' }, { entityId: 'db-r5-bot' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-tan-5',
    type: 'TANGENT',
    targets: [{ entityId: 'db-r5-bot' }, { entityId: 'db-bot' }],
  });
  addConstraint(constraints, {
    id: 'c-s8-tan-6',
    type: 'TANGENT',
    targets: [{ entityId: 'db-bot' }, { entityId: 'db-r12' }],
  });

  const check = solveAndAssertFullyConstrained(solver, {
    id: 'sk-deboss',
    name: '草圖-凹雕',
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entitiesList,
    constraints,
    expectedClosedProfile: true,
    expectedArea: { value: 760, tol: 30, sign: 1 },
    orderedLoopIds: loop.map((id) => ({ id })),
  });

  const r5Top = check.sketch.entities['db-r5-top'] as SketchArcEntity;
  const r5Bot = check.sketch.entities['db-r5-bot'] as SketchArcEntity;
  expect(Math.abs(r5Top.center.x - NOMINAL_XC5)).toBeLessThan(1e-6);
  expect(Math.abs(r5Top.center.y - 7)).toBeLessThan(1e-6);
  expect(Math.abs(r5Bot.center.x - NOMINAL_XC5)).toBeLessThan(1e-6);
  expect(Math.abs(r5Bot.center.y + 7)).toBeLessThan(1e-6);
  return check;
}

/**
 * 草圖 9（前基準面 XY）：側面 Ø5 / Ø8 階梯孔旋轉除料截面（1 建構旋轉軸 + 6 直線 = 28 DOF）
 */
function buildConstrainedSketch9Groove(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeLine('gr-axis', 0.35, 10 - 0.38, 28 + 0.42, 10 + 0.36, true),
    makeLine('gr-1', -0.34, 10 + 0.37, 0.38, 12.5 - 0.35),
    makeLine('gr-2', -0.32, 12.5 + 0.39, 15 + 0.41, 12.5 - 0.33),
    makeLine('gr-3', 15 - 0.36, 12.5 + 0.34, 15 + 0.35, 14 - 0.38),
    makeLine('gr-4', 15 - 0.37, 14 + 0.36, 28 + 0.4, 14 - 0.35),
    makeLine('gr-5', 28 - 0.33, 14 + 0.38, 28 + 0.36, 10 - 0.39),
    makeLine('gr-6', 28 - 0.38, 10 + 0.34, 0.37, 10 - 0.35),
  ];

  const constraints: Record<string, SketchConstraint> = {};
  // 旋轉軸約束 (4 DOF)
  addConstraint(constraints, {
    id: 'c-s9-axis-h',
    type: 'HORIZONTAL',
    targets: [{ entityId: 'gr-axis' }],
  });
  addConstraint(constraints, {
    id: 'c-s9-axis-x0',
    type: 'DISTANCE_X',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'gr-axis', subIndex: 0 }],
    value: 0,
    direction: 1,
  });
  addConstraint(constraints, {
    id: 'c-s9-axis-y0',
    type: 'DISTANCE_Y',
    targets: [{ entityId: 'ORIGIN' }, { entityId: 'gr-axis', subIndex: 0 }],
    value: 10,
    direction: 1,
  });
  addConstraint(constraints, {
    id: 'c-s9-axis-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'gr-axis' }],
    value: 28,
  });

  // 6 邊封閉階梯輪廓 (24 DOF)
  const loop = ['gr-1', 'gr-2', 'gr-3', 'gr-4', 'gr-5', 'gr-6'];
  for (let i = 0; i < loop.length; i++) {
    addConstraint(constraints, {
      id: `c-s9-coin-${i}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: loop[i], subIndex: 1 },
        { entityId: loop[(i + 1) % loop.length], subIndex: 0 },
      ],
    });
  }
  addConstraint(constraints, {
    id: 'c-s9-anchor',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'gr-1', subIndex: 0 },
      { entityId: 'gr-axis', subIndex: 0 },
    ],
  });
  addConstraint(constraints, { id: 'c-s9-v1', type: 'VERTICAL', targets: [{ entityId: 'gr-1' }] });
  addConstraint(constraints, { id: 'c-s9-h2', type: 'HORIZONTAL', targets: [{ entityId: 'gr-2' }] });
  addConstraint(constraints, { id: 'c-s9-v3', type: 'VERTICAL', targets: [{ entityId: 'gr-3' }] });
  addConstraint(constraints, { id: 'c-s9-h4', type: 'HORIZONTAL', targets: [{ entityId: 'gr-4' }] });
  addConstraint(constraints, { id: 'c-s9-v5', type: 'VERTICAL', targets: [{ entityId: 'gr-5' }] });
  addConstraint(constraints, { id: 'c-s9-h6', type: 'HORIZONTAL', targets: [{ entityId: 'gr-6' }] });
  addConstraint(constraints, {
    id: 'c-s9-r25',
    type: 'DISTANCE',
    targets: [{ entityId: 'gr-1' }],
    value: 2.5,
  });
  addConstraint(constraints, {
    id: 'c-s9-x15',
    type: 'DISTANCE',
    targets: [{ entityId: 'gr-2' }],
    value: 15,
  });
  addConstraint(constraints, {
    id: 'c-s9-step',
    type: 'DISTANCE',
    targets: [{ entityId: 'gr-3' }],
    value: 1.5,
  });
  addConstraint(constraints, {
    id: 'c-s9-x13',
    type: 'DISTANCE',
    targets: [{ entityId: 'gr-4' }],
    value: 13,
  });

  // 面積 = 15 * 2.5 + 13 * 4 = 37.5 + 52 = 89.5 mm²（CW 迴圈有號面積為 -89.5）
  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-groove',
    name: '草圖-旋轉除料',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints,
    expectedClosedProfile: true,
    expectedArea: { value: 89.5, tol: 0.05, sign: -1 },
    orderedLoopIds: loop.map((id) => ({ id })),
  });
}

// =============================================================================
// 主測試套件
// =============================================================================

describe('Exam 301-1 (水龍頭把手) Phase 1B — PlaneGCS 全約束 + OCCT 雙重對齊驗證', () => {
  let oc: OpenCascadeInstance;
  let solver: PlaneGCSSolver;
  let truth1: StepMetrics;
  let truth2: StepMetrics;
  let truth3: StepMetrics;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    solver = new PlaneGCSSolver();
    await solver.init();
    truth1 = measureGroundTruthStep(oc, '301-1-1.stp');
    truth2 = measureGroundTruthStep(oc, '301-1-2.stp');
    truth3 = measureGroundTruthStep(oc, '301-1-3.stp');
  }, 60000);

  afterAll(() => {
    solver.dispose();
  });

  function buildConstrainedStage1Features(): {
    features: FeatureNode[];
    sk1: ConstrainedSketchCheck;
    sk2: ConstrainedSketchCheck;
    sk3: ConstrainedSketchCheck;
  } {
    const sk1 = buildConstrainedSketch1SweepPath(solver);
    const solvedArcPath = sk1.sketch.entities['arc-path'] as SketchArcEntity;
    const solvedPeakX = solvedArcPath.center.x;

    const peakComputed = computeOffsetDatumPlane(
      SKETCH_PLANE_RIGHT.origin,
      SKETCH_PLANE_RIGHT.normal,
      solvedPeakX,
      false,
      SKETCH_PLANE_RIGHT.xDir
    );
    const datumPeak: DatumPlaneFeature = {
      id: 'datum-peak',
      name: '基準面4',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      placement: {
        position: peakComputed.position,
        rotation: peakComputed.rotation,
      },
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-right',
      offsetDistance: solvedPeakX,
      isReversed: false,
    };
    const peakSketchPlane: SketchPlaneDefinition = {
      ...SKETCH_PLANE_RIGHT,
      id: 'datum-peak',
      name: '基準面4',
      origin: { x: solvedPeakX, y: 0, z: 0 },
    };

    const sk2 = buildConstrainedSketch2SweepProf(solver, peakSketchPlane);

    const sweepFeat: SweepFeature = {
      id: 'feat-sweep',
      name: '掃出1',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-sweep-prof',
      pathSketchId: 'sk-sweep-path',
      orientationMode: 'FRENET',
      transitionMode: 'TRANSFORMED',
      mergeSolids: true,
    };

    const sk3 = buildConstrainedSketch3Intersect(solver);

    const padIntersectTool: PadFeature = {
      id: 'feat-intersect-tool',
      name: '相交工具體',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-intersect',
      depth: 60,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };

    const boolCommon: BooleanFeature = {
      id: 'feat-common',
      name: '布林交集',
      type: 'BOOLEAN',
      isVisible: true,
      isSuppressed: false,
      operation: 'COMMON',
      targetBodyFeatureId: 'feat-sweep',
      toolBodyFeatureIds: ['feat-intersect-tool'],
      simplifyResult: true,
    };

    return {
      features: [
        sk1.sketch,
        datumPeak,
        sk2.sketch,
        sweepFeat,
        sk3.sketch,
        padIntersectTool,
        boolCommon,
      ],
      sk1,
      sk2,
      sk3,
    };
  }

  it('1. 全部 9 份草圖在 ±0.3~0.5 mm 初始擾動下經 PlaneGCS 求解皆達 DOF=0、redundants=0、無翻轉無斷開', () => {
    const sk1 = buildConstrainedSketch1SweepPath(solver);
    const solvedPeakX = (sk1.sketch.entities['arc-path'] as SketchArcEntity).center.x;
    const peakPlane: SketchPlaneDefinition = {
      ...SKETCH_PLANE_RIGHT,
      id: 'datum-peak',
      name: '基準面4',
      origin: { x: solvedPeakX, y: 0, z: 0 },
    };
    const sk2 = buildConstrainedSketch2SweepProf(solver, peakPlane);
    const sk3 = buildConstrainedSketch3Intersect(solver);
    const sk4 = buildConstrainedOriginCircleSketch(solver, 'sk-hub', '草圖-長出底座', 'c-hub', 52, {
      dx: 0.42,
      dy: -0.37,
      dr: 0.45,
    });
    const sk5 = buildConstrainedOriginCircleSketch(
      solver,
      'sk-pocket47',
      '草圖-除料47',
      'c-47',
      47,
      { dx: -0.36, dy: 0.41, dr: -0.38 }
    );
    const sk6 = buildConstrainedOriginCircleSketch(
      solver,
      'sk-boss20',
      '草圖-伸長到曲面',
      'c-20',
      20,
      { dx: 0.34, dy: 0.39, dr: 0.35 }
    );
    const sk7 = buildConstrainedSketch7Square12(solver);
    const sk8 = buildConstrainedSketch8Deboss(solver);
    const sk9 = buildConstrainedSketch9Groove(solver);

    const all = [sk1, sk2, sk3, sk4, sk5, sk6, sk7, sk8, sk9];
    console.info(
      '[Phase 1B 301-1 PlaneGCS 全約束摘要]',
      all.map((item) => ({
        id: item.sketch.id,
        constraints: Object.keys(item.sketch.constraints).length,
        dof: item.solveResult.dof,
        status: item.solveResult.status,
        maxGap: +item.maxGap.toExponential(2),
      }))
    );

    expect(all.length).toBe(9);
    expect(
      all.every(
        (x) =>
          x.solveResult.status === 'FULLY_CONSTRAINED' &&
          x.solveResult.dof === 0 &&
          x.solveResult.conflictingConstraints.length === 0 &&
          x.solveResult.redundantConstraints.length === 0 &&
          (x.solveResult.partiallyRedundantConstraints?.length ?? 0) === 0
      )
    ).toBe(true);
  }, 30000);

  it('2. Stage 1 全約束草圖 -> OCCT 建模對齊 301-1-1.stp', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    try {
      const { features } = buildConstrainedStage1Features();
      const doc = makeDoc('doc-301-1-1b-s1', features);
      dag.recomputeDocument(doc, oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

      const shape1 = registry.get('feat-common')!;
      expect(shape1 && !shape1.IsNull()).toBe(true);

      const stepBytes = exportStepFromShapes(oc, [shape1]);
      const modeled1 = measureStepBytes(oc, stepBytes);
      const volErrPct = (Math.abs(modeled1.volume - truth1.volume) / truth1.volume) * 100;

      console.info('[Phase 1B Stage 1 Modeled]', { ...modeled1, volErrPct: +volErrPct.toFixed(6) });

      expect(modeled1.solids).toBe(1);
      expect(modeled1.faces).toBe(truth1.faces);
      expect(modeled1.planes).toBe(truth1.planes);
      expect(modeled1.cylinders).toBe(truth1.cylinders);
      expect(modeled1.tori).toBe(truth1.tori);
      expect(modeled1.bsplines).toBe(truth1.bsplines);
      expect(volErrPct).toBeLessThanOrEqual(1.5);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled1.sortedSpans[i] - truth1.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      dag.clearFeatureTools();
      registry.clear();
    }
  }, 120000);

  it('3. Stage 2 & Stage 3 全約束建模對齊 301-1-2.stp / 301-1-3.stp + .wcad 封裝往返', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const DOC_ID = 'doc-301-1-1b-full';
    try {
      const { features } = buildConstrainedStage1Features();

      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const s1Shape = registry.get('feat-common')!;
      const s1Faces = inspectFaces(oc, s1Shape);
      const topTorus1 = s1Faces.find((f) => f.minorRadius && Math.abs(f.minorRadius - 100) < 0.1)!;
      expect(topTorus1).toBeDefined();

      // Step 5: 長出 Ø52 軸座至頂蓋曲面 (UP_TO_SURFACE)
      const skHub = buildConstrainedOriginCircleSketch(
        solver,
        'sk-hub',
        '草圖-長出底座',
        'c-hub',
        52,
        { dx: 0.42, dy: -0.37, dr: 0.45 }
      ).sketch;
      const padHub: PadFeature = {
        id: 'feat-pad-hub',
        name: '長出底座',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-hub',
        depth: 35,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
        endCondition: 'UP_TO_SURFACE',
        targetSurfaceRef: makeFaceRef(oc, s1Shape, 'feat-common', topTorus1.index),
        autoExtendSurface: true,
      };
      features.push(skHub, padHub);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sHubShape = registry.get('feat-pad-hub')!;
      const botHubPlane = inspectFaces(oc, sHubShape).find(
        (f) =>
          f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane) &&
          Math.abs(f.centroid.y) < 0.05
      )!;
      expect(botHubPlane).toBeDefined();

      // Step 6: 薄殼 3.5 mm（移除底面 y≈0）
      const shellFeat: ThickSolidFeature = {
        id: 'feat-shell',
        name: '薄殼3.5',
        type: 'THICK_SOLID',
        isVisible: true,
        isSuppressed: false,
        thickness: -3.5,
        openingFaces: [makeFaceRef(oc, sHubShape, 'feat-pad-hub', botHubPlane.index)],
      };
      features.push(shellFeat);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sShellShape = registry.get('feat-shell')!;
      const shellCeiling = inspectFaces(oc, sShellShape).find(
        (f) =>
          (f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.2) ||
          (Math.hypot(f.centroid.x, f.centroid.z) < 22 &&
            f.centroid.y > 20 &&
            f.centroid.y < 36 &&
            f.max.y < 38)
      )!;
      expect(shellCeiling).toBeDefined();

      // Step 7: 除料到曲面 Ø47 (UP_TO_SURFACE -> 內頂棚 R96.5)
      const skPocket47 = buildConstrainedOriginCircleSketch(
        solver,
        'sk-pocket47',
        '草圖-除料47',
        'c-47',
        47,
        { dx: -0.36, dy: 0.41, dr: -0.38 }
      ).sketch;
      const pocket47: PocketFeature = {
        id: 'feat-pocket-47',
        name: '除料到曲面',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-pocket47',
        depth: 35,
        isThroughAll: false,
        isSymmetric: false,
        isReversed: false,
        endCondition: 'UP_TO_SURFACE',
        targetSurfaceRef: makeFaceRef(oc, sShellShape, 'feat-shell', shellCeiling.index),
        autoExtendSurface: true,
      };
      features.push(skPocket47, pocket47);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sP47Shape = registry.get('feat-pocket-47')!;
      const p47Ceiling = inspectFaces(oc, sP47Shape).find(
        (f) => f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.1
      )!;
      expect(p47Ceiling).toBeDefined();

      // Step 8a: 伸長到曲面 Ø20 實心凸台 (OFFSET_FROM_SURFACE NORMAL -1 mm)
      const skBoss20 = buildConstrainedOriginCircleSketch(
        solver,
        'sk-boss20',
        '草圖-伸長到曲面',
        'c-20',
        20,
        { dx: 0.34, dy: 0.39, dr: 0.35 }
      ).sketch;
      const padBoss20: PadFeature = {
        id: 'feat-boss-20',
        name: '伸長到曲面',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-boss20',
        depth: 30,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
        endCondition: 'OFFSET_FROM_SURFACE',
        targetSurfaceRef: makeFaceRef(oc, sP47Shape, 'feat-pocket-47', p47Ceiling.index),
        surfaceOffset: 1.0,
        surfaceOffsetMode: 'NORMAL',
        reverseSurfaceOffset: true,
        autoExtendSurface: true,
      };
      features.push(skBoss20, padBoss20);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sBossCylShape = registry.get('feat-boss-20')!;

      // Step 8b: Ø20 凸台根部 R2 圓角
      const bossCylEdges = inspectEdges(oc, sBossCylShape).filter(
        (e) =>
          e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
          e.pMid.y > 15 &&
          Math.hypot(e.pMid.x, e.pMid.z) > 9.5 &&
          Math.hypot(e.pMid.x, e.pMid.z) < 10.5
      );
      expect(bossCylEdges.length).toBeGreaterThan(0);
      const filletR2Boss: FilletFeature = {
        id: 'feat-fillet-r2-boss',
        name: '圓角R2-凸台根部',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        mode: 'CONSTANT',
        radius: 2,
        targetEdges: bossCylEdges.map((e) =>
          makeEdgeRef(oc, sBossCylShape, 'feat-boss-20', e.index)
        ),
        tangentPropagation: false,
      };
      features.push(filletR2Boss);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sR2BossDone = registry.get('feat-fillet-r2-boss')!;
      const bossCeilingAfterFillet = inspectFaces(oc, sR2BossDone).find(
        (f) => f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.2
      )!;
      expect(bossCeilingAfterFillet).toBeDefined();

      // Step 8c: 除料方孔 □12 至內頂蓋 R96.5
      const skSquare12 = buildConstrainedSketch7Square12(solver).sketch;
      const pocketSquare12: PocketFeature = {
        id: 'feat-square-12',
        name: '除料方孔12',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-square12',
        depth: 30,
        isThroughAll: false,
        isSymmetric: false,
        isReversed: false,
        endCondition: 'UP_TO_SURFACE',
        targetSurfaceRef: makeFaceRef(
          oc,
          sR2BossDone,
          'feat-fillet-r2-boss',
          bossCeilingAfterFillet.index
        ),
        autoExtendSurface: true,
      };
      features.push(skSquare12, pocketSquare12);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sBossShape = registry.get('feat-square-12')!;

      // Step 9a: 頸側與馬鞍面 R15 大圓角
      const bossEdges = inspectEdges(oc, sBossShape);
      const neckEdges = bossEdges.filter(
        (e) =>
          e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
          Math.abs(e.pMid.x - NOMINAL_X_NECK_TANGENT) < 0.2 &&
          Math.abs(Math.abs(e.pMid.z) - 20) < 0.2
      );
      const hubArmEdges = bossEdges.filter(
        (e) =>
          e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
          e.length > 10 &&
          e.pMid.y > 27 &&
          e.pMid.y < 36 &&
          e.pMid.x > 13.5 &&
          e.pMid.x <= 26.5 &&
          Math.abs(Math.hypot(e.pMid.x, e.pMid.z) - 26) < 0.4
      );
      expect(neckEdges.length).toBe(2);
      expect(hubArmEdges.length).toBeGreaterThanOrEqual(1);
      const filletR15: FilletFeature = {
        id: 'feat-fillet-r15',
        name: '圓角R15',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        mode: 'CONSTANT',
        radius: 15,
        targetEdges: [...neckEdges, ...hubArmEdges].map((e) =>
          makeEdgeRef(oc, sBossShape, 'feat-square-12', e.index)
        ),
        tangentPropagation: true,
      };
      features.push(filletR15);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sR15Shape = registry.get('feat-fillet-r15')!;

      // Step 9b: 尖端垂直角邊 R10 圓角
      const tipEdges = inspectEdges(oc, sR15Shape).filter(
        (e) =>
          e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
          Math.abs(e.pMid.x - NOMINAL_X_TIP_CORNER) < 0.2 &&
          Math.abs(Math.abs(e.pMid.z) - 12.5) < 0.2
      );
      expect(tipEdges.length).toBe(2);
      const filletR10: FilletFeature = {
        id: 'feat-fillet-r10',
        name: '圓角R10',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        mode: 'CONSTANT',
        radius: 10,
        targetEdges: tipEdges.map((e) => makeEdgeRef(oc, sR15Shape, 'feat-fillet-r15', e.index)),
        tangentPropagation: false,
      };
      features.push(filletR10);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sR10Shape = registry.get('feat-fillet-r10')!;

      // Step 9c: 底緣 9 條邊線 R2 圓角
      const armBot9Edges = inspectEdges(oc, sR10Shape)
        .filter((e) => {
          if (e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line)) return false;
          const xm = e.pMid.x;
          const ym = e.pMid.y;
          const zm = Math.abs(e.pMid.z);
          if (xm > 80 && xm < 90.2 && ym > 35 && ym < 41) return true;
          if (xm > 35 && xm <= 80 && ym > 33 && ym < 40 && zm > 13) return true;
          if (xm > 25 && xm < 35 && ym > 23 && ym < 35 && zm > 18 && Math.abs(e.length - 18.75) < 1)
            return true;
          if (xm > 15.5 && xm < 21 && ym > 10 && ym < 22 && zm > 19 && e.length > 12) return true;
          return false;
        })
        .map((e) => e.index);
      expect(armBot9Edges.length).toBe(9);
      const filletR2Stage2: FilletFeature = {
        id: 'feat-fillet-r2-s2',
        name: '圓角R2-底緣',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        mode: 'CONSTANT',
        radius: 2,
        targetEdges: armBot9Edges.map((ei) => makeEdgeRef(oc, sR10Shape, 'feat-fillet-r10', ei)),
        tangentPropagation: false,
      };
      features.push(filletR2Stage2);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const s2Shape = registry.get('feat-fillet-r2-s2')!;

      const s2StepBytes = exportStepFromShapes(oc, [s2Shape]);
      const modeled2 = measureStepBytes(oc, s2StepBytes);
      const s2VolErrPct = (Math.abs(modeled2.volume - truth2.volume) / truth2.volume) * 100;
      console.info('[Phase 1B Stage 2 Modeled]', {
        ...modeled2,
        volErrPct: +s2VolErrPct.toFixed(6),
      });

      expect(modeled2.solids).toBe(1);
      expect(modeled2.faces).toBe(truth2.faces);
      expect(modeled2.planes).toBe(truth2.planes);
      expect(modeled2.cylinders).toBe(truth2.cylinders);
      expect(modeled2.tori).toBe(truth2.tori);
      expect(modeled2.bsplines).toBe(truth2.bsplines);
      expect(s2VolErrPct).toBeLessThanOrEqual(1.5);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled2.sortedSpans[i] - truth2.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }

      // ===== STAGE 3: VF1 + VF2 + 0.5mm 曲面偏移凹雕 + 側面 Ø5/Ø8 旋轉除料 =====
      const s2Edges = inspectEdges(oc, s2Shape);
      const s2Faces = inspectFaces(oc, s2Shape);
      const topTorus2 = s2Faces.find((f) => f.minorRadius && Math.abs(f.minorRadius - 100) < 0.1)!;
      expect(topTorus2).toBeDefined();

      const topEdgeIndices: number[] = [];
      {
        const sc = new OCCTScope();
        try {
          const subIdx = buildSubShapeIndex(oc, s2Shape, sc);
          const topF = getSubShape(oc, subIdx, 'FACE', topTorus2.index);
          const exp = sc.track(
            new oc.TopExp_Explorer_2(
              topF,
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (exp.More()) {
            const curE = sc.track(exp.Current());
            for (let ei = 0; ei < subIdx.edgeCount; ei++) {
              if (subIdx.edges[ei].IsSame?.(curE)) {
                if (!topEdgeIndices.includes(ei)) topEdgeIndices.push(ei);
                break;
              }
            }
            exp.Next();
          }
        } finally {
          sc.dispose();
        }
      }
      expect(topEdgeIndices.length).toBe(8);

      const topVarSpecs: VariableFilletEdgeSpec[] = [];
      for (const ei of topEdgeIndices) {
        const e = s2Edges[ei];
        if (e.length < 0.1) continue;
        if (e.pMid.x < 0) {
          topVarSpecs.push({
            edgeRef: makeEdgeRef(oc, s2Shape, 'feat-fillet-r2-s2', ei),
            startRadius: 3,
            endRadius: 3,
            controlPoints: [{ u: 0.5, radius: 15 }],
            transitionMode: 'SMOOTH',
          });
        } else {
          const radAtPt = (p: { x: number }): number => (p.x < 17 ? 3 : 2);
          topVarSpecs.push({
            edgeRef: makeEdgeRef(oc, s2Shape, 'feat-fillet-r2-s2', ei),
            startRadius: radAtPt(e.pStart),
            endRadius: radAtPt(e.pEnd),
            transitionMode: 'SMOOTH',
          });
        }
      }

      const varFilletTop: FilletFeature = {
        id: 'feat-var-fillet-top',
        name: '變化圓角-外頂緣',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        mode: 'VARIABLE',
        radius: 2,
        targetEdges: topVarSpecs.map((s) => s.edgeRef),
        variableSpecs: topVarSpecs,
        tangentPropagation: false,
      };
      features.push(varFilletTop);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sVf1Shape = registry.get('feat-var-fillet-top')!;

      // VF2: 內腔 Ø47 頂緣變化半徑圓角 R(x) = 7 - 5 * (x / 23.5)
      const vf1Faces = inspectFaces(oc, sVf1Shape);
      const vf1Edges = inspectEdges(oc, sVf1Shape);
      const innerCyl47 = vf1Faces.find((f) => f.radius && Math.abs(f.radius - 23.5) < 0.1)!;
      const innerTopEdges: number[] = [];
      {
        const sc = new OCCTScope();
        try {
          const subIdx = buildSubShapeIndex(oc, sVf1Shape, sc);
          const f47 = getSubShape(oc, subIdx, 'FACE', innerCyl47.index);
          const exp = sc.track(
            new oc.TopExp_Explorer_2(
              f47,
              oc.TopAbs_ShapeEnum.TopAbs_EDGE,
              oc.TopAbs_ShapeEnum.TopAbs_SHAPE
            )
          );
          while (exp.More()) {
            const curE = sc.track(exp.Current());
            for (let ei = 0; ei < subIdx.edgeCount; ei++) {
              if (subIdx.edges[ei].IsSame?.(curE)) {
                const eDesc = vf1Edges[ei];
                if (
                  eDesc.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
                  eDesc.pMid.y > 10 &&
                  eDesc.pStart.y > 10 &&
                  eDesc.pEnd.y > 10 &&
                  !innerTopEdges.includes(ei)
                ) {
                  innerTopEdges.push(ei);
                }
                break;
              }
            }
            exp.Next();
          }
        } finally {
          sc.dispose();
        }
      }
      expect(innerTopEdges.length).toBeGreaterThan(0);

      const rInner = (x: number): number => +(7 - 5 * (x / 23.5)).toFixed(3);
      const innerVarSpecs: VariableFilletEdgeSpec[] = innerTopEdges.map((ei) => {
        const sc = new OCCTScope();
        try {
          const subIdx = buildSubShapeIndex(oc, sVf1Shape, sc);
          const edge = sc.track(oc.TopoDS.Edge_1(getSubShape(oc, subIdx, 'EDGE', ei)));
          const adaptor = sc.track(new oc.BRepAdaptor_Curve_2(edge));
          const u1 = adaptor.FirstParameter();
          const u2 = adaptor.LastParameter();
          const evalX = (t: number): number => {
            const p = sc.track(adaptor.Value(u1 + (u2 - u1) * t));
            return p.X();
          };
          return {
            edgeRef: makeEdgeRef(oc, sVf1Shape, 'feat-var-fillet-top', ei),
            startRadius: rInner(evalX(0)),
            endRadius: rInner(evalX(1)),
            controlPoints: [
              { u: 0.25, radius: rInner(evalX(0.25)) },
              { u: 0.5, radius: rInner(evalX(0.5)) },
              { u: 0.75, radius: rInner(evalX(0.75)) },
            ],
            transitionMode: 'SMOOTH',
          };
        } finally {
          sc.dispose();
        }
      });

      const varFilletInner: FilletFeature = {
        id: 'feat-var-fillet-inner',
        name: '變化圓角-內腔頂緣',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        mode: 'VARIABLE',
        radius: 2,
        targetEdges: innerVarSpecs.map((s) => s.edgeRef),
        variableSpecs: innerVarSpecs,
        tangentPropagation: false,
      };
      features.push(varFilletInner);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const sVf2Shape = registry.get('feat-var-fillet-inner')!;

      // 頂部 0.5 mm 曲面偏移凹雕
      const vf2Faces = inspectFaces(oc, sVf2Shape);
      const vf2TopTorus = vf2Faces.find((f) => f.minorRadius && Math.abs(f.minorRadius - 100) < 0.1)!;
      const vf2DomeFillet = vf2Faces.find(
        (f) =>
          f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface) &&
          f.min.x < -24 &&
          f.max.y > 30
      )!;
      expect(vf2TopTorus).toBeDefined();
      expect(vf2DomeFillet).toBeDefined();

      const skDeboss = buildConstrainedSketch8Deboss(solver).sketch;
      const padDebossTool: PadFeature = {
        id: 'feat-deboss-tool',
        name: '凹雕工具體',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-deboss',
        depth: 55,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      };
      const surfOffsetDeboss: SurfaceOffsetFeature = {
        id: 'feat-deboss-surf-off',
        name: '凹雕偏移曲面',
        type: 'SURFACE_OFFSET',
        isVisible: false,
        isSuppressed: false,
        targetFaces: [
          makeFaceRef(oc, sVf2Shape, 'feat-var-fillet-inner', vf2TopTorus.index),
          makeFaceRef(oc, sVf2Shape, 'feat-var-fillet-inner', vf2DomeFillet.index),
        ],
        offsetDistance: 0.5,
        isReversed: true,
      };
      const cutToolWithSurf: CutWithSurfaceFeature = {
        id: 'feat-deboss-trim',
        name: '裁剪凹雕工具體',
        type: 'CUT_WITH_SURFACE',
        isVisible: true,
        isSuppressed: false,
        targetSolidFeatureId: 'feat-deboss-tool',
        surfaceFeatureId: 'feat-deboss-surf-off',
        isReversed: true,
        autoExtendSurface: true,
      };
      const boolCutDeboss: BooleanFeature = {
        id: 'feat-deboss-cut',
        name: '凹雕除料',
        type: 'BOOLEAN',
        isVisible: true,
        isSuppressed: false,
        operation: 'CUT',
        targetBodyFeatureId: 'feat-var-fillet-inner',
        toolBodyFeatureIds: ['feat-deboss-trim'],
        simplifyResult: true,
      };
      features.push(skDeboss, padDebossTool, surfOffsetDeboss, cutToolWithSurf, boolCutDeboss);
      dag.recomputeDocument(makeDoc(DOC_ID, [...features]), oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

      // 側面 Ø5 / Ø8 階梯孔旋轉除料
      const skGroove = buildConstrainedSketch9Groove(solver).sketch;
      const grooveFeat: GrooveFeature = {
        id: 'feat-groove',
        name: '旋轉除料',
        type: 'GROOVE',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-groove',
        axisRef: 'gr-axis',
        angle: 360,
        isReversed: false,
      };
      features.push(skGroove, grooveFeat);
      const finalDoc = makeDoc(DOC_ID, [...features]);
      dag.recomputeDocument(finalDoc, oc, { skipTessellation: true });
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

      const s3Shape = registry.get('feat-groove')!;
      const s3StepBytes = exportStepFromShapes(oc, [s3Shape]);
      const modeled3 = measureStepBytes(oc, s3StepBytes);
      const s3VolErrPct = (Math.abs(modeled3.volume - truth3.volume) / truth3.volume) * 100;

      console.info('[Phase 1B Stage 3 Modeled]', {
        ...modeled3,
        volErrPct: +s3VolErrPct.toFixed(6),
      });

      expect(modeled3.solids).toBe(1);
      expect(modeled3.faces).toBe(truth3.faces);
      expect(modeled3.planes).toBe(truth3.planes);
      expect(modeled3.cylinders).toBe(truth3.cylinders);
      expect(modeled3.tori).toBe(truth3.tori);
      expect(modeled3.bsplines).toBe(truth3.bsplines);
      expect(s3VolErrPct).toBeLessThanOrEqual(1.5);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled3.sortedSpans[i] - truth3.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }

      // 打包為 FreeWebCad 原生 .wcad（含 9 份完整約束草圖與成品網格快取）並驗證無損解包
      const tipMesh = tesselateShape(oc, s3Shape, 'feat-groove', 0.05, 0.25);
      const wcadBytes = WCADWriter.serialize(finalDoc, [tipMesh], {
        exam: '15200-1060301-1/3',
        stage: 'Phase-1B-Constrained',
      });
      expect(wcadBytes.byteLength).toBeGreaterThan(1024);

      const unpacked = WCADReader.deserialize(wcadBytes);
      expect(unpacked.document.bodies[0].features.length).toBe(finalDoc.bodies[0].features.length);
      const unpackedSketches = unpacked.document.bodies[0].features.filter(
        (f): f is SketchFeature => f.type === 'SKETCH'
      );
      expect(unpackedSketches.length).toBe(9);
      for (const sk of unpackedSketches) {
        expect(Object.keys(sk.constraints).length).toBeGreaterThan(0);
      }
      expect(unpacked.meshes.length).toBe(1);

      const exportWcadEnv = process.env.EXPORT_WCAD?.trim();
      if (exportWcadEnv && exportWcadEnv !== '0' && exportWcadEnv.toLowerCase() !== 'false') {
        const outPath =
          exportWcadEnv === '1' || exportWcadEnv.toLowerCase() === 'true'
            ? path.resolve(__dirname, '../../../../docs/handoff/exam-301-1-constrained.wcad')
            : path.resolve(process.cwd(), exportWcadEnv);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, wcadBytes);
        console.info(
          `[Phase 1B EXPORT_WCAD] Exported ${wcadBytes.byteLength} bytes -> ${outPath}`
        );
      }
    } finally {
      dag.clearFeatureTools();
      registry.clear();
    }
  }, 240000);
});
