import { describe, it, expect, beforeEach } from 'vitest';
import { OpfsBinaryCache } from '../../workers/cad/opfsCache';
import { BackupManager } from '../backupManager';
import { getStorageQuotaReport, selectLruEntriesToEvict } from '../storageQuota';

describe('Task 4.14: OPFS Binary Cache, StorageQuota & BackupManager', () => {
  let cache: OpfsBinaryCache;
  let backup: BackupManager;

  beforeEach(async () => {
    cache = new OpfsBinaryCache();
    backup = new BackupManager();
    await cache.clear();
    await backup.clearRecoverySnapshot();
  });

  it('stores, reads, deletes, and reports stats for brep/mesh binary cache entries', async () => {
    const brep = new Uint8Array([1, 2, 3, 4, 5]);
    const mesh = new Uint8Array([10, 20, 30]);

    expect(await cache.put('sha-abc', 'brep', brep)).toBe(true);
    expect(await cache.put('sha-abc', 'mesh', mesh)).toBe(true);

    expect(await cache.get('sha-abc', 'brep')).toEqual(brep);
    expect(await cache.get('sha-abc', 'mesh')).toEqual(mesh);
    expect(await cache.get('missing', 'brep')).toBeNull();

    const stats = await cache.getStats();
    expect(stats.entryCount).toBe(2);
    expect(stats.totalBytes).toBe(8);

    await cache.delete('sha-abc', 'brep');
    expect(await cache.get('sha-abc', 'brep')).toBeNull();
  });

  it('computes LRU eviction keys and returns safe storage quota report in Node', async () => {
    const report = await getStorageQuotaReport();
    expect(report.usageBytes).toBeGreaterThanOrEqual(0);
    expect(report.availableBytes).toBeGreaterThanOrEqual(0);

    const evicted = selectLruEntriesToEvict(
      [
        { key: 'old', sizeBytes: 40, lastUsedAt: 100 },
        { key: 'mid', sizeBytes: 40, lastUsedAt: 200 },
        { key: 'new', sizeBytes: 40, lastUsedAt: 300 },
      ],
      60
    );
    expect(evicted).toEqual(['old', 'mid']);
  });

  it('saves, checks, restores, and clears crash-recovery snapshots', async () => {
    const payload = new Uint8Array([9, 8, 7, 6]);
    const meta = await backup.saveRecoverySnapshot('wcasm', 'Gearbox', payload);
    expect(meta.format).toBe('wcasm');
    expect(meta.byteLength).toBe(4);

    const found = await backup.checkCrashRecovery();
    expect(found?.documentName).toBe('Gearbox');

    const restored = await backup.restoreRecoverySnapshot();
    expect(restored?.bytes).toEqual(payload);

    await backup.clearRecoverySnapshot();
    expect(await backup.checkCrashRecovery()).toBeNull();
  });
});
