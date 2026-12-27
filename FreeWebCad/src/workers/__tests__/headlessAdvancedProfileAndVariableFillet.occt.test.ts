import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { HeadlessTransactionEngine } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createEmptyDocument(id: string): DocumentTree {
  return {
    id,
    name: `Part_${id}`,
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

describe('HeadlessTransactionEngine — SLOT, ENTITIES & VARIABLE FILLET (Real OCCT)', () => {
  let oc: OpenCascadeInstance;
  const engines: HeadlessTransactionEngine[] = [];

  function makeEngine(id: string): HeadlessTransactionEngine {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument(id),
    });
    engines.push(engine);
    return engine;
  }

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  afterAll(() => {
    for (const engine of engines) {
      engine.dispose();
    }
  });

  it('Case 1: blank document PAD with SLOT profile — exact volume (20*10 + π*25)*10 ≈ 2785.398 mm³', () => {
    const engine = makeEngine('slot-pad');
    const expectedVolume = (20 * 10 + Math.PI * 25) * 10;

    const previewRes = engine.preview({
      schemaVersion: '1.0',
      commandId: 'cmd-slot-pad-preview',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        featureId: 'pad-slot-1',
        sketchId: 'sketch-slot-1',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'SLOT',
          center1: { x: -10, y: 0 },
          center2: { x: 10, y: 0 },
          radius: 5,
        },
        depth: 10,
      },
    });
    expect(previewRes.ok).toBe(true);
    expect(previewRes.newRevision).toBe('rev-0');
    expect(previewRes.evidence?.valid).toBe(true);
    expect(Math.abs((previewRes.evidence?.after.volume ?? 0) - expectedVolume)).toBeLessThan(1e-1);

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-slot-pad-commit',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        featureId: 'pad-slot-1',
        sketchId: 'sketch-slot-1',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'SLOT',
          center1: { x: -10, y: 0 },
          center2: { x: 10, y: 0 },
          radius: 5,
        },
        depth: 10,
      },
    });
    expect(commitRes.ok).toBe(true);
    expect(commitRes.newRevision).toBe('rev-1');
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.solidCount).toBe(1);
    expect(Math.abs((commitRes.evidence?.after.volume ?? 0) - expectedVolume)).toBeLessThan(1e-1);
    expect((commitRes.evidence?.after.surfaceTypeCounts?.CYLINDER ?? 0)).toBeGreaterThanOrEqual(2);
  });

  it('Case 2: blank document PAD with ENTITIES (closed LINE + ARC D-shape) — valid B-Rep with CYLINDER side face', () => {
    const engine = makeEngine('entities-dshape');
    const expectedVolume = 0.5 * Math.PI * 10 * 10 * 10; // ≈ 1570.796 mm³

    const commitRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-dshape-commit',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        featureId: 'pad-dshape-1',
        sketchId: 'sketch-dshape-1',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'ENTITIES',
          entities: [
            {
              type: 'LINE',
              id: 'd-chord',
              start: { x: 0, y: 10 },
              end: { x: 0, y: -10 },
            },
            {
              type: 'ARC',
              id: 'd-arc',
              center: { x: 0, y: 0 },
              radius: 10,
              startAngle: -Math.PI / 2,
              endAngle: Math.PI / 2,
            },
          ],
        },
        depth: 10,
      },
    });

    expect(commitRes.ok).toBe(true);
    expect(commitRes.newRevision).toBe('rev-1');
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.solidCount).toBe(1);
    expect((commitRes.evidence?.after.surfaceTypeCounts?.CYLINDER ?? 0)).toBeGreaterThanOrEqual(1);
    expect(Math.abs((commitRes.evidence?.after.volume ?? 0) - expectedVolume)).toBeLessThan(0.5);
  });

  it('Case 3: 30×30×20 box single-edge VARIABLE FILLET (startRadius=1, endRadius=4, SMOOTH) — PREVIEW zero pollution + COMMIT', () => {
    const engine = makeEngine('variable-fillet');

    const boxCommit = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-vf-base-box',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        featureId: 'pad-vf-box',
        sketchId: 'sketch-vf-box',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 30, height: 30 },
        depth: 20,
      },
    });
    expect(boxCommit.ok).toBe(true);
    expect(boxCommit.newRevision).toBe('rev-1');

    const vfCmd = {
      schemaVersion: '1.0' as const,
      commandId: 'cmd-vf-preview',
      baseRevision: 'rev-1',
      mode: 'PREVIEW' as const,
      operation: {
        type: 'FILLET' as const,
        featureId: 'fillet-var-1',
        name: 'VariableEdgeFillet',
        mode: 'VARIABLE' as const,
        variableSpecs: [
          {
            target: {
              kind: 'GEOMETRY_QUERY' as const,
              subType: 'EDGE' as const,
              cardinality: 'SINGLE' as const,
              query: {
                curveType: 'LINE' as const,
                nearestPoint: { point: { x: 0, y: -15, z: 20 }, maxDistance: 1 },
              },
            },
            startRadius: 1,
            endRadius: 4,
            transitionMode: 'SMOOTH' as const,
          },
        ],
      },
    };

    const previewRes = engine.preview(vfCmd);
    expect(previewRes.ok).toBe(true);
    expect(previewRes.newRevision).toBe('rev-1');
    expect(previewRes.rolledBack).toBe(false);
    expect(previewRes.evidence?.valid).toBe(true);
    expect((previewRes.evidence?.delta.newCurvedFaceCount ?? 0)).toBeGreaterThanOrEqual(1);
    expect(previewRes.evidence?.delta.volumeDelta ?? 0).toBeLessThan(0);

    // Zero side effects after PREVIEW
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(2);

    const commitRes = engine.commit({
      ...vfCmd,
      commandId: 'cmd-vf-commit',
      mode: 'COMMIT',
    });
    expect(commitRes.ok).toBe(true);
    expect(commitRes.newRevision).toBe('rev-2');
    expect(commitRes.featureId).toBe('fillet-var-1');
    expect(commitRes.evidence?.valid).toBe(true);
    expect((commitRes.evidence?.delta.newCurvedFaceCount ?? 0)).toBeGreaterThanOrEqual(1);
    expect(commitRes.evidence?.delta.volumeDelta ?? 0).toBeLessThan(0);

    const features = engine.getCurrentDocument().bodies[0].features;
    expect(features).toHaveLength(3);
    expect(features[2].type).toBe('FILLET');
  });
});
