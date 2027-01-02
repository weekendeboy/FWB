/**
 * FreeWebCAD 全 UI 擬真建構 E2E 驗收：304-1 果菜機本體 (15200-1060304 1/3)
 * File: FreeWebCad/e2e/exam-304-1-part.spec.ts
 *
 * 嚴格遵守 Playbook §5 & §6 與 GEMINI.md 最高憲法：
 * - 100% 透過真實 Playwright UI 事件操作完成三階段建模（17 張全約束草圖 + 22 個 3D 特徵）：
 *   Stage 1 (304-1-1.stp): 旋轉杯體 + 倒水口 + 頂部斜切 + 45° 基準面雙段掃掠導流凹槽 × 4
 *   Stage 2 (304-1-2.stp): 路線 A1 精確 5mm 內腔多實體除料 + R155/R12 底座外殼內腔聯集 + 把手腹板/翼緣/Ø36凸耳
 *   Stage 3 (304-1-3.stp): 12 卡榫 + 4×(5×30°) 雙距離倒角 + 底部雙缺口軸套環 + Ø10 貫穿孔 + R3/R15/R5 三組圓角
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

const DEG = Math.PI / 180;
const SQRT2 = Math.SQRT2;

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

async function getLatestFeatureIdByType(page: Page, featType: string): Promise<string> {
  const id = await page.evaluate((t) => {
    const feats = window.__test_bridge__?.useCadStore.getState().document?.bodies[0]?.features ?? [];
    for (let i = feats.length - 1; i >= 0; i--) {
      if (feats[i].type === t) return feats[i].id;
    }
    return '';
  }, featType);
  expect(id, `找不到最新的 ${featType} 特徵`).not.toBe('');
  return id;
}

async function selectScopeSolidByKeyUI(page: Page, solidKey: string): Promise<void> {
  const leftDock = page.locator('aside').first();
  await leftDock.getByTestId('feature-scope-mode-SELECTED_BODIES').click();
  const opt = leftDock.getByTestId(`scope-option-${solidKey}`);
  await expect(opt).toBeVisible({ timeout: 5000 });
  const cb = opt.locator('input[type="checkbox"]');
  if (!(await cb.isChecked())) {
    await cb.check();
    await page.waitForTimeout(60);
  }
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
  viaOnArc: Point2D,
  options: { snapStart?: boolean; snapEnd?: boolean; autoStart?: boolean; autoEnd?: boolean } = {}
): Promise<void> {
  const { snapStart = true, snapEnd = false, autoStart = true, autoEnd = true } = options;
  const keepAuto = autoStart || autoEnd;
  await selectSketchRibbonToolUI(page, '三點定弧', '選擇圓弧類型');
  await setSketchSnapAndAutoUI(page, snapStart, keepAuto);
  await click2D(page, start);
  await setSketchSnapAndAutoUI(page, snapEnd, keepAuto);
  await click2D(page, end);
  await setSketchSnapAndAutoUI(page, false, keepAuto);
  await moveSketch2D(page, viaOnArc.x, viaOnArc.y);
  await click2D(page, viaOnArc);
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
  const { snapCenter = false, snapStart = false, snapEnd = false } = options;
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
  await page.waitForTimeout(40);
}

async function clearSketchSelectionUI(page: Page): Promise<void> {
  const clearSelBtn = page.locator('aside').first().getByRole('button', { name: '取消選取', exact: true });
  if (await clearSelBtn.isVisible().catch(() => false)) {
    await clearSelBtn.click();
    await page.waitForTimeout(40);
  }
}

async function addRelUI(
  page: Page,
  clickTargets2D: Point2D[],
  relationLabel: '水平' | '垂直' | '重合' | '平行' | '共線' | '正交' | '相切' | '同心' | '等長' | '等半徑' | '點在曲線上' | '中點' | '對稱' | '固定'
): Promise<void> {
  await clearSketchSelectionUI(page);
  await addSketchRelationViaUI(page, clickTargets2D, relationLabel);
  await clearSketchSelectionUI(page);
}

async function ensureHorizontalVerticalLinesUI(
  page: Page,
  framePad = 8,
  restoreBox?: [number, number, number, number, number?]
): Promise<void> {
  const missing = await page.evaluate(() => {
    const st = window.__test_bridge__?.useSketchStore.getState();
    const ents = Object.values(st?.entities ?? {}).filter((e) => e.type === 'LINE') as {
      id: string;
      start: Point2D;
      end: Point2D;
    }[];
    const cs = Object.values(st?.constraints ?? {});
    const out: { rel: '水平' | '垂直'; mid: Point2D }[] = [];
    for (const l of ents) {
      const dx = Math.abs(l.end.x - l.start.x);
      const dy = Math.abs(l.end.y - l.start.y);
      const mx = 0.5 * (l.start.x + l.end.x);
      const my = 0.5 * (l.start.y + l.end.y);
      if (dx < 0.15 && dy > 0.3) {
        const hasV = cs.some((c) => c.type === 'VERTICAL' && c.targets.some((t) => t.entityId === l.id));
        if (!hasV) out.push({ rel: '垂直', mid: { x: mx, y: my } });
      } else if (dy < 0.15 && dx > 0.3) {
        const hasH = cs.some((c) => c.type === 'HORIZONTAL' && c.targets.some((t) => t.entityId === l.id));
        if (!hasH) out.push({ rel: '水平', mid: { x: mx, y: my } });
      }
    }
    return out;
  });
  for (const item of missing) {
    await frameSketchBoxUI(
      page,
      item.mid.x - framePad,
      item.mid.y - framePad,
      item.mid.x + framePad,
      item.mid.y + framePad,
      360
    );
    await addRelUI(page, [item.mid], item.rel);
  }
  await clearSketchSelectionUI(page);
  if (missing.length > 0 && restoreBox) {
    await frameSketchBoxUI(page, restoreBox[0], restoreBox[1], restoreBox[2], restoreBox[3], restoreBox[4] ?? 420);
  }
}

async function assertSketchFullyConstrainedUI(page: Page, label: string): Promise<void> {
  await page
    .waitForFunction(
      () => window.__test_bridge__?.useSketchStore.getState().solverStatus === 'FULLY_CONSTRAINED',
      undefined,
      { timeout: 5000 }
    )
    .catch(() => {});
  const diag = await page.evaluate(() => {
    const st = window.__test_bridge__?.useSketchStore.getState();
    const ents = Object.values(st?.entities ?? {});
    const cons = Object.values(st?.constraints ?? {});
    const dofMap = st?.entityDofMap ?? {};
    return {
      status: st?.solverStatus,
      dof: st?.dof,
      ents: ents.length,
      cons: cons.length,
      under: ents
        .filter((e) => (dofMap[e.id] ?? 1) > 0)
        .map((e) => ({ id: e.id, type: e.type, dof: dofMap[e.id] })),
      consTypes: cons.map((c) => `${c.type}:${c.value ?? ''}`),
    };
  });
  if (diag.status !== 'FULLY_CONSTRAINED') {
    console.info(`[${label}]`, JSON.stringify(diag));
  } else {
    console.info(`[${label}]`, JSON.stringify({ status: diag.status, dof: diag.dof, ents: diag.ents, cons: diag.cons }));
  }
  expect(diag.status, `${label} 未達完全約束: ${JSON.stringify(diag)}`).toBe('FULLY_CONSTRAINED');
  expect(diag.dof, `${label} DOF 非 0`).toBe(0);
}

async function createDatumPlaneOffsetUI(
  page: Page,
  refPlaneId: 'plane-front' | 'plane-top' | 'plane-right',
  offsetMm: number,
  isReversed: boolean
): Promise<void> {
  const leftDock = page.locator('aside').first();
  await openFeatureFromTabUI(page, '基準面');
  await leftDock.getByTestId('datum-mode-offset').click();
  await leftDock.getByLabel('第一參考平面').selectOption(refPlaneId);
  await leftDock.getByTestId('datum-offset-input').fill(String(offsetMm));
  if (isReversed) {
    await leftDock.locator('button[title="反轉偏移方向"]').click();
  }
  await leftDock.getByTestId('datum-confirm-btn').click();
  await waitForCadAndSolverIdle(page, 20_000);
}

async function createDatumPlaneAngleUI(
  page: Page,
  refPlaneId: 'plane-front' | 'plane-top' | 'plane-right',
  axisId: 'axis-x' | 'axis-y' | 'axis-z',
  angleDeg: number,
  isReversed: boolean
): Promise<void> {
  const leftDock = page.locator('aside').first();
  await openFeatureFromTabUI(page, '基準面');
  await leftDock.getByTestId('datum-mode-angle').click();
  await leftDock.getByLabel('第一參考平面').selectOption(refPlaneId);
  await leftDock.getByLabel('旋轉軸').selectOption(axisId);
  await leftDock.getByTestId('datum-angle-input').fill(String(angleDeg));
  if (isReversed) {
    await leftDock.locator('button[title="反轉旋轉方向"]').click();
  }
  await leftDock.getByTestId('datum-confirm-btn').click();
  await waitForCadAndSolverIdle(page, 20_000);
}

async function orbitToDirUI(
  page: Page,
  targetDir: Point3D,
  lookAtTarget?: Point3D
): Promise<void> {
  const len = Math.hypot(targetDir.x, targetDir.y, targetDir.z);
  const nx = targetDir.x / len;
  const ny = targetDir.y / len;
  const nz = targetDir.z / len;
  const box = await getCanvasBox(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  for (let iter = 0; iter < 18; iter++) {
    const camState = await page.evaluate(() => {
      const bridge = window.__test_bridge__;
      if (!bridge?.viewportController) throw new Error('viewportController not ready');
      const ctrl = bridge.viewportController;
      const cam = ctrl.activeCamera;
      cam.updateMatrixWorld();
      const pos = cam.position;
      const t = ctrl.target ?? { x: 0, y: 0, z: 0 };
      const dx = pos.x - t.x;
      const dy = pos.y - t.y;
      const dz = pos.z - t.z;
      const d = Math.hypot(dx, dy, dz) || 1;
      const e = cam.matrixWorld.elements;
      return {
        curDir: { x: dx / d, y: dy / d, z: dz / d },
        right: { x: e[0], y: e[1], z: e[2] },
        up: { x: e[4], y: e[5], z: e[6] },
      };
    });

    const dot = camState.curDir.x * nx + camState.curDir.y * ny + camState.curDir.z * nz;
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

  if (lookAtTarget) {
    for (let p = 0; p < 5; p++) {
      const scr = await screen3D(page, lookAtTarget);
      const dx = box.width / 2 - scr.canvasRelX;
      const dy = box.height / 2 - scr.canvasRelY;
      if (Math.hypot(dx, dy) < 8) break;
      const stepX = Math.max(-box.width * 0.35, Math.min(box.width * 0.35, dx));
      const stepY = Math.max(-box.height * 0.35, Math.min(box.height * 0.35, dy));
      await page.mouse.move(cx, cy);
      await page.keyboard.down('Control');
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(cx + stepX, cy + stepY, { steps: 8 });
      await page.mouse.up({ button: 'middle' });
      await page.keyboard.up('Control');
      await waitForCameraStable(page, 60);
    }
  }
}

async function zoomNearTargetUI(page: Page, target: Point3D, targetDistMm = 135): Promise<void> {
  const box = await getCanvasBox(page);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  for (let i = 0; i < 12; i++) {
    const dist = await page.evaluate((pt) => {
      const cam = window.__test_bridge__?.viewportController?.activeCamera;
      if (!cam) return Infinity;
      const p = cam.position;
      return Math.hypot(p.x - pt.x, p.y - pt.y, p.z - pt.z);
    }, target);
    if (dist <= targetDistMm) break;
    await page.mouse.wheel(0, 220);
    await page.waitForTimeout(45);
  }
  await waitForCameraStable(page, 80);
}

interface EdgePickCandidate {
  localIndex: number;
  pts: Point3D[];
}

interface FacePickCandidate {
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
        const samples = Array.from({ length: 12 }, (_, idx) => 0.2 + (0.6 * idx) / 11).map(interp);
        samples.sort(
          (a, b) =>
            b.x * pDir.x + b.y * pDir.y + b.z * pDir.z - (a.x * pDir.x + a.y * pDir.y + a.z * pDir.z)
        );
        out.push({ localIndex: eIdx, pts: samples });
      }
      return out;
    },
    { fnSrc: filterFnBody, pDir: preferDir }
  );
}

async function findSolidFacesInMesh(page: Page, filterFnBody: string): Promise<FacePickCandidate[]> {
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
    const solid =
      payloads.find((p: TransferableMeshPayload) => p.featureId === tipId) ??
      payloads[payloads.length - 1];
    if (!solid?.faceIdMap || !solid.faceIndices || !solid.facePositions) return [];

    interface FaceAcc {
      triPts: { cx: number; cy: number; cz: number; area: number }[];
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
    for (let t = 0; t < solid.faceIdMap.length; t++) {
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
      const area = 0.5 * Math.hypot(nx, ny, nz);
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
      acc.triPts.push({ cx, cy, cz, area });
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

    const out: FacePickCandidate[] = [];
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
      if (
        !filter({
          localIndex: fIdx,
          area: acc.areaSum,
          centroid,
          avgNormal,
          min: { x: acc.minX, y: acc.minY, z: acc.minZ },
          max: { x: acc.maxX, y: acc.maxY, z: acc.maxZ },
        })
      ) {
        continue;
      }
      const pts = [centroid, ...acc.triPts.sort((a, b) => b.area - a.area).slice(0, 8).map((p) => ({ x: p.cx, y: p.cy, z: p.cz }))];
      out.push({ localIndex: fIdx, pts });
    }
    return out;
  }, filterFnBody);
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
      if (after.length < before) {
        await click3D(page, pt);
        await page.waitForTimeout(80);
        continue;
      }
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

async function pickChamferRefFaceUI(page: Page, candidate: FacePickCandidate): Promise<void> {
  const box = await getCanvasBox(page);
  const leftDock = page.locator('aside').first();
  const pickBtn = leftDock.getByRole('button', { name: /點擊切換視埠點選參照面/ });
  await expect(pickBtn).toBeVisible({ timeout: 5000 });
  await pickBtn.click();
  await page.waitForTimeout(80);

  let picked = false;
  for (const pt of candidate.pts) {
    const scr = await screen3D(page, pt);
    if (
      scr.canvasRelX < 8 ||
      scr.canvasRelX > box.width - 8 ||
      scr.canvasRelY < 8 ||
      scr.canvasRelY > box.height - 8
    ) {
      continue;
    }
    await click3D(page, pt);
    await page.waitForTimeout(100);
    const hasRef = await leftDock
      .getByText(`表面 <${candidate.localIndex}>`, { exact: false })
      .isVisible()
      .catch(() => false);
    if (hasRef) {
      picked = true;
      break;
    }
    const stillPicking = await leftDock.getByText('選面中').isVisible().catch(() => false);
    if (!stillPicking) {
      const clearBtn = leftDock.getByRole('button', { name: '清除', exact: true });
      if (await clearBtn.isVisible().catch(() => false)) {
        await clearBtn.click();
      }
      await pickBtn.click();
      await page.waitForTimeout(60);
    }
  }
  expect(picked, `無法選取倒角參照面 FACE <${candidate.localIndex}>`).toBe(true);
}

async function logMilestone(page: Page, label: string, expectedFaces?: number): Promise<void> {
  const info = await page.evaluate(() => {
    const st = window.__test_bridge__?.useCadStore.getState();
    const payloads = (st?.meshPayloads ?? []).filter(
      (x) => x.bodyKind !== 'SURFACE' && x.bodyKind !== 'CURVE' && x.facePositions.length > 0
    );
    const fSet = new Set<string>();
    for (const p of payloads) {
      if (p.faceIdMap) {
        for (let i = 0; i < p.faceIdMap.length; i++) {
          fSet.add(`${p.featureId}:${p.faceIdMap[i]}`);
        }
      }
    }
    return {
      faces: fSet.size,
      solidCount: payloads.length,
      errKeys: Object.keys(st?.featureErrors ?? {}),
    };
  });
  const snap = await getSolidHealthSnapshot(page);
  console.info(
    `[304-1 Milestone ${label}] solids=${info.solidCount} faces=${info.faces} vol=${(snap.brepVolume ?? snap.volume).toFixed(3)} errs=${info.errKeys.length}`
  );
  expect(info.errKeys, `${label} 出現 featureErrors`).toEqual([]);
  if (expectedFaces !== undefined) {
    expect(info.faces, `${label} 面數應為 ${expectedFaces}，實測 ${info.faces}`).toBe(expectedFaces);
  }
}

// ---------------------------------------------------------------------------
// 304-1 共用草圖繪製子程序（Stage 1 & Stage 2 復用）
// ---------------------------------------------------------------------------

async function drawFlutePathSketchUI(
  page: Page,
  rStart: number,
  yKnee: number,
  yTop: number,
  label: string
): Promise<void> {
  const r1 = rStart + yKnee * Math.tan(5 * DEG);
  const r2 = r1 + (yTop - yKnee) / Math.tan(60 * DEG);

  await frameSketchBoxUI(page, -5, -10, 120, yTop + 15, 420);
  await setConstructionModeUI(page, true);
  await drawMixedPolylineUI(page, [
    { pt: { x: 0, y: 0 }, snap: true, auto: true },
    { pt: { x: 100, y: 0 }, snap: false, auto: true },
  ]);
  await setConstructionModeUI(page, false);
  await ensureHorizontalVerticalLinesUI(page, 12, [-5, -10, 120, yTop + 15, 420]);
  await placeSmartDimensionUI(page, [{ x: 50, y: 0 }], { x: 50, y: -10 }, '100');

  await drawMixedPolylineUI(page, [
    { pt: { x: rStart, y: 0 }, snap: false, auto: true },
    { pt: { x: r1, y: yKnee }, snap: false, auto: true },
    { pt: { x: r2, y: yTop }, snap: false, auto: true },
  ]);

  await addRelUI(page, [{ x: 0, y: 0 }, { x: rStart, y: 0 }], '水平');
  await placeSmartDimensionUI(
    page,
    [{ x: 0, y: 0 }, { x: rStart, y: 0 }],
    { x: rStart * 0.5, y: -12 },
    rStart.toFixed(6)
  );
  await placeSmartDimensionUI(
    page,
    [{ x: 0, y: 0 }, { x: r1, y: yKnee }],
    { x: -12, y: yKnee * 0.5 },
    yKnee.toFixed(6)
  );
  await placeSmartDimensionUI(
    page,
    [{ x: 0, y: 0 }, { x: r2, y: yTop }],
    { x: -24, y: yTop * 0.5 },
    String(yTop)
  );
  await placeSmartDimensionUI(
    page,
    [
      { x: 80, y: 0 },
      { x: 0.5 * (rStart + r1), y: 0.5 * yKnee },
    ],
    { x: rStart + 22, y: 25 },
    '85'
  );
  await placeSmartDimensionUI(
    page,
    [
      { x: 80, y: 0 },
      { x: 0.5 * (r1 + r2), y: 0.5 * (yKnee + yTop) },
    ],
    { x: r1 + 25, y: yKnee + 15 },
    '60'
  );

  await assertSketchFullyConstrainedUI(page, label);
}

async function drawFluteProfileSketchUI(
  page: Page,
  rStart: number,
  sideLen: number,
  label: string
): Promise<void> {
  const u0 = rStart / SQRT2;
  const v0 = -rStart / SQRT2;

  await frameSketchBoxUI(page, -10, v0 - sideLen - 12, u0 + sideLen + 15, 15, 420);
  await setConstructionModeUI(page, true);
  await drawMixedPolylineUI(page, [
    { pt: { x: 0, y: 0 }, snap: true, auto: true },
    { pt: { x: 50, y: 0 }, snap: false, auto: true },
  ]);
  await drawMixedPolylineUI(page, [
    { pt: { x: 0, y: 0 }, snap: true, auto: true },
    { pt: { x: u0, y: v0 }, snap: false, auto: true },
  ]);
  await setConstructionModeUI(page, false);
  await ensureHorizontalVerticalLinesUI(page, 12, [
    -10,
    v0 - sideLen - 12,
    u0 + sideLen + 15,
    15,
    420,
  ]);

  await placeSmartDimensionUI(page, [{ x: 25, y: 0 }], { x: 25, y: 8 }, '50');
  await placeSmartDimensionUI(
    page,
    [
      { x: 0.5 * u0, y: 0.5 * v0 },
      { x: 25, y: 0 },
    ],
    { x: 28, y: -12 },
    '45'
  );
  await placeSmartDimensionUI(
    page,
    [{ x: 0.5 * u0, y: 0.5 * v0 }],
    { x: 0.5 * u0 - 10, y: 0.5 * v0 - 10 },
    rStart.toFixed(6)
  );

  const liveCorner = await page.evaluate((r) => {
    const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
    const lines = ents.filter((e) => e.isConstruction && e.type === 'LINE') as {
      start: Point2D;
      end: Point2D;
    }[];
    const diag = lines.find((l) => Math.hypot(l.end.x, l.end.y) > r * 0.8 && l.end.y < -5);
    return diag ? diag.end : { x: r / Math.SQRT2, y: -r / Math.SQRT2 };
  }, rStart);

  await drawMixedPolylineUI(page, [
    { pt: liveCorner, snap: true, auto: true },
    { pt: { x: liveCorner.x + sideLen, y: liveCorner.y }, snap: false, auto: true },
    { pt: { x: liveCorner.x + sideLen, y: liveCorner.y - sideLen }, snap: false, auto: true },
    { pt: { x: liveCorner.x, y: liveCorner.y - sideLen }, snap: false, auto: true },
    { pt: liveCorner, snap: true, auto: true },
  ]);
  await ensureHorizontalVerticalLinesUI(page, 12, [
    liveCorner.x - 10,
    liveCorner.y - sideLen - 15,
    liveCorner.x + sideLen + 15,
    liveCorner.y + 15,
    420,
  ]);
  await placeSmartDimensionUI(
    page,
    [{ x: liveCorner.x + sideLen * 0.5, y: liveCorner.y }],
    { x: liveCorner.x + sideLen * 0.5, y: liveCorner.y + 8 },
    String(sideLen)
  );
  await placeSmartDimensionUI(
    page,
    [{ x: liveCorner.x + sideLen, y: liveCorner.y - sideLen * 0.5 }],
    { x: liveCorner.x + sideLen + 10, y: liveCorner.y - sideLen * 0.5 },
    String(sideLen)
  );

  await assertSketchFullyConstrainedUI(page, label);
}

async function drawBaseLoopSketchUI(
  page: Page,
  rSide: number,
  rCorner: number,
  label: string
): Promise<void> {
  const cArc = (Math.sqrt(155 * 155 - 46.5 * 46.5) - 46.5) / SQRT2;
  const dFil = Math.sqrt(143 * 143 - cArc * cArc) - cArc;

  const ptOn = (cCorner: Point2D, cSide: Point2D): Point2D => {
    const dx = cCorner.x - cSide.x;
    const dy = cCorner.y - cSide.y;
    const d = Math.hypot(dx, dy);
    return { x: cCorner.x + (dx / d) * rCorner, y: cCorner.y + (dy / d) * rCorner };
  };

  const cNE: Point2D = { x: -cArc, y: -cArc };
  const cNW: Point2D = { x: cArc, y: -cArc };
  const cSW: Point2D = { x: cArc, y: cArc };
  const cSE: Point2D = { x: -cArc, y: cArc };
  const fE: Point2D = { x: dFil, y: 0 };
  const fN: Point2D = { x: 0, y: dFil };
  const fW: Point2D = { x: -dFil, y: 0 };
  const fS: Point2D = { x: 0, y: -dFil };

  const pE0 = ptOn(fE, cSE);
  const pE1 = ptOn(fE, cNE);
  const pN0 = ptOn(fN, cNE);
  const pN1 = ptOn(fN, cNW);
  const pW0 = ptOn(fW, cNW);
  const pW1 = ptOn(fW, cSW);
  const pS0 = ptOn(fS, cSW);
  const pS1 = ptOn(fS, cSE);

  const sideMid = (center: Point2D, a: Point2D, b: Point2D): Point2D => {
    const mx = 0.5 * (a.x + b.x) - center.x;
    const my = 0.5 * (a.y + b.y) - center.y;
    const d = Math.hypot(mx, my);
    return { x: center.x + (mx / d) * rSide, y: center.y + (my / d) * rSide };
  };

  const arcSpecs = [
    { s: pE0, e: pE1, mid: { x: dFil + rCorner, y: 0 }, snapE: false },
    { s: pE1, e: pN0, mid: sideMid(cNE, pE1, pN0), snapE: false },
    { s: pN0, e: pN1, mid: { x: 0, y: dFil + rCorner }, snapE: false },
    { s: pN1, e: pW0, mid: sideMid(cNW, pN1, pW0), snapE: false },
    { s: pW0, e: pW1, mid: { x: -dFil - rCorner, y: 0 }, snapE: false },
    { s: pW1, e: pS0, mid: sideMid(cSW, pW1, pS0), snapE: false },
    { s: pS0, e: pS1, mid: { x: 0, y: -dFil - rCorner }, snapE: false },
    { s: pS1, e: pE0, mid: sideMid(cSE, pS1, pE0), snapE: true },
  ];

  await frameSketchBoxUI(page, -95, -95, 95, 95, 450);
  for (let i = 0; i < 8; i++) {
    const sp = arcSpecs[i];
    await drawThreePointArcUI(page, sp.s, sp.e, sp.mid, {
      snapStart: i > 0,
      snapEnd: sp.snapE,
      autoStart: true,
      autoEnd: true,
    });
  }

  const getLiveArcMidByIdx = async (idx: number, tFrac = 0.5): Promise<Point2D> =>
    page.evaluate(
      ({ i, frac }) => {
        const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
        const arcs = ents.filter((e) => !e.isConstruction && e.type === 'ARC') as {
          center: Point2D;
          radius: number;
          startAngle: number;
          endAngle: number;
        }[];
        const a = arcs[i];
        if (!a) return { x: 0, y: 0 };
        let sweep = a.endAngle - a.startAngle;
        while (sweep <= 0) sweep += Math.PI * 2;
        const mAng = a.startAngle + sweep * frac;
        return { x: a.center.x + a.radius * Math.cos(mAng), y: a.center.y + a.radius * Math.sin(mAng) };
      },
      { i: idx, frac: tFrac }
    );

  // 先鎖定四隅圓心 (H/V + dFil)，再立即鎖定基準半徑 R_side 與 R_corner 並等半徑同步其餘 6 弧，最後拉近各角落加入 8 個相切
  const getCornerCenters = () =>
    page.evaluate(() => {
      const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
      const arcs = ents.filter((e) => !e.isConstruction && e.type === 'ARC') as {
        center: Point2D;
        radius: number;
      }[];
      return {
        cE: arcs[0]?.center ?? { x: 65, y: 0 },
        cN: arcs[2]?.center ?? { x: 0, y: 65 },
        cW: arcs[4]?.center ?? { x: -65, y: 0 },
        cS: arcs[6]?.center ?? { x: 0, y: -65 },
      };
    });

  let centers = await getCornerCenters();
  await addRelUI(page, [{ x: 0, y: 0 }, centers.cE], '水平');
  await addRelUI(page, [{ x: 0, y: 0 }, centers.cW], '水平');
  await addRelUI(page, [{ x: 0, y: 0 }, centers.cN], '垂直');
  await addRelUI(page, [{ x: 0, y: 0 }, centers.cS], '垂直');

  centers = await getCornerCenters();
  await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, centers.cE], { x: 32, y: -18 }, dFil.toFixed(6));
  centers = await getCornerCenters();
  await placeSmartDimensionUI(page, [centers.cW, { x: 0, y: 0 }], { x: -32, y: -18 }, dFil.toFixed(6));
  centers = await getCornerCenters();
  await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, centers.cN], { x: 18, y: 32 }, dFil.toFixed(6));
  centers = await getCornerCenters();
  await placeSmartDimensionUI(page, [centers.cS, { x: 0, y: 0 }], { x: 18, y: -32 }, dFil.toFixed(6));

  await placeSmartDimensionUI(page, [await getLiveArcMidByIdx(1)], { x: 64, y: 64 }, String(rSide));

  for (const sIdx of [3, 5, 7]) {
    await addRelUI(page, [await getLiveArcMidByIdx(1, 0.22), await getLiveArcMidByIdx(sIdx)], '等半徑');
  }
  const adjCornerPairs: Array<{ a: number; b: number; box: [number, number, number, number] }> = [
    { a: 0, b: 2, box: [-10, -10, fE.x + rCorner + 12, fN.y + rCorner + 12] },
    { a: 2, b: 4, box: [fW.x - rCorner - 12, -10, 10, fN.y + rCorner + 12] },
    { a: 4, b: 6, box: [fW.x - rCorner - 12, fS.y - rCorner - 12, 10, 10] },
  ];
  for (const cp of adjCornerPairs) {
    await frameSketchBoxUI(page, cp.box[0], cp.box[1], cp.box[2], cp.box[3], 420);
    await addRelUI(page, [await getLiveArcMidByIdx(cp.a), await getLiveArcMidByIdx(cp.b)], '等半徑');
  }

  await frameSketchBoxUI(page, fE.x - 28, fE.y - 28, fE.x + 28, fE.y + 28, 380);
  await placeSmartDimensionUI(page, [await getLiveArcMidByIdx(0)], { x: dFil + rCorner + 12, y: 12 }, String(rCorner));

  // 逐組拉近角落視角後加入 8 個相切約束（確保 R7 小圓弧與鄰邊有充分像素間距，絕不誤選同一條弧）
  const cornerBoxes: Array<{ idxA: number; idxB: number; fracA: number; fracB: number; cx: number; cy: number }> = [
    { idxA: 0, idxB: 1, fracA: 0.5, fracB: 0.25, cx: fE.x, cy: fE.y },
    { idxA: 1, idxB: 2, fracA: 0.75, fracB: 0.5, cx: fN.x, cy: fN.y },
    { idxA: 2, idxB: 3, fracA: 0.5, fracB: 0.25, cx: fN.x, cy: fN.y },
    { idxA: 3, idxB: 4, fracA: 0.75, fracB: 0.5, cx: fW.x, cy: fW.y },
    { idxA: 4, idxB: 5, fracA: 0.5, fracB: 0.25, cx: fW.x, cy: fW.y },
    { idxA: 5, idxB: 6, fracA: 0.75, fracB: 0.5, cx: fS.x, cy: fS.y },
    { idxA: 6, idxB: 7, fracA: 0.5, fracB: 0.25, cx: fS.x, cy: fS.y },
    { idxA: 7, idxB: 0, fracA: 0.75, fracB: 0.5, cx: fE.x, cy: fE.y },
  ];
  for (const cb of cornerBoxes) {
    await frameSketchBoxUI(page, cb.cx - 32, cb.cy - 32, cb.cx + 32, cb.cy + 32, 360);
    const a = await getLiveArcMidByIdx(cb.idxA, cb.fracA);
    const b = await getLiveArcMidByIdx(cb.idxB, cb.fracB);
    await addRelUI(page, [a, b], '相切');
  }

  await assertSketchFullyConstrainedUI(page, label);
}

// ---------------------------------------------------------------------------
// 304-1 階段二全 UI Playwright E2E 主測試
// ---------------------------------------------------------------------------

test.describe('Exam 304-1 果菜機本體 — 階段二全 UI 模擬驗證', () => {
  test.setTimeout(3_000_000);

  test('Stage 1 → Stage 2 (路線 A1) → Stage 3 全 UI 建構與雙重 STEP 驗收', async ({ page }) => {
    test.setTimeout(3_000_000);
    const monitor = attachCadErrorMonitor(page);
    await page.goto('/');
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30_000,
    });
    await waitForCadAndSolverIdle(page, 20_000);

    const leftDock = page.locator('aside').first();

    // =========================================================================
    // STAGE 1: 304-1-1.stp (旋轉杯體 + 倒水口 + 頂部斜切 + 4向掃掠導流槽)
    // =========================================================================

    // Step 1: 草圖1（前基準面）— 杯體旋轉截面
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -15, -10, 90, 210, 440);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
      { pt: { x: 45, y: 0 }, snap: false, auto: true },
    ]);
    await drawMixedPolylineUI(page, [
      { pt: { x: 70, y: 120 }, snap: false, auto: true },
      { pt: { x: 70, y: 165 }, snap: false, auto: true },
      { pt: { x: 74, y: 165 }, snap: false, auto: true },
      { pt: { x: 74, y: 195 }, snap: false, auto: true },
      { pt: { x: 0, y: 195 }, snap: false, auto: true },
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
    ]);
    const cupArcMidAng = 0.5 * Math.atan2(-120, 45 - (70 - 300.5));
    const cupArcMid: Point2D = {
      x: 70 - 300.5 + 300.5 * Math.cos(cupArcMidAng),
      y: 120 + 300.5 * Math.sin(cupArcMidAng),
    };
    await drawThreePointArcUI(page, { x: 45, y: 0 }, { x: 70, y: 120 }, cupArcMid, {
      snapStart: true,
      snapEnd: true,
    });
    await ensureHorizontalVerticalLinesUI(page, 10, [-15, -10, 90, 210, 440]);
    await addRelUI(page, [cupArcMid, { x: 70, y: 142.5 }], '相切');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 45, y: 0 }], { x: 22.5, y: -12 }, '45');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 70, y: 120 }], { x: 35, y: 110 }, '70');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 74, y: 195 }], { x: 37, y: 205 }, '74');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 0, y: 195 }], { x: -12, y: 97.5 }, '195');
    await placeSmartDimensionUI(page, [{ x: 70, y: 120 }, { x: 74, y: 195 }], { x: 85, y: 142.5 }, '75');
    await frameSketchBoxUI(page, 60, 155, 86, 205, 420);
    await placeSmartDimensionUI(page, [{ x: 74, y: 165 }, { x: 74, y: 195 }], { x: 82, y: 180 }, '30');
    await assertSketchFullyConstrainedUI(page, '草圖1-杯體旋轉截面');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '旋轉填料');
    await selectSketchInCurrentPM(page, '草圖1');
    await leftDock.locator('select').nth(1).selectOption('axis-y');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.1-rev-cup-body', 6);

    // Step 2: 草圖2（右基準面）— 倒水口半圓 R30
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await frameSketchBoxUI(page, -45, -10, 45, 215, 420);
    await drawMixedPolylineUI(page, [
      { pt: { x: -30, y: 195 }, snap: false, auto: true },
      { pt: { x: 30, y: 195 }, snap: false, auto: true },
    ]);
    await ensureHorizontalVerticalLinesUI(page, 10, [-45, -10, 45, 215, 420]);
    await drawCenterPointArcUI(
      page,
      { x: 0, y: 195 },
      { x: -30, y: 195 },
      { x: 0, y: 165 },
      { x: 30, y: 195 },
      { snapCenter: false, snapStart: true, snapEnd: true }
    );
    await addRelUI(page, [{ x: 0, y: 195 }, { x: 15, y: 195 }], '點在曲線上');
    await addRelUI(page, [{ x: 0, y: 0 }, { x: 0, y: 195 }], '垂直');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 0, y: 195 }], { x: -15, y: 97.5 }, '195');
    await placeSmartDimensionUI(page, [{ x: 0, y: 165 }], { x: 24, y: 170 }, '30');
    await assertSketchFullyConstrainedUI(page, '草圖2-倒水口半圓R30');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長填料');
    await selectSketchInCurrentPM(page, '草圖2');
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByTestId('pad-depth-input').fill('95');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.2-pad-spout');

    // Step 3: 草圖3（前基準面）— 頂部斜切輪廓
    const slopeY80 = 195 - (20 * 140) / 134;
    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -75, 160, 95, 220, 440);
    await drawMixedPolylineUI(page, [
      { pt: { x: -60, y: 195 }, snap: false, auto: true },
      { pt: { x: 80, y: slopeY80 }, snap: false, auto: true },
      { pt: { x: 80, y: 210 }, snap: false, auto: true },
      { pt: { x: -60, y: 210 }, snap: false, auto: true },
      { pt: { x: -60, y: 195 }, snap: true, auto: true },
    ]);
    await ensureHorizontalVerticalLinesUI(page, 10, [-75, 160, 95, 220, 440]);
    await selectSketchRibbonToolUI(page, '點');
    await setSketchSnapAndAutoUI(page, false, false);
    await click2D(page, { x: 74, y: 175 });
    await setSketchSnapAndAutoUI(page, true, true);
    await page.keyboard.press('Escape');
    await addRelUI(page, [{ x: 74, y: 175 }, { x: 10, y: 185 }], '點在曲線上');
    await frameSketchBoxUI(page, -75, -10, 95, 220, 420);
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 74, y: 175 }], { x: 37, y: 165 }, '74');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 74, y: 175 }], { x: 88, y: 88 }, '175');
    await placeSmartDimensionUI(page, [{ x: -60, y: 195 }, { x: 74, y: 175 }], { x: 7, y: 222 }, '134');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: -60, y: 195 }], { x: -72, y: 97.5 }, '195');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 80, y: 210 }], { x: 40, y: 228 }, '80');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 80, y: 210 }], { x: 96, y: 105 }, '210');
    await assertSketchFullyConstrainedUI(page, '草圖3-頂部斜切輪廓');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖3');
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pocket-depth-input').fill('200');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.3-pocket-top-slope');

    // Step 4: 基準面4 (-45° 繞 Y 軸) + 草圖4路徑 + 草圖5截面 + 掃掠除料 + 4× 環狀陣列
    await createDatumPlaneAngleUI(page, 'plane-front', 'axis-y', 45, true);
    await enterSketchOnDatumPlaneUI(page, '基準面4' as '前基準面');
    await drawFlutePathSketchUI(page, 46, 110, 150, '草圖4-導流槽路徑');
    const sk4Diag = await page.evaluate(() => {
      const st = window.__test_bridge__?.useSketchStore.getState();
      return {
        plane: st?.plane,
        ents: Object.values(st?.entities ?? {}).map((e) =>
          e.type === 'LINE' ? { c: e.isConstruction, s: e.start, e: e.end } : e.type
        ),
      };
    });
    console.info('[草圖4 diag]', JSON.stringify(sk4Diag));
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await drawFluteProfileSketchUI(page, 46, 50, '草圖5-導流槽50x50截面');
    const sk5Diag = await page.evaluate(() => {
      const st = window.__test_bridge__?.useSketchStore.getState();
      return {
        plane: st?.plane,
        ents: Object.values(st?.entities ?? {}).map((e) =>
          e.type === 'LINE' ? { c: e.isConstruction, s: e.start, e: e.end } : e.type
        ),
      };
    });
    console.info('[草圖5 diag]', JSON.stringify(sk5Diag));
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '掃掠除料');
    await leftDock.getByLabel('輪廓截面草圖').selectOption(
      await leftDock.getByLabel('輪廓截面草圖').locator('option', { hasText: '草圖5' }).getAttribute('value') ?? ''
    );
    await leftDock.getByLabel('掃掠路徑草圖').selectOption(
      await leftDock.getByLabel('掃掠路徑草圖').locator('option', { hasText: '草圖4' }).getAttribute('value') ?? ''
    );
    await leftDock.getByLabel('掃掠方向模式').selectOption('FIXED');
    await leftDock.getByLabel('轉角過渡模式').selectOption('RIGHT_CORNER');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1.4a-sweep-flute');
    const sweepFluteId = await getLatestFeatureIdByType(page, 'SWEEP');

    await openFeatureFromTabUI(page, '環狀陣列');
    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    const clear1 = leftDock.getByTestId('pattern-scope-clear');
    if (await clear1.isVisible()) await clear1.click();
    await leftDock.getByTestId(`pattern-source-${sweepFluteId}`).locator('input[type="checkbox"]').check();
    await leftDock.getByRole('button', { name: 'Y 軸', exact: true }).click();
    await leftDock.locator('label', { hasText: '總角度' }).locator('..').locator('input').fill('360');
    await leftDock.locator('label', { hasText: '實例數' }).locator('..').locator('input').fill('4');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S1-end-pattern-flute-4', 26);

    // =========================================================================
    // STAGE 2: 304-1-2.stp (路線 A1 精確內腔除料 + 底座 + 把手)
    // =========================================================================

    // Step 5: 草圖6（前基準面）— 內腔旋轉截面 + 獨立實體旋轉
    const rInArc = 295.5;
    const cxArc = 70 - 300.5;
    const cyArc = 120;
    const xCavBotIn = cxArc + Math.sqrt(rInArc * rInArc - (cyArc - 5) * (cyArc - 5));
    const cavArcMidAng = 0.5 * Math.atan2(5 - cyArc, xCavBotIn - cxArc);
    const cavArcMid: Point2D = {
      x: cxArc + rInArc * Math.cos(cavArcMidAng),
      y: cyArc + rInArc * Math.sin(cavArcMidAng),
    };

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -15, -10, 85, 220, 440);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 5 }, snap: false, auto: true },
      { pt: { x: xCavBotIn, y: 5 }, snap: false, auto: true },
    ]);
    await drawMixedPolylineUI(page, [
      { pt: { x: 65, y: 120 }, snap: false, auto: true },
      { pt: { x: 65, y: 170 }, snap: false, auto: true },
      { pt: { x: 69, y: 170 }, snap: false, auto: true },
      { pt: { x: 69, y: 205 }, snap: false, auto: true },
      { pt: { x: 0, y: 205 }, snap: false, auto: true },
      { pt: { x: 0, y: 5 }, snap: true, auto: true },
    ]);
    await drawThreePointArcUI(page, { x: xCavBotIn, y: 5 }, { x: 65, y: 120 }, cavArcMid, {
      snapStart: true,
      snapEnd: true,
    });
    await ensureHorizontalVerticalLinesUI(page, 10, [-15, -10, 85, 220, 440]);
    await frameSketchBoxUI(page, -35, -10, 35, 20, 420);
    await addRelUI(page, [{ x: 0, y: 0 }, { x: 0, y: 5 }], '垂直');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 0, y: 5 }], { x: -24, y: 2.5 }, '5');
    await frameSketchBoxUI(page, -25, -10, 115, 220, 440);
    await addRelUI(page, [cavArcMid, { x: 65, y: 145 }], '相切');
    const liveCavVerts = await page.evaluate(() => {
      const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
      const lines = ents.filter(
        (e): e is { type: 'LINE'; isConstruction?: boolean; start: Point2D; end: Point2D } =>
          !e.isConstruction && e.type === 'LINE',
      );
      const vLines = lines.filter((l) => Math.abs(l.start.x - l.end.x) < 1 && Math.abs(l.start.y - l.end.y) > 10);
      const v1 = vLines.find((l) => l.start.x > 50 && l.start.x < 67);
      const v2 = vLines.find((l) => l.start.x >= 67);
      const v1Low = v1 ? (v1.start.y < v1.end.y ? v1.start : v1.end) : { x: 65, y: 120 };
      const v1High = v1 ? (v1.start.y >= v1.end.y ? v1.start : v1.end) : { x: 65, y: 170 };
      const v2High = v2 ? (v2.start.y >= v2.end.y ? v2.start : v2.end) : { x: 69, y: 205 };
      return { v1Low, v1High, v2High };
    });
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, liveCavVerts.v1High], { x: 32, y: 112 }, '65');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, liveCavVerts.v1Low], { x: 96, y: 60 }, '120');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, liveCavVerts.v2High], { x: 34, y: 215 }, '69');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, liveCavVerts.v1High], { x: 112, y: 95 }, '170');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, liveCavVerts.v2High], { x: -22, y: 102.5 }, '205');
    const liveCavArcMid = await page.evaluate(() => {
      const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
      const arc = ents.find((e) => !e.isConstruction && e.type === 'ARC') as {
        center: Point2D;
        radius: number;
        startAngle: number;
        endAngle: number;
      } | undefined;
      if (!arc) return { x: 55, y: 60 };
      let sweep = arc.endAngle - arc.startAngle;
      while (sweep <= 0) sweep += Math.PI * 2;
      const m = arc.startAngle + sweep * 0.5;
      return { x: arc.center.x + arc.radius * Math.cos(m), y: arc.center.y + arc.radius * Math.sin(m) };
    });
    await placeSmartDimensionUI(page, [liveCavArcMid], { x: 25, y: 55 }, '295.5');
    await assertSketchFullyConstrainedUI(page, '草圖6-內腔旋轉截面');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '旋轉填料');
    await selectSketchInCurrentPM(page, '草圖6');
    await leftDock.locator('select').nth(1).selectOption('axis-y');
    await setCheckboxByLabelText(page, '合併結果', false);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    const revCavityId = await getLatestFeatureIdByType(page, 'REVOLVE');
    await logMilestone(page, 'S2.1a-rev-cavity-body', 32);

    // Step 6: 草圖7（右基準面）— 倒水口內腔 R25 + SELECTED_BODIES(revCavityId)
    await enterSketchOnDatumPlaneUI(page, '右基準面');
    await frameSketchBoxUI(page, -40, 155, 40, 218, 420);
    await drawCenterPointArcUI(
      page,
      { x: 0, y: 195 },
      { x: -25, y: 195 },
      { x: 0, y: 170 },
      { x: 25, y: 195 },
      { snapCenter: false, snapStart: false, snapEnd: false }
    );
    await drawMixedPolylineUI(page, [
      { pt: { x: 25, y: 195 }, snap: true, auto: true },
      { pt: { x: 25, y: 205 }, snap: false, auto: true },
      { pt: { x: -25, y: 205 }, snap: false, auto: true },
      { pt: { x: -25, y: 195 }, snap: true, auto: true },
    ]);
    await ensureHorizontalVerticalLinesUI(page, 10, [-40, 155, 40, 218, 420]);
    await addRelUI(page, [{ x: 0, y: 195 }, { x: -25, y: 195 }], '水平');
    await addRelUI(page, [{ x: 0, y: 195 }, { x: 25, y: 195 }], '水平');
    await frameSketchBoxUI(page, -40, -10, 40, 220, 420);
    await addRelUI(page, [{ x: 0, y: 0 }, { x: 0, y: 195 }], '垂直');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 0, y: 195 }], { x: -12, y: 97.5 }, '195');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 25, y: 205 }], { x: 35, y: 102.5 }, '205');
    await placeSmartDimensionUI(page, [{ x: 0, y: 170 }], { x: 18, y: 174 }, '25');
    await assertSketchFullyConstrainedUI(page, '草圖7-倒水口內腔R25');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長填料');
    await selectSketchInCurrentPM(page, '草圖7');
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByTestId('pad-depth-input').fill('105');
    await setCheckboxByLabelText(page, '合併結果', true);
    await selectScopeSolidByKeyUI(page, revCavityId);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.1b-pad-cavity-spout', 36);

    // Step 7: 草圖8 & 9 (內腔 5mm 偏置導流肋) -> 掃掠除料 -> 4× 環狀陣列 (SELECTED_BODIES: revCavityId)
    const tan5 = Math.tan(5 * DEG);
    const tan30 = Math.tan(30 * DEG);
    const dr1 = 5 * Math.sqrt(2 + tan5 * tan5);
    const dr2 = 5 * Math.sqrt(2 + tan30 * tan30);
    const yKneeIn = 110 + (dr2 - dr1) / (tan30 - tan5);
    const rIn0 = 46 - dr1;

    await enterSketchOnDatumPlaneUI(page, '基準面4' as '前基準面');
    await drawFlutePathSketchUI(page, rIn0, yKneeIn, 160, '草圖8-內腔導流肋路徑');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await drawFluteProfileSketchUI(page, rIn0, 60, '草圖9-內腔導流肋截面');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '掃掠除料');
    await leftDock.getByLabel('輪廓截面草圖').selectOption(
      await leftDock.getByLabel('輪廓截面草圖').locator('option', { hasText: '草圖9' }).getAttribute('value') ?? ''
    );
    await leftDock.getByLabel('掃掠路徑草圖').selectOption(
      await leftDock.getByLabel('掃掠路徑草圖').locator('option', { hasText: '草圖8' }).getAttribute('value') ?? ''
    );
    await leftDock.getByLabel('掃掠方向模式').selectOption('FIXED');
    await leftDock.getByLabel('轉角過渡模式').selectOption('RIGHT_CORNER');
    await selectScopeSolidByKeyUI(page, revCavityId);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    const sweepCavFluteId = await getLatestFeatureIdByType(page, 'SWEEP');

    await openFeatureFromTabUI(page, '環狀陣列');
    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    const clear2 = leftDock.getByTestId('pattern-scope-clear');
    if (await clear2.isVisible()) await clear2.click();
    await leftDock.getByTestId(`pattern-source-${sweepCavFluteId}`).locator('input[type="checkbox"]').check();
    await selectScopeSolidByKeyUI(page, revCavityId);
    await leftDock.getByRole('button', { name: 'Y 軸', exact: true }).click();
    await leftDock.locator('label', { hasText: '總角度' }).locator('..').locator('input').fill('360');
    await leftDock.locator('label', { hasText: '實例數' }).locator('..').locator('input').fill('4');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.1c-pattern-cavity-flute-4', 55);

    // Step 8: 布林差集掏空 Stage 1 實體
    const stage1CupSolidSourceId = await page.evaluate((cavId) => {
      const cat = window.__test_bridge__?.useCadStore.getState().solidCatalog['body-main'] ?? [];
      const cup = cat.find((e) => e.solidKey !== cavId);
      return cup?.sourceFeatureId ?? '';
    }, revCavityId);
    const cavSolidSourceId = await page.evaluate((cavId) => {
      const cat = window.__test_bridge__?.useCadStore.getState().solidCatalog['body-main'] ?? [];
      const cav = cat.find((e) => e.solidKey === cavId);
      return cav?.sourceFeatureId ?? '';
    }, revCavityId);
    expect(stage1CupSolidSourceId).not.toBe('');
    expect(cavSolidSourceId).not.toBe('');

    await openFeatureFromTabUI(page, '布林組合');
    await leftDock.getByRole('button', { name: '差集 (Cut)', exact: true }).click();
    await leftDock.getByLabel('基底主體').selectOption(stage1CupSolidSourceId);
    const clrBool1 = leftDock.getByTestId('boolean-clear-tools');
    if (await clrBool1.isVisible()) await clrBool1.click();
    await leftDock.getByTestId(`boolean-tool-option-${cavSolidSourceId}`).locator('input[type="checkbox"]').check();
    await setCheckboxByLabelText(page, '自動消除共面與共線內部接縫', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.1-bool-cut-cavity', 53);

    // Step 9-11: 基準面5 (Y=-20) -> 底座外廓 R155/R12 -> 底座內腔 R150/R7 -> 布林聯集
    await createDatumPlaneOffsetUI(page, 'plane-top', 20, true);
    await enterSketchOnDatumPlaneUI(page, '基準面5' as '前基準面');
    await drawBaseLoopSketchUI(page, 155, 12, '草圖10-底座外廓R155_R12');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長填料');
    await selectSketchInCurrentPM(page, '草圖10');
    await leftDock.getByTestId('pad-depth-input').fill('30');
    await setCheckboxByLabelText(page, '合併結果', false);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    const padBaseOuterId = await getLatestFeatureIdByType(page, 'PAD');
    await logMilestone(page, 'S2.2-pad-base-outer', 63);

    await enterSketchOnDatumPlaneUI(page, '基準面5' as '前基準面');
    await drawBaseLoopSketchUI(page, 150, 7, '草圖11-底座內腔R150_R7');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖11');
    await leftDock.getByTestId('pocket-depth-input').fill('25');
    await selectScopeSolidByKeyUI(page, padBaseOuterId);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.4-pocket-base-inner', 72);

    const boolCutCavityId = await getLatestFeatureIdByType(page, 'BOOLEAN');
    const pocketBaseId = await getLatestFeatureIdByType(page, 'POCKET');
    await openFeatureFromTabUI(page, '布林組合');
    await leftDock.getByRole('button', { name: '聯集 (Fuse)', exact: true }).click();
    await leftDock.getByLabel('基底主體').selectOption(boolCutCavityId);
    const clrBool2 = leftDock.getByTestId('boolean-clear-tools');
    if (await clrBool2.isVisible()) await clrBool2.click();
    await leftDock.getByTestId(`boolean-tool-option-${pocketBaseId}`).locator('input[type="checkbox"]').check();
    await setCheckboxByLabelText(page, '自動消除共面與共線內部接縫', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.5-bool-fuse-base', 85);

    // Step 12: 草圖12（前基準面）— 把手中心腹板 (MID_PLANE 3mm)
    const cx70 = 90 + Math.sqrt(4375);
    const thetaTan = Math.atan2(80 - 125, cx70 - 90);
    const ptTanOut: Point2D = {
      x: 90 + 8.5 * Math.cos(thetaTan),
      y: 125 + 8.5 * Math.sin(thetaTan),
    };
    const xBotOut = cx70 - Math.sqrt(71.5 * 71.5 - (80 - 43.5) * (80 - 43.5));
    const ang71Top = Math.atan2(ptTanOut.y - 80, ptTanOut.x - cx70);
    const ang71Bot = Math.atan2(43.5 - 80, xBotOut - cx70) + 2 * Math.PI;
    const mid71Out: Point2D = {
      x: cx70 + 71.5 * Math.cos(0.5 * (ang71Top + ang71Bot)),
      y: 80 + 71.5 * Math.sin(0.5 * (ang71Top + ang71Bot)),
    };
    const mid165: Point2D = { x: 95 + 16.5 * Math.SQRT1_2, y: 130 + 16.5 * Math.SQRT1_2 };
    const mid85: Point2D = {
      x: 90 + 8.5 * Math.cos(0.5 * (thetaTan + Math.PI * 0.5)),
      y: 125 + 8.5 * Math.sin(0.5 * (thetaTan + Math.PI * 0.5)),
    };

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    await frameSketchBoxUI(page, -35, -20, 168, 172, 440);
    await drawMixedPolylineUI(page, [
      { pt: { x: 67, y: 146.5 }, snap: false, auto: true },
      { pt: { x: 95, y: 146.5 }, snap: false, auto: true },
    ]);
    await drawThreePointArcUI(page, { x: 95, y: 146.5 }, { x: 111.5, y: 130 }, mid165, {
      snapStart: true,
      snapEnd: false,
    });
    await drawMixedPolylineUI(page, [
      { pt: { x: 111.5, y: 130 }, snap: true, auto: true },
      { pt: { x: 111.5, y: 43.5 }, snap: false, auto: true },
      { pt: { x: xBotOut, y: 43.5 }, snap: false, auto: true },
    ]);
    await drawThreePointArcUI(page, { x: xBotOut, y: 43.5 }, ptTanOut, mid71Out, {
      snapStart: true,
      snapEnd: false,
    });
    await drawThreePointArcUI(page, ptTanOut, { x: 90, y: 133.5 }, mid85, {
      snapStart: true,
      snapEnd: false,
    });
    await drawMixedPolylineUI(page, [
      { pt: { x: 90, y: 133.5 }, snap: true, auto: true },
      { pt: { x: 67, y: 133.5 }, snap: false, auto: true },
      { pt: { x: 67, y: 146.5 }, snap: true, auto: true },
    ]);
    await ensureHorizontalVerticalLinesUI(page, 10, [-35, -20, 168, 172, 440]);
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 67, y: 146.5 }], { x: 33.5, y: 162 }, '67');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 67, y: 146.5 }], { x: -18, y: 73.25 }, '146.5');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 111.5, y: 43.5 }], { x: 55.75, y: -12 }, '111.5');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 111.5, y: 43.5 }], { x: 138, y: 21.75 }, '43.5');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 67, y: 133.5 }], { x: -18, y: 50 }, '133.5');
    const webCenters = await page.evaluate(() => {
      const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
      const arcs = ents.filter((e) => !e.isConstruction && e.type === 'ARC') as {
        center: Point2D;
        radius: number;
      }[];
      return {
        c85: arcs.find((a) => Math.abs(a.radius - 8.5) < 1)?.center ?? { x: 90, y: 125 },
        c715: arcs.find((a) => Math.abs(a.radius - 71.5) < 2)?.center ?? { x: 156.14, y: 80 },
      };
    });
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, webCenters.c85], { x: 45, y: 95 }, '90');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, webCenters.c715], { x: 158, y: 40 }, '80');
    const getWebArcPt = (idx: number, frac = 0.5) =>
      page.evaluate(
        ({ i, f }) => {
          const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
          const arcs = ents.filter(
            (e): e is { type: 'ARC'; isConstruction?: boolean; center: Point2D; radius: number; startAngle: number; endAngle: number } =>
              !e.isConstruction && e.type === 'ARC'
          );
          const a = arcs[i];
          if (!a) return { x: 0, y: 0 };
          let sw = a.endAngle - a.startAngle;
          while (sw <= 0) sw += Math.PI * 2;
          const m = a.startAngle + sw * f;
          return { x: a.center.x + a.radius * Math.cos(m), y: a.center.y + a.radius * Math.sin(m) };
        },
        { i: idx, f: frac }
      );
    await frameSketchBoxUI(page, 68, 68, 126, 158, 420);
    await placeSmartDimensionUI(page, [await getWebArcPt(0, 0.5)], { x: 118, y: 148 }, '16.5');
    await placeSmartDimensionUI(page, [await getWebArcPt(2, 0.25)], { x: 82, y: 114 }, '8.5');
    await placeSmartDimensionUI(page, [await getWebArcPt(1, 0.5)], { x: 74, y: 78 }, '71.5');
    await addRelUI(page, [{ x: 81, y: 146.5 }, await getWebArcPt(0, 0.25)], '相切');
    await addRelUI(page, [await getWebArcPt(0, 0.75), { x: 111.5, y: 86 }], '相切');
    await addRelUI(page, [{ x: 78, y: 133.5 }, await getWebArcPt(2, 0.25)], '相切');
    await addRelUI(page, [await getWebArcPt(2, 0.25), await getWebArcPt(1, 0.25)], '相切');
    await assertSketchFullyConstrainedUI(page, '草圖12-把手中心腹板');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長填料');
    await selectSketchInCurrentPM(page, '草圖12');
    await leftDock.getByTestId('pad-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pad-depth-input').fill('3');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.6-pad-handle-web', 94);

    // Step 13: 草圖13（前基準面）— 把手周邊 3mm 翼緣 (MID_PLANE 20mm)
    const ptTanIn: Point2D = {
      x: 90 + 11.5 * Math.cos(thetaTan),
      y: 125 + 11.5 * Math.sin(thetaTan),
    };
    const xBotIn = cx70 - Math.sqrt(68.5 * 68.5 - (80 - 43.5) * (80 - 43.5));
    const ang68Top = Math.atan2(ptTanIn.y - 80, ptTanIn.x - cx70);
    const ang68Bot = Math.atan2(43.5 - 80, xBotIn - cx70) + 2 * Math.PI;
    const mid68In: Point2D = {
      x: cx70 + 68.5 * Math.cos(0.5 * (ang68Top + ang68Bot)),
      y: 80 + 68.5 * Math.sin(0.5 * (ang68Top + ang68Bot)),
    };
    const mid135: Point2D = { x: 95 + 13.5 * Math.SQRT1_2, y: 130 + 13.5 * Math.SQRT1_2 };
    const mid115: Point2D = {
      x: 90 + 11.5 * Math.cos(0.5 * (thetaTan + Math.PI * 0.5)),
      y: 125 + 11.5 * Math.sin(0.5 * (thetaTan + Math.PI * 0.5)),
    };

    await enterSketchOnDatumPlaneUI(page, '前基準面');
    // 輪廓 A：外 L 翼緣
    await frameSketchBoxUI(page, -35, -20, 168, 172, 440);
    await drawMixedPolylineUI(page, [
      { pt: { x: 67, y: 146.5 }, snap: false, auto: true },
      { pt: { x: 95, y: 146.5 }, snap: false, auto: true },
    ]);
    await drawThreePointArcUI(page, { x: 95, y: 146.5 }, { x: 111.5, y: 130 }, mid165, {
      snapStart: true,
      snapEnd: false,
    });
    await drawMixedPolylineUI(page, [
      { pt: { x: 111.5, y: 130 }, snap: true, auto: true },
      { pt: { x: 111.5, y: 43.5 }, snap: false, auto: true },
      { pt: { x: 108.5, y: 43.5 }, snap: false, auto: true },
      { pt: { x: 108.5, y: 130 }, snap: false, auto: true },
    ]);
    await drawThreePointArcUI(page, { x: 108.5, y: 130 }, { x: 95, y: 143.5 }, mid135, {
      snapStart: true,
      snapEnd: false,
    });
    await drawMixedPolylineUI(page, [
      { pt: { x: 95, y: 143.5 }, snap: true, auto: true },
      { pt: { x: 67, y: 143.5 }, snap: false, auto: true },
      { pt: { x: 67, y: 146.5 }, snap: true, auto: true },
    ]);
    await ensureHorizontalVerticalLinesUI(page, 10, [-35, -20, 168, 172, 440]);
    const getArcPtByIdx = (idx: number, frac = 0.5) =>
      page.evaluate(
        ({ i, f }) => {
          const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
          const arcs = ents.filter((e) => !e.isConstruction && e.type === 'ARC') as {
            center: Point2D;
            radius: number;
            startAngle: number;
            endAngle: number;
          }[];
          const a = arcs[i];
          if (!a) return { x: 0, y: 0 };
          let sw = a.endAngle - a.startAngle;
          while (sw <= 0) sw += Math.PI * 2;
          const m = a.startAngle + sw * f;
          return { x: a.center.x + a.radius * Math.cos(m), y: a.center.y + a.radius * Math.sin(m) };
        },
        { i: idx, f: frac }
      );

    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 67, y: 146.5 }], { x: 33.5, y: 162 }, '67');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 67, y: 146.5 }], { x: -18, y: 73.25 }, '146.5');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 111.5, y: 43.5 }], { x: 55.75, y: -12 }, '111.5');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 111.5, y: 43.5 }], { x: 138, y: 21.75 }, '43.5');
    await frameSketchBoxUI(page, 80, 116, 128, 160, 400);
    await placeSmartDimensionUI(page, [await getArcPtByIdx(0, 0.5)], { x: 120, y: 152 }, '16.5');
    await placeSmartDimensionUI(page, [await getArcPtByIdx(1, 0.5)], { x: 86, y: 124 }, '13.5');
    await addRelUI(page, [await getArcPtByIdx(0, 0.25), await getArcPtByIdx(1, 0.25)], '同心');
    await addRelUI(page, [{ x: 86, y: 146.5 }, await getArcPtByIdx(0, 0.25)], '相切');
    await addRelUI(page, [await getArcPtByIdx(0, 0.25), { x: 111.5, y: 124 }], '相切');
    await addRelUI(page, [{ x: 108.5, y: 124 }, await getArcPtByIdx(1, 0.25)], '相切');
    await addRelUI(page, [await getArcPtByIdx(1, 0.25), { x: 86, y: 143.5 }], '相切');
    await frameSketchBoxUI(page, -35, -20, 168, 172, 440);

    // 輪廓 B：內 C 翼緣
    await drawMixedPolylineUI(page, [
      { pt: { x: 67, y: 136.5 }, snap: false, auto: true },
      { pt: { x: 90, y: 136.5 }, snap: false, auto: true },
    ]);
    await drawThreePointArcUI(page, { x: 90, y: 136.5 }, ptTanIn, mid115, {
      snapStart: true,
      snapEnd: false,
    });
    await drawThreePointArcUI(page, ptTanIn, { x: xBotIn, y: 43.5 }, mid68In, {
      snapStart: true,
      snapEnd: false,
    });
    await drawMixedPolylineUI(page, [
      { pt: { x: xBotIn, y: 43.5 }, snap: true, auto: true },
      { pt: { x: xBotOut, y: 43.5 }, snap: false, auto: true },
    ]);
    await drawThreePointArcUI(page, { x: xBotOut, y: 43.5 }, ptTanOut, mid71Out, {
      snapStart: true,
      snapEnd: false,
    });
    await drawThreePointArcUI(page, ptTanOut, { x: 90, y: 133.5 }, mid85, {
      snapStart: true,
      snapEnd: false,
    });
    await drawMixedPolylineUI(page, [
      { pt: { x: 90, y: 133.5 }, snap: true, auto: true },
      { pt: { x: 67, y: 133.5 }, snap: false, auto: true },
      { pt: { x: 67, y: 136.5 }, snap: true, auto: true },
    ]);
    await ensureHorizontalVerticalLinesUI(page, 10, [-35, -20, 168, 172, 440]);
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 67, y: 133.5 }], { x: 33.5, y: 112 }, '67');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: 67, y: 133.5 }], { x: -18, y: 50 }, '133.5');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, { x: xBotIn, y: 43.5 }], { x: -18, y: 21.75 }, '43.5');
    const flangeCenters = await page.evaluate(() => {
      const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
      const arcs = ents.filter((e) => !e.isConstruction && e.type === 'ARC') as {
        center: Point2D;
        radius: number;
      }[];
      return {
        c85: arcs.find((a) => Math.abs(a.radius - 8.5) < 1)?.center ?? { x: 90, y: 125 },
        c715: arcs.find((a) => Math.abs(a.radius - 71.5) < 2)?.center ?? { x: 156.14, y: 80 },
      };
    });
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, flangeCenters.c85], { x: 45, y: 92 }, '90');
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, flangeCenters.c715], { x: 158, y: 36 }, '80');

    await frameSketchBoxUI(page, 76, 118, 106, 144, 400);
    await placeSmartDimensionUI(page, [await getArcPtByIdx(5, 0.5)], { x: 82, y: 122 }, '8.5');
    await placeSmartDimensionUI(page, [await getArcPtByIdx(2, 0.5)], { x: 98, y: 139 }, '11.5');
    await addRelUI(page, [await getArcPtByIdx(2, 0.25), await getArcPtByIdx(5, 0.5)], '同心');
    await addRelUI(page, [{ x: 82, y: 136.5 }, await getArcPtByIdx(2, 0.25)], '相切');
    await addRelUI(page, [{ x: 82, y: 133.5 }, await getArcPtByIdx(5, 0.5)], '相切');

    await frameSketchBoxUI(page, 68, 38, 128, 138, 420);
    await placeSmartDimensionUI(page, [await getArcPtByIdx(4, 0.5)], { x: 74, y: 78 }, '71.5');
    // 局部放大 R68.5 / R71.5 區段並選擇明確空白落點，確保精準選中內弧 arc 3
    await frameSketchBoxUI(page, 78, 60, 126, 100, 360);
    await placeSmartDimensionUI(page, [await getArcPtByIdx(3, 0.5)], { x: 118, y: 80 }, '68.5');
    // 回復完整視窗以便選取頂端 arc 5 / arc 4 加入同心與相切約束
    await frameSketchBoxUI(page, 68, 38, 128, 138, 420);
    await addRelUI(page, [await getArcPtByIdx(3, 0.25), await getArcPtByIdx(4, 0.25)], '同心');
    await addRelUI(page, [await getArcPtByIdx(5, 0.5), await getArcPtByIdx(4, 0.25)], '相切');
    await assertSketchFullyConstrainedUI(page, '草圖13-把手周邊3mm翼緣');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長填料');
    await selectSketchInCurrentPM(page, '草圖13');
    await leftDock.getByTestId('pad-end-condition-select').selectOption('MID_PLANE');
    await leftDock.getByTestId('pad-depth-input').fill('20');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2.7-pad-handle-flange', 128);

    // Step 14: 基準面6 (Y=146.5) + 草圖14 (把手頂部 Ø36 凸耳) + 向下伸長 3mm
    await createDatumPlaneOffsetUI(page, 'plane-top', 146.5, false);
    const rBoss = 18;
    const rCup = 67.5;
    const xBoss = 70;
    const xInt = (xBoss * xBoss + rCup * rCup - rBoss * rBoss) / (2 * xBoss);
    const yInt = Math.sqrt(rCup * rCup - xInt * xInt);

    await enterSketchOnDatumPlaneUI(page, '基準面6' as '前基準面');
    await frameSketchBoxUI(page, -10, -25, 95, 25, 440);
    await drawThreePointArcUI(
      page,
      { x: xInt, y: -yInt },
      { x: xInt, y: yInt },
      { x: xBoss + rBoss, y: 0 },
      { snapStart: false, snapEnd: false }
    );
    await drawThreePointArcUI(
      page,
      { x: xInt, y: -yInt },
      { x: xInt, y: yInt },
      { x: 68.8, y: 0 },
      { snapStart: true, snapEnd: true }
    );
    const getBossState = () =>
      page.evaluate(() => {
        const ents = Object.values(window.__test_bridge__?.useSketchStore.getState().entities ?? {});
        const arcs = ents.filter((e) => !e.isConstruction && e.type === 'ARC') as {
          center: Point2D;
          radius: number;
          startAngle: number;
          endAngle: number;
        }[];
        const midPt = (a?: { center: Point2D; radius: number; startAngle: number; endAngle: number }) => {
          if (!a) return { x: 0, y: 0 };
          let sw = a.endAngle - a.startAngle;
          while (sw <= 0) sw += Math.PI * 2;
          const m = a.startAngle + sw * 0.5;
          return { x: a.center.x + a.radius * Math.cos(m), y: a.center.y + a.radius * Math.sin(m) };
        };
        return {
          cBoss: arcs[0]?.center ?? { x: 70, y: 0 },
          cCup: arcs[1]?.center ?? { x: 25, y: 0 },
          midBoss: midPt(arcs[0]),
          midCup: midPt(arcs[1]),
        };
      });
    let bs = await getBossState();
    await addRelUI(page, [{ x: 0, y: 0 }, bs.cCup], '重合');
    bs = await getBossState();
    await addRelUI(page, [{ x: 0, y: 0 }, bs.cBoss], '水平');
    bs = await getBossState();
    await placeSmartDimensionUI(page, [{ x: 0, y: 0 }, bs.cBoss], { x: 35, y: -22 }, '70');
    bs = await getBossState();
    await placeSmartDimensionUI(page, [bs.midBoss], { x: 96, y: 14 }, '18');
    bs = await getBossState();
    await placeSmartDimensionUI(page, [bs.midCup], { x: 52, y: 12 }, '67.5');
    await assertSketchFullyConstrainedUI(page, '草圖14-把手頂部Ø36凸耳');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長填料');
    await selectSketchInCurrentPM(page, '草圖14');
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByTestId('pad-depth-input').fill('3');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S2-end-pad-handle-boss', 111);

    // =========================================================================
    // STAGE 3: 304-1-3.stp (12卡榫倒角 + 雙缺口環 + Ø10孔 + R3/R15/R5圓角)
    // =========================================================================

    // Step 15-16: 基準面7 (Y=-10) + 草圖15 (3卡榫) + 伸長 15mm + 4× 環狀陣列
    await createDatumPlaneOffsetUI(page, 'plane-top', 10, true);
    const c45 = 1 / SQRT2;
    const toUV = (r: number, w: number): Point2D => ({
      x: (r + w) * c45,
      y: (-r + w) * c45,
    });

    await enterSketchOnDatumPlaneUI(page, '基準面7' as '前基準面');
    await frameSketchBoxUI(page, -12, -56, 62, 42, 440);
    await setConstructionModeUI(page, true);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
      { pt: { x: 25, y: 0 }, snap: false, auto: true },
    ]);
    await setConstructionModeUI(page, false);
    await ensureHorizontalVerticalLinesUI(page, 10, [-12, -56, 62, 42, 440]);
    await placeSmartDimensionUI(page, [{ x: 12.5, y: 0 }], { x: 12.5, y: 32 }, '25');

    await setConstructionModeUI(page, true);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
      { pt: toUV(25, 0), snap: false, auto: true },
    ]);
    await setConstructionModeUI(page, false);
    await placeSmartDimensionUI(page, [toUV(12.5, 0), { x: 12.5, y: 0 }], { x: 20, y: -7 }, '45');
    await placeSmartDimensionUI(page, [toUV(12.5, 0)], { x: toUV(12.5, -14).x, y: toUV(12.5, -14).y }, '25');

    await setConstructionModeUI(page, true);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
      { pt: toUV(0, 25), snap: false, auto: true },
    ]);
    await setConstructionModeUI(page, false);
    await addRelUI(page, [toUV(12.5, 0), toUV(0, 12.5)], '正交');
    await placeSmartDimensionUI(page, [toUV(0, 12.5)], { x: toUV(-12, 12.5).x, y: toUV(-12, 12.5).y }, '25');

    const lugSpecs = [
      { r0: 38, r1: 51, w0: -2.5, w1: 2.5 },
      { r0: 38, r1: 49.5, w0: 18.5, w1: 21.5 },
      { r0: 38, r1: 49.5, w0: -21.5, w1: -18.5 },
    ];
    for (const ls of lugSpecs) {
      const p0 = toUV(ls.r0, ls.w0);
      const p1 = toUV(ls.r1, ls.w0);
      const p2 = toUV(ls.r1, ls.w1);
      const p3 = toUV(ls.r0, ls.w1);
      const bMinX = Math.min(0, p0.x, p1.x, p2.x, p3.x) - 4;
      const bMaxX = Math.max(40, p0.x, p1.x, p2.x, p3.x) + 4;
      const bMinY = Math.min(-40, p0.y, p1.y, p2.y, p3.y) - 4;
      const bMaxY = Math.max(25, p0.y, p1.y, p2.y, p3.y) + 4;
      await frameSketchBoxUI(page, bMinX, bMinY, bMaxX, bMaxY, 440);
      await drawMixedPolylineUI(page, [
        { pt: p0, snap: false, auto: true },
        { pt: p1, snap: false, auto: true },
        { pt: p2, snap: false, auto: true },
        { pt: p3, snap: false, auto: true },
        { pt: p0, snap: true, auto: true },
      ]);
      const m0 = toUV(0.5 * (ls.r0 + ls.r1), ls.w0);
      const m1 = toUV(ls.r1, 0.5 * (ls.w0 + ls.w1));
      const m2 = toUV(0.5 * (ls.r0 + ls.r1), ls.w1);
      const m3 = toUV(ls.r0, 0.5 * (ls.w0 + ls.w1));
      await addRelUI(page, [m0, toUV(12.5, 0)], '平行');
      await addRelUI(page, [m2, toUV(12.5, 0)], '平行');
      await addRelUI(page, [m1, toUV(12.5, 0)], '正交');
      await addRelUI(page, [m3, toUV(12.5, 0)], '正交');
      await placeSmartDimensionUI(page, [p0, toUV(0, 12.5)], toUV(20, ls.w0 - 8), String(ls.r0));
      await placeSmartDimensionUI(page, [p1, toUV(0, 12.5)], toUV(56, ls.w0 - 8), String(ls.r1));
      await placeSmartDimensionUI(page, [p0, toUV(12.5, 0)], toUV(ls.r0 - 6, ls.w0 * 0.5), String(Math.abs(ls.w0)));
      await placeSmartDimensionUI(page, [p3, toUV(12.5, 0)], toUV(ls.r0 - 6, ls.w1 * 0.5), String(Math.abs(ls.w1)));
    }
    await assertSketchFullyConstrainedUI(page, '草圖15-底座內側3卡榫');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長填料');
    await selectSketchInCurrentPM(page, '草圖15');
    await leftDock.getByTestId('pad-depth-input').fill('15');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    const padLugsId = await getLatestFeatureIdByType(page, 'PAD');
    await logMilestone(page, 'S3.1-pad-lugs', 126);

    await openFeatureFromTabUI(page, '環狀陣列');
    await leftDock.getByRole('button', { name: '特徵 (Features)', exact: true }).click();
    const clear3 = leftDock.getByTestId('pattern-scope-clear');
    if (await clear3.isVisible()) await clear3.click();
    await leftDock.getByTestId(`pattern-source-${padLugsId}`).locator('input[type="checkbox"]').check();
    await leftDock.getByRole('button', { name: 'Y 軸', exact: true }).click();
    await leftDock.locator('label', { hasText: '總角度' }).locator('..').locator('input').fill('360');
    await leftDock.locator('label', { hasText: '實例數' }).locator('..').locator('input').fill('4');
    await setCheckboxByLabelText(page, '合併結果', true);
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.2-pattern-lugs-4', 173);

    // Step 17: 4 個中間卡榫底部內邊 5×30° 非對稱倒角 (TWO_DISTANCES + refFace)
    await setDatumVisibilityUI(page, false);
    const quadDirs: Array<[number, number]> = [
      [c45, c45],
      [-c45, c45],
      [-c45, -c45],
      [c45, -c45],
    ];
    for (let qi = 0; qi < 4; qi++) {
      const [dx, dz] = quadDirs[qi];
      const ex = 38 * dx;
      const ez = 38 * dz;
      const viewDir: Point3D = { x: -dx * 0.72, y: -0.58, z: -dz * 0.72 };

      await openFeatureFromTabUI(page, '倒角');
      await zoomToFitUI(page);
      await orbitToDirUI(page, viewDir, { x: ex, y: -5, z: ez });
      await zoomNearTargetUI(page, { x: ex, y: -5, z: ez }, 135);

      const lugEdges = await findSolidEdgesInMesh(
        page,
        `e => Math.abs(e.mid.y + 10) < 0.25 && Math.abs(e.length - 5) < 0.35 && Math.hypot(e.mid.x - ${ex}, e.mid.z - ${ez}) < 0.7`,
        viewDir
      );
      expect(lugEdges.length, `卡榫 ${qi + 1} 底邊應找到 1 條`).toBe(1);
      await pick3DEdgesUI(page, lugEdges);
      await expect(leftDock).toContainText('1 條已選取');

      await setCheckboxByLabelText(page, '雙距離 (非對稱)', true);
      const lugRefFaces = await findSolidFacesInMesh(
        page,
        `f => { const dot = f.avgNormal.x * ${-dx} + f.avgNormal.z * ${-dz}; return dot > 0.96 && Math.abs(f.avgNormal.y) < 0.08 && Math.hypot(f.centroid.x - ${ex}, f.centroid.z - ${ez}) < 0.7 && f.centroid.y > -10 && f.centroid.y < 5; }`
      );
      expect(lugRefFaces.length, `卡榫 ${qi + 1} 內端面應找到 1 個`).toBe(1);
      await pickChamferRefFaceUI(page, lugRefFaces[0]);

      const distInputs = leftDock.locator('input[placeholder="1.5 mm"]');
      await distInputs.nth(0).fill('5');
      await distInputs.nth(1).fill((5 / Math.sqrt(3)).toFixed(6));
      await confirmPropertyManagerUI(page);
      await monitor.assertClean();
      await logMilestone(page, `S3.3-chamfer-lug-${qi + 1}`, 174 + qi);
    }

    // Step 18: 草圖16（上基準面）— 底部雙缺口軸套環 -> 向下伸長 18mm
    const rOut = 30;
    const rIn = 24;
    const halfSlot = 4;
    const theta0 = -Math.PI / 4;
    const dOut = Math.asin(halfSlot / rOut);
    const dIn = Math.asin(halfSlot / rIn);
    const ptAt = (r: number, ang: number): Point2D => ({ x: r * Math.cos(ang), y: r * Math.sin(ang) });

    const ringSpecs = [
      {
        out0: theta0 + dOut,
        out1: theta0 + Math.PI - dOut,
        in0: theta0 + dIn,
        in1: theta0 + Math.PI - dIn,
      },
      {
        out0: theta0 + Math.PI + dOut,
        out1: theta0 + 2 * Math.PI - dOut,
        in0: theta0 + Math.PI + dIn,
        in1: theta0 + 2 * Math.PI - dIn,
      },
    ];

    await setDatumVisibilityUI(page, true);
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -44, -44, 44, 44, 440);
    await setConstructionModeUI(page, true);
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
      { pt: { x: 18, y: 0 }, snap: false, auto: true },
    ]);
    await ensureHorizontalVerticalLinesUI(page, 10, [-44, -44, 44, 44, 440]);
    await placeSmartDimensionUI(page, [{ x: 9, y: 0 }], { x: 9, y: 7 }, '18');
    await drawMixedPolylineUI(page, [
      { pt: { x: 0, y: 0 }, snap: true, auto: true },
      { pt: { x: 18 / SQRT2, y: -18 / SQRT2 }, snap: false, auto: true },
    ]);
    await setConstructionModeUI(page, false);
    const diagPick = { x: 9 / SQRT2, y: -9 / SQRT2 };
    await placeSmartDimensionUI(
      page,
      [diagPick, { x: 9, y: 0 }],
      { x: 24, y: -10 },
      '45'
    );
    await placeSmartDimensionUI(page, [diagPick], { x: -3, y: -13 }, '18');

    for (const rs of ringSpecs) {
      const pOut0 = ptAt(rOut, rs.out0);
      const pOut1 = ptAt(rOut, rs.out1);
      const pIn0 = ptAt(rIn, rs.in0);
      const pIn1 = ptAt(rIn, rs.in1);
      const midOut = ptAt(rOut, 0.5 * (rs.out0 + rs.out1));
      const midIn = ptAt(rIn, 0.5 * (rs.in0 + rs.in1));

      await drawCenterPointArcUI(page, { x: 0, y: 0 }, pOut0, midOut, pOut1, {
        snapCenter: true,
        snapStart: false,
        snapEnd: false,
      });
      await drawCenterPointArcUI(page, { x: 0, y: 0 }, pIn0, midIn, pIn1, {
        snapCenter: true,
        snapStart: false,
        snapEnd: false,
      });
      await drawMixedPolylineUI(page, [
        { pt: pOut1, snap: true, auto: true },
        { pt: pIn1, snap: true, auto: true },
      ]);
      await drawMixedPolylineUI(page, [
        { pt: pIn0, snap: true, auto: true },
        { pt: pOut0, snap: true, auto: true },
      ]);

      await placeSmartDimensionUI(page, [midOut], { x: midOut.x * 1.25, y: midOut.y * 1.25 }, '30');
      await placeSmartDimensionUI(page, [midIn], { x: midIn.x * 0.72, y: midIn.y * 0.72 }, '24');

      const liveNotch = await page.evaluate(() => {
        const st = window.__test_bridge__?.useSketchStore.getState();
        const ents = Object.values(st?.entities ?? {}) as any[];
        const lines = ents.filter((e) => e.type === 'LINE');
        const l1 = lines[lines.length - 2];
        const l0 = lines[lines.length - 1];
        return {
          c1Mid: { x: 0.5 * (l1.start.x + l1.end.x), y: 0.5 * (l1.start.y + l1.end.y) },
          c0Mid: { x: 0.5 * (l0.start.x + l0.end.x), y: 0.5 * (l0.start.y + l0.end.y) },
          pIn1: { x: l1.end.x, y: l1.end.y },
          pIn0: { x: l0.start.x, y: l0.start.y },
        };
      });
      await addRelUI(page, [liveNotch.c0Mid, diagPick], '平行');
      await addRelUI(page, [liveNotch.c1Mid, diagPick], '平行');
      await placeSmartDimensionUI(
        page,
        [liveNotch.pIn0, diagPick],
        { x: liveNotch.pIn0.x * 0.65, y: liveNotch.pIn0.y * 0.65 },
        '4'
      );
      await placeSmartDimensionUI(
        page,
        [liveNotch.pIn1, diagPick],
        { x: liveNotch.pIn1.x * 0.65, y: liveNotch.pIn1.y * 0.65 },
        '4'
      );
    }
    await assertSketchFullyConstrainedUI(page, '草圖16-底部雙缺口軸套環');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長填料');
    await selectSketchInCurrentPM(page, '草圖16');
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByTestId('pad-depth-input').fill('18');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.4-pad-split-ring', 187);

    // Step 19: 草圖17（上基準面）— 底板中心 Ø10 貫穿孔 -> 向上除料 15mm
    await enterSketchOnDatumPlaneUI(page, '上基準面');
    await frameSketchBoxUI(page, -12, -12, 12, 12, 420);
    await selectSketchRibbonToolUI(page, '圓心圓', '選擇圓形類型');
    await setSketchSnapAndAutoUI(page, false, false);
    await click2D(page, { x: 2.0, y: 2.0 });
    await click2D(page, { x: 7.0, y: 2.0 });
    await setSketchSnapAndAutoUI(page, true, true);
    await page.keyboard.press('Escape');
    await addRelUI(page, [{ x: 0, y: 0 }, { x: 2.0, y: 2.0 }], '重合');
    await placeSmartDimensionUI(page, [{ x: 5, y: 0 }], { x: 8, y: 6 }, '10');
    await assertSketchFullyConstrainedUI(page, '草圖17-底板中心Ø10孔');
    await confirmSketchViaUI(page);
    await monitor.assertClean();

    await openFeatureFromTabUI(page, '伸長除料');
    await selectSketchInCurrentPM(page, '草圖17');
    await leftDock.getByTestId('pocket-depth-input').fill('15');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.5-pocket-center-hole', 188);

    // Step 20: 底座外頂緣 R3 圓角 (8 條圓弧邊 @ Y=10, r > 51.5)
    await setDatumVisibilityUI(page, false);
    await openFeatureFromTabUI(page, '圓角');
    await leftDock.getByTestId('fillet-tangent-toggle').uncheck();
    const baseRimViews: Point3D[] = [
      { x: 0, y: 0.75, z: -0.66 },
      { x: -0.66, y: 0.75, z: 0 },
      { x: 0, y: 0.75, z: 0.66 },
      { x: 0.55, y: 0.62, z: 0.56 },
    ];
    const pickedBaseRimIds = new Set<number>();
    for (let vi = 0; vi < baseRimViews.length; vi++) {
      const vDir = baseRimViews[vi];
      await zoomToFitUI(page);
      await orbitToDirUI(page, vDir, { x: 0, y: 10, z: 0 });
      const candidates = await findSolidEdgesInMesh(
        page,
        'e => Math.abs(e.mid.y - 10) < 0.25 && Math.abs(e.start.y - e.end.y) < 0.15 && Math.hypot(e.mid.x, e.mid.z) > 51.5',
        vDir
      );
      if (vi === 0) {
        expect(candidates.length).toBe(8);
      }
      const frontCandidates = candidates.filter((c) => {
        if (pickedBaseRimIds.has(c.localIndex)) return false;
        if (vi === baseRimViews.length - 1) return true;
        const p = c.pts[0];
        return p.x * vDir.x + p.z * vDir.z > 28;
      });
      if (frontCandidates.length > 0) {
        await pick3DEdgesUI(page, frontCandidates);
        for (const c of frontCandidates) pickedBaseRimIds.add(c.localIndex);
      }
    }
    await expect(leftDock).toContainText('8 項已選取');
    await leftDock.getByTestId('fillet-radius-input').fill('3');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.6-fillet-base-top-r3', 196);

    // Step 21: 把手交界 4 條垂直內角邊 R15 圓角 (Z=+10 與 Z=-10 各 2 條)
    await openFeatureFromTabUI(page, '圓角');
    await leftDock.getByTestId('fillet-tangent-toggle').uncheck();
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.58, y: 0.38, z: 0.72 }, { x: 76, y: 140, z: 10 });
    await zoomNearTargetUI(page, { x: 76, y: 140, z: 10 }, 85);
    const r15PosZ = await findSolidEdgesInMesh(
      page,
      'e => Math.abs(e.start.x - e.end.x) < 0.08 && Math.abs(e.start.z - e.end.z) < 0.08 && Math.abs(e.length - 3) < 0.25 && e.mid.z > 9.5 && ((Math.abs(e.mid.y - 145) < 0.35 && e.mid.x > 80 && e.mid.x < 88) || (Math.abs(e.mid.y - 135) < 0.35 && e.mid.x > 67 && e.mid.x < 72))',
      { x: 0.58, y: 0.38, z: 0.72 }
    );
    expect(r15PosZ.length).toBe(2);
    await pick3DEdgesUI(page, r15PosZ);

    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.58, y: 0.38, z: -0.72 }, { x: 76, y: 140, z: -10 });
    await zoomNearTargetUI(page, { x: 76, y: 140, z: -10 }, 85);
    const r15NegZ = await findSolidEdgesInMesh(
      page,
      'e => Math.abs(e.start.x - e.end.x) < 0.08 && Math.abs(e.start.z - e.end.z) < 0.08 && Math.abs(e.length - 3) < 0.25 && e.mid.z < -9.5 && ((Math.abs(e.mid.y - 145) < 0.35 && e.mid.x > 80 && e.mid.x < 88) || (Math.abs(e.mid.y - 135) < 0.35 && e.mid.x > 67 && e.mid.x < 72))',
      { x: 0.58, y: 0.38, z: -0.72 }
    );
    expect(r15NegZ.length).toBe(2);
    await pick3DEdgesUI(page, r15NegZ);
    await expect(leftDock).toContainText('4 項已選取');
    await leftDock.getByTestId('fillet-radius-input').fill('15');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3.7-fillet-handle-r15', 200);

    // Step 22: 把手底部 4 條水平側邊 R5 圓角 (Y=43.5, |Z|=10)
    await openFeatureFromTabUI(page, '圓角');
    await leftDock.getByTestId('fillet-tangent-toggle').uncheck();
    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.55, y: -0.45, z: 0.70 }, { x: 102, y: 43.5, z: 10 });
    await zoomNearTargetUI(page, { x: 102, y: 43.5, z: 10 }, 85);
    const r5PosZ = await findSolidEdgesInMesh(
      page,
      'e => Math.abs(e.mid.y - 43.5) < 0.25 && Math.abs(e.start.y - e.end.y) < 0.08 && Math.abs(e.start.z - e.end.z) < 0.08 && Math.abs(e.mid.z - 10) < 0.25 && e.mid.x > 90 && e.mid.x < 115 && e.length >= 2.5 && e.length <= 4.5',
      { x: 0.55, y: -0.45, z: 0.70 }
    );
    expect(r5PosZ.length).toBe(2);
    await pick3DEdgesUI(page, r5PosZ);

    await zoomToFitUI(page);
    await orbitToDirUI(page, { x: 0.55, y: -0.45, z: -0.70 }, { x: 102, y: 43.5, z: -10 });
    await zoomNearTargetUI(page, { x: 102, y: 43.5, z: -10 }, 85);
    const r5NegZ = await findSolidEdgesInMesh(
      page,
      'e => Math.abs(e.mid.y - 43.5) < 0.25 && Math.abs(e.start.y - e.end.y) < 0.08 && Math.abs(e.start.z - e.end.z) < 0.08 && Math.abs(e.mid.z + 10) < 0.25 && e.mid.x > 90 && e.mid.x < 115 && e.length >= 2.5 && e.length <= 4.5',
      { x: 0.55, y: -0.45, z: -0.70 }
    );
    expect(r5NegZ.length).toBe(2);
    await pick3DEdgesUI(page, r5NegZ);
    await expect(leftDock).toContainText('4 項已選取');
    await leftDock.getByTestId('fillet-radius-input').fill('5');
    await confirmPropertyManagerUI(page);
    await monitor.assertClean();
    await logMilestone(page, 'S3-end-fillet-handle-r5', 204);

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    await setStandardViewUI(page, 'ISO');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '304-1-stage3-final.png', 'test-results/304-1');

    // 閘門一：UI 匯出 STEP 幾何／拓撲硬比對 304-1-3.stp
    const exported = await exportStepViaUI(page, 'exam-304-1-e2e', 'test-results/304-1');
    const stepContent = fs.readFileSync(exported.filePath, 'utf8');
    const stepReport = inspectStepFileContent(stepContent);
    const truth = await measureGroundTruthStepNode(
      path.resolve(process.cwd(), 'e2e/fixtures/304-1-3.stp')
    );
    const modeledHealth = await getSolidHealthSnapshot(page);
    const modeledBrepReport = await measureGroundTruthStepNode(exported.filePath);
    const volErrPct = (Math.abs(modeledHealth.volume - truth.volume) / truth.volume) * 100;
    const brepVolErrPct = (Math.abs(modeledBrepReport.volume - truth.volume) / truth.volume) * 100;

    console.info('[304-1 Gate 1]', {
      solids: stepReport.solids,
      faces: stepReport.faces,
      P: stepReport.planes,
      C: stepReport.cylindricalSurfaces,
      K: stepReport.conicalSurfaces,
      TR: stepReport.toroidalSurfaces,
      REV_B: stepReport.surfaceOfRevolution + stepReport.bsplineSurfaces,
      meshVol: +modeledHealth.volume.toFixed(2),
      brepVol: +modeledBrepReport.volume.toFixed(2),
      truthVol: +truth.volume.toFixed(2),
      volErrPct: +volErrPct.toFixed(3),
      brepVolErrPct: +brepVolErrPct.toFixed(3),
      spans: stepReport.bbox.sortedSpans.map((v) => +v.toFixed(3)),
      truthSpans: truth.report.bbox.sortedSpans.map((v) => +v.toFixed(3)),
    });

    expect(stepReport.solids).toBe(1);
    expect(stepReport.faces).toBe(204);
    expect(stepReport.planes).toBe(128);
    expect(stepReport.cylindricalSurfaces).toBe(48);
    expect(stepReport.conicalSurfaces).toBe(0);
    expect(stepReport.toroidalSurfaces).toBe(8);
    expect(stepReport.surfaceOfRevolution + stepReport.bsplineSurfaces).toBe(20);
    expect(brepVolErrPct).toBeLessThanOrEqual(1.5);
    expect(volErrPct).toBeLessThanOrEqual(2.0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(stepReport.bbox.sortedSpans[i] - truth.report.bbox.sortedSpans[i])).toBeLessThanOrEqual(
        0.5
      );
    }

    // 閘門二：開新文件 ➔ STEP 重讀往返閉環驗證
    const header = page.locator('header');
    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 20_000);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const openDialog = page.getByRole('dialog', { name: /開啟檔案/ });
    await expect(openDialog).toBeVisible({ timeout: 5000 });
    await openDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await openDialog.getByRole('button', { name: /確認開啟/ }).click();
    await expect(openDialog).toBeHidden({ timeout: 60_000 });
    await waitForCadAndSolverIdle(page, 60_000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    const reSpans = reimportedHealth.boundingBox
      ? [
          reimportedHealth.boundingBox.max.x - reimportedHealth.boundingBox.min.x,
          reimportedHealth.boundingBox.max.y - reimportedHealth.boundingBox.min.y,
          reimportedHealth.boundingBox.max.z - reimportedHealth.boundingBox.min.z,
        ].sort((a, b) => b - a)
      : [0, 0, 0];
    console.info('[304-1 Gate 2]', {
      payloadCount: reimportedHealth.payloadCount,
      reimportedSpans: reSpans.map((v) => +v.toFixed(3)),
    });
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(reSpans[i] - stepReport.bbox.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    await setStandardViewUI(page, 'ISO');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, '304-1-reimported.png', 'test-results/304-1');
    await monitor.assertClean();
  });
});
