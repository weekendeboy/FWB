/**
 * Gate 3.H: 終局品質驗收閘門 — 變化半徑圓角、螺旋螺紋掃掠與自由曲面混合建模全量驗收套件
 * File: FreeWebCad/e2e/advanced-surface-varfillet-helix-gate3h.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.52-variable-radius-fillet.md
 * 2. docs/tasks/task-3.53-helix-curve-and-helical-thread-sweep.md
 * 3. docs/tasks/task-3.54-surface-foundation-filling-geomfill-offset.md
 * 4. docs/tasks/task-3.55-surface-edit-sew-thicken-cut-and-replace-face.md
 * 5. docs/tasks/task-3.56-gate-3h-surface-varfillet-helix-verification-gate.md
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
} from './helpers/fullUiCadHelper';

const SCREENSHOT_DIR = 'test-results/gate3h';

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
    // 關閉選單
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
  depth: number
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

async function verifyStepRoundTripUI(
  page: Page,
  partName: string,
  expectedVolumeBefore: { spanX: number; spanY: number; spanZ: number },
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
    Math.abs(reimportedHealth.boundingBox!.spanX - expectedVolumeBefore.spanX)
  ).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(reimportedHealth.boundingBox!.spanY - expectedVolumeBefore.spanY)
  ).toBeLessThanOrEqual(0.5);
  expect(
    Math.abs(reimportedHealth.boundingBox!.spanZ - expectedVolumeBefore.spanZ)
  ).toBeLessThanOrEqual(0.5);

  return stepReport;
}

test.describe('Gate 3.H: 變化半徑圓角、螺旋螺紋掃掠與自由曲面混合建模全 UI 驗收套件', () => {
  test('測項 1：變化半徑圓角 (R5 → R2.5@u=0.5 → R1.5) 與 STEP 閉環驗證', async ({ page }) => {
    test.setTimeout(180_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 建立 20×20×20 方塊 (X∈[2,22], Y∈[2,22], Z∈[0,20]，遠離基準面交線)
    await createBoxViaUI(page, 2, 2, 22, 22, 20);
    const boxHealth = await getSolidHealthSnapshot(page);
    expect(boxHealth.featureErrors).toEqual({});
    expect(boxHealth.volume).toBeGreaterThan(7990);

    await hideDatumPlanesUI(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 先開圓角 PropertyManager 再調鏡頭
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    await expect(leftDock).toContainText('變化半徑 (Variable)');
    await leftDock.getByRole('button', { name: '變化半徑 (Variable)' }).click();

    await orbitViewportUI(page, -110, -70);
    await zoomToFitUI(page);

    // 點選頂部前緣邊線中點
    const bb1 = boxHealth.boundingBox!;
    await clickWorld3D(page, (bb1.min.x + bb1.max.x) / 2, bb1.max.y, bb1.max.z);
    await expect(leftDock).toContainText('1 項已選取');

    // 填入 R5 -> R1.5 與中點站 (u=0.5, R=2.5)
    await leftDock.locator('input[placeholder="3"]').first().fill('5');
    await leftDock.locator('input[placeholder="2"]').first().fill('1.5');
    await leftDock.getByRole('button', { name: /新增站點/ }).click();
    await leftDock.locator('input[title*="比例 u"]').first().fill('0.5');
    await leftDock.locator('input[title*="控制站點半徑"]').first().fill('2.5');

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const filletHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3h-test1-variable-fillet-model.png', SCREENSHOT_DIR);
    expect(filletHealth.featureErrors).toEqual({});
    expect(filletHealth.boundingBox).not.toBeNull();
    // 理論值：固定 R5 ≈ 7892.70 mm³, 固定 R1.5 ≈ 7990.34 mm³
    expect(filletHealth.volume).toBeGreaterThan(7892.7);
    expect(filletHealth.volume).toBeLessThan(7990.34);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3h-var-fillet',
      filletHealth.boundingBox!,
      'gate3h-test1-variable-fillet-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(stepReport.bsplineSurfaces).toBeGreaterThanOrEqual(1);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 2a：3D 螺旋線與實體外螺紋切削掃掠 (HELIX + SWEEP SUBTRACT AUXILIARY_SPINE)', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立 Ø20 × H16 mm 圓柱 (上基準面 +Y 方向)
    await createCylinderTopViaUI(page, 20, 16);
    const cylHealth = await getSolidHealthSnapshot(page);
    expect(cylHealth.featureErrors).toEqual({});
    expect(cylHealth.volume).toBeGreaterThan(4850);
    expect(cylHealth.volume).toBeLessThan(5150);

    // 2. 建立 3D 螺旋曲線 (R=10, pitch=3, revolutions=3, RIGHT_HAND)
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '螺旋曲線', exact: true }).click();
    await expect(leftDock).toContainText('螺旋參數定義');

    await leftDock.getByLabel('起點基準面').selectOption('plane-top');
    await leftDock.getByLabel('起始半徑').fill('10');
    await leftDock.getByRole('textbox', { name: '螺距', exact: true }).fill('3');
    await leftDock.getByRole('textbox', { name: '圈數', exact: true }).fill('3');
    await leftDock.getByRole('button', { name: '右旋 (RH)' }).click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const helixCheck = await page.evaluate(() => {
      const state = window.__test_bridge__!.useCadStore.getState();
      const curvePayloads = state.meshPayloads.filter((p) => p.bodyKind === 'CURVE');
      return {
        featureErrors: state.featureErrors,
        curveCount: curvePayloads.length,
        curveEdgeLen: curvePayloads[0]?.edgePositions?.length ?? 0,
      };
    });
    expect(helixCheck.featureErrors).toEqual({});
    expect(helixCheck.curveCount).toBe(1);
    expect(helixCheck.curveEdgeLen).toBeGreaterThan(100);

    // 3. 於前基準面繪製 60° 三角牙型截面 (X∈[8.4, 10.3], Y∈[0.2, 2.2])
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await zoomViewportByWheel(page, 600);
    await waitForCameraStable(page);
    await zoomViewportByWheel(page, 600);
    await waitForCameraStable(page);
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 10.3, 0.2);
    await clickSketch2D(page, 8.4, 1.2);
    await clickSketch2D(page, 10.3, 2.2);
    await clickSketch2D(page, 10.3, 0.2);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    // 4. 掃掠除料 (SWEEP SUBTRACT + AUXILIARY_SPINE)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '掃掠除料', exact: true }).click();
    await expect(leftDock).toContainText('掃掠路徑 (Path)');

    // 選取最新草圖作為輪廓
    const profileSelect = leftDock.getByLabel('輪廓截面草圖');
    const lastSketchVal = await profileSelect.locator('option').last().getAttribute('value');
    await profileSelect.selectOption(lastSketchVal!);

    // 切換路徑為 3D 螺旋曲線並選擇 Helix
    await leftDock.getByTestId('sweep-path-mode-HELIX').click();
    const helixSelect = leftDock.getByLabel('掃掠螺旋曲線');
    const firstHelixVal = await helixSelect.locator('option').nth(1).getAttribute('value');
    await helixSelect.selectOption(firstHelixVal!);

    await expect(leftDock.getByLabel('掃掠方向模式')).toHaveValue('AUXILIARY_SPINE');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    const cutHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3h-test2a-helix-thread-cut.png', SCREENSHOT_DIR);
    expect(cutHealth.featureErrors).toEqual({});
    expect(cutHealth.volume).toBeLessThan(cylHealth.volume - 50);
    expect(cutHealth.volume).toBeGreaterThan(3500);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3h-helix-cut',
      cutHealth.boundingBox!,
      'gate3h-test2a-helix-thread-cut-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 2b：3D 螺旋線與實體凸牙掃掠熔接 (HELIX + SWEEP ADD AUXILIARY_SPINE)', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    await createCylinderTopViaUI(page, 20, 16);
    const cylHealth = await getSolidHealthSnapshot(page);
    expect(cylHealth.featureErrors).toEqual({});

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '螺旋曲線', exact: true }).click();
    await leftDock.getByLabel('起點基準面').selectOption('plane-top');
    await leftDock.getByLabel('起始半徑').fill('10');
    await leftDock.getByRole('textbox', { name: '螺距', exact: true }).fill('3.5');
    await leftDock.getByRole('textbox', { name: '圈數', exact: true }).fill('2.5');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 繪製外凸瓶蓋/蝸桿三角牙型 (X∈[9.6, 11.4], Y∈[0.8, 2.2]，避開底部端面)
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await zoomViewportByWheel(page, 600);
    await waitForCameraStable(page);
    await zoomViewportByWheel(page, 600);
    await waitForCameraStable(page);
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 11.4, 1.5);
    await clickSketch2D(page, 9.6, 2.2);
    await clickSketch2D(page, 9.6, 0.8);
    await clickSketch2D(page, 11.4, 1.5);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '掃掠填料', exact: true }).click();
    const profileSelect = leftDock.getByLabel('輪廓截面草圖');
    const lastSketchVal = await profileSelect.locator('option').last().getAttribute('value');
    await profileSelect.selectOption(lastSketchVal!);
    await leftDock.getByTestId('sweep-path-mode-HELIX').click();
    const helixSelect = leftDock.getByLabel('掃掠螺旋曲線');
    const firstHelixVal = await helixSelect.locator('option').nth(1).getAttribute('value');
    await helixSelect.selectOption(firstHelixVal!);

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    const addHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3h-test2b-helix-thread-add.png', SCREENSHOT_DIR);
    expect(addHealth.featureErrors).toEqual({});
    expect(addHealth.volume).toBeGreaterThan(cylHealth.volume + 50);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3h-helix-add',
      addHealth.boundingBox!,
      'gate3h-test2b-helix-thread-add-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 3：自由曲面建立 (Filling + GeomFill Coons)、延伸與加厚成實體', async ({ page }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立 20×20×10 輔助方塊提供 3D 邊界邊線
    await createBoxViaUI(page, 2, 2, 22, 22, 10);
    const box3 = (await getSolidHealthSnapshot(page)).boundingBox!;
    const cx3 = (box3.min.x + box3.max.x) / 2;
    const cy3 = (box3.min.y + box3.max.y) / 2;
    await hideDatumPlanesUI(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();

    // 2. 建立 SURFACE_FILL (選取頂面 4 邊 + 中心隆起點)
    await header.getByRole('button', { name: '填充曲面', exact: true }).click();
    await orbitViewportUI(page, -100, -60);
    await zoomToFitUI(page);
    const topEdges3: Array<[number, number, number]> = [
      [cx3, box3.min.y, box3.max.z],
      [box3.max.x, cy3, box3.max.z],
      [cx3, box3.max.y, box3.max.z],
      [box3.min.x, cy3, box3.max.z],
    ];
    for (const [ex, ey, ez] of topEdges3) {
      await clickWorld3D(page, ex, ey, ez);
      await leftDock.getByRole('button', { name: '加入已選邊線' }).click();
    }
    await expect(leftDock).toContainText('修補邊界 (4)');

    await leftDock.locator('input[placeholder="X"]').fill(String(cx3));
    await leftDock.locator('input[placeholder="Y"]').fill(String(cy3));
    await leftDock.locator('input[placeholder="Z"]').fill(String(box3.max.z + 4));
    await leftDock.getByRole('button', { name: /加入通過點/ }).click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 3. 建立 SURFACE_GEOMFILL (Coons 網格曲面，選取對邊 2 條邊線)
    await header.getByRole('button', { name: '網格曲面', exact: true }).click();
    for (const [ex, ey, ez] of [
      [cx3, box3.min.y, box3.max.z],
      [cx3, box3.max.y, box3.max.z],
    ] as const) {
      await clickWorld3D(page, ex, ey, ez);
      await leftDock.getByRole('button', { name: '加入已選邊線' }).click();
    }
    await expect(leftDock).toContainText('邊界曲線 (2 / 4)');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 驗證兩個獨立曲面本體正確顯示且未覆蓋實體 tipFeatureId
    const afterSurfaces = await page.evaluate(() => {
      const state = window.__test_bridge__!.useCadStore.getState();
      const body = state.document!.bodies[0];
      const tipFeat = body.features.find((f) => f.id === body.tipFeatureId);
      const surfPayloads = state.meshPayloads.filter((p) => p.bodyKind === 'SURFACE');
      return {
        featureErrors: state.featureErrors,
        tipType: tipFeat?.type ?? null,
        surfCount: surfPayloads.length,
      };
    });
    expect(afterSurfaces.featureErrors).toEqual({});
    expect(afterSurfaces.tipType).toBe('PAD');
    expect(afterSurfaces.surfCount).toBe(2);

    // 4. 對「填充曲面1」執行 SURFACE_EXTEND (延伸 3 mm)
    await header.getByRole('button', { name: '延伸曲面', exact: true }).click();
    const extendTargetSelect = leftDock.locator('select').first();
    const fillOptVal = await extendTargetSelect
      .locator('option', { hasText: '填充曲面1' })
      .getAttribute('value');
    await extendTargetSelect.selectOption(fillOptVal!);
    await leftDock.locator('input[type="text"]').first().fill('3');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const afterExtend = await page.evaluate(() => {
      const state = window.__test_bridge__!.useCadStore.getState();
      return {
        featureErrors: state.featureErrors,
        surfCount: state.meshPayloads.filter((p) => p.bodyKind === 'SURFACE').length,
      };
    });
    expect(afterExtend.featureErrors).toEqual({});
    // 填充曲面1 已被延伸曲面1 消耗隱藏，故仍為 2 (延伸曲面1 + 網格曲面1)
    expect(afterExtend.surfCount).toBe(2);

    // 5. 抑制輔助方塊與網格曲面1後，對「延伸曲面1」執行 SURFACE_THICKEN (加厚 2 mm 成獨立單體實心)
    for (const featName of ['伸長填料1', '網格曲面1']) {
      const row = leftDock.locator('[data-feature-id]').filter({ hasText: featName }).first();
      await row.hover();
      await row.locator('button[title*="抑制"]').first().click();
      await waitForCadAndSolverIdle(page, 30000);
    }

    await header.getByRole('button', { name: '加厚', exact: true }).click();
    const thickenTargetSelect = leftDock.locator('select').first();
    const extendOptVal = await thickenTargetSelect
      .locator('option', { hasText: '延伸曲面1' })
      .getAttribute('value');
    await thickenTargetSelect.selectOption(extendOptVal!);
    await leftDock.locator('input[type="text"]').first().fill('2');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const afterThicken = await getSolidHealthSnapshot(page);
    const remainingSurfs = await page.evaluate(
      () => window.__test_bridge__!.useCadStore.getState().meshPayloads.filter((p) => p.bodyKind === 'SURFACE').length
    );
    await saveStepScreenshot(page, 'gate3h-test3-surface-thicken.png', SCREENSHOT_DIR);
    expect(afterThicken.featureErrors).toEqual({});
    expect(afterThicken.volume).toBeGreaterThan(800);
    // 原自由曲面已被加厚消耗隱藏，且無殘留可見曲面
    expect(remainingSurfs).toBe(0);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3h-surface-thicken',
      afterThicken.boundingBox!,
      'gate3h-test3-surface-thicken-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(stepReport.bsplineSurfaces).toBeGreaterThanOrEqual(1);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 4a：多片圍合曲面縫合轉實體 (SURFACE_SEW tryFormSolid)', async ({ page }) => {
    test.setTimeout(180_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 繪製 20×20 閉合矩形草圖，直接以「拉伸曲面」建立 4 面圍合側壁 (Z∈[0, 10])
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, 2, 2);
    await clickSketch2D(page, 22, 22);
    await page.keyboard.press('Escape');
    await placeSmartDimensionUI(page, [{ x: 12, y: 2 }], { x: 12, y: -3 }, '20');
    await placeSmartDimensionUI(page, [{ x: 22, y: 12 }], { x: 27, y: 12 }, '20');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '拉伸曲面', exact: true }).click();
    await leftDock.locator('input[type="text"]').first().fill('10');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const extBox = await page.evaluate(() => {
      const p = window.__test_bridge__!.useCadStore.getState().meshPayloads.find(
        (m) => m.bodyKind === 'SURFACE'
      );
      if (!p) return null;
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < p.facePositions.length; i += 3) {
        const x = p.facePositions[i], y = p.facePositions[i + 1], z = p.facePositions[i + 2];
        if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
        if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
      }
      return { minX, minY, minZ, maxX, maxY, maxZ };
    });
    expect(extBox).not.toBeNull();
    const cx = (extBox!.minX + extBox!.maxX) / 2;
    const cy = (extBox!.minY + extBox!.maxY) / 2;

    await hideDatumPlanesUI(page);
    await orbitViewportUI(page, -90, -50);
    await zoomToFitUI(page);

    // 2. 以「填充曲面」封閉前蓋 (Z = maxZ)
    await header.getByRole('button', { name: '填充曲面', exact: true }).click();
    for (const [ex, ey, ez] of [
      [cx, extBox!.minY, extBox!.maxZ],
      [extBox!.maxX, cy, extBox!.maxZ],
      [cx, extBox!.maxY, extBox!.maxZ],
      [extBox!.minX, cy, extBox!.maxZ],
    ] as const) {
      await clickWorld3D(page, ex, ey, ez);
      await leftDock.getByRole('button', { name: '加入已選邊線' }).click();
    }
    await expect(leftDock).toContainText('修補邊界 (4)');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 3. 轉至背面以「填充曲面」封閉後蓋 (Z = minZ)
    await page.keyboard.press('Control+2');
    await waitForCameraStable(page);
    await header.getByRole('button', { name: '填充曲面', exact: true }).click();
    for (const [ex, ey, ez] of [
      [cx, extBox!.minY, extBox!.minZ],
      [extBox!.maxX, cy, extBox!.minZ],
      [cx, extBox!.maxY, extBox!.minZ],
      [extBox!.minX, cy, extBox!.minZ],
    ] as const) {
      await clickWorld3D(page, ex, ey, ez);
      await leftDock.getByRole('button', { name: '加入已選邊線' }).click();
    }
    await expect(leftDock).toContainText('修補邊界 (4)');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 4. 縫合 3 片圍合曲面 (拉伸側壁 + 前蓋 + 後蓋) 並勾選「嘗試形成封閉實體」
    await header.getByRole('button', { name: '縫合曲面', exact: true }).click();
    const checkboxes = leftDock.locator('input[type="checkbox"]');
    for (let i = 0; i < 3; i++) {
      await checkboxes.nth(i).check();
    }
    await leftDock.getByLabel('嘗試形成封閉實體 (Try to form solid)').check();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const sewHealth = await getSolidHealthSnapshot(page);
    const sewTipType = await page.evaluate(() => {
      const state = window.__test_bridge__!.useCadStore.getState();
      const body = state.document!.bodies[0];
      return body.features.find((f) => f.id === body.tipFeatureId)?.type ?? null;
    });
    await saveStepScreenshot(page, 'gate3h-test4a-surface-sew-solid.png', SCREENSHOT_DIR);
    expect(sewHealth.featureErrors).toEqual({});
    expect(sewTipType).toBe('SURFACE_SEW');
    expect(sewHealth.volume).toBeGreaterThan(3900);
    expect(sewHealth.volume).toBeLessThan(4100);
    expect(errorMonitor.pageErrors).toEqual([]);
  });

  test('測項 4b：替換面 (REPLACE_FACE) 與曲面切除實體含反轉側 (CUT_WITH_SURFACE) + STEP 閉環', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 建立 20×20×10 方塊
    await createBoxViaUI(page, 2, 2, 22, 22, 10);
    const bb4b = (await getSolidHealthSnapshot(page)).boundingBox!;
    const cx4b = (bb4b.min.x + bb4b.max.x) / 2;
    const cy4b = (bb4b.min.y + bb4b.max.y) / 2;
    await hideDatumPlanesUI(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();

    // 2. 建立頂部隆起填充曲面
    await orbitViewportUI(page, -100, -60);
    await zoomToFitUI(page);
    await header.getByRole('button', { name: '填充曲面', exact: true }).click();
    for (const [ex, ey, ez] of [
      [cx4b, bb4b.min.y, bb4b.max.z],
      [bb4b.max.x, cy4b, bb4b.max.z],
      [cx4b, bb4b.max.y, bb4b.max.z],
      [bb4b.min.x, cy4b, bb4b.max.z],
    ] as const) {
      await clickWorld3D(page, ex, ey, ez);
      await leftDock.getByRole('button', { name: '加入已選邊線' }).click();
    }
    await expect(leftDock).toContainText('修補邊界 (4)');
    await leftDock.locator('input[placeholder="X"]').fill(String(cx4b));
    await leftDock.locator('input[placeholder="Y"]').fill(String(cy4b));
    await leftDock.locator('input[placeholder="Z"]').fill(String(bb4b.max.z + 4));
    await leftDock.getByRole('button', { name: /加入通過點/ }).click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 2.5 先將填充曲面延伸 3 mm 以確保完整橫跨目標面邊界
    await header.getByRole('button', { name: '延伸曲面', exact: true }).click();
    const extSelect4b = leftDock.locator('select').first();
    const fillOpt4b = await extSelect4b.locator('option', { hasText: '填充曲面1' }).getAttribute('value');
    await extSelect4b.selectOption(fillOpt4b!);
    await leftDock.locator('input[type="text"]').first().fill('3');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 3. 先暫時隱藏「延伸曲面1」以便精準點選方塊頂面，開啟替換面後再套用
    const extRow4b = leftDock
      .getByText('延伸曲面1', { exact: true })
      .first()
      .locator('xpath=ancestor::div[@data-feature-id][1]');
    await extRow4b.hover();
    await extRow4b.locator('button[title*="顯示"], button[title*="隱藏"]').first().click();
    await waitForCadAndSolverIdle(page, 30000);

    await header.getByRole('button', { name: '替換面', exact: true }).click();
    await clickWorld3D(page, cx4b, cy4b, bb4b.max.z);
    await leftDock.getByRole('button', { name: '加入已選面' }).click();
    const repSelect = leftDock.locator('select').first();
    const extVal4b = await repSelect.locator('option', { hasText: '延伸曲面1' }).getAttribute('value');
    await repSelect.selectOption(extVal4b!);
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const replaceHealth = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3h-test4b-replace-face.png', SCREENSHOT_DIR);
    expect(replaceHealth.featureErrors).toEqual({});
    expect(replaceHealth.volume).toBeGreaterThan(4200);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3h-hybrid-replace-face',
      replaceHealth.boundingBox!,
      'gate3h-test4b-replace-face-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(stepReport.bsplineSurfaces).toBeGreaterThanOrEqual(1);

    // 4. 新建 20×20×10 方塊並建立偏移 5mm 切割曲面 (Z=5) 執行 CUT_WITH_SURFACE 含反轉保留側驗證
    await header.getByTestId('btn-new-document').click();
    await waitForCadAndSolverIdle(page);
    await createBoxViaUI(page, 2, 2, 22, 22, 10);
    const boxCutHealth = await getSolidHealthSnapshot(page);
    expect(boxCutHealth.featureErrors).toEqual({});

    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '偏移/複製', exact: true }).click();
    await clickWorld3D(page, 10, 10, 10);
    await expect(leftDock).toContainText('目標表面 (1)');
    await leftDock.locator('input[type="text"]').first().fill('5');
    await leftDock.locator('button[title="反轉法向偏移方向"]').click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    await header.getByRole('button', { name: '曲面切除', exact: true }).click();
    const cutSelect = leftDock.locator('select').first();
    const offsetOptVal = await cutSelect
      .locator('option', { hasText: /偏移曲面1/ })
      .getAttribute('value');
    await cutSelect.selectOption(offsetOptVal!);
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const cut1Health = await getSolidHealthSnapshot(page);
    expect(cut1Health.featureErrors).toEqual({});
    expect(cut1Health.volume).toBeGreaterThan(1800);
    expect(cut1Health.volume).toBeLessThan(2200);

    // 5. 雙擊「曲面切除1」切換「反轉方向」驗證另一側實體
    await leftDock.getByText('曲面切除1', { exact: true }).dblclick();
    await leftDock.getByRole('button', { name: '反轉方向' }).click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const cut2Health = await getSolidHealthSnapshot(page);
    await saveStepScreenshot(page, 'gate3h-test4b-cut-with-surface.png', SCREENSHOT_DIR);
    expect(cut2Health.featureErrors).toEqual({});
    expect(cut2Health.volume).toBeGreaterThan(1800);
    expect(cut2Health.volume).toBeLessThan(2200);
    expect(Math.abs(cut1Health.volume + cut2Health.volume - boxCutHealth.volume)).toBeLessThan(50);
    expect(errorMonitor.pageErrors).toEqual([]);
  });
});
