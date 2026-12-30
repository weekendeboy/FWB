/**
 * 15200-1060301 (1/3 水龍頭把手) — 平板全 UI 模擬 E2E 與雙重 STEP 驗收測試 (Wave 3 終局考題)
 * File: FreeWebCad/e2e/tablet/exam-301-1-faucet-handle.tablet.spec.ts
 *
 * 對齊桌機版基準 FreeWebCad/e2e/exam-301-1-faucet-handle.spec.ts：
 * 1. 重型考題僅於 tablet-landscape 執行（直向視埠已由 308-2 覆蓋）。
 * 2. 完整保留 Stage 1 -> Stage 2 -> Stage 3 建模流程與全部幾何／拓撲驗收標準：
 *    - Stage 1 (301-1-1.stp)：草圖1 SweepPath → 基準面4 → 草圖2 SweepProf（含「垂直」「同心」
 *      草圖關係與智慧型尺寸）→ 掃掠填料 → 草圖3 → 伸長填料 60mm（不合併）→ 布林交集。
 *    - Stage 2 (301-1-2.stp)：關閉基準面顯示 → UP_TO_SURFACE 伸長填料 → 3.5mm 薄殼（移除底面 y≈0）
 *      → UP_TO_SURFACE Ø47 除料 → OFFSET_FROM_SURFACE Ø20 填料（offset=1 Normal 反向）→ R2 圓角
 *      → UP_TO_SURFACE 12x12 方孔除料 → R15 / R10 / R2（9 邊）多段固定半徑圓角。
 *    - Stage 3 (301-1-3.stp)：VF1 / VF2 兩組變化半徑圓角 → 頂部 0.5mm 曲面凹雕（Pad 55 不合併
 *      → 曲面偏移 -0.5 → 曲面切除 → 布林差集）→ 側面 Ø5/Ø8 階梯孔旋轉切除 → 雙重 STEP 驗收閘門。
 * 3. 平板互動適配：
 *    - `addSketchRelationTabletUI`：畫布選取圖元（shift 多選）→ 展開左側抽屜 → 切到「屬性」
 *      → 點擊關係按鈕 → 等待 idle → 收合抽屜，避免遮擋後續草圖操作。
 *    - `pick3DFaceTabletUI` / `pick3DEdgesTabletUI`：透過 `pick3DPointAvoidingDrawerTabletUI`
 *      自動避開 320px 左側抽屜，點選前以右手 -45° 假手指標示觸控落點。
 *    - 所有 CadNumberInput 與智慧型尺寸一律透過 `fillTabletNumberInput` / `placeSmartDimensionTabletUI`
 *      經由 `CadNumericKeypad` 輸入，並斷言 `tracker.keypadCount >= 10`。
 * 4. 所有關鍵假手指截圖與匯出 STEP 一律寫入 `test-results/tablet-301/landscape/`。
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect, type Locator, type Page } from '@playwright/test';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  moveSketch2D,
  clickWorld3D,
  orbitViewportUI,
  sketch2DToCanvasScreen,
  world3DToCanvasScreen,
  getSolidHealthSnapshot,
  setStandardViewUI,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  type Point2D,
  type Point3D,
} from '../helpers/fullUiCadHelper';
import { measureGroundTruthStepNode } from '../helpers/stepTruthNode';
import {
  assertTabletShellReady,
  captureFingerScreenshot,
  captureLocatorTapWithFinger,
  clearVirtualFingers,
  clickSketch2DWithFinger,
  closeTabletDrawer,
  confirmSketchTabletUI,
  createKeypadTracker,
  enterSketchOnPlaneTabletUI,
  exerciseTabletTouchNavigation,
  fillTabletNumberInput,
  finishSketchToolTabletUI,
  fitSketchPointsInTabletViewport,
  openFeatureFromRibbonTabletUI,
  openTabletDrawer,
  pick3DPointAvoidingDrawerTabletUI,
  placeSmartDimensionTabletUI,
  selectSketchToolTabletUI,
  showVirtualFingers,
  type FingerScreenshotHook,
  type TabletKeypadTracker,
  type TabletRibbonTabName,
} from './helpers/tabletExamHelper';

const TABLET_301_OUT_DIR = 'test-results/tablet-301/landscape';

type SketchRelationLabel =
  | '水平'
  | '垂直'
  | '重合'
  | '平行'
  | '共線'
  | '正交'
  | '相切'
  | '同心'
  | '等長'
  | '等半徑'
  | '點在曲線上'
  | '中點'
  | '對稱'
  | '固定';

const screen3D = (page: Page, pt: Point3D) => world3DToCanvasScreen(page, pt.x, pt.y, pt.z);

// ---------------------------------------------------------------------------
// 301-1 精確工程常數（與桌機版基準 exam-301-1-faucet-handle.spec.ts 100% 一致）
// ---------------------------------------------------------------------------
const X_ARC_CENTER = -26 + Math.sqrt(210 * 210 - 184 * 184); // ≈ 75.212647427
const Y_ARC_CENTER = -164;
const X_PATH_RIGHT = 100;
const Y_PATH_RIGHT =
  Y_ARC_CENTER + Math.sqrt(210 * 210 - (X_PATH_RIGHT - X_ARC_CENTER) ** 2); // ≈ 44.531592
const X_NECK_TANGENT = Math.sqrt(26 * 26 - 20 * 20); // ≈ 16.6132477
const X_TIP_CORNER = -10 + Math.sqrt(100 * 100 - 12.5 * 12.5); // ≈ 89.2156742

function arcMidpoint(
  cx: number,
  cy: number,
  r: number,
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  ccw = true
): Point2D {
  const a0 = Math.atan2(sy - cy, sx - cx);
  let a1 = Math.atan2(ey - cy, ex - cx);
  if (ccw) {
    while (a1 <= a0) a1 += Math.PI * 2;
  } else {
    while (a1 >= a0) a1 -= Math.PI * 2;
  }
  const mid = 0.5 * (a0 + a1);
  return { x: cx + r * Math.cos(mid), y: cy + r * Math.sin(mid) };
}

function sortedSpansOf(
  bb: { min: Point3D; max: Point3D } | null
): [number, number, number] {
  if (!bb) throw new Error('boundingBox is null');
  const s = [
    bb.max.x - bb.min.x,
    bb.max.y - bb.min.y,
    bb.max.z - bb.min.z,
  ].sort((a, b) => a - b);
  return [s[0], s[1], s[2]];
}

// ---------------------------------------------------------------------------
// 平板全 UI 操作共用輔助函式
// ---------------------------------------------------------------------------

async function getCanvasBox(page: Page) {
  const box = await page.locator('main canvas').first().boundingBox();
  if (!box) throw new Error('找不到 3D Canvas');
  return box;
}

async function getTabletDrawer(page: Page): Promise<Locator> {
  return page.getByTestId('tablet-left-drawer');
}

async function openFeatureFromTabTabletUI(
  page: Page,
  tabName: Exclude<TabletRibbonTabName, '草圖 (Sketch)'>,
  buttonLabel: string
): Promise<Locator> {
  return openFeatureFromRibbonTabletUI(page, tabName, buttonLabel);
}

async function confirmPropertyManagerTabletUI(page: Page): Promise<void> {
  const drawer = await openTabletDrawer(page);
  const confirmBtn = drawer.locator('button[title*="確認"]').first();
  await confirmBtn.scrollIntoViewIfNeeded();
  await expect(confirmBtn).toBeVisible({ timeout: 10_000 });
  await confirmBtn.click();
  await waitForCadAndSolverIdle(page, 90_000);
}

async function setDatumVisibilityUI(page: Page, visible: boolean): Promise<void> {
  const toggleBtn = page.locator('button[title*="隱藏/顯示項目"]');
  await toggleBtn.click();
  const menuPlaneBtn = page.getByRole('button', { name: '基準面 (Datum Planes)', exact: true });
  await expect(menuPlaneBtn).toBeVisible({ timeout: 5000 });
  const isChecked = await menuPlaneBtn.locator('svg').isVisible();
  if (isChecked !== visible) {
    await menuPlaneBtn.click();
  }
  await toggleBtn.click();
  await page.waitForTimeout(100);
}

async function zoomToFitUI(page: Page): Promise<void> {
  await page.locator('button[title*="整頁模式 / 最適大小"]').click();
  await waitForCameraStable(page);
}

async function setCheckboxByLabelText(
  drawer: Locator,
  textSubstr: string,
  checked: boolean
): Promise<void> {
  const cb = drawer
    .locator('label', { hasText: textSubstr })
    .locator('input[type="checkbox"]')
    .first();
  await cb.scrollIntoViewIfNeeded();
  await expect(cb).toBeVisible({ timeout: 5000 });
  if ((await cb.isChecked()) !== checked) {
    await cb.click();
  }
}

async function selectSketchInCurrentPM(drawer: Locator, sketchNamePrefix: string): Promise<void> {
  const sel = drawer.locator('select').first();
  await sel.scrollIntoViewIfNeeded();
  await expect(sel).toBeVisible({ timeout: 5000 });
  const optVal = await sel.evaluate((el, prefix) => {
    const select = el as HTMLSelectElement;
    const match = Array.from(select.options).find((o) => o.text.includes(prefix));
    return match ? match.value : '';
  }, sketchNamePrefix);
  expect(optVal, `找不到草圖選項 "${sketchNamePrefix}"`).not.toBe('');
  await sel.selectOption(optVal);
}

async function frameSketchBoxTabletUI(
  page: Page,
  minU: number,
  minV: number,
  maxU: number,
  maxV: number,
  extraPoints: readonly Point2D[] = [],
  fillOptions?: { minFillRatio?: number; maxFillRatio?: number }
): Promise<void> {
  const pts: Point2D[] = [
    { x: minU, y: minV },
    { x: maxU, y: minV },
    { x: maxU, y: maxV },
    { x: minU, y: maxV },
    ...extraPoints,
  ];
  await fitSketchPointsInTabletViewport(page, pts, {
    maxZoomSteps: 16,
    minFillRatio: fillOptions?.minFillRatio,
    maxFillRatio: fillOptions?.maxFillRatio,
  });
}

async function setConstructionModeTabletUI(page: Page, enabled: boolean): Promise<void> {
  const header = page.locator('header');
  const btn = header
    .locator('button')
    .filter({ has: page.locator('span', { hasText: /^建構線$/ }) })
    .first();
  await btn.scrollIntoViewIfNeeded();
  await expect(btn).toBeVisible({ timeout: 5000 });
  const isActive = await btn.evaluate((el) => el.className.includes('bg-blue-600'));
  if (isActive !== enabled) {
    await btn.click();
    await page.waitForTimeout(80);
  }
}

async function drawLineSegmentsTabletUI(
  page: Page,
  points: readonly Point2D[],
  close = false
): Promise<void> {
  await selectSketchToolTabletUI(page, '直線');
  for (let i = 0; i < points.length; i++) {
    await clickSketch2DWithFinger(page, points[i].x, points[i].y, i === 0 ? '直線起點' : '直線點');
  }
  if (close && points.length >= 2) {
    await clickSketch2DWithFinger(page, points[0].x, points[0].y, '封閉起點');
  }
  await finishSketchToolTabletUI(page);
}

async function drawThreePointArcTabletUI(
  page: Page,
  start: Point2D,
  end: Point2D,
  midOnArc: Point2D
): Promise<void> {
  await selectSketchToolTabletUI(page, '三點定弧', '選擇圓弧類型');
  await clickSketch2DWithFinger(page, start.x, start.y, '圓弧起點');
  await clickSketch2DWithFinger(page, end.x, end.y, '圓弧終點');
  await clickSketch2DWithFinger(page, midOnArc.x, midOnArc.y, '圓弧中點');
  await finishSketchToolTabletUI(page);
}

async function drawCenterPointArcTabletUI(
  page: Page,
  center: Point2D,
  start: Point2D,
  viaOnArc: Point2D,
  end: Point2D
): Promise<void> {
  await selectSketchToolTabletUI(page, '圓心起訖弧', '選擇圓弧類型');
  await clickSketch2DWithFinger(page, center.x, center.y, '圓弧圓心');
  await clickSketch2DWithFinger(page, start.x, start.y, '圓弧起點');
  await moveSketch2D(page, viaOnArc.x, viaOnArc.y);
  await clickSketch2DWithFinger(page, end.x, end.y, '圓弧終點');
  await finishSketchToolTabletUI(page);
}

/**
 * 平板專屬草圖幾何關係套用輔助器（切勿直接呼叫桌機 addSketchRelationViaUI！）：
 * 1. 先透過 SketchTouchActionBar 退回 SELECT 模式（不依賴鍵盤 Escape）。
 * 2. 在畫布上以假手指選取目標圖元（第 2 個起以 shift: true 多選）。
 * 3. 展開左側抽屜 -> 切到「屬性」頁籤 -> 點擊目標關係按鈕 -> 等待 idle。
 * 4. 於 finally 收合左側抽屜，確保後續草圖繪圖與智慧型尺寸不被遮擋。
 */
async function addSketchRelationTabletUI(
  page: Page,
  clickTargets2D: readonly Point2D[],
  relationLabel: SketchRelationLabel,
  screenshotHook?: FingerScreenshotHook
): Promise<void> {
  await finishSketchToolTabletUI(page);

  for (let i = 0; i < clickTargets2D.length; i++) {
    const pt = clickTargets2D[i];
    const scr = await sketch2DToCanvasScreen(page, pt.x, pt.y);
    try {
      await showVirtualFingers(page, [
        { x: scr.clientX, y: scr.clientY, label: `選取圖元 ${i + 1}`, angleDeg: -45 },
      ]);
      await clickSketch2D(page, pt.x, pt.y, { shift: i > 0 });
    } finally {
      await clearVirtualFingers(page);
    }
  }

  const drawer = await openTabletDrawer(page);
  try {
    const propTab = drawer.getByRole('button', { name: '屬性' });
    if (await propTab.isVisible()) {
      await propTab.click();
    }

    const relBtn = drawer.getByRole('button', { name: relationLabel, exact: true }).first();
    await relBtn.scrollIntoViewIfNeeded();
    await expect(relBtn).toBeEnabled({ timeout: 5000 });

    if (screenshotHook) {
      const { report } = await captureLocatorTapWithFinger(
        page,
        relBtn,
        screenshotHook.fileName,
        screenshotHook.subDir,
        screenshotHook.label ?? `套用${relationLabel}`
      );
      console.log(`[Finger Audit] ${screenshotHook.fileName}`, report);
    }

    const btnBox = await relBtn.boundingBox();
    if (btnBox) {
      await showVirtualFingers(page, [
        {
          x: btnBox.x + btnBox.width / 2,
          y: btnBox.y + btnBox.height / 2,
          label: `關係: ${relationLabel}`,
          angleDeg: -45,
        },
      ]);
    }
    await relBtn.click();
    await waitForCadAndSolverIdle(page);
  } finally {
    await clearVirtualFingers(page);
    await closeTabletDrawer(page);
  }
}

async function expectSketchEntityCount(
  page: Page,
  expectedCount: number,
  label: string
): Promise<void> {
  const summary = await page.evaluate(() => {
    const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
    return ents.map((e) => e.type);
  });
  console.log(`[Sketch ${label}] entities=${summary.length}`, JSON.stringify(summary));
  expect(summary.length, `草圖 ${label} 圖元數量異常`).toBe(expectedCount);
}

/**
 * 檢查目標直線是否已被 Auto-Constrain 自動加上 VERTICAL 約束；
 * 若已存在則跳過重複點擊「垂直」，避免觸發 PlaneGCS REDUNDANT VERTICAL / OVER_CONSTRAINED。
 */
async function ensureVerticalRelationTabletUI(
  page: Page,
  targetPt: Point2D,
  lineLabel: string
): Promise<void> {
  const existing = await page.evaluate((pt) => {
    const st = window.__test_bridge__?.useSketchStore.getState();
    if (!st) return { matchedId: null as string | null, alreadyVertical: false, dist: Infinity };
    let bestId: string | null = null;
    let bestDist = Infinity;
    for (const ent of Object.values(st.entities)) {
      if (ent.type !== 'LINE') continue;
      const dx = ent.end.x - ent.start.x;
      const dy = ent.end.y - ent.start.y;
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((pt.x - ent.start.x) * dx + (pt.y - ent.start.y) * dy) / lenSq)) : 0;
      const px = ent.start.x + t * dx;
      const py = ent.start.y + t * dy;
      const d = Math.hypot(pt.x - px, pt.y - py);
      if (d < bestDist) {
        bestDist = d;
        bestId = ent.id;
      }
    }
    if (!bestId) return { matchedId: null as string | null, alreadyVertical: false, dist: bestDist };
    const alreadyVertical = Object.values(st.constraints).some(
      (c) => c.type === 'VERTICAL' && c.targets.some((t) => t.entityId === bestId)
    );
    return { matchedId: bestId, alreadyVertical, dist: bestDist };
  }, targetPt);

  if (existing.matchedId && existing.alreadyVertical) {
    console.log(
      `[Sketch Debug] 跳過重複「垂直」約束 (${lineLabel} -> ${existing.matchedId}, dist=${existing.dist.toFixed(4)}mm)`
    );
    return;
  }
  await addSketchRelationTabletUI(page, [targetPt], '垂直');
}

/**
 * 印出當前草圖的求解狀態、DOF、衝突/冗餘約束與精確幾何座標（6 位小數，便於比對無頭基準 < 1e-3 mm）
 */
async function logSketchDebug(page: Page, label: string): Promise<void> {
  const dump = await page.evaluate(() => {
    const st = window.__test_bridge__?.useSketchStore.getState();
    if (!st) return null;
    const fmt = (n: number): number => Number(n.toFixed(6));
    const entities = Object.values(st.entities).map((e) => {
      if (e.type === 'ARC') {
        const start = {
          x: fmt(e.center.x + e.radius * Math.cos(e.startAngle)),
          y: fmt(e.center.y + e.radius * Math.sin(e.startAngle)),
        };
        const end = {
          x: fmt(e.center.x + e.radius * Math.cos(e.endAngle)),
          y: fmt(e.center.y + e.radius * Math.sin(e.endAngle)),
        };
        return {
          id: e.id,
          type: e.type,
          center: { x: fmt(e.center.x), y: fmt(e.center.y) },
          radius: fmt(e.radius),
          start,
          end,
        };
      }
      if (e.type === 'CIRCLE') {
        return {
          id: e.id,
          type: e.type,
          center: { x: fmt(e.center.x), y: fmt(e.center.y) },
          radius: fmt(e.radius),
        };
      }
      if (e.type === 'LINE') {
        return {
          id: e.id,
          type: e.type,
          start: { x: fmt(e.start.x), y: fmt(e.start.y) },
          end: { x: fmt(e.end.x), y: fmt(e.end.y) },
        };
      }
      return { id: e.id, type: e.type };
    });
    const constraints = Object.values(st.constraints).map((c) => ({
      id: c.id,
      type: c.type,
      value: c.value !== undefined ? fmt(c.value) : undefined,
      targets: c.targets.map((t) => `${t.entityId}${t.subIndex !== undefined ? `[${t.subIndex}]` : ''}`),
    }));
    const conflicting = st.conflictingConstraintIds.map((id) => {
      const c = st.constraints[id];
      return c ? `${id}:${c.type}` : id;
    });
    const redundant = st.redundantConstraintIds.map((id) => {
      const c = st.constraints[id];
      return c ? `${id}:${c.type}` : id;
    });
    return {
      solverStatus: st.solverStatus,
      dof: st.dof,
      conflicting,
      redundant,
      entities,
      constraints,
    };
  });
  console.log(`[Sketch Debug ${label}]`, JSON.stringify(dump));
}

async function assertSketchFullyConstrained(page: Page, label: string): Promise<void> {
  const status = await page.evaluate(() => {
    const st = window.__test_bridge__?.useSketchStore.getState();
    if (!st) return null;
    return {
      solverStatus: st.solverStatus,
      dof: st.dof,
      conflicting: st.conflictingConstraintIds,
      redundant: st.redundantConstraintIds,
    };
  });
  expect(status, `${label} 無法讀取草圖求解狀態`).not.toBeNull();
  expect(status!.conflicting, `${label} 不可有衝突約束`).toEqual([]);
  expect(status!.redundant, `${label} 不可有冗餘/過度定義約束`).toEqual([]);
  expect(status!.dof, `${label} 自由度 DOF 必須為 0`).toBe(0);
}

const TOP_VAR_EDGE_FILTER_BODY = `e => {
  if (e.isStraightY || e.max.y <= 24 || Math.hypot(e.mid.x, e.mid.z) <= 24) return false;
  const yTop = (x, z) =>
    46 -
    (210 - Math.sqrt(Math.max(0, 210 * 210 - (x - 75.2126474) * (x - 75.2126474)))) -
    (100 - Math.sqrt(Math.max(0, 100 * 100 - z * z)));
  return (
    Math.abs(e.mid.y - yTop(e.mid.x, e.mid.z)) < 1.2 &&
    Math.abs(e.start.y - yTop(e.start.x, e.start.z)) < 1.2 &&
    Math.abs(e.end.y - yTop(e.end.x, e.end.z)) < 1.2
  );
}`;

async function logTopVarEdgesDebug(page: Page, stepName: string): Promise<void> {
  const edges = await findSolidEdgesInMesh(page, TOP_VAR_EDGE_FILTER_BODY);
  console.log(
    `[TopVarEdges Debug ${stepName}] count=${edges.length}`,
    JSON.stringify(
      edges.map((e) => ({
        idx: e.localIndex,
        len: e.edgeTotalLength !== undefined ? +e.edgeTotalLength.toFixed(2) : undefined,
        mid: e.edgeMid
          ? { x: +e.edgeMid.x.toFixed(2), y: +e.edgeMid.y.toFixed(2), z: +e.edgeMid.z.toFixed(2) }
          : undefined,
        start: e.edgeStart
          ? { x: +e.edgeStart.x.toFixed(2), z: +e.edgeStart.z.toFixed(2) }
          : undefined,
        end: e.edgeEnd
          ? { x: +e.edgeEnd.x.toFixed(2), z: +e.edgeEnd.z.toFixed(2) }
          : undefined,
      }))
    )
  );
}

async function drawCircleWithDiaTabletUI(
  page: Page,
  diameter: number,
  labelOffset: Point2D,
  tracker: TabletKeypadTracker
): Promise<void> {
  const r = diameter / 2;
  await frameSketchBoxTabletUI(page, -r * 1.8, -r * 1.8, r * 1.8, r * 1.8, [labelOffset]);
  await selectSketchToolTabletUI(page, '圓形');
  await clickSketch2DWithFinger(page, 0, 0, '圓心');
  await clickSketch2DWithFinger(page, r, 0, '圓周點');
  await finishSketchToolTabletUI(page);
  await placeSmartDimensionTabletUI(page, [{ x: r, y: 0 }], labelOffset, String(diameter), tracker);
}

/**
 * 閉環軌道旋轉：依據相機局部正交基與目標方向投影閉環旋轉 OrbitControls
 */
async function orbitToDirUI(
  page: Page,
  targetDir: Point3D,
  targetCenter?: Point3D
): Promise<void> {
  const len = Math.hypot(targetDir.x, targetDir.y, targetDir.z) || 1;
  const tx = targetDir.x / len;
  const ty = targetDir.y / len;
  const tz = targetDir.z / len;

  for (let step = 0; step < 18; step++) {
    const camBasis = await page.evaluate(() => {
      const vc = window.__test_bridge__?.viewportController;
      if (!vc) return null;
      const cam = vc.activeCamera;
      cam.updateMatrixWorld();
      const m = cam.matrixWorld.elements;
      return {
        right: { x: m[0], y: m[1], z: m[2] },
        up: { x: m[4], y: m[5], z: m[6] },
        zAxis: { x: m[8], y: m[9], z: m[10] },
        orbitSpeed: vc.orbitSpeed || 0.005,
      };
    });
    if (!camBasis) break;

    const dotZ =
      tx * camBasis.zAxis.x + ty * camBasis.zAxis.y + tz * camBasis.zAxis.z;
    if (dotZ > 0.99) break;

    const tRight =
      tx * camBasis.right.x + ty * camBasis.right.y + tz * camBasis.right.z;
    const tUp = tx * camBasis.up.x + ty * camBasis.up.y + tz * camBasis.up.z;

    const yawNeeded = Math.atan2(tRight, dotZ);
    const pitchNeeded = Math.atan2(tUp, Math.hypot(tRight, dotZ));

    const clampDrag = (v: number, lim = 220) => Math.max(-lim, Math.min(lim, v));
    const dragX = clampDrag(-yawNeeded / camBasis.orbitSpeed);
    const dragY = clampDrag(pitchNeeded / camBasis.orbitSpeed);
    if (Math.abs(dragX) < 2 && Math.abs(dragY) < 2) break;

    await orbitViewportUI(page, dragX, dragY);
  }

  if (targetCenter) {
    const scr = await screen3D(page, targetCenter);
    const box = await getCanvasBox(page);
    if (
      scr.canvasRelX < box.width * 0.08 ||
      scr.canvasRelX > box.width * 0.92 ||
      scr.canvasRelY < box.height * 0.08 ||
      scr.canvasRelY > box.height * 0.92
    ) {
      await zoomToFitUI(page);
    }
  }
}

// ---------------------------------------------------------------------------
// 唯讀網格幾何查表與平板 3D 滑鼠選取器（僅讀 meshPayloads / selectedSubShapes，零寫入）
// ---------------------------------------------------------------------------

interface PickCandidate {
  localIndex: number;
  pts: Point3D[];
  edgeStart?: Point3D;
  edgeEnd?: Point3D;
  edgeMid?: Point3D;
  edgeCumLengths?: number[];
  edgeTotalLength?: number;
  edgePolyline?: Point3D[];
}

interface Pick3DVisualOptions {
  label?: string;
  screenshotFileName?: string;
}

/**
 * 從當前唯一可見 SOLID meshPayloads 依規則篩選候選 FACE
 */
async function findSolidFacesInMesh(
  page: Page,
  filterFnBody: string,
  triFilterBody?: string
): Promise<PickCandidate[]> {
  return page.evaluate(
    ({ fnStr, triStr }) => {
      const cad = window.__test_bridge__?.useCadStore.getState();
      const doc = cad?.document;
      const payloads = (cad?.meshPayloads ?? []).filter(
        (p) => p.bodyKind !== 'SURFACE' && p.bodyKind !== 'CURVE' && p.facePositions.length > 0
      );
      const activeBody = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
      const tipId = activeBody?.tipFeatureId;
      const solidPayload =
        payloads.find((p) => p.featureId === tipId) ?? payloads[payloads.length - 1];
      if (!solidPayload) return [];

      const predicate = new Function(
        'info',
        `return (${fnStr})(info);`
      ) as (info: {
        localIndex: number;
        min: Point3D;
        max: Point3D;
        centroid: Point3D;
        avgNormal: Point3D;
        area: number;
      }) => boolean;

      const triPredicate = triStr
        ? (new Function(
            't',
            `return (${triStr})(t);`
          ) as (t: { area: number; center: Point3D; normal: Point3D }) => boolean)
        : null;

      const pos = solidPayload.facePositions;
      const norm = solidPayload.faceNormals;
      const idx = solidPayload.faceIndices;
      const fid = solidPayload.faceIdMap;

      interface FaceAcc {
        min: Point3D;
        max: Point3D;
        areaSum: number;
        cxSum: number;
        cySum: number;
        czSum: number;
        nxSum: number;
        nySum: number;
        nzSum: number;
        tris: Array<{ area: number; center: Point3D; normal: Point3D }>;
      }
      const map = new Map<number, FaceAcc>();

      for (let t = 0; t < fid.length; t++) {
        const fIdx = fid[t];
        const i0 = idx[t * 3];
        const i1 = idx[t * 3 + 1];
        const i2 = idx[t * 3 + 2];
        const x0 = pos[i0 * 3], y0 = pos[i0 * 3 + 1], z0 = pos[i0 * 3 + 2];
        const x1 = pos[i1 * 3], y1 = pos[i1 * 3 + 1], z1 = pos[i1 * 3 + 2];
        const x2 = pos[i2 * 3], y2 = pos[i2 * 3 + 1], z2 = pos[i2 * 3 + 2];
        const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
        const bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
        const cxp = ay * bz - az * by;
        const cyp = az * bx - ax * bz;
        const czp = ax * by - ay * bx;
        const area = 0.5 * Math.hypot(cxp, cyp, czp);
        if (area < 1e-8) continue;

        const tnx = (norm[i0 * 3] + norm[i1 * 3] + norm[i2 * 3]) / 3;
        const tny = (norm[i0 * 3 + 1] + norm[i1 * 3 + 1] + norm[i2 * 3 + 1]) / 3;
        const tnz = (norm[i0 * 3 + 2] + norm[i1 * 3 + 2] + norm[i2 * 3 + 2]) / 3;
        const nl = Math.hypot(tnx, tny, tnz) || 1;
        const center = { x: (x0 + x1 + x2) / 3, y: (y0 + y1 + y2) / 3, z: (z0 + z1 + z2) / 3 };
        const normal = { x: tnx / nl, y: tny / nl, z: tnz / nl };

        let acc = map.get(fIdx);
        if (!acc) {
          acc = {
            min: { x: Math.min(x0, x1, x2), y: Math.min(y0, y1, y2), z: Math.min(z0, z1, z2) },
            max: { x: Math.max(x0, x1, x2), y: Math.max(y0, y1, y2), z: Math.max(z0, z1, z2) },
            areaSum: 0,
            cxSum: 0,
            cySum: 0,
            czSum: 0,
            nxSum: 0,
            nySum: 0,
            nzSum: 0,
            tris: [],
          };
          map.set(fIdx, acc);
        } else {
          acc.min.x = Math.min(acc.min.x, x0, x1, x2);
          acc.min.y = Math.min(acc.min.y, y0, y1, y2);
          acc.min.z = Math.min(acc.min.z, z0, z1, z2);
          acc.max.x = Math.max(acc.max.x, x0, x1, x2);
          acc.max.y = Math.max(acc.max.y, y0, y1, y2);
          acc.max.z = Math.max(acc.max.z, z0, z1, z2);
        }
        acc.areaSum += area;
        acc.cxSum += center.x * area;
        acc.cySum += center.y * area;
        acc.czSum += center.z * area;
        acc.nxSum += normal.x * area;
        acc.nySum += normal.y * area;
        acc.nzSum += normal.z * area;
        acc.tris.push({ area, center, normal });
      }

      const out: PickCandidate[] = [];
      for (const [fIdx, acc] of map.entries()) {
        const centroid = {
          x: acc.cxSum / acc.areaSum,
          y: acc.cySum / acc.areaSum,
          z: acc.czSum / acc.areaSum,
        };
        const nl = Math.hypot(acc.nxSum, acc.nySum, acc.nzSum) || 1;
        const avgNormal = { x: acc.nxSum / nl, y: acc.nySum / nl, z: acc.nzSum / nl };
        if (
          !predicate({
            localIndex: fIdx,
            min: acc.min,
            max: acc.max,
            centroid,
            avgNormal,
            area: acc.areaSum,
          })
        ) {
          continue;
        }
        const matchedTris = triPredicate ? acc.tris.filter(triPredicate) : acc.tris;
        if (triPredicate && matchedTris.length === 0) {
          continue;
        }
        const sortedTris = [...matchedTris].sort((a, b) => b.area - a.area);
        const step = Math.max(1, Math.floor(sortedTris.length / 8));
        const pts: Point3D[] = [];
        for (let i = 0; i < sortedTris.length && pts.length < 8; i += step) {
          pts.push(sortedTris[i].center);
        }
        out.push({ localIndex: fIdx, pts });
      }
      return out;
    },
    { fnStr: filterFnBody, triStr: triFilterBody ?? '' }
  );
}

/**
 * 從當前唯一可見 SOLID meshPayloads 依規則篩選候選 EDGE，並回傳等距弧長採樣點擊點與曲線端點
 */
async function findSolidEdgesInMesh(
  page: Page,
  filterFnBody: string
): Promise<PickCandidate[]> {
  return page.evaluate((fnStr) => {
    const cad = window.__test_bridge__?.useCadStore.getState();
    const doc = cad?.document;
    const payloads = (cad?.meshPayloads ?? []).filter(
      (p) => p.bodyKind !== 'SURFACE' && p.bodyKind !== 'CURVE' && p.edgePositions.length > 0
    );
    const activeBody = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
    const tipId = activeBody?.tipFeatureId;
    const solidPayload =
      payloads.find((p) => p.featureId === tipId) ?? payloads[payloads.length - 1];
    if (!solidPayload) return [];

    const predicate = new Function(
      'info',
      `return (${fnStr})(info);`
    ) as (info: {
      localIndex: number;
      min: Point3D;
      max: Point3D;
      start: Point3D;
      end: Point3D;
      mid: Point3D;
      length: number;
      isStraightY: boolean;
    }) => boolean;

    const pos = solidPayload.edgePositions;
    const eid = solidPayload.edgeIdMap;

    const segsByEdge = new Map<number, Array<[Point3D, Point3D]>>();
    for (let s = 0; s < eid.length; s++) {
      const eIdx = eid[s];
      const b0 = s * 6;
      const p0 = { x: pos[b0], y: pos[b0 + 1], z: pos[b0 + 2] };
      const p1 = { x: pos[b0 + 3], y: pos[b0 + 4], z: pos[b0 + 5] };
      let list = segsByEdge.get(eIdx);
      if (!list) {
        list = [];
        segsByEdge.set(eIdx, list);
      }
      list.push([p0, p1]);
    }

    const distSq = (a: Point3D, b: Point3D) =>
      (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;
    const dist = (a: Point3D, b: Point3D) => Math.sqrt(distSq(a, b));

    const out: PickCandidate[] = [];
    for (const [eIdx, segs] of segsByEdge.entries()) {
      if (segs.length === 0) continue;
      const poly: Point3D[] = [segs[0][0], segs[0][1]];
      for (let i = 1; i < segs.length; i++) {
        const last = poly[poly.length - 1];
        if (distSq(last, segs[i][0]) < 1e-6) {
          poly.push(segs[i][1]);
        } else if (distSq(last, segs[i][1]) < 1e-6) {
          poly.push(segs[i][0]);
        } else {
          poly.push(segs[i][0], segs[i][1]);
        }
      }

      const cum: number[] = [0];
      let total = 0;
      const min = { x: Infinity, y: Infinity, z: Infinity };
      const max = { x: -Infinity, y: -Infinity, z: -Infinity };
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i];
        min.x = Math.min(min.x, p.x);
        min.y = Math.min(min.y, p.y);
        min.z = Math.min(min.z, p.z);
        max.x = Math.max(max.x, p.x);
        max.y = Math.max(max.y, p.y);
        max.z = Math.max(max.z, p.z);
        if (i > 0) {
          total += dist(poly[i - 1], poly[i]);
          cum.push(total);
        }
      }

      const interp = (u: number): Point3D => {
        const tgt = Math.max(0, Math.min(1, u)) * total;
        for (let i = 1; i < cum.length; i++) {
          if (tgt <= cum[i] || i === cum.length - 1) {
            const len = cum[i] - cum[i - 1];
            const t = len > 1e-9 ? (tgt - cum[i - 1]) / len : 0;
            return {
              x: poly[i - 1].x + (poly[i].x - poly[i - 1].x) * t,
              y: poly[i - 1].y + (poly[i].y - poly[i - 1].y) * t,
              z: poly[i - 1].z + (poly[i].z - poly[i - 1].z) * t,
            };
          }
        }
        return poly[0];
      };

      const start = poly[0];
      const end = poly[poly.length - 1];
      const mid = interp(0.5);
      const isStraightY =
        max.x - min.x < 0.2 && max.z - min.z < 0.2 && max.y - min.y > 3.0;

      if (
        !predicate({
          localIndex: eIdx,
          min,
          max,
          start,
          end,
          mid,
          length: total,
          isStraightY,
        })
      ) {
        continue;
      }

      const sampleUs = [0.5, 0.35, 0.65, 0.22, 0.78, 0.12, 0.88];
      out.push({
        localIndex: eIdx,
        pts: sampleUs.map(interp),
        edgeStart: start,
        edgeEnd: end,
        edgeMid: mid,
        edgeCumLengths: cum,
        edgeTotalLength: total,
        edgePolyline: poly,
      });
    }
    return out;
  }, filterFnBody);
}

/**
 * 平板 3D 表面選取器：將目標點投影至螢幕座標，透過 `pick3DPointAvoidingDrawerTabletUI`
 * 避開 320px 左側抽屜，並於點擊前顯示右手 -45° 假手指（可選拍下關鍵截圖）。
 */
async function pick3DFaceTabletUI(
  page: Page,
  candidate: PickCandidate,
  mode: 'SINGLE_BADGE' | 'MULTI_SELECT',
  options?: Pick3DVisualOptions
): Promise<void> {
  const beforeRefs = await page.evaluate(() =>
    (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? []).map(
      (s) => `${s.subType}:${s.localIndex}`
    )
  );
  const targetKey = `FACE:${candidate.localIndex}`;
  if (mode === 'MULTI_SELECT' && beforeRefs.includes(targetKey)) return;

  const useShift = mode === 'MULTI_SELECT' && beforeRefs.length > 0;
  let capturedShot = false;

  const tryPickPoint = async (pt: Point3D): Promise<boolean> => {
    const scr = await screen3D(page, pt);
    await pick3DPointAvoidingDrawerTabletUI(
      page,
      { x: scr.clientX, y: scr.clientY },
      async () => {
        const curScr = await screen3D(page, pt);
        const label = options?.label ?? `3D 選面 <${candidate.localIndex}>`;
        if (options?.screenshotFileName && !capturedShot) {
          capturedShot = true;
          const { report } = await captureFingerScreenshot(
            page,
            [{ x: curScr.clientX, y: curScr.clientY, label, angleDeg: -45 }],
            options.screenshotFileName,
            TABLET_301_OUT_DIR
          );
          console.log(`[Finger Audit] ${options.screenshotFileName}`, report);
        }
        try {
          await showVirtualFingers(page, [
            { x: curScr.clientX, y: curScr.clientY, label, angleDeg: -45 },
          ]);
          await clickWorld3D(page, pt.x, pt.y, pt.z, useShift ? { shift: true } : undefined);
        } finally {
          await clearVirtualFingers(page);
        }
      }
    );
    await page.waitForTimeout(120);

    return page.evaluate(
      ({ idx, strictLast }) => {
        const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
        const has = subs.some((s) => s.subType === 'FACE' && s.localIndex === idx);
        if (!strictLast) return has;
        const last = subs[subs.length - 1];
        return has && last?.localIndex === idx;
      },
      { idx: candidate.localIndex, strictLast: true }
    );
  };

  const box = await getCanvasBox(page);
  for (const pt of candidate.pts) {
    const scr = await screen3D(page, pt);
    if (
      scr.canvasRelX < 12 ||
      scr.canvasRelX > box.width - 12 ||
      scr.canvasRelY < 12 ||
      scr.canvasRelY > box.height - 12
    ) {
      continue;
    }
    if (await tryPickPoint(pt)) return;
  }

  // Fallback：小角度微微偏轉視角後再嘗試一次
  await orbitViewportUI(page, 45, -25);
  for (const pt of candidate.pts.slice(0, 4)) {
    const scr = await screen3D(page, pt);
    await pick3DPointAvoidingDrawerTabletUI(
      page,
      { x: scr.clientX, y: scr.clientY },
      async () => {
        const curScr = await screen3D(page, pt);
        const label = options?.label ?? `3D 選面 <${candidate.localIndex}>`;
        try {
          await showVirtualFingers(page, [
            { x: curScr.clientX, y: curScr.clientY, label, angleDeg: -45 },
          ]);
          await clickWorld3D(page, pt.x, pt.y, pt.z, useShift ? { shift: true } : undefined);
        } finally {
          await clearVirtualFingers(page);
        }
      }
    );
    await page.waitForTimeout(120);
    const ok = await page.evaluate((idx) => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      return subs.some((s) => s.subType === 'FACE' && s.localIndex === idx);
    }, candidate.localIndex);
    if (ok) return;
  }

  throw new Error(`無法於 3D 視埠點選目標表面 FACE <${candidate.localIndex}>`);
}

/**
 * 平板 3D 邊線選取器：將目標邊線採樣點投影至螢幕座標，透過 `pick3DPointAvoidingDrawerTabletUI`
 * 避開 320px 左側抽屜，並於點擊前顯示右手 -45° 假手指（可選於首次點擊時拍下截圖）。
 */
async function pick3DEdgesTabletUI(
  page: Page,
  candidates: readonly PickCandidate[],
  altOrbitDirs?: readonly Point3D[],
  options?: Pick3DVisualOptions
): Promise<void> {
  const wantedSet = new Set(candidates.map((c) => c.localIndex));
  let capturedShot = false;

  const clickEdgePointAvoidingDrawer = async (
    pt: Point3D,
    edgeIdx: number
  ): Promise<void> => {
    const scr = await screen3D(page, pt);
    await pick3DPointAvoidingDrawerTabletUI(
      page,
      { x: scr.clientX, y: scr.clientY },
      async () => {
        const curScr = await screen3D(page, pt);
        const label = options?.label ?? `3D 選邊 <${edgeIdx}>`;
        if (options?.screenshotFileName && !capturedShot) {
          capturedShot = true;
          const { report } = await captureFingerScreenshot(
            page,
            [{ x: curScr.clientX, y: curScr.clientY, label, angleDeg: -45 }],
            options.screenshotFileName,
            TABLET_301_OUT_DIR
          );
          console.log(`[Finger Audit] ${options.screenshotFileName}`, report);
        }
        try {
          await showVirtualFingers(page, [
            { x: curScr.clientX, y: curScr.clientY, label, angleDeg: -45 },
          ]);
          await clickWorld3D(page, pt.x, pt.y, pt.z);
        } finally {
          await clearVirtualFingers(page);
        }
      }
    );
  };

  for (const edge of candidates) {
    const alreadyPicked = await page.evaluate((idx) => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      return subs.some((s) => s.subType === 'EDGE' && s.localIndex === idx);
    }, edge.localIndex);
    if (alreadyPicked) continue;

    let picked = false;
    const tryClickSamples = async (): Promise<boolean> => {
      const box = await getCanvasBox(page);
      for (const pt of edge.pts) {
        const scr = await screen3D(page, pt);
        if (
          scr.canvasRelX < 10 ||
          scr.canvasRelX > box.width - 10 ||
          scr.canvasRelY < 10 ||
          scr.canvasRelY > box.height - 10
        ) {
          continue;
        }
        const beforeIndices = await page.evaluate(() =>
          (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [])
            .filter((s) => s.subType === 'EDGE')
            .map((s) => s.localIndex)
        );
        await clickEdgePointAvoidingDrawer(pt, edge.localIndex);
        await page.waitForTimeout(100);
        const afterIndices = await page.evaluate(() =>
          (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [])
            .filter((s) => s.subType === 'EDGE')
            .map((s) => s.localIndex)
        );

        // 若誤擊其他已選邊線造成反選，立刻補點一次復原並換下一個採樣點
        if (beforeIndices.some((b) => !afterIndices.includes(b))) {
          await clickEdgePointAvoidingDrawer(pt, edge.localIndex);
          await page.waitForTimeout(80);
          continue;
        }

        // 若誤選非目標邊線，透過左側抽屜 PropertyManager 清單的「移除此項目」按鈕剔除
        for (const idx of afterIndices) {
          if (!beforeIndices.includes(idx) && idx !== edge.localIndex && !wantedSet.has(idx)) {
            const drawer = await openTabletDrawer(page);
            const removeBtn = drawer
              .locator('span', { hasText: new RegExp(`^邊線 <${idx}>$`) })
              .locator('..')
              .locator('button[title="移除此項目"]');
            if ((await removeBtn.count()) > 0) {
              await removeBtn.first().scrollIntoViewIfNeeded();
              await removeBtn.first().click();
              await page.waitForTimeout(60);
            }
          }
        }

        const nowHas = await page.evaluate((idx) => {
          const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
          return subs.some((s) => s.subType === 'EDGE' && s.localIndex === idx);
        }, edge.localIndex);
        if (nowHas) return true;
      }
      return false;
    };

    picked = await tryClickSamples();
    if (!picked && altOrbitDirs) {
      for (const dir of altOrbitDirs) {
        await orbitToDirUI(page, dir, edge.edgeMid);
        picked = await tryClickSamples();
        if (picked) break;
      }
    }
    if (!picked) {
      // 微調放大再嘗試一次
      const box = await getCanvasBox(page);
      if (edge.edgeMid) {
        const scr = await screen3D(page, edge.edgeMid);
        const ax = Math.max(box.x + 20, Math.min(box.x + box.width - 20, scr.clientX));
        const ay = Math.max(box.y + 20, Math.min(box.y + box.height - 20, scr.clientY));
        await page.mouse.move(ax, ay);
        await page.mouse.wheel(0, 260);
        await waitForCameraStable(page, 80);
      }
      picked = await tryClickSamples();
    }

    expect(
      picked,
      `無法在 3D 視埠選中邊線 EDGE <${edge.localIndex}> mid=${JSON.stringify(edge.edgeMid)}`
    ).toBe(true);
  }
}

function interpPolylineAtU(poly: Point3D[], cum: number[], total: number, u: number): Point3D {
  const tgt = Math.max(0, Math.min(1, u)) * total;
  for (let i = 1; i < cum.length; i++) {
    if (tgt <= cum[i] || i === cum.length - 1) {
      const len = cum[i] - cum[i - 1];
      const t = len > 1e-9 ? (tgt - cum[i - 1]) / len : 0;
      return {
        x: poly[i - 1].x + (poly[i].x - poly[i - 1].x) * t,
        y: poly[i - 1].y + (poly[i].y - poly[i - 1].y) * t,
        z: poly[i - 1].z + (poly[i].z - poly[i - 1].z) * t,
      };
    }
  }
  return poly[0];
}

// ---------------------------------------------------------------------------
// 雙重驗收主測試：301-1 水龍頭把手（橫向平板全 UI 建構 -> 雙重 STEP 驗收）
// ---------------------------------------------------------------------------
test.describe('Tablet Exam 15200-1060301 1/3 (水龍頭把手) — 橫向平板全 UI 模擬與雙重 STEP 驗收', () => {
  test('100% 平板全 UI 建構 Stage 1 -> Stage 2 -> Stage 3 + 假手指稽核 + 雙重 STEP 驗收閘門', async ({
    page,
    context,
  }, testInfo) => {
    test.skip(
      testInfo.project.name === 'tablet-portrait',
      '301-1 重型考題僅於 tablet-landscape 執行，直向已由 308-2 覆蓋'
    );
    test.setTimeout(300_000);
    page.setDefaultTimeout(20_000);

    const truth1Path = path.resolve(process.cwd(), 'e2e/fixtures/301-1-1.stp');
    const truth2Path = path.resolve(process.cwd(), 'e2e/fixtures/301-1-2.stp');
    const truth3Path = path.resolve(process.cwd(), 'e2e/fixtures/301-1-3.stp');

    const [truth1, truth2, truth3] = await Promise.all([
      measureGroundTruthStepNode(truth1Path),
      measureGroundTruthStepNode(truth2Path),
      measureGroundTruthStepNode(truth3Path),
    ]);
    console.log(
      `[Truth] S1 vol=${truth1.volume.toFixed(2)} (${truth1.report.faces}F), S2 vol=${truth2.volume.toFixed(2)} (${truth2.report.faces}F), S3 vol=${truth3.volume.toFixed(2)} (${truth3.report.faces}F)`
    );

    const monitor = attachCadErrorMonitor(page);
    const tracker = createKeypadTracker();

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30_000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30_000 });
    await waitForCadAndSolverIdle(page, 30_000);

    const layoutMode = await assertTabletShellReady(page);
    console.log('[Tablet 301-1 LayoutMode]', layoutMode);

    const header = page.locator('header');

    // =========================================================================
    // STAGE 1: 301-1-1（雙向掃出蓋 + 輪廓交集）
    // =========================================================================

    // 1.1 草圖1（前基準面）：R210 頂拱路徑弧（補齊 R210 + 左右端點 X/Y 約束確保 DOF=0，消除自由度漂移）
    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await frameSketchBoxTabletUI(
      page,
      -40,
      -10,
      118,
      58,
      [
        { x: X_PATH_RIGHT, y: Y_PATH_RIGHT },
        { x: -26, y: 20 },
        { x: X_ARC_CENTER, y: 46 },
        { x: X_ARC_CENTER, y: 54 },
        { x: -35, y: 10 },
        { x: 50, y: -6 },
        { x: 112, y: 22 },
      ],
      { minFillRatio: 0.45, maxFillRatio: 0.72 }
    );
    await drawThreePointArcTabletUI(
      page,
      { x: X_PATH_RIGHT, y: Y_PATH_RIGHT },
      { x: -26, y: 20 },
      { x: X_ARC_CENTER, y: 46 }
    );
    await placeSmartDimensionTabletUI(
      page,
      [{ x: X_ARC_CENTER, y: 46 }],
      { x: X_ARC_CENTER, y: 54 },
      '210',
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: -26, y: 20 },
      ],
      { x: -13, y: -4 },
      '26',
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: -26, y: 20 },
      ],
      { x: -35, y: 10 },
      '20',
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: X_PATH_RIGHT, y: Y_PATH_RIGHT },
      ],
      { x: 50, y: -6 },
      String(X_PATH_RIGHT),
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: X_PATH_RIGHT, y: Y_PATH_RIGHT },
      ],
      { x: 112, y: 22 },
      Y_PATH_RIGHT.toFixed(8),
      tracker
    );
    await expectSketchEntityCount(page, 1, '草圖1-SweepPath');
    await logSketchDebug(page, '草圖1-SweepPath');
    await assertSketchFullyConstrained(page, '草圖1-SweepPath');
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    // 1.2 基準面4：對齊草圖1最高點 X（右基準面等距平移）
    const sk1PeakX = await page.evaluate((fallbackX) => {
      const feats =
        window.__test_bridge__?.useCadStore.getState().document?.bodies[0]?.features ?? [];
      const sk1 = feats.find((f) => f.type === 'SKETCH');
      if (sk1 && sk1.type === 'SKETCH') {
        const arc = Object.values(sk1.entities).find((e) => e.type === 'ARC');
        if (arc && arc.type === 'ARC') return arc.center.x;
      }
      return fallbackX;
    }, X_ARC_CENTER);
    const datum4Drawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '基準面');
    const refPlaneSel = datum4Drawer.getByLabel('第一參考平面');
    await refPlaneSel.scrollIntoViewIfNeeded();
    await refPlaneSel.selectOption('plane-right');
    await fillTabletNumberInput(
      page,
      datum4Drawer.getByTestId('datum-offset-input'),
      sk1PeakX.toFixed(9),
      tracker
    );
    const datum4Confirm = datum4Drawer.getByTestId('datum-confirm-btn');
    await datum4Confirm.scrollIntoViewIfNeeded();
    await datum4Confirm.click();
    await waitForCadAndSolverIdle(page);
    await monitor.assertClean();

    // 1.3 草圖2（基準面4）：R100 / R94 / 6mm 環形段封閉輪廓
    // 掃出毛胚半寬採 30 mm（總寬 60 mm > Ø52 軸座），對齊 Phase 1B 基準，避免掃出側面與 R26 圓柱切線擦邊造成 ±Z 不對稱；
    // 後續 COMMON 布林交集仍精確裁切為 52.000 mm，且以端點 DISTANCE_X / DISTANCE_Y 鎖定 DOF = 0。
    const SWEEP_HALF_WIDTH = 30;
    const ySideTop = -54 + Math.sqrt(100 * 100 - SWEEP_HALF_WIDTH * SWEEP_HALF_WIDTH);
    const ySideBot = -54 + Math.sqrt(94 * 94 - SWEEP_HALF_WIDTH * SWEEP_HALF_WIDTH);
    const ySideMid = 0.5 * (ySideTop + ySideBot);
    await zoomToFitUI(page);
    await enterSketchOnPlaneTabletUI(page, '基準面4');
    await frameSketchBoxTabletUI(
      page,
      -46,
      -10,
      46,
      56,
      [
        { x: 0, y: 54 },
        { x: -40, y: 21 },
        { x: 40, y: 21 },
        { x: -15, y: -4 },
        { x: 15, y: -4 },
      ],
      { minFillRatio: 0.48, maxFillRatio: 0.72 }
    );
    await drawThreePointArcTabletUI(
      page,
      { x: SWEEP_HALF_WIDTH, y: ySideTop },
      { x: -SWEEP_HALF_WIDTH, y: ySideTop },
      { x: 0, y: 46 }
    );
    await drawLineSegmentsTabletUI(page, [
      { x: -SWEEP_HALF_WIDTH, y: ySideTop },
      { x: -SWEEP_HALF_WIDTH, y: ySideBot },
    ]);
    await drawThreePointArcTabletUI(
      page,
      { x: -SWEEP_HALF_WIDTH, y: ySideBot },
      { x: SWEEP_HALF_WIDTH, y: ySideBot },
      { x: 0, y: 40 }
    );
    await drawLineSegmentsTabletUI(page, [
      { x: SWEEP_HALF_WIDTH, y: ySideBot },
      { x: SWEEP_HALF_WIDTH, y: ySideTop },
    ]);
    await ensureVerticalRelationTabletUI(page, { x: -SWEEP_HALF_WIDTH, y: ySideMid }, 'line-left');
    await ensureVerticalRelationTabletUI(page, { x: SWEEP_HALF_WIDTH, y: ySideMid }, 'line-right');
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: -SWEEP_HALF_WIDTH, y: ySideTop },
      ],
      { x: -15, y: -4 },
      String(SWEEP_HALF_WIDTH),
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: SWEEP_HALF_WIDTH, y: ySideTop },
      ],
      { x: 15, y: -4 },
      String(SWEEP_HALF_WIDTH),
      tracker
    );
    await addSketchRelationTabletUI(
      page,
      [
        { x: 0, y: 46 },
        { x: 0, y: 40 },
      ],
      '同心',
      {
        fileName: '01-sketch-relation-drawer-finger.png',
        subDir: TABLET_301_OUT_DIR,
        label: '套用同心關係',
      }
    );
    await placeSmartDimensionTabletUI(page, [{ x: 0, y: 46 }], { x: 0, y: 54 }, '100', tracker);
    await placeSmartDimensionTabletUI(page, [{ x: 0, y: 40 }], { x: 0, y: 31 }, '94', tracker);
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: -SWEEP_HALF_WIDTH, y: ySideTop },
      ],
      { x: -40, y: 21 },
      ySideTop.toFixed(8),
      tracker
    );
    // 補齊右側對稱垂直高度約束，鎖定共用圓心 cx = 0、cy = -54（DOF = 0，消除 ±Z 偏移）
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: SWEEP_HALF_WIDTH, y: ySideTop },
      ],
      { x: 40, y: 21 },
      ySideTop.toFixed(8),
      tracker
    );
    await expectSketchEntityCount(page, 4, '草圖2-SweepProf');
    await logSketchDebug(page, '草圖2-SweepProf');
    await assertSketchFullyConstrained(page, '草圖2-SweepProf');
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    // 1.4 掃掠填料：草圖2 沿 草圖1（FRENET + TRANSFORMED）
    const sweepDrawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '掃掠填料');
    const profSelect = sweepDrawer.getByLabel('輪廓截面草圖');
    const pathSelect = sweepDrawer.getByLabel('掃掠路徑草圖');
    await profSelect.scrollIntoViewIfNeeded();
    const profOpt = await profSelect.evaluate((el) => {
      const s = el as HTMLSelectElement;
      return Array.from(s.options).find((o) => o.text.includes('草圖2'))?.value ?? '';
    });
    const pathOpt = await pathSelect.evaluate((el) => {
      const s = el as HTMLSelectElement;
      return Array.from(s.options).find((o) => o.text.includes('草圖1'))?.value ?? '';
    });
    expect(profOpt).not.toBe('');
    expect(pathOpt).not.toBe('');
    await profSelect.selectOption(profOpt);
    await pathSelect.scrollIntoViewIfNeeded();
    await pathSelect.selectOption(pathOpt);
    const orientSel = sweepDrawer.getByLabel('掃掠方向模式');
    await orientSel.scrollIntoViewIfNeeded();
    await orientSel.selectOption('FRENET');
    const transSel = sweepDrawer.getByLabel('轉角過渡模式');
    await transSel.scrollIntoViewIfNeeded();
    await transSel.selectOption('TRANSFORMED');
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();

    // 1.5 草圖3（上基準面）：俯視外框（精確鎖定原點圓心 R26 左半圓 + 斜邊 + R100 右弧）
    await enterSketchOnPlaneTabletUI(page, '上基準面');
    await frameSketchBoxTabletUI(
      page,
      -38,
      -28,
      102,
      28,
      [
        { x: -34, y: 0 },
        { x: 98, y: 0 },
        { x: 45, y: 25 },
        { x: 45, y: -25 },
      ],
      { minFillRatio: 0.45, maxFillRatio: 0.72 }
    );
    await drawCenterPointArcTabletUI(
      page,
      { x: 0, y: 0 },
      { x: X_NECK_TANGENT, y: 20 },
      { x: -26, y: 0 },
      { x: X_NECK_TANGENT, y: -20 }
    );
    await placeSmartDimensionTabletUI(page, [{ x: -26, y: 0 }], { x: -34, y: 0 }, '26', tracker);
    await drawLineSegmentsTabletUI(page, [
      { x: X_NECK_TANGENT, y: -20 },
      { x: X_TIP_CORNER, y: -12.5 },
    ]);
    await drawThreePointArcTabletUI(
      page,
      { x: X_TIP_CORNER, y: -12.5 },
      { x: X_TIP_CORNER, y: 12.5 },
      { x: 90, y: 0 }
    );
    await drawLineSegmentsTabletUI(page, [
      { x: X_TIP_CORNER, y: 12.5 },
      { x: X_NECK_TANGENT, y: 20 },
    ]);
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: X_NECK_TANGENT, y: 20 },
      ],
      { x: 40, y: 10 },
      '20',
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: X_NECK_TANGENT, y: -20 },
      ],
      { x: 40, y: -10 },
      '20',
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: X_TIP_CORNER, y: 12.5 },
      ],
      { x: 85, y: 6 },
      '12.5',
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: X_TIP_CORNER, y: -12.5 },
      ],
      { x: 85, y: -6 },
      '12.5',
      tracker
    );
    await placeSmartDimensionTabletUI(page, [{ x: 90, y: 0 }], { x: 98, y: 0 }, '100', tracker);
    // 補齊尖端左右角點水平距離約束，鎖定 arc-tip 圓心 (-10, 0)（DOF = 0，確保 ±Z 嚴格對稱）
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: X_TIP_CORNER, y: 12.5 },
      ],
      { x: 45, y: 25 },
      X_TIP_CORNER.toFixed(8),
      tracker
    );
    await placeSmartDimensionTabletUI(
      page,
      [
        { x: 0, y: 0 },
        { x: X_TIP_CORNER, y: -12.5 },
      ],
      { x: 45, y: -25 },
      X_TIP_CORNER.toFixed(8),
      tracker
    );
    await expectSketchEntityCount(page, 4, '草圖3-Intersect');
    await logSketchDebug(page, '草圖3-Intersect');
    await assertSketchFullyConstrained(page, '草圖3-Intersect');
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    // 1.6 伸長填料（深度 60，取消勾選合併結果建立獨立交集工具體）
    const pad1Drawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(pad1Drawer, '草圖3');
    await fillTabletNumberInput(page, pad1Drawer.getByTestId('pad-depth-input'), '60', tracker);
    await setCheckboxByLabelText(pad1Drawer, '合併結果', false);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();

    // 1.7 布林交集 (Common)
    const bool1Drawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '布林組合');
    const commonBtn = bool1Drawer.getByRole('button', { name: '交集 (Common)', exact: true });
    await commonBtn.scrollIntoViewIfNeeded();
    await commonBtn.click();
    const baseSel1 = bool1Drawer.getByLabel('基底主體');
    await baseSel1.scrollIntoViewIfNeeded();
    const baseSweepVal = await baseSel1.evaluate((el) => {
      const s = el as HTMLSelectElement;
      return Array.from(s.options).find((o) => o.text.includes('SWEEP'))?.value ?? '';
    });
    expect(baseSweepVal).not.toBe('');
    await baseSel1.selectOption(baseSweepVal);
    await setCheckboxByLabelText(bool1Drawer, '伸長填料', true);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();

    const s1Health = await getSolidHealthSnapshot(page);
    const s1Err = Math.abs(s1Health.volume - truth1.volume) / truth1.volume;
    console.log(
      `[Stage 1] vol=${s1Health.volume.toFixed(2)} (truth=${truth1.volume.toFixed(2)}, err=${(s1Err * 100).toFixed(3)}%), spans=${JSON.stringify(sortedSpansOf(s1Health.boundingBox))}`
    );
    expect(s1Err).toBeLessThanOrEqual(0.02);

    await setStandardViewUI(page, '等角視圖');
    await zoomToFitUI(page);
    await clearVirtualFingers(page);
    await saveStepScreenshot(page, '301-1-tablet-stage1.png', TABLET_301_OUT_DIR);

    // =========================================================================
    // STAGE 2: 301-1-2（軸座、3.5mm 薄殼、Ø47 除料、Ø20 凸台+R2、12x12 方孔、R15/R10/R2）
    // =========================================================================
    await setDatumVisibilityUI(page, false);

    const logS2Step = async (stepName: string) => {
      const info = await page.evaluate(() => {
        const st = window.__test_bridge__?.useCadStore.getState();
        const tipId = st?.document?.bodies[0]?.tipFeatureId;
        const p = (st?.meshPayloads ?? []).find((x) => x.featureId === tipId);
        const fSet = new Set<number>();
        if (p?.faceIdMap) for (let i = 0; i < p.faceIdMap.length; i++) fSet.add(p.faceIdMap[i]);
        return { tipId, faces: fSet.size, bbox: p?.boundingBox };
      });
      console.log(`[UI ${stepName}]`, JSON.stringify(info));
    };

    // 2.1 草圖4（上基準面）：Ø52 (R26) 圓 -> 伸長成形至頂蓋曲面 (UP_TO_SURFACE)
    await enterSketchOnPlaneTabletUI(page, '上基準面');
    await drawCircleWithDiaTabletUI(page, 52, { x: 34, y: 14 }, tracker);
    await logSketchDebug(page, '草圖4-Hub');
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    const hubDrawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(hubDrawer, '草圖4');
    const hubEndCond = hubDrawer.getByTestId('pad-end-condition-select');
    await hubEndCond.scrollIntoViewIfNeeded();
    await hubEndCond.selectOption('UP_TO_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.15, y: 0.95, z: 0.25 }, { x: 45, y: 44, z: 0 });
    const topCapFaces = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y > 0.5 && f.max.y > 44 && f.max.x > 80 && f.min.x < 0`,
      `t => t.center.x > 25 && t.center.x < 80 && Math.abs(t.center.z) < 12`
    );
    expect(topCapFaces.length).toBeGreaterThan(0);
    await pick3DFaceTabletUI(page, topCapFaces[0], 'SINGLE_BADGE', {
      label: '選取頂蓋曲面',
      screenshotFileName: '02-pad-up-to-surface-face-pick-finger.png',
    });
    const hubDrawerAfterPick = await openTabletDrawer(page);
    await setCheckboxByLabelText(hubDrawerAfterPick, '自動延伸', true);
    await setCheckboxByLabelText(hubDrawerAfterPick, '合併結果', true);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.1-hub');
    await logTopVarEdgesDebug(page, '2.1-hub');

    // 2.2 薄殼 (Shell)：移除底面 (y≈0)，向內壁厚 3.5 mm
    const shellDrawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '薄殼');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.12, y: -0.96, z: 0.22 }, { x: 0, y: 0, z: 0 });
    const hubBottomFaces = await findSolidFacesInMesh(
      page,
      `f => Math.abs(f.min.y) < 0.5 && Math.abs(f.max.y) < 0.5 && f.max.x < 28 && f.avgNormal.y < -0.8`
    );
    expect(hubBottomFaces.length).toBe(1);
    await pick3DFaceTabletUI(page, hubBottomFaces[0], 'MULTI_SELECT', {
      label: '移除底面',
    });
    await expect(shellDrawer).toBeAttached();
    const shellDrawerOpen = await openTabletDrawer(page);
    await setCheckboxByLabelText(shellDrawerOpen, '向外增厚', false);
    await fillTabletNumberInput(
      page,
      shellDrawerOpen.getByTestId('shell-thickness-input'),
      '3.5',
      tracker,
      {
        fileName: '03-shell-keypad-finger.png',
        subDir: TABLET_301_OUT_DIR,
        label: '薄殼壁厚輸入 3.5',
      }
    );
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.2-shell');

    // 2.3 草圖5（上基準面）：Ø47 (R23.5) 圓 -> 伸長除料成形至內頂棚 (R96.5)
    await enterSketchOnPlaneTabletUI(page, '上基準面');
    await drawCircleWithDiaTabletUI(page, 47, { x: 32, y: 12 }, tracker);
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    const p47Drawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '伸長除料');
    await selectSketchInCurrentPM(p47Drawer, '草圖5');
    const p47EndCond = p47Drawer.getByTestId('pocket-end-condition-select');
    await p47EndCond.scrollIntoViewIfNeeded();
    await p47EndCond.selectOption('UP_TO_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.08, y: -0.99, z: 0.08 }, { x: 0, y: 38, z: 0 });
    const innerCeilingFor47 = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y < -0.5 && f.min.x < 0 && f.max.x < 28 && f.max.y > 33 && f.max.y < 39 && f.min.y > 10`,
      `t => Math.hypot(t.center.x, t.center.z) < 16`
    );
    expect(innerCeilingFor47.length).toBeGreaterThan(0);
    await pick3DFaceTabletUI(page, innerCeilingFor47[0], 'SINGLE_BADGE', {
      label: '選取內頂棚',
    });
    const p47DrawerAfter = await openTabletDrawer(page);
    await setCheckboxByLabelText(p47DrawerAfter, '自動延伸', true);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.3-p47');

    // 2.4 草圖6（上基準面）：Ø20 (R10) 圓 -> 伸長至距離內頂棚 NORMAL -1mm
    await enterSketchOnPlaneTabletUI(page, '上基準面');
    await drawCircleWithDiaTabletUI(page, 20, { x: 18, y: 8 }, tracker);
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    const bossDrawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(bossDrawer, '草圖6');
    const bossEndCond = bossDrawer.getByTestId('pad-end-condition-select');
    await bossEndCond.scrollIntoViewIfNeeded();
    await bossEndCond.selectOption('OFFSET_FROM_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.08, y: -0.99, z: 0.08 }, { x: 0, y: 38, z: 0 });
    const innerCeilingFor20 = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y < -0.5 && f.min.x < 0 && f.max.x < 28 && f.max.y > 33 && f.max.y < 39 && f.min.y > 10`,
      `t => Math.hypot(t.center.x, t.center.z) > 13 && Math.hypot(t.center.x, t.center.z) < 19`
    );
    expect(innerCeilingFor20.length).toBeGreaterThan(0);
    await pick3DFaceTabletUI(page, innerCeilingFor20[0], 'SINGLE_BADGE', {
      label: '選取偏移內頂棚',
    });
    const bossDrawerAfter = await openTabletDrawer(page);
    await fillTabletNumberInput(
      page,
      bossDrawerAfter.getByTestId('extrude-surface-offset-input'),
      '1',
      tracker
    );
    const normalBtn = bossDrawerAfter.getByRole('button', {
      name: '法向等距 (Normal)',
      exact: true,
    });
    await normalBtn.scrollIntoViewIfNeeded();
    await normalBtn.click();
    const revBtn = bossDrawerAfter.getByTestId('extrude-reverse-offset-btn');
    await revBtn.scrollIntoViewIfNeeded();
    const isRev = await revBtn.evaluate((el) => el.className.includes('bg-amber-500/20'));
    if (!isRev) {
      await revBtn.click();
    }
    await setCheckboxByLabelText(bossDrawerAfter, '自動延伸', true);
    await setCheckboxByLabelText(bossDrawerAfter, '合併結果', true);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.4-boss20');

    // 2.5 Ø20 凸台根部 R2 圓角（從下方觀察柱-頂棚交線）
    const r2BossDrawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(r2BossDrawer, '相切傳播', false);
    await fillTabletNumberInput(
      page,
      r2BossDrawer.getByTestId('fillet-radius-input'),
      '2',
      tracker
    );
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.12, y: -0.98, z: 0.12 }, { x: 0, y: 36, z: 0 });
    const bossRootEdges = await findSolidEdgesInMesh(
      page,
      `e => !e.isStraightY && e.mid.y > 30 && e.mid.y < 42 && Math.abs(Math.hypot(e.mid.x, e.mid.z) - 10) < 1.2`
    );
    expect(bossRootEdges.length).toBeGreaterThan(0);
    await pick3DEdgesTabletUI(page, bossRootEdges, [
      { x: -0.15, y: -0.97, z: 0.15 },
      { x: 0.15, y: -0.97, z: -0.15 },
    ]);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.5-r2boss');

    // 2.6 草圖7（上基準面）：12x12 方孔 -> 伸長除料成形至內頂棚 (UP_TO_SURFACE)
    await enterSketchOnPlaneTabletUI(page, '上基準面');
    await frameSketchBoxTabletUI(page, -14, -14, 14, 14);
    await selectSketchToolTabletUI(page, '中心矩形', '選擇矩形類型');
    await clickSketch2DWithFinger(page, 0, 0, '方孔中心');
    await clickSketch2DWithFinger(page, 6, 6, '方孔角點');
    await finishSketchToolTabletUI(page);
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    const sqDrawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '伸長除料');
    await selectSketchInCurrentPM(sqDrawer, '草圖7');
    const sqEndCond = sqDrawer.getByTestId('pocket-end-condition-select');
    await sqEndCond.scrollIntoViewIfNeeded();
    await sqEndCond.selectOption('UP_TO_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.08, y: -0.99, z: 0.08 }, { x: 0, y: 38, z: 0 });
    const innerCeilingForSq = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y < -0.5 && f.min.x < 0 && f.max.x < 28 && f.max.y > 33 && f.max.y < 39 && f.min.y > 10`,
      `t => Math.hypot(t.center.x, t.center.z) > 13 && Math.hypot(t.center.x, t.center.z) < 19`
    );
    expect(innerCeilingForSq.length).toBeGreaterThan(0);
    await pick3DFaceTabletUI(page, innerCeilingForSq[0], 'SINGLE_BADGE', {
      label: '選取方孔終止面',
    });
    const sqDrawerAfter = await openTabletDrawer(page);
    await setCheckboxByLabelText(sqDrawerAfter, '自動延伸', true);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.6-sq12');

    // 2.7 頸側與馬鞍面 R15 大圓角（相切傳播=true）
    const r15Drawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(r15Drawer, '相切傳播', true);
    await fillTabletNumberInput(
      page,
      r15Drawer.getByTestId('fillet-radius-input'),
      '15',
      tracker
    );
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.72, y: 0.45, z: 0.52 }, { x: 20, y: 26, z: 16 });
    const r15PosZEdges = await findSolidEdgesInMesh(
      page,
      `e => e.mid.z >= -5 && (
        (e.isStraightY && e.mid.y > 27 && Math.abs(e.mid.x - ${16.6132477258}) < 0.25 && Math.abs(e.mid.z - 20) < 0.25) ||
        (!e.isStraightY && e.length > 10 && e.mid.y > 27 && e.mid.y < 36 && e.mid.x > 13.5 && e.mid.x <= 26.5 && Math.abs(Math.hypot(e.mid.x, e.mid.z) - 26) < 0.45)
      )`
    );
    expect(r15PosZEdges.length).toBeGreaterThanOrEqual(2);
    await pick3DEdgesTabletUI(page, r15PosZEdges, [
      { x: 0.78, y: 0.45, z: 0.42 },
      { x: 0.65, y: 0.6, z: 0.46 },
      { x: 0.75, y: -0.45, z: 0.48 },
      { x: 0.45, y: 0.35, z: 0.82 },
      { x: 0.9, y: 0.2, z: 0.38 },
    ]);
    await orbitToDirUI(page, { x: 0.72, y: 0.45, z: -0.52 }, { x: 20, y: 26, z: -16 });
    const r15NegZEdges = await findSolidEdgesInMesh(
      page,
      `e => e.mid.z < -5 && (
        (e.isStraightY && e.mid.y > 27 && Math.abs(e.mid.x - ${16.6132477258}) < 0.25 && Math.abs(e.mid.z + 20) < 0.25) ||
        (!e.isStraightY && e.length > 10 && e.mid.y > 27 && e.mid.y < 36 && e.mid.x > 13.5 && e.mid.x <= 26.5 && Math.abs(Math.hypot(e.mid.x, e.mid.z) - 26) < 0.45)
      )`
    );
    expect(r15NegZEdges.length).toBeGreaterThanOrEqual(1);
    await pick3DEdgesTabletUI(page, r15NegZEdges, [
      { x: 0.78, y: 0.45, z: -0.42 },
      { x: 0.65, y: 0.6, z: -0.46 },
      { x: 0.75, y: -0.45, z: -0.48 },
      { x: 0.45, y: 0.35, z: -0.82 },
      { x: 0.9, y: 0.2, z: -0.38 },
    ]);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.7-r15');
    await logTopVarEdgesDebug(page, '2.7-r15');

    // 2.8 尖端垂直角邊 R10 圓角（相切傳播=false）
    const r10Drawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(r10Drawer, '相切傳播', false);
    await fillTabletNumberInput(
      page,
      r10Drawer.getByTestId('fillet-radius-input'),
      '10',
      tracker
    );
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.75, y: 0.45, z: 0.48 }, { x: 89, y: 41, z: 12.5 });
    const r10PosZ = await findSolidEdgesInMesh(
      page,
      `e => e.isStraightY && e.mid.x > 85 && e.mid.z > 5 && e.mid.y > 34`
    );
    expect(r10PosZ.length).toBe(1);
    await pick3DEdgesTabletUI(page, r10PosZ);
    await orbitToDirUI(page, { x: 0.75, y: 0.45, z: -0.48 }, { x: 89, y: 41, z: -12.5 });
    const r10NegZ = await findSolidEdgesInMesh(
      page,
      `e => e.isStraightY && e.mid.x > 85 && e.mid.z < -5 && e.mid.y > 34`
    );
    expect(r10NegZ.length).toBe(1);
    await pick3DEdgesTabletUI(page, r10NegZ);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.8-r10');

    // 2.9 底緣 9 條邊線 R2 圓角（先選全 9 條邊線，再填 R=2，相切傳播=false）
    const r2RimDrawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(r2RimDrawer, '相切傳播', false);
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.25, y: -0.94, z: 0.22 }, { x: 45, y: 25, z: 0 });
    const bottomRim9Edges = await findSolidEdgesInMesh(
      page,
      `e => !e.isStraightY && (
        (e.mid.x > 80 && e.mid.x < 90.2 && e.mid.y > 35 && e.mid.y < 41) ||
        (e.mid.x > 35 && e.mid.x <= 80 && e.mid.y > 33 && e.mid.y < 40 && Math.abs(e.mid.z) > 13) ||
        (e.mid.x > 25 && e.mid.x < 35 && e.mid.y > 23 && e.mid.y < 35 && Math.abs(e.mid.z) > 18 && Math.abs(e.length - 18.75) < 1) ||
        (e.mid.x > 15.5 && e.mid.x < 21 && e.mid.y > 10 && e.mid.y < 22 && Math.abs(e.mid.z) > 19 && e.length > 12)
      )`
    );
    console.log(`[Stage 2] 底緣 R2 候選邊線數 = ${bottomRim9Edges.length}`);
    expect(bottomRim9Edges.length).toBe(9);
    await pick3DEdgesTabletUI(page, bottomRim9Edges, [
      { x: 0.45, y: -0.82, z: 0.35 },
      { x: 0.45, y: -0.82, z: -0.35 },
      { x: 0.05, y: -0.98, z: -0.2 },
      { x: 0.25, y: -0.6, z: 0.76 },
      { x: 0.25, y: -0.6, z: -0.76 },
      { x: 0.82, y: -0.5, z: 0.28 },
      { x: 0.82, y: -0.5, z: -0.28 },
      { x: -0.2, y: -0.96, z: 0.2 },
    ]);
    const r2RimDrawerOpen = await openTabletDrawer(page);
    await fillTabletNumberInput(
      page,
      r2RimDrawerOpen.getByTestId('fillet-radius-input'),
      '2',
      tracker
    );
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('2.9-r2');
    await logTopVarEdgesDebug(page, '2.9-r2');

    const s2Health = await getSolidHealthSnapshot(page);
    const s2Err = Math.abs(s2Health.volume - truth2.volume) / truth2.volume;
    console.log(
      `[Stage 2] vol=${s2Health.volume.toFixed(2)} (truth=${truth2.volume.toFixed(2)}, err=${(s2Err * 100).toFixed(3)}%), spans=${JSON.stringify(sortedSpansOf(s2Health.boundingBox))}`
    );
    expect(s2Err).toBeLessThanOrEqual(0.02);

    await setStandardViewUI(page, '等角視圖');
    await zoomToFitUI(page);
    await clearVirtualFingers(page);
    await saveStepScreenshot(page, '301-1-tablet-stage2.png', TABLET_301_OUT_DIR);

    // =========================================================================
    // STAGE 3: 301-1-3（兩組變化半徑圓角 + 0.5mm 曲面偏移凹雕 + 側孔旋轉切除）
    // =========================================================================

    // 3.1 頂部外周變化半徑圓角 (VF1: 8 條邊線, R3..R15..R3 -> R3..R2 -> R2)
    const vf1Drawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '圓角');
    const varModeBtn1 = vf1Drawer.getByRole('button', {
      name: '變化半徑 (Variable)',
      exact: true,
    });
    await varModeBtn1.scrollIntoViewIfNeeded();
    await varModeBtn1.click();
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.15, y: 0.92, z: 0.36 }, { x: 35, y: 40, z: 0 });

    const topVarEdges = await findSolidEdgesInMesh(
      page,
      `e => {
        if (e.isStraightY || e.max.y <= 24 || Math.hypot(e.mid.x, e.mid.z) <= 24) return false;
        const yTop = (x, z) =>
          46 -
          (210 - Math.sqrt(Math.max(0, 210 * 210 - (x - 75.2126474) * (x - 75.2126474)))) -
          (100 - Math.sqrt(Math.max(0, 100 * 100 - z * z)));
        return (
          Math.abs(e.mid.y - yTop(e.mid.x, e.mid.z)) < 1.2 &&
          Math.abs(e.start.y - yTop(e.start.x, e.start.z)) < 1.2 &&
          Math.abs(e.end.y - yTop(e.end.x, e.end.z)) < 1.2
        );
      }`
    );
    console.log(
      `[Stage 3 VF1] 頂部變化半徑候選邊線數 = ${topVarEdges.length}`,
      JSON.stringify(
        topVarEdges.map((x) => ({
          idx: x.localIndex,
          mid: {
            x: +x.edgeMid!.x.toFixed(1),
            y: +x.edgeMid!.y.toFixed(1),
            z: +x.edgeMid!.z.toFixed(1),
          },
        }))
      )
    );
    const rearHubEdges = topVarEdges.filter((e) => e.edgeMid!.x < 0);
    if (rearHubEdges.length === 1) {
      expect(topVarEdges.length).toBe(8);
    } else {
      // 嚴格驗證後側半圓僅允許於 (-26, *, 0) 對稱拆成兩條等長且正負 Z 相對之半弧
      expect(topVarEdges.length).toBe(9);
      expect(rearHubEdges.length).toBe(2);
      for (const half of rearHubEdges) {
        const apex = half.edgeStart!.x < half.edgeEnd!.x ? half.edgeStart! : half.edgeEnd!;
        expect(Math.abs(apex.x + 26)).toBeLessThan(0.25);
        expect(Math.abs(apex.z)).toBeLessThan(0.25);
      }
      expect(
        Math.abs((rearHubEdges[0].edgeTotalLength ?? 0) - (rearHubEdges[1].edgeTotalLength ?? 0))
      ).toBeLessThan(0.25);
      expect(rearHubEdges[0].edgeMid!.z * rearHubEdges[1].edgeMid!.z).toBeLessThan(0);
    }

    await pick3DEdgesTabletUI(
      page,
      topVarEdges,
      [
        { x: -0.35, y: 0.88, z: 0.32 },
        { x: 0.65, y: 0.72, z: 0.25 },
        { x: 0.15, y: 0.92, z: -0.36 },
      ],
      {
        label: '變化圓角選邊',
        screenshotFileName: '04-variable-fillet-edge-pick-finger.png',
      }
    );
    const vf1DrawerOpen = await openTabletDrawer(page);
    await setCheckboxByLabelText(vf1DrawerOpen, '相切傳播', false);

    for (const edge of topVarEdges) {
      const edgeRow = vf1DrawerOpen.getByText(`邊線 <${edge.localIndex}>`, { exact: true });
      await edgeRow.scrollIntoViewIfNeeded();
      await edgeRow.click();
      await page.waitForTimeout(80);
      while ((await vf1DrawerOpen.locator('button[title="刪除此控制點"]').count()) > 0) {
        const rmCtrl = vf1DrawerOpen.locator('button[title="刪除此控制點"]').first();
        await rmCtrl.scrollIntoViewIfNeeded();
        await rmCtrl.click();
        await page.waitForTimeout(40);
      }
      const midX = edge.edgeMid!.x;
      const r1Input = vf1DrawerOpen.locator('input[placeholder="3"]');
      const r2Input = vf1DrawerOpen.locator('input[placeholder="2"]');

      if (midX < 0) {
        if (rearHubEdges.length === 1) {
          // Hub 前弧（單邊）: V1=3, V2=3, u=0.5 站點 R=15
          await fillTabletNumberInput(page, r1Input, '3', tracker);
          await fillTabletNumberInput(page, r2Input, '3', tracker);
          const addStationBtn = vf1DrawerOpen.getByRole('button', {
            name: '新增站點',
            exact: true,
          });
          await addStationBtn.scrollIntoViewIfNeeded();
          await addStationBtn.click();
          await fillTabletNumberInput(
            page,
            vf1DrawerOpen.locator('input[title="比例 u (0.01 ~ 0.99)"]').first(),
            '0.5',
            tracker
          );
          await fillTabletNumberInput(
            page,
            vf1DrawerOpen.locator('input[title="控制站點半徑 (mm)"]').first(),
            '15',
            tracker
          );
        } else {
          // Hub 前弧（對稱雙半弧）: 於 (-26, 20, 0) 接縫端點會合為 R=15，另一端為 R=3
          const startAtApex = edge.edgeStart!.x < -20;
          const endAtApex = edge.edgeEnd!.x < -20;
          expect(startAtApex !== endAtApex).toBe(true);
          await fillTabletNumberInput(page, r1Input, startAtApex ? '15' : '3', tracker);
          await fillTabletNumberInput(page, r2Input, endAtApex ? '15' : '3', tracker);
        }
        const smoothBtn = vf1DrawerOpen.getByRole('button', {
          name: '平滑過渡 (Smooth)',
          exact: true,
        });
        await smoothBtn.scrollIntoViewIfNeeded();
        await smoothBtn.click();
      } else {
        const r1 = edge.edgeStart!.x < 17 ? '3' : '2';
        const r2 = edge.edgeEnd!.x < 17 ? '3' : '2';
        await fillTabletNumberInput(page, r1Input, r1, tracker);
        await fillTabletNumberInput(page, r2Input, r2, tracker);
        const smoothBtn = vf1DrawerOpen.getByRole('button', {
          name: '平滑過渡 (Smooth)',
          exact: true,
        });
        await smoothBtn.scrollIntoViewIfNeeded();
        await smoothBtn.click();
      }
    }
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('3.1-vf1');

    // 3.2 內部 Ø47 空腔頂棚交線變化半徑圓角 (VF2: r(x) = 7 - 5*(x/23.5))
    const vf2Drawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '圓角');
    const varModeBtn2 = vf2Drawer.getByRole('button', {
      name: '變化半徑 (Variable)',
      exact: true,
    });
    await varModeBtn2.scrollIntoViewIfNeeded();
    await varModeBtn2.click();
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.22, y: -0.95, z: 0.22 }, { x: 0, y: 38, z: 0 });

    const innerVarEdges = await findSolidEdgesInMesh(
      page,
      `e => {
        if (e.isStraightY || e.mid.y <= 10 || e.start.y <= 10 || e.end.y <= 10) return false;
        if (Math.abs(Math.hypot(e.mid.x, e.mid.z) - 23.5) >= 1.2) return false;
        const yTop = (x, z) =>
          46 -
          (210 - Math.sqrt(Math.max(0, 210 * 210 - (x - 75.2126474) * (x - 75.2126474)))) -
          (100 - Math.sqrt(Math.max(0, 100 * 100 - z * z)));
        return e.mid.y < yTop(e.mid.x, e.mid.z) - 2.0;
      }`
    );
    console.log(
      `[Stage 3 VF2] 內腔變化半徑候選邊線數 = ${innerVarEdges.length}`,
      JSON.stringify(
        innerVarEdges.map((x) => ({
          idx: x.localIndex,
          mid: {
            x: +x.edgeMid!.x.toFixed(1),
            y: +x.edgeMid!.y.toFixed(1),
            z: +x.edgeMid!.z.toFixed(1),
          },
        }))
      )
    );
    expect(innerVarEdges.length).toBeGreaterThan(0);

    await pick3DEdgesTabletUI(page, innerVarEdges, [
      { x: -0.15, y: -0.97, z: 0.18 },
      { x: -0.15, y: -0.97, z: -0.18 },
      { x: 0.18, y: -0.98, z: 0.05 },
      { x: 0.18, y: -0.98, z: -0.05 },
      { x: 0.02, y: -0.999, z: 0.02 },
      { x: -0.02, y: -0.999, z: -0.02 },
      { x: -0.02, y: -0.999, z: 0.02 },
      { x: 0.02, y: -0.999, z: -0.02 },
    ]);
    const vf2DrawerOpen = await openTabletDrawer(page);
    await setCheckboxByLabelText(vf2DrawerOpen, '相切傳播', false);

    const rInnerAtX = (xVal: number) => +(7 - 5 * (xVal / 23.5)).toFixed(3);
    for (const edge of innerVarEdges) {
      const edgeRow = vf2DrawerOpen.getByText(`邊線 <${edge.localIndex}>`, { exact: true });
      await edgeRow.scrollIntoViewIfNeeded();
      await edgeRow.click();
      await page.waitForTimeout(80);
      while ((await vf2DrawerOpen.locator('button[title="刪除此控制點"]').count()) > 0) {
        const rmCtrl = vf2DrawerOpen.locator('button[title="刪除此控制點"]').first();
        await rmCtrl.scrollIntoViewIfNeeded();
        await rmCtrl.click();
        await page.waitForTimeout(40);
      }
      const poly = edge.edgePolyline!;
      const cum = edge.edgeCumLengths!;
      const total = edge.edgeTotalLength!;
      const p0 = interpPolylineAtU(poly, cum, total, 0);
      const p1 = interpPolylineAtU(poly, cum, total, 1);

      await fillTabletNumberInput(
        page,
        vf2DrawerOpen.locator('input[placeholder="3"]'),
        String(rInnerAtX(p0.x)),
        tracker
      );
      await fillTabletNumberInput(
        page,
        vf2DrawerOpen.locator('input[placeholder="2"]'),
        String(rInnerAtX(p1.x)),
        tracker
      );

      const stationUs = [0.25, 0.5, 0.75];
      for (let k = 0; k < stationUs.length; k++) {
        const u = stationUs[k];
        const pu = interpPolylineAtU(poly, cum, total, u);
        const addStationBtn = vf2DrawerOpen.getByRole('button', {
          name: '新增站點',
          exact: true,
        });
        await addStationBtn.scrollIntoViewIfNeeded();
        await addStationBtn.click();
        await fillTabletNumberInput(
          page,
          vf2DrawerOpen.locator('input[title="比例 u (0.01 ~ 0.99)"]').nth(k),
          String(u),
          tracker
        );
        await fillTabletNumberInput(
          page,
          vf2DrawerOpen.locator('input[title="控制站點半徑 (mm)"]').nth(k),
          String(rInnerAtX(pu.x)),
          tracker
        );
      }
      const smoothBtn = vf2DrawerOpen.getByRole('button', {
        name: '平滑過渡 (Smooth)',
        exact: true,
      });
      await smoothBtn.scrollIntoViewIfNeeded();
      await smoothBtn.click();
    }
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('3.2-vf2');

    // 3.3 頂部 0.5mm 曲面凹雕：草圖8（上基準面）-> Pad(55, merge=false) -> SurfaceOffset(-0.5) -> CutWithSurface -> Boolean(CUT)
    const xc5 = -Math.sqrt(19 * 19 - 7 * 7);
    const t24 = Math.atan2(7, xc5);
    const x24Top = 24 * Math.cos(t24);
    const y24Top = 24 * Math.sin(t24);

    await enterSketchOnPlaneTabletUI(page, '上基準面');
    await frameSketchBoxTabletUI(page, -30, -18, 18, 18);
    await drawThreePointArcTabletUI(
      page,
      { x: 0, y: -12 },
      { x: 0, y: 12 },
      { x: 12, y: 0 }
    );
    await drawLineSegmentsTabletUI(page, [
      { x: 0, y: 12 },
      { x: xc5, y: 12 },
    ]);
    await drawThreePointArcTabletUI(
      page,
      { x: xc5, y: 12 },
      { x: x24Top, y: y24Top },
      arcMidpoint(xc5, 7, 5, xc5, 12, x24Top, y24Top, true)
    );
    await drawThreePointArcTabletUI(
      page,
      { x: x24Top, y: y24Top },
      { x: x24Top, y: -y24Top },
      { x: -24, y: 0 }
    );
    await drawThreePointArcTabletUI(
      page,
      { x: x24Top, y: -y24Top },
      { x: xc5, y: -12 },
      arcMidpoint(xc5, -7, 5, x24Top, -y24Top, xc5, -12, true)
    );
    await drawLineSegmentsTabletUI(page, [
      { x: xc5, y: -12 },
      { x: 0, y: -12 },
    ]);
    await expectSketchEntityCount(page, 6, '草圖8-Deboss');
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    const debossPadDrawer = await openFeatureFromTabTabletUI(
      page,
      '特徵 (Features)',
      '伸長填料'
    );
    await selectSketchInCurrentPM(debossPadDrawer, '草圖8');
    await fillTabletNumberInput(
      page,
      debossPadDrawer.getByTestId('pad-depth-input'),
      '55',
      tracker
    );
    await setCheckboxByLabelText(debossPadDrawer, '合併結果', false);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();

    // 3.3b 曲面 -> 偏移/複製 (-0.5 mm)：選取 VF2 頂部 Torus R100 與 Hub 前緣 R15 穹頂 BSpline 面
    await openFeatureFromTabTabletUI(page, '曲面 (Surfaces)', '偏移/複製');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: -0.15, y: 0.92, z: 0.36 }, { x: 10, y: 40, z: 0 });
    const vf2TopFaces = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y > 0.35 && f.max.y > 30 && ((f.min.x < 10 && f.max.x > 80) || (f.min.x < -24 && f.centroid.x < -10))`,
      `t => t.center.x > 25 || t.center.z > 13.5`
    );
    console.log(`[Stage 3 SurfOffset] 候選頂面數 = ${vf2TopFaces.length}`);
    expect(vf2TopFaces.length).toBeGreaterThanOrEqual(2);
    for (const face of vf2TopFaces) {
      await pick3DFaceTabletUI(page, face, 'MULTI_SELECT', {
        label: '選取偏移頂面',
      });
    }
    const surfOffsetDrawer = await openTabletDrawer(page);
    const addFacesBtn = surfOffsetDrawer.getByRole('button', { name: '加入已選面', exact: true });
    await addFacesBtn.scrollIntoViewIfNeeded();
    await addFacesBtn.click();
    const surfFacesLabel = await surfOffsetDrawer
      .locator('span', { hasText: /目標表面/ })
      .textContent();
    console.log('[DIAG 3.3b]', surfFacesLabel);
    expect(surfFacesLabel).toContain(`(${vf2TopFaces.length})`);
    const revOffsetBtn = surfOffsetDrawer.getByTestId('surface-offset-reverse-btn');
    await revOffsetBtn.scrollIntoViewIfNeeded();
    const isOffsetRev = await revOffsetBtn.evaluate((el) =>
      el.className.includes('bg-teal-500/20')
    );
    if (!isOffsetRev) {
      await revOffsetBtn.click();
    }
    await fillTabletNumberInput(
      page,
      surfOffsetDrawer.getByTestId('surface-offset-distance-input'),
      '0.5',
      tracker
    );
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();

    // 3.3c 曲面 -> 曲面切除：切割偏移曲面，目標=凹雕工具體 Pad，反轉保留方向，自動延伸
    const surfCutDrawer = await openFeatureFromTabTabletUI(
      page,
      '曲面 (Surfaces)',
      '曲面切除'
    );
    const cutSurfSel = surfCutDrawer.getByLabel('切割曲面或基準面');
    const targetSolidSel = surfCutDrawer.getByLabel('目標切割實體');
    await cutSurfSel.scrollIntoViewIfNeeded();
    const surfOpt = await cutSurfSel.evaluate((el) => {
      const s = el as HTMLSelectElement;
      return Array.from(s.options).find((o) => o.text.includes('偏移'))?.value ?? '';
    });
    const debossPadOpt = await targetSolidSel.evaluate((el) => {
      const s = el as HTMLSelectElement;
      const padOpts = Array.from(s.options).filter((o) => o.text.includes('(PAD)'));
      return padOpts[padOpts.length - 1]?.value ?? '';
    });
    expect(surfOpt).not.toBe('');
    expect(debossPadOpt).not.toBe('');
    await cutSurfSel.selectOption(surfOpt);
    await targetSolidSel.scrollIntoViewIfNeeded();
    await targetSolidSel.selectOption(debossPadOpt);
    const revCutBtn = surfCutDrawer.getByRole('button', { name: '反轉方向', exact: true });
    await revCutBtn.scrollIntoViewIfNeeded();
    const isCutRev = await revCutBtn.evaluate((el) => el.className.includes('bg-rose-500/20'));
    if (!isCutRev) {
      await revCutBtn.click();
    }
    await setCheckboxByLabelText(surfCutDrawer, '自動延伸曲面確保完全貫穿實體', true);
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();

    // 3.3d 布林差集 (Cut)：基底 = 變化圓角2 (VF2)，工具 = 曲面切除1
    const boolCutDrawer = await openFeatureFromTabTabletUI(
      page,
      '特徵 (Features)',
      '布林組合'
    );
    const cutModeBtn = boolCutDrawer.getByRole('button', { name: '差集 (Cut)', exact: true });
    await cutModeBtn.scrollIntoViewIfNeeded();
    await cutModeBtn.click();
    const vf2BaseSel = boolCutDrawer.getByLabel('基底主體');
    await vf2BaseSel.scrollIntoViewIfNeeded();
    const vf2BaseVal = await vf2BaseSel.evaluate((el) => {
      const s = el as HTMLSelectElement;
      const opts = Array.from(s.options).filter((o) => o.text.includes('(FILLET)'));
      return opts[opts.length - 1]?.value ?? '';
    });
    expect(vf2BaseVal).not.toBe('');
    await vf2BaseSel.selectOption(vf2BaseVal);
    // 確保僅勾選「曲面切除」作為差集工具體，取消預設自動勾選的未合併工具體（例如 伸長填料4）
    const boolToolLabels = boolCutDrawer.locator('div.max-h-44 label');
    const boolToolCount = await boolToolLabels.count();
    for (let ti = 0; ti < boolToolCount; ti++) {
      const lbl = boolToolLabels.nth(ti);
      await lbl.scrollIntoViewIfNeeded();
      const txt = (await lbl.textContent()) ?? '';
      const cb = lbl.locator('input[type="checkbox"]');
      const want = txt.includes('曲面切除');
      if ((await cb.isChecked()) !== want) {
        await cb.click();
      }
    }
    await expect(boolCutDrawer.getByText('工具本體 (1)')).toBeVisible({ timeout: 3000 });
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('3.3d-deboss');

    // 3.4 側面 Ø5 / Ø8 階梯孔：草圖9（前基準面）-> 旋轉切除 (Groove)
    await enterSketchOnPlaneTabletUI(page, '前基準面');
    await frameSketchBoxTabletUI(page, -4, 7, 32, 17);
    await setConstructionModeTabletUI(page, true);
    await drawLineSegmentsTabletUI(page, [
      { x: 0, y: 10 },
      { x: 26, y: 10 },
    ]);
    await setConstructionModeTabletUI(page, false);
    await drawLineSegmentsTabletUI(
      page,
      [
        { x: 0, y: 10 },
        { x: 0, y: 12.5 },
        { x: 15, y: 12.5 },
        { x: 15, y: 14 },
        { x: 28, y: 14 },
        { x: 28, y: 10 },
      ],
      true
    );
    await confirmSketchTabletUI(page);
    await monitor.assertClean();

    const grooveDrawer = await openFeatureFromTabTabletUI(page, '特徵 (Features)', '旋轉切除');
    await selectSketchInCurrentPM(grooveDrawer, '草圖9');
    await confirmPropertyManagerTabletUI(page);
    await monitor.assertClean();
    await logS2Step('3.4-groove');

    // 驗證所有 CadNumberInput 與智慧型尺寸皆透過 CadNumericKeypad 輸入
    console.log('[Tablet 301-1 Keypad Usage]', tracker);
    expect(
      tracker.keypadCount,
      '建模過程至少需透過 CadNumericKeypad 完成 10 次尺寸/參數輸入'
    ).toBeGreaterThanOrEqual(10);

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門（Gate 1 & Gate 2，輸出至 test-results/tablet-301/landscape/）
    // =========================================================================
    await setStandardViewUI(page, '等角視圖');
    await zoomToFitUI(page);
    await clearVirtualFingers(page);
    await saveStepScreenshot(page, '301-1-tablet-stage3.png', TABLET_301_OUT_DIR);

    // 平板單指 Orbit 與雙指 Pinch/Pan 觸控導覽驗證（中段拍攝雙假手指截圖 05-touch-pinch-two-fingers.png）
    const cdp = await context.newCDPSession(page);
    await exerciseTabletTouchNavigation(page, cdp, {
      screenshotDir: TABLET_301_OUT_DIR,
      screenshotPrefix: '05-touch-pinch',
    });

    const finalHealth = await getSolidHealthSnapshot(page);
    const volErr = Math.abs(finalHealth.volume - truth3.volume) / truth3.volume;
    const modelSpans = sortedSpansOf(finalHealth.boundingBox);
    const truth3Spans = truth3.report.bbox.sortedSpans;

    console.log(
      `[Stage 3 Final] vol=${finalHealth.volume.toFixed(2)} (truth=${truth3.volume.toFixed(2)}, err=${(volErr * 100).toFixed(3)}%), modelSpans=${JSON.stringify(modelSpans)}, truthSpans=${JSON.stringify(truth3Spans)}`
    );

    // Gate 1：匯出 STEP 並比對幾何體積、包圍盒與 50 面拓撲
    const exported = await exportStepViaUI(
      page,
      'exam-301-1-tablet-exported',
      TABLET_301_OUT_DIR
    );
    const stepReport = inspectStepFileContent(exported.content);

    console.log(
      '[Gate 1 STEP Report]',
      JSON.stringify(stepReport),
      'WITH_KNOTS=',
      (exported.content.match(/B_SPLINE_SURFACE_WITH_KNOTS/g) || []).length
    );
    expect(stepReport.solids).toBe(1);
    expect(volErr).toBeLessThanOrEqual(0.02);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(stepReport.bbox.sortedSpans[i] - truth3Spans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(stepReport.faces).toBe(truth3.report.faces); // 50 faces
    expect(stepReport.planes).toBe(truth3.report.planes); // 10 planes
    expect(stepReport.cylindricalSurfaces).toBe(truth3.report.cylindricalSurfaces); // 14 cyls
    expect(stepReport.toroidalSurfaces + stepReport.surfaceOfRevolution).toBe(
      truth3.report.toroidalSurfaces + truth3.report.surfaceOfRevolution
    ); // 5 tori
    expect(stepReport.bsplineSurfaces).toBe(truth3.report.bsplineSurfaces); // 21 bsplines

    // Gate 2：新建檔案清場 -> 透過 OpenFileDialog 重新匯入剛匯出的 STEP
    const tmpDir = fs.mkdtempSync(path.join(process.cwd(), 'test-results', 'step-roundtrip-301-'));
    const roundtripPath = path.join(tmpDir, 'exam-301-1-roundtrip.step');
    fs.writeFileSync(roundtripPath, exported.content, 'utf8');

    try {
      const newDocBtn = header.getByTestId('btn-new-document');
      await newDocBtn.scrollIntoViewIfNeeded();
      await newDocBtn.click();
      await waitForCadAndSolverIdle(page);
      const clearedHealth = await getSolidHealthSnapshot(page);
      expect(clearedHealth.payloadCount).toBe(0);

      const openBtn = header.getByRole('button', { name: '開啟', exact: true });
      await openBtn.scrollIntoViewIfNeeded();
      await openBtn.click();
      await page.locator('input[type="file"]').setInputFiles(roundtripPath);
      await page.getByRole('button', { name: '確認開啟 (Open)' }).click();
      await expect(page.getByText('開啟檔案 (Open CAD File)')).toBeHidden({ timeout: 60_000 });
      await waitForCadAndSolverIdle(page, 60_000);
      await monitor.assertClean();

      const reloadedHealth = await getSolidHealthSnapshot(page);
      expect(reloadedHealth.payloadCount).toBeGreaterThan(0);
      expect(reloadedHealth.vertexCount).toBeGreaterThan(0);
      const reloadedSpans = sortedSpansOf(reloadedHealth.boundingBox);
      const truth3SpansAsc = [...truth3Spans].sort((a, b) => a - b);
      console.log(
        `[Gate 2 Roundtrip] payloadCount=${reloadedHealth.payloadCount}, vertexCount=${reloadedHealth.vertexCount}, reloadedSpans=${JSON.stringify(reloadedSpans)}, truthSpansAsc=${JSON.stringify(truth3SpansAsc)}`
      );
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(reloadedSpans[i] - truth3SpansAsc[i])).toBeLessThanOrEqual(0.5);
      }

      await setStandardViewUI(page, '等角視圖');
      await zoomToFitUI(page);
      await clearVirtualFingers(page);
      await saveStepScreenshot(page, '301-1-tablet-reimported.png', TABLET_301_OUT_DIR);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 確保無殘留未關閉抽屜引用
    const finalDrawer = await getTabletDrawer(page);
    await expect(finalDrawer).toBeAttached();
  });
});
