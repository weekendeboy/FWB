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
  SketchWorkerAPI,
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
  SHELL_DEFAULT_SOFT_DEADLINE_MS,
  SHELL_DEGRADED_HARD_TIMEOUT_MS,
  SHELL_NORMAL_HARD_TIMEOUT_MS,
} from './shellSandboxPool';

export type WorkerErrorListener = (event: ErrorEvent) => void;

export const DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES = 512 * 1024 * 1024;

export interface WorkerFactoryOptions {
  createCADWorker?: () => Worker;
  createSketchWorker?: () => Worker;
  createShellSandboxWorker?: () => Worker;
  memoryHighWatermarkBytes?: number;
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

export function resolveOccBasePath(rawBase: string = import.meta.env?.BASE_URL ?? '/'): string {
  const normalizedBase = rawBase.endsWith('/') ? rawBase : `${rawBase}/`;
  return `${normalizedBase}occ`;
}

export class WorkerPool {
  private cadWorkerInstance: Worker | null = null;
  private cadWorkerRemote: Comlink.Remote<CADWorkerAPI> | null = null;
  private cadReady = false;

  private standbyCADWorkerInstance: Worker | null = null;
  private standbyCADWorkerRemote: Comlink.Remote<CADWorkerAPI> | null = null;
  private standbyCADReady = false;

  private sketchWorkerInstance: Worker | null = null;
  private sketchWorkerRemote: Comlink.Remote<SketchWorkerAPI> | null = null;
  private sketchReady = false;

  private cadErrorListeners: Set<WorkerErrorListener> = new Set();
  private sketchErrorListeners: Set<WorkerErrorListener> = new Set();

  private customFactory: WorkerFactoryOptions;
  private highWatermarkBytes: number;
  private lastWasmBinary: ArrayBuffer | undefined = undefined;
  private lastKnownDocument: DocumentTree | null = null;
  private lastMemoryTelemetry: WorkerMemoryTelemetry | null = null;

  private inflightCADTasks = 0;
  private idleResolvers: Array<() => void> = [];
  private recyclePromise: Promise<boolean> | null = null;
  private recycleCount = 0;

  private latestPreviewSeq = 0;
  private previewChain: Promise<void> = Promise.resolve();

  private shellSandboxPool: ShellSandboxPool | null = null;
  private cachedWasmModule: WebAssembly.Module | null = null;
  private shellSandboxPrewarmPromise: Promise<boolean> | null = null;
  private shellSandboxEnabled: boolean;
  private shellNormalTimeoutMs: number;
  private shellDegradedTimeoutMs: number;

  constructor(options: WorkerFactoryOptions = {}) {
    this.customFactory = options;
    this.highWatermarkBytes =
      options.memoryHighWatermarkBytes ?? DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES;
    this.shellNormalTimeoutMs = options.shellNormalTimeoutMs ?? SHELL_NORMAL_HARD_TIMEOUT_MS;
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
      console.error('WorkerPool: CAD Worker encountered an error:', e);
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
    if (wasmBinary !== undefined) {
      this.lastWasmBinary = wasmBinary;
    }
    const proxyCallback = onProgress ? Comlink.proxy(onProgress) : undefined;
    const ok = await this.runCADTask((worker) =>
      worker.initKernel(wasmBinary, proxyCallback)
    );
    this.cadReady = ok;
    if (ok && this.shellSandboxEnabled) {
      // 非阻塞背景預熱雙槽抽殼沙盒（優先使用 WebAssembly.Module 快取，零二次網路下載）
      void this.prewarmShellSandbox(wasmBinary ? { wasmBinary } : undefined).catch(() => {});
    }
    return ok;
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

  /**
   * 預熱雙槽隔離抽殼沙盒（快取單一 WebAssembly.Module 並啟動活躍 + 熱備份槽）
   */
  public async prewarmShellSandbox(source?: {
    wasmModule?: WebAssembly.Module;
    wasmBinary?: ArrayBuffer;
  }): Promise<boolean> {
    if (!this.shellSandboxEnabled) return false;
    if (this.shellSandboxPool?.isConfigured()) {
      return true;
    }
    if (this.shellSandboxPrewarmPromise) {
      return this.shellSandboxPrewarmPromise;
    }

    const runPrewarm = async (): Promise<boolean> => {
      let wasmModule = source?.wasmModule ?? this.cachedWasmModule;
      const wasmBinary = source?.wasmBinary ?? this.lastWasmBinary;

      if (!wasmModule && wasmBinary && typeof WebAssembly?.compile === 'function') {
        try {
          wasmModule = await WebAssembly.compile(wasmBinary.slice(0));
          this.cachedWasmModule = wasmModule;
        } catch {
          wasmModule = null;
        }
      }

      if (!wasmModule && !wasmBinary && !this.customFactory.createShellSandboxWorker) {
        wasmModule = await this.loadAndCompileBrowserWasmModule();
      }

      if (!wasmModule && !wasmBinary && !this.customFactory.createShellSandboxWorker) {
        return false;
      }

      if (!this.shellSandboxPool) {
        this.shellSandboxPool = new ShellSandboxPool({
          createSandboxWorker: this.customFactory.createShellSandboxWorker,
          wrapSandboxWorker: this.customFactory.wrapShellSandboxWorker,
          normalTimeoutMs: this.shellNormalTimeoutMs,
          degradedTimeoutMs: this.shellDegradedTimeoutMs,
        });
      }

      return this.shellSandboxPool.configureAndPrewarm({
        ...(wasmModule ? { wasmModule } : {}),
        ...(wasmBinary ? { wasmBinary } : {}),
      });
    };

    this.shellSandboxPrewarmPromise = runPrewarm().finally(() => {
      this.shellSandboxPrewarmPromise = null;
    });
    return this.shellSandboxPrewarmPromise;
  }

  private isEligibleForShellSandbox(feat: FeatureNode): feat is ThickSolidFeature {
    if (feat.type !== 'THICK_SOLID' || feat.isSuppressed) return false;
    const ts = feat as ThickSolidFeature;
    if (ts.faceThicknessOverrides && ts.faceThicknessOverrides.length > 0) {
      return false;
    }
    return true;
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
    errorMessage?: string
  ): Promise<void> {
    const fn = worker.injectPrecomputedShellResult as
      | ((
          fid: string,
          fp: string,
          buf: ArrayBuffer | null,
          fmt: ShellTransferFormat,
          err?: string
        ) => Promise<void>)
      | undefined;
    if (typeof fn !== 'function') return;
    await fn(featureId, fingerprint, shapeBuffer, format, errorMessage);
  }

  private async precomputeShellFeaturesInSandbox(doc: DocumentTree): Promise<void> {
    if (!this.shellSandboxEnabled || !this.shellSandboxPool?.isConfigured()) {
      return;
    }
    const worker = this.getCADWorker();
    if (
      typeof worker.prepareShellSandboxInput !== 'function' ||
      typeof worker.injectPrecomputedShellResult !== 'function'
    ) {
      return;
    }

    const activeBodyId = doc.activeBodyId ?? doc.bodies[0]?.id;
    for (const body of doc.bodies) {
      const isBodyActive = body.id === activeBodyId;
      const rIdx = isBodyActive ? (doc.rollbackIndex ?? -1) : -1;
      const effective = rIdx >= 0 ? body.features.slice(0, rIdx + 1) : body.features;

      for (const feat of effective) {
        if (!this.isEligibleForShellSandbox(feat)) continue;

        const input = await this.runCADTask((w) => this.invokePrepareShellInput(w, doc, feat));
        if (!input || input.hasFaceOverrides) continue;

        const resp = await this.shellSandboxPool.executeShell(
          {
            featureId: input.featureId,
            shapeBuffer: input.shapeBuffer,
            format: input.format,
            openingFaceIndices: input.openingFaceIndices,
            signedOffset: input.signedOffset,
            closingTolerance: input.closingTolerance,
            softDeadlineMs: 2800,
            optionsBitmask:
              SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC | SHELL_V2_OPTIONS.PACK_BIN_RESULT,
            wantPreviewMesh: false,
          },
          { hardTimeoutMs: this.shellDegradedTimeoutMs, degradedMode: true }
        );

        await this.runCADTask((w) => {
          const outBuf = resp.ok && resp.shapeBuffer ? resp.shapeBuffer : null;
          return this.invokeInjectShellResult(
            w,
            input.featureId,
            input.fingerprint,
            outBuf ? Comlink.transfer(outBuf, [outBuf]) : null,
            resp.format,
            resp.ok ? undefined : resp.errorMessage
          );
        });
      }
    }
  }

  /**
   * 預熱備用 CAD Worker，以便高水位記憶體回收時快速接手
   */
  public async prewarmStandbyCADWorker(wasmBinary?: ArrayBuffer): Promise<boolean> {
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

  /**
   * 主動取消所有尚未執行的佇列中特徵預覽，防止連續選邊/選面造成 Worker 阻塞
   */
  public cancelPendingPreviews(): void {
    this.latestPreviewSeq += 1;
  }

  /**
   * 執行文件重算並自動進行記憶體高水位檢查與無縫熱回收
   */
  public async recomputeDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]> {
    this.cancelPendingPreviews();
    this.lastKnownDocument = doc;
    await this.precomputeShellFeaturesInSandbox(doc);
    const result = await this.runCADTask((worker) => worker.recomputeDocument(doc));
    await this.checkMemoryAndRecycle();
    return result;
  }

  /**
   * 搶佔式即時預覽排程 (Last-Write-Wins)
   * 若同時間或排隊期間有更新的預覽請求抵達，較舊請求會直接略過並回傳 null
   */
  public async scheduleFeaturePreview(
    doc: DocumentTree,
    activeFeature: FeatureNode
  ): Promise<TransferableMeshPayload | null> {
    const mySeq = ++this.latestPreviewSeq;
    await Promise.resolve();
    if (mySeq !== this.latestPreviewSeq) {
      return null;
    }

    const executePreview = async (): Promise<TransferableMeshPayload | null> => {
      if (mySeq !== this.latestPreviewSeq) {
        return null;
      }

      // Sprint 1: 若為一般抽殼預覽且雙槽沙盒已就緒，優先走 3s 硬上限隔離沙盒避免拖垮主 Worker
      if (
        this.isEligibleForShellSandbox(activeFeature) &&
        this.shellSandboxPool?.isConfigured()
      ) {
        const worker = this.getCADWorker();
        if (typeof worker.prepareShellSandboxInput === 'function') {
          const input = await this.runCADTask((w) =>
            this.invokePrepareShellInput(w, doc, activeFeature)
          );
          if (mySeq !== this.latestPreviewSeq) {
            return null;
          }
          if (input && !input.hasFaceOverrides) {
            const resp = await this.shellSandboxPool.executeShell(
              {
                featureId: input.featureId,
                shapeBuffer: input.shapeBuffer,
                format: input.format,
                openingFaceIndices: input.openingFaceIndices,
                signedOffset: input.signedOffset,
                closingTolerance: input.closingTolerance,
                softDeadlineMs: SHELL_DEFAULT_SOFT_DEADLINE_MS,
                optionsBitmask: SHELL_V2_OPTIONS.NORMALIZE_ANALYTIC,
                wantPreviewMesh: true,
              },
              { hardTimeoutMs: this.shellNormalTimeoutMs, degradedMode: false }
            );
            if (mySeq !== this.latestPreviewSeq) {
              return null;
            }
            if (!resp.ok) {
              throw new Error(
                resp.errorMessage ?? '薄殼壁厚過大、逾時或造成幾何內部自相交潰縮'
              );
            }
            return resp.previewMesh ?? null;
          }
        }
      }

      const result = await this.runCADTask((worker) =>
        worker.generateFeaturePreview(doc, activeFeature, mySeq)
      );
      if (mySeq !== this.latestPreviewSeq) {
        return null;
      }
      return result;
    };

    const nextTask = this.previewChain.then(executePreview, executePreview);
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
          await nextRemote.rehydrateDocument(docToRehydrate);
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

  public getHighWatermarkBytes(): number {
    return this.highWatermarkBytes;
  }

  public setHighWatermarkBytes(bytes: number): void {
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
    this.releaseWorkerPair(this.cadWorkerInstance, this.cadWorkerRemote);
    this.cadWorkerInstance = null;
    this.cadWorkerRemote = null;
    this.cadReady = false;
    this.terminateStandbyCADWorker();
    if (this.shellSandboxPool) {
      this.shellSandboxPool.dispose();
      this.shellSandboxPool = null;
    }
    this.shellSandboxPrewarmPromise = null;
    this.recyclePromise = null;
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
   * 終止所有 Worker 實例
   */
  public terminateAll(): void {
    this.terminateCADWorker();
    this.terminateSketchWorker();
  }
}

/** 全域單例 WorkerPool */
export const workerPool = new WorkerPool();
