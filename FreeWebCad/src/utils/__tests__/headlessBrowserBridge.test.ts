import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Comlink from 'comlink';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import type { DocumentTree } from '../../types/document';
import type {
  HeadlessAuditLogEntry,
  HeadlessBatchResult,
  HeadlessModelInspection,
  HeadlessRollbackResult,
  HeadlessTransactionResult,
} from '../../types/headless';
import type {
  HeadlessCameraView,
  HeadlessOrientationEventDetail,
} from '../../types/headlessBridge';
import type { ViewOrientation } from '../../types/viewport';
import type { CADWorkerAPI } from '../../types/worker-rpc';
import { AI_COMMAND_JSON_SCHEMA } from '../../workers/cad/headless/commandSchema';
import { WorkerPool } from '../../workers/workerPool';
import {
  createBlankDocument,
  createHeadlessBrowserBridge,
  installHeadlessBrowserBridge,
  mapHeadlessCameraView,
  uninstallHeadlessBrowserBridge,
  type HeadlessBridgeCadStoreLike,
  type HeadlessBridgeCadStoreState,
  type HeadlessBridgeSketchStoreLike,
  type HeadlessBridgeUIStoreLike,
  type HeadlessBridgeWorkerPoolLike,
  type HeadlessCADWorkerRPC,
} from '../headlessBrowserBridge';

function createMockWorkerInstance(): Worker {
  return {
    postMessage: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    terminate: vi.fn(),
    onerror: null,
  } as unknown as Worker;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createMockCadStore(options?: {
  initialRecomputeVersion?: number;
  onSetDocument?: (
    doc: DocumentTree | null,
    emit: (patch: Partial<Pick<HeadlessBridgeCadStoreState, 'isRecomputing' | 'recomputeVersion'>>) => void
  ) => void;
}): {
  store: HeadlessBridgeCadStoreLike;
  getLastDocument: () => DocumentTree | null;
  getSubscriberCount: () => number;
  setDocumentSpy: ReturnType<typeof vi.fn>;
} {
  let currentDoc: DocumentTree | null = null;
  let isRecomputing = false;
  let recomputeVersion = options?.initialRecomputeVersion ?? 0;
  const listeners = new Set<(state: HeadlessBridgeCadStoreState) => void>();

  const notify = (): void => {
    const snapshot = getState();
    for (const listener of Array.from(listeners)) {
      listener(snapshot);
    }
  };

  const emit = (
    patch: Partial<Pick<HeadlessBridgeCadStoreState, 'isRecomputing' | 'recomputeVersion'>>
  ): void => {
    if (patch.isRecomputing !== undefined) {
      isRecomputing = patch.isRecomputing;
    }
    if (patch.recomputeVersion !== undefined) {
      recomputeVersion = patch.recomputeVersion;
    }
    notify();
  };

  const setDocumentSpy = vi.fn((doc: DocumentTree | null) => {
    currentDoc = doc;
    recomputeVersion = 0;
    isRecomputing = false;
    notify();
    options?.onSetDocument?.(doc, emit);
  });

  const getState = (): HeadlessBridgeCadStoreState => ({
    isRecomputing,
    recomputeVersion,
    setDocument: setDocumentSpy,
  });

  const store: HeadlessBridgeCadStoreLike = {
    getState,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    store,
    getLastDocument: () => currentDoc,
    getSubscriberCount: () => listeners.size,
    setDocumentSpy,
  };
}

function createMockSketchAndUIStores(initialSketching = false): {
  sketchStore: HeadlessBridgeSketchStoreLike;
  uiStore: HeadlessBridgeUIStoreLike;
  exitSketchSpy: ReturnType<typeof vi.fn>;
  setActiveSketchIdSpy: ReturnType<typeof vi.fn>;
  isSketching: () => boolean;
  getActiveSketchId: () => string | null;
} {
  let sketching = initialSketching;
  let activeSketchId: string | null = initialSketching ? 'sketch-1' : null;

  const exitSketchSpy = vi.fn(() => {
    sketching = false;
  });
  const setActiveSketchIdSpy = vi.fn((id: string | null) => {
    activeSketchId = id;
  });

  return {
    sketchStore: {
      getState: () => ({
        isSketching: sketching,
        exitSketch: exitSketchSpy,
      }),
    },
    uiStore: {
      getState: () => ({
        activeSketchId,
        setActiveSketchId: setActiveSketchIdSpy,
      }),
    },
    exitSketchSpy,
    setActiveSketchIdSpy,
    isSketching: () => sketching,
    getActiveSketchId: () => activeSketchId,
  };
}

function createMockHeadlessWorker(): {
  rpc: Required<HeadlessCADWorkerRPC>;
  spies: {
    initHeadlessSession: ReturnType<typeof vi.fn>;
    inspectHeadlessModel: ReturnType<typeof vi.fn>;
    executeHeadlessCommand: ReturnType<typeof vi.fn>;
    executeHeadlessBatch: ReturnType<typeof vi.fn>;
    rollbackHeadlessSession: ReturnType<typeof vi.fn>;
    getHeadlessAuditLog: ReturnType<typeof vi.fn>;
    exportHeadlessSTEP: ReturnType<typeof vi.fn>;
    exportHeadlessSTL: ReturnType<typeof vi.fn>;
    exportHeadlessWCAD: ReturnType<typeof vi.fn>;
  };
} {
  const sampleInspection: HeadlessModelInspection = {
    revision: 'rev-1',
    bodyId: 'body-main',
    tipFeatureId: 'pad-1',
    faceCount: 6,
    edgeCount: 12,
    faces: [],
    edges: [],
    truncatedFaces: false,
    truncatedEdges: false,
  };

  const sampleTxResult: HeadlessTransactionResult = {
    ok: true,
    mode: 'COMMIT',
    commandId: 'cmd-1',
    baseRevision: 'rev-0',
    newRevision: 'rev-1',
    featureId: 'pad-1',
    rolledBack: false,
  };

  const sampleBatchResult: HeadlessBatchResult = {
    ok: true,
    startRevision: 'rev-0',
    finalRevision: 'rev-2',
    rolledBack: false,
    results: [sampleTxResult],
  };

  const sampleRollbackResult: HeadlessRollbackResult = {
    ok: true,
    revision: 'rev-0',
  };

  const sampleAuditLog: readonly HeadlessAuditLogEntry[] = [
    {
      seq: 1,
      timestampIso: '2026-01-01T00:00:00.000Z',
      action: 'INIT',
      baseRevision: 'rev-0',
      newRevision: 'rev-0',
      ok: true,
      rolledBack: false,
      durationMs: 1,
    },
  ];

  const stepBytes = new Uint8Array([0x49, 0x53, 0x4f, 0x2d, 0x31, 0x30, 0x33, 0x30, 0x33]);
  const stlBytes = new Uint8Array([0x53, 0x54, 0x4c, 0x00, 0x01, 0x02]);
  const wcadBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

  const spies = {
    initHeadlessSession: vi.fn(async (_doc: DocumentTree) => ({
      revision: 'rev-0',
      inspection: null as HeadlessModelInspection | null,
    })),
    inspectHeadlessModel: vi.fn(async () => sampleInspection),
    executeHeadlessCommand: vi.fn(async () => sampleTxResult),
    executeHeadlessBatch: vi.fn(async () => sampleBatchResult),
    rollbackHeadlessSession: vi.fn(async () => sampleRollbackResult),
    getHeadlessAuditLog: vi.fn(async () => sampleAuditLog),
    exportHeadlessSTEP: vi.fn(async () => stepBytes.slice().buffer),
    exportHeadlessSTL: vi.fn(async () => stlBytes.slice().buffer),
    exportHeadlessWCAD: vi.fn(async () => wcadBytes.slice().buffer),
  };

  return {
    rpc: spies as unknown as Required<HeadlessCADWorkerRPC>,
    spies,
  };
}

describe('WorkerPool.waitUntilCADReady() coalescing & retry behavior', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('coalesces concurrent initCADKernel() and waitUntilCADReady() calls into a single initKernel RPC', async () => {
    const deferred = createDeferred<boolean>();
    const initKernel = vi.fn(() => deferred.promise);
    const mockWorker = createMockWorkerInstance();

    const pool = new WorkerPool({
      createCADWorker: () => mockWorker,
      shellSandboxEnabled: false,
      wrapWorker: () =>
        ({
          initKernel,
          [Comlink.releaseProxy]: vi.fn(),
        }) as unknown as Comlink.Remote<CADWorkerAPI>,
    });

    const p1 = pool.initCADKernel();
    const p2 = pool.waitUntilCADReady();
    const p3 = pool.initCADKernel();
    const p4 = pool.waitUntilCADReady();

    expect(initKernel).toHaveBeenCalledTimes(1);
    expect(pool.isCADReady()).toBe(false);

    deferred.resolve(true);

    const results = await Promise.all([p1, p2, p3, p4]);
    expect(results).toEqual([true, true, true, true]);
    expect(pool.isCADReady()).toBe(true);
    expect(initKernel).toHaveBeenCalledTimes(1);

    // Subsequent waitUntilCADReady returns immediately without calling initKernel again
    await expect(pool.waitUntilCADReady()).resolves.toBe(true);
    expect(initKernel).toHaveBeenCalledTimes(1);

    pool.terminateCADWorker();
  });

  it('resets cadInitPromise on failure (false or rejected) and allows subsequent retry', async () => {
    const initKernel = vi
      .fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new Error('WASM fetch failed'))
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const pool = new WorkerPool({
      createCADWorker: () => createMockWorkerInstance(),
      shellSandboxEnabled: false,
      wrapWorker: () =>
        ({
          initKernel,
          [Comlink.releaseProxy]: vi.fn(),
        }) as unknown as Comlink.Remote<CADWorkerAPI>,
    });

    // Attempt 1: rejects
    await expect(pool.waitUntilCADReady()).rejects.toThrow('WASM fetch failed');
    expect(pool.isCADReady()).toBe(false);
    expect(initKernel).toHaveBeenCalledTimes(1);

    // Attempt 2: returns false
    await expect(pool.waitUntilCADReady()).resolves.toBe(false);
    expect(pool.isCADReady()).toBe(false);
    expect(initKernel).toHaveBeenCalledTimes(2);

    // Attempt 3: succeeds
    await expect(pool.waitUntilCADReady()).resolves.toBe(true);
    expect(pool.isCADReady()).toBe(true);
    expect(initKernel).toHaveBeenCalledTimes(3);

    pool.terminateCADWorker();
  });

  it('resets cadInitPromise on terminateCADWorker() and ignores stale in-flight completion', async () => {
    const firstInit = createDeferred<boolean>();
    const secondInit = createDeferred<boolean>();
    const initKernel = vi
      .fn<() => Promise<boolean>>()
      .mockReturnValueOnce(firstInit.promise)
      .mockReturnValueOnce(secondInit.promise);

    const pool = new WorkerPool({
      createCADWorker: () => createMockWorkerInstance(),
      shellSandboxEnabled: false,
      wrapWorker: () =>
        ({
          initKernel,
          [Comlink.releaseProxy]: vi.fn(),
        }) as unknown as Comlink.Remote<CADWorkerAPI>,
    });

    const p1 = pool.waitUntilCADReady();
    pool.terminateCADWorker();

    // Even if firstInit finishes after terminateCADWorker, cadReady stays false
    firstInit.resolve(true);
    await p1;
    expect(pool.isCADReady()).toBe(false);

    // New waitUntilCADReady triggers a fresh initKernel call
    const p2 = pool.waitUntilCADReady();
    expect(initKernel).toHaveBeenCalledTimes(2);
    secondInit.resolve(true);
    await expect(p2).resolves.toBe(true);
    expect(pool.isCADReady()).toBe(true);

    pool.terminateCADWorker();
  });
});

describe('headlessBrowserBridge (window.fwcHeadless)', () => {
  afterEach(() => {
    uninstallHeadlessBrowserBridge();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns an immutable deep copy from getSchema() so external mutation cannot corrupt AI_COMMAND_JSON_SCHEMA', () => {
    const { rpc } = createMockHeadlessWorker();
    const mockPool: HeadlessBridgeWorkerPoolLike = {
      isCADReady: () => true,
      waitUntilCADReady: async () => true,
      getCADWorker: () => rpc,
    };
    const bridge = createHeadlessBrowserBridge({ workerPool: mockPool });

    expect(bridge.version).toBe('1.0');

    const schemaA = bridge.getSchema();
    const schemaB = bridge.getSchema();

    expect(schemaA).toEqual(AI_COMMAND_JSON_SCHEMA);
    expect(schemaA).not.toBe(AI_COMMAND_JSON_SCHEMA);
    expect(schemaA).not.toBe(schemaB);

    // Mutate nested properties on schemaA
    (schemaA as { title: string }).title = 'MUTATED_TITLE';
    (schemaA.properties.schemaVersion as { const: string }).const = '9.9';

    expect(AI_COMMAND_JSON_SCHEMA.title).not.toBe('MUTATED_TITLE');
    expect(AI_COMMAND_JSON_SCHEMA.properties.schemaVersion.const).toBe('1.0');
    expect(bridge.getSchema().title).toBe(AI_COMMAND_JSON_SCHEMA.title);
    expect(bridge.getSchema().properties.schemaVersion.const).toBe('1.0');
  });

  it('creates standard blank DocumentTree instances with createBlankDocument()', () => {
    const doc1 = createBlankDocument();
    const doc2 = createBlankDocument('BracketPart');

    expect(doc1.name).toBe('HeadlessPart');
    expect(doc2.name).toBe('BracketPart');
    expect(doc1.id).not.toBe(doc2.id);
    expect(doc1.unit).toBe('MMGS');
    expect(doc1.rollbackIndex).toBe(-1);
    expect(doc1.activeBodyId).toBe('body-main');
    expect(doc1.bodies).toHaveLength(1);
    expect(doc1.bodies[0].tipFeatureId).toBeNull();
    expect(doc1.bodies[0].features.map((f) => f.id)).toEqual([
      'plane-front',
      'plane-top',
      'plane-right',
    ]);

    // Mutating doc1 does not mutate doc2
    doc1.bodies[0].features[0].name = 'ModifiedPlane';
    expect(doc2.bodies[0].features[0].name).not.toBe('ModifiedPlane');
  });

  it('enforces timeout in whenReady() when CAD kernel hangs', async () => {
    const neverResolves = new Promise<boolean>(() => {});
    const { rpc } = createMockHeadlessWorker();
    const mockPool: HeadlessBridgeWorkerPoolLike = {
      isCADReady: () => false,
      waitUntilCADReady: () => neverResolves,
      getCADWorker: () => rpc,
    };

    const bridge = createHeadlessBrowserBridge({ workerPool: mockPool });
    expect(bridge.isReady()).toBe(false);

    await expect(bridge.whenReady(25)).rejects.toThrow(/Timed out waiting for CAD kernel/i);
  });

  it('awaits whenReady() and delegates all 9 Headless Worker RPCs including Uint8Array export conversion', async () => {
    let ready = false;
    const { rpc, spies } = createMockHeadlessWorker();
    const waitUntilCADReady = vi.fn(async () => {
      ready = true;
      return true;
    });
    const mockPool: HeadlessBridgeWorkerPoolLike = {
      isCADReady: () => ready,
      waitUntilCADReady,
      getCADWorker: () => rpc,
    };

    const bridge = createHeadlessBrowserBridge({ workerPool: mockPool });
    expect(bridge.isReady()).toBe(false);

    // 1. init() without doc auto-creates a blank DocumentTree
    const initDefaultRes = await bridge.init();
    expect(waitUntilCADReady).toHaveBeenCalledTimes(1);
    expect(bridge.isReady()).toBe(true);
    expect(initDefaultRes.revision).toBe('rev-0');
    expect(spies.initHeadlessSession).toHaveBeenCalledTimes(1);
    const passedDefaultDoc = spies.initHeadlessSession.mock.calls[0][0] as DocumentTree;
    expect(passedDefaultDoc.unit).toBe('MMGS');
    expect(passedDefaultDoc.activeBodyId).toBe('body-main');

    // 2. init(customDoc) forwards provided DocumentTree
    const customDoc = bridge.createBlankDocument('CustomFlange');
    await bridge.init(customDoc);
    expect(spies.initHeadlessSession).toHaveBeenLastCalledWith(customDoc);

    // 3. inspect
    const inspection = await bridge.inspect('body-main', { maxFaces: 10, includeEvidence: true });
    expect(spies.inspectHeadlessModel).toHaveBeenCalledWith('body-main', {
      maxFaces: 10,
      includeEvidence: true,
    });
    expect(inspection?.faceCount).toBe(6);

    // 4. execute
    const cmd = { schemaVersion: '1.0', commandId: 'cmd-1', baseRevision: 'rev-0', mode: 'COMMIT' };
    const txRes = await bridge.execute(cmd);
    expect(spies.executeHeadlessCommand).toHaveBeenCalledWith(cmd);
    expect(txRes.ok).toBe(true);

    // 5. executeBatch
    const batchRes = await bridge.executeBatch([cmd], { atomic: true, autoChainRevision: true });
    expect(spies.executeHeadlessBatch).toHaveBeenCalledWith([cmd], {
      atomic: true,
      autoChainRevision: true,
    });
    expect(batchRes.finalRevision).toBe('rev-2');

    // 6. rollback
    const rbRes = await bridge.rollback('rev-0');
    expect(spies.rollbackHeadlessSession).toHaveBeenCalledWith('rev-0');
    expect(rbRes.ok).toBe(true);

    // 7. getAuditLog
    const auditLog = await bridge.getAuditLog();
    expect(spies.getHeadlessAuditLog).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveLength(1);
    expect(auditLog[0].action).toBe('INIT');

    // 8. exportSTEP -> Uint8Array
    const stepBytes = await bridge.exportSTEP('body-main');
    expect(spies.exportHeadlessSTEP).toHaveBeenCalledWith('body-main');
    expect(stepBytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(stepBytes)).toEqual([0x49, 0x53, 0x4f, 0x2d, 0x31, 0x30, 0x33, 0x30, 0x33]);

    // 9. exportSTL -> Uint8Array
    const stlBytes = await bridge.exportSTL('body-main', 0.05);
    expect(spies.exportHeadlessSTL).toHaveBeenCalledWith('body-main', 0.05);
    expect(stlBytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(stlBytes)).toEqual([0x53, 0x54, 0x4c, 0x00, 0x01, 0x02]);

    // 10. exportWCAD -> Uint8Array
    const wcadBytes = await bridge.exportWCAD('body-main', { includeMeshCache: true });
    expect(spies.exportHeadlessWCAD).toHaveBeenCalledWith('body-main', { includeMeshCache: true });
    expect(wcadBytes).toBeInstanceOf(Uint8Array);
    expect(Array.from(wcadBytes)).toEqual([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  });

  it('rejects RPC calls cleanly if waitUntilCADReady() resolves false', async () => {
    const { rpc, spies } = createMockHeadlessWorker();
    const mockPool: HeadlessBridgeWorkerPoolLike = {
      isCADReady: () => false,
      waitUntilCADReady: async () => false,
      getCADWorker: () => rpc,
    };

    const bridge = createHeadlessBrowserBridge({ workerPool: mockPool });
    await expect(bridge.init()).rejects.toThrow(/CAD kernel failed to initialize/i);
    expect(spies.initHeadlessSession).not.toHaveBeenCalled();
  });

  it('installHeadlessBrowserBridge() and uninstallHeadlessBrowserBridge() safely mount and clean up window.fwcHeadless', () => {
    const { rpc } = createMockHeadlessWorker();
    const mockPool: HeadlessBridgeWorkerPoolLike = {
      isCADReady: () => true,
      waitUntilCADReady: async () => true,
      getCADWorker: () => rpc,
    };

    // Node environment without window: should not throw
    expect(typeof window).toBe('undefined');
    const headlessOnlyBridge = installHeadlessBrowserBridge({ workerPool: mockPool });
    expect(headlessOnlyBridge.version).toBe('1.0');
    uninstallHeadlessBrowserBridge();

    // Stubbed browser window object: mounts and cleans up cleanly
    const mockWindow: { fwcHeadless?: unknown } = {};
    vi.stubGlobal('window', mockWindow);

    const installed = installHeadlessBrowserBridge({ workerPool: mockPool });
    expect(mockWindow.fwcHeadless).toBe(installed);

    uninstallHeadlessBrowserBridge();
    expect(mockWindow.fwcHeadless).toBeUndefined();
    expect('fwcHeadless' in mockWindow).toBe(false);
  });
});

describe('headlessBrowserBridge Step 5.2 — syncToViewport() & setCameraView()', () => {
  afterEach(() => {
    uninstallHeadlessBrowserBridge();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('syncToViewport() deserializes .wcad, exits sketch mode, and guards against async recompute start race (20ms delay)', async () => {
    const sourceDoc = createBlankDocument('SyncedBracket');
    const wcadBytes = WCADWriter.serialize(
      sourceDoc,
      [],
      { application: 'FreeWebCad-Headless' },
      { includeMeshCache: false }
    );
    const wcadArrayBuffer = wcadBytes.buffer.slice(
      wcadBytes.byteOffset,
      wcadBytes.byteOffset + wcadBytes.byteLength
    ) as ArrayBuffer;

    const { rpc, spies } = createMockHeadlessWorker();
    spies.exportHeadlessWCAD.mockImplementation(async () => wcadArrayBuffer.slice(0));
    spies.getHeadlessAuditLog.mockImplementation(async () => [
      {
        seq: 1,
        timestampIso: '2026-01-01T00:00:00.000Z',
        action: 'INIT',
        baseRevision: 'rev-0',
        newRevision: 'rev-0',
        ok: true,
        rolledBack: false,
        durationMs: 1,
      },
      {
        seq: 2,
        timestampIso: '2026-01-01T00:00:01.000Z',
        action: 'COMMIT',
        commandId: 'cmd-pad-1',
        operationType: 'PAD',
        baseRevision: 'rev-0',
        newRevision: 'rev-1',
        ok: true,
        rolledBack: false,
        durationMs: 12,
      },
    ]);

    const events: string[] = [];
    const mockCad = createMockCadStore({
      initialRecomputeVersion: 5,
      onSetDocument: (_doc, emit) => {
        events.push('setDocument-called-isRecomputing-false');
        // Deliberately wait 20ms while isRecomputing is still false and recomputeVersion === 0
        setTimeout(() => {
          events.push('recompute-started');
          emit({ isRecomputing: true });
          setTimeout(() => {
            events.push('recompute-finished');
            emit({ isRecomputing: false, recomputeVersion: 1 });
          }, 20);
        }, 20);
      },
    });
    const mockSketchAndUI = createMockSketchAndUIStores(true);
    const waitFramesSpy = vi.fn(async () => {
      events.push('raf-awaited');
    });

    const bridge = createHeadlessBrowserBridge({
      workerPool: {
        isCADReady: () => true,
        waitUntilCADReady: async () => true,
        getCADWorker: () => rpc,
      },
      cadStore: mockCad.store,
      sketchStore: mockSketchAndUI.sketchStore,
      uiStore: mockSketchAndUI.uiStore,
      waitAnimationFrames: waitFramesSpy,
    });

    let resolvedEarly = false;
    const syncPromise = bridge.syncToViewport({ bodyId: 'body-main' }).then((res) => {
      resolvedEarly = true;
      return res;
    });

    // At 10ms (after setDocument, before async recompute even flips isRecomputing=true), must NOT resolve!
    await new Promise((r) => setTimeout(r, 10));
    expect(resolvedEarly).toBe(false);

    const result = await syncPromise;

    expect(mockSketchAndUI.exitSketchSpy).toHaveBeenCalledTimes(1);
    expect(mockSketchAndUI.setActiveSketchIdSpy).toHaveBeenCalledWith(null);
    expect(mockSketchAndUI.isSketching()).toBe(false);
    expect(spies.exportHeadlessWCAD).toHaveBeenCalledWith('body-main');
    expect(mockCad.setDocumentSpy).toHaveBeenCalledTimes(1);
    expect(mockCad.getLastDocument()?.name).toBe('SyncedBracket');
    expect(mockCad.getSubscriberCount()).toBe(0);
    expect(waitFramesSpy).toHaveBeenCalledWith(2);

    expect(events).toEqual([
      'setDocument-called-isRecomputing-false',
      'recompute-started',
      'recompute-finished',
      'raf-awaited',
    ]);

    expect(result).toEqual({
      ok: true,
      synced: true,
      revision: 'rev-1',
      featureCount: 3,
      recomputeVersion: 1,
    });
  });

  it('syncToViewport() handles empty Headless document (BASE_SOLID_MISSING) gracefully without throwing or mutating UI store', async () => {
    const { rpc, spies } = createMockHeadlessWorker();
    spies.exportHeadlessWCAD.mockRejectedValueOnce(
      new Error('[BASE_SOLID_MISSING] Cannot export WCAD: no valid solid shape is available.')
    );

    const mockCad = createMockCadStore({ initialRecomputeVersion: 4 });
    const mockSketchAndUI = createMockSketchAndUIStores(false);

    const bridge = createHeadlessBrowserBridge({
      workerPool: {
        isCADReady: () => true,
        waitUntilCADReady: async () => true,
        getCADWorker: () => rpc,
      },
      cadStore: mockCad.store,
      sketchStore: mockSketchAndUI.sketchStore,
      uiStore: mockSketchAndUI.uiStore,
    });

    const result = await bridge.syncToViewport();

    expect(result).toEqual({
      ok: true,
      synced: false,
      emptyDocument: true,
      revision: 'rev-0',
      featureCount: 0,
      recomputeVersion: 4,
      message: 'Headless session has no solid geometry to sync yet.',
    });
    expect(mockCad.setDocumentSpy).not.toHaveBeenCalled();
    expect(mockCad.getSubscriberCount()).toBe(0);
  });

  it('syncToViewport() maintains strict one-way isolation (mutating projected UI document does not affect Headless session)', async () => {
    const headlessDoc = createBlankDocument('ImmutableHeadlessPart');
    const serializeCurrentHeadless = (): ArrayBuffer => {
      const bytes = WCADWriter.serialize(
        headlessDoc,
        [],
        { application: 'FreeWebCad-Headless' },
        { includeMeshCache: false }
      );
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    };

    const { rpc, spies } = createMockHeadlessWorker();
    spies.exportHeadlessWCAD.mockImplementation(async () => serializeCurrentHeadless());

    const mockCad = createMockCadStore({
      onSetDocument: (_doc, emit) => {
        emit({ isRecomputing: true });
        emit({ isRecomputing: false, recomputeVersion: 1 });
      },
    });
    const mockSketchAndUI = createMockSketchAndUIStores(false);

    const bridge = createHeadlessBrowserBridge({
      workerPool: {
        isCADReady: () => true,
        waitUntilCADReady: async () => true,
        getCADWorker: () => rpc,
      },
      cadStore: mockCad.store,
      sketchStore: mockSketchAndUI.sketchStore,
      uiStore: mockSketchAndUI.uiStore,
      waitAnimationFrames: async () => {},
    });

    await bridge.syncToViewport();

    const projectedUiDoc = mockCad.getLastDocument();
    expect(projectedUiDoc).not.toBeNull();
    expect(projectedUiDoc).not.toBe(headlessDoc);

    // Mutate UI store document aggressively
    if (projectedUiDoc) {
      projectedUiDoc.name = 'UI_MUTATED_NAME';
      projectedUiDoc.bodies[0].features.length = 0;
    }

    // Headless source document and RPCs remain untouched and write RPCs were never invoked
    expect(headlessDoc.name).toBe('ImmutableHeadlessPart');
    expect(headlessDoc.bodies[0].features).toHaveLength(3);
    expect(spies.initHeadlessSession).not.toHaveBeenCalled();
    expect(spies.executeHeadlessCommand).not.toHaveBeenCalled();
    expect(spies.rollbackHeadlessSession).not.toHaveBeenCalled();
  });

  it('syncToViewport() rejects with timeout and unsubscribes cleanly if UI recompute never completes', async () => {
    const sourceDoc = createBlankDocument('StalledPart');
    const wcadBytes = WCADWriter.serialize(sourceDoc, [], {}, { includeMeshCache: false });
    const wcadBuf = wcadBytes.buffer.slice(
      wcadBytes.byteOffset,
      wcadBytes.byteOffset + wcadBytes.byteLength
    ) as ArrayBuffer;

    const { rpc, spies } = createMockHeadlessWorker();
    spies.exportHeadlessWCAD.mockResolvedValueOnce(wcadBuf);

    const mockCad = createMockCadStore(); // never flips isRecomputing or recomputeVersion
    const mockSketchAndUI = createMockSketchAndUIStores(false);

    const bridge = createHeadlessBrowserBridge({
      workerPool: {
        isCADReady: () => true,
        waitUntilCADReady: async () => true,
        getCADWorker: () => rpc,
      },
      cadStore: mockCad.store,
      sketchStore: mockSketchAndUI.sketchStore,
      uiStore: mockSketchAndUI.uiStore,
    });

    await expect(bridge.syncToViewport({ timeoutMs: 25 })).rejects.toThrow(
      /Timed out waiting for UI viewport recompute/i
    );
    expect(mockCad.getSubscriberCount()).toBe(0);
  });

  it('setCameraView() maps all 7 views with default { animate: false, fitToView: true }, forwards custom options, and rejects invalid views', async () => {
    const dispatchedDetails: HeadlessOrientationEventDetail[] = [];
    const dispatchedEventNames: string[] = [];

    const mockWindow = {
      dispatchEvent: vi.fn((ev: Event) => {
        dispatchedEventNames.push(ev.type);
        const customEv = ev as CustomEvent<HeadlessOrientationEventDetail>;
        dispatchedDetails.push(customEv.detail);
        return true;
      }),
    };
    vi.stubGlobal('window', mockWindow);

    const { rpc } = createMockHeadlessWorker();
    const waitFramesSpy = vi.fn(async () => {});
    const bridge = createHeadlessBrowserBridge({
      workerPool: {
        isCADReady: () => true,
        waitUntilCADReady: async () => true,
        getCADWorker: () => rpc,
      },
      waitAnimationFrames: waitFramesSpy,
    });

    const expectedMapping: Array<[HeadlessCameraView, ViewOrientation]> = [
      ['iso', 'ISOMETRIC'],
      ['front', 'FRONT'],
      ['back', 'BACK'],
      ['top', 'TOP'],
      ['bottom', 'BOTTOM'],
      ['left', 'LEFT'],
      ['right', 'RIGHT'],
    ];

    for (const [alias, expectedOrientation] of expectedMapping) {
      expect(mapHeadlessCameraView(alias)).toBe(expectedOrientation);
      await bridge.setCameraView(alias);
    }

    expect(dispatchedEventNames).toEqual(Array(7).fill('fwc-set-orientation'));
    expect(dispatchedDetails).toEqual(
      expectedMapping.map(([, orientation]) => ({
        view: orientation,
        animate: false,
        fitToView: true,
      }))
    );
    expect(waitFramesSpy).toHaveBeenCalledTimes(7);
    expect(waitFramesSpy).toHaveBeenCalledWith(2);

    // Custom options override defaults
    await bridge.setCameraView('front', { animate: true, fitToView: false });
    expect(dispatchedDetails[dispatchedDetails.length - 1]).toEqual({
      view: 'FRONT',
      animate: true,
      fitToView: false,
    });

    // Invalid camera view rejects with explicit error and dispatches no event
    const countBeforeInvalid = dispatchedDetails.length;
    await expect(
      bridge.setCameraView('diagonal' as unknown as HeadlessCameraView)
    ).rejects.toThrow(/Invalid camera view "diagonal"/i);
    await expect(
      bridge.setCameraView('' as unknown as HeadlessCameraView)
    ).rejects.toThrow(/Invalid camera view ""/i);
    expect(dispatchedDetails.length).toBe(countBeforeInvalid);
  });
});
