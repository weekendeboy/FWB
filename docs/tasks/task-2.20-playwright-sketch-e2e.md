# Task 2.20：Phase 2 草圖全生命週期與五大分區 Playwright 端對端自動化測試套件 (E2E Verification Suite)

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.19 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.20：Phase 2 草圖全生命週期與五大分區 Playwright 端對端自動化測試套件

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：Playwright 無頭瀏覽器端對端（E2E）自動化測試任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與自我檢查閘門）
   - `docs/PLAYWRIGHT_E2E_TEST_PLAN.md`（閱讀 E2E 測試矩陣與規格）
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`（確認已完成的 2D 草圖全功能清單）
   - `FreeWebCad/playwright.config.ts` & `FreeWebCad/e2e/smoke.spec.ts`
   - `FreeWebCad/src/ui/CommandManager/SketchRibbon.tsx`
   - `FreeWebCad/src/ui/LeftPanel/LeftDockPanel.tsx` & `PropertyManager.tsx` & `SketchRelationsPanel.tsx`
   - `FreeWebCad/src/ui/StatusBar/StatusBar.tsx`

---

#### 【實作檔案邊界與測試規格】

##### 1. `[NEW]` `FreeWebCad/e2e/sketch-lifecycle-and-statusbar.spec.ts`
- 驗證從特徵樹選取 `前基準面` ➔ 點擊「草圖繪製」進入草圖模式（或先點「草圖繪製」再點 `前基準面`）。
- 驗證右上角 `Confirmation Corner`（儲存並結束草圖 ✓ / 放棄草圖變更 ✗）浮現、底部 `StatusBar` 顯示 `完全定義 (Fully Defined | 0/0 完全約束)`。
- 驗證底部 `StatusBar` 的 `Grid`、`Grid Snap`、`Snap`、`Auto-Constrain` 四顆切換按鈕可點擊切換並寫入 `localStorage`。
- 驗證階梯式 `Esc` 降級（啟用繪圖工具後按 `Esc` 退回 `SELECT` 模式而不意外退出草圖）。
- 驗證點擊「結束草圖」安全返回 3D 建模就緒狀態，且左側特徵樹新增草圖節點。

##### 2. `[NEW]` `FreeWebCad/e2e/sketch-drawing-and-panels.spec.ts`
- 驗證點擊「邊角矩形」（含圓角矩形半徑設定）、「直槽口」（含直槽口、中心點直槽口、圓弧槽口、三點圓弧槽口 4 模式圖解卡片）、「正多邊形」、「草圖圓角 / 草圖倒角」時，左側面板平滑切換為對應 `PropertyManager`。
- 驗證在 2D 草圖覆蓋層 `<canvas>` 上點擊兩點繪製邊角矩形後，背景 PlaneGCS WASM Worker 完成求解，底部狀態列更新為 `欠定義 (DOF: ... | 0/4 完全約束)`，且點擊該欠定義狀態按鈕可一鍵選取 4 條欠定義藍色圖元。

##### 3. `[NEW]` `FreeWebCad/e2e/sketch-relations-and-transform.spec.ts`
- 驗證繪製矩形後，左側 `SketchRelationsPanel` 顯示自動建立之 `COINCIDENT`、`HORIZONTAL`、`VERTICAL` 約束，支援 `全部 / 幾何 / 尺寸 / 停用` 分類過濾器、單一約束啟用/停用切換、以及「清除全部約束」與 `Ctrl+Z` 復原。
- 驗證按 `Ctrl+A` 全選草圖圖元，開啟「移動圖元 / 旋轉圖元 / 縮放圖元」（`TransformPropertyPanel`），輸入算式執行平移與複製變換。
- 驗證開啟「等距圖元」（`OffsetPropertyPanel`）、「鏡射圖元」（`MirrorPropertyPanel`）、「草圖陣列」（`PatternPropertyPanel` 雙方向 `Rows × Columns`）面板正常渲染與互動。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**。
2. `npm.cmd run test:e2e`：所有 Playwright E2E 測試檔案 **100% PASS**（無頭模式背景執行）。
3. `npx vitest run`：所有單元測試 **100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
```
