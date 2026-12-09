/**
 * Gate 2.G E2E 測試專用 Mock 資料與幾何產生器
 * File: FreeWebCad/e2e/fixtures/cadMockData.ts
 *
 * 嚴格遵守 TypeScript Strict Mode (禁用 any, 禁用 @ts-ignore)
 */

import { SketchEntity, SketchLineEntity, SketchCircleEntity } from '../../src/types/sketch';

/**
 * 產生含有三種典型拓撲瑕疵的測試草圖圖元集合：
 * 1. T-Junction 丁字交點：l4 的端點 (0, 0) 落在 l1 中段
 * 2. 0.5mm 穿出毛刺 (Over-shoot Whiskers)：l1 兩端與 l2 起端穿出交點各 0.5mm
 * 3. 0.02mm 懸空未閉合微小間隙 (Missing Coincidence Gap)：l3 與 l4 間隙 0.02mm
 */
export function createFlawedSketchEntities(): Record<string, SketchEntity> {
  const l1: SketchLineEntity = {
    id: 'flawed-line-1',
    type: 'LINE',
    isConstruction: false,
    start: { x: -0.5, y: 0 },
    end: { x: 80.5, y: 0 },
  };

  const l2: SketchLineEntity = {
    id: 'flawed-line-2',
    type: 'LINE',
    isConstruction: false,
    start: { x: 80, y: -0.5 },
    end: { x: 80, y: 50 },
  };

  const l3: SketchLineEntity = {
    id: 'flawed-line-3',
    type: 'LINE',
    isConstruction: false,
    start: { x: 80, y: 50 },
    end: { x: 0.02, y: 50 }, // 0.02mm 懸空間隙
  };

  const l4: SketchLineEntity = {
    id: 'flawed-line-4',
    type: 'LINE',
    isConstruction: false,
    start: { x: 0, y: 50 },
    end: { x: 0, y: 0 }, // 落在 l1 中段形成 T-Junction
  };

  return {
    [l1.id]: l1,
    [l2.id]: l2,
    [l3.id]: l3,
    [l4.id]: l4,
  };
}

/**
 * 含有退化零長度圖元、重疊重複圖元與微小間隙的混合瑕疵草圖
 */
export function createDegenerateAndOverlapEntities(): Record<string, SketchEntity> {
  const base = createFlawedSketchEntities();

  // 退化極短線段 (< 1e-4 mm)
  const degenerateLine: SketchLineEntity = {
    id: 'degen-line-1',
    type: 'LINE',
    isConstruction: false,
    start: { x: 40, y: 25 },
    end: { x: 40.00001, y: 25.00001 },
  };

  // 完全重疊重複圖元
  const duplicateLine: SketchLineEntity = {
    id: 'dup-line-1',
    type: 'LINE',
    isConstruction: false,
    start: { x: -0.5, y: 0 },
    end: { x: 80.5, y: 0 },
  };

  return {
    ...base,
    [degenerateLine.id]: degenerateLine,
    [duplicateLine.id]: duplicateLine,
  };
}

/**
 * 具有參數化公式驗證的基底草圖圖元 (矩形 + 內部同心孔)
 */
export function createParametricBaseEntities(): Record<string, SketchEntity> {
  const rectL1: SketchLineEntity = {
    id: 'param-line-bottom',
    type: 'LINE',
    isConstruction: false,
    start: { x: 0, y: 0 },
    end: { x: 80, y: 0 },
  };

  const rectL2: SketchLineEntity = {
    id: 'param-line-right',
    type: 'LINE',
    isConstruction: false,
    start: { x: 80, y: 0 },
    end: { x: 80, y: 40 },
  };

  const rectL3: SketchLineEntity = {
    id: 'param-line-top',
    type: 'LINE',
    isConstruction: false,
    start: { x: 80, y: 40 },
    end: { x: 0, y: 40 },
  };

  const rectL4: SketchLineEntity = {
    id: 'param-line-left',
    type: 'LINE',
    isConstruction: false,
    start: { x: 0, y: 40 },
    end: { x: 0, y: 0 },
  };

  const centerHole: SketchCircleEntity = {
    id: 'param-hole-1',
    type: 'CIRCLE',
    isConstruction: false,
    center: { x: 40, y: 20 },
    radius: 10,
  };

  return {
    [rectL1.id]: rectL1,
    [rectL2.id]: rectL2,
    [rectL3.id]: rectL3,
    [rectL4.id]: rectL4,
    [centerHole.id]: centerHole,
  };
}

/**
 * AutoCAD R12/2000 DXF 測資：
 * 包含 LWPOLYLINE，其中頂點帶有 Group Code 42 (Bulge = 1.0) 形成半圓凸度圓弧
 */
export const MOCK_DXF_WITH_BULGE = `  0
SECTION
  2
ENTITIES
  0
LWPOLYLINE
  8
0
 70
1
 90
4
 10
0.0
 20
0.0
 42
1.0
 10
50.0
 20
0.0
 42
0.0
 10
50.0
 20
30.0
 42
0.0
 10
0.0
 20
30.0
 42
0.0
  0
ENDSEC
  0
EOF
`;

/**
 * 標準 SVG 2D 向量圖稿測資：
 * 具有 mm 物理單位、viewBox，且包含 Y 軸向下的 <path d="M... L... A... Z" />
 */
export const MOCK_SVG_WITH_PATH = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="100mm" height="50mm" viewBox="0 0 100 50">
  <path d="M 10 10 L 80 10 A 10 10 0 0 1 80 30 L 10 30 Z" fill="none" stroke="black" stroke-width="1" />
</svg>
`;

/**
 * 含有建構輔助線 (isConstruction) 與實線輪廓的測試草圖圖元集合
 */
export function createSketchWithConstructionLines(): Record<string, SketchEntity> {
  const solidLine: SketchLineEntity = {
    id: 'export-solid-line',
    type: 'LINE',
    isConstruction: false,
    start: { x: 0, y: 0 },
    end: { x: 60, y: 0 },
  };

  const solidCircle: SketchCircleEntity = {
    id: 'export-solid-circle',
    type: 'CIRCLE',
    isConstruction: false,
    center: { x: 30, y: 20 },
    radius: 15,
  };

  const constructionCenterline: SketchLineEntity = {
    id: 'export-construction-axis',
    type: 'LINE',
    isConstruction: true, // 輔助中心線，匯出 SVG 時應被自動過濾
    start: { x: -10, y: 20 },
    end: { x: 70, y: 20 },
  };

  return {
    [solidLine.id]: solidLine,
    [solidCircle.id]: solidCircle,
    [constructionCenterline.id]: constructionCenterline,
  };
}
