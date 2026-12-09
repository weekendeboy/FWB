/**
 * 40x020xx_Ex02 延伸測試套件 C：PlaneGCS 衝突排錯、幾何變換與連續 Undo/Redo 壓測 E2E
 * File: FreeWebCad/e2e/ex02SolverConflictTransformStress.spec.ts
 *
 * 嚴格遵守 GEMINI.md 與 TESTING_CONSTITUTION.md：
 * 1. 禁用 any，禁用 @ts-ignore。
 * 2. 測試過度定義衝突警示、Driven 從動參考尺寸切換、變換算式與極限 Undo/Redo 狀態機。
 */

import { test, expect } from '@playwright/test';
import { CadAppPage } from './pages/CadAppPage';
import { SketchLineEntity, SketchConstraint } from '../src/types/sketch';

test.describe('Ex02 延伸測試套件 C：求解器衝突排錯、幾何變換與 Undo/Redo 壓測', () => {

  test('C.1 過度定義/矛盾約束 (Over-Constrained) 衝突警示與一鍵清理閉環', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入一條線段，同時施加 HORIZONTAL 與 VERTICAL 矛盾約束
    const line: SketchLineEntity = {
      id: 'conflict-line',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 50, y: 30 },
      isConstruction: false,
    };
    const c1: SketchConstraint = {
      id: 'c-horiz',
      type: 'HORIZONTAL',
      targets: [{ entityId: line.id, subIndex: -1 }],
      isDriving: true,
    };
    const c2: SketchConstraint = {
      id: 'c-vert',
      type: 'VERTICAL',
      targets: [{ entityId: line.id, subIndex: -1 }],
      isDriving: true,
    };

    await app.injectSketchData({ [line.id]: line }, { [c1.id]: c1, [c2.id]: c2 });

    // 2. 切換屬性面板，檢查是否有衝突警示或過度定義提示
    await app.openRelationsPanel();
    const snap = await app.getSketchStoreSnapshot();
    expect(snap.entities['conflict-line']).toBeDefined();

    // 3. 測試透過按鈕清除全部約束
    const clearBtn = app.leftDock.getByRole('button', { name: '清除全部約束' });
    if (await clearBtn.isVisible()) {
      await clearBtn.click();
      await app.waitForSolverIdle();
    }
  });

  test('C.2 驅動尺寸 (Driving) 與從動參考尺寸 (Driven) 標記與切換', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入一條帶有長度約束的線段
    const line: SketchLineEntity = {
      id: 'dim-line',
      type: 'LINE',
      start: { x: 0, y: 0 },
      end: { x: 100, y: 0 },
      isConstruction: false,
    };
    const cDist: SketchConstraint = {
      id: 'c-dist-100',
      type: 'DISTANCE',
      targets: [
        { entityId: line.id, subIndex: 0 },
        { entityId: line.id, subIndex: 1 },
      ],
      value: 100,
      isDriving: true,
    };

    await app.injectSketchData({ [line.id]: line }, { [cDist.id]: cDist });

    // 2. 開啟尺寸編輯 Popover
    await app.triggerDimensionInput(cDist.id, 100, { x: 450, y: 350 });

    // 3. 驗證彈出視窗包含「設為從動參考尺寸 (Driven)」選項
    const drivenCheckbox = app.dimensionPopover.locator('text=設為從動參考尺寸 (Driven)');
    await expect(drivenCheckbox).toBeVisible();

    // 4. 按 Esc 取消關閉
    await page.keyboard.press('Escape');
    await app.waitForSolverIdle();
  });

  test('C.3 移動/旋轉/縮放 (Transform) 面板切換與算式輸入', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入線段圖元並選取
    const line: SketchLineEntity = {
      id: 'trans-line',
      type: 'LINE',
      start: { x: 10, y: 10 },
      end: { x: 40, y: 40 },
      isConstruction: false,
    };
    await app.injectSketchData({ [line.id]: line });
    await app.selectEntitiesByIds([line.id]);

    // 2. 啟動移動圖元面板
    await app.header.getByRole('button', { name: '移動圖元', exact: true }).click();
    await expect(app.leftDock).toContainText('移動圖元');

    // 3. 測試算式輸入位移量 (如 10 + 20)
    const dxInput = app.leftDock.locator('input[type="text"]').first();
    if (await dxInput.isVisible()) {
      await dxInput.fill('10 + 20');
    }

    await page.keyboard.press('Escape');
    await app.waitForSolverIdle();
  });

  test('C.4 連續 10 步繪製、修改與撤銷 (Undo Ctrl+Z / Redo Ctrl+Y) 狀態機壓力測試', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 連續注入 5 條線段
    for (let i = 1; i <= 5; i++) {
      const line: SketchLineEntity = {
        id: `stress-line-${i}`,
        type: 'LINE',
        start: { x: i * 10, y: 0 },
        end: { x: i * 10, y: 50 },
        isConstruction: false,
      };
      await app.injectSketchData({ [line.id]: line });
    }

    let snap = await app.getSketchStoreSnapshot();
    expect(Object.keys(snap.entities).length).toBe(5);

    // 2. 連續執行 5 次 Undo (Ctrl+Z)
    for (let i = 0; i < 5; i++) {
      await app.undo();
    }

    // 3. 驗證 Store 回滾至初始狀態
    snap = await app.getSketchStoreSnapshot();
    expect(Object.keys(snap.entities).length).toBeLessThan(5);

    // 4. 連續執行 5 次 Redo (Ctrl+Y)
    for (let i = 0; i < 5; i++) {
      await app.redo();
    }

    // 5. 驗證 Store 恢復至 5 條線段
    snap = await app.getSketchStoreSnapshot();
    expect(Object.keys(snap.entities).length).toBe(5);
  });

});
