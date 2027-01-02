import { test, expect, type Page, type CDPSession } from '@playwright/test';

interface ScreenPoint {
  x: number;
  y: number;
}

async function getCameraSnapshot(page: Page) {
  return page.evaluate(() => {
    const ctrl = window.__test_bridge__?.viewportController;
    if (!ctrl) throw new Error('viewportController not ready');
    const pos = ctrl.activeCamera.position;
    const tgt = ctrl.target;
    return {
      pos: { x: pos.x, y: pos.y, z: pos.z },
      target: { x: tgt.x, y: tgt.y, z: tgt.z },
      dist: Math.hypot(pos.x - tgt.x, pos.y - tgt.y, pos.z - tgt.z),
    };
  });
}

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
  await expect(page.getByTestId('tablet-sketch-action-bar')).toBeVisible({ timeout: 5000 });
}

async function touchDragTwoFinger(
  cdp: CDPSession,
  p1Start: ScreenPoint,
  p2Start: ScreenPoint,
  p1End: ScreenPoint,
  p2End: ScreenPoint,
  steps = 8
): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: p1Start.x, y: p1Start.y, id: 1 },
      { x: p2Start.x, y: p2Start.y, id: 2 },
    ],
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        {
          x: p1Start.x + (p1End.x - p1Start.x) * t,
          y: p1Start.y + (p1End.y - p1Start.y) * t,
          id: 1,
        },
        {
          x: p2Start.x + (p2End.x - p2Start.x) * t,
          y: p2Start.y + (p2End.y - p2Start.y) * t,
          id: 2,
        },
      ],
    });
  }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
}

async function assertMinTouchSize(page: Page, selector: string): Promise<void> {
  const buttons = page.locator(`${selector} button`);
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const btn = buttons.nth(i);
    if (!(await btn.isVisible())) continue;
    const box = await btn.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
}

async function clickKeypadSequence(page: Page, keys: string[]): Promise<void> {
  for (const key of keys) {
    await page.getByTestId(`keypad-key-${key}`).click();
  }
}

test.describe('Tablet Adaptive UI - Phase 3 (2D Sketch Touch & Numeric Keypad)', () => {
  test('renders action bar, filters two-finger zoom/pan without stray lines, and drives formulas via CadNumericKeypad', async ({
    page,
    context,
  }) => {
    const viewport = page.viewportSize();
    if (!viewport) {
      throw new Error('Viewport size is required for tablet E2E tests');
    }

    await page.goto('/');
    await expect(page.locator('main canvas').first()).toBeVisible({ timeout: 15000 });

    // 1. 進入前基準面 2D 草圖，驗證浮動收尾條與觸控熱區 >= 44×44px
    await enterFrontPlaneSketch(page);
    await assertMinTouchSize(page, '[data-testid="tablet-sketch-action-bar"]');

    // 2. 驗證雙指穿透過濾：選取 LINE 工具後執行雙指縮放＋平移，不得產生垃圾線段且視角需有變化
    await page.evaluate(() => {
      window.__test_bridge__?.useSketchStore.getState().setActiveTool('LINE');
    });
    const beforeCam = await getCameraSnapshot(page);
    const cdp = await context.newCDPSession(page);
    const cx = viewport.width * 0.5;
    const cy = viewport.height * 0.52;

    await touchDragTwoFinger(
      cdp,
      { x: cx - 70, y: cy },
      { x: cx + 70, y: cy },
      { x: cx - 140, y: cy + 35 },
      { x: cx + 140, y: cy + 35 },
      8
    );
    await page.waitForTimeout(100);

    const afterGesture = await page.evaluate(() => ({
      entityCount: Object.keys(window.__test_bridge__?.useSketchStore.getState().entities ?? {}).length,
    }));
    const afterCam = await getCameraSnapshot(page);
    expect(afterGesture.entityCount).toBe(0);

    const camMoved =
      Math.abs(afterCam.dist - beforeCam.dist) > 1 ||
      Math.hypot(afterCam.target.x - beforeCam.target.x, afterCam.target.y - beforeCam.target.y) > 0.5;
    expect(camMoved).toBe(true);

    // 3. 建立矩形輪廓與原點固定，透過 DimensionInputPopover + CadNumericKeypad 輸入算式並確認 DOF = 0
    const dimIds = await page.evaluate(async () => {
      const sketch = window.__test_bridge__?.useSketchStore.getState();
      if (!sketch) throw new Error('useSketchStore unavailable');

      sketch.addEntities([
        { id: 'r-top', type: 'LINE', isConstruction: false, start: { x: 0, y: 40 }, end: { x: 60, y: 40 } },
        { id: 'r-right', type: 'LINE', isConstruction: false, start: { x: 60, y: 40 }, end: { x: 60, y: 0 } },
        { id: 'r-bottom', type: 'LINE', isConstruction: false, start: { x: 60, y: 0 }, end: { x: 0, y: 0 } },
        { id: 'r-left', type: 'LINE', isConstruction: false, start: { x: 0, y: 0 }, end: { x: 0, y: 40 } },
      ]);
      sketch.addConstraint({
        id: 'c-origin-fix',
        type: 'FIXED',
        targets: [{ entityId: 'r-bottom', subIndex: 1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-coinc-1',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r-top', subIndex: 1 },
          { entityId: 'r-right', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-coinc-2',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r-right', subIndex: 1 },
          { entityId: 'r-bottom', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-coinc-3',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r-bottom', subIndex: 1 },
          { entityId: 'r-left', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-coinc-4',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'r-left', subIndex: 1 },
          { entityId: 'r-top', subIndex: 0 },
        ],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-h-top',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'r-top', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-h-bot',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'r-bottom', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-v-left',
        type: 'VERTICAL',
        targets: [{ entityId: 'r-left', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-v-right',
        type: 'VERTICAL',
        targets: [{ entityId: 'r-right', subIndex: -1 }],
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-dim-w',
        type: 'DISTANCE',
        targets: [{ entityId: 'r-top', subIndex: -1 }],
        value: 60,
        isDriving: true,
      });
      sketch.addConstraint({
        id: 'c-dim-h',
        type: 'DISTANCE',
        targets: [{ entityId: 'r-right', subIndex: -1 }],
        value: 40,
        isDriving: true,
      });
      await sketch.solveSketch();
      return { widthId: 'c-dim-w', heightId: 'c-dim-h' };
    });

    // 開啟寬度尺寸修改彈窗 -> 自動喚出 CadNumericKeypad
    await page.evaluate(
      ({ id }) => {
        window.__test_bridge__?.useSketchStore.getState().openDimensionInput({
          constraintId: id,
          initialValue: 60,
          unit: 'mm',
          screenPosition: { x: 220, y: 180 },
          isNew: false,
        });
      },
      { id: dimIds.widthId }
    );

    const keypad = page.getByTestId('cad-numeric-keypad');
    await expect(keypad).toBeVisible();
    await assertMinTouchSize(page, '[data-testid="cad-numeric-keypad"]');

    // 確認小鍵盤未遮蔽視埠正中央
    const keypadBox = await keypad.boundingBox();
    expect(keypadBox).not.toBeNull();
    const coversCenter =
      cx >= keypadBox!.x &&
      cx <= keypadBox!.x + keypadBox!.width &&
      cy >= keypadBox!.y &&
      cy <= keypadBox!.y + keypadBox!.height;
    expect(coversCenter).toBe(false);

    // 驗證 DimensionInputPopover 輸入框為 inputmode="none"
    const dimInput = page.locator('input[inputmode="none"]').first();
    await expect(dimInput).toBeVisible();
    await expect(dimInput).toHaveAttribute('inputmode', 'none');

    // 以小鍵盤輸入 80 並確認
    await clickKeypadSequence(page, ['8', '0', 'confirm']);
    await expect(keypad).toBeHidden();
    await expect
      .poll(() =>
        page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().constraints['c-dim-w']?.value)
      )
      .toBeCloseTo(80, 1);

    // 開啟高度尺寸修改彈窗，以小鍵盤輸入算式 100/2 並確認
    await page.evaluate(
      ({ id }) => {
        window.__test_bridge__?.useSketchStore.getState().openDimensionInput({
          constraintId: id,
          initialValue: 40,
          unit: 'mm',
          screenPosition: { x: 220, y: 200 },
          isNew: false,
        });
      },
      { id: dimIds.heightId }
    );
    await expect(keypad).toBeVisible();
    await clickKeypadSequence(page, ['1', '0', '0', 'div', '2', 'confirm']);
    await expect(keypad).toBeHidden();

    await expect
      .poll(() =>
        page.evaluate(() => ({
          height: window.__test_bridge__?.useSketchStore.getState().constraints['c-dim-h']?.value ?? 0,
          dof: window.__test_bridge__?.useSketchStore.getState().dof ?? -1,
        }))
      )
      .toMatchObject({ height: 50, dof: 0 });

    // 4. 驗證切換系統鍵盤按鈕：關閉小鍵盤並切為 inputmode="text"
    await page.evaluate(
      ({ id }) => {
        window.__test_bridge__?.useSketchStore.getState().openDimensionInput({
          constraintId: id,
          initialValue: 80,
          unit: 'mm',
          screenPosition: { x: 220, y: 200 },
          isNew: false,
        });
      },
      { id: dimIds.widthId }
    );
    await expect(keypad).toBeVisible();
    await page.getByTestId('keypad-key-syskbd').click();
    await expect(keypad).toBeHidden();
    await expect(page.locator('input[inputmode="text"]').first()).toBeVisible();

    // 取消尺寸彈窗並結束草圖
    await page.getByRole('button', { name: '取消' }).first().click().catch(() => {});
    await page.evaluate(() => {
      window.__test_bridge__?.useSketchStore.getState().closeDimensionInput();
    });
    await page.getByTestId('confirmation-corner-confirm').click();
    await expect(page.getByTestId('tablet-sketch-action-bar')).toBeHidden({ timeout: 5000 });

    // 5. 開啟「伸長填料」面板，點擊深度輸入框開啟 CadNumericKeypad 並輸入 25
    const extrudeBtn = page.locator('header').getByRole('button', { name: '伸長填料', exact: true });
    await expect(extrudeBtn).toBeVisible();
    await extrudeBtn.click();

    const padDepthInput = page.getByTestId('pad-depth-input');
    await expect(padDepthInput).toBeVisible({ timeout: 5000 });
    await expect(padDepthInput).toHaveAttribute('inputmode', 'none');
    await padDepthInput.click();

    await expect(keypad).toBeVisible();
    await clickKeypadSequence(page, ['2', '5', 'confirm']);
    await expect(keypad).toBeHidden();
    await expect(padDepthInput).toHaveValue('25');
  });
});
