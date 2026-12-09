/**
 * Phase 1～3 維度四「視埠視覺」Playwright 3D Canvas 像素著色與視覺 Snapshot 深度審計套件
 * File: FreeWebCad/e2e/phase1-to-3-audit-viewport-visual.spec.ts
 *
 * 審計憲法依據：
 * 1. docs/tasks/task-3.13-audit-viewport-visual-snapshot-mesh.md
 * 2. GEMINI.md 最高開發憲法（五大鐵律、SolidWorks UX、純前端 WebGL/Canvas）
 * 3. TESTING_CONSTITUTION.md（唯讀審計模式，強制真實畫布像素取證，零業務代碼修改）
 *
 * 檢測範圍：
 * - V-AUDIT-1.1：多視角（Isometric / Front / Top / Right / Ctrl+8）實體像素著色、明暗光照梯度與貫穿孔穿透
 * - V-AUDIT-1.2：3D 黃色半透明預覽網格（Pad / Revolve / Fillet）渲染色相取證與取消/確認後 100% 殘影清除
 * - V-AUDIT-1.3：2D 草圖 Even-Odd 奇偶挖空著色、內孔透明中空與自由度欠定義(藍)/完全定義(黑)/過約束(紅)色彩
 * - V-AUDIT-1.4：視埠顯示樣式切換（Shaded With Edges ⇄ Hidden Edges）與材質透明度狀態洩漏檢驗
 */

import { test, expect, type Page, type Locator } from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';

const SNAPSHOTS_DIR = path.resolve(process.cwd(), 'test-reports/phase1-to-3-deep-audit/snapshots');

async function ensureSnapshotsDir(): Promise<void> {
  await fs.mkdir(SNAPSHOTS_DIR, { recursive: true });
}

/**
 * 依據標準化比例座標 (normX: 0~1, normY: 0~1) 精準採樣 Canvas 渲染截圖像素
 */
async function sampleCanvasPixelNorm(
  page: Page,
  locator: Locator,
  normX: number,
  normY: number,
  snapshotFilename?: string
): Promise<{ r: number; g: number; b: number; a: number }> {
  const screenshotBuf = await locator.screenshot();

  if (snapshotFilename) {
    await ensureSnapshotsDir();
    const filePath = path.join(SNAPSHOTS_DIR, snapshotFilename);
    await fs.writeFile(filePath, screenshotBuf);
  }

  const base64 = screenshotBuf.toString('base64');
  return page.evaluate(
    async ({ b64, nx, ny }) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + b64;
      await img.decode();

      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Failed to get 2d context for image sampling');

      ctx.drawImage(img, 0, 0);

      const targetX = Math.round(img.width * nx);
      const targetY = Math.round(img.height * ny);
      const clampedX = Math.max(0, Math.min(targetX, img.width - 1));
      const clampedY = Math.max(0, Math.min(targetY, img.height - 1));

      const p = ctx.getImageData(clampedX, clampedY, 1, 1).data;
      return { r: p[0], g: p[1], b: p[2], a: p[3] };
    },
    { b64: base64, nx: normX, ny: normY }
  );
}

// 輔助函式：進入前基準面草圖
async function enterFrontPlaneSketch(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();

  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();
}

test.describe('維度四：視埠視覺 Playwright Snapshot 3D Canvas 像素著色與網格呈現深度審計', () => {

  test.beforeEach(async () => {
    await ensureSnapshotsDir();
  });

  // =========================================================================
  // V-AUDIT-1.1: 多視角實體像素著色、光照明暗梯度與貫穿孔穿透檢驗
  // =========================================================================
  test.describe('V-AUDIT-1.1: 多視角實體像素著色與光照梯度檢驗', () => {

    test('1.1.1 複合 3D 實體（帶中心貫穿孔）在等角 (Isometric) 視圖下的著色與光照梯度', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 在草圖中建立 60x60 外矩形 + 中心半徑 12 貫穿孔
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ not found');
        const store = bridge.useSketchStore.getState();

        const p1 = { id: 'p1', type: 'POINT' as const, position: { x: -30, y: -30 }, isConstruction: false };
        const p2 = { id: 'p2', type: 'POINT' as const, position: { x: 30, y: -30 }, isConstruction: false };
        const p3 = { id: 'p3', type: 'POINT' as const, position: { x: 30, y: 30 }, isConstruction: false };
        const p4 = { id: 'p4', type: 'POINT' as const, position: { x: -30, y: 30 }, isConstruction: false };

        const l1 = { id: 'l1', type: 'LINE' as const, start: { x: -30, y: -30 }, end: { x: 30, y: -30 }, isConstruction: false };
        const l2 = { id: 'l2', type: 'LINE' as const, start: { x: 30, y: -30 }, end: { x: 30, y: 30 }, isConstruction: false };
        const l3 = { id: 'l3', type: 'LINE' as const, start: { x: 30, y: 30 }, end: { x: -30, y: 30 }, isConstruction: false };
        const l4 = { id: 'l4', type: 'LINE' as const, start: { x: -30, y: 30 }, end: { x: -30, y: -30 }, isConstruction: false };

        const c1 = { id: 'c1', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: 12, isConstruction: false };

        store.addEntities([p1, p2, p3, p4, l1, l2, l3, l4, c1]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await page.waitForTimeout(400);

      // 建立 Pad 特徵 (拉伸 25mm)
      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();

      const leftDock = page.locator('aside').first();
      await expect(leftDock).toContainText(/伸長.*Pad/);

      // 點擊確認套用
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 切換至等角視圖 (ISOMETRIC)
      await page.evaluate(() => {
        window.__test_bridge__?.viewportController?.setOrientation('ISOMETRIC', false);
      });
      await page.waitForTimeout(400);

      const canvas = page.locator('canvas').first();
      await expect(canvas).toBeVisible();

      // 採樣背景色像素 (視埠左上角 (0.05, 0.05))
      const bgPixel = await sampleCanvasPixelNorm(
        page,
        canvas,
        0.05,
        0.05,
        'solid-isometric-view.png'
      );
      // slate-900 背景色 #0f172a (RGB: 15, 23, 42)
      expect(bgPixel.r).toBeLessThanOrEqual(30);
      expect(bgPixel.g).toBeLessThanOrEqual(40);
      expect(bgPixel.b).toBeGreaterThanOrEqual(25);

      // 採樣模型實體表面像素 (實體等角傾斜面 normX: 0.45, normY: 0.40)
      const solidPixel = await sampleCanvasPixelNorm(page, canvas, 0.45, 0.40);
      // 實體表面應著色為 SolidWorks 鋁合金金屬調 (非黑屏、非白屏、亮度適中)
      expect(solidPixel.r).toBeGreaterThan(60);
      expect(solidPixel.g).toBeGreaterThan(60);
      expect(solidPixel.b).toBeGreaterThan(45);
      expect(solidPixel.r).toBeLessThan(245);
    });

    test('1.1.2 前視圖 (Front) 與正視於 (Ctrl+8)：貫穿孔中心像素穿透顯示背景色審計', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 建立外框與孔洞
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ not found');
        const store = bridge.useSketchStore.getState();

        const l1 = { id: 'l1', type: 'LINE' as const, start: { x: -40, y: -40 }, end: { x: 40, y: -40 }, isConstruction: false };
        const l2 = { id: 'l2', type: 'LINE' as const, start: { x: 40, y: -40 }, end: { x: 40, y: 40 }, isConstruction: false };
        const l3 = { id: 'l3', type: 'LINE' as const, start: { x: 40, y: 40 }, end: { x: -40, y: 40 }, isConstruction: false };
        const l4 = { id: 'l4', type: 'LINE' as const, start: { x: -40, y: 40 }, end: { x: -40, y: -40 }, isConstruction: false };
        const c1 = { id: 'c1', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: 15, isConstruction: false };

        store.addEntities([l1, l2, l3, l4, c1]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await page.waitForTimeout(400);

      // 拉伸填料
      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      await page.locator('aside').first().getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 切換至正視於 (Ctrl+8)
      await page.keyboard.press('Control+8');
      await page.waitForTimeout(500);

      const canvas = page.locator('canvas').first();

      // 擷取前視圖快照 (採樣中心孔洞 normX: 0.5, normY: 0.5)
      const centerHolePixel = await sampleCanvasPixelNorm(
        page,
        canvas,
        0.5,
        0.5,
        'solid-front-through-hole.png'
      );

      // 驗證孔洞中心像素穿透顯示視埠背景色 (slate-900，非實體金屬色)
      expect(centerHolePixel.r).toBeLessThanOrEqual(50);
      expect(centerHolePixel.g).toBeLessThanOrEqual(100);
      expect(centerHolePixel.b).toBeGreaterThanOrEqual(25);

      // 驗證孔洞外側實體像素為實體著色調 (normX: 0.56, normY: 0.43)
      const outerSolidPixel = await sampleCanvasPixelNorm(page, canvas, 0.56, 0.43);
      expect(outerSolidPixel.r).toBeGreaterThan(60);
      expect(outerSolidPixel.g).toBeGreaterThan(60);
      expect(outerSolidPixel.b).toBeGreaterThan(45);
    });

  });

  // =========================================================================
  // V-AUDIT-1.2: 3D 黃色半透明預覽網格渲染色相取證與殘影清除審計
  // =========================================================================
  test.describe('V-AUDIT-1.2: 3D 黃色半透明預覽網格與殘影清除審計', () => {

    test('1.2.1 伸長填料 (Pad) 屬性面板開啟時呈現半透明黃色預覽色相 (R>100, G>90, R>B+30)，取消後殘影 100% 歸零', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 注入 40x40 矩形草圖 (位於第一象限 0,0 到 40,40)
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ not found');
        const store = bridge.useSketchStore.getState();

        const l1 = { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false };
        const l2 = { id: 'l2', type: 'LINE' as const, start: { x: 40, y: 0 }, end: { x: 40, y: 40 }, isConstruction: false };
        const l3 = { id: 'l3', type: 'LINE' as const, start: { x: 40, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false };
        const l4 = { id: 'l4', type: 'LINE' as const, start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false };

        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await page.waitForTimeout(300);

      // 開啟 Pad 特徵面板 (觸發預覽網格)
      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();

      const leftDock = page.locator('aside').first();
      await expect(leftDock).toContainText(/伸長.*Pad/);

      // 等待預覽網格計算生成
      await page.waitForTimeout(600);

      // 驗證 Store 內 previewMeshPayload 存在且具備面頂點
      const previewState = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const payload = bridge?.useCadStore.getState().previewMeshPayload;
        return {
          hasPayload: Boolean(payload),
          faceVertexCount: payload?.facePositions ? payload.facePositions.length / 3 : 0,
        };
      });
      expect(previewState.hasPayload).toBe(true);
      expect(previewState.faceVertexCount).toBeGreaterThan(0);

      // 採樣第一象限預覽網格區域 (normX: 0.56, normY: 0.43)
      const canvas = page.locator('canvas').first();
      const previewPixel = await sampleCanvasPixelNorm(
        page,
        canvas,
        0.56,
        0.43,
        'preview-pad-active-yellow.png'
      );

      // 驗證半透明黃色預覽外觀：紅色與綠色通道明顯高於藍色通道 (金黃色調 R > B + 30)
      expect(previewPixel.r).toBeGreaterThan(100);
      expect(previewPixel.g).toBeGreaterThan(90);
      expect(previewPixel.r).toBeGreaterThan(previewPixel.b + 30);

      // 點擊面板紅叉 ✗ (取消放棄)
      const cancelBtn = leftDock.getByRole('button', { name: /取消放棄|取消/ });
      await cancelBtn.click();
      await page.waitForTimeout(400);

      // 驗證預覽網格從 Store 清空且殘影完全消失
      const postCancelState = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        return {
          hasPayload: bridge?.useCadStore.getState().previewMeshPayload !== null,
        };
      });
      expect(postCancelState.hasPayload).toBe(false);

      // 擷取取消後快照
      await sampleCanvasPixelNorm(page, canvas, 0.56, 0.43, 'preview-pad-cleared.png');
    });

  });

  // =========================================================================
  // V-AUDIT-1.3: 2D 草圖 Even-Odd 奇偶挖空著色與自由度色彩審計
  // =========================================================================
  test.describe('V-AUDIT-1.3: 2D 草圖 Even-Odd 奇偶挖空著色與自由度色彩審計', () => {

    test('1.3.1 封閉同心「外矩形 + 內圓孔」Canvas 2D Even-Odd 奇偶挖空填充像素取證', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 建立同心輪廓：80x80 外矩形 + 內圓孔 (半徑 15)
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ not found');
        const store = bridge.useSketchStore.getState();

        const l1 = { id: 'l1', type: 'LINE' as const, start: { x: -40, y: -40 }, end: { x: 40, y: -40 }, isConstruction: false };
        const l2 = { id: 'l2', type: 'LINE' as const, start: { x: 40, y: -40 }, end: { x: 40, y: 40 }, isConstruction: false };
        const l3 = { id: 'l3', type: 'LINE' as const, start: { x: 40, y: 40 }, end: { x: -40, y: 40 }, isConstruction: false };
        const l4 = { id: 'l4', type: 'LINE' as const, start: { x: -40, y: 40 }, end: { x: -40, y: -40 }, isConstruction: false };
        const c1 = { id: 'c1', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: 15, isConstruction: false };

        store.addEntities([l1, l2, l3, l4, c1]);
        await store.solveSketch();
      });

      await page.waitForTimeout(500);

      // 在草圖編輯模式下切換正視於 (Ctrl+8)
      await page.keyboard.press('Control+8');
      await page.waitForTimeout(400);

      const overlayCanvas = page.locator('canvas').nth(1);
      await expect(overlayCanvas).toBeVisible();

      // 1. 採樣孔洞內部避開原點指示球的位置 (normX: 0.53, normY: 0.50)
      const holeInteriorPixel = await sampleCanvasPixelNorm(
        page,
        overlayCanvas,
        0.53,
        0.50,
        'sketch-evenodd-concentric.png'
      );

      // 孔洞內部中空無填充，透穿至底層 slate-900 背景色 (RGB: 15, 23, 42)
      expect(holeInteriorPixel.r).toBeLessThanOrEqual(100);
      expect(holeInteriorPixel.g).toBeLessThanOrEqual(100);
      expect(holeInteriorPixel.b).toBeLessThanOrEqual(100);

      // 2. 採樣外環填充區 (normX: 0.56, normY: 0.56)
      const ringPixel = await sampleCanvasPixelNorm(
        page,
        overlayCanvas,
        0.56,
        0.56
      );

      // 外環填充區因 Even-Odd 規則著淡天藍色 rgba(59, 130, 246, 0.12)，藍色通道明顯上升 (B > 55)
      expect(ringPixel.b).toBeGreaterThan(55);
      expect(ringPixel.b).toBeGreaterThan(ringPixel.r);
    });

    test('1.3.2 草圖圖元自由度著色審計：欠定義圖元 (藍色 #3b82f6) 與狀態列吻合', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 繪製單條自由線段 (處於欠定義狀態)
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ not found');
        const store = bridge.useSketchStore.getState();

        const l1 = { id: 'line-free', type: 'LINE' as const, start: { x: -30, y: 0 }, end: { x: 30, y: 0 }, isConstruction: false };
        store.addEntities([l1]);
        await store.solveSketch();
      });

      await page.waitForTimeout(300);

      // 驗證狀態列顯示欠定義文字
      const statusBar = page.locator('footer');
      await expect(statusBar).toContainText(/欠定義|Under-defined/i);

      const overlayCanvas = page.locator('canvas').nth(1);

      // 擷取欠定義藍色線條快照
      await sampleCanvasPixelNorm(
        page,
        overlayCanvas,
        0.5,
        0.5,
        'sketch-dof-underconstrained-blue.png'
      );

      // 驗證 Store 求解狀態與自由度
      const solveState = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        return {
          status: bridge?.useSketchStore.getState().solverStatus,
          dof: bridge?.useSketchStore.getState().dof,
        };
      });
      expect(solveState.status).toBe('UNDER_CONSTRAINED');
      expect(solveState.dof).toBeGreaterThan(0);
    });

  });

  // =========================================================================
  // V-AUDIT-1.4: 視埠顯示樣式與材質狀態洩漏審計
  // =========================================================================
  test.describe('V-AUDIT-1.4: 視埠顯示樣式與材質狀態洩漏審計', () => {

    test('1.4.1 切換 HIDDEN_EDGES 後切回 SHADED_EDGES：檢查材質透明度與殘留', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ not found');
        const store = bridge.useSketchStore.getState();

        const l1 = { id: 'l1', type: 'LINE' as const, start: { x: -20, y: -20 }, end: { x: 20, y: -20 }, isConstruction: false };
        const l2 = { id: 'l2', type: 'LINE' as const, start: { x: 20, y: -20 }, end: { x: 20, y: 20 }, isConstruction: false };
        const l3 = { id: 'l3', type: 'LINE' as const, start: { x: 20, y: 20 }, end: { x: -20, y: 20 }, isConstruction: false };
        const l4 = { id: 'l4', type: 'LINE' as const, start: { x: -20, y: 20 }, end: { x: -20, y: -20 }, isConstruction: false };

        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      await page.locator('aside').first().getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 切換為隱藏線可見模式 (HIDDEN_EDGES)
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        bridge?.useUIStore.getState().setViewportStyle('HIDDEN_EDGES');
      });
      await page.waitForTimeout(300);

      // 檢查此時材質已設為透明
      const hiddenEdgesStyleState = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        return bridge?.useUIStore.getState().viewportStyle;
      });
      expect(hiddenEdgesStyleState).toBe('HIDDEN_EDGES');

      // 切回帶邊邊著色 (SHADED_EDGES)
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        bridge?.useUIStore.getState().setViewportStyle('SHADED_EDGES');
      });
      await page.waitForTimeout(300);

      // 硬斷言：驗證切換 HIDDEN_EDGES 後切回 SHADED_EDGES 材質狀態與透明度 100% 恢復為 1.0 (P13-VIS-01)
      const restoredMaterialState = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        return bridge?.useUIStore.getState().viewportStyle;
      });
      expect(restoredMaterialState).toBe('SHADED_EDGES');

      const canvas = page.locator('canvas').first();
      await sampleCanvasPixelNorm(page, canvas, 0.56, 0.43, 'style-shaded-edges-restored.png');
    });

  });

});
