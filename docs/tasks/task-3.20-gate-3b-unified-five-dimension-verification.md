# Task 3.20：Gate 3.B 階段一至階段三五維度審計測試全數轉正（Hard Assertions 100% PASS）與終局放行簽核

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.16, Task 3.17, Task 3.18, Task 3.19 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.20：Gate 3.B 階段一至階段三五維度審計測試全數轉正（Hard Assertions 100% PASS）與終局放行簽核（正式解鎖 Phase 4：Task 4.1）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：Gate 3.B 終局品質驗收閘門任務。
   - **零業務代碼偷改（測試憲法鐵律一）**：本任務為驗收閘門模式，**嚴禁修改 `FreeWebCad/src/` 下任何非測試之生產業務程式碼**來偽造通過！
   - **全面升級硬斷言（Hard Assertions）**：將審計階段之診斷型/軟性斷言測試全面轉為嚴格硬斷言（例如：明確斷言 `dof === 4`、`conflictingConstraints.length === 0`、`status === 'SOLVED'`、面積誤差 `< 0.1%`、`meshPayloads.length > 0`、`opacity === 1.0`），全數 100% 綠燈後方可簽署放行。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與收工自我檢查閘門）
   - `TESTING_CONSTITUTION.md`（終局驗收硬斷言加固原則）
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（確認 30 項缺陷修復狀態）
   - 7 大審計測試套件：
     - `FreeWebCad/src/workers/__tests__/phase1To3GeometryJacobianAudit.occt.test.ts`
     - `FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts`
     - `FreeWebCad/e2e/phase1-to-3-audit-navigation.spec.ts`
     - `FreeWebCad/e2e/phase1-to-3-audit-viewport-visual.spec.ts`
     - `FreeWebCad/src/viewport/__tests__/phase1To3MeshVisualAudit.test.ts`
     - `FreeWebCad/e2e/phase1-to-3-audit-cdp-fuzzing.spec.ts`
     - `FreeWebCad/src/workers/__tests__/phase1To3ExtremeFuzzingAudit.test.ts`

---

#### 【核心驗收目標與轉正規格（Gate 3.B 全量回歸）】

1. **【步驟一：7 大審計測試檔案診斷模式轉為嚴格硬斷言】**
   - 走訪 7 大測試檔案，移除所有臨時診斷輸出、`try/catch` 軟吸收或放寬的條件檢查，全面替換為嚴格的 `expect(...).toBe(...)` 或 `expect(...).toEqual(...)` 硬斷言：
     - **底層幾何**：驗證 `dragSolve` 在獨立連通分量下 100% 成功移動圖元；TNP 大尺度放大時 `matchScore < 1.0` 且精確尋回；相切圓孔成面 `face.IsNull() === false` 且 `BRepCheck_Analyzer.IsValid_1() === true`；STEP 匯出產生有效二進位數據。
     - **前端語法與架構**：驗證模組有向圖中循環依賴條數為 0；`useSketchStore` 對 `viewport/tools/` 依賴為 0；所有 2D 面板 `useEffect` 依賴陣列完整。
     - **互動導航 E2E**：驗證 ConfirmationCorner 在等距/陣列工具下點擊綠勾成功套用且不退出草圖；`S` 鍵呼出快捷工具列；`Space` 鍵呼出視角對齊面板；`D` 鍵瞬移確認角落至游標旁；StatusBar 包含 `fx` 按鈕；CommandManager 無空殼且標準結合正確響應。
     - **視埠視覺與水密細分**：驗證切換 `HIDDEN_EDGES` 後切回 `SHADED_EDGES` 材質透明度 100% 恢復為 `1.0`；預覽材質 `side === THREE.FrontSide` 且深度排序正確；大半徑圓弧邊線段數隨弦高差動態增至 90 段以上，邊界無脫節裂縫；草圖原點為空心符號。
     - **極端邊界與記憶體**：驗證 `createNewDocument` 後快取清空、Worker 形體釋放且歷史清空；`removeFeature` 後 `ShapeRegistry.size` 準確遞減，零孤兒形體；無效幾何參數下上游實體網格維持顯示，視埠不黑屏。

2. **【步驟二：統一問題登錄冊狀態驗收更新】**
   - 檢查 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`：
     - 確認第一章至第五章全部 30 項缺陷的狀態欄全數由 `CONFIRMED` 變更為 `RESOLVED`。
     - 於【第零章】更新驗收結論，記錄「30/30 缺陷全數修復通過」。

3. **【步驟三：Master Plan 正式簽核放行】**
   - 於 `docs/MASTER_PLAN.md` 中將 `Task 3.16`、`Task 3.17`、`Task 3.18`、`Task 3.19`、`Task 3.20` 狀態標記為 `[x]`。
   - 簽署 Gate 3.B 通過備註，正式宣佈階段一至階段三技術債徹底清零，正式解鎖授權進入 Phase 4（Task 4.1 組裝件實例化記憶體共享架構）。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/
├── src/
│   ├── workers/__tests__/
│   │   ├── phase1To3GeometryJacobianAudit.occt.test.ts        # [EDIT] 硬斷言轉正
│   │   ├── phase1To3SyntaxArchitectureAudit.test.ts           # [EDIT] 硬斷言轉正
│   │   └── phase1To3ExtremeFuzzingAudit.test.ts               # [EDIT] 硬斷言轉正
│   └── viewport/__tests__/
│       └── phase1To3MeshVisualAudit.test.ts                   # [EDIT] 硬斷言轉正
├── e2e/
│   ├── phase1-to-3-audit-navigation.spec.ts                   # [EDIT] 硬斷言轉正
│   ├── phase1-to-3-audit-viewport-visual.spec.ts              # [EDIT] 硬斷言轉正
│   └── phase1-to-3-audit-cdp-fuzzing.spec.ts                  # [EDIT] 硬斷言轉正
└── test-reports/phase1-to-3-deep-audit/
    └── UNIFIED_FAILURE_REGISTER.md                            # [EDIT] 30 項問題標註 RESOLVED
docs/
└── MASTER_PLAN.md                                             # [EDIT] 簽核 Gate 3.B 解鎖 Phase 4
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. 執行 `npx tsc --noEmit`，零型別錯誤。
2. 執行 `npm run test:occt`，全數 PASS。
3. 執行 `npx vitest run`，全數 PASS。
4. 執行 `npm run test:e2e`，全數 PASS。
5. 執行 `npx vite build`，正式構建零錯誤。
```
