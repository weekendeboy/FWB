import { describe, expect, it } from 'vitest';
import { AI_COMMAND_JSON_SCHEMA, validateAICommand } from '../cad/headless/commandSchema';

function wrapOp(operation: Record<string, unknown>, mode: 'PREVIEW' | 'COMMIT' = 'PREVIEW') {
  return {
    schemaVersion: '1.0',
    commandId: 'cmd-schema-b2',
    baseRevision: 'rev-1',
    mode,
    operation,
  };
}

describe('Headless Command Schema — Batch 2 (RIB, BOOLEAN, SPLIT, MIRROR)', () => {
  it('registers all Batch 2 operations in AI_COMMAND_JSON_SCHEMA', () => {
    const refs = AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf.map(
      (entry: { $ref: string }) => entry.$ref
    );
    expect(refs).toContain('#/definitions/HeadlessRibOperation');
    expect(refs).toContain('#/definitions/HeadlessBooleanOperation');
    expect(refs).toContain('#/definitions/HeadlessSplitOperation');
    expect(refs).toContain('#/definitions/HeadlessMirrorOperation');
  });

  it('validates RIB operations and rejects invalid thickness or unknown keys', () => {
    const valid = validateAICommand(
      wrapOp({
        type: 'RIB',
        name: 'GussetRib',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'ENTITIES',
          entities: [{ type: 'LINE', start: { x: -10, y: 15 }, end: { x: 15, y: 0 } }],
        },
        thickness: 4,
        thicknessSide: 'BOTH',
        extrusionMode: 'PARALLEL_TO_SKETCH',
        flipMaterialSide: false,
        draftAngle: 2,
        draftOutward: false,
      })
    );
    expect(valid.valid, JSON.stringify(valid)).toBe(true);

    // Non-positive thickness rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'RIB',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } }],
          },
          thickness: 0,
        })
      ).valid
    ).toBe(false);

    // Unknown key rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'RIB',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } }],
          },
          thickness: 4,
          bogusKey: 1,
        })
      ).valid
    ).toBe(false);
  });

  it('validates BOOLEAN across FUSE/CUT/COMMON with $ref targets and rejects empty tools', () => {
    for (const opKind of ['FUSE', 'CUT', 'COMMON'] as const) {
      const res = validateAICommand(
        wrapOp({
          type: 'BOOLEAN',
          operation: opKind,
          targetBodyFeatureId: { $ref: 'step1_bodyA.featureId' },
          toolBodyFeatureIds: [{ $ref: 'step2_bodyB.featureId' }],
          keepTools: false,
        })
      );
      expect(res.valid, `${opKind}: ${JSON.stringify(res)}`).toBe(true);
    }

    // Empty toolBodyFeatureIds rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'BOOLEAN',
          operation: 'CUT',
          targetBodyFeatureId: 'pad-1',
          toolBodyFeatureIds: [],
        })
      ).valid
    ).toBe(false);

    // Invalid boolean op rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'BOOLEAN',
          operation: 'XOR',
          targetBodyFeatureId: 'pad-1',
          toolBodyFeatureIds: ['pad-2'],
        })
      ).valid
    ).toBe(false);
  });

  it('validates SPLIT tools (DEFAULT_PLANE, DATUM_PLANE, FACE, SKETCH) and keptBodyIndices', () => {
    const valid = validateAICommand(
      wrapOp({
        type: 'SPLIT',
        mode: 'SPLIT',
        tools: [
          { kind: 'DEFAULT_PLANE', planeId: 'plane-right', offset: 5 },
          { kind: 'DATUM_PLANE', planeId: { $ref: 'step1_dp.featureId' } },
          {
            kind: 'FACE',
            selector: {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'SINGLE',
              query: { surfaceType: 'PLANE' },
            },
          },
          {
            kind: 'SKETCH',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
            profile: {
              kind: 'ENTITIES',
              entities: [{ type: 'LINE', start: { x: -30, y: 0 }, end: { x: 30, y: 0 } }],
            },
          },
        ],
        keptBodyIndices: [0, 2],
        consumeCutBodies: true,
      })
    );
    expect(valid.valid, JSON.stringify(valid)).toBe(true);

    // Empty tools array rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'SPLIT',
          mode: 'SLICE_APART',
          tools: [],
        })
      ).valid
    ).toBe(false);

    // Negative keptBodyIndices rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'SPLIT',
          mode: 'SPLIT',
          tools: [{ kind: 'DEFAULT_PLANE', planeId: 'plane-right' }],
          keptBodyIndices: [-1],
        })
      ).valid
    ).toBe(false);

    // FACE tool with EDGE subType rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'SPLIT',
          tools: [{ kind: 'FACE', selector: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 } }],
        })
      ).valid
    ).toBe(false);
  });

  it('validates MIRROR across plane specs and optional sourceFeatureIds', () => {
    const validFull = validateAICommand(
      wrapOp({
        type: 'MIRROR',
        name: 'MirrorBody',
        mirrorPlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
        mergeSolids: true,
      })
    );
    expect(validFull.valid, JSON.stringify(validFull)).toBe(true);

    const validDatumFeature = validateAICommand(
      wrapOp({
        type: 'MIRROR',
        mirrorPlane: { kind: 'DATUM_PLANE', planeId: { $ref: 'step1_dp.featureId' } },
        sourceFeatureIds: [{ $ref: 'step2_boss.featureId' }],
        mergeSolids: true,
      })
    );
    expect(validDatumFeature.valid, JSON.stringify(validDatumFeature)).toBe(true);

    // Empty sourceFeatureIds rejected when provided
    expect(
      validateAICommand(
        wrapOp({
          type: 'MIRROR',
          mirrorPlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
          sourceFeatureIds: [],
        })
      ).valid
    ).toBe(false);

    // Missing mirrorPlane rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'MIRROR',
          mergeSolids: true,
        })
      ).valid
    ).toBe(false);
  });
});
