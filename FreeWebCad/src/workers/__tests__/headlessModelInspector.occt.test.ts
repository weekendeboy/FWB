import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { PadFeature, SketchFeature } from '../../types/features';
import type { OpenCascadeInstance } from '../../types/occ';
import { DAGEngine } from '../cad/DAGEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import {
  HeadlessTransactionEngine,
  extractBRepEvidence,
  inspectSolidTopology,
} from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBoxDocument(size = 20, id = 'doc-headless-inspector'): DocumentTree {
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
    id,
    name: 'HeadlessInspectorPart',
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

describe('Headless Model Inspector & Isolated Session (Real OCCT)', () => {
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

  it('Case 1: inspectModel() returns lossless pure-JSON summary with 6 faces, 12 edges, and persistentIds', () => {
    const inspection = engine.inspectModel();
    expect(inspection).not.toBeNull();
    if (!inspection) return;

    const roundTripped = JSON.parse(JSON.stringify(inspection));
    expect(roundTripped).toEqual(inspection);

    expect(inspection.revision).toBe('rev-0');
    expect(inspection.bodyId).toBe('body-1');
    expect(inspection.tipFeatureId).toBe('pad-base');
    expect(inspection.faceCount).toBe(6);
    expect(inspection.edgeCount).toBe(12);
    expect(inspection.faces).toHaveLength(6);
    expect(inspection.edges).toHaveLength(12);
    expect(inspection.truncatedFaces).toBe(false);
    expect(inspection.truncatedEdges).toBe(false);
    expect(inspection.evidence?.valid).toBe(true);
    expect(inspection.evidence?.volume).toBeCloseTo(8000, 3);

    for (let i = 0; i < inspection.faces.length; i += 1) {
      const f = inspection.faces[i];
      expect(f.subType).toBe('FACE');
      expect(f.localIndex).toBe(i);
      expect(f.persistentId).toBe(`pad-base:FACE:${i}`);
      expect(f.surfaceType).toBe('PLANE');
      expect(f.areaOrLength).toBeCloseTo(400, 3);
      expect(f.normalOrDirection).toBeDefined();
    }

    for (let i = 0; i < inspection.edges.length; i += 1) {
      const e = inspection.edges[i];
      expect(e.subType).toBe('EDGE');
      expect(e.localIndex).toBe(i);
      expect(e.persistentId).toBe(`pad-base:EDGE:${i}`);
      expect(e.curveType).toBe('LINE');
      expect(e.areaOrLength).toBeCloseTo(20, 3);
      expect(e.normalOrDirection).toBeDefined();
    }

    // Missing body returns null cleanly
    expect(engine.inspectModel('non-existent-body')).toBeNull();
  });

  it('Case 2: persistentId from inspectModel() closes the loop directly inside FILLET COMMIT', () => {
    const localEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20, 'doc-closed-loop'),
    });

    try {
      const before = localEngine.inspectModel();
      expect(before).not.toBeNull();
      const targetEdgeId = before!.edges[0].persistentId;
      expect(targetEdgeId).toBe('pad-base:EDGE:0');

      const commitRes = localEngine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-fillet-by-pid',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'FILLET',
          featureId: 'fillet-via-inspector',
          radius: 2,
          targets: [
            {
              kind: 'PERSISTENT_ID',
              subType: 'EDGE',
              persistentId: targetEdgeId,
            },
          ],
        },
      });

      expect(commitRes.ok).toBe(true);
      expect(commitRes.newRevision).toBe('rev-1');
      expect(commitRes.evidence?.valid).toBe(true);
      expect(commitRes.evidence?.faceCount).toBe(7);
      const expectedVol = 8000 - (2 * 2 - (Math.PI * 2 * 2) / 4) * 20;
      expect(Math.abs((commitRes.evidence?.volume ?? 0) - expectedVol)).toBeLessThan(1e-2);

      const after = localEngine.inspectModel();
      expect(after?.revision).toBe('rev-1');
      expect(after?.tipFeatureId).toBe('fillet-via-inspector');
      expect(after?.faceCount).toBe(7);
      expect(after?.faces.some((f) => f.surfaceType === 'CYLINDER')).toBe(true);
    } finally {
      localEngine.dispose();
    }
  });

  it('Case 3: maxFaces / maxEdges truncation flags and includeEvidence: false work accurately', () => {
    const partial = engine.inspectModel('body-1', {
      maxFaces: 2,
      maxEdges: 4,
      includeEvidence: false,
    });
    expect(partial).not.toBeNull();
    if (!partial) return;

    expect(partial.faceCount).toBe(6);
    expect(partial.edgeCount).toBe(12);
    expect(partial.faces).toHaveLength(2);
    expect(partial.edges).toHaveLength(4);
    expect(partial.truncatedFaces).toBe(true);
    expect(partial.truncatedEdges).toBe(true);
    expect(partial.evidence).toBeUndefined();

    // Exact boundary must not mark truncated
    const exact = engine.inspectModel('body-1', {
      maxFaces: 6,
      maxEdges: 12,
    });
    expect(exact?.truncatedFaces).toBe(false);
    expect(exact?.truncatedEdges).toBe(false);

    // Direct helper call must never dispose caller-owned shape
    const padShape = engine.getShapeRegistry().get('pad-base');
    const direct = inspectSolidTopology(oc, padShape, 'pad-base', {
      maxFaces: 0,
      maxEdges: 0,
      includeEvidence: false,
    });
    expect(direct.faces).toHaveLength(0);
    expect(direct.edges).toHaveLength(0);
    expect(direct.truncatedFaces).toBe(true);
    expect(direct.truncatedEdges).toBe(true);
    expect(extractBRepEvidence(oc, padShape).valid).toBe(true);
  });

  it('Case 4: isolated headlessEngine does not share or corrupt external ShapeRegistry / DAGEngine', () => {
    const externalRegistry = new ShapeRegistry();
    const externalDag = new DAGEngine(externalRegistry);
    externalDag.recomputeDocument(createBoxDocument(10, 'doc-external'), oc);

    const externalShapeBefore = externalRegistry.get('pad-base');
    expect(externalShapeBefore).toBeDefined();
    expect(extractBRepEvidence(oc, externalShapeBefore).volume).toBeCloseTo(1000, 2);

    // Create and mutate a completely isolated HeadlessTransactionEngine
    const isolated = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20, 'doc-isolated'),
    });
    expect(isolated.getShapeRegistry()).not.toBe(externalRegistry);
    expect(isolated.getDAGEngine()).not.toBe(externalDag);

    const isoInsp = isolated.inspectModel();
    expect(isoInsp?.evidence?.volume).toBeCloseTo(8000, 2);

    // Disposing isolated engine must NOT affect external registry or DAG
    isolated.dispose();
    const externalShapeAfter = externalRegistry.get('pad-base');
    expect(externalShapeAfter).toBeDefined();
    expect(extractBRepEvidence(oc, externalShapeAfter).volume).toBeCloseTo(1000, 2);

    // Re-create isolated engine, dispose external, verify isolated remains valid
    const isolated2 = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBoxDocument(20, 'doc-isolated-2'),
    });
    externalDag.clearFingerprints();
    externalDag.clearFeatureTools();
    externalDag.clearDocumentContext();
    externalRegistry.clear();
    expect(externalRegistry.get('pad-base')).toBeUndefined();

    const iso2Insp = isolated2.inspectModel();
    expect(iso2Insp?.evidence?.valid).toBe(true);
    expect(iso2Insp?.evidence?.volume).toBeCloseTo(8000, 2);
    isolated2.dispose();
  });
});
