import { describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import { AI_COMMAND_JSON_SCHEMA, validateAICommand } from '../cad/headless/commandSchema';
import {
  RevisionConflictError,
  RevisionManager,
  computeDocumentHash,
} from '../cad/headless/revisionManager';
import {
  HeadlessOperationRegistry,
  createDefaultOperationRegistry,
  type HeadlessOperationAdapter,
} from '../cad/headless/operationRegistry';
import { filletAdapter } from '../cad/headless/adapters/filletAdapter';
import { chamferAdapter } from '../cad/headless/adapters/chamferAdapter';
import { thickSolidAdapter } from '../cad/headless/adapters/thickSolidAdapter';
import { padAdapter } from '../cad/headless/adapters/padAdapter';
import { pocketAdapter } from '../cad/headless/adapters/pocketAdapter';
import { revolveAdapter } from '../cad/headless/adapters/revolveAdapter';
import { grooveAdapter } from '../cad/headless/adapters/grooveAdapter';
import { holeAdapter } from '../cad/headless/adapters/holeAdapter';
import { draftAdapter } from '../cad/headless/adapters/draftAdapter';
import type { HeadlessFilletOperation } from '../../types/headless';

function createSampleDoc(name = 'TestPart', featureCount = 0): DocumentTree {
  return {
    id: 'doc-1',
    name,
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
        tipFeatureId: featureCount > 0 ? `feat-${featureCount}` : null,
        features: Array.from({ length: featureCount }, (_, idx) => ({
          id: `feat-${idx + 1}`,
          name: `Point_${idx + 1}`,
          type: 'DATUM_POINT' as const,
          mode: 'COORDINATES' as const,
          coordinates: { x: idx, y: 0, z: 0 },
          position: { x: idx, y: 0, z: 0 },
          isVisible: true,
          isSuppressed: false,
        })),
      },
    ],
  };
}

describe('Headless Command Schema & Runtime Validator', () => {
  it('accepts valid FILLET PREVIEW command with PERSISTENT_ID selector', () => {
    const result = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-preview-1',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      bodyId: 'body-1',
      operation: {
        type: 'FILLET',
        featureId: 'fillet-1',
        name: 'EdgeFillet1',
        mode: 'CONSTANT',
        radius: 2.5,
        tangentPropagation: true,
        targets: [
          {
            kind: 'PERSISTENT_ID',
            subType: 'EDGE',
            persistentId: 'feat-1:LateralEdge:0',
          },
        ],
      },
    });

    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.command.mode).toBe('PREVIEW');
      expect(result.command.operation.type).toBe('FILLET');
      if (result.command.operation.type === 'FILLET') {
        expect(result.command.operation.radius).toBe(2.5);
        expect(result.command.operation.targets?.[0].kind).toBe('PERSISTENT_ID');
      }
    }
  });

  it('accepts valid FILLET COMMIT command with LOCAL_INDEX and GEOMETRY_QUERY selectors', () => {
    const result = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-commit-1',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      previewId: 'prev-10',
      operation: {
        type: 'FILLET',
        radius: 1.5,
        targets: [
          {
            kind: 'LOCAL_INDEX',
            subType: 'EDGE',
            localIndex: 3,
            sourceFeatureId: 'feat-1',
          },
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            cardinality: 'MULTIPLE',
            expectedCount: 2,
            query: {
              curveType: 'LINE',
              surfaceType: 'PLANE',
              lengthRange: { min: 5, max: 50 },
              areaRange: { min: 0, max: 1000 },
              centroidBounds: {
                min: { x: -10, y: -10, z: 0 },
                max: { x: 10, y: 10, z: 20 },
              },
              direction: { x: 0, y: 0, z: 1 },
              directionToleranceDeg: 3,
              normal: { x: 1, y: 0, z: 0 },
              normalToleranceDeg: 5,
              adjacentFaceNormals: [
                { x: 1, y: 0, z: 0 },
                { x: 0, y: 1, z: 0 },
              ],
              nearestPoint: {
                point: { x: 10, y: 0, z: 5 },
                maxDistance: 2,
              },
            },
          },
        ],
      },
    });

    expect(result.valid).toBe(true);
    if (result.valid) {
      expect(result.command.mode).toBe('COMMIT');
      expect(result.command.previewId).toBe('prev-10');
      expect(result.command.operation.type).toBe('FILLET');
      if (result.command.operation.type === 'FILLET') {
        expect(result.command.operation.targets).toHaveLength(2);
        expect(result.command.operation.targets?.[0].kind).toBe('LOCAL_INDEX');
        expect(result.command.operation.targets?.[1].kind).toBe('GEOMETRY_QUERY');
      }
    }
  });

  it('rejects missing or blank baseRevision with clear path and message', () => {
    const missing = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-1',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        radius: 2,
        targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
      },
    });

    expect(missing.valid).toBe(false);
    if (!missing.valid) {
      const issue = missing.issues.find((item) => item.path === 'baseRevision');
      expect(issue).toBeDefined();
      expect(issue?.message.length).toBeGreaterThan(0);
    }

    const blank = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-1',
      baseRevision: '   ',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        radius: 2,
        targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
      },
    });
    expect(blank.valid).toBe(false);
    if (!blank.valid) {
      expect(blank.issues.some((item) => item.path === 'baseRevision')).toBe(true);
    }
  });

  it('rejects non-positive, NaN, and Infinity fillet radius', () => {
    for (const badRadius of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const result = validateAICommand({
        schemaVersion: '1.0',
        commandId: 'cmd-bad-radius',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'FILLET',
          radius: badRadius,
          targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
        },
      });
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.issues.some((item) => item.path === 'operation.radius')).toBe(true);
      }
    }
  });

  it('rejects empty targets array', () => {
    const result = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-empty-targets',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'FILLET',
        radius: 2,
        targets: [],
      },
    });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.some((item) => item.path === 'operation.targets')).toBe(true);
    }
  });

  it('rejects min > max on lengthRange, areaRange, and centroidBounds', () => {
    const result = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-bad-range',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        radius: 1,
        targets: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            query: {
              lengthRange: { min: 20, max: 5 },
              areaRange: { min: 100, max: 10 },
              centroidBounds: {
                min: { x: 10, y: 0, z: 0 },
                max: { x: -10, y: 0, z: 0 },
              },
            },
          },
        ],
      },
    });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(
        result.issues.some((item) => item.path === 'operation.targets[0].query.lengthRange')
      ).toBe(true);
      expect(
        result.issues.some((item) => item.path === 'operation.targets[0].query.areaRange')
      ).toBe(true);
      expect(
        result.issues.some((item) => item.path === 'operation.targets[0].query.centroidBounds.x')
      ).toBe(true);
    }
  });

  it('rejects unknown operation.type and wrong schemaVersion', () => {
    const result = validateAICommand({
      schemaVersion: '2.0',
      commandId: 'cmd-bad-op',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'UNKNOWN_OP',
        radius: 2,
      },
    });
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.issues.some((item) => item.path === 'schemaVersion')).toBe(true);
      expect(result.issues.some((item) => item.path === 'operation.type')).toBe(true);
    }
  });

  it('rejects invalid selector details (zero vector, negative localIndex, extra keys)', () => {
    const result = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-bad-selectors',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      unexpectedField: true,
      operation: {
        type: 'FILLET',
        radius: 2,
        targets: [
          { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: -1 },
          { kind: 'PERSISTENT_ID', subType: 'FACE', persistentId: '' },
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            expectedCount: 0,
            query: {
              direction: { x: 0, y: 0, z: 0 },
              directionToleranceDeg: 200,
            },
          },
        ],
      },
    });

    expect(result.valid).toBe(false);
    if (!result.valid) {
      const paths = result.issues.map((item) => item.path);
      expect(paths).toContain('unexpectedField');
      expect(paths).toContain('operation.targets[0].localIndex');
      expect(paths).toContain('operation.targets[1].persistentId');
      expect(paths).toContain('operation.targets[2].expectedCount');
      expect(paths).toContain('operation.targets[2].query.direction');
      expect(paths).toContain('operation.targets[2].query.directionToleranceDeg');
    }
  });

  it('exposes complete Draft-07 JSON Schema object', () => {
    expect(AI_COMMAND_JSON_SCHEMA.$schema).toBe('http://json-schema.org/draft-07/schema#');
    expect(AI_COMMAND_JSON_SCHEMA.type).toBe('object');
    expect(AI_COMMAND_JSON_SCHEMA.additionalProperties).toBe(false);
    expect(AI_COMMAND_JSON_SCHEMA.required).toEqual([
      'schemaVersion',
      'commandId',
      'baseRevision',
      'mode',
      'operation',
    ]);
    expect(AI_COMMAND_JSON_SCHEMA.properties.schemaVersion.const).toBe('1.0');
    expect(AI_COMMAND_JSON_SCHEMA.properties.mode.enum).toEqual(['PREVIEW', 'COMMIT']);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessFilletOperation.required).toEqual([
      'type',
    ]);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessFilletOperation.properties.radius.exclusiveMinimum).toBe(0);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessChamferOperation.required).toEqual([
      'type',
      'distance',
      'targets',
    ]);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessChamferOperation.properties.distance.exclusiveMinimum).toBe(0);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessChamferOperation.properties.distance2.exclusiveMinimum).toBe(0);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessThickSolidOperation.required).toEqual([
      'type',
      'thickness',
      'openingFaces',
    ]);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessThickSolidOperation.properties.thickness.not).toEqual({ const: 0 });
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessPadOperation.required).toEqual([
      'type',
      'profile',
      'depth',
    ]);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessPadOperation.properties.depth.exclusiveMinimum).toBe(0);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessPadOperation.properties.depth2.exclusiveMinimum).toBe(0);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessPocketOperation.required).toEqual([
      'type',
      'profile',
    ]);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessRevolveOperation.required).toEqual([
      'type',
      'profile',
      'axis',
    ]);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessRevolveOperation.properties.angle.exclusiveMinimum).toBe(0);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessRevolveOperation.properties.angle.maximum).toBe(360);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessGrooveOperation.required).toEqual([
      'type',
      'profile',
      'axis',
    ]);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessGrooveOperation.properties.angle.exclusiveMinimum).toBe(0);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessGrooveOperation.properties.angle.maximum).toBe(360);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf).toHaveLength(41);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.SemanticTopoSelector.oneOf).toHaveLength(3);
  });

  it('accepts valid POCKET commands (blind depth > 0, isThroughAll omitting depth or depth >= 0)', () => {
    const blindRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-blind',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        featureId: 'pocket-1',
        sketchId: 'sketch-pocket-1',
        name: 'BlindHole',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { normal: { x: 0, y: 0, z: 1 } },
          },
        },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
        depth: 10,
        isReversed: true,
      },
    });
    expect(blindRes.valid).toBe(true);

    const throughOmittedRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-through-omit',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'POCKET',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
        isThroughAll: true,
      },
    });
    expect(throughOmittedRes.valid).toBe(true);

    const throughZeroRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-through-zero',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 6, height: 6 },
        depth: 0,
        isThroughAll: true,
      },
    });
    expect(throughZeroRes.valid).toBe(true);
  });

  it('rejects invalid POCKET commands (missing/non-positive depth when blind, negative depth when through-all, non-FACE selector, unknown keys)', () => {
    const blindMissingDepth = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-no-depth',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
      },
    });
    expect(blindMissingDepth.valid).toBe(false);
    if (!blindMissingDepth.valid) {
      expect(blindMissingDepth.issues.some((i) => i.path === 'operation.depth')).toBe(true);
    }

    const blindZeroDepth = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-zero-depth',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
        depth: 0,
        isThroughAll: false,
      },
    });
    expect(blindZeroDepth.valid).toBe(false);
    if (!blindZeroDepth.valid) {
      expect(blindZeroDepth.issues.some((i) => i.path === 'operation.depth')).toBe(true);
    }

    const throughNegDepth = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-neg-depth',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
        depth: -5,
        isThroughAll: true,
      },
    });
    expect(throughNegDepth.valid).toBe(false);
    if (!throughNegDepth.valid) {
      expect(throughNegDepth.issues.some((i) => i.path === 'operation.depth')).toBe(true);
    }

    const badFaceSubType = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-bad-sub',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        plane: {
          kind: 'FACE',
          selector: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 },
        },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
        depth: 5,
      },
    });
    expect(badFaceSubType.valid).toBe(false);
    if (!badFaceSubType.valid) {
      expect(badFaceSubType.issues.some((i) => i.path === 'operation.plane.selector.subType')).toBe(true);
    }

    const unknownKey = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pocket-extra',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'POCKET',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4 },
        depth: 5,
        mergeSolids: false,
      },
    });
    expect(unknownKey.valid).toBe(false);
    if (!unknownKey.valid) {
      expect(unknownKey.issues.some((i) => i.code === 'UNKNOWN_PROPERTY')).toBe(true);
    }
  });

  it('accepts valid PAD commands for DEFAULT_PLANE RECTANGLE, FACE CIRCLE, and POLYGON profiles', () => {
    const rectRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-rect',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        featureId: 'pad-1',
        sketchId: 'sketch-1',
        name: 'BaseBox',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-front',
          offset: 5,
          reversed: false,
        },
        profile: {
          kind: 'RECTANGLE',
          center: { x: 0, y: 0 },
          width: 20,
          height: 30,
        },
        depth: 10,
        depth2: 4,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
      },
    });
    expect(rectRes.valid).toBe(true);

    const circleFaceRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-circle',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { normal: { x: 0, y: 0, z: 1 } },
          },
        },
        profile: {
          kind: 'CIRCLE',
          center: { x: 2, y: -3 },
          radius: 5,
        },
        depth: 8,
      },
    });
    expect(circleFaceRes.valid).toBe(true);

    const polyRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-poly',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: {
          kind: 'DEFAULT_PLANE',
          planeId: 'plane-top',
        },
        profile: {
          kind: 'POLYGON',
          points: [
            { x: 0, y: 0 },
            { x: 10, y: 0 },
            { x: 5, y: 8 },
          ],
        },
        depth: 12,
      },
    });
    expect(polyRes.valid).toBe(true);
  });

  it('rejects invalid PAD commands (non-positive dimensions, short polygon, non-FACE selector, unknown planeId, unknown keys)', () => {
    const badWidth = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-bad-w',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 0, height: 10 },
        depth: 10,
      },
    });
    expect(badWidth.valid).toBe(false);
    if (!badWidth.valid) {
      expect(badWidth.issues.some((i) => i.path === 'operation.profile.width')).toBe(true);
    }

    const badHeight = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-bad-h',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 0, y: 0 }, width: 10, height: -5 },
        depth: 10,
      },
    });
    expect(badHeight.valid).toBe(false);
    if (!badHeight.valid) {
      expect(badHeight.issues.some((i) => i.path === 'operation.profile.height')).toBe(true);
    }

    const badRadius = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-bad-r',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: -1 },
        depth: 10,
      },
    });
    expect(badRadius.valid).toBe(false);
    if (!badRadius.valid) {
      expect(badRadius.issues.some((i) => i.path === 'operation.profile.radius')).toBe(true);
    }

    const shortPoly = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-short-poly',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'POLYGON',
          points: [
            { x: 0, y: 0 },
            { x: 10, y: 0 },
          ],
        },
        depth: 10,
      },
    });
    expect(shortPoly.valid).toBe(false);
    if (!shortPoly.valid) {
      expect(shortPoly.issues.some((i) => i.path === 'operation.profile.points')).toBe(true);
    }

    const badDepth = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-bad-d',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
        depth: 0,
        depth2: -2,
      },
    });
    expect(badDepth.valid).toBe(false);
    if (!badDepth.valid) {
      expect(badDepth.issues.some((i) => i.path === 'operation.depth')).toBe(true);
      expect(badDepth.issues.some((i) => i.path === 'operation.depth2')).toBe(true);
    }

    const edgePlaneSelector = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-edge-plane',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: {
          kind: 'FACE',
          selector: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 },
        },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
        depth: 10,
      },
    });
    expect(edgePlaneSelector.valid).toBe(false);
    if (!edgePlaneSelector.valid) {
      expect(edgePlaneSelector.issues.some((i) => i.path === 'operation.plane.selector.subType')).toBe(true);
    }

    const badPlaneId = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-bad-plane',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-bottom' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
        depth: 10,
      },
    });
    expect(badPlaneId.valid).toBe(false);
    if (!badPlaneId.valid) {
      expect(badPlaneId.issues.some((i) => i.path === 'operation.plane.planeId')).toBe(true);
    }

    const unknownKey = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-extra-key',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
        depth: 10,
        unexpected: true,
      },
    });
    expect(unknownKey.valid).toBe(false);
    if (!unknownKey.valid) {
      expect(unknownKey.issues.some((i) => i.code === 'UNKNOWN_PROPERTY')).toBe(true);
    }
  });

  it('accepts valid equidistant and dual-distance CHAMFER commands', () => {
    const eqRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-chamfer-eq',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'CHAMFER',
        distance: 2,
        targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
      },
    });
    expect(eqRes.valid).toBe(true);
    if (eqRes.valid && eqRes.command.operation.type === 'CHAMFER') {
      expect(eqRes.command.operation.distance).toBe(2);
      expect(eqRes.command.operation.distance2).toBeUndefined();
      expect(eqRes.command.operation.refFace).toBeUndefined();
    }

    const dualRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-chamfer-dual',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'CHAMFER',
        featureId: 'chamfer-1',
        name: 'DualChamfer',
        distance: 2,
        distance2: 4,
        targets: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'EDGE',
            cardinality: 'SINGLE',
            query: {
              adjacentFaceNormals: [
                { x: 0, y: 0, z: 1 },
                { x: 1, y: 0, z: 0 },
              ],
            },
          },
        ],
        refFace: {
          kind: 'GEOMETRY_QUERY',
          subType: 'FACE',
          cardinality: 'SINGLE',
          query: {
            normal: { x: 0, y: 0, z: 1 },
          },
        },
      },
    });
    expect(dualRes.valid).toBe(true);
    if (dualRes.valid && dualRes.command.operation.type === 'CHAMFER') {
      expect(dualRes.command.operation.distance).toBe(2);
      expect(dualRes.command.operation.distance2).toBe(4);
      expect(dualRes.command.operation.refFace?.subType).toBe('FACE');
    }
  });

  it('rejects invalid CHAMFER commands (missing/bad distance, bad distance2, non-FACE refFace)', () => {
    const missingDistance = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-chamfer-no-dist',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'CHAMFER',
        targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
      },
    });
    expect(missingDistance.valid).toBe(false);
    if (!missingDistance.valid) {
      expect(missingDistance.issues.some((i) => i.path === 'operation.distance')).toBe(true);
    }

    for (const badDist of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = validateAICommand({
        schemaVersion: '1.0',
        commandId: 'cmd-chamfer-bad-d2',
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: 'CHAMFER',
          distance: 2,
          distance2: badDist,
          targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
        },
      });
      expect(res.valid).toBe(false);
      if (!res.valid) {
        expect(res.issues.some((i) => i.path === 'operation.distance2')).toBe(true);
      }
    }

    const nonFaceRefFace = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-chamfer-bad-refface',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'CHAMFER',
        distance: 2,
        distance2: 4,
        targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
        refFace: {
          kind: 'LOCAL_INDEX',
          subType: 'EDGE',
          localIndex: 1,
        },
      },
    });
    expect(nonFaceRefFace.valid).toBe(false);
    if (!nonFaceRefFace.valid) {
      expect(nonFaceRefFace.issues.some((i) => i.path === 'operation.refFace.subType')).toBe(true);
    }
  });

  it('accepts valid THICK_SOLID commands and rejects invalid thickness, empty openingFaces, and non-FACE openingFaces', () => {
    const validRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-ok',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'THICK_SOLID',
        featureId: 'shell-1',
        name: 'TopOpenShell',
        thickness: 2,
        isOutward: false,
        openingFaces: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: {
              surfaceType: 'PLANE',
              normal: { x: 0, y: 0, z: 1 },
            },
          },
        ],
      },
    });
    expect(validRes.valid).toBe(true);
    if (validRes.valid && validRes.command.operation.type === 'THICK_SOLID') {
      expect(validRes.command.operation.thickness).toBe(2);
      expect(validRes.command.operation.isOutward).toBe(false);
      expect(validRes.command.operation.openingFaces[0].subType).toBe('FACE');
    }

    const negThickness = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-neg',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'THICK_SOLID',
        thickness: -1.5,
        openingFaces: [{ kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 }],
      },
    });
    expect(negThickness.valid).toBe(true);

    const zeroThickness = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-zero',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'THICK_SOLID',
        thickness: 0,
        openingFaces: [{ kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 }],
      },
    });
    expect(zeroThickness.valid).toBe(false);
    if (!zeroThickness.valid) {
      expect(zeroThickness.issues.some((i) => i.path === 'operation.thickness')).toBe(true);
    }

    const emptyFaces = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-empty',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'THICK_SOLID',
        thickness: 2,
        openingFaces: [],
      },
    });
    expect(emptyFaces.valid).toBe(false);
    if (!emptyFaces.valid) {
      expect(emptyFaces.issues.some((i) => i.path === 'operation.openingFaces')).toBe(true);
    }

    const edgeOpeningFace = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-edge',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'THICK_SOLID',
        thickness: 2,
        openingFaces: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
      },
    });
    expect(edgeOpeningFace.valid).toBe(false);
    if (!edgeOpeningFace.valid) {
      expect(edgeOpeningFace.issues.some((i) => i.path === 'operation.openingFaces[0].subType')).toBe(true);
    }

    const badOutward = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-shell-outward',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'THICK_SOLID',
        thickness: 2,
        isOutward: 'yes',
        openingFaces: [{ kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 }],
      },
    });
    expect(badOutward.valid).toBe(false);
    if (!badOutward.valid) {
      expect(badOutward.issues.some((i) => i.path === 'operation.isOutward')).toBe(true);
    }
  });

  it('accepts valid REVOLVE and GROOVE commands with named axes and LINE_2D construction axes', () => {
    const revNamedRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-rev-named',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'REVOLVE',
        featureId: 'rev-1',
        sketchId: 'sketch-rev-1',
        name: 'RingRevolve',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 10, y: 10 }, width: 10, height: 20 },
        axis: 'v-axis',
        angle: 360,
        isReversed: false,
        mergeSolids: true,
      },
    });
    expect(revNamedRes.valid).toBe(true);

    const revLine2DRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-rev-line2d',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'REVOLVE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 12, y: 5 }, width: 4, height: 10 },
        axis: { kind: 'LINE_2D', start: { x: 0, y: 0 }, end: { x: 0, y: 20 } },
        angle: 180,
      },
    });
    expect(revLine2DRes.valid).toBe(true);

    const grvDefaultAngleRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-grv-default',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'GROOVE',
        featureId: 'grv-1',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 14, y: 10 }, width: 4, height: 8 },
        axis: 'v-axis',
      },
    });
    expect(grvDefaultAngleRes.valid).toBe(true);

    const grvLine2DRes = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-grv-line2d',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'GROOVE',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { normal: { x: 0, y: 0, z: 1 } },
          },
        },
        profile: { kind: 'CIRCLE', center: { x: 15, y: 10 }, radius: 2 },
        axis: { kind: 'LINE_2D', start: { x: 0, y: 0 }, end: { x: 0, y: 10 } },
        angle: 90,
        isReversed: true,
      },
    });
    expect(grvLine2DRes.valid).toBe(true);
  });

  it('rejects invalid REVOLVE and GROOVE commands (angle <= 0, angle > 360, degenerate LINE_2D axis, invalid axis name, mergeSolids on GROOVE)', () => {
    for (const opType of ['REVOLVE', 'GROOVE'] as const) {
      for (const badAngle of [0, -45, 360.01, 720, Number.NaN, Number.POSITIVE_INFINITY]) {
        const res = validateAICommand({
          schemaVersion: '1.0',
          commandId: `cmd-${opType.toLowerCase()}-bad-angle`,
          baseRevision: 'rev-0',
          mode: 'PREVIEW',
          operation: {
            type: opType,
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
            profile: { kind: 'RECTANGLE', center: { x: 10, y: 10 }, width: 4, height: 8 },
            axis: 'v-axis',
            angle: badAngle,
          },
        });
        expect(res.valid).toBe(false);
        if (!res.valid) {
          expect(res.issues.some((i) => i.path === 'operation.angle')).toBe(true);
        }
      }

      const zeroLenAxis = validateAICommand({
        schemaVersion: '1.0',
        commandId: `cmd-${opType.toLowerCase()}-zero-axis`,
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: opType,
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: { kind: 'RECTANGLE', center: { x: 10, y: 10 }, width: 4, height: 8 },
          axis: { kind: 'LINE_2D', start: { x: 1, y: 2 }, end: { x: 1, y: 2 + 1e-7 } },
        },
      });
      expect(zeroLenAxis.valid).toBe(false);
      if (!zeroLenAxis.valid) {
        expect(zeroLenAxis.issues.some((i) => i.path === 'operation.axis')).toBe(true);
      }

      const badNamedAxis = validateAICommand({
        schemaVersion: '1.0',
        commandId: `cmd-${opType.toLowerCase()}-bad-axis-name`,
        baseRevision: 'rev-0',
        mode: 'PREVIEW',
        operation: {
          type: opType,
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: { kind: 'RECTANGLE', center: { x: 10, y: 10 }, width: 4, height: 8 },
          axis: 'w-axis',
        },
      });
      expect(badNamedAxis.valid).toBe(false);
      if (!badNamedAxis.valid) {
        expect(badNamedAxis.issues.some((i) => i.path === 'operation.axis')).toBe(true);
      }
    }

    const grooveMergeSolids = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-groove-extra-merge',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'GROOVE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'RECTANGLE', center: { x: 14, y: 10 }, width: 4, height: 8 },
        axis: 'v-axis',
        mergeSolids: false,
      },
    });
    expect(grooveMergeSolids.valid).toBe(false);
    if (!grooveMergeSolids.valid) {
      expect(grooveMergeSolids.issues.some((i) => i.code === 'UNKNOWN_PROPERTY')).toBe(true);
    }
  });

  it('accepts valid HOLE (SIMPLE, COUNTERBORE, COUNTERSUNK) and DRAFT commands', () => {
    const simpleBlind = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-simple',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'HOLE',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { normal: { x: 0, y: 0, z: 1 } },
          },
        },
        centers: [{ x: 0, y: 0 }, { x: 8, y: 0 }],
        holeType: 'SIMPLE',
        diameter: 5,
        depth: 10,
        tipAngle: 118,
      },
    });
    expect(simpleBlind.valid).toBe(true);

    const cboreThrough = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-cbore',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'HOLE',
        featureId: 'hole-1',
        sketchId: 'sketch-hole-1',
        name: 'TopCBore',
        plane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { normal: { x: 0, y: 0, z: 1 } },
          },
        },
        centers: [{ x: 0, y: 0 }],
        holeType: 'COUNTERBORE',
        diameter: 6,
        isThroughAll: true,
        cboreDiameter: 10,
        cboreDepth: 4,
      },
    });
    expect(cboreThrough.valid).toBe(true);

    const csinkBlind = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-csink',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'HOLE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        centers: [{ x: 0, y: 0 }],
        holeType: 'COUNTERSUNK',
        diameter: 6,
        depth: 12,
        csinkDiameter: 12,
        csinkAngle: 90,
      },
    });
    expect(csinkBlind.valid).toBe(true);

    const draftValid = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-draft-valid',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'DRAFT',
        featureId: 'draft-1',
        name: 'SideDraft',
        targetFaces: [
          {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { normal: { x: 1, y: 0, z: 0 } },
          },
        ],
        neutralPlane: {
          kind: 'FACE',
          selector: {
            kind: 'GEOMETRY_QUERY',
            subType: 'FACE',
            cardinality: 'SINGLE',
            query: { normal: { x: 0, y: 0, z: -1 } },
          },
        },
        angle: 5,
        isReversed: false,
      },
    });
    expect(draftValid.valid).toBe(true);
  });

  it('rejects invalid HOLE and DRAFT commands (empty centers/targetFaces, bad diameters/depths, out-of-range angle, non-FACE selector)', () => {
    const emptyCenters = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-empty',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'HOLE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        centers: [],
        holeType: 'SIMPLE',
        diameter: 6,
        isThroughAll: true,
      },
    });
    expect(emptyCenters.valid).toBe(false);
    if (!emptyCenters.valid) {
      expect(emptyCenters.issues.some((i) => i.path === 'operation.centers')).toBe(true);
    }

    const badDiameter = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-bad-dia',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'HOLE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        centers: [{ x: 0, y: 0 }],
        holeType: 'SIMPLE',
        diameter: 0,
        isThroughAll: true,
      },
    });
    expect(badDiameter.valid).toBe(false);
    if (!badDiameter.valid) {
      expect(badDiameter.issues.some((i) => i.path === 'operation.diameter')).toBe(true);
    }

    const badCboreDia = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-bad-cbore-dia',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'HOLE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        centers: [{ x: 0, y: 0 }],
        holeType: 'COUNTERBORE',
        diameter: 6,
        isThroughAll: true,
        cboreDiameter: 6,
        cboreDepth: 4,
      },
    });
    expect(badCboreDia.valid).toBe(false);
    if (!badCboreDia.valid) {
      expect(badCboreDia.issues.some((i) => i.path === 'operation.cboreDiameter')).toBe(true);
    }

    const badCboreDepth = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-bad-cbore-depth',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'HOLE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        centers: [{ x: 0, y: 0 }],
        holeType: 'COUNTERBORE',
        diameter: 6,
        isThroughAll: true,
        cboreDiameter: 10,
        cboreDepth: 0,
      },
    });
    expect(badCboreDepth.valid).toBe(false);
    if (!badCboreDepth.valid) {
      expect(badCboreDepth.issues.some((i) => i.path === 'operation.cboreDepth')).toBe(true);
    }

    const badCsinkDia = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-bad-csink-dia',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'HOLE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        centers: [{ x: 0, y: 0 }],
        holeType: 'COUNTERSUNK',
        diameter: 8,
        depth: 12,
        csinkDiameter: 7,
      },
    });
    expect(badCsinkDia.valid).toBe(false);
    if (!badCsinkDia.valid) {
      expect(badCsinkDia.issues.some((i) => i.path === 'operation.csinkDiameter')).toBe(true);
    }

    const blindNoDepth = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-hole-no-depth',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'HOLE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        centers: [{ x: 0, y: 0 }],
        holeType: 'SIMPLE',
        diameter: 6,
      },
    });
    expect(blindNoDepth.valid).toBe(false);
    if (!blindNoDepth.valid) {
      expect(blindNoDepth.issues.some((i) => i.path === 'operation.depth')).toBe(true);
    }

    const emptyTargetFaces = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-draft-empty-faces',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'DRAFT',
        targetFaces: [],
        neutralPlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        angle: 5,
      },
    });
    expect(emptyTargetFaces.valid).toBe(false);
    if (!emptyTargetFaces.valid) {
      expect(emptyTargetFaces.issues.some((i) => i.path === 'operation.targetFaces')).toBe(true);
    }

    const edgeTargetFace = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-draft-edge-target',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'DRAFT',
        targetFaces: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
        neutralPlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        angle: 5,
      },
    });
    expect(edgeTargetFace.valid).toBe(false);
    if (!edgeTargetFace.valid) {
      expect(edgeTargetFace.issues.some((i) => i.path === 'operation.targetFaces[0].subType')).toBe(
        true
      );
    }

    for (const badAngle of [0, 0.05, -5, 45.1, 60, Number.NaN]) {
      const badDraftAngle = validateAICommand({
        schemaVersion: '1.0',
        commandId: 'cmd-draft-bad-angle',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'DRAFT',
          targetFaces: [{ kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 }],
          neutralPlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          angle: badAngle,
        },
      });
      expect(badDraftAngle.valid).toBe(false);
      if (!badDraftAngle.valid) {
        expect(badDraftAngle.issues.some((i) => i.path === 'operation.angle')).toBe(true);
      }
    }
  });

  it('accepts valid SLOT profile, ENTITIES profile, and VARIABLE FILLET commands', () => {
    const slotPad = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-slot',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'SLOT',
          center1: { x: -10, y: 0 },
          center2: { x: 10, y: 0 },
          radius: 5,
        },
        depth: 10,
      },
    });
    expect(slotPad.valid).toBe(true);

    const entitiesPad = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-pad-entities',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'ENTITIES',
          entities: [
            {
              type: 'LINE',
              id: 'edge-chord',
              start: { x: 0, y: 10 },
              end: { x: 0, y: -10 },
            },
            {
              type: 'ARC',
              center: { x: 0, y: 0 },
              radius: 10,
              startAngle: -Math.PI / 2,
              endAngle: Math.PI / 2,
            },
            {
              type: 'CIRCLE',
              center: { x: 4, y: 0 },
              radius: 2,
            },
          ],
        },
        depth: 10,
      },
    });
    expect(entitiesPad.valid).toBe(true);

    const varFillet = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-var-fillet',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'FILLET',
        mode: 'VARIABLE',
        variableSpecs: [
          {
            target: {
              kind: 'GEOMETRY_QUERY',
              subType: 'EDGE',
              cardinality: 'SINGLE',
              query: {
                curveType: 'LINE',
                nearestPoint: { point: { x: 0, y: -15, z: 20 } },
              },
            },
            startRadius: 1,
            endRadius: 4,
            controlPoints: [
              { u: 0.25, radius: 2 },
              { u: 0.75, radius: 3.5 },
            ],
            transitionMode: 'SMOOTH',
          },
        ],
      },
    });
    expect(varFillet.valid).toBe(true);
  });

  it('rejects invalid SLOT, ENTITIES, and VARIABLE FILLET commands (degenerate slot, bad entity radius, u <= 0, u >= 1, unsorted controlPoints, negative radius)', () => {
    const zeroLenSlot = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-slot-zero-len',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'SLOT',
          center1: { x: 5, y: 5 },
          center2: { x: 5, y: 5 },
          radius: 3,
        },
        depth: 10,
      },
    });
    expect(zeroLenSlot.valid).toBe(false);

    const negSlotRadius = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-slot-neg-r',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'SLOT',
          center1: { x: -5, y: 0 },
          center2: { x: 5, y: 0 },
          radius: -2,
        },
        depth: 10,
      },
    });
    expect(negSlotRadius.valid).toBe(false);

    const emptyEntities = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-entities-empty',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: { kind: 'ENTITIES', entities: [] },
        depth: 10,
      },
    });
    expect(emptyEntities.valid).toBe(false);

    const badArcRadius = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-entities-bad-arc',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'PAD',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        profile: {
          kind: 'ENTITIES',
          entities: [
            { type: 'ARC', center: { x: 0, y: 0 }, radius: 0, startAngle: 0, endAngle: Math.PI },
          ],
        },
        depth: 10,
      },
    });
    expect(badArcRadius.valid).toBe(false);

    const baseEdgeTarget = {
      kind: 'LOCAL_INDEX',
      subType: 'EDGE',
      localIndex: 0,
    };

    const badUZero = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-vf-u-zero',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        mode: 'VARIABLE',
        variableSpecs: [
          {
            target: baseEdgeTarget,
            startRadius: 1,
            endRadius: 3,
            controlPoints: [{ u: 0, radius: 2 }],
          },
        ],
      },
    });
    expect(badUZero.valid).toBe(false);

    const badUOne = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-vf-u-one',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        mode: 'VARIABLE',
        variableSpecs: [
          {
            target: baseEdgeTarget,
            startRadius: 1,
            endRadius: 3,
            controlPoints: [{ u: 1, radius: 2 }],
          },
        ],
      },
    });
    expect(badUOne.valid).toBe(false);

    const unsortedCps = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-vf-unsorted',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        mode: 'VARIABLE',
        variableSpecs: [
          {
            target: baseEdgeTarget,
            startRadius: 1,
            endRadius: 4,
            controlPoints: [
              { u: 0.7, radius: 3 },
              { u: 0.3, radius: 2 },
            ],
          },
        ],
      },
    });
    expect(unsortedCps.valid).toBe(false);

    const negVarRadius = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-vf-neg-r',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        mode: 'VARIABLE',
        variableSpecs: [
          {
            target: baseEdgeTarget,
            startRadius: -1,
            endRadius: 4,
          },
        ],
      },
    });
    expect(negVarRadius.valid).toBe(false);

    const faceTargetOnVar = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-vf-face-target',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        mode: 'VARIABLE',
        variableSpecs: [
          {
            target: { kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 },
            startRadius: 1,
            endRadius: 4,
          },
        ],
      },
    });
    expect(faceTargetOnVar.valid).toBe(false);

    const emptyVarSpecs = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-vf-empty',
      baseRevision: 'rev-1',
      mode: 'PREVIEW',
      operation: {
        type: 'FILLET',
        mode: 'VARIABLE',
        variableSpecs: [],
      },
    });
    expect(emptyVarSpecs.valid).toBe(false);
  });
});

describe('RevisionManager', () => {
  it('computes deterministic docHash independent of object key order', () => {
    const docA: DocumentTree = {
      id: 'doc-x',
      name: 'Part',
      unit: 'MMGS',
      activeBodyId: 'b1',
      rollbackIndex: -1,
      bodies: [],
      variables: {
        a: { expression: '10', value: 10 },
        b: { expression: '20', value: 20 },
      },
    };
    const docB: DocumentTree = {
      bodies: [],
      rollbackIndex: -1,
      activeBodyId: 'b1',
      unit: 'MMGS',
      name: 'Part',
      id: 'doc-x',
      variables: {
        b: { value: 20, expression: '20' },
        a: { value: 10, expression: '10' },
      },
    };

    expect(computeDocumentHash(docA)).toBe(computeDocumentHash(docB));
  });

  it('starts at rev-0 and increments monotonically through rev-1 and rev-2', () => {
    const manager = new RevisionManager(createSampleDoc('Init', 0));
    expect(manager.getCurrentRevision()).toBe('rev-0');

    const initialHistory = manager.getHistory();
    expect(initialHistory).toHaveLength(1);
    expect(initialHistory[0].revision).toBe('rev-0');
    expect(initialHistory[0].parentRevision).toBeNull();
    expect(initialHistory[0].commandId).toBeNull();

    const meta1 = manager.commitNext('rev-0', createSampleDoc('Step1', 1), 'cmd-1');
    expect(meta1.revision).toBe('rev-1');
    expect(meta1.parentRevision).toBe('rev-0');
    expect(meta1.commandId).toBe('cmd-1');
    expect(manager.getCurrentRevision()).toBe('rev-1');

    const meta2 = manager.commitNext('rev-1', createSampleDoc('Step2', 2), 'cmd-2');
    expect(meta2.revision).toBe('rev-2');
    expect(meta2.parentRevision).toBe('rev-1');
    expect(meta2.commandId).toBe('cmd-2');
    expect(meta2.docHash).not.toBe(meta1.docHash);
    expect(manager.getCurrentRevision()).toBe('rev-2');
    expect(manager.getHistory()).toHaveLength(3);
  });

  it('rejects stale baseRevision on assertBaseRevision and commitNext', () => {
    const manager = new RevisionManager(createSampleDoc('Init', 0));
    manager.commitNext('rev-0', createSampleDoc('Step1', 1), 'cmd-1');

    const check = manager.assertBaseRevision('rev-0');
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.currentRevision).toBe('rev-1');
      expect(check.message).toContain('rev-0');
      expect(check.message).toContain('rev-1');
    }

    expect(() =>
      manager.commitNext('rev-0', createSampleDoc('Stale', 9), 'cmd-stale')
    ).toThrow(RevisionConflictError);

    expect(manager.getCurrentRevision()).toBe('rev-1');
    expect(manager.getCurrentDocument().name).toBe('Step1');
    expect(manager.getHistory()).toHaveLength(2);
  });

  it('isolates internal snapshots from external mutations', () => {
    const initial = createSampleDoc('Original', 1);
    const manager = new RevisionManager(initial);

    // Mutate input reference after construction
    initial.name = 'MutatedInput';
    initial.bodies[0].features.push({
      id: 'evil',
      name: 'Evil',
      type: 'DATUM_POINT',
      mode: 'COORDINATES',
      coordinates: { x: 9, y: 9, z: 9 },
      position: { x: 9, y: 9, z: 9 },
      isVisible: true,
      isSuppressed: false,
    });

    const fetched = manager.getCurrentDocument();
    expect(fetched.name).toBe('Original');
    expect(fetched.bodies[0].features).toHaveLength(1);

    // Mutate fetched reference
    fetched.name = 'MutatedFetched';
    fetched.bodies[0].name = 'TamperedBody';
    expect(manager.getCurrentDocument().name).toBe('Original');
    expect(manager.getCurrentDocument().bodies[0].name).toBe('Body1');

    // Mutate committed doc reference after commit
    const next = createSampleDoc('Committed', 2);
    manager.commitNext('rev-0', next, 'cmd-1');
    next.name = 'MutatedAfterCommit';
    expect(manager.getCurrentDocument().name).toBe('Committed');

    // Mutate returned history copy
    const history = manager.getHistory() as unknown as Array<{ commandId: string | null }>;
    history[0].commandId = 'tampered';
    expect(manager.getHistory()[0].commandId).toBeNull();
  });

  it('rolls back cleanly without polluting previous snapshots and keeps revisions monotonic', () => {
    const manager = new RevisionManager(createSampleDoc('R0', 0));
    const rev1 = manager.commitNext('rev-0', createSampleDoc('R1', 1), 'cmd-1');
    const rev2 = manager.commitNext('rev-1', createSampleDoc('R2', 2), 'cmd-2');

    const rolled = manager.rollbackTo('rev-0');
    expect(rolled.revision).toBe('rev-0');
    expect(rolled.document.name).toBe('R0');
    expect(manager.getCurrentRevision()).toBe('rev-0');

    // Mutate rolled-back document returned to caller
    rolled.document.name = 'DirtyRollback';
    expect(manager.getCurrentDocument().name).toBe('R0');

    // Previous snapshots remain intact and recoverable
    const restoredRev2 = manager.rollbackTo('rev-2');
    expect(restoredRev2.document.name).toBe('R2');
    expect(computeDocumentHash(restoredRev2.document)).toBe(rev2.docHash);

    // Roll back to rev-1 and commit a new branch -> rev-3 (never overwrites rev-2)
    manager.rollbackTo('rev-1');
    const rev3 = manager.commitNext('rev-1', createSampleDoc('R3', 3), 'cmd-3');
    expect(rev3.revision).toBe('rev-3');
    expect(rev3.parentRevision).toBe('rev-1');

    const stillRev2 = manager.rollbackTo('rev-2');
    expect(stillRev2.document.name).toBe('R2');
    expect(computeDocumentHash(stillRev2.document)).toBe(rev2.docHash);

    const stillRev1 = manager.rollbackTo('rev-1');
    expect(stillRev1.document.name).toBe('R1');
    expect(computeDocumentHash(stillRev1.document)).toBe(rev1.docHash);

    expect(() => manager.rollbackTo('rev-999')).toThrow();
  });

  it('supports hasRevision and getDocumentAt with deep-copy isolation and without moving pointer', () => {
    const manager = new RevisionManager(createSampleDoc('Base', 0));
    manager.commitNext('rev-0', createSampleDoc('V1', 1), 'cmd-1');
    manager.commitNext('rev-1', createSampleDoc('V2', 2), 'cmd-2');

    expect(manager.hasRevision('rev-0')).toBe(true);
    expect(manager.hasRevision('rev-1')).toBe(true);
    expect(manager.hasRevision('rev-2')).toBe(true);
    expect(manager.hasRevision('rev-99')).toBe(false);

    const snap0 = manager.getDocumentAt('rev-0');
    expect(snap0.name).toBe('Base');
    expect(snap0.bodies[0].features).toHaveLength(0);
    // Current pointer must remain at rev-2
    expect(manager.getCurrentRevision()).toBe('rev-2');

    // Mutating returned snapshot must not affect stored rev-0 snapshot
    snap0.name = 'Tampered';
    snap0.bodies[0].name = 'TamperedBody';
    const snap0Again = manager.getDocumentAt('rev-0');
    expect(snap0Again.name).toBe('Base');
    expect(snap0Again.bodies[0].name).toBe('Body1');

    expect(() => manager.getDocumentAt('rev-404')).toThrow(/rev-404/);
  });
});

describe('HeadlessOperationRegistry', () => {
  it('registers all 29 default adapters including Batch 1-4, EXPORT, and feature lifecycle adapters', () => {
    const registry = createDefaultOperationRegistry();

    expect(registry.listTypes()).toEqual([
      'FILLET',
      'CHAMFER',
      'THICK_SOLID',
      'PAD',
      'POCKET',
      'REVOLVE',
      'GROOVE',
      'HOLE',
      'DRAFT',
      'LOFT',
      'SWEEP',
      'PATTERN',
      'DATUM_PLANE',
      'DATUM_LINE',
      'DATUM_POINT',
      'HELIX',
      'RIB',
      'BOOLEAN',
      'SPLIT',
      'MIRROR',
      'MEASURE',
      'CLEARANCE',
      'DRAFT_ANALYSIS',
      'SURFACE_EXTRUDE',
      'SURFACE_REVOLVE',
      'SURFACE_SWEEP',
      'SURFACE_LOFT',
      'SURFACE_FILL',
      'SURFACE_SEW',
      'SURFACE_TRIM',
      'SURFACE_OFFSET',
      'PARTING_LINE',
      'PARTING_SURFACE',
      'CORE_CAVITY',
      'GLOBAL_VARIABLE',
      'SKETCH',
      'EXPORT',
      'EDIT_FEATURE',
      'SUPPRESS',
      'UNSUPPRESS',
      'DELETE_FEATURE',
    ]);
    expect(registry.has('FILLET')).toBe(true);
    expect(registry.has('CHAMFER')).toBe(true);
    expect(registry.has('THICK_SOLID')).toBe(true);
    expect(registry.has('PAD')).toBe(true);
    expect(registry.has('POCKET')).toBe(true);
    expect(registry.has('REVOLVE')).toBe(true);
    expect(registry.has('GROOVE')).toBe(true);
    expect(registry.has('HOLE')).toBe(true);
    expect(registry.has('DRAFT')).toBe(true);
    expect(registry.has('LOFT')).toBe(true);
    expect(registry.has('SWEEP')).toBe(true);
    expect(registry.has('PATTERN')).toBe(true);
    expect(registry.has('DATUM_PLANE')).toBe(true);
    expect(registry.has('DATUM_LINE')).toBe(true);
    expect(registry.has('DATUM_POINT')).toBe(true);
    expect(registry.has('HELIX')).toBe(true);
    expect(registry.has('RIB')).toBe(true);
    expect(registry.has('BOOLEAN')).toBe(true);
    expect(registry.has('SPLIT')).toBe(true);
    expect(registry.has('MIRROR')).toBe(true);
    expect(registry.has('EXPORT')).toBe(true);
    expect(registry.has('EDIT_FEATURE')).toBe(true);
    expect(registry.has('SUPPRESS')).toBe(true);
    expect(registry.has('UNSUPPRESS')).toBe(true);
    expect(registry.has('DELETE_FEATURE')).toBe(true);
    expect(registry.has('UNKNOWN')).toBe(false);
    expect(registry.get('UNKNOWN')).toBeUndefined();

    const fillet = registry.get('FILLET');
    expect(fillet).toBeDefined();
    expect(fillet?.type).toBe('FILLET');
    expect(fillet?.requiresBaseSolid).toBe(true);
    expect(typeof fillet?.resolveTargets).toBe('function');
    expect(typeof fillet?.preview).toBe('function');
    expect(typeof fillet?.buildFeature).toBe('function');

    const chamfer = registry.get('CHAMFER');
    expect(chamfer).toBeDefined();
    expect(chamfer?.type).toBe('CHAMFER');
    expect(chamfer?.requiresBaseSolid).toBe(true);
    expect(typeof chamfer?.resolveTargets).toBe('function');
    expect(typeof chamfer?.preview).toBe('function');
    expect(typeof chamfer?.buildFeature).toBe('function');

    const thickSolid = registry.get('THICK_SOLID');
    expect(thickSolid).toBeDefined();
    expect(thickSolid?.type).toBe('THICK_SOLID');
    expect(thickSolid?.requiresBaseSolid).toBe(true);
    expect(typeof thickSolid?.resolveTargets).toBe('function');
    expect(typeof thickSolid?.preview).toBe('function');
    expect(typeof thickSolid?.buildFeature).toBe('function');

    const pad = registry.get('PAD');
    expect(pad).toBeDefined();
    expect(pad?.type).toBe('PAD');
    expect(pad?.requiresBaseSolid).toBe(false);
    expect(typeof pad?.resolveTargets).toBe('function');
    expect(typeof pad?.preview).toBe('function');
    expect(typeof pad?.buildFeature).toBe('function');

    const pocket = registry.get('POCKET');
    expect(pocket).toBeDefined();
    expect(pocket?.type).toBe('POCKET');
    expect(pocket?.requiresBaseSolid).toBe(true);
    expect(typeof pocket?.resolveTargets).toBe('function');
    expect(typeof pocket?.preview).toBe('function');
    expect(typeof pocket?.buildFeature).toBe('function');

    const revolve = registry.get('REVOLVE');
    expect(revolve).toBeDefined();
    expect(revolve?.type).toBe('REVOLVE');
    expect(revolve?.requiresBaseSolid).toBe(false);
    expect(typeof revolve?.resolveTargets).toBe('function');
    expect(typeof revolve?.preview).toBe('function');
    expect(typeof revolve?.buildFeature).toBe('function');

    const groove = registry.get('GROOVE');
    expect(groove).toBeDefined();
    expect(groove?.type).toBe('GROOVE');
    expect(groove?.requiresBaseSolid).toBe(true);
    expect(typeof groove?.resolveTargets).toBe('function');
    expect(typeof groove?.preview).toBe('function');
    expect(typeof groove?.buildFeature).toBe('function');

    const hole = registry.get('HOLE');
    expect(hole).toBeDefined();
    expect(hole?.type).toBe('HOLE');
    expect(hole?.requiresBaseSolid).toBe(true);
    expect(typeof hole?.resolveTargets).toBe('function');
    expect(typeof hole?.preview).toBe('function');
    expect(typeof hole?.buildFeature).toBe('function');

    const draft = registry.get('DRAFT');
    expect(draft).toBeDefined();
    expect(draft?.type).toBe('DRAFT');
    expect(draft?.requiresBaseSolid).toBe(true);
    expect(typeof draft?.resolveTargets).toBe('function');
    expect(typeof draft?.preview).toBe('function');
    expect(typeof draft?.buildFeature).toBe('function');
  });

  it('prevents duplicate registration unless override is explicitly enabled', () => {
    const registry = createDefaultOperationRegistry();
    expect(() => registry.register(filletAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(chamferAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(thickSolidAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(padAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(pocketAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(revolveAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(grooveAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(holeAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(draftAdapter)).toThrow(/already registered/i);

    let customBuildCalled = false;
    const customFillet: HeadlessOperationAdapter<HeadlessFilletOperation> = {
      type: 'FILLET',
      resolveTargets: (ctx) => filletAdapter.resolveTargets(ctx),
      preview: (ctx) => filletAdapter.preview(ctx),
      buildFeature: (ctx) => {
        customBuildCalled = true;
        return filletAdapter.buildFeature(ctx);
      },
    };

    registry.register(customFillet, { override: true });
    expect(registry.listTypes()).toEqual([
      'FILLET',
      'CHAMFER',
      'THICK_SOLID',
      'PAD',
      'POCKET',
      'REVOLVE',
      'GROOVE',
      'HOLE',
      'DRAFT',
      'LOFT',
      'SWEEP',
      'PATTERN',
      'DATUM_PLANE',
      'DATUM_LINE',
      'DATUM_POINT',
      'HELIX',
      'RIB',
      'BOOLEAN',
      'SPLIT',
      'MIRROR',
      'MEASURE',
      'CLEARANCE',
      'DRAFT_ANALYSIS',
      'SURFACE_EXTRUDE',
      'SURFACE_REVOLVE',
      'SURFACE_SWEEP',
      'SURFACE_LOFT',
      'SURFACE_FILL',
      'SURFACE_SEW',
      'SURFACE_TRIM',
      'SURFACE_OFFSET',
      'PARTING_LINE',
      'PARTING_SURFACE',
      'CORE_CAVITY',
      'GLOBAL_VARIABLE',
      'SKETCH',
      'EXPORT',
      'EDIT_FEATURE',
      'SUPPRESS',
      'UNSUPPRESS',
      'DELETE_FEATURE',
    ]);

    const overridden = registry.get('FILLET');
    expect(overridden).toBeDefined();
    const buildRes = overridden?.buildFeature({
      commandId: 'cmd-override',
      baseFeatureId: 'pad-1',
      operation: {
        type: 'FILLET',
        radius: 2,
        targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
      },
      resolvedRefs: [],
    });
    expect(customBuildCalled).toBe(true);
    expect(buildRes?.ok).toBe(true);
  });

  it('starts empty when constructed directly', () => {
    const empty = new HeadlessOperationRegistry();
    expect(empty.listTypes()).toEqual([]);
    expect(empty.has('FILLET')).toBe(false);
    expect(empty.get('FILLET')).toBeUndefined();

    empty.register(filletAdapter);
    expect(empty.listTypes()).toEqual(['FILLET']);
    expect(empty.has('FILLET')).toBe(true);
  });

  it('documents Y-up coordinate conventions, mm units, datum plane normals, and POCKET/HOLE directions in AI_COMMAND_JSON_SCHEMA', () => {
    const schemaJson = JSON.stringify(AI_COMMAND_JSON_SCHEMA);

    expect(schemaJson).toContain('Y-up');
    expect(schemaJson).toContain('mm');
    expect(schemaJson).toContain('plane-top');
    expect(schemaJson).toContain('plane-front');
    expect(schemaJson).toContain('plane-right');
    expect(schemaJson).toContain('(0,1,0)');
    expect(schemaJson).toContain('(0,0,1)');
    expect(schemaJson).toContain('(1,0,0)');
    expect(schemaJson).toContain('radians');

    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessPocketOperation.description).toContain(
      'isReversed: true'
    );
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessHoleOperation.description).toContain(
      'inward along -N'
    );
  });

  it('validates EXPORT, EDIT_FEATURE, SUPPRESS, UNSUPPRESS, and DELETE_FEATURE schemas strictly', () => {
    for (const format of ['STEP', 'STL', 'OBJ', 'GLB'] as const) {
      const res = validateAICommand({
        schemaVersion: '1.0',
        commandId: `cmd-export-${format}`,
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: {
          type: 'EXPORT',
          format,
          delivery: 'BOTH',
          linearDeflection: 0.05,
        },
      });
      expect(res.valid, JSON.stringify(res)).toBe(true);
    }

    expect(
      validateAICommand({
        schemaVersion: '1.0',
        commandId: 'bad-export',
        baseRevision: 'rev-1',
        mode: 'PREVIEW',
        operation: { type: 'EXPORT', format: 'IGES' },
      }).valid
    ).toBe(false);

    const validEdit = validateAICommand({
      schemaVersion: '1.0',
      commandId: 'cmd-edit-1',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: {
        type: 'EDIT_FEATURE',
        featureId: { $ref: 'step1.featureId' },
        params: { count: 12 },
      },
    });
    expect(validEdit.valid, JSON.stringify(validEdit)).toBe(true);

    // Forbids id / type / mergeSolids inside EDIT_FEATURE.params
    for (const forbiddenKey of ['id', 'type', 'mergeSolids']) {
      const badEdit = validateAICommand({
        schemaVersion: '1.0',
        commandId: `bad-edit-${forbiddenKey}`,
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'EDIT_FEATURE',
          featureId: 'feat-1',
          params: { [forbiddenKey]: true },
        },
      });
      expect(badEdit.valid, `expected ${forbiddenKey} to fail`).toBe(false);
    }

    // Rejects NaN / Infinity inside EDIT_FEATURE.params
    expect(
      validateAICommand({
        schemaVersion: '1.0',
        commandId: 'bad-edit-nan',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: {
          type: 'EDIT_FEATURE',
          featureId: 'feat-1',
          params: { depth: Number.NaN },
        },
      }).valid
    ).toBe(false);

    expect(
      validateAICommand({
        schemaVersion: '1.0',
        commandId: 'cmd-suppress',
        baseRevision: 'rev-2',
        mode: 'PREVIEW',
        operation: { type: 'SUPPRESS', featureId: 'feat-1' },
      }).valid
    ).toBe(true);

    expect(
      validateAICommand({
        schemaVersion: '1.0',
        commandId: 'cmd-unsuppress',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: { type: 'UNSUPPRESS', featureId: { $ref: 's1.featureId' } },
      }).valid
    ).toBe(true);

    expect(
      validateAICommand({
        schemaVersion: '1.0',
        commandId: 'cmd-delete',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: { type: 'DELETE_FEATURE', featureId: 'feat-1', cascade: true },
      }).valid
    ).toBe(true);
  });
});
