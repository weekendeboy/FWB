import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { base64ToUint8Array } from '../../io/mesh/meshExportWriters';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { shapeRegistry as globalShapeRegistry } from '../cad/ShapeRegistry';
import { HeadlessTransactionEngine } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createEmptyDocument(id: string): DocumentTree {
  return {
    id,
    name: 'HeadlessExportEditPart',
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

function makeBackwardBladeSection(
  rStart: number,
  rEnd: number,
  halfThickness: number,
  sweepRad: number,
  twistRad: number,
  samples = 8
): Array<{ x: number; y: number }> {
  const upper: Array<{ x: number; y: number }> = [];
  const lower: Array<{ x: number; y: number }> = [];

  for (let i = 0; i <= samples; i += 1) {
    const t = i / samples;
    const r = rStart + (rEnd - rStart) * t;
    const theta = twistRad + sweepRad * Math.pow(t, 1.35);
    const cx = r * Math.cos(theta);
    const cy = r * Math.sin(theta);

    const dt = 0.001;
    const t2 = Math.min(1, t + dt);
    const t1 = Math.max(0, t - dt);
    const r2 = rStart + (rEnd - rStart) * t2;
    const th2 = twistRad + sweepRad * Math.pow(t2, 1.35);
    const r1 = rStart + (rEnd - rStart) * t1;
    const th1 = twistRad + sweepRad * Math.pow(t1, 1.35);

    const tx = r2 * Math.cos(th2) - r1 * Math.cos(th1);
    const ty = r2 * Math.sin(th2) - r1 * Math.sin(th1);
    const tLen = Math.hypot(tx, ty) || 1;
    const nx = -ty / tLen;
    const ny = tx / tLen;

    const taper = 1.0 - 0.12 * t;
    const offset = halfThickness * taper;

    upper.push({
      x: Number((cx + nx * offset).toFixed(4)),
      y: Number((cy + ny * offset).toFixed(4)),
    });
    lower.push({
      x: Number((cx - nx * offset).toFixed(4)),
      y: Number((cy - ny * offset).toFixed(4)),
    });
  }

  return [...upper, ...lower.reverse()];
}

describe('HeadlessTransactionEngine — EXPORT + EDIT_FEATURE + SUPPRESS + UNSUPPRESS + DELETE_FEATURE (Real OCCT)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    globalShapeRegistry.clear();
  }, 60_000);

  afterAll(() => {
    expect(globalShapeRegistry.size).toBe(0);
  });

  it('Impeller Benchmark: 6-step impeller EXPORT STL -> EDIT_FEATURE count 18->12 rebuilds cleanly -> re-EXPORT STL', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-impeller-export-edit'),
    });
    try {
      const secBottom = makeBackwardBladeSection(19, 68.2, 1.025, 0.62, 0.0, 6);
      const secMid = makeBackwardBladeSection(19, 68.2, 1.006, 0.66, 0.08, 6);
      const secTop = makeBackwardBladeSection(19, 68.2, 0.987, 0.7, 0.16, 6);

      const impellerCommands = [
        {
          schemaVersion: '1.0',
          commandId: 'step1_disc',
          baseRevision: 'rev-0',
          mode: 'COMMIT',
          operation: {
            type: 'PAD',
            name: 'ImpellerDisc',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 70 },
            depth: 4,
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 'step2_hub',
          baseRevision: 'rev-1',
          mode: 'COMMIT',
          operation: {
            type: 'PAD',
            name: 'ImpellerHub',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 4 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 20 },
            depth: 41,
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 'step3_blade_loft',
          baseRevision: 'rev-2',
          mode: 'COMMIT',
          operation: {
            type: 'LOFT',
            name: 'ImpellerBladeSeed',
            operation: 'ADD',
            isSolid: true,
            isRuled: false,
            sections: [
              {
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 3.5 },
                profile: { kind: 'POLYGON', points: secBottom },
              },
              {
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 22.5 },
                profile: { kind: 'POLYGON', points: secMid },
              },
              {
                plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 41.5 },
                profile: { kind: 'POLYGON', points: secTop },
              },
            ],
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 'step4_blade_pattern_18',
          baseRevision: 'rev-3',
          mode: 'COMMIT',
          operation: {
            type: 'PATTERN',
            name: 'ImpellerBlades18x',
            patternType: 'POLAR',
            sourceFeatureIds: [{ $ref: 'step3_blade_loft.featureId' }],
            count: 18,
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 'step5_shroud_ring',
          baseRevision: 'rev-4',
          mode: 'COMMIT',
          operation: {
            type: 'REVOLVE',
            name: 'ImpellerShroud',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front', offset: 0 },
            profile: { kind: 'RECTANGLE', center: { x: 59, y: 43 }, width: 22, height: 4 },
            axis: 'axis-y',
            angle: 360,
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 'step6_shaft_bore',
          baseRevision: 'rev-5',
          mode: 'COMMIT',
          operation: {
            type: 'POCKET',
            name: 'ShaftBore',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10 },
            isThroughAll: true,
          },
        },
      ];

      const buildRes = engine.executeBatch(impellerCommands, {
        atomic: true,
        autoChainRevision: true,
      });
      expect(buildRes.ok, JSON.stringify(buildRes.error)).toBe(true);
      expect(buildRes.finalRevision).toBe('rev-6');

      const vol18 = buildRes.results[5].evidence!.volume!;
      const patternFeatureId = buildRes.results[3].featureId!;
      expect(vol18).toBeGreaterThan(200_000);

      // 1. EXPORT all 4 formats on 18-blade impeller (read-only, revision stays rev-6)
      const expStl18 = engine.execute({
        schemaVersion: '1.0',
        commandId: 'exp-stl-18',
        baseRevision: 'rev-6',
        mode: 'COMMIT',
        operation: { type: 'EXPORT', format: 'STL', linearDeflection: 0.25 },
      });
      expect(expStl18.ok, JSON.stringify(expStl18.error)).toBe(true);
      expect(expStl18.newRevision).toBe('rev-6');
      expect(expStl18.operationType).toBe('EXPORT');
      const stl18Bytes = base64ToUint8Array(expStl18.data!.base64 as string);
      const tri18 = new DataView(stl18Bytes.buffer).getUint32(80, true);
      expect(tri18).toBe(expStl18.data!.triangleCount);
      expect(stl18Bytes.byteLength).toBe(84 + 50 * tri18);

      const expObj18 = engine.execute({
        schemaVersion: '1.0',
        commandId: 'exp-obj-18',
        baseRevision: 'rev-6',
        mode: 'PREVIEW',
        operation: { type: 'EXPORT', format: 'OBJ', linearDeflection: 0.25 },
      });
      expect(expObj18.ok, JSON.stringify(expObj18.error)).toBe(true);
      const objText = new TextDecoder().decode(
        base64ToUint8Array(expObj18.data!.base64 as string)
      );
      expect(objText).toContain('v ');
      expect(objText).toContain('f ');

      const expGlb18 = engine.execute({
        schemaVersion: '1.0',
        commandId: 'exp-glb-18',
        baseRevision: 'rev-6',
        mode: 'PREVIEW',
        operation: { type: 'EXPORT', format: 'GLB', linearDeflection: 0.25 },
      });
      expect(expGlb18.ok, JSON.stringify(expGlb18.error)).toBe(true);
      const glbBytes = base64ToUint8Array(expGlb18.data!.base64 as string);
      expect(new DataView(glbBytes.buffer).getUint32(0, true)).toBe(0x46546c67);

      const expStep18 = engine.execute({
        schemaVersion: '1.0',
        commandId: 'exp-step-18',
        baseRevision: 'rev-6',
        mode: 'PREVIEW',
        operation: { type: 'EXPORT', format: 'STEP' },
      });
      expect(expStep18.ok, JSON.stringify(expStep18.error)).toBe(true);
      const stepText = new TextDecoder().decode(
        base64ToUint8Array(expStep18.data!.base64 as string)
      );
      expect(stepText).toContain('ISO-10303-21');

      // 2. PREVIEW EDIT_FEATURE changing count 18 -> 12 leaves session untouched at rev-6 & 18 blades
      const editPreview = engine.execute({
        schemaVersion: '1.0',
        commandId: 'edit-blades-12-preview',
        baseRevision: 'rev-6',
        mode: 'PREVIEW',
        operation: {
          type: 'EDIT_FEATURE',
          featureId: patternFeatureId,
          params: { count: 12 },
        },
      });
      expect(editPreview.ok, JSON.stringify(editPreview.error)).toBe(true);
      expect(editPreview.newRevision).toBe('rev-6');
      expect(editPreview.evidence?.solidCount).toBe(1);
      const vol12Preview = editPreview.evidence!.volume!;
      expect(vol12Preview).toBeLessThan(vol18 - 5_000);
      expect(engine.inspectModel()?.evidence?.volume).toBeCloseTo(vol18, 2);

      // 3. COMMIT EDIT_FEATURE count 18 -> 12 rebuilds entire downstream tree (shroud + bore)
      const editCommit = engine.execute({
        schemaVersion: '1.0',
        commandId: 'edit-blades-12-commit',
        baseRevision: 'rev-6',
        mode: 'COMMIT',
        operation: {
          type: 'EDIT_FEATURE',
          featureId: patternFeatureId,
          params: { count: 12 },
        },
      });
      expect(editCommit.ok, JSON.stringify(editCommit.error)).toBe(true);
      expect(editCommit.newRevision).toBe('rev-7');
      expect(editCommit.evidence?.solidCount).toBe(1);
      expect(editCommit.evidence?.brepValid).toBe(true);
      expect(editCommit.evidence?.volume).toBeCloseTo(vol12Preview, 2);

      // 4. Re-EXPORT STL on 12-blade impeller succeeds with valid STL
      const expStl12 = engine.execute({
        schemaVersion: '1.0',
        commandId: 'exp-stl-12',
        baseRevision: 'rev-7',
        mode: 'COMMIT',
        operation: { type: 'EXPORT', format: 'STL', linearDeflection: 0.25 },
      });
      expect(expStl12.ok, JSON.stringify(expStl12.error)).toBe(true);
      expect(expStl12.newRevision).toBe('rev-7');
      const stl12Bytes = base64ToUint8Array(expStl12.data!.base64 as string);
      const tri12 = new DataView(stl12Bytes.buffer).getUint32(80, true);
      expect(stl12Bytes.byteLength).toBe(84 + 50 * tri12);
      expect(stl12Bytes.byteLength).toBeLessThan(stl18Bytes.byteLength);

      console.info(
        `[Impeller-Export-Edit-Benchmark] stl18=${stl18Bytes.byteLength}B (tri=${tri18}, vol=${vol18.toFixed(2)}), stl12=${stl12Bytes.byteLength}B (tri=${tri12}, vol=${editCommit.evidence!.volume!.toFixed(2)})`
      );
    } finally {
      engine.dispose();
    }
  }, 180_000);

  it('supports EDIT_FEATURE dimension updates, SUPPRESS/UNSUPPRESS, DELETE_FEATURE dependency guard/cascade, and atomic rollback on invalid params', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument('doc-lifecycle-ops'),
    });
    try {
      const setup = engine.executeBatch(
        [
          {
            schemaVersion: '1.0',
            commandId: 'pad1',
            baseRevision: 'rev-0',
            mode: 'COMMIT',
            operation: {
              type: 'PAD',
              featureId: 'pad-base',
              sketchId: 'sk-base',
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
              profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 20, height: 20 },
              depth: 10,
            },
          },
          {
            schemaVersion: '1.0',
            commandId: 'fillet1',
            baseRevision: 'rev-1',
            mode: 'COMMIT',
            operation: {
              type: 'FILLET',
              featureId: 'fillet-top',
              mode: 'CONSTANT',
              radius: 2,
              targets: [
                {
                  kind: 'GEOMETRY_QUERY',
                  subType: 'EDGE',
                  cardinality: 'SINGLE',
                  query: {
                    curveType: 'LINE',
                    adjacentFaceNormals: [
                      { x: 0, y: 1, z: 0 },
                      { x: 1, y: 0, z: 0 },
                    ],
                  },
                },
              ],
            },
          },
        ],
        { atomic: true, autoChainRevision: true }
      );
      expect(setup.ok, JSON.stringify(setup.error)).toBe(true);
      const volFilletR2 = setup.results[1].evidence!.volume!;
      expect(volFilletR2).toBeLessThan(4000);

      // Edit PAD depth 10 -> 20 (rebuilds PAD + downstream FILLET cleanly)
      const editPad = engine.execute({
        schemaVersion: '1.0',
        commandId: 'edit-pad-depth',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: {
          type: 'EDIT_FEATURE',
          featureId: 'pad-base',
          params: { depth: 20 },
        },
      });
      expect(editPad.ok, JSON.stringify(editPad.error)).toBe(true);
      expect(editPad.newRevision).toBe('rev-3');
      expect(editPad.evidence!.volume!).toBeGreaterThan(7900);
      expect(editPad.evidence!.volume!).toBeLessThan(8000);

      // Invalid EDIT_FEATURE param rolls back cleanly without corrupting rev-3
      const badEdit = engine.execute({
        schemaVersion: '1.0',
        commandId: 'edit-pad-invalid',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: {
          type: 'EDIT_FEATURE',
          featureId: 'pad-base',
          params: { depth: -5 },
        },
      });
      expect(badEdit.ok).toBe(false);
      expect(badEdit.error?.code).toBe('EDIT_PARAMS_INVALID');
      expect(engine.getCurrentRevision()).toBe('rev-3');
      expect(engine.inspectModel()?.evidence?.volume).toBeCloseTo(editPad.evidence!.volume!, 2);

      // SUPPRESS fillet -> restores exact sharp box 20*20*20 = 8000
      const supRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'sup-fillet',
        baseRevision: 'rev-3',
        mode: 'COMMIT',
        operation: { type: 'SUPPRESS', featureId: 'fillet-top' },
      });
      expect(supRes.ok, JSON.stringify(supRes.error)).toBe(true);
      expect(supRes.newRevision).toBe('rev-4');
      expect(supRes.evidence!.volume!).toBeCloseTo(8000, 1);

      // UNSUPPRESS fillet -> restores filleted volume (< 8000)
      const unsupRes = engine.execute({
        schemaVersion: '1.0',
        commandId: 'unsup-fillet',
        baseRevision: 'rev-4',
        mode: 'COMMIT',
        operation: { type: 'UNSUPPRESS', featureId: 'fillet-top' },
      });
      expect(unsupRes.ok, JSON.stringify(unsupRes.error)).toBe(true);
      expect(unsupRes.newRevision).toBe('rev-5');
      expect(unsupRes.evidence!.volume!).toBeCloseTo(editPad.evidence!.volume!, 2);

      // DELETE_FEATURE on sketch referenced by PAD returns FEATURE_HAS_DEPENDENTS
      const delRefused = engine.execute({
        schemaVersion: '1.0',
        commandId: 'del-sketch-blocked',
        baseRevision: 'rev-5',
        mode: 'COMMIT',
        operation: { type: 'DELETE_FEATURE', featureId: 'sk-base' },
      });
      expect(delRefused.ok).toBe(false);
      expect(delRefused.error?.code).toBe('FEATURE_HAS_DEPENDENTS');
      expect((delRefused.error?.details?.dependentFeatureIds as string[]) ?? []).toContain(
        'pad-base'
      );

      // DELETE_FEATURE on leaf fillet succeeds and restores sharp 8000 mm³ box
      const delLeaf = engine.execute({
        schemaVersion: '1.0',
        commandId: 'del-fillet-leaf',
        baseRevision: 'rev-5',
        mode: 'COMMIT',
        operation: { type: 'DELETE_FEATURE', featureId: 'fillet-top' },
      });
      expect(delLeaf.ok, JSON.stringify(delLeaf.error)).toBe(true);
      expect(delLeaf.newRevision).toBe('rev-6');
      expect(delLeaf.evidence!.volume!).toBeCloseTo(8000, 1);
    } finally {
      engine.dispose();
    }
  }, 120_000);
});
