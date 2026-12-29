/**
 * Worker 端 OPFS 同步二進位快取 (支援 <sha256>.brep.bin 與 <sha256>.mesh.bin)
 * File: FreeWebCad/src/workers/cad/opfsCache.ts
 *
 * 1. 瀏覽器 Worker 環境：優先透過 FileSystemFileHandle.createSyncAccessHandle({ mode: 'read-only' })
 *    支援 CAD Worker 與 Sandbox Worker 無鎖併發讀取。
 * 2. 若環境不支援 mode 選項或處於 Node / jsdom 測試環境，優雅退回無參數 sync handle、
 *    非同步 getFile() 或記憶體 Map 快取，維持 100% 介面一致。
 */

export type OpfsCacheKind = 'brep' | 'mesh';

export interface OpfsCacheStats {
  backend: 'OPFS' | 'MEMORY_FALLBACK';
  entryCount: number;
  totalBytes: number;
  keys: string[];
}

interface SyncHandleLike {
  getSize(): number;
  read(buffer: Uint8Array, options?: { at?: number }): number;
  write(buffer: Uint8Array, options?: { at?: number }): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

interface FileHandleLike {
  createSyncAccessHandle?(options?: { mode?: string }): Promise<SyncHandleLike>;
  createWritable?(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }>;
  getFile(): Promise<Blob>;
}

interface DirHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string): Promise<void>;
  keys?(): AsyncIterable<string>;
}

const CACHE_DIR_NAME = 'fwc-cache';

function formatCacheFilename(hash: string, kind: OpfsCacheKind): string {
  const safe = hash.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${safe}.${kind}.bin`;
}

function hasOpfsSupport(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

export class OpfsBinaryCache {
  private readonly memoryFallback = new Map<string, Uint8Array>();
  private cacheDirPromise: Promise<DirHandleLike | null> | null = null;

  private async getCacheDir(create: boolean): Promise<DirHandleLike | null> {
    if (!hasOpfsSupport()) return null;
    if (!this.cacheDirPromise) {
      this.cacheDirPromise = (async () => {
        try {
          const root = (await navigator.storage.getDirectory()) as unknown as DirHandleLike;
          return await root.getDirectoryHandle(CACHE_DIR_NAME, { create });
        } catch {
          return null;
        }
      })();
    }
    return this.cacheDirPromise;
  }

  public async put(hash: string, kind: OpfsCacheKind, bytes: Uint8Array): Promise<boolean> {
    const filename = formatCacheFilename(hash, kind);
    const dir = await this.getCacheDir(true);
    if (!dir) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      this.memoryFallback.set(filename, copy);
      return true;
    }

    try {
      const fh = await dir.getFileHandle(filename, { create: true });
      if (typeof fh.createSyncAccessHandle === 'function') {
        const handle = await fh.createSyncAccessHandle();
        try {
          handle.truncate(0);
          handle.write(bytes, { at: 0 });
          handle.flush();
        } finally {
          handle.close();
        }
        return true;
      }
      if (typeof fh.createWritable === 'function') {
        const writable = await fh.createWritable();
        await writable.write(bytes);
        await writable.close();
        return true;
      }
    } catch {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      this.memoryFallback.set(filename, copy);
      return true;
    }
    return false;
  }

  public async get(hash: string, kind: OpfsCacheKind): Promise<Uint8Array | null> {
    const filename = formatCacheFilename(hash, kind);
    const dir = await this.getCacheDir(false);
    if (!dir) {
      const hit = this.memoryFallback.get(filename);
      if (!hit) return null;
      const copy = new Uint8Array(hit.byteLength);
      copy.set(hit);
      return copy;
    }

    try {
      const fh = await dir.getFileHandle(filename, { create: false });
      if (typeof fh.createSyncAccessHandle === 'function') {
        let handle: SyncHandleLike;
        try {
          handle = await fh.createSyncAccessHandle({ mode: 'read-only' });
        } catch {
          handle = await fh.createSyncAccessHandle();
        }
        try {
          const size = handle.getSize();
          const buf = new Uint8Array(size);
          if (size > 0) {
            handle.read(buf, { at: 0 });
          }
          return buf;
        } finally {
          handle.close();
        }
      }
      const file = await fh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      const fallback = this.memoryFallback.get(filename);
      if (!fallback) return null;
      const copy = new Uint8Array(fallback.byteLength);
      copy.set(fallback);
      return copy;
    }
  }

  public async delete(hash: string, kind: OpfsCacheKind): Promise<void> {
    const filename = formatCacheFilename(hash, kind);
    this.memoryFallback.delete(filename);
    const dir = await this.getCacheDir(false);
    if (!dir) return;
    try {
      await dir.removeEntry(filename);
    } catch {
      // ignore missing entry
    }
  }

  public async clear(): Promise<void> {
    const keys = Array.from(this.memoryFallback.keys());
    this.memoryFallback.clear();
    const dir = await this.getCacheDir(false);
    if (!dir || typeof dir.keys !== 'function') {
      void keys;
      return;
    }
    try {
      for await (const key of dir.keys()) {
        await dir.removeEntry(key);
      }
    } catch {
      // ignore
    }
  }

  public async getStats(): Promise<OpfsCacheStats> {
    const dir = await this.getCacheDir(false);
    if (!dir || typeof dir.keys !== 'function') {
      let totalBytes = 0;
      const keys: string[] = [];
      for (const [k, v] of this.memoryFallback.entries()) {
        keys.push(k);
        totalBytes += v.byteLength;
      }
      return {
        backend: 'MEMORY_FALLBACK',
        entryCount: keys.length,
        totalBytes,
        keys,
      };
    }

    let totalBytes = 0;
    const keys: string[] = [];
    try {
      for await (const key of dir.keys()) {
        keys.push(key);
        const fh = await dir.getFileHandle(key, { create: false });
        const f = await fh.getFile();
        totalBytes += f.size;
      }
    } catch {
      // ignore
    }
    return {
      backend: 'OPFS',
      entryCount: keys.length,
      totalBytes,
      keys,
    };
  }
}

export const opfsBinaryCache = new OpfsBinaryCache();
