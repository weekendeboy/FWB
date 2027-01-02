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
    name: 'HeadlessBatch2Part',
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

describe('HeadlessTransactionEngine — Batch 2 (RIB, BOOLEAN, SPLIT, MIRROR) (Real OCCT 8.0.2)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    globalShapeRegistry.clear();
  }, 60_000);

  afterAll(() => {
    expect(globalShapeRegistry.size).toBe(0);
  });

  it('RIB adds a structural stiffening gusset onto an L-bracket (PREVIEW zero side-effect + COMMIT)', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b2-rib'),
    });
    try {
      // Build an L-bracket on plane-front (XY): base [0,30]x[0,6] + vertical wall [0,6]x[0,26], extruded midplane Z in [-10, 10]
      const lBracket = engine.execute({
        schemaVersion: '1.0',
        commandId: 'step1_lbracket',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: {
            kind: 'POLYGON',
            points: [
              { x: 0, y: 0 },
              { x: 30, y: 0 },
              { x: 30, y: 6 },
              { x: 6, y: 6 },
              { x: 6, y: 26 },
              { x: 0, y: 26 },
            ],
          },
          depth: 20,
          isSymmetric: true,
        },
      });
      expect(lBracket.ok, JSON.stringify(lBracket)).toBe(true);
      const baseVol = lBracket.evidence!.after.volume;
      // Area = 30*6 + 6*20 = 300, depth 20 -> 6000 mm³
      expect(baseVol).toBeCloseTo(6000, 1);

      const ribOp = {
        type: 'RIB' as const,
        name: 'CenterGusset',
        plane: { kind: 'DEFAULT_PLANE' as const, planeId: 'plane-front' as const },
        profile: {
          kind: 'ENTITIES' as const,
          entities: [{ type: 'LINE' as const, start: { x: 6, y: 20 }, end: { x: 24, y: 6 } }],
        },
        thickness: 4,
        thicknessSide: 'BOTH' as const,
        extrusionMode: 'PARALLEL_TO_SKETCH' as const,
      };

      // PREVIEW check
      const prev = engine.execute({
        schemaVersion: '1.0',
        commandId: 'step2_rib_preview',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: ribOp,
      });
      expect(prev.ok, JSON.stringify(prev)).toBe(true);
      expect(prev.newRevision).toBe('rev-1');
      expect(prev.evidence?.passed).toBe(true);
      expect(prev.evidence!.after.volume).toBeGreaterThan(baseVol + 400);
      expect(engine.getCurrentRevision()).toBe('rev-1');

      // COMMIT check: right triangle gusset legs 18 (x: 6..24) and 14 (y: 6..20), area = 126, thickness 4 -> +504 mm³
      const commit = engine.execute({
        schemaVersion: '1.0',
        commandId: 'step2_rib_commit',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: ribOp,
      });
      expect(commit.ok, JSON.stringify(commit)).toBe(true);
      expect(commit.newRevision).toBe('rev-2');
      expect(commit.evidence?.passed).toBe(true);
      expect(commit.evidence!.after.volume - baseVol).toBeCloseTo(504, 0);
    } finally {
      engine.dispose();
    }
  });

  it('BOOLEAN executes CUT, FUSE, and COMMON on standalone multi-body pads via $ref with exact volume math', () => {
    const runBooleanCase = (opKind: 'FUSE' | 'CUT' | 'COMMON', expectedVolume: number) => {
      const engine = new HeadlessTransactionEngine({
        oc,
        initialDoc: createEmptyDocument(`doc-b2-bool-${opKind}`),
      });
      try {
        // Body A: [0, 20] x [0, 10] x [-10, 10] => V = 20*10*20 = 4000
        // Body B (mergeSolids: false): [10, 30] x [0, 10] x [-10, 10] => V = 4000, Overlap = 10*10*20 = 2000
        const batch = engine.executeBatch(
          [
            {
              schemaVersion: '1.0',
              commandId: 'step1_bodyA',
              baseRevision: 'rev-0',
              mode: 'COMMIT',
              operation: {
                type: 'PAD',
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
                profile: { kind: 'RECTANGLE', center: { x: 10, y: 0 }, width: 20, height: 20 },
                depth: 10,
              },
            },
            {
              schemaVersion: '1.0',
              commandId: 'step2_bodyB',
              baseRevision: 'rev-1',
              mode: 'COMMIT',
              operation: {
                type: 'PAD',
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
                profile: { kind: 'RECTANGLE', center: { x: 20, y: 0 }, width: 20, height: 20 },
                depth: 10,
                mergeSolids: false,
              },
            },
            {
              schemaVersion: '1.0',
              commandId: 'step3_bool',
              baseRevision: 'rev-2',
              mode: 'COMMIT',
              operation: {
                type: 'BOOLEAN',
                operation: opKind,
                targetBodyFeatureId: { $ref: 'step1_bodyA.featureId' },
                toolBodyFeatureIds: [{ $ref: 'step2_bodyB.featureId' }],
              },
            },
          ],
          { atomic: true, autoChainRevision: true }
        );
        expect(batch.ok, `${opKind}: ${JSON.stringify(batch)}`).toBe(true);
        const ev = batch.results[2].evidence;
        expect(ev?.passed).toBe(true);
        expect(ev?.after.volume).toBeCloseTo(expectedVolume, 0);
      } finally {
        engine.dispose();
      }
    };

    runBooleanCase('FUSE', 6000);
    runBooleanCase('CUT', 2000);
    runBooleanCase('COMMON', 2000);

    // Structured error BOOLEAN_TARGET_NOT_FOUND
    const errEngine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b2-bool-err'),
    });
    try {
      errEngine.execute({
        schemaVersion: '1.0',
        commandId: 'pad1',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 20 },
          depth: 10,
        },
      });
      const res = errEngine.execute({
        schemaVersion: '1.0',
        commandId: 'bool-missing',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'BOOLEAN',
          operation: 'CUT',
          targetBodyFeatureId: 'missing-body',
          toolBodyFeatureIds: ['pad1'],
        },
      });
      expect(res.ok).toBe(false);
      expect(res.error?.code).toBe('BOOLEAN_TARGET_NOT_FOUND');
    } finally {
      errEngine.dispose();
    }
  });

  it('SPLIT supports SLICE_APART, SPLIT with keptBodyIndices, offset plane, and SKETCH tool', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b2-split'),
    });
    try {
      // Box centered on origin: X in [-20, 20], Z in [-10, 10], Y in [0, 10] => V = 8000 mm³
      const pad = engine.execute({
        schemaVersion: '1.0',
        commandId: 'step1_box',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 20 },
          depth: 10,
        },
      });
      expect(pad.ok).toBe(true);
      expect(pad.evidence!.after.volume).toBeCloseTo(8000, 1);

      // 1. PREVIEW manifest partSplit (SLICE_APART across plane-right)
      const manifest = buildCapabilityManifest();
      const slicePreview = engine.execute({
        ...manifest.examples.partSplit,
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
      });
      expect(slicePreview.ok, JSON.stringify(slicePreview)).toBe(true);
      expect(slicePreview.newRevision).toBe('rev-1');
      expect(slicePreview.data?.allChunkCount).toBe(2);
      expect(slicePreview.data?.keptBodyCount).toBe(2);
      expect(slicePreview.evidence!.after.volume).toBeCloseTo(8000, 0);

      // 2. COMMIT SPLIT keeping only chunk [0] -> volume halves to 4000 mm³
      const splitKeepOne = engine.execute({
        schemaVersion: '1.0',
        commandId: 'step2_split_keep0',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'SPLIT',
          mode: 'SPLIT',
          tools: [{ kind: 'DEFAULT_PLANE', planeId: 'plane-right' }],
          keptBodyIndices: [0],
        },
      });
      expect(splitKeepOne.ok, JSON.stringify(splitKeepOne)).toBe(true);
      expect(splitKeepOne.data?.allChunkCount).toBe(2);
      expect(splitKeepOne.data?.keptBodyCount).toBe(1);
      expect(splitKeepOne.evidence!.after.volume).toBeCloseTo(4000, 0);

      // 3. Rollback to rev-1 and test SKETCH cutting tool (line along Z=0 splits into two 4000 mm³ halves)
      expect(engine.rollbackTo('rev-1').ok).toBe(true);
      const splitSketch = engine.execute({
        schemaVersion: '1.0',
        commandId: 'step2_split_sketch',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'SPLIT',
          mode: 'SLICE_APART',
          tools: [
            {
              kind: 'SKETCH',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              profile: {
                kind: 'ENTITIES',
                entities: [{ type: 'LINE', start: { x: -30, y: 0 }, end: { x: 30, y: 0 } }],
              },
            },
          ],
        },
      });
      expect(splitSketch.ok, JSON.stringify(splitSketch)).toBe(true);
      expect(splitSketch.data?.allChunkCount).toBe(2);
    } finally {
      engine.dispose();
    }
  });

  it('MIRROR works across DEFAULT_PLANE, custom DATUM_PLANE ($ref), and atomic rollback restores clean state', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-b2-mirror'),
    });
    try {
      // Off-center box X in [0, 20], Z in [-10, 10], Y in [0, 10] => V = 4000 mm³
      const pad = engine.execute({
        schemaVersion: '1.0',
        commandId: 'step1_halfbox',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'PAD',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'RECTANGLE', center: { x: 10, y: 0 }, width: 20, height: 20 },
          depth: 10,
        },
      });
      expect(pad.ok).toBe(true);
      expect(pad.evidence!.after.volume).toBeCloseTo(4000, 1);

      // 1. PREVIEW manifest partMirror (across plane-right at X=0 -> X in [-20, 20], V = 8000 mm³)
      const manifest = buildCapabilityManifest();
      const mirrorPrev = engine.execute({
        ...manifest.examples.partMirror,
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
      });
      expect(mirrorPrev.ok, JSON.stringify(mirrorPrev)).toBe(true);
      expect(mirrorPrev.newRevision).toBe('rev-1');
      expect(mirrorPrev.evidence!.after.volume).toBeCloseTo(8000, 0);

      // 2. Batch: create custom offset DATUM_PLANE at X=20, mirror across it via $ref -> X in [0, 40], V = 8000 mm³
      const mirrorBatch = engine.executeBatch(
        [
          {
            schemaVersion: '1.0',
            commandId: 'step2_dp_x20',
            baseRevision: 'rev-1',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_PLANE',
              mode: 'OFFSET',
              basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
              offset: 20,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step3_mirror_dp',
            baseRevision: 'rev-2',
            mode: 'COMMIT',
            operation: {
              type: 'MIRROR',
              mirrorPlane: { kind: 'DATUM_PLANE', planeId: { $ref: 'step2_dp_x20.featureId' } },
              mergeSolids: true,
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );
      expect(mirrorBatch.ok, JSON.stringify(mirrorBatch)).toBe(true);
      expect(mirrorBatch.finalRevision).toBe('rev-3');
      const mEv = mirrorBatch.results[1].evidence!;
      expect(mEv.passed).toBe(true);
      expect(mEv.after.volume).toBeCloseTo(8000, 0);
      expect(mEv.after.boundingBox?.min.x).toBeCloseTo(0, 1);
      expect(mEv.after.boundingBox?.max.x).toBeCloseTo(40, 1);

      // 3. Atomic batch failure rollback: DATUM_PLANE succeeds then invalid BOOLEAN fails -> rollback to rev-3
      const failBatch = engine.executeBatch(
        [
          {
            schemaVersion: '1.0',
            commandId: 'step4_dp_temp',
            baseRevision: 'rev-3',
            mode: 'COMMIT',
            operation: {
              type: 'DATUM_PLANE',
              mode: 'OFFSET',
              basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              offset: 50,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'step5_bad_bool',
            baseRevision: 'rev-4',
            mode: 'COMMIT',
            operation: {
              type: 'BOOLEAN',
              operation: 'CUT',
              targetBodyFeatureId: 'does-not-exist',
              toolBodyFeatureIds: ['also-missing'],
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );
      expect(failBatch.ok).toBe(false);
      expect(failBatch.rolledBack).toBe(true);
      expect(failBatch.finalRevision).toBe('rev-3');
      expect(failBatch.error?.code).toBe('BOOLEAN_TARGET_NOT_FOUND');
      expect(engine.getCurrentRevision()).toBe('rev-3');
    } finally {
      engine.dispose();
    }
  });
});
