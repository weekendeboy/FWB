/**
 * Wave 3B-4 單元測試：隔離抽殼沙盒按需冷啟動（Lazy On-Demand Initialization）
 * File: FreeWebCad/src/workers/__tests__/wave3b4LazyShellSandbox.test.ts
 *
 * 驗證重點：
 * 1. initCADKernel() 與非薄殼重算／預覽（含已抑制 THICK_SOLID）零啟動沙盒 Worker。
 * 2. 首次未抑制 THICK_SOLID 正式重算觸發按需啟動，強制隔離且主 Worker 零回退。
 * 3. 首次 THICK_SOLID 預覽即使 WASM 初始化耗時大於 exec hardTimeoutMs，也不會誤判逾時。
 * 4. 並發首次薄殼請求共享單一初始化 Promise，嚴格遵守雙槽 Worker 上限。
 * 5. 初始化期間取消預覽不送出已取消預覽至沙盒，後續預覽正常復用同一沙盒。
 * 6. 暫時性初始化失敗清理殘留槽位、不退回主 Worker，且下次請求可正常復原。
 * 7. terminateAll() 立即中止初始化中的沙盒（零懸掛計時器、零殘留 Worker）。
 */

import * as Comlink from 'comlink';
import { describe, expect, it, vi } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { FeatureNode, PadFeature, ThickSolidFeature } from '../../types/features';
import type {
  CADWorkerAPI,
  DAGRecomputeMetadata,
  ShellSandboxInputPayload,
  ShellSandboxRunRequest,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
  ShellTransferFormat,
  TransferableMeshPayload,
  WorkerMemoryTelemetry,
} from '../../types/worker-rpc';
import { ShellSandboxError, WorkerPool } from '../workerPool';

const MINIMAL_WASM_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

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

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeDummyMesh(featureId: string): TransferableMeshPayload {
  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    facePositions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 1, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
  };
}

function makePad(id: string): PadFeature {
  return {
    id,
    name: `Pad ${id}`,
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-1',
    depth: 50,
    isSymmetric: false,
    isReversed: false,
  };
}

function makeThickSolid(
  id: string,
  thickness = 4,
  isSuppressed = false
): ThickSolidFeature {
  return {
    id,
    name: `Shell ${id}`,
    type: 'THICK_SOLID',
    isVisible: true,
    isSuppressed,
    thickness,
    isOutward: false,
    openingFaces: [],
  };
}

function makeDoc(features: FeatureNode[]): DocumentTree {
  return {
    id: 'doc-lazy-shell',
    name: 'LazyShellPart',
    unit: 'MMGS',
    rollbackIndex: -1,
    activeBodyId: 'body-1',
    bodies: [
      {
        id: 'body-1',
        name: 'Body 1',
        features,
        tipFeatureId: features[features.length - 1]?.id ?? '',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
      },
    ],
  };
}

interface MockWorkerRecord {
  id: number;
  worker: Worker;
  terminate: ReturnType<typeof vi.fn>;
}

function createHarness(options?: {
  shellNormalTimeoutMs?: number;
  shellDegradedTimeoutMs?: number;
  onSandboxInit?: (workerId: number, mode: 'module' | 'binary') => Promise<boolean>;
  onSandboxRun?: (
    workerId: number,
    req: ShellSandboxRunRequest
  ) => Promise<ShellSandboxRunResponse>;
}) {
  const cadTerminates: ReturnType<typeof vi.fn>[] = [];
  const sandboxWorkers: MockWorkerRecord[] = [];
  const sandboxRuns: Array<{ workerId: number; featureId: string; wantPreviewMesh: boolean }> = [];
  const enforcedFlags: boolean[] = [];
  const injectedErrors: Array<{ featureId: string; errorMessage?: string }> = [];
  let mainPreviewCalls = 0;
  let mainThickSolidRecomputeCalls = 0;

  const cadRemote = {
    initKernel: vi.fn(async () => true),
    setShellSandboxEnforced: vi.fn(async (flag: boolean) => {
      enforcedFlags.push(flag);
    }),
    prepareShellSandboxInput: vi.fn(
      async (_doc: DocumentTree, feat: FeatureNode): Promise<ShellSandboxInputPayload | null> => {
        if (feat.type !== 'THICK_SOLID' || feat.isSuppressed) return null;
        return {
          featureId: feat.id,
          fingerprint: `fp-${feat.id}-${feat.thickness}`,
          shapeBuffer: new Uint8Array([1, 2, 3, 4]).buffer,
          format: 'BINTOOLS',
          openingFaceIndices: [0],
          signedOffset: -Math.abs(feat.thickness),
          closingTolerance: 1e-3,
          hasFaceOverrides: false,
        };
      }
    ),
    injectPrecomputedShellResult: vi.fn(
      async (
        featureId: string,
        _fingerprint: string,
        _buf: ArrayBuffer | null,
        _format: ShellTransferFormat,
        errorMessage?: string
      ) => {
        injectedErrors.push({ featureId, errorMessage });
      }
    ),
    recomputeDocument: vi.fn(async (doc: DocumentTree) => {
      const hasShell = doc.bodies[0].features.some(
        (f) => f.type === 'THICK_SOLID' && !f.isSuppressed
      );
      if (hasShell && !enforcedFlags[enforcedFlags.length - 1]) {
        mainThickSolidRecomputeCalls += 1;
      }
      return [makeDummyMesh(doc.bodies[0].tipFeatureId || 'pad-1')];
    }),
    rehydrateDocument: vi.fn(async () => [makeDummyMesh('pad-1')]),
    getLastRecomputeMetadata: vi.fn(
      async (): Promise<DAGRecomputeMetadata> => ({
        bodyId: 'body-1',
        tipFeatureId: 'shell-1',
        repairedFeatures: [],
        featureErrors: {},
        recomputeVersion: 1,
        isGeometryStale: false,
      })
    ),
    generateFeaturePreview: vi.fn(async (_doc: DocumentTree, feat: FeatureNode) => {
      mainPreviewCalls += 1;
      return makeDummyMesh(feat.id);
    }),
    getMemoryTelemetry: vi.fn(
      async (): Promise<WorkerMemoryTelemetry> => ({
        wasmHeapBytes: 32 * 1024 * 1024,
        cachedShapeCount: 1,
        solidRegistryCount: 1,
        recomputeCount: 1,
      })
    ),
    [Comlink.releaseProxy]: vi.fn(),
  } as unknown as Comlink.Remote<CADWorkerAPI>;

  const sandboxRemotes = new Map<Worker, Comlink.Remote<ShellSandboxWorkerAPI>>();

  const pool = new WorkerPool({
    shellSandboxEnabled: true,
    shellNormalTimeoutMs: options?.shellNormalTimeoutMs ?? 200,
    shellDegradedTimeoutMs: options?.shellDegradedTimeoutMs ?? 300,
    createCADWorker: () => {
      const terminate = vi.fn();
      cadTerminates.push(terminate);
      return {
        terminate,
        onerror: null,
        postMessage: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as Worker;
    },
    wrapWorker: () => cadRemote,
    createShellSandboxWorker: () => {
      const id = sandboxWorkers.length + 1;
      const terminate = vi.fn();
      const worker = {
        terminate,
        onerror: null,
        postMessage: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      } as unknown as Worker;
      const remote: ShellSandboxWorkerAPI = {
        initFromModule: async () =>
          options?.onSandboxInit ? options.onSandboxInit(id, 'module') : true,
        initFromBinary: async () =>
          options?.onSandboxInit ? options.onSandboxInit(id, 'binary') : true,
        runShellSolidV2: async (req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> => {
          sandboxRuns.push({
            workerId: id,
            featureId: req.featureId,
            wantPreviewMesh: Boolean(req.wantPreviewMesh),
          });
          if (options?.onSandboxRun) {
            return options.onSandboxRun(id, req);
          }
          return {
            ok: true,
            timedOut: false,
            jobSeq: req.jobSeq,
            slotId: req.slotId,
            statusCode: 0,
            riskFlags: 0,
            totalMs: 5,
            format: req.format,
            shapeBuffer: new Uint8Array([9, 9]).buffer,
            previewMesh: req.wantPreviewMesh ? makeDummyMesh(req.featureId) : undefined,
          };
        },
      };
      sandboxWorkers.push({ id, worker, terminate });
      sandboxRemotes.set(worker, remote as unknown as Comlink.Remote<ShellSandboxWorkerAPI>);
      return worker;
    },
    wrapShellSandboxWorker: (w) => sandboxRemotes.get(w)!,
  });

  return {
    pool,
    cadRemote,
    cadTerminates,
    sandboxWorkers,
    sandboxRuns,
    enforcedFlags,
    injectedErrors,
    getMainPreviewCalls: () => mainPreviewCalls,
    getMainThickSolidRecomputeCalls: () => mainThickSolidRecomputeCalls,
  };
}

describe('Wave 3B-4: Lazy On-Demand Shell Sandbox Worker Initialization', () => {
  it('initCADKernel() 與非薄殼／已抑制薄殼工作流零啟動沙盒 Worker', async () => {
    const h = createHarness();
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(h.pool.getShellSandboxPool()).toBeNull();
      expect(h.sandboxWorkers).toHaveLength(0);
      expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
        enabled: true,
        configured: false,
        initializing: false,
        lazyInitAttempts: 0,
        explicitPrewarmCalls: 0,
        totalWorkersSpawned: 0,
      });

      const pad = makePad('pad-1');
      const suppressedShell = makeThickSolid('shell-sup', 4, true);
      const nonShellDoc = makeDoc([pad, suppressedShell]);

      await h.pool.recomputeDocumentWithMetadata(nonShellDoc);
      await h.pool.scheduleFeaturePreview(nonShellDoc, pad);

      expect(h.sandboxWorkers).toHaveLength(0);
      expect(h.pool.getShellSandboxPool()).toBeNull();
      expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
        configured: false,
        lazyInitAttempts: 0,
        totalWorkersSpawned: 0,
      });
    } finally {
      h.pool.terminateAll();
    }
  });

  it('首次 THICK_SOLID 正式重算觸發按需啟動、強制隔離且主 Worker 零回退', async () => {
    const h = createHarness();
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(h.sandboxWorkers).toHaveLength(0);

      const doc = makeDoc([makePad('pad-1'), makeThickSolid('shell-1', 4)]);
      const res = await h.pool.recomputeDocumentWithMetadata(doc);

      expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
        configured: true,
        lazyInitAttempts: 1,
        explicitPrewarmCalls: 0,
        initSuccessCount: 1,
        initFailureCount: 0,
        hasActiveSlot: true,
      });
      expect(h.sandboxWorkers.length).toBeGreaterThanOrEqual(1);
      expect(h.sandboxWorkers.length).toBeLessThanOrEqual(2);
      expect(h.sandboxRuns).toHaveLength(1);
      expect(h.sandboxRuns[0]).toMatchObject({
        featureId: 'shell-1',
        wantPreviewMesh: false,
      });
      expect(h.enforcedFlags).toContain(true);
      expect(h.getMainThickSolidRecomputeCalls()).toBe(0);
      expect(res.shellSandboxTelemetry).toHaveLength(1);
      expect(res.shellSandboxTelemetry?.[0]?.ok).toBe(true);
    } finally {
      h.pool.terminateAll();
    }
  });

  it('首次 THICK_SOLID 預覽冷啟動耗時大於 exec hardTimeoutMs 時絕不誤判逾時', async () => {
    const h = createHarness({
      shellNormalTimeoutMs: 70,
      shellDegradedTimeoutMs: 90,
      onSandboxInit: async () => {
        await waitMs(120);
        return true;
      },
      onSandboxRun: async (_workerId, req) => {
        await waitMs(15);
        return {
          ok: true,
          timedOut: false,
          jobSeq: req.jobSeq,
          slotId: req.slotId,
          statusCode: 0,
          riskFlags: 0,
          totalMs: 15,
          format: req.format,
          shapeBuffer: new Uint8Array([1, 2]).buffer,
          previewMesh: req.wantPreviewMesh ? makeDummyMesh(req.featureId) : undefined,
        };
      },
    });
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(h.sandboxWorkers).toHaveLength(0);

      const shell = makeThickSolid('shell-cold', 4);
      const doc = makeDoc([makePad('pad-1'), shell]);
      const mesh = await h.pool.scheduleFeaturePreview(doc, shell);

      expect(mesh?.featureId).toBe('shell-cold');
      expect(h.getMainPreviewCalls()).toBe(0);
      expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
        configured: true,
        lazyInitAttempts: 1,
        initSuccessCount: 1,
        hardTerminateCount: 0,
      });
    } finally {
      h.pool.terminateAll();
    }
  });

  it('並發首次薄殼請求共享單一初始化 Promise 且不超過雙槽 Worker 上限', async () => {
    const initGate = createDeferred<boolean>();
    const h = createHarness({
      onSandboxInit: async () => initGate.promise,
    });
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);

      const shell = makeThickSolid('shell-race', 4);
      const doc = makeDoc([makePad('pad-1'), shell]);

      const p1 = h.pool.ensureShellSandboxReady();
      const p2 = h.pool.scheduleFeaturePreview(doc, shell);
      const p3 = h.pool.recomputeDocumentWithMetadata(doc);

      await waitMs(20);
      expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
        initializing: true,
        lazyInitAttempts: 1,
      });
      // 初始化期間尚未完成，只會建立活躍槽 #1，不會重複建立多餘 Worker
      expect(h.sandboxWorkers.length).toBeLessThanOrEqual(2);

      initGate.resolve(true);
      const [ok1, previewRes, recomputeRes] = await Promise.all([p1, p2, p3]);

      expect(ok1).toBe(true);
      // 註：recomputeDocumentWithMetadata 會合法取消排隊中的 preview
      expect(previewRes).toBeNull();
      expect(recomputeRes.shellSandboxTelemetry).toHaveLength(1);
      expect(h.sandboxWorkers.length).toBeLessThanOrEqual(2);
      expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
        configured: true,
        lazyInitAttempts: 1,
        initSuccessCount: 1,
        totalWorkersSpawned: h.sandboxWorkers.length,
      });
    } finally {
      h.pool.terminateAll();
    }
  });

  it('冷啟動期間取消預覽不送出已取消預覽至沙盒，後續預覽可正常復用', async () => {
    const initGate = createDeferred<boolean>();
    const h = createHarness({
      onSandboxInit: async () => initGate.promise,
    });
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);

      const shell = makeThickSolid('shell-cancel', 4);
      const doc = makeDoc([makePad('pad-1'), shell]);

      const cancelledPreview = h.pool.scheduleFeaturePreview(doc, shell);
      await waitMs(15);
      h.pool.cancelPendingPreviews();
      initGate.resolve(true);

      expect(await cancelledPreview).toBeNull();
      expect(h.sandboxRuns).toHaveLength(0);
      expect(h.pool.getShellSandboxLifecycleStats().configured).toBe(true);

      const followUp = await h.pool.scheduleFeaturePreview(doc, shell);
      expect(followUp?.featureId).toBe('shell-cancel');
      expect(h.sandboxRuns).toHaveLength(1);
      expect(h.pool.getShellSandboxLifecycleStats().lazyInitAttempts).toBe(1);
    } finally {
      h.pool.terminateAll();
    }
  });

  it('暫時性初始化失敗清理殘留槽位、不退回主 Worker，且下次請求可復原', async () => {
    let allowInit = false;
    const h = createHarness({
      onSandboxInit: async () => allowInit,
    });
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);

      const shell = makeThickSolid('shell-retry', 4);
      const doc = makeDoc([makePad('pad-1'), shell]);

      // 首次預覽失敗 -> 拋出 INIT_FAILED，嚴禁退回主 Worker
      await expect(h.pool.scheduleFeaturePreview(doc, shell)).rejects.toMatchObject({
        name: 'ShellSandboxError',
        failureReason: 'INIT_FAILED',
      });
      expect(h.getMainPreviewCalls()).toBe(0);
      expect(h.pool.getShellSandboxPool()).toBeNull();
      expect(h.sandboxWorkers[0]?.terminate).toHaveBeenCalledTimes(1);
      expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
        configured: false,
        lazyInitAttempts: 1,
        initFailureCount: 1,
        initSuccessCount: 0,
      });

      // 首次正式重算在初始化失敗時也必須保持 setShellSandboxEnforced(true)
      await h.pool.recomputeDocumentWithMetadata(doc);
      expect(h.getMainThickSolidRecomputeCalls()).toBe(0);
      expect(h.enforcedFlags[h.enforcedFlags.length - 1]).toBe(true);
      expect(h.pool.getShellSandboxLifecycleStats().initFailureCount).toBe(2);

      // 恢復正常：第 3 次嘗試成功
      allowInit = true;
      const recoveredPool = await h.pool.scheduleFeaturePreview(doc, shell);
      expect(recoveredPool?.featureId).toBe('shell-retry');
      expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
        configured: true,
        initSuccessCount: 1,
      });
      expect(h.getMainPreviewCalls()).toBe(0);
    } finally {
      h.pool.terminateAll();
    }
  });

  it('terminateAll() 會終止按需建立之沙盒 Worker，且於初始化中途呼叫立即結束不懸掛', async () => {
    const neverInit = createDeferred<boolean>();
    const h = createHarness({
      onSandboxInit: async () => neverInit.promise,
    });
    expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);

    const pendingInit = h.pool.ensureShellSandboxReady();
    await waitMs(15);
    expect(h.sandboxWorkers.length).toBeGreaterThanOrEqual(1);

    const t0 = performance.now();
    h.pool.terminateAll();
    const ok = await pendingInit;
    const elapsedMs = performance.now() - t0;

    expect(ok).toBe(false);
    expect(elapsedMs).toBeLessThan(1000);
    for (const sw of h.sandboxWorkers) {
      expect(sw.terminate).toHaveBeenCalledTimes(1);
    }
    expect(h.pool.getShellSandboxPool()).toBeNull();
    expect(h.pool.getShellSandboxLifecycleStats()).toMatchObject({
      configured: false,
      initializing: false,
      totalWorkersSpawned: h.sandboxWorkers.length,
    });

    // 確認不會在舊 Promise 解決後重新掛回已終止的 Worker
    neverInit.resolve(true);
    await waitMs(10);
    expect(h.pool.getShellSandboxPool()).toBeNull();
  });

  it('ShellSandboxError 型別匯出可供 UI 分類處理 INIT_FAILED', () => {
    const err = new ShellSandboxError('init failed', {
      failureReason: 'INIT_FAILED',
      timedOut: false,
      cancelled: false,
      riskFlags: 0,
    });
    expect(err.failureReason).toBe('INIT_FAILED');
    expect(err.timedOut).toBe(false);
  });
});
