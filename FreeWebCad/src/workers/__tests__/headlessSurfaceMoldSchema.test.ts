import { describe, expect, it } from 'vitest';
import { buildCapabilityManifest } from '../../utils/headlessCapabilityManifest';
import {
  AI_COMMAND_JSON_SCHEMA,
  validateAICommand,
} from '../cad/headless/commandSchema';
import { createDefaultOperationRegistry } from '../cad/headless/operationRegistry';

const BATCH6_OPS = [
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
] as const;

const BATCH6_ERROR_CODES = [
  'SURFACE_PARAMS_INVALID',
  'SURFACE_NOT_FOUND',
  'SURFACE_KERNEL_FAILED',
  'MOLD_PARAMS_INVALID',
  'MOLD_KERNEL_FAILED',
] as const;

function wrap(op: Record<string, unknown>, commandId = 'b6-cmd') {
  return {
    schemaVersion: '1.0',
    commandId,
    baseRevision: 'rev-1',
    mode: 'PREVIEW',
    operation: op,
  };
}

describe('Batch 6 Surface & Mold JSON Schema & Manifest Contract', () => {
  it('registers all 11 operations and 5 error codes across Registry, JSON Schema, and Manifest', () => {
    const manifest = buildCapabilityManifest();
    const registryTypes = new Set(createDefaultOperationRegistry().listTypes());
    const manifestPartTypes = new Set(manifest.operations.part.map((op) => op.type));
    const schemaRefs = new Set<string>(
      AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf.map((i) => i.$ref)
    );

    for (const op of BATCH6_OPS) {
      expect(registryTypes.has(op), `Registry missing ${op}`).toBe(true);
      expect(manifestPartTypes.has(op), `Manifest missing ${op}`).toBe(true);
    }
    for (const ref of [
      '#/definitions/HeadlessSurfaceExtrudeOperation',
      '#/definitions/HeadlessSurfaceRevolveOperation',
      '#/definitions/HeadlessSurfaceSweepOperation',
      '#/definitions/HeadlessSurfaceLoftOperation',
      '#/definitions/HeadlessSurfaceFillOperation',
      '#/definitions/HeadlessSurfaceSewOperation',
      '#/definitions/HeadlessSurfaceTrimOperation',
      '#/definitions/HeadlessSurfaceOffsetOperation',
      '#/definitions/HeadlessPartingLineOperation',
      '#/definitions/HeadlessPartingSurfaceOperation',
      '#/definitions/HeadlessCoreCavityOperation',
    ]) {
      expect(schemaRefs.has(ref), `Schema missing ${ref}`).toBe(true);
    }

    const errorCodes = new Set(manifest.errorCodes.map((e) => e.code));
    for (const code of BATCH6_ERROR_CODES) {
      expect(errorCodes.has(code), `Manifest missing error code ${code}`).toBe(true);
    }

    for (const moldOp of ['PARTING_LINE', 'PARTING_SURFACE', 'CORE_CAVITY']) {
      const doc = manifest.operations.part.find((o) => o.type === moldOp);
      expect(doc?.modeBehavior).toBe('read-only');
    }
  });

  it('accepts valid payloads (including $ref) for all 11 operations', () => {
    const cases: Array<[string, Record<string, unknown>]> = [
      [
        'SURFACE_EXTRUDE',
        {
          type: 'SURFACE_EXTRUDE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 } }],
          },
          depth: 25,
          isSymmetric: true,
        },
      ],
      [
        'SURFACE_REVOLVE',
        {
          type: 'SURFACE_REVOLVE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 20 } }],
          },
          axis: { kind: 'LINE_2D', start: { x: 0, y: 0 }, end: { x: 0, y: 20 } },
          angle: 180,
        },
      ],
      [
        'SURFACE_SWEEP',
        {
          type: 'SURFACE_SWEEP',
          profilePlane: { kind: 'DEFAULT_PLANE', planeId: 'plane-right' },
          profile: {
            kind: 'ENTITIES',
            entities: [{ type: 'LINE', start: { x: -5, y: 0 }, end: { x: 5, y: 0 } }],
          },
          path: {
            kind: 'EDGES',
            targets: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
          },
          orientationMode: 'FRENET',
        },
      ],
      [
        'SURFACE_LOFT',
        {
          type: 'SURFACE_LOFT',
          sections: [
            { plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' }, profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10 } },
            {
              plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top', offset: 20 },
              profile: { kind: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5 },
              transform: { translate: { x: 2, y: 0 }, scale: 1.1 },
            },
          ],
          isRuled: true,
        },
      ],
      [
        'SURFACE_FILL',
        {
          type: 'SURFACE_FILL',
          boundaries: [
            {
              edgeRef: {
                kind: 'EDGE',
                featureId: { $ref: 'step1.featureId' },
                selector: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 },
              },
              continuity: 'G1',
              supportFace: { kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 },
            },
            {
              edgeRef: {
                kind: 'EDGE',
                featureId: { $ref: 'step1.featureId' },
                selector: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 1 },
              },
              continuity: 'C0',
            },
          ],
          passingPoints: [{ x: 0, y: 5, z: 0 }],
          degree: 3,
        },
      ],
      [
        'SURFACE_SEW',
        {
          type: 'SURFACE_SEW',
          surfaceFeatureIds: [{ $ref: 's1.featureId' }, 's2'],
          tolerance: 0.05,
          tryFormSolid: true,
        },
      ],
      [
        'SURFACE_TRIM',
        {
          type: 'SURFACE_TRIM',
          targetSurfaceFeatureId: { $ref: 's1.featureId' },
          tool: { kind: 'SURFACE', surfaceFeatureId: 's2' },
          keepSeedPoint: { x: 5, y: 0, z: 5 },
        },
      ],
      [
        'SURFACE_OFFSET',
        {
          type: 'SURFACE_OFFSET',
          sourceFeatureId: { $ref: 's1.featureId' },
          targetFaces: [{ kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 }],
          offsetDistance: 2.5,
          isReversed: true,
        },
      ],
      [
        'PARTING_LINE',
        {
          type: 'PARTING_LINE',
          featureId: { $ref: 'pad1.featureId' },
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          angleToleranceDeg: 1.5,
        },
      ],
      [
        'PARTING_SURFACE',
        {
          type: 'PARTING_SURFACE',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          mode: 'AUTO_PARTING_LINE',
          extensionDistance: 25,
        },
      ],
      [
        'CORE_CAVITY',
        {
          type: 'CORE_CAVITY',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          blockMargin: { x: 10, y: 15, z: 12 },
          partingElevation: 10,
        },
      ],
    ];

    for (const [label, op] of cases) {
      const res = validateAICommand(wrap(op, `ok-${label}`));
      expect(res.valid, `${label}: ${JSON.stringify(res)}`).toBe(true);
    }
  });

  it('rejects unknown keys (including mergeSolids on surfaces), bad enums, wrong subTypes, and invalid bounds', () => {
    const rejects: Array<[string, Record<string, unknown>]> = [
      [
        'SURFACE_EXTRUDE forbids mergeSolids',
        {
          type: 'SURFACE_EXTRUDE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'CIRCLE', radius: 10 },
          depth: 10,
          mergeSolids: true,
        },
      ],
      [
        'SURFACE_EXTRUDE non-positive depth',
        {
          type: 'SURFACE_EXTRUDE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          profile: { kind: 'CIRCLE', radius: 10 },
          depth: 0,
        },
      ],
      [
        'SURFACE_REVOLVE angle out of range',
        {
          type: 'SURFACE_REVOLVE',
          plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
          profile: { kind: 'ENTITIES', entities: [{ type: 'LINE', start: { x: 5, y: 0 }, end: { x: 5, y: 10 } }] },
          axis: { kind: 'LINE_2D', start: { x: 0, y: 0 }, end: { x: 0, y: 10 } },
          angle: 400,
        },
      ],
      [
        'SURFACE_LOFT requires >=2 sections',
        {
          type: 'SURFACE_LOFT',
          sections: [
            { plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' }, profile: { kind: 'CIRCLE', radius: 10 } },
          ],
        },
      ],
      [
        'SURFACE_FILL invalid continuity',
        {
          type: 'SURFACE_FILL',
          boundaries: [
            {
              edgeRef: { kind: 'EDGE', selector: { kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 } },
              continuity: 'G3',
            },
          ],
        },
      ],
      [
        'SURFACE_FILL wrong edgeRef subType',
        {
          type: 'SURFACE_FILL',
          boundaries: [
            {
              edgeRef: { kind: 'EDGE', selector: { kind: 'LOCAL_INDEX', subType: 'FACE', localIndex: 0 } },
            },
          ],
        },
      ],
      [
        'SURFACE_SEW empty array',
        {
          type: 'SURFACE_SEW',
          surfaceFeatureIds: [],
        },
      ],
      [
        'SURFACE_SEW forbids mergeSolids',
        {
          type: 'SURFACE_SEW',
          surfaceFeatureIds: ['s1'],
          mergeSolids: true,
        },
      ],
      [
        'SURFACE_TRIM unknown field',
        {
          type: 'SURFACE_TRIM',
          targetSurfaceFeatureId: 's1',
          tool: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
          extraField: 123,
        },
      ],
      [
        'SURFACE_OFFSET wrong subType',
        {
          type: 'SURFACE_OFFSET',
          targetFaces: [{ kind: 'LOCAL_INDEX', subType: 'EDGE', localIndex: 0 }],
          offsetDistance: 2,
        },
      ],
      [
        'PARTING_SURFACE bad mode',
        {
          type: 'PARTING_SURFACE',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          mode: 'RULED',
        },
      ],
      [
        'PARTING_SURFACE missing both pullDirection and partingPlane',
        {
          type: 'PARTING_SURFACE',
          mode: 'PLANAR',
        },
      ],
      [
        'CORE_CAVITY negative margin',
        {
          type: 'CORE_CAVITY',
          pullDirection: { kind: 'AXIS_VECTOR', direction: { x: 0, y: 1, z: 0 } },
          blockMargin: { uniform: -5 },
        },
      ],
    ];

    for (const [label, op] of rejects) {
      const res = validateAICommand(wrap(op, `bad-${label.replace(/\s+/g, '-')}`));
      expect(res.valid, `${label} should fail`).toBe(false);
    }
  });
});
