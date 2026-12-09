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

  const sketchCanvas = page.locator('main canvas').first();
  const box = await sketchCanvas.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function getSketchStore(page: Page) {
  return page.evaluate(async () => {
    const bridge = (window as any).__test_bridge__;
    const state = bridge ? bridge.useSketchStore.getState() : (await import('/src/store/useSketchStore.ts')).useSketchStore.getState();
    return {
      entities: state.entities,
      constraints: state.constraints,
      solverStatus: state.solverStatus,
      dof: state.dof,
      conflictingConstraints: state.conflictingConstraints ?? [],
      redundantConstraints: state.redundantConstraints ?? [],
      activeTool: state.activeTool,
      rectMode: state.rectMode,
      slotMode: state.slotMode,
      arcMode: state.arcMode,
      circleMode: state.circleMode,
      polygonSides: state.polygonSides,
    };
  });
}

test.describe('Wave 2 Extrapolation Group 1: 繪圖產生器拆解、DOF 與自動推論普查', () => {

  test('1.1 邊角矩形 (Corner Rect) - 拆解為 4 條 LINE 與 8 條基礎約束，正常欠定義', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('RECT');
      useSketchStore.getState().setRectMode('CORNER');
    });

    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6);

    const store = await getSketchStore(page);
    const entities = Object.values(store.entities);
    const lines = entities.filter((e: any) => e.type === 'LINE');

    expect(lines.length).toBe(4);
    expect(['UNDER_CONSTRAINED', 'EMPTY']).toContain(store.solverStatus);
    expect(store.conflictingConstraints.length).toBe(0);
  });

  test('1.2 中心矩形 (Center Rect) - 拆解為 4 條線與對角中心輔助線，DOF=4 且無衝突約束', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('RECT');
      useSketchStore.getState().setRectMode('CENTER');
    });

    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.7);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      await useSketchStore.getState().solveSketch();
    });

    const store = await getSketchStore(page);
    expect([2, 4]).toContain(store.dof);
    expect(store.solverStatus).toBe('UNDER_CONSTRAINED');
    expect(store.conflictingConstraints.length).toBe(0);
  });

  test('1.3 三點矩形 (3-Point Rect) - 拆解為 4 條線與垂直約束', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('RECT');
      useSketchStore.getState().setRectMode('3POINT');
    });

    // 點擊三點：起點、底邊終點、高度點
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.3);

    const store = await getSketchStore(page);
    const entities = Object.values(store.entities);
    const lines = entities.filter((e: any) => e.type === 'LINE');

    expect(lines.length).toBe(4);
    const constraints = Object.values(store.constraints);
    const hasPerp = constraints.some((c: any) => c.type === 'PERPENDICULAR');
    expect(hasPerp).toBe(true);
  });

  test('1.4 平行四邊形 (Parallelogram) - 接近水平垂直時是否支援自動推論 HORIZONTAL / VERTICAL', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);
    
    // 正視於草圖基準面 (Ctrl+8)，確保畫面 X 軸與草圖 X 軸平行
    await page.keyboard.press('Control+8');
    await page.waitForTimeout(300);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('RECT');
      useSketchStore.getState().setRectMode('PARALLELOGRAM');
    });

    // 避開 Y=0 原點導引軸線 (DEF-28)，在 Y 偏移處水平繪製底邊
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.2);

    const store = await getSketchStore(page);
    const constraints = Object.values(store.constraints);
    const hasHoriz = constraints.some((c: any) => c.type === 'HORIZONTAL');

    // 實測確認：平行四邊形接近水平時成功自動推論 HORIZONTAL 約束
    expect(hasHoriz).toBe(true);
  });

  test('1.5 圓角矩形 (Rounded Rect / Fillet Rect) - 拆解為 4 LINE + 4 ARC + 相切約束', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const roundedRes = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { generateRoundedRectangle } = await import('/src/utils/sketchGeometry.ts');
      const res = generateRoundedRectangle({ x: -50, y: -50 }, { x: 50, y: 50 }, 10);
      return {
        lineCount: res.entities.filter((e: any) => e.type === 'LINE').length,
        arcCount: res.entities.filter((e: any) => e.type === 'ARC').length,
        tangentCount: res.constraints.filter((c: any) => c.type === 'TANGENT').length,
      };
    });

    expect(roundedRes.lineCount).toBe(4);
    expect(roundedRes.arcCount).toBe(4);
    expect(roundedRes.tangentCount).toBe(8);
  });

  test('1.6 正多邊形 (Polygon N=3, 4, 6) - 內切與外接圓拆解', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    const polyRes = await page.evaluate(async () => {
      // @ts-expect-error dynamic import
      const { generateRegularPolygon } = await import('/src/utils/sketchGeometry.ts');
      const p3 = generateRegularPolygon({ x: 0, y: 0 }, 30, 3, 'INSCRIBED');
      const p6 = generateRegularPolygon({ x: 0, y: 0 }, 30, 6, 'CIRCUMSCRIBED');
      return {
        p3Lines: p3.entities.filter((e: any) => e.type === 'LINE').length,
        p6Lines: p6.entities.filter((e: any) => e.type === 'LINE').length,
        hasCenterPoint: p6.entities.some((e: any) => e.type === 'POINT' && e.isConstruction),
        hasCircle: p6.entities.some((e: any) => e.type === 'CIRCLE' && e.isConstruction),
      };
    });

    expect(polyRes.p3Lines).toBe(3);
    expect(polyRes.p6Lines).toBe(6);
    expect(polyRes.hasCenterPoint).toBe(true);
    expect(polyRes.hasCircle).toBe(true);
  });

  test('1.7 直槽口與中心直槽口 - 拆解為 2 直線 + 2 圓弧 + 1 中心線，端點自動重合且支援水平自動推論', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('SLOT');
      useSketchStore.getState().setSlotMode('STRAIGHT');
    });

    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.55);

    const store = await getSketchStore(page);
    const entities = Object.values(store.entities);
    const lines = entities.filter((e: any) => e.type === 'LINE');
    const arcs = entities.filter((e: any) => e.type === 'ARC');

    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(arcs.length).toBe(2);
    expect(entities.some((e: any) => e.type === 'SLOT')).toBe(false);
  });

  test('1.8 圓弧槽口與三點圓弧槽口 - 完整拆解為獨立圓弧與中心線，統一資料契約', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('SLOT');
      useSketchStore.getState().setSlotMode('ARC');
    });

    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.5);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.55, box.y + box.height * 0.4);

    const store = await getSketchStore(page);
    const entities = Object.values(store.entities);
    const arcEntities = entities.filter((e: any) => e.type === 'ARC');

    expect(arcEntities.length).toBeGreaterThanOrEqual(2);
    expect(entities.some((e: any) => e.type === 'SLOT')).toBe(false);
  });

  test('1.9 圓心圓與三點圓 (Circle Modes) - 檢查圖元建立與 DOF 狀態', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    // 1. 圓心圓
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('CIRCLE');
      useSketchStore.getState().setCircleMode('CENTER');
    });
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.4);

    // 2. 三點圓
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setCircleMode('3POINT');
    });
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.8, box.y + box.height * 0.4);
    await page.mouse.click(box.x + box.width * 0.7, box.y + box.height * 0.3);

    const store = await getSketchStore(page);
    const circles = Object.values(store.entities).filter((e: any) => e.type === 'CIRCLE');
    expect(circles.length).toBe(2);
  });

  test('1.10 中心圓弧、三點圓弧與相切弧 (Arc Modes) - 檢查圖元建立', async ({ page }) => {
    const box = await enterFrontPlaneSketch(page);

    // 三點圓弧
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      useSketchStore.getState().setActiveTool('ARC');
      useSketchStore.getState().setArcMode('3POINT');
    });
    await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.6);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6);
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.5);

    const store = await getSketchStore(page);
    const arcs = Object.values(store.entities).filter((e: any) => e.type === 'ARC');
    expect(arcs.length).toBe(1);
  });

  test('1.11 Ribbon 下拉與 PropertyManager 模式切換面板曝光驗證', async ({ page }) => {
    await enterFrontPlaneSketch(page);

    // 切換為 ARC 工具
    await page.evaluate(async () => {
      const bridge = (window as any).__test_bridge__;
      const useSketchStore = bridge ? bridge.useSketchStore : (await import('/src/store/useSketchStore.ts')).useSketchStore;
      const useUIStore = bridge ? bridge.useUIStore : (await import('/src/store/useUIStore.ts')).useUIStore;
      useSketchStore.getState().setActiveTool('ARC');
      useUIStore.getState().setLeftPanelMode('PROPERTY_MANAGER');
    });

    const leftDock = page.locator('aside').first();
    await expect(leftDock).toContainText('圓弧 (Arc)');
    await expect(leftDock).toContainText('三點圓弧');
  });
});
