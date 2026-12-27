import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { HeadlessTransactionEngine } from '../cad/headless';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createEmptyDocument(): DocumentTree {
  return {
    id: 'doc-headless-hole-draft',
    name: 'HeadlessHoleDraftPart',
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

describe('HeadlessTransactionEngine — HOLE & DRAFT End-to-End (Real OCCT)', () => {
  let oc: OpenCascadeInstance;
  let engine: HeadlessTransactionEngine;

  const BOX_WIDTH = 30;
  const BOX_DEPTH = 30;
  const BOX_HEIGHT = 20;
  const BOX_VOLUME = BOX_WIDTH * BOX_DEPTH * BOX_HEIGHT; // 18000 mm³

  // Case 1: COUNTERBORE hole d=6, cboreDiameter=10, cboreDepth=4, through 20mm box
  const CBORE_REMOVED_VOLUME =
    Math.PI * 5 * 5 * 4 + Math.PI * 3 * 3 * (BOX_HEIGHT - 4); // ≈ 766.549 mm³

  // Case 2: 5° draft on 4 vertical faces with bottom neutral plane
  const DRAFT_ANGLE_DEG = 5;
  const DRAFT_TAN = Math.tan((DRAFT_ANGLE_DEG * Math.PI) / 180);
  const TOP_SIDE_INWARD = BOX_WIDTH - 2 * BOX_HEIGHT * DRAFT_TAN;
  const TOP_SIDE_OUTWARD = BOX_WIDTH + 2 * BOX_HEIGHT * DRAFT_TAN;
  const FRUSTUM_VOLUME_INWARD =
    (BOX_HEIGHT / 3) * (BOX_WIDTH * BOX_WIDTH + BOX_WIDTH * TOP_SIDE_INWARD + TOP_SIDE_INWARD * TOP_SIDE_INWARD);
  const FRUSTUM_VOLUME_OUTWARD =
    (BOX_HEIGHT / 3) * (BOX_WIDTH * BOX_WIDTH + BOX_WIDTH * TOP_SIDE_OUTWARD + TOP_SIDE_OUTWARD * TOP_SIDE_OUTWARD);

  beforeAll(async () => {
    oc = await loadRealOCCT();
    engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createEmptyDocument(),
    });

    // Build base 30×30×20 box (rev-1)
    const padCommit = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-base-box',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        featureId: 'pad-box',
        sketchId: 'sketch-box',
        name: 'BaseBox',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: BOX_WIDTH, height: BOX_DEPTH },
        depth: BOX_HEIGHT,
      },
    });
    expect(padCommit.ok).toBe(true);
    expect(padCommit.newRevision).toBe('rev-1');
    expect(Math.abs((padCommit.evidence?.after.volume ?? 0) - BOX_VOLUME)).toBeLessThan(1e-1);
  }, 60_000);

  afterAll(() => {
    engine.dispose();
  });

  it('Case 1: top-face COUNTERBORE through-hole — PREVIEW zero pollution + COMMIT exact volume delta', () => {
    const holeCmd = {
      schemaVersion: '1.0' as const,
      commandId: 'cmd-hole-cbore-preview',
      baseRevision: 'rev-1',
      mode: 'PREVIEW' as const,
      operation: {
        type: 'HOLE' as const,
        featureId: 'hole-cbore-1',
        sketchId: 'sketch-hole-cbore-1',
        name: 'TopCBoreHole',
        plane: {
          kind: 'FACE' as const,
          selector: {
            kind: 'GEOMETRY_QUERY' as const,
            subType: 'FACE' as const,
            cardinality: 'SINGLE' as const,
            query: {
              surfaceType: 'PLANE' as const,
              normal: { x: 0, y: 0, z: 1 },
            },
          },
        },
        centers: [{ x: 0, y: 0 }],
        holeType: 'COUNTERBORE' as const,
        diameter: 6,
        cboreDiameter: 10,
        cboreDepth: 4,
        isThroughAll: true,
      },
    };

    const previewRes = engine.preview(holeCmd);
    expect(previewRes.ok).toBe(true);
    expect(previewRes.mode).toBe('PREVIEW');
    expect(previewRes.newRevision).toBe('rev-1');
    expect(previewRes.rolledBack).toBe(false);
    expect(previewRes.evidence?.valid).toBe(true);
    expect(previewRes.evidence?.operationType).toBe('HOLE');

    const previewRemoved =
      (previewRes.evidence?.before.volume ?? 0) - (previewRes.evidence?.after.volume ?? 0);
    expect(Math.abs(previewRemoved - CBORE_REMOVED_VOLUME)).toBeLessThan(0.5);

    // Zero side effects after PREVIEW
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(2);

    const commitRes = engine.commit({
      ...holeCmd,
      commandId: 'cmd-hole-cbore-commit',
      mode: 'COMMIT',
    });
    expect(commitRes.ok).toBe(true);
    expect(commitRes.mode).toBe('COMMIT');
    expect(commitRes.newRevision).toBe('rev-2');
    expect(commitRes.featureId).toBe('hole-cbore-1');
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.solidCount).toBe(1);

    const commitRemoved =
      (commitRes.evidence?.before.volume ?? 0) - (commitRes.evidence?.after.volume ?? 0);
    expect(Math.abs(commitRemoved - CBORE_REMOVED_VOLUME)).toBeLessThan(0.5);

    // Atomic [SketchFeature, HoleFeature] appended
    const features = engine.getCurrentDocument().bodies[0].features;
    expect(features).toHaveLength(4);
    expect(features[2].type).toBe('SKETCH');
    expect(features[3].type).toBe('HOLE');
  });

  it('Case 2: 5° NEUTRAL_PLANE DRAFT on 4 vertical sides of 30×30×20 box — PREVIEW + COMMIT matches frustum volume', () => {
    const rollbackRes = engine.rollbackTo('rev-1');
    expect(rollbackRes.ok).toBe(true);
    expect(rollbackRes.revision).toBe('rev-1');

    const draftCmd = {
      schemaVersion: '1.0' as const,
      commandId: 'cmd-draft-sides-preview',
      baseRevision: 'rev-1',
      mode: 'PREVIEW' as const,
      operation: {
        type: 'DRAFT' as const,
        featureId: 'draft-sides-1',
        name: 'BoxSideDraft',
        targetFaces: [
          {
            kind: 'GEOMETRY_QUERY' as const,
            subType: 'FACE' as const,
            cardinality: 'SINGLE' as const,
            query: { surfaceType: 'PLANE' as const, normal: { x: 1, y: 0, z: 0 } },
          },
          {
            kind: 'GEOMETRY_QUERY' as const,
            subType: 'FACE' as const,
            cardinality: 'SINGLE' as const,
            query: { surfaceType: 'PLANE' as const, normal: { x: -1, y: 0, z: 0 } },
          },
          {
            kind: 'GEOMETRY_QUERY' as const,
            subType: 'FACE' as const,
            cardinality: 'SINGLE' as const,
            query: { surfaceType: 'PLANE' as const, normal: { x: 0, y: 1, z: 0 } },
          },
          {
            kind: 'GEOMETRY_QUERY' as const,
            subType: 'FACE' as const,
            cardinality: 'SINGLE' as const,
            query: { surfaceType: 'PLANE' as const, normal: { x: 0, y: -1, z: 0 } },
          },
        ],
        neutralPlane: {
          kind: 'FACE' as const,
          selector: {
            kind: 'GEOMETRY_QUERY' as const,
            subType: 'FACE' as const,
            cardinality: 'SINGLE' as const,
            query: { surfaceType: 'PLANE' as const, normal: { x: 0, y: 0, z: -1 } },
          },
        },
        angle: DRAFT_ANGLE_DEG,
      },
    };

    const previewRes = engine.preview(draftCmd);
    expect(previewRes.ok).toBe(true);
    expect(previewRes.newRevision).toBe('rev-1');
    expect(previewRes.evidence?.valid).toBe(true);
    expect(previewRes.evidence?.faceCount).toBe(6);

    const commitRes = engine.commit({
      ...draftCmd,
      commandId: 'cmd-draft-sides-commit',
      mode: 'COMMIT',
    });
    expect(commitRes.ok).toBe(true);
    expect(commitRes.newRevision).toBe('rev-3');
    expect(commitRes.evidence?.valid).toBe(true);
    expect(commitRes.evidence?.faceCount).toBe(6);
    expect(commitRes.evidence?.solidCount).toBe(1);

    const draftedVolume = commitRes.evidence?.after.volume ?? 0;
    expect(Math.abs(draftedVolume - BOX_VOLUME)).toBeGreaterThan(100);
    const errInward = Math.abs(draftedVolume - FRUSTUM_VOLUME_INWARD);
    const errOutward = Math.abs(draftedVolume - FRUSTUM_VOLUME_OUTWARD);
    expect(Math.min(errInward, errOutward)).toBeLessThan(1.0);
  });

  it('Case 3: rejects illegal oversized hole diameter and out-of-range draft angle without polluting rev-1', () => {
    const rollbackRes = engine.rollbackTo('rev-1');
    expect(rollbackRes.ok).toBe(true);
    expect(engine.getCurrentRevision()).toBe('rev-1');

    // Oversized hole d=50 on 30×30×20 box destroys the solid
    const oversizedHoleRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-oversized',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'HOLE',
        featureId: 'hole-bad',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: 0, y: 0, z: 1 } },
          },
        },
        centers: [{ x: 0, y: 0 }],
        holeType: 'SIMPLE',
        diameter: 50,
        isThroughAll: true,
      },
    });
    expect(oversizedHoleRes.ok).toBe(false);
    expect(engine.getCurrentRevision()).toBe('rev-1');
    expect(engine.getCurrentDocument().bodies[0].features).toHaveLength(2);

    // Out-of-range draft angle (60° > 45°) rejected by schema validation
    const invalidDraftAngleRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-draft-angle-invalid',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'DRAFT',
        featureId: 'draft-bad',
        targetFaces: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: 1, y: 0, z: 0 } },
          },
        ],
        neutralPlane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: 0, y: 0, z: -1 } },
          },
        },
        angle: 60,
      },
    });
    expect(invalidDraftAngleRes.ok).toBe(false);
    expect(invalidDraftAngleRes.error?.code).toBe('SCHEMA_VALIDATION_ERROR');
    expect(engine.getCurrentRevision()).toBe('rev-1');

    // Oversized legal-range draft angle (44° on 4 sides of 30×30×20 box) fails/rolls back cleanly
    const collapsingDraftRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'cmd-draft-collapse',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'DRAFT',
        featureId: 'draft-collapse',
        targetFaces: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: 1, y: 0, z: 0 } },
          },
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: -1, y: 0, z: 0 } },
          },
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: 0, y: 1, z: 0 } },
          },
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
          },
        ],
        neutralPlane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { surfaceType: 'PLANE', normal: { x: 0, y: 0, z: -1 } },
          },
        },
        angle: 44,
        isReversed: true,
      },
    });
    if (!collapsingDraftRes.ok) {
      expect(engine.getCurrentRevision()).toBe('rev-1');
    } else {
      // Wait: if 44° went outward instead of inward, flip isReversed to verify collapse rejection
      engine.rollbackTo('rev-1');
      const inwardCollapseRes = engine.commit({
        schemaVersion: '1.0',
        commandId: 'cmd-draft-collapse-flipped',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'DRAFT',
          featureId: 'draft-collapse-flipped',
          targetFaces: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 1, y: 0, z: 0 } },
            },
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: -1, y: 0, z: 0 } },
            },
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: 1, z: 0 } },
            },
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: -1, z: 0 } },
            },
          ],
          neutralPlane: {
            kind: 'FACE',
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE', normal: { x: 0, y: 0, z: -1 } },
            },
          },
          angle: 44,
          isReversed: false,
        },
      });
      expect(inwardCollapseRes.ok).toBe(false);
      expect(engine.getCurrentRevision()).toBe('rev-1');
    }

    // Confirm original 30×30×20 solid remains completely intact
    const inspected = engine.inspectModel(undefined, { includeEvidence: true });
    expect(inspected).not.toBeNull();
    expect(inspected?.revision).toBe('rev-1');
    expect(inspected?.faceCount).toBe(6);
    expect(inspected?.evidence?.valid).toBe(true);
    expect(Math.abs((inspected?.evidence?.after.volume ?? 0) - BOX_VOLUME)).toBeLessThan(1e-1);
  });
});
