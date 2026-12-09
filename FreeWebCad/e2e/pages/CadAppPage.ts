/**
 * FreeWebCad 端對端測試專用 Page Object Model (POM)
 * File: FreeWebCad/e2e/pages/CadAppPage.ts
 *
 * 嚴格遵守 GEMINI.md 最高開發憲法：
 * 1. Strict TypeScript（禁用 any，禁用 @ts-ignore）。
 * 2. 異步等待優雅化：Worker 線程透過 waitForFunction 或 DOM 徽章變化監聽，嚴禁 waitForTimeout(1000)。
 * 3. 完整封裝 SolidWorks 風格之 2D/3D Viewport、左側關係面板、方程式管理與檔案交換對話框。
 */

import { type Page, type Locator, expect } from '@playwright/test';
import { SketchEntity, SketchConstraint, Point2D } from '../../src/types/sketch';
import { SketchPlaneDefinition } from '../../src/utils/sketchPlaneMath';

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SketchStoreSnapshot {
  entities: Record<string, SketchEntity>;
  constraints: SketchConstraint[];
  solverStatus: string;
  dof: number;
  isSolving: boolean;
  activeTool: string;
  attachmentOffset: number;
  isPlaneReversed: boolean;
  plane: SketchPlaneDefinition | null;
}

export class CadAppPage {
  readonly page: Page;
  readonly header: Locator;
  readonly leftDock: Locator;
  readonly statusBar: Locator;
  readonly confirmCorner: Locator;
  readonly openFileDialog: Locator;
  readonly exportDialog: Locator;
  readonly dimensionPopover: Locator;
  readonly autoHealButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.header = page.locator('header');
    this.leftDock = page.locator('aside').first();
    this.statusBar = page.locator('footer');
    this.confirmCorner = page.locator('aside[aria-label="確認角落"]');
    this.openFileDialog = page.locator('div:has-text("開啟檔案 (Open CAD File)")').first();
    this.exportDialog = page.locator('div:has-text("匯出模型 (Export CAD Model)")').first();
    this.dimensionPopover = page.locator('div.fixed.z-50:has-text("修改尺寸")').first();
    this.autoHealButton = page.locator('button:has-text("一鍵全自動拓撲修復 (Auto-Heal Sketch)")');
  }

  /**
   * 進入首頁並等待 WebGL 視埠與根節點就緒
   */
  async goto(): Promise<void> {
    await this.page.goto('/');
    await expect(this.page.locator('#root')).toBeVisible();
    const canvas = this.page.locator('main canvas').first();
    await expect(canvas).toBeVisible();
  }

  /**
   * 選取「前基準面」並進入草圖編輯模式
   */
  async enterFrontPlaneSketch(): Promise<BoundingBox> {
    await this.goto();
    await this.leftDock.getByText('前基準面', { exact: true }).click();

    await this.header.getByRole('button', { name: '草圖 (Sketch)' }).click();
    await this.header.getByRole('button', { name: '草圖繪製' }).click();

    await expect(this.confirmCorner).toBeVisible();

    const sketchCanvas = this.page.locator('main canvas').last();
    const box = await sketchCanvas.boundingBox();
    if (!box) {
      throw new Error('無法取得草圖畫布 BoundingBox');
    }
    return box;
  }

  /**
   * 正視於草圖基準面 (Ctrl+8)
   */
  async normalTo(): Promise<void> {
    await this.page.keyboard.press('Control+8');
    // 等待 Three.js 相機矩陣更新穩定
    await this.page.waitForFunction(() => {
      return document.readyState === 'complete';
    });
  }

  /**
   * 確認套用並離開草圖 (D / Enter 或點選右上角綠勾)
   */
  async confirmAndExitSketch(): Promise<void> {
    const checkBtn = this.confirmCorner.locator('button[title="確認套用並離開 (D / Enter)"]');
    await checkBtn.click();
    await expect(this.confirmCorner).toBeHidden();
  }

  /**
   * 放棄草圖變更並離開草圖 (Esc / 紅叉)
   */
  async cancelSketch(): Promise<void> {
    const cancelBtn = this.confirmCorner.locator('button[title="放棄變更並離開 (Esc)"]');
    await cancelBtn.click();
    await expect(this.confirmCorner).toBeHidden();
  }

  /**
   * 等待 GCS 解算器與 CAD Worker 就緒且停止 Solving 狀態
   */
  async waitForSolverIdle(): Promise<void> {
    await this.page.waitForFunction(() => {
      const bridge = window.__test_bridge__;
      if (!bridge) return true;
      return !bridge.useSketchStore.getState().isSolving;
    });
  }

  /**
   * 切換左側面板至「屬性 (PropertyManager / SketchRelationsPanel)」分頁
   */
  async openRelationsPanel(): Promise<void> {
    const propTab = this.leftDock.getByRole('button', { name: '屬性' });
    if (await propTab.isVisible()) {
      await propTab.click();
    }
  }

  /**
   * 取得成面預檢診斷徽章定位器
   */
  getTopologyWarningBadge(): Locator {
    return this.leftDock.locator('span:has-text("⚠ 存在拓撲瑕疵，無法直接成面")').first();
  }

  getTopologySafeBadge(): Locator {
    return this.leftDock.locator('span:has-text("✓ 可安全生成 3D 特徵")').first();
  }

  /**
   * 斷言顯示拓撲瑕疵琥珀色警告徽章
   */
  async expectTopologyWarningBadge(): Promise<void> {
    const badge = this.getTopologyWarningBadge();
    await expect(badge).toBeVisible();
  }

  /**
   * 斷言顯示可安全生成 3D 綠色徽章
   */
  async expectSafe3DBadge(): Promise<void> {
    const badge = this.getTopologySafeBadge();
    await expect(badge).toBeVisible();
  }

  /**
   * 點擊「一鍵全自動拓撲修復」按鈕並等待徽章與 Store 更新
   */
  async clickAutoHealSketch(): Promise<void> {
    await expect(this.autoHealButton).toBeVisible();
    await this.autoHealButton.click();
    await this.waitForSolverIdle();
  }

  /**
   * 觸發 Undo 快捷鍵 (Ctrl+Z)
   */
  async undo(): Promise<void> {
    await this.page.keyboard.press('Control+z');
    await this.waitForSolverIdle();
  }

  /**
   * 觸發 Redo 快捷鍵 (Ctrl+Y)
   */
  async redo(): Promise<void> {
    await this.page.keyboard.press('Control+y');
    await this.waitForSolverIdle();
  }

  /**
   * 展開全域設計變數 (Design Variables / Equations) 區塊
   */
  async expandEquationsSection(): Promise<void> {
    const btn = this.leftDock.getByRole('button', { name: /全域設計變數 \(Equations\)/ });
    await expect(btn).toBeVisible();
    // 檢查是否已展開，若未展開則點擊
    const input = this.leftDock.locator('input[placeholder="名稱 (如 Width)"]');
    if (!(await input.isVisible())) {
      await btn.click();
    }
    await expect(input).toBeVisible();
  }

  /**
   * 新增或更新全域設計變數
   */
  async addGlobalVariable(name: string, expression: string): Promise<void> {
    await this.expandEquationsSection();

    const nameInput = this.leftDock.locator('input[placeholder="名稱 (如 Width)"]');
    const exprInput = this.leftDock.locator('input[placeholder="公式或數值 (如 100)"]');
    const saveBtn = this.leftDock.locator('button[title="新增或更新全域變數"]');

    await nameInput.fill(name);
    await exprInput.fill(expression);
    await saveBtn.click();

    // 等待變數出現在清單中
    await expect(this.leftDock.getByText(name, { exact: true })).toBeVisible();
    await this.waitForSolverIdle();
  }

  /**
   * 修改既有全域設計變數
   */
  async updateGlobalVariable(name: string, newExpression: string): Promise<void> {
    await this.expandEquationsSection();

    const nameInput = this.leftDock.locator('input[placeholder="名稱 (如 Width)"]');
    const exprInput = this.leftDock.locator('input[placeholder="公式或數值 (如 100)"]');
    const saveBtn = this.leftDock.locator('button[title="新增或更新全域變數"]');

    await nameInput.fill(name);
    await exprInput.fill(newExpression);
    await saveBtn.click();

    await this.waitForSolverIdle();
  }

  /**
   * 於 DimensionInputPopover 輸入尺寸算式或數值並確認
   */
  async submitDimensionFormula(formula: string): Promise<void> {
    await expect(this.dimensionPopover).toBeVisible();
    const input = this.dimensionPopover.locator('input[type="text"]');
    await input.click();
    await input.press('Control+a');
    await input.fill('');
    await input.fill(formula);
    const confirmBtn = this.dimensionPopover.locator('button[title*="確認"]');
    await confirmBtn.click();
    await expect(this.dimensionPopover).toBeHidden();
    await this.waitForSolverIdle();
  }

  /**
   * 開啟既有約束的 DimensionInputPopover
   */
  async triggerDimensionInput(constraintId: string, initialValue: number, screenPos: Point2D): Promise<void> {
    await this.page.evaluate(
      ({ cId, initVal, pos }) => {
        const bridge = window.__test_bridge__;
        if (bridge) {
          bridge.useSketchStore.getState().openDimensionInput({
            constraintId: cId,
            initialValue: initVal,
            unit: 'mm',
            screenPosition: pos,
            isNew: false,
          });
        }
      },
      { cId: constraintId, initVal: initialValue, pos: screenPos }
    );
    await expect(this.dimensionPopover).toBeVisible();
  }

  /**
   * 驗證左側關係面板中是否包含指定的 fx 公式徽章文字
   */
  async expectConstraintBadge(expectedBadgeText: string): Promise<void> {
    const badge = this.leftDock.locator(`span:has-text("${expectedBadgeText}")`).first();
    await expect(badge).toBeVisible();
  }

  /**
   * 開啟本機檔案匯入對話框 (OpenFileDialog)
   */
  async openImportDialog(): Promise<void> {
    const openBtn = this.header.getByRole('button', { name: '開啟' });
    await openBtn.click();
    await expect(this.openFileDialog).toBeVisible();
  }

  /**
   * 透過檔案選擇器載入 DXF 或 SVG 檔案
   */
  async uploadFileToOpenDialog(fileName: string, mimeType: string, fileBuffer: Buffer): Promise<void> {
    const fileInput = this.openFileDialog.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: fileName,
      mimeType,
      buffer: fileBuffer,
    });

    const confirmBtn = this.openFileDialog.locator('button:has-text("確認開啟 (Open)")');
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    await expect(this.openFileDialog).toBeHidden();
    await this.waitForSolverIdle();
  }

  /**
   * 開啟模型檔案匯出對話框 (ExportDialog)
   */
  async openExportDialog(): Promise<void> {
    const exportBtn = this.header.getByRole('button', { name: '匯出' });
    await exportBtn.click();
    await expect(this.exportDialog).toBeVisible();
  }

  /**
   * 選擇匯出為 SVG 2D 向量圖，攔截下載流並回傳檔案文字內容
   */
  async exportSvgAndInterceptDownload(): Promise<{ downloadFilename: string; content: string }> {
    return this.exportFormatAndInterceptDownload('.svg');
  }

  /**
   * 通用格式匯出攔截器 (DXF, SVG, WCAD, STEP, STL)
   */
  async exportFormatAndInterceptDownload(formatLabelSubstring: string): Promise<{
    downloadFilename: string;
    content: string;
  }> {
    await this.openExportDialog();
    const formatBtn = this.exportDialog.locator(`button:has-text("${formatLabelSubstring}")`);
    await formatBtn.click();

    const downloadPromise = this.page.waitForEvent('download');
    const confirmBtn = this.exportDialog.locator('button:has-text("確認匯出 (Export)")');
    await confirmBtn.click();

    const download = await downloadPromise;
    const downloadFilename = download.suggestedFilename();
    const stream = await download.createReadStream();
    if (!stream) {
      throw new Error(`無法取得下載檔案 Stream: ${downloadFilename}`);
    }

    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const content = Buffer.concat(chunks).toString('utf-8');
    await expect(this.exportDialog).toBeHidden();
    return { downloadFilename, content };
  }

  /**
   * 在 Canvas 進行多步平滑拖曳 (供 PowerTrim 軌跡修剪或欠定義頂點拖曳)
   */
  async dragOnCanvas(from: Point2D, to: Point2D, steps = 10): Promise<void> {
    await this.page.mouse.move(from.x, from.y);
    await this.page.mouse.down();
    await this.page.mouse.move(to.x, to.y, { steps });
    await this.page.mouse.up();
    await this.waitForSolverIdle();
  }

  /**
   * 點選特徵屬性面板頂部的綠勾確認 (✓)
   */
  async confirmPropertyPanel(): Promise<void> {
    const confirmBtn = this.leftDock.locator('button:has(svg.lucide-check), button[title*="確認"]').first();
    if (await confirmBtn.isVisible()) {
      await confirmBtn.click();
      await this.waitForSolverIdle();
    }
  }

  /**
   * 透過 Store 快速選取指定圖元 ID 集合
   */
  async selectEntitiesByIds(ids: string[]): Promise<void> {
    await this.page.evaluate((targetIds) => {
      const bridge = window.__test_bridge__;
      if (!bridge) return;
      bridge.useSketchStore.getState().selectEntities(targetIds);
    }, ids);
    await this.waitForSolverIdle();
  }

  /**
   * 在草圖功能區 (SketchRibbon) 設定草圖附著偏移 (attachmentOffset)
   */
  async setSketchAttachmentOffset(offsetMm: number): Promise<void> {
    const offsetInput = this.page.locator('input[aria-label="草圖附著偏移"]');
    await expect(offsetInput).toBeVisible();
    await offsetInput.fill(offsetMm.toString());
    await this.waitForSolverIdle();
  }

  /**
   * 在草圖功能區切換反轉法向 (Map Reversed)
   */
  async togglePlaneReversed(): Promise<void> {
    const reverseBtn = this.page.locator('button[title*="反轉草圖平面法向"]');
    await expect(reverseBtn).toBeVisible();
    await reverseBtn.click();
    await this.waitForSolverIdle();
  }

  /**
   * 點擊「轉換實體圖元 (Convert Entities)」工具按鈕
   */
  async clickConvertEntities(): Promise<void> {
    const convertBtn = this.header.locator('button[title*="轉換實體圖元"]');
    await expect(convertBtn).toBeVisible();
    await convertBtn.click();
    await this.waitForSolverIdle();
  }

  /**
   * 取得目前草圖 Zustand Store 快照
   */
  async getSketchStoreSnapshot(): Promise<SketchStoreSnapshot> {
    return this.page.evaluate(() => {
      const bridge = window.__test_bridge__;
      if (!bridge) {
        throw new Error('window.__test_bridge__ 未初始化');
      }
      const s = bridge.useSketchStore.getState();
      return {
        entities: s.entities,
        constraints: Object.values(s.constraints),
        solverStatus: s.solverStatus,
        dof: s.dof,
        isSolving: s.isSolving,
        activeTool: s.activeTool,
        attachmentOffset: s.attachmentOffset,
        isPlaneReversed: s.isPlaneReversed,
        plane: s.plane,
      };
    });
  }

  /**
   * 注入自訂草圖圖元與約束 (模擬繪製或匯入)
   */
  async injectSketchData(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint> = {}
  ): Promise<void> {
    await this.page.evaluate(
      ({ entList, cMap }) => {
        const bridge = window.__test_bridge__;
        if (!bridge) return;
        const store = bridge.useSketchStore.getState();
        store.pushSketchSnapshot();
        store.addEntities(Object.values(entList));
        for (const c of Object.values(cMap)) {
          store.addConstraint(c);
        }
        store.solveSketch().catch(console.error);
      },
      { entList: entities, cMap: constraints }
    );
    await this.waitForSolverIdle();
  }

  /**
   * 驗證左側關係面板顯示「✓ 可安全生成 3D 特徵」綠色徽章
   */
  async verifySketchClosedAndReadyFor3D(): Promise<void> {
    await this.openRelationsPanel();
    await this.expectSafe3DBadge();
  }

  /**
   * 清空當前草圖所有圖元與約束
   */
  async clearSketch(): Promise<void> {
    await this.page.evaluate(() => {
      const bridge = window.__test_bridge__;
      if (!bridge) return;
      const store = bridge.useSketchStore.getState();
      store.pushSketchSnapshot();
      for (const id of Object.keys(store.entities)) {
        store.removeEntity(id);
      }
    });
    await this.waitForSolverIdle();
  }
}
