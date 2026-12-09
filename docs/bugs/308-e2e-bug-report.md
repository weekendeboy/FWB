# 電腦輔助立體製圖丙級 15200-1060308（調理機 3 零件）全 UI 模擬 E2E 測試缺陷報告
# File: docs/bugs/308-e2e-bug-report.md

- **測試日期**：2026-11-19
- **執行測試檔**：`FreeWebCad/e2e/exam-308-2-blade.spec.ts`（搭配共用全 UI 輔助器 `FreeWebCad/e2e/helpers/fullUiCadHelper.ts`）
- **測試模式**：100% 純 Playwright 真實 UI 點擊、滑鼠移動與鍵盤輸入（零 Store 注入，`window.__test_bridge__` 僅唯讀換算螢幕像素與讀取健檢資訊）
- **執行結果與自動停損狀態**：
  - 於第一支優先零件 **`308-2 調理機旋轉切刃`（2/3）— Step 1：前基準面外輪廓草圖（`Ø44` 主圓、`5°` 刀尖斜線、`10°` 底部斜切線、`R55` 刀刃大圓弧、`R30` 內凹刀背弧、`R5` 刀背過渡圓弧與「相切」幾何關係套用）** 連續 2 次重跑觸發自動停損規則。
  - 已依規範立即停止後續繪製、完整保存失敗截圖與錯誤日誌，並完成 `FWCsrc`（`FreeWebCad/src/`）深度根因分析與全庫「舉一反三」連帶排查。

---

## 一、保存之截圖與原始錯誤日誌路徑

| 檔案類型 | 路徑 | 說明 |
| :--- | :--- | :--- |
| **停損失敗截圖 (Attempt 1)** | `FreeWebCad/test-results/308/bug-308-2-attempt1-snap-arc-relation-failure.png` | 揭露 `5°/10°` 斜線被強制拉平為 `HORIZONTAL` (`[H]`)、`R5` 三點定弧第 3 點被 `Snap` 吸回鄰近曲線並注入衝突 `[T]`/`[●]` 約束導致圓弧塌縮，以及點選弧中點誤觸約束徽章一次選中 2 個圖元（共 3 個目標）導致「相切」按鈕 `disabled` |
| **停損失敗截圖 (Attempt 2)** | `test-results/308/308-2-stop-loss-failure.png`<br>`FreeWebCad/test-results/308/308-2-stop-loss-failure.png` | 透過 StatusBar 暫關 `Snap` 畫出 `5°/10°` 斜線與 `R5` 圓弧後，於 `SELECT` 模式點選 `R5` 圓弧 `(-19.2, 9.8)` 與 Shift 點選 `Ø44` 圓周 `(0, 22)` 時，因 `Object.values(entities)` 建立順序「先命中即 `break`」兩次皆命中 `Ø44` 大圓並觸發 Toggle 取消選取，變成 `0 個目標` |
| **Playwright 錯誤上下文** | `test-results/308/308-2-error-context.md` | Playwright DOM 快照與 Locator 失敗堆疊原始紀錄 |

### 原始錯誤日誌（Playwright / Store / Solver Snapshot）

```text
1) [chromium] › FreeWebCad\e2e\exam-308-2-blade.spec.ts:32:3 › 15200-1060308 (2/3 調理機旋轉切刃) 全 UI 模擬 E2E 測試 › 完整全 UI 繪製調理機旋轉切刃 (308-2) 並執行 STEP 匯出與開新檔重讀驗證

  Error: expect(locator).toBeEnabled() failed

  Locator:  locator('aside').first().getByRole('button', { name: '相切', exact: true }).first()
  Expected: enabled
  Received: disabled
  Timeout:  3000ms

  Call log:
    - Expect "toBeEnabled" locator('aside').first().getByRole('button', { name: '相切', exact: true }).first() with timeout 3000ms
    - waiting for locator('aside').first().getByRole('button', { name: '相切', exact: true }).first()
      10 × locator resolved to <button disabled type="button" title="約束線段與圓弧/圓形相切，或兩圓弧相切" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-left transition-colors bg-slate-900/40 text-slate-600 border border-slate-800 cursor-not-allowed opacity-50">…</button>
         - unexpected value "disabled"

     at addSketchRelationViaUI (D:\AI test\FWC\FreeWebCad\e2e\helpers\fullUiCadHelper.ts:463:24)
     at D:\AI test\FWC\FreeWebCad\e2e\exam-308-2-blade.spec.ts:155:5
```

- **Attempt 1 視埠與狀態列快照**：
  - `StatusBar`: `拖曳求解完成 | 欠定義 (DOF: 5 | 2/6 完全約束)`
  - `LeftPanel (已選取圖元)`: `3 個目標` ➔ `圓弧本體 (arc-17)`、`圓弧本體 (arc-17)`、`圓周 (circle)`
  - `異常現象`:
    1. 刀尖頂部 `5°` 斜線 `(-45, 23) -> (-38, 22.39)` 被自動強制改為水平線並加上綠色 `[H]` (`HORIZONTAL`) 約束。
    2. 底部 `10°` 斜線 `(-10, -19.60) -> (-14.92, -18.73)` 終點被強制吸回 `Ø44` 圓周上。
    3. `R5` 過渡圓弧 `(-23.5, 6.0) -> (-17.32, 13.56)` 塌縮為橘色衝突點（帶橘色 `[T]` 與 `[●]` 衝突徽章）。
    4. 點擊 `R5` 圓弧中點欲選取該弧時，誤觸中點上的約束徽章，一次選進 2 個圓弧（且兩者名稱皆被截斷顯示為 `圓弧本體 (arc-17)`），再 Shift 點選 `Ø44` 圓周後變成 3 個選取目標，導致「相切」按鈕 `disabled`。
- **Attempt 2 視埠與狀態列快照**：
  - `StatusBar`: `拖曳求解完成 | 欠定義 (DOF: 8 | 1/6 完全約束) | X: 0.00 Y: 22.00 Z: 0.00`
  - `LeftPanel (已選取圖元)`: `0 個目標`
  - `異常現象`:
    1. 點擊 `R5` 圓弧本體 `(-19.2, 9.8)` 時，因該點距離最早建立的 `Ø44` 圓周僅 `0.44 mm`（約 `1.7 px <= PICK_THRESHOLD 12 px`），`sketchSelectHandler.ts` 依 `Object.values(entities)` 建立順序檢查第一個圖元 `Ø44` 圓即判定命中並 `break`，誤選了 `Ø44` 圓而非游標正下方的 `R5` 圓弧。
    2. 接著 Shift 點擊 `Ø44` 圓周 `(0, 22)` 時，`selectTarget` 發現 `Ø44` 已在 `selectedTargets` 中，直接執行 `splice(index, 1)` 取消選取，導致 `已選取圖元` 歸零（`0 個目標`），「相切」按鈕維持 `disabled`。

---

## 二、實測觸發缺陷與「舉一反三」全庫連帶缺陷清冊

| Bug 編號 | 嚴重度 | 觸發零件 / 步驟 | 缺陷標題與根因定位摘要 |
| :--- | :---: | :--- | :--- |
| **`[BUG-308-01]`** | **Blocker (P0)** | `308-2` Step 1.3 & 1.5<br>（連帶影響 `308-1`, `308-3` 所有微小斜線/拔模斜邊） | **水平/垂直幾何推論僅檢查螢幕像素差 `\|sy - refScr.y\| <= 8px` 而未檢查線段夾角，導致 `5°` 與 `10°` 短斜線被強制拉平並鎖死 `HORIZONTAL` 約束**<br>• 根因：`snapInference.ts` (`L820–L841`) 僅判斷 `Math.abs(sy - refScr.y) <= 8` 與 `Math.abs(sx - refScr.x) <= 8`，未檢查線段長度與角度（如 `5°` 長 `7 mm` 線段在螢幕上 `Δy ≈ 2.4 px <= 8 px`），直接將座標強制改為 `y = ref.y` 並由 `sketchDrawToolsHandler.ts` (`L198–L224`) 自動注入 `HORIZONTAL` 約束。 |
| **`[BUG-308-02]`** | **Blocker (P0)** | `308-2` Step 1.7<br>（三點定弧繪製 `R5` 刀背過渡弧） | **三點定弧 (`3-Point Arc`) 第 3 點（弧上通過點 `arcStep === 2`）被 `findSnapInference` 強制吸附至鄰近曲線/起終點，且 `sketchDrawArcTools.ts` 對第 3 點自動注入錯誤的 `TANGENT` / `POINT_ON_CURVE` 約束導致小圓弧塌縮**<br>• 根因：`useSketchOverlayInteraction.ts` (`L290–L331, L358`) 在 `arcStep === 2` 時未排除 `arcStartPt`/`arcEndPt` 端點吸附，將第 3 點吸回鄰近曲線或端點；且 `sketchDrawArcTools.ts` (`L318`) 對第 3 點呼叫 `buildSnapConstraintsForPoint({ entityId: newArc.id, subIndex: -1 }, activeSnapState, true)`，當第 3 點靠近既有圓/弧時自動塞入衝突的 `TANGENT` 或 `POINT_ON_CURVE` 約束。<br>• 舉一反三：`circle3Step === 2`（三點定圓）與 `slotStep === 2`（槽口寬度半徑點 / 三點圓弧槽口）同樣存在起終點未排除吸附導致幾何退化的問題。 |
| **`[BUG-308-03]`** | **Blocker (P0)** | `308-2` Step 1.7<br>（`SELECT` 模式選取相鄰圓弧與圓套用「相切」約束） | **2D 圖元拾取採用 `Object.values(entities)` 建立順序「先命中即 `break`」而非「最小螢幕距離優先」，且約束徽章優先攔截點擊並一次選中多個圖元，導致相鄰圖元無法精準單擊/Shift 多選**<br>• 根因 1：`sketchSelectHandler.ts` (`L304–L314`) 迴圈走訪 `Object.values(entities)`，只要 `hitTestSketchEntityScreen` 在 `12px` 內回傳 `true` 就立即 `break`，未計算並比較哪個圖元離游標最近（Closest-Distance Picking）。在相切區點擊後畫的 `R5` 圓弧時永遠先命中最早畫的 `Ø44` 大圓；再 Shift 點擊大圓時觸發 `selectTarget` (`sketchToolSelectionSlice.ts` `L83–L87`) Toggle 移除，變成 `0 個目標`。<br>• 根因 2：`sketchSelectHandler.ts` (`L82–L104`) 在曲線拾取前優先檢查 `clickedBadge`，而曲線約束徽章錨點位於圓弧中點（`sketchConstraintBadges.ts` `L84–L89`）；點擊小圓弧中點時誤中徽章並呼叫 `selectEntities(clickedBadge.targetEntityIds)` 一次選入 2 個圖元，再 Shift 點選第 2 條曲線時變成 `3 個目標`。<br>• 根因 3：`sketchSelectHandler.ts` (`L106–L300`) 漏掉草圖原點 `'ORIGIN'` `(0, 0)` 拾取，導致 `SELECT` 模式無法選取原點套用重合/水平/垂直關係；且 `L320` 將 `Ctrl+單擊` 直接當成複製圖元（即使滑鼠未拖曳），與 `SketchRelationsPanel.tsx` (`L374`) 提示的「按住 Shift 或 Ctrl 選取圖元」矛盾。<br>• 舉一反三：`dimensionHitTest.ts` (`L80–L260`) 與 `sketchModifyToolsHandler.ts`（`L199` `FILLET`/`CHAMFER`、`L368` `EXTEND`、`L420` `SPLIT`、`L459` `OFFSET`）全部存在相同的 `Object.values(entities)` 先命中即 `break` 缺陷！ |
| **`[BUG-308-04]`** | **Medium (P2)** | `308-2` Step 1.7<br>（左側 `SketchRelationsPanel` 已選取圖元與約束清單） | **`RelationDefinitions.tsx` 以 `t.entityId.slice(0, 6)` 截斷時間戳 ID，導致所有同類圖元顯示完全相同的標籤（如 `圓弧本體 (arc-17)`、`直線本體 (line-1)`）**<br>• 根因：`generateId('arc')` 產生 `arc-1795056...`，`RelationDefinitions.tsx` (`L59`) 與 `SketchRelationsPanel.tsx` (`L136, L172, L270, L309, L469, L511`) 取 `.slice(0, 6)` 後全部變成 `"arc-17"` 或 `"line-1"`，無法辨識不同圖元。 |
| **`[BUG-308-05]`** | **Blocker (P0)** | `308-2` / `308-1` / `308-3` Step 3.3<br>（UI 開新檔清空視埠並匯入 STEP 往返驗證） | **頂部 `CommandManager` 工具列缺少「新建 / 開新檔案 (New Document)」按鈕，且 `OpenFileDialog` 匯入 3D 檔案時未自動退出草圖模式**<br>• 根因 1：`useCadStore.ts` (`L174–L200`) 已實作 `createNewDocument()`，但 `CommandManager.tsx` (`L134–L162`) 僅有「開啟」與「匯出」按鈕，無「新建」按鈕，`hotkeys.ts` 亦無對應快捷鍵，導致使用者無法透過 UI 建立空白新文件。<br>• 根因 2（舉一反三）：當處於 `isSketching === true` 時點擊「新建」或透過 `OpenFileDialog.tsx` (`L29–L75, L149–L190`) 匯入 `.step` / `.fcstd` / `.wcad` 3D 檔案時，未呼叫 `useSketchStore.getState().exitSketch()`，導致舊的 2D 草圖覆疊層殘留於新 3D 模型視埠上。 |
| **`[BUG-308-06]`** | **High (P1)** | `308-2` Step 1.7 & Step 3<br>（2D 草圖圓角 `FILLET` 對圓弧/直線與整圓導圓角） | **2D 草圖圓角工具 (`sketchModifyToolsHandler.ts` & `FilletChamferTool.ts`) 排除 `CIRCLE` 圖元，無法在「整圓 (`Ø44` / `Ø28.4`) 與圓弧/直線」之間建立草圖圓角 (`R5` / `R4`)**<br>• 根因：`sketchModifyToolsHandler.ts` (`L202–L204`) 與 `sketchPointerMoveHover.ts` (`L115–L130`) 限定僅能點選 `LINE` 與 `ARC`，完全忽略 `CIRCLE`，導致丙級試題常見的「先畫主圓再與外部線弧導 `R5` 圓角」標準繪法無法點選主圓。 |
| **`[BUG-308-07]`** | **Medium (P2)** | 3D 特徵樹管理與鍵盤互動<br>（`FeatureManagerTree.tsx` & `hotkeys.ts`） | **左側特徵樹 (`FeatureManagerTree.tsx`) 與全域 `Delete` 鍵 (`hotkeys.ts`) 缺少刪除 3D 特徵 / 草圖節點 (`removeFeature`) 之 UI 按鈕與快捷鍵綁定**<br>• 根因：`useCadStore.ts` (`L355–L382`) 已實作 `removeFeature(id)`，但 `FeatureManagerTree.tsx` (`L557–L675`) 節點操作列漏掉刪除按鈕，且 `hotkeys.ts` (`L215–L239`) `Delete`/`Backspace` 僅處理 `isSketching === true` 分支，在 3D 模式下選取特徵按 `Delete` 完全無反應。 |
