# Task 2.15：求解診斷面板閉環（衝突／冗餘一鍵移除）、畫布幾何約束徽章與欠定義圖元選取

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.14 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.15：求解診斷面板閉環（衝突／冗餘一鍵移除）、畫布幾何約束徽章與欠定義圖元選取

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端 React UI 面板 / Zustand 狀態管理 / Canvas 2D 視埠約束徽章繪製與互動任務。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與 SolidWorks UX 對齊要求）
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.3 節 SolidWorks UI 佈局、第 2.2 節草圖資料契約）
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`（重點閱讀 Task 2.15 規格與包含的 ID：`D1`, `D2`, `C9`, `C5`, `B17`）
   - `FreeWebCad/src/store/useSketchStore.ts`（閱讀 `conflictingConstraintIds`、`redundantConstraintIds`、`partiallyRedundantConstraintIds`、`entityDofMap`、`resetSketch`）
   - `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx`（全檔閱讀，重點關注現有幾何關係清單與診斷區塊）
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（閱讀 Canvas 渲染迴圈與滑鼠點擊選取邏輯）
   - `FreeWebCad/src/ui/StatusBar/StatusBar.tsx`（閱讀草圖定義狀態顯示）

---

#### 【FreeCAD Sketcher & SolidWorks UX 規格對照摘要】

1. **求解器衝突／冗餘／部分冗餘診斷面板閉環（`D1`）**：
   - 目前 `PlaneGCSSolver` 已計算並將 `conflictingConstraintIds`、`redundantConstraintIds` 與 `partiallyRedundantConstraintIds` 存入 `useSketchStore`，但 `SketchRelationsPanel.tsx` 尚未將其渲染出來。
   - **UI 呈現與一鍵修復規格**：
     - 當 `conflictingConstraintIds.length > 0 || redundantConstraintIds.length > 0 || partiallyRedundantConstraintIds.length > 0` 時，在 `SketchRelationsPanel.tsx` 頂部醒目顯示**「求解器過定義 / 衝突診斷（Solver Diagnostics）」**紅色/橘色警示卡片：
       - 列出每一條衝突（`CONFLICT`）、冗餘（`REDUNDANT`）或部分冗餘（`PARTIAL`）約束的類型、短 ID 與關聯圖元標籤。
       - 點擊任一異常約束項目時，自動呼叫 `selectEntities(...)` 在視埠高亮其關聯圖元並選取該約束。
       - 提供**「一鍵自動移除冗餘約束（Auto-Remove Redundant）」**按鈕：點擊時先呼叫 `pushSketchSnapshot()`，移除所有 `redundantConstraintIds` 與 `partiallyRedundantConstraintIds` 中的約束並呼叫 `await solveSketch()`，使草圖瞬間恢復 `SOLVED`。
       - 在「現有幾何關係（Existing Relations）」列表中，若某條約束位於 `conflictingConstraintIds` 或 `redundantConstraintIds` 中，其列背景與標籤以醒目玫瑰紅（Rose）標示。

2. **個別圖元自由度選取（`D2`）與一鍵清空草圖（`B17`）**：
   - **選取尚有自由度的圖元（Select Under-constrained Entities）**：
     - 在 `useSketchStore.ts` 新增 Action：`selectUnderConstrainedEntities: () => string[]`：
       - 遍歷 `Object.keys(entities)`，篩選出 `entityDofMap[id] === false`（即尚有自由度、視埠著亮藍色）的所有圖元 ID，呼叫 `selectEntities(underIds)` 並回傳該 ID 陣列。
     - 在 `SketchRelationsPanel.tsx` 與底部 `StatusBar.tsx`（當點擊 `欠定義 (DOF: n)` 狀態文字時）綁定呼叫 `selectUnderConstrainedEntities()`，讓使用者能一鍵找出草圖中還沒完全定義的藍色圖元！
   - **清除全部幾何／約束（`B17` Clear All Geometry / Constraints）**：
     - 在 `useSketchStore.ts` 新增 `clearAllConstraints: () => Promise<void>` 與 `clearAllSketchContent: () => void`（執行前皆先呼叫 `pushSketchSnapshot()` 確保可透過 `Ctrl+Z` 100% 復原！）。
     - 在 `SketchRelationsPanel.tsx` 提供「清除全部約束」與「清空草圖幾何」安全按鈕。

3. **約束啟用／停用 UI 開關（`C5`）、重新命名與分類過濾（`C9`）**：
   - 在 `SketchRelationsPanel.tsx` 的「現有幾何關係」區塊：
     - 新增分類篩選標籤頁：`全部 (All)` | `幾何 (Geometric)` | `尺寸 (Dimensional)` | `參考/停用 (Driven/Inactive)`。
     - 每條約束列旁提供「啟用/停用（Active Toggle）」開關按鈕（呼叫 `toggleConstraintActive(c.id)`）；停用的約束以半透明斜體與灰色徽章顯示。
     - 支援為約束設定自訂名稱 `c.name`（例如將 `DISTANCE` 命名為 `Width`），並在列表中顯示。

4. **視埠畫布幾何約束圖示徽章（`C9` Canvas Constraint Icons）**：
   - 在 `SketchOverlay.tsx` 新增 `showConstraintIcons: boolean`（預設 `true`，存於 `useSketchStore`）渲染層：
     - 針對當前草圖中非尺寸類的幾何約束（`HORIZONTAL` `-`、`VERTICAL` `|`、`COINCIDENT` `●`、`TANGENT` `⊙`、`PARALLEL` `//`、`PERPENDICULAR` `⊥`、`EQUAL_LENGTH` / `EQUAL_RADIUS` `=`、`SYMMETRIC` `÷`、`FIXED` / `BLOCK` `⚓`、`MIDPOINT` `◈`），計算其關聯圖元的代表螢幕位置（例如直線中點偏移、重合端點偏移），在 2D Canvas 上繪製 SolidWorks 風格的圓角小方塊徽章（正常為翠綠底白字；選取為亮黃底；衝突為紅底；停用為灰底）。
     - 支援在 `SELECT` 模式下點擊畫布上的約束徽章選取該約束（存入 `useSketchStore.selectedConstraintId`），按下 `Delete` 鍵即可直接刪除被選取的約束並重算草圖！

---

#### 【實作檔案邊界與功能規格】

##### 1. `[EDIT]` `FreeWebCad/src/store/useSketchStore.ts`
- 在 `SketchState` 新增：
  - `selectedConstraintId: string | null;`
  - `showConstraintIcons: boolean;`（預設 `true`）
- 在 `SketchActions` 新增並實作：
  - `selectConstraint: (id: string | null) => void;`
  - `setShowConstraintIcons: (show: boolean) => void;`
  - `selectUnderConstrainedEntities: () => string[];`
  - `removeRedundantConstraints: () => Promise<number>;`
  - `clearAllConstraints: () => Promise<void>;`
  - `clearAllSketchContent: () => void;`
  - `renameConstraint: (id: string, name: string) => void;`
- 在 `deleteSelectedEntities`（或 `hotkeys.ts` 的 `Delete` 處理）中：若 `selectedConstraintId !== null` 且無選取圖元，按 `Delete` 鍵會刪除 `selectedConstraintId` 並觸發 `solveSketch()`。

##### 2. `[EDIT]` `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx` & `FreeWebCad/src/ui/StatusBar/StatusBar.tsx`
- 在 `SketchRelationsPanel.tsx`：
  - 頂部新增「求解器衝突／冗餘診斷卡片」與「一鍵移除冗餘約束」按鈕。
  - 新增「選取欠定義圖元 (Select Under-Constrained)」、「清除全部約束」、「清空全部圖元」工具列按鈕。
  - 在「現有幾何關係」區塊新增分類 Filter（`ALL` / `GEOMETRIC` / `DIMENSION` / `INACTIVE`）、每列新增 `isActive` 切換按鈕與名稱編輯支援。
- 在 `StatusBar.tsx`：
  - 當草圖處於 `UNDER_CONSTRAINED` 時，讓 `欠定義 (DOF: {dof})` 狀態バッジ可點擊，點擊後呼叫 `selectUnderConstrainedEntities()` 並在狀態列提示已選取的欠定義圖元數量。

##### 3. `[EDIT]` `FreeWebCad/src/viewport/SketchOverlay.tsx`
- 匯出純計算輔助函式 `computeConstraintBadgePositions(entities, constraints)`（供單元測試直接驗證徽章座標與符號映射）：
  - 為每條幾何約束計算 2D 草圖空間錨點與對應符號文字（`H`, `V`, `⊥`, `//`, `=`, `T`, `◎`, `M`, `S`, `F`），同一位置有多個約束時自動水平排列偏移防止重疊。
- 在 Canvas 渲染迴圈中（當 `showConstraintIcons === true` 時）繪製約束徽章，並在滑鼠點擊與懸停時支援拾取 `selectedConstraintId`。

##### 4. `[NEW]` `FreeWebCad/src/ui/__tests__/sketchDiagnosticsUI.test.ts`
- 撰寫完整單元與整合測試驗證：
  1. **衝突與冗餘診斷及 `removeRedundantConstraints` 一鍵修復測試**：
     - 建立一條直線並同時施加兩條重複的 `HORIZONTAL` 約束（觸發 `redundantConstraintIds`），驗證呼叫 `await removeRedundantConstraints()` 後自動移除冗餘約束且 `solverStatus` 恢復為 `'UNDER_CONSTRAINED'` / `'FULLY_CONSTRAINED'`。
  2. **`selectUnderConstrainedEntities` 自由度圖元選取測試**：
     - 建立一條完全固定的直線（`FIXED`）與一條未固定的自由直線，執行 `solveSketch()` 後呼叫 `selectUnderConstrainedEntities()`，驗證僅未固定的自由直線被精確選入 `selectedEntityIds`。
  3. **`toggleConstraintActive`、`renameConstraint`、`clearAllConstraints`、`clearAllSketchContent` 與 Undo/Redo 測試**：
     - 驗證清空約束或清空全部幾何後，呼叫 `undoSketch()` 可 100% 無損還原所有圖元與約束。
  4. **`computeConstraintBadgePositions` 畫布約束徽章位置與符號計算測試**：
     - 驗證各類幾何約束能正確生成對應的符號標籤與非重疊錨點座標。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any` 或 `@ts-ignore`）。
2. `npx vitest run`：包含新增之 `sketchDiagnosticsUI.test.ts` 在內的所有單元測試 **100% PASS**。
3. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
5. **兩次不過止損機制**：若遇到同一個測試或狀態同步問題連續嘗試修復 2 次仍未解決，必須立即停手並依 `GEMINI.md` 鐵律五回報。
```
