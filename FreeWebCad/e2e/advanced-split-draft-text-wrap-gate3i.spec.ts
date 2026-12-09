/**
 * Gate 3.I: 終局品質驗收閘門 — 實體分割、分模線階梯拔模、草圖文字與曲面包覆浮雕全量驗收套件
 * File: FreeWebCad/e2e/advanced-split-draft-text-wrap-gate3i.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.57-solid-split-slice-and-boolean-fragments.md
 * 2. docs/tasks/task-3.58-parting-line-and-step-draft.md
 * 3. docs/tasks/task-3.59-sketch-text-shapestring-vector-generator.md
 * 4. docs/tasks/task-3.60-surface-wrap-and-emboss-deboss.md
 * 5. docs/tasks/task-3.61-gate-3i-split-draft-text-emboss-verification-gate.md
 * 6. docs/guides/cad-full-ui-modeling-playbook.md（100% 全 UI 操作、STEP 雙重閘門、嚴禁竄改 Store）
 */

import { test, expect, type Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  clickWorld3D,
  orbitViewportUI,
  zoomViewportByWheel,
  enterSketchOnDatumPlaneUI,
  selectSketchRibbonToolUI,
  placeSmartDimensionUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  world3DToSketch2D,
} from './helpers/fullUiCadHelper';

const SCREENSHOT_DIR = 'test-results/gate3i';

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

async function createBoxViaUI(
  page: Page,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  depth: number,
  mergeResult = true
): Promise<void> {
  await enterSketchOnDatumPlaneUI(page, '前基準面');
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

  if (!mergeResult) {
    const mergeLabel = leftDock.locator('label:has-text("合併結果")');
    const mergeCheckbox = mergeLabel.locator('input[type="checkbox"]');
    if (await mergeCheckbox.isChecked()) {
      await mergeCheckbox.uncheck();
    }
  }

  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function createCylinderTopViaUI(page: Page, diameter: number, height: number): Promise<void> {
  await enterSketchOnDatumPlaneUI(page, '上基準面');
  await selectSketchRibbonToolUI(page, '圓形');
  await clickSketch2D(page, 0, 0);
  await clickSketch2D(page, diameter / 2, 0);
  await page.keyboard.press('Escape');
  await placeSmartDimensionUI(
    page,
    [{ x: diameter / 2, y: 0 }],
    { x: diameter / 2 + 6, y: 6 },
    String(diameter)
  );
  await confirmSketchViaUI(page);

  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '伸長填料', exact: true }).click();
  await expect(leftDock).toContainText(/伸長填料|Pad/);

  const depthInput = leftDock.locator('input[placeholder*="20"]').first();
  await depthInput.fill(String(height));
  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function createOffsetDatumPlaneUI(
  page: Page,
  basePlaneValue: string,
  offsetMm: number
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText('基準面');

  const firstRefSelect = leftDock.locator('select').first();
  await firstRefSelect.selectOption(basePlaneValue);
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
  await expect(openDialog).toBeHidden();
  await waitForCadAndSolverIdle(page, 45000);

  const reimportedHealth = await getSolidHealthSnapshot(page);
  await orbitViewportUI(page, -90, -50);
  await zoomToFitUI(page);
  await saveStepScreenshot(page, screenshotName, SCREENSHOT_DIR);

  expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
  expect(reimportedHealth.boundingBox).not.toBeNull();
  expect(
    Math.abs(reimportedHealth.boundingBox!.spanX - expectedBBoxBefore.spanX)
  ).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(reimportedHealth.boundingBox!.spanY - expectedBBoxBefore.spanY)
  ).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(reimportedHealth.boundingBox!.spanZ - expectedBBoxBefore.spanZ)
  ).toBeLessThanOrEqual(0.5);

  return stepReport;
}

test.describe('Gate 3.I: 實體分割、分模線階梯拔模、草圖文字與曲面包覆浮雕全 UI 驗收套件', () => {
  test('測項 1a：實體分割單塊保留 (SPLIT) 與正交四象限切片分離 (SLICE_APART)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 建立 20×20×20 方塊 (X∈[-10,10], Y∈[-10,10], Z∈[0,20])，體積 8000 mm³
    await createBoxViaUI(page, -10, -10, 10, 10, 20);
    const boxHealth = await getSolidHealthSnapshot(page);
    expect(boxHealth.featureErrors).toEqual({});
    expect(Math.abs(boxHealth.volume - 8000)).toBeLessThan(10);

    // 建立 Z=10 偏移基準面 (基準面4)
    await createOffsetDatumPlaneUI(page, 'plane-front', 10);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 執行 SPLIT 單刀切半並只保留碎片 #0
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '分割', exact: true }).click();
    await expect(leftDock).toContainText('運算模式 (Split Mode)');

    await leftDock.getByRole('button', { name: '分割保留', exact: true }).click();
    const splitToolSelect = leftDock.getByLabel('新增切割工具');
    const datum4Val = await splitToolSelect
      .locator('option', { hasText: '基準面4' })
      .first()
      .getAttribute('value');
    expect(datum4Val).toBeTruthy();
    await splitToolSelect.selectOption(datum4Val!);
    await leftDock.locator('button[title="加入工具"]').click();

    await expect(leftDock).toContainText('結果本體 / 碎片 (2)');
    await expect(leftDock).toContainText('碎片 #0');
    await expect(leftDock).toContainText('碎片 #1');

    // 取消勾選碎片 #1，僅保留單塊 (~4000 mm³)
    const chunk1Row = leftDock.locator('label:has-text("碎片 #1")');
    await chunk1Row.locator('input[type="checkbox"]').uncheck();

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const splitHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3i-test1a-split-single.png', SCREENSHOT_DIR);
    expect(splitHealth.featureErrors).toEqual({});
    expect(Math.abs(splitHealth.volume - 4000)).toBeLessThan(20);
    expect(Math.abs(splitHealth.boundingBox!.spanZ - 10)).toBeLessThan(0.5);

    // 2. 雙擊編輯 Split 特徵，切換至 SLICE_APART 並改用右基準面 (X=0) + 上基準面 (Y=0) 切為 4 塊獨立實心
    const treeSplitItem = leftDock.locator('text=/分割|Split/').first();
    await treeSplitItem.dblclick();
    await expect(leftDock).toContainText('運算模式 (Split Mode)');

    // 移除既有全部切割工具
    while ((await leftDock.locator('button[title="移除此切割工具"]').count()) > 0) {
      await leftDock.locator('button[title="移除此切割工具"]').first().click();
    }
    await expect(leftDock).toContainText('切割工具 (0)');

    // 切換切片分離 (SLICE_APART)
    await leftDock.getByRole('button', { name: '切片分離', exact: true }).click();
    await leftDock.getByLabel('新增切割工具').selectOption('DATUM_PLANE:plane-right');
    await leftDock.locator('button[title="加入工具"]').click();
    await leftDock.getByLabel('新增切割工具').selectOption('DATUM_PLANE:plane-top');
    await leftDock.locator('button[title="加入工具"]').click();

    await expect(leftDock).toContainText('結果本體 / 碎片 (4)');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const sliceHealth = await getSolidHealthSnapshot(page);
    await orbitViewportUI(page, -95, -55);
    await zoomToFitUI(page);
    await saveStepScreenshot(page, 'gate3i-test1a-slice-apart.png', SCREENSHOT_DIR);

    expect(sliceHealth.featureErrors).toEqual({});
    expect(Math.abs(sliceHealth.volume - 8000)).toBeLessThan(20);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3i-slice-apart',
      sliceHealth.boundingBox!,
      'gate3i-test1a-slice-reimported.png'
    );
    expect(stepReport.solids).toBe(4);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 1b：多實體重疊布林碎片化 (BOOLEAN_FRAGMENTS 拆解為 3 互斥碎片)', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 方塊 A: X∈[-10,10], Y∈[-10,10], Z∈[0,20] (8000 mm³)
    await createBoxViaUI(page, -10, -10, 10, 10, 20, true);
    // 方塊 B: X∈[0,20], Y∈[-10,10], Z∈[0,20] (8000 mm³，取消合併結果使兩實體獨立共存)
    await createBoxViaUI(page, 0, -10, 20, 10, 20, false);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '分割', exact: true }).click();
    await expect(leftDock).toContainText('運算模式 (Split Mode)');

    await leftDock.getByRole('button', { name: '布林碎片', exact: true }).click();

    // 勾選兩個上游實體作為目標實體
    const targetSection = leftDock
      .locator('div.border')
      .filter({ hasText: '目標實體' })
      .first();
    const targetCheckboxes = targetSection.locator('input[type="checkbox"]');
    const count = await targetCheckboxes.count();
    expect(count).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < count; i++) {
      if (!(await targetCheckboxes.nth(i).isChecked())) {
        await targetCheckboxes.nth(i).check();
      }
    }

    await expect(leftDock).toContainText('結果本體 / 碎片 (3)');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const fragHealth = await getSolidHealthSnapshot(page);
    await orbitViewportUI(page, -95, -55);
    await zoomToFitUI(page);
    await saveStepScreenshot(page, 'gate3i-test1b-boolean-fragments.png', SCREENSHOT_DIR);

    expect(fragHealth.featureErrors).toEqual({});
    // 兩 8000 mm³ 方塊部分重疊拆解為 3 碎片 (A\B, A∩B, B\A)，總體積嚴格介於 8500 ~ 15500 mm³
    expect(fragHealth.volume).toBeGreaterThan(8500);
    expect(fragHealth.volume).toBeLessThan(15500);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3i-boolean-fragments',
      fragHealth.boundingBox!,
      'gate3i-test1b-fragments-reimported.png'
    );
    expect(stepReport.solids).toBe(3);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 2：分模線與雙向非對稱拔模 (PARTING_LINE +5°/-3°) 及階梯拔模 (STEP_DRAFT)', async ({
    page,
  }) => {
    test.setTimeout(210_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立 40×20×20 長方塊 (X∈[-20,20], Y∈[-10,10], Z∈[0,20]，體積 16000 mm³)
    await createBoxViaUI(page, -20, -10, 20, 10, 20);
    const boxHealth = await getSolidHealthSnapshot(page);
    expect(boxHealth.featureErrors).toEqual({});
    expect(Math.abs(boxHealth.volume - 16000)).toBeLessThan(15);

    // 2. 於上基準面 (Y=0) 繪製 Z=10 水平分模線草圖 (穿過四側壁)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    const pLeft = await world3DToSketch2D(page, -25, 0, 10);
    const pRight = await world3DToSketch2D(page, 25, 0, 10);
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, pLeft.x, pLeft.y);
    await clickSketch2D(page, pRight.x, pRight.y);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    // 3. 執行分模線拔模 (PARTING_LINE + 側壁自動分割 + 雙向非對稱 +5° / -3°)
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '拔模', exact: true }).click();
    await expect(leftDock).toContainText('拔模類型 (Type of Draft)');

    await leftDock.getByTestId('draft-mode-parting').click();
    await leftDock.getByLabel('拉拔方向').selectOption('axis-z');

    const partingSketchSelect = leftDock.getByTestId('draft-parting-sketch-select');
    const lastSketchVal = await partingSketchSelect.locator('option').last().getAttribute('value');
    await partingSketchSelect.selectOption(lastSketchVal!);

    const allowSplitCb = leftDock.getByTestId('draft-allow-face-split');
    if (!(await allowSplitCb.isChecked())) {
      await allowSplitCb.check();
    }

    await leftDock.getByTestId('draft-both-sides-asymmetric').click();
    await leftDock.getByLabel('拔模角度', { exact: true }).fill('5');
    await leftDock.getByTestId('draft-angle2-input').fill('3');

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const partingHealth = await getSolidHealthSnapshot(page);
    await orbitViewportUI(page, -95, -55);
    await zoomToFitUI(page);
    await saveStepScreenshot(page, 'gate3i-test2-parting-line-draft.png', SCREENSHOT_DIR);

    expect(partingHealth.featureErrors).toEqual({});
    // 雙向向內收斂拔模後體積嚴格小於 16000 mm³（理論 ~14635 mm³）
    expect(partingHealth.volume).toBeGreaterThan(14000);
    expect(partingHealth.volume).toBeLessThan(15400);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3i-parting-draft',
      partingHealth.boundingBox!,
      'gate3i-test2-parting-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(stepReport.faces).toBe(10); // 上4斜側 + 下4斜側 + 頂面 + 底面

    // 4. 再驗證階梯拔模 (STEP_DRAFT)
    await header.getByTestId('btn-new-document').click();
    await waitForCadAndSolverIdle(page);
    await createBoxViaUI(page, -20, -10, 20, 10, 20);

    // 繪製階梯折線分模草圖 (Z=8 -> Z=12)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    const s1 = await world3DToSketch2D(page, -25, 0, 8);
    const s2 = await world3DToSketch2D(page, 0, 0, 8);
    const s3 = await world3DToSketch2D(page, 0, 0, 12);
    const s4 = await world3DToSketch2D(page, 25, 0, 12);
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, s1.x, s1.y);
    await clickSketch2D(page, s2.x, s2.y);
    await clickSketch2D(page, s3.x, s3.y);
    await clickSketch2D(page, s4.x, s4.y);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '拔模', exact: true }).click();
    await leftDock.getByTestId('draft-mode-step').click();
    await leftDock.getByLabel('拉拔方向').selectOption('axis-z');
    const stepSkSelect = leftDock.getByTestId('draft-parting-sketch-select');
    const stepSkVal = await stepSkSelect.locator('option').last().getAttribute('value');
    await stepSkSelect.selectOption(stepSkVal!);
    await leftDock.getByTestId('draft-both-sides-asymmetric').click();
    await leftDock.getByLabel('拔模角度', { exact: true }).fill('5');
    await leftDock.getByTestId('draft-angle2-input').fill('3');
    await leftDock.getByTestId('draft-step-transition-perpendicular_step').click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const stepDraftHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3i-test2-step-draft.png', SCREENSHOT_DIR);
    expect(stepDraftHealth.featureErrors).toEqual({});
    expect(stepDraftHealth.volume).toBeLessThan(15800);
    expect(stepDraftHealth.volume).toBeGreaterThan(13500);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 3：2D 草圖向量文字 ("FWC-08" 含內島孔) 凸字 PAD 與沿弧排字凹字 POCKET', async ({
    page,
  }) => {
    test.setTimeout(210_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立 60×25×6 mm 底板 (X∈[-30,30], Y∈[-12.5,12.5], Z∈[0,6]，體積 9000 mm³)
    await createBoxViaUI(page, -30, -12.5, 30, 12.5, 6);
    const baseHealth = await getSolidHealthSnapshot(page);
    expect(baseHealth.featureErrors).toEqual({});
    expect(Math.abs(baseHealth.volume - 9000)).toBeLessThan(15);

    // 2. 建立 Z=6 正面偏移基準面 (基準面4) 並開啟草圖輸入文字 "FWC-08"
    await createOffsetDatumPlaneUI(page, 'plane-front', 6);
    await enterSketchOnDatumPlaneUI(page, '基準面4' as '前基準面');

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '文字', exact: true }).click();
    await expect(leftDock).toContainText('草圖文字 (Sketch Text)');

    await leftDock.getByTestId('sketch-text-input').fill('FWC-08');
    await leftDock.getByTestId('sketch-text-height-input').fill('7');
    await leftDock.getByRole('button', { name: '置中', exact: true }).click();
    await leftDock.getByTestId('sketch-text-place-btn').click();
    await leftDock.getByTestId('sketch-text-confirm-btn').click();
    await confirmSketchViaUI(page);

    // 3. 拉伸凸字 (PAD +2 mm)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('2');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    const embossTextHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3i-test3-text-pad.png', SCREENSHOT_DIR);
    expect(embossTextHealth.featureErrors).toEqual({});
    // 凸字增料：顯著大於純基板 (9000)，且遠小於無孔填滿包圍盒增料
    expect(embossTextHealth.volume).toBeGreaterThan(9050);
    expect(embossTextHealth.volume).toBeLessThan(9500);

    // 4. 於基準面4 開新草圖，繪製圓弧路徑 + 沿弧排字 "ARC" + POCKET (-1.5 mm)
    await enterSketchOnDatumPlaneUI(page, '基準面4' as '前基準面');
    await selectSketchRibbonToolUI(page, '三點弧');
    await clickSketch2D(page, 18, -8); // start
    await clickSketch2D(page, -18, -8); // end
    await clickSketch2D(page, 0, -5); // point on arc
    await page.keyboard.press('Escape');

    await header.getByRole('button', { name: '文字', exact: true }).click();
    await leftDock.getByTestId('sketch-text-input').fill('ARC');
    await leftDock.getByTestId('sketch-text-height-input').fill('4');
    const guideSelect = leftDock.getByTestId('sketch-text-guide-select');
    const arcOptVal = await guideSelect.locator('option').nth(1).getAttribute('value');
    await guideSelect.selectOption(arcOptVal!);
    await leftDock.getByTestId('sketch-text-place-btn').click();
    await leftDock.getByTestId('sketch-text-confirm-btn').click();
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.locator('input[placeholder*="10"]').first().fill('1.5');
    // 確保向底板內部 (-Z) 切除
    const revBtn = leftDock.locator('button[title="反轉方向"]').first();
    if (await revBtn.isVisible()) {
      await revBtn.click();
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    const pocketTextHealth = await getSolidHealthSnapshot(page);
    await orbitViewportUI(page, -90, -55);
    await zoomToFitUI(page);
    await saveStepScreenshot(page, 'gate3i-test3-text-arc-pocket.png', SCREENSHOT_DIR);

    expect(pocketTextHealth.featureErrors).toEqual({});
    expect(pocketTextHealth.volume).toBeLessThan(embossTextHealth.volume - 5);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3i-sketch-text',
      pocketTextHealth.boundingBox!,
      'gate3i-test3-text-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 4：圓柱曲面包覆浮雕 EMBOSS (+1.5mm)、凹雕 DEBOSS (-1.5mm) 與蝕刻 SCRIBE', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立 Ø30 × H40 mm 圓柱體 (理論體積 π * 15^2 * 40 ≈ 28274.33 mm³)
    await createCylinderTopViaUI(page, 30, 40);
    const cylHealth = await getSolidHealthSnapshot(page);
    expect(cylHealth.featureErrors).toEqual({});
    expect(Math.abs(cylHealth.volume - 28274.33)).toBeLessThan(300);

    // 2. 於前基準面建立含字框草圖 ("08" 或 8x12 mm 矩形輪廓)
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, -5, 14);
    await clickSketch2D(page, 5, 26);
    await page.keyboard.press('Escape');
    await placeSmartDimensionUI(page, [{ x: 0, y: 14 }], { x: 0, y: 10 }, '10');
    await placeSmartDimensionUI(page, [{ x: 5, y: 20 }], { x: 9, y: 20 }, '12');
    await confirmSketchViaUI(page);

    // 3. 隱藏基準面後開啟「包覆 (Wrap)」，選取圓柱側面測試 EMBOSS (+1.5 mm)
    await hideDatumPlanesUI(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '包覆', exact: true }).click();
    await expect(leftDock).toContainText('包覆成形模式 (Wrap Method)');

    await orbitViewportUI(page, -95, -55);
    await zoomToFitUI(page);
    await clickWorld3D(page, 0, 20, 15);
    await expect(leftDock).toContainText('1 已選取');

    await leftDock.getByTestId('wrap-method-EMBOSS').click();
    await leftDock.getByTestId('wrap-depth-input').fill('1.5');
    await leftDock.getByTestId('pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);

    const embossHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3i-test4-wrap-emboss.png', SCREENSHOT_DIR);
    expect(embossHealth.featureErrors).toEqual({});
    expect(embossHealth.volume).toBeGreaterThan(cylHealth.volume);
    // 浮雕凸起後拓撲面數應由圓柱原 3 面顯著增加
    expect(embossHealth.triangleCount).toBeGreaterThan(cylHealth.triangleCount);

    // 4. 雙擊 Wrap 特徵切換為 DEBOSS (-1.5 mm)
    await leftDock.locator('text=/包覆|Wrap/').first().dblclick();
    await leftDock.getByTestId('wrap-method-DEBOSS').click();
    await leftDock.getByTestId('wrap-depth-input').fill('1.5');
    await leftDock.getByTestId('pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);

    const debossHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3i-test4-wrap-deboss.png', SCREENSHOT_DIR);
    expect(debossHealth.featureErrors).toEqual({});
    expect(debossHealth.volume).toBeLessThan(cylHealth.volume);

    // 5. 雙擊 Wrap 特徵切換為 SCRIBE (蝕刻分面：體積不變、表面拓撲面數增加)
    await leftDock.locator('text=/包覆|Wrap/').first().dblclick();
    await leftDock.getByTestId('wrap-method-SCRIBE').click();
    await leftDock.getByTestId('pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);

    const scribeHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3i-test4-wrap-scribe.png', SCREENSHOT_DIR);
    expect(scribeHealth.featureErrors).toEqual({});
    expect(Math.abs(scribeHealth.volume - cylHealth.volume)).toBeLessThan(20);

    const scribeStepReport = await verifyStepRoundTripUI(
      page,
      'gate3i-wrap-scribe',
      scribeHealth.boundingBox!,
      'gate3i-test4-wrap-reimported.png'
    );
    expect(scribeStepReport.solids).toBe(1);
    expect(scribeStepReport.cylindricalSurfaces).toBeGreaterThanOrEqual(1);
    expect(scribeStepReport.faces).toBeGreaterThan(3); // 圓柱原 3 面，蝕刻後增加

    expect(errorMonitor.pageErrors).toEqual([]);
  });
});
