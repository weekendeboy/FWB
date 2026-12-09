/**
 * 15200-1060304 (3/3 橡膠上蓋) 100% 全 UI 操作模擬 Playwright E2E 測試
 * File: FreeWebCad/e2e/exam-304-3-3-rubber-cap.spec.ts
 *
 * 嚴格對齊工程圖、使用者繪製流程圖與標準檔 d:\繪圖測試\AI繪圖\304-3-3.stp：
 * 1. 前基準面草圖 1 (Ø128 / Ø140 / Ø154 凸緣 R77, H=62, 凸緣高 19..22, 共線外錐) + 旋轉填料 360° (REVOLVE)
 * 2. 頂面 (上基準面偏移 +62 mm) 草圖 2 (Ø56 中心圓) + 伸長除料 20 mm (POCKET)
 * 3. 頂面 (上基準面偏移 +62 mm) 草圖 3 (Ø14 偏心 28 mm 圓) + 伸長除料 20 mm (POCKET) + Y 軸 4× 環狀陣列 (CIRCULAR_PATTERN)
 * 4. 頂面外緣 3D 圓角 R10 (FILLET)
 * 5. 雙開口面 3D 薄殼 3 mm 向內 (THICK_SOLID，同時移除底面 Y=0 與槽底面 Y=42)
 * 6. 前基準面草圖 4 (詳圖 A 2:1 雙密封齒：45° / 3 / 15° / 45° / 15° / 8) + 旋轉填料 360° (REVOLVE)
 * 7. 雙重 STEP 驗收閘門：與標準 304-3-3.stp 比對（solids=1, bbox=154×154×62, faces≈32, 體積<=2%）＋ 開新檔重讀閉環驗證
 */

import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  sketch2DToCanvasScreen,
  clickSketch2D,
  clickWorld3D,
  orbitViewportUI,
  zoomViewportByWheel,
  enterSketchOnDatumPlaneUI,
  selectSketchRibbonToolUI,
  placeSmartDimensionUI,
  addSketchRelationViaUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  type Point2D,
} from './helpers/fullUiCadHelper';

const TRUTH_STEP_CANDIDATES = [
  'd:/繪圖測試/AI繪圖/304/304-3-3.stp',
  'd:/繪圖測試/AI繪圖/304-3-3.stp',
];
const TRUTH_STEP_PATH =
  TRUTH_STEP_CANDIDATES.find((p) => fs.existsSync(p)) ?? TRUTH_STEP_CANDIDATES[0];
const SCREENSHOT_SUBDIR = 'test-results/304';

/**
 * 將滑鼠游標移至指定草圖 2D 座標上，對準游標滾輪縮放 (Zoom to cursor)
 */
async function zoomAtSketch2D(page: Page, target: Point2D, deltaY: number): Promise<void> {
  const scr = await sketch2DToCanvasScreen(page, target.x, target.y);
  await page.mouse.move(scr.clientX, scr.clientY, { steps: 3 });
  await page.waitForTimeout(40);
  await page.mouse.wheel(0, deltaY);
  await page.waitForTimeout(120);
}

/**
 * 透過 Ctrl + 中鍵拖曳平移視埠，將指定草圖 2D 點對齊畫布中央
 */
async function panSketchToCenterUI(page: Page, target: Point2D): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('無法取得視埠 Canvas BoundingBox');

  const scr = await sketch2DToCanvasScreen(page, target.x, target.y);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const dx = cx - scr.clientX;
  const dy = cy - scr.clientY;
  if (Math.hypot(dx, dy) < 10) return;

  await page.mouse.move(cx, cy);
  await page.keyboard.down('Control');
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx + dx, cy + dy, { steps: 10 });
  await page.mouse.up({ button: 'middle' });
  await page.keyboard.up('Control');
  await page.waitForTimeout(120);
}

/**
 * 自動調整縮放與平移，使指定矩形範圍完整落入畫布中央安全區 (避免被工具列遮擋)
 */
async function frameSketchBoxUI(
  page: Page,
  minPt: Point2D,
  maxPt: Point2D,
  fillRatio = 0.58
): Promise<void> {
  const center: Point2D = {
    x: (minPt.x + maxPt.x) / 2,
    y: (minPt.y + maxPt.y) / 2,
  };
  await panSketchToCenterUI(page, center);

  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) throw new Error('無法取得視埠 Canvas BoundingBox');

  for (let i = 0; i < 6; i++) {
    const sMin = await sketch2DToCanvasScreen(page, minPt.x, minPt.y);
    const sMax = await sketch2DToCanvasScreen(page, maxPt.x, maxPt.y);
    const spanPxX = Math.abs(sMax.clientX - sMin.clientX);
    const spanPxY = Math.abs(sMax.clientY - sMin.clientY);
    const ratio = Math.max(spanPxX / box.width, spanPxY / box.height);
    if (ratio >= fillRatio * 0.65 && ratio <= fillRatio * 1.15) {
      break;
    }
    const delta = ratio > fillRatio ? -240 : 220;
    await zoomViewportByWheel(page, delta);
    await panSketchToCenterUI(page, center);
  }
  await waitForCameraStable(page);
}

/**
 * 確保兩點間之螢幕距離大於 minPx，避免小尺寸特徵被鎖點半徑吸扁
 */
async function ensureMinScreenSpan(
  page: Page,
  p1: Point2D,
  p2: Point2D,
  focus: Point2D,
  minPx = 28
): Promise<void> {
  await panSketchToCenterUI(page, focus);
  for (let i = 0; i < 8; i++) {
    const s1 = await sketch2DToCanvasScreen(page, p1.x, p1.y);
    const s2 = await sketch2DToCanvasScreen(page, p2.x, p2.y);
    const dist = Math.hypot(s2.clientX - s1.clientX, s2.clientY - s1.clientY);
    if (dist >= minPx) {
      return;
    }
    await zoomAtSketch2D(page, focus, 260);
  }
}

/**
 * 切換草圖工具列「建構線」模式開關
 */
async function setConstructionModeUI(page: Page, enabled: boolean): Promise<void> {
  const header = page.locator('header');
  const btn = header.getByRole('button', { name: '建構線', exact: true });
  const isAlreadyActive = await page.evaluate(() => {
    return Boolean(window.__test_bridge__?.useSketchStore.getState().isConstructionMode);
  });
  if (isAlreadyActive !== enabled) {
    const hasSelected = await page.evaluate(() => {
      return (window.__test_bridge__?.useSketchStore.getState().selectedEntityIds.length ?? 0) > 0;
    });
    if (hasSelected) {
      // 若尚有選取中的圖元，點擊「建構線」會切換圖元屬性而非全域建構模式，先以 Esc 清除選取
      await page.keyboard.press('Escape');
      await page.waitForTimeout(30);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(40);
    }
    await btn.click();
    await page.waitForTimeout(50);
  }
  const finalActive = await page.evaluate(() => {
    return Boolean(window.__test_bridge__?.useSketchStore.getState().isConstructionMode);
  });
  expect(finalActive).toBe(enabled);
}

test.describe('15200-1060304 (3/3 橡膠上蓋) 全 UI 模擬 E2E 測試', () => {
  test('完整全 UI 繪製橡膠上蓋 (304-3-3) 並執行雙重 STEP 驗收與開新檔重讀', async ({ page }) => {
    test.setTimeout(300_000);
    const errorMonitor = attachCadErrorMonitor(page);

    // 0.1 唯讀解析標準 .step Ground Truth 拓撲與包圍盒
    const truthContent = fs.readFileSync(TRUTH_STEP_PATH, 'utf-8');
    const truthReport = inspectStepFileContent(truthContent);
    console.log('[TRUTH-304-3-3]', JSON.stringify(truthReport));
    expect(truthReport.solids).toBe(1);

    await page.goto('/');
    await expect(page.locator('#root')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController));
    // 等待 OpenCASCADE WASM 幾何核心初始化完成
    await page.waitForFunction(
      () => {
        const msg = window.__test_bridge__?.useUIStore.getState().statusMessage ?? '';
        return msg.includes('幾何核心已就緒') || msg.includes('待命');
      },
      undefined,
      { timeout: 60000 }
    );

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 0.2 透過 OpenFileDialog 唯讀取得標準 .step OCCT 體積基準後立即開新空白文件（嚴禁留作建模基底）
    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const preloadOpenDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(preloadOpenDialog).toBeVisible();
    await preloadOpenDialog.locator('input[type="file"]').setInputFiles(TRUTH_STEP_PATH);
    await preloadOpenDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(preloadOpenDialog).toBeHidden({ timeout: 20000 });
    await waitForCadAndSolverIdle(page, 30000);

    const truthHealth = await getSolidHealthSnapshot(page);
    const truthVolume = truthHealth.volume;
    console.log('[TRUTH-304-3-3-HEALTH]', JSON.stringify({
      volume: truthVolume,
      bbox: truthHealth.boundingBox,
    }));
    expect(truthVolume).toBeGreaterThan(100_000);

    // 立即新建空白文件清空狀態
    await header.getByTestId('btn-new-document').click();
    await waitForCadAndSolverIdle(page);
    const clearedHealth = await getSolidHealthSnapshot(page);
    expect(clearedHealth.payloadCount).toBe(0);

    // =========================================================================
    // Step 1: 草圖 1 (前基準面旋轉截面) + 旋轉填料 360°
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, { x: -12, y: -14 }, { x: 86, y: 74 });

    // 1.1 繪製 Y 軸中心建構線 (0, -8) -> (0, 68)
    await setConstructionModeUI(page, true);
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 0, -8);
    await clickSketch2D(page, 0, 68);
    await page.keyboard.press('Escape');
    await setConstructionModeUI(page, false);

    // 1.2 繪製外輪廓閉合截面（於凸緣 3 mm 段放大視埠防止鎖點吸扁）
    const pFlangeBotOut = { x: 77, y: 19 };
    const pFlangeTopOut = { x: 77, y: 22 };
    const pFlangeBotIn = { x: 68.1613, y: 19 };
    const pFlangeTopIn = { x: 67.871, y: 22 };

    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 0, 0);
    await clickSketch2D(page, 70, 0);
    await clickSketch2D(page, pFlangeBotIn.x, pFlangeBotIn.y);
    await clickSketch2D(page, pFlangeBotOut.x, pFlangeBotOut.y);

    // 繪製 3 mm 凸緣垂直段前確保螢幕間距 >= 32 px
    await ensureMinScreenSpan(page, pFlangeBotOut, pFlangeTopOut, { x: 73, y: 20.5 }, 32);
    await clickSketch2D(page, pFlangeTopOut.x, pFlangeTopOut.y);
    await clickSketch2D(page, pFlangeTopIn.x, pFlangeTopIn.y);

    // 拉遠回整圖安全視區完成上部頂邊與中心軸閉合
    await frameSketchBoxUI(page, { x: -12, y: -14 }, { x: 86, y: 74 });
    await clickSketch2D(page, 64, 62);
    await clickSketch2D(page, 0, 62);
    await clickSketch2D(page, 0, 0);
    await page.keyboard.press('Escape');

    // 1.3 套用下斜邊與上斜邊共線約束
    await addSketchRelationViaUI(
      page,
      [
        { x: 69.0806, y: 9.5 },
        { x: 65.9355, y: 42 },
      ],
      '共線'
    );

    // 1.4 智慧型尺寸標註 (70, 64, 62, 77, 19, 3)
    await placeSmartDimensionUI(page, [{ x: 35, y: 0 }], { x: 35, y: -10 }, '70');
    await placeSmartDimensionUI(page, [{ x: 32, y: 62 }], { x: 32, y: 70 }, '64');
    await placeSmartDimensionUI(page, [{ x: 0, y: 31 }], { x: -14, y: 31 }, '62');
    await placeSmartDimensionUI(
      page,
      [
        { x: 77, y: 20.5 },
        { x: 0, y: 31 },
      ],
      { x: 40, y: -18 },
      '77'
    );
    await placeSmartDimensionUI(
      page,
      [
        { x: 72.5, y: 19 },
        { x: 35, y: 0 },
      ],
      { x: 84, y: 9.5 },
      '19'
    );
    await ensureMinScreenSpan(page, pFlangeBotOut, pFlangeTopOut, { x: 73, y: 20.5 }, 32);
    await placeSmartDimensionUI(
      page,
      [
        { x: 72.5, y: 19 },
        { x: 72.5, y: 22 },
      ],
      { x: 86, y: 20.5 },
      '3'
    );
    await frameSketchBoxUI(page, { x: -12, y: -14 }, { x: 86, y: 74 });

    await saveStepScreenshot(page, '304-3-3-step1-sketch1.png', SCREENSHOT_SUBDIR);
    await confirmSketchViaUI(page);

    // 1.5 執行旋轉填料 360° (axis-y)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉填料' }).click();
    await expect(leftDock).toContainText(/旋轉填料|Revolve/);
    await leftDock.locator('select').nth(1).selectOption('axis-y');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const afterRevolve1Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '304-3-3-step1-revolve1.png', SCREENSHOT_SUBDIR);
    expect(afterRevolve1Health.featureErrors).toEqual({});
    expect(afterRevolve1Health.boundingBox).not.toBeNull();
    expect(afterRevolve1Health.boundingBox!.spanX).toBeCloseTo(154.0, 0);
    expect(afterRevolve1Health.boundingBox!.spanY).toBeCloseTo(62.0, 0);
    expect(afterRevolve1Health.boundingBox!.spanZ).toBeCloseTo(154.0, 0);

    // =========================================================================
    // Step 2: 草圖 2 (頂面 Y=62, Ø56) + 伸長除料 20 mm
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await header.getByLabel('草圖附著偏移').fill('62');
    await waitForCameraStable(page);
    await zoomViewportByWheel(page, -260);
    await waitForCameraStable(page);

    await selectSketchRibbonToolUI(page, '圓形');
    await clickSketch2D(page, 0, 0);
    await clickSketch2D(page, 28, 0);
    await placeSmartDimensionUI(page, [{ x: 28, y: 0 }], { x: 38, y: 20 }, '56');

    await saveStepScreenshot(page, '304-3-3-step2-sketch2.png', SCREENSHOT_SUBDIR);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料' }).click();
    await expect(leftDock).toContainText(/伸長除料|Pocket/);
    await leftDock.locator('input[type="text"]').first().fill('20');
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const afterPocket1Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '304-3-3-step2-pocket1.png', SCREENSHOT_SUBDIR);
    expect(afterPocket1Health.featureErrors).toEqual({});
    expect(afterPocket1Health.volume).toBeLessThan(afterRevolve1Health.volume);

    // =========================================================================
    // Step 3: 草圖 3 (頂面 Y=62, Ø14 @ (-28, 0)) + 伸長除料 20 mm + 4× 環狀陣列
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await header.getByLabel('草圖附著偏移').fill('62');
    await waitForCameraStable(page);
    await zoomViewportByWheel(page, -240);
    await waitForCameraStable(page);

    await selectSketchRibbonToolUI(page, '圓形');
    await clickSketch2D(page, -28, 0);
    await clickSketch2D(page, -21, 0);
    await placeSmartDimensionUI(page, [{ x: -21, y: 0 }], { x: -16, y: 14 }, '14');
    await placeSmartDimensionUI(
      page,
      [
        { x: -28, y: 0 },
        { x: 0, y: 0 },
      ],
      { x: -14, y: -16 },
      '28'
    );
    await addSketchRelationViaUI(
      page,
      [
        { x: -28, y: 0 },
        { x: 0, y: 0 },
      ],
      '水平'
    );

    await saveStepScreenshot(page, '304-3-3-step3-sketch3.png', SCREENSHOT_SUBDIR);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料' }).click();
    await leftDock.locator('input[type="text"]').first().fill('20');
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const afterPocket2Health = await getSolidHealthSnapshot(page);
    expect(afterPocket2Health.featureErrors).toEqual({});
    expect(afterPocket2Health.volume).toBeLessThan(afterPocket1Health.volume);

    // 3.2 環狀陣列 4× 繞 Y 軸（先切換 特徵 作用域與軸向/實例數，再勾選伸長除料2）
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '環狀陣列' }).click();
    await expect(leftDock).toContainText(/環狀陣列|Circular Pattern/);

    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    await leftDock.getByRole('button', { name: 'Y 軸', exact: true }).click();
    await leftDock.locator('input[type="number"]').first().fill('4');
    await leftDock.locator('label:has-text("伸長除料2") input[type="checkbox"]').check();
    await waitForCadAndSolverIdle(page);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const afterPatternHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '304-3-3-step3-pattern.png', SCREENSHOT_SUBDIR);
    expect(afterPatternHealth.featureErrors).toEqual({});
    expect(afterPatternHealth.volume).toBeLessThan(afterPocket2Health.volume);

    // =========================================================================
    // Step 4: 頂面外緣 3D 圓角 R10 (FILLET)
    // =========================================================================
    await page.keyboard.press('Control+7');
    await waitForCameraStable(page);
    await zoomViewportByWheel(page, -180);
    await waitForCameraStable(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角' }).click();
    await expect(leftDock).toContainText(/圓角|Fillet/);
    await leftDock.locator('input[type="text"]').first().fill('10');

    // 點選頂面外圓緣 (R=64 @ Y=62, 45° 對角避開 X=0 / Z=0 基準面)
    await clickWorld3D(page, 45.2548, 62, 45.2548);
    await waitForCadAndSolverIdle(page);
    await expect(leftDock).not.toContainText('0 項已選取');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const afterFilletHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '304-3-3-step4-fillet10.png', SCREENSHOT_SUBDIR);
    expect(afterFilletHealth.featureErrors).toEqual({});
    expect(afterFilletHealth.volume).toBeLessThan(afterPatternHealth.volume);

    // =========================================================================
    // Step 5: 雙開口面 3D 薄殼 3 mm 向內 (THICK_SOLID)
    // =========================================================================
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '薄殼' }).click();
    await expect(leftDock).toContainText(/薄殼|Shell/);
    await leftDock.locator('input[placeholder*="1.0"]').first().fill('3');

    // 5.1 選取第 1 個開口面：槽底面 Y=42 (於等角視角俯看孔底, 避開 X=0/Z=0)
    await orbitViewportUI(page, 0, -90);
    await waitForCameraStable(page);
    await clickWorld3D(page, 14, 42, 14);
    await waitForCadAndSolverIdle(page);
    await expect(leftDock).toContainText('1 個已選取');

    // 5.2 繼續朝同一俯仰方向翻轉至底部朝向鏡頭，選取第 2 個開口面：底面 Y=0 (避開 X=0/Z=0)
    await orbitViewportUI(page, 0, -340);
    await waitForCameraStable(page);
    await clickWorld3D(page, 35, 0, 35);
    await waitForCadAndSolverIdle(page);
    await expect(leftDock).toContainText('2 個已選取');

    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const afterShellHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '304-3-3-step5-shell3.png', SCREENSHOT_SUBDIR);
    expect(afterShellHealth.featureErrors).toEqual({});
    expect(afterShellHealth.volume).toBeLessThan(afterFilletHealth.volume);
    expect(afterShellHealth.volume).toBeLessThan(135_000);
    console.log('[AFTER-SHELL-VOLUME]', afterShellHealth.volume);

    // =========================================================================
    // Step 6: 草圖 4 (詳圖 A 2:1 雙密封齒) + 旋轉填料 360°
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, { x: -10, y: -12 }, { x: 92, y: 72 });

    // 6.1 繪製水平參考建構線 (70, 0) -> (86, 0)（起點即為 (70,0) 端點，點擊 (70,0) 必優先命中端點而非線段本體；中點 (78,0) 亦遠離 (73.8,0)）
    await setConstructionModeUI(page, true);
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 70, 0);
    await clickSketch2D(page, 86, 0);
    await page.keyboard.press('Escape');
    await addSketchRelationViaUI(page, [{ x: 86, y: 0 }, { x: 0, y: 0 }], '水平');

    // 繪製外錐母線建構線：頂點暫點於 (52, 62) 故意拉開角度避免 Auto-Constrain 誤加垂直 (V) 約束，再以尺寸 64/62 拉回精確位置
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 70, 0);
    await clickSketch2D(page, 52, 62);
    await page.keyboard.press('Escape');
    await setConstructionModeUI(page, false);

    // 固定外錐母線定位 (70, 64, 62)
    await placeSmartDimensionUI(page, [{ x: 70, y: 0 }, { x: 0, y: 0 }], { x: 35, y: -12 }, '70');
    await placeSmartDimensionUI(page, [{ x: 52, y: 62 }, { x: 0, y: 0 }], { x: 32, y: 70 }, '64');
    await placeSmartDimensionUI(
      page,
      [
        { x: 64, y: 62 },
        { x: 0, y: 0 },
      ],
      { x: -16, y: 31 },
      '62'
    );

    // 6.2 對準 (70.5, 4) 高度放大視埠 (確保 3 mm >= 110 px，1.5 mm 內埋段 >= 54 px 不誤吸端點)
    await frameSketchBoxUI(page, { x: 67, y: -1 }, { x: 75, y: 9.5 }, 0.80);

    const p0 = { x: 70, y: 0 };
    const p1 = { x: 73, y: 3 };
    const p2 = { x: 69.6221, y: 3.9051 };
    const p3 = { x: 72.7679, y: 7.0509 };
    const p4 = { x: 69.2258, y: 8 };
    const p5 = { x: 67.7, y: 8 };
    const p6 = { x: 68.5, y: 0 };

    await ensureMinScreenSpan(page, p0, { x: 73, y: 0 }, { x: 70.5, y: 4 }, 110);

    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, p0.x, p0.y);
    await clickSketch2D(page, p1.x, p1.y);
    await clickSketch2D(page, p2.x, p2.y);
    await clickSketch2D(page, p3.x, p3.y);
    await clickSketch2D(page, p4.x, p4.y);
    await clickSketch2D(page, p5.x, p5.y);
    await clickSketch2D(page, p6.x, p6.y);
    await clickSketch2D(page, p0.x, p0.y);
    await page.keyboard.press('Escape');

    // 6.3 標註 3, 8 與 45° / 15° 角度（取線段 35% 處點擊避開端點與中點鎖點，並略過 Auto-Constrain 已加平行者）
    await placeSmartDimensionUI(page, [p0, p1], { x: 71.5, y: -1.4 }, '3');
    await placeSmartDimensionUI(page, [p4, p0], { x: 66.5, y: 4 }, '8');

    // 第一組齒角度 (45°, 15°) — 點擊 (73.8, 0) 穩定命中水平建構線 (66..86)
    await placeSmartDimensionUI(
      page,
      [
        { x: 73.8, y: 0 },
        { x: 71.05, y: 1.05 },
      ],
      { x: 72.2, y: 0.6 },
      '45'
    );
    await placeSmartDimensionUI(
      page,
      [
        { x: 71.82, y: 3.32 },
        { x: 73.8, y: 0 },
      ],
      { x: 73.2, y: 2.0 },
      '15'
    );

    // 若 Auto-Constrain 未自動對第二組齒加入 PARALLEL，才補標第二組 45° / 15°
    const parallelCount = await page.evaluate(() => {
      const constraints = Object.values(window.__test_bridge__?.useSketchStore.getState().constraints ?? {});
      return constraints.filter((c) => c.type === 'PARALLEL').length;
    });
    if (parallelCount < 1) {
      await placeSmartDimensionUI(
        page,
        [
          { x: 73.8, y: 0 },
          { x: 70.72, y: 5.01 },
        ],
        { x: 72.8, y: 4.5 },
        '45'
      );
    }
    if (parallelCount < 2) {
      await placeSmartDimensionUI(
        page,
        [
          { x: 71.53, y: 7.38 },
          { x: 73.8, y: 0 },
        ],
        { x: 73.5, y: 6.5 },
        '15'
      );
    }

    await saveStepScreenshot(page, '304-3-3-step6-sketch4.png', SCREENSHOT_SUBDIR);
    await confirmSketchViaUI(page);

    // 6.4 執行旋轉填料 360° (axis-y, mergeSolids=true)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉填料' }).click();
    await expect(leftDock).toContainText(/旋轉填料|Revolve/);
    await leftDock.locator('select').nth(1).selectOption('axis-y');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const finalHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '304-3-3-step6-final.png', SCREENSHOT_SUBDIR);
    expect(finalHealth.featureErrors).toEqual({});
    expect(finalHealth.volume).toBeGreaterThan(afterShellHealth.volume);

    // =========================================================================
    // Step 7: 雙重 STEP 驗收閘門
    // =========================================================================
    const exported = await exportStepViaUI(page, 'exam-304-3-3', SCREENSHOT_SUBDIR);
    expect(exported.byteLength).toBeGreaterThan(0);
    expect(exported.content).toContain('ISO-10303-21;');

    const stepReport = inspectStepFileContent(exported.content);
    console.log('[EXPORTED-304-3-3-STEP]', JSON.stringify(stepReport));
    console.log('[VOLUME-COMPARE]', JSON.stringify({
      modeledVolume: finalHealth.volume,
      truthVolume,
      relErrorPct: ((Math.abs(finalHealth.volume - truthVolume) / truthVolume) * 100).toFixed(3),
    }));

    // 閘門一：與標準 304-3-3.stp 幾何/拓撲比對
    expect(stepReport.solids).toBe(1);
    expect(Math.abs(stepReport.bbox.sortedSpans[0] - truthReport.bbox.sortedSpans[0])).toBeLessThanOrEqual(0.8);
    expect(Math.abs(stepReport.bbox.sortedSpans[1] - truthReport.bbox.sortedSpans[1])).toBeLessThanOrEqual(0.8);
    expect(Math.abs(stepReport.bbox.sortedSpans[2] - truthReport.bbox.sortedSpans[2])).toBeLessThanOrEqual(0.8);
    expect(Math.max(...stepReport.cartesian3dSpans)).toBeLessThanOrEqual(170);

    expect(Math.abs(finalHealth.volume - truthVolume) / truthVolume).toBeLessThanOrEqual(0.02);

    // 硬斷言：總面數與各類曲面數精準對齊標準檔 (faces === 32, planes === 6)，嚴禁於 Y=42 開口處殘留 0 厚度薄膜平面
    expect(stepReport.faces).toBe(32);
    expect(stepReport.planes).toBe(6);
    expect(stepReport.cylindricalSurfaces).toBe(17);
    expect(stepReport.conicalSurfaces).toBe(7);
    expect(stepReport.toroidalSurfaces).toBe(2);
    expect(stepReport.bsplineSurfaces).toBe(0);

    // 驗證中心通孔軸線 (X=0, Z=0) 在 Y=42 高度附近無任何三角網格覆蓋 (確認四葉草開口真正完全貫穿無薄膜)
    const centerBlockingTriangles = await page.evaluate(() => {
      const bridge = window.__test_bridge__;
      if (!bridge) return -1;
      const cadState = bridge.useCadStore.getState();
      const doc = cadState.document;
      const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
      const tipId = body?.tipFeatureId;
      const payloads = tipId
        ? cadState.meshPayloads.filter((p) => p.featureId === tipId)
        : cadState.meshPayloads;
      let hitCount = 0;
      for (const p of payloads) {
        const pos = p.facePositions;
        const idx = p.faceIndices;
        for (let i = 0; i < idx.length; i += 3) {
          const i0 = idx[i] * 3;
          const i1 = idx[i + 1] * 3;
          const i2 = idx[i + 2] * 3;
          const x0 = pos[i0], y0 = pos[i0 + 1], z0 = pos[i0 + 2];
          const x1 = pos[i1], y1 = pos[i1 + 1], z1 = pos[i1 + 2];
          const x2 = pos[i2], y2 = pos[i2 + 1], z2 = pos[i2 + 2];
          // 檢查位於 Y ≈ 42 (35..49) 的三角形是否在 XZ 平面包含中心點 (0, 0)
          if (Math.min(y0, y1, y2) > 49 || Math.max(y0, y1, y2) < 35) continue;
          const d0 = x0 * z1 - z0 * x1;
          const d1 = x1 * z2 - z1 * x2;
          const d2 = x2 * z0 - z2 * x0;
          const hasNeg = d0 < -1e-5 || d1 < -1e-5 || d2 < -1e-5;
          const hasPos = d0 > 1e-5 || d1 > 1e-5 || d2 > 1e-5;
          if (!(hasNeg && hasPos)) {
            hitCount++;
          }
        }
      }
      return hitCount;
    });
    expect(centerBlockingTriangles).toBe(0);

    // 7.1 匯出 FreeWebCad 原生專案檔 (.wcad)
    await header.getByRole('button', { name: '匯出' }).click();
    const wcadExportDialog = page.locator('div:has-text("匯出模型 (Export CAD Model)")').first();
    await expect(wcadExportDialog).toBeVisible();
    await wcadExportDialog.locator('input[placeholder*="輸入檔案名稱"]').fill('exam-304-3-3');
    await wcadExportDialog.locator('button:has-text("FreeWebCad 原生 (.wcad)")').click();
    const wcadDownloadPromise = page.waitForEvent('download', { timeout: 20000 });
    await wcadExportDialog.locator('button:has-text("確認匯出 (Export)")').click();
    const wcadDownload = await wcadDownloadPromise;
    const wcadFilePath = path.resolve(process.cwd(), SCREENSHOT_SUBDIR, 'exam-304-3-3.wcad');
    await wcadDownload.saveAs(wcadFilePath);
    await expect(wcadExportDialog).toBeHidden();
    const wcadSize = fs.statSync(wcadFilePath).size;
    expect(wcadSize).toBeGreaterThan(0);
    console.log('[EXPORTED-304-3-3-WCAD]', JSON.stringify({ filePath: wcadFilePath, byteLength: wcadSize }));

    // 閘門二：STEP 匯出 -> 開新檔 -> 重讀閉環驗證
    await header.getByTestId('btn-new-document').click();
    await waitForCadAndSolverIdle(page);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const openDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(openDialog).toBeVisible();
    await openDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await openDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(openDialog).toBeHidden({ timeout: 20000 });
    await waitForCadAndSolverIdle(page, 30000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    await page.keyboard.press('Control+7');
    await waitForCameraStable(page);
    await saveStepScreenshot(page, '304-3-3-step7-reimported.png', SCREENSHOT_SUBDIR);

    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    expect(reimportedHealth.boundingBox).not.toBeNull();
    expect(
      Math.abs(reimportedHealth.boundingBox!.spanX - finalHealth.boundingBox!.spanX)
    ).toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(reimportedHealth.boundingBox!.spanY - finalHealth.boundingBox!.spanY)
    ).toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(reimportedHealth.boundingBox!.spanZ - finalHealth.boundingBox!.spanZ)
    ).toBeLessThanOrEqual(0.5);

    expect(errorMonitor.pageErrors).toEqual([]);
  });
});
