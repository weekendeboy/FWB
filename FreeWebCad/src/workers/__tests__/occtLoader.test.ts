import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  downloadAndStitchWasm,
  ensureGlueScriptLoaded,
  initOCCT,
  isOCCTLoaded,
  getOC,
  resetOCCTForTesting,
  OCCManifest,
} from '../cad/OCCTLoader';
import { OpenCascadeInstance } from '../../types/occ';

describe('OCCTLoader Chunked WASM Reassembly & Initialization', () => {
  beforeEach(() => {
    resetOCCTForTesting();
    delete (globalThis as unknown as { initOpenCascade?: unknown }).initOpenCascade;
  });

  it('correctly stitches multi-part binary streams into a single Uint8Array buffer', async () => {
    // 建立 4 個分塊資料
    const part0 = new Uint8Array([1, 2, 3]);
    const part1 = new Uint8Array([4, 5]);
    const part2 = new Uint8Array([6, 7, 8, 9]);
    const part3 = new Uint8Array([10]);
    const totalExpectedSize = 3 + 2 + 4 + 1; // 10 bytes

    const manifest: OCCManifest = {
      totalSize: totalExpectedSize,
      parts: [
        'opencascade.wasm.part0.bin',
        'opencascade.wasm.part1.bin',
        'opencascade.wasm.part2.bin',
        'opencascade.wasm.part3.bin',
      ],
    };

    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => manifest,
        };
      }
      if (url.endsWith('part0.bin')) {
        return { ok: true, status: 200, arrayBuffer: async () => part0.buffer };
      }
      if (url.endsWith('part1.bin')) {
        return { ok: true, status: 200, arrayBuffer: async () => part1.buffer };
      }
      if (url.endsWith('part2.bin')) {
        return { ok: true, status: 200, arrayBuffer: async () => part2.buffer };
      }
      if (url.endsWith('part3.bin')) {
        return { ok: true, status: 200, arrayBuffer: async () => part3.buffer };
      }
      return { ok: false, status: 404, statusText: 'Not Found' };
    });

    const progressReports: number[] = [];
    const buffer = await downloadAndStitchWasm({
      basePath: '/occ/',
      fetchFn: mockFetch as unknown as typeof fetch,
      onProgress: (p: number) => progressReports.push(p),
    });

    expect(buffer.byteLength).toBe(totalExpectedSize);
    const stitchedBytes = new Uint8Array(buffer);
    expect(Array.from(stitchedBytes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    // 驗證進度回調被觸發
    expect(progressReports.length).toBeGreaterThan(0);
    expect(progressReports[0]).toBe(0);
    expect(progressReports[progressReports.length - 1]).toBe(80);
  });

  it('uses default basePath ${import.meta.env?.BASE_URL ?? "/"}occ/ when basePath is not specified', async () => {
    const manifest: OCCManifest = { totalSize: 1, parts: ['part0.bin'] };
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/manifest.json')) {
        return { ok: true, status: 200, json: async () => manifest };
      }
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([42]).buffer };
    });

    const expectedDefaultBasePath = `${import.meta.env?.BASE_URL ?? '/'}occ/`.replace(/\/$/, '');

    await downloadAndStitchWasm({
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(mockFetch).toHaveBeenCalledWith(`${expectedDefaultBasePath}/manifest.json`);
    expect(mockFetch).toHaveBeenCalledWith(`${expectedDefaultBasePath}/part0.bin`);
  });

  it('respects explicitly provided custom basePath', async () => {
    const customBase = 'https://assets.mycad.org/custom-occ/';
    const manifest: OCCManifest = { totalSize: 1, parts: ['part0.bin'] };
    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/manifest.json')) {
        return { ok: true, status: 200, json: async () => manifest };
      }
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([42]).buffer };
    });

    await downloadAndStitchWasm({
      basePath: customBase,
      fetchFn: mockFetch as unknown as typeof fetch,
    });

    expect(mockFetch).toHaveBeenCalledWith('https://assets.mycad.org/custom-occ/manifest.json');
    expect(mockFetch).toHaveBeenCalledWith('https://assets.mycad.org/custom-occ/part0.bin');
  });

  it('throws descriptive error if manifest.json cannot be fetched', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
    });

    await expect(
      downloadAndStitchWasm({
        basePath: '/occ/',
        fetchFn: mockFetch as unknown as typeof fetch,
      })
    ).rejects.toThrow('Failed to load manifest.json');
  });

  it('throws error if a WASM part binary fails to download', async () => {
    const manifest: OCCManifest = {
      totalSize: 100,
      parts: ['part0.bin'],
    };

    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/manifest.json')) {
        return { ok: true, status: 200, json: async () => manifest };
      }
      return { ok: false, status: 500, statusText: 'Internal Server Error' };
    });

    await expect(
      downloadAndStitchWasm({
        basePath: '/occ/',
        fetchFn: mockFetch as unknown as typeof fetch,
      })
    ).rejects.toThrow('Failed to download WASM part "part0.bin"');
  });

  it('throws error if stitched size does not match manifest.totalSize', async () => {
    const manifest: OCCManifest = {
      totalSize: 20, // 宣稱 20 bytes，但分塊只提供 5 bytes
      parts: ['part0.bin'],
    };

    const mockFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/manifest.json')) {
        return { ok: true, status: 200, json: async () => manifest };
      }
      return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4, 5]).buffer };
    });

    await expect(
      downloadAndStitchWasm({
        basePath: '/occ/',
        fetchFn: mockFetch as unknown as typeof fetch,
      })
    ).rejects.toThrow('Stitched WASM binary size mismatch');
  });

  it('ensureGlueScriptLoaded defines self.initOpenCascade via fetch fallback', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => `self.initOpenCascade = function() { return { ready: Promise.resolve({ mocked: true }) }; };`,
    });

    await ensureGlueScriptLoaded('/occ/', mockFetch as unknown as typeof fetch);

    const globalObj = globalThis as unknown as { initOpenCascade?: unknown };
    expect(typeof globalObj.initOpenCascade).toBe('function');
  });

  it('initOCCT instantiates OpenCASCADE with provided binary buffer and caches instance', async () => {
    const mockInstance = {
      mockedKernel: true,
    } as unknown as OpenCascadeInstance;

    (globalThis as unknown as { initOpenCascade: unknown }).initOpenCascade = vi.fn().mockReturnValue({
      ready: Promise.resolve(mockInstance),
    });

    expect(isOCCTLoaded()).toBe(false);

    const dummyBinary = new Uint8Array([0, 97, 115, 109]).buffer;
    const progressList: number[] = [];

    const oc = await initOCCT(dummyBinary, {
      onProgress: (p: number) => progressList.push(p),
    });

    expect(oc).toBe(mockInstance);
    expect(isOCCTLoaded()).toBe(true);
    expect(getOC()).toBe(mockInstance);
    expect(progressList).toContain(100);

    // 二次呼叫時直接自快取回傳，不重複初始化
    const cached = await initOCCT();
    expect(cached).toBe(mockInstance);
  });
});
