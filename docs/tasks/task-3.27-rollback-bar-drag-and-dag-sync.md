# Task 3.27：特徵樹回溯棒（Rollback Bar）SolidWorks 式即時拖曳互動與 DAG 狀態同步修復

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.25 (Gate 3.C) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.27：特徵樹回溯棒（Rollback Bar）SolidWorks 式即時拖曳互動與 DAG 狀態同步修復

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：純前端 FeatureManager 特徵設計樹互動元件（Pointer Events 拖曳重排）、Zustand 回溯狀態同步與空實體回溯網格清空保護。
   - **零 C++ 讀取**：嚴格遵守 GEMINI.md 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與強制自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/ui/LeftPanel/FeatureManagerTree.tsx`
   - `FreeWebCad/src/store/useCadStore.ts`
   - `FreeWebCad/src/workers/cad/cad.worker.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`
   - `FreeWebCad/e2e/phase3-audit-1-dag-rollback-history.spec.ts`

---

#### 【核心問題與技術目標】

1. **徹底解決問題二（特徵樹中的回溯棒無法滑鼠拉動）**：
   - **現狀根因**：
     - 在 `FeatureManagerTree.tsx` 中，位於特徵清單底部的藍色條 `回溯棒 (Rollback Bar)`（約第 464-478 行）與中段出現的琥珀色 `ROLLBACK` 橫條（約第 312-324 行）均只有靜態 `onClick` 處理（底部點擊切到 `features.length - 1`、行內點擊立即彈回 `-1`），**完全沒有任何指標拖曳（`onPointerDown` / `window` `pointermove` / `pointerup`）或位置即時推算邏輯**，也沒有拖曳調整游標（`cursor-ns-resize`）或橫向落點導引線。
     - 使用者按照 SolidWorks 直覺按住回溯棒往上／往下拉動時完全無反應。
   - **次要狀態瑕疵與既有測試相容要求**：
     - 拖曳回溯後若原先選取了已遭隱藏的下游實體／子面（`selectedIds`、`selectedSubShapes`）或殘留特徵預覽（`previewMeshPayload`），`useCadStore.setRollbackIndex` 目前不會清理它們，容易在視埠留下懸空亮顯。
     - 當回溯棒拉至最上游使用者特徵之上（例如只剩下預設三大基準面，尚無有效 3D 實體處於啟用區間）時，必須確保視埠正確清空 3D 實體網格，同時預設三大基準面（`plane-front`、`plane-top`、`plane-right`）應受保護位於最低回溯上界之上，不致將基準面誤灰階隱藏。
     - **相容性契約**：既有的 Playwright E2E `T3.1-B` 會純單擊文字 `'回溯棒 (Rollback Bar)'` 驗證 `rollbackIndex` 切換，因此實作 Pointer Events 拖曳時必須以 4px 移動門檻區分「純單擊」與「按住拖曳」，100% 相容既有用例！
2. **SolidWorks 標準回溯棒互動體驗**：
   - 使用者按住藍色／琥珀色回溯棒並上下拖曳超過 `4px` 時：
     - 即時掃描特徵清單各列的 `getBoundingClientRect()` 垂直中線，動態高亮候選插入位置（水平藍色導引線＋微縮指示標籤，如「回溯至 `伸長填料1` 之後」或「還原至特徵樹末端」），且即時視覺區分暫時會被回溯灰化的特徵範圍；
     - 放開滑鼠（`pointerup`）時一次性呼叫 `setRollbackIndex(targetIndex)`（拖放於最末列之後則傳入 `-1` 還原至末端），觸發背景 CAD Worker 增量重算，防止拖曳滑過多列時頻繁重複呼叫 OCCT WASM 造成卡頓；
   - 支援在回溯狀態（`rollbackIndex >= 0`）下將指標再拉回更上方、更下方或最底端還原；
   - 補充直覺輔助：在處於 `isSketching` 或 `activePropertyManager !== null` 編輯鎖定期間禁止拖曳回溯並顯示狀態列提示，避免破壞進行中的草圖或特徵面板狀態；於一般狀態下亦保留節點按鈕「回溯至此」與頂／底部快捷操作。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── ui/
│   ├── LeftPanel/
│   │   └── FeatureManagerTree.tsx                         # [EDIT] 實作統一 Pointer Events 可拖曳回溯棒、導引線預覽與 4px 單擊相容
│   └── __tests__/
│       └── rollbackBarDrag.test.tsx                       # [NEW] 驗證回溯棒向上/向下/末端拖曳計算、單擊切換與編輯互斥鎖定
└── store/
    └── useCadStore.ts                                     # [EDIT] setRollbackIndex 清理失效選取/預覽與邊界校正
```

---

#### 【核心技術規格與實作步驟】

##### 1. `FeatureManagerTree.tsx` 全域指標拖曳機制（優於原生 HTML5 Drag）
- 為何採用 **Pointer Events（`onPointerDown` ＋ `window` `pointermove` / `pointerup`）** 而非 HTML5 `draggable="true"`：
  - Chromium 原生 HTML5 drag ghost 會吞掉即時 `pointermove` 與視覺同步，且對 Playwright 滑鼠 drag 操作與自定義水平 Snap Line 渲染不如 Pointer Events 精準可控。
- 節點幾何錨點與最小可回溯索引（Floor Protection）：
  - 在特徵清單每個特徵項目外層容器加上 `data-feature-index={idx}` 與 `data-feature-id={feature.id}`。
  - 計算連續開頭預設基準面的尾端索引 `minRollbackFloor`（即最後一個屬於 `DEFAULT_PLANE_IDS` 且位於清單前段的索引，無預設基準面時為 `0`；使用者最低可將回溯棒拖曳至 `minRollbackFloor`，亦即將所有使用者建模特徵全部回溯隱藏，同時保留三大基準面可供重新開草圖或插入基準面）。
- 拖曳位置演算法（獨立純函式可單元測試匯出，如 `computeRollbackDropTarget`）：
  - 取得每個 `[data-feature-index]` 元素的 `rect = el.getBoundingClientRect()` 與拖曳游標 `clientY`：
    - 若 `clientY >= lastRowRect.bottom - 4`（拖曳至最後一列底部或底部回溯棒區）：候選目標為 `-1`（還原至特徵樹末端）。
    - 否則對各特徵列找出 `clientY` 所跨越的分界：若 `clientY < rowRect.top + rowRect.height / 2`，表示插入於該列 `idx` 之前（即回溯棒停在 `idx - 1` 之後）；否則停在 `idx` 之後。
    - 將候選索引夾限於 `Math.max(minRollbackFloor, candidateIdx)`，且若計算值等於 `features.length - 1`（代表擺在最後一項之後、等同全部特徵啟用），則正規化為 `-1`（避免畫面停在「末項之後卻還顯示為未還原」的歧義；僅純點擊觸發 `T3.1-B` 切換時允許傳 `features.length - 1` 或任意指定值）。
- 視覺回饋與事件區分：
  - 為回溯棒手把設定 `data-testid="rollback-bar-handle"`（底部指示器保留文字 `'回溯棒 (Rollback Bar)'` 與 `title`，確保 `T3.1-B` selector 100% 命中）與 `cursor-ns-resize select-none`。
  - 記住 `startY` 與 `hasDraggedBeyondThreshold`（`Math.abs(e.clientY - startY) >= 4`）：
    - `hasDraggedBeyondThreshold === false` 時放開：`onClick` 正常切換（底部點一下切 `features.length - 1`／再點回 `-1`；行內 `ROLLBACK` 橫條點一下回 `-1`）。
    - `hasDraggedBeyondThreshold === true` 時放開：阻止隨後的 click 觸發，根據 `previewDropTarget` 呼叫 `setRollbackIndex(target)` 並清理拖曳狀態。
  - 拖曳進行中：於 `previewDropTarget` 對應插入間隙渲染醒目的 `2px` 發光藍色／琥珀色導引橫線與浮動文字徽章（`ROLLBACK -> ...`），同時預覽預估將成為灰階的後續特徵列。
  - 若 `isSketching || activePropertyManager !== null`，禁止開始拖曳回溯棒，改透過 `useUIStore.getState().setStatusMessage(...)` 提示「請先完成或取消目前的草圖／特徵編輯再移動回溯棒」。

##### 2. `useCadStore.ts` 回溯狀態清理補強
- 在 `setRollbackIndex(index)` 內：
  - 正規化邊界：若 `index >= 0`，夾限至 `[0, activeBody.features.length - 1]`（若傳入 `< 0` 則設為 `-1`）。
  - 清除過期 UI 選取與預覽：`state.selectedIds = []`、`state.selectedSubShapes = []`、`state.previewMeshPayload = null`、`state.activeFeatureId = null`。
  - 呼叫 `get().recomputeDocument().catch(() => {})` 後，由 `DAGEngine` 重新產出截斷至 `effectiveFeatures` 的網格清單；當所有 3D 實體皆位於回溯棒下方時，`payloads` 不含實體網格（`body.tipFeatureId = null`），視埠乾淨顯示僅存之可見草圖或預設基準面。

##### 3. 單元測試（`rollbackBarDrag.test.tsx`）
- 測試純函式 `computeRollbackDropTarget` 在多種列高與游標 `clientY` 下回傳正確目標（包含拖至中段特徵間、拖回預設基準面底緣夾限保護、拖至底端回歸 `-1`）。
- 使用 React Testing Library 渲染 `FeatureManagerTree`，模擬 `getBoundingClientRect`：
  1. 在底部 `回溯棒 (Rollback Bar)` 觸發 `pointerdown` -> `pointermove`（向上拖過 2 列特徵）-> `pointerup`，驗證呼叫 `useCadStore.getState().setRollbackIndex` 精準回溯至預期中段索引。
  2. 在已顯示的行內 `ROLLBACK` 橫條繼續往上或往下拉至末端，驗證正確更新為更小索引或 `-1`。
  3. 模擬純單擊（位移 `< 4px`），驗證保留切換邏輯不誤判拖曳。
  4. 模擬 `isSketching = true` 時拖曳回溯棒被安全鎖定。

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（嚴禁使用 `any`）。
- [ ] `npx vitest run src/ui/__tests__/rollbackBarDrag.test.tsx src/store/__tests__/stores.test.ts` 全數通過。
- [ ] `npx playwright test e2e/phase3-audit-1-dag-rollback-history.spec.ts` 全數通過（驗證既有用例 `T3.1-B` 零退化）。
- [ ] `npm run build` 正式打包零錯誤。
```
