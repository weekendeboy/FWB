/**
 * 15200-1060308 (2/3 調理機旋轉切刀) — 平板全 UI 模擬 E2E 與雙重 STEP 驗收測試
 * File: FreeWebCad/e2e/tablet/exam-308-2-blade.tablet.spec.ts
 *
 * 對齊桌機版基準 FreeWebCad/e2e/exam-308-2-blade.spec.ts：
 * 1. 完整保留 Stage 1 (刀片主輪廓 Pad 0.75 → 刀尖 R5+5° 對稱 Pocket 2 → 基準面4 Z=0.25 & 基準面5 Z=0.75 → 放樣除料開鋒)
 *    與 Stage 2 (Ø3 孔 + 智慧型尺寸 → Pocket 2 → 4×環狀陣列 → 中心孔 Ø28.4 + 4×R4 耳 + Ø3.5 鍵槽 → Pocket 2)
 *    之全部幾何/拓撲驗收標準，不放寬任何體積誤差、面數、圓柱面數或 B-Spline 面數斷言。
 * 2. 所有基準面進入草圖、智慧型尺寸、Pad/Pocket 數值輸入、草圖確認、特徵開啟皆透過 tabletExamHelper.ts
 *    真實平板 UI 路徑完成（驗證 tracker.keypadCount >= 5）。
 * 3. 完成實體後驗證單指 Orbit 與雙指 Pinch/Pan 觸控導覽，並通過雙重 STEP 驗收閘門。
 * 4. 所有診斷截圖與匯出 STEP 一律寫入 test-results/tablet-308/。
 */

import * as path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  sketch2DToCanvasScreen,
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
  createKeypadTracker,
  enterSketchOnPlaneTabletUI,
  openFeatureFromRibbonTabletUI,
  selectSketchToolTabletUI,
  finishSketchToolTabletUI,
  fillTabletNumberInput,
  fitSketchPointsInTabletViewport,
  placeSmartDimensionTabletUI,
  confirmSketchTabletUI,
  exerciseTabletTouchNavigation,
  type FingerScreenshotHook,
  type TabletKeypadTracker,
} from './helpers/tabletExamHelper';

const TABLET_308_OUT_DIR = 'test-results/tablet-308';

interface Pt2 {
  x: number;
  y: number;
}

function circleCenterFromTwoPoints(p1: Pt2, p2: Pt2, radius: number, pickRightSide: boolean): Pt2 {
  const mx = (p1.x + p2.x) / 2;
  const my = (p1.y + p2.y) / 2;
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const d = Math.hypot(dx, dy);
  const h = Math.sqrt(Math.max(0, radius * radius - (d / 2) * (d / 2)));
  const nx = -dy / d;
  const ny = dx / d;
  const sign = pickRightSide ? -1 : 1;
  return { x: mx + sign * h * nx, y: my + sign * h * ny };
}

function circleIntersections(
  c1: { x: number; y: number; r: number },
  c2: { x: number; y: number; r: number }
): Pt2[] {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (d > c1.r + c2.r + 1e-9 || d < Math.abs(c1.r - c2.r) - 1e-9 || d < 1e-9) return [];
  const a = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, c1.r * c1.r - a * a));
  const px = c1.x + (a * dx) / d;
  const py = c1.y + (a * dy) / d;
  return [
    { x: px + (h * -dy) / d, y: py + (h * dx) / d },
    { x: px - (h * -dy) / d, y: py - (h * dx) / d },
  ];
}

function arcMidpoint(center: Pt2, radius: number, startPt: Pt2, endPt: Pt2, ccw: boolean, t = 0.5): Pt2 {
  let a1 = Math.atan2(startPt.y - center.y, startPt.x - center.x);
  let a2 = Math.atan2(endPt.y - center.y, endPt.x - center.x);
  if (ccw) {
    while (a2 <= a1) a2 += 2 * Math.PI;
  } else {
    while (a2 >= a1) a2 -= 2 * Math.PI;
  }
  const mid = a1 + (a2 - a1) * t;
  return { x: center.x + radius * Math.cos(mid), y: center.y + radius * Math.sin(mid) };
}

async function createDatumPlaneOffsetZTabletUI(
  page: Page,
  offsetMm: number,
  tracker: TabletKeypadTracker
): Promise<void> {
  const drawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '基準面');
  await expect(drawer).toContainText(/基準面|Datum Plane/);

  await drawer.locator('select').first().selectOption('plane-front');
  await fillTabletNumberInput(page, drawer.getByTestId('datum-offset-input'), offsetMm, tracker);

  const confirmBtn = drawer.getByRole('button', { name: '確認套用' });
  await confirmBtn.scrollIntoViewIfNeeded();
  await confirmBtn.click();
  await waitForCadAndSolverIdle(page, 45_000);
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

async function drawCircleTabletUI(page: Page, cx: number, cy: number, radius: number): Promise<void> {
  await selectSketchToolTabletUI(page, '圓形');
  await clickSketch2DWithFinger(page, cx, cy, '圓心');
  await clickSketch2DWithFinger(page, cx + radius, cy, '圓周點');
  await finishSketchToolTabletUI(page);
}

async function executePadTabletUI(
  page: Page,
  depth: number,
  tracker: TabletKeypadTracker,
  screenshotHook?: FingerScreenshotHook
): Promise<void> {
  const drawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '伸長填料');
  await expect(drawer).toContainText(/伸長填料|Pad/);

  await fillTabletNumberInput(page, drawer.getByTestId('pad-depth-input'), depth, tracker, screenshotHook);

  const confirmBtn = drawer.getByRole('button', { name: '確認套用' });
  await confirmBtn.scrollIntoViewIfNeeded();
  await confirmBtn.click();
  await waitForCadAndSolverIdle(page, 45_000);
}

async function executePocketSymmetricTabletUI(
  page: Page,
  depth: number,
  tracker: TabletKeypadTracker
): Promise<void> {
  const drawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '伸長除料');
  await expect(drawer).toContainText(/伸長除料|Pocket/);

  await drawer.locator('select').nth(1).selectOption('MID_PLANE');
  await fillTabletNumberInput(page, drawer.getByTestId('pocket-depth-input'), depth, tracker);

  const confirmBtn = drawer.getByRole('button', { name: '確認套用' });
  await confirmBtn.scrollIntoViewIfNeeded();
  await confirmBtn.click();
  await waitForCadAndSolverIdle(page, 45_000);
}

async function executeCircularPatternZTabletUI(
  page: Page,
  featureMatch: string,
  count: number,
  tracker: TabletKeypadTracker
): Promise<void> {
  const drawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '環狀陣列');
  await expect(drawer).toContainText(/環狀陣列|Circular/);

  const zAxisBtn = drawer.getByRole('button', { name: 'Z 軸', exact: true });
  await zAxisBtn.scrollIntoViewIfNeeded();
  await zAxisBtn.click();

  await fillTabletNumberInput(page, drawer.locator('input[type="number"]').first(), count, tracker);

  const featuresTabBtn = drawer.getByRole('button', { name: '特徵 (Features)' });
  await featuresTabBtn.scrollIntoViewIfNeeded();
  await featuresTabBtn.click();

  const targetCheckbox = drawer
    .locator('label', { hasText: featureMatch })
    .last()
    .locator('input[type="checkbox"]');
  await targetCheckbox.scrollIntoViewIfNeeded();
  await targetCheckbox.check();

  const confirmBtn = drawer.getByRole('button', { name: '確認套用' });
  await confirmBtn.scrollIntoViewIfNeeded();
  await confirmBtn.click();
  await waitForCadAndSolverIdle(page, 45_000);
}

test.describe('Tablet Exam 15200-1060308 2/3 (調理機旋轉切刀) — 平板全 UI 模擬與雙重 STEP 驗收', () => {
  test('完整平板全 UI 建模 (Stage 1 -> Stage 2) + 觸控導覽 + 雙重 STEP 驗收閘門', async ({
    page,
    context,
  }) => {
    test.setTimeout(180_000);
    const monitor = attachCadErrorMonitor(page);
    const tracker = createKeypadTracker();

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30_000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30_000 });
    await waitForCadAndSolverIdle(page, 30_000);

    const layoutMode = await assertTabletShellReady(page);
    const orientationDir = layoutMode === 'TABLET_PORTRAIT' ? 'portrait' : 'landscape';
    const orientOutDir = `${TABLET_308_OUT_DIR}/${orientationDir}`;
    console.log('[Tablet 308-2 LayoutMode]', layoutMode);

    // =========================================================================
    // 前置唯讀量測標準檔 308-2-2.stp (Ground Truth)
    // =========================================================================
    const fixturePath = path.resolve(process.cwd(), 'e2e/fixtures/308-2-2.stp');
    const truthNode = await measureGroundTruthStepNode(fixturePath);
    const truthReport = truthNode.report;
    const truthVolume = truthNode.volume;
    expect(truthVolume).toBeGreaterThan(500);

    const header = page.locator('header');
    await page.locator('button[title*="整頁模式 / 最適大小"]').click();
    await waitForCameraStable(page);
    console.log('[Ground Truth 308-2-2.stp]', {
      volume: truthVolume,
      faces: truthReport.faces,
      planes: truthReport.planes,
      cylinders: truthReport.cylindricalSurfaces,
      bsplines: truthReport.bsplineSurfaces,
      sortedSpans: truthReport.bbox.sortedSpans,
    });

    // 計算幾何關鍵點 (與桌機基準 100% 一致)
    const deg = Math.PI / 180;
    const pTopLeft: Pt2 = { x: -45, y: 23 };
    const pTopRight: Pt2 = { x: -38, y: 23 };
    const pStepRight: Pt2 = { x: -10, y: -Math.sqrt(22 * 22 - 10 * 10) };
    const pStepLeft: Pt2 = {
      x: pStepRight.x - 5 * Math.cos(10 * deg),
      y: pStepRight.y + 5 * Math.sin(10 * deg),
    };
    const cR55 = circleCenterFromTwoPoints(pTopLeft, pStepLeft, 55, false);
    const cR5Inner: Pt2 = { x: -23.5, y: Math.sqrt(27 * 27 - 23.5 * 23.5) };
    const p22to5: Pt2 = { x: cR5Inner.x * (22 / 27), y: cR5Inner.y * (22 / 27) };
    const cR30Candidates = circleIntersections(
      { x: pTopRight.x, y: pTopRight.y, r: 30 },
      { x: cR5Inner.x, y: cR5Inner.y, r: 25 }
    );
    const cR30 = cR30Candidates[0].y > cR30Candidates[1].y ? cR30Candidates[0] : cR30Candidates[1];
    const p5to30: Pt2 = {
      x: cR30.x + (cR5Inner.x - cR30.x) * (30 / 25),
      y: cR30.y + (cR5Inner.y - cR30.y) * (30 / 25),
    };

    // =========================================================================
    // Stage 1: 主輪廓長出 0.75mm -> 刀尖 R5/5° 除料 -> 基準面4/5 + 放樣除料開鋒
    // =========================================================================
    // Step 1: 主輪廓草圖 + 伸長填料 0.75mm
    const step1ArcMid = arcMidpoint(cR55, 55, pTopLeft, pStepLeft, true);
    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await fitSketchPointsInTabletViewport(page, [
      pTopRight,
      pTopLeft,
      pStepLeft,
      pStepRight,
      { x: 22, y: 0 },
      p22to5,
      p5to30,
      step1ArcMid,
    ]);
    await drawLineTabletUI(page, pTopRight, pTopLeft);
    await selectSketchToolTabletUI(page, '三點弧', '選擇圓弧類型');
    await clickSketch2DWithFinger(page, pTopLeft.x, pTopLeft.y, '圓弧起點');
    const pStepLeftScr = await sketch2DToCanvasScreen(page, pStepLeft.x, pStepLeft.y);
    const { report: sketchFingerReport } = await captureFingerScreenshot(
      page,
      [{ x: pStepLeftScr.clientX, y: pStepLeftScr.clientY, label: '草圖落點 pStepLeft', angleDeg: -45 }],
      '01-sketch-point-finger.png',
      orientOutDir
    );
    console.log('[Finger Audit] 01-sketch-point-finger', sketchFingerReport);
    await clickSketch2DWithFinger(page, pStepLeft.x, pStepLeft.y, 'pStepLeft');
    await clickSketch2DWithFinger(page, step1ArcMid.x, step1ArcMid.y, '圓弧中點');
    await finishSketchToolTabletUI(page);
    await drawLineTabletUI(page, pStepLeft, pStepRight);
    await drawThreePointArcTabletUI(page, pStepRight, p22to5, { x: 22, y: 0 });
    await drawThreePointArcTabletUI(page, p22to5, p5to30, arcMidpoint(cR5Inner, 5, p22to5, p5to30, false));
    await drawThreePointArcTabletUI(page, p5to30, pTopRight, arcMidpoint(cR30, 30, p5to30, pTopRight, false));
    await confirmSketchTabletUI(page);
    await executePadTabletUI(page, 0.75, tracker, {
      fileName: '02-pad-keypad-finger.png',
      subDir: orientOutDir,
      label: 'Pad 小鍵盤輸入',
    });
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // Step 2: 刀尖 R5 + 5° 除料
    const dir5: Pt2 = { x: Math.cos(-5 * deg), y: Math.sin(-5 * deg) };
    const n5Down: Pt2 = { x: -dir5.y, y: dir5.x };
    const linePt: Pt2 = { x: pTopLeft.x - 5 * n5Down.x, y: pTopLeft.y - 5 * n5Down.y };
    const vx = linePt.x - cR30.x;
    const vy = linePt.y - cR30.y;
    const B = 2 * (vx * dir5.x + vy * dir5.y);
    const C = vx * vx + vy * vy - 35 * 35;
    const disc = Math.sqrt(Math.max(0, B * B - 4 * C));
    const t1 = (-B - disc) / 2;
    const t2 = (-B + disc) / 2;
    const tPick = Math.abs(t1) < Math.abs(t2) ? t1 : t2;
    const cR5Tip: Pt2 = { x: linePt.x + tPick * dir5.x, y: linePt.y + tPick * dir5.y };
    const pTipLine: Pt2 = { x: cR5Tip.x + 5 * n5Down.x, y: cR5Tip.y + 5 * n5Down.y };
    const pTipR30: Pt2 = {
      x: cR30.x + (cR5Tip.x - cR30.x) * (30 / 35),
      y: cR30.y + (cR5Tip.y - cR30.y) * (30 / 35),
    };

    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await fitSketchPointsInTabletViewport(page, [
      pTopLeft,
      pTipLine,
      pTipR30,
      { x: -35, y: 25 },
      { x: -45, y: 25 },
    ]);
    await drawLineTabletUI(page, pTopLeft, pTipLine);
    await drawThreePointArcTabletUI(page, pTipLine, pTipR30, arcMidpoint(cR5Tip, 5, pTipLine, pTipR30, false));
    await drawLineTabletUI(page, pTipR30, { x: -35, y: 25 });
    await drawLineTabletUI(page, { x: -35, y: 25 }, { x: -45, y: 25 });
    await drawLineTabletUI(page, { x: -45, y: 25 }, pTopLeft);
    await confirmSketchTabletUI(page);
    await executePocketSymmetricTabletUI(page, 2, tracker);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // Step 3: 基準面4 (Z=0.25) 與 基準面5 (Z=0.75) + 放樣除料開鋒
    await createDatumPlaneOffsetZTabletUI(page, 0.25, tracker);
    await createDatumPlaneOffsetZTabletUI(page, 0.75, tracker);

    const pBevelTop: Pt2 = { x: pTopLeft.x + 4 * dir5.x, y: pTopLeft.y + 4 * dir5.y };
    const dir10: Pt2 = { x: Math.cos(10 * deg), y: -Math.sin(10 * deg) };
    const pBevelBot: Pt2 = { x: pStepLeft.x + 2 * dir10.x, y: pStepLeft.y + 2 * dir10.y };
    const cR525 = circleCenterFromTwoPoints(pBevelTop, pBevelBot, 52.5, false);
    const pOutTop: Pt2 = { x: pTopLeft.x - 5 * dir5.x, y: pTopLeft.y - 5 * dir5.y };
    const pOutBot: Pt2 = { x: pStepLeft.x - 5 * dir10.x, y: pStepLeft.y - 5 * dir10.y };
    const cR60Out = circleCenterFromTwoPoints(pOutTop, pOutBot, 60, false);

    // 上截面草圖 (基準面5, Z=0.75)
    await enterSketchOnPlaneTabletUI(page, '基準面5');
    await fitSketchPointsInTabletViewport(page, [
      pBevelTop,
      pBevelBot,
      pOutBot,
      pOutTop,
      arcMidpoint(cR60Out, 60, pOutBot, pOutTop, false),
    ]);
    await drawThreePointArcTabletUI(page, pBevelTop, pBevelBot, arcMidpoint(cR525, 52.5, pBevelTop, pBevelBot, true));
    await drawLineTabletUI(page, pBevelBot, pOutBot);
    await drawThreePointArcTabletUI(page, pOutBot, pOutTop, arcMidpoint(cR60Out, 60, pOutBot, pOutTop, false));
    await drawLineTabletUI(page, pOutTop, pBevelTop);
    await confirmSketchTabletUI(page);

    // 下截面草圖 (基準面4, Z=0.25)
    await enterSketchOnPlaneTabletUI(page, '基準面4');
    await fitSketchPointsInTabletViewport(page, [
      pTopLeft,
      pStepLeft,
      pOutBot,
      pOutTop,
      arcMidpoint(cR60Out, 60, pOutBot, pOutTop, false),
    ]);
    await drawThreePointArcTabletUI(page, pTopLeft, pStepLeft, arcMidpoint(cR55, 55, pTopLeft, pStepLeft, true));
    await drawLineTabletUI(page, pStepLeft, pOutBot);
    await drawThreePointArcTabletUI(page, pOutBot, pOutTop, arcMidpoint(cR60Out, 60, pOutBot, pOutTop, false));
    await drawLineTabletUI(page, pOutTop, pTopLeft);
    await confirmSketchTabletUI(page);

    // 放樣除料
    const loftDrawer = await openFeatureFromRibbonTabletUI(page, '特徵 (Features)', '放樣除料');
    await expect(loftDrawer).toContainText(/放樣除料|Loft Cut/);

    const sectionPicker = loftDrawer.locator('select[aria-label="加入放樣截面"]');
    await sectionPicker.scrollIntoViewIfNeeded();
    while ((await loftDrawer.locator('[data-testid^="loft-section-row-"]').count()) < 2) {
      const options = await sectionPicker.locator('option').allTextContents();
      const validIdx = options.findIndex((t) => !t.startsWith('--'));
      if (validIdx < 0) break;
      await sectionPicker.selectOption({ index: validIdx });
    }
    await expect(loftDrawer.locator('[data-testid^="loft-section-row-"]')).toHaveCount(2);

    const loftConfirmBtn = loftDrawer.getByRole('button', { name: '確認套用' });
    await loftConfirmBtn.scrollIntoViewIfNeeded();
    await loftConfirmBtn.click();
    await waitForCadAndSolverIdle(page, 45_000);

    const s1Health = await getSolidHealthSnapshot(page);
    console.log('[Tablet Stage 1 Health]', { volume: s1Health.volume, errors: s1Health.featureErrors });
    expect(s1Health.featureErrors).toEqual({});
    await clearVirtualFingers(page);
    await saveStepScreenshot(page, '04-stage1-loft-result.png', orientOutDir);

    // =========================================================================
    // Stage 2: Ø3 孔 (含智慧型尺寸小鍵盤輸入) -> 4×環狀陣列 -> 中心孔 Ø28.4 / 4×R4耳 / Ø3.5 鍵槽
    // =========================================================================
    // Step 4: Ø3 孔 (R=16, 45°)
    const hPos: Pt2 = { x: 16 * Math.cos(Math.PI / 4), y: 16 * Math.sin(Math.PI / 4) };
    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await fitSketchPointsInTabletViewport(page, [
      { x: hPos.x - 2, y: hPos.y - 2 },
      { x: hPos.x + 4, y: hPos.y + 4 },
    ]);
    await drawCircleTabletUI(page, hPos.x, hPos.y, 1.5);
    await placeSmartDimensionTabletUI(
      page,
      [{ x: hPos.x + 1.5, y: hPos.y }],
      { x: hPos.x + 3.0, y: hPos.y + 3.0 },
      '3',
      tracker,
      {
        fileName: '03-smart-dim-keypad-finger.png',
        subDir: orientOutDir,
        label: '尺寸小鍵盤按 3',
      }
    );
    await confirmSketchTabletUI(page);
    await executePocketSymmetricTabletUI(page, 2, tracker);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // Step 5: 環狀陣列 4× (Z 軸)
    await executeCircularPatternZTabletUI(page, '伸長除料', 4, tracker);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // Step 6: 中心孔 Ø28.4 + 4×R4 耳 + Ø3.5 鍵槽
    const earCenters: Pt2[] = [
      { x: hPos.x, y: hPos.y },
      { x: -hPos.x, y: hPos.y },
      { x: -hPos.x, y: -hPos.y },
      { x: hPos.x, y: -hPos.y },
    ];
    const keyCenter: Pt2 = { x: -14.25, y: 0 };
    const keyHits = circleIntersections({ x: 0, y: 0, r: 14.2 }, { x: keyCenter.x, y: keyCenter.y, r: 1.75 });
    const keyTop = keyHits[0].y > keyHits[1].y ? keyHits[0] : keyHits[1];
    const keyBot = keyHits[0].y < keyHits[1].y ? keyHits[0] : keyHits[1];

    const earArcs = earCenters.map((ec) => {
      const pts = circleIntersections({ x: 0, y: 0, r: 14.2 }, { x: ec.x, y: ec.y, r: 4 });
      const baseAng = Math.atan2(ec.y, ec.x);
      const relAng = (p: Pt2) => {
        let a = Math.atan2(p.y, p.x) - baseAng;
        while (a > Math.PI) a -= 2 * Math.PI;
        while (a < -Math.PI) a += 2 * Math.PI;
        return a;
      };
      const pFirst = relAng(pts[0]) < relAng(pts[1]) ? pts[0] : pts[1];
      const pSecond = relAng(pts[0]) < relAng(pts[1]) ? pts[1] : pts[0];
      return { ec, pFirst, pSecond };
    });

    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await fitSketchPointsInTabletViewport(page, [
      { x: -18.5, y: -18.5 },
      { x: 18.5, y: 18.5 },
    ]);

    for (let i = 0; i < 4; i++) {
      const curr = earArcs[i];
      const next = earArcs[(i + 1) % 4];
      await drawThreePointArcTabletUI(
        page,
        curr.pFirst,
        curr.pSecond,
        arcMidpoint(curr.ec, 4, curr.pFirst, curr.pSecond, false)
      );
      if (i === 1) {
        await drawThreePointArcTabletUI(
          page,
          curr.pSecond,
          keyTop,
          arcMidpoint({ x: 0, y: 0 }, 14.2, curr.pSecond, keyTop, true)
        );
        // 放大鍵槽局部區域避免 3.48mm 端點誤吸附
        await fitSketchPointsInTabletViewport(page, [
          { x: -16.5, y: -2.2 },
          { x: -12, y: 2.2 },
        ]);
        await drawThreePointArcTabletUI(page, keyTop, keyBot, { x: -16, y: 0 });
        await fitSketchPointsInTabletViewport(page, [
          { x: -18.5, y: -18.5 },
          { x: 18.5, y: 18.5 },
        ]);

        await drawThreePointArcTabletUI(
          page,
          keyBot,
          next.pFirst,
          arcMidpoint({ x: 0, y: 0 }, 14.2, keyBot, next.pFirst, true)
        );
      } else {
        await drawThreePointArcTabletUI(
          page,
          curr.pSecond,
          next.pFirst,
          arcMidpoint({ x: 0, y: 0 }, 14.2, curr.pSecond, next.pFirst, true)
        );
      }
    }
    await confirmSketchTabletUI(page);
    await executePocketSymmetricTabletUI(page, 2, tracker);

    // 確認 CadNumericKeypad 確實被用於草圖智慧型尺寸與 Pad/Pocket 深度輸入
    console.log('[Tablet 308-2 Keypad Usage]', tracker);
    expect(
      tracker.keypadCount,
      '建模過程至少需透過 CadNumericKeypad 完成 5 次尺寸/深度輸入'
    ).toBeGreaterThanOrEqual(5);

    const finalHealth = await getSolidHealthSnapshot(page);
    expect(finalHealth.featureErrors).toEqual({});
    expect(finalHealth.volume).toBeGreaterThan(500);
    const volErrPct = Math.abs(finalHealth.volume - truthVolume) / truthVolume;
    console.log('[Tablet Stage 2 Final Health]', {
      modeledVolume: finalHealth.volume,
      truthVolume,
      volErrPct: +(volErrPct * 100).toFixed(4),
    });
    expect(volErrPct).toBeLessThanOrEqual(0.02);
    await clearVirtualFingers(page);
    await saveStepScreenshot(page, '308-2-tablet-stage2.png', orientOutDir);

    // 平板單指 Orbit 與雙指 Pinch/Pan 觸控導覽驗證（中段拍攝雙假手指截圖）
    const cdp = await context.newCDPSession(page);
    await exerciseTabletTouchNavigation(page, cdp, {
      screenshotDir: orientOutDir,
      screenshotPrefix: '05-touch-pinch',
    });

    // =========================================================================
    // 雙重 STEP 驗收閘門（輸出至 test-results/tablet-308/）
    // =========================================================================
    // Gate 1: ExportDialog 匯出 STEP 並與標準檔 308-2-2.stp 幾何/拓撲比對
    const exported = await exportStepViaUI(page, 'exam-308-2-tablet-exported', TABLET_308_OUT_DIR);
    const stepReport = inspectStepFileContent(exported.content);
    console.log('[Tablet Gate 1 STEP Comparison]', {
      modeled: {
        solids: stepReport.solids,
        faces: stepReport.faces,
        planes: stepReport.planes,
        cylinders: stepReport.cylindricalSurfaces,
        bsplines: stepReport.bsplineSurfaces,
        sortedSpans: stepReport.bbox.sortedSpans,
      },
      truth: {
        solids: truthReport.solids,
        faces: truthReport.faces,
        planes: truthReport.planes,
        cylinders: truthReport.cylindricalSurfaces,
        bsplines: truthReport.bsplineSurfaces,
        sortedSpans: truthReport.bbox.sortedSpans,
      },
    });

    expect(stepReport.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(stepReport.bbox.sortedSpans[i] - truthReport.bbox.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(stepReport.faces).toBeGreaterThanOrEqual(truthReport.faces);
    expect(stepReport.faces).toBeLessThanOrEqual(truthReport.faces + 1);
    expect(stepReport.planes).toBeGreaterThanOrEqual(truthReport.planes);
    expect(stepReport.planes).toBeLessThanOrEqual(truthReport.planes + 1);
    expect(stepReport.cylindricalSurfaces).toBe(truthReport.cylindricalSurfaces);
    expect(stepReport.bsplineSurfaces).toBe(truthReport.bsplineSurfaces);

    // Gate 2: 開新檔 -> OpenFileDialog 重讀閉環驗證（比對體積與面數）
    const newDocBtn = header.getByTestId('btn-new-document');
    await newDocBtn.scrollIntoViewIfNeeded();
    await newDocBtn.click();
    await waitForCadAndSolverIdle(page, 30_000);
    expect((await getSolidHealthSnapshot(page)).payloadCount).toBe(0);

    const openBtn = header.getByRole('button', { name: '開啟', exact: true });
    await openBtn.scrollIntoViewIfNeeded();
    await openBtn.click();
    const reopenDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(reopenDialog).toBeVisible();
    await reopenDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await reopenDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(reopenDialog).toBeHidden({ timeout: 30_000 });
    await waitForCadAndSolverIdle(page, 45_000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    expect(reimportedHealth.boundingBox).not.toBeNull();
    expect(Math.abs(reimportedHealth.boundingBox!.spanX - finalHealth.boundingBox!.spanX)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reimportedHealth.boundingBox!.spanY - finalHealth.boundingBox!.spanY)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reimportedHealth.boundingBox!.spanZ - finalHealth.boundingBox!.spanZ)).toBeLessThanOrEqual(0.5);

    const reimportedVolErrPct = Math.abs(reimportedHealth.volume - finalHealth.volume) / finalHealth.volume;
    expect(reimportedVolErrPct).toBeLessThanOrEqual(0.02);

    const reimportedNodeTruth = await measureGroundTruthStepNode(exported.filePath);
    expect(reimportedNodeTruth.report.faces).toBe(stepReport.faces);
    expect(Math.abs(reimportedNodeTruth.volume - truthVolume) / truthVolume).toBeLessThanOrEqual(0.02);

    await setStandardViewUI(page, '等角視圖');
    await clearVirtualFingers(page);
    await saveStepScreenshot(page, '308-2-tablet-reimported.png', TABLET_308_OUT_DIR);

    await monitor.assertClean();
  });
});
