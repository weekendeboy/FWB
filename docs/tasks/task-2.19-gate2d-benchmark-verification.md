# Task 2.19：Gate 2.D 階段二終局大草圖效能基準（200+ 圖元）、WASM 長跑零洩漏驗證與文件同步（正式解鎖 Phase 3）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 2.14, Task 2.15, Task 2.16, Task 2.17, Task 2.18 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.19：Gate 2.D 階段二終局大草圖效能基準（200+ 圖元）、WASM 長跑零洩漏驗證與文件同步（正式解鎖 Phase 3）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：200+ 圖元大草圖 PlaneGCS 求解與拖曳效能基準量測（`D6`）+ WASM 記憶體長跑零洩漏驗證 + 架構字典與主計畫文件同步（Gate 2.D 終局放行）。
   - **零 C++ 讀取**：依據 `GEMINI.md` 鐵律一第 3 條，本任務**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `OCCT/` 下的任何 `.h` / `.hxx` / `.cpp` 檔案**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（確認五大鐵律與強制自我檢查閘門）
   - `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`（閱讀第 3 節 Task 2.19 規格與 `D6` 指標）
   - `docs/ARCHITECTURE_MAPPING.md`（準備同步 Task 2.14 ～ Task 2.18 所有新增檔案與資料契約）
   - `docs/ISSUES_AND_SOLUTIONS.md`（準備補充 Task 2.14 ～ Task 2.19 技術決策與解決方案紀錄）
   - `docs/MASTER_PLAN.md`（準備將 Task 2.14 ～ Task 2.19 標記為 `[x]` 並簽核 Gate 2.D）
   - `FreeWebCad/src/workers/sketch/PlaneGCSSolver.ts` & `GCSMapper.ts` & `DOFAnalyzer.ts`

---

#### 【任務目標與執行規格】

##### 1. `[NEW]` `FreeWebCad/src/workers/__tests__/largeSketchBenchmark.test.ts`（`D6` 200+ 圖元大草圖求解與拖曳效能基準測試）
- 建立真實 `@salusoft89/planegcs` WASM 大規模草圖效能與收斂基準測試：
  1. **200+ 圖元（例如 $10 \times 5 = 50$ 個獨立矩形或圓孔陣列，共 $200+$ 個圖元與 $400+$ 條幾何與尺寸約束）全量求解測試**：
     - 驗證 `solver.solve(entities, constraints)` 回傳 `status === 'FULLY_CONSTRAINED'` 或 `'UNDER_CONSTRAINED'`（0 衝突、0 冗餘）。
     - 量測單次完整求解耗時（Warm-up 後取 5 次平均），驗證平均求解耗時 **`< 150 ms`**（注意：若 `DOFAnalyzer` 對 200+ 圖元逐一微擾求解耗時較高，可在 `DOFAnalyzer.analyze` 中針對大型草圖進行快速批次檢測或僅對未固定參數探測，使整體 `solve()` 與 `dragSolve()` 保持極速反應！）。
  2. **200+ 圖元欠定義即時拖曳（`dragSolve`）延遲測試**：
     - 在 200+ 圖元草圖中對一個欠定義頂點連續執行 10 次 `solver.dragSolve(...)` 模擬滑鼠連續拖曳軌跡。
     - 驗證每次拖曳皆平滑收斂且無崩潰，並記錄平均單幀拖曳求解耗時。
  3. **WASM 線性記憶體零增長（Zero-Leak）壓力測試**：
     - 連續執行 500 次包含全部新增約束型別（`ARC_LENGTH`、Via Point `ANGLE` / `PERPENDICULAR`、`BLOCK`、`LOCK`、`isActive`）的草圖建立、求解與 `dispose()`，驗證 WASM Heap / 參數池完全歸零無殘留。

##### 2. 執行階段二全量自動化驗證套件（Gate 2.D 實證收集）
於 `FreeWebCad/` 目錄下依序執行並記錄實際數據：
1. `npx tsc --noEmit`（確認 0 型別錯誤）
2. `npx vitest run`（確認包含 `Task 2.14 ～ Task 2.19` 新增測試在內的所有單元測試 100% 通過）
3. `npm.cmd run test:occt`（確認所有真實 OCCT WASM 測試 100% 通過）
4. `npx vite build`（確認正式環境打包 0 錯誤）
5. 靜態防退化稽核：
   - 確認 `src/types/sketch.ts` 的 `SketchEntityType` 嚴格維持 `'POINT' | 'LINE' | 'CIRCLE' | 'ARC' | 'SLOT'` 五大基底型別。
   - 確認主執行緒（`src/ui/`、`src/viewport/`、`src/store/`）零直接 import `opencascade.js` 或 `@salusoft89/planegcs`。
   - 確認 `src/` 下零 `any`、零 `@ts-ignore`、零 `@ts-expect-error`。

##### 3. `[EDIT]` `docs/ARCHITECTURE_MAPPING.md`、`docs/MASTER_PLAN.md`、`docs/ISSUES_AND_SOLUTIONS.md`、`docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`
- **更新 `docs/ARCHITECTURE_MAPPING.md`**：
  - 在第 1.1 節前端專案目錄樹中，同步補入 `TransformEntitiesTool.ts`、`JoinCurvesTool.ts`、`TransformPropertyPanel.tsx`、`SlotPropertyPanel.tsx` 以及新增的測試檔。
  - 在第 2.2 節草圖資料契約中，同步更新 `SketchConstraintType`（含 `'ARC_LENGTH' | 'LOCK' | 'BLOCK'`）、`SketchConstraint`（含 `isActive?: boolean`、`name?: string`）與 `SketchSolveResult`（含 `partiallyRedundantConstraints?: string[]`）。
- **更新 `docs/SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`**：
  - 將 `Task 2.14 ～ Task 2.19` 對應完成的項目狀態更新並附上最新測試與大草圖量測數據（將 `D6` 由 `UNMEASURED` 更新為實測毫秒數據與 `DONE`）。
- **更新 `docs/ISSUES_AND_SOLUTIONS.md`**：
  - 新增 `Task 2.14 ～ Task 2.19` 關鍵技術方案總結（Via Point 切線正交與夾角映射、等距 Spanning-Tree 防過定義約束鏈、自動補重合貪婪配對、200+ 圖元 DOF 分析加速）。
- **更新 `docs/MASTER_PLAN.md`**：
  - 在階段二（Phase 2）區段補入 `Task 2.14 ～ Task 2.19 (Gate 2.D)` 並全數勾選為 `[x]`，正式簽核放行進入階段三 `Task 3.1`。

---

#### 【強制自我檢查閘門（Self-Check Gate）與 DoD】

宣告任務完成前，必須於 `FreeWebCad/` 目錄下實際執行並確認以下五項全數通過：
1. `npx tsc --noEmit`：**0 errors**。
2. `npx vitest run`：**100% PASS**（含 `largeSketchBenchmark.test.ts`）。
3. `npm.cmd run test:occt`：**100% PASS**。
4. `npx vite build`：正式環境打包 **0 errors**。
5. 架構與計畫文件（`ARCHITECTURE_MAPPING.md`、`MASTER_PLAN.md`、`ISSUES_AND_SOLUTIONS.md`、`SKETCH_FEATURE_GAP_ANALYSIS_TASK2.14-2.19.md`）已 100% 同步。
```
