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

async function getSketchStore(page: Page) {
  return page.evaluate(async () => {
    // @ts-expect-error dynamic import from Vite
    const { useSketchStore } = await import('/src/store/useSketchStore.ts');
    const state = useSketchStore.getState();
    return {
      entities: state.entities,
      constraints: state.constraints,
      solverStatus: state.solverStatus,
      dof: state.dof,
      conflictingConstraints: state.conflictingConstraints,
      activeTool: state.activeTool,
    };
  });
}

test.describe('Wave 2 Extrapolation Group 2: 修剪 (Trim)、延伸 (Extend)、分割 (Split) 相容性普查', () => {

  test('2.1 修剪工具單擊剪最近邊實測 (DEF-06) - 單擊觸發 trimToClosest 剪除線段', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const res = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { PowerTrimTool } = await import('/src/viewport/tools/PowerTrimTool.ts');
      const tool = new PowerTrimTool();
      const line = {
        id: 'test-line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: false,
      };
      const entities = { [line.id]: line };
      return tool.trimToClosest({ x: 25, y: 0 }, entities as any, {});
    });

    expect(res.trimmed).toBe(true);
    expect(Object.keys(res.newEntities).length).toBe(0);
  });

  test('2.2 修剪後端點自動重合約束檢查 (Issue 4) - 兩線十字相交修剪後新端點未添加 COINCIDENT', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    // 注入兩條相交直線 (十字相交於 (25, 0))
    await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      useSketchStore.getState().addEntities([
        {
          id: 'h-line',
          type: 'LINE',
          start: { x: 0, y: 0 },
          end: { x: 50, y: 0 },
          isConstruction: false,
        },
        {
          id: 'v-line',
          type: 'LINE',
          start: { x: 25, y: -25 },
          end: { x: 25, y: 25 },
          isConstruction: false,
        },
      ]);
    });

    // 透過 PowerTrimTool 執行修剪 h-line 右半段 (25, 0) -> (50, 0)
    await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { PowerTrimTool } = await import('/src/viewport/tools/PowerTrimTool.ts');
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      const tool = new PowerTrimTool();
      const state = useSketchStore.getState();
      tool.startStroke({ x: 35, y: -5 });
      const res = tool.appendStroke({ x: 35, y: 5 }, state.entities, state.constraints);
      if (res.trimmed) {
        useSketchStore.setState({ entities: res.newEntities, constraints: res.newConstraints });
      }
      tool.endStroke();
    });

    const store = await getSketchStore(page);
    const constraints = Object.values(store.constraints);

    // 實證 Issue 4: 修剪後新端點與交接線自動生成 COINCIDENT 約束 (DEF-05 修復)
    const hasCoincidentAtIntersection = constraints.some(
      (c: any) => c.type === 'COINCIDENT' || c.type === 'POINT_ON_CURVE'
    );

    expect(hasCoincidentAtIntersection).toBe(true);
  });

  test('2.3 圓形 (Circle) 修剪轉圓弧 (Arc) 相容性普查', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    // 注入一整圓及兩條相交垂直線 (切割圓形)
    await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      useSketchStore.getState().addEntities([
        {
          id: 'test-circle',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 20,
          isConstruction: false,
        },
        {
          id: 'cut-line',
          type: 'LINE',
          start: { x: -30, y: 0 },
          end: { x: 30, y: 0 },
          isConstruction: false,
        },
      ]);
    });

    // 模擬 Trim 劃過圓形上半部
    const trimResult = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { PowerTrimTool } = await import('/src/viewport/tools/PowerTrimTool.ts');
      // @ts-expect-error dynamic import
      const { useSketchStore } = await import('/src/store/useSketchStore.ts');
      const tool = new PowerTrimTool();
      const state = useSketchStore.getState();
      tool.startStroke({ x: 0, y: 15 });
      const res = tool.appendStroke({ x: 0, y: 25 }, state.entities, state.constraints);
      return res;
    });

    // 檢查整圓是否成功轉為 ARC
    const entities = Object.values(trimResult.newEntities ?? {});
    const circleRemaining = entities.filter((e: any) => e.type === 'CIRCLE').length;
    const arcCreated = entities.filter((e: any) => e.type === 'ARC').length;

    expect(trimResult.trimmed).toBe(true);
    expect(circleRemaining).toBe(0);
    expect(arcCreated).toBeGreaterThanOrEqual(1);
  });

  test('2.4 延伸 (Extend) 功能在 Ribbon 介面曝光審計 (Issue 6)', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const header = page.locator('header');
    
    // 直接檢查 Ribbon 是否有「延伸」或「Extend」的獨立可見按鈕
    const extendDirectBtn = header.getByRole('button', { name: '延伸', exact: false });
    const isDirectlyVisible = await extendDirectBtn.isVisible().catch(() => false);

    // 實證 Issue 6: 延伸邊線已在 Ribbon 第一層直覺可見 (DEF-07 修復)
    expect(isDirectlyVisible).toBe(true);
  });

  test('2.5 延伸 (Extend) 直線至圓弧/直線實戰審計', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    // 注入兩條垂直不相交的線段 (L1 朝向 L2)
    const extendRes = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { ExtendSplitTool } = await import('/src/viewport/tools/ExtendSplitTool.ts');
      const l1 = { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false };
      const l2 = { id: 'l2', type: 'LINE', start: { x: 30, y: -20 }, end: { x: 30, y: 20 }, isConstruction: false };
      const ents = { l1, l2 };
      const res = ExtendSplitTool.extendEntity('l1', { x: 19, y: 0 }, ents as any, {});
      return res;
    });

    // 驗證 Extend 是否能射線命中 L2 並延伸至 x=30
    expect(extendRes).not.toBeNull();
    expect((extendRes?.updatedEntity as any)?.end.x).toBeCloseTo(30, 2);
  });
});
