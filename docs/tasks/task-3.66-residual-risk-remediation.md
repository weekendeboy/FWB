# Task 3.66: Task 3.62～3.65 遺留風險與邊界系統性清零修復 (Residual Risk Remediation)

## 任務目標 (Goal)
針對 Task 3.62 ～ Task 3.65 實證驗收報告第四節所揭露之五大類遺留風險進行徹底清理與加固，達成：
1. **`exam-302-1-bottle.spec.ts` 100% 去繞道與標準順序對齊**：消除 `2.06 mm` 殼厚補償、`waitForTimeout(250)`、手動清除放樣預設截面迴圈，還原 `Loft → Neck Revolve → Bottom Groove (6 mm) → Side Deboss (Surface Offset 1.05 mm + CutWithSurface + Mirror + Boolean Cut) → Fillet R5 → Shell 2.0 mm → Fillet R3/R0.9 → Thread → Text` 標準工程樹順序，並啟用完整 `await errorMonitor.assertClean()`。
2. **`LoftPropertyManager` 智慧未消耗草圖預設正序選取與 UI 單測補強**：無預選時優先選取所有未被下游特徵消耗之草圖（依建立正序自動全選 2、3 或 4+ 截面），補齊 `LoftPropertyManager` 正序選取與 `StatusBar` `isRecomputing` 狀態列顯式單測。
3. **三點矩形 (`3POINT`) 自動約束開關一致性**：補上 `useSketchStore.getState().autoConstraintsEnabled` 守衛，與 `LINE` / `PARALLELOGRAM` 行為完全對齊並補齊單測。
4. **多輪廓向量文字布林聯集 (`fuseShapes`) 效能優化與 `vitest.occt.config.ts` RPC 防超時**：優化多子實體複合體 (`TopoDS_Compound`) 與大型基底布林聯集效能及事件迴圈協作 / RPC 穩定度，確保 `exam-302-1-headless.occt.test.ts` Stage 3 在 60 秒 RPC 門檻內以退出碼 `0` 完跑，消除 `[vitest-worker]: Timeout calling "onTaskUpdate"`。
5. **OCCT WASM 記憶體契約與退讓保護加固**：修正 `makeFilletChamfer.ts` 單邊逐一圓角降級路徑回傳未 `untrack` 實例之所有權不一致風險、加固 `makeLoft.ts` `cutLoftWithCoplanarFallback` 真實交集零切除顯式報錯守衛，並補齊 `makeThickSolid.ts` 收斂圓角邊界與 `OCCTScope` 釋放邊界驗證。

---

## 遺留風險追蹤對照表 (Risk Register)

| 編號 | 來源檔案 / 函式 | 問題根因 | 根因修復方案 |
| :--- | :--- | :--- | :--- |
| **DEBT-366-01** | `FreeWebCad/e2e/exam-302-1-bottle.spec.ts` | 仍有 `2.06 mm` 殼厚補償、特徵建構順序調換、`waitForTimeout(250)`、移除放樣截面迴圈與僅測 `pageErrors` 末檢。 | 還原標準順序與原始題目尺寸 (`2.0 mm` 薄殼、`6 mm` 瓶底槽、`1.05 mm` 表面偏移+曲面切除側邊凹雕)，移除強制等待與截面清除迴圈，改用 `await errorMonitor.assertClean()`。 |
| **DEBT-366-02** | `FreeWebCad/src/ui/LeftPanel/LoftPropertyManager.tsx` / `StatusBar.tsx` | 僅取最後 2 張草圖無法自動覆蓋 3～4 截面放樣；且缺乏 `DEBT-302-1-01` / `DEBT-302-1-02` 對應單測。 | 依特徵樹收集未消耗草圖 (`unconsumedSketches`) 並於無選取時依正序全選；新增 `LoftPropertyManager` 正序預設選取與 `StatusBar` 重算中指標單元測試。 |
| **DEBT-366-03** | `FreeWebCad/src/viewport/sketchOverlay/sketchDrawToolsHandler.ts` | `RECT` `3POINT` 模式下自動附加首邊 `HORIZONTAL` / `VERTICAL` 約束未讀取 `autoConstraintsEnabled`。 | 比照 `LINE` 與 `PARALLELOGRAM` 加上 `autoConstraintsEnabled` 判斷守衛並新增測試。 |
| **DEBT-366-04** | `FreeWebCad/src/workers/cad/operations/booleanOps.ts` / `vitest.occt.config.ts` | 多字元文字 `Compound` 一次 `BRepAlgoAPI_Fuse_3` + 複雜瓶身超過 60s 阻塞，觸發 Vitest `onTaskUpdate` RPC Timeout (Exit 1)。 | 針對多獨立子實體 `Compound` 進行幾何加速 / 分批容錯融合實測優化並確認體積零誤差，同時強化 `vitest.occt.config.ts` 執行穩定度確保全域與單檔測試皆以 Exit 0 通過。 |
| **DEBT-366-05** | `makeFilletChamfer.ts` / `makeLoft.ts` / `makeThickSolid.ts` | (1) `makeFilletChamfer.ts` L693 回傳 `scope.track` 實例違反 untracked 契約；(2) `makeLoft.ts` `cutLoftWithCoplanarFallback` 雙向 `±0.001` 皆失敗時靜默退回未切除形體；(3) `findCollapsingFilletFaces` 邊界缺驗證。 | (1) L693 回傳前呼叫 `scope.untrack(currentShape)`；(2) 當工具與基底確實重疊卻完全無切除量時顯式拋錯防止靜默失敗；(3) 補齊對應 OCCT 邊界與零洩漏單測。 |

---

## 修改與驗證範圍
- `FreeWebCad/src/ui/LeftPanel/LoftPropertyManager.tsx`
- `FreeWebCad/src/viewport/sketchOverlay/sketchDrawToolsHandler.ts`
- `FreeWebCad/src/workers/cad/operations/booleanOps.ts`
- `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts`
- `FreeWebCad/src/workers/cad/operations/makeLoft.ts`
- `FreeWebCad/vitest.occt.config.ts`（視 RPC/Worker 需求調整）
- `FreeWebCad/e2e/exam-302-1-bottle.spec.ts`
- 新增單測與 OCCT 測試：`FreeWebCad/src/ui/__tests__/task366UiAndSketchRemediation.test.tsx`、`FreeWebCad/src/workers/__tests__/task366ResidualRiskRemediation.occt.test.ts`

---

## 自我檢查閘門 (Self-Check Gate)
1. `npx.cmd tsc --noEmit` 零型別錯誤（Exit Code 0）。
2. `npm.cmd run test` 全數通過（Exit Code 0）。
3. `npm.cmd run test:occt` 全數通過且無 `Timeout calling "onTaskUpdate"`（Exit Code 0）。
4. Playwright E2E（含 `exam-302-1`、`exam-308-1`、`exam-308-2`、`exam-308-3`）全數通過（Exit Code 0）。
5. `npm.cmd run build` 正式打包零錯誤（Exit Code 0）。
