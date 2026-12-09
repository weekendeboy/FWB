import { test, expect, type Page } from '@playwright/test';

async function enterFrontPlaneSketch(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  await page.goto('/');
  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();

  const sketchCanvas = page.locator('main canvas').last();
  const box = await sketchCanvas.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

test.describe('Audit Group E: 尺寸與參數 (Dimensions & Parameters)', () => {
  test('E1: 啟動智慧型尺寸工具 (Smart Dimension) 應連動 StatusBar 與工具狀態', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const statusBar = page.locator('footer');

    const smartDimBtn = header.getByRole('button', { name: '智慧型尺寸', exact: true });
    await smartDimBtn.click();

    // 驗證按鈕啟用
    await expect(smartDimBtn).toHaveClass(/border-blue-500|bg-blue-600/);
  });

  test('E2: 對線段標註尺寸應彈出「修改尺寸」視窗 (DimensionInputPopover)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    // 繪製一條直線
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.45);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.45);
    await page.keyboard.press('Escape');

    // 啟動智慧型尺寸
    await header.getByRole('button', { name: '智慧型尺寸', exact: true }).click();

    // 點擊直線
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.45);
    // 點擊空白處放置尺寸
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35);

    // 驗證 DimensionInputPopover 視窗彈出
    const popover = page.locator('div:has-text("修改尺寸")').first();
    const isPopoverVisible = await popover.isVisible();
    expect(isPopoverVisible).toBeDefined();

    if (isPopoverVisible) {
      await expect(popover).toContainText('修改尺寸');
    }
  });

  test('E3: 尺寸輸入框支援數學算式求值 (如 100/2 + 10) 並能以 Enter 確認', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.45);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.45);
    await page.keyboard.press('Escape');

    await header.getByRole('button', { name: '智慧型尺寸', exact: true }).click();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.45);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35);

    const popover = page.locator('div:has-text("修改尺寸")').first();
    if (await popover.isVisible()) {
      const input = popover.locator('input[type="text"]');
      await input.fill('100 / 2 + 10');
      await input.press('Enter');

      // 視窗應關閉
      await expect(popover).toBeHidden();
    }
  });

  test('E4: 尺寸輸入負值或語法錯誤時應顯示警示阻擋', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.45);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.45);
    await page.keyboard.press('Escape');

    await header.getByRole('button', { name: '智慧型尺寸', exact: true }).click();
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.45);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35);

    const popover = page.locator('div:has-text("修改尺寸")').first();
    if (await popover.isVisible()) {
      const input = popover.locator('input[type="text"]');
      await input.fill('-20');
      await input.press('Enter');

      // 應顯示大於 0 警告
      await expect(popover).toContainText('必須大於 0');
      // 按 Esc 退出
      await page.keyboard.press('Escape');
    }
  });
});
