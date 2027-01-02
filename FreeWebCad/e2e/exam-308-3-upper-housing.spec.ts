import { test, expect, Page } from '@playwright/test';
import * as path from 'path';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  moveSketch2D,
  clickWorld3D,
  world3DToCanvasScreen,
  orbitViewportUI,
  zoomViewportByWheel,
  sketch2DToCanvasScreen,
  selectSketchRibbonToolUI,
  placeSmartDimensionUI,
  setStandardViewUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  createNewDocumentUI,
} from './helpers/fullUiCadHelper';
import { measureGroundTruthStepNode } from './helpers/stepTruthNode';

async function enterSketchOnPlaneUI(
  page: Page,
  planeLabel: string,
  attachmentOffsetMm?: number
): Promise<void> {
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

  if (attachmentOffsetMm !== undefined && attachmentOffsetMm !== 0) {
    const offsetInput = header.getByLabel('草圖附著偏移');
    await offsetInput.fill(String(attachmentOffsetMm));
    await page.waitForTimeout(100);
    await header.getByRole('button', { name: /正視於/ }).click();
    await waitForCameraStable(page, 70);
  }
}

async function createDatumPlaneOffsetYUI(
  page: Page,
  offsetMm: number,
  isReversed = false
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText(/基準面|Datum Plane/);

  await leftDock.locator('select').first().selectOption('plane-top');
  await leftDock.getByTestId('datum-offset-input').fill(String(offsetMm));
  if (isReversed) {
    await leftDock.locator('button[title="反轉偏移方向"]').click();
  }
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

async function panSketch2DToCenterUI(page: Page, u: number, v: number): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const maxStepX = box.width * 0.38;
  const maxStepY = box.height * 0.38;

  for (let attempt = 0; attempt < 6; attempt++) {
    const scr = await sketch2DToCanvasScreen(page, u, v);
    const dx = cx - scr.clientX;
    const dy = cy - scr.clientY;
    if (Math.hypot(dx, dy) < 8) break;

    const stepX = Math.max(-maxStepX, Math.min(maxStepX, dx));
    const stepY = Math.max(-maxStepY, Math.min(maxStepY, dy));
    await page.keyboard.down('Control');
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(cx + stepX, cy + stepY, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await page.keyboard.up('Control');
    await waitForCameraStable(page);
  }
}

async function frameSketchBoxUI(
  page: Page,
  minU: number,
  maxU: number,
  minV: number,
  maxV: number
): Promise<void> {
  const cu = (minU + maxU) / 2;
  const cv = (minV + maxV) / 2;
  await panSketch2DToCenterUI(page, cu, cv);
  const canvasBox = await page.locator('main canvas').first().boundingBox();
  if (!canvasBox) return;

  for (let i = 0; i < 12; i++) {
    const pMin = await sketch2DToCanvasScreen(page, minU, minV);
    const pMax = await sketch2DToCanvasScreen(page, maxU, maxV);
    const spanPxX = Math.abs(pMax.canvasRelX - pMin.canvasRelX);
    const spanPxY = Math.abs(pMax.canvasRelY - pMin.canvasRelY);
    const ratio = Math.max(spanPxX / (canvasBox.width * 0.72), spanPxY / (canvasBox.height * 0.72));
    if (ratio >= 0.8 && ratio <= 1.02) break;
    const rawDelta = Math.round(Math.log(Math.max(ratio, 0.05)) / 0.0015);
    const wheelDelta = Math.max(-350, Math.min(350, -rawDelta));
    if (Math.abs(wheelDelta) < 12) break;
    await zoomViewportByWheel(page, wheelDelta);
    await waitForCameraStable(page);
  }
  await panSketch2DToCenterUI(page, cu, cv);
  await waitForCameraStable(page);
}

async function assertSketchPtInCanvas(page: Page, x: number, y: number): Promise<void> {
  const scr = await sketch2DToCanvasScreen(page, x, y);
  const box = await page.locator('main canvas').first().boundingBox();
  if (
    !box ||
    scr.clientX < box.x + 2 ||
    scr.clientX > box.x + box.width - 2 ||
    scr.clientY < box.y + 2 ||
    scr.clientY > box.y + box.height - 2
  ) {
    throw new Error(
      `Sketch point (${x}, ${y}) out of canvas: scr=${JSON.stringify(scr)} box=${JSON.stringify(box)}`
    );
  }
}

async function drawCircleUI(page: Page, cx: number, cy: number, radius: number): Promise<void> {
  await assertSketchPtInCanvas(page, cx, cy);
  await assertSketchPtInCanvas(page, cx + radius, cy);
  await selectSketchRibbonToolUI(page, '圓形');
  await clickSketch2D(page, cx, cy);
  await moveSketch2D(page, cx + radius, cy, 4);
  await clickSketch2D(page, cx + radius, cy);
  await page.keyboard.press('Escape');
}

async function drawLineSegmentUI(
  page: Page,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): Promise<void> {
  await assertSketchPtInCanvas(page, x1, y1);
  await assertSketchPtInCanvas(page, x2, y2);
  await selectSketchRibbonToolUI(page, '直線');
  await clickSketch2D(page, x1, y1);
  await moveSketch2D(page, x2, y2, 4);
  await clickSketch2D(page, x2, y2);
  await page.keyboard.press('Escape');
}

async function drawThreePointArcUI(
  page: Page,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  xMid: number,
  yMid: number
): Promise<void> {
  await assertSketchPtInCanvas(page, x1, y1);
  await assertSketchPtInCanvas(page, x2, y2);
  await assertSketchPtInCanvas(page, xMid, yMid);
  await selectSketchRibbonToolUI(page, '三點定弧', '選擇圓弧類型');
  await clickSketch2D(page, x1, y1);
  await moveSketch2D(page, x2, y2, 4);
  await clickSketch2D(page, x2, y2);
  await moveSketch2D(page, xMid, yMid, 4);
  await clickSketch2D(page, xMid, yMid);
  await page.keyboard.press('Escape');
}

async function drawCenterPointArcUI(
  page: Page,
  cx: number,
  cy: number,
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  viaX: number,
  viaY: number
): Promise<void> {
  await assertSketchPtInCanvas(page, cx, cy);
  await assertSketchPtInCanvas(page, sx, sy);
  await assertSketchPtInCanvas(page, ex, ey);
  await selectSketchRibbonToolUI(page, '圓心起訖弧', '選擇圓弧類型');
  await clickSketch2D(page, cx, cy);
  await moveSketch2D(page, sx, sy, 4);
  await clickSketch2D(page, sx, sy);
  await moveSketch2D(page, viaX, viaY, 4);
  await moveSketch2D(page, ex, ey, 4);
  await clickSketch2D(page, ex, ey);
  await page.keyboard.press('Escape');
}

async function sketchFilletUI(
  page: Page,
  radius: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  uncheckPreserveCorner = false
): Promise<void> {
  const leftDock = page.locator('aside').first();
  const radiusLabel = leftDock.getByText(/圓角半徑/);
  if (!(await radiusLabel.isVisible().catch(() => false))) {
    await selectSketchRibbonToolUI(page, '草圖圓角', '選擇圓角或倒角');
  }
  await expect(leftDock).toContainText(/圓角半徑|Fillet/);
  if (uncheckPreserveCorner) {
    await leftDock.getByLabel('保留角隅約束 (Keep Corner Constraints)').uncheck();
  }
  await leftDock.locator('input:not([type="checkbox"])').first().fill(String(radius));
  await clickSketch2D(page, x1, y1);
  await page.waitForTimeout(80);
  await moveSketch2D(page, x2, y2, 4);
  await clickSketch2D(page, x2, y2);
  await waitForCadAndSolverIdle(page, 20000);
}

async function executePadUI(
  page: Page,
  opts: {
    depth: number;
    isReversed?: boolean;
    isSymmetric?: boolean;
    draftAngle?: number;
    mergeSolids?: boolean;
  }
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
  await waitForCadAndSolverIdle(page, 60000);
}

async function executePocketUI(
  page: Page,
  opts: { depth: number; isReversed?: boolean; draftAngle?: number }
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

  if (opts.draftAngle !== undefined && opts.draftAngle !== 0) {
    await leftDock.getByLabel('拔模開/關').check();
    await leftDock.locator('input[placeholder="0"]').first().fill(String(opts.draftAngle));
  }

  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 60000);
}

async function resetViewIsoAndFitUI(page: Page): Promise<void> {
  await page.locator('button[title*="整頁模式 / 最適大小"]').click();
  await waitForCameraStable(page);
  await setStandardViewUI(page, '等角視圖');
  await waitForCameraStable(page);
  await page.locator('button[title*="整頁模式 / 最適大小"]').click();
  await waitForCameraStable(page);
}

async function fitViewUI(page: Page): Promise<void> {
  await page.locator('button[title*="整頁模式 / 最適大小"]').click();
  await waitForCameraStable(page);
}

async function safeClickWorld3D(page: Page, x: number, y: number, z: number): Promise<void> {
  const scr = await world3DToCanvasScreen(page, x, y, z);
  const box = await page.locator('main canvas').first().boundingBox();
  if (
    !box ||
    scr.clientX < box.x + 2 ||
    scr.clientX > box.x + box.width - 2 ||
    scr.clientY < box.y + 2 ||
    scr.clientY > box.y + box.height - 2
  ) {
    const camInfo = await page.evaluate(() => {
      const vc = window.__test_bridge__?.viewportController;
      if (!vc) return null;
      const c = vc.activeCamera;
      const t = (vc as unknown as { target: { x: number; y: number; z: number } }).target;
      return {
        pos: c.position.toArray(),
        up: c.up.toArray(),
        target: t ? [t.x, t.y, t.z] : null,
      };
    });
    throw new Error(
      `safeClickWorld3D target (${x}, ${y}, ${z}) out of canvas: scr=${JSON.stringify(scr)} box=${JSON.stringify(box)} cam=${JSON.stringify(camInfo)}`
    );
  }
  await clickWorld3D(page, x, y, z);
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

test.describe('15200-1060308 (308-3 調理機上座) 100% 全 UI 模擬與雙重 STEP 驗收', () => {
  test('完整全 UI 建模 (Stage 1 -> 2 -> 3) 並通過雙重 STEP 驗收閘門', async ({ page }) => {
    test.setTimeout(600_000);
    const errorMonitor = attachCadErrorMonitor(page);

    await page.goto('/');
    await expect(page.locator('#root')).toBeVisible();
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController));
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // =========================================================================
    // 0. 唯讀量測 Ground Truth (308-3-3.stp)（Node OCCT 計算，省去瀏覽器開檔重繪）
    // =========================================================================
    const truthStepPath = path.resolve(process.cwd(), 'e2e/fixtures/308-3-3.stp');
    const truthNode = await measureGroundTruthStepNode(truthStepPath);
    const truthReport = truthNode.report;
    expect(truthReport.solids).toBe(1);
    const truthVolume = truthNode.volume;
    expect(truthVolume).toBeGreaterThan(100000);

    // =========================================================================
    // Stage 1 (308-3-1): 底座 + 25° 左端拔模 + 1.5° 外牆拔模 + 底部 R70 除料 & 25° 拔模
    // =========================================================================
    // 建立基準面4 (上基準面 +50 -> Y=50)，並隨即隱藏基準面以免遮擋 3D 選取
    await createDatumPlaneOffsetYUI(page, 50, false);
    await hideDatumPlanesUI(page);

    // Step 1: 底座外廓 (上基準面 Y=0, u=X, v=-Z) -> 伸長 50 mm
    const uRightTop = -Math.sqrt(56 * 56 - 19 * 19); // -52.678269
    const uLeft = -22 - Math.sqrt(106 * 106 - 37.5 * 37.5); // -121.145096

    await enterSketchOnPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -135, 62, -62, 24);

    await drawLineSegmentUI(page, uRightTop, 19, uLeft, 19);
    await drawThreePointArcUI(page, uLeft, 19, uLeft, -56, -128, -18.5);
    await drawLineSegmentUI(page, uLeft, -56, 0, -56);
    await drawThreePointArcUI(page, 0, -56, uRightTop, 19, 56, 0);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 50 });

    // Step 2: 左端 R106 外壁 25° 拔模 (中性面：基準面4 Y=50, 朝底面展開)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '拔模', exact: true }).click();
    await expect(leftDock).toContainText(/拔模|Draft/);
    await resetViewIsoAndFitUI(page);

    await orbitToDir(page, [-0.95, 0.2, 0.25]);
    await safeClickWorld3D(page, -128, 25, 18.5);
    await expect(leftDock).toContainText('拔模側面 (1)');

    await leftDock.getByLabel('中性平面').selectOption({ label: '基準面4' });
    await leftDock.getByLabel('拔模角度').fill('25');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 60000);

    // Step 3: 其餘 3 個外牆 1.5° 拔模 (中性面：上基準面 Y=0, 往頂面內縮)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '拔模', exact: true }).click();
    await expect(leftDock).toContainText(/拔模|Draft/);
    await resetViewIsoAndFitUI(page);

    await orbitToDir(page, [0.95, 0.2, 0.25]);
    await safeClickWorld3D(page, 56, 25, 0);
    await expect(leftDock).toContainText('拔模側面 (1)');

    await orbitToDir(page, [0.0, 0.2, -0.98]);
    await safeClickWorld3D(page, -85, 25, -19);
    await expect(leftDock).toContainText('拔模側面 (2)');

    await orbitToDir(page, [0.0, 0.2, 0.98]);
    await safeClickWorld3D(page, -60, 25, 56);
    await expect(leftDock).toContainText('拔模側面 (3)');

    await leftDock.getByLabel('中性平面').selectOption('plane-top');
    await leftDock.getByLabel('拔模角度').fill('1.5');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 60000);

    // Step 4: 底部 R70 除料 15 mm + 內壁 25° 拔模
    await enterSketchOnPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -75, 75, -75, 75);
    await drawCircleUI(page, 0, 0, 70);
    await confirmSketchViaUI(page);
    await executePocketUI(page, { depth: 15 });

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '拔模', exact: true }).click();
    await expect(leftDock).toContainText(/拔模|Draft/);
    await resetViewIsoAndFitUI(page);

    await orbitToDir(page, [0.75, -0.65, 0.0]);
    await safeClickWorld3D(page, -70, 7.5, 0);
    await expect(leftDock).toContainText('拔模側面 (1)');

    await leftDock.getByLabel('中性平面').selectOption('plane-top');
    await leftDock.locator('button[title="反轉拔模斜度方向"]').click();
    await leftDock.getByLabel('拔模角度').fill('25');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 60000);

    const s1Health = await getSolidHealthSnapshot(page);
    console.log('[Stage 1 Health]', { vol: s1Health.volume, errors: s1Health.featureErrors });
    expect(s1Health.featureErrors).toEqual({});
    await saveStepScreenshot(page, '308-3-stage1.png');

    // =========================================================================
    // Stage 2 (308-3-2): R10 圓角 + 進料筒 (100mm, 2°) + 3mm 薄殼 + R57 凸肋 + 3mm 弧槽
    // =========================================================================
    // Step 5: R10 圓角 (Y=50 左端 R106 邊緣)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    await expect(leftDock).toContainText(/圓角|Fillet/);
    await resetViewIsoAndFitUI(page);
    await leftDock.getByLabel('相切傳播').uncheck();

    await orbitToDir(page, [-0.65, 0.72, 0.24]);
    await safeClickWorld3D(page, -128, 50, 18.5);
    await expect(leftDock).toContainText('1 項已選取');
    await leftDock.locator('input[type="text"]').first().fill('10');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 60000);

    // Step 6a (方案 C2): 先對含 R10 的底座執行 3 個開口面 3 mm 薄殼（Y=0 底面、Y=15 階梯底面、R70 25° 錐面）
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '薄殼', exact: true }).click();
    await expect(leftDock).toContainText(/薄殼|Shell/);
    await leftDock.locator('input[placeholder*="1.0"]').fill('3');
    await resetViewIsoAndFitUI(page);

    await orbitToDir(page, [-0.25, -0.95, 0.1]);
    await fitViewUI(page);
    await safeClickWorld3D(page, -110, 0, 18.5);
    await expect(leftDock).toContainText('1 個已選取');

    await orbitToDir(page, [0.25, -0.95, 0.1]);
    await fitViewUI(page);
    await safeClickWorld3D(page, 0, 15, 0);
    await expect(leftDock).toContainText('2 個已選取');

    await orbitToDir(page, [0.75, -0.65, 0.0]);
    await fitViewUI(page);
    await safeClickWorld3D(page, -66.503, 7.5, 0);
    await expect(leftDock).toContainText('3 個已選取');

    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 120000);

    const afterShellHealth = await getSolidHealthSnapshot(page);
    console.log('[After Shell Health]', { vol: afterShellHealth.volume, errors: afterShellHealth.featureErrors });
    expect(afterShellHealth.featureErrors).toEqual({});

    // Step 6b: 進料筒輪廓 (基準面4 Y=50) -> 圓心起訖弧 (跨過 X=10 至 X=5) + 智慧型尺寸 (R46/R18) + X=10 垂直交叉線 + 取消保留角隅後四角圓角 (R10/R5)
    const y46at5 = Math.sqrt(46 * 46 - 5 * 5); // 45.727453
    const y18at5 = Math.sqrt(18 * 18 - 5 * 5); // 17.291616

    await enterSketchOnPlaneUI(page, '基準面4');
    await frameSketchBoxUI(page, -6, 56, -52, 52);

    // 1) 外圓弧 R46 (以圓心 (0,0) 建立並延伸跨過 X=10 至 X=5，標註 R46 維持圓心於原點)
    await drawCenterPointArcUI(page, 0, 0, 5, -y46at5, 5, y46at5, 46, 0);
    await placeSmartDimensionUI(page, [{ x: 46, y: 0 }], { x: 52, y: 0 }, '46');

    // 2) 內圓弧 R18
    await drawCenterPointArcUI(page, 0, 0, 5, -y18at5, 5, y18at5, 18, 0);
    await placeSmartDimensionUI(page, [{ x: 18, y: 0 }], { x: 24, y: 0 }, '18');

    // 3) 兩條 X=10 嚴格垂直交叉線段 (dx_px === 0，自動觸發 VERTICAL 約束且不吸附角隅點)
    await drawLineSegmentUI(page, 10, 49, 10, 11);
    await drawLineSegmentUI(page, 10, -11, 10, -49);

    // 4) 保持預設「保留角隅約束」並依序建立四角草圖圓角 (R10×2, R5×2)，自動裁切多餘弧線與線段
    const cos30 = Math.cos(Math.PI / 6);
    const sin30 = Math.sin(Math.PI / 6);
    await sketchFilletUI(page, 10, 10, 23, 46 * cos30, 46 * sin30);
    await sketchFilletUI(page, 5, 10, 23, 18 * cos30, 18 * sin30);
    await sketchFilletUI(page, 5, 10, -23, 18 * cos30, -18 * sin30);
    await sketchFilletUI(page, 10, 10, -23, 46 * cos30, -46 * sin30);

    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 100, draftAngle: 2 });

    // Step 7 (方案 C2): 兩段式進料筒等壁厚內腔除料 (對齊 308-3-2.stp 2° 錐面方程式；內凹角 R2.0018 於 Y≈107.32 自然收斂)
    const z10 = Math.sqrt(36 * 36 - 20 * 20);
    const z5 = Math.sqrt(23 * 23 - 15 * 15);
    const tx10 = (46 / 36) * 20;
    const tz10 = (46 / 36) * z10;
    const tx5 = (18 / 23) * 15;
    const tz5 = (18 / 23) * z5;
    const rad2 = (2 * Math.PI) / 180;
    const cos2 = Math.cos(rad2);
    const tan2 = Math.tan(rad2);
    const d50 = 3 / cos2;

    // Step 7a: 下段內腔 Y=46.5 -> 106.5 (穿破 Y=47 底座內頂板)
    const d1 = d50 - (50 - 46.5) * tan2;
    const r46_1 = 46 - d1;
    const r10_1 = 10 - d1;
    const r5_1 = 5 - d1;
    const r18_1 = 18 + d1;
    const xL_1 = 10 + d1;
    const tx10_1 = 20 + (tx10 - 20) * (r10_1 / 10);
    const tz10_1 = z10 + (tz10 - z10) * (r10_1 / 10);
    const tx5_1 = 15 + (tx5 - 15) * (r5_1 / 5);
    const tz5_1 = z5 + (tz5 - z5) * (r5_1 / 5);
    const a10TopMid = 0.5 * (Math.atan2(tz10_1 - z10, tx10_1 - 20) + Math.PI);
    const a10BotMid = 2 * Math.PI - a10TopMid;
    const a5TopEnd = Math.atan2(tz5_1 - z5, tx5_1 - 15) + 2 * Math.PI;
    const a5TopMid = 0.5 * (Math.PI + a5TopEnd);
    const a5BotMid = 2 * Math.PI - a5TopMid;

    await enterSketchOnPlaneUI(page, '上基準面', 46.5);
    await frameSketchBoxUI(page, 6, 48, -46, 46);
    await drawThreePointArcUI(page, tx10_1, -tz10_1, tx10_1, tz10_1, r46_1, 0);
    await drawThreePointArcUI(
      page,
      tx10_1,
      tz10_1,
      xL_1,
      z10,
      20 + r10_1 * Math.cos(a10TopMid),
      z10 + r10_1 * Math.sin(a10TopMid)
    );
    await drawLineSegmentUI(page, xL_1, z10, xL_1, z5);
    await drawThreePointArcUI(
      page,
      xL_1,
      z5,
      tx5_1,
      tz5_1,
      15 + r5_1 * Math.cos(a5TopMid),
      z5 + r5_1 * Math.sin(a5TopMid)
    );
    await drawThreePointArcUI(page, tx5_1, tz5_1, tx5_1, -tz5_1, r18_1, 0);
    await drawThreePointArcUI(
      page,
      tx5_1,
      -tz5_1,
      xL_1,
      -z5,
      15 + r5_1 * Math.cos(a5BotMid),
      -z5 + r5_1 * Math.sin(a5BotMid)
    );
    await drawLineSegmentUI(page, xL_1, -z5, xL_1, -z10);
    await drawThreePointArcUI(
      page,
      xL_1,
      -z10,
      tx10_1,
      -tz10_1,
      20 + r10_1 * Math.cos(a10BotMid),
      -z10 + r10_1 * Math.sin(a10BotMid)
    );
    await confirmSketchViaUI(page);
    await executePocketUI(page, { depth: 60, draftAngle: 2 });

    // Step 7b & 7c: 上段與銜接段 Y=107.32
    const d2 = d50 + (107.32 - 50) * tan2;
    const r46_2 = 46 - d2;
    const r10_2 = 10 - d2;
    const r18_2 = 18 + d2;
    const xL_2 = 10 + d2;
    const tx10_2 = 20 + (tx10 - 20) * (r10_2 / 10);
    const tz10_2 = z10 + (tz10 - z10) * (r10_2 / 10);
    const zInt2 = Math.sqrt(r18_2 * r18_2 - xL_2 * xL_2);
    const a10TopMid2 = 0.5 * (Math.atan2(tz10_2 - z10, tx10_2 - 20) + Math.PI);
    const a10BotMid2 = 2 * Math.PI - a10TopMid2;

    const drawUpperChuteCavitySketchUI = async (): Promise<void> => {
      await enterSketchOnPlaneUI(page, '上基準面', 107.32);
      await frameSketchBoxUI(page, 10, 46, -42, 42);
      await drawThreePointArcUI(page, tx10_2, -tz10_2, tx10_2, tz10_2, r46_2, 0);
      await drawThreePointArcUI(
        page,
        tx10_2,
        tz10_2,
        xL_2,
        z10,
        20 + r10_2 * Math.cos(a10TopMid2),
        z10 + r10_2 * Math.sin(a10TopMid2)
      );
      await drawLineSegmentUI(page, xL_2, z10, xL_2, zInt2);
      await drawThreePointArcUI(page, xL_2, zInt2, xL_2, -zInt2, r18_2, 0);
      await drawLineSegmentUI(page, xL_2, -zInt2, xL_2, -z10);
      await drawThreePointArcUI(
        page,
        xL_2,
        -z10,
        tx10_2,
        -tz10_2,
        20 + r10_2 * Math.cos(a10BotMid2),
        -z10 + r10_2 * Math.sin(a10BotMid2)
      );
      await confirmSketchViaUI(page);
    };

    await drawUpperChuteCavitySketchUI();
    await executePocketUI(page, { depth: 1.0, isReversed: true });

    await drawUpperChuteCavitySketchUI();
    await executePocketUI(page, { depth: 45, draftAngle: 2 });

    // Step 8: R57 弧形凸肋 (Y=50 -> Y=55, R4 端圓, 1.5° 拔模)
    const aRib1 = Math.atan2(9.898, -56.1341); // 170°
    const aRib2 = Math.atan2(-46.6919, -32.6939); // -125° (235°)
    const aRibMid = (170 + 235) * 0.5 * (Math.PI / 180); // 202.5°
    const c1x = 57 * Math.cos(aRib1);
    const c1y = 57 * Math.sin(aRib1);
    const c2x = 57 * Math.cos(aRib2);
    const c2y = 57 * Math.sin(aRib2);

    await enterSketchOnPlaneUI(page, '基準面4');
    await frameSketchBoxUI(page, -64, -28, -52, 16);

    await drawThreePointArcUI(
      page,
      61 * Math.cos(aRib1),
      61 * Math.sin(aRib1),
      61 * Math.cos(aRib2),
      61 * Math.sin(aRib2),
      61 * Math.cos(aRibMid),
      61 * Math.sin(aRibMid)
    );
    await drawThreePointArcUI(
      page,
      61 * Math.cos(aRib2),
      61 * Math.sin(aRib2),
      53 * Math.cos(aRib2),
      53 * Math.sin(aRib2),
      c2x + 4 * Math.cos(aRib2 + Math.PI / 2),
      c2y + 4 * Math.sin(aRib2 + Math.PI / 2)
    );
    await drawThreePointArcUI(
      page,
      53 * Math.cos(aRib2),
      53 * Math.sin(aRib2),
      53 * Math.cos(aRib1),
      53 * Math.sin(aRib1),
      53 * Math.cos(aRibMid),
      53 * Math.sin(aRibMid)
    );
    await drawThreePointArcUI(
      page,
      53 * Math.cos(aRib1),
      53 * Math.sin(aRib1),
      61 * Math.cos(aRib1),
      61 * Math.sin(aRib1),
      c1x + 4 * Math.cos(aRib1 - Math.PI / 2),
      c1y + 4 * Math.sin(aRib1 - Math.PI / 2)
    );
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 5, draftAngle: 1.5 });

    // Step 9: 3mm 貫穿弧槽除料 (Y=55 -> Y=46, depth=9, 穿破 Y=47 內頂板 1mm 避免共面擦邊, reversed, draftAngle=1.5°)
    await enterSketchOnPlaneUI(page, '上基準面', 55);
    await frameSketchBoxUI(page, -61, -30, -50, 14);

    await drawThreePointArcUI(
      page,
      58.5 * Math.cos(aRib1),
      58.5 * Math.sin(aRib1),
      58.5 * Math.cos(aRib2),
      58.5 * Math.sin(aRib2),
      58.5 * Math.cos(aRibMid),
      58.5 * Math.sin(aRibMid)
    );
    await drawThreePointArcUI(
      page,
      58.5 * Math.cos(aRib2),
      58.5 * Math.sin(aRib2),
      55.5 * Math.cos(aRib2),
      55.5 * Math.sin(aRib2),
      c2x + 1.5 * Math.cos(aRib2 + Math.PI / 2),
      c2y + 1.5 * Math.sin(aRib2 + Math.PI / 2)
    );
    await drawThreePointArcUI(
      page,
      55.5 * Math.cos(aRib2),
      55.5 * Math.sin(aRib2),
      55.5 * Math.cos(aRib1),
      55.5 * Math.sin(aRib1),
      55.5 * Math.cos(aRibMid),
      55.5 * Math.sin(aRibMid)
    );
    await drawThreePointArcUI(
      page,
      55.5 * Math.cos(aRib1),
      55.5 * Math.sin(aRib1),
      58.5 * Math.cos(aRib1),
      58.5 * Math.sin(aRib1),
      c1x + 1.5 * Math.cos(aRib1 - Math.PI / 2),
      c1y + 1.5 * Math.sin(aRib1 - Math.PI / 2)
    );
    await confirmSketchViaUI(page);
    await executePocketUI(page, { depth: 9, isReversed: true, draftAngle: 1.5 });

    const s2Health = await getSolidHealthSnapshot(page);
    console.log('[Stage 2 Health]', { vol: s2Health.volume, errors: s2Health.featureErrors });
    expect(s2Health.featureErrors).toEqual({});
    await saveStepScreenshot(page, '308-3-stage2.png');

    // =========================================================================
    // Stage 3 (308-3-3): 內腔唇緣 + 兩次 R5 圓角 + 兩側 60° 卡扣陣列 + 中央長圓孔
    // =========================================================================
    // Step 10: 內腔交界唇緣 (Y=47.5 -> Y=39, depth=8.5, reversed, draftAngle=1.5°; 內埋 0.5 mm 消除 0° 尖點)
    const tan15 = Math.tan((1.5 * Math.PI) / 180);
    const cos15 = Math.cos((1.5 * Math.PI) / 180);
    const yLipStart = 47.5;
    const wallEmbed = 0.5;
    const vTopLip = 19 - 3 / cos15 - yLipStart * tan15 + wallEmbed;
    const vBotInner = -56 + 3 / cos15 + yLipStart * tan15;
    const vBotLip = vBotInner - wallEmbed;
    const rInLip = Math.abs(vBotInner);
    const rOutLip = 55.5 - (55 - yLipStart) * tan15; // 55.3036 at Y=47.5 -> 55.2905 at Y=47.0
    const uInTop = -Math.sqrt(rInLip * rInLip - vTopLip * vTopLip);
    const uOutTop = -Math.sqrt(rOutLip * rOutLip - vTopLip * vTopLip);
    const uOutBot = -Math.sqrt(rOutLip * rOutLip - vBotLip * vBotLip);
    const aCrOutMid = 0.5 * (Math.atan2(vTopLip, uOutTop) + (Math.atan2(vBotLip, uOutBot) + 2 * Math.PI));
    const aCrInEnd = 1.5 * Math.PI;
    const aCrInMid = 0.5 * (Math.atan2(vTopLip, uInTop) + aCrInEnd);

    await enterSketchOnPlaneUI(page, '上基準面', yLipStart);
    await frameSketchBoxUI(page, -62, 10, -56, 20);

    await drawCenterPointArcUI(
      page,
      0,
      0,
      uOutTop,
      vTopLip,
      uOutBot,
      vBotLip,
      rOutLip * Math.cos(aCrOutMid),
      rOutLip * Math.sin(aCrOutMid)
    );
    await drawLineSegmentUI(page, uOutBot, vBotLip, 0, vBotLip);
    await drawLineSegmentUI(page, 0, vBotLip, 0, vBotInner);
    await drawCenterPointArcUI(
      page,
      0,
      0,
      0,
      vBotInner,
      uInTop,
      vTopLip,
      rInLip * Math.cos(aCrInMid),
      rInLip * Math.sin(aCrInMid)
    );
    await drawLineSegmentUI(page, uInTop, vTopLip, uOutTop, vTopLip);
    await placeSmartDimensionUI(
      page,
      [{ x: rOutLip * Math.cos(aCrOutMid), y: rOutLip * Math.sin(aCrOutMid) }],
      { x: -64, y: -20 },
      rOutLip.toFixed(3)
    );
    await placeSmartDimensionUI(
      page,
      [{ x: rInLip * Math.cos(aCrInMid), y: rInLip * Math.sin(aCrInMid) }],
      { x: -30, y: -15 },
      rInLip.toFixed(3)
    );
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 8.5, isReversed: true, draftAngle: 1.5 });

    // Step 11a: R5 圓角 (上緣 3 邊 + 左側 2 斜邊 = 5 條邊)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    await expect(leftDock).toContainText(/圓角|Fillet/);
    await resetViewIsoAndFitUI(page);
    await leftDock.getByLabel('相切傳播').uncheck();

    const r50 = 56 - 50 * tan15; // 54.6907
    const zBack50 = -19 + 50 * tan15; // -17.6907
    const zFront50 = 56 - 50 * tan15; // 54.6907
    const r25Cone = 106 + 25 * Math.tan((25 * Math.PI) / 180); // 117.6577
    const zFront25 = 56 - 25 * tan15; // 55.34535
    const zBack25 = -19 + 25 * tan15; // -18.34535
    const xFront25 = -22 - Math.sqrt(r25Cone * r25Cone - (zFront25 - 18.5) * (zFront25 - 18.5)); // -133.7397
    const xBack25 = -22 - Math.sqrt(r25Cone * r25Cone - (zBack25 - 18.5) * (zBack25 - 18.5)); // -133.7397

    await orbitToDir(page, [0.65, 0.72, 0.24]);
    await fitViewUI(page);
    await safeClickWorld3D(page, r50, 50, 0);
    await expect(leftDock).toContainText('1 項已選取');

    await orbitToDir(page, [0.0, 0.72, -0.69]);
    await fitViewUI(page);
    await safeClickWorld3D(page, -85, 50, zBack50);
    await expect(leftDock).toContainText('2 項已選取');

    await orbitToDir(page, [0.0, 0.72, 0.69]);
    await fitViewUI(page);
    await safeClickWorld3D(page, -60, 50, zFront50);
    await expect(leftDock).toContainText('3 項已選取');

    await orbitToDir(page, [-0.65, 0.25, 0.72]);
    await fitViewUI(page);
    await safeClickWorld3D(page, xFront25, 25, zFront25);
    await expect(leftDock).toContainText('4 項已選取');

    await orbitToDir(page, [-0.65, 0.25, -0.72]);
    await page.locator('button[title*="整頁模式 / 最適大小"]').click();
    await waitForCameraStable(page);
    await safeClickWorld3D(page, xBack25, 25, zBack25);
    await expect(leftDock).toContainText('5 項已選取');

    await leftDock.locator('input[type="text"]').first().fill('5');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);

    // Step 11b: R5 圓角 (後方凹角垂直邊 1 條)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    await expect(leftDock).toContainText(/圓角|Fillet/);
    await resetViewIsoAndFitUI(page);
    await leftDock.getByLabel('相切傳播').uncheck();

    const r30Outer = 56 - 30 * tan15; // 55.2144
    const zBack30 = -19 + 30 * tan15; // -18.2144
    const xBackConcave30 = -Math.sqrt(r30Outer * r30Outer - zBack30 * zBack30); // -52.1235

    await orbitToDir(page, [-0.55, 0.35, -0.76]);
    await page.locator('button[title*="整頁模式 / 最適大小"]').click();
    await waitForCameraStable(page);
    await safeClickWorld3D(page, xBackConcave30, 30, zBack30);
    await expect(leftDock).toContainText('1 項已選取');

    await leftDock.locator('input[type="text"]').first().fill('5');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);

    // Step 12: 兩側 60° 卡扣耳 (Y=15->17 底座 2mm + Y=17->20 外唇 3mm + Y 軸 2× 環狀陣列)
    const c60 = Math.cos((60 * Math.PI) / 180); // 0.5
    const s60 = Math.sin((60 * Math.PI) / 180); // 0.8660254
    const ptRT = (r: number, t: number): [number, number] => [
      r * c60 + t * s60,
      -r * s60 + t * c60,
    ];
    const rOut625 = Math.sqrt(62.5 * 62.5 - 10 * 10);
    const pLB1 = ptRT(54.0, -10);
    const pLB2 = ptRT(rOut625, -10);
    const pLB3 = ptRT(rOut625, 10);
    const pLB4 = ptRT(54.0, 10);
    const rSlotIn = Math.sqrt(58.5 * 58.5 - 16);
    const rSlotOut = Math.sqrt(60.5 * 60.5 - 16);
    const pLS1 = ptRT(rSlotIn, -4);
    const pLS2 = ptRT(rSlotIn, 4);
    const pLS3 = ptRT(rSlotOut, 4);
    const pLS4 = ptRT(rSlotOut, -4);

    await enterSketchOnPlaneUI(page, '上基準面', 15);
    await frameSketchBoxUI(page, 16, 44, -64, -40);

    await drawLineSegmentUI(page, pLB1[0], pLB1[1], pLB2[0], pLB2[1]);
    const ptRT2 = (r: number, t: number): { x: number; y: number } => {
      const [x, y] = ptRT(r, t);
      return { x, y };
    };
    await drawThreePointArcUI(page, pLB2[0], pLB2[1], pLB3[0], pLB3[1], ...ptRT(62.5, 0));
    await placeSmartDimensionUI(page, [ptRT2(62.5, 0)], ptRT2(66, 0), '62.5');
    await drawLineSegmentUI(page, pLB3[0], pLB3[1], pLB4[0], pLB4[1]);
    await drawLineSegmentUI(page, pLB4[0], pLB4[1], pLB1[0], pLB1[1]);

    await drawThreePointArcUI(page, pLS1[0], pLS1[1], pLS2[0], pLS2[1], ...ptRT(58.5, 0));
    await placeSmartDimensionUI(page, [ptRT2(58.5, 0)], ptRT2(55.5, 0), '58.5');
    await drawLineSegmentUI(page, pLS2[0], pLS2[1], pLS3[0], pLS3[1]);
    await drawThreePointArcUI(page, pLS3[0], pLS3[1], pLS4[0], pLS4[1], ...ptRT(60.5, 0));
    await placeSmartDimensionUI(page, [ptRT2(60.5, 0)], ptRT2(64, 0), '60.5');
    await drawLineSegmentUI(page, pLS4[0], pLS4[1], pLS1[0], pLS1[1]);
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 2 });

    const rLipIn = Math.sqrt(60.5 * 60.5 - 10 * 10);
    const pLL1 = ptRT(rLipIn, -10);
    const pLL4 = ptRT(rLipIn, 10);

    await enterSketchOnPlaneUI(page, '上基準面', 17);
    await frameSketchBoxUI(page, 16, 44, -64, -40);

    await drawLineSegmentUI(page, pLL1[0], pLL1[1], pLB2[0], pLB2[1]);
    await drawThreePointArcUI(page, pLB2[0], pLB2[1], pLB3[0], pLB3[1], ...ptRT(62.5, 0));
    await placeSmartDimensionUI(page, [ptRT2(62.5, 0)], ptRT2(66, 0), '62.5');
    await drawLineSegmentUI(page, pLB3[0], pLB3[1], pLL4[0], pLL4[1]);
    await drawThreePointArcUI(page, pLL4[0], pLL4[1], pLL1[0], pLL1[1], ...ptRT(60.5, 0));
    await placeSmartDimensionUI(page, [ptRT2(60.5, 0)], ptRT2(57, 0), '60.5');
    await confirmSketchViaUI(page);
    await executePadUI(page, { depth: 3 });

    // 環狀陣列 (Y 軸, 2×, 勾選卡扣底座與卡扣外唇兩項特徵)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '環狀陣列', exact: true }).click();
    await expect(leftDock).toContainText(/環狀陣列|Circular/);

    await leftDock.getByRole('button', { name: 'Y 軸', exact: true }).click();
    await leftDock.locator('input[type="number"]').first().fill('2');
    await leftDock.getByRole('button', { name: '特徵 (Features)' }).click();

    const padLabels = leftDock.locator('label', { hasText: '伸長填料' });
    const padCount = await padLabels.count();
    expect(padCount).toBeGreaterThanOrEqual(2);
    await padLabels.nth(padCount - 2).locator('input[type="checkbox"]').check();
    await padLabels.nth(padCount - 1).locator('input[type="checkbox"]').check();

    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);

    // Step 13: 中央長圓孔 (X=±3, R5, Y=50 向下貫穿 3mm 頂板)
    await enterSketchOnPlaneUI(page, '基準面4');
    await frameSketchBoxUI(page, -8, 8, -8, 8);

    await drawThreePointArcUI(page, 3, 4, -3, 4, 0, 5);
    await drawLineSegmentUI(page, -3, 4, -3, -4);
    await drawThreePointArcUI(page, -3, -4, 3, -4, 0, -5);
    await drawLineSegmentUI(page, 3, -4, 3, 4);
    await confirmSketchViaUI(page);
    await executePocketUI(page, { depth: 5, isReversed: true });

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    const finalHealth = await getSolidHealthSnapshot(page);
    console.log('[Final Health]', {
      vol: finalHealth.volume,
      bbox: finalHealth.boundingBox,
      errors: finalHealth.featureErrors,
    });
    expect(finalHealth.featureErrors).toEqual({});
    expect(finalHealth.payloadCount).toBeGreaterThan(0);

    await orbitToDir(page, [0.58, 0.58, 0.58]);
    await saveStepScreenshot(page, '308-3-final-solid.png');

    // 閘門一：ExportDialog 匯出 STEP 並與標準檔 308-3-3.stp 比對
    const exported = await exportStepViaUI(page, '308-3-modeled');
    const stepReport = inspectStepFileContent(exported.content);
    console.log('[Gate 1 Report]', {
      vol: finalHealth.volume,
      truthVolume,
      stepReport,
      truthReport,
    });

    expect(stepReport.solids).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(
        Math.abs(stepReport.bbox.sortedSpans[i] - truthReport.bbox.sortedSpans[i])
      ).toBeLessThanOrEqual(0.5);
    }
    const volErr = Math.abs(finalHealth.volume - truthVolume) / truthVolume;
    expect(volErr).toBeLessThanOrEqual(0.02);
    expect(stepReport.conicalSurfaces).toBeGreaterThanOrEqual(20);
    expect(stepReport.cylindricalSurfaces).toBeGreaterThanOrEqual(8);
    expect(stepReport.toroidalSurfaces).toBeGreaterThanOrEqual(3);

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
    expect(
      Math.abs(reimportedHealth.boundingBox!.spanX - finalHealth.boundingBox!.spanX)
    ).toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(reimportedHealth.boundingBox!.spanY - finalHealth.boundingBox!.spanY)
    ).toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(reimportedHealth.boundingBox!.spanZ - finalHealth.boundingBox!.spanZ)
    ).toBeLessThanOrEqual(0.5);

    await orbitToDir(page, [0.58, 0.58, 0.58]);
    await saveStepScreenshot(page, '308-3-step5-reimported.png');

    await errorMonitor.assertClean();
  });
});
