/**
 * 雙槽熱備份隔離抽殼沙盒池 (ShellSandboxPool)
 * File: FreeWebCad/src/workers/shellSandboxPool.ts
 *
 * 實作「3 秒常規上限／4.5 秒硬殺線」搶佔式瀏覽器 Watchdog：
 * 1. 快取單一已編譯 WebAssembly.Module（零重下載、零重編譯分發）。
 * 2. 常駐「1 活躍執行沙盒 ＋ 1 已完成實例化之空載熱備份沙盒」。
 * 3. 當單對面深層求交陷入無輪詢死迴圈超過硬上限時，立刻對活躍沙盒執行 worker.terminate() 強制釋放執行緒與線性記憶體，
 *    並以 0 ms 延遲將熱備份晉升為活躍沙盒，同步背景非同步補齊下一名熱備份，確保主狀態 Worker 與 UI 永不卡死。
 */

import * as Comlink from 'comlink';
import type {
  ShellSandboxRunRequest,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
} from '../types/worker-rpc';

export const SHELL_NORMAL_HARD_TIMEOUT_MS = 3000;
export const SHELL_DEGRADED_HARD_TIMEOUT_MS = 4500;
export const SHELL_DEFAULT_SOFT_DEADLINE_MS = 2600;

export interface ShellSandboxPoolOptions {
  createSandboxWorker?: () => Worker;
  wrapSandboxWorker?: (worker: Worker) => Comlink.Remote<ShellSandboxWorkerAPI>;
  normalTimeoutMs?: number;
  degradedTimeoutMs?: number;
}

interface SandboxSlot {
  id: number;
  worker: Worker;
  remote: Comlink.Remote<ShellSandboxWorkerAPI>;
  readyPromise: Promise<boolean>;
  ready: boolean;
}

export interface ShellSandboxPoolStats {
  hasActive: boolean;
  hasStandby: boolean;
  standbyReady: boolean;
  hardTerminateCount: number;
  standbyPromotions: number;
  moduleCacheHits: number;
}

export class ShellSandboxPool {
  private activeSlot: SandboxSlot | null = null;
  private standbySlot: SandboxSlot | null = null;
  private cachedModule: WebAssembly.Module | null = null;
  private cachedBinary: ArrayBuffer | null = null;
  private nextSlotId = 1;

  private options: ShellSandboxPoolOptions;
  private normalTimeoutMs: number;
  private degradedTimeoutMs: number;

  private hardTerminateCount = 0;
  private standbyPromotions = 0;
  private moduleCacheHits = 0;
  private disposed = false;

  constructor(options: ShellSandboxPoolOptions = {}) {
    this.options = options;
    this.normalTimeoutMs = options.normalTimeoutMs ?? SHELL_NORMAL_HARD_TIMEOUT_MS;
    this.degradedTimeoutMs = options.degradedTimeoutMs ?? SHELL_DEGRADED_HARD_TIMEOUT_MS;
  }

  /**
   * 註冊已預編譯之 WebAssembly.Module（或退回 ArrayBuffer）並啟動雙槽預熱
   */
  public async configureAndPrewarm(source: {
    wasmModule?: WebAssembly.Module;
    wasmBinary?: ArrayBuffer;
  }): Promise<boolean> {
    if (this.disposed) return false;
    if (source.wasmModule) {
      this.cachedModule = source.wasmModule;
    }
    if (source.wasmBinary) {
      this.cachedBinary = source.wasmBinary;
    }
    if (!this.cachedModule && !this.cachedBinary) {
      return false;
    }

    if (!this.activeSlot) {
      this.activeSlot = this.spawnSlot();
    }
    const activeOk = await this.activeSlot.readyPromise;
    this.replenishStandbyAsync();
    return activeOk;
  }

  public isConfigured(): boolean {
    return !this.disposed && (this.cachedModule !== null || this.cachedBinary !== null);
  }

  public getStats(): ShellSandboxPoolStats {
    return {
      hasActive: this.activeSlot !== null,
      hasStandby: this.standbySlot !== null,
      standbyReady: Boolean(this.standbySlot?.ready),
      hardTerminateCount: this.hardTerminateCount,
      standbyPromotions: this.standbyPromotions,
      moduleCacheHits: this.moduleCacheHits,
    };
  }

  private spawnSlot(): SandboxSlot {
    let worker: Worker;
    if (this.options.createSandboxWorker) {
      worker = this.options.createSandboxWorker();
    } else if (typeof Worker !== 'undefined') {
      worker = new Worker(
        new URL('./cad/shellSandbox.worker.ts', import.meta.url),
        { type: 'module' }
      );
    } else {
      throw new Error('ShellSandboxPool: Web Worker is unavailable in this environment');
    }

    const remote = this.options.wrapSandboxWorker
      ? this.options.wrapSandboxWorker(worker)
      : Comlink.wrap<ShellSandboxWorkerAPI>(worker);

    const slot: SandboxSlot = {
      id: this.nextSlotId++,
      worker,
      remote,
      readyPromise: Promise.resolve(false),
      ready: false,
    };

    slot.readyPromise = (async () => {
      try {
        let ok = false;
        if (this.cachedModule && typeof remote.initFromModule === 'function') {
          this.moduleCacheHits += 1;
          ok = await remote.initFromModule(this.cachedModule);
        } else if (this.cachedBinary && typeof remote.initFromBinary === 'function') {
          ok = await remote.initFromBinary(this.cachedBinary.slice(0));
        }
        slot.ready = ok;
        return ok;
      } catch (err) {
        console.warn(`ShellSandboxPool: slot #${slot.id} init failed:`, err);
        slot.ready = false;
        return false;
      }
    })();

    return slot;
  }

  private destroySlot(slot: SandboxSlot | null): void {
    if (!slot) return;
    try {
      slot.remote[Comlink.releaseProxy]?.();
    } catch {
      // ignore proxy release failures on terminated worker
    }
    try {
      slot.worker.terminate();
    } catch {
      // ignore terminate errors
    }
  }

  private replenishStandbyAsync(): void {
    if (this.disposed || this.standbySlot || (!this.cachedModule && !this.cachedBinary)) {
      return;
    }
    try {
      this.standbySlot = this.spawnSlot();
    } catch (err) {
      console.warn('ShellSandboxPool: background standby spawn failed:', err);
    }
  }

  /**
   * 強制終止卡死之活躍沙盒並以 0 ms 延遲晉升熱備份沙盒
   */
  private hardKillActiveAndPromoteStandby(): void {
    const doomed = this.activeSlot;
    this.activeSlot = null;
    this.hardTerminateCount += 1;

    if (this.standbySlot) {
      this.activeSlot = this.standbySlot;
      this.standbySlot = null;
      this.standbyPromotions += 1;
    }

    // 立即銷毀卡死執行緒釋放 WASM 線性記憶體
    this.destroySlot(doomed);

    // 非同步背景補齊下一名熱備份沙盒
    this.replenishStandbyAsync();
  }

  /**
   * 在雙層 Watchdog 保護下於隔離沙盒執行單次抽殼
   */
  public async executeShell(
    request: ShellSandboxRunRequest,
    options?: {
      hardTimeoutMs?: number;
      degradedMode?: boolean;
    }
  ): Promise<ShellSandboxRunResponse> {
    if (this.disposed) {
      return {
        ok: false,
        timedOut: false,
        statusCode: -10,
        riskFlags: 0,
        totalMs: 0,
        format: request.format,
        errorMessage: 'ShellSandboxPool has been disposed',
      };
    }

    const hardLimitMs = Math.min(
      this.degradedTimeoutMs,
      Math.max(
        50,
        options?.hardTimeoutMs ??
          (options?.degradedMode ? this.degradedTimeoutMs : this.normalTimeoutMs)
      )
    );

    if (!this.activeSlot) {
      this.activeSlot = this.spawnSlot();
      this.replenishStandbyAsync();
    }

    const slot = this.activeSlot;
    const ready = slot.ready ? true : await slot.readyPromise;
    if (!ready) {
      return {
        ok: false,
        timedOut: false,
        statusCode: -11,
        riskFlags: 0,
        totalMs: 0,
        format: request.format,
        errorMessage: 'Shell sandbox worker failed to initialize WASM module',
      };
    }

    const t0 = performance.now();
    const transferables: Transferable[] =
      request.shapeBuffer && request.shapeBuffer.byteLength > 0 ? [request.shapeBuffer] : [];

    let timerId: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    const timeoutPromise = new Promise<ShellSandboxRunResponse>((resolve) => {
      timerId = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.hardKillActiveAndPromoteStandby();
        resolve({
          ok: false,
          timedOut: true,
          hardTerminated: true,
          statusCode: 2,
          riskFlags: 0,
          totalMs: performance.now() - t0,
          format: request.format,
          errorMessage: `薄殼運算超過硬上限 (${Math.round(hardLimitMs)} ms) 已安全強制中止，文件狀態不受影響`,
        });
      }, hardLimitMs);
    });

    const workerPromise = (async (): Promise<ShellSandboxRunResponse> => {
      try {
        const arg =
          transferables.length > 0 && !this.options.wrapSandboxWorker
            ? Comlink.transfer(request, transferables)
            : request;
        const resp = await slot.remote.runShellSolidV2(arg);
        if (!settled) {
          settled = true;
          if (timerId !== null) clearTimeout(timerId);
        }
        return resp;
      } catch (err) {
        if (!settled) {
          settled = true;
          if (timerId !== null) clearTimeout(timerId);
          // 若沙盒因 WASM trap / abort 異常崩潰，立即汰換並晉升熱備份
          if (this.activeSlot === slot) {
            this.hardKillActiveAndPromoteStandby();
          }
        }
        return {
          ok: false,
          timedOut: false,
          hardTerminated: true,
          statusCode: -12,
          riskFlags: 0,
          totalMs: performance.now() - t0,
          format: request.format,
          errorMessage: err instanceof Error ? err.message : String(err),
        };
      }
    })();

    const result = await Promise.race([workerPromise, timeoutPromise]);
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    return result;
  }

  public dispose(): void {
    this.disposed = true;
    this.destroySlot(this.activeSlot);
    this.destroySlot(this.standbySlot);
    this.activeSlot = null;
    this.standbySlot = null;
    this.cachedModule = null;
    this.cachedBinary = null;
  }
}
