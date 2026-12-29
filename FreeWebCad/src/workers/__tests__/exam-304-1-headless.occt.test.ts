/**
 * 階段 1A：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060304 1/3 (果菜機本體)
 * File: FreeWebCad/src/workers/__tests__/exam-304-1-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 100% 透過專案正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 分三階段對齊標準檔 304-1-1.stp ～ 304-1-3.stp：
 *   1. featureErrors 為空，單一水密實體 (MANIFOLD_SOLID_BREP === 1)
 *   2. 排序包圍盒 sortedSpans 各軸誤差 <= 0.5 mm
 *   3. 實體體積相對誤差 <= 1.5%
 *   4. Stage 1 / Stage 2 / Stage 3 總面數與各類曲面分類（含 BSpline 與 8 Torus）與標準 STEP 精準對齊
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
  DatumPlaneFeature,
  SketchFeature,
  RevolveFeature,
  PadFeature,
  PocketFeature,
  SweepFeature,
  FilletFeature,
  ChamferFeature,
  BooleanFeature,
  CircularPatternFeature,
} from '../../types/features';
import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
} from '../../utils/sketchPlaneMath';
import { computeRotationFromNormalAndXDir } from '../../utils/datumPlanes';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { readStepStream } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';

interface StepSummaryMetrics {
  solids: number;
  faces: number;
  plane: number;
  cyl: number;
  cone: number;
  torus: number;
  rev: number;
  bspline: number;
  volume: number;
  sortedSpans: [number, number, number];
}

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

const DEG = Math.PI / 180;
const SQRT2 = Math.SQRT2;
const SQRT3 = Math.sqrt(3);

// =============================================================================
// 幾何量測與拓撲選取輔助函式
// =============================================================================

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

function countFaces(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    return idx.faceCount;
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
  let occtFaces = 0;
  try {
    const m = measureSolidBRep(oc, shape);
    volume = m.volume;
    sortedSpans = m.sortedSpans;
    occtFaces = countFaces(oc, shape);
  } finally {
    shape.delete();
  }
  return {
    solids: count(/MANIFOLD_SOLID_BREP\s*\(/g),
    faces: occtFaces,
    plane: count(/=\s*PLANE\s*\(/g),
    cyl: count(/=\s*CYLINDRICAL_SURFACE\s*\(/g),
    cone: count(/=\s*CONICAL_SURFACE\s*\(/g),
    torus: count(/=\s*TOROIDAL_SURFACE\s*\(/g),
    rev: count(/=\s*SURFACE_OF_REVOLUTION\s*\(/g),
    bspline: count(/B_SPLINE_SURFACE_WITH_KNOTS/g),
    volume,
    sortedSpans,
  };
}

function measureGroundTruthStep(
  oc: OpenCascadeInstance,
  fixtureName: string
): StepSummaryMetrics {
  const filePath = path.resolve(__dirname, '../../../e2e/fixtures', fixtureName);
  const stepStr = fs.readFileSync(filePath, 'utf8');
  return measureStepContent(oc, stepStr);
}

interface FaceProbeInfo {
  index: number;
  cx: number;
  cy: number;
  cz: number;
  area: number;
  nx: number;
  ny: number;
  nz: number;
  surfType: OcctEnumToken | undefined;
}

function probeFaces(oc: OpenCascadeInstance, shape: TopoDS_Shape): FaceProbeInfo[] {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    const out: FaceProbeInfo[] = [];
    for (let i = 0; i < idx.faceCount; i++) {
      const fShape = getSubShape(oc, idx, 'FACE', i);
      if (!fShape || fShape.IsNull()) continue;
      const face = scope.track(oc.TopoDS.Face_1(fShape));
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const area = Math.abs(props.Mass());
      const cm = scope.track(props.CentreOfMass());
      const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const surfType = getOcctEnumToken(adaptor.GetType());
      let nx = 0;
      let ny = 0;
      let nz = 0;
      if (surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane)) {
        const pln = scope.track(adaptor.Plane());
        const dir = scope.track(pln.Axis().Direction());
        const rawOrient = face.Orientation_1?.();
        const orientVal = typeof rawOrient === 'number' ? rawOrient : rawOrient?.value;
        const revEnum = oc.TopAbs_Orientation.TopAbs_REVERSED;
        const revVal = typeof revEnum === 'number' ? revEnum : revEnum.value;
        const reversed = orientVal === revVal ? -1 : 1;
        nx = dir.X() * reversed;
        ny = dir.Y() * reversed;
        nz = dir.Z() * reversed;
      }
      out.push({
        index: i,
        cx: cm.X(),
        cy: cm.Y(),
        cz: cm.Z(),
        area,
        nx,
        ny,
        nz,
        surfType,
      });
    }
    return out;
  } finally {
    scope.dispose();
  }
}

interface EdgeProbeInfo {
  index: number;
  mx: number;
  my: number;
  mz: number;
  len: number;
  curveType: OcctEnumToken | undefined;
  p0: [number, number, number];
  p1: [number, number, number];
}

function probeEdges(oc: OpenCascadeInstance, shape: TopoDS_Shape): EdgeProbeInfo[] {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    const out: EdgeProbeInfo[] = [];
    for (let i = 0; i < idx.edgeCount; i++) {
      const eShape = getSubShape(oc, idx, 'EDGE', i);
      if (!eShape || eShape.IsNull()) continue;
      const edge = scope.track(oc.TopoDS.Edge_1(eShape));
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      const len = Math.abs(props.Mass());
      if (len < 1e-5) continue;
      const cm = scope.track(props.CentreOfMass());
      const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const curveType = getOcctEnumToken(adaptor.GetType());
      const u0 = adaptor.FirstParameter();
      const u1 = adaptor.LastParameter();
      const pt0 = scope.track(adaptor.Value(u0));
      const pt1 = scope.track(adaptor.Value(u1));
      out.push({
        index: i,
        mx: cm.X(),
        my: cm.Y(),
        mz: cm.Z(),
        len,
        curveType,
        p0: [pt0.X(), pt0.Y(), pt0.Z()],
        p1: [pt1.X(), pt1.Y(), pt1.Z()],
      });
    }
    return out;
  } finally {
    scope.dispose();
  }
}

function findMatchingFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (f: FaceProbeInfo) => boolean
) {
  const matches = probeFaces(oc, shape).filter(predicate);
  const scope = new OCCTScope();
  try {
    return matches.map((m) =>
      createTopoSubShapeRef(oc, shape, 'FACE', m.index, sourceFeatureId, `${sourceFeatureId}:FACE`, scope)
    );
  } finally {
    scope.dispose();
  }
}

function findMatchingEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (e: EdgeProbeInfo) => boolean
) {
  const matches = probeEdges(oc, shape).filter(predicate);
  const scope = new OCCTScope();
  try {
    return matches.map((m) =>
      createTopoSubShapeRef(oc, shape, 'EDGE', m.index, sourceFeatureId, `${sourceFeatureId}:EDGE`, scope)
    );
  } finally {
    scope.dispose();
  }
}

// =============================================================================
// 草圖實體建構器
// =============================================================================

function makeLine(
  id: string,
  start: Point2D,
  end: Point2D,
  isConstruction = false
): SketchLineEntity {
  return { id, type: 'LINE', start, end, isConstruction };
}

function makeCircle(
  id: string,
  center: Point2D,
  radius: number,
  isConstruction = false
): SketchCircleEntity {
  return { id, type: 'CIRCLE', center, radius, isConstruction };
}

function makeArc(
  id: string,
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  isConstruction = false
): SketchArcEntity {
  return { id, type: 'ARC', center, radius, startAngle, endAngle, isConstruction };
}

function makeSketch(
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  entitiesArr: SketchEntity[],
  attachmentOffset?: number
): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const e of entitiesArr) entities[e.id] = e;
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId,
    plane,
    ...(attachmentOffset !== undefined ? { attachmentOffset } : {}),
    entities,
    constraints: {},
  };
}

function makeOffsetTopPlane(yOffset: number): SketchPlaneDefinition {
  // SKETCH_PLANE_TOP: origin=(0,0,0), normal=(0,1,0), xDir=(1,0,0), yDir=(0,0,-1)
  return {
    id: `plane-top-y-${yOffset}`,
    name: `Top Y=${yOffset}`,
    origin: { x: 0, y: yOffset, z: 0 },
    normal: { ...SKETCH_PLANE_TOP.normal },
    xDir: { ...SKETCH_PLANE_TOP.xDir },
    yDir: { ...SKETCH_PLANE_TOP.yDir },
  };
}

function makeDatumPlaneOffsetTop(id: string, name: string, yOffset: number): DatumPlaneFeature {
  const plane = makeOffsetTopPlane(yOffset);
  return {
    id,
    name,
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    referenceMode: 'OFFSET',
    referencePlaneId: 'plane-top',
    offsetDistance: yOffset,
    placement: {
      position: { ...plane.origin },
      rotation: computeRotationFromNormalAndXDir(plane.normal, plane.xDir),
    },
  };
}

function makeDoc(features: FeatureNode[], tipFeatureId: string): DocumentTree {
  return {
    id: 'doc-exam-304-1',
    name: '果菜機本體 (15200-1060304 1/3)',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: '果菜機本體',
        placement: DEFAULT_PLACEMENT,
        features,
        tipFeatureId,
      },
    ],
  };
}

function evalAndAssertOk(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry,
  features: FeatureNode[],
  stepLabel: string
): { tipId: string; shape: TopoDS_Shape; faces: number; volume: number } {
  const tipId = features[features.length - 1].id;
  const doc = makeDoc(features, tipId);
  engine.recomputeDocument(doc, oc, { skipTessellation: true });
  const featureErrors = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
  if (Object.keys(featureErrors).length > 0) {
    console.error(`[${stepLabel}] featureErrors:`, featureErrors);
  }
  expect(featureErrors).toEqual({});
  const shape = registry.get(tipId)!;
  expect(shape).toBeTruthy();
  const faces = countFaces(oc, shape);
  const { volume } = measureSolidBRep(oc, shape);
  console.info(`[Milestone ${stepLabel}]`, {
    tipId,
    faces,
    vol: +volume.toFixed(3),
  });
  return { tipId, shape, faces, volume };
}

// =============================================================================
// 階段 1：杯體旋轉 + 倒嘴伸長 + 斜切頂面 + 45° 掃掠溝槽 × 4
// =============================================================================

function buildStage1Features(): FeatureNode[] {
  const features: FeatureNode[] = [];

  // 共用基準軸：Y 主軸
  const axisY: DatumLineFeature = {
    id: 'axis-y',
    name: '基準軸1-Y主軸',
    type: 'DATUM_LINE',
    isVisible: true,
    isSuppressed: false,
    mode: 'TWO_POINTS',
    pointRef1: { x: 0, y: 0, z: 0 },
    pointRef2: { x: 0, y: 100, z: 0 },
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 1, z: 0 },
    displayLength: 260,
  };
  features.push(axisY);

  // Step 1: 旋轉杯體 (Ø90底, R300.5弧至Ø140@Y=120, Ø140至Y=165, Ø148至Y=195)
  // Arc center = (-230.5, 120), R = 300.5
  // Start point (45, 0) -> angle = atan2(0 - 120, 45 - (-230.5)) = atan2(-120, 275.5)
  // End point (70, 120) -> angle = 0
  const arcStartAngle = Math.atan2(-120, 275.5);
  const skCup = makeSketch('sk-cup-revolve', '草圖1-杯體旋轉截面', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('cup-axis', { x: 0, y: -10 }, { x: 0, y: 210 }, true),
    makeLine('cup-bot', { x: 0, y: 0 }, { x: 45, y: 0 }),
    makeArc('cup-arc', { x: -230.5, y: 120 }, 300.5, arcStartAngle, 0),
    makeLine('cup-mid', { x: 70, y: 120 }, { x: 70, y: 165 }),
    makeLine('cup-step', { x: 70, y: 165 }, { x: 74, y: 165 }),
    makeLine('cup-lip', { x: 74, y: 165 }, { x: 74, y: 195 }),
    makeLine('cup-top', { x: 74, y: 195 }, { x: 0, y: 195 }),
    makeLine('cup-close', { x: 0, y: 195 }, { x: 0, y: 0 }),
  ]);
  features.push(skCup);

  const revCup: RevolveFeature = {
    id: 'rev-cup-body',
    name: '旋轉1-杯體主體',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cup-revolve',
    axisRef: 'cup-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };
  features.push(revCup);

  // Step 2: 倒嘴伸長 (右基準面 YZ, X=0, normal=(1,0,0), xDir=(0,0,-1), yDir=(0,1,0))
  // 半圓 Ø60 (R30), 圓心 (u=0, v=195), 下半圓 π → 2π (或 -π → 0)
  // 沿 -X 伸長 95 mm (isReversed: true，因 SKETCH_PLANE_RIGHT normal = +X)
  const skSpout = makeSketch('sk-spout', '草圖2-倒嘴半圓', 'plane-right', SKETCH_PLANE_RIGHT, [
    makeArc('sp-arc', { x: 0, y: 195 }, 30, Math.PI, 2 * Math.PI),
    makeLine('sp-top', { x: 30, y: 195 }, { x: -30, y: 195 }),
  ]);
  features.push(skSpout);

  const padSpout: PadFeature = {
    id: 'pad-spout',
    name: '伸長1-倒嘴實心',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-spout',
    depth: 95,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: true,
  };
  features.push(padSpout);

  // Step 3: 頂部斜面除料 (前基準面 XY: 從 (-60, 195) 斜切至 (+74, 175)，距 Y=165 台階高 10 mm，右側沿同斜率延伸至 X=80 避開相切殘留)
  const slopeY80 = 195 - (20 * (80 - -60)) / 134;
  const skSlope = makeSketch('sk-top-slope', '草圖3-頂部斜面除料', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('sl-diag', { x: -60, y: 195 }, { x: 80, y: slopeY80 }),
    makeLine('sl-r', { x: 80, y: slopeY80 }, { x: 80, y: 210 }),
    makeLine('sl-t', { x: 80, y: 210 }, { x: -60, y: 210 }),
    makeLine('sl-l', { x: -60, y: 210 }, { x: -60, y: 195 }),
  ]);
  features.push(skSlope);

  const pocketSlope: PocketFeature = {
    id: 'pocket-top-slope',
    name: '除料1-頂部斜面',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-top-slope',
    depth: 200,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
  };
  features.push(pocketSlope);

  // Step 4: 45° 基準面 + 掃掠除料導流凹槽 + 4× 環狀陣列
  // 45° 平面：包含 Y 軸，局部 xDir = (cos45, 0, sin45) = (+1/√2, 0, +1/√2)，yDir = (0, 1, 0)
  // normal = xDir × yDir = (-sin45, 0, cos45) = (-1/√2, 0, 1/√2)
  const dp45Plane: SketchPlaneDefinition = {
    id: 'dp-45',
    name: '45deg Flute Plane',
    origin: { x: 0, y: 0, z: 0 },
    xDir: { x: 1 / SQRT2, y: 0, z: 1 / SQRT2 },
    yDir: { x: 0, y: 1, z: 0 },
    normal: { x: -1 / SQRT2, y: 0, z: 1 / SQRT2 },
  };
  const dp45: DatumPlaneFeature = {
    id: 'dp-45',
    name: '基準面4-45度導流面',
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    referenceMode: 'ANGLE',
    referencePlaneId: 'plane-front',
    angle: -45,
    offsetDistance: 0,
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: computeRotationFromNormalAndXDir(dp45Plane.normal, dp45Plane.xDir),
    },
  };
  features.push(dp45);

  // 導流槽路徑：從 (r=46, y=0) 沿 95°(外傾 5°) 至 y=110，再沿 60°(外傾 30°) 上升 40 至 y=150
  const r0 = 46;
  const r1 = r0 + 110 * Math.tan(5 * DEG);
  const r2 = r1 + 40 / Math.tan(60 * DEG);
  const skFlutePath = makeSketch('sk-flute-path', '草圖4-導流槽路徑', 'dp-45', dp45Plane, [
    makeLine('fp-1', { x: r0, y: 0 }, { x: r1, y: 110 }),
    makeLine('fp-2', { x: r1, y: 110 }, { x: r2, y: 150 }),
  ]);
  features.push(skFlutePath);

  // 導流槽截面（位於上基準面 Y=0，注意 SKETCH_PLANE_TOP: xDir=(1,0,0), yDir=(0,0,-1)）
  // 路徑起點世界座標為 (46/√2, 0, 46/√2) -> 在 SKETCH_PLANE_TOP 的局部座標為 (u = 46/√2, v = -46/√2)
  // 50×50 正方形沿 +X, +Z（即 +u, -v）向外展開，內角位於 (u0, v0)
  const u0 = r0 / SQRT2;
  const v0 = -r0 / SQRT2;
  const skFluteProfile = makeSketch(
    'sk-flute-profile',
    '草圖5-導流槽50x50截面',
    'plane-top',
    SKETCH_PLANE_TOP,
    [
      makeLine('fprof-1', { x: u0, y: v0 }, { x: u0 + 50, y: v0 }),
      makeLine('fprof-2', { x: u0 + 50, y: v0 }, { x: u0 + 50, y: v0 - 50 }),
      makeLine('fprof-3', { x: u0 + 50, y: v0 - 50 }, { x: u0, y: v0 - 50 }),
      makeLine('fprof-4', { x: u0, y: v0 - 50 }, { x: u0, y: v0 }),
    ]
  );
  features.push(skFluteProfile);

  const sweepFlute: SweepFeature = {
    id: 'sweep-flute',
    name: '掃掠除料1-導流凹槽',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'SUBTRACT',
    profileSketchId: 'sk-flute-profile',
    pathSketchId: 'sk-flute-path',
    orientationMode: 'FIXED',
    transitionMode: 'RIGHT_CORNER',
  };
  features.push(sweepFlute);

  const patternFlute: CircularPatternFeature = {
    id: 'pattern-flute-4',
    name: '環狀陣列1-4向導流凹槽',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['sweep-flute'],
    axisRef: 'axis-y',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };
  features.push(patternFlute);

  return features;
}

// =============================================================================
// 階段 2：5mm 薄殼 + 底座外殼(R155/R12)與內腔(R150/R7) + 把手(腹板/翼緣/Ø36凸台)
// =============================================================================

function buildStage2Features(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const features = buildStage1Features();
  const s1 = evalAndAssertOk(oc, engine, registry, features, 'S1-end');

  // Step 5 (路線 A1): 標準特徵精確 5 mm 內腔工具體（獨立多實體）+ BOOLEAN CUT
  // 5A. 主內腔旋轉體：Y=5..205, 內弧 R295.5 (圓心同外弧 (-230.5, 120)), 內壁 R65 / R69, 內階梯 Y=170
  const rInArc = 295.5;
  const cxArc = 70 - 300.5;
  const cyArc = 120;
  const xCavBotIn = cxArc + Math.sqrt(rInArc * rInArc - (cyArc - 5) * (cyArc - 5));
  const aInStart = Math.atan2(5 - cyArc, xCavBotIn - cxArc);
  const skCavityRevolve = makeSketch('sk-cavity-revolve', '草圖5A-內腔旋轉截面5mm等距', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('cr-bot', { x: 0, y: 5 }, { x: xCavBotIn, y: 5 }),
    makeArc('cr-arc', { x: cxArc, y: cyArc }, rInArc, aInStart, 0),
    makeLine('cr-v1', { x: 65, y: 120 }, { x: 65, y: 170 }),
    makeLine('cr-step', { x: 65, y: 170 }, { x: 69, y: 170 }),
    makeLine('cr-v2', { x: 69, y: 170 }, { x: 69, y: 205 }),
    makeLine('cr-top', { x: 69, y: 205 }, { x: 0, y: 205 }),
    makeLine('cr-axis', { x: 0, y: 205 }, { x: 0, y: 5 }),
  ]);
  features.push(skCavityRevolve);

  const revCavityBody: RevolveFeature = {
    id: 'rev-cavity-body',
    name: '旋轉2-主內腔工具體',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cavity-revolve',
    axisRef: 'cr-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: false,
  };
  features.push(revCavityBody);
  evalAndAssertOk(oc, engine, registry, features, 'S2.1a-cav-rev');

  // 5B. 倒水口內腔 (R25 下半圓 + 向上延伸至 Y=205)，限定合併至 rev-cavity-body
  const skCavitySpout = makeSketch('sk-cavity-spout', '草圖5B-倒水口內腔R25', 'plane-right', SKETCH_PLANE_RIGHT, [
    makeArc('cs-arc', { x: 0, y: 195 }, 25, Math.PI, 2 * Math.PI),
    makeLine('cs-r', { x: 25, y: 195 }, { x: 25, y: 205 }),
    makeLine('cs-top', { x: 25, y: 205 }, { x: -25, y: 205 }),
    makeLine('cs-l', { x: -25, y: 205 }, { x: -25, y: 195 }),
  ]);
  features.push(skCavitySpout);

  const padCavitySpout: PadFeature = {
    id: 'pad-cavity-spout',
    name: '伸長2A-倒水口內腔',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cavity-spout',
    depth: 105,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: true,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['rev-cavity-body'],
  };
  features.push(padCavitySpout);
  evalAndAssertOk(oc, engine, registry, features, 'S2.1b-cav-spout');

  // 5C. 精確 5 mm 內偏 4 條導流肋除料（Δr(β) = 5·√(2 + tan²β)），限定作用於 rev-cavity-body
  const tan5 = Math.tan(5 * DEG);
  const tan30 = Math.tan(30 * DEG);
  const dr1 = 5 * Math.sqrt(2 + tan5 * tan5);
  const dr2 = 5 * Math.sqrt(2 + tan30 * tan30);
  const yKneeIn = 110 + (dr2 - dr1) / (tan30 - tan5);
  const rIn0 = 46 - dr1;
  const rInKnee = rIn0 + yKneeIn * tan5;
  const rInTop = rInKnee + (160 - yKneeIn) * tan30;

  const dp45Plane: SketchPlaneDefinition = {
    id: 'dp-45',
    name: '45deg Flute Plane',
    origin: { x: 0, y: 0, z: 0 },
    xDir: { x: 1 / SQRT2, y: 0, z: 1 / SQRT2 },
    yDir: { x: 0, y: 1, z: 0 },
    normal: { x: -1 / SQRT2, y: 0, z: 1 / SQRT2 },
  };
  const skCavFlutePath = makeSketch('sk-cavity-flute-path', '草圖5C-內腔導流肋5mm偏置路徑', 'dp-45', dp45Plane, [
    makeLine('cfp-1', { x: rIn0, y: 0 }, { x: rInKnee, y: yKneeIn }),
    makeLine('cfp-2', { x: rInKnee, y: yKneeIn }, { x: rInTop, y: 160 }),
  ]);
  features.push(skCavFlutePath);

  const uCav0 = rIn0 / SQRT2;
  const vCav0 = -rIn0 / SQRT2;
  const skCavFluteProfile = makeSketch('sk-cavity-flute-profile', '草圖5D-內腔導流肋60x60截面', 'plane-top', SKETCH_PLANE_TOP, [
    makeLine('cfpr-1', { x: uCav0, y: vCav0 }, { x: uCav0 + 60, y: vCav0 }),
    makeLine('cfpr-2', { x: uCav0 + 60, y: vCav0 }, { x: uCav0 + 60, y: vCav0 - 60 }),
    makeLine('cfpr-3', { x: uCav0 + 60, y: vCav0 - 60 }, { x: uCav0, y: vCav0 - 60 }),
    makeLine('cfpr-4', { x: uCav0, y: vCav0 - 60 }, { x: uCav0, y: vCav0 }),
  ]);
  features.push(skCavFluteProfile);

  const sweepCavFlute: SweepFeature = {
    id: 'sweep-cavity-flute',
    name: '掃掠除料2-內腔導流肋5mm偏置',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'SUBTRACT',
    profileSketchId: 'sk-cavity-flute-profile',
    pathSketchId: 'sk-cavity-flute-path',
    orientationMode: 'FIXED',
    transitionMode: 'RIGHT_CORNER',
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['rev-cavity-body'],
  };
  features.push(sweepCavFlute);

  const patternCavFlute: CircularPatternFeature = {
    id: 'pattern-cavity-flute-4',
    name: '環狀陣列2-內腔4向導流肋',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['sweep-cavity-flute'],
    axisRef: 'axis-y',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['rev-cavity-body'],
  };
  features.push(patternCavFlute);
  evalAndAssertOk(oc, engine, registry, features, 'S2.1c-cav-flutes');

  // 5D. 布林差集掏空 Stage 1 杯體，精確形成 5 mm 薄殼與 4 條中空導流內肋
  const boolCutCavity: BooleanFeature = {
    id: 'bool-cut-cavity',
    name: '布林1-精確5mm內腔除料',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'CUT',
    targetBodyFeatureId: s1.tipId,
    toolBodyFeatureIds: ['pattern-cavity-flute-4'],
    simplifyResult: true,
  };
  features.push(boolCutCavity);
  const sShell = evalAndAssertOk(oc, engine, registry, features, 'S2.1-shell-cavity');

  // Step 6: 底座外殼（Y = -20 向上伸長 30 至 Y = +10，直接於草圖相切繪製 4×R155 + 4×R12 解析圓弧）
  const dpNeg20 = makeDatumPlaneOffsetTop('dp-y-neg20', '基準面5-底座底面Y-20', -20);
  features.push(dpNeg20);
  const planeNeg20 = makeOffsetTopPlane(-20);

  const cArc = (Math.sqrt(155 * 155 - 46.5 * 46.5) - 46.5) / SQRT2;
  const dFil = Math.sqrt(143 * 143 - cArc * cArc) - cArc;

  const makeArcBetween = (
    id: string,
    center: Point2D,
    radius: number,
    pStart: Point2D,
    pEnd: Point2D
  ): SketchArcEntity => {
    const a0 = Math.atan2(pStart.y - center.y, pStart.x - center.x);
    let a1 = Math.atan2(pEnd.y - center.y, pEnd.x - center.x);
    while (a1 <= a0) a1 += 2 * Math.PI;
    return makeArc(id, center, radius, a0, a1);
  };

  const buildOffsetCornerPt = (
    cCorner: Point2D,
    cSide: Point2D,
    rCorner: number
  ): Point2D => {
    const dx = cCorner.x - cSide.x;
    const dy = cCorner.y - cSide.y;
    const dist = Math.hypot(dx, dy);
    return {
      x: cCorner.x + (dx / dist) * rCorner,
      y: cCorner.y + (dy / dist) * rCorner,
    };
  };

  const cNE: Point2D = { x: -cArc, y: -cArc };
  const cNW: Point2D = { x: cArc, y: -cArc };
  const cSW: Point2D = { x: cArc, y: cArc };
  const cSE: Point2D = { x: -cArc, y: cArc };

  const fE: Point2D = { x: dFil, y: 0 };
  const fN: Point2D = { x: 0, y: dFil };
  const fW: Point2D = { x: -dFil, y: 0 };
  const fS: Point2D = { x: 0, y: -dFil };

  const oE0 = buildOffsetCornerPt(fE, cSE, 12);
  const oE1 = buildOffsetCornerPt(fE, cNE, 12);
  const oN0 = buildOffsetCornerPt(fN, cNE, 12);
  const oN1 = buildOffsetCornerPt(fN, cNW, 12);
  const oW0 = buildOffsetCornerPt(fW, cNW, 12);
  const oW1 = buildOffsetCornerPt(fW, cSW, 12);
  const oS0 = buildOffsetCornerPt(fS, cSW, 12);
  const oS1 = buildOffsetCornerPt(fS, cSE, 12);

  const skBaseOuter = makeSketch('sk-base-outer', '草圖6-底座外廓R155_R12', 'dp-y-neg20', planeNeg20, [
    makeArcBetween('bo-e', fE, 12, oE0, oE1),
    makeArcBetween('bo-ne', cNE, 155, oE1, oN0),
    makeArcBetween('bo-n', fN, 12, oN0, oN1),
    makeArcBetween('bo-nw', cNW, 155, oN1, oW0),
    makeArcBetween('bo-w', fW, 12, oW0, oW1),
    makeArcBetween('bo-sw', cSW, 155, oW1, oS0),
    makeArcBetween('bo-s', fS, 12, oS0, oS1),
    makeArcBetween('bo-se', cSE, 155, oS1, oE0),
  ]);
  features.push(skBaseOuter);

  const padBaseOuter: PadFeature = {
    id: 'pad-base-outer',
    name: '伸長2-底座獨立外殼',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base-outer',
    depth: 30,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: false,
  };
  features.push(padBaseOuter);
  evalAndAssertOk(oc, engine, registry, features, 'S2.2-base-pad');

  // Step 8: 底座內腔除料 (5 mm 內縮：R150 × 4 + R7 × 4，從 Y=-20 向上切 25 mm 至 Y=+5，保留 5 mm 頂板)
  const tE0 = buildOffsetCornerPt(fE, cSE, 7);
  const tE1 = buildOffsetCornerPt(fE, cNE, 7);
  const tN0 = buildOffsetCornerPt(fN, cNE, 7);
  const tN1 = buildOffsetCornerPt(fN, cNW, 7);
  const tW0 = buildOffsetCornerPt(fW, cNW, 7);
  const tW1 = buildOffsetCornerPt(fW, cSW, 7);
  const tS0 = buildOffsetCornerPt(fS, cSW, 7);
  const tS1 = buildOffsetCornerPt(fS, cSE, 7);

  const skBaseInner = makeSketch('sk-base-inner', '草圖7-底座內腔R150_R7', 'dp-y-neg20', planeNeg20, [
    makeArcBetween('bi-e', fE, 7, tE0, tE1),
    makeArcBetween('bi-ne', cNE, 150, tE1, tN0),
    makeArcBetween('bi-n', fN, 7, tN0, tN1),
    makeArcBetween('bi-nw', cNW, 150, tN1, tW0),
    makeArcBetween('bi-w', fW, 7, tW0, tW1),
    makeArcBetween('bi-sw', cSW, 150, tW1, tS0),
    makeArcBetween('bi-s', fS, 7, tS0, tS1),
    makeArcBetween('bi-se', cSE, 150, tS1, tE0),
  ]);
  features.push(skBaseInner);

  const pocketBaseInner: PocketFeature = {
    id: 'pocket-base-inner',
    name: '除料2-底座5mm空腔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base-inner',
    depth: 25,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: false,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['pad-base-outer'],
  };
  features.push(pocketBaseInner);
  evalAndAssertOk(oc, engine, registry, features, 'S2.4-base-pocket');

  // Step 9: 布林聯集合併杯體與中空底座
  const boolFuseBase: BooleanFeature = {
    id: 'bool-fuse-base',
    name: '布林2-杯體底座聯集',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: sShell.tipId,
    toolBodyFeatureIds: ['pocket-base-inner'],
    simplifyResult: true,
  };
  features.push(boolFuseBase);
  evalAndAssertOk(oc, engine, registry, features, 'S2.5-base-fuse');

  // Step 10: 把手中心腹板 (Z ∈ [-1.5, +1.5]，厚 3 mm)
  // 關鍵圓心與幾何參數（中線 Y=145/135/45, X=110, R15/R10/R70，翼緣厚 3 mm => ±1.5 mm）
  // - R16.5 / R13.5 圓心：(95, 130)
  // - R8.5 / R11.5 圓心：(90, 125)
  // - R71.5 / R68.5 圓心：(cx70, 80), cx70 = 90 + sqrt(80^2 - 45^2) = 90 + sqrt(4375) ≈ 156.14378278
  const cx70 = 90 + Math.sqrt(4375);
  // 兩圓相切方向角（從 (90,125) 指向 (cx70,80)）
  const thetaTan = Math.atan2(80 - 125, cx70 - 90); // 負角 ≈ -34.2289°
  // 外邊 R8.5 與 R71.5 切點
  const ptTanOut: Point2D = {
    x: 90 + 8.5 * Math.cos(thetaTan),
    y: 125 + 8.5 * Math.sin(thetaTan),
  };
  // 內邊 R11.5 與 R68.5 切點
  const ptTanIn: Point2D = {
    x: 90 + 11.5 * Math.cos(thetaTan),
    y: 125 + 11.5 * Math.sin(thetaTan),
  };
  // 底面 Y = 43.5 與 R71.5 / R68.5 交點
  const xBotOut = cx70 - Math.sqrt(71.5 * 71.5 - (80 - 43.5) * (80 - 43.5));
  const xBotIn = cx70 - Math.sqrt(68.5 * 68.5 - (80 - 43.5) * (80 - 43.5));

  // R71.5 / R68.5 圓弧角度（從切點在第二象限上方 -> 底點在第三象限下方，逆時針）
  const ang71Top = Math.atan2(ptTanOut.y - 80, ptTanOut.x - cx70);
  const ang71Bot = Math.atan2(43.5 - 80, xBotOut - cx70) + 2 * Math.PI;
  const ang68Top = Math.atan2(ptTanIn.y - 80, ptTanIn.x - cx70);
  const ang68Bot = Math.atan2(43.5 - 80, xBotIn - cx70) + 2 * Math.PI;

  // 左端嵌入杯壁中心 X = 67 (杯壁位於 R65..R70，Z=±10 時 r=67.74 ∈ (65,70))
  const xEmbed = 67;

  const skHandleWeb = makeSketch('sk-handle-web', '草圖8-把手中心腹板', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('hw-top', { x: xEmbed, y: 146.5 }, { x: 95, y: 146.5 }),
    makeArc('hw-r165', { x: 95, y: 130 }, 16.5, 0, Math.PI / 2),
    makeLine('hw-right', { x: 111.5, y: 130 }, { x: 111.5, y: 43.5 }),
    makeLine('hw-bot', { x: 111.5, y: 43.5 }, { x: xBotOut, y: 43.5 }),
    makeArc('hw-r715', { x: cx70, y: 80 }, 71.5, ang71Top, ang71Bot),
    makeArc('hw-r85', { x: 90, y: 125 }, 8.5, thetaTan, Math.PI / 2),
    makeLine('hw-arm-bot', { x: 90, y: 133.5 }, { x: xEmbed, y: 133.5 }),
    makeLine('hw-left', { x: xEmbed, y: 133.5 }, { x: xEmbed, y: 146.5 }),
  ]);
  features.push(skHandleWeb);

  const padHandleWeb: PadFeature = {
    id: 'pad-handle-web',
    name: '伸長3-把手中心腹板3mm',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-handle-web',
    depth: 3,
    isSymmetric: true,
    isReversed: false,
    mergeSolids: true,
  };
  features.push(padHandleWeb);
  evalAndAssertOk(oc, engine, registry, features, 'S2.6-handle-web');

  // Step 11: 把手周邊翼緣 (Z ∈ [-10, +10]，寬 20 mm，壁厚 3 mm：外 L 翼緣 + 內 C 翼緣兩封閉輪廓)
  const skHandleFlange = makeSketch(
    'sk-handle-flange',
    '草圖9-把手周邊3mm翼緣',
    'plane-front',
    SKETCH_PLANE_FRONT,
    [
      // 輪廓 A：頂部＋右側外翼緣
      makeLine('hfo-top', { x: xEmbed, y: 146.5 }, { x: 95, y: 146.5 }),
      makeArc('hfo-r165', { x: 95, y: 130 }, 16.5, 0, Math.PI / 2),
      makeLine('hfo-right', { x: 111.5, y: 130 }, { x: 111.5, y: 43.5 }),
      makeLine('hfo-bot', { x: 111.5, y: 43.5 }, { x: 108.5, y: 43.5 }),
      makeLine('hfo-in-r', { x: 108.5, y: 43.5 }, { x: 108.5, y: 130 }),
      makeArc('hfo-r135', { x: 95, y: 130 }, 13.5, 0, Math.PI / 2),
      makeLine('hfo-in-t', { x: 95, y: 143.5 }, { x: xEmbed, y: 143.5 }),
      makeLine('hfo-left', { x: xEmbed, y: 143.5 }, { x: xEmbed, y: 146.5 }),

      // 輪廓 B：下臂＋內側握柄弧翼緣
      makeLine('hfi-top', { x: xEmbed, y: 136.5 }, { x: 90, y: 136.5 }),
      makeArc('hfi-r115', { x: 90, y: 125 }, 11.5, thetaTan, Math.PI / 2),
      makeArc('hfi-r685', { x: cx70, y: 80 }, 68.5, ang68Top, ang68Bot),
      makeLine('hfi-bot', { x: xBotIn, y: 43.5 }, { x: xBotOut, y: 43.5 }),
      makeArc('hfi-r715', { x: cx70, y: 80 }, 71.5, ang71Top, ang71Bot),
      makeArc('hfi-r85', { x: 90, y: 125 }, 8.5, thetaTan, Math.PI / 2),
      makeLine('hfi-bot-arm', { x: 90, y: 133.5 }, { x: xEmbed, y: 133.5 }),
      makeLine('hfi-left', { x: xEmbed, y: 133.5 }, { x: xEmbed, y: 136.5 }),
    ]
  );
  features.push(skHandleFlange);

  const padHandleFlange: PadFeature = {
    id: 'pad-handle-flange',
    name: '伸長4-把手翼緣20mm',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-handle-flange',
    depth: 20,
    isSymmetric: true,
    isReversed: false,
    mergeSolids: true,
  };
  features.push(padHandleFlange);
  evalAndAssertOk(oc, engine, registry, features, 'S2.7-handle-flange');

  // Step 12: 把手頂部 Ø36 (R18) 圓弧凸耳（位於 Y=146.5 向下伸長 3 mm 至 Y=143.5）
  // 圓心 (X=70, Z=0)，左側以 R67.5 同心圓弧封閉於 5 mm 杯壁內部 (R65..R70)，避免突入內腔
  const dpTopBoss = makeDatumPlaneOffsetTop('dp-y-146_5', '基準面6-把手頂面Y146.5', 146.5);
  features.push(dpTopBoss);
  const planeTopBoss = makeOffsetTopPlane(146.5);

  const rWallMid = 67.5;
  const xBossInt = (rWallMid * rWallMid + 70 * 70 - 18 * 18) / (2 * 70);
  const yBossInt = Math.sqrt(rWallMid * rWallMid - xBossInt * xBossInt);
  const pBossTop: Point2D = { x: xBossInt, y: yBossInt };
  const pBossBot: Point2D = { x: xBossInt, y: -yBossInt };

  const skHandleBoss = makeSketch(
    'sk-handle-boss',
    '草圖10-把手頂部Ø36凸耳',
    'dp-y-146_5',
    planeTopBoss,
    [
      // 外弧 R18 圓心 (70, 0)：從 pBossBot 逆時針經 (88, 0) 至 pBossTop
      makeArcBetween('hb-outer', { x: 70, y: 0 }, 18, pBossBot, pBossTop),
      // 內封閉弧 R67.5 圓心 (0, 0)：從 pBossBot 逆時針經 (67.5, 0) 至 pBossTop
      makeArcBetween('hb-inner', { x: 0, y: 0 }, rWallMid, pBossBot, pBossTop),
    ]
  );
  features.push(skHandleBoss);

  const padHandleBoss: PadFeature = {
    id: 'pad-handle-boss',
    name: '伸長5-把手頂部Ø36凸耳',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-handle-boss',
    depth: 3,
    isSymmetric: false,
    isReversed: true, // planeTopBoss normal=+Y，反轉沿 -Y 向下 3 mm 至 Y=143.5
    mergeSolids: true,
  };
  features.push(padHandleBoss);
  const s2End = evalAndAssertOk(oc, engine, registry, features, 'S2-end');

  return { features, tipId: s2End.tipId };
}

// =============================================================================
// 階段 3：底部 12 卡榫(4×3) + 中卡榫 5×30° 倒角 + Ø60/Ø48 缺口環 + Ø10 底孔 + R3/R15/R5 圓角
// =============================================================================

function buildStage3Features(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const { features } = buildStage2Features(oc, engine, registry);

  // Step 13: 底部卡榫基準面 Y = -10 + 單側 3 卡榫伸長 (向上 15 mm 至 Y = +5) + 4× 環狀陣列
  const dpNeg10 = makeDatumPlaneOffsetTop('dp-y-neg10', '基準面7-卡榫底面Y-10', -10);
  features.push(dpNeg10);
  const planeNeg10 = makeOffsetTopPlane(-10);

  // 在 SKETCH_PLANE_TOP (u_sk = X, v_sk = -Z) 中：
  // 45° 徑向單位向量 eU = (1/√2, -1/√2)（對應世界 +X, +Z），切向單位向量 eW = (1/√2, 1/√2)（對應世界 +X, -Z）
  const uwToTop2D = (u: number, w: number): Point2D => ({
    x: (u + w) / SQRT2,
    y: (-u + w) / SQRT2,
  });

  const makeRectUW = (
    prefix: string,
    uMin: number,
    uMax: number,
    wMin: number,
    wMax: number
  ): SketchEntity[] => {
    const p0 = uwToTop2D(uMin, wMin);
    const p1 = uwToTop2D(uMax, wMin);
    const p2 = uwToTop2D(uMax, wMax);
    const p3 = uwToTop2D(uMin, wMax);
    return [
      makeLine(`${prefix}-1`, p0, p1),
      makeLine(`${prefix}-2`, p1, p2),
      makeLine(`${prefix}-3`, p2, p3),
      makeLine(`${prefix}-4`, p3, p0),
    ];
  };

  // 中卡榫寬 5 (w ∈ [-2.5, 2.5])，u ∈ [38, 51]（嵌入 R150 內壁 48.62 與 R155 外壁 53.64 之間）
  // 側卡榫寬 3 (中心 w = ±20 => [18.5, 21.5] 與 [-21.5, -18.5])，u ∈ [38, 49.5]
  const skLugs = makeSketch('sk-lugs', '草圖11-底部3卡榫', 'dp-y-neg10', planeNeg10, [
    ...makeRectUW('lug-mid', 38, 51, -2.5, 2.5),
    ...makeRectUW('lug-p', 38, 49.5, 18.5, 21.5),
    ...makeRectUW('lug-n', 38, 49.5, -21.5, -18.5),
  ]);
  features.push(skLugs);

  const padLugs: PadFeature = {
    id: 'pad-lugs',
    name: '伸長6-底部3卡榫',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-lugs',
    depth: 15,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: true,
  };
  features.push(padLugs);
  evalAndAssertOk(oc, engine, registry, features, 'S3.1-pad-lugs');

  const patternLugs: CircularPatternFeature = {
    id: 'pattern-lugs-4',
    name: '環狀陣列2-12向底部卡榫',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pad-lugs'],
    axisRef: 'axis-y',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };
  features.push(patternLugs);
  let cur = evalAndAssertOk(oc, engine, registry, features, 'S3.2-pattern-lugs');

  // Step 14: 四處中卡榫底內緣 5 × 30° 非對稱倒角 (d1 = 5 沿垂直內面, d2 = 5*tan30° = 5/√3 沿底面)
  const d2Chamfer = 5 / SQRT3;
  const quadDirs: Array<[number, number]> = [
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ];
  for (let qi = 0; qi < 4; qi++) {
    const [sx, sz] = quadDirs[qi];
    const exExpected = (38 * sx) / SQRT2;
    const ezExpected = (38 * sz) / SQRT2;
    const edgeRefs = findMatchingEdges(oc, cur.shape, cur.tipId, (e) => {
      if (e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line)) return false;
      return (
        Math.abs(e.my - -10) < 0.2 &&
        Math.abs(e.len - 5) < 0.2 &&
        Math.hypot(e.mx - exExpected, e.mz - ezExpected) < 1.0
      );
    });
    expect(edgeRefs.length).toBe(1);

    const refFaceRefs = findMatchingFaces(oc, cur.shape, cur.tipId, (f) => {
      if (f.surfType !== getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane)) return false;
      // 垂直內面：中心位於 Y ≈ -5, 徑向距離 ≈ 38, 法向朝向圓心 (-sx/√2, 0, -sz/√2)
      const dotIn = f.nx * (-sx / SQRT2) + f.nz * (-sz / SQRT2);
      return (
        dotIn > 0.99 &&
        Math.abs(f.cy - -5) < 1.0 &&
        Math.hypot(f.cx - exExpected, f.cz - ezExpected) < 1.0
      );
    });
    expect(refFaceRefs.length).toBe(1);

    const ch: ChamferFeature = {
      id: `chamfer-lug-${qi + 1}`,
      name: `倒角${qi + 1}-卡榫5x30度`,
      type: 'CHAMFER',
      isVisible: true,
      isSuppressed: false,
      distance: 5,
      distance2: d2Chamfer,
      targetEdges: edgeRefs,
      refFaceSubShapeRef: refFaceRefs[0],
    };
    features.push(ch);
    cur = evalAndAssertOk(oc, engine, registry, features, `S3.3-chamfer-lug-${qi + 1}`);
  }

  // Step 15: 底部 Ø60 / Ø48 雙缺口環 (Y = 0 向下伸長 18 mm 至 Y = -18，沿 45° 對角線開 8 mm 缺口 w ∈ [-4, +4])
  const u30 = Math.sqrt(30 * 30 - 4 * 4);
  const u24 = Math.sqrt(24 * 24 - 4 * 4);

  const makeRingArcCCW = (
    id: string,
    radius: number,
    pStart: Point2D,
    pEnd: Point2D
  ): SketchArcEntity => {
    const a0 = Math.atan2(pStart.y, pStart.x);
    let a1 = Math.atan2(pEnd.y, pEnd.x);
    while (a1 <= a0) a1 += 2 * Math.PI;
    return makeArc(id, { x: 0, y: 0 }, radius, a0, a1);
  };

  // 半環 A：w >= +4（位於 45° 線一側），半環 B：w <= -4（位於另一側）
  const aO0 = uwToTop2D(u30, 4);
  const aO1 = uwToTop2D(-u30, 4);
  const aI0 = uwToTop2D(u24, 4);
  const aI1 = uwToTop2D(-u24, 4);

  const bO0 = uwToTop2D(-u30, -4);
  const bO1 = uwToTop2D(u30, -4);
  const bI0 = uwToTop2D(-u24, -4);
  const bI1 = uwToTop2D(u24, -4);

  const skSplitRing = makeSketch(
    'sk-split-ring',
    '草圖12-底部Ø60_Ø48雙缺口環',
    'plane-top',
    SKETCH_PLANE_TOP,
    [
      // 半環 A
      makeRingArcCCW('sr-a-out', 30, aO0, aO1),
      makeLine('sr-a-c1', aO1, aI1),
      makeRingArcCCW('sr-a-in', 24, aI0, aI1),
      makeLine('sr-a-c2', aI0, aO0),
      // 半環 B
      makeRingArcCCW('sr-b-out', 30, bO0, bO1),
      makeLine('sr-b-c1', bO1, bI1),
      makeRingArcCCW('sr-b-in', 24, bI0, bI1),
      makeLine('sr-b-c2', bI0, bO0),
    ]
  );
  features.push(skSplitRing);

  const padSplitRing: PadFeature = {
    id: 'pad-split-ring',
    name: '伸長7-底部雙缺口環18mm',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-split-ring',
    depth: 18,
    isSymmetric: false,
    isReversed: true, // SKETCH_PLANE_TOP normal=+Y，反轉向下至 Y=-18
    mergeSolids: true,
  };
  features.push(padSplitRing);
  cur = evalAndAssertOk(oc, engine, registry, features, 'S3.4-split-ring');

  // Step 16: 底部中心 Ø10 (R5) 貫穿孔 (切穿 Y ∈ [0, +10] 杯底)
  const skCenterHole = makeSketch('sk-center-hole', '草圖13-底部中心Ø10孔', 'plane-top', SKETCH_PLANE_TOP, [
    makeCircle('ch-c', { x: 0, y: 0 }, 5),
  ]);
  features.push(skCenterHole);

  const pocketCenterHole: PocketFeature = {
    id: 'pocket-center-hole',
    name: '除料3-底部中心Ø10通孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-center-hole',
    depth: 15,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: false, // 沿 +Y 切穿 Y ∈ [0, 10]
  };
  features.push(pocketCenterHole);
  cur = evalAndAssertOk(oc, engine, registry, features, 'S3.5-center-hole');

  // Step 17: 底座頂部外緣 8 條邊 R3 圓角 (Y = +10，含 4 段 R155 與 4 段 R12，形成 8 個 Torus)
  const baseTopRimEdges = findMatchingEdges(oc, cur.shape, cur.tipId, (e) => {
    if (e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle)) return false;
    const r = Math.hypot(e.mx, e.mz);
    // 外緣 R155 中點半徑 ≈ 53.64，R12 頂點半徑 ≈ 64.07；內杯交圓半徑為 49.14
    return Math.abs(e.my - 10) < 0.2 && r > 51.5;
  });
  expect(baseTopRimEdges.length).toBe(8);

  const filletBaseTopR3: FilletFeature = {
    id: 'fillet-base-top-r3',
    name: '圓角2-底座頂部外緣R3',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 3,
    targetEdges: baseTopRimEdges,
    tangentPropagation: false,
  };
  features.push(filletBaseTopR3);
  cur = evalAndAssertOk(oc, engine, registry, features, 'S3.6-fillet-r3');

  // Step 18: 把手與杯身/凸耳連接處 4 條垂直內角邊 R15 圓角
  // - 頂翼緣 Y∈[143.5, 146.5] 與 Ø36 凸耳交線：(X ≈ 84.97, Y = 145, Z = ±10, len = 3)
  // - 下臂翼緣 Y∈[133.5, 136.5] 與 Ø140 杯身交線：(X ≈ 69.28, Y = 135, Z = ±10, len = 3)
  const handleR15Edges = findMatchingEdges(oc, cur.shape, cur.tipId, (e) => {
    if (e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line)) return false;
    if (Math.abs(e.len - 3) > 0.3) return false;
    if (Math.abs(Math.abs(e.mz) - 10) > 0.3) return false;
    const isTopBossEdge = Math.abs(e.my - 145) < 0.3 && Math.abs(e.mx - 84.967) < 0.5;
    const isLowCupEdge = Math.abs(e.my - 135) < 0.3 && Math.abs(e.mx - 69.282) < 0.5;
    return isTopBossEdge || isLowCupEdge;
  });
  expect(handleR15Edges.length).toBe(4);

  const filletHandleR15: FilletFeature = {
    id: 'fillet-handle-r15',
    name: '圓角3-把手頸部R15',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 15,
    targetEdges: handleR15Edges,
    tangentPropagation: false,
  };
  features.push(filletHandleR15);
  cur = evalAndAssertOk(oc, engine, registry, features, 'S3.7-fillet-r15');

  // Step 19: 把手底端四角 R5 圓角 (Y = 43.5, Z = ±10，左右翼緣共 4 條 X 向水平邊)
  const handleR5Edges = findMatchingEdges(oc, cur.shape, cur.tipId, (e) => {
    if (e.curveType !== getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line)) return false;
    return (
      Math.abs(e.my - 43.5) < 0.2 &&
      Math.abs(Math.abs(e.mz) - 10) < 0.2 &&
      e.mx > 92 &&
      e.mx < 112
    );
  });
  expect(handleR5Edges.length).toBe(4);

  const filletHandleR5: FilletFeature = {
    id: 'fillet-handle-r5',
    name: '圓角4-把手底端R5',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 5,
    targetEdges: handleR5Edges,
    tangentPropagation: false,
  };
  features.push(filletHandleR5);
  const s3End = evalAndAssertOk(oc, engine, registry, features, 'S3-end');

  return { features, tipId: s3End.tipId };
}

// =============================================================================
// Vitest 測試套件
// =============================================================================

describe('Exam 304-1 (果菜機本體 15200-1060304 1/3) 階段 1A 無頭 OCCT 幾何對齊驗證', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 120000);

  it('1. Stage 1 對齊 304-1-1.stp (旋轉杯體 + 倒嘴 + 斜頂切 + 4向掃掠導流槽)', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const features = buildStage1Features();
      const s1 = evalAndAssertOk(oc, engine, registry, features, 'Stage1');
      const stepStr = Buffer.from(exportStepFromShapes(oc, [s1.shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '304-1-1.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1A Stage 1 對齊 304-1-1.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        P_C_K_TR_REV_B: `${modeled.plane}/${modeled.cyl}/${modeled.cone}/${modeled.torus}/${modeled.rev}/${modeled.bspline} vs ${truth.plane}/${truth.cyl}/${truth.cone}/${truth.torus}/${truth.rev}/${truth.bspline}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
        spans: modeled.sortedSpans.map((n) => +n.toFixed(3)),
        truthSpans: truth.sortedSpans.map((n) => +n.toFixed(3)),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus + modeled.rev + modeled.bspline).toBe(
        truth.torus + truth.rev + truth.bspline
      );
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 180000);

  it('2. Stage 2 對齊 304-1-2.stp (5mm薄殼 + 底座外殼內腔 + 把手腹板翼緣凸耳)', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const { tipId } = buildStage2Features(oc, engine, registry);
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '304-1-2.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1A Stage 2 對齊 304-1-2.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        P_C_K_TR_REV_B: `${modeled.plane}/${modeled.cyl}/${modeled.cone}/${modeled.torus}/${modeled.rev}/${modeled.bspline} vs ${truth.plane}/${truth.cyl}/${truth.cone}/${truth.torus}/${truth.rev}/${truth.bspline}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
        spans: modeled.sortedSpans.map((n) => +n.toFixed(3)),
        truthSpans: truth.sortedSpans.map((n) => +n.toFixed(3)),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus + modeled.rev + modeled.bspline).toBe(
        truth.torus + truth.rev + truth.bspline
      );
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 240000);

  it('3. Stage 3 完整成品對齊 304-1-3.stp (12卡榫倒角 + 雙缺口環 + Ø10孔 + R3/R15/R5圓角)', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const { tipId } = buildStage3Features(oc, engine, registry);
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '304-1-3.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1A Stage 3 對齊 304-1-3.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        P_C_K_TR_REV_B: `${modeled.plane}/${modeled.cyl}/${modeled.cone}/${modeled.torus}/${modeled.rev}/${modeled.bspline} vs ${truth.plane}/${truth.cyl}/${truth.cone}/${truth.torus}/${truth.rev}/${truth.bspline}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
        spans: modeled.sortedSpans.map((n) => +n.toFixed(3)),
        truthSpans: truth.sortedSpans.map((n) => +n.toFixed(3)),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus).toBeGreaterThanOrEqual(truth.torus);
      expect(modeled.torus + modeled.rev + modeled.bspline).toBe(
        truth.torus + truth.rev + truth.bspline
      );
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 240000);
});
