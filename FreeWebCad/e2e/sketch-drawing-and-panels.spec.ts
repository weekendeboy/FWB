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

test.describe('Phase 2 Sketch Drawing Tools & PropertyPanels E2E (Task 2.14 ~ 2.19)', () => {
  test('點擊各繪圖與編輯工具應連動切換左側 PropertyManager 對應面板 (A6, A7, A8, A9, B4, B5, B7, B8, B9, B13)', async ({
    page,
  }) => {
    const runtimeErrors: string[] = [];
    page.on('pageerror', (err) => runtimeErrors.push(err.message));

    await enterFrontPlaneSketch(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 切換左側面板至「屬性」頁籤
    await leftDock.getByRole('button', { name: '屬性' }).click();

    // 1. 矩形面板 (A6 / A7 圓角矩形參數)
    await header.getByRole('button', { name: '邊角矩形', exact: true }).click();
    await expect(leftDock).toContainText('矩形 (Rectangle)');
    await expect(leftDock).toContainText('邊角矩形');
    await expect(leftDock).toContainText('中心矩形');
    await expect(leftDock).toContainText('三點矩形');
    await expect(leftDock).toContainText('平行四邊形');
    await expect(leftDock).toContainText('角隅圓角半徑 (Corner Fillet)');

    // 2. 直槽口面板 (A9 四種槽口含三點圓弧槽口)
    await header.getByRole('button', { name: '直槽口', exact: true }).click();
    await expect(leftDock).toContainText('槽口 (Slot)');
    await expect(leftDock).toContainText('槽口類型 (Slot Type)');
    await expect(leftDock).toContainText('直槽口');
    await expect(leftDock).toContainText('中心點直槽口');
    await expect(leftDock).toContainText('圓弧槽口');
    await expect(leftDock).toContainText('三點圓弧槽口');

    // 3. 多邊形面板 (A8)
    await header.getByRole('button', { name: '正多邊形', exact: true }).click();
    await expect(leftDock).toContainText('正多邊形 (Polygon)');
    await expect(leftDock).toContainText('多邊形邊數 (Number of Sides)');

    // 4. 圓角與倒角面板 (B4 / B5)
    await header.getByRole('button', { name: '草圖圓角', exact: true }).click();
    await expect(leftDock).toContainText('草圖圓角 (Fillet)');
    await leftDock.getByRole('button', { name: '倒角 (Chamfer)' }).click();
    await expect(leftDock).toContainText('草圖倒角 (Chamfer)');

    // 5. 等距圖元面板 (B13)
    await header.getByRole('button', { name: '等距圖元', exact: true }).click();
    await expect(leftDock).toContainText('等距圖元 (Offset)');
    await expect(leftDock).toContainText('等距距離');

    // 6. 鏡射圖元面板 (B7)
    await header.getByRole('button', { name: '鏡射圖元', exact: true }).click();
    await expect(leftDock).toContainText('鏡射圖元 (Mirror)');
    await expect(leftDock).toContainText('要鏡射的圖元');

    // 7. 陣列面板 (B8 / B9)
    await header.getByRole('button', { name: '草圖陣列', exact: true }).click();
    await expect(leftDock).toContainText('草圖陣列 (Pattern)');
    await expect(leftDock).toContainText('線性陣列');
    await expect(leftDock).toContainText('環狀陣列');

    expect(runtimeErrors).toEqual([]);
  });

  test('繪製直線後應更新底部 StatusBar 欠定義 DOF 計數，且支援點擊一鍵選取欠定義藍色圖元 (D2)', async ({
    page,
  }) => {
    await enterFrontPlaneSketch(page);

    const header = page.locator('header');
    const statusBar = page.locator('footer');

    const lineBtn = header.getByRole('button', { name: '直線', exact: true });
    if (!((await lineBtn.getAttribute('class')) ?? '').includes('bg-blue-600')) {
      await lineBtn.click();
    }

    const sketchCanvas = page.locator('main canvas').last();
    const box = await sketchCanvas.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.45);
      await page.mouse.click(box.x + box.width * 0.65, box.y + box.height * 0.45);
    }

    // 確認 StatusBar 的欠定義按鈕存在且可點擊一鍵選取欠定義圖元
    const selectUnderConstrainedBtn = statusBar.locator('button', { hasText: '欠定義' });
    await expect(selectUnderConstrainedBtn).toBeVisible();

    await selectUnderConstrainedBtn.click();
    await expect(statusBar).toContainText('已選取');
  });
});
