import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useCadStore } from '../useCadStore';
import {
  getRecomputeDispatchStats,
  resetRecomputeDispatchStats,
} from '../slices/cadDocumentSlice';
import { createDefaultDocument } from '../slices/cadStoreHelpers';
import { workerPool } from '../../workers/workerPool';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { PadFeature, SketchFeature, SolidCatalogEntry } from '../../types/features';
import type { RecomputeDocumentResult, TransferableMeshPayload } from '../../types/worker-rpc';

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

function makeMesh(featureId: string): TransferableMeshPayload {
  return {
    featureId,
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
    faceIdMap: new Uint32Array([0]),
    edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    edgeIdMap: new Uint32Array([0]),
    vertexPositions: new Float32Array([0, 0, 0]),
  };
}

function makeSolidEntry(featureId: string): SolidCatalogEntry {
  return {
    solidKey: `${featureId}::s0`,
    sourceFeatureId: featureId,
    name: `${featureId}-solid`,
    volume: 1000,
    centroid: { x: 5, y: 5, z: 5 },
    boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
  };
}

function makeResult(
  featureId: string,
  recomputeVersion: number,
  featureErrors: Record<string, string> = {}
): RecomputeDocumentResult {
  return {
    payloads: [makeMesh(featureId)],
    metadata: {
      bodyId: 'body-main',
      tipFeatureId: featureId,
      repairedFeatures: [],
      featureErrors,
      featureStatuses: { [featureId]: Object.keys(featureErrors).length > 0 ? 'FAILED' : 'SUCCESS' },
      pausedFeatureIds: {},
      recomputeVersion,
      isGeometryStale: Object.keys(featureErrors).length > 0,
      bodyTips: { 'body-main': featureId },
      solidCatalog: { 'body-main': [makeSolidEntry(featureId)] },
    },
    shellSandboxTelemetry: [],
  };
}

function makeSketch(id: string, isVisible = true): SketchFeature {
  return {
    id,
    name: `Sketch-${id}`,
    type: 'SKETCH',
    isVisible,
    isSuppressed: false,
    supportPlaneId: SKETCH_PLANE_FRONT.id,
    plane: SKETCH_PLANE_FRONT,
    entities: {},
    constraints: {},
  };
}

function makePad(id: string, sketchId: string, depth = 10): PadFeature {
  return {
    id,
    name: `Pad-${id}`,
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId,
    depth,
    isSymmetric: false,
    isReversed: false,
    draftAngle: 0,
    mergeSolids: true,
  };
}

describe('Wave 3B-1: document-revision-safe in-flight recomputeDocument coalescing', () => {
  beforeEach(() => {
    const doc = createDefaultDocument('CoalesceTest');
    doc.bodies[0].features.push(makeSketch('sk-1', true));
    useCadStore.getState().setDocument(doc);
    resetRecomputeDispatchStats();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('coalesces duplicate PropertyManager addFeature + consumeSketchFeature + recomputeDocument into 1 worker call', async () => {
    const deferred = createDeferred<RecomputeDocumentResult>();
    const recomputeSpy = vi
      .spyOn(workerPool, 'recomputeDocumentWithMetadata')
      .mockReturnValueOnce(deferred.promise);

    const revBefore = useCadStore.getState().documentRevision;
    // Simulates PadPropertyManager.handleConfirm:
    useCadStore.getState().addFeature(makePad('pad-1', 'sk-1'));
    const revAfterAdd = useCadStore.getState().documentRevision;
    expect(revAfterAdd).toBe(revBefore + 1);

    // Already hidden by addFeature -> consumeSketchFeature must be a no-op and NOT bump revision
    useCadStore.getState().consumeSketchFeature('sk-1');
    expect(useCadStore.getState().documentRevision).toBe(revAfterAdd);

    const explicitPromise = useCadStore.getState().recomputeDocument();
    expect(recomputeSpy).toHaveBeenCalledTimes(1);
    expect(useCadStore.getState().isRecomputing).toBe(true);

    const statsDuring = getRecomputeDispatchStats();
    expect(statsDuring.requestedCount).toBe(2);
    expect(statsDuring.coalescedCount).toBe(1);
    expect(statsDuring.workerDispatchedCount).toBe(1);

    deferred.resolve(makeResult('pad-1', 1));
    await explicitPromise;

    const state = useCadStore.getState();
    expect(state.isRecomputing).toBe(false);
    expect(state.recomputeVersion).toBe(1);
    expect(state.meshPayloads.map((p) => p.featureId)).toEqual(['pad-1']);
  });

  it('does NOT coalesce when documentRevision advances concurrently, and discards stale out-of-order response', async () => {
    const req1 = createDeferred<RecomputeDocumentResult>();
    const req2 = createDeferred<RecomputeDocumentResult>();
    const recomputeSpy = vi
      .spyOn(workerPool, 'recomputeDocumentWithMetadata')
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise);

    useCadStore.getState().addFeature(makePad('pad-1', 'sk-1', 10));
    const rev1 = useCadStore.getState().documentRevision;
    useCadStore.getState().addFeature(makePad('pad-2', 'sk-1', 25));
    const rev2 = useCadStore.getState().documentRevision;

    expect(rev2).toBe(rev1 + 1);
    expect(recomputeSpy).toHaveBeenCalledTimes(2);
    expect(useCadStore.getState().isRecomputing).toBe(true);

    // Resolve newer request FIRST
    req2.resolve(makeResult('pad-2', 2));
    await Promise.resolve();
    await Promise.resolve();
    expect(useCadStore.getState().meshPayloads.map((p) => p.featureId)).toEqual(['pad-2']);
    expect(useCadStore.getState().recomputeVersion).toBe(2);
    // Still waiting for req1 to finish
    expect(useCadStore.getState().isRecomputing).toBe(true);

    // Now resolve stale req1 with an old error — MUST be discarded!
    req1.resolve(makeResult('pad-1', 1, { 'pad-1': 'stale error' }));
    await new Promise<void>((r) => setTimeout(r, 0));

    const state = useCadStore.getState();
    expect(state.isRecomputing).toBe(false);
    expect(state.meshPayloads.map((p) => p.featureId)).toEqual(['pad-2']);
    expect(state.recomputeVersion).toBe(2);
    expect(state.featureErrors).toEqual({});
    expect(state.isGeometryStale).toBe(false);
    expect(getRecomputeDispatchStats().staleDiscardedCount).toBe(1);
    expect(getRecomputeDispatchStats().coalescedCount).toBe(0);
    expect(getRecomputeDispatchStats().workerDispatchedCount).toBe(2);
  });

  it('invalidates in-flight entry on setDocument switch and dispatches fresh recompute for new document', async () => {
    const reqA = createDeferred<RecomputeDocumentResult>();
    const reqB = createDeferred<RecomputeDocumentResult>();
    const recomputeSpy = vi
      .spyOn(workerPool, 'recomputeDocumentWithMetadata')
      .mockReturnValueOnce(reqA.promise)
      .mockReturnValueOnce(reqB.promise);

    const pA = useCadStore.getState().recomputeDocument();
    const docB = createDefaultDocument('DocB');
    useCadStore.getState().setDocument(docB);
    const pB = useCadStore.getState().recomputeDocument();

    expect(recomputeSpy).toHaveBeenCalledTimes(2);
    expect(recomputeSpy.mock.calls[1][0]).toBe(docB);

    reqA.resolve(makeResult('pad-old', 9));
    reqB.resolve(makeResult('pad-new', 1));
    await Promise.all([pA, pB]);

    const state = useCadStore.getState();
    expect(state.document?.name).toBe('DocB');
    expect(state.meshPayloads.map((p) => p.featureId)).toEqual(['pad-new']);
    expect(state.recomputeVersion).toBe(1);
    expect(state.isRecomputing).toBe(false);
    expect(getRecomputeDispatchStats().staleDiscardedCount).toBe(1);
  });

  it('clears in-flight entry and isRecomputing on rejection so retry on same revision succeeds', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reqFail = createDeferred<RecomputeDocumentResult>();
    const reqRetry = createDeferred<RecomputeDocumentResult>();
    const recomputeSpy = vi
      .spyOn(workerPool, 'recomputeDocumentWithMetadata')
      .mockReturnValueOnce(reqFail.promise)
      .mockReturnValueOnce(reqRetry.promise);

    const pFail = useCadStore.getState().recomputeDocument();
    expect(useCadStore.getState().isRecomputing).toBe(true);
    reqFail.reject(new Error('worker boom'));
    await pFail;

    expect(useCadStore.getState().isRecomputing).toBe(false);
    expect(getRecomputeDispatchStats().failedCount).toBe(1);

    const pRetry = useCadStore.getState().recomputeDocument();
    expect(recomputeSpy).toHaveBeenCalledTimes(2);
    reqRetry.resolve(makeResult('pad-recovered', 3));
    await pRetry;

    expect(useCadStore.getState().isRecomputing).toBe(false);
    expect(useCadStore.getState().meshPayloads.map((p) => p.featureId)).toEqual(['pad-recovered']);
    expect(getRecomputeDispatchStats().workerDispatchedCount).toBe(2);
    warnSpy.mockRestore();
  });

  it('does NOT coalesce sequential calls after first recompute settles', async () => {
    const recomputeSpy = vi
      .spyOn(workerPool, 'recomputeDocumentWithMetadata')
      .mockResolvedValueOnce(makeResult('pad-1', 1))
      .mockResolvedValueOnce(makeResult('pad-1', 2));

    await useCadStore.getState().recomputeDocument();
    await useCadStore.getState().recomputeDocument();

    expect(recomputeSpy).toHaveBeenCalledTimes(2);
    expect(getRecomputeDispatchStats().coalescedCount).toBe(0);
    expect(getRecomputeDispatchStats().workerDispatchedCount).toBe(2);
    expect(useCadStore.getState().recomputeVersion).toBe(2);
  });

  it('bumps documentRevision only when consumeSketchFeature changes visibility', async () => {
    const req1 = createDeferred<RecomputeDocumentResult>();
    const req2 = createDeferred<RecomputeDocumentResult>();
    const recomputeSpy = vi
      .spyOn(workerPool, 'recomputeDocumentWithMetadata')
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise);

    const p1 = useCadStore.getState().recomputeDocument();
    const revBefore = useCadStore.getState().documentRevision;

    // sk-1 is currently visible=true -> MUST bump documentRevision
    useCadStore.getState().consumeSketchFeature('sk-1');
    expect(useCadStore.getState().documentRevision).toBe(revBefore + 1);

    // Next recomputeDocument MUST NOT coalesce with the pre-hide in-flight call
    const p2 = useCadStore.getState().recomputeDocument();
    expect(recomputeSpy).toHaveBeenCalledTimes(2);

    // Calling consumeSketchFeature again when already hidden -> MUST be a no-op
    useCadStore.getState().consumeSketchFeature('sk-1');
    expect(useCadStore.getState().documentRevision).toBe(revBefore + 1);

    req1.resolve(makeResult('pad-before', 1));
    req2.resolve(makeResult('pad-after', 2));
    await Promise.all([p1, p2]);

    expect(useCadStore.getState().recomputeVersion).toBe(2);
    expect(useCadStore.getState().meshPayloads.map((p) => p.featureId)).toEqual(['pad-after']);
  });

  it('keeps two direct EXPLICIT recomputeDocument calls separate for forced rebuild and out-of-order safety', async () => {
    const req1 = createDeferred<RecomputeDocumentResult>();
    const req2 = createDeferred<RecomputeDocumentResult>();
    const recomputeSpy = vi
      .spyOn(workerPool, 'recomputeDocumentWithMetadata')
      .mockReturnValueOnce(req1.promise)
      .mockReturnValueOnce(req2.promise);

    const p1 = useCadStore.getState().recomputeDocument();
    const p2 = useCadStore.getState().recomputeDocument();

    expect(recomputeSpy).toHaveBeenCalledTimes(2);
    expect(getRecomputeDispatchStats().coalescedCount).toBe(0);
    expect(getRecomputeDispatchStats().workerDispatchedCount).toBe(2);

    req2.resolve(makeResult('pad-v2', 2));
    await p2;
    req1.resolve(makeResult('pad-v1', 1, { 'pad-v1': 'stale error' }));
    await p1;

    expect(useCadStore.getState().meshPayloads.map((p) => p.featureId)).toEqual(['pad-v2']);
    expect(useCadStore.getState().recomputeVersion).toBe(2);
    expect(useCadStore.getState().featureErrors).toEqual({});
    expect(useCadStore.getState().isRecomputing).toBe(false);
    expect(getRecomputeDispatchStats().staleDiscardedCount).toBe(1);
  });

  it('coalesces AUTO + EXPLICIT calls in reverse order (EXPLICIT + AUTO) on identical revision', async () => {
    const deferred = createDeferred<RecomputeDocumentResult>();
    const recomputeSpy = vi
      .spyOn(workerPool, 'recomputeDocumentWithMetadata')
      .mockReturnValueOnce(deferred.promise);

    const pExplicit = useCadStore.getState().recomputeDocument({ source: 'EXPLICIT' });
    const pAuto = useCadStore.getState().recomputeDocument({ source: 'AUTO' });

    expect(recomputeSpy).toHaveBeenCalledTimes(1);
    expect(getRecomputeDispatchStats().coalescedCount).toBe(1);
    expect(pAuto).toBe(pExplicit);

    deferred.resolve(makeResult('pad-auto-coalesced', 5));
    await Promise.all([pExplicit, pAuto]);

    expect(useCadStore.getState().recomputeVersion).toBe(5);
    expect(useCadStore.getState().isRecomputing).toBe(false);
  });
});
