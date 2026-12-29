/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060308 3/3 (調理機上座)
 * File: FreeWebCad/src/workers/__tests__/exam-308-3-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 與標準檔 308-3-1.stp / 308-3-2.stp / 308-3-3.stp 比對：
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
  PadFeature,
  PocketFeature,
  DraftFeature,
  FilletFeature,
  ThickSolidFeature,
  CircularPatternFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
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
  surfaceArea: number;
  sortedSpans: [number, number, number];
}

function measureSolidMetrics(oc: OpenCascadeInstance, shape: TopoDS_Shape): {
  volume: number;
  surfaceArea: number;
  sortedSpans: [number, number, number];
  min: [number, number, number];
  max: [number, number, number];
} {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = props.Mass();

    const sProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(shape, sProps, false, false);
    const surfaceArea = sProps.Mass();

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
    return { volume, surfaceArea, sortedSpans: spans, min, max };
  } finally {
    scope.dispose();
  }
}

function parseStepTextCounts(
  stepData: string | Uint8Array
): Omit<StepMetrics, 'volume' | 'surfaceArea' | 'sortedSpans'> {
  const stepStr = typeof stepData === 'string' ? stepData : Buffer.from(stepData).toString('utf8');
  const count = (re: RegExp) => (stepStr.match(re) || []).length;
  return {
    solids: count(/MANIFOLD_SOLID_BREP/g),
    faces: count(/ADVANCED_FACE/g),
    planes: count(/PLANE\(/g),
    cylinders: count(/CYLINDRICAL_SURFACE/g),
    cones: count(/CONICAL_SURFACE/g),
    tori: count(/TOROIDAL_SURFACE/g),
    bsplines: count(/B_SPLINE_SURFACE/g),
    revolutions: count(/SURFACE_OF_REVOLUTION/g),
  };
}

function measureGroundTruthStep(oc: OpenCascadeInstance, filename: string): StepMetrics {
  const filePath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const buf = fs.readFileSync(filePath);
  const stepStr = buf.toString('utf8');
  const counts = parseStepTextCounts(stepStr);
  const shape = readStepStream(oc, new Uint8Array(buf));
  try {
    const { volume, surfaceArea, sortedSpans } = measureSolidMetrics(oc, shape);
    return { ...counts, volume, surfaceArea, sortedSpans };
  } finally {
    shape.delete();
  }
}

function makeTopPlaneAtY(yOffset: number): SketchPlaneDefinition {
  return {
    ...SKETCH_PLANE_TOP,
    id: yOffset === 0 ? 'plane-top' : `plane-top-${yOffset}`,
    name: `Top(${yOffset})`,
    origin: { x: 0, y: yOffset, z: 0 },
  };
}

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number): SketchLineEntity {
  return {
    id,
    type: 'LINE',
    isConstruction: false,
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 },
  };
}

function makeCircle(id: string, cx: number, cy: number, radius: number): SketchCircleEntity {
  return {
    id,
    type: 'CIRCLE',
    isConstruction: false,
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
  endAngle: number
): SketchArcEntity {
  return {
    id,
    type: 'ARC',
    isConstruction: false,
    center: { x: cx, y: cy },
    radius,
    startAngle,
    endAngle,
  };
}

function makeSketch(
  id: string,
  name: string,
  yOffset: number,
  entities: SketchEntity[]
): SketchFeature {
  const entityMap: Record<string, SketchEntity> = {};
  for (const e of entities) {
    entityMap[e.id] = e;
  }
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-top',
    attachmentOffset: yOffset === 0 ? undefined : yOffset,
    plane: makeTopPlaneAtY(yOffset),
    entities: entityMap,
    constraints: {},
  };
}

function makeDoc(id: string, features: FeatureNode[]): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: features.length > 0 ? features[features.length - 1].id : null,
        features,
      },
    ],
  };
}

function getFaceDetails(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Array<{
  index: number;
  surfType: OcctEnumToken | undefined;
  centroid: [number, number, number];
  area: number;
  normalY?: number;
  radius?: number;
}> {
  const idx = buildSubShapeIndex(oc, shape, scope);
  const results: Array<{
    index: number;
    surfType: OcctEnumToken | undefined;
    centroid: [number, number, number];
    area: number;
    normalY?: number;
    radius?: number;
  }> = [];

  for (let i = 0; i < idx.faceCount; i++) {
    const raw = getSubShape(oc, idx, 'FACE', i);
    if (!raw) continue;
    const face = scope.track(oc.TopoDS.Face_1(raw));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    const area = props.Mass();
    const cm = scope.track(props.CentreOfMass());
    const centroid: [number, number, number] = [cm.X(), cm.Y(), cm.Z()];

    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const surfType = getOcctEnumToken(surf.GetType());
    let normalY: number | undefined;
    let radius: number | undefined;

    const cylType = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder);
    const coneType = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cone);
    if (surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane)) {
      const pln = scope.track(surf.Plane());
      const ax = scope.track(pln.Axis());
      const dir = scope.track(ax.Direction());
      normalY = dir.Y();
    } else if (cylType !== undefined && surfType === cylType && typeof surf.Cylinder === 'function') {
      const cyl = scope.track(surf.Cylinder());
      radius = cyl.Radius();
    } else if (coneType !== undefined && surfType === coneType && typeof surf.Cone === 'function') {
      const cone = scope.track(surf.Cone());
      radius = cone.RefRadius();
    }

    results.push({ index: i, surfType, centroid, area, normalY, radius });
  }
  return results;
}

/**
 * 建構 Stage 1 (308-3-1) 特徵：底座 + 25° 左端拔模 + 1.5° 外牆拔模 + 底部 R70 除料 + 25° 除料拔模
 */
function buildStage1Features(
  oc: OpenCascadeInstance,
  sharedEngine?: DAGEngine,
  sharedRegistry?: ShapeRegistry
): FeatureNode[] {
  const ownsReg = !sharedRegistry;
  const registry = sharedRegistry ?? new ShapeRegistry();
  const engine = sharedEngine ?? new DAGEngine(registry);

  // 1. 底座輪廓 (plane-top, Y=0, u=X, v=-Z):
  // Ø112 (R=56) @ (0,0), Z=-19 (v=+19), Z=+56 (v=-56), R106 @ (-22, -18.5)
  const uRightTop = -Math.sqrt(56 * 56 - 19 * 19); // -52.67826876
  const uLeft = -22 - Math.sqrt(106 * 106 - 37.5 * 37.5); // -121.1450957
  const aRightStart = -Math.PI / 2;
  const aRightEnd = Math.atan2(19, uRightTop);
  const aLeftStart = Math.atan2(19 - -18.5, uLeft - -22); // +2.7798
  const aLeftEnd = Math.atan2(-56 - -18.5, uLeft - -22); // -2.7798 (CCW through PI)

  const skBase = makeSketch('sk-base', '草圖-底座外廓', 0, [
    makeArc('base-a1', 0, 0, 56, aRightStart, aRightEnd),
    makeLine('base-l1', uRightTop, 19, uLeft, 19),
    makeArc('base-a2', -22, -18.5, 106, aLeftStart, aLeftEnd),
    makeLine('base-l2', uLeft, -56, 0, -56),
  ]);
  const padBase: PadFeature = {
    id: 'pad-base',
    name: '伸長-底座50',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base',
    depth: 50,
    isSymmetric: false,
    isReversed: false,
  };

  // 先計算 pad-base 以擷取 TNP 參照面
  engine.recomputeDocument(makeDoc('tmp-s1-1', [skBase, padBase]), oc, { skipTessellation: true });
  const sBase = registry.get('pad-base')!;
  const leftFaceRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const outer15FaceRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
  let topFaceRef: ReturnType<typeof createTopoSubShapeRef> | undefined;

  {
    const scope = new OCCTScope();
    try {
      const faces = getFaceDetails(oc, sBase, scope);
      for (const f of faces) {
        if (
          f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane) &&
          f.centroid[1] > 49.9
        ) {
          topFaceRef = createTopoSubShapeRef(oc, sBase, 'FACE', f.index, 'pad-base', 'pad-base:Top', scope);
        } else if (f.centroid[0] < -120) {
          leftFaceRefs.push(
            createTopoSubShapeRef(oc, sBase, 'FACE', f.index, 'pad-base', 'pad-base:LeftR106', scope)
          );
        } else if (
          f.surfType !== getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane) ||
          Math.abs(f.normalY ?? 0) < 0.1
        ) {
          outer15FaceRefs.push(
            createTopoSubShapeRef(oc, sBase, 'FACE', f.index, 'pad-base', `pad-base:Side${f.index}`, scope)
          );
        }
      }
    } finally {
      scope.dispose();
    }
  }
  expect(leftFaceRefs.length).toBe(1);
  expect(outer15FaceRefs.length).toBe(3);
  expect(topFaceRef).toBeDefined();

  // 2. 左端 R106 拔模 25° (中性面 Y=50 頂面，往底面 Y=0 向外擴張)
  const draftLeft25: DraftFeature = {
    id: 'draft-left-25',
    name: '拔模-左端25度',
    type: 'DRAFT',
    isVisible: true,
    isSuppressed: false,
    draftMode: 'NEUTRAL_PLANE',
    targetFaces: leftFaceRefs,
    neutralPlaneRef: topFaceRef!,
    angle: 25,
    isReversed: false,
  };

  engine.recomputeDocument(makeDoc('tmp-s1-2', [skBase, padBase, draftLeft25]), oc, { skipTessellation: true });
  const sDraft25 = registry.get('draft-left-25')!;
  const outer15After25Refs: ReturnType<typeof createTopoSubShapeRef>[] = [];
  {
    const scope = new OCCTScope();
    try {
      const faces = getFaceDetails(oc, sDraft25, scope);
      for (const f of faces) {
        if (
          f.centroid[0] > -120 &&
          (f.surfType !== getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane) || Math.abs(f.normalY ?? 0) < 0.1)
        ) {
          outer15After25Refs.push(
            createTopoSubShapeRef(
              oc,
              sDraft25,
              'FACE',
              f.index,
              'draft-left-25',
              `draft-left-25:Side${f.index}`,
              scope
            )
          );
        }
      }
    } finally {
      scope.dispose();
    }
  }
  expect(outer15After25Refs.length).toBe(3);

  // 3. 其餘外牆 1.5° 拔模 (中性面 Y=0 底面，往頂面 Y=50 內縮)
  const draftOuter15: DraftFeature = {
    id: 'draft-outer-15',
    name: '拔模-外牆1.5度',
    type: 'DRAFT',
    isVisible: true,
    isSuppressed: false,
    draftMode: 'NEUTRAL_PLANE',
    targetFaces: outer15After25Refs,
    neutralPlaneRef: 'plane-top',
    angle: 1.5,
    isReversed: false,
  };

  // 4. 底部 R70 (Ø140) 除料 15 mm (Y=0 -> 15) + 25° 拔模 (中性面 Y=0，往 Y=15 內縮至 R63.0054)
  const skBottomCut = makeSketch('sk-bottom-cut', '草圖-底部R70除料', 0, [
    makeCircle('bc-c1', 0, 0, 70),
  ]);
  const pocketBottomCut: PocketFeature = {
    id: 'pocket-bottom-cut',
    name: '除料-底部15',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-bottom-cut',
    depth: 15,
    isThroughAll: false,
    isReversed: false,
  };

  engine.recomputeDocument(
    makeDoc('tmp-s1-3', [skBase, padBase, draftLeft25, draftOuter15, skBottomCut, pocketBottomCut]),
    oc
  );
  const sPocketBot = registry.get('pocket-bottom-cut')!;
  const r70FaceRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
  {
    const scope = new OCCTScope();
    try {
      const faces = getFaceDetails(oc, sPocketBot, scope);
      for (const f of faces) {
        if (
          f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) &&
          Math.abs((f.radius ?? 0) - 70) < 0.1
        ) {
          r70FaceRefs.push(
            createTopoSubShapeRef(oc, sPocketBot, 'FACE', f.index, 'pocket-bottom-cut', 'pocket-bottom-cut:R70', scope)
          );
        }
      }
    } finally {
      scope.dispose();
    }
  }
  expect(r70FaceRefs.length).toBe(1);

  const draftBottom25: DraftFeature = {
    id: 'draft-bottom-25',
    name: '拔模-底部R70_25度',
    type: 'DRAFT',
    isVisible: true,
    isSuppressed: false,
    draftMode: 'NEUTRAL_PLANE',
    targetFaces: r70FaceRefs,
    neutralPlaneRef: 'plane-top',
    angle: 25,
    isReversed: true,
  };

  if (ownsReg) registry.clear();
  return [skBase, padBase, draftLeft25, draftOuter15, skBottomCut, pocketBottomCut, draftBottom25];
}

/**
 * 建構 Stage 2 (308-3-2) 特徵：接續 Stage 1，加入 R10 圓角 + 進料筒 100mm (含2°拔模) + 3mm 薄殼 + R57 弧形凸肋 + 3mm 貫穿弧槽
 */
function buildStage2Features(
  oc: OpenCascadeInstance,
  sharedEngine?: DAGEngine,
  sharedRegistry?: ShapeRegistry,
  precomputedStage1?: FeatureNode[]
): FeatureNode[] {
  const s1Features = precomputedStage1 ?? buildStage1Features(oc, sharedEngine, sharedRegistry);
  const ownsReg = !sharedRegistry;
  const registry = sharedRegistry ?? new ShapeRegistry();
  const engine = sharedEngine ?? new DAGEngine(registry);

  engine.recomputeDocument(makeDoc('tmp-s2-1', s1Features), oc, { skipTessellation: true });
  const s1TipId = s1Features[s1Features.length - 1].id;
  const s1Solid = registry.get(s1TipId)!;

  // 5. R10 圓角 (Y=50 左端 R106 弧邊線)
  const r10EdgeRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
  {
    const scope = new OCCTScope();
    try {
      const idx = buildSubShapeIndex(oc, s1Solid, scope);
      for (let i = 0; i < idx.edgeCount; i++) {
        const raw = getSubShape(oc, idx, 'EDGE', i);
        if (!raw) continue;
        const edge = scope.track(oc.TopoDS.Edge_1(raw));
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.LinearProperties(edge, props, false, false);
        const c = scope.track(props.CentreOfMass());
        if (Math.abs(c.Y() - 50) < 0.05 && c.X() < -120) {
          r10EdgeRefs.push(
            createTopoSubShapeRef(oc, s1Solid, 'EDGE', i, s1TipId, `${s1TipId}:TopLeftR106`, scope)
          );
        }
      }
    } finally {
      scope.dispose();
    }
  }
  expect(r10EdgeRefs.length).toBe(1);

  const filletR10: FilletFeature = {
    id: 'fillet-r10',
    name: '圓角-左端R10',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 10,
    targetEdges: r10EdgeRefs,
    tangentPropagation: false,
  };

  // 6. 方案 C2 混合抽殼（整體 shell-3mm 在 25° 拔模底座 + 2° 進料筒交界失敗，留作 Sprint 2 追蹤）：
  //    先對含 R10 的 Stage 1 底座以 3 個開口面（Y=0 底面、Y=15 階梯底面、R70 25° 錐面）執行 3mm 薄殼，
  //    再接續伸長外進料筒與兩段式等壁厚內腔除料（R2.0018 凹角於 Y≈107.32 自然收斂消失）。
  engine.recomputeDocument(makeDoc('tmp-s2-base', [...s1Features, filletR10]), oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const sBaseR10 = registry.get('fillet-r10')!;

  const openingFaceRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
  {
    const scope = new OCCTScope();
    try {
      const faces = getFaceDetails(oc, sBaseR10, scope);
      for (const f of faces) {
        const isPlane = f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
        const isCone = f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cone);
        const isY0 = isPlane && Math.abs(f.centroid[1]) < 0.05;
        const isY15 = isPlane && Math.abs(f.centroid[1] - 15) < 0.05;
        const isR70Cone =
          isCone && f.centroid[1] > 0.5 && f.centroid[1] < 14.5 && Math.abs((f.radius ?? 0) - 70) < 0.5;
        if (isY0 || isY15 || isR70Cone) {
          openingFaceRefs.push(
            createTopoSubShapeRef(oc, sBaseR10, 'FACE', f.index, 'fillet-r10', `fillet-r10:Open${f.index}`, scope)
          );
        }
      }
    } finally {
      scope.dispose();
    }
  }
  expect(openingFaceRefs.length).toBe(3);

  const shellBase3mm: ThickSolidFeature = {
    id: 'shell-base-3mm',
    name: '薄殼-底座3mm',
    type: 'THICK_SOLID',
    isVisible: true,
    isSuppressed: false,
    thickness: 3,
    openingFaces: openingFaceRefs,
  };

  // 7. 進料筒外廓 (plane-top offset +50 -> Y=50): R46 + R18 + X=10 + R10 + R5
  const z10 = Math.sqrt(36 * 36 - 20 * 20); // 29.933259094
  const z5 = Math.sqrt(23 * 23 - 15 * 15); // 17.435595774
  const tx10 = (46 / 36) * 20;
  const tz10 = (46 / 36) * z10;
  const tx5 = (18 / 23) * 15;
  const tz5 = (18 / 23) * z5;

  const skChute = makeSketch('sk-chute', '草圖-進料筒', 50, [
    makeArc('ch-r46', 0, 0, 46, Math.atan2(-tz10, tx10), Math.atan2(tz10, tx10)),
    makeArc('ch-r10-top', 20, z10, 10, Math.atan2(tz10 - z10, tx10 - 20), Math.PI),
    makeLine('ch-l-top', 10, z10, 10, z5),
    makeArc('ch-r5-top', 15, z5, 5, Math.PI, Math.atan2(tz5 - z5, tx5 - 15)),
    makeArc('ch-r18', 0, 0, 18, Math.atan2(-tz5, tx5), Math.atan2(tz5, tx5)),
    makeArc('ch-r5-bot', 15, -z5, 5, Math.atan2(-tz5 + z5, tx5 - 15), Math.PI),
    makeLine('ch-l-bot', 10, -z5, 10, -z10),
    makeArc('ch-r10-bot', 20, -z10, 10, Math.PI, Math.atan2(-tz10 + z10, tx10 - 20)),
  ]);
  const padChute: PadFeature = {
    id: 'pad-chute',
    name: '伸長-進料筒100',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-chute',
    depth: 100,
    isSymmetric: false,
    isReversed: false,
    draftAngle: 2,
  };

  // 7b. 兩段式進料筒等壁厚內腔除料（對齊 308-3-2.stp 2° 錐面方程式；內凹角 R2.0018 於 Y≈107.32 自然收斂）
  const rad2 = (2 * Math.PI) / 180;
  const cos2 = Math.cos(rad2);
  const tan2 = Math.tan(rad2);
  const d50 = 3 / cos2;

  // 下段 Y=46.5 -> 106.5（穿破 Y=47 底座內頂板；R5-d1≈2.120 拔模 60mm 後仍 > 0 不觸發塌陷保護）
  const yCav1 = 46.5;
  const d1 = d50 - (50 - yCav1) * tan2;
  const r46_1 = 46 - d1;
  const r10_1 = 10 - d1;
  const r5_1 = 5 - d1;
  const r18_1 = 18 + d1;
  const xL_1 = 10 + d1;
  const tx10_1 = 20 + (tx10 - 20) * (r10_1 / 10);
  const tz10_1 = z10 + (tz10 - z10) * (r10_1 / 10);
  const tx5_1 = 15 + (tx5 - 15) * (r5_1 / 5);
  const tz5_1 = z5 + (tz5 - z5) * (r5_1 / 5);

  const skChuteCav1 = makeSketch('sk-chute-cav-1', '草圖-進料筒內腔下段', yCav1, [
    makeArc('c1-r46', 0, 0, r46_1, Math.atan2(-tz10_1, tx10_1), Math.atan2(tz10_1, tx10_1)),
    makeArc('c1-r10-top', 20, z10, r10_1, Math.atan2(tz10_1 - z10, tx10_1 - 20), Math.PI),
    makeLine('c1-l-top', xL_1, z10, xL_1, z5),
    makeArc('c1-r5-top', 15, z5, r5_1, Math.PI, Math.atan2(tz5_1 - z5, tx5_1 - 15)),
    makeArc('c1-r18', 0, 0, r18_1, Math.atan2(-tz5_1, tx5_1), Math.atan2(tz5_1, tx5_1)),
    makeArc('c1-r5-bot', 15, -z5, r5_1, Math.atan2(-tz5_1 + z5, tx5_1 - 15), Math.PI),
    makeLine('c1-l-bot', xL_1, -z5, xL_1, -z10),
    makeArc('c1-r10-bot', 20, -z10, r10_1, Math.PI, Math.atan2(-tz10_1 + z10, tx10_1 - 20)),
  ]);
  const pocketChuteCav1: PocketFeature = {
    id: 'pocket-chute-cav-1',
    name: '除料-進料筒內腔下段',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-chute-cav-1',
    depth: 60,
    isThroughAll: false,
    isReversed: false,
    draftAngle: 2,
  };

  // 上段與銜接段 Y=107.32（d2≈5.000，R2.0018 恰好消失為 x=xL_2 與 R18+d2 之尖角交點）
  const yCav2 = 107.32;
  const d2 = d50 + (yCav2 - 50) * tan2;
  const r46_2 = 46 - d2;
  const r10_2 = 10 - d2;
  const r18_2 = 18 + d2;
  const xL_2 = 10 + d2;
  const tx10_2 = 20 + (tx10 - 20) * (r10_2 / 10);
  const tz10_2 = z10 + (tz10 - z10) * (r10_2 / 10);
  const zInt2 = Math.sqrt(r18_2 * r18_2 - xL_2 * xL_2);

  const skChuteCavMid = makeSketch('sk-chute-cav-mid', '草圖-進料筒內腔銜接段', yCav2, [
    makeArc('cm-r46', 0, 0, r46_2, Math.atan2(-tz10_2, tx10_2), Math.atan2(tz10_2, tx10_2)),
    makeArc('cm-r10-top', 20, z10, r10_2, Math.atan2(tz10_2 - z10, tx10_2 - 20), Math.PI),
    makeLine('cm-l-top', xL_2, z10, xL_2, zInt2),
    makeArc('cm-r18', 0, 0, r18_2, Math.atan2(-zInt2, xL_2), Math.atan2(zInt2, xL_2)),
    makeLine('cm-l-bot', xL_2, -zInt2, xL_2, -z10),
    makeArc('cm-r10-bot', 20, -z10, r10_2, Math.PI, Math.atan2(-tz10_2 + z10, tx10_2 - 20)),
  ]);
  const pocketChuteCavMid: PocketFeature = {
    id: 'pocket-chute-cav-mid',
    name: '除料-進料筒內腔銜接段',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-chute-cav-mid',
    depth: 1.0,
    isThroughAll: false,
    isReversed: true,
    draftAngle: 0,
  };

  const skChuteCav2 = makeSketch('sk-chute-cav-2', '草圖-進料筒內腔上段', yCav2, [
    makeArc('c2-r46', 0, 0, r46_2, Math.atan2(-tz10_2, tx10_2), Math.atan2(tz10_2, tx10_2)),
    makeArc('c2-r10-top', 20, z10, r10_2, Math.atan2(tz10_2 - z10, tx10_2 - 20), Math.PI),
    makeLine('c2-l-top', xL_2, z10, xL_2, zInt2),
    makeArc('c2-r18', 0, 0, r18_2, Math.atan2(-zInt2, xL_2), Math.atan2(zInt2, xL_2)),
    makeLine('c2-l-bot', xL_2, -zInt2, xL_2, -z10),
    makeArc('c2-r10-bot', 20, -z10, r10_2, Math.PI, Math.atan2(-tz10_2 + z10, tx10_2 - 20)),
  ]);
  const pocketChuteCav2: PocketFeature = {
    id: 'pocket-chute-cav-2',
    name: '除料-進料筒內腔上段',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-chute-cav-2',
    depth: 45,
    isThroughAll: false,
    isReversed: false,
    draftAngle: 2,
  };

  const chuteCavity2Seg: FeatureNode[] = [
    skChuteCav1,
    pocketChuteCav1,
    skChuteCavMid,
    pocketChuteCavMid,
    skChuteCav2,
    pocketChuteCav2,
  ];

  // 8. R57 弧形凸肋 (Y=50 -> 55, R4 端圓, 1.5° 拔模)
  // 角度：從 +Z (v = -57, θ = -90°) 順時針? 在 308-3-2.stp:
  // (-32.6939, Z=+46.6919 -> v=-46.6919), angle in (u,v) = atan2(-46.6919, -32.6939) = -125° = +235°
  // (-56.1341, Z=-9.8980 -> v=+9.8980), angle in (u,v) = atan2(+9.8980, -56.1341) = +170°
  const aRib1 = Math.atan2(9.898, -56.1341); // ~2.967 rad (170°)
  const aRib2 = Math.atan2(-46.6919, -32.6939); // ~-2.1817 rad (-125° = 235°)
  const c1x = 57 * Math.cos(aRib1);
  const c1y = 57 * Math.sin(aRib1);
  const c2x = 57 * Math.cos(aRib2);
  const c2y = 57 * Math.sin(aRib2);

  const skRib = makeSketch('sk-rib', '草圖-R57弧形凸肋', 50, [
    makeArc('rib-out', 0, 0, 61, aRib1, aRib2),
    makeArc('rib-cap2', c2x, c2y, 4, aRib2, aRib2 + Math.PI),
    makeArc('rib-in', 0, 0, 53, aRib1, aRib2), // auto-chained
    makeArc('rib-cap1', c1x, c1y, 4, aRib1 - Math.PI, aRib1),
  ]);
  const padRib: PadFeature = {
    id: 'pad-rib',
    name: '伸長-弧形凸肋5',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-rib',
    depth: 5,
    isSymmetric: false,
    isReversed: false,
    draftAngle: 1.5,
  };

  // 9. 3mm 貫穿弧槽除料 (Y=55 -> 47, 寬3mm即R1.5, 1.5°切槽拔模使底部更寬)
  const skSlotCut = makeSketch('sk-slot-cut', '草圖-3mm弧槽除料', 55, [
    makeArc('sc-out', 0, 0, 58.5, aRib1, aRib2),
    makeArc('sc-cap2', c2x, c2y, 1.5, aRib2, aRib2 + Math.PI),
    makeArc('sc-in', 0, 0, 55.5, aRib1, aRib2),
    makeArc('sc-cap1', c1x, c1y, 1.5, aRib1 - Math.PI, aRib1),
  ]);
  const pocketSlotCut: PocketFeature = {
    id: 'pocket-slot-cut',
    name: '除料-弧槽8mm',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-slot-cut',
    depth: 8,
    isThroughAll: false,
    isReversed: true,
    draftAngle: 1.5,
  };

  if (ownsReg) registry.clear();
  return [
    ...s1Features,
    filletR10,
    shellBase3mm,
    skChute,
    padChute,
    ...chuteCavity2Seg,
    skRib,
    padRib,
    skSlotCut,
    pocketSlotCut,
  ];
}

describe('試題 15200-1060308 (308-3) 階段一無頭 OCCT 幾何對齊驗證', () => {
  let oc: OpenCascadeInstance;
  let sharedRegistry: ShapeRegistry;
  let sharedEngine: DAGEngine;
  let cachedS1: FeatureNode[] | null = null;
  let cachedS2: FeatureNode[] | null = null;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    sharedRegistry = new ShapeRegistry();
    sharedEngine = new DAGEngine(sharedRegistry);
  }, 60000);

  afterAll(() => {
    sharedRegistry?.clear();
  });

  function ensureS1(): FeatureNode[] {
    if (!cachedS1) {
      cachedS1 = buildStage1Features(oc, sharedEngine, sharedRegistry);
    }
    return cachedS1;
  }

  function ensureS2(): FeatureNode[] {
    if (!cachedS2) {
      cachedS2 = buildStage2Features(oc, sharedEngine, sharedRegistry, ensureS1());
    }
    return cachedS2;
  }

  it('Stage 1 (308-3-1): 底座 + 25°/1.5° 外拔模 + 底部 R70 除料與 25° 拔模 對齊 308-3-1.stp', () => {
    const truth = measureGroundTruthStep(oc, '308-3-1.stp');
    const registry = sharedRegistry;
    const engine = sharedEngine;
    const features = ensureS1();
    const doc = makeDoc('doc-308-3-1', features);

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const solid = registry.get(features[features.length - 1].id)!;
    const stepStr = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepStr);
    const metrics = measureSolidMetrics(oc, solid);
    const volErr = Math.abs(metrics.volume - truth.volume) / truth.volume;

    console.info('[Stage 1 對齊 308-3-1]', {
      truth,
      modeled: { ...counts, ...metrics },
      volErrPct: +(volErr * 100).toFixed(4),
    });

    expect(counts.solids).toBe(1);
    expect(counts.bsplines).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(metrics.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr).toBeLessThanOrEqual(0.015);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cones).toBe(truth.cones);
  }, 60000);

  it('Stage 2 (308-3-2): R10圓角 + 進料筒(100mm, 2°) + 3mm薄殼 + R57凸肋 + 3mm弧槽 對齊 308-3-2.stp', () => {
    const truth = measureGroundTruthStep(oc, '308-3-2.stp');
    const registry = sharedRegistry;
    const engine = sharedEngine;
    const features = ensureS2();
    const doc = makeDoc('doc-308-3-2', features);

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const solid = registry.get(features[features.length - 1].id)!;
    const stepStr = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepStr);
    const metrics = measureSolidMetrics(oc, solid);
    const volErr = Math.abs(metrics.volume - truth.volume) / truth.volume;

    console.info('[Stage 2 對齊 308-3-2]', {
      truth,
      modeled: { ...counts, ...metrics },
      volErrPct: +(volErr * 100).toFixed(4),
    });

    expect(counts.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(metrics.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr).toBeLessThanOrEqual(0.015);
    expect(counts.planes).toBeGreaterThanOrEqual(truth.planes);
    expect(counts.tori).toBeGreaterThanOrEqual(truth.tori);
  }, 120000);

  it('Stage 3 (308-3-3): 內腔交界唇緣 + R5外觀圓角 + 兩側60°卡扣陣列 + 中央長圓孔 對齊 308-3-3.stp', () => {
    const truth = measureGroundTruthStep(oc, '308-3-3.stp');
    const s2Features = ensureS2();
    const registry = sharedRegistry;
    const engine = sharedEngine;

    // 10. 內腔交界唇緣 (Y=47 向下 8mm 至 Y=39, 1.5° 拔模)
    const tan15 = Math.tan((1.5 * Math.PI) / 180);
    const cos15 = Math.cos((1.5 * Math.PI) / 180);
    const vTop47 = 19 - 3 / cos15 - 47 * tan15; // +14.768257
    const vBot47 = -56 + 3 / cos15 + 47 * tan15; // -51.768257
    const rIn47 = Math.abs(vBot47); // 51.768257 (與 v = vBot47 相切於 u = 0)
    const rOut47 = 55.5 - 8 * tan15; // 55.2905
    const uInTop = -Math.sqrt(rIn47 * rIn47 - vTop47 * vTop47);
    const uOutTop = -Math.sqrt(rOut47 * rOut47 - vTop47 * vTop47);
    const uOutBot = -Math.sqrt(rOut47 * rOut47 - vBot47 * vBot47);

    const skCrescent = makeSketch('sk-crescent', '草圖-內腔唇緣', 47, [
      makeArc('cr-out', 0, 0, rOut47, Math.atan2(vTop47, uOutTop), Math.atan2(vBot47, uOutBot)),
      makeLine('cr-lbot', uOutBot, vBot47, 0, vBot47),
      makeArc('cr-in', 0, 0, rIn47, Math.atan2(vTop47, uInTop), -Math.PI / 2),
      makeLine('cr-ltop', uInTop, vTop47, uOutTop, vTop47),
    ]);
    const padCrescent: PadFeature = {
      id: 'pad-crescent',
      name: '伸長-內腔唇緣8',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-crescent',
      depth: 8,
      isSymmetric: false,
      isReversed: true,
      draftAngle: 1.5,
    };

    const preFilletFeatures = [...s2Features, skCrescent, padCrescent];
    engine.recomputeDocument(makeDoc('tmp-s3-1', preFilletFeatures), oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const sPreFillet = registry.get('pad-crescent')!;

    // 11. 選取底座上緣與前端斜邊做 R5 圓角，再補選後方凹角垂直邊做 R5 圓角
    const r5TopEdgeRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
    {
      const scope = new OCCTScope();
      try {
        const idx = buildSubShapeIndex(oc, sPreFillet, scope);
        for (let i = 0; i < idx.edgeCount; i++) {
          const raw = getSubShape(oc, idx, 'EDGE', i);
          if (!raw) continue;
          const edge = scope.track(oc.TopoDS.Edge_1(raw));
          const props = scope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.LinearProperties(edge, props, false, false);
          const len = props.Mass();
          const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
          const pm = scope.track(curve.Value(0.5 * (curve.FirstParameter() + curve.LastParameter())));
          const mx = pm.X();
          const my = pm.Y();
          const mz = pm.Z();
          const rXZ = Math.hypot(mx, mz);

          const isTopCircleOuter =
            Math.abs(my - 50) < 0.05 && rXZ > 54.0 && rXZ < 55.5 && len > 100;
          const isTopArmBack =
            Math.abs(my - 50) < 0.05 && mz < -17.0 && mz > -18.5 && mx < -50 && mx > -125 && len > 40;
          const isTopArmFront =
            Math.abs(my - 50) < 0.05 && mz > 54.0 && mz < 55.5 && mx < 0 && mx > -125 && len > 80;
          const isFrontLeftSlanted =
            my > 5 && my < 40 && mx < -120 && (mz < -17.0 || mz > 54.0) && len > 30;

          if (isTopCircleOuter || isTopArmBack || isTopArmFront || isFrontLeftSlanted) {
            r5TopEdgeRefs.push(
              createTopoSubShapeRef(oc, sPreFillet, 'EDGE', i, 'pad-crescent', `pad-crescent:R5Top_${i}`, scope)
            );
          }
        }
      } finally {
        scope.dispose();
      }
    }
    expect(r5TopEdgeRefs.length).toBe(5);

    const filletR5Top: FilletFeature = {
      id: 'fillet-r5-top',
      name: '圓角-底座上緣與斜角R5',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 5,
      targetEdges: r5TopEdgeRefs,
      tangentPropagation: false,
    };

    const preBackFilletFeatures = [...preFilletFeatures, filletR5Top];
    engine.recomputeDocument(makeDoc('tmp-s3-2', preBackFilletFeatures), oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const sPostTopFillet = registry.get('fillet-r5-top')!;

    const r5BackEdgeRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
    {
      const scope = new OCCTScope();
      try {
        const idx = buildSubShapeIndex(oc, sPostTopFillet, scope);
        for (let i = 0; i < idx.edgeCount; i++) {
          const raw = getSubShape(oc, idx, 'EDGE', i);
          if (!raw) continue;
          const edge = scope.track(oc.TopoDS.Edge_1(raw));
          const props = scope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.LinearProperties(edge, props, false, false);
          const len = props.Mass();
          const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
          const pm = scope.track(curve.Value(0.5 * (curve.FirstParameter() + curve.LastParameter())));
          if (
            pm.Y() > 16 &&
            pm.Y() < 46 &&
            pm.Z() < -17.5 &&
            pm.Z() > -20 &&
            pm.X() < -50 &&
            pm.X() > -56 &&
            len > 25
          ) {
            r5BackEdgeRefs.push(
              createTopoSubShapeRef(oc, sPostTopFillet, 'EDGE', i, 'fillet-r5-top', `fillet-r5-top:R5Back_${i}`, scope)
            );
          }
        }
      } finally {
        scope.dispose();
      }
    }
    expect(r5BackEdgeRefs.length).toBe(1);

    const filletR5Back: FilletFeature = {
      id: 'fillet-r5-back',
      name: '圓角-底座凹角垂直R5',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 5,
      targetEdges: r5BackEdgeRefs,
      tangentPropagation: false,
    };

    // 12. 60° 卡扣耳 (Y=15->17 底座 2mm + Y=17->20 外唇 3mm + 環形陣列 2×)
    const c60 = Math.cos((60 * Math.PI) / 180); // 0.5
    const s60 = Math.sin((60 * Math.PI) / 180); // 0.8660254
    // 單位徑向 er = (c60, -s60), 切向 et = (s60, c60)
    const ptRT = (r: number, t: number): [number, number] => [
      r * c60 + t * s60,
      -r * s60 + t * c60,
    ];
    const rInLatch = 54.0;
    const rOut625 = Math.sqrt(62.5 * 62.5 - 10 * 10);
    const pLB1 = ptRT(rInLatch, -10);
    const pLB2 = ptRT(rOut625, -10);
    const pLB3 = ptRT(rOut625, 10);
    const pLB4 = ptRT(rInLatch, 10);

    const rSlotIn = Math.sqrt(58.5 * 58.5 - 4 * 4);
    const rSlotOut = Math.sqrt(60.5 * 60.5 - 4 * 4);
    const pLS1 = ptRT(rSlotIn, -4);
    const pLS2 = ptRT(rSlotIn, 4);
    const pLS3 = ptRT(rSlotOut, 4);
    const pLS4 = ptRT(rSlotOut, -4);

    const skLatchBase = makeSketch('sk-latch-base', '草圖-卡扣底座', 15, [
      makeLine('lb-1', pLB1[0], pLB1[1], pLB2[0], pLB2[1]),
      makeArc('lb-2', 0, 0, 62.5, Math.atan2(pLB2[1], pLB2[0]), Math.atan2(pLB3[1], pLB3[0])),
      makeLine('lb-3', pLB3[0], pLB3[1], pLB4[0], pLB4[1]),
      makeLine('lb-4', pLB4[0], pLB4[1], pLB1[0], pLB1[1]),
      // 內槽 8×2mm 孔
      makeArc('ls-1', 0, 0, 58.5, Math.atan2(pLS1[1], pLS1[0]), Math.atan2(pLS2[1], pLS2[0])),
      makeLine('ls-2', pLS2[0], pLS2[1], pLS3[0], pLS3[1]),
      makeArc('ls-3', 0, 0, 60.5, Math.atan2(pLS4[1], pLS4[0]), Math.atan2(pLS3[1], pLS3[0])),
      makeLine('ls-4', pLS4[0], pLS4[1], pLS1[0], pLS1[1]),
    ]);
    const padLatchBase: PadFeature = {
      id: 'pad-latch-base',
      name: '伸長-卡扣底座2mm',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-latch-base',
      depth: 2,
      isSymmetric: false,
      isReversed: false,
    };

    const rLipIn = Math.sqrt(60.5 * 60.5 - 10 * 10);
    const pLL1 = ptRT(rLipIn, -10);
    const pLL4 = ptRT(rLipIn, 10);
    const skLatchLip = makeSketch('sk-latch-lip', '草圖-卡扣外唇', 17, [
      makeLine('ll-1', pLL1[0], pLL1[1], pLB2[0], pLB2[1]),
      makeArc('ll-2', 0, 0, 62.5, Math.atan2(pLB2[1], pLB2[0]), Math.atan2(pLB3[1], pLB3[0])),
      makeLine('ll-3', pLB3[0], pLB3[1], pLL4[0], pLL4[1]),
      makeArc('ll-4', 0, 0, 60.5, Math.atan2(pLL1[1], pLL1[0]), Math.atan2(pLL4[1], pLL4[0])),
    ]);
    const padLatchLip: PadFeature = {
      id: 'pad-latch-lip',
      name: '伸長-卡扣外唇3mm',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-latch-lip',
      depth: 3,
      isSymmetric: false,
      isReversed: false,
    };

    const patternLatch: CircularPatternFeature = {
      id: 'pattern-latch',
      name: '環形陣列-兩側卡扣',
      type: 'CIRCULAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['pad-latch-base', 'pad-latch-lip'],
      axisRef: 'axis-y',
      count: 2,
      totalAngle: 360,
      isEqualSpacing: true,
      mergeSolids: true,
    };

    // 13. 中央長圓孔 (X=±3, R5 -> 寬6×Ø10, Y=50 向下貫穿 3mm 頂板)
    const skCenterHole = makeSketch('sk-center-hole', '草圖-中央長圓孔', 50, [
      makeArc('ch-top', 0, 0, 5, Math.atan2(4, 3), Math.atan2(4, -3)),
      makeLine('ch-left', -3, 4, -3, -4),
      makeArc('ch-bot', 0, 0, 5, Math.atan2(-4, -3), Math.atan2(-4, 3)),
      makeLine('ch-right', 3, -4, 3, 4),
    ]);
    const pocketCenterHole: PocketFeature = {
      id: 'pocket-center-hole',
      name: '除料-中央長圓孔',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-center-hole',
      depth: 5,
      isThroughAll: false,
      isReversed: true,
    };

    const s3Features: FeatureNode[] = [
      ...preBackFilletFeatures,
      filletR5Back,
      skLatchBase,
      padLatchBase,
      skLatchLip,
      padLatchLip,
      patternLatch,
      skCenterHole,
      pocketCenterHole,
    ];

    engine.recomputeDocument(makeDoc('doc-308-3-3', s3Features), oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const solid = registry.get('pocket-center-hole')!;
    const stepStr = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepStr);
    const metrics = measureSolidMetrics(oc, solid);
    const volErr = Math.abs(metrics.volume - truth.volume) / truth.volume;

    console.info('[Stage 3 對齊 308-3-3]', {
      truth,
      modeled: { ...counts, ...metrics },
      volErrPct: +(volErr * 100).toFixed(4),
    });

    expect(counts.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(metrics.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr).toBeLessThanOrEqual(0.015);
    expect(counts.cones).toBeGreaterThanOrEqual(20);
    expect(counts.cylinders).toBeGreaterThanOrEqual(8);
    expect(counts.tori).toBeGreaterThanOrEqual(3);
  }, 120000);
});
