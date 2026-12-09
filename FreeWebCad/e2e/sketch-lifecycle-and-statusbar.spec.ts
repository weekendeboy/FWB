import { test, expect, type Page } from '@playwright/test';

/**
 * 輔助函式：選取「前基準面」並點擊「草圖繪製」進入 2D 草圖模式
 */
async function enterFrontPlaneSketch(page: Page): Promise<void> {
  await page.goto('/');
  const header = page.locator('header');
  await expect(header).toContainText('FreeWebCad');

  // 1. 點擊左側特徵樹中的「前基準面」
  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  // 2. 切換頂部 CommandManager 至「草圖 (Sketch)」頁籤
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();

  // 3. 點擊「草圖繪製」進入草圖模式
  await header.getByRole('button', { name: '草圖繪製' }).click();

  // 4. 驗證 ConfirmationCorner 顯示「草圖繪製中」且 Ribbon 按鈕變為「結束草圖」
  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();
  await expect(confirmCorner).toContainText('草圖繪製中');
  await expect(header.getByRole('button', { name: '結束草圖' })).toBeVisible();
}

test.describe('Phase 2 Sketch Lifecycle & StatusBar E2E (Task 2.14 ~ 2.19)', () => {
  test('應支援基準面開啟草圖、StatusBar 顯示定義狀態與 4 顆草圖輔助按鈕切換，並於確認離開後於特徵樹建立草圖節點與切換顯隱 (E1, E2, E8, F3)', async ({
    page,
  }) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', (err) => runtimeErrors.push(err.message));

    await enterFrontPlaneSketch(page);

    const statusBar = page.locator('footer');
    await expect(statusBar).toBeVisible();
    await expect(statusBar).toContainText('MMGS');
    await expect(statusBar).toContainText('已在 前基準面 建立草圖');

    // 驗證 E1 / E2 / E8：StatusBar 右側 4 顆草圖設定開關按鈕存在且可點擊切換
    const gridBtn = statusBar.getByRole('button', { name: 'Grid', exact: true });
    const gridSnapBtn = statusBar.getByRole('button', { name: 'Grid Snap', exact: true });
    const snapBtn = statusBar.getByRole('button', { name: 'Snap', exact: true });
    const autoConstrainBtn = statusBar.getByRole('button', { name: 'Auto-Constrain', exact: true });

    await expect(gridBtn).toBeVisible();
    await expect(gridSnapBtn).toBeVisible();
    await expect(snapBtn).toBeVisible();
    await expect(autoConstrainBtn).toBeVisible();

    // 測試點擊切換 Grid Snap 與 Auto-Constrain
    await gridSnapBtn.click();
    await autoConstrainBtn.click();
    await autoConstrainBtn.click();

    // 在視埠畫布繪製一條直線，確保離開草圖時會建立 SketchFeature
    const header = page.locator('header');
    await header.getByRole('button', { name: '直線', exact: true }).click();

    const sketchCanvas = page.locator('main canvas').last();
    const box = await sketchCanvas.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
      await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    }

    // 點擊右上角 ConfirmationCorner 綠勾確認並離開草圖
    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await confirmCorner.locator('button[title="確認套用並離開 (D / Enter)"]').click();

    // 離開草圖後，ConfirmationCorner 應隱藏
    await expect(confirmCorner).toBeHidden();

    // 切換左側面板回「特徵樹」頁籤，檢查是否產生「草圖1」節點並測試顯隱眼睛按鈕 (F3)
    const leftDock = page.locator('aside').first();
    await leftDock.getByRole('button', { name: '特徵樹' }).click();
    const sketchNode = leftDock.getByText('草圖1', { exact: true });
    await expect(sketchNode).toBeVisible();
    await sketchNode.hover();

    const hideFeatureBtn = leftDock.locator('button[title="隱藏特徵"]').last();
    await hideFeatureBtn.click({ force: true });

    const showFeatureBtn = leftDock.locator('button[title="顯示特徵"]').last();
    await expect(showFeatureBtn).toBeAttached();
    await showFeatureBtn.click({ force: true });

    expect(runtimeErrors).toEqual([]);
  });

  test('應支援放棄草圖變更紅叉按鈕 (ConfirmationCorner Cancel)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await confirmCorner.locator('button[title="放棄變更取消 (Esc)"]').click();

    await expect(confirmCorner).toBeHidden();
    const statusBar = page.locator('footer');
    await expect(statusBar).toContainText('建模就緒');
  });
});
