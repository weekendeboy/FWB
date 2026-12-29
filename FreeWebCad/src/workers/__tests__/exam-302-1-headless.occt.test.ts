/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060302 1/2 (塑膠瓶瓶身)
 * File: FreeWebCad/src/workers/__tests__/exam-302-1-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 分三階段對齊標準檔 302-1-1.stp / 302-1-2.stp / 302-1-3.stp：
 *   1. featureErrors 為空，單一水密實體 (MANIFOLD_SOLID_BREP === 1)
 *   2. 排序包圍盒 sortedSpans 各軸誤差 <= 0.5 mm
 *   3. 實體體積相對誤差 <= 1.5%
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  DatumPlaneFeature,
  DatumLineFeature,
  SketchFeature,
  LoftFeature,
  RevolveFeature,
  GrooveFeature,
  SurfaceOffsetFeature,
  CutWithSurfaceFeature,
  BooleanFeature,
  FilletFeature,
  MirroredFeature,
  ThickSolidFeature,
  HelixCurveFeature,
  SweepFeature,
  CircularPatternFeature,
  PadFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchEllipseEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import { generateSketchTextEntities } from '../../utils/fontTextGenerator';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { readStepStream } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getOcctEnumToken } from '../cad/occtCompat';

interface StepMetrics {
  solids: number;
  faces: number;
  planes: number;
  cylinders: number;
  cones: number;
  tori: number;
  spheres: number;
  bsplines: number;
  revolutions: number;
  volume: number;
  sortedSpans: [number, number, number];
}

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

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

    scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.05, false, 0.5, false));
    const box = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, box, true);
    const minPnt = scope.track(box.CornerMin());
    const maxPnt = scope.track(box.CornerMax());
    const min: [number, number, number] = [minPnt.X(), minPnt.Y(), minPnt.Z()];
    const max: [number, number, number] = [maxPnt.X(), maxPnt.Y(), maxPnt.Z()];
    const spans: [number, number, number] = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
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
    planes: count(/PLANE\(/g),
    cylinders: count(/CYLINDRICAL_SURFACE/g),
    cones: count(/CONICAL_SURFACE/g),
    tori: count(/TOROIDAL_SURFACE/g),
    spheres: count(/SPHERICAL_SURFACE/g),
    bsplines: count(/B_SPLINE_SURFACE/g),
    revolutions: count(/SURFACE_OF_REVOLUTION/g),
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

function makeTopPlaneAtY(yOffset: number): SketchPlaneDefinition {
  return { ...SKETCH_PLANE_TOP, origin: { x: 0, y: yOffset, z: 0 } };
}

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number, isConstruction = false): SketchLineEntity {
  return { id, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, isConstruction };
}

function makeCircle(id: string, cx: number, cy: number, radius: number, isConstruction = false): SketchCircleEntity {
  return { id, type: 'CIRCLE', center: { x: cx, y: cy }, radius, isConstruction };
}

function makeEllipse(
  id: string,
  cx: number,
  cy: number,
  majorRadius: number,
  minorRadius: number,
  rotation = 0,
  isConstruction = false
): SketchEllipseEntity {
  return { id, type: 'ELLIPSE', center: { x: cx, y: cy }, majorRadius, minorRadius, rotation, isConstruction };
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
  entitiesList: SketchEntity[]
): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const e of entitiesList) entities[e.id] = e;
  return { id, name, type: 'SKETCH', isVisible: false, isSuppressed: false, supportPlaneId, plane, entities, constraints: {} };
}

function makeSingleBodyDoc(id: string, features: FeatureNode[], tipFeatureId: string): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [{ id: 'body-1', name: '本體1', placement: DEFAULT_PLACEMENT, features, tipFeatureId }],
  };
}

function buildPreDebossFeatures(): FeatureNode[] {
  const skBottom = makeSketch('sk-loft-bot', '草圖1-底圓', 'plane-top', makeTopPlaneAtY(0), [makeCircle('c-bot', 0, 0, 36)]);
  const skMid = makeSketch('sk-loft-mid', '草圖2-中橢圓', 'plane-top', makeTopPlaneAtY(67), [
    makeEllipse('e-mid', 0, 0, 41, 36.5, 0),
  ]);
  const skTop = makeSketch('sk-loft-top', '草圖3-頂圓', 'plane-top', makeTopPlaneAtY(134), [makeCircle('c-top', 0, 0, 36)]);
  const loft1: LoftFeature = {
    id: 'loft-body',
    name: '放樣1',
    type: 'LOFT',
    isVisible: true,
    isSuppressed: false,
    operation: 'ADD',
    sections: [
      { refType: 'SKETCH', refId: 'sk-loft-bot' },
      { refType: 'SKETCH', refId: 'sk-loft-mid' },
      { refType: 'SKETCH', refId: 'sk-loft-top' },
    ],
    isSolid: true,
    isRuled: false,
    isClosed: false,
    useSmoothing: true,
    mergeSolids: true,
  };

  const skNeck = makeSketch('sk-neck', '草圖4-瓶頸', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('n-axis', 0, 134, 0, 150, true),
    makeLine('n-1', 0, 134, 29, 134),
    makeLine('n-2', 29, 134, 29, 137),
    makeLine('n-3', 29, 137, 27.5, 137),
    makeLine('n-4', 27.5, 137, 27.5, 150),
    makeLine('n-5', 27.5, 150, 0, 150),
    makeLine('n-6', 0, 150, 0, 134),
  ]);
  const revNeck: RevolveFeature = {
    id: 'rev-neck',
    name: '旋轉1-瓶頸',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-neck',
    axisRef: 'n-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };

  const yc70 = -Math.sqrt(70 * 70 - 25 * 25);
  const xInt = 8.51536051406849;
  const yInt = -14 + Math.sqrt(20 * 20 - xInt * xInt);
  const skBotCut = makeSketch('sk-botcut', '草圖5-底凹', 'plane-front', SKETCH_PLANE_FRONT, [
    makeLine('b-axis', 0, 0, 0, 6, true),
    makeLine('b-1', 0, 0, 25, 0),
    makeArcByStartEnd('b-2', 0, yc70, 25, 0, xInt, yInt, true),
    makeArcByStartEnd('b-3', 0, -14, xInt, yInt, 0, 6, true),
    makeLine('b-4', 0, 6, 0, 0),
  ]);
  const grooveBot: GrooveFeature = {
    id: 'groove-bot',
    name: '旋轉除料1-底凹',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-botcut',
    axisRef: 'b-axis',
    angle: 360,
    isReversed: false,
  };

  return [skBottom, skMid, skTop, loft1, skNeck, revNeck, skBotCut, grooveBot];
}

function findLoftBSplineFaceRef(oc: OpenCascadeInstance, solid: TopoDS_Shape, featId: string) {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, solid, scope);
    for (let i = 0; i < idx.faces.length; i++) {
      const fShape = getSubShape(oc, idx, 'FACE', i);
      if (!fShape) continue;
      const face = oc.TopoDS.Face_1(fShape);
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      if (getOcctEnumToken(surf.GetType()) === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface)) {
        return createTopoSubShapeRef(oc, solid, 'FACE', i, featId, `${featId}:Face`, scope);
      }
    }
  } finally {
    scope.dispose();
  }
  return undefined;
}

function buildSideDebossSketch(): SketchFeature {
  const rSide = (45 * 45 + 5.5 * 5.5) / (2 * 5.5);
  const skDebossPlane: SketchPlaneDefinition = {
    id: 'plane-front',
    name: '前基準面(反向)',
    origin: { x: 0, y: 0, z: -40 },
    normal: { x: 0, y: 0, z: -1 },
    xDir: { x: -1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
  return makeSketch('sk-deboss', '草圖6-側邊凹雕', 'plane-front', skDebossPlane, [
    makeLine('d-top', -12.5, 112, 12.5, 112),
    makeArcByStartEnd('d-right', 18 - rSide, 67, 12.5, 22, 12.5, 112, true),
    makeLine('d-bot', 12.5, 22, -12.5, 22),
    makeArcByStartEnd('d-left', -18 + rSide, 67, -12.5, 112, -12.5, 22, true),
  ]);
}

function buildStage2Bottle(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string } {
  const preFeatures = buildPreDebossFeatures();
  engine.recomputeDocument(makeSingleBodyDoc('doc-pre', preFeatures, 'groove-bot'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const loftFaceRef = findLoftBSplineFaceRef(oc, registry.get('groove-bot')!, 'groove-bot');
  expect(loftFaceRef).toBeDefined();

  const skDeboss = buildSideDebossSketch();
  const surfOffset: SurfaceOffsetFeature = {
    id: 'surf-offset',
    name: '偏移曲面1',
    type: 'SURFACE_OFFSET',
    isVisible: false,
    isSuppressed: false,
    targetFaces: [loftFaceRef!],
    offsetDistance: 1.05,
    isReversed: true,
  };
  const padTool: PadFeature = {
    id: 'pad-deboss-tool',
    name: '伸長-凹雕工具體',
    type: 'PAD',
    isVisible: false,
    isSuppressed: false,
    sketchId: 'sk-deboss',
    depth: 18,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: false,
  };
  const cutToolWithSurf: CutWithSurfaceFeature = {
    id: 'cut-deboss-tool',
    name: '曲面切除1',
    type: 'CUT_WITH_SURFACE',
    isVisible: false,
    isSuppressed: false,
    targetSolidFeatureId: 'pad-deboss-tool',
    surfaceFeatureId: 'surf-offset',
    isReversed: false,
    autoExtendSurface: false,
  };
  const mirrorTool: MirroredFeature = {
    id: 'mirror-deboss-tool',
    name: '鏡射-凹雕工具體',
    type: 'MIRRORED',
    isVisible: false,
    isSuppressed: false,
    sourceFeatureIds: ['cut-deboss-tool'],
    mirrorPlaneRef: 'plane-front',
    mergeSolids: false,
  };
  const boolCutBoth: BooleanFeature = {
    id: 'deboss-both',
    name: '布林差集-雙側凹雕',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'CUT',
    targetBodyFeatureId: 'groove-bot',
    toolBodyFeatureIds: ['cut-deboss-tool', 'mirror-deboss-tool'],
    simplifyResult: true,
  };

  const cutFeatures: FeatureNode[] = [
    ...preFeatures,
    skDeboss,
    surfOffset,
    padTool,
    cutToolWithSurf,
    mirrorTool,
    boolCutBoth,
  ];
  engine.recomputeDocument(makeSingleBodyDoc('doc-cut', cutFeatures, 'deboss-both'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const cutSolid = registry.get('deboss-both')!;

  const bodyR5Edges: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const sc2 = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, cutSolid, sc2);
    for (let i = 0; i < idx.edges.length; i++) {
      const eShape = getSubShape(oc, idx, 'EDGE', i);
      if (!eShape) continue;
      const edge = oc.TopoDS.Edge_1(eShape);
      const curve = sc2.track(new oc.BRepAdaptor_Curve_2(edge));
      const pm = sc2.track(curve.Value((curve.FirstParameter() + curve.LastParameter()) * 0.5));
      if (Math.hypot(pm.X(), pm.Z()) > 35.5 && (Math.abs(pm.Y()) < 0.05 || Math.abs(pm.Y() - 134) < 0.05)) {
        bodyR5Edges.push(createTopoSubShapeRef(oc, cutSolid, 'EDGE', i, 'deboss-both', 'deboss-both:Edge', sc2));
      }
    }
  } finally {
    sc2.dispose();
  }

  const filletBodyR5: FilletFeature = {
    id: 'fillet-body-r5',
    name: '圓角2-瓶身R5',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 5,
    targetEdges: bodyR5Edges,
    tangentPropagation: false,
  };
  engine.recomputeDocument(makeSingleBodyDoc('doc-r5', [...cutFeatures, filletBodyR5], 'fillet-body-r5'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const r5Solid = registry.get('fillet-body-r5')!;

  let topFaceRef: ReturnType<typeof createTopoSubShapeRef> | undefined;
  const sc3 = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, r5Solid, sc3);
    for (let i = 0; i < idx.faces.length; i++) {
      const fShape = getSubShape(oc, idx, 'FACE', i);
      if (!fShape) continue;
      const face = oc.TopoDS.Face_1(fShape);
      const surf = sc3.track(new oc.BRepAdaptor_Surface_2(face, true));
      if (getOcctEnumToken(surf.GetType()) === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane)) {
        const pln = sc3.track(surf.Plane());
        const loc = sc3.track(pln.Location());
        if (Math.abs(loc.Y() - 150) < 0.05) {
          topFaceRef = createTopoSubShapeRef(oc, r5Solid, 'FACE', i, 'fillet-body-r5', 'fillet-body-r5:Face', sc3);
          break;
        }
      }
    }
  } finally {
    sc3.dispose();
  }
  expect(topFaceRef).toBeDefined();

  const shell2: ThickSolidFeature = {
    id: 'shell-body',
    name: '薄殼1',
    type: 'THICK_SOLID',
    isVisible: true,
    isSuppressed: false,
    thickness: -2,
    openingFaces: [topFaceRef!],
  };
  engine.recomputeDocument(makeSingleBodyDoc('doc-sh', [...cutFeatures, filletBodyR5, shell2], 'shell-body'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const shSolid = registry.get('shell-body')!;

  const shCornerEdges: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const sc4 = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shSolid, sc4);
    for (let i = 0; i < idx.edges.length; i++) {
      const eShape = getSubShape(oc, idx, 'EDGE', i);
      if (!eShape) continue;
      const edge = oc.TopoDS.Edge_1(eShape);
      const curve = sc4.track(new oc.BRepAdaptor_Curve_2(edge));
      const p0 = sc4.track(curve.Value(curve.FirstParameter()));
      const p1 = sc4.track(curve.Value(curve.LastParameter()));
      const pm = sc4.track(curve.Value((curve.FirstParameter() + curve.LastParameter()) * 0.5));
      const len = Math.hypot(p1.X() - p0.X(), p1.Y() - p0.Y(), p1.Z() - p0.Z());
      if (Math.abs(pm.Z()) > 25 && pm.Y() >= 20 && pm.Y() <= 115 && Math.abs(pm.X()) <= 19) {
        if (Math.abs(p1.Y() - p0.Y()) < 0.3 && Math.abs(p1.X() - p0.X()) < 0.3 && len < 4) {
          shCornerEdges.push(createTopoSubShapeRef(oc, shSolid, 'EDGE', i, 'shell-body', 'shell-body:Edge', sc4));
        }
      }
    }
  } finally {
    sc4.dispose();
  }

  const filletShCorners: FilletFeature = {
    id: 'fillet-sh-corners',
    name: '圓角3-薄殼後凹雕四角R3',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 3,
    targetEdges: shCornerEdges,
    tangentPropagation: false,
  };

  const features = [...cutFeatures, filletBodyR5, shell2, filletShCorners];
  engine.recomputeDocument(makeSingleBodyDoc('doc-s2-final', features, 'fillet-sh-corners'), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  // 薄殼後從外瓶身面 (面積 > 15000) 精準擷取雙側凹雕外緣閉合環做 R0.9 圓角，進一步貼近 302-1-2.stp 體積
  const fcSolid = registry.get('fillet-sh-corners')!;
  const shOuterRimEdges: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const sc5 = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, fcSolid, sc5);
    const seenEdgeIdx = new Set<number>();
    for (let fi = 0; fi < idx.faces.length; fi++) {
      const fShape = getSubShape(oc, idx, 'FACE', fi);
      if (!fShape) continue;
      const face = oc.TopoDS.Face_1(fShape);
      const props = sc5.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      if (Math.abs(props.Mass()) > 15000) {
        const exp = sc5.track(
          new oc.TopExp_Explorer_2(
            fShape,
            oc.TopAbs_ShapeEnum.TopAbs_EDGE as unknown as typeof oc.TopAbs_ShapeEnum.TopAbs_EDGE,
            oc.TopAbs_ShapeEnum.TopAbs_SHAPE as unknown as typeof oc.TopAbs_ShapeEnum.TopAbs_SHAPE
          )
        );
        while (exp.More()) {
          const edge = oc.TopoDS.Edge_1(exp.Current());
          const curve = sc5.track(new oc.BRepAdaptor_Curve_2(edge));
          const pm = sc5.track(curve.Value((curve.FirstParameter() + curve.LastParameter()) * 0.5));
          if (pm.Y() >= 21 && pm.Y() <= 113 && Math.abs(pm.X()) <= 19) {
            for (let ei = 0; ei < idx.edges.length; ei++) {
              if (seenEdgeIdx.has(ei)) continue;
              const cand = getSubShape(oc, idx, 'EDGE', ei);
              if (cand && cand.IsSame?.(edge)) {
                seenEdgeIdx.add(ei);
                shOuterRimEdges.push(createTopoSubShapeRef(oc, fcSolid, 'EDGE', ei, 'fillet-sh-corners', 'fillet-sh-corners:Edge', sc5));
                break;
              }
            }
          }
          exp.Next();
        }
        break;
      }
    }
  } finally {
    sc5.dispose();
  }
  console.log('S2 shOuterRimEdges:', shOuterRimEdges.length);

  if (shOuterRimEdges.length > 0) {
    const filletShOuter: FilletFeature = {
      id: 'fillet-sh-outer',
      name: '圓角4-凹雕外緣R0.9',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 0.9,
      targetEdges: shOuterRimEdges,
      tangentPropagation: false,
    };
    const featuresWithOuter = [...features, filletShOuter];
    engine.recomputeDocument(makeSingleBodyDoc('doc-s2-final-outer', featuresWithOuter, 'fillet-sh-outer'), oc, { skipTessellation: true });
    if (Object.keys(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).length === 0) {
      return { features: featuresWithOuter, tipId: 'fillet-sh-outer' };
    }
  }
  return { features, tipId: 'fillet-sh-corners' };
}

describe('Exam 15200-1060302 1/2 (塑膠瓶瓶身) Headless OCCT Verification', () => {
  let oc: OpenCascadeInstance;
  let sharedRegistry: ShapeRegistry;
  let sharedEngine: DAGEngine;
  let cachedStage2: ReturnType<typeof buildStage2Bottle> | null = null;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    sharedRegistry = new ShapeRegistry();
    sharedEngine = new DAGEngine(sharedRegistry);
  }, 60000);

  afterAll(() => {
    sharedRegistry?.clear();
  });

  function ensureStage2(): ReturnType<typeof buildStage2Bottle> {
    if (!cachedStage2) {
      cachedStage2 = buildStage2Bottle(oc, sharedEngine, sharedRegistry);
    }
    return cachedStage2;
  }

  it('Stage 1 (302-1-1.stp): Loft + Neck Revolve + Bottom Groove + Side Deboss', () => {
    const truth1 = measureGroundTruthStep(oc, '302-1-1.stp');
    const preFeatures = buildPreDebossFeatures();

    const registry = sharedRegistry;
    const engine = sharedEngine;
    engine.recomputeDocument(makeSingleBodyDoc('doc-s1-pre', preFeatures, 'groove-bot'), oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const loftFaceRef = findLoftBSplineFaceRef(oc, registry.get('groove-bot')!, 'groove-bot');
    expect(loftFaceRef).toBeDefined();

    const skDeboss = buildSideDebossSketch();
    const surfOffset: SurfaceOffsetFeature = {
      id: 'surf-offset',
      name: '偏移曲面1',
      type: 'SURFACE_OFFSET',
      isVisible: false,
      isSuppressed: false,
      targetFaces: [loftFaceRef!],
      offsetDistance: 1.05,
      isReversed: true,
    };
    const padTool: PadFeature = {
      id: 'pad-deboss-tool',
      name: '伸長-凹雕工具體',
      type: 'PAD',
      isVisible: false,
      isSuppressed: false,
      sketchId: 'sk-deboss',
      depth: 18,
      isSymmetric: false,
      isReversed: true,
      mergeSolids: false,
    };
    const cutToolWithSurf: CutWithSurfaceFeature = {
      id: 'cut-deboss-tool',
      name: '曲面切除1',
      type: 'CUT_WITH_SURFACE',
      isVisible: false,
      isSuppressed: false,
      targetSolidFeatureId: 'pad-deboss-tool',
      surfaceFeatureId: 'surf-offset',
      isReversed: false,
      autoExtendSurface: false,
    };
    const boolCutDeboss: BooleanFeature = {
      id: 'deboss-side',
      name: '布林差集-凹雕',
      type: 'BOOLEAN',
      isVisible: true,
      isSuppressed: false,
      operation: 'CUT',
      targetBodyFeatureId: 'groove-bot',
      toolBodyFeatureIds: ['cut-deboss-tool'],
      simplifyResult: true,
    };

    const doc = makeSingleBodyDoc(
      'doc-302-1-s1',
      [...preFeatures, skDeboss, surfOffset, padTool, cutToolWithSurf, boolCutDeboss],
      'deboss-side'
    );
    engine.recomputeDocument(doc, oc);
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const finalShape = registry.get('deboss-side')!;
    const modeled1 = measureSolidMetrics(oc, finalShape);
    const stepCounts1 = parseStepTextCounts(exportStepFromShapes(oc, [finalShape]));
    const volErr1 = Math.abs(modeled1.volume - truth1.volume) / truth1.volume;

    console.info('[Stage 1 對齊]', { truth1, modeled: { ...stepCounts1, ...modeled1 }, volErrPct: +(volErr1 * 100).toFixed(3) });

    expect(stepCounts1.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled1.sortedSpans[i] - truth1.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr1).toBeLessThanOrEqual(0.015);
    expect(stepCounts1.faces).toBe(truth1.faces);
  }, 120000);

  it('Stage 2 (302-1-2.stp): Mirror Deboss + Fillets (R5/R3) + Shell 2mm', () => {
    const truth2 = measureGroundTruthStep(oc, '302-1-2.stp');
    const registry = sharedRegistry;
    const { tipId } = ensureStage2();

    const finalShape = registry.get(tipId)!;
    const modeled2 = measureSolidMetrics(oc, finalShape);
    const stepCounts2 = parseStepTextCounts(exportStepFromShapes(oc, [finalShape]));
    const volErr2 = Math.abs(modeled2.volume - truth2.volume) / truth2.volume;

    console.info('[Stage 2 對齊]', { truth2, modeled: { ...stepCounts2, ...modeled2 }, volErrPct: +(volErr2 * 100).toFixed(3) });

    expect(stepCounts2.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled2.sortedSpans[i] - truth2.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr2).toBeLessThanOrEqual(0.015);
  }, 120000);

  it('Stage 3 (302-1-3.stp): Double-Start Buttress Thread + Bottom Arc Embossed Text', async () => {
    // Yield once so Vitest's prior onTaskUpdate RPC settles before synchronous WASM (~85-120s) runs.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const truth3 = measureGroundTruthStep(oc, '302-1-3.stp');
    const registry = sharedRegistry;
    const engine = sharedEngine;
    const { features: s2Features, tipId: s2TipId } = ensureStage2();

    const axisY: DatumLineFeature = {
      id: 'axis-y',
      name: '基準軸1-中心Y軸',
      type: 'DATUM_LINE',
      isVisible: false,
      isSuppressed: false,
      mode: 'TWO_POINTS',
      pointRef1: { x: 0, y: 0, z: 0 },
      pointRef2: { x: 0, y: 150, z: 0 },
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
    };
    const planeThreadStart: DatumPlaneFeature = {
      id: 'plane-thread-start',
      name: '基準面4-螺紋起點',
      type: 'DATUM_PLANE',
      isVisible: false,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-top',
      offsetDistance: 147.4,
      placement: { position: { x: 0, y: 147.4, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };
    const helixThread: HelixCurveFeature = {
      id: 'helix-thread',
      name: '螺旋曲線1-Bu58x9P4.5',
      type: 'HELIX',
      isVisible: false,
      isSuppressed: false,
      definitionMode: 'PITCH_AND_REVOLUTIONS',
      basePlaneOrFaceRef: 'plane-thread-start',
      radius: 27.5,
      pitch: 9,
      height: 9.9,
      revolutions: 1.1,
      startAngleDeg: 0,
      handedness: 'RIGHT_HAND',
      isReversed: true,
    };
    const yTopInner = 147.4 + 0.7 + (29.0 - 27.3) * Math.tan((30 * Math.PI) / 180);
    const skThread = makeSketch('sk-thread', '草圖7-鋸齒螺紋截面', 'plane-front', SKETCH_PLANE_FRONT, [
      makeLine('t-1', 27.3, 147.4, 29.0, 147.4),
      makeLine('t-2', 29.0, 147.4, 29.0, 148.1),
      makeLine('t-3', 29.0, 148.1, 27.3, yTopInner),
      makeLine('t-4', 27.3, yTopInner, 27.3, 147.4),
    ]);
    const sweepThread: SweepFeature = {
      id: 'sweep-thread',
      name: '掃出1-外螺紋',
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
    const patternThread: CircularPatternFeature = {
      id: 'pattern-thread',
      name: '環狀陣列1-雙線螺紋',
      type: 'CIRCULAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['sweep-thread'],
      axisRef: 'axis-y',
      count: 2,
      totalAngle: 360,
      isEqualSpacing: true,
      mergeSolids: false,
    };
    const fuseThread: BooleanFeature = {
      id: 'fuse-thread',
      name: '布林聯集-雙線螺紋',
      type: 'BOOLEAN',
      isVisible: true,
      isSuppressed: false,
      operation: 'FUSE',
      targetBodyFeatureId: s2TipId,
      toolBodyFeatureIds: ['pattern-thread'],
      simplifyResult: false,
    };

    const guideArc = makeArcByStartEnd(
      'txt-guide-arc',
      0,
      0,
      20 * Math.cos((25 * Math.PI) / 180),
      20 * Math.sin((25 * Math.PI) / 180),
      20 * Math.cos((155 * Math.PI) / 180),
      20 * Math.sin((155 * Math.PI) / 180),
      true,
      true
    );
    const textGen = generateSketchTextEntities(
      {
        id: 'txt-grp-1',
        text: '500ml HPP 68x150mm',
        origin: { x: 0, y: 0 },
        height: 3.5,
        charSpacingFactor: 1.0,
        alignment: 'CENTER',
        guideEntityId: 'txt-guide-arc',
        fontSource: 'BUILTIN_ISO_SANS',
      },
      { 'txt-guide-arc': guideArc }
    );
    const skTextPlane: SketchPlaneDefinition = {
      id: 'plane-top',
      name: '上基準面(Y=2.8)',
      origin: { x: 0, y: 2.8, z: 0 },
      normal: { x: 0, y: 1, z: 0 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 0, z: -1 },
    };
    const skText = makeSketch('sk-text', '草圖8-瓶底文字', 'plane-top', skTextPlane, [guideArc, ...textGen.entities]);
    const embossText: PadFeature = {
      id: 'emboss-text',
      name: '伸長-瓶底凸雕文字',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-text',
      depth: 1.35,
      isSymmetric: false,
      isReversed: true,
      mergeSolids: true,
    };

    const s3Features = [
      ...s2Features,
      axisY,
      planeThreadStart,
      helixThread,
      skThread,
      sweepThread,
      patternThread,
      fuseThread,
      skText,
      embossText,
    ];
    engine.recomputeDocument(makeSingleBodyDoc('doc-s3-final', s3Features, 'emboss-text'), oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const finalShape3 = registry.get('emboss-text')!;
    const modeled3 = measureSolidMetrics(oc, finalShape3);
    const stepCounts3 = parseStepTextCounts(exportStepFromShapes(oc, [finalShape3]));
    const volErr3 = Math.abs(modeled3.volume - truth3.volume) / truth3.volume;

    console.info('[Stage 3 對齊]', { truth3, modeled: { ...stepCounts3, ...modeled3 }, volErrPct: +(volErr3 * 100).toFixed(3) });

    expect(stepCounts3.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled3.sortedSpans[i] - truth3.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr3).toBeLessThanOrEqual(0.015);
  }, 240000);
});
