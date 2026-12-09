# Task 2.18：草圖驗證自動補重合（Auto-Repair Coincidences）、成面失敗圖元定位、格線／吸附開關與特徵樹顯隱連動

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.17 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.18：草圖驗證自動補重合（Auto-Repair Coincidences）、成面失敗圖元定位、格線／吸附開關與特徵樹顯隱連動

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：草圖拓撲驗證與自動補重合（`D3`）+ CAD Worker 成面失敗圖元 ID 回溯定位（`G3`）+ 視埠格線與吸附開關持久化（`E1`, `E2`, `E8`）+ `Ctrl+A` 全選（`B15`）+ 特徵樹隱藏連動（`F3`）。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與自我檢查閘門）
   - `docs/ARCHITECTURE_MAPPING.md`（第 1.3 節 SolidWorks UI 佈局、第 2.2 節草圖資料契約）
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`（重點閱讀 Task 2.18 規格與包含的 ID：`D3`, `G3`, `E1`, `E2`, `B15`, `F3`）
   - `FreeWebCad/src/viewport/SketchDiagnostics.ts`（全檔閱讀，重點關注開放端點檢測與 `DIAGNOSTIC_TOLERANCE`）
   - `FreeWebCad/src/workers/cad/operations/makeWireFace.ts`（閱讀線框組裝與開放輪廓錯誤拋出邏輯）
   - `FreeWebCad/src/ui/StatusBar/StatusBar.tsx`（閱讀底部狀態列結構）
   - `FreeWebCad/src/viewport/SketchOverlay.tsx`（閱讀格線繪製與 `GRID` / 物件吸附推論）
   - `FreeWebCad/src/utils/hotkeys.ts`（閱讀全域鍵盤快捷鍵）
   - `FreeWebCad/src/viewport/CADViewport.tsx` & `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx`（閱讀特徵 `isVisible` 狀態與視埠網格顯示）

---

#### 【FreeCAD Sketcher & SolidWorks 規格對照摘要】

1. **草圖驗證：缺漏重合檢測與一鍵自動補齊（`D3` Validate Sketch — Missing Coincidences）**：
   - FreeCAD Sketcher 的 `Validate Sketch` 工具可在指定容差（例如 `0.0001 mm` ～ `0.1 mm`，預設 `0.05 mm`）內掃描所有距離極近但尚未建立 `COINCIDENT` 約束的開放端點對，並一鍵自動補上重合約束。
   - **演算法規格（`SketchDiagnostics.ts`）**：
     - 新增並匯出 `findMissingCoincidences(entities: Record<string, SketchEntity>, constraints: Record<string, SketchConstraint>, maxGap = 0.05): Array<{ target1: ConstraintTarget; target2: ConstraintTarget; distance: number; midpoint: Point2D }>`：
       1. 收集所有非建構圖元（`LINE`、`ARC`）的端點 `(entityId, subIndex: 0 | 1, point: Point2D)`。
       2. 建立既有 `COINCIDENT` 約束的無向鄰接表（若兩端點已經直接或間接透過 `COINCIDENT` 連接，則跳過）。
       3. 找出所有距離 $0 \le d \le \text{maxGap}$ 且不屬於同一圖元（或同一圓弧首尾閉合除外）的未連接端點對，按距離由小到大排序並做貪婪配對（避免單一端點重複配對造成過約束）。
     - 新增並匯出 `autoRepairMissingCoincidences(entities, constraints, maxGap = 0.05)`：
       - 將配對成功的端點座標預先對齊至其中點 `midpoint`，並產出對應的驅動 `COINCIDENT` 約束陣列！
     - 在 `useSketchStore.ts` 新增 `repairMissingCoincidences: (maxGap?: number) => Promise<number>`（含 `pushSketchSnapshot` 與 `solveSketch`），並在 `SketchRelationsPanel.tsx` 的拓撲診斷區塊提供「一鍵自動縫合微小縫隙 / 補齊重合」按鈕。

2. **CAD Worker 成面失敗時精確回傳問題圖元 ID 與座標（`G3` Wire/Face Error Entity Localization）**：
   - 在 `FreeWebCad/src/workers/cad/operations/makeWireFace.ts` 中：
     - 擴充 `Segment2D` 保存原始圖元 ID `sourceEntityId: string`。
     - 當發現開放端點（度數為 1，無法組裝為封閉 `TopoDS_Wire`）或 `BRepBuilderAPI_MakeFace` 失敗時，在拋出的 `Error` 訊息中明確附帶問題圖元 ID 與 2D 座標（例如：`Sketch profile is open: entity [line-1] at (10.000, 20.000) is not closed`），並提供結構化輔助函式 `extractOpenProfileEntityIds(entities)`，讓前端在成面失敗時能自動高亮閃爍未閉合的草圖圖元！

3. **2D 草圖格線（Grid）、格線吸附與物件吸附開關（`E1` & `E2`）**：
   - 在 `useSketchStore.ts` 新增狀態與 Actions：
     - `showGrid: boolean`（預設 `true`）
     - `gridSnapEnabled: boolean`（預設 `false`，避免干擾自由繪圖，開啟時吸附至 `gridSize` 倍數格點）
     - `gridSize: number`（預設 `10` mm，支援 `1`, `5`, `10`, `25` mm）
     - `autoConstraintsEnabled: boolean`（預設 `true`；當設為 `false` 時，繪圖時僅吸附座標或自由落點，不自動寫入 `HORIZONTAL` / `VERTICAL` / `COINCIDENT` 約束）
     - 支援將上述偏好設定（`snapEnabled`、`showGrid`、`gridSnapEnabled`、`gridSize`、`autoConstraintsEnabled`）同步持久化至 `localStorage`（在 Node/Vitest 無 `localStorage` 環境下安全 fallback）。
   - 在 `StatusBar.tsx`（草圖模式下）新增快捷切換膠囊按鈕：
     - `Grid`（顯示/隱藏格線）、`Grid Snap`（格點吸附）、`Snap`（物件幾何吸附）、`Auto-Constrain`（自動幾何約束）。
   - 在 `SketchOverlay.tsx`：
     - 當 `showGrid === true` 時，依據當前草圖平面與相機縮放比例，在 2D Canvas 上繪製淡灰色的次格線與主格線（每 5 格加粗）及原點紅綠軸線。
     - 在 `findSnapInference` 中尊重 `snapEnabled` 與 `gridSnapEnabled` 開關；在 `buildSnapConstraintsForPoint` 中尊重 `autoConstraintsEnabled` 開關。

4. **全選快捷鍵 `Ctrl + A`（`B15`）與特徵樹草圖／實體顯示隱藏連動（`F3`）**：
   - **`Ctrl + A` 全選草圖圖元**：
     - 在 `hotkeys.ts` 中，當 `isSketching === true` 且焦點不在輸入框時，按下 `Ctrl + A`（或 `Cmd + A`）自動呼叫 `e.preventDefault?.()` 並將當前草圖所有圖元 `Object.keys(entities)` 選入 `selectedEntityIds`。
   - **特徵樹 `isVisible` 與 3D 視埠連動（`F3`）**：
     - 檢查 `FeatureManagerTree.tsx` 中的眼睛圖示切換（`toggleFeatureVisibility`）與 `CADViewport.tsx`，確保當使用者將某個特徵或草圖節點的 `isVisible` 切換為 `false` 時，3D 視埠對應的預覽/網格與背景草圖線條即時同步隱藏或顯示。

---

#### 【實作檔案邊界與功能規格】

##### 1. `[EDIT]` `FreeWebCad/src/viewport/SketchDiagnostics.ts`
- 新增並匯出 `findMissingCoincidences` 與 `autoRepairMissingCoincidences`。

##### 2. `[EDIT]` `FreeWebCad/src/workers/cad/operations/makeWireFace.ts`
- 在 `Segment2D` 記錄 `sourceEntityId: string`，並在開放線框或成面失敗時於錯誤訊息中回報具體 `sourceEntityId` 與端點座標。

##### 3. `[EDIT]` `FreeWebCad/src/store/useSketchStore.ts` & `FreeWebCad/src/ui/StatusBar/StatusBar.tsx` & `FreeWebCad/src/viewport/SketchOverlay.tsx`
- 在 `useSketchStore.ts` 新增 `showGrid`、`gridSnapEnabled`、`gridSize`、`autoConstraintsEnabled` 與 `repairMissingCoincidences`、`selectAllEntities`。
- 在 `StatusBar.tsx` 新增草圖模式下的 `Grid` / `Snap` / `Auto-Constrain` 快捷開關按鈕。
- 在 `SketchOverlay.tsx` 實作 2D 草圖格線繪製與吸附開關連動。

##### 4. `[EDIT]` `FreeWebCad/src/utils/hotkeys.ts` & `FreeWebCad/src/ui/LeftPanel/SketchRelationsPanel.tsx` & `FreeWebCad/src/viewport/CADViewport.tsx`
- 在 `hotkeys.ts` 補齊草圖模式下 `Ctrl+A` 全選圖元。
- 在 `SketchRelationsPanel.tsx` 補齊「自動補齊缺漏重合」按鈕。
- 在 `CADViewport.tsx` 確保特徵/Body 的 `isVisible === false` 正確反映於 Three.js Mesh `visible` 屬性。

##### 5. `[NEW]` `FreeWebCad/src/viewport/__tests__/validateSketchAndGridSnap.test.ts`
- 撰寫完整單元測試覆蓋：
  1. **`findMissingCoincidences` 與 `autoRepairMissingCoincidences` 自動補重合測試**：
     - 建立一個四角存在 $0.02\text{ mm}$ 微小縫隙的未閉合矩形（4 個開放角隅、8 個開放端點），驗證 `findMissingCoincidences` 精確找出 4 對缺漏重合，執行 `repairMissingCoincidences` 並經 PlaneGCS 求解後，4 對端點完全閉合（開放端點數降為 `0`）且 `status === 'SOLVED'`！
     - 驗證距離超過 `maxGap`（如 $2.0\text{ mm}$）的刻意開放缺口**不會**被誤連。
  2. **成面開放輪廓錯誤回溯圖元 ID 測試**：
     - 驗證未封閉折線送入 `makeWireFace` 時，錯誤訊息精確包含開放端的圖元 ID。
  3. **格線吸附（`gridSnapEnabled`）、物件吸附開關（`snapEnabled`）與自動約束開關（`autoConstraintsEnabled`）測試**：
     - 驗證開啟 `gridSnapEnabled`（`gridSize = 10`）時，游標 `(11.2, 19.4)` 精確吸附至格點 `(10, 20)`；驗證關閉 `autoConstraintsEnabled` 時，`buildSnapConstraintsForPoint` 回傳空陣列 `[]`。
  4. **`Ctrl + A` 全選快捷鍵測試**：
     - 驗證在草圖模式下派發 `Ctrl + A` 事件時，所有圖元 ID 被完整選入 `selectedEntityIds`。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**（嚴禁使用 `any` 或 `@ts-ignore`）。
2. `npx vitest run`：包含新增之 `validateSketchAndGridSnap.test.ts` 在內的所有單元測試 **100% PASS**。
3. `npm.cmd run test:occt`：所有 OCCT WASM 測試 **100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
5. **兩次不過止損機制**：若遇到同一個測試或狀態問題連續嘗試修復 2 次仍未解決，必須立即停手並依 `GEMINI.md` 鐵律五回報。
```
