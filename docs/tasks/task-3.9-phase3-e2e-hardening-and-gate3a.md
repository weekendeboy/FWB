# Task 3.9：Phase 3 Playwright E2E 全量回歸測試強化與 Gate 3.A 終局放行驗收（100% 綠燈簽核，解鎖 Phase 4）

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 3.6, Task 3.7, Task 3.8 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.9：Phase 3 Playwright E2E 全量回歸測試強化與 Gate 3.A 終局放行驗收（100% 綠燈簽核，解鎖 Phase 4）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：端對端自動化測試硬斷言升級、Phase 3 全量驗證閘門（Gate 3.A）與主計畫簽核任務。
   - **零 C++ 讀取**：執行本任務時**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**！
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與自我檢查閘門）
   - `TESTING_CONSTITUTION.md`（測試六大鐵律與 BypassSandbox 執行規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/MASTER_PLAN.md`
   - `FreeWebCad/test-reports/phase3-audit/FAILURE_REGISTER.md`（核對 `P3-FAIL-01` ～ `P3-FAIL-07` 全數結案狀態）
   - `FreeWebCad/e2e/phase3-audit-1-dag-rollback-history.spec.ts`
   - `FreeWebCad/e2e/phase3-audit-2-pad-pocket-preview.spec.ts`
   - `FreeWebCad/e2e/phase3-audit-3-revolve-groove.spec.ts`
   - `FreeWebCad/e2e/phase3-audit-4-fillet-chamfer-shell.spec.ts`
   - `FreeWebCad/e2e/phase3-audit-5-pattern-mirror-tnp.spec.ts`

---

#### 【核心問題與技術目標】

在 Task 3.6 ～ Task 3.8 完成 `P3-FAIL-01` 至 `P3-FAIL-07` 共 7 項缺陷修復後，本任務將 Phase 3 審計期間建立的 5 套 Playwright E2E 測試全面升級為**驗證修復後正軌行為的硬斷言（Hard Assertions）**，並執行 Gate 3.A 終局放行驗收：

1. **升級 `phase3-audit-1-dag-rollback-history.spec.ts` 硬斷言**：
   - **T3.1-A**：驗證點擊「伸長填料」開啟 `PadPropertyManager` 零 `pageerror`，點擊確認後成功建立 `PAD` 特徵並生成非空 3D 實體網格（`faceVertexCount > 0`）。
   - **T3.1-E（驗證 `P3-FAIL-05` 修復）**：雙擊特徵樹上的 `伸長填料-審計項`（或點擊「編輯特徵」按鈕），硬斷言 `await expect(leftDock).toContainText('伸長 (Pad / Extrude)')`，修改深度為 `35` 並確認後，斷言該特徵原地更新 `depth === 35` 且特徵總數不變。
   - **T3.1-F（驗證 `P3-FAIL-06` 修復）**：點擊 CommandManager「基準面」按鈕，硬斷言開啟專屬 `DatumPlanePropertyManager`（顯示 `基準面 (Datum Plane)` 與偏移距離輸入框，且**不再出現** `拔模角度 (Draft Angle)` 假欄位），點擊確認後成功於特徵樹新增一筆 `DATUM_PLANE` 特徵。

2. **升級 `phase3-audit-2-pad-pocket-preview.spec.ts` 硬斷言**：
   - **T3.2-A & T3.2-B**：驗證 `PadPropertyManager` 即時黃色預覽（`previewMeshPayload !== null`）與全域變數 `CubeHeight = 35` 算式驅動（`= 35.00 mm`）100% 通過。
   - **T3.2-C（驗證 `P3-FAIL-04` 修復）**：在 `PocketPropertyManager` 選取 `MID_PLANE`（兩側對稱）並確認後，硬斷言 `expect(pocketCheck.hasSymmetricField).toBe(true)` 且 `expect(pocketCheck.isSymmetricValue).toBe(true)`。
   - **T3.2-D（驗證 `P3-FAIL-03` 修復）**：在 `pad-tip-test` 實體建立後新增第二張草圖 `sketch-2`，硬斷言 `expect(storeState.tipFeatureId).toBe('pad-tip-test')`（確認 `tipFeatureId` 不再被草圖覆寫！）。

3. **驗證 `phase3-audit-3-revolve-groove.spec.ts` 與 `phase3-audit-4-fillet-chamfer-shell.spec.ts` 全數綠燈**：
   - 驗證 `RevolvePropertyManager`（建構中心線自動推薦、180°/90° 快速角度、反轉方向）與 `GroovePropertyManager` 全數通過。
   - 驗證 `Fillet3DPropertyManager`（自動切換 `EDGE` 選取模式、R=50 過大圓角異常攔截與紅字錯誤提示）、`Chamfer3DPropertyManager`（非對稱雙距離倒角）、`ShellPropertyManager`（自動切換 `FACE` 選取模式、向內掏空與向外增厚）全數通過。

4. **升級 `phase3-audit-5-pattern-mirror-tnp.spec.ts` 硬斷言**：
   - **T3.5-B（驗證 `P3-FAIL-02` 修復）**：在 `Pattern3DPropertyManager` 開啟狀態下點擊視埠右上角 `ConfirmationCorner` 綠勾 `✓`，硬斷言 `expect(postCount.hasPatternFeature).toBe(true)` 且 `expect(postCount.featuresCount).toBe(preCount + 1)`！
   - **T3.5-C（驗證 `P3-FAIL-07` 修復）**：驗證 `TNPEngine` 核心函式與 Worker `getLastRecomputeMetadata` 同步機制正常運作。

5. **Gate 3.A 終局放行簽核與解鎖 Phase 4**：
   - 更新 `FreeWebCad/test-reports/phase3-audit/FAILURE_REGISTER.md` 標註 `P3-FAIL-01` ～ `P3-FAIL-07` 全數 `RESOLVED (已修復並通過 E2E 硬斷言驗證)`。
   - 更新 `docs/MASTER_PLAN.md`，將 `Task 3.1` ～ `Task 3.9` 全數勾選為 `[x]`，正式簽署 Gate 3.A 放行備註並解鎖 Phase 4（Task 4.1）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── e2e/
│   ├── phase3-audit-1-dag-rollback-history.spec.ts        # [EDIT] T3.1-E, T3.1-F 升級為修復後正軌硬斷言
│   ├── phase3-audit-2-pad-pocket-preview.spec.ts          # [EDIT] T3.2-C, T3.2-D 升級為修復後正軌硬斷言
│   ├── phase3-audit-3-revolve-groove.spec.ts              # [EDIT] 驗證 Revolve & Groove 全數綠燈
│   ├── phase3-audit-4-fillet-chamfer-shell.spec.ts        # [EDIT] 驗證 Fillet, Chamfer, Shell 全數綠燈
│   └── phase3-audit-5-pattern-mirror-tnp.spec.ts          # [EDIT] T3.5-B, T3.5-C 升級為修復後正軌硬斷言
├── test-reports/phase3-audit/
│   └── FAILURE_REGISTER.md                                # [EDIT] 更新 7 項缺陷狀態為 RESOLVED
docs/
└── MASTER_PLAN.md                                         # [EDIT] 勾選 Task 3.1 ~ Task 3.9 為 [x]，簽署 Gate 3.A
```

---

#### 【Gate 3.A 終局驗收放行標準（DoD）】

必須於 `FreeWebCad/` 目錄下實際執行並確認以下項目全數 100% 通過（執行 Playwright 時依 `TESTING_CONSTITUTION.md` 鐵律六使用 `BypassSandbox: true`）：
1. `npx tsc --noEmit`：**0 errors**。
2. `npx vitest run`：**全部單元測試 100% PASS**。
3. `npm.cmd run test:occt`：**全部真實 OCCT WASM 幾何與 TNP 測試 100% PASS**。
4. `node ./node_modules/@playwright/test/cli.js test e2e/phase3-audit-*.spec.ts --reporter=list`：**20/20 項 Phase 3 Playwright E2E 測試 100% PASS**。
5. `npx vite build`：**正式環境打包 0 errors**。
6. `docs/MASTER_PLAN.md`：**完成 Task 3.1 ～ Task 3.9 `[x]` 勾選與 Gate 3.A 簽核**。
```
