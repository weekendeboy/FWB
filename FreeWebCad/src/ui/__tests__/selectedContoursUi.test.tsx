/**
 * Task 3.93 (P1 Stage 3) 前端 UI 與 Zustand Store 單元測試：
 * 1. SelectedContoursSection 預設全部閉環、選取項目顯示、面積/內孔摘要與清空狀態切換
 * 2. Pad / Pocket / Revolve / Groove PropertyManager 接入與編輯既有特徵 selectedContourIds 回填
 * 3. useCadStore CONTOUR_REGION 拾取模式與狀態同步
 * 4. FeatureManagerTree 共用草圖「已引用 / 共用 ×N」徽章與重用按鈕
 * File: FreeWebCad/src/ui/__tests__/selectedContoursUi.test.tsx
 */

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
      actual.useStore(api, selector ?? ((s) => s))) as UseBoundStore<
      StoreApi<T>
    >;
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
  SelectedContoursSection,
  buildSelectedContoursFields,
} from '../LeftPanel/components/SelectedContoursSection';
import { PadPropertyManager } from '../LeftPanel/PadPropertyManager';
import { PocketPropertyManager } from '../LeftPanel/PocketPropertyManager';
import { RevolvePropertyManager } from '../LeftPanel/RevolvePropertyManager';
import { GroovePropertyManager } from '../LeftPanel/GroovePropertyManager';
import { FeatureManagerTree } from '../LeftPanel/FeatureManagerTree';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { resolveSketchContours2D } from '../../utils/contourResolver2D';
import type { DocumentTree } from '../../types/document';
import type {
  GrooveFeature,
  PadFeature,
  PocketFeature,
  RevolveFeature,
  SketchFeature,
} from '../../types/features';
import type { SketchEntity, SketchLineEntity } from '../../types/sketch';

function makeSharedTGridEntities(): Record<string, SketchEntity> {
  const ents: SketchLineEntity[] = [
    { id: 'b', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
    { id: 'r', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 10 }, isConstruction: false },
    { id: 't', type: 'LINE', start: { x: 20, y: 10 }, end: { x: 0, y: 10 }, isConstruction: false },
    { id: 'l', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false },
    { id: 'mid', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 }, isConstruction: false },
    { id: 'whisker', type: 'LINE', start: { x: 20, y: 5 }, end: { x: 25, y: 5 }, isConstruction: false },
  ];
  return Object.fromEntries(ents.map((e) => [e.id, e]));
}

function createSharedSketchDoc(extraFeatures: DocumentTree['bodies'][0]['features'] = []): DocumentTree {
  const sk1: SketchFeature = {
    id: 'sk-shared-ui',
    name: '草圖1',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: makeSharedTGridEntities(),
    constraints: {},
  };

  return {
    id: 'doc-ui-contours',
    name: 'SelectedContoursUI',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body1',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features: [sk1, ...extraFeatures],
      },
    ],
  };
}

describe('Task 3.93: SelectedContours UI / Store / FeatureManagerTree', () => {
  beforeEach(() => {
    useCadStore.getState().setDocument(createSharedSketchDoc());
    useCadStore.getState().clearContourPickingSession();
    useCadStore.getState().setSelectionMode('FACE');
    useUIStore.getState().closePropertyManager();
  });

  it('1. SelectedContoursSection 渲染預設狀態、已選輪廓項目、毛刺忽略提示與契約建構 helper', () => {
    const entities = makeSharedTGridEntities();
    const { regions } = resolveSketchContours2D(entities);
    expect(regions).toHaveLength(2);
    const left = regions.find((r) => r.interiorPoint.x < 10)!;
    const right = regions.find((r) => r.interiorPoint.x > 10)!;

    const emptyHtml = renderToStaticMarkup(
      <SelectedContoursSection
        sketchId="sk-shared-ui"
        sketchEntities={entities}
        selectedContourIds={[]}
        onChangeSelectedContourIds={() => {}}
      />
    );
    expect(emptyHtml).toContain('selected-contours-section');
    expect(emptyHtml).toContain('selected-contours-default-state');
    expect(emptyHtml).toContain('自動 (2 區)');
    expect(emptyHtml).toContain('已忽略 1 毛刺');
    expect(emptyHtml).toContain('100.0 mm²');

    const selectedHtml = renderToStaticMarkup(
      <SelectedContoursSection
        sketchId="sk-shared-ui"
        sketchEntities={entities}
        selectedContourIds={[left.id]}
        onChangeSelectedContourIds={() => {}}
      />
    );
    expect(selectedHtml).toContain(`selected-contour-item-${left.id}`);
    expect(selectedHtml).toContain('已選 1/2');
    expect(selectedHtml).toContain('selected-contours-clear');
    expect(selectedHtml).not.toContain(`selected-contour-item-${right.id}`);

    const fields = buildSelectedContoursFields('sk-shared-ui', [left.id], regions);
    expect(fields.selectedContourIds).toEqual([left.id]);
    expect(fields.selectedContours?.sketchId).toBe('sk-shared-ui');
    expect(fields.selectedContours?.regions).toHaveLength(1);
    expect(fields.selectedContours?.regions[0].interiorPoint).toEqual(left.interiorPoint);

    const emptyFields = buildSelectedContoursFields('sk-shared-ui', [], regions);
    expect(emptyFields.selectedContourIds).toBeUndefined();
    expect(emptyFields.selectedContours).toBeUndefined();
  });

  it('2. useCadStore CONTOUR_REGION 拾取模式與選取／懸停雙向狀態同步', () => {
    const entities = makeSharedTGridEntities();
    const { regions } = resolveSketchContours2D(entities);

    const store = useCadStore.getState();
    store.setContourPickingSession({
      sketchId: 'sk-shared-ui',
      regions,
      selectedContourIds: [regions[0].id],
      isActive: true,
    });

    expect(useCadStore.getState().selectionMode).toBe('CONTOUR_REGION');
    expect(useCadStore.getState().isContourPickingActive).toBe(true);
    expect(useCadStore.getState().candidateContourRegions).toHaveLength(2);
    expect(useCadStore.getState().selectedContourIds).toEqual([regions[0].id]);

    useCadStore.getState().setHoveredContourId(regions[1].id);
    expect(useCadStore.getState().hoveredContourId).toBe(regions[1].id);

    useCadStore.getState().toggleSelectedContourId(regions[1].id);
    expect(useCadStore.getState().selectedContourIds).toEqual([regions[0].id, regions[1].id]);

    useCadStore.getState().toggleSelectedContourId(regions[0].id);
    expect(useCadStore.getState().selectedContourIds).toEqual([regions[1].id]);

    useCadStore.getState().setContourPickingActive(false);
    expect(useCadStore.getState().isContourPickingActive).toBe(false);
    expect(useCadStore.getState().selectionMode).toBe('FACE');

    useCadStore.getState().clearContourPickingSession();
    expect(useCadStore.getState().candidateContourRegions).toEqual([]);
    expect(useCadStore.getState().activeContourSketchId).toBeNull();
  });

  it('3. Pad / Pocket / Revolve / Groove PropertyManager 整合與編輯模式回填已選輪廓', () => {
    const { regions } = resolveSketchContours2D(makeSharedTGridEntities());
    const padEdit: PadFeature = {
      id: 'pad-edit',
      name: '伸長1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-shared-ui',
      depth: 12,
      isSymmetric: false,
      isReversed: false,
      selectedContourIds: [regions[0].id],
    };
    const pocketEdit: PocketFeature = {
      id: 'pocket-edit',
      name: '除料1',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-shared-ui',
      depth: 8,
      isThroughAll: false,
      isReversed: false,
      selectedContourIds: [regions[1].id],
    };
    const revolveEdit: RevolveFeature = {
      id: 'rev-edit',
      name: '旋轉1',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-shared-ui',
      axisRef: 'axis-y',
      angle: 360,
      isReversed: false,
      selectedContourIds: [regions[0].id],
    };
    const grooveEdit: GrooveFeature = {
      id: 'grv-edit',
      name: '旋轉切除1',
      type: 'GROOVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-shared-ui',
      axisRef: 'axis-y',
      angle: 180,
      isReversed: false,
      selectedContourIds: [regions[1].id],
    };

    useCadStore
      .getState()
      .setDocument(createSharedSketchDoc([padEdit, pocketEdit, revolveEdit, grooveEdit]));

    useUIStore.getState().openPropertyManager({
      title: '編輯伸長',
      featureType: 'PAD',
      editingFeatureId: 'pad-edit',
    });
    const padHtml = renderToStaticMarkup(<PadPropertyManager />);
    expect(padHtml).toContain(`selected-contour-item-${regions[0].id}`);

    useUIStore.getState().openPropertyManager({
      title: '編輯除料',
      featureType: 'POCKET',
      editingFeatureId: 'pocket-edit',
    });
    const pocketHtml = renderToStaticMarkup(<PocketPropertyManager />);
    expect(pocketHtml).toContain(`selected-contour-item-${regions[1].id}`);

    useUIStore.getState().openPropertyManager({
      title: '編輯旋轉',
      featureType: 'REVOLVE',
      editingFeatureId: 'rev-edit',
    });
    const revHtml = renderToStaticMarkup(<RevolvePropertyManager />);
    expect(revHtml).toContain(`selected-contour-item-${regions[0].id}`);

    useUIStore.getState().openPropertyManager({
      title: '編輯旋轉切除',
      featureType: 'GROOVE',
      editingFeatureId: 'grv-edit',
    });
    const grvHtml = renderToStaticMarkup(<GroovePropertyManager />);
    expect(grvHtml).toContain(`selected-contour-item-${regions[1].id}`);
  });

  it('4. FeatureManagerTree 顯示已引用／共用草圖徽章與快速再次造型按鈕', () => {
    const pad1: PadFeature = {
      id: 'pad-1',
      name: '伸長1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-shared-ui',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };
    const pad2: PadFeature = {
      id: 'pad-2',
      name: '伸長2',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-shared-ui',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };

    const oneConsumerHtml = renderToStaticMarkup(
      <FeatureManagerTree documentOverride={createSharedSketchDoc([pad1])} />
    );
    expect(oneConsumerHtml).toContain('shared-sketch-badge-sk-shared-ui');
    expect(oneConsumerHtml).toContain('已引用');
    expect(oneConsumerHtml).toContain('reuse-sketch-pad-sk-shared-ui');

    const sharedConsumerHtml = renderToStaticMarkup(
      <FeatureManagerTree documentOverride={createSharedSketchDoc([pad1, pad2])} />
    );
    expect(sharedConsumerHtml).toContain('共用 ×2');
  });
});
