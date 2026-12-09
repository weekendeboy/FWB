/**
 * Task 3.43 實測問題 2 與 2D 圓錐曲線 / B-Spline 全鏈路互動驗收測試：
 * 1. 統一版 hitTestSketchEntityScreen（雙重簽章與跨檔 re-export）覆蓋全 12 種草圖圖元
 * 2. 選取握把、本體拾取與 hover 可拖曳游標 (isPointOverDraggable)
 * 3. PlaneGCS dragSolve 對部分橢圓弧、拋物線/弧、雙曲線與 B-Spline 之拖曳收斂
 * 4. B-Spline 雙擊尾部去重 (deduplicateTrailingBSplinePoles) 與繪製鎖點約束寫入
 * 5. 藍綠框選 (Window 完全包含 vs Crossing 接觸即選) 對圓錐曲線與 B-Spline 成立
 * 6. SPLIT / OFFSET / EXTEND 修改工具解除硬編碼阻擋
 * 7. 智慧型尺寸拾取/放置、getTargetPoint2D、intersectRayWithEntity 與 FOCUS subIndex=5
 * 8. RelationDefinitions 支援圓錐曲線/B-Spline，EllipsePropertyPanel 支援選取編輯 ARC_OF_PARABOLA
 *
 * File: FreeWebCad/src/viewport/__tests__/conicsBSplineSelectionAndModify.test.ts
 */

import React from 'react';
import ReactDOMServer from 'react-dom/server';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { SketchSolver } from '../../workers/sketch/sketchSolver';
import {
  Point2D,
  SketchEntity,
  SketchConstraint,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
  SketchSlotEntity,
  SketchLineEntity,
  SnapInference,
} from '../../types/sketch';
import {
  hitTestSketchEntityScreen as hitTestFromUtils,
  intersectRayWithEntity,
} from '../../utils/sketchGeometry';
import { hitTestSketchEntityScreen as hitTestFromViewport } from '../interaction/hitTest';
import { findSnapInference } from '../interaction/snapInference';
import { getTargetPoint2D } from '../../store/slices/sketchStoreHelpers';
import { handleSelectPointerDown } from '../sketchOverlay/sketchSelectHandler';
import { isPointOverDraggable } from '../sketchOverlay/sketchPointerMoveHover';
import { isEntityInBox } from '../sketchOverlay/sketchBoxSelection';
import { handleModifyToolsPointerDown } from '../sketchOverlay/sketchModifyToolsHandler';
import {
  handleDrawCurveToolsPointerDown,
  deduplicateTrailingBSplinePoles,
  consumeBSplineSnapConstraints,
} from '../sketchOverlay/sketchDrawCurveTools';
import { SketchDrawState, SketchToolActionContext } from '../sketchOverlay/sketchOverlayTypes';
import { findDimensionHoverTarget } from '../dimension/dimensionHitTest';
import {
  handleDimensionPlacement,
  DimensionPlacementContext,
} from '../dimension/dimensionPlacementHandlers';
import {
  RELATION_DEFINITIONS,
  isPointTarget,
  getTargetLabel,
} from '../../ui/LeftPanel/sketchRelations/RelationDefinitions';
import { EllipsePropertyPanel } from '../../ui/LeftPanel/EllipsePropertyPanel';
import { EllipseTool } from '../tools/EllipseTool';
import { PartialEllipseTool } from '../tools/PartialEllipseTool';
import { ParabolaTool } from '../tools/ParabolaTool';
import { BSplineTool } from '../tools/BSplineTool';
import { PowerTrimTool } from '../tools/PowerTrimTool';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';

// 簡易世界座標 ↔ 螢幕座標線性投影：1mm = 2px, Y 軸朝上轉螢幕朝下
const sketchToScreen = (p: Point2D) => ({
  x: 400 + p.x * 2,
  y: 300 - p.y * 2,
});

const screenToSketch = (sx: number, sy: number): Point2D => ({
  x: (sx - 400) / 2,
  y: (300 - sy) / 2,
});

function createMockPointerEvent(ctrlKey = false): React.PointerEvent<HTMLCanvasElement> {
  return {
    ctrlKey,
    shiftKey: false,
    pointerId: 1,
    currentTarget: {
      setPointerCapture: () => {},
    },
  } as unknown as React.PointerEvent<HTMLCanvasElement>;
}

function createNoopDispatch<T>() {
  return (() => {}) as unknown as React.Dispatch<React.SetStateAction<T>>;
}

function createMockDrawState(): SketchDrawState {
  return {
    lineStart: null,
    setLineStart: createNoopDispatch(),
    lineStartSnap: null,
    setLineStartSnap: createNoopDispatch(),
    polylineArcMode: false,
    setPolylineArcMode: createNoopDispatch(),
    polylineLastDir: null,
    setPolylineLastDir: createNoopDispatch(),
    polylineLastEntityId: null,
    setPolylineLastEntityId: createNoopDispatch(),
    polylineFirstPt: null,
    setPolylineFirstPt: createNoopDispatch(),
    rectStart: null,
    setRectStart: createNoopDispatch(),
    rectStartSnap: null,
    setRectStartSnap: createNoopDispatch(),
    circleCenter: null,
    setCircleCenter: createNoopDispatch(),
    circleCenterSnap: null,
    setCircleCenterSnap: createNoopDispatch(),
    circle3Step: 0,
    setCircle3Step: createNoopDispatch(),
    circle3Pt1: null,
    setCircle3Pt1: createNoopDispatch(),
    circle3Pt1Snap: null,
    setCircle3Pt1Snap: createNoopDispatch(),
    circle3Pt2: null,
    setCircle3Pt2: createNoopDispatch(),
    circle3Pt2Snap: null,
    setCircle3Pt2Snap: createNoopDispatch(),
    arcStep: 0,
    setArcStep: createNoopDispatch(),
    arcStartPt: null,
    setArcStartPt: createNoopDispatch(),
    arcStartSnap: null,
    setArcStartSnap: createNoopDispatch(),
    arcEndPt: null,
    setArcEndPt: createNoopDispatch(),
    arcEndSnap: null,
    setArcEndSnap: createNoopDispatch(),
    centerArcStep: 0,
    setCenterArcStep: createNoopDispatch(),
    centerArcCenter: null,
    setCenterArcCenter: createNoopDispatch(),
    centerArcCenterSnap: null,
    setCenterArcCenterSnap: createNoopDispatch(),
    centerArcStart: null,
    setCenterArcStart: createNoopDispatch(),
    centerArcStartSnap: null,
    setCenterArcStartSnap: createNoopDispatch(),
    centerArcLastCursorAngleRef: { current: null },
    centerArcAccumulatedAngleRef: { current: 0 },
    tangentArcStep: 0,
    setTangentArcStep: createNoopDispatch(),
    tangentArcStart: null,
    setTangentArcStart: createNoopDispatch(),
    tangentArcDir: null,
    setTangentArcDir: createNoopDispatch(),
    tangentRefEntityId: null,
    setTangentRefEntityId: createNoopDispatch(),
    tangentRefSubIndex: 0,
    setTangentRefSubIndex: createNoopDispatch(),
    polyCenter: null,
    setPolyCenter: createNoopDispatch(),
    polyCenterSnap: null,
    setPolyCenterSnap: createNoopDispatch(),
    rect3Step: 0,
    setRect3Step: createNoopDispatch(),
    rect3Pt1: null,
    setRect3Pt1: createNoopDispatch(),
    rect3Pt1Snap: null,
    setRect3Pt1Snap: createNoopDispatch(),
    rect3Pt2: null,
    setRect3Pt2: createNoopDispatch(),
    rect3Pt2Snap: null,
    setRect3Pt2Snap: createNoopDispatch(),
    slotStep: 0,
    setSlotStep: createNoopDispatch(),
    slotCenter1: null,
    setSlotCenter1: createNoopDispatch(),
    slotCenter1Snap: null,
    setSlotCenter1Snap: createNoopDispatch(),
    slotCenter2: null,
    setSlotCenter2: createNoopDispatch(),
    slotCenter2Snap: null,
    setSlotCenter2Snap: createNoopDispatch(),
    slotArcEnd: null,
    setSlotArcEnd: createNoopDispatch(),
  };
}

function createMockToolContext(
  overrides: Partial<SketchToolActionContext>
): SketchToolActionContext {
  const pt = overrides.pt ?? { x: 0, y: 0 };
  const scr = sketchToScreen(pt);
  return {
    activeTool: 'SELECT',
    pt,
    sx: overrides.sx ?? scr.x,
    sy: overrides.sy ?? scr.y,
    activeSnapState: null,
    isConstructionMode: false,
    rectMode: 'CORNER',
    rectCornerRadius: 2,
    circleMode: 'CENTER',
    arcMode: '3POINT',
    slotMode: 'STRAIGHT',
    polygonSides: 6,
    polygonMode: 'INSCRIBED',
    filletRadius: 5,
    filletPreserveCorner: true,
    chamferMode: 'EQUAL_DISTANCE',
    chamferDistance: 5,
    chamferDistance2: 5,
    chamferAngle: 45,
    entities: {},
    constraints: {},
    selectedEntityIds: [],
    drawState: createMockDrawState(),
    pushSketchSnapshot: vi.fn(),
    undoSketch: vi.fn(),
    addEntity: vi.fn(),
    addEntities: vi.fn(),
    addConstraints: vi.fn(),
    solveSketch: vi.fn().mockResolvedValue({
      status: 'UNDER_CONSTRAINED',
      dof: 1,
      entities: {},
      conflictingConstraints: [],
      redundantConstraints: [],
    }),
    setStatusMessage: vi.fn(),
    selectEntity: vi.fn(),
    selectEntities: vi.fn(),
    clearSketchSelection: vi.fn(),
    selectConstraint: vi.fn(),
    sketchToScreen,
    screenToSketch,
    ellipseTool: new EllipseTool(),
    partialEllipseTool: new PartialEllipseTool(),
    parabolaTool: new ParabolaTool(),
    bsplineTool: new BSplineTool(),
    trimTool: new PowerTrimTool(),
    ...overrides,
  };
}

describe('Task 3.43: 2D Conics & B-Spline Selection, Dragging, Modify & Dimension Chain', () => {
  let solver: SketchSolver;

  beforeAll(async () => {
    solver = new SketchSolver();
    await solver.init();
  });

  afterAll(() => {
    solver.dispose();
  });

  const sampleEllipse: SketchEllipseEntity = {
    id: 'el-1',
    type: 'ELLIPSE',
    center: { x: 0, y: 0 },
    majorRadius: 40,
    minorRadius: 20,
    rotation: 0,
    isConstruction: false,
  };

  const sampleArcEllipse: SketchArcOfEllipseEntity = {
    id: 'ael-1',
    type: 'ARC_OF_ELLIPSE',
    center: { x: 0, y: 0 },
    majorRadius: 40,
    minorRadius: 20,
    rotation: 0,
    startAngle: 0,
    endAngle: Math.PI / 2,
    isConstruction: false,
  };

  const sampleParabola: SketchParabolaEntity = {
    id: 'par-1',
    type: 'PARABOLA',
    vertex: { x: 0, y: 0 },
    focalLength: 10,
    rotation: 0,
    isConstruction: false,
  };

  const sampleArcParabola: SketchArcOfParabolaEntity = {
    id: 'apar-1',
    type: 'ARC_OF_PARABOLA',
    vertex: { x: 0, y: 0 },
    focalLength: 10,
    rotation: 0,
    startParam: -20,
    endParam: 20,
    isConstruction: false,
  };

  const sampleHyperbola: SketchHyperbolaEntity = {
    id: 'hyp-1',
    type: 'HYPERBOLA',
    center: { x: 0, y: 0 },
    majorRadius: 20,
    minorRadius: 15,
    rotation: 0,
    isConstruction: false,
  };

  const sampleArcHyperbola: SketchArcOfHyperbolaEntity = {
    id: 'ahyp-1',
    type: 'ARC_OF_HYPERBOLA',
    center: { x: 0, y: 0 },
    majorRadius: 20,
    minorRadius: 15,
    rotation: 0,
    startParam: -1,
    endParam: 1,
    isConstruction: false,
  };

  const sampleBSpline: SketchBSplineEntity = {
    id: 'bsp-1',
    type: 'BSPLINE',
    degree: 2,
    poles: [
      { x: 0, y: 0 },
      { x: 20, y: 40 },
      { x: 40, y: 0 },
    ],
    periodic: false,
    isConstruction: false,
  };

  const sampleSlot: SketchSlotEntity = {
    id: 'slot-1',
    type: 'SLOT',
    center1: { x: 0, y: 0 },
    center2: { x: 40, y: 0 },
    radius: 10,
    isConstruction: false,
  };

  it('1. 統一後之 hitTestSketchEntityScreen (雙簽章/跨模組) 可精確命中所有圓錐曲線、B-Spline 與槽口輪廓', () => {
    expect(hitTestFromUtils).toBe(hitTestFromViewport);

    const ellipseTopScr = sketchToScreen({ x: 0, y: 20 });
    expect(hitTestFromUtils(sampleEllipse, ellipseTopScr, { sketchToScreen, thresholdPixels: 8 })).toBe(true);
    expect(hitTestFromUtils(sampleArcEllipse, sketchToScreen({ x: 40 * Math.cos(0.7), y: 20 * Math.sin(0.7) }), sketchToScreen, 8)).toBe(true);
    // (u, v) = (10^2 / 40, 10) = (2.5, 10) on parabola vertex=(0,0), p=10
    expect(hitTestFromUtils(sampleParabola, sketchToScreen({ x: 2.5, y: 10 }), { sketchToScreen, thresholdPixels: 8 })).toBe(true);
    expect(hitTestFromUtils(sampleArcParabola, sketchToScreen({ x: 2.5, y: 10 }), { sketchToScreen, thresholdPixels: 8 })).toBe(true);
    // (a*cosh(0), b*sinh(0)) = (20, 0) on hyperbola
    expect(hitTestFromUtils(sampleHyperbola, sketchToScreen({ x: 20, y: 0 }), { sketchToScreen, thresholdPixels: 8 })).toBe(true);
    expect(hitTestFromUtils(sampleArcHyperbola, sketchToScreen({ x: 20, y: 0 }), { sketchToScreen, thresholdPixels: 8 })).toBe(true);
    // Quadratic Bezier at t=0.5 for (0,0),(20,40),(40,0) => (20, 20)
    expect(hitTestFromUtils(sampleBSpline, sketchToScreen({ x: 20, y: 20 }), { sketchToScreen, thresholdPixels: 8 })).toBe(true);
    // Slot top straight side (20, 10)
    expect(hitTestFromUtils(sampleSlot, sketchToScreen({ x: 20, y: 10 }), { sketchToScreen, thresholdPixels: 8 })).toBe(true);
    // Far miss
    expect(hitTestFromUtils(sampleBSpline, sketchToScreen({ x: 200, y: 200 }), { sketchToScreen, thresholdPixels: 8 })).toBe(false);
  });

  it('2. 選取握把與滑鼠懸停判定涵蓋圓錐曲線特徵點、B-Spline 控制點與曲線本體', () => {
    const entities: Record<string, SketchEntity> = {
      [sampleEllipse.id]: sampleEllipse,
      [sampleArcParabola.id]: { ...sampleArcParabola, vertex: { x: 100, y: 0 } },
      [sampleBSpline.id]: {
        ...sampleBSpline,
        poles: [
          { x: 200, y: 0 },
          { x: 220, y: 40 },
          { x: 240, y: 0 },
        ],
      },
    };

    // 驗證握把拾取 (橢圓長軸 +X 頂點 -> subIndex=0; B-Spline 中間控制點 -> subIndex=1; 拋物線焦點 -> subIndex=5)
    const runSelect = (pt: Point2D) => {
      const dragRef = { current: null as { entityId: string; subIndex: number; startPt: Point2D } | null };
      const scr = sketchToScreen(pt);
      handleSelectPointerDown({
        e: createMockPointerEvent(false),
        pt,
        rawPt: pt,
        sx: scr.x,
        sy: scr.y,
        showConstraintIcons: false,
        entities,
        constraints: {},
        selectedEntityIds: [],
        dragStateRef: dragRef,
        setIsDragging: vi.fn(),
        setBoxSelectState: createNoopDispatch(),
        selectConstraint: vi.fn(),
        selectEntities: vi.fn(),
        selectTarget: vi.fn(),
        clearSketchSelection: vi.fn(),
        pushSketchSnapshot: vi.fn(),
        addEntities: vi.fn(),
        addConstraints: vi.fn(),
        setStatusMessage: vi.fn(),
        sketchToScreen,
      });
      return dragRef.current;
    };

    const elMajorPick = runSelect({ x: 40, y: 0 });
    expect(elMajorPick).toMatchObject({ entityId: 'el-1', subIndex: 0 });

    const elBodyPick = runSelect({ x: 0, y: 20 });
    expect(elBodyPick).toMatchObject({ entityId: 'el-1' });

    const bspPolePick = runSelect({ x: 220, y: 40 });
    expect(bspPolePick).toMatchObject({ entityId: 'bsp-1', subIndex: 1 });

    const parFocusPick = runSelect({ x: 110, y: 0 });
    expect(parFocusPick).toMatchObject({ entityId: 'apar-1', subIndex: 5 });

    // 懸停 cursor-grab 偵測對 B-Spline 曲線上中段 (220, 20) 回傳 true
    const curveMidScr = sketchToScreen({ x: 220, y: 20 });
    expect(
      isPointOverDraggable(curveMidScr.x, curveMidScr.y, { x: 220, y: 20 }, entities, sketchToScreen)
    ).toBe(true);
  });

  it('3. PlaneGCS dragSolve 可成功拖曳 ARC_OF_ELLIPSE、PARABOLA、HYPERBOLA 與 BSPLINE', () => {
    // 3A. ARC_OF_ELLIPSE 中心/整體平移
    const resAel = solver.dragSolve({ 'ael-1': sampleArcEllipse }, {}, 'ael-1', 2, 12, -8);
    expect(['UNDER_CONSTRAINED', 'FULLY_CONSTRAINED']).toContain(resAel.status);
    const movedAel = resAel.entities['ael-1'] as SketchArcOfEllipseEntity;
    expect(movedAel.center.x).toBeCloseTo(12, 1);
    expect(movedAel.center.y).toBeCloseTo(-8, 1);

    // 3B. PARABOLA 頂點平移
    const resPar = solver.dragSolve({ 'par-1': sampleParabola }, {}, 'par-1', 2, 15, 5);
    expect(['UNDER_CONSTRAINED', 'FULLY_CONSTRAINED']).toContain(resPar.status);
    const movedPar = resPar.entities['par-1'] as SketchParabolaEntity;
    expect(movedPar.vertex.x).toBeCloseTo(15, 1);
    expect(movedPar.vertex.y).toBeCloseTo(5, 1);

    // 3C. ARC_OF_PARABOLA 端點角度/參數拖曳 (使用與 gcsWrapper 一致之 t 尺度，或確認求解後收斂更新)
    const arcParSmall: SketchArcOfParabolaEntity = {
      id: 'apar-d',
      type: 'ARC_OF_PARABOLA',
      vertex: { x: 0, y: 0 },
      focalLength: 10,
      rotation: 0,
      startParam: -1,
      endParam: 1,
      isConstruction: false,
    };
    const resAparEnd = solver.dragSolve({ 'apar-d': arcParSmall }, {}, 'apar-d', 1, 10, 30);
    expect(['UNDER_CONSTRAINED', 'FULLY_CONSTRAINED']).toContain(resAparEnd.status);
    const updatedApar = resAparEnd.entities['apar-d'] as SketchArcOfParabolaEntity;
    expect(updatedApar.endParam).not.toBe(1);

    // 3D. HYPERBOLA 中心平移
    const resHyp = solver.dragSolve({ 'hyp-1': sampleHyperbola }, {}, 'hyp-1', 2, -6, 9);
    expect(['UNDER_CONSTRAINED', 'FULLY_CONSTRAINED']).toContain(resHyp.status);
    const movedHyp = resHyp.entities['hyp-1'] as SketchHyperbolaEntity;
    expect(movedHyp.center.x).toBeCloseTo(-6, 1);
    expect(movedHyp.center.y).toBeCloseTo(9, 1);

    // 3E. BSPLINE 控制點 1 拖曳
    const resBsp = solver.dragSolve({ 'bsp-1': sampleBSpline }, {}, 'bsp-1', 1, 25, 55);
    expect(['UNDER_CONSTRAINED', 'FULLY_CONSTRAINED']).toContain(resBsp.status);
    const movedBsp = resBsp.entities['bsp-1'] as SketchBSplineEntity;
    expect(movedBsp.poles[1].x).toBeCloseTo(25, 1);
    expect(movedBsp.poles[1].y).toBeCloseTo(55, 1);
  });

  it('4. B-Spline 雙擊尾部去重與繪製階段吸附約束記錄 (ELLIPSE / PARABOLA / BSPLINE)', () => {
    const dupSpline: SketchBSplineEntity = {
      id: 'bsp-dup',
      type: 'BSPLINE',
      degree: 3,
      poles: [
        { x: 0, y: 0 },
        { x: 15, y: 20 },
        { x: 30, y: 0 },
        { x: 30, y: 0 }, // 雙擊第 2 次 pointerdown 產生之重疊尾端點
      ],
      periodic: false,
      isConstruction: false,
    };
    const cleaned = deduplicateTrailingBSplinePoles(dupSpline);
    expect(cleaned.poles.length).toBe(3);
    expect(cleaned.degree).toBe(2);

    // 繪製 ELLIPSE 時中心點吸附至 ORIGIN -> 自動輸出 FIXED 約束在 subIndex=2
    const addConstraints = vi.fn();
    const originSnap: SnapInference = {
      point: { x: 0, y: 0 },
      type: 'ORIGIN',
    };
    const elTool = new EllipseTool();
    handleDrawCurveToolsPointerDown(
      createMockToolContext({
        activeTool: 'ELLIPSE',
        pt: { x: 0, y: 0 },
        activeSnapState: originSnap,
        ellipseTool: elTool,
        addConstraints,
      })
    );
    handleDrawCurveToolsPointerDown(
      createMockToolContext({
        activeTool: 'ELLIPSE',
        pt: { x: 30, y: 0 },
        activeSnapState: null,
        ellipseTool: elTool,
        addConstraints,
      })
    );
    handleDrawCurveToolsPointerDown(
      createMockToolContext({
        activeTool: 'ELLIPSE',
        pt: { x: 0, y: 15 },
        activeSnapState: null,
        ellipseTool: elTool,
        addConstraints,
      })
    );
    expect(addConstraints).toHaveBeenCalledTimes(1);
    const emittedElConstraints = addConstraints.mock.calls[0][0] as SketchConstraint[];
    expect(emittedElConstraints.some((c) => c.type === 'FIXED' && c.targets[0].subIndex === 2)).toBe(true);

    // B-Spline 繪製階段吸附第一個點至 origin，雙擊結束 consumeBSplineSnapConstraints 生成 FIXED
    const bspTool = new BSplineTool();
    handleDrawCurveToolsPointerDown(
      createMockToolContext({
        activeTool: 'BSPLINE',
        pt: { x: 0, y: 0 },
        activeSnapState: originSnap,
        bsplineTool: bspTool,
      })
    );
    handleDrawCurveToolsPointerDown(
      createMockToolContext({
        activeTool: 'BSPLINE',
        pt: { x: 20, y: 10 },
        activeSnapState: null,
        bsplineTool: bspTool,
      })
    );
    const snapCons = consumeBSplineSnapConstraints(bspTool, 'bsp-new', 2);
    expect(snapCons.some((c) => c.type === 'FIXED' && c.targets[0].subIndex === 0)).toBe(true);
  });

  it('5. 藍綠框選 (Window vs Crossing) 正確支援所有圓錐曲線與 B-Spline', () => {
    const curves: SketchEntity[] = [
      sampleEllipse,
      sampleArcEllipse,
      sampleParabola,
      sampleArcParabola,
      sampleHyperbola,
      sampleArcHyperbola,
      sampleBSpline,
    ];

    // 超大藍框 (Window: minX=0, minY=0, maxX=800, maxY=600) 應全部完全包含
    for (const c of curves) {
      expect(isEntityInBox(c, 0, 0, 800, 600, true, sketchToScreen)).toBe(true);
    }

    // 局部綠框 (Crossing: 僅覆蓋 x in [405, 450], y in [250, 310] <=> sketch x=[2.5,25], y=[-5,25])
    // 注意 B-Spline 在 [10,25] 上段，拋物線在 [0,15] 上段
    const smallWindowEllipse = isEntityInBox(sampleEllipse, 390, 290, 420, 310, true, sketchToScreen);
    expect(smallWindowEllipse).toBe(false);

    const crossingArcParabola = isEntityInBox(sampleArcParabola, 400, 270, 420, 305, false, sketchToScreen);
    expect(crossingArcParabola).toBe(true);

    const crossingBSpline = isEntityInBox(sampleBSpline, 420, 250, 460, 275, false, sketchToScreen);
    expect(crossingBSpline).toBe(true);
  });

  it('6. 修改工具 SPLIT / OFFSET / EXTEND 解除類型封鎖，可點選圓錐曲線與 B-Spline 執行操作', () => {
    const mockEntities: Record<string, SketchEntity> = {
      [sampleEllipse.id]: sampleEllipse,
      [sampleBSpline.id]: {
        ...sampleBSpline,
        poles: [
          { x: 100, y: 0 },
          { x: 120, y: 40 },
          { x: 140, y: 0 },
        ],
      },
      'l-bound': {
        id: 'l-bound',
        type: 'LINE',
        start: { x: 180, y: -50 },
        end: { x: 180, y: 50 },
        isConstruction: false,
      } as SketchLineEntity,
    };

    useSketchStore.setState({
      entities: { ...mockEntities },
      constraints: {},
    });

    // OFFSET 點選橢圓上方 (0, 20)
    const selectOffsetFn = vi.fn();
    handleModifyToolsPointerDown(
      createMockToolContext({
        activeTool: 'OFFSET',
        pt: { x: 0, y: 20 },
        entities: mockEntities,
        selectEntity: selectOffsetFn,
      }),
      createMockPointerEvent(false)
    );
    expect(selectOffsetFn).toHaveBeenCalledWith('el-1', false);

    // SPLIT 點選 B-Spline 中點 (120, 20)
    const setStatusSplit = vi.fn();
    handleModifyToolsPointerDown(
      createMockToolContext({
        activeTool: 'SPLIT',
        pt: { x: 120, y: 20 },
        entities: useSketchStore.getState().entities,
        constraints: useSketchStore.getState().constraints,
        setStatusMessage: setStatusSplit,
      }),
      createMockPointerEvent(false)
    );
    expect(setStatusSplit).toHaveBeenCalledWith('已在點擊處分割圖元');
    expect(useSketchStore.getState().entities['bsp-1']).toBeUndefined();

    // EXTEND 點選 ELLIPSE 不再因非白名單而靜默忽略（會呼叫 ExtendSplitTool 並回報狀態訊息）
    const setStatusExtend = vi.fn();
    handleModifyToolsPointerDown(
      createMockToolContext({
        activeTool: 'EXTEND',
        pt: { x: 0, y: 20 },
        entities: mockEntities,
        setStatusMessage: setStatusExtend,
      }),
      createMockPointerEvent(false)
    );
    expect(setStatusExtend).toHaveBeenCalled();
  });

  it('7. 智慧型尺寸拾取與放置、getTargetPoint2D、intersectRayWithEntity 與 FOCUS 鎖點 subIndex=5 全鏈路暢通', () => {
    const entities: Record<string, SketchEntity> = {
      [sampleEllipse.id]: sampleEllipse,
      [sampleArcParabola.id]: sampleArcParabola,
      [sampleBSpline.id]: sampleBSpline,
      [sampleHyperbola.id]: sampleHyperbola,
    };

    // 7A. getTargetPoint2D 支援圓錐焦點/頂點/端點與 B-Spline 控制點
    expect(getTargetPoint2D(entities, { entityId: 'apar-1', subIndex: 2 })).toEqual({ x: 0, y: 0 });
    expect(getTargetPoint2D(entities, { entityId: 'apar-1', subIndex: 5 })).toEqual({ x: 10, y: 0 });
    expect(getTargetPoint2D(entities, { entityId: 'bsp-1', subIndex: 1 })).toEqual({ x: 20, y: 40 });
    expect(getTargetPoint2D(entities, { entityId: 'el-1', subIndex: 0 })).toEqual({ x: 40, y: 0 });

    // 7B. findSnapInference: 焦點回傳 targetSubIndex=5，拋物線頂點回傳 targetSubIndex=2
    const focusSnap = findSnapInference(
      { x: 10.1, y: 0.1 },
      { 'apar-1': sampleArcParabola },
      { thresholdWorld: 2.0 }
    );
    expect(focusSnap?.type).toBe('FOCUS');
    expect(focusSnap?.targetSubIndex).toBe(5);

    // 避開 (0,0) 草圖原點 PRIOR_SNAP，驗證拋物線頂點回傳 targetSubIndex=2
    const parOff: SketchParabolaEntity = {
      ...sampleParabola,
      id: 'par-off',
      vertex: { x: 50, y: 20 },
    };
    const vertexSnap = findSnapInference(
      { x: 50.1, y: 20.1 },
      { 'par-off': parOff },
      { thresholdWorld: 2.0 }
    );
    expect(vertexSnap?.targetSubIndex).toBe(2);

    // 7C. intersectRayWithEntity 支援與橢圓及 B-Spline 水平/垂直交點
    const elHits = intersectRayWithEntity(sampleEllipse, { axis: 'HORIZONTAL', coord: 0 });
    expect(elHits.length).toBe(2);
    expect(elHits.some((p) => Math.abs(Math.abs(p.x) - 40) < 1)).toBe(true);

    const bspHits = intersectRayWithEntity(sampleBSpline, { axis: 'VERTICAL', coord: 20 });
    expect(bspHits.length).toBe(1);
    expect(bspHits[0].y).toBeCloseTo(20, 0);

    // 7D. findDimensionHoverTarget 可拾取 B-Spline 控制點與橢圓本體
    const bspScr = sketchToScreen({ x: 20, y: 40 });
    const dimHoverPole = findDimensionHoverTarget(
      bspScr.x,
      bspScr.y,
      entities,
      sketchToScreen,
      screenToSketch,
      null
    );
    expect(dimHoverPole).toMatchObject({ entityId: 'bsp-1', subIndex: 1, type: 'POINT' });

    const elScr = sketchToScreen({ x: 0, y: 20 });
    const dimHoverEl = findDimensionHoverTarget(
      elScr.x,
      elScr.y,
      { 'el-1': sampleEllipse },
      sketchToScreen,
      screenToSketch,
      null
    );
    expect(dimHoverEl).toMatchObject({ entityId: 'el-1', type: 'ELLIPSE' });

    // 7E. handleDimensionPlacement 對拋物線生成焦距約束 (subIndex 2 <-> 5)，對橢圓生成長/短半徑約束
    const addConstraint = vi.fn();
    const makeDimCtx = (overrides: Partial<DimensionPlacementContext>): DimensionPlacementContext => ({
      target1: { entityId: 'apar-1', type: 'ARC_OF_PARABOLA' },
      target2: null,
      currentTarget: null,
      pt: { x: 5, y: 5 },
      sx: 410,
      sy: 290,
      placingType: null,
      entities,
      pushSketchSnapshot: vi.fn(),
      addConstraint,
      setDimensionOffsets: createNoopDispatch(),
      setDimensionOffset: vi.fn(),
      setDimensionAngles: createNoopDispatch(),
      setDimensionAngle: vi.fn(),
      openDimensionInput: vi.fn(),
      setTarget1: vi.fn(),
      setTarget2: vi.fn(),
      setIsPlacing: vi.fn(),
      setPlacingType: vi.fn(),
      setStatusMessage: vi.fn(),
      ...overrides,
    });

    expect(handleDimensionPlacement(makeDimCtx({ target1: { entityId: 'apar-1', type: 'ARC_OF_PARABOLA' } }))).toBe(true);
    const parDim = addConstraint.mock.calls[0][0] as SketchConstraint;
    expect(parDim.targets).toEqual([
      { entityId: 'apar-1', subIndex: 2 },
      { entityId: 'apar-1', subIndex: 5 },
    ]);
    expect(parDim.value).toBe(10);

    expect(
      handleDimensionPlacement(
        makeDimCtx({
          target1: { entityId: 'el-1', type: 'ELLIPSE' },
          pt: { x: 35, y: 0 },
        })
      )
    ).toBe(true);
    const elMajorDim = addConstraint.mock.calls[1][0] as SketchConstraint;
    expect(elMajorDim.targets).toEqual([{ entityId: 'el-1', subIndex: 0 }]);
    expect(elMajorDim.value).toBe(40);
  });

  it('8. RelationDefinitions 支援圓錐曲線/B-Spline 關係，EllipsePropertyPanel 支援編輯 ARC_OF_PARABOLA', () => {
    const ents: Record<string, SketchEntity> = {
      [sampleEllipse.id]: sampleEllipse,
      [sampleArcParabola.id]: sampleArcParabola,
      [sampleBSpline.id]: sampleBSpline,
      'l-tan': {
        id: 'l-tan',
        type: 'LINE',
        start: { x: -40, y: 20 },
        end: { x: 40, y: 20 },
        isConstruction: false,
      } as SketchLineEntity,
    };

    expect(isPointTarget({ entityId: 'apar-1', subIndex: 5 }, ents)).toBe(true);
    expect(isPointTarget({ entityId: 'bsp-1', subIndex: 2 }, ents)).toBe(true);
    expect(getTargetLabel({ entityId: 'bsp-1', subIndex: 1 }, ents)).toContain('B-Spline 控制點 1');
    expect(getTargetLabel({ entityId: 'apar-1', subIndex: 5 }, ents)).toContain('焦點');

    const tangentDef = RELATION_DEFINITIONS.find((d) => d.type === 'TANGENT')!;
    expect(
      tangentDef.canApply(
        [
          { entityId: 'l-tan', subIndex: -1 },
          { entityId: 'el-1', subIndex: -1 },
        ],
        ents
      )
    ).toBe(true);
    expect(
      tangentDef.canApply(
        [
          { entityId: 'l-tan', subIndex: -1 },
          { entityId: 'bsp-1', subIndex: -1 },
        ],
        ents
      )
    ).toBe(true);

    // 驗證 EllipsePropertyPanel 選取 ARC_OF_PARABOLA 時正確進入編輯模式且輸入欄不為 disabled
    useUIStore.setState({ leftPanelMode: 'PROPERTY_MANAGER' });
    useSketchStore.setState({
      isSketching: true,
      activeTool: 'SELECT',
      entities: { [sampleArcParabola.id]: sampleArcParabola },
      selectedEntityIds: [sampleArcParabola.id],
    });

    const spySync = vi
      .spyOn(React, 'useSyncExternalStore')
      .mockImplementation((_subscribe, getSnapshot) => getSnapshot());
    let html = '';
    try {
      html = ReactDOMServer.renderToStaticMarkup(React.createElement(EllipsePropertyPanel));
    } finally {
      spySync.mockRestore();
    }
    expect(html).toContain('焦距 p (mm)');
    expect(html).toContain('起始參數 (v1)');
    expect(html).toContain('終止參數 (v2)');
    expect(html).not.toContain('未選取圖元 (視埠繪製模式)');

    // 確認焦距輸入欄不帶 disabled 屬性
    const focalInputMatch = html.match(/<input[^>]*aria-label="焦距 p"[^>]*>/);
    expect(focalInputMatch).not.toBeNull();
    expect(focalInputMatch![0]).not.toMatch(/\sdisabled(?:=|>|\s)/);
  });
});
