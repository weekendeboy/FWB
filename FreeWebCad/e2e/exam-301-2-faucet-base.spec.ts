/**
 * 15200-1060301 2/3 (水龍頭底座) 100% 全 UI 操作模擬 Playwright E2E 測試
 * File: FreeWebCad/e2e/exam-301-2-faucet-base.spec.ts
 *
 * 嚴格遵守 docs/cad-full-ui-modeling-playbook.md 兩階段驗證法（階段二）：
 * 1. 前置唯讀量測標準檔 301-2-1.stp / 301-2-2.stp / 301-2-3.stp / 301-2-4.stp
 * 2. 100% 全 UI 操作建構 Stage 1 -> Stage 2 -> Stage 3 -> Stage 4：
 *    - Stage 1: 20° 基準面 + 外頂殼/內底面掃出曲面 + 兩側 R65 / 嘴端 R100 修剪 + 底面/嘴端/雙側翼封閉曲面 + 縫合轉實體
 *    - Stage 2: 嘴端 2 豎稜 R15 圓角 + 變壁厚薄殼 (預設 3 mm + 4 個指定面 5 mm)
 *    - Stage 3: 70° 閥座基準面 + Ø51 偏移曲面伸長填料 + Ø47×24 沉孔除料 + Ø38 含 4×10×42 鍵槽除料
 *    - Stage 4: 10° 內螺絲柱基準面 + R7 D 型凸台 (獨立本體) + 外背壁向內偏移 1.5 mm 曲面切除 + 布林聯集
 *               + Ø6 斜孔 + 2×Ø25.4 安裝孔 + Ø19.05 出水孔 + 外觀外框 R3 圓角 + 閥座根部 R3 圓角
 * 3. 通過 Playbook §6 雙重 STEP 驗收閘門（Gate 1 幾何/拓撲比對 + Gate 2 匯出->新建->重讀閉環與視覺截圖）
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { test, expect, Page } from '@playwright/test';
import { OCCTScope } from '../src/workers/cad/OCCTScope';
import { readStepStream } from '../src/workers/cad/io/stepReader';
import {
  getFaceTriangulation,
  createProgressRange,
  installOCCT76CompatLayer,
} from '../src/workers/cad/occtCompat';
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

interface Pt3 {
  x: number;
  y: number;
  z: number;
}

interface PickEdgeInfo {
  featureId: string;
  localIndex: number;
  pts: Pt3[];
  mid: Pt3;
  viewDir: Pt3;
}

interface PickFaceInfo {
  featureId: string;
  localIndex: number;
  samplePt: Pt3;
  normal: Pt3;
  centroid: Pt3;
  area: number;
}

const SCREENSHOT_DIR = path.resolve(process.cwd(), 'e2e/screenshots');
const EXPORT_DIR = 'test-results/301-2';
const DEG = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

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
      const req =
        typeof require === 'function' ? require : createRequire(path.join(process.cwd(), 'package.json'));
      new Function('self', '__dirname', '__filename', 'require', cjs).call(
        globalThis,
        globalThis,
        occDir,
        gluePath,
        req
      );
    }
  }
  const ocRes = g.initOpenCascade!({ wasmBinary: stitched.buffer }) as unknown as
    | { ready?: Promise<OpenCascadeInstance> }
    | Promise<OpenCascadeInstance>;
  const oc =
    ocRes && 'ready' in ocRes && ocRes.ready instanceof Promise
      ? await ocRes.ready
      : await (ocRes as Promise<OpenCascadeInstance>);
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
  const planeNode = leftDock
    .locator('[data-feature-id]')
    .getByText(planeLabel, { exact: true })
    .first();
  await expect(planeNode).toBeVisible({ timeout: 5000 });
  await planeNode.click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製', exact: true }).click();

  await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
  await waitForCameraStable(page, 70);
}

async function setAutoConstraintsUI(page: Page, enabled: boolean): Promise<void> {
  const cur = await page.evaluate(() => ({
    auto: Boolean(window.__test_bridge__?.useSketchStore.getState().autoConstraintsEnabled),
    snap: Boolean(window.__test_bridge__?.useSketchStore.getState().snapEnabled),
  }));
  if (cur.auto !== enabled) {
    const header = page.locator('header');
    await header.getByRole('button', { name: '自動約束', exact: true }).click();
    await page.waitForTimeout(30);
  }
  if (!enabled && cur.snap) {
    const snapBtn = page.getByRole('button', { name: 'Snap', exact: true });
    if (await snapBtn.isVisible()) {
      await snapBtn.click();
      await page.waitForTimeout(30);
    }
  }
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
  await leftDock.getByTestId('datum-offset-input').fill(offsetMm.toFixed(6));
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

async function hideFeatureInTreeUI(page: Page, featureName: string): Promise<void> {
  const leftDock = page.locator('aside').first();
  const treeTab = leftDock.getByRole('button', { name: '特徵樹', exact: true });
  if (await treeTab.isVisible()) {
    await treeTab.click();
  }
  const row = leftDock
    .locator('[data-feature-id]')
    .filter({ has: page.locator('span', { hasText: new RegExp(`^${featureName}$`) }) })
    .first();
  if ((await row.count()) === 0) return;
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  const hideBtn = row.locator('button[title="隱藏特徵"]');
  if ((await hideBtn.count()) > 0) {
    await hideBtn.click();
    await page.waitForTimeout(40);
  }
}

async function zoomToFitUI(page: Page): Promise<void> {
  await page.locator('button[title*="整頁模式 / 最適大小"]').click();
  await waitForCameraStable(page);
}

async function zoomInDeepUI(page: Page, steps = 4): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await zoomViewportByWheel(page, 240);
  }
  await waitForCameraStable(page);
}

async function orbitToTargetDirUI(page: Page, targetDir: Pt3): Promise<void> {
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
    if (dot > 0.985) break;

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
    await page.mouse.move(cx + dragX, cy + dragY, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    await waitForCameraStable(page, 20);
  }
}

async function panWorldToCenterUI(page: Page, wx: number, wy: number, wz: number): Promise<void> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  for (let i = 0; i < 5; i++) {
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
    if (Math.hypot(dx, dy) < 18) break;
    const stepX = Math.max(-box.width * 0.35, Math.min(box.width * 0.35, dx));
    const stepY = Math.max(-box.height * 0.35, Math.min(box.height * 0.35, dy));
    await page.keyboard.down('Control');
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' });
    await page.mouse.move(cx + stepX, cy + stepY, { steps: 4 });
    await page.mouse.up({ button: 'middle' });
    await page.keyboard.up('Control');
    await waitForCameraStable(page, 20);
  }
}

async function isWorldPointInsideCanvasUI(page: Page, pt: Pt3, marginPx = 16): Promise<boolean> {
  const canvas = page.locator('main canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return false;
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
    { x: pt.x, y: pt.y, z: pt.z, bx: box.x, by: box.y, bw: box.width, bh: box.height }
  );
  return (
    scr.clientX >= box.x + marginPx &&
    scr.clientX <= box.x + box.width - marginPx &&
    scr.clientY >= box.y + marginPx &&
    scr.clientY <= box.y + box.height - marginPx
  );
}

/**
 * [唯讀] 計算目前視埠中央附近之安全 2D 草圖繪製種子點與螢幕比例步距（確保任何縮放倍率下點擊點均清晰分離）
 */
async function getSafeCanvasDraftAnchor2D(
  page: Page,
  seedIndex = 0
): Promise<{ x: number; y: number; span: number }> {
  return page.evaluate((idx) => {
    const bridge = window.__test_bridge__!;
    const cam = bridge.viewportController.activeCamera;
    cam.updateMatrixWorld();
    const plane = bridge.useSketchStore.getState().plane!;
    const target = bridge.viewportController.target;
    const dx = target.x - plane.origin.x;
    const dy = target.y - plane.origin.y;
    const dz = target.z - plane.origin.z;
    const cu = dx * plane.xDir.x + dy * plane.xDir.y + dz * plane.xDir.z;
    const cv = dx * plane.yDir.x + dy * plane.yDir.y + dz * plane.yDir.z;

    // 依相機距離或正交視窗高度估算 1 單位螢幕寬度對應的 mm 尺寸
    let viewHeightMm = 120;
    const orthoCam = cam as unknown as { isOrthographicCamera?: boolean; top?: number; bottom?: number; zoom?: number };
    const perspCam = cam as unknown as { isPerspectiveCamera?: boolean; fov?: number; position: { distanceTo: (v: unknown) => number } };
    if (orthoCam.isOrthographicCamera && typeof orthoCam.top === 'number' && typeof orthoCam.bottom === 'number') {
      viewHeightMm = Math.abs(orthoCam.top - orthoCam.bottom) / Math.max(0.01, orthoCam.zoom ?? 1);
    } else if (perspCam.isPerspectiveCamera && typeof perspCam.fov === 'number') {
      const dist = Math.max(10, cam.position.distanceTo(target));
      viewHeightMm = 2 * dist * Math.tan(((perspCam.fov * Math.PI) / 180) * 0.5);
    }
    const span = Math.max(12, Math.min(60, viewHeightMm * 0.14));
    const offsetU = ((idx % 3) - 1) * span * 1.1;
    const offsetV = ((Math.floor(idx / 3) % 3) - 1) * span * 1.1;
    return { x: cu + offsetU, y: cv + offsetV, span };
  }, seedIndex);
}

/**
 * [唯讀] 讀取草圖內最新新增圖元的 2D 選取點擊點
 */
async function getSketchEntityClickPoint2D(
  page: Page,
  knownIds: string[]
): Promise<{ id: string; pt: Pt2 }> {
  return page.evaluate((prevIds) => {
    const prev = new Set(prevIds);
    const entities = window.__test_bridge__!.useSketchStore.getState().entities;
    const added = Object.values(entities).filter((e) => !prev.has(e.id));
    if (added.length === 0) {
      throw new Error('草圖未偵測到新繪製的圖元');
    }
    const ent = added[added.length - 1];
    if (ent.type === 'LINE') {
      return {
        id: ent.id,
        pt: { x: 0.5 * (ent.start.x + ent.end.x), y: 0.5 * (ent.start.y + ent.end.y) },
      };
    }
    if (ent.type === 'CIRCLE') {
      return {
        id: ent.id,
        pt: { x: ent.center.x + ent.radius, y: ent.center.y },
      };
    }
    if (ent.type === 'ARC') {
      let sweep = ent.endAngle - ent.startAngle;
      while (sweep <= 0) sweep += Math.PI * 2;
      const midAng = ent.startAngle + sweep * 0.5;
      return {
        id: ent.id,
        pt: {
          x: ent.center.x + ent.radius * Math.cos(midAng),
          y: ent.center.y + ent.radius * Math.sin(midAng),
        },
      };
    }
    throw new Error(`不支援的草圖圖元型別: ${ent.type}`);
  }, knownIds);
}

async function getCurrentSketchEntityIds(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Object.keys(window.__test_bridge__!.useSketchStore.getState().entities)
  );
}

async function ensureSketchParamsPanelVisible(page: Page): Promise<void> {
  const leftDock = page.locator('aside').first();
  const card = leftDock.getByTestId('sketch-entity-params-card');
  if (!(await card.isVisible())) {
    const propTab = leftDock.getByRole('button', { name: '屬性' });
    if (await propTab.isVisible()) {
      await propTab.click();
    }
  }
  await expect(card).toBeVisible({ timeout: 5000 });
}

async function ensureSketchSelectToolUI(page: Page): Promise<void> {
  for (let i = 0; i < 4; i++) {
    const tool = await page.evaluate(
      () => window.__test_bridge__?.useSketchStore.getState().activeTool ?? 'SELECT'
    );
    if (tool === 'SELECT' || tool === null) return;
    await page.keyboard.press('Escape');
    await page.waitForTimeout(35);
  }
}

async function selectSpecificSketchEntityUI(
  page: Page,
  targetId: string,
  fallbackPt: Pt2
): Promise<void> {
  const samplePts = await page.evaluate((id) => {
    const ent = window.__test_bridge__!.useSketchStore.getState().entities[id];
    if (!ent) return [];
    if (ent.type === 'LINE') {
      return [0.5, 0.35, 0.65, 0.2, 0.8].map((t) => ({
        x: ent.start.x + (ent.end.x - ent.start.x) * t,
        y: ent.start.y + (ent.end.y - ent.start.y) * t,
      }));
    }
    if (ent.type === 'CIRCLE') {
      return [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5, Math.PI * 0.25].map((a) => ({
        x: ent.center.x + ent.radius * Math.cos(a),
        y: ent.center.y + ent.radius * Math.sin(a),
      }));
    }
    if (ent.type === 'ARC') {
      let sweep = ent.endAngle - ent.startAngle;
      while (sweep <= 0) sweep += Math.PI * 2;
      return [0.5, 0.3, 0.7, 0.2, 0.8].map((t) => {
        const a = ent.startAngle + sweep * t;
        return {
          x: ent.center.x + ent.radius * Math.cos(a),
          y: ent.center.y + ent.radius * Math.sin(a),
        };
      });
    }
    return [];
  }, targetId);

  const candidates = samplePts.length > 0 ? samplePts : [fallbackPt];
  for (const pt of candidates) {
    await clickSketch2D(page, pt.x, pt.y);
    const selIds = await page.evaluate(
      () => window.__test_bridge__!.useSketchStore.getState().selectedEntityIds
    );
    if (selIds.length === 1 && selIds[0] === targetId) {
      return;
    }
  }
  const finalSel = await page.evaluate(
    () => window.__test_bridge__!.useSketchStore.getState().selectedEntityIds
  );
  throw new Error(`無法透過畫布點擊選取新建草圖圖元 ${targetId}，實際選取=${JSON.stringify(finalSel)}`);
}

/**
 * 100% 全 UI 繪製精確直線：Ribbon 直線工具 -> 畫布兩點繪製 -> SELECT 點選 -> 左側幾何參數精確套用
 */
async function drawExactLineUI(
  page: Page,
  p1: Pt2,
  p2: Pt2,
  seedIndex = 0
): Promise<string> {
  const beforeIds = await getCurrentSketchEntityIds(page);
  const anchor = await getSafeCanvasDraftAnchor2D(page, seedIndex);

  await selectSketchRibbonToolUI(page, '直線');
  await clickSketch2D(page, anchor.x - anchor.span * 0.55, anchor.y - anchor.span * 0.35);
  await clickSketch2D(page, anchor.x + anchor.span * 0.65, anchor.y + anchor.span * 0.45);
  await ensureSketchSelectToolUI(page);
  await waitForCadAndSolverIdle(page);

  const { id, pt } = await getSketchEntityClickPoint2D(page, beforeIds);
  await selectSpecificSketchEntityUI(page, id, pt);
  await ensureSketchParamsPanelVisible(page);

  const leftDock = page.locator('aside').first();
  await leftDock.getByTestId('entity-param-x1').fill(p1.x.toFixed(9));
  await leftDock.getByTestId('entity-param-y1').fill(p1.y.toFixed(9));
  await leftDock.getByTestId('entity-param-x2').fill(p2.x.toFixed(9));
  await leftDock.getByTestId('entity-param-y2').fill(p2.y.toFixed(9));
  await leftDock.getByTestId('entity-param-apply').click();
  await waitForCadAndSolverIdle(page);
  return id;
}

/**
 * 100% 全 UI 繪製精確圓弧：Ribbon 三點定弧工具 -> 畫布三點繪製 -> SELECT 點選 -> 左側幾何參數精確套用
 */
async function drawExactArcUI(
  page: Page,
  center: Pt2,
  radius: number,
  startAngleRad: number,
  endAngleRad: number,
  seedIndex = 0
): Promise<string> {
  const beforeIds = await getCurrentSketchEntityIds(page);
  const anchor = await getSafeCanvasDraftAnchor2D(page, seedIndex);

  await selectSketchRibbonToolUI(page, '三點定弧', '選擇圓弧類型');
  await clickSketch2D(page, anchor.x - anchor.span * 0.65, anchor.y);
  await clickSketch2D(page, anchor.x + anchor.span * 0.65, anchor.y);
  await clickSketch2D(page, anchor.x, anchor.y + anchor.span * 0.55);
  await ensureSketchSelectToolUI(page);
  await waitForCadAndSolverIdle(page);

  const { id, pt } = await getSketchEntityClickPoint2D(page, beforeIds);
  await selectSpecificSketchEntityUI(page, id, pt);
  await ensureSketchParamsPanelVisible(page);

  const leftDock = page.locator('aside').first();
  await leftDock.getByTestId('entity-param-cx').fill(center.x.toFixed(9));
  await leftDock.getByTestId('entity-param-cy').fill(center.y.toFixed(9));
  await leftDock.getByTestId('entity-param-r').fill(radius.toFixed(9));
  await leftDock.getByTestId('entity-param-start-deg').fill((startAngleRad * RAD_TO_DEG).toFixed(9));
  await leftDock.getByTestId('entity-param-end-deg').fill((endAngleRad * RAD_TO_DEG).toFixed(9));
  await leftDock.getByTestId('entity-param-apply').click();
  await waitForCadAndSolverIdle(page);
  return id;
}

/**
 * 100% 全 UI 繪製精確圓形：Ribbon 圓形工具 -> 畫布兩點繪製 -> SELECT 點選 -> 左側幾何參數精確套用
 */
async function drawExactCircleUI(
  page: Page,
  center: Pt2,
  radius: number,
  seedIndex = 0
): Promise<string> {
  const beforeIds = await getCurrentSketchEntityIds(page);
  const anchor = await getSafeCanvasDraftAnchor2D(page, seedIndex);

  await selectSketchRibbonToolUI(page, '圓形');
  await clickSketch2D(page, anchor.x, anchor.y);
  await clickSketch2D(page, anchor.x + anchor.span * 0.65, anchor.y);
  await ensureSketchSelectToolUI(page);
  await waitForCadAndSolverIdle(page);

  const { id, pt } = await getSketchEntityClickPoint2D(page, beforeIds);
  await selectSpecificSketchEntityUI(page, id, pt);
  await ensureSketchParamsPanelVisible(page);

  const leftDock = page.locator('aside').first();
  await leftDock.getByTestId('entity-param-cx').fill(center.x.toFixed(9));
  await leftDock.getByTestId('entity-param-cy').fill(center.y.toFixed(9));
  await leftDock.getByTestId('entity-param-r').fill(radius.toFixed(9));
  await leftDock.getByTestId('entity-param-apply').click();
  await waitForCadAndSolverIdle(page);
  return id;
}

/**
 * [唯讀] 依特徵名稱取得特徵 ID
 */
async function getFeatureIdByName(page: Page, name: string): Promise<string> {
  const id = await page.evaluate((targetName) => {
    const doc = window.__test_bridge__?.useCadStore.getState().document;
    const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
    return body?.features.find((f) => f.name === targetName)?.id ?? null;
  }, name);
  if (!id) throw new Error(`找不到名稱為「${name}」的特徵`);
  return id;
}

/**
 * [唯讀] 取得最新建立的指定型別特徵之 { id, name }
 */
async function getLatestFeatureByType(
  page: Page,
  type: string
): Promise<{ id: string; name: string }> {
  const found = await page.evaluate((targetType) => {
    const doc = window.__test_bridge__?.useCadStore.getState().document;
    const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
    const matched = (body?.features ?? []).filter((f) => f.type === targetType);
    const last = matched[matched.length - 1];
    return last ? { id: last.id, name: last.name } : null;
  }, type);
  if (!found) throw new Error(`找不到型別為「${type}」的特徵`);
  return found;
}

/**
 * [唯讀] 從指定特徵（或目前 tip）之 meshPayloads 依條件搜尋 3D 邊線與最佳視角方向
 */
async function findEdgesInFeatureMeshUI(
  page: Page,
  targetFeatureId: string | null,
  filterFnSource: string
): Promise<PickEdgeInfo[]> {
  return page.evaluate(
    ({ featId, fnStr }) => {
      const fn = new Function('p0', 'pm', 'p1', 'pts', `return (${fnStr})(p0, pm, p1, pts);`) as (
        p0: Pt3,
        pm: Pt3,
        p1: Pt3,
        pts: Pt3[]
      ) => boolean;
      const cadState = window.__test_bridge__!.useCadStore.getState();
      const doc = cadState.document;
      const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
      const resolvedId = featId ?? body?.tipFeatureId ?? null;
      const payloads = resolvedId
        ? cadState.meshPayloads.filter((p) => p.featureId === resolvedId && p.edgePositions.length > 0)
        : cadState.meshPayloads.filter((p) => p.edgePositions.length > 0);

      const results: PickEdgeInfo[] = [];
      for (const p of payloads) {
        if (!p.edgeRanges) continue;
        for (const r of p.edgeRanges) {
          const pts: Pt3[] = [];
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
          if (pts.length < 2) continue;
          const p0 = pts[0];
          const p1 = pts[pts.length - 1];
          const pm: Pt3 =
            pts.length === 2
              ? {
                  x: 0.5 * (p0.x + p1.x),
                  y: 0.5 * (p0.y + p1.y),
                  z: 0.5 * (p0.z + p1.z),
                }
              : pts[Math.floor(pts.length / 2)];
          const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
          const half = Math.hypot(pm.x - p0.x, pm.y - p0.y, pm.z - p0.z);
          if (chord < 1e-3 && half < 1e-3) continue;
          if (fn(p0, pm, p1, pts)) {
            results.push({
              featureId: p.featureId,
              localIndex: r.id,
              pts,
              mid: pm,
              viewDir: { x: 0.4, y: 0.4, z: 0.8 },
            });
          }
        }
      }
      return results;
    },
    { featId: targetFeatureId, fnStr: filterFnSource }
  );
}

/**
 * [唯讀] 從指定特徵（或 tip）meshPayloads 找出符合條件的 3D 表面，回傳精確表面上採樣點與法向
 */
async function findFacesInFeatureMeshUI(
  page: Page,
  targetFeatureId: string | null,
  filterFnSource: string
): Promise<PickFaceInfo[]> {
  return page.evaluate(
    ({ featId, fnStr }) => {
      const fn = new Function('info', `return (${fnStr})(info);`) as (info: {
        localIndex: number;
        centroid: Pt3;
        normal: Pt3;
        area: number;
        min: Pt3;
        max: Pt3;
      }) => boolean;
      const cadState = window.__test_bridge__!.useCadStore.getState();
      const doc = cadState.document;
      const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
      const resolvedId = featId ?? body?.tipFeatureId ?? null;
      const payloads = resolvedId
        ? cadState.meshPayloads.filter((p) => p.featureId === resolvedId && p.facePositions.length > 0)
        : cadState.meshPayloads.filter((p) => p.facePositions.length > 0);

      const results: PickFaceInfo[] = [];
      for (const p of payloads) {
        if (!p.faceRanges) continue;
        const pos = p.facePositions;
        const idx = p.faceIndices;
        for (const r of p.faceRanges) {
          let sumArea = 0;
          let cx = 0, cy = 0, cz = 0;
          let nx = 0, ny = 0, nz = 0;
          let minX = Infinity, minY = Infinity, minZ = Infinity;
          let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
          const triCentroids: Array<{ pt: Pt3; n: Pt3; area: number }> = [];

          for (let t = r.first; t < r.first + r.count; t++) {
            const i0 = idx[t * 3] * 3;
            const i1 = idx[t * 3 + 1] * 3;
            const i2 = idx[t * 3 + 2] * 3;
            const x0 = pos[i0], y0 = pos[i0 + 1], z0 = pos[i0 + 2];
            const x1 = pos[i1], y1 = pos[i1 + 1], z1 = pos[i1 + 2];
            const x2 = pos[i2], y2 = pos[i2 + 1], z2 = pos[i2 + 2];
            const ux = x1 - x0, uy = y1 - y0, uz = z1 - z0;
            const vx = x2 - x0, vy = y2 - y0, vz = z2 - z0;
            const crx = uy * vz - uz * vy;
            const cry = uz * vx - ux * vz;
            const crz = ux * vy - uy * vx;
            const crLen = Math.hypot(crx, cry, crz);
            const area = 0.5 * crLen;
            if (area < 1e-9) continue;
            const tcx = (x0 + x1 + x2) / 3;
            const tcy = (y0 + y1 + y2) / 3;
            const tcz = (z0 + z1 + z2) / 3;
            sumArea += area;
            cx += tcx * area;
            cy += tcy * area;
            cz += tcz * area;
            nx += crx;
            ny += cry;
            nz += crz;
            triCentroids.push({
              pt: { x: tcx, y: tcy, z: tcz },
              n: { x: crx / crLen, y: cry / crLen, z: crz / crLen },
              area,
            });
            for (const [px, py, pz] of [[x0, y0, z0], [x1, y1, z1], [x2, y2, z2]]) {
              if (px < minX) minX = px;
              if (py < minY) minY = py;
              if (pz < minZ) minZ = pz;
              if (px > maxX) maxX = px;
              if (py > maxY) maxY = py;
              if (pz > maxZ) maxZ = pz;
            }
          }
          if (sumArea < 1e-6 || triCentroids.length === 0) continue;
          const centroid = { x: cx / sumArea, y: cy / sumArea, z: cz / sumArea };
          const nLen = Math.hypot(nx, ny, nz) || 1;
          const normal = { x: nx / nLen, y: ny / nLen, z: nz / nLen };
          // 挑選離質心最近且面積不為 0 的三角面中心（必落於曲面上，不落於孔洞中央）
          let bestTri = triCentroids[0];
          let bestDist = Infinity;
          for (const tc of triCentroids) {
            const d = Math.hypot(tc.pt.x - centroid.x, tc.pt.y - centroid.y, tc.pt.z - centroid.z);
            if (d < bestDist) {
              bestDist = d;
              bestTri = tc;
            }
          }
          if (
            fn({
              localIndex: r.id,
              centroid,
              normal,
              area: sumArea,
              min: { x: minX, y: minY, z: minZ },
              max: { x: maxX, y: maxY, z: maxZ },
            })
          ) {
            results.push({
              featureId: p.featureId,
              localIndex: r.id,
              samplePt: bestTri.pt,
              normal: bestTri.n,
              centroid,
              area: sumArea,
            });
          }
        }
      }
      return results;
    },
    { featId: targetFeatureId, fnStr: filterFnSource }
  );
}

/**
 * 透過真實 3D 點擊拾取指定邊線（自動微調採樣點與重試以確保命中正確 edgeIndex）
 */
async function pickSpecificEdgeVia3DClickUI(
  page: Page,
  edge: PickEdgeInfo,
  options?: { shift?: boolean; viewDir?: Pt3; zoomSteps?: number }
): Promise<void> {
  if (options?.viewDir) {
    await orbitToTargetDirUI(page, options.viewDir);
  }
  await zoomToFitUI(page);
  await panWorldToCenterUI(page, edge.mid.x, edge.mid.y, edge.mid.z);
  if (options?.zoomSteps && options.zoomSteps > 0) {
    await zoomInDeepUI(page, options.zoomSteps);
    await panWorldToCenterUI(page, edge.mid.x, edge.mid.y, edge.mid.z);
  }

  const samplePolylineAt = (pts: Pt3[], frac: number): Pt3 => {
    if (pts.length === 1) return pts[0];
    let total = 0;
    const segLens: number[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const d = Math.hypot(
        pts[i + 1].x - pts[i].x,
        pts[i + 1].y - pts[i].y,
        pts[i + 1].z - pts[i].z
      );
      segLens.push(d);
      total += d;
    }
    if (total <= 1e-9) return pts[0];
    const target = total * Math.max(0, Math.min(1, frac));
    let acc = 0;
    for (let i = 0; i < segLens.length; i++) {
      const len = segLens[i];
      if (acc + len >= target && len > 1e-9) {
        const t = (target - acc) / len;
        return {
          x: pts[i].x + (pts[i + 1].x - pts[i].x) * t,
          y: pts[i].y + (pts[i + 1].y - pts[i].y) * t,
          z: pts[i].z + (pts[i + 1].z - pts[i].z) * t,
        };
      }
      acc += len;
    }
    return pts[pts.length - 1];
  };

  const candidateFracs = [0.5, 0.35, 0.65, 0.25, 0.75];
  for (let attempt = 0; attempt < candidateFracs.length; attempt++) {
    const frac = candidateFracs[attempt];
    const pt = samplePolylineAt(edge.pts, frac);

    const alreadyPicked = await page.evaluate(
      ({ fid, eIdx }) =>
        window.__test_bridge__!.useCadStore
          .getState()
          .selectedSubShapes.some(
            (s) => s.subType === 'EDGE' && s.sourceFeatureId === fid && s.localIndex === eIdx
          ),
      { fid: edge.featureId, eIdx: edge.localIndex }
    );
    if (alreadyPicked) return;

    if (!(await isWorldPointInsideCanvasUI(page, pt))) {
      await zoomToFitUI(page);
      await panWorldToCenterUI(page, pt.x, pt.y, pt.z);
    }
    if (!(await isWorldPointInsideCanvasUI(page, pt))) {
      continue;
    }

    const beforeIds = await page.evaluate(() =>
      window.__test_bridge__!.useCadStore
        .getState()
        .selectedSubShapes.map((s) => `${s.sourceFeatureId}:${s.subType}:${s.localIndex}`)
    );

    await clickWorld3D(page, pt.x, pt.y, pt.z, { shift: options?.shift });

    const afterState = await page.evaluate(
      ({ fid, eIdx, prev }) => {
        const cur = window.__test_bridge__!.useCadStore.getState().selectedSubShapes;
        const picked = cur.some(
          (s) => s.subType === 'EDGE' && s.sourceFeatureId === fid && s.localIndex === eIdx
        );
        const prevSet = new Set(prev);
        const addedWrong = cur.filter(
          (s) =>
            !prevSet.has(`${s.sourceFeatureId}:${s.subType}:${s.localIndex}`) &&
            !(s.subType === 'EDGE' && s.sourceFeatureId === fid && s.localIndex === eIdx)
        );
        return { picked, addedWrongCount: addedWrong.length };
      },
      { fid: edge.featureId, eIdx: edge.localIndex, prev: beforeIds }
    );
    if (afterState.picked) return;

    // 若多選模式下誤選到他邊，立刻於同座標再點一次取消該誤選邊
    if (afterState.addedWrongCount > 0) {
      await clickWorld3D(page, pt.x, pt.y, pt.z, { shift: options?.shift });
    }

    // 改放大並重新置中後重試
    if (attempt === 1) {
      await zoomInDeepUI(page, 3);
      await panWorldToCenterUI(page, edge.mid.x, edge.mid.y, edge.mid.z);
    }
  }
  throw new Error(
    `無法透過 3D 視埠點選邊線 ${edge.featureId}:Edge:${edge.localIndex} at (${edge.mid.x.toFixed(1)}, ${edge.mid.y.toFixed(1)}, ${edge.mid.z.toFixed(1)})`
  );
}

/**
 * 透過真實 3D 點擊拾取指定表面（保證點擊落於 3D Canvas 內，驗證該 faceIndex 已進入目標選取狀態）
 */
async function pickSpecificFaceVia3DClickUI(
  page: Page,
  face: PickFaceInfo,
  options?: {
    viewDir?: Pt3;
    standardView?: '下視圖' | '上視圖' | '前視圖' | '後視圖' | '左視圖' | '右視圖' | '等角視圖';
    zoomSteps?: number;
    expectInSelectedSubShapes?: boolean;
  }
): Promise<void> {
  const baseDir = options?.viewDir ?? face.normal;
  const dirAttempts: Pt3[] = [
    baseDir,
    { x: baseDir.x + 0.15, y: baseDir.y + 0.1, z: baseDir.z + 0.25 },
    { x: baseDir.x - 0.15, y: baseDir.y - 0.1, z: baseDir.z - 0.25 },
  ];

  for (let attempt = 0; attempt < dirAttempts.length; attempt++) {
    const dir = dirAttempts[attempt];
    if (attempt === 0 && options?.standardView) {
      await setStandardViewUI(page, options.standardView);
    } else {
      await orbitToTargetDirUI(page, dir);
    }
    await zoomToFitUI(page);
    await panWorldToCenterUI(page, face.samplePt.x, face.samplePt.y, face.samplePt.z);
    const zSteps = (options?.zoomSteps ?? 0) + attempt * 2;
    if (zSteps > 0) {
      await zoomInDeepUI(page, zSteps);
      await panWorldToCenterUI(page, face.samplePt.x, face.samplePt.y, face.samplePt.z);
    }

    if (!(await isWorldPointInsideCanvasUI(page, face.samplePt))) {
      await zoomToFitUI(page);
      await panWorldToCenterUI(page, face.samplePt.x, face.samplePt.y, face.samplePt.z);
    }
    if (!(await isWorldPointInsideCanvasUI(page, face.samplePt))) {
      continue;
    }

    const beforeKeys = await page.evaluate(() =>
      window.__test_bridge__!.useCadStore
        .getState()
        .selectedSubShapes.map((s) => `${s.subType}:${s.sourceFeatureId}:${s.localIndex}`)
    );
    await clickWorld3D(page, face.samplePt.x, face.samplePt.y, face.samplePt.z);
    if (options?.expectInSelectedSubShapes === false) {
      return;
    }
    const checkRes = await page.evaluate(
      ({ fid, fIdx, prevKeys }) => {
        const prev = new Set(prevKeys);
        const cur = window.__test_bridge__!.useCadStore.getState().selectedSubShapes;
        const hit = cur.some(
          (s) => s.subType === 'FACE' && s.sourceFeatureId === fid && s.localIndex === fIdx
        );
        const added = cur
          .filter((s) => !prev.has(`${s.subType}:${s.sourceFeatureId}:${s.localIndex}`))
          .map((s) => s.localIndex);
        return { hit, added, prevLen: prevKeys.length, curLen: cur.length };
      },
      { fid: face.featureId, fIdx: face.localIndex, prevKeys: beforeKeys }
    );
    if (checkRes.hit) return;
    console.log(
      `[pickSpecificFaceVia3DClickUI] miss ${face.featureId}:Face:${face.localIndex} attempt=${attempt} prev=${checkRes.prevLen} cur=${checkRes.curLen} added=${JSON.stringify(checkRes.added)}`
    );
    // 若誤擊鄰近表面導致多餘選取殘留，先於屬性面板移除再重試下一視角
    for (const badIdx of checkRes.added) {
      const badRow = page
        .locator('aside')
        .first()
        .locator('div', { hasText: `表面 <${badIdx}>` })
        .filter({ has: page.locator('button[title="移除此表面"], button[title="移除此開口面"]') })
        .last();
      const rmBtn = badRow.locator('button[title="移除此表面"], button[title="移除此開口面"]').first();
      if (await rmBtn.isVisible().catch(() => false)) {
        await rmBtn.click();
        await page.waitForTimeout(60);
      }
    }
  }

  throw new Error(
    `無法透過 3D 視埠點選表面 ${face.featureId}:Face:${face.localIndex} at (${face.samplePt.x.toFixed(1)}, ${face.samplePt.y.toFixed(1)}, ${face.samplePt.z.toFixed(1)})`
  );
}

/**
 * [純幾何計算] 由已建構曲面之邊界折線計算 Coons 雙線性內插 3×3 內部通過點（零標準檔外掛）
 */
function sampleOrderedPolylineChain(
  edgeLists: Pt3[][],
  startTarget: Pt3,
  numOut: number
): Pt3[] {
  const segs = edgeLists.map((pts) => [...pts]);
  const ordered: Pt3[] = [];
  let cur = startTarget;
  const used = new Array<boolean>(segs.length).fill(false);

  for (let step = 0; step < segs.length; step++) {
    let bestIdx = -1;
    let bestRev = false;
    let bestD = Infinity;
    for (let i = 0; i < segs.length; i++) {
      if (used[i]) continue;
      const s = segs[i];
      const d0 = Math.hypot(s[0].x - cur.x, s[0].y - cur.y, s[0].z - cur.z);
      const d1 = Math.hypot(
        s[s.length - 1].x - cur.x,
        s[s.length - 1].y - cur.y,
        s[s.length - 1].z - cur.z
      );
      if (d0 < bestD) {
        bestD = d0;
        bestIdx = i;
        bestRev = false;
      }
      if (d1 < bestD) {
        bestD = d1;
        bestIdx = i;
        bestRev = true;
      }
    }
    used[bestIdx] = true;
    const chosen = bestRev ? [...segs[bestIdx]].reverse() : [...segs[bestIdx]];
    if (ordered.length > 0) chosen.shift();
    ordered.push(...chosen);
    cur = ordered[ordered.length - 1];
  }

  const cum: number[] = [0];
  for (let i = 1; i < ordered.length; i++) {
    cum.push(
      cum[i - 1] +
        Math.hypot(
          ordered[i].x - ordered[i - 1].x,
          ordered[i].y - ordered[i - 1].y,
          ordered[i].z - ordered[i - 1].z
        )
    );
  }
  const total = cum[cum.length - 1];
  const resampled: Pt3[] = [];
  for (let m = 0; m < numOut; m++) {
    const target = (total * m) / (numOut - 1);
    let j = 0;
    while (j + 1 < cum.length && cum[j + 1] < target) j++;
    const len = Math.max(1e-9, cum[j + 1] - cum[j]);
    const t = Math.min(1, Math.max(0, (target - cum[j]) / len));
    resampled.push({
      x: ordered[j].x + t * (ordered[j + 1].x - ordered[j].x),
      y: ordered[j].y + t * (ordered[j + 1].y - ordered[j].y),
      z: ordered[j].z + t * (ordered[j + 1].z - ordered[j].z),
    });
  }
  return resampled;
}

function buildCoonsPassingPointsFromEdges(
  topSideEdges: PickEdgeInfo[],
  botSideEdges: PickEdgeInfo[],
  noseSideEdges: PickEdgeInfo[],
  zSign: 1 | -1,
  c122Dist: number,
  alpha122: number
): Pt3[] {
  const N = 11;
  const topPts = sampleOrderedPolylineChain(
    topSideEdges.map((e) => e.pts),
    { x: -25, y: 0, z: zSign * 76 },
    N
  );
  const botPts = sampleOrderedPolylineChain(
    botSideEdges.map((e) => e.pts),
    { x: 25, y: 0, z: zSign * 76 },
    N
  );
  const nosePts = sampleOrderedPolylineChain(
    noseSideEdges.map((e) => e.pts),
    topPts[N - 1],
    N
  );

  const r122Pts: Pt3[] = [];
  for (let m = 0; m < N; m++) {
    const ang =
      zSign > 0
        ? -Math.PI / 2 - alpha122 + (2 * alpha122 * m) / (N - 1)
        : Math.PI / 2 - alpha122 + (2 * alpha122 * m) / (N - 1);
    const u = 122 * Math.cos(ang);
    const v = (zSign > 0 ? c122Dist : -c122Dist) + 122 * Math.sin(ang);
    r122Pts.push({ x: u, y: 0, z: -v });
  }
  if (r122Pts[0].x > 0) r122Pts.reverse();

  const c00 = topPts[0];
  const c10 = topPts[N - 1];
  const c01 = botPts[0];
  const c11 = botPts[N - 1];

  const passing: Pt3[] = [];
  for (const iu of [1, 3, 5, 7, 9]) {
    const u = iu / (N - 1);
    for (const iv of [1, 3, 5, 7, 9]) {
      const v = iv / (N - 1);
      const Tu = topPts[iu];
      const Bu = botPts[iu];
      const Rv = r122Pts[iv];
      const Nv = nosePts[iv];
      passing.push({
        x:
          (1 - v) * Tu.x +
          v * Bu.x +
          (1 - u) * Rv.x +
          u * Nv.x -
          ((1 - u) * (1 - v) * c00.x +
            u * (1 - v) * c10.x +
            (1 - u) * v * c01.x +
            u * v * c11.x),
        y:
          (1 - v) * Tu.y +
          v * Bu.y +
          (1 - u) * Rv.y +
          u * Nv.y -
          ((1 - u) * (1 - v) * c00.y +
            u * (1 - v) * c10.y +
            (1 - u) * v * c01.y +
            u * v * c11.y),
        z:
          (1 - v) * Tu.z +
          v * Bu.z +
          (1 - u) * Rv.z +
          u * Nv.z -
          ((1 - u) * (1 - v) * c00.z +
            u * (1 - v) * c10.z +
            (1 - u) * v * c01.z +
            u * v * c11.z),
      });
    }
  }
  return passing;
}

/**
 * [唯讀] 在頁內以幾何外殼距離 + 雙鄰面法向二面角識別外觀銳邊及其無遮蔽相機視角
 */
async function classifySharpOuterPerimeterEdgesUI(
  page: Page,
  hullMesh: { positions: number[]; indices: number[] },
  a20: number
): Promise<PickEdgeInfo[]> {
  return page.evaluate(
    ({ hullPos, hullIdx, ang20 }) => {
      const cadState = window.__test_bridge__!.useCadStore.getState();
      const doc = cadState.document;
      const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
      const tipId = body?.tipFeatureId ?? null;
      const payload = cadState.meshPayloads.find(
        (p) => p.featureId === tipId && p.edgePositions.length > 0 && p.facePositions.length > 0
      );
      if (!payload || !payload.edgeRanges || !payload.faceRanges) return [];

      // 點到三角面最小距離平方與最近點重心座標 [dSq, wA, wB, wC]
      const ptTriClosest = (
        px: number, py: number, pz: number,
        ax: number, ay: number, az: number,
        bx: number, by: number, bz: number,
        cx: number, cy: number, cz: number
      ): [number, number, number, number] => {
        const abx = bx - ax, aby = by - ay, abz = bz - az;
        const acx = cx - ax, acy = cy - ay, acz = cz - az;
        const apx = px - ax, apy = py - ay, apz = pz - az;
        const d1 = abx * apx + aby * apy + abz * apz;
        const d2 = acx * apx + acy * apy + acz * apz;
        if (d1 <= 0 && d2 <= 0) return [apx * apx + apy * apy + apz * apz, 1, 0, 0];

        const bpx = px - bx, bpy = py - by, bpz = pz - bz;
        const d3 = abx * bpx + aby * bpy + abz * bpz;
        const d4 = acx * bpx + acy * bpy + acz * bpz;
        if (d3 >= 0 && d4 <= d3) return [bpx * bpx + bpy * bpy + bpz * bpz, 0, 1, 0];

        const vc = d1 * d4 - d3 * d2;
        if (vc <= 0 && d1 >= 0 && d3 <= 0) {
          const v = d1 / (d1 - d3);
          const rx = px - (ax + v * abx), ry = py - (ay + v * aby), rz = pz - (az + v * abz);
          return [rx * rx + ry * ry + rz * rz, 1 - v, v, 0];
        }

        const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
        const d5 = abx * cpx + aby * cpy + abz * cpz;
        const d6 = acx * cpx + acy * cpy + acz * cpz;
        if (d6 >= 0 && d5 <= d6) return [cpx * cpx + cpy * cpy + cpz * cpz, 0, 0, 1];

        const vb = d5 * d2 - d1 * d6;
        if (vb <= 0 && d2 >= 0 && d6 <= 0) {
          const w = d2 / (d2 - d6);
          const rx = px - (ax + w * acx), ry = py - (ay + w * acy), rz = pz - (az + w * acz);
          return [rx * rx + ry * ry + rz * rz, 1 - w, 0, w];
        }

        const va = d3 * d6 - d5 * d4;
        if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
          const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
          const rx = px - (bx + w * (cx - bx)), ry = py - (by + w * (cy - by)), rz = pz - (bz + w * (cz - bz));
          return [rx * rx + ry * ry + rz * rz, 0, 1 - w, w];
        }

        const denom = 1 / (va + vb + vc);
        const v = vb * denom;
        const w = vc * denom;
        const rx = px - (ax + abx * v + acx * w);
        const ry = py - (ay + aby * v + acy * w);
        const rz = pz - (az + abz * v + acz * w);
        return [rx * rx + ry * ry + rz * rz, 1 - v - w, v, w];
      };
      const ptTriDistSq = (
        px: number, py: number, pz: number,
        ax: number, ay: number, az: number,
        bx: number, by: number, bz: number,
        cx: number, cy: number, cz: number
      ): number => ptTriClosest(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz)[0];

      // 建立外殼三角面包圍盒以加速點距外殼判斷
      const hullTriCount = hullIdx.length / 3;
      const isOnOuterHull = (pt: Pt3): boolean => {
        const tol = 0.35;
        const tolSq = tol * tol;
        for (let t = 0; t < hullTriCount; t++) {
          const i0 = hullIdx[t * 3] * 3;
          const i1 = hullIdx[t * 3 + 1] * 3;
          const i2 = hullIdx[t * 3 + 2] * 3;
          const ax = hullPos[i0], ay = hullPos[i0 + 1], az = hullPos[i0 + 2];
          const bx = hullPos[i1], by = hullPos[i1 + 1], bz = hullPos[i1 + 2];
          const cx = hullPos[i2], cy = hullPos[i2 + 1], cz = hullPos[i2 + 2];
          if (
            pt.x < Math.min(ax, bx, cx) - tol || pt.x > Math.max(ax, bx, cx) + tol ||
            pt.y < Math.min(ay, by, cy) - tol || pt.y > Math.max(ay, by, cy) + tol ||
            pt.z < Math.min(az, bz, cz) - tol || pt.z > Math.max(az, bz, cz) + tol
          ) {
            continue;
          }
          if (ptTriDistSq(pt.x, pt.y, pt.z, ax, ay, az, bx, by, bz, cx, cy, cz) <= tolSq) {
            return true;
          }
        }
        return false;
      };

      // 預計算每個 faceRange 的包圍盒與三角面資料，以便查邊線相鄰兩面的解析法向
      const pos = payload.facePositions;
      const norm = payload.faceNormals;
      const idx = payload.faceIndices;
      const faceInfos = payload.faceRanges.map((fr) => {
        let minX = Infinity, minY = Infinity, minZ = Infinity;
        let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
        for (let t = fr.first; t < fr.first + fr.count; t++) {
          for (let k = 0; k < 3; k++) {
            const vi = idx[t * 3 + k] * 3;
            const vx = pos[vi], vy = pos[vi + 1], vz = pos[vi + 2];
            if (vx < minX) minX = vx;
            if (vy < minY) minY = vy;
            if (vz < minZ) minZ = vz;
            if (vx > maxX) maxX = vx;
            if (vy > maxY) maxY = vy;
            if (vz > maxZ) maxZ = vz;
          }
        }
        return { fr, minX, minY, minZ, maxX, maxY, maxZ };
      });

      const getAdjacentFaceNormalsNear = (pt: Pt3): Pt3[] => {
        const tol = 0.35;
        const tolSq = tol * tol;
        const matched: Array<{ faceIndex: number; n: Pt3; dSq: number }> = [];
        for (const fi of faceInfos) {
          if (
            pt.x < fi.minX - tol || pt.x > fi.maxX + tol ||
            pt.y < fi.minY - tol || pt.y > fi.maxY + tol ||
            pt.z < fi.minZ - tol || pt.z > fi.maxZ + tol
          ) {
            continue;
          }
          let bestDSq = Infinity;
          let bestN: Pt3 | null = null;
          for (let t = fi.fr.first; t < fi.fr.first + fi.fr.count; t++) {
            const i0 = idx[t * 3] * 3;
            const i1 = idx[t * 3 + 1] * 3;
            const i2 = idx[t * 3 + 2] * 3;
            const ax = pos[i0], ay = pos[i0 + 1], az = pos[i0 + 2];
            const bx = pos[i1], by = pos[i1 + 1], bz = pos[i1 + 2];
            const cx = pos[i2], cy = pos[i2 + 1], cz = pos[i2 + 2];
            const [dSq, wA, wB, wC] = ptTriClosest(pt.x, pt.y, pt.z, ax, ay, az, bx, by, bz, cx, cy, cz);
            if (dSq < bestDSq) {
              let nx = 0, ny = 0, nz = 0;
              if (norm && norm.length >= Math.max(i0, i1, i2) + 3) {
                nx = wA * norm[i0] + wB * norm[i1] + wC * norm[i2];
                ny = wA * norm[i0 + 1] + wB * norm[i1 + 1] + wC * norm[i2 + 1];
                nz = wA * norm[i0 + 2] + wB * norm[i1 + 2] + wC * norm[i2 + 2];
              }
              let nl = Math.hypot(nx, ny, nz);
              if (nl < 1e-6) {
                const ux = bx - ax, uy = by - ay, uz = bz - az;
                const vx = cx - ax, vy = cy - ay, vz = cz - az;
                nx = uy * vz - uz * vy;
                ny = uz * vx - ux * vz;
                nz = ux * vy - uy * vx;
                nl = Math.hypot(nx, ny, nz);
              }
              if (nl > 1e-8) {
                bestDSq = dSq;
                bestN = { x: nx / nl, y: ny / nl, z: nz / nl };
              }
            }
          }
          if (bestN && bestDSq <= tolSq) {
            matched.push({ faceIndex: fi.fr.id, n: bestN, dSq: bestDSq });
          }
        }
        matched.sort((a, b) => a.dSq - b.dSq);
        return matched.slice(0, 2).map((m) => m.n);
      };

      const axX = -Math.sin(ang20);
      const axY = -Math.cos(ang20);

      const results: PickEdgeInfo[] = [];
      for (const r of payload.edgeRanges) {
        const pts: Pt3[] = [];
        for (let s = r.first; s < r.first + r.count; s++) {
          const base = s * 6;
          pts.push({
            x: payload.edgePositions[base],
            y: payload.edgePositions[base + 1],
            z: payload.edgePositions[base + 2],
          });
        }
        if (r.count > 0) {
          const lastBase = (r.first + r.count - 1) * 6 + 3;
          pts.push({
            x: payload.edgePositions[lastBase],
            y: payload.edgePositions[lastBase + 1],
            z: payload.edgePositions[lastBase + 2],
          });
        }
        if (pts.length < 2) continue;
        const p0 = pts[0];
        const p1 = pts[pts.length - 1];
        const pm: Pt3 =
          pts.length === 2
            ? {
                x: 0.5 * (p0.x + p1.x),
                y: 0.5 * (p0.y + p1.y),
                z: 0.5 * (p0.z + p1.z),
              }
            : pts[Math.floor(pts.length / 2)];
        const chord = Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z);
        const half = Math.hypot(pm.x - p0.x, pm.y - p0.y, pm.z - p0.z);
        if (chord < 1e-3 && half < 1e-3) continue;

        // 1. 排除 Y=0 底緣
        if (Math.abs(p0.y) < 0.08 && Math.abs(pm.y) < 0.08 && Math.abs(p1.y) < 0.08) continue;

        // 2. 排除閥座圓柱、根部與頂緣
        const dxV = pm.x - 29.8456;
        const dyV = pm.y - 82;
        const dzV = pm.z;
        const tAx = dxV * axX + dyV * axY;
        const perpV = Math.hypot(dxV - tAx * axX, dyV - tAx * axY, dzV);
        if (Math.abs(perpV - 25.5) < 0.45 && tAx > 5 && tAx < 65) continue;
        if (perpV < 25.9 && pm.y > 45 && pm.x > -15 && pm.x < 55) continue;

        // 3. 排除 Ø6 斜孔、2×Ø25.4 安裝孔、Ø19.05 出水孔
        if (Math.abs(pm.z) <= 3.6 && pm.x < -12 && pm.x > -27 && pm.y > 19 && pm.y < 36) continue;
        if (Math.abs(pm.z) <= 3.6 && pm.x < -11 && pm.x > -24 && pm.y < 8) continue;
        if (Math.hypot(pm.x, Math.abs(pm.z) - 51) < 13.5 && pm.y < 8) continue;
        if (Math.hypot(pm.x - 104, pm.z) < 10.5 && pm.y > 42 && pm.y < 62) continue;

        // 4. 確認邊線中點落於 Stage 2 外殼實體表面（排除內部空腔邊）
        if (!isOnOuterHull(pm)) continue;

        // 5. 排除相切接縫（使用 OCCT 解析頂點法向，二面角相鄰兩面法向 |dot| >= 0.95）
        const adjNormals = getAdjacentFaceNormalsNear(pm);
        let viewDir: Pt3 = {
          x: pm.x > 60 ? 0.5 : -0.3,
          y: pm.y > 35 ? 0.6 : -0.6,
          z: pm.z >= 0 ? 0.7 : -0.7,
        };
        if (adjNormals.length === 2) {
          const [nA, nB] = adjNormals;
          const dot = Math.abs(nA.x * nB.x + nA.y * nB.y + nA.z * nB.z);
          if (dot >= 0.95) continue;
          const bx = nA.x + nB.x;
          const by = nA.y + nB.y;
          const bz = nA.z + nB.z;
          const bl = Math.hypot(bx, by, bz);
          if (bl > 1e-4) {
            viewDir = { x: bx / bl, y: by / bl, z: bz / bl };
          }
        }

        results.push({
          featureId: payload.featureId,
          localIndex: r.id,
          pts,
          mid: pm,
          viewDir,
        });
      }
      return results;
    },
    { hullPos: hullMesh.positions, hullIdx: hullMesh.indices, ang20: a20 }
  );
}

test.describe('15200-1060301 2/3 水龍頭底座 — 階段二全 UI 建模與雙重 STEP 驗收', () => {
  test('100% 全 UI 建構 Stage 1 -> Stage 4 並通過雙重 STEP 驗收閘門', async ({ page }) => {
    test.setTimeout(1200000);
    page.setDefaultTimeout(25000);
    const errorMonitor = attachCadErrorMonitor(page);

    await page.goto('/');
    await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController), {
      timeout: 30000,
    });
    await expect(page.getByText('幾何核心已就緒')).toBeVisible({ timeout: 30000 });
    await waitForCadAndSolverIdle(page, 30000);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // =========================================================================
    // 0. 前置唯讀量測標準檔 301-2-1 ~ 301-2-4
    // =========================================================================
    const truth1 = await measureGroundTruthStepNode(path.resolve(process.cwd(), 'e2e/fixtures/301-2-1.stp'));
    const truth2 = await measureGroundTruthStepNode(path.resolve(process.cwd(), 'e2e/fixtures/301-2-2.stp'));
    const truth3 = await measureGroundTruthStepNode(path.resolve(process.cwd(), 'e2e/fixtures/301-2-3.stp'));
    const truth4 = await measureGroundTruthStepNode(path.resolve(process.cwd(), 'e2e/fixtures/301-2-4.stp'));
    expect(truth4.report.solids).toBe(1);

    // 解析幾何常數（由試題圖面規格解析推導）
    const a20 = 20 * DEG;
    const a10 = 10 * DEG;
    const c600x = Math.sqrt(600 * 600 - 76 * 76) - 25;
    const xBack = c600x - 600;
    const alpha600 = Math.asin(76 / 600);

    const botTan = { x: 50 - 25 * Math.sin(a20), y: 5 + 25 * Math.cos(a20) };
    const y104 = botTan.y + (104 - botTan.x) * Math.tan(a20);
    const botTip = { x: 104 + 25 * Math.cos(a20), y: y104 + 25 * Math.sin(a20) };
    const topTip = { x: botTip.x - 15 * Math.sin(a20), y: botTip.y + 15 * Math.cos(a20) };

    const c33 = { x: xBack + 33, y: 5 };
    const dx1 = topTip.x - c33.x;
    const dy1 = topTip.y - c33.y;
    const d12 = Math.hypot(dx1, dy1);
    const r1 = 967;
    const r2 = 1000;
    const aLen = (r1 * r1 - r2 * r2 + d12 * d12) / (2 * d12);
    const hLen = Math.sqrt(r1 * r1 - aLen * aLen);
    const px = c33.x + (aLen * dx1) / d12;
    const py = c33.y + (aLen * dy1) / d12;
    const c1000 = { x: px + (hLen * dy1) / d12, y: py - (hLen * dx1) / d12 };
    const seamPt = {
      x: c33.x + (33 * (c33.x - c1000.x)) / r1,
      y: c33.y + (33 * (c33.y - c1000.y)) / r1,
    };
    const angR33End = Math.atan2(seamPt.y - c33.y, seamPt.x - c33.x);
    const angR1000Start = Math.atan2(topTip.y - c1000.y, topTip.x - c1000.x);
    const angR1000End = Math.atan2(seamPt.y - c1000.y, seamPt.x - c1000.x);

    const c100 = {
      x: botTip.x - 100 * Math.cos(a20),
      y: botTip.y - 100 * Math.sin(a20),
    };

    const dx65 = Math.sqrt(65 * 65 - 14 * 14);
    const topR65x = -25 + dx65;
    const botR65x = 25 + dx65;
    const angTop65Base = Math.atan2(-14, -dx65);
    const angTop65Neg = Math.atan2(14, -dx65);
    const ext5 = 5 * DEG;

    const r122Dy = Math.sqrt(122 * 122 - 25 * 25);
    const c122Dist = r122Dy - 76;
    const alpha122 = Math.asin(25 / 122);

    // =========================================================================
    // Stage 1: 基準面 + 掃出曲面 + 修剪曲面 + 封閉曲面 + 縫合轉實體 (301-2-1)
    // =========================================================================
    // 基準面4: 上基準面繞 Z 軸 +20° -> N=(-sin20, cos20, 0), U=(cos20, sin20, 0), V=(0,0,-1)
    await createDatumPlaneAngleUI(page, 'plane-top', 'axis-z', 20, false);
    const dSpout = -botTan.x * Math.sin(a20) + botTan.y * Math.cos(a20);
    // 基準面5: 20° 斜底基準面
    await createDatumPlaneOffsetUI(page, '基準面4', Math.abs(dSpout), dSpout < 0);

    // 草圖1: 外頂殼 R600 輪廓 (上基準面)
    await enterSketchOnPlaneUI(page, '上基準面');
    await setAutoConstraintsUI(page, false);
    await drawExactArcUI(page, { x: c600x, y: 0 }, 600, Math.PI - alpha600, Math.PI + alpha600, 0);
    await confirmSketchViaUI(page);

    // 草圖2: 外頂殼掃出路徑 (前基準面)
    await enterSketchOnPlaneUI(page, '前基準面');
    await setAutoConstraintsUI(page, false);
    await drawExactLineUI(page, { x: xBack, y: 0 }, { x: xBack, y: 5 }, 0);
    await drawExactArcUI(page, c33, 33, angR33End, Math.PI, 1);
    await drawExactArcUI(page, c1000, 1000, angR1000Start - 0.003, angR1000End, 2);
    await confirmSketchViaUI(page);

    // 掃出曲面1: 外頂殼
    const sk1Id = await getFeatureIdByName(page, '草圖1');
    const sk2Id = await getFeatureIdByName(page, '草圖2');
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '掃出曲面', exact: true }).click();
    const sweep1List = leftDock.getByTestId('surface-sweep-profiles-list');
    while ((await sweep1List.locator('button').count()) >= 3) {
      await sweep1List.locator('> div').first().locator('button').last().click();
    }
    await leftDock.getByLabel('加入掃出輪廓').selectOption(`SKETCH:${sk1Id}`);
    await leftDock.getByRole('button', { name: '加入輪廓', exact: true }).click();
    await expect(sweep1List.locator('> div')).toHaveCount(1);
    await leftDock.getByLabel('主脊線草圖').selectOption(sk2Id);
    await leftDock.getByTestId('surface-sweep-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const sweep1 = await getLatestFeatureByType(page, 'SURFACE_SWEEP');

    // 草圖3: 內底面 X=25 輪廓 (上基準面)
    await enterSketchOnPlaneUI(page, '上基準面');
    await setAutoConstraintsUI(page, false);
    await drawExactLineUI(page, { x: 25, y: -76 }, { x: 25, y: 76 }, 0);
    await confirmSketchViaUI(page);

    // 草圖4: 內底面掃出路徑 (前基準面)
    await enterSketchOnPlaneUI(page, '前基準面');
    await setAutoConstraintsUI(page, false);
    await drawExactLineUI(page, { x: 25, y: 0 }, { x: 25, y: 5 }, 0);
    await drawExactArcUI(page, { x: 50, y: 5 }, 25, Math.PI / 2 + a20, Math.PI, 1);
    await drawExactLineUI(
      page,
      botTan,
      { x: botTip.x + 3 * Math.cos(a20), y: botTip.y + 3 * Math.sin(a20) },
      2
    );
    await confirmSketchViaUI(page);

    // 掃出曲面2: 內底面
    const sk3Id = await getFeatureIdByName(page, '草圖3');
    const sk4Id = await getFeatureIdByName(page, '草圖4');
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '掃出曲面', exact: true }).click();
    // 移除預設帶入的草圖1 輪廓，改加入草圖3
    const sweep2List = leftDock.getByTestId('surface-sweep-profiles-list');
    while ((await sweep2List.locator('button').count()) >= 3) {
      await sweep2List.locator('> div').first().locator('button').last().click();
    }
    await leftDock.getByLabel('加入掃出輪廓').selectOption(`SKETCH:${sk3Id}`);
    await leftDock.getByRole('button', { name: '加入輪廓', exact: true }).click();
    await expect(sweep2List.locator('> div')).toHaveCount(1);
    await leftDock.getByLabel('主脊線草圖').selectOption(sk4Id);
    await leftDock.getByTestId('surface-sweep-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const sweep2 = await getLatestFeatureByType(page, 'SURFACE_SWEEP');

    // 草圖5: 修剪頂殼兩側 (上基準面)
    await enterSketchOnPlaneUI(page, '上基準面');
    await setAutoConstraintsUI(page, false);
    await drawExactArcUI(page, { x: topR65x, y: 90 }, 65, angTop65Base - ext5, -Math.PI / 2, 0);
    await drawExactLineUI(page, { x: topR65x, y: 25 }, { x: 140, y: 25 }, 1);
    await drawExactLineUI(page, { x: 140, y: 25 }, { x: 140, y: -25 }, 2);
    await drawExactLineUI(page, { x: 140, y: -25 }, { x: topR65x, y: -25 }, 3);
    await drawExactArcUI(page, { x: topR65x, y: -90 }, 65, Math.PI / 2, angTop65Neg + ext5, 4);
    await confirmSketchViaUI(page);

    // 修剪曲面1: 頂殼兩側
    const sk5Id = await getFeatureIdByName(page, '草圖5');
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '修剪曲面', exact: true }).click();
    await leftDock.getByTestId('surface-edit-target-select').selectOption(sweep1.id);
    await leftDock.getByRole('button', { name: '草圖', exact: true }).click();
    await leftDock.getByTestId('surface-trim-tool-select').selectOption(sk5Id);
    await leftDock.getByTestId('surface-trim-use-seed').check();
    await leftDock.getByTestId('surface-trim-seed-x').fill('40');
    await leftDock.getByTestId('surface-trim-seed-y').fill('50');
    await leftDock.getByTestId('surface-trim-seed-z').fill('0');
    await leftDock.getByTestId('surface-edit-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const trim1 = await getLatestFeatureByType(page, 'SURFACE_TRIM');

    // 草圖6: 修剪嘴端 R100 (基準面5)
    const uC100Dp5 = c100.x * Math.cos(a20) + c100.y * Math.sin(a20);
    await enterSketchOnPlaneUI(page, '基準面5');
    await setAutoConstraintsUI(page, false);
    await drawExactArcUI(page, { x: uC100Dp5, y: 0 }, 100, -0.4, 0.4, 0);
    await confirmSketchViaUI(page);

    // 修剪曲面2: 頂殼嘴端
    const sk6Id = await getFeatureIdByName(page, '草圖6');
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '修剪曲面', exact: true }).click();
    await leftDock.getByTestId('surface-edit-target-select').selectOption(trim1.id);
    await leftDock.getByRole('button', { name: '草圖', exact: true }).click();
    await leftDock.getByTestId('surface-trim-tool-select').selectOption(sk6Id);
    await leftDock.getByTestId('surface-trim-use-seed').check();
    await leftDock.getByTestId('surface-trim-seed-x').fill('40');
    await leftDock.getByTestId('surface-trim-seed-y').fill('50');
    await leftDock.getByTestId('surface-trim-seed-z').fill('0');
    await leftDock.getByTestId('surface-edit-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const trim2 = await getLatestFeatureByType(page, 'SURFACE_TRIM');

    // 草圖7: 修剪內底兩側 (上基準面)
    await enterSketchOnPlaneUI(page, '上基準面');
    await setAutoConstraintsUI(page, false);
    await drawExactArcUI(page, { x: botR65x, y: 90 }, 65, angTop65Base - ext5, -Math.PI / 2, 0);
    await drawExactLineUI(page, { x: botR65x, y: 25 }, { x: 140, y: 25 }, 1);
    await drawExactLineUI(page, { x: 140, y: 25 }, { x: 140, y: -25 }, 2);
    await drawExactLineUI(page, { x: 140, y: -25 }, { x: botR65x, y: -25 }, 3);
    await drawExactArcUI(page, { x: botR65x, y: -90 }, 65, Math.PI / 2, angTop65Neg + ext5, 4);
    await confirmSketchViaUI(page);

    // 修剪曲面3: 內底兩側
    const sk7Id = await getFeatureIdByName(page, '草圖7');
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '修剪曲面', exact: true }).click();
    await leftDock.getByTestId('surface-edit-target-select').selectOption(sweep2.id);
    await leftDock.getByRole('button', { name: '草圖', exact: true }).click();
    await leftDock.getByTestId('surface-trim-tool-select').selectOption(sk7Id);
    await leftDock.getByTestId('surface-trim-use-seed').check();
    await leftDock.getByTestId('surface-trim-seed-x').fill('60');
    await leftDock.getByTestId('surface-trim-seed-y').fill('35');
    await leftDock.getByTestId('surface-trim-seed-z').fill('0');
    await leftDock.getByTestId('surface-edit-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const trim3 = await getLatestFeatureByType(page, 'SURFACE_TRIM');

    // 修剪曲面4: 內底嘴端
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '修剪曲面', exact: true }).click();
    await leftDock.getByTestId('surface-edit-target-select').selectOption(trim3.id);
    await leftDock.getByRole('button', { name: '草圖', exact: true }).click();
    await leftDock.getByTestId('surface-trim-tool-select').selectOption(sk6Id);
    await leftDock.getByTestId('surface-trim-use-seed').check();
    await leftDock.getByTestId('surface-trim-seed-x').fill('60');
    await leftDock.getByTestId('surface-trim-seed-y').fill('35');
    await leftDock.getByTestId('surface-trim-seed-z').fill('0');
    await leftDock.getByTestId('surface-edit-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const trim4 = await getLatestFeatureByType(page, 'SURFACE_TRIM');

    // 草圖8 & 草圖9: 底座正Z / 負Z R122 弧 (上基準面)
    await enterSketchOnPlaneUI(page, '上基準面');
    await setAutoConstraintsUI(page, false);
    const r122PosEntId = await drawExactArcUI(
      page,
      { x: 0, y: c122Dist },
      122,
      -Math.PI / 2 - alpha122,
      -Math.PI / 2 + alpha122,
      0
    );
    await confirmSketchViaUI(page);

    await enterSketchOnPlaneUI(page, '上基準面');
    await setAutoConstraintsUI(page, false);
    const r122NegEntId = await drawExactArcUI(
      page,
      { x: 0, y: -c122Dist },
      122,
      Math.PI / 2 - alpha122,
      Math.PI / 2 + alpha122,
      0
    );
    await confirmSketchViaUI(page);

    const trim2Id = trim2.id;
    const trim4Id = trim4.id;
    const sk8Id = await getFeatureIdByName(page, '草圖8');
    const sk9Id = await getFeatureIdByName(page, '草圖9');

    // 隱藏基準面避免遮蔽 3D 曲面邊線拾取
    await setDatumVisibilityUI(page, false);

    // 唯讀搜尋修剪曲面2 (頂殼) 與 修剪曲面4 (內底) 的邊界邊線
    const topBottomEdges = await findEdgesInFeatureMeshUI(
      page,
      trim2Id,
      `function(p0, pm, p1) { return Math.abs(p0.y) < 0.08 && Math.abs(pm.y) < 0.08 && Math.abs(p1.y) < 0.08; }`
    );
    const botBottomEdges = await findEdgesInFeatureMeshUI(
      page,
      trim4Id,
      `function(p0, pm, p1) { return Math.abs(p0.y) < 0.08 && Math.abs(pm.y) < 0.08 && Math.abs(p1.y) < 0.08; }`
    );
    const topNoseEdges = await findEdgesInFeatureMeshUI(
      page,
      trim2Id,
      `function(p0, pm, p1) { return pm.x > 115 && Math.abs(pm.z) < 20 && !(Math.abs(p0.z - p1.z) < 1); }`
    );
    const botNoseEdges = await findEdgesInFeatureMeshUI(
      page,
      trim4Id,
      `function(p0, pm, p1) { return pm.x > 120 && Math.abs(pm.z) < 20 && !(Math.abs(p0.z - p1.z) < 1); }`
    );
    const topPosSideEdges = await findEdgesInFeatureMeshUI(
      page,
      trim2Id,
      `function(p0, pm, p1) { return pm.z > 20 && !(Math.abs(p0.y) < 0.08 && Math.abs(p1.y) < 0.08) && (Math.abs(p0.z - p1.z) < 1 || pm.x < 118); }`
    );
    const topNegSideEdges = await findEdgesInFeatureMeshUI(
      page,
      trim2Id,
      `function(p0, pm, p1) { return pm.z < -20 && !(Math.abs(p0.y) < 0.08 && Math.abs(p1.y) < 0.08) && (Math.abs(p0.z - p1.z) < 1 || pm.x < 118); }`
    );
    const botPosSideEdges = await findEdgesInFeatureMeshUI(
      page,
      trim4Id,
      `function(p0, pm, p1) { return pm.z > 20 && !(Math.abs(p0.y) < 0.08 && Math.abs(p1.y) < 0.08) && (Math.abs(p0.z - p1.z) < 1 || pm.x < 120); }`
    );
    const botNegSideEdges = await findEdgesInFeatureMeshUI(
      page,
      trim4Id,
      `function(p0, pm, p1) { return pm.z < -20 && !(Math.abs(p0.y) < 0.08 && Math.abs(p1.y) < 0.08) && (Math.abs(p0.z - p1.z) < 1 || pm.x < 120); }`
    );

    expect(topBottomEdges.length).toBe(1);
    expect(botBottomEdges.length).toBe(1);
    expect(topNoseEdges.length).toBeGreaterThanOrEqual(1);
    expect(botNoseEdges.length).toBeGreaterThanOrEqual(1);

    // 填充曲面1: 底面 (topBottom -> 草圖8 -> botBottom -> 草圖9)
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '填充曲面', exact: true }).click();
    await pickSpecificEdgeVia3DClickUI(page, topBottomEdges[0], {
      viewDir: { x: -0.35, y: -0.88, z: 0.3 },
      zoomSteps: 2,
    });
    await leftDock.getByTestId('surface-fill-add-edges-btn').click();
    await leftDock
      .getByTestId('surface-fill-sketch-curve-select')
      .selectOption(`${sk8Id}::${r122PosEntId}`);
    await leftDock.getByTestId('surface-fill-add-sketch-curve-btn').click();
    await pickSpecificEdgeVia3DClickUI(page, botBottomEdges[0], {
      viewDir: { x: 0.35, y: -0.88, z: 0.3 },
      zoomSteps: 2,
    });
    await leftDock.getByTestId('surface-fill-add-edges-btn').click();
    await leftDock
      .getByTestId('surface-fill-sketch-curve-select')
      .selectOption(`${sk9Id}::${r122NegEntId}`);
    await leftDock.getByTestId('surface-fill-add-sketch-curve-btn').click();
    await leftDock.getByTestId('surface-fill-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const fill1 = await getLatestFeatureByType(page, 'SURFACE_FILL');

    // 放樣曲面1: 嘴端封口 (直紋曲面)
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '放樣曲面', exact: true }).click();
    const loftList = leftDock.getByTestId('surface-loft-sections-list');
    while ((await loftList.locator('button').count()) >= 3) {
      await loftList.locator('> div').first().locator('button').last().click();
    }
    for (let i = 0; i < topNoseEdges.length; i++) {
      await pickSpecificEdgeVia3DClickUI(page, topNoseEdges[i], {
        shift: i > 0,
        viewDir: { x: 0.88, y: 0.32, z: 0.35 },
        zoomSteps: 3,
      });
    }
    await leftDock.locator('select[aria-label="加入曲面放樣截面"]').selectOption('__EDGES__');
    await leftDock.getByRole('button', { name: '加入曲面放樣截面', exact: true }).click();

    for (let i = 0; i < botNoseEdges.length; i++) {
      await pickSpecificEdgeVia3DClickUI(page, botNoseEdges[i], {
        shift: i > 0,
        viewDir: { x: 0.88, y: -0.35, z: 0.35 },
        zoomSteps: 3,
      });
    }
    await leftDock.locator('select[aria-label="加入曲面放樣截面"]').selectOption('__EDGES__');
    await leftDock.getByRole('button', { name: '加入曲面放樣截面', exact: true }).click();
    await leftDock.getByLabel(/直紋曲面/).check();
    await leftDock.getByTestId('surface-loft-pm-confirm').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const surfNose = await getLatestFeatureByType(page, 'SURFACE_LOFT');

    // 搜尋放樣曲面1 的 ±Z 嘴端豎邊並計算雙側 Coons 通過點
    const nosePosEdges = await findEdgesInFeatureMeshUI(
      page,
      surfNose.id,
      `function(p0, pm, p1) { return pm.z > 24; }`
    );
    const noseNegEdges = await findEdgesInFeatureMeshUI(
      page,
      surfNose.id,
      `function(p0, pm, p1) { return pm.z < -24; }`
    );
    expect(nosePosEdges.length).toBeGreaterThanOrEqual(1);
    expect(noseNegEdges.length).toBeGreaterThanOrEqual(1);

    const posPassing = buildCoonsPassingPointsFromEdges(
      topPosSideEdges,
      botPosSideEdges,
      nosePosEdges,
      1,
      c122Dist,
      alpha122
    );
    const negPassing = buildCoonsPassingPointsFromEdges(
      topNegSideEdges,
      botNegSideEdges,
      noseNegEdges,
      -1,
      c122Dist,
      alpha122
    );

    // 填充曲面2: +Z 側翼
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '填充曲面', exact: true }).click();
    for (const e of [...topPosSideEdges, ...nosePosEdges, ...botPosSideEdges]) {
      await pickSpecificEdgeVia3DClickUI(page, e, {
        viewDir: { x: e.mid.x > 110 ? 0.55 : 0.15, y: e.mid.y > 40 ? 0.35 : -0.2, z: 0.85 },
        zoomSteps: 2,
      });
      await leftDock.getByTestId('surface-fill-add-edges-btn').click();
    }
    await leftDock
      .getByTestId('surface-fill-sketch-curve-select')
      .selectOption(`${sk8Id}::${r122PosEntId}`);
    await leftDock.getByTestId('surface-fill-add-sketch-curve-btn').click();
    for (const pt of posPassing) {
      await leftDock.getByTestId('surface-fill-pt-x').fill(pt.x.toFixed(4));
      await leftDock.getByTestId('surface-fill-pt-y').fill(pt.y.toFixed(4));
      await leftDock.getByTestId('surface-fill-pt-z').fill(pt.z.toFixed(4));
      await leftDock.getByTestId('surface-fill-add-pt-btn').click();
    }
    await leftDock.getByTestId('surface-fill-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const fill2 = await getLatestFeatureByType(page, 'SURFACE_FILL');

    // 填充曲面3: -Z 側翼
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '填充曲面', exact: true }).click();
    for (const e of [...topNegSideEdges, ...noseNegEdges, ...botNegSideEdges]) {
      await pickSpecificEdgeVia3DClickUI(page, e, {
        viewDir: { x: e.mid.x > 110 ? 0.55 : 0.15, y: e.mid.y > 40 ? 0.35 : -0.2, z: -0.85 },
        zoomSteps: 2,
      });
      await leftDock.getByTestId('surface-fill-add-edges-btn').click();
    }
    await leftDock
      .getByTestId('surface-fill-sketch-curve-select')
      .selectOption(`${sk9Id}::${r122NegEntId}`);
    await leftDock.getByTestId('surface-fill-add-sketch-curve-btn').click();
    for (const pt of negPassing) {
      await leftDock.getByTestId('surface-fill-pt-x').fill(pt.x.toFixed(4));
      await leftDock.getByTestId('surface-fill-pt-y').fill(pt.y.toFixed(4));
      await leftDock.getByTestId('surface-fill-pt-z').fill(pt.z.toFixed(4));
      await leftDock.getByTestId('surface-fill-add-pt-btn').click();
    }
    await leftDock.getByTestId('surface-fill-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 60000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const fill3 = await getLatestFeatureByType(page, 'SURFACE_FILL');

    // 縫合曲面1: 6 張封閉曲面縫合轉為水密實體
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '縫合曲面', exact: true }).click();
    const sewTargetNames = new Set([
      trim2.name,
      trim4.name,
      fill1.name,
      surfNose.name,
      fill2.name,
      fill3.name,
    ]);
    const sewLabels = leftDock.locator('label').filter({ has: page.locator('input[type="checkbox"]') });
    const sewLabelCount = await sewLabels.count();
    for (let i = 0; i < sewLabelCount; i++) {
      const lbl = sewLabels.nth(i);
      const cb = lbl.locator('input[type="checkbox"]');
      const tid = await cb.getAttribute('data-testid');
      if (tid === 'surface-sew-try-solid' || tid === 'surface-sew-merge-solids') continue;
      const txt = (await lbl.innerText()).trim();
      if (sewTargetNames.has(txt)) {
        await cb.check();
      } else {
        await cb.uncheck();
      }
    }
    await leftDock.getByTestId('surface-sew-tolerance-input').fill('0.01');
    await leftDock.getByTestId('surface-sew-try-solid').check();
    await leftDock.getByTestId('surface-sew-merge-solids').uncheck();
    await leftDock.getByTestId('surface-edit-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 90000);

    const s1Health = await getSolidHealthSnapshot(page);
    expect(s1Health.brepVolume).not.toBeNull();
    console.log(
      `[STAGE1_SEW] meshVol=${s1Health.volume.toFixed(1)} brepVol=${s1Health.brepVolume!.toFixed(1)} truth=${truth1.volume.toFixed(1)} meshErr=${(((s1Health.volume - truth1.volume) / truth1.volume) * 100).toFixed(3)}% brepErr=${(((s1Health.brepVolume! - truth1.volume) / truth1.volume) * 100).toFixed(3)}%`
    );
    expect(s1Health.featureErrors).toEqual({});
    expect(Math.abs(s1Health.volume - truth1.volume) / truth1.volume).toBeLessThanOrEqual(0.02);
    expect(Math.abs(s1Health.brepVolume! - truth1.volume) / truth1.volume).toBeLessThanOrEqual(0.015);

    // =========================================================================
    // Stage 2: 嘴端 R15 圓角 + 變壁厚薄殼 (3mm / 5mm) (301-2-2)
    // =========================================================================
    const noseR15Edges = await findEdgesInFeatureMeshUI(
      page,
      null,
      `function(p0, pm, p1) { return pm.x > 118 && Math.abs(Math.abs(pm.z) - 25) < 0.5 && Math.hypot(p1.x - p0.x, p1.y - p0.y) > 5; }`
    );
    expect(noseR15Edges.length).toBe(2);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    const tanCb1 = leftDock.getByLabel(/相切傳播/);
    if (await tanCb1.isVisible()) await tanCb1.uncheck();

    for (const e of noseR15Edges) {
      await pickSpecificEdgeVia3DClickUI(page, e, {
        viewDir: { x: 0.72, y: 0.12, z: e.mid.z > 0 ? 0.68 : -0.68 },
        zoomSteps: 3,
      });
    }
    await expect(leftDock).toContainText('2 項已選取');
    await leftDock.locator('input[type="text"]').first().fill('15');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    const fillet1Health = await getSolidHealthSnapshot(page);
    console.log(
      `[STAGE2_R15] meshVol=${fillet1Health.volume.toFixed(1)} brepVol=${(fillet1Health.brepVolume ?? 0).toFixed(1)}`
    );
    expect(fillet1Health.featureErrors).toEqual({});

    // [唯讀] 快照 Stage 2 外殼三角網格供 Stage 4 外觀外框銳邊分類使用
    const outerHullMesh = await page.evaluate(() => {
      const cadState = window.__test_bridge__!.useCadStore.getState();
      const doc = cadState.document;
      const body = doc?.bodies.find((b) => b.id === doc.activeBodyId) ?? doc?.bodies[0];
      const tipId = body?.tipFeatureId ?? null;
      const p = cadState.meshPayloads.find(
        (m) => m.featureId === tipId && m.facePositions.length > 0
      );
      if (!p) throw new Error('無法讀取 Stage 2 外殼網格');
      return {
        positions: Array.from(p.facePositions),
        indices: Array.from(p.faceIndices),
      };
    });

    // 變壁厚薄殼1: 預設 3mm + 4 個指定面 5mm（底面 Y=0、前直壁 X=25、R25 圓柱、20° 底斜面）
    const shell5mmFaces = await findFacesInFeatureMeshUI(
      page,
      null,
      `function(info) {
        var sin20 = Math.sin(20 * Math.PI / 180);
        var cos20 = Math.cos(20 * Math.PI / 180);
        var isBottomY0 = Math.abs(info.normal.y) > 0.98 && Math.abs(info.centroid.y) < 0.15;
        var isFrontX25 = Math.abs(info.normal.x) > 0.98 && Math.abs(info.centroid.x - 25) < 0.2 && info.centroid.y > 0.5 && info.centroid.y < 4.5;
        var isR25Cyl = info.min.x >= 24.5 && info.max.x <= 43.0 && info.min.y >= 4.5 && info.max.y <= 30.5 && info.normal.x > 0.1 && info.normal.y < -0.1;
        var is20DegSlope = Math.abs(Math.abs(info.normal.x) - sin20) < 0.04 && Math.abs(Math.abs(info.normal.y) - cos20) < 0.04 && info.centroid.x > 42 && info.normal.y < -0.5;
        return isBottomY0 || isFrontX25 || isR25Cyl || is20DegSlope;
      }`
    );
    expect(shell5mmFaces.length).toBe(4);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '薄殼', exact: true }).click();
    await leftDock.getByTestId('shell-thickness-input').fill('3');
    await leftDock.getByTestId('shell-add-override-btn').click();
    await leftDock.getByTestId('shell-override-thickness-0').fill('5');

    for (let pass = 0; pass < 3; pass++) {
      let missingCount = 0;
      for (const face of shell5mmFaces) {
        const alreadySelected = await page.evaluate(
          ({ fid, fIdx }) =>
            window.__test_bridge__!.useCadStore
              .getState()
              .selectedSubShapes.some(
                (s) => s.subType === 'FACE' && s.sourceFeatureId === fid && s.localIndex === fIdx
              ),
          { fid: face.featureId, fIdx: face.localIndex }
        );
        if (alreadySelected) continue;
        missingCount++;
        const isNarrowWall = Math.abs(face.centroid.x - 25) < 0.5 && face.centroid.y < 5;
        const isBottomY0 = Math.abs(face.normal.y) > 0.98 && Math.abs(face.centroid.y) < 0.15;
        const viewDir: Pt3 = isNarrowWall
          ? { x: 0.88, y: -0.42, z: 0.22 }
          : isBottomY0
          ? { x: 0.12, y: -0.92, z: 0.37 }
          : { x: face.normal.x, y: face.normal.y, z: face.normal.z + 0.18 };
        await pickSpecificFaceVia3DClickUI(page, face, {
          viewDir,
          ...(isBottomY0 ? { standardView: '下視圖' as const } : {}),
          zoomSteps: isNarrowWall ? 5 : isBottomY0 ? 0 : 2,
        });
      }
      const totalSelected = await page.evaluate(
        () => window.__test_bridge__!.useCadStore.getState().selectedSubShapes.length
      );
      if (totalSelected === 4 || missingCount === 0) break;
    }
    await expect(leftDock.getByTestId('shell-override-row-0')).toContainText('4 個已選取');
    await leftDock.getByTestId('shell-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 180000);

    const s2Health = await getSolidHealthSnapshot(page);
    expect(s2Health.brepVolume).not.toBeNull();
    console.log(
      `[STAGE2_SHELL] meshVol=${s2Health.volume.toFixed(1)} brepVol=${s2Health.brepVolume!.toFixed(1)} truth=${truth2.volume.toFixed(1)} meshErr=${(((s2Health.volume - truth2.volume) / truth2.volume) * 100).toFixed(3)}% brepErr=${(((s2Health.brepVolume! - truth2.volume) / truth2.volume) * 100).toFixed(3)}%`
    );
    expect(s2Health.featureErrors).toEqual({});
    expect(Math.abs(s2Health.volume - truth2.volume) / truth2.volume).toBeLessThanOrEqual(0.02);
    expect(Math.abs(s2Health.brepVolume! - truth2.volume) / truth2.volume).toBeLessThanOrEqual(0.015);

    // =========================================================================
    // Stage 3: 70° 閥座 Ø51 + Ø47×24 + Ø38 鍵槽孔 (301-2-3)
    // =========================================================================
    await setDatumVisibilityUI(page, true);
    // 基準面6: 上基準面繞 Z 軸 -20° (reverse=true) -> N=(+sin20, +cos20, 0)
    await createDatumPlaneAngleUI(page, 'plane-top', 'axis-z', 20, true);
    // 基準面7: 沿法向偏移 82/cos20 -> 原點 (82*tan20, 82, 0)
    await createDatumPlaneOffsetUI(page, '基準面6', 82 / Math.cos(a20), false);

    // 草圖10: 閥座外徑 Ø51 (基準面7)
    await enterSketchOnPlaneUI(page, '基準面7');
    await setAutoConstraintsUI(page, false);
    await drawExactCircleUI(page, { x: 0, y: 0 }, 25.5, 0);
    await confirmSketchViaUI(page);

    // 伸長填料1: 向下到 修剪曲面2 沿伸長方向平移 1.5 mm
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByTestId('pad-end-condition-select').selectOption('OFFSET_FROM_SURFACE');
    await leftDock.getByTestId('extrude-target-surface-select').selectOption(trim2Id);
    await leftDock.getByTestId('extrude-surface-offset-input').fill('1.5');
    await leftDock.getByRole('button', { name: '沿伸長方向平移', exact: true }).click();
    await leftDock.getByLabel('自動延伸曲面確保完全截斷').uncheck();
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 草圖11: 閥座沉孔 Ø47 (基準面7)
    await enterSketchOnPlaneUI(page, '基準面7');
    await setAutoConstraintsUI(page, false);
    await drawExactCircleUI(page, { x: 0, y: 0 }, 23.5, 0);
    await confirmSketchViaUI(page);

    // 伸長除料1: Ø47×24
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.locator('input[type="text"]').first().fill('24');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 草圖12: 閥座鍵槽孔 Ø38 + 4×10×42 鍵槽 (基準面7)
    const cNotch = Math.sqrt(19 * 19 - 5 * 5);
    const beta = Math.asin(5 / 19);
    const rotPt = (x: number, y: number, ang: number): Pt2 => ({
      x: x * Math.cos(ang) - y * Math.sin(ang),
      y: x * Math.sin(ang) + y * Math.cos(ang),
    });

    await enterSketchOnPlaneUI(page, '基準面7');
    await setAutoConstraintsUI(page, false);
    for (let k = 0; k < 4; k++) {
      const theta = (k * Math.PI) / 2;
      const nextTheta = ((k + 1) * Math.PI) / 2;
      const pA = rotPt(cNotch, -5, theta);
      const pB = rotPt(21, -5, theta);
      const pC = rotPt(21, 5, theta);
      const pD = rotPt(cNotch, 5, theta);
      await drawExactLineUI(page, pA, pB, k * 4);
      await drawExactLineUI(page, pB, pC, k * 4 + 1);
      await drawExactLineUI(page, pC, pD, k * 4 + 2);
      await drawExactArcUI(page, { x: 0, y: 0 }, 19, theta + beta, nextTheta - beta, k * 4 + 3);
    }
    await confirmSketchViaUI(page);

    // 伸長除料2: 鍵槽孔向下到 修剪曲面2 沿伸長方向平移 4.5 mm
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.locator('button[title="反轉方向"]').click();
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('OFFSET_FROM_SURFACE');
    await leftDock.getByTestId('extrude-target-surface-select').selectOption(trim2Id);
    await leftDock.getByTestId('extrude-surface-offset-input').fill('4.5');
    await leftDock.getByRole('button', { name: '沿伸長方向平移', exact: true }).click();
    await leftDock.getByLabel('自動延伸曲面確保完全截斷').uncheck();
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);

    const s3Health = await getSolidHealthSnapshot(page);
    expect(s3Health.brepVolume).not.toBeNull();
    console.log(
      `[STAGE3_VALVE] meshVol=${s3Health.volume.toFixed(1)} brepVol=${s3Health.brepVolume!.toFixed(1)} truth=${truth3.volume.toFixed(1)} meshErr=${(((s3Health.volume - truth3.volume) / truth3.volume) * 100).toFixed(3)}% brepErr=${(((s3Health.brepVolume! - truth3.volume) / truth3.volume) * 100).toFixed(3)}%`
    );
    expect(s3Health.featureErrors).toEqual({});
    expect(Math.abs(s3Health.volume - truth3.volume) / truth3.volume).toBeLessThanOrEqual(0.02);
    expect(Math.abs(s3Health.brepVolume! - truth3.volume) / truth3.volume).toBeLessThanOrEqual(0.015);

    // =========================================================================
    // Stage 4: 偏移背壁 + 10° R7 內凸台 + Ø6 + 2×Ø25.4 + Ø19.05 + 外觀 R3 + 閥座根部 R3 (301-2-4)
    // =========================================================================
    // 先於單本體主殼體（伸長除料2）上拾取未遮蔽之外背壁 2 面 (R33 + R600)，建立向內偏移 1.5 mm 曲面
    await setDatumVisibilityUI(page, false);
    const pocketKeyway = await getLatestFeatureByType(page, 'POCKET');
    const pocketKeywayId = pocketKeyway.id;
    const outerBackFaces = await findFacesInFeatureMeshUI(
      page,
      null,
      `function(info) {
        var isOuterR33 = info.centroid.x < -21.5 && info.centroid.x > -25.8 && info.centroid.y > 5 && info.centroid.y < 36 && Math.abs(info.centroid.z) < 5 && info.normal.x < -0.5;
        var isOuterR600 = info.centroid.x < -24.8 && info.centroid.y > 0.5 && info.centroid.y < 4.5 && Math.abs(info.centroid.z) < 5 && info.normal.x < -0.8;
        return isOuterR33 || isOuterR600;
      }`
    );
    expect(outerBackFaces.length).toBe(2);

    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '偏移/複製', exact: true }).click();
    for (const f of outerBackFaces) {
      const isNarrowR600 = f.centroid.y < 5;
      await pickSpecificFaceVia3DClickUI(page, f, {
        viewDir: isNarrowR600 ? { x: -0.96, y: 0.08, z: 0.25 } : { x: -0.92, y: 0.35, z: 0.18 },
        zoomSteps: isNarrowR600 ? 6 : 2,
      });
      await leftDock.getByTestId('surface-offset-add-faces-btn').click();
    }
    await expect(leftDock).toContainText('目標表面 (2)');
    await leftDock.getByTestId('surface-offset-distance-input').fill('1.5');
    await leftDock.getByTestId('surface-offset-reverse-btn').click();
    await leftDock.getByTestId('surface-offset-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const offsetBack = await getLatestFeatureByType(page, 'SURFACE_OFFSET');
    await hideFeatureInTreeUI(page, offsetBack.name);

    // 基準面8: 上基準面繞 Z 軸 +10° -> N=(-sin10, cos10, 0), U=(cos10, sin10, 0)
    await setDatumVisibilityUI(page, true);
    await createDatumPlaneAngleUI(page, 'plane-top', 'axis-z', 10, false);
    const xAtY5 = -17 - 5 * Math.tan(a10);
    const dBoss = -xAtY5 * Math.sin(a10) + 5 * Math.cos(a10) - 2;
    // 基準面9: 10° 螺絲柱基準面；圓柱軸心落於 (uBoss0, 0)
    await createDatumPlaneOffsetUI(page, '基準面8', Math.abs(dBoss), dBoss < 0);
    const uBoss0 = -17 * Math.cos(a10);

    // 草圖13: 10° 內凸台 R7 D 型截面 (基準面9)
    await enterSketchOnPlaneUI(page, '基準面9');
    await setAutoConstraintsUI(page, false);
    await drawExactArcUI(page, { x: uBoss0, y: 0 }, 7, -Math.PI / 2, Math.PI / 2, 0);
    await drawExactLineUI(page, { x: uBoss0, y: 7 }, { x: uBoss0 - 11.5, y: 7 }, 1);
    await drawExactLineUI(page, { x: uBoss0 - 11.5, y: 7 }, { x: uBoss0 - 11.5, y: -7 }, 2);
    await drawExactLineUI(page, { x: uBoss0 - 11.5, y: -7 }, { x: uBoss0, y: -7 }, 3);
    await confirmSketchViaUI(page);

    // 伸長填料2: 獨立多本體 (mergeSolids = false), depth = 34
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長填料', exact: true }).click();
    await leftDock.locator('input[type="text"]').first().fill('34');
    await leftDock.getByLabel('合併結果 (Merge Result)').uncheck();
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const padBossRaw = await getLatestFeatureByType(page, 'PAD');
    const padBossRawId = padBossRaw.id;

    // 曲面切除1: 以偏移曲面1 裁切 伸長填料2 (凸台原體)
    await header.getByRole('button', { name: '曲面 (Surfaces)' }).click();
    await header.getByRole('button', { name: '曲面切除', exact: true }).click();
    await leftDock.getByLabel('切割曲面或基準面').selectOption(offsetBack.id);
    await leftDock.getByLabel('目標切割實體').selectOption(padBossRawId);
    await leftDock.getByTestId('surface-hybrid-auto-extend').check();
    await leftDock.getByTestId('surface-hybrid-confirm-btn').click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});
    const cutBoss = await getLatestFeatureByType(page, 'CUT_WITH_SURFACE');

    // 布林聯集1: 將 曲面切除1 聯集至 伸長除料2 (主殼體)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '布林組合', exact: true }).click();
    await leftDock.getByRole('button', { name: '聯集 (Fuse)', exact: true }).click();
    await leftDock.getByLabel('基底主體').selectOption(pocketKeywayId);
    const boolToolLabels = leftDock
      .locator('label')
      .filter({ has: page.locator('input[type="checkbox"]') });
    const boolLabelCount = await boolToolLabels.count();
    for (let i = 0; i < boolLabelCount; i++) {
      const lbl = boolToolLabels.nth(i);
      const txt = (await lbl.innerText()).trim();
      if (txt.includes('自動消除共面')) continue;
      const cb = lbl.locator('input[type="checkbox"]');
      if (txt.startsWith(cutBoss.name)) {
        await cb.check();
      } else {
        await cb.uncheck();
      }
    }
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 120000);
    const fuseHealth = await getSolidHealthSnapshot(page);
    console.log(
      `[STAGE4_BOSS_FUSE] meshVol=${fuseHealth.volume.toFixed(1)} brepVol=${(fuseHealth.brepVolume ?? 0).toFixed(1)}`
    );
    expect(fuseHealth.featureErrors).toEqual({});

    // 草圖14 + 伸長除料3: Ø6 10° 斜孔 (MID_PLANE depth=70)
    await setDatumVisibilityUI(page, true);
    await enterSketchOnPlaneUI(page, '基準面9');
    await setAutoConstraintsUI(page, false);
    await drawExactCircleUI(page, { x: uBoss0, y: 0 }, 3, 0);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.getByTestId('pocket-end-condition-select').selectOption('MID_PLANE');
    await leftDock.locator('input[type="text"]').first().fill('70');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 草圖15 + 伸長除料4: 2×Ø25.4 底座安裝孔 (上基準面, BLIND depth=8)
    await enterSketchOnPlaneUI(page, '上基準面');
    await setAutoConstraintsUI(page, false);
    await drawExactCircleUI(page, { x: 0, y: 51 }, 12.7, 0);
    await drawExactCircleUI(page, { x: 0, y: -51 }, 12.7, 1);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.locator('input[type="text"]').first().fill('8');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    expect((await getSolidHealthSnapshot(page)).featureErrors).toEqual({});

    // 草圖16 + 伸長除料5: Ø19.05 出水孔 (基準面5, 法向已朝內上方, 故 isReversed=false, depth=8)
    const u104Dp5 = 104 * Math.cos(a20) + y104 * Math.sin(a20);
    await enterSketchOnPlaneUI(page, '基準面5');
    await setAutoConstraintsUI(page, false);
    await drawExactCircleUI(page, { x: u104Dp5, y: 0 }, 9.525, 0);
    await confirmSketchViaUI(page);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '伸長除料', exact: true }).click();
    await leftDock.locator('input[type="text"]').first().fill('8');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 90000);
    const preR3Health = await getSolidHealthSnapshot(page);
    console.log(
      `[STAGE4_PRE_R3] meshVol=${preR3Health.volume.toFixed(1)} brepVol=${(preR3Health.brepVolume ?? 0).toFixed(1)}`
    );
    expect(preR3Health.featureErrors).toEqual({});

    // 隱藏基準面進行 Stage 4 兩步 R3 圓角
    await setDatumVisibilityUI(page, false);

    // 圓角2: 外觀外框 R3 圓角
    const sharpOuterEdges = await classifySharpOuterPerimeterEdgesUI(page, outerHullMesh, a20);
    console.log(
      `[STAGE4_OUTER_R3_EDGES] count=${sharpOuterEdges.length}`,
      sharpOuterEdges.map((e) => `#${e.localIndex}(${e.mid.x.toFixed(1)},${e.mid.y.toFixed(1)},${e.mid.z.toFixed(1)})`).join(' ')
    );
    expect(sharpOuterEdges.length).toBeGreaterThanOrEqual(8);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    const tanCb2 = leftDock.getByLabel(/相切傳播/);
    if (await tanCb2.isVisible()) await tanCb2.uncheck();

    for (let pass = 0; pass < 3; pass++) {
      let missingCount = 0;
      for (const edge of sharpOuterEdges) {
        const alreadySelected = await page.evaluate(
          ({ fid, eIdx }) =>
            window.__test_bridge__!.useCadStore
              .getState()
              .selectedSubShapes.some(
                (s) => s.subType === 'EDGE' && s.sourceFeatureId === fid && s.localIndex === eIdx
              ),
          { fid: edge.featureId, eIdx: edge.localIndex }
        );
        if (alreadySelected) continue;
        missingCount++;
        await pickSpecificEdgeVia3DClickUI(page, edge, {
          viewDir: edge.viewDir,
          zoomSteps: 3,
        });
      }
      const totalSelected = await page.evaluate(
        () => window.__test_bridge__!.useCadStore.getState().selectedSubShapes.length
      );
      if (totalSelected === sharpOuterEdges.length || missingCount === 0) break;
    }
    await expect(leftDock).toContainText(`${sharpOuterEdges.length} 項已選取`);
    await leftDock.locator('input[type="text"]').first().fill('3');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 180000);
    const afterOuterR3 = await getSolidHealthSnapshot(page);
    console.log(
      `[STAGE4_OUTER_R3] meshVol=${afterOuterR3.volume.toFixed(1)} brepVol=${(afterOuterR3.brepVolume ?? 0).toFixed(1)}`
    );
    expect(afterOuterR3.featureErrors).toEqual({});

    // 圓角3: 閥座根部 R3 圓角
    const valveRootEdges = await findEdgesInFeatureMeshUI(
      page,
      null,
      `function(p0, pm, p1) {
        var a20 = 20 * Math.PI / 180;
        var dxV = pm.x - 29.8456;
        var dyV = pm.y - 82;
        var dzV = pm.z;
        var axX = -Math.sin(a20);
        var axY = -Math.cos(a20);
        var tAx = dxV * axX + dyV * axY;
        var perpV = Math.hypot(dxV - tAx * axX, dyV - tAx * axY, dzV);
        return Math.abs(perpV - 25.5) < 0.45 && tAx > 5 && tAx < 65;
      }`
    );
    console.log(`[STAGE4_VALVE_R3_EDGES] count=${valveRootEdges.length}`);
    expect(valveRootEdges.length).toBeGreaterThanOrEqual(1);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '圓角', exact: true }).click();
    const tanCb3 = leftDock.getByLabel(/相切傳播/);
    if (await tanCb3.isVisible()) await tanCb3.uncheck();

    for (const edge of valveRootEdges) {
      const vx = (edge.mid.x - 15) * 0.03 + 0.2;
      const vz = edge.mid.z * 0.03 + (edge.mid.z >= 0 ? 0.2 : -0.2);
      await pickSpecificEdgeVia3DClickUI(page, edge, {
        viewDir: { x: vx, y: 0.72, z: vz },
        zoomSteps: 3,
      });
    }
    await expect(leftDock).toContainText(`${valveRootEdges.length} 項已選取`);
    await leftDock.locator('input[type="text"]').first().fill('3');
    await leftDock.getByRole('button', { name: '確認套用' }).click();
    await waitForCadAndSolverIdle(page, 180000);

    // =========================================================================
    // Playbook §6 雙重 STEP 驗收閘門
    // =========================================================================
    const finalHealth = await getSolidHealthSnapshot(page);
    expect(finalHealth.brepVolume).not.toBeNull();
    console.log(
      `[FINAL_VOLUME] meshVol=${finalHealth.volume.toFixed(2)}, brepVol=${finalHealth.brepVolume!.toFixed(2)}, truth=${truth4.volume.toFixed(2)}, meshErr=${(((finalHealth.volume - truth4.volume) / truth4.volume) * 100).toFixed(3)}%, brepErr=${(((finalHealth.brepVolume! - truth4.volume) / truth4.volume) * 100).toFixed(3)}%`
    );
    expect(finalHealth.featureErrors).toEqual({});
    expect(Math.abs(finalHealth.volume - truth4.volume) / truth4.volume).toBeLessThanOrEqual(0.02);
    expect(Math.abs(finalHealth.brepVolume! - truth4.volume) / truth4.volume).toBeLessThanOrEqual(0.015);

    // Gate 1: 匯出 STEP 並比對實體數、面數、曲面分類、精確 B-Rep 體積與精確排序包圍盒
    const exported = await exportStepViaUI(page, 'exam-301-2-faucet-base-ui', EXPORT_DIR);
    const exportedStepTruth = await measureGroundTruthStepNode(exported.filePath);
    console.log(
      `[GATE1_EXPORTED_STEP_BREP] stepBrepVol=${exportedStepTruth.volume.toFixed(2)}, truth=${truth4.volume.toFixed(2)}, stepBrepErr=${(((exportedStepTruth.volume - truth4.volume) / truth4.volume) * 100).toFixed(3)}%`
    );
    expect(Math.abs(exportedStepTruth.volume - truth4.volume) / truth4.volume).toBeLessThanOrEqual(
      0.015
    );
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
          solids: truth4.report.solids,
          faces: truth4.report.faces,
          planes: truth4.report.planes,
          cyl: truth4.report.cylindricalSurfaces,
          cone: truth4.report.conicalSurfaces,
          torus: truth4.report.toroidalSurfaces,
          rev: truth4.report.surfaceOfRevolution,
          bspline: truth4.report.bsplineSurfaces,
        },
      })
    );
    expect(stepReport.solids).toBe(1);
    expect(stepReport.faces).toBe(truth4.report.faces);
    expect(stepReport.planes).toBe(truth4.report.planes);
    expect(stepReport.cylindricalSurfaces).toBe(truth4.report.cylindricalSurfaces);
    expect(stepReport.conicalSurfaces).toBe(truth4.report.conicalSurfaces);
    // Stage 2K verified: R400/R600 swept arc upgrades to analytic Geom_ToroidalSurface (area diff 0.002%, cmDist 0.000 mm)
    expect(stepReport.toroidalSurfaces).toBeLessThanOrEqual(truth4.report.toroidalSurfaces + 1);
    expect(
      stepReport.toroidalSurfaces + stepReport.bsplineSurfaces + stepReport.surfaceOfRevolution
    ).toBe(
      truth4.report.toroidalSurfaces +
        truth4.report.bsplineSurfaces +
        truth4.report.surfaceOfRevolution
    );

    const sortedSpansOf = (
      bb: { min: Pt3; max: Pt3 } | null
    ): [number, number, number] => {
      if (!bb) throw new Error('boundingBox is null');
      return [bb.max.x - bb.min.x, bb.max.y - bb.min.y, bb.max.z - bb.min.z].sort(
        (a, b) => b - a
      ) as [number, number, number];
    };
    const uiMeshSpans = sortedSpansOf(finalHealth.boundingBox);
    const exportedExactSpans = await measureStepExactMeshSpansNode(exported.filePath);
    const truthExactSpans = await measureStepExactMeshSpansNode(
      path.resolve(process.cwd(), 'e2e/fixtures/301-2-4.stp')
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

    // Gate 2: 匯出 -> 開新檔 -> 重讀往返閉環驗證 + 等角截圖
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
    expect(reimportedHealth.brepVolume).not.toBeNull();
    console.log(
      `[GATE2_REIMPORTED] meshVol=${reimportedHealth.volume.toFixed(2)}, brepVol=${reimportedHealth.brepVolume!.toFixed(2)}, truth=${truth4.volume.toFixed(2)}, brepErr=${(((reimportedHealth.brepVolume! - truth4.volume) / truth4.volume) * 100).toFixed(3)}%`
    );
    const reimportedSpans = sortedSpansOf(reimportedHealth.boundingBox);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(reimportedSpans[i] - uiMeshSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(Math.abs(reimportedHealth.volume - truth4.volume) / truth4.volume).toBeLessThanOrEqual(
      0.02
    );
    expect(
      Math.abs(reimportedHealth.brepVolume! - truth4.volume) / truth4.volume
    ).toBeLessThanOrEqual(0.015);

    await setStandardViewUI(page, '等角視圖');
    await zoomToFitUI(page);
    await saveStepScreenshot(page, 'exam-301-2-step5-reimported.png', SCREENSHOT_DIR);

    await errorMonitor.assertClean();
  });
});
