/**
 * 15200-1060308 (2/3 調理機旋轉切刀) 100% 全 UI 操作模擬 Playwright E2E 測試
 * File: FreeWebCad/e2e/exam-308-2-blade.spec.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md 兩階段驗證法（階段二）：
 * 1. 前置唯讀量測標準檔 308-2-2.stp (體積、包圍盒、面數與曲面分類) 並新建空白文件
 * 2. 100% 全 UI 操作建構 Stage 1 (主輪廓長出 -> 刀尖 R5/5° 除料 -> 基準面4/5 + 放樣除料開鋒)
 *    -> Stage 2 (Ø3 孔 -> 4×環狀陣列 -> 中心孔 Ø28.4/4×R4耳/Ø3.5鍵槽)
 * 3. 通過 Playbook §6 雙重 STEP 驗收閘門（Gate 1 幾何/拓撲比對 + Gate 2 匯出->新建->重讀閉環）
 */

import * as path from 'node:path';
import { test, expect, Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  zoomViewportByWheel,
  sketch2DToCanvasScreen,
  selectSketchRibbonToolUI,
  confirmSketchViaUI,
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

async function createDatumPlaneOffsetZUI(page: Page, offsetMm: number): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText(/基準面|Datum Plane/);

  await leftDock.locator('select').first().selectOption('plane-front');
  await leftDock.getByTestId('datum-offset-input').fill(String(offsetMm));
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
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

async function executePadUI(page: Page, depth: number): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '伸長填料' }).click();
  await expect(leftDock).toContainText(/伸長填料|Pad/);
  await leftDock.locator('input[placeholder*="20"]').first().fill(String(depth));
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function executePocketSymmetricUI(page: Page, depth: number): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '伸長除料' }).click();
  await expect(leftDock).toContainText(/伸長除料|Pocket/);

  await leftDock.locator('select').nth(1).selectOption('MID_PLANE');
  await leftDock.locator('input[placeholder*="10"]').first().fill(String(depth));
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function executeCircularPatternZUI(page: Page, featureMatch: string, count: number): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '環狀陣列', exact: true }).click();
  await expect(leftDock).toContainText(/環狀陣列|Circular/);

  await leftDock.getByRole('button', { name: 'Z 軸', exact: true }).click();
  await leftDock.locator('input[type="number"]').first().fill(String(count));
  await leftDock.getByRole('button', { name: '特徵 (Features)' }).click();

  const targetCheckbox = leftDock
    .locator('label', { hasText: featureMatch })
    .last()
    .locator('input[type="checkbox"]');
  await targetCheckbox.check();

  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

test.describe('Exam 15200-1060308 2/3 (調理機旋轉切刀) — 100% 全 UI 模擬與雙重 STEP 驗收', () => {
  test('完整全 UI 建模 (Stage 1 -> Stage 2) 並通過雙重 STEP 驗收閘門', async ({ page }) => {
    test.setTimeout(600_000);
    const monitor = attachCadErrorMonitor(page);

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });
    await waitForCadAndSolverIdle(page, 30000);

    // =========================================================================
    // 前置唯讀量測標準檔 308-2-2.stp (Ground Truth，Node OCCT 計算，省去瀏覽器開檔重繪)
    // =========================================================================
    const fixturePath = path.resolve(process.cwd(), 'e2e/fixtures/308-2-2.stp');
    const truthNode = await measureGroundTruthStepNode(fixturePath);
    const truthReport = truthNode.report;
    const truthVolume = truthNode.volume;
    expect(truthVolume).toBeGreaterThan(500);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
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

    // 計算幾何關鍵點 (與 Stage 1 無頭測試 100% 一致)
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
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, -12, 2);
    await zoomInDeepUI(page, 2);
    await drawLineUI(page, pTopRight, pTopLeft);
    await drawThreePointArcUI(page, pTopLeft, pStepLeft, arcMidpoint(cR55, 55, pTopLeft, pStepLeft, true));
    await drawLineUI(page, pStepLeft, pStepRight);
    await drawThreePointArcUI(page, pStepRight, p22to5, { x: 22, y: 0 });
    await drawThreePointArcUI(page, p22to5, p5to30, arcMidpoint(cR5Inner, 5, p22to5, p5to30, false));
    await drawThreePointArcUI(page, p5to30, pTopRight, arcMidpoint(cR30, 30, p5to30, pTopRight, false));
    await confirmSketchViaUI(page);
    await executePadUI(page, 0.75);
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

    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, -40, 21);
    await zoomInDeepUI(page, 4);
    await drawLineUI(page, pTopLeft, pTipLine);
    await drawThreePointArcUI(page, pTipLine, pTipR30, arcMidpoint(cR5Tip, 5, pTipLine, pTipR30, false));
    await drawLineUI(page, pTipR30, { x: -35, y: 25 });
    await drawLineUI(page, { x: -35, y: 25 }, { x: -45, y: 25 });
    await drawLineUI(page, { x: -45, y: 25 }, pTopLeft);
    await confirmSketchViaUI(page);
    await executePocketSymmetricUI(page, 2);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // Step 3: 基準面4 (Z=0.25) 與 基準面5 (Z=0.75) + 放樣除料開鋒
    await createDatumPlaneOffsetZUI(page, 0.25);
    await createDatumPlaneOffsetZUI(page, 0.75);

    const pBevelTop: Pt2 = { x: pTopLeft.x + 4 * dir5.x, y: pTopLeft.y + 4 * dir5.y };
    const dir10: Pt2 = { x: Math.cos(10 * deg), y: -Math.sin(10 * deg) };
    const pBevelBot: Pt2 = { x: pStepLeft.x + 2 * dir10.x, y: pStepLeft.y + 2 * dir10.y };
    const cR525 = circleCenterFromTwoPoints(pBevelTop, pBevelBot, 52.5, false);
    const pOutTop: Pt2 = { x: pTopLeft.x - 5 * dir5.x, y: pTopLeft.y - 5 * dir5.y };
    const pOutBot: Pt2 = { x: pStepLeft.x - 5 * dir10.x, y: pStepLeft.y - 5 * dir10.y };
    const cR60Out = circleCenterFromTwoPoints(pOutTop, pOutBot, 60, false);

    // 上截面草圖 (基準面5, Z=0.75)
    await enterSketchOnPlaneUI(page, '基準面5');
    await panSketch2DToCenterUI(page, -25, 2);
    await zoomInDeepUI(page, 2);
    await drawThreePointArcUI(page, pBevelTop, pBevelBot, arcMidpoint(cR525, 52.5, pBevelTop, pBevelBot, true));
    await drawLineUI(page, pBevelBot, pOutBot);
    await drawThreePointArcUI(page, pOutBot, pOutTop, arcMidpoint(cR60Out, 60, pOutBot, pOutTop, false));
    await drawLineUI(page, pOutTop, pBevelTop);
    await confirmSketchViaUI(page);

    // 下截面草圖 (基準面4, Z=0.25)
    await enterSketchOnPlaneUI(page, '基準面4');
    await panSketch2DToCenterUI(page, -25, 2);
    await zoomInDeepUI(page, 2);
    await drawThreePointArcUI(page, pTopLeft, pStepLeft, arcMidpoint(cR55, 55, pTopLeft, pStepLeft, true));
    await drawLineUI(page, pStepLeft, pOutBot);
    await drawThreePointArcUI(page, pOutBot, pOutTop, arcMidpoint(cR60Out, 60, pOutBot, pOutTop, false));
    await drawLineUI(page, pOutTop, pTopLeft);
    await confirmSketchViaUI(page);

    // 放樣除料
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '放樣除料', exact: true }).click();
    await expect(leftDock).toContainText(/放樣除料|Loft Cut/);

    const sectionPicker = leftDock.locator('select[aria-label="加入放樣截面"]');
    while ((await leftDock.locator('[data-testid^="loft-section-row-"]').count()) < 2) {
      const options = await sectionPicker.locator('option').allTextContents();
      const validIdx = options.findIndex((t) => !t.startsWith('--'));
      if (validIdx < 0) break;
      await sectionPicker.selectOption({ index: validIdx });
    }
    await expect(leftDock.locator('[data-testid^="loft-section-row-"]')).toHaveCount(2);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const s1Health = await getSolidHealthSnapshot(page);
    console.log('[Stage 1 Health]', { volume: s1Health.volume, errors: s1Health.featureErrors });
    expect(s1Health.featureErrors).toEqual({});
    await saveStepScreenshot(page, '308-2-stage1.png');

    // =========================================================================
    // Stage 2: Ø3 孔 -> 4×環狀陣列 -> 中心孔 Ø28.4 / 4×R4耳 / Ø3.5 鍵槽
    // =========================================================================
    // Step 4: Ø3 孔 (R=16, 45°)
    const hPos: Pt2 = { x: 16 * Math.cos(Math.PI / 4), y: 16 * Math.sin(Math.PI / 4) };
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, hPos.x, hPos.y);
    await zoomInDeepUI(page, 4);
    await drawCircleUI(page, hPos.x, hPos.y, 1.5);
    await confirmSketchViaUI(page);
    await executePocketSymmetricUI(page, 2);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // Step 5: 環狀陣列 4× (Z 軸)
    await executeCircularPatternZUI(page, '伸長除料', 4);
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

    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, 0, 0);
    await zoomInDeepUI(page, 3);

    for (let i = 0; i < 4; i++) {
      const curr = earArcs[i];
      const next = earArcs[(i + 1) % 4];
      await drawThreePointArcUI(
        page,
        curr.pFirst,
        curr.pSecond,
        arcMidpoint(curr.ec, 4, curr.pFirst, curr.pSecond, false)
      );
      if (i === 1) {
        await drawThreePointArcUI(
          page,
          curr.pSecond,
          keyTop,
          arcMidpoint({ x: 0, y: 0 }, 14.2, curr.pSecond, keyTop, true)
        );
        // 放大鍵槽局部區域避免 3.48mm 端點誤吸附
        await panSketch2DToCenterUI(page, -14.25, 0);
        await zoomInDeepUI(page, 4);
        await drawThreePointArcUI(page, keyTop, keyBot, { x: -16, y: 0 });
        await page.locator('button[title*="整頁模式 / 最適大小"]').click();
        await waitForCameraStable(page);
        await panSketch2DToCenterUI(page, 0, 0);

        await drawThreePointArcUI(
          page,
          keyBot,
          next.pFirst,
          arcMidpoint({ x: 0, y: 0 }, 14.2, keyBot, next.pFirst, true)
        );
      } else {
        await drawThreePointArcUI(
          page,
          curr.pSecond,
          next.pFirst,
          arcMidpoint({ x: 0, y: 0 }, 14.2, curr.pSecond, next.pFirst, true)
        );
      }
    }
    await confirmSketchViaUI(page);
    await executePocketSymmetricUI(page, 2);

    const finalHealth = await getSolidHealthSnapshot(page);
    if (Object.keys(finalHealth.featureErrors).length > 0) {
      const skDiag = await page.evaluate(() => {
        const doc = window.__test_bridge__?.useCadStore.getState().document;
        const feats = doc?.bodies[0]?.features ?? [];
        const sk = feats.filter((f) => f.type === 'SKETCH').slice(-1)[0];
        return { name: sk?.name, id: sk?.id, entities: (sk as { entities?: unknown } | undefined)?.entities };
      });
      console.log('[308-2 SK DIAG]', JSON.stringify(skDiag));
    }
    expect(finalHealth.featureErrors).toEqual({});
    expect(finalHealth.volume).toBeGreaterThan(500);
    const volErrPct = Math.abs(finalHealth.volume - truthVolume) / truthVolume;
    console.log('[Stage 2 Final Health]', {
      modeledVolume: finalHealth.volume,
      truthVolume,
      volErrPct: +(volErrPct * 100).toFixed(4),
    });
    expect(volErrPct).toBeLessThanOrEqual(0.02);
    await saveStepScreenshot(page, '308-2-stage2.png');

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    // Gate 1: ExportDialog 匯出 STEP 並與標準檔 308-2-2.stp 幾何/拓撲比對
    const exported = await exportStepViaUI(page, 'exam-308-2-ui-exported.step');
    const stepReport = inspectStepFileContent(exported.content);
    console.log('[Gate 1 STEP Comparison]', {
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

    // Gate 2: 開新檔 -> OpenFileDialog 重讀閉環驗證
    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 30000);
    expect((await getSolidHealthSnapshot(page)).payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const reopenDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(reopenDialog).toBeVisible();
    await reopenDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await reopenDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(reopenDialog).toBeHidden({ timeout: 30000 });
    await waitForCadAndSolverIdle(page, 45000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    expect(reimportedHealth.boundingBox).not.toBeNull();
    expect(Math.abs(reimportedHealth.boundingBox!.spanX - finalHealth.boundingBox!.spanX)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reimportedHealth.boundingBox!.spanY - finalHealth.boundingBox!.spanY)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reimportedHealth.boundingBox!.spanZ - finalHealth.boundingBox!.spanZ)).toBeLessThanOrEqual(0.5);

    await setStandardViewUI(page, '等角視圖');
    await saveStepScreenshot(page, '308-2-step5-reimported.png');

    await monitor.assertClean();
  });
});
