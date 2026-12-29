import { test, expect } from '@playwright/test';

test.describe('Gate 4.C: Phase 4C Sub-Assemblies, Patterns, Explode, BOM, STEP/FCStd & 150-Instance Stress', () => {
  test.setTimeout(180_000);

  test('1. Multi-level Rigid/Flexible sub-assembly toggle, Lightweight mode & 3-tier cross-part TNP (?) rebind', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, { timeout: 30_000 });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    await page.getByRole('button', { name: /組合件|組裝件|Assembly/i }).click();

    const result = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4C_SubTnp');
      const a = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 40, height: 10, depth: 40 } },
        name: 'Base',
        fixed: true,
      });
      const b = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 10, depth: 20 } },
        name: 'Block',
        initialTransform: { position: { x: 0, y: 12, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });

      const sub = asm.createSubAssembly({ name: 'SubUnit', childInstanceIds: [a.instanceId, b.instanceId], mode: 'RIGID' });
      asm.setInstanceLoadState(b.instanceId, 'LIGHTWEIGHT');

      const facesA = asm.queryEntities({ instanceId: a.instanceId, kind: 'face', normalHint: { x: 0, y: 1, z: 0 } });
      const facesB = asm.queryEntities({ instanceId: b.instanceId, kind: 'face', normalHint: { x: 0, y: -1, z: 0 } });
      const mateRes = await asm.addMate({
        type: 'COINCIDENT',
        targetA: facesA[0].target,
        targetB: facesB[0].target,
        alignment: 'ANTI_ALIGNED',
      });

      // Trigger Tier 3 dangling TNP by providing an incompatible catalog for Base
      const repair = asm.repairPrototypeTnp(a.contentHash, []);
      return {
        subId: sub.subAssemblyId,
        bId: b.instanceId,
        mateId: mateRes.mateId,
        tier3Count: repair.tier3Count,
      };
    });

    expect(result.tier3Count).toBeGreaterThanOrEqual(1);
    await expect(page.getByTestId(`asm-tree-sub-${result.subId}`)).toBeVisible();
    await expect(page.getByTestId(`asm-badge-lw-${result.bId}`)).toHaveText('LW');
    await expect(page.getByTestId(`asm-sub-mode-${result.subId}`)).toHaveText('Rigid');
    await page.getByTestId(`asm-sub-mode-${result.subId}`).click();
    await expect(page.getByTestId(`asm-sub-mode-${result.subId}`)).toHaveText('Flex');

    if (result.mateId) {
      await expect(page.getByTestId(`asm-rebind-mate-${result.mateId}`)).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  test('2. Component pattern, non-destructive exploded view, 3-view BOM modal & captureInspectionViews', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, { timeout: 30_000 });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    await page.getByRole('button', { name: /組合件|組裝件|Assembly/i }).click();

    const data = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4C_PatExpBom');
      const seed = await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'cylinder', radius: 5, height: 15 } },
        name: 'BoltSeed',
        fixed: true,
      });
      const pat = asm.addPattern({
        patternId: 'lin-bolts',
        name: 'BoltRow',
        type: 'LINEAR',
        seedInstanceIds: [seed.instanceId],
        skippedIndices: [],
        direction: { x: 1, y: 0, z: 0 },
        spacing: 20,
        count: 4,
      });

      const nominalBefore = asm.getStateSnapshot().instances[0].placement.position.y;
      asm.setExplodedView({
        viewId: 'ev-main',
        name: 'ExplodeMain',
        steps: [
          {
            stepId: 's1',
            name: 'LiftAll',
            instanceIds: [seed.instanceId, ...pat.drivenInstanceIds],
            translation: { x: 0, y: 30, z: 0 },
          },
        ],
      });
      asm.setExplodeProgress(1.0);
      const nominalAfter = asm.getStateSnapshot().instances[0].placement.position.y;
      const bom = asm.getBom('PARTS_ONLY');
      const views = await asm.captureInspectionViews({
        presets: ['iso', 'front'],
        width: 320,
        height: 200,
      });
      return {
        drivenCount: pat.drivenInstanceIds.length,
        nominalBefore,
        nominalAfter,
        totalPartCount: bom.totalPartCount,
        viewsCount: views.length,
        allPng: views.every((v) => v.dataUrl.startsWith('data:image/png;base64,')),
      };
    });

    expect(data.drivenCount).toBe(3);
    expect(data.nominalAfter).toBeCloseTo(data.nominalBefore, 6);
    expect(data.totalPartCount).toBe(4);
    expect(data.viewsCount).toBe(2);
    expect(data.allPng).toBe(true);

    // Open BOM modal via Ribbon
    await page.getByTestId('asm-btn-bom').click();
    await expect(page.getByTestId('assembly-bom-modal')).toBeVisible();
    await page.getByTestId('bom-mode-INDENTED').click();
    await page.getByTestId('bom-close-btn').click();
    expect(errors).toEqual([]);
  });

  test('3. STEP AP242 round-trip, S-key ShortcutPalette contexts & Escape close', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, { timeout: 30_000 });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));

    // S key opens PART shortcut palette
    await page.keyboard.press('s');
    await expect(page.getByTestId('shortcut-palette')).toBeVisible();
    await expect(page.getByTestId('shortcut-palette')).toHaveAttribute('data-context', 'PART');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('shortcut-palette')).not.toBeVisible();

    await page.getByRole('button', { name: /組合件|組裝件|Assembly/i }).click();
    const stepResult = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4C_Step');
      await asm.insertComponent({
        partSource: { kind: 'primitive', spec: { kind: 'box', width: 20, height: 10, depth: 15 } },
        name: 'Plate1',
        fixed: true,
        initialTransform: { position: { x: 15, y: 5, z: -10 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      });
      const stepText = await asm.exportStepAssembly('AP242');
      asm.createAssembly('Gate4C_Step_Reloaded');
      const imp = asm.importStepAssembly(stepText);
      return { hasAp242: stepText.includes('AP242'), imp };
    });

    expect(stepResult.hasAp242).toBe(true);
    expect(stepResult.imp.instanceCount).toBe(1);

    // S key opens ASSEMBLY shortcut palette
    await page.keyboard.press('s');
    await expect(page.getByTestId('shortcut-palette')).toBeVisible();
    await expect(page.getByTestId('shortcut-palette')).toHaveAttribute('data-context', 'ASSEMBLY');
    await page.keyboard.press('Escape');
    expect(errors).toEqual([]);
  });

  test('4. 150-instance (50 unique parts) live WebGL Assembly stress benchmark', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.fwcHeadless), undefined, { timeout: 30_000 });
    await page.evaluate(() => window.fwcHeadless!.whenReady(60_000));
    await page.getByRole('button', { name: /組合件|組裝件|Assembly/i }).click();

    const stress = await page.evaluate(async () => {
      const asm = window.fwcHeadless!.asm;
      asm.createAssembly('Gate4C_Stress150');
      const hashes: string[] = [];

      // Create 50 unique prototypes (first instance of each)
      for (let i = 0; i < 50; i++) {
        const res = await asm.insertComponent({
          partSource: {
            kind: 'primitive',
            spec:
              i % 2 === 0
                ? { kind: 'box', width: 10 + i, height: 8 + (i % 4), depth: 10 + (i % 5) }
                : { kind: 'cylinder', radius: 3 + i * 0.2, height: 12 + (i % 6) },
          },
          name: `U${i}_0`,
          fixed: i === 0,
          initialTransform: {
            position: { x: (i % 10) * 22, y: 0, z: Math.floor(i / 10) * 22 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
        });
        hashes.push(res.contentHash);
      }

      // Reuse each unique prototype twice more -> 50 * 3 = 150 instances
      for (let r = 1; r <= 2; r++) {
        for (let i = 0; i < 50; i++) {
          await asm.insertComponent({
            partSource: { kind: 'existing', contentHash: hashes[i] },
            name: `U${i}_${r}`,
            initialTransform: {
              position: { x: (i % 10) * 22, y: r * 20, z: Math.floor(i / 10) * 22 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
          });
        }
      }

      const snap = asm.getStateSnapshot();
      const bom = asm.getBom('PARTS_ONLY');
      const views = await asm.captureInspectionViews({ presets: ['iso'], width: 320, height: 200 });
      return {
        instanceCount: snap.instanceCount,
        prototypeCount: snap.prototypeCount,
        bomTotal: bom.totalPartCount,
        bomRows: bom.rows.length,
        hasPng: views[0]?.dataUrl.startsWith('data:image/png;base64,') ?? false,
      };
    });

    expect(stress.instanceCount).toBe(150);
    expect(stress.prototypeCount).toBe(50);
    expect(stress.bomTotal).toBe(150);
    expect(stress.bomRows).toBe(50);
    expect(stress.hasPng).toBe(true);
    expect(errors).toEqual([]);
  });
});
