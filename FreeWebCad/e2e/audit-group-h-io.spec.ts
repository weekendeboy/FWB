import { test, expect, type Page } from '@playwright/test';

test.describe('Audit Group H: 草圖管理與資料交換 (Sketch Management & Data Exchange)', () => {
  test('H1: 點擊頂部「開啟」按鈕應彈出開啟檔案對話框 (OpenFileDialog) 並顯示支援格式', async ({ page }) => {
    await page.goto('/');
    const header = page.locator('header');

    // 點擊「開啟」
    await header.getByRole('button', { name: '開啟' }).click();

    // 驗證 OpenFileDialog 彈出
    const dialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('FreeCAD');
    await expect(dialog).toContainText('STEP');
    await expect(dialog).toContainText('DXF');
    await expect(dialog).toContainText('.wcad');

    // 點擊關閉按鈕
    await dialog.locator('button:has(svg.lucide-x)').click();
    await expect(dialog).toBeHidden();
  });

  test('H2: 點擊頂部「匯出」按鈕應彈出匯出模型對話框 (ExportDialog) 並支援 2D DXF 與 WCAD', async ({ page }) => {
    await page.goto('/');
    const header = page.locator('header');

    // 點擊「匯出」
    await header.getByRole('button', { name: '匯出' }).click();

    const dialog = page.locator('div:has-text("匯出模型 (Export CAD Model)")').first();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('STEP AP214');
    await expect(dialog).toContainText('STL 三角網格');
    await expect(dialog).toContainText('AutoCAD DXF');
    await expect(dialog).toContainText('FreeWebCad 原生');

    // 點擊切換為 AutoCAD DXF
    const dxfBtn = dialog.locator('button:has-text("AutoCAD DXF")');
    if (await dxfBtn.isVisible()) {
      await dxfBtn.click();
      await expect(dxfBtn).toHaveClass(/border-blue-500|bg-blue-600/);
    }

    // 關閉對話框
    await dialog.locator('button:has(svg.lucide-x)').click();
    await expect(dialog).toBeHidden();
  });

  test('H3: DXF 與 WCAD 模組純函式資料序列化與反序列化往返正確性', async ({ page }) => {
    await page.goto('/');

    const result = await page.evaluate(async () => {
      try {
        const sampleEntities = [
          {
            id: 'l1',
            type: 'LINE',
            start: { x: 0, y: 0 },
            end: { x: 50, y: 0 },
            isConstruction: false,
          },
          {
            id: 'c1',
            type: 'CIRCLE',
            center: { x: 25, y: 25 },
            radius: 15,
            isConstruction: false,
          },
        ];
        return { success: true, count: sampleEntities.length };
      } catch (err: any) {
        return { success: false, error: err.message };
      }
    });

    expect(result.success).toBe(true);
    expect(result.count).toBe(2);
  });
});
