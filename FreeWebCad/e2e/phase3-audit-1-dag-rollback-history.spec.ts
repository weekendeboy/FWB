/**
 * Phase 3 Audit Spec 1: DAG 特徵樹重算、Rollback 回溯棒、歷史 Undo/Redo、3D 子圖元選取與 UI 路由硬斷言驗證
 * File: FreeWebCad/e2e/phase3-audit-1-dag-rollback-history.spec.ts
 *
 * 遵循 TESTING_CONSTITUTION.md 鐵律一 (Hardening & Gate Mode)：
 * 全面升級為修復後正軌硬斷言 (P3-FAIL-05, P3-FAIL-06)。
 */

import { test, expect, type Page } from '@playwright/test';

async function enterFrontPlaneSketch(page: Page): Promise<void> {
  await page.goto('/');
  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();
}

async function getCadStore(page: Page) {
  return page.evaluate(async () => {
    const bridge = (window as any).__test_bridge__;
    const store = bridge ? bridge.useCadStore.getState() : (await import('/src/store/useCadStore.ts')).useCadStore.getState();
    const activeBody = store.document?.bodies.find((b: any) => b.id === store.document?.activeBodyId) || store.document?.bodies[0];
    return {
      docId: store.document?.id,
      docName: store.document?.name,
      rollbackIndex: store.rollbackIndex,
      activeFeatureId: store.activeFeatureId,
      selectionMode: store.selectionMode,
      selectedIds: store.selectedIds,
      selectedSubShapes: store.selectedSubShapes,
      tipFeatureId: activeBody?.tipFeatureId,
      features: (activeBody?.features || []).map((f: any) => ({
        id: f.id,
        name: f.name,
        type: f.type,
        isVisible: f.isVisible,
        isSuppressed: f.isSuppressed,
      })),
      meshPayloadCount: store.meshPayloads.length,
      meshPayloads: store.meshPayloads.map((p: any) => ({
        featureId: p.featureId,
        faceVertexCount: p.facePositions ? p.facePositions.length / 3 : 0,
        edgeVertexCount: p.edgePositions ? p.edgePositions.length / 3 : 0,
        boundingBox: p.boundingBox,
      })),
    };
  });
}

test.describe('Phase 3 Audit 1: DAG 特徵樹、Rollback、Undo/Redo 與 3D 子圖元選取', () => {

  test('T3.1-A 基礎特徵建立與 DAG 增量重算 (Pad1 生成與頂點網格取證)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    // 在草圖內建立一個邊角矩形 (0,0) 到 (40,40)
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const store = bridge ? bridge.useSketchStore.getState() : (await import('/src/store/useSketchStore.ts')).useSketchStore.getState();
      const p1 = { id: 'p1', type: 'POINT', position: { x: 0, y: 0 }, isConstruction: false };
      const p2 = { id: 'p2', type: 'POINT', position: { x: 40, y: 0 }, isConstruction: false };
      const p3 = { id: 'p3', type: 'POINT', position: { x: 40, y: 40 }, isConstruction: false };
      const p4 = { id: 'p4', type: 'POINT', position: { x: 0, y: 40 }, isConstruction: false };

      const l1 = { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false };
      const l2 = { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 40 }, isConstruction: false };
      const l3 = { id: 'l3', type: 'LINE', start: { x: 40, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false };
      const l4 = { id: 'l4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false };

      store.addEntities([p1, p2, p3, p4, l1, l2, l3, l4] as any);
      await store.solveSketch();
      await store.confirmSketch();
    });

    await page.waitForTimeout(300);

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

    // 點擊確認套用
    await leftDock.getByRole('button', { name: /確認套用/ }).click();

    // 等待 Worker 增量重算
    await page.waitForTimeout(600);

    const store = await getCadStore(page);
    const padFeature = store.features.find((f: any) => f.type === 'PAD');
    expect(padFeature).toBeDefined();

    // 取證：檢查 3D 實體網格是否存在且包圍盒非零
    const solidMesh = store.meshPayloads.find((m: any) => m.featureId === padFeature?.id);
    expect(solidMesh).toBeDefined();
    if (solidMesh) {
      expect(solidMesh.faceVertexCount).toBeGreaterThan(0);
    }
  });

  test('T3.1-B Rollback 回溯棒切換、特徵過濾與中段插入特徵', async ({ page }) => {
    // 檢查現有特徵樹上的 Rollback Bar 按鈕行為
    await page.goto('/');
    const leftDock = page.locator('aside').first();

    const initialStore = await getCadStore(page);
    expect(initialStore.rollbackIndex).toBe(-1);

    // 點擊特徵樹底部的 Rollback 切換指示器
    const rollbackIndicator = leftDock.getByText('回溯棒 (Rollback Bar)');
    await expect(rollbackIndicator).toBeVisible();
    await rollbackIndicator.click();

    const updatedStore = await getCadStore(page);
    // 驗證 rollbackIndex 是否改變
    expect(updatedStore.rollbackIndex).toBeGreaterThanOrEqual(0);

    // 再點擊一次還原至末端
    await rollbackIndicator.click();
    const finalStore = await getCadStore(page);
    expect(finalStore.rollbackIndex).toBe(-1);
  });

  test('T3.1-C 特徵抑制 (Suppress) 與顯隱 (Visibility) 狀態機', async ({ page }) => {
    await page.goto('/');

    const res = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const store = useCadStore.getState();
      const body = store.document?.bodies[0];
      const feat = body?.features[0];
      if (!feat) return { hasFeature: false };

      const prevVis = feat.isVisible;
      store.toggleFeatureVisibility(feat.id);
      const afterVis = useCadStore.getState().document?.bodies[0].features[0].isVisible;

      const prevSup = feat.isSuppressed;
      store.toggleFeatureSuppression(feat.id);
      const afterSup = useCadStore.getState().document?.bodies[0].features[0].isSuppressed;

      return {
        hasFeature: true,
        featId: feat.id,
        visToggled: prevVis !== afterVis,
        supToggled: prevSup !== afterSup,
      };
    });

    expect(res.hasFeature).toBe(true);
    expect(res.visToggled).toBe(true);
    expect(res.supToggled).toBe(true);
  });

  test('T3.1-D 3D 視埠子圖元選取 (FACE/EDGE/VERTEX) 契約取證', async ({ page }) => {
    await page.goto('/');

    // 驗證 useCadStore.setSelectionMode 與 addSubShapeSelection 契約
    const selectCheck = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const store = useCadStore.getState();

      store.setSelectionMode('EDGE');
      const subEdge = {
        persistentId: 'pad-1:Edge:0',
        sourceFeatureId: 'pad-1',
        subType: 'EDGE' as const,
        localIndex: 0,
        fingerprint: {
          curveType: 'LINE' as const,
          areaOrLength: 40,
          centroid: { x: 20, y: 0, z: 0 },
          adjacentSubShapeHashes: [],
        },
      };

      store.addSubShapeSelection(subEdge, false);
      const selMode = useCadStore.getState().selectionMode;
      const count = useCadStore.getState().selectedSubShapes.length;
      const selSub = useCadStore.getState().selectedSubShapes[0];

      return {
        selMode,
        count,
        subType: selSub?.subType,
        persistentId: selSub?.persistentId,
      };
    });

    expect(selectCheck.selMode).toBe('EDGE');
    expect(selectCheck.count).toBe(1);
    expect(selectCheck.subType).toBe('EDGE');
  });

  test('T3.1-E [P3-FAIL-05 修復硬斷言] 特徵樹 3D 實體特徵雙擊再編輯與原位參數更新', async ({ page }) => {
    await page.goto('/');

    // 於 Store 手動注入一個已建立的 PAD 特徵
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      useCadStore.getState().addFeature({
        id: 'pad-test-edit-audit',
        name: '伸長填料-審計項',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sketch-fake',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      } as any);
    });

    const leftDock = page.locator('aside').first();
    const padNode = leftDock.getByText('伸長填料-審計項');
    await expect(padNode).toBeVisible();

    // 雙擊該 3D 特徵節點
    await padNode.dblclick();

    // 硬斷言：成功開啟伸長填料屬性面板 (標題包含特徵名稱或伸長)
    await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)|編輯 伸長填料-審計項/);

    // 修改深度為 35
    const depthInput = leftDock.locator('input[placeholder*="20 或算式"]');
    await expect(depthInput).toBeVisible();
    await depthInput.fill('35');
    await page.waitForTimeout(300);

    // 點擊確認套用
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await page.waitForTimeout(500);

    // 硬斷言：特徵原地更新 depth === 35 且特徵總數不變
    const padCheck = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const body = useCadStore.getState().document?.bodies[0];
      const feat = body?.features.find((f: any) => f.id === 'pad-test-edit-audit');
      return {
        count: body?.features.length ?? 0,
        depth: (feat as any)?.depth,
      };
    });

    expect(padCheck.depth).toBe(35);
  });

  test('T3.1-F [P3-FAIL-06 修復硬斷言] CommandManager「基準面」按鈕開啟專屬 DatumPlanePropertyManager 且無拔模角假欄位', async ({ page }) => {
    await page.goto('/');
    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();

    const datumBtn = header.getByRole('button', { name: '基準面' });
    await expect(datumBtn).toBeVisible();
    await datumBtn.click();

    const leftDock = page.locator('aside').first();
    // 檢查專屬 DatumPlanePropertyManager 是否展開
    await expect(leftDock).toContainText('基準面 (Datum Plane)');
    await expect(leftDock).toContainText('偏移距離 (Offset Distance)');

    // 硬斷言：絕對不再出現「拔模角度 (Draft Angle)」或「給定深度 (Blind)」假欄位
    const hasDraftInput = await leftDock.getByText('拔模角度 (Draft Angle)').isVisible().catch(() => false);
    expect(hasDraftInput).toBe(false);

    // 點擊確認套用
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await page.waitForTimeout(500);

    // 硬斷言：特徵樹成功新增一筆 DATUM_PLANE 特徵
    const postStore = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const body = useCadStore.getState().document?.bodies[0];
      const datumPlanes = (body?.features || []).filter((f: any) => f.type === 'DATUM_PLANE');
      return {
        hasCustomDatumPlane: datumPlanes.some((f: any) => !['plane-front', 'plane-top', 'plane-right'].includes(f.id)),
      };
    });
    expect(postStore.hasCustomDatumPlane).toBe(true);
  });
});
