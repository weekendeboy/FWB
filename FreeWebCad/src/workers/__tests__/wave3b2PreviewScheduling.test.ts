/**
 * Wave 3B-2: 統一預覽排程與 pending / in-flight 取消防過期覆蓋單元測試
 * File: FreeWebCad/src/workers/__tests__/wave3b2PreviewScheduling.test.ts
 */

import * as Comlink from 'comlink';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { FeatureNode, PadFeature } from '../../types/features';
import type { CADWorkerAPI, TransferableMeshPayload } from '../../types/worker-rpc';
import { WorkerPool, workerPool } from '../workerPool';
import { useCadStore } from '../../store/useCadStore';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDoc(id = 'doc-3b2'): DocumentTree {
  return {
    id,
    name: `Part-${id}`,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body',
        tipFeatureId: null,
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        features: [],
      },
    ],
  };
}

function makePadFeature(id: string, depth: number): PadFeature {
  return {
    id,
    name: `Pad-${depth}`,
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    depth,
    isSymmetric: false,
    isReversed: false,
  };
}

function makePayload(featureId: string, maxX: number): TransferableMeshPayload {
  return {
    featureId,
    bodyKind: 'SOLID',
    facePositions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 1, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: maxX, y: 1, z: 1 },
    },
  };
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Wave 3B-2: WorkerPool preview scheduling telemetry & cancellation', () => {
  it('collapses same-tick burst, cancels queued pending preview before Worker, and discards stale in-flight result', async () => {
    const dispatchedDepths: number[] = [];
    const deferreds: Array<Deferred<TransferableMeshPayload | null>> = [];

    const mockWorker = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null,
    } as unknown as Worker;

    const mockRemote = {
      initKernel: vi.fn(async () => true),
      generateFeaturePreview: vi.fn(
        async (_doc: DocumentTree, feat: FeatureNode) => {
          const pad = feat as PadFeature;
          dispatchedDepths.push(pad.depth);
          const d = createDeferred<TransferableMeshPayload | null>();
          deferreds.push(d);
          return d.promise;
        }
      ),
      [Comlink.releaseProxy]: vi.fn(),
    } as unknown as Comlink.Remote<CADWorkerAPI>;

    const pool = new WorkerPool({
      createCADWorker: () => mockWorker,
      wrapWorker: () => mockRemote,
      shellSandboxEnabled: false,
    });
    const doc = makeDoc();

    // 1. Burst 5 calls in same tick -> only #5 enters Worker
    const burst = [10, 20, 30, 40, 50].map((d) =>
      pool.scheduleFeaturePreview(doc, makePadFeature(`p-${d}`, d))
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(dispatchedDepths).toEqual([50]);

    // 2. While #5 is in-flight, queue #6 and immediately cancel pending previews
    const queued6 = pool.scheduleFeaturePreview(doc, makePadFeature('p-60', 60));
    pool.cancelPendingPreviews();

    // #5 resolves late -> discarded (null), #6 never enters Worker
    deferreds[0].resolve(makePayload('p-50', 50));
    const results = await Promise.all([...burst, queued6]);
    expect(results.every((r) => r === null)).toBe(true);
    expect(dispatchedDepths).toEqual([50]);

    const stats1 = pool.getPreviewDispatchStats();
    expect(stats1.requestedCount).toBe(6);
    expect(stats1.cancelledPendingCount).toBe(5);
    expect(stats1.workerDispatchedCount).toBe(1);
    expect(stats1.staleDiscardedCount).toBe(1);
    expect(stats1.cancelCallsCount).toBe(1);
    expect(stats1.failedCount).toBe(0);

    // 3. New preview #7 enters Worker, then #8 supersedes #7 while #7 is still in-flight
    const p7 = pool.scheduleFeaturePreview(doc, makePadFeature('p-70', 70));
    await Promise.resolve();
    await Promise.resolve();
    expect(dispatchedDepths).toEqual([50, 70]);

    const p8 = pool.scheduleFeaturePreview(doc, makePadFeature('p-80', 80));
    deferreds[1].resolve(makePayload('p-70', 70));
    expect(await p7).toBeNull();
    for (let i = 0; i < 6; i += 1) {
      await Promise.resolve();
    }
    expect(dispatchedDepths).toEqual([50, 70, 80]);
    deferreds[2].resolve(makePayload('p-80', 80));

    const r8 = await p8;
    expect(r8?.boundingBox.max.x).toBe(80);

    const stats2 = pool.getPreviewDispatchStats();
    expect(stats2.requestedCount).toBe(8);
    expect(stats2.workerDispatchedCount).toBe(3);
    expect(stats2.staleDiscardedCount).toBe(2);
    expect(stats2.failedCount).toBe(0);
  });
});

describe('Wave 3B-2: useFeaturePreviewSession lifecycle & stale-result guards', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    vi.useFakeTimers();
    workerPool.resetPreviewDispatchStats();
    useCadStore.getState().setPreviewMeshPayload(null);
    (globalThis as { window: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window: unknown }).window = originalWindow;
    }
  });

  async function mountHookHarness() {
    vi.resetModules();
    const refs: Array<{ current: unknown }> = [];
    const cleanups: Array<() => void> = [];
    const effects: Array<() => void | (() => void)> = [];
    let refCursor = 0;
    let effectCursor = 0;
    let memoValue: unknown = undefined;

    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react')>('react');
      return {
        ...actual,
        useRef: (initial: unknown) => {
          const idx = refCursor++;
          if (!refs[idx]) refs[idx] = { current: initial };
          return refs[idx];
        },
        useCallback: <T,>(fn: T) => fn,
        useMemo: <T,>(fn: () => T) => {
          if (memoValue === undefined) memoValue = fn();
          return memoValue as T;
        },
        useEffect: (fn: () => void | (() => void)) => {
          const idx = effectCursor++;
          if (!effects[idx]) {
            effects[idx] = fn;
          }
        },
      };
    });

    const { useFeaturePreviewSession } = await import('../../ui/LeftPanel/useFeaturePreviewSession');
    const { workerPool: mockedPool } = await import('../workerPool');
    const { useCadStore: mockedStore } = await import('../../store/useCadStore');
    const session = useFeaturePreviewSession();
    const runMountEffects = () => {
      cleanups.length = 0;
      for (const eff of effects) {
        const ret = eff();
        if (typeof ret === 'function') cleanups.push(ret);
      }
    };
    const unmount = () => {
      for (const c of cleanups) c();
      cleanups.length = 0;
    };
    runMountEffects();
    return { session, runMountEffects, unmount, pool: mockedPool, store: mockedStore };
  }

  it('debounces rapid schedule calls and ignores stale in-flight payload after beginCommit / cancel / unmount', async () => {
    const h = await mountHookHarness();
    const doc = makeDoc();

    const firstDeferred = createDeferred<TransferableMeshPayload | null>();
    const scheduleSpy = vi
      .spyOn(h.pool, 'scheduleFeaturePreview')
      .mockReturnValueOnce(firstDeferred.promise);
    const cancelSpy = vi.spyOn(h.pool, 'cancelPendingPreviews').mockImplementation(() => {});

    const onResult = vi.fn();
    const onError = vi.fn();

    // 1. Rapid edits within debounce window collapse to a single Worker call
    const cleanup1 = h.session.schedule(doc, () => makePadFeature('p1', 10), {
      debounceMs: 120,
      onResult,
      onError,
    });
    vi.advanceTimersByTime(60);
    cleanup1();
    h.session.schedule(doc, () => makePadFeature('p2', 20), {
      debounceMs: 120,
      onResult,
      onError,
    });
    vi.advanceTimersByTime(119);
    expect(scheduleSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(scheduleSpy).toHaveBeenCalledTimes(1);
    expect((scheduleSpy.mock.calls[0][1] as PadFeature).depth).toBe(20);

    // 2. beginCommit while in-flight cancels Worker and discards late non-null payload
    h.session.beginCommit();
    expect(cancelSpy).toHaveBeenCalled();
    firstDeferred.resolve(makePayload('p2', 20));
    await Promise.resolve();
    await Promise.resolve();
    expect(onResult).not.toHaveBeenCalled();
    expect(h.store.getState().previewMeshPayload).toBeNull();

    // 3. After endCommit (stay-open failure recovery), preview works again
    const secondDeferred = createDeferred<TransferableMeshPayload | null>();
    scheduleSpy.mockReturnValueOnce(secondDeferred.promise);
    h.session.endCommit();
    h.session.schedule(doc, () => makePadFeature('p3', 30), {
      debounceMs: 100,
      onResult: (p) => h.store.getState().setPreviewMeshPayload(p),
      onError,
    });
    vi.advanceTimersByTime(100);
    secondDeferred.resolve(makePayload('p3', 30));
    await Promise.resolve();
    await Promise.resolve();
    expect(h.store.getState().previewMeshPayload?.boundingBox.max.x).toBe(30);

    // 4. Unmount while preview is in-flight clears mesh, cancels Worker, and discards late payload
    const thirdDeferred = createDeferred<TransferableMeshPayload | null>();
    scheduleSpy.mockReturnValueOnce(thirdDeferred.promise);
    h.session.schedule(doc, () => makePadFeature('p4', 40), {
      debounceMs: 100,
      onResult: (p) => h.store.getState().setPreviewMeshPayload(p),
      onError,
    });
    vi.advanceTimersByTime(100);
    h.unmount();
    expect(h.store.getState().previewMeshPayload).toBeNull();
    thirdDeferred.resolve(makePayload('p4', 40));
    await Promise.resolve();
    await Promise.resolve();
    expect(h.store.getState().previewMeshPayload).toBeNull();
    expect(onError).not.toHaveBeenCalled();

    // 5. React 19 StrictMode simulated remount re-enables mountedRef
    h.runMountEffects();
    const fourthDeferred = createDeferred<TransferableMeshPayload | null>();
    scheduleSpy.mockReturnValueOnce(fourthDeferred.promise);
    h.session.schedule(doc, () => makePadFeature('p5', 50), {
      debounceMs: 80,
      onResult: (p) => h.store.getState().setPreviewMeshPayload(p),
      onError,
    });
    vi.advanceTimersByTime(80);
    fourthDeferred.resolve(makePayload('p5', 50));
    await Promise.resolve();
    await Promise.resolve();
    expect(h.store.getState().previewMeshPayload?.boundingBox.max.x).toBe(50);

    // 6. Genuine null (seq unchanged) passes through; externally cancelled null (seq changed) is dropped
    const realNullDeferred = createDeferred<TransferableMeshPayload | null>();
    const extCancelNullDeferred = createDeferred<TransferableMeshPayload | null>();
    const nullResults: Array<TransferableMeshPayload | null> = [];
    scheduleSpy.mockReturnValueOnce(realNullDeferred.promise);
    h.session.schedule(doc, () => makePadFeature('p6', 60), {
      debounceMs: 50,
      onResult: (p) => nullResults.push(p),
    });
    vi.advanceTimersByTime(50);
    realNullDeferred.resolve(null);
    await Promise.resolve();
    await Promise.resolve();
    expect(nullResults).toEqual([null]);

    let fakeSeq = h.pool.getLatestPreviewSeq();
    vi.spyOn(h.pool, 'getLatestPreviewSeq').mockImplementation(() => fakeSeq);
    scheduleSpy.mockReturnValueOnce(extCancelNullDeferred.promise);
    h.session.schedule(doc, () => makePadFeature('p7', 70), {
      debounceMs: 50,
      onResult: (p) => nullResults.push(p),
    });
    vi.advanceTimersByTime(50);
    fakeSeq += 1;
    extCancelNullDeferred.resolve(null);
    await Promise.resolve();
    await Promise.resolve();
    expect(nullResults).toEqual([null]);
  });
});

describe('Wave 3B-2: static architecture guard', () => {
  it('ensures zero direct generateFeaturePreview() calls remain under src/ui/LeftPanel/', () => {
    const leftPanelDir = path.resolve(__dirname, '../../ui/LeftPanel');
    const files = walkFiles(leftPanelDir);
    expect(files.length).toBeGreaterThan(20);
    const violations: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, 'utf8');
      const lines = content.split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/generateFeaturePreview\s*\(/.test(line)) {
          violations.push(`${path.relative(leftPanelDir, file)}:${idx + 1}: ${line.trim()}`);
        }
      });
    }
    expect(violations).toEqual([]);
  });
});
