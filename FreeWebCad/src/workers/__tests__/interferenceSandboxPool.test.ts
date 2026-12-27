/**
 * Gate 4.B: 隔離干涉沙盒 Watchdog 硬終止與自動恢復測試
 * File: FreeWebCad/src/workers/__tests__/interferenceSandboxPool.test.ts
 */

import { describe, expect, it, vi } from 'vitest';
import type * as Comlink from 'comlink';
import type { InterferenceSandboxWorkerAPI } from '../../types/worker-rpc';
import { InterferenceSandboxPool } from '../interferenceSandboxPool';
import { IDENTITY_MATRIX4X4 } from '../../utils/assemblyMath';

describe('Gate 4.B — InterferenceSandboxPool Watchdog', () => {
  it('hard-terminates timed-out sandbox worker and recovers cleanly for next pair', async () => {
    const terminated: number[] = [];
    let spawnCount = 0;

    const pool = new InterferenceSandboxPool({
      timeoutMs: 80,
      createWorker: () => {
        const id = ++spawnCount;
        return {
          terminate: vi.fn(() => {
            terminated.push(id);
          }),
        } as unknown as Worker;
      },
      wrapWorker: () => {
        const myId = spawnCount;
        const api: InterferenceSandboxWorkerAPI = {
          initFromModule: async () => true,
          initFromBinary: async () => true,
          clearCache: async () => {},
          checkPair: async (req) => {
            if (myId === 1) {
              // Simulate hung complex BSpline boolean
              await new Promise((r) => setTimeout(r, 500));
            }
            return {
              ok: true,
              instance1Id: req.instance1Id,
              instance2Id: req.instance2Id,
              classification: 'CLEAR',
              hasCollision: false,
              volumeMm3: 0,
              surfaceAreaMm2: 0,
              effectiveThicknessMm: 0,
              heapBytes: 64 * 1024 * 1024,
            };
          },
        };
        return api as unknown as Comlink.Remote<InterferenceSandboxWorkerAPI>;
      },
    });

    const r1 = await pool.checkPairWithWatchdog({
      instance1Id: 'a',
      instance2Id: 'b',
      contentHash1: 'h1',
      contentHash2: 'h2',
      matrix1: IDENTITY_MATRIX4X4,
      matrix2: IDENTITY_MATRIX4X4,
    });
    expect(r1.ok).toBe(false);
    expect(r1.classification).toBe('TIMEOUT_FALLBACK');
    expect(terminated).toEqual([1]);
    expect(pool.getStats().hardTerminateCount).toBe(1);

    // Next pair spawns worker #2 and succeeds cleanly
    const r2 = await pool.checkPairWithWatchdog({
      instance1Id: 'c',
      instance2Id: 'd',
      contentHash1: 'h1',
      contentHash2: 'h3',
      matrix1: IDENTITY_MATRIX4X4,
      matrix2: IDENTITY_MATRIX4X4,
    });
    expect(r2.ok).toBe(true);
    expect(r2.classification).toBe('CLEAR');
    expect(spawnCount).toBe(2);
    expect(pool.getStats().processedPairs).toBe(1);

    pool.dispose();
  });
});
