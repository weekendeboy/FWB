import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { SolidCatalogEntry } from '../../types/features';
import type {
  DAGRecomputeMetadata,
  RecomputeDocumentResult,
  TransferableMeshPayload,
} from '../../types/worker-rpc';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const mockWorker = {
  recomputeDocument: vi.fn<(doc: DocumentTree) => Promise<TransferableMeshPayload[]>>(),
  getLastRecomputeMetadata: vi.fn<() => Promise<DAGRecomputeMetadata | null>>(),
  getSolidCatalog: vi.fn<(bodyId: string) => Promise<SolidCatalogEntry[]>>(),
  disposeAll: vi.fn<() => Promise<void>>(),
};

const mockGetCADWorker = vi.fn(() => mockWorker);
const mockRecomputeDocumentWithMetadata = vi.fn<
  (doc: DocumentTree) => Promise<RecomputeDocumentResult>
>(async (doc: DocumentTree) => {
  const payloads = await mockWorker.recomputeDocument(doc);
  const metadata = await mockWorker.getLastRecomputeMetadata();
  return { payloads, metadata, shellSandboxTelemetry: [] };
});

vi.mock('../../workers/workerPool', () => ({
  workerPool: {
    getCADWorker: () => mockGetCADWorker(),
    recomputeDocumentWithMetadata: (doc: DocumentTree) =>
      mockRecomputeDocumentWithMetadata(doc),
    getSketchWorker: () => {
      throw new Error('Sketch worker unused in test');
    },
  },
}));

import { useCadStore } from '../useCadStore';
import {
  canExportFormatInCurrentState,
  createDefaultDocument,
  formatFeatureRecoveryHint,
} from '../slices/cadStoreHelpers';

function makeMeshPayload(featureId: string): TransferableMeshPayload {
  return {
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
  };
}

function makeSolidEntry(solidKey: string, featureId: string): SolidCatalogEntry {
  return {
    solidKey,
    sourceFeatureId: featureId,
    name: solidKey,
    volume: 1000,
    centroid: { x: 5, y: 5, z: 5 },
    boundingBox: {
      min: { x: 0, y: 0, z: 0 },
      max: { x: 10, y: 10, z: 10 },
    },
  };
}

describe('S1-7 cadDocumentVersionAndExportGuard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockGetCADWorker.mockReturnValue(mockWorker);
    mockRecomputeDocumentWithMetadata.mockImplementation(async (doc: DocumentTree) => {
      const payloads = await mockWorker.recomputeDocument(doc);
      const metadata = await mockWorker.getLastRecomputeMetadata();
      return { payloads, metadata, shellSandboxTelemetry: [] };
    });
    mockWorker.disposeAll.mockResolvedValue(undefined);
    mockWorker.getSolidCatalog.mockResolvedValue([]);
    const doc = createDefaultDocument('VersionGuardDoc');
    doc.bodies[0].features.push(
      {
        id: 'pad_1',
        name: 'BasePad',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_1',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      },
      {
        id: 'pocket_fail',
        name: 'CutPocket',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_2',
        depth: 5,
        isThroughAll: false,
        isReversed: false,
      },
      {
        id: 'fillet_down',
        name: 'DownstreamFillet',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 1,
        targetEdges: [],
      }
    );
    useCadStore.getState().setDocument(doc);
  });

  it('discards out-of-order stale recomputeDocument response without overwriting newer state', async () => {
    const req1 = createDeferred<TransferableMeshPayload[]>();
    const req2 = createDeferred<TransferableMeshPayload[]>();
    const meta1 = createDeferred<DAGRecomputeMetadata | null>();
    const meta2 = createDeferred<DAGRecomputeMetadata | null>();

    let lastResolvedRun = 0;
    mockWorker.recomputeDocument
      .mockImplementationOnce(async () => {
        const res = await req1.promise;
        lastResolvedRun = 1;
        return res;
      })
      .mockImplementationOnce(async () => {
        const res = await req2.promise;
        lastResolvedRun = 2;
        return res;
      });
    mockWorker.getLastRecomputeMetadata.mockImplementation(() =>
      lastResolvedRun === 2 ? meta2.promise : meta1.promise
    );

    const p1 = useCadStore.getState().recomputeDocument();
    const p2 = useCadStore.getState().recomputeDocument();

    // Newer recompute (version 2) resolves first
    const newerCatalog = { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] };
    req2.resolve([makeMeshPayload('pad_1')]);
    meta2.resolve({
      bodyId: 'body-main',
      tipFeatureId: 'pad_1',
      repairedFeatures: [],
      featureErrors: {},
      featureStatuses: { pad_1: 'SUCCESS', pocket_fail: 'SUCCESS', fillet_down: 'SUCCESS' },
      pausedFeatureIds: {},
      recomputeVersion: 2,
      isGeometryStale: false,
      bodyTips: { 'body-main': 'pad_1' },
      solidCatalog: newerCatalog,
    });
    await p2;

    // Older recompute (version 1) arrives late with stale error and older mesh
    req1.resolve([makeMeshPayload('stale_old')]);
    meta1.resolve({
      bodyId: 'body-main',
      tipFeatureId: 'stale_old',
      repairedFeatures: [],
      featureErrors: { pocket_fail: 'stale EXPECTED_CUT_NO_VOLUME_LOSS' },
      featureStatuses: { pad_1: 'SUCCESS', pocket_fail: 'FAILED', fillet_down: 'PAUSED' },
      pausedFeatureIds: { fillet_down: 'pocket_fail' },
      recomputeVersion: 1,
      isGeometryStale: true,
      bodyTips: { 'body-main': 'stale_old' },
      solidCatalog: { 'body-main': [makeSolidEntry('stale::s0', 'stale_old')] },
    });
    await p1;

    const state = useCadStore.getState();
    expect(state.recomputeVersion).toBe(2);
    expect(state.meshPayloads.map((p) => p.featureId)).toEqual(['pad_1']);
    expect(state.featureErrors).toEqual({});
    expect(state.pausedFeatureIds).toEqual({});
    expect(state.isGeometryStale).toBe(false);
    expect(state.solidCatalog['body-main']?.map((s) => s.solidKey)).toEqual(['pad_1::s0']);
    expect(state.isRecomputing).toBe(false);
  });

  it('sets isGeometryStale, pausedFeatureIds, and recoveryHints on failure, then clears them on recovery', async () => {
    mockWorker.recomputeDocument.mockResolvedValueOnce([makeMeshPayload('pad_1')]);
    mockWorker.getLastRecomputeMetadata.mockResolvedValueOnce({
      bodyId: 'body-main',
      tipFeatureId: 'pad_1',
      repairedFeatures: [],
      featureErrors: {
        pocket_fail: 'EXPECTED_CUT_NO_VOLUME_LOSS: cut produced zero volume loss',
      },
      featureStatuses: {
        pad_1: 'SUCCESS',
        pocket_fail: 'FAILED',
        fillet_down: 'PAUSED',
      },
      pausedFeatureIds: {
        fillet_down: 'pocket_fail',
      },
      recomputeVersion: 3,
      isGeometryStale: true,
      bodyTips: { 'body-main': 'pad_1' },
      solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
    });

    await useCadStore.getState().recomputeDocument();
    const failedState = useCadStore.getState();
    expect(failedState.recomputeVersion).toBe(3);
    expect(failedState.isGeometryStale).toBe(true);
    expect(failedState.featureStatuses.fillet_down).toBe('PAUSED');
    expect(failedState.pausedFeatureIds).toEqual({ fillet_down: 'pocket_fail' });
    expect(failedState.featureRecoveryHints.pocket_fail).toContain('除料方向');
    expect(failedState.statusMessage).toContain('CutPocket');
    expect(failedState.statusMessage).toContain('已暫停 1 個相依特徵');
    expect(failedState.statusMessage).toContain('除料方向');

    // Fix feature and recompute again
    mockWorker.recomputeDocument.mockResolvedValueOnce([makeMeshPayload('fillet_down')]);
    mockWorker.getLastRecomputeMetadata.mockResolvedValueOnce({
      bodyId: 'body-main',
      tipFeatureId: 'fillet_down',
      repairedFeatures: [],
      featureErrors: {},
      featureStatuses: {
        pad_1: 'SUCCESS',
        pocket_fail: 'SUCCESS',
        fillet_down: 'SUCCESS',
      },
      pausedFeatureIds: {},
      recomputeVersion: 4,
      isGeometryStale: false,
      bodyTips: { 'body-main': 'fillet_down' },
      solidCatalog: { 'body-main': [makeSolidEntry('fillet_down::s0', 'fillet_down')] },
    });

    await useCadStore.getState().recomputeDocument();
    const recoveredState = useCadStore.getState();
    expect(recoveredState.recomputeVersion).toBe(4);
    expect(recoveredState.isGeometryStale).toBe(false);
    expect(recoveredState.featureErrors).toEqual({});
    expect(recoveredState.pausedFeatureIds).toEqual({});
    expect(recoveredState.featureRecoveryHints).toEqual({});
    expect(recoveredState.featureStatuses.fillet_down).toBe('SUCCESS');
    expect(recoveredState.meshPayloads.map((p) => p.featureId)).toEqual(['fillet_down']);
  });

  it('discards in-flight recompute result if document is switched via setDocument', async () => {
    const reqOld = createDeferred<TransferableMeshPayload[]>();
    const metaOld = createDeferred<DAGRecomputeMetadata | null>();
    mockWorker.recomputeDocument.mockImplementationOnce(() => reqOld.promise);
    mockWorker.getLastRecomputeMetadata.mockImplementationOnce(() => metaOld.promise);

    const pending = useCadStore.getState().recomputeDocument();
    const nextDoc = createDefaultDocument('NewDoc');
    useCadStore.getState().setDocument(nextDoc);

    reqOld.resolve([makeMeshPayload('pad_1')]);
    metaOld.resolve({
      bodyId: 'body-main',
      tipFeatureId: 'pad_1',
      repairedFeatures: [],
      featureErrors: { pad_1: 'old error' },
      recomputeVersion: 9,
      isGeometryStale: true,
      solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
    });
    await pending;

    const state = useCadStore.getState();
    expect(state.document?.name).toBe('NewDoc');
    expect(state.meshPayloads).toEqual([]);
    expect(state.featureErrors).toEqual({});
    expect(state.recomputeVersion).toBe(0);
    expect(state.isGeometryStale).toBe(false);
  });

  it('classifies recovery hints across all expected categories', () => {
    const nonManifoldHints = [
      'Detected zero-thickness contact',
      'CROSS_SOLID_SHARED_EDGE violation',
      'CROSS_SOLID_SHARED_VERTEX detected',
      'NON_MANIFOLD_EDGE found',
      'PINCH_VERTEX at corner',
    ];
    for (const msg of nonManifoldHints) {
      expect(formatFeatureRecoveryHint(msg)).toContain('取消合併實體');
    }

    const fuzzyHints = [
      'Exceeded safe fuzzy ceiling',
      'INTER_SHAPE_GAP warning',
      'Below MIN_FEATURE_SIZE threshold',
    ];
    for (const msg of fuzzyHints) {
      expect(formatFeatureRecoveryHint(msg)).toContain('縮小公差');
    }

    const cutHints = [
      'EXPECTED_CUT_NO_VOLUME_LOSS',
      'Boolean result INDETERMINATE',
      'missing cut tools for pocket',
      'LEGAL_FULL_CUT requires confirmation',
      '實體已被完全切除',
    ];
    for (const msg of cutHints) {
      expect(formatFeatureRecoveryHint(msg)).toContain('targetSolidKeys');
    }

    expect(formatFeatureRecoveryHint('Unexpected BRepBuilder error')).toContain('重新計算');
  });

  it('blocks STEP/STL export when stale or recomputing while allowing WCAD/DXF/SVG', () => {
    const stale = { isGeometryStale: true, isRecomputing: false };
    expect(canExportFormatInCurrentState('STEP', stale).allowed).toBe(false);
    expect(canExportFormatInCurrentState('STEP', stale).reason).toContain('過期幾何');
    expect(canExportFormatInCurrentState('STL', stale).allowed).toBe(false);
    expect(canExportFormatInCurrentState('WCAD', stale)).toEqual({ allowed: true, reason: null });
    expect(canExportFormatInCurrentState('DXF', stale)).toEqual({ allowed: true, reason: null });
    expect(canExportFormatInCurrentState('SVG', stale)).toEqual({ allowed: true, reason: null });

    const recomputing = { isGeometryStale: false, isRecomputing: true };
    expect(canExportFormatInCurrentState('STEP', recomputing).allowed).toBe(false);
    expect(canExportFormatInCurrentState('STEP', recomputing).reason).toContain('重新計算中');
    expect(canExportFormatInCurrentState('STL', recomputing).allowed).toBe(false);
    expect(canExportFormatInCurrentState('WCAD', recomputing)).toEqual({
      allowed: true,
      reason: null,
    });
    expect(canExportFormatInCurrentState('DXF', recomputing)).toEqual({
      allowed: true,
      reason: null,
    });
    expect(canExportFormatInCurrentState('SVG', recomputing)).toEqual({
      allowed: true,
      reason: null,
    });

    const healthy = { isGeometryStale: false, isRecomputing: false };
    for (const fmt of ['STEP', 'STL', 'WCAD', 'DXF', 'SVG'] as const) {
      expect(canExportFormatInCurrentState(fmt, healthy)).toEqual({ allowed: true, reason: null });
    }
  });

  it('routes cadDocumentSlice.recomputeDocument exclusively through workerPool.recomputeDocumentWithMetadata', async () => {
    const doc = useCadStore.getState().document!;
    mockGetCADWorker.mockClear();
    mockRecomputeDocumentWithMetadata.mockClear();
    mockRecomputeDocumentWithMetadata.mockResolvedValueOnce({
      payloads: [makeMeshPayload('pad_1')],
      metadata: {
        bodyId: 'body-main',
        tipFeatureId: 'pad_1',
        repairedFeatures: [],
        featureErrors: {},
        featureStatuses: { pad_1: 'SUCCESS' },
        pausedFeatureIds: {},
        recomputeVersion: 11,
        isGeometryStale: false,
        bodyTips: { 'body-main': 'pad_1' },
        solidCatalog: { 'body-main': [makeSolidEntry('pad_1::s0', 'pad_1')] },
      },
      shellSandboxTelemetry: [
        {
          featureId: 'shell_1',
          runCount: 1,
          ok: true,
          timedOut: false,
        },
      ],
    });

    await useCadStore.getState().recomputeDocument();

    expect(mockRecomputeDocumentWithMetadata).toHaveBeenCalledTimes(1);
    expect(mockRecomputeDocumentWithMetadata).toHaveBeenCalledWith(doc);
    expect(mockGetCADWorker).not.toHaveBeenCalled();
    expect(mockWorker.recomputeDocument).not.toHaveBeenCalled();
    expect(mockWorker.getLastRecomputeMetadata).not.toHaveBeenCalled();

    const state = useCadStore.getState();
    expect(state.recomputeVersion).toBe(11);
    expect(state.meshPayloads.map((p) => p.featureId)).toEqual(['pad_1']);
    expect(state.isGeometryStale).toBe(false);
    expect(state.isRecomputing).toBe(false);
  });
});
