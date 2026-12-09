/**
 * 2D 槽口草圖圖元與約束生成器
 * File: FreeWebCad/src/utils/generators/slotGenerators.ts
 *
 * 職責：
 * 1. generateCenterPointSlot: 依據幾何中心點、單側圓心與槽寬半徑構建中心點直槽口 (Centerpoint Straight Slot)。
 * 2. generateArcSlot: 依據中心點、圓弧半徑、起訖角與槽半徑構建圓弧槽口 (Arc Slot)。
 * 3. generate3PointArcSlot: 依據兩端點與通過點構建三點圓弧槽口 (3-Point Arc Slot)。
 */

import {
  Point2D,
  SketchEntity,
  SketchArcEntity,
  SketchPointEntity,
  SketchSlotEntity,
  SketchConstraint,
} from '../../types/sketch';
import { arcFromStartEndAndPoint } from '../sketchGeometry';

/**
 * 依據幾何中心點、單側圓心與槽寬半徑構建中心點直槽口 (Centerpoint Straight Slot)
 * 產生 1 個實體 SLOT 圖元與 1 個建構 POINT 圖元 (中心點)，並建立 SYMMETRIC 幾何約束
 */
export function generateCenterPointSlot(
  center: Point2D,
  endCenter: Point2D,
  radius: number,
  prefix = 'cs'
): {
  entities: SketchEntity[];
  constraints: SketchConstraint[];
  slot: SketchSlotEntity;
  centerPt: SketchPointEntity;
} {
  const c1: Point2D = {
    x: 2 * center.x - endCenter.x,
    y: 2 * center.y - endCenter.y,
  };
  const c2: Point2D = { ...endCenter };

  const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const slot: SketchSlotEntity = {
    id: `${prefix}-slot-${idSuffix}`,
    type: 'SLOT',
    center1: c1,
    center2: c2,
    radius: Math.max(radius, 0.5),
    isConstruction: false,
  };

  const centerPt: SketchPointEntity = {
    id: `${prefix}-midpt-${idSuffix}`,
    type: 'POINT',
    position: { ...center },
    isConstruction: true,
  };

  const symConstraint: SketchConstraint = {
    id: `c-sym-${idSuffix}`,
    type: 'SYMMETRIC',
    targets: [
      { entityId: slot.id, subIndex: 0 },
      { entityId: slot.id, subIndex: 1 },
      { entityId: centerPt.id, subIndex: 0 },
    ],
    isDriving: true,
  };

  return {
    entities: [slot, centerPt],
    constraints: [symConstraint],
    slot,
    centerPt,
  };
}

/**
 * 依據中心點、圓弧半徑、起訖角與槽半徑構建圓弧槽口 (Arc Slot)
 * 產生 1 條建構中心圓弧 + 4 條實體圓弧 (外弧、內弧、端部半圓弧 1、端部半圓弧 2) 及 11 條拓撲閉合約束
 */
export function generateArcSlot(
  center: Point2D,
  arcRadius: number,
  startAngle: number,
  endAngle: number,
  slotRadius: number,
  prefix = 'as'
): {
  entities: SketchEntity[];
  constraints: SketchConstraint[];
  centerArc: SketchArcEntity;
  outerArc: SketchArcEntity;
  innerArc: SketchArcEntity;
  cap1Arc: SketchArcEntity;
  cap2Arc: SketchArcEntity;
} {
  const TWO_PI = Math.PI * 2;
  const sweep = ((endAngle - startAngle) % TWO_PI + TWO_PI) % TWO_PI || TWO_PI;
  const theta1 = startAngle;
  const theta2 = theta1 + sweep;
  const rc = Math.max(1, arcRadius);
  const r = Math.max(0.5, Math.min(rc - 0.5, slotRadius));

  const s1: Point2D = {
    x: center.x + rc * Math.cos(theta1),
    y: center.y + rc * Math.sin(theta1),
  };
  const s2: Point2D = {
    x: center.x + rc * Math.cos(theta2),
    y: center.y + rc * Math.sin(theta2),
  };

  const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const centerArc: SketchArcEntity = {
    id: `${prefix}-center-arc-${idSuffix}`,
    type: 'ARC',
    center: { ...center },
    radius: rc,
    startAngle: theta1,
    endAngle: theta2,
    isConstruction: true,
  };

  const outerArc: SketchArcEntity = {
    id: `${prefix}-outer-arc-${idSuffix}`,
    type: 'ARC',
    center: { ...center },
    radius: rc + r,
    startAngle: theta1,
    endAngle: theta2,
    isConstruction: false,
  };

  const innerArc: SketchArcEntity = {
    id: `${prefix}-inner-arc-${idSuffix}`,
    type: 'ARC',
    center: { ...center },
    radius: Math.max(0.1, rc - r),
    startAngle: theta1,
    endAngle: theta2,
    isConstruction: false,
  };

  const cap1Arc: SketchArcEntity = {
    id: `${prefix}-cap1-arc-${idSuffix}`,
    type: 'ARC',
    center: s1,
    radius: r,
    startAngle: theta1 + Math.PI,
    endAngle: theta1 + TWO_PI,
    isConstruction: false,
  };

  const cap2Arc: SketchArcEntity = {
    id: `${prefix}-cap2-arc-${idSuffix}`,
    type: 'ARC',
    center: s2,
    radius: r,
    startAngle: theta2,
    endAngle: theta2 + Math.PI,
    isConstruction: false,
  };

  const constraints: SketchConstraint[] = [
    // 4 端點重合接合
    {
      id: `c-coinc-out1-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: outerArc.id, subIndex: 0 },
        { entityId: cap1Arc.id, subIndex: 1 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-out2-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: outerArc.id, subIndex: 1 },
        { entityId: cap2Arc.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-in2-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: cap2Arc.id, subIndex: 1 },
        { entityId: innerArc.id, subIndex: 1 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-in1-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: innerArc.id, subIndex: 0 },
        { entityId: cap1Arc.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    // 同心約束 (外弧與內弧與中心導引弧同心)
    {
      id: `c-conc-out-${idSuffix}`,
      type: 'CONCENTRIC',
      targets: [
        { entityId: outerArc.id, subIndex: -1 },
        { entityId: centerArc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: `c-conc-in-${idSuffix}`,
      type: 'CONCENTRIC',
      targets: [
        { entityId: innerArc.id, subIndex: -1 },
        { entityId: centerArc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    // 端部半圓心重合中心導引弧端點
    {
      id: `c-coinc-cap1-center-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: cap1Arc.id, subIndex: 2 },
        { entityId: centerArc.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-cap2-center-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: cap2Arc.id, subIndex: 2 },
        { entityId: centerArc.id, subIndex: 1 },
      ],
      isDriving: false,
    },
    // 4 處相切約束 (兩端蓋圓弧分別與內外圓弧相切，消除自由度並確保槽寬一致)
    {
      id: `c-tangent-out1-${idSuffix}`,
      type: 'TANGENT',
      targets: [
        { entityId: outerArc.id, subIndex: -1 },
        { entityId: cap1Arc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: `c-tangent-in1-${idSuffix}`,
      type: 'TANGENT',
      targets: [
        { entityId: innerArc.id, subIndex: -1 },
        { entityId: cap1Arc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: `c-tangent-out2-${idSuffix}`,
      type: 'TANGENT',
      targets: [
        { entityId: outerArc.id, subIndex: -1 },
        { entityId: cap2Arc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: `c-tangent-in2-${idSuffix}`,
      type: 'TANGENT',
      targets: [
        { entityId: innerArc.id, subIndex: -1 },
        { entityId: cap2Arc.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    // 端部等半徑 (從動參考約束，杜絕 PlaneGCS 重複相切/等半徑線性依賴)
    {
      id: `c-eqrad-${idSuffix}`,
      type: 'EQUAL_RADIUS',
      targets: [
        { entityId: cap1Arc.id, subIndex: -1 },
        { entityId: cap2Arc.id, subIndex: -1 },
      ],
      isDriving: false,
    },
  ];

  return {
    entities: [centerArc, outerArc, innerArc, cap1Arc, cap2Arc],
    constraints,
    centerArc,
    outerArc,
    innerArc,
    cap1Arc,
    cap2Arc,
  };
}

/**
 * 依據兩端點與通過點構建三點圓弧槽口 (3-Point Arc Slot)
 * 先以 arcFromStartEndAndPoint 求得中心引導圓弧參數，再委派 generateArcSlot 產出 1 建構導弧 + 4 實體圓弧與 11 條拓撲閉合約束
 */
export function generate3PointArcSlot(
  p1: Point2D,
  p2: Point2D,
  pThrough: Point2D,
  slotRadius: number,
  prefix = '3pas'
): ReturnType<typeof generateArcSlot> {
  const arcGeom = arcFromStartEndAndPoint(p1, p2, pThrough);
  let center: Point2D;
  let radius: number;
  let startAngle: number;
  let endAngle: number;

  if (arcGeom) {
    center = arcGeom.center;
    radius = arcGeom.radius;
    startAngle = arcGeom.startAngle;
    endAngle = arcGeom.endAngle;
  } else {
    // 退化共線備援
    const mx = (p1.x + p2.x) / 2;
    const my = (p1.y + p2.y) / 2;
    center = { x: mx, y: my };
    radius = Math.hypot(p2.x - p1.x, p2.y - p1.y) / 2 || 10;
    startAngle = Math.atan2(p1.y - my, p1.x - mx);
    endAngle = Math.atan2(p2.y - my, p2.x - mx);
  }

  return generateArcSlot(center, radius, startAngle, endAngle, slotRadius, prefix);
}
