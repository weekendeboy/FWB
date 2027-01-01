import type * as Comlink from 'comlink';
import { base64ToUint8Array } from '../io/mesh/meshExportWriters';
import { WCADReader, type WCADPackage } from '../io/wcad/WCADReader';
import { useCadStore } from '../store/useCadStore';
import { useSketchStore } from '../store/useSketchStore';
import { useUIStore } from '../store/useUIStore';
import type { DocumentTree } from '../types/document';
import type {
  HeadlessAuditLogEntry,
  HeadlessBatchOptions,
  HeadlessBatchResult,
  HeadlessModelInspection,
  HeadlessModelInspectionOptions,
  HeadlessRevisionId,
  HeadlessRollbackResult,
  HeadlessTransactionResult,
} from '../types/headless';
import type {
  HeadlessCameraView,
  HeadlessCameraViewOptions,
  HeadlessLastReport,
  HeadlessOrientationEventDetail,
  HeadlessSnapshotOptions,
  HeadlessSnapshotResult,
  SyncToViewportOptions,
  SyncToViewportResult,
  WindowFwcHeadlessAPI,
} from '../types/headlessBridge';
import type { ViewOrientation } from '../types/viewport';
import type { CADWorkerAPI } from '../types/worker-rpc';
import { AI_COMMAND_JSON_SCHEMA } from '../workers/cad/headless/commandSchema';
import { workerPool as defaultWorkerPool } from '../workers/workerPool';
import { useAssemblyStore } from '../store/useAssemblyStore';
import { getDefaultDatumPlanes } from './datumPlanes';
import {
  createHeadlessAssemblyAPI,
  type WindowFwcHeadlessAssemblyAPI,
} from './headlessAssemblyBridge';
import {
  createHeadlessAssemblyJsonEngine,
  isAssemblyCommandInput,
  type BuildIsolatedPartDocumentFn,
} from './headlessAssemblyJsonEngine';
import { buildCapabilityManifest } from './headlessCapabilityManifest';

/**
 * 瀏覽器主執行緒 Headless AI 幾何橋接層（window.fwcHeadless）
 * File: FreeWebCad/src/utils/headlessBrowserBridge.ts
 *
 * 嚴格遵守主執行緒零 OCCT 規範：
 * - 不得 import opencascade.js、@salusoft89/planegcs 或任何含 OCCT 邏輯之模組
 * - 僅從 commandSchema.ts 匯入純資料常數 AI_COMMAND_JSON_SCHEMA
 * - 所有幾何建模、檢視、回滾與驗證匯出均透過 workerPool Comlink RPC 委派至隔離 CAD Worker
 * - syncToViewport 僅透過 .wcad 反序列化作 100% 單向快照投影，絕不回寫或共享 Headless Session 狀態
 */

const DEFAULT_WHEN_READY_TIMEOUT_MS = 60_000;
const DEFAULT_SYNC_TIMEOUT_MS = 30_000;

const CAMERA_VIEW_MAP: Readonly<Record<HeadlessCameraView, ViewOrientation>> = {
  iso: 'ISOMETRIC',
  front: 'FRONT',
  back: 'BACK',
  top: 'TOP',
  bottom: 'BOTTOM',
  left: 'LEFT',
  right: 'RIGHT',
};

export type HeadlessCADWorkerRPC = Pick<
  CADWorkerAPI,
  | 'initHeadlessSession'
  | 'inspectHeadlessModel'
  | 'executeHeadlessCommand'
  | 'executeHeadlessBatch'
  | 'rollbackHeadlessSession'
  | 'getHeadlessAuditLog'
  | 'exportHeadlessSTEP'
  | 'exportHeadlessSTL'
  | 'exportHeadlessWCAD'
>;

export type HeadlessCADWorkerLike = HeadlessCADWorkerRPC | Comlink.Remote<CADWorkerAPI>;

export interface HeadlessBridgeWorkerPoolLike {
  isCADReady(): boolean;
  waitUntilCADReady(): Promise<boolean>;
  getCADWorker(): HeadlessCADWorkerLike;
}

export interface HeadlessBridgeCadStoreState {
  isRecomputing: boolean;
  recomputeVersion: number;
  setDocument: (doc: DocumentTree | null) => void;
}

export interface HeadlessBridgeCadStoreLike {
  getState(): HeadlessBridgeCadStoreState;
  subscribe(listener: (state: HeadlessBridgeCadStoreState) => void): () => void;
}

export interface HeadlessBridgeSketchStoreState {
  isSketching: boolean;
  exitSketch: () => void;
}

export interface HeadlessBridgeSketchStoreLike {
  getState(): HeadlessBridgeSketchStoreState;
}

export interface HeadlessBridgeUIStoreState {
  activeSketchId: string | null;
  setActiveSketchId: (id: string | null) => void;
}

export interface HeadlessBridgeUIStoreLike {
  getState(): HeadlessBridgeUIStoreState;
}

export interface HeadlessBrowserBridgeDeps {
  workerPool?: HeadlessBridgeWorkerPoolLike;
  cadStore?: HeadlessBridgeCadStoreLike;
  sketchStore?: HeadlessBridgeSketchStoreLike;
  uiStore?: HeadlessBridgeUIStoreLike;
  asm?: WindowFwcHeadlessAssemblyAPI;
  buildPartDocument?: BuildIsolatedPartDocumentFn;
  deserializeWCAD?: (data: ArrayBuffer | Uint8Array) => WCADPackage;
  waitAnimationFrames?: (count?: number) => Promise<void>;
  dispatchOrientationEvent?: (detail: HeadlessOrientationEventDetail) => void;
}

let blankDocumentCounter = 0;
let installedBridge: WindowFwcHeadlessAPI | null = null;

function cloneJsonValue<T>(value: T): T {
  if (value === null || value === undefined) {
    return value;
  }
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function triggerBrowserFileDownload(href: string, filename: string): void {
  if (typeof document === 'undefined' || !document.body) {
    return;
  }
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    document.body.removeChild(anchor);
  }
}

function enrichExportResultForBrowser(result: HeadlessTransactionResult): HeadlessTransactionResult {
  if (
    !result.ok ||
    (result.operationType !== 'EXPORT' && result.operationType !== 'ASM_EXPORT') ||
    !result.data ||
    typeof result.data.base64 !== 'string'
  ) {
    return result;
  }

  const base64 = result.data.base64;
  const delivery =
    typeof result.data.delivery === 'string' ? result.data.delivery : 'BOTH';
  const mimeType =
    typeof result.data.mimeType === 'string' ? result.data.mimeType : 'application/octet-stream';
  const filename =
    typeof result.data.filename === 'string' ? result.data.filename : 'export.bin';
  const downloadRequested = result.data.downloadRequested === true;

  let blobUrl: string | undefined;
  const needsBlobUrl = delivery === 'BLOB_URL' || delivery === 'BOTH';
  if (needsBlobUrl && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const bytes = base64ToUint8Array(base64);
    const bufferCopy = bytes.slice().buffer;
    const blob = new Blob([bufferCopy], { type: mimeType });
    blobUrl = URL.createObjectURL(blob);
  }

  if (result.mode === 'COMMIT' && downloadRequested && typeof document !== 'undefined') {
    const href =
      blobUrl ??
      (typeof result.data.dataUrl === 'string'
        ? result.data.dataUrl
        : `data:${mimeType};base64,${base64}`);
    triggerBrowserFileDownload(href, filename);
  }

  if (!blobUrl) {
    return result;
  }

  return {
    ...result,
    data: {
      ...result.data,
      blobUrl,
    },
  };
}

function enrichBatchExportResultsForBrowser(batch: HeadlessBatchResult): HeadlessBatchResult {
  let changed = false;
  const nextResults = batch.results.map((item) => {
    const nextItem = enrichExportResultForBrowser(item);
    if (nextItem !== item) {
      changed = true;
    }
    return nextItem;
  });
  return changed ? { ...batch, results: nextResults } : batch;
}

function cloneSchema(): typeof AI_COMMAND_JSON_SCHEMA {
  return cloneJsonValue(AI_COMMAND_JSON_SCHEMA);
}

function toUint8Array(data: ArrayBuffer | Uint8Array): Uint8Array {
  if (data instanceof Uint8Array) {
    return data;
  }
  return new Uint8Array(data);
}

function defaultWaitAnimationFrames(count = 2): Promise<void> {
  const frameCount = Math.max(1, Math.floor(count));
  const waitSingleFrame = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => resolve());
      } else {
        setTimeout(resolve, 0);
      }
    });

  return (async () => {
    for (let i = 0; i < frameCount; i++) {
      await waitSingleFrame();
    }
  })();
}

function defaultDispatchOrientationEvent(detail: HeadlessOrientationEventDetail): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') {
    return;
  }
  window.dispatchEvent(new CustomEvent<HeadlessOrientationEventDetail>('fwc-set-orientation', { detail }));
}

function isEmptyDocumentError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return (
    message.includes('BASE_SOLID_MISSING') ||
    /no valid solid shape/i.test(message) ||
    /no solid geometry/i.test(message)
  );
}

function countDocumentFeatures(doc: DocumentTree): number {
  if (!Array.isArray(doc.bodies)) {
    return 0;
  }
  return doc.bodies.reduce(
    (sum, body) => sum + (Array.isArray(body.features) ? body.features.length : 0),
    0
  );
}

async function resolveCurrentHeadlessRevision(
  worker: HeadlessCADWorkerLike,
  bodyId?: string
): Promise<HeadlessRevisionId> {
  const getLogFn = worker.getHeadlessAuditLog;
  if (typeof getLogFn === 'function') {
    try {
      const log = await getLogFn();
      for (let i = log.length - 1; i >= 0; i--) {
        const entry = log[i];
        if (
          entry.ok &&
          (entry.action === 'INIT' || entry.action === 'COMMIT' || entry.action === 'ROLLBACK') &&
          entry.newRevision
        ) {
          return entry.newRevision;
        }
      }
      for (let i = log.length - 1; i >= 0; i--) {
        if (log[i].newRevision) {
          return log[i].newRevision;
        }
      }
    } catch {
      // fallback to inspectHeadlessModel below
    }
  }

  const inspectFn = worker.inspectHeadlessModel;
  if (typeof inspectFn === 'function') {
    try {
      const inspection = await inspectFn(bodyId, {
        maxFaces: 0,
        maxEdges: 0,
        includeEvidence: false,
      });
      if (inspection?.revision) {
        return inspection.revision;
      }
    } catch {
      // ignore fallback errors
    }
  }

  return '';
}

/**
 * 嚴格驗證並將小寫視角別名映射至既有 ViewOrientation
 */
export function mapHeadlessCameraView(view: HeadlessCameraView): ViewOrientation {
  if (typeof view !== 'string' || !Object.prototype.hasOwnProperty.call(CAMERA_VIEW_MAP, view)) {
    const allowed = Object.keys(CAMERA_VIEW_MAP).join(', ');
    throw new Error(`Invalid camera view "${String(view)}". Expected one of: ${allowed}.`);
  }
  return CAMERA_VIEW_MAP[view];
}

/**
 * 建立標準空白 DocumentTree（MMGS 單位 + 3 個標準預設基準面）供 AI 直接起手建模
 */
export function createBlankDocument(name = 'HeadlessPart'): DocumentTree {
  const trimmedName = name.trim();
  const docName = trimmedName.length > 0 ? trimmedName : 'HeadlessPart';
  const bodyId = 'body-main';
  blankDocumentCounter += 1;

  return {
    id: `doc-headless-${Date.now()}-${blankDocumentCounter}`,
    name: docName,
    unit: 'MMGS',
    bodies: [
      {
        id: bodyId,
        name: '實體 (Body)',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features: [...getDefaultDatumPlanes()],
      },
    ],
    activeBodyId: bodyId,
    rollbackIndex: -1,
    variables: {},
  };
}

/**
 * 建立 Headless 瀏覽器橋接實例（支援依賴注入 workerPool / stores 供純單元測試 Mock）
 */
export function createHeadlessBrowserBridge(
  deps: HeadlessBrowserBridgeDeps = {}
): WindowFwcHeadlessAPI {
  const pool: HeadlessBridgeWorkerPoolLike = deps.workerPool ?? defaultWorkerPool;
  const cadStore: HeadlessBridgeCadStoreLike = deps.cadStore ?? useCadStore;
  const sketchStore: HeadlessBridgeSketchStoreLike = deps.sketchStore ?? useSketchStore;
  const uiStore: HeadlessBridgeUIStoreLike = deps.uiStore ?? useUIStore;
  const deserializeWCAD = deps.deserializeWCAD ?? WCADReader.deserialize;
  const waitAnimationFrames = deps.waitAnimationFrames ?? defaultWaitAnimationFrames;
  const dispatchOrientationEvent =
    deps.dispatchOrientationEvent ?? defaultDispatchOrientationEvent;

  const whenReady = async (
    timeoutMs: number = DEFAULT_WHEN_READY_TIMEOUT_MS
  ): Promise<boolean> => {
    if (pool.isCADReady()) {
      return true;
    }

    const effectiveTimeoutMs =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0
        ? timeoutMs
        : DEFAULT_WHEN_READY_TIMEOUT_MS;

    let timerId: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timerId = setTimeout(() => {
          reject(
            new Error(
              `Timed out waiting for CAD kernel readiness after ${effectiveTimeoutMs}ms.`
            )
          );
        }, effectiveTimeoutMs);
      });

      return await Promise.race([pool.waitUntilCADReady(), timeoutPromise]);
    } finally {
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    }
  };

  const ensureReadyWorker = async (): Promise<HeadlessCADWorkerLike> => {
    const ready = await whenReady();
    if (!ready) {
      throw new Error('CAD kernel failed to initialize.');
    }
    return pool.getCADWorker();
  };

  const baseAsmApi: WindowFwcHeadlessAssemblyAPI = deps.asm ?? createHeadlessAssemblyAPI();
  const buildIsolatedPartDoc: BuildIsolatedPartDocumentFn =
    deps.buildPartDocument ??
    (async (baseDoc, operations) => {
      const worker = (await ensureReadyWorker()) as HeadlessCADWorkerLike & {
        buildHeadlessPartDocument?: CADWorkerAPI['buildHeadlessPartDocument'];
      };
      const fn = worker.buildHeadlessPartDocument;
      if (typeof fn !== 'function') {
        return {
          ok: false,
          error: {
            code: 'PRECHECK_FAILED',
            message: 'CAD worker does not expose buildHeadlessPartDocument RPC.',
          },
        };
      }
      return fn(baseDoc, operations);
    });

  const asmJsonEngine = createHeadlessAssemblyJsonEngine({
    asm: baseAsmApi,
    ensureWorkerReady: async () => {
      await whenReady();
    },
    buildPartDocument: buildIsolatedPartDoc,
  });

  let lastReportSnapshot: HeadlessLastReport | null = null;
  const recordLastReport = <T extends HeadlessLastReport | null>(report: T): T => {
    lastReportSnapshot = report === null ? null : cloneJsonValue(report);
    return report;
  };

  const execute = async (rawCommand: unknown): Promise<HeadlessTransactionResult> => {
    if (isAssemblyCommandInput(rawCommand)) {
      return recordLastReport(
        enrichExportResultForBrowser(await asmJsonEngine.execute(rawCommand))
      );
    }
    const worker = await ensureReadyWorker();
    const fn = worker.executeHeadlessCommand;
    if (typeof fn !== 'function') {
      throw new Error('CAD worker does not expose executeHeadlessCommand RPC.');
    }
    return recordLastReport(enrichExportResultForBrowser(await fn(rawCommand)));
  };

  const inspect = async (
    bodyId?: string,
    options?: HeadlessModelInspectionOptions
  ): Promise<HeadlessModelInspection | null> => {
    const worker = await ensureReadyWorker();
    const fn = worker.inspectHeadlessModel;
    if (typeof fn !== 'function') {
      throw new Error('CAD worker does not expose inspectHeadlessModel RPC.');
    }
    return recordLastReport(await fn(bodyId, options));
  };

  const withForcedMode = (rawCommand: unknown, mode: 'PREVIEW' | 'COMMIT'): unknown => {
    if (typeof rawCommand === 'object' && rawCommand !== null && !Array.isArray(rawCommand)) {
      return { ...(rawCommand as Record<string, unknown>), mode };
    }
    return rawCommand;
  };

  return {
    version: '1.0',

    manifest: () => buildCapabilityManifest(),

    whenReady,

    isReady(): boolean {
      return pool.isCADReady();
    },

    getSchema(): typeof AI_COMMAND_JSON_SCHEMA {
      return cloneSchema();
    },

    createBlankDocument,

    async init(
      doc?: DocumentTree
    ): Promise<{ revision: HeadlessRevisionId; inspection: HeadlessModelInspection | null }> {
      const worker = await ensureReadyWorker();
      const fn = worker.initHeadlessSession;
      if (typeof fn !== 'function') {
        throw new Error('CAD worker does not expose initHeadlessSession RPC.');
      }
      const targetDoc = doc ?? createBlankDocument();
      return recordLastReport(await fn(targetDoc));
    },

    inspect,

    async snapshot(options?: HeadlessSnapshotOptions): Promise<HeadlessSnapshotResult> {
      const scope =
        options?.scope ?? (useAssemblyStore.getState().isAssemblyMode ? 'assembly' : 'part');
      const result: HeadlessSnapshotResult = { ok: true, scope };
      if (scope === 'part' || scope === 'both') {
        result.part = await inspect(options?.bodyId, options?.inspection);
      }
      if (scope === 'assembly' || scope === 'both') {
        result.assembly = baseAsmApi.getStateSnapshot();
      }
      return recordLastReport(result);
    },

    execute,

    preview: (rawCommand: unknown) => execute(withForcedMode(rawCommand, 'PREVIEW')),

    commit: (rawCommand: unknown) => execute(withForcedMode(rawCommand, 'COMMIT')),

    async executeBatch(
      commands: readonly unknown[],
      options?: HeadlessBatchOptions
    ): Promise<HeadlessBatchResult> {
      if (commands.some(isAssemblyCommandInput)) {
        return recordLastReport(
          enrichBatchExportResultsForBrowser(await asmJsonEngine.executeBatch(commands, options))
        );
      }
      const worker = await ensureReadyWorker();
      const fn = worker.executeHeadlessBatch;
      if (typeof fn !== 'function') {
        throw new Error('CAD worker does not expose executeHeadlessBatch RPC.');
      }
      return recordLastReport(enrichBatchExportResultsForBrowser(await fn(commands, options)));
    },

    async rollback(targetRevision: HeadlessRevisionId): Promise<HeadlessRollbackResult> {
      if (
        useAssemblyStore.getState().isAssemblyMode &&
        asmJsonEngine.getCurrentRevision() !== 'rev-0' &&
        asmJsonEngine.hasRevision(targetRevision)
      ) {
        return recordLastReport(asmJsonEngine.rollback(targetRevision));
      }
      const worker = await ensureReadyWorker();
      const fn = worker.rollbackHeadlessSession;
      if (typeof fn !== 'function') {
        throw new Error('CAD worker does not expose rollbackHeadlessSession RPC.');
      }
      return recordLastReport(await fn(targetRevision));
    },

    async getAuditLog(): Promise<readonly HeadlessAuditLogEntry[]> {
      const worker = await ensureReadyWorker();
      const fn = worker.getHeadlessAuditLog;
      if (typeof fn !== 'function') {
        throw new Error('CAD worker does not expose getHeadlessAuditLog RPC.');
      }
      return fn();
    },

    async exportSTEP(bodyId?: string): Promise<Uint8Array> {
      const worker = await ensureReadyWorker();
      const fn = worker.exportHeadlessSTEP;
      if (typeof fn !== 'function') {
        throw new Error('CAD worker does not expose exportHeadlessSTEP RPC.');
      }
      const buffer = await fn(bodyId);
      return toUint8Array(buffer);
    },

    async exportSTL(bodyId?: string, linearDeflection?: number): Promise<Uint8Array> {
      const worker = await ensureReadyWorker();
      const fn = worker.exportHeadlessSTL;
      if (typeof fn !== 'function') {
        throw new Error('CAD worker does not expose exportHeadlessSTL RPC.');
      }
      const buffer = await fn(bodyId, linearDeflection);
      return toUint8Array(buffer);
    },

    async exportWCAD(
      bodyId?: string,
      options?: { includeMeshCache?: boolean }
    ): Promise<Uint8Array> {
      const worker = await ensureReadyWorker();
      const fn = worker.exportHeadlessWCAD;
      if (typeof fn !== 'function') {
        throw new Error('CAD worker does not expose exportHeadlessWCAD RPC.');
      }
      const buffer = await fn(bodyId, options);
      return toUint8Array(buffer);
    },

    async syncToViewport(options?: SyncToViewportOptions): Promise<SyncToViewportResult> {
      const worker = await ensureReadyWorker();

      // 若目前處於草圖編輯模式，先安全退出避免 2D 草圖疊層干擾 3D 視埠重繪
      const currentSketchState = sketchStore.getState();
      if (currentSketchState.isSketching) {
        currentSketchState.exitSketch();
      }
      const currentUiState = uiStore.getState();
      if (currentUiState.activeSketchId !== null) {
        currentUiState.setActiveSketchId(null);
      }

      const exportWcadFn = worker.exportHeadlessWCAD;
      if (typeof exportWcadFn !== 'function') {
        throw new Error('CAD worker does not expose exportHeadlessWCAD RPC.');
      }

      let wcadBuffer: ArrayBuffer;
      try {
        wcadBuffer = await exportWcadFn(options?.bodyId);
      } catch (err) {
        if (isEmptyDocumentError(err)) {
          const revision = await resolveCurrentHeadlessRevision(worker, options?.bodyId);
          return {
            ok: true,
            synced: false,
            emptyDocument: true,
            revision,
            featureCount: 0,
            recomputeVersion: cadStore.getState().recomputeVersion,
            message: 'Headless session has no solid geometry to sync yet.',
          };
        }
        throw err;
      }

      const wcadPkg = deserializeWCAD(wcadBuffer);
      const projectedDoc = wcadPkg.document;
      const featureCount = countDocumentFeatures(projectedDoc);
      const revision = await resolveCurrentHeadlessRevision(worker, options?.bodyId);

      const syncTimeoutMs =
        typeof options?.timeoutMs === 'number' &&
        Number.isFinite(options.timeoutMs) &&
        options.timeoutMs > 0
          ? options.timeoutMs
          : DEFAULT_SYNC_TIMEOUT_MS;

      // 嚴格重算競態防呆：在呼叫 setDocument 前即建立 subscribe 監聽器，
      // 絕不在剛呼叫完 setDocument 時因 isRecomputing 尚未轉 true 而誤判已完成
      const finalRecomputeVersion = await new Promise<number>((resolve, reject) => {
        let sawRecomputing = false;
        let settled = false;
        let unsubscribe: (() => void) | null = null;
        let timerId: ReturnType<typeof setTimeout> | null = null;

        const cleanup = (): void => {
          if (timerId !== null) {
            clearTimeout(timerId);
            timerId = null;
          }
          if (unsubscribe !== null) {
            unsubscribe();
            unsubscribe = null;
          }
        };

        const evaluateState = (state: HeadlessBridgeCadStoreState): void => {
          if (settled) return;
          if (state.isRecomputing) {
            sawRecomputing = true;
            return;
          }
          if (state.recomputeVersion > 0 || sawRecomputing) {
            settled = true;
            cleanup();
            resolve(state.recomputeVersion);
          }
        };

        unsubscribe = cadStore.subscribe(evaluateState);

        timerId = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(
            new Error(
              `Timed out waiting for UI viewport recompute after ${syncTimeoutMs}ms.`
            )
          );
        }, syncTimeoutMs);

        try {
          cadStore.getState().setDocument(projectedDoc);
        } catch (setDocErr) {
          settled = true;
          cleanup();
          reject(setDocErr);
          return;
        }

        // 若 mock 或同步流程已在 setDocument 內完成重算（recomputeVersion > 0 或已歷經 recomputing），立即檢查一次
        evaluateState(cadStore.getState());
      });

      // 等待兩幀動畫幀，確保 Three.js useMeshSync（含自動 zoomToFit）與 WebGL 畫布完成重繪
      await waitAnimationFrames(2);

      return {
        ok: true,
        synced: true,
        revision,
        featureCount,
        recomputeVersion: finalRecomputeVersion,
      };
    },

    async setCameraView(
      view: HeadlessCameraView,
      options?: HeadlessCameraViewOptions
    ): Promise<void> {
      const mappedView = mapHeadlessCameraView(view);
      const detail: HeadlessOrientationEventDetail = {
        view: mappedView,
        animate: options?.animate ?? false,
        fitToView: options?.fitToView ?? true,
      };
      dispatchOrientationEvent(detail);
      await waitAnimationFrames(2);
    },

    lastReport: () =>
      lastReportSnapshot === null ? null : cloneJsonValue(lastReportSnapshot),

    asm: {
      ...baseAsmApi,
      execute: async (rawCommand: unknown) =>
        recordLastReport(enrichExportResultForBrowser(await asmJsonEngine.execute(rawCommand))),
      executeBatch: async (commands: readonly unknown[], options?: HeadlessBatchOptions) =>
        recordLastReport(
          enrichBatchExportResultsForBrowser(await asmJsonEngine.executeBatch(commands, options))
        ),
      rollback: (targetRevision: HeadlessRevisionId) =>
        recordLastReport(asmJsonEngine.rollback(targetRevision)),
      getRevision: () => asmJsonEngine.getCurrentRevision(),
      resetRevision: () => asmJsonEngine.reset(),
      getSchema: () => asmJsonEngine.getSchema(),
    },
  };
}

/**
 * 安全掛載 window.fwcHeadless（非瀏覽器環境下靜默略過掛載並回傳實例）
 */
export function installHeadlessBrowserBridge(
  deps?: HeadlessBrowserBridgeDeps
): WindowFwcHeadlessAPI {
  const bridge = createHeadlessBrowserBridge(deps);
  installedBridge = bridge;
  if (typeof window !== 'undefined') {
    window.fwcHeadless = bridge;
  }
  return bridge;
}

/**
 * 安全卸載 window.fwcHeadless
 */
export function uninstallHeadlessBrowserBridge(): void {
  if (typeof window !== 'undefined') {
    if (installedBridge === null || window.fwcHeadless === installedBridge) {
      delete window.fwcHeadless;
    }
  }
  installedBridge = null;
}
