/**
 * Even-Odd 封閉輪廓奇偶挖空著色、圓弧屬性面板與狀態列守護單元測試
 * File: FreeWebCad/src/viewport/__tests__/sketchOverlayShading.test.ts
 *
 * 涵蓋任務 Task 2.24 核心規格驗證：
 * 1. DEF-16 (Issue 13): 封閉內孔 Even-Odd 奇偶複合路徑挖空（外矩形 + 內圓孔）
 * 2. 多層 Bullseye 拓撲層級（外矩形 -> 中圓孔 -> 內島嶼矩形）
 * 3. 同心圓孔洞層級判定（大圓 -> 小圓孔）
 * 4. 多個獨立不相交實體輪廓並行著色
 * 5. 直線＋圓弧 (D 形) 與槽口圖元之封閉迴路識別
 * 6. 建構線 (isConstruction: true) 隔離防護
 * 7. 懸空破口與自相交即時中斷著色（Amber Ring / Self-Intersection 早期返回）
 * 8. FAIL-06: useUIStore 狀態列草圖啟用時禁止初始化訊息無差別覆寫
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  findClosedLoops,
  buildCompoundContourPath,
  drawShadedSketchContours,
  isPointInPolygon,
  isLoopEnclosedBy,
  computePolygonArea,
} from '../SketchOverlay';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchDiagnosticReport,
} from '../../types/sketch';
import { useUIStore } from '../../store/useUIStore';

// 輔助函式：建立無瑕疵診斷報告
function createCleanReport(): SketchDiagnosticReport {
  return {
    openVertices: [],
    selfIntersections: [],
    overlappingSegments: [],
    canMakeWireFace: true,
  };
}

// 輔助函式：建立模擬 CanvasRenderingContext2D
function createMockCanvasContext() {
  const calls: { method: string; args: unknown[] }[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save: vi.fn(() => calls.push({ method: 'save', args: [] })),
    restore: vi.fn(() => calls.push({ method: 'restore', args: [] })),
    beginPath: vi.fn(() => calls.push({ method: 'beginPath', args: [] })),
    closePath: vi.fn(() => calls.push({ method: 'closePath', args: [] })),
    moveTo: vi.fn((x: number, y: number) => calls.push({ method: 'moveTo', args: [x, y] })),
    lineTo: vi.fn((x: number, y: number) => calls.push({ method: 'lineTo', args: [x, y] })),
    arc: vi.fn((...args: unknown[]) => calls.push({ method: 'arc', args })),
    fill: vi.fn((...args: unknown[]) => calls.push({ method: 'fill', args })),
    stroke: vi.fn((...args: unknown[]) => calls.push({ method: 'stroke', args })),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('Task 2.24: Even-Odd Shading and UI Exposure', () => {
  beforeEach(() => {
    useUIStore.setState({
      activeSketchId: null,
      statusMessage: 'Ready',
    });
  });

  describe('1. DEF-16 (Issue 13): 封閉內孔 Even-Odd 複合路徑奇偶鏤空填充', () => {
    it('矩形內部包含一獨立圓孔：正確識別外框為 Boundary、內孔為 Hole，且呼叫 fill(compoundPath, "evenodd")', () => {
      // 外矩形: 100 x 80 (-50,-40 到 50,40)
      const l1: SketchLineEntity = {
        id: 'rect-l1',
        type: 'LINE',
        start: { x: -50, y: -40 },
        end: { x: 50, y: -40 },
        isConstruction: false,
      };
      const l2: SketchLineEntity = {
        id: 'rect-l2',
        type: 'LINE',
        start: { x: 50, y: -40 },
        end: { x: 50, y: 40 },
        isConstruction: false,
      };
      const l3: SketchLineEntity = {
        id: 'rect-l3',
        type: 'LINE',
        start: { x: 50, y: 40 },
        end: { x: -50, y: 40 },
        isConstruction: false,
      };
      const l4: SketchLineEntity = {
        id: 'rect-l4',
        type: 'LINE',
        start: { x: -50, y: 40 },
        end: { x: -50, y: -40 },
        isConstruction: false,
      };

      // 內部同心圓孔: 中心 (0, 0), 半徑 15
      const holeCircle: SketchCircleEntity = {
        id: 'circle-hole-1',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 15,
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        [l1.id]: l1,
        [l2.id]: l2,
        [l3.id]: l3,
        [l4.id]: l4,
        [holeCircle.id]: holeCircle,
      };

      // 提取迴路
      const loops = findClosedLoops(entities);
      expect(loops).toHaveLength(2);

      const outerLoop = loops.find((l) => l.type === 'CURVE_CYCLE');
      const innerLoop = loops.find((l) => l.type === 'CIRCLE');

      expect(outerLoop).toBeDefined();
      expect(innerLoop).toBeDefined();

      // 外矩形為外邊界 (Depth 0, isHole: false)
      expect(outerLoop!.depth).toBe(0);
      expect(outerLoop!.isHole).toBe(false);

      // 內部圓形為孔洞 (Depth 1, isHole: true)
      expect(innerLoop!.depth).toBe(1);
      expect(innerLoop!.isHole).toBe(true);
      expect(isLoopEnclosedBy(innerLoop!, outerLoop!)).toBe(true);
      expect(isLoopEnclosedBy(outerLoop!, innerLoop!)).toBe(false);
      expect(computePolygonArea(outerLoop!.points)).toBe(8000);
      expect(isPointInPolygon({ x: 0, y: 0 }, outerLoop!.points)).toBe(true);
      expect(isPointInPolygon({ x: 999, y: 999 }, outerLoop!.points)).toBe(false);

      // 驗證 Canvas 著色
      const { ctx, calls } = createMockCanvasContext();
      const sketchToScreen = (p: { x: number; y: number }) => ({ x: p.x + 500, y: p.y + 300 });

      const directPath = buildCompoundContourPath(loops, sketchToScreen);
      expect(directPath).toBeDefined();

      const res = drawShadedSketchContours(ctx, entities, sketchToScreen, createCleanReport());
      expect(res.loops).toHaveLength(2);
      expect(res.compoundPath).not.toBeNull();

      // 顏色必須為 SolidWorks 經典天藍色
      expect(ctx.fillStyle).toBe('rgba(59, 130, 246, 0.12)');

      // 必須使用 'evenodd' 奇偶規則填充
      const fillCalls = calls.filter((c) => c.method === 'fill');
      expect(fillCalls).toHaveLength(1);
      expect(fillCalls[0].args[1]).toBe('evenodd');
    });

    it('同心雙圓：外圓半徑 40，內圓孔半徑 15，正確識別內孔並生成 Even-Odd 鏤空', () => {
      const outerCircle: SketchCircleEntity = {
        id: 'c-outer',
        type: 'CIRCLE',
        center: { x: 20, y: 20 },
        radius: 40,
        isConstruction: false,
      };
      const innerCircle: SketchCircleEntity = {
        id: 'c-inner',
        type: 'CIRCLE',
        center: { x: 20, y: 20 },
        radius: 15,
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        [outerCircle.id]: outerCircle,
        [innerCircle.id]: innerCircle,
      };

      const loops = findClosedLoops(entities);
      expect(loops).toHaveLength(2);

      const outer = loops.find((l) => l.id === 'c-outer')!;
      const inner = loops.find((l) => l.id === 'c-inner')!;

      expect(outer.depth).toBe(0);
      expect(outer.isHole).toBe(false);
      expect(inner.depth).toBe(1);
      expect(inner.isHole).toBe(true);

      const { ctx, calls } = createMockCanvasContext();
      drawShadedSketchContours(ctx, entities, (p) => p, createCleanReport());

      const fillCall = calls.find((c) => c.method === 'fill');
      expect(fillCall).toBeDefined();
      expect(fillCall?.args[1]).toBe('evenodd');
    });
  });

  describe('2. Bullseye 三層嵌套拓撲層級（外矩形 -> 中圓孔 -> 內島嶼小矩形）', () => {
    it('三層 Bullseye 正確判定深度：外框(0) -> 孔洞(1) -> 內島(2)，奇偶填充自然重現島嶼填色', () => {
      // 1. 最外層矩形: -60,-60 到 60,60
      const l1: SketchLineEntity = { id: 'b-l1', type: 'LINE', start: { x: -60, y: -60 }, end: { x: 60, y: -60 }, isConstruction: false };
      const l2: SketchLineEntity = { id: 'b-l2', type: 'LINE', start: { x: 60, y: -60 }, end: { x: 60, y: 60 }, isConstruction: false };
      const l3: SketchLineEntity = { id: 'b-l3', type: 'LINE', start: { x: 60, y: 60 }, end: { x: -60, y: 60 }, isConstruction: false };
      const l4: SketchLineEntity = { id: 'b-l4', type: 'LINE', start: { x: -60, y: 60 }, end: { x: -60, y: -60 }, isConstruction: false };

      // 2. 中間圓孔: 中心 (0, 0), 半徑 35
      const midCircle: SketchCircleEntity = {
        id: 'b-mid-circle',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 35,
        isConstruction: false,
      };

      // 3. 中心島嶼小矩形: -10,-10 到 10,10
      const il1: SketchLineEntity = { id: 'i-l1', type: 'LINE', start: { x: -10, y: -10 }, end: { x: 10, y: -10 }, isConstruction: false };
      const il2: SketchLineEntity = { id: 'i-l2', type: 'LINE', start: { x: 10, y: -10 }, end: { x: 10, y: 10 }, isConstruction: false };
      const il3: SketchLineEntity = { id: 'i-l3', type: 'LINE', start: { x: 10, y: 10 }, end: { x: -10, y: 10 }, isConstruction: false };
      const il4: SketchLineEntity = { id: 'i-l4', type: 'LINE', start: { x: -10, y: 10 }, end: { x: -10, y: -10 }, isConstruction: false };

      const entities: Record<string, SketchEntity> = {
        [l1.id]: l1, [l2.id]: l2, [l3.id]: l3, [l4.id]: l4,
        [midCircle.id]: midCircle,
        [il1.id]: il1, [il2.id]: il2, [il3.id]: il3, [il4.id]: il4,
      };

      const loops = findClosedLoops(entities);
      expect(loops).toHaveLength(3);

      const outer = loops.find((l) => l.area > 10000)!;
      const circle = loops.find((l) => l.type === 'CIRCLE')!;
      const island = loops.find((l) => l.area < 1000)!;

      // 深度斷言
      expect(outer.depth).toBe(0);
      expect(outer.isHole).toBe(false);

      expect(circle.depth).toBe(1);
      expect(circle.isHole).toBe(true); // 孔洞

      expect(island.depth).toBe(2);
      expect(island.isHole).toBe(false); // 島嶼實體
    });
  });

  describe('3. 多個獨立不相交輪廓與複雜曲線輪廓', () => {
    it('畫布上存在兩個分開的獨立矩形：兩個皆為外邊界 (Depth 0, isHole: false)', () => {
      // 矩形 A: (-100, -20) 到 (-60, 20)
      const a1: SketchLineEntity = { id: 'a1', type: 'LINE', start: { x: -100, y: -20 }, end: { x: -60, y: -20 }, isConstruction: false };
      const a2: SketchLineEntity = { id: 'a2', type: 'LINE', start: { x: -60, y: -20 }, end: { x: -60, y: 20 }, isConstruction: false };
      const a3: SketchLineEntity = { id: 'a3', type: 'LINE', start: { x: -60, y: 20 }, end: { x: -100, y: 20 }, isConstruction: false };
      const a4: SketchLineEntity = { id: 'a4', type: 'LINE', start: { x: -100, y: 20 }, end: { x: -100, y: -20 }, isConstruction: false };

      // 矩形 B: (60, -20) 到 (100, 20)
      const b1: SketchLineEntity = { id: 'b1', type: 'LINE', start: { x: 60, y: -20 }, end: { x: 100, y: -20 }, isConstruction: false };
      const b2: SketchLineEntity = { id: 'b2', type: 'LINE', start: { x: 100, y: -20 }, end: { x: 100, y: 20 }, isConstruction: false };
      const b3: SketchLineEntity = { id: 'b3', type: 'LINE', start: { x: 100, y: 20 }, end: { x: 60, y: 20 }, isConstruction: false };
      const b4: SketchLineEntity = { id: 'b4', type: 'LINE', start: { x: 60, y: 20 }, end: { x: 60, y: -20 }, isConstruction: false };

      const entities: Record<string, SketchEntity> = {
        [a1.id]: a1, [a2.id]: a2, [a3.id]: a3, [a4.id]: a4,
        [b1.id]: b1, [b2.id]: b2, [b3.id]: b3, [b4.id]: b4,
      };

      const loops = findClosedLoops(entities);
      expect(loops).toHaveLength(2);
      expect(loops[0].depth).toBe(0);
      expect(loops[0].isHole).toBe(false);
      expect(loops[1].depth).toBe(0);
      expect(loops[1].isHole).toBe(false);
    });

    it('直線與圓弧組成之半圓 D 形封閉輪廓：能成功閉環追蹤成面', () => {
      // 直徑線: (-20, 0) -> (20, 0)
      const line: SketchLineEntity = {
        id: 'd-line',
        type: 'LINE',
        start: { x: -20, y: 0 },
        end: { x: 20, y: 0 },
        isConstruction: false,
      };
      // 上半圓弧: center (0, 0), radius 20, 0 -> PI
      const arc: SketchArcEntity = {
        id: 'd-arc',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 20,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };

      const entities: Record<string, SketchEntity> = {
        [line.id]: line,
        [arc.id]: arc,
      };

      const loops = findClosedLoops(entities);
      expect(loops).toHaveLength(1);
      expect(loops[0].type).toBe('CURVE_CYCLE');
      expect(loops[0].entityIds).toContain('d-line');
      expect(loops[0].entityIds).toContain('d-arc');
      expect(loops[0].depth).toBe(0);
    });

    it('槽口圖元 (SLOT)：能獨立成面並支援 Even-Odd 挖空', () => {
      const slot: SketchSlotEntity = {
        id: 'slot-1',
        type: 'SLOT',
        center1: { x: -30, y: 0 },
        center2: { x: 30, y: 0 },
        radius: 15,
        isConstruction: false,
      };

      const loops = findClosedLoops({ [slot.id]: slot });
      expect(loops).toHaveLength(1);
      expect(loops[0].type).toBe('SLOT');
      expect(loops[0].depth).toBe(0);
      expect(loops[0].area).toBeGreaterThan(0);
    });
  });

  describe('4. 建構線隔離防護 (isConstruction === true)', () => {
    it('矩形內部存在一條對角建構線：建構線被完全排除，不干擾封閉輪廓成面', () => {
      const l1: SketchLineEntity = { id: 'c-l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false };
      const l2: SketchLineEntity = { id: 'c-l2', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 50, y: 30 }, isConstruction: false };
      const l3: SketchLineEntity = { id: 'c-l3', type: 'LINE', start: { x: 50, y: 30 }, end: { x: 0, y: 30 }, isConstruction: false };
      const l4: SketchLineEntity = { id: 'c-l4', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 0, y: 0 }, isConstruction: false };

      // 對角輔助虛線
      const diag: SketchLineEntity = {
        id: 'c-diag',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 30 },
        isConstruction: true,
      };

      const entities: Record<string, SketchEntity> = {
        [l1.id]: l1, [l2.id]: l2, [l3.id]: l3, [l4.id]: l4,
        [diag.id]: diag,
      };

      const loops = findClosedLoops(entities);
      expect(loops).toHaveLength(1);
      expect(loops[0].entityIds).not.toContain('c-diag');
    });
  });

  describe('5. 診斷破口與自相交防護', () => {
    it('存在懸空破口 (openVertices > 0) 時，著色演算法立即中斷，不呼叫 ctx.fill()', () => {
      const line: SketchLineEntity = {
        id: 'open-line',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };

      const report: SketchDiagnosticReport = {
        openVertices: [{ x: 0, y: 0 }],
        selfIntersections: [],
        overlappingSegments: [],
        canMakeWireFace: false,
      };

      const { ctx, calls } = createMockCanvasContext();
      const res = drawShadedSketchContours(ctx, { [line.id]: line }, (p) => p, report);

      expect(res.loops).toHaveLength(0);
      expect(res.compoundPath).toBeNull();
      const fillCalls = calls.filter((c) => c.method === 'fill');
      expect(fillCalls).toHaveLength(0);
    });

    it('存在自相交 (selfIntersections > 0) 時，著色演算法立即中斷', () => {
      const report: SketchDiagnosticReport = {
        openVertices: [],
        selfIntersections: [{ x: 25, y: 25 }],
        overlappingSegments: [],
        canMakeWireFace: false,
      };

      const { ctx, calls } = createMockCanvasContext();
      const res = drawShadedSketchContours(ctx, {}, (p) => p, report);

      expect(res.loops).toHaveLength(0);
      const fillCalls = calls.filter((c) => c.method === 'fill');
      expect(fillCalls).toHaveLength(0);
    });
  });

  describe('6. FAIL-06: 狀態列訊息守護邏輯 (useUIStore & App.tsx)', () => {
    it('當草圖未啟動 (activeSketchId === null) 時，正常接受幾何核心就緒訊息', () => {
      useUIStore.setState({ activeSketchId: null, statusMessage: '載入 WASM 幾何核心 (50%)...' });

      useUIStore.getState().setStatusMessage('幾何核心已就緒');
      expect(useUIStore.getState().statusMessage).toBe('幾何核心已就緒');
    });

    it('當草圖處於啟用狀態 (activeSketchId !== null) 時，拒絕被初始化訊息覆寫最新草圖訊息', () => {
      useUIStore.setState({
        activeSketchId: 'sketch-active-1',
        statusMessage: '欠定義 (DOF: 4 | 0/4 完全約束)',
      });

      // 嘗試以 WASM 初始化完成訊息覆寫
      useUIStore.getState().setStatusMessage('幾何核心已就緒');
      // 狀態列必須維持草圖當前狀態，禁止被覆寫！
      expect(useUIStore.getState().statusMessage).toBe('欠定義 (DOF: 4 | 0/4 完全約束)');

      // 嘗試以加載進度訊息覆寫
      useUIStore.getState().setStatusMessage('載入 WASM 幾何核心 (90%)...');
      expect(useUIStore.getState().statusMessage).toBe('欠定義 (DOF: 4 | 0/4 完全約束)');

      // 但正常的使用者操作或草圖提示可以更新
      useUIStore.getState().setStatusMessage('已切換為修剪圖元');
      expect(useUIStore.getState().statusMessage).toBe('已切換為修剪圖元');
    });
  });
});
