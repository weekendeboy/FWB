import { describe, expect, it, vi } from 'vitest';
import type * as Comlink from 'comlink';
import {
  NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES,
  WorkerPool,
} from '../workerPool';
import {
  removeOverrideFaceFromDrafts,
  type ShellOverrideDraft,
} from '../../ui/LeftPanel/ShellPropertyManager';
import type { CADWorkerAPI, TransferableMeshPayload } from '../../types/worker-rpc';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { DocumentTree } from '../../types/document';

function makeFaceRef(localIndex: number): TopoSubShapeRef {
  return {
    persistentId: `fillet-1:Face:${localIndex}`,
    sourceFeatureId: 'fillet-1',
    subType: 'FACE',
    localIndex,
    fingerprint: {
      surfaceType: 'PLANE',
      areaOrLength: 100,
      centroid: { x: localIndex, y: 0, z: 0 },
      normalOrDirection: { x: 0, y: -1, z: 0 },
      adjacentSubShapeHashes: [],
    },
  };
}

function makeEmptyPayload(featureId: string): TransferableMeshPayload {
  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    facePositions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array(0),
    edgeIdMap: new Uint32Array(0),
    vertexPositions: new Float32Array(0),
  };
}

function makeDoc(id: string): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body1',
        tipFeatureId: null,
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        features: [],
      },
    ],
  };
}

interface FakeCADWorkerRecord {
  id: number;
  disposeAll: ReturnType<typeof vi.fn<() => Promise<void>>>;
  getMemoryTelemetry: ReturnType<typeof vi.fn>;
  initKernel: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  loadStepStream: ReturnType<typeof vi.fn<(id: string, buf: ArrayBuffer) => Promise<TransferableMeshPayload>>>;
  rehydrateDocument: ReturnType<typeof vi.fn>;
  setShellSandboxEnforced: ReturnType<typeof vi.fn>;
  terminated: boolean;
}

function createFakeWorkerHarness(heapBytesByWorkerId: (id: number) => number) {
  const workers: FakeCADWorkerRecord[] = [];
  const workerByInstance = new WeakMap<Worker, FakeCADWorkerRecord>();

  const pool = new WorkerPool({
    shellSandboxEnabled: false,
    createCADWorker: () => {
      const id = workers.length + 1;
      const rec: FakeCADWorkerRecord = {
        id,
        disposeAll: vi.fn(async () => {}),
        getMemoryTelemetry: vi.fn(async () => ({
          wasmHeapBytes: heapBytesByWorkerId(id),
          cachedShapeCount: 0,
          solidRegistryCount: 0,
          recomputeCount: 0,
        })),
        initKernel: vi.fn(async () => true),
        loadStepStream: vi.fn(async (featureId: string) => makeEmptyPayload(`${featureId}-w${id}`)),
        rehydrateDocument: vi.fn(async () => []),
        setShellSandboxEnforced: vi.fn(async () => {}),
        terminated: false,
      };
      const fakeInstance = {
        terminate: vi.fn(() => {
          rec.terminated = true;
        }),
        onmessage: null,
        onerror: null,
      } as unknown as Worker;
      workers.push(rec);
      workerByInstance.set(fakeInstance, rec);
      return fakeInstance;
    },
    wrapWorker: (instance) => {
      const rec = workerByInstance.get(instance)!;
      return {
        initKernel: rec.initKernel,
        disposeAll: rec.disposeAll,
        getMemoryTelemetry: rec.getMemoryTelemetry,
        loadStepStream: rec.loadStepStream,
        rehydrateDocument: rec.rehydrateDocument,
        setShellSandboxEnforced: rec.setShellSandboxEnforced,
        [Symbol.for('comlink.releaseProxy')]: () => {},
      } as unknown as Comlink.Remote<CADWorkerAPI>;
    },
  });

  return { pool, workers };
}

describe('Wave 3B baseline fixes', () => {
  it('removeOverrideFaceFromDrafts removes only the targeted face and preserves remaining faces synchronously', () => {
    const initial: ShellOverrideDraft[] = [
      {
        id: 'ov-1',
        thicknessExpr: '5',
        faces: [makeFaceRef(10), makeFaceRef(4), makeFaceRef(2)],
      },
      {
        id: 'ov-2',
        thicknessExpr: '4',
        faces: [makeFaceRef(7)],
      },
    ];

    const activeRemoval = removeOverrideFaceFromDrafts(
      initial,
      'ov-1',
      'fillet-1:Face:4',
      { kind: 'OVERRIDE', id: 'ov-1' }
    );
    expect(activeRemoval.nextOverrides[0].faces.map((f) => f.localIndex)).toEqual([10, 2]);
    expect(activeRemoval.nextOverrides[1].faces.map((f) => f.localIndex)).toEqual([7]);
    expect(activeRemoval.nextSelectedFaces?.map((f) => f.localIndex)).toEqual([10, 2]);

    const inactiveRemoval = removeOverrideFaceFromDrafts(
      initial,
      'ov-2',
      'fillet-1:Face:7',
      { kind: 'OVERRIDE', id: 'ov-1' }
    );
    expect(inactiveRemoval.nextOverrides[1].faces).toEqual([]);
    expect(inactiveRemoval.nextSelectedFaces).toBeNull();
  });

  it('resetCADWorkerForNewDocument calls disposeAll and skips recycle below heap threshold', async () => {
    const { pool, workers } = createFakeWorkerHarness(() => NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES - 1);
    await pool.initCADKernel(new ArrayBuffer(8));

    const recycled = await pool.resetCADWorkerForNewDocument(makeDoc('clean-doc'));
    expect(recycled).toBe(false);
    expect(workers).toHaveLength(1);
    expect(workers[0].disposeAll).toHaveBeenCalledTimes(1);
    expect(workers[0].terminated).toBe(false);
  });

  it('resetCADWorkerForNewDocument recycles grown worker and serializes concurrent loadStepStream onto replacement worker', async () => {
    const { pool, workers } = createFakeWorkerHarness((id) =>
      id === 1 ? NEW_DOC_CAD_RECYCLE_THRESHOLD_BYTES + 1024 : 100 * 1024 * 1024
    );
    await pool.initCADKernel(new ArrayBuffer(8));

    let resolveDispose!: () => void;
    workers[0].disposeAll.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveDispose = resolve;
        })
    );

    const resetPromise = pool.resetCADWorkerForNewDocument(makeDoc('new-doc'));
    const stepPromise = pool.loadStepStream('step-1', new ArrayBuffer(16));

    // Wait a microtask to confirm loadStepStream has NOT dispatched to dirty worker #1
    await Promise.resolve();
    expect(workers[0].loadStepStream).not.toHaveBeenCalled();

    resolveDispose();
    const [recycled, payload] = await Promise.all([resetPromise, stepPromise]);

    expect(recycled).toBe(true);
    expect(workers).toHaveLength(2);
    expect(workers[0].terminated).toBe(true);
    expect(workers[0].loadStepStream).not.toHaveBeenCalled();
    expect(workers[1].loadStepStream).toHaveBeenCalledTimes(1);
    expect(payload?.featureId).toBe('step-1-w2');
  });
});
