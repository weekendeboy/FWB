/**
 * 13 約束中心矩形產生器 (Center Rectangle Generator)
 * File: FreeWebCad/src/viewport/generators/centerRectangleGenerator.ts
 *
 * 徹底解決 FAIL-01 / DEF-01 (Issue 1 中心矩形初始過度定義)
 * 幾何方程黃金 13 約束：
 * 4 角點重合 + 4 對角線端點重合 + 2 水平 + 2 垂直 + 1 對角線 1 中點重合
 * 嚴禁在對角線 2 加上第 2 條中點約束！未鎖定原點時 DOF 嚴格為 4，PlaneGCS 零衝突。
 */

import {
  Point2D,
  SketchConstraint,
  SketchEntity,
  SketchLineEntity,
  SketchPointEntity,
} from '../../types/sketch';

export interface CenterRectangleResult {
  entities: SketchEntity[];
  constraints: SketchConstraint[];
  lines: [SketchLineEntity, SketchLineEntity, SketchLineEntity, SketchLineEntity];
  diagonals: [SketchLineEntity, SketchLineEntity];
  centerPoint: SketchPointEntity;
}

export interface CenterRectangleOptions {
  isConstruction?: boolean;
  prefix?: string;
}

export function generateCenterRectangle(
  center: Point2D,
  corner: Point2D,
  options?: CenterRectangleOptions
): CenterRectangleResult {
  const prefix = options?.prefix ?? 'crect';
  const isConstruction = options?.isConstruction ?? false;

  const cx = center.x;
  const cy = center.y;
  let dx = Math.abs(corner.x - cx);
  let dy = Math.abs(corner.y - cy);
  if (dx < 1e-4) dx = 10;
  if (dy < 1e-4) dy = 10;

  const pA: Point2D = { x: cx - dx, y: cy - dy };
  const pB: Point2D = { x: cx + dx, y: cy - dy };
  const pC: Point2D = { x: cx + dx, y: cy + dy };
  const pD: Point2D = { x: cx - dx, y: cy + dy };

  const idSuffix = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const l1: SketchLineEntity = {
    id: `${prefix}-l1-${idSuffix}`,
    type: 'LINE',
    start: pA,
    end: pB,
    isConstruction,
  };
  const l2: SketchLineEntity = {
    id: `${prefix}-l2-${idSuffix}`,
    type: 'LINE',
    start: pB,
    end: pC,
    isConstruction,
  };
  const l3: SketchLineEntity = {
    id: `${prefix}-l3-${idSuffix}`,
    type: 'LINE',
    start: pC,
    end: pD,
    isConstruction,
  };
  const l4: SketchLineEntity = {
    id: `${prefix}-l4-${idSuffix}`,
    type: 'LINE',
    start: pD,
    end: pA,
    isConstruction,
  };

  const diag1: SketchLineEntity = {
    id: `${prefix}-diag1-${idSuffix}`,
    type: 'LINE',
    start: { ...pA },
    end: { ...pC },
    isConstruction: true,
  };
  const diag2: SketchLineEntity = {
    id: `${prefix}-diag2-${idSuffix}`,
    type: 'LINE',
    start: { ...pB },
    end: { ...pD },
    isConstruction: true,
  };

  const centerPoint: SketchPointEntity = {
    id: `${prefix}-center-${idSuffix}`,
    type: 'POINT',
    position: { x: cx, y: cy },
    isConstruction: true,
  };

  // 13 條黃金約束系統 (零冗餘、零衝突、嚴格 4 DOF)
  const constraints: SketchConstraint[] = [
    // 1~4: 4 個角隅頂點重合約束
    {
      id: `c-coinc-c1-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: l1.id, subIndex: 1 },
        { entityId: l2.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-c2-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: l2.id, subIndex: 1 },
        { entityId: l3.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-c3-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: l3.id, subIndex: 1 },
        { entityId: l4.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-c4-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: l4.id, subIndex: 1 },
        { entityId: l1.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    // 5~8: 2 條對角線端點與矩形角點重合
    {
      id: `c-coinc-d1s-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: diag1.id, subIndex: 0 },
        { entityId: l1.id, subIndex: 0 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-d1e-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: diag1.id, subIndex: 1 },
        { entityId: l2.id, subIndex: 1 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-d2s-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: diag2.id, subIndex: 0 },
        { entityId: l1.id, subIndex: 1 },
      ],
      isDriving: true,
    },
    {
      id: `c-coinc-d2e-${idSuffix}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: diag2.id, subIndex: 1 },
        { entityId: l3.id, subIndex: 1 },
      ],
      isDriving: true,
    },
    // 9~12: 4 條外圍邊線水平與垂直正交定位
    {
      id: `c-horiz-l1-${idSuffix}`,
      type: 'HORIZONTAL',
      targets: [{ entityId: l1.id, subIndex: -1 }],
      isDriving: true,
    },
    {
      id: `c-horiz-l3-${idSuffix}`,
      type: 'HORIZONTAL',
      targets: [{ entityId: l3.id, subIndex: -1 }],
      isDriving: true,
    },
    {
      id: `c-vert-l2-${idSuffix}`,
      type: 'VERTICAL',
      targets: [{ entityId: l2.id, subIndex: -1 }],
      isDriving: true,
    },
    {
      id: `c-vert-l4-${idSuffix}`,
      type: 'VERTICAL',
      targets: [{ entityId: l4.id, subIndex: -1 }],
      isDriving: true,
    },
    // 13: 關鍵唯一定位中點約束：僅在對角線 1 加上中心點 MIDPOINT 約束 (絕對禁止在 diag2 加第 2 條中點約束)
    {
      id: `c-mid-center-${idSuffix}`,
      type: 'MIDPOINT',
      targets: [
        { entityId: centerPoint.id, subIndex: 0 },
        { entityId: diag1.id, subIndex: -1 },
      ],
      isDriving: true,
    },
  ];

  return {
    entities: [l1, l2, l3, l4, diag1, diag2, centerPoint],
    constraints,
    lines: [l1, l2, l3, l4],
    diagonals: [diag1, diag2],
    centerPoint,
  };
}
