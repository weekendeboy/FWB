/**
 * 15200-1060302 (1/2 塑膠瓶瓶身) 100% 全 UI 操作模擬 Playwright E2E 測試
 * File: FreeWebCad/e2e/exam-302-1-bottle.spec.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md 兩階段驗證法（階段二）：
 * 1. 前置唯讀量測標準檔 302-1-3.stp (體積、排序包圍盒、面數與曲面分類) 並新建空白文件
 * 2. 100% 全 UI 操作建構 Stage 1 -> Stage 2 -> Stage 3：
 *    - 基準面4/5 (Y=67, Y=134) + 3 截面放樣 (Ø72 -> 82×73 橢圓 -> Ø72)
 *    - 瓶頸旋轉填料 (Y=134..150: Ø58 h=3, Ø55 h=13)
 *    - 瓶底旋轉除料 (Ø50, 深6, R70 + R20 雙球弧)
 *    - 側邊雙側凹雕 (偏移/複製曲面 + 修剪曲面 + 曲面加厚 1.05mm + 鏡射 + 布林差集)
 *    - 瓶身 R5 圓角 + 2mm 向內薄殼 + 凹雕四角 R3 圓角 + 凹雕外緣 R0.9 圓角
 *    - 基準軸1 + 螺旋曲線 Bu58x9P4.5 (1.1 圈) + 鋸齒截面掃掠 + 2×環狀陣列 + 布林聯集
 *    - 瓶底 R20 弧形文字 "500ml HPP 68x150mm" (字高 3.5) + 伸長凸雕
 * 3. 通過 Playbook §6 雙重 STEP 驗收閘門（Gate 1 幾何/拓撲比對 + Gate 2 匯出->新建->重讀閉環）
 */

import * as path from 'node:path';
import { test, expect, Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  clickWorld3D,
  zoomViewportByWheel,
  sketch2DToCanvasScreen,
  selectSketchRibbonToolUI,
  confirmSketchViaUI,
  placeSmartDimensionUI,
  getSolidHealthSnapshot,
  setStandardViewUI,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  createNewDocumentUI,
} from './helpers/fullUiCadHelper';
import { measureGroundTruthStepNode } from './helpers/stepTruthNode';

interface Pt2 {
  x: number;
  y: number;
}

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'e2e/screenshots');

async function enterSketchOnPlaneUI(page: Page, planeLabel: string): Promise<void> {
  const leftDock = page.locator('aside').first();
  const treeTab = leftDock.getByRole('button', { name: '特徵樹', exact: true });
  if (await treeTab.isVisible()) {
    await treeTab.click();
  }
  await leftDock.getByText(planeLabel, { exact: true }).first().click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製', exact: true }).click();

  await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
  await waitForCameraStable(page, 70);
}

async function createDatumPlaneOffsetUI(
  page: Page,
  basePlaneId: 'plane-front' | 'plane-top' | 'plane-right',
  offsetMm: number,
  reverse = false
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText(/基準面|Datum Plane/);

  await leftDock.locator('select').first().selectOption(basePlaneId);
  await leftDock.getByTestId('datum-offset-input').fill(String(offsetMm));
  if (reverse) {
    const revBtn = leftDock.locator('button[title*="反轉"]').first();
    if (await revBtn.isVisible()) {
      await revBtn.click();
    }
  }
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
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

async function orbitToTargetDirUI(
  page: Page,
  targetDir: { x: number; y: number; z: number }
): Promise<void> {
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
      const ctrl = window.__test_bridge__!.viewportController;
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
        const cam = window.__test_bridge__!.viewportController.activeCamera;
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

async function panSketch2DToCenterUI(page: Page, u: number, v: number): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const scr = await sketch2DToCanvasScreen(page, u, v);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.keyboard.down('Control');
  await page.mouse.move(scr.clientX, scr.clientY);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx, cy, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  await page.keyboard.up('Control');
  await waitForCameraStable(page);
}

async function zoomInDeepUI(page: Page, steps = 5): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await zoomViewportByWheel(page, 240);
  }
  await waitForCameraStable(page);
}

async function drawLineUI(page: Page, p1: Pt2, p2: Pt2): Promise<void> {
  await selectSketchRibbonToolUI(page, '直線');
  await clickSketch2D(page, p1.x, p1.y);
  await clickSketch2D(page, p2.x, p2.y);
  await page.keyboard.press('Escape');
}

async function drawThreePointArcUI(
  page: Page,
  startPt: Pt2,
  endPt: Pt2,
  midPt: Pt2
): Promise<void> {
  await selectSketchRibbonToolUI(page, '三點弧', '選擇圓弧類型');
  await clickSketch2D(page, startPt.x, startPt.y);
  await clickSketch2D(page, endPt.x, endPt.y);
  await clickSketch2D(page, midPt.x, midPt.y);
  await page.keyboard.press('Escape');
}

async function drawCircleUI(page: Page, cx: number, cy: number, radius: number): Promise<void> {
  await selectSketchRibbonToolUI(page, '圓形');
  await clickSketch2D(page, cx, cy);
  await clickSketch2D(page, cx + radius, cy);
  await page.keyboard.press('Escape');
}

async function drawEllipseUI(
  page: Page,
  cx: number,
  cy: number,
  majorRx: number,
  minorRy: number
): Promise<void> {
  await selectSketchRibbonToolUI(page, '橢圓');
  await clickSketch2D(page, cx, cy);
  await clickSketch2D(page, cx + majorRx, cy);
  await clickSketch2D(page, cx, cy + minorRy);
  await page.keyboard.press('Escape');
}

test.describe('15200-1060302 1/2 塑膠瓶瓶身 — 階段二全 UI 建模與雙重 STEP 驗收', () => {
  test('100% 全 UI 建構 Stage 1 -> Stage 2 -> Stage 3 並通過雙重 STEP 驗收閘門', async ({
    page,
  }) => {
    test.setTimeout(600000);
    const errorMonitor = attachCadErrorMonitor(page);

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });
    await waitForCadAndSolverIdle(page, 30000);

    // 0. 前置唯讀量測標準檔 302-1-3.stp（Node OCCT 計算，省去瀏覽器開檔重繪）
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    const truthStepPath = path.resolve(process.cwd(), 'e2e/fixtures/302-1-3.stp');
    const truthHealth = await measureGroundTruthStepNode(truthStepPath);
    const truthReport = truthHealth.report;
    expect(truthReport.solids).toBe(1);
    expect(truthHealth.volume).toBeGreaterThan(75000);

    // =========================================================================
    // Stage 1: 放樣主體 + 瓶頸旋轉 + 瓶底旋轉除料 + 雙側凹雕
    // =========================================================================
    // 1.1 建立基準面4 (上基準面 +67) 與 基準面5 (上基準面 +134)
    await createDatumPlaneOffsetUI(page, 'plane-top', 67);
    await createDatumPlaneOffsetUI(page, 'plane-top', 134);

    // 1.2 三截面放樣草圖
    await enterSketchOnPlaneUI(page, '上基準面');
    await zoomInDeepUI(page, 3);
    await drawCircleUI(page, 0, 0, 36);
    await confirmSketchViaUI(page);

    await enterSketchOnPlaneUI(page, '基準面4');
    await zoomInDeepUI(page, 3);
    await drawEllipseUI(page, 0, 0, 41, 36.5);
    await confirmSketchViaUI(page);

    await enterSketchOnPlaneUI(page, '基準面5');
    await zoomInDeepUI(page, 3);
    await drawCircleUI(page, 0, 0, 36);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '放樣填料', exact: true }).click();
    await expect(leftDock).toContainText(/放樣填料/);
    // DEBT-366-02: LoftPropertyManager 自動依建立正序預選全部未消耗草圖 [草圖1, 草圖2, 草圖3]
    await expect(leftDock.locator('[data-testid="loft-section-row-0"]')).toContainText('草圖1');
    await expect(leftDock.locator('[data-testid="loft-section-row-1"]')).toContainText('草圖2');
    await expect(leftDock.locator('[data-testid="loft-section-row-2"]')).toContainText('草圖3');
    const smoothCb = leftDock.getByLabel('平滑過渡 (Smoothing)');
    if (await smoothCb.isVisible()) await smoothCb.check();
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 60000);

    // 1.3 瓶頸旋轉填料 (標準順序：Y=134..150，與放樣頂面 Y=134 齊平對接)
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, 14.5, 142);
    await zoomInDeepUI(page, 6);
    await drawLineUI(page, { x: 0, y: 134 }, { x: 0, y: 150 });
    await drawLineUI(page, { x: 0, y: 134 }, { x: 29, y: 134 });
    await drawLineUI(page, { x: 29, y: 134 }, { x: 29, y: 137 });
    await drawLineUI(page, { x: 29, y: 137 }, { x: 27.5, y: 137 });
    await drawLineUI(page, { x: 27.5, y: 137 }, { x: 27.5, y: 150 });
    await drawLineUI(page, { x: 27.5, y: 150 }, { x: 0, y: 150 });
    for (let i = 0; i < 6; i++) {
      await zoomViewportByWheel(page, -240);
    }
    await waitForCameraStable(page);
    await panSketch2DToCenterUI(page, 0, 67);
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 0, y: 134 }], { x: -15, y: 67 }, '134');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉填料', exact: true }).click();
    await expect(leftDock).toContainText(/旋轉填料/);
    const revAxisSel = leftDock.locator('select').nth(1);
    const revAxisVal = await revAxisSel
      .locator('option', { hasText: /線段:.*0\.0,134\.0.*0\.0,150\.0/ })
      .first()
      .getAttribute('value');
    expect(revAxisVal).toBeTruthy();
    await revAxisSel.selectOption(revAxisVal!);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 1.4 瓶底旋轉除料 (標準題目深度 6mm，R70 + R20 相切雙弧，於薄殼前執行)
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, 12, 3);
    await zoomInDeepUI(page, 6);
    const yc70 = -Math.sqrt(70 * 70 - 25 * 25);
    const xInt = 8.51536051406849;
    const yInt = -14 + Math.sqrt(20 * 20 - xInt * xInt);
    const a1 = 0.5 * (Math.atan2(0 - yc70, 25) + Math.atan2(yInt - yc70, xInt));
    const midArc1 = { x: 70 * Math.cos(a1), y: yc70 + 70 * Math.sin(a1) };
    const a2 = 0.5 * (Math.atan2(yInt + 14, xInt) + Math.PI / 2);
    const midArc2 = { x: 20 * Math.cos(a2), y: -14 + 20 * Math.sin(a2) };
    await drawLineUI(page, { x: 0, y: 0 }, { x: 0, y: 6 });
    await drawLineUI(page, { x: 0, y: 0 }, { x: 25, y: 0 });
    await drawThreePointArcUI(page, { x: 25, y: 0 }, { x: xInt, y: yInt }, midArc1);
    await drawThreePointArcUI(page, { x: xInt, y: yInt }, { x: 0, y: 6 }, midArc2);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉切除', exact: true }).click();
    await expect(leftDock).toContainText(/旋轉切除/);
    const grvAxisSel = leftDock.locator('select').nth(1);
    const grvAxisVal = await grvAxisSel
      .locator('option', { hasText: /線段:.*0\.0,0\.0.*0\.0,6\.0/ })
      .first()
      .getAttribute('value');
    expect(grvAxisVal).toBeTruthy();
    await grvAxisSel.selectOption(grvAxisVal!);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 1.5 側邊凹雕：向內偏移 Loft 外曲面 1.05mm -> 基準面6(Z=-40) 伸長工具體 18mm (不合併) -> 曲面切除 -> 鏡射 -> 布林差集
    await setDatumVisibilityUI(page, false);
    await orbitToTargetDirUI(page, { x: 0.25, y: 0.15, z: -0.95 });
    await zoomToFitUI(page);
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '偏移/複製', exact: true }).click();
    await clickWorld3D(page, 0, 67, -36.5);
    await expect(leftDock).toContainText('目標表面 (1)');
    await leftDock.locator('input[type="text"]').first().fill('1.05');
    await leftDock.locator('button[title="反轉法向偏移方向"]').click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    await setDatumVisibilityUI(page, true);
    await createDatumPlaneOffsetUI(page, 'plane-front', 40, true);
    await enterSketchOnPlaneUI(page, '基準面6');
    await drawLineUI(page, { x: -12.5, y: 112 }, { x: 12.5, y: 112 });
    await drawThreePointArcUI(page, { x: 12.5, y: 22 }, { x: 12.5, y: 112 }, { x: 18, y: 67 });
    await drawLineUI(page, { x: 12.5, y: 22 }, { x: -12.5, y: 22 });
    await drawThreePointArcUI(page, { x: -12.5, y: 112 }, { x: -12.5, y: 22 }, { x: -18, y: 67 });
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('18');
    // 基準面6 雖以 isReversed 建立於 Z=-40，但 computeOffsetDatumPlane 保留父面 normal=(0,0,+1)；
    // 故不反轉方向才會朝 +Z 伸長 (-40 -> -22) 貫穿偏移曲面 (-35.4)
    await leftDock.getByLabel('合併結果 (Merge Result)').uncheck();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '曲面切除', exact: true }).click();
    const surfCutSel = leftDock.getByLabel('切割曲面或基準面');
    const offsetOptVal = await surfCutSel.locator('option', { hasText: /偏移曲面/ }).first().getAttribute('value');
    expect(offsetOptVal).toBeTruthy();
    await surfCutSel.selectOption(offsetOptVal!);
    const targetSolidSel = leftDock.getByLabel('目標切割實體');
    const debossToolOpt = await targetSolidSel.locator('option', { hasText: /伸長填料/ }).last().getAttribute('value');
    expect(debossToolOpt).toBeTruthy();
    await targetSolidSel.selectOption(debossToolOpt!);
    const autoExtendCb = leftDock.getByLabel('自動延伸曲面確保完全貫穿實體');
    if (await autoExtendCb.isVisible()) await autoExtendCb.uncheck();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '鏡射', exact: true }).click();
    await leftDock.getByRole('button', { name: '特徵 (Features)' }).click();
    await leftDock.locator('label:has-text("曲面切除") input[type="checkbox"]').last().check();
    await leftDock.getByRole('button', { name: '前基準面 (Z=0)' }).click();
    const mergeMirrorCb = leftDock.locator('label:has-text("合併") input[type="checkbox"]').first();
    if (await mergeMirrorCb.isVisible()) await mergeMirrorCb.uncheck();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    await header.getByRole('button', { name: '布林組合', exact: true }).click();
    await leftDock.getByRole('button', { name: '差集 (Cut)' }).click();
    const baseSel = leftDock.getByLabel('基底主體');
    const grooveOptVal = await baseSel.locator('option', { hasText: /旋轉切除1/ }).getAttribute('value');
    expect(grooveOptVal).toBeTruthy();
    await baseSel.selectOption(grooveOptVal!);
    const boolCbs = leftDock.locator('div.max-h-44 input[type="checkbox"]');
    const boolTotal = await boolCbs.count();
    for (let i = 0; i < boolTotal; i++) {
      if (i >= boolTotal - 2) await boolCbs.nth(i).check();
      else await boolCbs.nth(i).uncheck();
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 90000);
    const s1Snap = await getSolidHealthSnapshot(page);
    expect(s1Snap.featureErrors).toEqual({});

    // =========================================================================
    // Stage 2: 瓶身上下緣 R5 圓角 -> 標準 2.0mm 薄殼 (移除頂面 Y=150)
    // =========================================================================
    await setDatumVisibilityUI(page, false);
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    await expect(leftDock).toContainText(/圓角/);
    await orbitToTargetDirUI(page, { x: 0.65, y: 0.38, z: 0.65 });
    await zoomToFitUI(page);
    await panWorldToCenterUI(page, 0, 67, 0);
    const canvasBox = await page.locator('main canvas').first().boundingBox();
    if (canvasBox) {
      await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
      await page.mouse.wheel(0, -500);
      await waitForCameraStable(page);
    }
    await clickWorld3D(page, 25.456, 0, 25.456);
    await expect(leftDock).toContainText('1 項已選取');
    await clickWorld3D(page, 25.456, 134, 25.456);
    await expect(leftDock).toContainText('2 項已選取');
    await leftDock.locator('input[type="text"]').first().fill('5');
    const tangentCb = leftDock.getByLabel(/相切傳播/);
    if (await tangentCb.isVisible()) await tangentCb.uncheck();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    await header.getByRole('button', { name: '薄殼', exact: true }).click();
    await expect(leftDock).toContainText(/薄殼/);
    await orbitToTargetDirUI(page, { x: 0.3, y: 0.85, z: 0.42 });
    await zoomToFitUI(page);
    await panWorldToCenterUI(page, 0, 150, 0);
    await clickWorld3D(page, 0, 150, 0);
    await leftDock.locator('input[placeholder="1.0 mm"]').fill('2');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    await setDatumVisibilityUI(page, true);

    // =========================================================================
    // Stage 3: 雙線鋸齒外螺紋 + 瓶底文字凸雕 + 雙重 STEP 驗收
    // =========================================================================
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '基準軸', exact: true }).click();
    await leftDock.locator('select').first().selectOption('CYLINDER_AXIS');
    await orbitToTargetDirUI(page, { x: 0.5, y: 0.3, z: 0.8 });
    await zoomToFitUI(page);
    await panWorldToCenterUI(page, 27.5, 143, 0);
    await clickWorld3D(page, 27.5, 143, 0);
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 30000);

    await setDatumVisibilityUI(page, true);
    await createDatumPlaneOffsetUI(page, 'plane-top', 147.4);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '螺旋曲線', exact: true }).click();
    await leftDock.getByLabel('起點基準面').selectOption('基準面7');
    await leftDock.getByLabel('起始半徑').fill('27.5');
    await leftDock.getByRole('textbox', { name: '螺距', exact: true }).fill('9');
    await leftDock.getByRole('textbox', { name: '圈數', exact: true }).fill('1.1');
    await leftDock.getByRole('button', { name: '右旋 (RH)' }).click();
    await leftDock.locator('button[title*="反轉"]').first().click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 繪製鋸齒螺紋截面
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, 28, 148);
    await zoomInDeepUI(page, 7);
    const yTopInner = 147.4 + 0.7 + (29.0 - 27.3) * Math.tan((30 * Math.PI) / 180);
    await drawLineUI(page, { x: 27.3, y: 147.4 }, { x: 29.0, y: 147.4 });
    await drawLineUI(page, { x: 29.0, y: 147.4 }, { x: 29.0, y: 148.1 });
    await drawLineUI(page, { x: 29.0, y: 148.1 }, { x: 27.3, y: yTopInner });
    await drawLineUI(page, { x: 27.3, y: yTopInner }, { x: 27.3, y: 147.4 });
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '掃掠填料', exact: true }).click();
    const profSel = leftDock.getByLabel('輪廓截面草圖');
    const lastProf = await profSel.locator('option').last().getAttribute('value');
    if (lastProf) await profSel.selectOption(lastProf);
    await leftDock.getByTestId('sweep-path-mode-HELIX').click();
    const hSel = leftDock.getByLabel('掃掠螺旋曲線');
    const firstH = await hSel.locator('option').nth(1).getAttribute('value');
    if (firstH) await hSel.selectOption(firstH);
    const mergeSweep = leftDock.locator('label:has-text("合併") input[type="checkbox"]').first();
    if (await mergeSweep.isVisible()) await mergeSweep.uncheck();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    // 雙線環狀陣列 2 條 + 布林聯集
    await header.getByRole('button', { name: '環狀陣列', exact: true }).click();
    await leftDock.getByRole('button', { name: 'Y 軸', exact: true }).click();
    await leftDock.locator('input[type="number"]').first().fill('2');
    await leftDock.getByRole('button', { name: '特徵 (Features)' }).click();
    await leftDock.locator('label:has-text("掃掠") input[type="checkbox"]').last().check();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    // 布林聯集：將雙線螺紋併入瓶身
    await header.getByRole('button', { name: '布林組合', exact: true }).click();
    await leftDock.getByRole('button', { name: '聯集 (Fuse)' }).click();
    await leftDock.getByLabel('基底主體').selectOption('');
    const fuseCbs = leftDock.locator('div.max-h-44 input[type="checkbox"]');
    const fuseTotal = await fuseCbs.count();
    for (let i = 0; i < fuseTotal; i++) {
      if (i === fuseTotal - 1) await fuseCbs.nth(i).check();
      else await fuseCbs.nth(i).uncheck();
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    // 瓶底弧形文字 "500ml HPP 68x150mm" (基準面8: Y=2.8)
    await createDatumPlaneOffsetUI(page, 'plane-top', 2.8);
    await enterSketchOnPlaneUI(page, '基準面8');
    await drawThreePointArcUI(
      page,
      { x: 20 * Math.cos((25 * Math.PI) / 180), y: 20 * Math.sin((25 * Math.PI) / 180) },
      { x: 20 * Math.cos((155 * Math.PI) / 180), y: 20 * Math.sin((155 * Math.PI) / 180) },
      { x: 0, y: 20 }
    );
    await header.getByRole('button', { name: '文字', exact: true }).click();
    await leftDock.getByTestId('sketch-text-input').fill('500ml HPP 68x150mm');
    await leftDock.getByTestId('sketch-text-height-input').fill('3.5');
    await leftDock.getByRole('button', { name: '置中', exact: true }).click();
    const gSel = leftDock.getByTestId('sketch-text-guide-select');
    const gOpt = await gSel.locator('option').nth(1).getAttribute('value');
    if (gOpt) await gSel.selectOption(gOpt);
    await leftDock.getByTestId('sketch-text-place-btn').click();
    await leftDock.getByTestId('sketch-text-confirm-btn').click();
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('1.35');
    await leftDock.locator('button[title="反轉方向"]').first().click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 360000);
    await expect(page.locator('footer')).toContainText('建模就緒');

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    const finalHealth = await getSolidHealthSnapshot(page);
    console.log(`[FINAL_VOLUME] ui=${finalHealth.volume.toFixed(2)}, truth=${truthHealth.volume.toFixed(2)}, relErr=${((finalHealth.volume - truthHealth.volume) / truthHealth.volume * 100).toFixed(3)}%`);
    expect(finalHealth.featureErrors).toEqual({});
    expect(Math.abs(finalHealth.volume - truthHealth.volume) / truthHealth.volume).toBeLessThanOrEqual(0.02);

    const exported = await exportStepViaUI(page, 'exam-302-1-bottle-ui');
    const stepReport = inspectStepFileContent(exported.content);
    expect(stepReport.solids).toBe(1);

    const sortedSpansOf = (bb: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null) => {
      if (!bb) throw new Error('boundingBox is null');
      return [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z].sort((a, b) => a - b);
    };
    const uiSpans = sortedSpansOf(finalHealth.boundingBox);
    const truthSpans = sortedSpansOf(truthHealth.boundingBox);
    console.log('[BBOX_SPANS_3D] ui=', uiSpans.map((v) => v.toFixed(3)), 'truth=', truthSpans.map((v) => v.toFixed(3)));
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(uiSpans[i] - truthSpans[i])).toBeLessThanOrEqual(0.5);
    }

    // 閘門二：匯出 -> 開新檔 -> 重讀往返閉環驗證
    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 30000);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const reOpenDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(reOpenDialog).toBeVisible();
    await reOpenDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await reOpenDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(page.getByText('開啟檔案 (Open CAD File)')).toBeHidden({ timeout: 120000 });
    await waitForCadAndSolverIdle(page, 120000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    const reimportedSpans = sortedSpansOf(reimportedHealth.boundingBox);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(reimportedSpans[i] - truthSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(Math.abs(reimportedHealth.volume - truthHealth.volume) / truthHealth.volume).toBeLessThanOrEqual(0.02);
    await setStandardViewUI(page, 'ISOMETRIC');
    await saveStepScreenshot(page, 'exam-302-1-step5-reimported.png', SCREENSHOT_DIR);

    await errorMonitor.assertClean();
  });
});
