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
    name: 'HeadlessSurfaceMoldPart',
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

function addBoxPad(engine: HeadlessTransactionEngine, width = 40, height = 30, depth = 20) {
  const rev = engine.getCurrentRevision();
  const res = engine.execute({
    schemaVersion: '1.0',
    commandId: `pad-box-${rev}`,
    baseRevision: rev,
    mode: 'COMMIT',
    operation: {
      type: 'PAD',
      featureId: 'pad-box',
      plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
      profile: {
        kind: 'RECTANGLE',
        width,
        height,
        center: { x: 0, y: 0 },
      },
      depth,
    },
  });
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return res;
}

describe('HeadlessTransactionEngine — Batch 6 Surface & Mold (Real OCCT 8.0.2)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    globalShapeRegistry.clear();
  }, 60_000);

  afterAll(() => {
    expect(globalShapeRegistry.size).toBe(0);
  });

  it('runs standalone manifest surface examples in PREVIEW mode with zero revision side-effects', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b6-manifest-surf'),
    });
    try {
      const manifest = buildCapabilityManifest();
      for (const key of [
        'partSurfaceExtrude',
        'partSurfaceRevolve',
        'partSurfaceSweep',
        'partSurfaceLoft',
      ] as const) {
        const res = engine.execute({ ...manifest.examples[key], mode: 'PREVIEW' });
        expect(res.ok, `${key}: ${JSON.stringify(res)}`).toBe(true);
        expect(res.mode).toBe('PREVIEW');
        expect(res.newRevision).toBe('rev-0');
        expect((res.data?.surfaceArea as number) ?? 0).toBeGreaterThan(0);
      }
      expect(engine.getCurrentRevision()).toBe('rev-0');
      expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(0);
    } finally {
      engine.dispose();
    }
  });

  it('commits SURFACE_EXTRUDE, SURFACE_REVOLVE, SURFACE_SWEEP, SURFACE_LOFT without altering solid tipFeatureId', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b6-create-surfaces'),
    });
    try {
      const padRes = addBoxPad(engine, 40, 30, 20);
      const originalTip = engine.getCurrentDocument().bodies[0].tipFeatureId;
      expect(originalTip).toBe(padRes.featureId);

      // SURFACE_EXTRUDE (40 * 25 = 1000 mm²)
      const extRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-s-ext',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_EXTRUDE',
          featureId: 's-ext-1',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 } }],
          },
          depth: 25,
        },
      });
      expect(extRes.ok, JSON.stringify(extRes)).toBe(true);
      expect(Math.abs((extRes.data?.surfaceArea as number) - 1000)).toBeLessThan(1.0);
      expect(engine.getCurrentDocument().bodies[0].tipFeatureId).toBe(originalTip);

      // SURFACE_REVOLVE (half cylinder: pi * 10 * 20 ≈ 628.318 mm²)
      const revRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-s-rev',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_REVOLVE',
          featureId: 's-rev-1',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 20 } }],
          },
          axis: { kind: 'LINE_2D', start: { x: 0, y: 0 }, end: { x: 0, y: 20 } },
          angle: 180,
        },
      });
      expect(revRes.ok, JSON.stringify(revRes)).toBe(true);
      expect(Math.abs((revRes.data?.surfaceArea as number) - Math.PI * 10 * 20)).toBeLessThan(2.0);

      // SURFACE_SWEEP (10 * 30 = 300 mm²)
      const swpRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-s-swp',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_SWEEP',
          featureId: 's-swp-1',
          profilePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: -5, y: 0 }, end: { x: 5, y: 0 } }],
          },
          path: {
            kind: 'SKETCH',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
            entities: [{ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 30, y: 0 } }],
          },
        },
      });
      expect(swpRes.ok, JSON.stringify(swpRes)).toBe(true);
      expect((swpRes.data?.surfaceArea as number) ?? 0).toBeGreaterThan(250);

      // SURFACE_LOFT (open frustum tube between R=10 and R=6, height 20)
      const loftRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-s-loft',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_LOFT',
          featureId: 's-loft-1',
          sections: [
            { plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' }, profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10 } },
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 20 },
              profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 6 },
            },
          ],
          isRuled: true,
        },
      });
      expect(loftRes.ok, JSON.stringify(loftRes)).toBe(true);
      expect((loftRes.data?.surfaceArea as number) ?? 0).toBeGreaterThan(900);
      expect(engine.getCurrentDocument().bodies[0].tipFeatureId).toBe(originalTip);
    } finally {
      engine.dispose();
    }
  });

  it('commits SURFACE_OFFSET (0mm copy + nonzero offset), SURFACE_TRIM, and SURFACE_FILL', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b6-edit-surfaces'),
    });
    try {
      addBoxPad(engine, 40, 30, 20);

      // SURFACE_OFFSET 0 mm (copy top face: 40 * 30 = 1200 mm²)
      const off0Res = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-s-off0',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_OFFSET',
          featureId: 's-off-0',
          targetFaces: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { normal: { x: 0, y: 1, z: 0 } },
            },
          ],
          offsetDistance: 0,
        },
      });
      expect(off0Res.ok, JSON.stringify(off0Res)).toBe(true);
      expect(Math.abs((off0Res.data?.surfaceArea as number) - 1200)).toBeLessThan(1.0);

      // SURFACE_OFFSET +5 mm
      const off5Res = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-s-off5',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_OFFSET',
          featureId: 's-off-5',
          targetFaces: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              query: { normal: { x: 0, y: 1, z: 0 } },
            },
          ],
          offsetDistance: 5,
        },
      });
      expect(off5Res.ok, JSON.stringify(off5Res)).toBe(true);
      expect(Math.abs((off5Res.data?.surfaceArea as number) - 1200)).toBeLessThan(1.0);

      // SURFACE_TRIM (trim s-off-0 with plane-right -> half area 600 mm²)
      const trimRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-s-trim',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_TRIM',
          featureId: 's-trim-1',
          targetSurfaceFeatureId: 's-off-0',
          tool: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
          keepSeedPoint: { x: 10, y: 20, z: 0 },
        },
      });
      expect(trimRes.ok, JSON.stringify(trimRes)).toBe(true);
      expect(Math.abs((trimRes.data?.surfaceArea as number) - 600)).toBeLessThan(5.0);

      // SURFACE_FILL (fill the 4 boundary edges of s-off-0 -> ~1200 mm²)
      const fillRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-s-fill',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_FILL',
          featureId: 's-fill-1',
          boundaries: [0, 1, 2, 3].map((localIndex) => ({
            edgeRef: {
              kind: 'EDGE' as const,
              featureId: 's-off-0',
              selector: { kind: 'LOCAL_INDEX' as const, subType: 'EDGE' as const, localIndex },
            },
            continuity: 'C0' as const,
          })),
        },
      });
      expect(fillRes.ok, JSON.stringify(fillRes)).toBe(true);
      expect((fillRes.data?.surfaceArea as number) ?? 0).toBeGreaterThan(1000);
    } finally {
      engine.dispose();
    }
  });

  it('commits SURFACE_SEW in both shell mode and tryFormSolid=true watertight solid mode', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b6-sew'),
    });
    try {
      // Build 6 faces of a 20 x 20 x 20 closed cube via SURFACE_OFFSET (0 mm) from a reference PAD
      addBoxPad(engine, 20, 20, 20);
      const faceNormals = [
        { id: 'f-top', n: { x: 0, y: 1, z: 0 } },
        { id: 'f-bot', n: { x: 0, y: -1, z: 0 } },
        { id: 'f-px', n: { x: 1, y: 0, z: 0 } },
        { id: 'f-nx', n: { x: -1, y: 0, z: 0 } },
        { id: 'f-pz', n: { x: 0, y: 0, z: 1 } },
        { id: 'f-nz', n: { x: 0, y: 0, z: -1 } },
      ];
      for (const f of faceNormals) {
        const res = engine.execute({
          schemaVersion: '1.0',
          commandId: `c-${f.id}`,
          baseRevision: engine.getCurrentRevision(),
          mode: 'COMMIT',
          operation: {
            type: 'SURFACE_OFFSET',
            featureId: f.id,
            sourceFeatureId: 'pad-box',
            targetFaces: [
              { kind: 'GEOMETRY_QUERY', subType: 'FACE', query: { normal: f.n } },
            ],
            offsetDistance: 0,
          },
        });
        expect(res.ok, `${f.id}: ${JSON.stringify(res)}`).toBe(true);
      }

      // Shell mode (2 adjacent faces -> open shell, tipFeatureId stays 'pad-box')
      const sewShell = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-sew-shell',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_SEW',
          featureId: 'sew-shell',
          surfaceFeatureIds: ['f-top', 'f-px'],
          tolerance: 0.1,
          tryFormSolid: false,
        },
      });
      expect(sewShell.ok, JSON.stringify(sewShell)).toBe(true);
      expect(sewShell.data?.solidCount).toBe(0);
      expect(sewShell.data?.faceCount).toBe(2);
      expect(engine.getCurrentDocument().bodies[0].tipFeatureId).toBe('pad-box');

      // Solid mode (6 faces -> watertight solid, volume = 8000 mm³, tipFeatureId updates)
      const sewSolid = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-sew-solid',
        baseRevision: engine.getCurrentRevision(),
        mode: 'COMMIT',
        operation: {
          type: 'SURFACE_SEW',
          featureId: 'sew-solid',
          surfaceFeatureIds: faceNormals.map((f) => f.id),
          tolerance: 0.1,
          tryFormSolid: true,
        },
      });
      expect(sewSolid.ok, JSON.stringify(sewSolid)).toBe(true);
      expect(sewSolid.evidence?.after.watertight).toBe(true);
      expect(sewSolid.evidence?.solidCount).toBe(1);
      expect(Math.abs((sewSolid.evidence?.volume ?? 0) - 8000)).toBeLessThan(1.0);
      expect(engine.getCurrentDocument().bodies[0].tipFeatureId).toBe('sew-solid');
    } finally {
      engine.dispose();
    }
  });

  it('executes PARTING_LINE, PARTING_SURFACE, and CORE_CAVITY with watertight halves and exact volume conservation', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b6-mold'),
    });
    try {
      // 40 x 30 x 20 box (volume = 24,000 mm³), Y from 0..20
      addBoxPad(engine, 40, 30, 20);
      const revBefore = engine.getCurrentRevision();

      // PARTING_LINE (auto-detect along +Y)
      const plRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-pl',
        baseRevision: revBefore,
        mode: 'PREVIEW',
        operation: {
          type: 'PARTING_LINE',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
        },
      });
      expect(plRes.ok, JSON.stringify(plRes)).toBe(true);
      expect(plRes.newRevision).toBe(revBefore);
      expect(plRes.data?.partingEdgeCount).toBe(4);
      expect(plRes.data?.isClosed).toBe(true);
      expect(plRes.data?.isCoplanar).toBe(true);
      expect(Math.abs((plRes.data?.totalLength as number) - 140)).toBeLessThan(0.5);

      // PARTING_SURFACE (PLANAR)
      const psPlanar = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-ps-planar',
        baseRevision: revBefore,
        mode: 'PREVIEW',
        operation: {
          type: 'PARTING_SURFACE',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          mode: 'PLANAR',
          extensionDistance: 20,
        },
      });
      expect(psPlanar.ok, JSON.stringify(psPlanar)).toBe(true);
      expect(psPlanar.newRevision).toBe(revBefore);
      expect(psPlanar.data?.isPlanar).toBe(true);
      expect((psPlanar.data?.surfaceArea as number) ?? 0).toBeGreaterThan(1200);

      // PARTING_SURFACE (AUTO_PARTING_LINE)
      const psAuto = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-ps-auto',
        baseRevision: revBefore,
        mode: 'PREVIEW',
        operation: {
          type: 'PARTING_SURFACE',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          mode: 'AUTO_PARTING_LINE',
          extensionDistance: 15,
        },
      });
      expect(psAuto.ok, JSON.stringify(psAuto)).toBe(true);
      expect((psAuto.data?.surfaceArea as number) ?? 0).toBeGreaterThan(1200);

      // CORE_CAVITY (margin uniform=15 -> stock 70 x 50 x 60 = 210,000 mm³, parting at Y=10)
      const ccRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'c-cc',
        baseRevision: revBefore,
        mode: 'PREVIEW',
        operation: {
          type: 'CORE_CAVITY',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          blockMargin: { uniform: 15 },
          partingElevation: 10,
        },
      });
      expect(ccRes.ok, JSON.stringify(ccRes)).toBe(true);
      expect(ccRes.newRevision).toBe(revBefore);
      expect(ccRes.data?.solidCount).toBe(2);
      expect(ccRes.data?.allWatertight).toBe(true);
      expect(Math.abs((ccRes.data?.stockVolume as number) - 210000)).toBeLessThan(1.0);
      expect(Math.abs((ccRes.data?.partVolume as number) - 24000)).toBeLessThan(1.0);
      expect((ccRes.data?.relativeConservationError as number) ?? 1).toBeLessThan(1e-4);

      // Repeat CORE_CAVITY 3 times to verify clean OCCTScope disposal
      for (let i = 0; i < 3; i += 1) {
        const rep = engine.execute({
          schemaVersion: '1.0',
          commandId: `c-cc-rep-${i}`,
          baseRevision: revBefore,
          mode: 'PREVIEW',
          operation: {
            type: 'CORE_CAVITY',
            pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
            blockMargin: { uniform: 15 },
            partingElevation: 10,
          },
        });
        expect(rep.ok).toBe(true);
      }
      expect(engine.getCurrentRevision()).toBe(revBefore);
    } finally {
      engine.dispose();
    }
  });
});
