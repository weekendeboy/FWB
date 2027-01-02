/**
 * 雙槽熱備份隔離抽殼沙盒池 (ShellSandboxPool)
 * File: FreeWebCad/src/workers/shellSandboxPool.ts
 *
 * 實作「分段計時 + 單一串列佇列 + (slotId, jobSeq) 硬逾時與取消隔離」搶佔式瀏覽器 Watchdog：
 * 1. 快取單一已編譯 WebAssembly.Module（零重下載、零重編譯分發）。
 * 2. 常駐「1 活躍執行沙盒 ＋ 1 已完成實例化之空載熱備份沙盒」。
 * 3. 分段計時且絕不為重試重置硬上限：
 *    - initMs：初始化上限（預設 15s，可覆寫 initTimeoutMs，支援取消）。
 *    - queueWaitMs：串列佇列等候時間，不吃掉 execMs，支援取消。
 *    - execMs：單次運算硬上限（常規 3s／降級 4.5s），綁定 (slotId, jobSeq)。
 * 4. 任何逾時、取消或崩潰僅終止對應活躍槽並晉升熱備份，回傳結構化失敗結果；
 *    嚴禁退回主 CAD Worker 重跑，遲到舊回覆一律丟棄不污染後續工作。
 */

import * as Comlink from 'comlink';
import type {
  ShellSandboxFailureReason,
  ShellSandboxPhaseTimings,
  ShellSandboxRunRequest,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
} from '../types/worker-rpc';

export const SHELL_PREVIEW_SOFT_DEADLINE_MS = 2600;
export const SHELL_FORMAL_SOFT_DEADLINE_MS = 2800;
export const SHELL_NORMAL_HARD_TIMEOUT_MS = 3000;
export const SHELL_DEGRADED_HARD_TIMEOUT_MS = 4500;
export const SHELL_MULTI_THICKNESS_SOFT_DEADLINE_MS = 25000;
export const SHELL_MULTI_THICKNESS_HARD_TIMEOUT_MS = 30000;
export const SHELL_COLD_START_TIMEOUT_MS = 15000;
/** 向後相容別名（等同 SHELL_PREVIEW_SOFT_DEADLINE_MS） */
export const SHELL_DEFAULT_SOFT_DEADLINE_MS = SHELL_PREVIEW_SOFT_DEADLINE_MS;

export interface ShellSandboxPoolOptions {
  createSandboxWorker?: () => Worker;
  wrapSandboxWorker?: (worker: Worker) => Comlink.Remote<ShellSandboxWorkerAPI>;
  normalTimeoutMs?: number;
  degradedTimeoutMs?: number;
  multiThicknessTimeoutMs?: number;
  initTimeoutMs?: number;
  disableStandby?: boolean;
  recycleAfterJob?: boolean;
}

export interface ShellSandboxExecuteOptions {
  hardTimeoutMs?: number;
  degradedMode?: boolean;
  signal?: AbortSignal;
  jobSeq?: number;
}

interface SandboxSlot {
  id: number;
  worker: Worker;
  remote: Comlink.Remote<ShellSandboxWorkerAPI>;
  readyPromise: Promise<boolean>;
  ready: boolean;
  destroyed: boolean;
  activeJobSeq: number | null;
}

export interface ShellSandboxPoolStats {
  hasActive: boolean;
  hasStandby: boolean;
  standbyReady: boolean;
  hardTerminateCount: number;
  standbyPromotions: number;
  moduleCacheHits: number;
  totalSlotsSpawned: number;
  disableStandby: boolean;
  recycleAfterJob: boolean;
  postJobRecycleCount: number;
}

type SlotInitOutcome = 'READY' | 'FAILED' | 'TIMEOUT' | 'CANCELLED' | 'DISPOSED';

interface TrackedShellJob {
  jobSeq: number;
  request: ShellSandboxRunRequest;
  options?: ShellSandboxExecuteOptions;
  enqueuedAt: number;
  initMs: number;
  queueWaitMs: number;
  execStart: number | null;
  settled: boolean;
  cancelled: boolean;
  boundSlot: SandboxSlot | null;
  initTimerId: ReturnType<typeof setTimeout> | null;
  execTimerId: ReturnType<typeof setTimeout> | null;
  abortCleanup: (() => void) | null;
  resolve: (response: ShellSandboxRunResponse) => void;
  cancelHook: ((reason: 'CANCELLED' | 'DISPOSED') => void) | null;
}

function makeFailureResponse(params: {
  request: ShellSandboxRunRequest;
  jobSeq: number;
  slotId?: number;
  statusCode: number;
  failureReason: ShellSandboxFailureReason;
  errorMessage: string;
  timedOut?: boolean;
  hardTerminated?: boolean;
  cancelled?: boolean;
  phaseTimings: ShellSandboxPhaseTimings;
}): ShellSandboxRunResponse {
  return {
    ok: false,
    timedOut: Boolean(params.timedOut),
    hardTerminated: params.hardTerminated,
    cancelled: params.cancelled,
    failureReason: params.failureReason,
    jobSeq: params.jobSeq,
    slotId: params.slotId,
    statusCode: params.statusCode,
    riskFlags: 0,
    totalMs: params.phaseTimings.totalMs,
    format: params.request.format,
    errorMessage: params.errorMessage,
    phaseTimings: params.phaseTimings,
  };
}

export class ShellSandboxPool {
  private activeSlot: SandboxSlot | null = null;
  private standbySlot: SandboxSlot | null = null;
  private cachedModule: WebAssembly.Module | null = null;
  private cachedBinary: ArrayBuffer | null = null;
  private nextSlotId = 1;
  private nextJobSeq = 1;

  private options: ShellSandboxPoolOptions;
  private normalTimeoutMs: number;
  private degradedTimeoutMs: number;
  private hasCustomDegradedTimeout: boolean;
  private multiThicknessTimeoutMs: number;
  private initTimeoutMs: number;

  private pendingQueue: TrackedShellJob[] = [];
  private currentJob: TrackedShellJob | null = null;

  private hardTerminateCount = 0;
  private standbyPromotions = 0;
  private moduleCacheHits = 0;
  private totalSlotsSpawned = 0;
  private postJobRecycleCount = 0;
  private disableStandby: boolean;
  private recycleAfterJob: boolean;
  private pendingInitCancelHooks: Set<(reason: 'DISPOSED') => void> = new Set();
  private disposed = false;

  constructor(options: ShellSandboxPoolOptions = {}) {
    this.options = options;
    this.normalTimeoutMs = options.normalTimeoutMs ?? SHELL_NORMAL_HARD_TIMEOUT_MS;
    this.hasCustomDegradedTimeout = options.degradedTimeoutMs !== undefined;
    this.degradedTimeoutMs = options.degradedTimeoutMs ?? SHELL_DEGRADED_HARD_TIMEOUT_MS;
    this.multiThicknessTimeoutMs =
      options.multiThicknessTimeoutMs ?? SHELL_MULTI_THICKNESS_HARD_TIMEOUT_MS;
    this.initTimeoutMs = options.initTimeoutMs ?? SHELL_COLD_START_TIMEOUT_MS;
    this.disableStandby = Boolean(options.disableStandby);
    this.recycleAfterJob = Boolean(options.recycleAfterJob);
  }

  /**
   * 動態更新沙盒記憶體政策；若切換為 disableStandby: true，立即銷毀既有熱備份槽。
   */
  public setMemoryPolicy(policy: {
    disableStandby?: boolean;
    recycleAfterJob?: boolean;
  }): void {
    if (policy.disableStandby !== undefined) {
      this.disableStandby = policy.disableStandby;
      if (this.disableStandby && this.standbySlot) {
        this.destroySlot(this.standbySlot);
        this.standbySlot = null;
      }
    }
    if (policy.recycleAfterJob !== undefined) {
      this.recycleAfterJob = policy.recycleAfterJob;
    }
  }

  /**
   * 釋放未執行工作之備援槽與空閒活躍槽（保留 cachedModule / cachedBinary 供下次按需重啟）。
   */
  public releaseIdleSlots(): number {
    let released = 0;
    if (this.standbySlot) {
      this.destroySlot(this.standbySlot);
      this.standbySlot = null;
      released += 1;
    }
    if (this.currentJob === null && this.pendingQueue.length === 0 && this.activeSlot) {
      this.destroySlot(this.activeSlot);
      this.activeSlot = null;
      released += 1;
    }
    return released;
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

    if (!this.activeSlot || this.activeSlot.destroyed) {
      this.activeSlot = this.spawnSlot();
    }
    const slot = this.activeSlot;
    const outcome = await this.waitForSlotInit(slot, this.initTimeoutMs, null);
    if (outcome === 'TIMEOUT') {
      this.hardKillSlotAndPromoteStandby(slot);
      return false;
    }
    if (outcome === 'FAILED') {
      this.replaceFailedSlot(slot);
      return false;
    }
    if (outcome !== 'READY') {
      return false;
    }

    this.replenishStandbyAsync();
    return true;
  }

  public isConfigured(): boolean {
    return !this.disposed && (this.cachedModule !== null || this.cachedBinary !== null);
  }

  public getStats(): ShellSandboxPoolStats {
    return {
      hasActive: this.activeSlot !== null && !this.activeSlot.destroyed,
      hasStandby: this.standbySlot !== null && !this.standbySlot.destroyed,
      standbyReady: Boolean(this.standbySlot && !this.standbySlot.destroyed && this.standbySlot.ready),
      hardTerminateCount: this.hardTerminateCount,
      standbyPromotions: this.standbyPromotions,
      moduleCacheHits: this.moduleCacheHits,
      totalSlotsSpawned: this.totalSlotsSpawned,
      disableStandby: this.disableStandby,
      recycleAfterJob: this.recycleAfterJob,
      postJobRecycleCount: this.postJobRecycleCount,
    };
  }

  private allocateJobSeq(explicitSeq?: number): number {
    if (typeof explicitSeq === 'number' && Number.isFinite(explicitSeq)) {
      if (explicitSeq >= this.nextJobSeq) {
        this.nextJobSeq = Math.floor(explicitSeq) + 1;
      }
      return explicitSeq;
    }
    return this.nextJobSeq++;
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

    this.totalSlotsSpawned += 1;

    const slot: SandboxSlot = {
      id: this.nextSlotId++,
      worker,
      remote,
      readyPromise: Promise.resolve(false),
      ready: false,
      destroyed: false,
      activeJobSeq: null,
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
        if (this.disposed || slot.destroyed) {
          return false;
        }
        slot.ready = ok;
        return ok;
      } catch (err) {
        if (!slot.destroyed && !this.disposed) {
          console.warn(`ShellSandboxPool: slot #${slot.id} init failed:`, err);
        }
        slot.ready = false;
        return false;
      }
    })();

    return slot;
  }

  private destroySlot(slot: SandboxSlot | null): void {
    if (!slot) return;
    slot.destroyed = true;
    slot.ready = false;
    slot.activeJobSeq = null;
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
    if (
      this.disposed ||
      this.disableStandby ||
      (this.standbySlot && !this.standbySlot.destroyed) ||
      (!this.cachedModule && !this.cachedBinary)
    ) {
      return;
    }
    try {
      this.standbySlot = this.spawnSlot();
    } catch (err) {
      console.warn('ShellSandboxPool: background standby spawn failed:', err);
    }
  }

  /**
   * 移除初始化回傳 false 之故障槽並嘗試晉升熱備份／重建備援（不計入 watchdog 硬殺次數）
   */
  private replaceFailedSlot(targetSlot: SandboxSlot): void {
    if (targetSlot.destroyed) return;
    const wasActive = this.activeSlot === targetSlot;
    const wasStandby = this.standbySlot === targetSlot;

    if (wasActive) {
      this.activeSlot = null;
      if (this.standbySlot && !this.standbySlot.destroyed) {
        this.activeSlot = this.standbySlot;
        this.standbySlot = null;
        this.standbyPromotions += 1;
      }
    } else if (wasStandby) {
      this.standbySlot = null;
    }

    this.destroySlot(targetSlot);
    this.replenishStandbyAsync();
  }

  /**
   * 強制終止指定（或目前活躍）卡死沙盒並以 0 ms 延遲晉升熱備份沙盒；
   * 僅當 targetSlot 仍為當前 activeSlot 時才執行晉升，嚴禁誤殺新切換之槽位。
   */
  private hardKillSlotAndPromoteStandby(targetSlot?: SandboxSlot | null): void {
    const doomed = targetSlot ?? this.activeSlot;
    if (!doomed || doomed.destroyed) {
      return;
    }

    const wasActive = this.activeSlot === doomed;
    const wasStandby = this.standbySlot === doomed;
    this.hardTerminateCount += 1;

    if (wasActive) {
      this.activeSlot = null;
      if (this.standbySlot && !this.standbySlot.destroyed) {
        this.activeSlot = this.standbySlot;
        this.standbySlot = null;
        this.standbyPromotions += 1;
      }
    } else if (wasStandby) {
      this.standbySlot = null;
    }

    // 立即銷毀卡死執行緒釋放 WASM 線性記憶體
    this.destroySlot(doomed);

    // 非同步背景補齊下一名熱備份沙盒
    this.replenishStandbyAsync();
  }

  private clearJobTimers(job: TrackedShellJob): void {
    if (job.initTimerId !== null) {
      clearTimeout(job.initTimerId);
      job.initTimerId = null;
    }
    if (job.execTimerId !== null) {
      clearTimeout(job.execTimerId);
      job.execTimerId = null;
    }
  }

  private cleanupJobResources(job: TrackedShellJob): void {
    this.clearJobTimers(job);
    if (job.abortCleanup) {
      job.abortCleanup();
      job.abortCleanup = null;
    }
    job.cancelHook = null;
  }

  private settleJob(job: TrackedShellJob, response: ShellSandboxRunResponse): void {
    if (job.settled) return;
    job.settled = true;
    this.cleanupJobResources(job);
    if (job.boundSlot && job.boundSlot.activeJobSeq === job.jobSeq) {
      job.boundSlot.activeJobSeq = null;
    }
    job.boundSlot = null;
    const wasCurrent = this.currentJob === job;
    if (wasCurrent) {
      this.currentJob = null;
    }
    if (wasCurrent) {
      this.pumpQueue();
      if (
        this.recycleAfterJob &&
        this.currentJob === null &&
        this.pendingQueue.length === 0 &&
        this.activeSlot
      ) {
        this.destroySlot(this.activeSlot);
        this.activeSlot = null;
        this.postJobRecycleCount += 1;
      }
    }
    job.resolve(response);
  }

  private waitForSlotInit(
    slot: SandboxSlot,
    timeoutMs: number,
    job: TrackedShellJob | null
  ): Promise<SlotInitOutcome> {
    if (this.disposed) return Promise.resolve('DISPOSED');
    if (job?.cancelled) return Promise.resolve('CANCELLED');
    if (slot.ready && !slot.destroyed) return Promise.resolve('READY');
    if (slot.destroyed) return Promise.resolve('FAILED');

    const effectiveTimeoutMs = Math.max(1, timeoutMs);

    return new Promise<SlotInitOutcome>((resolve) => {
      let done = false;
      let timerId: ReturnType<typeof setTimeout> | null = null;

      const disposeHook = (): void => {
        finish('DISPOSED');
      };

      const finish = (outcome: SlotInitOutcome): void => {
        if (done) return;
        done = true;
        this.pendingInitCancelHooks.delete(disposeHook);
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        if (job) {
          job.initTimerId = null;
          if (job.cancelHook === cancelInit) {
            job.cancelHook = null;
          }
        }
        resolve(outcome);
      };

      const cancelInit = (reason: 'CANCELLED' | 'DISPOSED'): void => {
        finish(reason === 'DISPOSED' ? 'DISPOSED' : 'CANCELLED');
      };

      this.pendingInitCancelHooks.add(disposeHook);

      if (job) {
        job.cancelHook = cancelInit;
      }

      timerId = setTimeout(() => {
        if (done) return;
        if (slot.destroyed) {
          finish(this.disposed ? 'DISPOSED' : 'FAILED');
          return;
        }
        if (slot.ready) {
          finish('READY');
          return;
        }
        finish('TIMEOUT');
      }, effectiveTimeoutMs);

      if (job) {
        job.initTimerId = timerId;
      }

      slot.readyPromise.then(
        (ok) => {
          if (done) return;
          if (this.disposed) {
            finish('DISPOSED');
          } else if (job?.cancelled) {
            finish('CANCELLED');
          } else {
            finish(ok && !slot.destroyed ? 'READY' : 'FAILED');
          }
        },
        () => {
          if (done) return;
          finish(this.disposed ? 'DISPOSED' : 'FAILED');
        }
      );
    });
  }

  private pumpQueue(): void {
    if (this.disposed || this.currentJob !== null) return;
    while (this.pendingQueue.length > 0) {
      const next = this.pendingQueue.shift();
      if (!next || next.settled || next.cancelled) {
        continue;
      }
      this.currentJob = next;
      void this.runTrackedJob(next);
      return;
    }
  }

  private async runTrackedJob(job: TrackedShellJob): Promise<void> {
    job.queueWaitMs = performance.now() - job.enqueuedAt;

    if (this.disposed) {
      const totalMs = performance.now() - job.enqueuedAt;
      this.settleJob(
        job,
        makeFailureResponse({
          request: job.request,
          jobSeq: job.jobSeq,
          statusCode: -10,
          failureReason: 'DISPOSED',
          errorMessage: 'ShellSandboxPool has been disposed',
          phaseTimings: { initMs: 0, queueWaitMs: job.queueWaitMs, execMs: 0, totalMs },
        })
      );
      return;
    }

    if (job.cancelled) {
      const totalMs = performance.now() - job.enqueuedAt;
      this.settleJob(
        job,
        makeFailureResponse({
          request: job.request,
          jobSeq: job.jobSeq,
          statusCode: -13,
          failureReason: 'CANCELLED',
          cancelled: true,
          errorMessage: '薄殼運算已在佇列等候期間取消',
          phaseTimings: { initMs: 0, queueWaitMs: job.queueWaitMs, execMs: 0, totalMs },
        })
      );
      return;
    }

    if (!this.activeSlot || this.activeSlot.destroyed) {
      try {
        this.activeSlot = this.spawnSlot();
        this.replenishStandbyAsync();
      } catch (err) {
        const totalMs = performance.now() - job.enqueuedAt;
        this.settleJob(
          job,
          makeFailureResponse({
            request: job.request,
            jobSeq: job.jobSeq,
            statusCode: -11,
            failureReason: 'INIT_FAILED',
            errorMessage: err instanceof Error ? err.message : String(err),
            phaseTimings: { initMs: 0, queueWaitMs: job.queueWaitMs, execMs: 0, totalMs },
          })
        );
        return;
      }
    }

    const slot = this.activeSlot;
    const slotId = slot.id;

    // 階段 A：初始化計時（不吃掉 execMs，支援取消與逾時終止）
    if (!slot.ready) {
      const initStart = performance.now();
      const outcome = await this.waitForSlotInit(slot, this.initTimeoutMs, job);
      job.initMs = performance.now() - initStart;

      if (job.settled) return;

      if (outcome === 'CANCELLED' || job.cancelled) {
        const totalMs = performance.now() - job.enqueuedAt;
        this.settleJob(
          job,
          makeFailureResponse({
            request: job.request,
            jobSeq: job.jobSeq,
            slotId,
            statusCode: -13,
            failureReason: 'CANCELLED',
            cancelled: true,
            errorMessage: '薄殼運算已在沙盒初始化期間取消',
            phaseTimings: {
              initMs: job.initMs,
              queueWaitMs: job.queueWaitMs,
              execMs: 0,
              totalMs,
            },
          })
        );
        return;
      }

      if (outcome === 'DISPOSED' || this.disposed) {
        const totalMs = performance.now() - job.enqueuedAt;
        this.settleJob(
          job,
          makeFailureResponse({
            request: job.request,
            jobSeq: job.jobSeq,
            slotId,
            statusCode: -10,
            failureReason: 'DISPOSED',
            errorMessage: 'ShellSandboxPool has been disposed',
            phaseTimings: {
              initMs: job.initMs,
              queueWaitMs: job.queueWaitMs,
              execMs: 0,
              totalMs,
            },
          })
        );
        return;
      }

      if (outcome === 'TIMEOUT') {
        this.hardKillSlotAndPromoteStandby(slot);
        const totalMs = performance.now() - job.enqueuedAt;
        this.settleJob(
          job,
          makeFailureResponse({
            request: job.request,
            jobSeq: job.jobSeq,
            slotId,
            statusCode: -11,
            failureReason: 'INIT_TIMEOUT',
            timedOut: true,
            hardTerminated: true,
            errorMessage: `薄殼沙盒初始化超過上限 (${Math.round(this.initTimeoutMs)} ms) 已強制中止`,
            phaseTimings: {
              initMs: job.initMs,
              queueWaitMs: job.queueWaitMs,
              execMs: 0,
              totalMs,
            },
          })
        );
        return;
      }

      if (outcome !== 'READY') {
        this.replaceFailedSlot(slot);
        const totalMs = performance.now() - job.enqueuedAt;
        this.settleJob(
          job,
          makeFailureResponse({
            request: job.request,
            jobSeq: job.jobSeq,
            slotId,
            statusCode: -11,
            failureReason: 'INIT_FAILED',
            errorMessage: 'Shell sandbox worker failed to initialize WASM module',
            phaseTimings: {
              initMs: job.initMs,
              queueWaitMs: job.queueWaitMs,
              execMs: 0,
              totalMs,
            },
          })
        );
        return;
      }
    }

    if (job.settled || job.cancelled || this.disposed) {
      const totalMs = performance.now() - job.enqueuedAt;
      this.settleJob(
        job,
        makeFailureResponse({
          request: job.request,
          jobSeq: job.jobSeq,
          slotId,
          statusCode: this.disposed ? -10 : -13,
          failureReason: this.disposed ? 'DISPOSED' : 'CANCELLED',
          cancelled: !this.disposed,
          errorMessage: this.disposed
            ? 'ShellSandboxPool has been disposed'
            : '薄殼運算已取消',
          phaseTimings: {
            initMs: job.initMs,
            queueWaitMs: job.queueWaitMs,
            execMs: 0,
            totalMs,
          },
        })
      );
      return;
    }

    // 階段 C：運算硬上限計時，嚴格綁定 (slot.id, jobSeq)
    const requestedBudget =
      job.options?.hardTimeoutMs ??
      job.request.attemptBudgetMs ??
      (job.options?.degradedMode ? this.degradedTimeoutMs : this.normalTimeoutMs);
    const isFormalShell = !job.request.wantPreviewMesh && !this.hasCustomDegradedTimeout;
    const maxCapMs = isFormalShell ? this.multiThicknessTimeoutMs : this.degradedTimeoutMs;
    const hardLimitMs = Math.min(maxCapMs, Math.max(50, requestedBudget));

    const boundSlotId = slot.id;
    const boundJobSeq = job.jobSeq;
    slot.activeJobSeq = boundJobSeq;
    job.boundSlot = slot;
    const execStart = performance.now();
    job.execStart = execStart;

    const isStillOwning = (): boolean =>
      !job.settled &&
      !job.cancelled &&
      !this.disposed &&
      !slot.destroyed &&
      slot.id === boundSlotId &&
      slot.activeJobSeq === boundJobSeq &&
      this.currentJob === job;

    const cancelExec = (reason: 'CANCELLED' | 'DISPOSED'): void => {
      if (job.settled) return;
      const now = performance.now();
      const execMs = now - execStart;
      const totalMs = now - job.enqueuedAt;
      const ownedSlot = job.boundSlot;
      job.cancelled = reason === 'CANCELLED';
      if (ownedSlot && ownedSlot.activeJobSeq === boundJobSeq) {
        this.hardKillSlotAndPromoteStandby(ownedSlot);
      }
      this.settleJob(
        job,
        makeFailureResponse({
          request: job.request,
          jobSeq: boundJobSeq,
          slotId: boundSlotId,
          statusCode: reason === 'DISPOSED' ? -10 : -13,
          failureReason: reason,
          cancelled: reason === 'CANCELLED',
          hardTerminated: true,
          errorMessage:
            reason === 'DISPOSED'
              ? 'ShellSandboxPool has been disposed'
              : `薄殼運算已取消 (job #${boundJobSeq})，已釋放執行中沙盒`,
          phaseTimings: {
            initMs: job.initMs,
            queueWaitMs: job.queueWaitMs,
            execMs,
            totalMs,
          },
        })
      );
    };

    job.cancelHook = cancelExec;

    job.execTimerId = setTimeout(() => {
      // 嚴格守衛：若此計時器晚到且該槽已切換給其他工作或已釋放，絕不誤殺！
      if (!isStillOwning()) return;
      const now = performance.now();
      const execMs = now - execStart;
      const totalMs = now - job.enqueuedAt;
      this.hardKillSlotAndPromoteStandby(slot);
      this.settleJob(
        job,
        makeFailureResponse({
          request: job.request,
          jobSeq: boundJobSeq,
          slotId: boundSlotId,
          statusCode: 2,
          failureReason: 'EXEC_TIMEOUT',
          timedOut: true,
          hardTerminated: true,
          errorMessage: `薄殼運算超過硬上限 (${Math.round(hardLimitMs)} ms) 已安全強制中止，文件狀態不受影響`,
          phaseTimings: {
            initMs: job.initMs,
            queueWaitMs: job.queueWaitMs,
            execMs,
            totalMs,
          },
        })
      );
    }, hardLimitMs);

    const outgoingRequest: ShellSandboxRunRequest = {
      ...job.request,
      jobSeq: boundJobSeq,
      slotId: boundSlotId,
      attemptBudgetMs: hardLimitMs,
    };

    const transferables: Transferable[] =
      outgoingRequest.shapeBuffer && outgoingRequest.shapeBuffer.byteLength > 0
        ? [outgoingRequest.shapeBuffer]
        : [];
    const arg =
      transferables.length > 0 && !this.options.wrapSandboxWorker
        ? Comlink.transfer(outgoingRequest, transferables)
        : outgoingRequest;

    slot.remote.runShellSolidV2(arg).then(
      (resp) => {
        // 遲到回覆或 (slotId, jobSeq) 不匹配之舊回覆一律丟棄，不得污染後續工作
        if (!isStillOwning()) return;
        if (resp.jobSeq !== undefined && resp.jobSeq !== boundJobSeq) return;
        if (resp.slotId !== undefined && resp.slotId !== boundSlotId) return;

        const now = performance.now();
        const execMs = now - execStart;
        const totalMs = now - job.enqueuedAt;
        const failureReason: ShellSandboxFailureReason | undefined = resp.ok
          ? undefined
          : (resp.failureReason ??
              (resp.timedOut
                ? 'EXEC_TIMEOUT'
                : resp.cancelled
                  ? 'CANCELLED'
                  : undefined));

        this.settleJob(job, {
          ...resp,
          jobSeq: boundJobSeq,
          slotId: boundSlotId,
          failureReason,
          phaseTimings: {
            initMs: job.initMs,
            queueWaitMs: job.queueWaitMs,
            execMs,
            totalMs,
          },
        });
      },
      (err: unknown) => {
        // 遲到錯誤一律丟棄，避免誤殺已晉升之新槽
        if (!isStillOwning()) return;
        const now = performance.now();
        const execMs = now - execStart;
        const totalMs = now - job.enqueuedAt;
        this.hardKillSlotAndPromoteStandby(slot);
        this.settleJob(
          job,
          makeFailureResponse({
            request: job.request,
            jobSeq: boundJobSeq,
            slotId: boundSlotId,
            statusCode: -12,
            failureReason: 'WORKER_CRASH',
            hardTerminated: true,
            errorMessage: err instanceof Error ? err.message : String(err),
            phaseTimings: {
              initMs: job.initMs,
              queueWaitMs: job.queueWaitMs,
              execMs,
              totalMs,
            },
          })
        );
      }
    );
  }

  private cancelTrackedJob(job: TrackedShellJob, reason: 'CANCELLED' | 'DISPOSED'): boolean {
    if (job.settled || job.cancelled) return false;

    const queueIndex = this.pendingQueue.indexOf(job);
    if (queueIndex !== -1) {
      this.pendingQueue.splice(queueIndex, 1);
      job.cancelled = reason === 'CANCELLED';
      const now = performance.now();
      const queueWaitMs = now - job.enqueuedAt;
      this.settleJob(
        job,
        makeFailureResponse({
          request: job.request,
          jobSeq: job.jobSeq,
          statusCode: reason === 'DISPOSED' ? -10 : -13,
          failureReason: reason,
          cancelled: reason === 'CANCELLED',
          errorMessage:
            reason === 'DISPOSED'
              ? 'ShellSandboxPool has been disposed'
              : `薄殼運算已取消 (job #${job.jobSeq})`,
          phaseTimings: {
            initMs: 0,
            queueWaitMs,
            execMs: 0,
            totalMs: queueWaitMs,
          },
        })
      );
      return true;
    }

    if (this.currentJob === job) {
      job.cancelled = reason === 'CANCELLED';
      if (job.cancelHook) {
        job.cancelHook(reason);
        return true;
      }
      // 若尚未掛載 init/exec hook，立即結算並釋放 currentJob
      const now = performance.now();
      const totalMs = now - job.enqueuedAt;
      this.settleJob(
        job,
        makeFailureResponse({
          request: job.request,
          jobSeq: job.jobSeq,
          statusCode: reason === 'DISPOSED' ? -10 : -13,
          failureReason: reason,
          cancelled: reason === 'CANCELLED',
          errorMessage:
            reason === 'DISPOSED'
              ? 'ShellSandboxPool has been disposed'
              : `薄殼運算已取消 (job #${job.jobSeq})`,
          phaseTimings: {
            initMs: job.initMs,
            queueWaitMs: job.queueWaitMs,
            execMs: job.execStart !== null ? now - job.execStart : 0,
            totalMs,
          },
        })
      );
      return true;
    }

    return false;
  }

  /**
   * 取消指定序號之進行中或排隊中工作；若工作已進入活躍槽阻塞執行，強制終止該槽並晉升熱備份。
   */
  public cancelJob(jobSeq: number): boolean {
    if (this.currentJob && this.currentJob.jobSeq === jobSeq) {
      return this.cancelTrackedJob(this.currentJob, 'CANCELLED');
    }
    const queued = this.pendingQueue.find((j) => j.jobSeq === jobSeq);
    if (queued) {
      return this.cancelTrackedJob(queued, 'CANCELLED');
    }
    return false;
  }

  /**
   * 取消所有進行中與排隊中之抽殼工作。
   */
  public cancelAllPending(): number {
    let cancelledCount = 0;
    const queuedCopy = this.pendingQueue.slice();
    for (const job of queuedCopy) {
      if (this.cancelTrackedJob(job, 'CANCELLED')) {
        cancelledCount += 1;
      }
    }
    if (this.currentJob && this.cancelTrackedJob(this.currentJob, 'CANCELLED')) {
      cancelledCount += 1;
    }
    return cancelledCount;
  }

  /**
   * 在分段計時與雙層 Watchdog 保護下，於隔離沙盒串列執行單次抽殼
   */
  public executeShell(
    request: ShellSandboxRunRequest,
    options?: ShellSandboxExecuteOptions
  ): Promise<ShellSandboxRunResponse> {
    const jobSeq = this.allocateJobSeq(options?.jobSeq ?? request.jobSeq);

    if (this.disposed) {
      return Promise.resolve(
        makeFailureResponse({
          request,
          jobSeq,
          statusCode: -10,
          failureReason: 'DISPOSED',
          errorMessage: 'ShellSandboxPool has been disposed',
          phaseTimings: { initMs: 0, queueWaitMs: 0, execMs: 0, totalMs: 0 },
        })
      );
    }

    if (options?.signal?.aborted) {
      return Promise.resolve(
        makeFailureResponse({
          request,
          jobSeq,
          statusCode: -13,
          failureReason: 'CANCELLED',
          cancelled: true,
          errorMessage: `薄殼運算已取消 (job #${jobSeq})`,
          phaseTimings: { initMs: 0, queueWaitMs: 0, execMs: 0, totalMs: 0 },
        })
      );
    }

    return new Promise<ShellSandboxRunResponse>((resolve) => {
      const job: TrackedShellJob = {
        jobSeq,
        request,
        options,
        enqueuedAt: performance.now(),
        initMs: 0,
        queueWaitMs: 0,
        execStart: null,
        settled: false,
        cancelled: false,
        boundSlot: null,
        initTimerId: null,
        execTimerId: null,
        abortCleanup: null,
        resolve,
        cancelHook: null,
      };

      const signal = options?.signal;
      if (signal) {
        const onAbort = (): void => {
          this.cancelTrackedJob(job, 'CANCELLED');
        };
        signal.addEventListener('abort', onAbort, { once: true });
        job.abortCleanup = () => {
          signal.removeEventListener('abort', onAbort);
        };
      }

      this.pendingQueue.push(job);
      this.pumpQueue();
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    const initHooks = Array.from(this.pendingInitCancelHooks);
    this.pendingInitCancelHooks.clear();
    for (const hook of initHooks) {
      hook('DISPOSED');
    }

    const queuedCopy = this.pendingQueue.slice();
    for (const job of queuedCopy) {
      this.cancelTrackedJob(job, 'DISPOSED');
    }
    if (this.currentJob) {
      this.cancelTrackedJob(this.currentJob, 'DISPOSED');
    }

    this.destroySlot(this.activeSlot);
    this.destroySlot(this.standbySlot);
    this.activeSlot = null;
    this.standbySlot = null;
    this.cachedModule = null;
    this.cachedBinary = null;
  }
}
