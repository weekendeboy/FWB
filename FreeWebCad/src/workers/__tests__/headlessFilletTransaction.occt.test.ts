import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { PadFeature, SketchFeature } from '../../types/features';
import type { HeadlessFilletOperation } from '../../types/headless';
import type { OpenCascadeInstance } from '../../types/occ';
import {
  HeadlessOperationRegistry,
  HeadlessTransactionEngine,
  extractBRepEvidence,
  filletAdapter,
  type HeadlessOperationAdapter,
} from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBoxDocument(size = 20): DocumentTree {
  const sketch: SketchFeature = {
    id: 'sketch-base',
    name: 'BaseSketch',
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: {
      id: 'plane-front',
      name: 'Front',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 1, z: 0 },
    },
    entities: {
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: 0, y: 0 }, end: { x: size, y: 0 } },
      l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: size, y: 0 }, end: { x: size, y: size } },
      l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: size, y: size }, end: { x: 0, y: size } },
      l4: { id: 'l4', type: 'LINE', isConstruction: false, start: { x: 0, y: size }, end: { x: 0, y: 0 } },
    },
    constraints: {},
  };

  const pad: PadFeature = {
    id: 'pad-base',
    name: 'BasePad',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    parentFeatureId: 'sketch-base',
    sketchId: 'sketch-base',
    depth: size,
    isSymmetric: false,
    isReversed: false,
  };

  return {
    id: 'doc-headless-fillet',
    name: 'HeadlessFilletPart',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: 'pad-base',
        features: [sketch, pad],
      },
    ],
  };
}

const TOP_RIGHT_EDGE_SELECTOR = {
  kind: 'GEOMETRY_QUERY' as const,
  subType: 'EDGE' as const,
  cardinality: 'SINGLE' as const,
  query: {
    adjacentFaceNormals: [
      { x: 0, y: 0, z: 1 },
      { x: 1, y: 0, z: 0 },
    ],
  },
};

describe('HeadlessTransactionEngine — FILLET End-to-End (Real OCCT)', () => {
  let oc: OpenCascadeInstance;
  let engine: HeadlessTransactionEngine;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20),
    });
  }, 60_000);

  afterAll(() => {
    engine.dispose();
  });

  it('Case 1: PREVIEW executes in sandbox with zero side effects on DocumentTree, ShapeRegistry, and revision', () => {
    const res = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-preview-r2',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        radius: 2,
        targets: [TOP_RIGHT_EDGE_SELECTOR],
      },
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('PREVIEW');
    expect(res.newRevision).toBe('rev-0');
    expect(typeof res.previewId).toBe('string');
    expect((res.previewId ?? '').length).toBeGreaterThan(0);
    expect(res.rolledBack).toBe(false);
    expect(res.evidence?.valid).toBe(true);
    expect(res.evidence?.operationType).toBe('FILLET');
    expect(res.evidence?.delta.faceCountDelta).toBe(1);
    expect(res.evidence?.delta.volumeDelta).toBeLessThan(0);

    // Zero side effects on committed state
    expect(engine.getCurrentRevision()).toBe('rev-0');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(2);
    const baseShape = engine.getShapeRegistry().get('pad-base');
    expect(baseShape).toBeDefined();
    const baseEv = extractBRepEvidence(oc, baseShape);
    expect(baseEv.faceCount).toBe(6);
    expect(baseEv.volume).toBeCloseTo(8000, 3);
  });

  it('Case 2: COMMIT persists FILLET feature, advances revision to rev-1, and updates tip shape', () => {
    const expectedVolDelta = -(2 * 2 - (Math.PI * 2 * 2) / 4) * 20;

    const res = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-commit-r2',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'FILLET',
        featureId: 'fillet-top-right',
        name: 'TopRightFillet',
        radius: 2,
        targets: [TOP_RIGHT_EDGE_SELECTOR],
      },
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('COMMIT');
    expect(res.newRevision).toBe('rev-1');
    expect(res.featureId).toBe('fillet-top-right');
    expect(res.rolledBack).toBe(false);
    expect(res.evidence?.valid).toBe(true);
    expect(res.evidence?.faceCount).toBe(7);
    expect(Math.abs((res.evidence?.delta.volumeDelta ?? 0) - expectedVolDelta)).toBeLessThan(1e-2);

    const doc = engine.getCurrentDocument();
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(doc.bodies[0].features).toHaveLength(3);
    expect(doc.bodies[0].tipFeatureId).toBe('fillet-top-right');

    const tipShape = engine.getShapeRegistry().get('fillet-top-right');
    expect(tipShape).toBeDefined();
    const tipEv = extractBRepEvidence(oc, tipShape);
    expect(tipEv.faceCount).toBe(7);
    expect(tipEv.volume).toBeCloseTo(8000 + expectedVolDelta, 2);
  });

  it('Case 3: rejects stale baseRevision with REVISION_CONFLICT', () => {
    const res = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-stale',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'FILLET',
        radius: 2,
        targets: [TOP_RIGHT_EDGE_SELECTOR],
      },
    });

    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('REVISION_CONFLICT');
    expect(res.rolledBack).toBe(false);
    expect(engine.getCurrentRevision()).toBe('rev-1');
  });

  it('Case 4: rejects ambiguous SINGLE selector matching multiple LINE edges', () => {
    const res = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-ambiguous',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        radius: 1,
        targets: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            cardinality: 'SINGLE',
            query: { curveType: 'LINE' },
          },
        ],
      },
    });

    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('TOPO_REF_AMBIGUOUS');
    expect(res.resolvedTargets?.[0]?.candidates?.length).toBeGreaterThan(1);
    expect(engine.getCurrentRevision()).toBe('rev-1');
  });

  it('Case 5: automatically rolls back when oversized radius=50 fails during COMMIT', () => {
    const res = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-oversized-r50',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'FILLET',
        featureId: 'fillet-bad-r50',
        radius: 50,
        targets: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            cardinality: 'SINGLE',
            query: {
              adjacentFaceNormals: [
                { x: 0, y: 0, z: -1 },
                { x: -1, y: 0, z: 0 },
              ],
            },
          },
        ],
      },
    });

    expect(res.ok).toBe(false);
    expect(res.rolledBack).toBe(true);
    expect(res.newRevision).toBe('rev-1');
    expect(engine.getCurrentRevision()).toBe('rev-1');

    // Failed feature must NOT remain in DocumentTree
    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].features).toHaveLength(3);
    expect(doc.bodies[0].features.some((f) => f.id === 'fillet-bad-r50')).toBe(false);
    expect(doc.bodies[0].tipFeatureId).toBe('fillet-top-right');

    // Main solid remains the valid 7-face rev-1 fillet solid
    const tipShape = engine.getShapeRegistry().get('fillet-top-right');
    expect(tipShape).toBeDefined();
    const tipEv = extractBRepEvidence(oc, tipShape);
    expect(tipEv.valid).toBe(true);
    expect(tipEv.faceCount).toBe(7);
  });

  it('Case 6: explicit rollbackTo("rev-0") restores original 6-face 8000 mm^3 box', () => {
    const rb = engine.rollbackTo('rev-0');
    expect(rb.ok).toBe(true);
    expect(rb.revision).toBe('rev-0');
    expect(engine.getCurrentRevision()).toBe('rev-0');

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].features).toHaveLength(2);
    expect(doc.bodies[0].tipFeatureId).toBe('pad-base');

    expect(rb.evidence?.valid).toBe(true);
    expect(rb.evidence?.faceCount).toBe(6);
    expect(rb.evidence?.volume).toBeCloseTo(8000, 3);

    const baseShape = engine.getShapeRegistry().get('pad-base');
    expect(baseShape).toBeDefined();
    const baseEv = extractBRepEvidence(oc, baseShape);
    expect(baseEv.faceCount).toBe(6);
    expect(baseEv.volume).toBeCloseTo(8000, 3);
  });

  it('Case 7: previewId COMMIT reuses cached resolvedRefs without calling resolveTargets again', () => {
    const resolveSpy = vi.fn(filletAdapter.resolveTargets);
    const previewSpy = vi.fn(filletAdapter.preview);
    const customRegistry = new HeadlessOperationRegistry();
    const wrappedAdapter: HeadlessOperationAdapter<HeadlessFilletOperation> = {
      type: 'FILLET',
      ...(filletAdapter.evidenceGateRules ? { evidenceGateRules: filletAdapter.evidenceGateRules } : {}),
      resolveTargets: resolveSpy,
      preview: previewSpy,
      buildFeature: filletAdapter.buildFeature,
    };
    customRegistry.register(wrappedAdapter);

    const localEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20),
      registry: customRegistry,
    });
    const recomputeSpy = vi.spyOn(localEngine.getDAGEngine(), 'recomputeDocument');

    try {
      const previewRes = localEngine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-p-reuse',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'FILLET',
          radius: 2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(previewRes.ok).toBe(true);
      expect(previewRes.previewId).toBeDefined();
      expect(resolveSpy).toHaveBeenCalledTimes(1);
      expect(previewSpy).toHaveBeenCalledTimes(1);

      const previewId = previewRes.previewId as string;
      const commitRes = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-c-reuse',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        previewId,
        operation: {
          type: 'FILLET',
          featureId: 'fillet-from-preview',
          name: 'FromPreview',
          radius: 2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(commitRes.ok).toBe(true);
      expect(commitRes.newRevision).toBe('rev-1');
      expect(commitRes.previewId).toBe(previewId);
      expect(commitRes.evidence?.operationType).toBe('FILLET');
      expect(commitRes.evidence?.faceCount).toBe(7);
      // resolveTargets must NOT be called again during COMMIT when previewId hits
      expect(resolveSpy).toHaveBeenCalledTimes(1);

      // Reusing consumed previewId after COMMIT must be rejected without running OCCT
      resolveSpy.mockClear();
      previewSpy.mockClear();
      recomputeSpy.mockClear();

      const expiredAtNewRev = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-c-expired-new-rev',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        previewId,
        operation: {
          type: 'FILLET',
          radius: 2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(expiredAtNewRev.ok).toBe(false);
      expect(expiredAtNewRev.error?.code).toBe('PRECHECK_FAILED');
      expect(resolveSpy).not.toHaveBeenCalled();
      expect(previewSpy).not.toHaveBeenCalled();
      expect(recomputeSpy).not.toHaveBeenCalled();

      const expiredAtOldRev = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-c-expired-old-rev',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        previewId,
        operation: {
          type: 'FILLET',
          radius: 2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(expiredAtOldRev.ok).toBe(false);
      expect(expiredAtOldRev.error?.code).toBe('REVISION_CONFLICT');
      expect(resolveSpy).not.toHaveBeenCalled();
      expect(previewSpy).not.toHaveBeenCalled();
      expect(recomputeSpy).not.toHaveBeenCalled();
    } finally {
      recomputeSpy.mockRestore();
      localEngine.dispose();
    }
  });

  it('Case 8: rejects mismatched commandHash and unknown previewId without executing OCCT', () => {
    const resolveSpy = vi.fn(filletAdapter.resolveTargets);
    const previewSpy = vi.fn(filletAdapter.preview);
    const customRegistry = new HeadlessOperationRegistry();
    customRegistry.register({
      type: 'FILLET',
      ...(filletAdapter.evidenceGateRules ? { evidenceGateRules: filletAdapter.evidenceGateRules } : {}),
      resolveTargets: resolveSpy,
      preview: previewSpy,
      buildFeature: filletAdapter.buildFeature,
    });

    const localEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20),
      registry: customRegistry,
    });
    const recomputeSpy = vi.spyOn(localEngine.getDAGEngine(), 'recomputeDocument');

    try {
      const previewRes = localEngine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-p-hash',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'FILLET',
          radius: 2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(previewRes.ok).toBe(true);
      const previewId = previewRes.previewId as string;

      resolveSpy.mockClear();
      previewSpy.mockClear();
      recomputeSpy.mockClear();

      // Mutating radius invalidates commandHash
      const mismatchRes = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-c-hash-mismatch',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        previewId,
        operation: {
          type: 'FILLET',
          radius: 3,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(mismatchRes.ok).toBe(false);
      expect(mismatchRes.error?.code).toBe('PRECHECK_FAILED');
      expect(resolveSpy).not.toHaveBeenCalled();
      expect(previewSpy).not.toHaveBeenCalled();
      expect(recomputeSpy).not.toHaveBeenCalled();

      // Unknown previewId rejected without executing OCCT
      const unknownRes = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-c-unknown-preview',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        previewId: 'preview-does-not-exist',
        operation: {
          type: 'FILLET',
          radius: 2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(unknownRes.ok).toBe(false);
      expect(unknownRes.error?.code).toBe('PRECHECK_FAILED');
      expect(resolveSpy).not.toHaveBeenCalled();
      expect(previewSpy).not.toHaveBeenCalled();
      expect(recomputeSpy).not.toHaveBeenCalled();

      // Original valid preview remains intact after rejected commits
      const validCommit = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-c-after-reject',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        previewId,
        operation: {
          type: 'FILLET',
          radius: 2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(validCommit.ok).toBe(true);
      expect(validCommit.newRevision).toBe('rev-1');
      expect(resolveSpy).not.toHaveBeenCalled();
    } finally {
      recomputeSpy.mockRestore();
      localEngine.dispose();
    }
  });

  it('Case 9: rollbackTo keeps revision pointer unchanged and preserves preview cache if recompute throws', () => {
    const localEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20),
    });

    try {
      const rev1Commit = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-c-rb-guard',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'FILLET',
          featureId: 'fillet-rb-guard',
          radius: 2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(rev1Commit.ok).toBe(true);
      expect(localEngine.getCurrentRevision()).toBe('rev-1');

      const bottomLeftSelector = {
        kind: 'GEOMETRY_QUERY' as const,
        subType: 'EDGE' as const,
        cardinality: 'SINGLE' as const,
        query: {
          adjacentFaceNormals: [
            { x: 0, y: 0, z: -1 },
            { x: -1, y: 0, z: 0 },
          ],
        },
      };
      const previewAtRev1 = localEngine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-p-rb-guard',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'FILLET',
          radius: 1.5,
          targets: [bottomLeftSelector],
        },
      });
      expect(previewAtRev1.ok).toBe(true);
      const rev1PreviewId = previewAtRev1.previewId as string;

      const recomputeSpy = vi
        .spyOn(localEngine.getDAGEngine(), 'recomputeDocument')
        .mockImplementationOnce(() => {
          throw new Error('Simulated DAG recompute failure during rollback');
        });

      const failedRb = localEngine.rollbackTo('rev-0');
      expect(failedRb.ok).toBe(false);
      expect(failedRb.error?.code).toBe('ROLLBACK_FAILED');
      expect(failedRb.revision).toBe('rev-1');
      // Pointer MUST stay at rev-1
      expect(localEngine.getCurrentRevision()).toBe('rev-1');
      expect(localEngine.getCurrentDocument().bodies[0].tipFeatureId).toBe('fillet-rb-guard');
      recomputeSpy.mockRestore();

      // Successful rollback to rev-0 clears preview cache
      const okRb = localEngine.rollbackTo('rev-0');
      expect(okRb.ok).toBe(true);
      expect(okRb.revision).toBe('rev-0');
      expect(localEngine.getCurrentRevision()).toBe('rev-0');

      const stalePreviewAfterRb = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-c-stale-after-rb',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        previewId: rev1PreviewId,
        operation: {
          type: 'FILLET',
          radius: 1.5,
          targets: [bottomLeftSelector],
        },
      });
      expect(stalePreviewAfterRb.ok).toBe(false);
      expect(stalePreviewAfterRb.error?.code).toBe('PRECHECK_FAILED');
    } finally {
      localEngine.dispose();
    }
  });

  it('Case 10: extractBRepEvidence defaults operationType to FILLET and honors explicit option', () => {
    const baseShape = engine.getShapeRegistry().get('pad-base');
    expect(baseShape).toBeDefined();
    const defaultEv = extractBRepEvidence(oc, baseShape);
    expect(defaultEv.operationType).toBe('FILLET');
    const explicitEv = extractBRepEvidence(oc, baseShape, { operationType: 'FILLET' });
    expect(explicitEv.operationType).toBe('FILLET');
  });
});
