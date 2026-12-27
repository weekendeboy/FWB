import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { WCADReader } from '../../io/wcad/WCADReader';
import { shapeRegistry as globalShapeRegistry } from '../cad/ShapeRegistry';
import { HeadlessTransactionEngine, exportVerifiedWCAD } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBlankDocument(id: string, name: string): DocumentTree {
  return {
    id,
    name,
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

describe('HeadlessTransactionEngine — Atomic Batch & Verified .wcad Round-Trip (Real OCCT)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    globalShapeRegistry.clear();
  }, 60_000);

  afterAll(() => {
    expect(globalShapeRegistry.size).toBe(0);
  });

  it('Case 1: atomic executeBatch rolls back completely to rev-0 on step 2 failure and rejects empty WCAD export', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBlankDocument('doc-batch-rollback', 'BatchRollbackPart'),
    });

    try {
      // Blank document has no solid -> BASE_SOLID_MISSING
      const emptyExport = engine.exportWCAD();
      expect(emptyExport.ok).toBe(false);
      if (!emptyExport.ok) {
        expect(emptyExport.errorCode).toBe('BASE_SOLID_MISSING');
      }

      // Atomic 3-step batch: PAD 20x20x20 -> valid FILLET R=2 -> invalid oversized FILLET R=99
      const batchRes = engine.executeBatch(
        [
          {
            schemaVersion: '1.0',
            commandId: 'batch-1-pad',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              featureId: 'pad-batch-base',
              sketchId: 'sketch-batch-base',
              name: 'BatchBaseBox',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
              profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 20 },
              depth: 20,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'batch-2-fillet-ok',
            baseRevision: 'rev-0', // intentionally stale to verify autoChainRevision chains from rev-1
            mode: 'COMMIT',
            operation: {
              type: 'FILLET',
              featureId: 'fillet-batch-ok',
              name: 'BatchValidFillet',
              radius: 2,
              targets: [
                {
                  kind: 'GEOMETRY_QUERY',
                  subType: 'EDGE',
                  cardinality: 'SINGLE',
                  query: {
                    adjacentFaceNormals: [
                      { x: 1, y: 0, z: 0 },
                      { x: 0, y: 1, z: 0 },
                    ],
                  },
                },
              ],
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'batch-3-fillet-fail',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'FILLET',
              featureId: 'fillet-batch-fail',
              name: 'BatchOversizedFillet',
              radius: 99,
              targets: [
                {
                  kind: 'GEOMETRY_QUERY',
                  subType: 'EDGE',
                  cardinality: 'SINGLE',
                  query: {
                    adjacentFaceNormals: [
                      { x: -1, y: 0, z: 0 },
                      { x: 0, y: -1, z: 0 },
                    ],
                  },
                },
              ],
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );

      expect(batchRes.ok).toBe(false);
      expect(batchRes.startRevision).toBe('rev-0');
      expect(batchRes.finalRevision).toBe('rev-0');
      expect(batchRes.failedStepIndex).toBe(2);
      expect(batchRes.rolledBack).toBe(true);
      expect(batchRes.results).toHaveLength(3);
      expect(batchRes.results[0].ok).toBe(true);
      expect(batchRes.results[0].newRevision).toBe('rev-1');
      expect(batchRes.results[1].ok).toBe(true);
      expect(batchRes.results[1].newRevision).toBe('rev-2');
      expect(batchRes.results[2].ok).toBe(false);

      expect(engine.getCurrentRevision()).toBe('rev-0');
      expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(0);
      expect(engine.getCurrentDocument().bodies[0].tipFeatureId).toBeNull();

      const auditActions = engine.getAuditLog().map((entry) => entry.action);
      expect(auditActions).toContain('ROLLBACK');
      expect(globalShapeRegistry.size).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('Case 2: industrial flange via executeBatch -> exportWCAD -> WCADReader.deserialize -> fresh engine rehydration (< 1e-2 mm³)', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBlankDocument('doc-industrial-flange', 'IndustrialFlange'),
    });

    let rehydratedEngine: HeadlessTransactionEngine | null = null;

    try {
      const topFlangeFaceSelector = {
        kind: 'GEOMETRY_QUERY' as const,
        subType: 'FACE' as const,
        cardinality: 'SINGLE' as const,
        query: {
          surfaceType: 'PLANE' as const,
          normal: { x: 0, y: 1, z: 0 },
          centroidBounds: { min: { y: 11.5 }, max: { y: 12.5 } },
        },
      };

      const batchRes = engine.executeBatch(
        [
          // Step 1: REVOLVE flange disc (r_in=10, r_out=35, height=12 along Y axis)
          {
            schemaVersion: '1.0',
            commandId: 'flange-1-revolve',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'REVOLVE',
              featureId: 'rev-flange',
              sketchId: 'sketch-flange',
              name: 'FlangeDisc',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
              profile: {
                kind: 'RECTANGLE',
                center: { x: 22.5, y: 6 },
                width: 25,
                height: 12,
              },
              axis: 'v-axis',
              angle: 360,
            },
          },
          // Step 2: HOLE counterbore mounting holes on top face (y = 12)
          {
            schemaVersion: '1.0',
            commandId: 'flange-2-hole',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'HOLE',
              featureId: 'hole-mount',
              sketchId: 'sketch-hole-mount',
              name: 'MountingCBoreHoles',
              plane: { kind: 'FACE', selector: topFlangeFaceSelector },
              centers: [
                { x: 0, y: 22.5 },
                { x: 0, y: -22.5 },
              ],
              holeType: 'COUNTERBORE',
              diameter: 4,
              cboreDiameter: 8,
              cboreDepth: 3,
              isThroughAll: true,
            },
          },
          // Step 3: PAD SLOT keyway boss on top face (y = 12, completely clear of holes and rim)
          {
            schemaVersion: '1.0',
            commandId: 'flange-3-slot-pad',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              featureId: 'pad-slot-boss',
              sketchId: 'sketch-slot-boss',
              name: 'KeywaySlotBoss',
              plane: { kind: 'FACE', selector: topFlangeFaceSelector },
              profile: {
                kind: 'SLOT',
                center1: { x: 18, y: 0 },
                center2: { x: 28, y: 0 },
                radius: 4,
              },
              depth: 6,
              mergeSolids: true,
            },
          },
          // Step 4: FILLET R=1.5 on outer bottom rim (y = 0, r = 35)
          {
            schemaVersion: '1.0',
            commandId: 'flange-4-fillet',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'FILLET',
              featureId: 'fillet-flange-rim',
              name: 'OuterRimFillet',
              radius: 1.5,
              targets: [
                {
                  kind: 'GEOMETRY_QUERY',
                  subType: 'EDGE',
                  cardinality: 'SINGLE',
                  query: {
                    curveType: 'CIRCLE',
                    centroidBounds: { min: { y: -0.5 }, max: { y: 0.5 } },
                    lengthRange: {
                      min: 2 * Math.PI * 34,
                      max: 2 * Math.PI * 36,
                    },
                  },
                },
              ],
            },
          },
          // Step 5: CHAMFER D=1 on inner bottom bore edge (y = 0, r = 10)
          {
            schemaVersion: '1.0',
            commandId: 'flange-5-chamfer',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'CHAMFER',
              featureId: 'chamfer-bore-rim',
              name: 'InnerBoreChamfer',
              distance: 1,
              targets: [
                {
                  kind: 'GEOMETRY_QUERY',
                  subType: 'EDGE',
                  cardinality: 'SINGLE',
                  query: {
                    curveType: 'CIRCLE',
                    centroidBounds: { min: { y: -0.5 }, max: { y: 0.5 } },
                    lengthRange: {
                      min: 2 * Math.PI * 9,
                      max: 2 * Math.PI * 11,
                    },
                  },
                },
              ],
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );

      expect(batchRes.ok, batchRes.error?.message).toBe(true);
      expect(batchRes.rolledBack).toBe(false);
      expect(batchRes.results).toHaveLength(5);
      expect(batchRes.finalRevision).toBe('rev-5');

      const originalVolume = batchRes.results[4].evidence?.after.volume ?? 0;
      expect(originalVolume).toBeGreaterThan(0);

      // Evidence gate blocks exportVerifiedWCAD when rule fails
      const tipShape = engine.getShapeRegistry().get('chamfer-bore-rim');
      expect(tipShape).toBeDefined();
      const blocked = exportVerifiedWCAD(oc, engine.getCurrentDocument(), tipShape, {
        rules: { minFaceDelta: 999 },
      });
      expect(blocked.ok).toBe(false);
      if (!blocked.ok) {
        expect(blocked.errorCode).toBe('EVIDENCE_GATE_FAILED');
      }

      // Export verified .wcad
      const wcadRes = engine.exportWCAD();
      expect(wcadRes.ok).toBe(true);
      if (!wcadRes.ok) {
        return;
      }
      expect(wcadRes.evidence.valid).toBe(true);
      expect(wcadRes.data.byteLength).toBeGreaterThan(0);

      // Deserialize with WCADReader and verify full parametric feature tree
      const unpacked = WCADReader.deserialize(wcadRes.data);
      expect(unpacked.meshes).toHaveLength(0);
      expect(unpacked.metadata.application).toBe('FreeWebCad-Headless');
      expect(unpacked.document.bodies).toHaveLength(1);
      const featureTypes = unpacked.document.bodies[0].features.map((f) => f.type);
      expect(featureTypes).toEqual([
        'SKETCH',
        'REVOLVE',
        'SKETCH',
        'HOLE',
        'SKETCH',
        'PAD',
        'FILLET',
        'CHAMFER',
      ]);

      // Rehydrate into a brand-new isolated HeadlessTransactionEngine
      rehydratedEngine = new HeadlessTransactionEngine({
        oc,
        initialDoc: unpacked.document,
      });

      const rehydratedInspection = rehydratedEngine.inspectModel(undefined, {
        includeEvidence: true,
      });
      expect(rehydratedInspection).not.toBeNull();
      expect(rehydratedInspection?.evidence?.valid).toBe(true);
      const rehydratedVolume = rehydratedInspection?.evidence?.after.volume ?? 0;
      expect(Math.abs(rehydratedVolume - originalVolume)).toBeLessThan(1e-2);

      expect(globalShapeRegistry.size).toBe(0);
    } finally {
      rehydratedEngine?.dispose();
      engine.dispose();
    }
  });
});
