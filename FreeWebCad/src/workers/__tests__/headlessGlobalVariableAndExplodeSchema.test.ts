/**
 * Headless Batch 4 Schema & Assembly Runtime Tests (GLOBAL_VARIABLE, ASM_EXPLODE, ASM_CHECK_CLEARANCE)
 * File: FreeWebCad/src/workers/__tests__/headlessGlobalVariableAndExplodeSchema.test.ts
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { createHeadlessAssemblyAPI } from '../../utils/headlessAssemblyBridge';
import {
  createHeadlessAssemblyJsonEngine,
  validateAssemblyCommand,
} from '../../utils/headlessAssemblyJsonEngine';
import { validateAICommand } from '../cad/headless/commandSchema';
import { createDefaultOperationRegistry } from '../cad/headless/operationRegistry';

function wrapPart(operation: unknown) {
  return {
    schemaVersion: '1.0',
    commandId: 'cmd-b4-1',
    baseRevision: 'rev-0',
    mode: 'PREVIEW',
    operation,
  };
}

function wrapAsm(operation: unknown) {
  return {
    schemaVersion: '1.0',
    commandId: 'cmd-asm-b4-1',
    baseRevision: 'rev-0',
    mode: 'PREVIEW',
    operation,
  };
}

describe('Headless Batch 4 — GLOBAL_VARIABLE & ASM_EXPLODE Schema Validation', () => {
  it('registers GLOBAL_VARIABLE in default operation registry', () => {
    const types = createDefaultOperationRegistry().listTypes();
    expect(types).toContain('GLOBAL_VARIABLE');
  });

  it('validates GLOBAL_VARIABLE actions and rejects malformed payloads', () => {
    expect(
      validateAICommand(
        wrapPart({
          type: 'GLOBAL_VARIABLE',
          action: 'SET',
          name: 'Width',
          expression: '80',
          unit: 'mm',
          description: 'Plate width',
        })
      ).valid
    ).toBe(true);

    expect(
      validateAICommand(
        wrapPart({
          type: 'GLOBAL_VARIABLE',
          action: 'BATCH_SET',
          variables: [
            { name: 'W', expression: '50', unit: 'mm' },
            { name: 'H', expression: 'W * 0.6', unit: 'mm' },
          ],
        })
      ).valid
    ).toBe(true);

    expect(validateAICommand(wrapPart({ type: 'GLOBAL_VARIABLE', action: 'LIST' })).valid).toBe(true);
    expect(
      validateAICommand(wrapPart({ type: 'GLOBAL_VARIABLE', action: 'DELETE', name: 'W' })).valid
    ).toBe(true);
    expect(
      validateAICommand(
        wrapPart({ type: 'GLOBAL_VARIABLE', action: 'EVALUATE', expression: 'W * 2', unit: 'mm' })
      ).valid
    ).toBe(true);

    // Invalid action / missing required fields / bad unit / unknown key
    expect(validateAICommand(wrapPart({ type: 'GLOBAL_VARIABLE', action: 'RESET' })).valid).toBe(false);
    expect(validateAICommand(wrapPart({ type: 'GLOBAL_VARIABLE', action: 'SET', name: 'W' })).valid).toBe(false);
    expect(validateAICommand(wrapPart({ type: 'GLOBAL_VARIABLE', action: 'BATCH_SET', variables: [] })).valid).toBe(false);
    expect(validateAICommand(wrapPart({ type: 'GLOBAL_VARIABLE', action: 'DELETE' })).valid).toBe(false);
    expect(validateAICommand(wrapPart({ type: 'GLOBAL_VARIABLE', action: 'EVALUATE' })).valid).toBe(false);
    expect(
      validateAICommand(
        wrapPart({ type: 'GLOBAL_VARIABLE', action: 'SET', name: 'W', expression: '10', unit: 'in' })
      ).valid
    ).toBe(false);
    expect(
      validateAICommand(wrapPart({ type: 'GLOBAL_VARIABLE', action: 'LIST', extra: true })).valid
    ).toBe(false);
  });

  it('validates ASM_EXPLODE actions and rejects out-of-range / invalid payloads', () => {
    expect(
      validateAssemblyCommand(
        wrapAsm({
          type: 'ASM_EXPLODE',
          action: 'UPSERT',
          viewId: 'ev-1',
          name: 'Main Explode',
          steps: [
            {
              stepId: 's1',
              instanceIds: ['inst-1'],
              translation: { x: 0, y: 40, z: 0 },
              rotationAxis: { x: 0, y: 1, z: 0 },
              rotationAngleDeg: 90,
            },
          ],
          progress: 0.5,
        })
      ).valid
    ).toBe(true);

    expect(
      validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'SET_PROGRESS', progress: 0.75 })).valid
    ).toBe(true);
    expect(
      validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'ACTIVATE', viewId: null })).valid
    ).toBe(true);
    expect(
      validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'REMOVE', viewId: 'ev-1' })).valid
    ).toBe(true);
    expect(
      validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'EVALUATE', progress: 1 })).valid
    ).toBe(true);

    // Invalid progress, zero rotationAxis, empty steps, missing viewId
    expect(
      validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'SET_PROGRESS', progress: 1.5 })).valid
    ).toBe(false);
    expect(
      validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'SET_PROGRESS', progress: -0.1 })).valid
    ).toBe(false);
    expect(
      validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'UPSERT', steps: [] })).valid
    ).toBe(false);
    expect(
      validateAssemblyCommand(
        wrapAsm({
          type: 'ASM_EXPLODE',
          action: 'UPSERT',
          steps: [{ instanceIds: ['inst-1'], translation: { x: 0, y: 10, z: 0 }, rotationAxis: { x: 0, y: 0, z: 0 } }],
        })
      ).valid
    ).toBe(false);
    expect(validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'REMOVE' })).valid).toBe(false);
    expect(validateAssemblyCommand(wrapAsm({ type: 'ASM_EXPLODE', action: 'ACTIVATE' })).valid).toBe(false);
  });
});

describe('Headless Batch 4 — ASM_EXPLODE & ASM_CHECK_CLEARANCE Runtime', () => {
  beforeEach(() => {
    useAssemblyStore.getState().resetAssembly({ keepMode: false });
  });

  it('executes ASM_EXPLODE UPSERT / SET_PROGRESS / EVALUATE (read-only) / ACTIVATE / REMOVE without mutating nominal transforms', async () => {
    const asm = createHeadlessAssemblyAPI();
    const engine = createHeadlessAssemblyJsonEngine({ asm });

    // Create assembly and insert two parts
    const setup = await engine.executeBatch([
      {
        schemaVersion: '1.0',
        commandId: 'c-create',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: { type: 'ASM_CREATE', name: 'ExplodeTestAsm' },
      },
      {
        schemaVersion: '1.0',
        commandId: 'c-base',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          name: 'Base',
          fixed: true,
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 60, height: 10, depth: 60 } },
        },
      },
      {
        schemaVersion: '1.0',
        commandId: 'c-cap',
        baseRevision: 'rev-2',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          name: 'Cap',
          initialTransform: { position: { x: 0, y: 10, z: 0 } },
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 40, height: 10, depth: 40 } },
        },
      },
    ]);
    expect(setup.ok, JSON.stringify(setup)).toBe(true);
    const capId = setup.results[2].data?.instanceId as string;
    const revAfterSetup = setup.finalRevision;
    const nominalBefore = [...useAssemblyStore.getState().instances[capId].transformMatrix];

    // Unknown instanceId -> INSTANCE_NOT_FOUND
    const badInst = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-bad-inst',
      baseRevision: revAfterSetup,
      mode: 'PREVIEW',
      operation: {
        type: 'ASM_EXPLODE',
        action: 'UPSERT',
        steps: [{ instanceIds: ['missing-inst'], translation: { x: 0, y: 50, z: 0 } }],
      },
    });
    expect(badInst.ok).toBe(false);
    expect(badInst.error?.code).toBe('INSTANCE_NOT_FOUND');

    // Missing radialOrigin when radialDistance provided -> EXPLODE_PARAMS_INVALID
    const badRadial = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-bad-radial',
      baseRevision: revAfterSetup,
      mode: 'PREVIEW',
      operation: {
        type: 'ASM_EXPLODE',
        action: 'UPSERT',
        steps: [{ instanceIds: [capId], translation: { x: 0, y: 0, z: 0 }, radialDistance: 20 }],
      },
    });
    expect(badRadial.ok).toBe(false);
    expect(badRadial.error?.code).toBe('EXPLODE_PARAMS_INVALID');

    // PREVIEW UPSERT must NOT mutate store or advance revision
    const prevUpsert = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-prev-upsert',
      baseRevision: revAfterSetup,
      mode: 'PREVIEW',
      operation: {
        type: 'ASM_EXPLODE',
        action: 'UPSERT',
        viewId: 'ev-preview',
        name: 'PreviewOnly',
        steps: [{ instanceIds: [capId], translation: { x: 0, y: 50, z: 0 } }],
        progress: 1,
      },
    });
    expect(prevUpsert.ok, JSON.stringify(prevUpsert)).toBe(true);
    expect(prevUpsert.newRevision).toBe(revAfterSetup);
    expect(Object.keys(useAssemblyStore.getState().explodedViews)).toHaveLength(0);
    expect(useAssemblyStore.getState().explodeProgress).toBe(0);

    // COMMIT UPSERT -> advances revision
    const commitUpsert = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-commit-upsert',
      baseRevision: revAfterSetup,
      mode: 'COMMIT',
      operation: {
        type: 'ASM_EXPLODE',
        action: 'UPSERT',
        viewId: 'ev-main',
        name: 'Main Explode',
        steps: [{ stepId: 'lift-cap', instanceIds: [capId], translation: { x: 0, y: 50, z: 0 } }],
        progress: 0.5,
      },
    });
    expect(commitUpsert.ok, JSON.stringify(commitUpsert)).toBe(true);
    expect(commitUpsert.newRevision).not.toBe(revAfterSetup);
    const revAfterUpsert = commitUpsert.newRevision;

    // EVALUATE is read-only even in COMMIT mode (does NOT advance revision) and computes exact render matrix
    const evalRes = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-eval',
      baseRevision: revAfterUpsert,
      mode: 'COMMIT',
      operation: {
        type: 'ASM_EXPLODE',
        action: 'EVALUATE',
        viewId: 'ev-main',
        progress: 1.0,
      },
    });
    expect(evalRes.ok, JSON.stringify(evalRes)).toBe(true);
    expect(evalRes.newRevision).toBe(revAfterUpsert);
    const renderMatrices = evalRes.data?.renderMatrices as Record<string, number[]>;
    // Nominal y=10 + translation y=50 at progress=1.0 => render y=60
    expect(renderMatrices[capId][13]).toBeCloseTo(60, 5);
    expect(evalRes.data?.affectedInstanceCount).toBe(1);
    expect((evalRes.data?.trails as unknown[]).length).toBe(1);

    // Nominal transform matrix was NEVER mutated!
    expect(useAssemblyStore.getState().instances[capId].transformMatrix).toEqual(nominalBefore);

    // ASM_SNAPSHOT includes explodedView summary
    const snapRes = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-snap',
      baseRevision: revAfterUpsert,
      mode: 'COMMIT',
      operation: { type: 'ASM_SNAPSHOT' },
    });
    expect(snapRes.ok).toBe(true);
    expect(snapRes.newRevision).toBe(revAfterUpsert);
    const evSnap = snapRes.data?.explodedView as {
      activeExplodedViewId: string | null;
      explodeProgress: number;
      viewCount: number;
    };
    expect(evSnap.activeExplodedViewId).toBe('ev-main');
    expect(evSnap.explodeProgress).toBeCloseTo(0.5, 5);
    expect(evSnap.viewCount).toBe(1);

    // SET_PROGRESS + ACTIVATE(null) + REMOVE + missing view -> EXPLODE_VIEW_NOT_FOUND
    const setProg = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-prog',
      baseRevision: revAfterUpsert,
      mode: 'COMMIT',
      operation: { type: 'ASM_EXPLODE', action: 'SET_PROGRESS', progress: 0.8 },
    });
    expect(setProg.ok).toBe(true);
    expect(useAssemblyStore.getState().explodeProgress).toBeCloseTo(0.8, 5);

    const deactivate = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-deact',
      baseRevision: setProg.newRevision,
      mode: 'COMMIT',
      operation: { type: 'ASM_EXPLODE', action: 'ACTIVATE', viewId: null },
    });
    expect(deactivate.ok).toBe(true);
    expect(useAssemblyStore.getState().activeExplodedViewId).toBeNull();
    expect(useAssemblyStore.getState().explodeProgress).toBe(0);

    const removeRes = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-rem',
      baseRevision: deactivate.newRevision,
      mode: 'COMMIT',
      operation: { type: 'ASM_EXPLODE', action: 'REMOVE', viewId: 'ev-main' },
    });
    expect(removeRes.ok).toBe(true);
    expect(Object.keys(useAssemblyStore.getState().explodedViews)).toHaveLength(0);

    const missingView = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'c-missing-ev',
      baseRevision: removeRes.newRevision,
      mode: 'PREVIEW',
      operation: { type: 'ASM_EXPLODE', action: 'EVALUATE', viewId: 'ev-main' },
    });
    expect(missingView.ok).toBe(false);
    expect(missingView.error?.code).toBe('EXPLODE_VIEW_NOT_FOUND');
  });

  it('rolls back ASM_EXPLODE atomically on batch failure and validates ASM_CHECK_CLEARANCE scope', async () => {
    const asm = createHeadlessAssemblyAPI();
    const engine = createHeadlessAssemblyJsonEngine({ asm });

    const setup = await engine.executeBatch([
      {
        schemaVersion: '1.0',
        commandId: 'rb-create',
        baseRevision: 'rev-0',
        mode: 'COMMIT',
        operation: { type: 'ASM_CREATE', name: 'RollbackAsm' },
      },
      {
        schemaVersion: '1.0',
        commandId: 'rb-part',
        baseRevision: 'rev-1',
        mode: 'COMMIT',
        operation: {
          type: 'ASM_INSERT',
          name: 'Block1',
          source: { kind: 'PRIMITIVE', spec: { kind: 'box', width: 20, height: 20, depth: 20 } },
        },
      },
    ]);
    expect(setup.ok).toBe(true);
    const instId = setup.results[1].data?.instanceId as string;
    const revBefore = setup.finalRevision;

    // Atomic batch: step 1 creates exploded view, step 2 activates nonexistent view -> full rollback
    const failedBatch = await engine.executeBatch(
      [
        {
          schemaVersion: '1.0',
          commandId: 'b-upsert',
          baseRevision: revBefore,
          mode: 'COMMIT',
          operation: {
            type: 'ASM_EXPLODE',
            action: 'UPSERT',
            viewId: 'ev-temp',
            steps: [{ instanceIds: [instId], translation: { x: 20, y: 0, z: 0 } }],
            progress: 1,
          },
        },
        {
          schemaVersion: '1.0',
          commandId: 'b-fail',
          baseRevision: revBefore,
          mode: 'COMMIT',
          operation: { type: 'ASM_EXPLODE', action: 'ACTIVATE', viewId: 'does-not-exist' },
        },
      ],
      { atomic: true, autoChainRevision: true }
    );
    expect(failedBatch.ok).toBe(false);
    expect(failedBatch.rolledBack).toBe(true);
    expect(failedBatch.finalRevision).toBe(revBefore);
    expect(failedBatch.error?.code).toBe('EXPLODE_VIEW_NOT_FOUND');
    expect(Object.keys(useAssemblyStore.getState().explodedViews)).toHaveLength(0);

    // ASM_CHECK_CLEARANCE with nonexistent scope instance returns INSTANCE_NOT_FOUND
    const badScope = await engine.execute({
      schemaVersion: '1.0',
      commandId: 'cl-bad-scope',
      baseRevision: revBefore,
      mode: 'PREVIEW',
      operation: {
        type: 'ASM_CHECK_CLEARANCE',
        scope: [instId, 'nonexistent-inst'],
        minClearance: 2,
      },
    });
    expect(badScope.ok).toBe(false);
    expect(badScope.error?.code).toBe('INSTANCE_NOT_FOUND');
  });
});
