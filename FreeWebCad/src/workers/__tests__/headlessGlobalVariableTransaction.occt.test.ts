/**
 * Headless Batch 4 Real OCCT Transaction Tests (GLOBAL_VARIABLE)
 * File: FreeWebCad/src/workers/__tests__/headlessGlobalVariableTransaction.occt.test.ts
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { WCADReader } from '../../io/wcad/WCADReader';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { HeadlessTransactionEngine } from '../cad/headless/transactionEngine';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBlankDoc(name = 'GlobalVarPart'): DocumentTree {
  return {
    id: 'doc-gv-1',
    name,
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-main',
        name: 'Body',
        features: [...getDefaultDatumPlanes()],
        tipFeatureId: null,
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
      },
    ],
    activeBodyId: 'body-main',
    rollbackIndex: -1,
  };
}

let oc: OpenCascadeInstance;

beforeAll(async () => {
  oc = await loadRealOCCT();
}, 60_000);

describe('Headless Transaction Engine — Batch 4 real OCCT (GLOBAL_VARIABLE)', () => {
  it('supports SET, BATCH_SET interdependent expressions, LIST, EVALUATE + $ref into PAD, and DELETE protection', () => {
    const engine = new HeadlessTransactionEngine({ oc, initialDoc: createBlankDoc() });

    // PREVIEW SET must not mutate document or advance revision
    const prevSet = engine.preview({
      schemaVersion: '1.0',
      commandId: 'gv-prev',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'GLOBAL_VARIABLE',
        action: 'SET',
        name: 'Width',
        expression: '60',
        unit: 'mm',
      },
    });
    expect(prevSet.ok, JSON.stringify(prevSet)).toBe(true);
    expect(prevSet.newRevision).toBe('rev-0');
    expect(prevSet.data?.value).toBeCloseTo(60, 6);
    expect(engine.getCurrentDocument().variables).toBeUndefined();

    // BATCH_SET interdependent formulas + EVALUATE + $ref into PAD depth in one atomic batch
    const batch = engine.executeBatch(
      [
        {
          schemaVersion: '1.0',
          commandId: 's1-vars',
          baseRevision: 'rev-0',
          mode: 'COMMIT',
          operation: {
            type: 'GLOBAL_VARIABLE',
            action: 'BATCH_SET',
            variables: [
              { name: 'Width', expression: '40', unit: 'mm', description: 'Base width' },
              { name: 'Depth', expression: 'Width * 0.5', unit: 'mm' },
              { name: 'Height', expression: 'Depth + 10', unit: 'mm' },
            ],
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 's2-eval',
          baseRevision: 'rev-1',
          mode: 'COMMIT',
          operation: {
            type: 'GLOBAL_VARIABLE',
            action: 'EVALUATE',
            expression: 'Height',
            unit: 'mm',
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 's3-pad',
          baseRevision: 'rev-1',
          mode: 'COMMIT',
          operation: {
            type: 'PAD',
            name: 'ParametricBox',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
            profile: {
              kind: 'RECTANGLE',
              center: { x: 0, y: 0 },
              width: { $ref: 's1-vars.values.Width' } as unknown as number,
              height: { $ref: 's1-vars.values.Depth' } as unknown as number,
            },
            depth: { $ref: 's2-eval.value' } as unknown as number,
          },
        },
      ],
      { atomic: true, autoChainRevision: true }
    );

    expect(batch.ok, JSON.stringify(batch)).toBe(true);
    expect(batch.results[0].newRevision).toBe('rev-1');
    // EVALUATE is read-only -> does not advance revision
    expect(batch.results[1].newRevision).toBe('rev-1');
    expect(batch.results[1].data?.value).toBeCloseTo(30, 6);
    // PAD used W=40, D=20, H=30 => volume = 24000 mm^3
    expect(batch.results[2].newRevision).toBe('rev-2');
    expect(batch.results[2].evidence?.volume).toBeCloseTo(24_000, 0);

    // LIST is read-only
    const listRes = engine.commit({
      schemaVersion: '1.0',
      commandId: 'gv-list',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: { type: 'GLOBAL_VARIABLE', action: 'LIST' },
    });
    expect(listRes.ok).toBe(true);
    expect(listRes.newRevision).toBe('rev-2');
    expect(listRes.data?.count).toBe(3);
    expect((listRes.data?.values as Record<string, number>).Height).toBeCloseTo(30, 6);

    // Deleting Width while Depth references Width -> VARIABLE_EXPRESSION_INVALID
    const badDel = engine.commit({
      schemaVersion: '1.0',
      commandId: 'gv-del-ref',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: { type: 'GLOBAL_VARIABLE', action: 'DELETE', name: 'Width' },
    });
    expect(badDel.ok).toBe(false);
    expect(badDel.error?.code).toBe('VARIABLE_EXPRESSION_INVALID');
    expect(engine.getCurrentRevision()).toBe('rev-2');

    // Deleting leaf Height succeeds and advances revision
    const delLeaf = engine.commit({
      schemaVersion: '1.0',
      commandId: 'gv-del-ok',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: { type: 'GLOBAL_VARIABLE', action: 'DELETE', name: 'Height' },
    });
    expect(delLeaf.ok, JSON.stringify(delLeaf)).toBe(true);
    expect(delLeaf.newRevision).toBe('rev-3');
    expect(delLeaf.data?.remainingCount).toBe(2);

    // .wcad round-trip preserves document.variables
    const wcadBytes = WCADWriter.serialize(engine.getCurrentDocument());
    const restored = WCADReader.deserialize(wcadBytes);
    expect(restored.document.variables?.Width?.value).toBeCloseTo(40, 6);
    expect(restored.document.variables?.Depth?.value).toBeCloseTo(20, 6);
    expect(restored.document.variables?.Height).toBeUndefined();

    engine.dispose();
  });

  it('rejects invalid names, reserved keywords, circular references, missing deletes, and rolls back atomically', () => {
    const engine = new HeadlessTransactionEngine({ oc, initialDoc: createBlankDoc('ErrorVarPart') });

    // Reserved keyword 'pi'
    const resReserved = engine.preview({
      schemaVersion: '1.0',
      commandId: 'err-reserved',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: { type: 'GLOBAL_VARIABLE', action: 'SET', name: 'pi', expression: '3.14' },
    });
    expect(resReserved.ok).toBe(false);
    expect(resReserved.error?.code).toBe('VARIABLE_NAME_INVALID');

    // Illegal identifier '123Width'
    const resBadName = engine.preview({
      schemaVersion: '1.0',
      commandId: 'err-name',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: { type: 'GLOBAL_VARIABLE', action: 'SET', name: '123Width', expression: '10' },
    });
    expect(resBadName.ok).toBe(false);
    expect(resBadName.error?.code).toBe('VARIABLE_NAME_INVALID');

    // Circular dependency in BATCH_SET
    const resCycle = engine.preview({
      schemaVersion: '1.0',
      commandId: 'err-cycle',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'GLOBAL_VARIABLE',
        action: 'BATCH_SET',
        variables: [
          { name: 'A', expression: 'B + 1' },
          { name: 'B', expression: 'A + 1' },
        ],
      },
    });
    expect(resCycle.ok).toBe(false);
    expect(resCycle.error?.code).toBe('VARIABLE_EXPRESSION_INVALID');

    // Missing variable DELETE -> VARIABLE_NOT_FOUND
    const resMissing = engine.preview({
      schemaVersion: '1.0',
      commandId: 'err-missing',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: { type: 'GLOBAL_VARIABLE', action: 'DELETE', name: 'NoSuchVar' },
    });
    expect(resMissing.ok).toBe(false);
    expect(resMissing.error?.code).toBe('VARIABLE_NOT_FOUND');

    // Atomic batch rollback: step 1 sets X=10, step 2 references unknown Y -> rolls back to rev-0
    const failedBatch = engine.executeBatch(
      [
        {
          schemaVersion: '1.0',
          commandId: 'b1',
          baseRevision: 'rev-0',
          mode: 'COMMIT',
          operation: { type: 'GLOBAL_VARIABLE', action: 'SET', name: 'X', expression: '10' },
        },
        {
          schemaVersion: '1.0',
          commandId: 'b2',
          baseRevision: 'rev-1',
          mode: 'COMMIT',
          operation: { type: 'GLOBAL_VARIABLE', action: 'SET', name: 'Z', expression: 'UnknownVar + 5' },
        },
      ],
      { atomic: true, autoChainRevision: true }
    );
    expect(failedBatch.ok).toBe(false);
    expect(failedBatch.rolledBack).toBe(true);
    expect(failedBatch.finalRevision).toBe('rev-0');
    expect(failedBatch.error?.code).toBe('VARIABLE_EXPRESSION_INVALID');
    expect(engine.getCurrentDocument().variables).toBeUndefined();

    engine.dispose();
  });

  it('propagates GLOBAL_VARIABLE updates through injected sketchSolver to rebuild downstream PAD volume', () => {
    const doc = createBlankDoc('GlobalVarPropagatePart');
    doc.variables = {
      BoxWidth: { expression: '20', value: 20, unit: 'mm' },
    };
    const sketchId = 'sk-param-rect';
    doc.bodies[0].features.push(
      {
        id: sketchId,
        name: 'ParamSketch',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-top',
        plane: {
          id: 'plane-top',
          name: '上基準面',
          origin: { x: 0, y: 0, z: 0 },
          normal: { x: 0, y: 1, z: 0 },
          xDir: { x: 1, y: 0, z: 0 },
          yDir: { x: 0, y: 0, z: -1 },
        },
        entities: {
          l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
          l2: { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 10 }, isConstruction: false },
          l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 10 }, end: { x: 0, y: 10 }, isConstruction: false },
          l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false },
        },
        constraints: {
          cW: {
            id: 'cW',
            type: 'DISTANCE_X',
            targets: [{ entityId: 'l1', subIndex: 0 }, { entityId: 'l1', subIndex: 1 }],
            value: 20,
            expression: '= BoxWidth',
            isDriving: true,
          },
        },
      },
      {
        id: 'pad-param',
        name: 'ParamPad',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId,
        depth: 10,
        isSymmetric: false,
        isReversed: false,
        draftAngle: 0,
        mergeSolids: true,
      }
    );
    doc.bodies[0].tipFeatureId = 'pad-param';

    let solveCalls = 0;
    const mockSolver = {
      solve(entities: Record<string, import('../../types/sketch').SketchEntity>, constraints: Record<string, import('../../types/sketch').SketchConstraint>) {
        solveCalls += 1;
        const w = constraints.cW?.value ?? 20;
        const next = structuredClone(entities);
        if (next.l1?.type === 'LINE') next.l1.end.x = w;
        if (next.l2?.type === 'LINE') { next.l2.start.x = w; next.l2.end.x = w; }
        if (next.l3?.type === 'LINE') next.l3.start.x = w;
        return {
          status: 'FULLY_CONSTRAINED' as const,
          dof: 0,
          entities: next,
          conflictingConstraints: [],
          redundantConstraints: [],
        };
      },
    };

    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: doc,
      sketchSolver: mockSolver,
    });
    try {
      const upd = engine.execute({
        schemaVersion: '1.0',
        commandId: 'gv-prop-double',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: {
          type: 'GLOBAL_VARIABLE',
          action: 'SET',
          name: 'BoxWidth',
          expression: '40',
          unit: 'mm',
        },
      });
      expect(upd.ok, JSON.stringify(upd)).toBe(true);
      expect(solveCalls).toBe(1);
      // Width doubled from 20 to 40, height 10, depth 10 => volume 4000 mm^3
      expect(upd.evidence?.volume).toBeCloseTo(4000, 1);
    } finally {
      engine.dispose();
    }
  });
});
