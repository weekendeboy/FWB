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

test.describe('Audit Group C: 幾何編輯 (Geometry Editing Tools)', () => {
  test('C1: 剪裁圖元 (Trim)、延伸邊線 (Extend) 與分割圖元 (Split) 工具切換與面板提示', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const statusBar = page.locator('footer');

    // 啟動剪裁圖元
    const trimBtn = header.locator('button:has-text("剪裁圖元"), button:has-text("修剪圖元")').first();
    await trimBtn.click();
    await expect(statusBar).toContainText('剪裁圖元');

    // 下拉選單切換至延伸邊線
    const trimChevron = header.locator('button:has(svg.lucide-chevron-down)').last();
    if (await trimChevron.isVisible()) {
      await trimChevron.click();
      const extendBtn = page.getByRole('button', { name: '延伸邊線' });
      if (await extendBtn.isVisible()) {
        await extendBtn.click();
        await expect(statusBar).toContainText('延伸邊線');
      }
    }
  });

  test('C2: 草圖圓角 (Fillet) 與草圖倒角 (Chamfer) 參數面板設定與驗收', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 先繪製兩條相交線 (L 形狀)
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.6);
    await page.keyboard.press('Escape');

    // 啟動草圖圓角
    await header.getByRole('button', { name: '草圖圓角', exact: true }).click();
    await expect(leftDock).toContainText('草圖圓角 (Fillet)');
    await expect(leftDock).toContainText('圓角半徑');

    // 切換至倒角
    const chamferBtn = leftDock.getByRole('button', { name: '倒角 (Chamfer)' });
    if (await chamferBtn.isVisible()) {
      await chamferBtn.click();
      await expect(leftDock).toContainText('草圖倒角 (Chamfer)');
      await expect(leftDock).toContainText('倒角距離');
    }
  });

  test('C3: 鏡射圖元 (Mirror) 面板與參數切換 (複製開關、對稱中心線)', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '鏡射圖元', exact: true }).click();
    await expect(leftDock).toContainText('鏡射圖元 (Mirror)');
    await expect(leftDock).toContainText('要鏡射的圖元');
    await expect(leftDock).toContainText('對稱軸');
    await expect(leftDock).toContainText('複製 (Copy)');
  });

  test('C4: 草圖陣列 (Pattern) 面板 - 線性陣列 (1D/2D) 與環狀陣列切換', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '草圖陣列', exact: true }).click();
    await expect(leftDock).toContainText('草圖陣列 (Pattern)');
    await expect(leftDock).toContainText('線性陣列');
    await expect(leftDock).toContainText('方向與間距');

    // 切換至環狀陣列
    const circularPatternBtn = leftDock.getByRole('button', { name: '環狀陣列' });
    if (await circularPatternBtn.isVisible()) {
      await circularPatternBtn.click();
      await expect(leftDock).toContainText('中心點與分佈');
      await expect(leftDock).toContainText('數量 (Count)');
    }
  });

  test('C5: 等距圖元 (Offset) 面板 - 距離調整、雙向等距與封閉端點選項', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '等距圖元', exact: true }).click();
    await expect(leftDock).toContainText('等距圖元 (Offset)');
    await expect(leftDock).toContainText('等距距離');
    await expect(leftDock).toContainText('反轉方向');
    await expect(leftDock).toContainText('雙向等距');
  });

  test('C6: 移動/旋轉/縮放 (Transform) 面板切換與算式輸入', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 啟動移動圖元
    await header.getByRole('button', { name: '移動圖元', exact: true }).click();
    await expect(leftDock).toContainText('移動圖元');
    await expect(leftDock).toContainText('ΔX');

    // 切換為旋轉圖元
    const rotateBtn = leftDock.getByRole('button', { name: '旋轉', exact: true });
    if (await rotateBtn.isVisible()) {
      await rotateBtn.click();
      await expect(leftDock).toContainText('旋轉圖元');
      await expect(leftDock).toContainText('旋轉角度');
    }

    // 切換為縮放圖元
    const scaleBtn = leftDock.getByRole('button', { name: '縮放', exact: true });
    if (await scaleBtn.isVisible()) {
      await scaleBtn.click();
      await expect(leftDock).toContainText('縮放圖元');
      await expect(leftDock).toContainText('縮放倍率');
    }
  });

  test('C7: 草圖剪貼簿快捷鍵 (Ctrl+A 全選 -> Ctrl+C 複製 -> Ctrl+V 貼上 -> Ctrl+X 剪下)', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    const statusBar = page.locator('footer');

    // 繪製一條直線
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.45);
    await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.45);
    await page.keyboard.press('Escape');

    // 全選
    await page.keyboard.press('Control+a');
    await expect(statusBar).toContainText('已全選');

    // 複製
    await page.keyboard.press('Control+c');
    await expect(statusBar).toContainText('已複製');

    // 貼上
    await page.keyboard.press('Control+v');
    await expect(statusBar).toContainText('已貼上');

    // 剪下
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+x');
    await expect(statusBar).toContainText('已剪下');
  });

  test('C8: 合併端點 (Join Curves) 檢查', async ({ page }) => {
    await enterFrontPlaneSketch(page);
    const header = page.locator('header');
    const statusBar = page.locator('footer');

    // 點擊合併端點
    const joinBtn = header.getByRole('button', { name: '合併端點', exact: true });
    await joinBtn.click();
    // 因尚未選取 2 個端點，應顯示提示
    await expect(statusBar).toContainText('無法縫合端點');
  });
});
