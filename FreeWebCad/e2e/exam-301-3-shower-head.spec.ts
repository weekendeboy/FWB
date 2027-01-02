/**
 * 15200-1060301 3/3 (蓮蓬頭柄) 100% 全 UI 操作模擬 Playwright E2E 測試
 * File: FreeWebCad/e2e/exam-301-3-shower-head.spec.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md 兩階段驗證法（階段二）：
 * 1. 前置唯讀量測標準檔 301-3-1.stp / 301-3-2.stp / 301-3-3.stp
 * 2. 100% 全 UI 操作建構 Stage 1 -> Stage 2 -> Stage 3：
 *    - 基準面建構 (Y=-115, 5°平面, 9°平面, 15°平面) + 前後 2 條 3 段相切導引線 + 5 截面 (含 0° 過渡截面) 導引線放樣
 *    - Ø63×3 頭部階梯除料 + 外曲面 5 mm 向內偏移 + Ø58 成形至偏移曲面
 *    - 中心凸台 (REVOLVE) + Ø3×41 (118° 鑽尖) 孔 (GROOVE)
 *    - 內腔壁 R3 圓角 + 凸台根部 R3 圓角 (於掃掠除料前執行)
 *    - 底部噴嘴 (REVOLVE) + Ø12 切線水路掃掠除料 (SWEEP SUBTRACT) + 1×45° 倒角 + R1 握柄底緣圓角
 * 3. 通過 Playbook §6 雙重 STEP 驗收閘門（Gate 1 幾何/拓撲比對 + Gate 2 匯出->新建->重讀閉環）
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { test, expect, Page } from '@playwright/test';
import { OCCTScope } from '../src/workers/cad/OCCTScope';
import { readStepStream } from '../src/workers/cad/io/stepReader';
import { getFaceTriangulation, createProgressRange, installOCCT76CompatLayer } from '../src/workers/cad/occtCompat';
import type { OpenCascadeInstance } from '../src/types/occ';
import {
  attachCadErrorMonitor,
  waitForCadAndSolverIdle,
  waitForCameraStable,
  clickSketch2D,
  clickWorld3D,
  zoomViewportByWheel,
  sketch2DToCanvasScreen,
  selectSketchRibbonToolUI,
  confirmSketchViaUI,
  placeSmartDimensionUI,
  getSolidHealthSnapshot,
  setStandardViewUI,
  saveStepScreenshot,
  exportStepViaUI,
  inspectStepFileContent,
  createNewDocumentUI,
} from './helpers/fullUiCadHelper';
import { measureGroundTruthStepNode } from './helpers/stepTruthNode';

interface Pt2 {
  x: number;
  y: number;
}

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'e2e/screenshots');
const DEG = Math.PI / 180;

async function measureStepExactMeshSpansNode(stepPath: string): Promise<[number, number, number]> {
  const occDir = path.resolve(process.cwd(), 'public/occ');
  const manifest = JSON.parse(fs.readFileSync(path.join(occDir, 'manifest.json'), 'utf8')) as {
    totalSize: number;
    parts: string[];
  };
  const stitched = new Uint8Array(manifest.totalSize);
  let offset = 0;
  for (const partName of manifest.parts) {
    const partBuf = fs.readFileSync(path.join(occDir, partName));
    stitched.set(new Uint8Array(partBuf.buffer, partBuf.byteOffset, partBuf.byteLength), offset);
    offset += partBuf.byteLength;
  }
  const g = globalThis as unknown as {
    self?: typeof globalThis;
    initOpenCascade?: (opts: { wasmBinary: ArrayBuffer }) => { ready: Promise<OpenCascadeInstance> };
  };
  if (typeof g.self === 'undefined') g.self = globalThis;
  if (typeof g.initOpenCascade !== 'function') {
    const gluePath = path.join(occDir, 'opencascade.wasm.js');
    const rawGlue = fs.readFileSync(gluePath, 'utf8');
    if (/\bexport\s+default\b/.test(rawGlue) || /\bimport\.meta\b/.test(rawGlue)) {
      const { pathToFileURL } = await import('node:url');
      const dynImport = new Function('u', 'return import(u)') as (
        u: string
      ) => Promise<{ default?: typeof g.initOpenCascade }>;
      const mod = await dynImport(pathToFileURL(gluePath).href);
      if (typeof mod?.default === 'function') {
        g.initOpenCascade = mod.default;
      }
    } else {
      const cjs = rawGlue.replace(
        /^\s*export\s+default\s+([A-Za-z0-9_$]+)\s*;?\s*$/m,
        'self.initOpenCascade = $1;'
      );
      const req = typeof require === 'function' ? require : createRequire(path.join(process.cwd(), 'package.json'));
      new Function('self', '__dirname', '__filename', 'require', cjs).call(globalThis, globalThis, occDir, gluePath, req);
    }
  }
  const ocRes = g.initOpenCascade!({ wasmBinary: stitched.buffer }) as unknown as
    | { ready?: Promise<OpenCascadeInstance> }
    | Promise<OpenCascadeInstance>;
  const oc = ocRes && 'ready' in ocRes && ocRes.ready instanceof Promise ? await ocRes.ready : await (ocRes as Promise<OpenCascadeInstance>);
  installOCCT76CompatLayer(oc);

  const bytes = new Uint8Array(fs.readFileSync(stepPath));
  const scope = new OCCTScope();
  try {
    const shape = scope.track(readStepStream(oc, bytes));
    const mesh = scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.1, false, 0.2, false)) as unknown as {
      Perform?: (p: unknown) => void;
    };
    mesh.Perform?.(createProgressRange(oc, scope));
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const exp = scope.track(
      new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (exp.More()) {
      const face = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
      const loc = scope.track(new oc.TopLoc_Location_1());
      const triHandle = scope.track(getFaceTriangulation(oc, face, loc));
      if (!triHandle.IsNull()) {
        const tri = triHandle.get();
        const trsf = scope.track(loc.Transformation());
        for (let i = 1; i <= tri.NbNodes(); i++) {
          const p = scope.track(scope.track(tri.Node(i)).Transformed(trsf));
          if (p.X() < minX) minX = p.X();
          if (p.Y() < minY) minY = p.Y();
          if (p.Z() < minZ) minZ = p.Z();
          if (p.X() > maxX) maxX = p.X();
          if (p.Y() > maxY) maxY = p.Y();
          if (p.Z() > maxZ) maxZ = p.Z();
        }
      }
      exp.Next();
    }
    return [maxX - minX, maxY - minY, maxZ - minZ].sort((a, b) => b - a) as [number, number, number];
  } finally {
    scope.dispose();
  }
}

async function enterSketchOnPlaneUI(page: Page, planeLabel: string): Promise<void> {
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
}

async function createDatumPlaneOffsetUI(
  page: Page,
  basePlaneRef: string,
  offsetMm: number,
  reverse = false
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText(/基準面|Datum Plane/);

  const ref1Sel = leftDock.getByLabel('第一參考平面');
  if (
    basePlaneRef === 'plane-front' ||
    basePlaneRef === 'plane-top' ||
    basePlaneRef === 'plane-right'
  ) {
    await ref1Sel.selectOption(basePlaneRef);
  } else {
    const optVal = await ref1Sel
      .locator('option', { hasText: basePlaneRef })
      .first()
      .getAttribute('value', { timeout: 5000 });
    expect(optVal).toBeTruthy();
    await ref1Sel.selectOption(optVal!);
  }
  await leftDock.getByTestId('datum-offset-input').fill(String(offsetMm));
  if (reverse) {
    await leftDock.locator('button[title="反轉偏移方向"]').click();
  }
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function createDatumPlaneAngleUI(
  page: Page,
  basePlaneId: 'plane-front' | 'plane-top' | 'plane-right',
  axisId: 'axis-x' | 'axis-y' | 'axis-z',
  angleDeg: number,
  reverse = false
): Promise<void> {
  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: '基準面', exact: true }).click();
  await expect(leftDock).toContainText(/基準面|Datum Plane/);

  await leftDock.getByRole('button', { name: '旋轉', exact: true }).click();
  await leftDock.getByLabel('第一參考平面').selectOption(basePlaneId);
  await leftDock.getByLabel('旋轉軸').selectOption(axisId);
  await leftDock.getByTestId('datum-angle-input').fill(String(angleDeg));
  if (reverse) {
    await leftDock.locator('button[title="反轉旋轉方向"]').click();
  }
  await leftDock.getByRole('button', { name: '確認套用' }).click();
  await waitForCadAndSolverIdle(page, 45000);
}

async function setDatumVisibilityUI(page: Page, visible: boolean): Promise<void> {
  const toggleBtn = page.locator('button[title*="隱藏/顯示項目"]');
  await toggleBtn.click();
  const menuPlaneBtn = page.getByRole('button', { name: '基準面 (Datum Planes)', exact: true });
  await expect(menuPlaneBtn).toBeVisible();
  const isChecked = await menuPlaneBtn.locator('svg').isVisible();
  if (isChecked !== visible) {
    await menuPlaneBtn.click();
  }
  await toggleBtn.click();
}

async function zoomToFitUI(page: Page): Promise<void> {
  await page.locator('button[title*="整頁模式 / 最適大小"]').click();
  await waitForCameraStable(page);
}

async function orbitToTargetDirUI(
  page: Page,
  targetDir: { x: number; y: number; z: number }
): Promise<void> {
  const len = Math.hypot(targetDir.x, targetDir.y, targetDir.z) || 1;
  const tx = targetDir.x / len;
  const ty = targetDir.y / len;
  const tz = targetDir.z / len;

  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  for (let iter = 0; iter < 12; iter++) {
    const cur = await page.evaluate(() => {
      const ctrl = window.__test_bridge__!.viewportController;
      const cam = ctrl.activeCamera;
      cam.updateMatrixWorld();
      const e = cam.matrixWorld.elements;
      const dx = e[8];
      const dy = e[9];
      const dz = e[10];
      const l = Math.hypot(dx, dy, dz) || 1;
      return { x: dx / l, y: dy / l, z: dz / l };
    });

    const dot = cur.x * tx + cur.y * ty + cur.z * tz;
    if (dot > 0.998) break;

    const curYaw = Math.atan2(cur.x, cur.z);
    const tgtYaw = Math.atan2(tx, tz);
    let dYaw = tgtYaw - curYaw;
    while (dYaw > Math.PI) dYaw -= 2 * Math.PI;
    while (dYaw < -Math.PI) dYaw += 2 * Math.PI;

    const curPitch = Math.asin(Math.max(-1, Math.min(1, cur.y)));
    const tgtPitch = Math.asin(Math.max(-1, Math.min(1, ty)));
    const dPitch = tgtPitch - curPitch;

    const dragX = Math.max(-180, Math.min(180, -dYaw * 210));
    const dragY = Math.max(-140, Math.min(140, dPitch * 210));

    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(cx + dragX, cy + dragY, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await waitForCameraStable(page);
  }
}

async function panWorldToCenterUI(page: Page, wx: number, wy: number, wz: number): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  for (let i = 0; i < 2; i++) {
    const scr = await page.evaluate(
      ({ x, y, z, bx, by, bw, bh }) => {
        const cam = window.__test_bridge__!.viewportController.activeCamera;
        cam.updateMatrixWorld();
        const v = cam.position.clone().set(x, y, z).project(cam);
        return {
          clientX: bx + ((v.x + 1) / 2) * bw,
          clientY: by + ((1 - v.y) / 2) * bh,
        };
      },
      { x: wx, y: wy, z: wz, bx: box.x, by: box.y, bw: box.width, bh: box.height }
    );
    const dx = cx - scr.clientX;
    const dy = cy - scr.clientY;
    if (Math.hypot(dx, dy) < 25) break;
    const stepX = Math.max(-box.width * 0.35, Math.min(box.width * 0.35, dx));
    const stepY = Math.max(-box.height * 0.35, Math.min(box.height * 0.35, dy));
    await page.keyboard.down('Control');
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(cx + stepX, cy + stepY, { steps: 6 });
    await page.mouse.up({ button: 'middle' });
    await page.keyboard.up('Control');
    await waitForCameraStable(page);
  }
}

async function panSketch2DToCenterUI(page: Page, u: number, v: number): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const scr = await sketch2DToCanvasScreen(page, u, v);
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.keyboard.down('Control');
  await page.mouse.move(scr.clientX, scr.clientY);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(cx, cy, { steps: 6 });
  await page.mouse.up({ button: 'middle' });
  await page.keyboard.up('Control');
  await waitForCameraStable(page);
}

async function zoomInDeepUI(page: Page, steps = 5): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await zoomViewportByWheel(page, 240);
  }
  await waitForCameraStable(page);
}

async function zoomOutUI(page: Page, steps = 3): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await zoomViewportByWheel(page, -240);
  }
  await waitForCameraStable(page);
}

async function drawLineUI(page: Page, p1: Pt2, p2: Pt2): Promise<void> {
  await selectSketchRibbonToolUI(page, '直線');
  await clickSketch2D(page, p1.x, p1.y);
  await clickSketch2D(page, p2.x, p2.y);
  await page.keyboard.press('Escape');
}

async function drawClosedPolylineUI(page: Page, pts: Pt2[]): Promise<void> {
  await selectSketchRibbonToolUI(page, '直線');
  for (const pt of pts) {
    await clickSketch2D(page, pt.x, pt.y);
  }
  await clickSketch2D(page, pts[0].x, pts[0].y);
  await page.keyboard.press('Escape');
}

async function drawThreePointArcUI(
  page: Page,
  startPt: Pt2,
  endPt: Pt2,
  midPt: Pt2
): Promise<void> {
  await selectSketchRibbonToolUI(page, '三點弧', '選擇圓弧類型');
  await clickSketch2D(page, startPt.x, startPt.y);
  await clickSketch2D(page, endPt.x, endPt.y);
  await clickSketch2D(page, midPt.x, midPt.y);
  await page.keyboard.press('Escape');
}

async function drawCircleWithDiameterUI(
  page: Page,
  cx: number,
  cy: number,
  radius: number
): Promise<void> {
  await panSketch2DToCenterUI(page, cx, cy);
  await zoomInDeepUI(page, 4);
  await selectSketchRibbonToolUI(page, '圓形');
  await clickSketch2D(page, cx, cy);
  await clickSketch2D(page, cx + radius, cy);
  await page.keyboard.press('Escape');
  await placeSmartDimensionUI(
    page,
    [{ x: cx + radius, y: cy }],
    { x: cx + radius * 1.35, y: cy + radius * 0.5 },
    String(radius * 2)
  );
}

async function drawEllipseExactUI(
  page: Page,
  cx: number,
  cy: number,
  majorR: number,
  minorR: number,
  rotationDeg: number
): Promise<void> {
  await panSketch2DToCenterUI(page, cx, cy);
  await zoomInDeepUI(page, 4);
  await selectSketchRibbonToolUI(page, '橢圓');
  await clickSketch2D(page, cx, cy);
  await clickSketch2D(page, cx, cy + majorR);
  await clickSketch2D(page, cx + minorR, cy);
  await page.keyboard.press('Escape');

  // 選取剛畫好的橢圓，於 EllipsePropertyPanel 精確設定參數
  await clickSketch2D(page, cx + minorR, cy);
  const leftDock = page.locator('aside').first();
  await expect(leftDock.getByLabel('中心 X')).toBeVisible({ timeout: 3000 });
  await leftDock.getByLabel('中心 X').fill(cx.toFixed(4));
  await leftDock.getByLabel('中心 Y').fill(cy.toFixed(4));
  await leftDock.getByLabel('長半徑 A').fill(String(majorR));
  await leftDock.getByLabel('短半徑 B').fill(String(minorR));
  await leftDock.getByLabel('長軸旋轉角').fill(String(rotationDeg));
  await leftDock.getByRole('button', { name: '確認套用' }).click();
}

/** 唯讀掃描目前實體邊線中點，以便執行無遮蔽 clickWorld3D */
async function findMeshEdgesNearUI(
  page: Page,
  filterFnSource: string
): Promise<Array<{ x: number; y: number; z: number }>> {
  return await page.evaluate((fnStr) => {
    const fn = new Function('pts', `return (${fnStr})(pts);`) as (
      pts: Array<{ x: number; y: number; z: number }>
    ) => boolean;
    const bridge = window.__test_bridge__!;
    const cadState = bridge.useCadStore.getState();
    const doc = cadState.document;
    const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
    const tipId = body?.tipFeatureId ?? null;
    const hasTip =
      Boolean(tipId) &&
      cadState.meshPayloads.some((p) => p.featureId === tipId && p.edgePositions.length > 0);
    const payloads = hasTip
      ? cadState.meshPayloads.filter((p) => p.featureId === tipId && p.edgePositions.length > 0)
      : cadState.meshPayloads.filter((p) => p.edgePositions.length > 0);
    const results: Array<{ x: number; y: number; z: number }> = [];
    for (const p of payloads) {
      if (!p.edgeRanges) continue;
      for (const r of p.edgeRanges) {
        const pts: Array<{ x: number; y: number; z: number }> = [];
        for (let s = r.first; s < r.first + r.count; s++) {
          const base = s * 6;
          pts.push({
            x: p.edgePositions[base],
            y: p.edgePositions[base + 1],
            z: p.edgePositions[base + 2],
          });
        }
        if (r.count > 0) {
          const lastBase = (r.first + r.count - 1) * 6 + 3;
          pts.push({
            x: p.edgePositions[lastBase],
            y: p.edgePositions[lastBase + 1],
            z: p.edgePositions[lastBase + 2],
          });
        }
        if (pts.length >= 2 && fn(pts)) {
          const mid = pts[Math.floor(pts.length / 2)];
          results.push(mid);
        }
      }
    }
    return results;
  }, filterFnSource);
}

test.describe('15200-1060301 3/3 蓮蓬頭柄 — 階段二全 UI 建模與雙重 STEP 驗收', () => {
  test('100% 全 UI 建構 Stage 1 -> Stage 2 -> Stage 3 並通過雙重 STEP 驗收閘門', async ({
    page,
  }) => {
    test.setTimeout(600000);
    page.setDefaultTimeout(20000);
    const errorMonitor = attachCadErrorMonitor(page);

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });
    await waitForCadAndSolverIdle(page, 30000);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 0. 前置唯讀量測標準檔
    const truth1 = await measureGroundTruthStepNode(path.resolve(process.cwd(), 'e2e/fixtures/301-3-1.stp'));
    const truth2 = await measureGroundTruthStepNode(path.resolve(process.cwd(), 'e2e/fixtures/301-3-2.stp'));
    const truth3 = await measureGroundTruthStepNode(path.resolve(process.cwd(), 'e2e/fixtures/301-3-3.stp'));
    expect(truth3.report.solids).toBe(1);

    // =========================================================================
    // Stage 1: 建立基準面 + 2 導引線草圖 + 5 截面草圖 + 導引線放樣 (LOFT)
    // =========================================================================
    // 基準面4: BottomPlane (上基準面 -115)
    await createDatumPlaneOffsetUI(page, 'plane-top', 115, true);
    // 基準面5: Plane5Deg_Origin (上基準面繞 Z 軸 +5°) -> 基準面6: Plane5Deg (OFFSET -50.06635139)
    await createDatumPlaneAngleUI(page, 'plane-top', 'axis-z', 5, false);
    const d5 = 740 * Math.sin(5 * DEG) - 115 * Math.cos(5 * DEG); // -50.06635139...
    await createDatumPlaneOffsetUI(page, '基準面5', Math.abs(d5), d5 < 0);
    // 基準面7: Plane9Deg_Origin (上基準面繞 Z 軸 +9°) -> 基準面8: Plane9Deg (OFFSET +2.17739303)
    await createDatumPlaneAngleUI(page, 'plane-top', 'axis-z', 9, false);
    const d9 = 740 * Math.sin(9 * DEG) - 115 * Math.cos(9 * DEG); // +2.17739303...
    await createDatumPlaneOffsetUI(page, '基準面7', Math.abs(d9), d9 < 0);
    // 基準面9: Plane15Deg (右基準面繞 Z 軸 +15°)
    await createDatumPlaneAngleUI(page, 'plane-right', 'axis-z', 15, false);

    // 草圖1: GuideBack (前基準面)
    const a15 = 15 * DEG;
    const rBackTrans = 48300 / 1180;
    const cBackTrans = { x: 0, y: 95 - rBackTrans };
    const angBackTang = Math.atan2(cBackTrans.y - -115, cBackTrans.x - -740);
    const ptOnArc = (cx: number, cy: number, r: number, ang: number): Pt2 => ({
      x: cx + r * Math.cos(ang),
      y: cy + r * Math.sin(ang),
    });

    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, 10, -10);
    await zoomOutUI(page, 2);
    await drawThreePointArcUI(
      page,
      ptOnArc(-740, -115, 800, 0),
      ptOnArc(-740, -115, 800, angBackTang),
      ptOnArc(-740, -115, 800, angBackTang * 0.5)
    );
    await drawThreePointArcUI(
      page,
      ptOnArc(cBackTrans.x, cBackTrans.y, rBackTrans, angBackTang),
      { x: 0, y: 95 },
      ptOnArc(cBackTrans.x, cBackTrans.y, rBackTrans, (angBackTang + Math.PI / 2) * 0.5)
    );
    await drawThreePointArcUI(
      page,
      { x: 0, y: 95 },
      ptOnArc(0, 0, 95, Math.PI / 2 + a15),
      ptOnArc(0, 0, 95, Math.PI / 2 + a15 * 0.5)
    );
    await confirmSketchViaUI(page);

    // 草圖2: GuideFront (前基準面)
    const rFrontTrans = 25700 / 1260;
    const cFrontTrans = { x: 0, y: 25 - rFrontTrans };
    const angFrontTang = Math.atan2(cFrontTrans.y - -115, cFrontTrans.x - -740);

    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, 10, -45);
    await zoomOutUI(page, 1);
    await drawThreePointArcUI(
      page,
      ptOnArc(-740, -115, 770, 0),
      ptOnArc(-740, -115, 770, angFrontTang),
      ptOnArc(-740, -115, 770, angFrontTang * 0.5)
    );
    await drawThreePointArcUI(
      page,
      ptOnArc(cFrontTrans.x, cFrontTrans.y, rFrontTrans, angFrontTang),
      { x: 0, y: 25 },
      ptOnArc(cFrontTrans.x, cFrontTrans.y, rFrontTrans, (angFrontTang + Math.PI / 2) * 0.5)
    );
    await panSketch2DToCenterUI(page, -3, 24);
    await zoomInDeepUI(page, 5);
    await drawThreePointArcUI(
      page,
      { x: 0, y: 25 },
      ptOnArc(0, 0, 25, Math.PI / 2 + a15),
      ptOnArc(0, 0, 25, Math.PI / 2 + a15 * 0.5)
    );
    await confirmSketchViaUI(page);

    // 草圖3: Sec1_Bottom30 on 基準面4 (computeOffsetDatumPlane 保留 xDir=(+1,0,0), 故 3D (45,-115,0) -> 2D (45, 0))
    await enterSketchOnPlaneUI(page, '基準面4');
    await drawCircleWithDiameterUI(page, 45, 0, 15);
    await confirmSketchViaUI(page);

    // 草圖4: Sec2_5Deg_36x30 on 基準面6 (computeOffsetDatumPlane 保留 xDir=(+cos5,+sin5,0), 故 center -> 2D (+u5, 0))
    const u5 = 785 - 740 * Math.cos(5 * DEG) - 115 * Math.sin(5 * DEG);
    await enterSketchOnPlaneUI(page, '基準面6');
    await drawEllipseExactUI(page, u5, 0, 18, 15, 90);
    await confirmSketchViaUI(page);

    // 草圖5: Sec3_9Deg on 基準面8 (用 SmartDimension 鎖定圓心距原點 u9 精確距離)
    const u9 = 785 - 740 * Math.cos(9 * DEG) - 115 * Math.sin(9 * DEG);
    await enterSketchOnPlaneUI(page, '基準面8');
    await drawCircleWithDiameterUI(page, u9, 0, 15);
    await zoomOutUI(page, 4);
    await panSketch2DToCenterUI(page, u9 * 0.5, 0);
    await placeSmartDimensionUI(
      page,
      [{ x: 0, y: 0 }, { x: u9, y: 0 }],
      { x: u9 * 0.5, y: 22 },
      u9.toFixed(6)
    );
    await confirmSketchViaUI(page);

    // 草圖6: Sec4_0DegVert70 on 右基準面 (center 0, 60, r=35)
    await enterSketchOnPlaneUI(page, '右基準面');
    await drawCircleWithDiameterUI(page, 0, 60, 35);
    await confirmSketchViaUI(page);

    // 草圖7: Sec5_Head70 on 基準面9 (center 0, -60, r=35)
    await enterSketchOnPlaneUI(page, '基準面9');
    await drawCircleWithDiameterUI(page, 0, -60, 35);
    await confirmSketchViaUI(page);

    // 放樣填料 (LOFT): 移除前 2 條導引線草圖，保留草圖3..7，再加入導引線 草圖1, 草圖2
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '放樣填料', exact: true }).click();
    await expect(leftDock).toContainText(/放樣填料/);

    // 前兩列會是 草圖1 和 草圖2，依序點擊「移除截面 1」兩次
    await leftDock.getByRole('button', { name: '移除截面 1' }).click();
    await leftDock.getByRole('button', { name: '移除截面 1' }).click();
    await expect(leftDock.locator('[data-testid="loft-section-row-0"]')).toContainText('草圖3');
    await expect(leftDock.locator('[data-testid="loft-section-row-4"]')).toContainText('草圖7');

    // 加入兩條導引線 (草圖1, 草圖2)
    const guidePicker = leftDock.getByLabel('加入放樣導引線');
    const g1Val = await guidePicker
      .locator('option', { hasText: '[草圖] 草圖1' })
      .getAttribute('value', { timeout: 5000 });
    await guidePicker.selectOption(g1Val!);
    await leftDock.getByRole('button', { name: '新增導引線' }).click();
    const g2Val = await guidePicker
      .locator('option', { hasText: '[草圖] 草圖2' })
      .getAttribute('value', { timeout: 5000 });
    await guidePicker.selectOption(g2Val!);
    await leftDock.getByRole('button', { name: '新增導引線' }).click();
    await expect(leftDock).toContainText('2 條導引');

    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    const s1Health = await getSolidHealthSnapshot(page);
    expect(s1Health.featureErrors).toEqual({});
    const s1VolErr = Math.abs(s1Health.volume - truth1.volume) / truth1.volume;
    console.log(`[STAGE_1] vol=${s1Health.volume.toFixed(1)}, truth=${truth1.volume.toFixed(1)}, err=${(s1VolErr * 100).toFixed(3)}%`);
    expect(s1VolErr).toBeLessThanOrEqual(0.02);

    // =========================================================================
    // Stage 2: Ø63×3 Cut + OffsetSurface 5mm + Ø58 UP_TO_SURFACE
    // =========================================================================
    // 2.1 Ø63×3 頭部階梯除料 (基準面9: normal=(cos15, sin15, 0) 朝內，無需反轉)
    await enterSketchOnPlaneUI(page, '基準面9');
    await drawCircleWithDiameterUI(page, 0, -60, 31.5);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.locator('input[placeholder*="10"]').first().fill('3');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 45000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 2.2 外曲面 5 mm 向內偏移 (SURFACE_OFFSET)
    await setDatumVisibilityUI(page, false);
    await orbitToTargetDirUI(page, { x: 0.4, y: 0.15, z: 0.9 });
    await zoomToFitUI(page);
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '偏移/複製', exact: true }).click();
    const outerPt = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const cad = bridge.useCadStore.getState();
      const body = cad.document?.bodies[0];
      const tipId = body?.tipFeatureId;
      const p = cad.meshPayloads.find((m) => m.featureId === tipId && m.facePositions.length > 0);
      if (!p) return { x: 0, y: 60, z: 35 };
      let best = { x: 0, y: 60, z: 35 };
      let bestZ = -Infinity;
      for (let i = 0; i < p.faceIndices.length; i += 3) {
        const i0 = p.faceIndices[i] * 3;
        const i1 = p.faceIndices[i + 1] * 3;
        const i2 = p.faceIndices[i + 2] * 3;
        const cx = (p.facePositions[i0] + p.facePositions[i1] + p.facePositions[i2]) / 3;
        const cy = (p.facePositions[i0 + 1] + p.facePositions[i1 + 1] + p.facePositions[i2 + 1]) / 3;
        const cz = (p.facePositions[i0 + 2] + p.facePositions[i1 + 2] + p.facePositions[i2 + 2]) / 3;
        if (cy > 40 && cy < 80 && cx > 2 && cz > bestZ) {
          bestZ = cz;
          best = { x: cx, y: cy, z: cz };
        }
      }
      return best;
    });
    await clickWorld3D(page, outerPt.x, outerPt.y, outerPt.z);
    await expect(leftDock).toContainText('目標表面 (1)');
    await leftDock.locator('input[type="text"]').first().fill('5');
    await leftDock.locator('button[title="反轉法向偏移方向"]').click();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 2.3 基準面10 (基準面9 +3mm 朝內) + Ø58 UP_TO_SURFACE
    await setDatumVisibilityUI(page, true);
    await createDatumPlaneOffsetUI(page, '基準面9', 3, false);
    await enterSketchOnPlaneUI(page, '基準面10');
    await drawCircleWithDiameterUI(page, 0, -60, 29);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('UP_TO_SURFACE');
    const surfTargetSel = leftDock.getByTestId('extrude-target-surface-select');
    const offsetOptVal = await surfTargetSel
      .locator('option', { hasText: /偏移曲面/ })
      .first()
      .getAttribute('value', { timeout: 5000 });
    expect(offsetOptVal).toBeTruthy();
    await surfTargetSel.selectOption(offsetOptVal!);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    const s2Health = await getSolidHealthSnapshot(page);
    expect(s2Health.featureErrors).toEqual({});
    const s2VolErr = Math.abs(s2Health.volume - truth2.volume) / truth2.volume;
    console.log(`[STAGE_2] vol=${s2Health.volume.toFixed(1)}, truth=${truth2.volume.toFixed(1)}, err=${(s2VolErr * 100).toFixed(3)}%`);
    expect(s2VolErr).toBeLessThanOrEqual(0.02);

    // =========================================================================
    // Stage 3: Boss + Ø3 孔 + 內腔 R3 + 凸台 R3 + 噴嘴 + Ø12 掃掠除料 + 倒角 + 圓角
    // =========================================================================
    const u15 = { x: Math.cos(a15), y: Math.sin(a15) };
    const v15 = { x: -Math.sin(a15), y: Math.cos(a15) };
    const p15 = { x: -60 * Math.sin(a15), y: 60 * Math.cos(a15) };
    const pt15 = (d: number, r: number): Pt2 => ({
      x: p15.x + d * u15.x + r * v15.x,
      y: p15.y + d * u15.y + r * v15.y,
    });

    // 3.1 中心凸台 (REVOLVE)：embedded cleanly inside 5mm back wall (truth inner max 49.924, outer min 51.723 at r=8.1)
    const dBossBack = 50.8;
    const rBack = 6 + (dBossBack - 6) * Math.tan(0.04550045);
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, p15.x + 25, p15.y + 8);
    await zoomInDeepUI(page, 6);
    await drawClosedPolylineUI(page, [
      pt15(6, 0),
      pt15(6, 6),
      pt15(dBossBack, rBack),
      pt15(dBossBack, 0),
    ]);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉填料', exact: true }).click();
    const bossAxisSel = leftDock.locator('select').nth(1);
    // 找通過 pt15(dBossBack, 0) 到 pt15(6, 0) 的軸線（解析座標並容許 0.5 mm 像素取整誤差）
    const pickLineAxisByEndpoints = async (
      sel: ReturnType<typeof leftDock.locator>,
      pA: Pt2,
      pB: Pt2,
      tol = 0.5
    ): Promise<string | null> => {
      const opts = await sel.locator('option').all();
      const coordRe = /線段:.*?\(([-\d.]+)\s*,\s*([-\d.]+)\s*[➔→]\s*([-\d.]+)\s*,\s*([-\d.]+)\)/;
      let bestVal: string | null = null;
      let bestErr = Infinity;
      for (const opt of opts) {
        const txt = (await opt.textContent()) ?? '';
        const m = coordRe.exec(txt);
        if (!m) continue;
        const x1 = Number(m[1]), y1 = Number(m[2]);
        const x2 = Number(m[3]), y2 = Number(m[4]);
        const dDirect = Math.max(Math.hypot(x1 - pA.x, y1 - pA.y), Math.hypot(x2 - pB.x, y2 - pB.y));
        const dSwap = Math.max(Math.hypot(x1 - pB.x, y1 - pB.y), Math.hypot(x2 - pA.x, y2 - pA.y));
        const err = Math.min(dDirect, dSwap);
        if (err <= tol && err < bestErr) {
          bestErr = err;
          bestVal = await opt.getAttribute('value');
        }
      }
      return bestVal;
    };
    const pickedBossAxis = await pickLineAxisByEndpoints(bossAxisSel, pt15(6, 0), pt15(dBossBack, 0));
    expect(pickedBossAxis).toBeTruthy();
    await bossAxisSel.selectOption(pickedBossAxis!);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 3.2 Ø3 鑽孔 (GROOVE, 118° tip)
    const dTipBase = 47;
    const dTipEnd = dTipBase + 1.5 / Math.tan(59 * DEG);
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, p15.x + 25, p15.y + 8);
    await zoomInDeepUI(page, 6);
    await drawClosedPolylineUI(page, [
      pt15(5.5, 0),
      pt15(5.5, 1.5),
      pt15(dTipBase, 1.5),
      pt15(dTipEnd, 0),
    ]);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉切除', exact: true }).click();
    const holeAxisSel = leftDock.locator('select').nth(1);
    const pickedHoleAxis = await pickLineAxisByEndpoints(holeAxisSel, pt15(5.5, 0), pt15(dTipEnd, 0));
    expect(pickedHoleAxis).toBeTruthy();
    await holeAxisSel.selectOption(pickedHoleAxis!);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 3.3 內腔壁 R3 圓角 + 凸台根部 R3 圓角 (在掃掠切水路前執行！)
    // 先隱藏「偏移曲面1」以免射線誤擊輔助曲面，並關閉基準面顯示
    const treeTabBtn = leftDock.getByRole('button', { name: '特徵樹', exact: true });
    if (await treeTabBtn.isVisible()) await treeTabBtn.click();
    const offsetRow = leftDock.locator('div.group', { hasText: '偏移曲面1' }).first();
    await offsetRow.hover();
    const hideOffsetBtn = offsetRow.locator('button[title="隱藏特徵"]');
    if (await hideOffsetBtn.isVisible()) {
      await hideOffsetBtn.click();
      await waitForCadAndSolverIdle(page, 15000);
    }

    await setDatumVisibilityUI(page, false);

    // 尋找 Ø58 內腔底緣 (r ~ 29 from axis, d ~ 8..60, 非直線接縫 pts.length >= 4)
    const cavEdges = await page.evaluate(
      ({ a15Val, px, py }) => {
        const bridge = window.__test_bridge__!;
        const cadState = bridge.useCadStore.getState();
        const doc = cadState.document;
        const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
        const tipId = body?.tipFeatureId ?? null;
        const p = cadState.meshPayloads.find(
          (m) => m.featureId === tipId && m.edgePositions.length > 0
        );
        if (!p || !p.edgeRanges) return [];
        const ux = Math.cos(a15Val);
        const uy = Math.sin(a15Val);
        const out: Array<{
          featureId: string;
          localIndex: number;
          pts: Array<{ x: number; y: number; z: number }>;
        }> = [];
        for (const r of p.edgeRanges) {
          const pts: Array<{ x: number; y: number; z: number }> = [];
          for (let s = r.first; s < r.first + r.count; s++) {
            const base = s * 6;
            pts.push({
              x: p.edgePositions[base],
              y: p.edgePositions[base + 1],
              z: p.edgePositions[base + 2],
            });
          }
          if (r.count > 0) {
            const lastBase = (r.first + r.count - 1) * 6 + 3;
            pts.push({
              x: p.edgePositions[lastBase],
              y: p.edgePositions[lastBase + 1],
              z: p.edgePositions[lastBase + 2],
            });
          }
          if (pts.length < 4) continue;
          const ok = pts.every((pt) => {
            const dx = pt.x - px;
            const dy = pt.y - py;
            const d = dx * ux + dy * uy;
            const rad = Math.hypot(dx - d * ux, dy - d * uy, pt.z);
            return d > 8 && d < 60 && Math.abs(rad - 29) < 0.8;
          });
          if (!ok) continue;
          const sampleIndices = [0.5, 0.35, 0.65, 0.25, 0.75, 0.18, 0.82].map((f) =>
            Math.min(pts.length - 1, Math.floor(f * pts.length))
          );
          out.push({
            featureId: p.featureId,
            localIndex: r.id,
            pts: sampleIndices.map((si) => pts[si]),
          });
        }
        return out;
      },
      { a15Val: a15, px: p15.x, py: p15.y }
    );
    expect(cavEdges.length).toBeGreaterThanOrEqual(1);

    // 依 Playbook §5.1：先開啟圓角面板再調整視角，避免 EDGE 模式重置鏡頭
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    const tanCb1 = leftDock.getByLabel(/相切傳播/);
    if (await tanCb1.isVisible()) await tanCb1.uncheck();

    const ux15 = Math.cos(a15);
    const uy15 = Math.sin(a15);
    for (const ce of cavEdges) {
      const p0 = ce.pts[0];
      const dx0 = p0.x - p15.x;
      const dy0 = p0.y - p15.y;
      const d0 = dx0 * ux15 + dy0 * uy15;
      const rx0 = dx0 - d0 * ux15;
      const ry0 = dy0 - d0 * uy15;
      const rz0 = p0.z;
      const rLen = Math.hypot(rx0, ry0, rz0) || 1;
      const rUnit = { x: rx0 / rLen, y: ry0 / rLen, z: rz0 / rLen };
      // tUnit = u × rUnit，沿切向微偏以繞過中央凸台遮擋
      const tx0 = -uy15 * rUnit.z;
      const ty0 = ux15 * rUnit.z;
      const tz0 = ux15 * rUnit.y - uy15 * rUnit.x;
      const tLen = Math.hypot(tx0, ty0, tz0) || 1;
      const tUnit = { x: tx0 / tLen, y: ty0 / tLen, z: tz0 / tLen };
      const cavViewDirs = [
        { x: -0.95 * ux15 - 0.25 * rUnit.x + 0.20 * tUnit.x, y: -0.95 * uy15 - 0.25 * rUnit.y + 0.20 * tUnit.y, z: -0.25 * rUnit.z + 0.20 * tUnit.z },
        { x: -0.95 * ux15 - 0.25 * rUnit.x - 0.20 * tUnit.x, y: -0.95 * uy15 - 0.25 * rUnit.y - 0.20 * tUnit.y, z: -0.25 * rUnit.z - 0.20 * tUnit.z },
        { x: -0.96 * ux15 - 0.28 * rUnit.x, y: -0.96 * uy15 - 0.28 * rUnit.y, z: -0.28 * rUnit.z },
        { x: -0.92 * ux15 - 0.20 * rUnit.x + 0.34 * tUnit.x, y: -0.92 * uy15 - 0.20 * rUnit.y + 0.34 * tUnit.y, z: -0.20 * rUnit.z + 0.34 * tUnit.z },
        { x: -0.92 * ux15 - 0.20 * rUnit.x - 0.34 * tUnit.x, y: -0.92 * uy15 - 0.20 * rUnit.y - 0.34 * tUnit.y, z: -0.20 * rUnit.z - 0.34 * tUnit.z },
        { x: -ux15, y: -uy15, z: 0.06 },
      ];
      let picked = false;
      for (const vd of cavViewDirs) {
        if (picked) break;
        await orbitToTargetDirUI(page, vd);
        await zoomToFitUI(page);
        await panWorldToCenterUI(page, ce.pts[0].x, ce.pts[0].y, ce.pts[0].z);
        await zoomInDeepUI(page, 2);
        for (const pt of ce.pts) {
          const before = await page.evaluate(() =>
            window.__test_bridge__!.useCadStore
              .getState()
              .selectedSubShapes.map((s) => `${s.subType}:${s.sourceFeatureId}:${s.localIndex}`)
          );
          await clickWorld3D(page, pt.x, pt.y, pt.z);
          const check = await page.evaluate(
            ({ fid, idx, prev }) => {
              const prevSet = new Set(prev);
              const cur = window.__test_bridge__!.useCadStore.getState().selectedSubShapes;
              const hit = cur.some(
                (s) => s.subType === 'EDGE' && s.sourceFeatureId === fid && s.localIndex === idx
              );
              const added = cur
                .filter((s) => !prevSet.has(`${s.subType}:${s.sourceFeatureId}:${s.localIndex}`))
                .map((s) => s.localIndex);
              return { hit, added };
            },
            { fid: ce.featureId, idx: ce.localIndex, prev: before }
          );
          if (check.hit) {
            picked = true;
            break;
          }
          // 若誤擊鄰近邊線（如 Ø58 外緣圓），先點擊清除該誤選邊線再試下一點
          for (const badIdx of check.added) {
            const rm = leftDock
              .locator('div.group')
              .filter({ hasText: `邊線 <${badIdx}>` })
              .locator('button[title="移除此項目"]')
              .first();
            if (await rm.isVisible().catch(() => false)) {
              await rm.click();
              await page.waitForTimeout(40);
            }
          }
        }
      }
      expect(picked, `無法精準選中內腔底緣邊線 <${ce.localIndex}>`).toBe(true);
    }
    await expect(leftDock).toContainText(`${cavEdges.length} 項已選取`);
    await leftDock.locator('input[type="text"]').first().fill('3');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 3.4 凸台根部 R3 圓角 (r ~ 5.8..10.5, d ~ 30..56, 非直線接縫 pts.length >= 3)
    const bossEdges = await page.evaluate(
      ({ a15Val, px, py }) => {
        const cad = window.__test_bridge__!.useCadStore.getState();
        const tip = cad.document?.bodies[0]?.tipFeatureId;
        const p = cad.meshPayloads.find((m) => m.featureId === tip);
        if (!p || !p.edgeRanges || !p.edgePositions) return [];
        const ux = Math.cos(a15Val);
        const uy = Math.sin(a15Val);
        const out: Array<{ featureId: string; localIndex: number; pts: Array<{ x: number; y: number; z: number }> }> = [];
        for (const r of p.edgeRanges) {
          if (r.count < 3) continue;
          const pts: Array<{ x: number; y: number; z: number }> = [];
          let ok = true;
          for (let i = 0; i < r.count; i++) {
            const b = (r.first + i) * 6;
            const x = p.edgePositions[b];
            const y = p.edgePositions[b + 1];
            const z = p.edgePositions[b + 2];
            const dx = x - px;
            const dy = y - py;
            const d = dx * ux + dy * uy;
            const rad = Math.hypot(dx - d * ux, dy - d * uy, z);
            if (!(d > 30 && d < 56 && rad > 5.8 && rad < 10.5)) {
              ok = false;
              break;
            }
            pts.push({ x, y, z });
          }
          if (!ok || pts.length < 3) continue;
          const sampleCount = Math.min(8, pts.length);
          const sampleIndices: number[] = [];
          for (let k = 0; k < sampleCount; k++) {
            sampleIndices.push(Math.floor((k * (pts.length - 1)) / Math.max(1, sampleCount - 1)));
          }
          out.push({
            featureId: p.featureId,
            localIndex: r.id,
            pts: sampleIndices.map((si) => pts[si]),
          });
        }
        return out;
      },
      { a15Val: a15, px: p15.x, py: p15.y }
    );
    expect(bossEdges.length).toBeGreaterThanOrEqual(1);

    await header.getByRole('button', { name: '圓角', exact: true }).click();
    const tanCb2 = leftDock.getByLabel(/相切傳播/);
    if (await tanCb2.isVisible()) await tanCb2.uncheck();

    const bossViewDirs = [
      { x: -0.95 * ux15, y: -0.95 * uy15, z: 0.25 },
      { x: -0.95 * ux15, y: -0.95 * uy15, z: -0.25 },
      { x: -0.92 * ux15, y: -0.92 * uy15 + 0.22, z: 0.28 },
      { x: -0.92 * ux15, y: -0.92 * uy15 - 0.22, z: -0.28 },
      { x: -0.96 * ux15, y: -0.96 * uy15, z: 0.06 },
      { x: -0.96 * ux15, y: -0.96 * uy15, z: -0.06 },
    ];
    for (const be of bossEdges) {
      let picked = false;
      for (const vd of bossViewDirs) {
        if (picked) break;
        await orbitToTargetDirUI(page, vd);
        await zoomToFitUI(page);
        await panWorldToCenterUI(page, be.pts[0].x, be.pts[0].y, be.pts[0].z);
        await zoomInDeepUI(page, 2);
        for (const pt of be.pts) {
          const before = await page.evaluate(() =>
            window.__test_bridge__!.useCadStore
              .getState()
              .selectedSubShapes.map((s) => `${s.subType}:${s.sourceFeatureId}:${s.localIndex}`)
          );
          await clickWorld3D(page, pt.x, pt.y, pt.z);
          const check = await page.evaluate(
            ({ fid, idx, prev }) => {
              const prevSet = new Set(prev);
              const cur = window.__test_bridge__!.useCadStore.getState().selectedSubShapes;
              const hit = cur.some(
                (s) => s.subType === 'EDGE' && s.sourceFeatureId === fid && s.localIndex === idx
              );
              const added = cur
                .filter((s) => !prevSet.has(`${s.subType}:${s.sourceFeatureId}:${s.localIndex}`))
                .map((s) => s.localIndex);
              return { hit, added };
            },
            { fid: be.featureId, idx: be.localIndex, prev: before }
          );
          if (check.hit) {
            picked = true;
            break;
          }
          for (const badIdx of check.added) {
            const rm = leftDock
              .locator('div.group')
              .filter({ hasText: `邊線 <${badIdx}>` })
              .locator('button[title="移除此項目"]')
              .first();
            if (await rm.isVisible().catch(() => false)) {
              await rm.click();
              await page.waitForTimeout(40);
            }
          }
        }
      }
      expect(picked, `無法精準選中凸台根部邊線 <${be.localIndex}>`).toBe(true);
    }
    await expect(leftDock).not.toContainText('0 項已選取');
    await leftDock.locator('input[type="text"]').first().fill('3');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 3.5 底部噴嘴 (REVOLVE, solid profile overlapping 1 mm into handle)
    await setDatumVisibilityUI(page, true);
    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, 49, -121);
    await zoomInDeepUI(page, 6);
    await drawClosedPolylineUI(page, [
      { x: 45, y: -114 },
      { x: 53.75, y: -114 },
      { x: 53.75, y: -116.5 },
      { x: 55, y: -116.5 },
      { x: 55, y: -128 },
      { x: 45, y: -128 },
    ]);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉填料', exact: true }).click();
    const nozAxisSel = leftDock.locator('select').nth(1);
    const nozAxisVal = await nozAxisSel
      .locator('option', { hasText: /線段:.*45\.0,-128\.0.*45\.0,-114\.0/ })
      .first()
      .getAttribute('value');
    expect(nozAxisVal).toBeTruthy();
    await nozAxisSel.selectOption(nozAxisVal!);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 3.6 Ø12 切線掃掠除料 (SWEEP SUBTRACT; computeOffsetDatumPlane 保留父面 xDir=(+1,0,0), 故 3D (45,-129,0) -> 2D (45, 0))
    await createDatumPlaneOffsetUI(page, 'plane-top', 129, true);
    await enterSketchOnPlaneUI(page, '基準面11');
    await drawCircleWithDiameterUI(page, 45, 0, 6);
    await confirmSketchViaUI(page);

    await enterSketchOnPlaneUI(page, '前基準面');
    await panSketch2DToCenterUI(page, 38, -40);
    await zoomOutUI(page, 2);
    await drawLineUI(page, { x: 45, y: -129 }, { x: 45, y: -115 });
    await drawThreePointArcUI(
      page,
      ptOnArc(-740, -115, 785, 0),
      ptOnArc(-740, -115, 785, 12.1 * DEG),
      ptOnArc(-740, -115, 785, 6.05 * DEG)
    );
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '掃掠填料', exact: true }).click();
    await leftDock.getByRole('button', { name: '掃掠除料 (Cut)' }).click();
    const profSel = leftDock.getByLabel('輪廓截面草圖');
    const swProfVal = await profSel
      .locator('option', { hasText: '草圖13' })
      .first()
      .getAttribute('value', { timeout: 5000 });
    await profSel.selectOption(swProfVal!);
    const pathSel = leftDock.getByLabel('掃掠路徑草圖');
    const swPathVal = await pathSel
      .locator('option', { hasText: '草圖14' })
      .first()
      .getAttribute('value', { timeout: 5000 });
    await pathSel.selectOption(swPathVal!);
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 3.7 噴嘴底緣 1×45° 倒角 (CHAMFER y=-128, r=10)
    await setDatumVisibilityUI(page, false);
    const chamferEdges = await page.evaluate(() => {
      const cad = window.__test_bridge__!.useCadStore.getState();
      const tip = cad.document?.bodies[0]?.tipFeatureId;
      const p = cad.meshPayloads.find((m) => m.featureId === tip);
      if (!p || !p.edgeRanges || !p.edgePositions) return [];
      const out: Array<{ featureId: string; localIndex: number; pts: Array<{ x: number; y: number; z: number }> }> = [];
      for (const r of p.edgeRanges) {
        if (r.count < 3) continue;
        const pts: Array<{ x: number; y: number; z: number }> = [];
        let ok = true;
        for (let i = 0; i < r.count; i++) {
          const b = (r.first + i) * 6;
          const x = p.edgePositions[b];
          const y = p.edgePositions[b + 1];
          const z = p.edgePositions[b + 2];
          const rad = Math.hypot(x - 45, z);
          if (!(Math.abs(y - -128) < 0.3 && Math.abs(rad - 10) < 0.3)) {
            ok = false;
            break;
          }
          pts.push({ x, y, z });
        }
        if (!ok || pts.length < 3) continue;
        const sampleCount = Math.min(8, pts.length);
        const sampleIndices: number[] = [];
        for (let k = 0; k < sampleCount; k++) {
          sampleIndices.push(Math.floor((k * (pts.length - 1)) / Math.max(1, sampleCount - 1)));
        }
        out.push({ featureId: p.featureId, localIndex: r.id, pts: sampleIndices.map((si) => pts[si]) });
      }
      return out;
    });
    expect(chamferEdges.length).toBeGreaterThanOrEqual(1);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '倒角', exact: true }).click();
    const bottomEdgeViewDirs = [
      { x: 0.35, y: -0.82, z: 0.45 },
      { x: -0.35, y: -0.82, z: 0.45 },
      { x: 0.35, y: -0.65, z: 0.65 },
      { x: 0.0, y: -0.95, z: 0.3 },
    ];
    for (const ce of chamferEdges) {
      let picked = false;
      for (const vd of bottomEdgeViewDirs) {
        if (picked) break;
        await orbitToTargetDirUI(page, vd);
        await zoomToFitUI(page);
        await panWorldToCenterUI(page, ce.pts[0].x, ce.pts[0].y, ce.pts[0].z);
        await zoomInDeepUI(page, 2);
        for (const pt of ce.pts) {
          const before = await page.evaluate(() =>
            window.__test_bridge__!.useCadStore
              .getState()
              .selectedSubShapes.map((s) => `${s.subType}:${s.sourceFeatureId}:${s.localIndex}`)
          );
          await clickWorld3D(page, pt.x, pt.y, pt.z);
          const check = await page.evaluate(
            ({ fid, idx, prev }) => {
              const prevSet = new Set(prev);
              const cur = window.__test_bridge__!.useCadStore.getState().selectedSubShapes;
              const hit = cur.some(
                (s) => s.subType === 'EDGE' && s.sourceFeatureId === fid && s.localIndex === idx
              );
              const added = cur
                .filter((s) => !prevSet.has(`${s.subType}:${s.sourceFeatureId}:${s.localIndex}`))
                .map((s) => s.localIndex);
              return { hit, added };
            },
            { fid: ce.featureId, idx: ce.localIndex, prev: before }
          );
          if (check.hit) {
            picked = true;
            break;
          }
          for (const badIdx of check.added) {
            const rm = leftDock
              .locator('div.group')
              .filter({ hasText: `邊線 <${badIdx}>` })
              .locator('button[title="移除此項目"]')
              .first();
            if (await rm.isVisible().catch(() => false)) {
              await rm.click();
              await page.waitForTimeout(40);
            }
          }
        }
      }
      expect(picked, `無法精準選中倒角底緣邊線 <${ce.localIndex}>`).toBe(true);
    }
    await expect(leftDock).not.toContainText('0 項已選取');
    await leftDock.locator('input[type="text"]').first().fill('1');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 3.8 握柄底緣 R1 圓角 (FILLET y=-115, r=15)
    const r1Edges = await page.evaluate(() => {
      const cad = window.__test_bridge__!.useCadStore.getState();
      const tip = cad.document?.bodies[0]?.tipFeatureId;
      const p = cad.meshPayloads.find((m) => m.featureId === tip);
      if (!p || !p.edgeRanges || !p.edgePositions) return [];
      const out: Array<{ featureId: string; localIndex: number; pts: Array<{ x: number; y: number; z: number }> }> = [];
      for (const r of p.edgeRanges) {
        if (r.count < 3) continue;
        const pts: Array<{ x: number; y: number; z: number }> = [];
        let ok = true;
        for (let i = 0; i < r.count; i++) {
          const b = (r.first + i) * 6;
          const x = p.edgePositions[b];
          const y = p.edgePositions[b + 1];
          const z = p.edgePositions[b + 2];
          const rad = Math.hypot(x - 45, z);
          if (!(Math.abs(y - -115) < 0.3 && Math.abs(rad - 15) < 0.3)) {
            ok = false;
            break;
          }
          pts.push({ x, y, z });
        }
        if (!ok || pts.length < 3) continue;
        const sampleCount = Math.min(8, pts.length);
        const sampleIndices: number[] = [];
        for (let k = 0; k < sampleCount; k++) {
          sampleIndices.push(Math.floor((k * (pts.length - 1)) / Math.max(1, sampleCount - 1)));
        }
        out.push({ featureId: p.featureId, localIndex: r.id, pts: sampleIndices.map((si) => pts[si]) });
      }
      return out;
    });
    expect(r1Edges.length).toBeGreaterThanOrEqual(1);

    await header.getByRole('button', { name: '圓角', exact: true }).click();
    const tanCbR1 = leftDock.getByLabel(/相切傳播/);
    if (await tanCbR1.isVisible()) await tanCbR1.uncheck();
    for (const re of r1Edges) {
      let picked = false;
      for (const vd of bottomEdgeViewDirs) {
        if (picked) break;
        await orbitToTargetDirUI(page, vd);
        await zoomToFitUI(page);
        await panWorldToCenterUI(page, re.pts[0].x, re.pts[0].y, re.pts[0].z);
        await zoomInDeepUI(page, 2);
        for (const pt of re.pts) {
          const before = await page.evaluate(() =>
            window.__test_bridge__!.useCadStore
              .getState()
              .selectedSubShapes.map((s) => `${s.subType}:${s.sourceFeatureId}:${s.localIndex}`)
          );
          await clickWorld3D(page, pt.x, pt.y, pt.z);
          const check = await page.evaluate(
            ({ fid, idx, prev }) => {
              const prevSet = new Set(prev);
              const cur = window.__test_bridge__!.useCadStore.getState().selectedSubShapes;
              const hit = cur.some(
                (s) => s.subType === 'EDGE' && s.sourceFeatureId === fid && s.localIndex === idx
              );
              const added = cur
                .filter((s) => !prevSet.has(`${s.subType}:${s.sourceFeatureId}:${s.localIndex}`))
                .map((s) => s.localIndex);
              return { hit, added };
            },
            { fid: re.featureId, idx: re.localIndex, prev: before }
          );
          if (check.hit) {
            picked = true;
            break;
          }
          for (const badIdx of check.added) {
            const rm = leftDock
              .locator('div.group')
              .filter({ hasText: `邊線 <${badIdx}>` })
              .locator('button[title="移除此項目"]')
              .first();
            if (await rm.isVisible().catch(() => false)) {
              await rm.click();
              await page.waitForTimeout(40);
            }
          }
        }
      }
      expect(picked, `無法精準選中握柄底緣邊線 <${re.localIndex}>`).toBe(true);
    }
    await expect(leftDock).not.toContainText('0 項已選取');
    await leftDock.locator('input[type="text"]').first().fill('1');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 60000);

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    const finalHealth = await getSolidHealthSnapshot(page);
    console.log(
      `[FINAL_VOLUME] ui=${finalHealth.volume.toFixed(2)}, truth=${truth3.volume.toFixed(2)}, relErr=${(((finalHealth.volume - truth3.volume) / truth3.volume) * 100).toFixed(3)}%`
    );
    expect(finalHealth.featureErrors).toEqual({});
    expect(Math.abs(finalHealth.volume - truth3.volume) / truth3.volume).toBeLessThanOrEqual(0.02);

    const exported = await exportStepViaUI(page, 'exam-301-3-shower-head-ui');
    const stepReport = inspectStepFileContent(exported.content);
    console.log(
      '[GATE1_STEP_COUNTS]',
      JSON.stringify({
        ui: {
          solids: stepReport.solids,
          faces: stepReport.faces,
          planes: stepReport.planes,
          cyl: stepReport.cylindricalSurfaces,
          cone: stepReport.conicalSurfaces,
          torus: stepReport.toroidalSurfaces,
          rev: stepReport.surfaceOfRevolution,
          bspline: stepReport.bsplineSurfaces,
        },
        truth: {
          solids: truth3.report.solids,
          faces: truth3.report.faces,
          planes: truth3.report.planes,
          cyl: truth3.report.cylindricalSurfaces,
          cone: truth3.report.conicalSurfaces,
          torus: truth3.report.toroidalSurfaces,
          rev: truth3.report.surfaceOfRevolution,
          bspline: truth3.report.bsplineSurfaces,
        },
      })
    );
    expect(stepReport.solids).toBe(1);
    expect(stepReport.faces).toBe(truth3.report.faces);

    const sortedSpansOf = (
      bb: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } } | null
    ) => {
      if (!bb) throw new Error('boundingBox is null');
      return [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z].sort((a, b) => b - a);
    };
    const uiMeshSpans = sortedSpansOf(finalHealth.boundingBox);
    const exportedExactSpans = await measureStepExactMeshSpansNode(exported.filePath);
    const truthExactSpans = await measureStepExactMeshSpansNode(
      path.resolve(process.cwd(), 'e2e/fixtures/301-3-3.stp')
    );
    console.log(
      '[BBOX_SPANS_EXACT]',
      'ui=',
      exportedExactSpans.map((v) => v.toFixed(3)),
      'truth=',
      truthExactSpans.map((v) => v.toFixed(3))
    );
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(exportedExactSpans[i] - truthExactSpans[i])).toBeLessThanOrEqual(0.5);
    }

    // Gate 2: 匯出 -> 開新檔 -> 重讀往返閉環驗證
    await createNewDocumentUI(page);
    await waitForCadAndSolverIdle(page, 30000);
    const emptyHealth = await getSolidHealthSnapshot(page);
    expect(emptyHealth.payloadCount).toBe(0);

    await header.getByRole('button', { name: '開啟', exact: true }).click();
    const reOpenDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    await expect(reOpenDialog).toBeVisible();
    await reOpenDialog.locator('input[type="file"]').setInputFiles(exported.filePath);
    await reOpenDialog.locator('button:has-text("確認開啟 (Open)")').click();
    await expect(reOpenDialog).toBeHidden({ timeout: 60000 });
    await waitForCadAndSolverIdle(page, 60000);

    const reimportedHealth = await getSolidHealthSnapshot(page);
    expect(reimportedHealth.payloadCount).toBeGreaterThan(0);
    const reimportedSpans = sortedSpansOf(reimportedHealth.boundingBox);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(reimportedSpans[i] - uiMeshSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(Math.abs(reimportedHealth.volume - truth3.volume) / truth3.volume).toBeLessThanOrEqual(
      0.02
    );
    await setStandardViewUI(page, 'ISOMETRIC');
    await saveStepScreenshot(page, 'exam-301-3-step5-reimported.png', SCREENSHOT_DIR);

    await errorMonitor.assertClean();
  });
});
