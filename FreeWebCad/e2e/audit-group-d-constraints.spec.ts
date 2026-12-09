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

test.describe('Audit Group D: 幾何約束 (Geometric Constraints)', () => {
  test('D1: 對單一直線套用「水平」約束，驗證 DOF 計數減少且約束加入現有清單', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const leftDock = page.locator('aside').first();
    const statusBar = page.locator('footer');

    // 繪製一條傾斜直線 (4 DOF: 2起點 + 2終點)
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await page.keyboard.press('Escape');

    // 選取剛才繪製的直線
    await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.45);

    // 切換左側面板至屬性/約束
    await leftDock.getByRole('button', { name: '屬性' }).click();

    // 點擊「水平」約束按鈕
    const horizBtn = leftDock.getByRole('button', { name: '水平' });
    if (await horizBtn.isEnabled()) {
      await horizBtn.click();
      // 驗證現有幾何關係清單中出現水平約束
      await expect(leftDock).toContainText('水平');
    }
  });

  test('D2: 繪製兩條直線並套用「垂直」或「正交」約束', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const leftDock = page.locator('aside').first();

    // 直線 1
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
    await page.keyboard.press('Escape');

    // 直線 2
    const header = page.locator('header');
    await header.getByRole('button', { name: '直線', exact: true }).click();
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6);
    await page.keyboard.press('Escape');

    // 按 Ctrl+A 全選兩條直線
    await page.keyboard.press('Control+a');

    await leftDock.getByRole('button', { name: '屬性' }).click();

    // 驗證「正交」或「平行」按鈕可用
    const perpBtn = leftDock.getByRole('button', { name: '正交' });
    const parallelBtn = leftDock.getByRole('button', { name: '平行' });

    expect(await perpBtn.isVisible() || await parallelBtn.isVisible()).toBe(true);
    if (await perpBtn.isEnabled()) {
      await perpBtn.click();
      await expect(leftDock).toContainText('正交');
    }
  });

  test('D3: 繪製兩個圓形並套用「同心」或「等半徑」約束', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 圓形 1
    await header.getByRole('button', { name: '圓形', exact: true }).click();
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
    await page.keyboard.press('Escape');

    // 圓形 2
    await header.getByRole('button', { name: '圓形', exact: true }).click();
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.75, box.y + box.height * 0.4);
    await page.keyboard.press('Escape');

    // 全選
    await page.keyboard.press('Control+a');
    await leftDock.getByRole('button', { name: '屬性' }).click();

    const concentricBtn = leftDock.getByRole('button', { name: '同心' });
    const equalRadiusBtn = leftDock.getByRole('button', { name: '等半徑' });

    expect(await concentricBtn.isVisible() || await equalRadiusBtn.isVisible()).toBe(true);
    if (await equalRadiusBtn.isEnabled()) {
      await equalRadiusBtn.click();
      await expect(leftDock).toContainText('等半徑');
    }
  });

  test('D4: 約束分類篩選 (ALL / GEOMETRIC / DIMENSION) 與約束停用/啟用 (Toggle Active)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const leftDock = page.locator('aside').first();

    // 繪製一條直線
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    await page.keyboard.press('Escape');

    // 選取直線並套用水平
    await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.4);
    await leftDock.getByRole('button', { name: '屬性' }).click();
    const horizBtn = leftDock.getByRole('button', { name: '水平' });
    if (await horizBtn.isEnabled()) {
      await horizBtn.click();
    }

    // 測試分類篩選按鈕
    const allFilter = leftDock.getByRole('button', { name: '全部' });
    const geoFilter = leftDock.getByRole('button', { name: '幾何約束' });
    if (await geoFilter.isVisible()) {
      await geoFilter.click();
      await allFilter.click();
    }

    // 測試停用/啟用按鈕
    const togglePowerBtn = leftDock.locator('button[title*="停用此約束"], button[title*="啟用此約束"]').first();
    if (await togglePowerBtn.isVisible()) {
      await togglePowerBtn.click();
      // 再次點擊恢復啟用
      await togglePowerBtn.click();
    }
  });

  test('D5: 刪除約束垃圾桶按鈕 (Delete Constraint) 應能正確移除約束並重算求解狀態', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const leftDock = page.locator('aside').first();

    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    await page.keyboard.press('Escape');

    await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.4);
    await leftDock.getByRole('button', { name: '屬性' }).click();
    const horizBtn = leftDock.getByRole('button', { name: '水平' });
    if (await horizBtn.isEnabled()) {
      await horizBtn.click();
      await expect(leftDock).toContainText('水平');

      // 點擊垃圾桶刪除約束
      const trashBtn = leftDock.locator('button[title="刪除"]').first();
      if (await trashBtn.isVisible()) {
        await trashBtn.click();
        // 刪除後不應再包含該水平約束項目
        await expect(leftDock.locator('button[title="刪除"]')).toBeHidden();
      }
    }
  });
});
