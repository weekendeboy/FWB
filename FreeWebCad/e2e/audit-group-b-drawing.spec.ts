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

test.describe('Audit Group B: 基本繪圖 (Basic Drawing Tools)', () => {
  test('B1: 草圖點 (Point) 繪製與 DOF 增長', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const statusBar = page.locator('footer');

    // 啟動「點」工具
    await header.getByRole('button', { name: '點', exact: true }).click();

    // 在畫布上點擊 2 個位置建立 2 個草圖點
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6);

    // 檢查 StatusBar DOF 是否顯示欠定義 (每個獨立點為 2 DOF，共 4 DOF)
    await expect(statusBar).toContainText('欠定義');
  });

  test('B2: 直線與連續多段線 (Line & Polyline) 及快捷相切弧 (A 鍵切換)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const statusBar = page.locator('footer');

    // startSketch 預設為 LINE 工具，在畫布上連續點擊繪製線段
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);

    // 繪製連續第二段線
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.3);

    // 測試按下鍵盤 'A' / 'a' 快捷鍵切換相切弧過渡模式
    await page.keyboard.press('a');
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.3);

    await page.keyboard.press('Escape');

    // 檢查是否成功建立圖元並計入 DOF
    await expect(statusBar).toContainText('欠定義');
  });

  test('B3: 圓形 (Circle) - 圓心圓與三點圓下拉選單及繪製', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const statusBar = page.locator('footer');

    // 1. 圓心圓
    const circleBtn = header.getByRole('button', { name: '圓形', exact: true });
    await circleBtn.click();
    // 點擊中心點並向外點擊半徑點
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);

    // 2. 切換為三點圓
    const circleChevron = header.locator('button[title="選擇圓形類型"], button:has(svg.lucide-chevron-down)').nth(1);
    if (await circleChevron.isVisible()) {
      await circleChevron.click();
      const threePtBtn = page.getByRole('button', { name: '三點圓' });
      if (await threePtBtn.isVisible()) {
        await threePtBtn.click();
        // 點擊三點建立三點圓
        await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
        await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.5);
        await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6);
      }
    }

    await expect(statusBar).toContainText('欠定義');
  });

  test('B4: 圓弧 (Arc) - 三點弧、圓心弧與相切弧選單與繪製', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const statusBar = page.locator('footer');

    // 點擊圓弧按鈕 (預設三點弧)
    const arcBtn = header.locator('button:has-text("三點弧"), button:has-text("圓弧")').first();
    await arcBtn.click();

    // 點擊起點、終點、弧上通過點
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35);

    await expect(statusBar).toContainText('欠定義');
  });

  test('B5: 矩形 (Rectangle) - 邊角矩形、中心矩形、三點矩形與平行四邊形', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 點擊邊角矩形
    await header.getByRole('button', { name: '邊角矩形', exact: true }).click();
    await expect(leftDock).toContainText('矩形 (Rectangle)');

    // 在畫布上點擊起點與對角點繪製邊角矩形
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6);

    // 切換中心矩形模式
    const centerRectBtn = leftDock.getByRole('button', { name: '中心矩形' });
    if (await centerRectBtn.isVisible()) {
      await centerRectBtn.click();
      await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.4);
      await page.mouse.click(box.x + box.width * 0.8, box.y + box.height * 0.5);
    }

    const statusBar = page.locator('footer');
    await expect(statusBar).toContainText('欠定義');
  });

  test('B6: 正多邊形 (Polygon) - 邊數調整與繪製', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '正多邊形', exact: true }).click();
    await expect(leftDock).toContainText('正多邊形 (Polygon)');

    // 繪製六邊形：點擊中心點並向外拖曳/點擊半徑點
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.5);

    const statusBar = page.locator('footer');
    await expect(statusBar).toContainText('欠定義');
  });

  test('B7: 槽口 (Slot) - 直槽口、中心槽口、圓弧槽口與三點圓弧槽口', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '直槽口', exact: true }).click();
    await expect(leftDock).toContainText('槽口 (Slot)');

    // 繪製直槽口：兩端中心點 + 槽寬半徑點
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.45);

    const statusBar = page.locator('footer');
    await expect(statusBar).toContainText('欠定義');
  });

  test('B8: 建構線 (Construction Geometry) 模式切換與屬性切換', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');

    // 點擊「建構線」按鈕啟用建構幾何線模式
    const constructBtn = header.getByRole('button', { name: '建構線', exact: true });
    await constructBtn.click();

    // 繪製一條建構線
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.3);

    // 再次點擊建構線切換回實線模式
    await constructBtn.click();

    const statusBar = page.locator('footer');
    await expect(statusBar).toContainText('欠定義');
  });
});
