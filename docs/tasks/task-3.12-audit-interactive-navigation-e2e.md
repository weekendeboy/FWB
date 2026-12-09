# Task 3.12：Phase 1～3 維度三「互動導航」深度審計（Playwright E2E 瀏覽器 DOM 渲染、UI 點擊與事件回呼全鏈路檢測）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.9 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.12：Phase 1～3 維度三「互動導航」深度審計（Playwright E2E 瀏覽器 DOM 渲染、UI 點擊與事件回呼全鏈路檢測，僅記錄問題至統一登錄冊）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：Phase 1 ～ Phase 3 瀏覽器 DOM 渲染、SolidWorks 五大分區 UI 點擊、快捷鍵與事件回呼全鏈路 Playwright E2E **唯讀深度審計任務（Audit-Only）**。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
   - **唯讀審計鐵律**：**嚴禁修改 `FreeWebCad/src/` 下任何業務實作檔案**來掩蓋問題！必須完全透過真實瀏覽器操作（`page.locator().click()`、`page.mouse`、`page.keyboard`）觸發每個功能並掛載 `page.on('pageerror')` 與 `page.on('console')` 攔截器。所有觸發之 P0/P1 崩潰、死按鈕、回呼斷裂、DOM 渲染缺失或狀態不同步，必須詳實寫入統一問題登錄冊 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第三章：Task 3.12 互動導航 Playwright E2E 問題清單（`P13-NAV-XX`）】。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與 SolidWorks UX 規範）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律，執行 Playwright 時必須設定 `BypassSandbox: true`）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（統一問題登錄冊）
   - `FreeWebCad/src/ui/CommandManager.tsx`
   - `FreeWebCad/src/ui/LeftDockPanel.tsx`
   - `FreeWebCad/src/ui/FeatureManagerTree.tsx`
   - `FreeWebCad/src/ui/HeadsUpViewToolbar.tsx`
   - `FreeWebCad/src/ui/ConfirmationCorner.tsx`
   - `FreeWebCad/src/ui/StatusBar.tsx`

---

#### 【核心審計目標與檢測規格（維度三：互動導航 Playwright E2E）】

請建立跨階段互動導航 E2E 審計套件 `FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts`，以真實使用者互動走訪階段一至階段三全部 UI 路徑：

1. **【N-AUDIT-1：SolidWorks 五大分區 DOM 渲染、頂部選單與全域快捷鍵地毯式點擊審計】**：
   - **五大分區掛載與切換**：驗證 `CommandManager`（特徵 / 草圖 / 評估 / 檔案 I/O 按鈕）、左側雙模面板（`FeatureManager` 設計樹 ⇄ `PropertyManager` 屬性面板切換）、視埠頂端 `HeadsUpViewToolbar`（縮放至適當大小、前/後/左/右/上/下/等角視圖、正視於、透視/正交切換、顯示樣式切換、格線/吸附開關）、右上角 `ConfirmationCorner`（綠勾 `✓` / 紅叉 `✗`）、底部 `StatusBar`（MMGS 單位顯示、草圖定義狀態、全域變數表 `fx` 開關）。
   - **全域快捷鍵與滑鼠導覽事件回呼**：
     - 實測鍵盤按下 `S`（捷徑列於滑鼠游標位置彈出並點擊工具）、`Space`（視角方位面板彈出與切換）、`Ctrl+8`（正視於）、`D`（確認角落移動至游標旁並點擊確認/取消）、`Enter`（確認目前屬性面板或結束連續繪線）、`Esc`（取消目前工具或關閉屬性面板）。
     - 實測滑鼠在 3D 視埠之：中鍵拖曳旋轉、`Ctrl + 中鍵` 拖曳平移、滾輪縮放、左至右實線藍框（Window Selection）與右至左虛線綠框（Crossing Selection）。

2. **【N-AUDIT-2：Phase 2 2D 草圖工具鏈、智慧尺寸公式、診斷修復與變形工具互動審計】**：
   - 點選前基準面開啟草圖 → 依序測試繪圖工具（直線、角落/中心/圓角矩形、圓、三點圓、圓心弧、相切弧、直槽口、圓弧槽口、正多邊形、建構線切換）→ 幾何約束徽章顯示與手動施加約束 → 智慧型尺寸標註（輸入常數、輸入全域變數算式 `"=Width_A * 1.5"`、切換從動尺寸 Driven）→ 進階編輯（PowerTrim 修剪、Extend 延伸、Split 分割、2D Fillet/Chamfer、Offset 等距、Mirror 鏡射、2D 線性/環狀陣列、Move/Rotate/Scale 變形、Join Curves）→ 草圖診斷面板（開放端點高亮、自相交預檢、衝突/冗餘約束一鍵移除、自動補重合）。

3. **【N-AUDIT-3：Phase 3 全 10 種 3D 特徵建立、雙擊再編輯、Rollback 回溯、Undo/Redo 與 I/O 往返審計】**：
   - 於同一條連貫或分段 E2E 流程中，實測點擊並操作所有 3D 特徵面板：`Pad`、`Pocket`、`Revolve`、`Groove`、`Fillet`、`Chamfer`、`Shell`、`LinearPattern`、`CircularPattern`、`Mirror` 及 `DatumPlane`（基準面）。
   - 驗證每個面板的：輸入框修改 → 即時預覽觸發 → 面板綠勾 `✓` 與右上角 `ConfirmationCorner` 綠勾 `✓` 雙路徑提交 → 特徵樹節點新增 → **雙擊特徵樹節點原位再編輯**（驗證參數回填與修改後原地更新）→ 拖曳/點擊 `Rollback Bar` 回溯與前進 → 連續 `Ctrl+Z` (Undo) 與 `Ctrl+Y` (Redo) → 抑制/解除抑制與刪除特徵 → 匯出 `.wcad` / `STEP` / `STL` / `DXF` / `SVG` 並重新載入。

4. **【統一問題登錄】**：
   - 全程捕獲任何 `pageerror`、`console.error`、點擊無反應（Dead Click）、UI 面板卡死或狀態不一致問題，按 `P13-NAV-01`, `P13-NAV-02`... 編號，詳細記錄（含重現操作步驟、錯誤堆疊、DOM 狀態、觸發元件路徑與行號）至 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第三章】與【零、統計總表】。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/
├── e2e/
│   └── phase1-to-3-audit-navigation.spec.ts                   # [NEW] 維度三跨階段 DOM 渲染、UI 點擊與事件回呼全鏈路 E2E 審計
└── test-reports/phase1-to-3-deep-audit/
    └── UNIFIED_FAILURE_REGISTER.md                            # [EDIT] 寫入第三章 P13-NAV-XX 問題記錄與更新統計表
docs/
└── MASTER_PLAN.md                                             # [EDIT] 將 Task 3.12 標記為 [x]
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：**0 errors**。
2. 於 `FreeWebCad/` 執行 Playwright（使用 `BypassSandbox: true`）：
   `node ./node_modules/@playwright/test/cli.js test e2e/phase1-to-3-audit-navigation.spec.ts --reporter=list`：**審計腳本完整跑完並完成所有路徑探測與問題記錄**。
3. 確認 `FreeWebCad/src/` 下既有業務代碼 `git diff` 為零修改（100% 遵守唯讀審計原則）。
```
