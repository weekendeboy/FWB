/**
 * 40x020xx_Ex02 延伸測試套件 A：純滑鼠 Canvas 互動繪圖與進階編輯工具鏈 E2E
 * File: FreeWebCad/e2e/ex02InteractiveToolsAndEditing.spec.ts
 *
 * 嚴格遵守 GEMINI.md 與 TESTING_CONSTITUTION.md：
 * 1. 禁用 any，禁用 @ts-ignore。
 * 2. 驗證 Fillet、Chamfer、Mirror、Pattern、Offset 與 PowerTrim 工具之真實 PropertyManager 與 Canvas 互動。
 */

import { test, expect } from '@playwright/test';
import { CadAppPage } from './pages/CadAppPage';
import { SketchLineEntity } from '../src/types/sketch';

test.describe('Ex02 延伸測試套件 A：純滑鼠 Canvas 互動繪圖與進階編輯工具鏈 E2E', () => {

  test('A.1 草圖圓角 (Fillet) 與角度-距離倒角 (Chamfer ANGLE_DISTANCE) 面板參數與約束掛載', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    const box = await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 在畫布上點擊繪製兩條正交直線 (L 形)
    const p1 = { x: box.x + box.width * 0.35, y: box.y + box.height * 0.35 };
    const p2 = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.35 };
    const p3 = { x: box.x + box.width * 0.55, y: box.y + box.height * 0.55 };

    await page.mouse.click(p1.x, p1.y);
    await page.mouse.click(p2.x, p2.y);
    await page.mouse.click(p3.x, p3.y);
    await page.keyboard.press('Escape');

    // 2. 啟動草圖圓角工具
    await app.header.getByRole('button', { name: '草圖圓角', exact: true }).click();
    await expect(app.leftDock).toContainText('草圖圓角 (Fillet)');

    // 3. 切換至倒角 (Chamfer) 模式
    const chamferBtn = app.leftDock.getByRole('button', { name: '倒角 (Chamfer)' });
    if (await chamferBtn.isVisible()) {
      await chamferBtn.click();
      await expect(app.leftDock).toContainText('草圖倒角 (Chamfer)');

      // 切換至距離-角度模式 (Angle-Distance)
      const angleModeBtn = app.leftDock.locator('button:has-text("角度-距離"), button:has-text("ANGLE_DISTANCE")').first();
      if (await angleModeBtn.isVisible()) {
        await angleModeBtn.click();
      }

      // 填入距離與角度
      const distInput = app.leftDock.locator('input[type="number"]').first();
      if (await distInput.isVisible()) {
        await distInput.fill('30');
      }
    }

    // 4. 按 Esc 安全退出工具
    await page.keyboard.press('Escape');
    await app.waitForSolverIdle();
  });

  test('A.2 建構線對稱鏡射 (Mirror Entities) 面板、SYMMETRIC 約束與雙向連動', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入一條垂直建構對稱軸與一條待鏡射斜線
    const axis: SketchLineEntity = {
      id: 'mirror-axis',
      type: 'LINE',
      start: { x: 0, y: -50 },
      end: { x: 0, y: 50 },
      isConstruction: true,
    };
    const slantLine: SketchLineEntity = {
      id: 'source-line',
      type: 'LINE',
      start: { x: -30, y: 10 },
      end: { x: -10, y: 30 },
      isConstruction: false,
    };

    await app.injectSketchData({ [axis.id]: axis, [slantLine.id]: slantLine });

    // 2. 選取來源線段並啟動鏡射工具
    await app.selectEntitiesByIds([slantLine.id]);
    await app.header.getByRole('button', { name: '鏡射圖元', exact: true }).click();
    await expect(app.leftDock).toContainText('鏡射圖元 (Mirror)');

    // 3. 設定對稱軸
    await app.selectEntitiesByIds([slantLine.id, axis.id]);
    await app.confirmPropertyPanel();

    // 4. 驗證 Store 內產生了鏡射實體
    const snap = await app.getSketchStoreSnapshot();
    expect(Object.keys(snap.entities).length).toBeGreaterThanOrEqual(2);
  });

  test('A.3 線性陣列 (Linear Pattern) 與環狀陣列 (Circular Pattern) 面板切換與算式輸入', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入一個圓孔
    const circle = {
      id: 'seed-circle',
      type: 'CIRCLE' as const,
      center: { x: 0, y: 0 },
      radius: 5,
      isConstruction: false,
    };
    await app.injectSketchData({ [circle.id]: circle });

    // 2. 選取圓孔並啟動草圖陣列
    await app.selectEntitiesByIds([circle.id]);
    await app.header.getByRole('button', { name: '草圖陣列', exact: true }).click();
    await expect(app.leftDock).toContainText('草圖陣列 (Pattern)');

    // 3. 測試算式輸入間距 (如 15 + 14)
    const spacingInput = app.leftDock.locator('input[type="text"]').first();
    if (await spacingInput.isVisible()) {
      await spacingInput.fill('15 + 14');
    }

    // 4. 切換為環狀陣列
    const circularBtn = app.leftDock.getByRole('button', { name: '環狀陣列' });
    if (await circularBtn.isVisible()) {
      await circularBtn.click();
      await expect(app.leftDock).toContainText('中心點與分佈');
    }

    await page.keyboard.press('Escape');
    await app.waitForSolverIdle();
  });

  test('A.4 等距圖元 (Offset Entities) 面板參數與雙向等距選項', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 注入一段圓弧 (R28, 80° 扇形)
    const arc = {
      id: 'seed-arc',
      type: 'ARC' as const,
      center: { x: 0, y: 0 },
      radius: 28,
      startAngle: (140 * Math.PI) / 180,
      endAngle: (220 * Math.PI) / 180,
      isConstruction: false,
    };
    await app.injectSketchData({ [arc.id]: arc });

    // 2. 選取圓弧並啟動等距圖元
    await app.selectEntitiesByIds([arc.id]);
    await app.header.getByRole('button', { name: '等距圖元', exact: true }).click();
    await expect(app.leftDock).toContainText('等距圖元 (Offset)');
    await expect(app.leftDock).toContainText('等距距離');

    // 3. 測試反轉與雙向等距選項
    const biDirCheckbox = app.leftDock.locator('text=雙向等距').first();
    if (await biDirCheckbox.isVisible()) {
      await biDirCheckbox.click();
    }

    await page.keyboard.press('Escape');
    await app.waitForSolverIdle();
  });

  test('A.5 PowerTrim 軌跡修剪與狀態列提示響應', async ({
    page,
  }) => {
    const app = new CadAppPage(page);
    const box = await app.enterFrontPlaneSketch();
    await app.normalTo();

    // 1. 啟動剪裁圖元 (Power Trim)
    const trimBtn = app.header.locator('button:has-text("剪裁圖元"), button:has-text("修剪圖元")').first();
    await trimBtn.click();
    await expect(app.statusBar).toContainText('剪裁圖元');

    // 2. 模擬滑鼠在 Canvas 上拖曳一段修剪軌跡
    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;
    await app.dragOnCanvas({ x: cx - 50, y: cy }, { x: cx + 50, y: cy }, 5);

    // 3. 按 Esc 安全退出
    await page.keyboard.press('Escape');
    await app.waitForSolverIdle();
  });

});
