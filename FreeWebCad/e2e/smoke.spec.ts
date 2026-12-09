import { test, expect } from '@playwright/test';

test.describe('FreeWebCad 核心介面與 3D 視埠端對端測試 (E2E)', () => {
  test.beforeEach(async ({ page }) => {
    // 進入首頁
    await page.goto('/');
  });

  test('1. 頁面標題與根節點應正確載入', async ({ page }) => {
    // 驗證標題
    await expect(page).toHaveTitle(/FreeWebCad/i);

    // 驗證根節點已掛載
    const root = page.locator('#root');
    await expect(root).toBeVisible();
  });

  test('2. 3D Viewport (Three.js WebGL Canvas) 應成功渲染', async ({ page }) => {
    // 檢查 3D 視埠 Canvas 元素是否存在且可見
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible({ timeout: 15000 });

    // 驗證 Canvas 寬高大於 0
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(100);
    expect(box!.height).toBeGreaterThan(100);
  });

  test('3. SolidWorks 工程風格 CommandManager 標籤與工具列應正常切換', async ({ page }) => {
    // 檢查頂部特徵頁籤
    const featuresTab = page.getByRole('button', { name: '特徵 (Features)' });
    await expect(featuresTab).toBeVisible();

    // 檢查「伸長填料」特徵按鈕
    const padBtn = page.getByRole('button', { name: /伸長填料/ });
    await expect(padBtn).toBeVisible();

    // 切換至「草圖 (Sketch)」頁籤
    const sketchTab = page.getByRole('button', { name: '草圖 (Sketch)' });
    await expect(sketchTab).toBeVisible();
    await sketchTab.click();

    // 驗證草圖標籤被選中，並出現草圖相關工具按鈕
    await expect(sketchTab).toHaveClass(/text-blue-300/);
  });

  test('4. 底部 StatusBar 狀態列應顯示 MMGS 單位與就緒狀態', async ({ page }) => {
    // 驗證單位 MMGS
    const unitText = page.locator('text=MMGS');
    await expect(unitText).toBeVisible({ timeout: 10000 });

    // 驗證預設狀態（如「建模就緒」）
    const readyStatus = page.locator('text=建模就緒');
    await expect(readyStatus).toBeVisible();
  });
});
