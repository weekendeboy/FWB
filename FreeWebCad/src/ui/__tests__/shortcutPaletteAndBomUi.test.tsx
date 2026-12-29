import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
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

import { ShortcutPalette } from '../../viewport/ShortcutPalette';
import { AssemblyBomModal } from '../Dialogs/AssemblyBomModal';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { placementToMatrix4x4 } from '../../utils/assemblyMath';

describe('Task 4.12 & 4.14 UI: ShortcutPalette & AssemblyBomModal', () => {
  beforeEach(() => {
    useUIStore.getState().closeShortcutBar();
    useUIStore.getState().closeDialog();
    useSketchStore.setState({ isSketching: false });
    useAssemblyStore.getState().createNewAssembly('UiTestAsm');
    useAssemblyStore.getState().setAssemblyMode(false);
  });

  it('renders ShortcutPalette in PART, SKETCH, and ASSEMBLY contexts', () => {
    // Hidden by default
    expect(renderToStaticMarkup(React.createElement(ShortcutPalette))).toBe('');

    useUIStore.getState().toggleShortcutBar({ x: 300, y: 200 });
    const partHtml = renderToStaticMarkup(React.createElement(ShortcutPalette));
    expect(partHtml).toContain('data-context="PART"');
    expect(partHtml).toContain('拉伸長料');

    useAssemblyStore.getState().setAssemblyMode(true);
    const asmHtml = renderToStaticMarkup(React.createElement(ShortcutPalette));
    expect(asmHtml).toContain('data-context="ASSEMBLY"');
    expect(asmHtml).toContain('BOM 表');

    useSketchStore.setState({ isSketching: true });
    const sketchHtml = renderToStaticMarkup(React.createElement(ShortcutPalette));
    expect(sketchHtml).toContain('data-context="SKETCH"');
    expect(sketchHtml).toContain('結束草圖');
  });

  it('renders AssemblyBomModal when BOM dialog is open', () => {
    expect(renderToStaticMarkup(React.createElement(AssemblyBomModal))).toBe('');

    const store = useAssemblyStore.getState();
    store.registerPrototype({
      partId: 'plate',
      contentHash: 'h-plate',
      name: 'TopPlate',
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
      entityCatalog: [],
    });
    store.insertInstance({
      instanceId: 'p1',
      partDocumentId: 'plate',
      contentHash: 'h-plate',
      name: 'TopPlate-1',
      placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      transformMatrix: placementToMatrix4x4({
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      }),
      isFixed: true,
    });
    useUIStore.getState().openDialog('BOM');

    const html = renderToStaticMarkup(React.createElement(AssemblyBomModal));
    expect(html).toContain('assembly-bom-modal');
    expect(html).toContain('TopPlate');
  });
});
