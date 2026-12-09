# Task 3.11：Phase 1～3 維度二「前端語法與靜態架構」深度審計（TSC + Vite Build + 靜態型別安全與模組依賴正確性檢測）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.9 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.11：Phase 1～3 維度二「前端語法與靜態架構」深度審計（TSC + Vite Build + 靜態型別安全與模組依賴正確性檢測，僅記錄問題至統一登錄冊）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：Phase 1 ～ Phase 3 前端語法、靜態型別安全、模組依賴正確性、Worker 雙執行緒隔離契約與 Immer 不可變狀態安全**唯讀深度審計任務（Audit-Only）**。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
   - **唯讀審計鐵律**：**嚴禁修改 `FreeWebCad/src/` 下任何業務實作檔案**來掩蓋問題！所有檢測發現之型別漏洞、契約斷裂、潛在凍結物件直接突變、未處理 Promise、循環依賴或打包警告，必須詳實寫入統一問題登錄冊 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第二章：Task 3.11 前端語法與靜態架構契約問題清單（`P13-SYNTAX-XX`）】。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、Strict TS Zero-Any、雙執行緒隔離規範）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（前端目錄骨架與資料契約）
   - `docs/MASTER_PLAN.md`
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（統一問題登錄冊）
   - `FreeWebCad/tsconfig.json` & `FreeWebCad/vite.config.ts`
   - `FreeWebCad/src/types/cad.d.ts`
   - `FreeWebCad/src/store/useCadStore.ts`

---

#### 【核心審計目標與檢測規格（維度二：前端語法 TSC + Vite Build）】

請建立前端語法與靜態架構審計測試套件 `FreeWebCad/src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts`，對整個 `FreeWebCad/src/` 進行以下四大維度掃描與編譯審計：

1. **【S-AUDIT-1：TypeScript Strict Mode、Zero-Any 與禁用危險語法靜態掃描】**：
   - 執行 `npx tsc --noEmit`，檢查編譯器零錯誤且 `tsconfig.json` 嚴格開啟 `strict: true`、`noUnusedLocals`、`noUnusedParameters`、`noFallthroughCasesInSwitch`，且正確排除 C++ 參考目錄。
   - 透過 AST / Regex 遞迴掃描 `FreeWebCad/src/**/*.{ts,tsx}`（排除測試 mock 註解）：
     - 檢測是否存在未受控之 `: any`、`as any`、`<any>`、`@ts-ignore` 或 `@ts-nocheck`。
     - 檢測是否存在違反安全規範之 `eval(`、`new Function(`、內建腳本編輯器或 Pyodide 引用。

2. **【S-AUDIT-2：雙執行緒嚴格隔離與零拷貝傳輸契約審計（鐵律三）】**：
   - 掃描主執行緒目錄 `FreeWebCad/src/{ui,viewport,store,io,utils}/**/*.{ts,tsx}`：
     - 驗證主執行緒 **0 次靜態或動態引入** `opencascade.js` 或 `@salusoft89/planegcs`（僅允許 `import type` 或於 `src/workers/` 內載入）。
   - 掃描 `FreeWebCad/src/workers/` 與 `tesselate.ts`：
     - 驗證所有回傳主執行緒之 `TransferableMeshPayload` 均透過 `Comlink.transfer(payload, [...buffers])` 傳遞 `ArrayBuffer`，無任何將頂點/索引轉為普通 JS `number[]` 陣列之違規路徑。
   - 掃描 `FreeWebCad/src/workers/` 內所有 `new oc.*` C++ 物件實例化呼叫：
     - 檢查是否 100% 納入 `OCCTScope`（`scope.track(...)`）或 `ShapeRegistry` 明確生命週期管理，揪出任何未受 `scope.track` 保護的裸 `new oc.*` 呼叫！

3. **【S-AUDIT-3：Zustand + Immer 不可變契約與 UI ⇄ Store ⇄ Worker 介面完整性審計】**：
   - 掃描 `FreeWebCad/src/ui/**/*.{ts,tsx}` 與 `FreeWebCad/src/viewport/**/*.{ts,tsx}`：
     - 檢查是否有任何元件對從 `useCadStore` 取出的唯讀狀態物件（如 `activePropertyManager`、`features[i]`、`sketches[id]`、`entities[id]`、`constraints[id]`）進行直接屬性賦值（例如 `stateObj.xxx = ...`），防止再次發生 `Cannot add/assign to read only property` 之 Immer 凍結崩潰。
     - 對照 `CommandManager`、`FeatureManagerTree`、`HeadsUpViewToolbar`、`StatusBar` 與所有 `PropertyManager` 呼叫的 Store Actions 及 Worker API，檢查是否存在空殼函式（No-op Stub）、未接線的按鈕回呼或型別定義與實際傳參不符之處。

4. **【S-AUDIT-4：Vite 正式打包、模組循環依賴與分塊審計】**：
   - 執行 `npx vite build`，分析打包日誌、Chunk 大小、Worker 獨立打包輸出與 `vite.config.ts` 之 C++ 參考目錄隔離設定（`server.watch.ignored`、`optimizeDeps.exclude`）。
   - 靜態建立 `FreeWebCad/src/` 模組 `import` 有向圖（Directed Graph），檢測是否存在跨模組循環依賴（Circular Dependencies，如 `store` ⇄ `viewport` 或 `ui` ⇄ `workers`）。

5. **【統一問題登錄】**：
   - 將審計過程中發現的所有語法、型別、未受控 `new oc.*`、潛在 Immer 突變、空殼回呼或模組依賴問題，按 `P13-SYNTAX-01`, `P13-SYNTAX-02`... 編號，詳細記錄（含檔案路徑、行號、問題代碼片段與風險等級）至 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第二章】與【零、統計總表】。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/
├── src/workers/__tests__/
│   └── phase1To3SyntaxArchitectureAudit.test.ts               # [NEW] 維度二前端語法、架構契約、裸 OCCT 與循環依賴靜態審計測試
└── test-reports/phase1-to-3-deep-audit/
    └── UNIFIED_FAILURE_REGISTER.md                            # [EDIT] 寫入第二章 P13-SYNTAX-XX 問題記錄與更新統計表
docs/
└── MASTER_PLAN.md                                             # [EDIT] 將 Task 3.11 標記為 [x]
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：**0 errors**。
2. `npx vitest run src/workers/__tests__/phase1To3SyntaxArchitectureAudit.test.ts`：**審計測試完整執行完畢**（所有發現之問題已取證並寫入 `UNIFIED_FAILURE_REGISTER.md`）。
3. `npx vite build`：**正式環境打包完成並記錄分塊指標**。
4. 確認 `FreeWebCad/src/` 下既有業務代碼 `git diff` 為零修改（100% 遵守唯讀審計原則）。
```
