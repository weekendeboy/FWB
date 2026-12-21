import { describe, it, expect, vi, afterEach } from 'vitest';
import { WorkerPool, resolveOccBasePath } from '../workerPool';

describe('WorkerPool Web Worker Lifecycle & Management', () => {
  it('manages CAD Worker lifecycle and error listeners', () => {
    const mockWorker = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null as ((e: ErrorEvent) => void) | null,
    } as unknown as Worker;

    const pool = new WorkerPool({
      createCADWorker: () => mockWorker,
      createSketchWorker: () => mockWorker,
    });

    expect(pool.isCADReady()).toBe(false);

    const cadRemote = pool.getCADWorker();
    expect(cadRemote).toBeDefined();

    const errorHandler = vi.fn();
    const unsubscribe = pool.onCADError(errorHandler);

    // 觸發 onerror
    const errorEvent = { type: 'error', message: 'Worker crash' } as unknown as ErrorEvent;
    mockWorker.onerror?.(errorEvent);
    expect(errorHandler).toHaveBeenCalledWith(errorEvent);

    unsubscribe();
    mockWorker.onerror?.(errorEvent);
    expect(errorHandler).toHaveBeenCalledTimes(1);

    pool.terminateCADWorker();
    expect(mockWorker.terminate).toHaveBeenCalled();
    expect(pool.isCADReady()).toBe(false);
  });

  it('manages Sketch Worker lifecycle', () => {
    const mockWorker = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null as ((e: ErrorEvent) => void) | null,
    } as unknown as Worker;

    const pool = new WorkerPool({
      createSketchWorker: () => mockWorker,
    });

    expect(pool.isSketchReady()).toBe(false);

    const sketchRemote = pool.getSketchWorker();
    expect(sketchRemote).toBeDefined();
    expect(pool.isSketchReady()).toBe(true);

    pool.terminateSketchWorker();
    expect(mockWorker.terminate).toHaveBeenCalled();
    expect(pool.isSketchReady()).toBe(false);
  });

  it('terminateAll terminates both CAD and Sketch workers', () => {
    const mockCAD = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null,
    } as unknown as Worker;

    const mockSketch = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null,
    } as unknown as Worker;

    const pool = new WorkerPool({
      createCADWorker: () => mockCAD,
      createSketchWorker: () => mockSketch,
    });

    pool.getCADWorker();
    pool.getSketchWorker();

    pool.terminateAll();
    expect(mockCAD.terminate).toHaveBeenCalledTimes(1);
    expect(mockSketch.terminate).toHaveBeenCalledTimes(1);
  });
});

describe('WorkerPool OCC BASE_URL resolution & manifest loading', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    { baseUrl: '/', expectedBase: '/occ' },
    { baseUrl: '/FWB/', expectedBase: '/FWB/occ' },
    { baseUrl: '/FWB', expectedBase: '/FWB/occ' },
  ])(
    'fetches manifest.json and part chunks under $expectedBase for BASE_URL="$baseUrl"',
    async ({ baseUrl, expectedBase }) => {
      vi.stubEnv('BASE_URL', baseUrl);
      expect(resolveOccBasePath()).toBe(expectedBase);

      const partBytes = new Uint8Array([0x00, 0x61, 0x73, 0x6d]);
      const mockFetch = vi.fn(async (url: string) => {
        if (url === `${expectedBase}/manifest.json`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              totalSize: partBytes.byteLength,
              parts: ['opencascade.wasm.part0.bin'],
            }),
          };
        }
        if (url === `${expectedBase}/opencascade.wasm.part0.bin`) {
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => partBytes.slice().buffer,
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      });
      vi.stubGlobal('fetch', mockFetch);
      const fakeModule = {} as WebAssembly.Module;
      const compileSpy = vi.spyOn(WebAssembly, 'compile').mockResolvedValue(fakeModule);

      const pool = new WorkerPool();
      const loaded = await (
        pool as unknown as {
          loadAndCompileBrowserWasmModule: () => Promise<WebAssembly.Module | null>;
        }
      ).loadAndCompileBrowserWasmModule();

      expect(loaded).toBe(fakeModule);
      expect(mockFetch).toHaveBeenCalledWith(`${expectedBase}/manifest.json`);
      expect(mockFetch).toHaveBeenCalledWith(`${expectedBase}/opencascade.wasm.part0.bin`);
      expect(compileSpy).toHaveBeenCalledTimes(1);
    }
  );

  it('logs a warning with URL and status instead of silently returning null on manifest 404', async () => {
    vi.stubEnv('BASE_URL', '/FWB/');
    const mockFetch = vi.fn(async () => ({ ok: false, status: 404 }));
    vi.stubGlobal('fetch', mockFetch);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pool = new WorkerPool();
    const loaded = await (
      pool as unknown as {
        loadAndCompileBrowserWasmModule: () => Promise<WebAssembly.Module | null>;
      }
    ).loadAndCompileBrowserWasmModule();

    expect(loaded).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(
      '[WorkerPool] Failed to fetch OCC manifest from "/FWB/occ/manifest.json": 404'
    );
  });
});
