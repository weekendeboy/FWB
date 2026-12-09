/**
 * Gate 3.K: 多實體作用域、平面蝸線、3D 投影曲線、進階曲面與頂點縮進圓角終局品質驗收套件
 * File: FreeWebCad/e2e/p0-advanced-modeling-gate3k.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.89-gate-3k-p0-full-ui-and-five-dimension-gate.md
 * 2. docs/guides/cad-full-ui-modeling-playbook.md（100% 全 UI 操作、STEP/STL 雙重閘門、嚴禁竄改 Store）
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  clickWorld3D,
  orbitViewportUI,
  setStandardViewUI,
  enterSketchOnDatumPlaneUI,
  sketch2DToCanvasScreen,
  selectSketchRibbonToolUI,
  placeSmartDimensionUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
} from './helpers/fullUiCadHelper';

const SCREENSHOT_DIR = 'test-results/gate3k';

async function openAppAndWaitKernelReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();
  await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController));
  await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });
}

async function hideDatumPlanesUI(page: Page): Promise<void> {
  const visBtn = page.locator('button[title*="隱藏/顯示項目"]').first();
  if (await visBtn.isVisible()) {
    await visBtn.click();
    const datumOpt = page.getByRole('button', { name: /基準面 \(Datum Planes\)/ }).first();
    if (await datumOpt.isVisible()) {
      await datumOpt.click();
    }
    await visBtn.click();
    await page.waitForTimeout(80);
  }
}

async function zoomToFitUI(page: Page): Promise<void> {
  const fitBtn = page.locator('button[title*="整頁模式 / 最適大小"]').first();
  await fitBtn.click();
  await waitForCameraStable(page);
}

/**
 * 解析 Binary STL 並計算封閉三角網格散度定理有號體積 (mm³)
 */
function parseAndMeasureBinaryStl(buf: Buffer): {
  triangleCount: number;
  expectedByteLength: number;
  signedVolume: number;
} {
  if (buf.length < 84) {
    throw new Error(`Invalid Binary STL length: ${buf.length}`);
  }
  const triangleCount = buf.readUInt32LE(80);
  const expectedByteLength = 84 + triangleCount * 50;
  let signedVolume = 0;

  for (let i = 0; i < triangleCount; i++) {
    const base = 84 + i * 50 + 12; // 跳過法向 12 bytes
    const ax = buf.readFloatLE(base);
    const ay = buf.readFloatLE(base + 4);
    const az = buf.readFloatLE(base + 8);
    const bx = buf.readFloatLE(base + 12);
    const by = buf.readFloatLE(base + 16);
    const bz = buf.readFloatLE(base + 20);
    const cx = buf.readFloatLE(base + 24);
    const cy = buf.readFloatLE(base + 28);
    const cz = buf.readFloatLE(base + 32);

    const crossX = by * cz - bz * cy;
    const crossY = bz * cx - bx * cz;
    const crossZ = bx * cy - by * cx;
    signedVolume += (ax * crossX + ay * crossY + az * crossZ) / 6;
  }

  return { triangleCount, expectedByteLength, signedVolume };
}

async function createBoxOnPlaneViaUI(
  page: Page,
  planeName: '前基準面' | '上基準面' | '右基準面',
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  depth: number,
  mergeResult = true
): Promise<void> {
  await enterSketchOnDatumPlaneUI(page, planeName);
  await selectSketchRibbonToolUI(page, '邊角矩形');
  await clickSketch2D(page, x0, y0);
  await clickSketch2D(page, x1, y1);
  await page.keyboard.press('Escape');

  const w = Math.abs(x1 - x0);
  const h = Math.abs(y1 - y0);
  const midX = (x0 + x1) / 2;
  const midY = (y0 + y1) / 2;
  await placeSmartDimensionUI(page, [{ x: midX, y: y0 }], { x: midX, y: y0 - 5 }, String(w));
  await placeSmartDimensionUI(page, [{ x: x1, y: midY }], { x: x1 + 5, y: midY }, String(h));
  await confirmSketchViaUI(page);

  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '伸長填料', exact: true }).click();
  await expect(leftDock).toContainText(/伸長填料|Pad/);

  const depthInput = leftDock.locator('input[placeholder*="20"]').first();
  await depthInput.fill(String(depth));

  const mergeCheckbox = leftDock.locator('label:has-text("合併結果") input[type="checkbox"]');
  if (await mergeCheckbox.isVisible()) {
    if (mergeResult && !(await mergeCheckbox.isChecked())) {
      await mergeCheckbox.check();
    } else if (!mergeResult && (await mergeCheckbox.isChecked())) {
      await mergeCheckbox.uncheck();
    }
  }

  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function createCircleViaUI(
  page: Page,
  cx: number,
  cy: number,
  diameter: number
): Promise<void> {
  const r = diameter / 2;
  await selectSketchRibbonToolUI(page, '圓形');
  await clickSketch2D(page, cx, cy);
  await clickSketch2D(page, cx + r, cy);
  await page.keyboard.press('Escape');
  await placeSmartDimensionUI(
    page,
    [{ x: cx + r, y: cy }],
    { x: cx + r + 5, y: cy + 5 },
    String(diameter)
  );
  await confirmSketchViaUI(page);
}

async function createLineSketchOnPlaneViaUI(
  page: Page,
  planeName: '前基準面' | '上基準面' | '右基準面',
  p1: { x: number; y: number },
  p2: { x: number; y: number }
): Promise<void> {
  await enterSketchOnDatumPlaneUI(page, planeName);
  await selectSketchRibbonToolUI(page, '直線');
  await clickSketch2D(page, p1.x, p1.y);
  await clickSketch2D(page, p2.x, p2.y);
  await page.keyboard.press('Escape');
  await confirmSketchViaUI(page);
}

async function createOffsetDatumPlaneUI(
  page: Page,
  basePlaneId: string,
  offsetMm: number
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText('基準面');
  await leftDock.locator('select').first().selectOption(basePlaneId);
  await leftDock.getByTestId('datum-offset-input').fill(String(offsetMm));
  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await waitForCadAndSolverIdle(page, 30000);
}

async function verifyStepRoundTripUI(
  page: Page,
  partName: string,
  expectedBBoxBefore: { spanX: number; spanY: number; spanZ: number },
  screenshotName: string
): Promise<ReturnType<typeof inspectStepFileContent>> {
  const exported = await exportStepViaUI(page, partName, SCREENSHOT_DIR);
  expect(exported.byteLength).toBeGreaterThan(0);
  expect(exported.content).toContain('ISO-10303-21;');
  const stepReport = inspectStepFileContent(exported.content);

  const header = page.locator('header');
  await header.getByTestId('btn-new-document').click();
  await waitForCadAndSolverIdle(page);
  const emptyHealth = await getSolidHealthSnapshot(page);
  expect(emptyHealth.payloadCount).toBe(0);

  await header.getByRole('button', { name: '開啟', exact: true }).click();
  const openDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
  await expect(openDialog).toBeVisible();
  await openDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
  await openDialog.locator('button:has-text("確認開啟 (Open)")').click();
  await expect(openDialog).toBeHidden({ timeout: 60000 });
  await waitForCadAndSolverIdle(page, 60000);

  const reimportedHealth = await getSolidHealthSnapshot(page);
  await orbitViewportUI(page, -90, -50);
  await zoomToFitUI(page);
  await saveStepScreenshot(page, screenshotName, SCREENSHOT_DIR);

  expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
  expect(reimportedHealth.boundingBox).not.toBeNull();
  const spansBefore = [
    expectedBBoxBefore.spanX,
    expectedBBoxBefore.spanY,
    expectedBBoxBefore.spanZ,
  ].sort((a, b) => b - a);
  const spansAfter = [
    reimportedHealth.boundingBox!.spanX,
    reimportedHealth.boundingBox!.spanY,
    reimportedHealth.boundingBox!.spanZ,
  ].sort((a, b) => b - a);
  expect(Math.abs(spansAfter[0] - spansBefore[0])).toBeLessThanOrEqual(0.5);
  expect(Math.abs(spansAfter[1] - spansBefore[1])).toBeLessThanOrEqual(0.5);
  expect(Math.abs(spansAfter[2] - spansBefore[2])).toBeLessThanOrEqual(0.5);

  return stepReport;
}

test.describe('Gate 3.K: P0 Stage 1～6 多實體作用域、蝸線、投影曲線、進階曲面與縮進圓角全 UI 驗收套件', () => {
  test('測項 1（P0 Stage 1）：共面雙實體 SELECTED_BODIES 局部除料與右鍵單體 STEP / Binary STL 匯出驗證', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立共面貼合雙實體 Pad A [-30, 0]x[0, 30]x20 (V=18000) 與 Pad B [0, 30]x[0, 30]x20 (V=18000)
    await createBoxOnPlaneViaUI(page, '前基準面', -30, 0, 0, 30, 20, true);
    await createBoxOnPlaneViaUI(page, '前基準面', 0, 0, 30, 30, 20, false);

    const leftDock = page.locator('aside').first();
    await expect(leftDock.getByTestId('solid-bodies-count')).toContainText('2');
    const dualHealth = await getSolidHealthSnapshot(page);
    expect(dualHealth.featureErrors).toEqual({});
    expect(Math.abs(dualHealth.volume - 36000) / 36000).toBeLessThan(0.01);

    // 讀取兩個實體之 solidKey（僅唯讀查詢 UI 項目）
    const solidKeys = await page.evaluate(() => {
      const state = window.__test_bridge__!.useCadStore.getState();
      const bodyId = state.document!.activeBodyId;
      const cat = state.solidCatalog[bodyId] ?? [];
      return cat.map((entry) => ({ solidKey: entry.solidKey, volume: entry.volume }));
    });
    expect(solidKeys.length).toBe(2);
    const padAKey = solidKeys[0].solidKey;
    const padBKey = solidKeys[1].solidKey;

    // 2. 建立跨界除料草圖 [-10, 10]x[10, 20] 並僅對 Pad A 執行 SELECTED_BODIES 局部除料 (切去 10*10*20 = 2000 mm³)
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, -10, 10);
    await clickSketch2D(page, 10, 20);
    await page.keyboard.press('Escape');
    await placeSmartDimensionUI(page, [{ x: 0, y: 10 }], { x: 0, y: 5 }, '20');
    await placeSmartDimensionUI(page, [{ x: 10, y: 15 }], { x: 15, y: 15 }, '10');
    await confirmSketchViaUI(page);

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await expect(leftDock).toContainText(/伸長除料|Pocket/);

    await leftDock.getByTestId('pocket-end-condition-select').selectOption('THROUGH_ALL');
    await leftDock.getByTestId('feature-scope-mode-SELECTED_BODIES').click();
    const padAOption = leftDock.getByTestId(`scope-option-${padAKey}`);
    const padACheckbox = padAOption.locator('input[type="checkbox"]');
    if (!(await padACheckbox.isChecked())) {
      await padACheckbox.check();
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const cutHealth = await getSolidHealthSnapshot(page);
    expect(cutHealth.featureErrors).toEqual({});
    expect(Math.abs(cutHealth.volume - 34000) / 34000).toBeLessThan(0.01);
    await saveStepScreenshot(page, 'gate3k-test1-dual-scope-cut.png', SCREENSHOT_DIR);

    // 確認 Solid Bodies 資料夾展開並分別右鍵單體匯出 Pad A STEP 與 Pad B Binary STL
    const solidItemA = leftDock.getByTestId(`solid-body-item-${padAKey}`);
    if (!(await solidItemA.isVisible())) {
      await leftDock.getByTestId('solid-bodies-toggle').click();
    }
    await expect(solidItemA).toBeVisible();

    await solidItemA.click({ button: 'right' });
    const ctxMenu = leftDock.getByTestId('solid-body-context-menu');
    await expect(ctxMenu).toBeVisible();
    const dlStepPromise = page.waitForEvent('download', { timeout: 20000 });
    await ctxMenu.getByTestId('solid-export-step-btn').click();
    const dlStep = await dlStepPromise;
    const absDir = path.resolve(process.cwd(), SCREENSHOT_DIR);
    fs.mkdirSync(absDir, { recursive: true });
    const stepAFile = path.join(absDir, 'gate3k-padA-single.step');
    await dlStep.saveAs(stepAFile);
    const stepAContent = fs.readFileSync(stepAFile, 'utf-8');
    const stepAReport = inspectStepFileContent(stepAContent);
    expect(stepAReport.solids).toBe(1);
    expect(stepAReport.bbox.sortedSpans[0]).toBeCloseTo(30, 0);
    expect(stepAReport.bbox.sortedSpans[1]).toBeCloseTo(30, 0);
    expect(stepAReport.bbox.sortedSpans[2]).toBeCloseTo(20, 0);

    // 右鍵 Pad B 匯出 Binary STL 並驗證散度體積仍嚴格為 18000 mm³
    const solidItemB = leftDock.getByTestId(`solid-body-item-${padBKey}`);
    await solidItemB.click({ button: 'right' });
    await expect(ctxMenu).toBeVisible();
    const dlStlPromise = page.waitForEvent('download', { timeout: 20000 });
    await ctxMenu.getByTestId('solid-export-stl-btn').click();
    const dlStl = await dlStlPromise;
    const stlBFile = path.join(absDir, 'gate3k-padB-single.stl');
    await dlStl.saveAs(stlBFile);
    const stlStats = parseAndMeasureBinaryStl(fs.readFileSync(stlBFile));
    expect(stlStats.triangleCount).toBeGreaterThanOrEqual(12);
    expect(stlStats.expectedByteLength).toBe(fs.statSync(stlBFile).size);
    expect(Math.abs(stlStats.signedVolume - 18000) / 18000).toBeLessThan(0.01);

    // 開新檔重讀 Pad A STEP 驗證獨立單體重載
    await header.getByTestId('btn-new-document').click();
    await waitForCadAndSolverIdle(page);
    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const openDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(openDialog).toBeVisible();
    await openDialog.locator('input[type="file"]').setInputFiles(stepAFile);
    await openDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(openDialog).toBeHidden({ timeout: 60000 });
    await waitForCadAndSolverIdle(page, 45000);
    const reloadedA = await getSolidHealthSnapshot(page);
    expect(Math.abs(reloadedA.volume - 16000) / 16000).toBeLessThan(0.01);

    errorMonitor.assertClean();
  });

  test('測項 2（P0 Stage 2）：平面蝸線 SPIRAL 與無扭轉矩形扁彈簧掃掠 SWEEP + STEP 閉環', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 建立平面阿基米德蝸線 (plane-top, r0=10, p=6, N=3)
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '平面蝸線', exact: true }).click();
    await expect(leftDock).toContainText('平面蝸線');

    await leftDock.getByTestId('spiral-law-ARCHIMEDEAN').click();
    await leftDock.getByTestId('spiral-base-plane-select').selectOption('plane-top');
    await leftDock.getByTestId('spiral-start-radius').fill('10');
    await leftDock.getByTestId('spiral-pitch-input').fill('6');
    await leftDock.getByTestId('spiral-revolutions').fill('3');
    await leftDock.getByTestId('spiral-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 45000);

    const spiralHealth = await getSolidHealthSnapshot(page);
    expect(spiralHealth.featureErrors).toEqual({});
    const spiralCurvePayload = await page.evaluate(() => {
      const payloads = window.__test_bridge__!.useCadStore.getState().meshPayloads ?? [];
      const curves = payloads.filter((p) => p.bodyKind === 'CURVE');
      return curves.map((c) => ({
        edgeLen: c.edgePositions.length,
        faceLen: c.facePositions.length,
      }));
    });
    expect(spiralCurvePayload.length).toBeGreaterThanOrEqual(1);
    expect(spiralCurvePayload[0].edgeLen).toBeGreaterThan(0);
    expect(spiralCurvePayload[0].faceLen).toBe(0);

    // 確認 Curve 分流未污染 tipFeatureId
    const tipAfterSpiral = await page.evaluate(
      () => window.__test_bridge__!.useCadStore.getState().document!.bodies[0].tipFeatureId
    );
    expect(tipAfterSpiral).toBeNull();

    // 2. 於前基準面 (plane-front) 關閉 Grid Snap 與 Snap 後繪製矩形截面 [8.5, -1.5] x [11.5, 1.5]（尺寸 3x3，距次圈 r=16 仍保有 3mm 安全間隙）
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    for (const toggleName of ['Grid Snap', 'Snap'] as const) {
      const btn = page.getByRole('button', { name: toggleName, exact: true });
      const cls = (await btn.getAttribute('class')) ?? '';
      if (cls.includes('text-sky-300')) {
        await btn.click();
      }
    }
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, 8.5, -1.5);
    await clickSketch2D(page, 11.5, 1.5);
    await page.keyboard.press('Escape');
    await expect(page.locator('footer')).not.toContainText('0/0 完全約束');
    // 對準矩形中心 (10, 0) 以正值 deltaY (+600, 因 invertZoom=true) 滾輪放大，確保線段中點遠離頂點 12px 閾值
    const rectFocus = await sketch2DToCanvasScreen(page, 10, 0);
    await page.mouse.move(rectFocus.clientX, rectFocus.clientY);
    await page.mouse.wheel(0, 600);
    await page.mouse.wheel(0, 600);
    await waitForCameraStable(page, 80);
    await placeSmartDimensionUI(page, [{ x: 10, y: -1.5 }], { x: 10, y: -4.5 }, '3');
    await placeSmartDimensionUI(page, [{ x: 11.5, y: 0 }], { x: 14.5, y: 0 }, '3');
    await confirmSketchViaUI(page);

    // 3. 掃掠填料沿 SPIRAL 掃掠，驗證預設無扭轉 BINORMAL 與 Y 高度鎖定在 ~2mm
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '掃掠填料', exact: true }).click();
    await expect(leftDock).toContainText('掃掠路徑 (Path)');
    await leftDock.getByTestId('sweep-path-mode-SPIRAL').click();
    const spiralOptVal = await leftDock
      .getByTestId('sweep-path-spiral-select')
      .locator('option')
      .nth(1)
      .getAttribute('value');
    await leftDock.getByTestId('sweep-path-spiral-select').selectOption(spiralOptVal!);
    await expect(leftDock.getByLabel('掃掠方向模式')).toHaveValue('BINORMAL');
    await leftDock.getByTestId('sweep-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);

    const sweptHealth = await getSolidHealthSnapshot(page);
    expect(sweptHealth.featureErrors).toEqual({});
    expect(sweptHealth.boundingBox).not.toBeNull();
    // 無扭轉平面掃掠高度嚴格鎖定在 ~3.0 mm (無翻轉扭曲)
    expect(sweptHealth.boundingBox!.spanY).toBeLessThan(3.5);
    await saveStepScreenshot(page, 'gate3k-test2-spiral-flat-spring.png', SCREENSHOT_DIR);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3k-test2-spiral-sweep',
      sweptHealth.boundingBox!,
      'gate3k-test2-spiral-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    errorMonitor.assertClean();
  });

  test('測項 3（P0 Stage 3）：3D 投影曲線 SKETCH_ON_FACE + 曲面跟隨掃掠 (AUXILIARY_SPINE) + STEP 閉環', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立圓柱體 (R=20, H=30, Y in [0, 30])
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await createCircleViaUI(page, 0, 0, 40);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('30');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);
    const cylBaseHealth = await getSolidHealthSnapshot(page);
    expect(cylBaseHealth.featureErrors).toEqual({});

    // 2. 於前基準面畫一條斜線 (0, 5) -> (10, 25) 準備投影至圓柱表面
    await createLineSketchOnPlaneViaUI(page, '前基準面', { x: 0, y: 5 }, { x: 10, y: 25 });

    // 3. 開啟投影曲線 PROJECTED_CURVE，點選圓柱前側面 { x: 0, y: 15, z: 20 }，設 CLOSEST_TO_SOURCE + 自訂 Z 方向
    await hideDatumPlanesUI(page);
    await orbitViewportUI(page, -40, 20);
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '投影曲線', exact: true }).click();
    await expect(leftDock).toContainText('3D 投影曲線');

    await leftDock.getByTestId('proj-mode-SKETCH_ON_FACE').click();
    const sketches = await page.evaluate(() => {
      return window.__test_bridge__!.useCadStore
        .getState()
        .document!.bodies[0].features.filter((f) => f.type === 'SKETCH')
        .map((f) => f.id);
    });
    await leftDock.getByTestId('proj-source-sketch-select').selectOption(sketches[1]);
    await leftDock.getByTestId('proj-pick-target-faces-btn').click();
    await clickWorld3D(page, 0, 15, 20);
    await leftDock.getByTestId('proj-result-filter-select').selectOption('CLOSEST_TO_SOURCE');
    await leftDock.getByTestId('proj-curve-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 45000);

    const projHealth = await getSolidHealthSnapshot(page);
    expect(projHealth.featureErrors).toEqual({});

    // 4. 在 Y=5 偏移基準面畫 r=1.5 圓形截面，中心落在 (0, -20) 即空間 (0, 5, +20)
    await createOffsetDatumPlaneUI(page, 'plane-top', 5);
    const datumFeatureId = await page.evaluate(() => {
      const feats = window.__test_bridge__!.useCadStore.getState().document!.bodies[0].features;
      return feats.filter((f) => f.type === 'DATUM_PLANE').slice(-1)[0].id;
    });
    await leftDock.getByText('基準面', { exact: false }).locator('..').first();
    const datumRow = leftDock.locator(`[data-testid="feature-row-${datumFeatureId}"]`);
    if (await datumRow.isVisible()) {
      await datumRow.click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製', exact: true }).click();
    } else {
      // 由右鍵選單或樹狀文字開啟該偏移基準面草圖
      const planeText = leftDock.getByText(/基準面\d+|DatumPlane/).last();
      await planeText.click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製', exact: true }).click();
    }
    await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
    await waitForCameraStable(page, 80);
    await createCircleViaUI(page, 0, -20, 5);

    // 5. 沿 PROJECTED_CURVE 執行沿曲面法向跟隨掃掠 (AUXILIARY_SPINE)
    const circleSketchId = await page.evaluate(() => {
      const sks = window.__test_bridge__!.useCadStore
        .getState()
        .document!.bodies[0].features.filter((f) => f.type === 'SKETCH');
      return sks[2].id;
    });
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '掃掠填料', exact: true }).click();
    await leftDock.getByLabel('輪廓截面草圖').selectOption(circleSketchId);
    await leftDock.getByTestId('sweep-path-mode-PROJECTED_CURVE').click();
    const curveOpt = await leftDock
      .getByTestId('sweep-path-curve-select')
      .locator('option')
      .nth(1)
      .getAttribute('value');
    await leftDock.getByTestId('sweep-path-curve-select').selectOption(curveOpt!);
    const followCb = leftDock.getByTestId('sweep-follow-surface-normal');
    if (!(await followCb.isChecked())) {
      await followCb.check();
    }
    await expect(leftDock.getByLabel('掃掠方向模式')).toHaveValue('AUXILIARY_SPINE');
    await leftDock.getByTestId('sweep-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);

    const sweepHealth = await getSolidHealthSnapshot(page);
    expect(sweepHealth.featureErrors).toEqual({});
    expect(sweepHealth.volume).toBeGreaterThan(cylBaseHealth.volume + 10);
    await saveStepScreenshot(page, 'gate3k-test3-projected-curve-sweep.png', SCREENSHOT_DIR);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3k-test3-projected-sweep',
      sweepHealth.boundingBox!,
      'gate3k-test3-projected-sweep-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    errorMonitor.assertClean();
  });

  test('測項 4（P0 Stage 4）：掃出曲面 RMF 與扭轉＋曲面加厚自動隱藏原曲面閉環驗證', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 畫開放直線輪廓 (-15, 0) -> (15, 0) 于 plane-front，及脊線 (0, 0) -> (0, -40) 于 plane-top (即沿 +Z 長 40mm)
    await createLineSketchOnPlaneViaUI(page, '前基準面', { x: -15, y: 0 }, { x: 15, y: 0 });
    await createLineSketchOnPlaneViaUI(page, '上基準面', { x: 0, y: 0 }, { x: 0, y: -40 });

    // 2. 開啟 Surfaces -> 掃出曲面 (RMF_CUSTOM + twist 30 deg)
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '掃出曲面', exact: true }).click();
    await expect(leftDock).toContainText('掃出曲面');

    await leftDock.getByTestId('surface-sweep-path-SKETCH').click();
    await leftDock.getByTestId('surface-sweep-orientation-select').selectOption('RMF_CUSTOM');
    await leftDock.getByTestId('surface-sweep-twist-input').fill('30');
    await leftDock.getByTestId('surface-sweep-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);

    const surfHealth = await getSolidHealthSnapshot(page);
    expect(surfHealth.featureErrors).toEqual({});
    const surfBodyCheck = await page.evaluate(() => {
      const entries = Object.values(
        window.__test_bridge__!.useCadStore.getState().meshPayloads ?? {}
      );
      return entries.filter((p) => p.bodyKind === 'SURFACE').length;
    });
    expect(surfBodyCheck).toBeGreaterThanOrEqual(1);
    await saveStepScreenshot(page, 'gate3k-test4-surface-sweep-rmf.png', SCREENSHOT_DIR);

    // 3. 對掃出曲面執行 SURFACE_THICKEN (2mm) -> 驗證原曲面隱藏且產出單一實心
    await header.getByRole('button', { name: '加厚', exact: true }).click();
    const targetSel = leftDock.locator('select').first();
    const sweepSurfVal = await targetSel
      .locator('option', { hasText: /SurfaceSweep|掃出曲面/ })
      .first()
      .getAttribute('value');
    await targetSel.selectOption(sweepSurfVal!);
    await leftDock.locator('input[type="text"]').first().fill('2');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    const thickenHealth = await getSolidHealthSnapshot(page);
    expect(thickenHealth.featureErrors).toEqual({});
    const remainingSurfs = await page.evaluate(() => {
      const entries = Object.values(
        window.__test_bridge__!.useCadStore.getState().meshPayloads ?? {}
      );
      return entries.filter((p) => p.bodyKind === 'SURFACE').length;
    });
    expect(remainingSurfs).toBe(0);
    await saveStepScreenshot(page, 'gate3k-test4-surface-sweep-thickened.png', SCREENSHOT_DIR);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3k-test4-surface-sweep',
      thickenHealth.boundingBox!,
      'gate3k-test4-surface-sweep-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    errorMonitor.assertClean();
  });

  test('測項 5（P0 Stage 5）：統一邊界曲面（G1 虛擬相切帶＋加厚）與多導引相切放樣 LOFT + STEP 閉環', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 於 plane-top 建立 20x20 閉合 4 邊矩形草圖（對邊 U1/U2 + 對邊 V1/V2 供 MakeFilling + G1 虛擬帶狀面使用）
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, 0, 0);
    await clickSketch2D(page, 20, 20);
    await page.keyboard.press('Escape');
    await placeSmartDimensionUI(page, [{ x: 10, y: 0 }], { x: 10, y: -5 }, '20');
    await placeSmartDimensionUI(page, [{ x: 20, y: 10 }], { x: 25, y: 10 }, '20');
    await confirmSketchViaUI(page);

    // 2. 開啟邊界曲面 (SURFACE_BOUNDARY)，U 向加入對邊 0, 2、V 向加入對邊 1, 3，並將第 1 條設為 G1 虛擬相切帶
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '邊界曲面', exact: true }).click();
    await expect(leftDock).toContainText('邊界曲面 (Boundary Surface)');

    const dir1SketchBtn = leftDock.getByRole('button', { name: '草圖邊線' }).nth(0);
    const dir1SketchSel = dir1SketchBtn.locator('..').locator('select');
    const opt0 = await dir1SketchSel.locator('option').nth(0).getAttribute('value');
    const opt1 = await dir1SketchSel.locator('option').nth(1).getAttribute('value');
    const opt2 = await dir1SketchSel.locator('option').nth(2).getAttribute('value');
    const opt3 = await dir1SketchSel.locator('option').nth(3).getAttribute('value');
    await dir1SketchSel.selectOption(opt0!);
    await dir1SketchBtn.click();
    await dir1SketchSel.selectOption(opt2!);
    await dir1SketchBtn.click();

    const dir2SketchBtn = leftDock.getByRole('button', { name: '草圖邊線' }).nth(1);
    const dir2SketchSel = dir2SketchBtn.locator('..').locator('select');
    await dir2SketchSel.selectOption(opt1!);
    await dir2SketchBtn.click();
    await dir2SketchSel.selectOption(opt3!);
    await dir2SketchBtn.click();

    await leftDock.getByLabel('DIR1-continuity-0').selectOption('G1');
    await leftDock.getByLabel('邊界曲面風格').selectOption('AUTO');
    await leftDock.getByTestId('surface-boundary-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);

    const boundHealth = await getSolidHealthSnapshot(page);
    expect(boundHealth.featureErrors).toEqual({});
    await saveStepScreenshot(page, 'gate3k-test5-boundary-surface.png', SCREENSHOT_DIR);

    // 將邊界曲面加厚 2mm 成實體
    await header.getByRole('button', { name: '加厚', exact: true }).click();
    const thickenSel = leftDock.locator('select').first();
    const boundOptVal = await thickenSel
      .locator('option', { hasText: /SurfaceBoundary|邊界曲面/ })
      .first()
      .getAttribute('value');
    await thickenSel.selectOption(boundOptVal!);
    await leftDock.locator('input[type="text"]').first().fill('2');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 3. 再開新檔測試多導引線 + NORMAL_TO_PROFILE 首尾相切放樣 LOFT + STEP 閉環
    await header.getByTestId('btn-new-document').click();
    await waitForCadAndSolverIdle(page);

    // 底部中心矩形 24x24 @ plane-top (y=0)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, -12, -12);
    await clickSketch2D(page, 12, 12);
    await page.keyboard.press('Escape');
    await placeSmartDimensionUI(page, [{ x: 0, y: -12 }], { x: 0, y: -16 }, '24');
    await placeSmartDimensionUI(page, [{ x: 12, y: 0 }], { x: 16, y: 0 }, '24');
    await confirmSketchViaUI(page);

    // 上方直徑 16 圓 @ offset +30 mm
    await createOffsetDatumPlaneUI(page, 'plane-top', 30);
    await leftDock.getByText(/基準面\d+|DatumPlane/).last().click();
    await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
    await header.getByRole('button', { name: '草圖繪製', exact: true }).click();
    await waitForCadAndSolverIdle(page, 15000);
    await createCircleViaUI(page, 0, 0, 16);

    // 導引線 @ plane-front: (12, 0) -> (8, 30) 精確穿刺矩形右緣 (x=12, y=0) 與上圓右極點 (x=8, y=30)
    await createLineSketchOnPlaneViaUI(page, '前基準面', { x: 12, y: 0 }, { x: 8, y: 30 });

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '放樣填料', exact: true }).click();
    await expect(leftDock).toContainText('放樣填料');

    // 移除自動帶入的第 3 個導引草圖（開放直線段），僅保留兩個閉合截面
    await leftDock.getByLabel('移除截面 3').click();

    const guideSel = leftDock.getByLabel('加入放樣導引線');
    const guideOptVal = await guideSel
      .locator('option')
      .last()
      .getAttribute('value');
    await guideSel.selectOption(guideOptVal!);
    await leftDock.getByLabel('新增導引線').click();

    await leftDock.getByTestId('loft-start-constraint-type').selectOption('NORMAL_TO_PROFILE');
    await leftDock.getByTestId('loft-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);

    const loftHealth = await getSolidHealthSnapshot(page);
    expect(loftHealth.featureErrors).toEqual({});
    expect(loftHealth.volume).toBeGreaterThan(3000);
    await saveStepScreenshot(page, 'gate3k-test5-guided-loft.png', SCREENSHOT_DIR);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3k-test5-guided-loft',
      loftHealth.boundingBox!,
      'gate3k-test5-guided-loft-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    errorMonitor.assertClean();
  });

  test('測項 6（P0 Stage 6）：立方體 3 匯聚邊 + 頂點縮進 Setback Blend (低於 d_min 警示 -> 10mm 合法重建) + STEP 閉環', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立 60x60x60 立方體（X∈[-30,30], Y∈[0,60], Z∈[-30,30]）
    await createBoxOnPlaneViaUI(page, '上基準面', -30, -30, 30, 30, 60, true);
    const cubeHealth = await getSolidHealthSnapshot(page);
    expect(cubeHealth.featureErrors).toEqual({});
    expect(cubeHealth.volume).toBeCloseTo(216000, -1);

    // 2. 隱藏基準面 -> 開啟 圓角 PropertyManager -> R=6 選取頂角 (30, 60, 30) 之三匯聚邊
    await hideDatumPlanesUI(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    await expect(leftDock).toContainText('圓角');

    const radiusInput = leftDock.locator('input[placeholder*="5"]').first();
    if (await radiusInput.isVisible()) {
      await radiusInput.fill('6');
    } else {
      await leftDock.locator('input[type="text"]').first().fill('6');
    }

    await setStandardViewUI(page, '等角視圖');
    await zoomToFitUI(page);
    await clickWorld3D(page, 15, 60, 30);
    await clickWorld3D(page, 30, 60, 15);
    await clickWorld3D(page, 30, 30, 30);
    await expect(leftDock).toContainText('3 項已選取');

    // 3. 切換頂點拾取 -> 點擊角頂點 (30, 60, 30)
    await leftDock.getByTestId('fillet-setback-vertex-pick-toggle').click();
    await clickWorld3D(page, 30, 60, 30);

    const vertexCard = leftDock.locator('[data-testid^="setback-vertex-card-"]').first();
    await expect(vertexCard).toBeVisible({ timeout: 10000 });
    const distInputs = vertexCard.locator('[data-testid^="setback-distance-input-"]');
    expect(await distInputs.count()).toBe(3);

    // 4. 先輸入低於 d_min=6 的距離 (4mm) 驗證告警，再修正為 10mm
    await distInputs.nth(0).fill('4');
    await expect(leftDock.getByTestId('setback-distance-warning')).toBeVisible();

    for (let i = 0; i < 3; i++) {
      await distInputs.nth(i).fill('10');
    }
    await expect(leftDock.getByTestId('setback-distance-warning')).toBeHidden();

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    const setbackHealth = await getSolidHealthSnapshot(page);
    expect(setbackHealth.featureErrors).toEqual({});
    expect(setbackHealth.volume).toBeLessThan(216000);
    expect(setbackHealth.volume).toBeGreaterThan(210000);
    await saveStepScreenshot(page, 'gate3k-test6-setback-fillet.png', SCREENSHOT_DIR);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3k-test6-setback-fillet',
      setbackHealth.boundingBox!,
      'gate3k-test6-setback-fillet-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(stepReport.faces).toBeGreaterThan(6);
    errorMonitor.assertClean();
  });
});
