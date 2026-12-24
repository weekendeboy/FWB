/**
 * Sprint 2 收尾驗證：DF04 沙盒分段計時／逾時／取消隔離 + DF05 五大路徑強制隔離與零回退
 * File: FreeWebCad/src/workers/__tests__/shellSandboxIsolationAndDefeature.test.ts
 *
 * 純 Vitest 單元／Mock 測試（不載入 WASM，秒級執行）。
 * 涵蓋：
 * - DF04：INIT_TIMEOUT、EXEC_TIMEOUT、取消後遲到舊回覆丟棄、工作 A 計時器不污染 B、
 *         phaseTimings 分段計時與不可重置之硬預算。
 * - DF05：編輯上游參數、連續兩次 THICK_SOLID、熱回收 recycleCADWorker、清快取開檔重算、
 *         含 faceThicknessOverrides 逐面厚度重算五條路徑全數經由隔離沙盒執行，
 *         主 CAD Worker 直接執行高風險 makeThickSolid 次數 = 0，
 *         沙盒逾時後同輪重送次數 = 0，熱回收後舊代理呼叫 getLastRecomputeMetadata() 次數 = 0。
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type * as Comlink from 'comlink';
import {
  ShellSandboxPool,
  SHELL_DEGRADED_HARD_TIMEOUT_MS,
} from '../shellSandboxPool';
import { WorkerPool } from '../workerPool';
import {
  createShellExecutionBudget,
  remainingBudgetMs,
  isBudgetExhausted,
  tryClaimDefeatureAttempt,
} from '../cad/operations/thickSolid/thickSolidGeometryCheck';
import type {
  CADWorkerAPI,
  DAGRecomputeMetadata,
  ShellSandboxInputPayload,
  ShellSandboxRunRequest,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
  ShellTransferFormat,
  TransferableMeshPayload,
} from '../../types/worker-rpc';
import type { DocumentTree } from '../../types/document';
import type { FeatureNode, PadFeature, ThickSolidFeature } from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';

const MINIMAL_WASM_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

interface MockWorkerHandle extends Worker {
  id: number;
  terminated: boolean;
  terminate: ReturnType<typeof vi.fn>;
}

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

function makeDummyMesh(featureId: string): TransferableMeshPayload {
  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 80, y: 60, z: 50 } },
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

function makeFaceRef(featureId: string, faceIndex: number): TopoSubShapeRef {
  return {
    persistentId: `${featureId}:FACE:${faceIndex}`,
    sourceFeatureId: featureId,
    subType: 'FACE',
    localIndex: faceIndex,
    fingerprint: {
      surfaceType: 'PLANE',
      areaOrLength: 1000 + faceIndex * 10,
      centroid: { x: 0, y: 0, z: faceIndex * 10 },
      normalOrDirection: { x: 0, y: 0, z: 1 },
      adjacentSubShapeHashes: [],
    },
  };
}

function makeRequest(
  featureId: string,
  overrides: Partial<ShellSandboxRunRequest> = {}
): ShellSandboxRunRequest {
  return {
    featureId,
    shapeBuffer: new Uint8Array([1, 2, 3, 4]).buffer,
    format: 'BINTOOLS',
    openingFaceIndices: [0],
    signedOffset: -4,
    closingTolerance: 1e-3,
    softDeadlineMs: 100,
    optionsBitmask: 1,
    wantPreviewMesh: true,
    ...overrides,
  };
}

function makeSuccessResponse(
  req: ShellSandboxRunRequest,
  extra: Partial<ShellSandboxRunResponse> = {}
): ShellSandboxRunResponse {
  return {
    ok: true,
    timedOut: false,
    statusCode: 0,
    riskFlags: 0,
    totalMs: 3,
    format: req.format,
    jobSeq: req.jobSeq,
    slotId: req.slotId,
    shapeBuffer: new Uint8Array([9, 8, 7, 6]).buffer,
    previewMesh: req.wantPreviewMesh ? makeDummyMesh(req.featureId) : undefined,
    ...extra,
  };
}

function makeMockWorker(id: number): MockWorkerHandle {
  const handle = {
    id,
    terminated: false,
    terminate: vi.fn(function (this: MockWorkerHandle) {
      this.terminated = true;
    }),
    onerror: null,
  } as unknown as MockWorkerHandle;
  return handle;
}

function makePad(id: string, depth: number): PadFeature {
  return {
    id,
    name: `Pad ${id}`,
    type: 'PAD',
    isSuppressed: false,
    isVisible: true,
    sketchId: 'sketch-1',
    depth,
    isReversed: false,
    isSymmetric: false,
  };
}

function makeThickSolid(
  id: string,
  thickness: number,
  options?: {
    openingFaces?: TopoSubShapeRef[];
    faceThicknessOverrides?: ThickSolidFeature['faceThicknessOverrides'];
  }
): ThickSolidFeature {
  return {
    id,
    name: `Shell ${id}`,
    type: 'THICK_SOLID',
    isSuppressed: false,
    isVisible: true,
    thickness,
    openingFaces: options?.openingFaces ?? [makeFaceRef('pad-1', 5)],
    isOutward: false,
    ...(options?.faceThicknessOverrides
      ? { faceThicknessOverrides: options.faceThicknessOverrides }
      : {}),
  };
}

function makeDocument(features: FeatureNode[]): DocumentTree {
  const lastId = features.length > 0 ? features[features.length - 1].id : null;
  return {
    id: 'doc-df05',
    name: 'DF05 Test Part',
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-1',
        name: 'Body 1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: lastId,
        features,
      },
    ],
    activeBodyId: 'body-1',
    rollbackIndex: -1,
  };
}

async function waitMs(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

describe('DF04: ShellSandboxPool Watchdog Isolation, Phase Timings & Non-Resettable Budget', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('INIT_TIMEOUT: 初始化永不回覆時精準中止並終止故障槽，下一槽可正常執行且 execMs === 0', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const workers: MockWorkerHandle[] = [];
    let hangInitCount = 1;

    const pool = new ShellSandboxPool({
      initTimeoutMs: 70,
      normalTimeoutMs: 120,
      degradedTimeoutMs: 220,
      createSandboxWorker: () => {
        const w = makeMockWorker(workers.length + 1);
        workers.push(w);
        return w;
      },
      wrapSandboxWorker: () => {
        const shouldHang = hangInitCount > 0;
        if (shouldHang) hangInitCount -= 1;
        const api: ShellSandboxWorkerAPI = {
          async initFromModule(): Promise<boolean> {
            if (shouldHang) {
              return new Promise<boolean>(() => {});
            }
            return true;
          },
          async initFromBinary(): Promise<boolean> {
            return !shouldHang;
          },
          async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
            return makeSuccessResponse(req);
          },
        };
        return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      },
    });

    try {
      // configureAndPrewarm 首槽初始化卡死 -> 回傳 false 且已終止槽 #1
      const okPrewarm = await pool.configureAndPrewarm({ wasmModule });
      expect(okPrewarm).toBe(false);
      expect(workers[0].terminated).toBe(true);

      // executeShell 在遇到新的未就緒初始化卡死槽時回報 INIT_TIMEOUT
      hangInitCount = 1;
      pool.dispose();
    } finally {
      pool.dispose();
    }

    // 精準驗證 executeShell 直接回報 INIT_TIMEOUT、initMs >= 60、execMs === 0
    const workers3: MockWorkerHandle[] = [];
    let idx3 = 0;
    const pool3 = new ShellSandboxPool({
      initTimeoutMs: 80,
      normalTimeoutMs: 150,
      degradedTimeoutMs: 240,
      createSandboxWorker: () => {
        const w = makeMockWorker(workers3.length + 1);
        workers3.push(w);
        return w;
      },
      wrapSandboxWorker: () => {
        const id = ++idx3;
        const api: ShellSandboxWorkerAPI = {
          async initFromModule(): Promise<boolean> {
            if (id === 2) {
              return new Promise<boolean>(() => {});
            }
            return true;
          },
          async initFromBinary(): Promise<boolean> {
            return true;
          },
          async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
            if (id === 1) {
              return new Promise<ShellSandboxRunResponse>(() => {});
            }
            return makeSuccessResponse(req);
          },
        };
        return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      },
    });

    try {
      expect(await pool3.configureAndPrewarm({ wasmModule })).toBe(true);
      await waitMs(15);

      const execTimeoutRes = await pool3.executeShell(makeRequest('hang-slot-1'), {
        hardTimeoutMs: 60,
      });
      expect(execTimeoutRes.ok).toBe(false);
      expect(execTimeoutRes.failureReason).toBe('EXEC_TIMEOUT');
      expect(workers3[0].terminated).toBe(true);

      const initTimeoutRes = await pool3.executeShell(makeRequest('init-hang-slot-2'));
      expect(initTimeoutRes.ok).toBe(false);
      expect(initTimeoutRes.timedOut).toBe(true);
      expect(initTimeoutRes.hardTerminated).toBe(true);
      expect(initTimeoutRes.failureReason).toBe('INIT_TIMEOUT');
      expect(initTimeoutRes.phaseTimings).toBeDefined();
      expect(initTimeoutRes.phaseTimings!.initMs).toBeGreaterThanOrEqual(60);
      expect(initTimeoutRes.phaseTimings!.execMs).toBe(0);
      expect(workers3[1].terminated).toBe(true);

      const healthyRes = await pool3.executeShell(makeRequest('healthy-slot-3'));
      expect(healthyRes.ok).toBe(true);
      expect(healthyRes.phaseTimings!.execMs).toBeGreaterThanOrEqual(0);
    } finally {
      pool3.dispose();
    }
  });

  it('EXEC_TIMEOUT: 原生永不回覆時於 hardTimeoutMs 終止活躍槽並晉升熱備份', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const workers: MockWorkerHandle[] = [];
    let callNum = 0;

    const pool = new ShellSandboxPool({
      normalTimeoutMs: 90,
      degradedTimeoutMs: 180,
      createSandboxWorker: () => {
        const w = makeMockWorker(workers.length + 1);
        workers.push(w);
        return w;
      },
      wrapSandboxWorker: () => {
        const api: ShellSandboxWorkerAPI = {
          async initFromModule(): Promise<boolean> {
            return true;
          },
          async initFromBinary(): Promise<boolean> {
            return true;
          },
          async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
            callNum += 1;
            if (callNum === 1) {
              return new Promise<ShellSandboxRunResponse>(() => {});
            }
            return makeSuccessResponse(req);
          },
        };
        return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      },
    });

    try {
      expect(await pool.configureAndPrewarm({ wasmModule })).toBe(true);
      await waitMs(15);

      const t0 = performance.now();
      const timeoutRes = await pool.executeShell(makeRequest('hang-native'), {
        hardTimeoutMs: 90,
      });
      const elapsed = performance.now() - t0;

      expect(timeoutRes.ok).toBe(false);
      expect(timeoutRes.timedOut).toBe(true);
      expect(timeoutRes.hardTerminated).toBe(true);
      expect(timeoutRes.failureReason).toBe('EXEC_TIMEOUT');
      expect(timeoutRes.phaseTimings!.execMs).toBeGreaterThanOrEqual(75);
      expect(timeoutRes.phaseTimings!.totalMs).toBeGreaterThanOrEqual(
        timeoutRes.phaseTimings!.execMs - 2
      );
      expect(elapsed).toBeLessThan(500);
      expect(workers[0].terminated).toBe(true);
      expect(workers[1].terminated).toBe(false);
      expect(pool.getStats().hardTerminateCount).toBe(1);
      expect(pool.getStats().standbyPromotions).toBe(1);

      const nextRes = await pool.executeShell(makeRequest('after-timeout'));
      expect(nextRes.ok).toBe(true);
      expect(nextRes.jobSeq).toBe(2);
    } finally {
      pool.dispose();
    }
  });

  it('取消後遲到舊回覆被嚴格丟棄，不污染後續工作狀態', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const workers: MockWorkerHandle[] = [];
    const deferredByFeature = new Map<string, Deferred<ShellSandboxRunResponse>>();

    const pool = new ShellSandboxPool({
      normalTimeoutMs: 400,
      degradedTimeoutMs: 600,
      createSandboxWorker: () => {
        const w = makeMockWorker(workers.length + 1);
        workers.push(w);
        return w;
      },
      wrapSandboxWorker: () => {
        const api: ShellSandboxWorkerAPI = {
          async initFromModule(): Promise<boolean> {
            return true;
          },
          async initFromBinary(): Promise<boolean> {
            return true;
          },
          runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
            if (req.featureId === 'job-cancelled') {
              const def = createDeferred<ShellSandboxRunResponse>();
              deferredByFeature.set(req.featureId, def);
              return def.promise;
            }
            return Promise.resolve(makeSuccessResponse(req));
          },
        };
        return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      },
    });

    try {
      expect(await pool.configureAndPrewarm({ wasmModule })).toBe(true);
      await waitMs(15);

      const ac = new AbortController();
      const job1Promise = pool.executeShell(makeRequest('job-cancelled', { jobSeq: 10 }), {
        signal: ac.signal,
        jobSeq: 10,
      });
      await waitMs(20);
      expect(deferredByFeature.has('job-cancelled')).toBe(true);

      ac.abort();
      const job1Res = await job1Promise;
      expect(job1Res.ok).toBe(false);
      expect(job1Res.cancelled).toBe(true);
      expect(job1Res.failureReason).toBe('CANCELLED');
      expect(workers[0].terminated).toBe(true);

      const job2Res = await pool.executeShell(makeRequest('job-after-cancel', { jobSeq: 11 }), {
        jobSeq: 11,
      });
      expect(job2Res.ok).toBe(true);
      expect(job2Res.jobSeq).toBe(11);
      expect(job2Res.previewMesh?.featureId).toBe('job-after-cancel');

      // 此時才讓已取消工作 #1 的舊 Promise 遲到回傳（甚至偽裝為 job #11）
      deferredByFeature.get('job-cancelled')!.resolve({
        ok: true,
        timedOut: false,
        statusCode: 0,
        riskFlags: 999,
        totalMs: 1,
        format: 'BINTOOLS',
        jobSeq: 11,
        slotId: 2,
      });
      await waitMs(15);

      expect(workers[1].terminated).toBe(false);
      const job3Res = await pool.executeShell(makeRequest('job-still-clean', { jobSeq: 12 }), {
        jobSeq: 12,
      });
      expect(job3Res.ok).toBe(true);
      expect(job3Res.jobSeq).toBe(12);
      expect(pool.getStats().hardTerminateCount).toBe(1);
    } finally {
      pool.dispose();
    }
  });

  it('工作 A 計時器晚於工作 B 啟動／觸發時不污染 B，且 queueWaitMs 不吃掉 execMs 預算', async () => {
    vi.useFakeTimers();
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const workers: MockWorkerHandle[] = [];
    const deferredA = createDeferred<ShellSandboxRunResponse>();
    const deferredB = createDeferred<ShellSandboxRunResponse>();

    const pool = new ShellSandboxPool({
      normalTimeoutMs: 250,
      degradedTimeoutMs: 500,
      createSandboxWorker: () => {
        const w = makeMockWorker(workers.length + 1);
        workers.push(w);
        return w;
      },
      wrapSandboxWorker: () => {
        const api: ShellSandboxWorkerAPI = {
          async initFromModule(): Promise<boolean> {
            return true;
          },
          async initFromBinary(): Promise<boolean> {
            return true;
          },
          runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
            if (req.featureId === 'job-A') {
              return deferredA.promise;
            }
            return deferredB.promise;
          },
        };
        return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      },
    });

    try {
      expect(await pool.configureAndPrewarm({ wasmModule })).toBe(true);
      await vi.advanceTimersByTimeAsync(10);

      // 工作 A 設較長計時器（300ms），但於 120ms 被取消，排隊中的工作 B（exec 上限 250ms）接著於 120ms 啟動
      const pA = pool.executeShell(makeRequest('job-A'), { hardTimeoutMs: 300, jobSeq: 100 });
      const pB = pool.executeShell(makeRequest('job-B'), { hardTimeoutMs: 250, jobSeq: 101 });

      await vi.advanceTimersByTimeAsync(120);
      expect(pool.cancelJob(100)).toBe(true);
      const resA = await pA;
      expect(resA.ok).toBe(false);
      expect(resA.failureReason).toBe('CANCELLED');
      expect(workers[0].terminated).toBe(true);

      // 工作 B 在 t=120ms 啟動；t=300ms 經過 A 原本的逾時點 (300ms) -> B 僅執行了 180ms < 250ms，絕不能被誤殺！
      await vi.advanceTimersByTimeAsync(180);
      expect(workers[1].terminated).toBe(false);

      // 於 t=330ms（總排隊+執行 = 330ms > 250ms，但 B 自身 execMs = 210ms < 250ms）完成 B
      await vi.advanceTimersByTimeAsync(30);
      deferredB.resolve(
        makeSuccessResponse(makeRequest('job-B', { jobSeq: 101, slotId: 2 }))
      );
      const resB = await pB;

      expect(resB.ok).toBe(true);
      expect(resB.jobSeq).toBe(101);
      expect(resB.phaseTimings!.queueWaitMs).toBeGreaterThanOrEqual(110);
      expect(resB.phaseTimings!.execMs).toBeGreaterThanOrEqual(200);
      expect(resB.phaseTimings!.execMs).toBeLessThan(250);
      expect(workers[1].terminated).toBe(false);
      expect(pool.getStats().hardTerminateCount).toBe(1);
    } finally {
      pool.dispose();
    }
  });

  it('hardLimitMs 嚴格受池上限封頂，且 ShellExecutionBudget 硬預算絕不跨重試重置', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    let capturedAttemptBudgetMs = 0;

    const pool = new ShellSandboxPool({
      normalTimeoutMs: 120,
      degradedTimeoutMs: 220,
      createSandboxWorker: () => makeMockWorker(1),
      wrapSandboxWorker: () => {
        const api: ShellSandboxWorkerAPI = {
          async initFromModule(): Promise<boolean> {
            return true;
          },
          async initFromBinary(): Promise<boolean> {
            return true;
          },
          async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
            capturedAttemptBudgetMs = req.attemptBudgetMs ?? 0;
            return makeSuccessResponse(req);
          },
        };
        return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      },
    });

    try {
      expect(await pool.configureAndPrewarm({ wasmModule })).toBe(true);
      const res = await pool.executeShell(
        makeRequest('budget-cap-check', { attemptBudgetMs: SHELL_DEGRADED_HARD_TIMEOUT_MS + 9999 }),
        { hardTimeoutMs: 99999 }
      );
      expect(res.ok).toBe(true);
      expect(capturedAttemptBudgetMs).toBe(220);
      expect(res.phaseTimings).toBeDefined();
      expect(res.phaseTimings!.totalMs).toBeGreaterThanOrEqual(
        res.phaseTimings!.queueWaitMs + res.phaseTimings!.execMs - 5
      );
    } finally {
      pool.dispose();
    }

    // 驗證內部 ShellExecutionBudget 單調遞減且不跨重試重置
    const budget = createShellExecutionBudget(40);
    expect(budget).toBeDefined();
    const lockedDeadline = budget!.deadlineAtMs;
    const rem1 = remainingBudgetMs(budget);
    expect(tryClaimDefeatureAttempt(budget!, 'order-A')).toBe(true);
    expect(tryClaimDefeatureAttempt(budget!, 'order-A')).toBe(false);
    expect(tryClaimDefeatureAttempt(budget!, 'order-B')).toBe(true);

    await waitMs(20);
    const rem2 = remainingBudgetMs(budget);
    expect(rem2).toBeLessThan(rem1);
    expect(budget!.deadlineAtMs).toBe(lockedDeadline);

    await waitMs(35);
    expect(isBudgetExhausted(budget)).toBe(true);
    expect(remainingBudgetMs(budget)).toBe(0);
    expect(budget!.deadlineAtMs).toBe(lockedDeadline);
    // 重試仍被硬預算阻擋，不會重置
    expect(isBudgetExhausted(budget, 0)).toBe(true);
  });
});

describe('DF05: Five Mandatory WorkerPool Isolation Paths & Zero Direct Fallback', () => {
  interface SandboxCallRecord {
    featureId: string;
    hasOverrides: boolean;
    jobSeq?: number;
    slotId?: number;
    wantPreviewMesh: boolean;
  }

  interface MockCADWorkerState {
    id: number;
    handle: MockWorkerHandle;
    shellSandboxEnforced: boolean;
    directMainThickSolidCalls: number;
    getLastRecomputeMetadataCalls: number;
    prepareCalls: number;
    injectCalls: number;
    rehydrateCalls: number;
    lastMeta: DAGRecomputeMetadata | null;
    cachedFingerprints: Map<string, string>;
    precomputed: Map<string, { fingerprint: string; errorMessage?: string; hasShape: boolean }>;
    clearCache: () => void;
  }

  function createDF05Harness(options?: { hangFeatureId?: string }) {
    const cadWorkers: MockCADWorkerState[] = [];
    const sandboxWorkers: MockWorkerHandle[] = [];
    const sandboxCalls: SandboxCallRecord[] = [];
    let hangFeatureId = options?.hangFeatureId ?? null;

    const computeUpstreamFp = (doc: DocumentTree, feat: FeatureNode): string => {
      const body = doc.bodies[0];
      const idx = body.features.findIndex((f) => f.id === feat.id);
      const prefix = idx >= 0 ? body.features.slice(0, idx + 1) : [...body.features, feat];
      return JSON.stringify(prefix);
    };

    const pool = new WorkerPool({
      shellSandboxEnabled: true,
      shellNormalTimeoutMs: 90,
      shellDegradedTimeoutMs: 140,
      createCADWorker: () => {
        const w = makeMockWorker(cadWorkers.length + 1);
        cadWorkers.push({
          id: w.id,
          handle: w,
          shellSandboxEnforced: false,
          directMainThickSolidCalls: 0,
          getLastRecomputeMetadataCalls: 0,
          prepareCalls: 0,
          injectCalls: 0,
          rehydrateCalls: 0,
          lastMeta: null,
          cachedFingerprints: new Map(),
          precomputed: new Map(),
          clearCache() {
            this.cachedFingerprints.clear();
            this.precomputed.clear();
          },
        });
        return w;
      },
      wrapWorker: (raw) => {
        const state = cadWorkers.find((c) => c.handle === raw)!;
        const api: CADWorkerAPI & {
          setShellSandboxEnforced: (flag: boolean) => Promise<void>;
        } = {
          async initKernel(): Promise<boolean> {
            return true;
          },
          async setShellSandboxEnforced(flag: boolean): Promise<void> {
            state.shellSandboxEnforced = flag;
          },
          async prepareShellSandboxInput(
            doc: DocumentTree,
            target: FeatureNode
          ): Promise<ShellSandboxInputPayload | null> {
            state.prepareCalls += 1;
            if (target.type !== 'THICK_SOLID' || target.isSuppressed) return null;
            const fp = computeUpstreamFp(doc, target);
            if (state.cachedFingerprints.get(target.id) === fp) {
              return null;
            }
            const ts = target as ThickSolidFeature;
            const overrides =
              ts.faceThicknessOverrides?.map((ov) => ({
                thickness: ov.thickness,
                faceIndices: ov.faces.map((f) => f.localIndex ?? 0),
                faceAnchors: ov.faces.map((f) => ({
                  expectedIndex: f.localIndex ?? 0,
                  area: 4800,
                  centroid: [40, 30, 0] as [number, number, number],
                  normal: [0, 0, -1] as [number, number, number],
                  surfaceType: 'PLANE',
                })),
              })) ?? undefined;
            return {
              featureId: ts.id,
              fingerprint: fp,
              shapeBuffer: new Uint8Array([1, 2, 3, 4]).buffer,
              format: 'BINTOOLS',
              openingFaceIndices: ts.openingFaces.map((f) => f.localIndex ?? 5),
              signedOffset: ts.isOutward ? Math.abs(ts.thickness) : -Math.abs(ts.thickness),
              closingTolerance: 1e-3,
              hasFaceOverrides: Boolean(overrides && overrides.length > 0),
              ...(overrides && overrides.length > 0 ? { faceThicknessOverrides: overrides } : {}),
            };
          },
          async injectPrecomputedShellResult(
            featureId: string,
            fingerprint: string,
            shapeBuffer: ArrayBuffer | null,
            _format: ShellTransferFormat,
            errorMessage?: string
          ): Promise<void> {
            state.injectCalls += 1;
            state.precomputed.set(featureId, {
              fingerprint,
              hasShape: Boolean(shapeBuffer && shapeBuffer.byteLength > 0),
              errorMessage,
            });
          },
          async recomputeDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]> {
            const payloads: TransferableMeshPayload[] = [];
            const errors: Record<string, string> = {};
            const statuses: Record<string, 'SUCCESS' | 'FAILED' | 'SUPPRESSED'> = {};
            let tipId: string | null = null;

            for (const feat of doc.bodies[0].features) {
              const fp = computeUpstreamFp(doc, feat);
              if (feat.type === 'THICK_SOLID' && !feat.isSuppressed) {
                const cachedFp = state.cachedFingerprints.get(feat.id);
                if (cachedFp === fp) {
                  statuses[feat.id] = 'SUCCESS';
                  tipId = feat.id;
                  payloads.push(makeDummyMesh(feat.id));
                  continue;
                }
                const pre = state.precomputed.get(feat.id);
                if (pre && pre.fingerprint === fp) {
                  state.precomputed.delete(feat.id);
                  if (pre.errorMessage || !pre.hasShape) {
                    errors[feat.id] = pre.errorMessage ?? 'Sandbox shell failed';
                    statuses[feat.id] = 'FAILED';
                    break;
                  }
                  state.cachedFingerprints.set(feat.id, fp);
                  statuses[feat.id] = 'SUCCESS';
                  tipId = feat.id;
                  payloads.push(makeDummyMesh(feat.id));
                  continue;
                }
                // 嚴禁任何繞過隔離沙盒直接在主 CAD Worker 執行高風險 makeThickSolid！
                state.directMainThickSolidCalls += 1;
                throw new Error(
                  `FORBIDDEN: Main CAD Worker attempted direct makeThickSolid for ${feat.id}`
                );
              }
              state.cachedFingerprints.set(feat.id, fp);
              statuses[feat.id] = 'SUCCESS';
              tipId = feat.id;
              payloads.push(makeDummyMesh(feat.id));
            }

            state.lastMeta = {
              bodyId: doc.activeBodyId,
              tipFeatureId: tipId,
              repairedFeatures: [],
              featureErrors: errors,
              featureStatuses: statuses,
              isGeometryStale: Object.keys(errors).length > 0,
            };
            return payloads;
          },
          async rehydrateDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]> {
            state.rehydrateCalls += 1;
            return api.recomputeDocument(doc);
          },
          async getMemoryTelemetry() {
            return {
              wasmHeapBytes: 64 * 1024 * 1024,
              cachedShapeCount: state.cachedFingerprints.size,
              solidRegistryCount: 1,
              recomputeCount: 1,
            };
          },
          async generateFeaturePreview(
            _doc: DocumentTree,
            activeFeature: FeatureNode
          ): Promise<TransferableMeshPayload | null> {
            if (activeFeature.type === 'THICK_SOLID') {
              state.directMainThickSolidCalls += 1;
              throw new Error(
                `FORBIDDEN: Main CAD Worker preview attempted direct makeThickSolid for ${activeFeature.id}`
              );
            }
            return makeDummyMesh(activeFeature.id);
          },
          async loadBrepStream(featureId: string): Promise<TransferableMeshPayload> {
            return makeDummyMesh(featureId);
          },
          async exportSTEP(): Promise<ArrayBuffer> {
            return new ArrayBuffer(0);
          },
          async exportSTL(): Promise<ArrayBuffer> {
            return new ArrayBuffer(0);
          },
          async exportSolidSTEP(): Promise<ArrayBuffer> {
            return new ArrayBuffer(0);
          },
          async exportSolidSTL(): Promise<ArrayBuffer> {
            return new ArrayBuffer(0);
          },
          async tessellateSketchProfile(sketchId: string): Promise<TransferableMeshPayload> {
            return makeDummyMesh(sketchId);
          },
          async resolveSketchContours() {
            return {
              regions: [],
              diagnostics: {
                danglingEntityIds: [],
                openEndpoints: [],
                intersectionPoints: [],
                droppedDegenerateLoopCount: 0,
                repairedWireCount: 0,
              },
            };
          },
          async disposeFeatureShape(): Promise<void> {},
          async disposeAll(): Promise<void> {
            state.clearCache();
          },
          async getLastRecomputeMetadata(): Promise<DAGRecomputeMetadata | null> {
            state.getLastRecomputeMetadataCalls += 1;
            return state.lastMeta;
          },
        };
        return api as unknown as Comlink.Remote<CADWorkerAPI>;
      },
      createShellSandboxWorker: () => {
        const w = makeMockWorker(sandboxWorkers.length + 1);
        sandboxWorkers.push(w);
        return w;
      },
      wrapShellSandboxWorker: () => {
        const api: ShellSandboxWorkerAPI = {
          async initFromModule(): Promise<boolean> {
            return true;
          },
          async initFromBinary(): Promise<boolean> {
            return true;
          },
          async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
            sandboxCalls.push({
              featureId: req.featureId,
              hasOverrides: Boolean(req.faceThicknessOverrides && req.faceThicknessOverrides.length > 0),
              jobSeq: req.jobSeq,
              slotId: req.slotId,
              wantPreviewMesh: req.wantPreviewMesh,
            });
            if (hangFeatureId && req.featureId === hangFeatureId) {
              return new Promise<ShellSandboxRunResponse>(() => {});
            }
            return makeSuccessResponse(req);
          },
        };
        return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      },
    });

    const totalDirectMainCalls = (): number =>
      cadWorkers.reduce((sum, w) => sum + w.directMainThickSolidCalls, 0);

    return {
      pool,
      cadWorkers,
      sandboxWorkers,
      sandboxCalls,
      totalDirectMainCalls,
      setHangFeatureId: (id: string | null) => {
        hangFeatureId = id;
      },
    };
  }

  it('路徑 1：編輯上游參數 -> 經隔離沙盒重算且主 Worker 直呼 makeThickSolid === 0', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const h = createDF05Harness();
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(await h.pool.prewarmShellSandbox({ wasmModule })).toBe(true);

      const docV1 = makeDocument([makePad('pad-1', 50), makeThickSolid('shell-1', 4)]);
      const r1 = await h.pool.recomputeDocumentWithMetadata(docV1);
      expect(r1.metadata?.featureStatuses?.['shell-1']).toBe('SUCCESS');
      expect(r1.shellSandboxTelemetry?.map((t) => t.featureId)).toEqual(['shell-1']);

      // 編輯上游擠出深度 50 -> 75
      const docV2 = makeDocument([makePad('pad-1', 75), makeThickSolid('shell-1', 4)]);
      const r2 = await h.pool.recomputeDocumentWithMetadata(docV2);
      expect(r2.metadata?.featureStatuses?.['shell-1']).toBe('SUCCESS');
      expect(r2.shellSandboxTelemetry?.map((t) => t.featureId)).toEqual(['shell-1']);
      expect(h.sandboxCalls.length).toBe(2);
      expect(h.totalDirectMainCalls()).toBe(0);
    } finally {
      h.pool.terminateAll();
    }
  });

  it('路徑 2：連續兩次 THICK_SOLID -> 兩個薄殼皆由沙盒依序執行且主 Worker 直呼 === 0', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const h = createDF05Harness();
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(await h.pool.prewarmShellSandbox({ wasmModule })).toBe(true);

      const doc = makeDocument([
        makePad('pad-1', 60),
        makeThickSolid('shell-1', 4),
        makeThickSolid('shell-2', 2, {
          openingFaces: [makeFaceRef('shell-1', 4)],
        }),
      ]);
      const res = await h.pool.recomputeDocumentWithMetadata(doc);
      expect(res.metadata?.featureStatuses?.['shell-1']).toBe('SUCCESS');
      expect(res.metadata?.featureStatuses?.['shell-2']).toBe('SUCCESS');
      expect(res.shellSandboxTelemetry?.map((t) => t.featureId)).toEqual(['shell-1', 'shell-2']);
      expect(h.sandboxCalls.map((c) => c.featureId)).toEqual(['shell-1', 'shell-2']);
      expect(h.totalDirectMainCalls()).toBe(0);
    } finally {
      h.pool.terminateAll();
    }
  });

  it('路徑 3：觸發熱回收 recycleCADWorker -> 沙盒接手重水合、主 Worker 直呼 === 0 且舊代理 getLastRecomputeMetadata() === 0', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const h = createDF05Harness();
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(await h.pool.prewarmShellSandbox({ wasmModule })).toBe(true);

      const doc = makeDocument([makePad('pad-1', 50), makeThickSolid('shell-1', 4)]);
      const initialRes = await h.pool.recomputeDocumentWithMetadata(doc);
      expect(initialRes.metadata?.tipFeatureId).toBe('shell-1');

      const oldWorker = h.cadWorkers[0];
      const oldMetaCallsBeforeRecycle = oldWorker.getLastRecomputeMetadataCalls;
      expect(oldMetaCallsBeforeRecycle).toBe(1);

      const recycled = await h.pool.recycleCADWorker(doc);
      expect(recycled).toBe(true);
      expect(h.cadWorkers.length).toBe(2);
      const newWorker = h.cadWorkers[1];

      expect(oldWorker.handle.terminated).toBe(true);
      expect(newWorker.shellSandboxEnforced).toBe(true);
      expect(newWorker.rehydrateCalls).toBe(1);
      expect(h.sandboxCalls.length).toBe(2);
      // 熱回收當下舊代理呼叫 getLastRecomputeMetadata() 新增次數必須為 0
      expect(oldWorker.getLastRecomputeMetadataCalls - oldMetaCallsBeforeRecycle).toBe(0);

      // 後續重算僅存取新 Worker 代理，舊代理呼叫數依然維持原值（新增 0 次）
      const docAfter = makeDocument([makePad('pad-1', 65), makeThickSolid('shell-1', 4)]);
      await h.pool.recomputeDocumentWithMetadata(docAfter);
      expect(oldWorker.getLastRecomputeMetadataCalls - oldMetaCallsBeforeRecycle).toBe(0);
      expect(newWorker.getLastRecomputeMetadataCalls).toBe(1);
      expect(h.totalDirectMainCalls()).toBe(0);
    } finally {
      h.pool.terminateAll();
    }
  });

  it('路徑 4：清快取開檔重算 -> 沙盒重新執行且主 Worker 直呼 === 0', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const h = createDF05Harness();
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(await h.pool.prewarmShellSandbox({ wasmModule })).toBe(true);

      const doc = makeDocument([makePad('pad-1', 50), makeThickSolid('shell-1', 4)]);
      await h.pool.recomputeDocumentWithMetadata(doc);
      expect(h.sandboxCalls.length).toBe(1);

      // 模擬清空快取後重新開檔重算
      h.cadWorkers[0].clearCache();
      const reopened = await h.pool.recomputeDocumentWithMetadata(doc);
      expect(reopened.metadata?.featureStatuses?.['shell-1']).toBe('SUCCESS');
      expect(reopened.shellSandboxTelemetry?.map((t) => t.featureId)).toEqual(['shell-1']);
      expect(h.sandboxCalls.length).toBe(2);
      expect(h.totalDirectMainCalls()).toBe(0);
    } finally {
      h.pool.terminateAll();
    }
  });

  it('路徑 5：含 faceThicknessOverrides 逐面厚度重算與預覽 -> 全走隔離沙盒且主 Worker 直呼 === 0', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const h = createDF05Harness();
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(await h.pool.prewarmShellSandbox({ wasmModule })).toBe(true);

      const multiShell = makeThickSolid('shell-multi', 4, {
        faceThicknessOverrides: [
          {
            id: 'ov-bottom',
            thickness: 8,
            faces: [makeFaceRef('pad-1', 0)],
          },
        ],
      });
      const doc = makeDocument([makePad('pad-1', 50), multiShell]);

      const previewMesh = await h.pool.scheduleFeaturePreview(doc, multiShell);
      expect(previewMesh?.featureId).toBe('shell-multi');
      expect(h.sandboxCalls[0]).toMatchObject({
        featureId: 'shell-multi',
        hasOverrides: true,
        wantPreviewMesh: true,
      });

      const recomputeRes = await h.pool.recomputeDocumentWithMetadata(doc);
      expect(recomputeRes.metadata?.featureStatuses?.['shell-multi']).toBe('SUCCESS');
      expect(recomputeRes.shellSandboxTelemetry?.map((t) => t.featureId)).toEqual(['shell-multi']);
      expect(h.sandboxCalls[1]).toMatchObject({
        featureId: 'shell-multi',
        hasOverrides: true,
        wantPreviewMesh: false,
      });
      expect(h.totalDirectMainCalls()).toBe(0);
    } finally {
      h.pool.terminateAll();
    }
  });

  it('沙盒超時後同輪重送次數 === 0 且主 CAD Worker 零回退', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const h = createDF05Harness({ hangFeatureId: 'shell-timeout' });
    try {
      expect(await h.pool.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
      expect(await h.pool.prewarmShellSandbox({ wasmModule })).toBe(true);
      await waitMs(15);

      const doc = makeDocument([
        makePad('pad-1', 50),
        makeThickSolid('shell-timeout', 4),
        makeThickSolid('shell-downstream', 2),
      ]);
      const res = await h.pool.recomputeDocumentWithMetadata(doc);

      expect(res.shellSandboxTelemetry).toBeDefined();
      expect(res.shellSandboxTelemetry!.length).toBe(1);
      expect(res.shellSandboxTelemetry![0]).toMatchObject({
        featureId: 'shell-timeout',
        runCount: 1,
        ok: false,
        timedOut: true,
        hardTerminated: true,
        failureReason: 'EXEC_TIMEOUT',
      });
      expect(res.metadata?.featureStatuses?.['shell-timeout']).toBe('FAILED');
      expect(res.metadata?.isGeometryStale).toBe(true);
      // 嚴禁同輪重試或改跑主 CAD Worker
      expect(h.sandboxCalls.filter((c) => c.featureId === 'shell-timeout').length).toBe(1);
      expect(h.sandboxCalls.filter((c) => c.featureId === 'shell-downstream').length).toBe(0);
      expect(h.totalDirectMainCalls()).toBe(0);
    } finally {
      h.pool.terminateAll();
    }
  });
});
