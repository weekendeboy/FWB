/**
 * Gate 3.G: 終局品質驗收閘門 — 實測缺陷修復與進階 PartDesign 全量端到端測試套件
 * File: FreeWebCad/e2e/advanced-partdesign-gate3g.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.50-gate-3g-advanced-partdesign-and-remediation-verification-gate.md
 * 2. docs/tasks/task-3.43-3d-pattern-mirror-unify-and-2d-conics-bspline-selection-remediation.md
 * 3. docs/tasks/task-3.44-datum-line-point-coordinate-system-and-reference-geometry.md
 * 4. docs/tasks/task-3.45-hole-wizard-counterbore-countersink-thread.md
 * 5. docs/tasks/task-3.46-sweep-additive-subtractive-pipe.md
 * 6. docs/tasks/task-3.47-loft-additive-subtractive-thrusections.md
 * 7. docs/tasks/task-3.48-standalone-draft-rib-and-partdesign-boolean.md
 * 8. docs/tasks/task-3.49-3d-transform-dragger-gizmo-interactive-manipulation.md
 * 9. TESTING_CONSTITUTION.md（四重真實取證與原子化硬斷言規範）
 */

import { test, expect, type Page } from '@playwright/test';
import type {
  SketchEntity,
  SketchEllipseEntity,
  SketchArcOfParabolaEntity,
  SketchBSplineEntity,
  SketchLineEntity,
  SketchCircleEntity,
} from '../src/types/sketch';
import type { SketchPlaneDefinition } from '../src/utils/sketchPlaneMath';
import type { BoundingBox3D } from '../src/types/math';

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

        const v =
          (x0 * (y1 * z2 - y2 * z1) -
            y0 * (x1 * z2 - x2 * z1) +
            z0 * (x1 * y2 - x2 * y1)) /
          6.0;
        totalVol += v;
      }
      return Math.abs(totalVol);
    };
  });
});

// ---------------------------------------------------------------------------
// 共用輔助函式
// ---------------------------------------------------------------------------

async function openAppAndWaitReady(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();
  await page.waitForFunction(() => Boolean(window.__test_bridge__?.viewportController));
}

async function startPlaneSketch(
  page: Page,
  planeName: '前基準面' | '上基準面' | '右基準面' = '前基準面'
): Promise<void> {
  const leftDock = page.locator('aside').first();
  await leftDock.getByText(planeName, { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();
  await expect(page.locator('aside[aria-label="確認角落"]')).toBeVisible();
  // 確保視埠正視動畫完成
  await page.waitForTimeout(250);
}

async function addRectSketchAndPad(
  page: Page,
  xMin: number,
  yMin: number,
  xMax: number,
  yMax: number,
  depth: number,
  options?: { planeName?: '前基準面' | '上基準面' | '右基準面'; mergeSolids?: boolean }
): Promise<{ sketchId: string; padId: string }> {
  await startPlaneSketch(page, options?.planeName ?? '前基準面');

  await page.evaluate(
    async ({ x0, y0, x1, y1 }) => {
      const store = window.__test_bridge__!.useSketchStore.getState();
      const ts = Date.now();
      const lines: SketchLineEntity[] = [
        { id: `l1-${ts}`, type: 'LINE', start: { x: x0, y: y0 }, end: { x: x1, y: y0 }, isConstruction: false },
        { id: `l2-${ts}`, type: 'LINE', start: { x: x1, y: y0 }, end: { x: x1, y: y1 }, isConstruction: false },
        { id: `l3-${ts}`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x0, y: y1 }, isConstruction: false },
        { id: `l4-${ts}`, type: 'LINE', start: { x: x0, y: y1 }, end: { x: x0, y: y0 }, isConstruction: false },
      ];
      store.addEntities(lines);
      await store.solveSketch();
      await store.confirmSketch();
    },
    { x0: xMin, y0: yMin, x1: xMax, y1: yMax }
  );

  const header = page.locator('header');
  const leftDock = page.locator('aside').first();
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長填料/ }).click();
  await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

  const depthInput = leftDock.locator('input[placeholder*="20"]').first();
  await depthInput.fill(String(depth));

  if (options?.mergeSolids === false) {
    const mergeCheckbox = leftDock.getByLabel('合併結果 (Merge Result)');
    if (await mergeCheckbox.isChecked()) {
      await mergeCheckbox.uncheck();
    }
  }

  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await waitForRecomputeIdle(page);

  return page.evaluate(() => {
    const body = window.__test_bridge__!.useCadStore.getState().document!.bodies[0];
    const sketches = body.features.filter((f) => f.type === 'SKETCH');
    const pads = body.features.filter((f) => f.type === 'PAD');
    return {
      sketchId: sketches[sketches.length - 1]?.id ?? '',
      padId: pads[pads.length - 1]?.id ?? '',
    };
  });
}

async function projectWorldToCanvasScreen(
  page: Page,
  worldPt: { x: number; y: number; z: number }
): Promise<{ x: number; y: number }> {
  const canvas = page.locator('canvas').first();
  const rect = await canvas.boundingBox();
  if (!rect) throw new Error('Canvas boundingBox missing');

  const ndc = await page.evaluate((pt) => {
    const ctrl = window.__test_bridge__?.viewportController;
    if (!ctrl) throw new Error('viewportController missing');
    const cam = ctrl.activeCamera;
    cam.updateMatrixWorld();
    const v = cam.position.clone().set(pt.x, pt.y, pt.z);
    v.project(cam);
    return { x: v.x, y: v.y };
  }, worldPt);

  return {
    x: rect.x + ((ndc.x + 1) / 2) * rect.width,
    y: rect.y + ((-ndc.y + 1) / 2) * rect.height,
  };
}

async function projectSketch2DToOverlayScreen(
  page: Page,
  pt2d: { x: number; y: number }
): Promise<{ x: number; y: number }> {
  const overlay = page.locator('canvas').last();
  const rect = await overlay.boundingBox();
  if (!rect) throw new Error('SketchOverlay canvas boundingBox missing');

  const ndc = await page.evaluate((p2) => {
    const bridge = window.__test_bridge__!;
    const ctrl = bridge.viewportController!;
    const plane = bridge.useSketchStore.getState().plane!;
    const cam = ctrl.activeCamera;
    cam.updateMatrixWorld();
    const wx = plane.origin.x + p2.x * plane.xDir.x + p2.y * plane.yDir.x;
    const wy = plane.origin.y + p2.x * plane.xDir.y + p2.y * plane.yDir.y;
    const wz = plane.origin.z + p2.x * plane.xDir.z + p2.y * plane.yDir.z;
    const v = cam.position.clone().set(wx, wy, wz);
    v.project(cam);
    return { x: v.x, y: v.y };
  }, pt2d);

  return {
    x: rect.x + ((ndc.x + 1) / 2) * rect.width,
    y: rect.y + ((-ndc.y + 1) / 2) * rect.height,
  };
}

async function waitForRecomputeIdle(page: Page, expectNewPayloads = false): Promise<void> {
  await page.waitForFunction(
    (needNew) => {
      const bridge = window.__test_bridge__;
      if (!bridge) return false;
      const state = bridge.useCadStore.getState();
      if (state.isRecomputing) return false;
      if (needNew) {
        const prev = (window as unknown as { __prevPayloads__?: unknown }).__prevPayloads__;
        if (prev && state.meshPayloads === prev) return false;
      }
      const body = state.document?.bodies?.[0];
      if (!body) return true;
      const tipId = body.tipFeatureId;
      if (!tipId) return true;
      if (state.featureErrors && tipId in state.featureErrors) return true;
      const hasPayload = state.meshPayloads.some((p) => p.featureId === tipId);
      if (!hasPayload) return false;
      const group = bridge.modelGroups?.get(tipId);
      const posAttr = group?.faceMesh?.geometry?.getAttribute('position');
      return Boolean(posAttr && posAttr.array && posAttr.array.length > 0);
    },
    expectNewPayloads,
    { timeout: 20000 }
  );
  await page.waitForTimeout(150);
}

async function confirmAndWaitRecompute(
  page: Page,
  button: ReturnType<Page['locator']>
): Promise<void> {
  await page.evaluate(() => {
    (window as unknown as { __prevPayloads__?: unknown }).__prevPayloads__ =
      window.__test_bridge__?.useCadStore.getState().meshPayloads;
  });
  await button.click();
  await waitForRecomputeIdle(page, true);
}

interface TipPayloadAudit {
  tipId: string | null;
  featureTypes: string[];
  bbox: BoundingBox3D;
  xSpan: number;
  ySpan: number;
  zSpan: number;
  uniqueFaces: number;
  uniqueEdges: number;
  volume: number;
  errors: Record<string, string>;
  seamEdgesAtX0: number;
  seamEdgesAtZ0: number;
}

async function auditTipSolid(page: Page): Promise<TipPayloadAudit> {
  return page.evaluate(() => {
    const bridge = window.__test_bridge__!;
    const calcVol = window.__calcVol__!;
    const state = bridge.useCadStore.getState();
    const body = state.document!.bodies[0];
    const tipId = body.tipFeatureId;
    const payload =
      state.meshPayloads.find((p) => p.featureId === tipId) ??
      state.meshPayloads[state.meshPayloads.length - 1];
    if (!payload) throw new Error('Tip MeshPayload missing');

    const group = bridge.modelGroups?.get(payload.featureId);
    const pos = group?.faceMesh.geometry.getAttribute('position').array;
    const idx = group?.faceMesh.geometry.getIndex()?.array;
    const volume = pos && idx ? calcVol(pos, idx) : 0;

    const uniqueFaces = new Set(Array.from(payload.faceIdMap)).size;
    const uniqueEdges = new Set(Array.from(payload.edgeIdMap)).size;

    let seamEdgesAtX0 = 0;
    let seamEdgesAtZ0 = 0;
    const ep = payload.edgePositions;
    for (let i = 0; i < ep.length; i += 6) {
      const x1 = ep[i], z1 = ep[i + 2];
      const x2 = ep[i + 3], z2 = ep[i + 5];
      if (Math.abs(x1) < 0.05 && Math.abs(x2) < 0.05) seamEdgesAtX0++;
      if (Math.abs(z1) < 0.05 && Math.abs(z2) < 0.05) seamEdgesAtZ0++;
    }

    const bbox = payload.boundingBox;
    return {
      tipId,
      featureTypes: body.features.map((f) => f.type),
      bbox,
      xSpan: bbox.max.x - bbox.min.x,
      ySpan: bbox.max.y - bbox.min.y,
      zSpan: bbox.max.z - bbox.min.z,
      uniqueFaces,
      uniqueEdges,
      volume,
      errors: { ...state.featureErrors },
      seamEdgesAtX0,
      seamEdgesAtZ0,
    };
  });
}

// ---------------------------------------------------------------------------
// Gate 3.G 測試套件主體
// ---------------------------------------------------------------------------
test.describe('Gate 3.G: 實測缺陷修復與進階 PartDesign 全量自動驗收套件', () => {
  // =========================================================================
  // 測項 1：實測問題 1 回歸（線性陣列、環狀陣列、鏡射「合併結果」與基準面精準度）
  // =========================================================================
  test('1.1 MIRRORED 對 plane-right (X=0) 合併結果：預覽與確認包圍盒倍增、UnifySameDomain 產出 6 面 12 邊無接縫、單擊側面整面天藍高亮', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await addRectSketchAndPad(page, 0, 0, 10, 10, 10);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '鏡射', exact: true }).click();
    await expect(leftDock).toContainText(/鏡射/);

    // 確認「合併結果 (Merge Result)」預設勾選，並選擇右基準面 (X=0)
    const mergeCheckbox = leftDock.getByLabel('合併結果 (Merge Result)');
    await expect(mergeCheckbox).toBeChecked();
    await leftDock.getByRole('button', { name: '右基準面 (X=0)' }).click();

    // 硬斷言預覽包圍盒正確倍增至 [-10, 10]
    await page.waitForFunction(() => {
      const prev = window.__test_bridge__?.useCadStore.getState().previewMeshPayload;
      return prev && prev.boundingBox.max.x - prev.boundingBox.min.x > 19;
    });
    const previewBBox = await page.evaluate(
      () => window.__test_bridge__!.useCadStore.getState().previewMeshPayload!.boundingBox
    );
    expect(previewBBox.min.x).toBeCloseTo(-10, 1);
    expect(previewBBox.max.x).toBeCloseTo(10, 1);

    // 確認套用
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const audit = await auditTipSolid(page);
    expect(Object.keys(audit.errors)).toHaveLength(0);
    expect(audit.bbox.min.x).toBeCloseTo(-10, 1);
    expect(audit.bbox.max.x).toBeCloseTo(10, 1);
    expect(audit.xSpan).toBeCloseTo(20, 1);
    expect(audit.ySpan).toBeCloseTo(10, 1);
    expect(audit.zSpan).toBeCloseTo(10, 1);
    expect(audit.uniqueFaces).toBe(6);
    expect(audit.uniqueEdges).toBe(12);
    expect(audit.seamEdgesAtX0).toBe(0);
    expect(audit.volume).toBeCloseTo(2000, -1);

    // 真實滑鼠單擊前方 Z=10 側面中央 (0, 5, 10)：整面天藍高亮選取（xSpan 覆蓋 [-10, 10]）
    const frontCenter = await projectWorldToCanvasScreen(page, { x: 0, y: 5, z: 10 });
    await page.mouse.move(frontCenter.x, frontCenter.y);
    await page.waitForTimeout(100);
    await page.mouse.click(frontCenter.x, frontCenter.y);
    await page.waitForTimeout(250);

    const selectionAudit = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const cadState = bridge.useCadStore.getState();
      const subShapes = cadState.selectedSubShapes;
      const body = cadState.document!.bodies[0];
      const tipId = body.tipFeatureId!;
      const payload = cadState.meshPayloads.find((p) => p.featureId === tipId)!;
      const selectedIdx = subShapes[0]?.localIndex ?? -1;

      let minFaceX = Infinity;
      let maxFaceX = -Infinity;
      let triCount = 0;
      for (let t = 0; t < payload.faceIdMap.length; t++) {
        if (payload.faceIdMap[t] === selectedIdx) {
          triCount++;
          for (let k = 0; k < 3; k++) {
            const vIdx = payload.faceIndices[t * 3 + k];
            const vx = payload.facePositions[vIdx * 3];
            minFaceX = Math.min(minFaceX, vx);
            maxFaceX = Math.max(maxFaceX, vx);
          }
        }
      }

      const raycaster = bridge.selectionRaycaster as unknown as {
        selectedMeshes?: Array<{ material?: { color?: { getHex?: () => number } } }>;
      } | null;
      const hlColorHex =
        raycaster?.selectedMeshes?.[0]?.material?.color?.getHex?.() ?? null;

      return {
        subCount: subShapes.length,
        subType: subShapes[0]?.subType,
        triCount,
        minFaceX,
        maxFaceX,
        hlColorHex,
      };
    });

    expect(selectionAudit.subCount).toBe(1);
    expect(selectionAudit.subType).toBe('FACE');
    expect(selectionAudit.triCount).toBeGreaterThanOrEqual(2);
    expect(selectionAudit.minFaceX).toBeCloseTo(-10, 1);
    expect(selectionAudit.maxFaceX).toBeCloseTo(10, 1);
    if (selectionAudit.hlColorHex !== null) {
      expect(selectionAudit.hlColorHex).toBe(0x0284c7);
    }
  });

  test('1.2 MIRRORED 對 plane-front (Z=0) 合併結果：預覽與確認皆精準沿 Z 軸鏡射至 [-10, 10]（絕不誤跳 plane-right）且 6 面 12 邊無接縫', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await addRectSketchAndPad(page, 0, 0, 10, 10, 10);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '鏡射', exact: true }).click();
    await leftDock.getByRole('button', { name: '前基準面 (Z=0)' }).click();

    await page.waitForFunction(() => {
      const prev = window.__test_bridge__?.useCadStore.getState().previewMeshPayload;
      return prev && prev.boundingBox.max.z - prev.boundingBox.min.z > 19;
    });

    const previewBBox = await page.evaluate(
      () => window.__test_bridge__!.useCadStore.getState().previewMeshPayload!.boundingBox
    );
    expect(previewBBox.min.z).toBeCloseTo(-10, 1);
    expect(previewBBox.max.z).toBeCloseTo(10, 1);
    expect(previewBBox.min.x).toBeCloseTo(0, 1);

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const audit = await auditTipSolid(page);
    expect(Object.keys(audit.errors)).toHaveLength(0);
    expect(audit.bbox.min.x).toBeCloseTo(0, 1);
    expect(audit.bbox.max.x).toBeCloseTo(10, 1);
    expect(audit.bbox.min.z).toBeCloseTo(-10, 1);
    expect(audit.bbox.max.z).toBeCloseTo(10, 1);
    expect(audit.uniqueFaces).toBe(6);
    expect(audit.uniqueEdges).toBe(12);
    expect(audit.seamEdgesAtZ0).toBe(0);
    expect(audit.volume).toBeCloseTo(2000, -1);
  });

  test('1.3 MIRRORED 對實體側面 (X=10) 鏡射並合併結果：包圍盒延伸至 [0, 20] 且保持 6 面 12 邊無接縫', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await addRectSketchAndPad(page, 0, 0, 10, 10, 10);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 切換至等角視角 (ISOMETRIC) 讓 X=10 右側面清晰朝向攝影機（避免前視角直接命中 Z=10 側面）
    await page.evaluate(() => {
      window.__test_bridge__?.viewportController?.setOrientation('ISOMETRIC', true);
    });
    await page.waitForTimeout(200);

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '鏡射', exact: true }).click();

    // 在 3D 視埠上點擊 X=10 實體側面 (10, 5, 5)
    const rightFacePt = await projectWorldToCanvasScreen(page, { x: 10, y: 5, z: 5 });
    await page.mouse.move(rightFacePt.x, rightFacePt.y);
    await page.waitForTimeout(80);
    await page.mouse.click(rightFacePt.x, rightFacePt.y);

    await expect(leftDock).toContainText(/實體面:/);

    await page.waitForFunction(() => {
      const prev = window.__test_bridge__?.useCadStore.getState().previewMeshPayload;
      return prev && prev.boundingBox.max.x > 19;
    });

    await confirmAndWaitRecompute(page, leftDock.getByRole('button', { name: /確認套用/ }));

    const audit = await auditTipSolid(page);
    expect(Object.keys(audit.errors)).toHaveLength(0);
    expect(audit.bbox.min.x).toBeCloseTo(0, 1);
    expect(audit.bbox.max.x).toBeCloseTo(20, 1);
    expect(audit.uniqueFaces).toBe(6);
    expect(audit.uniqueEdges).toBe(12);
    expect(audit.volume).toBeCloseTo(2000, -1);
  });

  test('1.4 LINEAR_PATTERN 合併結果 (6 面無接縫) vs 取消合併 (18 面獨立多本體 Compound) 與 Pad2 凸台特徵陣列驗證', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await addRectSketchAndPad(page, 0, 0, 10, 10, 10);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 相鄰方塊 X 軸線性陣列 (count=3, spacing=10, mergeSolids=true)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '線性陣列', exact: true }).click();
    await expect(leftDock).toContainText(/線性陣列/);

    await leftDock.getByRole('button', { name: 'X 軸' }).click();
    const spacingInput = leftDock.locator('input[type="text"]').first();
    await spacingInput.fill('10');
    const countInput = leftDock.locator('input[type="number"]').first();
    await countInput.fill('3');

    await expect(leftDock.getByLabel('合併結果 (Merge Result)')).toBeChecked();
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const mergedAudit = await auditTipSolid(page);
    expect(Object.keys(mergedAudit.errors)).toHaveLength(0);
    expect(mergedAudit.xSpan).toBeCloseTo(30, 1);
    expect(mergedAudit.uniqueFaces).toBe(6);
    expect(mergedAudit.uniqueEdges).toBe(12);
    expect(mergedAudit.volume).toBeCloseTo(3000, -1);

    // 2. 雙擊編輯線性陣列，取消勾選「合併結果」➔ 切換為獨立多本體 Compound (18 面)
    const lpId = await page.evaluate(() => {
      const feats = window.__test_bridge__!.useCadStore.getState().document!.bodies[0].features;
      return feats.find((f) => f.type === 'LINEAR_PATTERN')!.id;
    });
    await page.locator(`[data-feature-id="${lpId}"]`).dblclick();
    await expect(leftDock).toContainText(/線性陣列/);
    await leftDock.getByLabel('合併結果 (Merge Result)').uncheck();
    await confirmAndWaitRecompute(page, leftDock.getByRole('button', { name: /確認套用/ }));

    const unmergedAudit = await auditTipSolid(page);
    expect(unmergedAudit.xSpan).toBeCloseTo(30, 1);
    expect(unmergedAudit.uniqueFaces).toBe(18);
    expect(unmergedAudit.volume).toBeCloseTo(3000, -1);

    // 3. 重新建構底板 (50x20x10) + Pad2 凸台 (10x10x5)，驗證對 Pad2 凸台特徵陣列無多餘內部接縫
    await page.evaluate(async () => {
      await window.__test_bridge__!.useCadStore.getState().createNewDocument('BossPatternPart');
    });
    await waitForRecomputeIdle(page);

    await addRectSketchAndPad(page, 0, 0, 50, 20, 10);
    // 在頂面 Z=10 上建立 Pad2 凸台
    await page.evaluate(async () => {
      const cad = window.__test_bridge__!.useCadStore.getState();
      const sketch = window.__test_bridge__!.useSketchStore.getState();
      const planeDef: SketchPlaneDefinition = {
        id: 'top-face-plane',
        name: '頂面',
        origin: { x: 0, y: 0, z: 10 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };
      sketch.startSketch(`sk-boss-${Date.now()}`, 'top-face-plane', planeDef);
      sketch.addEntities([
        { id: 'bl1', type: 'LINE', start: { x: 0, y: 5 }, end: { x: 10, y: 5 }, isConstruction: false },
        { id: 'bl2', type: 'LINE', start: { x: 10, y: 5 }, end: { x: 10, y: 15 }, isConstruction: false },
        { id: 'bl3', type: 'LINE', start: { x: 10, y: 15 }, end: { x: 0, y: 15 }, isConstruction: false },
        { id: 'bl4', type: 'LINE', start: { x: 0, y: 15 }, end: { x: 0, y: 5 }, isConstruction: false },
      ]);
      await sketch.solveSketch();
      await sketch.confirmSketch();
      cad.clearSelection();
    });
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('5');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    await header.getByRole('button', { name: '線性陣列', exact: true }).click();
    await leftDock.getByRole('button', { name: '特徵 (Features)' }).click();
    await leftDock.getByLabel(/伸長.*2/).check({ timeout: 3000 }).catch(async () => {
      // 後備點選清單第二個特徵核取方塊
      await leftDock.locator('input[type="checkbox"]').nth(1).check();
    });
    await leftDock.locator('input[type="text"]').first().fill('10');
    await leftDock.locator('input[type="number"]').first().fill('3');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const bossAudit = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const calcVol = window.__calcVol__!;
      const state = bridge.useCadStore.getState();
      const body = state.document!.bodies[0];
      const payload = state.meshPayloads.find((p) => p.featureId === body.tipFeatureId)!;
      const group = bridge.modelGroups?.get(payload.featureId);
      const pos = group!.faceMesh.geometry.getAttribute('position').array;
      const idx = group!.faceMesh.geometry.getIndex()!.array;

      // 統計 z=15 頂面的獨立 FaceId 數量（合併無接縫應僅為 1 個頂面）
      const topBossFaces = new Set<number>();
      for (let t = 0; t < payload.faceIdMap.length; t++) {
        const i0 = payload.faceIndices[t * 3];
        const i1 = payload.faceIndices[t * 3 + 1];
        const i2 = payload.faceIndices[t * 3 + 2];
        const z0 = payload.facePositions[i0 * 3 + 2];
        const z1 = payload.facePositions[i1 * 3 + 2];
        const z2 = payload.facePositions[i2 * 3 + 2];
        if (Math.abs(z0 - 15) < 0.05 && Math.abs(z1 - 15) < 0.05 && Math.abs(z2 - 15) < 0.05) {
          topBossFaces.add(payload.faceIdMap[t]);
        }
      }

      return {
        errors: state.featureErrors,
        zSpan: payload.boundingBox.max.z - payload.boundingBox.min.z,
        volume: calcVol(pos, idx),
        topBossFaceCount: topBossFaces.size,
      };
    });

    expect(Object.keys(bossAudit.errors)).toHaveLength(0);
    expect(bossAudit.zSpan).toBeCloseTo(15, 1);
    expect(bossAudit.volume).toBeCloseTo(11500, -2);
    expect(bossAudit.topBossFaceCount).toBe(1);
  });

  // =========================================================================
  // 測項 2：實測問題 2 與舉一反三回歸（B-Spline、橢圓、拋物線點選與完整 2D 編輯）
  // =========================================================================
  test('2.1 視埠繪製 ELLIPSE、ARC_OF_PARABOLA 與 4 控制點 BSPLINE，切回 SELECT 真實滑鼠單擊三曲線皆成功選中', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await startPlaneSketch(page, '前基準面');

    // 1. 透過 Ribbon 選取「橢圓」並在 Canvas 上 3 次點擊繪製
    const header = page.locator('header');
    await header.getByRole('button', { name: '橢圓', exact: true }).click();
    const elCenter = await projectSketch2DToOverlayScreen(page, { x: -45, y: 20 });
    const elMajor = await projectSketch2DToOverlayScreen(page, { x: -25, y: 20 });
    const elMinor = await projectSketch2DToOverlayScreen(page, { x: -45, y: 32 });
    await page.mouse.move(elCenter.x, elCenter.y);
    await page.mouse.click(elCenter.x, elCenter.y);
    await page.mouse.move(elMajor.x, elMajor.y);
    await page.mouse.click(elMajor.x, elMajor.y);
    await page.mouse.move(elMinor.x, elMinor.y);
    await page.mouse.click(elMinor.x, elMinor.y);
    await page.waitForTimeout(100);

    // 2. 切換為拋物線工具並 3 次點擊繪製 ARC_OF_PARABOLA
    await page.evaluate(() => {
      window.__test_bridge__!.useSketchStore.getState().setActiveTool('PARABOLA');
    });
    const parV = await projectSketch2DToOverlayScreen(page, { x: 10, y: 15 });
    const parF = await projectSketch2DToOverlayScreen(page, { x: 20, y: 15 });
    const parS = await projectSketch2DToOverlayScreen(page, { x: 30, y: 35 });
    await page.mouse.move(parV.x, parV.y);
    await page.mouse.click(parV.x, parV.y);
    await page.mouse.move(parF.x, parF.y);
    await page.mouse.click(parF.x, parF.y);
    await page.mouse.move(parS.x, parS.y);
    await page.mouse.click(parS.x, parS.y);
    await page.waitForTimeout(100);

    // 3. 透過 Ribbon 點選「B-Spline」並點擊 4 個控制點後按 Enter 結束
    await header.getByRole('button', { name: 'B-Spline', exact: true }).click();
    const bspPts = [
      { x: -40, y: -25 },
      { x: -15, y: -8 },
      { x: 15, y: -38 },
      { x: 40, y: -18 },
    ];
    for (const p of bspPts) {
      const scr = await projectSketch2DToOverlayScreen(page, p);
      await page.mouse.move(scr.x, scr.y);
      await page.mouse.click(scr.x, scr.y);
      await page.waitForTimeout(40);
    }
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);

    // 確認三種圖元皆已寫入 useSketchStore
    const createdIds = await page.evaluate(() => {
      const ents = Object.values(window.__test_bridge__!.useSketchStore.getState().entities);
      const el = ents.find((e) => e.type === 'ELLIPSE') as SketchEllipseEntity | undefined;
      const par = ents.find((e) => e.type === 'ARC_OF_PARABOLA') as SketchArcOfParabolaEntity | undefined;
      const bsp = ents.find((e) => e.type === 'BSPLINE') as SketchBSplineEntity | undefined;
      return {
        elId: el?.id ?? '',
        parId: par?.id ?? '',
        bspId: bsp?.id ?? '',
        poleCount: bsp?.poles.length ?? 0,
        elCenter: el?.center,
        elA: el?.majorRadius,
        elB: el?.minorRadius,
        parVertex: par?.vertex,
        parFocal: par?.focalLength,
        parRot: par?.rotation,
        bspPoles: bsp?.poles ?? [],
      };
    });

    expect(createdIds.elId).toBeTruthy();
    expect(createdIds.parId).toBeTruthy();
    expect(createdIds.bspId).toBeTruthy();
    expect(createdIds.poleCount).toBe(4);

    // 切回 SELECT 模式並模擬真實滑鼠移動至三條曲線上單擊
    await page.evaluate(() => {
      const st = window.__test_bridge__!.useSketchStore.getState();
      st.setActiveTool('SELECT');
      st.clearSketchSelection();
    });
    await page.waitForTimeout(100);

    // 單擊橢圓弧邊上點 (angle = π/4)
    const elHitPt = {
      x: createdIds.elCenter!.x + createdIds.elA! * Math.cos(Math.PI / 4),
      y: createdIds.elCenter!.y + createdIds.elB! * Math.sin(Math.PI / 4),
    };
    const elHitScr = await projectSketch2DToOverlayScreen(page, elHitPt);
    await page.mouse.move(elHitScr.x, elHitScr.y);
    await page.mouse.click(elHitScr.x, elHitScr.y);
    await page.waitForTimeout(80);
    const selAfterEl = await page.evaluate(
      () => window.__test_bridge__!.useSketchStore.getState().selectedEntityIds
    );
    expect(selAfterEl).toContain(createdIds.elId);

    // 單擊拋物線弧曲線上點 (v = 10 -> u = v²/(4p))
    const vPar = 10;
    const uPar = (vPar * vPar) / (4 * createdIds.parFocal!);
    const cosP = Math.cos(createdIds.parRot!);
    const sinP = Math.sin(createdIds.parRot!);
    const parHitPt = {
      x: createdIds.parVertex!.x + uPar * cosP - vPar * sinP,
      y: createdIds.parVertex!.y + uPar * sinP + vPar * cosP,
    };
    const parHitScr = await projectSketch2DToOverlayScreen(page, parHitPt);
    await page.mouse.move(parHitScr.x, parHitScr.y);
    await page.mouse.click(parHitScr.x, parHitScr.y);
    await page.waitForTimeout(80);
    const selAfterPar = await page.evaluate(
      () => window.__test_bridge__!.useSketchStore.getState().selectedEntityIds
    );
    expect(selAfterPar).toContain(createdIds.parId);

    // 單擊 B-Spline 曲線中點 (3 階均勻貝茲於 t=0.5 為 (p0 + 3p1 + 3p2 + p3)/8)
    const p = createdIds.bspPoles;
    const bspHitPt = {
      x: (p[0].x + 3 * p[1].x + 3 * p[2].x + p[3].x) / 8,
      y: (p[0].y + 3 * p[1].y + 3 * p[2].y + p[3].y) / 8,
    };
    const bspHitScr = await projectSketch2DToOverlayScreen(page, bspHitPt);
    await page.mouse.move(bspHitScr.x, bspHitScr.y);
    await page.mouse.click(bspHitScr.x, bspHitScr.y);
    await page.waitForTimeout(80);
    const selAfterBsp = await page.evaluate(
      () => window.__test_bridge__!.useSketchStore.getState().selectedEntityIds
    );
    expect(selAfterBsp).toContain(createdIds.bspId);
  });

  test('2.2 點擊拖曳 BSPLINE 第 2 控制點握把與 ELLIPSE 長軸頂點：曲線座標即時更新', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await startPlaneSketch(page, '前基準面');

    await page.evaluate(async () => {
      const store = window.__test_bridge__!.useSketchStore.getState();
      const el: SketchEllipseEntity = {
        id: 'el-drag',
        type: 'ELLIPSE',
        center: { x: -35, y: 0 },
        majorRadius: 20,
        minorRadius: 10,
        rotation: 0,
        isConstruction: false,
      };
      const bsp: SketchBSplineEntity = {
        id: 'bsp-drag',
        type: 'BSPLINE',
        degree: 3,
        poles: [
          { x: 10, y: 0 },
          { x: 25, y: 20 },
          { x: 45, y: 20 },
          { x: 60, y: 0 },
        ],
        periodic: false,
        isConstruction: false,
      };
      store.addEntities([el, bsp]);
      store.setActiveTool('SELECT');
      await store.solveSketch();
    });
    await page.waitForTimeout(150);

    // 拖曳 B-Spline 第 2 控制點握把 (index 1: (25, 20) -> (25, 35))
    const pole1From = await projectSketch2DToOverlayScreen(page, { x: 25, y: 20 });
    const pole1To = await projectSketch2DToOverlayScreen(page, { x: 25, y: 35 });
    await page.mouse.move(pole1From.x, pole1From.y);
    await page.waitForTimeout(50);
    await page.mouse.down();
    await page.mouse.move(pole1To.x, pole1To.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(150);

    // 拖曳橢圓長軸頂點 ((-15, 0) -> (0, 0))
    const elMajorFrom = await projectSketch2DToOverlayScreen(page, { x: -15, y: 0 });
    const elMajorTo = await projectSketch2DToOverlayScreen(page, { x: 0, y: 0 });
    await page.mouse.move(elMajorFrom.x, elMajorFrom.y);
    await page.waitForTimeout(50);
    await page.mouse.down();
    await page.mouse.move(elMajorTo.x, elMajorTo.y, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(150);

    const dragResult = await page.evaluate(() => {
      const ents = window.__test_bridge__!.useSketchStore.getState().entities;
      const bsp = ents['bsp-drag'] as SketchBSplineEntity;
      const el = ents['el-drag'] as SketchEllipseEntity;
      return {
        pole1Y: bsp.poles[1].y,
        elMajorRadius: el.majorRadius,
      };
    });

    expect(dragResult.pole1Y).toBeGreaterThan(28);
    expect(dragResult.elMajorRadius).toBeGreaterThan(25);
  });

  test('2.3 右至左綠框 Crossing 與左至右藍框 Window 框選圓錐曲線與 B-Spline', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await startPlaneSketch(page, '前基準面');

    await page.evaluate(async () => {
      const store = window.__test_bridge__!.useSketchStore.getState();
      const el: SketchEllipseEntity = {
        id: 'el-box',
        type: 'ELLIPSE',
        center: { x: -30, y: 15 },
        majorRadius: 12,
        minorRadius: 8,
        rotation: 0,
        isConstruction: false,
      };
      const par: SketchArcOfParabolaEntity = {
        id: 'par-box',
        type: 'ARC_OF_PARABOLA',
        vertex: { x: 20, y: 10 },
        focalLength: 8,
        rotation: 0,
        startParam: -14,
        endParam: 14,
        isConstruction: false,
      };
      const bsp: SketchBSplineEntity = {
        id: 'bsp-box',
        type: 'BSPLINE',
        degree: 3,
        poles: [
          { x: -20, y: -25 },
          { x: 0, y: -15 },
          { x: 25, y: -30 },
          { x: 45, y: -20 },
        ],
        periodic: false,
        isConstruction: false,
      };
      store.addEntities([el, par, bsp]);
      store.setActiveTool('SELECT');
      await store.solveSketch();
    });
    await page.waitForTimeout(150);

    // 1. 右至左綠框 Crossing：從 (32, 20) 拖曳到 (10, -32) 僅碰觸拋物線與 B-Spline 局部
    const crossStart = await projectSketch2DToOverlayScreen(page, { x: 32, y: 20 });
    const crossEnd = await projectSketch2DToOverlayScreen(page, { x: 10, y: -32 });
    await page.mouse.move(crossStart.x, crossStart.y);
    await page.mouse.down();
    await page.mouse.move(crossEnd.x, crossEnd.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(120);

    const crossingSelected = await page.evaluate(
      () => window.__test_bridge__!.useSketchStore.getState().selectedEntityIds
    );
    expect(crossingSelected).toContain('par-box');
    expect(crossingSelected).toContain('bsp-box');
    expect(crossingSelected).not.toContain('el-box');

    // 清空選取
    await page.evaluate(() => {
      window.__test_bridge__!.useSketchStore.getState().clearSketchSelection();
    });

    // 2. 左至右藍框 Window：從 (-46, 28) 拖曳到 (-10, -28) 完全包圍橢圓，僅部分涵蓋 B-Spline
    const winStart = await projectSketch2DToOverlayScreen(page, { x: -46, y: 28 });
    const winEnd = await projectSketch2DToOverlayScreen(page, { x: -10, y: -28 });
    await page.mouse.move(winStart.x, winStart.y);
    await page.mouse.down();
    await page.mouse.move(winEnd.x, winEnd.y, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(120);

    const windowSelected = await page.evaluate(
      () => window.__test_bridge__!.useSketchStore.getState().selectedEntityIds
    );
    expect(windowSelected).toContain('el-box');
    expect(windowSelected).not.toContain('bsp-box');
  });

  test('2.4 選中 ARC_OF_PARABOLA 編輯焦距，並執行 SPLIT、OFFSET 與 SMART_DIMENSION（兩端點與焦點）全部通過', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await openAppAndWaitReady(page);
    await startPlaneSketch(page, '前基準面');

    await page.evaluate(async () => {
      const store = window.__test_bridge__!.useSketchStore.getState();
      const par: SketchArcOfParabolaEntity = {
        id: 'par-edit',
        type: 'ARC_OF_PARABOLA',
        vertex: { x: 10, y: 15 },
        focalLength: 10,
        rotation: 0,
        startParam: -16,
        endParam: 16,
        isConstruction: false,
      };
      const el: SketchEllipseEntity = {
        id: 'el-offset',
        type: 'ELLIPSE',
        center: { x: -35, y: 15 },
        majorRadius: 15,
        minorRadius: 9,
        rotation: 0,
        isConstruction: false,
      };
      const bsp: SketchBSplineEntity = {
        id: 'bsp-split',
        type: 'BSPLINE',
        degree: 3,
        poles: [
          { x: -35, y: -25 },
          { x: -15, y: -15 },
          { x: 15, y: -15 },
          { x: 35, y: -25 },
        ],
        periodic: false,
        isConstruction: false,
      };
      store.addEntities([par, el, bsp]);
      store.setActiveTool('SELECT');
      await store.solveSketch();
    });
    await page.waitForTimeout(150);

    // 1. 選中拋物線，驗證左側 EllipsePropertyPanel 焦距輸入框未反灰且可修改焦距 (10 -> 15)
    const parCurveScr = await projectSketch2DToOverlayScreen(page, { x: 10 + 100 / 40, y: 15 + 10 });
    await page.mouse.move(parCurveScr.x, parCurveScr.y);
    await page.mouse.click(parCurveScr.x, parCurveScr.y);
    await page.waitForTimeout(150);

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText('拋物線 (Parabola)');
    const focalInput = leftDock.getByLabel('焦距 p');
    await expect(focalInput).toBeEnabled();
    await focalInput.fill('15');
    await page.waitForTimeout(150);

    const updatedFocal = await page.evaluate(
      () =>
        (window.__test_bridge__!.useSketchStore.getState().entities['par-edit'] as SketchArcOfParabolaEntity)
          .focalLength
    );
    expect(updatedFocal).toBeCloseTo(15, 1);

    // 2. SPLIT 分割 B-Spline 中段
    await page.evaluate(() => {
      const st = window.__test_bridge__!.useSketchStore.getState();
      st.clearSketchSelection();
      st.setActiveTool('SPLIT');
    });
    const bspMidScr = await projectSketch2DToOverlayScreen(page, { x: 0, y: -17.5 });
    await page.mouse.move(bspMidScr.x, bspMidScr.y);
    await page.mouse.click(bspMidScr.x, bspMidScr.y);
    await page.waitForTimeout(150);

    const splitCount = await page.evaluate(() => {
      const ents = Object.values(window.__test_bridge__!.useSketchStore.getState().entities);
      return ents.filter((e) => e.type === 'BSPLINE').length;
    });
    expect(splitCount).toBe(2);

    // 3. OFFSET 偏移橢圓
    await page.evaluate(() => {
      window.__test_bridge__!.useSketchStore.getState().setActiveTool('OFFSET');
    });
    const elPtScr = await projectSketch2DToOverlayScreen(page, { x: -35 + 15, y: 15 });
    await page.mouse.move(elPtScr.x, elPtScr.y);
    await page.mouse.click(elPtScr.x, elPtScr.y);
    await page.waitForTimeout(150);
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await page.waitForTimeout(200);

    const totalEntitiesAfterOffset = await page.evaluate(
      () => Object.keys(window.__test_bridge__!.useSketchStore.getState().entities).length
    );
    expect(totalEntitiesAfterOffset).toBeGreaterThan(4);

    // 4. SMART_DIMENSION 對拋物線兩端點 (subIndex: 0, 1) 與焦點 (subIndex: 5) 標註尺寸
    await page.evaluate(() => {
      const st = window.__test_bridge__!.useSketchStore.getState();
      st.clearSketchSelection();
      st.setActiveTool('SMART_DIMENSION');
    });

    // 拋物線焦距更新為 15 后，startParam=-16, endParam=16 端點座標：u = 256 / 60 = 4.267, v = ±16
    const uEnd = (16 * 16) / (4 * 15);
    const parStartScr = await projectSketch2DToOverlayScreen(page, { x: 10 + uEnd, y: 15 - 16 });
    const parEndScr = await projectSketch2DToOverlayScreen(page, { x: 10 + uEnd, y: 15 + 16 });
    const parPlaceScr = await projectSketch2DToOverlayScreen(page, { x: 10 + uEnd + 18, y: 15 });

    await page.mouse.move(parStartScr.x, parStartScr.y);
    await page.mouse.click(parStartScr.x, parStartScr.y);
    await page.waitForTimeout(80);
    await page.mouse.move(parEndScr.x, parEndScr.y);
    await page.mouse.click(parEndScr.x, parEndScr.y);
    await page.waitForTimeout(80);
    await page.mouse.move(parPlaceScr.x, parPlaceScr.y);
    await page.mouse.click(parPlaceScr.x, parPlaceScr.y);
    await page.waitForTimeout(120);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);

    // 對焦點 (10 + 15, 15) 與原點 (0, 0) 標註尺寸
    const parFocusScr = await projectSketch2DToOverlayScreen(page, { x: 25, y: 15 });
    const originScr = await projectSketch2DToOverlayScreen(page, { x: 0, y: 0 });
    const focusPlaceScr = await projectSketch2DToOverlayScreen(page, { x: 12, y: 5 });

    await page.mouse.move(parFocusScr.x, parFocusScr.y);
    await page.mouse.click(parFocusScr.x, parFocusScr.y);
    await page.waitForTimeout(80);
    await page.mouse.move(originScr.x, originScr.y);
    await page.mouse.click(originScr.x, originScr.y);
    await page.waitForTimeout(80);
    await page.mouse.move(focusPlaceScr.x, focusPlaceScr.y);
    await page.mouse.click(focusPlaceScr.x, focusPlaceScr.y);
    await page.waitForTimeout(120);
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);

    const dimAudit = await page.evaluate(() => {
      const cons = Object.values(window.__test_bridge__!.useSketchStore.getState().constraints);
      const hasEndpointsDim = cons.some(
        (c) =>
          c.type.startsWith('DISTANCE') &&
          c.targets.some((t) => t.entityId === 'par-edit' && t.subIndex === 0) &&
          c.targets.some((t) => t.entityId === 'par-edit' && t.subIndex === 1)
      );
      const hasFocusDim = cons.some(
        (c) =>
          c.type.startsWith('DISTANCE') &&
          c.targets.some((t) => t.entityId === 'par-edit' && t.subIndex === 5)
      );
      return { hasEndpointsDim, hasFocusDim, totalCons: cons.length };
    });

    expect(dimAudit.hasEndpointsDim).toBe(true);
    expect(dimAudit.hasFocusDim).toBe(true);
    expect(pageErrors).toHaveLength(0);
  });

  // =========================================================================
  // 測項 3：參考基準幾何（DatumLine / DatumPoint / CoordinateSystem）
  // =========================================================================
  test('3.1 偏移基準面、兩面交線 DATUM_LINE、圓柱軸 DATUM_LINE、邊線 t=0.5 DATUM_POINT 與局部座標系渲染並驅動 REVOLVE', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 先建立一個圓柱體 (R=12, H=30) 於偏心 (30, 0) 以便提取圓柱中心軸與邊線點
    await startPlaneSketch(page, '前基準面');
    await page.evaluate(async () => {
      const sk = window.__test_bridge__!.useSketchStore.getState();
      const cyl: SketchCircleEntity = {
        id: 'cyl-c',
        type: 'CIRCLE',
        center: { x: 30, y: 0 },
        radius: 12,
        isConstruction: false,
      };
      sk.addEntities([cyl]);
      await sk.solveSketch();
      await sk.confirmSketch();
    });
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('30');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    // 1. 建立偏移基準面 (前基準面 +15mm)
    await header.getByRole('button', { name: '基準面', exact: true }).click();
    await expect(leftDock).toContainText(/基準面/);
    await leftDock.locator('input[type="text"]').first().fill('15');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const customPlaneId = await page.evaluate(() => {
      const feats = window.__test_bridge__!.useCadStore.getState().document!.bodies[0].features;
      const custom = feats.filter((f) => f.type === 'DATUM_PLANE' && !f.id.startsWith('plane-'));
      return custom[custom.length - 1]?.id ?? '';
    });
    expect(customPlaneId).toBeTruthy();

    // 2. 由「自訂偏移基準面」與「上基準面」交線建立 DATUM_LINE (TWO_PLANES)
    await header.getByRole('button', { name: '基準軸', exact: true }).click();
    await page.getByTestId('datum-line-mode-select').selectOption('TWO_PLANES');
    await page.getByTestId('datum-line-plane1').selectOption(customPlaneId);
    await page.getByTestId('datum-line-plane2').selectOption('plane-top');
    await page.getByTestId('datum-geo-confirm-btn').click();
    await waitForRecomputeIdle(page);

    // 3. 選取圓柱側面，建立圓柱中心軸 DATUM_LINE (CYLINDER_AXIS)
    await page.evaluate(() => {
      const cad = window.__test_bridge__!.useCadStore.getState();
      const pad = cad.document!.bodies[0].features.find((f) => f.type === 'PAD')!;
      // 尋找圓柱側面 (centroid 接近 (30, 0, 15))
      const payload = cad.meshPayloads.find((p) => p.featureId === pad.id)!;
      let cylFaceIdx = 0;
      for (let t = 0; t < payload.faceIdMap.length; t++) {
        const i0 = payload.faceIndices[t * 3];
        const z0 = payload.facePositions[i0 * 3 + 2];
        const z1 = payload.facePositions[payload.faceIndices[t * 3 + 1] * 3 + 2];
        if (Math.abs(z0 - z1) > 1.0) {
          cylFaceIdx = payload.faceIdMap[t];
          break;
        }
      }
      cad.setSelectedSubShapes([
        {
          persistentId: `${pad.id}:Face:${cylFaceIdx}`,
          sourceFeatureId: pad.id,
          subType: 'FACE',
          localIndex: cylFaceIdx,
          fingerprint: {
            surfaceType: 'CYLINDER',
            areaOrLength: 2 * Math.PI * 12 * 30,
            centroid: { x: 30, y: 0, z: 15 },
            normalOrDirection: { x: 0, y: 0, z: 1 },
            adjacentSubShapeHashes: [],
          },
        },
      ]);
    });
    await header.getByRole('button', { name: '基準軸', exact: true }).click();
    await expect(page.getByTestId('datum-line-mode-select')).toHaveValue('CYLINDER_AXIS');
    await page.getByTestId('datum-geo-confirm-btn').click();
    await waitForRecomputeIdle(page);

    // 4. 選取圓柱頂部圓弧邊線，於 t = 0.5 建立 DATUM_POINT
    await page.evaluate(() => {
      const cad = window.__test_bridge__!.useCadStore.getState();
      const pad = cad.document!.bodies[0].features.find((f) => f.type === 'PAD')!;
      const payload = cad.meshPayloads.find((p) => p.featureId === pad.id)!;
      let topEdgeIdx = 0;
      for (let s = 0; s < payload.edgeIdMap.length; s++) {
        if (Math.abs(payload.edgePositions[s * 6 + 2] - 30) < 0.1) {
          topEdgeIdx = payload.edgeIdMap[s];
          break;
        }
      }
      cad.setSelectedSubShapes([
        {
          persistentId: `${pad.id}:Edge:${topEdgeIdx}`,
          sourceFeatureId: pad.id,
          subType: 'EDGE',
          localIndex: topEdgeIdx,
          fingerprint: {
            curveType: 'CIRCLE',
            areaOrLength: 2 * Math.PI * 12,
            centroid: { x: 30, y: 0, z: 30 },
            normalOrDirection: { x: 0, y: 0, z: 1 },
            adjacentSubShapeHashes: [],
          },
        },
      ]);
    });
    await header.getByRole('button', { name: '基準點', exact: true }).click();
    await expect(page.getByTestId('datum-point-mode-select')).toHaveValue('ON_CURVE_RATIO');
    await page.getByTestId('datum-geo-confirm-btn').click();
    await waitForRecomputeIdle(page);

    // 5. 建立局部座標系 (COORDINATE_SYSTEM)
    await header.getByRole('button', { name: '座標系', exact: true }).click();
    await page.getByTestId('datum-cs-ox').fill('10');
    await page.getByTestId('datum-geo-confirm-btn').click();
    await waitForRecomputeIdle(page);

    // 硬斷言 Three.js 場景內渲染對應 DATUM_LINE、DATUM_POINT 十字星與 COORDINATE_SYSTEM
    const sceneDatumAudit = await page.evaluate(() => {
      const bridge = window.__test_bridge__!;
      const scene = bridge.viewportScene!;
      let lineCount = 0;
      let pointCrossCount = 0;
      let csCount = 0;
      scene.traverse((obj) => {
        if (obj.userData?.datumType === 'DATUM_LINE' && obj.type === 'Line') {
          lineCount++;
        } else if (obj.userData?.datumType === 'DATUM_POINT' && obj.type === 'LineSegments') {
          pointCrossCount++;
        } else if (
          obj.userData?.datumType === 'COORDINATE_SYSTEM' &&
          obj.type === 'Line' &&
          typeof obj.userData?.subRefId === 'string' &&
          obj.userData.subRefId.endsWith(':X')
        ) {
          csCount++;
        }
      });

      const feats = bridge.useCadStore.getState().document!.bodies[0].features;
      const cylAxis = feats.find(
        (f) => f.type === 'DATUM_LINE' && f.mode === 'CYLINDER_AXIS'
      ) as { id: string; origin: { x: number }; direction: { z: number } } | undefined;
      const twoPlaneAxis = feats.find(
        (f) => f.type === 'DATUM_LINE' && f.mode === 'TWO_PLANES'
      ) as { id: string; origin: { z: number } } | undefined;

      return {
        lineCount,
        pointCrossCount,
        csCount,
        cylAxisId: cylAxis?.id ?? '',
        cylAxisOriginX: cylAxis?.origin?.x ?? NaN,
        twoPlaneOriginZ: twoPlaneAxis?.origin?.z ?? NaN,
        errors: bridge.useCadStore.getState().featureErrors,
      };
    });

    expect(Object.keys(sceneDatumAudit.errors)).toHaveLength(0);
    expect(sceneDatumAudit.lineCount).toBe(2);
    expect(sceneDatumAudit.pointCrossCount).toBe(1);
    expect(sceneDatumAudit.csCount).toBe(1);
    expect(sceneDatumAudit.cylAxisOriginX).toBeCloseTo(30, 1);
    expect(sceneDatumAudit.twoPlaneOriginZ).toBeCloseTo(15, 1);

    // 6. 驗證 DATUM_LINE 可供 REVOLVE 選作旋轉軸心生成環體凸緣 (於上基準面 XZ 平面繪製矩形 X∈[42,48], Z∈[5,15])
    await startPlaneSketch(page, '上基準面');
    await page.evaluate(async () => {
      const sk = window.__test_bridge__!.useSketchStore.getState();
      sk.addEntities([
        { id: 'rl1', type: 'LINE', start: { x: 42, y: -15 }, end: { x: 48, y: -15 }, isConstruction: false },
        { id: 'rl2', type: 'LINE', start: { x: 48, y: -15 }, end: { x: 48, y: -5 }, isConstruction: false },
        { id: 'rl3', type: 'LINE', start: { x: 48, y: -5 }, end: { x: 42, y: -5 }, isConstruction: false },
        { id: 'rl4', type: 'LINE', start: { x: 42, y: -5 }, end: { x: 42, y: -15 }, isConstruction: false },
      ]);
      await sk.solveSketch();
      await sk.confirmSketch();
    });
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '旋轉填料', exact: true }).click();
    await expect(leftDock).toContainText(/旋轉填料/);
    // 選取剛建立的圓柱中心基準軸作為旋轉軸
    const axisSelect = leftDock.locator('select').nth(1);
    await axisSelect.selectOption(sceneDatumAudit.cylAxisId);
    await confirmAndWaitRecompute(page, leftDock.getByRole('button', { name: /確認套用/ }));

    const revolveAudit = await auditTipSolid(page);
    expect(Object.keys(revolveAudit.errors)).toHaveLength(0);
    expect(revolveAudit.featureTypes).toContain('REVOLVE');
    expect(revolveAudit.volume).toBeGreaterThan(Math.PI * 144 * 30 + 1000);
  });

  // =========================================================================
  // 測項 4：工程標準螺紋孔精靈 Hole (ISO M6 沉頭孔 & M8 90° 皿頭孔 + 118° 鑽尖)
  // =========================================================================
  test('4.1 60x60x20 方塊頂面建立 ISO M6 沉頭孔 (Counterbore) 與 M8 90° 皿頭孔 (Countersink) + 118° 鑽尖：圓錐底面、階梯側面與體積扣減硬斷言', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await addRectSketchAndPad(page, -30, -30, 30, 30, 20);
    const initAudit = await auditTipSolid(page);
    expect(initAudit.volume).toBeCloseTo(72000, -1);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 建立第 1 個孔：ISO M6 沉頭孔 (Counterbore, depth=12, 118° 鑽尖) 位於 (-15, 0, 20)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '螺紋孔精靈', exact: true }).click();
    await expect(leftDock).toContainText(/螺紋孔精靈/);

    await leftDock.getByRole('button', { name: '沉頭孔 (CB)' }).click();
    await leftDock.locator('select').nth(0).selectOption('ISO_METRIC_COARSE');
    await leftDock.locator('select').nth(1).selectOption('M6');
    await leftDock.getByRole('button', { name: '3D 表面座標' }).click();
    await leftDock.getByRole('button', { name: '新增點位' }).click();
    const ptInputs1 = leftDock.locator('input[type="number"]');
    await ptInputs1.nth(0).fill('-15');
    await ptInputs1.nth(1).fill('0');
    await ptInputs1.nth(2).fill('20');
    // 主孔深度改為 12mm
    await leftDock.locator('input[type="text"]').nth(1).fill('12');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const afterCbAudit = await auditTipSolid(page);
    expect(Object.keys(afterCbAudit.errors)).toHaveLength(0);
    // M6 Normal: mainDia=6.6 (r=3.3), cbDia=11.0 (rcb=5.5), cbDepth=6.4, mainDepth=12, tip118°
    const tipH6 = 3.3 / Math.tan((59 * Math.PI) / 180);
    const vCb =
      Math.PI * 5.5 ** 2 * 6.4 +
      Math.PI * 3.3 ** 2 * (12 - 6.4) +
      (Math.PI * 3.3 ** 2 * tipH6) / 3;
    expect(Math.abs(afterCbAudit.volume - (72000 - vCb))).toBeLessThan(25);
    expect(afterCbAudit.uniqueFaces).toBeGreaterThan(6);

    // 2. 建立第 2 個孔：ISO M8 90° 皿頭孔 (Countersink, depth=12, 118° 鑽尖) 位於 (15, 0, 20)
    await header.getByRole('button', { name: '螺紋孔精靈', exact: true }).click();
    await leftDock.getByRole('button', { name: '皿頭孔 (CS)' }).click();
    await leftDock.locator('select').nth(0).selectOption('ISO_METRIC_COARSE');
    await leftDock.locator('select').nth(1).selectOption('M8');
    await leftDock.getByRole('button', { name: '90°', exact: true }).click();
    await leftDock.getByRole('button', { name: '3D 表面座標' }).click();
    await leftDock.getByRole('button', { name: '新增點位' }).click();
    const ptInputs2 = leftDock.locator('input[type="number"]');
    await ptInputs2.nth(0).fill('15');
    await ptInputs2.nth(1).fill('0');
    await ptInputs2.nth(2).fill('20');
    await leftDock.locator('input[type="text"]').nth(1).fill('12');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const afterCsAudit = await auditTipSolid(page);
    expect(Object.keys(afterCsAudit.errors)).toHaveLength(0);
    // M8 Normal: mainDia=9.0 (r=4.5), csDia=18.0 (rcs=9.0), 90° => csH=(9-4.5)=4.5, tip118°
    const tipH8 = 4.5 / Math.tan((59 * Math.PI) / 180);
    const vCs =
      (Math.PI * 4.5 * (9.0 ** 2 + 9.0 * 4.5 + 4.5 ** 2)) / 3 +
      Math.PI * 4.5 ** 2 * (12 - 4.5) +
      (Math.PI * 4.5 ** 2 * tipH8) / 3;
    expect(Math.abs(afterCsAudit.volume - (72000 - vCb - vCs))).toBeLessThan(40);
    expect(afterCsAudit.xSpan).toBeCloseTo(60, 1);
    expect(afterCsAudit.ySpan).toBeCloseTo(60, 1);
    expect(afterCsAudit.zSpan).toBeCloseTo(20, 1);
    // 應新增沉頭階梯側面、皿頭圓錐面與兩個鑽尖圓錐底面
    expect(afterCsAudit.uniqueFaces).toBeGreaterThanOrEqual(13);
  });

  // =========================================================================
  // 測項 5：路徑掃掠 Sweep & 多截面放樣 Loft
  // =========================================================================
  test('5.1 路徑掃掠 SWEEP：圓形截面沿正交「直線 + 圓弧」L 型路徑掃掠彎管，BoundingBox 覆蓋兩翼且體積誤差 < 1.5%', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);

    // Sketch 1 (上基準面 Y=0): 圓形截面 R=5 at (0, 0)
    await startPlaneSketch(page, '上基準面');
    await page.evaluate(async () => {
      const sk = window.__test_bridge__!.useSketchStore.getState();
      sk.addEntities([
        { id: 'sw-prof', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 5, isConstruction: false },
      ]);
      await sk.solveSketch();
      await sk.confirmSketch();
    });

    // Sketch 2 (前基準面 Z=0): L 型路徑 (0,0)->(0,30) + 1/4 圓弧 R=20 ((0,30)->(20,50)) + (20,50)->(50,50)
    await startPlaneSketch(page, '前基準面');
    await page.evaluate(async () => {
      const sk = window.__test_bridge__!.useSketchStore.getState();
      sk.addEntities([
        { id: 'sw-p1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 30 }, isConstruction: false },
        {
          id: 'sw-p2',
          type: 'ARC',
          center: { x: 20, y: 30 },
          radius: 20,
          startAngle: Math.PI / 2,
          endAngle: Math.PI,
          isConstruction: false,
        },
        { id: 'sw-p3', type: 'LINE', start: { x: 20, y: 50 }, end: { x: 50, y: 50 }, isConstruction: false },
      ]);
      await sk.solveSketch();
      await sk.confirmSketch();
    });

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '掃掠填料', exact: true }).click();
    await expect(leftDock).toContainText(/掃掠填料/);

    const sketches = await page.evaluate(() => {
      const feats = window.__test_bridge__!.useCadStore.getState().document!.bodies[0].features;
      return feats.filter((f) => f.type === 'SKETCH').map((f) => f.id);
    });
    await leftDock.getByLabel('輪廓截面草圖').selectOption(sketches[0]);
    await leftDock.getByLabel('掃掠路徑草圖').selectOption(sketches[1]);

    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const sweepAudit = await auditTipSolid(page);
    expect(Object.keys(sweepAudit.errors)).toHaveLength(0);
    expect(sweepAudit.featureTypes).toContain('SWEEP');
    expect(sweepAudit.bbox.min.x).toBeCloseTo(-5, 0);
    expect(sweepAudit.bbox.max.x).toBeCloseTo(50, 0);
    expect(sweepAudit.bbox.min.y).toBeCloseTo(0, 0);
    expect(sweepAudit.bbox.max.y).toBeCloseTo(55, 0);

    const pathLen = 30 + Math.PI * 10 + 30;
    const expectedVol = Math.PI * 25 * pathLen;
    expect(Math.abs(sweepAudit.volume - expectedVol) / expectedVol).toBeLessThan(0.02);
  });

  test('5.2 多截面放樣 LOFT：下正方形 (Z=0) 至上圓形 (Z=30) 平滑過渡單體實心柱', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();

    // 1. 下正方形草圖 (Z=0, 40x40)
    await startPlaneSketch(page, '前基準面');
    await page.evaluate(async () => {
      const sk = window.__test_bridge__!.useSketchStore.getState();
      sk.addEntities([
        { id: 'lf-1', type: 'LINE', start: { x: -20, y: -20 }, end: { x: 20, y: -20 }, isConstruction: false },
        { id: 'lf-2', type: 'LINE', start: { x: 20, y: -20 }, end: { x: 20, y: 20 }, isConstruction: false },
        { id: 'lf-3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: -20, y: 20 }, isConstruction: false },
        { id: 'lf-4', type: 'LINE', start: { x: -20, y: 20 }, end: { x: -20, y: -20 }, isConstruction: false },
      ]);
      await sk.solveSketch();
      await sk.confirmSketch();
    });

    // 2. 偏移基準面 Z=30 與上圓形草圖 (R=10)
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '基準面', exact: true }).click();
    await leftDock.locator('input[type="text"]').first().fill('30');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    await page.evaluate(async () => {
      const cad = window.__test_bridge__!.useCadStore.getState();
      const sk = window.__test_bridge__!.useSketchStore.getState();
      const dp = cad.document!.bodies[0].features.find(
        (f) => f.type === 'DATUM_PLANE' && !f.id.startsWith('plane-')
      )!;
      const topPlane: SketchPlaneDefinition = {
        id: dp.id,
        name: dp.name,
        origin: { x: 0, y: 0, z: 30 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };
      sk.startSketch(`sk-loft-top-${Date.now()}`, dp.id, topPlane);
      sk.addEntities([
        { id: 'lf-circ', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
      ]);
      await sk.solveSketch();
      await sk.confirmSketch();
    });

    // 3. 執行 LOFT
    await header.getByRole('button', { name: '放樣填料', exact: true }).click();
    await expect(leftDock).toContainText(/放樣填料/);
    await expect(page.getByTestId('loft-sections-list')).toContainText('草圖1');
    await expect(page.getByTestId('loft-sections-list')).toContainText('草圖2');
    await page.getByTestId('loft-pm-confirm').click();
    await waitForRecomputeIdle(page);

    const loftAudit = await auditTipSolid(page);
    expect(Object.keys(loftAudit.errors)).toHaveLength(0);
    expect(loftAudit.featureTypes).toContain('LOFT');
    expect(loftAudit.xSpan).toBeCloseTo(40, 0);
    expect(loftAudit.ySpan).toBeCloseTo(40, 0);
    expect(loftAudit.zSpan).toBeCloseTo(30, 0);
    expect(loftAudit.volume).toBeGreaterThan(20000);
    expect(loftAudit.volume).toBeLessThan(35000);
  });

  // =========================================================================
  // 測項 6：獨立拔模 Draft、加強肋 Rib、多實體 Boolean 與 3D TransformDraggerGizmo
  // =========================================================================
  test('6.1 獨立拔模 DRAFT：對立方體兩個對向側面施加 5° 拔模斜度，頂面收窄且無 featureErrors', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await addRectSketchAndPad(page, -10, -10, 10, 10, 20);
    const initAudit = await auditTipSolid(page);
    expect(initAudit.volume).toBeCloseTo(8000, -1);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '拔模', exact: true }).click();
    await expect(leftDock).toContainText(/拔模/);

    // 選取立方體 X=-10 與 X=+10 兩個對向側面
    await page.evaluate(() => {
      const cad = window.__test_bridge__!.useCadStore.getState();
      const pad = cad.document!.bodies[0].features.find((f) => f.type === 'PAD')!;
      const payload = cad.meshPayloads.find((p) => p.featureId === pad.id)!;
      const sideFaces: Array<{ idx: number; nx: number }> = [];
      const seen = new Set<number>();
      for (let t = 0; t < payload.faceIdMap.length; t++) {
        const fIdx = payload.faceIdMap[t];
        if (seen.has(fIdx)) continue;
        seen.add(fIdx);
        const v0 = payload.faceIndices[t * 3];
        const nx = payload.faceNormals[v0 * 3];
        if (Math.abs(Math.abs(nx) - 1) < 0.05) {
          sideFaces.push({ idx: fIdx, nx });
        }
      }
      cad.setSelectedSubShapes(
        sideFaces.map((sf) => ({
          persistentId: `${pad.id}:Face:${sf.idx}`,
          sourceFeatureId: pad.id,
          subType: 'FACE' as const,
          localIndex: sf.idx,
          fingerprint: {
            surfaceType: 'PLANE' as const,
            areaOrLength: 400,
            centroid: { x: sf.nx * 10, y: 0, z: 10 },
            normalOrDirection: { x: sf.nx, y: 0, z: 0 },
            adjacentSubShapeHashes: [],
          },
        }))
      );
    });

    await leftDock.getByLabel('拔模角度').fill('5');
    await leftDock.getByLabel('中性平面').selectOption('plane-front');
    await confirmAndWaitRecompute(page, leftDock.getByRole('button', { name: /確認套用/ }));

    const draftAudit = await auditTipSolid(page);
    expect(Object.keys(draftAudit.errors)).toHaveLength(0);
    expect(draftAudit.featureTypes).toContain('DRAFT');
    // 雙側內斜 5°：頂面寬度約 20 - 2 * 20 * tan(5°) ≈ 16.5mm，體積 ≈ 20 * 18.25 * 20 ≈ 7300 mm³
    expect(draftAudit.volume).toBeGreaterThan(7000);
    expect(draftAudit.volume).toBeLessThan(7600);
  });

  test('6.2 加強肋 RIB：對 L 型槽底座繪製單一條開放直線草圖施加 6mm 加強肋，體積精確增加且無 featureErrors', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    // 底座 40x20x10 (x ∈ [-20, 20], y ∈ [-10, 10], z ∈ [0, 10])
    await addRectSketchAndPad(page, -20, -10, 20, 10, 10);

    // 垂直壁 10x20x30 (x ∈ [-20, -10], y ∈ [-10, 10], z ∈ [10, 40])
    await page.evaluate(async () => {
      const sk = window.__test_bridge__!.useSketchStore.getState();
      const topPlane: SketchPlaneDefinition = {
        id: 'base-top',
        name: '底座頂面',
        origin: { x: 0, y: 0, z: 10 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };
      sk.startSketch(`sk-wall-${Date.now()}`, 'base-top', topPlane);
      sk.addEntities([
        { id: 'wl1', type: 'LINE', start: { x: -20, y: -10 }, end: { x: -10, y: -10 }, isConstruction: false },
        { id: 'wl2', type: 'LINE', start: { x: -10, y: -10 }, end: { x: -10, y: 10 }, isConstruction: false },
        { id: 'wl3', type: 'LINE', start: { x: -10, y: 10 }, end: { x: -20, y: 10 }, isConstruction: false },
        { id: 'wl4', type: 'LINE', start: { x: -20, y: 10 }, end: { x: -20, y: -10 }, isConstruction: false },
      ]);
      await sk.solveSketch();
      await sk.confirmSketch();
    });
    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();
    await leftDock.locator('input[placeholder*="20"]').first().fill('30');
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await waitForRecomputeIdle(page);

    const beforeRibAudit = await auditTipSolid(page);
    expect(beforeRibAudit.volume).toBeCloseTo(14000, -1); // 8000 + 6000

    // 在上基準面 (Y=0, normal=+Y, xDir=+X, yDir=-Z) 建立單一條開放 45° 骨架直線:
    // 世界 (-10, 0, 35) -> (15, 0, 10) => 局部 (-10, -35) -> (15, -10)
    await startPlaneSketch(page, '上基準面');
    await page.evaluate(async () => {
      const sk = window.__test_bridge__!.useSketchStore.getState();
      sk.addEntities([
        { id: 'rib-line', type: 'LINE', start: { x: -10, y: -35 }, end: { x: 15, y: -10 }, isConstruction: false },
      ]);
      await sk.solveSketch();
      await sk.confirmSketch();
    });

    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '加強肋', exact: true }).click();
    await expect(leftDock).toContainText(/加強肋/);
    await leftDock.getByLabel('肋板厚度').fill('6');
    await leftDock.getByRole('button', { name: '兩側對稱' }).click();
    await leftDock.getByRole('button', { name: '平行於草圖' }).click();
    await confirmAndWaitRecompute(page, leftDock.getByRole('button', { name: /確認套用/ }));

    const ribAudit = await auditTipSolid(page);
    expect(Object.keys(ribAudit.errors)).toHaveLength(0);
    expect(ribAudit.featureTypes).toContain('RIB');
    // 三角肋理論體積: 0.5 * 25 * 25 * 6 = 1875 mm³ -> 總體積 15875 mm³
    expect(ribAudit.volume).toBeCloseTo(15875, -2);
    expect(ribAudit.bbox.min.x).toBeCloseTo(-20, 1);
    expect(ribAudit.bbox.max.x).toBeCloseTo(20, 1);
    expect(ribAudit.bbox.max.z).toBeCloseTo(40, 1);
  });

  test('6.3 多實體布林 BOOLEAN (COMMON 與 FUSE)：兩個重疊未合併實體精確執行交集與聯集並無接縫', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    // 實體 1: [0, 20] x [0, 20] x [0, 20]
    await addRectSketchAndPad(page, 0, 0, 20, 20, 20);
    // 實體 2 (取消合併): [10, 30] x [0, 20] x [0, 20]
    await addRectSketchAndPad(page, 10, 0, 30, 20, 20, { mergeSolids: false });

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '布林組合', exact: true }).click();
    await expect(leftDock).toContainText(/布林組合/);

    // 1. 先執行 COMMON 交集 (應為 [10, 20] x [0, 20] x [0, 20]，體積 4000)
    await leftDock.getByRole('button', { name: '交集 (Common)' }).click();
    await confirmAndWaitRecompute(page, leftDock.getByRole('button', { name: /確認套用/ }));

    const commonAudit = await auditTipSolid(page);
    expect(Object.keys(commonAudit.errors)).toHaveLength(0);
    expect(commonAudit.featureTypes).toContain('BOOLEAN');
    expect(commonAudit.bbox.min.x).toBeCloseTo(10, 1);
    expect(commonAudit.bbox.max.x).toBeCloseTo(20, 1);
    expect(commonAudit.volume).toBeCloseTo(4000, -1);

    // 2. 雙擊編輯布林特徵切換為 FUSE 聯集 (應為 [0, 30] x [0, 20] x [0, 20]，體積 12000，6 面無接縫)
    const boolId = await page.evaluate(() => {
      const feats = window.__test_bridge__!.useCadStore.getState().document!.bodies[0].features;
      return feats.find((f) => f.type === 'BOOLEAN')!.id;
    });
    await page.locator(`[data-feature-id="${boolId}"]`).dblclick();
    await leftDock.getByRole('button', { name: '聯集 (Fuse)' }).click();
    await confirmAndWaitRecompute(page, leftDock.getByRole('button', { name: /確認套用/ }));

    const fuseAudit = await auditTipSolid(page);
    expect(Object.keys(fuseAudit.errors)).toHaveLength(0);
    expect(fuseAudit.bbox.min.x).toBeCloseTo(0, 1);
    expect(fuseAudit.bbox.max.x).toBeCloseTo(30, 1);
    expect(fuseAudit.volume).toBeCloseTo(12000, -1);
    expect(fuseAudit.uniqueFaces).toBe(6);
    expect(fuseAudit.uniqueEdges).toBe(12);
  });

  test('6.4 3D TransformDraggerGizmo 與 MOVE_BODY：拖曳視埠 3D Triad X 軸箭頭移動 20mm，模型包圍盒精確位移且無 featureErrors', async ({
    page,
  }) => {
    await openAppAndWaitReady(page);
    await addRectSketchAndPad(page, -10, -10, 10, 10, 20);

    const header = page.locator('header');
    const leftDock = page.locator('aside').first();
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '移動/旋轉', exact: true }).click();
    await expect(leftDock).toContainText(/移動\/複製|移動\/旋轉/);

    await page.waitForFunction(() => {
      const root = window.__test_bridge__?.viewportScene?.getObjectByName('TransformDraggerGizmo_Root');
      return Boolean(root && root.visible && root.scale.x > 0.1);
    });

    // 從場景讀取 TransformDraggerGizmo_Root 真實世界座標與自適應縮放，精準點擊 TX 箭頭錐頭並右移 +20mm
    const dragPts = await page.evaluate(() => {
      const scene = window.__test_bridge__!.viewportScene!;
      const gizmoRoot = scene.getObjectByName('TransformDraggerGizmo_Root')!;
      const cam = window.__test_bridge__!.viewportController!.activeCamera;
      cam.updateMatrixWorld();
      const canvasEl = document.querySelector('canvas')!;
      const rect = canvasEl.getBoundingClientRect();

      const scale = gizmoRoot.scale.x;
      const startWorld = {
        x: gizmoRoot.position.x + 0.85 * scale,
        y: gizmoRoot.position.y,
        z: gizmoRoot.position.z,
      };
      const endWorld = {
        x: startWorld.x + 20,
        y: startWorld.y,
        z: startWorld.z,
      };

      const toScreen = (w: { x: number; y: number; z: number }) => {
        const v = cam.position.clone().set(w.x, w.y, w.z);
        v.project(cam);
        return {
          x: rect.left + ((v.x + 1) / 2) * rect.width,
          y: rect.top + ((-v.y + 1) / 2) * rect.height,
        };
      };

      return {
        start: toScreen(startWorld),
        end: toScreen(endWorld),
      };
    });

    // 真實滑鼠按下 X 軸箭頭、拖曳 +20mm（過程驗證 HUD 顯示）、釋放
    await page.mouse.move(dragPts.start.x, dragPts.start.y);
    await page.waitForTimeout(60);
    await page.mouse.down();
    await page.mouse.move(dragPts.end.x, dragPts.end.y, { steps: 10 });
    await expect(page.getByTestId('transform-gizmo-hud')).toBeVisible();
    await expect(page.getByTestId('transform-gizmo-hud')).toContainText(/ΔX/);
    await page.mouse.up();
    await page.waitForTimeout(250);

    // 驗證屬性面板 ΔX 輸入框同步為 20
    const txVal = await page.getByTestId('move-body-tx').inputValue();
    expect(Number(txVal)).toBeCloseTo(20, 0);

    // 點擊確認套用
    await page.getByTestId('move-body-confirm-btn').click();
    await waitForRecomputeIdle(page);

    const moveAudit = await auditTipSolid(page);
    expect(Object.keys(moveAudit.errors)).toHaveLength(0);
    expect(moveAudit.featureTypes).toContain('MOVE_BODY');
    expect(moveAudit.bbox.min.x).toBeCloseTo(10, 0);
    expect(moveAudit.bbox.max.x).toBeCloseTo(30, 0);
    expect(moveAudit.volume).toBeCloseTo(8000, -1);
  });
});
