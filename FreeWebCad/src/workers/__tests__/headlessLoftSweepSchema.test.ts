import { describe, expect, it } from 'vitest';
import { buildCapabilityManifest } from '../../utils/headlessCapabilityManifest';
import { applyLoftSectionTransform } from '../cad/headless/adapters/loftAdapter';
import {
  AI_COMMAND_JSON_SCHEMA,
  validateAICommand,
} from '../cad/headless/commandSchema';
import { createDefaultOperationRegistry } from '../cad/headless/operationRegistry';

describe('LOFT & SWEEP Part JSON Schema, Transform & Manifest Contract', () => {
  it('registers LOFT and SWEEP in OperationRegistry, JSON Schema, and Capability Manifest', () => {
    const manifest = buildCapabilityManifest();
    const registryTypes = createDefaultOperationRegistry().listTypes();
    expect(registryTypes).toContain('LOFT');
    expect(registryTypes).toContain('SWEEP');

    const schemaRefs = AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf.map(
      (item) => item.$ref
    );
    expect(schemaRefs).toContain('#/definitions/HeadlessLoftOperation');
    expect(schemaRefs).toContain('#/definitions/HeadlessSweepOperation');

    const errorCodes = new Set(manifest.errorCodes.map((e) => e.code));
    expect(errorCodes.has('LOFT_SECTIONS_INVALID')).toBe(true);
    expect(errorCodes.has('LOFT_KERNEL_FAILED')).toBe(true);
    expect(errorCodes.has('SWEEP_PATH_INVALID')).toBe(true);
    expect(errorCodes.has('SWEEP_KERNEL_FAILED')).toBe(true);
  });

  it('validates manifest partLoft and partSweep examples with validateAICommand', () => {
    const manifest = buildCapabilityManifest();

    const loftCheck = validateAICommand(manifest.examples.partLoft);
    expect(loftCheck.valid, JSON.stringify(loftCheck)).toBe(true);

    const sweepCheck = validateAICommand(manifest.examples.partSweep);
    expect(sweepCheck.valid, JSON.stringify(sweepCheck)).toBe(true);
  });

  it('rejects invalid LOFT payloads (too few sections, closed < 3, non-positive scale, unknown key)', () => {
    const tooFew = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-loft-1',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'LOFT',
        sections: [
          {
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
          },
        ],
      },
    });
    expect(tooFew.valid).toBe(false);

    const closedTooFew = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-loft-2',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'LOFT',
        isClosed: true,
        sections: [
          {
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
          },
          {
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 10 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
          },
        ],
      },
    });
    expect(closedTooFew.valid).toBe(false);

    const badScale = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-loft-3',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'LOFT',
        sections: [
          {
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
            profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 10, height: 4 },
            transform: { scale: { x: -1, y: 1 } },
          },
          {
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 20 },
            profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 10, height: 4 },
          },
        ],
      },
    });
    expect(badScale.valid).toBe(false);

    const unknownKey = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-loft-4',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'LOFT',
        extraField: 123,
        sections: [
          {
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 0 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
          },
          {
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 20 },
            profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 3 },
          },
        ],
      },
    });
    expect(unknownKey.valid).toBe(false);
  });

  it('rejects invalid SWEEP payloads (missing binormalVector, FACE selector in EDGES path)', () => {
    const missingBinormal = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-sweep-1',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'SWEEP',
        profilePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 3 },
        path: {
          kind: 'SKETCH',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          entities: [{ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 20 } }],
        },
        orientationMode: 'BINORMAL',
      },
    });
    expect(missingBinormal.valid).toBe(false);

    const wrongEdgeSubType = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-sweep-2',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'SWEEP',
        profilePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 3 },
        path: {
          kind: 'EDGES',
          targets: [
            {
              kind: 'LOCAL_INDEX',
              subType: 'FACE',
              localIndex: 0,
            },
          ],
        },
      },
    });
    expect(wrongEdgeSubType.valid).toBe(false);
  });

  it('applies scale -> rotateDeg -> translate accurately and rejects non-uniform scale on CIRCLE', () => {
    const lineRes = applyLoftSectionTransform(
      {
        l1: {
          id: 'l1',
          type: 'LINE',
          isConstruction: false,
          start: { x: 1, y: 0 },
          end: { x: 0, y: 2 },
        },
      },
      { scale: { x: 2, y: 3 }, rotateDeg: 90, translate: { x: 10, y: -5 } },
      'sec[0]'
    );
    expect(lineRes.ok).toBe(true);
    if (lineRes.ok && lineRes.entities.l1.type === 'LINE') {
      // (1,0) -> scale(2,3)=(2,0) -> rot90=(0,2) -> trans=(10,-3)
      expect(lineRes.entities.l1.start.x).toBeCloseTo(10, 6);
      expect(lineRes.entities.l1.start.y).toBeCloseTo(-3, 6);
      // (0,2) -> scale(2,3)=(0,6) -> rot90=(-6,0) -> trans=(4,-5)
      expect(lineRes.entities.l1.end.x).toBeCloseTo(4, 6);
      expect(lineRes.entities.l1.end.y).toBeCloseTo(-5, 6);
    }

    const circleNonUniform = applyLoftSectionTransform(
      {
        c1: {
          id: 'c1',
          type: 'CIRCLE',
          isConstruction: false,
          center: { x: 0, y: 0 },
          radius: 5,
        },
      },
      { scale: { x: 2, y: 1 } },
      'sec[1]'
    );
    expect(circleNonUniform.ok).toBe(false);
  });
});
