import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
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
  extractHeadlessStepSummaries,
  HeadlessDebugDrawer,
  parseRollbackTarget,
  shouldAutoOpenHeadlessDrawer,
} from '../Dialogs/HeadlessDebugDrawer';
import { StatusBar } from '../StatusBar/StatusBar';

const REQUIRED_DRAWER_TEST_IDS = [
  'headless-debug-drawer',
  'headless-status-revision',
  'headless-drawer-close',
  'headless-manifest-summary',
  'headless-btn-copy-manifest',
  'headless-json-input',
  'headless-btn-init',
  'headless-btn-schema',
  'headless-btn-inspect',
  'headless-btn-preview',
  'headless-btn-commit',
  'headless-btn-batch',
  'headless-btn-rollback',
  'headless-btn-sync',
  'headless-btn-asm-example',
  'headless-btn-asm-schema',
  'headless-view-iso',
  'headless-view-front',
  'headless-view-back',
  'headless-view-top',
  'headless-view-bottom',
  'headless-view-left',
  'headless-view-right',
  'headless-json-output',
] as const;

describe('HeadlessDebugDrawer helpers & markup', () => {
  it('detects ?headless=1 and ?headless=true accurately', () => {
    expect(shouldAutoOpenHeadlessDrawer('?headless=1')).toBe(true);
    expect(shouldAutoOpenHeadlessDrawer('?foo=bar&headless=true')).toBe(true);
    expect(shouldAutoOpenHeadlessDrawer('headless=TRUE')).toBe(true);
    expect(shouldAutoOpenHeadlessDrawer('?headless=0')).toBe(false);
    expect(shouldAutoOpenHeadlessDrawer('?headless=false')).toBe(false);
    expect(shouldAutoOpenHeadlessDrawer('')).toBe(false);
  });

  it('parses plain revision IDs and JSON rollback payloads', () => {
    expect(parseRollbackTarget('rev-0')).toBe('rev-0');
    expect(parseRollbackTarget('  rev-12  ')).toBe('rev-12');
    expect(parseRollbackTarget('{"targetRevision":"rev-2"}')).toBe('rev-2');
    expect(parseRollbackTarget('{"revision":"rev-3"}')).toBe('rev-3');
    expect(parseRollbackTarget('"rev-4"')).toBe('rev-4');
    expect(parseRollbackTarget('')).toBeNull();
    expect(parseRollbackTarget('   ')).toBeNull();
    expect(parseRollbackTarget('{"foo":"bar"}')).toBeNull();
    expect(parseRollbackTarget('{broken json')).toBeNull();
    expect(parseRollbackTarget('bad value with spaces')).toBeNull();
  });

  it('extracts per-step summaries (instanceId, mateId, DOF, errors) from batch results', () => {
    const summaries = extractHeadlessStepSummaries({
      ok: true,
      startRevision: 'rev-0',
      finalRevision: 'rev-2',
      rolledBack: false,
      results: [
        {
          ok: true,
          mode: 'COMMIT',
          commandId: 'step1_plate',
          operationType: 'ASM_INSERT',
          baseRevision: 'rev-0',
          newRevision: 'rev-1',
          rolledBack: false,
          data: { instanceId: 'prim-box-1', dof: 0 },
        },
        {
          ok: true,
          mode: 'COMMIT',
          commandId: 'step2_mate',
          operationType: 'ASM_ADD_MATE',
          baseRevision: 'rev-1',
          newRevision: 'rev-2',
          rolledBack: false,
          data: { mateId: 'mate-coincident-1', totalDof: 3 },
        },
      ],
    });
    expect(summaries).toEqual([
      {
        stepIndex: 0,
        commandId: 'step1_plate',
        operationType: 'ASM_INSERT',
        mode: 'COMMIT',
        ok: true,
        newRevision: 'rev-1',
        instanceId: 'prim-box-1',
        dof: 0,
      },
      {
        stepIndex: 1,
        commandId: 'step2_mate',
        operationType: 'ASM_ADD_MATE',
        mode: 'COMMIT',
        ok: true,
        newRevision: 'rev-2',
        mateId: 'mate-coincident-1',
        dof: 3,
      },
    ]);
  });

  it('renders nothing when closed by default', () => {
    const html = renderToStaticMarkup(<HeadlessDebugDrawer />);
    expect(html).toBe('');
  });

  it('renders all required stable data-testid controls when open', () => {
    const html = renderToStaticMarkup(<HeadlessDebugDrawer defaultOpen />);
    for (const id of REQUIRED_DRAWER_TEST_IDS) {
      expect(html, `missing data-testid="${id}"`).toContain(`data-testid="${id}"`);
    }
  });

  it('renders compact headless drawer toggle button inside StatusBar', () => {
    const html = renderToStaticMarkup(<StatusBar />);
    expect(html).toContain('data-testid="headless-panel-toggle"');
    expect(html).toContain('MMGS');
  });
});
