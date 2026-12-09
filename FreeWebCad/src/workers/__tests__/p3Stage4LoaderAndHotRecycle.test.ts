import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Comlink from 'comlink';
import { downloadAndStitchWasm, resetOCCTForTesting } from '../cad/OCCTLoader';
import {
  WorkerPool,
  DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES,
} from '../workerPool';
import type {
  CADWorkerAPI,
  TransferableMeshPayload,
  WorkerMemoryTelemetry,
} from '../../types/worker-rpc';
import type { DocumentTree } from '../../types/document';
import type { PadFeature } from '../../types/features';

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDummyDoc(tag = 'v1'): DocumentTree {
  return {
    id: `doc-${tag}`,
    name: `Part-${tag}`,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body1',
        tipFeatureId: 'pad-1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        features: [
          {
            id: 'pad-1',
            name: 'Pad1',
            type: 'PAD',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sketch-1',
            depth: 10,
            isSymmetric: false,
            isReversed: false,
          },
        ],
      },
    ],
  };
}

function makeDummyPreviewFeature(depth: number): PadFeature {
  return {
    id: 'pad-1',
    name: 'Pad1',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sketch-1',
    depth,
    isSymmetric: false,
    isReversed: false,
  };
}

function makeDummyPayload(featureId: string, scale = 1): TransferableMeshPayload {
  return {
    featureId,
    bodyKind: 'SOLID',
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: scale, y: scale, z: scale },
    },
    facePositions: new Float32Array([0, 0, 0, scale, 0, 0, 0, scale, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, scale, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
  };
}

describe('P3 Stage 4 — Parallel OCCTLoader, Preemptive Preview & Dual-Worker Hot Recycle', () => {
  beforeEach(() => {
    resetOCCTForTesting();
  });

  it('downloads WASM chunks in parallel within concurrency cap, handles out-of-order completion, and maintains monotonic progress', async () => {
    // 6 個分塊，故意讓較後面的分塊較早完成，並驗證同時最多 4 個 in-flight 請求
    const partPayloads: Uint8Array[] = [
      new Uint8Array([10, 11, 12]),
      new Uint8Array([20, 21, 22, 23]),
      new Uint8Array([30, 31]),
      new Uint8Array([40, 41, 42, 43, 44]),
      new Uint8Array([50, 51, 52]),
      new Uint8Array([60, 61, 62, 63]),
    ];
    const delaysMs = [35, 25, 5, 30, 2, 10];
    const parts = partPayloads.map((_, idx) => `part${idx}.bin`);
    const totalSize = partPayloads.reduce((acc, buf) => acc + buf.byteLength, 0);

    let inFlight = 0;
    let maxInFlight = 0;

    const mockFetch = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => ({
            totalSize,
            parts,
            version: 'test-parallel-v1',
          }),
        } as unknown as Response;
      }

      const match = url.match(/part(\d+)\.bin$/);
      if (!match) {
        return { ok: false, status: 404, statusText: 'Not Found' } as Response;
      }
      const idx = Number(match[1]);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);

      await new Promise<void>((resolve) => setTimeout(resolve, delaysMs[idx]));
      inFlight -= 1;

      const bytes = partPayloads[idx];
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        arrayBuffer: async () => bytes.slice(0).buffer,
      } as unknown as Response;
    });

    const progressValues: number[] = [];
    const resultBuffer = await downloadAndStitchWasm({
      basePath: '/occ',
      concurrency: 4,
      useCacheStorage: false,
      fetchFn: mockFetch as unknown as typeof fetch,
      onProgress: (pct: number) => {
        progressValues.push(pct);
      },
    });

    // 受控併發必須不超過 4，且確實有平行發起 (> 1)
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);

    // 驗證依序拼接正確性（不因網路亂序回傳而錯位）
    const expectedMerged = new Uint8Array(totalSize);
    let offset = 0;
    for (const chunk of partPayloads) {
      expectedMerged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    expect(new Uint8Array(resultBuffer)).toEqual(expectedMerged);

    // 驗證進度單調不遞減且收尾為 80
    expect(progressValues[0]).toBe(0);
    expect(progressValues[progressValues.length - 1]).toBe(80);
    for (let i = 1; i < progressValues.length; i++) {
      expect(progressValues[i]).toBeGreaterThanOrEqual(progressValues[i - 1]);
    }
  });

  it('uses Cache Storage hit when available and safely falls back to network when Cache Storage throws', async () => {
    const cachedBytes = new Uint8Array([9, 8, 7, 6, 5, 4]);
    const manifestJson = {
      totalSize: cachedBytes.byteLength,
      parts: ['part0.bin', 'part1.bin'],
      version: 'occt-v1.0.0',
    };

    const mockCacheStore = new Map<string, Response>();
    const fakeCache = {
      match: vi.fn(async (req: RequestInfo | URL) => mockCacheStore.get(String(req)) ?? undefined),
      put: vi.fn(async (req: RequestInfo | URL, res: Response) => {
        mockCacheStore.set(String(req), res);
      }),
    } as unknown as Cache;
    const fakeCacheStorage = {
      open: vi.fn(async () => fakeCache),
    } as unknown as CacheStorage;

    // 1. 預置一筆命中快取的 Response
    mockCacheStore.set('/occ/opencascade.wasm?v=occt-v1.0.0', {
      ok: true,
      arrayBuffer: async () => cachedBytes.slice(0).buffer,
    } as unknown as Response);

    const fetchOnHit = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => manifestJson,
        } as unknown as Response;
      }
      throw new Error(`Unexpected chunk network fetch on Cache Storage hit: ${url}`);
    });

    const hitBuffer = await downloadAndStitchWasm({
      basePath: '/occ',
      useCacheStorage: true,
      cacheStorage: fakeCacheStorage,
      fetchFn: fetchOnHit as unknown as typeof fetch,
    });
    expect(new Uint8Array(hitBuffer)).toEqual(cachedBytes);
    expect(fetchOnHit).toHaveBeenCalledTimes(1); // 僅讀取 manifest.json

    // 2. 模擬無痕模式或權限受阻導致 caches.open() 拋出例外 -> 應無感降級至正常分塊 fetch
    const failingCacheStorage = {
      open: vi.fn(async () => {
        throw new Error('SecurityError: CacheStorage is disabled in private mode');
      }),
    } as unknown as CacheStorage;

    const part0 = new Uint8Array([1, 2, 3]);
    const part1 = new Uint8Array([4, 5, 6]);
    const fetchOnFallback = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => manifestJson,
        } as unknown as Response;
      }
      if (url.endsWith('/part0.bin')) {
        return { ok: true, status: 200, arrayBuffer: async () => part0.slice(0).buffer } as unknown as Response;
      }
      if (url.endsWith('/part1.bin')) {
        return { ok: true, status: 200, arrayBuffer: async () => part1.slice(0).buffer } as unknown as Response;
      }
      return { ok: false, status: 404, statusText: 'Not Found' } as Response;
    });

    const fallbackBuffer = await downloadAndStitchWasm({
      basePath: '/occ',
      useCacheStorage: true,
      cacheStorage: failingCacheStorage,
      fetchFn: fetchOnFallback as unknown as typeof fetch,
    });
    expect(new Uint8Array(fallbackBuffer)).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
    expect(fetchOnFallback).toHaveBeenCalledTimes(3);
  });

  it('preemptively drops superseded preview requests (Last-Write-Wins) without leaking errors', async () => {
    const dispatchedSeqs: number[] = [];
    const mockWorker = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null,
    } as unknown as Worker;

    const inFlightStarted = createDeferred<void>();
    const slowPreviewDeferred = createDeferred<TransferableMeshPayload | null>();
    let callCount = 0;

    const mockRemote = {
      initKernel: vi.fn(async () => true),
      generateFeaturePreview: vi.fn(
        async (_doc: DocumentTree, feat: FeatureNodeLike, requestSeq?: number) => {
          callCount += 1;
          dispatchedSeqs.push(requestSeq ?? -1);
          if (callCount === 1) {
            inFlightStarted.resolve();
            return slowPreviewDeferred.promise;
          }
          const pad = feat as PadFeature;
          return makeDummyPayload(pad.id, pad.depth);
        }
      ),
      [Comlink.releaseProxy]: vi.fn(),
    } as unknown as Comlink.Remote<CADWorkerAPI>;

    type FeatureNodeLike = PadFeature;

    const pool = new WorkerPool({
      createCADWorker: () => mockWorker,
      wrapWorker: () => mockRemote,
    });

    const doc = makeDummyDoc('preview');

    // A. 同一個 tick 連發 5 次預覽請求 -> 前 4 次應立即搶佔捨棄 (null)，僅第 5 次送到 Worker
    const burstPromises = [10, 20, 30, 40, 50].map((len) =>
      pool.scheduleFeaturePreview(doc, makeDummyPreviewFeature(len))
    );
    // 等待第 5 次實際進入 Worker 計算中，再發送第 6 次搶佔它
    await inFlightStarted.promise;
    const overridingPromise = pool.scheduleFeaturePreview(doc, makeDummyPreviewFeature(99));

    // 讓慢速的第 5 次請求完成 -> 因已被第 6 次搶佔，外層應回傳 null
    slowPreviewDeferred.resolve(makeDummyPayload('pad-1', 50));

    const [b1, b2, b3, b4, b5, overridingResult] = await Promise.all([
      ...burstPromises,
      overridingPromise,
    ]);

    expect(b1).toBeNull();
    expect(b2).toBeNull();
    expect(b3).toBeNull();
    expect(b4).toBeNull();
    expect(b5).toBeNull();
    expect(overridingResult).not.toBeNull();
    expect(overridingResult?.boundingBox.max.x).toBe(99);
    // 僅實際派送兩次給 Worker：seq=5（被搶佔捨棄結果）與 seq=6（最終勝出）
    expect(dispatchedSeqs).toEqual([5, 6]);
  });

  it('monitors WASM Heap high-watermark, prewarms standby worker, waits for idle, rehydrates state, and terminates old worker', async () => {
    const workerInstances: Array<{ id: number; worker: Worker; terminateMock: ReturnType<typeof vi.fn> }> = [];
    const remoteControls = new Map<
      Worker,
      {
        id: number;
        remote: Comlink.Remote<CADWorkerAPI>;
        recomputeDeferred?: ReturnType<typeof createDeferred<TransferableMeshPayload[]>>;
        rehydrateMock: ReturnType<typeof vi.fn>;
        recomputeMock: ReturnType<typeof vi.fn>;
        heapBytes: number;
      }
    >();

    let nextId = 1;
    const createCADWorker = () => {
      const id = nextId++;
      const terminateMock = vi.fn();
      const worker = {
        postMessage: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        terminate: terminateMock,
        onerror: null,
      } as unknown as Worker;

      const rehydrateMock = vi.fn(async (doc: DocumentTree) => [
        makeDummyPayload('pad-1', doc.id.length),
      ]);
      const recomputeMock = vi.fn(async (doc: DocumentTree) => {
        const ctrl = remoteControls.get(worker);
        if (ctrl?.recomputeDeferred) {
          return ctrl.recomputeDeferred.promise;
        }
        return [makeDummyPayload('pad-1', doc.id.length)];
      });

      const ctrl = {
        id,
        rehydrateMock,
        recomputeMock,
        heapBytes: id === 1 ? 64 * 1024 * 1024 : 12 * 1024 * 1024,
        remote: {
          initKernel: vi.fn(async () => true),
          rehydrateDocument: rehydrateMock,
          recomputeDocument: recomputeMock,
          getMemoryTelemetry: vi.fn(
            async (): Promise<WorkerMemoryTelemetry> => ({
              wasmHeapBytes: ctrl.heapBytes,
              cachedShapeCount: 5,
              solidRegistryCount: 1,
              recomputeCount: 1,
            })
          ),
          [Comlink.releaseProxy]: vi.fn(),
        } as unknown as Comlink.Remote<CADWorkerAPI>,
      };

      workerInstances.push({ id, worker, terminateMock });
      remoteControls.set(worker, ctrl);
      return worker;
    };

    const pool = new WorkerPool({
      createCADWorker,
      wrapWorker: (w) => remoteControls.get(w)!.remote,
      memoryHighWatermarkBytes: 50 * 1024 * 1024, // 測試用 50 MB 門檻
    });

    expect(new WorkerPool().getHighWatermarkBytes()).toBe(
      DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES
    );

    const wasmBin = new Uint8Array([1, 2, 3, 4]).buffer;
    await pool.initCADKernel(wasmBin);
    await pool.prewarmStandbyCADWorker();
    expect(pool.hasStandbyCADWorker()).toBe(true);
    expect(workerInstances).toHaveLength(2); // #1 Active, #2 Standby

    const doc = makeDummyDoc('hot-recycle');

    // 階段 A：低於高水位時不觸發熱回收
    const worker1Ctrl = remoteControls.get(workerInstances[0].worker)!;
    const worker2Ctrl = remoteControls.get(workerInstances[1].worker)!;
    worker1Ctrl.heapBytes = 32 * 1024 * 1024;
    const lowResult = await pool.recomputeDocument(doc);
    expect(lowResult).toHaveLength(1);
    expect(pool.getRecycleCount()).toBe(0);
    expect(workerInstances[0].terminateMock).not.toHaveBeenCalled();

    // 階段 B：觸及高水位 (64 MB >= 50 MB) -> 自動熱回收並於備用 Worker 重水合文件、釋放舊 Worker
    worker1Ctrl.heapBytes = 64 * 1024 * 1024;
    const highResult = await pool.recomputeDocument(doc);
    expect(highResult).toHaveLength(1);
    expect(pool.getRecycleCount()).toBe(1);
    expect(pool.hasStandbyCADWorker()).toBe(false);
    expect(worker2Ctrl.rehydrateMock).toHaveBeenCalledWith(doc);
    expect(workerInstances[0].terminateMock).toHaveBeenCalledTimes(1);

    // 階段 C：確認熱回收後由 Worker #2 接手重算且幾何結果完全一致
    const postRecycleResult = await pool.recomputeDocument(doc);
    expect(worker2Ctrl.recomputeMock).toHaveBeenCalledWith(doc);
    expect(Array.from(postRecycleResult[0].facePositions)).toEqual(
      Array.from(lowResult[0].facePositions)
    );

    // 階段 D：模擬進行中任務未結束時外部呼叫 recycleCADWorker -> 必須等任務完成才 terminate 舊 Worker
    worker2Ctrl.recomputeDeferred = createDeferred<TransferableMeshPayload[]>();
    const inflightRecompute = pool.recomputeDocument(doc);
    const pendingRecycle = pool.recycleCADWorker(doc);

    await Promise.resolve();
    await Promise.resolve();
    expect(workerInstances[1].terminateMock).not.toHaveBeenCalled();

    worker2Ctrl.recomputeDeferred.resolve([makeDummyPayload('pad-1', doc.id.length)]);
    worker2Ctrl.recomputeDeferred = undefined;

    await Promise.all([inflightRecompute, pendingRecycle]);
    expect(pool.getRecycleCount()).toBe(2);
    expect(workerInstances[1].terminateMock).toHaveBeenCalledTimes(1);
    expect(workerInstances).toHaveLength(3);

    pool.terminateAll();
    expect(workerInstances[2].terminateMock).toHaveBeenCalledTimes(1);
  });
});
