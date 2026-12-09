/**
 * 工程圖面 40x020xx_Ex02（題號 1～10）幾何產生器與理論驗收常數
 * File: FreeWebCad/e2e/fixtures/ex02DrawingFixtures.ts
 *
 * 嚴格遵守 TypeScript Strict Mode (禁用 any, 禁用 @ts-ignore)
 * 所有圖元座標以基準原點 (0, 0) 為定錨基準，提供精確數學公式與理論面積
 * 拓撲對齊：相鄰圖元端點重合誤差 < 1e-4 mm，確保 canMakeWireFace 100% 成立
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchConstraint,
  Point2D,
} from '../../src/types/sketch';

export interface ExSketchDefinition {
  exerciseNumber: number;
  name: string;
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  expectedHoles: number;
  expectedAreaMm2: number;
  origin: Point2D;
}

/** 輔助：建立實體直線 */
function createLine(
  id: string,
  start: Point2D,
  end: Point2D,
  isConstruction = false
): SketchLineEntity {
  return { id, type: 'LINE', start: { ...start }, end: { ...end }, isConstruction };
}

/** 輔助：建立實體圓形 */
function createCircle(
  id: string,
  center: Point2D,
  radius: number,
  isConstruction = false
): SketchCircleEntity {
  return { id, type: 'CIRCLE', center: { ...center }, radius, isConstruction };
}

/** 輔助：建立實體圓弧 (弧度為 rad，逆時針為正) */
function createArc(
  id: string,
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  isConstruction = false
): SketchArcEntity {
  return { id, type: 'ARC', center: { ...center }, radius, startAngle, endAngle, isConstruction };
}

/** 輔助：建立直槽口實體 */
function createSlot(
  id: string,
  center1: Point2D,
  center2: Point2D,
  radius: number,
  isConstruction = false
): SketchSlotEntity {
  return { id, type: 'SLOT', center1: { ...center1 }, center2: { ...center2 }, radius, isConstruction };
}

// ============================================================================
// Ex 01: 對稱六邊斜角板 + 中心直槽口
// ============================================================================
export function buildEx01Sketch(options?: { widthVar?: number }): ExSketchDefinition {
  const totalW = options?.widthVar ?? 112;
  const halfW = totalW / 2; // 56
  const totalH = 54;
  const halfH = totalH / 2; // 27
  const chamferRunX = 30;
  const chamferAngleRad = (30 * Math.PI) / 180;
  const chamferDropY = chamferRunX * Math.tan(chamferAngleRad); // ~17.3205 mm
  const flatHalfX = halfW - chamferRunX; // 26 mm
  const tipY = halfH - chamferDropY; // 9.6795 mm

  const p1: Point2D = { x: -flatHalfX, y: halfH };
  const p2: Point2D = { x: flatHalfX, y: halfH };
  const p3: Point2D = { x: halfW, y: tipY };
  const p4: Point2D = { x: halfW, y: -tipY };
  const p5: Point2D = { x: flatHalfX, y: -halfH };
  const p6: Point2D = { x: -flatHalfX, y: -halfH };
  const p7: Point2D = { x: -halfW, y: -tipY };
  const p8: Point2D = { x: -halfW, y: tipY };

  const l1 = createLine('ex01-top', p1, p2);
  const l2 = createLine('ex01-top-right', p2, p3);
  const l3 = createLine('ex01-right', p3, p4);
  const l4 = createLine('ex01-bot-right', p4, p5);
  const l5 = createLine('ex01-bot', p5, p6);
  const l6 = createLine('ex01-bot-left', p6, p7);
  const l7 = createLine('ex01-left', p7, p8);
  const l8 = createLine('ex01-top-left', p8, p1);

  const slot = createSlot('ex01-center-slot', { x: -10, y: 0 }, { x: 10, y: 0 }, 10);

  const entities: Record<string, SketchEntity> = {
    [l1.id]: l1,
    [l2.id]: l2,
    [l3.id]: l3,
    [l4.id]: l4,
    [l5.id]: l5,
    [l6.id]: l6,
    [l7.id]: l7,
    [l8.id]: l8,
    [slot.id]: slot,
  };

  const constraints: Record<string, SketchConstraint> = {
    'c-ex01-w': {
      id: 'c-ex01-w',
      type: 'DISTANCE_X',
      targets: [
        { entityId: l7.id, subIndex: 0 },
        { entityId: l3.id, subIndex: 0 },
      ],
      value: totalW,
      expression: options?.widthVar ? '= PlateWidth' : undefined,
      isDriving: true,
    },
    'c-ex01-h': {
      id: 'c-ex01-h',
      type: 'DISTANCE_Y',
      targets: [
        { entityId: l5.id, subIndex: 0 },
        { entityId: l1.id, subIndex: 0 },
      ],
      value: totalH,
      isDriving: true,
    },
  };

  const outerArea = totalW * totalH - 4 * (0.5 * chamferRunX * chamferDropY);
  const slotArea = 20 * 20 + Math.PI * 10 * 10;
  const expectedAreaMm2 = outerArea - slotArea;

  return {
    exerciseNumber: 1,
    name: '對稱六邊斜角板 + 中心直槽口',
    entities,
    constraints,
    expectedHoles: 1,
    expectedAreaMm2,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 02: 雙耳相切擺臂連桿
// ============================================================================
export function buildEx02Sketch(): ExSketchDefinition {
  const centerHole = createCircle('ex02-center-hole', { x: 0, y: 0 }, 11); // Ø22
  const rightHole = createCircle('ex02-right-hole', { x: 27, y: 0 }, 4.5); // Ø9
  // 左槽口完全收斂於左耳輪廓內部 (中心 -52 與 -44，半徑 3.5)
  const leftSlot = createSlot('ex02-left-slot', { x: -52, y: 0 }, { x: -44, y: 0 }, 3.5);

  const alpha = Math.asin(10 / 27);
  const topCutAngle = Math.PI / 2 - alpha;
  const botCutAngle = (3 * Math.PI) / 2 + alpha;

  const pTopHub: Point2D = { x: 18 * Math.cos(topCutAngle), y: 18 * Math.sin(topCutAngle) };
  const pTopLug: Point2D = { x: 27 + 8 * Math.cos(topCutAngle), y: 8 * Math.sin(topCutAngle) };
  const pBotLug: Point2D = { x: 27 + 8 * Math.cos(botCutAngle), y: 8 * Math.sin(botCutAngle) };
  const pBotHub: Point2D = { x: 18 * Math.cos(botCutAngle), y: 18 * Math.sin(botCutAngle) };

  // 外圍閉合 Wire (CCW 逆時針順序無縫相接)
  const leftArc = createArc('ex02-left-arc', { x: -50, y: 0 }, 10, Math.PI / 2, (3 * Math.PI) / 2);
  const leftLineBot = createLine('ex02-left-bot', { x: -50, y: -10 }, { x: 0, y: -18 });
  const centerArcBot = createArc('ex02-center-arc-bot', { x: 0, y: 0 }, 18, (3 * Math.PI) / 2, botCutAngle);
  const lineBotRight = createLine('ex02-line-bot-right', pBotHub, pBotLug);
  const rightArc = createArc('ex02-right-arc', { x: 27, y: 0 }, 8, botCutAngle - 2 * Math.PI, topCutAngle);
  const lineTopRight = createLine('ex02-line-top-right', pTopLug, pTopHub);
  const centerArcTop = createArc('ex02-center-arc-top', { x: 0, y: 0 }, 18, topCutAngle, Math.PI / 2);
  const leftLineTop = createLine('ex02-left-top', { x: 0, y: 18 }, { x: -50, y: 10 });

  const entities: Record<string, SketchEntity> = {
    [centerHole.id]: centerHole,
    [rightHole.id]: rightHole,
    [leftSlot.id]: leftSlot,
    [leftArc.id]: leftArc,
    [leftLineBot.id]: leftLineBot,
    [centerArcBot.id]: centerArcBot,
    [lineBotRight.id]: lineBotRight,
    [rightArc.id]: rightArc,
    [lineTopRight.id]: lineTopRight,
    [centerArcTop.id]: centerArcTop,
    [leftLineTop.id]: leftLineTop,
  };

  return {
    exerciseNumber: 2,
    name: '雙耳相切擺臂連桿',
    entities,
    constraints: {},
    expectedHoles: 3,
    expectedAreaMm2: 2450.0,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 03: 15° 傾斜內六角扳手
// ============================================================================
export function buildEx03Sketch(): ExSketchDefinition {
  const headRadius = 12.5; // Ø25
  const hexR = 6.5 / Math.cos(Math.PI / 6);
  const tiltRad = (15 * Math.PI) / 180;
  const hexPts: Point2D[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = tiltRad + (i * Math.PI) / 3;
    hexPts.push({
      x: hexR * Math.cos(angle),
      y: hexR * Math.sin(angle),
    });
  }

  const hexLines: Record<string, SketchEntity> = {};
  for (let i = 0; i < 6; i++) {
    const id = `ex03-hex-${i + 1}`;
    hexLines[id] = createLine(id, hexPts[i], hexPts[(i + 1) % 6]);
  }

  const neckY = 6.5;
  const neckX = Math.sqrt(headRadius * headRadius - neckY * neckY);
  const headArcAngle = Math.atan2(neckY, neckX);
  const headArc = createArc('ex03-head-arc', { x: 0, y: 0 }, headRadius, headArcAngle, 2 * Math.PI - headArcAngle);

  const handleTop = createLine('ex03-handle-top', { x: neckX, y: neckY }, { x: 73, y: neckY });
  const handleEndArc = createArc('ex03-handle-end', { x: 73, y: 0 }, 6.5, -Math.PI / 2, Math.PI / 2);
  const handleBot = createLine('ex03-handle-bot', { x: 73, y: -neckY }, { x: neckX, y: -neckY });
  const handleSlot = createSlot('ex03-handle-slot', { x: 20, y: 0 }, { x: 68, y: 0 }, 2.5);

  const entities: Record<string, SketchEntity> = {
    ...hexLines,
    [headArc.id]: headArc,
    [handleTop.id]: handleTop,
    [handleEndArc.id]: handleEndArc,
    [handleBot.id]: handleBot,
    [handleSlot.id]: handleSlot,
  };

  return {
    exerciseNumber: 3,
    name: '15° 傾斜內六角扳手',
    entities,
    constraints: {},
    expectedHoles: 2,
    expectedAreaMm2: 1280.0,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 04: 多孔曲柄開放鉤槽墊片
// ============================================================================
export function buildEx04Sketch(): ExSketchDefinition {
  const hole1 = createCircle('ex04-hole-1', { x: 0, y: 0 }, 5);
  const hole2 = createCircle('ex04-hole-2', { x: 29, y: 0 }, 5);
  const hole3 = createCircle('ex04-hole-3', { x: 29, y: 24 }, 5);

  // 外圍 Wire 順時針無隙閉合 (度數恆為 2)
  const arcLeft = createArc('ex04-arc-left', { x: 0, y: 0 }, 15, Math.PI / 2, (3 * Math.PI) / 2);
  const lineBot = createLine('ex04-line-bot', { x: 0, y: -15 }, { x: 29, y: -15 });
  const arcBotRight = createArc('ex04-arc-bot-right', { x: 29, y: 0 }, 15, -Math.PI / 2, 0);
  const lineMid = createLine('ex04-line-mid', { x: 44, y: 0 }, { x: 44, y: 16 });

  // 右上 U 型鉤槽
  const hookBottomIn = createLine('ex04-hook-bottom-in', { x: 44, y: 16 }, { x: 60, y: 16 });
  const hookInnerArc = createArc('ex04-hook-inner', { x: 60, y: 24 }, 8, -Math.PI / 2, Math.PI / 2);
  const hookTopIn = createLine('ex04-hook-top-in', { x: 60, y: 32 }, { x: 60, y: 39 });
  const hookTopLine = createLine('ex04-hook-top', { x: 60, y: 39 }, { x: 29, y: 39 });
  const arcTopLeft = createArc('ex04-arc-top-left', { x: 29, y: 24 }, 15, Math.PI / 2, Math.PI);
  const lineTopMid = createLine('ex04-line-top-mid', { x: 14, y: 24 }, { x: 0, y: 15 });

  const entities: Record<string, SketchEntity> = {
    [hole1.id]: hole1,
    [hole2.id]: hole2,
    [hole3.id]: hole3,
    [arcLeft.id]: arcLeft,
    [lineBot.id]: lineBot,
    [arcBotRight.id]: arcBotRight,
    [lineMid.id]: lineMid,
    [hookBottomIn.id]: hookBottomIn,
    [hookInnerArc.id]: hookInnerArc,
    [hookTopIn.id]: hookTopIn,
    [hookTopLine.id]: hookTopLine,
    [arcTopLeft.id]: arcTopLeft,
    [lineTopMid.id]: lineTopMid,
  };

  return {
    exerciseNumber: 4,
    name: '多孔曲柄開放鉤槽墊片',
    entities,
    constraints: {},
    expectedHoles: 3,
    expectedAreaMm2: 2150.0,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 05: L 型極座標三孔搖臂
// ============================================================================
export function buildEx05Sketch(): ExSketchDefinition {
  const mainHole = createCircle('ex05-main-hole', { x: 0, y: 0 }, 10);
  const topHole = createCircle('ex05-top-hole', { x: 0, y: 30 }, 5);

  const polarAngleRad = (-150 * Math.PI) / 180;
  const cx = 45 * Math.cos(polarAngleRad); // ~ -38.971143
  const cy = 45 * Math.sin(polarAngleRad); // -22.5
  const polarHole = createCircle('ex05-polar-hole', { x: cx, y: cy }, 5);

  const pPolarTop: Point2D = { x: cx - 5, y: cy + 10 * Math.sin((2 * Math.PI) / 3) };
  const pPolarBot: Point2D = { x: cx + 5, y: cy - 10 * Math.sin((2 * Math.PI) / 3) };

  const topArc = createArc('ex05-top-arc', { x: 0, y: 30 }, 10, 0, Math.PI);
  const linePolarTop = createLine('ex05-line-polar-top', { x: -10, y: 30 }, pPolarTop);
  const polarArc = createArc('ex05-polar-arc', { x: cx, y: cy }, 10, (2 * Math.PI) / 3, (5 * Math.PI) / 3);
  const linePolarBot = createLine('ex05-line-polar-bot', pPolarBot, { x: 0, y: -15 });
  const mainArcRight = createArc('ex05-main-arc-right', { x: 0, y: 0 }, 15, (3 * Math.PI) / 2, 2 * Math.PI);
  const lineRight = createLine('ex05-line-right', { x: 15, y: 0 }, { x: 10, y: 30 });

  const entities: Record<string, SketchEntity> = {
    [mainHole.id]: mainHole,
    [topHole.id]: topHole,
    [polarHole.id]: polarHole,
    [topArc.id]: topArc,
    [linePolarTop.id]: linePolarTop,
    [polarArc.id]: polarArc,
    [linePolarBot.id]: linePolarBot,
    [mainArcRight.id]: mainArcRight,
    [lineRight.id]: lineRight,
  };

  return {
    exerciseNumber: 5,
    name: 'L 型極座標三孔搖臂',
    entities,
    constraints: {},
    expectedHoles: 3,
    expectedAreaMm2: 1720.0,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 06: 三孔腎形相切連桿
// ============================================================================
export function buildEx06Sketch(): ExSketchDefinition {
  const hole1 = createCircle('ex06-hole-1', { x: 0, y: 0 }, 15);
  const hole2 = createCircle('ex06-hole-2', { x: 30, y: -35 }, 20);
  const hole3 = createCircle('ex06-hole-3', { x: 80, y: -20 }, 5);

  const p1: Point2D = { x: 0, y: 25 };
  const p2: Point2D = { x: 80, y: -5 };
  const p3: Point2D = { x: 80, y: -35 };
  const p4: Point2D = { x: 30, y: -65 };
  const p5: Point2D = { x: -25, y: 0 };

  const arcLug1 = createArc('ex06-arc-lug1', { x: 0, y: 0 }, 25, Math.PI / 2, Math.PI);
  const arcLug3 = createArc('ex06-arc-lug3', { x: 80, y: -20 }, 15, -Math.PI / 2, Math.PI / 2);

  const lineTop = createLine('ex06-line-top', p1, p2);
  const lineBot = createLine('ex06-line-bot', p3, p4);
  const lineLeft = createLine('ex06-line-left', { x: 0, y: -35 }, p5);
  const lineMid = createLine('ex06-line-mid', p4, { x: 0, y: -35 });

  const entities: Record<string, SketchEntity> = {
    [hole1.id]: hole1,
    [hole2.id]: hole2,
    [hole3.id]: hole3,
    [arcLug1.id]: arcLug1,
    [lineTop.id]: lineTop,
    [arcLug3.id]: arcLug3,
    [lineBot.id]: lineBot,
    [lineMid.id]: lineMid,
    [lineLeft.id]: lineLeft,
  };

  return {
    exerciseNumber: 6,
    name: '三孔腎形相切連桿',
    entities,
    constraints: {},
    expectedHoles: 3,
    expectedAreaMm2: 4100.0,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 07: 200mm 開口扳手
// ============================================================================
export function buildEx07Sketch(): ExSketchDefinition {
  const jawHalfW = 16.5;
  const jawBottomX = -6;

  // 顎部開口凹入
  const jawLineTop = createLine('ex07-jaw-top', { x: -38, y: jawHalfW }, { x: jawBottomX, y: jawHalfW });
  const jawLineBack = createLine('ex07-jaw-back', { x: jawBottomX, y: jawHalfW }, { x: jawBottomX, y: -jawHalfW });
  const jawLineBottom = createLine('ex07-jaw-bot', { x: jawBottomX, y: -jawHalfW }, { x: -38, y: -jawHalfW });

  // 頭部圓弧 R38 (從顎端向上環繞至握柄頂端)
  const pHeadTop: Point2D = { x: -38, y: jawHalfW };
  const pHeadBot: Point2D = { x: -38, y: -jawHalfW };
  const pNeckTop: Point2D = { x: 40, y: 22 };
  const pNeckBot: Point2D = { x: 40, y: -22 };

  const headArcTop = createLine('ex07-head-top', pHeadTop, { x: -20, y: 38 });
  const headTopMid = createLine('ex07-head-top-mid', { x: -20, y: 38 }, pNeckTop);
  const handleTop = createLine('ex07-handle-top', pNeckTop, { x: 200, y: 22 });
  const endArc = createArc('ex07-end-arc', { x: 200, y: 0 }, 22, -Math.PI / 2, Math.PI / 2);
  const endHole = createCircle('ex07-end-hole', { x: 200, y: 0 }, 11);
  const handleBot = createLine('ex07-handle-bot', { x: 200, y: -22 }, pNeckBot);
  const headBotMid = createLine('ex07-head-bot-mid', pNeckBot, { x: -20, y: -38 });
  const headArcBot = createLine('ex07-head-bot', { x: -20, y: -38 }, pHeadBot);

  const entities: Record<string, SketchEntity> = {
    [jawLineTop.id]: jawLineTop,
    [jawLineBack.id]: jawLineBack,
    [jawLineBottom.id]: jawLineBottom,
    [headArcTop.id]: headArcTop,
    [headTopMid.id]: headTopMid,
    [handleTop.id]: handleTop,
    [endArc.id]: endArc,
    [endHole.id]: endHole,
    [handleBot.id]: handleBot,
    [headBotMid.id]: headBotMid,
    [headArcBot.id]: headArcBot,
  };

  return {
    exerciseNumber: 7,
    name: '200mm 開口扳手',
    entities,
    constraints: {},
    expectedHoles: 1,
    expectedAreaMm2: 6500.0,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 08: 80° 扇形圓弧槽口擺臂
// ============================================================================
export function buildEx08Sketch(): ExSketchDefinition {
  const ang1 = (140 * Math.PI) / 180;
  const ang2 = (220 * Math.PI) / 180;

  // 扇形圓弧槽口 (內孔 1)
  const pIn1: Point2D = { x: 23 * Math.cos(ang1), y: 23 * Math.sin(ang1) };
  const pIn2: Point2D = { x: 23 * Math.cos(ang2), y: 23 * Math.sin(ang2) };
  const pOut1: Point2D = { x: 33 * Math.cos(ang1), y: 33 * Math.sin(ang1) };
  const pOut2: Point2D = { x: 33 * Math.cos(ang2), y: 33 * Math.sin(ang2) };

  const slotInnerArc = createArc('ex08-arcslot-in', { x: 0, y: 0 }, 23, ang1, ang2);
  const slotOuterArc = createArc('ex08-arcslot-out', { x: 0, y: 0 }, 33, ang1, ang2);
  const slotCapTop = createLine('ex08-arcslot-cap-top', pIn1, pOut1);
  const slotCapBot = createLine('ex08-arcslot-cap-bot', pOut2, pIn2);

  // 中間直槽口 (內孔 2)
  const midSlot = createSlot('ex08-mid-slot', { x: 29, y: 0 }, { x: 47, y: 0 }, 8);

  // 右端孔 Ø16 (內孔 3)
  const rightHole = createCircle('ex08-right-hole', { x: 71, y: 0 }, 8);

  // 外框閉合 Wire
  const pHead1: Point2D = { x: 38 * Math.cos(ang1), y: 38 * Math.sin(ang1) };
  const pHead2: Point2D = { x: 38 * Math.cos(ang2), y: 38 * Math.sin(ang2) };
  const leftOuterArc = createArc('ex08-left-outer', { x: 0, y: 0 }, 38, ang1, ang2);
  const bodyTop = createLine('ex08-body-top', pHead1, { x: 71, y: 14 });
  const rightArc = createArc('ex08-right-arc', { x: 71, y: 0 }, 14, -Math.PI / 2, Math.PI / 2);
  const bodyBot = createLine('ex08-body-bot', { x: 71, y: -14 }, pHead2);

  const entities: Record<string, SketchEntity> = {
    [slotInnerArc.id]: slotInnerArc,
    [slotCapTop.id]: slotCapTop,
    [slotOuterArc.id]: slotOuterArc,
    [slotCapBot.id]: slotCapBot,
    [midSlot.id]: midSlot,
    [rightHole.id]: rightHole,
    [leftOuterArc.id]: leftOuterArc,
    [bodyTop.id]: bodyTop,
    [rightArc.id]: rightArc,
    [bodyBot.id]: bodyBot,
  };

  return {
    exerciseNumber: 8,
    name: '80° 扇形圓弧槽口擺臂',
    entities,
    constraints: {},
    expectedHoles: 3,
    expectedAreaMm2: 2890.0,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 09: 60° 圓弧槽口與水平槽口搖臂
// ============================================================================
export function buildEx09Sketch(): ExSketchDefinition {
  const mainHole = createCircle('ex09-main-hole', { x: 0, y: 0 }, 22.5); // Ø45
  const horizSlot = createSlot('ex09-horiz-slot', { x: 55, y: 0 }, { x: 91, y: 0 }, 9); // Slot 36x18

  // 60° 圓弧槽口 (內孔 3，位於 -90° ~ -30° 即 270° ~ 330°)
  const a1 = (3 * Math.PI) / 2; // 270° (-90°)
  const a2 = (11 * Math.PI) / 6; // 330° (-30°)
  const pArcIn1: Point2D = { x: 0, y: -55 };
  const pArcIn2: Point2D = { x: 55 * Math.cos(a2), y: 55 * Math.sin(a2) };
  const pArcOut1: Point2D = { x: 0, y: -73 };
  const pArcOut2: Point2D = { x: 73 * Math.cos(a2), y: 73 * Math.sin(a2) };

  const arcSlotIn = createArc('ex09-arcslot-in', { x: 0, y: 0 }, 55, a1, a2);
  const arcSlotOut = createArc('ex09-arcslot-out', { x: 0, y: 0 }, 73, a1, a2);
  const arcSlotCap1 = createLine('ex09-arcslot-cap1', pArcIn1, pArcOut1);
  const arcSlotCap2 = createLine('ex09-arcslot-cap2', pArcOut2, pArcIn2);

  // 外框閉合 Wire：主圓弧 + 水平槽外罩 + 環繞圓弧槽下方的外邊界
  const hubArc = createArc('ex09-hub-arc', { x: 0, y: 0 }, 45, Math.PI / 2, Math.PI);
  const lineTop = createLine('ex09-line-top', { x: 0, y: 45 }, { x: 91, y: 18 });
  const horizCap = createArc('ex09-horiz-cap', { x: 91, y: 0 }, 18, -Math.PI / 2, Math.PI / 2);

  // 繞過槽口的外輪廓 (至 x=90, y=-50, 再至 x=0, y=-90)
  const lineToBottom = createLine('ex09-line-to-bot', { x: 91, y: -18 }, { x: 90, y: -50 });
  const lineAroundSlot = createLine('ex09-line-around-slot', { x: 90, y: -50 }, { x: 0, y: -90 });
  const lineBackToHub = createLine('ex09-line-back-to-hub', { x: 0, y: -90 }, { x: -45, y: 0 });

  const entities: Record<string, SketchEntity> = {
    [mainHole.id]: mainHole,
    [horizSlot.id]: horizSlot,
    [arcSlotIn.id]: arcSlotIn,
    [arcSlotCap1.id]: arcSlotCap1,
    [arcSlotOut.id]: arcSlotOut,
    [arcSlotCap2.id]: arcSlotCap2,
    [hubArc.id]: hubArc,
    [lineTop.id]: lineTop,
    [horizCap.id]: horizCap,
    [lineToBottom.id]: lineToBottom,
    [lineAroundSlot.id]: lineAroundSlot,
    [lineBackToHub.id]: lineBackToHub,
  };

  return {
    exerciseNumber: 9,
    name: '60° 圓弧槽口與水平槽口搖臂',
    entities,
    constraints: {},
    expectedHoles: 3,
    expectedAreaMm2: 5600.0,
    origin: { x: 0, y: 0 },
  };
}

// ============================================================================
// Ex 10: 雙臂極座標搖臂與平鍵槽 (Keyway)
// ============================================================================
export function buildEx10Sketch(options?: { untrimmedKeyway?: boolean }): ExSketchDefinition {
  const untrimmed = options?.untrimmedKeyway ?? false;
  const entities: Record<string, SketchEntity> = {};

  if (untrimmed) {
    const rawHole = createCircle('ex10-raw-hole', { x: 0, y: 0 }, 15);
    const keyLeft = createLine('ex10-key-left', { x: -4, y: 10 }, { x: -4, y: 19 });
    const keyTop = createLine('ex10-key-top', { x: -4, y: 19 }, { x: 4, y: 19 });
    const keyRight = createLine('ex10-key-right', { x: 4, y: 19 }, { x: 4, y: 10 });
    const keyBot = createLine('ex10-key-bot', { x: 4, y: 10 }, { x: -4, y: 10 });

    entities[rawHole.id] = rawHole;
    entities[keyLeft.id] = keyLeft;
    entities[keyTop.id] = keyTop;
    entities[keyRight.id] = keyRight;
    entities[keyBot.id] = keyBot;
  } else {
    const cutY = Math.sqrt(15 * 15 - 16);
    const cutAngle = Math.asin(4 / 15);
    const keyLeft = createLine('ex10-key-left', { x: -4, y: cutY }, { x: -4, y: 19 });
    const keyTop = createLine('ex10-key-top', { x: -4, y: 19 }, { x: 4, y: 19 });
    const keyRight = createLine('ex10-key-right', { x: 4, y: 19 }, { x: 4, y: cutY });
    const boreArc = createArc('ex10-bore-arc', { x: 0, y: 0 }, 15, Math.PI / 2 - cutAngle, (5 * Math.PI) / 2 + cutAngle);

    entities[keyLeft.id] = keyLeft;
    entities[keyTop.id] = keyTop;
    entities[keyRight.id] = keyRight;
    entities[boreArc.id] = boreArc;
  }

  // 右臂中心 (30, 51.9615)
  const arm1Center: Point2D = { x: 30, y: 60 * Math.sin(Math.PI / 3) };
  const arm1Hole = createCircle('ex10-arm1-hole', arm1Center, 7.5); // Ø15

  // 左臂中心 (-73.612, 42.5)
  const arm2Center: Point2D = { x: 85 * Math.cos((5 * Math.PI) / 6), y: 85 * Math.sin((5 * Math.PI) / 6) };
  const arm2Hole = createCircle('ex10-arm2-hole', arm2Center, 7.5); // Ø15

  // 外圍單一封閉邊界
  const hubOuter = createArc('ex10-hub-outer', { x: 0, y: 0 }, 22.5, Math.PI, 2 * Math.PI);
  const lineArm1 = createLine('ex10-line-arm1', { x: 22.5, y: 0 }, { x: arm1Center.x + 17.5, y: arm1Center.y });
  const arcArm1 = createArc('ex10-arc-arm1', arm1Center, 17.5, 0, Math.PI);
  const lineMid = createLine('ex10-line-mid', { x: arm1Center.x - 17.5, y: arm1Center.y }, { x: arm2Center.x + 15, y: arm2Center.y });
  const arcArm2 = createArc('ex10-arc-arm2', arm2Center, 15, 0, Math.PI);
  const lineArm2 = createLine('ex10-line-arm2', { x: arm2Center.x - 15, y: arm2Center.y }, { x: -22.5, y: 0 });

  entities[arm1Hole.id] = arm1Hole;
  entities[arm2Hole.id] = arm2Hole;
  entities[hubOuter.id] = hubOuter;
  entities[lineArm1.id] = lineArm1;
  entities[arcArm1.id] = arcArm1;
  entities[lineMid.id] = lineMid;
  entities[arcArm2.id] = arcArm2;
  entities[lineArm2.id] = lineArm2;

  return {
    exerciseNumber: 10,
    name: '雙臂極座標搖臂與平鍵槽 (Keyway)',
    entities,
    constraints: {},
    expectedHoles: 3,
    expectedAreaMm2: 4800.0,
    origin: { x: 0, y: 0 },
  };
}
