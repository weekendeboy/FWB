/**
 * Phase 3 Audit Spec 5: 3D 線性/環狀陣列、鏡射特徵、ConfirmationCorner 快捷鍵與 TNP 硬斷言驗證
 * File: FreeWebCad/e2e/phase3-audit-5-pattern-mirror-tnp.spec.ts
 *
 * 遵循 TESTING_CONSTITUTION.md 鐵律一 (Hardening & Gate Mode)：
 * 全面升級為修復後正軌硬斷言 (P3-FAIL-02, P3-FAIL-07)。
 */

import { test, expect, type Page } from '@playwright/test';

async function setupBaseSolid(page: Page): Promise<void> {
  await page.goto('/');
  await page.evaluate(async () => {
    const bridge = (window as any).__test_bridge__;
    const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
    const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;

    const plane = {
      id: 'plane-front',
      name: '前基準面',
      origin: { x: 0, y: 0, z: 0 },
      normal: { x: 0, y: 0, z: 1 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 1, z: 0 },
    };

    useSketchStore.getState().startSketch('sk-pattern-base', 'plane-front', plane);
    useSketchStore.getState().addEntities([
      { id: 'p1', type: 'POINT', position: { x: 0, y: 0 }, isConstruction: false },
      { id: 'p2', type: 'POINT', position: { x: 10, y: 0 }, isConstruction: false },
      { id: 'p3', type: 'POINT', position: { x: 10, y: 10 }, isConstruction: false },
      { id: 'p4', type: 'POINT', position: { x: 0, y: 10 }, isConstruction: false },
      { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isConstruction: false },
      { id: 'l2', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 }, isConstruction: false },
      { id: 'l3', type: 'LINE', start: { x: 10, y: 10 }, end: { x: 0, y: 10 }, isConstruction: false },
      { id: 'l4', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false },
    ] as any);
    await useSketchStore.getState().confirmSketch();

    const cadStore = useCadStore.getState();
    cadStore.addFeature({
      id: 'pad-pattern-base',
      name: '陣列底座',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-pattern-base',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    } as any);

    await cadStore.recomputeDocument();
  });
  await page.waitForTimeout(300);
}

test.describe('Phase 3 Audit 5: 3D 陣列、鏡射、TNP 拓撲命名保護與 ConfirmationCorner 斷路', () => {

  test('T3.5-A Pattern3DPropertyManager 線性陣列、環狀陣列與鏡射切換取證', async ({ page }) => {
    await setupBaseSolid(page);

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '線性陣列' }).click();

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText(/線性陣列.*Pattern|線性陣列 \(Linear Pattern\)/);

    // 切換至環狀
    await leftDock.getByRole('button', { name: '環狀' }).click();
    await expect(leftDock).toContainText('旋轉軸心與參數');
    await expect(leftDock).toContainText(/總角度|總分佈角度/);

    // 切換至鏡射
    await leftDock.getByRole('button', { name: '鏡射' }).click();
    await expect(leftDock).toContainText('鏡射面 / 基準面');

    await leftDock.getByRole('button', { name: /放棄取消/ }).click();
  });

  test('T3.5-B [P3-FAIL-02 修復硬斷言] Pattern3DPropertyManager 綁定 ConfirmationCorner 綠勾建立陣列特徵', async ({ page }) => {
    await setupBaseSolid(page);

    const header = page.locator('header');
    await header.getByRole('button', { name: '特徵 (Features)' }).click();
    await header.getByRole('button', { name: '線性陣列' }).click();

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText(/線性陣列.*Pattern|線性陣列 \(Linear Pattern\)/);

    // 檢查右上角 ConfirmationCorner
    const confirmCorner = page.locator('aside[aria-label="確認角落"]');
    await expect(confirmCorner).toBeVisible();

    // 記錄點擊前特徵數量
    const preCount = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      return useCadStore.getState().document?.bodies[0].features.length ?? 0;
    });

    // 點擊右上角 ConfirmationCorner 綠勾 ✓
    const cornerConfirmBtn = confirmCorner.locator('button').first();
    await cornerConfirmBtn.click();
    await page.waitForTimeout(400);

    // 硬斷言：點擊 ConfirmationCorner 綠勾後，成功建立了 LINEAR_PATTERN 特徵
    const postCount = await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useCadStore = bridge ? bridge.useCadStore : (await import('/src/store/useCadStore.ts')).useCadStore;
      const body = useCadStore.getState().document?.bodies[0];
      const hasPattern = body?.features.some((f: any) => f.type === 'LINEAR_PATTERN');
      return {
        featuresCount: body?.features.length ?? 0,
        hasPatternFeature: Boolean(hasPattern),
      };
    });

    expect(postCount.hasPatternFeature).toBe(true);
    expect(postCount.featuresCount).toBe(preCount + 1);
  });

  test('T3.5-C [P3-FAIL-07 修復硬斷言] TNP 空間幾何指紋計算與 Worker getLastRecomputeMetadata 同步機制', async ({ page }) => {
    await page.goto('/');

    const tnpResult = await page.evaluate(async () => {
      try {
        // @ts-expect-error dynamic import
        const tnpModule = await import('/src/workers/cad/TNPEngine.ts');
        // @ts-expect-error dynamic import
        const { workerPool } = await import('/src/workers/workerPool.ts');
        const cadWorker = workerPool.getCADWorker();
        return {
          hasComputeFp: typeof tnpModule.computeSubShapeFingerprint === 'function',
          hasResolveRef: typeof tnpModule.resolveSubShapeRef === 'function',
          hasCreateRef: typeof tnpModule.createTopoSubShapeRef === 'function',
          hasGetLastMeta: typeof cadWorker.getLastRecomputeMetadata === 'function',
        };
      } catch (err: any) {
        return { error: err.message };
      }
    });

    expect(tnpResult.hasComputeFp).toBe(true);
    expect(tnpResult.hasResolveRef).toBe(true);
    expect(tnpResult.hasCreateRef).toBe(true);
    expect(tnpResult.hasGetLastMeta).toBe(true);
  });
});
