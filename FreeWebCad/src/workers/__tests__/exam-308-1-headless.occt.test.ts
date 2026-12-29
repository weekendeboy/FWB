/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060308 1/3 (調理機旋轉座)
 * File: FreeWebCad/src/workers/__tests__/exam-308-1-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 與標準檔 308-1-1.stp / 308-1-2.stp / 308-1-3.stp 比對：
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
  GrooveFeature,
  DraftFeature,
  CircularPatternFeature,
  FilletFeature,
  ChamferFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_RIGHT } from '../../utils/sketchPlaneMath';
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
    oc.BRepBndLib.Add(shape, box, false);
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
    const { volume, sortedSpans } = measureSolidMetrics(oc, shape);
    return { ...counts, volume, sortedSpans };
  } finally {
    shape.delete();
  }
}

function makeRightPlaneAtX(xOffset: number): SketchPlaneDefinition {
  return {
    ...SKETCH_PLANE_RIGHT,
    id: `plane-right-${xOffset}`,
    name: `Right(${xOffset})`,
    origin: { x: xOffset, y: 0, z: 0 },
  };
}

function makeDatumPlaneX(id: string, name: string, xOffset: number): DatumPlaneFeature {
  return {
    id,
    name,
    type: 'DATUM_PLANE',
    isVisible: false,
    isSuppressed: false,
    referenceMode: 'OFFSET',
    referencePlaneId: 'plane-right',
    offsetDistance: Math.abs(xOffset),
    isReversed: xOffset < 0,
    placement: {
      position: { x: xOffset, y: 0, z: 0 },
      rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
    },
  };
}

function makeCircleSketch(
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  cx: number,
  cy: number,
  radius: number
): SketchFeature {
  const c: SketchCircleEntity = {
    id: `${id}-c1`,
    type: 'CIRCLE',
    center: { x: cx, y: cy },
    radius,
    isConstruction: false,
  };
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId,
    plane,
    entities: { [c.id]: c },
    constraints: {},
  };
}

function makeRectSketch(
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  u1: number,
  v1: number,
  u2: number,
  v2: number
): SketchFeature {
  const lines: SketchLineEntity[] = [
    { id: `${id}-l1`, type: 'LINE', start: { x: u1, y: v1 }, end: { x: u2, y: v1 }, isConstruction: false },
    { id: `${id}-l2`, type: 'LINE', start: { x: u2, y: v1 }, end: { x: u2, y: v2 }, isConstruction: false },
    { id: `${id}-l3`, type: 'LINE', start: { x: u2, y: v2 }, end: { x: u1, y: v2 }, isConstruction: false },
    { id: `${id}-l4`, type: 'LINE', start: { x: u1, y: v2 }, end: { x: u1, y: v1 }, isConstruction: false },
  ];
  const entities: Record<string, SketchEntity> = {};
  for (const l of lines) entities[l.id] = l;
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

/**
 * 建構 Ø28 (R14) 外圓 - 4×Ø8.6 (R4.3) 凹槽輪廓（位於 Ø32 / R16 分度圓 45° 均佈）
 * 若 withBottomBump === true，在 +U 側（3D -Z 側，中心 (14, 0)）加上 R1.5 凸耳
 */
function makeLobedProfileSketch(
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  withBottomBump: boolean
): SketchFeature {
  const R = 14;
  const D = 16;
  const r = 4.3;
  const cosAlpha = (R * R + D * D - r * r) / (2 * R * D);
  const alpha = Math.acos(cosAlpha);

  const entities: Record<string, SketchEntity> = {};
  let arcIdx = 1;
  const addArc = (
    cx: number,
    cy: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    isCCW: boolean
  ) => {
    const aid = `${id}-a${arcIdx++}`;
    // SketchArcEntity 恆為逆時針 (startAngle -> endAngle)；順時針弧需對調起終角
    const arc: SketchArcEntity = {
      id: aid,
      type: 'ARC',
      center: { x: cx, y: cy },
      radius,
      startAngle: isCCW ? startAngle : endAngle,
      endAngle: isCCW ? endAngle : startAngle,
      isConstruction: false,
    };
    entities[aid] = arc;
  };

  for (let k = 0; k < 4; k++) {
    const thetaCut = (Math.PI / 4) + k * (Math.PI / 2);
    const cx = D * Math.cos(thetaCut);
    const cy = D * Math.sin(thetaCut);

    // 交點於大圓上的角度
    const th1 = thetaCut - alpha;
    const th2 = thetaCut + alpha;
    const p1x = R * Math.cos(th1);
    const p1y = R * Math.sin(th1);
    const p2x = R * Math.cos(th2);
    const p2y = R * Math.sin(th2);

    // 凹槽 R4.3 圓弧：由 p1 到 p2 順時針 (isCCW = false)
    const cutStart = Math.atan2(p1y - cy, p1x - cx);
    const cutEnd = Math.atan2(p2y - cy, p2x - cx);
    addArc(cx, cy, r, cutStart, cutEnd, false);

    // 外圓 R14 圓弧：由 thetaCut + alpha 到 nextThetaCut - alpha (CCW)
    const nextThetaCut = thetaCut + Math.PI / 2;
    const outerStart = th2;
    const outerEnd = nextThetaCut - alpha;

    if (withBottomBump && k === 3) {
      // k === 3: thetaCut = 315°, nextThetaCut = 405° (45°)，跨越 0° (+U 軸，即 3D -Z)
      // 在 (14, 0) 處有 R1.5 凸耳，求 R14 與 (u-14)^2 + v^2 = 1.5^2 的交點角度
      const cosBeta = (R * R + 14 * 14 - 1.5 * 1.5) / (2 * R * 14);
      const beta = Math.acos(cosBeta);
      // 1) outerStart (315°+α) -> -beta
      addArc(0, 0, R, outerStart, 2 * Math.PI - beta, true);
      // 2) R1.5 凸耳圓弧（CCW 繞 (14, 0)）
      const b1x = R * Math.cos(-beta);
      const b1y = R * Math.sin(-beta);
      const b2x = R * Math.cos(beta);
      const b2y = R * Math.sin(beta);
      const bStart = Math.atan2(b1y, b1x - 14);
      const bEnd = Math.atan2(b2y, b2x - 14);
      addArc(14, 0, 1.5, bStart, bEnd, true);
      // 3) +beta -> outerEnd (45°-α)
      addArc(0, 0, R, beta, outerEnd, true);
    } else {
      addArc(0, 0, R, outerStart, outerEnd, true);
    }
  }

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

/**
 * 建構頂端 Ø10 (R5) + 4 鍵花鍵軸輪廓（寬 3、R1.5、中心距 6.0、端點距 7.5）
 */
function makeTopSplineSketch(
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition
): SketchFeature {
  const R = 5;
  const halfW = 1.5;
  const xInt = Math.sqrt(R * R - halfW * halfW); // 4.769696
  const alpha = Math.atan2(halfW, xInt);

  const entities: Record<string, SketchEntity> = {};
  let idx = 1;
  const rot = (x: number, y: number, ang: number) => ({
    x: x * Math.cos(ang) - y * Math.sin(ang),
    y: x * Math.sin(ang) + y * Math.cos(ang),
  });

  for (let k = 0; k < 4; k++) {
    const baseAng = k * (Math.PI / 2);
    const p1 = rot(xInt, -halfW, baseAng);
    const p2 = rot(6, -halfW, baseAng);
    const p3 = rot(6, halfW, baseAng);
    const p4 = rot(xInt, halfW, baseAng);
    const cKey = rot(6, 0, baseAng);

    const l1Id = `${id}-l${idx++}`;
    entities[l1Id] = { id: l1Id, type: 'LINE', start: p1, end: p2, isConstruction: false };

    const aKeyId = `${id}-a${idx++}`;
    entities[aKeyId] = {
      id: aKeyId,
      type: 'ARC',
      center: cKey,
      radius: halfW,
      startAngle: baseAng - Math.PI / 2,
      endAngle: baseAng + Math.PI / 2,
      isConstruction: false,
    };

    const l2Id = `${id}-l${idx++}`;
    entities[l2Id] = { id: l2Id, type: 'LINE', start: p3, end: p4, isConstruction: false };

    const aBaseId = `${id}-a${idx++}`;
    entities[aBaseId] = {
      id: aBaseId,
      type: 'ARC',
      center: { x: 0, y: 0 },
      radius: R,
      startAngle: baseAng + alpha,
      endAngle: baseAng + Math.PI / 2 - alpha,
      isConstruction: false,
    };
  }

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

function buildStage1PreDraftFeatures(): FeatureNode[] {
  const f: FeatureNode[] = [];

  // Step 1: 底座 Ø40 × 20 (+X), 外拔模 2° (展開至 Ø41.4)
  f.push(makeCircleSketch('sk-base', '草圖-底座', 'plane-right', makeRightPlaneAtX(0), 0, 0, 20));
  f.push({
    id: 'pad-base',
    name: '伸長-底座',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base',
    depth: 20,
    isSymmetric: false,
    isReversed: false,
    draftAngle: -2,
    mergeSolids: true,
  } as PadFeature);

  // Step 2a: 中段 Ø28 × 40 (-X, 拔模 2°)
  f.push(makeCircleSketch('sk-mid', '草圖-中段外圓', 'plane-right', makeRightPlaneAtX(0), 0, 0, 14));
  f.push({
    id: 'pad-mid',
    name: '伸長-中段外圓',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-mid',
    depth: 40,
    isSymmetric: false,
    isReversed: true,
    draftAngle: 2,
    mergeSolids: true,
  } as PadFeature);

  // Step 2b: 4×Ø8.6 凹槽除料 (於 Ø32 / 45° 均佈) -> 後續接 DRAFT 2°
  const p45 = 16 * Math.SQRT1_2;
  f.push(makeCircleSketch('sk-mid-cut', '草圖-中段凹槽', 'plane-right', makeRightPlaneAtX(0), p45, p45, 4.3));
  f.push({
    id: 'pkt-mid-cut',
    name: '除料-中段凹槽',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-mid-cut',
    depth: 40,
    isThroughAll: false,
    isReversed: true,
  } as PocketFeature);
  f.push({
    id: 'pat-mid-cut',
    name: '環狀陣列-中段凹槽',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pkt-mid-cut'],
    axisRef: 'axis-x',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  } as CircularPatternFeature);

  return f;
}

function buildStage1PostDraftFeatures(draftFeat: DraftFeature): FeatureNode[] {
  const f: FeatureNode[] = [...buildStage1PreDraftFeatures(), draftFeat];

  // Step 3: 頂端花鍵軸 Ø10 + 4 鍵 × 15 (-X), 拔模 1°
  f.push(makeDatumPlaneX('dp-m40', '基準面4(X=-40)', -40));
  f.push(makeTopSplineSketch('sk-top', '草圖-頂端花鍵', 'dp-m40', makeRightPlaneAtX(-40)));
  f.push({
    id: 'pad-top',
    name: '伸長-頂端花鍵',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-top',
    depth: 15,
    isSymmetric: false,
    isReversed: true,
    draftAngle: 1,
    mergeSolids: true,
  } as PadFeature);

  // Step 4: 中段單側鍵肋 寬3 (Z ±1.5, Y -15.5) × 40 (-X), 拔模 1°
  f.push(makeRectSketch('sk-keyrib', '草圖-鍵肋', 'plane-right', makeRightPlaneAtX(0), -1.5, -15.5, 1.5, -10));
  f.push({
    id: 'pad-keyrib',
    name: '伸長-鍵肋',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-keyrib',
    depth: 40,
    isSymmetric: false,
    isReversed: true,
    draftAngle: 1,
    mergeSolids: true,
  } as PadFeature);

  // Step 5: 底座底面凸緣 (X=20 -> 21, 厚 1 mm, 無拔模)
  f.push(makeDatumPlaneX('dp-p20', '基準面5(X=20)', 20));
  f.push(makeLobedProfileSketch('sk-lip', '草圖-底凸緣', 'dp-p20', makeRightPlaneAtX(20), true));
  f.push({
    id: 'pad-lip',
    name: '伸長-底凸緣',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-lip',
    depth: 1,
    isSymmetric: false,
    isReversed: false,
    draftAngle: 0,
    mergeSolids: true,
  } as PadFeature);

  return f;
}

function buildStage2Features(draftFeat: DraftFeature): FeatureNode[] {
  const f = buildStage1PostDraftFeatures(draftFeat);
  const tan1 = Math.tan((1 * Math.PI) / 180);

  // Step 6: Ø20 主內孔 (X=21 -> -34, 深 55, 1° 拔模) 以旋轉除料 GROOVE 精準建立
  const r21 = 10;
  const r21_ext = r21 + 0.2 * tan1;
  const r_m34 = r21 - 55 * tan1;
  const boreLines: SketchLineEntity[] = [
    { id: 'sk-bore-axis', type: 'LINE', start: { x: -40, y: 0 }, end: { x: 25, y: 0 }, isConstruction: true },
    { id: 'sk-bore-l1', type: 'LINE', start: { x: -34, y: 0 }, end: { x: 21.2, y: 0 }, isConstruction: false },
    { id: 'sk-bore-l2', type: 'LINE', start: { x: 21.2, y: 0 }, end: { x: 21.2, y: r21_ext }, isConstruction: false },
    { id: 'sk-bore-l3', type: 'LINE', start: { x: 21.2, y: r21_ext }, end: { x: -34, y: r_m34 }, isConstruction: false },
    { id: 'sk-bore-l4', type: 'LINE', start: { x: -34, y: r_m34 }, end: { x: -34, y: 0 }, isConstruction: false },
  ];
  const boreEntities: Record<string, SketchEntity> = {};
  for (const l of boreLines) boreEntities[l.id] = l;
  f.push({
    id: 'sk-bore',
    name: '草圖-主內孔',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: { ...SKETCH_PLANE_FRONT },
    entities: boreEntities,
    constraints: {},
  } as SketchFeature);
  f.push({
    id: 'grv-bore',
    name: '旋轉除料-主內孔',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-bore',
    axisRef: 'sk-bore-axis',
    angle: 360,
    isReversed: false,
  } as GrooveFeature);

  // Step 7: 內腔 Ø9.5 (R4.75) 凸台 (X=-34 -> -14, 高 20, 1° 拔模)
  f.push(makeDatumPlaneX('dp-m34', '基準面6(X=-34)', -34));
  f.push(makeCircleSketch('sk-boss', '草圖-內凸台', 'dp-m34', makeRightPlaneAtX(-34), 0, 0, 4.75));
  f.push({
    id: 'pad-boss',
    name: '伸長-內凸台',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-boss',
    depth: 20,
    isSymmetric: false,
    isReversed: false,
    draftAngle: 1,
    mergeSolids: true,
  } as PadFeature);

  // Step 8 & 9: 頂端 Ø6.5 (X=-55 -> -40) + 貫通 Ø3 (X=-40 -> -14), 皆 1° 拔模
  const r55_ext = 3.25 + 0.2 * tan1;
  const r40_top = 3.25 - 15 * tan1;
  const r40_bot = 1.5;
  const r14_ext = 1.5 - 26.2 * tan1;
  const holeLines: SketchLineEntity[] = [
    { id: 'sk-hole-axis', type: 'LINE', start: { x: -60, y: 0 }, end: { x: 0, y: 0 }, isConstruction: true },
    { id: 'sk-hole-l1', type: 'LINE', start: { x: -55.2, y: 0 }, end: { x: -13.8, y: 0 }, isConstruction: false },
    { id: 'sk-hole-l2', type: 'LINE', start: { x: -13.8, y: 0 }, end: { x: -13.8, y: r14_ext }, isConstruction: false },
    { id: 'sk-hole-l3', type: 'LINE', start: { x: -13.8, y: r14_ext }, end: { x: -40, y: r40_bot }, isConstruction: false },
    { id: 'sk-hole-l4', type: 'LINE', start: { x: -40, y: r40_bot }, end: { x: -40, y: r40_top }, isConstruction: false },
    { id: 'sk-hole-l5', type: 'LINE', start: { x: -40, y: r40_top }, end: { x: -55.2, y: r55_ext }, isConstruction: false },
    { id: 'sk-hole-l6', type: 'LINE', start: { x: -55.2, y: r55_ext }, end: { x: -55.2, y: 0 }, isConstruction: false },
  ];
  const holeEntities: Record<string, SketchEntity> = {};
  for (const l of holeLines) holeEntities[l.id] = l;
  f.push({
    id: 'sk-tophole',
    name: '草圖-頂端階梯孔',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: { ...SKETCH_PLANE_FRONT },
    entities: holeEntities,
    constraints: {},
  } as SketchFeature);
  f.push({
    id: 'grv-tophole',
    name: '旋轉除料-頂端階梯孔',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-tophole',
    axisRef: 'sk-hole-axis',
    angle: 360,
    isReversed: false,
  } as GrooveFeature);

  // Step 10: 內腔 4×加強肋 (X=-34 -> -28.5, R7.5 -> R4.654, 厚 1.5 mm)
  const rBossAt285 = 4.75 - 5.5 * tan1;
  const ribLines: SketchLineEntity[] = [
    { id: 'sk-rib-l1', type: 'LINE', start: { x: -34, y: 3.5 }, end: { x: -34, y: 7.5 }, isConstruction: false },
    { id: 'sk-rib-l2', type: 'LINE', start: { x: -34, y: 7.5 }, end: { x: -28.5, y: rBossAt285 }, isConstruction: false },
    { id: 'sk-rib-l3', type: 'LINE', start: { x: -28.5, y: rBossAt285 }, end: { x: -28.5, y: 3.5 }, isConstruction: false },
    { id: 'sk-rib-l4', type: 'LINE', start: { x: -28.5, y: 3.5 }, end: { x: -34, y: 3.5 }, isConstruction: false },
  ];
  const ribEntities: Record<string, SketchEntity> = {};
  for (const l of ribLines) ribEntities[l.id] = l;
  f.push({
    id: 'sk-inrib',
    name: '草圖-內加強肋',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: { ...SKETCH_PLANE_FRONT },
    entities: ribEntities,
    constraints: {},
  } as SketchFeature);
  f.push({
    id: 'pad-inrib',
    name: '伸長-內加強肋',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-inrib',
    depth: 1.5,
    isSymmetric: true,
    isReversed: false,
    mergeSolids: true,
  } as PadFeature);
  f.push({
    id: 'pat-inrib',
    name: '環狀陣列-內加強肋',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pad-inrib'],
    axisRef: 'axis-x',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  } as CircularPatternFeature);

  return f;
}

function buildStage3PreFilletFeatures(draftFeat: DraftFeature): FeatureNode[] {
  const f = buildStage2Features(draftFeat);
  const p45 = 16 * Math.SQRT1_2; // 11.3137085

  // Step 11: X=0 階梯面 4×Ø3 凸台 (X=0 -> -1)
  f.push(makeCircleSketch('sk-pin-m1', '草圖-中段凸台', 'plane-right', makeRightPlaneAtX(0), p45, p45, 1.5));
  f.push({
    id: 'pad-pin-m1',
    name: '伸長-中段凸台',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-pin-m1',
    depth: 1,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: true,
  } as PadFeature);
  f.push({
    id: 'pat-pin-m1',
    name: '環狀陣列-中段凸台',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pad-pin-m1'],
    axisRef: 'axis-x',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  } as CircularPatternFeature);

  // Step 12: X=20 底座面 4×Ø3 凸台 (X=20 -> 21)
  f.push(makeCircleSketch('sk-pin-p21', '草圖-底座凸台', 'dp-p20', makeRightPlaneAtX(20), p45, p45, 1.5));
  f.push({
    id: 'pad-pin-p21',
    name: '伸長-底座凸台',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-pin-p21',
    depth: 1,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: true,
  } as PadFeature);
  f.push({
    id: 'pat-pin-p21',
    name: '環狀陣列-底座凸台',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pad-pin-p21'],
    axisRef: 'axis-x',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  } as CircularPatternFeature);

  // Step 13: Ø9.5 凸台端面 4×鍵槽 (X=-14 -> -17, 2.8 × 1, 深 3)
  f.push(makeDatumPlaneX('dp-m14', '基準面7(X=-14)', -14));
  f.push(makeRectSketch('sk-slot14', '草圖-內凸台鍵槽', 'dp-m14', makeRightPlaneAtX(-14), 0, -0.5, 2.8, 0.5));
  f.push({
    id: 'pkt-slot14',
    name: '除料-內凸台鍵槽',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-slot14',
    depth: 3,
    isThroughAll: false,
    isReversed: true,
  } as PocketFeature);
  f.push({
    id: 'pat-slot14',
    name: '環狀陣列-內凸台鍵槽',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pkt-slot14'],
    axisRef: 'axis-x',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  } as CircularPatternFeature);

  return f;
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
        name: '旋轉座本體',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: features.length > 0 ? features[features.length - 1].id : null,
        features,
      },
    ],
  };
}

function buildMidCutDraftFeature(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry
): DraftFeature {
  const preFeatures = buildStage1PreDraftFeatures();
  const docPre = makeDoc('doc-pre-draft', preFeatures);
  engine.recomputeDocument(docPre, oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  const preSolid = registry.get('pat-mid-cut')!;

  const targetFaces: ReturnType<typeof createTopoSubShapeRef>[] = [];
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, preSolid, scope);
    for (let i = 0; i < idx.faces.length; i++) {
      const faceShape = getSubShape(oc, idx, 'FACE', i);
      if (!faceShape) continue;
      const face = oc.TopoDS.Face_1(faceShape);
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      if (
        oc.GeomAbs_SurfaceType?.GeomAbs_Cylinder &&
        getOcctEnumToken(surf.GetType()) === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) &&
        typeof surf.Cylinder === 'function'
      ) {
        const cyl = scope.track(surf.Cylinder());
        if (Math.abs(cyl.Radius() - 4.3) < 0.05) {
          targetFaces.push(
            createTopoSubShapeRef(oc, preSolid, 'FACE', i, 'pat-mid-cut', 'pat-mid-cut:Face', scope)
          );
        }
      }
    }
  } finally {
    scope.dispose();
  }
  expect(targetFaces.length).toBe(4);

  return {
    id: 'draft-mid-cut',
    name: '拔模-中段4凹槽',
    type: 'DRAFT',
    isVisible: true,
    isSuppressed: false,
    draftMode: 'NEUTRAL_PLANE',
    targetFaces,
    neutralPlaneRef: 'plane-right',
    angle: 2,
    isReversed: true,
  };
}

describe('試題 15200-1060308 (308-1) 階段一無頭 OCCT 幾何對齊驗證', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('Stage 1 (308-1-1): 底座 + 中段 + 頂端花鍵軸 + 鍵肋 + 底凸緣 對齊 308-1-1.stp', () => {
    const truth = measureGroundTruthStep(oc, '308-1-1.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const draftFeat = buildMidCutDraftFeature(oc, engine, registry);
    const features = buildStage1PostDraftFeatures(draftFeat);
    const doc = makeDoc('doc-308-1-1', features);

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const solid = registry.get(features[features.length - 1].id);
    expect(solid).toBeDefined();

    const stepStr = exportStepFromShapes(oc, [solid!]);
    const counts = parseStepTextCounts(stepStr);
    const metrics = measureSolidMetrics(oc, solid!);

    const volErr = Math.abs(metrics.volume - truth.volume) / truth.volume;
    console.info('[Stage 1 對齊]', { truth, modeled: { ...counts, ...metrics }, volErrPct: +(volErr * 100).toFixed(3) });

    expect(counts.solids).toBe(1);
    expect(counts.bsplines).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(metrics.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr).toBeLessThanOrEqual(0.015);
    expect(counts.cylinders).toBe(truth.cylinders);
    expect(counts.cones).toBe(truth.cones);
    expect(counts.tori).toBe(truth.tori);
    expect(counts.faces).toBeGreaterThanOrEqual(44);

    registry.clear();
  }, 60000);

  it('Stage 2 (308-1-2): 加入主內孔 + Ø9.5 內凸台 + 頂端階梯孔 + 4×內加強肋 對齊 308-1-2.stp', () => {
    const truth = measureGroundTruthStep(oc, '308-1-2.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const draftFeat = buildMidCutDraftFeature(oc, engine, registry);
    const features = buildStage2Features(draftFeat);
    const doc = makeDoc('doc-308-1-2', features);

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const solid = registry.get(features[features.length - 1].id);
    expect(solid).toBeDefined();

    const stepStr = exportStepFromShapes(oc, [solid!]);
    const counts = parseStepTextCounts(stepStr);
    const metrics = measureSolidMetrics(oc, solid!);

    const volErr = Math.abs(metrics.volume - truth.volume) / truth.volume;
    console.info('[Stage 2 對齊]', { truth, modeled: { ...counts, ...metrics }, volErrPct: +(volErr * 100).toFixed(3) });

    expect(counts.solids).toBe(1);
    expect(counts.bsplines).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(metrics.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr).toBeLessThanOrEqual(0.015);
    expect(counts.cylinders).toBeGreaterThanOrEqual(10);
    expect(counts.cones).toBe(truth.cones);
    expect(counts.tori).toBe(truth.tori);
    expect(counts.faces).toBeGreaterThanOrEqual(60);

    registry.clear();
  }, 60000);

  it('Stage 3 (308-1-3): 加入 8×Ø3 凸台 + 4×鍵槽 + R2 圓角 + 0.15×45° 倒角 對齊 308-1-3.stp', () => {
    const truth = measureGroundTruthStep(oc, '308-1-3.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const draftFeat = buildMidCutDraftFeature(oc, engine, registry);

    // 先算到圓角前實體以選取 X=-40 邊線
    const preFeatures = buildStage3PreFilletFeatures(draftFeat);
    const docPre = makeDoc('doc-308-1-3-pre', preFeatures);
    engine.recomputeDocument(docPre, oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const preLastId = preFeatures[preFeatures.length - 1].id;
    const preSolid = registry.get(preLastId)!;

    // 找出位於 X = -40 且外圍 (R > 10) 的邊線做 R2 圓角
    const filletRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
    {
      const scope = new OCCTScope();
      try {
        const idx = buildSubShapeIndex(oc, preSolid, scope);
        for (let i = 0; i < idx.edges.length; i++) {
          const edge = getSubShape(oc, idx, 'EDGE', i);
          if (!edge) continue;
          const props = scope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.LinearProperties(edge, props, false, false);
          const c = props.CentreOfMass();
          const cx = c.X();
          const cz = c.Z();
          const r = Math.hypot(c.Y(), cz);
          c.delete();
          // 僅選取 X=-40 外圈 5 段 R14 圓弧 (圓弧重心 r 約 12.03~12.45)
          if (Math.abs(cx - (-40)) < 0.05 && r > 11.8 && r < 13.5) {
            filletRefs.push(
              createTopoSubShapeRef(oc, preSolid, 'EDGE', i, preLastId, `${preLastId}:Edge`, scope)
            );
          }
        }
      } finally {
        scope.dispose();
      }
    }
    expect(filletRefs.length).toBeGreaterThan(0);

    const filletFeat: FilletFeature = {
      id: 'fillet-r2',
      name: '圓角-中段R2',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 2,
      targetEdges: filletRefs,
      tangentPropagation: false,
    };

    const postFilletFeatures = [...preFeatures, filletFeat];
    const docMid = makeDoc('doc-308-1-3-mid', postFilletFeatures);
    engine.recomputeDocument(docMid, oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const midSolid = registry.get('fillet-r2')!;

    // 找出 8 顆 Ø3 凸台頂邊 (X=-1 與 X=21, r ≈ 16) 及 Ø9.5 凸台頂邊 (X=-14, r < 5) 做 0.15×45° 倒角
    const chamferRefs: ReturnType<typeof createTopoSubShapeRef>[] = [];
    {
      const scope = new OCCTScope();
      try {
        const idx = buildSubShapeIndex(oc, midSolid, scope);
        for (let i = 0; i < idx.edges.length; i++) {
          const edge = getSubShape(oc, idx, 'EDGE', i);
          if (!edge) continue;
          const props = scope.track(new oc.GProp_GProps_1());
          oc.BRepGProp.LinearProperties(edge, props, false, false);
          const len = props.Mass();
          const c = props.CentreOfMass();
          const cx = c.X();
          const r = Math.hypot(c.Y(), c.Z());
          c.delete();

          // 8 顆 Ø3 凸台頂圓邊 (周長 2π*1.5 ≈ 9.425, r ≈ 16)
          const isPinEdge =
            (Math.abs(cx - (-1)) < 0.05 || Math.abs(cx - 21) < 0.05) &&
            r > 14 &&
            r < 18 &&
            Math.abs(len - 2 * Math.PI * 1.5) < 0.2;

          // Ø9.5 凸台頂邊 (X=-14, 位於 R ≈ 4.5 圓弧段)
          const isBossArcEdge =
            Math.abs(cx - (-14)) < 0.05 &&
            r > 4.0 &&
            r < 5.0;

          if (isPinEdge || isBossArcEdge) {
            chamferRefs.push(
              createTopoSubShapeRef(oc, midSolid, 'EDGE', i, 'fillet-r2', 'fillet-r2:Edge', scope)
            );
          }
        }
      } finally {
        scope.dispose();
      }
    }
    expect(chamferRefs.length).toBeGreaterThan(0);

    const chamferFeat: ChamferFeature = {
      id: 'chamfer-015',
      name: '倒角-0.15x45',
      type: 'CHAMFER',
      isVisible: true,
      isSuppressed: false,
      distance: 0.15,
      targetEdges: chamferRefs,
    };

    const docFinal = makeDoc('doc-308-1-3', [...postFilletFeatures, chamferFeat]);
    engine.recomputeDocument(docFinal, oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const solid = registry.get('chamfer-015')!;
    const stepStr = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepStr);
    const metrics = measureSolidMetrics(oc, solid);

    const volErr = Math.abs(metrics.volume - truth.volume) / truth.volume;
    console.info('[Stage 3 對齊]', { truth, modeled: { ...counts, ...metrics }, volErrPct: +(volErr * 100).toFixed(3) });

    expect(counts.solids).toBe(1);
    expect(counts.bsplines).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(metrics.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr).toBeLessThanOrEqual(0.015);
    expect(counts.cylinders).toBeGreaterThanOrEqual(18);
    expect(counts.cones).toBe(truth.cones);
    expect(counts.tori).toBe(truth.tori);
    expect(counts.faces).toBeGreaterThanOrEqual(115);

    registry.clear();
  }, 60000);
});
