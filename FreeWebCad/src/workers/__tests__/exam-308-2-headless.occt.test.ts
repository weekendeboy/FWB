/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060308 2/3 (調理機旋轉切刀)
 * File: FreeWebCad/src/workers/__tests__/exam-308-2-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 與標準檔 308-2-1.stp / 308-2-2.stp 比對：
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
  LoftFeature,
  CircularPatternFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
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

function makeFrontPlaneAtZ(zOffset: number): SketchPlaneDefinition {
  return {
    ...SKETCH_PLANE_FRONT,
    origin: { x: 0, y: 0, z: zOffset },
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
    supportPlaneId: plane.id ?? 'plane-front',
    plane,
    entities,
    constraints: {},
  };
}

function makeDoc(id: string, features: FeatureNode[]): DocumentTree {
  return {
    id,
    name: '調理機旋轉切刀-308-2',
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

function circleCenterFromTwoPoints(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  radius: number,
  pickRightSide: boolean
): { x: number; y: number } {
  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const d = Math.hypot(dx, dy);
  const h = Math.sqrt(Math.max(0, radius * radius - (d / 2) * (d / 2)));
  const nx = -dy / d;
  const ny = dx / d;
  const sign = pickRightSide ? -1 : 1;
  return { x: mx + sign * h * nx, y: my + sign * h * ny };
}

function circleIntersections(
  c1: { x: number; y: number; r: number },
  c2: { x: number; y: number; r: number }
): Array<{ x: number; y: number }> {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (d > c1.r + c2.r + 1e-9 || d < Math.abs(c1.r - c2.r) - 1e-9 || d < 1e-9) return [];
  const a = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, c1.r * c1.r - a * a));
  const px = c1.x + (a * dx) / d;
  const py = c1.y + (a * dy) / d;
  return [
    { x: px + (h * -dy) / d, y: py + (h * dx) / d },
    { x: px - (h * -dy) / d, y: py - (h * dx) / d },
  ];
}

function buildStage1Features(): FeatureNode[] {
  const deg = Math.PI / 180;

  // 1. 基礎輪廓關鍵點
  const pTopLeft = { x: -45, y: 23 };
  const pTopRight = { x: -38, y: 23 };

  // 底部 10° 5mm 階梯段
  const pStepRight = { x: -10, y: -Math.sqrt(22 * 22 - 10 * 10) };
  const pStepLeft = {
    x: pStepRight.x - 5 * Math.cos(10 * deg),
    y: pStepRight.y + 5 * Math.sin(10 * deg),
  };

  // 外側 R55 圓心 (pTopLeft -> pStepLeft CCW，圓心在右側)
  const cR55 = circleCenterFromTwoPoints(pTopLeft, pStepLeft, 55, false);

  // 內側 R5 圓角 (X = -23.5，與 Ø44/R22 外切)
  const cR5Inner = { x: -23.5, y: Math.sqrt(27 * 27 - 23.5 * 23.5) };
  const p22to5 = { x: cR5Inner.x * (22 / 27), y: cR5Inner.y * (22 / 27) };

  // 內側 R30 圓弧 (過 pTopRight=(-38,23)，與 R5 內切於兩心距離 30-5=25)
  const cR30Candidates = circleIntersections(
    { x: pTopRight.x, y: pTopRight.y, r: 30 },
    { x: cR5Inner.x, y: cR5Inner.y, r: 25 }
  );
  // 選取位於右上方的圓心 (-10.303, 34.528)
  const cR30 = cR30Candidates[0].y > cR30Candidates[1].y ? cR30Candidates[0] : cR30Candidates[1];
  const p5to30 = {
    x: cR30.x + (cR5Inner.x - cR30.x) * (30 / 25),
    y: cR30.y + (cR5Inner.y - cR30.y) * (30 / 25),
  };

  const aR55Start = Math.atan2(pTopLeft.y - cR55.y, pTopLeft.x - cR55.x);
  const aR55End = Math.atan2(pStepLeft.y - cR55.y, pStepLeft.x - cR55.x);

  const aR22Start = Math.atan2(pStepRight.y, pStepRight.x);
  const aR22End = Math.atan2(p22to5.y, p22to5.x);

  const aR5InStart = Math.atan2(p22to5.y - cR5Inner.y, p22to5.x - cR5Inner.x);
  const aR5InEnd = Math.atan2(p5to30.y - cR5Inner.y, p5to30.x - cR5Inner.x);

  const aR30Start = Math.atan2(p5to30.y - cR30.y, p5to30.x - cR30.x);
  const aR30End = Math.atan2(pTopRight.y - cR30.y, pTopRight.x - cR30.x);

  const skBase = makeSketch('sk-base', '草圖1-刀片主輪廓', SKETCH_PLANE_FRONT, [
    makeLine('b-top', pTopRight.x, pTopRight.y, pTopLeft.x, pTopLeft.y),
    makeArc('b-r55', cR55.x, cR55.y, 55, aR55Start, aR55End, true),
    makeLine('b-step', pStepLeft.x, pStepLeft.y, pStepRight.x, pStepRight.y),
    makeArc('b-r22', 0, 0, 22, aR22Start, aR22End, true),
    makeArc('b-r5in', cR5Inner.x, cR5Inner.y, 5, aR5InStart, aR5InEnd, false),
    makeArc('b-r30', cR30.x, cR30.y, 30, aR30Start, aR30End, false),
  ]);

  const padBase: PadFeature = {
    id: 'pad-base',
    name: '伸長填料-0.75',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base',
    depth: 0.75,
    isSymmetric: false,
    isReversed: false,
  };

  // 2. 尖端 5° + R5 除料 (Slide 2)
  // 5° 斜線從 (-45, 23) 往右下傾斜 -5°，R5 圓心距離該直線 5mm 且與 R30 (距離 35) 相切
  const dir5 = { x: Math.cos(-5 * deg), y: Math.sin(-5 * deg) };
  const n5Down = { x: -dir5.y, y: dir5.x }; // (-sin(-5°), cos(-5°)) 指向上方，取反指向下方
  const linePt = { x: pTopLeft.x - 5 * n5Down.x, y: pTopLeft.y - 5 * n5Down.y };
  // 解線與圓 (cR30, r=35) 交點：|linePt + t*dir5 - cR30|^2 = 35^2
  const vx = linePt.x - cR30.x;
  const vy = linePt.y - cR30.y;
  const B = 2 * (vx * dir5.x + vy * dir5.y);
  const C = vx * vx + vy * vy - 35 * 35;
  const disc = Math.sqrt(Math.max(0, B * B - 4 * C));
  const t1 = (-B - disc) / 2;
  const t2 = (-B + disc) / 2;
  const tPick = Math.abs(t1) < Math.abs(t2) ? t1 : t2;
  const cR5Tip = { x: linePt.x + tPick * dir5.x, y: linePt.y + tPick * dir5.y };

  // 切點：與 5° 線切點 pTipLine、與 R30 切點 pTipR30
  const pTipLine = { x: cR5Tip.x + 5 * n5Down.x, y: cR5Tip.y + 5 * n5Down.y };
  const pTipR30 = {
    x: cR30.x + (cR5Tip.x - cR30.x) * (30 / 35),
    y: cR30.y + (cR5Tip.y - cR30.y) * (30 / 35),
  };

  const aTipStart = Math.atan2(pTipR30.y - cR5Tip.y, pTipR30.x - cR5Tip.x);
  const aTipEnd = Math.atan2(pTipLine.y - cR5Tip.y, pTipLine.x - cR5Tip.x);

  // 封閉除料外框：從 (-45, 23) -> pTipLine -> R5 弧 (CW) -> pTipR30 -> 外擴安全頂點 (-35, 25) -> (-45, 25) -> (-45, 23)
  const skTipCut = makeSketch('sk-tip-cut', '草圖2-刀尖R5與5度除料', SKETCH_PLANE_FRONT, [
    makeLine('tc-1', pTopLeft.x, pTopLeft.y, pTipLine.x, pTipLine.y),
    makeArc('tc-arc', cR5Tip.x, cR5Tip.y, 5, aTipEnd, aTipStart, false),
    makeLine('tc-2', pTipR30.x, pTipR30.y, -35, 25),
    makeLine('tc-3', -35, 25, -45, 25),
    makeLine('tc-4', -45, 25, pTopLeft.x, pTopLeft.y),
  ]);

  const pocketTip: PocketFeature = {
    id: 'pocket-tip',
    name: '伸長除料-刀尖R5',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-tip-cut',
    depth: 2,
    isThroughAll: true,
    isSymmetric: true,
    isReversed: false,
  };

  // 3. 基準面4 (Z = 0.25，對應標準 .step 實測 0.50mm 開鋒深度) + 放樣除料開鋒 (Slides 3 & 4)
  const datumBevel: DatumPlaneFeature = {
    id: 'datum-bevel',
    name: '基準面4-開鋒底面',
    type: 'DATUM_PLANE',
    isVisible: false,
    isSuppressed: false,
    placement: {
      position: { x: 0, y: 0, z: 0.25 },
      rotation: { x: 0, y: 0, z: 0, w: 1 },
    },
    referenceMode: 'OFFSET',
    referencePlaneId: 'FRONT',
    offsetDistance: 0.25,
    isReversed: false,
  };

  // Z=0.75 上截面：沿 5° 邊向內 4mm、沿 10° 邊向內 2mm，之間以 R52.5 圓弧連接，外側包絡至 R55 外側安全邊界
  const pBevelTop = { x: pTopLeft.x + 4 * dir5.x, y: pTopLeft.y + 4 * dir5.y };
  const dir10 = { x: Math.cos(10 * deg), y: -Math.sin(10 * deg) }; // 從 pStepLeft 往 pStepRight 方向
  const pBevelBot = { x: pStepLeft.x + 2 * dir10.x, y: pStepLeft.y + 2 * dir10.y };
  const cR525 = circleCenterFromTwoPoints(pBevelTop, pBevelBot, 52.5, false);
  const a525Start = Math.atan2(pBevelTop.y - cR525.y, pBevelTop.x - cR525.x);
  const a525End = Math.atan2(pBevelBot.y - cR525.y, pBevelBot.x - cR525.x);

  // 外側安全包絡點 (往 -X, -Y 方向外推 5mm，確保無共面自交)
  const pOutTop = { x: pTopLeft.x - 5 * dir5.x, y: pTopLeft.y - 5 * dir5.y };
  const pOutBot = { x: pStepLeft.x - 5 * dir10.x, y: pStepLeft.y - 5 * dir10.y };
  const cR60Out = circleCenterFromTwoPoints(pOutTop, pOutBot, 60, false);
  const a60Start = Math.atan2(pOutBot.y - cR60Out.y, pOutBot.x - cR60Out.x);
  const a60End = Math.atan2(pOutTop.y - cR60Out.y, pOutTop.x - cR60Out.x);

  const skLoftTop = makeSketch('sk-loft-top', '草圖3-開鋒上截面', makeFrontPlaneAtZ(0.75), [
    makeArc('lt-525', cR525.x, cR525.y, 52.5, a525Start, a525End, true),
    makeLine('lt-bot', pBevelBot.x, pBevelBot.y, pOutBot.x, pOutBot.y),
    makeArc('lt-out', cR60Out.x, cR60Out.y, 60, a60Start, a60End, false),
    makeLine('lt-top', pOutTop.x, pOutTop.y, pBevelTop.x, pBevelTop.y),
  ]);

  const skLoftBot = makeSketch('sk-loft-bot', '草圖4-開鋒下截面', makeFrontPlaneAtZ(0.25), [
    makeArc('lb-55', cR55.x, cR55.y, 55, aR55Start, aR55End, true),
    makeLine('lb-bot', pStepLeft.x, pStepLeft.y, pOutBot.x, pOutBot.y),
    makeArc('lb-out', cR60Out.x, cR60Out.y, 60, a60Start, a60End, false),
    makeLine('lb-top', pOutTop.x, pOutTop.y, pTopLeft.x, pTopLeft.y),
  ]);

  const loftBevel: LoftFeature = {
    id: 'loft-bevel',
    name: '放樣除料-刀刃開鋒',
    type: 'LOFT',
    isVisible: true,
    isSuppressed: false,
    operation: 'SUBTRACT',
    sections: [
      { refType: 'SKETCH', refId: 'sk-loft-top' },
      { refType: 'SKETCH', refId: 'sk-loft-bot' },
    ],
    isSolid: true,
    isRuled: false,
    isClosed: false,
  };

  return [skBase, padBase, skTipCut, pocketTip, datumBevel, skLoftTop, skLoftBot, loftBevel];
}

function buildStage2Features(): FeatureNode[] {
  const stage1 = buildStage1Features();
  const r16 = 16;
  const hPos = { x: r16 * Math.cos(Math.PI / 4), y: r16 * Math.sin(Math.PI / 4) };

  // 4. Ø3 孔 (Slide 5)
  const skHole3 = makeSketch('sk-hole3', '草圖5-Ø3鎖附孔', SKETCH_PLANE_FRONT, [
    makeCircle('c-h3', hPos.x, hPos.y, 1.5),
  ]);

  const pocketHole3: PocketFeature = {
    id: 'pocket-hole3',
    name: '伸長除料-Ø3孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hole3',
    depth: 2,
    isThroughAll: true,
    isSymmetric: true,
    isReversed: false,
  };

  // 5. 環狀陣列 4× (Slide 6)
  const patternHoles: CircularPatternFeature = {
    id: 'pattern-hole3',
    name: '環狀陣列-4xØ3孔',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-hole3'],
    axisRef: 'axis-z',
    totalAngle: 360,
    count: 4,
    isEqualSpacing: true,
  };

  // 6. 中心孔 Ø28.4 + 4× R4 耳 + Ø3.5 鍵槽 (Slide 7)
  // 4 個孔心位於 45°, 135°, 225°, 315°，半徑 16
  // R14.2 與每個 R4 (圓心距 16) 的交點
  const earCenters = [
    { x: hPos.x, y: hPos.y },     // 45°
    { x: -hPos.x, y: hPos.y },    // 135°
    { x: -hPos.x, y: -hPos.y },   // 225°
    { x: hPos.x, y: -hPos.y },    // 315°
  ];

  // 左側鍵槽 Ø3.5 (R1.75)，最左端距離原點 16mm -> 圓心 (-14.25, 0)
  const keyCenter = { x: -14.25, y: 0 };
  const keyHits = circleIntersections({ x: 0, y: 0, r: 14.2 }, { x: keyCenter.x, y: keyCenter.y, r: 1.75 });
  const keyTop = keyHits[0].y > keyHits[1].y ? keyHits[0] : keyHits[1];
  const keyBot = keyHits[0].y < keyHits[1].y ? keyHits[0] : keyHits[1];

  const centerEntities: SketchEntity[] = [];
  // 依逆時針順序串接：從 45° 耳弧開始 -> R14.2 -> 135° 耳弧 -> R14.2 -> keyway -> R14.2 -> 225° 耳弧 -> R14.2 -> 315° 耳弧 -> R14.2
  const earArcs = earCenters.map((ec) => {
    const pts = circleIntersections({ x: 0, y: 0, r: 14.2 }, { x: ec.x, y: ec.y, r: 4 });
    // 依相對於原點極角排序（逆時針：pStartAngle < pEndAngle，注意跨 +-π 處理）
    const baseAng = Math.atan2(ec.y, ec.x);
    const relAng = (p: { x: number; y: number }) => {
      let a = Math.atan2(p.y, p.x) - baseAng;
      while (a > Math.PI) a -= 2 * Math.PI;
      while (a < -Math.PI) a += 2 * Math.PI;
      return a;
    };
    const pFirst = relAng(pts[0]) < relAng(pts[1]) ? pts[0] : pts[1];
    const pSecond = relAng(pts[0]) < relAng(pts[1]) ? pts[1] : pts[0];
    return { ec, pFirst, pSecond };
  });

  // 0: 45° 耳弧 (從 pFirst 到 pSecond 繞 ec 逆時針)
  for (let i = 0; i < 4; i++) {
    const curr = earArcs[i];
    const next = earArcs[(i + 1) % 4];
    centerEntities.push(
      makeArc(
        `ce-ear-${i}`,
        curr.ec.x,
        curr.ec.y,
        4,
        Math.atan2(curr.pFirst.y - curr.ec.y, curr.pFirst.x - curr.ec.x),
        Math.atan2(curr.pSecond.y - curr.ec.y, curr.pSecond.x - curr.ec.x),
        false
      )
    );
    if (i === 1) {
      // 135° 與 225° 之間插入鍵槽 R1.75
      centerEntities.push(
        makeArc(
          'ce-main-1a',
          0,
          0,
          14.2,
          Math.atan2(curr.pSecond.y, curr.pSecond.x),
          Math.atan2(keyTop.y, keyTop.x),
          true
        )
      );
      centerEntities.push(
        makeArc(
          'ce-keyway',
          keyCenter.x,
          keyCenter.y,
          1.75,
          Math.atan2(keyTop.y - keyCenter.y, keyTop.x - keyCenter.x),
          Math.atan2(keyBot.y - keyCenter.y, keyBot.x - keyCenter.x),
          true
        )
      );
      centerEntities.push(
        makeArc(
          'ce-main-1b',
          0,
          0,
          14.2,
          Math.atan2(keyBot.y, keyBot.x),
          Math.atan2(next.pFirst.y, next.pFirst.x),
          true
        )
      );
    } else {
      centerEntities.push(
        makeArc(
          `ce-main-${i}`,
          0,
          0,
          14.2,
          Math.atan2(curr.pSecond.y, curr.pSecond.x),
          Math.atan2(next.pFirst.y, next.pFirst.x),
          true
        )
      );
    }
  }

  const skCenterCut = makeSketch('sk-center-cut', '草圖6-中心孔與鍵槽', SKETCH_PLANE_FRONT, centerEntities);
  const pocketCenter: PocketFeature = {
    id: 'pocket-center',
    name: '伸長除料-中心孔與鍵槽',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-center-cut',
    depth: 2,
    isThroughAll: true,
    isSymmetric: true,
    isReversed: false,
  };

  return [...stage1, skHole3, pocketHole3, patternHoles, skCenterCut, pocketCenter];
}

describe('Exam 15200-1060308 2/3 (調理機旋轉切刀) — 階段一無頭 OCCT 幾何對齊', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 60000);

  it('Stage 1 (308-2-1.stp): 主輪廓長出 0.75mm + 刀尖 R5/5° 除料 + 放樣開鋒 (0.75 -> 0.50mm)', () => {
    const truth = measureGroundTruthStep(oc, '308-2-1.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const doc = makeDoc('doc-308-2-1', buildStage1Features());

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    const errors = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
    expect(errors).toEqual({});

    const solid = registry.get('loft-bevel')!;
    expect(solid).toBeDefined();
    const stepStr = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepStr);
    const metrics = measureSolidMetrics(oc, solid);
    const volErr = Math.abs(metrics.volume - truth.volume) / truth.volume;

    console.info('[Stage 1 對齊]', {
      truth,
      modeled: { ...counts, ...metrics },
      volErrPct: +(volErr * 100).toFixed(4),
    });

    expect(counts.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(metrics.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr).toBeLessThanOrEqual(0.015);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cylinders).toBe(truth.cylinders);
    expect(counts.bsplines).toBe(truth.bsplines);

    registry.clear();
  }, 60000);

  it('Stage 2 (308-2-2.stp): 4xØ3 孔環狀陣列 + Ø28.4 中心孔/4xR4耳/Ø3.5 鍵槽除料', () => {
    const truth = measureGroundTruthStep(oc, '308-2-2.stp');
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const doc = makeDoc('doc-308-2-2', buildStage2Features());

    engine.recomputeDocument(doc, oc, { skipTessellation: true });
    const errors = engine.getLastRecomputeMetadata()?.featureErrors ?? {};
    expect(errors).toEqual({});

    const solid = registry.get('pocket-center')!;
    expect(solid).toBeDefined();
    const stepStr = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepStr);
    const metrics = measureSolidMetrics(oc, solid);
    const volErr = Math.abs(metrics.volume - truth.volume) / truth.volume;

    console.info('[Stage 2 對齊]', {
      truth,
      modeled: { ...counts, ...metrics },
      volErrPct: +(volErr * 100).toFixed(4),
    });

    expect(counts.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(metrics.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErr).toBeLessThanOrEqual(0.015);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cylinders).toBe(truth.cylinders);
    expect(counts.bsplines).toBe(truth.bsplines);

    registry.clear();
  }, 60000);
});
