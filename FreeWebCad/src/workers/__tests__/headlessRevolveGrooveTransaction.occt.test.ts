import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { HeadlessTransactionEngine, extractBRepEvidence } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createEmptyDocument(): DocumentTree {
  return {
    id: 'doc-headless-revolve-groove',
    name: 'HeadlessRevolveGroovePart',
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
        tipFeatureId: null,
        features: [],
      },
    ],
  };
}

describe('HeadlessTransactionEngine — REVOLVE & GROOVE End-to-End (Real OCCT)', () => {
  let oc: OpenCascadeInstance;
  let engine: HeadlessTransactionEngine;

  // Case 1 ring: x in [5, 15], y in [0, 20] revolved 360° around v-axis
  const RING_VOLUME = Math.PI * (15 * 15 - 5 * 5) * 20; // ≈ 12566.371 mm³
  // Case 2 groove: x in [12, 16], y in [6, 14] revolved 360° around v-axis
  const GROOVE_REMOVED_VOLUME = Math.PI * (15 * 15 - 12 * 12) * 8; // ≈ 2035.752 mm³
  const GROOVED_RING_VOLUME = RING_VOLUME - GROOVE_REMOVED_VOLUME; // ≈ 10530.619 mm³

  beforeAll(async () => {
    oc = await loadRealOCCT();
    engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument(),
    });
  }, 60_000);

  afterAll(() => {
    engine.dispose();
  });

  it('Case 1: blank document REVOLVE rectangle [x: 5..15, y: 0..20] around v-axis 360° — PREVIEW zero pollution + COMMIT rev-1', () => {
    const previewRes = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-revolve-ring-preview',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'REVOLVE',
        featureId: 'rev-ring',
        sketchId: 'sketch-rev-ring',
        name: 'BaseRing',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-front',
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 10, y: 10 },
          width: 10,
          height: 20,
        },
        axis: 'v-axis',
        angle: 360,
      },
    });

    expect(previewRes.ok).toBe(true);
    expect(previewRes.mode).toBe('PREVIEW');
    expect(previewRes.newRevision).toBe('rev-0');
    expect(previewRes.rolledBack).toBe(false);
    expect(previewRes.evidence?.valid).toBe(true);
    expect(previewRes.evidence?.operationType).toBe('REVOLVE');
    expect(previewRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((previewRes.evidence?.volume ?? 0) - RING_VOLUME)).toBeLessThan(1e-1);
    expect(previewRes.evidence?.before.solidCount).toBe(0);

    // Zero side effects after PREVIEW
    expect(engine.getCurrentRevision()).toBe('rev-0');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(0);
    expect(engine.getCurrentDocument().bodies[0].tipFeatureId).toBeNull();
    expect(engine.getShapeRegistry().get('rev-ring')).toBeUndefined();
    expect(engine.getShapeRegistry().get('sketch-rev-ring')).toBeUndefined();

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-revolve-ring-commit',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      previewId: previewRes.previewId,
      operation: {
        type: 'REVOLVE',
        featureId: 'rev-ring',
        sketchId: 'sketch-rev-ring',
        name: 'BaseRing',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-front',
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 10, y: 10 },
          width: 10,
          height: 20,
        },
        axis: 'v-axis',
        angle: 360,
      },
    });

    expect(commitRes.ok).toBe(true);
    expect(commitRes.mode).toBe('COMMIT');
    expect(commitRes.newRevision).toBe('rev-1');
    expect(commitRes.featureId).toBe('rev-ring');
    expect(commitRes.rolledBack).toBe(false);
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((commitRes.evidence?.volume ?? 0) - RING_VOLUME)).toBeLessThan(1e-1);

    const doc = engine.getCurrentDocument();
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(doc.bodies[0].tipFeatureId).toBe('rev-ring');
    expect(doc.bodies[0].features.map((f) => f.type)).toEqual(['SKETCH', 'REVOLVE']);
    expect(doc.bodies[0].features.map((f) => f.id)).toEqual(['sketch-rev-ring', 'rev-ring']);
  });

  it('Case 2: on rev-1, GROOVE rectangle [x: 12..16, y: 6..14] around v-axis 360° — COMMIT rev-2', () => {
    const previewRes = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-groove-preview',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'GROOVE',
        featureId: 'groove-outer',
        sketchId: 'sketch-groove-outer',
        name: 'OuterGroove',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-front',
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 14, y: 10 },
          width: 4,
          height: 8,
        },
        axis: 'v-axis',
        angle: 360,
      },
    });

    expect(previewRes.ok).toBe(true);
    expect(previewRes.mode).toBe('PREVIEW');
    expect(previewRes.newRevision).toBe('rev-1');
    expect(previewRes.evidence?.valid).toBe(true);
    expect(previewRes.evidence?.operationType).toBe('GROOVE');
    expect(previewRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((previewRes.evidence?.volume ?? 0) - GROOVED_RING_VOLUME)).toBeLessThan(1e-1);
    expect(Math.abs(-(previewRes.evidence?.delta.volumeDelta ?? 0) - GROOVE_REMOVED_VOLUME)).toBeLessThan(1e-1);
    expect(engine.getCurrentRevision()).toBe('rev-1');

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-groove-commit',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      previewId: previewRes.previewId,
      operation: {
        type: 'GROOVE',
        featureId: 'groove-outer',
        sketchId: 'sketch-groove-outer',
        name: 'OuterGroove',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-front',
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 14, y: 10 },
          width: 4,
          height: 8,
        },
        axis: 'v-axis',
        angle: 360,
      },
    });

    expect(commitRes.ok).toBe(true);
    expect(commitRes.mode).toBe('COMMIT');
    expect(commitRes.newRevision).toBe('rev-2');
    expect(commitRes.featureId).toBe('groove-outer');
    expect(commitRes.rolledBack).toBe(false);
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((commitRes.evidence?.volume ?? 0) - GROOVED_RING_VOLUME)).toBeLessThan(1e-1);
    expect(Math.abs(-(commitRes.evidence?.delta.volumeDelta ?? 0) - GROOVE_REMOVED_VOLUME)).toBeLessThan(1e-1);

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].tipFeatureId).toBe('groove-outer');
    expect(doc.bodies[0].features.map((f) => f.type)).toEqual([
      'SKETCH',
      'REVOLVE',
      'SKETCH',
      'GROOVE',
    ]);
    expect(doc.bodies[0].features.map((f) => f.id)).toEqual([
      'sketch-rev-ring',
      'rev-ring',
      'sketch-groove-outer',
      'groove-outer',
    ]);
  });

  it('Case 3: profile crossing axis [x: -2..5] fails explicitly and rolls back without polluting rev-2', () => {
    const revBefore = engine.getCurrentRevision();
    const featuresBefore = engine.getCurrentDocument().bodies[0].features.map((f) => f.id);
    const volBefore = extractBRepEvidence(oc, engine.getShapeRegistry().get('groove-outer')).after.volume;

    // Preview must fail cleanly
    const previewRes = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-cross-axis-preview',
      baseRevision: revBefore,
      mode: 'PREVIEW',
      operation: {
        type: 'GROOVE',
        featureId: 'groove-cross-preview',
        sketchId: 'sketch-groove-cross-preview',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 1.5, y: 10 }, // x: -2..5 crosses v-axis (x=0)
          width: 7,
          height: 8,
        },
        axis: 'v-axis',
        angle: 360,
      },
    });
    expect(previewRes.ok).toBe(false);
    expect(previewRes.error?.message).toMatch(/crosses the axis of revolution/i);
    expect(engine.getCurrentRevision()).toBe(revBefore);

    // Commit must fail and auto-rollback cleanly
    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-cross-axis-commit',
      baseRevision: revBefore,
      mode: 'COMMIT',
      operation: {
        type: 'GROOVE',
        featureId: 'groove-cross-commit',
        sketchId: 'sketch-groove-cross-commit',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 1.5, y: 10 }, // x: -2..5 crosses v-axis (x=0)
          width: 7,
          height: 8,
        },
        axis: 'v-axis',
        angle: 360,
      },
    });
    expect(commitRes.ok).toBe(false);
    expect(commitRes.rolledBack).toBe(true);
    expect(commitRes.error?.code).toBe('KERNEL_EXECUTION_FAILED');
    expect(commitRes.error?.message).toMatch(/crosses the axis of revolution/i);

    expect(engine.getCurrentRevision()).toBe('rev-2');
    expect(engine.getCurrentDocument().bodies[0].features.map((f) => f.id)).toEqual(featuresBefore);
    expect(engine.getShapeRegistry().get('sketch-groove-cross-commit')).toBeUndefined();
    expect(engine.getShapeRegistry().get('groove-cross-commit')).toBeUndefined();

    const restoredEv = extractBRepEvidence(oc, engine.getShapeRegistry().get('groove-outer'));
    expect(restoredEv.volume).toBeCloseTo(volBefore, 3);
  });

  it('Case 4: rollbackTo("rev-1") restores the ungrooved ring', () => {
    const rbRes = engine.rollbackTo('rev-1');

    expect(rbRes.ok).toBe(true);
    expect(rbRes.revision).toBe('rev-1');
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(rbRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((rbRes.evidence?.volume ?? 0) - RING_VOLUME)).toBeLessThan(1e-1);

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].tipFeatureId).toBe('rev-ring');
    expect(doc.bodies[0].features.map((f) => f.id)).toEqual(['sketch-rev-ring', 'rev-ring']);

    const ringShape = engine.getShapeRegistry().get('rev-ring');
    expect(ringShape).toBeDefined();
    const ringEv = extractBRepEvidence(oc, ringShape);
    expect(Math.abs(ringEv.after.volume - RING_VOLUME)).toBeLessThan(1e-1);
  });

  it('Bonus: LINE_2D construction axis creates construction line entity and computes exact volume', () => {
    const localEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument(),
    });
    try {
      // Axis at x = 2, profile rectangle x in [7, 12], y in [0, 10] -> R_in = 5, R_out = 10, H = 10
      const expectedVol = Math.PI * (10 * 10 - 5 * 5) * 10; // 750π ≈ 2356.194 mm³
      const commitRes = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-rev-line2d-commit',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'REVOLVE',
          featureId: 'rev-l2d',
          sketchId: 'sketch-rev-l2d',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: {
            kind: 'RECTANGLE',
            center: { x: 9.5, y: 5 },
            width: 5,
            height: 10,
          },
          axis: {
            kind: 'LINE_2D',
            start: { x: 2, y: 0 },
            end: { x: 2, y: 20 },
          },
          angle: 360,
        },
      });

      expect(commitRes.ok).toBe(true);
      expect(commitRes.evidence?.solidCount).toBe(1);
      expect(Math.abs((commitRes.evidence?.volume ?? 0) - expectedVol)).toBeLessThan(1e-1);

      const sketchFeat = localEngine.getCurrentDocument().bodies[0].features[0];
      expect(sketchFeat.type).toBe('SKETCH');
      if (sketchFeat.type === 'SKETCH') {
        const axisEnt = sketchFeat.entities['sketch-rev-l2d-axis'];
        expect(axisEnt).toBeDefined();
        expect(axisEnt?.type).toBe('LINE');
        expect(axisEnt?.isConstruction).toBe(true);
      }

      const revFeat = localEngine.getCurrentDocument().bodies[0].features[1];
      expect(revFeat.type).toBe('REVOLVE');
      if (revFeat.type === 'REVOLVE') {
        expect(revFeat.axisRef).toBe('sketch-rev-l2d-axis');
      }
    } finally {
      localEngine.dispose();
    }
  });
});
