/**
 * 平板多點觸控與觸控筆手勢單元測試
 * File: FreeWebCad/src/viewport/__tests__/touchGestureAndStylus.test.ts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import {
  MOUSE_DRAG_THRESHOLD_PX,
  TOUCH_DRAG_THRESHOLD_PX,
  PEN_DRAG_THRESHOLD_PX,
  LONG_PRESS_DELAY_MS,
  PALM_REJECTION_WINDOW_MS,
  getDragThresholdPx,
  getPickPixelRadius,
  shouldRejectPalmTouch,
  computeTwoFingerGesture,
  clampContextToolbarPosition,
} from '../interaction/touchGestureState';
import { ViewportController } from '../ViewportController';
import { CoordinateGizmo } from '../CoordinateGizmo';
import { SelectionRaycaster } from '../SelectionRaycaster';
import { createModelMeshGroup, disposeModelGroup } from '../RenderPipeline';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

function createMockDomElement(width = 1024, height = 768): {
  el: HTMLElement;
  dispatch: (type: string, init: Record<string, unknown>) => void;
  dispatchWindow: (type: string, init: Record<string, unknown>) => void;
} {
  const elListeners = new Map<string, Set<EventListener>>();
  const winListeners = new Map<string, Set<EventListener>>();

  const mockWindow = {
    addEventListener: (type: string, listener: EventListener) => {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type)!.add(listener);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      winListeners.get(type)?.delete(listener);
    },
    matchMedia: () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  };
  vi.stubGlobal('window', mockWindow);

  const el = {
    clientWidth: width,
    clientHeight: height,
    getBoundingClientRect: () => ({
      left: 0,
      top: 0,
      width,
      height,
      right: width,
      bottom: height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    addEventListener: (type: string, listener: EventListener) => {
      if (!elListeners.has(type)) elListeners.set(type, new Set());
      elListeners.get(type)!.add(listener);
    },
    removeEventListener: (type: string, listener: EventListener) => {
      elListeners.get(type)?.delete(listener);
    },
  } as unknown as HTMLElement;

  const createEvt = (init: Record<string, unknown>): PointerEvent =>
    ({
      button: 0,
      buttons: 1,
      clientX: 0,
      clientY: 0,
      pointerId: 1,
      pointerType: 'mouse',
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      preventDefault: vi.fn(),
      ...init,
    }) as unknown as PointerEvent;

  return {
    el,
    dispatch: (type: string, init: Record<string, unknown>) => {
      const evt = createEvt(init);
      elListeners.get(type)?.forEach((fn) => fn(evt));
    },
    dispatchWindow: (type: string, init: Record<string, unknown>) => {
      const evt = createEvt(init);
      winListeners.get(type)?.forEach((fn) => fn(evt));
    },
  };
}

describe('touchGestureState pure helpers', () => {
  it('defines expected drag threshold and timing constants', () => {
    expect(MOUSE_DRAG_THRESHOLD_PX).toBe(4);
    expect(TOUCH_DRAG_THRESHOLD_PX).toBe(10);
    expect(PEN_DRAG_THRESHOLD_PX).toBe(5);
    expect(LONG_PRESS_DELAY_MS).toBe(450);
    expect(PALM_REJECTION_WINDOW_MS).toBe(450);

    expect(getDragThresholdPx('mouse')).toBe(4);
    expect(getDragThresholdPx('pen')).toBe(5);
    expect(getDragThresholdPx('touch')).toBe(10);
  });

  it('scales pick pixel radius for touch while preserving mouse and pen defaults', () => {
    expect(getPickPixelRadius('mouse')).toBe(7);
    expect(getPickPixelRadius('pen')).toBe(7);
    expect(getPickPixelRadius('mouse', 8)).toBe(8);
    expect(getPickPixelRadius('pen', 10)).toBe(10);

    expect(getPickPixelRadius('touch')).toBe(20);
    expect(getPickPixelRadius('touch', 7)).toBeGreaterThanOrEqual(20);
    expect(getPickPixelRadius('touch', 8)).toBeCloseTo(20.8, 4);
    expect(getPickPixelRadius('touch', 10)).toBeCloseTo(26, 4);
  });

  it('applies palm rejection strictly to single-finger touch and never blocks two-finger navigation', () => {
    // Pen or mouse are never rejected
    expect(
      shouldRejectPalmTouch({
        pointerType: 'pen',
        activeTouchCount: 1,
        inputPreference: 'PEN_FIRST',
        nowMs: 1000,
        lastPenActiveMs: 990,
      })
    ).toBe(false);
    expect(
      shouldRejectPalmTouch({
        pointerType: 'mouse',
        activeTouchCount: 1,
        inputPreference: 'PEN_FIRST',
        nowMs: 1000,
        lastPenActiveMs: 990,
      })
    ).toBe(false);

    // Within 450ms of pen activity -> single-finger touch rejected
    expect(
      shouldRejectPalmTouch({
        pointerType: 'touch',
        activeTouchCount: 1,
        inputPreference: 'AUTO',
        nowMs: 1400,
        lastPenActiveMs: 1000,
      })
    ).toBe(true);

    // Exact boundary 450ms -> still rejected; 451ms -> allowed
    expect(
      shouldRejectPalmTouch({
        pointerType: 'touch',
        activeTouchCount: 1,
        inputPreference: 'AUTO',
        nowMs: 1450,
        lastPenActiveMs: 1000,
      })
    ).toBe(true);
    expect(
      shouldRejectPalmTouch({
        pointerType: 'touch',
        activeTouchCount: 1,
        inputPreference: 'AUTO',
        nowMs: 1451,
        lastPenActiveMs: 1000,
      })
    ).toBe(false);

    // PEN_FIRST rejects single-finger touch regardless of timestamp
    expect(
      shouldRejectPalmTouch({
        pointerType: 'touch',
        activeTouchCount: 1,
        inputPreference: 'PEN_FIRST',
        nowMs: 10_000,
        lastPenActiveMs: -Infinity,
      })
    ).toBe(true);

    // Two-finger navigation is NEVER rejected even in PEN_FIRST right after pen activity
    expect(
      shouldRejectPalmTouch({
        pointerType: 'touch',
        activeTouchCount: 2,
        inputPreference: 'PEN_FIRST',
        nowMs: 1050,
        lastPenActiveMs: 1000,
      })
    ).toBe(false);
  });

  it('computes two-finger pan delta, midpoint, and pinch scale accurately', () => {
    const res = computeTwoFingerGesture(
      { x: 100, y: 100 },
      { x: 200, y: 100 },
      { x: 70, y: 120 },
      { x: 270, y: 120 }
    );
    expect(res.isValid).toBe(true);
    expect(res.prevMidpoint).toEqual({ x: 150, y: 100 });
    expect(res.midpoint).toEqual({ x: 170, y: 120 });
    expect(res.panDelta).toEqual({ dx: 20, dy: 20 });
    expect(res.prevDistance).toBeCloseTo(100, 4);
    expect(res.currDistance).toBeCloseTo(200, 4);
    expect(res.pinchScale).toBeCloseTo(2, 4);

    // Zero distance guarded as invalid
    const invalid = computeTwoFingerGesture(
      { x: 100, y: 100 },
      { x: 100, y: 100 },
      { x: 120, y: 100 },
      { x: 120, y: 100 }
    );
    expect(invalid.isValid).toBe(false);
    expect(invalid.pinchScale).toBe(1);
  });

  it('clamps FaceContextToolbar position strictly inside viewport bounds', () => {
    const rightOverflow = clampContextToolbarPosition(1100, 400, 1194, 834, 300, 56, 10);
    expect(rightOverflow.x).toBe(884);
    expect(rightOverflow.y).toBe(400);

    const topLeftOverflow = clampContextToolbarPosition(-50, -20, 834, 1194, 300, 56, 10);
    expect(topLeftOverflow.x).toBe(10);
    expect(topLeftOverflow.y).toBe(10);

    const bottomOverflow = clampContextToolbarPosition(200, 1180, 834, 1194, 300, 56, 10);
    expect(bottomOverflow.y).toBe(1128);
  });
});

describe('useUIStore tablet modifier states', () => {
  beforeEach(() => {
    useUIStore.setState({
      isMultiSelectMode: false,
      isBoxSelectMode: false,
      inputPreference: 'AUTO',
    });
  });

  it('defaults tablet modifier flags to false and toggles cleanly', () => {
    expect(useUIStore.getState().isMultiSelectMode).toBe(false);
    expect(useUIStore.getState().isBoxSelectMode).toBe(false);

    useUIStore.getState().toggleMultiSelectMode();
    expect(useUIStore.getState().isMultiSelectMode).toBe(true);
    useUIStore.getState().setMultiSelectMode(false);
    expect(useUIStore.getState().isMultiSelectMode).toBe(false);

    useUIStore.getState().toggleBoxSelectMode();
    expect(useUIStore.getState().isBoxSelectMode).toBe(true);
    useUIStore.getState().setBoxSelectMode(false);
    expect(useUIStore.getState().isBoxSelectMode).toBe(false);
  });
});

describe('ViewportController Option A multi-touch & stylus routing', () => {
  let camera: THREE.PerspectiveCamera;
  let mockDom: ReturnType<typeof createMockDomElement>;
  let controller: ViewportController;

  beforeEach(() => {
    useUIStore.setState({ isBoxSelectMode: false, isMultiSelectMode: false });
    useSketchStore.setState({ isSketching: false });
    camera = new THREE.PerspectiveCamera(45, 1024 / 768, 0.1, 10000);
    camera.position.set(100, 100, 100);
    camera.lookAt(0, 0, 0);
    mockDom = createMockDomElement(1024, 768);
    controller = new ViewportController(camera, mockDom.el);
  });

  afterEach(() => {
    controller?.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('zooms in on pinch-spread and zooms out on pinch-close via applyTwoFingerGesture', () => {
    const initialDist = camera.position.distanceTo(controller.target);

    // Spread fingers apart -> zoom IN -> distance decreases
    const spreadOk = controller.applyTwoFingerGesture(
      { x: 462, y: 384 },
      { x: 562, y: 384 },
      { x: 412, y: 384 },
      { x: 612, y: 384 }
    );
    expect(spreadOk).toBe(true);
    const zoomedInDist = camera.position.distanceTo(controller.target);
    expect(zoomedInDist).toBeLessThan(initialDist);
    expect(zoomedInDist).toBeCloseTo(initialDist / 2, 1);

    // Pinch fingers together -> zoom OUT -> distance increases
    const pinchOk = controller.applyTwoFingerGesture(
      { x: 412, y: 384 },
      { x: 612, y: 384 },
      { x: 462, y: 384 },
      { x: 562, y: 384 }
    );
    expect(pinchOk).toBe(true);
    const zoomedOutDist = camera.position.distanceTo(controller.target);
    expect(zoomedOutDist).toBeCloseTo(initialDist, 1);
  });

  it('pans camera and target synchronously on two-finger parallel move', () => {
    const initialTarget = controller.target.clone();
    const initialPos = camera.position.clone();

    controller.applyTwoFingerGesture(
      { x: 400, y: 300 },
      { x: 500, y: 300 },
      { x: 460, y: 340 },
      { x: 560, y: 340 }
    );

    const targetDelta = controller.target.clone().sub(initialTarget);
    const camDelta = camera.position.clone().sub(initialPos);
    expect(targetDelta.length()).toBeGreaterThan(0.5);
    expect(camDelta.distanceTo(targetDelta)).toBeLessThan(1e-4);
  });

  it('orbits on single-finger drag > 10px, ignores <= 10px jitter, and yields when isBoxSelectMode is true', () => {
    const initialPos = camera.position.clone();

    // Small movement (< 10px) must NOT orbit
    mockDom.dispatch('pointerdown', { pointerType: 'touch', pointerId: 11, clientX: 400, clientY: 300 });
    mockDom.dispatchWindow('pointermove', { pointerType: 'touch', pointerId: 11, clientX: 406, clientY: 303 });
    expect(controller.isOrbiting).toBe(false);
    expect(controller.isTouchNavigating).toBe(false);
    expect(camera.position.distanceTo(initialPos)).toBeLessThan(1e-5);

    // Drag > 10px starts orbit
    mockDom.dispatchWindow('pointermove', { pointerType: 'touch', pointerId: 11, clientX: 460, clientY: 320 });
    expect(controller.isOrbiting).toBe(true);
    expect(controller.isTouchNavigating).toBe(true);
    expect(camera.position.distanceTo(initialPos)).toBeGreaterThan(1);

    mockDom.dispatchWindow('pointerup', { pointerType: 'touch', pointerId: 11, clientX: 460, clientY: 320 });
    expect(controller.isOrbiting).toBe(false);
    expect(controller.isTouchNavigating).toBe(false);
    expect(controller.lastTouchNavigationEndMs).toBeGreaterThan(0);

    // When isBoxSelectMode === true, single-finger drag must NOT orbit
    const afterOrbitPos = camera.position.clone();
    useUIStore.getState().setBoxSelectMode(true);
    mockDom.dispatch('pointerdown', { pointerType: 'touch', pointerId: 12, clientX: 300, clientY: 300 });
    mockDom.dispatchWindow('pointermove', { pointerType: 'touch', pointerId: 12, clientX: 420, clientY: 380 });
    expect(controller.isOrbiting).toBe(false);
    expect(camera.position.distanceTo(afterOrbitPos)).toBeLessThan(1e-5);
    mockDom.dispatchWindow('pointerup', { pointerType: 'touch', pointerId: 12, clientX: 420, clientY: 380 });
  });

  it('ignores 3+ finger gestures and never lets stylus pen trigger navigation', () => {
    const initialPos = camera.position.clone();
    const initialTarget = controller.target.clone();

    // Pen drag must never orbit or pan
    mockDom.dispatch('pointerdown', { pointerType: 'pen', pointerId: 20, button: 0, clientX: 300, clientY: 300 });
    mockDom.dispatchWindow('pointermove', { pointerType: 'pen', pointerId: 20, button: 0, clientX: 450, clientY: 420 });
    expect(controller.isOrbiting).toBe(false);
    expect(controller.isTouchNavigating).toBe(false);
    expect(camera.position.distanceTo(initialPos)).toBeLessThan(1e-5);
    mockDom.dispatchWindow('pointerup', { pointerType: 'pen', pointerId: 20, button: 0, clientX: 450, clientY: 420 });

    // Three-finger touch pauses navigation calculation
    mockDom.dispatch('pointerdown', { pointerType: 'touch', pointerId: 31, clientX: 200, clientY: 300 });
    mockDom.dispatch('pointerdown', { pointerType: 'touch', pointerId: 32, clientX: 300, clientY: 300 });
    mockDom.dispatch('pointerdown', { pointerType: 'touch', pointerId: 33, clientX: 400, clientY: 300 });
    expect(controller.getActiveTouchCount()).toBe(3);

    const posBefore3Move = camera.position.clone();
    const targetBefore3Move = controller.target.clone();
    mockDom.dispatchWindow('pointermove', { pointerType: 'touch', pointerId: 31, clientX: 250, clientY: 350 });
    mockDom.dispatchWindow('pointermove', { pointerType: 'touch', pointerId: 32, clientX: 350, clientY: 350 });
    expect(camera.position.distanceTo(posBefore3Move)).toBeLessThan(1e-5);
    expect(controller.target.distanceTo(targetBefore3Move)).toBeLessThan(1e-5);
    expect(controller.target.distanceTo(initialTarget)).toBeLessThan(1e-5);

    // pointercancel cleans up tracked pointers cleanly
    mockDom.dispatchWindow('pointercancel', { pointerType: 'touch', pointerId: 31 });
    mockDom.dispatchWindow('pointercancel', { pointerType: 'touch', pointerId: 32 });
    mockDom.dispatchWindow('pointercancel', { pointerType: 'touch', pointerId: 33 });
    expect(controller.getActiveTouchCount()).toBe(0);
    expect(controller.isTouchNavigating).toBe(false);
    expect(controller.isOrbiting).toBe(false);
  });

  it('keeps two-finger zoom/pan active even when sketching', () => {
    useSketchStore.setState({ isSketching: true });
    const initialDist = camera.position.distanceTo(controller.target);

    mockDom.dispatch('pointerdown', { pointerType: 'touch', pointerId: 41, clientX: 450, clientY: 384 });
    mockDom.dispatch('pointerdown', { pointerType: 'touch', pointerId: 42, clientX: 550, clientY: 384 });
    expect(controller.isTouchNavigating).toBe(true);

    mockDom.dispatchWindow('pointermove', { pointerType: 'touch', pointerId: 42, clientX: 650, clientY: 384 });
    expect(camera.position.distanceTo(controller.target)).toBeLessThan(initialDist);

    mockDom.dispatchWindow('pointerup', { pointerType: 'touch', pointerId: 41 });
    mockDom.dispatchWindow('pointerup', { pointerType: 'touch', pointerId: 42 });
    expect(controller.getActiveTouchCount()).toBe(0);
  });
});

describe('SelectionRaycaster pixelRadiusOverride & CoordinateGizmo touch hit area', () => {
  it('uses larger pixelRadiusOverride to hit an edge that smaller desktop radius misses', () => {
    const scene = new THREE.Scene();
    const raycaster = new SelectionRaycaster(scene);
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    camera.position.set(0, 0, 100);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    const payload: TransferableMeshPayload = {
      featureId: 'edge-touch-test',
      boundingBox: { min: { x: -10, y: -1, z: -1 }, max: { x: 10, y: 1, z: 1 } },
      facePositions: new Float32Array([]),
      faceNormals: new Float32Array([]),
      faceIndices: new Uint32Array([]),
      faceIdMap: new Uint32Array([]),
      edgePositions: new Float32Array([-10, 0, 0, 10, 0, 0]),
      edgeIdMap: new Uint32Array([0]),
      vertexPositions: new Float32Array([-10, 0, 0, 10, 0, 0]),
    };
    const group = createModelMeshGroup(payload);
    scene.add(group);

    // At distance 100, fov 45, viewport 800px -> ~0.1035 world units per px.
    // Offset ray slightly (~15px above the edge) so desktop 7px misses while touch 20px hits.
    const worldOffsetY = 15 * ((2 * 100 * Math.tan(THREE.MathUtils.degToRad(22.5))) / 800);
    const ndcY = worldOffsetY / (100 * Math.tan(THREE.MathUtils.degToRad(22.5)));
    const mouseNDC = new THREE.Vector2(0, ndcY);

    const desktopHit = raycaster.castRay(mouseNDC, camera, [group], 'EDGE', 800);
    expect(desktopHit).toBeNull();

    const touchHit = raycaster.castRay(
      mouseNDC,
      camera,
      [group],
      'EDGE',
      800,
      getPickPixelRadius('touch', 7)
    );
    expect(touchHit).not.toBeNull();
    expect(touchHit?.target.type).toBe('EDGE');

    raycaster.dispose();
    disposeModelGroup(group);
  });

  it('expands CoordinateGizmo hit testing for touch/tablet without changing desktop size', () => {
    const mainCam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    mainCam.position.set(100, 100, 100);
    mainCam.lookAt(0, 0, 0);

    const onAxisClick = vi.fn();
    const gizmo = new CoordinateGizmo(mainCam, { size: 96, onAxisClick });
    gizmo.updateOrientation(new THREE.Vector3(0, 0, 0));

    expect(gizmo.size).toBe(96);

    const rect = {
      left: 0,
      top: 0,
      width: 1024,
      height: 768,
      right: 1024,
      bottom: 768,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;

    // Inside expanded touch padding around origin (16 + 48 = 64, 768 - 16 - 48 = 704)
    // Slightly outside the exact origin sphere (offset by ~14px)
    const desktopHit = gizmo.handleClick(64 + 14, 704 + 14, rect);
    expect(desktopHit).toBe(false);

    const touchHit = gizmo.handleClick(64 + 14, 704 + 14, rect, { pointerType: 'touch' });
    expect(touchHit).toBe(true);
    expect(onAxisClick).toHaveBeenCalledTimes(1);

    gizmo.dispose();
  });
});
