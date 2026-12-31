/**
 * 平板觸控軸承座 P0 修復驗證測試 (tabletP0Remediation.test.ts)
 *
 * 覆蓋：
 * 1) 擠出／除料預設最新未被消耗草圖 (resolveDefaultSketchId + finishSketch + consumeSketchFeature)
 * 2) 實體面拾取：SketchPlanePickerModal 切 3D 選面維持等待狀態、實體面優先於基準面、
 *    未命中警告提示、組裝 Mate 0/2 → 2/2 連續點面、測量工具平行面間距計算
 * 3) 尺寸回編（關係列可點擊編輯）與倒角／圓角浮動參數條 (預設 5mm / 圓角半徑)
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StateCreator, StoreApi, UseBoundStore } from 'zustand';
import * as THREE from 'three';
import type { ModelMeshGroup } from '../../viewport/RenderPipeline';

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

import { resolveDefaultSketchId } from '../LeftPanel/defaultSketchResolver';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { computeMeasureSummary, useMeasureStore } from '../../store/useMeasureStore';
import {
  executeViewportClickAndBoxSelect,
  getEffectiveSelectionMode,
} from '../../viewport/interaction/viewportPointerUpHandler';
import { ConstraintListItem } from '../LeftPanel/sketchRelations/ConstraintListItem';
import { SketchChamferFilletBar } from '../../viewport/sketchOverlay/SketchChamferFilletBar';
import { getSketchPlaneFromId } from '../../utils/sketchPlaneMath';
import type { FeatureNode, PadFeature, SketchFeature } from '../../types/features';
import type { SketchConstraint } from '../../types/sketch';
import type { Matrix4x4 } from '../../types/math';

const IDENTITY_MATRIX: Matrix4x4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

const IDENTITY_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

const makeSketch = (id: string, name: string, isVisible = true): SketchFeature => ({
  id,
  name,
  type: 'SKETCH',
  isVisible,
  isSuppressed: false,
  plane: getSketchPlaneFromId('plane-top', null),
  supportPlaneId: 'plane-top',
  entities: {},
  constraints: {},
});

const makePad = (id: string, sketchId: string): PadFeature => ({
  id,
  name: id,
  type: 'PAD',
  isVisible: true,
  isSuppressed: false,
  sketchId,
  depth: 10,
  isReversed: false,
  isSymmetric: false,
});

describe('P0-1: 擠出／除料預設最新未被消耗草圖', () => {
  it('殘留選取指向已消耗舊草圖時，仍預設最新未消耗草圖', () => {
    const sk1 = makeSketch('sketch-1', '草圖 1', false);
    const pad1 = makePad('pad-1', 'sketch-1');
    const sk2 = makeSketch('sketch-2', '草圖 2', false);
    const pad2 = makePad('pad-2', 'sketch-2');
    const sk3 = makeSketch('sketch-3', '草圖 3', true);
    const features: FeatureNode[] = [sk1, pad1, sk2, pad2, sk3];

    // 即使 selectedIds 與 activeFeatureId 殘留指向已消耗的 sketch-2，仍應預設未消耗的 sketch-3
    const resolved = resolveDefaultSketchId(features, ['sketch-2'], 'sketch-2');
    expect(resolved).toBe('sketch-3');
  });

  it('有多個未消耗草圖且使用者明確選取其中一個時，尊重該未消耗選取', () => {
    const sk1 = makeSketch('sketch-1', '草圖 1', false);
    const pad1 = makePad('pad-1', 'sketch-1');
    const sk2 = makeSketch('sketch-2', '草圖 2', true);
    const sk3 = makeSketch('sketch-3', '草圖 3', true);
    const features: FeatureNode[] = [sk1, pad1, sk2, sk3];

    expect(resolveDefaultSketchId(features, ['sketch-2'], null)).toBe('sketch-2');
    expect(resolveDefaultSketchId(features, [], null)).toBe('sketch-3');
  });

  it('consumeSketchFeature 會清除殘留於 selectedIds 與 activeFeatureId 的已消耗草圖', () => {
    const sk1 = makeSketch('sketch-1', '草圖 1', true);
    useCadStore.setState((s) => {
      s.document = {
        id: 'doc-test',
        name: 'Test',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body 1',
            placement: IDENTITY_PLACEMENT,
            features: [sk1],
            tipFeatureId: null,
          },
        ],
        variables: {},
      };
      s.selectedIds = ['sketch-1'];
      s.activeFeatureId = 'sketch-1';
    });

    useCadStore.getState().consumeSketchFeature('sketch-1');
    const next = useCadStore.getState();
    expect(next.selectedIds).toEqual([]);
    expect(next.activeFeatureId).toBeNull();
  });
});

describe('P0-2: 實體面拾取、基準面選擇卡與測量工具', () => {
  beforeEach(() => {
    useUIStore.setState((s) => {
      s.isWaitingForSketchPlane = false;
      s.sketchPlanePicker = null;
      s.activeDialog = null;
      s.activePropertyManager = null;
      s.statusMessage = '';
      s.statusSeverity = 'info';
      s.statusLockedUntilMs = 0;
    });
    useMeasureStore.getState().clearMeasureTargets();
    useAssemblyStore.setState((s) => {
      s.isAssemblyMode = false;
      s.pendingMateTargets = [];
    });
  });

  it('SketchPlanePickerModal 切回點選 3D 表面時維持 isWaitingForSketchPlane=true，取消時才清除', () => {
    const ui = useUIStore.getState();
    ui.setIsWaitingForSketchPlane(true);
    ui.openSketchPlanePicker('SELECT');

    ui.closeSketchPlanePicker({ keepWaitingForFace: true });
    expect(useUIStore.getState().sketchPlanePicker).toBeNull();
    expect(useUIStore.getState().isWaitingForSketchPlane).toBe(true);

    ui.openSketchPlanePicker('SELECT');
    ui.closeSketchPlanePicker();
    expect(useUIStore.getState().isWaitingForSketchPlane).toBe(false);
  });

  it('測量模式啟用時 getEffectiveSelectionMode 預設為 FACE 且可計算兩平行牆面法向間距 20mm', () => {
    expect(getEffectiveSelectionMode('BODY', false, undefined, false, true)).toBe('FACE');
    expect(getEffectiveSelectionMode('EDGE', false, undefined, false, true)).toBe('EDGE');

    const summary = computeMeasureSummary([
      {
        id: 'wall1:FACE:1',
        label: '實體面 #2',
        subType: 'FACE',
        point: { x: 30, y: -10, z: 25 },
        normal: { x: 0, y: 1, z: 0 },
        isPlanar: true,
      },
      {
        id: 'wall2:FACE:2',
        label: '實體面 #3',
        subType: 'FACE',
        point: { x: 35, y: 10, z: 30 },
        normal: { x: 0, y: -1, z: 0 },
        isPlanar: true,
      },
    ]);
    expect(summary.parallelPlaneDistance).toBeCloseTo(20, 4);
    expect(summary.angleDeg).toBeCloseTo(0, 4);
  });

  it('等待點面建草圖時若未點中實體面或基準面，輸出警告提示而非靜默返回', () => {
    useUIStore.getState().setIsWaitingForSketchPlane(true);
    const containerEl = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    } as unknown as HTMLDivElement;
    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    cam.position.set(0, 0, 100);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();

    executeViewportClickAndBoxSelect({
      e: {
        clientX: 200,
        clientY: 200,
        pointerType: 'touch',
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      } as unknown as React.PointerEvent<HTMLDivElement>,
      containerEl,
      activeCam: cam,
      controllerRef: { current: null },
      datumPlaneRendererRef: { current: { raycast: () => null } as never },
      datumGeometryRendererRef: { current: null },
      contourRegionOverlayRef: { current: null },
      variableFilletOverlayRef: { current: null },
      isSketching: false,
      modelGroupsRef: { current: new Map() },
      raycasterRef: { current: { castRay: () => null } as never },
      isMouseDownRef: { current: true },
      dragStartRef: { current: { x: 200, y: 200 } },
      hasMovedRef: { current: false },
      selectionMode: 'FACE',
      select: vi.fn(),
      setContextToolbarState: vi.fn(),
      setBoxSelection: vi.fn(),
    });

    expect(useUIStore.getState().statusSeverity).toBe('warning');
    expect(useUIStore.getState().statusMessage).toContain('未點中實體平坦表面');
  });

  it('等待點面建草圖時實體面優先於距離更近的透明基準面', () => {
    useUIStore.getState().setIsWaitingForSketchPlane(true);
    useSketchStore.setState({ isSketching: false, plane: null, supportPlaneId: null });
    const containerEl = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    } as unknown as HTMLDivElement;
    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    cam.position.set(0, 0, 100);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();

    // 在 Z=10 建立一個 20x20 的平坦頂面 (2 個三角形，faceIndex=0)
    const facePositions = new Float32Array([
      -10, -10, 10,
      10, -10, 10,
      10, 10, 10,
      -10, 10, 10,
    ]);
    const faceNormals = new Float32Array([
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
    ]);
    const faceIndices = new Uint32Array([0, 1, 2, 0, 2, 3]);
    const faceIdMap = new Uint32Array([0, 0]);

    useCadStore.setState((s) => {
      s.meshPayloads = [
        {
          featureId: 'pad-1',
          facePositions,
          faceNormals,
          faceIndices,
          faceIdMap,
          edgePositions: new Float32Array(0),
          edgeIdMap: new Uint32Array(0),
          vertexPositions: new Float32Array(0),
          boundingBox: { min: { x: -10, y: -10, z: 10 }, max: { x: 10, y: 10, z: 10 } },
        },
      ];
    });

    const faceGeo = new THREE.BufferGeometry();
    faceGeo.setAttribute('position', new THREE.BufferAttribute(facePositions, 3));
    faceGeo.setAttribute('normal', new THREE.BufferAttribute(faceNormals, 3));
    faceGeo.setIndex(new THREE.BufferAttribute(faceIndices, 1));
    const faceMesh = new THREE.Mesh(faceGeo, new THREE.MeshStandardMaterial());
    const edgeLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial());
    const vertexPoints = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial());

    const modelGroup = Object.assign(new THREE.Group(), {
      faceMesh,
      edgeLines,
      vertexPoints,
    }) as ModelMeshGroup;
    modelGroup.userData = { featureId: 'pad-1', isModelMeshGroup: true };
    modelGroup.add(faceMesh, edgeLines, vertexPoints);
    const modelGroups = new Map<string, ModelMeshGroup>([['pad-1', modelGroup]]);

    executeViewportClickAndBoxSelect({
      e: {
        clientX: 200,
        clientY: 200,
        pointerType: 'touch',
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
      } as unknown as React.PointerEvent<HTMLDivElement>,
      containerEl,
      activeCam: cam,
      controllerRef: { current: null },
      datumPlaneRendererRef: {
        current: {
          raycast: () => ({
            planeId: 'plane-front',
            distance: 10, // 故意比實體面更近，驗證實體面優先
          }),
        } as never,
      },
      datumGeometryRendererRef: { current: null },
      contourRegionOverlayRef: { current: null },
      variableFilletOverlayRef: { current: null },
      isSketching: false,
      modelGroupsRef: { current: modelGroups },
      raycasterRef: {
        current: {
          castRay: () => ({
            target: {
              id: 'pad-1:FACE:0',
              type: 'FACE',
              subIndex: 0,
            },
            meshGroup: modelGroup,
            distance: 80,
            point: new THREE.Vector3(0, 0, 10),
            normal: new THREE.Vector3(0, 0, 1),
          }),
        } as never,
      },
      isMouseDownRef: { current: true },
      dragStartRef: { current: { x: 200, y: 200 } },
      hasMovedRef: { current: false },
      selectionMode: 'FACE',
      select: vi.fn(),
      setContextToolbarState: vi.fn(),
      setBoxSelection: vi.fn(),
    });

    const sketchState = useSketchStore.getState();
    expect(sketchState.isSketching).toBe(true);
    expect(sketchState.supportPlaneId).toBe('face-pad-1-0');
    expect(sketchState.supportFaceRef?.persistentId).toBe('pad-1:Face:0');
    expect(sketchState.plane?.origin.z).toBeCloseTo(10, 4);
    expect(useUIStore.getState().isWaitingForSketchPlane).toBe(false);

    // 釋放測試建立的暫時 Three.js 資源
    faceGeo.dispose();
    faceMesh.material.dispose();
    edgeLines.geometry.dispose();
    edgeLines.material.dispose();
    vertexPoints.geometry.dispose();
    vertexPoints.material.dispose();
    useSketchStore.setState({ isSketching: false, plane: null, supportPlaneId: null });
    useCadStore.setState((s) => {
      s.meshPayloads = [];
    });
  });

  it('組裝 Mate 模式連續單指點擊兩個不同零件面可由 0/2 註冊至 2/2', () => {
    useAssemblyStore.setState((s) => {
      s.isAssemblyMode = true;
      s.pendingMateTargets = [];
      s.instances = {
        instA: {
          instanceId: 'instA',
          name: 'Part A',
          partDocumentId: 'docA',
          contentHash: 'hashA',
          isFixed: true,
          isVisible: true,
          placement: IDENTITY_PLACEMENT,
          transformMatrix: IDENTITY_MATRIX,
        },
        instB: {
          instanceId: 'instB',
          name: 'Part B',
          partDocumentId: 'docB',
          contentHash: 'hashB',
          isFixed: false,
          isVisible: true,
          placement: {
            position: { x: 40, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          transformMatrix: IDENTITY_MATRIX,
        },
      };
      s.prototypes = {};
    });
    useUIStore.setState((s) => {
      s.activePropertyManager = {
        title: '結合 (Mate)',
        data: { assemblyPanel: 'MATE' },
      };
    });

    const containerEl = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 400 }),
    } as unknown as HTMLDivElement;
    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    const hits = [
      {
        instanceId: 'instA',
        partDocumentId: 'docA',
        contentHash: 'hashA',
        subType: 'FACE' as const,
        localIndex: 0,
        point: new THREE.Vector3(0, 0, 10),
        normal: new THREE.Vector3(0, 0, 1),
      },
      {
        instanceId: 'instB',
        partDocumentId: 'docB',
        contentHash: 'hashB',
        subType: 'FACE' as const,
        localIndex: 1,
        point: new THREE.Vector3(40, 0, 0),
        normal: new THREE.Vector3(0, 0, -1),
      },
    ];
    let hitCall = 0;

    for (let i = 0; i < 2; i += 1) {
      executeViewportClickAndBoxSelect({
        e: {
          clientX: 150 + i * 80,
          clientY: 200,
          pointerType: 'touch',
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
        } as unknown as React.PointerEvent<HTMLDivElement>,
        containerEl,
        activeCam: cam,
        controllerRef: { current: null },
        datumPlaneRendererRef: { current: null },
        datumGeometryRendererRef: { current: null },
        contourRegionOverlayRef: { current: null },
        variableFilletOverlayRef: { current: null },
        isSketching: false,
        modelGroupsRef: { current: new Map() },
        assemblyRendererRef: {
          current: {
            raycast: () => hits[hitCall++],
          } as never,
        },
        raycasterRef: { current: null },
        isMouseDownRef: { current: true },
        dragStartRef: { current: { x: 150 + i * 80, y: 200 } },
        hasMovedRef: { current: false },
        selectionMode: 'FACE',
        select: vi.fn(),
        setContextToolbarState: vi.fn(),
        setBoxSelection: vi.fn(),
      });
    }

    expect(useAssemblyStore.getState().pendingMateTargets.length).toBe(2);
    expect(useUIStore.getState().statusMessage).toContain('2/2');
  });
});

describe('P0-3: 尺寸回編與倒角／圓角浮動參數條', () => {
  it('ConstraintListItem 對尺寸約束渲染可點擊的數值編輯按鈕', () => {
    const dimConstraint: SketchConstraint = {
      id: 'dim-test-1',
      type: 'DISTANCE',
      targets: [{ entityId: 'line-1' }],
      value: 10,
      isDriving: true,
    };
    const html = renderToStaticMarkup(
      React.createElement(ConstraintListItem, {
        constraint: dimConstraint,
        isSelected: false,
        isConflict: false,
        isRedundant: false,
        isPartial: false,
        targetLabels: 'Line#1',
        editingConstraintId: null,
        editingName: '',
        setEditingName: vi.fn(),
        setEditingConstraintId: vi.fn(),
        handleCommitRename: vi.fn(),
        handleToggleActive: vi.fn(),
        handleToggleDriving: vi.fn(),
        handleEditDimensionValue: vi.fn(),
        handleDeleteConstraint: vi.fn(),
        onSelect: vi.fn(),
      })
    );
    expect(html).toContain('data-testid="constraint-edit-value-dim-test-1"');
    expect(html).toContain('10.0 mm');
  });

  it('SketchChamferFilletBar 在 CHAMFER / FILLET 工具啟用時呈現距離/半徑輸入與 5mm 預設晶片', () => {
    useSketchStore.setState({
      isSketching: true,
      activeTool: 'CHAMFER',
      chamferDistance: 5,
      chamferMode: 'EQUAL_DISTANCE',
    });
    const chamferHtml = renderToStaticMarkup(React.createElement(SketchChamferFilletBar));
    expect(chamferHtml).toContain('data-testid="sketch-chamfer-fillet-bar"');
    expect(chamferHtml).toContain('data-testid="sketch-chamfer-distance-input"');
    expect(chamferHtml).toContain('data-testid="chamfer-preset-5"');

    useSketchStore.setState({
      isSketching: true,
      activeTool: 'FILLET',
      filletRadius: 3,
    });
    const filletHtml = renderToStaticMarkup(React.createElement(SketchChamferFilletBar));
    expect(filletHtml).toContain('data-testid="sketch-fillet-radius-input"');
    expect(filletHtml).toContain('data-testid="fillet-preset-5"');

    useSketchStore.setState({
      isSketching: false,
      activeTool: 'SELECT',
    });
  });
});
