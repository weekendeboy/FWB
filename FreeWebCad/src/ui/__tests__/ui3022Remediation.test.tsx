/**
 * 302-2 全 UI 實測暴露之 UI/UX 缺陷修復驗證測試
 * File: FreeWebCad/src/ui/__tests__/ui3022Remediation.test.tsx
 */

import * as THREE from 'three';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach, vi } from 'vitest';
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
  analyzeBooleanToolCandidates,
  computeDefaultBooleanToolIds,
} from '../LeftPanel/BooleanPropertyManager';
import { PatternScopeSection } from '../LeftPanel/pattern3d/PatternScopeSection';
import { PocketPropertyManager } from '../LeftPanel/PocketPropertyManager';
import { PadPropertyManager } from '../LeftPanel/PadPropertyManager';
import { Fillet3DPropertyManager } from '../LeftPanel/Fillet3DPropertyManager';
import { OpenFileDialog } from '../Dialogs/OpenFileDialog';
import { ExportDialog } from '../Dialogs/ExportDialog';
import { SketchRibbon } from '../CommandManager/SketchRibbon';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { createModelMeshGroup, disposeModelGroup } from '../../viewport/RenderPipeline';
import { SelectionRaycaster } from '../../viewport/SelectionRaycaster';
import type {
  CircularPatternFeature,
  FeatureNode,
  MirroredFeature,
  PocketFeature,
  SolidCatalogEntry,
  SweepFeature,
} from '../../types/features';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

describe('302-2 UI/UX Remediation Verification', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('Test3022UI');
    useUIStore.getState().closeDialog();
    useUIStore.getState().closePropertyManager();
    useSketchStore.getState().setSnapEnabled(true);
    useSketchStore.getState().setAutoConstraintsEnabled(true);
  });

  it('BooleanPropertyManager excludes superseded unmerged solids after SELECTED_BODIES cut', () => {
    const baseBody: MirroredFeature = {
      id: 'mirror-lug',
      name: '鏡射2',
      type: 'MIRRORED',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['pad-lug-frame'],
      mirrorPlaneRef: 'plane-front',
      mergeSolids: true,
    };
    const sweepThread: SweepFeature = {
      id: 'sweep-thread',
      name: '掃掠填料1',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-tooth',
      pathSketchId: 'helix-1',
      orientationMode: 'STANDARD',
      transitionMode: 'TRANSFORMED',
      mergeSolids: false,
    };
    const pocketTrim: PocketFeature = {
      id: 'pocket-thread-trim',
      name: '伸長除料3',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-trim',
      depth: 32,
      isThroughAll: false,
      isReversed: false,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['sweep-thread'],
    };
    const circularPat: CircularPatternFeature = {
      id: 'pattern-thread',
      name: '環狀陣列1',
      type: 'CIRCULAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: [],
      axisRef: 'axis-y',
      count: 2,
      totalAngle: 360,
      isEqualSpacing: true,
      mergeSolids: false,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['sweep-thread'],
    };

    const upstream: FeatureNode[] = [baseBody, sweepThread, pocketTrim, circularPat];
    const catalog: SolidCatalogEntry[] = [
      {
        solidKey: 'mirror-lug',
        sourceFeatureId: 'mirror-lug',
        name: '鏡射2',
        volume: 21668,
        centroid: { x: 0, y: 12, z: 0 },
        boundingBox: { min: { x: -32, y: 0, z: -32 }, max: { x: 32, y: 36, z: 32 } },
      },
      {
        solidKey: 'sweep-thread',
        sourceFeatureId: 'pocket-thread-trim',
        name: '掃掠填料1',
        volume: 300,
        centroid: { x: 0, y: 6, z: 0 },
        boundingBox: { min: { x: -29, y: 0, z: -29 }, max: { x: 29, y: 12, z: 29 } },
      },
      {
        solidKey: 'pattern-thread',
        sourceFeatureId: 'pattern-thread',
        name: '環狀陣列1',
        volume: 300,
        centroid: { x: 0, y: 6, z: 0 },
        boundingBox: { min: { x: -29, y: 0, z: -29 }, max: { x: 29, y: 12, z: 29 } },
      },
    ];

    const analysis = analyzeBooleanToolCandidates(upstream, upstream, catalog);
    expect(analysis.supersededFeatureIds.has('sweep-thread')).toBe(true);
    expect(analysis.defaultToolIds).toEqual(['pocket-thread-trim', 'pattern-thread']);
    expect(computeDefaultBooleanToolIds(upstream, upstream)).toEqual([
      'pocket-thread-trim',
      'pattern-thread',
    ]);
  });

  it('PatternScopeSection renders count badge, auto-preselect notice, select-all and clear controls', () => {
    const featA: PocketFeature = {
      id: 'pocket-1',
      name: '伸長除料1',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-1',
      depth: 5,
      isThroughAll: false,
      isReversed: false,
    };
    const html = renderToStaticMarkup(
      <PatternScopeSection
        scopeMode="FEATURES"
        setScopeMode={() => {}}
        patternableFeatures={[featA]}
        selectedSourceFeatureIds={['pocket-1']}
        preselectedSourceCount={1}
        toggleSourceFeature={() => {}}
        clearSourceFeatures={() => {}}
        selectAllSourceFeatures={() => {}}
      />
    );
    expect(html).toContain('1 項已選');
    expect(html).toContain('pattern-scope-select-all');
    expect(html).toContain('pattern-scope-clear');
    expect(html).toContain('pattern-source-pocket-1');
    expect(html).toContain('已依特徵樹選取自動帶入 1 項特徵');
  });

  it('OpenFileDialog and ExportDialog expose role="dialog", aria-modal="true" and aria-labelledby', () => {
    useUIStore.getState().openDialog('OPEN_FILE');
    const openHtml = renderToStaticMarkup(<OpenFileDialog />);
    expect(openHtml).toContain('role="dialog"');
    expect(openHtml).toContain('aria-modal="true"');
    expect(openHtml).toContain('aria-labelledby="open-file-dialog-title"');

    useUIStore.getState().openDialog('EXPORT');
    const exportHtml = renderToStaticMarkup(<ExportDialog />);
    expect(exportHtml).toContain('role="dialog"');
    expect(exportHtml).toContain('aria-modal="true"');
    expect(exportHtml).toContain('aria-labelledby="export-dialog-title"');
  });

  it('Pad, Pocket and Fillet PropertyManagers expose consistent aria-labels and testIds', () => {
    useUIStore.getState().openPropertyManager({ title: '伸長除料', featureType: 'POCKET' });
    const pocketHtml = renderToStaticMarkup(<PocketPropertyManager />);
    expect(pocketHtml).toContain('data-testid="pocket-depth-input"');
    expect(pocketHtml).toContain('data-testid="pocket-draft-toggle"');
    expect(pocketHtml).toContain('aria-label="深度"');

    useUIStore.getState().openPropertyManager({ title: '伸長填料', featureType: 'PAD' });
    const padHtml = renderToStaticMarkup(<PadPropertyManager />);
    expect(padHtml).toContain('data-testid="pad-depth-input"');
    expect(padHtml).toContain('data-testid="pad-draft-toggle"');

    useUIStore.getState().openPropertyManager({ title: '圓角', featureType: 'FILLET' });
    const filletHtml = renderToStaticMarkup(<Fillet3DPropertyManager />);
    expect(filletHtml).toContain('data-testid="fillet-radius-input"');
    expect(filletHtml).toContain('data-testid="fillet-tangent-toggle"');
  });

  it('SketchRibbon exposes both 幾何吸附 (Snap) and 自動約束 toggles', () => {
    const html = renderToStaticMarkup(<SketchRibbon />);
    expect(html).toContain('幾何吸附');
    expect(html).toContain('自動約束');
  });

  it('SelectionRaycaster.highlightSubShapeRef highlights and clears EDGE/FACE refs cleanly', () => {
    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const payload: TransferableMeshPayload = {
      featureId: 'feat-box',
      facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
      faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      faceIndices: new Uint32Array([0, 1, 2]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
      edgeIdMap: new Uint32Array([2]),
      vertexPositions: new Float32Array([0, 0, 0]),
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 0 } },
    };
    const group = createModelMeshGroup(payload);

    raycaster.highlightSubShapeRef(
      {
        persistentId: 'feat-box:EDGE:2',
        sourceFeatureId: 'feat-box',
        subType: 'EDGE',
        localIndex: 2,
        fingerprint: {
          curveType: 'LINE',
          areaOrLength: 10,
          centroid: { x: 5, y: 0, z: 0 },
          normalOrDirection: { x: 1, y: 0, z: 0 },
          adjacentSubShapeHashes: [],
        },
      },
      [group]
    );
    expect(raycaster.getHighlightEdgeLine().visible).toBe(true);

    raycaster.highlightSubShapeRef(null, [group]);
    expect(raycaster.getHighlightEdgeLine().visible).toBe(false);

    disposeModelGroup(group);
    raycaster.dispose();
  });
});
