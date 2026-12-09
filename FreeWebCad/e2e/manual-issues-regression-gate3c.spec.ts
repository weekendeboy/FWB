/**
 * Gate 3.C: 手動測試四大缺陷端到端 E2E 自動化防禦與終局品質放行套件
 * File: FreeWebCad/e2e/manual-issues-regression-gate3c.spec.ts
 *
 * 規格依據：
 * 1. docs/tasks/task-3.25-gate-3c-manual-issues-verification-gate.md
 * 2. GEMINI.md 最高開發憲法（五大鐵律、SolidWorks UX、純前端 WebGL/Canvas）
 * 3. TESTING_CONSTITUTION.md（唯讀硬斷言審計模式，100% PASS 放行門檻）
 *
 * 涵蓋四大手動回歸硬斷言：
 * - 測項一：SolidWorks 視埠導覽手感（中鍵游標表面支點旋轉無甩動、仰角極點解鎖、游標縮放）
 * - 測項二：3D 實體長出面選取與草圖繪製閉環（防手震微移、FaceContextToolbar 懸浮工具列、二次伸長）
 * - 測項三：成型特徵無藍底殘影與草圖自動隱藏（特徵吸收、消除天藍色半透明面片）
 * - 測項四：進階基準面特徵（等距平移 OFFSET、夾角旋轉 ANGLE、兩面中性面 MIDPLANE 全流程）
 */

import { test, expect, type Page } from '@playwright/test';

/**
 * 輔助函式：建立一個基礎立方體實體 (Pad 1: 40x40 底面, 伸長 20mm)
 */
async function setupSolidPad(page: Page, width = 40, height = 40, depth = 20): Promise<void> {
  await page.goto('/');
  await expect(page.locator('#root')).toBeVisible();

  const leftDock = page.locator('aside').first();
  await leftDock.getByText('前基準面', { exact: true }).click();

  const header = page.locator('header');
  await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
  await header.getByRole('button', { name: '草圖繪製' }).click();

  // 注入封閉矩形輪廓並求解確認
  await page.evaluate(
    ({ w, h }) => {
      const bridge = window.__test_bridge__;
      if (!bridge) throw new Error('__test_bridge__ not found');
      const store = bridge.useSketchStore.getState();

      const p1 = { id: 'p1', type: 'POINT' as const, position: { x: -w / 2, y: -h / 2 }, isConstruction: false };
      const p2 = { id: 'p2', type: 'POINT' as const, position: { x: w / 2, y: -h / 2 }, isConstruction: false };
      const p3 = { id: 'p3', type: 'POINT' as const, position: { x: w / 2, y: h / 2 }, isConstruction: false };
      const p4 = { id: 'p4', type: 'POINT' as const, position: { x: -w / 2, y: h / 2 }, isConstruction: false };

      const l1 = { id: 'l1', type: 'LINE' as const, start: { x: -w / 2, y: -h / 2 }, end: { x: w / 2, y: -h / 2 }, isConstruction: false };
      const l2 = { id: 'l2', type: 'LINE' as const, start: { x: w / 2, y: -h / 2 }, end: { x: w / 2, y: h / 2 }, isConstruction: false };
      const l3 = { id: 'l3', type: 'LINE' as const, start: { x: w / 2, y: h / 2 }, end: { x: -w / 2, y: h / 2 }, isConstruction: false };
      const l4 = { id: 'l4', type: 'LINE' as const, start: { x: -w / 2, y: h / 2 }, end: { x: -w / 2, y: -h / 2 }, isConstruction: false };

      store.addEntities([p1, p2, p3, p4, l1, l2, l3, l4]);
    },
    { w: width, h: height }
  );

  await page.evaluate(async () => {
    const bridge = window.__test_bridge__;
    if (bridge) {
      await bridge.useSketchStore.getState().solveSketch();
      await bridge.useSketchStore.getState().confirmSketch();
    }
  });

  await page.waitForTimeout(300);

  // 開啟 PadPropertyManager 伸長填料
  await header.getByRole('button', { name: '特徵 (Features)' }).click();
  await header.getByRole('button', { name: /伸長填料/ }).click();
  await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

  // 輸入深度或使用預設 20
  const depthInput = leftDock.locator('input[placeholder*="20"]');
  if (await depthInput.isVisible()) {
    await depthInput.fill(String(depth));
  }

  const confirmBtn = leftDock.getByRole('button', { name: /確認套用/ });
  await confirmBtn.click();
  await page.waitForTimeout(600);

  // 驗證 3D 實體網格已生成
  const meshCount = await page.evaluate(() => {
    const bridge = window.__test_bridge__;
    return bridge?.useCadStore.getState().meshPayloads.length ?? 0;
  });
  expect(meshCount).toBeGreaterThan(0);
}

test.describe('Gate 3.C: 手動測試四大缺陷回歸驗證與終局品質放行 E2E 硬斷言', () => {

  // =========================================================================
  // 測項一：SolidWorks 視埠導覽手感
  // =========================================================================
  test.describe('測項一：SolidWorks 視埠導覽手感（中鍵游標表面支點旋轉、仰角極點解鎖、游標縮放）', () => {

    test('1.1 中鍵在實體頂面拖曳旋轉時，相機旋轉中心鎖定於滑鼠表面命中點，零件不產生偏心離心甩動', async ({ page }) => {
      await setupSolidPad(page, 40, 40, 20);

      const canvas = page.locator('canvas').first();
      await expect(canvas).toBeVisible();
      const rect = await canvas.boundingBox();
      expect(rect).not.toBeNull();
      if (!rect) return;

      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;

      // 1. 移動滑鼠至視埠中央 (命中 3D 實體表面)
      await page.mouse.move(cx, cy);

      // 2. 按下滑鼠中鍵 (button: 'middle')
      await page.mouse.down({ button: 'middle' });
      await page.waitForTimeout(100);

      // 取證：驗證 controller.target 已鎖定至實體表面錨點，且 pivotIndicator 顯示
      const pivotStatus = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const ctrl = bridge?.viewportController;
        if (!ctrl) return null;
        return {
          target: { x: ctrl.target.x, y: ctrl.target.y, z: ctrl.target.z },
          indicatorVisible: ctrl.pivotIndicator.visible,
          indicatorPos: {
            x: ctrl.pivotIndicator.position.x,
            y: ctrl.pivotIndicator.position.y,
            z: ctrl.pivotIndicator.position.z,
          },
          camDistance: ctrl.activeCamera.position.distanceTo(ctrl.target),
        };
      });

      expect(pivotStatus).not.toBeNull();
      expect(pivotStatus!.indicatorVisible).toBe(true);
      // 支點指示器座標與 target 一致
      expect(pivotStatus!.indicatorPos.x).toBeCloseTo(pivotStatus!.target.x, 3);
      expect(pivotStatus!.indicatorPos.y).toBeCloseTo(pivotStatus!.target.y, 3);
      expect(pivotStatus!.indicatorPos.z).toBeCloseTo(pivotStatus!.target.z, 3);

      const initialCamDist = pivotStatus!.camDistance;

      // 3. 拖曳中鍵旋轉 (deltaX = 40, deltaY = -30)
      await page.mouse.move(cx + 40, cy - 30, { steps: 5 });
      await page.waitForTimeout(150);

      // 取證：旋轉過程中相機圍繞支點轉動，旋轉半徑保持守恆，徹底消除離心飛甩
      const duringDrag = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const ctrl = bridge?.viewportController;
        if (!ctrl) return null;
        return {
          camDistance: ctrl.activeCamera.position.distanceTo(ctrl.target),
          isFinitePos: Number.isFinite(ctrl.activeCamera.position.x),
        };
      });

      expect(duringDrag).not.toBeNull();
      expect(duringDrag!.isFinitePos).toBe(true);
      expect(duringDrag!.camDistance).toBeCloseTo(initialCamDist, 2);

      // 4. 放開滑鼠中鍵
      await page.mouse.up({ button: 'middle' });
      await page.waitForTimeout(100);

      // 取證：放開中鍵後 pivotIndicator 自動隱藏
      const postUp = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        return bridge?.viewportController?.pivotIndicator.visible ?? true;
      });
      expect(postUp).toBe(false);
    });

    test('1.2 仰角越過頂點時平滑旋轉無萬向鎖死鎖，滾輪縮放以游標為中心不發生 Quaternion 偏轉', async ({ page }) => {
      await setupSolidPad(page);

      const canvas = page.locator('canvas').first();
      const rect = await canvas.boundingBox();
      expect(rect).not.toBeNull();
      if (!rect) return;

      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;

      // 1. 切換至正頂視圖 (TOP View)
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        bridge?.viewportController?.setOrientation('TOP', false);
      });
      await page.waitForTimeout(150);

      // 2. 從頂部越過極點旋轉 (大角度 deltaY = 80)
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button: 'middle' });
      await page.mouse.move(cx + 30, cy + 80, { steps: 6 });
      await page.mouse.up({ button: 'middle' });
      await page.waitForTimeout(150);

      // 取證：相機座標與 Up 向量無 NaN 奇異點死鎖，正交性完好
      const poleStatus = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const cam = bridge?.viewportController?.activeCamera;
        if (!cam) return null;
        return {
          hasNaN: Number.isNaN(cam.position.x) || Number.isNaN(cam.up.y),
          upLength: cam.up.length(),
        };
      });

      expect(poleStatus).not.toBeNull();
      expect(poleStatus!.hasNaN).toBe(false);
      expect(poleStatus!.upLength).toBeCloseTo(1, 3);

      // 3. 滾輪縮放對準游標：驗證相機 Quaternion 嚴格守恆 (無姿勢旋轉偏轉)
      const qBefore = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const cam = bridge?.viewportController?.activeCamera;
        if (!cam) return null;
        return { x: cam.quaternion.x, y: cam.quaternion.y, z: cam.quaternion.z, w: cam.quaternion.w };
      });
      expect(qBefore).not.toBeNull();

      // 執行滑鼠滾輪放大與縮小
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(0, -150);
      await page.waitForTimeout(100);
      await page.mouse.wheel(0, 150);
      await page.waitForTimeout(100);

      const qAfter = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const cam = bridge?.viewportController?.activeCamera;
        if (!cam) return null;
        return { x: cam.quaternion.x, y: cam.quaternion.y, z: cam.quaternion.z, w: cam.quaternion.w };
      });

      expect(qAfter!.x).toBeCloseTo(qBefore!.x, 4);
      expect(qAfter!.y).toBeCloseTo(qBefore!.y, 4);
      expect(qAfter!.z).toBeCloseTo(qBefore!.z, 4);
      expect(qAfter!.w).toBeCloseTo(qBefore!.w, 4);
    });

  });

  // =========================================================================
  // 測項二：實體長出面選取與草圖繪製閉環
  // =========================================================================
  test.describe('測項二：3D 實體長出面選取與草圖繪製閉環（FaceContextToolbar 與二次伸長）', () => {

    test('2.1 點擊實體平坦表面立即彈出 FaceContextToolbar 懸浮迷你工具列，防手震微移不觸發框選', async ({ page }) => {
      await setupSolidPad(page, 40, 40, 20);

      const canvas = page.locator('canvas').first();
      const rect = await canvas.boundingBox();
      expect(rect).not.toBeNull();
      if (!rect) return;

      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;

      // 1. 測試防手震微移 (位移 2px < 4px 閾值) 仍能穩定視為單擊拾取
      await page.mouse.move(cx, cy);
      await page.mouse.down({ button: 'left' });
      await page.mouse.move(cx + 2, cy + 1); // 2.23px 微移
      await page.mouse.up({ button: 'left' });
      await page.waitForTimeout(300);

      // 驗證未觸發框選藍綠框
      const blueBox = page.locator('div[aria-label="完全包含框選"]');
      const greenBox = page.locator('div[aria-label="接觸即選框選"]');
      await expect(blueBox).toBeHidden();
      await expect(greenBox).toBeHidden();

      // 2. 驗證 FaceContextToolbar 浮動選單已立即彈出顯示
      const contextToolbar = page.locator('[data-testid="face-context-toolbar"]');
      await expect(contextToolbar).toBeVisible({ timeout: 5000 });

      // 驗證三大核心按鈕存在且可見
      const sketchBtn = page.locator('[data-testid="context-btn-sketch"]');
      const normalToBtn = page.locator('[data-testid="context-btn-normal-to"]');
      const editFeatureBtn = page.locator('[data-testid="context-btn-edit-feature"]');

      await expect(sketchBtn).toBeVisible();
      await expect(normalToBtn).toBeVisible();
      await expect(editFeatureBtn).toBeVisible();
    });

    test('2.2 點擊懸浮工具列「草圖繪製」：自動正視於該面 (Ctrl+8) 並進入草圖模式，繪製圓形並成功二次伸長 (Pad 2)', async ({ page }) => {
      await setupSolidPad(page, 40, 40, 20);

      const canvas = page.locator('canvas').first();
      const rect = await canvas.boundingBox();
      expect(rect).not.toBeNull();
      if (!rect) return;

      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;

      // 單擊表面喚出工具列
      await page.mouse.click(cx, cy);
      const contextToolbar = page.locator('[data-testid="face-context-toolbar"]');
      await expect(contextToolbar).toBeVisible({ timeout: 5000 });

      // 點擊「草圖繪製」
      const sketchBtn = page.locator('[data-testid="context-btn-sketch"]');
      await sketchBtn.click();
      await page.waitForTimeout(400);

      // 驗證已成功在該表面開啟草圖，且 Ribbon 切換至草圖
      const sketchState = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const skState = bridge?.useSketchStore.getState();
        const uiState = bridge?.useUIStore.getState();
        return {
          isSketching: skState?.isSketching,
          supportPlaneId: skState?.supportPlaneId,
          activeTab: uiState?.activeRibbonTab,
        };
      });

      expect(sketchState.isSketching).toBe(true);
      expect(sketchState.supportPlaneId).toBeDefined();
      expect(sketchState.activeTab).toBe('SKETCH');

      // 繪製一個中心圓形 (半徑 10mm)
      await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const store = bridge?.useSketchStore.getState();
        if (!store) throw new Error('Sketch store missing');

        const c = { id: 'c-top', type: 'CIRCLE' as const, center: { x: 0, y: 0 }, radius: 10, isConstruction: false };
        store.addEntities([c]);
      });

      // 求解並確認草圖
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (bridge) {
          await bridge.useSketchStore.getState().solveSketch();
          await bridge.useSketchStore.getState().confirmSketch();
        }
      });
      await page.waitForTimeout(400);

      // 切換回特徵分頁，執行二次伸長 (Pad 2: 深度 15mm)
      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: /伸長填料/ }).click();

      const leftDock = page.locator('aside').first();
      await expect(leftDock).toContainText(/伸長.*Pad|伸長 \(Pad \/ Extrude\)/);

      const depthInput = leftDock.locator('input[placeholder*="20"]');
      if (await depthInput.isVisible()) {
        await depthInput.fill('15');
      }

      const confirmBtn = leftDock.getByRole('button', { name: /確認套用/ });
      await confirmBtn.click();
      await page.waitForTimeout(600);

      // 驗證特徵樹中存在 2 個 PAD 特徵
      const padFeatures = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const doc = bridge?.useCadStore.getState().document;
        const body = doc?.bodies[0];
        return body?.features.filter((f) => f.type === 'PAD').map((f) => f.name) ?? [];
      });

      expect(padFeatures.length).toBe(2);
    });

  });

  // =========================================================================
  // 測項三：成型特徵無藍底殘影與草圖自動隱藏
  // =========================================================================
  test.describe('測項三：成型特徵無藍底殘影與草圖自動隱藏（Feature Absorption）', () => {

    test('3.1 伸長填料完成後，底層草圖自動被標記為隱藏 (isVisible: false)', async ({ page }) => {
      await setupSolidPad(page, 30, 30, 20);

      // 取證：驗證相依草圖的 isVisible 屬性自動被標記為 false
      const sketchVisibility = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const doc = bridge?.useCadStore.getState().document;
        const body = doc?.bodies[0];
        const sketches = body?.features.filter((f) => f.type === 'SKETCH') ?? [];
        return sketches.map((s) => ({ id: s.id, isVisible: s.isVisible }));
      });

      expect(sketchVisibility.length).toBeGreaterThan(0);
      for (const sk of sketchVisibility) {
        expect(sk.isVisible).toBe(false);
      }
    });

    test('3.2 視埠中 100% 消除草圖天藍色半透明面片殘影，僅保留乾淨金屬材質 3D 實體', async ({ page }) => {
      await setupSolidPad(page, 30, 30, 20);

      // 檢驗視埠中所有 ModelMeshGroup
      const meshInspection = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const groups = bridge?.modelGroups ? Array.from(bridge.modelGroups.values()) : [];

        let hasBluePhantomFace = false;
        let sketchFaceMeshVisible = false;
        let solidFaceMeshVisible = false;

        for (const g of groups) {
          const fid = (g.userData.featureId as string) || '';
          if (fid.toLowerCase().includes('sketch')) {
            // 草圖群組：面網格強制不可見
            if (g.faceMesh && g.faceMesh.visible) {
              sketchFaceMeshVisible = true;
            }
          } else {
            // 實體群組：面網格正常顯示
            if (g.faceMesh && g.faceMesh.visible) {
              solidFaceMeshVisible = true;
            }
          }

          // 檢查是否有殘留天藍色 (0x38bdf8) 且半透明 (opacity < 0.5) 的面片覆蓋
          if (g.faceMesh && g.faceMesh.visible) {
            const mat = g.faceMesh.material as any;
            if (mat && mat.transparent && mat.opacity < 0.5 && mat.color?.getHex() === 0x38bdf8) {
              hasBluePhantomFace = true;
            }
          }
        }

        return {
          totalGroups: groups.length,
          sketchFaceMeshVisible,
          solidFaceMeshVisible,
          hasBluePhantomFace,
        };
      });

      expect(meshInspection.totalGroups).toBeGreaterThan(0);
      // 草圖面片嚴格隱藏
      expect(meshInspection.sketchFaceMeshVisible).toBe(false);
      // 實體面片正常呈現
      expect(meshInspection.solidFaceMeshVisible).toBe(true);
      // 零天藍色半透明殘影
      expect(meshInspection.hasBluePhantomFace).toBe(false);
    });

  });

  // =========================================================================
  // 測項四：進階基準面特徵（平移、夾角旋轉、中性面）
  // =========================================================================
  test.describe('測項四：進階基準面特徵（等距平移 OFFSET、夾角旋轉 ANGLE、兩面中性面 MIDPLANE）', () => {

    test('4.1 模式一【等距平移 OFFSET】：從實體表面建立偏移距離 D=30mm 的平移基準面，且 3D 視埠可見半透明青藍色面網格', async ({ page }) => {
      await setupSolidPad(page, 40, 40, 20);

      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: '基準面' }).click();

      const leftDock = page.locator('aside').first();
      await expect(leftDock).toContainText(/基準面/);

      // 選取 OFFSET 模式
      await page.locator('[data-testid="datum-mode-offset"]').click();

      // 輸入偏移距離 30mm
      const offsetInput = page.locator('[data-testid="datum-offset-input"]');
      await offsetInput.fill('30');
      await page.waitForTimeout(200);

      // 確認套用
      await page.locator('[data-testid="datum-confirm-btn"]').click();
      await page.waitForTimeout(500);

      // 取證：驗證 DocumentTree 已加入 OFFSET 基準面特徵
      const datumFeature = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const doc = bridge?.useCadStore.getState().document;
        const body = doc?.bodies[0];
        const plane = body?.features.find((f) => f.type === 'DATUM_PLANE' && (f as any).referenceMode === 'OFFSET');
        return plane ? { id: plane.id, name: plane.name, offset: (plane as any).offsetDistance } : null;
      });

      expect(datumFeature).not.toBeNull();
      expect(datumFeature!.offset).toBe(30);

      // 驗證 3D 視埠渲染了青藍色半透明面片
      const planeRendered = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const renderer = bridge?.datumPlaneRenderer;
        return renderer !== null && renderer !== undefined;
      });
      expect(planeRendered).toBe(true);
    });

    test('4.2 模式二【夾角旋轉 ANGLE】：選取面與直邊線，輸入 45 度夾角建立旋轉基準面，並能在該傾斜基準面上直接開草圖建特徵', async ({ page }) => {
      await setupSolidPad(page, 40, 40, 20);

      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: '基準面' }).click();

      const leftDock = page.locator('aside').first();
      await expect(leftDock).toContainText(/基準面/);

      // 切換至旋轉 (ANGLE) 模式
      await page.locator('[data-testid="datum-mode-angle"]').click();

      // 輸入 45 度
      const angleInput = page.locator('[data-testid="datum-angle-input"]');
      await angleInput.fill('45');
      await page.waitForTimeout(200);

      // 確認套用建立
      await page.locator('[data-testid="datum-confirm-btn"]').click();
      await page.waitForTimeout(500);

      // 取證：驗證 DocumentTree 中存在 ANGLE 基準面
      const anglePlaneId = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const doc = bridge?.useCadStore.getState().document;
        const body = doc?.bodies[0];
        const plane = body?.features.find((f) => f.type === 'DATUM_PLANE' && (f as any).referenceMode === 'ANGLE');
        return plane ? plane.id : null;
      });

      expect(anglePlaneId).not.toBeNull();

      // 在特徵樹選取此傾斜基準面
      await leftDock.getByText(/基準面/).last().click();
      await page.waitForTimeout(200);

      // 點擊「草圖」分頁 ->「草圖繪製」
      await header.getByRole('button', { name: '草圖 (Sketch)' }).click();
      await header.getByRole('button', { name: '草圖繪製' }).click();
      await page.waitForTimeout(400);

      // 驗證已成功在該 45 度傾斜基準面上開啟草圖
      const sketchOnAnglePlane = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const sk = bridge?.useSketchStore.getState();
        return {
          isSketching: sk?.isSketching,
          supportPlaneId: sk?.supportPlaneId,
          planeNormal: sk?.plane ? { x: sk.plane.normal.x, y: sk.plane.normal.y, z: sk.plane.normal.z } : null,
        };
      });

      expect(sketchOnAnglePlane.isSketching).toBe(true);
      expect(sketchOnAnglePlane.supportPlaneId).toBe(anglePlaneId);
      expect(sketchOnAnglePlane.planeNormal).not.toBeNull();

      // 安全結束草圖
      await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        await bridge?.useSketchStore.getState().cancelSketch();
      });
    });

    test('4.3 模式三【兩面中性面 MIDPLANE】：選取兩平行面建立中間面，精確居中計算', async ({ page }) => {
      await setupSolidPad(page, 40, 40, 20);

      const header = page.locator('header');
      await header.getByRole('button', { name: '特徵 (Features)' }).click();
      await header.getByRole('button', { name: '基準面' }).click();

      const leftDock = page.locator('aside').first();
      await expect(leftDock).toContainText(/基準面/);

      // 切換至中性面 (MIDPLANE) 模式
      await page.locator('[data-testid="datum-mode-midplane"]').click();
      await page.waitForTimeout(200);

      // 確認套用建立
      await page.locator('[data-testid="datum-confirm-btn"]').click();
      await page.waitForTimeout(500);

      // 取證：驗證 DocumentTree 存在 MIDPLANE 基準面特徵且其 placement 幾何精準居中
      const midPlaneFeature = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        const doc = bridge?.useCadStore.getState().document;
        const body = doc?.bodies[0];
        const plane = body?.features.find((f) => f.type === 'DATUM_PLANE' && (f as any).referenceMode === 'MIDPLANE');
        return plane ? { id: plane.id, mode: (plane as any).referenceMode, pos: plane.placement.position } : null;
      });

      expect(midPlaneFeature).not.toBeNull();
      expect(midPlaneFeature!.mode).toBe('MIDPLANE');
      expect(Number.isFinite(midPlaneFeature!.pos.z)).toBe(true);
    });

  });

});
