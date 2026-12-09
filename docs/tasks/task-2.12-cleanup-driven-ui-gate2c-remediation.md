# Task 2.12：一鍵拓撲清理安全確認預覽、Driven 切回 Driving 收斂預檢與 Gate 2.C UI/狀態完整測試

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.11 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.12：一鍵拓撲清理安全確認預覽、Driven 切回 Driving 收斂預檢與 Gate 2.C UI/狀態完整測試

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端 UI / Zustand 狀態保護 / 快捷鍵隔離與狀態機自動化測試任務。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！所需之 FreeCAD `SketchObject.h` 規格已完整抄錄於下方。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與自我檢查閘門）
   - `docs/ARCHITECTURE_MAPPING.md`（第 2.2 節草圖狀態契約、第 4.2 節 SolidWorks 互動與按鍵隔離規範）
   - `docs/PHASE3_PRECHECK_AGENT_CHECKLIST.md`（重點閱讀第 4.1、4.2、4.3、4.4、7.1、7.2 節與第 8 節 Gate 2.C）
   - `FreeWebCad/src/store/useSketchStore.ts`（閱讀 `toggleConstraintDriving`、`syncDrivenConstraintValues`、`setActiveTool`、`clearSelection`、`undoSketch`）
   - `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`（閱讀 `cleanupCandidateIds`、`handleCleanupTopology` 與 Driven/Driving 切換按鈕）
   - `FreeWebCad/src/ui/Dialogs/DimensionInputPopover.tsx`（閱讀驅動/參考尺寸切換與按鍵隔離）
   - `FreeWebCad/src/App.tsx`（閱讀全域 `keydown` 快捷鍵監聽與 `isInputTarget` 過濾邏輯）

---

#### 【FreeCAD 規格對照與資料契約摘要】

1. **FreeCAD `SketchObject.h` (L977-L985) 退化與重複幾何檢測/移除兩階段安全機制**：
   - FreeCAD 明確將檢測與刪除拆分為兩個獨立方法：
     - `int detectDegeneratedGeometries(double tolerance)`：檢測並回傳長度/半徑小於 `tolerance`（本專案為 `1e-4 mm`）的退化圖元數量，供 UI 高亮預覽。
     - `int removeDegeneratedGeometries(double tolerance)`：經使用者確認後，在 Transaction 保護下移除退化圖元。
   - **前端安全確認與回滾規格**：
     - 在 `SketchRelationsPanel.tsx` 中，點擊「一鍵清理退化/重複圖元」按鈕時，**嚴禁直接刪除圖元**！
     - 第一步（預覽階段）：展開「待清理圖元確認清單（Cleanup Confirmation Preview）」，列出每一個待清理圖元的：
       - 短 ID 與圖元類型（如 `LINE #a1b2`、`CIRCLE #c3d4`）
       - 清理原因標籤：`退化極短圖元 (< 1e-4 mm)` 或 `完全重疊重複圖元`
       - 同時呼叫 `selectEntities(cleanupCandidateIds)` 在 3D/2D 視埠中將所有待清理圖元高亮顯示，讓使用者確認不會誤刪合法微小特徵（所有長度/半徑 `>= 1e-4 mm` 且非重疊的合法微小特徵絕對不會被列入 `cleanupCandidateIds`）。
     - 第二步（確認執行與原子回滾）：使用者點擊「確認清理 (Confirm)」後：
       1. 先呼叫 `pushSketchSnapshot()` 保存快照。
       2. 移除待清理圖元及其關聯約束。
       3. 呼叫 `const res = await solveSketch()`，若 `res.status === 'FAILED' || res.status === 'OVER_CONSTRAINED' || res.conflictingConstraints.length > 0` 或發生例外，立即自動呼叫 `undoSketch()` + `await solveSketch()` 還原草圖，並顯示警告訊息。

2. **FreeCAD `SketchObject.h` (L338-L390) `toggleDriving` 驅動/從動切換收斂預檢規格**：
   - FreeCAD 在呼叫 `setDriving(int ConstrId, bool isdriving)` 將參考尺寸（Reference / Driven，`isDriving = false`）切換回驅動尺寸（Driving，`isDriving = true`）時：
     1. 先將該約束的目標數值同步為當前幾何圖元的實際量測值（避免拿過時的舊數值強行驅動導致幾何瞬間變形）。
     2. 執行 PlaneGCS 求解並檢查是否產生 `Overconstrained` 或 `ConflictingConstraints`。
   - **前端 `toggleConstraintDriving(id)` 規格**：
     - 將 `useSketchStore.ts` 的 `toggleConstraintDriving: (id: string) => Promise<boolean>` 改為非同步（或同步切換 + 非同步求解預檢回滾）：
       - **由 `Driving (true)` 切為 `Driven (false)`**：永遠安全（釋放自由度），直接切換 `c.isDriving = false`、執行 `syncDrivenConstraintValues` 並呼叫 `await get().solveSketch()`，回傳 `true`。
       - **由 `Driven (false)` 切回 `Driving (true)`**：
         1. 先呼叫 `get().pushSketchSnapshot()` 記錄快照。
         2. 先呼叫 `syncDrivenConstraintValues` 確保 `c.value` 等於當前幾何實際量測值，再設 `c.isDriving = true`。
         3. 立即呼叫 `const res = await get().solveSketch()`。
         4. 若 `res.status === 'OVER_CONSTRAINED' || res.status === 'FAILED' || res.conflictingConstraints.length > 0`：
            - 自動將該約束退回 `isDriving = false`（或呼叫 `get().undoSketch()` 並重新 `await get().solveSketch()` 恢復乾淨狀態）。
            - 呼叫 `useCadStore.getState().setStatusMessage('無法切換為驅動尺寸：將導致草圖過約束或約束衝突，已自動維持為從動參考尺寸')`。
            - 回傳 `false`。

---

#### 【實作檔案邊界與功能規格】

##### 1. `[EDIT]` `FreeWebCad/src/store/useSketchStore.ts`
- 升級 `toggleConstraintDriving(id: string): Promise<boolean>`：
  - 實作 `Driven -> Driving` 切換時的量測值同步、PlaneGCS 收斂預檢、以及衝突時自動退回 `isDriving = false` 與狀態列提示。

##### 2. `[EDIT]` `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`
- 實作兩階段「一鍵清理退化/重複圖元」安全確認 UI：
  - 新增 `isConfirmingCleanup` 狀態與待清理項目明細列表（顯示每個待清理圖元的類型、短 ID、原因：`退化圖元 (< 1e-4 mm)` / `重疊重複圖元`）。
  - 點擊「預覽並清理...」時開啟確認區塊並呼叫 `selectEntities(cleanupCandidateIds)` 高亮。
  - 點擊「確認移除」時執行快照保存、刪除、求解與失敗自動 `undoSketch()` 回滾；點擊「取消」時關閉確認區塊並清除選取。
- 更新 `toggleConstraintDriving(c.id)` 呼叫端以支援 `async/await`。

##### 3. `[NEW]` `FreeWebCad/src/ui/__tests__/sketchHotkeysAndDrivenGate2C.test.ts`
- 完整覆蓋 `PHASE3_PRECHECK_AGENT_CHECKLIST.md` 第 4.2、4.3、4.4、7.1、7.2 節與 Gate 2.C 所有 UI/狀態自動化測試：
  1. **全域快捷鍵與 `<input>` / `<textarea>` 按鍵隔離測試**：
     - 驗證當焦點位於任何 `<input>` 或 `<textarea>`（如 `DimensionInputPopover`、`FilletPropertyPanel`、`PatternPropertyPanel`、`PolygonPropertyPanel`）時，派發 `Backspace`、`Delete`、`Enter`、`Escape`、`f`、`F`、`d`、`D`、`s`、`S`、`Space` 事件，**絕對不會**觸發草圖圖元刪除、視角縮放或工具切換。
  2. **階梯式 `Esc` 狀態機（4 階段優先順序）測試**：
     - 驗證在草圖模式下連續按下 `Esc` 的嚴格階梯式降級：
       - Step 1：正在繪製多段線/槽口/圓弧（有進行中繪製步驟）時按 `Esc` $\to$ 僅取消當前繪製步驟，工具仍維持原繪製工具，已完成的草圖圖元完好無損。
       - Step 2：無進行中繪製步驟但 `activeTool !== 'SELECT'` 時按 `Esc` $\to$ 切換 `activeTool` 回 `'SELECT'`。
       - Step 3：`activeTool === 'SELECT'` 且 `selectedEntityIds.length > 0` 時按 `Esc` $\to$ 清空選取 `selectedEntityIds = []`。
       - Step 4：`activeTool === 'SELECT'` 且無選取時按 `Esc` $\to$ 安全無副作用（絕不毀損或強制退出草圖）。
  3. **從動尺寸（Driven Dimension）動態回算與 `Driven ⇄ Driving` 衝突預檢自動回退測試**：
     - 建立一固定長度為 `50 mm` 的水平線段（含 Driving `DISTANCE = 50` 與 `HORIZONTAL`），再新增一條同端點的參考距離約束（`isDriving: false`）：
       - 驗證修改 Driving 約束為 `80 mm` 並執行 `solveSketch()` 後，Driven 約束的 `value` 自動動態回算更新為 `80`。
       - 驗證對該 Driven 約束呼叫 `await toggleConstraintDriving(drivenId)` 嘗試切回 `Driving` 時，因會與既有 `DISTANCE = 80` 衝突，系統自動攔截並將其維持為 `isDriving: false`，且草圖求解狀態保持 `SOLVED`（0 衝突）！
  4. **圓弧槽口（Arc Slot）與中心點直槽口（Centerpoint Straight Slot）選取、標註、拖曳與刪除完整互動測試**：
     - 驗證透過 `generateCenterPointSlot` 與 `generateArcSlot` 產生的圖元群組可被正確選取、新增尺寸標註、透過 `dragSolve` 拖曳變形、以及刪除圖元時自動連帶清理關聯約束（無孤兒約束殘留）。
  5. **一鍵拓撲清理安全保護、合法微小特徵保留與 Undo/Redo 測試**：
     - 建立包含：(a) 長度 `0.05 mm`（`>= 1e-4 mm`）的合法微小特徵線段、(b) 長度 `1e-6 mm`（`< 1e-4 mm`）的退化零長度線段、(c) 完全重疊的重複線段。
     - 驗證診斷引擎僅將 (b) 與 (c) 標記為待清理，合法微小特徵 (a) 100% 受到保護不被誤刪；驗證執行清理後呼叫 `undoSketch()` 與 `redoSketch()` 可 100% 完整還原與重做。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any` 或 `@ts-ignore`）。
2. `npx vitest run`：包含新增之 `sketchHotkeysAndDrivenGate2C.test.ts` 在內的所有單元測試 **100% PASS**。
3. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
5. **兩次不過止損機制**：若遇到同一個測試或狀態同步問題連續嘗試修復 2 次仍未解決，必須立即停手並依 `GEMINI.md` 鐵律五回報。
```
