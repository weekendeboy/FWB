/**
 * Phase 4 單元測試：PWA Manifest/圖示、平板 WebGL 政策、Scribble 快捷鍵防呆、
 * ShellSandboxPool 單槽按需回收與 WorkerPool 平板記憶體水位治理
 * File: FreeWebCad/src/workers/__tests__/tabletPwaAndStability.test.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as Comlink from 'comlink';
import { describe, expect, it, vi } from 'vitest';
import {
  TABLET_EDGE_SWIPE_GUARD_PX,
  TABLET_IDLE_RENDER_TIMEOUT_MS,
  TABLET_RESIZE_DEBOUNCE_MS,
  isInEdgeSwipeGuardZone,
  isSoftwareWebGLRendererName,
  resolveWebGLDevicePolicy,
} from '../../viewport/webglTabletPolicy';
import { handleGlobalKeyDown } from '../../utils/hotkeys';
import { ShellSandboxPool } from '../shellSandboxPool';
import {
  DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES,
  NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES,
  TABLET_CAD_MEMORY_HIGH_WATERMARK_BYTES,
  TABLET_NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES,
  WorkerPool,
} from '../workerPool';
import type {
  CADWorkerAPI,
  ShellSandboxRunRequest,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
} from '../../types/worker-rpc';

const MINIMAL_WASM_BYTES = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

function createFakeWorker(): { worker: Worker; terminated: () => boolean } {
  let isTerminated = false;
  const worker = {
    onerror: null,
    onmessage: null,
    postMessage: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
    terminate: vi.fn(() => {
      isTerminated = true;
    }),
  } as unknown as Worker;
  return { worker, terminated: () => isTerminated };
}

function makeSampleShellRequest(featureId = 'shell-1'): ShellSandboxRunRequest {
  return {
    featureId,
    shapeBuffer: new ArrayBuffer(8),
    format: 'BINTOOLS',
    openingFaceIndices: [0],
    signedOffset: -2,
    closingTolerance: 1e-4,
    softDeadlineMs: 2600,
    optionsBitmask: 0,
    wantPreviewMesh: false,
  };
}

function makeShellSuccessResponse(req: ShellSandboxRunRequest): ShellSandboxRunResponse {
  return {
    ok: true,
    timedOut: false,
    statusCode: 0,
    riskFlags: 0,
    totalMs: 12,
    format: req.format,
    jobSeq: req.jobSeq,
    slotId: req.slotId,
    shapeBuffer: new ArrayBuffer(4),
  };
}

describe('Phase 4: Tablet WebGL policy & edge swipe guard', () => {
  it('resolves desktop policy with zero regressions', () => {
    const policy = resolveWebGLDevicePolicy('DESKTOP');
    expect(policy).toEqual({
      isTablet: false,
      powerPreference: 'high-performance',
      antialias: true,
      shadowMapEnabled: true,
      maxPixelRatio: 2,
      resizeDebounceMs: 0,
      enableIdleThrottling: false,
    });
  });

  it('resolves tablet landscape and portrait policies with conservative WebGL settings', () => {
    for (const mode of ['TABLET_LANDSCAPE', 'TABLET_PORTRAIT'] as const) {
      const policy = resolveWebGLDevicePolicy(mode);
      expect(policy).toEqual({
        isTablet: true,
        powerPreference: 'default',
        antialias: false,
        shadowMapEnabled: false,
        maxPixelRatio: 1.5,
        resizeDebounceMs: TABLET_RESIZE_DEBOUNCE_MS,
        enableIdleThrottling: true,
      });
    }
    expect(TABLET_IDLE_RENDER_TIMEOUT_MS).toBe(1500);
    expect(TABLET_RESIZE_DEBOUNCE_MS).toBe(120);
    expect(TABLET_EDGE_SWIPE_GUARD_PX).toBe(24);
  });

  it('detects software WebGL renderers and disables heavy desktop rendering features on CPU rasterizers', () => {
    expect(isSoftwareWebGLRendererName('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe(true);
    expect(isSoftwareWebGLRendererName('llvmpipe (LLVM 15.0.7, 256 bits)')).toBe(true);
    expect(isSoftwareWebGLRendererName('Microsoft Basic Render Driver')).toBe(true);
    expect(isSoftwareWebGLRendererName('ANGLE (NVIDIA, NVIDIA GeForce RTX 4080 Direct3D11 vs_5_0 ps_5_0)')).toBe(false);
    expect(isSoftwareWebGLRendererName('Apple M2')).toBe(false);
    expect(isSoftwareWebGLRendererName('')).toBe(false);
    expect(isSoftwareWebGLRendererName(null)).toBe(false);

    expect(resolveWebGLDevicePolicy('DESKTOP', true)).toEqual({
      isTablet: false,
      powerPreference: 'default',
      antialias: false,
      shadowMapEnabled: false,
      maxPixelRatio: 1,
      resizeDebounceMs: 0,
      enableIdleThrottling: true,
    });
    expect(resolveWebGLDevicePolicy('TABLET_LANDSCAPE', true)).toEqual({
      isTablet: true,
      powerPreference: 'default',
      antialias: false,
      shadowMapEnabled: false,
      maxPixelRatio: 1,
      resizeDebounceMs: TABLET_RESIZE_DEBOUNCE_MS,
      enableIdleThrottling: true,
    });
  });

  it('detects edge swipe guard zone boundaries accurately', () => {
    const width = 1024;
    expect(isInEdgeSwipeGuardZone(0, width)).toBe(true);
    expect(isInEdgeSwipeGuardZone(24, width)).toBe(true);
    expect(isInEdgeSwipeGuardZone(25, width)).toBe(false);
    expect(isInEdgeSwipeGuardZone(width - 25, width)).toBe(false);
    expect(isInEdgeSwipeGuardZone(width - 24, width)).toBe(true);
    expect(isInEdgeSwipeGuardZone(width, width)).toBe(true);
  });
});

describe('Phase 4: Apple Pencil Scribble hotkey safety', () => {
  it('ignores keyboard events missing key or with empty key without throwing', () => {
    const preventDefault = vi.fn();
    expect(() => handleGlobalKeyDown({ key: undefined, preventDefault })).not.toThrow();
    expect(() => handleGlobalKeyDown({ key: '', preventDefault })).not.toThrow();
    expect(() => handleGlobalKeyDown({ preventDefault })).not.toThrow();
    expect(preventDefault).not.toHaveBeenCalled();
  });
});

describe('Phase 4: ShellSandboxPool tablet single-slot lazy recycling', () => {
  it('spawns only 1 worker without standby, recycles after job, and reuses cached module', async () => {
    const spawned: Array<ReturnType<typeof createFakeWorker>> = [];
    const initFromModule = vi.fn(async (_mod: WebAssembly.Module) => true);
    const runShellSolidV2 = vi.fn(async (req: ShellSandboxRunRequest) =>
      makeShellSuccessResponse(req)
    );

    const fakeModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);

    const pool = new ShellSandboxPool({
      disableStandby: true,
      recycleAfterJob: true,
      createSandboxWorker: () => {
        const fake = createFakeWorker();
        spawned.push(fake);
        return fake.worker;
      },
      wrapSandboxWorker: () =>
        ({
          initFromModule,
          runShellSolidV2,
        }) as unknown as Comlink.Remote<ShellSandboxWorkerAPI>,
    });

    const ok = await pool.configureAndPrewarm({ wasmModule: fakeModule });
    expect(ok).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(pool.getStats().hasStandby).toBe(false);
    expect(pool.getStats().hasActive).toBe(true);
    expect(pool.getStats().disableStandby).toBe(true);
    expect(pool.getStats().recycleAfterJob).toBe(true);

    const resp1 = await pool.executeShell(makeSampleShellRequest('shell-1'));
    expect(resp1.ok).toBe(true);
    expect(spawned).toHaveLength(1);
    expect(spawned[0].terminated()).toBe(true);
    expect(pool.getStats().hasActive).toBe(false);
    expect(pool.getStats().hasStandby).toBe(false);
    expect(pool.getStats().postJobRecycleCount).toBe(1);
    expect(pool.getStats().moduleCacheHits).toBe(1);

    const resp2 = await pool.executeShell(makeSampleShellRequest('shell-2'));
    expect(resp2.ok).toBe(true);
    expect(spawned).toHaveLength(2);
    expect(spawned[1].terminated()).toBe(true);
    expect(pool.getStats().hasActive).toBe(false);
    expect(pool.getStats().hasStandby).toBe(false);
    expect(pool.getStats().postJobRecycleCount).toBe(2);
    expect(pool.getStats().moduleCacheHits).toBe(2);
    expect(initFromModule).toHaveBeenCalledTimes(2);
    expect(initFromModule.mock.calls[0][0]).toBe(fakeModule);
    expect(initFromModule.mock.calls[1][0]).toBe(fakeModule);

    pool.dispose();
  });
});

describe('Phase 4: WorkerPool tablet memory profile governance', () => {
  it('preserves desktop 512MB/128MB defaults when profile is omitted', () => {
    const pool = new WorkerPool();
    expect(pool.getMemoryProfile()).toBe('DESKTOP');
    expect(pool.getHighWatermarkBytes()).toBe(DEFAULT_CAD_MEMORY_HIGH_WATERMARK_BYTES);
    expect(pool.getNewDocRecycleThresholdBytes()).toBe(NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES);
    pool.terminateAll();
  });

  it('uses 256MB/64MB watermarks in TABLET profile and refuses standby CAD prewarm', async () => {
    let cadSpawnCount = 0;
    const pool = new WorkerPool({
      memoryProfile: 'TABLET',
      createCADWorker: () => {
        cadSpawnCount += 1;
        return createFakeWorker().worker;
      },
      wrapWorker: () =>
        ({
          initKernel: vi.fn(async () => true),
          disposeAll: vi.fn(async () => undefined),
        }) as unknown as Comlink.Remote<CADWorkerAPI>,
    });

    expect(pool.getMemoryProfile()).toBe('TABLET');
    expect(pool.getHighWatermarkBytes()).toBe(TABLET_CAD_MEMORY_HIGH_WATERMARK_BYTES);
    expect(pool.getHighWatermarkBytes()).toBe(256 * 1024 * 1024);
    expect(pool.getNewDocRecycleThresholdBytes()).toBe(TABLET_NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES);
    expect(pool.getNewDocRecycleThresholdBytes()).toBe(64 * 1024 * 1024);

    const prewarmResult = await pool.prewarmStandbyCADWorker();
    expect(prewarmResult).toBe(false);
    expect(pool.hasStandbyCADWorker()).toBe(false);
    expect(cadSpawnCount).toBe(0);

    pool.terminateAll();
  });

  it('releases standby CAD worker and idle shell sandbox slots on handleVisibilityHidden', async () => {
    const cadWorkers: Array<ReturnType<typeof createFakeWorker>> = [];
    const sandboxWorkers: Array<ReturnType<typeof createFakeWorker>> = [];
    const fakeModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);

    const pool = new WorkerPool({
      memoryProfile: 'DESKTOP',
      createCADWorker: () => {
        const fake = createFakeWorker();
        cadWorkers.push(fake);
        return fake.worker;
      },
      wrapWorker: () =>
        ({
          initKernel: vi.fn(async () => true),
          disposeAll: vi.fn(async () => undefined),
        }) as unknown as Comlink.Remote<CADWorkerAPI>,
      createShellSandboxWorker: () => {
        const fake = createFakeWorker();
        sandboxWorkers.push(fake);
        return fake.worker;
      },
      wrapShellSandboxWorker: () =>
        ({
          initFromModule: vi.fn(async () => true),
          runShellSolidV2: vi.fn(async (req: ShellSandboxRunRequest) =>
            makeShellSuccessResponse(req)
          ),
        }) as unknown as Comlink.Remote<ShellSandboxWorkerAPI>,
    });

    // 桌機模式預熱 standby CAD 與雙槽抽殼沙盒
    expect(await pool.prewarmStandbyCADWorker(MINIMAL_WASM_BYTES.buffer.slice(0))).toBe(true);
    expect(pool.hasStandbyCADWorker()).toBe(true);
    expect(await pool.prewarmShellSandbox({ wasmModule: fakeModule })).toBe(true);
    expect(pool.getShellSandboxLifecycleStats().hasActiveSlot).toBe(true);
    expect(pool.getShellSandboxLifecycleStats().hasStandbySlot).toBe(true);

    const res = await pool.handleVisibilityHidden();
    expect(res.terminatedStandbyCad).toBe(true);
    expect(res.releasedSandboxSlots).toBe(2);
    expect(res.recycledCad).toBe(false);
    expect(pool.hasStandbyCADWorker()).toBe(false);
    expect(pool.getShellSandboxLifecycleStats().hasActiveSlot).toBe(false);
    expect(pool.getShellSandboxLifecycleStats().hasStandbySlot).toBe(false);
    expect(cadWorkers[0].terminated()).toBe(true);
    expect(sandboxWorkers.every((w) => w.terminated())).toBe(true);

    pool.terminateAll();
  });

  it('switches desktop pool to tablet policy and terminates standby slots immediately', async () => {
    const fakeModule = await WebAssembly.compile(MINIMAL_WASM_BYTES);
    const pool = new WorkerPool({
      createCADWorker: () => createFakeWorker().worker,
      wrapWorker: () =>
        ({
          initKernel: vi.fn(async () => true),
          disposeAll: vi.fn(async () => undefined),
        }) as unknown as Comlink.Remote<CADWorkerAPI>,
      createShellSandboxWorker: () => createFakeWorker().worker,
      wrapShellSandboxWorker: () =>
        ({
          initFromModule: vi.fn(async () => true),
          runShellSolidV2: vi.fn(async (req: ShellSandboxRunRequest) =>
            makeShellSuccessResponse(req)
          ),
        }) as unknown as Comlink.Remote<ShellSandboxWorkerAPI>,
    });

    await pool.prewarmStandbyCADWorker(MINIMAL_WASM_BYTES.buffer.slice(0));
    await pool.prewarmShellSandbox({ wasmModule: fakeModule });
    expect(pool.hasStandbyCADWorker()).toBe(true);
    expect(pool.getShellSandboxLifecycleStats().hasStandbySlot).toBe(true);

    pool.setMemoryProfile('TABLET');
    expect(pool.getHighWatermarkBytes()).toBe(TABLET_CAD_MEMORY_HIGH_WATERMARK_BYTES);
    expect(pool.getNewDocRecycleThresholdBytes()).toBe(TABLET_NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES);
    expect(pool.hasStandbyCADWorker()).toBe(false);
    expect(pool.getShellSandboxLifecycleStats().hasStandbySlot).toBe(false);
    const sandboxStats = pool.getShellSandboxPool()?.getStats();
    expect(sandboxStats?.disableStandby).toBe(true);
    expect(sandboxStats?.recycleAfterJob).toBe(true);

    pool.terminateAll();
  });
});

describe('Phase 4: PWA manifest & binary PNG icons', () => {
  const publicDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../public');

  it('provides a valid standalone manifest with relative URLs and icons', () => {
    const manifestPath = path.join(publicDir, 'manifest.webmanifest');
    expect(fs.existsSync(manifestPath)).toBe(true);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      orientation: string;
      background_color: string;
      theme_color: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };

    expect(manifest.name).toBe('FreeWebCad');
    expect(manifest.short_name).toBe('FreeWebCad');
    expect(manifest.start_url).toBe('./');
    expect(manifest.scope).toBe('./');
    expect(manifest.display).toBe('standalone');
    expect(manifest.orientation).toBe('any');
    expect(manifest.background_color).toBe('#0f172a');
    expect(manifest.theme_color).toBe('#0f172a');

    const iconSrcs = manifest.icons.map((i) => i.src);
    expect(iconSrcs).toContain('./icons/icon-192.png');
    expect(iconSrcs).toContain('./icons/icon-512.png');
    expect(iconSrcs).toContain('./icons/icon.svg');
  });

  it('provides valid binary PNG files with expected magic bytes and dimensions', () => {
    const cases: Array<{ file: string; size: number }> = [
      { file: 'icon-192.png', size: 192 },
      { file: 'icon-512.png', size: 512 },
    ];

    for (const { file, size } of cases) {
      const iconPath = path.join(publicDir, 'icons', file);
      expect(fs.existsSync(iconPath)).toBe(true);
      const buf = fs.readFileSync(iconPath);
      expect(buf.length).toBeGreaterThan(24);
      // PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A
      expect(buf[0]).toBe(0x89);
      expect(buf[1]).toBe(0x50);
      expect(buf[2]).toBe(0x4e);
      expect(buf[3]).toBe(0x47);
      // IHDR width & height (big-endian uint32 at offsets 16 and 20)
      expect(buf.readUInt32BE(16)).toBe(size);
      expect(buf.readUInt32BE(20)).toBe(size);
    }

    const svgPath = path.join(publicDir, 'icons', 'icon.svg');
    expect(fs.existsSync(svgPath)).toBe(true);
    expect(fs.readFileSync(svgPath, 'utf-8')).toContain('<svg');
  });
});
