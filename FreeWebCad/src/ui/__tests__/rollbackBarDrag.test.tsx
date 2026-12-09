import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  FeatureManagerTree,
  computeMinRollbackFloor,
  computeRollbackDropTarget,
  startRollbackDragSession,
  FeatureRowRect,
  PointerMoveLike,
  RollbackDragEventTarget,
  RollbackDragListener,
} from '../LeftPanel/FeatureManagerTree';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import {
  FeatureNode,
  SketchFeature,
  PadFeature,
  FilletFeature,
} from '../../types/features';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';

class MockEventTarget implements RollbackDragEventTarget {
  private listeners = new Map<string, Set<RollbackDragListener>>();

  addEventListener(type: string, listener: RollbackDragListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: RollbackDragListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: PointerMoveLike = { clientY: 0 }): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of Array.from(set)) {
      listener(event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function makeSketchFeature(id: string, name: string): SketchFeature {
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {},
    constraints: {},
  };
}

function makePadFeature(id: string, name: string, sketchId: string): PadFeature {
  return {
    id,
    name,
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId,
    depth: 20,
    isSymmetric: false,
    isReversed: false,
  };
}

function makeFilletFeature(id: string, name: string): FilletFeature {
  return {
    id,
    name,
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 2,
    targetEdges: [],
  };
}

function makeRowRects(count: number, rowHeight = 28, gap = 2, startTop = 100): FeatureRowRect[] {
  const rects: FeatureRowRect[] = [];
  for (let i = 0; i < count; i++) {
    const top = startTop + i * (rowHeight + gap);
    rects.push({
      index: i,
      top,
      bottom: top + rowHeight,
      height: rowHeight,
    });
  }
  return rects;
}

describe('Task 3.27: FeatureManagerTree Rollback Bar Pointer Drag & DAG Sync', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('RollbackTestPart');
    useSketchStore.getState().resetSketch();
    useUIStore.getState().closePropertyManager();
    useHistoryStore.getState().clearHistory();
    useUIStore.getState().setStatusMessage('Ready');
  });

  describe('1. computeMinRollbackFloor & computeRollbackDropTarget 純函式計算', () => {
    it('正確計算連續開頭預設基準面之最低回溯上界 minRollbackFloor', () => {
      const featuresWithDefaults: FeatureNode[] = [
        ...(useCadStore.getState().document?.bodies[0].features ?? []),
        makeSketchFeature('sketch-1', '草圖1'),
        makePadFeature('pad-1', '伸長填料1', 'sketch-1'),
      ];
      expect(computeMinRollbackFloor(featuresWithDefaults)).toBe(2);

      const featuresWithoutDefaults: FeatureNode[] = [
        makeSketchFeature('sketch-1', '草圖1'),
        makePadFeature('pad-1', '伸長填料1', 'sketch-1'),
      ];
      expect(computeMinRollbackFloor(featuresWithoutDefaults)).toBe(0);
      expect(computeMinRollbackFloor([])).toBe(0);
    });

    it('依游標 clientY 精準映射中段特徵間隙、基準面夾限保護與末端正規化 -1', () => {
      // 6 列: [0:Front, 1:Top, 2:Right, 3:Sketch1, 4:Pad1, 5:Fillet1]
      // top=100, rowHeight=28, gap=2 ->
      // idx 0: [100..128] mid=114
      // idx 1: [130..158] mid=144
      // idx 2: [160..188] mid=174
      // idx 3: [190..218] mid=204
      // idx 4: [220..248] mid=234
      // idx 5: [250..278] mid=264
      const rowRects = makeRowRects(6, 28, 2, 100);

      // 拖曳至最頂端或三大預設基準面之上 -> 夾限保護於 minRollbackFloor (2)
      expect(computeRollbackDropTarget(80, rowRects, 6, 2)).toBe(2);
      expect(computeRollbackDropTarget(150, rowRects, 6, 2)).toBe(2);
      expect(computeRollbackDropTarget(200, rowRects, 6, 2)).toBe(2);

      // 拖曳跨過 Sketch1 (idx 3) 中線但未達 Pad1 (idx 4) 中線 -> 停在 idx 3 之後
      expect(computeRollbackDropTarget(210, rowRects, 6, 2)).toBe(3);

      // 拖曳跨過 Pad1 (idx 4) 中線但未達 Fillet1 (idx 5) 中線 -> 停在 idx 4 之後
      expect(computeRollbackDropTarget(240, rowRects, 6, 2)).toBe(4);

      // 拖曳跨過最後一列 (idx 5) 中線或進入底部區域 -> 正規化回 -1
      expect(computeRollbackDropTarget(265, rowRects, 6, 2)).toBe(-1);
      expect(computeRollbackDropTarget(275, rowRects, 6, 2)).toBe(-1);
      expect(computeRollbackDropTarget(340, rowRects, 6, 2)).toBe(-1);
    });
  });

  describe('2. Pointer Events 拖曳工作階段、4px 單擊門檻與編輯鎖定', () => {
    beforeEach(() => {
      useCadStore.getState().addFeature(makeSketchFeature('sketch-1', '草圖1'));
      useCadStore.getState().addFeature(makePadFeature('pad-1', '伸長填料1', 'sketch-1'));
      useCadStore.getState().addFeature(makeFilletFeature('fillet-1', '圓角1'));
    });

    it('從底部回溯棒向上拖過 2 列特徵時僅於 pointerup 提交一次 setRollbackIndex 並清除過期選取', () => {
      const rowRects = makeRowRects(6, 28, 2, 100);
      const eventTarget = new MockEventTarget();
      const setRollbackSpy = vi.spyOn(useCadStore.getState(), 'setRollbackIndex');

      useCadStore.getState().select('fillet-1', false);
      useCadStore.getState().setActiveFeatureId('fillet-1');
      useCadStore.getState().setSelectedSubShapes([
        {
          persistentId: 'pad-1:Face:0',
          sourceFeatureId: 'pad-1',
          subType: 'FACE',
          localIndex: 0,
          fingerprint: {
            surfaceType: 'PLANE',
            areaOrLength: 100,
            centroid: { x: 0, y: 0, z: 0 },
            adjacentSubShapeHashes: [],
          },
        },
      ]);
      useCadStore.getState().setPreviewMeshPayload({
        featureId: 'preview-1',
        boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
        facePositions: new Float32Array(0),
        faceNormals: new Float32Array(0),
        faceIndices: new Uint32Array(0),
        faceIdMap: new Uint32Array(0),
        edgePositions: new Float32Array(0),
        edgeIdMap: new Uint32Array(0),
        vertexPositions: new Float32Array(0),
      });

      const previews: Array<number | null> = [];
      let suppressed = false;

      const dispose = startRollbackDragSession({
        startY: 310,
        featureCount: 6,
        minRollbackFloor: 2,
        getRowRects: () => rowRects,
        isEditLocked: () => false,
        onEditLocked: () => {},
        onPreviewChange: (t) => previews.push(t),
        onCommit: (t) => useCadStore.getState().setRollbackIndex(t),
        onSuppressNextClick: () => {
          suppressed = true;
        },
        eventTarget,
      });

      expect(dispose).not.toBeNull();
      expect(eventTarget.listenerCount('pointermove')).toBe(1);

      // 向上拖曳跨過 Fillet1 與 Pad1，停在 Sketch1 (idx 3) 之後 (y=210)
      eventTarget.dispatch('pointermove', { clientY: 245 });
      expect(setRollbackSpy).not.toHaveBeenCalled();

      eventTarget.dispatch('pointermove', { clientY: 210 });
      expect(setRollbackSpy).not.toHaveBeenCalled();
      expect(previews).toEqual([4, 3]);

      // 放開滑鼠 -> 提交 rollbackIndex = 3
      eventTarget.dispatch('pointerup', { clientY: 210 });

      expect(suppressed).toBe(true);
      expect(setRollbackSpy).toHaveBeenCalledTimes(1);
      expect(setRollbackSpy).toHaveBeenCalledWith(3);
      expect(useCadStore.getState().rollbackIndex).toBe(3);
      expect(useCadStore.getState().selectedIds).toEqual([]);
      expect(useCadStore.getState().selectedSubShapes).toEqual([]);
      expect(useCadStore.getState().previewMeshPayload).toBeNull();
      expect(useCadStore.getState().activeFeatureId).toBeNull();
      expect(eventTarget.listenerCount('pointermove')).toBe(0);

      setRollbackSpy.mockRestore();
    });

    it('於行內 ROLLBACK 狀態繼續向上拖至基準面之上（夾限 2）並向下拖回末端（-1）', () => {
      const rowRects = makeRowRects(6, 28, 2, 100);
      const eventTarget = new MockEventTarget();

      // 先設為中段回溯索引 3
      useCadStore.getState().setRollbackIndex(3);
      expect(useCadStore.getState().document?.bodies[0].tipFeatureId).toBeNull();

      // 再繼續往上拖曳至 y=120（位於預設基準面區域），應夾限在 minRollbackFloor = 2
      startRollbackDragSession({
        startY: 225,
        featureCount: 6,
        minRollbackFloor: 2,
        getRowRects: () => rowRects,
        isEditLocked: () => false,
        onEditLocked: () => {},
        onPreviewChange: () => {},
        onCommit: (t) => useCadStore.getState().setRollbackIndex(t),
        onSuppressNextClick: () => {},
        eventTarget,
      });

      eventTarget.dispatch('pointermove', { clientY: 120 });
      eventTarget.dispatch('pointerup', { clientY: 120 });
      expect(useCadStore.getState().rollbackIndex).toBe(2);
      expect(useCadStore.getState().document?.bodies[0].tipFeatureId).toBeNull();

      // 從索引 2 向下拖至末端 y=300，應還原為 -1 並恢復 tipFeatureId
      startRollbackDragSession({
        startY: 195,
        featureCount: 6,
        minRollbackFloor: 2,
        getRowRects: () => rowRects,
        isEditLocked: () => false,
        onEditLocked: () => {},
        onPreviewChange: () => {},
        onCommit: (t) => useCadStore.getState().setRollbackIndex(t),
        onSuppressNextClick: () => {},
        eventTarget,
      });

      eventTarget.dispatch('pointermove', { clientY: 300 });
      eventTarget.dispatch('pointerup', { clientY: 300 });
      expect(useCadStore.getState().rollbackIndex).toBe(-1);
      expect(useCadStore.getState().document?.bodies[0].tipFeatureId).toBe('fillet-1');
    });

    it('位移小於 4px 之純單擊不啟動拖曳且不抑制後續 click 切換 (相容 T3.1-B)', () => {
      const rowRects = makeRowRects(6, 28, 2, 100);
      const eventTarget = new MockEventTarget();
      let previewCalls = 0;
      let commitCalls = 0;
      let suppressed = false;

      startRollbackDragSession({
        startY: 310,
        featureCount: 6,
        minRollbackFloor: 2,
        getRowRects: () => rowRects,
        isEditLocked: () => false,
        onEditLocked: () => {},
        onPreviewChange: () => {
          previewCalls++;
        },
        onCommit: () => {
          commitCalls++;
        },
        onSuppressNextClick: () => {
          suppressed = true;
        },
        eventTarget,
      });

      eventTarget.dispatch('pointermove', { clientY: 312 }); // 2px < 4px
      eventTarget.dispatch('pointermove', { clientY: 308 }); // 2px < 4px
      eventTarget.dispatch('pointerup', { clientY: 309 });

      expect(previewCalls).toBe(0);
      expect(commitCalls).toBe(0);
      expect(suppressed).toBe(false);
    });

    it('處於草圖編輯或特徵 PropertyManager 開啟期間鎖定回溯棒拖曳並提示狀態訊息', () => {
      const rowRects = makeRowRects(6, 28, 2, 100);
      const eventTarget = new MockEventTarget();

      // Case A: isSketching = true
      useSketchStore.getState().startSketch('sketch-live', 'plane-front', SKETCH_PLANE_FRONT);
      const lockSessionA = startRollbackDragSession({
        startY: 310,
        featureCount: 6,
        minRollbackFloor: 2,
        getRowRects: () => rowRects,
        isEditLocked: () =>
          useSketchStore.getState().isSketching ||
          useUIStore.getState().activePropertyManager !== null,
        onEditLocked: () =>
          useUIStore
            .getState()
            .setStatusMessage('請先完成或取消目前的草圖／特徵編輯再移動回溯棒'),
        onPreviewChange: () => {},
        onCommit: (t) => useCadStore.getState().setRollbackIndex(t),
        onSuppressNextClick: () => {},
        eventTarget,
      });

      expect(lockSessionA).toBeNull();
      expect(useUIStore.getState().statusMessage).toContain('請先完成或取消目前的草圖／特徵編輯');
      expect(useCadStore.getState().rollbackIndex).toBe(-1);

      useSketchStore.getState().resetSketch();

      // Case B: activePropertyManager !== null
      useUIStore.getState().openPropertyManager({ title: '編輯 伸長填料1', featureType: 'PAD' });
      const lockSessionB = startRollbackDragSession({
        startY: 310,
        featureCount: 6,
        minRollbackFloor: 2,
        getRowRects: () => rowRects,
        isEditLocked: () =>
          useSketchStore.getState().isSketching ||
          useUIStore.getState().activePropertyManager !== null,
        onEditLocked: () =>
          useUIStore
            .getState()
            .setStatusMessage('請先完成或取消目前的草圖／特徵編輯再移動回溯棒'),
        onPreviewChange: () => {},
        onCommit: (t) => useCadStore.getState().setRollbackIndex(t),
        onSuppressNextClick: () => {},
        eventTarget,
      });

      expect(lockSessionB).toBeNull();
      expect(useCadStore.getState().rollbackIndex).toBe(-1);
    });
  });

  describe('3. useCadStore.setRollbackIndex 邊界正規化與 FeatureManagerTree 渲染驗證', () => {
    it('setRollbackIndex 正規化越界索引並清空失效選取與預覽', () => {
      useCadStore.getState().addFeature(makeSketchFeature('sketch-1', '草圖1'));
      useCadStore.getState().addFeature(makePadFeature('pad-1', '伸長填料1', 'sketch-1'));

      // 越界正索引應夾限為 features.length - 1 (4)
      useCadStore.getState().setRollbackIndex(99);
      expect(useCadStore.getState().rollbackIndex).toBe(4);
      expect(useCadStore.getState().document?.rollbackIndex).toBe(4);

      // 負索引正規化為 -1
      useCadStore.getState().setRollbackIndex(-5);
      expect(useCadStore.getState().rollbackIndex).toBe(-1);
      expect(useCadStore.getState().document?.rollbackIndex).toBe(-1);
    });

    it('FeatureManagerTree 渲染正確的 data-feature-index、手把 testid 與 cursor-ns-resize 樣式', () => {
      const html = renderToStaticMarkup(<FeatureManagerTree />);

      expect(html).toContain('data-testid="rollback-bar-handle"');
      expect(html).toContain('回溯棒 (Rollback Bar)');
      expect(html).toContain('cursor-ns-resize select-none');
      expect(html).toContain('data-feature-index="0"');
      expect(html).toContain('data-feature-id="plane-front"');
      expect(html).toContain('data-feature-index="1"');
      expect(html).toContain('data-feature-id="plane-top"');
      expect(html).toContain('data-feature-index="2"');
      expect(html).toContain('data-feature-id="plane-right"');

      // 預設基準面 (index 0..2) 絕不被誤加上回溯灰階 opacity-40
      const frontPlaneMatch = html.match(/data-feature-index="0"[^>]*class="([^"]*)"/);
      const rightPlaneMatch = html.match(/data-feature-index="2"[^>]*class="([^"]*)"/);
      expect(frontPlaneMatch?.[1]).not.toContain('opacity-40');
      expect(rightPlaneMatch?.[1]).not.toContain('opacity-40');
    });
  });
});
