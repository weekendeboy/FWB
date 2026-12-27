import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { PadFeature, SketchFeature } from '../../types/features';
import type { OpenCascadeInstance } from '../../types/occ';
import { HeadlessTransactionEngine, extractBRepEvidence } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBoxDocument(size = 20): DocumentTree {
  const half = size * 0.5;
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
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: -half, y: -half }, end: { x: half, y: -half } },
      l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: half, y: -half }, end: { x: half, y: half } },
      l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: half, y: half }, end: { x: -half, y: half } },
      l4: { id: 'l4', type: 'LINE', isConstruction: false, start: { x: -half, y: half }, end: { x: -half, y: -half } },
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
    id: 'doc-headless-pocket',
    name: 'HeadlessPocketPart',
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
    normal: { x: 0, y: 0, z: 1 },
    centroidBounds: {
      min: { z: 19 },
      max: { z: 21 },
    },
  },
};

describe('HeadlessTransactionEngine — POCKET End-to-End (Real OCCT)', () => {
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

  it('Case 1: blind pocket (CIRCLE r=4, depth=10) on top face — PREVIEW zero side effects, COMMIT rev-1', () => {
    const expectedVolume = 8000 - Math.PI * 16 * 10;

    const previewRes = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-blind-preview',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        featureId: 'pocket-blind',
        sketchId: 'sketch-pocket-blind',
        name: 'TopBlindHole',
        plane: {
          kind: 'FACE',
          selector: TOP_FACE_SELECTOR,
        },
        profile: {
          kind: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 4,
        },
        depth: 10,
        isReversed: true,
      },
    });

    expect(previewRes.ok).toBe(true);
    expect(previewRes.mode).toBe('PREVIEW');
    expect(previewRes.newRevision).toBe('rev-0');
    expect(previewRes.evidence?.valid).toBe(true);
    expect(previewRes.evidence?.operationType).toBe('POCKET');
    expect(previewRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((previewRes.evidence?.volume ?? 0) - expectedVolume)).toBeLessThan(1e-2);
    expect(previewRes.evidence?.delta.volumeDelta).toBeLessThan(0);

    // Zero side effects after PREVIEW
    expect(engine.getCurrentRevision()).toBe('rev-0');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(2);
    expect(engine.getShapeRegistry().get('pocket-blind')).toBeUndefined();
    expect(engine.getShapeRegistry().get('sketch-pocket-blind')).toBeUndefined();

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-blind-commit',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      previewId: previewRes.previewId,
      operation: {
        type: 'POCKET',
        featureId: 'pocket-blind',
        sketchId: 'sketch-pocket-blind',
        name: 'TopBlindHole',
        plane: {
          kind: 'FACE',
          selector: TOP_FACE_SELECTOR,
        },
        profile: {
          kind: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 4,
        },
        depth: 10,
        isReversed: true,
      },
    });

    expect(commitRes.ok).toBe(true);
    expect(commitRes.mode).toBe('COMMIT');
    expect(commitRes.newRevision).toBe('rev-1');
    expect(commitRes.featureId).toBe('pocket-blind');
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((commitRes.evidence?.volume ?? 0) - expectedVolume)).toBeLessThan(1e-2);
    expect(commitRes.evidence?.delta.volumeDelta).toBeLessThan(0);

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].tipFeatureId).toBe('pocket-blind');
    expect(doc.bodies[0].features.map((f) => f.id)).toEqual([
      'sketch-base',
      'pad-base',
      'sketch-pocket-blind',
      'pocket-blind',
    ]);
  });

  it('Case 2: through-all pocket (CIRCLE r=4, isThroughAll=true) — COMMIT reduces volume to 8000 - π*16*20', () => {
    const expectedVolume = 8000 - Math.PI * 16 * 20;

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-through-commit',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'POCKET',
        featureId: 'pocket-through',
        sketchId: 'sketch-pocket-through',
        name: 'ThroughHole',
        plane: {
          kind: 'FACE',
          selector: TOP_FACE_SELECTOR,
        },
        profile: {
          kind: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 4,
        },
        isThroughAll: true,
        isReversed: true,
      },
    });

    expect(commitRes.ok).toBe(true);
    expect(commitRes.newRevision).toBe('rev-2');
    expect(commitRes.featureId).toBe('pocket-through');
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((commitRes.evidence?.volume ?? 0) - expectedVolume)).toBeLessThan(1e-2);
    expect(commitRes.evidence?.delta.volumeDelta).toBeLessThan(0);
  });

  it('Case 3: full cut removing entire Box (40x40 RECTANGLE isThroughAll=true) is rejected by Evidence Gate and auto-rolled back', () => {
    const revBefore = engine.getCurrentRevision();
    const featuresBefore = engine.getCurrentDocument().bodies[0].features.map((f) => f.id);
    const volBefore = extractBRepEvidence(oc, engine.getShapeRegistry().get('pocket-through')).after.volume;

    const previewRes = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-fullcut-preview',
      baseRevision: revBefore,
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        plane: {
          kind: 'FACE',
          selector: TOP_FACE_SELECTOR,
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 0, y: 0 },
          width: 40,
          height: 40,
        },
        isThroughAll: true,
        isReversed: true,
      },
    });

    expect(previewRes.ok).toBe(false);
    expect(previewRes.error?.code).toBe('EVIDENCE_GATE_FAILED');

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-fullcut-commit',
      baseRevision: revBefore,
      mode: 'COMMIT',
      operation: {
        type: 'POCKET',
        featureId: 'pocket-fullcut',
        sketchId: 'sketch-pocket-fullcut',
        plane: {
          kind: 'FACE',
          selector: TOP_FACE_SELECTOR,
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 0, y: 0 },
          width: 40,
          height: 40,
        },
        isThroughAll: true,
        isReversed: true,
      },
    });

    expect(commitRes.ok).toBe(false);
    expect(commitRes.rolledBack).toBe(true);
    expect(['EVIDENCE_GATE_FAILED', 'KERNEL_EXECUTION_FAILED']).toContain(commitRes.error?.code);
    expect(engine.getCurrentRevision()).toBe(revBefore);
    expect(engine.getCurrentDocument().bodies[0].features.map((f) => f.id)).toEqual(featuresBefore);
    expect(engine.getShapeRegistry().get('sketch-pocket-fullcut')).toBeUndefined();
    expect(engine.getShapeRegistry().get('pocket-fullcut')).toBeUndefined();

    const restoredEv = extractBRepEvidence(oc, engine.getShapeRegistry().get('pocket-through'));
    expect(restoredEv.volume).toBeCloseTo(volBefore, 3);
  });

  it('Case 4: rollbackTo("rev-0") accurately restores the original 8000 mm³ Box', () => {
    const rbRes = engine.rollbackTo('rev-0');

    expect(rbRes.ok).toBe(true);
    expect(rbRes.revision).toBe('rev-0');
    expect(engine.getCurrentRevision()).toBe('rev-0');
    expect(rbRes.evidence?.solidCount).toBe(1);
    expect(rbRes.evidence?.faceCount).toBe(6);
    expect(rbRes.evidence?.volume).toBeCloseTo(8000, 3);

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].tipFeatureId).toBe('pad-base');
    expect(doc.bodies[0].features.map((f) => f.id)).toEqual(['sketch-base', 'pad-base']);
  });
});
