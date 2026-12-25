/**
 * Sprint 1 雙槽熱備份隔離抽殼沙盒池單元測試
 * File: FreeWebCad/src/workers/__tests__/shellSandboxPool.test.ts
 *
 * 驗證 KPI：
 * 1. WebAssembly.Module 快取僅編譯一次並由活躍＋熱備份雙槽共享。
 * 2. 模擬 C++ 深層求交無限卡死超過硬殺線時，立刻對活躍沙盒執行 terminate()，
 *    並以 0 ms 延遲晉升已就緒熱備份槽，背景非同步補齊下一名熱備份。
 * 3. 後續正常抽殼請求由晉升之熱備份立即完成，且主狀態 CAD Worker 零中斷、零重建。
 */

import { describe, it, expect, vi } from 'vitest';
import type * as Comlink from 'comlink';
import { ShellSandboxPool } from '../shellSandboxPool';
import { WorkerPool } from '../workerPool';
import type {
  CADWorkerAPI,
  ShellSandboxRunRequest,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
  TransferableMeshPayload,
} from '../../types/worker-rpc';
import type { DocumentTree } from '../../types/document';
import type { ThickSolidFeature } from '../../types/features';

// 最小合法空 WASM 二進位（8 bytes magic + version）供 WebAssembly.compile 驗證模組共享
const MINIMAL_WASM_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

interface MockSandboxWorker extends Worker {
  __id: number;
  terminated: boolean;
  terminate: ReturnType<typeof vi.fn>;
}

function makeDummyPreviewMesh(featureId: string): TransferableMeshPayload {
  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    facePositions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

describe('ShellSandboxPool & WorkerPool Sprint 1 Watchdog', () => {
  it('1. 共享單一 WebAssembly.Module，卡死觸發硬 terminate() 並 0ms 晉升熱備份後立即處理下一筆任務', async () => {
    const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const createdWorkers: MockSandboxWorker[] = [];
    const seenModules = new Set<WebAssembly.Module>();
    let hangNextCall = false;

    const pool = new ShellSandboxPool({
      normalTimeoutMs: 120,
      degradedTimeoutMs: 200,
      createSandboxWorker: () => {
        const w = {
          __id: createdWorkers.length + 1,
          terminated: false,
          terminate: vi.fn(function (this: MockSandboxWorker) {
            this.terminated = true;
          }),
          onerror: null,
        } as unknown as MockSandboxWorker;
        createdWorkers.push(w);
        return w;
      },
      wrapSandboxWorker: () => {
        const api: ShellSandboxWorkerAPI = {
          async initFromModule(mod: WebAssembly.Module): Promise<boolean> {
            seenModules.add(mod);
            return true;
          },
          async initFromBinary(): Promise<boolean> {
            return true;
          },
          async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
            if (hangNextCall) {
              hangNextCall = false;
              // 模擬 OCCT C++ 無輪詢深層求交卡死（永不 resolve）
              return new Promise<ShellSandboxRunResponse>(() => {});
            }
            return {
              ok: true,
              timedOut: false,
              statusCode: 0,
              riskFlags: 0,
              totalMs: 4,
              format: req.format,
              shapeBuffer: new Uint8Array([1, 2, 3, 4]).buffer,
              previewMesh: req.wantPreviewMesh ? makeDummyPreviewMesh(req.featureId) : undefined,
            };
          },
        };
        return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      },
    });

    const prewarmed = await pool.configureAndPrewarm({ wasmModule });
    expect(prewarmed).toBe(true);
    // 等待背景 standby slot 的 readyPromise 完成
    await new Promise((r) => setTimeout(r, 15));

    const statsBefore = pool.getStats();
    expect(statsBefore.hasActive).toBe(true);
    expect(statsBefore.hasStandby).toBe(true);
    expect(statsBefore.standbyReady).toBe(true);
    expect(statsBefore.moduleCacheHits).toBe(2);
    expect(seenModules.size).toBe(1);
    expect(createdWorkers.length).toBe(2);

    // A. 正常任務順利完成
    const okRes = await pool.executeShell({
      featureId: 'shell-ok-1',
      shapeBuffer: new Uint8Array([9, 8, 7]).buffer,
      format: 'BINTOOLS',
      openingFaceIndices: [0],
      signedOffset: -2,
      closingTolerance: 1e-3,
      softDeadlineMs: 80,
      optionsBitmask: 1,
      wantPreviewMesh: true,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.previewMesh?.featureId).toBe('shell-ok-1');
    expect(createdWorkers[0].terminated).toBe(false);

    // B. 觸發無限卡死 -> Watchdog 於 ~120ms 硬 terminate() 槽 #1 並 0ms 晉升槽 #2，同時背景產生槽 #3
    hangNextCall = true;
    const tHangStart = performance.now();
    const hangRes = await pool.executeShell(
      {
        featureId: 'shell-hang-1',
        shapeBuffer: new Uint8Array([5, 5]).buffer,
        format: 'BINTOOLS',
        openingFaceIndices: [0, 1],
        signedOffset: -5,
        closingTolerance: 1e-3,
        softDeadlineMs: 80,
        optionsBitmask: 1,
        wantPreviewMesh: true,
      },
      { hardTimeoutMs: 120 }
    );
    const hangElapsed = performance.now() - tHangStart;

    expect(hangRes.ok).toBe(false);
    expect(hangRes.timedOut).toBe(true);
    expect(hangRes.hardTerminated).toBe(true);
    expect(hangElapsed).toBeLessThan(600);
    expect(createdWorkers[0].terminated).toBe(true);
    expect(createdWorkers[1].terminated).toBe(false);

    const statsAfterKill = pool.getStats();
    expect(statsAfterKill.hardTerminateCount).toBe(1);
    expect(statsAfterKill.standbyPromotions).toBe(1);
    expect(statsAfterKill.hasActive).toBe(true);
    expect(statsAfterKill.hasStandby).toBe(true);
    expect(createdWorkers.length).toBe(3);

    // C. 下一筆正常任務立即由晉升之熱備份槽 #2 執行完成（幾乎 0ms 切換延遲）
    const tNextStart = performance.now();
    const nextRes = await pool.executeShell({
      featureId: 'shell-ok-2',
      shapeBuffer: new Uint8Array([4, 3, 2]).buffer,
      format: 'BINTOOLS',
      openingFaceIndices: [0],
      signedOffset: -2,
      closingTolerance: 1e-3,
      softDeadlineMs: 80,
      optionsBitmask: 1,
      wantPreviewMesh: true,
    });
    const nextElapsed = performance.now() - tNextStart;
    expect(nextRes.ok).toBe(true);
    expect(nextRes.previewMesh?.featureId).toBe('shell-ok-2');
    expect(nextElapsed).toBeLessThan(100);

    pool.dispose();
    expect(createdWorkers[1].terminated).toBe(true);
    expect(createdWorkers[2].terminated).toBe(true);
  });

  it('2. WorkerPool 將 THICK_SOLID 預覽與重算導向隔離沙盒；沙盒逾時硬殺時主 CAD Worker 絲毫不受影響', async () => {
    const primaryTerminate = vi.fn();
    const injectedResults: Array<{
      featureId: string;
      fingerprint: string;
      hasBuffer: boolean;
      errorMessage?: string;
    }> = [];
    let sandboxShouldHang = false;

    const fakePrimaryWorker = {
      terminate: primaryTerminate,
      onerror: null,
    } as unknown as Worker;

    const fakePrimaryAPI: Partial<CADWorkerAPI> = {
      initKernel: vi.fn(async () => true),
      prepareShellSandboxInput: vi.fn(async (_doc, feat) => ({
        featureId: feat.id,
        fingerprint: `fp-${feat.id}`,
        shapeBuffer: new Uint8Array([10, 20, 30]).buffer,
        format: 'BINTOOLS' as const,
        openingFaceIndices: [0],
        signedOffset: -5,
        closingTolerance: 1e-3,
        hasFaceOverrides: false,
      })),
      injectPrecomputedShellResult: vi.fn(
        async (featureId, fingerprint, shapeBuffer, _format, errorMessage) => {
          injectedResults.push({
            featureId,
            fingerprint,
            hasBuffer: Boolean(shapeBuffer && shapeBuffer.byteLength > 0),
            errorMessage,
          });
        }
      ),
      recomputeDocument: vi.fn(async () => [makeDummyPreviewMesh('shell-1')]),
      generateFeaturePreview: vi.fn(async () => makeDummyPreviewMesh('fallback')),
      getMemoryTelemetry: vi.fn(async () => ({
        wasmHeapBytes: 64 * 1024 * 1024,
        cachedShapeCount: 2,
        solidRegistryCount: 1,
        recomputeCount: 1,
      })),
    };

    const wp = new WorkerPool({
      shellSandboxEnabled: true,
      shellNormalTimeoutMs: 100,
      shellDegradedTimeoutMs: 120,
      createCADWorker: () => fakePrimaryWorker,
      wrapWorker: () => fakePrimaryAPI as unknown as Comlink.Remote<CADWorkerAPI>,
      createShellSandboxWorker: () =>
        ({
          terminate: vi.fn(),
          onerror: null,
        }) as unknown as Worker,
      wrapShellSandboxWorker: () =>
        ({
          initFromModule: async () => true,
          initFromBinary: async () => true,
          runShellSolidV2: async (req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> => {
            if (sandboxShouldHang) {
              return new Promise<ShellSandboxRunResponse>(() => {});
            }
            return {
              ok: true,
              timedOut: false,
              statusCode: 0,
              riskFlags: 0,
              totalMs: 5,
              format: req.format,
              shapeBuffer: new Uint8Array([77, 88]).buffer,
              previewMesh: req.wantPreviewMesh ? makeDummyPreviewMesh(req.featureId) : undefined,
            };
          },
        }) as unknown as Comlink.Remote<ShellSandboxWorkerAPI>,
    });

    await wp.initCADKernel(MINIMAL_WASM_BYTES.buffer.slice(0));
    await wp.prewarmShellSandbox({ wasmBinary: MINIMAL_WASM_BYTES.buffer.slice(0) });

    const shellFeat: ThickSolidFeature = {
      id: 'shell-1',
      name: '薄殼 1',
      type: 'THICK_SOLID',
      isVisible: true,
      isSuppressed: false,
      thickness: 5,
      isOutward: false,
      openingFaces: [],
    };
    const doc: DocumentTree = {
      id: 'doc-1',
      name: 'Part1',
      unit: 'MMGS',
      rollbackIndex: -1,
      activeBodyId: 'body-1',
      bodies: [
        {
          id: 'body-1',
          name: 'Body 1',
          features: [shellFeat],
          tipFeatureId: 'shell-1',
          placement: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
        },
      ],
    };

    // 1. 正常預覽走沙盒，不觸發主 Worker generateFeaturePreview
    const preview = await wp.scheduleFeaturePreview(doc, shellFeat);
    expect(preview?.featureId).toBe('shell-1');
    expect(fakePrimaryAPI.generateFeaturePreview).not.toHaveBeenCalled();

    // 2. 正常重算先在沙盒算完並注入主 Worker DAGEngine
    const meshes = await wp.recomputeDocument(doc);
    expect(meshes.length).toBe(1);
    expect(injectedResults.length).toBe(1);
    expect(injectedResults[0].hasBuffer).toBe(true);
    expect(injectedResults[0].errorMessage).toBeUndefined();

    // 3. 沙盒卡死 -> 預覽於 100ms 拒絕並硬殺沙盒，但主 CAD Worker 完全未被 terminate
    sandboxShouldHang = true;
    await expect(wp.scheduleFeaturePreview(doc, shellFeat)).rejects.toThrow(/Watchdog|硬上限/);
    expect(primaryTerminate).not.toHaveBeenCalled();

    // 4. 沙盒卡死於重算階段 -> 注入錯誤訊息給主 Worker 標記單特徵失敗，主 Worker 零重啟
    await wp.recomputeDocument(doc);
    expect(injectedResults.length).toBe(2);
    expect(injectedResults[1].hasBuffer).toBe(false);
    expect(injectedResults[1].errorMessage).toMatch(/Watchdog|硬上限/);
    expect(primaryTerminate).not.toHaveBeenCalled();

    wp.terminateAll();
    expect(primaryTerminate).toHaveBeenCalledTimes(1);
  });
});

describe('DF04 Hard Timeout, Phase Timings & Slot-Seq Isolation', () => {
  it('(a) 初始化永不回覆 -> 於 initTimeoutMs 精準中止並回報 INIT_TIMEOUT，下一個正常槽可成功', async () => {
    vi.useFakeTimers();
    try {
      const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
      const createdWorkers: MockSandboxWorker[] = [];
      let hangNextInit = true;

      const pool = new ShellSandboxPool({
        initTimeoutMs: 250,
        normalTimeoutMs: 300,
        degradedTimeoutMs: 500,
        createSandboxWorker: () => {
          const w = {
            __id: createdWorkers.length + 1,
            terminated: false,
            terminate: vi.fn(function (this: MockSandboxWorker) {
              this.terminated = true;
            }),
            onerror: null,
          } as unknown as MockSandboxWorker;
          createdWorkers.push(w);
          return w;
        },
        wrapSandboxWorker: () => {
          const api: ShellSandboxWorkerAPI = {
            async initFromModule(): Promise<boolean> {
              if (hangNextInit) {
                hangNextInit = false;
                return new Promise<boolean>(() => {});
              }
              return true;
            },
            async initFromBinary(): Promise<boolean> {
              return true;
            },
            async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
              return {
                ok: true,
                timedOut: false,
                statusCode: 0,
                riskFlags: 0,
                totalMs: 3,
                format: req.format,
                jobSeq: req.jobSeq,
                slotId: req.slotId,
                shapeBuffer: new Uint8Array([1, 2]).buffer,
              };
            },
          };
          return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
        },
      });

      const prewarmPromise = pool.configureAndPrewarm({ wasmModule });
      await vi.advanceTimersByTimeAsync(249);
      expect(createdWorkers[0].terminated).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const prewarmOk = await prewarmPromise;
      expect(prewarmOk).toBe(false);
      expect(createdWorkers[0].terminated).toBe(true);

      // prewarm 逾時後，下一個正常槽可立即執行成功
      const afterPrewarmTimeout = await pool.executeShell({
        featureId: 'shell-after-prewarm-init-timeout',
        shapeBuffer: new Uint8Array([1, 2]).buffer,
        format: 'BINTOOLS',
        openingFaceIndices: [0],
        signedOffset: -2,
        closingTolerance: 1e-3,
        softDeadlineMs: 150,
        optionsBitmask: 1,
        wantPreviewMesh: false,
      });
      expect(afterPrewarmTimeout.ok).toBe(true);

      // 第二組：executeShell 本身遭遇未就緒槽位初始化永不回覆 -> 精準回報 INIT_TIMEOUT
      let pool2SpawnCount = 0;
      let pool2ExecCount = 0;
      const pool2 = new ShellSandboxPool({
        initTimeoutMs: 200,
        normalTimeoutMs: 300,
        degradedTimeoutMs: 500,
        createSandboxWorker: () => {
          pool2SpawnCount += 1;
          const w = {
            __id: createdWorkers.length + 1,
            terminated: false,
            terminate: vi.fn(function (this: MockSandboxWorker) {
              this.terminated = true;
            }),
            onerror: null,
          } as unknown as MockSandboxWorker;
          createdWorkers.push(w);
          return w;
        },
        wrapSandboxWorker: () => {
          const workerIndex = pool2SpawnCount;
          const api: ShellSandboxWorkerAPI = {
            async initFromModule(): Promise<boolean> {
              // 第 2 槽（熱備份晉升後之槽）初始化永不回覆
              if (workerIndex === 2) {
                return new Promise<boolean>(() => {});
              }
              return true;
            },
            async initFromBinary(): Promise<boolean> {
              return true;
            },
            async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
              pool2ExecCount += 1;
              if (pool2ExecCount === 1) {
                // 第 1 次運算卡死以觸發晉升第 2 槽（其 init 永不回覆）
                return new Promise<ShellSandboxRunResponse>(() => {});
              }
              return {
                ok: true,
                timedOut: false,
                statusCode: 0,
                riskFlags: 0,
                totalMs: 5,
                format: req.format,
                jobSeq: req.jobSeq,
                slotId: req.slotId,
                shapeBuffer: new Uint8Array([7, 8, 9]).buffer,
              };
            },
          };
          return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
        },
      });

      expect(await pool2.configureAndPrewarm({ wasmModule })).toBe(true);
      const killFirstPromise = pool2.executeShell(
        {
          featureId: 'shell-trigger-promote',
          shapeBuffer: new Uint8Array([1]).buffer,
          format: 'BINTOOLS',
          openingFaceIndices: [0],
          signedOffset: -2,
          closingTolerance: 1e-3,
          softDeadlineMs: 100,
          optionsBitmask: 1,
          wantPreviewMesh: false,
        },
        { hardTimeoutMs: 100 }
      );
      await vi.advanceTimersByTimeAsync(100);
      const killFirstRes = await killFirstPromise;
      expect(killFirstRes.failureReason).toBe('EXEC_TIMEOUT');
      const killsBeforeInitTimeout = pool2.getStats().hardTerminateCount;

      const initTimeoutPromise = pool2.executeShell({
        featureId: 'shell-init-hang',
        shapeBuffer: new Uint8Array([1, 2, 3]).buffer,
        format: 'BINTOOLS',
        openingFaceIndices: [0],
        signedOffset: -2,
        closingTolerance: 1e-3,
        softDeadlineMs: 150,
        optionsBitmask: 1,
        wantPreviewMesh: false,
      });

      await vi.advanceTimersByTimeAsync(199);
      expect(pool2.getStats().hardTerminateCount).toBe(killsBeforeInitTimeout);
      await vi.advanceTimersByTimeAsync(1);
      const initTimeoutRes = await initTimeoutPromise;

      expect(initTimeoutRes.ok).toBe(false);
      expect(initTimeoutRes.timedOut).toBe(true);
      expect(initTimeoutRes.hardTerminated).toBe(true);
      expect(initTimeoutRes.failureReason).toBe('INIT_TIMEOUT');
      expect(initTimeoutRes.phaseTimings?.initMs).toBeGreaterThanOrEqual(200);
      expect(initTimeoutRes.phaseTimings?.execMs).toBe(0);
      expect(pool2.getStats().hardTerminateCount).toBe(killsBeforeInitTimeout + 1);

      // 下一個正常槽（已晉升或新建）可立即成功
      const nextOk = await pool2.executeShell({
        featureId: 'shell-after-init-timeout',
        shapeBuffer: new Uint8Array([4, 5, 6]).buffer,
        format: 'BINTOOLS',
        openingFaceIndices: [0],
        signedOffset: -2,
        closingTolerance: 1e-3,
        softDeadlineMs: 150,
        optionsBitmask: 1,
        wantPreviewMesh: false,
      });
      expect(nextOk.ok).toBe(true);
      expect(nextOk.failureReason).toBeUndefined();
      expect(nextOk.slotId).not.toBe(initTimeoutRes.slotId);

      pool.dispose();
      pool2.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('(b) 原生運算永不回覆 -> 於 hardTimeoutMs 終止活躍槽並晉升熱備份，回報 EXEC_TIMEOUT', async () => {
    vi.useFakeTimers();
    try {
      const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
      const createdWorkers: MockSandboxWorker[] = [];
      let hangExec = true;

      const pool = new ShellSandboxPool({
        initTimeoutMs: 500,
        normalTimeoutMs: 300,
        degradedTimeoutMs: 600,
        createSandboxWorker: () => {
          const w = {
            __id: createdWorkers.length + 1,
            terminated: false,
            terminate: vi.fn(function (this: MockSandboxWorker) {
              this.terminated = true;
            }),
            onerror: null,
          } as unknown as MockSandboxWorker;
          createdWorkers.push(w);
          return w;
        },
        wrapSandboxWorker: () => {
          const api: ShellSandboxWorkerAPI = {
            async initFromModule(): Promise<boolean> {
              return true;
            },
            async initFromBinary(): Promise<boolean> {
              return true;
            },
            async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
              if (hangExec) {
                hangExec = false;
                return new Promise<ShellSandboxRunResponse>(() => {});
              }
              return {
                ok: true,
                timedOut: false,
                statusCode: 0,
                riskFlags: 0,
                totalMs: 4,
                format: req.format,
                jobSeq: req.jobSeq,
                slotId: req.slotId,
                shapeBuffer: new Uint8Array([9, 9]).buffer,
              };
            },
          };
          return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
        },
      });

      const okInit = await pool.configureAndPrewarm({ wasmModule });
      expect(okInit).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(pool.getStats().standbyReady).toBe(true);

      const timeoutPromise = pool.executeShell(
        {
          featureId: 'shell-exec-hang',
          shapeBuffer: new Uint8Array([1, 2]).buffer,
          format: 'BINTOOLS',
          openingFaceIndices: [0],
          signedOffset: -2,
          closingTolerance: 1e-3,
          softDeadlineMs: 250,
          optionsBitmask: 1,
          wantPreviewMesh: false,
        },
        { hardTimeoutMs: 300 }
      );

      await vi.advanceTimersByTimeAsync(299);
      expect(createdWorkers[0].terminated).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const res = await timeoutPromise;

      expect(res.ok).toBe(false);
      expect(res.timedOut).toBe(true);
      expect(res.hardTerminated).toBe(true);
      expect(res.failureReason).toBe('EXEC_TIMEOUT');
      expect(res.phaseTimings?.execMs).toBeGreaterThanOrEqual(300);
      expect(createdWorkers[0].terminated).toBe(true);
      expect(createdWorkers[1].terminated).toBe(false);
      expect(pool.getStats().hardTerminateCount).toBe(1);
      expect(pool.getStats().standbyPromotions).toBe(1);

      const recovered = await pool.executeShell({
        featureId: 'shell-after-exec-timeout',
        shapeBuffer: new Uint8Array([3, 4]).buffer,
        format: 'BINTOOLS',
        openingFaceIndices: [0],
        signedOffset: -2,
        closingTolerance: 1e-3,
        softDeadlineMs: 250,
        optionsBitmask: 1,
        wantPreviewMesh: false,
      });
      expect(recovered.ok).toBe(true);
      expect(recovered.slotId).toBe(2);

      pool.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('(c) 取消後收到遲到舊回覆 -> 舊回覆被丟棄，無重複提交且不影響後續工作', async () => {
    vi.useFakeTimers();
    try {
      const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
      const createdWorkers: MockSandboxWorker[] = [];
      const submittedJobs: Array<{ featureId: string; jobSeq?: number; slotId?: number }> = [];
      const resolvers = new Map<string, (resp: ShellSandboxRunResponse) => void>();

      const pool = new ShellSandboxPool({
        initTimeoutMs: 500,
        normalTimeoutMs: 400,
        degradedTimeoutMs: 800,
        createSandboxWorker: () => {
          const w = {
            __id: createdWorkers.length + 1,
            terminated: false,
            terminate: vi.fn(function (this: MockSandboxWorker) {
              this.terminated = true;
            }),
            onerror: null,
          } as unknown as MockSandboxWorker;
          createdWorkers.push(w);
          return w;
        },
        wrapSandboxWorker: () => {
          const api: ShellSandboxWorkerAPI = {
            async initFromModule(): Promise<boolean> {
              return true;
            },
            async initFromBinary(): Promise<boolean> {
              return true;
            },
            async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
              submittedJobs.push({
                featureId: req.featureId,
                jobSeq: req.jobSeq,
                slotId: req.slotId,
              });
              return new Promise<ShellSandboxRunResponse>((resolve) => {
                resolvers.set(req.featureId, resolve);
              });
            },
          };
          return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
        },
      });

      await pool.configureAndPrewarm({ wasmModule });
      await vi.advanceTimersByTimeAsync(0);

      const controllerA = new AbortController();
      const jobAPromise = pool.executeShell(
        {
          featureId: 'job-a',
          shapeBuffer: new Uint8Array([1]).buffer,
          format: 'BINTOOLS',
          openingFaceIndices: [0],
          signedOffset: -2,
          closingTolerance: 1e-3,
          softDeadlineMs: 200,
          optionsBitmask: 1,
          wantPreviewMesh: false,
        },
        { signal: controllerA.signal, jobSeq: 101 }
      );

      // 讓 job-a 進入執行中
      await Promise.resolve();
      await Promise.resolve();
      expect(submittedJobs.length).toBe(1);
      expect(submittedJobs[0]).toEqual({ featureId: 'job-a', jobSeq: 101, slotId: 1 });

      // 取消 job-a -> 立即回傳 CANCELLED 並終止槽 #1、晉升熱備份槽 #2
      controllerA.abort();
      const jobARes = await jobAPromise;
      expect(jobARes.ok).toBe(false);
      expect(jobARes.cancelled).toBe(true);
      expect(jobARes.failureReason).toBe('CANCELLED');
      expect(jobARes.jobSeq).toBe(101);
      expect(jobARes.slotId).toBe(1);
      expect(createdWorkers[0].terminated).toBe(true);
      expect(createdWorkers[1].terminated).toBe(false);

      // 啟動 job-b（串列運行於晉升的槽 #2）
      const jobBPromise = pool.executeShell(
        {
          featureId: 'job-b',
          shapeBuffer: new Uint8Array([2]).buffer,
          format: 'BINTOOLS',
          openingFaceIndices: [0],
          signedOffset: -2,
          closingTolerance: 1e-3,
          softDeadlineMs: 200,
          optionsBitmask: 1,
          wantPreviewMesh: false,
        },
        { jobSeq: 102 }
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(submittedJobs.length).toBe(2);
      expect(submittedJobs[1]).toEqual({ featureId: 'job-b', jobSeq: 102, slotId: 2 });

      // 此時模擬已取消之 job-a 遲到舊回覆抵達 -> 必須被丟棄且完全不影響 job-b
      const resolveLateJobA = resolvers.get('job-a');
      expect(resolveLateJobA).toBeDefined();
      resolveLateJobA?.({
        ok: true,
        timedOut: false,
        statusCode: 0,
        riskFlags: 0,
        totalMs: 99,
        format: 'BINTOOLS',
        jobSeq: 101,
        slotId: 1,
        shapeBuffer: new Uint8Array([99]).buffer,
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(createdWorkers[1].terminated).toBe(false);
      expect(submittedJobs.length).toBe(2);

      // job-b 正常完成並回傳屬於自己的結果
      const resolveJobB = resolvers.get('job-b');
      expect(resolveJobB).toBeDefined();
      resolveJobB?.({
        ok: true,
        timedOut: false,
        statusCode: 0,
        riskFlags: 0,
        totalMs: 12,
        format: 'BINTOOLS',
        jobSeq: 102,
        slotId: 2,
        shapeBuffer: new Uint8Array([42]).buffer,
      });
      const jobBRes = await jobBPromise;
      expect(jobBRes.ok).toBe(true);
      expect(jobBRes.jobSeq).toBe(102);
      expect(jobBRes.slotId).toBe(2);
      expect(new Uint8Array(jobBRes.shapeBuffer ?? new ArrayBuffer(0))[0]).toBe(42);

      pool.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('(d) 工作 A 的計時器晚於工作 B 啟動／觸發 -> 只影響 A，絕不終止或污染 B 的結果，且 queueWaitMs 不吃掉 execMs', async () => {
    vi.useFakeTimers();
    try {
      const wasmModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
      const createdWorkers: MockSandboxWorker[] = [];
      const resolvers = new Map<string, (resp: ShellSandboxRunResponse) => void>();

      const pool = new ShellSandboxPool({
        initTimeoutMs: 500,
        normalTimeoutMs: 500,
        degradedTimeoutMs: 1000,
        createSandboxWorker: () => {
          const w = {
            __id: createdWorkers.length + 1,
            terminated: false,
            terminate: vi.fn(function (this: MockSandboxWorker) {
              this.terminated = true;
            }),
            onerror: null,
          } as unknown as MockSandboxWorker;
          createdWorkers.push(w);
          return w;
        },
        wrapSandboxWorker: () => {
          const api: ShellSandboxWorkerAPI = {
            async initFromModule(): Promise<boolean> {
              return true;
            },
            async initFromBinary(): Promise<boolean> {
              return true;
            },
            async runShellSolidV2(req: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse> {
              return new Promise<ShellSandboxRunResponse>((resolve) => {
                resolvers.set(req.featureId, resolve);
              });
            },
          };
          return api as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
        },
      });

      await pool.configureAndPrewarm({ wasmModule });
      await vi.advanceTimersByTimeAsync(0);

      // 同時送出 A (hardTimeout=100) 與排隊中的 B (hardTimeout=500)
      const jobAPromise = pool.executeShell(
        {
          featureId: 'job-a',
          shapeBuffer: new Uint8Array([1]).buffer,
          format: 'BINTOOLS',
          openingFaceIndices: [0],
          signedOffset: -2,
          closingTolerance: 1e-3,
          softDeadlineMs: 80,
          optionsBitmask: 1,
          wantPreviewMesh: false,
        },
        { hardTimeoutMs: 100, jobSeq: 1 }
      );
      const jobBPromise = pool.executeShell(
        {
          featureId: 'job-b',
          shapeBuffer: new Uint8Array([2]).buffer,
          format: 'BINTOOLS',
          openingFaceIndices: [0],
          signedOffset: -2,
          closingTolerance: 1e-3,
          softDeadlineMs: 400,
          optionsBitmask: 1,
          wantPreviewMesh: false,
        },
        { hardTimeoutMs: 500, jobSeq: 2 }
      );

      // A 開始執行後經過 60ms 被取消，B 立即接手在槽 #2 開始執行（queueWaitMs = 60ms）
      await vi.advanceTimersByTimeAsync(60);
      expect(resolvers.get('job-a')).toBeDefined();
      expect(pool.cancelJob(1)).toBe(true);
      const jobARes = await jobAPromise;
      expect(jobARes.cancelled).toBe(true);
      expect(jobARes.failureReason).toBe('CANCELLED');
      expect(createdWorkers[0].terminated).toBe(true);

      // 推進時間超過 A 原本的 100ms 逾時點（此時 t=150ms，B 僅執行 90ms）
      await vi.advanceTimersByTimeAsync(90);
      expect(createdWorkers[1].terminated).toBe(false);
      // 即使 A 之後又冒出遲到回覆，也不會影響 B
      resolvers.get('job-a')?.({
        ok: true,
        timedOut: false,
        statusCode: 0,
        riskFlags: 0,
        totalMs: 150,
        format: 'BINTOOLS',
        jobSeq: 1,
        slotId: 1,
        shapeBuffer: new Uint8Array([111]).buffer,
      });

      // 再推進 350ms（B 執行 440ms，總耗時 500ms >= B 自身 hardTimeoutMs，但因 queueWaitMs 不吃掉 execMs，B 仍存活！）
      await vi.advanceTimersByTimeAsync(350);
      expect(createdWorkers[1].terminated).toBe(false);

      resolvers.get('job-b')?.({
        ok: true,
        timedOut: false,
        statusCode: 0,
        riskFlags: 0,
        totalMs: 440,
        format: 'BINTOOLS',
        jobSeq: 2,
        slotId: 2,
        shapeBuffer: new Uint8Array([222]).buffer,
      });
      const jobBRes = await jobBPromise;
      expect(jobBRes.ok).toBe(true);
      expect(jobBRes.jobSeq).toBe(2);
      expect(jobBRes.slotId).toBe(2);
      expect(new Uint8Array(jobBRes.shapeBuffer ?? new ArrayBuffer(0))[0]).toBe(222);
      expect(jobBRes.phaseTimings?.queueWaitMs).toBeGreaterThanOrEqual(60);
      expect(jobBRes.phaseTimings?.execMs).toBeGreaterThanOrEqual(440);
      expect(jobBRes.phaseTimings?.execMs).toBeLessThan(500);

      // 驗證 cancelAllPending 也能取消排隊與執行中工作
      const jobCPromise = pool.executeShell(
        {
          featureId: 'job-c',
          shapeBuffer: new Uint8Array([3]).buffer,
          format: 'BINTOOLS',
          openingFaceIndices: [0],
          signedOffset: -2,
          closingTolerance: 1e-3,
          softDeadlineMs: 100,
          optionsBitmask: 1,
          wantPreviewMesh: false,
        },
        { hardTimeoutMs: 200, jobSeq: 3 }
      );
      await Promise.resolve();
      const cancelledTotal = pool.cancelAllPending();
      expect(cancelledTotal).toBe(1);
      const jobCRes = await jobCPromise;
      expect(jobCRes.cancelled).toBe(true);
      expect(jobCRes.failureReason).toBe('CANCELLED');
      resolvers.get('job-c')?.({
        ok: true,
        timedOut: false,
        statusCode: 0,
        riskFlags: 0,
        totalMs: 10,
        format: 'BINTOOLS',
        jobSeq: 3,
      });

      pool.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
