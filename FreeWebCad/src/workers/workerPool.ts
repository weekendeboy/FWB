/**
 * 主執行緒 Worker 管理池 (WorkerPool)
 * File: FreeWebCad/src/workers/workerPool.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律三：
 * 主執行緒零重度運算，CAD 建模與草圖約束求解透過 Comlink RPC 委派 Worker。
 * 本類別為單例管理器，負責 Worker 實例化、Comlink RPC Wrap 與生命週期監控。
 */

import * as Comlink from 'comlink';
import {
  CADWorkerAPI,
  RecomputeDocumentResult,
  SketchWorkerAPI,
  ShellSandboxRunTelemetry,
  ShellSandboxErrorDetails,
  ShellSandboxFailureReason,
  ShellSandboxPhaseTimings,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
  ShellSandboxInputPayload,
  ShellTransferFormat,
  SHELL_V2_OPTIONS,
  TransferableMeshPayload,
  WorkerMemoryTelemetry,
} from '../types/worker-rpc';
import type { DocumentTree } from '../types/document';
import type { FeatureNode, ThickSolidFeature } from '../types/features';
import {
  ShellSandboxPool,
  SHELL_PREVIEW_SOFT_DEADLINE_MS,
  SHELL_FORMAL_SOFT_DEADLINE_MS,
  SHELL_DEGRADED_HARD_TIMEOUT_MS,
  SHELL_MULTI_THICKNESS_SOFT_DEADLINE_MS,
  SHELL_MULTI_THICKNESS_HARD_TIMEOUT_MS,
  SHELL_NORMAL_HARD_TIMEOUT_MS,
} from './shellSandboxPool';
import { InterferenceSandboxPool } from './interferenceSandboxPool';
import type { AssemblySolverWorkerAPI } from './assembly/assembly.worker';

export type WorkerErrorListener = (event: ErrorEvent) => void;

export type WorkerMemoryProfile = 'DESKTOP' | 'TABLET';

export const DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES = 512 * 1024 * 1024;
export const NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES = 128 * 1024 * 1024;
export const TABLET_CAD_MEMORY_HIGH_WATERMARK_BYTES = 256 * 1024 * 1024;
export const TABLET_NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES = 64 * 1024 * 1024;

export interface PreviewDispatchStats {
  requestedCount: number;
  cancelledPendingCount: number;
  workerDispatchedCount: number;
  staleDiscardedCount: number;
  failedCount: number;
  cancelCallsCount: number;
}

export interface ShellSandboxLifecycleStats {
  enabled: boolean;
  configured: boolean;
  initializing: boolean;
  lazyInitAttempts: number;
  explicitPrewarmCalls: number;
  initSuccessCount: number;
  initFailureCount: number;
  totalWorkersSpawned: number;
  hasActiveSlot: boolean;
  hasStandbySlot: boolean;
  standbyReady: boolean;
  hardTerminateCount: number;
  standbyPromotions: number;
  moduleCacheHits: number;
}

export interface WorkerFactoryOptions {
  createCADWorker?: () => Worker;
  createSketchWorker?: () => Worker;
  createShellSandboxWorker?: () => Worker;
  memoryHighWatermarkBytes?: number;
  memoryProfile?: WorkerMemoryProfile;
  wrapWorker?: (worker: Worker) => Comlink.Remote<CADWorkerAPI>;
  wrapSketchWorker?: (worker: Worker) => Comlink.Remote<SketchWorkerAPI>;
  wrapShellSandboxWorker?: (worker: Worker) => Comlink.Remote<ShellSandboxWorkerAPI>;
  shellSandboxEnabled?: boolean;
  shellNormalTimeoutMs?: number;
  shellDegradedTimeoutMs?: number;
}

interface CADWorkerPair {
  instance: Worker;
  remote: Comlink.Remote<CADWorkerAPI>;
}

/**
 * 隔離抽殼沙盒結構化錯誤（保留 failureReason、逾時/取消標記與風險位元遮罩）
 */
export class ShellSandboxError extends Error {
  public readonly failureReason: ShellSandboxFailureReason;
  public readonly timedOut: boolean;
  public readonly cancelled: boolean;
  public readonly riskFlags: number;
  public readonly phaseTimings?: ShellSandboxPhaseTimings;
  public readonly statusCode?: number;

  constructor(message: string, details: ShellSandboxErrorDetails) {
    super(message);
    this.name = 'ShellSandboxError';
    Object.setPrototypeOf(this, ShellSandboxError.prototype);
    this.failureReason = details.failureReason;
    this.timedOut = details.timedOut;
    this.cancelled = details.cancelled;
    this.riskFlags = details.riskFlags;
    this.phaseTimings = details.phaseTimings;
    this.statusCode = details.statusCode;
  }
}

function resolveShellFailureReason(resp: ShellSandboxRunResponse): ShellSandboxFailureReason {
  if (resp.failureReason) {
    return resp.failureReason;
  }
  if (resp.cancelled) {
    return 'CANCELLED';
  }
  if (resp.timedOut) {
    return 'EXEC_TIMEOUT';
  }
  return 'UNSUPPORTED_GEOMETRY';
}

export function resolveOccBasePath(rawBase: string = import.meta.env?.BASE_URL ?? '/'): string {
  const normalizedBase = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  return `${normalizedBase}occ`;
}

export class WorkerPool {
  private cadWorkerInstance: Worker | null = null;
  private cadWorkerRemote: Comlink.Remote<CADWorkerAPI> | null = null;
  private cadReady = false;
  private cadInitPromise: Promise<boolean> | null = null;

  private standbyCADWorkerInstance: Worker | null = null;
  private standbyCADWorkerRemote: Comlink.Remote<CADWorkerAPI> | null = null;
  private standbyCADReady = false;

  private sketchWorkerInstance: Worker | null = null;
  private sketchWorkerRemote: Comlink.Remote<SketchWorkerAPI> | null = null;
  private sketchReady = false;

  private assemblySolverWorkerInstance: Worker | null = null;
  private assemblySolverWorkerRemote: Comlink.Remote<AssemblySolverWorkerAPI> | null = null;
  private interferenceSandboxPool: InterferenceSandboxPool | null = null;

  private cadErrorListeners: Set<WorkerErrorListener> = new Set();
  private sketchErrorListeners: Set<WorkerErrorListener> = new Set();

  private customFactory: WorkerFactoryOptions;
  private memoryProfile: WorkerMemoryProfile;
  private hasCustomMemoryHighWatermark: boolean;
  private highWatermarkBytes: number;
  private newDocRecycleThresholdBytes: number;
  private lastWasmBinary: ArrayBuffer | undefined = undefined;
  private lastKnownDocument: DocumentTree | null = null;
  private lastMemoryTelemetry: WorkerMemoryTelemetry | null = null;

  private inflightCADTasks = 0;
  private idleResolvers: Array<() => void> = [];
  private recyclePromise: Promise<boolean> | null = null;
  private pendingNewDocResetPromise: Promise<void> | null = null;
  private recycleCount = 0;

  private latestPreviewSeq = 0;
  private previewChain: Promise<void> = Promise.resolve();
  private activePreviewAbortController: AbortController | null = null;
  private activePreviewSandboxJobSeq: number | null = null;
  private nextPreviewSandboxJobSeq = 1_000_000;
  private previewStats: PreviewDispatchStats = {
    requestedCount: 0,
    cancelledPendingCount: 0,
    workerDispatchedCount: 0,
    staleDiscardedCount: 0,
    failedCount: 0,
    cancelCallsCount: 0,
  };

  private shellSandboxPool: ShellSandboxPool | null = null;
  private cachedWasmModule: WebAssembly.Module | null = null;
  private shellSandboxPrewarmPromise: Promise<boolean> | null = null;
  private shellSandboxLifecycleEpoch = 0;
  private shellSandboxLazyInitAttempts = 0;
  private shellSandboxExplicitPrewarmCalls = 0;
  private shellSandboxInitSuccessCount = 0;
  private shellSandboxInitFailureCount = 0;
  private shellSandboxDisposedWorkersTotal = 0;
  private shellSandboxEnabled: boolean;
  private shellNormalTimeoutMs: number;
  private shellDegradedTimeoutMs: number;
  private hasCustomShellDegradedTimeout: boolean;

  constructor(options: WorkerFactoryOptions = {}) {
    this.customFactory = options;
    this.memoryProfile = options.memoryProfile ?? 'DESKTOP';
    this.hasCustomMemoryHighWatermark = options.memoryHighWatermarkBytes !== undefined;
    this.highWatermarkBytes =
      options.memoryHighWatermarkBytes ??
      (this.memoryProfile === 'TABLET'
        ? TABLET_CAD_MEMORY_HIGH_WATERMARK_BYTES
        : DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES);
    this.newDocRecycleThresholdBytes =
      this.memoryProfile === 'TABLET'
        ? TABLET_NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES
        : NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES;
    this.shellNormalTimeoutMs = options.shellNormalTimeoutMs ?? SHELL_NORMAL_HARD_TIMEOUT_MS;
    this.hasCustomShellDegradedTimeout = options.shellDegradedTimeoutMs !== undefined;
    this.shellDegradedTimeoutMs = options.shellDegradedTimeoutMs ?? SHELL_DEGRADED_HARD_TIMEOUT_MS;
    this.shellSandboxEnabled =
      options.shellSandboxEnabled ??
      (Boolean(options.createShellSandboxWorker) || typeof Worker !== 'undefined');
  }

  private createCADWorkerPair(): CADWorkerPair {
    let instance: Worker;
    if (this.customFactory.createCADWorker) {
      instance = this.customFactory.createCADWorker();
    } else if (typeof Worker !== 'undefined') {
      instance = new Worker(
        new URL('./cad/cad.worker.ts', import.meta.url),
        { type: 'module' }
      );
    } else {
      throw new Error('Web Worker is not supported in the current environment');
    }

    instance.onerror = (e) => {
      const detail = e?.message
        ? `${e.message}${e.filename ? ` (${e.filename}:${e.lineno ?? 0}:${e.colno ?? 0})` : ''}`
        : 'Worker script failed to load or threw an uncaught module error';
      console.error(`WorkerPool: CAD Worker encountered an error: ${detail}`, e);
      this.cadErrorListeners.forEach((listener) => listener(e));
    };

    const remote = this.customFactory.wrapWorker
      ? this.customFactory.wrapWorker(instance)
      : Comlink.wrap<CADWorkerAPI>(instance);

    return { instance, remote };
  }

  private releaseWorkerPair(
    instance: Worker | null,
    remote: Comlink.Remote<CADWorkerAPI> | null
  ): void {
    if (remote) {
      try {
        remote[Comlink.releaseProxy]();
      } catch {
        // ignore
      }
    }
    if (instance) {
      instance.terminate();
    }
  }

  private async waitForCADIdle(): Promise<void> {
    if (this.inflightCADTasks === 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.idleResolvers.push(resolve);
    });
  }

  private async runCADTask<T>(
    task: (worker: Comlink.Remote<CADWorkerAPI>) => Promise<T>
  ): Promise<T> {
    if (this.pendingNewDocResetPromise) {
      await this.pendingNewDocResetPromise.catch(() => {});
    }
    if (this.recyclePromise) {
      await this.recyclePromise;
    }
    this.inflightCADTasks += 1;
    const worker = this.getCADWorker();
    try {
      return await task(worker);
    } finally {
      this.inflightCADTasks -= 1;
      if (this.inflightCADTasks === 0 && this.idleResolvers.length > 0) {
        const resolvers = this.idleResolvers.splice(0, this.idleResolvers.length);
        for (const resolve of resolvers) {
          resolve();
        }
      }
    }
  }

  /**
   * 取得或初始化 CAD Worker 的 Comlink Remote 代理
   */
  public getCADWorker(): Comlink.Remote<CADWorkerAPI> {
    if (!this.cadWorkerRemote) {
      const pair = this.createCADWorkerPair();
      this.cadWorkerInstance = pair.instance;
      this.cadWorkerRemote = pair.remote;
    }
    return this.cadWorkerRemote;
  }

  /**
   * 取得或初始化 Sketch Worker 的 Comlink Remote 代理
   */
  public getSketchWorker(): Comlink.Remote<SketchWorkerAPI> {
    if (!this.sketchWorkerRemote) {
      if (this.customFactory.createSketchWorker) {
        this.sketchWorkerInstance = this.customFactory.createSketchWorker();
      } else if (typeof Worker !== 'undefined') {
        this.sketchWorkerInstance = new Worker(
          new URL('./sketch/sketch.worker.ts', import.meta.url),
          { type: 'module' }
        );
      } else {
        throw new Error('Web Worker is not supported in the current environment');
      }

      this.sketchWorkerInstance.onerror = (e) => {
        console.error('WorkerPool: Sketch Worker encountered an error:', e);
        this.sketchErrorListeners.forEach((listener) => listener(e));
      };

      this.sketchWorkerRemote = this.customFactory.wrapSketchWorker
        ? this.customFactory.wrapSketchWorker(this.sketchWorkerInstance)
        : Comlink.wrap<SketchWorkerAPI>(this.sketchWorkerInstance);
      this.sketchReady = true;
    }
    return this.sketchWorkerRemote;
  }

  /**
   * 觸發 CAD Worker 核心初始化
   * @param wasmBinary 可選的預加載二進位 Buffer
   * @param onProgress 加載進度回調
   */
  public async initCADKernel(
    wasmBinary?: ArrayBuffer,
    onProgress?: (progress: number) => void
  ): Promise<boolean> {
    if (this.cadInitPromise && wasmBinary === undefined) {
      return this.cadInitPromise;
    }
    if (wasmBinary !== undefined) {
      this.lastWasmBinary = wasmBinary;
    }

    let initPromise!: Promise<boolean>;
    const runSingleInitAttempt = async (): Promise<boolean> => {
      const proxyCallback = onProgress ? Comlink.proxy(onProgress) : undefined;
      return await this.runCADTask(async (worker) => {
        let unsubscribe: () => void = () => {};
        const workerErrorPromise = new Promise<never>((_resolve, reject) => {
          unsubscribe = this.onCADError((e) => {
            const msg = e?.message
              ? `CAD Worker startup error: ${e.message}`
              : 'CAD Worker failed to load module script';
            reject(new Error(msg));
          });
        });
        try {
          return await Promise.race([
            worker.initKernel(wasmBinary, proxyCallback),
            workerErrorPromise,
          ]);
        } finally {
          unsubscribe();
        }
      });
    };

    const runInit = async (): Promise<boolean> => {
      try {
        let ok: boolean;
        try {
          ok = await runSingleInitAttempt();
        } catch (firstErr) {
          // 單次自動恢復：若瀏覽器首次載入 Worker 遭遇暫態 504/網路抖動，銷毀失效 Worker 並重試一次
          if (!this.customFactory.createCADWorker && typeof Worker !== 'undefined') {
            this.releaseWorkerPair(this.cadWorkerInstance, this.cadWorkerRemote);
            this.cadWorkerInstance = null;
            this.cadWorkerRemote = null;
            await new Promise((r) => setTimeout(r, 300));
            ok = await runSingleInitAttempt();
          } else {
            throw firstErr;
          }
        }
        if (this.cadInitPromise === initPromise) {
          this.cadReady = ok;
        }
        return ok;
      } catch (err) {
        if (this.cadInitPromise === initPromise) {
          this.cadReady = false;
        }
        throw err;
      } finally {
        if (this.cadInitPromise === initPromise) {
          this.cadInitPromise = null;
        }
      }
    };

    initPromise = runInit();
    this.cadInitPromise = initPromise;
    return initPromise;
  }

  /**
   * 等待 CAD Worker 核心就緒：
   * 若已就緒直接回傳 true；若初始化進行中則合併等待同一個 Promise；否則自動觸發初始化。
   */
  public async waitUntilCADReady(): Promise<boolean> {
    if (this.cadReady) {
      return true;
    }
    if (this.cadInitPromise) {
      return this.cadInitPromise;
    }
    return this.initCADKernel();
  }

  /**
   * 取得隔離抽殼雙槽沙盒池實例（供測試或診斷檢查狀態）
   */
  public getShellSandboxPool(): ShellSandboxPool | null {
    return this.shellSandboxPool;
  }

  private async loadAndCompileBrowserWasmModule(): Promise<WebAssembly.Module | null> {
    if (this.cachedWasmModule) return this.cachedWasmModule;
    if (typeof fetch !== 'function' || typeof WebAssembly?.compile !== 'function') {
      return null;
    }
    try {
      const occBasePath = resolveOccBasePath();
      const manifestUrl = `${occBasePath}/manifest.json`;
      const manifestResp = await fetch(manifestUrl);
      if (!manifestResp.ok) {
        console.warn(
          `[WorkerPool] Failed to fetch OCC manifest from "${manifestUrl}": ${manifestResp.status}`
        );
        return null;
      }
      const manifest = (await manifestResp.json()) as { totalSize?: number; parts?: string[] };
      if (!manifest.parts || manifest.parts.length === 0) return null;

      const chunks = await Promise.all(
        manifest.parts.map(async (partName) => {
          const url = `${occBasePath}/${partName}`;
          const resp = await fetch(url);
          if (!resp.ok) {
            throw new Error(`Failed to fetch ${url}: ${resp.status}`);
          }
          return new Uint8Array(await resp.arrayBuffer());
        })
      );

      let totalSize = manifest.totalSize ?? 0;
      if (totalSize <= 0) {
        totalSize = chunks.reduce((acc, c) => acc + c.byteLength, 0);
      }
      const combined = new Uint8Array(totalSize);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      this.cachedWasmModule = await WebAssembly.compile(combined.buffer);
      return this.cachedWasmModule;
    } catch {
      return null;
    }
  }

  private async initShellSandboxInternal(
    source: {
      wasmModule?: WebAssembly.Module;
      wasmBinary?: ArrayBuffer;
    } | undefined,
    isLazy: boolean
  ): Promise<boolean> {
    if (!this.shellSandboxEnabled) return false;
    if (this.shellSandboxPool?.isConfigured()) {
      return true;
    }
    if (this.shellSandboxPrewarmPromise) {
      return this.shellSandboxPrewarmPromise;
    }

    if (isLazy) {
      this.shellSandboxLazyInitAttempts += 1;
    } else {
      this.shellSandboxExplicitPrewarmCalls += 1;
    }

    const epoch = this.shellSandboxLifecycleEpoch;

    const runInit = async (): Promise<boolean> => {
      let wasmModule = source?.wasmModule ?? this.cachedWasmModule;
      const wasmBinary = source?.wasmBinary ?? this.lastWasmBinary;

      if (!wasmModule && wasmBinary && typeof WebAssembly?.compile === 'function') {
        try {
          wasmModule = await WebAssembly.compile(wasmBinary.slice(0));
          if (epoch !== this.shellSandboxLifecycleEpoch) {
            return false;
          }
          this.cachedWasmModule = wasmModule;
        } catch {
          if (epoch !== this.shellSandboxLifecycleEpoch) {
            return false;
          }
          wasmModule = null;
        }
      }

      if (epoch !== this.shellSandboxLifecycleEpoch) {
        return false;
      }

      if (!wasmModule && !wasmBinary && !this.customFactory.createShellSandboxWorker) {
        wasmModule = await this.loadAndCompileBrowserWasmModule();
        if (epoch !== this.shellSandboxLifecycleEpoch) {
          return false;
        }
      }

      if (!wasmModule && !wasmBinary && !this.customFactory.createShellSandboxWorker) {
        this.shellSandboxInitFailureCount += 1;
        return false;
      }

      const createdFreshPool = !this.shellSandboxPool;
      const pool =
        this.shellSandboxPool ??
        new ShellSandboxPool({
          createSandboxWorker: this.customFactory.createShellSandboxWorker,
          wrapSandboxWorker: this.customFactory.wrapShellSandboxWorker,
          normalTimeoutMs: this.shellNormalTimeoutMs,
          disableStandby: this.memoryProfile === 'TABLET',
          recycleAfterJob: this.memoryProfile === 'TABLET',
          ...(this.hasCustomShellDegradedTimeout
            ? { degradedTimeoutMs: this.shellDegradedTimeoutMs }
            : {}),
        });
      this.shellSandboxPool = pool;

      let ok = false;
      try {
        ok = await pool.configureAndPrewarm({
          ...(wasmModule ? { wasmModule } : {}),
          ...(wasmBinary ? { wasmBinary } : {}),
        });
      } catch {
        ok = false;
      }

      if (epoch !== this.shellSandboxLifecycleEpoch) {
        if (this.shellSandboxPool === pool) {
          this.shellSandboxDisposedWorkersTotal += pool.getStats().totalSlotsSpawned;
          pool.dispose();
          this.shellSandboxPool = null;
        }
        return false;
      }

      if (!ok) {
        this.shellSandboxInitFailureCount += 1;
        if (createdFreshPool) {
          this.shellSandboxDisposedWorkersTotal += pool.getStats().totalSlotsSpawned;
          pool.dispose();
          if (this.shellSandboxPool === pool) {
            this.shellSandboxPool = null;
          }
        }
        return false;
      }

      this.shellSandboxInitSuccessCount += 1;
      return true;
    };

    let currentPromise!: Promise<boolean>;
    currentPromise = runInit().finally(() => {
      if (this.shellSandboxPrewarmPromise === currentPromise) {
        this.shellSandboxPrewarmPromise = null;
      }
    });
    this.shellSandboxPrewarmPromise = currentPromise;
    return currentPromise;
  }

  /**
   * 預熱雙槽隔離抽殼沙盒（快取單一 WebAssembly.Module 並啟動活躍 + 熱備份槽）
   */
  public async prewarmShellSandbox(source?: {
    wasmModule?: WebAssembly.Module;
    wasmBinary?: ArrayBuffer;
  }): Promise<boolean> {
    return this.initShellSandboxInternal(source, false);
  }

  /**
   * 按需冷啟動雙槽隔離抽殼沙盒（並發請求共享同一初始化 Promise）
   */
  public async ensureShellSandboxReady(source?: {
    wasmModule?: WebAssembly.Module;
    wasmBinary?: ArrayBuffer;
  }): Promise<boolean> {
    return this.initShellSandboxInternal(source, true);
  }

  /**
   * 讀取隔離抽殼沙盒生命週期遙測數據（只讀快照）
   */
  public getShellSandboxLifecycleStats(): ShellSandboxLifecycleStats {
    const poolStats = this.shellSandboxPool?.getStats() ?? null;
    return {
      enabled: this.shellSandboxEnabled,
      configured: Boolean(this.shellSandboxPool?.isConfigured()),
      initializing: this.shellSandboxPrewarmPromise !== null,
      lazyInitAttempts: this.shellSandboxLazyInitAttempts,
      explicitPrewarmCalls: this.shellSandboxExplicitPrewarmCalls,
      initSuccessCount: this.shellSandboxInitSuccessCount,
      initFailureCount: this.shellSandboxInitFailureCount,
      totalWorkersSpawned:
        this.shellSandboxDisposedWorkersTotal + (poolStats?.totalSlotsSpawned ?? 0),
      hasActiveSlot: poolStats?.hasActive ?? false,
      hasStandbySlot: poolStats?.hasStandby ?? false,
      standbyReady: poolStats?.standbyReady ?? false,
      hardTerminateCount: poolStats?.hardTerminateCount ?? 0,
      standbyPromotions: poolStats?.standbyPromotions ?? 0,
      moduleCacheHits: poolStats?.moduleCacheHits ?? 0,
    };
  }

  private isEligibleForShellSandbox(feat: FeatureNode): feat is ThickSolidFeature {
    return feat.type === 'THICK_SOLID' && !feat.isSuppressed;
  }

  private async invokeSetShellSandboxEnforced(
    worker: Comlink.Remote<CADWorkerAPI>,
    enforced: boolean
  ): Promise<void> {
    const fn = (
      worker as Comlink.Remote<CADWorkerAPI> & {
        setShellSandboxEnforced?: (flag: boolean) => Promise<void>;
      }
    ).setShellSandboxEnforced;
    if (typeof fn !== 'function') return;
    await fn(enforced);
  }

  private async invokeRehydrateDocument(
    worker: Comlink.Remote<CADWorkerAPI>,
    doc: DocumentTree,
    preservePrecomputedShells: boolean
  ): Promise<TransferableMeshPayload[]> {
    if (preservePrecomputedShells) {
      const fn = worker.rehydrateDocument as (
        d: DocumentTree,
        options?: { preservePrecomputedShells?: boolean }
      ) => Promise<TransferableMeshPayload[]>;
      return fn(doc, { preservePrecomputedShells: true });
    }
    return worker.rehydrateDocument(doc);
  }

  private async invokePrepareShellInput(
    worker: Comlink.Remote<CADWorkerAPI>,
    doc: DocumentTree,
    feat: FeatureNode
  ): Promise<ShellSandboxInputPayload | null> {
    const fn = worker.prepareShellSandboxInput as
      | ((d: DocumentTree, f: FeatureNode) => Promise<ShellSandboxInputPayload | null>)
      | undefined;
    if (typeof fn !== 'function') return null;
    return fn(doc, feat);
  }

  private async invokeInjectShellResult(
    worker: Comlink.Remote<CADWorkerAPI>,
    featureId: string,
    fingerprint: string,
    shapeBuffer: ArrayBuffer | null,
    format: ShellTransferFormat,
    errorMessage?: string,
    failureMeta?: { failureReason?: ShellSandboxFailureReason; timedOut?: boolean }
  ): Promise<void> {
    const fn = worker.injectPrecomputedShellResult as
      | ((
          fid: string,
          fp: string,
          buf: ArrayBuffer | null,
          fmt: ShellTransferFormat,
          err?: string,
          meta?: { failureReason?: ShellSandboxFailureReason; timedOut?: boolean }
        ) => Promise<void>)
      | undefined;
    if (typeof fn !== 'function') return;
    if (
      failureMeta &&
      (failureMeta.failureReason !== undefined || failureMeta.timedOut !== undefined)
    ) {
      await fn(featureId, fingerprint, shapeBuffer, format, errorMessage, failureMeta);
      return;
    }
    await fn(featureId, fingerprint, shapeBuffer, format, errorMessage);
  }

  private hasEligibleShellFeature(doc: DocumentTree): boolean {
    const activeBodyId = doc.activeBodyId ?? doc.bodies[0]?.id;
    for (const body of doc.bodies) {
      const isBodyActive = body.id === activeBodyId;
      const rIdx = isBodyActive ? (doc.rollbackIndex ?? -1) : -1;
      const effective = rIdx >= 0 ? body.features.slice(0, rIdx + 1) : body.features;
      if (effective.some((feat) => this.isEligibleForShellSandbox(feat))) {
        return true;
      }
    }
    return false;
  }

  private async prepareRehydrateShellsIfNeeded(
    doc: DocumentTree,
    nextRemote: Comlink.Remote<CADWorkerAPI>
  ): Promise<{ telemetry: ShellSandboxRunTelemetry[]; injectedAny: boolean }> {
    const hasEligibleShell = this.hasEligibleShellFeature(doc);
    const supportsSandbox =
      typeof nextRemote.prepareShellSandboxInput === 'function' &&
      typeof nextRemote.injectPrecomputedShellResult === 'function';
    let sandboxActive =
      this.shellSandboxEnabled && Boolean(this.shellSandboxPool?.isConfigured());
    if (hasEligibleShell && this.shellSandboxEnabled && supportsSandbox && !sandboxActive) {
      sandboxActive = await this.ensureShellSandboxReady();
    }
    const enforceSandbox =
      sandboxActive || (hasEligibleShell && this.shellSandboxEnabled && supportsSandbox);
    await this.invokeSetShellSandboxEnforced(nextRemote, enforceSandbox);
    if (!sandboxActive || !hasEligibleShell) {
      return { telemetry: [], injectedAny: false };
    }
    const res = await this.precomputeShellFeaturesInSandbox(doc, {
      worker: nextRemote,
      useRunCADTask: false,
    });
    return { telemetry: res.telemetry, injectedAny: res.injectedAny };
  }

  private async precomputeShellFeaturesInSandbox(
    doc: DocumentTree,
    options?: {
      worker?: Comlink.Remote<CADWorkerAPI>;
      useRunCADTask?: boolean;
      stopBeforeFeatureId?: string;
      isPreview?: boolean;
      signal?: AbortSignal;
    }
  ): Promise<{
    telemetry: ShellSandboxRunTelemetry[];
    injectedAny: boolean;
    cancelled?: boolean;
    failedFeatureError?: string;
    failedShellError?: ShellSandboxError;
  }> {
    const telemetry: ShellSandboxRunTelemetry[] = [];
    let injectedAny = false;
    let failedFeatureError: string | undefined;
    let failedShellError: ShellSandboxError | undefined;
    if (!this.shellSandboxEnabled || !this.shellSandboxPool?.isConfigured()) {
      return { telemetry, injectedAny };
    }

    const useRunCADTask = options?.useRunCADTask ?? true;
    const isPreview = Boolean(options?.isPreview);
    const signal = options?.signal;
    const targetWorker = options?.worker ?? this.getCADWorker();
    if (
      typeof targetWorker.prepareShellSandboxInput !== 'function' ||
      typeof targetWorker.injectPrecomputedShellResult !== 'function'
    ) {
      return { telemetry, injectedAny };
    }

    const callWorker = <T>(
      task: (w: Comlink.Remote<CADWorkerAPI>) => Promise<T>
    ): Promise<T> => (useRunCADTask ? this.runCADTask(task) : task(targetWorker));

    const attemptedInRound = new Set<string>();
    const runCountByFeature = new Map<string, number>();
    const activeBodyId = doc.activeBodyId ?? doc.bodies[0]?.id;
    const stopBeforeId = options?.stopBeforeFeatureId;

    const bodiesToProcess = stopBeforeId
      ? doc.bodies.filter((b) => b.features.some((f) => f.id === stopBeforeId))
      : doc.bodies;

    for (const body of bodiesToProcess) {
      const isBodyActive = body.id === activeBodyId;
      const rIdx = isBodyActive ? (doc.rollbackIndex ?? -1) : -1;
      const effective = rIdx >= 0 ? body.features.slice(0, rIdx + 1) : body.features;
      let bodyShellFailed = false;

      for (const feat of effective) {
        if (stopBeforeId && feat.id === stopBeforeId) {
          break;
        }
        if (isPreview && signal?.aborted) {
          return { telemetry, injectedAny, cancelled: true };
        }
        if (!this.isEligibleForShellSandbox(feat)) continue;
        if (bodyShellFailed || attemptedInRound.has(feat.id)) continue;

        let input: ShellSandboxInputPayload | null;
        try {
          input = await callWorker((w) => this.invokePrepareShellInput(w, doc, feat));
        } catch (prepErr) {
          bodyShellFailed = true;
          failedFeatureError = prepErr instanceof Error ? prepErr.message : String(prepErr);
          continue;
        }
        if (isPreview && signal?.aborted) {
          return { telemetry, injectedAny, cancelled: true };
        }
        if (!input) continue;

        attemptedInRound.add(feat.id);
        const featureRunCount = (runCountByFeature.get(input.featureId) ?? 0) + 1;
        runCountByFeature.set(input.featureId, featureRunCount);

        const previewJobSeq = isPreview ? this.nextPreviewSandboxJobSeq++ : undefined;
        if (isPreview && previewJobSeq !== undefined) {
          this.activePreviewSandboxJobSeq = previewJobSeq;
        }

        const isFormalShell = !isPreview && !this.hasCustomShellDegradedTimeout;
        let resp: ShellSandboxRunResponse;
        try {
          resp = await this.shellSandboxPool.executeShell(
            {
              featureId: input.featureId,
              shapeBuffer: input.shapeBuffer,
              format: input.format,
              openingFaceIndices: input.openingFaceIndices,
              ...(input.openingFaceAnchors
                ? { openingFaceAnchors: input.openingFaceAnchors }
                : {}),
              ...(input.targetSolidAnchor
                ? { targetSolidAnchor: input.targetSolidAnchor }
                : {}),
              ...(input.faceThicknessOverrides
                ? { faceThicknessOverrides: input.faceThicknessOverrides }
                : {}),
              signedOffset: input.signedOffset,
              closingTolerance: input.closingTolerance,
              softDeadlineMs: isFormalShell
                ? SHELL_MULTI_THICKNESS_SOFT_DEADLINE_MS
                : SHELL_FORMAL_SOFT_DEADLINE_MS,
              optionsBitmask:
                SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC | SHELL_V2_OPTIONS.PACK_BIN_RESULT,
              wantPreviewMesh: false,
            },
            {
              hardTimeoutMs: isFormalShell
                ? SHELL_MULTI_THICKNESS_HARD_TIMEOUT_MS
                : this.shellDegradedTimeoutMs,
              degradedMode: true,
              ...(isPreview && signal ? { signal } : {}),
              ...(previewJobSeq !== undefined ? { jobSeq: previewJobSeq } : {}),
            }
          );
        } finally {
          if (previewJobSeq !== undefined && this.activePreviewSandboxJobSeq === previewJobSeq) {
            this.activePreviewSandboxJobSeq = null;
          }
        }

        if (isPreview && (signal?.aborted || resp.cancelled || resp.failureReason === 'CANCELLED')) {
          return { telemetry, injectedAny, cancelled: true };
        }

        telemetry.push({
          featureId: input.featureId,
          runCount: featureRunCount,
          ok: resp.ok,
          timedOut: resp.timedOut,
          hardTerminated: resp.hardTerminated,
          cancelled: resp.cancelled,
          failureReason: resp.failureReason,
          errorMessage: resp.errorMessage,
          phaseTimings: resp.phaseTimings,
          totalMs: resp.totalMs,
        });

        await callWorker((w) => {
          const outBuf = resp.ok && resp.shapeBuffer ? resp.shapeBuffer : null;
          return this.invokeInjectShellResult(
            w,
            input.featureId,
            input.fingerprint,
            outBuf ? Comlink.transfer(outBuf, [outBuf]) : null,
            resp.format,
            resp.ok ? undefined : resp.errorMessage,
            resp.ok
              ? undefined
              : { failureReason: resp.failureReason, timedOut: resp.timedOut }
          );
        });
        injectedAny = true;

        if (!resp.ok) {
          bodyShellFailed = true;
          const failureReason = resolveShellFailureReason(resp);
          const msg = resp.errorMessage ?? '隔離抽殼沙盒運算失敗或逾時';
          failedFeatureError = msg;
          failedShellError = new ShellSandboxError(msg, {
            failureReason,
            timedOut: resp.timedOut,
            cancelled: Boolean(resp.cancelled),
            riskFlags: resp.riskFlags ?? 0,
            phaseTimings: resp.phaseTimings,
            statusCode: resp.statusCode,
          });
        }
      }
    }
    return { telemetry, injectedAny, failedFeatureError, failedShellError };
  }

  /**
   * 預熱備用 CAD Worker，以便高水位記憶體回收時快速接手
   */
  public async prewarmStandbyCADWorker(wasmBinary?: ArrayBuffer): Promise<boolean> {
    if (this.memoryProfile === 'TABLET') {
      return false;
    }
    if (this.standbyCADWorkerRemote) {
      return this.standbyCADReady;
    }
    const pair = this.createCADWorkerPair();
    this.standbyCADWorkerInstance = pair.instance;
    this.standbyCADWorkerRemote = pair.remote;

    const targetBinary = wasmBinary ?? this.lastWasmBinary;
    if (
      typeof pair.remote.initKernel === 'function' &&
      (targetBinary !== undefined || this.cadReady)
    ) {
      const ok = await pair.remote.initKernel(targetBinary);
      this.standbyCADReady = ok;
      return ok;
    }
    this.standbyCADReady = false;
    return false;
  }

  public hasStandbyCADWorker(): boolean {
    return this.standbyCADWorkerRemote !== null;
  }

  /**
   * 紀錄最新文件快照供熱回收重水合使用
   */
  public setLastDocumentSnapshot(doc: DocumentTree | null): void {
    this.lastKnownDocument = doc;
  }

  public getLastDocumentSnapshot(): DocumentTree | null {
    return this.lastKnownDocument;
  }

  private abortActiveSandboxPreview(): void {
    const controller = this.activePreviewAbortController;
    this.activePreviewAbortController = null;
    if (controller && !controller.signal.aborted) {
      controller.abort();
    }
    const activeJobSeq = this.activePreviewSandboxJobSeq;
    this.activePreviewSandboxJobSeq = null;
    if (activeJobSeq !== null) {
      this.shellSandboxPool?.cancelJob(activeJobSeq);
    }
  }

  /**
   * 讀取即時預覽排程遙測數據（只讀副本）
   */
  public getPreviewDispatchStats(): PreviewDispatchStats {
    return { ...this.previewStats };
  }

  /**
   * 重置即時預覽排程遙測計數器
   */
  public resetPreviewDispatchStats(): void {
    this.previewStats = {
      requestedCount: 0,
      cancelledPendingCount: 0,
      workerDispatchedCount: 0,
      staleDiscardedCount: 0,
      failedCount: 0,
      cancelCallsCount: 0,
    };
  }

  /**
   * 取得目前最新預覽世代序號（供 UI Session 區分外部取消與幾何回傳 null）
   */
  public getLatestPreviewSeq(): number {
    return this.latestPreviewSeq;
  }

  /**
   * 主動取消所有尚未執行的佇列中特徵預覽，並立即中止執行中的抽殼沙盒預覽，防止連續編輯造成阻塞
   */
  public cancelPendingPreviews(): void {
    this.previewStats.cancelCallsCount += 1;
    this.latestPreviewSeq += 1;
    this.abortActiveSandboxPreview();
  }

  /**
   * 執行文件重算並於同一個活躍 CAD Worker 代理（熱回收前）取得對應 metadata，
   * 隨後再進行記憶體高水位檢查與無縫熱回收。
   */
  public async recomputeDocumentWithMetadata(
    doc: DocumentTree
  ): Promise<RecomputeDocumentResult> {
    this.cancelPendingPreviews();
    this.lastKnownDocument = doc;
    const hasEligibleShell = this.hasEligibleShellFeature(doc);
    const candidateWorker =
      hasEligibleShell && this.shellSandboxEnabled ? this.getCADWorker() : null;
    const supportsSandbox = Boolean(
      candidateWorker &&
        typeof candidateWorker.prepareShellSandboxInput === 'function' &&
        typeof candidateWorker.injectPrecomputedShellResult === 'function'
    );
    let sandboxActive =
      this.shellSandboxEnabled && Boolean(this.shellSandboxPool?.isConfigured());
    if (hasEligibleShell && this.shellSandboxEnabled && supportsSandbox && !sandboxActive) {
      sandboxActive = await this.ensureShellSandboxReady();
    }
    const hasShell = sandboxActive && hasEligibleShell;
    const enforceSandbox =
      sandboxActive || (hasEligibleShell && this.shellSandboxEnabled && supportsSandbox);
    let shellPrecompute: { telemetry: ShellSandboxRunTelemetry[]; injectedAny: boolean } = {
      telemetry: [],
      injectedAny: false,
    };
    if (hasShell) {
      await this.runCADTask((worker) =>
        this.invokeSetShellSandboxEnforced(worker, true)
      );
      shellPrecompute = await this.precomputeShellFeaturesInSandbox(doc);
    }

    const { payloads, metadata } = await this.runCADTask(async (worker) => {
      if (!hasShell) {
        const setFn = (
          worker as Comlink.Remote<CADWorkerAPI> & {
            setShellSandboxEnforced?: (flag: boolean) => Promise<void>;
          }
        ).setShellSandboxEnforced;
        if (typeof setFn === 'function') {
          await setFn(enforceSandbox);
        }
      }
      const nextPayloads = await worker.recomputeDocument(doc);
      const nextMetadata =
        typeof worker.getLastRecomputeMetadata === 'function'
          ? await worker.getLastRecomputeMetadata()
          : null;
      return { payloads: nextPayloads, metadata: nextMetadata };
    });

    await this.checkMemoryAndRecycle();

    return {
      payloads,
      metadata,
      shellSandboxTelemetry: shellPrecompute.telemetry,
    };
  }

  /**
   * 執行文件重算並自動進行記憶體高水位檢查與無縫熱回收
   */
  public async recomputeDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]> {
    const result = await this.recomputeDocumentWithMetadata(doc);
    return result.payloads;
  }

  /**
   * 透過 CAD Worker 佇列讀取 STEP 串流（確保等待任何進行中的新建文件重置與熱回收）
   */
  public async loadStepStream(
    featureId: string,
    stepBuffer: ArrayBuffer
  ): Promise<TransferableMeshPayload | null> {
    return this.runCADTask(async (worker) => {
      if (typeof worker.loadStepStream !== 'function') {
        return null;
      }
      return worker.loadStepStream(featureId, stepBuffer);
    });
  }

  /**
   * 新建文件時序列化清空 CAD Worker 快取；若 WASM Heap 超過門檻則無縫熱回收重建乾淨 Worker
   */
  public async resetCADWorkerForNewDocument(doc?: DocumentTree): Promise<boolean> {
    const prevReset = this.pendingNewDocResetPromise;
    let recycled = false;
    const resetRun: Promise<void> = (async () => {
      if (prevReset) {
        await prevReset.catch(() => {});
      }
      await this.waitForCADIdle();
      const worker = this.getCADWorker();
      await worker.disposeAll();
      this.lastKnownDocument = doc ?? null;
      if (this.cadReady && typeof worker.getMemoryTelemetry === 'function') {
        const telemetry = await worker.getMemoryTelemetry();
        this.lastMemoryTelemetry = telemetry;
        if (telemetry.wasmHeapBytes >= this.getNewDocRecycleThresholdBytes()) {
          recycled = await this.recycleCADWorker(doc);
        }
      }
    })().finally(() => {
      if (this.pendingNewDocResetPromise === resetRun) {
        this.pendingNewDocResetPromise = null;
      }
    });
    this.pendingNewDocResetPromise = resetRun;
    await resetRun;
    return recycled;
  }

  /**
   * 搶佔式即時預覽排程 (Last-Write-Wins)
   * 若同時間或排隊期間有更新的預覽請求抵達，較舊請求會直接略過並回傳 null
   */
  public async scheduleFeaturePreview(
    doc: DocumentTree,
    activeFeature: FeatureNode
  ): Promise<TransferableMeshPayload | null> {
    this.previewStats.requestedCount += 1;
    const mySeq = ++this.latestPreviewSeq;
    this.abortActiveSandboxPreview();
    const previewAbortController = new AbortController();
    this.activePreviewAbortController = previewAbortController;

    await Promise.resolve();
    if (mySeq !== this.latestPreviewSeq || previewAbortController.signal.aborted) {
      if (this.activePreviewAbortController === previewAbortController) {
        this.activePreviewAbortController = null;
      }
      this.previewStats.cancelledPendingCount += 1;
      return null;
    }

    const executePreview = async (): Promise<TransferableMeshPayload | null> => {
      if (mySeq !== this.latestPreviewSeq || previewAbortController.signal.aborted) {
        this.previewStats.cancelledPendingCount += 1;
        return null;
      }

      try {
        // Sprint 2 / Wave 3B-4: 若為任意未抑制 THICK_SOLID 預覽且啟用沙盒，一律按需冷啟動並走 3s 硬上限隔離沙盒
        // （含多厚度覆寫與連續薄殼），嚴禁任何繞道退回主 CAD Worker 執行 makeThickSolid。
        if (this.isEligibleForShellSandbox(activeFeature) && this.shellSandboxEnabled) {
          const worker = this.getCADWorker();
          const supportsSandbox =
            typeof worker.prepareShellSandboxInput === 'function' &&
            typeof worker.injectPrecomputedShellResult === 'function';
          if (supportsSandbox) {
            let sandboxPool = this.shellSandboxPool;
            if (!sandboxPool?.isConfigured()) {
              await this.ensureShellSandboxReady();
              if (mySeq !== this.latestPreviewSeq || previewAbortController.signal.aborted) {
                this.previewStats.cancelledPendingCount += 1;
                return null;
              }
              sandboxPool = this.shellSandboxPool;
            }
            if (!sandboxPool || !sandboxPool.isConfigured()) {
              throw new ShellSandboxError('隔離抽殼沙盒初始化失敗，無法執行薄殼預覽', {
                failureReason: 'INIT_FAILED',
                timedOut: false,
                cancelled: false,
                riskFlags: 0,
              });
            }

            await this.runCADTask((w) => this.invokeSetShellSandboxEnforced(w, true));
            if (mySeq !== this.latestPreviewSeq || previewAbortController.signal.aborted) {
              this.previewStats.cancelledPendingCount += 1;
              return null;
            }

            // 若上游尚有更早的未抑制薄殼，先依序透過沙盒預計算並注入
            const upstreamPrecompute = await this.precomputeShellFeaturesInSandbox(doc, {
              stopBeforeFeatureId: activeFeature.id,
              isPreview: true,
              signal: previewAbortController.signal,
            });
            if (
              upstreamPrecompute.cancelled ||
              mySeq !== this.latestPreviewSeq ||
              previewAbortController.signal.aborted
            ) {
              this.previewStats.cancelledPendingCount += 1;
              return null;
            }
            if (upstreamPrecompute.failedShellError) {
              throw upstreamPrecompute.failedShellError;
            }
            if (upstreamPrecompute.failedFeatureError) {
              throw new ShellSandboxError(upstreamPrecompute.failedFeatureError, {
                failureReason: 'UNSUPPORTED_GEOMETRY',
                timedOut: false,
                cancelled: false,
                riskFlags: 0,
              });
            }

            const input = await this.runCADTask((w) =>
              this.invokePrepareShellInput(w, doc, activeFeature)
            );
            if (mySeq !== this.latestPreviewSeq || previewAbortController.signal.aborted) {
              this.previewStats.cancelledPendingCount += 1;
              return null;
            }
            if (!input) {
              return null;
            }

            const previewJobSeq = this.nextPreviewSandboxJobSeq++;
            this.activePreviewSandboxJobSeq = previewJobSeq;
            this.previewStats.workerDispatchedCount += 1;
            let resp: ShellSandboxRunResponse;
            try {
              resp = await sandboxPool.executeShell(
                {
                  featureId: input.featureId,
                  shapeBuffer: input.shapeBuffer,
                  format: input.format,
                  openingFaceIndices: input.openingFaceIndices,
                  ...(input.openingFaceAnchors
                    ? { openingFaceAnchors: input.openingFaceAnchors }
                    : {}),
                  ...(input.targetSolidAnchor
                    ? { targetSolidAnchor: input.targetSolidAnchor }
                    : {}),
                  ...(input.faceThicknessOverrides
                    ? { faceThicknessOverrides: input.faceThicknessOverrides }
                    : {}),
                  signedOffset: input.signedOffset,
                  closingTolerance: input.closingTolerance,
                  softDeadlineMs: SHELL_PREVIEW_SOFT_DEADLINE_MS,
                  optionsBitmask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC,
                  wantPreviewMesh: true,
                },
                {
                  hardTimeoutMs: this.shellNormalTimeoutMs,
                  degradedMode: false,
                  signal: previewAbortController.signal,
                  jobSeq: previewJobSeq,
                }
              );
            } finally {
              if (this.activePreviewSandboxJobSeq === previewJobSeq) {
                this.activePreviewSandboxJobSeq = null;
              }
            }

            if (
              resp.cancelled ||
              resp.failureReason === 'CANCELLED' ||
              mySeq !== this.latestPreviewSeq ||
              previewAbortController.signal.aborted
            ) {
              this.previewStats.staleDiscardedCount += 1;
              return null;
            }
            if (!resp.ok) {
              const failureReason = resolveShellFailureReason(resp);
              throw new ShellSandboxError(
                resp.errorMessage ?? '薄殼壁厚過大、逾時或造成幾何內部自相交潰縮',
                {
                  failureReason,
                  timedOut: resp.timedOut,
                  cancelled: Boolean(resp.cancelled),
                  riskFlags: resp.riskFlags ?? 0,
                  phaseTimings: resp.phaseTimings,
                  statusCode: resp.statusCode,
                }
              );
            }
            return resp.previewMesh ?? null;
          }
        }

        this.previewStats.workerDispatchedCount += 1;
        const result = await this.runCADTask((worker) =>
          worker.generateFeaturePreview(doc, activeFeature, mySeq)
        );
        if (mySeq !== this.latestPreviewSeq || previewAbortController.signal.aborted) {
          this.previewStats.staleDiscardedCount += 1;
          return null;
        }
        return result;
      } catch (err) {
        this.previewStats.failedCount += 1;
        throw err;
      }
    };

    const nextTask = this.previewChain
      .then(executePreview, executePreview)
      .finally(() => {
        if (this.activePreviewAbortController === previewAbortController) {
          this.activePreviewAbortController = null;
        }
      });
    this.previewChain = nextTask.then(
      () => undefined,
      () => undefined
    );
    return nextTask;
  }

  /**
   * 查詢 CAD Worker 記憶體遙測，若超過高水位則安全觸發雙 Worker 熱回收
   */
  public async checkMemoryAndRecycle(
    telemetryOverride?: WorkerMemoryTelemetry
  ): Promise<boolean> {
    let telemetry: WorkerMemoryTelemetry | undefined = telemetryOverride;
    if (!telemetry) {
      const worker = this.getCADWorker();
      if (typeof worker.getMemoryTelemetry !== 'function') {
        return false;
      }
      telemetry = await this.runCADTask((w) => w.getMemoryTelemetry());
    }

    this.lastMemoryTelemetry = telemetry;
    if (telemetry.wasmHeapBytes >= this.highWatermarkBytes) {
      return this.recycleCADWorker();
    }
    return false;
  }

  /**
   * 執行雙 Worker 熱回收：等待進行中任務完成 -> 啟動/取用備用 Worker ->
   * 重水合最後已知文件 -> 切換活躍指標 -> 終止舊 Worker 釋放 WASM Heap
   */
  public async recycleCADWorker(docOverride?: DocumentTree): Promise<boolean> {
    if (this.recyclePromise) {
      return this.recyclePromise;
    }

    const runRecycle = async (): Promise<boolean> => {
      await this.waitForCADIdle();

      let nextInstance: Worker;
      let nextRemote: Comlink.Remote<CADWorkerAPI>;
      let nextInitialized = false;

      if (this.standbyCADWorkerInstance && this.standbyCADWorkerRemote) {
        nextInstance = this.standbyCADWorkerInstance;
        nextRemote = this.standbyCADWorkerRemote;
        nextInitialized = this.standbyCADReady;
        this.standbyCADWorkerInstance = null;
        this.standbyCADWorkerRemote = null;
        this.standbyCADReady = false;
      } else {
        const pair = this.createCADWorkerPair();
        nextInstance = pair.instance;
        nextRemote = pair.remote;
      }

      try {
        if (!nextInitialized && typeof nextRemote.initKernel === 'function') {
          const ok = await nextRemote.initKernel(this.lastWasmBinary);
          if (!ok) {
            throw new Error('Failed to initialize replacement CAD Worker during hot recycle');
          }
        }

        const docToRehydrate = docOverride ?? this.lastKnownDocument;
        if (docToRehydrate && typeof nextRemote.rehydrateDocument === 'function') {
          const rehydrateShells = await this.prepareRehydrateShellsIfNeeded(
            docToRehydrate,
            nextRemote
          );
          await this.invokeRehydrateDocument(
            nextRemote,
            docToRehydrate,
            rehydrateShells.injectedAny
          );
        } else {
          const sandboxActive =
            this.shellSandboxEnabled && Boolean(this.shellSandboxPool?.isConfigured());
          await this.invokeSetShellSandboxEnforced(nextRemote, sandboxActive);
        }
      } catch (err) {
        this.releaseWorkerPair(nextInstance, nextRemote);
        throw err;
      }

      const oldInstance = this.cadWorkerInstance;
      const oldRemote = this.cadWorkerRemote;

      this.cadWorkerInstance = nextInstance;
      this.cadWorkerRemote = nextRemote;
      this.cadReady = true;
      this.recycleCount += 1;

      this.releaseWorkerPair(oldInstance, oldRemote);
      return true;
    };

    this.recyclePromise = runRecycle().finally(() => {
      this.recyclePromise = null;
    });

    return this.recyclePromise;
  }

  public getRecycleCount(): number {
    return this.recycleCount;
  }

  public getMemoryProfile(): WorkerMemoryProfile {
    return this.memoryProfile;
  }

  public getNewDocRecycleThresholdBytes(): number {
    return this.newDocRecycleThresholdBytes;
  }

  public setMemoryProfile(profile: WorkerMemoryProfile): void {
    this.memoryProfile = profile;
    if (!this.hasCustomMemoryHighWatermark) {
      this.highWatermarkBytes =
        profile === 'TABLET'
          ? TABLET_CAD_MEMORY_HIGH_WATERMARK_BYTES
          : DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES;
    }
    this.newDocRecycleThresholdBytes =
      profile === 'TABLET'
        ? TABLET_NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES
        : NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES;

    if (profile === 'TABLET') {
      this.terminateStandbyCADWorker();
      this.shellSandboxPool?.setMemoryPolicy({
        disableStandby: true,
        recycleAfterJob: true,
      });
    } else {
      this.shellSandboxPool?.setMemoryPolicy({
        disableStandby: false,
        recycleAfterJob: false,
      });
    }
  }

  /**
   * 頁面切至背景時執行安全記憶體回收：中止進行中沙盒預覽、釋放 standby CAD 與閒置沙盒槽；
   * 若已知 CAD Heap 超標且無進行中任務，安全執行一次熱回收。
   */
  public async handleVisibilityHidden(): Promise<{
    releasedSandboxSlots: number;
    terminatedStandbyCad: boolean;
    recycledCad: boolean;
  }> {
    this.abortActiveSandboxPreview();
    const terminatedStandbyCad = this.hasStandbyCADWorker();
    this.terminateStandbyCADWorker();
    const releasedSandboxSlots = this.shellSandboxPool?.releaseIdleSlots() ?? 0;

    let recycledCad = false;
    if (
      this.lastMemoryTelemetry &&
      this.lastMemoryTelemetry.wasmHeapBytes >= this.highWatermarkBytes &&
      this.inflightCADTasks === 0 &&
      !this.recyclePromise
    ) {
      try {
        recycledCad = await this.recycleCADWorker();
      } catch {
        recycledCad = false;
      }
    }

    return {
      releasedSandboxSlots,
      terminatedStandbyCad,
      recycledCad,
    };
  }

  public getHighWatermarkBytes(): number {
    return this.highWatermarkBytes;
  }

  public setHighWatermarkBytes(bytes: number): void {
    this.hasCustomMemoryHighWatermark = true;
    this.highWatermarkBytes = bytes;
  }

  public getLastMemoryTelemetry(): WorkerMemoryTelemetry | null {
    return this.lastMemoryTelemetry;
  }

  /**
   * 檢查 CAD 核心是否已完成初始化就緒
   */
  public isCADReady(): boolean {
    return this.cadReady;
  }

  /**
   * 檢查 Sketch Worker 是否已實例化就緒
   */
  public isSketchReady(): boolean {
    return this.sketchReady;
  }

  /**
   * 監聽 CAD Worker 錯誤事件
   */
  public onCADError(listener: WorkerErrorListener): () => void {
    this.cadErrorListeners.add(listener);
    return () => this.cadErrorListeners.delete(listener);
  }

  /**
   * 監聽 Sketch Worker 錯誤事件
   */
  public onSketchError(listener: WorkerErrorListener): () => void {
    this.sketchErrorListeners.add(listener);
    return () => this.sketchErrorListeners.delete(listener);
  }

  /**
   * 終止備用 CAD Worker 實例並釋放資源
   */
  public terminateStandbyCADWorker(): void {
    this.releaseWorkerPair(this.standbyCADWorkerInstance, this.standbyCADWorkerRemote);
    this.standbyCADWorkerInstance = null;
    this.standbyCADWorkerRemote = null;
    this.standbyCADReady = false;
  }

  /**
   * 終止 CAD Worker 實例並釋放資源
   */
  public terminateCADWorker(): void {
    this.shellSandboxLifecycleEpoch += 1;
    this.releaseWorkerPair(this.cadWorkerInstance, this.cadWorkerRemote);
    this.cadWorkerInstance = null;
    this.cadWorkerRemote = null;
    this.cadReady = false;
    this.cadInitPromise = null;
    this.terminateStandbyCADWorker();
    if (this.shellSandboxPool) {
      this.shellSandboxDisposedWorkersTotal += this.shellSandboxPool.getStats().totalSlotsSpawned;
      this.shellSandboxPool.dispose();
      this.shellSandboxPool = null;
    }
    this.shellSandboxPrewarmPromise = null;
    this.recyclePromise = null;
    this.pendingNewDocResetPromise = null;
  }

  /**
   * 終止 Sketch Worker 實例並釋放資源
   */
  public terminateSketchWorker(): void {
    if (this.sketchWorkerRemote) {
      try {
        this.sketchWorkerRemote[Comlink.releaseProxy]();
      } catch {
        // ignore
      }
      this.sketchWorkerRemote = null;
    }
    if (this.sketchWorkerInstance) {
      this.sketchWorkerInstance.terminate();
      this.sketchWorkerInstance = null;
    }
    this.sketchReady = false;
  }

  /**
   * 取得或延遲建立零 WASM 負擔之 Assembly Solver Worker
   */
  public getAssemblySolverWorker(): Comlink.Remote<AssemblySolverWorkerAPI> {
    if (!this.assemblySolverWorkerRemote) {
      if (typeof Worker === 'undefined') {
        throw new Error('Assembly Solver Worker is unavailable in non-Worker environment');
      }
      this.assemblySolverWorkerInstance = new Worker(
        new URL('./assembly/assembly.worker.ts', import.meta.url),
        { type: 'module' }
      );
      this.assemblySolverWorkerRemote = Comlink.wrap<AssemblySolverWorkerAPI>(
        this.assemblySolverWorkerInstance
      );
    }
    return this.assemblySolverWorkerRemote;
  }

  /**
   * 終止 Assembly Solver Worker 實例並釋放資源
   */
  public terminateAssemblySolverWorker(): void {
    if (this.assemblySolverWorkerRemote) {
      try {
        this.assemblySolverWorkerRemote[Comlink.releaseProxy]();
      } catch {
        // ignore
      }
      this.assemblySolverWorkerRemote = null;
    }
    if (this.assemblySolverWorkerInstance) {
      this.assemblySolverWorkerInstance.terminate();
      this.assemblySolverWorkerInstance = null;
    }
  }

  /**
   * 取得隔離干涉檢驗沙盒 Watchdog 管理器
   */
  public getInterferenceSandboxPool(): InterferenceSandboxPool {
    if (!this.interferenceSandboxPool) {
      this.interferenceSandboxPool = new InterferenceSandboxPool();
    }
    this.interferenceSandboxPool.setWasmSource(this.cachedWasmModule, this.lastWasmBinary);
    return this.interferenceSandboxPool;
  }

  public terminateInterferenceSandboxPool(): void {
    if (this.interferenceSandboxPool) {
      this.interferenceSandboxPool.dispose();
      this.interferenceSandboxPool = null;
    }
  }

  /**
   * 終止所有 Worker 實例
   */
  public terminateAll(): void {
    this.terminateCADWorker();
    this.terminateSketchWorker();
    this.terminateAssemblySolverWorker();
    this.terminateInterferenceSandboxPool();
  }
}

/** 全域單例 WorkerPool */
export const workerPool = new WorkerPool();
