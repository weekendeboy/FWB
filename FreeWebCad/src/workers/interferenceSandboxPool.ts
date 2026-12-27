/**
 * 隔離干涉檢驗沙盒 Watchdog 管理器 (InterferenceSandboxPool)
 * File: FreeWebCad/src/workers/interferenceSandboxPool.ts
 *
 * 1. 單對運算預設 4,000 ms Watchdog 硬逾時；超時即呼叫 worker.terminate() 瞬時回收 WASM 記憶體，
 *    標記 TIMEOUT_FALLBACK 並自動重啟乾淨沙盒繼續下一對。
 * 2. 當沙盒 WASM Heap 超過 512 MB 或達 50 對重運算時主動輪替重啟。
 * 3. 支援注入 createWorker/wrapWorker 進行確定性單元測試。
 */

import * as Comlink from 'comlink';
import type {
  InterferenceSandboxPairRequest,
  InterferenceSandboxPairResponse,
  InterferenceSandboxWorkerAPI,
} from '../types/worker-rpc';

export const DEFAULT_INTERFERENCE_TIMEOUT_MS = 4000;
export const DEFAULT_INTERFERENCE_HEAP_LIMIT_BYTES = 512 * 1024 * 1024;
export const DEFAULT_INTERFERENCE_RECYCLE_PAIRS = 50;

export interface InterferenceSandboxPoolOptions {
  createWorker?: () => Worker;
  wrapWorker?: (worker: Worker) => Comlink.Remote<InterferenceSandboxWorkerAPI>;
  timeoutMs?: number;
  heapLimitBytes?: number;
  recycleEveryPairs?: number;
}

export interface InterferenceSandboxPoolStats {
  isAlive: boolean;
  hardTerminateCount: number;
  recycleCount: number;
  processedPairs: number;
  lastHeapBytes: number;
}

export class InterferenceSandboxPool {
  private worker: Worker | null = null;
  private remote: Comlink.Remote<InterferenceSandboxWorkerAPI> | null = null;
  private initPromise: Promise<void> | null = null;
  private uploadedHashes = new Set<string>();
  private cachedModule: WebAssembly.Module | null = null;
  private cachedBinary: ArrayBuffer | null = null;

  private readonly createWorkerFn?: () => Worker;
  private readonly wrapWorkerFn?: (worker: Worker) => Comlink.Remote<InterferenceSandboxWorkerAPI>;
  private readonly timeoutMs: number;
  private readonly heapLimitBytes: number;
  private readonly recycleEveryPairs: number;

  private hardTerminateCount = 0;
  private recycleCount = 0;
  private processedPairs = 0;
  private pairsSinceRecycle = 0;
  private lastHeapBytes = 0;

  constructor(options: InterferenceSandboxPoolOptions = {}) {
    this.createWorkerFn = options.createWorker;
    this.wrapWorkerFn = options.wrapWorker;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_INTERFERENCE_TIMEOUT_MS;
    this.heapLimitBytes = options.heapLimitBytes ?? DEFAULT_INTERFERENCE_HEAP_LIMIT_BYTES;
    this.recycleEveryPairs = options.recycleEveryPairs ?? DEFAULT_INTERFERENCE_RECYCLE_PAIRS;
  }

  public setWasmSource(mod?: WebAssembly.Module | null, bin?: ArrayBuffer | null): void {
    if (mod) this.cachedModule = mod;
    if (bin) this.cachedBinary = bin;
  }

  public getStats(): InterferenceSandboxPoolStats {
    return {
      isAlive: this.worker !== null,
      hardTerminateCount: this.hardTerminateCount,
      recycleCount: this.recycleCount,
      processedPairs: this.processedPairs,
      lastHeapBytes: this.lastHeapBytes,
    };
  }

  public hasUploadedHash(hash: string): boolean {
    return this.uploadedHashes.has(hash);
  }

  private async ensureWorker(): Promise<Comlink.Remote<InterferenceSandboxWorkerAPI>> {
    if (this.remote && this.worker && this.initPromise) {
      await this.initPromise;
      return this.remote;
    }

    const worker = this.createWorkerFn
      ? this.createWorkerFn()
      : new Worker(new URL('./cad/interferenceSandbox.worker.ts', import.meta.url), {
          type: 'module',
        });
    const remote = this.wrapWorkerFn
      ? this.wrapWorkerFn(worker)
      : Comlink.wrap<InterferenceSandboxWorkerAPI>(worker);

    this.worker = worker;
    this.remote = remote;
    this.uploadedHashes.clear();
    this.pairsSinceRecycle = 0;

    this.initPromise = (async () => {
      if (this.cachedModule) {
        await remote.initFromModule(this.cachedModule);
      } else if (this.cachedBinary) {
        await remote.initFromBinary(this.cachedBinary.slice(0));
      }
    })();

    await this.initPromise;
    return remote;
  }

  public terminate(isTimeout = false): void {
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // Ignore termination error
      }
      if (isTimeout) {
        this.hardTerminateCount += 1;
      } else {
        this.recycleCount += 1;
      }
    }
    this.worker = null;
    this.remote = null;
    this.initPromise = null;
    this.uploadedHashes.clear();
    this.pairsSinceRecycle = 0;
  }

  public async checkPairWithWatchdog(
    request: InterferenceSandboxPairRequest,
    customTimeoutMs?: number
  ): Promise<InterferenceSandboxPairResponse> {
    const limitMs = customTimeoutMs ?? this.timeoutMs;
    const remote = await this.ensureWorker();

    // Transfer buffers only once per worker lifetime
    const transferables: Transferable[] = [];
    const reqCopy: InterferenceSandboxPairRequest = { ...request };
    if (reqCopy.shape1Buffer && !this.uploadedHashes.has(reqCopy.contentHash1)) {
      transferables.push(reqCopy.shape1Buffer);
    } else {
      delete reqCopy.shape1Buffer;
      delete reqCopy.shape1Format;
    }
    if (reqCopy.shape2Buffer && !this.uploadedHashes.has(reqCopy.contentHash2)) {
      transferables.push(reqCopy.shape2Buffer);
    } else {
      delete reqCopy.shape2Buffer;
      delete reqCopy.shape2Format;
    }

    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const workPromise = remote.checkPair(
        transferables.length > 0 ? Comlink.transfer(reqCopy, transferables) : reqCopy
      );
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`INTERFERENCE_SANDBOX_TIMEOUT_${limitMs}MS`));
        }, limitMs);
      });

      const resp = await Promise.race([workPromise, timeoutPromise]);
      this.uploadedHashes.add(request.contentHash1);
      this.uploadedHashes.add(request.contentHash2);
      this.processedPairs += 1;
      this.pairsSinceRecycle += 1;
      this.lastHeapBytes = resp.heapBytes;

      if (
        resp.heapBytes > this.heapLimitBytes ||
        this.pairsSinceRecycle >= this.recycleEveryPairs
      ) {
        this.terminate(false);
      }

      return resp;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = msg.includes('INTERFERENCE_SANDBOX_TIMEOUT');
      this.terminate(isTimeout);

      return {
        ok: false,
        instance1Id: request.instance1Id,
        instance2Id: request.instance2Id,
        classification: isTimeout ? 'TIMEOUT_FALLBACK' : 'ERROR',
        hasCollision: false,
        volumeMm3: 0,
        surfaceAreaMm2: 0,
        effectiveThicknessMm: 0,
        heapBytes: 0,
        errorMessage: isTimeout
          ? `複雜曲面超時 (${limitMs}ms)，已擊殺並重啟沙盒 Worker`
          : msg,
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  public dispose(): void {
    this.terminate(false);
  }
}
