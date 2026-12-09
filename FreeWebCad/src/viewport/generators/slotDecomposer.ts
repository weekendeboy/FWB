/**
 * 槽口圖元拆解器 (Slot Decomposer)
 * File: FreeWebCad/src/viewport/generators/slotDecomposer.ts
 *
 * 徹底解決 DEF-02, DEF-03 (Issue 11, 12 槽口圖元未拆解與水平/垂直推論)
 * 將直槽口與中心槽口繪製時統一分解為「2 條直線 + 2 條圓弧 + 1 條中心線 (+ 可選中心點)」，
 * 自動附加 4 個端點重合、2 個相切、1 個等半徑與中心線圓心重合約束，
 * 角度偏差 < 5° 時自動附加 HORIZONTAL / VERTICAL 約束。
 */

import {
  Point2D,
  SketchArcEntity,
  SketchConstraint,
  SketchEntity,
  SketchLineEntity,
  SketchPointEntity,
} from '../../types/sketch';
import { inferHorizontalOrVertical } from './autoInference';

export interface DecomposedSlotResult {
  entities: SketchEntity[];
  constraints: SketchConstraint[];
  topLine: SketchLineEntity;
  bottomLine: SketchLineEntity;
  leftArc: SketchArcEntity;
  rightArc: SketchArcEntity;
  centerLine: SketchLineEntity;
  midPoint?: SketchPointEntity;
}

export interface DecomposedSlotOptions {
  isCenterPoint?: boolean;
  isConstruction?: boolean;
  prefix?: string;
  autoInference?: boolean;
  thresholdDeg?: number;
}

/**
 * 將直槽口 (Straight Slot) 依工業標準拆解為獨立圖元與完整約束拓撲
 * @param center1 槽口第一端圓心 (c1)
 * @param center2 槽口第二端圓心 (c2)
 * @param radius 槽口半徑
 * @param options 選項 (包含中心點模式、建構線屬性、自動水平垂直推論等)
 */
export function decomposeStraightSlot(
  center1: Point2D,
  center2: Point2D,
  radius: number,
  options?: DecomposedSlotOptions
): DecomposedSlotResult {
  const prefix = options?.prefix ?? 'slot';
  const isConstruction = options?.isConstruction ?? false;
  const isCenterPoint = options?.isCenterPoint ?? false;
  const autoInference = options?.autoInference ?? true;
  const thresholdDeg = options?.thresholdDeg ?? 5;

  const c1 = { ...center1 };
  const c2 = { ...center2 };

  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const len = Math.hypot(dx, dy);
  const r = Math.max(radius, 0.5);

  const theta = Math.atan2(dy, dx);
  // 法線向量 (垂直於中心線，指向上方/側向)
  const nx = len > 1e-6 ? -dy / len : -Math.sin(theta);
  const ny = len > 1e-6 ? dx / len : Math.cos(theta);

  // 4 個關鍵輪廓端點
  const p1Top: Point2D = { x: c1.x + r * nx, y: c1.y + r * ny };
  const p1Bot: Point2D = { x: c1.x - r * nx, y: c1.y - r * ny };
  const p2Top: Point2D = { x: c2.x + r * nx, y: c2.y + r * ny };
  const p2Bot: Point2D = { x: c2.x - r * nx, y: c2.y - r * ny };

  const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  // 1. 兩條實體直線
  const topLine: SketchLineEntity = {
    id: `${prefix}-line-top-${idSuffix}`,
    type: 'LINE',
    start: p1Top,
    end: p2Top,
    isConstruction,
  };

  const bottomLine: SketchLineEntity = {
    id: `${prefix}-line-bot-${idSuffix}`,
    type: 'LINE',
    start: p1Bot,
    end: p2Bot,
    isConstruction,
  };

  // 2. 兩條逆時針 (CCW) 實體半圓弧
  // 左側圓弧: 圓心 c1，從 p1Top (θ + π/2) 到 p1Bot (θ + 3π/2)
  const leftArc: SketchArcEntity = {
    id: `${prefix}-arc-left-${idSuffix}`,
    type: 'ARC',
    center: { ...c1 },
    radius: r,
    startAngle: theta + Math.PI / 2,
    endAngle: theta + (3 * Math.PI) / 2,
    isConstruction,
  };

  // 右側圓弧: 圓心 c2，從 p2Bot (θ - π/2) 到 p2Top (θ + π/2)
  const rightArc: SketchArcEntity = {
    id: `${prefix}-arc-right-${idSuffix}`,
    type: 'ARC',
    center: { ...c2 },
    radius: r,
    startAngle: theta - Math.PI / 2,
    endAngle: theta + Math.PI / 2,
    isConstruction,
  };

  // 3. 一條中心參考建構線 (連接兩圓心)
  const centerLine: SketchLineEntity = {
    id: `${prefix}-line-center-${idSuffix}`,
    type: 'LINE',
    start: { ...c1 },
    end: { ...c2 },
    isConstruction: true,
  };

  const entities: SketchEntity[] = [topLine, bottomLine, leftArc, rightArc, centerLine];

  let midPoint: SketchPointEntity | undefined;
  if (isCenterPoint) {
    midPoint = {
      id: `${prefix}-midpt-${idSuffix}`,
      type: 'POINT',
      position: { x: (c1.x + c2.x) / 2, y: (c1.y + c2.y) / 2 },
      isConstruction: true,
    };
    entities.push(midPoint);
  }

  // 4. 約束拓撲集合 (工業標準槽口約束拓撲)
  const constraints: SketchConstraint[] = [
    // 4 個端點重合約束
    {
      id: `c-coinc-s1-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: topLine.id, subIndex: 0 },
        { entityId: leftArc.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-s2-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: topLine.id, subIndex: 1 },
        { entityId: rightArc.id, subIndex: 1 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-s3-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: bottomLine.id, subIndex: 0 },
        { entityId: leftArc.id, subIndex: 1 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-s4-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: bottomLine.id, subIndex: 1 },
        { entityId: rightArc.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    // 中心線端點重合至兩側圓弧圓心 (subIndex: 2)
    {
      id: `c-coinc-c1-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: centerLine.id, subIndex: 0 },
        { entityId: leftArc.id, subIndex: 2 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-c2-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: centerLine.id, subIndex: 1 },
        { entityId: rightArc.id, subIndex: 2 },
      ],
      isDriving: true,
    },
    // 3 個相切約束 (頂邊與左側弧相切、底邊與左側弧相切、頂邊與右側弧相切以消除平行四邊形剪切自由度 DEF-31)
    {
      id: `c-tang-top-${idSuffix}`,
      type: 'TANGENT',
      targets: [
        { entityId: topLine.id, subIndex: -1 },
        { entityId: leftArc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: `c-tang-bot-${idSuffix}`,
      type: 'TANGENT',
      targets: [
        { entityId: bottomLine.id, subIndex: -1 },
        { entityId: leftArc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: `c-tang-top-right-${idSuffix}`,
      type: 'TANGENT',
      targets: [
        { entityId: topLine.id, subIndex: -1 },
        { entityId: rightArc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: `c-tang-bot-right-${idSuffix}`,
      type: 'TANGENT',
      targets: [
        { entityId: bottomLine.id, subIndex: -1 },
        { entityId: rightArc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    // 1 個等半徑約束
    {
      id: `c-eq-radius-${idSuffix}`,
      type: 'EQUAL_RADIUS',
      targets: [
        { entityId: leftArc.id, subIndex: -1 },
        { entityId: rightArc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
  ];

  // 5. 自動水平/垂直推論 (DEF-03 & DEF-04: 偏差 <= 5° 自動加上水平/垂直約束)
  if (autoInference) {
    const inf = inferHorizontalOrVertical(c1, c2, thresholdDeg);
    if (inf === 'HORIZONTAL') {
      constraints.push({
        id: `c-horiz-slot-${idSuffix}`,
        type: 'HORIZONTAL',
        targets: [{ entityId: centerLine.id, subIndex: -1 }],
        isDriving: true,
      });
    } else if (inf === 'VERTICAL') {
      constraints.push({
        id: `c-vert-slot-${idSuffix}`,
        type: 'VERTICAL',
        targets: [{ entityId: centerLine.id, subIndex: -1 }],
        isDriving: true,
      });
    }
  }

  // 6. 中心點直槽口之中心中點約束
  if (isCenterPoint && midPoint) {
    constraints.push({
      id: `c-mid-slot-${idSuffix}`,
      type: 'MIDPOINT',
      targets: [
        { entityId: midPoint.id, subIndex: 0 },
        { entityId: centerLine.id, subIndex: -1 },
      ],
      isDriving: true,
    });
  }

  return {
    entities,
    constraints,
    topLine,
    bottomLine,
    leftArc,
    rightArc,
    centerLine,
    midPoint,
  };
}

/**
 * 依中心點與單端圓心構建中心點直槽口並拆解為獨立圖元
 */
export function decomposeCenterPointSlot(
  center: Point2D,
  endCenter: Point2D,
  radius: number,
  options?: Omit<DecomposedSlotOptions, 'isCenterPoint'>
): DecomposedSlotResult {
  const c1: Point2D = {
    x: 2 * center.x - endCenter.x,
    y: 2 * center.y - endCenter.y,
  };
  const c2: Point2D = { ...endCenter };

  return decomposeStraightSlot(c1, c2, radius, {
    ...options,
    isCenterPoint: true,
    prefix: options?.prefix ?? 'cslot',
  });
}
