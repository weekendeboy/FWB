import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { buildCapabilityManifest } from '../../utils/headlessCapabilityManifest';
import { HeadlessTransactionEngine, exportVerifiedSTEP } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createEmptyDocument(id: string): DocumentTree {
  return {
    id,
    name: 'HeadlessLoftSweepPart',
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

function makeAirfoilPolygon(chord: number, thickness: number): Array<{ x: number; y: number }> {
  const halfC = chord * 0.5;
  const halfT = thickness * 0.5;
  return [
    { x: -halfC, y: 0 },
    { x: -halfC * 0.4, y: halfT },
    { x: halfC * 0.35, y: halfT * 0.75 },
    { x: halfC, y: 0 },
    { x: halfC * 0.35, y: -halfT * 0.55 },
    { x: -halfC * 0.4, y: -halfT * 0.75 },
  ];
}

describe('HeadlessTransactionEngine — LOFT & SWEEP End-to-End (Real OCCT 8.0.2)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  afterAll(() => {
    // OCCT instance lifecycle is managed by the Vitest OCCT loader
  });

  it('LOFT manifest example (twisted blade): PREVIEW has no side effect; COMMIT builds single valid curved solid', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-loft-example'),
    });
    try {
      const manifest = buildCapabilityManifest();
      const previewRes = engine.preview({
        ...manifest.examples.partLoft,
        mode: 'PREVIEW',
      });
      expect(previewRes.ok, JSON.stringify(previewRes)).toBe(true);
      expect(previewRes.newRevision).toBe('rev-0');
      expect(previewRes.evidence?.solidCount).toBe(1);
      expect(previewRes.evidence?.brepValid).toBe(true);
      expect(previewRes.evidence?.edgeSummary?.openEdges).toBe(0);
      expect(previewRes.evidence?.edgeSummary?.nonManifoldEdges).toBe(0);

      const commitRes = engine.commit({
        ...manifest.examples.partLoft,
        commandId: 'cmd-loft-blade-commit',
      });
      expect(commitRes.ok, JSON.stringify(commitRes)).toBe(true);
      expect(commitRes.newRevision).toBe('rev-1');

      const ev = commitRes.evidence!;
      expect(ev.solidCount).toBe(1);
      expect(ev.brepValid).toBe(true);
      expect(ev.edgeSummary?.openEdges).toBe(0);
      expect(ev.edgeSummary?.nonManifoldEdges).toBe(0);
      // Area integral across sections: s0=80 mm², s1=80*0.7225=57.8 mm², s2=80*0.4225=33.8 mm²
      // Trapezoidal estimate over h=50: ((80+57.8)/2 + (57.8+33.8)/2) * 25 = ~2867.5 mm³
      expect(ev.volume!).toBeGreaterThan(2200);
      expect(ev.volume!).toBeLessThan(3500);
      // Verify genuine twist: Z bounding span exceeds untwisted width (4 mm -> > 10 mm at 50° twist)
      const zSpan = (ev.boundingBox!.max.z - ev.boundingBox!.min.z);
      expect(zSpan).toBeGreaterThan(8);
      // Verify height span Y = [0, 50]
      expect(ev.boundingBox!.min.y).toBeCloseTo(0, 2);
      expect(ev.boundingBox!.max.y).toBeCloseTo(50, 2);
      // Verify curved loft surface (not stepped planar pads)
      expect(ev.curvedFaceCount!).toBeGreaterThan(0);

      // Verify STEP export succeeds on committed twisted blade
      const bladeShape = engine.getShapeRegistry().get(commitRes.featureId!);
      expect(bladeShape).toBeDefined();
      const stepRes = exportVerifiedSTEP(oc, bladeShape);
      expect(stepRes.ok, JSON.stringify(stepRes.ok ? {} : stepRes)).toBe(true);
      if (stepRes.ok) {
        expect(stepRes.data.byteLength).toBeGreaterThan(1000);
      }
    } finally {
      engine.dispose();
    }
  });

  it('LOFT twisted airfoil turbine blade (POLYGON + non-uniform scale + rotateDeg + translate) builds single valid solid', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-loft-airfoil'),
    });
    try {
      const airfoil = makeAirfoilPolygon(24, 5);
      const res = engine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-turbine-airfoil',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'LOFT',
          name: 'TurbineAirfoilBlade',
          isSolid: true,
          isRuled: false,
          sections: [
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
              profile: { kind: 'POLYGON', points: airfoil },
              transform: { rotateDeg: 0, scale: { x: 1.0, y: 1.0 }, translate: { x: 0, y: 0 } },
            },
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 20 },
              profile: { kind: 'POLYGON', points: airfoil },
              transform: { rotateDeg: 18, scale: { x: 0.9, y: 0.85 }, translate: { x: 1.5, y: 0.5 } },
            },
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 45 },
              profile: { kind: 'POLYGON', points: airfoil },
              transform: { rotateDeg: 38, scale: { x: 0.72, y: 0.65 }, translate: { x: 3.0, y: 1.0 } },
            },
          ],
        },
      });
      expect(res.ok, JSON.stringify(res)).toBe(true);
      expect(res.evidence?.solidCount).toBe(1);
      expect(res.evidence?.brepValid).toBe(true);
      expect(res.evidence?.edgeSummary?.openEdges).toBe(0);
      expect(res.evidence?.edgeSummary?.nonManifoldEdges).toBe(0);
      expect(res.evidence?.volume).toBeGreaterThan(1500);
      expect(res.evidence?.curvedFaceCount).toBeGreaterThan(0);
      const zSpan = res.evidence!.boundingBox!.max.z - res.evidence!.boundingBox!.min.z;
      expect(zSpan).toBeGreaterThan(9);
    } finally {
      engine.dispose();
    }
  });

  it('LOFT rejects coplanar adjacent sections with LOFT_SECTIONS_INVALID and SUBTRACT without base solid with BASE_SOLID_MISSING', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-loft-errors'),
    });
    try {
      const coplanar = engine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-loft-coplanar',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'LOFT',
          sections: [
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 10 },
              profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 10, height: 10 },
            },
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 10 },
              profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 8, height: 8 },
            },
          ],
        },
      });
      expect(coplanar.ok).toBe(false);
      expect(coplanar.error?.code).toBe('LOFT_SECTIONS_INVALID');

      const subNoBase = engine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-loft-sub-nobase',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'LOFT',
          operation: 'SUBTRACT',
          sections: [
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
              profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
            },
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 15 },
              profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 3 },
            },
          ],
        },
      });
      expect(subNoBase.ok).toBe(false);
      expect(subNoBase.error?.code).toBe('BASE_SOLID_MISSING');
    } finally {
      engine.dispose();
    }
  });

  it('SWEEP manifest example (curved pipe along LINE+ARC+LINE path): builds single valid solid and exports STEP', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-sweep-example'),
    });
    try {
      const manifest = buildCapabilityManifest();
      const previewRes = engine.preview({
        ...manifest.examples.partSweep,
        mode: 'PREVIEW',
      });
      expect(previewRes.ok, JSON.stringify(previewRes)).toBe(true);
      expect(previewRes.newRevision).toBe('rev-0');
      expect(previewRes.evidence?.solidCount).toBe(1);
      expect(previewRes.evidence?.brepValid).toBe(true);

      const commitRes = engine.commit({
        ...manifest.examples.partSweep,
        commandId: 'cmd-sweep-pipe-commit',
      });
      expect(commitRes.ok, JSON.stringify(commitRes)).toBe(true);
      expect(commitRes.newRevision).toBe('rev-1');

      const ev = commitRes.evidence!;
      // Path length = 20 + (pi/2 * 20) + 20 = 71.416 mm; area = pi * 16 = 50.265 mm² -> vol ≈ 3590 mm³
      expect(ev.solidCount).toBe(1);
      expect(ev.brepValid).toBe(true);
      expect(ev.edgeSummary?.openEdges).toBe(0);
      expect(ev.edgeSummary?.nonManifoldEdges).toBe(0);
      expect(ev.volume!).toBeGreaterThan(3300);
      expect(ev.volume!).toBeLessThan(3900);

      const pipeShape = engine.getShapeRegistry().get(commitRes.featureId!);
      expect(pipeShape).toBeDefined();
      const stepRes = exportVerifiedSTEP(oc, pipeShape);
      expect(stepRes.ok, JSON.stringify(stepRes.ok ? {} : stepRes)).toBe(true);
      if (stepRes.ok) {
        expect(stepRes.data.byteLength).toBeGreaterThan(1000);
      }
    } finally {
      engine.dispose();
    }
  });

  it('SWEEP along existing solid edge (path kind EDGES) fuses into single solid', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-sweep-edges'),
    });
    try {
      const box = engine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-base-box',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 20 },
          depth: 10,
        },
      });
      expect(box.ok, JSON.stringify(box)).toBe(true);

      const sweepEdge = engine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-sweep-along-edge',
        baseRevision: box.newRevision,
        mode: 'COMMIT',
        operation: {
          type: 'SWEEP',
          profilePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right', offset: -10 },
          profile: { kind: 'CIRCLE', center: { x: -10, y: 10 }, radius: 2 },
          path: {
            kind: 'EDGES',
            targets: [
              {
                kind: 'GEOMETRY_QUERY',
                subType: 'EDGE',
                cardinality: 'SINGLE',
                query: {
                  curveType: 'LINE',
                  adjacentFaceNormals: [
                    { x: 0, y: 1, z: 0 },
                    { x: 0, y: 0, z: 1 },
                  ],
                },
              },
            ],
          },
          orientationMode: 'STANDARD',
          transitionMode: 'TRANSFORMED',
          mergeSolids: true,
        },
      });
      expect(sweepEdge.ok, JSON.stringify(sweepEdge)).toBe(true);
      expect(sweepEdge.evidence?.solidCount).toBe(1);
      expect(sweepEdge.evidence?.brepValid).toBe(true);
      expect(sweepEdge.evidence?.volume).toBeGreaterThan(box.evidence!.volume!);
    } finally {
      engine.dispose();
    }
  });

  it('SWEEP rejects disconnected path with SWEEP_PATH_INVALID', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-sweep-error'),
    });
    try {
      const badPath = engine.preview({
        schemaVersion: '1.0',
        commandId: 'cmd-sweep-disconnected',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'SWEEP',
          profilePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 3 },
          path: {
            kind: 'SKETCH',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
            entities: [
              { type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 10 } },
              { type: 'LINE', start: { x: 30, y: 30 }, end: { x: 30, y: 50 } },
            ],
          },
        },
      });
      expect(badPath.ok).toBe(false);
      expect(badPath.error?.code).toBe('SWEEP_PATH_INVALID');
    } finally {
      engine.dispose();
    }
  });
});
