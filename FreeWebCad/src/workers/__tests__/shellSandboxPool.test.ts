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
