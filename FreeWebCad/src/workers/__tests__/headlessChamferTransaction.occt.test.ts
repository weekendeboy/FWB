import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { ChamferFeature, PadFeature, SketchFeature } from '../../types/features';
import type { OpenCascadeInstance } from '../../types/occ';
import {
  HeadlessTransactionEngine,
  extractBRepEvidence,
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
    id: 'doc-headless-chamfer',
    name: 'HeadlessChamferPart',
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

const BOTTOM_LEFT_EDGE_SELECTOR = {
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

const TOP_FACE_SELECTOR = {
  kind: 'GEOMETRY_QUERY' as const,
  subType: 'FACE' as const,
  cardinality: 'SINGLE' as const,
  query: {
    surfaceType: 'PLANE' as const,
    normal: { x: 0, y: 0, z: 1 },
  },
};

describe('HeadlessTransactionEngine — CHAMFER End-to-End (Real OCCT)', () => {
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

  it('Case 1: equidistant CHAMFER (d=2) PREVIEW has zero side effects and matches theoretical volumeDelta -(0.5 * d^2 * L)', () => {
    const d = 2;
    const edgeLength = 20;
    const expectedVolDelta = -(0.5 * d * d * edgeLength);

    const res = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-chamfer-preview-d2',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'CHAMFER',
        distance: d,
        targets: [TOP_RIGHT_EDGE_SELECTOR],
      },
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('PREVIEW');
    expect(res.newRevision).toBe('rev-0');
    expect(typeof res.previewId).toBe('string');
    expect(res.rolledBack).toBe(false);
    expect(res.evidence?.valid).toBe(true);
    expect(res.evidence?.operationType).toBe('CHAMFER');
    expect(res.evidence?.delta.faceCountDelta).toBe(1);
    expect(Math.abs((res.evidence?.delta.volumeDelta ?? 0) - expectedVolDelta)).toBeLessThan(1e-2);

    // Zero side effects on committed rev-0 state
    expect(engine.getCurrentRevision()).toBe('rev-0');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(2);
    const baseShape = engine.getShapeRegistry().get('pad-base');
    expect(baseShape).toBeDefined();
    const baseEv = extractBRepEvidence(oc, baseShape);
    expect(baseEv.faceCount).toBe(6);
    expect(baseEv.volume).toBeCloseTo(8000, 3);
  });

  it('Case 2: asymmetric dual-distance CHAMFER (d=2, d2=4) with semantic refFace normal (0,0,1) COMMITs cleanly', () => {
    const localEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20),
    });

    try {
      const d1 = 2;
      const d2 = 4;
      const edgeLength = 20;
      const expectedVolDelta = -(0.5 * d1 * d2 * edgeLength);

      const previewRes = localEngine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-chamfer-dual-preview',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'CHAMFER',
          distance: d1,
          distance2: d2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
          refFace: TOP_FACE_SELECTOR,
        },
      });
      expect(previewRes.ok).toBe(true);
      expect(previewRes.evidence?.operationType).toBe('CHAMFER');
      expect(previewRes.evidence?.delta.faceCountDelta).toBe(1);
      expect(Math.abs((previewRes.evidence?.delta.volumeDelta ?? 0) - expectedVolDelta)).toBeLessThan(1e-2);

      const commitRes = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-chamfer-dual-commit',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        previewId: previewRes.previewId,
        operation: {
          type: 'CHAMFER',
          featureId: 'chamfer-dual-top-right',
          name: 'DualChamferTopRight',
          distance: d1,
          distance2: d2,
          targets: [TOP_RIGHT_EDGE_SELECTOR],
          refFace: TOP_FACE_SELECTOR,
        },
      });

      expect(commitRes.ok).toBe(true);
      expect(commitRes.newRevision).toBe('rev-1');
      expect(commitRes.featureId).toBe('chamfer-dual-top-right');
      expect(commitRes.evidence?.valid).toBe(true);
      expect(commitRes.evidence?.operationType).toBe('CHAMFER');
      expect(commitRes.evidence?.faceCount).toBe(7);
      expect(Math.abs((commitRes.evidence?.delta.volumeDelta ?? 0) - expectedVolDelta)).toBeLessThan(1e-2);

      const doc = localEngine.getCurrentDocument();
      expect(doc.bodies[0].features).toHaveLength(3);
      const chamferFeat = doc.bodies[0].features[2] as ChamferFeature;
      expect(chamferFeat.type).toBe('CHAMFER');
      expect(chamferFeat.distance).toBe(2);
      expect(chamferFeat.distance2).toBe(4);
      expect(chamferFeat.refFaceSubShapeRef?.subType).toBe('FACE');
    } finally {
      localEngine.dispose();
    }
  });

  it('Case 3: chained transactions FILLET -> CHAMFER advance revisions rev-0 -> rev-1 -> rev-2', () => {
    const filletRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-chain-fillet',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'FILLET',
        featureId: 'fillet-step-1',
        radius: 2,
        targets: [TOP_RIGHT_EDGE_SELECTOR],
      },
    });
    expect(filletRes.ok).toBe(true);
    expect(filletRes.newRevision).toBe('rev-1');
    expect(filletRes.evidence?.operationType).toBe('FILLET');
    expect(filletRes.evidence?.faceCount).toBe(7);

    const chamferRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-chain-chamfer',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'CHAMFER',
        featureId: 'chamfer-step-2',
        distance: 2,
        targets: [BOTTOM_LEFT_EDGE_SELECTOR],
      },
    });
    expect(chamferRes.ok).toBe(true);
    expect(chamferRes.newRevision).toBe('rev-2');
    expect(chamferRes.evidence?.operationType).toBe('CHAMFER');
    expect(chamferRes.evidence?.valid).toBe(true);
    expect(chamferRes.evidence?.faceCount).toBe(8);
    expect(chamferRes.evidence?.delta.faceCountDelta).toBe(1);
    expect(chamferRes.evidence?.delta.volumeDelta).toBeCloseTo(-(0.5 * 2 * 2 * 20), 2);

    expect(engine.getCurrentRevision()).toBe('rev-2');
    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].features).toHaveLength(4);
    expect(doc.bodies[0].tipFeatureId).toBe('chamfer-step-2');
  });

  it('Case 4: oversized CHAMFER distance=50 rolls back automatically and preserves rev-2 valid solid', () => {
    const anotherEdgeSelector = {
      kind: 'GEOMETRY_QUERY' as const,
      subType: 'EDGE' as const,
      cardinality: 'SINGLE' as const,
      query: {
        adjacentFaceNormals: [
          { x: 0, y: 0, z: 1 },
          { x: -1, y: 0, z: 0 },
        ],
      },
    };

    const failRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-chamfer-bad-d50',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: {
        type: 'CHAMFER',
        featureId: 'chamfer-bad-d50',
        distance: 50,
        targets: [anotherEdgeSelector],
      },
    });

    expect(failRes.ok).toBe(false);
    expect(failRes.rolledBack).toBe(true);
    expect(failRes.newRevision).toBe('rev-2');
    expect(engine.getCurrentRevision()).toBe('rev-2');

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].features).toHaveLength(4);
    expect(doc.bodies[0].features.some((f) => f.id === 'chamfer-bad-d50')).toBe(false);
    expect(doc.bodies[0].tipFeatureId).toBe('chamfer-step-2');

    const tipShape = engine.getShapeRegistry().get('chamfer-step-2');
    expect(tipShape).toBeDefined();
    const tipEv = extractBRepEvidence(oc, tipShape);
    expect(tipEv.valid).toBe(true);
    expect(tipEv.faceCount).toBe(8);
  });

  it('Case 5: explicit rollbackTo("rev-1") restores fillet-only 7-face solid accurately', () => {
    const rb = engine.rollbackTo('rev-1');
    expect(rb.ok).toBe(true);
    expect(rb.revision).toBe('rev-1');
    expect(engine.getCurrentRevision()).toBe('rev-1');

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].features).toHaveLength(3);
    expect(doc.bodies[0].tipFeatureId).toBe('fillet-step-1');

    const expectedFilletVol = 8000 - (2 * 2 - (Math.PI * 2 * 2) / 4) * 20;
    expect(rb.evidence?.valid).toBe(true);
    expect(rb.evidence?.faceCount).toBe(7);
    expect(rb.evidence?.volume).toBeCloseTo(expectedFilletVol, 2);

    const tipShape = engine.getShapeRegistry().get('fillet-step-1');
    expect(tipShape).toBeDefined();
    const tipEv = extractBRepEvidence(oc, tipShape);
    expect(tipEv.faceCount).toBe(7);
    expect(tipEv.volume).toBeCloseTo(expectedFilletVol, 2);
  });
});
