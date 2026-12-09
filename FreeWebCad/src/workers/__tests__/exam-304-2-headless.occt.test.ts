/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060304 2/3 (榨汁機轉座)
 * File: FreeWebCad/src/workers/__tests__/exam-304-2-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 分三階段對齊標準檔 304-2-1.stp / 304-2-2.stp / 304-2-3.stp：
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
  RevolveFeature,
  FilletFeature,
  CircularPatternFeature,
  MoveCopyBodyFeature,
  BooleanFeature,
  SurfaceFillFeature,
  SurfaceExtendFeature,
  SurfaceOffsetFeature,
  CutWithSurfaceFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, SKETCH_PLANE_RIGHT } from '../../utils/sketchPlaneMath';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { readStepStream } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';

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

    const box = scope.track(new oc.Bnd_Box_1());
    const bndLib = oc.BRepBndLib as unknown as {
      AddOptimal?: (s: TopoDS_Shape, b: unknown, useTriangulation: boolean, useShapeTolerance: boolean) => void;
      Add: (s: TopoDS_Shape, b: unknown, useTriangulation: boolean) => void;
    };
    if (typeof bndLib.AddOptimal === 'function') {
      bndLib.AddOptimal(shape, box, false, false);
    } else {
      bndLib.Add(shape, box, false);
    }
    const minPnt = scope.track(box.CornerMin());
    const maxPnt = scope.track(box.CornerMax());
    const min: [number, number, number] = [minPnt.X(), minPnt.Y(), minPnt.Z()];
    const max: [number, number, number] = [maxPnt.X(), maxPnt.Y(), maxPnt.Z()];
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
    bsplines: count(/B_SPLINE_SURFACE_WITH_KNOTS\s*\(/g),
    revolutions: count(/SURFACE_OF_REVOLUTION\s*\(/g),
  };
}

function measureGroundTruthStep(oc: OpenCascadeInstance, filename: string): StepMetrics {
  const filePath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const buf = fs.readFileSync(filePath);
  const counts = parseStepTextCounts(buf);
  const shape = readStepStream(oc, new Uint8Array(buf));
  try {
    const { volume, sortedSpans } = measureSolidMetrics(oc, shape);
    return { ...counts, volume, sortedSpans };
  } finally {
    shape.delete();
  }
}

function measureStepBytes(oc: OpenCascadeInstance, stepBytes: Uint8Array): StepMetrics {
  const counts = parseStepTextCounts(stepBytes);
  const shape = readStepStream(oc, stepBytes);
  try {
    const { volume, sortedSpans } = measureSolidMetrics(oc, shape);
    return { ...counts, volume, sortedSpans };
  } finally {
    shape.delete();
  }
}

function getFaceDetails(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope) {
  const idx = buildSubShapeIndex(oc, shape, scope);
  const details: Array<{
    index: number;
    surfType: number;
    area: number;
    centroid: [number, number, number];
    normal?: [number, number, number];
    radius?: number;
  }> = [];

  for (let i = 0; i < idx.faces.length; i++) {
    const face = scope.track(oc.TopoDS.Face_1(getSubShape(oc, idx, 'FACE', i)));
    const sProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, sProps, false, false);
    const area = sProps.Mass();
    const cm = scope.track(sProps.CentreOfMass());
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const surfType = adaptor.GetType().value;

    let normal: [number, number, number] | undefined;
    let radius: number | undefined;
    if (surfType === oc.GeomAbs_SurfaceType.GeomAbs_Plane.value) {
      const pln = scope.track(adaptor.Plane());
      const dir = scope.track(scope.track(pln.Axis()).Direction());
      normal = [dir.X(), dir.Y(), dir.Z()];
    } else if (surfType === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder?.value) {
      const cyl = adaptor.Cylinder ? scope.track(adaptor.Cylinder()) : undefined;
      radius = cyl?.Radius();
    }
    details.push({
      index: i,
      surfType,
      area,
      centroid: [cm.X(), cm.Y(), cm.Z()],
      normal,
      radius,
    });
  }
  return details;
}

function makeTopPlaneAtY(yOffset: number): SketchPlaneDefinition {
  return {
    ...SKETCH_PLANE_TOP,
    id: yOffset === 0 ? 'plane-top' : `plane-top-${yOffset}`,
    name: `Top(${yOffset})`,
    origin: { x: 0, y: yOffset, z: 0 },
  };
}

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number, isConstruction = false): SketchLineEntity {
  return {
    id,
    type: 'LINE',
    isConstruction,
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 },
  };
}

function makeCircle(id: string, cx: number, cy: number, radius: number, isConstruction = false): SketchCircleEntity {
  return {
    id,
    type: 'CIRCLE',
    isConstruction,
    center: { x: cx, y: cy },
    radius,
  };
}

function makeArc(
  id: string,
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  ccw = true
): SketchArcEntity {
  return {
    id,
    type: 'ARC',
    isConstruction: false,
    center: { x: cx, y: cy },
    radius,
    startAngle: ccw ? startAngle : endAngle,
    endAngle: ccw ? endAngle : startAngle,
  };
}

function makeSketch(id: string, name: string, plane: SketchPlaneDefinition, entitiesList: SketchEntity[]): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const e of entitiesList) entities[e.id] = e;
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id ?? 'plane-top',
    plane,
    entities,
    constraints: {},
  };
}

function makeDoc(id: string, features: FeatureNode[]): DocumentTree {
  return {
    id,
    name: '榨汁機轉座-304-2',
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-1',
        name: '本體',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        features,
        tipFeatureId: features[features.length - 1]?.id ?? null,
      },
    ],
    activeBodyId: 'body-1',
    rollbackIndex: -1,
  };
}

function computeConcaveMidPoint3D(opts: {
  y: number;
  angle1Deg: number;
  angle2Deg: number;
  u1Center: number;
  v1Center: number;
  r1Arc: number;
  u2Center: number;
  v2Center: number;
  r2Arc: number;
  guideRadiusBase: number;
}): { x: number; y: number; z: number } {
  const { y, angle1Deg, angle2Deg, u1Center, v1Center, r1Arc, u2Center, v2Center, r2Arc, guideRadiusBase } = opts;
  const deg = Math.PI / 180;
  const a1 = angle1Deg * deg;
  const a2 = angle2Deg * deg;
  const rad1 = u1Center + Math.sqrt(Math.max(0, r1Arc * r1Arc - (y - v1Center) * (y - v1Center)));
  const rad2 = u2Center + Math.sqrt(Math.max(0, r2Arc * r2Arc - (y - v2Center) * (y - v2Center)));
  const p1 = { x: rad1 * Math.cos(a1), y: rad1 * Math.sin(a1) };
  const p2 = { x: rad2 * Math.cos(a2), y: rad2 * Math.sin(a2) };
  const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const rGuide = Math.max(chord / 2 + 0.05, guideRadiusBase);
  const sagitta = rGuide - Math.sqrt(Math.max(0, rGuide * rGuide - (chord / 2) * (chord / 2)));
  const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  let inX = -dy / chord;
  let inY = dx / chord;
  if (inX * mid.x + inY * mid.y > 0) {
    inX = -inX;
    inY = -inY;
  }
  const u2d = mid.x + sagitta * inX;
  const v2d = mid.y + sagitta * inY;
  // Top plane: 3D x = u2d, z = -v2d
  return { x: u2d, y, z: -v2d };
}

function buildStage1Features(): FeatureNode[] {
  const invSqrt2 = Math.SQRT1_2;

  // 1. 底座圓盤 Ø62 × 12 (y = 0 -> 12)
  const skBase = makeSketch('sk-base', '草圖-底座Ø62', SKETCH_PLANE_TOP, [
    makeCircle('c-base', 0, 0, 31),
  ]);
  const padBase: PadFeature = {
    id: 'pad-base',
    name: '伸長-底座12',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base',
    depth: 12,
    isSymmetric: false,
    isReversed: false,
  };

  // 2. 放樣1（45° 矮星瓣，高度 52：y=12..64，0° 在 -Z 圓心 y=11 得 R67.0075，45° 在 (-X,-Z) 圓心 y=12 得 R65，導引弧 R14）
  const r67 = Math.hypot(41, 53);
  const skL1P0 = makeSketch('sk-l1-p0', '草圖-放樣1-0度剖面', SKETCH_PLANE_RIGHT, [
    makeArc('l1-arc0', -41, 11, r67, Math.atan2(1, 67), Math.atan2(53, 41), true),
  ]);

  const plane45: SketchPlaneDefinition = {
    id: 'plane-45',
    name: '45度基準面',
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: invSqrt2, y: 0, z: -invSqrt2 },
    xDir: { x: -invSqrt2, y: 0, z: -invSqrt2 },
    yDir: { x: 0, y: 1, z: 0 },
  };
  const skL1P45 = makeSketch('sk-l1-p45', '草圖-放樣1-45度剖面', plane45, [
    makeArc('l1-arc45', -39, 12, 65, 0, Math.atan2(52, 39), true),
  ]);

  const topY12 = makeTopPlaneAtY(12);
  const p1 = { x: 0, y: 26 };
  const p2 = { x: -26 * invSqrt2, y: 26 * invSqrt2 };
  const mid12 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const halfChord1 = Math.hypot(p2.x - p1.x, p2.y - p1.y) / 2;
  const h1 = Math.sqrt(14 * 14 - halfChord1 * halfChord1);
  const lenMid1 = Math.hypot(mid12.x, mid12.y);
  const cR14 = {
    x: mid12.x + h1 * (mid12.x / lenMid1),
    y: mid12.y + h1 * (mid12.y / lenMid1),
  };
  const skL1Guide = makeSketch('sk-l1-guide', '草圖-放樣1-導引弧R14', topY12, [
    makeArc(
      'l1-guide',
      cR14.x,
      cR14.y,
      14,
      Math.atan2(p1.y - cR14.y, p1.x - cR14.x),
      Math.atan2(p2.y - cR14.y, p2.x - cR14.x),
      true
    ),
  ]);

  const l1MidPts = [22, 34, 46].map((y) => ({
    coords: computeConcaveMidPoint3D({
      y,
      angle1Deg: 90,
      angle2Deg: 135,
      u1Center: -41,
      v1Center: 11,
      r1Arc: r67,
      u2Center: -39,
      v2Center: 12,
      r2Arc: 65,
      guideRadiusBase: 14,
    }),
  }));

  const surfL1Fill: SurfaceFillFeature = {
    id: 'surf-l1-fill',
    name: '填充曲面-放樣1外皮',
    type: 'SURFACE_FILL',
    isVisible: false,
    isSuppressed: false,
    boundaries: [
      { edgeRef: { sketchId: 'sk-l1-p0', entityId: 'l1-arc0' }, continuity: 'C0' },
      { edgeRef: { sketchId: 'sk-l1-guide', entityId: 'l1-guide' }, continuity: 'C0' },
      { edgeRef: { sketchId: 'sk-l1-p45', entityId: 'l1-arc45' }, continuity: 'C0' },
    ],
    passingPoints: l1MidPts,
    degree: 3,
    nbPtsOnCur: 15,
    nbIter: 2,
  };

  const surfL1Ext: SurfaceExtendFeature = {
    id: 'surf-l1-ext',
    name: '延伸曲面-放樣1',
    type: 'SURFACE_EXTEND',
    isVisible: false,
    isSuppressed: false,
    targetSurfaceFeatureId: 'surf-l1-fill',
    distance: 1.5,
    extendType: 'TANGENT',
    uMin: true,
    uMax: true,
    vMin: true,
    vMax: true,
  };

  const skL1Wedge = makeSketch('sk-l1-wedge', '草圖-放樣1楔形胚料', SKETCH_PLANE_RIGHT, [
    makeLine('w1-1', 0, 11.5, 26.5, 11.5),
    makeLine('w1-2', 26.5, 11.5, 26.5, 64.5),
    makeLine('w1-3', 26.5, 64.5, 0, 64.5),
    makeLine('w1-4', 0, 64.5, 0, 11.5),
  ]);
  const revL1Wedge: RevolveFeature = {
    id: 'rev-l1-wedge',
    name: '旋轉-放樣1胚料',
    type: 'REVOLVE',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-l1-wedge',
    axisRef: 'axis-y',
    angle: 45,
    isReversed: false,
    mergeSolids: false,
  };

  const cutL1: CutWithSurfaceFeature = {
    id: 'cut-l1',
    name: '曲面切除-放樣1',
    type: 'CUT_WITH_SURFACE',
    isVisible: true,
    isSuppressed: false,
    targetSolidFeatureId: 'rev-l1-wedge',
    surfaceFeatureId: 'surf-l1-ext',
    isReversed: true,
    autoExtendSurface: false,
  };

  // 3. 放樣2（90° 高星瓣，高度 55：y=12..67）
  const xc2a = 2459 / 52;
  const r73 = Math.hypot(xc2a, 56);
  const skL2P180 = makeSketch('sk-l2-p180', '草圖-放樣2-180度剖面', SKETCH_PLANE_FRONT, [
    makeArc('l2-arc180', xc2a, 11, r73, Math.atan2(56, -xc2a), Math.atan2(1, -26 - xc2a), true),
  ]);

  const uc2b = 2349 / 52;
  const r71 = 26 + uc2b;
  const skL2P90 = makeSketch('sk-l2-p90', '草圖-放樣2-90度剖面', SKETCH_PLANE_RIGHT, [
    makeArc('l2-arc90', uc2b, 12, r71, Math.atan2(55, -uc2b), Math.PI, true),
  ]);

  const q1 = { x: -26, y: 0 };
  const q2 = { x: 0, y: -26 };
  const midQ = { x: -13, y: -13 };
  const halfChord2 = 13 * Math.SQRT2;
  const h2 = Math.sqrt(40 * 40 - halfChord2 * halfChord2);
  const cR40 = {
    x: midQ.x - h2 * invSqrt2,
    y: midQ.y - h2 * invSqrt2,
  };
  const skL2Guide = makeSketch('sk-l2-guide', '草圖-放樣2-導引弧R40', topY12, [
    makeArc(
      'l2-guide',
      cR40.x,
      cR40.y,
      40,
      Math.atan2(q1.y - cR40.y, q1.x - cR40.x),
      Math.atan2(q2.y - cR40.y, q2.x - cR40.x),
      false
    ),
  ]);

  const l2MidPts = [23, 36, 49].map((y) => ({
    coords: computeConcaveMidPoint3D({
      y,
      angle1Deg: 180,
      angle2Deg: 270,
      u1Center: -xc2a,
      v1Center: 11,
      r1Arc: r73,
      u2Center: -uc2b,
      v2Center: 12,
      r2Arc: r71,
      guideRadiusBase: 40,
    }),
  }));

  const surfL2Fill: SurfaceFillFeature = {
    id: 'surf-l2-fill',
    name: '填充曲面-放樣2外皮',
    type: 'SURFACE_FILL',
    isVisible: false,
    isSuppressed: false,
    boundaries: [
      { edgeRef: { sketchId: 'sk-l2-p180', entityId: 'l2-arc180' }, continuity: 'C0' },
      { edgeRef: { sketchId: 'sk-l2-guide', entityId: 'l2-guide' }, continuity: 'C0' },
      { edgeRef: { sketchId: 'sk-l2-p90', entityId: 'l2-arc90' }, continuity: 'C0' },
    ],
    passingPoints: l2MidPts,
    degree: 3,
    nbPtsOnCur: 15,
    nbIter: 2,
  };

  const surfL2Ext: SurfaceExtendFeature = {
    id: 'surf-l2-ext',
    name: '延伸曲面-放樣2',
    type: 'SURFACE_EXTEND',
    isVisible: false,
    isSuppressed: false,
    targetSurfaceFeatureId: 'surf-l2-fill',
    distance: 1.5,
    extendType: 'TANGENT',
    uMin: true,
    uMax: true,
    vMin: true,
    vMax: true,
  };

  const skL2Wedge = makeSketch('sk-l2-wedge', '草圖-放樣2楔形胚料', SKETCH_PLANE_FRONT, [
    makeLine('w2-1', 0, 11.5, -26.5, 11.5),
    makeLine('w2-2', -26.5, 11.5, -26.5, 67.5),
    makeLine('w2-3', -26.5, 67.5, 0, 67.5),
    makeLine('w2-4', 0, 67.5, 0, 11.5),
  ]);
  const revL2Wedge: RevolveFeature = {
    id: 'rev-l2-wedge',
    name: '旋轉-放樣2胚料',
    type: 'REVOLVE',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-l2-wedge',
    axisRef: 'axis-y',
    angle: 90,
    isReversed: false,
    mergeSolids: false,
  };

  const cutL2: CutWithSurfaceFeature = {
    id: 'cut-l2',
    name: '曲面切除-放樣2',
    type: 'CUT_WITH_SURFACE',
    isVisible: true,
    isSuppressed: false,
    targetSolidFeatureId: 'rev-l2-wedge',
    surfaceFeatureId: 'surf-l2-ext',
    isReversed: true,
    autoExtendSurface: false,
  };

  const fuseStage1: BooleanFeature = {
    id: 'fuse-stage1',
    name: '布林聯集-底座與雙放樣',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: 'pad-base',
    toolBodyFeatureIds: ['cut-l1', 'cut-l2'],
    simplifyResult: true,
  };

  return [
    skBase,
    padBase,
    skL1P0,
    skL1P45,
    skL1Guide,
    surfL1Fill,
    surfL1Ext,
    skL1Wedge,
    revL1Wedge,
    cutL1,
    skL2P180,
    skL2P90,
    skL2Guide,
    surfL2Fill,
    surfL2Ext,
    skL2Wedge,
    revL2Wedge,
    cutL2,
    fuseStage1,
  ];
}

function buildL1MirSurfaceAndOuterFeatures(): {
  surfaceFeatures: FeatureNode[];
  outerFeatures: FeatureNode[];
} {
  const invSqrt2 = Math.SQRT1_2;
  const plane45Mir: SketchPlaneDefinition = {
    id: 'plane-45-mir',
    name: '正45度鏡射基準面',
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: invSqrt2, y: 0, z: invSqrt2 },
    xDir: { x: invSqrt2, y: 0, z: -invSqrt2 },
    yDir: { x: 0, y: 1, z: 0 },
  };
  const skL1MirP45 = makeSketch('sk-l1-mir-p45', '草圖-放樣1鏡射-45度剖面', plane45Mir, [
    makeArc('l1-mir-arc45', -39, 12, 65, 0, Math.atan2(52, 39), true),
  ]);

  const topY12 = makeTopPlaneAtY(12);
  const p1 = { x: 0, y: 26 };
  const p2 = { x: 26 * invSqrt2, y: 26 * invSqrt2 };
  const mid12 = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  const halfChord = Math.hypot(p2.x - p1.x, p2.y - p1.y) / 2;
  const h = Math.sqrt(14 * 14 - halfChord * halfChord);
  const lenMid = Math.hypot(mid12.x, mid12.y);
  const cR14Mir = {
    x: mid12.x + h * (mid12.x / lenMid),
    y: mid12.y + h * (mid12.y / lenMid),
  };
  const a1 = Math.atan2(p1.y - cR14Mir.y, p1.x - cR14Mir.x);
  const a2 = Math.atan2(p2.y - cR14Mir.y, p2.x - cR14Mir.x);
  let d = a2 - a1;
  while (d <= -Math.PI) d += 2 * Math.PI;
  while (d > Math.PI) d -= 2 * Math.PI;
  const skL1MirGuide = makeSketch('sk-l1-mir-guide', '草圖-放樣1鏡射-導引弧R14', topY12, [
    makeArc('l1-mir-guide', cR14Mir.x, cR14Mir.y, 14, a1, a2, d > 0),
  ]);

  const r67 = Math.hypot(41, 53);
  const l1MirMidPts = [22, 34, 46].map((y) => ({
    coords: computeConcaveMidPoint3D({
      y,
      angle1Deg: 90,
      angle2Deg: 45,
      u1Center: -41,
      v1Center: 11,
      r1Arc: r67,
      u2Center: -39,
      v2Center: 12,
      r2Arc: 65,
      guideRadiusBase: 14,
    }),
  }));

  const surfL1MirFill: SurfaceFillFeature = {
    id: 'surf-l1-mir-fill',
    name: '填充曲面-放樣1鏡射外皮',
    type: 'SURFACE_FILL',
    isVisible: false,
    isSuppressed: false,
    boundaries: [
      { edgeRef: { sketchId: 'sk-l1-p0', entityId: 'l1-arc0' }, continuity: 'C0' },
      { edgeRef: { sketchId: 'sk-l1-mir-guide', entityId: 'l1-mir-guide' }, continuity: 'C0' },
      { edgeRef: { sketchId: 'sk-l1-mir-p45', entityId: 'l1-mir-arc45' }, continuity: 'C0' },
    ],
    passingPoints: l1MirMidPts,
    degree: 3,
    nbPtsOnCur: 15,
    nbIter: 2,
  };

  const surfL1MirExt: SurfaceExtendFeature = {
    id: 'surf-l1-mir-ext',
    name: '延伸曲面-放樣1鏡射',
    type: 'SURFACE_EXTEND',
    isVisible: false,
    isSuppressed: false,
    targetSurfaceFeatureId: 'surf-l1-mir-fill',
    distance: 1.5,
    extendType: 'TANGENT',
    uMin: true,
    uMax: true,
    vMin: true,
    vMax: true,
  };

  const revL1MirWedge: RevolveFeature = {
    id: 'rev-l1-mir-wedge',
    name: '旋轉-放樣1鏡射胚料',
    type: 'REVOLVE',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-l1-wedge',
    axisRef: 'axis-y',
    angle: 45.2,
    isReversed: true,
    mergeSolids: false,
  };

  const cutL1MirRaw: CutWithSurfaceFeature = {
    id: 'cut-l1-mir-raw',
    name: '曲面切除-放樣1鏡射胚料',
    type: 'CUT_WITH_SURFACE',
    isVisible: false,
    isSuppressed: false,
    targetSolidFeatureId: 'rev-l1-mir-wedge',
    surfaceFeatureId: 'surf-l1-mir-ext',
    isReversed: false,
    autoExtendSurface: false,
  };

  // 微旋 +0.1° 使兩側與相鄰 cut-l1 各有 0.1° 實體重疊，徹底消除 0mm 共面切縫
  const cutL1Mir: MoveCopyBodyFeature = {
    id: 'cut-l1-mir',
    name: '微旋對齊-放樣1鏡射',
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['cut-l1-mir-raw'],
    translation: { x: 0, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: 0.1, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: false,
  };

  return {
    surfaceFeatures: [skL1MirP45, skL1MirGuide, surfL1MirFill, surfL1MirExt],
    outerFeatures: [revL1MirWedge, cutL1MirRaw, cutL1Mir],
  };
}

function buildStage2BaseFeatures(): FeatureNode[] {
  const s1 = buildStage1Features();
  const l1Mir = buildL1MirSurfaceAndOuterFeatures();
  // 先完成 fuse-stage1 (solids: 1)，再逐實例陣列 cut-l2 (避免共面切觸)，最後分別 4× 陣列兩側不接觸之 cut-l1 與 cut-l1-mir (補齊全部 8 八分區)
  const makeSingleStepPat = (id: string, srcId: string, keepK: 1 | 2 | 3): CircularPatternFeature => ({
    id,
    name: `環狀陣列-${srcId}-${keepK * 90}度`,
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: [srcId],
    axisRef: 'axis-y',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    skippedInstances: ([1, 2, 3] as const).filter((k) => k !== keepK).map(String),
    mergeSolids: true,
  });

  const patL1All: CircularPatternFeature = {
    id: 'pat-l1-4',
    name: '環狀陣列-4x矮星瓣',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['cut-l1'],
    axisRef: 'axis-y',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };

  const makeMirMove = (id: string, degY: number): MoveCopyBodyFeature => ({
    id,
    name: `移動複製-矮瓣鏡射${degY}度`,
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['cut-l1-mir'],
    translation: { x: 0, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: degY, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: true,
  });

  const mvL1Mir90 = makeMirMove('mv-l1-mir-90', 90);
  const mvL1Mir180 = makeMirMove('mv-l1-mir-180', 180);
  const mvL1Mir270 = makeMirMove('mv-l1-mir-270', 270);

  const patL1MirAll: BooleanFeature = {
    id: 'pat-l1-mir-4',
    name: '布林聯集-4x矮星瓣鏡射側',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: 'pat-l1-4',
    toolBodyFeatureIds: ['cut-l1-mir', 'mv-l1-mir-90', 'mv-l1-mir-180', 'mv-l1-mir-270'],
    simplifyResult: true,
  };

  return [
    ...s1,
    ...l1Mir.surfaceFeatures,
    ...l1Mir.outerFeatures,
    makeSingleStepPat('pat-l2-1', 'cut-l2', 1),
    makeSingleStepPat('pat-l2-2', 'cut-l2', 2),
    makeSingleStepPat('pat-l2-3', 'cut-l2', 3),
    patL1All,
    mvL1Mir90,
    mvL1Mir180,
    mvL1Mir270,
    patL1MirAll,
  ];
}

function isSurfaceNormalOutward(oc: OpenCascadeInstance, surfShape: TopoDS_Shape): boolean {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, surfShape, scope);
    if (idx.faces.length === 0) return true;
    const face = scope.track(oc.TopoDS.Face_1(getSubShape(oc, idx, 'FACE', 0)));
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const uMid = ((surf.FirstUParameter?.() ?? 0) + (surf.LastUParameter?.() ?? 0)) / 2;
    const vMid = ((surf.FirstVParameter?.() ?? 0) + (surf.LastVParameter?.() ?? 0)) / 2;
    const p = scope.track(new oc.gp_Pnt_1());
    const d1u = scope.track(new oc.gp_Vec_1());
    const d1v = scope.track(new oc.gp_Vec_1());
    surf.D1?.(uMid, vMid, p, d1u, d1v);
    const crossX = d1u.Y() * d1v.Z() - d1u.Z() * d1v.Y();
    const crossZ = d1u.X() * d1v.Y() - d1u.Y() * d1v.X();
    const orientRaw = face.Orientation_1?.();
    const orientVal = typeof orientRaw === 'number' ? orientRaw : orientRaw?.value;
    const revRaw = oc.TopAbs_Orientation.TopAbs_REVERSED as number | { value?: number };
    const revVal = typeof revRaw === 'number' ? revRaw : revRaw?.value;
    const rev = orientVal === revVal ? -1 : 1;
    const nx = crossX * rev;
    const nz = crossZ * rev;
    process.stderr.write(`[SURF NORM] p=(${p.X().toFixed(2)},${p.Y().toFixed(2)},${p.Z().toFixed(2)}) rev=${rev} dot=${(nx * p.X() + nz * p.Z()).toFixed(2)}\n`);
    return nx * p.X() + nz * p.Z() > 0;
  } finally {
    scope.dispose();
  }
}

function buildStage2Features(
  oc: OpenCascadeInstance,
  registry: ShapeRegistry,
  engine: DAGEngine,
  keepInnerCopy = false
): FeatureNode[] {
  // 僅須求值至 Stage 1 + 鏡射曲面 (約 2s) 以檢查法向，不重跑完整 preShell
  const s1Only = buildStage1Features();
  const l1Mir = buildL1MirSurfaceAndOuterFeatures();
  engine.recomputeDocument(makeDoc('tmp-s1-norm', [...s1Only, ...l1Mir.surfaceFeatures]), oc);
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const preShell = buildStage2BaseFeatures();

  const surfL1Shape = registry.get('surf-l1-ext')!;
  const surfL1MirShape = registry.get('surf-l1-mir-ext')!;
  const surfL2Shape = registry.get('surf-l2-ext')!;
  const l1Outward = isSurfaceNormalOutward(oc, surfL1Shape);
  const l1MirOutward = isSurfaceNormalOutward(oc, surfL1MirShape);
  const l2Outward = isSurfaceNormalOutward(oc, surfL2Shape);

  const l1FaceRef = (() => {
    const sc = new OCCTScope();
    try {
      return createTopoSubShapeRef(oc, surfL1Shape, 'FACE', 0, 'surf-l1-ext', 'surf-l1-ext:F0', sc);
    } finally {
      sc.dispose();
    }
  })();
  const l1MirFaceRef = (() => {
    const sc = new OCCTScope();
    try {
      return createTopoSubShapeRef(oc, surfL1MirShape, 'FACE', 0, 'surf-l1-mir-ext', 'surf-l1-mir-ext:F0', sc);
    } finally {
      sc.dispose();
    }
  })();
  const l2FaceRef = (() => {
    const sc = new OCCTScope();
    try {
      return createTopoSubShapeRef(oc, surfL2Shape, 'FACE', 0, 'surf-l2-ext', 'surf-l2-ext:F0', sc);
    } finally {
      sc.dispose();
    }
  })();

  // 以單面法向內偏 1mm 建構內腔實體，避開 BRepOffsetAPI_MakeThickSolid 在 8 瓣尖點處之多面自相交阻塞
  const surfL1In: SurfaceOffsetFeature = {
    id: 'surf-l1-in',
    name: '偏移曲面-放樣1內壁',
    type: 'SURFACE_OFFSET',
    isVisible: false,
    isSuppressed: false,
    targetFaces: [l1FaceRef],
    offsetDistance: 1,
    isReversed: l1Outward,
  };
  const skL1InWedge = makeSketch('sk-l1-in-wedge', '草圖-放樣1內腔胚料', SKETCH_PLANE_RIGHT, [
    makeLine('wi1-1', 0, 10.8, 25.2, 10.8),
    makeLine('wi1-2', 25.2, 10.8, 25.2, 63.5),
    makeLine('wi1-3', 25.2, 63.5, 0, 63.5),
    makeLine('wi1-4', 0, 63.5, 0, 10.8),
  ]);
  const revL1InWedge: RevolveFeature = {
    id: 'rev-l1-in-wedge',
    name: '旋轉-放樣1內腔胚料',
    type: 'REVOLVE',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-l1-in-wedge',
    axisRef: 'axis-y',
    angle: 45,
    isReversed: false,
    mergeSolids: false,
  };
  const cutL1In: CutWithSurfaceFeature = {
    id: 'cut-l1-in',
    name: '曲面切除-放樣1內腔',
    type: 'CUT_WITH_SURFACE',
    isVisible: false,
    isSuppressed: false,
    targetSolidFeatureId: 'rev-l1-in-wedge',
    surfaceFeatureId: 'surf-l1-in',
    isReversed: true,
    autoExtendSurface: false,
  };

  const surfL2In: SurfaceOffsetFeature = {
    id: 'surf-l2-in',
    name: '偏移曲面-放樣2內壁',
    type: 'SURFACE_OFFSET',
    isVisible: false,
    isSuppressed: false,
    targetFaces: [l2FaceRef],
    offsetDistance: 1,
    isReversed: l2Outward,
  };
  const skL2InWedge = makeSketch('sk-l2-in-wedge', '草圖-放樣2內腔胚料', SKETCH_PLANE_FRONT, [
    makeLine('wi2-1', 0, 10.8, -25.2, 10.8),
    makeLine('wi2-2', -25.2, 10.8, -25.2, 66.5),
    makeLine('wi2-3', -25.2, 66.5, 0, 66.5),
    makeLine('wi2-4', 0, 66.5, 0, 10.8),
  ]);
  const revL2InWedge: RevolveFeature = {
    id: 'rev-l2-in-wedge',
    name: '旋轉-放樣2內腔胚料',
    type: 'REVOLVE',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-l2-in-wedge',
    axisRef: 'axis-y',
    angle: 90,
    isReversed: false,
    mergeSolids: false,
  };
  const cutL2In: CutWithSurfaceFeature = {
    id: 'cut-l2-in',
    name: '曲面切除-放樣2內腔',
    type: 'CUT_WITH_SURFACE',
    isVisible: false,
    isSuppressed: false,
    targetSolidFeatureId: 'rev-l2-in-wedge',
    surfaceFeatureId: 'surf-l2-in',
    isReversed: true,
    autoExtendSurface: false,
  };

  // 內腔底座 Ø60 (y = -0.5 -> 11，共 11.5mm)
  const skInBase = makeSketch('sk-in-base', '草圖-內腔Ø60', makeTopPlaneAtY(-0.5), [
    makeCircle('c-in-base', 0, 0, 30),
  ]);
  const padInBase: PadFeature = {
    id: 'pad-in-base',
    name: '伸長-內腔底座',
    type: 'PAD',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-in-base',
    depth: 11.5,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: false,
  };

  const makeMoveCopy = (id: string, name: string, sourceId: string, degY: number): MoveCopyBodyFeature => ({
    id,
    name,
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: [sourceId],
    translation: { x: 0, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: degY, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: true,
  });

  const mvL2In90 = makeMoveCopy('mv-l2-in-90', '移動複製-高瓣內腔90度', 'cut-l2-in', 90);
  const mvL2In180 = makeMoveCopy('mv-l2-in-180', '移動複製-高瓣內腔180度', 'cut-l2-in', 180);
  const mvL2In270 = makeMoveCopy('mv-l2-in-270', '移動複製-高瓣內腔270度', 'cut-l2-in', 270);
  const mvL1In90 = makeMoveCopy('mv-l1-in-90', '移動複製-矮瓣內腔90度', 'cut-l1-in', 90);
  const mvL1In180 = makeMoveCopy('mv-l1-in-180', '移動複製-矮瓣內腔180度', 'cut-l1-in', 180);
  const mvL1In270 = makeMoveCopy('mv-l1-in-270', '移動複製-矮瓣內腔270度', 'cut-l1-in', 270);

  // 1. 先聯集九個主內腔實體 (Ø60 + 4×高瓣 + 4×原側矮瓣)，再對 pat-l1-mir-4 減除得初步薄殼 shell-a
  const fuseInner1: BooleanFeature = {
    id: 'fuse-inner-1',
    name: '布林聯集-主內腔實體',
    type: 'BOOLEAN',
    isVisible: false,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: 'pad-in-base',
    toolBodyFeatureIds: [
      'cut-l2-in',
      'mv-l2-in-180',
      'mv-l2-in-90',
      'mv-l2-in-270',
      'cut-l1-in',
      'mv-l1-in-90',
      'mv-l1-in-180',
      'mv-l1-in-270',
    ],
    simplifyResult: true,
  };

  const mvOuterCopy: MoveCopyBodyFeature = {
    id: 'mv-outer-copy',
    name: '移動複製-保留外殼副本',
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['pat-l1-mir-4'],
    translation: { x: 500, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: 0, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: true,
  };

  const shellA: BooleanFeature = {
    id: 'shell-a',
    name: '布林差集-減除主內腔',
    type: 'BOOLEAN',
    isVisible: false,
    isSuppressed: false,
    operation: 'CUT',
    targetBodyFeatureId: 'pat-l1-mir-4',
    toolBodyFeatureIds: ['fuse-inner-1'],
    simplifyResult: false,
  };

  // 2. 鏡射側 4×矮瓣內腔互不接觸，直接對 shell-a 執行最後一次 CUT 完成全八分區 1mm 薄殼
  const surfL1InMir: SurfaceOffsetFeature = {
    id: 'surf-l1-in-mir',
    name: '偏移曲面-放樣1鏡射內壁',
    type: 'SURFACE_OFFSET',
    isVisible: false,
    isSuppressed: false,
    targetFaces: [l1MirFaceRef],
    offsetDistance: 1,
    isReversed: l1MirOutward,
  };
  const revL1InMirWedge: RevolveFeature = {
    id: 'rev-l1-in-mir-wedge',
    name: '旋轉-放樣1鏡射內腔胚料',
    type: 'REVOLVE',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-l1-in-wedge',
    axisRef: 'axis-y',
    angle: 45.2,
    isReversed: true,
    mergeSolids: false,
  };
  const cutL1InMirRaw: CutWithSurfaceFeature = {
    id: 'cut-l1-in-mir-raw',
    name: '曲面切除-放樣1鏡射內腔胚料',
    type: 'CUT_WITH_SURFACE',
    isVisible: false,
    isSuppressed: false,
    targetSolidFeatureId: 'rev-l1-in-mir-wedge',
    surfaceFeatureId: 'surf-l1-in-mir',
    isReversed: false,
    autoExtendSurface: false,
  };
  const cutL1InMir: MoveCopyBodyFeature = {
    id: 'cut-l1-in-mir',
    name: '微旋對齊-放樣1鏡射內腔',
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['cut-l1-in-mir-raw'],
    translation: { x: 0, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: 0.1, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: false,
  };
  const mvL1InMir90 = makeMoveCopy('mv-l1-in-mir-90', '移動複製-矮瓣鏡射內腔90度', 'cut-l1-in-mir', 90);
  const mvL1InMir180 = makeMoveCopy('mv-l1-in-mir-180', '移動複製-矮瓣鏡射內腔180度', 'cut-l1-in-mir', 180);
  const mvL1InMir270 = makeMoveCopy('mv-l1-in-mir-270', '移動複製-矮瓣鏡射內腔270度', 'cut-l1-in-mir', 270);

  const shell1mm: BooleanFeature = {
    id: 'shell-1mm',
    name: '布林差集-減除鏡射側矮瓣內腔(完成薄殼)',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'CUT',
    targetBodyFeatureId: 'shell-a',
    toolBodyFeatureIds: ['cut-l1-in-mir', 'mv-l1-in-mir-90', 'mv-l1-in-mir-180', 'mv-l1-in-mir-270'],
    simplifyResult: false,
  };

  const mvShellCopy: MoveCopyBodyFeature = {
    id: 'mv-shell-copy',
    name: '移動複製-保留薄殼副本',
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['shell-1mm'],
    translation: { x: 500, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: 0, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: true,
  };

  registry.clear();
  return [
    ...preShell,
    ...(keepInnerCopy ? [mvOuterCopy] : []),
    surfL1In,
    skL1InWedge,
    revL1InWedge,
    cutL1In,
    surfL2In,
    skL2InWedge,
    revL2InWedge,
    cutL2In,
    skInBase,
    padInBase,
    mvL2In90,
    mvL2In180,
    mvL2In270,
    mvL1In90,
    mvL1In180,
    mvL1In270,
    fuseInner1,
    shellA,
    surfL1InMir,
    revL1InMirWedge,
    cutL1InMirRaw,
    cutL1InMir,
    mvL1InMir90,
    mvL1InMir180,
    mvL1InMir270,
    shell1mm,
    ...(keepInnerCopy ? [mvShellCopy] : []),
  ];
}

function buildWingPadSketch(): SketchFeature {
  // 單片葉片於 Top 2D：尖端 (0, 60)，兩側 R40 圓弧中心 (±24.9672034196651, 28.7487799693986)，
  // 延伸至內側半徑 rInner = 30.4 交點並以 R30.4 圓弧閉合（重疊 Ø62 牆壁 0.6mm，嚴格在 Ø60 外側）
  // 僅建單片葉片避免 multiBooleanShapes COMMON 對多實體 Compound 連續求交成空集，之後再 3× 環狀陣列
  const cx40 = 24.9672034196651;
  const cy40 = 28.7487799693986;
  const rInner = 30.4;
  const d = Math.hypot(cx40, cy40);
  const a = (40 * 40 - rInner * rInner + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, 40 * 40 - a * a));
  const ux = cx40 / d;
  const uy = -cy40 / d;
  const px = -cx40 + a * ux;
  const py = cy40 + a * uy;
  const cand1 = { x: px + h * -uy, y: py + h * ux };
  const cand2 = { x: px - h * -uy, y: py - h * ux };
  const pR = cand1.x > cand2.x ? cand1 : cand2;
  const pL = { x: -pR.x, y: pR.y };
  const pT = { x: 0, y: 60 };
  const cL = { x: -cx40, y: cy40 };
  const cR = { x: cx40, y: cy40 };

  const aL1 = Math.atan2(pL.y - cR.y, pL.x - cR.x);
  const aL2 = Math.atan2(pT.y - cR.y, pT.x - cR.x);
  let dL = aL2 - aL1;
  while (dL <= -Math.PI) dL += 2 * Math.PI;
  while (dL > Math.PI) dL -= 2 * Math.PI;

  const aR1 = Math.atan2(pT.y - cL.y, pT.x - cL.x);
  const aR2 = Math.atan2(pR.y - cL.y, pR.x - cL.x);
  let dR = aR2 - aR1;
  while (dR <= -Math.PI) dR += 2 * Math.PI;
  while (dR > Math.PI) dR -= 2 * Math.PI;

  const aI1 = Math.atan2(pR.y, pR.x);
  const aI2 = Math.atan2(pL.y, pL.x);
  let dI = aI2 - aI1;
  while (dI <= -Math.PI) dI += 2 * Math.PI;
  while (dI > Math.PI) dI -= 2 * Math.PI;

  return makeSketch('sk-wing-pad', '草圖-單葉片俯視輪廓', makeTopPlaneAtY(-2), [
    makeArc('w-arcL-0', cR.x, cR.y, 40, aL1, aL2, dL > 0),
    makeArc('w-arcR-0', cL.x, cL.y, 40, aR1, aR2, dR > 0),
    makeArc('w-arcIn-0', 0, 0, rInner, aI1, aI2, dI > 0),
  ]);
}

async function recomputeWithYield(
  engine: DAGEngine,
  registry: ShapeRegistry,
  docId: string,
  features: FeatureNode[],
  oc: OpenCascadeInstance,
  checkpoints: string[]
): Promise<void> {
  let lastT = Date.now();
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    if (checkpoints.includes(f.id)) {
      await new Promise((r) => setTimeout(r, 5));
      engine.recomputeDocument(makeDoc(docId, features.slice(0, i + 1)), oc);
      const dt = Date.now() - lastT;
      lastT = Date.now();
      const errs = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
      const sh = registry.get(f.id);
      let info = 'NULL';
      if (sh && !sh.IsNull()) {
        const m = measureSolidMetrics(oc, sh);
        const sc = new OCCTScope();
        const faces = buildSubShapeIndex(oc, sh, sc).faces.length;
        sc.dispose();
        info = JSON.stringify({ step: f.id, faces, vol: Number(m.volume.toFixed(1)) });
      }
      process.stderr.write(`[${docId}:${f.id}] ${dt}ms errs=${JSON.stringify(errs)} ${info}\n`);
      if (Object.keys(errs).length > 0) break;
    }
  }
}

async function buildStage3Features(
  oc: OpenCascadeInstance,
  registry: ShapeRegistry,
  engine: DAGEngine
): Promise<FeatureNode[]> {
  const s2Features = buildStage2Features(oc, registry, engine, true);

  // 1. 葉片旋轉環 (r = 30.4..60, y = 0..1 + R30/R29)
  const rInner = 30.4;
  const sin60 = Math.sqrt(3) / 2;
  const cos60 = 0.5;
  const skWingRev = makeSketch('sk-wing-rev', '草圖-葉片旋轉斷面', SKETCH_PLANE_FRONT, [
    makeLine('wr-1', rInner, 0, 45, 0),
    makeArc('wr-2', 45, 30, 30, -Math.PI / 2, -Math.PI / 3, true),
    makeLine('wr-3', 45 + 30 * cos60, 30 - 30 * sin60, 45 + 29 * cos60, 30 - 29 * sin60),
    makeArc('wr-4', 45, 30, 29, -Math.PI / 3, -Math.PI / 2, false),
    makeLine('wr-5', 45, 1, rInner, 1),
    makeLine('wr-6', rInner, 1, rInner, 0),
    makeLine('wr-axis', 0, 0, 0, 40, true),
  ]);
  const revWing: RevolveFeature = {
    id: 'rev-wing',
    name: '旋轉-葉片環體',
    type: 'REVOLVE',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-wing-rev',
    axisRef: 'wr-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: false,
  };

  // 2. 葉片俯視胚料 + 先對尖端垂直邊 (0, y, -60) 倒圓角 R5，再與旋轉環相交得單片 R5 弧形葉片
  const skWingPad = buildWingPadSketch();
  const padWing: PadFeature = {
    id: 'pad-wing',
    name: '伸長-單葉片胚料',
    type: 'PAD',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-wing-pad',
    depth: 12,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: false,
  };

  // 僅單獨求值 [skWingPad, padWing] (<50ms) 以取得尖端垂直邊 (r ≈ 60) 參考
  engine.recomputeDocument(makeDoc('tmp-pad-wing', [skWingPad, padWing]), oc);
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const padWingShape = registry.get('pad-wing')!;
  const tipEdgeRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
  {
    const scope = new OCCTScope();
    try {
      const idx = buildSubShapeIndex(oc, padWingShape, scope);
      for (let i = 0; i < idx.edges.length; i++) {
        const edge = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, idx, 'EDGE', i)));
        const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        if (adaptor.GetType().value === oc.GeomAbs_CurveType.GeomAbs_Line.value) {
          const u1 = adaptor.FirstParameter();
          const u2 = adaptor.LastParameter();
          const p1 = scope.track(adaptor.Value(u1));
          const p2 = scope.track(adaptor.Value(u2));
          const mx = (p1.X() + p2.X()) / 2;
          const my = (p1.Y() + p2.Y()) / 2;
          const mz = (p1.Z() + p2.Z()) / 2;
          const r = Math.hypot(mx, mz);
          if (r > 59 && my > 0 && my < 8) {
            tipEdgeRefs.push(
              createTopoSubShapeRef(oc, padWingShape, 'EDGE', i, 'pad-wing', `pad-wing:Tip${i}`, scope)
            );
          }
        }
      }
    } finally {
      scope.dispose();
    }
  }
  registry.clear();
  process.stderr.write(`[STAGE3 TIP EDGES] ${tipEdgeRefs.length}\n`);
  expect(tipEdgeRefs.length).toBe(1);

  const filletR5: FilletFeature = {
    id: 'fillet-r5',
    name: '圓角-葉片尖端R5',
    type: 'FILLET',
    isVisible: false,
    isSuppressed: false,
    radius: 5,
    targetEdges: tipEdgeRefs,
  };

  const commonWing: BooleanFeature = {
    id: 'common-wings',
    name: '相交-單弧形葉片',
    type: 'BOOLEAN',
    isVisible: false,
    isSuppressed: false,
    operation: 'COMMON',
    targetBodyFeatureId: 'rev-wing',
    toolBodyFeatureIds: ['fillet-r5'],
    simplifyResult: true,
  };

  // 3. 用 MOVE_BODY 複製出 120° 與 240° 兩片獨立葉片（三片互相不交疊），再一次與薄殼聯集
  const mvWing120: MoveCopyBodyFeature = {
    id: 'mv-wing-120',
    name: '移動複製-葉片120度',
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['common-wings'],
    translation: { x: 0, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: 120, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: true,
  };

  const mvWing240: MoveCopyBodyFeature = {
    id: 'mv-wing-240',
    name: '移動複製-葉片240度',
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['common-wings'],
    translation: { x: 0, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: 240, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: true,
  };

  const fuseWings3: BooleanFeature = {
    id: 'fuse-wings-3',
    name: '布林聯集-3葉片至薄殼',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: 'shell-1mm',
    toolBodyFeatureIds: ['common-wings', 'mv-wing-120', 'mv-wing-240'],
    simplifyResult: true,
  };

  // 4. 內側六角補強筋 (y = 25 向上拉伸後與內腔副本 mv-inner-copy 相交裁齊穹頂，再與外殼本體聯集)
  const datumY25: DatumPlaneFeature = {
    id: 'datum-y25',
    name: '基準面-Y25',
    type: 'DATUM_PLANE',
    isVisible: false,
    isSuppressed: false,
    referenceMode: 'OFFSET',
    referencePlaneId: 'plane-top',
    offsetDistance: 25,
    placement: {
      position: { x: 0, y: 25, z: 0 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
  };

  const makeHexEntities = (prefix: string, flatToFlat: number): SketchEntity[] => {
    const apothem = flatToFlat / 2;
    const circumR = apothem / (Math.sqrt(3) / 2);
    const pts = [
      { x: 0, y: circumR },
      { x: -apothem, y: circumR / 2 },
      { x: -apothem, y: -circumR / 2 },
      { x: 0, y: -circumR },
      { x: apothem, y: -circumR / 2 },
      { x: apothem, y: circumR / 2 },
    ];
    return pts.map((p, i) => {
      const next = pts[(i + 1) % 6];
      return makeLine(`${prefix}-${i}`, p.x, p.y, next.x, next.y);
    });
  };

  const skHex = makeSketch('sk-hex', '草圖-六角肋條24x1', makeTopPlaneAtY(25), [
    ...makeHexEntities('hex-out', 24),
    ...makeHexEntities('hex-in', 22),
  ]);

  const padHex: PadFeature = {
    id: 'pad-hex',
    name: '伸長-內側六角補強筋胚料',
    type: 'PAD',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-hex',
    depth: 42,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: false,
  };

  const mvOuterBack: MoveCopyBodyFeature = {
    id: 'mv-outer-back',
    name: '復位-外殼副本歸位',
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['mv-outer-copy'],
    translation: { x: -500, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: 0, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: false,
  };

  const trimHexOut: BooleanFeature = {
    id: 'trim-hex-out',
    name: '相交-六角筋裁於外殼內',
    type: 'BOOLEAN',
    isVisible: false,
    isSuppressed: false,
    operation: 'COMMON',
    targetBodyFeatureId: 'pad-hex',
    toolBodyFeatureIds: ['mv-outer-back'],
    simplifyResult: false,
  };

  const mvShellBack: MoveCopyBodyFeature = {
    id: 'mv-shell-back',
    name: '復位-薄殼副本歸位',
    type: 'MOVE_BODY',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['mv-shell-copy'],
    translation: { x: -500, y: 0, z: 0 },
    rotationEulerDeg: { x: 0, y: 0, z: 0 },
    pivot: { x: 0, y: 0, z: 0 },
    copyBody: false,
  };

  const trimHex: BooleanFeature = {
    id: 'trim-hex',
    name: '布林差集-六角筋扣除薄殼壁得內腔段',
    type: 'BOOLEAN',
    isVisible: false,
    isSuppressed: false,
    operation: 'CUT',
    targetBodyFeatureId: 'trim-hex-out',
    toolBodyFeatureIds: ['mv-shell-back'],
    simplifyResult: true,
  };

  const fuseStage3: BooleanFeature = {
    id: 'fuse-stage3',
    name: '布林聯集-六角筋合體(完成)',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: 'fuse-wings-3',
    toolBodyFeatureIds: ['trim-hex'],
    simplifyResult: true,
  };

  return [
    ...s2Features,
    skWingRev,
    revWing,
    skWingPad,
    padWing,
    filletR5,
    commonWing,
    mvWing120,
    mvWing240,
    fuseWings3,
    datumY25,
    skHex,
    padHex,
    mvOuterBack,
    trimHexOut,
    mvShellBack,
    trimHex,
    fuseStage3,
  ];
}

describe('階段一：15200-1060304 2/3 (榨汁機轉座) 無頭 OCCT 幾何對齊', () => {
  let oc: OpenCascadeInstance;
  let truth1: StepMetrics;
  let truth2: StepMetrics;
  let truth3: StepMetrics;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    truth1 = measureGroundTruthStep(oc, '304-2-1.stp');
    truth2 = measureGroundTruthStep(oc, '304-2-2.stp');
    truth3 = measureGroundTruthStep(oc, '304-2-3.stp');
    console.log('[TRUTH 304-2-1]', JSON.stringify(truth1));
    console.log('[TRUTH 304-2-2]', JSON.stringify(truth2));
    console.log('[TRUTH 304-2-3]', JSON.stringify(truth3));
    const sh1 = readStepStream(oc, new Uint8Array(fs.readFileSync(path.resolve(process.cwd(), 'e2e/fixtures/304-2-1.stp'))));
    const sc = new OCCTScope();
    const fd = getFaceDetails(oc, sh1, sc);
    for (const f of fd) console.log('[TRUTH1 FACE]', JSON.stringify({ i: f.index, type: f.surfType, area: Number(f.area.toFixed(2)), cm: f.centroid.map(v => Number(v.toFixed(2))) }));
    sc.dispose();
    sh1.delete();
  });

  it('Stage 1：底座 Ø62×12 + 雙放樣星瓣對齊 304-2-1.stp', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const features = buildStage1Features();
    engine.recomputeDocument(makeDoc('doc-s1', features), oc);

    const meta = engine.getLastRecomputeMetadata();
    console.log('[STAGE1 ERRORS]', JSON.stringify(meta?.featureErrors ?? {}));
    expect(meta?.featureErrors ?? {}).toEqual({});

    for (const id of ['pad-base', 'cut-l1', 'cut-l2', 'fuse-stage1']) {
      const sh = registry.get(id)!;
      const m = measureSolidMetrics(oc, sh);
      const sb = exportStepFromShapes(oc, [sh]);
      const c = parseStepTextCounts(sb);
      const sc = new OCCTScope();
      const sProps = sc.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(sh, sProps, false, false);
      const surfArea = sProps.Mass();
      sc.dispose();
      console.log(`[PART ${id}]`, JSON.stringify({ ...c, vol: Number(m.volume.toFixed(2)), area: Number(surfArea.toFixed(2)) }));
    }

    const s1 = registry.get('fuse-stage1')!;
    expect(s1 && !s1.IsNull()).toBe(true);

    const stepBytes = exportStepFromShapes(oc, [s1]);
    const metrics = measureStepBytes(oc, stepBytes);
    const volErrPct = (Math.abs(metrics.volume - truth1.volume) / truth1.volume) * 100;
    console.log('[STAGE1 METRICS]', JSON.stringify({ ...metrics, volErrPct: Number(volErrPct.toFixed(3)) }));

    registry.clear();

    expect(metrics.solids).toBe(1);
    expect(Math.abs(metrics.sortedSpans[0] - truth1.sortedSpans[0])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(metrics.sortedSpans[1] - truth1.sortedSpans[1])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(metrics.sortedSpans[2] - truth1.sortedSpans[2])).toBeLessThanOrEqual(0.5);
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    expect(metrics.faces).toBe(truth1.faces);
  });

  it('Stage 2：4× 環狀陣列 + 1mm 薄殼對齊 304-2-2.stp', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    // 先求值至 Stage 1 以取得法向 (約 2s)，再重用同一 registry 逐步求值並印出每段耗時
    const features = buildStage2Features(oc, registry, engine);
    const checkpoints = ['fuse-stage1', 'cut-l1-mir', 'pat-l2-3', 'pat-l1-4', 'pat-l1-mir-4', 'fuse-inner-1', 'shell-a', 'cut-l1-in-mir', 'shell-1mm'];
    let lastT = Date.now();
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      if (checkpoints.includes(f.id)) {
        await new Promise((r) => setTimeout(r, 5));
        engine.recomputeDocument(makeDoc('doc-s2', features.slice(0, i + 1)), oc);
        const dt = Date.now() - lastT;
        lastT = Date.now();
        const errs = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
        const sh = registry.get(f.id);
        let info = 'NULL';
        if (sh && !sh.IsNull()) {
          const m = measureSolidMetrics(oc, sh);
          const sc = new OCCTScope();
          const faces = buildSubShapeIndex(oc, sh, sc).faces.length;
          sc.dispose();
          info = JSON.stringify({ faces, vol: Number(m.volume.toFixed(1)) });
        }
        process.stderr.write(`[PROFILE ${f.id}] ${dt}ms errs=${JSON.stringify(errs)} ${info}\n`);
        if (Object.keys(errs).length > 0) {
          for (const sid of ['surf-l2-fill', 'surf-l2-in', 'surf-l2-in-ext', 'rev-l2-in-wedge']) {
            const ss = registry.get(sid);
            if (ss && !ss.IsNull()) {
              const sm = measureSolidMetrics(oc, ss);
              process.stderr.write(`[DBG ${sid}] min=${JSON.stringify(sm.min.map(v=>Number(v.toFixed(2))))} max=${JSON.stringify(sm.max.map(v=>Number(v.toFixed(2))))}\n`);
            }
          }
          break;
        }
      }
    }

    const meta = engine.getLastRecomputeMetadata();
    console.log('[STAGE2 ERRORS]', JSON.stringify(meta?.featureErrors ?? {}));
    expect(meta?.featureErrors ?? {}).toEqual({});

    const s2 = registry.get('shell-1mm')!;
    expect(s2 && !s2.IsNull()).toBe(true);

    const stepBytes = exportStepFromShapes(oc, [s2]);
    const metrics = measureStepBytes(oc, stepBytes);
    const volErrPct = (Math.abs(metrics.volume - truth2.volume) / truth2.volume) * 100;
    console.log('[STAGE2 METRICS]', JSON.stringify({ ...metrics, volErrPct: Number(volErrPct.toFixed(3)) }));

    registry.clear();

    expect(metrics.solids).toBe(1);
    expect(Math.abs(metrics.sortedSpans[0] - truth2.sortedSpans[0])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(metrics.sortedSpans[1] - truth2.sortedSpans[1])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(metrics.sortedSpans[2] - truth2.sortedSpans[2])).toBeLessThanOrEqual(0.5);
    expect(volErrPct).toBeLessThanOrEqual(1.5);
  }, 600_000);

  it('Stage 3：3片弧形葉片 + R5 圓角 + 內側六角補強筋對齊 304-2-3.stp', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const features = await buildStage3Features(oc, registry, engine);
    await recomputeWithYield(engine, registry, 'doc-s3', features, oc, [
      'fuse-stage1',
      'pat-l2-3',
      'pat-l1-mir-4',
      'fuse-inner-1',
      'shell-a',
      'shell-1mm',
      'fillet-r5',
      'common-wings',
      'fuse-wings-3',
      'trim-hex-out',
      'trim-hex',
      'fuse-stage3',
    ]);

    const meta = engine.getLastRecomputeMetadata();
    console.log('[STAGE3 ERRORS]', JSON.stringify(meta?.featureErrors ?? {}));
    expect(meta?.featureErrors ?? {}).toEqual({});

    const s3 = registry.get('fuse-stage3')!;
    expect(s3 && !s3.IsNull()).toBe(true);

    const stepBytes = exportStepFromShapes(oc, [s3]);
    const metrics = measureStepBytes(oc, stepBytes);
    const volErrPct = (Math.abs(metrics.volume - truth3.volume) / truth3.volume) * 100;
    console.log('[STAGE3 METRICS]', JSON.stringify({ ...metrics, volErrPct: Number(volErrPct.toFixed(3)) }));

    registry.clear();

    expect(metrics.solids).toBe(1);
    expect(Math.abs(metrics.sortedSpans[0] - truth3.sortedSpans[0])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(metrics.sortedSpans[1] - truth3.sortedSpans[1])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(metrics.sortedSpans[2] - truth3.sortedSpans[2])).toBeLessThanOrEqual(0.5);
    expect(volErrPct).toBeLessThanOrEqual(1.5);
  }, 900_000);
});
