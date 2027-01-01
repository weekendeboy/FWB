import { describe, expect, it } from 'vitest';
import { buildCapabilityManifest } from '../../utils/headlessCapabilityManifest';
import {
  AI_COMMAND_JSON_SCHEMA,
  validateAICommand,
} from '../cad/headless/commandSchema';
import { createDefaultOperationRegistry } from '../cad/headless/operationRegistry';

describe('PATTERN Part JSON Schema & Manifest Contract', () => {
  it('registers PATTERN in OperationRegistry, JSON Schema, and Capability Manifest with all error codes', () => {
    const manifest = buildCapabilityManifest();
    const registryTypes = createDefaultOperationRegistry().listTypes();
    expect(registryTypes).toContain('PATTERN');

    const schemaRefs = AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf.map(
      (item) => item.$ref
    );
    expect(schemaRefs).toContain('#/definitions/HeadlessPatternOperation');

    const patternOpDoc = manifest.operations.part.find((op) => op.type === 'PATTERN');
    expect(patternOpDoc).toBeDefined();
    expect(patternOpDoc?.required).toEqual(['type', 'patternType', 'sourceFeatureIds', 'count']);
    expect(patternOpDoc?.params.totalAngle?.default).toBe(360);
    expect(patternOpDoc?.params.isEqualSpacing?.default).toBe(true);
    expect(patternOpDoc?.params.mergeSolids?.default).toBe(true);

    const errorCodes = new Set(manifest.errorCodes.map((e) => e.code));
    expect(errorCodes.has('PATTERN_PARAMS_INVALID')).toBe(true);
    expect(errorCodes.has('PATTERN_SOURCE_NOT_FOUND')).toBe(true);
    expect(errorCodes.has('PATTERN_KERNEL_FAILED')).toBe(true);
    expect(errorCodes.has('REF_RESOLUTION_ERROR')).toBe(true);
  });

  it('accepts friendly defaults when optional POLAR and LINEAR fields are omitted', () => {
    const minimalPolar = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'pat-polar-min',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'POLAR',
        sourceFeatureIds: [{ $ref: 'step_blade.featureId' }],
        count: 18,
      },
    });
    expect(minimalPolar.valid, JSON.stringify(minimalPolar)).toBe(true);

    const minimalLinear = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'pat-linear-min',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'LINEAR',
        sourceFeatureIds: ['pad-boss-1'],
        count: 4,
        spacing: 25,
      },
    });
    expect(minimalLinear.valid, JSON.stringify(minimalLinear)).toBe(true);

    const customAxisAnd2D = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'pat-full-opts',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'PATTERN',
        patternType: 'LINEAR',
        sourceFeatureIds: ['pocket-1', { $ref: 'step2.featureId' }],
        count: 3,
        direction: { x: 1, y: 0, z: 0 },
        spacing: 20,
        count2: 2,
        direction2: 'axis-z',
        spacing2: 15,
        isReversed: true,
        isReversed2: false,
        skippedInstances: ['1,1'],
        mergeSolids: true,
      },
    });
    expect(customAxisAnd2D.valid, JSON.stringify(customAxisAnd2D)).toBe(true);

    const customPolarAxis = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'pat-polar-axis-obj',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'POLAR',
        sourceFeatureIds: ['blade-1'],
        axis: { origin: { x: 10, y: 0, z: 5 }, direction: { x: 0, y: 1, z: 0 } },
        count: 6,
        totalAngle: 180,
        isEqualSpacing: true,
        skippedInstances: ['2'],
      },
    });
    expect(customPolarAxis.valid, JSON.stringify(customPolarAxis)).toBe(true);
  });

  it('rejects invalid PATTERN payloads with structured validation issue codes', () => {
    const missingSource = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-pat-1',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'POLAR',
        sourceFeatureIds: [],
        count: 6,
      },
    });
    expect(missingSource.valid).toBe(false);
    if (!missingSource.valid) {
      expect(missingSource.issues.some((i) => i.code === 'PATTERN_SOURCE_REQUIRED')).toBe(true);
    }

    const badCount = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-pat-2',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'POLAR',
        sourceFeatureIds: ['pad-1'],
        count: 1,
      },
    });
    expect(badCount.valid).toBe(false);
    if (!badCount.valid) {
      expect(badCount.issues.some((i) => i.code === 'PATTERN_COUNT_INVALID')).toBe(true);
    }

    const badAngle = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-pat-3',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'POLAR',
        sourceFeatureIds: ['pad-1'],
        count: 6,
        totalAngle: 540,
      },
    });
    expect(badAngle.valid).toBe(false);
    if (!badAngle.valid) {
      expect(badAngle.issues.some((i) => i.code === 'PATTERN_ANGLE_INVALID')).toBe(true);
    }

    const badSpacing = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-pat-4',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'LINEAR',
        sourceFeatureIds: ['pad-1'],
        count: 3,
        spacing: -5,
      },
    });
    expect(badSpacing.valid).toBe(false);
    if (!badSpacing.valid) {
      expect(badSpacing.issues.some((i) => i.code === 'PATTERN_SPACING_INVALID')).toBe(true);
    }

    const zeroAxis = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-pat-5',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'POLAR',
        sourceFeatureIds: ['pad-1'],
        count: 4,
        axis: { direction: { x: 0, y: 0, z: 0 } },
      },
    });
    expect(zeroAxis.valid).toBe(false);

    const badLinearDir = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'bad-pat-6',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PATTERN',
        patternType: 'LINEAR',
        sourceFeatureIds: ['pad-1'],
        count: 3,
        spacing: 10,
        direction: 'bad-axis',
      },
    });
    expect(badLinearDir.valid).toBe(false);
    if (!badLinearDir.valid) {
      expect(badLinearDir.issues.some((i) => i.code === 'PATTERN_DIRECTION_INVALID')).toBe(true);
    }
  });
});
