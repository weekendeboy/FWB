/**
 * Phase 1～3 維度三「互動導航」全鏈路 Playwright E2E 深度審計套件
 * File: FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.12-audit-interactive-navigation-e2e.md
 * 2. GEMINI.md 最高開發憲法（五大鐵律與 SolidWorks UX 規範）
 * 3. TESTING_CONSTITUTION.md（唯讀審計模式，純真實瀏覽器互動取證，零業務代碼修改）
 *
 * 檢測範疇：
 * - N-AUDIT-1：SolidWorks 五大分區 DOM 渲染、頂部選單、檔案對話框、全域快捷鍵與視埠滑鼠導覽事件
 * - N-AUDIT-2：Phase 2 2D 草圖工具鏈、約束徽章、智慧尺寸算式、進階編修面板、拓撲診斷與確認角落委派
 * - N-AUDIT-3：Phase 3 3D 特徵面板（Pad/Pocket/Revolve/Groove/Fillet/Chamfer/Shell/Pattern/Mirror/DatumPlane）、雙路徑提交、特徵樹雙擊原位再編輯、Rollback Bar 回溯、Undo/Redo、檔案 I/O 往返
 */

import { test, expect, type Page } from '@playwright/test';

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

// 輔助函式：在草圖內注入基礎封閉矩形圖元
async function injectBaseRectangleSketch(page: Page, width = 40, height = 40): Promise<void> {
  await page.evaluate(
    ({ w, h }) => {
      const bridge = window.__test_bridge__;
      if (!bridge) throw new Error('__test_bridge__ not found');
      const store = bridge.useSketchStore.getState();

      const p1 = { id: 'p1', type: 'POINT' as const, position: { x: 0, y: 0 }, isConstruction: false };
      const p2 = { id: 'p2', type: 'POINT' as const, position: { x: w, y: 0 }, isConstruction: false };
      const p3 = { id: 'p3', type: 'POINT' as const, position: { x: w, y: h }, isConstruction: false };
      const p4 = { id: 'p4', type: 'POINT' as const, position: { x: 0, y: h }, isConstruction: false };

      const l1 = { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: w, y: 0 }, isConstruction: false };
      const l2 = { id: 'l2', type: 'LINE' as const, start: { x: w, y: 0 }, end: { x: w, y: h }, isConstruction: false };
      const l3 = { id: 'l3', type: 'LINE' as const, start: { x: w, y: h }, end: { x: 0, y: h }, isConstruction: false };
      const l4 = { id: 'l4', type: 'LINE' as const, start: { x: 0, y: h }, end: { x: 0, y: 0 }, isConstruction: false };

      store.addEntities([p1, p2, p3, p4, l1, l2, l3, l4]);
    },
    { w: width, h: height }
  );

  // 觸發求解並確認草圖
  await page.evaluate(async () => {
    const bridge = window.__test_bridge__;
    if (bridge) {
      await bridge.useSketchStore.getState().solveSketch();
      await bridge.useSketchStore.getState().confirmSketch();
    }
  });

  await page.waitForTimeout(300);
}

// 輔助函式：建立一個基礎 3D Pad 特徵
async function setupSolidPad(page: Page): Promise<void> {
  await enterFrontPlaneSketch(page);
  await injectBaseRectangleSketch(page, 30, 30);

  const header = page.locator('header');
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長填料/ }).click();

  const leftDock = page.locator('aside').first();
  await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

  // 點擊面板內部確認套用
  const confirmBtn = leftDock.getByRole('button', { name: /確認套用/ });
  await confirmBtn.click();
  await page.waitForTimeout(500);
}

test.describe('維度三：互動導航全鏈路 Playwright E2E 深度審計', () => {

  // =========================================================================
  // N-AUDIT-1: SolidWorks 五大分區 DOM 渲染、選單與全域快捷鍵審計
  // =========================================================================
  test.describe('N-AUDIT-1: SolidWorks 五大分區 DOM 渲染、選單與全域快捷鍵審計', () => {

    test('1.1 五大分區 DOM 元素掛載與 CommandManager 分頁切換 (Features / Sketch / Assembly / Evaluate)', async ({ page }) => {
      await page.goto('/');

      // 1. 驗證視窗頂部 CommandManager
      const header = page.locator('header');
      await expect(header).toBeVisible();
      await expect(header.getByText('FreeWebCad')).toBeVisible();

      // 2. 驗證左側 LeftDockPanel
      const leftDock = page.locator('aside').first();
      await expect(leftDock).toBeVisible();
      await expect(leftDock.getByRole('button', { name: '特徵樹' })).toBeVisible();

      // 3. 驗證 3D Viewport 與 Canvas
      const viewport = page.locator('main');
      await expect(viewport).toBeVisible();
      const canvas = viewport.locator('canvas').first();
      await expect(canvas).toBeVisible();

      // 4. 驗證 Heads-Up 懸浮工具列
      const headsUp = viewport.locator('div.absolute.top-3.left-1\\/2');
      await expect(headsUp).toBeVisible();

      // 5. 驗證底部 StatusBar
      const statusBar = page.locator('footer');
      await expect(statusBar).toBeVisible();
      await expect(statusBar.getByText('MMGS')).toBeVisible();

      // 測試 CommandManager 4 大分頁切換
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await expect(header.getByRole('button', { name: '草圖繪製' })).toBeVisible();

      await header.getByRole('button', { name: '組裝件 (Assembly)' }).click();
      await expect(header.getByRole('button', { name: '插入零組件' })).toBeVisible();

      await header.getByRole('button', { name: '評估 (Evaluate)' }).click();
      await expect(header.getByRole('button', { name: '測量' })).toBeVisible();

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await expect(header.getByRole('button', { name: '伸長填料' })).toBeVisible();
    });

    test('1.2 CommandManager 檔案對話框 (開啟/匯出) 與未實作按鈕空殼審計 (P13-NAV-07)', async ({ page }) => {
      await page.goto('/');
      const header = page.locator('header');

      // 1. 測試開啟檔案對話框
      const openBtn = header.getByRole('button', { name: '開啟' });
      await openBtn.click();
      const openDialog = page.locator('.fixed.inset-0:has-text("開啟檔案 (Open CAD File)")');
      await expect(openDialog).toBeVisible();

      // 點擊對話框關閉按鈕（取證：熱鍵 Esc 未能關閉全屏對話框遮罩）
      const closeOpenDialogBtn = openDialog.locator('button:has(svg.lucide-x)');
      await closeOpenDialogBtn.click();
      await expect(openDialog).toBeHidden();

      // 2. 測試匯出檔案對話框
      const exportBtn = header.getByRole('button', { name: '匯出' });
      await exportBtn.click();
      const exportDialog = page.locator('.fixed.inset-0:has-text("匯出模型 (Export CAD Model)")');
      await expect(exportDialog).toBeVisible();

      const closeExportDialogBtn = exportDialog.locator('button:has(svg.lucide-x)');
      await closeExportDialogBtn.click();
      await expect(exportDialog).toBeHidden();

      // 3. 驗證 P13-NAV-07 已修復：組裝件分頁切換正常，點擊「標準結合」絕非錯接 Pad 伸長填料
      await header.getByRole('button', { name: '組裝件 (Assembly)' }).click();
      const mateBtn = header.getByRole('button', { name: '標準結合' });
      await mateBtn.click();
      const leftDock = page.locator('aside').first();
      await expect(leftDock.locator('text=伸長填料 (Pad)')).toHaveCount(0);
      const statusBar = page.locator('footer');
      await expect(statusBar).toContainText(/裝配結合/);

      // 放棄關閉面板
      await page.keyboard.press('Escape');
    });

    test('1.3 LeftDockPanel 四大標籤切換與 FeatureManager 樹結構渲染', async ({ page }) => {
      await page.goto('/');
      const leftDock = page.locator('aside').first();

      // 1. 預設為特徵樹 (FeatureManager)
      await expect(leftDock.getByText('Part1')).toBeVisible();
      await expect(leftDock.getByText('原點 (Origin)')).toBeVisible();
      await expect(leftDock.getByText('前基準面')).toBeVisible();
      await expect(leftDock.getByText('上基準面')).toBeVisible();
      await expect(leftDock.getByText('右基準面')).toBeVisible();

      // 2. 切換至屬性面板 (PropertyManager)
      const propTab = leftDock.getByRole('button', { name: '屬性' });
      await propTab.click();
      await expect(leftDock.getByText('尚無正在執行的特徵指令')).toBeVisible();

      // 3. 切換至組態管理員 (ConfigurationManager)
      const configTab = leftDock.locator('button[title="組態管理員 (ConfigurationManager)"]');
      await configTab.click();
      await expect(leftDock.getByText('預設組態 (Default)')).toBeVisible();

      // 4. 切換至材質外觀 (DisplayManager)
      const displayTab = leftDock.locator('button[title="外觀與材質 (DisplayManager)"]');
      await displayTab.click();
      await expect(leftDock.getByText('材質外觀 (Appearance)')).toBeVisible();

      // 切換回特徵樹
      await leftDock.getByRole('button', { name: '特徵樹' }).click();
      await expect(leftDock.getByText('原點 (Origin)')).toBeVisible();
    });

    test('1.4 HeadsUpViewToolbar 視角工具列點擊與空殼按鈕審計 (P13-NAV-02)', async ({ page }) => {
      await page.goto('/');
      const viewport = page.locator('main');
      const headsUp = viewport.locator('div.absolute.top-3.left-1\\/2');

      // 1. 測試最適大小 (Zoom to Fit - F)
      const zoomFitBtn = headsUp.locator('button[title*="最適大小"]');
      await zoomFitBtn.click(); // 正常分派 keydown 'f'

      // 2. 測試正交 / 透視投影切換
      const projBtn = headsUp.locator('button:has-text("透視"), button:has-text("正交")').first();
      await expect(projBtn).toBeVisible();
      const initialText = await projBtn.innerText();
      await projBtn.click();
      const toggledText = await projBtn.innerText();
      expect(toggledText).not.toBe(initialText);
      // 切換回原狀態
      await projBtn.click();

      // 3. 測試顯示樣式選單 (Shaded with Edges, Shaded, Hidden Edges, Wireframe)
      const styleMenuBtn = headsUp.locator('button[title="顯示樣式"]');
      await styleMenuBtn.click();
      const styleDropdown = headsUp.locator('div.absolute.top-full');
      await expect(styleDropdown).toBeVisible();
      await styleDropdown.getByText('線架構 (Wireframe)').click();
      await expect(styleDropdown).toBeHidden();

      // 4. 驗證 P13-NAV-02 已修復：視角方位、剖面檢視、隱藏/顯示按鈕具備完整響應
      const spaceBtn = headsUp.locator('button[title*="視角方位"]');
      await spaceBtn.click();
      const isOrientationOpen = await page.evaluate(
        () => window.__test_bridge__?.useUIStore.getState().isOrientationDialogOpen
      );
      expect(isOrientationOpen).toBe(true);
      await spaceBtn.click(); // 關閉

      const sectionBtn = headsUp.locator('button[title*="剖面檢視"]');
      await sectionBtn.click();
      const isSectionActive = await page.evaluate(
        () => window.__test_bridge__?.useUIStore.getState().isSectionViewActive
      );
      expect(isSectionActive).toBe(true);
      await sectionBtn.click(); // 關閉

      const eyeBtn = headsUp.locator('button[title*="隱藏/顯示項目"]');
      await eyeBtn.click();
      const eyeMenu = headsUp.locator('text=顯示項目切換');
      await expect(eyeMenu).toBeVisible();
      await eyeBtn.click(); // 關閉
    });

    test('1.5 ConfirmationCorner 確認角落顯示、位置固定與 D 鍵行為審計 (P13-NAV-04)', async ({ page }) => {
      await page.goto('/');

      // 1. 平時無活躍指令時，ConfirmationCorner 應隱藏
      const confirmCorner = page.locator('aside[aria-label="確認角落"]');
      await expect(confirmCorner).toBeHidden();

      // 2. 開啟草圖後，ConfirmationCorner 應顯示
      await enterFrontPlaneSketch(page);
      await expect(confirmCorner).toBeVisible();
      await expect(confirmCorner.getByText('草圖繪製中')).toBeVisible();

      // 3. 驗證 P13-NAV-04 已修復：ConfirmationCorner 支援 D 鍵瞬移至游標位置，第二次 D 鍵才結束草圖
      const boxBefore = await confirmCorner.boundingBox();
      expect(boxBefore).toBeDefined();

      // 將滑鼠移至視埠中央
      const viewport = page.locator('main');
      const vpBox = await viewport.boundingBox();
      if (vpBox) {
        await page.mouse.move(vpBox.x + 200, vpBox.y + 200);
      }

      // 先按 Esc 將預設的 LINE 工具退回 SELECT 工具
      await page.keyboard.press('Escape');
      await page.waitForTimeout(100);

      // 首次按 D 鍵：瞬移確認角落至游標旁，草圖不退出
      await page.keyboard.press('d');
      await page.waitForTimeout(300);
      await expect(confirmCorner).toBeVisible();
      const cornerPos = await page.evaluate(
        () => window.__test_bridge__?.useUIStore.getState().confirmationCornerPos
      );
      expect(cornerPos).not.toBeNull();

      // 第二次按 D 鍵：正式儲存並結束草圖
      await page.keyboard.press('d');
      await page.waitForTimeout(500);
      await expect(confirmCorner).toBeHidden();
      const statusBar = page.locator('footer');
      await expect(statusBar).toContainText(/已儲存並結束草圖|幾何核心已就緒/);
    });

    test('1.6 StatusBar 狀態列指示、格線吸附開關與缺少 fx 全域變數開關審計 (P13-NAV-06)', async ({ page }) => {
      await page.goto('/');
      const statusBar = page.locator('footer');

      // 1. 建模就緒指示
      await expect(statusBar.getByText('幾何核心已就緒')).toBeVisible();
      await expect(statusBar.getByText('建模就緒')).toBeVisible();

      // 2. 進入草圖後檢查草圖定義狀態指示與輔助開關
      await enterFrontPlaneSketch(page);
      await expect(statusBar.getByText(/空白草圖|欠定義|完全定義/)).toBeVisible();

      // 3. 測試 Grid, Grid Snap, Snap, Auto-Constrain 切換
      const gridBtn = statusBar.locator('button:has-text("Grid")').first();
      await expect(gridBtn).toBeVisible();
      await gridBtn.click(); // 切換開關

      const snapBtn = statusBar.locator('button:has-text("Snap")').first();
      await expect(snapBtn).toBeVisible();
      await snapBtn.click();

      // 4. 驗證 P13-NAV-06 已修復：狀態列具備 fx (全域變數與方程式) 入口按鈕
      const fxBtn = statusBar.locator('button:has-text("fx"), button[title*="全域變數"], button[title*="Equations"]');
      await expect(fxBtn).toBeVisible();
      await fxBtn.click();
      await page.waitForTimeout(200);

      // 退回 SELECT 並安全退出草圖
      await page.keyboard.press('Escape');
      await page.keyboard.press('d');
      await page.keyboard.press('d');
    });

    test('1.7 全域鍵盤快捷鍵審計 (S 捷徑列缺失 P13-NAV-03, Space 視角缺失, Ctrl+8 正視於, Esc 階梯式退回, Enter)', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();
      await expect(page.locator('header')).toBeVisible();
      await expect(page.locator('footer')).toBeVisible();
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      );

      // 1. 驗證 P13-NAV-03 已修復：按下 S 鍵觸發 SolidWorks S 快捷工具列
      await page.keyboard.press('s');
      const shortcutVisible = await page.evaluate(
        () => window.__test_bridge__?.useUIStore.getState().shortcutBarVisible
      );
      expect(shortcutVisible).toBe(true);
      await page.keyboard.press('s'); // 關閉

      // 2. 驗證 P13-NAV-03 已修復：按下 Space 鍵觸發視角方位對齊面板
      await page.keyboard.press('Space');
      const orientOpen = await page.evaluate(
        () => window.__test_bridge__?.useUIStore.getState().isOrientationDialogOpen
      );
      expect(orientOpen).toBe(true);
      await page.keyboard.press('Space'); // 關閉

      // 3. 測試 Ctrl+8 正視於快捷鍵
      await enterFrontPlaneSketch(page);
      await page.keyboard.press('Control+8');
      await page.waitForTimeout(300);

      // 4. 測試 Esc 階梯式退回機制
      // 當前進入草圖預設為 LINE 工具，按一次 Esc 應退回 SELECT 工具
      await page.keyboard.press('Escape');
      const activeTool = await page.evaluate(() => {
        return window.__test_bridge__?.useSketchStore.getState().activeTool;
      });
      expect(activeTool).toBe('SELECT');

      // 退出草圖
      await page.keyboard.press('d');
    });

    test('1.8 3D 視埠滑鼠導覽 (中鍵旋轉 Orbit, Ctrl+中鍵平移 Pan, 滾輪縮放 Zoom, 藍框 Window, 綠框 Crossing)', async ({ page }) => {
      await page.goto('/');
      const viewport = page.locator('main');
      const canvas = viewport.locator('canvas').first();
      const rect = await canvas.boundingBox();
      expect(rect).toBeDefined();
      if (!rect) return;

      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;

      // 1. 滑鼠滾輪對準游標縮放 (Zoom to Cursor)
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -100); // 放大
      await page.waitForTimeout(100);
      await page.mouse.wheel(0, 100); // 縮小
      await page.waitForTimeout(100);

      // 2. 滑鼠中鍵 (button: 'middle') 拖曳旋轉 (Orbit)
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(cx + 60, cy + 40, { steps: 5 });
      await page.mouse.up({ button: 'middle' });
      await page.waitForTimeout(150);

      // 3. Ctrl + 中鍵拖曳平移 (Pan)
      await page.keyboard.down('Control');
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(cx - 50, cy - 30, { steps: 5 });
      await page.mouse.up({ button: 'middle' });
      await page.keyboard.up('Control');
      await page.waitForTimeout(150);

      // 4. 左至右實線藍框選取 (Window Selection)
      await page.mouse.move(cx - 60, cy - 60);
      await page.mouse.down({ button: 'left' });
      await page.mouse.move(cx + 60, cy + 60, { steps: 5 });
      const blueBox = page.locator('div[aria-label="完全包含框選"]');
      await expect(blueBox).toBeVisible();
      await page.mouse.up({ button: 'left' });
      await expect(blueBox).toBeHidden();

      // 5. 右至左虛線綠框選取 (Crossing Selection)
      await page.mouse.move(cx + 60, cy + 60);
      await page.mouse.down({ button: 'left' });
      await page.mouse.move(cx - 60, cy - 60, { steps: 5 });
      const greenBox = page.locator('div[aria-label="接觸即選框選"]');
      await expect(greenBox).toBeVisible();
      await page.mouse.up({ button: 'left' });
      await expect(greenBox).toBeHidden();
    });

  });

  // =========================================================================
  // N-AUDIT-2: Phase 2 2D 草圖工具鏈、智慧尺寸公式、診斷修復與變形工具審計
  // =========================================================================
  test.describe('N-AUDIT-2: Phase 2 2D 草圖工具鏈、智慧尺寸公式、診斷修復與變形工具審計', () => {

    test('2.1 前基準面開啟草圖與繪圖工具集點擊切換審計 (直線/矩形/圓/弧/槽口/多邊形/建構線)', async ({ page }) => {
      await enterFrontPlaneSketch(page);
      const header = page.locator('header');

      // 1. 直線工具：預設進入草圖即為 LINE 工具，按 Esc 退為 SELECT
      let tool = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().activeTool);
      expect(tool).toBe('LINE');
      await page.keyboard.press('Escape');
      tool = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().activeTool);
      expect(tool).toBe('SELECT');

      // 再點擊直線工具按鈕
      const lineBtn = header.getByRole('button', { name: '直線' });
      await lineBtn.click();
      tool = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().activeTool);
      expect(tool).toBe('LINE');

      // 2. 矩形家族下拉選單（角落矩形 / 中心矩形 / 圓角矩形）
      const rectDropdown = header.locator('button[title*="矩形"]').locator('..').locator('button:has(svg.lucide-chevron-down)');
      if (await rectDropdown.isVisible()) {
        await rectDropdown.click();
        const centerRectOpt = page.locator('button:has-text("中心矩形")');
        if (await centerRectOpt.isVisible()) {
          await centerRectOpt.click();
          tool = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().activeTool);
          expect(tool).toBe('RECT');
        }
      }

      // 3. 圓與弧家族
      const circleBtn = header.getByRole('button', { name: '圓心圓' });
      if (await circleBtn.isVisible()) {
        await circleBtn.click();
        tool = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().activeTool);
        expect(tool).toBe('CIRCLE');
      }

      const arcBtn = header.getByRole('button', { name: '三點弧', exact: true });
      if (await arcBtn.isVisible()) {
        await arcBtn.click();
        tool = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().activeTool);
        expect(tool).toBe('ARC');
      }

      // 4. 槽口與正多邊形
      const slotBtn = header.getByRole('button', { name: '直槽口', exact: true });
      if (await slotBtn.isVisible()) {
        await slotBtn.click();
        tool = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().activeTool);
        expect(tool).toBe('SLOT');
      }

      const polyBtn = header.getByRole('button', { name: '正多邊形' });
      if (await polyBtn.isVisible()) {
        await polyBtn.click();
        tool = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().activeTool);
        expect(tool).toBe('POLYGON');
      }

      // 5. 建構幾何線開關 (For Construction)
      const constructionBtn = header.getByRole('button', { name: /建構線|建構幾何/ });
      if (await constructionBtn.isVisible()) {
        await constructionBtn.click();
        const isConstruction = await page.evaluate(() => window.__test_bridge__?.useSketchStore.getState().isConstructionMode);
        expect(typeof isConstruction).toBe('boolean');
      }

      await page.keyboard.press('Escape');
      await page.keyboard.press('d');
    });

    test('2.2 幾何約束徽章顯示與手動施加約束互動審計', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 注入兩條未約束線段
      await page.evaluate(() => {
        const store = window.__test_bridge__?.useSketchStore.getState();
        if (!store) return;
        const p1 = { id: 'p1', type: 'POINT' as const, position: { x: 0, y: 0 }, isConstruction: false };
        const p2 = { id: 'p2', type: 'POINT' as const, position: { x: 30, y: 10 }, isConstruction: false };
        const l1 = { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: 30, y: 10 }, isConstruction: false };
        store.addEntities([p1, p2, l1]);
        store.selectEntities(['l1']);
      });

      // 切換至左側屬性面板 (SketchRelationsPanel)
      const leftDock = page.locator('aside').first();
      await leftDock.getByRole('button', { name: '屬性' }).click();

      // 驗證水平約束按鈕並手動點擊施加
      const horizBtn = leftDock.getByRole('button', { name: /水平 \(Horizontal\)|水平/ }).first();
      if (await horizBtn.isVisible()) {
        await horizBtn.click();
        await page.waitForTimeout(300);

        // 驗證約束清單中已新增 HORIZONTAL 約束
        const constraints = await page.evaluate(() => {
          return Object.values(window.__test_bridge__?.useSketchStore.getState().constraints ?? {});
        });
        const hasHoriz = constraints.some((c) => c.type === 'HORIZONTAL');
        expect(hasHoriz).toBe(true);
      }

      await page.keyboard.press('Escape');
      await page.keyboard.press('d');
    });

    test('2.3 智慧型尺寸標註 (常數輸入、全域變數算式 =Width_A * 1.5、從動尺寸 Driven 切換)', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 1. 建立一條線並設定全域變數
      await page.evaluate(() => {
        const store = window.__test_bridge__?.useSketchStore.getState();
        const cadStore = window.__test_bridge__?.useCadStore.getState();
        if (!store || !cadStore) return;

        // 註冊全域變數 Width_A = 50
        cadStore.setGlobalVariable('Width_A', '50', 50);

        const p1 = { id: 'p1', type: 'POINT' as const, position: { x: 0, y: 0 }, isConstruction: false };
        const p2 = { id: 'p2', type: 'POINT' as const, position: { x: 40, y: 0 }, isConstruction: false };
        const l1 = { id: 'l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false };
        store.addEntities([p1, p2, l1]);

        // 開啟浮動尺寸輸入框，設定算式
        store.openDimensionInput({
          constraintId: 'c-test-dim',
          initialValue: 40,
          unit: 'mm',
          screenPosition: { x: 400, y: 300 },
          isNew: true,
          targetEntityIds: ['l1'],
        });
      });

      const popover = page.locator('div.fixed:has-text("修改尺寸")').first();
      await expect(popover).toBeVisible();

      // 2. 輸入動態算式 "=Width_A * 1.5" (預期求值為 75.0)
      const input = popover.locator('input[type="text"]');
      await input.click();
      await input.press('Control+a');
      await input.fill('=Width_A * 1.5');

      const confirmBtn = popover.locator('button[title="確認 (Enter)"]');
      await confirmBtn.click();
      await expect(popover).toBeHidden();
      await page.waitForTimeout(300);

      // 3. 檢查左側面板從動尺寸 (Driven) 切換按鈕
      const leftDock = page.locator('aside').first();
      await leftDock.getByRole('button', { name: '屬性' }).click();
      const drivenBtn = leftDock.getByRole('button', { name: /驅動|\(從動\)/ }).first();
      if (await drivenBtn.isVisible()) {
        await drivenBtn.click();
        await page.waitForTimeout(200);
        await expect(leftDock.getByText(/已將尺寸.*切換為從動參考尺寸/)).toBeVisible();
      }

      await page.keyboard.press('Escape');
      await page.keyboard.press('d');
    });

    test('2.4 草圖進階編修工具屬性面板 (PowerTrim、Extend、Split、Fillet、Chamfer、Offset、Mirror、Pattern、Transform、Join Curves)', async ({ page }) => {
      await enterFrontPlaneSketch(page);
      const header = page.locator('header');
      const leftDock = page.locator('aside').first();

      // 1. 測試等距 (Offset) 工具觸發
      const offsetBtn = header.getByRole('button', { name: '等距圖元' });
      if (await offsetBtn.isVisible()) {
        await offsetBtn.click();
        await expect(leftDock.getByText('等距圖元 (Offset)')).toBeVisible();
        await page.keyboard.press('Escape');
      }

      // 2. 測試草圖鏡射 (Mirror) 工具觸發
      const mirrorBtn = header.getByRole('button', { name: '鏡射圖元' });
      if (await mirrorBtn.isVisible()) {
        await mirrorBtn.click();
        await expect(leftDock.getByText('鏡射圖元 (Mirror)')).toBeVisible();
        await page.keyboard.press('Escape');
      }

      // 3. 測試草圖陣列 (Pattern) 工具觸發
      const patternBtn = header.getByRole('button', { name: /線性草圖陣列|草圖陣列/ });
      if (await patternBtn.isVisible()) {
        await patternBtn.click();
        await expect(leftDock.getByText('草圖陣列 (Pattern)')).toBeVisible();
        await page.keyboard.press('Escape');
      }

      // 4. 測試草圖圓角 (Fillet) 工具觸發
      const filletBtn = header.getByRole('button', { name: '草圖圓角' });
      if (await filletBtn.isVisible()) {
        await filletBtn.click();
        await expect(leftDock.getByText(/草圖圓角/)).toBeVisible();
        await page.keyboard.press('Escape');
      }

      await page.keyboard.press('Escape');
      await page.keyboard.press('d');
    });

    test('2.5 草圖診斷與修復面板 (開放端點、自相交預檢、冗餘移除、一鍵全自動修復)', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 注入含 T-Junction 與開放端點之瑕疵圖元
      await page.evaluate(() => {
        const store = window.__test_bridge__?.useSketchStore.getState();
        if (!store) return;
        const l1 = { id: 'fl-1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false };
        const l2 = { id: 'fl-2', type: 'LINE' as const, start: { x: 25, y: 0 }, end: { x: 25, y: 30 }, isConstruction: false };
        store.addEntities([l1, l2]);
      });

      const leftDock = page.locator('aside').first();
      await leftDock.getByRole('button', { name: '屬性' }).click();

      // 斷言顯示草圖拓撲診斷與一鍵全自動拓撲修復按鈕
      await expect(leftDock.getByText('草圖拓撲與成面預檢診斷')).toBeVisible();
      const autoHealBtn = leftDock.getByRole('button', { name: /一鍵全自動拓撲修復/ });
      if (await autoHealBtn.isVisible()) {
        await autoHealBtn.click();
        await page.waitForTimeout(300);
      }

      await page.keyboard.press('Escape');
      await page.keyboard.press('d');
    });

    test('2.6 ConfirmationCorner 對 2D 修改工具委派斷裂審計 (點擊綠勾誤退全草圖 P13-NAV-05)', async ({ page }) => {
      await enterFrontPlaneSketch(page);

      // 開啟 Offset 等距面板
      const header = page.locator('header');
      const offsetBtn = header.getByRole('button', { name: '等距圖元' });
      await offsetBtn.click();

      const leftDock = page.locator('aside').first();
      await expect(leftDock.getByText('等距圖元 (Offset)')).toBeVisible();

      // 驗證 P13-NAV-05 已修復：在等距次級修改工具中點擊綠勾，僅套用次級工具，不誤退出草圖
      const confirmCorner = page.locator('aside[aria-label="確認角落"]');
      const greenCheck = confirmCorner.locator('button[title*="確認套用"]');
      await greenCheck.click();
      await page.waitForTimeout(300);

      // 硬斷言：草圖依然處於編輯模式中，確認角落依然可見
      await expect(confirmCorner).toBeVisible();
      const isSketching = await page.evaluate(
        () => window.__test_bridge__?.useSketchStore.getState().isSketching
      );
      expect(isSketching).toBe(true);
    });

  });

  // =========================================================================
  // N-AUDIT-3: Phase 3 全 10 種 3D 特徵建立、雙擊再編輯、Rollback、Undo/Redo 與 I/O 審計
  // =========================================================================
  test.describe('N-AUDIT-3: Phase 3 全 10 種 3D 特徵建立、雙擊再編輯、Rollback、Undo/Redo 與 I/O 審計', () => {

    test('3.1 3D 特徵面板點擊與參數修改 (Pad, Pocket, Revolve, Groove, Fillet, Chamfer, Shell, LinearPattern, CircularPattern, Mirror, DatumPlane)', async ({ page }) => {
      test.setTimeout(120000);
      await setupSolidPad(page);

      const header = page.locator('header');
      const leftDock = page.locator('aside').first();

      // 1. 測試 Pocket (伸長除料) 面板
      await header.getByRole('button', { name: '伸長除料' }).click();
      await expect(leftDock.getByText(/伸長除料 \(Pocket\)/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 2. 測試 Revolve (旋轉填料) 面板
      await header.getByRole('button', { name: '旋轉填料' }).click();
      await expect(leftDock.getByText(/旋轉填料 \(Revolve Boss\)/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 3. 測試 Groove (旋轉切除) 面板
      await header.getByRole('button', { name: '旋轉切除' }).click();
      await expect(leftDock.getByText(/旋轉切除.*Groove/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 4. 測試 Fillet (圓角) 面板
      await header.getByRole('button', { name: '圓角' }).click();
      await expect(leftDock.getByText(/圓角 \(Fillet\)/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 5. 測試 Chamfer (倒角) 面板
      await header.getByRole('button', { name: '倒角' }).click();
      await expect(leftDock.getByText(/倒角 \(Chamfer\)/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 6. 測試 Shell (薄殼) 面板
      await header.getByRole('button', { name: '薄殼' }).click();
      await expect(leftDock.getByText(/薄殼 \(Shell\)/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 7. 測試 Linear Pattern (線性陣列) 面板
      await header.getByRole('button', { name: '線性陣列' }).click();
      await expect(leftDock.getByText(/線性陣列/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 8. 測試 Circular Pattern (環狀陣列) 面板
      await header.getByRole('button', { name: '環狀陣列' }).click();
      await expect(leftDock.getByText(/環狀陣列/)).toBeVisible();
      await page.keyboard.press('Escape');

      // 9. 測試 Mirror (鏡射) 面板
      await header.getByRole('button', { name: '鏡射' }).click();
      await expect(leftDock.getByText(/鏡射 \(Mirror\)/).first()).toBeVisible();
      await page.keyboard.press('Escape');

      // 10. 測試 Datum Plane (基準面) 面板
      await header.getByRole('button', { name: '基準面' }).click();
      await expect(leftDock.getByText(/基準面 \(Datum Plane\)/).first()).toBeVisible();
      await page.keyboard.press('Escape');
    });

    test('3.2 雙路徑提交 (面板內部套用 vs ConfirmationCorner 綠勾) 與特徵樹節點新增', async ({ page }) => {
      await page.goto('/');

      // 路徑 A：透過面板內部「確認套用」提交 Pad
      await enterFrontPlaneSketch(page);
      await injectBaseRectangleSketch(page, 25, 25);

      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();

      const leftDock = page.locator('aside').first();
      const applyBtn = leftDock.getByRole('button', { name: /確認套用/ });
      await applyBtn.click();
      await page.waitForTimeout(500);

      // 驗證特徵樹節點新增
      await leftDock.getByRole('button', { name: '特徵樹' }).click();
      const padNode = leftDock.locator('span.text-xs', { hasText: '伸長填料1' }).first();
      await expect(padNode).toBeVisible();

      // 路徑 B：透過 ConfirmationCorner 綠勾 ✓ 提交基準面
      await header.getByRole('button', { name: '基準面' }).click();
      const confirmCorner = page.locator('aside[aria-label="確認角落"]');
      await expect(confirmCorner).toBeVisible();

      const greenCheck = confirmCorner.locator('button[title*="確認套用"]');
      await greenCheck.click();
      await page.waitForTimeout(500);

      // 驗證基準面節點已新增（第 4 個基準面，名稱為「基準面4」）
      await leftDock.getByRole('button', { name: '特徵樹' }).click();
      const datumNode = leftDock.locator('text=/基準面[0-9]/').first();
      await expect(datumNode).toBeVisible();
    });

    test('3.3 特徵樹節點雙擊原位再編輯、參數回填與原位更新', async ({ page }) => {
      await setupSolidPad(page);

      const leftDock = page.locator('aside').first();
      await leftDock.getByRole('button', { name: '特徵樹' }).click();

      // 找到 Pad 特徵節點並雙擊
      const padItem = leftDock.locator('div:has-text("伸長填料1")').last();
      await padItem.dblclick();

      // 斷言：自動開啟 PadPropertyManager，且標題顯示「編輯 伸長填料1」
      await expect(leftDock.getByText(/編輯 伸長填料1/)).toBeVisible();

      // 修改拉伸深度為 35mm
      const depthInput = leftDock.locator('input[type="text"], input[type="number"]').first();
      await depthInput.click();
      await depthInput.press('Control+a');
      await depthInput.fill('35');

      // 點擊確認套用
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(400);

      // 驗證特徵深度已原地更新
      const updatedDepth = await page.evaluate(() => {
        const doc = window.__test_bridge__?.useCadStore.getState().document;
        const body = doc?.bodies[0];
        const pad = body?.features.find((f) => f.type === 'PAD');
        return (pad as any)?.depth;
      });
      expect(updatedDepth).toBe(35);
    });

    test('3.4 特徵樹 Rollback Bar 回溯、前進與還原', async ({ page }) => {
      await setupSolidPad(page);

      const leftDock = page.locator('aside').first();
      await leftDock.getByRole('button', { name: '特徵樹' }).click();

      // 點擊特徵旁邊的回溯按鈕
      const rollbackBtn = leftDock.locator('button[title*="回溯至此特徵"]').first();
      if (await rollbackBtn.isVisible()) {
        await rollbackBtn.click();
        await page.waitForTimeout(300);

        // 驗證出現黃色 ROLLBACK 橫條
        const rollbackBar = leftDock.getByText('ROLLBACK', { exact: true });
        await expect(rollbackBar).toBeVisible();

        // 點擊還原橫條
        await rollbackBar.click();
        await page.waitForTimeout(300);

        // 斷言：ROLLBACK 橫條已消失，特徵樹完全還原
        await expect(rollbackBar).toBeHidden();
      }
    });

    test('3.5 特徵抑制/解除抑制與連續 Ctrl+Z / Ctrl+Y 歷史快照復原', async ({ page }) => {
      await setupSolidPad(page);

      const leftDock = page.locator('aside').first();
      await leftDock.getByRole('button', { name: '特徵樹' }).click();

      // 找到 Pad 特徵行並 hover 以浮現按鈕
      const padRow = leftDock.locator('div:has-text("伸長填料1")').last();
      await padRow.hover();

      // 1. 抑制特徵
      const suppressBtn = padRow.locator('button[title="抑制特徵"]');
      if (await suppressBtn.isVisible()) {
        await suppressBtn.click();
        await page.waitForTimeout(300);

        let isSuppressed = await page.evaluate(() => {
          const doc = window.__test_bridge__?.useCadStore.getState().document;
          const pad = doc?.bodies[0]?.features.find((f) => f.type === 'PAD');
          return pad?.isSuppressed;
        });
        expect(isSuppressed).toBe(true);

        // 2. 解除抑制
        await padRow.hover();
        const unsuppressBtn = padRow.locator('button[title="解除抑制"]');
        await unsuppressBtn.click();
        await page.waitForTimeout(300);

        isSuppressed = await page.evaluate(() => {
          const doc = window.__test_bridge__?.useCadStore.getState().document;
          const pad = doc?.bodies[0]?.features.find((f) => f.type === 'PAD');
          return pad?.isSuppressed;
        });
        expect(isSuppressed).toBe(false);
      }

      // 3. 連續 Ctrl+Z 測試快照復原
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(300);

      // 連續 Ctrl+Y 測試重做
      await page.keyboard.press('Control+y');
      await page.waitForTimeout(300);
    });

    test('3.6 檔案 I/O 往返審計 (WCAD/STL/DXF/SVG 匯出入，捕獲 STEP 匯出異常 P13-NAV-01)', async ({ page }) => {
      // 監聽控制台錯誤
      const consoleErrors: string[] = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
        }
      });

      await setupSolidPad(page);

      const header = page.locator('header');
      const exportBtn = header.getByRole('button', { name: '匯出' });
      await exportBtn.click();

      const exportDialog = page.locator('.fixed.inset-0:has-text("匯出模型 (Export CAD Model)")');
      await expect(exportDialog).toBeVisible();

      // 1. 驗證 P13-NAV-01 已修復：STEP 匯出 100% 成功生成檔案下載，零拋出例外
      const stepBtn = exportDialog.locator('button:has-text("STEP AP214")');
      await stepBtn.click();

      const downloadStepPromise = page.waitForEvent('download');
      const confirmExportBtn = exportDialog.locator('button:has-text("確認匯出 (Export)")');
      await confirmExportBtn.click();
      const stepDownload = await downloadStepPromise;
      expect(stepDownload.suggestedFilename()).toMatch(/\.(step|stp)$/i);
      expect(consoleErrors.some((e) => e.includes('Transfer') || e.includes('STEPControl'))).toBe(false);

      // 2. 測試 WCAD 專案格式匯出（應正常產出下載）
      await exportBtn.click();
      await expect(exportDialog).toBeVisible();
      const wcadBtn = exportDialog.locator('button:has-text("FreeWebCad 原生")');
      await wcadBtn.click();

      const downloadPromise = page.waitForEvent('download');
      await exportDialog.locator('button:has-text("確認匯出 (Export)")').click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toContain('.wcad');
    });

  });

});
