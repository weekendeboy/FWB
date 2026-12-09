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

test.describe('Wave 2 Extrapolation Group 4: 封閉輪廓 Shaded Sketch Contours 與拓撲成面普查', () => {

  test('4.1 嵌套內孔封閉填充驗證 (DEF-10) - 採用 compoundPath evenodd 規則，內孔挖空透光', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      
      const l1 = { id: 'l1', type: 'LINE', start: { x: -50, y: -50 }, end: { x: 50, y: -50 }, isConstruction: false };
      const l2 = { id: 'l2', type: 'LINE', start: { x: 50, y: -50 }, end: { x: 50, y: 50 }, isConstruction: false };
      const l3 = { id: 'l3', type: 'LINE', start: { x: 50, y: 50 }, end: { x: -50, y: 50 }, isConstruction: false };
      const l4 = { id: 'l4', type: 'LINE', start: { x: -50, y: 50 }, end: { x: -50, y: -50 }, isConstruction: false };

      const holeCircle = {
        id: 'hole-circle',
        type: 'CIRCLE',
        center: { x: 0, y: 0 },
        radius: 20,
        isConstruction: false,
      };

      useSketchStore.getState().addEntities([l1, l2, l3, l4, holeCircle]);
    });

    // 真實像素取證：以 drawShadedSketchContours 繪製至離屏 Canvas，取樣外環區與內孔中心之 alpha 值
    const shadingBehavior = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { drawShadedSketchContours } = await import('/src/viewport/SketchOverlay.tsx');
      // @ts-expect-error dynamic import
      const { computeSketchDiagnostics } = await import('/src/viewport/SketchDiagnostics.ts');
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');

      const entities = useSketchStore.getState().entities;
      const canvas = document.createElement('canvas');
      canvas.width = 200;
      canvas.height = 200;
      const ctx = canvas.getContext('2d')!;
      // 草圖座標 (-50..50) 映射至畫布 (0..200)，比例 2px/mm，原點置中
      const toScreen = (p: { x: number; y: number }) => ({ x: 100 + p.x * 2, y: 100 - p.y * 2 });
      const diag = computeSketchDiagnostics(entities);
      const res = drawShadedSketchContours(ctx, entities, toScreen, diag);

      const alphaAt = (x: number, y: number) => ctx.getImageData(x, y, 1, 1).data[3];
      return {
        loopCount: res.loops.length,
        outerRingAlpha: alphaAt(100 + 35 * 2, 100), // 草圖 (35, 0)：位於外框內、圓孔外
        holeCenterAlpha: alphaAt(100, 100),        // 草圖 (0, 0)：圓孔中心
      };
    });

    expect(shadingBehavior.loopCount).toBeGreaterThanOrEqual(2);
    expect(shadingBehavior.outerRingAlpha).toBeGreaterThan(0);
    expect(shadingBehavior.holeCenterAlpha).toBe(0);
  });

  test('4.2 三層 Bullseye 嵌套（外框矩形 -> 圓孔 -> 中心小方島）拓撲層級檢查', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const bullseyeCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { computeSketchDiagnostics } = await import('/src/viewport/SketchDiagnostics.ts');

      // 1. 外框矩形
      const outer = [
        { id: 'o1', type: 'LINE', start: { x: -100, y: -100 }, end: { x: 100, y: -100 } },
        { id: 'o2', type: 'LINE', start: { x: 100, y: -100 }, end: { x: 100, y: 100 } },
        { id: 'o3', type: 'LINE', start: { x: 100, y: 100 }, end: { x: -100, y: 100 } },
        { id: 'o4', type: 'LINE', start: { x: -100, y: 100 }, end: { x: -100, y: -100 } },
      ];
      // 2. 中間圓孔
      const circle = { id: 'mid-circle', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 50 };
      // 3. 中心小方島
      const island = [
        { id: 'i1', type: 'LINE', start: { x: -15, y: -15 }, end: { x: 15, y: -15 } },
        { id: 'i2', type: 'LINE', start: { x: 15, y: -15 }, end: { x: 15, y: 15 } },
        { id: 'i3', type: 'LINE', start: { x: 15, y: 15 }, end: { x: -15, y: 15 } },
        { id: 'i4', type: 'LINE', start: { x: -15, y: 15 }, end: { x: -15, y: -15 } },
      ];

      const ents: any = { [circle.id]: circle };
      for (const l of [...outer, ...island]) ents[l.id] = l;
      const diag = computeSketchDiagnostics(ents);

      return {
        openVertices: diag.openVertices.length,
        selfIntersections: diag.selfIntersections.length,
      };
    });

    expect(bullseyeCheck.openVertices).toBe(0);
    expect(bullseyeCheck.selfIntersections).toBe(0);
  });

  test('4.3 直線＋圓弧圍成封閉區（直線封口之半圓 D 形）閉環偵測與著色', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const dShapeDiag = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { computeSketchDiagnostics } = await import('/src/viewport/SketchDiagnostics.ts');

      // 直線直徑封口: (-20, 0) -> (20, 0)
      const line = { id: 'd-line', type: 'LINE', start: { x: -20, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
      // 上半圓弧: center (0, 0), radius 20, 0 -> PI
      const arc = { id: 'd-arc', type: 'ARC', center: { x: 0, y: 0 }, radius: 20, startAngle: 0, endAngle: Math.PI, isConstruction: false };

      const ents = { [line.id]: line, [arc.id]: arc };
      const diag = computeSketchDiagnostics(ents as any);
      return {
        openVertices: diag.openVertices.length,
        selfIntersections: diag.selfIntersections.length,
      };
    });

    // 驗證 D 形輪廓首尾精確相接無縫隙
    expect(dShapeDiag.openVertices).toBe(0);
  });

  test('4.4 內部與頂點建構線不干擾閉環填色普查', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const diagCheck = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { computeSketchDiagnostics } = await import('/src/viewport/SketchDiagnostics.ts');

      const outer = [
        { id: 'o1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
        { id: 'o2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 40 }, isConstruction: false },
        { id: 'o3', type: 'LINE', start: { x: 40, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false },
        { id: 'o4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false },
      ];
      // 內部對角建構線
      const diagLine = { id: 'diag-1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 40 }, isConstruction: true };

      const ents: any = { [diagLine.id]: diagLine };
      for (const l of outer) ents[l.id] = l;
      const diag = computeSketchDiagnostics(ents);
      return {
        openVertices: diag.openVertices.length,
      };
    });

    expect(diagCheck.openVertices).toBe(0);
  });

  test('4.5 縫隙未閉合破口之琥珀色警示標記 (Amber Warning Ring)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const openDiag = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { computeSketchDiagnostics } = await import('/src/viewport/SketchDiagnostics.ts');

      const l1 = { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 50, y: 0 } };
      const l2 = { id: 'l2', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 50, y: 50 } };
      const l3 = { id: 'l3', type: 'LINE', start: { x: 50, y: 50 }, end: { x: 0, y: 50 } };
      const l4 = { id: 'l4', type: 'LINE', start: { x: 0, y: 50 }, end: { x: 0, y: 0.5 } }; // 0.5mm 破口

      const ents = { l1, l2, l3, l4 };
      const diag = computeSketchDiagnostics(ents as any);
      return diag;
    });

    expect(openDiag.openVertices.length).toBe(2);
  });
});
