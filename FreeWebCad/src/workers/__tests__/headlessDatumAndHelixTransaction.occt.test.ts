import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { buildCapabilityManifest } from '../../utils/headlessCapabilityManifest';
import { shapeRegistry as globalShapeRegistry } from '../cad/ShapeRegistry';
import { HeadlessTransactionEngine } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createEmptyDocument(id: string): DocumentTree {
  return {
    id,
    name: 'HeadlessDatumHelixPart',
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

describe('HeadlessTransactionEngine — Batch 1 Reference Geometry (Real OCCT 8.0.2)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    globalShapeRegistry.clear();
  }, 60_000);

  afterAll(() => {
    expect(globalShapeRegistry.size).toBe(0);
  });

  it('manifest Batch 1 examples (DATUM_PLANE, DATUM_LINE, DATUM_POINT, HELIX) pass PREVIEW with zero side-effect', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b1-manifest-preview'),
    });
    try {
      const manifest = buildCapabilityManifest();
      for (const key of ['partDatumPlane', 'partDatumLine', 'partDatumPoint', 'partHelix'] as const) {
        const res = engine.execute({ ...manifest.examples[key], mode: 'PREVIEW' });
        expect(res.ok, `${key}: ${JSON.stringify(res)}`).toBe(true);
        expect(res.mode).toBe('PREVIEW');
        expect(res.newRevision).toBe('rev-0');
        expect(res.data).toBeDefined();
      }
      expect(engine.getCurrentRevision()).toBe('rev-0');
      expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(0);
    } finally {
      engine.dispose();
    }
  });

  it('DATUM_PLANE (OFFSET, ANGLE, MIDPLANE) + downstream PAD via $ref preserves solid tipFeatureId', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b1-datum-planes'),
    });
    try {
      const batch = engine.executeBatch(
        [
          {
            schemaVersion: '1.0',
            commandId: 'step1_dp_offset',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_PLANE',
              mode: 'OFFSET',
              basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              offset: 20,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step2_dp_mid',
            baseRevision: 'rev-1',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_PLANE',
              mode: 'MIDPLANE',
              basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              secondPlane: { kind: 'DATUM_PLANE', planeId: { $ref: 'step1_dp_offset.featureId' } },
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step3_pad_on_mid',
            baseRevision: 'rev-2',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              plane: { kind: 'DATUM_PLANE', planeId: { $ref: 'step2_dp_mid.featureId' } },
              profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 10 },
              depth: 10,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step4_dp_angle',
            baseRevision: 'rev-3',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_PLANE',
              mode: 'ANGLE',
              basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              angle: 45,
              rotationAxis: { kind: 'AXIS_VECTOR', direction: { x: 1, y: 0, z: 0 } },
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );

      expect(batch.ok, JSON.stringify(batch)).toBe(true);
      expect(batch.finalRevision).toBe('rev-4');

      // Offset plane sits at Y = 20
      const dp1Origin = batch.results[0].data?.origin as { x: number; y: number; z: number };
      expect(dp1Origin.y).toBeCloseTo(20, 4);

      // Midplane between Y=0 and Y=20 sits at Y = 10
      const dp2Origin = batch.results[1].data?.origin as { x: number; y: number; z: number };
      expect(dp2Origin.y).toBeCloseTo(10, 4);

      // PAD built on midplane has volume 20*10*10 = 2000 and Y in [10, 20]
      const padEv = batch.results[2].evidence;
      expect(padEv?.passed).toBe(true);
      expect(padEv?.after.volume).toBeCloseTo(2000, 1);
      expect(padEv?.after.boundingBox?.min.y).toBeCloseTo(10, 2);
      expect(padEv?.after.boundingBox?.max.y).toBeCloseTo(20, 2);

      // Angle plane is rotated 45 deg around X axis, and tipFeatureId remains the PAD
      const dp4Normal = batch.results[3].data?.normal as { x: number; y: number; z: number };
      expect(Math.abs(dp4Normal.y)).toBeCloseTo(Math.SQRT1_2, 3);
      expect(Math.abs(dp4Normal.z)).toBeCloseTo(Math.SQRT1_2, 3);
      expect(engine.getCurrentDocument().bodies[0].tipFeatureId).toBe(batch.results[2].featureId);
    } finally {
      engine.dispose();
    }
  });

  it('DATUM_LINE (all 5 modes) & DATUM_POINT (all 5 modes) evaluate accurate 3D geometry', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b1-lines-points'),
    });
    try {
      const batch = engine.executeBatch(
        [
          {
            schemaVersion: '1.0',
            commandId: 'step1_cyl',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              profile: { kind: 'CIRCLE', center: { x: 10, y: 0 }, radius: 5 },
              depth: 20,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step2_pt_coords',
            baseRevision: 'rev-1',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_POINT',
              mode: 'COORDINATES',
              coordinates: { x: 0, y: 0, z: 0 },
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step3_pt_com',
            baseRevision: 'rev-2',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_POINT',
              mode: 'CENTER_OF_MASS',
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step4_pt_mid',
            baseRevision: 'rev-3',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_POINT',
              mode: 'MIDPOINT',
              point1: { kind: 'DATUM_POINT', pointId: { $ref: 'step2_pt_coords.featureId' } },
              point2: { kind: 'DATUM_POINT', pointId: { $ref: 'step3_pt_com.featureId' } },
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step4b_dp_x6',
            baseRevision: 'rev-4',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_PLANE',
              mode: 'OFFSET',
              basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
              offset: 6,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step4c_dp_y8',
            baseRevision: 'rev-5',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_PLANE',
              mode: 'OFFSET',
              basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              offset: 8,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step4d_dp_z12',
            baseRevision: 'rev-6',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_PLANE',
              mode: 'OFFSET',
              basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
              offset: 12,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step5_pt_3planes',
            baseRevision: 'rev-7',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_POINT',
              mode: 'THREE_PLANES',
              planes: [
                { kind: 'DATUM_PLANE', planeId: { $ref: 'step4b_dp_x6.featureId' } },
                { kind: 'DATUM_PLANE', planeId: { $ref: 'step4c_dp_y8.featureId' } },
                { kind: 'DATUM_PLANE', planeId: { $ref: 'step4d_dp_z12.featureId' } },
              ],
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step6_dl_two_pts',
            baseRevision: 'rev-5',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_LINE',
              mode: 'TWO_POINTS',
              point1: { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
              point2: { kind: 'POINT3D', point: { x: 0, y: 40, z: 0 } },
              displayLength: 40,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step7_pt_ratio',
            baseRevision: 'rev-6',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_POINT',
              mode: 'ON_CURVE_RATIO',
              datumLineId: { $ref: 'step6_dl_two_pts.featureId' },
              curveRatio: 0.75,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step8_dl_two_planes',
            baseRevision: 'rev-7',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_LINE',
              mode: 'TWO_PLANES',
              plane1: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
              plane2: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step9_dl_cyl_axis',
            baseRevision: 'rev-8',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_LINE',
              mode: 'CYLINDER_AXIS',
              target: {
                kind: 'GEOMETRY_QUERY',
                subType: 'FACE',
                cardinality: 'SINGLE',
                query: { surfaceType: 'CYLINDER' },
              },
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step10_dl_pt_normal',
            baseRevision: 'rev-9',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_LINE',
              mode: 'POINT_NORMAL',
              point1: { kind: 'POINT3D', point: { x: 5, y: 5, z: 5 } },
              normalPlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );

      expect(batch.ok, JSON.stringify(batch)).toBe(true);

      // Cylinder centered at (10, 10, 0)
      const comPos = batch.results[2].data?.position as { x: number; y: number; z: number };
      expect(comPos.x).toBeCloseTo(10, 2);
      expect(comPos.y).toBeCloseTo(10, 2);
      expect(comPos.z).toBeCloseTo(0, 2);

      // Midpoint between (0,0,0) and (10,10,0) is (5,5,0)
      const midPos = batch.results[3].data?.position as { x: number; y: number; z: number };
      expect(midPos.x).toBeCloseTo(5, 2);
      expect(midPos.y).toBeCloseTo(5, 2);

      // Three planes intersection at (6, 8, 12) (indices shifted by +3 due to 3 offset datum planes)
      const p3 = batch.results[7].data?.position as { x: number; y: number; z: number };
      expect(p3.x).toBeCloseTo(6, 2);
      expect(p3.y).toBeCloseTo(8, 2);
      expect(p3.z).toBeCloseTo(12, 2);

      // Ratio 0.75 along Y line
      const ratioPos = batch.results[9].data?.position as { x: number; y: number; z: number };
      expect(Math.abs(ratioPos.x)).toBeLessThan(1e-3);

      // Intersection of front (Z=0) and right (X=0) runs along +/-Y
      const twoPlDir = batch.results[10].data?.direction as { x: number; y: number; z: number };
      expect(Math.abs(twoPlDir.y)).toBeCloseTo(1, 3);

      // Cylinder axis passes through x=10 along +/-Y
      const cylOrigin = batch.results[11].data?.origin as { x: number; y: number; z: number };
      const cylDir = batch.results[11].data?.direction as { x: number; y: number; z: number };
      expect(cylOrigin.x).toBeCloseTo(10, 2);
      expect(Math.abs(cylDir.y)).toBeCloseTo(1, 3);

      // Point normal to plane-top has direction (0, 1, 0)
      const pnDir = batch.results[12].data?.direction as { x: number; y: number; z: number };
      expect(pnDir.y).toBeCloseTo(1, 3);
    } finally {
      engine.dispose();
    }
  });

  it('HELIX (constant, tapered, variable pitch) supports PREVIEW, COMMIT, rollback & error codes', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b1-helix'),
    });
    try {
      // 1. PREVIEW does not mutate revision or leak shapes
      const prevRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'helix-preview',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'HELIX',
          definitionMode: 'PITCH_AND_REVOLUTIONS',
          radius: 10,
          pitch: 4,
          revolutions: 3,
        },
      });
      expect(prevRes.ok, JSON.stringify(prevRes)).toBe(true);
      expect(prevRes.newRevision).toBe('rev-0');
      expect(prevRes.data?.height).toBeCloseTo(12, 3);
      expect(prevRes.data?.revolutions).toBeCloseTo(3, 3);
      expect(engine.getCurrentRevision()).toBe('rev-0');

      // 2. COMMIT constant + variable pitch helices
      const commit1 = engine.execute({
        schemaVersion: '1.0',
        commandId: 'helix-commit-1',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'HELIX',
          definitionMode: 'HEIGHT_AND_PITCH',
          radius: 8,
          height: 20,
          pitch: 5,
          taperAngleDeg: 5,
          taperOutward: true,
        },
      });
      expect(commit1.ok, JSON.stringify(commit1)).toBe(true);
      expect(commit1.newRevision).toBe('rev-1');
      expect(commit1.data?.revolutions).toBeCloseTo(4, 3);
      expect(engine.getShapeRegistry().has(commit1.featureId!)).toBe(true);

      const commit2 = engine.execute({
        schemaVersion: '1.0',
        commandId: 'helix-commit-var',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'HELIX',
          definitionMode: 'VARIABLE_PITCH',
          radius: 10,
          variablePitchRegions: [
            { revolution: 0, pitch: 4, diameter: 20 },
            { revolution: 1.5, pitch: 6, diameter: 20 },
            { revolution: 3, pitch: 8, diameter: 24 },
          ],
        },
      });
      expect(commit2.ok, JSON.stringify(commit2)).toBe(true);
      expect(commit2.newRevision).toBe('rev-2');

      // 3. Rollback cleanly restores rev-0
      const rb = engine.rollbackTo('rev-0');
      expect(rb.ok).toBe(true);
      expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(0);

      // 4. Structured error DATUM_REF_NOT_FOUND when referencing missing DATUM_PLANE
      const missingRef = engine.execute({
        schemaVersion: '1.0',
        commandId: 'dp-missing-ref',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'DATUM_PLANE',
          mode: 'OFFSET',
          basePlane: { kind: 'DATUM_PLANE', planeId: 'non-existent-dp' },
          offset: 10,
        },
      });
      expect(missingRef.ok).toBe(false);
      expect(missingRef.error?.code).toBe('DATUM_REF_NOT_FOUND');
    } finally {
      engine.dispose();
    }
  });

  it('resolves DATUM_PLANE referenced by name (not just featureId) in downstream PAD sketch', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-datum-by-name'),
    });
    try {
      const dpRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'dp-named',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'DATUM_PLANE',
          name: 'MyOffsetPlane',
          mode: 'OFFSET',
          basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          offset: 25,
        },
      });
      expect(dpRes.ok, JSON.stringify(dpRes)).toBe(true);

      // Reference the created datum plane by its human-readable name
      const padRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'pad-on-named-dp',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          name: 'ElevatedBlock',
          plane: { kind: 'DATUM_PLANE', planeId: 'MyOffsetPlane' },
          profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 10 },
          depth: 5,
        },
      });
      expect(padRes.ok, JSON.stringify(padRes)).toBe(true);
      expect(padRes.evidence?.volume).toBeCloseTo(1000, 1);
      expect(padRes.evidence?.boundingBox?.min.y).toBeCloseTo(25, 2);
      expect(padRes.evidence?.boundingBox?.max.y).toBeCloseTo(30, 2);
    } finally {
      engine.dispose();
    }
  });
});
