/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060302 2/2 (塑膠瓶旋蓋)
 * File: FreeWebCad/src/workers/__tests__/exam-302-2-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 分四階段對齊標準檔 302-2-1.stp ～ 302-2-4.stp：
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
  SurfaceOffsetFeature,
  PadFeature,
  PocketFeature,
  FilletFeature,
  MirroredFeature,
  HelixCurveFeature,
  SweepFeature,
  CircularPatternFeature,
  BooleanFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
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
  sphere: number;
  rev: number;
  bspline: number;
  volume: number;
  sortedSpans: [number, number, number]; // 降冪排列 [max, mid, min]，對齊 inspectStepFileContent
  occtSpans: [number, number, number]; // 降冪排列 OCCT BRep 跨距
}

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

const DEG = Math.PI / 180;
const TAN2 = Math.tan(2 * DEG);
const COS2 = Math.cos(2 * DEG);
const R_BASE = 31.5;
const H_OUTER = 17.0;
const R_OUTER_TOP = R_BASE - H_OUTER * TAN2; // 30.9063462
const R_DOME = 65.0;
const DOME_CY = H_OUTER - Math.sqrt(R_DOME * R_DOME - R_OUTER_TOP * R_OUTER_TOP); // -40.182143

function measureSolidBRep(oc: OpenCascadeInstance, shape: TopoDS_Shape): {
  volume: number;
  occtSpans: [number, number, number];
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
    return { volume, occtSpans: spans };
  } finally {
    scope.dispose();
  }
}

function measureStepContent(
  oc: OpenCascadeInstance,
  stepStr: string
): StepSummaryMetrics {
  const count = (re: RegExp) => (stepStr.match(re) || []).length;
  const sphere = count(/SPHERICAL_SURFACE/g);
  const shape = readStepStream(oc, new Uint8Array(Buffer.from(stepStr, 'utf8')));
  let volume = 0;
  let occtSpans: [number, number, number] = [0, 0, 0];
  try {
    const m = measureSolidBRep(oc, shape);
    volume = m.volume;
    occtSpans = m.occtSpans;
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
    sphere,
    rev: count(/SURFACE_OF_REVOLUTION/g),
    bspline: count(/B_SPLINE_SURFACE_WITH_KNOTS/g),
    volume,
    sortedSpans: occtSpans,
    occtSpans,
  };
}

function measureGroundTruthStep(oc: OpenCascadeInstance, filename: string): StepSummaryMetrics {
  const filePath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const stepStr = fs.readFileSync(filePath, 'utf8');
  return measureStepContent(oc, stepStr);
}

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
  // sketchWireSegments2D 固定由 startAngle 逆時針 (CCW) 掃至 endAngle；若指定順時針 (ccw=false) 則對調起訖點保持同一幾何弧段
  const radius = Math.hypot(sx - cx, sy - cy);
  const pStart = ccw ? { x: sx, y: sy } : { x: ex, y: ey };
  const pEnd = ccw ? { x: ex, y: ey } : { x: sx, y: sy };
  const startAngle = Math.atan2(pStart.y - cy, pStart.x - cx);
  let endAngle = Math.atan2(pEnd.y - cy, pEnd.x - cx);
  while (endAngle <= startAngle) endAngle += Math.PI * 2;
  return { id, type: 'ARC', center: { x: cx, y: cy }, radius, startAngle, endAngle, isConstruction };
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

function makeSingleBodyDoc(id: string, features: FeatureNode[], tipFeatureId: string): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: '塑膠瓶旋蓋',
        placement: DEFAULT_PLACEMENT,
        features,
        tipFeatureId,
      },
    ],
  };
}

/** 依幾何篩選條件取得單一 TopoSubShapeRef (FACE) */
function pickFaceRef(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (info: {
    index: number;
    surfType: OcctEnumToken | undefined;
    centroid: { x: number; y: number; z: number };
    radius?: number;
  }) => boolean
) {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    for (let i = 0; i < idx.faceCount; i++) {
      const fShape = getSubShape(oc, idx, 'FACE', i);
      const face = scope.track(oc.TopoDS.Face_1(fShape));
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const surfType = getOcctEnumToken(surf.GetType());

      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const cm = scope.track(props.CentreOfMass());
      const centroid = { x: cm.X(), y: cm.Y(), z: cm.Z() };

      let radius: number | undefined;
      if (surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Sphere) && surf.Sphere) {
        radius = scope.track(surf.Sphere()).Radius();
      } else if (surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) && surf.Cylinder) {
        radius = scope.track(surf.Cylinder()).Radius();
      } else if (surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cone) && surf.Cone) {
        radius = scope.track(surf.Cone()).RefRadius();
      }

      if (predicate({ index: i, surfType, centroid, radius })) {
        return createTopoSubShapeRef(oc, shape, 'FACE', i, sourceFeatureId, `${sourceFeatureId}:Face`, scope);
      }
    }
    throw new Error(`pickFaceRef: no matching face found on ${sourceFeatureId} (total=${idx.faceCount})`);
  } finally {
    scope.dispose();
  }
}

/** 依幾何篩選條件取得所有符合之 TopoSubShapeRef (EDGE) */
function pickEdgeRefs(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (info: {
    index: number;
    curveType: OcctEnumToken | undefined;
    mid: { x: number; y: number; z: number };
    start: { x: number; y: number; z: number };
    end: { x: number; y: number; z: number };
    length: number;
    radius?: number;
  }) => boolean
) {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    const refs = [];
    for (let i = 0; i < idx.edgeCount; i++) {
      const eShape = getSubShape(oc, idx, 'EDGE', i);
      const edge = scope.track(oc.TopoDS.Edge_1(eShape));
      if (oc.BRep_Tool.Degenerated?.(edge)) continue;
      const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const curveType = getOcctEnumToken(adaptor.GetType());
      const u1 = adaptor.FirstParameter();
      const u2 = adaptor.LastParameter();
      const pStart = scope.track(adaptor.Value(u1));
      const pMid = scope.track(adaptor.Value(0.5 * (u1 + u2)));
      const pEnd = scope.track(adaptor.Value(u2));
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      const length = props.Mass();

      let radius: number | undefined;
      if (curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle) && adaptor.Circle) {
        radius = scope.track(adaptor.Circle()).Radius();
      }

      if (
        predicate({
          index: i,
          curveType,
          mid: { x: pMid.X(), y: pMid.Y(), z: pMid.Z() },
          start: { x: pStart.X(), y: pStart.Y(), z: pStart.Z() },
          end: { x: pEnd.X(), y: pEnd.Y(), z: pEnd.Z() },
          length,
          radius,
        })
      ) {
        refs.push(createTopoSubShapeRef(oc, shape, 'EDGE', i, sourceFeatureId, `${sourceFeatureId}:Edge`, scope));
      }
    }
    return refs;
  } finally {
    scope.dispose();
  }
}

/**
 * 建構 Stage 1 (302-2-1.stp)：
 * Step 1: 基底穹頂旋轉 (REVOLVE)
 * Step 2: 頂面 R65 球面偏移 +1mm (SURFACE_OFFSET)
 * Step 3: 中央拱帶伸長至偏移曲面並拔模 2° (PAD UP_TO_SURFACE)
 * Step 4: -Z 側指握凹槽伸長除料至距外錐面法向內偏 0.6mm (POCKET OFFSET_FROM_SURFACE)
 */
function buildStage1Cap(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const apexY = DOME_CY + R_DOME; // 24.817857

  // Step 1: Base Dome Revolve
  const skBase = makeSketch('sk-base', '草圖1-基底穹頂', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('base-axis', 0, 0, 0, apexY, true),
    makeLine('base-bot', 0, 0, R_BASE, 0),
    makeLine('base-wall', R_BASE, 0, R_OUTER_TOP, H_OUTER),
    makeArcByStartEnd('base-dome', 0, DOME_CY, R_OUTER_TOP, H_OUTER, 0, apexY, true),
    makeLine('base-close', 0, apexY, 0, 0),
  ]);
  const revBase: RevolveFeature = {
    id: 'rev-base',
    name: '旋轉長料1-基底穹頂',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base',
    axisRef: 'base-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };

  engine.recomputeDocument(makeSingleBodyDoc('doc-s1-p1', [skBase, revBase], 'rev-base'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const baseShape = registry.get('rev-base')!;

  // Step 2: Offset top R65 spherical face outward by 1mm -> R66 sphere
  const domeFaceRef = pickFaceRef(
    oc,
    baseShape,
    'rev-base',
    ({ surfType, radius }) =>
      surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Sphere) &&
      radius !== undefined &&
      Math.abs(radius - 65) < 0.2
  );
  const surfOffsetDome: SurfaceOffsetFeature = {
    id: 'surf-offset-dome',
    name: '偏移曲面1-頂部R66',
    type: 'SURFACE_OFFSET',
    isVisible: false,
    isSuppressed: false,
    targetFaces: [domeFaceRef],
    offsetDistance: 1.0,
    isReversed: false,
  };

  // Step 3: Raised Central Band PAD UP_TO_SURFACE with 2° inward draft
  // Top plane (Y=0): corners (±23, ±24), concave side arcs R=107.05 centered at (0, ±128.55) passing through (0, ±21.5),
  // convex end arcs R=38.132353 centered at (∓6.632353, 0) passing through (±31.5, 0)
  const cxEnd = -112.75 / 17.0; // -6.632352941176471
  const skBand = makeSketch('sk-band', '草圖2-中央拱帶', 'plane-top', SKETCH_PLANE_TOP, [
    makeArcByStartEnd('band-top', 0, 128.55, 23, 24, -23, 24, false),
    makeArcByStartEnd('band-left', -cxEnd, 0, -23, 24, -23, -24, true),
    makeArcByStartEnd('band-bot', 0, -128.55, -23, -24, 23, -24, false),
    makeArcByStartEnd('band-right', cxEnd, 0, 23, -24, 23, 24, true),
  ]);
  const padBand: PadFeature = {
    id: 'pad-band',
    name: '伸長1-中央拱帶',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-band',
    depth: 30,
    isSymmetric: false,
    isReversed: false,
    draftAngle: 2.0,
    mergeSolids: true,
    endCondition: 'UP_TO_SURFACE',
    targetSurfaceFeatureId: 'surf-offset-dome',
    autoExtendSurface: true,
  };

  const preRecessFeatures: FeatureNode[] = [skBase, revBase, surfOffsetDome, skBand, padBand];
  engine.recomputeDocument(makeSingleBodyDoc('doc-s1-p2', preRecessFeatures, 'pad-band'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const bandShape = registry.get('pad-band')!;

  // Step 4: -Z Side Grip Recess (width=32, Y center=9, height 10 center / 6 edges -> R65 arcs at y_c=-51, +69)
  // Cut from offset plane at Z = -40 in +Z direction using OFFSET_FROM_SURFACE (0.6mm inward from -Z outer cone)
  const negZConeRef = pickFaceRef(
    oc,
    bandShape,
    'pad-band',
    ({ surfType, centroid, radius }) =>
      surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cone) &&
      centroid.z < -20 &&
      radius !== undefined &&
      radius > 28 &&
      radius < 34
  );

  const planeRecessNegZ: SketchPlaneDefinition = {
    ...SKETCH_PLANE_FRONT,
    id: 'plane-recess-negz',
    name: '草圖面-指握凹槽(-Z)',
    origin: { x: 0, y: 0, z: -40 },
  };
  const skRecess = makeSketch('sk-recess', '草圖3-指握凹槽', 'plane-front', planeRecessNegZ, [
    makeLine('rec-left', -16, 6, -16, 12),
    makeArcByStartEnd('rec-top', 0, -51, -16, 12, 16, 12, false),
    makeLine('rec-right', 16, 12, 16, 6),
    makeArcByStartEnd('rec-bot', 0, 69, 16, 6, -16, 6, false),
  ]);
  const pocketRecess: PocketFeature = {
    id: 'pocket-recess',
    name: '伸長除料1-指握凹槽',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-recess',
    depth: 15,
    isThroughAll: false,
    isReversed: false, // normal of plane-front is +Z -> cuts from Z=-40 toward +Z into -Z wall
    endCondition: 'OFFSET_FROM_SURFACE',
    targetSurfaceRef: negZConeRef,
    surfaceOffset: 0.6,
    surfaceOffsetMode: 'NORMAL',
    reverseSurfaceOffset: true, // inward (-normal of outer cone) by 0.6mm
    autoExtendSurface: true,
  };

  const s1Features: FeatureNode[] = [...preRecessFeatures, skRecess, pocketRecess];
  engine.recomputeDocument(makeSingleBodyDoc('doc-s1-final', s1Features, 'pocket-recess'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  return { features: s1Features, tipId: 'pocket-recess' };
}

/**
 * 建構 Stage 2 (302-2-2.stp)：
 * Step 5: -Z 指握凹槽四角 R1 圓角
 * Step 6: 鏡射指握凹槽至 +Z 側並倒 +Z 四角 R1 圓角
 * Step 7: 偏心噴嘴旋轉長料 (軸 X=12, 高 35.5, Ø26, R3 唇緣, 2° 外壁)
 * Step 8: 噴嘴唇下頸部 R10 圓角
 * Step 9: 瓶蓋內腔旋轉除料 (R61.9 球頂, Ø46/Ø47, Y=10/12/16.5, 壁厚 2.0/3.5)
 * Step 10: 噴嘴內孔旋轉除料 (Ø22 2° 拔模, Ø19.5 直段, 2.5×45° 倒角)
 */
function buildStage2Cap(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const { features: s1Features, tipId: s1TipId } = buildStage1Cap(oc, engine, registry);
  const s1Shape = registry.get(s1TipId)!;

  // Step 5: Fillet R1 on the 4 corner edges of the -Z side recess
  const negZCornerEdges = pickEdgeRefs(
    oc,
    s1Shape,
    s1TipId,
    ({ curveType, start, end }) =>
      curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
      Math.abs(Math.abs(start.x) - 16) < 0.2 &&
      Math.abs(Math.abs(end.x) - 16) < 0.2 &&
      start.z < -20 &&
      end.z < -20 &&
      Math.abs(start.y - end.y) < 0.2 &&
      (Math.abs(start.y - 6) < 0.2 || Math.abs(start.y - 12) < 0.2)
  );
  expect(negZCornerEdges.length).toBe(4);

  const filletRecessNegZ: FilletFeature = {
    id: 'fillet-recess-negz',
    name: '圓角1-指握凹槽R1(-Z)',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 1.0,
    targetEdges: negZCornerEdges,
    tangentPropagation: false,
  };

  // Step 6a: Mirror the recess cut across plane-front (Z=0) to +Z side
  const mirrorRecess: MirroredFeature = {
    id: 'mirror-recess',
    name: '鏡射1-指握凹槽(+Z)',
    type: 'MIRRORED',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-recess'],
    mirrorPlaneRef: 'plane-front',
    mergeSolids: true,
  };

  const prePosZFillet: FeatureNode[] = [...s1Features, filletRecessNegZ, mirrorRecess];
  engine.recomputeDocument(makeSingleBodyDoc('doc-s2-p1', prePosZFillet, 'mirror-recess'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const mirroredShape = registry.get('mirror-recess')!;

  // Step 6b: Fillet R1 on the 4 corner edges of the +Z side recess
  const posZCornerEdges = pickEdgeRefs(
    oc,
    mirroredShape,
    'mirror-recess',
    ({ curveType, start, end }) =>
      curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line) &&
      Math.abs(Math.abs(start.x) - 16) < 0.2 &&
      Math.abs(Math.abs(end.x) - 16) < 0.2 &&
      start.z > 20 &&
      end.z > 20 &&
      Math.abs(start.y - end.y) < 0.2 &&
      (Math.abs(start.y - 6) < 0.2 || Math.abs(start.y - 12) < 0.2)
  );
  expect(posZCornerEdges.length).toBe(4);

  const filletRecessPosZ: FilletFeature = {
    id: 'fillet-recess-posz',
    name: '圓角2-指握凹槽R1(+Z)',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 1.0,
    targetEdges: posZCornerEdges,
    tangentPropagation: false,
  };

  // Step 7: Nozzle Boss Revolve (axis at X=12, top Y=35.5, Ø26, exact tangent R3 outer lip + R10 concave neck)
  const nozX = 12.0;
  const nozTopY = 35.5;
  const nozLipBotY = 32.5;
  const nozLipCenterR = 13.0 - Math.sqrt(3 * 3 - 1.5 * 1.5); // 10.4019237886
  const nozLipCenterY = 34.0;
  const sin2 = Math.sin((2 * Math.PI) / 180);
  // Exact R10 concave neck center (cR10, cY10):
  //   1. Normal distance to 2° outer wall through (13, 32.5) = 10 -> cR10 = 13 + 10/cos2 + (32.5 - cY10)*tan2
  //   2. Distance to R3 lip center (nozLipCenterR, 34.0) = 3 + 10 = 13
  const nozR10LineIntercept = 13.0 + 10.0 / COS2 + nozLipBotY * TAN2;
  const dr10Const = nozR10LineIntercept - nozLipCenterR;
  const aN10 = 1.0 + TAN2 * TAN2;
  const bN10 = -2.0 * dr10Const * TAN2 - 2.0 * nozLipCenterY;
  const cN10 = dr10Const * dr10Const + nozLipCenterY * nozLipCenterY - 13.0 * 13.0;
  const nozR10CenterY = (-bN10 - Math.sqrt(bN10 * bN10 - 4.0 * aN10 * cN10)) / (2.0 * aN10);
  const nozR10CenterR = nozR10LineIntercept - nozR10CenterY * TAN2;
  const nozT1R = nozLipCenterR + (3.0 / 13.0) * (nozR10CenterR - nozLipCenterR);
  const nozT1Y = nozLipCenterY + (3.0 / 13.0) * (nozR10CenterY - nozLipCenterY);
  const nozT2R = nozR10CenterR - 10.0 * COS2;
  const nozT2Y = nozR10CenterY - 10.0 * sin2;
  const nozWallBotR = 13.0 + nozLipBotY * TAN2; // 14.134925

  const skNozzle = makeSketch('sk-nozzle', '草圖4-噴嘴外型', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('noz-axis', nozX, 0, nozX, nozTopY, true),
    makeLine('noz-top', nozX, nozTopY, nozX + 13.0, nozTopY),
    makeArcByStartEnd(
      'noz-lip',
      nozX + nozLipCenterR,
      nozLipCenterY,
      nozX + 13.0,
      nozTopY,
      nozX + nozT1R,
      nozT1Y,
      false
    ),
    makeArcByStartEnd(
      'noz-neck-r10',
      nozX + nozR10CenterR,
      nozR10CenterY,
      nozX + nozT1R,
      nozT1Y,
      nozX + nozT2R,
      nozT2Y,
      true
    ),
    makeLine('noz-wall', nozX + nozT2R, nozT2Y, nozX + nozWallBotR, 0),
    makeLine('noz-bot', nozX + nozWallBotR, 0, nozX, 0),
    makeLine('noz-close', nozX, 0, nozX, nozTopY),
  ]);
  const revNozzle: RevolveFeature = {
    id: 'rev-nozzle',
    name: '旋轉長料2-噴嘴',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-nozzle',
    axisRef: 'noz-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };

  const preCavityFeatures: FeatureNode[] = [...prePosZFillet, filletRecessPosZ, skNozzle, revNozzle];

  // Step 8: Bottom Inner Cavity Revolve Cut (GROOVE around Y axis X=0)
  // Thread bore wall: 2.0mm normal offset from outer 2° wall
  // Upper step wall: 3.5mm normal offset from outer 2° wall
  const rInnerDome = 61.9; // 65.0 - 3.1
  const rBore0 = R_BASE - 2.0 / COS2; // 29.498780
  const rBore12 = rBore0 - 12.0 * TAN2; // 29.079731
  const rStep12 = R_BASE - 3.5 / COS2 - 12.0 * TAN2; // 27.578816
  const rStep165 = R_BASE - 3.5 / COS2 - 16.5 * TAN2; // 27.421673
  const rSeal10 = 23.5; // Ø47 / 2
  const rSeal165 = rSeal10 + 6.5 * TAN2; // 23.726985
  const rCenter10 = 23.0; // Ø46 / 2

  // Exact intersection of r(y) = 23.0 - (y - 10) * TAN2 with r^2 + (y - DOME_CY)^2 = 61.9^2
  // Solve quadratic for y:
  const aQ = 1 + TAN2 * TAN2;
  const r0Center = rCenter10 + 10.0 * TAN2;
  const bQ = -2 * r0Center * TAN2 - 2 * DOME_CY;
  const cQ = r0Center * r0Center + DOME_CY * DOME_CY - rInnerDome * rInnerDome;
  const yInnerInt = (-bQ + Math.sqrt(bQ * bQ - 4 * aQ * cQ)) / (2 * aQ); // ~17.38823
  const rInnerInt = rCenter10 - (yInnerInt - 10.0) * TAN2; // ~22.74199
  const yInnerApex = DOME_CY + rInnerDome; // 21.717857

  const skCavity = makeSketch('sk-cavity', '草圖5-瓶蓋內腔', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('cav-axis', 0, 0, 0, yInnerApex, true),
    makeLine('cav-bot', 0, 0, -rBore0, 0),
    makeLine('cav-bore', -rBore0, 0, -rBore12, 12.0),
    makeLine('cav-s12', -rBore12, 12.0, -rStep12, 12.0),
    makeLine('cav-step', -rStep12, 12.0, -rStep165, 16.5),
    makeLine('cav-s165', -rStep165, 16.5, -rSeal165, 16.5),
    makeLine('cav-seal', -rSeal165, 16.5, -rSeal10, 10.0),
    makeLine('cav-s10', -rSeal10, 10.0, -rCenter10, 10.0),
    makeLine('cav-cent', -rCenter10, 10.0, -rInnerInt, yInnerInt),
    makeArcByStartEnd('cav-dome', 0, DOME_CY, -rInnerInt, yInnerInt, 0, yInnerApex, false),
    makeLine('cav-close', 0, yInnerApex, 0, 0),
  ]);
  const grooveCavity: GrooveFeature = {
    id: 'groove-cavity',
    name: '旋轉除料1-瓶蓋內腔',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cavity',
    axisRef: 'cav-axis',
    angle: 360,
    isReversed: false,
  };

  // Step 9: Nozzle Inner Bore Revolve Cut (GROOVE around X=12)
  // Ø22 (R=11) at Y=10 drafted 2° inward up to Y=32.5 -> step to Ø19.5 (R=9.75) -> straight to Y=33.0 -> 2.5x45° chamfer
  // Profile drawn on -X side of X=12 (placing seam at X≈1.41, away from +X tangency at X=22.742, matching 302-2-2.stp)
  // and starting at yInnerInt so nb-cone never overlaps cav-cent below the R61.9 inner dome.
  const rNozBore325 = 11.0 - (32.5 - 10.0) * TAN2; // 10.214283
  const nozBoreStartY = yInnerInt;
  const rNozBoreStart = 11.0 - (nozBoreStartY - 10.0) * TAN2;
  const nozCutTopY = nozTopY + 1.0; // 36.5 (non-coplanar overshoot along 45° chamfer)
  const skNozzleBore = makeSketch('sk-nozzle-bore', '草圖6-噴嘴內孔', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('nb-axis', nozX, nozBoreStartY, nozX, nozCutTopY, true),
    makeLine('nb-bot', nozX, nozBoreStartY, nozX - rNozBoreStart, nozBoreStartY),
    makeLine('nb-cone', nozX - rNozBoreStart, nozBoreStartY, nozX - rNozBore325, 32.5),
    makeLine('nb-step', nozX - rNozBore325, 32.5, nozX - 9.75, 32.5),
    makeLine('nb-cyl', nozX - 9.75, 32.5, nozX - 9.75, 33.0),
    makeLine('nb-chmf', nozX - 9.75, 33.0, nozX - (12.25 + 1.0), nozCutTopY),
    makeLine('nb-top', nozX - (12.25 + 1.0), nozCutTopY, nozX, nozCutTopY),
    makeLine('nb-close', nozX, nozCutTopY, nozX, nozBoreStartY),
  ]);
  const grooveNozzleBore: GrooveFeature = {
    id: 'groove-nozzle-bore',
    name: '旋轉除料2-噴嘴內孔',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-nozzle-bore',
    axisRef: 'nb-axis',
    angle: 360,
    isReversed: false,
  };

  const s2Features: FeatureNode[] = [
    ...preCavityFeatures,
    skCavity,
    grooveCavity,
    skNozzleBore,
    grooveNozzleBore,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-s2-final', s2Features, 'groove-nozzle-bore'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  return { features: s2Features, tipId: 'groove-nozzle-bore' };
}

/**
 * 建構 Stage 3 (302-2-3.stp)：
 * Slide 11 (拉伸 拉伸 除料 鏡射) — 後側掀蓋鉸鏈耳座
 */
function buildStage3Cap(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const { features: s2Features } = buildStage2Cap(oc, engine, registry);

  const ax = -23.0;
  const ay = 27.0;
  const rad25 = 25 * DEG;
  const cos25 = Math.cos(rad25);
  const sin25 = Math.sin(rad25);
  const bx = ax + 2.5 * cos25; // -20.7342305
  const by = ay + 2.5 * sin25; // 28.0565456

  const rad5 = 5 * DEG;
  const cos5 = Math.cos(rad5);
  const sin5 = Math.sin(rad5);

  // R28 outer back arc & R26 inner back arc share center (0, c28y) tangent to R3.5 at A
  const c28y = ay - Math.sqrt(24.5 * 24.5 - ax * ax); // 18.5590285

  // Outer lug contour points (buried safely inside dome wall at R = 64.0 centered at (0, DOME_CY))
  const rEmbedOuter = 64.0;
  const p28A = {
    x: (28.0 / 24.5) * ax,
    y: c28y + (28.0 / 24.5) * (ay - c28y),
  };
  const pTopA = { x: ax - 3.5 * sin25, y: ay + 3.5 * cos25 };
  const pTopB = { x: bx - 3.5 * sin25, y: by + 3.5 * cos25 };
  const pFrontB = { x: bx + 3.5 * cos5, y: by + 3.5 * sin5 };

  // Circle-circle intersection helper: intersection of (0, y1, r1) and (0, y2, r2) with x < 0
  const intersectYAxisCirclesLeft = (y1: number, r1: number, y2: number, r2: number) => {
    const y = (r1 * r1 - r2 * r2 - y1 * y1 + y2 * y2) / (2 * (y2 - y1));
    const x = -Math.sqrt(Math.max(0, r1 * r1 - (y - y1) * (y - y1)));
    return { x, y };
  };

  // Line-circle intersection helper for 5° line: P(t) = p0 + t*(sin5, -cos5) intersecting circle (0, DOME_CY, R)
  const intersectFront5WithDome = (p0: { x: number; y: number }, rCircle: number) => {
    const dx = sin5;
    const dy = -cos5;
    const ox = p0.x;
    const oy = p0.y - DOME_CY;
    const b = 2 * (ox * dx + oy * dy);
    const c = ox * ox + oy * oy - rCircle * rCircle;
    const disc = b * b - 4 * c;
    // Choose the smaller positive t (entering the dome from above)
    const t = (-b - Math.sqrt(Math.max(0, disc))) / 2;
    return { x: p0.x + t * dx, y: p0.y + t * dy };
  };

  const pBotBack = intersectYAxisCirclesLeft(c28y, 28.0, DOME_CY, rEmbedOuter);
  const pBotFront = intersectFront5WithDome(pFrontB, rEmbedOuter);

  const outerLugEntities: SketchEntity[] = [
    makeArcByStartEnd('lug-r28', 0, c28y, pBotBack.x, pBotBack.y, p28A.x, p28A.y, false),
    makeArcByStartEnd('lug-a-top', ax, ay, p28A.x, p28A.y, pTopA.x, pTopA.y, false),
    makeLine('lug-top-25', pTopA.x, pTopA.y, pTopB.x, pTopB.y),
    makeArcByStartEnd('lug-b-nose', bx, by, pTopB.x, pTopB.y, pFrontB.x, pFrontB.y, false),
    makeLine('lug-front-5', pFrontB.x, pFrontB.y, pBotFront.x, pBotFront.y),
    makeArcByStartEnd('lug-bot-dome', 0, DOME_CY, pBotFront.x, pBotFront.y, pBotBack.x, pBotBack.y, true),
  ];

  // Step 11: Outer drafted lug frame Z = 0..7 with 2 inner holes (R1.5 slot + lower hollow)
  // Built FIRST as one continuous Z=0..7 drafted solid so outer R28/R3.5 cones have zero Z=1 seam
  // Hole 1: R1.5 slot
  const sTopA = { x: ax - 1.5 * sin25, y: ay + 1.5 * cos25 };
  const sTopB = { x: bx - 1.5 * sin25, y: by + 1.5 * cos25 };
  const sBotB = { x: bx + 1.5 * sin25, y: by - 1.5 * cos25 };
  const sBotA = { x: ax + 1.5 * sin25, y: ay - 1.5 * cos25 };

  // Hole 2: Lower hollow pocket (R26 back, R3.5+25° top arch, inner 5° front, bottom at R=64.5 buried inside dome wall)
  const rEmbedInner = 64.5;
  const distCA = 24.5;
  const aInt = (26 * 26 - 3.5 * 3.5 + distCA * distCA) / (2 * distCA);
  const hInt = Math.sqrt(26 * 26 - aInt * aInt);
  const ux = ax / distCA;
  const uy = (ay - c28y) / distCA;
  const q26A = {
    x: aInt * ux + hInt * (-uy),
    y: c28y + aInt * uy + hInt * ux,
  };
  const qBotA = { x: ax + 3.5 * sin25, y: ay - 3.5 * cos25 };
  const qBotB = { x: bx + 3.5 * sin25, y: by - 3.5 * cos25 };
  const downDistB = Math.sqrt(3.5 * 3.5 - 1.5 * 1.5);
  const q5B = {
    x: bx + 1.5 * cos5 + downDistB * sin5,
    y: by + 1.5 * sin5 - downDistB * cos5,
  };
  const qBotBack = intersectYAxisCirclesLeft(c28y, 26.0, DOME_CY, rEmbedInner);
  const qBotFront = intersectFront5WithDome(q5B, rEmbedInner);

  const frameEntities: SketchEntity[] = [
    ...outerLugEntities.map((e) => ({ ...e, id: `f-${e.id}` })),
    // Hole 1: Upper R1.5 slot
    makeLine('h1-top', sTopA.x, sTopA.y, sTopB.x, sTopB.y),
    makeArcByStartEnd('h1-b', bx, by, sTopB.x, sTopB.y, sBotB.x, sBotB.y, false),
    makeLine('h1-bot', sBotB.x, sBotB.y, sBotA.x, sBotA.y),
    makeArcByStartEnd('h1-a', ax, ay, sBotA.x, sBotA.y, sTopA.x, sTopA.y, false),
    // Hole 2: Lower hollow
    makeArcByStartEnd('h2-r26', 0, c28y, qBotBack.x, qBotBack.y, q26A.x, q26A.y, false),
    makeArcByStartEnd('h2-a', ax, ay, q26A.x, q26A.y, qBotA.x, qBotA.y, true),
    makeLine('h2-25', qBotA.x, qBotA.y, qBotB.x, qBotB.y),
    makeArcByStartEnd('h2-b', bx, by, qBotB.x, qBotB.y, q5B.x, q5B.y, true),
    makeLine('h2-5', q5B.x, q5B.y, qBotFront.x, qBotFront.y),
    makeArcByStartEnd('h2-dome', 0, DOME_CY, qBotFront.x, qBotFront.y, qBotBack.x, qBotBack.y, true),
  ];

  const skLugFrame = makeSketch('sk-lug-frame', '草圖7-耳座外框', 'plane-front', SKETCH_PLANE_FRONT, frameEntities);
  const padLugFrame: PadFeature = {
    id: 'pad-lug-frame',
    name: '伸長2-耳座外框',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-lug-frame',
    depth: 7.0,
    isSymmetric: false,
    isReversed: false,
    draftAngle: 2.0,
    mergeSolids: true,
  };

  // Step 12: Center solid divider web Z = 0..1 (perimeter inset 1.0mm inside the 2.0mm outer wall -> zero outer seams)
  const rEmbedWeb = 64.25;
  const w27A = {
    x: (27.0 / 24.5) * ax,
    y: c28y + (27.0 / 24.5) * (ay - c28y),
  };
  const wTopA = { x: ax - 2.5 * sin25, y: ay + 2.5 * cos25 };
  const wTopB = { x: bx - 2.5 * sin25, y: by + 2.5 * cos25 };
  const wFrontB = { x: bx + 2.5 * cos5, y: by + 2.5 * sin5 };
  const wBotBack = intersectYAxisCirclesLeft(c28y, 27.0, DOME_CY, rEmbedWeb);
  const wBotFront = intersectFront5WithDome(wFrontB, rEmbedWeb);
  const webLugEntities: SketchEntity[] = [
    makeArcByStartEnd('web-r27', 0, c28y, wBotBack.x, wBotBack.y, w27A.x, w27A.y, false),
    makeArcByStartEnd('web-a-top', ax, ay, w27A.x, w27A.y, wTopA.x, wTopA.y, false),
    makeLine('web-top-25', wTopA.x, wTopA.y, wTopB.x, wTopB.y),
    makeArcByStartEnd('web-b-nose', bx, by, wTopB.x, wTopB.y, wFrontB.x, wFrontB.y, false),
    makeLine('web-front-5', wFrontB.x, wFrontB.y, wBotFront.x, wBotFront.y),
    makeArcByStartEnd('web-bot-dome', 0, DOME_CY, wBotFront.x, wBotFront.y, wBotBack.x, wBotBack.y, true),
  ];
  const skLugWeb = makeSketch('sk-lug-web', '草圖8-耳座中央隔板', 'plane-front', SKETCH_PLANE_FRONT, webLugEntities);
  const padLugWeb: PadFeature = {
    id: 'pad-lug-web',
    name: '伸長3-耳座中央隔板',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-lug-web',
    depth: 1.0,
    isSymmetric: false,
    isReversed: false,
    draftAngle: 0,
    mergeSolids: true,
  };

  // Step 13: Front nose 0.5mm snap-in notch cut (Z = 6.5 -> +Z, draftAngle = -2° outward to stay coplanar with inner slot walls)
  const hw65 = 1.5 + 6.5 * TAN2; // 1.7269850
  const nLen = 6.0;
  const n1 = { x: bx - hw65 * sin25, y: by + hw65 * cos25 };
  const n2 = { x: n1.x + nLen * cos25, y: n1.y + nLen * sin25 };
  const n3 = { x: bx + hw65 * sin25 + nLen * cos25, y: by - hw65 * cos25 + nLen * sin25 };
  const n4 = { x: bx + hw65 * sin25, y: by - hw65 * cos25 };

  const planeNotchZ65: SketchPlaneDefinition = {
    ...SKETCH_PLANE_FRONT,
    id: 'plane-notch-z65',
    name: '草圖面-耳座缺口(Z=6.5)',
    origin: { x: 0, y: 0, z: 6.5 },
  };
  const skLugNotch = makeSketch('sk-lug-notch', '草圖9-耳座前鼻缺口', 'plane-front', planeNotchZ65, [
    makeLine('nt-1', n1.x, n1.y, n2.x, n2.y),
    makeLine('nt-2', n2.x, n2.y, n3.x, n3.y),
    makeLine('nt-3', n3.x, n3.y, n4.x, n4.y),
    makeLine('nt-4', n4.x, n4.y, n1.x, n1.y),
  ]);
  const pocketLugNotch: PocketFeature = {
    id: 'pocket-lug-notch',
    name: '伸長除料2-耳座前鼻缺口',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-lug-notch',
    depth: 2.0,
    isThroughAll: false,
    isReversed: false,
    draftAngle: -2.0, // outward draft in +Z so walls match the +2° drafted inner slot walls
  };

  // Step 14: Mirror all 3 lug features across plane-front (Z=0)
  const mirrorLug: MirroredFeature = {
    id: 'mirror-lug',
    name: '鏡射2-鉸鏈耳座(-Z)',
    type: 'MIRRORED',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pad-lug-frame', 'pad-lug-web', 'pocket-lug-notch'],
    mirrorPlaneRef: 'plane-front',
    mergeSolids: true,
  };

  const s3Features: FeatureNode[] = [
    ...s2Features,
    skLugFrame,
    padLugFrame,
    skLugWeb,
    padLugWeb,
    skLugNotch,
    pocketLugNotch,
    mirrorLug,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-s3-final', s3Features, 'mirror-lug'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  return { features: s3Features, tipId: 'mirror-lug' };
}

/**
 * 建構 Stage 4 (302-2-4.stp)：
 * Slides 12–15 — 雙線鋸齒形內螺紋 Bu58×9P4.5 (1.25 圈、-18° 起始、底端斜切修整、2× 環狀陣列)
 */
function buildStage4Cap(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const { features: s3Features, tipId: s3TipId } = buildStage3Cap(oc, engine, registry);

  // Step 15: Axis Y + Angled Work Plane (-18° from YZ around Y) + Helix + Buttress Tooth Sweep (unmerged)
  const axisY: DatumLineFeature = {
    id: 'axis-y',
    name: '基準軸1-中心Y軸',
    type: 'DATUM_LINE',
    isVisible: false,
    isSuppressed: false,
    mode: 'TWO_POINTS',
    pointRef1: { x: 0, y: 0, z: 0 },
    pointRef2: { x: 0, y: 50, z: 0 },
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 1, z: 0 },
  };

  // Start angle on plane-top: P(u) = (R*cos(u), y, -R*sin(u))
  // At -18° from +Z toward -X: (-R*sin18°, y, +R*cos18°) -> u = 252°
  const uStart = 252 * DEG;
  const rxDir = Math.cos(uStart); // -sin(18°) = -0.309017
  const rzDir = -Math.sin(uStart); // +cos(18°) = +0.951057
  // Normal of the -18° work plane (cross(xDir, yDir) = (rx,0,rz) × (0,1,0) = (-rz, 0, rx) -> flip to (+rz, 0, -rx))
  // Right-handed frame: xDir = radial outward (rxDir, 0, rzDir), yDir = (0, 1, 0), normal = xDir × yDir = (-rzDir, 0, rxDir)
  const threadPlane: SketchPlaneDefinition = {
    id: 'plane-thread-m18',
    name: '工作平面1-螺紋起始(-18°)',
    origin: { x: 0, y: 0, z: 0 },
    xDir: { x: rxDir, y: 0, z: rzDir },
    yDir: { x: 0, y: 1, z: 0 },
    normal: { x: -rzDir, y: 0, z: rxDir },
  };

  const helixThread: HelixCurveFeature = {
    id: 'helix-thread',
    name: '螺旋曲線1-Bu58x9P4.5',
    type: 'HELIX',
    isVisible: false,
    isSuppressed: false,
    definitionMode: 'PITCH_AND_REVOLUTIONS',
    basePlaneOrFaceRef: 'plane-top',
    radius: 28.5,
    pitch: 9.0,
    height: 11.25,
    revolutions: 1.25,
    startAngleDeg: 252,
    handedness: 'RIGHT_HAND',
    isReversed: false,
  };

  // Buttress tooth profile on the -18° work plane (local u = radial distance from Y axis, v = Y height)
  // Bore cone: r_bore(y) = R_BASE - 2/COS2 - y*TAN2
  // Inner crest flat: 1.5mm inward from bore cone, from y = 2.25 down to y = 1.55 (height 0.7mm)
  // Upper flank: 3° upward from inner top (r_in_top, 2.25) outward to root r_root = 29.85 (embedded cleanly in cap wall)
  // Lower flank: 30° downward from inner bot (r_in_bot, 1.55) outward to root r_root = 29.85
  const rBoreAt = (y: number) => R_BASE - 2.0 / COS2 - y * TAN2;
  const rInTop = rBoreAt(2.25) - 1.5; // 27.9202
  const rInBot = rBoreAt(1.55) - 1.5; // 27.9446
  const rRoot = 29.85; // safely embedded inside the 2mm skirt (outer wall at y=12 is ~31.08)
  const yRootTop = 2.25 + (rRoot - rInTop) * Math.tan(3 * DEG);
  const yRootBot = 1.55 - (rRoot - rInBot) * Math.tan(30 * DEG);

  const skThread = makeSketch('sk-thread', '草圖10-鋸齒內螺紋牙型', 'plane-front', threadPlane, [
    makeLine('th-crest', rInTop, 2.25, rInBot, 1.55),
    makeLine('th-low30', rInBot, 1.55, rRoot, yRootBot),
    makeLine('th-root', rRoot, yRootBot, rRoot, yRootTop),
    makeLine('th-up3', rRoot, yRootTop, rInTop, 2.25),
  ]);

  const sweepThread: SweepFeature = {
    id: 'sweep-thread',
    name: '掃出1-內螺紋',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'ADD',
    profileSketchId: 'sk-thread',
    pathHelixId: 'helix-thread',
    auxiliarySpineFeatureId: 'axis-y',
    orientationMode: 'AUXILIARY_SPINE',
    transitionMode: 'TRANSFORMED',
    mergeSolids: false,
  };

  // Step 16: Slide 14 start-ramp oblique trim cut (scoped ONLY to sweep-thread!)
  // Plane passes through (X = 0, Y = 1.125) and inner crest bottom at -18°: X = rInBot * rxDir = -8.635, Y = 1.55
  const xCrestStart = rInBot * rxDir; // -8.6353
  const slopeTrim = (1.55 - 1.125) / (xCrestStart - 0); // -0.049217
  const xTrimLeft = -15.0;
  const yTrimLeft = 1.125 + slopeTrim * xTrimLeft;
  const xTrimRight = 5.0;
  const yTrimRight = 1.125 + slopeTrim * xTrimRight;

  const skThreadTrim = makeSketch('sk-thread-trim', '草圖11-螺紋起頭斜切', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('tr-top', xTrimLeft, yTrimLeft, xTrimRight, yTrimRight),
    makeLine('tr-r', xTrimRight, yTrimRight, xTrimRight, -1.0),
    makeLine('tr-bot', xTrimRight, -1.0, xTrimLeft, -1.0),
    makeLine('tr-l', xTrimLeft, -1.0, xTrimLeft, yTrimLeft),
  ]);
  const pocketThreadTrim: PocketFeature = {
    id: 'pocket-thread-trim',
    name: '伸長除料3-螺紋起頭修整',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-thread-trim',
    depth: 32.0,
    isThroughAll: false,
    isReversed: false, // cuts on +Z side (Z = 0..32) where thread starts
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['sweep-thread'],
  };

  // Step 17: Circular Pattern 2x of the trimmed thread body around Y axis + Boolean FUSE both starts into cap body
  const patternThread: CircularPatternFeature = {
    id: 'pattern-thread',
    name: '環狀陣列1-雙線內螺紋',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: [],
    axisRef: 'axis-y',
    count: 2,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: false,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['sweep-thread'],
  };

  const fuseThread: BooleanFeature = {
    id: 'fuse-thread',
    name: '布林聯集1-雙線內螺紋',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: s3TipId,
    toolBodyFeatureIds: ['pocket-thread-trim', 'pattern-thread'],
    simplifyResult: true,
  };

  const s4Features: FeatureNode[] = [
    ...s3Features,
    axisY,
    helixThread,
    skThread,
    sweepThread,
    skThreadTrim,
    pocketThreadTrim,
    patternThread,
    fuseThread,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-s4-final', s4Features, 'fuse-thread'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  return { features: s4Features, tipId: 'fuse-thread' };
}

describe('Exam 302-2 (塑膠瓶旋蓋 15200-1060302 2/2) Headless OCCT 4-Stage Verification', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('Stage 1 (302-2-1.stp): Base Dome + R66 Offset + Raised Band + -Z Side Grip Recess', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const truth = measureGroundTruthStep(oc, '302-2-1.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const { tipId } = buildStage1Cap(oc, engine, registry);

    const finalShape = registry.get(tipId)!;
    const stepBytes = exportStepFromShapes(oc, [finalShape]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;

    console.info('[302-2 Stage 1]', {
      truth: { solids: truth.solids, faces: truth.faces, P: truth.plane, C: truth.cyl, K: truth.cone, T: truth.torus, S: truth.sphere, B: truth.bspline, vol: +truth.volume.toFixed(3), spans: truth.sortedSpans.map((v) => +v.toFixed(3)) },
      modeled: { solids: modeled.solids, faces: modeled.faces, P: modeled.plane, C: modeled.cyl, K: modeled.cone, T: modeled.torus, S: modeled.sphere, B: modeled.bspline, vol: +modeled.volume.toFixed(3), spans: modeled.sortedSpans.map((v) => +v.toFixed(3)) },
      volErrPct: +volErrPct.toFixed(4),
    });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    expect(modeled.plane).toBe(truth.plane);
    expect(modeled.cyl).toBe(truth.cyl);
    expect(modeled.cone).toBe(truth.cone);
    expect(modeled.sphere).toBe(truth.sphere);
    expect(modeled.bspline).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 120000);

  it('Stage 2 (302-2-2.stp): Recess R1 + Mirror + Nozzle R3/R10 + Inner Cavity & Nozzle Bore', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const truth = measureGroundTruthStep(oc, '302-2-2.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const { tipId } = buildStage2Cap(oc, engine, registry);

    const finalShape = registry.get(tipId)!;
    const stepBytes = exportStepFromShapes(oc, [finalShape]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;

    console.info('[302-2 Stage 2]', {
      truth: { solids: truth.solids, faces: truth.faces, P: truth.plane, C: truth.cyl, K: truth.cone, T: truth.torus, S: truth.sphere, B: truth.bspline, vol: +truth.volume.toFixed(3), spans: truth.sortedSpans.map((v) => +v.toFixed(3)) },
      modeled: { solids: modeled.solids, faces: modeled.faces, P: modeled.plane, C: modeled.cyl, K: modeled.cone, T: modeled.torus, S: modeled.sphere, B: modeled.bspline, vol: +modeled.volume.toFixed(3), spans: modeled.sortedSpans.map((v) => +v.toFixed(3)) },
      volErrPct: +volErrPct.toFixed(4),
    });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    expect(modeled.plane).toBe(truth.plane);
    expect(modeled.cyl).toBe(truth.cyl);
    expect(modeled.cone).toBe(truth.cone);
    expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
    expect(modeled.sphere).toBe(truth.sphere);
    expect(modeled.bspline).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 180000);

  it('Stage 3 (302-2-3.stp): Rear Hinge Lug (Web + Drafted Frame + 0.5mm Snap-in Notch + Mirror)', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const truth = measureGroundTruthStep(oc, '302-2-3.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const { tipId } = buildStage3Cap(oc, engine, registry);

    const finalShape = registry.get(tipId)!;
    const stepBytes = exportStepFromShapes(oc, [finalShape]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;

    console.info('[302-2 Stage 3]', {
      truth: { solids: truth.solids, faces: truth.faces, P: truth.plane, C: truth.cyl, K: truth.cone, T: truth.torus, S: truth.sphere, B: truth.bspline, vol: +truth.volume.toFixed(3), spans: truth.sortedSpans.map((v) => +v.toFixed(3)) },
      modeled: { solids: modeled.solids, faces: modeled.faces, P: modeled.plane, C: modeled.cyl, K: modeled.cone, T: modeled.torus, S: modeled.sphere, B: modeled.bspline, vol: +modeled.volume.toFixed(3), spans: modeled.sortedSpans.map((v) => +v.toFixed(3)) },
      volErrPct: +volErrPct.toFixed(4),
    });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    expect(modeled.plane).toBe(truth.plane);
    expect(modeled.cyl).toBe(truth.cyl);
    expect(modeled.cone).toBe(truth.cone);
    expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
    expect(modeled.sphere).toBe(truth.sphere);
    expect(modeled.bspline).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 180000);

  it('Stage 4 (302-2-4.stp): Internal Double-Start Buttress Thread Bu58x9P4.5 (1.25 turns + Trim + 2x Pattern)', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const truth = measureGroundTruthStep(oc, '302-2-4.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const { tipId } = buildStage4Cap(oc, engine, registry);

    const finalShape = registry.get(tipId)!;
    const stepBytes = exportStepFromShapes(oc, [finalShape]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;

    console.info('[302-2 Stage 4]', {
      truth: { solids: truth.solids, faces: truth.faces, P: truth.plane, C: truth.cyl, K: truth.cone, T: truth.torus, S: truth.sphere, B: truth.bspline, vol: +truth.volume.toFixed(3), spans: truth.sortedSpans.map((v) => +v.toFixed(3)) },
      modeled: { solids: modeled.solids, faces: modeled.faces, P: modeled.plane, C: modeled.cyl, K: modeled.cone, T: modeled.torus, S: modeled.sphere, B: modeled.bspline, vol: +modeled.volume.toFixed(3), spans: modeled.sortedSpans.map((v) => +v.toFixed(3)) },
      volErrPct: +volErrPct.toFixed(4),
    });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    expect(modeled.plane).toBe(truth.plane);
    expect(modeled.cyl).toBe(truth.cyl);
    expect(modeled.cone).toBe(truth.cone);
    expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
    expect(modeled.sphere).toBe(truth.sphere);
    expect(modeled.bspline).toBe(truth.bspline);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 240000);
});
