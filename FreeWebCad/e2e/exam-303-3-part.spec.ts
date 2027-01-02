/**
 * FreeWebCAD 全 UI 擬真建構 E2E 驗收：303-3 刻度旋轉軸 (15200-1060303 3/3)
 * File: FreeWebCad/e2e/exam-303-3-part.spec.ts
 *
 * 嚴格遵守 Playbook §5 & §6 與 GEMINI.md 最高憲法：
 * - 100% 透過真實 Playwright UI 事件操作完成三階段建模：
 *   Stage 1 (303-3-1.stp): 旋轉主體 + 尾端軸向Ø3深50孔 + 橫向Ø3通孔 + 前端Ø6孔 + 六角AF6 + Ø7×30°錐孔
 *   Stage 2 (303-3-2.stp): 100×短刻劃 + 20×中刻劃 + 10×長刻劃環狀陣列
 *   Stage 3 (303-3-3.stp): 雙箭頭符號半側 + 16.2°基準面鏡射 + 0.01沿弧排字 + 0~9環列數字 + 2×R0.5圓角 + 6×0.5×45°倒角
 * - 嚴禁透過 window.__test_bridge__ 寫入任何 store / 草圖 / 特徵。
 */

import { test, expect, type Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TransferableMeshPayload } from '../src/types/worker-rpc';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  moveSketch2D,
  clickWorld3D,
  sketch2DToCanvasScreen,
  world3DToCanvasScreen,
  enterSketchOnDatumPlaneUI,
  selectSketchRibbonToolUI,
  placeSmartDimensionUI,
  addSketchRelationViaUI,
  confirmSketchViaUI,
  getSolidHealthSnapshot,
  setStandardViewUI,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  createNewDocumentUI,
  type Point2D,
  type Point3D,
} from './helpers/fullUiCadHelper';
import { measureGroundTruthStepNode } from './helpers/stepTruthNode';

const click2D = (page: Page, pt: Point2D) => clickSketch2D(page, pt.x, pt.y);
const screen2D = (page: Page, pt: Point2D) => sketch2DToCanvasScreen(page, pt.x, pt.y);
const click3D = (page: Page, pt: Point3D) => clickWorld3D(page, pt.x, pt.y, pt.z);
const screen3D = (page: Page, pt: Point3D) => world3DToCanvasScreen(page, pt.x, pt.y, pt.z);

// ---------------------------------------------------------------------------
// 303-3 精確幾何常數（對齊 src/workers/__tests__/exam-303-3-headless.occt.test.ts）
// ---------------------------------------------------------------------------
const DEG = Math.PI / 180;
const SQRT3 = Math.sqrt(3);
const HEX_RADIUS = 6 / SQRT3; // 3.4641016151377544

function bevelTickCorners(
  sStart: number,
  sEnd: number,
  nOuter = -0.2,
  nInner = 0.1
): { p1: Point2D; p2: Point2D; p3: Point2D; p4: Point2D } {
  const L = Math.hypot(3, 5);
  const tx = -3 / L;
  const ty = -5 / L;
  const nx = 5 / L;
  const ny = -3 / L;
  const pt = (s: number, n: number): Point2D => ({
    x: 3 + s * tx + n * nx,
    y: 15 + s * ty + n * ny,
  });
  return {
    p1: pt(sStart, nOuter),
    p2: pt(sEnd, nOuter),
    p3: pt(sEnd, nInner),
    p4: pt(sStart, nInner),
  };
}

function intersectRayOriginCircle(p0: Point2D, dir: Point2D, radius: number): Point2D {
  const a = dir.x * dir.x + dir.y * dir.y;
  const b = 2 * (p0.x * dir.x + p0.y * dir.y);
  const c = p0.x * p0.x + p0.y * p0.y - radius * radius;
  const disc = b * b - 4 * a * c;
  if (disc < 0) throw new Error(`intersectRayOriginCircle: disc=${disc}`);
  const sqrtD = Math.sqrt(disc);
  const s = Math.min(
    ...[(-b - sqrtD) / (2 * a), (-b + sqrtD) / (2 * a)].filter((v) => v > 0)
  );
  return { x: p0.x + s * dir.x, y: p0.y + s * dir.y };
}

function computeHalfSymbolPoints() {
  const theta1 = (90 + 14.4) * DEG;
  const er: Point2D = { x: Math.cos(theta1), y: Math.sin(theta1) };
  const et: Point2D = { x: Math.sin(theta1), y: -Math.cos(theta1) };
  const toXY = (r: number, t: number): Point2D => ({
    x: r * er.x + t * et.x,
    y: r * er.y + t * et.y,
  });
  const dirToXY = (dr: number, dt: number): Point2D => ({
    x: dr * er.x + dt * et.x,
    y: dr * er.y + dt * et.y,
  });

  const w = 0.05;
  const bBL = toXY(4.25, -w);
  const bTL = toXY(5.75, -w);
  const bTR = toXY(5.75, +w);
  const bBR = toXY(4.25, +w);

  const tipO = toXY(5.0, +w);
  const du = dirToXY(Math.cos(60 * DEG), Math.sin(60 * DEG));
  const nu = dirToXY(Math.sin(60 * DEG), -Math.cos(60 * DEG));
  const a1 = toXY(5.0 + w / Math.sin(60 * DEG), +w);
  const a2: Point2D = { x: tipO.x + du.x + w * nu.x, y: tipO.y + du.y + w * nu.y };
  const a3: Point2D = { x: tipO.x + du.x - w * nu.x, y: tipO.y + du.y - w * nu.y };
  const a4 = intersectRayOriginCircle({ x: tipO.x - w * nu.x, y: tipO.y - w * nu.y }, du, 5.05);

  const thetaEnd = theta1 - 2.0 / 5.0;
  const a5: Point2D = { x: 5.05 * Math.cos(thetaEnd), y: 5.05 * Math.sin(thetaEnd) };
  const a6: Point2D = { x: 4.95 * Math.cos(thetaEnd), y: 4.95 * Math.sin(thetaEnd) };

  const dl = dirToXY(-Math.cos(55 * DEG), Math.sin(55 * DEG));
  const nl = dirToXY(Math.sin(55 * DEG), Math.cos(55 * DEG));
  const a7 = intersectRayOriginCircle({ x: tipO.x + w * nl.x, y: tipO.y + w * nl.y }, dl, 4.95);
  const a8: Point2D = { x: tipO.x + dl.x + w * nl.x, y: tipO.y + dl.y + w * nl.y };
  const a9: Point2D = { x: tipO.x + dl.x - w * nl.x, y: tipO.y + dl.y - w * nl.y };
  const a10 = toXY(5.0 - w / Math.sin(55 * DEG), +w);

  const angA4 = Math.atan2(a4.y, a4.x);
  const angA7 = Math.atan2(a7.y, a7.x);
  const arcOuterMid = {
    x: 5.05 * Math.cos(0.5 * (thetaEnd + angA4)),
    y: 5.05 * Math.sin(0.5 * (thetaEnd + angA4)),
  };
  const arcInnerMid = {
    x: 4.95 * Math.cos(0.5 * (thetaEnd + angA7)),
    y: 4.95 * Math.sin(0.5 * (thetaEnd + angA7)),
  };

  return {
    bBL,
    bTL,
    bTR,
    bBR,
    a1,
    a2,
    a3,
    a4,
    a5,
    a6,
    a7,
    a8,
    a9,
    a10,
    arcOuterMid,
    arcInnerMid,
  };
}

function sortedSpansDesc(bb: { min: Point3D; max: Point3D } | null): [number, number, number] {
  if (!bb) throw new Error('boundingBox is null');
  return [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z].sort((a, b) => b - a) as [
    number,
    number,
    number,
  ];
}

// ---------------------------------------------------------------------------
// 100% UI 操作輔助函式
// ---------------------------------------------------------------------------

async function getCanvasBox(page: Page) {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Error('找不到 3D Canvas');
  return box;
}

async function openFeatureFromTabUI(page: Page, buttonLabel: string): Promise<void> {
  const header = page.locator('header');
  await header.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
  const btn = header
    .locator('button')
    .filter({ has: page.locator('span', { hasText: new RegExp(`^${buttonLabel}$`) }) })
    .first();
  await expect(btn).toBeVisible({ timeout: 5000 });
  await btn.click();
  await page.waitForTimeout(150);
}

async function confirmPropertyManagerUI(page: Page, timeoutMs = 150_000): Promise<void> {
  const leftDock = page.locator('aside').first();
  const confirmBtn = leftDock.locator('button[title*="確認"]').first();
  await expect(confirmBtn).toBeVisible({ timeout: 10000 });
  await confirmBtn.click();
  await waitForCadAndSolverIdle(page, timeoutMs);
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
  await waitForCameraStable(page, 60);
}

async function setCheckboxByLabelText(
  page: Page,
  labelSubstr: string,
  checked: boolean
): Promise<void> {
  const leftDock = page.locator('aside').first();
  const cb = leftDock.locator('label', { hasText: labelSubstr }).locator('input[type="checkbox"]').first();
  await expect(cb).toBeVisible({ timeout: 5000 });
  if ((await cb.isChecked()) !== checked) {
    await cb.click();
    await page.waitForTimeout(60);
  }
}

async function selectSketchInCurrentPM(page: Page, sketchNameExactOrPrefix: string): Promise<void> {
  const leftDock = page.locator('aside').first();
  const selects = leftDock.locator('select');
  await expect(selects.first()).toBeVisible({ timeout: 5000 });
  const match = await selects.evaluateAll((els, prefix) => {
    for (let idx = 0; idx < els.length; idx++) {
      const opts = Array.from((els[idx] as HTMLSelectElement).options);
      const hit =
        opts.find((o) => o.text.startsWith(prefix + ' ')) ??
        opts.find((o) => o.text.includes(prefix));
      if (hit) {
        return { index: idx, value: hit.value };
      }
    }
    return null;
  }, sketchNameExactOrPrefix);
  expect(match, `在面板下拉選單找不到草圖: ${sketchNameExactOrPrefix}`).not.toBeNull();
  await selects.nth(match!.index).selectOption(match!.value);
  await page.waitForTimeout(80);
}

async function frameSketchBoxUI(
  page: Page,
  minU: number,
  minV: number,
  maxU: number,
  maxV: number,
  targetMinPxWidth = 380
): Promise<void> {
  const box = await getCanvasBox(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const mid: Point2D = { x: 0.5 * (minU + maxU), y: 0.5 * (minV + maxV) };
  const corners: Point2D[] = [
    { x: minU, y: minV },
    { x: maxU, y: minV },
    { x: maxU, y: maxV },
    { x: minU, y: maxV },
  ];

  const panToMid = async () => {
    for (let p = 0; p < 10; p++) {
      const mScr = await screen2D(page, mid);
      const dx = box.width / 2 - mScr.canvasRelX;
      const dy = box.height / 2 - mScr.canvasRelY;
      if (Math.hypot(dx, dy) <= 35) break;
      const stepX = Math.max(-box.width * 0.35, Math.min(box.width * 0.35, dx));
      const stepY = Math.max(-box.height * 0.35, Math.min(box.height * 0.35, dy));
      await page.keyboard.down('Shift');
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(cx + stepX, cy + stepY, { steps: 6 });
      await page.mouse.up({ button: 'middle' });
      await page.keyboard.up('Shift');
      await waitForCameraStable(page, 60);
    }
  };
  await panToMid();

  for (let iter = 0; iter < 24; iter++) {
    const sc = await Promise.all(corners.map((c) => screen2D(page, c)));
    const xs = sc.map((s) => s.canvasRelX);
    const ys = sc.map((s) => s.canvasRelY);
    const spanPxX = Math.max(...xs) - Math.min(...xs);
    const spanPxY = Math.max(...ys) - Math.min(...ys);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const outOfBounds =
      minX < box.width * 0.06 ||
      maxX > box.width * 0.94 ||
      minY < box.height * 0.14 ||
      maxY > box.height * 0.94;

    if (outOfBounds || spanPxX > box.width * 0.82 || spanPxY > box.height * 0.78) {
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -180);
      await waitForCameraStable(page, 60);
      await panToMid();
      continue;
    }

    if (spanPxX < targetMinPxWidth && spanPxY < box.height * 0.62) {
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, 180);
      await waitForCameraStable(page, 60);
      await panToMid();
      continue;
    }
    break;
  }
}

async function setConstructionModeUI(page: Page, enabled: boolean): Promise<void> {
  // 若仍有選取中的圖元，先點左側面板「取消選取」，避免「建構線」按鈕誤將已選圖元轉換成建構線
  const clearSelBtn = page.locator('aside').first().getByRole('button', { name: '取消選取', exact: true });
  if (await clearSelBtn.isVisible().catch(() => false)) {
    await clearSelBtn.click();
    await page.waitForTimeout(40);
  }
  const btn = page
    .locator('header button')
    .filter({ has: page.locator('span', { hasText: /^建構線$/ }) })
    .first();
  await expect(btn).toBeVisible({ timeout: 5000 });
  const isActive = await btn.evaluate((el) => el.className.includes('bg-blue-600'));
  if (isActive !== enabled) {
    await btn.click();
    await page.waitForTimeout(80);
  }
}

async function setSketchSnapAndAutoUI(
  page: Page,
  snapEnabled: boolean,
  autoEnabled: boolean
): Promise<void> {
  const cur = await page.evaluate(() => ({
    snap: Boolean(window.__test_bridge__?.useSketchStore.getState().snapEnabled),
    auto: Boolean(window.__test_bridge__?.useSketchStore.getState().autoConstraintsEnabled),
  }));
  if (cur.snap !== snapEnabled) {
    const snapBtn = page.locator('header').getByRole('button', { name: '幾何吸附', exact: true });
    await expect(snapBtn).toBeVisible({ timeout: 5000 });
    await snapBtn.click();
    await page.waitForTimeout(30);
  }
  if (cur.auto !== autoEnabled) {
    const autoBtn = page.locator('header').getByRole('button', { name: '自動約束', exact: true });
    await expect(autoBtn).toBeVisible({ timeout: 5000 });
    await autoBtn.click();
    await page.waitForTimeout(30);
  }
}

async function drawLineSegmentsUI(page: Page, points: Point2D[], close = false): Promise<void> {
  await selectSketchRibbonToolUI(page, '直線');
  for (const pt of points) {
    await click2D(page, pt);
  }
  if (close && points.length >= 2) {
    await click2D(page, points[0]);
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(40);
}

async function drawMixedPolylineUI(
  page: Page,
  vertices: { pt: Point2D; snap: boolean; auto: boolean }[]
): Promise<void> {
  if (vertices.length === 0) return;
  await selectSketchRibbonToolUI(page, '直線');
  for (const v of vertices) {
    await setSketchSnapAndAutoUI(page, v.snap, v.auto);
    await click2D(page, v.pt);
  }
  await page.keyboard.press('Escape');
  await setSketchSnapAndAutoUI(page, true, true);
  await page.waitForTimeout(40);
}

async function drawCenterPointArcUI(
  page: Page,
  center: Point2D,
  start: Point2D,
  viaOnArc: Point2D,
  end: Point2D,
  options: { snapCenter?: boolean; snapStart?: boolean; snapEnd?: boolean } = {}
): Promise<void> {
  const { snapCenter = false, snapStart = true, snapEnd = false } = options;
  const keepAuto = snapCenter || snapStart || snapEnd;
  await selectSketchRibbonToolUI(page, '圓心起訖弧', '選擇圓弧類型');
  await setSketchSnapAndAutoUI(page, snapCenter, keepAuto);
  await click2D(page, center);
  await setSketchSnapAndAutoUI(page, snapStart, keepAuto);
  await click2D(page, start);
  await setSketchSnapAndAutoUI(page, snapEnd, keepAuto);
  await moveSketch2D(page, viaOnArc.x, viaOnArc.y);
  await click2D(page, end);
  await setSketchSnapAndAutoUI(page, true, true);
}

async function expectSketchEntityCount(page: Page, expectedCount: number, label: string): Promise<void> {
  const snap = await page.evaluate(() => {
    const ents = window.__test_bridge__?.useSketchStore.getState().entities ?? {};
    const diag = Object.values(ents)
      .filter((e) => !e.isConstruction && e.type === 'LINE')
      .map((e) => {
        const l = e as { id: string; start: Point2D; end: Point2D };
        return {
          id: l.id,
          sx: +l.start.x.toFixed(4),
          sy: +l.start.y.toFixed(4),
          ex: +l.end.x.toFixed(4),
          ey: +l.end.y.toFixed(4),
          len: +Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y).toFixed(4),
        };
      });
    return { count: Object.keys(ents).length, lines: diag };
  });
  if (snap.count !== expectedCount) {
    console.info(`[Sketch ${label} lines]`, JSON.stringify(snap.lines));
  }
  expect(snap.count, `草圖 ${label} 圖元數量異常 (expected=${expectedCount}, got=${snap.count})`).toBe(
    expectedCount
  );
}

async function checkClosedSketchGeometryUI(page: Page, label: string): Promise<void> {
  const isAlreadyFully = await page.evaluate(
    () => window.__test_bridge__?.useSketchStore.getState().solverStatus === 'FULLY_CONSTRAINED'
  );
  const leftDock = page.locator('aside').first();
  const healBtn = leftDock.locator('button:has-text("一鍵自動補齊重合")').first();
  if (!isAlreadyFully && (await healBtn.isVisible())) {
    await healBtn.click();
    await waitForCadAndSolverIdle(page);
  }
  const report = await page.evaluate(() => {
    const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
    const lines = ents
      .filter((e) => !e.isConstruction && e.type === 'LINE')
      .map((e) => e as { id: string; start: Point2D; end: Point2D });
    const zeroLen = lines.filter((l) => Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y) <= 1e-3);
    // 檢查端點配對
    const pts: { id: string; p: Point2D }[] = [];
    for (const l of lines) {
      pts.push({ id: l.id, p: l.start }, { id: l.id, p: l.end });
    }
    const unmatched: { id: string; p: Point2D; minD: number }[] = [];
    for (let i = 0; i < pts.length; i++) {
      let minD = Infinity;
      for (let j = 0; j < pts.length; j++) {
        if (i === j) continue;
        const d = Math.hypot(pts[i].p.x - pts[j].p.x, pts[i].p.y - pts[j].p.y);
        if (d < minD) minD = d;
      }
      if (minD > 1e-3) {
        unmatched.push({ id: pts[i].id, p: pts[i].p, minD: +minD.toFixed(5) });
      }
    }
    return {
      lineCount: lines.length,
      zeroLenCount: zeroLen.length,
      unmatched,
      lines: lines.map((l) => [
        +l.start.x.toFixed(3),
        +l.start.y.toFixed(3),
        +l.end.x.toFixed(3),
        +l.end.y.toFixed(3),
      ]),
    };
  });
  if (report.zeroLenCount > 0 || report.unmatched.length > 0) {
    console.error(`[Sketch Geometry Defect ${label}]`, JSON.stringify(report));
  }
  expect(report.zeroLenCount, `${label} 出現零長度線段`).toBe(0);
  expect(report.unmatched, `${label} 出現未閉合端點`).toEqual([]);
}

/**
 * 在斜面草圖（草圖7/8/9）繪製精確對齊錐面 (3,15)->(0,10) 且法向深度固定 nOuter=-0.2 / nInner=+0.1 之刻度矩形
 */
async function drawExactBevelTickSketchUI(
  page: Page,
  sStart: number,
  sEnd: number,
  label: string
): Promise<void> {
  await frameSketchBoxUI(page, -3.5, -1.0, 4.5, 16.5, 420);
  await setConstructionModeUI(page, true);
  // L1: (0,0) -> (0,10) 顯式垂直長 10；bevel: (3,15) -> (0,10) 兩端點獨立無冗餘閉環
  await drawMixedPolylineUI(page, [
    { pt: { x: 0, y: 0 }, snap: true, auto: true },
    { pt: { x: 0, y: 10 }, snap: false, auto: true },
  ]);
  await drawMixedPolylineUI(page, [
    { pt: { x: 3, y: 15 }, snap: false, auto: false },
    { pt: { x: 0, y: 10 }, snap: true, auto: true },
  ]);
  await setConstructionModeUI(page, false);

  const hasVertL1 = await page.evaluate(() => {
    const cs = Object.values(window.__test_bridge__?.useSketchStore.getState().constraints ?? {});
    return cs.some((c) => c.type === 'VERTICAL');
  });
  if (!hasVertL1) {
    await addSketchRelationViaUI(page, [{ x: 0, y: 5 }], '垂直');
  }

  await placeSmartDimensionUI(page, [{ x: 0, y: 5 }], { x: -1.2, y: 5 }, '10');

  const getLiveBevelStart = () =>
    page.evaluate(() => {
      const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
      const cons = ents.filter((e) => e.isConstruction && e.type === 'LINE') as {
        id: string;
        start: Point2D;
        end: Point2D;
      }[];
      const bevel = cons.find((l) => Math.hypot(l.start.x - 3, l.start.y - 15) < 0.3);
      return bevel ? bevel.start : { x: 3, y: 15 };
    });

  await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, await getLiveBevelStart()], { x: 1.5, y: 16.2 }, '3');
  await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, await getLiveBevelStart()], { x: -2.2, y: 7.5 }, '15');
  await page
    .waitForFunction(
      () => window.__test_bridge__?.useSketchStore.getState().solverStatus === 'FULLY_CONSTRAINED',
      undefined,
      { timeout: 5000 }
    )
    .catch(() => {});

  const bevelLineDiag = await page.evaluate(() => {
    const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
    const cons = ents.filter((e) => e.isConstruction && e.type === 'LINE') as {
      id: string;
      start: Point2D;
      end: Point2D;
    }[];
    const bevel = cons.find(
      (l) =>
        Math.hypot(l.start.x - 3, l.start.y - 15) < 0.2 &&
        Math.hypot(l.end.x - 0, l.end.y - 10) < 0.2
    );
    const st = window.__test_bridge__?.useSketchStore.getState();
    return {
      bevel: bevel ? { s: bevel.start, e: bevel.end } : null,
      dof: st?.solverDof,
      status: st?.solverStatus,
    };
  });
  console.info(`[${label} bevel]`, JSON.stringify(bevelLineDiag));
  expect(bevelLineDiag.bevel, `${label} 找不到建構斜線`).not.toBeNull();
  expect(
    Math.hypot(bevelLineDiag.bevel!.s.x - 3, bevelLineDiag.bevel!.s.y - 15),
    `${label} bevel 起點未精準收斂於 (3,15): ${JSON.stringify(bevelLineDiag)}`
  ).toBeLessThan(1e-8);
  expect(
    Math.hypot(bevelLineDiag.bevel!.e.x - 0, bevelLineDiag.bevel!.e.y - 10),
    `${label} bevel 終點未精準收斂於 (0,10): ${JSON.stringify(bevelLineDiag)}`
  ).toBeLessThan(1e-8);

  const { p1, p2, p3, p4 } = bevelTickCorners(sStart, sEnd);
  const L = Math.hypot(3, 5);
  const sPick = sStart < 1.5 ? 4.8 : 1.2;
  const bevelPick: Point2D = {
    x: 3 + sPick * (-3 / L),
    y: 15 + sPick * (-5 / L),
  };
  const outerMid = { x: 0.5 * (p1.x + p2.x), y: 0.5 * (p1.y + p2.y) };
  const innerMid = { x: 0.5 * (p3.x + p4.x), y: 0.5 * (p3.y + p4.y) };
  const end12Mid = { x: 0.5 * (p2.x + p3.x), y: 0.5 * (p2.y + p3.y) };
  const end41Mid = { x: 0.5 * (p4.x + p1.x), y: 0.5 * (p4.y + p1.y) };

  // 先緊密對準刻度矩形本身繪製並施加兩端正交（無位移）
  const tickMinX = Math.min(p1.x, p2.x, p3.x, p4.x) - 0.35;
  const tickMaxX = Math.max(p1.x, p2.x, p3.x, p4.x) + 0.35;
  const tickMinY = Math.min(p1.y, p2.y, p3.y, p4.y) - 0.35;
  const tickMaxY = Math.max(p1.y, p2.y, p3.y, p4.y) + 0.35;
  await frameSketchBoxUI(page, tickMinX, tickMinY, tickMaxX, tickMaxY, 440);

  await drawMixedPolylineUI(page, [
    { pt: p1, snap: false, auto: true },
    { pt: p2, snap: false, auto: true },
    { pt: p3, snap: false, auto: true },
    { pt: p4, snap: false, auto: true },
    { pt: p1, snap: true, auto: true },
  ]);

  await addSketchRelationViaUI(page, [end12Mid, innerMid], '正交');
  await addSketchRelationViaUI(page, [end41Mid, innerMid], '正交');

  // 再納入 bevelPick 施加平行與法向深度 0.1 / 0.2 與外邊長約束（每次讀即時座標避免求解偏移失靶）
  const boxMinX = Math.min(-0.6, p1.x, p2.x, p3.x, p4.x, bevelPick.x) - 0.6;
  const boxMaxX = Math.max(3.4, p1.x, p2.x, p3.x, p4.x, bevelPick.x) + 0.6;
  const boxMinY = Math.min(9.5, p1.y, p2.y, p3.y, p4.y, bevelPick.y) - 0.5;
  const boxMaxY = Math.max(15.5, p1.y, p2.y, p3.y, p4.y, bevelPick.y) + 0.5;
  await frameSketchBoxUI(page, boxMinX, boxMinY, boxMaxX, boxMaxY, 440);

  const findLiveSeg = (targetMid: Point2D) =>
    page.evaluate((mid) => {
      const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
      const solids = ents.filter((e) => !e.isConstruction && e.type === 'LINE') as {
        id: string;
        start: Point2D;
        end: Point2D;
      }[];
      let best = solids[0];
      let bestD = Infinity;
      for (const l of solids) {
        const mx = 0.5 * (l.start.x + l.end.x);
        const my = 0.5 * (l.start.y + l.end.y);
        const d = Math.hypot(mx - mid.x, my - mid.y);
        if (d < bestD) {
          bestD = d;
          best = l;
        }
      }
      return {
        start: best.start,
        end: best.end,
        mid: { x: 0.5 * (best.start.x + best.end.x), y: 0.5 * (best.start.y + best.end.y) },
      };
    }, targetMid);

  const liveInner1 = await findLiveSeg(innerMid);
  await addSketchRelationViaUI(page, [liveInner1.mid, bevelPick], '平行');
  const liveOuter1 = await findLiveSeg(outerMid);
  await addSketchRelationViaUI(page, [liveOuter1.mid, bevelPick], '平行');

  const liveInner2 = await findLiveSeg(innerMid);
  await placeSmartDimensionUI(
    page,
    [liveInner2.start, bevelPick],
    { x: liveInner2.start.x + 1.2, y: liveInner2.start.y - 0.5 },
    '0.1'
  );
  const liveOuter2 = await findLiveSeg(outerMid);
  await placeSmartDimensionUI(
    page,
    [liveOuter2.start, bevelPick],
    { x: liveOuter2.start.x - 1.8, y: liveOuter2.start.y + 0.5 },
    '0.2'
  );

  // 唯讀檢驗內側邊兩端點皆精準落在 nInner = +0.1 面上
  const nInnerCheck = await page.evaluate(() => {
    const st = window.__test_bridge__?.useSketchStore.getState();
    const ents = Object.values(st?.entities ?? {});
    const solids = ents.filter((e) => !e.isConstruction && e.type === 'LINE') as {
      start: Point2D;
      end: Point2D;
    }[];
    const normLen = Math.hypot(3, 5);
    const tx = -3 / normLen;
    const ty = -5 / normLen;
    const nx = 5 / normLen;
    const ny = -3 / normLen;
    const nDist = (p: Point2D) => (p.x - 3) * nx + (p.y - 15) * ny;
    const sDist = (p: Point2D) => (p.x - 3) * tx + (p.y - 15) * ty;
    return {
      dof: st?.solverDof,
      status: st?.solverStatus,
      segs: solids.map((l) => ({
        ns: +nDist(l.start).toFixed(10),
        ne: +nDist(l.end).toFixed(10),
        ss: +sDist(l.start).toFixed(8),
        se: +sDist(l.end).toFixed(8),
      })),
    };
  });
  console.info(`[${label} exactCheck]`, JSON.stringify(nInnerCheck));
  const hasExactInner = nInnerCheck.segs.some(
    (seg) => Math.abs(seg.ns - 0.1) < 1e-8 && Math.abs(seg.ne - 0.1) < 1e-8
  );
  expect(hasExactInner, `${label} 內側邊未對齊 nInner=0.1: ${JSON.stringify(nInnerCheck)}`).toBe(
    true
  );

  await expectSketchEntityCount(page, 6, label);
}

async function orbitToDirUI(
  page: Page,
  targetDir: Point3D,
  lookAtTarget: Point3D = { x: 0, y: 0, z: -41 }
): Promise<void> {
  const len = Math.hypot(targetDir.x, targetDir.y, targetDir.z);
  const nx = targetDir.x / len;
  const ny = targetDir.y / len;
  const nz = targetDir.z / len;
  const box = await getCanvasBox(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  for (let iter = 0; iter < 16; iter++) {
    const camState = await page.evaluate((target) => {
      const bridge = window.__test_bridge__;
      if (!bridge?.viewportController) throw new Error('viewportController not ready');
      const ctrl = bridge.viewportController;
      const cam = ctrl.activeCamera;
      if (ctrl.controls && target) {
        ctrl.controls.target.set(target.x, target.y, target.z);
        ctrl.controls.update();
      }
      cam.updateMatrixWorld();
      const pos = cam.position;
      const t = ctrl.controls?.target ?? { x: 0, y: 0, z: 0 };
      const dx = pos.x - t.x;
      const dy = pos.y - t.y;
      const dz = pos.z - t.z;
      const d = Math.hypot(dx, dy, dz) || 1;
      const forward = { x: -dx / d, y: -dy / d, z: -dz / d };
      const worldUp = { x: 0, y: 1, z: 0 };
      const rx = forward.y * worldUp.z - forward.z * worldUp.y;
      const ry = forward.z * worldUp.x - forward.x * worldUp.z;
      const rz = forward.x * worldUp.y - forward.y * worldUp.x;
      const rLen = Math.hypot(rx, ry, rz) || 1;
      const right = { x: rx / rLen, y: ry / rLen, z: rz / rLen };
      const up = {
        x: right.y * forward.z - right.z * forward.y,
        y: right.z * forward.x - right.x * forward.z,
        z: right.x * forward.y - right.y * forward.x,
      };
      return { curDir: { x: dx / d, y: dy / d, z: dz / d }, right, up };
    }, lookAtTarget);

    const dot =
      camState.curDir.x * nx + camState.curDir.y * ny + camState.curDir.z * nz;
    if (dot > 0.998) break;

    const dRight = nx * camState.right.x + ny * camState.right.y + nz * camState.right.z;
    const dUp = nx * camState.up.x + ny * camState.up.y + nz * camState.up.z;
    const dragX = Math.max(-180, Math.min(180, -dRight * 260));
    const dragY = Math.max(-140, Math.min(140, dUp * 260));
    if (Math.hypot(dragX, dragY) < 2) break;

    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(cx + dragX, cy + dragY, { steps: 10 });
    await page.mouse.up({ button: 'middle' });
    await waitForCameraStable(page, 60);
  }
}

interface EdgePickCandidate {
  localIndex: number;
  pts: Point3D[];
}

async function findSolidEdgesInMesh(
  page: Page,
  filterFnBody: string,
  preferDir: Point3D = { x: 1, y: 1, z: 0 }
): Promise<EdgePickCandidate[]> {
  return page.evaluate(
    ({ fnSrc, pDir }) => {
      const filter = new Function('e', `return (${fnSrc})(e);`) as (e: {
        localIndex: number;
        start: Point3D;
        end: Point3D;
        mid: Point3D;
        length: number;
        min: Point3D;
        max: Point3D;
      }) => boolean;
      const st = window.__test_bridge__?.useCadStore.getState();
      const tipId = st?.document?.bodies[0]?.tipFeatureId;
      const payloads = (st?.meshPayloads ?? []).filter(
        (p: TransferableMeshPayload) =>
          p.bodyKind !== 'SURFACE' && p.bodyKind !== 'CURVE' && p.edgePositions.length > 0
      );
      const solid =
        payloads.find((p: TransferableMeshPayload) => p.featureId === tipId) ??
        payloads[payloads.length - 1];
      if (!solid?.edgeIdMap || !solid.edgePositions) return [];

      const segsByEdge = new Map<number, Point3D[]>();
      const segCount = solid.edgeIdMap.length;
      for (let s = 0; s < segCount; s++) {
        const eIdx = solid.edgeIdMap[s];
        let arr = segsByEdge.get(eIdx);
        if (!arr) {
          arr = [];
          segsByEdge.set(eIdx, arr);
        }
        const p0 = {
          x: solid.edgePositions[s * 6],
          y: solid.edgePositions[s * 6 + 1],
          z: solid.edgePositions[s * 6 + 2],
        };
        const p1 = {
          x: solid.edgePositions[s * 6 + 3],
          y: solid.edgePositions[s * 6 + 4],
          z: solid.edgePositions[s * 6 + 5],
        };
        if (arr.length === 0) arr.push(p0);
        arr.push(p1);
      }

      const out: EdgePickCandidate[] = [];
      for (const [eIdx, poly] of segsByEdge.entries()) {
        if (poly.length < 2) continue;
        let total = 0;
        const cum = [0];
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        for (let i = 0; i < poly.length; i++) {
          minX = Math.min(minX, poly[i].x);
          minY = Math.min(minY, poly[i].y);
          minZ = Math.min(minZ, poly[i].z);
          maxX = Math.max(maxX, poly[i].x);
          maxY = Math.max(maxY, poly[i].y);
          maxZ = Math.max(maxZ, poly[i].z);
          if (i > 0) {
            total += Math.hypot(
              poly[i].x - poly[i - 1].x,
              poly[i].y - poly[i - 1].y,
              poly[i].z - poly[i - 1].z
            );
            cum.push(total);
          }
        }
        const interp = (u: number): Point3D => {
          const target = u * total;
          for (let i = 1; i < cum.length; i++) {
            if (cum[i] >= target || i === cum.length - 1) {
              const d = cum[i] - cum[i - 1] || 1;
              const r = Math.max(0, Math.min(1, (target - cum[i - 1]) / d));
              return {
                x: poly[i - 1].x + r * (poly[i].x - poly[i - 1].x),
                y: poly[i - 1].y + r * (poly[i].y - poly[i - 1].y),
                z: poly[i - 1].z + r * (poly[i].z - poly[i - 1].z),
              };
            }
          }
          return poly[0];
        };
        const start = poly[0];
        const end = poly[poly.length - 1];
        const mid = interp(0.5);
        if (
          !filter({
            localIndex: eIdx,
            start,
            end,
            mid,
            length: total,
            min: { x: minX, y: minY, z: minZ },
            max: { x: maxX, y: maxY, z: maxZ },
          })
        ) {
          continue;
        }
        const samples = Array.from({ length: 24 }, (_, idx) => (idx + 0.5) / 24).map(interp);
        samples.sort(
          (a, b) =>
            b.x * pDir.x + b.y * pDir.y + b.z * pDir.z - (a.x * pDir.x + a.y * pDir.y + a.z * pDir.z)
        );
        out.push({ localIndex: eIdx, pts: samples.slice(0, 12) });
      }
      return out;
    },
    { fnSrc: filterFnBody, pDir: preferDir }
  );
}

async function pick3DEdgesUI(page: Page, candidates: EdgePickCandidate[]): Promise<void> {
  const box = await getCanvasBox(page);
  const leftDock = page.locator('aside').first();
  for (const edge of candidates) {
    let picked = false;
    for (const pt of edge.pts) {
      const scr = await screen3D(page, pt);
      if (
        scr.canvasRelX < 8 ||
        scr.canvasRelX > box.width - 8 ||
        scr.canvasRelY < 8 ||
        scr.canvasRelY > box.height - 8
      ) {
        continue;
      }
      const before = await page.evaluate(
        () => window.__test_bridge__?.useCadStore.getState().selectedSubShapes.length ?? 0
      );
      await click3D(page, pt);
      await page.waitForTimeout(80);
      const after = await page.evaluate(() =>
        (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? []).map(
          (s) => `${s.subType}:${s.localIndex}`
        )
      );
      if (after.length === before + 1 && after.includes(`EDGE:${edge.localIndex}`)) {
        picked = true;
        break;
      }
      // 若誤點到已選邊線導致取消選取，再點同一點補回，避免數量少算
      if (after.length < before) {
        await click3D(page, pt);
        await page.waitForTimeout(80);
        continue;
      }
      // 若誤點到非目標邊線，立即點擊面板最後一列移除並重試下一個取樣點
      if (after.length > before) {
        const removeBtns = leftDock.locator('button[title="移除此項目"], button[title="移除此邊線"]');
        const cnt = await removeBtns.count();
        if (cnt > 0) {
          await removeBtns.nth(cnt - 1).click();
          await page.waitForTimeout(60);
        }
      }
    }
    expect(picked, `無法選取目標邊線 EDGE <${edge.localIndex}>`).toBe(true);
  }
}

async function logMilestone(page: Page, label: string, expectedFaces?: number): Promise<void> {
  const info = await page.evaluate(() => {
    const st = window.__test_bridge__?.useCadStore.getState();
    const tipId = st?.document?.bodies[0]?.tipFeatureId;
    const payloads = (st?.meshPayloads ?? []).filter(
      (x) => x.bodyKind !== 'SURFACE' && x.bodyKind !== 'CURVE' && x.facePositions.length > 0
    );
    const p = payloads.find((x) => x.featureId === tipId) ?? payloads[payloads.length - 1];
    const fSet = new Set<number>();
    if (p?.faceIdMap) for (let i = 0; i < p.faceIdMap.length; i++) fSet.add(p.faceIdMap[i]);
    return {
      faces: fSet.size,
      errKeys: Object.keys(st?.featureErrors ?? {}),
    };
  });
  const snap = await getSolidHealthSnapshot(page);
  console.info(
    `[303-3 Milestone ${label}] faces=${info.faces} vol=${(snap.brepVolume ?? snap.volume).toFixed(3)} errs=${info.errKeys.length}`
  );
  expect(info.errKeys, `${label} 出現 featureErrors`).toEqual([]);
  if (expectedFaces !== undefined) {
    expect(info.faces, `${label} 面數應為 ${expectedFaces}，實測 ${info.faces}`).toBe(expectedFaces);
  }
}

// ---------------------------------------------------------------------------
// 303-3 階段二全 UI Playwright E2E
// ---------------------------------------------------------------------------

test.describe('Exam 303-3 刻度旋轉軸 — 階段二全 UI 模擬驗證', () => {
  test.setTimeout(1_200_000);

  test('Stage 1 → Stage 2 → Stage 3 全 UI 建構與雙重 STEP 驗收', async ({ page }) => {
    const monitor = attachCadErrorMonitor(page);
    await page.goto('/');
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30_000,
    });
    await waitForCadAndSolverIdle(page, 20_000);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // =========================================================================
    // STAGE 1: 303-3-1.stp（旋轉主體 + 軸向Ø3 + 橫向Ø3 + 前端Ø6/六角/Ø7錐孔）
    // =========================================================================
    // Step 1: 草圖1（右基準面 X=0, u=-Z, v=+Y）：旋轉主體截面（先畫實線輪廓並達完全約束，再畫旋轉軸以免底部重合冗餘）
    await enterSketchOnDatumPlaneUI(page, '右基準面');

    // 左端法蘭/軸肩細部放大 [-2, -2, 20, 17]
    await frameSketchBoxUI(page, -2, -2, 20, 17, 450);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
      { pt: { x: 0, y: 10 }, snap: false, auto: true },
      { pt: { x: 3, y: 15 }, snap: false, auto: true },
      { pt: { x: 5, y: 15 }, snap: false, auto: true },
      { pt: { x: 5, y: 8.5 }, snap: false, auto: true },
      { pt: { x: 14, y: 8.5 }, snap: false, auto: true },
      { pt: { x: 14, y: 6 }, snap: false, auto: true },
      { pt: { x: 17.5, y: 6 }, snap: false, auto: true },
      { pt: { x: 17.5, y: 7 }, snap: false, auto: true },
    ]);

    // 長軸段 (17.5, 7) -> (57, 7)
    await frameSketchBoxUI(page, 14, 2, 60, 11, 450);
    await drawMixedPolylineUI(page, [
      { pt: { x: 17.5, y: 7 }, snap: true, auto: true },
      { pt: { x: 57, y: 7 }, snap: false, auto: true },
    ]);

    // 右端 M12 軸段與 Ø7×5 尾孔 [54, -2, 85, 10]
    await frameSketchBoxUI(page, 54, -2, 85, 10, 440);
    await drawMixedPolylineUI(page, [
      { pt: { x: 57, y: 7 }, snap: true, auto: true },
      { pt: { x: 57, y: 6 }, snap: false, auto: true },
      { pt: { x: 82, y: 6 }, snap: false, auto: true },
      { pt: { x: 82, y: 3.5 }, snap: false, auto: true },
      { pt: { x: 77, y: 3.5 }, snap: false, auto: true },
      { pt: { x: 77, y: 0 }, snap: false, auto: true },
    ]);

    // 底部回閉 (77, 0) -> (0, 0)
    await frameSketchBoxUI(page, -4, -3, 86, 18, 450);
    await drawMixedPolylineUI(page, [
      { pt: { x: 77, y: 0 }, snap: true, auto: true },
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
    ]);

    // 確保 14 條軸對齊實線皆具備精準 H/V 約束（避免 snap:false 漏掉導致垂直階梯成 89.99999° 錐面）
    const missingHv = await page.evaluate(() => {
      const st = window.__test_bridge__?.useSketchStore.getState();
      const ents = Object.values(st?.entities ?? {}).filter(
        (e) => !e.isConstruction && e.type === 'LINE'
      ) as { id: string; start: Point2D; end: Point2D }[];
      const cs = Object.values(st?.constraints ?? {});
      const out: { id: string; rel: '水平' | '垂直'; mid: Point2D }[] = [];
      for (const l of ents) {
        const dx = Math.abs(l.end.x - l.start.x);
        const dy = Math.abs(l.end.y - l.start.y);
        const mx = 0.5 * (l.start.x + l.end.x);
        const my = 0.5 * (l.start.y + l.end.y);
        if (dx < 0.2 && dy > 0.3) {
          const hasV = cs.some((c) => c.type === 'VERTICAL' && c.targets.some((t) => t.entityId === l.id));
          if (!hasV) out.push({ id: l.id, rel: '垂直', mid: { x: mx, y: my } });
        } else if (dy < 0.2 && dx > 0.3) {
          const hasH = cs.some((c) => c.type === 'HORIZONTAL' && c.targets.some((t) => t.entityId === l.id));
          if (!hasH) out.push({ id: l.id, rel: '水平', mid: { x: mx, y: my } });
        }
      }
      return out;
    });
    for (const item of missingHv) {
      await frameSketchBoxUI(page, item.mid.x - 4, item.mid.y - 4, item.mid.x + 4, item.mid.y + 4, 380);
      await addSketchRelationViaUI(page, [item.mid], item.rel);
    }

    // 尺寸鎖定關鍵半徑與軸向分段長度
    await frameSketchBoxUI(page, -3, -3, 25, 18, 460);
    await placeSmartDimensionUI(page, [{ x: 0, y: 5 }], { x: -1.5, y: 5 }, '10');
    await placeSmartDimensionUI(page, [{ x: 4, y: 15 }], { x: 4, y: 16.5 }, '2');
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: 3, y: 15 }],
      { x: 1.5, y: 16.5 },
      '3'
    );
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: 4, y: 15 }],
      { x: -2.2, y: 7.5 },
      '15'
    );
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: 9.5, y: 8.5 }],
      { x: 11.5, y: -1.5 },
      '8.5'
    );
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: 14, y: 7.25 }],
      { x: 7, y: 12.0 },
      '14'
    );
    await placeSmartDimensionUI(page, [{ x: 15.75, y: 6 }], { x: 15.75, y: 4.2 }, '3.5');
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: 15.75, y: 6 }],
      { x: 2.0, y: 3.0 },
      '6'
    );
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: 20, y: 7 }],
      { x: 22, y: 3.5 },
      '7'
    );

    await frameSketchBoxUI(page, -4, -3, 86, 18, 450);
    await placeSmartDimensionUI(page, [{ x: 37, y: 7 }], { x: 37, y: 10 }, '39.5');
    await placeSmartDimensionUI(page, [{ x: 69.5, y: 6 }], { x: 69.5, y: 9 }, '25');
    await frameSketchBoxUI(page, 54, 2, 62, 10, 420);
    await placeSmartDimensionUI(page, [{ x: 57, y: 6.5 }], { x: 55.2, y: 6.5 }, '1');
    await frameSketchBoxUI(page, 74, -2, 84, 8, 400);
    await placeSmartDimensionUI(page, [{ x: 79.5, y: 3.5 }], { x: 79.5, y: 5.0 }, '5');
    await placeSmartDimensionUI(page, [{ x: 77, y: 1.75 }], { x: 75.5, y: 1.75 }, '3.5');

    // 最後繪製水平旋轉建構中心線 (0,0)->(86,0)，避免 (77,0) 誤吸產生冗餘
    await frameSketchBoxUI(page, -4, -3, 90, 18, 450);
    await setConstructionModeUI(page, true);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
      { pt: { x: 86, y: 0 }, snap: false, auto: true },
    ]);
    await setConstructionModeUI(page, false);
    const axisHasHoriz = await page.evaluate(() => {
      const st = window.__test_bridge__?.useSketchStore.getState();
      const cons = Object.values(st?.entities ?? {}).find(
        (e) => e.isConstruction && e.type === 'LINE'
      );
      if (!cons) return true;
      const cs = Object.values(st?.constraints ?? {});
      return cs.some((c) => c.type === 'HORIZONTAL' && c.targets.some((t) => t.entityId === cons.id));
    });
    if (!axisHasHoriz) {
      await addSketchRelationViaUI(page, [{ x: 84, y: 0 }], '水平');
    }

    await page
      .waitForFunction(
        () => window.__test_bridge__?.useSketchStore.getState().solverStatus === 'FULLY_CONSTRAINED',
        undefined,
        { timeout: 5000 }
      )
      .catch(() => {});
    const sk1Diag = await page.evaluate(() => {
      const st = window.__test_bridge__?.useSketchStore.getState();
      const verts = Object.values(st?.entities ?? {})
        .filter((e) => !e.isConstruction && e.type === 'LINE')
        .map((e) => e as { start: Point2D; end: Point2D })
        .filter((l) => Math.abs(l.start.x - l.end.x) < 0.2)
        .map((l) => ({ x: +l.start.x.toFixed(6), dx: Math.abs(l.start.x - l.end.x) }));
      return { status: st?.solverStatus, dof: st?.solverDof, maxVertDx: Math.max(...verts.map((v) => v.dx)) };
    });
    console.info('[草圖1 diag]', JSON.stringify(sk1Diag));
    expect(sk1Diag.maxVertDx, `草圖1 垂直邊傾斜過大: ${JSON.stringify(sk1Diag)}`).toBeLessThan(1e-9);

    await expectSketchEntityCount(page, 16, '草圖1-旋轉主體截面');
    await checkClosedSketchGeometryUI(page, '草圖1-旋轉主體截面');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '旋轉填料');
    await selectSketchInCurrentPM(page, '草圖1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.1-rev-base', 14);

    // Step 2: 草圖2（前基準面反轉法向 -Z, 偏移 +82 => Z=-82, normal=-Z）：尾端 Ø3 深 50 軸向孔
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await header.getByRole('button', { name: '反轉法向' }).click();
    await header.getByLabel('草圖附著偏移').fill('82');
    await page.waitForTimeout(120);
    await waitForCameraStable(page, 60);
    await frameSketchBoxUI(page, -6, -6, 6, 6, 360);
    await selectSketchRibbonToolUI(page, '點');
    await click2D(page, { x: 0, y: 0 });
    await expectSketchEntityCount(page, 1, '草圖2-尾端Ø3孔位');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '螺紋孔精靈');
    await leftDock.getByRole('button', { name: '簡單直孔' }).click();
    await leftDock.locator('select').nth(0).selectOption('NONE');
    const holeInputs2 = leftDock.locator('input[type="text"]');
    await holeInputs2.nth(0).fill('3');
    await holeInputs2.nth(1).fill('50');
    await holeInputs2.nth(2).fill('118');
    await leftDock.getByRole('button', { name: '草圖點/圓心' }).click();
    await selectSketchInCurrentPM(page, '草圖2');
    await leftDock.getByTestId('hole-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 45000);
    await monitor.assertClean();
    await logMilestone(page, 'S1.2-hole-axial-d3', 16);

    // Step 3: 草圖3（上基準面 Y=0, u=+X, v=-Z）：橫向 Ø3 貫穿孔 (u=0, v=37)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -5, -2, 5, 42, 400);
    await selectSketchRibbonToolUI(page, '圓形');
    await setSketchSnapAndAutoUI(page, true, true);
    await click2D(page, { x: 0, y: 37 });
    await setSketchSnapAndAutoUI(page, false, false);
    await click2D(page, { x: 1.5, y: 37 });
    await page.keyboard.press('Escape');
    await setSketchSnapAndAutoUI(page, true, true);
    await placeSmartDimensionUI(page, [{ x: 1.5, y: 37 }], { x: 3.5, y: 39 }, '3');
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: 0, y: 37 }],
      { x: 3.5, y: 18.5 },
      '37'
    );
    await expectSketchEntityCount(page, 1, '草圖3-橫向Ø3通孔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖3');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pocket-depth-input').fill('20');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.3-pocket-cross-d3', 19);

    // Step 4a: 草圖4（前基準面 Z=0）：前端 Ø6 深 8 中心底孔
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -6, -6, 6, 6, 360);
    await selectSketchRibbonToolUI(page, '點');
    await click2D(page, { x: 0, y: 0 });
    await expectSketchEntityCount(page, 1, '草圖4-前端Ø6孔位');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '螺紋孔精靈');
    await leftDock.getByRole('button', { name: '簡單直孔' }).click();
    await leftDock.locator('select').nth(0).selectOption('NONE');
    const holeInputs4 = leftDock.locator('input[type="text"]');
    await holeInputs4.nth(0).fill('6');
    await holeInputs4.nth(1).fill('8');
    await holeInputs4.nth(2).fill('118');
    await leftDock.getByRole('button', { name: '草圖點/圓心' }).click();
    await selectSketchInCurrentPM(page, '草圖4');
    await leftDock.getByTestId('hole-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 45000);
    await monitor.assertClean();
    await logMilestone(page, 'S1.4a-hole-front-d6', 21);

    // Step 4b: 草圖5（前基準面 Z=0）：正六角對邊 6 深 8 除料
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -5.5, -5.5, 5.5, 5.5, 420);
    await selectSketchRibbonToolUI(page, '正多邊形');
    const sidesInput = leftDock.locator('input[type="number"]').first();
    await expect(sidesInput).toBeVisible({ timeout: 5000 });
    await sidesInput.fill('6');
    // 「內切圓」對應 sketchDrawCurveTools polygonMode==='INSCRIBED' (Rv=R, startAngle=theta0)
    await leftDock.getByRole('button', { name: /內切圓/ }).click();
    await setSketchSnapAndAutoUI(page, false, false);
    await click2D(page, { x: 0.4, y: 0.4 });
    await click2D(page, { x: 0.4 + HEX_RADIUS, y: 0.4 });
    await setSketchSnapAndAutoUI(page, true, true);
    await leftDock.locator('button[title*="完成多邊形"]').click();
    // 先鎖定上邊水平與對邊距離 AF = 6.0 mm（此時中心在 (0.4, 0.4)，距 refCircle 頂部尚有 0.46 mm 不會誤點圓周），再重合至原點 (0,0)
    await addSketchRelationViaUI(page, [{ x: 0.4, y: 3.4 }], '水平');
    await placeSmartDimensionUI(
      page,
      [{ x: 0.4, y: -2.6 }, { x: 0.4, y: 3.4 }],
      { x: 4.9, y: 0.4 },
      '6'
    );
    await addSketchRelationViaUI(page, [{ x: 0, y: 0 }, { x: 0.4, y: 0.4 }], '重合');
    await expectSketchEntityCount(page, 8, '草圖5-前端六角孔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖5');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('8');
    await leftDock.locator('button[title="反轉方向"]').click();
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.4b-pocket-hex-af6', 32);

    // Step 5: 草圖6（前基準面 Z=0）：前端 Ø7、30° 錐孔除料 (深 8、向內拔模 15°)
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -5.5, -5.5, 5.5, 5.5, 400);
    await selectSketchRibbonToolUI(page, '圓形');
    await setSketchSnapAndAutoUI(page, false, false);
    await click2D(page, { x: 0.4, y: 0.4 });
    await click2D(page, { x: 3.9, y: 0.4 });
    await page.keyboard.press('Escape');
    await setSketchSnapAndAutoUI(page, true, true);
    await placeSmartDimensionUI(page, [{ x: 0.4, y: 3.9 }], { x: 4.5, y: 4.5 }, '7');
    await addSketchRelationViaUI(page, [{ x: 0, y: 0 }, { x: 0.4, y: 0.4 }], '重合');
    await expectSketchEntityCount(page, 1, '草圖6-前端Ø7錐孔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖6');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('8');
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByTestId('pocket-draft-toggle').check();
    await leftDock.getByTestId('pocket-draft-angle-input').fill('15');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.5-pocket-csink-d7', 33);

    // =========================================================================
    // STAGE 2: 303-3-2.stp（100×短刻劃 + 20×中刻劃 + 10×長刻劃環狀陣列）
    // =========================================================================
    // Step 6a: 草圖7（右基準面 X=0）：短刻劃種子槽 (s∈[-0.35, 3.0], MID_PLANE 0.1)
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await drawExactBevelTickSketchUI(page, -0.35, 3.0, '草圖7-短刻劃種子');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖7');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pocket-depth-input').fill('0.1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.6a-pocket-tick-short', 37);

    // Step 6b: 100× 短刻劃環狀陣列（Z 軸 360°）
    await openFeatureFromTabUI(page, '環狀陣列');
    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    const clear6b = leftDock.getByTestId('pattern-scope-clear');
    if (await clear6b.isVisible()) await clear6b.click();
    await leftDock.locator('label', { hasText: '伸長除料4' }).locator('input[type="checkbox"]').first().check();
    await leftDock.getByRole('button', { name: 'Z 軸', exact: true }).click();
    await leftDock.locator('label', { hasText: '總角度' }).locator('..').locator('input').fill('360');
    await leftDock.locator('label', { hasText: '實例數' }).locator('..').locator('input').fill('100');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page, 180_000);
    await monitor.assertClean();
    await logMilestone(page, 'S2.6b-pattern-tick-100', 433);

    // Step 7: 草圖8（右基準面 X=0）：中刻劃延伸 (s∈[2.95, 4.5]) + 20× 環狀陣列
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await drawExactBevelTickSketchUI(page, 2.95, 4.5, '草圖8-中刻劃延伸');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖8');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pocket-depth-input').fill('0.1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.7a-pocket-tick-med');

    await openFeatureFromTabUI(page, '環狀陣列');
    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    const clear7 = leftDock.getByTestId('pattern-scope-clear');
    if (await clear7.isVisible()) await clear7.click();
    await leftDock.locator('label', { hasText: '伸長除料5' }).locator('input[type="checkbox"]').first().check();
    await leftDock.getByRole('button', { name: 'Z 軸', exact: true }).click();
    await leftDock.locator('label', { hasText: '總角度' }).locator('..').locator('input').fill('360');
    await leftDock.locator('label', { hasText: '實例數' }).locator('..').locator('input').fill('20');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page, 120_000);
    await monitor.assertClean();
    await logMilestone(page, 'S2.7-pattern-tick-20', 433);

    // Step 8: 草圖9（右基準面 X=0）：長刻劃延伸 (s∈[4.45, 5.5]) + 10× 環狀陣列
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await drawExactBevelTickSketchUI(page, 4.45, 5.5, '草圖9-長刻劃延伸');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖9');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pocket-depth-input').fill('0.1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.8a-pocket-tick-long');

    await openFeatureFromTabUI(page, '環狀陣列');
    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    const clear8 = leftDock.getByTestId('pattern-scope-clear');
    if (await clear8.isVisible()) await clear8.click();
    await leftDock.locator('label', { hasText: '伸長除料6' }).locator('input[type="checkbox"]').first().check();
    await leftDock.getByRole('button', { name: 'Z 軸', exact: true }).click();
    await leftDock.locator('label', { hasText: '總角度' }).locator('..').locator('input').fill('360');
    await leftDock.locator('label', { hasText: '實例數' }).locator('..').locator('input').fill('10');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page, 120_000);
    await monitor.assertClean();
    await logMilestone(page, 'S2.8-pattern-tick-10', 433);

    // =========================================================================
    // STAGE 3: 303-3-3.stp（雙箭頭符號鏡射 + 刻字0.01與0~9 + R0.5圓角 + 0.5×45°倒角）
    // =========================================================================
    // Step 9: 草圖10（前基準面 Z=0）：雙箭頭符號半側輪廓
    const sym = computeHalfSymbolPoints();
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -2.5, 3.6, 1.5, 6.4, 460);
    await drawMixedPolylineUI(page, [
      { pt: sym.bBL, snap: false, auto: true },
      { pt: sym.bTL, snap: false, auto: true },
      { pt: sym.bTR, snap: false, auto: true },
      { pt: sym.a1, snap: false, auto: true },
      { pt: sym.a2, snap: false, auto: true },
      { pt: sym.a3, snap: false, auto: true },
      { pt: sym.a4, snap: false, auto: true },
    ]);

    // 外弧 R5.05 (a4 -> a5)：視埠必須包含圓心 (0,0)
    await frameSketchBoxUI(page, -2.2, -0.6, 1.6, 5.8, 440);
    await drawCenterPointArcUI(page, { x: 0, y: 0 }, sym.a4, sym.arcOuterMid, sym.a5, {
      snapCenter: true,
      snapStart: true,
      snapEnd: false,
    });

    // 箭桿尾端短邊 a5 -> a6 (放大避免 0.1mm 誤吸)
    await frameSketchBoxUI(
      page,
      sym.a6.x - 0.6,
      sym.a6.y - 0.6,
      sym.a5.x + 0.6,
      sym.a5.y + 0.6,
      420
    );
    await drawMixedPolylineUI(page, [
      { pt: sym.a5, snap: true, auto: true },
      { pt: sym.a6, snap: false, auto: true },
    ]);

    // 內弧 R4.95 (a6 -> a7)：視埠必須包含圓心 (0,0)
    await frameSketchBoxUI(page, -2.2, -0.6, 1.6, 5.8, 440);
    await drawCenterPointArcUI(page, { x: 0, y: 0 }, sym.a6, sym.arcInnerMid, sym.a7, {
      snapCenter: true,
      snapStart: true,
      snapEnd: false,
    });

    // 下箭翼與底邊閉合 a7 -> a8 -> a9 -> a10 -> bBR -> bBL
    await frameSketchBoxUI(page, -2.4, 3.6, 0.8, 5.8, 460);
    await drawMixedPolylineUI(page, [
      { pt: sym.a7, snap: true, auto: true },
      { pt: sym.a8, snap: false, auto: true },
      { pt: sym.a9, snap: false, auto: true },
      { pt: sym.a10, snap: false, auto: true },
      { pt: sym.bBR, snap: false, auto: true },
      { pt: sym.bBL, snap: true, auto: true },
    ]);

    // 鎖定 R5.05 與 R4.95 精確弧半徑（緊密縮放區分兩同心弧 0.1mm 間距）
    await frameSketchBoxUI(page, -1.5, 4.1, 1.3, 5.7, 440);
    await placeSmartDimensionUI(page, [sym.arcOuterMid], { x: -0.2, y: 5.5 }, '5.05');
    await placeSmartDimensionUI(page, [sym.arcInnerMid], { x: -0.2, y: 4.3 }, '4.95');
    await expectSketchEntityCount(page, 14, '草圖10-雙箭頭符號半側');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖10');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('0.1');
    await leftDock.locator('button[title="反轉方向"]').click();
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.9-pocket-symbol-half', 448);

    // Step 10: 建立 16.2° 鏡射基準面 (右基準面繞 Z 軸旋轉 +16.2°) 並鏡射符號
    await openFeatureFromTabUI(page, '基準面');
    await leftDock.getByTestId('datum-mode-angle').click();
    await leftDock.getByLabel('第一參考平面').selectOption('plane-right');
    await leftDock.getByLabel('旋轉軸').selectOption('axis-z');
    await leftDock.getByTestId('datum-angle-input').fill('16.2');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '鏡射');
    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    const clear10 = leftDock.getByTestId('pattern-scope-clear');
    if (await clear10.isVisible()) await clear10.click();
    await leftDock.locator('label', { hasText: '伸長除料7' }).locator('input[type="checkbox"]').first().check();
    const mirrorCustomSelect = leftDock.locator('select').first();
    await expect(mirrorCustomSelect).toBeVisible({ timeout: 5000 });
    const mirrorOpt = await mirrorCustomSelect.locator('option', { hasText: '基準面4' }).getAttribute('value');
    expect(mirrorOpt).toBeTruthy();
    await mirrorCustomSelect.selectOption(mirrorOpt!);
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.10-mirror-symbol', 463);

    // Step 11a: 草圖11（前基準面 Z=0）：「0.01」沿 R4 圓弧 (30°~75°) 刻字
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -1.5, -1.5, 5.5, 5.5, 420);
    await setConstructionModeUI(page, true);
    await drawCenterPointArcUI(
      page,
      { x: 0, y: 0 },
      { x: 4 * Math.cos(30 * DEG), y: 4 * Math.sin(30 * DEG) },
      { x: 4 * Math.cos(52.5 * DEG), y: 4 * Math.sin(52.5 * DEG) },
      { x: 4 * Math.cos(75 * DEG), y: 4 * Math.sin(75 * DEG) },
      { snapCenter: true, snapStart: false, snapEnd: false }
    );
    await page.keyboard.press('Escape');
    await setConstructionModeUI(page, false);
    await placeSmartDimensionUI(
      page,
      [{ x: 4 * Math.cos(52.5 * DEG), y: 4 * Math.sin(52.5 * DEG) }],
      { x: 3.5, y: 3.8 },
      '4'
    );

    await selectSketchRibbonToolUI(page, '文字');
    await expect(leftDock).toContainText('草圖文字 (Sketch Text)');
    await leftDock.getByTestId('sketch-text-input').fill('0.01');
    await leftDock.getByTestId('sketch-text-height-input').fill('2');
    await leftDock.getByTestId('sketch-text-spacing-input').fill('0.72');
    await leftDock.getByRole('button', { name: '置中' }).click();
    const guideSelect = leftDock.getByTestId('sketch-text-guide-select');
    const arcOptVal = await guideSelect.locator('option').nth(1).getAttribute('value');
    expect(arcOptVal).toBeTruthy();
    await guideSelect.selectOption(arcOptVal!);
    await leftDock.getByTestId('sketch-text-place-btn').click();
    await leftDock.getByTestId('sketch-text-confirm-btn').click();
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖11');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('0.1');
    await leftDock.locator('button[title="反轉方向"]').click();
    await confirmPropertyManagerUI(page, 120_000);
    await monitor.assertClean();
    await logMilestone(page, 'S3.11a-pocket-text-001', 564);

    // Step 11b: 草圖12（前基準面 Z=0）：「0~9」環列於 R6.8 (Ø13.6) 每 36° 順時針
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -9.5, -9.5, 9.5, 9.5, 440);
    await setSketchSnapAndAutoUI(page, false, false);
    for (let d = 0; d < 10; d++) {
      const phi = (90 - d * 36) * DEG;
      const tangentDeg = -d * 36;
      const origin = { x: 6.8 * Math.cos(phi), y: 6.8 * Math.sin(phi) };
      await selectSketchRibbonToolUI(page, '文字');
      await leftDock.getByTestId('sketch-text-input').fill(String(d));
      await leftDock.getByTestId('sketch-text-height-input').fill('2.5');
      await leftDock.getByTestId('sketch-text-spacing-input').fill('0.8');
      await leftDock.getByTestId('sketch-text-angle-input').fill(String(tangentDeg));
      await leftDock.getByRole('button', { name: '置中' }).click();
      await click2D(page, origin);
      await leftDock.getByTestId('sketch-text-confirm-btn').click();
    }
    await setSketchSnapAndAutoUI(page, true, true);
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖12');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('0.1');
    await leftDock.locator('button[title="反轉方向"]').click();
    await confirmPropertyManagerUI(page, 180_000);
    await monitor.assertClean();
    await logMilestone(page, 'S3.11b-pocket-text-digits', 826);

    // Step 12a: 2 處 R0.5 內凹圓角 ((Z=-5, R=8.5) 與 (Z=-14, R=6.0))
    await setDatumVisibilityUI(page, false);
    await openFeatureFromTabUI(page, '圓角');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.38, y: 0.32, z: -0.87 }, { x: 0, y: 0, z: -10 });
    {
      const box = await getCanvasBox(page);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let z = 0; z < 2; z++) {
        await page.mouse.wheel(0, 220);
        await page.waitForTimeout(50);
      }
      await waitForCameraStable(page, 80);
    }
    const filletEdges = await findSolidEdgesInMesh(
      page,
      'e => { const r = Math.hypot(e.mid.x, e.mid.y); const flat = Math.abs(e.start.z - e.end.z) < 0.05; return flat && ((Math.abs(e.mid.z + 5) < 0.08 && Math.abs(r - 8.5) < 0.25) || (Math.abs(e.mid.z + 14) < 0.08 && Math.abs(r - 6.0) < 0.25)); }',
      { x: 0.38, y: 0.32, z: -0.87 }
    );
    expect(filletEdges.length).toBe(2);
    await pick3DEdgesUI(page, filletEdges);
    await expect(leftDock).toContainText('2 項已選取');
    await leftDock.getByTestId('fillet-tangent-toggle').uncheck();
    await leftDock.getByTestId('fillet-radius-input').fill('0.5');
    await confirmPropertyManagerUI(page, 120_000);
    await monitor.assertClean();
    await logMilestone(page, 'S3.12a-fillet-r05', 828);

    // Step 12b: 6 處未標註 0.5×45° 去角
    // 5 條面向 -Z 的圓邊: (Z=-5,R15), (Z=-14,R8.5), (Z=-57,R7), (Z=-82,R6), (Z=-82,R3.5)
    // 1 條面向 +Z 的圓邊: (Z=-17.5,R7)
    await openFeatureFromTabUI(page, '倒角');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.52, y: 0.44, z: -0.73 }, { x: 0, y: 0, z: -41 });
    {
      const box = await getCanvasBox(page);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let z = 0; z < 2; z++) {
        await page.mouse.wheel(0, 220);
        await page.waitForTimeout(50);
      }
      await waitForCameraStable(page, 80);
    }
    const chamferRearEdges = await findSolidEdgesInMesh(
      page,
      'e => { const r = Math.hypot(e.mid.x, e.mid.y); const flat = Math.abs(e.start.z - e.end.z) < 0.05; const targets = [[-5, 15.0], [-14, 8.5], [-57, 7.0], [-82, 6.0], [-82, 3.5]]; return flat && targets.some(([tz, tr]) => Math.abs(e.mid.z - tz) < 0.08 && Math.abs(r - tr) < 0.35); }',
      { x: 0.52, y: 0.44, z: -0.73 }
    );
    expect(chamferRearEdges.length).toBe(5);
    await pick3DEdgesUI(page, chamferRearEdges);
    await expect(leftDock).toContainText('5 條已選取');

    // 切至斜前視角過越 R15 法蘭遮擋，拾取面向 +Z 之 (Z=-17.5, R7)
    await orbitToDirUI(page, { x: 0.65, y: 0.55, z: 0.52 }, { x: 0, y: 0, z: -17.5 });
    {
      const box = await getCanvasBox(page);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let z = 0; z < 2; z++) {
        await page.mouse.wheel(0, 220);
        await page.waitForTimeout(50);
      }
      await waitForCameraStable(page, 80);
    }
    const chamferFrontEdge = await findSolidEdgesInMesh(
      page,
      'e => Math.abs(e.start.z - e.end.z) < 0.05 && Math.abs(e.mid.z + 17.5) < 0.08 && Math.abs(Math.hypot(e.mid.x, e.mid.y) - 7.0) < 0.35',
      { x: 0.65, y: 0.55, z: 0.52 }
    );
    expect(chamferFrontEdge.length).toBe(1);
    await pick3DEdgesUI(page, chamferFrontEdge);
    await expect(leftDock).toContainText('6 條已選取');
    await leftDock.locator('input[placeholder="1.5 mm"]').first().fill('0.5');
    await confirmPropertyManagerUI(page, 120_000);
    await monitor.assertClean();
    await logMilestone(page, 'S3.12b-chamfer-05', 834);

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    await setStandardViewUI(page, 'ISO');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '303-3-stage3-final.png', 'test-results/303-3');

    // 閘門一：UI 匯出 STEP 幾何／拓撲硬比對 303-3-3.stp
    const exported = await exportStepViaUI(page, 'exam-303-3-e2e', 'test-results/303-3');
    const stepContent = fs.readFileSync(exported.filePath, 'utf8');
    const stepReport = inspectStepFileContent(stepContent);
    const linearExtrusionSurfaces = (stepContent.match(/SURFACE_OF_LINEAR_EXTRUSION/g) || []).length;
    const truth = await measureGroundTruthStepNode(
      path.resolve(process.cwd(), 'e2e/fixtures/303-3-3.stp')
    );
    const modeledHealth = await getSolidHealthSnapshot(page);
    const modeledBrepReport = await measureGroundTruthStepNode(exported.filePath);
    const volErrPct = (Math.abs(modeledHealth.volume - truth.volume) / truth.volume) * 100;
    const brepVolErrPct =
      (Math.abs(modeledBrepReport.volume - truth.volume) / truth.volume) * 100;

    console.info('[303-3 Gate 1]', {
      solids: stepReport.solids,
      faces: stepReport.faces,
      P: stepReport.planes,
      C: stepReport.cylindricalSurfaces,
      K: stepReport.conicalSurfaces,
      TR: stepReport.toroidalSurfaces + stepReport.surfaceOfRevolution,
      B_LE: stepReport.bsplineSurfaces + linearExtrusionSurfaces,
      meshVol: +modeledHealth.volume.toFixed(2),
      brepVol: +modeledBrepReport.volume.toFixed(2),
      truthVol: +truth.volume.toFixed(2),
      volErrPct: +volErrPct.toFixed(3),
      brepVolErrPct: +brepVolErrPct.toFixed(3),
      spans: stepReport.bbox.sortedSpans.map((v) => +v.toFixed(3)),
      truthSpans: truth.report.bbox.sortedSpans.map((v) => +v.toFixed(3)),
    });

    expect(stepReport.solids).toBe(1);
    expect(stepReport.faces).toBe(834);
    expect(stepReport.cylindricalSurfaces).toBe(truth.report.cylindricalSurfaces);
    expect(stepReport.conicalSurfaces).toBe(truth.report.conicalSurfaces);
    expect(stepReport.toroidalSurfaces + stepReport.surfaceOfRevolution).toBe(
      truth.report.toroidalSurfaces + truth.report.surfaceOfRevolution
    );
    expect(volErrPct).toBeLessThanOrEqual(2.0);
    expect(brepVolErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(
        Math.abs(stepReport.bbox.sortedSpans[i] - truth.report.bbox.sortedSpans[i])
      ).toBeLessThanOrEqual(0.5);
    }

    // 閘門二：開新文件 ➔ OpenFileDialog 重讀 STEP 往返閉環驗證
    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 30_000);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const openDialog = page.getByRole('dialog', { name: /開啟檔案/ });
    await expect(openDialog).toBeVisible({ timeout: 5000 });
    await openDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await openDialog.getByRole('button', { name: /確認開啟/ }).click();
    await expect(openDialog).toBeHidden({ timeout: 90_000 });
    await waitForCadAndSolverIdle(page, 90_000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    const reimportedSpans = sortedSpansDesc(reimportedHealth.boundingBox);
    console.info('[303-3 Gate 2]', {
      payloadCount: reimportedHealth.payloadCount,
      reimportedSpans: reimportedSpans.map((v) => +v.toFixed(3)),
    });

    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(reimportedSpans[i] - stepReport.bbox.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }

    await setStandardViewUI(page, 'ISO');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '303-3-reimported.png', 'test-results/303-3');
    await monitor.assertClean();
  });
});
