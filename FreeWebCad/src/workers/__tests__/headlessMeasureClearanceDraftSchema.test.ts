import { describe, expect, it } from 'vitest';
import { AI_COMMAND_JSON_SCHEMA, validateAICommand } from '../cad/headless/commandSchema';
import {
  ASSEMBLY_COMMAND_JSON_SCHEMA,
  validateAssemblyCommand,
} from '../../utils/headlessAssemblyJsonEngine';

function wrapPartOp(operation: Record<string, unknown>, mode: 'PREVIEW' | 'COMMIT' = 'PREVIEW') {
  return {
    schemaVersion: '1.0',
    commandId: 'cmd-schema-b3',
    baseRevision: 'rev-1',
    mode,
    operation,
  };
}

function wrapAsmOp(operation: Record<string, unknown>, mode: 'PREVIEW' | 'COMMIT' = 'PREVIEW') {
  return {
    schemaVersion: '1.0',
    commandId: 'cmd-asm-b3',
    baseRevision: 'rev-0',
    mode,
    operation,
  };
}

describe('Headless Command Schema — Batch 3 (MEASURE, CLEARANCE, DRAFT_ANALYSIS, ASM_CHECK_CLEARANCE)', () => {
  it('registers all Batch 3 operations in Part and Assembly JSON schemas', () => {
    const partRefs = AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf.map(
      (entry: { $ref: string }) => entry.$ref
    );
    expect(partRefs).toContain('#/definitions/HeadlessMeasureOperation');
    expect(partRefs).toContain('#/definitions/HeadlessClearanceOperation');
    expect(partRefs).toContain('#/definitions/HeadlessDraftAnalysisOperation');

    const asmTypes = ASSEMBLY_COMMAND_JSON_SCHEMA.definitions.HeadlessAssemblyOperation.oneOf.map(
      (entry) => entry.properties.type.const
    );
    expect(asmTypes).toContain('ASM_CHECK_CLEARANCE');
  });

  it('validates MEASURE targets across TOPO, DATUM_*, POINT3D and rejects bad arity or unknown keys', () => {
    const singleFace = validateAICommand(
      wrapPartOp({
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
      })
    );
    expect(singleFace.valid, JSON.stringify(singleFace)).toBe(true);

    const twoMixed = validateAICommand(
      wrapPartOp({
        type: 'MEASURE',
        measureType: 'DISTANCE',
        targets: [
          { kind: 'DATUM_PLANE', planeId: 'plane-top' },
          { kind: 'POINT3D', point: { x: 0, y: 25, z: 0 } },
        ],
      })
    );
    expect(twoMixed.valid, JSON.stringify(twoMixed)).toBe(true);

    const datumRef = validateAICommand(
      wrapPartOp({
        type: 'MEASURE',
        measureType: 'ANGLE',
        targets: [
          { kind: 'DATUM_LINE', lineId: { $ref: 'step1_axis.featureId' } },
          { kind: 'DATUM_PLANE', planeId: { $ref: 'step2_plane.featureId' } },
        ],
      })
    );
    expect(datumRef.valid, JSON.stringify(datumRef)).toBe(true);

    // DISTANCE with 1 target rejected
    expect(
      validateAICommand(
        wrapPartOp({
          type: 'MEASURE',
          measureType: 'DISTANCE',
          targets: [{ kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } }],
        })
      ).valid
    ).toBe(false);

    // 3 targets rejected
    expect(
      validateAICommand(
        wrapPartOp({
          type: 'MEASURE',
          targets: [
            { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
            { kind: 'POINT3D', point: { x: 1, y: 0, z: 0 } },
            { kind: 'POINT3D', point: { x: 2, y: 0, z: 0 } },
          ],
        })
      ).valid
    ).toBe(false);

    // Unknown key rejected
    expect(
      validateAICommand(
        wrapPartOp({
          type: 'MEASURE',
          targets: [{ kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } }],
          bogus: true,
        })
      ).valid
    ).toBe(false);
  });

  it('validates CLEARANCE modes (auto, featureIds, targetA/targetB) and rejects conflicting/invalid fields', () => {
    expect(validateAICommand(wrapPartOp({ type: 'CLEARANCE', minClearance: 2 })).valid).toBe(true);

    expect(
      validateAICommand(
        wrapPartOp({
          type: 'CLEARANCE',
          featureIds: [{ $ref: 'step1.featureId' }, { $ref: 'step2.featureId' }],
          minClearance: 1.5,
          fuzzyToleranceMm: 1e-4,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPartOp({
          type: 'CLEARANCE',
          targetA: { kind: 'FEATURE_SOLID', featureId: 'pad-1' },
          targetB: {
            kind: 'TOPO',
            featureId: 'pad-2',
            selector: { kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 },
          },
          minClearance: 3,
        })
      ).valid
    ).toBe(true);

    // Only 1 featureId rejected
    expect(
      validateAICommand(wrapPartOp({ type: 'CLEARANCE', featureIds: ['pad-1'] })).valid
    ).toBe(false);

    // Only targetA without targetB rejected
    expect(
      validateAICommand(
        wrapPartOp({
          type: 'CLEARANCE',
          targetA: { kind: 'FEATURE_SOLID', featureId: 'pad-1' },
        })
      ).valid
    ).toBe(false);

    // Both featureIds and targetA/targetB rejected
    expect(
      validateAICommand(
        wrapPartOp({
          type: 'CLEARANCE',
          featureIds: ['pad-1', 'pad-2'],
          targetA: { kind: 'FEATURE_SOLID', featureId: 'pad-1' },
          targetB: { kind: 'FEATURE_SOLID', featureId: 'pad-2' },
        })
      ).valid
    ).toBe(false);

    // Negative minClearance rejected
    expect(
      validateAICommand(wrapPartOp({ type: 'CLEARANCE', minClearance: -1 })).valid
    ).toBe(false);
  });

  it('validates DRAFT_ANALYSIS pullDirection variants and rejects invalid angles or non-FACE selectors', () => {
    expect(
      validateAICommand(
        wrapPartOp({
          type: 'DRAFT_ANALYSIS',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          minDraftAngleDeg: 2,
          reversePullDirection: false,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPartOp({
          type: 'DRAFT_ANALYSIS',
          pullDirection: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          minDraftAngleDeg: 1.5,
          faces: [
            {
              kind: 'GEOMETRY_QUERY',
              subType: 'FACE',
              cardinality: 'ALL_MATCHING',
              query: { surfaceType: 'PLANE' },
            },
          ],
          featureId: { $ref: 'step1.featureId' },
        })
      ).valid
    ).toBe(true);

    // minDraftAngleDeg >= 90 rejected
    expect(
      validateAICommand(
        wrapPartOp({
          type: 'DRAFT_ANALYSIS',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          minDraftAngleDeg: 90,
        })
      ).valid
    ).toBe(false);

    // Non-FACE selector in faces rejected
    expect(
      validateAICommand(
        wrapPartOp({
          type: 'DRAFT_ANALYSIS',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          faces: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
        })
      ).valid
    ).toBe(false);
  });

  it('validates ASM_CHECK_CLEARANCE and rejects invalid scope or negative clearance', () => {
    expect(
      validateAssemblyCommand(
        wrapAsmOp({
          type: 'ASM_CHECK_CLEARANCE',
          scope: 'all',
          minClearance: 2.5,
          fuzzyToleranceMm: 1e-4,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAssemblyCommand(
        wrapAsmOp({
          type: 'ASM_CHECK_CLEARANCE',
          scope: ['inst-1', 'inst-2'],
          minClearance: 1,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAssemblyCommand(
        wrapAsmOp({
          type: 'ASM_CHECK_CLEARANCE',
          minClearance: -0.5,
        })
      ).valid
    ).toBe(false);

    expect(
      validateAssemblyCommand(
        wrapAsmOp({
          type: 'ASM_CHECK_CLEARANCE',
          unknownField: 123,
        })
      ).valid
    ).toBe(false);
  });
});
