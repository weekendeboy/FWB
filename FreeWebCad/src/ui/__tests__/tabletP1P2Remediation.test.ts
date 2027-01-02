/**
 * 平板觸控軸承座 P1 + P2 修復驗證測試 (tabletP1P2Remediation.test.ts)
 *
 * 覆蓋：
 * P1-1) 兩點／單線標註方向依落點自動選擇 (inferLinearPlacementType) 與 DimensionInputPopover 3 向切換鈕
 * P1-2) 點到線延伸線精準垂直投影 (resolvePointToLineTargets)
 * P1-3) HUD / z-index 遮擋：抽屜或小鍵盤開啟時隱藏 TouchNavigationCluster、StatusBar 不截斷
 * P1-4) 移動實體預設保留約束 (keepRelations = true) 且 delta = 0
 * P1-5) Undo 空快照去重、清除殘留衝突標記、PropertyManager 確認/取消刷新狀態列
 * P2-1) 屬性面板多欄位原子驗證 (validateEntityParamFields)
 * P2-2) 零件模式質量屬性接線與計算 (computePartMassPropertiesFromState + AssemblyMassPropertiesModal)
 * P2-3) 友善中文約束目標名稱、編輯草圖自動切回 SKETCH 頁籤、平板特徵樹按鈕常駐可見
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StateCreator, StoreApi, UseBoundStore } from 'zustand';

vi.mock('zustand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zustand')>();
  const makeBoundStore = <T,>(
    initializer: StateCreator<T, [], []>
  ): UseBoundStore<StoreApi<T>> => {
    const api = actual.createStore<T>()(initializer);
    api.getInitialState = api.getState;
    const useBoundStore = ((selector?: (state: T) => unknown) =>
      actual.useStore(api, selector ?? ((s) => s))) as UseBoundStore<StoreApi<T>>;
    Object.assign(useBoundStore, api);
    return useBoundStore;
  };
  const customCreate = (<T,>(initializer?: StateCreator<T, [], []>) =>
    initializer !== undefined
      ? makeBoundStore(initializer)
      : makeBoundStore) as typeof actual.create;
  return {
    ...actual,
    create: customCreate,
    default: customCreate,
  };
});

import {
  inferLinearPlacementType,
  resolvePointToLineTargets,
} from '../../viewport/dimension/dimensionMath';
import { DimensionInputPopover } from '../Dialogs/DimensionInputPopover';
import { TouchNavigationCluster } from '../../viewport/TouchNavigationCluster';
import { TransformPropertyPanel } from '../LeftPanel/TransformPropertyPanel';
import { validateEntityParamFields } from '../LeftPanel/sketchRelations/EntityParametersSection';
import {
  AssemblyMassPropertiesModal,
  computePartMassPropertiesFromState,
} from '../Dialogs/AssemblyMassPropertiesModal';
import {
  formatEntityShortId,
  formatFriendlyConstraintTargets,
} from '../LeftPanel/sketchRelations/RelationDefinitions';
import { StatusBar } from '../StatusBar/StatusBar';
import { FeatureTreeRow } from '../LeftPanel/featureTree/FeatureTreeRow';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore } from '../../store/useCadStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { getSketchPlaneFromId } from '../../utils/sketchPlaneMath';
import type { SketchEntity, SketchLineEntity, SketchCircleEntity } from '../../types/sketch';
import type { SketchFeature } from '../../types/features';
import type { DocumentTree } from '../../types/document';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

const makeLine = (
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchLineEntity => ({
  id,
  type: 'LINE',
  start: { x: x1, y: y1 },
  end: { x: x2, y: y2 },
  isConstruction: false,
});

const makeCircle = (
  id: string,
  cx: number,
  cy: number,
  radius: number
): SketchCircleEntity => ({
  id,
  type: 'CIRCLE',
  center: { x: cx, y: cy },
  radius,
  isConstruction: false,
});

describe('Tablet P1 + P2 Remediation', () => {
  beforeEach(() => {
    useUIStore.setState({
      layoutMode: 'TABLET_LANDSCAPE',
      isLeftDrawerOpen: false,
      numericKeypad: null,
      activeDialog: null,
      activeRibbonTab: 'FEATURES',
      statusMessage: '就緒',
      activePropertyManager: null,
    });
    useAssemblyStore.setState({
      isAssemblyMode: false,
    });
    useSketchStore.setState({
      isSketching: false,
      activeSketchId: null,
      activeTool: 'SELECT',
      entities: {},
      constraints: {},
      selectedEntityIds: [],
      selectedTargets: [],
      activeDimensionInput: null,
      sketchPast: [],
      sketchFuture: [],
      conflictingConstraintIds: [],
      redundantConstraintIds: [],
      partiallyRedundantConstraintIds: [],
      solverStatus: 'EMPTY',
      dof: 0,
    });
  });

  it('P1-1: inferLinearPlacementType picks X, Y, or Aligned by tap position and Popover renders 3-way switcher', () => {
    const p1 = { x: 0, y: 0 };
    const p2 = { x: 40, y: 30 };

    // 落點在兩點 X 範圍內、上方 -> 水平距離 (DISTANCE_X)
    expect(inferLinearPlacementType(p1, p2, { x: 20, y: 55 })).toBe('DISTANCE_X');
    // 落點在兩點 Y 範圍內、右側 -> 垂直距離 (DISTANCE_Y)
    expect(inferLinearPlacementType(p1, p2, { x: 65, y: 15 })).toBe('DISTANCE_Y');
    // 落點在兩點斜向法線區域 -> 對齊距離 (DISTANCE)
    expect(inferLinearPlacementType(p1, p2, { x: -20, y: 60 })).toBe('DISTANCE');

    const l1 = makeLine('line-a', 0, 0, 40, 30);
    useSketchStore.setState({
      isSketching: true,
      entities: { [l1.id]: l1 },
      constraints: {
        'c-dim-1': {
          id: 'c-dim-1',
          type: 'DISTANCE',
          targets: [
            { entityId: l1.id, subIndex: 0 },
            { entityId: l1.id, subIndex: 1 },
          ],
          value: 50,
          isDriving: true,
        },
      },
      activeDimensionInput: {
        constraintId: 'c-dim-1',
        initialValue: 50,
        screenPosition: { x: 200, y: 160 },
        unit: 'mm',
      },
    });

    const html = renderToStaticMarkup(React.createElement(DimensionInputPopover));
    expect(html).toContain('data-testid="dim-orientation-switcher"');
    expect(html).toContain('data-testid="dim-orient-aligned"');
    expect(html).toContain('data-testid="dim-orient-x"');
    expect(html).toContain('data-testid="dim-orient-y"');
  });

  it('P1-2: resolvePointToLineTargets projects point onto perpendicular foot rather than line start', () => {
    const baseLine = makeLine('line-base', 0, 0, 100, 0);
    const circle = makeCircle('circle-hole', 120, 35, 10);
    const entities: Record<string, SketchEntity> = {
      [baseLine.id]: baseLine,
      [circle.id]: circle,
    };

    const resolved = resolvePointToLineTargets(
      [
        { entityId: circle.id, subIndex: 2 },
        { entityId: baseLine.id, subIndex: -1 },
      ],
      entities
    );

    expect(resolved).not.toBeNull();
    expect(resolved!.point).toEqual({ x: 120, y: 35 });
    // 垂足應為 (120, 0)，絕非線段起點 (0, 0)
    expect(resolved!.proj.x).toBeCloseTo(120, 5);
    expect(resolved!.proj.y).toBeCloseTo(0, 5);
    expect(resolved!.dist).toBeCloseTo(35, 5);
    expect(resolved!.u).toBeCloseTo(1.2, 5);
  });

  it('P1-3: TouchNavigationCluster hides when left drawer or keypad is open, and StatusBar removes portrait truncation cap', () => {
    // 預設抽屜與小鍵盤皆關閉時應顯示導航群組
    const visibleHtml = renderToStaticMarkup(React.createElement(TouchNavigationCluster));
    expect(visibleHtml).toContain('data-testid="touch-navigation-cluster"');
    expect(visibleHtml).toContain('z-20');

    // 開啟左側抽屜時自動隱藏搖桿避免遮擋欄位
    useUIStore.setState({ isLeftDrawerOpen: true });
    expect(renderToStaticMarkup(React.createElement(TouchNavigationCluster))).toBe('');

    // 關閉抽屜但開啟內建數字小鍵盤時也應隱藏搖桿
    useUIStore.setState({
      isLeftDrawerOpen: false,
      numericKeypad: {
        isOpen: true,
        label: '深度',
        value: '20',
        unit: 'mm',
        replaceAllOnFirstDigit: true,
        useSystemKeyboard: false,
      },
    });
    expect(renderToStaticMarkup(React.createElement(TouchNavigationCluster))).toBe('');

    // 直向 StatusBar 訊息不應有 max-w-[140px] 截斷限制
    useUIStore.setState({
      layoutMode: 'TABLET_PORTRAIT',
      statusMessage: '已建立草圖於實體頂面，請開始繪製軸承座外輪廓並標註尺寸',
    });
    const statusHtml = renderToStaticMarkup(React.createElement(StatusBar));
    expect(statusHtml).toContain('data-testid="status-bar-message"');
    expect(statusHtml).not.toContain('max-w-[140px]');
  });

  it('P1-4: TransformPropertyPanel defaults keepRelations=true and deltaX/deltaY=0', () => {
    useSketchStore.setState({ isSketching: true, activeTool: 'MOVE' });
    const html = renderToStaticMarkup(React.createElement(TransformPropertyPanel));
    // 保留幾何關係勾選框預設為勾選狀態 (lucide-check-square)
    expect(html).toContain('保留幾何關係 (Keep Relations)');
    expect(html).toContain('lucide-check-square');
    // ΔX 與 ΔY 預設皆為 0（不可為 10）
    expect(html).toContain('value="0"');
    expect(html).not.toContain('value="10"');
  });

  it('P1-5: Sketch undo deduplicates empty/no-op snapshots, clears stale conflicts, and PropertyManager cancel refreshes status', () => {
    const l1 = makeLine('line-1', 0, 0, 30, 0);
    useSketchStore.setState({
      isSketching: true,
      entities: {},
      constraints: {},
      sketchPast: [],
      sketchFuture: [],
      conflictingConstraintIds: ['stale-conflict'],
      redundantConstraintIds: ['stale-redundant'],
    });

    // 連續推送兩次相同快照，應去重只保留一筆
    useSketchStore.getState().pushSketchSnapshot();
    useSketchStore.getState().pushSketchSnapshot();
    expect(useSketchStore.getState().sketchPast.length).toBe(1);

    // 新增線段後再次推入快照（模擬未變更直接 undo 應跳過 no-op）
    useSketchStore.setState({ entities: { [l1.id]: l1 } });
    useSketchStore.getState().pushSketchSnapshot();
    expect(useSketchStore.getState().sketchPast.length).toBe(2);

    // 執行 undo：會跳過與目前狀態相同的頂端快照，直接退回空草圖並清空殘留衝突與設為 EMPTY
    expect(useSketchStore.getState().undoSketch()).toBe(true);
    const afterUndo = useSketchStore.getState();
    expect(Object.keys(afterUndo.entities)).toHaveLength(0);
    expect(afterUndo.conflictingConstraintIds).toEqual([]);
    expect(afterUndo.redundantConstraintIds).toEqual([]);
    expect(afterUndo.solverStatus).toBe('EMPTY');

    // PropertyManager 取消會刷新舊的「已完成草圖」殘留訊息
    useUIStore.setState({
      statusMessage: '已完成草圖「草圖1」',
      activePropertyManager: { featureType: 'PAD', title: '伸長填料 (Extrude Boss/Base)' },
    });
    useUIStore.getState().triggerPropertyManagerCancel();
    expect(useUIStore.getState().statusMessage).toContain('已關閉');
    expect(useUIStore.getState().statusMessage).not.toContain('已完成草圖');
  });

  it('P2-1: validateEntityParamFields validates multi-field inputs atomically with clear error reporting', () => {
    const line = makeLine('line-1', 0, 0, 50, 0);

    // 任一欄位無效：整批拒絕並回報錯誤欄位名
    const invalidRes = validateEntityParamFields(line, {
      x1: '10',
      y1: 'bad_expr',
      x2: '80',
      y2: '',
    });
    expect(invalidRes.ok).toBe(false);
    expect(invalidRes.updates).toBeUndefined();
    expect(invalidRes.errorMessage).toContain('起點 Y');
    expect(invalidRes.errorMessage).toContain('終點 Y');

    // 零長度線段拒絕
    const zeroLenRes = validateEntityParamFields(line, {
      x1: '25',
      y1: '25',
      x2: '25',
      y2: '25',
    });
    expect(zeroLenRes.ok).toBe(false);
    expect(zeroLenRes.errorMessage).toContain('長度須大於 0');

    // 合法算式整批套用
    const okRes = validateEntityParamFields(line, {
      x1: '10/2',
      y1: '0',
      x2: '40+10',
      y2: '20',
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.expected).toEqual({ x1: 5, y1: 0, x2: 50, y2: 20 });

    // 圓形半徑 <= 0 拒絕
    const circle = makeCircle('c-1', 0, 0, 15);
    const badRadius = validateEntityParamFields(circle, { cx: '0', cy: '0', r: '0' });
    expect(badRadius.ok).toBe(false);
    expect(badRadius.errorMessage).toContain('半徑 R');
  });

  it('P2-2: Part mode Mass Properties computes volume/area/mass/COM/bbox and renders modal', () => {
    // 10 x 10 x 10 mm 立方體（12 個三角形）
    const positions = new Float32Array([
      0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0,
      0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10,
    ]);
    const indices = new Uint32Array([
      0, 2, 1, 0, 3, 2,
      4, 5, 6, 4, 6, 7,
      0, 1, 5, 0, 5, 4,
      2, 3, 7, 2, 7, 6,
      1, 2, 6, 1, 6, 5,
      3, 0, 4, 3, 4, 7,
    ]);
    const cubePayload: TransferableMeshPayload = {
      featureId: 'pad-1',
      bodyKind: 'SOLID',
      facePositions: positions,
      faceNormals: new Float32Array(positions.length),
      faceIndices: indices,
      faceIdMap: new Uint32Array(12),
      faceRanges: [],
      edgePositions: new Float32Array(0),
      edgeIdMap: new Uint32Array(0),
      edgeRanges: [],
      vertexPositions: new Float32Array(0),
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    };

    const summary = computePartMassPropertiesFromState(
      [cubePayload],
      {},
      7.85e-6 // Steel kg/mm^3
    );
    expect(summary.hasSolid).toBe(true);
    expect(summary.volumeMm3).toBeCloseTo(1000, 1);
    expect(summary.surfaceAreaMm2).toBeCloseTo(600, 1);
    expect(summary.massKg).toBeCloseTo(0.00785, 5);
    expect(summary.centerOfMassMm.x).toBeCloseTo(5, 2);
    expect(summary.boundingSizeMm).toEqual({ x: 10, y: 10, z: 10 });

    // 開啟零件模式 Mass Properties 彈窗
    useUIStore.setState({ activeDialog: 'MASS_PROPERTIES' });
    useCadStore.setState({ meshPayloads: [cubePayload], solidCatalog: {} });
    const modalHtml = renderToStaticMarkup(React.createElement(AssemblyMassPropertiesModal));
    expect(modalHtml).toContain('零件質量特性');
    expect(modalHtml).toContain('data-testid="part-volume-value"');
    expect(modalHtml).toContain('1000.00');

    // 無實體時顯示空狀態提示
    useCadStore.setState({ meshPayloads: [], solidCatalog: {} });
    const emptyHtml = renderToStaticMarkup(React.createElement(AssemblyMassPropertiesModal));
    expect(emptyHtml).toContain('data-testid="mass-properties-empty"');
  });

  it('P2-3: Friendly Chinese constraint labels preserve formatEntityShortId, editSketch switches ribbon to SKETCH, and tablet FeatureTreeRow keeps actions visible', () => {
    const l1 = makeLine('line-1770001-a', 0, 0, 40, 0);
    const c1 = makeCircle('circle-1770002-b', 20, 15, 8);
    const entities: Record<string, SketchEntity> = {
      [l1.id]: l1,
      [c1.id]: c1,
    };

    // 向後相容：formatEntityShortId 維持 Line#1
    expect(formatEntityShortId(l1.id, entities)).toBe('Line#1');
    // 友善中文目標標籤
    expect(
      formatFriendlyConstraintTargets(
        [
          { entityId: 'ORIGIN' },
          { entityId: l1.id, subIndex: 0 },
          { entityId: c1.id, subIndex: 2 },
        ],
        entities
      )
    ).toBe('原點、線段 1 起點、圓 2 圓心');

    // 編輯既有草圖時自動切換 Ribbon 至 SKETCH 頁籤
    const sketchFeat: SketchFeature = {
      id: 'sketch-bearing-1',
      name: '草圖1',
      type: 'SKETCH',
      isVisible: true,
      isSuppressed: false,
      plane: getSketchPlaneFromId('plane-front', null),
      supportPlaneId: 'plane-front',
      entities: { [l1.id]: l1 },
      constraints: {},
    };
    const doc: DocumentTree = {
      id: 'doc-1',
      name: '軸承座',
      unit: 'MMGS',
      rollbackIndex: -1,
      activeBodyId: 'body-1',
      bodies: [
        {
          id: 'body-1',
          name: '實體 1',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: sketchFeat.id,
          features: [sketchFeat],
        },
      ],
      variables: {},
    };
    useCadStore.setState({ document: doc });
    useUIStore.setState({ activeRibbonTab: 'FEATURES' });
    expect(useSketchStore.getState().editSketch('sketch-bearing-1')).toBe(true);
    expect(useUIStore.getState().activeRibbonTab).toBe('SKETCH');

    // 平板模式下 FeatureTreeRow 的編輯按鈕群組常駐 opacity-100（非僅 hover 顯示）
    useUIStore.setState({ layoutMode: 'TABLET_LANDSCAPE' });
    const rowHtml = renderToStaticMarkup(
      React.createElement(FeatureTreeRow, {
        feature: sketchFeat,
        idx: 0,
        document: doc,
        features: [sketchFeat],
        selectedIds: [],
        selectedSubShapes: [],
        meshPayloads: [],
        activeFeatureId: null,
        rollbackIndex: -1,
        effectiveRollbackIndex: -1,
        editingPlaneSketchId: null,
        setEditingPlaneSketchId: () => {},
        featureErrors: undefined,
        isDraggingRollback: false,
        dragPreviewTarget: null,
        isSketching: false,
        activeSketchId: null,
        projectFromOtherSketch: async () => 0,
        reattachSketchPlane: async () => true,
        select: () => {},
        setActiveFeatureId: () => {},
        editSketch: () => {},
        removeFeature: () => {},
        toggleFeatureVisibility: () => {},
        toggleFeatureSuppression: () => {},
        setRollbackIndex: () => {},
        handleFeatureClick: () => {},
        setContextMenu: () => {},
        handleEditFeature: () => {},
        handleOpenMoveBody: () => {},
        handleRollbackPointerDown: () => {},
        handleInlineRollbackClick: () => {},
        isRollbackEditLocked: () => false,
        notifyRollbackEditLocked: () => {},
      })
    );
    expect(rowHtml).toContain('opacity-100');
    expect(rowHtml).not.toContain('opacity-0 group-hover:opacity-100');
  });
});
