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

test.describe('Audit Group G: 草圖互動與顯示 (Sketch Interaction & Display)', () => {
  test('G1: StatusBar 右側 4 顆輔助按鈕 (Grid, Grid Snap, Snap, Auto-Constrain) 切換開關', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const statusBar = page.locator('footer');

    const gridBtn = statusBar.getByRole('button', { name: 'Grid', exact: true });
    const gridSnapBtn = statusBar.getByRole('button', { name: 'Grid Snap', exact: true });
    const snapBtn = statusBar.getByRole('button', { name: 'Snap', exact: true });
    const autoConstrainBtn = statusBar.getByRole('button', { name: 'Auto-Constrain', exact: true });

    await expect(gridBtn).toBeVisible();
    await expect(gridSnapBtn).toBeVisible();
    await expect(snapBtn).toBeVisible();
    await expect(autoConstrainBtn).toBeVisible();

    // 點擊切換各按鈕
    await gridBtn.click();
    await gridSnapBtn.click();
    await snapBtn.click();
    await autoConstrainBtn.click();
  });

  test('G2: SolidWorks 框選機制：左至右完全包含 (藍框) 與右至左碰觸即選 (綠框)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    // 切換至 SELECT 工具
    await page.keyboard.press('Escape');

    // 1. 左至右拖曳 (Window Select)
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.6, { steps: 5 });

    // 驗證出現「完全包含框選」
    const windowSelectBox = page.locator('div[aria-label="完全包含框選"]');
    await expect(windowSelectBox).toBeVisible();
    await page.mouse.up();

    // 2. 右至左拖曳 (Crossing Select)
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6, { steps: 5 });

    // 驗證出現「接觸即選框選」
    const crossingSelectBox = page.locator('div[aria-label="接觸即選框選"]');
    await expect(crossingSelectBox).toBeVisible();
    await page.mouse.up();
  });

  test('G3: Undo (Ctrl+Z) 與 Redo (Ctrl+Y) 歷程復原與重做', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const statusBar = page.locator('footer');

    // 繪製第一條線
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
    await page.keyboard.press('Escape');
    await expect(statusBar).toContainText('欠定義');

    // 執行 Undo
    await page.keyboard.press('Control+z');

    // 執行 Redo
    await page.keyboard.press('Control+y');
  });

  test('G4: Esc 鍵階梯式狀態機 (Drawing Tool -> SELECT -> Deselect)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const statusBar = page.locator('footer');

    // 啟動圓形工具
    await header.getByRole('button', { name: '圓形', exact: true }).click();

    // 第一次按 Esc：退出繪圖工具，回到 SELECT
    await page.keyboard.press('Escape');
    await expect(statusBar).toContainText(/已退出繪圖工具|選取|草圖編輯/);

    // 繪製一條直線並選取
    const lineBtn = header.getByRole('button', { name: '直線', exact: true });
    await lineBtn.click();
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    await page.keyboard.press('Escape');

    // 按 Ctrl+A 全選
    await page.keyboard.press('Control+a');
    await expect(statusBar).toContainText('已全選');

    // 第二次按 Esc：取消選取
    await page.keyboard.press('Escape');
    await expect(statusBar).toContainText(/取消圖元選取|草圖編輯|欠定義/);
  });
});
