import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { shapeRegistry as globalShapeRegistry } from '../cad/ShapeRegistry';
import { readStepStream } from '../cad/io/stepReader';
import {
  HeadlessTransactionEngine,
  exportVerifiedSTEP,
  exportVerifiedSTL,
  extractBRepEvidence,
} from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBlankDocument(): DocumentTree {
  return {
    id: 'doc-headless-export',
    name: 'HeadlessExportVerified',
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

describe('Headless Verified Export (STEP / Binary STL) & Isolation (Real OCCT)', () => {
  let oc: OpenCascadeInstance;
  let engine: HeadlessTransactionEngine;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    globalShapeRegistry.clear();
    engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBlankDocument(),
    });
  }, 60_000);

  afterAll(() => {
    engine.dispose();
  });

  it('returns BASE_SOLID_MISSING on blank document without polluting global shapeRegistry', () => {
    expect(globalShapeRegistry.size).toBe(0);

    const stepRes = engine.exportSTEP();
    expect(stepRes.ok).toBe(false);
    if (!stepRes.ok) {
      expect(stepRes.errorCode).toBe('BASE_SOLID_MISSING');
    }

    const stlRes = engine.exportSTL();
    expect(stlRes.ok).toBe(false);
    if (!stlRes.ok) {
      expect(stlRes.errorCode).toBe('BASE_SOLID_MISSING');
    }

    const directStepNull = exportVerifiedSTEP(oc, null);
    expect(directStepNull.ok).toBe(false);
    if (!directStepNull.ok) {
      expect(directStepNull.errorCode).toBe('BASE_SOLID_MISSING');
    }

    const directStlNull = exportVerifiedSTL(oc, null, 'missing-feat');
    expect(directStlNull.ok).toBe(false);
    if (!directStlNull.ok) {
      expect(directStlNull.errorCode).toBe('BASE_SOLID_MISSING');
    }

    expect(globalShapeRegistry.size).toBe(0);
  });

  it('builds PAD + POCKET + FILLET, exports verified STEP (round-trip vol < 1e-1) and Binary STL (exact 84 + 50*N)', () => {
    // 1. PAD 40x30x10 base
    const padRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'exp-1-pad',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        featureId: 'pad-base',
        sketchId: 'sketch-base',
        name: 'ExportBasePlate',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 30 },
        depth: 10,
      },
    });
    expect(padRes.ok).toBe(true);

    // 2. POCKET r=4 through-all center hole
    const pocketRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'exp-2-pocket',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'POCKET',
        featureId: 'pocket-bore',
        sketchId: 'sketch-bore',
        name: 'ExportBore',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: {
              normal: { x: 0, y: 0, z: 1 },
              centroidBounds: { min: { z: 9 }, max: { z: 11 } },
            },
          },
        },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
        isThroughAll: true,
        isReversed: true,
      },
    });
    expect(pocketRes.ok).toBe(true);

    // 3. FILLET R=2 on outer vertical edge (+X, +Y)
    const filletRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'exp-3-fillet',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: {
        type: 'FILLET',
        featureId: 'fillet-corner',
        name: 'ExportCornerFillet',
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
    });
    expect(filletRes.ok).toBe(true);
    const expectedVolume = filletRes.evidence?.after.volume ?? 0;
    expect(expectedVolume).toBeGreaterThan(0);

    // Export STEP and verify header + re-imported volume accuracy
    const stepRes = engine.exportSTEP();
    expect(stepRes.ok).toBe(true);
    if (stepRes.ok) {
      expect(stepRes.evidence.valid).toBe(true);
      const stepText = new TextDecoder().decode(stepRes.data);
      expect(stepText).toContain('ISO-10303-21');

      const scope = new OCCTScope();
      try {
        const reimported = scope.track(readStepStream(oc, stepRes.data));
        const reimportedEvidence = extractBRepEvidence(oc, reimported);
        expect(reimportedEvidence.valid).toBe(true);
        expect(Math.abs(reimportedEvidence.after.volume - expectedVolume)).toBeLessThan(1e-1);
      } finally {
        scope.dispose();
      }
    }

    // Export Binary STL and verify exact 84 + 50 * triangleCount byte length
    const stlRes = engine.exportSTL(undefined, 0.1);
    expect(stlRes.ok).toBe(true);
    if (stlRes.ok) {
      expect(stlRes.evidence.valid).toBe(true);
      expect(stlRes.data.byteLength).toBeGreaterThan(84);
      const triangleCount = new DataView(stlRes.data).getUint32(80, true);
      expect(triangleCount).toBeGreaterThan(0);
      expect(stlRes.data.byteLength).toBe(84 + 50 * triangleCount);
    }

    // Verify Evidence Gate blocks writer when custom gate rule fails
    const tipShape = engine.getShapeRegistry().get('fillet-corner');
    expect(tipShape).toBeDefined();
    const blockedStep = exportVerifiedSTEP(oc, tipShape, { minFaceDelta: 999 });
    expect(blockedStep.ok).toBe(false);
    if (!blockedStep.ok) {
      expect(blockedStep.errorCode).toBe('EVIDENCE_GATE_FAILED');
    }

    const blockedStl = exportVerifiedSTL(oc, tipShape, 'fillet-corner', 0.1, { minFaceDelta: 999 });
    expect(blockedStl.ok).toBe(false);
    if (!blockedStl.ok) {
      expect(blockedStl.errorCode).toBe('EVIDENCE_GATE_FAILED');
    }

    // Global UI shapeRegistry must remain completely untouched
    expect(globalShapeRegistry.size).toBe(0);
  });
});
