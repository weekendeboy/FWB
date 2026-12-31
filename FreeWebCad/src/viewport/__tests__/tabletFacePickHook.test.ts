/**
 * 真實 useViewportPointerInteraction Hook 事件順序回歸測試
 *
 * 精確重現 Chromium WHATWG 事件規範：
 *   1. pointerdown -> React handlePointerDown
 *   2. pointerup -> window CAPTURE listener -> 瀏覽器 Microtask Checkpoint -> React BUBBLE handlePointerUp
 *
 * 舊版在 window capture 使用 queueMicrotask 清空 isMouseDownRef，會在步驟 2 的 Microtask Checkpoint
 * 搶先將 isMouseDownRef.current 設為 false，導致所有 3D 觸控單擊（點面建草圖、Mate、測量）靜默早退。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

type CleanupFn = () => void;
const effectCleanups: CleanupFn[] = [];

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useRef: <T,>(initial: T) => ({ current: initial }),
    useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
    useEffect: (effect: () => void | CleanupFn) => {
      const cleanup = effect();
      if (typeof cleanup === 'function') {
        effectCleanups.push(cleanup);
      }
    },
  };
});

import { useViewportPointerInteraction } from '../hooks/useViewportPointerInteraction';
import { createModelMeshGroup, disposeModelGroup } from '../RenderPipeline';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useMeasureStore } from '../../store/useMeasureStore';
import {
  clearFacePickDiagLog,
  getFacePickDiagLog,
} from '../interaction/facePickDiagnostics';
import type { ViewportController } from '../ViewportController';
import type { SelectionRaycaster, RaycastHitResult } from '../SelectionRaycaster';
import type { AssemblyRenderer, AssemblyRaycastHit, AssemblyInstanceObject } from '../AssemblyRenderer';
import type { ModelMeshGroup } from '../RenderPipeline';
import type { TransferableMeshPayload } from '../../types/worker-rpc';
import type { AssemblyComponentInstance } from '../../types/assembly';
import type { Matrix4x4 } from '../../types/math';

const IDENTITY_MATRIX: Matrix4x4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

type ListenerEntry = { fn: (ev: Event) => void; capture: boolean };

class FakeEventBus {
  private map = new Map<string, Set<ListenerEntry>>();

  addEventListener(type: string, fn: (ev: Event) => void, options?: boolean | AddEventListenerOptions): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    let set = this.map.get(type);
    if (!set) {
      set = new Set();
      this.map.set(type, set);
    }
    set.add({ fn, capture });
  }

  removeEventListener(type: string, fn: (ev: Event) => void, options?: boolean | AddEventListenerOptions): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const set = this.map.get(type);
    if (!set) return;
    for (const entry of set) {
      if (entry.fn === fn && entry.capture === capture) {
        set.delete(entry);
      }
    }
  }

  emitCapture(type: string, ev: Event): void {
    const set = this.map.get(type);
    if (!set) return;
    for (const entry of Array.from(set)) {
      if (entry.capture) entry.fn(ev);
    }
  }
}

function createPlanarBoxPayload(featureId: string, topZ = 15): TransferableMeshPayload {
  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 40, y: 40, z: topZ } },
    facePositions: new Float32Array([
      // Face 0: bottom plane z = 0 (normal -Z)
      0, 0, 0, 40, 40, 0, 40, 0, 0,
      0, 0, 0, 0, 40, 0, 40, 40, 0,
      // Face 1: top plane z = topZ (normal +Z)
      0, 0, topZ, 40, 0, topZ, 40, 40, topZ,
      0, 0, topZ, 40, 40, topZ, 0, 40, topZ,
    ]),
    faceNormals: new Float32Array([
      0, 0, -1, 0, 0, -1, 0, 0, -1,
      0, 0, -1, 0, 0, -1, 0, 0, -1,
      0, 0, 1, 0, 0, 1, 0, 0, 1,
      0, 0, 1, 0, 0, 1, 0, 0, 1,
    ]),
    faceIndices: new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
    faceIdMap: new Uint32Array([0, 0, 1, 1]),
    edgePositions: new Float32Array([]),
    edgeIdMap: new Uint32Array([]),
    vertexPositions: new Float32Array([]),
  };
}

function makePointerEvent(init: {
  pointerType: 'touch' | 'mouse' | 'pen';
  pointerId?: number;
  button?: number;
  clientX?: number;
  clientY?: number;
}): React.PointerEvent<HTMLDivElement> {
  return {
    pointerType: init.pointerType,
    pointerId: init.pointerId ?? 1,
    button: init.button ?? 0,
    clientX: init.clientX ?? 200,
    clientY: init.clientY ?? 200,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    currentTarget: {
      setPointerCapture: vi.fn(),
      releasePointerCapture: vi.fn(),
    },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  } as unknown as React.PointerEvent<HTMLDivElement>;
}

describe('useViewportPointerInteraction Chromium Capture-Microtask-Bubble Face-Pick Regression', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  let fakeWindow: FakeEventBus & {
    __FWC_DEBUG_PICK__?: boolean;
    __FWC_PICK_DIAG_LOG__?: unknown[];
    location: { search: string };
    localStorage: { getItem: (k: string) => string | null };
  };
  let createdGroups: ModelMeshGroup[] = [];

  beforeEach(() => {
    effectCleanups.length = 0;
    createdGroups = [];
    fakeWindow = Object.assign(new FakeEventBus(), {
      __FWC_DEBUG_PICK__: false,
      __FWC_PICK_DIAG_LOG__: [],
      location: { search: '' },
      localStorage: { getItem: () => null },
    });
    const fakeDocument = Object.assign(new FakeEventBus(), { hidden: false });
    globalThis.window = fakeWindow as unknown as Window & typeof globalThis;
    globalThis.document = fakeDocument as unknown as Document;

    useUIStore.setState({
      layoutMode: 'TABLET_PORTRAIT',
      inputPreference: 'AUTO',
      isWaitingForSketchPlane: false,
      activeDialog: null,
      activePropertyManager: null,
      isLeftDrawerOpen: false,
      isBoxSelectMode: false,
      isMultiSelectMode: false,
      statusMessage: '準備就緒',
      statusSeverity: 'info',
    });
    useSketchStore.setState({
      isSketching: false,
      activeSketchId: null,
      plane: null,
    });
    useMeasureStore.getState().clearMeasureTargets();
    useAssemblyStore.setState({
      isAssemblyMode: false,
      instances: {},
      prototypes: {},
      pendingMateTargets: [],
      rebindMateContext: null,
      activeTransformTool: null,
      selectedInstanceIds: [],
    });
    useCadStore.setState({
      selectionMode: 'FACE',
      selectedIds: [],
      selectedSubShapes: [],
      meshPayloads: [createPlanarBoxPayload('pad-1', 15)],
      isPickingScopeSolid: false,
    });
  });

  afterEach(() => {
    while (effectCleanups.length > 0) {
      effectCleanups.pop()?.();
    }
    createdGroups.forEach((g) => disposeModelGroup(g));
    createdGroups = [];
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    vi.restoreAllMocks();
  });

  function setupHook(opts: {
    getHit: () => RaycastHitResult | null;
    getAssemblyHit?: () => AssemblyRaycastHit | null;
  }) {
    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    cam.position.set(0, 0, 120);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();

    const containerEl = {
      getBoundingClientRect: () => ({
        left: 0,
        top: 0,
        width: 400,
        height: 400,
        right: 400,
        bottom: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }),
    } as unknown as HTMLDivElement;

    const controllerStub = {
      activeCamera: cam,
      target: new THREE.Vector3(0, 0, 0),
      isOrbiting: false,
      isPanning: false,
      isTouchNavigating: false,
      getActiveTouchCount: () => 0,
      isRecentlyTouchNavigating: () => false,
      setNormalToPlane: vi.fn(),
      setInteractionLocked: vi.fn(),
      hideOrbitPivotIndicator: vi.fn(),
    } as unknown as ViewportController;

    const raycasterStub = {
      castRay: () => opts.getHit(),
      clearHighlight: vi.fn(),
    } as unknown as SelectionRaycaster;

    const assemblyRendererStub = opts.getAssemblyHit
      ? ({
          raycast: () => opts.getAssemblyHit!(),
          setHoverHit: vi.fn(),
          getInstanceObject: () => null,
        } as unknown as AssemblyRenderer)
      : null;

    return useViewportPointerInteraction({
      containerRef: { current: containerEl },
      cameraRef: { current: cam },
      controllerRef: { current: controllerStub },
      gizmoRef: { current: null },
      raycasterRef: { current: raycasterStub },
      previewRendererRef: { current: null },
      datumPlaneRendererRef: { current: null },
      datumGeometryRendererRef: { current: null },
      contourRegionOverlayRef: { current: null },
      variableFilletOverlayRef: { current: null },
      isSketching: false,
      modelGroupsRef: { current: new Map<string, ModelMeshGroup>() },
      transformGizmoRef: { current: null },
      assemblyRendererRef: { current: assemblyRendererStub },
      assemblyDragRef: { current: null },
      sectionViewManagerRef: { current: null },
      gizmoDragSnapshotRef: { current: null },
      selectionMode: 'FACE',
      select: useCadStore.getState().select,
      setStatusCoordinates: useUIStore.getState().setStatusCoordinates,
      setContextToolbarState: vi.fn(),
      setBoxSelection: vi.fn(),
      setGizmoHudState: vi.fn(),
      setIsGizmoHovered: vi.fn(),
    });
  }

  async function dispatchChromiumTap(
    handlers: ReturnType<typeof useViewportPointerInteraction>,
    init: {
      pointerType: 'touch' | 'mouse' | 'pen';
      pointerId: number;
      startX?: number;
      startY?: number;
      jitterX?: number;
      jitterY?: number;
    }
  ): Promise<void> {
    const startX = init.startX ?? 200;
    const startY = init.startY ?? 200;
    const endX = startX + (init.jitterX ?? 0);
    const endY = startY + (init.jitterY ?? 0);

    handlers.handlePointerDown(
      makePointerEvent({ pointerType: init.pointerType, pointerId: init.pointerId, clientX: startX, clientY: startY })
    );
    if (init.jitterX || init.jitterY) {
      handlers.handlePointerMove(
        makePointerEvent({ pointerType: init.pointerType, pointerId: init.pointerId, clientX: endX, clientY: endY })
      );
    }
    // Chromium WHATWG exact order: window capture runs FIRST, then microtask checkpoint, THEN React bubble!
    fakeWindow.emitCapture('pointerup', {
      pointerType: init.pointerType,
      pointerId: init.pointerId,
    } as unknown as Event);
    await Promise.resolve();
    await Promise.resolve();
    handlers.handlePointerUp(
      makePointerEvent({ pointerType: init.pointerType, pointerId: init.pointerId, clientX: endX, clientY: endY })
    );
  }

  it('Scenario 1 (Sketch face pick): works for touch, mouse, and pen after Chromium capture microtask checkpoint, and warns on empty space', async () => {
    const group = createModelMeshGroup(createPlanarBoxPayload('pad-1', 15));
    createdGroups.push(group);
    let currentHit: RaycastHitResult | null = null;
    const handlers = setupHook({ getHit: () => currentHit });

    // Empty-space touch tap MUST emit warning toast instead of silent no-op (run before pen palm window)
    useSketchStore.setState({ isSketching: false, activeSketchId: null, plane: null });
    useUIStore.setState({ isWaitingForSketchPlane: true, statusMessage: '請選面', statusSeverity: 'info' });
    currentHit = null;

    await dispatchChromiumTap(handlers, { pointerType: 'touch', pointerId: 11 });
    expect(useUIStore.getState().statusSeverity).toBe('warning');
    expect(useUIStore.getState().statusMessage).toContain('未點中實體平坦表面或基準面');

    for (const pointerType of ['touch', 'mouse', 'pen'] as const) {
      useSketchStore.setState({ isSketching: false, activeSketchId: null, plane: null });
      useUIStore.setState({ isWaitingForSketchPlane: true, statusMessage: '請選面', statusSeverity: 'info' });
      currentHit = {
        target: { id: 'pad-1:Face:1', type: 'FACE', subIndex: 1 },
        point: new THREE.Vector3(20, 20, 15),
        normal: new THREE.Vector3(0, 0, 1),
        distance: 105,
        meshGroup: group,
      };

      await dispatchChromiumTap(handlers, { pointerType, pointerId: 10 });

      expect(useSketchStore.getState().isSketching).toBe(true);
      expect(useUIStore.getState().isWaitingForSketchPlane).toBe(false);
      expect(useSketchStore.getState().plane?.normal).toEqual({ x: 0, y: 0, z: 1 });
    }
  });

  it('Scenario 2 (Assembly Mate 0/2 -> 1/2 -> 2/2): succeeds across touch + jittery simulated mouse taps even if MOVE tool was left active', async () => {
    const instA: AssemblyComponentInstance = {
      instanceId: 'inst-A',
      partDocumentId: 'part-A',
      name: 'Base',
      contentHash: 'hash-A',
      transformMatrix: IDENTITY_MATRIX,
      isFixed: true,
      isVisible: true,
    };
    const instB: AssemblyComponentInstance = {
      instanceId: 'inst-B',
      partDocumentId: 'part-B',
      name: 'Bracket',
      contentHash: 'hash-B',
      transformMatrix: IDENTITY_MATRIX,
      isFixed: false,
      isVisible: true,
    };
    useAssemblyStore.setState({
      isAssemblyMode: true,
      instances: { 'inst-A': instA, 'inst-B': instB },
      activeTransformTool: 'MOVE',
      pendingMateTargets: [],
    });
    useUIStore.setState({
      activePropertyManager: { title: '結合 (Mates)', data: { assemblyPanel: 'MATE' } },
    });

    const dummyGroup = new THREE.Group() as unknown as AssemblyInstanceObject;
    let currentAsmHit: AssemblyRaycastHit | null = {
      instanceId: 'inst-A',
      partDocumentId: 'part-A',
      contentHash: 'hash-A',
      subType: 'FACE',
      localIndex: 0,
      point: new THREE.Vector3(0, 0, 10),
      normal: new THREE.Vector3(0, 0, 1),
      distance: 100,
      instanceGroup: dummyGroup,
    };
    const handlers = setupHook({
      getHit: () => null,
      getAssemblyHit: () => currentAsmHit,
    });

    // 1st pick: touch with 10px finger jitter
    await dispatchChromiumTap(handlers, {
      pointerType: 'touch',
      pointerId: 21,
      jitterX: 8,
      jitterY: 6,
    });
    expect(useAssemblyStore.getState().pendingMateTargets).toHaveLength(1);

    // 2nd pick: mouse simulation with 12px tap jitter (previously hijacked by 4px box selection!)
    currentAsmHit = {
      instanceId: 'inst-B',
      partDocumentId: 'part-B',
      contentHash: 'hash-B',
      subType: 'FACE',
      localIndex: 2,
      point: new THREE.Vector3(50, 0, 10),
      normal: new THREE.Vector3(0, 0, -1),
      distance: 95,
      instanceGroup: dummyGroup,
    };
    await dispatchChromiumTap(handlers, {
      pointerType: 'mouse',
      pointerId: 1,
      jitterX: 10,
      jitterY: 6,
    });
    expect(useAssemblyStore.getState().pendingMateTargets).toHaveLength(2);
    expect(useUIStore.getState().statusMessage).toContain('2/2');
  });

  it('Scenario 3 (Measure tool): picks two parallel faces via touch taps and computes exact 15.00 mm distance + records debug diagnostics only when flag enabled', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    const group = createModelMeshGroup(createPlanarBoxPayload('pad-1', 15));
    createdGroups.push(group);
    let currentHit: RaycastHitResult | null = {
      target: { id: 'pad-1:Face:0', type: 'FACE', subIndex: 0 },
      point: new THREE.Vector3(20, 20, 0),
      normal: new THREE.Vector3(0, 0, -1),
      distance: 120,
      meshGroup: group,
    };
    useUIStore.setState({ activeDialog: 'MEASURE' });
    const handlers = setupHook({ getHit: () => currentHit });

    // First tap with debug flag OFF -> silent
    await dispatchChromiumTap(handlers, { pointerType: 'touch', pointerId: 31 });
    expect(useMeasureStore.getState().targets).toHaveLength(1);
    expect(getFacePickDiagLog()).toHaveLength(0);
    expect(infoSpy).not.toHaveBeenCalled();

    // Second tap with debug flag ON -> logs full trace and computes 15.00 mm
    fakeWindow.__FWC_DEBUG_PICK__ = true;
    clearFacePickDiagLog();
    currentHit = {
      target: { id: 'pad-1:Face:1', type: 'FACE', subIndex: 1 },
      point: new THREE.Vector3(20, 20, 15),
      normal: new THREE.Vector3(0, 0, 1),
      distance: 105,
      meshGroup: group,
    };
    await dispatchChromiumTap(handlers, { pointerType: 'touch', pointerId: 32 });
    expect(useMeasureStore.getState().targets).toHaveLength(2);
    expect(useUIStore.getState().statusMessage).toContain('15.00 mm');

    const logs = getFacePickDiagLog();
    expect(logs.some((e) => e.stage === 'pointerdown' && e.pointerType === 'touch')).toBe(true);
    expect(logs.some((e) => e.stage === 'pointerup' && e.outcome === 'dispatch_to_click_handler')).toBe(true);
    expect(logs.some((e) => e.stage === 'raycast' && e.raycastHit?.id === 'pad-1:Face:1')).toBe(true);
    expect(logs.some((e) => e.stage === 'outcome' && e.outcome === 'measure_added_count_2')).toBe(true);
  });
});
