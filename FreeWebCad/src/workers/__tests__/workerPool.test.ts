import { describe, it, expect, vi, afterEach } from 'vitest';
import * as Comlink from 'comlink';
import { WorkerPool, resolveOccBasePath } from '../workerPool';
import type { DocumentTree } from '../../types/document';
import type {
  CADWorkerAPI,
  DAGRecomputeMetadata,
  ShellSandboxInputPayload,
  ShellSandboxRunResponse,
  ShellSandboxWorkerAPI,
  TransferableMeshPayload,
  WorkerMemoryTelemetry,
} from '../../types/worker-rpc';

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

describe('WorkerPool recomputeDocumentWithMetadata atomic metadata & sandbox telemetry', () => {
  const makeTestMesh = (featureId: string): TransferableMeshPayload => ({
    featureId,
    bodyKind: 'SOLID',
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 10, z: 10 },
    },
    facePositions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 1, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
  });

  const makeTestDoc = (withShell: boolean): DocumentTree => ({
    id: withShell ? 'doc-shell' : 'doc-atomic',
    name: withShell ? 'ShellPart' : 'AtomicPart',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body1',
        tipFeatureId: withShell ? 'shell-1' : 'pad-1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        features: withShell
          ? [
              {
                id: 'pad-1',
                name: 'Pad1',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sketch-1',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              },
              {
                id: 'shell-1',
                name: 'Shell1',
                type: 'THICK_SOLID',
                isVisible: true,
                isSuppressed: false,
                thickness: 1.5,
                openingFaces: [],
              },
            ]
          : [
              {
                id: 'pad-1',
                name: 'Pad1',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sketch-1',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              },
            ],
      },
    ],
  });

  it('fetches metadata from the same active worker before high-watermark recycle and uses replacement proxy afterwards', async () => {
    const callLog: string[] = [];
    const remotes = new Map<Worker, Comlink.Remote<CADWorkerAPI>>();
    const metaMocks: Array<ReturnType<typeof vi.fn<() => Promise<DAGRecomputeMetadata | null>>>> =
      [];
    const terminateMocks: Array<ReturnType<typeof vi.fn<() => void>>> = [];
    let workerSeq = 0;

    const createCADWorker = (): Worker => {
      const id = ++workerSeq;
      const terminateMock = vi.fn(() => {
        callLog.push(`w${id}:terminate`);
      });
      terminateMocks.push(terminateMock);

      const worker = {
        postMessage: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        terminate: terminateMock,
        onerror: null,
      } as unknown as Worker;

      const getMetaMock = vi.fn(async (): Promise<DAGRecomputeMetadata | null> => {
        callLog.push(`w${id}:getLastRecomputeMetadata`);
        return {
          bodyId: 'body-1',
          tipFeatureId: id === 1 ? 'pad_w1' : 'pad_w2',
          repairedFeatures: [],
          featureErrors: {},
          recomputeVersion: id === 1 ? 7 : 8,
          isGeometryStale: false,
        };
      });
      metaMocks.push(getMetaMock);

      const remote = {
        initKernel: vi.fn(async () => {
          callLog.push(`w${id}:initKernel`);
          return true;
        }),
        recomputeDocument: vi.fn(async () => {
          callLog.push(`w${id}:recomputeDocument`);
          return [makeTestMesh(id === 1 ? 'pad_w1' : 'pad_w2')];
        }),
        rehydrateDocument: vi.fn(async () => {
          callLog.push(`w${id}:rehydrateDocument`);
          return [makeTestMesh(id === 1 ? 'pad_w1' : 'pad_w2')];
        }),
        getLastRecomputeMetadata: getMetaMock,
        getMemoryTelemetry: vi.fn(
          async (): Promise<WorkerMemoryTelemetry> => {
            callLog.push(`w${id}:getMemoryTelemetry`);
            return {
              wasmHeapBytes: id === 1 ? 64 * 1024 * 1024 : 8 * 1024 * 1024,
              cachedShapeCount: 2,
              solidRegistryCount: 1,
              recomputeCount: 1,
            };
          }
        ),
        [Comlink.releaseProxy]: vi.fn(),
      } as unknown as Comlink.Remote<CADWorkerAPI>;

      remotes.set(worker, remote);
      return worker;
    };

    const pool = new WorkerPool({
      createCADWorker,
      wrapWorker: (w) => remotes.get(w)!,
      memoryHighWatermarkBytes: 50 * 1024 * 1024,
      shellSandboxEnabled: false,
    });

    await pool.initCADKernel(new Uint8Array([1, 2, 3]).buffer);
    const doc = makeTestDoc(false);

    // First round triggers recycle right after metadata is fetched on worker #1
    const first = await pool.recomputeDocumentWithMetadata(doc);
    expect(first.payloads.map((p) => p.featureId)).toEqual(['pad_w1']);
    expect(first.metadata?.tipFeatureId).toBe('pad_w1');
    expect(first.metadata?.recomputeVersion).toBe(7);
    expect(pool.getRecycleCount()).toBe(1);
    expect(metaMocks[0]).toHaveBeenCalledTimes(1);
    expect(terminateMocks[0]).toHaveBeenCalledTimes(1);

    const metaIdx = callLog.indexOf('w1:getLastRecomputeMetadata');
    const telemetryIdx = callLog.indexOf('w1:getMemoryTelemetry');
    const termIdx = callLog.indexOf('w1:terminate');
    expect(metaIdx).toBeGreaterThan(callLog.indexOf('w1:recomputeDocument'));
    expect(metaIdx).toBeLessThan(telemetryIdx);
    expect(telemetryIdx).toBeLessThan(termIdx);

    // Subsequent round must execute strictly on replacement worker #2
    const second = await pool.recomputeDocumentWithMetadata(doc);
    expect(second.payloads.map((p) => p.featureId)).toEqual(['pad_w2']);
    expect(second.metadata?.tipFeatureId).toBe('pad_w2');
    expect(second.metadata?.recomputeVersion).toBe(8);
    expect(metaMocks[0]).toHaveBeenCalledTimes(1);
    expect(metaMocks[1]).toHaveBeenCalledTimes(1);

    pool.terminateAll();
  });

  it('collects shellSandboxTelemetry and injects sandbox timeout failure before recomputeDocument', async () => {
    const injectMock = vi.fn(
      async (
        _featureId: string,
        _fingerprint: string,
        _buf: ArrayBuffer | null,
        _format: string,
        _error?: string
      ) => {}
    );
    const prepareMock = vi.fn(
      async (): Promise<ShellSandboxInputPayload> => ({
        featureId: 'shell-1',
        fingerprint: 'fp-shell-1',
        shapeBuffer: new Uint8Array([1, 2, 3, 4]).buffer,
        format: 'BINTOOLS',
        openingFaceIndices: [0],
        signedOffset: -1.5,
        closingTolerance: 1e-4,
        hasFaceOverrides: false,
      })
    );

    const cadOrder: string[] = [];
    const cadWorker = {
      postMessage: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      terminate: vi.fn(),
      onerror: null,
    } as unknown as Worker;

    const cadRemote = {
      initKernel: vi.fn(async () => true),
      prepareShellSandboxInput: vi.fn(async () => {
        cadOrder.push('prepare');
        return prepareMock();
      }),
      injectPrecomputedShellResult: vi.fn(
        async (
          fid: string,
          fp: string,
          buf: ArrayBuffer | null,
          fmt: string,
          err?: string
        ) => {
          cadOrder.push('inject');
          await injectMock(fid, fp, buf, fmt, err);
        }
      ),
      recomputeDocument: vi.fn(async () => {
        cadOrder.push('recompute');
        return [makeTestMesh('pad-1')];
      }),
      rehydrateDocument: vi.fn(async () => [makeTestMesh('pad-1')]),
      getLastRecomputeMetadata: vi.fn(async (): Promise<DAGRecomputeMetadata> => {
        cadOrder.push('meta');
        return {
          bodyId: 'body-1',
          tipFeatureId: 'pad-1',
          repairedFeatures: [],
          featureErrors: { 'shell-1': 'EXEC_TIMEOUT' },
          recomputeVersion: 1,
          isGeometryStale: true,
        };
      }),
      getMemoryTelemetry: vi.fn(
        async (): Promise<WorkerMemoryTelemetry> => ({
          wasmHeapBytes: 1024,
          cachedShapeCount: 1,
          solidRegistryCount: 1,
          recomputeCount: 1,
        })
      ),
      [Comlink.releaseProxy]: vi.fn(),
    } as unknown as Comlink.Remote<CADWorkerAPI>;

    const sandboxRemotes = new Map<Worker, Comlink.Remote<ShellSandboxWorkerAPI>>();
    const createShellSandboxWorker = (): Worker => {
      const worker = {
        postMessage: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        terminate: vi.fn(),
        onerror: null,
      } as unknown as Worker;
      const remote = {
        initFromModule: vi.fn(async () => true),
        initFromBinary: vi.fn(async () => true),
        runShellSolidV2: vi.fn(
          async (): Promise<ShellSandboxRunResponse> => ({
            ok: false,
            timedOut: true,
            failureReason: 'EXEC_TIMEOUT',
            statusCode: -1,
            riskFlags: 0,
            totalMs: 33,
            format: 'BINTOOLS',
            errorMessage: 'Shell timed out in sandbox',
            phaseTimings: {
              initMs: 1,
              queueWaitMs: 2,
              execMs: 30,
              totalMs: 33,
            },
          })
        ),
        [Comlink.releaseProxy]: vi.fn(),
      } as unknown as Comlink.Remote<ShellSandboxWorkerAPI>;
      sandboxRemotes.set(worker, remote);
      return worker;
    };

    const pool = new WorkerPool({
      createCADWorker: () => cadWorker,
      wrapWorker: () => cadRemote,
      createShellSandboxWorker,
      wrapShellSandboxWorker: (w) => sandboxRemotes.get(w)!,
      shellSandboxEnabled: true,
      memoryHighWatermarkBytes: 50 * 1024 * 1024,
    });

    await pool.initCADKernel(new Uint8Array([9, 8, 7]).buffer);
    await pool.prewarmShellSandbox({ wasmBinary: new Uint8Array([9, 8, 7]).buffer });

    const doc = makeTestDoc(true);
    const result = await pool.recomputeDocumentWithMetadata(doc);

    expect(cadOrder).toEqual(['prepare', 'inject', 'recompute', 'meta']);
    expect(injectMock).toHaveBeenCalledWith(
      'shell-1',
      'fp-shell-1',
      null,
      'BINTOOLS',
      'Shell timed out in sandbox'
    );
    expect(result.shellSandboxTelemetry).toHaveLength(1);
    const telemetryEntry = result.shellSandboxTelemetry?.[0];
    expect(telemetryEntry).toMatchObject({
      featureId: 'shell-1',
      runCount: 1,
      ok: false,
      timedOut: true,
      failureReason: 'EXEC_TIMEOUT',
      errorMessage: 'Shell timed out in sandbox',
      totalMs: 33,
    });
    expect(telemetryEntry?.phaseTimings).toBeDefined();
    expect(telemetryEntry?.phaseTimings?.initMs).toBeGreaterThanOrEqual(0);
    expect(telemetryEntry?.phaseTimings?.queueWaitMs).toBeGreaterThanOrEqual(0);
    expect(telemetryEntry?.phaseTimings?.execMs).toBeGreaterThanOrEqual(0);
    expect(telemetryEntry?.phaseTimings?.totalMs).toBeGreaterThanOrEqual(0);
    expect(result.metadata?.featureErrors?.['shell-1']).toBe('EXEC_TIMEOUT');

    // Verify recycleCADWorker handles active THICK_SOLID doc cleanly via extension hook
    const recycled = await pool.recycleCADWorker(doc);
    expect(recycled).toBe(true);

    pool.terminateAll();
  });
});
