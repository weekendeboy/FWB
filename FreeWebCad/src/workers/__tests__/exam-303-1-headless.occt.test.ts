/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060303 1/3 (搪孔器本體)
 * File: FreeWebCad/src/workers/__tests__/exam-303-1-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 100% 透過專案正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 分三階段對齊標準檔 303-1-1.stp ～ 303-1-3.stp：
 *   1. featureErrors 為空，單一水密實體 (MANIFOLD_SOLID_BREP === 1)
 *   2. 排序包圍盒 sortedSpans 各軸誤差 <= 0.5 mm
 *   3. 實體體積相對誤差 <= 1.5%
 *   4. 總面數與各類曲面分類與標準 STEP 一致
 */

import { describe, it, expect, beforeAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  DatumLineFeature,
  SketchFeature,
  RevolveFeature,
  GrooveFeature,
  PocketFeature,
  ChamferFeature,
  HoleFeature,
  CircularPatternFeature,
} from '../../types/features';
import {
  Point2D,
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchBSplineEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_RIGHT,
} from '../../utils/sketchPlaneMath';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { readStepStream } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getOcctEnumToken } from '../cad/occtCompat';

interface StepSummaryMetrics {
  solids: number;
  faces: number;
  plane: number;
  cyl: number;
  cone: number;
  torus: number;
  rev: number;
  bspline: number;
  linExt: number;
  volume: number;
  sortedSpans: [number, number, number];
}

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

const DEG = Math.PI / 180;
const SQRT3 = Math.sqrt(3);

function measureSolidBRep(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): {
  volume: number;
  sortedSpans: [number, number, number];
} {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = Math.abs(props.Mass());

    scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.05, false, 0.5, false));
    const box = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, box, true);
    const minPnt = scope.track(box.CornerMin());
    const maxPnt = scope.track(box.CornerMax());
    const spans: [number, number, number] = [
      maxPnt.X() - minPnt.X(),
      maxPnt.Y() - minPnt.Y(),
      maxPnt.Z() - minPnt.Z(),
    ];
    spans.sort((a, b) => b - a);
    return { volume, sortedSpans: spans };
  } finally {
    scope.dispose();
  }
}

function measureStepContent(
  oc: OpenCascadeInstance,
  stepStr: string
): StepSummaryMetrics {
  const count = (re: RegExp) => (stepStr.match(re) || []).length;
  const shape = readStepStream(oc, new Uint8Array(Buffer.from(stepStr, 'utf8')));
  let volume = 0;
  let sortedSpans: [number, number, number] = [0, 0, 0];
  try {
    const m = measureSolidBRep(oc, shape);
    volume = m.volume;
    sortedSpans = m.sortedSpans;
  } finally {
    shape.delete();
  }

  return {
    solids: count(/MANIFOLD_SOLID_BREP/g),
    faces: count(/ADVANCED_FACE/g),
    plane: count(/PLANE\(/g),
    cyl: count(/CYLINDRICAL_SURFACE/g),
    cone: count(/CONICAL_SURFACE/g),
    torus: count(/TOROIDAL_SURFACE/g),
    rev: count(/SURFACE_OF_REVOLUTION/g),
    bspline: count(/B_SPLINE_SURFACE_WITH_KNOTS/g),
    linExt: count(/SURFACE_OF_LINEAR_EXTRUSION/g),
    volume,
    sortedSpans,
  };
}

function measureGroundTruthStep(
  oc: OpenCascadeInstance,
  filename: string
): StepSummaryMetrics {
  const filePath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const stepStr = fs.readFileSync(filePath, 'utf8');
  return measureStepContent(oc, stepStr);
}

function makePoint(id: string, x: number, y: number): SketchPointEntity {
  return { id, type: 'POINT', position: { x, y }, isConstruction: false };
}

function makeLine(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  isConstruction = false
): SketchLineEntity {
  return {
    id,
    type: 'LINE',
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 },
    isConstruction,
  };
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
  const pStart = ccw ? { x: sx, y: sy } : { x: ex, y: ey };
  const pEnd = ccw ? { x: ex, y: ey } : { x: sx, y: sy };
  const startAngle = Math.atan2(pStart.y - cy, pStart.x - cx);
  let endAngle = Math.atan2(pEnd.y - cy, pEnd.x - cx);
  while (endAngle <= startAngle) endAngle += Math.PI * 2;
  return {
    id,
    type: 'ARC',
    center: { x: cx, y: cy },
    radius,
    startAngle,
    endAngle,
    isConstruction,
  };
}

function makeRectLines(
  prefix: string,
  xMin: number,
  yMin: number,
  xMax: number,
  yMax: number
): SketchLineEntity[] {
  return [
    makeLine(`${prefix}-b`, xMin, yMin, xMax, yMin),
    makeLine(`${prefix}-r`, xMax, yMin, xMax, yMax),
    makeLine(`${prefix}-t`, xMax, yMax, xMin, yMax),
    makeLine(`${prefix}-l`, xMin, yMax, xMin, yMin),
  ];
}

function makeSketch(
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  entitiesList: SketchEntity[]
): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const e of entitiesList) entities[e.id] = e;
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId,
    plane,
    entities,
    constraints: {},
  };
}

function makeSingleBodyDoc(
  id: string,
  features: FeatureNode[],
  tipFeatureId: string
): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: '搪孔器本體',
        placement: DEFAULT_PLACEMENT,
        features,
        tipFeatureId,
      },
    ],
  };
}

/** 依幾何條件篩選單一拓撲邊線參照 */
function pickEdgeRefs(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (info: {
    index: number;
    mid: { x: number; y: number; z: number };
    radius?: number;
  }) => boolean
) {
  const scope = new OCCTScope();
  const refs = [];
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    for (let i = 0; i < idx.edgeCount; i++) {
      const eShape = getSubShape(oc, idx, 'EDGE', i);
      const edge = scope.track(oc.TopoDS.Edge_1(eShape));
      const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const f = curve.FirstParameter();
      const l = curve.LastParameter();
      const pMid = scope.track(curve.Value((f + l) * 0.5));
      let radius: number | undefined;
      if (getOcctEnumToken(curve.GetType()) === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle) && curve.Circle) {
        radius = scope.track(curve.Circle()).Radius();
      }
      if (
        predicate({
          index: i,
          mid: { x: pMid.X(), y: pMid.Y(), z: pMid.Z() },
          radius,
        })
      ) {
        refs.push(
          createTopoSubShapeRef(
            oc,
            shape,
            'EDGE',
            i,
            sourceFeatureId,
            `${sourceFeatureId}:EDGE`,
            scope
          )
        );
      }
    }
  } finally {
    scope.dispose();
  }
  return refs;
}

/**
 * 依橢圓幾何以 N 段三次 Bézier B-Spline 建構封閉環路（供刻字「0」外環 4 段 / 內環 8 段使用）
 */
function buildOvalBSplineSegments(
  prefix: string,
  center: Point2D,
  rx: number,
  ry: number,
  axisX: Point2D,
  axisY: Point2D,
  segmentCount: number
): SketchBSplineEntity[] {
  const segs: SketchBSplineEntity[] = [];
  const dTheta = (2 * Math.PI) / segmentCount;
  // 標準圓弧三次 Bézier 控制臂比例 k = (4/3) * tan(dTheta / 4)
  const k = (4 / 3) * Math.tan(dTheta / 4);

  const toWorld = (lx: number, ly: number): Point2D => ({
    x: center.x + lx * axisX.x + ly * axisY.x,
    y: center.y + lx * axisX.y + ly * axisY.y,
  });

  for (let i = 0; i < segmentCount; i++) {
    const a0 = i * dTheta;
    const a1 = (i + 1) * dTheta;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);

    const p0 = toWorld(rx * c0, ry * s0);
    const p1 = toWorld(rx * (c0 - k * s0), ry * (s0 + k * c0));
    const p2 = toWorld(rx * (c1 + k * s1), ry * (s1 - k * c1));
    const p3 = toWorld(rx * c1, ry * s1);

    segs.push({
      id: `${prefix}-${i}`,
      type: 'BSPLINE',
      degree: 3,
      poles: [p0, p1, p2, p3],
      knots: [0, 1],
      mults: [4, 4],
      periodic: false,
      isConstruction: false,
    });
  }
  return segs;
}

/**
 * Stage 1 (Slides 1–4): 迴轉主體 + 底部燕尾槽 + 1mm 窄縫 + 兩側 76mm 平面切削
 */
function buildStage1(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  _registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  // Step 1 (Slide 1): 迴轉主體 (Ø86 上緣、30° 倒角寬 6、90° 頸部溝槽高 3 位於 Y=52、Ø82 下體、底緣 R1.5)
  const yTopRim = 64 - 6 * Math.tan(30 * DEG); // 60.535898384862245
  const skRevolve = makeSketch('sk-revolve-base', '草圖1-迴轉主體截面', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('rev-axis', 0, 0, 0, 64, true),
    makeLine('rb-bot', 0, 0, 39.5, 0),
    makeArcByStartEnd('rb-fillet', 39.5, 1.5, 39.5, 0, 41, 1.5, true),
    makeLine('rb-cyl82', 41, 1.5, 41, 51),
    makeLine('rb-neck-lo', 41, 51, 40, 52),
    makeLine('rb-neck-hi', 40, 52, 43, 55),
    makeLine('rb-cyl86', 43, 55, 43, yTopRim),
    makeLine('rb-top-bev', 43, yTopRim, 37, 64),
    makeLine('rb-top', 37, 64, 0, 64),
    makeLine('rb-close', 0, 64, 0, 0),
  ]);
  const revBase: RevolveFeature = {
    id: 'rev-base',
    name: '旋轉填料1-主體',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-revolve-base',
    axisRef: 'rev-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };

  // Step 2 (Slide 2): 底部燕尾槽貫穿除料
  // 由工程圖尺寸直接推導：底開口寬 25 (±12.5)、槽深 14.5、60° 斜壁、Ø8 檢驗圓柱內距 18.141、頂部退刀槽 20×0.5、尖角 R0.3
  const xCorner = (18.141 + 8) / 2 + 4 * SQRT3; // 19.99870321061912
  const yStep = 14.5 - (xCorner - 12.5) * SQRT3; // 1.511867013627099
  const rCorner = 0.3;
  const cx = xCorner - rCorner * SQRT3; // 19.479087968348456
  const cy = 14.5 - rCorner; // 14.2
  const tx = cx + rCorner * Math.cos(30 * DEG); // 19.73889558948379
  const ty = cy - rCorner * Math.sin(30 * DEG); // 14.05

  const skDovetail = makeSketch('sk-dovetail', '草圖2-底部燕尾槽', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('dt-bot', -12.5, -1, 12.5, -1),
    makeLine('dt-lip-r', 12.5, -1, 12.5, yStep),
    makeLine('dt-slope-r', 12.5, yStep, tx, ty),
    // 右側 R0.3 內角圓弧：圓心 (cx, 14.2)，由 (tx, ty) (-30°) 逆時針掃至 (cx, 14.5) (+90°)
    makeArcByStartEnd('dt-arc-r', cx, cy, tx, ty, cx, 14.5, true),
    makeLine('dt-roof-r', cx, 14.5, 10, 14.5),
    makeLine('dt-rel-r', 10, 14.5, 10, 15.0),
    makeLine('dt-rel-top', 10, 15.0, -10, 15.0),
    makeLine('dt-rel-l', -10, 15.0, -10, 14.5),
    makeLine('dt-roof-l', -10, 14.5, -cx, 14.5),
    // 左側 R0.3 內角圓弧：圓心 (-cx, 14.2)，由 (-cx, 14.5) (+90°) 逆時針掃至 (-tx, ty) (+210°)
    makeArcByStartEnd('dt-arc-l', -cx, cy, -cx, 14.5, -tx, ty, true),
    makeLine('dt-slope-l', -tx, ty, -12.5, yStep),
    makeLine('dt-lip-l', -12.5, yStep, -12.5, -1),
  ]);
  const pocketDovetail: PocketFeature = {
    id: 'pocket-dovetail',
    name: '伸長除料1-底部燕尾槽',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-dovetail',
    depth: 100,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
  };

  // Step 3 (Slide 3): 底部 1mm 窄縫 (距中心 22，寬 1，高 15)
  const skSlit = makeSketch(
    'sk-slit',
    '草圖3-底部1mm窄縫',
    'plane-front',
    SKETCH_PLANE_FRONT,
    makeRectLines('slit', 22, -1, 23, 15)
  );
  const pocketSlit: PocketFeature = {
    id: 'pocket-slit',
    name: '伸長除料2-底部1mm窄縫',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-slit',
    depth: 100,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
  };

  // Step 4 (Slide 4): 兩側對稱 76mm 平面切削 (Z = ±38，Y = 14.5..52.5，高度 38)
  // plane-right: u = -Z, v = +Y
  const skSideFlats = makeSketch(
    'sk-side-flats',
    '草圖4-兩側對稱平面切削',
    'plane-right',
    SKETCH_PLANE_RIGHT,
    [
      ...makeRectLines('flat-posz', -45, 14.5, -38, 52.5),
      ...makeRectLines('flat-negz', 38, 14.5, 45, 52.5),
    ]
  );
  const pocketSideFlats: PocketFeature = {
    id: 'pocket-side-flats',
    name: '伸長除料3-兩側對稱平面',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-side-flats',
    depth: 100,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
  };

  const features: FeatureNode[] = [
    skRevolve,
    revBase,
    skDovetail,
    pocketDovetail,
    skSlit,
    pocketSlit,
    skSideFlats,
    pocketSideFlats,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-303-1-s1', features, 'pocket-side-flats'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  return { features, tipId: 'pocket-side-flats' };
}

/**
 * Stage 2 (Slides 5–10): 頂部階梯孔 + 1×45° 倒角 + 中心圓角矩形孔 + 水平階梯橫孔 + 底 Ø5 孔 + 雙 M8×1.25 螺紋孔
 */
function buildStage2(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const { features: s1Features } = buildStage1(oc, engine, registry);

  // Step 5 (Slide 5): 頂部階梯內孔旋轉除料 (Ø33 深 4 -> 30° 內縮至 M32×1.5 底孔 Ø30.5 至深 14.5 -> Ø33 退刀槽高 3 至深 17.5)
  const yTaperEnd = 60 - (16.5 - 15.25) * Math.tan(30 * DEG); // 59.278312163512966
  const skTopBore = makeSketch('sk-top-bore', '草圖5-頂部階梯孔截面', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('tb-axis', 0, 45, 0, 66, true),
    makeLine('tb-1', 0, 65, 16.5, 65),
    makeLine('tb-2', 16.5, 65, 16.5, 60),
    makeLine('tb-3', 16.5, 60, 15.25, yTaperEnd),
    makeLine('tb-4', 15.25, yTaperEnd, 15.25, 49.5),
    makeLine('tb-5', 15.25, 49.5, 16.5, 49.5),
    makeLine('tb-6', 16.5, 49.5, 16.5, 46.5),
    makeLine('tb-7', 16.5, 46.5, 0, 46.5),
    makeLine('tb-8', 0, 46.5, 0, 65),
  ]);
  const grooveTopBore: GrooveFeature = {
    id: 'groove-top-bore',
    name: '旋轉除料1-頂部階梯內孔',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-top-bore',
    axisRef: 'tb-axis',
    angle: 360,
    isReversed: false,
  };

  const preChamferFeatures: FeatureNode[] = [...s1Features, skTopBore, grooveTopBore];
  engine.recomputeDocument(
    makeSingleBodyDoc('doc-303-1-s2-pre-chamfer', preChamferFeatures, 'groove-top-bore'),
    oc,
    { skipTessellation: true }
  );
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  // Step 6 (Slide 6): 頂部 Ø33 孔口 1×45° 倒角 (R16.5 @ Y=64)
  const topBoreShape = registry.get('groove-top-bore')!;
  const topBoreEdges = pickEdgeRefs(
    oc,
    topBoreShape,
    'groove-top-bore',
    (e) =>
      Math.abs(e.mid.y - 64) < 0.05 &&
      e.radius !== undefined &&
      Math.abs(e.radius - 16.5) < 0.05
  );
  expect(topBoreEdges.length).toBe(1);

  const chamferTopBore: ChamferFeature = {
    id: 'chamfer-top-bore',
    name: '倒角1-頂部孔口1x45',
    type: 'CHAMFER',
    isVisible: true,
    isSuppressed: false,
    distance: 1.0,
    targetEdges: topBoreEdges,
  };

  // Step 7 (Slide 7): 中心圓角矩形深槽 (寬 24 X∈[-12,12]、長 38 Z∈[-15,+23]、四角 R8，由 Y=14.5 向上至 Y=48.5，高 34)
  // 起草面設於燕尾槽空腔 Y=14.0 向上除料 34.5 至 Y=48.5，避免 Y=14.5 共面碎面
  // plane-top: u = +X, v = -Z => Z∈[-15,+23] 對應 v∈[-23,+15]
  const planeY14: SketchPlaneDefinition = {
    id: 'plane-top-y14',
    name: '上基準面(Y=14)',
    origin: { x: 0, y: 14.0, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const skOblong = makeSketch('sk-oblong', '草圖6-中心圓角矩形孔', 'plane-top', planeY14, [
    makeLine('ob-s1', -4, -23, 4, -23),
    makeArcByStartEnd('ob-a1', 4, -15, 4, -23, 12, -15, true),
    makeLine('ob-s2', 12, -15, 12, 7),
    makeArcByStartEnd('ob-a2', 4, 7, 12, 7, 4, 15, true),
    makeLine('ob-s3', 4, 15, -4, 15),
    makeArcByStartEnd('ob-a3', -4, 7, -4, 15, -12, 7, true),
    makeLine('ob-s4', -12, 7, -12, -15),
    makeArcByStartEnd('ob-a4', -4, -15, -12, -15, -4, -23, true),
  ]);
  const pocketOblong: PocketFeature = {
    id: 'pocket-oblong',
    name: '伸長除料4-中心圓角矩形孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-oblong',
    depth: 34.5,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: false, // +Y 向上除料：14.0 -> 48.5
  };

  // Step 8 (Slide 8): 水平階梯橫孔旋轉除料 (軸心 Y=32 沿 Z 軸；+Z 側 Ø30 深 11、中段 Ø18、-Z 側 Ø28 深 20)
  // plane-right: u = -Z, v = +Y => +Z 對應負 u，-Z 對應正 u
  const skTransverse = makeSketch(
    'sk-transverse-bore',
    '草圖7-水平階梯橫孔截面',
    'plane-right',
    SKETCH_PLANE_RIGHT,
    [
      makeLine('hb-axis', -42, 32, 42, 32, true),
      makeLine('hb-1', -42, 32, -42, 47), // Ø30 (R15) at +Z side (u = -42..-27)
      makeLine('hb-2', -42, 47, -27, 47),
      makeLine('hb-3', -27, 47, -27, 41), // Ø18 (R9) middle (u = -27..+18)
      makeLine('hb-4', -27, 41, 18, 41),
      makeLine('hb-5', 18, 41, 18, 46), // Ø28 (R14) at -Z side (u = +18..+42)
      makeLine('hb-6', 18, 46, 42, 46),
      makeLine('hb-7', 42, 46, 42, 32),
      makeLine('hb-8', 42, 32, -42, 32),
    ]
  );
  const grooveTransverse: GrooveFeature = {
    id: 'groove-transverse-bore',
    name: '旋轉除料2-水平階梯橫孔',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-transverse-bore',
    axisRef: 'hb-axis',
    angle: 360,
    isReversed: false,
  };

  // Step 9 (Slide 9): 底面 Ø5 盲孔 (X = -30, Z = 0，深 10，118° 鑽尖，孔口 0.3×45° 倒角)
  const planeBottomOut: SketchPlaneDefinition = {
    id: 'plane-bottom-out',
    name: '底面基準面(Y=0, 法向-Y)',
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: -1, z: 0 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 0, z: 1 },
  };
  const skHoleD5 = makeSketch('sk-hole-d5', '草圖8-底部Ø5孔位', 'plane-top', planeBottomOut, [
    makePoint('pt-d5', -30, 0),
  ]);
  const holeD5: HoleFeature = {
    id: 'hole-d5',
    name: '異型孔1-底部Ø5盲孔',
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hole-d5',
    holeCutType: 'COUNTERSINK',
    threadStandard: 'NONE',
    diameter: 5.0,
    depthType: 'DIMENSION',
    depth: 10.0,
    holeCutDiameter: 5.6, // (5.6 - 5.0)/2 = 0.3 mm @ 45°
    holeCutAngle: 90,
    drillPoint: 'ANGLED',
    drillPointAngle: 118,
    threaded: false,
  };

  // Step 10 (Slide 10): 側面雙 M8×1.25 螺紋貫通孔 (Y = 7, Z = ±15，自 +X 貫穿至 1mm 窄縫 X=23，ISO 底孔 Ø6.647)
  const planeRightX42: SketchPlaneDefinition = {
    id: 'plane-right-x42',
    name: '右基準面偏移(X=+42)',
    origin: { x: 42, y: 0, z: 0 },
    normal: { x: 1, y: 0, z: 0 },
    xDir: { x: 0, y: 0, z: -1 },
    yDir: { x: 0, y: 1, z: 0 },
  };
  const skHolesM8 = makeSketch('sk-holes-m8', '草圖9-雙M8螺紋孔位', 'plane-right', planeRightX42, [
    makePoint('pt-m8-posz', -15, 7),
    makePoint('pt-m8-negz', 15, 7),
  ]);
  const holesM8: HoleFeature = {
    id: 'holes-m8',
    name: '異型孔2-雙M8x1.25螺紋孔',
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-holes-m8',
    holeCutType: 'NONE',
    threadStandard: 'ISO_METRIC_COARSE',
    threadSize: 'M8',
    diameter: 6.647, // R = 3.3235 mm (ISO M8x1.25 minor dia)
    depthType: 'DIMENSION',
    depth: 19.5, // X = 42 -> 22.5 (止於 22..23 窄縫內，不切穿 X=22 內壁)
    drillPoint: 'FLAT',
    drillPointAngle: 118,
    threaded: true,
    modelThreadRelief: false,
  };

  const features: FeatureNode[] = [
    ...preChamferFeatures,
    chamferTopBore,
    skOblong,
    pocketOblong,
    skTransverse,
    grooveTransverse,
    skHoleD5,
    holeD5,
    skHolesM8,
    holesM8,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-303-1-s2', features, 'holes-m8'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  return { features, tipId: 'holes-m8' };
}

/**
 * Stage 3 (Slides 11–12): Z=+38 平面刻劃線與數字「0」(深 0.1) + 外緣 Ø86 100× 90° 滾花直槽環狀陣列
 */
function buildStage3(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const { features: s2Features } = buildStage2(oc, engine, registry);

  // Step 11 (Slide 11): Z=+38 平面刻劃線 (30° 徑向 r=15..21、寬 0.1、深 0.1) 與數字「0」(高 2、寬 1、深 0.1、底緣 r=16、左側偏距 2.5)
  const planeFrontZ38: SketchPlaneDefinition = {
    id: 'plane-front-z38',
    name: '前基準面偏移(Z=+38)',
    origin: { x: 0, y: 0, z: 38 },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
  const boreCenter: Point2D = { x: 0, y: 32 };
  // 沿 30° 徑向單位向量 uR 與其左側正交切向單位向量 uT
  const uR: Point2D = { x: -Math.sin(30 * DEG), y: Math.cos(30 * DEG) }; // (-0.5, +0.866025)
  const uT: Point2D = { x: -Math.cos(30 * DEG), y: -Math.sin(30 * DEG) }; // (-0.866025, -0.5)
  const toTickXY = (r: number, t: number): Point2D => ({
    x: boreCenter.x + r * uR.x + t * uT.x,
    y: boreCenter.y + r * uR.y + t * uT.y,
  });

  // 刻劃線：由 Ø30 內孔空腔內側 r=14.0 延伸至 r=21.0，寬 0.1 (±0.05)
  const t1 = toTickXY(14.0, -0.05);
  const t2 = toTickXY(21.0, -0.05);
  const t3 = toTickXY(21.0, 0.05);
  const t4 = toTickXY(14.0, 0.05);

  const skTick = makeSketch('sk-engrave-tick', '草圖10-刻度線', 'plane-front', planeFrontZ38, [
    makeLine('tk-1', t1.x, t1.y, t2.x, t2.y),
    makeLine('tk-2', t2.x, t2.y, t3.x, t3.y),
    makeLine('tk-3', t3.x, t3.y, t4.x, t4.y),
    makeLine('tk-4', t4.x, t4.y, t1.x, t1.y),
  ]);
  const pocketTick: PocketFeature = {
    id: 'pocket-engrave-tick',
    name: '伸長除料5-30度刻度線',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-engrave-tick',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true, // 沿 -Z 向內切 0.1 mm (Z=38 -> 37.9)
  };

  // 數字「0」：高 2 (r=16..18 中心 r=17)、寬 1 (距刻線偏距 2.5 -> t=1.5..2.5 中心 t=2.0)、外環 4 段 + 內環 8 段三次 B-Spline
  const zeroCenter = toTickXY(17.0, 2.0);
  const zeroOuter = buildOvalBSplineSegments('z0-out', zeroCenter, 0.5, 1.0, uT, uR, 4);
  const zeroInner = buildOvalBSplineSegments('z0-in', zeroCenter, 0.34, 0.84, uT, uR, 8);
  const skZero = makeSketch('sk-engrave-zero', '草圖11-數字0刻字', 'plane-front', planeFrontZ38, [
    ...zeroOuter,
    ...zeroInner,
  ]);
  const pocketZero: PocketFeature = {
    id: 'pocket-engrave-zero',
    name: '伸長除料6-數字0刻字',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-engrave-zero',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true, // 沿 -Z 向內切 0.1 mm (Z=38 -> 37.9)
  };

  // Step 12 (Slide 12): 外緣 Ø86 100× 90° 滾花 V 型直槽 (弦寬 2 @ R43，均佈 3.6° × 100)
  // plane-top @ Y=64: u = +X, v = -Z => θ=0° (Z=+43) 位於 v = -43
  const planeTopY64: SketchPlaneDefinition = {
    id: 'plane-top-y64',
    name: '上基準面偏移(Y=64)',
    origin: { x: 0, y: 64, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const zChord = Math.sqrt(43 * 43 - 1 * 1); // 42.98837052040935
  const zApex = zChord - 1.0; // 41.98837052040935 (90° V 槽谷底)
  const ext = 0.25; // 外伸 0.25 mm 至 R≈43.25，使 100 個工具體於空間中兩兩嚴格不相交
  const halfOuter = 1.0 + ext; // 1.25 < 2.717/2
  const zOuter = zChord + ext; // 43.23837052040935

  const skKnurl = makeSketch('sk-knurl-seed', '草圖12-滾花V型槽種子', 'plane-top', planeTopY64, [
    makeLine('kn-1', 0, -zApex, -halfOuter, -zOuter),
    makeLine('kn-2', -halfOuter, -zOuter, halfOuter, -zOuter),
    makeLine('kn-3', halfOuter, -zOuter, 0, -zApex),
  ]);
  const pocketKnurlSeed: PocketFeature = {
    id: 'pocket-knurl-seed',
    name: '伸長除料7-滾花種子槽',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-knurl-seed',
    depth: 12.0, // Y=64 向下至 Y=52 (完整貫穿 R43 外緣與上下斜面，且高於 R40 頸底)
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true, // -Y 向下除料
  };

  const axisY: DatumLineFeature = {
    id: 'axis-y',
    name: '基準軸1-Y旋轉軸',
    type: 'DATUM_LINE',
    isVisible: false,
    isSuppressed: false,
    mode: 'TWO_POINTS',
    pointRef1: { x: 0, y: 0, z: 0 },
    pointRef2: { x: 0, y: 64, z: 0 },
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 1, z: 0 },
    displayLength: 80,
  };

  const patternKnurl: CircularPatternFeature = {
    id: 'pattern-knurl-100',
    name: '環狀陣列1-100x外緣滾花',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-knurl-seed'],
    axisRef: 'axis-y',
    count: 100,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };

  const features: FeatureNode[] = [
    ...s2Features,
    skTick,
    pocketTick,
    skZero,
    pocketZero,
    skKnurl,
    pocketKnurlSeed,
    axisY,
    patternKnurl,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-303-1-s3', features, 'pattern-knurl-100'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  return { features, tipId: 'pattern-knurl-100' };
}

describe('Exam 303-1 (搪孔器本體 15200-1060303 1/3) Headless OCCT 3-Stage Verification', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('Stage 1 (303-1-1.stp): Revolve Base + Dovetail Groove + 1mm Slit + Symmetric 76mm Side Flats', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const truth = measureGroundTruthStep(oc, '303-1-1.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const { tipId } = buildStage1(oc, engine, registry);

    const finalShape = registry.get(tipId)!;
    const stepBytes = exportStepFromShapes(oc, [finalShape]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;

    console.info('[303-1 Stage 1]', {
      truth: {
        solids: truth.solids,
        faces: truth.faces,
        P: truth.plane,
        C: truth.cyl,
        K: truth.cone,
        T: truth.torus,
        R: truth.rev,
        B: truth.bspline,
        vol: +truth.volume.toFixed(3),
        spans: truth.sortedSpans.map((v) => +v.toFixed(3)),
      },
      modeled: {
        solids: modeled.solids,
        faces: modeled.faces,
        P: modeled.plane,
        C: modeled.cyl,
        K: modeled.cone,
        T: modeled.torus,
        R: modeled.rev,
        B: modeled.bspline,
        vol: +modeled.volume.toFixed(3),
        spans: modeled.sortedSpans.map((v) => +v.toFixed(3)),
      },
      volErrPct: +volErrPct.toFixed(4),
    });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    expect(modeled.plane).toBe(truth.plane);
    expect(modeled.cyl).toBe(truth.cyl);
    expect(modeled.cone).toBe(truth.cone);
    expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
    expect(modeled.bspline).toBe(truth.bspline);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 120000);

  it('Stage 2 (303-1-2.stp): Top Stepped Bore + 1x45 Chamfer + Central Oblong + Transverse Bore + Ø5 & 2xM8 Holes', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const truth = measureGroundTruthStep(oc, '303-1-2.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const { tipId } = buildStage2(oc, engine, registry);

    const finalShape = registry.get(tipId)!;
    const stepBytes = exportStepFromShapes(oc, [finalShape]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;

    console.info('[303-1 Stage 2]', {
      truth: {
        solids: truth.solids,
        faces: truth.faces,
        P: truth.plane,
        C: truth.cyl,
        K: truth.cone,
        T: truth.torus,
        R: truth.rev,
        B: truth.bspline,
        vol: +truth.volume.toFixed(3),
        spans: truth.sortedSpans.map((v) => +v.toFixed(3)),
      },
      modeled: {
        solids: modeled.solids,
        faces: modeled.faces,
        P: modeled.plane,
        C: modeled.cyl,
        K: modeled.cone,
        T: modeled.torus,
        R: modeled.rev,
        B: modeled.bspline,
        vol: +modeled.volume.toFixed(3),
        spans: modeled.sortedSpans.map((v) => +v.toFixed(3)),
      },
      volErrPct: +volErrPct.toFixed(4),
    });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    expect(modeled.plane).toBe(truth.plane);
    expect(modeled.cyl).toBe(truth.cyl);
    expect(modeled.cone).toBe(truth.cone);
    expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
    expect(modeled.bspline).toBe(truth.bspline);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 180000);

  it('Stage 3 (303-1-3.stp): 30° Tick Mark + Digit "0" Engraving + 100x Rim Knurling Pattern', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const truth = measureGroundTruthStep(oc, '303-1-3.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const { tipId } = buildStage3(oc, engine, registry);

    const finalShape = registry.get(tipId)!;
    const stepBytes = exportStepFromShapes(oc, [finalShape]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;

    console.info('[303-1 Stage 3]', {
      truth: {
        solids: truth.solids,
        faces: truth.faces,
        P: truth.plane,
        C: truth.cyl,
        K: truth.cone,
        T: truth.torus,
        R: truth.rev,
        B: truth.bspline,
        LE: truth.linExt,
        vol: +truth.volume.toFixed(3),
        spans: truth.sortedSpans.map((v) => +v.toFixed(3)),
      },
      modeled: {
        solids: modeled.solids,
        faces: modeled.faces,
        P: modeled.plane,
        C: modeled.cyl,
        K: modeled.cone,
        T: modeled.torus,
        R: modeled.rev,
        B: modeled.bspline,
        LE: modeled.linExt,
        vol: +modeled.volume.toFixed(3),
        spans: modeled.sortedSpans.map((v) => +v.toFixed(3)),
      },
      volErrPct: +volErrPct.toFixed(4),
    });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    expect(modeled.plane).toBe(truth.plane);
    expect(modeled.cyl).toBe(truth.cyl);
    expect(modeled.cone).toBe(truth.cone);
    expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
    expect(modeled.bspline + modeled.linExt).toBe(truth.bspline + truth.linExt);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 240000);

  it('Phase 2 UI Repro (exam-303-1-s14-repro.json): S1.4 micro-grazing POCKET recovers cleanly with faces=33 and non-empty mesh', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const reproPath = path.resolve(process.cwd(), '../docs/handoff/exam-303-1-s14-repro.json');
    expect(fs.existsSync(reproPath)).toBe(true);
    const repro = JSON.parse(fs.readFileSync(reproPath, 'utf8')) as {
      document: DocumentTree;
    };
    const truth = measureGroundTruthStep(oc, '303-1-1.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const meshes = engine.recomputeDocument(repro.document, oc);
    const meta = engine.getLastRecomputeMetadata();

    expect(meta?.featureErrors ?? {}).toEqual({});
    expect(meta?.solidCatalog?.['body-main']?.length).toBe(1);
    const solidMesh = meshes.find(
      (m) => m.featureId === 'pocket-1797308870080' && m.bodyKind === 'SOLID'
    );
    expect(solidMesh).toBeDefined();
    expect(solidMesh!.facePositions.length).toBeGreaterThan(0);

    const finalShape = registry.get('pocket-1797308870080');
    expect(finalShape).toBeDefined();
    expect(finalShape!.IsNull()).toBe(false);

    const stepBytes = exportStepFromShapes(oc, [finalShape!]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;

    console.info('[303-1 S1.4 UI Repro]', {
      truth: {
        solids: truth.solids,
        faces: truth.faces,
        P: truth.plane,
        C: truth.cyl,
        K: truth.cone,
        T: truth.torus,
        vol: +truth.volume.toFixed(3),
      },
      modeled: {
        solids: modeled.solids,
        faces: modeled.faces,
        P: modeled.plane,
        C: modeled.cyl,
        K: modeled.cone,
        T: modeled.torus,
        vol: +modeled.volume.toFixed(3),
        spans: modeled.sortedSpans.map((v) => +v.toFixed(3)),
        facePositionsLen: solidMesh!.facePositions.length,
      },
      volErrPct: +volErrPct.toFixed(4),
    });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 120000);
});

