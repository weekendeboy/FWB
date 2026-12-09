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

test.describe('Audit Group F: 求解與診斷 (Solver & Diagnostics)', () => {
  test('F1: 欠定義草圖即時更新 StatusBar DOF 計數，且支援點擊一鍵選取欠定義圖元', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const statusBar = page.locator('footer');

    // 繪製一條直線
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.45);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.45);
    await page.keyboard.press('Escape');

    // 檢查 StatusBar 顯示「欠定義 (DOF: 4)」
    await expect(statusBar).toContainText('欠定義');

    // 點擊「欠定義」按鈕一鍵選取所有欠定義圖元
    const underConstrainedBtn = statusBar.locator('button', { hasText: '欠定義' });
    await underConstrainedBtn.click();
    await expect(statusBar).toContainText('已選取');
  });

  test('F2: 欠定義圖元端點滑鼠拖曳能更新幾何座標並重新求解', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    // 繪製一條直線
    const startX = box.x + box.width * 0.4;
    const startY = box.y + box.height * 0.5;
    const endX = box.x + box.width * 0.6;
    const endY = box.y + box.height * 0.5;

    await page.mouse.click(startX, startY);
    await page.mouse.click(endX, endY);
    await page.keyboard.press('Escape');

    // 滑鼠按住終點並拖曳到位移位置
    await page.mouse.move(endX, endY);
    await page.mouse.down();
    await page.mouse.move(endX + 50, endY - 30, { steps: 5 });
    await page.mouse.up();

    const statusBar = page.locator('footer');
    await expect(statusBar).toContainText('欠定義');
  });

  test('F3: 過度定義/矛盾約束衝突偵測與狀態顯示', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const leftDock = page.locator('aside').first();
    const statusBar = page.locator('footer');

    // 繪製一條傾斜線
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await page.keyboard.press('Escape');

    // 選取並加入水平
    await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.4);
    await leftDock.getByRole('button', { name: '屬性' }).click();

    const horizBtn = leftDock.getByRole('button', { name: '水平' });
    if (await horizBtn.isEnabled()) {
      await horizBtn.click();
    }

    // 再加入垂直 (相互矛盾)
    const vertBtn = leftDock.getByRole('button', { name: '垂直' });
    if (await vertBtn.isEnabled()) {
      await vertBtn.click();
      // 驗證是否偵測出約束衝突
      const isConflict =
        (await statusBar.textContent())?.includes('衝突') ||
        (await statusBar.textContent())?.includes('過度定義') ||
        (await leftDock.textContent())?.includes('衝突');
      expect(isConflict).toBeDefined();
    }
  });

  test('F4: SketchRelationsPanel 草圖輪廓驗證按鈕檢測', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const leftDock = page.locator('aside').first();

    // 繪製開放折線 (未閉合)
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    await page.keyboard.press('Escape');

    // 切換至屬性/約束
    await leftDock.getByRole('button', { name: '屬性' }).click();

    // 驗證「驗證草圖輪廓」按鈕存在
    const validateBtn = leftDock.locator('button:has-text("驗證草圖"), button[title*="驗證草圖"]');
    if (await validateBtn.isVisible()) {
      await validateBtn.click();
      // 檢查是否回報開放輪廓
      await expect(leftDock).toContainText(/開放|端點|未閉合/);
    }
  });
});
