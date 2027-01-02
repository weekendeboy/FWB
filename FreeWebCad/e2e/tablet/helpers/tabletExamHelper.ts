/**
 * 平板全 UI 丙級考題 E2E 共用輔助器 (tabletExamHelper)
 * File: FreeWebCad/e2e/tablet/helpers/tabletExamHelper.ts
 *
 * 供 Wave 1 (308-2)、Wave 2 (302-1) 與 Wave 3 (301-1) 平板考題 E2E 共用：
 * 1. 所有操作（抽屜展開/收合、Ribbon 橫向捲動點擊、基準面進入草圖、
 *    CadNumericKeypad 數字小鍵盤輸入、智慧型尺寸、ConfirmationCorner 確認、
 *    避開抽屜之 3D 拾取與單/雙指觸控導覽）皆透過真實 Playwright / CDP UI 事件完成。
 * 2. 嚴格遵守 TypeScript Strict Mode（零 any）。
 */

import { expect, type CDPSession, type Locator, type Page } from '@playwright/test';
import {
  clickSketch2D,
  moveSketch2D,
  saveStepScreenshot,
  sketch2DToCanvasScreen,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  zoomViewportByWheel,
  type Point2D,
} from '../../helpers/fullUiCadHelper';

export type TabletLayoutMode = 'TABLET_LANDSCAPE' | 'TABLET_PORTRAIT';

export type TabletRibbonTabName =
  | '特徵'
  | '草圖'
  | '曲面'
  | '組裝'
  | '評估';

export interface TabletKeypadTracker {
  keypadCount: number;
}

export interface TabletScreenPoint {
  x: number;
  y: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface CameraSnapshot {
  pos: Vec3;
  target: Vec3;
  dist: number;
}

export interface FitSketchViewportOptions {
  marginX?: number;
  marginTop?: number;
  marginBottom?: number;
  maxZoomSteps?: number;
  minFillRatio?: number;
  maxFillRatio?: number;
}

export interface VirtualFingerContact {
  x: number;
  y: number;
  label?: string;
  angleDeg?: number;
}

export interface FingerOcclusionHit {
  label: string;
  selector: string;
  overlapAreaPx: number;
  targetAreaPx: number;
  overlapRatio: number;
  fingertipCoversCenter: boolean;
}

export interface FingerOcclusionReport {
  contacts: VirtualFingerContact[];
  hits: FingerOcclusionHit[];
  hasCriticalOcclusion: boolean;
}

export interface FingerScreenshotHook {
  fileName: string;
  subDir: string;
  label?: string;
}

export interface TouchNavigationOptions {
  screenshotDir?: string;
  screenshotPrefix?: string;
}

const KEYPAD_CHAR_TEST_ID_MAP: Readonly<Record<string, string>> = {
  '0': 'keypad-key-0',
  '1': 'keypad-key-1',
  '2': 'keypad-key-2',
  '3': 'keypad-key-3',
  '4': 'keypad-key-4',
  '5': 'keypad-key-5',
  '6': 'keypad-key-6',
  '7': 'keypad-key-7',
  '8': 'keypad-key-8',
  '9': 'keypad-key-9',
  '.': 'keypad-key-dot',
  '+': 'keypad-key-plus',
  '-': 'keypad-key-minus',
  '*': 'keypad-key-mul',
  '/': 'keypad-key-div',
  '(': 'keypad-key-lparen',
  ')': 'keypad-key-rparen',
};

const PURE_NEGATIVE_NUMBER_RE = /^-\d*\.?\d+$/;

export function createKeypadTracker(): TabletKeypadTracker {
  return { keypadCount: 0 };
}

function vecDist(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

async function waitAnimationFrames(page: Page, frames = 2): Promise<void> {
  await page.evaluate(
    (count) =>
      new Promise<void>((resolve) => {
        let remaining = Math.max(1, count);
        const step = () => {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }),
    frames
  );
}

/**
 * 1. 驗證平板殼層就緒：[data-layout-mode]、零水平溢位、main canvas touch-action === 'none'
 */
export async function assertTabletShellReady(page: Page): Promise<TabletLayoutMode> {
  const viewport = page.viewportSize();
  if (!viewport) {
    throw new Error('assertTabletShellReady: 無法取得視埠尺寸 (viewportSize)');
  }

  const expectedMode: TabletLayoutMode =
    viewport.width >= viewport.height ? 'TABLET_LANDSCAPE' : 'TABLET_PORTRAIT';

  const root = page.locator('[data-layout-mode]');
  await expect(root).toHaveAttribute('data-layout-mode', expectedMode);

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    overflow.scrollWidth,
    `平板視埠不應產生水平溢位 (scrollWidth=${overflow.scrollWidth}, innerWidth=${overflow.innerWidth})`
  ).toBeLessThanOrEqual(overflow.innerWidth);

  const mainCanvas = page.locator('main canvas').first();
  await expect(mainCanvas).toBeVisible();

  const touchAction = await page.evaluate(() => {
    const canvas = document.querySelector('main canvas');
    return canvas ? getComputedStyle(canvas).touchAction : null;
  });
  expect(touchAction).toBe('none');

  return expectedMode;
}

/**
 * 2a. 展開平板左側抽屜 (tablet-left-drawer)，並等待滑入動畫定位完成
 */
export async function openTabletDrawer(page: Page): Promise<Locator> {
  const drawer = page.getByTestId('tablet-left-drawer');
  await expect(drawer).toBeAttached();

  const ariaHidden = await drawer.getAttribute('aria-hidden');
  if (ariaHidden === 'true') {
    const toggleBtn = page.getByTestId('tablet-drawer-toggle');
    await expect(toggleBtn).toBeVisible();
    await toggleBtn.click();
  }

  await expect(drawer).toHaveAttribute('aria-hidden', 'false');
  await expect
    .poll(
      async () => {
        const box = await drawer.boundingBox();
        return box ? box.x : -9999;
      },
      { timeout: 3000 }
    )
    .toBeGreaterThanOrEqual(-2);

  return drawer;
}

/**
 * 2b. 收合平板左側抽屜 (tablet-left-drawer)，並確認 toggle 按鈕回復可見
 */
export async function closeTabletDrawer(page: Page): Promise<void> {
  const drawer = page.getByTestId('tablet-left-drawer');
  await expect(drawer).toBeAttached();

  const ariaHidden = await drawer.getAttribute('aria-hidden');
  if (ariaHidden === 'false') {
    const closeBtn = page.getByTestId('tablet-drawer-close');
    await expect(closeBtn).toBeVisible();
    await closeBtn.click();
  }

  await expect(drawer).toHaveAttribute('aria-hidden', 'true');
  const toggleBtn = page.getByTestId('tablet-drawer-toggle');
  await expect(toggleBtn).toBeVisible();
}

/**
 * 3. 在平板模式下從特徵樹選取基準面（前/上/右或自建基準面）進入 2D 草圖，
 *    並立即收合 320px 左側抽屜避免遮擋草圖畫布
 */
export async function enterSketchOnPlaneTabletUI(page: Page, planeLabel: string): Promise<void> {
  const drawer = await openTabletDrawer(page);

  const treeTab = drawer.getByRole('button', { name: '特徵樹', exact: true });
  if (await treeTab.isVisible()) {
    await treeTab.click();
  }

  const planeNode = drawer.getByText(planeLabel, { exact: true }).first();
  await planeNode.scrollIntoViewIfNeeded();
  await expect(planeNode).toBeVisible({ timeout: 5000 });
  await planeNode.click();

  const header = page.locator('header');
  const sketchTab = header.getByRole('button', { name: '草圖', exact: true });
  await sketchTab.scrollIntoViewIfNeeded();
  await sketchTab.click();

  const startSketchBtn = header.getByRole('button', { name: '草圖繪製', exact: true }).first();
  await startSketchBtn.scrollIntoViewIfNeeded();
  await startSketchBtn.click();

  await expect(page.getByTestId('confirmation-corner-confirm')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('tablet-sketch-action-bar')).toBeVisible({ timeout: 10_000 });

  // 立即收合左側抽屜，確保直向/橫向畫布完整可點擊
  await closeTabletDrawer(page);
  await waitForCameraStable(page, 70);
}

/**
 * 4. 切換目標 Ribbon 分頁並橫向捲動點擊指定特徵按鈕，等待左側抽屜展開
 */
export async function openFeatureFromRibbonTabletUI(
  page: Page,
  tabName: TabletRibbonTabName,
  buttonName: string
): Promise<Locator> {
  const header = page.locator('header');
  const tabBtn = header.getByRole('button', { name: tabName, exact: true });
  await tabBtn.scrollIntoViewIfNeeded();
  await tabBtn.click();

  const featureBtn = header.getByRole('button', { name: buttonName, exact: true }).first();
  await featureBtn.scrollIntoViewIfNeeded();
  await expect(featureBtn).toBeVisible({ timeout: 5000 });
  await featureBtn.click();

  const drawer = page.getByTestId('tablet-left-drawer');
  await expect(drawer).toHaveAttribute('aria-hidden', 'false', { timeout: 10_000 });
  await expect
    .poll(
      async () => {
        const box = await drawer.boundingBox();
        return box ? box.x : -9999;
      },
      { timeout: 3000 }
    )
    .toBeGreaterThanOrEqual(-2);

  return drawer;
}

/**
 * 在平板草圖 Ribbon 上選擇工具（支援直向橫向捲動與下拉選單子工具）
 */
export async function selectSketchToolTabletUI(
  page: Page,
  buttonName: string,
  dropdownTriggerTitle?: string
): Promise<void> {
  const header = page.locator('header');
  const sketchTab = header.getByRole('button', { name: '草圖', exact: true });
  const tabClass = (await sketchTab.getAttribute('class')) ?? '';
  if (!tabClass.includes('border-blue-500')) {
    await sketchTab.scrollIntoViewIfNeeded();
    await sketchTab.click();
  }

  if (dropdownTriggerTitle) {
    const triggerBtn = header.locator(`button[title="${dropdownTriggerTitle}"]`).first();
    await triggerBtn.scrollIntoViewIfNeeded();
    await triggerBtn.click();
    const menuItem = page.locator('button').filter({ hasText: buttonName }).first();
    await expect(menuItem).toBeVisible({ timeout: 5000 });
    await menuItem.click();
  } else {
    const btn = header.getByRole('button', { name: buttonName, exact: true }).first();
    await btn.scrollIntoViewIfNeeded();
    const classes = (await btn.getAttribute('class')) ?? '';
    if (!classes.includes('bg-blue-600')) {
      await btn.click();
    }
  }

  await waitAnimationFrames(page, 1);
}

/**
 * 透過平板浮動收尾條 (SketchTouchActionBar) 結束目前連續繪圖並退回選取工具（不依賴鍵盤 Escape）
 */
export async function finishSketchToolTabletUI(page: Page): Promise<void> {
  await clearVirtualFingers(page);
  const cancelToolBtn = page.getByTestId('tablet-sketch-cancel-tool');
  if (await cancelToolBtn.isVisible()) {
    await cancelToolBtn.click();
    await waitAnimationFrames(page, 1);
  }

  const selectBtn = page.getByTestId('tablet-sketch-select');
  if (await selectBtn.isVisible()) {
    const pressed = await selectBtn.getAttribute('aria-pressed');
    if (pressed !== 'true') {
      await selectBtn.click();
      await waitAnimationFrames(page, 1);
    }
  }
}

/**
 * 透過假手指指示點擊指定 2D 草圖座標 (mm)，讓完整過程錄影清楚呈現落點遮擋位置
 */
export async function clickSketch2DWithFinger(
  page: Page,
  x: number,
  y: number,
  label?: string
): Promise<void> {
  const scr = await sketch2DToCanvasScreen(page, x, y);
  await showVirtualFingers(page, [
    { x: scr.clientX, y: scr.clientY, label: label ?? '草圖落點', angleDeg: -45 },
  ]);
  await clickSketch2D(page, x, y);
}

/**
 * 以 CadNumericKeypad 實體按鈕逐字鍵入數值或算式並確認關閉
 * - 純負數（如 "-12.5"）：先鍵入數字取代預設值，再點 `keypad-key-sign` (±)
 * - 負號/括號開頭之複合算式：先點 `keypad-key-clear` 再逐字鍵入
 * - 全程顯示右手右下 45° 假手指以便錄影檢視按鍵操作與遮擋情形
 */
export async function typeValueOnCadNumericKeypad(
  page: Page,
  rawValue: string | number,
  screenshotHook?: FingerScreenshotHook
): Promise<void> {
  const keypad = page.getByTestId('cad-numeric-keypad');
  await expect(keypad).toBeVisible({ timeout: 5000 });

  const trimmed = String(rawValue).trim();
  if (!trimmed) {
    throw new Error('typeValueOnCadNumericKeypad: 不允許輸入空字串');
  }

  try {
    const isPureNegative = PURE_NEGATIVE_NUMBER_RE.test(trimmed);
    const charsToType = isPureNegative ? trimmed.slice(1) : trimmed;

    // 若算式以非數字/非小數點開頭（例如 "(" 或 "-"），先清除避免接續舊數值之後
    if (!isPureNegative && !/^[0-9.]/.test(charsToType)) {
      const clearBtn = page.getByTestId('keypad-key-clear');
      const clearBox = await clearBtn.boundingBox();
      if (clearBox) {
        await showVirtualFingers(page, [
          { x: clearBox.x + clearBox.width / 2, y: clearBox.y + clearBox.height / 2, label: '清除 C', angleDeg: -45 },
        ]);
      }
      await clearBtn.click();
    }

    let captured = false;
    for (const ch of charsToType) {
      const keyTestId = KEYPAD_CHAR_TEST_ID_MAP[ch];
      if (!keyTestId) {
        throw new Error(`typeValueOnCadNumericKeypad: 不支援的小鍵盤字元 "${ch}" (輸入="${trimmed}")`);
      }
      const keyBtn = page.getByTestId(keyTestId);
      if (screenshotHook && !captured) {
        captured = true;
        const { report } = await captureLocatorTapWithFinger(
          page,
          keyBtn,
          screenshotHook.fileName,
          screenshotHook.subDir,
          screenshotHook.label ?? `輸入 ${ch}`
        );
        console.log(`[Finger Audit] ${screenshotHook.fileName}`, report);
      }
      const keyBox = await keyBtn.boundingBox();
      if (keyBox) {
        await showVirtualFingers(page, [
          { x: keyBox.x + keyBox.width / 2, y: keyBox.y + keyBox.height / 2, label: `輸入 ${ch}`, angleDeg: -45 },
        ]);
      }
      await keyBtn.click();
      await page.waitForTimeout(45);
    }

    if (isPureNegative) {
      const signBtn = page.getByTestId('keypad-key-sign');
      const signBox = await signBtn.boundingBox();
      if (signBox) {
        await showVirtualFingers(page, [
          { x: signBox.x + signBox.width / 2, y: signBox.y + signBox.height / 2, label: '正負 ±', angleDeg: -45 },
        ]);
      }
      await signBtn.click();
    }

    const confirmBtn = page.getByTestId('keypad-key-confirm');
    const confirmBox = await confirmBtn.boundingBox();
    if (confirmBox) {
      await showVirtualFingers(page, [
        { x: confirmBox.x + confirmBox.width / 2, y: confirmBox.y + confirmBox.height / 2, label: '確認 ✓', angleDeg: -45 },
      ]);
    }
    await confirmBtn.click();
    await expect(keypad).toBeHidden({ timeout: 5000 });
  } finally {
    await clearVirtualFingers(page);
  }
}

/**
 * 5. 填入平板數值欄位：
 *    - 若具備 inputmode="none" 或 readonly（CadNumberInput）：點擊喚出 CadNumericKeypad 鍵入並遞增 tracker.keypadCount
 *    - 若為原生 <input>（如 datum-offset-input）：直接使用 .fill()
 */
export async function fillTabletNumberInput(
  page: Page,
  locator: Locator,
  value: string | number,
  tracker?: TabletKeypadTracker,
  screenshotHook?: FingerScreenshotHook
): Promise<void> {
  await locator.scrollIntoViewIfNeeded();
  await expect(locator).toBeVisible({ timeout: 5000 });

  const inputMode = await locator.getAttribute('inputmode');
  const readOnly = await locator.getAttribute('readonly');
  const usesKeypad = inputMode === 'none' || readOnly !== null;

  if (usesKeypad) {
    await locator.click();
    await typeValueOnCadNumericKeypad(page, value, screenshotHook);
    if (tracker) {
      tracker.keypadCount += 1;
    }
    return;
  }

  await locator.fill(String(value));
}

/**
 * 6. 平板智慧型尺寸標註：點擊目標與放置點後，透過自動喚出之 CadNumericKeypad 鍵入尺寸並確認
 */
export async function placeSmartDimensionTabletUI(
  page: Page,
  targetPoints2D: Point2D[],
  placePoint2D: Point2D,
  dimensionValue: string,
  tracker?: TabletKeypadTracker,
  screenshotHook?: FingerScreenshotHook
): Promise<void> {
  const smartDimBarBtn = page.getByTestId('tablet-sketch-smart-dim');
  if (await smartDimBarBtn.isVisible()) {
    const pressed = await smartDimBarBtn.getAttribute('aria-pressed');
    if (pressed !== 'true') {
      await smartDimBarBtn.click();
      await waitAnimationFrames(page, 1);
    }
  } else {
    await selectSketchToolTabletUI(page, '智慧型尺寸');
  }

  for (const pt of targetPoints2D) {
    await clickSketch2D(page, pt.x, pt.y);
  }

  await moveSketch2D(page, placePoint2D.x, placePoint2D.y, 6);
  await clickSketch2D(page, placePoint2D.x, placePoint2D.y);

  const popover = page.locator('div.fixed.z-50:has-text("修改尺寸")').first();
  await expect(popover).toBeVisible({ timeout: 5000 });

  await typeValueOnCadNumericKeypad(page, dimensionValue, screenshotHook);
  if (tracker) {
    tracker.keypadCount += 1;
  }

  await expect(popover).toBeHidden({ timeout: 5000 });
  await waitForCadAndSolverIdle(page);
}

/**
 * 7. 平板確認草圖：直接點擊 confirmation-corner-confirm（不依賴鍵盤 Escape）
 */
export async function confirmSketchTabletUI(page: Page): Promise<void> {
  await clearVirtualFingers(page);
  const confirmBtn = page.getByTestId('confirmation-corner-confirm');
  await expect(confirmBtn).toBeVisible({ timeout: 8000 });
  await confirmBtn.click();
  await expect(confirmBtn).toBeHidden({ timeout: 8000 });
  await waitForCadAndSolverIdle(page);
}

/**
 * 8. 避開左側抽屜執行 3D 選面／選邊點選（供 302-1 / 301-1 重用）
 */
export async function pick3DPointAvoidingDrawerTabletUI<T>(
  page: Page,
  screenPoint: TabletScreenPoint,
  pickAction: () => Promise<T>,
  options?: { reopenDrawer?: boolean }
): Promise<T> {
  const drawer = page.getByTestId('tablet-left-drawer');
  const isDrawerOpen = (await drawer.getAttribute('aria-hidden')) === 'false';

  if (!isDrawerOpen) {
    return pickAction();
  }

  const hitsDrawer =
    screenPoint.x < 340 ||
    (await page.evaluate((pt) => {
      const el = document.elementFromPoint(pt.x, pt.y);
      return Boolean(el?.closest('[data-testid="tablet-left-drawer"]'));
    }, screenPoint));

  if (!hitsDrawer) {
    return pickAction();
  }

  await closeTabletDrawer(page);
  try {
    return await pickAction();
  } finally {
    if (options?.reopenDrawer !== false) {
      await openTabletDrawer(page);
    }
  }
}

/**
 * [唯讀] 取得目前 Three.js 相機位置、目標與視距快照
 */
export async function getCameraSnapshot(page: Page): Promise<CameraSnapshot> {
  return page.evaluate(() => {
    const ctrl = window.__test_bridge__?.viewportController;
    if (!ctrl) {
      throw new Error('getCameraSnapshot: viewportController 未就緒');
    }
    const pos = ctrl.activeCamera.position;
    const tgt = ctrl.target;
    return {
      pos: { x: pos.x, y: pos.y, z: pos.z },
      target: { x: tgt.x, y: tgt.y, z: tgt.z },
      dist: Math.hypot(pos.x - tgt.x, pos.y - tgt.y, pos.z - tgt.z),
    };
  });
}

async function touchDragSingle(
  page: Page,
  cdp: CDPSession,
  start: TabletScreenPoint,
  end: TabletScreenPoint,
  steps = 10
): Promise<void> {
  try {
    await showVirtualFingers(page, [{ x: start.x, y: start.y, label: '單指旋轉', angleDeg: -45 }]);
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: start.x, y: start.y, id: 1 }],
    });
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const curX = start.x + (end.x - start.x) * t;
      const curY = start.y + (end.y - start.y) * t;
      await showVirtualFingers(page, [{ x: curX, y: curY, label: '單指旋轉', angleDeg: -45 }]);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: curX, y: curY, id: 1 }],
      });
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    });
  } finally {
    await clearVirtualFingers(page);
  }
}

/**
 * 9. 透過 CDP Input.dispatchTouchEvent 驗證 1 指旋轉 (Orbit) 與 2 指縮放平移 (Pinch/Pan)
 *    （全程顯示假手指，並可選傳入 screenshotDir 在雙指手勢中段拍攝雙假手指截圖）
 */
export async function exerciseTabletTouchNavigation(
  page: Page,
  cdp: CDPSession,
  options?: TouchNavigationOptions
): Promise<void> {
  const touchPageErrors: string[] = [];
  const onPageError = (err: Error) => {
    touchPageErrors.push(err.message || String(err));
  };
  page.on('pageerror', onPageError);

  try {
    const drawer = page.getByTestId('tablet-left-drawer');
    if ((await drawer.getAttribute('aria-hidden')) === 'false') {
      await closeTabletDrawer(page);
    }

    const canvas = page.locator('main canvas').first();
    const box = await canvas.boundingBox();
    expect(box, '無法取得 3D Canvas boundingBox').not.toBeNull();

    const cx = box!.x + box!.width * 0.52;
    const cy = box!.y + box!.height * 0.52;

    const beforeOrbit = await getCameraSnapshot(page);
    await touchDragSingle(page, cdp, { x: cx, y: cy }, { x: cx + 110, y: cy - 60 }, 10);
    await waitAnimationFrames(page, 2);
    const afterOrbit = await getCameraSnapshot(page);
    expect(
      vecDist(beforeOrbit.pos, afterOrbit.pos),
      '單指拖曳 (Orbit) 後相機位置應有明顯變化'
    ).toBeGreaterThan(1);

    const beforePinchPan = await getCameraSnapshot(page);
    const p1Start: TabletScreenPoint = { x: cx - 55, y: cy };
    const p2Start: TabletScreenPoint = { x: cx + 55, y: cy };
    const p1End: TabletScreenPoint = { x: cx - 135, y: cy + 40 };
    const p2End: TabletScreenPoint = { x: cx + 145, y: cy + 40 };
    const steps = 8;
    const midStep = Math.floor(steps / 2);

    try {
      await showVirtualFingers(page, [
        { x: p1Start.x, y: p1Start.y, label: '左手/指1', angleDeg: 40 },
        { x: p2Start.x, y: p2Start.y, label: '右手/指2', angleDeg: -40 },
      ]);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [
          { x: p1Start.x, y: p1Start.y, id: 1 },
          { x: p2Start.x, y: p2Start.y, id: 2 },
        ],
      });
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const p1Cur = {
          x: p1Start.x + (p1End.x - p1Start.x) * t,
          y: p1Start.y + (p1End.y - p1Start.y) * t,
        };
        const p2Cur = {
          x: p2Start.x + (p2End.x - p2Start.x) * t,
          y: p2Start.y + (p2End.y - p2Start.y) * t,
        };
        const twoFingers: VirtualFingerContact[] = [
          { x: p1Cur.x, y: p1Cur.y, label: '左手/指1', angleDeg: 40 },
          { x: p2Cur.x, y: p2Cur.y, label: '右手/指2', angleDeg: -40 },
        ];
        await showVirtualFingers(page, twoFingers);
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            { x: p1Cur.x, y: p1Cur.y, id: 1 },
            { x: p2Cur.x, y: p2Cur.y, id: 2 },
          ],
        });
        if (options?.screenshotDir && i === midStep) {
          await waitAnimationFrames(page, 1);
          const prefix = options.screenshotPrefix ?? '05-touch-pinch';
          const { report } = await captureFingerScreenshot(
            page,
            twoFingers,
            `${prefix}-two-fingers.png`,
            options.screenshotDir
          );
          console.log(`[Finger Audit] ${prefix}-two-fingers`, report);
        }
      }
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [],
      });
    } finally {
      await clearVirtualFingers(page);
    }

    await waitAnimationFrames(page, 2);
    const afterPinchPan = await getCameraSnapshot(page);
    expect(
      vecDist(beforePinchPan.pos, afterPinchPan.pos),
      '雙指手勢 (Pinch/Pan) 後相機位置應有明顯變化'
    ).toBeGreaterThan(1);
    expect(
      Math.abs(afterPinchPan.dist - beforePinchPan.dist),
      '雙指縮放 (Pinch) 後相機距離應有明顯變化'
    ).toBeGreaterThan(1);

    expect(touchPageErrors, '平板觸控導覽過程中不應出現 pageerror').toEqual([]);
  } finally {
    page.off('pageerror', onPageError);
  }
}

async function panSketchPointToCanvasCenter(page: Page, u: number, v: number): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const maxStepX = Math.max(40, box.width * 0.35);
  const maxStepY = Math.max(40, box.height * 0.35);

  for (let iter = 0; iter < 6; iter++) {
    const scr = await sketch2DToCanvasScreen(page, u, v);
    const dx = cx - scr.clientX;
    const dy = cy - scr.clientY;
    if (Math.hypot(dx, dy) < 4) break;

    const stepDx = Math.max(-maxStepX, Math.min(maxStepX, dx));
    const stepDy = Math.max(-maxStepY, Math.min(maxStepY, dy));
    const startX = cx - stepDx / 2;
    const startY = cy - stepDy / 2;
    const endX = cx + stepDx / 2;
    const endY = cy + stepDy / 2;

    await page.keyboard.down('Control');
    await page.mouse.move(startX, startY);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(endX, endY, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await page.keyboard.up('Control');
    await waitForCameraStable(page, 40);
  }
}

interface ProjectedBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  width: number;
  height: number;
  allInsideSafe: boolean;
}

async function measureProjectedPointsBounds(
  page: Page,
  points: readonly Point2D[],
  safeLeft: number,
  safeRight: number,
  safeTop: number,
  safeBottom: number
): Promise<ProjectedBounds> {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const pt of points) {
    const scr = await sketch2DToCanvasScreen(page, pt.x, pt.y);
    if (scr.clientX < minX) minX = scr.clientX;
    if (scr.clientX > maxX) maxX = scr.clientX;
    if (scr.clientY < minY) minY = scr.clientY;
    if (scr.clientY > maxY) maxY = scr.clientY;
  }

  return {
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    allInsideSafe: minX >= safeLeft && maxX <= safeRight && minY >= safeTop && maxY <= safeBottom,
  };
}

/**
 * 10. 自適應平板草圖視角取景：依目前視埠寬高（橫向/直向）將目標草圖點位全部收進安全操作區
 *     - SolidWorks 滾輪慣例（invertZoom=true）：deltaY < 0 為拉遠 (zoom OUT)，deltaY > 0 為拉近 (zoom IN)
 */
export async function fitSketchPointsInTabletViewport(
  page: Page,
  points: readonly Point2D[],
  options?: FitSketchViewportOptions
): Promise<void> {
  if (points.length === 0) return;

  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error('fitSketchPointsInTabletViewport: 無法取得 3D Canvas boundingBox');
  }

  const marginX = options?.marginX ?? 84;
  const marginTop = options?.marginTop ?? 96;
  const marginBottom = options?.marginBottom ?? 112;
  const maxZoomSteps = options?.maxZoomSteps ?? 12;
  const minFillRatio = options?.minFillRatio ?? 0.28;
  const maxFillRatio = options?.maxFillRatio ?? 0.68;

  const safeLeft = box.x + marginX;
  const safeRight = box.x + box.width - marginX;
  const safeTop = box.y + marginTop;
  const safeBottom = box.y + box.height - marginBottom;
  const safeW = Math.max(120, safeRight - safeLeft);
  const safeH = Math.max(120, safeBottom - safeTop);

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  for (const pt of points) {
    if (pt.x < minU) minU = pt.x;
    if (pt.x > maxU) maxU = pt.x;
    if (pt.y < minV) minV = pt.y;
    if (pt.y > maxV) maxV = pt.y;
  }
  const midU = (minU + maxU) / 2;
  const midV = (minV + maxV) / 2;
  const hasSpan = Math.max(maxU - minU, maxV - minV) > 0.5;

  // Step A: 先將目標幾何中心移至畫布中央
  await panSketchPointToCanvasCenter(page, midU, midV);

  // Step B: 若任一點超出安全框，持續拉遠 (deltaY = -240)
  for (let step = 0; step < maxZoomSteps; step++) {
    const bounds = await measureProjectedPointsBounds(page, points, safeLeft, safeRight, safeTop, safeBottom);
    if (bounds.allInsideSafe) break;

    await zoomViewportByWheel(page, -240);
    await waitForCameraStable(page, 40);
    if ((step + 1) % 2 === 0) {
      await panSketchPointToCanvasCenter(page, midU, midV);
    }
  }

  await panSketchPointToCanvasCenter(page, midU, midV);

  // Step C: 若所有點都在安全框內但佔比過小（例如 Ø3 小孔或 3.5mm 鍵槽），逐步拉近 (deltaY = +220)
  if (hasSpan) {
    for (let step = 0; step < maxZoomSteps; step++) {
      const bounds = await measureProjectedPointsBounds(page, points, safeLeft, safeRight, safeTop, safeBottom);
      if (!bounds.allInsideSafe) {
        await zoomViewportByWheel(page, -220);
        await waitForCameraStable(page, 40);
        await panSketchPointToCanvasCenter(page, midU, midV);
        break;
      }
      if (bounds.width >= safeW * minFillRatio || bounds.height >= safeH * minFillRatio) {
        break;
      }
      if (bounds.width >= safeW * maxFillRatio || bounds.height >= safeH * maxFillRatio) {
        break;
      }

      await zoomViewportByWheel(page, 220);
      await waitForCameraStable(page, 40);
      await panSketchPointToCanvasCenter(page, midU, midV);

      const nextBounds = await measureProjectedPointsBounds(page, points, safeLeft, safeRight, safeTop, safeBottom);
      if (
        !nextBounds.allInsideSafe ||
        nextBounds.width > safeW * maxFillRatio ||
        nextBounds.height > safeH * maxFillRatio
      ) {
        await zoomViewportByWheel(page, -220);
        await waitForCameraStable(page, 40);
        await panSketchPointToCanvasCenter(page, midU, midV);
        break;
      }
    }
  }

  // 最終斷言：所有草圖點位必須嚴格落在 Canvas 可視範圍內
  for (const pt of points) {
    const scr = await sketch2DToCanvasScreen(page, pt.x, pt.y);
    expect(
      scr.clientX,
      `草圖點 (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}) X=${scr.clientX.toFixed(1)} 超出畫布左界`
    ).toBeGreaterThanOrEqual(box.x + 8);
    expect(
      scr.clientX,
      `草圖點 (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}) X=${scr.clientX.toFixed(1)} 超出畫布右界`
    ).toBeLessThanOrEqual(box.x + box.width - 8);
    expect(
      scr.clientY,
      `草圖點 (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}) Y=${scr.clientY.toFixed(1)} 超出畫布上界`
    ).toBeGreaterThanOrEqual(box.y + 8);
    expect(
      scr.clientY,
      `草圖點 (${pt.x.toFixed(2)}, ${pt.y.toFixed(2)}) Y=${scr.clientY.toFixed(1)} 超出畫布下界`
    ).toBeLessThanOrEqual(box.y + box.height - 8);
  }
}

const VIRTUAL_FINGER_OVERLAY_ID = 'pw-virtual-finger-overlay';

/**
 * 11a. 顯示純測試用右手右下 45° 假手指遮擋層 (pointer-events: none，零侵入正式版 src/)
 */
export async function showVirtualFingers(
  page: Page,
  contacts: readonly VirtualFingerContact[]
): Promise<void> {
  await page.evaluate(
    ({ overlayId, fingerList }) => {
      const existing = document.getElementById(overlayId);
      if (existing) existing.remove();

      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('id', overlayId);
      svg.setAttribute('width', `${window.innerWidth}`);
      svg.setAttribute('height', `${window.innerHeight}`);
      svg.setAttribute('viewBox', `0 0 ${window.innerWidth} ${window.innerHeight}`);
      Object.assign(svg.style, {
        position: 'fixed',
        inset: '0',
        width: '100vw',
        height: '100vh',
        pointerEvents: 'none',
        zIndex: '99999',
      });

      const defs = document.createElementNS(ns, 'defs');
      const pattern = document.createElementNS(ns, 'pattern');
      pattern.setAttribute('id', 'pw-finger-hatch');
      pattern.setAttribute('width', '10');
      pattern.setAttribute('height', '10');
      pattern.setAttribute('patternUnits', 'userSpaceOnUse');
      pattern.setAttribute('patternTransform', 'rotate(45)');

      const hatchLine = document.createElementNS(ns, 'line');
      hatchLine.setAttribute('x1', '0');
      hatchLine.setAttribute('y1', '0');
      hatchLine.setAttribute('x2', '0');
      hatchLine.setAttribute('y2', '10');
      hatchLine.setAttribute('stroke', 'rgba(251, 146, 60, 0.35)');
      hatchLine.setAttribute('stroke-width', '2');
      pattern.appendChild(hatchLine);
      defs.appendChild(pattern);
      svg.appendChild(defs);

      fingerList.forEach((contact, idx) => {
        const g = document.createElementNS(ns, 'g');
        g.setAttribute('transform', `translate(${contact.x}, ${contact.y})`);

        // SVG +Y 朝下，因此 rotate(-45) 會逆時針轉向右下 (+X, +Y) 符合右手食指與手掌解剖角度；
        // 左手手指可傳入 angleDeg: 40 朝左下 (+X 負向, +Y 正向) 延伸。
        const angleDeg = contact.angleDeg ?? -45;
        const handGroup = document.createElementNS(ns, 'g');
        handGroup.setAttribute('transform', `rotate(${angleDeg})`);

        const palmPath = document.createElementNS(ns, 'path');
        palmPath.setAttribute(
          'd',
          'M -24 0 A 24 24 0 0 1 24 0 L 29 88 L 46 168 Q 0 186 -46 168 L -29 88 Z'
        );
        palmPath.setAttribute('fill', 'rgba(217, 119, 6, 0.32)');
        palmPath.setAttribute('stroke', 'rgba(251, 146, 60, 0.9)');
        palmPath.setAttribute('stroke-width', '2');
        palmPath.setAttribute('stroke-dasharray', '6 4');
        handGroup.appendChild(palmPath);

        const palmHatch = document.createElementNS(ns, 'path');
        palmHatch.setAttribute(
          'd',
          'M -24 0 A 24 24 0 0 1 24 0 L 29 88 L 46 168 Q 0 186 -46 168 L -29 88 Z'
        );
        palmHatch.setAttribute('fill', 'url(#pw-finger-hatch)');
        handGroup.appendChild(palmHatch);

        // 指節橫紋輔助線
        const knuckle = document.createElementNS(ns, 'path');
        knuckle.setAttribute('d', 'M -18 54 Q 0 60 18 54');
        knuckle.setAttribute('fill', 'none');
        knuckle.setAttribute('stroke', 'rgba(254, 215, 170, 0.7)');
        knuckle.setAttribute('stroke-width', '1.5');
        handGroup.appendChild(knuckle);

        g.appendChild(handGroup);

        // Ø48px 指尖接觸墊
        const pad = document.createElementNS(ns, 'circle');
        pad.setAttribute('cx', '0');
        pad.setAttribute('cy', '0');
        pad.setAttribute('r', '24');
        pad.setAttribute('fill', 'rgba(249, 115, 22, 0.42)');
        pad.setAttribute('stroke', '#fb923c');
        pad.setAttribute('stroke-width', '2.5');
        g.appendChild(pad);

        // 精準點擊十字與 6px 紅點中心
        const crossH = document.createElementNS(ns, 'line');
        crossH.setAttribute('x1', '-14');
        crossH.setAttribute('y1', '0');
        crossH.setAttribute('x2', '14');
        crossH.setAttribute('y2', '0');
        crossH.setAttribute('stroke', '#ffffff');
        crossH.setAttribute('stroke-width', '1.5');
        g.appendChild(crossH);

        const crossV = document.createElementNS(ns, 'line');
        crossV.setAttribute('x1', '0');
        crossV.setAttribute('y1', '-14');
        crossV.setAttribute('x2', '0');
        crossV.setAttribute('y2', '14');
        crossV.setAttribute('stroke', '#ffffff');
        crossV.setAttribute('stroke-width', '1.5');
        g.appendChild(crossV);

        const dot = document.createElementNS(ns, 'circle');
        dot.setAttribute('cx', '0');
        dot.setAttribute('cy', '0');
        dot.setAttribute('r', '3');
        dot.setAttribute('fill', '#ef4444');
        dot.setAttribute('stroke', '#ffffff');
        dot.setAttribute('stroke-width', '1');
        g.appendChild(dot);

        // 標籤徽章（預設放置於指尖上方並夾限於視埠內，避免遮擋手指本體或被底/右邊緣裁切）
        const textVal = contact.label ?? (fingerList.length > 1 ? `指${idx + 1} Ø48px` : '右手遮擋區 Ø48px');
        const pillW = Math.max(84, textVal.length * 10 + 18);
        const absPillX = Math.max(8, Math.min(window.innerWidth - pillW - 8, contact.x - pillW / 2));
        const labelX = absPillX - contact.x;
        const preferAbove = contact.y > 60;
        const labelY = preferAbove ? -52 : 34;

        const pillBg = document.createElementNS(ns, 'rect');
        pillBg.setAttribute('x', `${labelX}`);
        pillBg.setAttribute('y', `${labelY}`);
        pillBg.setAttribute('width', `${pillW}`);
        pillBg.setAttribute('height', '22');
        pillBg.setAttribute('rx', '6');
        pillBg.setAttribute('fill', 'rgba(15, 23, 42, 0.88)');
        pillBg.setAttribute('stroke', 'rgba(251, 146, 60, 0.9)');
        pillBg.setAttribute('stroke-width', '1');
        g.appendChild(pillBg);

        const labelText = document.createElementNS(ns, 'text');
        labelText.setAttribute('x', `${labelX + pillW / 2}`);
        labelText.setAttribute('y', `${labelY + 15}`);
        labelText.setAttribute('fill', '#fed7aa');
        labelText.setAttribute('font-size', '11');
        labelText.setAttribute('font-weight', '600');
        labelText.setAttribute('font-family', 'system-ui, -apple-system, sans-serif');
        labelText.setAttribute('text-anchor', 'middle');
        labelText.textContent = textVal;
        g.appendChild(labelText);

        svg.appendChild(g);
      });

      document.body.appendChild(svg);
    },
    { overlayId: VIRTUAL_FINGER_OVERLAY_ID, fingerList: contacts }
  );

  await waitAnimationFrames(page, 1);
}

/**
 * 11b. 移除假手指遮擋層
 */
export async function clearVirtualFingers(page: Page): Promise<void> {
  await page.evaluate((overlayId) => {
    document.getElementById(overlayId)?.remove();
  }, VIRTUAL_FINGER_OVERLAY_ID);
}

/**
 * 11c. 計算假手指遮擋區（Ø48px 指尖盒 + 右下 45° 手指/手掌 AABB）與關鍵 UI 元件之重疊率
 */
export async function auditFingerOcclusion(
  page: Page,
  contacts: readonly VirtualFingerContact[],
  extraSelectors?: ReadonlyArray<{ label: string; selector: string }>
): Promise<FingerOcclusionReport> {
  const hits = await page.evaluate(
    ({ fingerList, extras }) => {
      interface RectBox {
        left: number;
        top: number;
        right: number;
        bottom: number;
      }

      const intersectArea = (a: RectBox, b: RectBox): number => {
        const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
        const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
        return w * h;
      };

      const isElementVisible = (el: Element): boolean => {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
          return false;
        }
        if (el.getAttribute('aria-hidden') === 'true') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 1 && rect.height > 1;
      };

      const targets: Array<{ label: string; selector: string; el: Element }> = [];
      const standardSelectors: Array<{ label: string; selector: string }> = [
        { label: 'CadNumericKeypad', selector: '[data-testid="cad-numeric-keypad"]' },
        { label: 'TabletSketchActionBar', selector: '[data-testid="tablet-sketch-action-bar"]' },
        { label: 'ConfirmationCornerConfirm', selector: '[data-testid="confirmation-corner-confirm"]' },
        { label: 'TabletDrawerToggle', selector: '[data-testid="tablet-drawer-toggle"]' },
        { label: 'TabletLeftDrawer', selector: '[data-testid="tablet-left-drawer"]' },
        { label: 'TabletSketchLoupe', selector: '[data-testid="tablet-sketch-loupe"]' },
        ...extras,
      ];

      for (const spec of standardSelectors) {
        const el = document.querySelector(spec.selector);
        if (el && isElementVisible(el)) {
          targets.push({ label: spec.label, selector: spec.selector, el });
        }
      }

      // DimensionInputPopover：以純 DOM 檢查可見 div.fixed 內含「修改尺寸」文字
      const fixedDivs = document.querySelectorAll('div.fixed');
      for (const div of Array.from(fixedDivs)) {
        if (div.textContent?.includes('修改尺寸') && isElementVisible(div)) {
          targets.push({
            label: 'DimensionInputPopover',
            selector: 'div.fixed:has-text("修改尺寸")',
            el: div,
          });
          break;
        }
      }

      const results: Array<{
        label: string;
        selector: string;
        overlapAreaPx: number;
        targetAreaPx: number;
        overlapRatio: number;
        fingertipCoversCenter: boolean;
      }> = [];

      for (const target of targets) {
        const rect = target.el.getBoundingClientRect();
        const targetBox: RectBox = {
          left: rect.left,
          top: rect.top,
          right: rect.right,
          bottom: rect.bottom,
        };
        const targetAreaPx = rect.width * rect.height;
        const centerX = (rect.left + rect.right) / 2;
        const centerY = (rect.top + rect.bottom) / 2;

        let maxOverlap = 0;
        let fingertipCoversCenter = false;

        for (const c of fingerList) {
          const tipBox: RectBox = {
            left: c.x - 24,
            top: c.y - 24,
            right: c.x + 24,
            bottom: c.y + 24,
          };
          const handBox: RectBox = {
            left: c.x - 24,
            top: c.y - 24,
            right: c.x + 126,
            bottom: c.y + 126,
          };
          const area = Math.max(intersectArea(tipBox, targetBox), intersectArea(handBox, targetBox));
          if (area > maxOverlap) maxOverlap = area;
          if (
            centerX >= tipBox.left &&
            centerX <= tipBox.right &&
            centerY >= tipBox.top &&
            centerY <= tipBox.bottom
          ) {
            fingertipCoversCenter = true;
          }
        }

        if (maxOverlap > 0) {
          results.push({
            label: target.label,
            selector: target.selector,
            overlapAreaPx: Math.round(maxOverlap),
            targetAreaPx: Math.round(targetAreaPx),
            overlapRatio: Number((maxOverlap / Math.max(1, targetAreaPx)).toFixed(3)),
            fingertipCoversCenter,
          });
        }
      }

      return results;
    },
    { fingerList: contacts, extras: extraSelectors ?? [] }
  );

  return {
    contacts: [...contacts],
    hits,
    hasCriticalOcclusion: hits.some((h) => h.fingertipCoversCenter || h.overlapRatio > 0.35),
  };
}

/**
 * 11d. 顯示假手指、執行遮擋健檢、拍攝截圖並於 finally 自動清除
 */
export async function captureFingerScreenshot(
  page: Page,
  contacts: readonly VirtualFingerContact[],
  fileName: string,
  subDir: string
): Promise<{ filePath: string; report: FingerOcclusionReport }> {
  await showVirtualFingers(page, contacts);
  try {
    const report = await auditFingerOcclusion(page, contacts);
    const filePath = await saveStepScreenshot(page, fileName, subDir);
    return { filePath, report };
  } finally {
    await clearVirtualFingers(page);
  }
}

/**
 * 11e. 針對特定 UI Locator 中心點顯示假手指並截圖（如點擊 CadNumericKeypad 數字鍵）
 */
export async function captureLocatorTapWithFinger(
  page: Page,
  locator: Locator,
  fileName: string,
  subDir: string,
  label?: string
): Promise<{ filePath: string; report: FingerOcclusionReport }> {
  const box = await locator.boundingBox();
  if (!box) {
    throw new Error(`captureLocatorTapWithFinger: 目標元件無 boundingBox (${fileName})`);
  }
  const contact: VirtualFingerContact = {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
    label,
  };
  return captureFingerScreenshot(page, [contact], fileName, subDir);
}
