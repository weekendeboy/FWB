import React from 'react';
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

import { renderToStaticMarkup } from 'react-dom/server';
import { MATE_POPUP_OVERLAY_HANDLERS, MatePopupToolbar } from '../MatePopupToolbar';
import { isEventFromViewportOverlay } from '../hooks/useViewportPointerInteraction';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { IDENTITY_MATRIX4X4 } from '../../utils/assemblyMath';
import type { AssemblyDatumEntity, MateTarget } from '../../types/assembly';

function makePlanarTarget(instanceId: string, faceIndex: number, normal: [number, number, number]): MateTarget {
  const datum: AssemblyDatumEntity = {
    id: `${instanceId}:FACE:${faceIndex}`,
    subType: 'FACE',
    kind: 'PLANE',
    localIndex: faceIndex,
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: normal[0], y: normal[1], z: normal[2] },
    areaOrLength: 100,
    subShapeRef: {
      persistentId: `${instanceId}:FACE:${faceIndex}`,
      sourceFeatureId: instanceId,
      subType: 'FACE',
      localIndex: faceIndex,
      fingerprint: {
        areaOrLength: 100,
        centroid: { x: 0, y: 0, z: 0 },
        normalOrDirection: { x: normal[0], y: normal[1], z: normal[2] },
        adjacentSubShapeHashes: [],
      },
    },
  };
  return {
    instanceId,
    instancePath: [instanceId],
    partId: instanceId,
    subShapeRef: datum.subShapeRef,
    cachedLocalDatum: datum,
  };
}

describe('MatePopupToolbar click-through protection', () => {
  beforeEach(() => {
    const store = useAssemblyStore.getState();
    store.resetAssembly();
    useAssemblyStore.setState({
      isAssemblyMode: true,
      instances: {
        plate: {
          instanceId: 'plate',
          partDocumentId: 'part-plate',
          name: 'Plate',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          transformMatrix: IDENTITY_MATRIX4X4,
          isFixed: true,
          isSuppressed: false,
        },
        block: {
          instanceId: 'block',
          partDocumentId: 'part-block',
          name: 'Block',
          placement: { position: { x: 90, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          transformMatrix: IDENTITY_MATRIX4X4,
          isFixed: false,
          isSuppressed: false,
        },
      },
      pendingMateTargets: [
        makePlanarTarget('plate', 0, [1, 0, 0]),
        makePlanarTarget('block', 1, [-1, 0, 0]),
      ],
      matePopupPos: { x: 240, y: 180 },
    });
  });

  it('renders MatePopupToolbar with data-viewport-overlay="true" when 2/2 targets are selected', () => {
    const html = renderToStaticMarkup(React.createElement(MatePopupToolbar));
    expect(html).toContain('data-testid="mate-popup-toolbar"');
    expect(html).toContain('data-viewport-overlay="true"');
    expect(html).toContain('data-testid="mate-popup-type-COINCIDENT"');
    expect(html).toContain('data-testid="mate-popup-type-PARALLEL"');
  });

  it('stops propagation for all pointer and mouse events including pointerup so clicks never penetrate to canvas', () => {
    const requiredHandlers = [
      'onPointerDown',
      'onPointerUp',
      'onPointerMove',
      'onPointerCancel',
      'onMouseDown',
      'onMouseUp',
      'onClick',
    ] as const;

    const capturedEvents: string[] = [];
    for (const handlerName of requiredHandlers) {
      const handler = MATE_POPUP_OVERLAY_HANDLERS[handlerName];
      expect(typeof handler, `Missing ${handlerName} on MatePopupToolbar`).toBe('function');
      const stopPropagation = vi.fn(() => {
        capturedEvents.push(handlerName);
      });
      handler({ stopPropagation } as unknown as React.PointerEvent);
      expect(stopPropagation).toHaveBeenCalledTimes(1);
    }

    expect(capturedEvents).toEqual([...requiredHandlers]);
    // Selection remains intact at 2/2
    expect(useAssemblyStore.getState().pendingMateTargets).toHaveLength(2);
  });

  it('isEventFromViewportOverlay detects overlay targets and ignores canvas targets', () => {
    const popupButton = {
      closest: (sel: string) =>
        sel.includes('mate-popup-toolbar') || sel.includes('data-viewport-overlay="true"')
          ? { id: 'mate-popup' }
          : null,
    } as unknown as EventTarget;
    const canvasEl = {
      closest: () => null,
    } as unknown as EventTarget;

    expect(isEventFromViewportOverlay(popupButton)).toBe(true);
    expect(isEventFromViewportOverlay(canvasEl)).toBe(false);
    expect(isEventFromViewportOverlay(null)).toBe(false);
  });
});
