/**
 * Task 3.87 純前端 UI 與 Three.js 視埠單元測試：
 * 1. CommandManager / SurfaceRibbon / PropertyManager 對 SPIRAL、PROJECTED_CURVE 與 Scribe 刻劃線入口整合
 * 2. SpiralPropertyManager 三定律切換與參數回填
 * 3. ProjectedCurvePropertyManager 四投影模式動態欄位與參數回填
 * 4. SweepPropertyManager 擴充 SPIRAL / PROJECTED_CURVE 路徑、曲面法向跟隨 (AUXILIARY_SPINE) 與 FeatureManagerTree 曲線節點
 * 5. RenderPipeline + SelectionRaycaster 對 bodyKind === 'CURVE' 線框渲染、FACE 模式懸停/拾取與 GPU .dispose() 驗證
 *
 * File: FreeWebCad/src/ui/__tests__/spiralAndProjectedCurveUi.test.tsx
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

import { CommandManager } from '../CommandManager/CommandManager';
import { SurfaceRibbon } from '../CommandManager/SurfaceRibbon';
import { PropertyManager } from '../LeftPanel/PropertyManager';
import { SpiralPropertyManager } from '../LeftPanel/SpiralPropertyManager';
import { ProjectedCurvePropertyManager } from '../LeftPanel/ProjectedCurvePropertyManager';
import { SweepPropertyManager } from '../LeftPanel/SweepPropertyManager';
import { EmbossWrapPropertyManager } from '../LeftPanel/EmbossWrapPropertyManager';
import { FeatureManagerTree } from '../LeftPanel/FeatureManagerTree';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import {
  applyViewportStyleToGroup,
  createModelMeshGroup,
  disposeModelGroup,
} from '../../viewport/RenderPipeline';
import { SelectionRaycaster } from '../../viewport/SelectionRaycaster';
import type { DocumentTree } from '../../types/document';
import type {
  DatumPointFeature,
  ProjectedCurveFeature,
  SketchFeature,
  SpiralCurveFeature,
  SweepFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

const MOCK_FACE_FP = {
  surfaceType: 'CYLINDER' as const,
  areaOrLength: 1200,
  centroid: { x: 0, y: 0, z: 10 },
  normalOrDirection: { x: 0, y: 0, z: 1 },
  adjacentSubShapeHashes: [],
};

const TARGET_FACE_REF: TopoSubShapeRef = {
  persistentId: 'pad-base:Face:3',
  sourceFeatureId: 'pad-base',
  subType: 'FACE',
  localIndex: 3,
  fingerprint: MOCK_FACE_FP,
};

function createCurveTestDoc(): DocumentTree {
  const dpDefault = getDefaultDatumPlanes();
  const dpApex: DatumPointFeature = {
    id: 'dp-apex-1',
    name: '錐頂基準點1',
    type: 'DATUM_POINT',
    isVisible: true,
    isSuppressed: false,
    mode: 'COORDINATES',
    position: { x: 0, y: 60, z: 80 },
  };
  const skProfile: SketchFeature = {
    id: 'sk-prof',
    name: '截面草圖',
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
        radius: 2,
      },
    },
    constraints: {},
  };
  const skSecondary: SketchFeature = {
    id: 'sk-sec',
    name: '第二草圖',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entities: {},
    constraints: {},
  };
  const spArch: SpiralCurveFeature = {
    id: 'spiral-arch',
    name: 'Spiral-Arch',
    type: 'SPIRAL',
    isVisible: true,
    isSuppressed: false,
    lawType: 'ARCHIMEDEAN',
    basePlaneOrFaceRef: 'plane-top',
    centerOffset: { u: 2, v: -3 },
    startRadius: 12,
    pitch: 6,
    revolutions: 2.5,
    startAngleDeg: 15,
    direction: 'OUTWARD',
    handedness: 'CCW',
  };
  const spLog: SpiralCurveFeature = {
    id: 'spiral-log',
    name: 'Spiral-Log',
    type: 'SPIRAL',
    isVisible: true,
    isSuppressed: false,
    lawType: 'LOGARITHMIC',
    basePlaneOrFaceRef: 'plane-front',
    startRadius: 8,
    pitch: 0,
    growthRate: 0.22,
    revolutions: 2,
    startAngleDeg: 0,
    direction: 'OUTWARD',
    handedness: 'CW',
  };
  const spInv: SpiralCurveFeature = {
    id: 'spiral-inv',
    name: 'Spiral-Involute',
    type: 'SPIRAL',
    isVisible: true,
    isSuppressed: false,
    lawType: 'INVOLUTE',
    basePlaneOrFaceRef: 'plane-top',
    startRadius: 15,
    pitch: 0,
    revolutions: 1.5,
    startAngleDeg: 0,
    direction: 'OUTWARD',
    handedness: 'CCW',
  };
  const projA: ProjectedCurveFeature = {
    id: 'proj-a',
    name: 'Proj-Parallel',
    type: 'PROJECTED_CURVE',
    isVisible: true,
    isSuppressed: false,
    mode: 'SKETCH_ON_FACE',
    sourceSketchId: 'sk-prof',
    targetFaces: [TARGET_FACE_REF],
    directionRef: 'plane-front',
    resultFilter: 'FIRST_HIT_ALONG_DIR',
  };
  const projB: ProjectedCurveFeature = {
    id: 'proj-b',
    name: 'Proj-DualSketch',
    type: 'PROJECTED_CURVE',
    isVisible: true,
    isSuppressed: false,
    mode: 'SKETCH_ON_SKETCH',
    sourceSketchId: 'sk-prof',
    secondarySketchId: 'sk-sec',
  };
  const projC: ProjectedCurveFeature = {
    id: 'proj-c',
    name: 'Proj-Normal',
    type: 'PROJECTED_CURVE',
    isVisible: true,
    isSuppressed: false,
    mode: 'NORMAL_TO_FACE',
    sourceCurveFeatureId: 'spiral-arch',
    targetFaces: [TARGET_FACE_REF],
    approximationTolerance: 0.005,
    sampleDensity: 96,
    splitAtDiscontinuity: false,
  };
  const projD: ProjectedCurveFeature = {
    id: 'proj-d',
    name: 'Proj-Conical',
    type: 'PROJECTED_CURVE',
    isVisible: true,
    isSuppressed: false,
    mode: 'CONICAL_TO_FACE',
    sourceSketchId: 'sk-prof',
    targetFaces: [TARGET_FACE_REF],
    apexPointRef: 'dp-apex-1',
  };
  const sweepSpiral: SweepFeature = {
    id: 'sweep-spiral-1',
    name: '蝸線掃掠1',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'ADD',
    profileSketchId: 'sk-prof',
    pathSpiralId: 'spiral-arch',
    orientationMode: 'BINORMAL',
    binormalVector: { x: 0, y: 1, z: 0 },
    transitionMode: 'TRANSFORMED',
    mergeSolids: true,
  };
  const sweepProj: SweepFeature = {
    id: 'sweep-proj-1',
    name: '投影曲線掃掠1',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'ADD',
    profileSketchId: 'sk-prof',
    pathCurveFeatureId: 'proj-c',
    orientationMode: 'AUXILIARY_SPINE',
    transitionMode: 'TRANSFORMED',
    mergeSolids: true,
  };

  return {
    id: 'doc-387',
    name: 'Task387Part',
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-main',
        name: '實體 (Body)',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        features: [
          ...dpDefault,
          dpApex,
          skProfile,
          skSecondary,
          spArch,
          spLog,
          spInv,
          projA,
          projB,
          projC,
          projD,
          sweepSpiral,
          sweepProj,
        ],
        tipFeatureId: 'sweep-proj-1',
      },
    ],
    activeBodyId: 'body-main',
    rollbackIndex: -1,
    variables: {},
  };
}

function createCurvePayload(): TransferableMeshPayload {
  return {
    featureId: 'spiral-arch',
    bodyKind: 'CURVE',
    boundingBox: { min: { x: -20, y: 0, z: -20 }, max: { x: 20, y: 0, z: 20 } },
    facePositions: new Float32Array(0),
    faceNormals: new Float32Array(0),
    faceIndices: new Uint32Array(0),
    faceIdMap: new Uint32Array(0),
    edgePositions: new Float32Array([
      -10, 0, 0, 10, 0, 0,
      10, 0, 0, 20, 0, 5,
    ]),
    edgeIdMap: new Uint32Array([0, 0]),
    vertexPositions: new Float32Array([-10, 0, 0, 20, 0, 5]),
  };
}

describe('Task 3.87 平面蝸線、3D 投影曲線、Scribe 入口與 CURVE 視埠閉環測試', () => {
  beforeEach(() => {
    useCadStore.setState({
      document: createCurveTestDoc(),
      meshPayloads: [createCurvePayload()],
      selectedIds: [],
      selectedSubShapes: [],
      activeFeatureId: null,
      rollbackIndex: -1,
    });
    useUIStore.setState({
      activeRibbonTab: 'FEATURES',
      activePropertyManager: null,
      leftPanelMode: 'FEATURE_MANAGER',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Ribbon 與 PropertyManager 整合平面蝸線、投影曲線與 Scribe 刻劃線入口', () => {
    const cmdHtml = renderToStaticMarkup(<CommandManager />);
    expect(cmdHtml).toContain('平面蝸線');
    expect(cmdHtml).toContain('投影曲線');

    const surfHtml = renderToStaticMarkup(<SurfaceRibbon />);
    expect(surfHtml).toContain('平面蝸線');
    expect(surfHtml).toContain('投影曲線');
    expect(surfHtml).toContain('刻劃線');

    // PropertyManager 路由 SPIRAL
    useUIStore.getState().openPropertyManager({
      title: '平面蝸線',
      featureType: 'SPIRAL',
      editingFeatureId: 'spiral-arch',
    });
    expect(renderToStaticMarkup(<PropertyManager />)).toContain(
      'data-testid="spiral-pm-confirm"'
    );

    // PropertyManager 路由 PROJECTED_CURVE
    useUIStore.getState().openPropertyManager({
      title: '3D 投影曲線',
      featureType: 'PROJECTED_CURVE',
      editingFeatureId: 'proj-a',
    });
    expect(renderToStaticMarkup(<PropertyManager />)).toContain(
      'data-testid="proj-curve-pm-confirm"'
    );

    // Scribe 快捷入口應預先切換 EmbossWrapPropertyManager 至 SCRIBE 蝕刻分面
    useUIStore.getState().openPropertyManager({
      title: '分模線 / 刻劃線 (Scribe)',
      featureType: 'EMBOSS_WRAP',
      data: { wrapMethod: 'SCRIBE' },
    });
    const scribeHtml = renderToStaticMarkup(<EmbossWrapPropertyManager />);
    expect(scribeHtml).toContain('data-testid="wrap-method-SCRIBE"');
    expect(scribeHtml).toContain('wrap-method-SCRIBE" class="px-1.5 py-1.5 rounded text-[11px] font-medium border transition-colors bg-amber-500/25');
    expect(scribeHtml).not.toContain('浮雕深度');
  });

  it('SpiralPropertyManager 三定律欄位動態切換與參數回填正確', () => {
    // 1. ARCHIMEDEAN
    useUIStore.getState().openPropertyManager({
      title: '阿基米德蝸線',
      featureType: 'SPIRAL',
      editingFeatureId: 'spiral-arch',
    });
    const archHtml = renderToStaticMarkup(<SpiralPropertyManager />);
    expect(archHtml).toContain('data-testid="spiral-pitch-input"');
    expect(archHtml).not.toContain('data-testid="spiral-growth-rate-input"');
    expect(archHtml).toContain('value="12"');
    expect(archHtml).toContain('value="6"');

    // 2. LOGARITHMIC
    useUIStore.getState().openPropertyManager({
      title: '對數蝸線',
      featureType: 'SPIRAL',
      editingFeatureId: 'spiral-log',
    });
    const logHtml = renderToStaticMarkup(<SpiralPropertyManager />);
    expect(logHtml).toContain('data-testid="spiral-growth-rate-input"');
    expect(logHtml).not.toContain('data-testid="spiral-pitch-input"');
    expect(logHtml).toContain('value="0.22"');

    // 3. INVOLUTE
    useUIStore.getState().openPropertyManager({
      title: '圓漸開線',
      featureType: 'SPIRAL',
      editingFeatureId: 'spiral-inv',
    });
    const invHtml = renderToStaticMarkup(<SpiralPropertyManager />);
    expect(invHtml).toContain('data-testid="spiral-involute-hint"');
    expect(invHtml).not.toContain('data-testid="spiral-pitch-input"');
    expect(invHtml).not.toContain('data-testid="spiral-growth-rate-input"');
  });

  it('ProjectedCurvePropertyManager 四種投影模式動態欄位與參數回填正確', () => {
    // 模式 A
    useUIStore.getState().openPropertyManager({
      title: '模式 A',
      featureType: 'PROJECTED_CURVE',
      editingFeatureId: 'proj-a',
    });
    const htmlA = renderToStaticMarkup(<ProjectedCurvePropertyManager />);
    expect(htmlA).toContain('data-testid="proj-mode-a-options"');
    expect(htmlA).toContain('data-testid="proj-target-section"');
    expect(htmlA).toContain('Face &lt;3&gt;');

    // 模式 B
    useUIStore.getState().openPropertyManager({
      title: '模式 B',
      featureType: 'PROJECTED_CURVE',
      editingFeatureId: 'proj-b',
    });
    const htmlB = renderToStaticMarkup(<ProjectedCurvePropertyManager />);
    expect(htmlB).toContain('data-testid="proj-sketch-on-sketch-panel"');
    expect(htmlB).not.toContain('data-testid="proj-target-section"');

    // 模式 C
    useUIStore.getState().openPropertyManager({
      title: '模式 C',
      featureType: 'PROJECTED_CURVE',
      editingFeatureId: 'proj-c',
    });
    const htmlC = renderToStaticMarkup(<ProjectedCurvePropertyManager />);
    expect(htmlC).toContain('data-testid="proj-mode-c-options"');
    expect(htmlC).toContain('value="0.005"');
    expect(htmlC).toContain('value="96"');

    // 模式 D
    useUIStore.getState().openPropertyManager({
      title: '模式 D',
      featureType: 'PROJECTED_CURVE',
      editingFeatureId: 'proj-d',
    });
    const htmlD = renderToStaticMarkup(<ProjectedCurvePropertyManager />);
    expect(htmlD).toContain('data-testid="proj-mode-d-options"');
    expect(htmlD).toContain('data-testid="proj-apex-point-select"');
  });

  it('SweepPropertyManager 支援 SPIRAL / PROJECTED_CURVE 路徑與曲面法向跟隨，FeatureManagerTree 正確顯示曲線標記', () => {
    // 1. 編輯平面蝸線掃掠：BINORMAL 鎖定提示
    useUIStore.getState().openPropertyManager({
      title: '編輯掃掠',
      featureType: 'SWEEP',
      editingFeatureId: 'sweep-spiral-1',
    });
    const sweepSpiralHtml = renderToStaticMarkup(<SweepPropertyManager />);
    expect(sweepSpiralHtml).toContain('data-testid="sweep-path-spiral-select"');
    expect(sweepSpiralHtml).toContain('data-testid="sweep-spiral-binormal-hint"');

    // 2. 編輯投影曲線掃掠：AUXILIARY_SPINE 沿曲面法向跟隨核取方塊
    useUIStore.getState().openPropertyManager({
      title: '編輯掃掠',
      featureType: 'SWEEP',
      editingFeatureId: 'sweep-proj-1',
    });
    const sweepProjHtml = renderToStaticMarkup(<SweepPropertyManager />);
    expect(sweepProjHtml).toContain('data-testid="sweep-path-curve-select"');
    expect(sweepProjHtml).toContain('data-testid="sweep-follow-surface-normal"');
    expect(sweepProjHtml).toContain('checked=""');

    // 3. FeatureManagerTree 渲染曲線徽章與名稱
    const treeHtml = renderToStaticMarkup(<FeatureManagerTree />);
    expect(treeHtml).toContain('Spiral-Arch');
    expect(treeHtml).toContain('Proj-Normal');
    expect(treeHtml).toContain('>曲線<');
  });

  it('RenderPipeline 與 SelectionRaycaster 支援 CURVE 線框顯色、FACE 模式拾取與嚴格 GPU .dispose()', () => {
    const payload = createCurvePayload();
    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const group = createModelMeshGroup(payload);
    scene.add(group);

    expect(group.userData.isReferenceCurve).toBe(true);
    expect(group.faceMesh.visible).toBe(false);
    expect(group.edgeLines.material.color.getHex()).toBe(0x14b8a6);

    // 即使切換至 SHADED 純著色模式，參考曲線邊線仍必須保持可見以利拾取
    applyViewportStyleToGroup(group, 'SHADED');
    expect(group.faceMesh.visible).toBe(false);
    expect(group.edgeLines.visible).toBe(true);

    // 在預設 FACE 模式下對著參考曲線 (0, 0, 0) 發射射線 -> 應命中 SPIRAL 邊線並高亮
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 50, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const hit = raycaster.castRay(new THREE.Vector2(0, 0), camera, [group], 'FACE', 600);
    expect(hit).not.toBeNull();
    expect(hit?.target.id).toBe('spiral-arch:Edge:0');
    expect(hit?.target.type).toBe('EDGE');

    const disposeGeomSpy = vi.spyOn(THREE.BufferGeometry.prototype, 'dispose');
    const disposeMatSpy = vi.spyOn(THREE.Material.prototype, 'dispose');
    raycaster.dispose();
    disposeModelGroup(group);

    expect(disposeGeomSpy.mock.calls.length).toBeGreaterThanOrEqual(8);
    expect(disposeMatSpy.mock.calls.length).toBeGreaterThanOrEqual(7);
  });
});
