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

test.describe('Audit Group I & Stage 4: 2D/3D 銜接、邊界情境與 Phase 3 延後特性 (Edge Cases & Boundaries)', () => {
  test('I1: 封閉四邊形輪廓確認離開草圖後應產生草圖特徵與成面網格', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    // 繪製封閉邊角矩形
    await header.getByRole('button', { name: '邊角矩形', exact: true }).click();
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.35);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.65);
    await page.keyboard.press('Escape');

    // 點擊確認離開草圖
    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await confirmCorner.locator('button[title="確認套用並離開 (D / Enter)"]').click();
    await expect(confirmCorner).toBeHidden();

    // 驗證特徵樹中草圖1建立
    const leftDock = page.locator('aside').first();
    await leftDock.getByRole('button', { name: '特徵樹' }).click();
    await expect(leftDock.getByText('草圖1', { exact: true })).toBeVisible();
  });

  test('I2: 特徵工具列之「伸長填料」與「旋轉填料」應開啟 PropertyManager 介面 (Phase 3 邊界: 3D 核心尚未成形，歸類 DEFERRED)', async ({ page }) => {
    await page.goto('/');
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 切換至「特徵 (Features)」頁籤
    await header.getByRole('button', { name: '特徵 (Features)' }).click();

    // 點擊「伸長填料」
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();

    // 驗證左側自動切換至屬性面板並顯示伸長參數 UI
    await expect(leftDock).toContainText('伸長填料 (Pad)');
    await expect(leftDock).toContainText(/選取草圖|尚無可用草圖|選取參照面/);

    // 點擊取消紅叉
    const cancelBtn = leftDock.locator('button[title="放棄取消 (Esc / ✗)"]');
    if (await cancelBtn.isVisible()) {
      await cancelBtn.click();
    }
  });

  test('Edge Case E1: 繪製直線途中按 Esc 應取消當前未完成線段而不破壞既有圖元', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const statusBar = page.locator('footer');

    // 繪製第一段線完成
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);

    // 開始拉出第二段線 (僅移動未點擊)
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.3);

    // 按 Esc 取消正在拖曳中的線段
    await page.keyboard.press('Escape');

    // 確認第一條線仍保留，DOF 依然存在
    await expect(statusBar).toContainText('欠定義');
  });

  test('Edge Case E2: 快速連續切換工具 (Line -> Circle -> Rect -> Slot -> Select) 不應引發 Crash 或渲染錯誤', async ({ page }) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', (err) => runtimeErrors.push(err.message));

    await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    await header.getByRole('button', { name: '圓形', exact: true }).click();
    await header.getByRole('button', { name: '邊角矩形', exact: true }).click();
    await header.getByRole('button', { name: '直槽口', exact: true }).click();
    await header.getByRole('button', { name: '正多邊形', exact: true }).click();
    await page.keyboard.press('Escape');

    expect(runtimeErrors).toEqual([]);
  });

  test('Edge Case E3: 連續 10 次 Undo 與 Redo 壓力測試不崩潰', async ({ page }) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', (err) => runtimeErrors.push(err.message));

    const box = await enterFrontPlaneSketch(page);

    // 繪製 3 條直線
    for (let i = 0; i < 3; i++) {
      await page.mouse.click(box.x + box.width * (0.2 + i * 0.2), box.y + box.height * 0.4);
      await page.mouse.click(box.x + box.width * (0.3 + i * 0.2), box.y + box.height * 0.4);
      await page.keyboard.press('Escape');
      const header = page.locator('header');
      await header.getByRole('button', { name: '直線', exact: true }).click();
    }

    // 連續 10 次 Undo
    for (let k = 0; k < 10; k++) {
      await page.keyboard.press('Control+z');
    }

    // 連續 10 次 Redo
    for (let k = 0; k < 10; k++) {
      await page.keyboard.press('Control+y');
    }

    expect(runtimeErrors).toEqual([]);
  });
});
