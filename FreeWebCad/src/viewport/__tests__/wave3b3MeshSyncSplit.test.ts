/**
 * Wave 3B-3: useMeshSync Effect 拆分驗證
 * 驗證切換 selectionMode / viewportStyle / document 可見度變更時：
 * - 不重建幾何、BufferGeometry 或 three-mesh-bvh boundsTree
 * - 不釋放舊 GPU 資源
 * - 不誤觸 controller.zoomToFit()
 * - 仍正確套用材質樣式、頂點可見度、模型顯隱與 BVH 射線拾取
 * File: FreeWebCad/src/viewport/__tests__/wave3b3MeshSyncSplit.test.ts
 */

import * as THREE from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { SelectionMode, ViewportStyle } from '../../types/viewport';
import type { TransferableMeshPayload } from '../../types/worker-rpc';
import type { ModelMeshGroup } from '../RenderPipeline';
import type { ViewportController } from '../ViewportController';

function createBoxPayload(featureId: string): TransferableMeshPayload {
  // 單一 10x10 平面雙三角形供 BVH 與 Raycaster 測試
  return {
    featureId,
    bodyKind: 'SOLID',
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 10, z: 1 },
    },
    facePositions: new Float32Array([
      0, 0, 0,
      10, 0, 0,
      10, 10, 0,
      0, 10, 0,
    ]),
    faceNormals: new Float32Array([
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
      0, 0, 1,
    ]),
    faceIndices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    faceIdMap: new Uint32Array([0, 0]),
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0, 10, 10, 0]),
  };
}

function createDoc(featureId: string, isVisible = true): DocumentTree {
  return {
    id: 'doc-3b3',
    name: 'Test3B3',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body1',
        tipFeatureId: featureId,
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        features: [
          {
            id: featureId,
            name: 'Pad1',
            type: 'PAD',
            isVisible,
            isSuppressed: false,
            sketchId: 'sk-1',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
          },
        ],
      },
    ],
  };
}

function depsChanged(prev: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

describe('Wave 3B-3: useMeshSync split prevents redundant BVH rebuilds and zoomToFit', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('keeps geometry, boundsTree, and camera untouched on selectionMode, viewportStyle, and document changes', async () => {
    interface EffectSlot {
      deps: unknown[] | undefined;
      cleanup: (() => void) | void;
      pending: (() => void | (() => void)) | null;
    }
    const refs: Array<{ current: unknown }> = [];
    const memos: Array<{ deps: unknown[] | undefined; value: unknown }> = [];
    const effects: EffectSlot[] = [];
    let refCursor = 0;
    let memoCursor = 0;
    let effectCursor = 0;

    let cadState = {
      selectionMode: 'FACE' as SelectionMode,
      selectedIds: [] as string[],
      selectedSubShapes: [],
      hoveredSubShape: null,
      highlightedSolidKey: null as string | null,
      activeContourSketchId: null as string | null,
      document: createDoc('pad-1', true) as DocumentTree | null,
    };
    let uiState = {
      viewportStyle: 'SHADED_EDGES' as ViewportStyle,
      cameraProjection: 'PERSPECTIVE' as const,
      visibleItems: { datumPlanes: true, axes: true, datumPoints: true, coordSystems: true },
      activePropertyManager: null,
    };
    const sketchState = {
      isSketching: false,
      plane: null,
      entities: {},
    };

    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react')>('react');
      return {
        ...actual,
        useRef: (initial: unknown) => {
          const idx = refCursor++;
          if (!refs[idx]) refs[idx] = { current: initial };
          return refs[idx];
        },
        useMemo: <T,>(fn: () => T, deps: unknown[]) => {
          const idx = memoCursor++;
          const prev = memos[idx];
          if (!prev || depsChanged(prev.deps, deps)) {
            const value = fn();
            memos[idx] = { deps, value };
            return value;
          }
          return prev.value as T;
        },
        useEffect: (fn: () => void | (() => void), deps?: unknown[]) => {
          const idx = effectCursor++;
          const prev = effects[idx];
          if (!prev) {
            effects[idx] = { deps, cleanup: undefined, pending: fn };
          } else if (depsChanged(prev.deps, deps)) {
            prev.deps = deps;
            prev.pending = fn;
          }
        },
      };
    });

    vi.doMock('../../store/useCadStore', () => ({
      useCadStore: () => cadState,
    }));
    vi.doMock('../../store/useUIStore', () => ({
      useUIStore: () => uiState,
    }));
    vi.doMock('../../store/useSketchStore', () => ({
      useSketchStore: Object.assign(() => sketchState, { getState: () => sketchState }),
    }));

    const { useMeshSync, getMeshSyncStats, resetMeshSyncStats } = await import(
      '../hooks/useMeshSync'
    );
    resetMeshSyncStats();

    const scene = new THREE.Scene();
    const modelGroups = new Map<string, ModelMeshGroup>();
    const zoomToFitSpy = vi.fn();
    const mockController = {
      zoomToFit: zoomToFitSpy,
      setProjectionMode: vi.fn(),
      setBoundingBoxProvider: vi.fn(),
    } as unknown as ViewportController;

    const sceneRef = { current: scene };
    const controllerRef = { current: mockController };
    const modelGroupsRef = { current: modelGroups };
    const raycasterRef = { current: null };
    const previewRendererRef = { current: null };
    const datumPlaneRendererRef = { current: null };

    const defaultPlane = {
      id: 'plane-front',
      name: 'Front Plane',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 1, z: 0 },
    };

    const render = (payloads: TransferableMeshPayload[]) => {
      refCursor = 0;
      memoCursor = 0;
      effectCursor = 0;
      useMeshSync({
        sceneRef,
        controllerRef,
        modelGroupsRef,
        raycasterRef,
        previewRendererRef,
        datumPlaneRendererRef,
        activePayloads: payloads,
        activePreview: null,
        activeSketchPlane: defaultPlane,
      });
      for (const slot of effects) {
        if (slot.pending) {
          if (typeof slot.cleanup === 'function') slot.cleanup();
          const fn = slot.pending;
          slot.pending = null;
          slot.cleanup = fn();
        }
      }
    };

    // 1. 初始載入 [payload1]
    const payload1 = [createBoxPayload('pad-1')];
    render(payload1);

    const group1 = modelGroups.get('pad-1');
    expect(group1).toBeDefined();
    const originalBoundsTree = group1!.faceMesh.geometry.boundsTree;
    expect(originalBoundsTree).toBeDefined();

    const disposeFaceGeomSpy = vi.spyOn(group1!.faceMesh.geometry, 'dispose');
    const disposeBoundsSpy = vi.spyOn(group1!.faceMesh.geometry, 'disposeBoundsTree');
    const disposeFaceMatSpy = vi.spyOn(group1!.faceMesh.material, 'dispose');

    expect(getMeshSyncStats().meshSyncCount).toBe(1);
    expect(getMeshSyncStats().meshGroupsCreatedCount).toBe(1);
    expect(getMeshSyncStats().bvhBuildCount).toBe(1);
    expect(zoomToFitSpy).toHaveBeenCalledTimes(1);
    expect(group1!.vertexPoints.visible).toBe(false);

    // 2. 切換 selectionMode: FACE -> EDGE -> VERTEX -> FACE（零重建、零 dispose、零 zoomToFit）
    for (const [mode, expectedVertexVisible] of [
      ['EDGE', false],
      ['VERTEX', true],
      ['FACE', false],
    ] as Array<[SelectionMode, boolean]>) {
      cadState = { ...cadState, selectionMode: mode };
      render(payload1);
      expect(group1!.vertexPoints.visible).toBe(expectedVertexVisible);
    }

    expect(getMeshSyncStats().meshSyncCount).toBe(1);
    expect(getMeshSyncStats().bvhBuildCount).toBe(1);
    expect(zoomToFitSpy).toHaveBeenCalledTimes(1);
    expect(group1!.faceMesh.geometry.boundsTree).toBe(originalBoundsTree);
    expect(disposeFaceGeomSpy).not.toHaveBeenCalled();
    expect(disposeBoundsSpy).not.toHaveBeenCalled();
    expect(disposeFaceMatSpy).not.toHaveBeenCalled();

    // 3. 切換 viewportStyle: SHADED_EDGES -> SHADED -> HIDDEN_EDGES -> WIREFRAME -> SHADED_EDGES
    uiState = { ...uiState, viewportStyle: 'SHADED' };
    render(payload1);
    expect(group1!.faceMesh.visible).toBe(true);
    expect(group1!.edgeLines.visible).toBe(false);

    uiState = { ...uiState, viewportStyle: 'HIDDEN_EDGES' };
    render(payload1);
    expect(group1!.faceMesh.visible).toBe(true);
    expect(group1!.faceMesh.material.opacity).toBeCloseTo(0.2, 5);
    expect(group1!.edgeLines.visible).toBe(true);

    uiState = { ...uiState, viewportStyle: 'WIREFRAME' };
    render(payload1);
    expect(group1!.faceMesh.visible).toBe(false);
    expect(group1!.edgeLines.visible).toBe(true);

    uiState = { ...uiState, viewportStyle: 'SHADED_EDGES' };
    render(payload1);
    expect(group1!.faceMesh.visible).toBe(true);
    expect(group1!.faceMesh.material.opacity).toBeCloseTo(1.0, 5);
    expect(group1!.edgeLines.visible).toBe(true);

    expect(getMeshSyncStats().meshSyncCount).toBe(1);
    expect(getMeshSyncStats().bvhBuildCount).toBe(1);
    expect(zoomToFitSpy).toHaveBeenCalledTimes(1);
    expect(group1!.faceMesh.geometry.boundsTree).toBe(originalBoundsTree);
    expect(disposeFaceGeomSpy).not.toHaveBeenCalled();
    expect(disposeBoundsSpy).not.toHaveBeenCalled();
    expect(disposeFaceMatSpy).not.toHaveBeenCalled();

    // BVH 射線拾取仍正確命中
    const raycaster = new THREE.Raycaster(
      new THREE.Vector3(5, 5, 10),
      new THREE.Vector3(0, 0, -1)
    );
    const hits = raycaster.intersectObject(group1!.faceMesh, false);
    expect(hits.length).toBeGreaterThan(0);

    // 4. 僅 document 可見度變更（activePayloads 未變）：更新 group.visible，不重建 BVH 或 zoomToFit
    cadState = { ...cadState, document: createDoc('pad-1', false) };
    render(payload1);
    expect(group1!.visible).toBe(false);
    cadState = { ...cadState, document: createDoc('pad-1', true) };
    render(payload1);
    expect(group1!.visible).toBe(true);
    expect(getMeshSyncStats().meshSyncCount).toBe(1);
    expect(getMeshSyncStats().bvhBuildCount).toBe(1);
    expect(zoomToFitSpy).toHaveBeenCalledTimes(1);

    // 5. 全新 activePayloads 參考：完整釋放舊 GPU 資源並重建新群組與 BVH
    const payload2 = [createBoxPayload('pad-2')];
    cadState = { ...cadState, document: createDoc('pad-2', true) };
    render(payload2);
    expect(disposeFaceGeomSpy).toHaveBeenCalledTimes(1);
    expect(disposeBoundsSpy).toHaveBeenCalledTimes(1);
    expect(disposeFaceMatSpy).toHaveBeenCalledTimes(1);
    expect(modelGroups.has('pad-1')).toBe(false);
    expect(modelGroups.has('pad-2')).toBe(true);
    expect(getMeshSyncStats().meshSyncCount).toBe(2);
    expect(getMeshSyncStats().bvhBuildCount).toBe(2);
    expect(zoomToFitSpy).toHaveBeenCalledTimes(2);
  });
});
