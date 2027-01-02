/**
 * Headless Batch 5 Real OCCT + Real PlaneGCS Transaction Tests (SKETCH & SKETCH_REF)
 * File: FreeWebCad/src/workers/__tests__/headlessSketchConstraintTransaction.occt.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance } from '../../types/occ';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { HeadlessTransactionEngine } from '../cad/headless/transactionEngine';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { loadRealOCCT } from './helpers/loadRealOCCT';

function createBlankDoc(name = 'SketchConstraintPart'): DocumentTree {
  return {
    id: 'doc-sk-1',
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

function makeConstrainedRectEntities() {
  return [
    { type: 'LINE' as const, id: 'l1', start: { x: 0, y: 0 }, end: { x: 40, y: 0 } },
    { type: 'LINE' as const, id: 'l2', start: { x: 40, y: 0 }, end: { x: 40, y: 20 } },
    { type: 'LINE' as const, id: 'l3', start: { x: 40, y: 20 }, end: { x: 0, y: 20 } },
    { type: 'LINE' as const, id: 'l4', start: { x: 0, y: 20 }, end: { x: 0, y: 0 } },
  ];
}

function makeConstrainedRectConstraints(widthExprOrVal: { value?: number; expression?: string }) {
  return [
    { id: 'c_lock', type: 'LOCK' as const, targets: [{ entityId: 'l1', subIndex: 0 }], valueX: 0, valueY: 0 },
    { id: 'c_12', type: 'COINCIDENT' as const, targets: [{ entityId: 'l1', subIndex: 1 }, { entityId: 'l2', subIndex: 0 }] },
    { id: 'c_23', type: 'COINCIDENT' as const, targets: [{ entityId: 'l2', subIndex: 1 }, { entityId: 'l3', subIndex: 0 }] },
    { id: 'c_34', type: 'COINCIDENT' as const, targets: [{ entityId: 'l3', subIndex: 1 }, { entityId: 'l4', subIndex: 0 }] },
    { id: 'c_41', type: 'COINCIDENT' as const, targets: [{ entityId: 'l4', subIndex: 1 }, { entityId: 'l1', subIndex: 0 }] },
    { id: 'c_h1', type: 'HORIZONTAL' as const, targets: [{ entityId: 'l1' }] },
    { id: 'c_h3', type: 'HORIZONTAL' as const, targets: [{ entityId: 'l3' }] },
    { id: 'c_v2', type: 'VERTICAL' as const, targets: [{ entityId: 'l2' }] },
    { id: 'c_v4', type: 'VERTICAL' as const, targets: [{ entityId: 'l4' }] },
    { id: 'c_w', type: 'DISTANCE' as const, targets: [{ entityId: 'l1' }], ...widthExprOrVal },
    { id: 'c_h', type: 'DISTANCE' as const, targets: [{ entityId: 'l2' }], value: 30 },
  ];
}

let oc: OpenCascadeInstance;
let solver: PlaneGCSSolver;

beforeAll(async () => {
  oc = await loadRealOCCT();
  solver = new PlaneGCSSolver();
  await solver.init();
}, 60_000);

afterAll(() => {
  solver?.dispose();
});

describe('Headless Transaction Engine — Batch 5 real OCCT + PlaneGCS (SKETCH & SKETCH_REF)', () => {
  it('supports CREATE/PREVIEW/INSPECT, PAD via SKETCH_REF, UPDATE_CONSTRAINTS recompute, GLOBAL_VARIABLE expression, and POCKET via SKETCH_REF', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBlankDoc(),
      sketchSolver: solver,
    });

    // 1. PREVIEW CREATE does not mutate document or advance revision
    const prevCreate = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-prev-1',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'SKETCH',
        action: 'CREATE',
        featureId: 'sk-rect',
        name: 'RectSketch',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        entities: makeConstrainedRectEntities(),
        constraints: makeConstrainedRectConstraints({ value: 60 }),
      },
    });
    expect(prevCreate.ok).toBe(true);
    expect(prevCreate.newRevision).toBe('rev-0');
    const prevSolve = (prevCreate.data?.solve ?? {}) as { status?: string; dof?: number };
    expect(prevSolve.status).toBe('FULLY_CONSTRAINED');
    expect(prevSolve.dof).toBe(0);
    expect(engine.getCurrentDocument().bodies[0].features.some((f) => f.id === 'sk-rect')).toBe(false);

    // 2. COMMIT CREATE solves 40x20 initial lines to 60x30
    const commitCreate = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-commit-1',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'CREATE',
        featureId: 'sk-rect',
        name: 'RectSketch',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        entities: makeConstrainedRectEntities(),
        constraints: makeConstrainedRectConstraints({ value: 60 }),
      },
    });
    expect(commitCreate.ok).toBe(true);
    expect(commitCreate.newRevision).toBe('rev-1');

    // 3. INSPECT is read-only and does not advance revision
    const inspectRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-inspect-1',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'INSPECT',
        sketchId: 'sk-rect',
      },
    });
    expect(inspectRes.ok).toBe(true);
    expect(inspectRes.newRevision).toBe('rev-1');
    expect(inspectRes.data?.entityCount).toBe(4);
    expect(inspectRes.data?.constraintCount).toBe(11);
    const inspEntities = inspectRes.data?.entities as Record<string, { start?: { x: number; y: number }; end?: { x: number; y: number } }>;
    expect(Math.abs((inspEntities.l1.end?.x ?? 0) - 60)).toBeLessThan(1e-4);
    expect(Math.abs((inspEntities.l2.end?.y ?? 0) - 30)).toBeLessThan(1e-4);

    // 4. PAD referencing sk-rect via SKETCH_REF (no plane specified) -> 60 * 30 * 10 = 18000 mm^3
    const padRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'pad-ref-1',
      baseRevision: 'rev-1',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        featureId: 'pad-main',
        profile: { kind: 'SKETCH_REF', sketchId: 'sk-rect' },
        depth: 10,
      },
    });
    expect(padRes.ok).toBe(true);
    expect(padRes.newRevision).toBe('rev-2');
    expect(padRes.evidence?.after.volume).toBeCloseTo(18000, 1);

    // 5. UPDATE_CONSTRAINTS driving width 60 -> 80 recomputes downstream PAD -> 80 * 30 * 10 = 24000 mm^3
    const updRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-upd-w',
      baseRevision: 'rev-2',
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'UPDATE_CONSTRAINTS',
        sketchId: 'sk-rect',
        updates: [{ id: 'c_w', value: 80 }],
      },
    });
    expect(updRes.ok).toBe(true);
    expect(updRes.newRevision).toBe('rev-3');
    expect(updRes.evidence?.after.volume).toBeCloseTo(24000, 1);

    // 6. GLOBAL_VARIABLE + expression binding: PlateW = 100 -> 100 * 30 * 10 = 30000 mm^3
    const gvRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'gv-platew',
      baseRevision: 'rev-3',
      mode: 'COMMIT',
      operation: {
        type: 'GLOBAL_VARIABLE',
        action: 'SET',
        name: 'PlateW',
        expression: '100',
        unit: 'mm',
      },
    });
    expect(gvRes.ok).toBe(true);
    expect(gvRes.newRevision).toBe('rev-4');

    const exprBindRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-bind-expr',
      baseRevision: 'rev-4',
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'UPDATE_CONSTRAINTS',
        sketchId: 'sk-rect',
        updates: [{ id: 'c_w', expression: 'PlateW' }],
      },
    });
    expect(exprBindRes.ok).toBe(true);
    expect(exprBindRes.newRevision).toBe('rev-5');
    expect(exprBindRes.evidence?.after.volume).toBeCloseTo(30000, 1);

    // 7. Create a second sketch via CREATE + ADD_ENTITIES + ADD_CONSTRAINTS, then POCKET via SKETCH_REF
    const holeSketchRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-hole-create',
      baseRevision: 'rev-5',
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'CREATE',
        featureId: 'sk-hole',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
      },
    });
    expect(holeSketchRes.ok).toBe(true);

    const addEntRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-hole-ent',
      baseRevision: holeSketchRes.newRevision,
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'ADD_ENTITIES',
        sketchId: 'sk-hole',
        entities: [{ type: 'CIRCLE', id: 'c_hole', center: { x: 50, y: 15 }, radius: 5 }],
      },
    });
    expect(addEntRes.ok).toBe(true);

    const addConRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-hole-con',
      baseRevision: addEntRes.newRevision,
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'ADD_CONSTRAINTS',
        sketchId: 'sk-hole',
        constraints: [
          { id: 'c_hole_lock', type: 'LOCK', targets: [{ entityId: 'c_hole', subIndex: 2 }], valueX: 50, valueY: 15 },
          { id: 'c_hole_d', type: 'DIAMETER', targets: [{ entityId: 'c_hole' }], value: 12 },
        ],
      },
    });
    expect(addConRes.ok).toBe(true);

    const pocketRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'pocket-ref-1',
      baseRevision: addConRes.newRevision,
      mode: 'COMMIT',
      operation: {
        type: 'POCKET',
        featureId: 'pocket-hole',
        profile: { kind: 'SKETCH_REF', sketchId: 'sk-hole' },
        isThroughAll: true,
      },
    });
    expect(pocketRes.ok).toBe(true);
    const expectedPocketVol = 30000 - Math.PI * 6 * 6 * 10;
    expect(pocketRes.evidence?.after.volume).toBeCloseTo(expectedPocketVol, 0);

    // 8. REMOVE_ENTITIES auto-cleans dependent constraints on a standalone sketch
    const tmpSk = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-tmp-create',
      baseRevision: pocketRes.newRevision,
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'CREATE',
        featureId: 'sk-tmp',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-front' },
        entities: [
          { type: 'LINE', id: 'tl1', start: { x: 0, y: 0 }, end: { x: 25, y: 0 } },
          { type: 'POINT', id: 'tp1', position: { x: 5, y: 5 } },
        ],
        constraints: [
          { id: 'tc1', type: 'HORIZONTAL', targets: [{ entityId: 'tl1' }] },
          { id: 'tc2', type: 'FIXED', targets: [{ entityId: 'tp1' }] },
        ],
      },
    });
    expect(tmpSk.ok).toBe(true);

    const editRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-tmp-edit',
      baseRevision: tmpSk.newRevision,
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'EDIT',
        sketchId: 'sk-tmp',
        name: 'TempEdited',
        planeOffset: 10,
      },
    });
    expect(editRes.ok).toBe(true);
    expect(editRes.data?.name).toBe('TempEdited');
    expect(editRes.data?.planeOffset).toBe(10);

    const remConRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-tmp-rem-c',
      baseRevision: editRes.newRevision,
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'REMOVE_CONSTRAINTS',
        sketchId: 'sk-tmp',
        constraintIds: ['tc2'],
      },
    });
    expect(remConRes.ok).toBe(true);
    expect(remConRes.data?.constraintCount).toBe(1);

    const remEntRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-tmp-rem-e',
      baseRevision: remConRes.newRevision,
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'REMOVE_ENTITIES',
        sketchId: 'sk-tmp',
        entityIds: ['tl1'],
      },
    });
    expect(remEntRes.ok).toBe(true);
    expect(remEntRes.data?.removedConstraintIds).toEqual(['tc1']);
    expect(remEntRes.data?.constraintCount).toBe(0);

    // 9. Explicit SOLVE action
    const solveRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-rect-solve',
      baseRevision: remEntRes.newRevision,
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'SOLVE',
        sketchId: 'sk-rect',
      },
    });
    expect(solveRes.ok).toBe(true);
    expect((solveRes.data?.solve as { status?: string })?.status).toBe('FULLY_CONSTRAINED');
  });

  it('rejects over-constrained sketches, missing sketches, and invalid targets without advancing revision', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBlankDoc(),
      sketchSolver: solver,
    });

    // Over-constrained CREATE must fail with SKETCH_SOLVE_FAILED
    const overRes = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-over',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'CREATE',
        featureId: 'sk-bad',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        entities: [{ type: 'LINE', id: 'l1', start: { x: 0, y: 0 }, end: { x: 20, y: 0 } }],
        constraints: [
          { id: 'c_d1', type: 'DISTANCE', targets: [{ entityId: 'l1' }], value: 20 },
          { id: 'c_d2', type: 'DISTANCE', targets: [{ entityId: 'l1' }], value: 50 },
        ],
      },
    });
    expect(overRes.ok).toBe(false);
    expect(overRes.error?.code).toBe('SKETCH_SOLVE_FAILED');
    expect(engine.getCurrentRevision()).toBe('rev-0');

    // Missing sketch in SKETCH INSPECT -> SKETCH_NOT_FOUND
    const missingSk = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-miss',
      baseRevision: 'rev-0',
      mode: 'PREVIEW',
      operation: {
        type: 'SKETCH',
        action: 'INSPECT',
        sketchId: 'no-such-sketch',
      },
    });
    expect(missingSk.ok).toBe(false);
    expect(missingSk.error?.code).toBe('SKETCH_NOT_FOUND');

    // Missing sketch in PAD SKETCH_REF -> SKETCH_NOT_FOUND
    const missingRefPad = engine.execute({
      schemaVersion: '1.0',
      commandId: 'pad-miss',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'PAD',
        profile: { kind: 'SKETCH_REF', sketchId: 'no-such-sketch' },
        depth: 10,
      },
    });
    expect(missingRefPad.ok).toBe(false);
    expect(missingRefPad.error?.code).toBe('SKETCH_NOT_FOUND');
    expect(engine.getCurrentRevision()).toBe('rev-0');

    // Invalid target entity id -> SKETCH_PARAMS_INVALID
    const badTarget = engine.execute({
      schemaVersion: '1.0',
      commandId: 'sk-bad-target',
      baseRevision: 'rev-0',
      mode: 'COMMIT',
      operation: {
        type: 'SKETCH',
        action: 'CREATE',
        plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
        entities: [{ type: 'LINE', id: 'l1', start: { x: 0, y: 0 }, end: { x: 10, y: 0 } }],
        constraints: [{ type: 'HORIZONTAL', targets: [{ entityId: 'ghost' }] }],
      },
    });
    expect(badTarget.ok).toBe(false);
    expect(badTarget.error?.code).toBe('SKETCH_PARAMS_INVALID');
    expect(engine.getCurrentRevision()).toBe('rev-0');
  });

  it('chains SKETCH CREATE -> PAD SKETCH_REF via batch $ref atomically', () => {
    const engine = new HeadlessTransactionEngine({
      oc,
      initialDoc: createBlankDoc(),
      sketchSolver: solver,
    });

    const batchRes = engine.executeBatch(
      [
        {
          schemaVersion: '1.0',
          commandId: 'step_sk',
          baseRevision: 'rev-0',
          mode: 'COMMIT',
          operation: {
            type: 'SKETCH',
            action: 'CREATE',
            plane: { kind: 'DEFAULT_PLANE', planeId: 'plane-top' },
            entities: makeConstrainedRectEntities(),
            constraints: makeConstrainedRectConstraints({ value: 50 }),
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 'step_pad',
          baseRevision: 'rev-0',
          mode: 'COMMIT',
          operation: {
            type: 'PAD',
            profile: { kind: 'SKETCH_REF', sketchId: { $ref: 'step_sk.featureId' } },
            depth: 12,
          },
        },
      ],
      { atomic: true, autoChainRevision: true }
    );

    expect(batchRes.ok).toBe(true);
    expect(batchRes.finalRevision).toBe('rev-2');
    const padStep = batchRes.results[1];
    expect(padStep.ok).toBe(true);
    expect(padStep.evidence?.after.volume).toBeCloseTo(50 * 30 * 12, 1);
  });
});
