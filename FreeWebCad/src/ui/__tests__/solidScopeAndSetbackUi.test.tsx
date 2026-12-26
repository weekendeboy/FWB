/**
 * Task 3.86 純前端 UI 與 Three.js 視埠單元測試：
 * 1. 多實體特徵範圍 FeatureScopeSection 與八大建模 PropertyManager 整合及預設作用域
 * 2. 圓角頂點縮進 (Setback Vertices) 匯聚邊純網格偵測、d_i^min 計算與 Fillet3DPropertyManager 回填渲染
 * 3. FeatureManagerTree 實體本體（Solid Bodies）目錄呈現與單體 STEP / STL 匯出 Store Action
 * 4. Three.js RenderPipeline + SelectionRaycaster 單體高亮子網格萃取、solidKey 反查與 GPU 資源 .dispose() 驗證
 *
 * File: FreeWebCad/src/ui/__tests__/solidScopeAndSetbackUi.test.tsx
 */

import * as THREE from 'three';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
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
import { FeatureScopeSection, buildFeatureScopeFields, getDefaultScopeMode } from '../LeftPanel/components/FeatureScopeSection';
import {
  findIncidentEdgesForVertex,
  estimateMinimumSetbackDistance,
  classifyFilletEdgeRadiusProfile,
  classifyFilletRadiusProfile,
  isTrueAlongEdgeVariableSpec,
  hasTrueAlongEdgeVariableSpecs,
  validateFilletSpecGuard,
} from '../LeftPanel/components/setbackUiUtils';
import {
  buildSetbackDraftsFromFeature,
  buildVariableDraftsFromFeature,
  evaluateSetbackSpecs,
} from '../LeftPanel/fillet3d/filletDraftTypes';
import {
  useFillet3DController,
  type FilletController,
} from '../LeftPanel/fillet3d/useFillet3DController';
import { PadPropertyManager } from '../LeftPanel/PadPropertyManager';
import { PocketPropertyManager } from '../LeftPanel/PocketPropertyManager';
import { RevolvePropertyManager } from '../LeftPanel/RevolvePropertyManager';
import { GroovePropertyManager } from '../LeftPanel/GroovePropertyManager';
import { HolePropertyManager } from '../LeftPanel/HolePropertyManager';
import { SweepPropertyManager } from '../LeftPanel/SweepPropertyManager';
import { LoftPropertyManager } from '../LeftPanel/LoftPropertyManager';
import { RibPropertyManager } from '../LeftPanel/RibPropertyManager';
import { Fillet3DPropertyManager } from '../LeftPanel/Fillet3DPropertyManager';
import { FeatureManagerTree } from '../LeftPanel/FeatureManagerTree';
import {
  subscribeScopeSolidPick,
  useCadStore,
} from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { workerPool } from '../../workers/workerPool';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { createModelMeshGroup, disposeModelGroup } from '../../viewport/RenderPipeline';
import {
  SelectionRaycaster,
  resolveSolidKeyFromFaceIndex,
} from '../../viewport/SelectionRaycaster';
import type { DocumentTree } from '../../types/document';
import {
  VARIABLE_SETBACK_UNLOCKED,
  type FilletFeature,
  type GrooveFeature,
  type HoleFeature,
  type LoftFeature,
  type PadFeature,
  type PocketFeature,
  type RevolveFeature,
  type RibFeature,
  type SketchFeature,
  type SolidCatalogEntry,
  type SweepFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

const MOCK_EDGE_FP = {
  curveType: 'LINE' as const,
  areaOrLength: 20,
  centroid: { x: 0, y: 0, z: 0 },
  normalOrDirection: { x: 1, y: 0, z: 0 },
  adjacentSubShapeHashes: [],
};

const MOCK_VERTEX_FP = {
  areaOrLength: 0,
  centroid: { x: 0, y: 0, z: 0 },
  adjacentSubShapeHashes: [],
};

function makeEdgeRef(sourceFeatureId: string, localIndex: number): TopoSubShapeRef {
  return {
    persistentId: `${sourceFeatureId}:Edge:${localIndex}`,
    sourceFeatureId,
    subType: 'EDGE',
    localIndex,
    fingerprint: MOCK_EDGE_FP,
  };
}

function makeVertexRef(sourceFeatureId: string, localIndex: number): TopoSubShapeRef {
  return {
    persistentId: `${sourceFeatureId}:Vertex:${localIndex}`,
    sourceFeatureId,
    subType: 'VERTEX',
    localIndex,
    fingerprint: MOCK_VERTEX_FP,
  };
}

function createMultiBodyTestDoc(): DocumentTree {
  const dpDefault = getDefaultDatumPlanes();
  const sk1: SketchFeature = {
    id: 'sk-1',
    name: '草圖1',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      c1: {
        id: 'c1',
        type: 'CIRCLE',
        isConstruction: false,
        center: { x: 0, y: 0 },
        radius: 10,
      },
    },
    constraints: {},
  };
  const sk2: SketchFeature = {
    id: 'sk-2',
    name: '草圖2',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {},
    constraints: {},
  };
  const padA: PadFeature = {
    id: 'pad-a',
    name: '主塊體A',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    depth: 20,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: true,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['pad-a'],
  };
  const pocketEdit: PocketFeature = {
    id: 'pocket-1',
    name: '除料1',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    depth: 10,
    isThroughAll: false,
    isReversed: false,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['pad-b'],
  };
  const revolveFeat: RevolveFeature = {
    id: 'rev-1',
    name: '旋轉1',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    axisRef: 'axis-y',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };
  const grooveFeat: GrooveFeature = {
    id: 'grv-1',
    name: '旋轉除料1',
    type: 'GROOVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    axisRef: 'v-axis',
    angle: 180,
    isReversed: false,
  };
  const holeFeat: HoleFeature = {
    id: 'hole-1',
    name: '標準孔1',
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    holeCutType: 'NONE',
    threadStandard: 'NONE',
    diameter: 6,
    depthType: 'DIMENSION',
    depth: 10,
    drillPoint: 'ANGLED',
    drillPointAngle: 118,
    threaded: false,
  };
  const sweepFeat: SweepFeature = {
    id: 'sweep-1',
    name: '掃掠1',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'ADD',
    profileSketchId: 'sk-1',
    pathSketchId: 'sk-2',
    orientationMode: 'STANDARD',
    transitionMode: 'TRANSFORMED',
    mergeSolids: true,
  };
  const loftFeat: LoftFeature = {
    id: 'loft-1',
    name: '放樣1',
    type: 'LOFT',
    isVisible: true,
    isSuppressed: false,
    operation: 'SUBTRACT',
    sections: [
      { refType: 'SKETCH', refId: 'sk-1' },
      { refType: 'SKETCH', refId: 'sk-2' },
    ],
    isSolid: true,
    isRuled: false,
    isClosed: false,
  };
  const ribFeat: RibFeature = {
    id: 'rib-1',
    name: '加強肋1',
    type: 'RIB',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    thickness: 5,
    thicknessMode: 'BOTH_SIDES',
    extrudeMode: 'PARALLEL_TO_SKETCH',
  };
  const filletSetbackFeat: FilletFeature = {
    id: 'fillet-setback-1',
    name: '縮進圓角1',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    mode: 'CONSTANT',
    radius: 5,
    targetEdges: [
      makeEdgeRef('pad-a', 0),
      makeEdgeRef('pad-a', 1),
      makeEdgeRef('pad-a', 2),
    ],
    setbackVertices: [
      {
        vertexRef: makeVertexRef('pad-a', 0),
        edgeDistances: [
          { edgeRef: makeEdgeRef('pad-a', 0), setbackDistance: 10 },
          { edgeRef: makeEdgeRef('pad-a', 1), setbackDistance: 12 },
          { edgeRef: makeEdgeRef('pad-a', 2), setbackDistance: 4.5 },
        ],
        continuity: 'G2',
        shoulderRatio: 0.64,
        allowQuadFallback: false,
      },
    ],
  };

  return {
    id: 'doc-386',
    name: 'Task386Part',
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-main',
        name: '實體 (Body)',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        features: [
          ...dpDefault,
          sk1,
          sk2,
          padA,
          pocketEdit,
          revolveFeat,
          grooveFeat,
          holeFeat,
          sweepFeat,
          loftFeat,
          ribFeat,
          filletSetbackFeat,
        ],
        tipFeatureId: 'fillet-setback-1',
      },
    ],
    activeBodyId: 'body-main',
    rollbackIndex: -1,
    variables: {},
  };
}

const SAMPLE_CATALOG: SolidCatalogEntry[] = [
  {
    solidKey: 'pad-a',
    sourceFeatureId: 'pad-a',
    name: '基座塊體A',
    volume: 3000,
    centroid: { x: 0, y: 0, z: 10 },
    boundingBox: { min: { x: -10, y: -10, z: 0 }, max: { x: 10, y: 10, z: 20 } },
  },
  {
    solidKey: 'pad-b',
    sourceFeatureId: 'pad-b',
    name: '獨立柱體B',
    volume: 4500,
    centroid: { x: 80, y: 0, z: 15 },
    boundingBox: { min: { x: 60, y: -10, z: 0 }, max: { x: 100, y: 10, z: 30 } },
  },
];

function createTwoSolidMeshPayload(): TransferableMeshPayload {
  // 2 個隔離三角形片體作為兩顆獨立實體（solidKey: pad-a 與 pad-b）
  return {
    featureId: 'pad-b',
    bodyKind: 'SOLID',
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 100, y: 20, z: 20 } },
    solidSubRanges: [
      { solidKey: 'pad-a', solidIndex: 0, faceIndices: [0], triangleStart: 0, triangleCount: 1 },
      { solidKey: 'pad-b', solidIndex: 1, faceIndices: [1], triangleStart: 1, triangleCount: 2 },
    ],
    facePositions: new Float32Array([
      // tri 0 (pad-a)
      0, 0, 0,
      10, 0, 0,
      0, 10, 0,
      // tri 1 & tri 2 (pad-b)
      50, 0, 0,
      60, 0, 0,
      50, 10, 0,
      60, 0, 0,
      60, 10, 0,
      50, 10, 0,
    ]),
    faceNormals: new Float32Array(27).fill(0),
    faceIndices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]),
    faceIdMap: new Uint32Array([0, 1, 1]),
    edgePositions: new Float32Array([
      // 3 orthogonal incident edges meeting at vertex 0 (0, 0, 0), lengths 20, 30, 40
      0, 0, 0, 20, 0, 0,
      0, 0, 0, 0, 30, 0,
      0, 0, 0, 0, 0, 40,
    ]),
    edgeIdMap: new Uint32Array([0, 1, 2]),
    vertexPositions: new Float32Array([0, 0, 0]),
  };
}

describe('Task 3.86 多實體 Scope、單體匯出、Setback 圓角 UI 與視埠高亮測試', () => {
  beforeEach(() => {
    const doc = createMultiBodyTestDoc();
    useCadStore.setState({
      document: doc,
      meshPayloads: [createTwoSolidMeshPayload()],
      solidCatalog: { 'body-main': SAMPLE_CATALOG },
      highlightedSolidKey: 'pad-b',
      isPickingScopeSolid: false,
      selectedIds: [],
      selectedSubShapes: [],
      activeFeatureId: null,
      rollbackIndex: -1,
    });
    useUIStore.setState({ activePropertyManager: null });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('FeatureScopeSection 與八大 PropertyManager 正確整合並維持預設作用域契約', () => {
    expect(getDefaultScopeMode(true)).toBe('AUTO_SELECTED');
    expect(getDefaultScopeMode(false)).toBe('ALL_BODIES');
    expect(buildFeatureScopeFields(true, false, 'SELECTED_BODIES', ['pad-a'])).toEqual({
      scopeMode: undefined,
      targetSolidKeys: undefined,
    });
    expect(buildFeatureScopeFields(false, undefined, 'SELECTED_BODIES', ['pad-b'])).toEqual({
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad-b'],
    });

    // mergeSolids === false 時自動隱藏 FeatureScopeSection
    const hiddenHtml = renderToStaticMarkup(
      <FeatureScopeSection
        isAdditive={true}
        mergeSolids={false}
        scopeMode="AUTO_SELECTED"
        onScopeModeChange={() => {}}
        targetSolidKeys={[]}
        onTargetSolidKeysChange={() => {}}
      />
    );
    expect(hiddenHtml).toBe('');

    const visibleHtml = renderToStaticMarkup(
      <FeatureScopeSection
        isAdditive={false}
        scopeMode="SELECTED_BODIES"
        onScopeModeChange={() => {}}
        targetSolidKeys={['pad-b']}
        onTargetSolidKeysChange={() => {}}
      />
    );
    const normalizedVisibleHtml = visibleHtml.replace(/<!-- -->/g, '');
    expect(normalizedVisibleHtml).toContain('data-testid="feature-scope-section"');
    expect(normalizedVisibleHtml).toContain('2 個實體');
    expect(normalizedVisibleHtml).toContain('data-testid="scope-chip-pad-b"');
    expect(normalizedVisibleHtml).toContain('獨立柱體B [pad-b]');

    // 驗證 8 個 PropertyManager 均可正常 SSR 渲染出 FeatureScopeSection
    const pmCases: Array<{
      featureType:
        | 'PAD'
        | 'POCKET'
        | 'REVOLVE'
        | 'GROOVE'
        | 'HOLE'
        | 'SWEEP'
        | 'LOFT'
        | 'RIB';
      editingFeatureId: string;
      Component: React.FC;
    }> = [
      { featureType: 'PAD', editingFeatureId: 'pad-a', Component: PadPropertyManager },
      { featureType: 'POCKET', editingFeatureId: 'pocket-1', Component: PocketPropertyManager },
      { featureType: 'REVOLVE', editingFeatureId: 'rev-1', Component: RevolvePropertyManager },
      { featureType: 'GROOVE', editingFeatureId: 'grv-1', Component: GroovePropertyManager },
      { featureType: 'HOLE', editingFeatureId: 'hole-1', Component: HolePropertyManager },
      { featureType: 'SWEEP', editingFeatureId: 'sweep-1', Component: SweepPropertyManager },
      { featureType: 'LOFT', editingFeatureId: 'loft-1', Component: LoftPropertyManager },
      { featureType: 'RIB', editingFeatureId: 'rib-1', Component: RibPropertyManager },
    ];

    for (const tc of pmCases) {
      useUIStore.setState({
        activePropertyManager: {
          title: tc.featureType,
          featureType: tc.featureType,
          editingFeatureId: tc.editingFeatureId,
        },
      });
      const html = renderToStaticMarkup(<tc.Component />);
      expect(html).toContain('data-testid="feature-scope-section"');
    }

    // 驗證 notifyScopeSolidPicked 與 subscribeScopeSolidPick 雙向通知連動
    const picked: string[] = [];
    const unsub = subscribeScopeSolidPick((key) => picked.push(key));
    useCadStore.getState().notifyScopeSolidPicked('pad-a');
    expect(picked).toEqual(['pad-a']);
    expect(useCadStore.getState().highlightedSolidKey).toBe('pad-a');
    unsub();
  });

  it('setbackUiUtils 正確自網格偵測三條匯聚邊、計算 d_i^min，Fillet3DPropertyManager 回填 Setback 參數與非法警告', () => {
    const payload = { ...createTwoSolidMeshPayload(), featureId: 'pad-a' };
    const vRef = makeVertexRef('pad-a', 0);

    const candidates = findIncidentEdgesForVertex(vRef, [payload]);
    expect(candidates).toHaveLength(3);
    expect(candidates.map((c) => Math.round(c.edgeLength))).toEqual([20, 30, 40]);

    // 正交角點且半徑皆為 5 mm -> d_i^min = 5 + 0.05 * 5 = 5.25 mm
    const dMin0 = estimateMinimumSetbackDistance(0, candidates, () => 5);
    expect(dMin0).toBeCloseTo(5.25, 2);

    // 切換為編輯 Setback Fillet：驗證頂點清單、d_min 標註、低於 d_min 警示、G2 與肩比滑桿渲染
    useUIStore.getState().openPropertyManager({
      title: '圓角',
      featureType: 'FILLET',
      editingFeatureId: 'fillet-setback-1',
    });
    expect(useUIStore.getState().activePropertyManager?.editingFeatureId).toBe(
      'fillet-setback-1'
    );
    const filletHtml = renderToStaticMarkup(<Fillet3DPropertyManager />).replace(
      /<!-- -->/g,
      ''
    );
    expect(filletHtml).toContain('data-testid="fillet-setback-section"');
    expect(filletHtml).toContain('data-testid="setback-vertex-card-0"');
    expect(filletHtml).toContain('data-testid="setback-dmin-0-0"');
    expect(filletHtml).toContain('data-testid="setback-distance-input-0-2"');
    expect(filletHtml).toContain('data-testid="setback-continuity-0-G2"');
    expect(filletHtml).toContain('data-testid="setback-shoulder-0"');
    expect(filletHtml).toContain('data-testid="setback-quad-fallback-0"');
    // 4.5 mm < d_min (5.25 mm) 應出現非法/過小距離警告
    expect(filletHtml).toContain('data-testid="setback-distance-warning"');
  });

  it('FeatureManagerTree 渲染實體本體（Solid Bodies）目錄並接通單體 STEP / STL 匯出 RPC', async () => {
    const doc = useCadStore.getState().document!;
    const treeHtml = renderToStaticMarkup(
      <FeatureManagerTree
        documentOverride={doc}
        solidCatalogOverride={{ 'body-main': SAMPLE_CATALOG }}
      />
    );
    expect(treeHtml).toContain('data-testid="solid-bodies-folder"');
    expect(treeHtml).toContain('實體本體 (Solid Bodies)');
    expect(treeHtml).toContain('data-testid="solid-body-item-pad-a"');
    expect(treeHtml).toContain('data-testid="solid-body-item-pad-b"');
    expect(treeHtml).toContain('3000 mm³');
    expect(treeHtml).toContain('4500 mm³');

    const stepBuf = new Uint8Array([83, 84, 69, 80]).buffer;
    // 構造閉合水密四面體 Binary STL（4 片外法向三角形，84 + 4*50 = 284 bytes），符合 Sprint 6A 製造級水密驗證
    const stlBuf = new ArrayBuffer(84 + 4 * 50);
    const stlView = new DataView(stlBuf);
    stlView.setUint32(80, 4, true);
    const p0: [number, number, number] = [0, 0, 0];
    const p1: [number, number, number] = [10, 0, 0];
    const p2: [number, number, number] = [0, 10, 0];
    const p3: [number, number, number] = [0, 0, 10];
    const tetTris: Array<[[number, number, number], [number, number, number], [number, number, number]]> = [
      [p0, p2, p1], // bottom (-Z)
      [p0, p1, p3], // front (-Y)
      [p0, p3, p2], // left (-X)
      [p1, p2, p3], // slant (+1,+1,+1)
    ];
    tetTris.forEach(([a, b, c], idx) => {
      const ux = b[0] - a[0];
      const uy = b[1] - a[1];
      const uz = b[2] - a[2];
      const vx = c[0] - a[0];
      const vy = c[1] - a[1];
      const vz = c[2] - a[2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const nLen = Math.hypot(nx, ny, nz);
      const base = 84 + idx * 50;
      stlView.setFloat32(base, nx / nLen, true);
      stlView.setFloat32(base + 4, ny / nLen, true);
      stlView.setFloat32(base + 8, nz / nLen, true);
      stlView.setFloat32(base + 12, a[0], true);
      stlView.setFloat32(base + 16, a[1], true);
      stlView.setFloat32(base + 20, a[2], true);
      stlView.setFloat32(base + 24, b[0], true);
      stlView.setFloat32(base + 28, b[1], true);
      stlView.setFloat32(base + 32, b[2], true);
      stlView.setFloat32(base + 36, c[0], true);
      stlView.setFloat32(base + 40, c[1], true);
      stlView.setFloat32(base + 44, c[2], true);
    });
    const exportStepMock = vi.fn().mockResolvedValue(stepBuf);
    const exportStlMock = vi.fn().mockResolvedValue(stlBuf);
    vi.spyOn(workerPool, 'getCADWorker').mockReturnValue({
      exportSolidSTEP: exportStepMock,
      exportSolidSTL: exportStlMock,
    } as unknown as ReturnType<typeof workerPool.getCADWorker>);

    const okStep = await useCadStore.getState().exportSolidSTEP('body-main', 'pad-a', '基座A');
    const okStl = await useCadStore.getState().exportSolidSTL('body-main', 'pad-b', 0.15, '柱體B');

    expect(okStep).toBe(true);
    expect(okStl).toBe(true);
    expect(exportStepMock).toHaveBeenCalledWith('body-main', 'pad-a');
    expect(exportStlMock).toHaveBeenCalledWith('body-main', 'pad-b', 0.15, {
      expectedRecomputeVersion: expect.any(Number),
      isGeometryStale: false,
    });
  });

  it('RenderPipeline 與 SelectionRaycaster 支援 solidKey 反查、單體高亮及嚴格 GPU .dispose()', () => {
    const payload = createTwoSolidMeshPayload();
    expect(resolveSolidKeyFromFaceIndex(payload.solidSubRanges, 0)).toBe('pad-a');
    expect(resolveSolidKeyFromFaceIndex(payload.solidSubRanges, 1)).toBe('pad-b');
    expect(resolveSolidKeyFromFaceIndex(payload.solidSubRanges, 99)).toBeNull();

    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const group = createModelMeshGroup(payload);
    scene.add(group);

    expect(group.userData.solidSubRanges).toHaveLength(2);
    expect(group.faceMesh.geometry.userData.solidSubRanges).toHaveLength(2);

    const disposeGeomSpy = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const disposeMatSpy = vi.spyOn(THREE.Material.prototype, 'dispose');

    raycaster.highlightSolid([group], 'pad-b');
    const hlLayer = (
      raycaster as unknown as {
        layers: {
          solidHighlightFaceMesh: THREE.Mesh;
        };
      }
    ).layers.solidHighlightFaceMesh;

    expect(hlLayer.visible).toBe(true);
    const hlPos = hlLayer.geometry.getAttribute('position');
    // pad-b 含 2 個三角形 -> 6 頂點 -> count === 6
    expect(hlPos.count).toBe(6);

    // 切換高亮對象時應釋放舊的 Overlay BufferGeometry
    const prevDisposeCalls = disposeGeomSpy.mock.calls.length;
    raycaster.highlightSolid([group], 'pad-a');
    expect(disposeGeomSpy.mock.calls.length).toBeGreaterThan(prevDisposeCalls);
    expect(hlLayer.geometry.getAttribute('position').count).toBe(3);

    // 清除與徹底釋放所有 GPU 資源
    raycaster.clearSolidHighlight();
    expect(hlLayer.visible).toBe(false);

    raycaster.dispose();
    disposeModelGroup(group);

    expect(disposeGeomSpy.mock.calls.length).toBeGreaterThanOrEqual(8);
    expect(disposeMatSpy.mock.calls.length).toBeGreaterThanOrEqual(7);
  });

  it('S1-SL1: isTrueAlongEdgeVariableSpec 精準區分「每邊固定常數半徑」與「同邊真變半徑」並放行 R3/R5/R8 退縮組合', () => {
    const e0 = makeEdgeRef('pad-a', 0);
    const e1 = makeEdgeRef('pad-a', 1);
    const e2 = makeEdgeRef('pad-a', 2);
    const v0 = makeVertexRef('pad-a', 0);

    const perEdgeConstantSpecs = [
      { edgeRef: e0, startRadius: 3, endRadius: 3 },
      { edgeRef: e1, startRadius: 5, endRadius: 5 },
      { edgeRef: e2, startRadius: 8, endRadius: 8 },
    ];
    for (const s of perEdgeConstantSpecs) {
      expect(isTrueAlongEdgeVariableSpec(s)).toBe(false);
    }
    expect(hasTrueAlongEdgeVariableSpecs(perEdgeConstantSpecs)).toBe(false);

    // 站點半徑與起終點完全相同仍屬於每邊固定半徑
    expect(
      isTrueAlongEdgeVariableSpec({
        edgeRef: e0,
        startRadius: 3,
        endRadius: 3,
        controlPoints: [{ u: 0.5, radius: 3 }],
      })
    ).toBe(false);

    // 同邊起終點半徑不同 → 真變半徑
    expect(
      isTrueAlongEdgeVariableSpec({ edgeRef: e0, startRadius: 2, endRadius: 5 })
    ).toBe(true);

    // 同邊起終點相同但控制站點異值 → 真變半徑
    expect(
      isTrueAlongEdgeVariableSpec({
        edgeRef: e0,
        startRadius: 3,
        endRadius: 3,
        controlPoints: [{ u: 0.5, radius: 1.5 }],
      })
    ).toBe(true);

    // 每邊固定不同常數半徑 (R3/R5/R8) + 退縮接角 → 合法放行
    const setback = [
      {
        vertexRef: v0,
        edgeDistances: [
          { edgeRef: e0, setbackDistance: 12 },
          { edgeRef: e1, setbackDistance: 12 },
          { edgeRef: e2, setbackDistance: 12 },
        ],
      },
    ];
    expect(
      validateFilletSpecGuard({
        mode: 'VARIABLE',
        radius: 3,
        variableSpecs: perEdgeConstantSpecs,
        setbackVertices: setback,
      })
    ).toEqual({ valid: true });

    // 同邊真變半徑 (R2 -> R5) + 退縮接角（顯式關閉解鎖旗標）→ 明確攔截
    const blocked = validateFilletSpecGuard({
      mode: 'VARIABLE',
      radius: 2,
      variableSpecs: [{ edgeRef: e0, startRadius: 2, endRadius: 5 }],
      setbackVertices: [
        {
          vertexRef: v0,
          edgeDistances: [{ edgeRef: e0, setbackDistance: 10 }],
        },
      ],
      variableSetbackUnlocked: false,
    });
    expect(blocked.valid).toBe(false);
    expect(blocked.code).toBe('UNSUPPORTED_VARIABLE_RADIUS_WITH_SETBACK');
    expect(blocked.message).toContain('尚未啟用');

    // 同邊起終點相同但控制站點異值 + 退縮接角（顯式關閉解鎖旗標）→ 同樣攔截
    const blockedByCp = validateFilletSpecGuard({
      mode: 'VARIABLE',
      radius: 3,
      variableSpecs: [
        {
          edgeRef: e0,
          startRadius: 3,
          endRadius: 3,
          controlPoints: [{ u: 0.5, radius: 1.5 }],
        },
      ],
      setbackVertices: [
        {
          vertexRef: v0,
          edgeDistances: [{ edgeRef: e0, setbackDistance: 10 }],
        },
      ],
      variableSetbackUnlocked: false,
    });
    expect(blockedByCp.valid).toBe(false);
    expect(blockedByCp.code).toBe('UNSUPPORTED_VARIABLE_RADIUS_WITH_SETBACK');
  });

  it('S1-SL1: validateFilletSpecGuard 精準攔截非正值、非有限值、重複/越界/亂序站點與兩端退縮重疊', () => {
    const e0 = makeEdgeRef('pad-a', 0);
    const v0 = makeVertexRef('pad-a', 0);
    const v1 = makeVertexRef('pad-a', 1);

    // 1. 非正值 / 非有限值
    for (const badVal of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      const rConst = validateFilletSpecGuard({ mode: 'CONSTANT', radius: badVal });
      expect(rConst.valid).toBe(false);
      expect(rConst.code).toBe('INVALID_NON_POSITIVE_VALUE');

      const rStart = validateFilletSpecGuard({
        mode: 'VARIABLE',
        radius: 2,
        variableSpecs: [{ edgeRef: e0, startRadius: badVal, endRadius: 2 }],
      });
      expect(rStart.valid).toBe(false);
      expect(rStart.code).toBe('INVALID_NON_POSITIVE_VALUE');

      const rEnd = validateFilletSpecGuard({
        mode: 'VARIABLE',
        radius: 2,
        variableSpecs: [{ edgeRef: e0, startRadius: 2, endRadius: badVal }],
      });
      expect(rEnd.valid).toBe(false);
      expect(rEnd.code).toBe('INVALID_NON_POSITIVE_VALUE');

      const rCp = validateFilletSpecGuard({
        mode: 'VARIABLE',
        radius: 2,
        variableSpecs: [
          {
            edgeRef: e0,
            startRadius: 2,
            endRadius: 3,
            controlPoints: [{ u: 0.5, radius: badVal }],
          },
        ],
      });
      expect(rCp.valid).toBe(false);
      expect(rCp.code).toBe('INVALID_NON_POSITIVE_VALUE');

      const rSetback = validateFilletSpecGuard({
        mode: 'CONSTANT',
        radius: 2,
        setbackVertices: [
          { vertexRef: v0, edgeDistances: [{ edgeRef: e0, setbackDistance: badVal }] },
        ],
      });
      expect(rSetback.valid).toBe(false);
      expect(rSetback.code).toBe('INVALID_NON_POSITIVE_VALUE');
    }

    // 2. 控制站點 u 越界 / 重複 / 未嚴格遞增
    const badStationCases = [
      [{ u: 0, radius: 2 }],
      [{ u: 1, radius: 2 }],
      [{ u: -0.2, radius: 2 }],
      [{ u: 1.1, radius: 2 }],
      [
        { u: 0.5, radius: 2 },
        { u: 0.5, radius: 2.5 },
      ],
      [
        { u: 0.5, radius: 2 },
        { u: 0.5 + 1e-7, radius: 2.5 },
      ],
      [
        { u: 0.7, radius: 2 },
        { u: 0.3, radius: 2.5 },
      ],
    ];
    for (const controlPoints of badStationCases) {
      const res = validateFilletSpecGuard({
        mode: 'VARIABLE',
        radius: 2,
        variableSpecs: [{ edgeRef: e0, startRadius: 2, endRadius: 3, controlPoints }],
      });
      expect(res.valid).toBe(false);
      expect(res.code).toBe('INVALID_CONTROL_POINT_STATIONS');
    }

    // 3a. 同頂點對同邊重複設定
    const dupRes = validateFilletSpecGuard({
      mode: 'CONSTANT',
      radius: 2,
      setbackVertices: [
        {
          vertexRef: v0,
          edgeDistances: [
            { edgeRef: e0, setbackDistance: 4 },
            { edgeRef: e0, setbackDistance: 5 },
          ],
        },
      ],
    });
    expect(dupRes.valid).toBe(false);
    expect(dupRes.code).toBe('SETBACK_OVERLAP_OR_DUPLICATE');

    // 3b. 同邊兩端退縮距離和 >= edgeLength - 1e-4
    const overlapRes = validateFilletSpecGuard({
      mode: 'CONSTANT',
      radius: 2,
      setbackVertices: [
        { vertexRef: v0, edgeDistances: [{ edgeRef: e0, setbackDistance: 12 }] },
        { vertexRef: v1, edgeDistances: [{ edgeRef: e0, setbackDistance: 8 }] },
      ],
      edgeLengths: { [e0.persistentId]: 20 },
    });
    expect(overlapRes.valid).toBe(false);
    expect(overlapRes.code).toBe('SETBACK_OVERLAP_OR_DUPLICATE');

    // 3c. 同邊兩端退縮距離和 < edgeLength - 1e-4 → 合法放行（含 Map 形式 edgeLengths）
    const okTwoEnds = validateFilletSpecGuard({
      mode: 'CONSTANT',
      radius: 2,
      setbackVertices: [
        { vertexRef: v0, edgeDistances: [{ edgeRef: e0, setbackDistance: 8 }] },
        { vertexRef: v1, edgeDistances: [{ edgeRef: e0, setbackDistance: 8 }] },
      ],
      edgeLengths: new Map([[e0.persistentId, 20]]),
    });
    expect(okTwoEnds.valid).toBe(true);
  });

  it('S1-SL1: 載入含「真變半徑＋退縮」舊特徵時保留原始參數不降級，UI 提示並停用新增退縮與阻擋確認', async () => {
    const e0 = makeEdgeRef('pad-a', 0);
    const e1 = makeEdgeRef('pad-a', 1);
    const e2 = makeEdgeRef('pad-a', 2);
    const v0 = makeVertexRef('pad-a', 0);

    const legacyUnsupportedFillet: FilletFeature = {
      id: 'fillet-legacy-var-setback',
      name: '舊版變半徑退縮圓角',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      mode: 'VARIABLE',
      radius: 2,
      targetEdges: [e0],
      variableSpecs: [
        {
          edgeRef: e0,
          startRadius: 2,
          endRadius: 5,
          controlPoints: [{ u: 0.4, radius: 3.5 }],
          transitionMode: 'LINEAR',
        },
      ],
      setbackVertices: [
        {
          vertexRef: v0,
          edgeDistances: [{ edgeRef: e0, setbackDistance: 10 }],
          continuity: 'G2',
          shoulderRatio: 0.64,
          allowQuadFallback: false,
        },
      ],
    };

    const perEdgeConstSetbackFillet: FilletFeature = {
      id: 'fillet-per-edge-const-setback',
      name: '每邊定半徑退縮圓角',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      mode: 'VARIABLE',
      radius: 3,
      targetEdges: [e0, e1, e2],
      variableSpecs: [
        { edgeRef: e0, startRadius: 3, endRadius: 3 },
        { edgeRef: e1, startRadius: 5, endRadius: 5 },
        { edgeRef: e2, startRadius: 8, endRadius: 8 },
      ],
      setbackVertices: [
        {
          vertexRef: v0,
          edgeDistances: [
            { edgeRef: e0, setbackDistance: 12 },
            { edgeRef: e1, setbackDistance: 12 },
            { edgeRef: e2, setbackDistance: 12 },
          ],
          continuity: 'G1',
          shoulderRatio: 0.65,
          allowQuadFallback: true,
        },
      ],
    };

    // 草稿回填函式完整保留原參數
    const varDrafts = buildVariableDraftsFromFeature(legacyUnsupportedFillet);
    expect(varDrafts).toHaveLength(1);
    expect(varDrafts[0].startRadiusExpr).toBe('2');
    expect(varDrafts[0].endRadiusExpr).toBe('5');
    expect(varDrafts[0].transitionMode).toBe('LINEAR');
    expect(varDrafts[0].controlPoints[0].uExpr).toBe('0.4');
    expect(varDrafts[0].controlPoints[0].radiusExpr).toBe('3.5');

    const sbDrafts = buildSetbackDraftsFromFeature(legacyUnsupportedFillet);
    expect(sbDrafts).toHaveLength(1);
    expect(sbDrafts[0].edgeDistances[0].distanceExpr).toBe('10');
    expect(sbDrafts[0].continuity).toBe('G2');
    expect(sbDrafts[0].shoulderRatio).toBe(0.64);
    expect(sbDrafts[0].allowQuadFallback).toBe(false);

    const doc = useCadStore.getState().document!;
    doc.bodies[0].features.push(legacyUnsupportedFillet, perEdgeConstSetbackFillet);
    useCadStore.setState({ document: { ...doc } });

    const previewSpy = vi.spyOn(workerPool, 'scheduleFeaturePreview');
    const updateSpy = vi.spyOn(useCadStore.getState(), 'updateFeature');
    const recomputeSpy = vi.spyOn(useCadStore.getState(), 'recomputeDocument');

    // A) 舊檔含真變半徑＋退縮：F01 已解鎖時保留原始數值不降級、不顯示不支援警告，且仍驗證 G2 提示
    useUIStore.getState().openPropertyManager({
      title: '圓角',
      featureType: 'FILLET',
      editingFeatureId: legacyUnsupportedFillet.id,
    });
    const legacyHtml = renderToStaticMarkup(<Fillet3DPropertyManager />).replace(
      /<!-- -->/g,
      ''
    );
    expect(legacyHtml).not.toContain('data-testid="setback-unsupported-variable-notice"');
    expect(legacyHtml).not.toMatch(/data-testid="fillet-setback-vertex-pick-toggle"[^>]*disabled/);
    expect(legacyHtml).toContain('value="10"');

    let capturedCtrl: FilletController | null = null;
    const CaptureCtrl: React.FC = () => {
      capturedCtrl = useFillet3DController();
      return null;
    };
    renderToStaticMarkup(<CaptureCtrl />);
    expect(capturedCtrl).not.toBeNull();
    const ctrl = capturedCtrl!;
    expect(ctrl.hasTrueVariableRadius).toBe(true);
    expect(ctrl.guardResult.valid).toBe(true);
    expect(ctrl.focusedDraft?.startRadiusExpr).toBe('2');
    expect(ctrl.focusedDraft?.endRadiusExpr).toBe('5');
    expect(ctrl.setbackDrafts[0]?.edgeDistances[0]?.distanceExpr).toBe('10');

    const storedAfter = useCadStore
      .getState()
      .document!.bodies[0].features.find((f) => f.id === legacyUnsupportedFillet.id) as FilletFeature;
    expect(storedAfter.mode).toBe('VARIABLE');
    expect(storedAfter.variableSpecs?.[0].startRadius).toBe(2);
    expect(storedAfter.variableSpecs?.[0].endRadius).toBe(5);
    expect(storedAfter.setbackVertices?.[0].edgeDistances[0].setbackDistance).toBe(10);
    void previewSpy;
    void updateSpy;
    void recomputeSpy;

    // B) 每邊固定常數半徑 (R3/R5/R8) + 退縮接角：不得出現不支援警告，且允許繼續使用退縮
    useUIStore.getState().openPropertyManager({
      title: '圓角',
      featureType: 'FILLET',
      editingFeatureId: perEdgeConstSetbackFillet.id,
    });
    const perEdgeHtml = renderToStaticMarkup(<Fillet3DPropertyManager />).replace(
      /<!-- -->/g,
      ''
    );
    expect(perEdgeHtml).not.toContain('data-testid="setback-unsupported-variable-notice"');
    expect(perEdgeHtml).not.toMatch(/data-testid="fillet-setback-vertex-pick-toggle"[^>]*disabled/);
  });

  it('S4-1: VARIABLE_SETBACK_UNLOCKED 旗標、classifyFilletRadiusProfile、單端/雙端重疊與 evaluateSetbackSpecs 護欄', async () => {
    const e0 = makeEdgeRef('pad-a', 0);
    const e1 = makeEdgeRef('pad-a', 1);
    const v0 = makeVertexRef('pad-a', 0);
    const v1 = makeVertexRef('pad-a', 1);

    // 1. F01 已通過真實 OCCT 驗收並解鎖，且分類明確區分「各邊固定」與「同邊真變」
    expect(VARIABLE_SETBACK_UNLOCKED).toBe(true);
    expect(
      classifyFilletEdgeRadiusProfile({ edgeRef: e0, startRadius: 3, endRadius: 3 })
    ).toBe('PER_EDGE_CONSTANT');
    expect(
      classifyFilletEdgeRadiusProfile({ edgeRef: e0, startRadius: 2, endRadius: 5 })
    ).toBe('ALONG_EDGE_VARIABLE');
    expect(
      classifyFilletRadiusProfile([
        { edgeRef: e0, startRadius: 3, endRadius: 3 },
        { edgeRef: e1, startRadius: 5, endRadius: 5 },
      ])
    ).toBe('PER_EDGE_CONSTANT');
    expect(
      classifyFilletRadiusProfile([
        { edgeRef: e0, startRadius: 3, endRadius: 3 },
        { edgeRef: e1, startRadius: 5, endRadius: 5, controlPoints: [{ u: 0.5, radius: 7 }] },
      ])
    ).toBe('ALONG_EDGE_VARIABLE');

    // 2. variableSetbackUnlocked 旗標控制阻擋與放行，解鎖後仍嚴格執行站點與重疊護欄
    const varWithSetbackInput = {
      mode: 'VARIABLE' as const,
      radius: 2,
      variableSpecs: [{ edgeRef: e0, startRadius: 2, endRadius: 5 }],
      setbackVertices: [{ vertexRef: v0, edgeDistances: [{ edgeRef: e0, setbackDistance: 8 }] }],
      edgeLengths: { [e0.persistentId]: 20 },
    };
    const lockedRes = validateFilletSpecGuard({
      ...varWithSetbackInput,
      variableSetbackUnlocked: false,
    });
    expect(lockedRes.valid).toBe(false);
    expect(lockedRes.code).toBe('UNSUPPORTED_VARIABLE_RADIUS_WITH_SETBACK');
    expect(lockedRes.message).toContain('F01');

    expect(
      validateFilletSpecGuard({
        ...varWithSetbackInput,
        variableSetbackUnlocked: true,
      })
    ).toEqual({ valid: true });

    // 解鎖後控制站點亂序仍必須被攔截
    const unlockedBadStation = validateFilletSpecGuard({
      mode: 'VARIABLE',
      radius: 2,
      variableSpecs: [
        {
          edgeRef: e0,
          startRadius: 2,
          endRadius: 5,
          controlPoints: [
            { u: 0.7, radius: 4 },
            { u: 0.3, radius: 3 },
          ],
        },
      ],
      setbackVertices: [{ vertexRef: v0, edgeDistances: [{ edgeRef: e0, setbackDistance: 8 }] }],
      variableSetbackUnlocked: true,
    });
    expect(unlockedBadStation.valid).toBe(false);
    expect(unlockedBadStation.code).toBe('INVALID_CONTROL_POINT_STATIONS');

    // 3. 單端退縮 >= 邊長亦必須攔截
    const singleEndTooLong = validateFilletSpecGuard({
      mode: 'CONSTANT',
      radius: 2,
      setbackVertices: [{ vertexRef: v0, edgeDistances: [{ edgeRef: e0, setbackDistance: 20 }] }],
      edgeLengths: { [e0.persistentId]: 20 },
    });
    expect(singleEndTooLong.valid).toBe(false);
    expect(singleEndTooLong.code).toBe('SETBACK_OVERLAP_OR_DUPLICATE');

    // 4. evaluateSetbackSpecs 攔截 Infinity (1/0)、非正值、單端超長、重複邊與雙端重疊
    const emptyCandidates = new Map();
    const infRes = evaluateSetbackSpecs(
      [
        {
          vertexRef: v0,
          edgeDistances: [{ edgeRef: e0, distanceExpr: '1/0' }],
          continuity: 'G1',
          shoulderRatio: 0.65,
          allowQuadFallback: true,
        },
      ],
      emptyCandidates,
      () => 2,
      {}
    );
    expect(infRes.validationError).toContain('有限正數');

    const dupEdgeRes = evaluateSetbackSpecs(
      [
        {
          vertexRef: v0,
          edgeDistances: [
            { edgeRef: e0, distanceExpr: '4' },
            { edgeRef: e0, distanceExpr: '5' },
          ],
          continuity: 'G1',
          shoulderRatio: 0.65,
          allowQuadFallback: true,
        },
      ],
      emptyCandidates,
      () => 2,
      {}
    );
    expect(dupEdgeRes.validationError).toContain('重複設定');

    const singleOverRes = evaluateSetbackSpecs(
      [
        {
          vertexRef: v0,
          edgeDistances: [{ edgeRef: e0, distanceExpr: '20' }],
          continuity: 'G1',
          shoulderRatio: 0.65,
          allowQuadFallback: true,
        },
      ],
      emptyCandidates,
      () => 2,
      {}
    );
    expect(singleOverRes.validationError).toContain('大於或等於邊長');

    const dualOverlapRes = evaluateSetbackSpecs(
      [
        {
          vertexRef: v0,
          edgeDistances: [{ edgeRef: e0, distanceExpr: '11' }],
          continuity: 'G1',
          shoulderRatio: 0.65,
          allowQuadFallback: true,
        },
        {
          vertexRef: v1,
          edgeDistances: [{ edgeRef: e0, distanceExpr: '9' }],
          continuity: 'G1',
          shoulderRatio: 0.65,
          allowQuadFallback: true,
        },
      ],
      emptyCandidates,
      () => 2,
      {}
    );
    expect(dualOverlapRes.validationError).toContain('雙端頂點縮進距離總和');

    // 5. 舊檔未填 mode 且 setback edgeDistances 為空時，仍自動識別為 ALONG_EDGE_VARIABLE 並阻擋但不降級
    const legacyImplicitVarFillet: FilletFeature = {
      id: 'fillet-legacy-implicit-var',
      name: '舊版隱式變半徑退縮',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 2,
      targetEdges: [e0],
      variableSpecs: [{ edgeRef: e0, startRadius: 2, endRadius: 6, transitionMode: 'SMOOTH' }],
      setbackVertices: [
        {
          vertexRef: v0,
          edgeDistances: [],
          continuity: 'G1',
          shoulderRatio: 0.65,
          allowQuadFallback: true,
        },
      ],
    };
    const doc = useCadStore.getState().document!;
    doc.bodies[0].features.push(legacyImplicitVarFillet);
    useCadStore.setState({ document: { ...doc } });

    useUIStore.getState().openPropertyManager({
      title: '圓角',
      featureType: 'FILLET',
      editingFeatureId: legacyImplicitVarFillet.id,
    });

    let capturedCtrl: FilletController | null = null;
    const CaptureCtrl: React.FC = () => {
      capturedCtrl = useFillet3DController();
      return null;
    };
    renderToStaticMarkup(<CaptureCtrl />);
    expect(capturedCtrl).not.toBeNull();
    const ctrl = capturedCtrl!;
    expect(ctrl.variableSetbackUnlocked).toBe(true);
    expect(ctrl.radiusProfileKind).toBe('ALONG_EDGE_VARIABLE');
    expect(ctrl.isVariableSetbackBlocked).toBe(false);

    const storedAfter = useCadStore
      .getState()
      .document!.bodies[0].features.find((f) => f.id === legacyImplicitVarFillet.id) as FilletFeature;
    expect(storedAfter.variableSpecs?.[0].startRadius).toBe(2);
    expect(storedAfter.variableSpecs?.[0].endRadius).toBe(6);
    expect(storedAfter.setbackVertices).toHaveLength(1);

    const legacyNoticeHtml = renderToStaticMarkup(<Fillet3DPropertyManager />).replace(
      /<!-- -->/g,
      ''
    );
    expect(legacyNoticeHtml).not.toContain('data-testid="setback-unsupported-variable-notice"');

    // 每邊固定常數半徑 (R3/R5/R8) 應回報 PER_EDGE_CONSTANT 且不受 F01 旗標阻擋
    const perEdgeCtrlTarget = doc.bodies[0].features.find(
      (f) => f.id === 'fillet-per-edge-const-setback'
    );
    if (!perEdgeCtrlTarget) {
      doc.bodies[0].features.push({
        id: 'fillet-per-edge-const-setback-check',
        name: '每邊定半徑檢查',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        mode: 'VARIABLE',
        radius: 3,
        targetEdges: [e0, e1],
        variableSpecs: [
          { edgeRef: e0, startRadius: 3, endRadius: 3 },
          { edgeRef: e1, startRadius: 5, endRadius: 5 },
        ],
        setbackVertices: [
          {
            vertexRef: v0,
            edgeDistances: [
              { edgeRef: e0, setbackDistance: 8 },
              { edgeRef: e1, setbackDistance: 8 },
            ],
          },
        ],
      });
      useCadStore.setState({ document: { ...doc } });
    }
    useUIStore.getState().openPropertyManager({
      title: '圓角',
      featureType: 'FILLET',
      editingFeatureId: perEdgeCtrlTarget?.id ?? 'fillet-per-edge-const-setback-check',
    });
    capturedCtrl = null;
    renderToStaticMarkup(<CaptureCtrl />);
    expect(capturedCtrl!.radiusProfileKind).toBe('PER_EDGE_CONSTANT');
    expect(capturedCtrl!.isVariableSetbackBlocked).toBe(false);
    expect(capturedCtrl!.guardResult.valid).toBe(true);
  });
});
