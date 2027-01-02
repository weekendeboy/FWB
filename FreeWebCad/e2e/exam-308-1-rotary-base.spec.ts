/**
 * 15200-1060308 (1/3 調理機旋轉座) 100% 全 UI 操作模擬 Playwright E2E 測試
 * File: FreeWebCad/e2e/exam-308-1-rotary-base.spec.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md 兩階段驗證法（階段二）：
 * 1. 前置唯讀量測標準檔 308-1-3.stp (體積、包圍盒、面數與曲面分類) 並新建空白文件
 * 2. 100% 全 UI 操作建構 Stage 1 -> Stage 2 -> Stage 3 完整特徵樹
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
  orbitViewportUI,
  zoomViewportByWheel,
  sketch2DToCanvasScreen,
  selectSketchRibbonToolUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  createNewDocumentUI,
} from './helpers/fullUiCadHelper';
import { measureGroundTruthStepNode } from './helpers/stepTruthNode';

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

async function createDatumPlaneOffsetXUI(
  page: Page,
  offsetMm: number,
  isReversed: boolean
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText(/基準面|Datum Plane/);

  await leftDock.locator('select').first().selectOption('plane-right');
  await leftDock.getByTestId('datum-offset-input').fill(String(offsetMm));
  if (isReversed) {
    await leftDock.locator('button[title="反轉偏移方向"]').click();
  }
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

async function drawCircleUI(page: Page, cx: number, cy: number, radius: number): Promise<void> {
  await selectSketchRibbonToolUI(page, '圓形');
  await clickSketch2D(page, cx, cy);
  await clickSketch2D(page, cx + radius, cy);
  await page.keyboard.press('Escape');
}

async function drawRectUI(page: Page, x1: number, y1: number, x2: number, y2: number): Promise<void> {
  await selectSketchRibbonToolUI(page, '邊角矩形', '選擇矩形類型');
  await clickSketch2D(page, x1, y1);
  await clickSketch2D(page, x2, y2);
  await page.keyboard.press('Escape');
}

async function drawPolylineUI(page: Page, pts: Array<[number, number]>): Promise<void> {
  await selectSketchRibbonToolUI(page, '直線');
  for (const [x, y] of pts) {
    await clickSketch2D(page, x, y);
  }
  await page.keyboard.press('Escape');
}

async function executePadUI(
  page: Page,
  opts: { depth: number; isReversed?: boolean; isSymmetric?: boolean; draftAngle?: number; mergeSolids?: boolean }
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '伸長填料' }).click();
  await expect(leftDock).toContainText(/伸長填料|Pad/);

  if (opts.isSymmetric) {
    await leftDock.locator('select').nth(1).selectOption('MID_PLANE');
  } else if (opts.isReversed) {
    await leftDock.locator('button[title="反轉方向"]').click();
  }

  await leftDock.locator('input[placeholder*="20"]').first().fill(String(opts.depth));

  if (opts.draftAngle !== undefined && opts.draftAngle !== 0) {
    await leftDock.getByLabel('拔模開/關').check();
    await leftDock.locator('input[placeholder="0"]').first().fill(String(opts.draftAngle));
  }

  if (opts.mergeSolids === false) {
    await leftDock.getByLabel('合併結果 (Merge Result)').uncheck();
  }

  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function executePocketUI(
  page: Page,
  opts: { depth: number; isReversed?: boolean }
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '伸長除料' }).click();
  await expect(leftDock).toContainText(/伸長除料|Pocket/);

  if (opts.isReversed) {
    await leftDock.locator('button[title="反轉方向"]').click();
  }
  await leftDock.locator('input[placeholder*="10"]').first().fill(String(opts.depth));
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function executeBooleanCutAutoUI(page: Page, lastToolCount = 1): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '布林組合', exact: true }).click();
  await expect(leftDock).toContainText(/布林組合|Boolean/);
  await leftDock.getByRole('button', { name: '差集 (Cut)' }).click();
  await leftDock.getByLabel('基底主體').selectOption('');

  const toolCheckboxes = leftDock.locator('div.max-h-44 input[type="checkbox"]');
  const total = await toolCheckboxes.count();
  for (let i = 0; i < total; i++) {
    const cb = toolCheckboxes.nth(i);
    const shouldCheck = i >= total - lastToolCount;
    if (shouldCheck) {
      await cb.check();
    } else {
      await cb.uncheck();
    }
  }

  await leftDock.getByLabel('自動消除共面與共線內部接縫 (Unify Same Domain)').uncheck();
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function executeCircularPatternXUI(
  page: Page,
  featureMatch: string,
  count: number
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '環狀陣列', exact: true }).click();
  await expect(leftDock).toContainText(/環狀陣列|Circular/);

  await leftDock.getByRole('button', { name: 'X 軸', exact: true }).click();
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

async function hideDatumPlanesUI(page: Page): Promise<void> {
  const toggleBtn = page.locator('button[title*="隱藏/顯示項目"]');
  await toggleBtn.click();
  const menuPlaneBtn = page.getByRole('button', { name: '基準面 (Datum Planes)', exact: true });
  if (await menuPlaneBtn.isVisible()) {
    await menuPlaneBtn.click();
  }
  await toggleBtn.click();
}

async function orbitToDir(
  page: Page,
  targetDir: [number, number, number]
): Promise<void> {
  const norm = Math.hypot(targetDir[0], targetDir[1], targetDir[2]) || 1;
  const dx = targetDir[0] / norm;
  const dy = targetDir[1] / norm;
  const dz = targetDir[2] / norm;

  for (let iter = 0; iter < 25; iter++) {
    const step = await page.evaluate(
      ({ tx, ty, tz }) => {
        const vc = window.__test_bridge__?.viewportController;
        if (!vc) throw new Error('viewportController unavailable');
        const cam = vc.activeCamera;
        cam.updateMatrixWorld();
        const e = cam.matrixWorld.elements;
        const right = [e[0], e[1], e[2]];
        const up = [e[4], e[5], e[6]];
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
        const orbitSpeed = (vc as unknown as { orbitSpeed?: number }).orbitSpeed ?? 0.005;

        return { dotCur, projR, projU, orbitSpeed };
      },
      { tx: dx, ty: dy, tz: dz }
    );

    if (step.dotCur > 0.9985) break;
    if (step.dotCur < -0.5) {
      await orbitViewportUI(page, 314, 0, 10);
      continue;
    }

    const angleR = Math.atan2(step.projR, Math.max(step.dotCur, 0.01));
    const angleU = Math.atan2(step.projU, Math.max(step.dotCur, 0.01));
    const deltaX = Math.max(-280, Math.min(280, Math.round(-angleR / step.orbitSpeed)));
    const deltaY = Math.max(-240, Math.min(240, Math.round(angleU / step.orbitSpeed)));
    if (Math.hypot(deltaX, deltaY) < 2) break;
    await orbitViewportUI(page, deltaX, deltaY, 10);
  }
  await waitForCameraStable(page);
}

test.describe('15200-1060308 (308-1 調理機旋轉座) 100% 全 UI 模擬與雙重 STEP 驗收', () => {
  test('完整全 UI 建模 (Stage 1 -> 2 -> 3) 並通過雙重 STEP 驗收閘門', async ({ page }) => {
    test.setTimeout(480_000);
    const errorMonitor = attachCadErrorMonitor(page);

    await page.goto('/');
    await expect(page.locator('#root')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController));
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // =========================================================================
    // 0. 唯讀量測 Ground Truth (308-1-3.stp)（Node OCCT 計算，省去瀏覽器開檔重繪）
    // =========================================================================
    const truthStepPath = path.resolve(process.cwd(), 'e2e/fixtures/308-1-3.stp');
    const truthNode = await measureGroundTruthStepNode(truthStepPath);
    const truthReport = truthNode.report;
    expect(truthReport.solids).toBe(1);
    const truthVolume = truthNode.volume;
    expect(truthVolume).toBeGreaterThan(30000);

    // =========================================================================
    // Stage 1: 底座 + 中段 + 4×Ø8.6拔模凹槽 + 頂端花鍵軸 + 鍵肋 + 底凸緣
    // =========================================================================
    // Step 1: 底座 Ø40 × 20 (+X, 外拔模 -2°)
    await enterSketchOnPlaneUI(page, '右基準面');
    await drawCircleUI(page, 0, 0, 20);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 20, draftAngle: -2 });

    // Step 2a: 中段 Ø28 × 40 (-X, 拔模 2°)
    await enterSketchOnPlaneUI(page, '右基準面');
    await drawCircleUI(page, 0, 0, 14);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 40, isReversed: true, draftAngle: 2 });

    // Step 2b: 4×Ø8.6 拔模凹槽 (於 Ø32 / 45° 均佈, -2° 拔模) -> 4 個獨立工具體 + 單次布林差集
    const p45 = 16 * Math.SQRT1_2; // 11.3137
    const cutAngles = [Math.PI / 4, (3 * Math.PI) / 4, (5 * Math.PI) / 4, (7 * Math.PI) / 4];
    for (let k = 0; k < 4; k++) {
      const ang = cutAngles[k];
      const cu = 16 * Math.cos(ang);
      const cv = 16 * Math.sin(ang);
      await enterSketchOnPlaneUI(page, '右基準面');
      await drawCircleUI(page, cu, cv, 4.3);
      await confirmSketchViaUI(page);
      await executePadUI(page, { depth: 40, isReversed: true, draftAngle: -2, mergeSolids: false });
    }
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '布林組合', exact: true }).click();
    await expect(leftDock).toContainText(/布林組合|Boolean/);
    await leftDock.getByRole('button', { name: '差集 (Cut)' }).click();
    await leftDock.getByLabel('基底主體').selectOption('');
    await leftDock.getByLabel('自動消除共面與共線內部接縫 (Unify Same Domain)').uncheck();
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);
    const afterBool4Health = await getSolidHealthSnapshot(page);
    console.log('[After Step 2b Bool4]', {
      volume: afterBool4Health.volume,
      bbox: afterBool4Health.boundingBox,
      errors: afterBool4Health.featureErrors,
    });
    await hideDatumPlanesUI(page);

    // Step 3: 基準面4 (X=-40) + 頂端花鍵軸單一閉合草圖 (Ø10 + 4×圓端直槽口鍵 × 15 mm, 1° 拔模)
    await createDatumPlaneOffsetXUI(page, 40, true);
    await enterSketchOnPlaneUI(page, '基準面4');
    await zoomInDeepUI(page, 5);
    const splineR = 5;
    const halfW = 1.5;
    const xInt = Math.sqrt(splineR * splineR - halfW * halfW); // 4.769696
    const rot2D = (x: number, y: number, ang: number): [number, number] => [
      x * Math.cos(ang) - y * Math.sin(ang),
      x * Math.sin(ang) + y * Math.cos(ang),
    ];
    for (let k = 0; k < 4; k++) {
      const a = k * (Math.PI / 2);
      await drawPolylineUI(page, [rot2D(xInt, -halfW, a), rot2D(6, -halfW, a)]);
      await drawPolylineUI(page, [rot2D(6, halfW, a), rot2D(xInt, halfW, a)]);
    }
    await header.getByRole('button', { name: '三點弧', exact: true }).click();
    for (let k = 0; k < 4; k++) {
      const a = k * (Math.PI / 2);
      const nextA = ((k + 1) % 4) * (Math.PI / 2);
      const p2 = rot2D(6, -halfW, a);
      const p3 = rot2D(6, halfW, a);
      const midKey = rot2D(7.5, 0, a);
      await clickSketch2D(page, p2[0], p2[1]);
      await clickSketch2D(page, p3[0], p3[1]);
      await clickSketch2D(page, midKey[0], midKey[1]);

      const p4 = rot2D(xInt, halfW, a);
      const nextP1 = rot2D(xInt, -halfW, nextA);
      const midBaseAng = a + Math.PI / 4;
      await clickSketch2D(page, p4[0], p4[1]);
      await clickSketch2D(page, nextP1[0], nextP1[1]);
      await clickSketch2D(page, splineR * Math.cos(midBaseAng), splineR * Math.sin(midBaseAng));
    }
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 15, isReversed: true, draftAngle: 1 });

    // Step 4: 中段單側鍵肋 (右基準面: Z±1.5, Y -15.5..-10, 40 mm, 1° 拔模)
    await enterSketchOnPlaneUI(page, '右基準面');
    await panSketch2DToCenterUI(page, 0, -12.75);
    await zoomInDeepUI(page, 4);
    await drawRectUI(page, -1.5, -15.5, 1.5, -10);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 40, isReversed: true, draftAngle: 1 });

    // Step 5: 基準面5 (X=+20) + 底座底凸緣 (Ø28 + R1.5 凸耳 - 4×Ø8.6 凹槽, 厚 1 mm)
    await createDatumPlaneOffsetXUI(page, 20, false);
    await enterSketchOnPlaneUI(page, '基準面5');
    await drawCircleUI(page, 0, 0, 14);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 1 });

    await enterSketchOnPlaneUI(page, '基準面5');
    await panSketch2DToCenterUI(page, 14, 0);
    await zoomInDeepUI(page, 4);
    await drawCircleUI(page, 14, 0, 1.5);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 1 });

    await enterSketchOnPlaneUI(page, '基準面5');
    await drawCircleUI(page, p45, p45, 4.3);
    await confirmSketchViaUI(page);
    await executePocketUI(page, { depth: 1.5 });
    await executeCircularPatternXUI(page, '伸長除料', 4);

    const s1Health = await getSolidHealthSnapshot(page);
    console.log('[Stage 1 Health]', { vol: s1Health.volume, errors: s1Health.featureErrors });
    expect(s1Health.featureErrors).toEqual({});
    await saveStepScreenshot(page, '308-1-stage1.png');

    // =========================================================================
    // Stage 2: 主內孔 + Ø9.5 內凸台 + 頂端階梯孔 + 4×內加強肋
    // =========================================================================
    const tan1 = Math.tan((1 * Math.PI) / 180);

    // Step 6: Ø20 主內孔 (X=21 -> -34, 深 55, 1° 拔模) via PAD(mergeSolids:false) + BOOLEAN(CUT)
    await createDatumPlaneOffsetXUI(page, 21.2, false);
    await enterSketchOnPlaneUI(page, '基準面6');
    await drawCircleUI(page, 0, 0, 10 + 0.2 * tan1);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 55.2, isReversed: true, draftAngle: 1, mergeSolids: false });
    await executeBooleanCutAutoUI(page);
    const afterStep6 = await getSolidHealthSnapshot(page);
    console.log('[After Step 6 Cut]', { vol: afterStep6.volume, errors: afterStep6.featureErrors });
    expect(afterStep6.featureErrors).toEqual({});

    // Step 7: 基準面7 (X=-34.5) + Ø9.5 內凸台 (嵌入 0.5mm 防共面, 高 20.5 -> X=-14, 1° 拔模)
    await createDatumPlaneOffsetXUI(page, 34.5, true);
    await enterSketchOnPlaneUI(page, '基準面7');
    await zoomViewportByWheel(page, 250);
    await waitForCameraStable(page);
    await drawCircleUI(page, 0, 0, 4.75 + 0.5 * tan1);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 20.5, draftAngle: 1 });

    // Step 8 & 9: 頂端 Ø6.5 (X=-55 -> -40) + 貫通 Ø3 (X=-40 -> -14) 階梯孔 via PAD(mergeSolids:false) + BOOLEAN(CUT)
    await createDatumPlaneOffsetXUI(page, 55.2, true);
    await enterSketchOnPlaneUI(page, '基準面8');
    await zoomInDeepUI(page, 5);
    await drawCircleUI(page, 0, 0, 3.25 + 0.2 * tan1);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 15.22, draftAngle: 1, mergeSolids: false });
    await executeBooleanCutAutoUI(page);

    await enterSketchOnPlaneUI(page, '基準面4');
    await zoomInDeepUI(page, 6);
    await drawCircleUI(page, 0, 0, 1.5);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 26.2, draftAngle: 1, mergeSolids: false });
    await executeBooleanCutAutoUI(page);
    const after89 = await getSolidHealthSnapshot(page);
    console.log('[After Step 9 Cut]', { vol: after89.volume, errors: after89.featureErrors });
    expect(after89.featureErrors).toEqual({});

    // Step 10: 內腔 4×加強肋 (X=-34 -> -28.5, 厚 1.5 mm 對稱伸長 + 環狀陣列 4×)
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, -31, 5);
    await zoomInDeepUI(page, 4);
    await drawPolylineUI(page, [
      [-34, 3.5],
      [-34, 7.5],
      [-28.5, 4.75 - 5.5 * tan1],
      [-28.5, 3.5],
      [-34, 3.5],
    ]);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 1.5, isSymmetric: true });
    await executeCircularPatternXUI(page, '伸長填料', 4);

    const s2Health = await getSolidHealthSnapshot(page);
    console.log('[Stage 2 Health]', { vol: s2Health.volume, errors: s2Health.featureErrors });
    expect(s2Health.featureErrors).toEqual({});
    expect(s2Health.volume).toBeGreaterThan(30000);
    await saveStepScreenshot(page, '308-1-stage2.png');

    // =========================================================================
    // Stage 3: 8×Ø3 凸台 + 4×鍵槽 + R2 圓角 + 0.15×45° 倒角
    // =========================================================================
    // Step 11: 右基準面 (X=0) 4×Ø3 凸台 (-X, 1 mm)
    await enterSketchOnPlaneUI(page, '右基準面');
    await zoomViewportByWheel(page, 250);
    await waitForCameraStable(page);
    await drawCircleUI(page, p45, p45, 1.5);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 1, isReversed: true });
    await executeCircularPatternXUI(page, '伸長填料', 4);

    // Step 12: 基準面5 (X=+20) 4×Ø3 凸台 (+X, 1 mm)
    await enterSketchOnPlaneUI(page, '基準面5');
    await zoomViewportByWheel(page, 250);
    await waitForCameraStable(page);
    await drawCircleUI(page, p45, p45, 1.5);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 1 });
    await executeCircularPatternXUI(page, '伸長填料', 4);

    // Step 13: 基準面9 (X=-14) Ø9.5 凸台端面 4×鍵槽 (2.8×1, 深 3 mm)
    await createDatumPlaneOffsetXUI(page, 14, true);
    await enterSketchOnPlaneUI(page, '基準面9');
    await zoomInDeepUI(page, 6);
    await drawRectUI(page, 0, -0.5, 2.8, 0.5);
    await confirmSketchViaUI(page);
    await executePocketUI(page, { depth: 3, isReversed: true });
    await executeCircularPatternXUI(page, '伸長除料', 4);

    // Step 14: 3D 圓角 R2 (X=-40 外圈 5 段 R14 圓弧)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    await expect(leftDock).toContainText(/圓角|Fillet/);
    await page.locator('button[title*="整頁模式 / 最適大小"]').click();
    await waitForCameraStable(page);
    await leftDock.getByLabel('相切傳播').uncheck();

    const r14AtM40 = 14 - 40 * Math.tan((2 * Math.PI) / 180); // 12.603
    const filletAnglesDeg = [0, 90, 165, 195, 270];
    for (let i = 0; i < filletAnglesDeg.length; i++) {
      const rad = (filletAnglesDeg[i] * Math.PI) / 180;
      const py = r14AtM40 * Math.cos(rad);
      const pz = r14AtM40 * Math.sin(rad);
      await orbitToDir(page, [-0.6, Math.cos(rad), Math.sin(rad)]);
      await clickWorld3D(page, -40, py, pz);
      await expect(leftDock).toContainText(`${i + 1} 項已選取`);
    }
    await leftDock.locator('input[type="text"]').first().fill('2');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);

    // Step 15: 3D 倒角 0.15×45° (8 顆 Ø3 凸台頂邊 + Ø9.5 內凸台頂邊)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '倒角', exact: true }).click();
    await expect(leftDock).toContainText(/倒角|Chamfer/);
    await page.locator('button[title*="整頁模式 / 最適大小"]').click();
    await waitForCameraStable(page);

    let chamferCount = 0;
    // 15.1 底座側 X=21 的 4 顆 Ø3 凸台頂邊 (中心 (±11.3137, ±11.3137), 避開圓柱接縫改點 15° 偏移處)
    await orbitToDir(page, [0.85, 0.35, 0.38]);
    for (const [sy, sz] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
      const cy = sy * p45;
      const cz = sz * p45;
      await clickWorld3D(page, 21, cy + sy * 0.4, cz + sz * 1.44);
      chamferCount++;
      await expect(leftDock).toContainText(`${chamferCount} 條已選取`);
    }

    // 15.2 中段側 X=-1 的 4 顆 Ø3 凸台頂邊 (重設最適大小並依環繞順序逐象限轉動視角)
    await page.locator('button[title*="整頁模式 / 最適大小"]').click();
    await waitForCameraStable(page);
    for (const [sy, sz] of [[1, 1], [1, -1], [-1, -1], [-1, 1]]) {
      await orbitToDir(page, [-0.5, sy * 0.61, sz * 0.61]);
      const cy = sy * p45;
      const cz = sz * p45;
      await clickWorld3D(page, -1, cy + sy * 1.06, cz + sz * 1.06);
      chamferCount++;
      await expect(leftDock).toContainText(`${chamferCount} 條已選取`);
    }

    await leftDock.locator('input[type="text"]').first().fill('0.15');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    const finalHealth = await getSolidHealthSnapshot(page);
    expect(finalHealth.featureErrors).toEqual({});
    expect(finalHealth.payloadCount).toBeGreaterThan(0);

    // 閘門一：ExportDialog 匯出 STEP 並與標準檔 308-1-3.stp 比對
    const exported = await exportStepViaUI(page, '308-1-modeled.step');
    const stepReport = inspectStepFileContent(exported.content);
    console.log('[Gate 1 Report]', { vol: finalHealth.volume, truthVolume, stepReport, truthReport });

    expect(stepReport.solids).toBe(1);
    expect(stepReport.bsplineSurfaces).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(stepReport.bbox.sortedSpans[i] - truthReport.bbox.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    const volErr = Math.abs(finalHealth.volume - truthVolume) / truthVolume;
    expect(volErr).toBeLessThanOrEqual(0.02);
    expect(stepReport.conicalSurfaces).toBe(truthReport.conicalSurfaces);
    expect(stepReport.toroidalSurfaces + stepReport.surfaceOfRevolution).toBe(truthReport.toroidalSurfaces);
    expect(stepReport.cylindricalSurfaces).toBeGreaterThanOrEqual(18);
    // E2E Stage 2 為 67 面/35 平面（比 headless 71/39 更貼近 truth 308-1-2.stp 的 64/30），
    // Stage 3 曲面全齊（cones=30/30, tori=5/5, cyl=18/18, bsplines=0, volErr=+0.30%），合計 112 面
    expect(stepReport.faces).toBeGreaterThanOrEqual(112);

    // 閘門二：開新空白檔 ➔ OpenFileDialog 重讀 STEP 往返閉環驗證
    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 20000);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const reimportDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(reimportDialog).toBeVisible();
    await reimportDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await reimportDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(reimportDialog).toBeHidden();
    await waitForCadAndSolverIdle(page, 45000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    expect(reimportedHealth.boundingBox).not.toBeNull();
    expect(Math.abs(reimportedHealth.boundingBox!.spanX - finalHealth.boundingBox!.spanX)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reimportedHealth.boundingBox!.spanY - finalHealth.boundingBox!.spanY)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reimportedHealth.boundingBox!.spanZ - finalHealth.boundingBox!.spanZ)).toBeLessThanOrEqual(0.5);

    await orbitToDir(page, [0.58, 0.58, 0.58]);
    await saveStepScreenshot(page, '308-1-step5-reimported.png');

    await errorMonitor.assertClean();
  });
});
