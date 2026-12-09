/**
 * Conic Curves and B-Spline Viewport Tools Unit Test Suite
 * File: FreeWebCad/src/viewport/__tests__/conicsAndBSplineViewportTools.test.ts
 *
 * 涵蓋測試項目：
 * 測試 1：模擬 3 次點擊 EllipseTool，成功產出符合座標與長短軸半徑的 ELLIPSE 圖元與中心十字線。
 * 測試 2：模擬點擊 4 個控制點並按下 Enter，BSplineTool 產出階數為 3 且 poles 長度為 4 的 BSPLINE 圖元。
 * 測試 3：snapInference 靠近橢圓長軸頂點時正確返回 QUADRANT 鎖點與座標（亦涵蓋 CENTER 與 FOCUS）。
 * 測試 4：在屬性面板更新橢圓幾何參數（長半徑 A），驗證 Zustand Store 內圖元參數正確更新且歷史 Undo/Redo 棧可復原。
 * 附加測試：PartialEllipseTool 4 步繪製橢圓弧、ParabolaTool 3 步繪製拋物線、B-Spline 控制點鎖點與命中檢測。
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { EllipseTool } from '../tools/EllipseTool';
import { PartialEllipseTool } from '../tools/PartialEllipseTool';
import { ParabolaTool } from '../tools/ParabolaTool';
import { BSplineTool } from '../tools/BSplineTool';
import { findSnapInference } from '../interaction/snapInference';
import { hitTestSketchEntityScreen } from '../interaction/hitTest';
import { useSketchStore } from '../../store/useSketchStore';
import {
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchArcOfParabolaEntity,
  SketchBSplineEntity,
} from '../../types/sketch';

describe('Task 3.39: Conics and B-Spline Viewport Tools & Snap Suite', () => {
  beforeEach(() => {
    // 重設 Zustand 草圖狀態
    useSketchStore.setState({
      entities: {},
      constraints: {},
      selectedEntityIds: [],
      sketchPast: [],
      sketchFuture: [],
      activeTool: 'SELECT',
    });
  });

  // =========================================================================
  // 測試 1：模擬 3 次點擊 EllipseTool，成功產出符合座標與長短軸半徑的 ELLIPSE 圖元
  // =========================================================================
  it('測試 1: 模擬 3 次點擊 EllipseTool，成功產出符合座標與長短軸半徑的 ELLIPSE 圖元', () => {
    const tool = new EllipseTool();
    expect(tool.getStep()).toBe(0);

    // 第 1 步：點擊確定橢圓中心點 C(10, 20)
    const step1Res = tool.onMouseDown({ x: 10, y: 20 });
    expect(step1Res.finished).toBe(false);
    expect(step1Res.step).toBe(1);
    expect(tool.getStep()).toBe(1);

    // 移動滑鼠拉伸長軸
    tool.onMouseMove({ x: 50, y: 20 });
    const preview1 = tool.getPreview();
    expect(preview1).not.toBeNull();
    expect(preview1?.majorRadius).toBeCloseTo(40, 3);
    expect(preview1?.rotation).toBeCloseTo(0, 3);

    // 第 2 步：點擊確定長軸端點 P1(50, 20)
    const step2Res = tool.onMouseDown({ x: 50, y: 20 });
    expect(step2Res.finished).toBe(false);
    expect(step2Res.step).toBe(2);
    expect(tool.getStep()).toBe(2);

    // 移動滑鼠拉伸短軸
    tool.onMouseMove({ x: 50, y: 45 });
    const preview2 = tool.getPreview();
    expect(preview2).not.toBeNull();
    expect(preview2?.minorRadius).toBeCloseTo(25, 3);

    // 第 3 步：點擊確定短軸端點 P2(50, 45)
    const step3Res = tool.onMouseDown({ x: 50, y: 45 });
    expect(step3Res.finished).toBe(true);
    expect(step3Res.entity).toBeDefined();

    const entity = step3Res.entity as SketchEllipseEntity;
    expect(entity.type).toBe('ELLIPSE');
    expect(entity.center.x).toBeCloseTo(10, 3);
    expect(entity.center.y).toBeCloseTo(20, 3);
    expect(entity.majorRadius).toBeCloseTo(40, 3);
    expect(entity.minorRadius).toBeCloseTo(25, 3);
    expect(entity.rotation).toBeCloseTo(0, 3);

    // 驗證輔助十字線 (長短軸建構線)
    expect(step3Res.auxEntities).toBeDefined();
    expect(step3Res.auxEntities?.length).toBe(2);
    step3Res.auxEntities?.forEach((aux) => {
      expect(aux.type).toBe('LINE');
      expect(aux.isConstruction).toBe(true);
    });

    // 繪製完成後狀態機自動歸零
    expect(tool.getStep()).toBe(0);
  });

  // =========================================================================
  // 測試 2：模擬點擊 4 個控制點並按下 Enter，BSplineTool 產出階數為 3 且 poles 長度為 4 的 BSPLINE 圖元
  // =========================================================================
  it('測試 2: 模擬點擊 4 個控制點並按下 Enter，BSplineTool 產出階數為 3 且 poles 長度為 4 的 BSPLINE 圖元', () => {
    const tool = new BSplineTool({ degree: 3 });
    expect(tool.getPoles().length).toBe(0);

    // 連續點擊 4 個控制多邊形頂點
    tool.onMouseDown({ x: 0, y: 0 });
    expect(tool.getPoles().length).toBe(1);

    tool.onMouseMove({ x: 10, y: 20 });
    tool.onMouseDown({ x: 10, y: 20 });
    expect(tool.getPoles().length).toBe(2);

    tool.onMouseMove({ x: 30, y: 20 });
    tool.onMouseDown({ x: 30, y: 20 });
    expect(tool.getPoles().length).toBe(3);

    tool.onMouseMove({ x: 40, y: 0 });
    tool.onMouseDown({ x: 40, y: 0 });
    expect(tool.getPoles().length).toBe(4);

    // 驗證預覽曲線及 De Boor 細分點數
    const preview = tool.getPreview({ x: 50, y: -10 });
    expect(preview).not.toBeNull();
    expect(preview?.evaluatedPoints.length).toBeGreaterThan(10);

    // 按下 Enter 鍵結束繪製
    const finishRes = tool.handleKeyDown('Enter');
    expect(finishRes.finished).toBe(true);
    expect(finishRes.entity).toBeDefined();

    const bspline = finishRes.entity as SketchBSplineEntity;
    expect(bspline.type).toBe('BSPLINE');
    expect(bspline.degree).toBe(3);
    expect(bspline.poles.length).toBe(4);
    expect(bspline.poles[0]).toEqual({ x: 0, y: 0 });
    expect(bspline.poles[1]).toEqual({ x: 10, y: 20 });
    expect(bspline.poles[2]).toEqual({ x: 30, y: 20 });
    expect(bspline.poles[3]).toEqual({ x: 40, y: 0 });
    expect(bspline.periodic).toBe(false);
    expect(bspline.showControlPolygon).toBe(true);

    // 結束後狀態機已清空
    expect(tool.getPoles().length).toBe(0);
  });

  // =========================================================================
  // 測試 3：snapInference 靠近橢圓長軸頂點時正確返回 QUADRANT 鎖點與座標
  // =========================================================================
  it('測試 3: snapInference 靠近橢圓長軸頂點時正確返回 QUADRANT 鎖點與座標 (含 CENTER, FOCUS)', () => {
    const ellipse: SketchEllipseEntity = {
      id: 'el-snap-test',
      type: 'ELLIPSE',
      center: { x: 100, y: 50 },
      majorRadius: 50,
      minorRadius: 30,
      rotation: 0,
      isConstruction: false,
    };
    const entities = { [ellipse.id]: ellipse };

    // 1. 靠近右側長軸頂點 (150, 50)
    const snapMajorRight = findSnapInference({ x: 149.8, y: 50.1 }, entities);
    expect(snapMajorRight).not.toBeNull();
    expect(snapMajorRight?.type).toBe('QUADRANT');
    expect(snapMajorRight?.point.x).toBeCloseTo(150, 2);
    expect(snapMajorRight?.point.y).toBeCloseTo(50, 2);

    // 2. 靠近左側長軸頂點 (50, 50)
    const snapMajorLeft = findSnapInference({ x: 50.2, y: 49.9 }, entities);
    expect(snapMajorLeft).not.toBeNull();
    expect(snapMajorLeft?.type).toBe('QUADRANT');
    expect(snapMajorLeft?.point.x).toBeCloseTo(50, 2);
    expect(snapMajorLeft?.point.y).toBeCloseTo(50, 2);

    // 3. 靠近上側短軸頂點 (100, 80)
    const snapMinorTop = findSnapInference({ x: 100.1, y: 79.8 }, entities);
    expect(snapMinorTop).not.toBeNull();
    expect(snapMinorTop?.type).toBe('QUADRANT');
    expect(snapMinorTop?.point.x).toBeCloseTo(100, 2);
    expect(snapMinorTop?.point.y).toBeCloseTo(80, 2);

    // 4. 靠近中心點 (100, 50)
    const snapCenter = findSnapInference({ x: 100.1, y: 49.9 }, entities);
    expect(snapCenter).not.toBeNull();
    expect(snapCenter?.type).toBe('CENTER');
    expect(snapCenter?.point.x).toBeCloseTo(100, 2);
    expect(snapCenter?.point.y).toBeCloseTo(50, 2);

    // 5. 靠近右側焦點 F1 (c = sqrt(50^2 - 30^2) = 40, 即 (140, 50))
    const snapFocusRight = findSnapInference({ x: 139.8, y: 50.1 }, entities);
    expect(snapFocusRight).not.toBeNull();
    expect(snapFocusRight?.type).toBe('FOCUS');
    expect(snapFocusRight?.point.x).toBeCloseTo(140, 2);
    expect(snapFocusRight?.point.y).toBeCloseTo(50, 2);
    expect(snapFocusRight?.focusIndex).toBe(1);

    // 6. 靠近左側焦點 F2 (即 (60, 50))
    const snapFocusLeft = findSnapInference({ x: 60.2, y: 49.9 }, entities);
    expect(snapFocusLeft).not.toBeNull();
    expect(snapFocusLeft?.type).toBe('FOCUS');
    expect(snapFocusLeft?.point.x).toBeCloseTo(60, 2);
    expect(snapFocusLeft?.point.y).toBeCloseTo(50, 2);
    expect(snapFocusLeft?.focusIndex).toBe(2);
  });

  // =========================================================================
  // 測試 4：在屬性面板更新幾何參數，驗證 Zustand Store 內圖元參數正確更新且 Undo/Redo 棧可復原
  // =========================================================================
  it('測試 4: 在屬性面板更新長軸數值，驗證 Zustand Store 內圖元參數正確更新且歷史 Undo/Redo 棧可復原', () => {
    const store = useSketchStore.getState();
    const initialEllipse: SketchEllipseEntity = {
      id: 'ellipse-prop-1',
      type: 'ELLIPSE',
      center: { x: 10, y: 15 },
      majorRadius: 50,
      minorRadius: 25,
      rotation: 0,
      isConstruction: false,
    };

    // 加入初始橢圓
    store.addEntity(initialEllipse);
    store.selectEntity(initialEllipse.id);

    expect(useSketchStore.getState().entities[initialEllipse.id]).toBeDefined();
    expect(useSketchStore.getState().entities[initialEllipse.id].type).toBe('ELLIPSE');
    const entBefore = useSketchStore.getState().entities[initialEllipse.id] as SketchEllipseEntity;
    expect(entBefore.majorRadius).toBe(50);
    expect(entBefore.minorRadius).toBe(25);

    // 模擬屬性面板 EllipsePropertyPanel 的 handleUpdate 流程：
    // 1. pushSketchSnapshot()
    // 2. updateEntity(id, updates)
    useSketchStore.getState().pushSketchSnapshot();
    useSketchStore.getState().updateEntity(initialEllipse.id, {
      majorRadius: 80,
      minorRadius: 40,
    });

    const entAfterUpdate = useSketchStore.getState().entities[initialEllipse.id] as SketchEllipseEntity;
    expect(entAfterUpdate.majorRadius).toBe(80);
    expect(entAfterUpdate.minorRadius).toBe(40);
    expect(useSketchStore.getState().sketchPast.length).toBeGreaterThan(0);

    // 執行 Undo
    const undoSuccess = useSketchStore.getState().undoSketch();
    expect(undoSuccess).toBe(true);

    const entAfterUndo = useSketchStore.getState().entities[initialEllipse.id] as SketchEllipseEntity;
    expect(entAfterUndo.majorRadius).toBe(50);
    expect(entAfterUndo.minorRadius).toBe(25);

    // 執行 Redo
    const redoSuccess = useSketchStore.getState().redoSketch();
    expect(redoSuccess).toBe(true);

    const entAfterRedo = useSketchStore.getState().entities[initialEllipse.id] as SketchEllipseEntity;
    expect(entAfterRedo.majorRadius).toBe(80);
    expect(entAfterRedo.minorRadius).toBe(40);
  });

  // =========================================================================
  // 附加測試：PartialEllipseTool 4 步點擊生成 ARC_OF_ELLIPSE
  // =========================================================================
  it('附加測試: PartialEllipseTool 4 步點擊生成 ARC_OF_ELLIPSE', () => {
    const tool = new PartialEllipseTool();
    expect(tool.getStep()).toBe(0);

    // 1. 中心點
    tool.onMouseDown({ x: 0, y: 0 });
    expect(tool.getStep()).toBe(1);

    // 2. 長軸端點
    tool.onMouseMove({ x: 40, y: 0 });
    tool.onMouseDown({ x: 40, y: 0 });
    expect(tool.getStep()).toBe(2);

    // 3. 短軸端點
    tool.onMouseMove({ x: 0, y: 20 });
    tool.onMouseDown({ x: 0, y: 20 });
    expect(tool.getStep()).toBe(3);

    // 4. 掃掠終端點
    tool.onMouseMove({ x: -40, y: 0 });
    const res = tool.onMouseDown({ x: -40, y: 0 });
    expect(res.finished).toBe(true);
    expect(res.entity).toBeDefined();

    const arc = res.entity as SketchArcOfEllipseEntity;
    expect(arc.type).toBe('ARC_OF_ELLIPSE');
    expect(arc.majorRadius).toBeCloseTo(40, 2);
    expect(arc.minorRadius).toBeCloseTo(20, 2);
    expect(tool.getStep()).toBe(0);
  });

  // =========================================================================
  // 附加測試：ParabolaTool 3 步點擊生成 ARC_OF_PARABOLA
  // =========================================================================
  it('附加測試: ParabolaTool 3 步點擊生成 ARC_OF_PARABOLA', () => {
    const tool = new ParabolaTool();
    expect(tool.getStep()).toBe(0);

    // 1. 頂點
    tool.onMouseDown({ x: 10, y: 10 });
    expect(tool.getStep()).toBe(1);

    // 2. 焦點/軸向 (focal length = 15, horizontal)
    tool.onMouseMove({ x: 25, y: 10 });
    tool.onMouseDown({ x: 25, y: 10 });
    expect(tool.getStep()).toBe(2);

    // 3. 弧範圍
    tool.onMouseMove({ x: 25, y: 30 });
    const res = tool.onMouseDown({ x: 25, y: 30 });
    expect(res.finished).toBe(true);
    expect(res.entity).toBeDefined();

    const par = res.entity as SketchArcOfParabolaEntity;
    expect(par.type).toBe('ARC_OF_PARABOLA');
    expect(par.vertex).toEqual({ x: 10, y: 10 });
    expect(par.focalLength).toBeCloseTo(15, 2);
    expect(par.rotation).toBeCloseTo(0, 2);
    expect(tool.getStep()).toBe(0);
  });

  // =========================================================================
  // 附加測試：B-Spline 控制點鎖點推論與視埠拾取命中
  // =========================================================================
  it('附加測試: B-Spline 控制點 CONTROL_POINT 鎖點推論與命中檢測', () => {
    const bspline: SketchBSplineEntity = {
      id: 'bs-test',
      type: 'BSPLINE',
      degree: 3,
      poles: [
        { x: 10, y: 10 },
        { x: 25, y: 40 },
        { x: 55, y: 40 },
        { x: 70, y: 10 },
      ],
      periodic: false,
      isConstruction: false,
    };
    const entities = { [bspline.id]: bspline };

    // 靠近控制點 1: (25, 40)
    const snapPole = findSnapInference({ x: 24.8, y: 40.2 }, entities);
    expect(snapPole).not.toBeNull();
    expect(snapPole?.type).toBe('CONTROL_POINT');
    expect(snapPole?.point.x).toBeCloseTo(25, 2);
    expect(snapPole?.point.y).toBeCloseTo(40, 2);
    expect(snapPole?.poleIndex).toBe(1);

    // 靠近起點: (10, 10)
    const snapStart = findSnapInference({ x: 10.1, y: 9.9 }, entities);
    expect(snapStart).not.toBeNull();
    expect(snapStart?.type).toBe('ENDPOINT');
    expect(snapStart?.point.x).toBeCloseTo(10, 2);
    expect(snapStart?.point.y).toBeCloseTo(10, 2);

    // 測試命中拾取：利用等比座標投影檢測命中
    const toScreen = (p: { x: number; y: number }) => ({ x: p.x * 10, y: p.y * 10 });
    // 曲線中段大約在 (40, 32.5) 附近
    const isHit = hitTestSketchEntityScreen(bspline, { x: 400, y: 320 }, toScreen, 20);
    expect(isHit).toBe(true);
  });
});
