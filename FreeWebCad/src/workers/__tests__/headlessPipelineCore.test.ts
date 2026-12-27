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
        expect(result.command.operation.targets[0].kind).toBe('PERSISTENT_ID');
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
        expect(result.command.operation.targets[0].kind).toBe('LOCAL_INDEX');
        expect(result.command.operation.targets[1].kind).toBe('GEOMETRY_QUERY');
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
      'radius',
      'targets',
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
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessThickSolidOperation.properties.thickness.exclusiveMinimum).toBe(0);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.HeadlessOperation.oneOf).toHaveLength(3);
    expect(AI_COMMAND_JSON_SCHEMA.definitions.SemanticTopoSelector.oneOf).toHaveLength(3);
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
    expect(negThickness.valid).toBe(false);
    if (!negThickness.valid) {
      expect(negThickness.issues.some((i) => i.path === 'operation.thickness')).toBe(true);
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
  it('registers filletAdapter, chamferAdapter, and thickSolidAdapter by default and exposes lookup helpers', () => {
    const registry = createDefaultOperationRegistry();

    expect(registry.listTypes()).toEqual(['FILLET', 'CHAMFER', 'THICK_SOLID']);
    expect(registry.has('FILLET')).toBe(true);
    expect(registry.has('CHAMFER')).toBe(true);
    expect(registry.has('THICK_SOLID')).toBe(true);
    expect(registry.has('UNKNOWN')).toBe(false);
    expect(registry.get('UNKNOWN')).toBeUndefined();

    const fillet = registry.get('FILLET');
    expect(fillet).toBeDefined();
    expect(fillet?.type).toBe('FILLET');
    expect(typeof fillet?.resolveTargets).toBe('function');
    expect(typeof fillet?.preview).toBe('function');
    expect(typeof fillet?.buildFeature).toBe('function');

    const chamfer = registry.get('CHAMFER');
    expect(chamfer).toBeDefined();
    expect(chamfer?.type).toBe('CHAMFER');
    expect(typeof chamfer?.resolveTargets).toBe('function');
    expect(typeof chamfer?.preview).toBe('function');
    expect(typeof chamfer?.buildFeature).toBe('function');

    const thickSolid = registry.get('THICK_SOLID');
    expect(thickSolid).toBeDefined();
    expect(thickSolid?.type).toBe('THICK_SOLID');
    expect(typeof thickSolid?.resolveTargets).toBe('function');
    expect(typeof thickSolid?.preview).toBe('function');
    expect(typeof thickSolid?.buildFeature).toBe('function');
  });

  it('prevents duplicate registration unless override is explicitly enabled', () => {
    const registry = createDefaultOperationRegistry();
    expect(() => registry.register(filletAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(chamferAdapter)).toThrow(/already registered/i);
    expect(() => registry.register(thickSolidAdapter)).toThrow(/already registered/i);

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
    expect(registry.listTypes()).toEqual(['FILLET', 'CHAMFER', 'THICK_SOLID']);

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
});
