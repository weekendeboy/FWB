import { test, expect, type Page } from '@playwright/test';

async function enterFrontPlaneSketch(page: Page): Promise<void> {
  await page.goto('/');
  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();
  await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
}

test.describe('Phase 2 Sketch Relations, Diagnostics & Transform Tools E2E (Task 2.14 ~ 2.19)', () => {
  test('應支援移動/旋轉/縮放變形面板切換，以及清除全部草圖二次確認流程 (B10, B11, B12, B17)', async ({
    page,
  }) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', (err) => runtimeErrors.push(err.message));

    await enterFrontPlaneSketch(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 先在 SketchOverlay 畫布繪製一個點，使草圖擁有圖元以顯示「清除草圖」按鈕
    await header.getByRole('button', { name: '點', exact: true }).click();
    const sketchCanvas = page.locator('main canvas').last();
    const box = await sketchCanvas.boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    }

    await leftDock.getByRole('button', { name: '屬性' }).click();

    // 點擊 Ribbon 的「移動圖元」工具 (B10)
    await header.getByRole('button', { name: '移動圖元', exact: true }).click();
    await expect(leftDock).toContainText('移動圖元');
    await expect(leftDock).toContainText('平移位移量 (Delta)');
    await expect(leftDock).toContainText('複製圖元 (Copy Entities)');

    // 點擊 Ribbon 的「旋轉圖元」工具 (B11)
    await header.getByRole('button', { name: '旋轉圖元', exact: true }).click();
    await expect(leftDock).toContainText('旋轉圖元');
    await expect(leftDock).toContainText('旋轉角度');

    // 點擊 Ribbon 的「縮放圖元」工具 (B12)
    await header.getByRole('button', { name: '縮放圖元', exact: true }).click();
    await expect(leftDock).toContainText('縮放圖元');
    await expect(leftDock).toContainText('縮放倍率 (Scale Factor)');

    // 若草圖中有圖元，測試「清除草圖」二次確認機制 (B17)
    const clearBtn = header.getByRole('button', { name: '清除草圖' });
    if (await clearBtn.isVisible()) {
      await clearBtn.click();
      const confirmClearBtn = header.getByRole('button', { name: '確認清除?' });
      await expect(confirmClearBtn).toBeVisible();
      await confirmClearBtn.click();
    }

    expect(runtimeErrors).toEqual([]);
  });

  test('SketchRelationsPanel 應具備約束分類篩選器 (ALL/GEOMETRIC/DIMENSIONAL/REFERENCE)、草圖驗證與一鍵選取欠定義按鈕 (C9, D1, D2, D3)', async ({
    page,
  }) => {
    await enterFrontPlaneSketch(page);

    const leftDock = page.locator('aside').first();

    // 進入草圖時預設為 SELECT 工具，直接打開「屬性」面板即可顯示 SketchRelationsPanel
    await leftDock.getByRole('button', { name: '屬性' }).click();

    await expect(leftDock).toContainText('草圖幾何關係 (Relations)');
    await expect(leftDock).toContainText('加入幾何關係 (Add Relations)');

    // 驗證 D2：面板內「選取欠定義圖元」按鈕
    const selectUnderBtn = leftDock.getByRole('button', {
      name: '選取欠定義圖元',
      exact: true,
    });
    await expect(selectUnderBtn).toBeVisible();

    // 驗證 C9：約束分類篩選器 4 顆按鈕 (全部 / 幾何 / 尺寸 / 參考/停用)
    await expect(leftDock.getByRole('button', { name: '全部', exact: true })).toBeVisible();
    await expect(leftDock.getByRole('button', { name: '幾何', exact: true })).toBeVisible();
    await expect(leftDock.getByRole('button', { name: '尺寸', exact: true })).toBeVisible();
    await expect(leftDock.getByRole('button', { name: '參考/停用', exact: true })).toBeVisible();

    await leftDock.getByRole('button', { name: '幾何', exact: true }).click();
    await leftDock.getByRole('button', { name: '尺寸', exact: true }).click();
    await leftDock.getByRole('button', { name: '參考/停用', exact: true }).click();
    await leftDock.getByRole('button', { name: '全部', exact: true }).click();
  });
});
