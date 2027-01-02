import { test, expect } from '@playwright/test';

test.describe('Tablet Adaptive UI - Phase 1', () => {
  test('auto-detects layout mode, avoids overflow, enforces full canvas width, drawer flow, non-blocking backdrop, and touch targets', async ({
    page,
  }) => {
    const viewport = page.viewportSize();
    if (!viewport) {
      throw new Error('Viewport size is required for tablet tests');
    }

    const expectedMode =
      viewport.width >= viewport.height ? 'TABLET_LANDSCAPE' : 'TABLET_PORTRAIT';

    await page.goto('/');

    // 1. 驗證 data-layout-mode 自動偵測
    const root = page.locator('[data-layout-mode]');
    await expect(root).toHaveAttribute('data-layout-mode', expectedMode);

    // 2. 驗證頁面零水平溢位
    const overflowCheck = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflowCheck.scrollWidth).toBeLessThanOrEqual(overflowCheck.innerWidth);

    // 3. 驗證初始抽屜收合時 3D Canvas 寬度 >= 視埠寬度 98%
    const mainCanvas = page.locator('main canvas').first();
    await expect(mainCanvas).toBeVisible();
    const canvasBox = await mainCanvas.boundingBox();
    expect(canvasBox).not.toBeNull();
    expect(canvasBox!.width).toBeGreaterThanOrEqual(viewport.width * 0.98);

    // 4. 驗證 3D 視埠容器與 <canvas> 計算樣式 touch-action === 'none'
    const touchActionCheck = await page.evaluate(() => {
      const canvas = document.querySelector('main canvas');
      const container = canvas?.parentElement;
      return {
        canvasTouchAction: canvas ? getComputedStyle(canvas).touchAction : null,
        containerTouchAction: container ? getComputedStyle(container).touchAction : null,
      };
    });
    expect(touchActionCheck.canvasTouchAction).toBe('none');
    expect(touchActionCheck.containerTouchAction).toBe('none');

    // 5. 驗證關鍵觸控熱區 (toggle 按鈕、Ribbon 分頁按鈕) >= 44x44px
    const drawerToggle = page.getByTestId('tablet-drawer-toggle');
    await expect(drawerToggle).toBeVisible();
    const toggleBox = await drawerToggle.boundingBox();
    expect(toggleBox).not.toBeNull();
    expect(toggleBox!.width).toBeGreaterThanOrEqual(44);
    expect(toggleBox!.height).toBeGreaterThanOrEqual(44);

    const ribbonTabLabels = [
      '特徵',
      '草圖',
      '曲面',
      '組裝',
      '評估',
    ];
    const header = page.locator('header');
    for (const label of ribbonTabLabels) {
      const tabBtn = header.getByRole('button', { name: label, exact: true });
      await expect(tabBtn).toBeVisible();
      const box = await tabBtn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
    }

    // 6. 點擊 tablet-drawer-toggle 展開特徵樹抽屜，再點 tablet-drawer-close 收合
    const drawer = page.getByTestId('tablet-left-drawer');
    await drawerToggle.click();
    await expect(drawer).toHaveAttribute('aria-hidden', 'false');

    const drawerClose = page.getByTestId('tablet-drawer-close');
    await expect(drawerClose).toBeVisible();
    const closeBox = await drawerClose.boundingBox();
    expect(closeBox).not.toBeNull();
    expect(closeBox!.width).toBeGreaterThanOrEqual(44);
    expect(closeBox!.height).toBeGreaterThanOrEqual(44);

    await drawerClose.click();
    await expect(drawer).toHaveAttribute('aria-hidden', 'true');
    await expect(drawerToggle).toBeVisible();

    // 7. 點擊 Ribbon「伸長填料」後 PropertyManager 抽屜自動滑出，且 3D 畫布不被遮罩阻擋
    const extrudeBtn = header.getByRole('button', { name: '伸長填料', exact: true });
    await expect(extrudeBtn).toBeVisible();
    await extrudeBtn.click();

    await expect(drawer).toHaveAttribute('aria-hidden', 'false');
    await expect(drawer).toContainText('伸長填料 (Pad)');

    // 確認畫布右側空白區域沒有全螢幕阻斷遮罩
    const canvasHitTest = await page.evaluate(() => {
      const canvas = document.querySelector('main canvas');
      if (!canvas) {
        return { isCanvasAccessible: false, tag: null };
      }
      const rect = canvas.getBoundingClientRect();
      const sampleX = Math.min(rect.right - 20, rect.left + Math.max(rect.width * 0.75, 360));
      const sampleY = rect.top + rect.height * 0.55;
      const topEl = document.elementFromPoint(sampleX, sampleY);
      return {
        isCanvasAccessible: topEl === canvas || Boolean(topEl?.closest('main') === canvas.closest('main')),
        tag: topEl?.tagName ?? null,
      };
    });
    expect(canvasHitTest.isCanvasAccessible).toBe(true);

    // 8. 驗證 ConfirmationCorner 確認/取消按鈕尺寸 >= 44x44px 且不與 HeadsUpViewToolbar 重疊
    const confirmBtn = page.getByTestId('confirmation-corner-confirm');
    const cancelBtn = page.getByTestId('confirmation-corner-cancel');
    await expect(confirmBtn).toBeVisible();
    await expect(cancelBtn).toBeVisible();

    const confirmBox = await confirmBtn.boundingBox();
    const cancelBox = await cancelBtn.boundingBox();
    expect(confirmBox).not.toBeNull();
    expect(cancelBox).not.toBeNull();
    expect(confirmBox!.width).toBeGreaterThanOrEqual(44);
    expect(confirmBox!.height).toBeGreaterThanOrEqual(44);
    expect(cancelBox!.width).toBeGreaterThanOrEqual(44);
    expect(cancelBox!.height).toBeGreaterThanOrEqual(44);

    // 確認 HeadsUpViewToolbar 與 ConfirmationCorner 並未重疊
    const noOverlap = await page.evaluate(() => {
      const confirmCorner = document.querySelector('aside[aria-label="確認角落"]');
      const fitBtn = document.querySelector('button[title="整頁模式 / 最適大小 (快捷鍵: F)"]');
      const headsUp = fitBtn?.closest('div');
      if (!confirmCorner || !headsUp) {
        return true;
      }
      const a = headsUp.getBoundingClientRect();
      const b = confirmCorner.getBoundingClientRect();
      const overlaps = !(
        a.right <= b.left ||
        a.left >= b.right ||
        a.bottom <= b.top ||
        a.top >= b.bottom
      );
      return !overlaps;
    });
    expect(noOverlap).toBe(true);

    // 9. 點擊 ConfirmationCorner 紅叉取消
    await cancelBtn.click();
    await expect(confirmBtn).toBeHidden();
  });
});
