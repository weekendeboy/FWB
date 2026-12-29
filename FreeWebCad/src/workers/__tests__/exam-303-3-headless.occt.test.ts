/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060303 3/3 (刻度旋轉軸)
 * File: FreeWebCad/src/workers/__tests__/exam-303-3-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 100% 透過專案正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 分三階段對齊標準檔 303-3-1.stp ～ 303-3-3.stp：
 *   1. featureErrors 為空，單一水密實體 (MANIFOLD_SOLID_BREP === 1)
 *   2. 排序包圍盒 sortedSpans 各軸誤差 <= 0.5 mm
 *   3. 實體體積相對誤差 <= 1.5%
 *   4. Stage 1 / Stage 2 總面數與各類曲面分類與標準 STEP 100% 一致；
 *      Stage 3 全部解析曲面 (cyl / cone / torus+rev) 100% 一致，文字採專案正式 BUILTIN_ISO_SANS 向量刻字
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
  PocketFeature,
  HoleFeature,
  FilletFeature,
  ChamferFeature,
  CircularPatternFeature,
  MirroredFeature,
} from '../../types/features';
import {
  Point2D,
  SketchEntity,
  SketchPointEntity,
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
import { generateSketchTextEntities } from '../../utils/fontTextGenerator';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { makeWireFaces } from '../cad/operations/makeWireFace';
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

function makeCircle(
  id: string,
  cx: number,
  cy: number,
  radius: number,
  isConstruction = false
): SketchCircleEntity {
  return {
    id,
    type: 'CIRCLE',
    center: { x: cx, y: cy },
    radius,
    isConstruction,
  };
}

function makeArc(
  id: string,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  isConstruction = false
): SketchArcEntity {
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
        name: '刻度旋轉軸',
        placement: DEFAULT_PLACEMENT,
        features,
        tipFeatureId,
      },
    ],
  };
}

/** 依幾何條件篩選拓撲圓邊參照 */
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

/** 產生沿斜面刻劃的矩形槽草圖圖元 (於 plane-right: u = -Z, v = +Y) */
function buildBevelTickRect(
  prefix: string,
  sStart: number,
  sEnd: number,
  nOuter = -0.2,
  nInner = 0.1
): SketchLineEntity[] {
  // 斜面自外角 B(u=3, v=15) 往內角 A(u=0, v=10)，總長 sqrt(34) ≈ 5.83095 mm
  const L = Math.hypot(3, 5);
  const tx = -3 / L;
  const ty = -5 / L;
  // 指向實體內側之單位法向量 (+5, -3) / L
  const nx = 5 / L;
  const ny = -3 / L;
  const pt = (s: number, n: number): Point2D => ({
    x: 3 + s * tx + n * nx,
    y: 15 + s * ty + n * ny,
  });
  const p1 = pt(sStart, nOuter);
  const p2 = pt(sEnd, nOuter);
  const p3 = pt(sEnd, nInner);
  const p4 = pt(sStart, nInner);
  return [
    makeLine(`${prefix}-1`, p1.x, p1.y, p2.x, p2.y),
    makeLine(`${prefix}-2`, p2.x, p2.y, p3.x, p3.y),
    makeLine(`${prefix}-3`, p3.x, p3.y, p4.x, p4.y),
    makeLine(`${prefix}-4`, p4.x, p4.y, p1.x, p1.y),
  ];
}

/**
 * 求解射線 P0 + s*D 與原點圓 R 的正交點 s (選取最近正根)
 */
function intersectRayOriginCircle(
  p0: Point2D,
  dir: Point2D,
  radius: number
): Point2D {
  const a = dir.x * dir.x + dir.y * dir.y;
  const b = 2 * (p0.x * dir.x + p0.y * dir.y);
  const c = p0.x * p0.x + p0.y * p0.y - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) {
    throw new Error(`intersectRayOriginCircle: no intersection (disc=${disc})`);
  }
  const sqrtD = Math.sqrt(disc);
  const s1 = (-b - sqrtD) / (2 * a);
  const s2 = (-b + sqrtD) / (2 * a);
  const candidates = [s1, s2].filter((s) => s > 0);
  if (candidates.length === 0) {
    throw new Error(`intersectRayOriginCircle: no positive root (s1=${s1}, s2=${s2})`);
  }
  const s = Math.min(...candidates);
  return { x: p0.x + s * dir.x, y: p0.y + s * dir.y };
}

/**
 * 建立 Slide 9 半側雙箭頭刻劃符號封閉輪廓 (plane-front: Z=0)
 * - 徑向直線條中心線位於 +Y 逆時針 14.4° (極角 104.4°)，長 1.5 (r∈[4.25,5.75])、寬 0.1
 * - 彎曲箭桿沿 R5 (內弧 R4.95、外弧 R5.05)，順時針弧長 2.0 mm (22.9183°)
 * - 上箭翼與徑向外側夾 60°、長 1.0、寬 0.1；下箭翼與徑向內側夾 55°、長 1.0、寬 0.1
 */
function buildHalfSymbolContour(): SketchEntity[] {
  const theta1 = (90 + 14.4) * DEG;
  const er: Point2D = { x: Math.cos(theta1), y: Math.sin(theta1) };
  const et: Point2D = { x: Math.sin(theta1), y: -Math.cos(theta1) }; // 順時針切向
  const toXY = (r: number, t: number): Point2D => ({
    x: r * er.x + t * et.x,
    y: r * er.y + t * et.y,
  });
  const dirToXY = (dr: number, dt: number): Point2D => ({
    x: dr * er.x + dt * et.x,
    y: dr * er.y + dt * et.y,
  });

  const w = 0.05; // 線寬 0.1 半寬
  const rBarMin = 4.25;
  const rBarMax = 5.75;
  const bBL = toXY(rBarMin, -w);
  const bTL = toXY(rBarMax, -w);
  const bTR = toXY(rBarMax, +w);
  const bBR = toXY(rBarMin, +w);

  // 箭頭頂點基準 (徑向條右緣 r=5, t=+0.05)
  const tipO = toXY(5.0, +w);

  // 上箭翼：60° CW from +er
  const du = dirToXY(Math.cos(60 * DEG), Math.sin(60 * DEG));
  const nu = dirToXY(Math.sin(60 * DEG), -Math.cos(60 * DEG)); // 外法向 (偏 +r, -t)
  const a1 = toXY(5.0 + w / Math.sin(60 * DEG), +w);
  const a2: Point2D = { x: tipO.x + 1.0 * du.x + w * nu.x, y: tipO.y + 1.0 * du.y + w * nu.y };
  const a3: Point2D = { x: tipO.x + 1.0 * du.x - w * nu.x, y: tipO.y + 1.0 * du.y - w * nu.y };
  const uiStart: Point2D = { x: tipO.x - w * nu.x, y: tipO.y - w * nu.y };
  const a4 = intersectRayOriginCircle(uiStart, du, 5.05);

  // 彎曲箭桿尾端角 (弧長 2 mm @ R5 => Δθ = 0.4 rad)
  const thetaEnd = theta1 - 2.0 / 5.0;
  const a5: Point2D = { x: 5.05 * Math.cos(thetaEnd), y: 5.05 * Math.sin(thetaEnd) };
  const a6: Point2D = { x: 4.95 * Math.cos(thetaEnd), y: 4.95 * Math.sin(thetaEnd) };

  // 下箭翼：55° CW from -er
  const dl = dirToXY(-Math.cos(55 * DEG), Math.sin(55 * DEG));
  const nl = dirToXY(Math.sin(55 * DEG), Math.cos(55 * DEG)); // 內側法向 (朝向箭桿)
  const liStart: Point2D = { x: tipO.x + w * nl.x, y: tipO.y + w * nl.y };
  const a7 = intersectRayOriginCircle(liStart, dl, 4.95);
  const a8: Point2D = { x: tipO.x + 1.0 * dl.x + w * nl.x, y: tipO.y + 1.0 * dl.y + w * nl.y };
  const a9: Point2D = { x: tipO.x + 1.0 * dl.x - w * nl.x, y: tipO.y + 1.0 * dl.y - w * nl.y };
  const a10 = toXY(5.0 - w / Math.sin(55 * DEG), +w);

  const angA4 = Math.atan2(a4.y, a4.x);
  const angA7 = Math.atan2(a7.y, a7.x);

  return [
    makeLine('sym-1', bBL.x, bBL.y, bTL.x, bTL.y),
    makeLine('sym-2', bTL.x, bTL.y, bTR.x, bTR.y),
    makeLine('sym-3', bTR.x, bTR.y, a1.x, a1.y),
    makeLine('sym-4', a1.x, a1.y, a2.x, a2.y),
    makeLine('sym-5', a2.x, a2.y, a3.x, a3.y),
    makeLine('sym-6', a3.x, a3.y, a4.x, a4.y),
    makeArc('sym-arc-outer', 0, 0, 5.05, thetaEnd, angA4),
    makeLine('sym-8', a5.x, a5.y, a6.x, a6.y),
    makeArc('sym-arc-inner', 0, 0, 4.95, thetaEnd, angA7),
    makeLine('sym-10', a7.x, a7.y, a8.x, a8.y),
    makeLine('sym-11', a8.x, a8.y, a9.x, a9.y),
    makeLine('sym-12', a9.x, a9.y, a10.x, a10.y),
    makeLine('sym-13', a10.x, a10.y, bBR.x, bBR.y),
    makeLine('sym-14', bBR.x, bBR.y, bBL.x, bBL.y),
  ];
}

/**
 * Stage 1 (Slides 1–5):
 * 1. 旋轉主體 (總長 82、Ø20/Ø30 錐面長 3、法蘭厚 5、Ø17 長 9、Ø12 退刀槽 3.5、Ø14 長 39.5、Ø12 長 25、尾端 Ø7 深 5)
 * 2. 尾端軸向 Ø3 深 50 (118° 鑽尖) 異型孔
 * 3. 距尾端 45 (Z=-37) 徑向 Ø3 貫穿橫孔
 * 4. 前端面中心 Ø6 深 8 (118° 鑽尖) 異型孔 + 正六角對邊 6 深 8 除料
 * 5. 前端面 Ø7、30° 錐度除料 (深 8、向內拔模 15°)
 */
function buildStage1(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry,
  logMilestones = false
): { features: FeatureNode[]; tipId: string } {
  // Step 1 (Slide 1): 旋轉主體 (plane-right: u = -Z ∈ [0, 82], v = +Y ∈ [0, 15])
  const skBase = makeSketch('sk-base', '草圖1-旋轉主體截面', 'plane-right', SKETCH_PLANE_RIGHT, [
    makeLine('rev-axis', 0, 0, 82, 0, true),
    makeLine('b-1', 0, 0, 0, 10),
    makeLine('b-2', 0, 10, 3, 15),
    makeLine('b-3', 3, 15, 5, 15),
    makeLine('b-4', 5, 15, 5, 8.5),
    makeLine('b-5', 5, 8.5, 14, 8.5),
    makeLine('b-6', 14, 8.5, 14, 6),
    makeLine('b-7', 14, 6, 17.5, 6),
    makeLine('b-8', 17.5, 6, 17.5, 7),
    makeLine('b-9', 17.5, 7, 57, 7),
    makeLine('b-10', 57, 7, 57, 6),
    makeLine('b-11', 57, 6, 82, 6),
    makeLine('b-12', 82, 6, 82, 3.5),
    makeLine('b-13', 82, 3.5, 77, 3.5),
    makeLine('b-14', 77, 3.5, 77, 0),
    makeLine('b-15', 77, 0, 0, 0),
  ]);
  const revBase: RevolveFeature = {
    id: 'rev-base',
    name: '旋轉填料1-軸體主幹',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base',
    axisRef: 'rev-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };

  // Step 2 (Slide 2): 尾端軸向 Ø3 深 50 (自 Z=-82 往 +Z 鑽入至 Z=-32，118° 鑽尖)
  const planeRearZ82: SketchPlaneDefinition = {
    id: 'plane-rear-z82',
    name: '尾端基準面(Z=-82, 法向-Z)',
    origin: { x: 0, y: 0, z: -82 },
    normal: { x: 0, y: 0, z: -1 },
    xDir: { x: -1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
  const skHoleAxial = makeSketch('sk-hole-axial', '草圖2-尾端Ø3孔位', 'plane-front', planeRearZ82, [
    makePoint('pt-axial-d3', 0, 0),
  ]);
  const holeAxial: HoleFeature = {
    id: 'hole-axial-d3',
    name: '異型孔1-尾端軸向Ø3深50',
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hole-axial',
    holeCutType: 'NONE',
    threadStandard: 'NONE',
    diameter: 3.0,
    depthType: 'DIMENSION',
    depth: 50.0,
    drillPoint: 'ANGLED',
    drillPointAngle: 118,
    threaded: false,
  };

  // Step 3 (Slide 3): 距尾端 45 (u = 82 - 45 = 37, Z = -37) 徑向 Ø3 貫穿橫孔 (plane-top: x=+X, y=-Z)
  const skCrossHole = makeSketch('sk-cross-d3', '草圖3-橫向Ø3通孔', 'plane-top', SKETCH_PLANE_TOP, [
    makeCircle('cir-cross-d3', 0, 37, 1.5),
  ]);
  const pocketCrossHole: PocketFeature = {
    id: 'pocket-cross-d3',
    name: '伸長除料1-橫向Ø3通孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cross-d3',
    depth: 20,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
    endCondition: 'MID_PLANE',
  };

  // Step 4a (Slide 4 左): 前端面 (Z=0) Ø6 深 8、118° 鑽尖中心底孔
  const skHoleFront = makeSketch('sk-hole-front', '草圖4-前端Ø6孔位', 'plane-front', SKETCH_PLANE_FRONT, [
    makePoint('pt-front-d6', 0, 0),
  ]);
  const holeFront: HoleFeature = {
    id: 'hole-front-d6',
    name: '異型孔2-前端中心Ø6深8',
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hole-front',
    holeCutType: 'NONE',
    threadStandard: 'NONE',
    diameter: 6.0,
    depthType: 'DIMENSION',
    depth: 8.0,
    drillPoint: 'ANGLED',
    drillPointAngle: 118,
    threaded: false,
  };

  // Step 4b (Slide 4 右): 前端面正六角沉槽 (對邊 6 -> 外接圓半徑 6/√3 = 3.4641，上下邊水平，深 8)
  const hexR = 6 / SQRT3;
  const hexPts: Point2D[] = Array.from({ length: 6 }, (_, i) => {
    const a = i * 60 * DEG;
    return { x: hexR * Math.cos(a), y: hexR * Math.sin(a) };
  });
  const skHex = makeSketch(
    'sk-hex-af6',
    '草圖5-前端六角孔',
    'plane-front',
    SKETCH_PLANE_FRONT,
    hexPts.map((p, i) => {
      const next = hexPts[(i + 1) % 6];
      return makeLine(`hex-${i + 1}`, p.x, p.y, next.x, next.y);
    })
  );
  const pocketHex: PocketFeature = {
    id: 'pocket-hex-af6',
    name: '伸長除料2-前端六角孔深8',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hex-af6',
    depth: 8.0,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true, // 沿 -Z 向內除料
  };

  // Step 5 (Slide 5): 前端面 Ø7、30° 錐孔除料 (深 8、向內收斂拔模角 -15°)
  const skCsink = makeSketch('sk-csink-d7', '草圖6-前端Ø7錐孔', 'plane-front', SKETCH_PLANE_FRONT, [
    makeCircle('cir-csink-d7', 0, 0, 3.5),
  ]);
  const pocketCsink: PocketFeature = {
    id: 'pocket-csink-d7',
    name: '伸長除料3-前端Ø7x30度錐孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-csink-d7',
    depth: 8.0,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
    draftAngle: 15.0,
  };

  const features: FeatureNode[] = [
    skBase,
    revBase,
    skHoleAxial,
    holeAxial,
    skCrossHole,
    pocketCrossHole,
    skHoleFront,
    holeFront,
    skHex,
    pocketHex,
    skCsink,
    pocketCsink,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-303-3-s1', features, 'pocket-csink-d7'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  if (logMilestones) {
    const ids = ['rev-base', 'hole-axial-d3', 'pocket-cross-d3', 'hole-front-d6', 'pocket-hex-af6', 'pocket-csink-d7'];
    for (const id of ids) {
      const sh = registry.get(id)!;
      const m = measureSolidBRep(oc, sh);
      console.info(`[Milestone S1 ${id}]`, { faces: countFaces(oc, sh), vol: +m.volume.toFixed(3) });
    }
  }

  return { features, tipId: 'pocket-csink-d7' };
}

/**
 * Stage 2 (Slides 6–8):
 * 6. 短刻劃 (長 3、深 0.1、寬 0.1) + 100× 環狀陣列
 * 7. 中刻劃延伸 (3.0 -> 4.5，延長 1.5) + 20× 環狀陣列
 * 8. 長刻劃延伸 (4.5 -> 5.5，延長 1.0) + 10× 環狀陣列
 */
function buildStage2(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry,
  logMilestones = false
): { features: FeatureNode[]; tipId: string } {
  const { features: s1Features } = buildStage1(oc, engine, registry, false);

  const axisZ: DatumLineFeature = {
    id: 'axis-z',
    name: '基準軸1-Z主軸',
    type: 'DATUM_LINE',
    isVisible: false,
    isSuppressed: false,
    mode: 'TWO_POINTS',
    pointRef1: { x: 0, y: 0, z: 0 },
    pointRef2: { x: 0, y: 0, z: -82 },
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: -1 },
    displayLength: 90,
  };

  // Step 6 (Slide 6): 短刻劃 (長 3.0，上端外伸 0.35mm 突破 Ø30 外緣形成 4 面無唇槽) + 100×
  const skTickShort = makeSketch(
    'sk-tick-short',
    '草圖7-短刻劃種子',
    'plane-right',
    SKETCH_PLANE_RIGHT,
    buildBevelTickRect('ts', -0.35, 3.0)
  );
  const pocketTickShort: PocketFeature = {
    id: 'pocket-tick-short',
    name: '伸長除料4-短刻劃種子',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-tick-short',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
    endCondition: 'MID_PLANE',
  };
  const patternTick100: CircularPatternFeature = {
    id: 'pattern-tick-100',
    name: '環狀陣列1-100短刻劃',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-tick-short'],
    axisRef: 'axis-z',
    count: 100,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };

  // Step 7 (Slide 7): 中刻劃延伸 (自 2.95 搭接切至 4.50，共面自動合併零新增面數) + 20×
  const skTickMed = makeSketch(
    'sk-tick-med',
    '草圖8-中刻劃延伸',
    'plane-right',
    SKETCH_PLANE_RIGHT,
    buildBevelTickRect('tm', 2.95, 4.5)
  );
  const pocketTickMed: PocketFeature = {
    id: 'pocket-tick-med',
    name: '伸長除料5-中刻劃延伸',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-tick-med',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
    endCondition: 'MID_PLANE',
  };
  const patternTick20: CircularPatternFeature = {
    id: 'pattern-tick-20',
    name: '環狀陣列2-20中刻劃',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-tick-med'],
    axisRef: 'axis-z',
    count: 20,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };

  // Step 8 (Slide 8): 長刻劃延伸 (自 4.45 搭接切至 5.50，共面自動合併零新增面數) + 10×
  const skTickLong = makeSketch(
    'sk-tick-long',
    '草圖9-長刻劃延伸',
    'plane-right',
    SKETCH_PLANE_RIGHT,
    buildBevelTickRect('tl', 4.45, 5.5)
  );
  const pocketTickLong: PocketFeature = {
    id: 'pocket-tick-long',
    name: '伸長除料6-長刻劃延伸',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-tick-long',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
    endCondition: 'MID_PLANE',
  };
  const patternTick10: CircularPatternFeature = {
    id: 'pattern-tick-10',
    name: '環狀陣列3-10長刻劃',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-tick-long'],
    axisRef: 'axis-z',
    count: 10,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };

  const features: FeatureNode[] = [
    ...s1Features,
    axisZ,
    skTickShort,
    pocketTickShort,
    patternTick100,
    skTickMed,
    pocketTickMed,
    patternTick20,
    skTickLong,
    pocketTickLong,
    patternTick10,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-303-3-s2', features, 'pattern-tick-10'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  if (logMilestones) {
    const ids = ['pocket-tick-short', 'pattern-tick-100', 'pattern-tick-20', 'pattern-tick-10'];
    for (const id of ids) {
      const sh = registry.get(id)!;
      const m = measureSolidBRep(oc, sh);
      console.info(`[Milestone S2 ${id}]`, { faces: countFaces(oc, sh), vol: +m.volume.toFixed(3) });
    }
  }

  return { features, tipId: 'pattern-tick-10' };
}

/**
 * Stage 3 (Slides 9–12):
 * 9. 雙箭頭刻劃符號半側除料 (深 0.1)
 * 10. 傾斜基準面 (-16.2°) + 鏡射符號除料
 * 11. 浮雕/刻字：「0.01」(R4, 15°~60° CW, 字高 2, 深 0.1) + 「0~9」(R6.8, 每 36° CW, 字高 2.5, 深 0.1)
 * 12. 圓角 (2× R0.5) + 倒角 (6× 0.5×45°)
 */
function buildStage3(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry,
  logMilestones = false
): { features: FeatureNode[]; tipId: string } {
  const { features: s2Features } = buildStage2(oc, engine, registry, false);

  // Step 9 (Slide 9): 半側雙箭頭刻劃符號除料 (Z=0 往 -Z 深 0.1)
  const skSymbolHalf = makeSketch(
    'sk-symbol-half',
    '草圖10-雙箭頭符號半側',
    'plane-front',
    SKETCH_PLANE_FRONT,
    buildHalfSymbolContour()
  );
  const pocketSymbolHalf: PocketFeature = {
    id: 'pocket-symbol-half',
    name: '伸長除料7-符號半側',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-symbol-half',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  // Step 10 (Slide 10): 建立 16.2° 鏡射基準面 (通過 Z 軸與 +Y 逆時針 16.2° 射線) 並鏡射符號
  // 平面包含向量 (-sin 16.2°, cos 16.2°, 0) 與 (0, 0, -1)，法向為 (cos 16.2°, sin 16.2°, 0)
  const mirrorAngle = 16.2 * DEG;
  const mirrorNormal = { x: Math.cos(mirrorAngle), y: Math.sin(mirrorAngle), z: 0 };
  const mirrorXDir = { x: 0, y: 0, z: -1 };
  const planeMirror16p2: DatumPlaneFeature = {
    id: 'plane-mirror-16p2',
    name: '基準面4-16.2度鏡射面',
    type: 'DATUM_PLANE',
    isVisible: false,
    isSuppressed: false,
    referenceMode: 'ANGLE',
    referencePlaneId: 'plane-right',
    offsetDistance: 0,
    angle: 16.2,
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: computeRotationFromNormalAndXDir(mirrorNormal, mirrorXDir),
    },
  };
  const mirrorSymbol: MirroredFeature = {
    id: 'mirror-symbol',
    name: '鏡射1-雙箭頭符號',
    type: 'MIRRORED',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-symbol-half'],
    mirrorPlaneRef: 'plane-mirror-16p2',
    mergeSolids: true,
  };

  // Step 11a (Slide 11 左): 「0.01」沿 R4 圓弧 (15°~60° CW => 極角 30°~75°)、字高 2.0、深 0.1
  const guideArc001 = makeArc('guide-arc-001', 0, 0, 4.0, 30 * DEG, 75 * DEG, true);
  const text001Gen = generateSketchTextEntities(
    {
      id: 'txt-grp-001',
      text: '0.01',
      origin: { x: 0, y: 0 },
      height: 2.0,
      charSpacingFactor: 0.72,
      alignment: 'CENTER',
      guideEntityId: 'guide-arc-001',
      fontSource: 'BUILTIN_ISO_SANS',
    },
    { 'guide-arc-001': guideArc001 }
  );
  const skText001 = makeSketch('sk-text-001', '草圖11-刻字0.01', 'plane-front', SKETCH_PLANE_FRONT, [
    guideArc001,
    ...text001Gen.entities,
  ]);
  const pocketText001: PocketFeature = {
    id: 'pocket-text-001',
    name: '伸長除料8-刻字0.01',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-text-001',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  // Step 11b (Slide 11 右): 「0~9」環列於 R6.8 (Ø13.6) 圓周每 36° 順時針、字高 2.5、深 0.1
  const guideCircleDigits = makeCircle('guide-circle-digits', 0, 0, 6.8, true);
  const digitEntities: SketchEntity[] = [guideCircleDigits];
  for (let d = 0; d < 10; d++) {
    const phi = (90 - d * 36) * DEG;
    const tangentDeg = -d * 36;
    const gen = generateSketchTextEntities({
      id: `txt-grp-digit-${d}`,
      text: String(d),
      origin: { x: 6.8 * Math.cos(phi), y: 6.8 * Math.sin(phi) },
      height: 2.5,
      charSpacingFactor: 0.8,
      alignment: 'CENTER',
      angleDeg: tangentDeg,
      fontSource: 'BUILTIN_ISO_SANS',
    });
    digitEntities.push(...gen.entities);
  }
  const skTextDigits = makeSketch(
    'sk-text-digits',
    '草圖12-刻度數字0至9',
    'plane-front',
    SKETCH_PLANE_FRONT,
    digitEntities
  );
  const pocketTextDigits: PocketFeature = {
    id: 'pocket-text-digits',
    name: '伸長除料9-刻度數字0至9',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-text-digits',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  const preDressFeatures: FeatureNode[] = [
    ...s2Features,
    skSymbolHalf,
    pocketSymbolHalf,
    planeMirror16p2,
    mirrorSymbol,
    skText001,
    pocketText001,
    skTextDigits,
    pocketTextDigits,
  ];
  engine.recomputeDocument(
    makeSingleBodyDoc('doc-303-3-s3-pre-dress', preDressFeatures, 'pocket-text-digits'),
    oc,
    { skipTessellation: true }
  );
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  // Step 12a (Slide 12): 2 處 R0.5 內凹圓角 ((Z=-5, R=8.5) 與 (Z=-14, R=6.0))
  const preDressShape = registry.get('pocket-text-digits')!;
  const filletEdges = pickEdgeRefs(oc, preDressShape, 'pocket-text-digits', (e) => {
    if (e.radius === undefined) return false;
    const atFlangeRoot = Math.abs(e.mid.z - -5) < 0.05 && Math.abs(e.radius - 8.5) < 0.05;
    const atBossRoot = Math.abs(e.mid.z - -14) < 0.05 && Math.abs(e.radius - 6.0) < 0.05;
    return atFlangeRoot || atBossRoot;
  });
  expect(filletEdges.length).toBe(2);

  const filletR05: FilletFeature = {
    id: 'fillet-r05',
    name: '圓角1-雙內角R0.5',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 0.5,
    targetEdges: filletEdges,
    tangentPropagation: false,
  };

  const postFilletFeatures: FeatureNode[] = [...preDressFeatures, filletR05];
  engine.recomputeDocument(
    makeSingleBodyDoc('doc-303-3-s3-post-fillet', postFilletFeatures, 'fillet-r05'),
    oc,
    { skipTessellation: true }
  );
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  // Step 12b (Slide 12): 6 處未標註 0.5×45° 去角
  // (Z=-5, R15), (Z=-14, R8.5), (Z=-17.5, R7), (Z=-57, R7), (Z=-82, R6), (Z=-82, R3.5)
  const postFilletShape = registry.get('fillet-r05')!;
  const chamferTargets: Array<{ z: number; r: number }> = [
    { z: -5, r: 15.0 },
    { z: -14, r: 8.5 },
    { z: -17.5, r: 7.0 },
    { z: -57, r: 7.0 },
    { z: -82, r: 6.0 },
    { z: -82, r: 3.5 },
  ];
  const chamferEdges = pickEdgeRefs(oc, postFilletShape, 'fillet-r05', (e) => {
    if (e.radius === undefined) return false;
    return chamferTargets.some(
      (t) => Math.abs(e.mid.z - t.z) < 0.05 && Math.abs(e.radius! - t.r) < 0.05
    );
  });
  expect(chamferEdges.length).toBe(6);

  const chamfer05: ChamferFeature = {
    id: 'chamfer-05',
    name: '倒角1-六處0.5x45度',
    type: 'CHAMFER',
    isVisible: true,
    isSuppressed: false,
    distance: 0.5,
    targetEdges: chamferEdges,
  };

  const features: FeatureNode[] = [...postFilletFeatures, chamfer05];
  engine.recomputeDocument(makeSingleBodyDoc('doc-303-3-s3-final', features, 'chamfer-05'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  if (logMilestones) {
    const ids = [
      'pocket-symbol-half',
      'mirror-symbol',
      'pocket-text-001',
      'pocket-text-digits',
      'fillet-r05',
      'chamfer-05',
    ];
    for (const id of ids) {
      const sh = registry.get(id)!;
      const m = measureSolidBRep(oc, sh);
      console.info(`[Milestone S3 ${id}]`, { faces: countFaces(oc, sh), vol: +m.volume.toFixed(3) });
    }
  }

  return { features, tipId: 'chamfer-05' };
}

describe('Exam 303-3 刻度旋轉軸 — 階段一無頭 OCCT 幾何對齊驗證', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('Stage 1 (303-3-1.stp): 旋轉主體 + 軸向Ø3孔 + 橫向Ø3孔 + 前端Ø6/六角/Ø7錐孔', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const { tipId } = buildStage1(oc, engine, registry, true);
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '303-3-1.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Stage 1 對齊 303-3-1.stp]', {
        truth: {
          solids: truth.solids,
          faces: truth.faces,
          P: truth.plane,
          C: truth.cyl,
          K: truth.cone,
          T: truth.torus,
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
          T: modeled.torus + modeled.rev,
          B: modeled.bspline,
          vol: +modeled.volume.toFixed(3),
          spans: modeled.sortedSpans.map((v) => +v.toFixed(3)),
        },
        volErrPct: +(volErr * 100).toFixed(4),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
      expect(modeled.bspline).toBe(truth.bspline);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 120000);

  it('Stage 2 (303-3-2.stp): 100×短刻劃 + 20×中刻劃 + 10×長刻劃環狀陣列', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const { tipId } = buildStage2(oc, engine, registry, true);
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '303-3-2.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Stage 2 對齊 303-3-2.stp]', {
        truth: {
          solids: truth.solids,
          faces: truth.faces,
          P: truth.plane,
          C: truth.cyl,
          K: truth.cone,
          T: truth.torus,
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
          T: modeled.torus + modeled.rev,
          B: modeled.bspline,
          vol: +modeled.volume.toFixed(3),
          spans: modeled.sortedSpans.map((v) => +v.toFixed(3)),
        },
        volErrPct: +(volErr * 100).toFixed(4),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
      expect(modeled.bspline).toBe(truth.bspline);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 240000);

  it('Stage 3 (303-3-3.stp): 雙箭頭符號鏡射 + 刻字0.01與0~9 + 雙R0.5圓角 + 六處0.5×45°倒角', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const { tipId } = buildStage3(oc, engine, registry, true);
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      if (process.env.DUMP_303_3_STEP) {
        fs.mkdirSync(path.dirname(process.env.DUMP_303_3_STEP), { recursive: true });
        fs.writeFileSync(process.env.DUMP_303_3_STEP, stepStr, 'utf8');
      }
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '303-3-3.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Stage 3 對齊 303-3-3.stp]', {
        truth: {
          solids: truth.solids,
          faces: truth.faces,
          P: truth.plane,
          C: truth.cyl,
          K: truth.cone,
          T: truth.torus,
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
          T: modeled.torus + modeled.rev,
          B: modeled.bspline,
          vol: +modeled.volume.toFixed(3),
          spans: modeled.sortedSpans.map((v) => +v.toFixed(3)),
        },
        volErrPct: +(volErr * 100).toFixed(4),
      });

      expect(modeled.solids).toBe(1);
      // 全部解析曲面（圓柱含雙箭頭 R5.05/R4.95×2、圓錐含 6 倒角、環面含 2 圓角）100% 一致
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 240000);

  it('S1.1 UI Repro (exam-303-3-s11-repro.json): 次微米微隙草圖成面與旋轉填料應產生有效流形實體', () => {
    const reproPath = path.resolve(
      __dirname,
      '../../../../docs/handoff/exam-303-3-s11-repro.json'
    );
    const repro = JSON.parse(fs.readFileSync(reproPath, 'utf8')) as {
      preExitSketch: {
        plane: SketchPlaneDefinition;
        entities: Record<string, SketchEntity>;
      };
      postExit: {
        document: DocumentTree;
      };
    };

    // 1. 直接呼叫 makeWireFaces 驗證次微米微隙 (4.285e-7 mm) 成面流形有效
    const scope = new OCCTScope();
    try {
      const faces = makeWireFaces(
        oc,
        repro.preExitSketch.entities,
        repro.preExitSketch.plane,
        scope
      );
      expect(faces.length).toBe(1);
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
      expect(analyzer.IsValid_1(faces[0])).toBe(true);
    } finally {
      scope.dispose();
    }

    // 2. 透過完整 DocumentTree + DAGEngine 執行 S1.1 旋轉填料，驗證無 featureErrors 且面數=14、體積對齊
    const docClone: DocumentTree = JSON.parse(JSON.stringify(repro.postExit.document));
    const mainBody = docClone.bodies[0];
    const sketchNode = mainBody.features.find((f) => f.type === 'SKETCH') as SketchFeature;
    expect(sketchNode).toBeDefined();
    const axisEntity = Object.values(sketchNode.entities).find(
      (e) => e.isConstruction && e.type === 'LINE'
    );
    expect(axisEntity).toBeDefined();

    const revFeature: RevolveFeature = {
      id: 'revolve-s11-repro',
      name: '旋轉填料1-S1.1複現驗證',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: sketchNode.id,
      axisRef: axisEntity!.id,
      angle: 360,
      isReversed: false,
    };
    mainBody.features.push(revFeature);
    mainBody.tipFeatureId = revFeature.id;

    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      engine.recomputeDocument(docClone, oc, { skipTessellation: true });
      expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const revShape = registry.get(revFeature.id);
      expect(revShape).toBeDefined();
      expect(countFaces(oc, revShape!)).toBe(14);
      const m = measureSolidBRep(oc, revShape!);
      expect(Math.abs(m.volume - 14060.198) / 14060.198).toBeLessThan(0.005);
    } finally {
      registry.clear();
    }
  }, 60000);
});
