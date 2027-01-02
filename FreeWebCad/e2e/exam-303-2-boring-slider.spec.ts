/**
 * 15200-1060303 (2/3 搪孔器滑塊) 100% 全 UI 操作模擬 Playwright E2E 測試
 * File: FreeWebCad/e2e/exam-303-2-boring-slider.spec.ts
 *
 * 嚴格對齊三階段標準 .step (303-2-1.stp / 303-2-2.stp / 303-2-3.stp) 與實操流程圖：
 * 1. [Stage 1] 上基準面 Ø82 (R41) × 寬 50 草圖 + PAD 50 mm -> 前基準面旋轉切除 GROOVE 360° (Ø20×30 + Ø22×3 雙 R1 + 60° 頂錐)
 * 2. [Stage 2] 後端平面 Z=-25 M12 螺紋孔 (Ø10.106) -> 3× 線性陣列 (-X, 間距 25) -> 頂面 Ø22×13 偏心孔 -> 右基準面單側燕尾槽 POCKET (MID_PLANE)
 * 3. [Stage 3] 燕尾槽 3D 鏡射 (前基準面 Z=0) -> 退刀槽底 4 邊 R0.3 3D 圓角 -> 右基準面 T 型槽 POCKET (MID_PLANE) -> X=+41 基準面 M4/Ø6×5 沉頭孔 -> T 型槽 8 邊 0.5×45° 倒角
 * 4. 雙重 STEP 驗收：對照 303-2-3.stp Ground Truth (solids=1, bbox=82×50×50, volume<=2%, cones=3, tori=6) + 匯出/開新檔/重讀閉環驗證
 */

import { test, expect, type Page } from '@playwright/test';
import * as path from 'path';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  world3DToSketch2D,
  sketch2DToCanvasScreen,
  world3DToCanvasScreen,
  clickSketch2D,
  dragSketch2D,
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
  createNewDocumentUI,
} from './helpers/fullUiCadHelper';

/**
 * 唯讀開啟指定標準 .step 檔案並量測其 Ground Truth 體積與包圍盒，隨即開新空白文件清空
 */
async function measureStepFixtureTruth(
  page: Page,
  fixtureFileName: string
): Promise<{ volume: number; spanX: number; spanY: number; spanZ: number }> {
  const header = page.locator('header');
  const fixturePath = path.resolve(process.cwd(), 'e2e/fixtures', fixtureFileName);

  await header.getByRole('button', { name: '開啟', exact: true }).click();
  const openDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
  await expect(openDialog).toBeVisible();
  await openDialog.locator('input[type="file"]').setInputFiles(fixturePath);
  await openDialog.locator('button:has-text("確認開啟 (Open)")').click();
  await expect(openDialog).toBeHidden();
  await waitForCadAndSolverIdle(page, 45000);

  const snap = await getSolidHealthSnapshot(page);
  expect(snap.payloadCount).toBeGreaterThan(0);
  expect(snap.volume).toBeGreaterThan(0);
  expect(snap.boundingBox).not.toBeNull();

  const result = {
    volume: snap.volume,
    spanX: snap.boundingBox!.spanX,
    spanY: snap.boundingBox!.spanY,
    spanZ: snap.boundingBox!.spanZ,
  };

  await createNewDocumentUI(page);
  await waitForCadAndSolverIdle(page, 20000);
  const emptySnap = await getSolidHealthSnapshot(page);
  expect(emptySnap.payloadCount).toBe(0);

  return result;
}

/**
 * 將 2D 草圖點選並驗證最近圖元數變化，避免遠距離投影視角縮放不足造成誤吸附
 */
async function verifySketchPointInCanvas(page: Page, u: number, v: number): Promise<void> {
  const scr = await sketch2DToCanvasScreen(page, u, v);
  const box = await page.locator('main canvas').first().boundingBox();
  expect(box).not.toBeNull();
  expect(scr.clientX).toBeGreaterThan(box!.x + 4);
  expect(scr.clientX).toBeLessThan(box!.x + box!.width - 4);
  expect(scr.clientY).toBeGreaterThan(box!.y + 4);
  expect(scr.clientY).toBeLessThan(box!.y + box!.height - 4);
}

/**
 * 使用 Ctrl+中鍵拖曳將指定草圖座標 (u, v) 平移至視埠中央，確保局部深放大時不移出畫面
 */
async function panSketchPointToCanvasCenter(page: Page, u: number, v: number): Promise<void> {
  const scr = await sketch2DToCanvasScreen(page, u, v);
  const box = await page.locator('main canvas').first().boundingBox();
  if (!box) throw new Error('找不到 3D 視埠 Canvas BoundingBox');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  await page.keyboard.down('Control');
  await page.mouse.move(scr.clientX, scr.clientY);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx, cy, { steps: 10 });
  await page.mouse.up({ button: 'middle' });
  await page.keyboard.up('Control');
  await waitForCameraStable(page);
}

/**
 * 將視埠鏡頭對準草圖指定座標 (u, v) 進行多段縮放（正值放大、負值縮小）
 */
async function zoomAtSketch2D(
  page: Page,
  u: number,
  v: number,
  ticks: number,
  deltaYPerTick: number
): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    const scr = await sketch2DToCanvasScreen(page, u, v);
    await page.mouse.move(scr.clientX, scr.clientY);
    await page.mouse.wheel(0, deltaYPerTick);
    await page.waitForTimeout(80);
  }
  await waitForCameraStable(page);
}

/**
 * 透過 Heads-Up 工具列切換 3D 基準面顯示狀態，避免後續點選實體表面/邊線時被基準面攔截
 */
async function setDatumPlanesVisibilityUI(page: Page, visible: boolean): Promise<void> {
  const cur = await page.evaluate(() =>
    Boolean(window.__test_bridge__?.useUIStore.getState().visibleItems?.datumPlanes)
  );
  if (cur === visible) return;
  const eyeBtn = page.locator('button[title*="隱藏/顯示項目"]').first();
  await eyeBtn.click();
  await page.getByRole('button', { name: '基準面 (Datum Planes)' }).click();
  await eyeBtn.click();
  await page.waitForTimeout(80);
}

/**
 * 閉環軌道旋轉：僅透過真實中鍵拖曳將相機朝向目標方向向量 (x, y, z)
 */
async function orbitCameraTowardSide(
  page: Page,
  desiredDir: { x: number; y: number; z: number }
): Promise<void> {
  const len = Math.hypot(desiredDir.x, desiredDir.y, desiredDir.z) || 1;
  const dx = desiredDir.x / len;
  const dy = desiredDir.y / len;
  const dz = desiredDir.z / len;

  for (let iter = 0; iter < 8; iter++) {
    const step = await page.evaluate(
      ({ tx, ty, tz }) => {
        const vc = window.__test_bridge__?.viewportController;
        if (!vc) throw new Error('viewportController unavailable');
        const cam = vc.activeCamera;
        cam.updateMatrixWorld();
        const e = cam.matrixWorld.elements;
        const right = [e[0], e[1], e[2]];
        const up = [e[4], e[5], e[6]];
        // camDir: 從目標指向相機的單位向量
        const target = (vc as unknown as { target: { x: number; y: number; z: number } }).target ?? {
          x: 0,
          y: 0,
          z: 0,
        };
        const vx = cam.position.x - target.x;
        const vy = cam.position.y - target.y;
        const vz = cam.position.z - target.z;
        const vLen = Math.hypot(vx, vy, vz) || 1;
        const cx = vx / vLen;
        const cy = vy / vLen;
        const cz = vz / vLen;

        const dotCur = cx * tx + cy * ty + cz * tz;
        const projR = tx * right[0] + ty * right[1] + tz * right[2];
        const projU = tx * up[0] + ty * up[1] + tz * up[2];
        const orbitSpeed =
          (vc as unknown as { orbitSpeed?: number }).orbitSpeed ?? 0.005;

        return { dotCur, projR, projU, orbitSpeed };
      },
      { tx: dx, ty: dy, tz: dz }
    );

    if (step.dotCur > 0.9985) {
      break;
    }

    if (step.dotCur < -0.5) {
      await orbitViewportUI(page, 314, 0, 10);
      continue;
    }

    const angleR = Math.atan2(step.projR, Math.max(step.dotCur, 0.01));
    const angleU = Math.atan2(step.projU, Math.max(step.dotCur, 0.01));
    const deltaX = Math.max(-280, Math.min(280, -angleR / step.orbitSpeed));
    const deltaY = Math.max(-240, Math.min(240, angleU / step.orbitSpeed));
    if (Math.hypot(deltaX, deltaY) < 2) break;
    await orbitViewportUI(page, deltaX, deltaY, 10);
  }
  await waitForCameraStable(page);
}

/**
 * 使用 Ctrl+中鍵拖曳將指定 3D 世界座標平移至視埠正中央
 */
async function panWorld3DToCanvasCenter(
  page: Page,
  x: number,
  y: number,
  z: number
): Promise<void> {
  const scr = await world3DToCanvasScreen(page, x, y, z);
  const box = await page.locator('main canvas').first().boundingBox();
  if (!box) throw new Error('找不到 3D 視埠 Canvas BoundingBox');
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  await page.keyboard.down('Control');
  await page.mouse.move(scr.clientX, scr.clientY);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx, cy, { steps: 10 });
  await page.mouse.up({ button: 'middle' });
  await page.keyboard.up('Control');
  await waitForCameraStable(page);
}

/**
 * 游標追蹤縮放至指定 3D 世界座標
 */
async function zoomAtWorld3D(
  page: Page,
  x: number,
  y: number,
  z: number,
  ticks: number,
  deltaYPerTick: number
): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    const scr = await world3DToCanvasScreen(page, x, y, z);
    await page.mouse.move(scr.clientX, scr.clientY);
    await page.mouse.wheel(0, deltaYPerTick);
    await page.waitForTimeout(80);
  }
  await waitForCameraStable(page);
}

test.describe('15200-1060303 (2/3 搪孔器滑塊) 全 UI 模擬 E2E 測試', () => {
  test('完整全 UI 繪製搪孔器滑塊 (303-2) 並通過三階段暨雙重 STEP 驗收', async ({ page }) => {
    test.setTimeout(360_000);
    const errorMonitor = attachCadErrorMonitor(page);

    await page.goto('/');
    await expect(page.locator('#root')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController));
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 先唯讀讀取最終標準 STEP (303-2-3.stp) 之 Ground Truth 體積並立即開新空白文件清空
    const truthStage3 = await measureStepFixtureTruth(page, '303-2-3.stp');
    console.log('[TRUTH-303-2-3]', JSON.stringify(truthStage3));

    // =========================================================================
    // Step 1: 上基準面繪製 Ø82 (R41) × 寬 50 底座輪廓 + PAD 50 mm
    // 上基準面座標契約：u = +X, v = -Z, normal = +Y
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await zoomViewportByWheel(page, -180);
    await waitForCameraStable(page);

    // 1.1 繪製 Ø82 (R41) 主圓
    await selectSketchRibbonToolUI(page, '圓形');
    await clickSketch2D(page, 0, 0);
    await clickSketch2D(page, 41, 0);

    // 1.2 繪製上下兩條水平截線 (v = +25 與 v = -25，跨過圓周方便修剪)
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, -46, 25);
    await clickSketch2D(page, 46, 25);
    await page.keyboard.press('Escape');

    await clickSketch2D(page, -46, -25);
    await clickSketch2D(page, 46, -25);
    await page.keyboard.press('Escape');

    // 1.3 Power Trim 剪除上下圓弧與 4 段凸出線尾
    await selectSketchRibbonToolUI(page, '剪裁圖元');
    await dragSketch2D(page, { x: 0, y: 45 }, { x: 0, y: 37 }, 8);
    await dragSketch2D(page, { x: 0, y: -45 }, { x: 0, y: -37 }, 8);
    await dragSketch2D(page, { x: -39, y: 29 }, { x: -39, y: 21 }, 6);
    await dragSketch2D(page, { x: 39, y: 29 }, { x: 39, y: 21 }, 6);
    await dragSketch2D(page, { x: -39, y: -21 }, { x: -39, y: -29 }, 6);
    await dragSketch2D(page, { x: 39, y: -21 }, { x: 39, y: -29 }, 6);

    // 1.4 標註尺寸：平邊距離 50、對稱中心距 25、圓弧半徑 R41
    await placeSmartDimensionUI(
      page,
      [
        { x: 0, y: 25 },
        { x: 0, y: -25 },
      ],
      { x: 52, y: 0 },
      '50'
    );
    await placeSmartDimensionUI(
      page,
      [
        { x: 0, y: 25 },
        { x: 0, y: 0 },
      ],
      { x: -52, y: 12.5 },
      '25'
    );
    await placeSmartDimensionUI(page, [{ x: 41, y: 0 }], { x: 54, y: 18 }, '41');

    await saveStepScreenshot(page, '303-2-step1-base-sketch.png', 'test-results/303-2');
    await confirmSketchViaUI(page);

    // 1.5 伸長填料 50 mm
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料' }).click();
    await expect(leftDock).toContainText(/伸長填料|Pad/);
    await leftDock.locator('input[placeholder*="20"]').first().fill('50');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const step1Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step1-base-pad.png', 'test-results/303-2');
    expect(step1Health.featureErrors).toEqual({});
    expect(step1Health.boundingBox).not.toBeNull();
    expect(step1Health.boundingBox!.spanX).toBeCloseTo(82.0, 0);
    expect(step1Health.boundingBox!.spanY).toBeCloseTo(50.0, 0);
    expect(step1Health.boundingBox!.spanZ).toBeCloseTo(50.0, 0);

    // =========================================================================
    // Step 2: [Stage 1] 前基準面旋轉除料草圖 (X=+25) + GROOVE 360°
    // 前基準面座標契約：u = +X, v = +Y, normal = +Z
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await panSketchPointToCanvasCenter(page, 30, 18);
    await zoomAtSketch2D(page, 30, 18, 2, 200);
    await verifySketchPointInCanvas(page, 36, 36);
    await verifySketchPointInCanvas(page, 25, 0);

    // 2.1 先繪製主剖面：Ø20×30 -> R1 圓角 -> Ø22×1 -> R1 圓角 -> 頂端 60° 錐至 (25, 36) -> 閉合
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 25, 0);
    await clickSketch2D(page, 35, 0);
    await clickSketch2D(page, 35, 30);
    await page.keyboard.press('Escape');

    // 平移 (35.5, 31.5) 至視埠正中央並局部深放大，使 1 mm 半徑遠大於 12-16px 鎖點半徑
    await panSketchPointToCanvasCenter(page, 35.5, 31.5);
    await zoomAtSketch2D(page, 35.5, 31.5, 5, 260);
    await verifySketchPointInCanvas(page, 35, 30);
    await verifySketchPointInCanvas(page, 36, 33);

    // 下側 R1 圓角弧 (中心 (35, 31)，由 (35, 30) 逆時針掃過至 (36, 31))
    await selectSketchRibbonToolUI(page, '圓心起訖弧', '選擇圓弧類型');
    await clickSketch2D(page, 35, 31);
    await clickSketch2D(page, 35, 30);
    await clickSketch2D(page, 36, 31);

    // Ø22 直壁段 (36, 31) -> (36, 32)
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 36, 31);
    await clickSketch2D(page, 36, 32);
    await page.keyboard.press('Escape');

    // 上側 R1 圓角弧 (中心 (35, 32)，由 (36, 32) 逆時針掃過至 (35, 33))
    await selectSketchRibbonToolUI(page, '圓心起訖弧', '選擇圓弧類型');
    await clickSketch2D(page, 35, 32);
    await clickSketch2D(page, 36, 32);
    await clickSketch2D(page, 35, 33);

    // 按 F 鍵最適縮放回中距視野以繪製頂部 60° 錐面並閉合回 (25, 0)
    await page.keyboard.press('f');
    await waitForCameraStable(page);
    await verifySketchPointInCanvas(page, 25, 0);
    await verifySketchPointInCanvas(page, 25, 36);

    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 35, 33);
    await clickSketch2D(page, 30.196152, 33);
    await clickSketch2D(page, 25, 36);
    await clickSketch2D(page, 25, 0);
    await page.keyboard.press('Escape');

    // 2.2 沿軸線 u = 25 繪製建構中心線，供旋轉切除自動偵測旋轉軸
    await header.getByRole('button', { name: '建構線', exact: true }).click();
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 25, 0);
    await clickSketch2D(page, 25, 36);
    await page.keyboard.press('Escape');
    await header.getByRole('button', { name: '建構線', exact: true }).click();
    // 確保旋轉軸精確垂直且 y=33 肩面精確水平，避免亞像素微傾 (2e-7 rad) 使 OCCT 將平面匯出為退化 90° 圓錐面
    await addSketchRelationViaUI(page, [{ x: 25, y: 18 }], '垂直');
    await addSketchRelationViaUI(page, [{ x: 32.6, y: 33 }], '水平');

    await saveStepScreenshot(page, '303-2-step2-groove-sketch.png', 'test-results/303-2');
    await confirmSketchViaUI(page);

    // 2.3 執行旋轉切除 (GROOVE 360°)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉切除' }).click();
    await expect(leftDock).toContainText(/旋轉切除|Groove/);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const step2Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step2-stage1-groove.png', 'test-results/303-2');
    expect(step2Health.featureErrors).toEqual({});
    expect(step2Health.volume).toBeLessThan(step1Health.volume);

    // =========================================================================
    // Step 3: 後端平面 (Z = -25) 繪製孔位點並建立 M12 螺紋孔 (Ø10.106)
    // 使用「前基準面 + 反轉法向 + 附著偏移 25 mm」避免 3D 網格面與 OCCT UV 原點偏移差異
    // =========================================================================
    await setDatumPlanesVisibilityUI(page, false);
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await header.getByRole('button', { name: '反轉法向' }).click();
    await header.getByLabel('草圖附著偏移').fill('25');
    await page.waitForTimeout(150);
    await waitForCameraStable(page);

    const m12Pt2d = await world3DToSketch2D(page, 25, 15, -25);
    await selectSketchRibbonToolUI(page, '點');
    await clickSketch2D(page, m12Pt2d.x, m12Pt2d.y);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '螺紋孔精靈' }).click();
    await expect(leftDock).toContainText(/螺紋孔精靈|Hole Wizard/);

    await leftDock.getByRole('button', { name: '簡單直孔' }).click();
    await leftDock.locator('select').nth(0).selectOption('ISO_METRIC_COARSE');
    await leftDock.locator('select').nth(1).selectOption('M12');
    await leftDock.getByLabel('攻牙內螺紋 (Threaded)').check();
    // 填入實測 M12 底孔徑 10.106 mm、深度 18 mm (打通進入 Ø20 孔內而不穿出對側壁)
    const holeInputs = leftDock.locator('input[type="text"]');
    await holeInputs.nth(1).fill('10.106');
    await holeInputs.nth(2).fill('18');
    await leftDock.getByTestId('hole-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 45000);

    const step3Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step3-m12-hole.png', 'test-results/303-2');
    expect(step3Health.featureErrors).toEqual({});
    expect(step3Health.volume).toBeLessThan(step2Health.volume);

    // =========================================================================
    // Step 4: 3× 線性陣列 (旋轉切除1 + M12 螺紋孔，沿 -X 方向間距 25 mm)
    // =========================================================================
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '線性陣列' }).click();
    await expect(leftDock).toContainText(/線性陣列|Pattern/);

    await leftDock.getByRole('button', { name: '特徵 (Features)' }).click();
    await leftDock.locator('label:has-text("旋轉切除") input[type="checkbox"]').first().check();
    await leftDock.locator('label:has-text("螺紋孔") input[type="checkbox"]').first().check();

    await leftDock.getByRole('button', { name: 'X 軸', exact: true }).click();
    await leftDock.locator('button[title="反轉方向 1"]').click();
    await leftDock.locator('input[type="text"]').first().fill('25');
    await leftDock.locator('input[type="number"]').first().fill('3');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const step4Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step4-pattern3x.png', 'test-results/303-2');
    expect(step4Health.featureErrors).toEqual({});
    expect(step4Health.volume).toBeLessThan(step3Health.volume);

    // =========================================================================
    // Step 5: 頂面 (Y = 50) 偏心 Ø22 × 深度 13 mm 除料 (X = +11, Z = 0)
    // 使用「上基準面 + 附著偏移 50 mm」搭配 POCKET 反轉方向 (-Y 向下切 13 mm)
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await header.getByLabel('草圖附著偏移').fill('50');
    await page.waitForTimeout(150);
    await waitForCameraStable(page);

    const hole22Center = await world3DToSketch2D(page, 11, 50, 0);
    const hole22Edge = await world3DToSketch2D(page, 22, 50, 0);
    await selectSketchRibbonToolUI(page, '圓形');
    await clickSketch2D(page, hole22Center.x, hole22Center.y);
    await clickSketch2D(page, hole22Edge.x, hole22Edge.y);
    await placeSmartDimensionUI(
      page,
      [{ x: hole22Edge.x, y: hole22Edge.y }],
      { x: hole22Edge.x + 8, y: hole22Edge.y + 8 },
      '22'
    );
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料' }).click();
    await expect(leftDock).toContainText(/伸長除料|Pocket/);
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.locator('input[type="text"]').first().fill('13');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const step5Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step5-top-dia22-pocket.png', 'test-results/303-2');
    expect(step5Health.featureErrors).toEqual({});
    expect(step5Health.volume).toBeLessThan(step4Health.volume);

    // =========================================================================
    // Step 6: [Stage 2] 右基準面 Z>0 單側燕尾槽草圖 (保留尖角) + POCKET (MID_PLANE 100mm)
    // 右基準面座標契約：u = -Z, v = +Y, normal = +X
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await panSketchPointToCanvasCenter(page, -19, 43);
    await zoomAtSketch2D(page, -19, 43, 5, 250);
    await verifySketchPointInCanvas(page, -27, 52);
    await verifySketchPointInCanvas(page, -11.128421, 34.633975);

    await selectSketchRibbonToolUI(page, '直線');
    const dovetailMainPts: Array<[number, number]> = [
      [-19.25, 50],
      [-19.25, 48.700962],
      [-12.628421, 37.232051],
      [-11.128421, 36.366025],
      [-12.128421, 34.633975],
      [-13.628421, 35.5],
      [-21, 35.5],
    ];
    for (const [du, dv] of dovetailMainPts) {
      await clickSketch2D(page, du, dv);
    }
    await page.keyboard.press('Escape');

    // 平移 (-21, 35.35) 至視埠正中央並局部深放大再畫 0.3 mm 短垂直線
    await panSketchPointToCanvasCenter(page, -21, 35.35);
    await zoomAtSketch2D(page, -21, 35.35, 5, 250);
    await verifySketchPointInCanvas(page, -21, 35.5);
    await verifySketchPointInCanvas(page, -21, 35.2);
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, -21, 35.5);
    await clickSketch2D(page, -21, 35.2);
    await page.keyboard.press('Escape');

    // 按 F 鍵最適縮放並閉合外包絡框
    await page.keyboard.press('f');
    await waitForCameraStable(page);
    await verifySketchPointInCanvas(page, -27, 52);
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, -21, 35.2);
    await clickSketch2D(page, -27, 35.2);
    await clickSketch2D(page, -27, 52);
    await clickSketch2D(page, -19.25, 52);
    await clickSketch2D(page, -19.25, 50);
    await page.keyboard.press('Escape');

    await saveStepScreenshot(page, '303-2-step6-dovetail-sketch.png', 'test-results/303-2');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料' }).click();
    await leftDock.locator('select').last().selectOption('MID_PLANE');
    await leftDock.locator('input[type="text"]').first().fill('100');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const step6Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step6-stage2-dovetail.png', 'test-results/303-2');
    expect(step6Health.featureErrors).toEqual({});
    expect(step6Health.volume).toBeLessThan(step5Health.volume);

    // =========================================================================
    // Step 7: 3D 鏡射燕尾槽 (MIRRORED across 前基準面 Z = 0)
    // =========================================================================
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '鏡射' }).click();
    await expect(leftDock).toContainText(/鏡射|Mirror/);

    await leftDock.getByRole('button', { name: '特徵 (Features)' }).click();
    // 勾選最後一個伸長除料 (燕尾槽)
    await leftDock.locator('label:has-text("伸長除料") input[type="checkbox"]').last().check();
    await leftDock.getByRole('button', { name: '前基準面 (Z=0)' }).click();
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const step7Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step7-mirror-dovetail.png', 'test-results/303-2');
    expect(step7Health.featureErrors).toEqual({});
    expect(step7Health.volume).toBeLessThan(step6Health.volume);

    // =========================================================================
    // Step 8: 退刀槽底部 4 條 X 向內角邊線套用 R0.3 3D 圓角 (FILLET)
    // 仰角維持 ~43° (介於 30° 下台階與 60° 上斜壁之間)，先開啟面板再調視角並用最適按鈕重設鏡頭
    // =========================================================================
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角' }).click();
    await expect(leftDock).toContainText(/圓角|Fillet/);

    const fitBtn = page.locator('button[title*="整頁模式 / 最適大小"]').first();
    // Z > 0 側：14° 仰角撿取上內角邊線、43° 仰角撿取下內角邊線，各自擁有 >13° 視角裕度零遮擋
    await fitBtn.click();
    await waitForCameraStable(page);
    await orbitCameraTowardSide(page, { x: 0.35, y: 0.25, z: 0.92 });
    await panWorld3DToCanvasCenter(page, 12, 36.366, 11.128);
    await zoomAtWorld3D(page, 12, 36.366, 11.128, 5, 260);
    await clickWorld3D(page, 12, 36.366025, 11.128421);
    await expect(leftDock).toContainText('1 項已選取');

    await fitBtn.click();
    await waitForCameraStable(page);
    await orbitCameraTowardSide(page, { x: 0.35, y: 0.85, z: 0.85 });
    await panWorld3DToCanvasCenter(page, 12, 34.634, 12.128);
    await zoomAtWorld3D(page, 12, 34.634, 12.128, 5, 260);
    await clickWorld3D(page, 12, 34.633975, 12.128421);
    await expect(leftDock).toContainText('2 項已選取');

    // Z < 0 側：同樣以 14° / 43° 雙視角無遮擋撿取
    await fitBtn.click();
    await waitForCameraStable(page);
    await orbitCameraTowardSide(page, { x: 0.35, y: 0.25, z: -0.92 });
    await panWorld3DToCanvasCenter(page, 12, 36.366, -11.128);
    await zoomAtWorld3D(page, 12, 36.366, -11.128, 5, 260);
    await clickWorld3D(page, 12, 36.366025, -11.128421);
    await expect(leftDock).toContainText('3 項已選取');

    await fitBtn.click();
    await waitForCameraStable(page);
    await orbitCameraTowardSide(page, { x: 0.35, y: 0.85, z: -0.85 });
    await panWorld3DToCanvasCenter(page, 12, 34.634, -12.128);
    await zoomAtWorld3D(page, 12, 34.634, -12.128, 5, 260);
    await clickWorld3D(page, 12, 34.633975, -12.128421);
    await expect(leftDock).toContainText('4 項已選取');

    await leftDock.locator('input[type="text"]').first().fill('0.3');
    await expect(leftDock).toContainText('0.30 mm');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const step8Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step8-dovetail-fillets.png', 'test-results/303-2');
    expect(step8Health.featureErrors).toEqual({});

    // =========================================================================
    // Step 9: 右基準面繪製 Z>0 T 型槽 + POCKET (MID_PLANE 100mm)
    // 中心高 Y=23 (距頂 27)，窄頸 6×5 (Z∈[20,25])，寬槽 12×5 (Z∈[15,20])
    // =========================================================================
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await panSketchPointToCanvasCenter(page, -20, 23);
    await zoomAtSketch2D(page, -20, 23, 5, 250);
    await verifySketchPointInCanvas(page, -26, 29);
    await verifySketchPointInCanvas(page, -15, 17);

    await selectSketchRibbonToolUI(page, '直線');
    const tSlotPts: Array<[number, number]> = [
      [-26, 20],
      [-20, 20],
      [-20, 17],
      [-15, 17],
      [-15, 29],
      [-20, 29],
      [-20, 26],
      [-26, 26],
      [-26, 20],
    ];
    for (const [tu, tv] of tSlotPts) {
      await clickSketch2D(page, tu, tv);
    }
    await page.keyboard.press('Escape');

    await placeSmartDimensionUI(
      page,
      [
        { x: -17.5, y: 17 },
        { x: -17.5, y: 29 },
      ],
      { x: -11, y: 23 },
      '12'
    );
    await placeSmartDimensionUI(
      page,
      [
        { x: -23, y: 20 },
        { x: -23, y: 26 },
      ],
      { x: -30, y: 23 },
      '6'
    );

    await saveStepScreenshot(page, '303-2-step9-tslot-sketch.png', 'test-results/303-2');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料' }).click();
    await leftDock.locator('select').last().selectOption('MID_PLANE');
    await leftDock.locator('input[type="text"]').first().fill('100');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const step9Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step9-tslot.png', 'test-results/303-2');
    expect(step9Health.featureErrors).toEqual({});
    expect(step9Health.volume).toBeLessThan(step8Health.volume);

    // =========================================================================
    // Step 10: 建立 X=+41 基準面 -> 放置 M4/Ø6×5 沉頭孔 (X=41, Y=41, Z=0)
    // =========================================================================
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '基準面' }).click();
    await expect(leftDock).toContainText(/基準面|Datum Plane/);
    await leftDock.locator('select[aria-label="第一參考平面"]').selectOption('plane-right');
    await leftDock.getByTestId('datum-offset-input').fill('41');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 20000);

    // 於新建基準面4建立定位草圖
    const treeTab = leftDock.getByRole('button', { name: '特徵樹', exact: true });
    if (await treeTab.isVisible()) {
      await treeTab.click();
    }
    await leftDock.getByText('基準面4', { exact: true }).click();
    await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
    await header.getByRole('button', { name: '草圖繪製' }).click();
    await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
    await waitForCameraStable(page);

    const m4Pt2d = await world3DToSketch2D(page, 41, 41, 0);
    await selectSketchRibbonToolUI(page, '點');
    await clickSketch2D(page, m4Pt2d.x, m4Pt2d.y);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '螺紋孔精靈' }).click();
    await leftDock.getByRole('button', { name: '沉頭孔 (CB)' }).click();
    await leftDock.locator('select').nth(0).selectOption('ISO_METRIC_COARSE');
    await leftDock.locator('select').nth(1).selectOption('M4');
    await leftDock.getByLabel('攻牙內螺紋 (Threaded)').check();

    // 依序填入 M4 實測底孔 3.242、深 20 (攻穿入 Ø22 孔壁)、沉頭 Ø6 × 深 5
    const cbInputs = leftDock.locator('input[type="text"]');
    await cbInputs.nth(1).fill('3.242');
    await cbInputs.nth(2).fill('20');
    await cbInputs.nth(4).fill('6');
    await cbInputs.nth(5).fill('5');
    await leftDock.getByTestId('hole-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 45000);

    const step10Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step10-m4-cb-hole.png', 'test-results/303-2');
    expect(step10Health.featureErrors).toEqual({});
    expect(step10Health.volume).toBeLessThan(step9Health.volume);

    // =========================================================================
    // Step 11: [Stage 3] T 型槽 8 條 X 向邊線 0.5 × 45° 3D 倒角 (CHAMFER)
    // 先開啟倒角面板 (避免 setSelectionMode('EDGE') 重設鏡頭)，並使用最適按鈕避免焦點在輸入框
    // =========================================================================
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '倒角' }).click();
    await expect(leftDock).toContainText(/倒角|Chamfer/);

    await fitBtn.click();
    await waitForCameraStable(page);
    // 視角 A (dy/dz = 0.78, ~38°): 閃過 (Y=20, Z=20) 與 (Y=26, Z=25)，直視外側 3 邊與底-後內角 (12, 17, 15)
    await orbitCameraTowardSide(page, { x: 0.35, y: 0.78, z: 1 });
    await panWorld3DToCanvasCenter(page, 12, 21.5, 20);
    await zoomAtWorld3D(page, 12, 21.5, 20, 3, 200);

    await clickWorld3D(page, 12, 20, 25);
    await expect(leftDock).toContainText('1 條已選取');
    await clickWorld3D(page, 12, 26, 25);
    await expect(leftDock).toContainText('2 條已選取');
    await clickWorld3D(page, 12, 20, 20);
    await expect(leftDock).toContainText('3 條已選取');
    await clickWorld3D(page, 12, 17, 15);
    await expect(leftDock).toContainText('4 條已選取');

    // 視角 B: (X, 17, 20) 為 Z=20 階梯下的 270° 內凹角，Z>20 方向被下緣遮蔽；改從 +X 槽口斜向內視 (-Z 方向) 拾取 (33, 17, 20)
    await fitBtn.click();
    await waitForCameraStable(page);
    await orbitCameraTowardSide(page, { x: 1, y: 0.30, z: -0.30 });
    await panWorld3DToCanvasCenter(page, 33, 18, 19);
    await zoomAtWorld3D(page, 33, 18, 19, 3, 200);
    await clickWorld3D(page, 33, 17, 20);
    await expect(leftDock).toContainText('5 條已選取');

    // 視角 C (dy/dz = -0.78): 仰視直視 T 型槽上內角 (12, 26, 20)
    await fitBtn.click();
    await waitForCameraStable(page);
    await orbitCameraTowardSide(page, { x: 0.35, y: -0.78, z: 1 });
    await panWorld3DToCanvasCenter(page, 12, 26, 20);
    await zoomAtWorld3D(page, 12, 26, 20, 3, 200);
    await clickWorld3D(page, 12, 26, 20);
    await expect(leftDock).toContainText('6 條已選取');

    // 視角 C2: 從 +X 槽口斜向內視 (+Z, -Y 微傾) 直視深槽頂-後角 (33, 29, 15)（避開前方 Z=20 階梯遮蔽）
    await fitBtn.click();
    await waitForCameraStable(page);
    await orbitCameraTowardSide(page, { x: 1, y: -0.25, z: 0.15 });
    await panWorld3DToCanvasCenter(page, 33, 28, 16);
    await zoomAtWorld3D(page, 33, 28, 16, 3, 200);
    await clickWorld3D(page, 33, 29, 15);
    await expect(leftDock).toContainText('7 條已選取');

    // 視角 D: 從 +X 槽口微仰斜向內視 (-Z 方向) 拾取上內凹角 (31, 29, 20)
    await fitBtn.click();
    await waitForCameraStable(page);
    await orbitCameraTowardSide(page, { x: 1, y: -0.30, z: -0.30 });
    await panWorld3DToCanvasCenter(page, 31, 28, 19);
    await zoomAtWorld3D(page, 31, 28, 19, 3, 200);
    await clickWorld3D(page, 31, 29, 20);
    await expect(leftDock).toContainText('8 條已選取');

    await leftDock.locator('input[type="text"]').first().fill('0.5');
    await expect(leftDock).toContainText('0.50 mm');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    await fitBtn.click();
    await waitForCameraStable(page);
    const finalHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, '303-2-step11-final-chamfer.png', 'test-results/303-2');
    expect(finalHealth.featureErrors).toEqual({});
    // 8 條 T 型槽邊線含 4 外凸緣 (-V) 與 4 較長之內凹角 (+V)，淨體積變化約 +3.5 mm³
    expect(Math.abs(finalHealth.volume - step10Health.volume)).toBeGreaterThan(0.5);
    expect(Math.abs(finalHealth.volume - step10Health.volume)).toBeLessThan(15);

    // =========================================================================
    // Step 12: 雙重 STEP 驗收閘門 (Gate 1: Ground Truth 比對 + Gate 2: 重讀閉環)
    // =========================================================================
    const exported = await exportStepViaUI(page, 'exam-303-2-boring-slider', 'test-results/303-2');
    expect(exported.byteLength).toBeGreaterThan(0);
    expect(exported.content).toContain('ISO-10303-21;');

    const stepReport = inspectStepFileContent(exported.content);
    console.log('[STEP-303-2-FINAL]', JSON.stringify(stepReport));

    // Gate 1: 與 303-2-3.stp 基準幾何/拓撲比對
    expect(stepReport.solids).toBe(1);
    expect(Math.abs(stepReport.bbox.sortedSpans[0] - 82.0)).toBeLessThanOrEqual(0.8);
    expect(Math.abs(stepReport.bbox.sortedSpans[1] - 50.0)).toBeLessThanOrEqual(0.8);
    expect(Math.abs(stepReport.bbox.sortedSpans[2] - 50.0)).toBeLessThanOrEqual(0.8);
    // STEP 輔助基準座標原點 (如 makeHole 鑽頭起始延伸面) 可能達 91.5 mm，實體邊界則嚴格驗證 82×50×50
    expect(Math.max(...stepReport.cartesian3dSpans)).toBeLessThanOrEqual(110.0);

    const volumeDiffRatio = Math.abs(finalHealth.volume - truthStage3.volume) / truthStage3.volume;
    console.log(
      `[VOLUME-CHECK] modeled=${finalHealth.volume.toFixed(2)} truth=${truthStage3.volume.toFixed(2)} ratio=${(volumeDiffRatio * 100).toFixed(3)}%`
    );
    expect(volumeDiffRatio).toBeLessThanOrEqual(0.02);

    // OCCT 雙 R1 退刀槽旋轉圓環面可能分別輸出為 TOROIDAL_SURFACE (3) 與 SURFACE_OF_REVOLUTION (3)，合計 6 個解析曲面
    const revolSurfaces = (exported.content.match(/SURFACE_OF_REVOLUTION/g) ?? []).length;
    expect(stepReport.planes).toBe(41);
    expect(stepReport.conicalSurfaces).toBe(3);
    expect(stepReport.toroidalSurfaces + revolSurfaces).toBe(6);
    expect(stepReport.cylindricalSurfaces).toBe(18);
    expect(stepReport.bsplineSurfaces).toBe(0);
    expect(stepReport.faces).toBe(68);

    // Gate 2: 新建空白文件 -> OpenFileDialog 重讀剛匯出之 STEP -> 閉環驗證
    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 20000);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const openDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(openDialog).toBeVisible();
    await openDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await openDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(openDialog).toBeHidden();
    await waitForCadAndSolverIdle(page, 45000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    await orbitViewportUI(page, 120, 60);
    await saveStepScreenshot(page, '303-2-step12-reimported.png', 'test-results/303-2');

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
