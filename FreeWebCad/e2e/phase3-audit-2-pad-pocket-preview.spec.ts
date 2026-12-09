/**
 * Phase 3 Audit Spec 2: 伸長填料 Pad、伸長除料 Pocket、黃色半透明即時預覽與參數算式硬斷言驗證
 * File: FreeWebCad/e2e/phase3-audit-2-pad-pocket-preview.spec.ts
 *
 * 遵循 TESTING_CONSTITUTION.md 鐵律一 (Hardening & Gate Mode)：
 * 全面升級為修復後正軌硬斷言 (P3-FAIL-03, P3-FAIL-04)。
 */

import { test, expect, type Page } from '@playwright/test';

async function setupBaseCubeSketch(page: Page): Promise<void> {
  await page.goto('/');
  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  await page.evaluate(async () => {
    const bridge = (window as any).__test_bridge__;
    const store = bridge ? bridge.useSketchStore.getState() : (await import('/src/store/useSketchStore.ts')).useSketchStore.getState();

    const p1 = { id: 'p1', type: 'POINT', position: { x: -20, y: -20 }, isConstruction: false };
    const p2 = { id: 'p2', type: 'POINT', position: { x: 20, y: -20 }, isConstruction: false };
    const p3 = { id: 'p3', type: 'POINT', position: { x: 20, y: 20 }, isConstruction: false };
    const p4 = { id: 'p4', type: 'POINT', position: { x: -20, y: 20 }, isConstruction: false };

    const l1 = { id: 'l1', type: 'LINE', start: { x: -20, y: -20 }, end: { x: 20, y: -20 }, isConstruction: false };
    const l2 = { id: 'l2', type: 'LINE', start: { x: 20, y: -20 }, end: { x: 20, y: 20 }, isConstruction: false };
    const l3 = { id: 'l3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: -20, y: 20 }, isConstruction: false };
    const l4 = { id: 'l4', type: 'LINE', start: { x: -20, y: 20 }, end: { x: -20, y: -20 }, isConstruction: false };

    store.addEntities([p1, p2, p3, p4, l1, l2, l3, l4] as any);
    await store.solveSketch();
    await store.confirmSketch();
  });
  await page.waitForTimeout(300);
}

test.describe('Phase 3 Audit 2: 伸長填料與除料 (Pad & Pocket) 及黃色預覽管線', () => {

  test('T3.2-A 伸長填料 PadPropertyManager 即時黃色預覽 (PreviewMeshPayload 取證)', async ({ page }) => {
    await setupBaseCubeSketch(page);

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

    // 檢查 Worker 是否已生成黃色預覽 Payload
    await page.waitForTimeout(500);

    const previewState = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const payload = useCadStore.getState().previewMeshPayload;
      return {
        hasPayload: payload !== null,
        faceVertexCount: payload?.facePositions ? payload.facePositions.length / 3 : 0,
        edgeVertexCount: payload?.edgePositions ? payload.edgePositions.length / 3 : 0,
      };
    });

    expect(previewState.hasPayload).toBe(true);
    expect(previewState.faceVertexCount).toBeGreaterThan(0);

    // 點擊確認套用
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await page.waitForTimeout(500);

    // 驗證套用後 previewMeshPayload 清空
    const postConfirm = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      return {
        hasPayload: useCadStore.getState().previewMeshPayload !== null,
      };
    });
    expect(postConfirm.hasPayload).toBe(false);
  });

  test('T3.2-B 伸長填料算式解析與全域變數驅動 (parseMathExpression 取證)', async ({ page }) => {
    await setupBaseCubeSketch(page);

    // 設定全域設計變數
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      useCadStore.getState().setGlobalVariable('CubeHeight', '35', 'mm');
    });

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長填料/ }).click();

    const leftDock = page.locator('aside').first();
    const depthInput = leftDock.locator('input[placeholder*="20 或算式"]');
    await expect(depthInput).toBeVisible();

    // 輸入全域變數名稱
    await depthInput.fill('CubeHeight');
    await page.waitForTimeout(400);

    // 驗證計算出的數值為 35.00 mm
    await expect(leftDock).toContainText('= 35.00 mm');

    // 點擊確認套用
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await page.waitForTimeout(500);

    const padCheck = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const body = useCadStore.getState().document?.bodies[0];
      const pad = body?.features.find((f: any) => f.type === 'PAD') as any;
      return {
        depth: pad?.depth,
      };
    });

    expect(padCheck.depth).toBe(35);
  });

  test('T3.2-C [P3-FAIL-04 修復硬斷言] PocketPropertyManager 兩側對稱 (MID_PLANE) 參數傳遞與資料模型完整性', async ({ page }) => {
    await setupBaseCubeSketch(page);

    // 先做一個基礎 Pad1
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const store = useCadStore.getState();
      const sk = store.document?.bodies[0].features.find((f: any) => f.type === 'SKETCH');
      store.addFeature({
        id: 'pad-base-for-pocket',
        name: '伸長填料-底座',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: sk?.id,
        depth: 30,
        isSymmetric: false,
        isReversed: false,
      } as any);
      await store.recomputeDocument();
    });

    // 在實體上開啟 PocketPropertyManager
    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: /伸長除料/ }).click();

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText(/伸長除料.*Pocket|伸長除料 \(Cut \/ Pocket\)/);

    // 切換結束條件至「兩側對稱 (Mid Plane)」
    const endConditionSelect = leftDock.locator('select').nth(1);
    await endConditionSelect.selectOption('MID_PLANE');

    // 點擊確認套用
    await leftDock.getByRole('button', { name: /確認套用/ }).click();
    await page.waitForTimeout(400);

    const pocketCheck = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const body = useCadStore.getState().document?.bodies[0];
      const pocket = body?.features.find((f: any) => f.type === 'POCKET') as any;
      return {
        isThroughAll: pocket?.isThroughAll,
        hasSymmetricField: pocket?.isSymmetric !== undefined,
        isSymmetricValue: pocket?.isSymmetric,
      };
    });

    // 硬斷言：PocketFeature 正確包含 isSymmetric: true 欄位
    expect(pocketCheck.hasSymmetricField).toBe(true);
    expect(pocketCheck.isSymmetricValue).toBe(true);
  });

  test('T3.2-D [P3-FAIL-03 修復硬斷言] 新增表面草圖不覆寫 tipFeatureId (維持實體特徵指針)', async ({ page }) => {
    await setupBaseCubeSketch(page);

    // 建立 Pad1 後，再開啟第二張草圖 Sketch2
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;

      const cadStore = useCadStore.getState();
      const sk1 = cadStore.document?.bodies[0].features.find((f: any) => f.type === 'SKETCH');

      cadStore.addFeature({
        id: 'pad-tip-test',
        name: '伸長底座',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: sk1?.id,
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      } as any);

      await cadStore.recomputeDocument();

      // 建立第二個草圖
      const plane = {
        id: 'plane-front',
        name: '前基準面',
        origin: { x: 0, y: 0, z: 20 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };
      useSketchStore.getState().startSketch('sketch-2', 'plane-front', plane);
      useSketchStore.getState().addEntities([
        { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 8, isConstruction: false },
      ] as any);
      await useSketchStore.getState().confirmSketch();
    });

    const storeState = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const body = useCadStore.getState().document?.bodies[0];
      return {
        tipFeatureId: body?.tipFeatureId,
        features: body?.features.map((f: any) => ({ id: f.id, type: f.type })),
      };
    });

    // 硬斷言：confirmSketch 建立草圖特徵後，body.tipFeatureId 保持原實體 ID，不被草圖覆寫
    expect(storeState.tipFeatureId).toBe('pad-tip-test');
  });
});
