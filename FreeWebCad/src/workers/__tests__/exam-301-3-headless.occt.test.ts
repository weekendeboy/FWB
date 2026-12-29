/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060301 3/3 (蓮蓬頭柄)
 * File: FreeWebCad/src/workers/__tests__/exam-301-3-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 與標準檔 301-3-1.stp / 301-3-2.stp / 301-3-3.stp 比對：
 *   1. featureErrors 為空，單一水密實體 (MANIFOLD_SOLID_BREP === 1)
 *   2. 排序包圍盒 sortedSpans 各軸誤差 <= 0.5 mm
 *   3. 實體體積相對誤差 <= 1.5%
 *   4. 總面數與各類曲面分類一致，無 0 厚度殘留薄膜
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  SketchFeature,
  LoftFeature,
  PocketFeature,
  RevolveFeature,
  GrooveFeature,
  SweepFeature,
  FilletFeature,
  ChamferFeature,
  SurfaceOffsetFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchEllipseEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { readStepStream } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getFaceTriangulation, createProgressRange, getOcctEnumToken } from '../cad/occtCompat';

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
} {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = props.Mass();

    const mesh = scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.1, false, 0.2, false)) as unknown as {
      Perform?: (p: unknown) => void;
    };
    mesh.Perform?.(createProgressRange(oc, scope));

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const exp = scope.track(
      new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (exp.More()) {
      const face = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
      const loc = scope.track(new oc.TopLoc_Location_1());
      const triHandle = scope.track(getFaceTriangulation(oc, face, loc));
      if (!triHandle.IsNull()) {
        const tri = triHandle.get();
        const trsf = scope.track(loc.Transformation());
        const nbNodes = tri.NbNodes();
        for (let i = 1; i <= nbNodes; i++) {
          const rawNode = scope.track(tri.Node(i));
          const p = scope.track(rawNode.Transformed(trsf));
          if (p.X() < minX) minX = p.X();
          if (p.Y() < minY) minY = p.Y();
          if (p.Z() < minZ) minZ = p.Z();
          if (p.X() > maxX) maxX = p.X();
          if (p.Y() > maxY) maxY = p.Y();
          if (p.Z() > maxZ) maxZ = p.Z();
        }
      }
      exp.Next();
    }
    const spans: [number, number, number] = [maxX - minX, maxY - minY, maxZ - minZ];
    spans.sort((a, b) => b - a);
    return { volume, sortedSpans: spans };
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
    planes: count(/PLANE\(/g),
    cylinders: count(/CYLINDRICAL_SURFACE/g),
    cones: count(/CONICAL_SURFACE/g),
    tori: count(/TOROIDAL_SURFACE/g),
    bsplines: count(/B_SPLINE_SURFACE_WITH_KNOTS/g),
    revolutions: count(/SURFACE_OF_REVOLUTION/g),
  };
}

function measureGroundTruthStep(oc: OpenCascadeInstance, filename: string): StepMetrics {
  const fullPath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const bytes = new Uint8Array(fs.readFileSync(fullPath));
  const counts = parseStepTextCounts(bytes);
  const scope = new OCCTScope();
  try {
    const shape = scope.track(readStepStream(oc, bytes));
    const { volume, sortedSpans } = measureSolidMetrics(oc, shape);
    return { ...counts, volume, sortedSpans };
  } finally {
    scope.dispose();
  }
}

function makeSketch(
  id: string,
  name: string,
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
    supportPlaneId: plane.id,
    plane,
    entities,
    constraints: {},
  };
}

function buildDoc(features: FeatureNode[]): DocumentTree {
  return {
    id: 'doc-301-3',
    name: 'exam-301-3',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'ShowerHead',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: features.length > 0 ? features[features.length - 1].id : null,
        features,
      },
    ],
  };
}

function buildStage1Features(): {
  features: FeatureNode[];
  plane4: SketchPlaneDefinition;
  deg: number;
} {
  const deg = Math.PI / 180;
  // Section 1: Bottom horizontal plane at y = -115, center (45, -115, 0), Ø30 circle (R15)
  const plane1: SketchPlaneDefinition = {
    id: 'plane-sec1',
    name: 'BottomPlane',
    origin: { x: 45, y: -115, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const sk1 = makeSketch('sk-sec1', 'Sec1_Bottom30', plane1, [
    {
      id: 'c1',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 15,
    } satisfies SketchCircleEntity,
  ]);

  // Section 2: 5 deg plane on R785 centerline centered at (-740, -115, 0), 36x30 ellipse
  const a5 = 5 * deg;
  const p5 = { x: -740 + 785 * Math.cos(a5), y: -115 + 785 * Math.sin(a5), z: 0 };
  const plane2: SketchPlaneDefinition = {
    id: 'plane-sec2',
    name: 'Plane5Deg',
    origin: p5,
    normal: { x: -Math.sin(a5), y: Math.cos(a5), z: 0 },
    xDir: { x: Math.cos(a5), y: Math.sin(a5), z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const sk2 = makeSketch('sk-sec2', 'Sec2_5Deg_36x30', plane2, [
    {
      id: 'e2',
      type: 'ELLIPSE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      majorRadius: 18,
      minorRadius: 15,
      rotation: Math.PI / 2,
    } satisfies SketchEllipseEntity,
  ]);

  // Section 3: Exact 9 deg plane on R785 centerline, Ø30 circle (R15)
  const a9 = 9 * deg;
  const p9 = { x: -740 + 785 * Math.cos(a9), y: -115 + 785 * Math.sin(a9), z: 0 };
  const plane3: SketchPlaneDefinition = {
    id: 'plane-sec3',
    name: 'Plane9Deg',
    origin: p9,
    normal: { x: -Math.sin(a9), y: Math.cos(a9), z: 0 },
    xDir: { x: Math.cos(a9), y: Math.sin(a9), z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const sk3 = makeSketch('sk-sec3', 'Sec3_9Deg', plane3, [
    {
      id: 'c3',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 15,
    } satisfies SketchCircleEntity,
  ]);

  // Section 4: 0 deg vertical transition plane at x = 0, center (0, 60, 0), Ø70 circle (R35, Y=[25, 95], |Z|=35)
  const planeVert0: SketchPlaneDefinition = {
    id: 'plane-sec-0deg',
    name: 'Plane0DegVert',
    origin: { x: 0, y: 60, z: 0 },
    normal: { x: -1, y: 0, z: 0 },
    xDir: { x: 0, y: 1, z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const skVert0 = makeSketch('sk-sec-0deg', 'Sec4_0DegVert70', planeVert0, [
    {
      id: 'c-vert0',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 35,
    } satisfies SketchCircleEntity,
  ]);

  // Section 5: 15 deg head face, center (-60*sin(15), 60*cos(15), 0), Ø70 circle (R35)
  const a15 = 15 * deg;
  const p15 = { x: -60 * Math.sin(a15), y: 60 * Math.cos(a15), z: 0 };
  const plane4: SketchPlaneDefinition = {
    id: 'plane-sec4',
    name: 'Plane15Deg',
    origin: p15,
    normal: { x: -Math.cos(a15), y: -Math.sin(a15), z: 0 },
    xDir: { x: -Math.sin(a15), y: Math.cos(a15), z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const sk4 = makeSketch('sk-sec4', 'Sec5_Head70', plane4, [
    {
      id: 'c4',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 35,
    } satisfies SketchCircleEntity,
  ]);

  const frontPlane: SketchPlaneDefinition = {
    id: 'plane-front',
    name: 'FrontPlane',
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };

  // Back guide curve (exact engineering drawing): R800 -> (R40.9322) tangent at (0, 95) -> R95 centered at (0,0) to 15 deg
  const rBackTrans = 48300 / 1180; // 40.932203... mm (PDF reference dimension R40.93)
  const cBackTrans = { x: 0, y: 95 - rBackTrans };
  const angBackTang = Math.atan2(cBackTrans.y - (-115), cBackTrans.x - (-740)); // ~12.869 deg (> 9 deg)
  const skGuideBack = makeSketch('sk-guide-back', 'GuideBack', frontPlane, [
    {
      id: 'arc-r800',
      type: 'ARC',
      isConstruction: false,
      center: { x: -740, y: -115 },
      radius: 800,
      startAngle: 0,
      endAngle: angBackTang,
    } satisfies SketchArcEntity,
    {
      id: 'arc-r4093',
      type: 'ARC',
      isConstruction: false,
      center: cBackTrans,
      radius: rBackTrans,
      startAngle: angBackTang,
      endAngle: Math.PI / 2,
    } satisfies SketchArcEntity,
    {
      id: 'arc-r95',
      type: 'ARC',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 95,
      startAngle: Math.PI / 2,
      endAngle: Math.PI / 2 + a15,
    } satisfies SketchArcEntity,
  ]);

  // Front guide curve (exact engineering drawing): R770 -> (R20.3968) tangent at (0, 25) -> R25 centered at (0,0) to 15 deg
  const rFrontTrans = 25700 / 1260; // 20.396825... mm (PDF reference dimension R20.44)
  const cFrontTrans = { x: 0, y: 25 - rFrontTrans };
  const angFrontTang = Math.atan2(cFrontTrans.y - (-115), cFrontTrans.x - (-740)); // ~9.181 deg (> 9 deg)
  const skGuideFront = makeSketch('sk-guide-front', 'GuideFront', frontPlane, [
    {
      id: 'arc-r770',
      type: 'ARC',
      isConstruction: false,
      center: { x: -740, y: -115 },
      radius: 770,
      startAngle: 0,
      endAngle: angFrontTang,
    } satisfies SketchArcEntity,
    {
      id: 'arc-r2040',
      type: 'ARC',
      isConstruction: false,
      center: cFrontTrans,
      radius: rFrontTrans,
      startAngle: angFrontTang,
      endAngle: Math.PI / 2,
    } satisfies SketchArcEntity,
    {
      id: 'arc-r25',
      type: 'ARC',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 25,
      startAngle: Math.PI / 2,
      endAngle: Math.PI / 2 + a15,
    } satisfies SketchArcEntity,
  ]);

  const loft: LoftFeature = {
    id: 'feat-loft',
    name: 'Loft1',
    type: 'LOFT',
    isVisible: true,
    isSuppressed: false,
    operation: 'ADD',
    sections: [
      { refType: 'SKETCH', refId: 'sk-sec1' },
      { refType: 'SKETCH', refId: 'sk-sec2' },
      { refType: 'SKETCH', refId: 'sk-sec3' },
      { refType: 'SKETCH', refId: 'sk-sec-0deg' },
      { refType: 'SKETCH', refId: 'sk-sec4' },
    ],
    isSolid: true,
    isRuled: false,
    isClosed: false,
    guideCurves: [
      { id: 'gc-back', refType: 'SKETCH', sketchId: 'sk-guide-back' },
      { id: 'gc-front', refType: 'SKETCH', sketchId: 'sk-guide-front' },
    ],
  };

  return {
    features: [skGuideBack, skGuideFront, sk1, sk2, sk3, skVert0, sk4, loft],
    plane4,
    deg,
  };
}

function findBsplineFaceIndices(oc: OpenCascadeInstance, shape: TopoDS_Shape): number[] {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    const out: number[] = [];
    const bsType = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface);
    for (let i = 0; i < idx.faceCount; i++) {
      const raw = getSubShape(oc, idx, 'FACE', i);
      if (!raw) continue;
      const face = scope.track(oc.TopoDS.Face_1(raw));
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      if (getOcctEnumToken(surf.GetType()) === bsType) {
        out.push(i);
      }
    }
    return out;
  } finally {
    scope.dispose();
  }
}

function buildStage2Features(
  oc: OpenCascadeInstance,
  sharedEngine?: DAGEngine,
  sharedRegistry?: ShapeRegistry
): { features: FeatureNode[]; plane4: SketchPlaneDefinition; deg: number } {
  const { features: s1Features, plane4, deg } = buildStage1Features();
  const a15 = 15 * deg;

  // 1. Cut Ø63 x 3 mm on 15 deg head face
  const skCut63 = makeSketch('sk-cut-63', 'Cut63Sketch', plane4, [
    {
      id: 'c-63',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 31.5,
    } satisfies SketchCircleEntity,
  ]);
  const pocket63: PocketFeature = {
    id: 'feat-pocket-63',
    name: 'Pocket63',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cut-63',
    depth: 3,
    isThroughAll: false,
    isReversed: true,
  };

  // Evaluate up to pocket63 to locate the outer B-Spline face for SURFACE_OFFSET
  const ownsReg2 = !sharedRegistry;
  const tmpReg = sharedRegistry ?? new ShapeRegistry();
  const tmpEng = sharedEngine ?? new DAGEngine(tmpReg);
  let outerFaceRef!: ReturnType<typeof createTopoSubShapeRef>;
  const refScope = new OCCTScope();
  try {
    tmpEng.recomputeDocument(buildDoc([...s1Features, skCut63, pocket63]), oc, { skipTessellation: true });
    const s = tmpReg.get('feat-pocket-63');
    if (!s) throw new Error('feat-pocket-63 missing');
    const idxs = findBsplineFaceIndices(oc, s);
    const targetIdx = idxs.length > 0 ? idxs[0] : 0;
    outerFaceRef = createTopoSubShapeRef(
      oc,
      s,
      'FACE',
      targetIdx,
      'feat-pocket-63',
      'feat-pocket-63:Outer',
      refScope
    );
  } finally {
    refScope.dispose();
    if (ownsReg2) tmpReg.clear();
  }

  // 2. Offset outer B-Spline surface inward by 5 mm
  const surfOffset: SurfaceOffsetFeature = {
    id: 'feat-offset-5',
    name: 'OffsetSurface5',
    type: 'SURFACE_OFFSET',
    isVisible: false,
    isSuppressed: false,
    targetFaces: [outerFaceRef],
    offsetDistance: 5,
    isReversed: true,
  };

  // 3. Cut Ø58 from the Ø63 step face (3 mm inward from plane4) up to OffsetSurface5
  const planeStep63: SketchPlaneDefinition = {
    ...plane4,
    id: 'plane-step-63',
    name: 'PlaneStep63',
    origin: {
      x: plane4.origin.x + 3 * Math.cos(a15),
      y: plane4.origin.y + 3 * Math.sin(a15),
      z: 0,
    },
  };
  const skCut58 = makeSketch('sk-cut-58', 'Cut58Sketch', planeStep63, [
    {
      id: 'c-58',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 29,
    } satisfies SketchCircleEntity,
  ]);
  const pocket58: PocketFeature = {
    id: 'feat-pocket-58',
    name: 'Pocket58',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cut-58',
    depth: 65,
    isThroughAll: false,
    isReversed: true,
    endCondition: 'UP_TO_SURFACE',
    targetSurfaceFeatureId: 'feat-offset-5',
    autoExtendSurface: true,
  };

  return {
    features: [...s1Features, skCut63, pocket63, surfOffset, skCut58, pocket58],
    plane4,
    deg,
  };
}

function buildStage3Features(
  oc: OpenCascadeInstance,
  sharedEngine?: DAGEngine,
  sharedRegistry?: ShapeRegistry,
  precomputedStage2?: ReturnType<typeof buildStage2Features>
): { features: FeatureNode[] } {
  const { features: s2Features, plane4, deg } =
    precomputedStage2 ?? buildStage2Features(oc, sharedEngine, sharedRegistry);
  const a15 = 15 * deg;
  const u15 = { x: Math.cos(a15), y: Math.sin(a15) };
  const v15 = { x: -Math.sin(a15), y: Math.cos(a15) };
  const p15 = { x: plane4.origin.x, y: plane4.origin.y };

  const frontPlane: SketchPlaneDefinition = {
    id: 'plane-front',
    name: 'FrontPlane',
    origin: { x: 0, y: 0, z: 0 },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };

  const pt15 = (d: number, r: number) => ({
    x: p15.x + d * u15.x + r * v15.x,
    y: p15.y + d * u15.y + r * v15.y,
  });

  // 1. Center Boss (REVOLVE): from d=6 (r=6, Ø12) to d=50.8 (centered inside 5mm back wall:
  //    ground truth 301-3-2.stp inner wall reaches d=49.924, 301-3-1.stp outer wall starts at d=51.723 at r=8.1)
  const dBossBack = 50.8;
  const rBack = 6 + (dBossBack - 6) * Math.tan(0.04550045);
  const skBoss = makeSketch('sk-boss', 'BossSketch', frontPlane, [
    { id: 'b-axis', type: 'LINE', isConstruction: true, start: pt15(0, 0), end: pt15(58, 0) } satisfies SketchLineEntity,
    { id: 'b-l1', type: 'LINE', isConstruction: false, start: pt15(6, 0), end: pt15(6, 6) } satisfies SketchLineEntity,
    { id: 'b-l2', type: 'LINE', isConstruction: false, start: pt15(6, 6), end: pt15(dBossBack, rBack) } satisfies SketchLineEntity,
    { id: 'b-l3', type: 'LINE', isConstruction: false, start: pt15(dBossBack, rBack), end: pt15(dBossBack, 0) } satisfies SketchLineEntity,
    { id: 'b-l4', type: 'LINE', isConstruction: false, start: pt15(dBossBack, 0), end: pt15(6, 0) } satisfies SketchLineEntity,
  ]);
  const revBoss: RevolveFeature = {
    id: 'feat-rev-boss',
    name: 'RevolveBoss',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-boss',
    axisRef: 'b-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };

  // 2. Ø3 Drill Hole with 118° tip (GROOVE): 41 mm deep from boss face (d=6 -> dTipBase=47, tip at d=47.901)
  const dTipBase = 47;
  const dTipEnd = dTipBase + 1.5 / Math.tan(59 * deg);
  const skHole3 = makeSketch('sk-hole3', 'Hole3Sketch', frontPlane, [
    { id: 'h-axis', type: 'LINE', isConstruction: true, start: pt15(0, 0), end: pt15(55, 0) } satisfies SketchLineEntity,
    { id: 'h-l1', type: 'LINE', isConstruction: false, start: pt15(5.5, 0), end: pt15(5.5, 1.5) } satisfies SketchLineEntity,
    { id: 'h-l2', type: 'LINE', isConstruction: false, start: pt15(5.5, 1.5), end: pt15(dTipBase, 1.5) } satisfies SketchLineEntity,
    { id: 'h-l3', type: 'LINE', isConstruction: false, start: pt15(dTipBase, 1.5), end: pt15(dTipEnd, 0) } satisfies SketchLineEntity,
    { id: 'h-l4', type: 'LINE', isConstruction: false, start: pt15(dTipEnd, 0), end: pt15(5.5, 0) } satisfies SketchLineEntity,
  ]);
  const grooveHole3: GrooveFeature = {
    id: 'feat-groove-hole3',
    name: 'GrooveHole3',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hole3',
    axisRef: 'h-axis',
    angle: 360,
    isReversed: false,
  };

  // 3. Bottom Nozzle (REVOLVE): solid outer profile overlapping 1 mm into handle (y=-114) for clean boolean fuse;
  //    inner Ø12 bore is cut cleanly together with the curved R785 water channel in a single tangent SWEEP cut.
  const skNozzle = makeSketch('sk-nozzle', 'NozzleSketch', frontPlane, [
    { id: 'n-axis', type: 'LINE', isConstruction: true, start: { x: 45, y: -110 }, end: { x: 45, y: -132 } } satisfies SketchLineEntity,
    { id: 'n-l1', type: 'LINE', isConstruction: false, start: { x: 45, y: -114 }, end: { x: 45 + 8.75, y: -114 } } satisfies SketchLineEntity,
    { id: 'n-l2', type: 'LINE', isConstruction: false, start: { x: 45 + 8.75, y: -114 }, end: { x: 45 + 8.75, y: -116.5 } } satisfies SketchLineEntity,
    { id: 'n-l3', type: 'LINE', isConstruction: false, start: { x: 45 + 8.75, y: -116.5 }, end: { x: 45 + 10, y: -116.5 } } satisfies SketchLineEntity,
    { id: 'n-l4', type: 'LINE', isConstruction: false, start: { x: 45 + 10, y: -116.5 }, end: { x: 45 + 10, y: -128 } } satisfies SketchLineEntity,
    { id: 'n-l5', type: 'LINE', isConstruction: false, start: { x: 45 + 10, y: -128 }, end: { x: 45, y: -128 } } satisfies SketchLineEntity,
    { id: 'n-l6', type: 'LINE', isConstruction: false, start: { x: 45, y: -128 }, end: { x: 45, y: -114 } } satisfies SketchLineEntity,
  ]);
  const revNozzle: RevolveFeature = {
    id: 'feat-rev-nozzle',
    name: 'RevolveNozzle',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-nozzle',
    axisRef: 'n-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };

  // 4. Ø12 Sweep Cut along straight nozzle bore (y=-129..-115) + tangent R785 centerline arc (0° to 12.1°)
  const planeBot: SketchPlaneDefinition = {
    id: 'plane-bot-sweep',
    name: 'BottomSweepPlane',
    origin: { x: 45, y: -129, z: 0 },
    normal: { x: 0, y: 1, z: 0 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
  };
  const skSweepProf = makeSketch('sk-sweep-prof', 'SweepProfile12', planeBot, [
    { id: 'sw-c', type: 'CIRCLE', isConstruction: false, center: { x: 0, y: 0 }, radius: 6 } satisfies SketchCircleEntity,
  ]);
  const skSweepPath = makeSketch('sk-sweep-path', 'SweepPath785', frontPlane, [
    {
      id: 'sw-line',
      type: 'LINE',
      isConstruction: false,
      start: { x: 45, y: -129 },
      end: { x: 45, y: -115 },
    } satisfies SketchLineEntity,
    {
      id: 'sw-arc',
      type: 'ARC',
      isConstruction: false,
      center: { x: -740, y: -115 },
      radius: 785,
      startAngle: 0,
      endAngle: 12.1 * deg,
    } satisfies SketchArcEntity,
  ]);
  const sweepCut: SweepFeature = {
    id: 'feat-sweep-cut',
    name: 'SweepCut12',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'SUBTRACT',
    profileSketchId: 'sk-sweep-prof',
    pathSketchId: 'sk-sweep-path',
    orientationMode: 'STANDARD',
    transitionMode: 'TRANSFORMED',
  };

  // Feature order:
  //   Stage 2 -> Boss -> Ø3 Hole -> R3 (Cavity + Boss, before Ø12 sweep cut!) -> Ø12 SweepCut -> Nozzle -> 1x45 Chamfer -> R1 Fillet
  const preR3Features: FeatureNode[] = [
    ...s2Features,
    skBoss,
    revBoss,
    skHole3,
    grooveHole3,
  ];
  const ownsReg3 = !sharedRegistry;
  const tmpReg = sharedRegistry ?? new ShapeRegistry();
  const tmpEng = sharedEngine ?? new DAGEngine(tmpReg);
  const chamferEdges: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const r1Edges: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const r3BossEdges: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const r3CavityEdges: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const circleType = getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle);
  const lineType = getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line);

  const filletR3Cavity: FilletFeature = {
    id: 'feat-fillet-r3-cavity',
    name: 'FilletR3Cavity',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 3,
    targetEdges: r3CavityEdges,
  };
  const filletR3Boss: FilletFeature = {
    id: 'feat-fillet-r3-boss',
    name: 'FilletR3Boss',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 3,
    targetEdges: r3BossEdges,
  };
  const chamfer1: ChamferFeature = {
    id: 'feat-chamfer-1',
    name: 'Chamfer1x45',
    type: 'CHAMFER',
    isVisible: true,
    isSuppressed: false,
    distance: 1,
    targetEdges: chamferEdges,
  };
  const filletR1: FilletFeature = {
    id: 'feat-fillet-r1',
    name: 'FilletR1',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 1,
    targetEdges: r1Edges,
  };

  const pickR3OnShape = (
    shape: TopoDS_Shape,
    srcFeatId: string,
    kind: 'cavityInner' | 'bossRoot',
    out: ReturnType<typeof createTopoSubShapeRef>[]
  ) => {
    const scope = new OCCTScope();
    try {
      const idx = buildSubShapeIndex(oc, shape, scope);
      const evalLocal = (adapt: ReturnType<typeof scope.track<InstanceType<OpenCascadeInstance['BRepAdaptor_Curve_2']>>>, frac: number) => {
        const u = adapt.FirstParameter() + frac * (adapt.LastParameter() - adapt.FirstParameter());
        const p = scope.track(adapt.Value(u));
        const dx = p.X() - p15.x;
        const dy = p.Y() - p15.y;
        const dAlong = dx * u15.x + dy * u15.y;
        const perpDist = Math.hypot(dx - dAlong * u15.x, dy - dAlong * u15.y, p.Z());
        return { dAlong, perpDist };
      };
      for (let i = 0; i < idx.edgeCount; i++) {
        const raw = getSubShape(oc, idx, 'EDGE', i);
        if (!raw) continue;
        const edge = scope.track(oc.TopoDS.Edge_1(raw));
        const adapt = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const cType = getOcctEnumToken(adapt.GetType());
        if (cType === circleType || cType === lineType) continue;
        const allPts = [evalLocal(adapt, 0.15), evalLocal(adapt, 0.5), evalLocal(adapt, 0.85)];
        const match = kind === 'bossRoot'
          ? allPts.every(pt => pt.dAlong > 35 && pt.dAlong < 55 && pt.perpDist > 6.5 && pt.perpDist < 10.5)
          : allPts.every(pt => pt.dAlong > 8 && pt.dAlong < 60 && Math.abs(pt.perpDist - 29) < 0.8);
        if (match) {
          out.push(createTopoSubShapeRef(oc, shape, 'EDGE', i, srcFeatId, `r3-${kind}:${i}`, scope));
        }
      }
    } finally {
      scope.dispose();
    }
  };

  try {
    // 1. Evaluate up to grooveHole3, then pick & apply FilletR3Cavity
    tmpEng.recomputeDocument(buildDoc(preR3Features), oc, { skipTessellation: true });
    const errs0 = tmpEng.getLastRecomputeMetadata()?.featureErrors ?? {};
    if (Object.keys(errs0).length > 0) {
      throw new Error('Pre-R3 features failed: ' + JSON.stringify(errs0));
    }
    const sHole = tmpReg.get('feat-groove-hole3');
    if (sHole) {
      pickR3OnShape(sHole, 'feat-groove-hole3', 'cavityInner', r3CavityEdges);
    }

    const withR3Cav: FeatureNode[] = [...preR3Features, filletR3Cavity];
    tmpEng.recomputeDocument(buildDoc(withR3Cav), oc, { skipTessellation: true });
    const errsCav = tmpEng.getLastRecomputeMetadata()?.featureErrors ?? {};
    if (Object.keys(errsCav).length > 0) {
      throw new Error('FilletR3Cavity failed: ' + JSON.stringify(errsCav));
    }

    // 2. Pick & apply FilletR3Boss
    const sAfterCav = tmpReg.get('feat-fillet-r3-cavity')!;
    pickR3OnShape(sAfterCav, 'feat-fillet-r3-cavity', 'bossRoot', r3BossEdges);
    const withR3Both: FeatureNode[] = [...withR3Cav, filletR3Boss];
    tmpEng.recomputeDocument(buildDoc(withR3Both), oc, { skipTessellation: true });
    const errsBoss = tmpEng.getLastRecomputeMetadata()?.featureErrors ?? {};
    if (Object.keys(errsBoss).length > 0) {
      throw new Error('FilletR3Boss failed: ' + JSON.stringify(errsBoss));
    }

    // 3. Apply solid Nozzle + Ø12 tangent SweepCut (straight bore + R785 arc), then pick 1x45 chamfer edge
    const withSweep: FeatureNode[] = [
      ...withR3Both,
      skNozzle,
      revNozzle,
      skSweepProf,
      skSweepPath,
      sweepCut,
    ];
    tmpEng.recomputeDocument(buildDoc(withSweep), oc, { skipTessellation: true });
    const errsSweep = tmpEng.getLastRecomputeMetadata()?.featureErrors ?? {};
    if (Object.keys(errsSweep).length > 0) {
      throw new Error('Nozzle/SweepCut failed: ' + JSON.stringify(errsSweep));
    }
    const sSweep = tmpReg.get('feat-sweep-cut');
    if (sSweep) {
      const scope = new OCCTScope();
      try {
        const idx = buildSubShapeIndex(oc, sSweep, scope);
        for (let i = 0; i < idx.edgeCount; i++) {
          const raw = getSubShape(oc, idx, 'EDGE', i);
          if (!raw) continue;
          const edge = scope.track(oc.TopoDS.Edge_1(raw));
          const adapt = scope.track(new oc.BRepAdaptor_Curve_2(edge));
          if (getOcctEnumToken(adapt.GetType()) === circleType && adapt.Circle) {
            const circ = scope.track(adapt.Circle());
            const loc = scope.track(circ.Location());
            const r = circ.Radius();
            if (Math.abs(loc.Y() - (-128)) < 0.2 && Math.abs(r - 10) < 0.2) {
              chamferEdges.push(createTopoSubShapeRef(oc, sSweep, 'EDGE', i, 'feat-sweep-cut', `ch1:${i}`, scope));
            }
          }
        }
      } finally {
        scope.dispose();
      }
    }

    // 4. Apply Chamfer1x45 and pick R1 base edge (y=-115, r=15)
    const withChamfer: FeatureNode[] = [...withSweep, chamfer1];
    tmpEng.recomputeDocument(buildDoc(withChamfer), oc, { skipTessellation: true });
    const sChamfer = tmpReg.get('feat-chamfer-1');
    if (sChamfer) {
      const scope = new OCCTScope();
      try {
        const idx = buildSubShapeIndex(oc, sChamfer, scope);
        for (let i = 0; i < idx.edgeCount; i++) {
          const raw = getSubShape(oc, idx, 'EDGE', i);
          if (!raw) continue;
          const edge = scope.track(oc.TopoDS.Edge_1(raw));
          const adapt = scope.track(new oc.BRepAdaptor_Curve_2(edge));
          const pMid = scope.track(adapt.Value(0.5 * (adapt.FirstParameter() + adapt.LastParameter())));
          if (Math.abs(pMid.Y() - (-115)) < 0.2) {
            const rad = Math.hypot(pMid.X() - 45, pMid.Z());
            if (Math.abs(rad - 15) < 0.5) {
              r1Edges.push(createTopoSubShapeRef(oc, sChamfer, 'EDGE', i, 'feat-chamfer-1', `r1:${i}`, scope));
            }
          }
        }
      } finally {
        scope.dispose();
      }
    }
  } finally {
    if (ownsReg3) tmpReg.clear();
  }

  return {
    features: [
      ...preR3Features,
      filletR3Cavity,
      filletR3Boss,
      skNozzle,
      revNozzle,
      skSweepProf,
      skSweepPath,
      sweepCut,
      chamfer1,
      filletR1,
    ],
  };
}

describe('Exam 301-3 Headless OCCT Alignment (Stage 1-3)', () => {
  let oc: OpenCascadeInstance;
  let sharedRegistry: ShapeRegistry;
  let sharedEngine: DAGEngine;
  let cachedStage2: ReturnType<typeof buildStage2Features> | null = null;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    sharedRegistry = new ShapeRegistry();
    sharedEngine = new DAGEngine(sharedRegistry);
  }, 60000);

  afterAll(() => {
    sharedRegistry?.clear();
  });

  function ensureStage2(): ReturnType<typeof buildStage2Features> {
    if (!cachedStage2) {
      cachedStage2 = buildStage2Features(oc, sharedEngine, sharedRegistry);
    }
    return cachedStage2;
  }

  it('Stage 1: Loft body matches 301-3-1.stp', () => {
    const truth = measureGroundTruthStep(oc, '301-3-1.stp');
    const doc = buildDoc(buildStage1Features().features);
    const registry = sharedRegistry;
    const engine = sharedEngine;

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    const featureErrors = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
    expect(featureErrors).toEqual({});
    const bodyShape = registry.get('feat-loft');
    expect(bodyShape).toBeDefined();

    const stepBytes = exportStepFromShapes(oc, [bodyShape!]);
    const counts = parseStepTextCounts(stepBytes);
    const { volume, sortedSpans } = measureSolidMetrics(oc, bodyShape!);
    const volErrPct = Math.abs(volume - truth.volume) / truth.volume * 100;

    console.log(JSON.stringify({
      stage: 1,
      solids: counts.solids,
      faces: counts.faces,
      truthFaces: truth.faces,
      volume: +volume.toFixed(1),
      truthVolume: +truth.volume.toFixed(1),
      volErrPct: +volErrPct.toFixed(3),
      sortedSpans: sortedSpans.map(v => +v.toFixed(3)),
      truthSpans: truth.sortedSpans.map(v => +v.toFixed(3)),
      surfaces: counts,
    }));

    expect(counts.solids).toBe(1);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cylinders).toBe(truth.cylinders);
    expect(counts.cones).toBe(truth.cones);
    expect(counts.tori).toBe(truth.tori);
    expect(counts.bsplines).toBe(truth.bsplines);
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
  });

  it('Stage 2: Cut Ø63x3 + SurfaceOffset 5mm + Cut Ø58 matches 301-3-2.stp', () => {
    const truth = measureGroundTruthStep(oc, '301-3-2.stp');
    const doc = buildDoc(ensureStage2().features);
    const registry = sharedRegistry;
    const engine = sharedEngine;

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    const featureErrors = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
    expect(featureErrors).toEqual({});
    const bodyShape = registry.get('feat-pocket-58');
    expect(bodyShape).toBeDefined();

    const stepBytes = exportStepFromShapes(oc, [bodyShape!]);
    const counts = parseStepTextCounts(stepBytes);
    const { volume, sortedSpans } = measureSolidMetrics(oc, bodyShape!);
    const volErrPct = Math.abs(volume - truth.volume) / truth.volume * 100;

    console.log(JSON.stringify({
      stage: 2,
      solids: counts.solids,
      faces: counts.faces,
      truthFaces: truth.faces,
      volume: +volume.toFixed(1),
      truthVolume: +truth.volume.toFixed(1),
      volErrPct: +volErrPct.toFixed(3),
      sortedSpans: sortedSpans.map(v => +v.toFixed(3)),
      truthSpans: truth.sortedSpans.map(v => +v.toFixed(3)),
      surfaces: counts,
    }));

    expect(counts.solids).toBe(1);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cylinders).toBe(truth.cylinders);
    expect(counts.cones).toBe(truth.cones);
    expect(counts.tori).toBe(truth.tori);
    expect(counts.bsplines).toBe(truth.bsplines);
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
  });

  it('Stage 3: Boss + Ø3 Hole + Ø12 SweepCut + Nozzle + Chamfer/Fillets matches 301-3-3.stp', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const truth = measureGroundTruthStep(oc, '301-3-3.stp');
    const { features } = buildStage3Features(oc, sharedEngine, sharedRegistry, ensureStage2());
    const doc = buildDoc(features);
    const registry = sharedRegistry;
    const engine = sharedEngine;

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    const featureErrors = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
    expect(featureErrors).toEqual({});
    const tipId = features[features.length - 1].id;
    const bodyShape = registry.get(tipId);
    expect(bodyShape).toBeDefined();

    const stepBytes = exportStepFromShapes(oc, [bodyShape!]);
    const counts = parseStepTextCounts(stepBytes);
    const { volume, sortedSpans } = measureSolidMetrics(oc, bodyShape!);
    const volErrPct = Math.abs(volume - truth.volume) / truth.volume * 100;

    console.log(JSON.stringify({
      stage: 3,
      solids: counts.solids,
      faces: counts.faces,
      truthFaces: truth.faces,
      volume: +volume.toFixed(1),
      truthVolume: +truth.volume.toFixed(1),
      volErrPct: +volErrPct.toFixed(3),
      sortedSpans: sortedSpans.map(v => +v.toFixed(3)),
      truthSpans: truth.sortedSpans.map(v => +v.toFixed(3)),
      surfaces: counts,
    }));

    expect(counts.solids).toBe(1);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cylinders).toBe(truth.cylinders);
    expect(counts.cones).toBe(truth.cones);
    expect(counts.tori).toBe(truth.tori);
    expect(counts.bsplines).toBe(truth.bsplines);
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
  });
});
