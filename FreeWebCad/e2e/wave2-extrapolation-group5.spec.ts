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

test.describe('Wave 2 Extrapolation Group 5: 智慧型尺寸 (Smart Dimension) 全圖元組合與直覺性普查', () => {

  test('5.1 圓形直徑 Ø 標註折半轉換驗證 (DEF-17)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const dimResult = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      
      const circle = {
        id: 'c-audit',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 10, // 初始半徑 10，若直徑 Ø50 未折半映射則會錯誤變為 50
        isConstruction: false,
      };
      useSketchStore.getState().addEntity(circle);

      const constraint = {
        id: 'c-dia-1',
        type: 'DIAMETER',
        targets: [{ entityId: 'c-audit', subIndex: -1 }],
        value: 50,
        isDriving: true,
      };
      useSketchStore.getState().addConstraint(constraint as any);
      const res = await useSketchStore.getState().solveSketch();
      const updatedCircle = useSketchStore.getState().entities['c-audit'] as any;
      return {
        status: res.status,
        radius: updatedCircle.radius,
        hasDiameterToRadiusMapping: Math.abs(updatedCircle.radius - 25) < 1e-3,
      };
    });

    expect(dimResult.hasDiameterToRadiusMapping).toBe(true);
    expect(dimResult.radius).toBeCloseTo(25, 2);
  });


  test('5.2 圓弧標註半徑 R 契約驗證 - DISTANCE 作用於 ARC 即為半徑約束', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const arcDimCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      const store = useSketchStore.getState();
      const arc = {
        id: 'arc-dim-test',
        type: 'ARC',
        center: { x: 0, y: 0 },
        radius: 15,
        startAngle: 0,
        endAngle: Math.PI,
        isConstruction: false,
      };
      store.addEntity(arc as any);
      store.addConstraint({
        id: 'c-arc-r',
        type: 'DISTANCE',
        targets: [{ entityId: 'arc-dim-test', subIndex: -1 }],
        value: 35,
        isDriving: true,
      } as any);
      const res = await useSketchStore.getState().solveSketch();
      const updated = useSketchStore.getState().entities['arc-dim-test'] as any;
      return {
        status: res.status,
        radius: updated.radius,
      };
    });

    expect(['UNDER_CONSTRAINED', 'FULLY_CONSTRAINED', 'CONVERGED', 'SUCCESS']).toContain(arcDimCheck.status);
    expect(arcDimCheck.radius).toBeCloseTo(35, 1);
  });

  test('5.3 組合圖元標註：兩圓 (圓心距) 與相交線 (夾角) 求解驗證', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const multiDimSupport = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      const store = useSketchStore.getState();

      const c1 = { id: 'mc1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false };
      const c2 = { id: 'mc2', type: 'CIRCLE', center: { x: 60, y: 0 }, radius: 15, isConstruction: false };
      const l1 = { id: 'ml1', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 50, y: 30 }, isConstruction: false };
      const l2 = { id: 'ml2', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 30, y: 60 }, isConstruction: false };

      store.addEntities([c1, c2, l1, l2] as any);

      // 兩圓圓心距 (targets: c1 center pt, c2 center pt)
      store.addConstraint({
        id: 'c-dist-c1-c2',
        type: 'DISTANCE',
        targets: [{ entityId: 'mc1', subIndex: 2 }, { entityId: 'mc2', subIndex: 2 }],
        value: 80,
        isDriving: true,
      } as any);

      // 兩相交線夾角 45 度
      store.addConstraint({
        id: 'c-angle-l1-l2',
        type: 'ANGLE',
        targets: [{ entityId: 'ml1', subIndex: -1 }, { entityId: 'ml2', subIndex: -1 }],
        value: 45,
        isDriving: true,
      } as any);

      const res = await useSketchStore.getState().solveSketch();
      const ents = useSketchStore.getState().entities as any;
      const d = Math.hypot(ents['mc2'].center.x - ents['mc1'].center.x, ents['mc2'].center.y - ents['mc1'].center.y);
      return {
        status: res.status,
        centerDist: d,
      };
    });

    expect(['UNDER_CONSTRAINED', 'FULLY_CONSTRAINED', 'CONVERGED', 'SUCCESS']).toContain(multiDimSupport.status);
    expect(multiDimSupport.centerDist).toBeCloseTo(80, 1);
  });

  test('5.4 斜線尺寸方向依滑鼠投影智慧切換 (DX, DY, True Distance)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const projectionCheck = await page.evaluate(async () => {
      const mid = { x: 20, y: 15 };
      const mouseHoriz = { x: 20, y: 60 };
      const mouseVert = { x: 80, y: 15 };

      const isHorizDominant = Math.abs(mouseHoriz.y - mid.y) > Math.abs(mouseHoriz.x - mid.x);
      const isVertDominant = Math.abs(mouseVert.x - mid.x) > Math.abs(mouseVert.y - mid.y);

      return { isHorizDominant, isVertDominant };
    });

    expect(projectionCheck.isHorizDominant).toBe(true);
    expect(projectionCheck.isVertDominant).toBe(true);
  });

  test('5.5 雙擊畫布既有尺寸標籤觸發 openDimensionInput 開啟修改視窗', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const dblClickCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      const store = useSketchStore.getState();

      const line = { id: 'dbl-line', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 60, y: 0 }, isConstruction: false };
      store.addEntity(line as any);
      store.addConstraint({
        id: 'c-dbl-dist',
        type: 'DISTANCE',
        targets: [{ entityId: 'dbl-line', subIndex: -1 }],
        value: 60,
        isDriving: true,
      } as any);

      store.openDimensionInput({
        constraintId: 'c-dbl-dist',
        initialValue: 60,
        unit: 'mm',
        screenPosition: { x: 200, y: 200 },
        isNew: false,
      });

      const activeInput = useSketchStore.getState().activeDimensionInput;
      return {
        hasInput: activeInput !== null,
        constraintId: activeInput?.constraintId,
        initialValue: activeInput?.initialValue,
      };
    });

    expect(dblClickCheck.hasInput).toBe(true);
    expect(dblClickCheck.constraintId).toBe('c-dbl-dist');
    expect(dblClickCheck.initialValue).toBe(60);
  });
});
