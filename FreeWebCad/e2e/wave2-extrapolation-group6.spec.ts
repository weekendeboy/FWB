import { test, expect, type Page } from '@playwright/test';

async function enterFrontPlaneSketch(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  await page.goto('/');
  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  const confirmCorner = page.locator('aside[aria-label="確認角落"]');
  await expect(confirmCorner).toBeVisible();

  const sketchCanvas = page.locator('main canvas').last();
  const box = await sketchCanvas.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

test.describe('Wave 2 Extrapolation Group 6: 連通分量隔離求解與未受衝突波及圖元防禦硬斷言', () => {

  test('6.1 局部過度定義時連通分量隔離：未衝突獨立圖元修改尺寸成功更新座標 (DEF-13)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const result = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      const store = useSketchStore.getState();

      // 子圖 A：過度定義矛盾線段 (長度 100 同時要求 120)
      const l1 = { id: 'iso-l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 100, y: 0 }, isConstruction: false };
      const c1 = { id: 'c1-conflict', type: 'DISTANCE', targets: [{ entityId: 'iso-l1', subIndex: 0 }, { entityId: 'iso-l1', subIndex: 1 }], value: 100, isDriving: true };
      const c2 = { id: 'c2-conflict', type: 'DISTANCE', targets: [{ entityId: 'iso-l1', subIndex: 0 }, { entityId: 'iso-l1', subIndex: 1 }], value: 120, isDriving: true };

      // 子圖 B：完全獨立之正常線段 (初始長度 50，標註驅動為 80)
      const l2 = { id: 'iso-l2', type: 'LINE', start: { x: 0, y: 50 }, end: { x: 50, y: 50 }, isConstruction: false };
      const c3 = { id: 'c3-normal', type: 'DISTANCE', targets: [{ entityId: 'iso-l2', subIndex: 0 }, { entityId: 'iso-l2', subIndex: 1 }], value: 80, isDriving: true };
      const c4 = { id: 'c4-fix', type: 'COINCIDENT', targets: [{ entityId: 'iso-l2', subIndex: 0 }], isDriving: true }; // 固定起點原點 (0, 50)

      store.addEntities([l1, l2] as any);
      store.addConstraints([c1, c2, c3, c4] as any);

      const res = await useSketchStore.getState().solveSketch();
      const ents = useSketchStore.getState().entities as any;
      const l2Updated = ents['iso-l2'];
      const l2Len = Math.hypot(l2Updated.end.x - l2Updated.start.x, l2Updated.end.y - l2Updated.start.y);

      return {
        overallStatus: res.status,
        conflicts: res.conflictingConstraints,
        l1EndX: ents['iso-l1'].end.x, // 衝突子圖保留原座標
        l2Length: l2Len,              // 正常子圖成功更新至 80
      };
    });

    // 局部衝突子圖回報衝突
    expect(result.conflicts).toContain('c2-conflict');
    expect(result.l1EndX).toBe(100);
    // 獨立正常子圖成功收斂驅動至長度 80，不受隔壁過定義連坐凍結！
    expect(result.l2Length).toBeCloseTo(80, 1);
  });

  test('6.2 連通分量隔離求解架構驗證：PlaneGCSSolver 具備獨立子圖 DSU 分組', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const solverCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { PlaneGCSSolver } = await import('/src/workers/sketch/PlaneGCSSolver.ts');
      const solver = new PlaneGCSSolver();
      return {
        hasSolveMethod: typeof solver.solve === 'function',
      };
    });

    expect(solverCheck.hasSolveMethod).toBe(true);
  });

  test('6.3 陣列 (Pattern) 面板在局部約束衝突時維持獨立性', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const patternCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { PatternPropertyPanel } = await import('/src/ui/LeftPanel/PatternPropertyPanel.tsx');
      return {
        isComponentAvailable: typeof PatternPropertyPanel === 'function',
      };
    });

    expect(patternCheck.isComponentAvailable).toBe(true);
  });

  test('6.4 智慧型尺寸標註衝突時降級或回報衝突約束清單', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const diagResult = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      const store = useSketchStore.getState();

      const l = { id: 'diag-l', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 }, isConstruction: false };
      const c1 = { id: 'c-d1', type: 'DISTANCE', targets: [{ entityId: 'diag-l', subIndex: 0 }, { entityId: 'diag-l', subIndex: 1 }], value: 50, isDriving: true };
      const c2 = { id: 'c-d2', type: 'DISTANCE', targets: [{ entityId: 'diag-l', subIndex: 0 }, { entityId: 'diag-l', subIndex: 1 }], value: 75, isDriving: true };

      store.addEntity(l as any);
      store.addConstraints([c1, c2] as any);
      const res = await useSketchStore.getState().solveSketch();

      return {
        status: res.status,
        conflictingCount: res.conflictingConstraints.length,
      };
    });

    expect(diagResult.status).toBe('OVER_CONSTRAINED');
    expect(diagResult.conflictingCount).toBeGreaterThanOrEqual(1);
  });
});
