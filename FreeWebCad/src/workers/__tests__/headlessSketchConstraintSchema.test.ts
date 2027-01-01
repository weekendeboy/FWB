/**
 * Headless Batch 5 Schema & Manifest Tests (SKETCH & SKETCH_REF)
 * File: FreeWebCad/src/workers/__tests__/headlessSketchConstraintSchema.test.ts
 */

import { describe, expect, it } from 'vitest';
import { buildCapabilityManifest } from '../../utils/headlessCapabilityManifest';
import { validateAICommand } from '../cad/headless/commandSchema';
import { createDefaultOperationRegistry } from '../cad/headless/operationRegistry';

function wrapPart(operation: unknown) {
  return {
    schemaVersion: '1.0',
    commandId: 'cmd-b5-1',
    baseRevision: 'rev-0',
    mode: 'PREVIEW',
    operation,
  };
}

describe('Headless Batch 5 — SKETCH & SKETCH_REF Schema Validation', () => {
  it('registers SKETCH in default operation registry and manifest', () => {
    const types = createDefaultOperationRegistry().listTypes();
    expect(types).toContain('SKETCH');

    const manifest = buildCapabilityManifest();
    const partTypes = manifest.operations.part.map((op) => op.type);
    expect(partTypes).toContain('SKETCH');

    const errorCodes = manifest.errorCodes.map((e) => e.code);
    expect(errorCodes).toContain('SKETCH_NOT_FOUND');
    expect(errorCodes).toContain('SKETCH_PARAMS_INVALID');
    expect(errorCodes).toContain('SKETCH_SOLVE_FAILED');

    const exampleValidation = validateAICommand(manifest.examples.partSketch);
    expect(exampleValidation.valid).toBe(true);
  });

  it('validates all 9 SKETCH actions and rejects invalid payloads', () => {
    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'CREATE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 40, height: 20 },
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'EDIT',
          sketchId: 'sk-1',
          name: 'Renamed',
          planeOffset: 5,
          planeReversed: true,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'ADD_ENTITIES',
          sketchId: 'sk-1',
          entities: [
            { type: 'POINT', id: 'p1', position: { x: 0, y: 0 }, isConstruction: true },
            { type: 'LINE', id: 'l1', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
            { type: 'CIRCLE', id: 'c1', center: { x: 5, y: 5 }, radius: 3 },
            { type: 'ARC', id: 'a1', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI / 2 },
            { type: 'SLOT', id: 's1', center1: { x: 0, y: 0 }, center2: { x: 20, y: 0 }, radius: 5 },
          ],
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'REMOVE_ENTITIES',
          sketchId: 'sk-1',
          entityIds: ['l1'],
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'ADD_CONSTRAINTS',
          sketchId: 'sk-1',
          constraints: [
            { type: 'COINCIDENT', targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2', subIndex: 0 }] },
            { type: 'HORIZONTAL', targets: [{ entityId: 'l1' }] },
            { type: 'VERTICAL', targets: [{ entityId: 'l2' }] },
            { type: 'PARALLEL', targets: [{ entityId: 'l1' }, { entityId: 'l3' }] },
            { type: 'PERPENDICULAR', targets: [{ entityId: 'l1' }, { entityId: 'l2' }] },
            { type: 'TANGENT', targets: [{ entityId: 'l1' }, { entityId: 'c1' }] },
            { type: 'CONCENTRIC', targets: [{ entityId: 'c1' }, { entityId: 'a1' }] },
            { type: 'EQUAL_LENGTH', targets: [{ entityId: 'l1' }, { entityId: 'l3' }] },
            { type: 'EQUAL_RADIUS', targets: [{ entityId: 'c1' }, { entityId: 'a1' }] },
            { type: 'DISTANCE', targets: [{ entityId: 'l1' }], expression: 'Width / 2', isDriving: true },
            { type: 'DISTANCE_X', targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'l1', subIndex: 1 }], value: 40 },
            { type: 'DISTANCE_Y', targets: [{ entityId: 'l2', subIndex: 0 }, { entityId: 'l2', subIndex: 1 }], value: 20 },
            { type: 'ANGLE', targets: [{ entityId: 'l1' }, { entityId: 'l2' }], value: 90 },
            { type: 'FIXED', targets: [{ entityId: 'p1' }] },
            { type: 'POINT_ON_CURVE', targets: [{ entityId: 'p1' }, { entityId: 'l1' }] },
            { type: 'MIDPOINT', targets: [{ entityId: 'p1' }, { entityId: 'l1' }] },
            { type: 'SYMMETRIC', targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'l1', subIndex: 1 }, { entityId: 'l2' }] },
            { type: 'ARC_LENGTH', targets: [{ entityId: 'a1' }], value: 15 },
            { type: 'LOCK', targets: [{ entityId: 'p1' }], valueX: 0, valueY: 0 },
            { type: 'BLOCK', targets: [{ entityId: 'l1' }] },
            { type: 'DIAMETER', targets: [{ entityId: 'c1' }], value: 20, isDiameter: true, circleDistanceMode: 'CENTER', direction: 1 },
          ],
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'UPDATE_CONSTRAINTS',
          sketchId: 'sk-1',
          updates: [
            { id: 'c1', value: 50, expression: null, isActive: true, isDriving: true },
          ],
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'REMOVE_CONSTRAINTS',
          sketchId: 'sk-1',
          constraintIds: ['c1'],
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({ type: 'SKETCH', action: 'SOLVE', sketchId: 'sk-1', allowOverConstrained: false })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(wrapPart({ type: 'SKETCH', action: 'INSPECT', sketchId: 'sk-1' })).valid
    ).toBe(true);

    // Reject malformed payloads
    expect(validateAICommand(wrapPart({ type: 'SKETCH', action: 'CREATE' })).valid).toBe(false);
    expect(validateAICommand(wrapPart({ type: 'SKETCH', action: 'INSPECT' })).valid).toBe(false);
    expect(validateAICommand(wrapPart({ type: 'SKETCH', action: 'EDIT', sketchId: 'sk-1' })).valid).toBe(false);
    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'ADD_ENTITIES',
          sketchId: 'sk-1',
          entities: [{ type: 'SLOT', center1: { x: 0, y: 0 }, center2: { x: 0, y: 0 }, radius: 5 }],
        })
      ).valid
    ).toBe(false);
    expect(
      validateAICommand(
        wrapPart({
          type: 'SKETCH',
          action: 'CREATE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'SKETCH_REF', sketchId: 'sk-0' },
        })
      ).valid
    ).toBe(false);
  });

  it('allows SKETCH_REF without plane on PAD, POCKET, REVOLVE, GROOVE, and RIB', () => {
    expect(
      validateAICommand(
        wrapPart({
          type: 'PAD',
          profile: { kind: 'SKETCH_REF', sketchId: 'sk-1' },
          depth: 10,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'POCKET',
          profile: { kind: 'SKETCH_REF', sketchId: { $ref: 'step1.featureId' } },
          isThroughAll: true,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'REVOLVE',
          profile: { kind: 'SKETCH_REF', sketchId: 'sk-1' },
          axis: 'axis-y',
          angle: 360,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'GROOVE',
          profile: { kind: 'SKETCH_REF', sketchId: 'sk-1' },
          axis: 'axis-y',
          angle: 360,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'RIB',
          profile: { kind: 'SKETCH_REF', sketchId: 'sk-1' },
          thickness: 4,
        })
      ).valid
    ).toBe(true);

    // Non-SKETCH_REF still requires plane
    expect(
      validateAICommand(
        wrapPart({
          type: 'PAD',
          profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10 },
          depth: 5,
        })
      ).valid
    ).toBe(false);
  });
});
