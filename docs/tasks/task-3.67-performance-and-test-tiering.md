# Task 3.67: 系統級效能優化與測試分層提速計畫 (Performance Optimization & Test Tiering)

## 任務目標 (Goal)
針對現況實測耗時瓶頸，在不犧牲任何幾何精度、記憶體安全驗證 (`OCCTScope`) 與全 UI 真實互動契約的前提下，系統性縮短無頭 OCCT 回歸與全 UI Playwright E2E 執行時間：
1. **無頭 OCCT 回歸提速 (`test:occt`)**：將高迭代壓測迴圈與常態功能/考題回歸分層，預期將 `npm run test:occt` 牆鐘時間由現行 `373.65s`（累積 CPU `728.25s`）壓縮至 **`~150–180s`** 以下。
2. **多字元浮雕布林熔接加速 (`302-1` Stage 3 瓶頸)**：針對 `BRepAlgoAPI_Fuse_3` 將 16 字元文字 `TopoDS_Compound` 熔接至 77 面抽殼瓶身單步耗時 **`~117s`** 的關鍵卡點進行幾何演算法最佳化評估與實證加速，兼顧無頭與全 UI Stage 3 效能。
3. **全 UI 驅動輔助器去固定等待與前置量測最佳化**：消除 `fullUiCadHelper.ts` 過度保守的固定 `waitForTimeout` 與冗餘頁籤/縮放迴圈，預期使 `308-1`（`1.9m`）、`308-2`（`57.5s`）、`308-3`（`3.0m`）平均縮短 **25%～40%**。
4. **PropertyManager 即時預覽防抖動與 Playwright 執行管線最佳化**：降低打字／切換選項期間重複觸發重型 Worker 預覽之浪費，並支援雙 Worker 併發全 UI 驗收將總牆鐘時間進一步減半。

---

## 現況實測基準線 (Baseline Measurements)

| 項目 | 實測數據 | 瓶頸定位 |
| :--- | :--- | :--- |
| **`npm run test:occt`**（50 檔 / 238 tests） | 牆鐘 **`373.65s`** / CPU **`728.25s`** | 前 4 慢檔案佔去半數以上時間： |
| ├ `exam-302-1-headless.occt.test.ts` | **`142,383 ms`** | Stage 3 (`119,589 ms`) 中文字 `BRepAlgoAPI_Fuse_3` 獨佔 **`~117s`** |
| ├ `leak.tesselate.occt.test.ts` | **`89,166 ms`** | `30,000` 次 Box (`46,988 ms`) ＋ `30,000` 次 Cylinder (`41,603 ms`) 迴圈 |
| ├ `helixAndThreadSweep.occt.test.ts` | **`86,027 ms`** | 前 3 項功能測試僅 `3.3s`；第 4 項「100 次螺旋掃掠壓測」佔 **`82,682 ms`** |
| └ `leak.makeWireFace.occt.test.ts` | **`23,060 ms`** | 純成面記憶體洩漏迴圈壓測 |
| **`308-1` 全 UI (`exam-308-1-rotary-base.spec.ts`)** | **`1.9m` (~114s)** | 25 處縮放／軌道動畫固定等待＋多步草圖點擊延遲＋前置 `.stp` 開檔重繪 |
| **`308-2` 全 UI (`exam-308-2-blade.spec.ts`)** | **`57.5s`** | 11 處固定等待＋前後各 1 次完整 STEP 讀入渲染 |
| **`308-3` 全 UI (`exam-308-3-upper-housing.spec.ts`)** | **`3.0m` (~180s)** | 40 處縮放／軌道調整固定等待＋全外拔模抽殼與陣列預覽 |
| **`302-1` 全 UI (`exam-302-1-bottle.spec.ts`)** | 前半段 **`~73s`**（止損於 Stage 2 `Fillet R5`）；預估全程 **`~3.5m`** | Stage 3 受 `BRepAlgoAPI_Fuse_3` (~`117s`) 與預覽重算疊加主導 |

---

## 分項優化方案清單 (Optimization Tracks)

| 編號 | 目標模組 / 檔案 | 現行耗時根因 | 具體優化設計與驗收標準 | 預期收益 |
| :--- | :--- | :--- | :--- | :--- |
| **PERF-367-01**<br>*(低風險／立竿見影)* | `FreeWebCad/package.json`<br>`FreeWebCad/vitest.occt.config.ts`<br>新增 `vitest.occt.stress.config.ts`<br>`leak.tesselate.occt.test.ts`<br>`leak.makeWireFace.occt.test.ts`<br>`helixAndThreadSweep.occt.test.ts` | 將數萬次記憶體洩漏壓測（~`195s` CPU 時間）與功能正確性測試混跑，每次執行 `npm run test:occt` 都強制跑完所有長迴圈。 | 1. 拆分測試標籤／設定檔：`test:occt` 保留全功能幾何對齊＋輕量冒煙洩漏檢查（例如 500～1,000 次 `tesselate` / 5 次螺旋掃掠，確保 WASM heap 零增長驗證仍在日常閘門內）；<br>2. 將 30,000 次 / 100 次高強度壓測獨立納入 `npm run test:occt:stress`（供發版/壓測閘門執行），**不刪減任何壓測案例**。 | 日常 `test:occt` CPU 時間直接減少 **~185s**（牆鐘時間節省約 **90～110s**）。 |
| **PERF-367-02**<br>*(對拍實證後保留精準)* | `FreeWebCad/src/workers/cad/operations/booleanOps.ts` | `BRepAlgoAPI_Fuse_3` 對 16 字元獨立實心 `TopoDS_Compound` 與 77 面抽殼瓶身執行全局面面求交。 | 實測 `302-1-2.stp` + 16 字元文字之基準結果：(A) `SetUseOBB` / `SetRunParallel` 未於本版 `opencascade.js` 匯出；(B) `SetGlue(BOPAlgo_GlueShift)` 雖降至 `18.5s`，但曲面接縫體積誤差達 `+18.35 mm³` (`0.024% > 0.01%`)；(C) `SetCheckInverted(false)+NonDestructive` (`38.9s`) 與 2 批分組 (`46.2s`) 均未快於基準 (`38.7s`)；(D) `SimplifyResult` (`108ms`) 與 `unifySameDomain` (`64ms`) 已非瓶頸。依不犧牲 `<= 0.01%` 幾何準確度原則保留 `booleanOps.ts` 原實作。 | 避免誤啟 `GlueShift` 引入體積偏差，確保 100% 幾何保真。 |
| **PERF-367-03**<br>*(已落地)* | `FreeWebCad/e2e/helpers/fullUiCadHelper.ts`<br>新增 `FreeWebCad/e2e/helpers/stepTruthNode.ts`<br>`e2e/exam-308-1-rotary-base.spec.ts`<br>`e2e/exam-308-2-blade.spec.ts`<br>`e2e/exam-308-3-upper-housing.spec.ts`<br>`e2e/exam-302-1-bottle.spec.ts` | 1. `waitForCameraStable` 固定 `waitForTimeout(380)`；<br>2. `zoomViewportByWheel` 每格固定等 `120ms`；<br>3. `orbitViewportUI` 固定 `150ms`；<br>4. `selectSketchRibbonToolUI` 重複點頁籤；<br>5. 每支開頭皆透過 `OpenFileDialog` 在瀏覽器重複開啟標準 `.stp` 再清檔。 | 1. **相機動畫動態就緒偵測**：以 `waitForFunction` (`raf`) 輪詢 `activeCamera` 連續兩幀姿態不變（預設 `initialDelayMs = 45`，附著偏移正視於 `70ms`）取代寫死 `380ms`；<br>2. **精簡等待與頁籤快判**：縮短 `zoomViewportByWheel` (`45ms`)、`orbitViewportUI` (`40ms`)、`clickSketch2D` (`40ms`) 與 `clickWorld3D` (`50ms`)，`selectSketchRibbonToolUI` 僅於未啟用草圖頁籤時點擊，並為 `saveStepScreenshot` 加上 `animations: 'disabled', timeout: 20000`；<br>3. **前置 Ground Truth Node 唯讀量測**：透過 `measureGroundTruthStepNode` 直接於 Node OCCT 計算標準 `.stp` B-Rep 體積與指標（完整保留結尾閘門二瀏覽器往返閉環）。 | `308-1` (`1.9m→1.4m`)、`308-2` (`57.5s→45.9s`)、`308-3` (`3.0m→2.1m`)，三支合計由 `5.9m` 降至 **`4.4m`**（**-25.4%**）。 |
| **PERF-367-04**<br>*(已落地與實測調優)* | `PadPropertyManager.tsx`<br>`Fillet3DPropertyManager.tsx`<br>`BooleanPropertyManager.tsx`<br>`ShellPropertyManager.tsx`<br>`FreeWebCad/playwright.config.ts` | 1. 核心 `PropertyManager` 預覽缺乏 debounce；<br>2. SwiftShader 軟體 WebGL 單工 vs 雙工與 `vite preview` 實證特性尚未定案。 | 1. 為 `Pad`、`Fillet`、`Boolean`、`Shell` 屬性面板補上 `150ms` 預覽 debounce 與 `clearTimeout` 清理（對齊既有 `Pattern3DPropertyManager`）；<br>2. 實測 `--workers=2` 在 SwiftShader CPU 搶佔下反而拖慢 `308-1`+`308-3` 至 `7.4m`，`vite preview` 則在 `308-1` 截圖階段停滯，故 `playwright.config.ts` 保留標準 Vite dev server 與 `workers: 1` 序列作為最佳預設策略。 | 消除快速操作重複 Worker 預覽；確立最快且零停滯的 Playwright 預設策略。 |

---

## 執行前建議採納順序
1. **第一批（零風險快速見效）**：先執行 **PERF-367-01**（壓測分層）＋ **PERF-367-03**（Helper 動態穩定與前置 STEP 去重複渲染）。
2. **第二批（深度幾何調校）**：再評估 **PERF-367-02**（文字布林熔接加速對拍實驗，須與使用者確認實驗數據後再決定是否寫入正式 `booleanOps.ts`）。
3. **第三批（體驗與 CI 管線）**：執行 **PERF-367-04**（PropertyManager 預覽防抖動＋Playwright 雙工與 `preview` 模式）。

> **註記**：`exam-302-1-bottle.spec.ts` 之 Stage 2 `Fillet R5` (`___cxa_is_pointer_type`) 阻塞點仍屬 `Task 3.66` 範圍（已依兩次止損停手待診斷），不混入本效能優化任務。

---

## 預期驗收閘門 (Verification Gate)
1. `npx.cmd tsc --noEmit`：Exit Code `0`。
2. `npm.cmd run test`：全數通過（Exit Code `0`）。
3. `npm.cmd run test:occt`：全數通過且牆鐘耗時顯著下降（目標 `< 200s`），`npm.cmd run test:occt:stress` 亦單獨驗證通過（Exit Code `0`）。
4. `npx.cmd playwright test e2e/exam-308-1-rotary-base.spec.ts e2e/exam-308-2-blade.spec.ts e2e/exam-308-3-upper-housing.spec.ts --workers=2 --reporter=line`：全數通過且體積/拓撲誤差門檻維持原標準，總耗時顯著下降。
5. `npm.cmd run build`：Exit Code `0`。
