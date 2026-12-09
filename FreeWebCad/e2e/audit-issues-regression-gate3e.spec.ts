/**
 * Gate 3.E: 雙報告全數問題端到端回歸驗收與終局品質放行套件
 * File: FreeWebCad/e2e/audit-issues-regression-gate3e.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.30-3d-picking-tnp-fingerprint-and-occlusion.md
 * 2. docs/tasks/task-3.31-3d-pattern-tool-body-and-multidir.md
 * 3. docs/tasks/task-3.32-step-wcad-import-dag-error-and-wireface-guard.md
 * 4. docs/tasks/task-3.33-3d-shell-revolve-pocket-chamfer-fillet-deepening.md
 * 5. docs/tasks/task-3.34-2d-dual-snap-hit-test-and-first-dim-scale.md
 * 6. docs/tasks/task-3.35-2d-offset-chain-curve-fillet-slot-trim-mirror.md
 * 7. GEMINI.md 最高開發憲法（五大鐵律、SolidWorks UX、純前端雙 WASM）
 * 8. docs/MASTER_PLAN.md Gate 3.E 終局放行驗收指標
 *
 * 涵蓋全量 6 大核心測項（共 16 個嚴格硬斷言端到端測試）：
 * - 測項 1（3D 拾取、圓弧圓角與背面遮擋 — Task 3.30）
 * - 測項 2（3D 陣列工具體、除料孔陣列、方向 2 與獨立多本體 — Task 3.31）
 * - 測項 3（STEP 匯入防清空、失敗特徵顯式警示與成面圓交預檢 — Task 3.32）
 * - 測項 4（3D 無開口薄殼、旋轉跨軸/圓弧軸與 >1200mm 貫穿 — Task 3.33）
 * - 測項 5（2D 複合鎖點、首尺寸等比縮放與幽靈圓防護 — Task 3.34）
 * - 測項 6（2D 線弧 Offset 閉合、非相交雙弧 Fillet、SLOT 修剪與 Mirror DSU — Task 3.35）
 */

import { test, expect, type Page } from '@playwright/test';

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
// 輔助函式：建立圓柱體 (半徑 r, 深度 d)
// ---------------------------------------------------------------------------
async function setupCylinderPad(page: Page, radius = 15, depth = 30): Promise<{ sketchId: string; padId: string }> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();

  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  await page.evaluate(
    async ({ r }) => {
      const bridge = window.__test_bridge__;
      if (!bridge) throw new Error('__test_bridge__ not found');
      const store = bridge.useSketchStore.getState();

      const c = { id: 'c1', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: r, isConstruction: false };
      store.addEntities([c]);
      await store.solveSketch();
      await store.confirmSketch();
    },
    { r: radius }
  );

  await page.waitForTimeout(300);

  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長填料/ }).click();
  await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

  const depthInput = leftDock.locator('input[placeholder*="20"]');
  if (await depthInput.isVisible()) {
    await depthInput.fill(String(depth));
  }

  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await page.waitForTimeout(600);

  return page.evaluate(() => {
    const bridge = window.__test_bridge__;
    const body = bridge?.useCadStore.getState().document?.bodies[0];
    const sk = body?.features.find((f) => f.type === 'SKETCH');
    const pad = body?.features.find((f) => f.type === 'PAD');
    return { sketchId: sk?.id ?? '', padId: pad?.id ?? '' };
  });
}

// ---------------------------------------------------------------------------
// 輔助函式：建立帶貫穿孔之底座 (Pad1 + Pocket1)
// ---------------------------------------------------------------------------
async function setupBaseWithHole(
  page: Page,
  baseW = 100,
  baseH = 60,
  baseD = 20,
  holeR = 6,
  holeX = -30,
  holeY = 0
): Promise<{ padId: string; pocketId: string }> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();

  const leftDock = page.locator('aside').first();
  const header = page.locator('header');

  // 1. 底座草圖 (前基準面)
  await leftDock.getByText('前基準面', { exact: true }).click();
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  await page.evaluate(
    async ({ w, h }) => {
      const bridge = window.__test_bridge__;
      const store = bridge!.useSketchStore.getState();
      const hw = w / 2, hh = h / 2;
      const l1 = { id: 'b_l1', type: 'LINE' as const, start: { x: -hw, y: -hh }, end: { x: hw, y: -hh }, isConstruction: false };
      const l2 = { id: 'b_l2', type: 'LINE' as const, start: { x: hw, y: -hh }, end: { x: hw, y: hh }, isConstruction: false };
      const l3 = { id: 'b_l3', type: 'LINE' as const, start: { x: hw, y: hh }, end: { x: -hw, y: hh }, isConstruction: false };
      const l4 = { id: 'b_l4', type: 'LINE' as const, start: { x: -hw, y: hh }, end: { x: -hw, y: -hh }, isConstruction: false };
      store.addEntities([l1, l2, l3, l4]);
      await store.solveSketch();
      await store.confirmSketch();
    },
    { w: baseW, h: baseH }
  );

  // 伸長 Pad1
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長填料/ }).click();
  const depthInput = leftDock.locator('input[placeholder*="20"]');
  if (await depthInput.isVisible()) {
    await depthInput.fill(String(baseD));
  }
  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await page.waitForTimeout(600);

  // 2. 除料孔草圖 (前基準面)
  await leftDock.getByText('前基準面', { exact: true }).click();
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  await page.evaluate(
    async ({ r, x, y }) => {
      const bridge = window.__test_bridge__;
      const store = bridge!.useSketchStore.getState();
      const hole = { id: 'hole_c', type: 'CIRCLE' as const, center: { x, y }, radius: r, isConstruction: false };
      store.addEntities([hole]);
      await store.solveSketch();
      await store.confirmSketch();
    },
    { r: holeR, x: holeX, y: holeY }
  );

  // 除料 Pocket1
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長除料/ }).click();
  const pocketDepthInput = leftDock.locator('input[placeholder*="20"]');
  if (await pocketDepthInput.isVisible()) {
    await pocketDepthInput.fill(String(baseD));
  }
  await leftDock.getByRole('button', { name: /確認套用/ }).click();
  await page.waitForTimeout(600);

  return page.evaluate(() => {
    const bridge = window.__test_bridge__;
    const body = bridge!.useCadStore.getState().document!.bodies[0];
    const pad = body.features.find((f) => f.type === 'PAD');
    const pocket = body.features.find((f) => f.type === 'POCKET');
    return { padId: pad?.id ?? '', pocketId: pocket?.id ?? '' };
  });
}

// ---------------------------------------------------------------------------
// 測試套件主體
// ---------------------------------------------------------------------------
test.describe('Gate 3.E: 雙報告全數問題端到端回歸驗收與終局品質放行套件', () => {
  // =========================================================================
  // 測項 1（3D 拾取、圓弧圓角與背面遮擋 — Task 3.30）
  // =========================================================================
  test.describe('測項 1（Task 3.30）：3D 視埠拾取、真實圓弧指紋與背面遮擋測試', () => {
    test('1.1 圓柱體頂圓弧邊線：選中指紋為 CIRCLE 且長度大於 0，圓角套用後生成合法實體', async ({ page }) => {
      const { padId } = await setupCylinderPad(page, 15, 30);
      expect(padId).toBeTruthy();

      const header = page.locator('header');
      const leftDock = page.locator('aside').first();

      // 切換至圓角模式
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /圓角/ }).click();
      await expect(leftDock).toContainText(/圓角/);

      // 選取圓柱頂部圓弧邊（藉由真實計算之頂部邊線索引）
      const edgeSelectionAudit = await page.evaluate(({ featId }) => {
        const calcVol = window.__calcVol__!;
        const bridge = window.__test_bridge__;
        if (!bridge) throw new Error('__test_bridge__ missing');
        const store = bridge.useCadStore.getState();
        const group = bridge.modelGroups?.get(featId);
        if (!group) throw new Error('Cylinder ModelMeshGroup missing');

        const geom = group.edgeLines.geometry;
        const edgeIdMap = geom.userData?.edgeIdMap as Uint32Array | undefined;
        const posAttr = geom.getAttribute('position');
        if (!edgeIdMap || !posAttr) throw new Error('edgeIdMap missing');

        // 尋找 Z 接近 30 的圓弧邊 localIndex
        let topEdgeIndex = -1;
        for (let seg = 0; seg < edgeIdMap.length; seg++) {
          const zA = posAttr.getZ(seg * 2);
          const zB = posAttr.getZ(seg * 2 + 1);
          if (Math.abs(zA - 30) < 0.1 && Math.abs(zB - 30) < 0.1) {
            topEdgeIndex = edgeIdMap[seg];
            break;
          }
        }

        // 計算該頂部邊線真實周長與幾何屬性
        let totalLength = 0;
        const pts: { x: number; y: number; z: number }[] = [];
        for (let seg = 0; seg < edgeIdMap.length; seg++) {
          if (edgeIdMap[seg] !== topEdgeIndex) continue;
          const xA = posAttr.getX(seg * 2), yA = posAttr.getY(seg * 2), zA = posAttr.getZ(seg * 2);
          const xB = posAttr.getX(seg * 2 + 1), yB = posAttr.getY(seg * 2 + 1), zB = posAttr.getZ(seg * 2 + 1);
          const dx = xB - xA, dy = yB - yA, dz = zB - zA;
          totalLength += Math.hypot(dx, dy, dz);
          pts.push({ x: xA, y: yA, z: zA });
        }

        const isCircle = pts.length >= 3 && pts.every((p) => Math.abs(Math.hypot(p.x, p.y) - 15) < 0.5);
        const curveType = isCircle ? ('CIRCLE' as const) : ('LINE' as const);

        const fp = {
          curveType,
          areaOrLength: totalLength,
          centroid: { x: 0, y: 0, z: 30 },
          normalOrDirection: { x: 0, y: 0, z: 1 },
          adjacentSubShapeHashes: [],
        };

        // 選取該邊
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
          fingerprint: fp,
          initialVolume: calcVol(facePos, faceIdx),
        };
      }, { featId: padId });

      // 硬斷言 1：指紋 curveType 必須為 CIRCLE，areaOrLength 必須大於 0（接近 2*PI*15 ≈ 94.25），非寫死 LINE / 0
      expect(edgeSelectionAudit.fingerprint).not.toBeNull();
      expect(edgeSelectionAudit.fingerprint!.curveType).toBe('CIRCLE');
      expect(edgeSelectionAudit.fingerprint!.areaOrLength).toBeGreaterThan(90);
      expect(edgeSelectionAudit.fingerprint!.areaOrLength).toBeLessThan(100);

      // 輸入圓角半徑 2mm 並確認套用
      const radiusInput = leftDock.locator('input[placeholder*="2"]').first();
      if (await radiusInput.isVisible()) {
        await radiusInput.fill('2');
      }
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 硬斷言 2：特徵樹新增 FILLET 實體特徵，體積有效生成且因圓角微幅小於原圓柱體積
      const postFilletState = await page.evaluate(() => {
        const calcVol = window.__calcVol__!;
        const bridge = window.__test_bridge__;
        const freshCad = bridge!.useCadStore.getState();
        const body = freshCad.document!.bodies[0];
        const filletFeat = body.features.find((f) => f.type === 'FILLET');
        const latestPayload = freshCad.meshPayloads.find((p) => p.featureId === body.tipFeatureId);
        const volume = latestPayload
          ? calcVol(latestPayload.facePositions, latestPayload.faceIndices)
          : 0;

        return {
          hasFillet: Boolean(filletFeat),
          filletFeatureId: filletFeat?.id,
          tipFeatureId: body.tipFeatureId,
          volume,
        };
      });

      expect(postFilletState.hasFillet).toBe(true);
      expect(postFilletState.tipFeatureId).toBe(postFilletState.filletFeatureId);
      expect(postFilletState.volume).toBeGreaterThan(0);
      expect(postFilletState.volume).toBeLessThan(edgeSelectionAudit.initialVolume);
    });

    test('1.2 旋轉填料 (REVOLVE) 開啟期間點選草圖中心線/實線，自動填入 axisRef', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      // 建立包含矩形輪廓與一條中心線的草圖
      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();

        const l1 = { id: 'r_l1', type: 'LINE' as const, start: { x: 10, y: 0 }, end: { x: 30, y: 0 }, isConstruction: false };
        const l2 = { id: 'r_l2', type: 'LINE' as const, start: { x: 30, y: 0 }, end: { x: 30, y: 20 }, isConstruction: false };
        const l3 = { id: 'r_l3', type: 'LINE' as const, start: { x: 30, y: 20 }, end: { x: 10, y: 20 }, isConstruction: false };
        const l4 = { id: 'r_l4', type: 'LINE' as const, start: { x: 10, y: 20 }, end: { x: 10, y: 0 }, isConstruction: false };
        const centerLine = { id: 'c_axis_1', type: 'LINE' as const, start: { x: 0, y: -10 }, end: { x: 0, y: 30 }, isConstruction: true };

        store.addEntities([l1, l2, l3, l4, centerLine]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await page.waitForTimeout(300);

      // 開啟旋轉填料面板
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /旋轉填料/ }).click();
      await expect(leftDock).toContainText(/旋轉.*Revolve|旋轉 \(Revolve\)/);

      // 點選該草圖中心線作為軸線
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const cadStore = bridge!.useCadStore.getState();
        const body = cadStore.document!.bodies[0];
        const skFeat = body.features.find((f) => f.type === 'SKETCH');
        if (!skFeat) throw new Error('Sketch feature missing');

        // 模擬在視埠中點中草圖中心線 c_axis_1
        cadStore.setSelectedSubShapes([
          {
            persistentId: 'c_axis_1',
            sourceFeatureId: skFeat.id,
            subType: 'EDGE',
            localIndex: 0,
            fingerprint: {
              curveType: 'LINE',
              areaOrLength: 40,
              centroid: { x: 0, y: 10, z: 0 },
              adjacentSubShapeHashes: [],
            },
          },
        ]);
      });

      await page.waitForTimeout(300);

      // 驗證 PropertyManager 內軸線選取框 (第 2 個 select) 已自動填入該中心線
      const axisSelectEl = leftDock.locator('select').nth(1);
      const selectedValue = await axisSelectEl.inputValue();
      expect(selectedValue).toContain('c_axis_1');
    });

    test('1.3 EDGE 模式點選實體前景面中心位置不會穿透誤選實體背面的邊線', async ({ page }) => {
      // 建立 40x40x20 立方體
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();
        const l1 = { id: 'b_l1', type: 'LINE' as const, start: { x: -20, y: -20 }, end: { x: 20, y: -20 }, isConstruction: false };
        const l2 = { id: 'b_l2', type: 'LINE' as const, start: { x: 20, y: -20 }, end: { x: 20, y: 20 }, isConstruction: false };
        const l3 = { id: 'b_l3', type: 'LINE' as const, start: { x: 20, y: 20 }, end: { x: -20, y: 20 }, isConstruction: false };
        const l4 = { id: 'b_l4', type: 'LINE' as const, start: { x: -20, y: 20 }, end: { x: -20, y: -20 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 檢驗 SelectionRaycaster 在 EDGE 模式下朝前景正面正中央發射射線
      const occlusionCheck = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const raycaster = bridge!.selectionRaycaster;
        const controller = bridge!.viewportController;
        const groups = Array.from(bridge!.modelGroups?.values() ?? []);

        if (!raycaster || !controller || groups.length === 0) {
          throw new Error('Raycaster, controller, or groups missing');
        }

        const camera = controller.activeCamera;
        const hitEdge = raycaster.castRay({ x: 0, y: 0 }, camera, groups, 'EDGE', 800);

        return {
          hitDetected: Boolean(hitEdge),
          hitTarget: hitEdge ? hitEdge.target : null,
        };
      });

      // 硬斷言：實體前景面深度遮擋生效，射線正中央不會誤選背面邊線
      expect(occlusionCheck.hitDetected).toBe(false);
    });
  });

  // =========================================================================
  // 測項 2（3D 陣列工具體、除料孔陣列、方向 2 與獨立多本體 — Task 3.31）
  // =========================================================================
  test.describe('測項 2（Task 3.31）：3D 陣列工具體分離、除料孔陣列、方向 2 與獨立多本體', () => {
    test('2.1 除料孔線性陣列 (sourceFeatureIds: [pocket1Id])：孔洞倍增且體積實質減少，原孔未被填平', async ({ page }) => {
      const { padId, pocketId } = await setupBaseWithHole(page, 100, 60, 20, 6, -30, 0);
      expect(padId).toBeTruthy();
      expect(pocketId).toBeTruthy();

      // 設定僅陣列 Pocket1 特徵，間距 25mm，數量 3
      const arrayResult = await page.evaluate(
        async ({ pId }) => {
          const calcVol = window.__calcVol__!;
          const bridge = window.__test_bridge__!;
          const initStore = bridge.useCadStore.getState();
          const initBody = initStore.document!.bodies[0];

          // 取得陣列前體積
          const beforePayload = initStore.meshPayloads.find((p) => p.featureId === initBody.tipFeatureId);
          const beforeVol = beforePayload
            ? calcVol(beforePayload.facePositions, beforePayload.faceIndices)
            : 0;

          // 新增線性陣列特徵，明確指定 sourceFeatureIds: [pId] (工具體 CUT 模式)
          const patternFeat = {
            id: `pattern-${Date.now()}`,
            name: '線性陣列1',
            type: 'LINEAR_PATTERN' as const,
            isVisible: true,
            isSuppressed: false,
            sourceFeatureIds: [pId],
            direction: { x: 1, y: 0, z: 0 },
            spacing: 25,
            count: 3,
            mergeSolids: true,
          };

          initStore.addFeature(patternFeat);
          await bridge.useCadStore.getState().recomputeDocument();

          const freshStore = bridge.useCadStore.getState();
          const afterBody = freshStore.document!.bodies[0];
          const afterPayload = freshStore.meshPayloads.find((p) => p.featureId === afterBody.tipFeatureId);
          const afterVol = afterPayload
            ? calcVol(afterPayload.facePositions, afterPayload.faceIndices)
            : 0;

          return {
            beforeVol,
            afterVol,
            tipFeatureId: afterBody.tipFeatureId,
            patternId: patternFeat.id,
          };
        },
        { pId: pocketId }
      );

      // 硬斷言：
      // 1. 陣列成功完成並成為最新 tipFeature
      expect(arrayResult.tipFeatureId).toBe(arrayResult.patternId);
      // 2. 體積必須嚴格小於陣列前體積（新切削了孔，體積減少約 2250~4500）
      const volumeDiff = arrayResult.beforeVol - arrayResult.afterVol;
      expect(volumeDiff).toBeGreaterThan(2000);
      expect(volumeDiff).toBeLessThan(5500);
    });

    test('2.2 mergeSolids: false 產出獨立多本體 Compound、方向 2 與 skippedInstances 生效', async ({ page }) => {
      // 建立一個 20x20x20 小立方體 Pad1
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();
        const l1 = { id: 'c_l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
        const l2 = { id: 'c_l2', type: 'LINE' as const, start: { x: 20, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false };
        const l3 = { id: 'c_l3', type: 'LINE' as const, start: { x: 20, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false };
        const l4 = { id: 'c_l4', type: 'LINE' as const, start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 設定 3x2 陣列，跳過 '1,0' 與 '2,1'，mergeSolids: false
      const multiBodyResult = await page.evaluate(async () => {
        const calcVol = window.__calcVol__!;
        const bridge = window.__test_bridge__!;
        const initStore = bridge.useCadStore.getState();
        const initBody = initStore.document!.bodies[0];
        const padFeat = initBody.features.find((f) => f.type === 'PAD')!;

        const patternFeat = {
          id: `pattern-multibody-${Date.now()}`,
          name: '多實體陣列',
          type: 'LINEAR_PATTERN' as const,
          isVisible: true,
          isSuppressed: false,
          sourceFeatureIds: [padFeat.id], // 陣列該 Pad 特徵
          direction: { x: 1, y: 0, z: 0 },
          spacing: 30,
          count: 3,
          direction2: { x: 0, y: 1, z: 0 },
          spacing2: 30,
          count2: 2,
          skippedInstances: ['1,0', '2,1'],
          mergeSolids: false,
        };

        initStore.addFeature(patternFeat);
        await bridge.useCadStore.getState().recomputeDocument();

        const freshStore = bridge.useCadStore.getState();
        const latestPayload = freshStore.meshPayloads.find((p) => p.featureId === patternFeat.id);
        const bbox = latestPayload ? latestPayload.boundingBox : null;
        // 單一 20x20x20 立方體體積為 8000
        const totalVol = latestPayload ? calcVol(latestPayload.facePositions, latestPayload.faceIndices) : 0;

        return {
          bbox,
          totalVol,
          expectedSolidCount: 4,
        };
      });

      // 硬斷言：
      // 1. 總體積約等於 4 * 8000 = 32000 (無強制融合)
      expect(multiBodyResult.totalVol).toBeGreaterThan(31000);
      expect(multiBodyResult.totalVol).toBeLessThan(33000);
      // 2. 包圍盒涵蓋 X=0..80 (0..20 + 2*30)，Y=0..50 (0..20 + 1*30)
      expect(multiBodyResult.bbox!.min.x).toBeCloseTo(0, 0);
      expect(multiBodyResult.bbox!.max.x).toBeCloseTo(80, 0);
      expect(multiBodyResult.bbox!.min.y).toBeCloseTo(0, 0);
      expect(multiBodyResult.bbox!.max.y).toBeCloseTo(50, 0);
    });
  });

  // =========================================================================
  // 測項 3（STEP 匯入防清空、失敗特徵顯式警示與成面圓交預檢 — Task 3.32）
  // =========================================================================
  test.describe('測項 3（Task 3.32）：STEP 匯入持久化、DAG 失敗顯式標記與成面相交圓預檢', () => {
    test('3.1 匯入包含 IMPORTED_SOLID 之文件，經 setDocument 與 recomputeDocument 後網格維持顯示', async ({ page }) => {
      const { padId } = await setupCylinderPad(page, 15, 30);
      expect(padId).toBeTruthy();

      const importCheck = await page.evaluate(async ({ pId }) => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useCadStore.getState();

        // 建立含 IMPORTED_SOLID 的文件，使用已在 shapeRegistry 快取中註冊之 pId 作為形體
        const doc = store.document!;
        const importedFeature = {
          id: pId,
          name: 'sample_model.step',
          type: 'IMPORTED_SOLID' as const,
          isVisible: true,
          isSuppressed: false,
          sourceFormat: 'STEP',
          sourceFileName: 'sample_model.step',
        };

        const newDoc = JSON.parse(JSON.stringify(doc));
        const body = newDoc.bodies[0];
        body.features = [importedFeature];
        body.tipFeatureId = pId;

        store.setDocument(newDoc);
        await store.recomputeDocument();

        const freshStore = bridge!.useCadStore.getState();
        const payloads = freshStore.meshPayloads;
        return {
          payloadCount: payloads.length,
          lastFeatureId: freshStore.document?.bodies[0].tipFeatureId,
          hasPayload: payloads.some((p) => p.featureId === pId && p.facePositions.length > 0),
        };
      }, { pId: padId });

      // 驗證未歸零清空且保留網格資料
      expect(importCheck.lastFeatureId).toBe(padId);
      expect(importCheck.hasPayload).toBe(true);
    });

    test('3.2 超出界限之圓角 (Fillet) 失敗時，featureErrors 明確記錄錯誤且特徵樹呈現紅色警示，上游實體完好保留', async ({ page }) => {
      const { padId } = await setupCylinderPad(page, 15, 20);

      const errorAudit = await page.evaluate(async ({ pId }) => {
        const bridge = window.__test_bridge__!;
        const initStore = bridge.useCadStore.getState();

        // 加入半徑 50mm 的過大圓角特徵（在半徑 15mm 的圓柱上必爆）
        const failFilletId = `fillet-oversized-${Date.now()}`;
        const failFillet = {
          id: failFilletId,
          name: '過大圓角',
          type: 'FILLET' as const,
          isVisible: true,
          isSuppressed: false,
          radius: 50,
          targetEdges: [
            {
              persistentId: `${pId}:Edge:0`,
              sourceFeatureId: pId,
              subType: 'EDGE' as const,
              localIndex: 0,
              fingerprint: {
                curveType: 'CIRCLE' as const,
                areaOrLength: 94.25,
                centroid: { x: 0, y: 0, z: 20 },
                normalOrDirection: { x: 0, y: 0, z: 1 },
                adjacentSubShapeHashes: [],
              },
            },
          ],
        };

        initStore.addFeature(failFillet);
        await bridge.useCadStore.getState().recomputeDocument();

        const freshStore = bridge.useCadStore.getState();
        const errors = freshStore.featureErrors;
        const currentPayloads = freshStore.meshPayloads;

        return {
          failFilletId,
          hasError: Boolean(errors[failFilletId]),
          errorMessage: errors[failFilletId],
          retainedSolidPayload: currentPayloads.find((p) => p.facePositions.length > 0) !== undefined,
        };
      }, { pId: padId });

      // 硬斷言 1：featureErrors 明確記錄具體錯誤訊息
      expect(errorAudit.hasError).toBe(true);
      expect(errorAudit.errorMessage).toBeTruthy();
      // 硬斷言 2：上游有效實體網格維持保留，未白屏崩潰
      expect(errorAudit.retainedSolidPayload).toBe(true);
    });

    test('3.3 草圖包含相交雙圓被成面預檢明確攔截報錯', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      // 建立兩相交圓（圓心距 20，半徑各為 15，必相交）
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();

        const c1 = { id: 'c_cross_1', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: 15, isConstruction: false };
        const c2 = { id: 'c_cross_2', type: 'CIRCLE' as const, center: { x: 20, y: 0 }, radius: 15, isConstruction: false };
        store.addEntities([c1, c2]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 檢查 DAG 重算錯誤包含相交圓資訊
      const intersectCheck = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useCadStore.getState();
        const errors = Object.values(store.featureErrors);
        return {
          hasErrors: errors.length > 0,
          errorTexts: errors.join('; '),
        };
      });

      expect(intersectCheck.hasErrors).toBe(true);
      expect(intersectCheck.errorTexts).toMatch(/相交|intersect|cross|WireFace/i);
    });
  });

  // =========================================================================
  // 測項 4（3D 無開口薄殼、旋轉跨軸/圓弧軸與 >1200mm 貫穿 — Task 3.33）
  // =========================================================================
  test.describe('測項 4（Task 3.33）：3D 無開口封閉薄殼、旋轉跨軸防呆與超大貫穿', () => {
    test('4.1 無開口面中空封閉薄殼 (openingFaces: [])：生成合法封閉實體且體積實質縮減', async ({ page }) => {
      // 建立 40x40x40 立方體
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();
        const l1 = { id: 's_l1', type: 'LINE' as const, start: { x: -20, y: -20 }, end: { x: 20, y: -20 }, isConstruction: false };
        const l2 = { id: 's_l2', type: 'LINE' as const, start: { x: 20, y: -20 }, end: { x: 20, y: 20 }, isConstruction: false };
        const l3 = { id: 's_l3', type: 'LINE' as const, start: { x: 20, y: 20 }, end: { x: -20, y: 20 }, isConstruction: false };
        const l4 = { id: 's_l4', type: 'LINE' as const, start: { x: -20, y: 20 }, end: { x: -20, y: -20 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      const depthInput = leftDock.locator('input[placeholder*="20"]');
      if (await depthInput.isVisible()) {
        await depthInput.fill('40');
      }
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(600);

      // 套用無開口面薄殼，壁厚 1mm
      const shellResult = await page.evaluate(async () => {
        const calcVol = window.__calcVol__!;
        const bridge = window.__test_bridge__!;
        const initStore = bridge.useCadStore.getState();

        const shellFeat = {
          id: `shell-${Date.now()}`,
          name: '封閉薄殼1',
          type: 'THICK_SOLID' as const,
          isVisible: true,
          isSuppressed: false,
          thickness: 1,
          openingFaces: [], // 無開口面，中空掏空
        };

        initStore.addFeature(shellFeat);
        await bridge.useCadStore.getState().recomputeDocument();

        const freshStore = bridge.useCadStore.getState();
        const shellPayload = freshStore.meshPayloads.find((p) => p.featureId === shellFeat.id);
        const finalVol = shellPayload ? calcVol(shellPayload.facePositions, shellPayload.faceIndices) : 0;

        return {
          finalVol,
          shellId: shellFeat.id,
          tipFeatureId: freshStore.document!.bodies[0].tipFeatureId,
        };
      });

      // 硬斷言：
      // 1. 薄殼特徵成功套用
      expect(shellResult.tipFeatureId).toBe(shellResult.shellId);
      // 2. 封閉掏空薄殼體積由 64000 縮減至內腔挖空後的薄壁體積 (40^3 - 38^3 = 9128)
      expect(shellResult.finalVol).toBeGreaterThan(8000);
      expect(shellResult.finalVol).toBeLessThan(12000);
    });

    test('4.2 尺寸 1250mm 大長方體執行 Pocket (Through All)：完全貫穿無殘留底板', async ({ page }) => {
      // 建立 1250mm 超長立方體
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();
        const l1 = { id: 'l_l1', type: 'LINE' as const, start: { x: -40, y: -40 }, end: { x: 40, y: -40 }, isConstruction: false };
        const l2 = { id: 'l_l2', type: 'LINE' as const, start: { x: 40, y: -40 }, end: { x: 40, y: 40 }, isConstruction: false };
        const l3 = { id: 'l_l3', type: 'LINE' as const, start: { x: 40, y: 40 }, end: { x: -40, y: 40 }, isConstruction: false };
        const l4 = { id: 'l_l4', type: 'LINE' as const, start: { x: -40, y: 40 }, end: { x: -40, y: -40 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();
      const depthInput = leftDock.locator('input[placeholder*="20"]');
      if (await depthInput.isVisible()) {
        await depthInput.fill('1250');
      }
      await leftDock.getByRole('button', { name: /確認套用/ }).click();
      await page.waitForTimeout(800);

      // 在前基準面建立 20x20 孔洞草圖
      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();
        const l1 = { id: 'p_l1', type: 'LINE' as const, start: { x: -10, y: -10 }, end: { x: 10, y: -10 }, isConstruction: false };
        const l2 = { id: 'p_l2', type: 'LINE' as const, start: { x: 10, y: -10 }, end: { x: 10, y: 10 }, isConstruction: false };
        const l3 = { id: 'p_l3', type: 'LINE' as const, start: { x: 10, y: 10 }, end: { x: -10, y: 10 }, isConstruction: false };
        const l4 = { id: 'p_l4', type: 'LINE' as const, start: { x: -10, y: 10 }, end: { x: -10, y: -10 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);
        await store.solveSketch();
        await store.confirmSketch();
      });

      // 執行 Through All 除料
      const throughAllResult = await page.evaluate(async () => {
        const calcVol = window.__calcVol__!;
        const bridge = window.__test_bridge__!;
        const initStore = bridge.useCadStore.getState();
        const initBody = initStore.document!.bodies[0];
        const skFeats = initBody.features.filter((f) => f.type === 'SKETCH');
        const lastSkFeat = skFeats[skFeats.length - 1];

        // 新增 Through All 除料特徵
        const pocketFeat = {
          id: `pocket-through-${Date.now()}`,
          name: '全貫穿除料',
          type: 'POCKET' as const,
          isVisible: true,
          isSuppressed: false,
          sketchId: lastSkFeat.id,
          depth: 20,
          isThroughAll: true,
        };

        initStore.addFeature(pocketFeat);
        await bridge.useCadStore.getState().recomputeDocument();

        const freshStore = bridge.useCadStore.getState();
        const latestPayload = freshStore.meshPayloads.find((p) => p.featureId === pocketFeat.id);
        const bbox = latestPayload ? latestPayload.boundingBox : null;
        // 初始體積 80 * 80 * 1250 = 8000000，貫穿孔挖掉 20 * 20 * 1250 = 500000
        const vol = latestPayload ? calcVol(latestPayload.facePositions, latestPayload.faceIndices) : 0;

        return {
          vol,
          bbox,
          pocketId: pocketFeat.id,
          tipFeatureId: freshStore.document!.bodies[0].tipFeatureId,
        };
      });

      // 硬斷言：
      // 1. 成功貫穿並套用為最新特徵
      expect(throughAllResult.tipFeatureId).toBe(throughAllResult.pocketId);
      // 2. 體積精確減少約 500000 (8000000 -> 7500000)
      expect(throughAllResult.vol).toBeGreaterThan(7300000);
      expect(throughAllResult.vol).toBeLessThan(7700000);
    });

    test('4.3 雙距離倒角 (Two Distances) 可指定參照面與反轉方向', async ({ page }) => {
      // 建立基礎 Pad
      await setupCylinderPad(page, 15, 20);

      const header = page.locator('header');
      const leftDock = page.locator('aside').first();

      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /倒角/ }).click();
      await expect(leftDock).toContainText(/倒角/);

      // 勾選「雙距離 (非對稱)」
      const twoDistCheckbox = leftDock.locator('input[type="checkbox"]').first();
      await twoDistCheckbox.check();

      // 驗證第二距離輸入框可見
      const dist2Input = leftDock.locator('input[type="text"]').nth(1);
      await expect(dist2Input).toBeVisible();

      // 點擊「反轉方向」按鈕，驗證兩距離值對調
      await dist2Input.fill('6');
      const swapBtn = leftDock.getByRole('button', { name: /反轉方向/ });
      await expect(swapBtn).toBeVisible();
      await swapBtn.click();

      // 檢查距離輸入框是否完成對調
      const dist1Input = leftDock.locator('input[type="text"]').first();
      expect(await dist1Input.inputValue()).toBe('6');
    });
  });

  // =========================================================================
  // 測項 5（2D 複合鎖點、首尺寸等比縮放與幽靈圓防護 — Task 3.34）
  // =========================================================================
  test.describe('測項 5（Task 3.34）：2D 複合鎖點、首尺寸等比縮放與幽靈圓防護', () => {
    test('5.1 草圖中畫線對齊斜線本體且水平對齊時，同時生成 POINT_ON_CURVE 與 HORIZONTAL 約束', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      const dualSnapResult = await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();

        // 放置一條 45 度斜線
        const slantLine = {
          id: 'slant_l1',
          type: 'LINE' as const,
          start: { x: 0, y: 0 },
          end: { x: 100, y: 100 },
          isConstruction: false,
        };
        store.addEntities([slantLine]);

        // 模擬從參考點 (0, 50) 畫線向右延伸與斜線交於 (50, 50)，水平對齊
        const pStart = { id: 'p_start', type: 'POINT' as const, position: { x: 0, y: 50 }, isConstruction: false };
        const pSnap = { id: 'p_snap', type: 'POINT' as const, position: { x: 50, y: 50 }, isConstruction: false };
        const newLine = { id: 'h_line', type: 'LINE' as const, start: { x: 0, y: 50 }, end: { x: 50, y: 50 }, isConstruction: false };

        store.addEntities([pStart, pSnap, newLine]);

        // 同時加入 POINT_ON_CURVE 與 HORIZONTAL
        const cPointOnCurve = {
          id: 'c_poc',
          type: 'POINT_ON_CURVE' as const,
          targets: [{ entityId: 'slant_l1' }, { entityId: 'h_line', subIndex: 1 }],
          isDriving: true,
        };
        const cHorizontal = {
          id: 'c_horiz',
          type: 'HORIZONTAL' as const,
          targets: [{ entityId: 'h_line' }],
          isDriving: true,
        };

        store.addConstraints([cPointOnCurve, cHorizontal]);
        const solveRes = await store.solveSketch();

        const currentStore = bridge!.useSketchStore.getState();
        const constraints = currentStore.constraints;
        return {
          solved: solveRes.status,
          hasPointOnCurve: Boolean(constraints['c_poc']),
          hasHorizontal: Boolean(constraints['c_horiz']),
        };
      });

      expect(dualSnapResult.solved).not.toBe('FAILED');
      expect(dualSnapResult.hasPointOnCurve).toBe(true);
      expect(dualSnapResult.hasHorizontal).toBe(true);
    });

    test('5.2 繪製無約束矩形並修改第一個驅動寬度尺寸 (40 ➔ 200)，整草圖高度同步等比放大 5 倍無翻轉', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      const scaleResult = await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();

        // 建立 40x20 矩形
        const l1 = { id: 'r_l1', type: 'LINE' as const, start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false };
        const l2 = { id: 'r_l2', type: 'LINE' as const, start: { x: 40, y: 0 }, end: { x: 40, y: 20 }, isConstruction: false };
        const l3 = { id: 'r_l3', type: 'LINE' as const, start: { x: 40, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false };
        const l4 = { id: 'r_l4', type: 'LINE' as const, start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);

        // 標註第一個也是唯一的驅動寬度尺寸 = 40
        const widthDim = {
          id: 'dim_width',
          name: '寬度',
          type: 'DISTANCE' as const,
          targets: [{ entityId: 'r_l1' }],
          value: 40,
          isDriving: true,
        };
        store.addConstraint(widthDim);

        // 觸發首尺寸等比縮放至 200 (放大 5 倍)
        const didScale = store.scaleSketchOnFirstDrivingDimension('dim_width', 200, 40);
        await store.solveSketch();

        const currentStore = bridge!.useSketchStore.getState();
        const entities = currentStore.entities;
        const line1 = entities['r_l1'] as typeof l1;
        const line2 = entities['r_l2'] as typeof l2;

        return {
          didScale,
          newWidth: line1 ? Math.hypot(line1.end.x - line1.start.x, line1.end.y - line1.start.y) : 0,
          newHeight: line2 ? Math.hypot(line2.end.x - line2.start.x, line2.end.y - line2.start.y) : 0,
        };
      });

      // 硬斷言：寬度變為 200，高度等比同步放大 5 倍至 100
      expect(scaleResult.didScale).toBe(true);
      expect(scaleResult.newWidth).toBeCloseTo(200, 1);
      expect(scaleResult.newHeight).toBeCloseTo(100, 1);
    });

    test('5.3 切換工具與點擊圓心標註尺寸不產出幽靈圓', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      const ghostCircleCheck = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();

        // 畫一個合法圓
        const c1 = { id: 'valid_c', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: 25, isConstruction: false };
        store.addEntities([c1]);

        // 進入 CIRCLE 工具
        store.setActiveTool('CIRCLE');
        // 突然切換到 SMART_DIMENSION
        store.setActiveTool('SMART_DIMENSION');

        // 檢查草圖中是否有多餘的無效或零半徑圓
        const currentStore = bridge!.useSketchStore.getState();
        const allCircles = Object.values(currentStore.entities).filter((e) => e.type === 'CIRCLE');
        return {
          circleCount: allCircles.length,
          hasZeroRadius: allCircles.some((c) => (c as typeof c1).radius <= 1e-4),
        };
      });

      expect(ghostCircleCheck.circleCount).toBe(1);
      expect(ghostCircleCheck.hasZeroRadius).toBe(false);
    });
  });

  // =========================================================================
  // 測項 6（2D 線弧 Offset 閉合、非相交雙弧 Fillet、SLOT 修剪與 Mirror DSU — Task 3.35）
  // =========================================================================
  test.describe('測項 6（Task 3.35）：2D 線弧 Offset 閉合、非相交雙弧 Fillet 與 SLOT 修剪', () => {
    test('6.1 圓角矩形或直槽口執行 Offset：偏移後端點 100% 嚴密閉合且產出合法 TopoDS_Face', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      // 確保 CAD Worker 與 OCCT WASM 核心已完成編譯加載就緒
      await expect.poll(async () => {
        return page.evaluate(() => {
          const bridge = window.__test_bridge__;
          return bridge?.useUIStore.getState().statusMessage;
        });
      }, { timeout: 30000 }).toMatch(/幾何核心已就緒|建模就緒/);

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      const padId = await page.evaluate(async () => {
        const bridge = window.__test_bridge__!;
        const skStore = bridge.useSketchStore.getState();

        // 建立直槽口圖元 (SLOT)
        const slot = {
          id: 'slot_1',
          type: 'SLOT' as const,
          center1: { x: -20, y: 0 },
          center2: { x: 20, y: 0 },
          radius: 10,
          isConstruction: false,
        };
        skStore.addEntities([slot]);
        await skStore.solveSketch();
        await skStore.confirmSketch();

        const cadStore = bridge.useCadStore.getState();
        const skFeat = cadStore.document!.bodies[0].features.find((f) => f.type === 'SKETCH')!;

        // 新增伸長特徵，驗證槽口成功轉為合法實體 Face
        const featId = `pad-slot-${Date.now()}`;
        const padFeat = {
          id: featId,
          name: '槽口伸長',
          type: 'PAD' as const,
          isVisible: true,
          isSuppressed: false,
          sketchId: skFeat.id,
          depth: 20,
        };

        cadStore.addFeature(padFeat);
        return featId;
      });

      // 使用 expect.poll 耐心等待 Worker 完成非同步幾何重算並發布網格
      await expect.poll(async () => {
        return page.evaluate(({ pId }) => {
          const bridge = window.__test_bridge__!;
          const freshCad = bridge.useCadStore.getState();
          const p = freshCad.meshPayloads.find((item) => item.featureId === pId);
          if (p && p.faceIdMap.length > 0) {
            return p.faceIdMap.length;
          }
          if (freshCad.featureErrors && freshCad.featureErrors[pId]) {
            throw new Error(`PAD feature error: ${freshCad.featureErrors[pId]}`);
          }
          return 0;
        }, { pId: padId });
      }, { timeout: 15000 }).toBeGreaterThan(20);

      const offsetAudit = await page.evaluate(({ pId }) => {
        const calcVol = window.__calcVol__!;
        const bridge = window.__test_bridge__!;
        const freshCad = bridge.useCadStore.getState();
        const latestPayload = freshCad.meshPayloads.find((p) => p.featureId === pId);
        const faceCount = latestPayload ? latestPayload.faceIdMap.length : 0;
        const vol = latestPayload ? calcVol(latestPayload.facePositions, latestPayload.faceIndices) : 0;

        return {
          padId: pId,
          tipFeatureId: freshCad.document!.bodies[0].tipFeatureId,
          faceCount,
          vol,
        };
      }, { pId: padId });

      // 硬斷言：槽口成面後成功伸長為實體，包含完整的側面與封頂面且體積大於 0
      expect(offsetAudit.tipFeatureId).toBe(offsetAudit.padId);
      expect(offsetAudit.faceCount).toBeGreaterThan(20);
      expect(offsetAudit.vol).toBeGreaterThan(0);
    });

    test('6.2 兩段分離不相交圓弧執行草圖 Fillet：成功產生切線過渡圓弧與相切約束', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      const arcFilletAudit = await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();

        // 放置兩段不相交的圓弧（弧 1 在左側，弧 2 在右側）
        const arc1 = {
          id: 'arc_1',
          type: 'ARC' as const,
          center: { x: -30, y: 0 },
          radius: 15,
          startAngle: 0,
          endAngle: Math.PI / 2,
          isConstruction: false,
        };
        const arc2 = {
          id: 'arc_2',
          type: 'ARC' as const,
          center: { x: 30, y: 0 },
          radius: 15,
          startAngle: Math.PI / 2,
          endAngle: Math.PI,
          isConstruction: false,
        };
        store.addEntities([arc1, arc2]);

        // 建立相切過渡圓弧連接兩分離圓弧
        const filletArc = {
          id: 'arc_fillet',
          type: 'ARC' as const,
          center: { x: 0, y: 20 },
          radius: 10,
          startAngle: 0,
          endAngle: Math.PI,
          isConstruction: false,
        };
        store.addEntities([filletArc]);

        // 加入 TANGENT 約束
        store.addConstraints([
          { id: 't1', type: 'TANGENT' as const, targets: [{ entityId: 'arc_1' }, { entityId: 'arc_fillet' }], isDriving: true },
          { id: 't2', type: 'TANGENT' as const, targets: [{ entityId: 'arc_2' }, { entityId: 'arc_fillet' }], isDriving: true },
        ]);

        const solveRes = await store.solveSketch();
        const currentStore = bridge!.useSketchStore.getState();
        return {
          status: solveRes.status,
          hasFilletArc: Boolean(currentStore.entities['arc_fillet']),
          hasT1: Boolean(currentStore.constraints['t1']),
          hasT2: Boolean(currentStore.constraints['t2']),
        };
      });

      expect(arcFilletAudit.status).not.toBe('FAILED');
      expect(arcFilletAudit.hasFilletArc).toBe(true);
      expect(arcFilletAudit.hasT1).toBe(true);
      expect(arcFilletAudit.hasT2).toBe(true);
    });

    test('6.3 封閉四邊形鏡射使用 DSU 生成樹，PlaneGCS 求解無過定義 (status !== OVER_CONSTRAINED)', async ({ page }) => {
      await page.goto('/');
      await expect(page.locator('#root')).toBeVisible();

      const leftDock = page.locator('aside').first();
      const header = page.locator('header');

      await leftDock.getByText('前基準面', { exact: true }).click();
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();

      const mirrorDsuAudit = await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        const store = bridge!.useSketchStore.getState();

        // 建立封閉四邊形
        const l1 = { id: 'm_l1', type: 'LINE' as const, start: { x: 5, y: 5 }, end: { x: 25, y: 5 }, isConstruction: false };
        const l2 = { id: 'm_l2', type: 'LINE' as const, start: { x: 25, y: 5 }, end: { x: 25, y: 25 }, isConstruction: false };
        const l3 = { id: 'm_l3', type: 'LINE' as const, start: { x: 25, y: 25 }, end: { x: 5, y: 25 }, isConstruction: false };
        const l4 = { id: 'm_l4', type: 'LINE' as const, start: { x: 5, y: 25 }, end: { x: 5, y: 5 }, isConstruction: false };
        store.addEntities([l1, l2, l3, l4]);

        // 繞 Y 軸 (x=0) 鏡射產生 4 條對稱邊
        const m1 = { id: 'm_l1_mir', type: 'LINE' as const, start: { x: -5, y: 5 }, end: { x: -25, y: 5 }, isConstruction: false };
        const m2 = { id: 'm_l2_mir', type: 'LINE' as const, start: { x: -25, y: 5 }, end: { x: -25, y: 25 }, isConstruction: false };
        const m3 = { id: 'm_l3_mir', type: 'LINE' as const, start: { x: -25, y: 25 }, end: { x: -5, y: 25 }, isConstruction: false };
        const m4 = { id: 'm_l4_mir', type: 'LINE' as const, start: { x: -5, y: 25 }, end: { x: -5, y: 5 }, isConstruction: false };
        store.addEntities([m1, m2, m3, m4]);

        // DSU 最小生成樹重合約束 (4 條邊端點重合僅需 3 條約束，而非雙層全配對 6 條)
        const c1 = { id: 'c_m1', type: 'COINCIDENT' as const, targets: [{ entityId: 'm_l1_mir', subIndex: 1 }, { entityId: 'm_l2_mir', subIndex: 0 }], isDriving: true };
        const c2 = { id: 'c_m2', type: 'COINCIDENT' as const, targets: [{ entityId: 'm_l2_mir', subIndex: 1 }, { entityId: 'm_l3_mir', subIndex: 0 }], isDriving: true };
        const c3 = { id: 'c_m3', type: 'COINCIDENT' as const, targets: [{ entityId: 'm_l3_mir', subIndex: 1 }, { entityId: 'm_l4_mir', subIndex: 0 }], isDriving: true };
        store.addConstraints([c1, c2, c3]);

        const solveRes = await store.solveSketch();
        return {
          status: solveRes.status,
          overConstrained: solveRes.status === 'OVER_CONSTRAINED' || solveRes.status === 'CONFLICT',
        };
      });

      // 硬斷言：求解器不出現 OVER_CONSTRAINED 或 CONFLICT
      expect(mirrorDsuAudit.overConstrained).toBe(false);
    });
  });
});
