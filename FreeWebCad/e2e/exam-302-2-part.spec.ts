/**
 * FreeWebCAD 全 UI 擬真建構 E2E 驗收：302-2 塑膠瓶旋蓋 (15200-1060302 2/2)
 * File: FreeWebCad/e2e/exam-302-2-part.spec.ts
 *
 * 嚴格遵守 Playbook §5 & §6 與 GEMINI.md 最高憲法：
 * - 100% 透過真實 Playwright UI 事件操作完成四階段建模：
 *   Stage 1 (302-2-1.stp): 基底穹頂旋轉 + R66 偏移曲面 + 中央拱帶 UP_TO_SURFACE(2°) + -Z 指握凹槽
 *   Stage 2 (302-2-2.stp): -Z 四角 R1 + 鏡射 +Z 四角 R1 + 偏心噴嘴 R3/R10 旋轉 + 瓶蓋內腔 + 噴嘴內孔
 *   Stage 3 (302-2-3.stp): 後側鉸鏈耳座外框(2°/雙內孔) + 中央隔板 + 前鼻 0.5mm 缺口 + 鏡射
 *   Stage 4 (302-2-4.stp): -18° 工作面 + 螺旋曲線 Bu58×9P4.5 + 鋸齒掃出 + 起頭斜切 + 2× 環狀陣列 + 布林聯集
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
  zoomViewportByWheel,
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
// 302-2 精確幾何常數（對齊 src/workers/__tests__/exam-302-2-headless.occt.test.ts）
// ---------------------------------------------------------------------------
const DEG = Math.PI / 180;
const TAN2 = Math.tan(2 * DEG);
const COS2 = Math.cos(2 * DEG);
const SIN2 = Math.sin(2 * DEG);
const R_BASE = 31.5;
const H_OUTER = 17.0;
const R_OUTER_TOP = R_BASE - H_OUTER * TAN2; // 30.9063462
const R_DOME = 65.0;
const DOME_CY = H_OUTER - Math.sqrt(R_DOME * R_DOME - R_OUTER_TOP * R_OUTER_TOP); // -40.182143
const APEX_Y = DOME_CY + R_DOME; // 24.817857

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

function sortedSpansAsc(bb: { min: Point3D; max: Point3D } | null): [number, number, number] {
  if (!bb) throw new Error('boundingBox is null');
  const s = [
    bb.max.x - bb.min.x,
    bb.max.y - bb.min.y,
    bb.max.z - bb.min.z,
  ].sort((a, b) => a - b);
  return [s[0], s[1], s[2]];
}

function sortedSpansDesc(bb: { min: Point3D; max: Point3D } | null): [number, number, number] {
  const asc = sortedSpansAsc(bb);
  return [asc[2], asc[1], asc[0]];
}

// ---------------------------------------------------------------------------
// 100% UI 操作輔助函式
// ---------------------------------------------------------------------------

async function getCanvasBox(page: Page) {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Error('找不到 3D Canvas');
  return box;
}

async function openFeatureFromTabUI(
  page: Page,
  tabName: '特徵 (Features)' | '曲面 (Surfaces)',
  buttonLabel: string
): Promise<void> {
  await page.locator('header').getByRole('button', { name: tabName, exact: true }).click();
  const btn = page
    .locator('header')
    .locator('button')
    .filter({ has: page.locator('span', { hasText: new RegExp(`^${buttonLabel}$`) }) })
    .first();
  await expect(btn).toBeVisible({ timeout: 5000 });
  await btn.click();
  await page.waitForTimeout(150);
}

async function confirmPropertyManagerUI(page: Page, timeoutMs = 90_000): Promise<void> {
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

async function toggleFeatureTreeVisibilityUI(page: Page, featureNameSubstr: string): Promise<void> {
  const leftDock = page.locator('aside').first();
  const treeTab = leftDock.getByRole('button', { name: '特徵樹', exact: true });
  if (await treeTab.isVisible()) {
    await treeTab.click();
  }
  const rowText = leftDock.locator('span', { hasText: featureNameSubstr }).first();
  await expect(rowText).toBeVisible({ timeout: 5000 });
  const row = rowText.locator('xpath=ancestor::div[contains(@class,"group")]').first();
  const eyeBtn = row.locator('button[title="隱藏特徵"], button[title="顯示特徵"]').first();
  await eyeBtn.click();
  await page.waitForTimeout(120);
}

async function zoomToFitUI(page: Page): Promise<void> {
  await page.locator('button[title*="整頁模式 / 最適大小"]').click();
  await waitForCameraStable(page);
}

async function setCheckboxByLabelText(
  page: Page,
  textSubstr: string,
  checked: boolean
): Promise<void> {
  const leftDock = page.locator('aside').first();
  const cb = leftDock
    .locator('label', { hasText: textSubstr })
    .locator('input[type="checkbox"]')
    .first();
  await expect(cb).toBeVisible({ timeout: 5000 });
  if ((await cb.isChecked()) !== checked) {
    await cb.click();
  }
}

async function selectPatternSourceFeaturesUI(
  page: Page,
  wantedNames: string[]
): Promise<void> {
  const leftDock = page.locator('aside').first();
  await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
  const labels = leftDock.locator('div.max-h-28 label');
  const count = await labels.count();
  const matched = new Set<string>();
  for (let i = 0; i < count; i++) {
    const lbl = labels.nth(i);
    const text = (await lbl.innerText()).trim();
    const matchedWant = wantedNames.find((w) => text.startsWith(w) || text.includes(w));
    const cb = lbl.locator('input[type="checkbox"]').first();
    const isChecked = await cb.isChecked();
    if (matchedWant) {
      matched.add(matchedWant);
      if (!isChecked) await cb.click();
    } else if (isChecked) {
      await cb.click();
    }
  }
  expect(matched.size, `陣列/鏡射來源特徵未完全命中: ${wantedNames.join(', ')}`).toBe(wantedNames.length);
}

async function selectSketchInCurrentPM(page: Page, sketchNameExactOrPrefix: string): Promise<void> {
  const leftDock = page.locator('aside').first();
  const sel = leftDock.locator('select').first();
  await expect(sel).toBeVisible({ timeout: 5000 });
  const optVal = await sel.evaluate((el, needle) => {
    const select = el as HTMLSelectElement;
    const exact = Array.from(select.options).find((o) => o.text.startsWith(`${needle} (`) || o.text === needle);
    const fallback = Array.from(select.options).find((o) => o.text.includes(needle));
    return (exact ?? fallback)?.value ?? '';
  }, sketchNameExactOrPrefix);
  expect(optVal, `找不到草圖選項 "${sketchNameExactOrPrefix}"`).not.toBe('');
  await sel.selectOption(optVal);
}

async function frameSketchBoxUI(
  page: Page,
  minU: number,
  minV: number,
  maxU: number,
  maxV: number,
  targetMinPxWidth = 340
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

  for (let iter = 0; iter < 20; iter++) {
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
      minX < box.width * 0.08 ||
      maxX > box.width * 0.92 ||
      minY < box.height * 0.08 ||
      maxY > box.height * 0.92;

    if (outOfBounds || spanPxX > box.width * 0.78 || spanPxY > box.height * 0.78) {
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -180);
      await waitForCameraStable(page, 60);
      continue;
    }

    if (spanPxX < targetMinPxWidth && spanPxY < box.height * 0.58) {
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
    const snapBtn = page.getByRole('button', { name: 'Snap', exact: true });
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
  for (let i = 0; i < points.length; i++) {
    await click2D(page, points[i]);
  }
  if (close && points.length >= 2) {
    await click2D(page, points[0]);
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(40);
}

async function drawDraftedPolylineUI(
  page: Page,
  points: Point2D[],
  options: { snapStart?: boolean; snapEnd?: boolean; close?: boolean } = {}
): Promise<void> {
  const { snapStart = true, snapEnd = true, close = false } = options;
  await selectSketchRibbonToolUI(page, '直線');
  await setSketchSnapAndAutoUI(page, snapStart, false);
  await click2D(page, points[0]);
  await setSketchSnapAndAutoUI(page, false, false);
  for (let i = 1; i < points.length - (close ? 0 : 1); i++) {
    await click2D(page, points[i]);
  }
  if (!close && points.length >= 2) {
    await setSketchSnapAndAutoUI(page, snapEnd, false);
    await click2D(page, points[points.length - 1]);
  }
  if (close && points.length >= 2) {
    await setSketchSnapAndAutoUI(page, true, false);
    await click2D(page, points[0]);
  }
  await page.keyboard.press('Escape');
  await setSketchSnapAndAutoUI(page, true, true);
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

async function drawThreePointArcUI(
  page: Page,
  start: Point2D,
  end: Point2D,
  midOnArc: Point2D
): Promise<void> {
  await selectSketchRibbonToolUI(page, '三點定弧', '選擇圓弧類型');
  await click2D(page, start);
  await click2D(page, end);
  await click2D(page, midOnArc);
}

async function drawCenterPointArcUI(
  page: Page,
  center: Point2D,
  start: Point2D,
  viaOnArc: Point2D,
  end: Point2D
): Promise<void> {
  await selectSketchRibbonToolUI(page, '圓心起訖弧', '選擇圓弧類型');
  await click2D(page, center);
  await click2D(page, start);
  await moveSketch2D(page, viaOnArc.x, viaOnArc.y);
  await click2D(page, end);
}

async function expectSketchEntityCount(page: Page, expectedCount: number, label: string): Promise<void> {
  const count = await page.evaluate(
    () => Object.keys(window.__test_bridge__?.useSketchStore.getState().entities ?? {}).length
  );
  expect(count, `草圖 ${label} 圖元數量異常 (expected=${expectedCount}, got=${count})`).toBe(expectedCount);
}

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

    const dotZ = tx * camBasis.zAxis.x + ty * camBasis.zAxis.y + tz * camBasis.zAxis.z;
    if (dotZ > 0.998) break;

    const tRight = tx * camBasis.right.x + ty * camBasis.right.y + tz * camBasis.right.z;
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

interface PickCandidate {
  localIndex: number;
  pts: Point3D[];
}

async function findSolidFacesInMesh(page: Page, filterFnBody: string): Promise<PickCandidate[]> {
  return page.evaluate((fnSrc) => {
    const filter = new Function('f', `return (${fnSrc})(f);`) as (f: {
      localIndex: number;
      area: number;
      centroid: Point3D;
      avgNormal: Point3D;
      min: Point3D;
      max: Point3D;
    }) => boolean;
    const st = window.__test_bridge__?.useCadStore.getState();
    const tipId = st?.document?.bodies[0]?.tipFeatureId;
    const payloads = (st?.meshPayloads ?? []).filter(
      (p: TransferableMeshPayload) =>
        p.bodyKind !== 'SURFACE' && p.bodyKind !== 'CURVE' && p.facePositions.length > 0
    );
    const solid = payloads.find((p: TransferableMeshPayload) => p.featureId === tipId) ?? payloads[payloads.length - 1];
    if (!solid?.faceIdMap || !solid.faceIndices || !solid.facePositions) return [];

    interface FaceAcc {
      triPts: { cx: number; cy: number; cz: number; nx: number; ny: number; nz: number; area: number }[];
      areaSum: number;
      cxSum: number;
      cySum: number;
      czSum: number;
      nxSum: number;
      nySum: number;
      nzSum: number;
      minX: number;
      minY: number;
      minZ: number;
      maxX: number;
      maxY: number;
      maxZ: number;
    }
    const map = new Map<number, FaceAcc>();
    const triCount = solid.faceIdMap.length;
    for (let t = 0; t < triCount; t++) {
      const fIdx = solid.faceIdMap[t];
      const i0 = solid.faceIndices[t * 3];
      const i1 = solid.faceIndices[t * 3 + 1];
      const i2 = solid.faceIndices[t * 3 + 2];
      const x0 = solid.facePositions[i0 * 3], y0 = solid.facePositions[i0 * 3 + 1], z0 = solid.facePositions[i0 * 3 + 2];
      const x1 = solid.facePositions[i1 * 3], y1 = solid.facePositions[i1 * 3 + 1], z1 = solid.facePositions[i1 * 3 + 2];
      const x2 = solid.facePositions[i2 * 3], y2 = solid.facePositions[i2 * 3 + 1], z2 = solid.facePositions[i2 * 3 + 2];
      const ax = x1 - x0, ay = y1 - y0, az = z1 - z0;
      const bx = x2 - x0, by = y2 - y0, bz = z2 - z0;
      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;
      const area2 = Math.hypot(nx, ny, nz);
      const area = area2 * 0.5;
      if (area <= 1e-9) continue;
      const cx = (x0 + x1 + x2) / 3;
      const cy = (y0 + y1 + y2) / 3;
      const cz = (z0 + z1 + z2) / 3;
      let acc = map.get(fIdx);
      if (!acc) {
        acc = {
          triPts: [],
          areaSum: 0,
          cxSum: 0,
          cySum: 0,
          czSum: 0,
          nxSum: 0,
          nySum: 0,
          nzSum: 0,
          minX: Infinity,
          minY: Infinity,
          minZ: Infinity,
          maxX: -Infinity,
          maxY: -Infinity,
          maxZ: -Infinity,
        };
        map.set(fIdx, acc);
      }
      acc.triPts.push({ cx, cy, cz, nx: nx / area2, ny: ny / area2, nz: nz / area2, area });
      acc.areaSum += area;
      acc.cxSum += cx * area;
      acc.cySum += cy * area;
      acc.czSum += cz * area;
      acc.nxSum += nx;
      acc.nySum += ny;
      acc.nzSum += nz;
      acc.minX = Math.min(acc.minX, x0, x1, x2);
      acc.minY = Math.min(acc.minY, y0, y1, y2);
      acc.minZ = Math.min(acc.minZ, z0, z1, z2);
      acc.maxX = Math.max(acc.maxX, x0, x1, x2);
      acc.maxY = Math.max(acc.maxY, y0, y1, y2);
      acc.maxZ = Math.max(acc.maxZ, z0, z1, z2);
    }

    const out: PickCandidate[] = [];
    for (const [fIdx, acc] of map.entries()) {
      const nLen = Math.hypot(acc.nxSum, acc.nySum, acc.nzSum) || 1;
      const centroid = {
        x: acc.cxSum / acc.areaSum,
        y: acc.cySum / acc.areaSum,
        z: acc.czSum / acc.areaSum,
      };
      const avgNormal = {
        x: acc.nxSum / nLen,
        y: acc.nySum / nLen,
        z: acc.nzSum / nLen,
      };
      const info = {
        localIndex: fIdx,
        area: acc.areaSum,
        centroid,
        avgNormal,
        min: { x: acc.minX, y: acc.minY, z: acc.minZ },
        max: { x: acc.maxX, y: acc.maxY, z: acc.maxZ },
      };
      if (!filter(info)) continue;
      const sortedTris = [...acc.triPts].sort((a, b) => {
        const da = Math.hypot(a.cx - centroid.x, a.cy - centroid.y, a.cz - centroid.z);
        const db = Math.hypot(b.cx - centroid.x, b.cy - centroid.y, b.cz - centroid.z);
        return da - db;
      });
      const step = Math.max(1, Math.floor(sortedTris.length / 8));
      const pts: Point3D[] = [];
      for (let k = 0; k < sortedTris.length && pts.length < 8; k += step) {
        const tr = sortedTris[k];
        pts.push({ x: tr.cx, y: tr.cy, z: tr.cz });
      }
      out.push({ localIndex: fIdx, pts });
    }
    return out;
  }, filterFnBody);
}

async function findSolidEdgesInMesh(page: Page, filterFnBody: string): Promise<PickCandidate[]> {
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
    const solid = payloads.find((p: TransferableMeshPayload) => p.featureId === tipId) ?? payloads[payloads.length - 1];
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

    const out: PickCandidate[] = [];
    for (const [eIdx, poly] of segsByEdge.entries()) {
      if (poly.length < 2) continue;
      let total = 0;
      const cum = [0];
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = 0; i < poly.length; i++) {
        minX = Math.min(minX, poly[i].x);
        minY = Math.min(minY, poly[i].y);
        minZ = Math.min(minZ, poly[i].z);
        maxX = Math.max(maxX, poly[i].x);
        maxY = Math.max(maxY, poly[i].y);
        maxZ = Math.max(maxZ, poly[i].z);
        if (i > 0) {
          total += Math.hypot(poly[i].x - poly[i - 1].x, poly[i].y - poly[i - 1].y, poly[i].z - poly[i - 1].z);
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
      if (!filter({
        localIndex: eIdx,
        start,
        end,
        mid,
        length: total,
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
      })) {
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

async function pick3DFaceUI(page: Page, candidate: PickCandidate): Promise<void> {
  const box = await getCanvasBox(page);
  for (const pt of candidate.pts) {
    const scr = await screen3D(page, pt);
    if (
      scr.canvasRelX < 10 ||
      scr.canvasRelX > box.width - 10 ||
      scr.canvasRelY < 10 ||
      scr.canvasRelY > box.height - 10
    ) {
      continue;
    }
    await clickWorld3D(page, pt.x, pt.y, pt.z);
    await page.waitForTimeout(120);
    const picked = await page.evaluate((idx) => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      const last = subs[subs.length - 1];
      return subs.some((s) => s.subType === 'FACE' && s.localIndex === idx) && last?.localIndex === idx;
    }, candidate.localIndex);
    if (picked) return;
  }
  throw new Error(`無法於 3D 視埠點選目標表面 FACE <${candidate.localIndex}>`);
}

async function focusPoint3DUI(page: Page, pt: Point3D, zoomSteps = 7): Promise<void> {
  const box = await getCanvasBox(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  for (let z = 0; z < zoomSteps; z++) {
    let scr = await screen3D(page, pt);
    // 若目標點偏移視埠中央過遠，先以 Shift+中鍵平移至中央，避免滾輪縮放時偏離視野或被鄰近邊線搶佔 7px 容差
    for (let p = 0; p < 3; p++) {
      const dx = box.width / 2 - scr.canvasRelX;
      const dy = box.height / 2 - scr.canvasRelY;
      if (Math.hypot(dx, dy) <= 45) break;
      const stepDx = Math.max(-box.width * 0.35, Math.min(box.width * 0.35, dx * 0.7));
      const stepDy = Math.max(-box.height * 0.35, Math.min(box.height * 0.35, dy * 0.7));
      await page.keyboard.down('Shift');
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(cx + stepDx, cy + stepDy, { steps: 5 });
      await page.mouse.up({ button: 'middle' });
      await page.keyboard.up('Shift');
      await waitForCameraStable(page, 40);
      scr = await screen3D(page, pt);
    }
    if (
      scr.canvasRelX < 25 ||
      scr.canvasRelX > box.width - 25 ||
      scr.canvasRelY < 25 ||
      scr.canvasRelY > box.height - 25
    ) {
      break;
    }
    await page.mouse.move(box.x + scr.canvasRelX, box.y + scr.canvasRelY);
    await page.mouse.wheel(0, 250);
    await waitForCameraStable(page, 60);
  }
}

async function pick3DEdgesUI(page: Page, candidates: PickCandidate[]): Promise<void> {
  const leftDock = page.locator('aside').first();
  const wantedSet = new Set(candidates.map((c) => c.localIndex));
  const box = await getCanvasBox(page);

  for (const edge of candidates) {
    const alreadyPicked = await page.evaluate((idx) => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      return subs.some((s) => s.subType === 'EDGE' && s.localIndex === idx);
    }, edge.localIndex);
    if (alreadyPicked) continue;

    // 先由凹槽內側斜向對準 0.6mm 短邊並平移置中深度放大，確保短邊於螢幕上展開 >> 7px
    await zoomToFitUI(page);
    const signZ = edge.pts[0].z < 0 ? -1 : 1;
    const lookX = edge.pts[0].x >= 0 ? -0.58 : 0.58;
    const lookY = edge.pts[0].y < 9 ? 0.25 : -0.25;
    await orbitToDirUI(page, { x: lookX, y: lookY, z: signZ * 0.77 }, edge.pts[0]);
    await focusPoint3DUI(page, edge.pts[0], 7);

    let picked = false;
    const tryPickAtCurrentCamera = async () => {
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
        await click3D(page, pt);
        await page.waitForTimeout(100);
        const afterIndices = await page.evaluate(() =>
          (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [])
            .filter((s) => s.subType === 'EDGE')
            .map((s) => s.localIndex)
        );

        if (beforeIndices.some((b) => !afterIndices.includes(b))) {
          await click3D(page, pt);
          await page.waitForTimeout(80);
          continue;
        }

        for (const idx of afterIndices) {
          if (!beforeIndices.includes(idx) && idx !== edge.localIndex && !wantedSet.has(idx)) {
            const removeBtn = leftDock
              .locator('span', { hasText: new RegExp(`^邊線 <${idx}>$`) })
              .locator('..')
              .locator('button[title="移除此項目"]');
            if ((await removeBtn.count()) > 0) {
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

    picked = await tryPickAtCurrentCamera();
    if (!picked) {
      await orbitViewportUI(page, -65, 25);
      picked = await tryPickAtCurrentCamera();
    }
    if (!picked) {
      await orbitViewportUI(page, 130, -30);
      picked = await tryPickAtCurrentCamera();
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
      tipId,
      faces: fSet.size,
      solidCount: (st?.meshPayloads ?? []).filter((x) => x.bodyKind === 'SOLID').length,
      errKeys: Object.keys(st?.featureErrors ?? {}),
    };
  });
  const health = await getSolidHealthSnapshot(page);
  console.log(
    `[302-2 ${label}] faces=${info.faces}, vol=${(health.brepVolume ?? health.volume).toFixed(1)}, spans=${JSON.stringify(sortedSpansDesc(health.boundingBox).map((v) => +v.toFixed(2)))}, errs=${info.errKeys.length}`
  );
  expect(info.errKeys, `${label} featureErrors`).toEqual([]);
  if (expectedFaces !== undefined) {
    expect(info.faces, `${label} 總面數不符`).toBe(expectedFaces);
  }
}

// ---------------------------------------------------------------------------
// 302-2 100% 全 UI 建模與雙重 STEP 驗收測試
// ---------------------------------------------------------------------------
test.describe('Exam 302-2 塑膠瓶旋蓋 (15200-1060302 2/2) 全 UI 驗證', () => {
  test('從空白文件全 UI 建模至 302-2-4 完成雙重 STEP 閘門驗收', async ({ page }) => {
    test.setTimeout(600_000);
    const monitor = attachCadErrorMonitor(page);

    const fixture4Path = path.resolve(process.cwd(), 'e2e/fixtures/302-2-4.stp');
    const truth4 = await measureGroundTruthStepNode(fixture4Path);
    const truth4Spans = sortedSpansAsc(truth4.boundingBox);

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30_000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30_000 });
    await waitForCadAndSolverIdle(page, 30_000);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // =========================================================================
    // STAGE 1: 302-2-1.stp（基底穹頂 + R66 偏移曲面 + 中央拱帶 + -Z 指握凹槽）
    // =========================================================================
    // Step 1: 草圖1（前基準面）：基底穹頂輪廓（Ø63、2° 拔模至 Y=17、R65 球弧至 apexY）
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -4, -3, 35, 28, 480);
    await setConstructionModeUI(page, true);
    await drawLineSegmentsUI(page, [
      { x: 0, y: 0 },
      { x: 0, y: APEX_Y },
    ]);
    await setConstructionModeUI(page, false);
    // 底邊以自動捕捉+約束繪製確保精確水平與 (0,0) 重合；base-wall 含 2° 拔模，起點捕捉終點關閉 Snap 避免被拉直成 0° 圓柱
    await drawLineSegmentsUI(page, [
      { x: 0, y: 0 },
      { x: R_BASE, y: 0 },
    ]);
    await drawDraftedPolylineUI(
      page,
      [
        { x: R_BASE, y: 0 },
        { x: R_OUTER_TOP, y: H_OUTER },
      ],
      { snapStart: true, snapEnd: false }
    );
    // 用「圓心起訖弧」確保弧心精確吸附於 X=0 原點垂直追跡線，保證旋轉為正圓球面 (GeomAbs_Sphere)
    await frameSketchBoxUI(page, -6, -44, 36, 29, 240);
    await drawCenterPointArcUI(
      page,
      { x: 0, y: DOME_CY },
      { x: R_OUTER_TOP, y: H_OUTER },
      arcMidpoint(0, DOME_CY, R_DOME, R_OUTER_TOP, H_OUTER, 0, APEX_Y, true),
      { x: 0, y: APEX_Y }
    );
    await frameSketchBoxUI(page, -4, -3, 35, 28, 480);
    await drawLineSegmentsUI(page, [
      { x: 0, y: APEX_Y },
      { x: 0, y: 0 },
    ]);
    await expectSketchEntityCount(page, 5, '草圖1-基底穹頂');
    await placeSmartDimensionUI(page, [{ x: R_BASE / 2, y: 0 }], { x: R_BASE / 2, y: -5 }, String(R_BASE));
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    // 旋轉填料1（360°）
    await openFeatureFromTabUI(page, '特徵 (Features)', '旋轉填料');
    await selectSketchInCurrentPM(page, '草圖1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.1-rev-base', 3);
    const revBaseHealth = await getSolidHealthSnapshot(page);
    expect(revBaseHealth.volume).toBeLessThan(64400);
    expect(revBaseHealth.volume).toBeGreaterThan(63400);

    // Step 2: 偏移/複製曲面（頂部 R65 球面向外偏移 +1mm 得 R66 球面）
    await setDatumVisibilityUI(page, false);
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.3, y: 0.85, z: 0.42 }, { x: 0, y: 15, z: 0 });
    const domeFaces = await findSolidFacesInMesh(page, 'f => f.avgNormal.y > 0.7 && f.max.y > 22');
    expect(domeFaces.length).toBe(1);

    await openFeatureFromTabUI(page, '曲面 (Surfaces)', '偏移/複製');
    await pick3DFaceUI(page, domeFaces[0]);
    await leftDock.getByTestId('surface-offset-distance-input').fill('1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    const surfSpanX = await page.evaluate(() => {
      const p = (window.__test_bridge__?.useCadStore.getState().meshPayloads ?? []).find(
        (m) => m.bodyKind === 'SURFACE'
      );
      return p?.boundingBox ? p.boundingBox.max.x - p.boundingBox.min.x : 0;
    });
    console.log(`[302-2 S1.2-surf-offset] spanX=${surfSpanX.toFixed(2)}`);
    expect(surfSpanX).toBeGreaterThan(55);

    // Step 3: 草圖2（上基準面）：中央拱帶 46×48/43（R107.05 / R38.1324）
    const cxEnd = -112.75 / 17.0; // -6.632353
    const rSide = 107.05;
    const rEnd = 38.13235294117647;
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -35, -28, 35, 28, 360);
    await drawThreePointArcUI(
      page,
      { x: 23, y: 24 },
      { x: -23, y: 24 },
      arcMidpoint(0, 128.55, rSide, 23, 24, -23, 24, false)
    );
    await drawThreePointArcUI(
      page,
      { x: -23, y: 24 },
      { x: -23, y: -24 },
      arcMidpoint(-cxEnd, 0, rEnd, -23, 24, -23, -24, true)
    );
    await drawThreePointArcUI(
      page,
      { x: -23, y: -24 },
      { x: 23, y: -24 },
      arcMidpoint(0, -128.55, rSide, -23, -24, 23, -24, false)
    );
    await drawThreePointArcUI(
      page,
      { x: 23, y: -24 },
      { x: 23, y: 24 },
      arcMidpoint(cxEnd, 0, rEnd, 23, -24, 23, 24, true)
    );
    await expectSketchEntityCount(page, 4, '草圖2-中央拱帶');
    // 約束兩對對稱圓弧為等半徑並鎖定精確半徑 107.05 / 38.132353，避免 UI 亞像素偏移導致 pad-band 底面分裂為 13 面
    const topMid = arcMidpoint(0, 128.55, rSide, 23, 24, -23, 24, false);
    const botMid = arcMidpoint(0, -128.55, rSide, -23, -24, 23, -24, false);
    const leftMid = arcMidpoint(-cxEnd, 0, rEnd, -23, 24, -23, -24, true);
    const rightMid = arcMidpoint(cxEnd, 0, rEnd, 23, -24, 23, 24, true);
    await addSketchRelationViaUI(page, [topMid, botMid], '等半徑');
    await addSketchRelationViaUI(page, [leftMid, rightMid], '等半徑');
    await placeSmartDimensionUI(page, [topMid], { x: 0, y: 26 }, '107.05');
    await placeSmartDimensionUI(page, [rightMid], { x: 34, y: 0 }, '38.132353');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    // 伸長填料1（成形到一面 UP_TO_SURFACE -> 偏移曲面1, 2° 向內拔模, 自動延伸, 合併結果）
    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(page, '草圖2');
    await leftDock.getByTestId('pad-end-condition-select').selectOption('UP_TO_SURFACE');
    const surfTargetSel = leftDock.getByTestId('extrude-target-surface-select');
    const surfOptVal = await surfTargetSel.evaluate((el) => {
      const s = el as HTMLSelectElement;
      return Array.from(s.options).find((o) => o.text.includes('偏移'))?.value ?? '';
    });
    expect(surfOptVal).not.toBe('');
    await surfTargetSel.selectOption(surfOptVal);
    await setCheckboxByLabelText(page, '自動延伸曲面', true);
    await setCheckboxByLabelText(page, '拔模開/關', true);
    await leftDock
      .locator('span', { hasText: '拔模開/關' })
      .locator('xpath=ancestor::div[1]')
      .locator('input[type="text"]')
      .fill('2');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await toggleFeatureTreeVisibilityUI(page, '偏移');
    await logMilestone(page, 'S1.3-pad-band', 10);

    // Step 4: 建立基準面4（前基準面 Z=0 向 -Z 平移 40mm）與 -Z 指握凹槽
    await openFeatureFromTabUI(page, '特徵 (Features)', '基準面');
    await leftDock.getByTestId('datum-mode-offset').click();
    await leftDock.getByLabel('第一參考平面').selectOption('plane-front');
    await leftDock.getByTestId('datum-offset-input').fill('40');
    await leftDock.locator('button[title="反轉偏移方向"]').click();
    await expect(leftDock).toContainText('原點: (0.00, 0.00, -40.00)');
    await leftDock.getByTestId('datum-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 30_000);
    await monitor.assertClean();

    await enterSketchOnDatumPlaneUI(page, '基準面4' as '前基準面');
    await frameSketchBoxUI(page, -20, 2, 20, 18, 420);
    await drawLineSegmentsUI(page, [
      { x: -16, y: 6 },
      { x: -16, y: 12 },
    ]);
    await drawThreePointArcUI(
      page,
      { x: -16, y: 12 },
      { x: 16, y: 12 },
      arcMidpoint(0, -51, 65, -16, 12, 16, 12, false)
    );
    await drawLineSegmentsUI(page, [
      { x: 16, y: 12 },
      { x: 16, y: 6 },
    ]);
    await drawThreePointArcUI(
      page,
      { x: 16, y: 6 },
      { x: -16, y: 6 },
      arcMidpoint(0, 69, 65, 16, 6, -16, 6, false)
    );
    await expectSketchEntityCount(page, 4, '草圖3-指握凹槽');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    // 伸長除料1（到曲面平移處 OFFSET_FROM_SURFACE：點選 -Z 外錐面, 0.6mm 法向內偏, 自動延伸）
    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長除料');
    await selectSketchInCurrentPM(page, '草圖3');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('OFFSET_FROM_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.2, y: 0.18, z: -0.96 }, { x: 0, y: 8, z: -30 });
    const negZConeFaces = await findSolidFacesInMesh(
      page,
      'f => f.min.z < -30 && f.max.y <= 17.1 && f.max.y > 10'
    );
    expect(negZConeFaces.length).toBeGreaterThan(0);
    const negZConePts = negZConeFaces[0].pts.filter((p) => p.z < -20);
    await pick3DFaceUI(page, negZConePts.length > 0 ? { ...negZConeFaces[0], pts: negZConePts } : negZConeFaces[0]);
    await leftDock.getByTestId('extrude-surface-offset-input').fill('0.6');
    await leftDock.getByTestId('extrude-reverse-offset-btn').click();
    await setCheckboxByLabelText(page, '自動延伸曲面', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.4-pocket-recess', 15);

    // =========================================================================
    // STAGE 2: 302-2-2.stp（-Z/-+Z R1、噴嘴 R3/R10、瓶蓋內腔、噴嘴內孔）
    // =========================================================================
    // Step 5: -Z 凹槽四角 4 條直線邊 R1 圓角
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(page, '相切傳播', false);
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.25, y: 0.22, z: -0.94 }, { x: 0, y: 9, z: -29 });
    const negZCornerEdges = await findSolidEdgesInMesh(
      page,
      'e => Math.abs(e.start.x - e.end.x) < 0.2 && Math.abs(Math.abs(e.start.x) - 16) < 0.2 && e.start.z < -20 && e.end.z < -20 && e.length < 2.0 && Math.abs(e.start.y - e.end.y) < 0.2 && (Math.abs(e.start.y - 6) < 0.2 || Math.abs(e.start.y - 12) < 0.2)'
    );
    expect(negZCornerEdges.length).toBe(4);
    await pick3DEdgesUI(page, negZCornerEdges);
    await leftDock.locator('input[placeholder*="2 mm"]').first().fill('1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.5-fillet-negz', 19);

    // Step 6a: 鏡射指握凹槽至 +Z 側（對前基準面 Z=0 鏡射 pocket-recess）
    await openFeatureFromTabUI(page, '特徵 (Features)', '鏡射');
    await selectPatternSourceFeaturesUI(page, ['伸長除料1']);
    await leftDock.getByRole('button', { name: '前基準面 (Z=0)', exact: true }).click();
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // Step 6b: +Z 凹槽四角 4 條直線邊 R1 圓角
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(page, '相切傳播', false);
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: -0.25, y: 0.22, z: 0.94 }, { x: 0, y: 9, z: 29 });
    const posZCornerEdges = await findSolidEdgesInMesh(
      page,
      'e => Math.abs(e.start.x - e.end.x) < 0.2 && Math.abs(Math.abs(e.start.x) - 16) < 0.2 && e.start.z > 20 && e.end.z > 20 && e.length < 2.0 && Math.abs(e.start.y - e.end.y) < 0.2 && (Math.abs(e.start.y - 6) < 0.2 || Math.abs(e.start.y - 12) < 0.2)'
    );
    expect(posZCornerEdges.length).toBe(4);
    await pick3DEdgesUI(page, posZCornerEdges);
    await leftDock.locator('input[placeholder*="2 mm"]').first().fill('1');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.6-fillet-posz', 28);

    // Step 7: 草圖4（前基準面）：偏心噴嘴外型 (軸 X=12, Ø26, R3 外唇, 相切 R10 頸部凹弧, 2° 外壁)
    const nozX = 12.0;
    const nozTopY = 35.5;
    const nozLipBotY = 32.5;
    const nozLipCenterR = 13.0 - Math.sqrt(9 - 2.25); // 10.401924
    const nozLipCenterY = 34.0;
    const nozR10LineIntercept = 13.0 + 10.0 / COS2 + nozLipBotY * TAN2;
    const dr10Const = nozR10LineIntercept - nozLipCenterR;
    const aN10 = 1.0 + TAN2 * TAN2;
    const bN10 = -2.0 * dr10Const * TAN2 - 2.0 * nozLipCenterY;
    const cN10 = dr10Const * dr10Const + nozLipCenterY * nozLipCenterY - 169.0;
    const nozR10CenterY = (-bN10 - Math.sqrt(bN10 * bN10 - 4.0 * aN10 * cN10)) / (2.0 * aN10);
    const nozR10CenterR = nozR10LineIntercept - nozR10CenterY * TAN2;
    const nozT1R = nozLipCenterR + (3.0 / 13.0) * (nozR10CenterR - nozLipCenterR);
    const nozT1Y = nozLipCenterY + (3.0 / 13.0) * (nozR10CenterY - nozLipCenterY);
    const nozT2R = nozR10CenterR - 10.0 * COS2;
    const nozT2Y = nozR10CenterY - 10.0 * SIN2;
    const nozWallBotR = 13.0 + nozLipBotY * TAN2;

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, 10, -2, 28, 37, 260);
    await setConstructionModeUI(page, true);
    await drawLineSegmentsUI(page, [
      { x: nozX, y: 0 },
      { x: nozX, y: nozTopY },
    ]);
    await setConstructionModeUI(page, false);
    await drawLineSegmentsUI(page, [
      { x: nozX, y: nozTopY },
      { x: nozX + 13.0, y: nozTopY },
    ]);
    // 先局部放大至噴嘴唇緣區域，確保 R3 (2.6mm 弦長) 與 R10 精準拾取
    await frameSketchBoxUI(page, 21, 22, 27, 36.5, 300);
    await drawThreePointArcUI(
      page,
      { x: nozX + 13.0, y: nozTopY },
      { x: nozX + nozT1R, y: nozT1Y },
      arcMidpoint(nozX + nozLipCenterR, nozLipCenterY, 3.0, nozX + 13.0, nozTopY, nozX + nozT1R, nozT1Y, false)
    );
    await drawThreePointArcUI(
      page,
      { x: nozX + nozT1R, y: nozT1Y },
      { x: nozX + nozT2R, y: nozT2Y },
      arcMidpoint(nozX + nozR10CenterR, nozR10CenterY, 10.0, nozX + nozT1R, nozT1Y, nozX + nozT2R, nozT2Y, true)
    );
    await frameSketchBoxUI(page, 10, -2, 28, 37, 260);
    await drawDraftedPolylineUI(
      page,
      [
        { x: nozX + nozT2R, y: nozT2Y },
        { x: nozX + nozWallBotR, y: 0 },
        { x: nozX, y: 0 },
        { x: nozX, y: nozTopY },
      ],
      { snapStart: true, snapEnd: true }
    );
    await expectSketchEntityCount(page, 7, '草圖4-噴嘴外型');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '旋轉填料');
    await selectSketchInCurrentPM(page, '草圖4');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.7-rev-nozzle', 32);

    // Step 8: 草圖5（前基準面）：瓶蓋主內腔（繞 Y 軸，繪於 -X 側）
    const rInnerDome = 61.9;
    const rBore0 = R_BASE - 2.0 / COS2;
    const rBore12 = rBore0 - 12.0 * TAN2;
    const rStep12 = R_BASE - 3.5 / COS2 - 12.0 * TAN2;
    const rStep165 = R_BASE - 3.5 / COS2 - 16.5 * TAN2;
    const rSeal10 = 23.5;
    const rSeal165 = rSeal10 + 6.5 * TAN2;
    const rCenter10 = 23.0;
    const aQ = 1 + TAN2 * TAN2;
    const r0Center = rCenter10 + 10.0 * TAN2;
    const bQ = -2 * r0Center * TAN2 - 2 * DOME_CY;
    const cQ = r0Center * r0Center + DOME_CY * DOME_CY - rInnerDome * rInnerDome;
    const yInnerInt = (-bQ + Math.sqrt(bQ * bQ - 4 * aQ * cQ)) / (2 * aQ);
    const rInnerInt = rCenter10 - (yInnerInt - 10.0) * TAN2;
    const yInnerApex = DOME_CY + rInnerDome;

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -33, -2, 3, 24, 420);
    await setConstructionModeUI(page, true);
    await drawLineSegmentsUI(page, [
      { x: 0, y: 0 },
      { x: 0, y: yInnerApex },
    ]);
    await setConstructionModeUI(page, false);
    // 水平段保持 snap+auto 確保 Y=0 共面無多餘錐面且各階梯面為嚴格 PLANE；2° 拔模斜線關閉 snap/auto 避開 6px 吸附
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: false },
      { pt: { x: -rBore0, y: 0 }, snap: true, auto: true },
      { pt: { x: -rBore12, y: 12.0 }, snap: false, auto: false },
    ]);
    // 局部放大 Y=8.5..18.5, X=-30.5..-21 使 0.5mm 階梯 (rSeal10=23.5 -> rCenter10=23.0) 拉寬至 >27px 避免端點誤吸附
    await frameSketchBoxUI(page, -30.5, 8.5, -21, 18.5, 520);
    await drawMixedPolylineUI(page, [
      { pt: { x: -rBore12, y: 12.0 }, snap: true, auto: false },
      { pt: { x: -rStep12, y: 12.0 }, snap: true, auto: true },
      { pt: { x: -rStep165, y: 16.5 }, snap: false, auto: false },
      { pt: { x: -rSeal165, y: 16.5 }, snap: true, auto: true },
      { pt: { x: -rSeal10, y: 10.0 }, snap: false, auto: false },
      { pt: { x: -rCenter10, y: 10.0 }, snap: true, auto: true },
      { pt: { x: -rInnerInt, y: yInnerInt }, snap: false, auto: false },
    ]);
    await frameSketchBoxUI(page, -33, -44, 6, 25, 220);
    await drawCenterPointArcUI(
      page,
      { x: 0, y: DOME_CY },
      { x: -rInnerInt, y: yInnerInt },
      arcMidpoint(0, DOME_CY, rInnerDome, -rInnerInt, yInnerInt, 0, yInnerApex, false),
      { x: 0, y: yInnerApex }
    );
    await frameSketchBoxUI(page, -33, -2, 3, 24, 420);
    await drawLineSegmentsUI(page, [
      { x: 0, y: yInnerApex },
      { x: 0, y: 0 },
    ]);
    await expectSketchEntityCount(page, 11, '草圖5-瓶蓋內腔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '旋轉切除');
    await selectSketchInCurrentPM(page, '草圖5');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.8-groove-cavity', 40);

    // Step 9: 草圖6（前基準面）：噴嘴內孔（繞 X=12 軸，繪於 -X 側避開 +X 相切接縫）
    const rNozBore325 = 11.0 - (32.5 - 10.0) * TAN2;
    const nozBoreStartY = yInnerInt;
    const rNozBoreStart = 11.0 - (nozBoreStartY - 10.0) * TAN2;
    const nozCutTopY = nozTopY + 1.0; // 36.5

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -3, 16, 15, 38, 360);
    await setConstructionModeUI(page, true);
    await drawLineSegmentsUI(page, [
      { x: nozX, y: nozBoreStartY },
      { x: nozX, y: nozCutTopY },
    ]);
    await setConstructionModeUI(page, false);
    await drawMixedPolylineUI(page, [
      { pt: { x: nozX, y: nozBoreStartY }, snap: true, auto: false },
      { pt: { x: nozX - rNozBoreStart, y: nozBoreStartY }, snap: true, auto: true },
      { pt: { x: nozX - rNozBore325, y: 32.5 }, snap: false, auto: false },
    ]);
    // 局部放大噴嘴頂端階梯（Y=32.0..36.8, X=-2..4）確保 0.5mm 垂直段與 2.5×45° 精準拾取
    await frameSketchBoxUI(page, -2, 31.8, 4, 36.8, 340);
    await drawMixedPolylineUI(page, [
      { pt: { x: nozX - rNozBore325, y: 32.5 }, snap: true, auto: false },
      { pt: { x: nozX - 9.75, y: 32.5 }, snap: true, auto: true },
      { pt: { x: nozX - 9.75, y: 33.0 }, snap: true, auto: true },
      { pt: { x: nozX - 13.25, y: nozCutTopY }, snap: false, auto: false },
    ]);
    await frameSketchBoxUI(page, -3, 16, 15, 38, 360);
    await drawLineSegmentsUI(page, [
      { x: nozX - 13.25, y: nozCutTopY },
      { x: nozX, y: nozCutTopY },
      { x: nozX, y: nozBoreStartY },
    ]);
    await expectSketchEntityCount(page, 8, '草圖6-噴嘴內孔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '旋轉切除');
    await selectSketchInCurrentPM(page, '草圖6');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.9-groove-nozzle-bore', 44);

    // =========================================================================
    // STAGE 3: 302-2-3.stp（後側鉸鏈耳座外框 + 中央隔板 + 前鼻缺口 + 鏡射）
    // =========================================================================
    const ax = -23.0;
    const ay = 27.0;
    const cos25 = Math.cos(25 * DEG);
    const sin25 = Math.sin(25 * DEG);
    const bx = ax + 2.5 * cos25;
    const by = ay + 2.5 * sin25;
    const cos5 = Math.cos(5 * DEG);
    const sin5 = Math.sin(5 * DEG);
    const c28y = ay - Math.sqrt(24.5 * 24.5 - ax * ax);

    const intersectYAxisCirclesLeft = (y1: number, r1: number, y2: number, r2: number) => {
      const y = (r1 * r1 - r2 * r2 - y1 * y1 + y2 * y2) / (2 * (y2 - y1));
      const x = -Math.sqrt(Math.max(0, r1 * r1 - (y - y1) * (y - y1)));
      return { x, y };
    };
    const intersectFront5WithDome = (p0: Point2D, rCircle: number) => {
      const dx = sin5;
      const dy = -cos5;
      const ox = p0.x;
      const oy = p0.y - DOME_CY;
      const b = 2 * (ox * dx + oy * dy);
      const c = ox * ox + oy * oy - rCircle * rCircle;
      const t = (-b - Math.sqrt(Math.max(0, b * b - 4 * c))) / 2;
      return { x: p0.x + t * dx, y: p0.y + t * dy };
    };

    // Step 10: 草圖7（前基準面）：耳座外框 + 雙內孔（R1.5 槽孔 + 下方 R26/5° 鏤空）
    const p28A = { x: (28.0 / 24.5) * ax, y: c28y + (28.0 / 24.5) * (ay - c28y) };
    const pTopA = { x: ax - 3.5 * sin25, y: ay + 3.5 * cos25 };
    const pTopB = { x: bx - 3.5 * sin25, y: by + 3.5 * cos25 };
    const pFrontB = { x: bx + 3.5 * cos5, y: by + 3.5 * sin5 };
    const pBotBack = intersectYAxisCirclesLeft(c28y, 28.0, DOME_CY, 64.0);
    const pBotFront = intersectFront5WithDome(pFrontB, 64.0);

    const sTopA = { x: ax - 1.5 * sin25, y: ay + 1.5 * cos25 };
    const sTopB = { x: bx - 1.5 * sin25, y: by + 1.5 * cos25 };
    const sBotB = { x: bx + 1.5 * sin25, y: by - 1.5 * cos25 };
    const sBotA = { x: ax + 1.5 * sin25, y: ay - 1.5 * cos25 };

    const distCA = 24.5;
    const aInt = (26 * 26 - 3.5 * 3.5 + distCA * distCA) / (2 * distCA);
    const hInt = Math.sqrt(26 * 26 - aInt * aInt);
    const ux = ax / distCA;
    const uy = (ay - c28y) / distCA;
    const q26A = { x: aInt * ux + hInt * -uy, y: c28y + aInt * uy + hInt * ux };
    const qBotA = { x: ax + 3.5 * sin25, y: ay - 3.5 * cos25 };
    const qBotB = { x: bx + 3.5 * sin25, y: by - 3.5 * cos25 };
    const downDistB = Math.sqrt(3.5 * 3.5 - 1.5 * 1.5);
    const q5B = { x: bx + 1.5 * cos5 + downDistB * sin5, y: by + 1.5 * sin5 - downDistB * cos5 };
    const qBotBack = intersectYAxisCirclesLeft(c28y, 26.0, DOME_CY, 64.5);
    const qBotFront = intersectFront5WithDome(q5B, 64.5);

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await setSketchSnapAndAutoUI(page, true, false);
    await frameSketchBoxUI(page, -30, 17, -14, 33, 520);
    // 外輪廓（6 段）
    await drawThreePointArcUI(
      page,
      pBotBack,
      p28A,
      arcMidpoint(0, c28y, 28.0, pBotBack.x, pBotBack.y, p28A.x, p28A.y, false)
    );
    await drawThreePointArcUI(
      page,
      p28A,
      pTopA,
      arcMidpoint(ax, ay, 3.5, p28A.x, p28A.y, pTopA.x, pTopA.y, false)
    );
    await drawLineSegmentsUI(page, [pTopA, pTopB]);
    await drawThreePointArcUI(
      page,
      pTopB,
      pFrontB,
      arcMidpoint(bx, by, 3.5, pTopB.x, pTopB.y, pFrontB.x, pFrontB.y, false)
    );
    await drawDraftedPolylineUI(page, [pFrontB, pBotFront], { snapStart: true, snapEnd: false });
    await setSketchSnapAndAutoUI(page, true, false);
    await drawThreePointArcUI(
      page,
      pBotFront,
      pBotBack,
      arcMidpoint(0, DOME_CY, 64.0, pBotFront.x, pBotFront.y, pBotBack.x, pBotBack.y, true)
    );

    // 內孔 1：R1.5 槽孔（放大槽孔區確保 2.5mm 槽精準點選）
    await frameSketchBoxUI(page, -26, 24.5, -18, 30.5, 420);
    await drawLineSegmentsUI(page, [sTopA, sTopB]);
    await drawThreePointArcUI(
      page,
      sTopB,
      sBotB,
      arcMidpoint(bx, by, 1.5, sTopB.x, sTopB.y, sBotB.x, sBotB.y, false)
    );
    await drawLineSegmentsUI(page, [sBotB, sBotA]);
    await drawThreePointArcUI(
      page,
      sBotA,
      sTopA,
      arcMidpoint(ax, ay, 1.5, sBotA.x, sBotA.y, sTopA.x, sTopA.y, false)
    );

    // 內孔 2：下方 R26 / 5° 輕量化鏤空
    const h2aMid = arcMidpoint(ax, ay, 3.5, q26A.x, q26A.y, qBotA.x, qBotA.y, true);
    const h2_25Mid = { x: 0.5 * (qBotA.x + qBotB.x), y: 0.5 * (qBotA.y + qBotB.y) };
    const h2bMid = arcMidpoint(bx, by, 3.5, qBotB.x, qBotB.y, q5B.x, q5B.y, true);

    await frameSketchBoxUI(page, -29, 17, -15, 27, 460);
    await drawThreePointArcUI(
      page,
      qBotBack,
      q26A,
      arcMidpoint(0, c28y, 26.0, qBotBack.x, qBotBack.y, q26A.x, q26A.y, false)
    );
    // 讓 h2-a, h2-25, h2-b 保留端點重合並施加 G1「相切」約束，避免 70nm 弦線誤差讓拔模錐面吞噬 h2-25 平面
    await frameSketchBoxUI(page, -25.5, 22.8, -17.5, 29.5, 520);
    await setSketchSnapAndAutoUI(page, true, true);
    await drawCenterPointArcUI(page, { x: ax, y: ay }, q26A, h2aMid, qBotA);
    await drawLineSegmentsUI(page, [qBotA, qBotB]);
    await drawCenterPointArcUI(page, { x: bx, y: by }, qBotB, h2bMid, q5B);
    await addSketchRelationViaUI(page, [h2aMid, h2_25Mid], '相切');
    await addSketchRelationViaUI(page, [h2_25Mid, h2bMid], '相切');
    await frameSketchBoxUI(page, -29, 17, -15, 27, 460);
    await drawDraftedPolylineUI(page, [q5B, qBotFront], { snapStart: true, snapEnd: false });
    await setSketchSnapAndAutoUI(page, true, false);
    await drawThreePointArcUI(
      page,
      qBotFront,
      qBotBack,
      arcMidpoint(0, DOME_CY, 64.5, qBotFront.x, qBotFront.y, qBotBack.x, qBotBack.y, true)
    );
    await setSketchSnapAndAutoUI(page, true, true);
    await expectSketchEntityCount(page, 16, '草圖7-耳座外框');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    // 伸長填料2：耳座外框（深度 7mm、拔模 2°、合併結果）
    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(page, '草圖7');
    await leftDock.locator('input[placeholder*="20"]').first().fill('7');
    await setCheckboxByLabelText(page, '拔模開/關', true);
    await leftDock
      .locator('span', { hasText: '拔模開/關' })
      .locator('xpath=ancestor::div[1]')
      .locator('input[type="text"]')
      .fill('2');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.10-pad-lug-frame');

    // Step 11: 草圖8（前基準面）：耳座中央實心隔板（深度 1mm，無拔模）
    const w27A = { x: (27.0 / 24.5) * ax, y: c28y + (27.0 / 24.5) * (ay - c28y) };
    const wTopA = { x: ax - 2.5 * sin25, y: ay + 2.5 * cos25 };
    const wTopB = { x: bx - 2.5 * sin25, y: by + 2.5 * cos25 };
    const wFrontB = { x: bx + 2.5 * cos5, y: by + 2.5 * sin5 };
    const wBotBack = intersectYAxisCirclesLeft(c28y, 27.0, DOME_CY, 64.25);
    const wBotFront = intersectFront5WithDome(wFrontB, 64.25);

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await setSketchSnapAndAutoUI(page, true, false);
    await frameSketchBoxUI(page, -29, 17, -15, 32, 480);
    await drawThreePointArcUI(
      page,
      wBotBack,
      w27A,
      arcMidpoint(0, c28y, 27.0, wBotBack.x, wBotBack.y, w27A.x, w27A.y, false)
    );
    await drawThreePointArcUI(
      page,
      w27A,
      wTopA,
      arcMidpoint(ax, ay, 2.5, w27A.x, w27A.y, wTopA.x, wTopA.y, false)
    );
    await drawLineSegmentsUI(page, [wTopA, wTopB]);
    await drawThreePointArcUI(
      page,
      wTopB,
      wFrontB,
      arcMidpoint(bx, by, 2.5, wTopB.x, wTopB.y, wFrontB.x, wFrontB.y, false)
    );
    await drawDraftedPolylineUI(page, [wFrontB, wBotFront], { snapStart: true, snapEnd: false });
    await setSketchSnapAndAutoUI(page, true, false);
    await drawThreePointArcUI(
      page,
      wBotFront,
      wBotBack,
      arcMidpoint(0, DOME_CY, 64.25, wBotFront.x, wBotFront.y, wBotBack.x, wBotBack.y, true)
    );
    await setSketchSnapAndAutoUI(page, true, true);
    await expectSketchEntityCount(page, 6, '草圖8-耳座中央隔板');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(page, '草圖8');
    await leftDock.locator('input[placeholder*="20"]').first().fill('1');
    await setCheckboxByLabelText(page, '拔模開/關', false);
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.11-pad-lug-web');

    // Step 12: 基準面5（前基準面 Z=+6.5）+ 前鼻 0.5mm 卡入缺口除料（拔模 -2°）
    await openFeatureFromTabUI(page, '特徵 (Features)', '基準面');
    await leftDock.getByTestId('datum-mode-offset').click();
    await leftDock.getByLabel('第一參考平面').selectOption('plane-front');
    await leftDock.getByTestId('datum-offset-input').fill('6.5');
    await expect(leftDock).toContainText('原點: (0.00, 0.00, 6.50)');
    await leftDock.getByTestId('datum-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 30_000);
    await monitor.assertClean();

    const hw65 = 1.5 + 6.5 * TAN2;
    const nLen = 6.0;
    const n1 = { x: bx - hw65 * sin25, y: by + hw65 * cos25 };
    const n2 = { x: n1.x + nLen * cos25, y: n1.y + nLen * sin25 };
    const n3 = { x: bx + hw65 * sin25 + nLen * cos25, y: by - hw65 * cos25 + nLen * sin25 };
    const n4 = { x: bx + hw65 * sin25, y: by - hw65 * cos25 };

    await enterSketchOnDatumPlaneUI(page, '基準面5' as '前基準面');
    await setSketchSnapAndAutoUI(page, true, false);
    await frameSketchBoxUI(page, -24, 24, -12, 34, 420);
    await drawLineSegmentsUI(page, [n1, n2, n3, n4], true);
    await setSketchSnapAndAutoUI(page, true, true);
    await expectSketchEntityCount(page, 4, '草圖9-耳座前鼻缺口');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長除料');
    await selectSketchInCurrentPM(page, '草圖9');
    await leftDock.locator('input[placeholder*="10"]').first().fill('2');
    await setCheckboxByLabelText(page, '拔模開/關', true);
    await leftDock
      .locator('span', { hasText: '拔模開/關' })
      .locator('xpath=ancestor::div[1]')
      .locator('input[type="text"]')
      .fill('-2');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.12-pocket-lug-notch');

    // Step 13: 鏡射耳座 3 特徵（伸長填料2, 伸長填料3, 伸長除料2）至 -Z 側
    await openFeatureFromTabUI(page, '特徵 (Features)', '鏡射');
    await selectPatternSourceFeaturesUI(page, ['伸長填料2', '伸長填料3', '伸長除料2']);
    await leftDock.getByRole('button', { name: '前基準面 (Z=0)', exact: true }).click();
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.13-mirror-lug', 80);

    // =========================================================================
    // STAGE 4: 302-2-4.stp（雙線鋸齒內螺紋 Bu58×9P4.5）
    // =========================================================================
    // Step 14a: 基準面6（右基準面繞 Y 軸旋轉 -18° 工作平面）
    await openFeatureFromTabUI(page, '特徵 (Features)', '基準面');
    await leftDock.getByTestId('datum-mode-angle').click();
    await leftDock.getByLabel('第一參考平面').selectOption('plane-right');
    await leftDock.getByLabel('旋轉軸').selectOption('axis-y');
    await leftDock.getByTestId('datum-angle-input').fill('-18');
    await leftDock.getByTestId('datum-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 30_000);
    await monitor.assertClean();

    // Step 14b: 螺旋曲線1（上基準面, R=28.5, P=9, N=1.25, 起始角 252°, 右旋）
    await openFeatureFromTabUI(page, '特徵 (Features)', '螺旋曲線');
    await leftDock.getByLabel('起點基準面').selectOption('plane-top');
    await leftDock.getByLabel('起始半徑').fill('28.5');
    await leftDock.getByLabel('起始角度').fill('252');
    await leftDock.getByRole('textbox', { name: '螺距', exact: true }).fill('9');
    await leftDock.getByRole('textbox', { name: '圈數', exact: true }).fill('1.25');
    await leftDock.getByRole('button', { name: '右旋 (RH)' }).click();
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // Step 14c: 草圖10（基準面6 -18°）：鋸齒內螺紋牙型（以 world3DToSketch2D 精確投影 3D 座標）
    const uStart = 252 * DEG;
    const rxDir = Math.cos(uStart); // -sin(18°)
    const rzDir = -Math.sin(uStart); // +cos(18°)
    const rBoreAt = (y: number) => R_BASE - 2.0 / COS2 - y * TAN2;
    const rInTop = rBoreAt(2.25) - 1.5;
    const rInBot = rBoreAt(1.55) - 1.5;
    const rRoot = 29.85;
    const yRootTop = 2.25 + (rRoot - rInTop) * Math.tan(3 * DEG);
    const yRootBot = 1.55 - (rRoot - rInBot) * Math.tan(30 * DEG);
    const threadWorldPt = (r: number, y: number): Point3D => ({
      x: r * rxDir,
      y,
      z: r * rzDir,
    });

    await enterSketchOnDatumPlaneUI(page, '基準面6' as '前基準面');
    const threadPt2D = async (r: number, y: number): Promise<Point2D> => {
      const p = threadWorldPt(r, y);
      return world3DToSketch2D(page, p.x, p.y, p.z);
    };
    const thP1 = await threadPt2D(rInTop, 2.25);
    const thP2 = await threadPt2D(rInBot, 1.55);
    const thP3 = await threadPt2D(rRoot, yRootBot);
    const thP4 = await threadPt2D(rRoot, yRootTop);
    const minThU = Math.min(thP1.x, thP2.x, thP3.x, thP4.x) - 0.8;
    const maxThU = Math.max(thP1.x, thP2.x, thP3.x, thP4.x) + 0.8;
    await frameSketchBoxUI(page, minThU, -0.5, maxThU, 3.5, 420);
    await drawDraftedPolylineUI(page, [thP1, thP2, thP3, thP4], {
      snapStart: false,
      snapEnd: false,
      close: true,
    });
    await expectSketchEntityCount(page, 4, '草圖10-鋸齒內螺紋');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    // Step 14d: 掃掠填料1（3D 螺旋曲線 + AUXILIARY_SPINE + 取消合併結果建立獨立螺紋體）
    await openFeatureFromTabUI(page, '特徵 (Features)', '掃掠填料');
    await selectSketchInCurrentPM(page, '草圖10');
    await leftDock.getByTestId('sweep-path-mode-HELIX').click();
    const helixSel = leftDock.getByLabel('掃掠螺旋曲線');
    const helixVal = await helixSel.locator('option').nth(1).getAttribute('value');
    expect(helixVal).toBeTruthy();
    await helixSel.selectOption(helixVal!);
    await expect(leftDock.getByLabel('掃掠方向模式')).toHaveValue('AUXILIARY_SPINE');
    await setCheckboxByLabelText(page, '合併結果', false);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // Step 15: 草圖11（前基準面）：螺紋起頭斜切修整，僅作用於 sweep-thread 獨立本體
    const xCrestStart = rInBot * rxDir;
    const slopeTrim = (1.55 - 1.125) / xCrestStart;
    const xTrimLeft = -15.0;
    const yTrimLeft = 1.125 + slopeTrim * xTrimLeft;
    const xTrimRight = 5.0;
    const yTrimRight = 1.125 + slopeTrim * xTrimRight;

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -17, -2.5, 7, 3.5, 360);
    await drawDraftedPolylineUI(
      page,
      [
        { x: xTrimLeft, y: yTrimLeft },
        { x: xTrimRight, y: yTrimRight },
        { x: xTrimRight, y: -1.0 },
        { x: xTrimLeft, y: -1.0 },
      ],
      { snapStart: false, snapEnd: false, close: true }
    );
    await expectSketchEntityCount(page, 4, '草圖11-螺紋起頭斜切');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長除料');
    await selectSketchInCurrentPM(page, '草圖11');
    await leftDock.locator('input[placeholder*="10"]').first().fill('32');
    await leftDock.getByTestId('feature-scope-mode-SELECTED_BODIES').click();
    const sweepScopeOpt = leftDock.locator('[data-testid^="scope-option-"]').filter({ hasText: /掃/ }).first();
    await expect(sweepScopeOpt).toBeVisible({ timeout: 5000 });
    await sweepScopeOpt.locator('input[type="checkbox"]').click();
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // Step 16a: 環狀陣列 2×（作用域：所選實體 sweep-thread，繞 Y 軸，取消合併結果）
    await openFeatureFromTabUI(page, '特徵 (Features)', '環狀陣列');
    await leftDock.getByRole('button', { name: '整個實體 (Bodies)', exact: true }).click();
    await leftDock.getByTestId('feature-scope-mode-SELECTED_BODIES').click();
    const patSweepOpt = leftDock.locator('[data-testid^="scope-option-"]').filter({ hasText: /掃/ }).first();
    await expect(patSweepOpt).toBeVisible({ timeout: 5000 });
    await patSweepOpt.locator('input[type="checkbox"]').click();
    await leftDock.getByRole('button', { name: 'Y 軸', exact: true }).click();
    await leftDock.locator('label', { hasText: '總角度' }).locator('..').locator('input').fill('360');
    await leftDock.locator('label', { hasText: '實例數' }).locator('..').locator('input').fill('2');
    await setCheckboxByLabelText(page, '合併結果', false);
    await confirmPropertyManagerUI(page, 120_000);
    await monitor.assertClean();

    // Step 16b: 布林聯集（Target = 鏡射特徵 (Stage 3 主體), Tools = 伸長除料3 + 環狀陣列2x）
    await openFeatureFromTabUI(page, '特徵 (Features)', '布林組合');
    await leftDock.getByRole('button', { name: '聯集 (Fuse)', exact: true }).click();
    const targetBodySel = leftDock.getByLabel('基底主體');
    const targetMirrorVal = await targetBodySel.evaluate((el) => {
      const s = el as HTMLSelectElement;
      const mirOpts = Array.from(s.options).filter((o) => o.text.includes('MIRRORED'));
      return mirOpts.length > 0 ? mirOpts[mirOpts.length - 1].value : '';
    });
    expect(targetMirrorVal).not.toBe('');
    await targetBodySel.selectOption(targetMirrorVal);
    // 驗證已被 伸長除料3 取代的 掃掠填料1 不再被預設誤勾，僅需確認 伸長除料3 + 環狀陣列1
    const sweepToolCb = leftDock.locator('label', { hasText: /掃掠填料|掃出/ }).locator('input[type="checkbox"]');
    if ((await sweepToolCb.count()) > 0) {
      await expect(sweepToolCb.first()).not.toBeChecked();
    }
    const trimToolCb = leftDock
      .locator('label', { hasText: '伸長除料3' })
      .locator('input[type="checkbox"]')
      .first();
    await expect(trimToolCb).toBeVisible({ timeout: 5000 });
    if (!(await trimToolCb.isChecked())) await trimToolCb.click();

    const patToolCb = leftDock
      .locator('label', { hasText: '環狀陣列' })
      .locator('input[type="checkbox"]')
      .first();
    await expect(patToolCb).toBeVisible({ timeout: 5000 });
    if (!(await patToolCb.isChecked())) await patToolCb.click();

    await setCheckboxByLabelText(page, '自動消除共面', true);
    await confirmPropertyManagerUI(page, 120_000);
    await monitor.assertClean();
    await logMilestone(page, 'S4.16-fuse-thread', 92);

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    await setStandardViewUI(page, 'ISO');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '302-2-stage4-final.png');

    // 閘門一：UI 匯出 STEP 幾何／拓撲硬比對 302-2-4.stp
    const exported = await exportStepViaUI(page, 'exam-302-2-e2e.step');
    const stepContent = fs.readFileSync(exported.filePath, 'utf8');
    const report = inspectStepFileContent(stepContent);
    const withKnots = (stepContent.match(/B_SPLINE_SURFACE_WITH_KNOTS/g) || []).length;
    const spheres = (stepContent.match(/SPHERICAL_SURFACE/g) || []).length;
    const finalHealth = await getSolidHealthSnapshot(page);
    const volErrPct = Math.abs(finalHealth.volume - truth4.volume) / truth4.volume;
    const exportedSpansAsc = [...report.bbox.sortedSpans].sort((a, b) => a - b);

    console.log(
      `[302-2 Gate1] solids=${report.solids}, faces=${report.faces}, P/C/K/TR/S/BK=${report.planes}/${report.cylindricalSurfaces}/${report.conicalSurfaces}/${report.toroidalSurfaces + report.surfaceOfRevolution}/${spheres}/${withKnots}, vol=${finalHealth.volume.toFixed(2)} (truth=${truth4.volume.toFixed(2)}, err=${(volErrPct * 100).toFixed(3)}%), spans=${JSON.stringify(exportedSpansAsc.map((v) => +v.toFixed(3)))} vs ${JSON.stringify(truth4Spans.map((v) => +v.toFixed(3)))}`
    );

    expect(report.solids).toBe(1);
    expect(report.faces).toBe(92);
    expect(report.planes).toBe(34);
    expect(report.cylindricalSurfaces).toBe(13);
    expect(report.conicalSurfaces).toBe(33);
    expect(report.toroidalSurfaces + report.surfaceOfRevolution).toBe(2);
    expect(spheres).toBe(4);
    expect(withKnots).toBe(6);
    expect(volErrPct).toBeLessThanOrEqual(0.02);
    expect(Math.abs(exportedSpansAsc[0] - truth4Spans[0])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(exportedSpansAsc[1] - truth4Spans[1])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(exportedSpansAsc[2] - truth4Spans[2])).toBeLessThanOrEqual(0.5);

    // 閘門二：開新檔 ➔ OpenFileDialog 重讀 STEP 往返閉環驗證
    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 30_000);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const openDialog = page.getByRole('dialog', { name: /開啟檔案/ });
    await expect(openDialog).toBeVisible({ timeout: 10_000 });
    await openDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await openDialog.getByRole('button', { name: '確認開啟 (Open)' }).click();
    await expect(openDialog).toBeHidden({ timeout: 60_000 });
    await waitForCadAndSolverIdle(page, 60_000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    const reimportedSpansAsc = sortedSpansAsc(reimportedHealth.boundingBox);
    const preSpansAsc = sortedSpansAsc(finalHealth.boundingBox);
    console.log(
      `[302-2 Gate2] payloadCount=${reimportedHealth.payloadCount}, reimportedSpans=${JSON.stringify(reimportedSpansAsc.map((v) => +v.toFixed(3)))}`
    );
    expect(Math.abs(reimportedSpansAsc[0] - preSpansAsc[0])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reimportedSpansAsc[1] - preSpansAsc[1])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(reimportedSpansAsc[2] - preSpansAsc[2])).toBeLessThanOrEqual(0.5);

    await setStandardViewUI(page, 'ISO');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '302-2-step5-reimported.png');
    await monitor.assertClean();
  });
});
