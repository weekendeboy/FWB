# Task 3.89: Gate 3.K — 多實體作用域、平面蝸線、3D 投影曲線、進階曲面與頂點縮進圓角終局品質驗收閘門

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.86、Task 3.87、Task 3.88（涵蓋 P0 Stage 1～6 核心與 Stage B/C 全鏈路完工）
**執行模型建議**：`3.8 High`（全 UI Playwright E2E 硬斷言驗收、全量五大自我檢查閘門與文件契約簽核；**零 C++ 讀取**）
**設計規格藍本**：[p0-stage1.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage1.md) ～ [p0-stage6.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage6.md)

---

## 一、背景與目標（P0 Stage 1～6 終局整合品質閘門 Gate 3.K）

在完成 Task 3.78～3.88（涵蓋多實體 Feature Scope 與單體匯出、平面蝸線 `SPIRAL`、3D 投影曲線 `PROJECTED_CURVE` 與刻劃線、掃出曲面 `SURFACE_SWEEP`、多導引／相切放樣 `LOFT` / `SURFACE_LOFT`、統一邊界曲面 `SURFACE_BOUNDARY` 及圓角頂點縮進 `FILLET.setbackVertices`）後，須比照 Gate 3.G～3.J 建立統一的終局品質驗收閘門 **Gate 3.K**，以真實瀏覽器全 UI 操作與 STEP 往返解析驗證全鏈路零斷層且既有功能零回歸。

---

## 二、具體技術規格與驗收項目

### 1. 新增 Gate 3.K 全 UI Playwright E2E 驗收套件（`FreeWebCad/e2e/p0-advanced-modeling-gate3k.spec.ts`）
嚴格遵守 `docs/guides/cad-full-ui-modeling-playbook.md`（100% 真實 UI 點擊／鍵盤操作，禁止直接注入 Store，零 `pageerror` / console error，匯出 STEP 後均開新檔以 `OpenFileDialog` 重讀閉環驗證）：

1. **測項 1（多實體 Scope 隔離與單體 STEP / STL 匯出 — P0 Stage 1）**：
   - 全 UI 建立共面貼合雙實體 `Pad A` 與 `Pad B`（`mergeSolids: false`）→ 開啟 `Pocket` 跨切兩實體並切換 Scope 為 `SELECTED_BODIES: [Pad A]`；
   - 斷言 `Pad B` 體積維持原值不變、總體積等於 `Pad A(cut) + Pad B`；
   - 於特徵樹右鍵分別匯出 `Pad A` 與 `Pad B` 單體 STEP / Binary STL，重讀驗證各僅含 1 個獨立 `Solid` 且體積精準吻合。
2. **測項 2（平面蝸線與無扭轉扁彈簧掃掠 — P0 Stage 2）**：
   - 全 UI 建立 `SPIRAL`（阿基米德 $r_0=10, p=6, N=3$）→ 斷言 `CURVE` 線框渲染正常、不覆寫實體 `tipFeatureId`；
   - 繪製矩形截面執行 `SWEEP` 選取該蝸線路徑（預設無扭轉 `BINORMAL`）→ 斷言零誤差、$Z$ 邊界無扭轉且 STEP 重讀 `solids === 1`。
3. **測項 3（3D 空間投影曲線與曲面跟隨掃掠 — P0 Stage 3）**：
   - 全 UI 建立圓柱實體＋跨圓柱草圖，執行 `PROJECTED_CURVE`（`SKETCH_ON_FACE` / `CLOSEST_TO_SOURCE`）→ 再執行 `SWEEP` 啟用「沿曲面法向跟隨 (`AUXILIARY_SPINE`)」→ 斷言貼面掃掠實體通過 STEP 重讀與包圍盒檢查。
4. **測項 4（掃出曲面 RMF / 雙引導線非等向拉寬 ＋ 加厚閉環 — P0 Stage 4）**：
   - 全 UI 於 `Surfaces` 分頁執行 `SURFACE_SWEEP`（含雙引導線非等向拉寬或扭轉 RMF，驗證視埠 `DoubleSide` 渲染）→ 接續 `SURFACE_THICKEN` 驗證原掃出曲面自動被 `consumedSurfaceIds` 隱藏且產出合法單實體。
5. **測項 5（多導引／相切放樣與統一邊界曲面 — P0 Stage 5）**：
   - 全 UI 執行 `SURFACE_BOUNDARY`（含草圖邊線 G1 虛擬帶狀面與 `tryFormSolid` / `SURFACE_THICKEN`）及含 `NORMAL_TO_PROFILE` 相切權重調整之 `LOFT` → 斷言無破面且 STEP 重讀有效。
6. **測項 6（圓角頂點縮進 Setback Vertex Blend — P0 Stage 6）**：
   - 全 UI 建立立方體 → 開啟 `FILLET` 同步選取 3 條匯聚邊與角頂點（`VERTEX`）→ 設定 `setbackDistance = 10 mm`（先驗輸入低於 $d_{\min}$ 顯示提示、修正為合法值後確認套用）→ 斷言產出含平滑縮進補丁之合法單實體且 STEP `solids === 1`。

### 2. 全量回歸與文件簽核
- **無頭單元／OCCT／壓測全量通過**：包含 Task 3.78～3.88 所有新增測試與既有全庫（含 `p0Stage1`～`p0Stage6`、`exam-301-1`～`exam-308-3`、`stepImportHealing`、`tnpEvolutionAndDanglingGuard` 等）。
- **Playwright E2E 全量回歸（`BypassSandbox: true`）**：`gate3g`、`gate3h`、`gate3i`、`gate3j` 與 `exam-301-1`～`exam-308-3` 全數 PASS 零回歸。
- **文件同步簽核**：
  - 更新 [MASTER_PLAN.md](file:///d:/AI%20test/FWC/docs/MASTER_PLAN.md)：勾選 `[x] Task 3.78 ～ Task 3.89` 並記錄 Gate 3.K 實測數據。
  - 更新 [ARCHITECTURE_MAPPING.md](file:///d:/AI%20test/FWC/docs/ARCHITECTURE_MAPPING.md)：同步第 1 節新增模組（`solidScopeEngine.ts`、`makeSpiral.ts`、`makeProjectedCurve.ts`、`makeSurfaceSweep.ts`、`makeBoundaryAndGuidedLoft.ts`、`makeSetbackFillet.ts` 與新 UI 面板）、第 2 節契約與第 5 節測試矩陣。
  - 更新 [freecad_vs_freewebcad_module_comparison_catalog.md](file:///d:/AI%20test/FWC/docs/freecad_vs_freewebcad_module_comparison_catalog.md)：同步精確模組狀態與全庫 LOC 統計。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/e2e/p0-advanced-modeling-gate3k.spec.ts` | 新增 | Gate 3.K 全 UI E2E 驗收套件（覆蓋 P0 Stage 1～6 六大場景＋STEP 閉環＋截圖） |
| `docs/MASTER_PLAN.md` | 修改 | 勾選 `Task 3.78 ～ Task 3.89` 並紀錄 Gate 3.K 實測驗收數據 |
| `docs/ARCHITECTURE_MAPPING.md` | 修改 | 同步目錄骨架、新增特徵契約與 Gate 3.K 測試矩陣 |
| `docs/freecad_vs_freewebcad_module_comparison_catalog.md` | 修改 | 同步模組對照與全庫檔案數／LOC 統計 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試 100% PASS。
3. **`npx vitest run -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：全量 OCCT 整合測試 100% PASS。
4. **`npm run test:occt:stress`**：全量 WASM 記憶體洩漏壓測 `HEAPU8.byteLength` 零增長 100% PASS。
5. **Playwright E2E (`BypassSandbox: true`)**：`e2e/p0-advanced-modeling-gate3k.spec.ts` 與既有 `gate3g`～`gate3j`、`exam-*` 全數 100% PASS。
6. **`npm run build`**：`vite build` 正式打包零錯誤，零 C++ 目錄污染。

---

## 五、Gate 3.K 終局驗收實測紀錄（2026-12-03）

- `tsc --noEmit`：**0 錯誤**。
- `vitest run --pool=forks --no-file-parallelism`：**86/86 檔、766/766 測試 100% PASS**。
- `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism`：**67/67 檔、311/311 測試 100% PASS**。
- `vitest run --config vitest.occt.stress.config.ts --pool=forks --no-file-parallelism`：**3/3 檔、4/4 壓測 100% PASS**（`HEAPU8` 固定 `67,108,864 bytes / 64.00 MB`，`0 bytes` 增長）。
- **Playwright E2E（`BypassSandbox: true`）**：Gate 3.G ～ Gate 3.K 批次 **36/36 PASS**（`3.7m`，含 `p0-advanced-modeling-gate3k.spec.ts` 6/6、`advanced-partdesign-gate3g` 16/16、`advanced-surface-varfillet-helix-gate3h` 6/6、`advanced-split-draft-text-wrap-gate3i` 5/5、`occt-resilience-gate3j` 3/3）；考題回歸批次 **7/7 套件全數 PASS**（`exam-301-1` & `exam-302-1` `2/2` `5.2m`；`exam-303-2`、`exam-304-3-3`、`exam-308-1`～`308-3` `5/5` `4.8m`）。
- `vite build`：**0 錯誤通過**（2330 模組，`5.79s`）。
