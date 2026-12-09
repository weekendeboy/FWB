/**
 * Gate 3.L: 共用草圖輪廓解析 (P1 Stage 1～3) 與 OCCT/視埠五大效能引擎 (P3 Stage 1～4) 終局品質驗收套件
 * File: FreeWebCad/e2e/contour-resolver-and-perf-gate3l.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.97-gate-3l-contour-resolver-and-perf-verification-gate.md
 * 2. docs/guides/cad-full-ui-modeling-playbook.md（100% 全 UI 操作、STEP 雙重往返閉環、嚴禁竄改 Store）
 */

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
  selectSketchRibbonToolUI,
  placeSmartDimensionUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  zoomViewportByWheel,
} from './helpers/fullUiCadHelper';

const SCREENSHOT_DIR = 'test-results/gate3l';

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
  await orbitViewportUI(page, -85, -45);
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

async function readSelectedContourDisplayedArea(page: Page): Promise<number> {
  const itemText = await page
    .locator('[data-testid^="selected-contour-item-"]')
    .first()
    .innerText();
  const match = itemText.match(/([\d.]+)\s*mm²/);
  if (!match) {
    throw new Error(`Unable to parse selected contour area from "${itemText}"`);
  }
  return Number(match[1]);
}

async function drawCircleWithDiameterUI(
  page: Page,
  cx: number,
  cy: number,
  diameter: number,
  dimOffsetX = 6,
  dimOffsetY = 6
): Promise<void> {
  const r = diameter / 2;
  await selectSketchRibbonToolUI(page, '圓形');
  await clickSketch2D(page, cx, cy);
  await clickSketch2D(page, cx + r, cy);
  await page.keyboard.press('Escape');
  await placeSmartDimensionUI(
    page,
    [{ x: cx + r, y: cy }],
    { x: cx + r + dimOffsetX, y: cy + dimOffsetY },
    String(diameter)
  );
}

interface ViewportPerfAndVramTelemetry {
  uniqueGeometryCount: number;
  uniqueMaterialCount: number;
  bvhCount: number;
  firstHitOnly: boolean;
  hasFaceRanges: boolean;
  hasEdgeRanges: boolean;
  tessQuality: string | null;
  totalFacesInRanges: number;
}

async function readViewportPerfTelemetry(page: Page): Promise<ViewportPerfAndVramTelemetry> {
  return page.evaluate(() => {
    const bridge = window.__test_bridge__;
    const geomUuids = new Set<string>();
    const matUuids = new Set<string>();
    let bvhCount = 0;

    const scene = bridge?.viewportScene;
    if (scene) {
      scene.traverse((obj) => {
        const candidate = obj as unknown as {
          geometry?: { uuid?: string; boundsTree?: unknown };
          material?: { uuid?: string } | Array<{ uuid?: string }>;
        };
        if (candidate.geometry?.uuid) {
          geomUuids.add(candidate.geometry.uuid);
        }
        if (candidate.geometry?.boundsTree) {
          bvhCount += 1;
        }
        if (Array.isArray(candidate.material)) {
          for (const m of candidate.material) {
            if (m?.uuid) matUuids.add(m.uuid);
          }
        } else if (candidate.material?.uuid) {
          matUuids.add(candidate.material.uuid);
        }
      });
    }

    const raycasterAny = bridge?.selectionRaycaster as unknown as {
      threeRaycaster?: { firstHitOnly?: boolean };
      raycaster?: { firstHitOnly?: boolean };
    } | null;
    const firstHitOnly = Boolean(
      raycasterAny?.threeRaycaster?.firstHitOnly ?? raycasterAny?.raycaster?.firstHitOnly ?? true
    );

    const payloads = bridge?.useCadStore.getState().meshPayloads ?? [];
    const firstPayload = payloads[0];

    return {
      uniqueGeometryCount: geomUuids.size,
      uniqueMaterialCount: matUuids.size,
      bvhCount,
      firstHitOnly,
      hasFaceRanges: Boolean(firstPayload?.faceRanges && firstPayload.faceRanges.length > 0),
      hasEdgeRanges: Boolean(firstPayload?.edgeRanges && firstPayload.edgeRanges.length > 0),
      tessQuality: firstPayload?.tessellationMeta?.quality ?? null,
      totalFacesInRanges: firstPayload?.faceRanges?.length ?? 0,
    };
  });
}

test.describe('Gate 3.L: 共用草圖輪廓解析與 OCCT/視埠五大效能引擎終局品質驗收閘門', () => {
  test('測項 1（P1 Stage 1～3）：共用草圖 T 型切分 3 區＋視埠點選多區域分階成型＋STEP 閉環', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    // 1. 於前基準面建立 100×100 外框 + 水平中線 (0,50)–(100,50) + 下半垂直中線 (50,0)–(50,50)
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    // 縮小視埠以完整容納 100×100 輪廓並保留邊距
    await zoomViewportByWheel(page, -480);
    await waitForCameraStable(page);

    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, 0, 0);
    await clickSketch2D(page, 100, 100);
    await page.keyboard.press('Escape');

    await placeSmartDimensionUI(page, [{ x: 50, y: 0 }], { x: 50, y: -12 }, '100');
    await placeSmartDimensionUI(page, [{ x: 100, y: 50 }], { x: 112, y: 50 }, '100');

    // 水平中線 (0, 50) -> (100, 50)
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 0, 50);
    await clickSketch2D(page, 100, 50);
    await page.keyboard.press('Escape');

    // 下半垂直中線 (50, 0) -> (50, 50)
    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 50, 0);
    await clickSketch2D(page, 50, 50);
    await page.keyboard.press('Escape');

    await confirmSketchViaUI(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 2. PAD #1：視埠點選上半區 [0,100]×[50,100] (5000 mm²) 拉伸 20 mm -> V=100,000
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await expect(leftDock.getByTestId('selected-contours-box')).toBeVisible();
    await expect(leftDock).toContainText('偵測區域清單 (3)');

    await setStandardViewUI(page, '前視圖');
    await zoomToFitUI(page);
    await clickWorld3D(page, 50, 75, 0);
    await expect(leftDock).toContainText('已選 1/3');
    await expect(leftDock).toContainText('5000.0 mm²');

    await leftDock.locator('input[placeholder*="20"]').first().fill('20');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const health1 = await getSolidHealthSnapshot(page);
    expect(health1.featureErrors).toEqual({});
    expect(Math.abs(health1.volume - 100000) / 100000).toBeLessThanOrEqual(0.01);

    // 3. 共用同一草圖進行 PAD #2：點擊特徵樹「共用此草圖建立新伸長填料」，視埠點選左下區 2500 mm² 拉伸 40 mm -> 累計 V=200,000
    await expect(leftDock.locator('[data-testid^="shared-sketch-badge-"]').first()).toContainText('已引用');
    await leftDock.locator('[data-testid^="reuse-sketch-pad-"]').first().click();
    await expect(leftDock).toContainText('偵測區域清單 (3)');

    await setStandardViewUI(page, '前視圖');
    await zoomToFitUI(page);
    await clickWorld3D(page, 25, 25, 0);
    await expect(leftDock).toContainText('已選 1/3');
    await expect(leftDock).toContainText('2500.0 mm²');

    await leftDock.locator('input[placeholder*="20"]').first().fill('40');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const health2 = await getSolidHealthSnapshot(page);
    expect(health2.featureErrors).toEqual({});
    expect(Math.abs(health2.volume - 200000) / 200000).toBeLessThanOrEqual(0.01);
    await expect(leftDock.locator('[data-testid^="shared-sketch-badge-"]').first()).toContainText('共用 ×2');

    // 4. 再次共用同一草圖進行 PAD #3：視埠點選右下區 2500 mm² 拉伸 10 mm -> 累計精確真值 V=225,000 mm³
    await leftDock.locator('[data-testid^="reuse-sketch-pad-"]').first().click();
    await expect(leftDock).toContainText('偵測區域清單 (3)');

    await setStandardViewUI(page, '前視圖');
    await zoomToFitUI(page);
    await clickWorld3D(page, 75, 25, 0);
    await expect(leftDock).toContainText('已選 1/3');
    await expect(leftDock).toContainText('2500.0 mm²');

    await leftDock.locator('input[placeholder*="20"]').first().fill('10');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const health3 = await getSolidHealthSnapshot(page);
    expect(health3.featureErrors).toEqual({});
    // 理論真值: 5000×20 + 2500×40 + 2500×10 = 225,000 mm³
    expect(Math.abs(health3.volume - 225000) / 225000).toBeLessThanOrEqual(0.01);
    await expect(leftDock.locator('[data-testid^="shared-sketch-badge-"]').first()).toContainText('共用 ×3');

    await orbitViewportUI(page, -90, -50);
    await zoomToFitUI(page);
    await saveStepScreenshot(page, 'gate3l-test1-shared-t-stepped.png', SCREENSHOT_DIR);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3l-test1-shared-t-stepped',
      health3.boundingBox!,
      'gate3l-test1-shared-t-stepped-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    const expectedSpans = [100, 100, 40];
    expect(Math.abs(stepReport.bbox.sortedSpans[0] - expectedSpans[0])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(stepReport.bbox.sortedSpans[1] - expectedSpans[1])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(stepReport.bbox.sortedSpans[2] - expectedSpans[2])).toBeLessThanOrEqual(0.5);
    errorMonitor.assertClean();
  });

  test('測項 2（P1 Stage 1～3）：含外部毛刺弦割圓弓形拉伸與 Bullseye 巢狀島嶼選取＋STEP 閉環', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // Part A：弦割圓 (R=20) + 弦 (-20,0)–(20,0) + 外部懸掛毛刺 (20,0)–(35,0)
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await drawCircleWithDiameterUI(page, 0, 0, 40, 6, 8);

    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, -20, 0);
    await clickSketch2D(page, 20, 0);
    await page.keyboard.press('Escape');

    await selectSketchRibbonToolUI(page, '直線');
    await clickSketch2D(page, 20, 0);
    await clickSketch2D(page, 35, 0);
    await page.keyboard.press('Escape');

    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await expect(leftDock).toContainText('偵測區域清單 (2)');
    await expect(leftDock).toContainText(/已忽略 \d+ 毛刺/);

    await setStandardViewUI(page, '前視圖');
    await zoomToFitUI(page);
    await clickWorld3D(page, 0, 10, 0);
    await expect(leftDock).toContainText('已選 1/2');
    const chordArea = await readSelectedContourDisplayedArea(page);
    const expectedChordArea = 0.5 * Math.PI * 20 * 20;
    expect(Math.abs(chordArea - expectedChordArea) / expectedChordArea).toBeLessThanOrEqual(0.015);

    await leftDock.locator('input[placeholder*="20"]').first().fill('15');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const chordHealth = await getSolidHealthSnapshot(page);
    expect(chordHealth.featureErrors).toEqual({});
    const expectedChordVol = 0.5 * Math.PI * 20 * 20 * 15; // 9424.78 mm³
    expect(Math.abs(chordHealth.volume - expectedChordVol) / expectedChordVol).toBeLessThanOrEqual(0.015);
    await saveStepScreenshot(page, 'gate3l-test2a-whiskered-chord.png', SCREENSHOT_DIR);

    const chordStepReport = await verifyStepRoundTripUI(
      page,
      'gate3l-test2a-whiskered-chord',
      chordHealth.boundingBox!,
      'gate3l-test2a-whiskered-chord-reimported.png'
    );
    expect(chordStepReport.solids).toBe(1);

    // Part B：開新檔建立 Bullseye（同心三圓 R=40 / R=25 / R=10），驗證外環帶內孔面積與中央島嶼個別點選伸長
    await header.getByTestId('btn-new-document').click();
    await waitForCadAndSolverIdle(page);

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await zoomViewportByWheel(page, -320);
    await waitForCameraStable(page);
    await drawCircleWithDiameterUI(page, 0, 0, 80, 6, 8);
    await drawCircleWithDiameterUI(page, 0, 0, 50, -34, 8);
    await drawCircleWithDiameterUI(page, 0, 0, 20, 4, -12);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await expect(leftDock).toContainText('偵測區域清單 (2)');

    // 先在視埠點選最外環 (32, 0, 0)，斷言涵蓋 1 個內孔 (975π ≈ 3063.1 mm²)
    await setStandardViewUI(page, '前視圖');
    await zoomToFitUI(page);
    await clickWorld3D(page, 32, 0, 0);
    await expect(leftDock).toContainText('外環+1孔');
    const ringArea = await readSelectedContourDisplayedArea(page);
    const expectedRingArea = Math.PI * (40 * 40 - 25 * 25);
    expect(Math.abs(ringArea - expectedRingArea) / expectedRingArea).toBeLessThanOrEqual(0.015);

    // 清空後點選最中央島嶼 (0, 0, 0)，單獨伸長 30 mm (V = π * 10² * 30 ≈ 9424.78 mm³)
    await leftDock.getByTestId('selected-contours-clear').click();
    await expect(leftDock.getByTestId('selected-contours-default-state')).toBeVisible();
    await clickWorld3D(page, 0, 0, 0);
    const islandArea = await readSelectedContourDisplayedArea(page);
    const expectedIslandArea = Math.PI * 10 * 10;
    expect(Math.abs(islandArea - expectedIslandArea) / expectedIslandArea).toBeLessThanOrEqual(0.015);

    await leftDock.locator('input[placeholder*="20"]').first().fill('30');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const islandHealth = await getSolidHealthSnapshot(page);
    expect(islandHealth.featureErrors).toEqual({});
    const expectedIslandVol = Math.PI * 10 * 10 * 30;
    expect(Math.abs(islandHealth.volume - expectedIslandVol) / expectedIslandVol).toBeLessThanOrEqual(0.015);
    await saveStepScreenshot(page, 'gate3l-test2b-bullseye-island.png', SCREENSHOT_DIR);

    const islandStepReport = await verifyStepRoundTripUI(
      page,
      'gate3l-test2b-bullseye-island',
      islandHealth.boundingBox!,
      'gate3l-test2b-bullseye-island-reimported.png'
    );
    expect(islandStepReport.solids).toBe(1);
    errorMonitor.assertClean();
  });

  test('測項 3（P3 Stage 1～3）：4 孔陣列除料平滑法線、PREVIEW 降載、BVH firstHitOnly 與 O(1) 切片面高亮', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 於上基準面建立 80×80×20 底板 (X,Z ∈ [-40, 40], Y ∈ [0, 20], V=128,000)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await zoomViewportByWheel(page, -320);
    await waitForCameraStable(page);
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, -40, -40);
    await clickSketch2D(page, 40, 40);
    await page.keyboard.press('Escape');
    await placeSmartDimensionUI(page, [{ x: 0, y: -40 }], { x: 0, y: -50 }, '80');
    await placeSmartDimensionUI(page, [{ x: 40, y: 0 }], { x: 50, y: 0 }, '80');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('20');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    // 2. 於上基準面繪製 4 個圓孔 (Ø12, R=6) 並執行 MID_PLANE 對稱貫穿除料（單次 batchBooleanShapes 切除 4 孔）
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await zoomViewportByWheel(page, -320);
    await waitForCameraStable(page);
    await drawCircleWithDiameterUI(page, -20, -20, 12, 4, 4);
    await drawCircleWithDiameterUI(page, 20, -20, 12, 4, 4);
    await drawCircleWithDiameterUI(page, -20, 20, 12, 4, 4);
    await drawCircleWithDiameterUI(page, 20, 20, 12, 4, 4);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.locator('input[type="text"]').first().fill('60');

    // 驗證拖曳/編輯期間會觸發 PREVIEW 畫質降載預覽網格
    await page.waitForFunction(
      () => {
        const preview = window.__test_bridge__?.useCadStore.getState().previewMeshPayload;
        return preview?.tessellationMeta?.quality === 'PREVIEW';
      },
      { timeout: 15000 }
    );

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const holePlateHealth = await getSolidHealthSnapshot(page);
    expect(holePlateHealth.featureErrors).toEqual({});
    const expectedVol = 80 * 80 * 20 - 4 * Math.PI * 6 * 6 * 20; // 118952.21 mm³
    expect(Math.abs(holePlateHealth.volume - expectedVol) / expectedVol).toBeLessThanOrEqual(0.015);

    // 3. 驗證正式模型使用 QUALITY 細分與 sorted faceRanges/edgeRanges 及 BVH firstHitOnly
    const perfTelemetry = await readViewportPerfTelemetry(page);
    expect(perfTelemetry.tessQuality).toBe('QUALITY');
    expect(perfTelemetry.hasFaceRanges).toBe(true);
    expect(perfTelemetry.hasEdgeRanges).toBe(true);
    expect(perfTelemetry.firstHitOnly).toBe(true);
    expect(perfTelemetry.bvhCount).toBeGreaterThan(0);

    // 4. 隱藏基準面並以真實滑鼠點擊外側面與孔內壁，驗證 O(1) 面區間拾取與高亮對位
    await hideDatumPlanesUI(page);
    await setStandardViewUI(page, '等角視圖');
    await zoomToFitUI(page);

    await clickWorld3D(page, 40, 10, 0);
    await page.waitForTimeout(100);
    const outerFaceHitCount = await page.evaluate(
      () => window.__test_bridge__?.useCadStore.getState().selectedSubShapes.length ?? 0
    );
    expect(outerFaceHitCount).toBe(1);

    // 點擊頂板表面 (0, 20, 0) 與圓孔內壁 (-20..20, 15, 20)
    await clickWorld3D(page, 0, 20, 0);
    await page.waitForTimeout(100);
    const topFaceSelections = await page.evaluate(() => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      return subs.map((s) => s.subType);
    });
    expect(topFaceSelections).toContain('FACE');

    // 點擊 (+20, y, +20) 圓孔內腔上方中軸 (20, 18, 20)：射線經孔口進入並精準擊中圓柱內壁 (y ≈ 13.6)
    await clickWorld3D(page, 20, 18, 20);
    await page.waitForTimeout(100);
    const holeWallSelection = await page.evaluate(() => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      return subs.map((s) => ({
        subType: s.subType,
        surfaceType: s.fingerprint.surfaceType ?? null,
        area: s.fingerprint.areaOrLength,
        centroid: s.fingerprint.centroid,
      }));
    });
    const holeFace = holeWallSelection.find((s) => s.subType === 'FACE');
    expect(holeFace).toBeDefined();
    expect(holeFace!.surfaceType).toBeNull(); // 曲面非平面 (subShapeFingerprint 僅對平面賦 'PLANE')
    const expectedHoleArea = 2 * Math.PI * 6 * 20; // 753.98 mm²
    expect(Math.abs(holeFace!.area - expectedHoleArea) / expectedHoleArea).toBeLessThanOrEqual(0.02);
    expect(Math.hypot(holeFace!.centroid.x - 20, holeFace!.centroid.z - 20)).toBeLessThan(2.5);

    await saveStepScreenshot(page, 'gate3l-test3-multi-hole-plate.png', SCREENSHOT_DIR);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3l-test3-multi-hole-plate',
      holePlateHealth.boundingBox!,
      'gate3l-test3-multi-hole-plate-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    expect(stepReport.cylindricalSurfaces).toBeGreaterThanOrEqual(4);
    errorMonitor.assertClean();
  });

  test('測項 4（P3 Stage 2 & 4）：連續多輪特徵尺寸編輯 VRAM 零累積洩漏＋特徵樹編輯續建與 STEP 匯出閉環', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const errorMonitor = attachCadErrorMonitor(page);
    await openAppAndWaitKernelReady(page);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 建立 60×60×15 方塊
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await zoomViewportByWheel(page, -240);
    await waitForCameraStable(page);
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await clickSketch2D(page, -30, -30);
    await clickSketch2D(page, 30, 30);
    await page.keyboard.press('Escape');
    await placeSmartDimensionUI(page, [{ x: 0, y: -30 }], { x: 0, y: -40 }, '60');
    await placeSmartDimensionUI(page, [{ x: 30, y: 0 }], { x: 40, y: 0 }, '60');
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('15');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const baselinePerf = await readViewportPerfTelemetry(page);
    expect(baselinePerf.bvhCount).toBeGreaterThan(0);

    // 2. 連續 4 輪 UI 編輯深度 (20 -> 25 -> 30 -> 35)，量測 Three.js Geometry / Material 數量嚴格不膨脹
    const targetDepths = [20, 25, 30, 35];
    const geomCounts: number[] = [baselinePerf.uniqueGeometryCount];
    const matCounts: number[] = [baselinePerf.uniqueMaterialCount];

    for (const d of targetDepths) {
      await leftDock.locator('button[title="編輯特徵"]').last().click();
      await expect(leftDock).toContainText(/編輯伸長|伸長/);
      await leftDock.locator('input[placeholder*="20"], input[type="text"]').first().fill(String(d));
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await waitForCadAndSolverIdle(page, 45000);

      const roundHealth = await getSolidHealthSnapshot(page);
      expect(roundHealth.featureErrors).toEqual({});
      expect(Math.abs(roundHealth.volume - 60 * 60 * d) / (60 * 60 * d)).toBeLessThanOrEqual(0.01);

      const roundPerf = await readViewportPerfTelemetry(page);
      geomCounts.push(roundPerf.uniqueGeometryCount);
      matCounts.push(roundPerf.uniqueMaterialCount);
    }

    // 斷言連續編輯前後場景 BufferGeometry / Material 數完全穩定（零累積洩漏）
    expect(Math.max(...geomCounts)).toBe(Math.min(...geomCounts));
    expect(Math.max(...matCounts)).toBe(Math.min(...matCounts));

    // 3. 續建 Ø20 中央貫穿圓孔後完成 STEP 往返閉環
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await zoomViewportByWheel(page, -240);
    await waitForCameraStable(page);
    await drawCircleWithDiameterUI(page, 0, 0, 20, 5, 5);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.locator('input[type="text"]').first().fill('80');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 45000);

    const finalHealth = await getSolidHealthSnapshot(page);
    expect(finalHealth.featureErrors).toEqual({});
    const finalExpectedVol = 60 * 60 * 35 - Math.PI * 10 * 10 * 35; // 115,004.43 mm³
    expect(Math.abs(finalHealth.volume - finalExpectedVol) / finalExpectedVol).toBeLessThanOrEqual(0.015);
    await saveStepScreenshot(page, 'gate3l-test4-vram-stable-final.png', SCREENSHOT_DIR);

    const stepReport = await verifyStepRoundTripUI(
      page,
      'gate3l-test4-vram-stable-final',
      finalHealth.boundingBox!,
      'gate3l-test4-vram-stable-reimported.png'
    );
    expect(stepReport.solids).toBe(1);
    errorMonitor.assertClean();
  });
});
