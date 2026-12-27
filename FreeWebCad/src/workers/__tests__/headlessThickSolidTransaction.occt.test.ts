import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { PadFeature, SketchFeature, ThickSolidFeature } from '../../types/features';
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
    id: 'doc-headless-shell',
    name: 'HeadlessShellPart',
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

const TOP_FACE_SELECTOR = {
  kind: 'GEOMETRY_QUERY' as const,
  subType: 'FACE' as const,
  cardinality: 'SINGLE' as const,
  query: {
    surfaceType: 'PLANE' as const,
    normal: { x: 0, y: 0, z: 1 },
  },
};

const BOTTOM_RIGHT_EDGE_SELECTOR = {
  kind: 'GEOMETRY_QUERY' as const,
  subType: 'EDGE' as const,
  cardinality: 'SINGLE' as const,
  query: {
    adjacentFaceNormals: [
      { x: 0, y: 0, z: -1 },
      { x: 1, y: 0, z: 0 },
    ],
  },
};

describe('HeadlessTransactionEngine — THICK_SOLID End-to-End (Real OCCT)', () => {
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

  it('Case 1: PREVIEW with semantic top face normal (0,0,1) and thickness=2 has zero side effects', () => {
    const res = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-preview-t2',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'THICK_SOLID',
        thickness: 2,
        openingFaces: [TOP_FACE_SELECTOR],
      },
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('PREVIEW');
    expect(res.newRevision).toBe('rev-0');
    expect(typeof res.previewId).toBe('string');
    expect(res.rolledBack).toBe(false);
    expect(res.evidence?.valid).toBe(true);
    expect(res.evidence?.operationType).toBe('THICK_SOLID');
    expect(res.evidence?.delta.volumeDelta).toBeLessThan(0);
    expect(res.evidence?.delta.faceCountDelta).toBeGreaterThan(0);
    expect(res.evidence?.edgeSummary?.openEdges).toBe(0);
    expect(res.evidence?.edgeSummary?.nonManifoldEdges).toBe(0);

    // Zero side effects on committed rev-0 state
    expect(engine.getCurrentRevision()).toBe('rev-0');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(2);
    const baseShape = engine.getShapeRegistry().get('pad-base');
    expect(baseShape).toBeDefined();
    const baseEv = extractBRepEvidence(oc, baseShape);
    expect(baseEv.faceCount).toBe(6);
    expect(baseEv.volume).toBeCloseTo(8000, 3);
  });

  it('Case 2: COMMIT thickness=2 produces exact volume 20*20*20 - 16*16*18 = 3392 mm^3 and watertight B-Rep', () => {
    const expectedVolume = 20 * 20 * 20 - 16 * 16 * 18; // 3392

    const res = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-commit-t2',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'THICK_SOLID',
        featureId: 'shell-t2',
        name: 'TopOpenShell2mm',
        thickness: 2,
        openingFaces: [TOP_FACE_SELECTOR],
      },
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe('COMMIT');
    expect(res.newRevision).toBe('rev-1');
    expect(res.featureId).toBe('shell-t2');
    expect(res.rolledBack).toBe(false);
    expect(res.evidence?.valid).toBe(true);
    expect(res.evidence?.operationType).toBe('THICK_SOLID');
    expect(res.evidence?.edgeSummary?.openEdges).toBe(0);
    expect(res.evidence?.edgeSummary?.nonManifoldEdges).toBe(0);
    expect(Math.abs((res.evidence?.volume ?? 0) - expectedVolume)).toBeLessThan(1e-2);

    const doc = engine.getCurrentDocument();
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(doc.bodies[0].features).toHaveLength(3);
    expect(doc.bodies[0].tipFeatureId).toBe('shell-t2');
    const shellFeat = doc.bodies[0].features[2] as ThickSolidFeature;
    expect(shellFeat.type).toBe('THICK_SOLID');
    expect(shellFeat.thickness).toBe(2);
    expect(shellFeat.openingFaces).toHaveLength(1);
    expect(shellFeat.openingFaces[0].subType).toBe('FACE');

    const tipShape = engine.getShapeRegistry().get('shell-t2');
    expect(tipShape).toBeDefined();
    const tipEv = extractBRepEvidence(oc, tipShape);
    expect(tipEv.valid).toBe(true);
    expect(Math.abs((tipEv.volume ?? 0) - expectedVolume)).toBeLessThan(1e-2);
  });

  it('Case 3: unreasonable wall thickness=15 (> half-width 10mm) fails COMMIT and rolls back to rev-1', () => {
    const bottomFaceSelector = {
      kind: 'GEOMETRY_QUERY' as const,
      subType: 'FACE' as const,
      cardinality: 'SINGLE' as const,
      query: {
        surfaceType: 'PLANE' as const,
        normal: { x: 0, y: 0, z: -1 },
      },
    };

    const failRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-bad-t15',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'THICK_SOLID',
        featureId: 'shell-bad-t15',
        thickness: 15,
        openingFaces: [bottomFaceSelector],
      },
    });

    expect(failRes.ok).toBe(false);
    expect(failRes.rolledBack).toBe(true);
    expect(failRes.newRevision).toBe('rev-1');
    expect(engine.getCurrentRevision()).toBe('rev-1');

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].features).toHaveLength(3);
    expect(doc.bodies[0].features.some((f) => f.id === 'shell-bad-t15')).toBe(false);
    expect(doc.bodies[0].tipFeatureId).toBe('shell-t2');

    const tipShape = engine.getShapeRegistry().get('shell-t2');
    expect(tipShape).toBeDefined();
    const tipEv = extractBRepEvidence(oc, tipShape);
    expect(tipEv.valid).toBe(true);
    expect(Math.abs((tipEv.volume ?? 0) - 3392)).toBeLessThan(1e-2);
  });

  it('Case 4: chained transactions FILLET (R=2) -> THICK_SOLID (t=1.5) pass Evidence Gate and rollback cleanly to rev-1', () => {
    const chainEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20),
    });

    try {
      const filletRes = chainEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-chain-fillet-r2',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'FILLET',
          featureId: 'fillet-bottom-right',
          radius: 2,
          targets: [BOTTOM_RIGHT_EDGE_SELECTOR],
        },
      });
      expect(filletRes.ok).toBe(true);
      expect(filletRes.newRevision).toBe('rev-1');
      expect(filletRes.evidence?.valid).toBe(true);
      expect(filletRes.evidence?.operationType).toBe('FILLET');
      expect(filletRes.evidence?.faceCount).toBe(7);
      const filletVolume = filletRes.evidence?.volume ?? 0;

      const shellRes = chainEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-chain-shell-t15',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'THICK_SOLID',
          featureId: 'shell-after-fillet',
          thickness: 1.5,
          openingFaces: [TOP_FACE_SELECTOR],
        },
      });
      expect(shellRes.ok).toBe(true);
      expect(shellRes.newRevision).toBe('rev-2');
      expect(shellRes.evidence?.valid).toBe(true);
      expect(shellRes.evidence?.operationType).toBe('THICK_SOLID');
      expect(shellRes.evidence?.delta.volumeDelta).toBeLessThan(0);
      expect(shellRes.evidence?.edgeSummary?.openEdges).toBe(0);
      expect(shellRes.evidence?.edgeSummary?.nonManifoldEdges).toBe(0);

      const rb = chainEngine.rollbackTo('rev-1');
      expect(rb.ok).toBe(true);
      expect(rb.revision).toBe('rev-1');
      expect(chainEngine.getCurrentRevision()).toBe('rev-1');
      expect(chainEngine.getCurrentDocument().bodies[0].features).toHaveLength(3);
      expect(chainEngine.getCurrentDocument().bodies[0].tipFeatureId).toBe('fillet-bottom-right');
      expect(rb.evidence?.valid).toBe(true);
      expect(rb.evidence?.faceCount).toBe(7);
      expect(Math.abs((rb.evidence?.volume ?? 0) - filletVolume)).toBeLessThan(1e-2);
    } finally {
      chainEngine.dispose();
    }
  });
});
