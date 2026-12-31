/**
 * 平板 3D 點面診斷開關、ViewportController stopPropagation 清理與直向 HUD 防遮擋回歸測試
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StateCreator, StoreApi, UseBoundStore } from 'zustand';
import * as THREE from 'three';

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

import { ViewportController } from '../../viewport/ViewportController';
import { StatusBar } from '../StatusBar/StatusBar';
import { ConfirmationCorner } from '../../viewport/ConfirmationCorner';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useMeasureStore } from '../../store/useMeasureStore';
import {
  clearFacePickDiagLog,
  getFacePickDiagLog,
  isFacePickDebugEnabled,
  logFacePickDiag,
} from '../../viewport/interaction/facePickDiagnostics';

type EventHandler = (ev: Event) => void;

class MiniEventTarget {
  private listeners: Map<string, Set<{ fn: EventHandler; capture: boolean }>> = new Map();

  addEventListener(type: string, fn: EventHandler, options?: boolean | AddEventListenerOptions): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add({ fn, capture });
  }

  removeEventListener(type: string, fn: EventHandler, options?: boolean | AddEventListenerOptions): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const set = this.listeners.get(type);
    if (!set) return;
    for (const entry of set) {
      if (entry.fn === fn && entry.capture === capture) {
        set.delete(entry);
      }
    }
  }

  emit(type: string, ev: Event, capture: boolean): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const entry of Array.from(set)) {
      if (entry.capture === capture) {
        entry.fn(ev);
      }
    }
  }
}

describe('Tablet Face-Pick Diagnostics, ViewportController Cleanup & Portrait HUD Regression', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    useUIStore.setState({
      layoutMode: 'TABLET_PORTRAIT',
      inputPreference: 'AUTO',
      isWaitingForSketchPlane: false,
      activeDialog: null,
      activePropertyManager: null,
      isLeftDrawerOpen: false,
      isBoxSelectMode: false,
      isMultiSelectMode: false,
      confirmationCornerPos: null,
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
    });
  });

  afterEach(() => {
    globalThis.window = originalWindow;
    vi.restoreAllMocks();
  });

  it('keeps face-pick diagnostics completely silent unless debug flag is enabled', () => {
    const storageMap = new Map<string, string>();
    const fakeWindow = Object.assign(new MiniEventTarget(), {
      __FWC_DEBUG_PICK__: false,
      location: { search: '' },
      localStorage: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => storageMap.set(k, v),
        removeItem: (k: string) => storageMap.delete(k),
      },
    });
    globalThis.window = fakeWindow as unknown as Window & typeof globalThis;
    clearFacePickDiagLog();

    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});

    expect(isFacePickDebugEnabled()).toBe(false);
    logFacePickDiag({ stage: 'pointerdown', pointerType: 'touch', outcome: 'armed_for_pick' });
    expect(getFacePickDiagLog()).toHaveLength(0);
    expect(infoSpy).not.toHaveBeenCalled();

    // Enable via localStorage flag
    storageMap.set('fwc_debug_pick', '1');
    expect(isFacePickDebugEnabled()).toBe(true);
    logFacePickDiag({
      stage: 'raycast',
      pointerType: 'touch',
      activeTouchCount: 1,
      selectionMode: 'FACE',
      raycastHit: { id: 'pad-1:Face:1', type: 'FACE', subIndex: 1, distance: 105 },
    });
    expect(getFacePickDiagLog()).toHaveLength(1);
    expect(getFacePickDiagLog()[0].raycastHit?.id).toBe('pad-1:Face:1');
    expect(infoSpy).toHaveBeenCalledTimes(1);

    // Query-param activation also works
    storageMap.delete('fwc_debug_pick');
    fakeWindow.location.search = '?debugPick=1';
    expect(isFacePickDebugEnabled()).toBe(true);
  });

  it('cleans up ViewportController activeTouchPointers via capture macrotask even when child overlay stops pointerup propagation', async () => {
    const fakeWindow = Object.assign(new MiniEventTarget(), {
      matchMedia: () => ({ matches: false }),
    });
    globalThis.window = fakeWindow as unknown as Window & typeof globalThis;

    const domEl = Object.assign(new MiniEventTarget(), {
      clientWidth: 400,
      clientHeight: 400,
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
    });

    const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 1000);
    const controller = new ViewportController(cam, domEl as unknown as HTMLElement);

    try {
      const downEv = {
        pointerType: 'touch',
        pointerId: 77,
        clientX: 100,
        clientY: 100,
        button: 0,
        preventDefault: vi.fn(),
      } as unknown as Event;
      domEl.emit('pointerdown', downEv, false);
      expect(controller.getActiveTouchCount()).toBe(1);

      // Child overlay called stopPropagation(): ONLY window capture receives pointerup (bubble never fires!)
      const upEv = {
        pointerType: 'touch',
        pointerId: 77,
        clientX: 100,
        clientY: 100,
        button: 0,
      } as unknown as Event;
      fakeWindow.emit('pointerup', upEv, true);

      // Synchronously still 1 so React bubble handlers read accurate activeTouchCount
      expect(controller.getActiveTouchCount()).toBe(1);

      // After macrotask turn, capture fallback cleans up leaked pointerId cleanly
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(controller.getActiveTouchCount()).toBe(0);
    } finally {
      controller.dispose();
    }
  });

  it('renders 2-row wrapping StatusBar in TABLET_PORTRAIT so full prompt never collides with fx button', () => {
    const longPrompt = '請直接點選 3D 模型平坦表面（或基準面）以建立草圖，若未命中將顯示警告提示';
    useUIStore.setState({
      layoutMode: 'TABLET_PORTRAIT',
      statusMessage: longPrompt,
      statusSeverity: 'warning',
    });

    const html = renderToStaticMarkup(React.createElement(StatusBar));

    expect(html).toContain('data-testid="status-bar-portrait"');
    expect(html).toContain('flex-col');
    expect(html).toContain('whitespace-normal');
    expect(html).toContain(longPrompt);
    expect(html).toContain('>fx<');
    // Prompt appears in top row BEFORE the bottom row containing fx
    expect(html.indexOf(longPrompt)).toBeLessThan(html.indexOf('>fx<'));
  });

  it('hides ConfirmationCorner on TABLET_PORTRAIT while left drawer is open so panel header titles are never occluded', () => {
    useUIStore.setState({
      layoutMode: 'TABLET_PORTRAIT',
      activePropertyManager: { title: '伸長填料 (Extrude Boss/Base)', featureType: 'PAD' },
      isLeftDrawerOpen: true,
      confirmationCornerPos: null,
    });

    const hiddenHtml = renderToStaticMarkup(React.createElement(ConfirmationCorner));
    expect(hiddenHtml).toBe('');

    // Closing drawer restores ConfirmationCorner
    useUIStore.setState({ isLeftDrawerOpen: false });
    const visibleHtml = renderToStaticMarkup(React.createElement(ConfirmationCorner));
    expect(visibleHtml).toContain('aria-label="確認角落"');
    expect(visibleHtml).toContain('data-testid="confirmation-corner-confirm"');
  });
});
