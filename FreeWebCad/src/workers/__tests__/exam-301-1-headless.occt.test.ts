/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060301 1/3 (水龍頭把手)
 * File: FreeWebCad/src/workers/__tests__/exam-301-1-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 分三階段對齊標準檔 301-1-1.stp / 301-1-2.stp / 301-1-3.stp：
 *   1. featureErrors 為空，單一水密實體 (MANIFOLD_SOLID_BREP === 1)
 *   2. 排序包圍盒 sortedSpans 各軸誤差 <= 0.5 mm
 *   3. 實體體積相對誤差 <= 1.5%
 *   4. 總面數與各類曲面分類一致，無 0 厚度殘留薄膜
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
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
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { TopoSubShapeRef } from '../../types/tnp';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, SKETCH_PLANE_RIGHT } from '../../utils/sketchPlaneMath';
import { computeOffsetDatumPlane } from '../../utils/datumPlanes';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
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

function measureSolidMetrics(oc: OpenCascadeInstance, shape: TopoDS_Shape): {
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

function parseStepTextCounts(stepData: string | Uint8Array): Omit<StepMetrics, 'volume' | 'sortedSpans'> {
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

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number, isConstruction = false): SketchLineEntity {
  return { id, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, isConstruction };
}

function makeCircle(id: string, cx: number, cy: number, radius: number, isConstruction = false): SketchCircleEntity {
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

function makeSketch(
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  entities: SketchEntity[]
): SketchFeature {
  const entMap: Record<string, SketchEntity> = {};
  for (const e of entities) entMap[e.id] = e;
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId,
    plane,
    entities: entMap,
    constraints: {},
  };
}

function makeDoc(id: string, features: FeatureNode[]): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-1',
        name: 'Body',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: features[features.length - 1]?.id ?? '',
        features,
      },
    ],
    activeBodyId: 'body-1',
    rollbackIndex: -1,
  };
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

function makeFaceRef(oc: OpenCascadeInstance, shape: TopoDS_Shape, sourceId: string, faceIndex: number): TopoSubShapeRef {
  const scope = new OCCTScope();
  try {
    return createTopoSubShapeRef(oc, shape, 'FACE', faceIndex, sourceId, `${sourceId}:Face`, scope);
  } finally {
    scope.dispose();
  }
}

function makeEdgeRef(oc: OpenCascadeInstance, shape: TopoDS_Shape, sourceId: string, edgeIndex: number): TopoSubShapeRef {
  const scope = new OCCTScope();
  try {
    return createTopoSubShapeRef(oc, shape, 'EDGE', edgeIndex, sourceId, `${sourceId}:Edge`, scope);
  } finally {
    scope.dispose();
  }
}

describe('Exam 301-1 (水龍頭把手) Stage 1 Headless OCCT Alignment', () => {
  let oc: OpenCascadeInstance;
  let truth1: StepMetrics;
  let truth2: StepMetrics;
  let truth3: StepMetrics;

  // R210 arc geometry in Front Plane (XY, Y-up):
  // Peak at y = 46 -> center y = 46 - 210 = -164.
  // Left endpoint at (-26, 20) -> dx = sqrt(210^2 - (20 - (-164))^2) = sqrt(10244)
  const X_ARC_CENTER = -26 + Math.sqrt(210 * 210 - 184 * 184); // ~75.212647427
  const Y_ARC_CENTER = -164;
  const X_PATH_RIGHT = 100;
  const Y_PATH_RIGHT = Y_ARC_CENTER + Math.sqrt(210 * 210 - (X_PATH_RIGHT - X_ARC_CENTER) ** 2); // ~44.532

  // Intersection taper endpoints:
  const X_NECK_TANGENT = Math.sqrt(26 * 26 - 20 * 20); // ~16.6132477
  const X_TIP_CORNER = -10 + Math.sqrt(100 * 100 - 12.5 * 12.5); // ~89.2156742

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    truth1 = measureGroundTruthStep(oc, '301-1-1.stp');
    truth2 = measureGroundTruthStep(oc, '301-1-2.stp');
    truth3 = measureGroundTruthStep(oc, '301-1-3.stp');
    console.log('[Ground Truth 301-1-1]', truth1);
    console.log('[Ground Truth 301-1-2]', truth2);
    console.log('[Ground Truth 301-1-3]', truth3);
  });

  function buildStage1Features(): FeatureNode[] {
    const sweepPathSketch = makeSketch(
      'sk-sweep-path',
      '草圖-掃出路徑',
      'plane-front',
      SKETCH_PLANE_FRONT,
      [
        makeArcByStartEnd(
          'arc-path',
          X_ARC_CENTER,
          Y_ARC_CENTER,
          X_PATH_RIGHT,
          Y_PATH_RIGHT,
          -26,
          20,
          true
        ),
      ]
    );

    const peakComputed = computeOffsetDatumPlane(
      SKETCH_PLANE_RIGHT.origin,
      SKETCH_PLANE_RIGHT.normal,
      X_ARC_CENTER,
      false,
      SKETCH_PLANE_RIGHT.xDir
    );
    const peakPlanePlacement = {
      position: peakComputed.position,
      rotation: peakComputed.rotation,
    };
    const datumPeak: DatumPlaneFeature = {
      id: 'datum-peak',
      name: '基準面4',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      placement: peakPlanePlacement,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-right',
      offsetDistance: X_ARC_CENTER,
      isReversed: false,
    };

    const peakSketchPlane: SketchPlaneDefinition = {
      ...SKETCH_PLANE_RIGHT,
      id: 'datum-peak',
      name: '基準面4',
      origin: { x: X_ARC_CENTER, y: 0, z: 0 },
    };

    // On Right Plane (U = -Z, V = +Y): width = 52 (u = -26..+26), top R100 tangent at (0, 46) -> center (0, -54)
    // Inner arc concentric R94 -> center (0, -54), top at (0, 40)
    const ySideTop = -54 + Math.sqrt(100 * 100 - 26 * 26);
    const ySideBot = -54 + Math.sqrt(94 * 94 - 26 * 26);

    const sweepProfileSketch = makeSketch(
      'sk-sweep-prof',
      '草圖-掃出截面',
      'datum-peak',
      peakSketchPlane,
      [
        makeArcByStartEnd('arc-top', 0, -54, 26, ySideTop, -26, ySideTop, true),
        makeLine('line-left', -26, ySideTop, -26, ySideBot),
        makeArcByStartEnd('arc-bot', 0, -54, 26, ySideBot, -26, ySideBot, true),
        makeLine('line-right', 26, ySideBot, 26, ySideTop),
      ]
    );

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

    // 相交輪廓草圖 on Top Plane (Y=0): U = +X, V = -Z
    const intersectSketch = makeSketch(
      'sk-intersect',
      '草圖-相交輪廓',
      'plane-top',
      SKETCH_PLANE_TOP,
      [
        makeArcByStartEnd('arc-hub', 0, 0, X_NECK_TANGENT, 20, X_NECK_TANGENT, -20, true),
        makeLine('line-bot', X_NECK_TANGENT, -20, X_TIP_CORNER, -12.5),
        makeArcByStartEnd('arc-tip', -10, 0, X_TIP_CORNER, -12.5, X_TIP_CORNER, 12.5, true),
        makeLine('line-top', X_TIP_CORNER, 12.5, X_NECK_TANGENT, 20),
      ]
    );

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

    return [
      sweepPathSketch,
      datumPeak,
      sweepProfileSketch,
      sweepFeat,
      intersectSketch,
      padIntersectTool,
      boolCommon,
    ];
  }

  it('builds Stage 1 (301-1-1.stp) with exact volume, bbox, face count and surface types', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const features = buildStage1Features();
    const doc = makeDoc('doc-301-1-1', features);
    dag.recomputeDocument(doc, oc, { skipTessellation: true });
    const meta = dag.getLastRecomputeMetadata();
    expect(meta?.featureErrors ?? {}).toEqual({});

    const shape1 = registry.get('feat-common')!;
    expect(shape1 && !shape1.IsNull()).toBe(true);

    const stepBytes = exportStepFromShapes(oc, [shape1]);
    const modeled1 = measureStepBytes(oc, stepBytes);
    const volErrPct = (Math.abs(modeled1.volume - truth1.volume) / truth1.volume) * 100;

    console.log('[Stage 1 Modeled]', { ...modeled1, volErrPct });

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

    dag.clearFeatureTools();
    registry.clear();
  });

  it('builds Stage 2 (301-1-2.stp) and Stage 3 (301-1-3.stp) matching all Ground Truth gates', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const features: FeatureNode[] = buildStage1Features();
    const DOC_S2_S3 = 'doc-301-1-s2-s3';

    // Run Stage 1 first so we can bind TNP references cleanly
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const s1Shape = registry.get('feat-common')!;
    const s1Faces = inspectFaces(oc, s1Shape);

    // Find bottom Torus (R_min = 94) and top Torus (R_min = 100)
    const botTorus1 = s1Faces.find((f) => f.minorRadius && Math.abs(f.minorRadius - 94) < 0.1)!;
    const topTorus1 = s1Faces.find((f) => f.minorRadius && Math.abs(f.minorRadius - 100) < 0.1)!;
    expect(botTorus1).toBeDefined();
    expect(topTorus1).toBeDefined();

    const logStep = (label: string, featId: string) => {
      const sh = registry.get(featId)!;
      const m = measureSolidMetrics(oc, sh);
      console.log(`[Step ${label}]`, { vol: +m.volume.toFixed(1), spans: m.sortedSpans.map((n) => +n.toFixed(2)), faces: inspectFaces(oc, sh).length });
    };

    // Step 5: 長出 Ø52 cylinder up to top Torus R100
    const skHub = makeSketch('sk-hub', '草圖-長出底座', 'plane-top', SKETCH_PLANE_TOP, [
      makeCircle('c-hub', 0, 0, 26),
    ]);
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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('5-hub', 'feat-pad-hub');
    const sHubShape = registry.get('feat-pad-hub')!;
    const hubFaces = inspectFaces(oc, sHubShape);
    const botHubPlane = hubFaces.find(
      (f) => f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane) && Math.abs(f.centroid.y) < 0.05
    )!;
    expect(botHubPlane).toBeDefined();

    // Step 6: 薄殼 3.5 (opening: bottom plane Y=0)
    const shellFeat: ThickSolidFeature = {
      id: 'feat-shell',
      name: '薄殼3.5',
      type: 'THICK_SOLID',
      isVisible: true,
      isSuppressed: false,
      thickness: -3.5,
      openingFaces: [makeFaceRef(oc, sHubShape, 'feat-pad-hub', botHubPlane.index)],
    };
    const t0 = performance.now();
    features.push(shellFeat);
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    console.log('[Timing] shell ms:', Math.round(performance.now() - t0));
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('6-shell', 'feat-shell');
    const sShellShape = registry.get('feat-shell')!;
    const shellFaces = inspectFaces(oc, sShellShape);
    const shellCeiling = shellFaces.find(
      (f) =>
        (f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.2) ||
        (Math.hypot(f.centroid.x, f.centroid.z) < 22 && f.centroid.y > 20 && f.centroid.y < 36 && f.max.y < 38)
    )!;
    expect(shellCeiling).toBeDefined();

    // Step 7: 除料到曲面 (Ø47 -> R23.5, UP_TO_SURFACE targeting shell ceiling R96.5)
    const skPocket47 = makeSketch('sk-pocket47', '草圖-除料47', 'plane-top', SKETCH_PLANE_TOP, [
      makeCircle('c-47', 0, 0, 23.5),
    ]);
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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('7-p47', 'feat-pocket-47');
    const sP47Shape = registry.get('feat-pocket-47')!;
    const p47Faces = inspectFaces(oc, sP47Shape);
    const p47Ceiling = p47Faces.find((f) => f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.1)!;

    // Step 8a: 伸長到曲面 Ø20 實心凸台 (微幅埋入頂蓋 1mm 避開共面環面布林邊界衝突)
    const skBoss20 = makeSketch('sk-boss20', '草圖-伸長到曲面', 'plane-top', SKETCH_PLANE_TOP, [
      makeCircle('c-20', 0, 0, 10),
    ]);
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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('8a-boss20', 'feat-boss-20');
    const sBossCylShape = registry.get('feat-boss-20')!;
    const bossCylFaces = inspectFaces(oc, sBossCylShape);
    const bossCeiling = bossCylFaces.find(
      (f) => f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.2
    )!;
    expect(bossCeiling).toBeDefined();

    // Step 8b: 圓角 R2-凸台根部 (在 Ø20 實心圓柱階段倒出 R2 根部圓角，避開方孔後端邊線退化)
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
      targetEdges: bossCylEdges.map((e) => makeEdgeRef(oc, sBossCylShape, 'feat-boss-20', e.index)),
      tangentPropagation: false,
    };
    features.push(filletR2Boss);
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('8b-r2boss', 'feat-fillet-r2-boss');
    const sR2BossDone = registry.get('feat-fillet-r2-boss')!;
    const r2BossFaces = inspectFaces(oc, sR2BossDone);
    const bossCeilingAfterFillet = r2BossFaces.find(
      (f) => f.minorRadius && Math.abs(f.minorRadius - 96.5) < 0.2
    )!;
    expect(bossCeilingAfterFillet).toBeDefined();

    // Step 8c: 除料方孔 □12 至內頂蓋 R96.5
    const skSquare12 = makeSketch('sk-square12', '草圖-方孔12', 'plane-top', SKETCH_PLANE_TOP, [
      makeLine('sq-1', -6, -6, 6, -6),
      makeLine('sq-2', 6, -6, 6, 6),
      makeLine('sq-3', 6, 6, -6, 6),
      makeLine('sq-4', -6, 6, -6, -6),
    ]);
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
      targetSurfaceRef: makeFaceRef(oc, sR2BossDone, 'feat-fillet-r2-boss', bossCeilingAfterFillet.index),
      autoExtendSurface: true,
    };
    features.push(skSquare12, pocketSquare12);
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('8c-sq12', 'feat-square-12');
    const sBossShape = registry.get('feat-square-12')!;

    // Step 9a: R15 (vertical neck + concave TORUS R94 ∩ CYL R26 saddle)
    const bossEdges = inspectEdges(oc, sBossShape);
    const neckEdges = bossEdges.filter(
      (e) =>
        e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
        Math.abs(e.pMid.x - X_NECK_TANGENT) < 0.2 &&
        Math.abs(Math.abs(e.pMid.z) - 20) < 0.2
    );
    const hubArmEdges = bossEdges.filter(
      (e) =>
        e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
        e.length > 10 &&
        e.pMid.y > 27 && e.pMid.y < 36 &&
        e.pMid.x > 13.5 && e.pMid.x <= 26.5 &&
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
      targetEdges: [...neckEdges, ...hubArmEdges].map((e) => makeEdgeRef(oc, sBossShape, 'feat-square-12', e.index)),
      tangentPropagation: true,
    };
    features.push(filletR15);
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const sR15Shape = registry.get('feat-fillet-r15')!;

    // Step 9b: R10 tip fillets (2 vertical edges at x ≈ 89.216, z = ±12.5)
    const tipEdges = inspectEdges(oc, sR15Shape).filter(
      (e) =>
        e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
        Math.abs(e.pMid.x - X_TIP_CORNER) < 0.2 &&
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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const sR10Shape = registry.get('feat-fillet-r10')!;

    // Step 9c: R2 fillets on the 9 bottom arm perimeter edges
    const r10Edges = inspectEdges(oc, sR10Shape);
    const armBot9Edges = r10Edges
      .filter((e) => {
        if (e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line)) return false;
        const xm = e.pMid.x;
        const ym = e.pMid.y;
        const zm = Math.abs(e.pMid.z);
        if (xm > 80 && xm < 90.2 && ym > 35 && ym < 41) return true;
        if (xm > 35 && xm <= 80 && ym > 33 && ym < 40 && zm > 13) return true;
        if (xm > 25 && xm < 35 && ym > 23 && ym < 35 && zm > 18 && Math.abs(e.length - 18.75) < 1) return true;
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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const s2Shape = registry.get('feat-fillet-r2-s2')!;

    const s2StepBytes = exportStepFromShapes(oc, [s2Shape]);
    const modeled2 = measureStepBytes(oc, s2StepBytes);
    const s2VolErrPct = (Math.abs(modeled2.volume - truth2.volume) / truth2.volume) * 100;
    console.log('[Stage 2 Modeled]', {
      ...modeled2,
      volErrPct: s2VolErrPct,
    });

    expect(modeled2.solids).toBe(1);
    expect(s2VolErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled2.sortedSpans[i] - truth2.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(modeled2.faces).toBe(truth2.faces);
    expect(modeled2.planes).toBe(truth2.planes);
    expect(modeled2.cylinders).toBe(truth2.cylinders);
    expect(modeled2.tori).toBe(truth2.tori);
    expect(modeled2.bsplines).toBe(truth2.bsplines);

    // ===== STAGE 3: Variable Fillets + Deboss 0.5 + Groove Ø5/Ø8 =====
    const s2Edges = inspectEdges(oc, s2Shape);
    const s2Faces = inspectFaces(oc, s2Shape);

    // 1. Top outer perimeter edge loop (adjacent to top Torus R_min = 100):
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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('10-vf1', 'feat-var-fillet-top');
    const sVf1Shape = registry.get('feat-var-fillet-top')!;

    // 2. Inner cavity ceiling-to-Ø47-wall edge: R(x) = 7 - 5 * (x / 23.5) -> R(+23.5)=2, R(-23.5)=12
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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('11-vf2', 'feat-var-fillet-inner');
    const sVf2Shape = registry.get('feat-var-fillet-inner')!;

    // 3. 凹雕 0.5 mm: Sketch on plane-top (Y=0), Pad tool body (mergeSolids=false, height 55)
    // Cut tool body with SURFACE_OFFSET (-0.5 mm inward from top Torus R100 + R15 variable fillet dome)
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

    // Deboss sketch: R12 right arc centered at (0,0), lines at v=±12 from x=0 to x=-17.6635,
    // R5 corner fillets at (-17.6635, ±7), R24 left arc centered at (0,0)
    const xc5 = -Math.sqrt(19 * 19 - 7 * 7);
    const t24 = Math.atan2(7, xc5);
    const x24Top = 24 * Math.cos(t24);
    const y24Top = 24 * Math.sin(t24);

    const skDeboss = makeSketch('sk-deboss', '草圖-凹雕', 'plane-top', SKETCH_PLANE_TOP, [
      makeArcByStartEnd('db-r12', 0, 0, 0, -12, 0, 12, true),
      makeLine('db-top', 0, 12, xc5, 12),
      makeArcByStartEnd('db-r5-top', xc5, 7, xc5, 12, x24Top, y24Top, true),
      makeArcByStartEnd('db-r24', 0, 0, x24Top, y24Top, x24Top, -y24Top, true),
      makeArcByStartEnd('db-r5-bot', xc5, -7, x24Top, -y24Top, xc5, -12, true),
      makeLine('db-bot', xc5, -12, 0, -12),
    ]);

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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    logStep('12-deboss', 'feat-deboss-cut');

    // 4. 旋轉除料: Ø5 (x=6..10) + Ø8 (x=23.5..26) at y = 10 on plane-front
    // Place the R2.5 -> R4.0 step at x = 15 (inside the open air cavity between bossCyl x=10 and innerCyl47 x=23.5)
    const skGroove = makeSketch('sk-groove', '草圖-旋轉除料', 'plane-front', SKETCH_PLANE_FRONT, [
      makeLine('gr-axis', 0, 10, 26, 10, true),
      makeLine('gr-1', 0, 10, 0, 12.5),
      makeLine('gr-2', 0, 12.5, 15, 12.5),
      makeLine('gr-3', 15, 12.5, 15, 14),
      makeLine('gr-4', 15, 14, 28, 14),
      makeLine('gr-5', 28, 14, 28, 10),
      makeLine('gr-6', 28, 10, 0, 10),
    ]);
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
    dag.recomputeDocument(makeDoc(DOC_S2_S3, [...features]), oc, { skipTessellation: true });
    expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const s3Shape = registry.get('feat-groove')!;
    const s3StepBytes = exportStepFromShapes(oc, [s3Shape]);
    const modeled3 = measureStepBytes(oc, s3StepBytes);
    const s3VolErrPct = (Math.abs(modeled3.volume - truth3.volume) / truth3.volume) * 100;

    console.log('[Stage 3 Modeled]', {
      ...modeled3,
      volErrPct: s3VolErrPct,
    });
    console.log(
      '[Exam 301-1 Alignment Summary]',
      JSON.stringify({
        stage2: { truth: truth2, modeled: modeled2, volErrPct: +s2VolErrPct.toFixed(4) },
        stage3: { truth: truth3, modeled: modeled3, volErrPct: +s3VolErrPct.toFixed(4) },
      })
    );

    expect(modeled3.solids).toBe(1);
    expect(s3VolErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled3.sortedSpans[i] - truth3.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(modeled3.faces).toBe(truth3.faces);
    expect(modeled3.planes).toBe(truth3.planes);
    expect(modeled3.cylinders).toBe(truth3.cylinders);
    expect(modeled3.tori).toBe(truth3.tori);
    expect(modeled3.bsplines).toBe(truth3.bsplines);

    dag.clearFeatureTools();
    registry.clear();
  });
});
