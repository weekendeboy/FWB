# Task 3.14：Phase 1～3 維度五「極端邊界」深度審計（CDP Heap Profiling 高頻重算零洩漏與極端畸形輸入 Fuzzing 不白屏檢測）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.9 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.14：Phase 1～3 維度五「極端邊界」深度審計（CDP Heap Profiling 高頻重算零洩漏與極端畸形輸入 Fuzzing 不白屏檢測，僅記錄問題至統一登錄冊）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一 & TESTING_CONSTITUTION.md）】
1. **本任務性質**：Phase 1 ～ Phase 3 三維記憶體（JS Heap / WASM `HEAPU8` / Three.js GPU）高頻重算洩漏審計與極端畸形輸入 Fuzzing **唯讀深度審計任務（Audit-Only）**。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
   - **唯讀審計鐵律**：**嚴禁修改 `FreeWebCad/src/` 下任何業務實作檔案**來掩蓋問題！所有檢測發現之 C++ `OCCTScope` 漏釋放、`ShapeRegistry` 孤兒形體、Three.js `BufferGeometry` / `Material` GPU 顯存洩漏、JS 閉包記憶體增長，或極端輸入導致的白屏、未捕獲例外、Worker 死鎖，必須詳實寫入統一問題登錄冊 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第五章：Task 3.14 極端邊界與記憶體洩漏問題清單（`P13-BOUND-XX`）】。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（鐵律二：OCCTScope 與 Three.js `.dispose()` 零洩漏規範）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律與壓測基準）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md`（統一問題登錄冊）
   - `FreeWebCad/src/workers/occtScope.ts` & `FreeWebCad/src/workers/shapeRegistry.ts`
   - `FreeWebCad/src/viewport/CadViewport.tsx`
   - `FreeWebCad/src/utils/expressionParser.ts`

---

#### 【核心審計目標與檢測規格（維度五：極端邊界 CDP Heap Profiling / Fuzzing）】

請建立極端邊界與記憶體壓測審計套件 `FreeWebCad/e2e/phase1-to-3-audit-cdp-fuzzing.spec.ts` 與 `FreeWebCad/src/workers/__tests__/phase1To3ExtremeFuzzingAudit.test.ts`，執行以下兩大極限審計：

1. **【B-AUDIT-1：Chromium CDP Heap Profiling 三維記憶體高頻重算零洩漏審計】**：
   - 在 Playwright 中透過 `const cdp = await page.context().newCDPSession(page)` 啟用 `HeapProfiler.enable()` 與 `Performance.enable()`，建立三維記憶體探針：
     1. **JS Heap 探針**：呼叫 `await cdp.send('HeapProfiler.collectGarbage')` 強制觸發完整 GC 後，讀取 `Performance.getMetrics()` 中的 `JSHeapUsedSize`。
     2. **WASM 線性記憶體與形體快取探針**：讀取 CAD Worker 與 Sketch Worker 的 `HEAPU8.byteLength` 以及 `ShapeRegistry` 活躍快取計數。
     3. **Three.js WebGL GPU 資源探針**：讀取主執行緒 `renderer.info.memory.geometries` 與 `renderer.info.memory.textures`。
   - **四大高頻重算壓力循環（各執行 30 ～ 50 次迭代）**：
     - **Loop A（參數與 DAG 全鏈路高頻重算）**：連續變更全域設計變數或草圖驅動尺寸，觸發 `Sketch -> Pad -> Pocket -> Fillet -> Pattern` 全鏈路重算與網格更新。
     - **Loop B（3D 屬性面板黃色預覽高頻刷新）**：在 `PadPropertyManager` / `Fillet3DPropertyManager` 內連續快速修改深度/半徑觸發 50 次即時預覽網格替換，最後取消面板。
     - **Loop C（Rollback 回溯棒與 Undo/Redo 歷史往復）**：連續來回切換 `rollbackIndex` 並執行 30 次 `undo()` / `redo()`。
     - **Loop D（專案新建 / 載入 / 清除重置循環）**：連續載入 `.wcad` / `.FCStd` 並清空重置場景。
   - **洩漏判定與記錄**：記錄暖機後（第 10 次迭代）至結束（第 50 次迭代）的三維記憶體曲線；若 `renderer.info.memory.geometries` 隨重算次數線性累加、或 `ShapeRegistry` 舊版本形體未呼叫 `.delete()`、或 JS Heap 存在明顯階梯式未回收斜率，立即定位洩漏源並寫入 `P13-BOUND-XX`。

2. **【B-AUDIT-2：極端邊界與畸形輸入 Chaos Fuzzing（極端輸入 100% 不白屏審計）】**：
   - 對前端 UI 輸入框、Store Actions、算式解析器與雙 Worker API 注入以下四大類極端與惡意畸形輸入：
     1. **數值與數學表達式極端模糊測試**：
        - 注入 `0`、`-0`、`-99999`、`NaN`、`Infinity`、`-Infinity`、`Number.MAX_SAFE_INTEGER`、`1e-12`（小於 OCCT `Precision::Confusion() = 1e-7`）、空字串 `""`、純空白 `"   "`、除以零 `"100 / 0"`、模零 `"10 % 0"`、自我與交叉循環變數引用（`A = "B + 1"`, `B = "A + 1"`）、未定義變數 `"UnknownVar * 2"`、超深巢狀括號（100 層 `((...))`）、超長亂碼與注入字串 `"<script>alert(1)</script>; drop table"`。
     2. **2D 草圖極端退化拓撲模糊測試**：
        - 零長度線段（起終點重合）、零半徑圓/圓弧、三點共線之三點圓/圓弧、完全重疊的雙線段、8 字形自相交封閉輪廓、含未封閉懸空毛刺（Dangling Edges）之草圖送入 `makeWireFace`、對同一個頂點重複施加 20 個衝突尺寸約束。
     3. **3D 特徵極端幾何參數與斷裂依賴模糊測試**：
        - 對空草圖（0 個圖元）或純建構線草圖執行 `Pad` / `Pocket` / `Revolve` / `Groove`；
        - 旋轉軸直接穿過封閉輪廓內部導致自交之 `Revolve`（`angle = 0°`, `360°`, `720°`, `-180°`）；
        - 圓角 `Fillet` / 倒角 `Chamfer` 半徑設為 `0`、負數、或大於盒體邊長 100 倍（例如在 `10mm` 方塊上倒 `R = 5000mm` 圓角）；
        - 薄殼 `Shell` 厚度設為 `0`、負數、或超過實體最小壁厚一半導致自交穿透；
        - 陣列 `count1 / count2` 設為 `0`、`-5`、`1` 或間距 `0`（完全重疊實例）；
        - 刪除或抑制已被下游 `Pad`、`Fillet` 或表面草圖引用的父級草圖/基準面。
     4. **損毀檔案 I/O 模糊測試**：
        - 傳入 0 byte 空 Buffer、隨機亂碼 `Uint8Array`、截斷一半的 `.FCStd` / `.wcad` ZIP 流、缺少 `Document.xml` 的壓縮包、畸形 JSON、損毀之 `STEP` / `STL` / `DXF` / `SVG` 文本。
   - **不白屏與優雅降級檢驗**：
     - 驗證每一次極端輸入後：瀏覽器 `#root` DOM 結構依然存活（**零白屏**）、無未捕獲之 `pageerror`、CAD Worker 與 Sketch Worker 不死鎖（能立即回應下一次正常 Ping / 建模請求），並將任何導致白屏、崩潰、死鎖或無錯誤提示之漏洞寫入 `P13-BOUND-XX`。

3. **【統一問題登錄】**：
   - 將審計過程中發現的所有記憶體洩漏與極端輸入邊界問題，按 `P13-BOUND-01`, `P13-BOUND-02`... 編號，詳細記錄（含 CDP 記憶體曲線數據、Fuzzing 觸發輸入、錯誤堆疊、觸發檔案與行號）至 `FreeWebCad/test-reports/phase1-to-3-deep-audit/UNIFIED_FAILURE_REGISTER.md` 的【第五章】與【零、統計總表】。

---

#### 【嚴格檔案邊界】

```text
FreeWebCad/
├── e2e/
│   └── phase1-to-3-audit-cdp-fuzzing.spec.ts                  # [NEW] 維度五 Playwright CDP 三維記憶體壓測與 UI 極端輸入不白屏審計
├── src/workers/__tests__/
│   └── phase1To3ExtremeFuzzingAudit.test.ts                   # [NEW] 維度五算式、退化幾何、損毀 I/O 與 Worker 極端邊界 Fuzzing 審計
└── test-reports/phase1-to-3-deep-audit/
    └── UNIFIED_FAILURE_REGISTER.md                            # [EDIT] 寫入第五章 P13-BOUND-XX 問題記錄與更新統計表
docs/
└── MASTER_PLAN.md                                             # [EDIT] 將 Task 3.14 標記為 [x]
```

---

#### 【自我檢查閘門（Self-Check Gate）】
1. `npx tsc --noEmit`：**0 errors**。
2. `npx vitest run src/workers/__tests__/phase1To3ExtremeFuzzingAudit.test.ts`：**核心 Fuzzing 審計測試完整執行完畢**。
3. 於 `FreeWebCad/` 執行 Playwright（使用 `BypassSandbox: true`）：
   `node ./node_modules/@playwright/test/cli.js test e2e/phase1-to-3-audit-cdp-fuzzing.spec.ts --reporter=list`：**CDP Heap Profiling 與瀏覽器 Fuzzing 審計完整執行完畢**。
4. 確認 `FreeWebCad/src/` 下既有業務代碼 `git diff` 為零修改（100% 遵守唯讀審計原則）。
```
