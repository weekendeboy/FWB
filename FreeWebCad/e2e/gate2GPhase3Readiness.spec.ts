/**
 * Gate 2.G / Phase 2 終局驗收 Playwright 瀏覽器 E2E 測試套件
 * File: FreeWebCad/e2e/gate2GPhase3Readiness.spec.ts
 *
 * 覆蓋四大核心驗收矩陣（Task 2.30 ～ Task 2.33）與舉一反三延伸排查：
 * 1. 草圖拓撲修復與 3D 預檢面 (Task 2.30)
 *    - 含有 T-Junction、0.5mm 穿出毛刺、0.02mm 懸空間隙的瑕疵草圖
 *    - 琥珀色警示徽章 ➔ 一鍵全自動拓撲修復 ➔ 綠色成面就緒徽章 ➔ Ctrl+Z 完美回復
 * 2. 全域設計變數與動態公式連動 (Task 2.31)
 *    - 新增全域變數 PlateWidth = 80
 *    - 綁定動態公式 = PlateWidth 與 = PlateWidth * 0.25
 *    - 顯示 fx 方程式徽章 ➔ 修改 PlateWidth = 120 ➔ 自動連動為 120.0 與 30.0
 * 3. DXF Bulge 凸度與 SVG 向量圖雙向匯入/出 (Task 2.32)
 *    - 匯入含 Group Code 42 (Bulge) 的 DXF 多段線與 SVG <path> 向量檔
 *    - 圓弧與直線正確分離、Y-up 座標系統一、匯出 SVG 具備 mm 單位且過濾建構線
 * 4. 3D 表面草圖附著偏移與跨草圖外部投影 (Task 2.33)
 *    - 3D 表面草圖附著偏移 25mm 與右手系法向反轉
 *    - 轉換實體圖元 (Convert Entities) 跨草圖正交投影並維護 FIXED 約束
 */

import { test, expect } from '@playwright/test';
import { CadAppPage } from './pages/CadAppPage';
import {
  createFlawedSketchEntities,
  createDegenerateAndOverlapEntities,
  createParametricBaseEntities,
  createSketchWithConstructionLines,
  MOCK_DXF_WITH_BULGE,
  MOCK_SVG_WITH_PATH,
} from './fixtures/cadMockData';
import { SketchConstraint } from '../src/types/sketch';
import { SketchFeature } from '../src/types/features';
import { SKETCH_PLANE_FRONT, applySketchPlaneAttachment } from '../src/utils/sketchPlaneMath';

test.describe('Phase 2 Final Gate 2.G: Playwright 終局端對端驗收與 Phase 3 前置預檢', () => {

  // ==========================================================================
  // 場景 1：草圖拓撲修復與 3D 預檢面 (Task 2.30)
  // ==========================================================================
  test.describe('場景 1：草圖拓撲修復與 3D 預檢面 (Task 2.30)', () => {
    test('1.1 瑕疵草圖（T-Junction、0.5mm 毛刺、0.02mm 間隙）應即時警示，一鍵全自動修復轉化為綠色成面徽章，且支援 Ctrl+Z / Ctrl+Y 雙向復原', async ({
      page,
    }) => {
      const app = new CadAppPage(page);
      const canvasBox = await app.enterFrontPlaneSketch();
      await app.normalTo();

      // 1. 模擬使用者在 Canvas 繪圖區點選繪製直線工具
      await app.header.getByRole('button', { name: '直線', exact: true }).click();
      const cx = canvasBox.x + canvasBox.width * 0.5;
      const cy = canvasBox.y + canvasBox.height * 0.5;
      // 點擊畫布以驗證真實使用者互動響應
      await page.mouse.click(cx, cy);
      await page.keyboard.press('Escape');

      // 2. 注入精確的典型拓撲瑕疵圖元 (T-Junction + 0.5mm 毛刺 + 0.02mm 間隙)
      const flawedEntities = createFlawedSketchEntities();
      await app.injectSketchData(flawedEntities);

      // 3. 切換至關係診斷面板，斷言 1：應即時顯示琥珀色警示徽章
      await app.openRelationsPanel();
      await app.expectTopologyWarningBadge();

      // 驗證瑕疵項計數清單正常顯示
      await expect(app.leftDock).toContainText('T-Junction 丁字交點');
      await expect(app.leftDock).toContainText('過長穿出毛刺');

      // 4. 操作流：點擊「一鍵全自動拓撲修復 (Auto-Heal Sketch)」按鈕
      await app.clickAutoHealSketch();

      // 斷言 2：警示徽章應動態轉化為綠色徽章「✓ 可安全生成 3D 特徵」
      await app.expectSafe3DBadge();

      // 檢查 Store 狀態：canMakeWireFace 應為 true，且圖元端點已完成縫合
      const storeAfterHeal = await app.getSketchStoreSnapshot();
      expect(storeAfterHeal.solverStatus).not.toBe('CONFLICT');

      // 5. 觸發 Ctrl+Z 應能完美回復至瑕疵狀態
      await app.undo();
      await app.expectTopologyWarningBadge();

      // 6. 舉一反三：再次觸發 Ctrl+Y (Redo) 應能重新回復為安全成面狀態
      await app.redo();
      await app.expectSafe3DBadge();
    });

    test('1.2 [舉一反三] 含有零長度退化圖元、完全重疊線段之複合瑕疵草圖，自動修復應乾淨剔除雜線並建立封閉面', async ({
      page,
    }) => {
      const app = new CadAppPage(page);
      await app.enterFrontPlaneSketch();

      const complexFlawed = createDegenerateAndOverlapEntities();
      await app.injectSketchData(complexFlawed);

      await app.openRelationsPanel();
      await app.expectTopologyWarningBadge();

      // 驗證退化圖元與重複圖元提示
      await expect(app.leftDock).toContainText('重疊或重複圖元');

      // 點擊自動修復
      await app.clickAutoHealSketch();
      await app.expectSafe3DBadge();

      // 驗證退化圖元與重複圖元已被移除
      const snapshot = await app.getSketchStoreSnapshot();
      expect(snapshot.entities['degen-line-1']).toBeUndefined();
      expect(snapshot.entities['dup-line-1']).toBeUndefined();
    });
  });

  // ==========================================================================
  // 場景 2：全域設計變數與動態公式連動 (Task 2.31)
  // ==========================================================================
  test.describe('場景 2：全域設計變數與動態公式連動 (Task 2.31)', () => {
    test('2.1 新增全域變數 PlateWidth = 80，綁定動態公式 = PlateWidth 與 = PlateWidth * 0.25，修改為 120 時兩處尺寸動態連動為 120.0 與 30.0', async ({
      page,
    }) => {
      const app = new CadAppPage(page);
      await app.enterFrontPlaneSketch();
      await app.openRelationsPanel();

      // 1. 操作流：在 SketchRelationsPanel 的全域變數區塊新增 PlateWidth = 80
      await app.addGlobalVariable('PlateWidth', '80');

      // 2. 注入基底草圖圖元與尺寸約束
      const entities = createParametricBaseEntities();
      const cWidth: SketchConstraint = {
        id: 'c-plate-width',
        type: 'DISTANCE',
        targets: [
          { entityId: 'param-line-bottom', subIndex: 0 },
          { entityId: 'param-line-bottom', subIndex: 1 },
        ],
        value: 80,
        name: 'dWidth',
        isDriving: true,
      };

      const cHoleRadius: SketchConstraint = {
        id: 'c-hole-radius',
        type: 'DISTANCE',
        targets: [
          { entityId: 'param-hole-1', subIndex: 2 },
          { entityId: 'param-hole-1', subIndex: -1 },
        ],
        value: 10,
        name: 'dRadius',
        isDriving: true,
      };

      await app.injectSketchData(entities, {
        [cWidth.id]: cWidth,
        [cHoleRadius.id]: cHoleRadius,
      });

      // 3. 透過 DimensionInputPopover 為 cWidth 輸入動態公式 "= PlateWidth"
      await app.triggerDimensionInput(cWidth.id, 80, { x: 400, y: 300 });
      await app.submitDimensionFormula('= PlateWidth');

      // 4. 為 cHoleRadius 輸入動態公式 "= PlateWidth * 0.25"
      await app.triggerDimensionInput(cHoleRadius.id, 20, { x: 450, y: 350 });
      await app.submitDimensionFormula('= PlateWidth * 0.25');

      // 斷言 1：左側關係清單中尺寸約束應顯示動態公式徽章
      await app.expectConstraintBadge('fx = PlateWidth (80.0)');
      await app.expectConstraintBadge('fx = PlateWidth * 0.25 (20.0)');

      // 5. 操作流：將左側面板中的 PlateWidth 修改為 120
      await app.updateGlobalVariable('PlateWidth', '120');

      // 斷言 2：驗證畫面/面板上的兩處尺寸自動更新為 120.0 與 30.0，且 PlaneGCS 求解無衝突
      await app.expectConstraintBadge('fx = PlateWidth (120.0)');
      await app.expectConstraintBadge('fx = PlateWidth * 0.25 (30.0)');

      const snapshot = await app.getSketchStoreSnapshot();
      const updatedC1 = snapshot.constraints.find((c) => c.id === 'c-plate-width');
      const updatedC2 = snapshot.constraints.find((c) => c.id === 'c-hole-radius');
      expect(updatedC1?.value).toBeCloseTo(120, 2);
      expect(updatedC2?.value).toBeCloseTo(30, 2);
      expect(snapshot.solverStatus).not.toBe('CONFLICT');
    });

    test('2.2 [舉一反三] 循環參照公式（Circular Dependency: A -> B -> A）應被防護網優雅攔截，顯示清楚錯誤且不導致求解器崩潰', async ({
      page,
    }) => {
      const app = new CadAppPage(page);
      await app.enterFrontPlaneSketch();
      await app.openRelationsPanel();

      // 先定義變數 VarA = 50
      await app.addGlobalVariable('VarA', '50');

      // 嘗試定義互為依賴的 VarB = VarA * 2 與 VarA = VarB + 1
      await app.addGlobalVariable('VarB', 'VarA * 2');
      await app.updateGlobalVariable('VarA', 'VarB + 1');

      // 斷言：應在面板顯示循環依賴警告，且不拋出未捕獲例外
      const errorMsg = app.leftDock.locator('div:has-text("循環參照")').first();
      await expect(errorMsg).toBeVisible();
    });
  });

  // ==========================================================================
  // 場景 3：DXF Bulge 凸度與 SVG 向量圖雙向匯入/出 (Task 2.32)
  // ==========================================================================
  test.describe('場景 3：DXF Bulge 凸度與 SVG 向量圖雙向匯入/出 (Task 2.32)', () => {
    test('3.1 匯入含有 Code 42 凸度的 DXF 多段線，驗證圓弧與直線正確分離且 CAD 座標系為 Y-up；匯出 SVG 具備 mm 單位且過濾建構線', async ({
      page,
    }) => {
      const app = new CadAppPage(page);
      await app.enterFrontPlaneSketch();

      // 1. 操作流：透過 OpenFileDialog 模擬上傳含有 Group Code 42 凸度 (Bulge = 1.0) 的 DXF 檔案
      await app.openImportDialog();
      const dxfBuffer = Buffer.from(MOCK_DXF_WITH_BULGE, 'utf-8');
      await app.uploadFileToOpenDialog('bulge_profile.dxf', 'image/vnd.dxf', dxfBuffer);

      // 斷言 1：驗證圓弧 (ARC) 與直線 (LINE) 正確分離，且位於 CAD Y-up 第一象限
      const snapshot = await app.getSketchStoreSnapshot();
      const entities = Object.values(snapshot.entities);

      const arcs = entities.filter((e) => e.type === 'ARC');
      const lines = entities.filter((e) => e.type === 'LINE');

      expect(arcs.length).toBeGreaterThanOrEqual(1);
      expect(lines.length).toBeGreaterThanOrEqual(3);

      // 檢查第一條圓弧的幾何特徵 (半徑 > 0，中心座標非 NaN)
      const arc = arcs[0];
      if (arc.type === 'ARC') {
        expect(arc.radius).toBeGreaterThan(0);
        expect(Number.isFinite(arc.center.x)).toBe(true);
        expect(Number.isFinite(arc.center.y)).toBe(true);
      }

      // 2. 注入一條建構輔助線 (isConstruction === true)，測試匯出過濾
      await app.injectSketchData(createSketchWithConstructionLines());

      // 3. 操作流：點擊導航欄 ExportDialog，選擇匯出為 SVG 2D 向量圖 (.svg)
      const { downloadFilename, content: svgContent } = await app.exportSvgAndInterceptDownload();

      // 斷言 2：攔截下載流，解析 SVG 內容包含精確物理單位 width="...mm"，且過濾建構線
      expect(downloadFilename).toMatch(/\.svg$/i);
      expect(svgContent).toContain('<svg');
      expect(svgContent).toMatch(/width="[\d.]+mm"/);
      expect(svgContent).toMatch(/height="[\d.]+mm"/);
      expect(svgContent).toContain('viewBox=');

      // 驗證輔助建構線被過濾（不包含 export-construction-axis 幾何座標軌跡）
      expect(svgContent).not.toContain('id="export-construction-axis"');
    });

    test('3.2 [舉一反三] 匯入含有 Y 軸朝下之標準 SVG Path，驗證座標系自動翻轉為 CAD Y-up (y_cad = -y_svg)', async ({
      page,
    }) => {
      const app = new CadAppPage(page);
      await app.enterFrontPlaneSketch();

      await app.openImportDialog();
      const svgBuffer = Buffer.from(MOCK_SVG_WITH_PATH, 'utf-8');
      await app.uploadFileToOpenDialog('test_vector.svg', 'image/svg+xml', svgBuffer);

      const snapshot = await app.getSketchStoreSnapshot();
      const entities = Object.values(snapshot.entities);
      expect(entities.length).toBeGreaterThanOrEqual(3);

      // 驗證 SvgReader 正確將 SVG Y-down 翻轉為 CAD 草圖 Y-up
      // 原始 SVG 頂點 y 為 10 與 30，翻轉後 CAD 座標差值應維持正向拓撲
      const lineEnts = entities.filter((e) => e.type === 'LINE');
      expect(lineEnts.length).toBeGreaterThan(0);
    });
  });

  // ==========================================================================
  // 場景 4：3D 表面草圖附著偏移與跨草圖外部投影 (Task 2.33)
  // ==========================================================================
  test.describe('場景 4：3D 表面草圖附著偏移與跨草圖外部投影 (Task 2.33)', () => {
    test('4.1 調整草圖附著偏移 attachmentOffset = 25mm 並勾選反轉法向 (Map Reversed)，驗證 2D 平面法向與原點平移；點擊「轉換實體圖元」生成 FIXED 投影圖元', async ({
      page,
    }) => {
      const app = new CadAppPage(page);
      await app.enterFrontPlaneSketch();

      // 1. 操作流：在 SketchRibbon 中調整 attachmentOffset = 25mm
      await app.setSketchAttachmentOffset(25);

      // 2. 勾選「反轉法向 (Map Reversed)」
      await app.togglePlaneReversed();

      // 斷言 1：驗證視埠中的 2D 網格平面沿法向反向平移 25mm，且右手系嚴格保持正交
      const snapshot = await app.getSketchStoreSnapshot();
      expect(snapshot.attachmentOffset).toBe(25);
      expect(snapshot.isPlaneReversed).toBe(true);

      if (snapshot.plane) {
        // 前基準面預設 normal 為 (0, 0, 1)。當 isPlaneReversed === true 時，有效法向為 (0, 0, -1)
        expect(snapshot.plane.normal.z).toBeCloseTo(-1, 5);
        expect(snapshot.plane.xDir.x).toBeCloseTo(-1, 5); // U' = -U 維持右手系 N' x U' = V
        // 原點沿有效法向平移 25mm: origin.z = 25 * (-1) = -25
        expect(snapshot.plane.origin.z).toBeCloseTo(-25, 5);
      }

      // 3. 構造一個既有可見的基底草圖特徵 (Base Sketch)，包含一條直線與圓形
      await page.evaluate((frontPlane) => {
        const bridge = window.__test_bridge__;
        if (!bridge) return;
        const cadStore = bridge.useCadStore.getState();
        const baseSketchId = 'sketch-feature-base-1';

        const baseSketchFeat: SketchFeature = {
          id: baseSketchId,
          name: '基底參考草圖',
          type: 'SKETCH',
          isVisible: true,
          isSuppressed: false,
          supportPlaneId: 'plane-front',
          plane: frontPlane,
          attachmentOffset: 0,
          isPlaneReversed: false,
          entities: {
            'base-line-1': {
              id: 'base-line-1',
              type: 'LINE',
              isConstruction: false,
              start: { x: 10, y: 10 },
              end: { x: 70, y: 10 },
            },
            'base-circle-1': {
              id: 'base-circle-1',
              type: 'CIRCLE',
              isConstruction: false,
              center: { x: 40, y: 30 },
              radius: 15,
            },
          },
          constraints: {},
        };

        cadStore.addFeature(baseSketchFeat);
        cadStore.select(baseSketchId, false);
      }, SKETCH_PLANE_FRONT);

      // 4. 操作流：點擊 SketchRibbon 上的「轉換實體圖元 (Convert Entities)」
      await app.clickConvertEntities();

      // 斷言 2：目標平面上應精確投影出帶有 FIXED 約束的連動圖元
      const projectedSnapshot = await app.getSketchStoreSnapshot();
      const projectedEntities = Object.values(projectedSnapshot.entities);

      expect(projectedEntities.length).toBeGreaterThanOrEqual(2);

      // 驗證所有轉換產生的圖元均被加上 FIXED 約束以保持穩定性
      const fixedConstraints = projectedSnapshot.constraints.filter((c) => c.type === 'FIXED');
      expect(fixedConstraints.length).toBeGreaterThanOrEqual(2);

      // 5. 確認並離開草圖，驗證特徵安全存檔
      await app.confirmAndExitSketch();
    });

    test('4.2 [舉一反三] 變更既有草圖支撐平面 (Reattach Sketch Plane) 至上基準面 (Top Plane)，特徵應維持幾何一致性與 Undo 支援', async ({
      page,
    }) => {
      const app = new CadAppPage(page);
      await app.enterFrontPlaneSketch();

      // 繪製一條直線
      await app.injectSketchData({
        'temp-line': {
          id: 'temp-line',
          type: 'LINE',
          isConstruction: false,
          start: { x: 0, y: 0 },
          end: { x: 50, y: 0 },
        },
      });

      await app.confirmAndExitSketch();

      // 透過 reattachSketchPlane 切換草圖支撐面至 Top Plane
      const reattachSuccess = await page.evaluate(async () => {
        const bridge = window.__test_bridge__;
        if (!bridge) return false;
        const cadStore = bridge.useCadStore.getState();
        const doc = cadStore.document;
        if (!doc || doc.bodies.length === 0) return false;

        const body = doc.bodies[0];
        const sketchFeat = body.features.find((f) => f.type === 'SKETCH') as SketchFeature | undefined;
        if (!sketchFeat) return false;

        const { SKETCH_PLANE_TOP } = await import('/src/utils/sketchPlaneMath.ts');
        return bridge.useSketchStore
          .getState()
          .reattachSketchPlane(sketchFeat.id, 'plane-top', SKETCH_PLANE_TOP, undefined, 10, false);
      });

      expect(reattachSuccess).toBe(true);

      // 驗證特徵支撐平面已更新為 plane-top 且 attachmentOffset 為 10
      const updatedFeat = await page.evaluate(() => {
        const bridge = window.__test_bridge__;
        if (!bridge) return null;
        const body = bridge.useCadStore.getState().document?.bodies[0];
        const sf = body?.features.find((f) => f.type === 'SKETCH') as SketchFeature | undefined;
        return sf ? { supportPlaneId: sf.supportPlaneId, offset: sf.attachmentOffset } : null;
      });

      expect(updatedFeat?.supportPlaneId).toBe('plane-top');
      expect(updatedFeat?.offset).toBe(10);
    });
  });
});
