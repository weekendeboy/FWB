/**
 * FreeWebCAD 全 UI 擬真建構 E2E 驗收：301-1 水龍頭把手（Stage 1 -> Stage 2 -> Stage 3）
 * File: FreeWebCad/e2e/exam-301-1-faucet-handle.spec.ts
 *
 * 嚴格遵守 Playbook §5 & §6 與 GEMINI.md 最高憲法：
 * - 100% 透過真實 Playwright UI 事件操作（切換 Ribbon、基準面選取、進入草圖、Canvas 滑鼠繪圖、
 *   智慧型尺寸標註、PropertyManager 參數填寫與綠勾確認、3D 滑鼠拾取面/邊線、匯出 STEP、
 *   開新檔、再匯入 STEP）。
 * - 嚴禁透過 window.__test_bridge__ 改寫任何 Store 狀態、草圖圖元或 3D 特徵。
 * - 僅於 3D 點選前計算鏡頭方位與網格投影座標，與於草圖繪製後唯讀確認圖元/DOF，
 *   並於里程碑及最終 STEP 匯出/重開回合執行 Playbook §6 雙重幾何拓撲硬閘門。
 */

import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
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
// 301-1 精確工程常數（對齊 src/workers/__tests__/exam-301-1-headless.occt.test.ts）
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
// 100% UI 操作共用輔助函式
// ---------------------------------------------------------------------------

async function getCanvasBox(page: Page) {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Error('找不到 3D Canvas');
  return box;
}

async function clickRibbonTabUI(
  page: Page,
  tabName: '特徵 (Features)' | '草圖 (Sketch)' | '曲面 (Surfaces)'
): Promise<void> {
  await page.locator('header').getByRole('button', { name: tabName, exact: true }).click();
}

async function openFeatureFromTabUI(
  page: Page,
  tabName: '特徵 (Features)' | '曲面 (Surfaces)',
  buttonLabel: string
): Promise<void> {
  await clickRibbonTabUI(page, tabName);
  const btn = page
    .locator('header')
    .locator('button')
    .filter({ has: page.locator('span', { hasText: new RegExp(`^${buttonLabel}$`) }) })
    .first();
  await expect(btn).toBeVisible({ timeout: 5000 });
  await btn.click();
  await page.waitForTimeout(150);
}

async function confirmPropertyManagerUI(page: Page): Promise<void> {
  const leftDock = page.locator('aside').first();
  const confirmBtn = leftDock.locator('button[title*="確認"]').first();
  await expect(confirmBtn).toBeVisible({ timeout: 10000 });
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

async function selectSketchInCurrentPM(page: Page, sketchNamePrefix: string): Promise<void> {
  const leftDock = page.locator('aside').first();
  const sel = leftDock.locator('select').first();
  await expect(sel).toBeVisible({ timeout: 5000 });
  const optVal = await sel.evaluate((el, prefix) => {
    const select = el as HTMLSelectElement;
    const match = Array.from(select.options).find((o) => o.text.includes(prefix));
    return match ? match.value : '';
  }, sketchNamePrefix);
  expect(optVal, `找不到草圖選項 "${sketchNamePrefix}"`).not.toBe('');
  await sel.selectOption(optVal);
}

/**
 * 在草圖內自動縮放與平移鏡頭，使 [minU..maxU] x [minV..maxV] 完整置入畫布中央且具備足夠繪圖精度
 */
async function frameSketchBoxUI(
  page: Page,
  minU: number,
  minV: number,
  maxU: number,
  maxV: number,
  targetMinPxWidth = 320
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

  // 先利用 Shift + 中鍵拖曳將包圍盒中心移至畫布中央
  for (let p = 0; p < 2; p++) {
    const mScr = await screen2D(page, mid);
    const dx = box.width / 2 - mScr.canvasRelX;
    const dy = box.height / 2 - mScr.canvasRelY;
    if (Math.hypot(dx, dy) > 40) {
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

  // 注意：ViewportController 預設 invertZoom = true (SolidWorks 慣例：wheel deltaY > 0 放大，deltaY < 0 縮小)
  for (let iter = 0; iter < 18; iter++) {
    const sc = await Promise.all(corners.map((c) => screen2D(page, c)));
    const xs = sc.map((s) => s.canvasRelX);
    const ys = sc.map((s) => s.canvasRelY);
    const spanPxX = Math.max(...xs) - Math.min(...xs);
    const spanPxY = Math.max(...ys) - Math.min(...ys);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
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
  const summary = await page.evaluate(() => {
    const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
    return ents.map((e) => e.type);
  });
  console.log(`[Sketch ${label}] entities=${summary.length}`, JSON.stringify(summary));
  expect(summary.length, `草圖 ${label} 圖元數量異常`).toBe(expectedCount);
}

async function drawCircleWithDiaUI(
  page: Page,
  diameter: number,
  labelOffset: Point2D
): Promise<void> {
  const r = diameter / 2;
  await frameSketchBoxUI(page, -r * 1.8, -r * 1.8, r * 1.8, r * 1.8, 280);
  await selectSketchRibbonToolUI(page, '圓形');
  await click2D(page, { x: 0, y: 0 });
  await click2D(page, { x: r, y: 0 });
  await placeSmartDimensionUI(page, [{ x: r, y: 0 }], labelOffset, String(diameter));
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
// 唯讀網格幾何查表與 3D 滑鼠選取器（僅讀 meshPayloads / selectedSubShapes，零寫入）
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

async function getSelectedSubShapeCount(
  page: Page,
  subType?: 'FACE' | 'EDGE'
): Promise<number> {
  return page.evaluate((st) => {
    const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
    return st ? subs.filter((s) => s.subType === st).length : subs.length;
  }, subType);
}

/**
 * 從當前唯一可見 SOLID meshPayloads 依規則篩選候選 FACE（回傳複數候選點擊座標，可選填三角面篩選條件避開遮擋區）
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
      const pool = matchedTris;
      const sortedTris = [...pool].sort((a, b) => b.area - a.area);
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
 * 點選 3D 表面（供 Pad/Pocket UP_TO_SURFACE / OFFSET_FROM_SURFACE，或 Shell 開口 / SurfaceOffset 選面）
 * 每次點擊後確認 targetBadge 或 selectedSubShapes 已正確選中目標 localIndex；若遮擋則重試候選點或切換鏡頭視角。
 */
async function pick3DFaceUI(
  page: Page,
  candidate: PickCandidate,
  mode: 'SINGLE_BADGE' | 'MULTI_SELECT'
): Promise<void> {
  const beforeRefs = await page.evaluate(() =>
    (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? []).map(
      (s) => `${s.subType}:${s.localIndex}`
    )
  );
  const targetKey = `FACE:${candidate.localIndex}`;
  if (mode === 'MULTI_SELECT' && beforeRefs.includes(targetKey)) return;

  const useShift = mode === 'MULTI_SELECT' && beforeRefs.length > 0;
  for (const pt of candidate.pts) {
    const scr = await screen3D(page, pt);
    const box = await getCanvasBox(page);
    if (
      scr.canvasRelX < 12 ||
      scr.canvasRelX > box.width - 12 ||
      scr.canvasRelY < 12 ||
      scr.canvasRelY > box.height - 12
    ) {
      continue;
    }
    await clickWorld3D(page, pt.x, pt.y, pt.z, useShift ? { shift: true } : undefined);
    await page.waitForTimeout(120);

    const picked = await page.evaluate((idx) => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      const last = subs[subs.length - 1];
      return subs.some((s) => s.subType === 'FACE' && s.localIndex === idx) && last?.localIndex === idx;
    }, candidate.localIndex);

    if (picked) return;
  }

  // Fallback：小角度微微偏轉視角並放大后再嘗試一次
  await orbitViewportUI(page, 45, -25);
  for (const pt of candidate.pts.slice(0, 4)) {
    await clickWorld3D(page, pt.x, pt.y, pt.z, useShift ? { shift: true } : undefined);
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
 * 點選一條或多條 3D 邊線（供 Fillet），逐條驗證 selectedSubShapes 確實累積該 EDGE
 */
async function pick3DEdgesUI(
  page: Page,
  candidates: PickCandidate[],
  altOrbitDirs?: Point3D[]
): Promise<void> {
  const leftDock = page.locator('aside').first();
  const wantedSet = new Set(candidates.map((c) => c.localIndex));

  for (const edge of candidates) {
    const alreadyPicked = await page.evaluate((idx) => {
      const subs = window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [];
      return subs.some((s) => s.subType === 'EDGE' && s.localIndex === idx);
    }, edge.localIndex);
    if (alreadyPicked) continue;

    let picked = false;
    const tryClickSamples = async () => {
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
        await click3D(page, pt);
        await page.waitForTimeout(100);
        const afterIndices = await page.evaluate(() =>
          (window.__test_bridge__?.useCadStore.getState().selectedSubShapes ?? [])
            .filter((s) => s.subType === 'EDGE')
            .map((s) => s.localIndex)
        );

        // 若誤擊其他已選邊線造成反選，立刻補點一次復原並換下一個採樣點
        if (beforeIndices.some((b) => !afterIndices.includes(b))) {
          await click3D(page, pt);
          await page.waitForTimeout(80);
          continue;
        }

        // 若誤選非目標邊線，透過左側 PropertyManager 清單的「移除此項目」按鈕剔除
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
// 雙重驗收主測試：301-1 水龍頭把手（全 UI 建構 -> 雙重 STEP 驗收）
// ---------------------------------------------------------------------------
test.describe('全 UI 考題驗收：301-1 水龍頭把手（Faucet Handle Stage 1 -> 2 -> 3）', () => {
  test('100% UI 完成全部草圖與 3D 特徵，通過里程碑與雙重 STEP 驗收閘門', async ({
    page,
  }) => {
    test.setTimeout(600_000);
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1440, height: 900 });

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

    await page.goto('/');
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 25000 });
    await expect(page.getByText('WASM B-Rep')).toBeVisible({ timeout: 25000 });
    await waitForCadAndSolverIdle(page);

    const leftDock = page.locator('aside').first();

    // =========================================================================
    // STAGE 1: 301-1-1（雙向掃出蓋 + 輪廓交集）
    // =========================================================================

    // 1.1 草圖1（前基準面）：R210 頂拱路徑弧
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -40, 0, 115, 55, 420);
    await drawThreePointArcUI(
      page,
      { x: X_PATH_RIGHT, y: Y_PATH_RIGHT },
      { x: -26, y: 20 },
      { x: X_ARC_CENTER, y: 46 }
    );
    await expectSketchEntityCount(page, 1, '草圖1-SweepPath');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    // 1.2 基準面4：對齊草圖1最高點 X（右基準面等距平移）
    const sk1PeakX = await page.evaluate((fallbackX) => {
      const feats = window.__test_bridge__?.useCadStore.getState().document?.bodies[0]?.features ?? [];
      const sk1 = feats.find((f) => f.type === 'SKETCH');
      if (sk1 && sk1.type === 'SKETCH') {
        const arc = Object.values(sk1.entities).find((e) => e.type === 'ARC');
        if (arc && arc.type === 'ARC') return arc.center.x;
      }
      return fallbackX;
    }, X_ARC_CENTER);
    await openFeatureFromTabUI(page, '特徵 (Features)', '基準面');
    await leftDock.getByLabel('第一參考平面').selectOption('plane-right');
    await leftDock.getByTestId('datum-offset-input').fill(sk1PeakX.toFixed(9));
    await leftDock.getByTestId('datum-confirm-btn').click();
    await waitForCadAndSolverIdle(page);
    await monitor.assertClean();

    // 1.3 草圖2（基準面4）：R100 / R94 / 6mm 環形段封閉輪廓
    const ySideTop = -54 + Math.sqrt(100 * 100 - 26 * 26);
    const ySideBot = -54 + Math.sqrt(94 * 94 - 26 * 26);
    const ySideMid = 0.5 * (ySideTop + ySideBot);
    await zoomToFitUI(page);
    await enterSketchOnDatumPlaneUI(page, '基準面4' as '前基準面');
    await frameSketchBoxUI(page, -35, -4, 35, 52, 360);
    await drawThreePointArcUI(
      page,
      { x: 26, y: ySideTop },
      { x: -26, y: ySideTop },
      { x: 0, y: 46 }
    );
    await drawLineSegmentsUI(page, [
      { x: -26, y: ySideTop },
      { x: -26, y: ySideBot },
    ]);
    await drawThreePointArcUI(
      page,
      { x: -26, y: ySideBot },
      { x: 26, y: ySideBot },
      { x: 0, y: 40 }
    );
    await drawLineSegmentsUI(page, [
      { x: 26, y: ySideBot },
      { x: 26, y: ySideTop },
    ]);
    await addSketchRelationViaUI(page, [{ x: -26, y: ySideMid }], '垂直');
    await addSketchRelationViaUI(page, [{ x: 26, y: ySideMid }], '垂直');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: -26, y: ySideMid }], { x: -13, y: 20 }, '26');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 26, y: ySideMid }], { x: 13, y: 20 }, '26');
    await addSketchRelationViaUI(page, [{ x: 0, y: 46 }, { x: 0, y: 40 }], '同心');
    await placeSmartDimensionUI(page, [{ x: 0, y: 46 }], { x: 0, y: 54 }, '100');
    await placeSmartDimensionUI(page, [{ x: 0, y: 40 }], { x: 0, y: 31 }, '94');
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: -26, y: ySideTop }],
      { x: -34, y: 21 },
      ySideTop.toFixed(8)
    );
    await expectSketchEntityCount(page, 4, '草圖2-SweepProf');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    // 1.4 掃掠填料：草圖2 沿 草圖1（FRENET + TRANSFORMED）
    await openFeatureFromTabUI(page, '特徵 (Features)', '掃掠填料');
    const profOpt = await leftDock
      .getByLabel('輪廓截面草圖')
      .evaluate((el) => {
        const s = el as HTMLSelectElement;
        return Array.from(s.options).find((o) => o.text.includes('草圖2'))?.value ?? '';
      });
    const pathOpt = await leftDock
      .getByLabel('掃掠路徑草圖')
      .evaluate((el) => {
        const s = el as HTMLSelectElement;
        return Array.from(s.options).find((o) => o.text.includes('草圖1'))?.value ?? '';
      });
    expect(profOpt).not.toBe('');
    expect(pathOpt).not.toBe('');
    await leftDock.getByLabel('輪廓截面草圖').selectOption(profOpt);
    await leftDock.getByLabel('掃掠路徑草圖').selectOption(pathOpt);
    await leftDock.getByLabel('掃掠方向模式').selectOption('FRENET');
    await leftDock.getByLabel('轉角過渡模式').selectOption('TRANSFORMED');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // 1.5 草圖3（上基準面）：俯視外框（精確鎖定原點圓心 R26 左半圓 + 斜邊 + R100 右弧）
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -35, -28, 100, 28, 460);
    await drawCenterPointArcUI(
      page,
      { x: 0, y: 0 },
      { x: X_NECK_TANGENT, y: 20 },
      { x: -26, y: 0 },
      { x: X_NECK_TANGENT, y: -20 }
    );
    await placeSmartDimensionUI(page, [{ x: -26, y: 0 }], { x: -34, y: 0 }, '26');
    await drawLineSegmentsUI(page, [
      { x: X_NECK_TANGENT, y: -20 },
      { x: X_TIP_CORNER, y: -12.5 },
    ]);
    await drawThreePointArcUI(
      page,
      { x: X_TIP_CORNER, y: -12.5 },
      { x: X_TIP_CORNER, y: 12.5 },
      { x: 90, y: 0 }
    );
    await drawLineSegmentsUI(page, [
      { x: X_TIP_CORNER, y: 12.5 },
      { x: X_NECK_TANGENT, y: 20 },
    ]);
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: X_NECK_TANGENT, y: 20 }], { x: 40, y: 10 }, '20');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: X_NECK_TANGENT, y: -20 }], { x: 40, y: -10 }, '20');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: X_TIP_CORNER, y: 12.5 }], { x: 85, y: 6 }, '12.5');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: X_TIP_CORNER, y: -12.5 }], { x: 85, y: -6 }, '12.5');
    await placeSmartDimensionUI(page, [{ x: 90, y: 0 }], { x: 98, y: 0 }, '100');
    await expectSketchEntityCount(page, 4, '草圖3-Intersect');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    // 1.6 伸長填料（深度 60，取消勾選合併結果建立獨立交集工具體）
    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(page, '草圖3');
    await leftDock.locator('input[placeholder*="20"]').first().fill('60');
    await setCheckboxByLabelText(page, '合併結果', false);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // 1.7 布林交集 (Common)
    await openFeatureFromTabUI(page, '特徵 (Features)', '布林組合');
    await leftDock.getByRole('button', { name: '交集 (Common)', exact: true }).click();
    const baseSweepVal = await leftDock
      .getByLabel('基底主體')
      .evaluate((el) => {
        const s = el as HTMLSelectElement;
        return Array.from(s.options).find((o) => o.text.includes('SWEEP'))?.value ?? '';
      });
    expect(baseSweepVal).not.toBe('');
    await leftDock.getByLabel('基底主體').selectOption(baseSweepVal);
    await setCheckboxByLabelText(page, '伸長填料', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    const s1Health = await getSolidHealthSnapshot(page);
    const s1Err = Math.abs(s1Health.volume - truth1.volume) / truth1.volume;
    console.log(
      `[Stage 1] vol=${s1Health.volume.toFixed(2)} (truth=${truth1.volume.toFixed(2)}, err=${(s1Err * 100).toFixed(3)}%), spans=${JSON.stringify(sortedSpansOf(s1Health.boundingBox))}`
    );
    expect(s1Err).toBeLessThanOrEqual(0.02);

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
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await drawCircleWithDiaUI(page, 52, { x: 34, y: 14 });
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(page, '草圖4');
    await leftDock.getByTestId('pad-end-condition-select').selectOption('UP_TO_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.15, y: 0.95, z: 0.25 }, { x: 45, y: 44, z: 0 });
    const topCapFaces = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y > 0.5 && f.max.y > 44 && f.max.x > 80 && f.min.x < 0`,
      `t => t.center.x > 25 && t.center.x < 80 && Math.abs(t.center.z) < 12`
    );
    expect(topCapFaces.length).toBeGreaterThan(0);
    await pick3DFaceUI(page, topCapFaces[0], 'SINGLE_BADGE');
    await setCheckboxByLabelText(page, '自動延伸', true);
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.1-hub');

    // 2.2 薄殼 (Shell)：移除底面 (y≈0)，向內壁厚 3.5 mm
    await openFeatureFromTabUI(page, '特徵 (Features)', '薄殼');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.12, y: -0.96, z: 0.22 }, { x: 0, y: 0, z: 0 });
    const hubBottomFaces = await findSolidFacesInMesh(
      page,
      `f => Math.abs(f.min.y) < 0.5 && Math.abs(f.max.y) < 0.5 && f.max.x < 28 && f.avgNormal.y < -0.8`
    );
    expect(hubBottomFaces.length).toBe(1);
    await pick3DFaceUI(page, hubBottomFaces[0], 'MULTI_SELECT');
    await setCheckboxByLabelText(page, '向外增厚', false);
    await leftDock.locator('input[placeholder="1.0 mm"]').fill('3.5');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.2-shell');

    // 2.3 草圖5（上基準面）：Ø47 (R23.5) 圓 -> 伸長除料成形至內頂棚 (R96.5)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await drawCircleWithDiaUI(page, 47, { x: 32, y: 12 });
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長除料');
    await selectSketchInCurrentPM(page, '草圖5');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('UP_TO_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.08, y: -0.99, z: 0.08 }, { x: 0, y: 38, z: 0 });
    const innerCeilingFor47 = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y < -0.5 && f.min.x < 0 && f.max.x < 28 && f.max.y > 33 && f.max.y < 39 && f.min.y > 10`,
      `t => Math.hypot(t.center.x, t.center.z) < 16`
    );
    expect(innerCeilingFor47.length).toBeGreaterThan(0);
    await pick3DFaceUI(page, innerCeilingFor47[0], 'SINGLE_BADGE');
    await setCheckboxByLabelText(page, '自動延伸', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.3-p47');

    // 2.4 草圖6（上基準面）：Ø20 (R10) 圓 -> 伸長至距離內頂棚 NORMAL -1mm
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await drawCircleWithDiaUI(page, 20, { x: 18, y: 8 });
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(page, '草圖6');
    await leftDock.getByTestId('pad-end-condition-select').selectOption('OFFSET_FROM_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.08, y: -0.99, z: 0.08 }, { x: 0, y: 38, z: 0 });
    const innerCeilingFor20 = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y < -0.5 && f.min.x < 0 && f.max.x < 28 && f.max.y > 33 && f.max.y < 39 && f.min.y > 10`,
      `t => Math.hypot(t.center.x, t.center.z) > 13 && Math.hypot(t.center.x, t.center.z) < 19`
    );
    expect(innerCeilingFor20.length).toBeGreaterThan(0);
    await pick3DFaceUI(page, innerCeilingFor20[0], 'SINGLE_BADGE');
    await leftDock.getByTestId('extrude-surface-offset-input').fill('1');
    await leftDock.getByRole('button', { name: '法向等距 (Normal)', exact: true }).click();
    const revBtn = leftDock.getByTestId('extrude-reverse-offset-btn');
    const isRev = await revBtn.evaluate((el) => el.className.includes('bg-amber-500/20'));
    if (!isRev) {
      await revBtn.click();
    }
    await setCheckboxByLabelText(page, '自動延伸', true);
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.4-boss20');

    // 2.5 Ø20 凸台根部 R2 圓角（從下方觀察柱-頂棚交線）
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(page, '相切傳播', false);
    await leftDock.locator('input[placeholder="2 mm"]').fill('2');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.12, y: -0.98, z: 0.12 }, { x: 0, y: 36, z: 0 });
    const bossRootEdges = await findSolidEdgesInMesh(
      page,
      `e => !e.isStraightY && e.mid.y > 30 && e.mid.y < 42 && Math.abs(Math.hypot(e.mid.x, e.mid.z) - 10) < 1.2`
    );
    expect(bossRootEdges.length).toBeGreaterThan(0);
    await pick3DEdgesUI(page, bossRootEdges, [
      { x: -0.15, y: -0.97, z: 0.15 },
      { x: 0.15, y: -0.97, z: -0.15 },
    ]);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.5-r2boss');

    // 2.6 草圖7（上基準面）：12x12 方孔 -> 伸長除料成形至內頂棚 (UP_TO_SURFACE)
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -14, -14, 14, 14, 300);
    await selectSketchRibbonToolUI(page, '中心矩形', '選擇矩形類型');
    await click2D(page, { x: 0, y: 0 });
    await click2D(page, { x: 6, y: 6 });
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長除料');
    await selectSketchInCurrentPM(page, '草圖7');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('UP_TO_SURFACE');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.08, y: -0.99, z: 0.08 }, { x: 0, y: 38, z: 0 });
    const innerCeilingForSq = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y < -0.5 && f.min.x < 0 && f.max.x < 28 && f.max.y > 33 && f.max.y < 39 && f.min.y > 10`,
      `t => Math.hypot(t.center.x, t.center.z) > 13 && Math.hypot(t.center.x, t.center.z) < 19`
    );
    expect(innerCeilingForSq.length).toBeGreaterThan(0);
    await pick3DFaceUI(page, innerCeilingForSq[0], 'SINGLE_BADGE');
    await setCheckboxByLabelText(page, '自動延伸', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.6-sq12');

    // 2.7 頸側與馬鞍面 R15 大圓角（相切傳播=true）
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(page, '相切傳播', true);
    await leftDock.locator('input[placeholder="2 mm"]').fill('15');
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
    await pick3DEdgesUI(page, r15PosZEdges, [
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
    await pick3DEdgesUI(page, r15NegZEdges, [
      { x: 0.78, y: 0.45, z: -0.42 },
      { x: 0.65, y: 0.6, z: -0.46 },
      { x: 0.75, y: -0.45, z: -0.48 },
      { x: 0.45, y: 0.35, z: -0.82 },
      { x: 0.9, y: 0.2, z: -0.38 },
    ]);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.7-r15');

    // 2.8 尖端垂直角邊 R10 圓角（相切傳播=false）
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(page, '相切傳播', false);
    await leftDock.locator('input[placeholder="2 mm"]').fill('10');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.75, y: 0.45, z: 0.48 }, { x: 89, y: 41, z: 12.5 });
    const r10PosZ = await findSolidEdgesInMesh(
      page,
      `e => e.isStraightY && e.mid.x > 85 && e.mid.z > 5 && e.mid.y > 34`
    );
    expect(r10PosZ.length).toBe(1);
    await pick3DEdgesUI(page, r10PosZ);
    await orbitToDirUI(page, { x: 0.75, y: 0.45, z: -0.48 }, { x: 89, y: 41, z: -12.5 });
    const r10NegZ = await findSolidEdgesInMesh(
      page,
      `e => e.isStraightY && e.mid.x > 85 && e.mid.z < -5 && e.mid.y > 34`
    );
    expect(r10NegZ.length).toBe(1);
    await pick3DEdgesUI(page, r10NegZ);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.8-r10');

    // 2.9 底緣 9 條邊線 R2 圓角（先選全 9 條邊線，再填 R=2，相切傳播=false）
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await setCheckboxByLabelText(page, '相切傳播', false);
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
    await pick3DEdgesUI(page, bottomRim9Edges, [
      { x: 0.45, y: -0.82, z: 0.35 },
      { x: 0.45, y: -0.82, z: -0.35 },
      { x: 0.05, y: -0.98, z: -0.2 },
      { x: 0.25, y: -0.6, z: 0.76 },
      { x: 0.25, y: -0.6, z: -0.76 },
      { x: 0.82, y: -0.5, z: 0.28 },
      { x: 0.82, y: -0.5, z: -0.28 },
      { x: -0.2, y: -0.96, z: 0.2 },
    ]);
    await leftDock.locator('input[placeholder="2 mm"]').fill('2');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('2.9-r2');

    const s2Health = await getSolidHealthSnapshot(page);
    const s2Err = Math.abs(s2Health.volume - truth2.volume) / truth2.volume;
    console.log(
      `[Stage 2] vol=${s2Health.volume.toFixed(2)} (truth=${truth2.volume.toFixed(2)}, err=${(s2Err * 100).toFixed(3)}%), spans=${JSON.stringify(sortedSpansOf(s2Health.boundingBox))}`
    );
    expect(s2Err).toBeLessThanOrEqual(0.02);

    // =========================================================================
    // STAGE 3: 301-1-3（兩組變化半徑圓角 + 0.5mm 曲面偏移凹雕 + 側孔旋轉切除）
    // =========================================================================

    // 3.1 頂部外周變化半徑圓角 (VF1: 8 條邊線, R3..R15..R3 -> R3..R2 -> R2)
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await leftDock.getByRole('button', { name: '變化半徑 (Variable)', exact: true }).click();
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
          mid: { x: +x.edgeMid!.x.toFixed(1), y: +x.edgeMid!.y.toFixed(1), z: +x.edgeMid!.z.toFixed(1) },
        }))
      )
    );
    expect(topVarEdges.length).toBe(8);

    await pick3DEdgesUI(page, topVarEdges, [
      { x: -0.35, y: 0.88, z: 0.32 },
      { x: 0.65, y: 0.72, z: 0.25 },
      { x: 0.15, y: 0.92, z: -0.36 },
    ]);
    await setCheckboxByLabelText(page, '相切傳播', false);

    for (const edge of topVarEdges) {
      await leftDock.getByText(`邊線 <${edge.localIndex}>`, { exact: true }).click();
      await page.waitForTimeout(80);
      while ((await leftDock.locator('button[title="刪除此控制點"]').count()) > 0) {
        await leftDock.locator('button[title="刪除此控制點"]').first().click();
        await page.waitForTimeout(40);
      }
      const midX = edge.edgeMid!.x;
      const r1Input = leftDock.locator('input[placeholder="3"]');
      const r2Input = leftDock.locator('input[placeholder="2"]');

      if (midX < 0) {
        // Hub 前弧: V1=3, V2=3, u=0.5 站點 R=15
        await r1Input.fill('3');
        await r2Input.fill('3');
        await leftDock.getByRole('button', { name: '新增站點', exact: true }).click();
        await leftDock.locator('input[title="比例 u (0.01 ~ 0.99)"]').first().fill('0.5');
        await leftDock.locator('input[title="控制站點半徑 (mm)"]').first().fill('15');
        await leftDock.getByRole('button', { name: '平滑過渡 (Smooth)', exact: true }).click();
      } else {
        const r1 = edge.edgeStart!.x < 17 ? '3' : '2';
        const r2 = edge.edgeEnd!.x < 17 ? '3' : '2';
        await r1Input.fill(r1);
        await r2Input.fill(r2);
        await leftDock.getByRole('button', { name: '平滑過渡 (Smooth)', exact: true }).click();
      }
    }
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('3.1-vf1');

    // 3.2 內部 Ø47 空腔頂棚交線變化半徑圓角 (VF2: r(x) = 7 - 5*(x/23.5))
    await openFeatureFromTabUI(page, '特徵 (Features)', '圓角');
    await leftDock.getByRole('button', { name: '變化半徑 (Variable)', exact: true }).click();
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
          mid: { x: +x.edgeMid!.x.toFixed(1), y: +x.edgeMid!.y.toFixed(1), z: +x.edgeMid!.z.toFixed(1) },
        }))
      )
    );
    expect(innerVarEdges.length).toBeGreaterThan(0);

    await pick3DEdgesUI(page, innerVarEdges, [
      { x: -0.15, y: -0.97, z: 0.18 },
      { x: -0.15, y: -0.97, z: -0.18 },
      { x: 0.18, y: -0.98, z: 0.05 },
      { x: 0.18, y: -0.98, z: -0.05 },
      { x: 0.02, y: -0.999, z: 0.02 },
      { x: -0.02, y: -0.999, z: -0.02 },
      { x: -0.02, y: -0.999, z: 0.02 },
      { x: 0.02, y: -0.999, z: -0.02 },
    ]);
    await setCheckboxByLabelText(page, '相切傳播', false);

    const rInnerAtX = (xVal: number) => +(7 - 5 * (xVal / 23.5)).toFixed(3);
    for (const edge of innerVarEdges) {
      await leftDock.getByText(`邊線 <${edge.localIndex}>`, { exact: true }).click();
      await page.waitForTimeout(80);
      while ((await leftDock.locator('button[title="刪除此控制點"]').count()) > 0) {
        await leftDock.locator('button[title="刪除此控制點"]').first().click();
        await page.waitForTimeout(40);
      }
      const poly = edge.edgePolyline!;
      const cum = edge.edgeCumLengths!;
      const total = edge.edgeTotalLength!;
      const p0 = interpPolylineAtU(poly, cum, total, 0);
      const p1 = interpPolylineAtU(poly, cum, total, 1);

      await leftDock.locator('input[placeholder="3"]').fill(String(rInnerAtX(p0.x)));
      await leftDock.locator('input[placeholder="2"]').fill(String(rInnerAtX(p1.x)));

      const stationUs = [0.25, 0.5, 0.75];
      for (let k = 0; k < stationUs.length; k++) {
        const u = stationUs[k];
        const pu = interpPolylineAtU(poly, cum, total, u);
        await leftDock.getByRole('button', { name: '新增站點', exact: true }).click();
        await leftDock.locator('input[title="比例 u (0.01 ~ 0.99)"]').nth(k).fill(String(u));
        await leftDock
          .locator('input[title="控制站點半徑 (mm)"]')
          .nth(k)
          .fill(String(rInnerAtX(pu.x)));
      }
      await leftDock.getByRole('button', { name: '平滑過渡 (Smooth)', exact: true }).click();
    }
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('3.2-vf2');

    // 3.3 頂部 0.5mm 曲面凹雕：草圖8（上基準面）-> Pad(55, merge=false) -> SurfaceOffset(-0.5) -> CutWithSurface -> Boolean(CUT)
    const xc5 = -Math.sqrt(19 * 19 - 7 * 7);
    const t24 = Math.atan2(7, xc5);
    const x24Top = 24 * Math.cos(t24);
    const y24Top = 24 * Math.sin(t24);

    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -30, -18, 18, 18, 380);
    await drawThreePointArcUI(
      page,
      { x: 0, y: -12 },
      { x: 0, y: 12 },
      { x: 12, y: 0 }
    );
    await drawLineSegmentsUI(page, [
      { x: 0, y: 12 },
      { x: xc5, y: 12 },
    ]);
    await drawThreePointArcUI(
      page,
      { x: xc5, y: 12 },
      { x: x24Top, y: y24Top },
      arcMidpoint(xc5, 7, 5, xc5, 12, x24Top, y24Top, true)
    );
    await drawThreePointArcUI(
      page,
      { x: x24Top, y: y24Top },
      { x: x24Top, y: -y24Top },
      { x: -24, y: 0 }
    );
    await drawThreePointArcUI(
      page,
      { x: x24Top, y: -y24Top },
      { x: xc5, y: -12 },
      arcMidpoint(xc5, -7, 5, x24Top, -y24Top, xc5, -12, true)
    );
    await drawLineSegmentsUI(page, [
      { x: xc5, y: -12 },
      { x: 0, y: -12 },
    ]);
    await expectSketchEntityCount(page, 6, '草圖8-Deboss');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '伸長填料');
    await selectSketchInCurrentPM(page, '草圖8');
    await leftDock.locator('input[placeholder*="20"]').first().fill('55');
    await setCheckboxByLabelText(page, '合併結果', false);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // 3.3b 曲面 -> 偏移/複製 (-0.5 mm)：選取 VF2 頂部 Torus R100 與 Hub 前緣 R15 穹頂 BSpline 面
    await openFeatureFromTabUI(page, '曲面 (Surfaces)', '偏移/複製');
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: -0.15, y: 0.92, z: 0.36 }, { x: 10, y: 40, z: 0 });
    const vf2TopFaces = await findSolidFacesInMesh(
      page,
      `f => f.avgNormal.y > 0.35 && f.max.y > 30 && ((f.min.x < 10 && f.max.x > 80) || (f.min.x < -24 && f.centroid.x < -10))`
    );
    console.log(`[Stage 3 SurfOffset] 候選頂面數 = ${vf2TopFaces.length}`);
    expect(vf2TopFaces.length).toBeGreaterThanOrEqual(2);
    for (const face of vf2TopFaces) {
      await pick3DFaceUI(page, face, 'MULTI_SELECT');
    }
    await leftDock.getByRole('button', { name: '加入已選面', exact: true }).click();
    const surfFacesLabel = await leftDock.locator('span', { hasText: /目標表面/ }).textContent();
    console.log('[DIAG 3.3b]', surfFacesLabel);
    const revOffsetBtn = leftDock.locator('button[title="反轉法向偏移方向"]');
    const isOffsetRev = await revOffsetBtn.evaluate((el) =>
      el.className.includes('bg-teal-500/20')
    );
    if (!isOffsetRev) {
      await revOffsetBtn.click();
    }
    await leftDock.locator('input[type="text"]').first().fill('0.5');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // 3.3c 曲面 -> 曲面切除：切割偏移曲面，目標=凹雕工具體 Pad，反轉保留方向，自動延伸
    await openFeatureFromTabUI(page, '曲面 (Surfaces)', '曲面切除');
    const surfOpt = await leftDock
      .getByLabel('切割曲面或基準面')
      .evaluate((el) => {
        const s = el as HTMLSelectElement;
        return Array.from(s.options).find((o) => o.text.includes('偏移'))?.value ?? '';
      });
    const debossPadOpt = await leftDock
      .getByLabel('目標切割實體')
      .evaluate((el) => {
        const s = el as HTMLSelectElement;
        const padOpts = Array.from(s.options).filter((o) => o.text.includes('(PAD)'));
        return padOpts[padOpts.length - 1]?.value ?? '';
      });
    expect(surfOpt).not.toBe('');
    expect(debossPadOpt).not.toBe('');
    await leftDock.getByLabel('切割曲面或基準面').selectOption(surfOpt);
    await leftDock.getByLabel('目標切割實體').selectOption(debossPadOpt);
    const revCutBtn = leftDock.getByRole('button', { name: '反轉方向', exact: true });
    const isCutRev = await revCutBtn.evaluate((el) => el.className.includes('bg-rose-500/20'));
    if (!isCutRev) {
      await revCutBtn.click();
    }
    await setCheckboxByLabelText(page, '自動延伸曲面確保完全貫穿實體', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();

    // 3.3d 布林差集 (Cut)：基底 = 變化圓角2 (VF2)，工具 = 曲面切除1
    await openFeatureFromTabUI(page, '特徵 (Features)', '布林組合');
    await leftDock.getByRole('button', { name: '差集 (Cut)', exact: true }).click();
    const vf2BaseVal = await leftDock
      .getByLabel('基底主體')
      .evaluate((el) => {
        const s = el as HTMLSelectElement;
        const opts = Array.from(s.options).filter((o) => o.text.includes('(FILLET)'));
        return opts[opts.length - 1]?.value ?? '';
      });
    expect(vf2BaseVal).not.toBe('');
    await leftDock.getByLabel('基底主體').selectOption(vf2BaseVal);
    // 確保僅勾選「曲面切除」作為差集工具體，取消預設自動勾選的未合併工具體（例如 伸長填料4）
    const boolToolLabels = leftDock.locator('div.max-h-44 label');
    const boolToolCount = await boolToolLabels.count();
    for (let ti = 0; ti < boolToolCount; ti++) {
      const lbl = boolToolLabels.nth(ti);
      const txt = (await lbl.textContent()) ?? '';
      const cb = lbl.locator('input[type="checkbox"]');
      const want = txt.includes('曲面切除');
      if ((await cb.isChecked()) !== want) {
        await cb.click();
      }
    }
    await expect(leftDock.getByText('工具本體 (1)')).toBeVisible({ timeout: 3000 });
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('3.3d-deboss');

    // 3.4 側面 Ø5 / Ø8 階梯孔：草圖9（前基準面）-> 旋轉切除 (Groove)
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -4, 7, 32, 17, 420);
    await setConstructionModeUI(page, true);
    await drawLineSegmentsUI(page, [
      { x: 0, y: 10 },
      { x: 26, y: 10 },
    ]);
    await setConstructionModeUI(page, false);
    await drawLineSegmentsUI(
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
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '特徵 (Features)', '旋轉切除');
    await selectSketchInCurrentPM(page, '草圖9');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logS2Step('3.4-groove');

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門（Gate 1 & Gate 2）
    // =========================================================================
    await setStandardViewUI(page, '等角視圖');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '301-1-stage3-modeled.png', 'test-results/301-1');

    const finalHealth = await getSolidHealthSnapshot(page);
    const volErr = Math.abs(finalHealth.volume - truth3.volume) / truth3.volume;
    const modelSpans = sortedSpansOf(finalHealth.boundingBox);
    const truth3Spans = truth3.report.bbox.sortedSpans;

    console.log(
      `[Stage 3 Final] vol=${finalHealth.volume.toFixed(2)} (truth=${truth3.volume.toFixed(2)}, err=${(volErr * 100).toFixed(3)}%), modelSpans=${JSON.stringify(modelSpans)}, truthSpans=${JSON.stringify(truth3Spans)}`
    );

    // Gate 1：匯出 STEP 并比對幾何體積、包圍盒與 50 面拓撲
    const exported = await exportStepViaUI(page, 'exam-301-1-faucet-handle-ui');
    const stepReport = inspectStepFileContent(exported.content);

    console.log('[Gate 1 STEP Report]', JSON.stringify(stepReport), 'WITH_KNOTS=', (exported.content.match(/B_SPLINE_SURFACE_WITH_KNOTS/g) || []).length);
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
      await createNewDocumentUI(page);
      await waitForCadAndSolverIdle(page);
      const clearedHealth = await getSolidHealthSnapshot(page);
      expect(clearedHealth.payloadCount).toBe(0);

      await page.locator('header').getByRole('button', { name: '開啟', exact: true }).click();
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
      await saveStepScreenshot(page, '301-1-stage3-roundtrip.png', 'test-results/301-1');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
