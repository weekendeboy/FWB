# Task 3.15：Phase 1～3 五維度統一問題根因分析（RCA）與 `Task 3.16 ～ Task 3.2X` 修補方案排程生成

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.10, Task 3.11, Task 3.12, Task 3.13, Task 3.14 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.15：分析 `UNIFIED_FAILURE_REGISTER.md` 中由 Task 3.10 ～ Task 3.14 登錄之全部五維度問題，完成跨模組根因診斷，並製造出 `Task 3.16 ～ Task 3.2X` 的 `.md` 修補任務檔案、更新 `MASTER_PLAN.md` 及輸出各任務啟動提示詞

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：Phase 1 ～ Phase 3 五大檢測維度缺陷總體診斷、架構解耦分群與 `Task 3.16 ～ Task 3.2X` 修補規格書製造任務。
   - **零 C++ 盲搜**：除非某個 `P13-GEOM-XX` 底層幾何問題明確需要核對單一 OCCT 標頭檔簽章，否則**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、模型指派原則與檔案邊界規範）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（**核心輸入：讀取第一章至第五章由 Task 3.10 ～ 3.14 記錄的所有問題**）
   - 依 `UNIFIED_FAILURE_REGISTER.md` 中指出的問題觸發檔案與行號，精準點讀 `FreeWebCad/src/` 下對應之 `.ts` / `.tsx` 檔案確認根因。

---

#### 【核心執行步驟與產出規格】

1. **【步驟一：五維度問題盤點與跨模組根因分析（Root Cause Analysis）】**：
   - 完整讀取 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 內：
     - 第一章（`Task 3.10` 底層幾何：`P13-GEOM-XX`）
     - 第二章（`Task 3.11` 前端語法與架構契約：`P13-SYNTAX-XX`）
     - 第三章（`Task 3.12` 互動導航 E2E：`P13-NAV-XX`）
     - 第四章（`Task 3.13` 視埠視覺與模型破面：`P13-VIS-XX`）
     - 第五章（`Task 3.14` 極端邊界 CDP 記憶體與 Fuzzing：`P13-BOUND-XX`）
   - 針對每一筆問題進行精準原始碼點讀，定位**真實共同根因**（例如多個 E2E 或 Fuzzing 問題可能源自同一個 Store Action 狀態清理疏漏或同一個 Worker 例外保護缺口），並依嚴重度（`P0 崩潰/OOM/白屏` > `P1 核心幾何/拓撲/破面/回呼失效` > `P2 邊界容差/資源回收` > `P3 視覺/UX 細節`）排序。

2. **【步驟二：按架構邊界與低耦合原則排定 `Task 3.16 ～ Task 3.2X` 修補藍圖】**：
   - 將所有已識別問題按模組職責與檔案邊界拆分為高內聚、零檔案衝突的獨立修補任務（`Task 3.16` ～ `Task 3.2X`，建議控制在 **4 至 6 個任務**，最後一個任務固定為 **Gate 3.B 五維度全量回歸與終局放行閘門**）：
     - **建議拆分結構範例（依實際問題動態調整）**：
       - **`Task 3.16` (`Argon`)**：底層幾何、PlaneGCS 雅可比滿秩與 OCCT B-Rep / TNP 拓撲缺陷修補（解決 `P13-GEOM-*` 與相關網格拓撲問題）。
       - **`Task 3.17` (`3.8 High`)**：前端語法靜態契約、Zustand/Immer 不可變狀態與 UI 互動導航回呼修補（解決 `P13-SYNTAX-*` 與 `P13-NAV-*`）。
       - **`Task 3.18` (`3.8 High`)**：3D 視埠視覺著色、黃色預覽殘影清除、水密網格破面與法向/矩陣偏差修補（解決 `P13-VIS-*`）。
       - **`Task 3.19` (`Argon`)**：三維記憶體（`OCCTScope` / `ShapeRegistry` / Three.js `.dispose()`）零洩漏加固與極端輸入 Fuzzing 防白屏護欄（解決 `P13-BOUND-*`）。
       - **`Task 3.20` (`3.8 High`)**：Gate 3.B 階段一至階段三五維度審計測試全數轉正（Hard Assertions 100% PASS）與終局驗收簽核（正式解鎖 Phase 4：Task 4.1）。
   - 將完整的【根因分類與 `Task 3.16 ～ Task 3.2X` 修補映射矩陣】（確保 `UNIFIED_FAILURE_REGISTER.md` 中 100% 的問題編號都有明確歸屬的修補任務，零遺漏！）寫入 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第六章】。

3. **【步驟三：製造 `docs/tasks/task-3.16-*.md` ～ `task-3.2X-*.md` 獨立任務規格檔】**：
   - 為每個規劃出的子任務建立對應的 `docs/tasks/task-3.16-...md` ～ `docs/tasks/task-3.2X-...md`。
   - 每份 `.md` 檔案必須包含：
     - 頂部可直接複製的 `/goal` 獨立啟動提示詞區塊。
     - 明確點讀檔案清單（遵守鐵律一零 C++ 盲搜）。
     - 所負責解決的 `P13-*` 問題編號清單、具體程式碼修改方案與前後對照。
     - 嚴格的 `[NEW]` / `[EDIT]` 檔案邊界與自我檢查閘門（Self-Check Gate）指令。

4. **【步驟四：更新 `docs/MASTER_PLAN.md` 並在對話回覆中輸出全部啟動提示詞】**：
   - 更新 `docs/MASTER_PLAN.md` 的 Phase 3 Mermaid 流程圖與子任務進度總表，將 `Task 3.15` 標記為 `[x]`，並將新產出的 `Task 3.16 ～ Task 3.2X` 列入表格。
   - 在最終回覆中，直接為使用者整理並輸出 **`Task 3.16 ～ Task 3.2X` 的獨立對話啟動提示詞**，方便使用者一鍵複製開工。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/
└── test-reports/phase1-to-3-deep-audit/
    └── UNIFIED_FAILURE_REGISTER.md                            # [EDIT] 補入第六章：五維度問題根因分類與 Task 3.16~3.2X 映射矩陣
docs/
├── MASTER_PLAN.md                                             # [EDIT] 將 Task 3.15 標記為 [x]，並新增 Task 3.16 ~ Task 3.2X 進度列
└── tasks/
    ├── task-3.16-*.md                                         # [NEW] 修補任務 3.16 規格與提示詞檔
    ├── task-3.17-*.md                                         # [NEW] 修補任務 3.17 規格與提示詞檔
    ├── task-3.18-*.md                                         # [NEW] 修補任務 3.18 規格與提示詞檔
    ├── task-3.19-*.md                                         # [NEW] 修補任務 3.19 規格與提示詞檔
    └── task-3.20-*.md (或至 3.2X)                             # [NEW] Gate 3.B 五維度全量回歸終局驗收任務檔
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. 確認 `UNIFIED_FAILURE_REGISTER.md` 第一至五章登錄之所有問題編號（`P13-GEOM-*`、`P13-SYNTAX-*`、`P13-NAV-*`、`P13-VIS-*`、`P13-BOUND-*`）**100% 被分配至 `Task 3.16 ～ Task 3.2X`**，無任何孤兒問題遺漏。
2. 確認 `docs/tasks/task-3.16-*.md` ～ `task-3.2X-*.md` 全數建立完成，且已同步更新 `docs/MASTER_PLAN.md`。
```
