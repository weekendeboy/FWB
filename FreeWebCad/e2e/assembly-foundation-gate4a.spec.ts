import { test, expect } from '@playwright/test';

test.describe('Gate 4.A: Phase 4A 3D Assembly Foundation', () => {
  test.setTimeout(120_000);

  test('1. UI switches to Assembly mode, inserts plate & pin, renders (f)/(-) prefixes, toggles Fix/Float', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, {
      timeout: 30_000,
    });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    // Switch to 組合件 (Assembly) Ribbon tab
    await page.getByRole('button', { name: /組合件|組裝件|Assembly/i }).click();
    await expect(page.getByTestId('asm-btn-insert')).toBeVisible();

    // Insert Plate with Bore (first instance -> auto fixed (f))
    await page.getByTestId('asm-btn-insert').click();
    await expect(page.getByTestId('insert-component-dialog')).toBeVisible();
    await page.getByTestId('insert-preset-plate-bore-20').click();
    await expect(page.getByTestId('assembly-manager-tree')).toBeVisible();
    await expect(page.getByTestId('assembly-manager-tree')).toContainText('(f)');

    // Insert Cylinder Pin (second instance -> auto float (-))
    await page.getByTestId('asm-btn-insert').click();
    await page.getByTestId('insert-preset-pin-d20-50').click();
    await expect(page.getByTestId('assembly-manager-tree')).toContainText('(-)');
    await expect(page.getByTestId('assembly-total-dof')).toContainText('DOF: 6');

    // Toggle Fix/Float on second instance via headless or hover action
    const snap = await page.evaluate(() => window.fwcHeadless!.asm.getStateSnapshot());
    expect(snap.instanceCount).toBe(2);
    const pinId = snap.instances.find((i) => !i.isFixed)!.instanceId;
    const treeRow = page.getByTestId(`asm-tree-instance-${pinId}`);
    await treeRow.hover();
    await page.getByTestId(`asm-toggle-fix-${pinId}`).click();
    await expect(page.getByTestId('assembly-total-dof')).toContainText('DOF: 0');

    expect(errors).toEqual([]);
  });

  test('2. Headless asm.* performs semantic query, Peg-in-Hole mates (DOF 6->1->0), and atomic conflict rollback', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, {
      timeout: 30_000,
    });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    const result = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4APegInHole');

      const plate = await asm.insertComponent({
        partSource: {
          kind: 'primitive',
          spec: { kind: 'plateWithHole', width: 80, height: 60, thickness: 15, holeRadius: 10 },
        },
        name: 'BasePlate',
        fixed: true,
      });

      const pin = await asm.insertComponent({
        partSource: {
          kind: 'primitive',
          spec: { kind: 'cylinder', radius: 10, height: 50 },
        },
        name: 'Pin',
        initialTransform: {
          position: { x: 45, y: 35, z: -20 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        fixed: false,
      });

      const plateBore = asm.queryEntities({
        instanceId: plate.instanceId,
        kind: 'face',
        surfaceType: 'CYLINDER',
        radiusRange: [9.5, 10.5],
      })[0];
      const plateTop = asm.queryEntities({
        instanceId: plate.instanceId,
        kind: 'face',
        surfaceType: 'PLANE',
        normalHint: { x: 0, y: 1, z: 0 },
        extremeBy: 'maxY',
      })[0];

      const pinCyl = asm.queryEntities({
        instanceId: pin.instanceId,
        kind: 'face',
        surfaceType: 'CYLINDER',
        radiusRange: [9.5, 10.5],
      })[0];
      const pinBottom = asm.queryEntities({
        instanceId: pin.instanceId,
        kind: 'face',
        surfaceType: 'PLANE',
        normalHint: { x: 0, y: -1, z: 0 },
      })[0];

      const m1 = await asm.addMate({
        type: 'CONCENTRIC',
        targetA: plateBore.target,
        targetB: pinCyl.target,
        alignment: 'ALIGNED',
      });

      const m2 = await asm.addMate({
        type: 'COINCIDENT',
        targetA: plateTop.target,
        targetB: pinBottom.target,
        alignment: 'ANTI_ALIGNED',
      });

      // Conflict injection: impossible distance mate while coincident is active
      const conflict = await asm.addMate({
        type: 'DISTANCE',
        targetA: plateTop.target,
        targetB: pinBottom.target,
        alignment: 'ANTI_ALIGNED',
        value: 25,
      });
      const mateCountAfterConflict = asm.getStateSnapshot().mateCount;

      // Remove concentric & re-add with lockRotation -> DOF 0
      if (m1.mateId) {
        await asm.removeMate(m1.mateId);
      }
      const mLocked = await asm.addMate({
        type: 'CONCENTRIC',
        targetA: plateBore.target,
        targetB: pinCyl.target,
        alignment: 'ALIGNED',
        lockRotation: true,
      });

      const dof = await asm.getDofReport({ instanceIds: [pin.instanceId] });

      return {
        hasFoundEntities: Boolean(plateBore && plateTop && pinCyl && pinBottom),
        m1Ok: m1.ok,
        m1Dof: m1.totalDof,
        m2Ok: m2.ok,
        m2Dof: m2.totalDof,
        m2Res: m2.maxResidual,
        conflictOk: conflict.ok,
        conflictStatus: conflict.status,
        conflictCount: conflict.conflictingMateIds.length,
        mateCountAfterConflict,
        mLockedOk: mLocked.ok,
        pinFinalDof: dof.instances[pin.instanceId]?.remainingDof,
        pinFinalStatus: dof.instances[pin.instanceId]?.status,
      };
    });

    expect(result.hasFoundEntities).toBe(true);
    expect(result.m1Ok).toBe(true);
    expect(result.m2Ok).toBe(true);
    expect(result.m2Dof).toBe(1);
    expect(result.m2Res).toBeLessThan(1e-6);
    expect(result.conflictOk).toBe(false);
    expect(result.conflictStatus).toBe('OVERCONSTRAINED_CONFLICT');
    expect(result.conflictCount).toBeGreaterThanOrEqual(2);
    expect(result.mateCountAfterConflict).toBe(2);
    expect(result.mLockedOk).toBe(true);
    expect(result.pinFinalDof).toBe(0);
    expect(result.pinFinalStatus).toBe('FULLY_DEFINED');
    expect(errors).toEqual([]);
  });

  test('3. 20-instance shared-prototype .wcasm round-trip preserves poses < 1e-6 mm and renders viewport', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, {
      timeout: 30_000,
    });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    const roundTrip = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('TwentyInstances');

      const specs = [
        { kind: 'box' as const, width: 30, height: 15, depth: 20 },
        { kind: 'box' as const, width: 20, height: 10, depth: 20 },
        { kind: 'cylinder' as const, radius: 8, height: 35 },
        { kind: 'plateWithHole' as const, width: 50, height: 40, thickness: 10, holeRadius: 8 },
      ];

      for (let i = 0; i < 20; i++) {
        const spec = specs[i % 4];
        const col = i % 5;
        const row = Math.floor(i / 5);
        await asm.insertComponent({
          partSource: { kind: 'primitive', spec },
          initialTransform: {
            position: { x: col * 65, y: 0, z: row * 60 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          fixed: i === 0,
        });
      }

      const before = asm.getStateSnapshot();
      const bytes = asm.exportWCASM();
      asm.createAssembly('Cleared');
      const clearedCount = asm.getStateSnapshot().instanceCount;

      const loaded = await asm.loadWCASM(bytes);
      const after = asm.getStateSnapshot();

      let maxDelta = 0;
      for (let i = 0; i < before.instances.length; i++) {
        const bp = before.instances[i].placement.position;
        const ap = after.instances[i].placement.position;
        const d = Math.hypot(bp.x - ap.x, bp.y - ap.y, bp.z - ap.z);
        if (d > maxDelta) maxDelta = d;
      }

      return {
        beforeProtoCount: before.prototypeCount,
        clearedCount,
        loadedInstanceCount: loaded.instanceCount,
        loadedProtoCount: loaded.deduplicatedPartCount,
        maxDelta,
        byteLength: bytes.byteLength,
      };
    });

    expect(roundTrip.beforeProtoCount).toBe(4);
    expect(roundTrip.clearedCount).toBe(0);
    expect(roundTrip.loadedInstanceCount).toBe(20);
    expect(roundTrip.loadedProtoCount).toBe(4);
    expect(roundTrip.maxDelta).toBeLessThan(1e-6);
    expect(roundTrip.byteLength).toBeGreaterThan(0);

    // Wait a couple frames and verify WebGL canvas is alive & non-empty
    await page.waitForTimeout(300);
    const canvasBox = await page.locator('canvas').boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(canvasBox!.width).toBeGreaterThan(100);
    expect(canvasBox!.height).toBeGreaterThan(100);
    expect(errors).toEqual([]);
  });
});
