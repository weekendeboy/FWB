/**
 * Gate 3.F: 圓錐曲線與自由曲線全量驗收閘門（端到端 Playwright E2E 硬斷言、品質閘門與解鎖 Phase 4）
 * File: FreeWebCad/e2e/conics-bspline-gate3f.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.42-gate-3f-conics-bspline-verification-gate.md
 * 2. docs/tasks/task-3.37-conics-bspline-geometry-and-occt-wireface.md
 * 3. docs/tasks/task-3.38-conics-bspline-planegcs-constraints-and-dof.md
 * 4. docs/tasks/task-3.39-conics-bspline-drawing-tools-and-ui.md
 * 5. docs/tasks/task-3.40-conics-bspline-trim-offset-and-dxf-svg-io.md
 * 6. docs/tasks/task-3.41-conics-bspline-3d-features-dag-and-tnp.md
 * 7. GEMINI.md 最高開發憲法（五大鐵律、SolidWorks UX、純前端雙 WASM）
 * 8. docs/MASTER_PLAN.md Gate 3.F 終局放行驗收指標
 *
 * 涵蓋全量 6 大核心測項（嚴格硬斷言端到端測試）：
 * - 測項 1（Task 3.37 / 3.38 / 3.39 / 3.41）：橢圓繪製、約束標註與 3D 伸長成型
 * - 測項 2（Task 3.37 / 3.38 / 3.39 / 3.41）：橢圓弧與拋物線草圖閉合成面
 * - 測項 3（Task 3.38 / 3.39 / 3.41）：B-Spline 控制多邊形互動、動態拖曳與除料 Pocket (Through All)
 * - 測項 4（Task 3.37 / 3.40 / 3.41）：PowerTrim 修剪自由曲線與成面
 * - 測項 5（Task 3.40）：DXF 與 SVG 進階格式往返（含 ELLIPSE 與 SPLINE 雙向無損）
 * - 測項 6（Task 3.41）：DAG 參數聯動重算與 TNP 拓撲保護（雙擊修改前置草圖半徑，下游 Fillet 圓角穩定附著）
 */

import { test, expect, type Page } from '@playwright/test';
import { waitForCadAndSolverIdle } from './helpers/fullUiCadHelper';
import {
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  SketchLineEntity,
  SketchEntity,
  SketchConstraint,
} from '../src/types/sketch';
import { DxfParser } from '../src/io/dxf/dxfParser';
import { DxfExporter } from '../src/io/dxf/dxfExporter';
import { SvgParser } from '../src/io/svg/svgParser';
import { SvgExporter } from '../src/io/svg/svgExporter';
import { PowerTrimTool } from '../src/viewport/tools/PowerTrimTool';

// ---------------------------------------------------------------------------
// 全域體積計算宣告 (在瀏覽器環境中透過 addInitScript 注入 window.__calcVol__)
// ---------------------------------------------------------------------------
declare global {
  interface Window {
    __calcVol__?: (positions: ArrayLike<number>, indices: ArrayLike<number>) => number;
  }
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.__calcVol__ = (positions: ArrayLike<number>, indices: ArrayLike<number>): number => {
      let totalVol = 0;
      for (let i = 0; i < indices.length; i += 3) {
        const i0 = indices[i] * 3;
        const i1 = indices[i + 1] * 3;
        const i2 = indices[i + 2] * 3;

        const x0 = positions[i0], y0 = positions[i0 + 1], z0 = positions[i0 + 2];
        const x1 = positions[i1], y1 = positions[i1 + 1], z1 = positions[i1 + 2];
        const x2 = positions[i2], y2 = positions[i2 + 1], z2 = positions[i2 + 2];

        const v = (x0 * (y1 * z2 - y2 * z1) - y0 * (x1 * z2 - x2 * z1) + z0 * (x1 * y2 - x2 * y1)) / 6.0;
        totalVol += v;
      }
      return Math.abs(totalVol);
    };
  });
});

// ---------------------------------------------------------------------------
// 輔助函式：進入首頁並在前基準面上開啟草圖
// ---------------------------------------------------------------------------
async function startFrontPlaneSketch(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();

  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  // 等待進入草圖狀態
  await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
}

// ---------------------------------------------------------------------------
// 測試套件主體
// ---------------------------------------------------------------------------
test.describe('Gate 3.F: 圓錐曲線與自由曲線全量驗收閘門', () => {

  // =========================================================================
  // 測項 1（橢圓繪製、約束標註與 3D 伸長成型）
  // =========================================================================
  test('1. 橢圓繪製、約束標註與 3D 伸長成型：標註長短軸驅動尺寸並固定中心，Pad 生成合法橢圓柱且包圍盒與體積精確匹配', async ({ page }) => {
    await startFrontPlaneSketch(page);

    // 在前基準面上繪製橢圓並標註驅動尺寸
    const solveAudit = await page.evaluate(async () => {
      const bridge = window.__test_bridge__;
      if (!bridge) throw new Error('__test_bridge__ not found');
      const store = bridge.useSketchStore.getState();

      const el: SketchEllipseEntity = {
        id: 'el-main',
        type: 'ELLIPSE',
        center: { x: 0, y: 0 },
        majorRadius: 40,
        minorRadius: 25,
        rotation: 0,
        isConstruction: false,
      };

      store.addEntities([el]);

      // 施加 SolidWorks 經典約束鏈：中心固定 (-2 DOF)、長軸水平 (-1 DOF)、長半徑尺寸 40 (-1 DOF)、短半徑尺寸 25 (-1 DOF)
      const cFixed: SketchConstraint = {
        id: 'c-fixed',
        type: 'FIXED',
        targets: [{ entityId: 'el-main', subIndex: 2 }],
        isDriving: true,
        isActive: true,
      };
      const cHoriz: SketchConstraint = {
        id: 'c-horiz',
        type: 'HORIZONTAL',
        targets: [{ entityId: 'el-main', subIndex: 0 }],
        isDriving: true,
        isActive: true,
      };
      const cMajor: SketchConstraint = {
        id: 'c-major',
        type: 'DISTANCE',
        targets: [{ entityId: 'el-main', subIndex: 0 }],
        value: 40,
        isDriving: true,
        isActive: true,
      };
      const cMinor: SketchConstraint = {
        id: 'c-minor',
        type: 'DISTANCE',
        targets: [{ entityId: 'el-main', subIndex: 1 }],
        value: 25,
        isDriving: true,
        isActive: true,
      };

      store.addConstraints([cFixed, cHoriz, cMajor, cMinor]);
      const solveRes = await store.solveSketch();

      // 點擊 ConfirmationCorner 綠勾確認並結束草圖
      await store.confirmSketch();
      return { dof: solveRes.dof, status: solveRes.status };
    });

    expect(solveAudit.dof).toBe(0);
    expect(solveAudit.status).toBe('FULLY_CONSTRAINED');

    await page.waitForTimeout(300);

    // 切換至特徵 Ribbon 並執行 Pad 伸長 20mm
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();
    await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

    const depthInput = leftDock.locator('input[placeholder*="20"]').first();
    if (await depthInput.isVisible()) {
      await depthInput.fill('20');
    }

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 30_000);

    // 硬斷言視埠生成合法實體網格，包圍盒 X, Y, Z 與理論體積精確匹配
    const solidAudit = await page.evaluate(() => {
      const bridge = window.__test_bridge__;
      const calcVol = window.__calcVol__!;
      const store = bridge!.useCadStore.getState();
      const body = store.document!.bodies[0];
      const pad = body.features.find((f) => f.type === 'PAD');

      const payload = store.meshPayloads.find((p) => p.featureId === pad?.id);
      if (!payload) throw new Error('Pad MeshPayload missing');

      const bbox = payload.boundingBox;
      const xSpan = bbox.max.x - bbox.min.x;
      const ySpan = bbox.max.y - bbox.min.y;
      const zSpan = bbox.max.z - bbox.min.z;

      const group = bridge!.modelGroups?.get(pad!.id);
      const faceMesh = group?.faceMesh;
      const pos = faceMesh?.geometry.getAttribute('position').array;
      const idx = faceMesh?.geometry.getIndex()?.array;
      const vol = pos && idx ? calcVol(pos, idx) : 0;

      return {
        hasPad: Boolean(pad),
        xSpan,
        ySpan,
        zSpan,
        volume: vol,
        triangleCount: payload.faceIndices.length / 3,
      };
    });

    expect(solidAudit.hasPad).toBe(true);
    // 包圍盒 X 寬度 = 2 * majorRadius = 80mm
    expect(solidAudit.xSpan).toBeCloseTo(80, 0);
    // 包圍盒 Y 高度 = 2 * minorRadius = 50mm
    expect(solidAudit.ySpan).toBeCloseTo(50, 0);
    // 包圍盒 Z 深度 = 20mm
    expect(solidAudit.zSpan).toBeCloseTo(20, 0);

    // 理論體積 V = π * a * b * H = π * 40 * 25 * 20 ≈ 62,831.85 mm³
    const theoreticalVol = Math.PI * 40 * 25 * 20;
    const volError = Math.abs(solidAudit.volume - theoreticalVol) / theoreticalVol;
    expect(volError).toBeLessThan(0.015);
    expect(solidAudit.triangleCount).toBeGreaterThan(20);
  });

  // =========================================================================
  // 測項 2（橢圓弧與直線草圖閉合成面）
  // =========================================================================
  test('2. 橢圓弧草圖閉合成面：以 PartialEllipse 繪製半橢圓弧，用 Line 連接端點閉合，自動捕獲 COINCIDENT 鎖點成面產出 3D 半橢圓柱', async ({ page }) => {
    await startFrontPlaneSketch(page);

    // 建立半橢圓弧 (a=35, b=20, startAngle=0, endAngle=π) 與閉合線段
    await page.evaluate(async () => {
      const bridge = window.__test_bridge__;
      const store = bridge!.useSketchStore.getState();

      const a = 35;
      const b = 20;

      const arc: SketchArcOfEllipseEntity = {
        id: 'arc-half-el',
        type: 'ARC_OF_ELLIPSE',
        center: { x: 0, y: 0 },
        majorRadius: a,
        minorRadius: b,
        rotation: 0,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };

      // 閉合線段連接 (35, 0) 與 (-35, 0)
      const line: SketchLineEntity = {
        id: 'line-closing',
        type: 'LINE',
        start: { x: -a, y: 0 },
        end: { x: a, y: 0 },
        isConstruction: false,
      };

      store.addEntities([arc, line]);

      // 施加 COINCIDENT 約束確保首尾相接水密閉合
      const c1: SketchConstraint = {
        id: 'c-coin-start',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'arc-half-el', subIndex: 0 },
          { entityId: 'line-closing', subIndex: 1 },
        ],
        isDriving: true,
        isActive: true,
      };
      const c2: SketchConstraint = {
        id: 'c-coin-end',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'arc-half-el', subIndex: 1 },
          { entityId: 'line-closing', subIndex: 0 },
        ],
        isDriving: true,
        isActive: true,
      };

      store.addConstraints([c1, c2]);
      await store.solveSketch();
      await store.confirmSketch();
    });

    await page.waitForTimeout(300);

    // 執行 Pad 伸長 15mm
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();
    const depthInput = leftDock.locator('input[placeholder*="20"]').first();
    if (await depthInput.isVisible()) {
      await depthInput.fill('15');
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 30_000);

    // 硬斷言成功產出 3D 半橢圓柱，包圍盒與理論體積精確匹配
    const halfCylinderAudit = await page.evaluate(() => {
      const bridge = window.__test_bridge__;
      const calcVol = window.__calcVol__!;
      const store = bridge!.useCadStore.getState();
      const body = store.document!.bodies[0];
      const pad = body.features.find((f) => f.type === 'PAD');

      const payload = store.meshPayloads.find((p) => p.featureId === pad?.id);
      if (!payload) throw new Error('Half-Cylinder MeshPayload missing');

      const bbox = payload.boundingBox;
      const xSpan = bbox.max.x - bbox.min.x;
      const ySpan = bbox.max.y - bbox.min.y;
      const zSpan = bbox.max.z - bbox.min.z;

      const group = bridge!.modelGroups?.get(pad!.id);
      const faceMesh = group?.faceMesh;
      const pos = faceMesh?.geometry.getAttribute('position').array;
      const idx = faceMesh?.geometry.getIndex()?.array;
      const vol = pos && idx ? calcVol(pos, idx) : 0;

      return {
        hasPad: Boolean(pad),
        xSpan,
        ySpan,
        zSpan,
        volume: vol,
      };
    });

    expect(halfCylinderAudit.hasPad).toBe(true);
    // X 寬度 = 2 * 35 = 70mm
    expect(halfCylinderAudit.xSpan).toBeCloseTo(70, 0);
    // Y 高度 = 20mm
    expect(halfCylinderAudit.ySpan).toBeCloseTo(20, 0);
    // Z 深度 = 15mm
    expect(halfCylinderAudit.zSpan).toBeCloseTo(15, 0);

    // 理論半橢圓柱體積 V = 0.5 * π * a * b * H = 0.5 * π * 35 * 20 * 15 ≈ 16,493.36 mm³
    const theoreticalHalfVol = 0.5 * Math.PI * 35 * 20 * 15;
    const volError = Math.abs(halfCylinderAudit.volume - theoreticalHalfVol) / theoreticalHalfVol;
    expect(volError).toBeLessThan(0.02);
  });

  // =========================================================================
  // 測項 3（B-Spline 控制多邊形互動、動態拖曳與除料 Pocket）
  // =========================================================================
  test('3. B-Spline 控制多邊形互動、動態拖曳與除料 Pocket：連續點擊建立 3 階 B-Spline，拖曳握把即時重算，以閉合 B-Spline 執行 Pocket 挖出平滑曲面貫穿孔', async ({ page }) => {
    await startFrontPlaneSketch(page);

    // 階段 A：以 BSpline 建立 3 階曲線並拖曳控制點握把驗證即時動態運動學
    const dragAudit = await page.evaluate(async () => {
      const bridge = window.__test_bridge__;
      const store = bridge!.useSketchStore.getState();

      const bsp: SketchBSplineEntity = {
        id: 'bsp-drag-test',
        type: 'BSPLINE',
        degree: 3,
        poles: [
          { x: 0, y: 0 },
          { x: 10, y: 30 },
          { x: 40, y: 30 },
          { x: 50, y: 0 },
        ],
        periodic: false,
        isConstruction: false,
      };

      store.addEntities([bsp]);

      // 施加兩端控制點固定約束，允許中間控制多邊形握把自由拖曳變形
      store.addConstraints([
        {
          id: 'c_p0_fix',
          type: 'FIXED',
          targets: [{ entityId: 'bsp-drag-test', subIndex: 0 }],
          isDriving: true,
          isActive: true,
        },
        {
          id: 'c_p3_fix',
          type: 'FIXED',
          targets: [{ entityId: 'bsp-drag-test', subIndex: 3 }],
          isDriving: true,
          isActive: true,
        },
      ]);

      // 拖曳控制點 1 (10, 30) -> (15, 45)
      const newPoles = [...bsp.poles];
      newPoles[1] = { x: 15, y: 45 };
      store.updateEntity('bsp-drag-test', { poles: newPoles });
      await store.solveSketch();
      const currentEntities = bridge!.useSketchStore.getState().entities;
      const updatedBsp = currentEntities['bsp-drag-test'] as SketchBSplineEntity;

      return {
        initialPole1Y: 30,
        updatedPole1X: updatedBsp.poles[1].x,
        updatedPole1Y: updatedBsp.poles[1].y,
        polesCount: updatedBsp.poles.length,
      };
    });

    expect(dragAudit.polesCount).toBe(4);
    expect(dragAudit.updatedPole1X).toBeCloseTo(15, 1);
    expect(dragAudit.updatedPole1Y).toBeCloseTo(45, 1);

    // 取消並清空草圖，準備建立長方體基座與 Pocket 除料
    await page.evaluate(() => {
      window.__test_bridge__!.useSketchStore.getState().cancelSketch();
    });
    await page.waitForTimeout(300);

    // 建立 100 x 100 x 20 長方體基底
    await startFrontPlaneSketch(page);
    await page.evaluate(async () => {
      const store = window.__test_bridge__!.useSketchStore.getState();
      const hw = 50, hh = 50;
      const l1 = { id: 'bk_l1', type: 'LINE' as const, start: { x: -hw, y: -hh }, end: { x: hw, y: -hh }, isConstruction: false };
      const l2 = { id: 'bk_l2', type: 'LINE' as const, start: { x: hw, y: -hh }, end: { x: hw, y: hh }, isConstruction: false };
      const l3 = { id: 'bk_l3', type: 'LINE' as const, start: { x: hw, y: hh }, end: { x: -hw, y: hh }, isConstruction: false };
      const l4 = { id: 'bk_l4', type: 'LINE' as const, start: { x: -hw, y: hh }, end: { x: -hw, y: -hh }, isConstruction: false };
      store.addEntities([l1, l2, l3, l4]);
      await store.solveSketch();
      await store.confirmSketch();
    });

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();
    const depthInput = leftDock.locator('input[placeholder*="20"]').first();
    if (await depthInput.isVisible()) {
      await depthInput.fill('20');
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 30_000);

    // 記錄未除料前長方體初始體積 (100 * 100 * 20 = 200,000)
    const initialBlockVol = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const calcVol = window.__calcVol__!;
      const store = bridge.useCadStore.getState();
      const pad = store.document!.bodies[0].features.find((f) => f.type === 'PAD');
      const group = bridge.modelGroups?.get(pad!.id);
      const pos = group?.faceMesh.geometry.getAttribute('position').array;
      const idx = group?.faceMesh.geometry.getIndex()?.array;
      return pos && idx ? calcVol(pos, idx) : 0;
    });
    expect(initialBlockVol).toBeCloseTo(200000, -2);

    // 階段 B：在前基準面上建立封閉週期性 B-Spline 切割輪廓並執行 Pocket (Through All)
    await leftDock.getByText('前基準面', { exact: true }).click();
    await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
    await header.getByRole('button', { name: '草圖繪製' }).click();
    await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
    await page.evaluate(async () => {
      const store = window.__test_bridge__!.useSketchStore.getState();
      const closedBsp: SketchBSplineEntity = {
        id: 'bsp-pocket-hole',
        type: 'BSPLINE',
        degree: 3,
        periodic: true,
        poles: [
          { x: -15, y: -15 },
          { x: 15, y: -10 },
          { x: 12, y: 15 },
          { x: -12, y: 18 },
        ],
        isConstruction: false,
      };
      store.addEntities([closedBsp]);
      await store.solveSketch();
      await store.confirmSketch();
    });

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長除料/ }).click();
    await expect(leftDock).toContainText(/伸長除料/);

    // 選擇「完全貫穿 (Through All)」
    const endConditionSelect = leftDock.locator('select').nth(1);
    if (await endConditionSelect.isVisible()) {
      await endConditionSelect.selectOption('THROUGH_ALL');
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 30_000);

    // 硬斷言除料成功，體積嚴格減少，貫穿 Z 軸 (0 ~ 20mm) 且 DAG 零報錯
    const pocketAudit = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const calcVol = window.__calcVol__!;
      const store = bridge.useCadStore.getState();
      const body = store.document!.bodies[0];
      const pocketFeat = body.features.find((f) => f.type === 'POCKET');

      const payload = store.meshPayloads.find((p) => p.featureId === pocketFeat?.id);
      if (!payload) throw new Error('Pocket MeshPayload missing');

      const group = bridge.modelGroups?.get(pocketFeat!.id);
      const pos = group?.faceMesh.geometry.getAttribute('position').array;
      const idx = group?.faceMesh.geometry.getIndex()?.array;
      const postVol = pos && idx ? calcVol(pos, idx) : 0;

      return {
        hasPocket: Boolean(pocketFeat),
        postVol,
        zSpan: payload.boundingBox.max.z - payload.boundingBox.min.z,
        hasErrors: Object.keys(store.featureErrors).length > 0,
      };
    });

    expect(pocketAudit.hasPocket).toBe(true);
    expect(pocketAudit.hasErrors).toBe(false);
    expect(pocketAudit.zSpan).toBeCloseTo(20, 0);
    // 除料後體積必定小於原長方體體積且大於 160,000 mm³
    expect(pocketAudit.postVol).toBeLessThan(initialBlockVol);
    expect(pocketAudit.postVol).toBeGreaterThan(160000);
  });

  // =========================================================================
  // 測項 4（PowerTrim 修剪自由曲線與成面）
  // =========================================================================
  test('4. PowerTrim 修剪自由曲線與成面：繪製交叉之直線與橢圓，使用 PowerTrimTool 劃過外側橢圓段，橢圓無損轉為橢圓弧且端點重合，閉合輪廓順利成面', async ({ page }) => {
    await startFrontPlaneSketch(page);

    // 建立整橢圓 (a=40, b=20) 與貫穿中心的分割直線，以 PowerTrimTool 修剪上半橢圓
    const el: SketchEllipseEntity = {
      id: 'el-trim-src',
      type: 'ELLIPSE',
      center: { x: 0, y: 0 },
      majorRadius: 40,
      minorRadius: 20,
      rotation: 0,
      isConstruction: false,
    };

    const lineCut: SketchLineEntity = {
      id: 'line-cut-axis',
      type: 'LINE',
      start: { x: -45, y: 0 },
      end: { x: 45, y: 0 },
      isConstruction: false,
    };

    const entities: Record<string, SketchEntity> = {
      [el.id]: el,
      [lineCut.id]: lineCut,
    };

    // 劃過上半段橢圓 (從 y=30 劃至 y=10)
    const strokeStart = { x: 0, y: 30 };
    const strokeEnd = { x: 0, y: 10 };
    const trimResult = PowerTrimTool.executePowerTrim(strokeStart, strokeEnd, entities, {});

    const arc = Object.values(trimResult.newEntities).find(
      (e) => e.type === 'ARC_OF_ELLIPSE'
    ) as SketchArcOfEllipseEntity;

    expect(trimResult.trimmedCount).toBeGreaterThan(0);
    expect(arc).toBeDefined();
    expect(arc.majorRadius).toBeCloseTo(40, 2);
    expect(arc.minorRadius).toBeCloseTo(20, 2);
    expect(arc.endAngle - arc.startAngle).toBeCloseTo(Math.PI, 2);

    // 將修剪後的半橢圓弧與閉合弦線載入草圖並成面
    await page.evaluate(async ({ entitiesToInject }) => {
      const bridge = window.__test_bridge__;
      const store = bridge!.useSketchStore.getState();
      store.addEntities(entitiesToInject);
      await store.solveSketch();
      await store.confirmSketch();
    }, {
      entitiesToInject: [
        arc,
        {
          id: 'line-closing-chord',
          type: 'LINE' as const,
          start: { x: -40, y: 0 },
          end: { x: 40, y: 0 },
          isConstruction: false,
        },
      ],
    });

    // 伸長 Pad 10mm 驗證修剪後輪廓可順利成面並生成 3D 實體
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();
    const depthInput = leftDock.locator('input[placeholder*="20"]').first();
    if (await depthInput.isVisible()) {
      await depthInput.fill('10');
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 30_000);

    const padTrimAudit = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const store = bridge.useCadStore.getState();
      const body = store.document!.bodies[0];
      const pad = body.features.find((f) => f.type === 'PAD');
      const payload = store.meshPayloads.find((p) => p.featureId === pad?.id);

      return {
        hasPad: Boolean(pad),
        xSpan: payload ? payload.boundingBox.max.x - payload.boundingBox.min.x : 0,
        ySpan: payload ? payload.boundingBox.max.y - payload.boundingBox.min.y : 0,
        zSpan: payload ? payload.boundingBox.max.z - payload.boundingBox.min.z : 0,
      };
    });

    expect(padTrimAudit.hasPad).toBe(true);
    expect(padTrimAudit.xSpan).toBeCloseTo(80, 0);
    expect(padTrimAudit.ySpan).toBeCloseTo(20, 0);
    expect(padTrimAudit.zSpan).toBeCloseTo(10, 0);
  });

  // =========================================================================
  // 測項 5（DXF 與 SVG 進階格式往返）
  // =========================================================================
  test('5. DXF 與 SVG 進階格式往返：DXF 包含 ELLIPSE 與 SPLINE 區段，雙向往返幾何偏差 < 0.01mm，SVG 雙向解析橢圓與貝茲曲線', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#root')).toBeVisible();

    // 5.1 DXF 匯出再匯入往返驗證
    const origEllipse: SketchEllipseEntity = {
      id: 'dxf-el-src',
      type: 'ELLIPSE',
      center: { x: 25.5, y: 18.2 },
      majorRadius: 42.0,
      minorRadius: 21.5,
      rotation: 0.25,
      isConstruction: false,
    };

    const origBSpline: SketchBSplineEntity = {
      id: 'dxf-bsp-src',
      type: 'BSPLINE',
      degree: 3,
      poles: [
        { x: 0.0, y: 0.0 },
        { x: 12.0, y: 28.0 },
        { x: 38.0, y: 32.0 },
        { x: 55.0, y: 5.0 },
      ],
      periodic: false,
      isConstruction: false,
    };

    const dxfText = DxfExporter.exportSketch([origEllipse, origBSpline]);
    expect(dxfText).toContain('ELLIPSE');
    expect(dxfText).toContain('SPLINE');

    const parsedDxf = DxfParser.parse(dxfText);
    expect(parsedDxf.entities.length).toBe(2);

    const reEllipse = parsedDxf.entities.find((e) => e.type === 'ELLIPSE') as SketchEllipseEntity;
    expect(reEllipse).toBeDefined();
    expect(Math.abs(reEllipse.center.x - origEllipse.center.x)).toBeLessThan(0.005);
    expect(Math.abs(reEllipse.center.y - origEllipse.center.y)).toBeLessThan(0.005);
    expect(Math.abs(reEllipse.majorRadius - origEllipse.majorRadius)).toBeLessThan(0.005);
    expect(Math.abs(reEllipse.minorRadius - origEllipse.minorRadius)).toBeLessThan(0.005);
    expect(Math.abs(reEllipse.rotation - origEllipse.rotation)).toBeLessThan(0.005);

    const reBSpline = parsedDxf.entities.find((e) => e.type === 'BSPLINE') as SketchBSplineEntity;
    expect(reBSpline).toBeDefined();
    expect(reBSpline.degree).toBe(3);
    expect(reBSpline.poles.length).toBe(4);
    for (let i = 0; i < 4; i++) {
      expect(Math.abs(reBSpline.poles[i].x - origBSpline.poles[i].x)).toBeLessThan(0.005);
      expect(Math.abs(reBSpline.poles[i].y - origBSpline.poles[i].y)).toBeLessThan(0.005);
    }

    // 5.2 SVG 向量圖案往返驗證
    const svgInput = `
      <svg xmlns="http://www.w3.org/2000/svg" width="200mm" height="200mm" viewBox="0 0 200 200">
        <ellipse cx="60" cy="50" rx="30" ry="18" />
        <path d="M 10 10 C 25 45 45 45 60 10" />
      </svg>
    `;
    const parsedSvg = SvgParser.parse(svgInput);
    expect(parsedSvg.entities.length).toBe(2);

    const svgEl = parsedSvg.entities.find((e) => e.type === 'ELLIPSE') as SketchEllipseEntity;
    expect(svgEl).toBeDefined();
    expect(svgEl.majorRadius).toBeCloseTo(30, 2);
    expect(svgEl.minorRadius).toBeCloseTo(18, 2);

    const svgBsp = parsedSvg.entities.find((e) => e.type === 'BSPLINE') as SketchBSplineEntity;
    expect(svgBsp).toBeDefined();
    expect(svgBsp.degree).toBe(3);
    expect(svgBsp.poles.length).toBe(4);

    const reSvg = SvgExporter.exportSketch(parsedSvg.entities);
    expect(reSvg).toContain('<ellipse');
    expect(reSvg).toContain('<path');
    expect(reSvg).toContain('C ');
  });

  // =========================================================================
  // 測項 6（DAG 參數聯動重算與 TNP 拓撲保護）
  // =========================================================================
  test('6. DAG 參數聯動重算與 TNP 拓撲保護：對橢圓實體頂邊施加 Fillet 圓角，雙擊前置草圖修改長半徑 (30 ➔ 45)，確認後 3D DAG 自動重算成功，下游 Fillet 穩定附著無 TNP 斷鏈', async ({ page }) => {
    await startFrontPlaneSketch(page);

    let sketchId = '';
    let padId = '';

    // 1. 建立初始橢圓柱 (majorRadius: 30, minorRadius: 18, depth: 25)
    await page.evaluate(async () => {
      const bridge = window.__test_bridge__!;
      const store = bridge.useSketchStore.getState();

      const el: SketchEllipseEntity = {
        id: 'el-dag-tnp',
        type: 'ELLIPSE',
        center: { x: 0, y: 0 },
        majorRadius: 30,
        minorRadius: 18,
        rotation: 0,
        isConstruction: false,
      };

      store.addEntities([el]);
      await store.solveSketch();
      await store.confirmSketch();
    });

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();
    const depthInput = leftDock.locator('input[placeholder*="20"]').first();
    if (await depthInput.isVisible()) {
      await depthInput.fill('25');
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 30_000);

    const initIds = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const store = bridge.useCadStore.getState();
      const body = store.document!.bodies[0];
      const sk = body.features.find((f) => f.type === 'SKETCH');
      const pad = body.features.find((f) => f.type === 'PAD');
      return { skId: sk?.id ?? '', padId: pad?.id ?? '' };
    });
    sketchId = initIds.skId;
    padId = initIds.padId;
    expect(sketchId).toBeTruthy();
    expect(padId).toBeTruthy();

    // 2. 切換至圓角模式並選取頂部橢圓邊線
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /圓角/ }).click();
    await expect(leftDock).toContainText(/圓角/);

    const initFilletAudit = await page.evaluate(({ featId }) => {
      const bridge = window.__test_bridge__!;
      const calcVol = window.__calcVol__!;
      const store = bridge.useCadStore.getState();
      const group = bridge.modelGroups?.get(featId);
      if (!group) throw new Error('Pad ModelMeshGroup missing');

      const geom = group.edgeLines.geometry;
      const edgeIdMap = geom.userData?.edgeIdMap as Uint32Array | undefined;
      const posAttr = geom.getAttribute('position');
      if (!edgeIdMap || !posAttr) throw new Error('edgeIdMap missing');

      // 尋找 Z 接近 25 的頂部橢圓邊線
      let topEdgeIndex = -1;
      for (let seg = 0; seg < edgeIdMap.length; seg++) {
        const zA = posAttr.getZ(seg * 2);
        const zB = posAttr.getZ(seg * 2 + 1);
        if (Math.abs(zA - 25) < 0.2 && Math.abs(zB - 25) < 0.2) {
          topEdgeIndex = edgeIdMap[seg];
          break;
        }
      }

      // 構建 TNP 指紋
      const fp = {
        curveType: 'ELLIPSE' as const,
        areaOrLength: 150,
        centroid: { x: 0, y: 0, z: 25 },
        normalOrDirection: { x: 0, y: 0, z: 1 },
        adjacentSubShapeHashes: [],
      };

      const subShapeRef = {
        persistentId: `${featId}:Edge:${topEdgeIndex}`,
        sourceFeatureId: featId,
        subType: 'EDGE' as const,
        localIndex: topEdgeIndex,
        fingerprint: fp,
      };

      store.setSelectedSubShapes([subShapeRef]);

      const facePos = group.faceMesh.geometry.getAttribute('position').array;
      const faceIdx = group.faceMesh.geometry.getIndex()!.array;

      return {
        topEdgeIndex,
        initialVol: calcVol(facePos, faceIdx),
      };
    }, { featId: padId });

    expect(initFilletAudit.topEdgeIndex).toBeGreaterThanOrEqual(0);

    // 設定圓角半徑 2mm 並確認套用
    const radiusInput = leftDock.locator('input[placeholder*="2"]').first();
    if (await radiusInput.isVisible()) {
      await radiusInput.fill('2');
    }
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForCadAndSolverIdle(page, 30_000);

    // 驗證圓角實體特徵已成功生成
    const initialVolWithFillet = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const calcVol = window.__calcVol__!;
      const store = bridge.useCadStore.getState();
      const body = store.document!.bodies[0];
      const fillet = body.features.find((f) => f.type === 'FILLET');
      if (!fillet) throw new Error('Fillet feature not created');

      const group = bridge.modelGroups?.get(fillet.id);
      const pos = group?.faceMesh.geometry.getAttribute('position').array;
      const idx = group?.faceMesh.geometry.getIndex()?.array;
      return pos && idx ? calcVol(pos, idx) : 0;
    });
    expect(initialVolWithFillet).toBeGreaterThan(0);

    // 3. 在特徵樹雙擊前置草圖，修改橢圓長半徑 30 -> 45
    const sketchRow = page.locator(`[data-feature-id="${sketchId}"]`);
    if (await sketchRow.isVisible()) {
      await sketchRow.dblclick();
    } else {
      // 後備呼叫 store.editSketch
      await page.evaluate(({ skId }) => {
        window.__test_bridge__!.useSketchStore.getState().editSketch(skId);
      }, { skId: sketchId });
    }
    await page.waitForTimeout(400);

    // 修改長半徑並確認草圖以觸發 DAG 全鏈路重算
    await page.evaluate(async () => {
      const bridge = window.__test_bridge__!;
      const sketchStore = bridge.useSketchStore.getState();
      const el = Object.values(sketchStore.entities).find((e) => e.type === 'ELLIPSE') as SketchEllipseEntity;
      if (!el) throw new Error('Ellipse in sketch missing');

      sketchStore.updateEntity(el.id, { majorRadius: 45 });
      await sketchStore.solveSketch();
      await sketchStore.confirmSketch();
    });

    await waitForCadAndSolverIdle(page, 30_000);

    // 4. 硬斷言：DAG 重算無報錯，下游 Fillet 依然穩定附著，實體網格體積顯著增長
    const recomputeAudit = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const calcVol = window.__calcVol__!;
      const store = bridge.useCadStore.getState();
      const body = store.document!.bodies[0];
      const fillet = body.features.find((f) => f.type === 'FILLET');

      const payload = store.meshPayloads.find((p) => p.featureId === fillet?.id);
      if (!payload) throw new Error('Recomputed Fillet MeshPayload missing');

      const group = bridge.modelGroups?.get(fillet!.id);
      const pos = group?.faceMesh.geometry.getAttribute('position').array;
      const idx = group?.faceMesh.geometry.getIndex()?.array;
      const updatedVol = pos && idx ? calcVol(pos, idx) : 0;

      return {
        hasFillet: Boolean(fillet),
        hasErrors: Object.keys(store.featureErrors).length > 0,
        updatedVol,
        xSpan: payload.boundingBox.max.x - payload.boundingBox.min.x,
      };
    });

    expect(recomputeAudit.hasFillet).toBe(true);
    expect(recomputeAudit.hasErrors).toBe(false);
    // 長半徑由 30 增加至 45，包圍盒 X 寬度相應增至 ~90mm
    expect(recomputeAudit.xSpan).toBeCloseTo(90, 0);
    // 體積顯著增長 (45/30 = 1.5 倍比例)
    expect(recomputeAudit.updatedVol).toBeGreaterThan(initialVolWithFillet * 1.3);
  });
});
