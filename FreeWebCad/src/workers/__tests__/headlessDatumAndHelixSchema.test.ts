import { describe, expect, it } from 'vitest';
import { AI_COMMAND_JSON_SCHEMA, validateAICommand } from '../cad/headless/commandSchema';

function wrapOp(operation: Record<string, unknown>, mode: 'PREVIEW' | 'COMMIT' = 'PREVIEW') {
  return {
    schemaVersion: '1.0',
    commandId: 'cmd-schema-b1',
    baseRevision: 'rev-0',
    mode,
    operation,
  };
}

describe('Headless Command Schema — Batch 1 (DATUM_PLANE, DATUM_LINE, DATUM_POINT, HELIX)', () => {
  it('registers all Batch 1 operations and HeadlessDatumPlaneSpec in AI_COMMAND_JSON_SCHEMA', () => {
    const oneOf = AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf;
    const refs = oneOf.map((entry: { $ref: string }) => entry.$ref);
    expect(refs).toContain('#/definitions/HeadlessDatumPlaneOperation');
    expect(refs).toContain('#/definitions/HeadlessDatumLineOperation');
    expect(refs).toContain('#/definitions/HeadlessDatumPointOperation');
    expect(refs).toContain('#/definitions/HeadlessHelixOperation');

    const planeRefs = AI_COMMAND_JSON_SCHEMA.definitions.HeadlessSketchPlaneSpec.oneOf.map(
      (entry: { $ref: string }) => entry.$ref
    );
    expect(planeRefs).toContain('#/definitions/HeadlessDatumPlaneSpec');
  });

  it('validates DATUM_PLANE across OFFSET, ANGLE, and MIDPLANE modes', () => {
    const offsetRes = validateAICommand(
      wrapOp({
        type: 'DATUM_PLANE',
        mode: 'OFFSET',
        basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        offset: 25,
        flipNormal: true,
      })
    );
    expect(offsetRes.valid, JSON.stringify(offsetRes)).toBe(true);

    const angleRes = validateAICommand(
      wrapOp({
        type: 'DATUM_PLANE',
        mode: 'ANGLE',
        basePlane: { kind: 'DATUM_PLANE', planeId: { $ref: 'step1_dp.featureId' } },
        angle: 45,
        rotationAxis: { kind: 'AXIS_VECTOR', direction: { x: 1, y: 0, z: 0 } },
      })
    );
    expect(angleRes.valid, JSON.stringify(angleRes)).toBe(true);

    const midRes = validateAICommand(
      wrapOp({
        type: 'DATUM_PLANE',
        mode: 'MIDPLANE',
        basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        secondPlane: { kind: 'DATUM_PLANE', planeId: 'dp-top-20' },
      })
    );
    expect(midRes.valid, JSON.stringify(midRes)).toBe(true);

    // Reject missing required fields per mode
    expect(
      validateAICommand(
        wrapOp({
          type: 'DATUM_PLANE',
          mode: 'ANGLE',
          basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        })
      ).valid
    ).toBe(false);

    expect(
      validateAICommand(
        wrapOp({
          type: 'DATUM_PLANE',
          mode: 'MIDPLANE',
          basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        })
      ).valid
    ).toBe(false);

    // Reject unknown keys
    expect(
      validateAICommand(
        wrapOp({
          type: 'DATUM_PLANE',
          mode: 'OFFSET',
          basePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          offset: 10,
          extraField: true,
        })
      ).valid
    ).toBe(false);
  });

  it('validates DATUM_LINE across all 5 modes and rejects invalid selectors or zero vectors', () => {
    const validOps: Array<Record<string, unknown>> = [
      {
        type: 'DATUM_LINE',
        mode: 'TWO_POINTS',
        point1: { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
        point2: { kind: 'DATUM_POINT', pointId: { $ref: 'step1_pt.featureId' } },
      },
      {
        type: 'DATUM_LINE',
        mode: 'TWO_PLANES',
        plane1: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        plane2: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
      },
      {
        type: 'DATUM_LINE',
        mode: 'CYLINDER_AXIS',
        target: {
          kind: 'GEOMETRY_QUERY',
          subType: 'FACE',
          cardinality: 'SINGLE',
          query: { surfaceType: 'CYLINDER' },
        },
      },
      {
        type: 'DATUM_LINE',
        mode: 'POINT_NORMAL',
        point1: { kind: 'POINT3D', point: { x: 5, y: 0, z: 0 } },
        normalDirection: { x: 0, y: 1, z: 0 },
        displayLength: 80,
      },
      {
        type: 'DATUM_LINE',
        mode: 'EDGE',
        target: {
          kind: 'GEOMETRY_QUERY',
          subType: 'EDGE',
          cardinality: 'SINGLE',
          query: { curveType: 'LINE' },
        },
      },
    ];

    for (const op of validOps) {
      const res = validateAICommand(wrapOp(op));
      expect(res.valid, `${String(op.mode)}: ${JSON.stringify(res)}`).toBe(true);
    }

    // Wrong selector subType for CYLINDER_AXIS (EDGE instead of FACE)
    expect(
      validateAICommand(
        wrapOp({
          type: 'DATUM_LINE',
          mode: 'CYLINDER_AXIS',
          target: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 },
        })
      ).valid
    ).toBe(false);

    // Zero normalDirection rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'DATUM_LINE',
          mode: 'POINT_NORMAL',
          point1: { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
          normalDirection: { x: 0, y: 0, z: 0 },
        })
      ).valid
    ).toBe(false);
  });

  it('validates DATUM_POINT across all 5 modes and rejects out-of-range curveRatio', () => {
    const validOps: Array<Record<string, unknown>> = [
      { type: 'DATUM_POINT', mode: 'COORDINATES', coordinates: { x: 1, y: 2, z: 3 } },
      { type: 'DATUM_POINT', mode: 'CENTER_OF_MASS' },
      {
        type: 'DATUM_POINT',
        mode: 'ON_CURVE_RATIO',
        datumLineId: { $ref: 'step1_axis.featureId' },
        curveRatio: 0.25,
      },
      {
        type: 'DATUM_POINT',
        mode: 'THREE_PLANES',
        planes: [
          { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
        ],
      },
      {
        type: 'DATUM_POINT',
        mode: 'MIDPOINT',
        point1: { kind: 'POINT3D', point: { x: 0, y: 0, z: 0 } },
        point2: { kind: 'POINT3D', point: { x: 10, y: 20, z: 30 } },
      },
    ];

    for (const op of validOps) {
      const res = validateAICommand(wrapOp(op));
      expect(res.valid, `${String(op.mode)}: ${JSON.stringify(res)}`).toBe(true);
    }

    // curveRatio > 1 rejected
    expect(
      validateAICommand(
        wrapOp({
          type: 'DATUM_POINT',
          mode: 'ON_CURVE_RATIO',
          datumLineId: 'dl-1',
          curveRatio: 1.5,
        })
      ).valid
    ).toBe(false);

    // THREE_PLANES requires 3 planes
    expect(
      validateAICommand(
        wrapOp({
          type: 'DATUM_POINT',
          mode: 'THREE_PLANES',
          planes: [
            { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
            { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          ],
        })
      ).valid
    ).toBe(false);
  });

  it('validates HELIX modes (constant, tapered, variable pitch) and DATUM_PLANE on PAD', () => {
    expect(
      validateAICommand(
        wrapOp({
          type: 'HELIX',
          definitionMode: 'PITCH_AND_REVOLUTIONS',
          basePlane: { kind: 'DATUM_PLANE', planeId: { $ref: 'step1_dp.featureId' } },
          radius: 12,
          pitch: 5,
          revolutions: 4,
          handedness: 'LEFT_HAND',
          taperAngleDeg: 5,
          taperOutward: true,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapOp({
          type: 'HELIX',
          definitionMode: 'VARIABLE_PITCH',
          radius: 10,
          variablePitchRegions: [
            { revolution: 0, pitch: 4, diameter: 20 },
            { revolution: 2, pitch: 8, diameter: 24 },
          ],
        })
      ).valid
    ).toBe(true);

    // Downstream PAD on DATUM_PLANE with $ref
    expect(
      validateAICommand(
        wrapOp({
          type: 'PAD',
          plane: { kind: 'DATUM_PLANE', planeId: { $ref: 'step1_dp.featureId' }, offset: 5 },
          profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10 },
          depth: 15,
        })
      ).valid
    ).toBe(true);

    // Invalid HELIX: missing pitch in HEIGHT_AND_PITCH
    expect(
      validateAICommand(
        wrapOp({
          type: 'HELIX',
          definitionMode: 'HEIGHT_AND_PITCH',
          radius: 10,
          height: 30,
        })
      ).valid
    ).toBe(false);

    // Invalid HELIX: VARIABLE_PITCH with fewer than 2 regions
    expect(
      validateAICommand(
        wrapOp({
          type: 'HELIX',
          definitionMode: 'VARIABLE_PITCH',
          radius: 10,
          variablePitchRegions: [{ revolution: 0, pitch: 4 }],
        })
      ).valid
    ).toBe(false);
  });
});
