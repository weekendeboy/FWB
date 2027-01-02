/**
 * FreeWebCAD 全 UI 擬真建構 E2E 驗收：303-1 搪孔器本體 (15200-1060303 1/3)
 * File: FreeWebCad/e2e/exam-303-1-part.spec.ts
 *
 * 嚴格遵守 Playbook §5 & §6 與 GEMINI.md 最高憲法：
 * - 100% 透過真實 Playwright UI 事件操作完成三階段建模：
 *   Stage 1 (303-1-1.stp): 迴轉主體 + 底部燕尾槽(R0.3/退刀槽) + 1mm 窄縫 + 兩側 76mm 平面切削
 *   Stage 2 (303-1-2.stp): 頂部階梯內孔 + 1×45°倒角 + 中心圓角矩形深槽 + 水平階梯橫孔 + 底 Ø5 孔 + 雙 M8×1.25 螺紋孔
 *   Stage 3 (303-1-3.stp): 30°刻劃線 + B-Spline 數字「0」刻字 + 外緣 Ø86 100× 滾花直槽環狀陣列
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
  orbitViewportUI,
  sketch2DToCanvasScreen,
  world3DToCanvasScreen,
  world3DToSketch2D,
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
// 303-1 精確幾何常數（對齊 src/workers/__tests__/exam-303-1-headless.occt.test.ts）
// ---------------------------------------------------------------------------
const DEG = Math.PI / 180;
const SQRT3 = Math.sqrt(3);

// Stage 1 常數
const Y_TOP_RIM = 64 - 6 * Math.tan(30 * DEG); // 60.535898384862245
const X_CORNER = (18.141 + 8) / 2 + 4 * SQRT3; // 19.99870321061912
const Y_STEP = 14.5 - (X_CORNER - 12.5) * SQRT3; // 1.511867013627099
const R_CORNER = 0.3;
const CX_DOVE = X_CORNER - R_CORNER * SQRT3; // 19.479087968348456
const CY_DOVE = 14.5 - R_CORNER; // 14.2
const TX_DOVE = CX_DOVE + R_CORNER * Math.cos(30 * DEG); // 19.73889558948379
const TY_DOVE = CY_DOVE - R_CORNER * Math.sin(30 * DEG); // 14.05

// Stage 2 常數
const Y_TAPER_END = 60 - (16.5 - 15.25) * Math.tan(30 * DEG); // 59.278312163512966

// Stage 3 常數
const BORE_CENTER: Point2D = { x: 0, y: 32 };
const U_R: Point2D = { x: -Math.sin(30 * DEG), y: Math.cos(30 * DEG) };
const U_T: Point2D = { x: -Math.cos(30 * DEG), y: -Math.sin(30 * DEG) };
const toTickXY = (r: number, t: number): Point2D => ({
  x: BORE_CENTER.x + r * U_R.x + t * U_T.x,
  y: BORE_CENTER.y + r * U_R.y + t * U_T.y,
});
const ZERO_CENTER = toTickXY(17.0, 2.0);

const Z_CHORD = Math.sqrt(43 * 43 - 1 * 1); // 42.98837052040935
const Z_APEX = Z_CHORD - 1.0; // 41.98837052040935
const KNURL_EXT = 0.25;
const HALF_OUTER = 1.0 + KNURL_EXT; // 1.25
const Z_OUTER = Z_CHORD + KNURL_EXT; // 43.23837052040935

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

function buildOvalBSplinePoles(
  center: Point2D,
  rx: number,
  ry: number,
  axisX: Point2D,
  axisY: Point2D,
  segmentCount: number
): Point2D[][] {
  const result: Point2D[][] = [];
  const dTheta = (2 * Math.PI) / segmentCount;
  const k = (4 / 3) * Math.tan(dTheta / 4);
  const toWorld = (lx: number, ly: number): Point2D => ({
    x: center.x + lx * axisX.x + ly * axisY.x,
    y: center.y + lx * axisX.y + ly * axisY.y,
  });
  for (let i = 0; i < segmentCount; i++) {
    const a0 = i * dTheta;
    const a1 = (i + 1) * dTheta;
    const c0 = Math.cos(a0);
    const s0 = Math.sin(a0);
    const c1 = Math.cos(a1);
    const s1 = Math.sin(a1);
    result.push([
      toWorld(rx * c0, ry * s0),
      toWorld(rx * (c0 - k * s0), ry * (s0 + k * c0)),
      toWorld(rx * (c1 + k * s1), ry * (s1 - k * c1)),
      toWorld(rx * c1, ry * s1),
    ]);
  }
  return result;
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

async function confirmPropertyManagerUI(page: Page, timeoutMs = 120_000): Promise<void> {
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
  targetMinPxWidth = 360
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

  for (let p = 0; p < 3; p++) {
    const mScr = await screen2D(page, mid);
    const dx = box.width / 2 - mScr.canvasRelX;
    const dy = box.height / 2 - mScr.canvasRelY;
    if (Math.hypot(dx, dy) > 35) {
      await page.keyboard.down('Shift');
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(cx + dx, cy + dy, { steps: 6 });
      await page.mouse.up({ button: 'middle' });
      await page.keyboard.up('Shift');
      await waitForCameraStable(page, 60);
    } else {
      break;
    }
  }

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
      minY < box.height * 0.06 ||
      maxY > box.height * 0.94;

    if (outOfBounds || spanPxX > box.width * 0.82 || spanPxY > box.height * 0.82) {
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -180);
      await waitForCameraStable(page, 60);
      continue;
    }

    if (spanPxX < targetMinPxWidth && spanPxY < box.height * 0.62) {
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, 180);
      await waitForCameraStable(page, 60);
      continue;
    }
    break;
  }
}

async function setConstructionModeUI(page: Page, enabled: boolean): Promise<void> {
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
  await selectSketchRibbonToolUI(page, '圓心起訖弧', '選擇圓弧類型');
  await setSketchSnapAndAutoUI(page, snapCenter, false);
  await click2D(page, center);
  await setSketchSnapAndAutoUI(page, snapStart, false);
  await click2D(page, start);
  await setSketchSnapAndAutoUI(page, snapEnd, false);
  await moveSketch2D(page, viaOnArc.x, viaOnArc.y);
  await click2D(page, end);
  await setSketchSnapAndAutoUI(page, true, true);
}

async function drawBSplineSegmentUI(
  page: Page,
  poles: Point2D[],
  options: { snapFirst?: boolean; snapLast?: boolean } = {}
): Promise<void> {
  const { snapFirst = false, snapLast = false } = options;
  await selectSketchRibbonToolUI(page, 'B-Spline');
  for (let i = 0; i < poles.length; i++) {
    const snap = (i === 0 && snapFirst) || (i === poles.length - 1 && snapLast);
    await setSketchSnapAndAutoUI(page, snap, false);
    await click2D(page, poles[i]);
  }
  await page.keyboard.press('Enter');
  await setSketchSnapAndAutoUI(page, true, true);
  await page.waitForTimeout(30);
}

async function expectSketchEntityCount(page: Page, expectedCount: number, label: string): Promise<void> {
  const snap = await page.evaluate(() => {
    const ents = window.__test_bridge__?.useSketchStore.getState().entities ?? {};
    return { count: Object.keys(ents).length, ents };
  });
  if (snap.count !== expectedCount) {
    console.error(`[Sketch Mismatch ${label}]`, JSON.stringify(snap.ents));
  }
  expect(snap.count, `草圖 ${label} 圖元數量異常 (expected=${expectedCount}, got=${snap.count})`).toBe(
    expectedCount
  );
}

async function orbitToDirUI(
  page: Page,
  targetDir: Point3D,
  lookAtTarget: Point3D = { x: 0, y: 32, z: 0 }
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
  filterFnBody: string
): Promise<EdgePickCandidate[]> {
  return page.evaluate((fnSrc) => {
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
      out.push({
        localIndex: eIdx,
        pts: [0.5, 0.35, 0.65, 0.22, 0.78].map(interp),
      });
    }
    return out;
  }, filterFnBody);
}

async function pick3DEdgesUI(page: Page, candidates: EdgePickCandidate[]): Promise<void> {
  const box = await getCanvasBox(page);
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
    `[303-1 Milestone ${label}] faces=${info.faces} vol=${(snap.brepVolume ?? snap.volume).toFixed(1)} errs=${info.errKeys.length}`
  );
  expect(info.errKeys, `${label} 出現 featureErrors`).toEqual([]);
  if (expectedFaces !== undefined && info.faces !== expectedFaces) {
    const diag = await page.evaluate(() => {
      const st = window.__test_bridge__?.useCadStore.getState();
      const body = st?.document?.bodies[0];
      const feats = body?.features ?? [];
      return {
        tipFeatureId: body?.tipFeatureId,
        rollbackIndex: st?.rollbackIndex,
        featureStatuses: st?.featureStatuses,
        tailFeatures: feats.slice(-3),
        payloadIds: (st?.meshPayloads ?? []).map((p) => ({
          id: p.featureId,
          bodyKind: p.bodyKind,
          posLen: p.facePositions.length,
        })),
      };
    });
    console.error(`[303-1 Mismatch Diag ${label}]`, JSON.stringify(diag, null, 2));
  }
  if (expectedFaces !== undefined) {
    expect(info.faces, `${label} 面數分歧 (expected=${expectedFaces}, got=${info.faces})`).toBe(
      expectedFaces
    );
  }
}

// ---------------------------------------------------------------------------
// 主測試：從空白文件 100% 全 UI 建模至 303-1-3
// ---------------------------------------------------------------------------
test.describe('Exam 303-1 搪孔器本體 全 UI 參數化建模與雙重 STEP 閘門', () => {
  test('從空白文件全 UI 建模至 303-1-3 完成雙重 STEP 閘門驗收', async ({ page }) => {
    test.setTimeout(360_000);
    await page.setViewportSize({ width: 1280, height: 800 });
    const monitor = attachCadErrorMonitor(page);

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30_000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30_000 });

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // =========================================================================
    // STAGE 1: 303-1-1.stp（迴轉主體 + 底部燕尾槽 + 1mm 窄縫 + 兩側 76mm 平面）
    // =========================================================================
    // Step 1: 草圖1（前基準面）：迴轉主體截面
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -4, -3, 46, 66, 380);
    await setConstructionModeUI(page, true);
    await drawLineSegmentsUI(page, [
      { x: 0, y: 0 },
      { x: 0, y: 64 },
    ]);
    await setConstructionModeUI(page, false);

    // 底段直線 (0,0) -> (39.5,0)，立即施加「水平」約束消除像素斜率殘差，再接 R1.5 圓弧
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: false },
      { pt: { x: 39.5, y: 0 }, snap: false, auto: true },
    ]);
    await addSketchRelationViaUI(page, [{ x: 20, y: 0 }], '水平');
    // 局部放大底部 R1.5 圓角區
    await frameSketchBoxUI(page, 38.0, -0.8, 42.5, 2.8, 360);
    await drawCenterPointArcUI(
      page,
      { x: 39.5, y: 1.5 },
      { x: 39.5, y: 0 },
      arcMidpoint(39.5, 1.5, 1.5, 39.5, 0, 41, 1.5, true),
      { x: 41, y: 1.5 },
      { snapCenter: false, snapStart: true, snapEnd: false }
    );
    // 恢復全輪廓視角畫長直線 (41, 1.5) -> (41, 51)，再局部放大上部頸槽與 30° 倒角區
    await frameSketchBoxUI(page, -4, -3, 46, 66, 380);
    await drawMixedPolylineUI(page, [
      { pt: { x: 41, y: 1.5 }, snap: true, auto: false },
      { pt: { x: 41, y: 51 }, snap: false, auto: true },
    ]);
    await frameSketchBoxUI(page, 36, 49, 45, 65, 340);
    await drawMixedPolylineUI(page, [
      { pt: { x: 41, y: 51 }, snap: true, auto: false },
      { pt: { x: 40, y: 52 }, snap: false, auto: false },
      { pt: { x: 43, y: 55 }, snap: false, auto: false },
      { pt: { x: 43, y: Y_TOP_RIM }, snap: false, auto: true },
      { pt: { x: 37, y: 64 }, snap: false, auto: false },
    ]);
    await frameSketchBoxUI(page, -4, -3, 46, 66, 380);
    await drawMixedPolylineUI(page, [
      { pt: { x: 37, y: 64 }, snap: true, auto: false },
      { pt: { x: 0, y: 64 }, snap: true, auto: true },
    ]);
    await addSketchRelationViaUI(page, [{ x: 18.5, y: 64 }], '水平');
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 64 }, snap: true, auto: true },
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
    ]);
    await expectSketchEntityCount(page, 10, '草圖1-迴轉主體截面');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '旋轉填料');
    await selectSketchInCurrentPM(page, '草圖1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.1-rev-base', 8);

    // Step 2: 草圖2（前基準面）：底部燕尾槽貫穿除料（含 R0.3 內角弧與 20×0.5 退刀槽）
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -22, -2, 22, 17, 460);
    await drawMixedPolylineUI(page, [
      { pt: { x: -12.5, y: -1 }, snap: false, auto: false },
      { pt: { x: 12.5, y: -1 }, snap: false, auto: true },
      { pt: { x: 12.5, y: Y_STEP }, snap: false, auto: true },
      { pt: { x: TX_DOVE, y: TY_DOVE }, snap: false, auto: false },
    ]);
    // 右側 R0.3 內角圓弧局部深放大
    await frameSketchBoxUI(page, 18.8, 13.7, 20.2, 14.9, 360);
    await drawCenterPointArcUI(
      page,
      { x: CX_DOVE, y: CY_DOVE },
      { x: TX_DOVE, y: TY_DOVE },
      arcMidpoint(CX_DOVE, CY_DOVE, R_CORNER, TX_DOVE, TY_DOVE, CX_DOVE, 14.5, true),
      { x: CX_DOVE, y: 14.5 },
      { snapCenter: false, snapStart: true, snapEnd: false }
    );
    // 頂部平面與 20×0.5 退刀槽
    await frameSketchBoxUI(page, -20.5, 13.5, 20.5, 16.0, 480);
    await drawMixedPolylineUI(page, [
      { pt: { x: CX_DOVE, y: 14.5 }, snap: true, auto: false },
      { pt: { x: 10, y: 14.5 }, snap: false, auto: true },
      { pt: { x: 10, y: 15.0 }, snap: false, auto: true },
      { pt: { x: -10, y: 15.0 }, snap: false, auto: true },
      { pt: { x: -10, y: 14.5 }, snap: false, auto: true },
      { pt: { x: -CX_DOVE, y: 14.5 }, snap: false, auto: true },
    ]);
    // 左側 R0.3 內角圓弧局部深放大
    await frameSketchBoxUI(page, -20.2, 13.7, -18.8, 14.9, 360);
    await drawCenterPointArcUI(
      page,
      { x: -CX_DOVE, y: CY_DOVE },
      { x: -CX_DOVE, y: 14.5 },
      arcMidpoint(-CX_DOVE, CY_DOVE, R_CORNER, -CX_DOVE, 14.5, -TX_DOVE, TY_DOVE, true),
      { x: -TX_DOVE, y: TY_DOVE },
      { snapCenter: false, snapStart: true, snapEnd: false }
    );
    // 左側斜壁回閉起點
    await frameSketchBoxUI(page, -22, -2, -11, 16, 360);
    await drawMixedPolylineUI(page, [
      { pt: { x: -TX_DOVE, y: TY_DOVE }, snap: true, auto: false },
      { pt: { x: -12.5, y: Y_STEP }, snap: false, auto: false },
      { pt: { x: -12.5, y: -1 }, snap: true, auto: true },
    ]);
    // 精確鎖定燕尾槽頂部 Y=14.5 確保與 Step 4 側平面底部嚴格共面
    await frameSketchBoxUI(page, -22, -2, 22, 17, 460);
    const healCoincidentBtn = leftDock.locator('button:has-text("一鍵自動補齊重合")').first();
    if (await healCoincidentBtn.isVisible()) {
      await healCoincidentBtn.click();
      await waitForCadAndSolverIdle(page);
    }
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 15, y: 14.5 }], { x: 0, y: 7 }, '14.5');
    await expectSketchEntityCount(page, 12, '草圖2-底部燕尾槽');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖2');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pocket-depth-input').fill('100');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.2-pocket-dovetail', 21);

    // Step 3: 草圖3（前基準面）：底部 1mm 窄縫 (X∈[22,23], Y∈[-1,15])
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, 20, -2, 25, 16, 320);
    await drawMixedPolylineUI(page, [
      { pt: { x: 22, y: -1 }, snap: false, auto: false },
      { pt: { x: 23, y: -1 }, snap: false, auto: true },
      { pt: { x: 23, y: 15 }, snap: false, auto: true },
      { pt: { x: 22, y: 15 }, snap: false, auto: true },
      { pt: { x: 22, y: -1 }, snap: true, auto: true },
    ]);
    await expectSketchEntityCount(page, 4, '草圖3-底部1mm窄縫');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖3');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pocket-depth-input').fill('100');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.3-pocket-slit', 27);

    // Step 4: 草圖4（右基準面）：兩側對稱 76mm 平面切削 (Z=±38, Y∈[14.5, 52.5])
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await frameSketchBoxUI(page, -48, -14, 6, 58, 340);
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await setSketchSnapAndAutoUI(page, false, true);
    await click2D(page, { x: -45, y: 14.5 });
    await click2D(page, { x: -38, y: 52.5 });
    await page.keyboard.press('Escape');
    await setSketchSnapAndAutoUI(page, true, true);
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: -38, y: 14.5 }], { x: -19, y: -10 }, '38');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: -38, y: 14.5 }], { x: 4, y: 7.25 }, '14.5');
    await placeSmartDimensionUI(page, [{ x: -38, y: 33.5 }], { x: -35, y: 33.5 }, '38');
    await placeSmartDimensionUI(page, [{ x: -41.5, y: 52.5 }], { x: -41.5, y: 55.5 }, '7');

    await frameSketchBoxUI(page, -6, -14, 48, 58, 340);
    await selectSketchRibbonToolUI(page, '邊角矩形');
    await setSketchSnapAndAutoUI(page, false, true);
    await click2D(page, { x: 38, y: 14.5 });
    await click2D(page, { x: 45, y: 52.5 });
    await page.keyboard.press('Escape');
    await setSketchSnapAndAutoUI(page, true, true);
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 38, y: 14.5 }], { x: 19, y: -10 }, '38');
    await placeSmartDimensionUI(page, [{ x: 38, y: 33.5 }], { x: 35, y: 33.5 }, '38');
    await placeSmartDimensionUI(page, [{ x: 41.5, y: 52.5 }], { x: 41.5, y: 55.5 }, '7');
    await frameSketchBoxUI(page, -48, 10, 48, 56, 420);
    await addSketchRelationViaUI(page, [{ x: -41.5, y: 14.5 }, { x: 41.5, y: 14.5 }], '共線');

    await expectSketchEntityCount(page, 8, '草圖4-兩側對稱平面');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖4');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pocket-depth-input').fill('100');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.4-pocket-side-flats', 33);

    // =========================================================================
    // STAGE 2: 303-1-2.stp（頂孔 + 1×45°倒角 + 中心矩形槽 + 橫孔 + Ø5 + 2×M8）
    // =========================================================================
    // Step 5: 草圖5（前基準面）：頂部階梯內孔旋轉除料
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -2, 44, 19, 67, 400);
    await setConstructionModeUI(page, true);
    await drawLineSegmentsUI(page, [
      { x: 0, y: 45 },
      { x: 0, y: 66 },
    ]);
    await setConstructionModeUI(page, false);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 65 }, snap: true, auto: false },
      { pt: { x: 16.5, y: 65 }, snap: false, auto: true },
      { pt: { x: 16.5, y: 60 }, snap: false, auto: true },
      { pt: { x: 15.25, y: Y_TAPER_END }, snap: false, auto: false },
      { pt: { x: 15.25, y: 49.5 }, snap: false, auto: true },
      { pt: { x: 16.5, y: 49.5 }, snap: false, auto: true },
      { pt: { x: 16.5, y: 46.5 }, snap: false, auto: true },
      { pt: { x: 0, y: 46.5 }, snap: true, auto: true },
      { pt: { x: 0, y: 65 }, snap: true, auto: true },
    ]);
    await expectSketchEntityCount(page, 9, '草圖5-頂部階梯內孔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '旋轉切除');
    await selectSketchInCurrentPM(page, '草圖5');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.5-groove-top-bore', 39);

    // Step 6: 頂部 Ø33 孔口 1×45° 倒角 (R16.5 @ Y=64)
    await setDatumVisibilityUI(page, false);
    await openFeatureFromTabUI(page, '倒角');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.25, y: 0.88, z: 0.40 }, { x: 0, y: 64, z: 0 });
    const topBoreEdges = await findSolidEdgesInMesh(
      page,
      'e => Math.abs(e.start.y - 64) < 0.05 && Math.abs(e.end.y - 64) < 0.05 && Math.abs(Math.hypot(e.mid.x, e.mid.z) - 16.5) < 0.35'
    );
    expect(topBoreEdges.length).toBe(1);
    await pick3DEdgesUI(page, topBoreEdges);
    await expect(leftDock).toContainText('1 條已選取');
    await leftDock.locator('input[placeholder="1.5 mm"]').first().fill('1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.6-chamfer-top-bore', 40);

    // Step 7: 草圖6（上基準面偏移 Y=+14）：中心圓角矩形深槽 (24×38, R8, 向上除料 34.5 -> Y=48.5)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await header.getByLabel('草圖附著偏移').fill('14');
    await page.waitForTimeout(120);
    await frameSketchBoxUI(page, -14, -25, 14, 17, 360);
    await drawMixedPolylineUI(page, [
      { pt: { x: -4, y: -23 }, snap: false, auto: false },
      { pt: { x: 4, y: -23 }, snap: false, auto: true },
    ]);
    await drawCenterPointArcUI(
      page,
      { x: 4, y: -15 },
      { x: 4, y: -23 },
      arcMidpoint(4, -15, 8, 4, -23, 12, -15, true),
      { x: 12, y: -15 },
      { snapCenter: false, snapStart: true, snapEnd: false }
    );
    await drawMixedPolylineUI(page, [
      { pt: { x: 12, y: -15 }, snap: true, auto: false },
      { pt: { x: 12, y: 7 }, snap: false, auto: true },
    ]);
    await drawCenterPointArcUI(
      page,
      { x: 4, y: 7 },
      { x: 12, y: 7 },
      arcMidpoint(4, 7, 8, 12, 7, 4, 15, true),
      { x: 4, y: 15 },
      { snapCenter: false, snapStart: true, snapEnd: false }
    );
    await drawMixedPolylineUI(page, [
      { pt: { x: 4, y: 15 }, snap: true, auto: false },
      { pt: { x: -4, y: 15 }, snap: false, auto: true },
    ]);
    await drawCenterPointArcUI(
      page,
      { x: -4, y: 7 },
      { x: -4, y: 15 },
      arcMidpoint(-4, 7, 8, -4, 15, -12, 7, true),
      { x: -12, y: 7 },
      { snapCenter: false, snapStart: true, snapEnd: false }
    );
    await drawMixedPolylineUI(page, [
      { pt: { x: -12, y: 7 }, snap: true, auto: false },
      { pt: { x: -12, y: -15 }, snap: false, auto: true },
    ]);
    await drawCenterPointArcUI(
      page,
      { x: -4, y: -15 },
      { x: -12, y: -15 },
      arcMidpoint(-4, -15, 8, -12, -15, -4, -23, true),
      { x: -4, y: -23 },
      { snapCenter: false, snapStart: true, snapEnd: true }
    );
    await expectSketchEntityCount(page, 8, '草圖6-中心圓角矩形孔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖6');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('34.5');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.7-pocket-oblong', 52);

    // Step 8: 草圖7（右基準面）：水平階梯橫孔旋轉除料 (軸 Y=32 沿 Z 軸)
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await frameSketchBoxUI(page, -44, 30, 44, 49, 440);
    await setConstructionModeUI(page, true);
    await drawLineSegmentsUI(page, [
      { x: -42, y: 32 },
      { x: 42, y: 32 },
    ]);
    await setConstructionModeUI(page, false);
    await drawMixedPolylineUI(page, [
      { pt: { x: -42, y: 32 }, snap: true, auto: false },
      { pt: { x: -42, y: 47 }, snap: false, auto: true },
      { pt: { x: -27, y: 47 }, snap: false, auto: true },
      { pt: { x: -27, y: 41 }, snap: false, auto: true },
      { pt: { x: 18, y: 41 }, snap: false, auto: true },
      { pt: { x: 18, y: 46 }, snap: false, auto: true },
      { pt: { x: 42, y: 46 }, snap: false, auto: true },
      { pt: { x: 42, y: 32 }, snap: true, auto: true },
      { pt: { x: -42, y: 32 }, snap: true, auto: true },
    ]);
    await expectSketchEntityCount(page, 9, '草圖7-水平階梯橫孔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '旋轉切除');
    await selectSketchInCurrentPM(page, '草圖7');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.8-groove-transverse-bore', 60);

    // Step 9: 草圖8（上基準面反轉法向 -Y @ Y=0）：底部 Ø5 盲孔 (-30, 0, 0)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await header.getByRole('button', { name: '反轉法向' }).click();
    await page.waitForTimeout(120);
    await waitForCameraStable(page, 60);
    const ptD5 = await world3DToSketch2D(page, -30, 0, 0);
    await frameSketchBoxUI(page, ptD5.x - 5, ptD5.y - 5, ptD5.x + 5, ptD5.y + 5, 300);
    await selectSketchRibbonToolUI(page, '點');
    await setSketchSnapAndAutoUI(page, false, false);
    await click2D(page, ptD5);
    await setSketchSnapAndAutoUI(page, true, true);
    await expectSketchEntityCount(page, 1, '草圖8-底部Ø5孔位');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '螺紋孔精靈');
    await leftDock.getByRole('button', { name: '皿頭孔 (CS)' }).click();
    await leftDock.locator('select').nth(0).selectOption('NONE');
    const holeInputs9 = leftDock.locator('input[type="text"]');
    // 無 threaded 時 input[type="text"] 依序為: 0=主孔徑, 1=主孔深, 2=鑽尖角, 3=皿頭外徑, 4=皿頭錐角
    await holeInputs9.nth(0).fill('5');
    await holeInputs9.nth(1).fill('10');
    await holeInputs9.nth(2).fill('118');
    await holeInputs9.nth(3).fill('5.6');
    await holeInputs9.nth(4).fill('90');
    await leftDock.getByRole('button', { name: '草圖點/圓心' }).click();
    await selectSketchInCurrentPM(page, '草圖8');
    await leftDock.getByTestId('hole-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 45000);
    await monitor.assertClean();
    await logMilestone(page, 'S2.9-hole-d5', 63);

    // Step 10: 草圖9（右基準面偏移 X=+42）：側面雙 M8×1.25 螺紋貫通孔 (Y=7, Z=±15)
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await header.getByLabel('草圖附著偏移').fill('42');
    await page.waitForTimeout(120);
    await waitForCameraStable(page, 60);
    const ptM8PosZ = await world3DToSketch2D(page, 42, 7, 15);
    const ptM8NegZ = await world3DToSketch2D(page, 42, 7, -15);
    await frameSketchBoxUI(page, -22, 0, 22, 14, 380);
    await selectSketchRibbonToolUI(page, '點');
    await setSketchSnapAndAutoUI(page, false, false);
    await click2D(page, ptM8PosZ);
    await click2D(page, ptM8NegZ);
    await setSketchSnapAndAutoUI(page, true, true);
    await expectSketchEntityCount(page, 2, '草圖9-雙M8螺紋孔位');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '螺紋孔精靈');
    await leftDock.getByRole('button', { name: '簡單直孔' }).click();
    await leftDock.locator('select').nth(0).selectOption('ISO_METRIC_COARSE');
    await leftDock.locator('select').nth(1).selectOption('M8');
    await leftDock.getByLabel('攻牙內螺紋 (Threaded)').check();
    // 啟用 threaded 時 input[type="text"] 依序為: 0=攻牙有效深, 1=底孔徑, 2=主孔深度
    const holeInputs10 = leftDock.locator('input[type="text"]');
    await holeInputs10.nth(1).fill('6.647');
    await holeInputs10.nth(2).fill('19.5');
    await leftDock.locator('select').nth(3).selectOption('FLAT');
    await leftDock.getByRole('button', { name: '草圖點/圓心' }).click();
    await selectSketchInCurrentPM(page, '草圖9');
    await leftDock.getByTestId('hole-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 45000);
    await monitor.assertClean();
    await logMilestone(page, 'S2.10-holes-m8', 65);

    // =========================================================================
    // STAGE 3: 303-1-3.stp（刻劃線 + 數字「0」+ 外緣 100× 滾花環狀陣列）
    // =========================================================================
    // Step 11a: 草圖10（前基準面偏移 Z=+38）：30° 刻度線 (切正交投影 + 正視於 Z=38，避免近距透視裁切與雙擊判定)
    const t1 = toTickXY(14.0, -0.05);
    const t2 = toTickXY(21.0, -0.05);
    const t3 = toTickXY(21.0, 0.05);
    const t4 = toTickXY(14.0, 0.05);
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await header.getByLabel('草圖附著偏移').fill('38');
    await page.waitForTimeout(120);
    const orthoToggle11a = page.getByRole('button', { name: '透視', exact: true });
    if (await orthoToggle11a.isVisible()) {
      await orthoToggle11a.click();
      await page.waitForTimeout(80);
    }
    await header.getByRole('button', { name: '正視於' }).click();
    await waitForCameraStable(page, 60);
    await frameSketchBoxUI(page, -12, 43, -5, 52, 420);
    await drawMixedPolylineUI(page, [
      { pt: t1, snap: false, auto: false },
      { pt: t2, snap: false, auto: false },
    ]);
    await frameSketchBoxUI(
      page,
      Math.min(t2.x, t3.x) - 0.4,
      Math.min(t2.y, t3.y) - 0.4,
      Math.max(t2.x, t3.x) + 0.4,
      Math.max(t2.y, t3.y) + 0.4,
      400
    );
    await drawMixedPolylineUI(page, [
      { pt: t2, snap: true, auto: false },
      { pt: t3, snap: false, auto: false },
    ]);
    await frameSketchBoxUI(page, -12, 43, -5, 52, 420);
    await drawMixedPolylineUI(page, [
      { pt: t3, snap: true, auto: false },
      { pt: t4, snap: false, auto: false },
    ]);
    await frameSketchBoxUI(
      page,
      Math.min(t4.x, t1.x) - 0.4,
      Math.min(t4.y, t1.y) - 0.4,
      Math.max(t4.x, t1.x) + 0.4,
      Math.max(t4.y, t1.y) + 0.4,
      400
    );
    await drawMixedPolylineUI(page, [
      { pt: t4, snap: true, auto: false },
      { pt: t1, snap: true, auto: false },
    ]);
    await expectSketchEntityCount(page, 4, '草圖10-刻度線');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖10');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('0.1');
    await leftDock.locator('button[title="反轉方向"]').click();
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.11a-engrave-tick', 69);

    // Step 11b: 草圖11（前基準面偏移 Z=+38）：B-Spline 數字「0」刻字
    const outerZeroPoles = buildOvalBSplinePoles(ZERO_CENTER, 0.5, 1.0, U_T, U_R, 4);
    const innerZeroPoles = buildOvalBSplinePoles(ZERO_CENTER, 0.34, 0.84, U_T, U_R, 8);
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await header.getByLabel('草圖附著偏移').fill('38');
    await page.waitForTimeout(120);
    await header.getByRole('button', { name: '正視於' }).click();
    await waitForCameraStable(page, 60);
    await frameSketchBoxUI(
      page,
      ZERO_CENTER.x - 1.1,
      ZERO_CENTER.y - 1.1,
      ZERO_CENTER.x + 1.1,
      ZERO_CENTER.y + 1.1,
      540
    );
    for (let i = 0; i < outerZeroPoles.length; i++) {
      await drawBSplineSegmentUI(page, outerZeroPoles[i], {
        snapFirst: i > 0,
        snapLast: i === outerZeroPoles.length - 1,
      });
    }
    for (let i = 0; i < innerZeroPoles.length; i++) {
      await drawBSplineSegmentUI(page, innerZeroPoles[i], {
        snapFirst: i > 0,
        snapLast: i === innerZeroPoles.length - 1,
      });
    }
    await expectSketchEntityCount(page, 12, '草圖11-數字0刻字');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖11');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('0.1');
    await leftDock.locator('button[title="反轉方向"]').click();
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.11b-engrave-zero', 83);

    // Step 12a: 草圖12（上基準面偏移 Y=+64）：外緣滾花種子 V 槽
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await header.getByLabel('草圖附著偏移').fill('64');
    await page.waitForTimeout(120);
    await frameSketchBoxUI(page, -2.2, -44.0, 2.2, -41.4, 420);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: -Z_APEX }, snap: false, auto: false },
      { pt: { x: -HALF_OUTER, y: -Z_OUTER }, snap: false, auto: false },
      { pt: { x: HALF_OUTER, y: -Z_OUTER }, snap: false, auto: true },
      { pt: { x: 0, y: -Z_APEX }, snap: true, auto: false },
    ]);
    await expectSketchEntityCount(page, 3, '草圖12-滾花種子槽');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖12');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('BLIND');
    await leftDock.getByTestId('pocket-depth-input').fill('12');
    await leftDock.locator('button[title="反轉方向"]').click();
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.12a-knurl-seed', 86);

    // Step 12b: 100× 環狀陣列（繞 Y 軸均佈 360°）
    await openFeatureFromTabUI(page, '環狀陣列');
    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    const clearBtn = leftDock.getByTestId('pattern-scope-clear');
    if (await clearBtn.isVisible()) {
      await clearBtn.click();
    }
    const seedCb = leftDock
      .locator('label', { hasText: '伸長除料7' })
      .locator('input[type="checkbox"]')
      .first();
    await expect(seedCb).toBeVisible({ timeout: 5000 });
    await seedCb.check();
    await leftDock.getByRole('button', { name: 'Y 軸', exact: true }).click();
    await leftDock.locator('label', { hasText: '總角度' }).locator('..').locator('input').fill('360');
    await leftDock.locator('label', { hasText: '實例數' }).locator('..').locator('input').fill('100');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page, 180_000);
    await monitor.assertClean();
    await logMilestone(page, 'S3.12b-pattern-knurl-100', 382);

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    await setStandardViewUI(page, 'ISO');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '303-1-stage3-final.png', 'test-results/303-1');

    // 閘門一：UI 匯出 STEP 幾何／拓撲硬比對 303-1-3.stp
    const exported = await exportStepViaUI(page, 'exam-303-1-e2e', 'test-results/303-1');
    const stepContent = fs.readFileSync(exported.filePath, 'utf8');
    const stepReport = inspectStepFileContent(stepContent);
    const linearExtrusionSurfaces = (stepContent.match(/SURFACE_OF_LINEAR_EXTRUSION/g) || []).length;
    const truth = await measureGroundTruthStepNode(
      path.resolve(process.cwd(), 'e2e/fixtures/303-1-3.stp')
    );
    const modeledHealth = await getSolidHealthSnapshot(page);
    const modeledBrepReport = await measureGroundTruthStepNode(exported.filePath);
    const volErrPct = (Math.abs(modeledHealth.volume - truth.volume) / truth.volume) * 100;
    const brepVolErrPct =
      (Math.abs(modeledBrepReport.volume - truth.volume) / truth.volume) * 100;

    console.info('[303-1 Gate 1]', {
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
    expect(stepReport.faces).toBe(truth.report.faces);
    expect(stepReport.planes).toBe(truth.report.planes);
    expect(stepReport.cylindricalSurfaces).toBe(truth.report.cylindricalSurfaces);
    expect(stepReport.conicalSurfaces).toBe(truth.report.conicalSurfaces);
    expect(stepReport.toroidalSurfaces + stepReport.surfaceOfRevolution).toBe(
      truth.report.toroidalSurfaces + truth.report.surfaceOfRevolution
    );
    expect(stepReport.bsplineSurfaces + linearExtrusionSurfaces).toBe(
      truth.report.bsplineSurfaces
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
    console.info('[303-1 Gate 2]', {
      payloadCount: reimportedHealth.payloadCount,
      reimportedSpans: reimportedSpans.map((v) => +v.toFixed(3)),
    });

    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(reimportedSpans[i] - stepReport.bbox.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }

    await setStandardViewUI(page, 'ISO');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '303-1-reimported.png', 'test-results/303-1');
    await monitor.assertClean();
  });
});
