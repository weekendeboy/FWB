/**
 * 瀏覽器持久化配額與 LRU 快取清理治理工具 (StorageQuota)
 * File: FreeWebCad/src/utils/storageQuota.ts
 */

export interface StorageQuotaReport {
  persisted: boolean;
  usageBytes: number;
  quotaBytes: number;
  usageRatio: number;
  availableBytes: number;
}

export interface LruEvictableEntry {
  key: string;
  sizeBytes: number;
  lastUsedAt: number;
}

export async function ensurePersistentStorage(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.storage) {
    return false;
  }
  try {
    if (typeof navigator.storage.persisted === 'function') {
      const already = await navigator.storage.persisted();
      if (already) return true;
    }
    if (typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    return false;
  }
  return false;
}

export async function getStorageQuotaReport(): Promise<StorageQuotaReport> {
  const persisted = await ensurePersistentStorage();
  if (typeof navigator === 'undefined' || typeof navigator.storage?.estimate !== 'function') {
    return {
      persisted,
      usageBytes: 0,
      quotaBytes: 0,
      usageRatio: 0,
      availableBytes: 0,
    };
  }

  try {
    const est = await navigator.storage.estimate();
    const usage = est.usage ?? 0;
    const quota = est.quota ?? 0;
    const ratio = quota > 0 ? usage / quota : 0;
    return {
      persisted,
      usageBytes: usage,
      quotaBytes: quota,
      usageRatio: ratio,
      availableBytes: Math.max(0, quota - usage),
    };
  } catch {
    return {
      persisted,
      usageBytes: 0,
      quotaBytes: 0,
      usageRatio: 0,
      availableBytes: 0,
    };
  }
}

/**
 * 計算 LRU 淘汰鍵值清單，直到釋放後總容量 <= targetMaxBytes
 */
export function selectLruEntriesToEvict(
  entries: LruEvictableEntry[],
  targetMaxBytes: number
): string[] {
  let total = entries.reduce((sum, e) => sum + e.sizeBytes, 0);
  if (total <= targetMaxBytes) return [];

  const sorted = [...entries].sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  const evicted: string[] = [];
  for (const item of sorted) {
    if (total <= targetMaxBytes) break;
    evicted.push(item.key);
    total -= item.sizeBytes;
  }
  return evicted;
}
