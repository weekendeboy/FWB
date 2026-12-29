import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useSketchStore } from '../useSketchStore';
import { useCadStore } from '../useCadStore';
import { workerPool } from '../../workers/workerPool';
import { tryStartSketch } from '../../ui/CommandManager/sketchRibbon/sketchStarter';
import type { SketchSolveResult } from '../../types/sketch';
import type { SketchWorkerAPI } from '../../types/worker-rpc';
import type * as Comlink from 'comlink';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeEmptySolveResult(): SketchSolveResult {
  return {
    status: 'FULLY_CONSTRAINED',
    dof: 0,
    entities: {},
    conflictingConstraints: [],
    redundantConstraints: [],
    entityDofMap: {},
  };
}

describe('Wave 3A: real useSketchStore.isSolving & reduced-motion sketch start', () => {
  beforeEach(() => {
    useSketchStore.getState().exitSketch();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('tracks single and overlapping solveSketch calls via isSolving and resets on error', async () => {
    const d1 = createDeferred<SketchSolveResult>();
    const d2 = createDeferred<SketchSolveResult>();
    const dErr = createDeferred<SketchSolveResult>();
    const solveMock = vi
      .fn<() => Promise<SketchSolveResult>>()
      .mockReturnValueOnce(d1.promise)
      .mockReturnValueOnce(d2.promise)
      .mockReturnValueOnce(dErr.promise);

    vi.spyOn(workerPool, 'getSketchWorker').mockReturnValue({
      solveSketch: solveMock,
    } as unknown as Comlink.Remote<SketchWorkerAPI>);

    expect(useSketchStore.getState().isSolving).toBe(false);

    // Overlapping concurrent solves
    const p1 = useSketchStore.getState().solveSketch();
    expect(useSketchStore.getState().isSolving).toBe(true);

    const p2 = useSketchStore.getState().solveSketch();
    expect(useSketchStore.getState().isSolving).toBe(true);

    d1.resolve(makeEmptySolveResult());
    await p1;
    expect(useSketchStore.getState().isSolving).toBe(true);

    d2.resolve(makeEmptySolveResult());
    await p2;
    expect(useSketchStore.getState().isSolving).toBe(false);

    // Error path must still clear isSolving
    const consoleErrSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const p3 = useSketchStore.getState().solveSketch();
    expect(useSketchStore.getState().isSolving).toBe(true);

    dErr.reject(new Error('solver failure'));
    // In Node (no Worker global), solveSketch returns fallback gracefully; either way isSolving must clear
    await p3.catch(() => {});
    expect(useSketchStore.getState().isSolving).toBe(false);
    consoleErrSpy.mockRestore();
  });

  it('dispatches Ctrl+8 via queueMicrotask when prefers-reduced-motion: reduce matches', async () => {
    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevKeyboardEvent = (globalThis as { KeyboardEvent?: unknown }).KeyboardEvent;
    const dispatched: Array<{ type: string; key?: string; ctrlKey?: boolean }> = [];

    class MockKeyboardEvent {
      public readonly type: string;
      public readonly key?: string;
      public readonly ctrlKey?: boolean;
      constructor(type: string, init?: { key?: string; ctrlKey?: boolean }) {
        this.type = type;
        this.key = init?.key;
        this.ctrlKey = init?.ctrlKey;
      }
    }

    const mockWin = {
      matchMedia: vi.fn((query: string) => ({
        matches: query === '(prefers-reduced-motion: reduce)',
      })),
      dispatchEvent: vi.fn((ev: { type: string; key?: string; ctrlKey?: boolean }) => {
        dispatched.push(ev);
        return true;
      }),
    };

    (globalThis as { window?: unknown }).window = mockWin;
    (globalThis as { KeyboardEvent?: unknown }).KeyboardEvent = MockKeyboardEvent;

    try {
      useCadStore.setState({
        selectedIds: ['plane-front'],
        selectedSubShapes: [],
        meshPayloads: [],
      });

      const started = tryStartSketch('SELECT');
      expect(started).toBe(true);
      // Not fired synchronously, but fires on next microtask (no 50ms timer!)
      expect(dispatched.length).toBe(0);

      await Promise.resolve();
      expect(dispatched.length).toBe(1);
      expect(dispatched[0].key).toBe('8');
      expect(dispatched[0].ctrlKey).toBe(true);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
      (globalThis as { KeyboardEvent?: unknown }).KeyboardEvent = prevKeyboardEvent;
    }
  });
});
