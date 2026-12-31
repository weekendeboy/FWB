/**
 * Task 3.69 全 UI E2E 驗收：
 * 1. POCKET 到曲面平移處 (OFFSET_FROM_SURFACE, NORMAL)：直接於 3D 視埠點選圓柱曲面進行單步驟 2mm 內縮凹雕
 * 2. PAD 到曲面平移處 (OFFSET_FROM_SURFACE, TRANSLATE)：下拉選取自訂基準面並平移 +5mm 長料至 Y=50mm
 * 3. STEP 匯出與重讀閉環驗證 (Gate 1 + Gate 2) + errorMonitor.assertClean()
 * File: FreeWebCad/e2e/extrude-up-to-surface-offset.spec.ts
 */

import { test, expect, type Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  clickWorld3D,
  moveSketch2D,
  zoomViewportByWheel,
  enterSketchOnDatumPlaneUI,
  selectSketchRibbonToolUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  exportStepViaUI,
  inspectStepFileContent,
  createNewDocumentUI,
} from './helpers/fullUiCadHelper';

async function openAppAndWaitReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();
  await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController));
  await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });
  await waitForCadAndSolverIdle(page, 30000);
}

async function setDatumVisibilityUI(page: Page, visible: boolean): Promise<void> {
  const toggleBtn = page.locator('button[title*="隱藏/顯示項目"]').first();
  await toggleBtn.click();
  const planeBtn = page.getByRole('button', { name: '基準面 (Datum Planes)', exact: true });
  await expect(planeBtn).toBeVisible();
  const isChecked = await planeBtn.locator('svg').isVisible();
  if (isChecked !== visible) {
    await planeBtn.click();
  }
  await toggleBtn.click();
  await page.waitForTimeout(60);
}

async function createDatumPlaneOffsetUI(
  page: Page,
  basePlaneId: 'plane-front' | 'plane-top' | 'plane-right',
  offsetMm: number
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText(/基準面/);
  await leftDock.getByLabel('第一參考平面').selectOption(basePlaneId);
  await leftDock.getByTestId('datum-offset-input').fill(String(offsetMm));
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function enterCustomPlaneSketchUI(page: Page, planeName: string): Promise<void> {
  const leftDock = page.locator('aside').first();
  const header = page.locator('header');
  const treeTab = leftDock.getByRole('button', { name: '特徵樹', exact: true });
  if (await treeTab.isVisible()) await treeTab.click();
  await leftDock.getByText(planeName, { exact: true }).click();
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();
  await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
  await waitForCameraStable(page, 60);
}

test.describe('Task 3.69: Extrude (PAD / POCKET) Up To Surface & Offset From Surface Full UI', () => {
  test('全 UI 完成 POCKET 視埠選面等距凹雕 + PAD 基準面平移長料並通過 STEP 雙重驗收', async ({
    page,
  }) => {
    test.setTimeout(240000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitReady(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 建立圓柱主體 (上基準面 R=30, 伸長填料 40mm -> Y=0..40)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await selectSketchRibbonToolUI(page, '圓形');
    await clickSketch2D(page, 0, 0);
    await moveSketch2D(page, 30, 0, 4);
    await clickSketch2D(page, 30, 0);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('40');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const baseSnap = await getSolidHealthSnapshot(page);
    expect(baseSnap.featureErrors).toEqual({});
    const cylBaseVolume = baseSnap.volume;
    const expectedCylVol = Math.PI * 30 * 30 * 40;
    expect(Math.abs(cylBaseVolume - expectedCylVol) / expectedCylVol).toBeLessThan(0.01);

    // 2. 建立前基準面 +40mm 基準面 (基準面4) 並在其上畫矩形凹雕草圖
    await createDatumPlaneOffsetUI(page, 'plane-front', 40);
    await enterCustomPlaneSketchUI(page, '基準面4');
    await zoomViewportByWheel(page, -180);
    await waitForCameraStable(page, 50);
    await selectSketchRibbonToolUI(page, '中心矩形', '選擇矩形類型');
    await clickSketch2D(page, 0, 20);
    await moveSketch2D(page, 8, 30, 4);
    await clickSketch2D(page, 8, 30);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    // 3. POCKET 到曲面平移處 (選取圓柱曲面、法向內縮 2mm、反轉方向往 -Z 進刀)
    await setDatumVisibilityUI(page, false);
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await expect(leftDock).toContainText(/伸長除料/);

    await leftDock.getByTestId('pocket-end-condition-select').selectOption('OFFSET_FROM_SURFACE');
    await leftDock.locator('button[title="反轉方向"]').click();
    await clickWorld3D(page, 0, 20, 30);
    await expect(leftDock.getByTestId('extrude-selected-face-badge')).toBeVisible();

    await leftDock.getByTestId('extrude-surface-offset-input').fill('2');
    await leftDock.getByTestId('extrude-reverse-offset-btn').click();
    await page.waitForTimeout(220); // 觸發 150ms 防抖預覽
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const pocketSnap = await getSolidHealthSnapshot(page);
    expect(pocketSnap.featureErrors).toEqual({});
    expect(pocketSnap.volume).toBeLessThan(cylBaseVolume - 400);
    expect(pocketSnap.volume).toBeGreaterThan(cylBaseVolume - 4000);

    // 4. 建立上基準面 +45mm 基準面 (基準面5)，並以 PAD「到曲面平移處 (TRANSLATE +5mm)」長料至 Y=50mm
    await setDatumVisibilityUI(page, true);
    await createDatumPlaneOffsetUI(page, 'plane-top', 45);
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await selectSketchRibbonToolUI(page, '中心矩形', '選擇矩形類型');
    await clickSketch2D(page, 0, 0);
    await moveSketch2D(page, 6, 6, 4);
    await clickSketch2D(page, 6, 6);
    await page.keyboard.press('Escape');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await expect(leftDock).toContainText(/伸長填料/);

    await leftDock.getByTestId('pad-end-condition-select').selectOption('OFFSET_FROM_SURFACE');
    const targetSel = leftDock.getByTestId('extrude-target-surface-select');
    const dp5Opt = await targetSel.locator('option', { hasText: '基準面5' }).getAttribute('value');
    expect(dp5Opt).toBeTruthy();
    await targetSel.selectOption(dp5Opt!);
    await leftDock.getByTestId('extrude-surface-offset-input').fill('5');
    await leftDock.getByRole('button', { name: '沿伸長方向平移' }).click();
    await page.waitForTimeout(220);
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const finalSnap = await getSolidHealthSnapshot(page);
    expect(finalSnap.featureErrors).toEqual({});
    expect(finalSnap.boundingBox).not.toBeNull();
    expect(finalSnap.boundingBox!.max.y).toBeCloseTo(50, 0.5);
    expect(finalSnap.volume).toBeGreaterThan(pocketSnap.volume + 1000);

    // 5. STEP Gate 1 + Gate 2 雙重幾何驗收
    const exported = await exportStepViaUI(page, 'task369-pad-pocket-surface');
    const report = inspectStepFileContent(exported.content);
    expect(report.solids).toBe(1);

    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 30000);
    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const reOpenDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(reOpenDialog).toBeVisible();
    await reOpenDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await reOpenDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(reOpenDialog).toBeHidden({ timeout: 30000 });
    await waitForCadAndSolverIdle(page, 45000);

    const reimported = await getSolidHealthSnapshot(page);
    expect(Math.abs(reimported.volume - finalSnap.volume) / finalSnap.volume).toBeLessThan(0.01);
    expect(reimported.boundingBox!.spanY).toBeCloseTo(50, 0.5);

    await errorMonitor.assertClean();
  });
});
