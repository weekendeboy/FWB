/**
 * 15200-1060302 (1/2 塑膠瓶瓶身) — 平板全 UI 模擬 E2E 與雙重 STEP 驗收測試 (Wave 2)
 * File: FreeWebCad/e2e/tablet/exam-302-1-bottle.tablet.spec.ts
 *
 * 對齊桌機版基準 FreeWebCad/e2e/exam-302-1-bottle.spec.ts：
 * 1. 重型考題僅於 tablet-landscape 執行（直向視埠已由 308-2 覆蓋）。
 * 2. 完整保留 Stage 1 -> Stage 2 -> Stage 3 建模流程與全部幾何／拓撲驗收標準：
 *    - 基準面4/5 (Y=67, Y=134) + 3 截面放樣 (Ø72 -> 82×73 橢圓 -> Ø72)
 *    - 瓶頸旋轉填料 (Y=134..150, 智慧型尺寸 134)
 *    - 瓶底旋轉除料 (Ø50, 深6, R70 + R20 雙球弧)
 *    - 側邊雙側凹雕 (曲面偏移 1.05mm + 基準面6 伸長工具體 18mm 不合併 + 曲面切除 + 鏡射 + 布林差集)
 *    - 瓶身上下緣 R5 圓角 + 2mm 向內薄殼（移除頂面 Y=150）
 *    - 基準軸1 + 螺旋曲線 Bu58x9P4.5 (1.1 圈) + 鋸齒截面掃掠 + 2×環狀陣列 + 布林聯集
 *    - 瓶底 R20 弧形文字 "500ml HPP 68x150mm" (字高 3.5) + 伸長凸雕 1.35mm
 *    - 雙重 STEP 驗收閘門（Gate 1 比對 302-1-3.stp 真值；Gate 2 新建並重讀閉環）
 * 3. 所有草圖操作、CadNumericKeypad 數值輸入（智慧型尺寸 134、伸長 18 & 1.35、圓角 5、薄殼 2；
 *    斷言 tracker.keypadCount >= 5）、避開 320px 左側抽屜之 3D 拾取、右手 -45° 假手指遮擋檢查
 *    與單／雙指觸控導覽皆透過 tabletExamHelper.ts 真實平板 UI 路徑完成。
 * 4. 所有關鍵截圖與匯出 STEP 一律寫入 test-results/tablet-302/landscape/。
 */

import * as path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickWorld3D,
  world3DToCanvasScreen,
  getSolidHealthSnapshot,
  setStandardViewUI,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
} from '../helpers/fullUiCadHelper';
import { measureGroundTruthStepNode } from '../helpers/stepTruthNode';
import {
  assertTabletShellReady,
  captureFingerScreenshot,
  clearVirtualFingers,
  clickSketch2DWithFinger,
  confirmSketchTabletUI,
  createKeypadTracker,
  enterSketchOnPlaneTabletUI,
  exerciseTabletTouchNavigation,
  fillTabletNumberInput,
  finishSketchToolTabletUI,
  fitSketchPointsInTabletViewport,
  openFeatureFromRibbonTabletUI,
  openTabletDrawer,
  pick3DPointAvoidingDrawerTabletUI,
  placeSmartDimensionTabletUI,
  selectSketchToolTabletUI,
  showVirtualFingers,
  type TabletKeypadTracker,
} from './helpers/tabletExamHelper';

interface Pt2 {
  x: number;
  y: number;
}

interface Pt3 {
  x: number;
  y: number;
  z: number;
}

const TABLET_302_OUT_DIR = 'test-results/tablet-302/landscape';

async function createDatumPlaneOffsetTabletUI(
  page: Page,
  basePlaneId: 'plane-front' | 'plane-top' | 'plane-right',
  offsetMm: number,
  reverse = false,
  tracker?: TabletKeypadTracker
): Promise<void> {
  const drawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '基準面');
  await expect(drawer).toContainText(/基準面|Datum Plane/);

  const baseSelect = drawer.locator('select').first();
  await baseSelect.scrollIntoViewIfNeeded();
  await baseSelect.selectOption(basePlaneId);

  await fillTabletNumberInput(page, drawer.getByTestId('datum-offset-input'), offsetMm, tracker);

  if (reverse) {
    const revBtn = drawer.locator('button[title*="反轉"]').first();
    if (await revBtn.isVisible()) {
      await revBtn.scrollIntoViewIfNeeded();
      await revBtn.click();
    }
  }

  const confirmBtn = drawer.getByRole('button', { name: '確認套用' });
  await confirmBtn.scrollIntoViewIfNeeded();
  await confirmBtn.click();
  await waitForCadAndSolverIdle(page, 45_000);
}

async function setDatumVisibilityUI(page: Page, visible: boolean): Promise<void> {
  const toggleBtn = page.locator('button[title*="隱藏/顯示項目"]');
  await toggleBtn.click();
  const menuPlaneBtn = page.getByRole('button', { name: '基準面 (Datum Planes)', exact: true });
  await expect(menuPlaneBtn).toBeVisible();
  const isChecked = await menuPlaneBtn.locator('svg').isVisible();
  if (isChecked !== visible) {
    await menuPlaneBtn.click();
  }
  await toggleBtn.click();
}

async function zoomToFitUI(page: Page): Promise<void> {
  await page.locator('button[title*="整頁模式 / 最適大小"]').click();
  await waitForCameraStable(page);
}

async function orbitToTargetDirUI(page: Page, targetDir: Pt3): Promise<void> {
  const len = Math.hypot(targetDir.x, targetDir.y, targetDir.z) || 1;
  const tx = targetDir.x / len;
  const ty = targetDir.y / len;
  const tz = targetDir.z / len;

  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  for (let iter = 0; iter < 12; iter++) {
    const cur = await page.evaluate(() => {
      const ctrl = window.__test_bridge__?.viewportController;
      if (!ctrl) {
        throw new Error('orbitToTargetDirUI: viewportController 未就緒');
      }
      const cam = ctrl.activeCamera;
      cam.updateMatrixWorld();
      const e = cam.matrixWorld.elements;
      const dx = e[8];
      const dy = e[9];
      const dz = e[10];
      const l = Math.hypot(dx, dy, dz) || 1;
      return { x: dx / l, y: dy / l, z: dz / l };
    });
    const dot = cur.x * tx + cur.y * ty + cur.z * tz;
    if (dot > 0.998) break;

    const azCur = Math.atan2(cur.x, cur.z);
    const azTgt = Math.atan2(tx, tz);
    let dAz = azTgt - azCur;
    while (dAz > Math.PI) dAz -= Math.PI * 2;
    while (dAz < -Math.PI) dAz += Math.PI * 2;

    const elCur = Math.asin(Math.max(-1, Math.min(1, cur.y)));
    const elTgt = Math.asin(Math.max(-1, Math.min(1, ty)));
    const dEl = elTgt - elCur;

    const dxPx = Math.max(-180, Math.min(180, -dAz * 180));
    const dyPx = Math.max(-140, Math.min(140, dEl * 180));
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(cx + dxPx, cy + dyPx, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await waitForCameraStable(page);
  }
}

async function panWorldToCenterUI(page: Page, wx: number, wy: number, wz: number): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  for (let i = 0; i < 3; i++) {
    const scr = await page.evaluate(
      ({ x, y, z, bx, by, bw, bh }) => {
        const ctrl = window.__test_bridge__?.viewportController;
        if (!ctrl) {
          throw new Error('panWorldToCenterUI: viewportController 未就緒');
        }
        const cam = ctrl.activeCamera;
        cam.updateMatrixWorld();
        const v = cam.position.clone().set(x, y, z).project(cam);
        return {
          clientX: bx + ((v.x + 1) / 2) * bw,
          clientY: by + ((1 - v.y) / 2) * bh,
        };
      },
      { x: wx, y: wy, z: wz, bx: box.x, by: box.y, bw: box.width, bh: box.height }
    );
    const dx = cx - scr.clientX;
    const dy = cy - scr.clientY;
    if (Math.hypot(dx, dy) < 25) break;
    const stepX = Math.max(-box.width * 0.35, Math.min(box.width * 0.35, dx));
    const stepY = Math.max(-box.height * 0.35, Math.min(box.height * 0.35, dy));
    await page.keyboard.down('Control');
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(cx + stepX, cy + stepY, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await page.keyboard.up('Control');
    await waitForCameraStable(page);
  }
}

async function drawLineTabletUI(page: Page, p1: Pt2, p2: Pt2): Promise<void> {
  await selectSketchToolTabletUI(page, '直線');
  await clickSketch2DWithFinger(page, p1.x, p1.y, '直線起點');
  await clickSketch2DWithFinger(page, p2.x, p2.y, '直線終點');
  await finishSketchToolTabletUI(page);
}

async function drawThreePointArcTabletUI(
  page: Page,
  startPt: Pt2,
  endPt: Pt2,
  midPt: Pt2
): Promise<void> {
  await selectSketchToolTabletUI(page, '三點弧', '選擇圓弧類型');
  await clickSketch2DWithFinger(page, startPt.x, startPt.y, '圓弧起點');
  await clickSketch2DWithFinger(page, endPt.x, endPt.y, '圓弧終點');
  await clickSketch2DWithFinger(page, midPt.x, midPt.y, '圓弧中點');
  await finishSketchToolTabletUI(page);
}

async function drawCircleTabletUI(
  page: Page,
  cx: number,
  cy: number,
  radius: number
): Promise<void> {
  await selectSketchToolTabletUI(page, '圓形');
  await clickSketch2DWithFinger(page, cx, cy, '圓心');
  await clickSketch2DWithFinger(page, cx + radius, cy, '圓周點');
  await finishSketchToolTabletUI(page);
}

async function drawEllipseTabletUI(
  page: Page,
  cx: number,
  cy: number,
  majorRx: number,
  minorRy: number
): Promise<void> {
  await selectSketchToolTabletUI(page, '橢圓');
  await clickSketch2DWithFinger(page, cx, cy, '橢圓中心');
  await clickSketch2DWithFinger(page, cx + majorRx, cy, '長軸端點');
  await clickSketch2DWithFinger(page, cx, cy + minorRy, '短軸端點');
  await finishSketchToolTabletUI(page);
}

async function pickWorld3DTabletUI(
  page: Page,
  point: Pt3,
  label: string,
  screenshotFileName?: string
): Promise<void> {
  const initialScr = await world3DToCanvasScreen(page, point.x, point.y, point.z);
  await pick3DPointAvoidingDrawerTabletUI(
    page,
    { x: initialScr.clientX, y: initialScr.clientY },
    async () => {
      const scr = await world3DToCanvasScreen(page, point.x, point.y, point.z);
      if (screenshotFileName) {
        const { report } = await captureFingerScreenshot(
          page,
          [{ x: scr.clientX, y: scr.clientY, label, angleDeg: -45 }],
          screenshotFileName,
          TABLET_302_OUT_DIR
        );
        console.log(`[Finger Audit] ${screenshotFileName}`, report);
      }
      try {
        await showVirtualFingers(page, [
          { x: scr.clientX, y: scr.clientY, label, angleDeg: -45 },
        ]);
        await clickWorld3D(page, point.x, point.y, point.z);
      } finally {
        await clearVirtualFingers(page);
      }
    }
  );
}

function sortedSpansOf(
  bb: { min: Pt3; max: Pt3 } | null
): [number, number, number] {
  if (!bb) throw new Error('boundingBox is null');
  return [
    bb.max.x - bb.min.x,
    bb.max.y - bb.min.y,
    bb.max.z - bb.min.z,
  ].sort((a, b) => a - b) as [number, number, number];
}

test.describe('Tablet Exam 15200-1060302 1/2 (塑膠瓶瓶身) — 橫向平板全 UI 模擬與雙重 STEP 驗收', () => {
  test('100% 平板全 UI 建構 Stage 1 -> Stage 2 -> Stage 3 + 假手指稽核 + 雙重 STEP 驗收閘門', async ({
    page,
    context,
  }, testInfo) => {
    test.skip(
      testInfo.project.name === 'tablet-portrait',
      '302-1 重型考題僅於 tablet-landscape 執行，直向已由 308-2 覆蓋'
    );
    test.setTimeout(240_000);

    const errorMonitor = attachCadErrorMonitor(page);
    const tracker = createKeypadTracker();

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30_000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30_000 });
    await waitForCadAndSolverIdle(page, 30_000);

    const layoutMode = await assertTabletShellReady(page);
    console.log('[Tablet 302-1 LayoutMode]', layoutMode);

    // 0. 前置唯讀量測標準檔 302-1-3.stp（Node OCCT 計算，省去瀏覽器開檔重繪）
    const header = page.locator('header');
    const truthStepPath = path.resolve(process.cwd(), 'e2e/fixtures/302-1-3.stp');
    const truthHealth = await measureGroundTruthStepNode(truthStepPath);
    const truthReport = truthHealth.report;
    expect(truthReport.solids).toBe(1);
    expect(truthHealth.volume).toBeGreaterThan(75000);

    // =========================================================================
    // Stage 1: 放樣主體 + 瓶頸旋轉 + 瓶底旋轉除料 + 雙側凹雕
    // =========================================================================
    // 1.1 建立基準面4 (上基準面 +67) 與 基準面5 (上基準面 +134)
    await createDatumPlaneOffsetTabletUI(page, 'plane-top', 67, false, tracker);
    await createDatumPlaneOffsetTabletUI(page, 'plane-top', 134, false, tracker);

    // 1.2 三截面放樣草圖 (Ø72 -> 82×73 橢圓 -> Ø72)
    await enterSketchOnPlaneTabletUI(page, '上基準面');
    await fitSketchPointsInTabletViewport(page, [
      { x: -36, y: -36 },
      { x: 36, y: 36 },
    ]);
    await drawCircleTabletUI(page, 0, 0, 36);
    await confirmSketchTabletUI(page);

    await enterSketchOnPlaneTabletUI(page, '基準面4');
    await fitSketchPointsInTabletViewport(page, [
      { x: -41, y: -36.5 },
      { x: 41, y: 36.5 },
    ]);
    await drawEllipseTabletUI(page, 0, 0, 41, 36.5);
    await confirmSketchTabletUI(page);

    await enterSketchOnPlaneTabletUI(page, '基準面5');
    await fitSketchPointsInTabletViewport(page, [
      { x: -36, y: -36 },
      { x: 36, y: 36 },
    ]);
    await drawCircleTabletUI(page, 0, 0, 36);
    await confirmSketchTabletUI(page);

    const loftDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '放樣填料');
    await expect(loftDrawer).toContainText(/放樣填料/);
    // DEBT-366-02: LoftPropertyManager 自動依建立正序預選全部未消耗草圖 [草圖1, 草圖2, 草圖3]
    await expect(loftDrawer.locator('[data-testid="loft-section-row-0"]')).toContainText('草圖1');
    await expect(loftDrawer.locator('[data-testid="loft-section-row-1"]')).toContainText('草圖2');
    await expect(loftDrawer.locator('[data-testid="loft-section-row-2"]')).toContainText('草圖3');
    const smoothCb = loftDrawer.getByLabel('平滑過渡 (Smoothing)');
    if (await smoothCb.isVisible()) {
      await smoothCb.scrollIntoViewIfNeeded();
      await smoothCb.check();
    }
    const loftConfirm = loftDrawer.getByRole('button', { name: '確認套用' });
    await loftConfirm.scrollIntoViewIfNeeded();
    await loftConfirm.click();
    await waitForCadAndSolverIdle(page, 60_000);

    // 1.3 瓶頸旋轉填料 (標準順序：Y=134..150，與放樣頂面 Y=134 齊平對接)
    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await fitSketchPointsInTabletViewport(page, [
      { x: 0, y: 134 },
      { x: 29, y: 150 },
    ]);
    await drawLineTabletUI(page, { x: 0, y: 134 }, { x: 0, y: 150 });
    await drawLineTabletUI(page, { x: 0, y: 134 }, { x: 29, y: 134 });
    await drawLineTabletUI(page, { x: 29, y: 134 }, { x: 29, y: 137 });
    await drawLineTabletUI(page, { x: 29, y: 137 }, { x: 27.5, y: 137 });
    await drawLineTabletUI(page, { x: 27.5, y: 137 }, { x: 27.5, y: 150 });
    await drawLineTabletUI(page, { x: 27.5, y: 150 }, { x: 0, y: 150 });
    await fitSketchPointsInTabletViewport(page, [
      { x: -18, y: 0 },
      { x: 29, y: 150 },
    ]);
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: 0, y: 134 },
      ],
      { x: -15, y: 67 },
      '134',
      tracker,
      {
        fileName: '01-smart-dim-keypad-finger.png',
        subDir: TABLET_302_OUT_DIR,
        label: '尺寸小鍵盤輸入 134',
      }
    );
    await confirmSketchTabletUI(page);

    const revDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '旋轉填料');
    await expect(revDrawer).toContainText(/旋轉填料/);
    const revAxisSel = revDrawer.locator('select').nth(1);
    await revAxisSel.scrollIntoViewIfNeeded();
    const revAxisVal = await revAxisSel
      .locator('option', { hasText: /線段:.*0\.0,134\.0.*0\.0,150\.0/ })
      .first()
      .getAttribute('value');
    expect(revAxisVal).toBeTruthy();
    await revAxisSel.selectOption(revAxisVal!);
    const revConfirm = revDrawer.getByRole('button', { name: '確認套用' });
    await revConfirm.scrollIntoViewIfNeeded();
    await revConfirm.click();
    await waitForCadAndSolverIdle(page, 45_000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 1.4 瓶底旋轉除料 (標準題目深度 6mm，R70 + R20 相切雙弧，於薄殼前執行)
    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await fitSketchPointsInTabletViewport(page, [
      { x: 0, y: 0 },
      { x: 25, y: 6 },
    ]);
    const yc70 = -Math.sqrt(70 * 70 - 25 * 25);
    const xInt = 8.51536051406849;
    const yInt = -14 + Math.sqrt(20 * 20 - xInt * xInt);
    const a1 = 0.5 * (Math.atan2(0 - yc70, 25) + Math.atan2(yInt - yc70, xInt));
    const midArc1: Pt2 = { x: 70 * Math.cos(a1), y: yc70 + 70 * Math.sin(a1) };
    const a2 = 0.5 * (Math.atan2(yInt + 14, xInt) + Math.PI / 2);
    const midArc2: Pt2 = { x: 20 * Math.cos(a2), y: -14 + 20 * Math.sin(a2) };
    await drawLineTabletUI(page, { x: 0, y: 0 }, { x: 0, y: 6 });
    await drawLineTabletUI(page, { x: 0, y: 0 }, { x: 25, y: 0 });
    await drawThreePointArcTabletUI(page, { x: 25, y: 0 }, { x: xInt, y: yInt }, midArc1);
    await drawThreePointArcTabletUI(page, { x: xInt, y: yInt }, { x: 0, y: 6 }, midArc2);
    await confirmSketchTabletUI(page);

    const grvDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '旋轉切除');
    await expect(grvDrawer).toContainText(/旋轉切除/);
    const grvAxisSel = grvDrawer.locator('select').nth(1);
    await grvAxisSel.scrollIntoViewIfNeeded();
    const grvAxisVal = await grvAxisSel
      .locator('option', { hasText: /線段:.*0\.0,0\.0.*0\.0,6\.0/ })
      .first()
      .getAttribute('value');
    expect(grvAxisVal).toBeTruthy();
    await grvAxisSel.selectOption(grvAxisVal!);
    const grvConfirm = grvDrawer.getByRole('button', { name: '確認套用' });
    await grvConfirm.scrollIntoViewIfNeeded();
    await grvConfirm.click();
    await waitForCadAndSolverIdle(page, 45_000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 1.5 側邊凹雕：向內偏移 Loft 外曲面 1.05mm -> 基準面6(Z=-40) 伸長工具體 18mm (不合併) -> 曲面切除 -> 鏡射 -> 布林差集
    await setDatumVisibilityUI(page, false);
    await orbitToTargetDirUI(page, { x: 0.25, y: 0.15, z: -0.95 });
    await zoomToFitUI(page);
    const surfOffsetDrawer = await openFeatureFromRibbonTabletUI(
      page,
      '曲面 (Surfaces)',
      '偏移/複製'
    );
    await pickWorld3DTabletUI(page, { x: 0, y: 67, z: -36.5 }, '拾取瓶身外側面');
    await expect(surfOffsetDrawer).toContainText('目標表面 (1)');
    await fillTabletNumberInput(
      page,
      surfOffsetDrawer.getByTestId('surface-offset-distance-input'),
      '1.05',
      tracker
    );
    const surfReverseBtn = surfOffsetDrawer.getByTestId('surface-offset-reverse-btn');
    await surfReverseBtn.scrollIntoViewIfNeeded();
    await surfReverseBtn.click();
    const surfOffsetConfirm = surfOffsetDrawer.getByRole('button', { name: /確認套用/ });
    await surfOffsetConfirm.scrollIntoViewIfNeeded();
    await surfOffsetConfirm.click();
    await waitForCadAndSolverIdle(page, 45_000);

    await setDatumVisibilityUI(page, true);
    await createDatumPlaneOffsetTabletUI(page, 'plane-front', 40, true, tracker);
    await enterSketchOnPlaneTabletUI(page, '基準面6');
    await fitSketchPointsInTabletViewport(page, [
      { x: -18, y: 22 },
      { x: 18, y: 112 },
    ]);
    await drawLineTabletUI(page, { x: -12.5, y: 112 }, { x: 12.5, y: 112 });
    await drawThreePointArcTabletUI(
      page,
      { x: 12.5, y: 22 },
      { x: 12.5, y: 112 },
      { x: 18, y: 67 }
    );
    await drawLineTabletUI(page, { x: 12.5, y: 22 }, { x: -12.5, y: 22 });
    await drawThreePointArcTabletUI(
      page,
      { x: -12.5, y: 112 },
      { x: -12.5, y: 22 },
      { x: -18, y: 67 }
    );
    await confirmSketchTabletUI(page);

    const debossPadDrawer = await openFeatureFromRibbonTabletUI(
      page,
      '特徵 (Features)',
      '伸長填料'
    );
    await fillTabletNumberInput(
      page,
      debossPadDrawer.getByTestId('pad-depth-input'),
      18,
      tracker
    );
    // 基準面6 雖以 isReversed 建立於 Z=-40，但 computeOffsetDatumPlane 保留父面 normal=(0,0,+1)；
    // 故不反轉方向才會朝 +Z 伸長 (-40 -> -22) 貫穿偏移曲面 (-35.4)
    const debossMergeCb = debossPadDrawer.getByLabel('合併結果 (Merge Result)');
    await debossMergeCb.scrollIntoViewIfNeeded();
    await debossMergeCb.uncheck();
    const debossPadConfirm = debossPadDrawer.getByRole('button', { name: /確認套用/ });
    await debossPadConfirm.scrollIntoViewIfNeeded();
    await debossPadConfirm.click();
    await waitForCadAndSolverIdle(page, 45_000);

    const surfCutDrawer = await openFeatureFromRibbonTabletUI(
      page,
      '曲面 (Surfaces)',
      '曲面切除'
    );
    const surfCutSel = surfCutDrawer.getByLabel('切割曲面或基準面');
    await surfCutSel.scrollIntoViewIfNeeded();
    const offsetOptVal = await surfCutSel
      .locator('option', { hasText: /偏移曲面/ })
      .first()
      .getAttribute('value');
    expect(offsetOptVal).toBeTruthy();
    await surfCutSel.selectOption(offsetOptVal!);

    const targetSolidSel = surfCutDrawer.getByLabel('目標切割實體');
    await targetSolidSel.scrollIntoViewIfNeeded();
    const debossToolOpt = await targetSolidSel
      .locator('option', { hasText: /伸長填料/ })
      .last()
      .getAttribute('value');
    expect(debossToolOpt).toBeTruthy();
    await targetSolidSel.selectOption(debossToolOpt!);

    const autoExtendCb = surfCutDrawer.getByLabel('自動延伸曲面確保完全貫穿實體');
    if (await autoExtendCb.isVisible()) {
      await autoExtendCb.scrollIntoViewIfNeeded();
      await autoExtendCb.uncheck();
    }
    const surfCutConfirm = surfCutDrawer.getByRole('button', { name: /確認套用/ });
    await surfCutConfirm.scrollIntoViewIfNeeded();
    await surfCutConfirm.click();
    await waitForCadAndSolverIdle(page, 45_000);

    const mirrorDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '鏡射');
    const mirrorFeaturesBtn = mirrorDrawer.getByRole('button', { name: '特徵 (Features)' });
    await mirrorFeaturesBtn.scrollIntoViewIfNeeded();
    await mirrorFeaturesBtn.click();
    const mirrorTargetCb = mirrorDrawer
      .locator('label:has-text("曲面切除") input[type="checkbox"]')
      .last();
    await mirrorTargetCb.scrollIntoViewIfNeeded();
    await mirrorTargetCb.check();
    const mirrorPlaneBtn = mirrorDrawer.getByRole('button', { name: '前基準面 (Z=0)' });
    await mirrorPlaneBtn.scrollIntoViewIfNeeded();
    await mirrorPlaneBtn.click();
    const mergeMirrorCb = mirrorDrawer
      .locator('label:has-text("合併") input[type="checkbox"]')
      .first();
    if (await mergeMirrorCb.isVisible()) {
      await mergeMirrorCb.scrollIntoViewIfNeeded();
      await mergeMirrorCb.uncheck();
    }
    const mirrorConfirm = mirrorDrawer.getByRole('button', { name: /確認套用/ });
    await mirrorConfirm.scrollIntoViewIfNeeded();
    await mirrorConfirm.click();
    await waitForCadAndSolverIdle(page, 45_000);

    const cutBoolDrawer = await openFeatureFromRibbonTabletUI(
      page,
      '特徵 (Features)',
      '布林組合'
    );
    const cutModeBtn = cutBoolDrawer.getByRole('button', { name: '差集 (Cut)' });
    await cutModeBtn.scrollIntoViewIfNeeded();
    await cutModeBtn.click();
    const baseSel = cutBoolDrawer.getByLabel('基底主體');
    await baseSel.scrollIntoViewIfNeeded();
    const grooveOptVal = await baseSel
      .locator('option', { hasText: /旋轉切除1/ })
      .getAttribute('value');
    expect(grooveOptVal).toBeTruthy();
    await baseSel.selectOption(grooveOptVal!);
    const boolCbs = cutBoolDrawer.locator('div.max-h-44 input[type="checkbox"]');
    const boolTotal = await boolCbs.count();
    for (let i = 0; i < boolTotal; i++) {
      const cb = boolCbs.nth(i);
      await cb.scrollIntoViewIfNeeded();
      if (i >= boolTotal - 2) await cb.check();
      else await cb.uncheck();
    }
    const cutBoolConfirm = cutBoolDrawer.getByRole('button', { name: /確認套用/ });
    await cutBoolConfirm.scrollIntoViewIfNeeded();
    await cutBoolConfirm.click();
    await waitForCadAndSolverIdle(page, 90_000);
    const s1Snap = await getSolidHealthSnapshot(page);
    expect(s1Snap.featureErrors).toEqual({});

    // =========================================================================
    // Stage 2: 瓶身上下緣 R5 圓角 -> 標準 2.0mm 薄殼 (移除頂面 Y=150)
    // =========================================================================
    await setDatumVisibilityUI(page, false);
    const filletDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '圓角');
    await expect(filletDrawer).toContainText(/圓角/);
    await orbitToTargetDirUI(page, { x: 0.65, y: 0.38, z: 0.65 });
    await zoomToFitUI(page);
    await panWorldToCenterUI(page, 0, 67, 0);
    const canvasBox = await page.locator('main canvas').first().boundingBox();
    if (canvasBox) {
      await page.mouse.move(
        canvasBox.x + canvasBox.width / 2,
        canvasBox.y + canvasBox.height / 2
      );
      await page.mouse.wheel(0, -500);
      await waitForCameraStable(page);
    }

    await pickWorld3DTabletUI(
      page,
      { x: 25.456, y: 0, z: 25.456 },
      '圓角底緣選邊',
      '02-fillet-3d-edge-pick-finger.png'
    );
    await expect(filletDrawer).toContainText('1 項已選取');
    await pickWorld3DTabletUI(page, { x: 25.456, y: 134, z: 25.456 }, '圓角上緣選邊');
    await expect(filletDrawer).toContainText('2 項已選取');

    await fillTabletNumberInput(page, filletDrawer.getByTestId('fillet-radius-input'), 5, tracker);
    const tangentCb = filletDrawer.getByLabel(/相切傳播/);
    if (await tangentCb.isVisible()) {
      await tangentCb.scrollIntoViewIfNeeded();
      await tangentCb.uncheck();
    }
    const filletConfirm = filletDrawer.getByRole('button', { name: /確認套用/ });
    await filletConfirm.scrollIntoViewIfNeeded();
    await filletConfirm.click();
    await waitForCadAndSolverIdle(page, 45_000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    const shellDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '薄殼');
    await expect(shellDrawer).toContainText(/薄殼/);
    await orbitToTargetDirUI(page, { x: 0.3, y: 0.85, z: 0.42 });
    await zoomToFitUI(page);
    await panWorldToCenterUI(page, 0, 150, 0);
    await pickWorld3DTabletUI(
      page,
      { x: 0, y: 150, z: 0 },
      '薄殼移除頂面',
      '03-shell-3d-face-pick-finger.png'
    );
    await fillTabletNumberInput(
      page,
      shellDrawer.getByTestId('shell-thickness-input'),
      2,
      tracker,
      {
        fileName: '04-shell-keypad-finger.png',
        subDir: TABLET_302_OUT_DIR,
        label: '薄殼小鍵盤輸入 2',
      }
    );
    const shellConfirm = shellDrawer.getByRole('button', { name: /確認套用/ });
    await shellConfirm.scrollIntoViewIfNeeded();
    await shellConfirm.click();
    await waitForCadAndSolverIdle(page, 90_000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    await setDatumVisibilityUI(page, true);

    // =========================================================================
    // Stage 3: 雙線鋸齒外螺紋 + 瓶底文字凸雕 + 雙重 STEP 驗收
    // =========================================================================
    const axisDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '基準軸');
    const axisTypeSel = axisDrawer.locator('select').first();
    await axisTypeSel.scrollIntoViewIfNeeded();
    await axisTypeSel.selectOption('CYLINDER_AXIS');
    await orbitToTargetDirUI(page, { x: 0.5, y: 0.3, z: 0.8 });
    await zoomToFitUI(page);
    await panWorldToCenterUI(page, 27.5, 143, 0);
    await pickWorld3DTabletUI(page, { x: 27.5, y: 143, z: 0 }, '拾取瓶頸圓柱面');
    const axisConfirm = axisDrawer.getByRole('button', { name: /確認套用/ });
    await axisConfirm.scrollIntoViewIfNeeded();
    await axisConfirm.click();
    await waitForCadAndSolverIdle(page, 30_000);

    await setDatumVisibilityUI(page, true);
    await createDatumPlaneOffsetTabletUI(page, 'plane-top', 147.4, false, tracker);

    const helixDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '螺旋曲線');
    const helixPlaneSel = helixDrawer.getByLabel('起點基準面');
    await helixPlaneSel.scrollIntoViewIfNeeded();
    await helixPlaneSel.selectOption('基準面7');
    await fillTabletNumberInput(page, helixDrawer.getByLabel('起始半徑'), '27.5', tracker);
    await fillTabletNumberInput(
      page,
      helixDrawer.getByRole('textbox', { name: '螺距', exact: true }),
      '9',
      tracker
    );
    await fillTabletNumberInput(
      page,
      helixDrawer.getByRole('textbox', { name: '圈數', exact: true }),
      '1.1',
      tracker
    );
    const rhBtn = helixDrawer.getByRole('button', { name: '右旋 (RH)' });
    await rhBtn.scrollIntoViewIfNeeded();
    await rhBtn.click();
    const helixRevBtn = helixDrawer.locator('button[title*="反轉"]').first();
    await helixRevBtn.scrollIntoViewIfNeeded();
    await helixRevBtn.click();
    const helixConfirm = helixDrawer.getByRole('button', { name: /確認套用/ });
    await helixConfirm.scrollIntoViewIfNeeded();
    await helixConfirm.click();
    await waitForCadAndSolverIdle(page, 45_000);

    // 繪製鋸齒螺紋截面
    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await fitSketchPointsInTabletViewport(
      page,
      [
        { x: 26.8, y: 147.0 },
        { x: 29.5, y: 149.5 },
      ],
      { maxZoomSteps: 16 }
    );
    const yTopInner = 147.4 + 0.7 + (29.0 - 27.3) * Math.tan((30 * Math.PI) / 180);
    await drawLineTabletUI(page, { x: 27.3, y: 147.4 }, { x: 29.0, y: 147.4 });
    await drawLineTabletUI(page, { x: 29.0, y: 147.4 }, { x: 29.0, y: 148.1 });
    await drawLineTabletUI(page, { x: 29.0, y: 148.1 }, { x: 27.3, y: yTopInner });
    await drawLineTabletUI(page, { x: 27.3, y: yTopInner }, { x: 27.3, y: 147.4 });
    await confirmSketchTabletUI(page);

    const sweepDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '掃掠填料');
    const profSel = sweepDrawer.getByLabel('輪廓截面草圖');
    await profSel.scrollIntoViewIfNeeded();
    const lastProf = await profSel.locator('option').last().getAttribute('value');
    if (lastProf) await profSel.selectOption(lastProf);
    const helixModeBtn = sweepDrawer.getByTestId('sweep-path-mode-HELIX');
    await helixModeBtn.scrollIntoViewIfNeeded();
    await helixModeBtn.click();
    const hSel = sweepDrawer.getByLabel('掃掠螺旋曲線');
    await hSel.scrollIntoViewIfNeeded();
    const firstH = await hSel.locator('option').nth(1).getAttribute('value');
    if (firstH) await hSel.selectOption(firstH);
    const mergeSweep = sweepDrawer
      .locator('label:has-text("合併") input[type="checkbox"]')
      .first();
    if (await mergeSweep.isVisible()) {
      await mergeSweep.scrollIntoViewIfNeeded();
      await mergeSweep.uncheck();
    }
    const sweepConfirm = sweepDrawer.getByRole('button', { name: /確認套用/ });
    await sweepConfirm.scrollIntoViewIfNeeded();
    await sweepConfirm.click();
    await waitForCadAndSolverIdle(page, 60_000);

    // 雙線環狀陣列 2 條 + 布林聯集
    const patternDrawer = await openFeatureFromRibbonTabletUI(
      page,
      '特徵 (Features)',
      '環狀陣列'
    );
    const yAxisBtn = patternDrawer.getByRole('button', { name: 'Y 軸', exact: true });
    await yAxisBtn.scrollIntoViewIfNeeded();
    await yAxisBtn.click();
    await fillTabletNumberInput(page, patternDrawer.locator('input[type="number"]').first(), 2, tracker);
    const patFeaturesBtn = patternDrawer.getByRole('button', { name: '特徵 (Features)' });
    await patFeaturesBtn.scrollIntoViewIfNeeded();
    await patFeaturesBtn.click();
    const sweepCb = patternDrawer
      .locator('label:has-text("掃掠") input[type="checkbox"]')
      .last();
    await sweepCb.scrollIntoViewIfNeeded();
    await sweepCb.check();
    const patternConfirm = patternDrawer.getByRole('button', { name: /確認套用/ });
    await patternConfirm.scrollIntoViewIfNeeded();
    await patternConfirm.click();
    await waitForCadAndSolverIdle(page, 60_000);

    // 布林聯集：將雙線螺紋併入瓶身
    const fuseBoolDrawer = await openFeatureFromRibbonTabletUI(
      page,
      '特徵 (Features)',
      '布林組合'
    );
    const fuseModeBtn = fuseBoolDrawer.getByRole('button', { name: '聯集 (Fuse)' });
    await fuseModeBtn.scrollIntoViewIfNeeded();
    await fuseModeBtn.click();
    const fuseBaseSel = fuseBoolDrawer.getByLabel('基底主體');
    await fuseBaseSel.scrollIntoViewIfNeeded();
    await fuseBaseSel.selectOption('');
    const fuseCbs = fuseBoolDrawer.locator('div.max-h-44 input[type="checkbox"]');
    const fuseTotal = await fuseCbs.count();
    for (let i = 0; i < fuseTotal; i++) {
      const cb = fuseCbs.nth(i);
      await cb.scrollIntoViewIfNeeded();
      if (i === fuseTotal - 1) await cb.check();
      else await cb.uncheck();
    }
    const fuseConfirm = fuseBoolDrawer.getByRole('button', { name: /確認套用/ });
    await fuseConfirm.scrollIntoViewIfNeeded();
    await fuseConfirm.click();
    await waitForCadAndSolverIdle(page, 60_000);

    // 瓶底弧形文字 "500ml HPP 68x150mm" (基準面8: Y=2.8)
    await createDatumPlaneOffsetTabletUI(page, 'plane-top', 2.8, false, tracker);
    await enterSketchOnPlaneTabletUI(page, '基準面8');
    await fitSketchPointsInTabletViewport(page, [
      { x: -20, y: 6 },
      { x: 20, y: 22 },
    ]);
    await drawThreePointArcTabletUI(
      page,
      { x: 20 * Math.cos((25 * Math.PI) / 180), y: 20 * Math.sin((25 * Math.PI) / 180) },
      { x: 20 * Math.cos((155 * Math.PI) / 180), y: 20 * Math.sin((155 * Math.PI) / 180) },
      { x: 0, y: 20 }
    );
    await selectSketchToolTabletUI(page, '文字');
    const textDrawer = await openTabletDrawer(page);
    await textDrawer.getByTestId('sketch-text-input').scrollIntoViewIfNeeded();
    await textDrawer.getByTestId('sketch-text-input').fill('500ml HPP 68x150mm');
    await fillTabletNumberInput(
      page,
      textDrawer.getByTestId('sketch-text-height-input'),
      '3.5',
      tracker
    );
    const centerAlignBtn = textDrawer.getByRole('button', { name: '置中', exact: true });
    await centerAlignBtn.scrollIntoViewIfNeeded();
    await centerAlignBtn.click();
    const gSel = textDrawer.getByTestId('sketch-text-guide-select');
    await gSel.scrollIntoViewIfNeeded();
    const gOpt = await gSel.locator('option').nth(1).getAttribute('value');
    if (gOpt) await gSel.selectOption(gOpt);
    const placeTextBtn = textDrawer.getByTestId('sketch-text-place-btn');
    await placeTextBtn.scrollIntoViewIfNeeded();
    await placeTextBtn.click();
    const confirmTextBtn = textDrawer.getByTestId('sketch-text-confirm-btn');
    await confirmTextBtn.scrollIntoViewIfNeeded();
    await confirmTextBtn.click();
    await confirmSketchTabletUI(page);

    const embossPadDrawer = await openFeatureFromRibbonTabletUI(
      page,
      '特徵 (Features)',
      '伸長填料'
    );
    await fillTabletNumberInput(
      page,
      embossPadDrawer.getByTestId('pad-depth-input'),
      1.35,
      tracker
    );
    const embossRevBtn = embossPadDrawer.locator('button[title="反轉方向"]').first();
    await embossRevBtn.scrollIntoViewIfNeeded();
    await embossRevBtn.click();
    const embossConfirm = embossPadDrawer.getByRole('button', { name: /確認套用/ });
    await embossConfirm.scrollIntoViewIfNeeded();
    await embossConfirm.click();
    await waitForCadAndSolverIdle(page, 180_000);
    await expect(page.locator('footer')).toContainText('建模就緒');

    // 驗證所有 CadNumberInput 與智慧型尺寸皆透過 CadNumericKeypad 輸入
    console.log('[Tablet 302-1 Keypad Usage]', tracker);
    expect(
      tracker.keypadCount,
      '建模過程至少需透過 CadNumericKeypad 完成 5 次尺寸/參數輸入'
    ).toBeGreaterThanOrEqual(5);

    await clearVirtualFingers(page);
    await saveStepScreenshot(page, '302-1-tablet-stage3.png', TABLET_302_OUT_DIR);

    // 平板單指 Orbit 與雙指 Pinch/Pan 觸控導覽驗證（中段拍攝雙假手指截圖）
    const cdp = await context.newCDPSession(page);
    await exerciseTabletTouchNavigation(page, cdp, {
      screenshotDir: TABLET_302_OUT_DIR,
      screenshotPrefix: '05-touch-pinch',
    });

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門（輸出至 test-results/tablet-302/landscape/）
    // =========================================================================
    const finalHealth = await getSolidHealthSnapshot(page);
    console.log(
      `[FINAL_VOLUME] ui=${finalHealth.volume.toFixed(2)}, truth=${truthHealth.volume.toFixed(2)}, relErr=${(((finalHealth.volume - truthHealth.volume) / truthHealth.volume) * 100).toFixed(3)}%`
    );
    expect(finalHealth.featureErrors).toEqual({});
    expect(Math.abs(finalHealth.volume - truthHealth.volume) / truthHealth.volume).toBeLessThanOrEqual(
      0.02
    );

    const exported = await exportStepViaUI(
      page,
      'exam-302-1-tablet-exported',
      TABLET_302_OUT_DIR
    );
    const stepReport = inspectStepFileContent(exported.content);
    expect(stepReport.solids).toBe(1);

    const uiSpans = sortedSpansOf(finalHealth.boundingBox);
    const truthSpans = sortedSpansOf(truthHealth.boundingBox);
    console.log(
      '[BBOX_SPANS_3D] ui=',
      uiSpans.map((v) => v.toFixed(3)),
      'truth=',
      truthSpans.map((v) => v.toFixed(3))
    );
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(uiSpans[i] - truthSpans[i])).toBeLessThanOrEqual(0.5);
    }

    // 閘門二：匯出 -> 開新檔 -> 重讀往返閉環驗證
    const newDocBtn = header.getByTestId('btn-new-document');
    await newDocBtn.scrollIntoViewIfNeeded();
    await newDocBtn.click();
    await waitForCadAndSolverIdle(page, 30_000);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    const openBtn = header.getByRole('button', { name: '開啟', exact: true });
    await openBtn.scrollIntoViewIfNeeded();
    await openBtn.click();
    const reOpenDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(reOpenDialog).toBeVisible();
    await reOpenDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await reOpenDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(page.getByText('開啟檔案 (Open CAD File)')).toBeHidden({ timeout: 120_000 });
    await waitForCadAndSolverIdle(page, 120_000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    const reimportedSpans = sortedSpansOf(reimportedHealth.boundingBox);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(reimportedSpans[i] - truthSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(
      Math.abs(reimportedHealth.volume - truthHealth.volume) / truthHealth.volume
    ).toBeLessThanOrEqual(0.02);

    await setStandardViewUI(page, '等角視圖');
    await clearVirtualFingers(page);
    await saveStepScreenshot(page, '302-1-tablet-reimported.png', TABLET_302_OUT_DIR);

    await errorMonitor.assertClean();
  });
});
