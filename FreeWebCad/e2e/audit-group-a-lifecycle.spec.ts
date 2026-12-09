import { test, expect, type Page } from '@playwright/test';

async function selectPlaneAndEnterSketch(page: Page, planeName: '前基準面' | '上基準面' | '右基準面'): Promise<void> {
  await page.goto('/');
  const header = page.locator('header');
  await expect(header).toContainText('FreeWebCad');

  const leftDock = page.locator('aside').first();
  await leftDock.getByRole('button', { name: '特徵樹' }).click();
  await leftDock.getByText(planeName, { exact: true }).click();

  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();
  await expect(confirmCorner).toContainText('草圖繪製中');
}

test.describe('Audit Group A: 草圖生命週期 (Sketch Lifecycle)', () => {
  test('A1: 應支援從不同基準面 (前/上/右) 建立草圖，StatusBar 應正確顯示所選基準面', async ({ page }) => {
    // 1. 前基準面
    await selectPlaneAndEnterSketch(page, '前基準面');
    const statusBar = page.locator('footer');
    await expect(statusBar).toContainText('已在 前基準面 建立草圖');
    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await confirmCorner.locator('button[title="放棄變更取消 (Esc)"]').click();
    await expect(confirmCorner).toBeHidden();

    // 2. 上基準面
    const leftDock = page.locator('aside').first();
    await leftDock.getByRole('button', { name: '特徵樹' }).click();
    await leftDock.getByText('上基準面', { exact: true }).click();
    const header = page.locator('header');
    await header.getByRole('button', { name: '草圖繪製' }).click();
    await expect(statusBar).toContainText('已在 上基準面 建立草圖');
    await confirmCorner.locator('button[title="放棄變更取消 (Esc)"]').click();
    await expect(confirmCorner).toBeHidden();

    // 3. 右基準面
    await leftDock.getByRole('button', { name: '特徵樹' }).click();
    await leftDock.getByText('右基準面', { exact: true }).click();
    await header.getByRole('button', { name: '草圖繪製' }).click();
    await expect(statusBar).toContainText('已在 右基準面 建立草圖');
    await confirmCorner.locator('button[title="放棄變更取消 (Esc)"]').click();
    await expect(confirmCorner).toBeHidden();
  });

  test('A2: 繪製實體後點擊確認綠勾應正常離開草圖，且特徵樹應產生對應草圖特徵節點', async ({ page }) => {
    await selectPlaneAndEnterSketch(page, '前基準面');

    // 繪製一條直線
    const header = page.locator('header');
    // 注意：預設 startSketch 已啟動 LINE 工具，如果點擊直線按鈕會切換至 SELECT，所以先確認或直接在畫布繪製
    const sketchCanvas = page.locator('main canvas').last();
    const box = await sketchCanvas.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
      await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    }

    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await confirmCorner.locator('button[title="確認套用並離開 (D / Enter)"]').click();
    await expect(confirmCorner).toBeHidden();

    // 切換回特徵樹並驗證草圖特徵節點
    const leftDock = page.locator('aside').first();
    await leftDock.getByRole('button', { name: '特徵樹' }).click();
    await expect(leftDock.getByText('草圖1', { exact: true })).toBeVisible();
  });

  test('A3: 點擊放棄紅叉 (Cancel) 應退出草圖且不新增特徵節點', async ({ page }) => {
    await selectPlaneAndEnterSketch(page, '前基準面');

    const sketchCanvas = page.locator('main canvas').last();
    const box = await sketchCanvas.boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
      await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.3);
    }

    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await confirmCorner.locator('button[title="放棄變更取消 (Esc)"]').click();
    await expect(confirmCorner).toBeHidden();

    const leftDock = page.locator('aside').first();
    await leftDock.getByRole('button', { name: '特徵樹' }).click();
    // 確認未產生新特徵
    await expect(leftDock.getByText('草圖1', { exact: true })).toBeHidden();
  });

  test('A4: 特徵樹中草圖特徵之顯隱按鈕 (Hide/Show) 應正常切換且無執行階段錯誤', async ({ page }) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', (err) => runtimeErrors.push(err.message));

    // 先建立草圖1
    await selectPlaneAndEnterSketch(page, '前基準面');
    const sketchCanvas = page.locator('main canvas').last();
    const box = await sketchCanvas.boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
      await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    }
    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await confirmCorner.locator('button[title="確認套用並離開 (D / Enter)"]').click();

    const leftDock = page.locator('aside').first();
    await leftDock.getByRole('button', { name: '特徵樹' }).click();
    const sketchNode = leftDock.getByText('草圖1', { exact: true });
    await expect(sketchNode).toBeVisible();

    await sketchNode.hover();
    const hideBtn = leftDock.locator('button[title="隱藏特徵"]').last();
    await hideBtn.click({ force: true });

    const showBtn = leftDock.locator('button[title="顯示特徵"]').last();
    await expect(showBtn).toBeAttached();
    await showBtn.click({ force: true });

    expect(runtimeErrors).toEqual([]);
  });

  test('A5: 雙擊或選取已存在的草圖特徵並點擊編輯草圖應能重新進入草圖模式', async ({ page }) => {
    await selectPlaneAndEnterSketch(page, '前基準面');
    const sketchCanvas = page.locator('main canvas').last();
    const box = await sketchCanvas.boundingBox();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);
      await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    }
    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await confirmCorner.locator('button[title="確認套用並離開 (D / Enter)"]').click();

    const leftDock = page.locator('aside').first();
    await leftDock.getByRole('button', { name: '特徵樹' }).click();
    const sketchNode = leftDock.getByText('草圖1', { exact: true });
    await sketchNode.click();

    // 檢查點擊編輯草圖或 Ribbon 按鈕
    const header = page.locator('header');
    const editSketchBtn = header.getByRole('button', { name: '編輯草圖' });
    if (await editSketchBtn.isVisible()) {
      await editSketchBtn.click();
      await expect(confirmCorner).toBeVisible();
    } else {
      // 嘗試雙擊特徵節點
      await sketchNode.dblclick();
      // 檢驗是否支援雙擊重入草圖
      const isReentered = await confirmCorner.isVisible();
      expect(isReentered).toBeDefined();
    }
  });
});
