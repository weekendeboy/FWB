import { test, expect, type Page } from '@playwright/test';

async function enterFrontPlaneSketch(page: Page): Promise<void> {
  const drawerToggle = page.getByTestId('tablet-drawer-toggle');
  const drawer = page.getByTestId('tablet-left-drawer');
  if (await drawerToggle.isVisible()) {
    const isHidden = (await drawer.getAttribute('aria-hidden')) === 'true';
    if (isHidden) {
      await drawerToggle.click();
    }
  }
  await expect(drawer).toHaveAttribute('aria-hidden', 'false');

  const frontPlaneNode = drawer
    .locator('[data-feature-id]')
    .getByText('前基準面', { exact: true })
    .first();
  await expect(frontPlaneNode).toBeVisible({ timeout: 5000 });
  await frontPlaneNode.click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖', exact: true }).click();
  await header.getByRole('button', { name: '草圖繪製', exact: true }).click();

  await expect(page.getByTestId('confirmation-corner-confirm')).toBeVisible({ timeout: 5000 });
}

async function clickKeypadSequence(page: Page, keys: string[]): Promise<void> {
  for (const key of keys) {
    await page.getByTestId(`keypad-key-${key}`).click();
  }
}

async function readGeometry(page: Page) {
  return page.evaluate(() => {
    const ents = window.__test_bridge__?.useSketchStore.getState().entities ?? {};
    const bot = ents['r-bot'] as { type: 'LINE'; start: { x: number; y: number }; end: { x: number; y: number } };
    const right = ents['r-right'] as { type: 'LINE'; start: { x: number; y: number }; end: { x: number; y: number } };
    const circ = ents['c-free'] as { type: 'CIRCLE'; center: { x: number; y: number }; radius: number };
    const dimW = window.__test_bridge__?.useSketchStore.getState().constraints['c-dim-w']?.value ?? 0;
    return {
      dimW,
      rectW: Math.hypot(bot.end.x - bot.start.x, bot.end.y - bot.start.y),
      rectH: Math.hypot(right.end.x - right.start.x, right.end.y - right.start.y),
      circleR: circ.radius,
      circleCX: circ.center.x,
      circleCY: circ.center.y,
    };
  });
}

test.describe('Dimension edit anchoring regression (tablet)', () => {
  test('editing the sole width dimension 42.07 -> 80 -> 50 via DimensionInputPopover does NOT scale rectangle height or unconstrained circle', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.locator('main canvas').first()).toBeVisible({ timeout: 15000 });
    await enterFrontPlaneSketch(page);

    // 建立 42.07 × 30.05 矩形 + 未約束圓 R8.41 (39.67, 25.96) + 唯一驅動寬度尺寸 42.07
    await page.evaluate(async () => {
      const sketch = window.__test_bridge__?.useSketchStore.getState();
      if (!sketch) throw new Error('useSketchStore unavailable');
      const W = 42.07;
      const H = 30.05;

      sketch.addEntities([
        { id: 'r-bot', type: 'LINE', isConstruction: false, start: { x: 0, y: 0 }, end: { x: W, y: 0 } },
        { id: 'r-right', type: 'LINE', isConstruction: false, start: { x: W, y: 0 }, end: { x: W, y: H } },
        { id: 'r-top', type: 'LINE', isConstruction: false, start: { x: W, y: H }, end: { x: 0, y: H } },
        { id: 'r-left', type: 'LINE', isConstruction: false, start: { x: 0, y: H }, end: { x: 0, y: 0 } },
        { id: 'c-free', type: 'CIRCLE', isConstruction: false, center: { x: 39.67, y: 25.96 }, radius: 8.41 },
      ]);
      sketch.addConstraints([
        { id: 'c-coinc-1', type: 'COINCIDENT', targets: [{ entityId: 'r-bot', subIndex: 1 }, { entityId: 'r-right', subIndex: 0 }], isDriving: true },
        { id: 'c-coinc-2', type: 'COINCIDENT', targets: [{ entityId: 'r-right', subIndex: 1 }, { entityId: 'r-top', subIndex: 0 }], isDriving: true },
        { id: 'c-coinc-3', type: 'COINCIDENT', targets: [{ entityId: 'r-top', subIndex: 1 }, { entityId: 'r-left', subIndex: 0 }], isDriving: true },
        { id: 'c-coinc-4', type: 'COINCIDENT', targets: [{ entityId: 'r-left', subIndex: 1 }, { entityId: 'r-bot', subIndex: 0 }], isDriving: true },
        { id: 'c-h-bot', type: 'HORIZONTAL', targets: [{ entityId: 'r-bot', subIndex: -1 }], isDriving: true },
        { id: 'c-h-top', type: 'HORIZONTAL', targets: [{ entityId: 'r-top', subIndex: -1 }], isDriving: true },
        { id: 'c-v-right', type: 'VERTICAL', targets: [{ entityId: 'r-right', subIndex: -1 }], isDriving: true },
        { id: 'c-v-left', type: 'VERTICAL', targets: [{ entityId: 'r-left', subIndex: -1 }], isDriving: true },
        { id: 'c-dim-w', type: 'DISTANCE', targets: [{ entityId: 'r-bot' }], value: W, isDriving: true },
      ]);
      await sketch.solveSketch();
    });

    // 1. 透過 DimensionInputPopover + CadNumericKeypad 將唯一寬度尺寸 42.07 改為 80
    await page.evaluate(() => {
      window.__test_bridge__?.useSketchStore.getState().openDimensionInput({
        constraintId: 'c-dim-w',
        initialValue: 42.07,
        unit: 'mm',
        screenPosition: { x: 220, y: 180 },
        isNew: false,
      });
    });

    const keypad = page.getByTestId('cad-numeric-keypad');
    await expect(keypad).toBeVisible();
    await clickKeypadSequence(page, ['8', '0', 'confirm']);
    await expect(keypad).toBeHidden();

    await expect.poll(() => readGeometry(page).then((g) => g.dimW)).toBeCloseTo(80, 1);
    await expect.poll(() => readGeometry(page).then((g) => g.rectW)).toBeCloseTo(80, 1);

    const g80 = await readGeometry(page);
    expect(g80.rectW).toBeCloseTo(80, 1);
    expect(g80.rectH).toBeCloseTo(30.05, 1);
    expect(g80.circleR).toBeCloseTo(8.41, 1);
    expect(g80.circleCX).toBeCloseTo(39.67, 1);
    expect(g80.circleCY).toBeCloseTo(25.96, 1);

    // 2. 再次開啟寬度尺寸，由 80 改為 50
    await page.evaluate(() => {
      window.__test_bridge__?.useSketchStore.getState().openDimensionInput({
        constraintId: 'c-dim-w',
        initialValue: 80,
        unit: 'mm',
        screenPosition: { x: 220, y: 180 },
        isNew: false,
      });
    });

    await expect(keypad).toBeVisible();
    await clickKeypadSequence(page, ['5', '0', 'confirm']);
    await expect(keypad).toBeHidden();

    await expect.poll(() => readGeometry(page).then((g) => g.dimW)).toBeCloseTo(50, 1);
    await expect.poll(() => readGeometry(page).then((g) => g.rectW)).toBeCloseTo(50, 1);

    const g50 = await readGeometry(page);
    expect(g50.rectW).toBeCloseTo(50, 1);
    expect(g50.rectH).toBeCloseTo(30.05, 1);
    expect(g50.circleR).toBeCloseTo(8.41, 1);
    expect(g50.circleCX).toBeCloseTo(39.67, 1);
    expect(g50.circleCY).toBeCloseTo(25.96, 1);
  });
});
