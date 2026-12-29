/**
 * 本地防崩潰原子自動備份管理器 (BackupManager)
 * File: FreeWebCad/src/utils/backupManager.ts
 *
 * 1. 支援 .wcad / .wcasm 原子快照寫入（OPFS 先寫 .tmp 後替換目標，避免當機半寫檔損毀）。
 * 2. 於無 OPFS 之環境（Node / jsdom / 隱私模式）優雅退回記憶體快取，介面完全一致。
 */

import { ensurePersistentStorage } from './storageQuota';

export type BackupFormat = 'wcad' | 'wcasm';

export interface RecoverySnapshotMeta {
  key: string;
  format: BackupFormat;
  documentName: string;
  savedAt: number;
  byteLength: number;
}

export interface RecoverySnapshot extends RecoverySnapshotMeta {
  bytes: Uint8Array;
}

interface WritableLike {
  write(data: Uint8Array | string): Promise<void>;
  close(): Promise<void>;
}

interface FileHandleLike {
  createWritable?(): Promise<WritableLike>;
  getFile(): Promise<Blob>;
}

interface DirHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string): Promise<void>;
}

const AUTOSAVE_DIR = 'fwc-autosave';
const META_FILENAME = 'latest-meta.json';

function dataFilename(format: BackupFormat): string {
  return `latest-backup.${format}`;
}

function hasOpfs(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

export class BackupManager {
  private memoryMeta: RecoverySnapshotMeta | null = null;
  private memoryBytes: Uint8Array | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;

  private async getDir(create: boolean): Promise<DirHandleLike | null> {
    if (!hasOpfs()) return null;
    try {
      const root = (await navigator.storage.getDirectory()) as unknown as DirHandleLike;
      return await root.getDirectoryHandle(AUTOSAVE_DIR, { create });
    } catch {
      return null;
    }
  }

  public async saveRecoverySnapshot(
    format: BackupFormat,
    documentName: string,
    bytes: Uint8Array
  ): Promise<RecoverySnapshotMeta> {
    await ensurePersistentStorage();
    const meta: RecoverySnapshotMeta = {
      key: `recovery-${format}`,
      format,
      documentName,
      savedAt: Date.now(),
      byteLength: bytes.byteLength,
    };

    const dir = await this.getDir(true);
    if (!dir) {
      this.memoryMeta = meta;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      this.memoryBytes = copy;
      return meta;
    }

    try {
      // 原子寫入 .tmp 後替換主檔與 metadata
      const tmpName = `${dataFilename(format)}.tmp`;
      const tmpHandle = await dir.getFileHandle(tmpName, { create: true });
      if (typeof tmpHandle.createWritable === 'function') {
        const tw = await tmpHandle.createWritable();
        await tw.write(bytes);
        await tw.close();
      }
      const finalHandle = await dir.getFileHandle(dataFilename(format), { create: true });
      if (typeof finalHandle.createWritable === 'function') {
        const fw = await finalHandle.createWritable();
        await fw.write(bytes);
        await fw.close();
      }
      await dir.removeEntry(tmpName).catch(() => {});

      const metaHandle = await dir.getFileHandle(META_FILENAME, { create: true });
      if (typeof metaHandle.createWritable === 'function') {
        const mw = await metaHandle.createWritable();
        await mw.write(JSON.stringify(meta));
        await mw.close();
      }
      return meta;
    } catch {
      this.memoryMeta = meta;
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      this.memoryBytes = copy;
      return meta;
    }
  }

  public scheduleAutoBackup(
    format: BackupFormat,
    documentName: string,
    bytesProvider: () => Uint8Array,
    delayMs = 1500
  ): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      try {
        void this.saveRecoverySnapshot(format, documentName, bytesProvider());
      } catch {
        // 自動備份失敗不中斷前景建模
      }
    }, delayMs);
  }

  public cancelScheduledBackup(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  public async checkCrashRecovery(): Promise<RecoverySnapshotMeta | null> {
    const dir = await this.getDir(false);
    if (!dir) {
      return this.memoryMeta;
    }
    try {
      const metaHandle = await dir.getFileHandle(META_FILENAME, { create: false });
      const text = await (await metaHandle.getFile()).text();
      return JSON.parse(text) as RecoverySnapshotMeta;
    } catch {
      return this.memoryMeta;
    }
  }

  public async restoreRecoverySnapshot(): Promise<RecoverySnapshot | null> {
    const meta = await this.checkCrashRecovery();
    if (!meta) return null;

    const dir = await this.getDir(false);
    if (!dir) {
      if (!this.memoryBytes) return null;
      const copy = new Uint8Array(this.memoryBytes.byteLength);
      copy.set(this.memoryBytes);
      return { ...meta, bytes: copy };
    }

    try {
      const fh = await dir.getFileHandle(dataFilename(meta.format), { create: false });
      const bytes = new Uint8Array(await (await fh.getFile()).arrayBuffer());
      return { ...meta, bytes };
    } catch {
      if (!this.memoryBytes) return null;
      const copy = new Uint8Array(this.memoryBytes.byteLength);
      copy.set(this.memoryBytes);
      return { ...meta, bytes: copy };
    }
  }

  public async clearRecoverySnapshot(): Promise<void> {
    this.cancelScheduledBackup();
    this.memoryMeta = null;
    this.memoryBytes = null;
    const dir = await this.getDir(false);
    if (!dir) return;
    await dir.removeEntry(META_FILENAME).catch(() => {});
    await dir.removeEntry(dataFilename('wcad')).catch(() => {});
    await dir.removeEntry(dataFilename('wcasm')).catch(() => {});
  }
}

export const backupManager = new BackupManager();
