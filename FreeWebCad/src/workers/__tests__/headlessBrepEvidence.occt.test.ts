import { beforeAll, describe, expect, it } from 'vitest';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import { createTopoDSCompound } from '../cad/occtCompat';
import { extractBRepEvidence, evaluateEvidenceGate } from '../cad/headless/brepEvidence';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function makeBox(
  oc: OpenCascadeInstance,
  dx: number,
  dy: number,
  dz: number,
  scope: OCCTScope
): TopoDS_Shape {
  const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
  const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(origin, dx, dy, dz));
  return scope.track(mkBox.Shape());
}

describe('Headless B-Rep Evidence Extractor & Gate (Real OCCT)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  it('extracts accurate evidence for a 20x20x20 box and survives JSON round-trip', () => {
    const scope = new OCCTScope();
    try {
      const box = makeBox(oc, 20, 20, 20, scope);
      const evidence = extractBRepEvidence(oc, box);

      expect(evidence.valid).toBe(true);
      expect(evidence.brepValid).toBe(true);
      expect(evidence.solidCount).toBe(1);
      expect(evidence.faceCount).toBe(6);
      expect(evidence.edgeCount).toBe(12);
      expect(evidence.volume).toBeCloseTo(8000, 4);
      expect(evidence.surfaceArea).toBeCloseTo(2400, 4);
      expect(evidence.boundingBox).not.toBeNull();
      expect(evidence.boundingBox!.min.x).toBeCloseTo(0, 5);
      expect(evidence.boundingBox!.min.y).toBeCloseTo(0, 5);
      expect(evidence.boundingBox!.min.z).toBeCloseTo(0, 5);
      expect(evidence.boundingBox!.max.x).toBeCloseTo(20, 5);
      expect(evidence.boundingBox!.max.y).toBeCloseTo(20, 5);
      expect(evidence.boundingBox!.max.z).toBeCloseTo(20, 5);
      expect(evidence.surfaceTypeCounts?.PLANE).toBe(6);
      expect(evidence.curvedFaceCount).toBe(0);

      const gate = evaluateEvidenceGate(evidence);
      expect(gate.passed).toBe(true);
      expect(gate.failedChecks).toEqual([]);

      const roundTripped = JSON.parse(JSON.stringify(evidence)) as typeof evidence;
      expect(roundTripped).toEqual(evidence);
    } finally {
      scope.dispose();
    }
  });

  it('computes exact fillet delta against beforeEvidence on a single R=2 edge', () => {
    const scope = new OCCTScope();
    try {
      const L = 20;
      const R = 2;
      const box = makeBox(oc, L, L, L, scope);
      const beforeEvidence = extractBRepEvidence(oc, box);

      const subIndex = buildSubShapeIndex(oc, box, scope);
      expect(subIndex.edgeCount).toBe(12);

      const targetRef = {
        persistentId: 'box:edge:0',
        sourceFeatureId: 'box-1',
        subType: 'EDGE' as const,
        localIndex: 0,
        fingerprint: computeSubShapeFingerprint(oc, subIndex.edges[0], 'EDGE', scope, box, 'box-1'),
      };

      const filleted = makeFilletChamfer(
        oc,
        {
          type: 'FILLET',
          baseShape: box,
          radius: R,
          targetEdges: [targetRef],
        },
        scope
      );

      const afterEvidence = extractBRepEvidence(oc, filleted, { beforeEvidence });
      const expectedVolumeDelta = -(R * R - (Math.PI * R * R) / 4) * L;

      expect(afterEvidence.valid).toBe(true);
      expect(afterEvidence.brepValid).toBe(true);
      expect(afterEvidence.delta.solidCountDelta).toBe(0);
      expect(afterEvidence.delta.faceCountDelta).toBe(1);
      expect(afterEvidence.delta.newCurvedFaceCount).toBeGreaterThanOrEqual(1);
      expect(afterEvidence.surfaceTypeCounts?.CYLINDER).toBe(1);
      expect(afterEvidence.delta.volumeDelta).toBeLessThan(0);
      expect(Math.abs(afterEvidence.delta.volumeDelta - expectedVolumeDelta)).toBeLessThan(1e-2);

      const gate = evaluateEvidenceGate(afterEvidence, {
        requireValidBRep: true,
        requirePositiveVolume: true,
        forbidOpenEdges: true,
        forbidNonManifoldEdges: true,
        minFaceDelta: 1,
        maxVolumeDelta: 0,
      });
      expect(gate.passed).toBe(true);
      expect(gate.failedChecks).toEqual([]);

      const roundTripped = JSON.parse(JSON.stringify(afterEvidence)) as typeof afterEvidence;
      expect(roundTripped).toEqual(afterEvidence);
    } finally {
      scope.dispose();
    }
  });

  it('rejects null and empty shapes with NULL_OR_EMPTY and fails evidence gate', () => {
    const scope = new OCCTScope();
    try {
      const nullEvidence = extractBRepEvidence(oc, null);
      expect(nullEvidence.valid).toBe(false);
      expect(nullEvidence.brepValid).toBe(false);
      expect(nullEvidence.reasons).toContain('NULL_OR_EMPTY');
      expect(nullEvidence.boundingBox).toBeNull();

      const nullGate = evaluateEvidenceGate(nullEvidence);
      expect(nullGate.passed).toBe(false);
      expect(nullGate.failedChecks).toContain('NULL_OR_EMPTY');

      const emptyShape = scope.track(createTopoDSCompound(oc));
      const emptyEvidence = extractBRepEvidence(oc, emptyShape);
      expect(emptyEvidence.valid).toBe(false);
      expect(emptyEvidence.reasons).toContain('NULL_OR_EMPTY');

      const emptyGate = evaluateEvidenceGate(emptyEvidence);
      expect(emptyGate.passed).toBe(false);
      expect(emptyGate.failedChecks.length).toBeGreaterThan(0);

      expect(JSON.parse(JSON.stringify(nullEvidence))).toEqual(nullEvidence);
      expect(JSON.parse(JSON.stringify(emptyEvidence))).toEqual(emptyEvidence);
    } finally {
      scope.dispose();
    }
  });
});
