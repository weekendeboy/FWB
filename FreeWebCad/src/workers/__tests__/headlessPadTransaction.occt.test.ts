import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { HeadlessTransactionEngine, extractBRepEvidence } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createEmptyDocument(): DocumentTree {
  return {
    id: 'doc-headless-pad',
    name: 'HeadlessPadPart',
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

describe('HeadlessTransactionEngine — PAD End-to-End (Real OCCT)', () => {
  let oc: OpenCascadeInstance;
  let engine!: HeadlessTransactionEngine;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument(),
    });
  }, 60_000);

  afterAll(() => {
    engine?.dispose();
  });

  it('Case 1: starts from blank DocumentTree, PREVIEW leaves zero side effects, COMMIT creates rev-1 8000 mm³ 6-face Box', () => {
    const previewRes = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-box-preview',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        featureId: 'pad-box',
        sketchId: 'sketch-box',
        name: 'BaseBox',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-front',
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 0, y: 0 },
          width: 20,
          height: 20,
        },
        depth: 20,
      },
    });

    expect(previewRes.ok).toBe(true);
    expect(previewRes.mode).toBe('PREVIEW');
    expect(previewRes.newRevision).toBe('rev-0');
    expect(previewRes.rolledBack).toBe(false);
    expect(previewRes.evidence?.valid).toBe(true);
    expect(previewRes.evidence?.operationType).toBe('PAD');
    expect(previewRes.evidence?.solidCount).toBe(1);
    expect(previewRes.evidence?.faceCount).toBe(6);
    expect(previewRes.evidence?.volume).toBeCloseTo(8000, 3);
    expect(previewRes.evidence?.before.solidCount).toBe(0);

    // Zero side effects after PREVIEW
    expect(engine.getCurrentRevision()).toBe('rev-0');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(0);
    expect(engine.getCurrentDocument().bodies[0].tipFeatureId).toBeNull();
    expect(engine.getShapeRegistry().get('pad-box')).toBeUndefined();
    expect(engine.getShapeRegistry().get('sketch-box')).toBeUndefined();

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-box-commit',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      previewId: previewRes.previewId,
      operation: {
        type: 'PAD',
        featureId: 'pad-box',
        sketchId: 'sketch-box',
        name: 'BaseBox',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-front',
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 0, y: 0 },
          width: 20,
          height: 20,
        },
        depth: 20,
      },
    });

    expect(commitRes.ok).toBe(true);
    expect(commitRes.mode).toBe('COMMIT');
    expect(commitRes.newRevision).toBe('rev-1');
    expect(commitRes.featureId).toBe('pad-box');
    expect(commitRes.rolledBack).toBe(false);
    expect(commitRes.evidence?.solidCount).toBe(1);
    expect(commitRes.evidence?.faceCount).toBe(6);
    expect(commitRes.evidence?.volume).toBeCloseTo(8000, 3);

    const doc = engine.getCurrentDocument();
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(doc.bodies[0].tipFeatureId).toBe('pad-box');
    expect(doc.bodies[0].features.map((f) => f.type)).toEqual(['SKETCH', 'PAD']);
    expect(doc.bodies[0].features.map((f) => f.id)).toEqual(['sketch-box', 'pad-box']);
  });

  it('Case 2: adds circular boss (r=5, depth=10) on rev-1 top face and fuses into a single solid', () => {
    const expectedVolume = 8000 + Math.PI * 5 * 5 * 10;

    const previewRes = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-boss-preview',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        featureId: 'pad-boss',
        sketchId: 'sketch-boss',
        name: 'TopBoss',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: {
              normal: { x: 0, y: 0, z: 1 },
            },
          },
        },
        profile: {
          kind: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 5,
        },
        depth: 10,
      },
    });

    expect(previewRes.ok).toBe(true);
    expect(previewRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((previewRes.evidence?.volume ?? 0) - expectedVolume)).toBeLessThan(1e-2);
    expect(engine.getCurrentRevision()).toBe('rev-1');

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-boss-commit',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      previewId: previewRes.previewId,
      operation: {
        type: 'PAD',
        featureId: 'pad-boss',
        sketchId: 'sketch-boss',
        name: 'TopBoss',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: {
              normal: { x: 0, y: 0, z: 1 },
            },
          },
        },
        profile: {
          kind: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 5,
        },
        depth: 10,
      },
    });

    expect(commitRes.ok).toBe(true);
    expect(commitRes.newRevision).toBe('rev-2');
    expect(commitRes.featureId).toBe('pad-boss');
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((commitRes.evidence?.volume ?? 0) - expectedVolume)).toBeLessThan(1e-2);
    expect(commitRes.evidence?.faceCount).toBe(8);

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].tipFeatureId).toBe('pad-boss');
    expect(doc.bodies[0].features.map((f) => f.type)).toEqual(['SKETCH', 'PAD', 'SKETCH', 'PAD']);
    expect(doc.bodies[0].features.map((f) => f.id)).toEqual([
      'sketch-box',
      'pad-box',
      'sketch-boss',
      'pad-boss',
    ]);
  });

  it('Case 3: rejects invalid profile (width <= 0) and missing FACE selector without polluting revision or DocumentTree', () => {
    const revBefore = engine.getCurrentRevision();
    const featuresBefore = engine.getCurrentDocument().bodies[0].features.length;

    const badWidthRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-bad-width',
      baseRevision: revBefore,
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-front',
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 0, y: 0 },
          width: 0,
          height: 10,
        },
        depth: 10,
      },
    });

    expect(badWidthRes.ok).toBe(false);
    expect(badWidthRes.error?.code).toBe('SCHEMA_VALIDATION_ERROR');
    expect(engine.getCurrentRevision()).toBe(revBefore);
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(featuresBefore);

    const missingFaceRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-missing-face',
      baseRevision: revBefore,
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        featureId: 'pad-orphan',
        sketchId: 'sketch-orphan',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'PERSISTENT_ID',
            subType: 'FACE',
            persistentId: 'non-existent-face:999',
          },
        },
        profile: {
          kind: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 3,
        },
        depth: 5,
      },
    });

    expect(missingFaceRes.ok).toBe(false);
    expect(missingFaceRes.error?.code).toBe('TOPO_REF_MISSING');
    expect(engine.getCurrentRevision()).toBe(revBefore);
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(featuresBefore);
    expect(engine.getShapeRegistry().get('sketch-orphan')).toBeUndefined();
    expect(engine.getShapeRegistry().get('pad-orphan')).toBeUndefined();
  });

  it('Case 4: rollbackTo("rev-1") accurately restores the 8000 mm³ Box', () => {
    const rbRes = engine.rollbackTo('rev-1');

    expect(rbRes.ok).toBe(true);
    expect(rbRes.revision).toBe('rev-1');
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(rbRes.evidence?.solidCount).toBe(1);
    expect(rbRes.evidence?.faceCount).toBe(6);
    expect(rbRes.evidence?.volume).toBeCloseTo(8000, 3);

    const doc = engine.getCurrentDocument();
    expect(doc.bodies[0].tipFeatureId).toBe('pad-box');
    expect(doc.bodies[0].features.map((f) => f.id)).toEqual(['sketch-box', 'pad-box']);

    const boxShape = engine.getShapeRegistry().get('pad-box');
    expect(boxShape).toBeDefined();
    const boxEv = extractBRepEvidence(oc, boxShape);
    expect(boxEv.faceCount).toBe(6);
    expect(boxEv.volume).toBeCloseTo(8000, 3);
  });
});
