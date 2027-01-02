import { beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { HeadlessTransactionEngine } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBlankDoc(name = 'Batch3QueryPart'): DocumentTree {
  return {
    id: 'doc-b3',
    name,
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-main',
        name: 'Body',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features: [...getDefaultDatumPlanes()],
      },
    ],
    activeBodyId: 'body-main',
    rollbackIndex: -1,
  };
}

describe('Headless Transaction Engine — Batch 3 real OCCT (MEASURE, CLEARANCE, DRAFT_ANALYSIS)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  it('MEASURE computes exact point distance, face area, parallel plane distance, angle, and stays read-only', () => {
    const engine = new HeadlessTransactionEngine({ oc, initialDoc: createBlankDoc() });

    // 1. Point-to-point distance on empty document (rev-0)
    const ptDist = engine.execute({
      schemaVersion: '1.0',
      commandId: 'm-pts',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'MEASURE',
        measureType: 'DISTANCE',
        targets: [
          { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
          { kind: 'POINT3D', point: { x: 30, y: 40, z: 0 } },
        ],
      },
    });
    expect(ptDist.ok, JSON.stringify(ptDist)).toBe(true);
    expect(ptDist.newRevision).toBe('rev-0');
    expect(ptDist.data?.distance).toBeCloseTo(50, 4);
    expect(ptDist.data?.delta).toEqual({ x: 30, y: 40, z: 0 });

    // 2. Commit a 40 x 30 x 12 box on plane-top (Y: 0..12)
    const pad = engine.commit({
      schemaVersion: '1.0',
      commandId: 'pad-box',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 30 },
        depth: 12,
      },
    });
    expect(pad.ok, JSON.stringify(pad)).toBe(true);
    expect(engine.getCurrentRevision()).toBe('rev-1');

    // 3. Single face properties: top face area = 40 * 30 = 1200 mm²
    const faceProp = engine.execute({
      schemaVersion: '1.0',
      commandId: 'm-top-area',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'MEASURE',
        measureType: 'PROPERTIES',
        targets: [
          {
            kind: 'TOPO',
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: 1, z: 0 } },
            },
          },
        ],
      },
    });
    expect(faceProp.ok, JSON.stringify(faceProp)).toBe(true);
    expect(faceProp.newRevision).toBe('rev-1'); // read-only even in COMMIT
    expect(faceProp.data?.area).toBeCloseTo(1200, 3);

    // 4. Parallel faces distance (top vs bottom = 12 mm, angle = 0°)
    const parDist = engine.execute({
      schemaVersion: '1.0',
      commandId: 'm-top-bot',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'MEASURE',
        targets: [
          {
            kind: 'TOPO',
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: 1, z: 0 } },
            },
          },
          {
            kind: 'TOPO',
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          },
        ],
      },
    });
    expect(parDist.ok, JSON.stringify(parDist)).toBe(true);
    expect(parDist.data?.distance).toBeCloseTo(12, 4);
    expect(parDist.data?.parallelPlaneDistance).toBeCloseTo(12, 4);
    expect(parDist.data?.angleDeg).toBeCloseTo(0, 3);

    // 5. Orthogonal faces angle = 90°
    const orthoAngle = engine.execute({
      schemaVersion: '1.0',
      commandId: 'm-ortho-angle',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'MEASURE',
        measureType: 'ANGLE',
        targets: [
          {
            kind: 'TOPO',
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: 1, z: 0 } },
            },
          },
          {
            kind: 'TOPO',
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 1, y: 0, z: 0 } },
            },
          },
        ],
      },
    });
    expect(orthoAngle.ok, JSON.stringify(orthoAngle)).toBe(true);
    expect(orthoAngle.data?.angleDeg).toBeCloseTo(90, 3);

    // 6. ANGLE on two points returns MEASURE_TARGETS_INVALID
    const badAngle = engine.execute({
      schemaVersion: '1.0',
      commandId: 'm-bad-angle',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'MEASURE',
        measureType: 'ANGLE',
        targets: [
          { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
          { kind: 'POINT3D', point: { x: 10, y: 0, z: 0 } },
        ],
      },
    });
    expect(badAngle.ok).toBe(false);
    expect(badAngle.error?.code).toBe('MEASURE_TARGETS_INVALID');

    // 7. Batch $ref chaining: use measured distance as downstream PAD depth
    const batch = engine.executeBatch(
      [
        {
          schemaVersion: '1.0',
          commandId: 'step_m',
          baseRevision: 'rev-1',
          mode: 'COMMIT',
          operation: {
            type: 'MEASURE',
            targets: [
              { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
              { kind: 'POINT3D', point: { x: 0, y: 8, z: 0 } },
            ],
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 'step_boss',
          baseRevision: 'rev-1',
          mode: 'COMMIT',
          operation: {
            type: 'PAD',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 12 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
            depth: { $ref: 'step_m.distance' },
          },
        },
      ],
      { atomic: true, autoChainRevision: true }
    );
    expect(batch.ok, JSON.stringify(batch)).toBe(true);
    expect(batch.finalRevision).toBe('rev-2');
    const bossEv = batch.results[1].evidence;
    expect(bossEv?.boundingBox?.max.y).toBeCloseTo(20, 2);
  });

  it('CLEARANCE detects exact gap, threshold violations, and solid interference', () => {
    const engine = new HeadlessTransactionEngine({ oc, initialDoc: createBlankDoc('ClearancePart') });

    // Create two separated blocks (gap = 5 mm along X: [-15..-5] and [0..10])
    const b1 = engine.commit({
      schemaVersion: '1.0',
      commandId: 'c-pad-1',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        name: 'BlockA',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        profile: { kind: 'RECTANGLE', center: { x: -10, y: 0 }, width: 10, height: 10 },
        depth: 10,
      },
    });
    expect(b1.ok, JSON.stringify(b1)).toBe(true);

    // Single solid auto mode should return CLEARANCE_TARGETS_INVALID
    const singleErr = engine.preview({
      schemaVersion: '1.0',
      commandId: 'c-single-err',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: { type: 'CLEARANCE', minClearance: 2 },
    });
    expect(singleErr.ok).toBe(false);
    expect(singleErr.error?.code).toBe('CLEARANCE_TARGETS_INVALID');

    // Add second separated solid with mergeSolids: false
    const b2 = engine.commit({
      schemaVersion: '1.0',
      commandId: 'c-pad-2',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        name: 'BlockB',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        profile: { kind: 'RECTANGLE', center: { x: 5, y: 0 }, width: 10, height: 10 },
        depth: 10,
        mergeSolids: false,
      },
    });
    expect(b2.ok, JSON.stringify(b2)).toBe(true);

    // Check clearance with threshold 3 mm -> PASS (actual gap = 5 mm)
    const clPass = engine.preview({
      schemaVersion: '1.0',
      commandId: 'c-pass',
      baseRevision: 'rev-2',
      mode: 'PREVIEW',
      operation: {
        type: 'CLEARANCE',
        featureIds: [b1.featureId!, b2.featureId!],
        minClearance: 3,
      },
    });
    expect(clPass.ok, JSON.stringify(clPass)).toBe(true);
    expect(clPass.newRevision).toBe('rev-2');
    expect(clPass.data?.passed).toBe(true);
    expect(clPass.data?.violationsCount).toBe(0);
    expect(clPass.data?.minClearanceMm).toBeCloseTo(5, 3);

    // Check clearance with threshold 8 mm -> FAIL (violation because 5 < 8)
    const clFail = engine.preview({
      schemaVersion: '1.0',
      commandId: 'c-fail',
      baseRevision: 'rev-2',
      mode: 'PREVIEW',
      operation: {
        type: 'CLEARANCE',
        featureIds: [b1.featureId!, b2.featureId!],
        minClearance: 8,
      },
    });
    expect(clFail.ok, JSON.stringify(clFail)).toBe(true);
    expect(clFail.data?.passed).toBe(false);
    expect(clFail.data?.violationsCount).toBe(1);
    expect(clFail.data?.minClearanceMm).toBeCloseTo(5, 3);

    // Add third overlapping solid (X: [2..12], overlaps BlockB X:[0..10])
    const b3 = engine.commit({
      schemaVersion: '1.0',
      commandId: 'c-pad-3',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        name: 'BlockC_Overlap',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        profile: { kind: 'RECTANGLE', center: { x: 7, y: 0 }, width: 10, height: 10 },
        depth: 10,
        mergeSolids: false,
      },
    });
    expect(b3.ok, JSON.stringify(b3)).toBe(true);

    const clOverlap = engine.preview({
      schemaVersion: '1.0',
      commandId: 'c-overlap',
      baseRevision: 'rev-3',
      mode: 'PREVIEW',
      operation: {
        type: 'CLEARANCE',
        targetA: { kind: 'FEATURE_SOLID', featureId: b2.featureId! },
        targetB: { kind: 'FEATURE_SOLID', featureId: b3.featureId! },
        minClearance: 1,
      },
    });
    expect(clOverlap.ok, JSON.stringify(clOverlap)).toBe(true);
    expect(clOverlap.data?.passed).toBe(false);
    expect(clOverlap.data?.interferenceCount).toBe(1);
    expect(clOverlap.data?.minClearanceMm).toBe(0);
  });

  it('DRAFT_ANALYSIS classifies vertical vs drafted faces accurately and flips on reversePullDirection', () => {
    const engine = new HeadlessTransactionEngine({ oc, initialDoc: createBlankDoc('DraftPart') });

    // Commit straight box (40 x 30 x 15)
    const pad = engine.commit({
      schemaVersion: '1.0',
      commandId: 'd-pad',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 30 },
        depth: 15,
      },
    });
    expect(pad.ok, JSON.stringify(pad)).toBe(true);

    // Analyze straight box along +Y
    const straight = engine.preview({
      schemaVersion: '1.0',
      commandId: 'da-straight',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'DRAFT_ANALYSIS',
        pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
        minDraftAngleDeg: 2,
      },
    });
    expect(straight.ok, JSON.stringify(straight)).toBe(true);
    expect(straight.newRevision).toBe('rev-1');
    const sSum = straight.data?.summary as Record<string, unknown>;
    expect(straight.data?.faceCount).toBe(6);
    expect(sSum.positiveCount).toBe(1);
    expect(sSum.negativeCount).toBe(1);
    expect(sSum.requiresDraftCount).toBe(4);
    expect(sSum.allFacesPassPositiveDraft).toBe(false);

    // Apply 5 deg draft to +X side face using neutral plane-top
    const draft = engine.commit({
      schemaVersion: '1.0',
      commandId: 'd-apply',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'DRAFT',
        angle: 5,
        neutralPlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        targetFaces: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: 1, y: 0, z: 0 } },
          },
        ],
      },
    });
    expect(draft.ok, JSON.stringify(draft)).toBe(true);

    // Now analyze drafted solid along +Y with minDraftAngleDeg: 2
    const afterDraft = engine.preview({
      schemaVersion: '1.0',
      commandId: 'da-after',
      baseRevision: 'rev-2',
      mode: 'PREVIEW',
      operation: {
        type: 'DRAFT_ANALYSIS',
        pullDirection: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        minDraftAngleDeg: 2,
      },
    });
    expect(afterDraft.ok, JSON.stringify(afterDraft)).toBe(true);
    const aSum = afterDraft.data?.summary as Record<string, unknown>;
    // One previously vertical face now has ~5° draft (so requiresDraftCount drops from 4 to 3)
    expect(aSum.requiresDraftCount).toBe(3);

    // Reversing pull direction flips sign of every face angle
    const reversed = engine.preview({
      schemaVersion: '1.0',
      commandId: 'da-rev',
      baseRevision: 'rev-2',
      mode: 'PREVIEW',
      operation: {
        type: 'DRAFT_ANALYSIS',
        pullDirection: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        reversePullDirection: true,
        minDraftAngleDeg: 2,
      },
    });
    expect(reversed.ok, JSON.stringify(reversed)).toBe(true);
    const facesFwd = afterDraft.data?.faces as Array<{ avgAngleDeg: number }>;
    const facesRev = reversed.data?.faces as Array<{ avgAngleDeg: number }>;
    expect(facesFwd.length).toBe(facesRev.length);
    for (let i = 0; i < facesFwd.length; i += 1) {
      expect(facesRev[i].avgAngleDeg).toBeCloseTo(-facesFwd[i].avgAngleDeg, 2);
    }
  });
});
