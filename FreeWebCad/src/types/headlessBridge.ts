import type { DocumentTree } from './document';
import type {
  HeadlessAuditLogEntry,
  HeadlessBatchOptions,
  HeadlessBatchResult,
  HeadlessModelInspection,
  HeadlessModelInspectionOptions,
  HeadlessRevisionId,
  HeadlessRollbackResult,
  HeadlessTransactionResult,
} from './headless';
import type { ViewOrientation } from './viewport';
import type { AI_COMMAND_JSON_SCHEMA } from '../workers/cad/headless/commandSchema';
import type { WindowFwcHeadlessAssemblyAPI } from '../utils/headlessAssemblyBridge';
import type { ASSEMBLY_COMMAND_JSON_SCHEMA } from '../utils/headlessAssemblyJsonEngine';
import type { HeadlessCapabilityManifest } from '../utils/headlessCapabilityManifest';

export interface WindowFwcHeadlessAssemblyBridgeAPI extends WindowFwcHeadlessAssemblyAPI {
  execute(rawCommand: unknown): Promise<HeadlessTransactionResult>;
  executeBatch(
    commands: readonly unknown[],
    options?: HeadlessBatchOptions
  ): Promise<HeadlessBatchResult>;
  rollback(targetRevision: HeadlessRevisionId): HeadlessRollbackResult;
  getRevision(): HeadlessRevisionId;
  resetRevision(): void;
  getSchema(): typeof ASSEMBLY_COMMAND_JSON_SCHEMA;
}

/**
 * 瀏覽器主執行緒 Headless AI 幾何橋接層（window.fwcHeadless）型別契約
 * File: FreeWebCad/src/types/headlessBridge.ts
 *
 * 嚴格遵守主執行緒零 OCCT 規範：本檔案僅包含純 TypeScript 型別宣告，
 * 僅以 type-only 方式引用 AI_COMMAND_JSON_SCHEMA，零 WASM / OCCT 執行期依賴。
 */

export type HeadlessCameraView =
  | 'iso'
  | 'front'
  | 'back'
  | 'top'
  | 'bottom'
  | 'left'
  | 'right';

export interface HeadlessCameraViewOptions {
  fitToView?: boolean;
  animate?: boolean;
}

export interface HeadlessOrientationEventDetail {
  view: ViewOrientation;
  animate?: boolean;
  fitToView?: boolean;
}

export interface SyncToViewportOptions {
  timeoutMs?: number;
  bodyId?: string;
  autoFit?: boolean;
}

export interface SyncToViewportResult {
  ok: boolean;
  synced: boolean;
  emptyDocument?: boolean;
  revision: HeadlessRevisionId;
  featureCount: number;
  recomputeVersion: number;
  message?: string;
}

export interface HeadlessExportBytesResult {
  ok: boolean;
  bytes?: Uint8Array;
  byteLength: number;
  format: 'STEP' | 'STL' | 'WCAD';
  revision: HeadlessRevisionId;
  message?: string;
}

export interface HeadlessSnapshotOptions {
  scope?: 'part' | 'assembly' | 'both';
  bodyId?: string;
  inspection?: HeadlessModelInspectionOptions;
}

export interface HeadlessSnapshotResult {
  ok: true;
  scope: 'part' | 'assembly' | 'both';
  part?: HeadlessModelInspection | null;
  assembly?: ReturnType<WindowFwcHeadlessAssemblyAPI['getStateSnapshot']>;
}

export type HeadlessLastReport =
  | HeadlessTransactionResult
  | HeadlessBatchResult
  | HeadlessModelInspection
  | HeadlessSnapshotResult
  | HeadlessRollbackResult
  | { revision: HeadlessRevisionId; inspection: HeadlessModelInspection | null };

export interface WindowFwcHeadlessAPI {
  readonly version: '1.0';
  manifest(): HeadlessCapabilityManifest;
  whenReady(timeoutMs?: number): Promise<boolean>;
  isReady(): boolean;
  getSchema(): typeof AI_COMMAND_JSON_SCHEMA;
  createBlankDocument(name?: string): DocumentTree;
  init(
    doc?: DocumentTree
  ): Promise<{ revision: HeadlessRevisionId; inspection: HeadlessModelInspection | null }>;
  inspect(
    bodyId?: string,
    options?: HeadlessModelInspectionOptions
  ): Promise<HeadlessModelInspection | null>;
  snapshot(options?: HeadlessSnapshotOptions): Promise<HeadlessSnapshotResult>;
  execute(rawCommand: unknown): Promise<HeadlessTransactionResult>;
  preview(rawCommand: unknown): Promise<HeadlessTransactionResult>;
  commit(rawCommand: unknown): Promise<HeadlessTransactionResult>;
  executeBatch(
    commands: readonly unknown[],
    options?: HeadlessBatchOptions
  ): Promise<HeadlessBatchResult>;
  rollback(targetRevision: HeadlessRevisionId): Promise<HeadlessRollbackResult>;
  getAuditLog(): Promise<readonly HeadlessAuditLogEntry[]>;
  exportSTEP(bodyId?: string): Promise<Uint8Array>;
  exportSTL(bodyId?: string, linearDeflection?: number): Promise<Uint8Array>;
  exportWCAD(bodyId?: string, options?: { includeMeshCache?: boolean }): Promise<Uint8Array>;
  syncToViewport(options?: SyncToViewportOptions): Promise<SyncToViewportResult>;
  setCameraView(view: HeadlessCameraView, options?: HeadlessCameraViewOptions): Promise<void>;
  lastReport(): HeadlessLastReport | null;
  readonly asm: WindowFwcHeadlessAssemblyBridgeAPI;
}

declare global {
  interface Window {
    fwcHeadless?: WindowFwcHeadlessAPI;
  }
}
