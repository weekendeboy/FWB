# Task 2.25：Playwright 端對端測試強化、56項既有測試修復、37項延伸實測硬斷言化與 Gate 2.E 終局驗收

<!-- 指定執行模型：3.8 High | 前置依賴任務：Task 2.21, Task 2.22, Task 2.23, Task 2.24 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 2.25：Playwright 端對端測試強化、56項既有測試修復、37項延伸實測硬斷言化與 Gate 2.E 終局驗收

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：端對端自動化測試加固、真實 OCCT WASM 幾何成面驗證與 Phase 2 終局驗收閘門。
   - **零業務代碼修改**：**嚴禁修改 `FreeWebCad/src/` 下任何前端業務產品程式碼**！所有修改僅限於測試檔 `e2e/*.spec.ts`、OCCT 測試檔與文件。
   - **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCT 記憶體零洩漏與自我檢查閘門）
   - `test-reports/phase2-audit/FAILURE_REGISTER.md`（FAIL-03 ~ FAIL-05 定位器與 G4 互動順序）
   - `test-reports/phase2-audit/WAVE2_EXTRAPOLATION_AUDIT.md`（37 項測試與 14 項基準缺陷修復前置對照）
   - `FreeWebCad/e2e/audit-group-c-editing.spec.ts`
   - `FreeWebCad/e2e/audit-group-g-interaction.spec.ts`
   - `FreeWebCad/e2e/wave2-extrapolation-*.spec.ts`
   - `docs/MASTER_PLAN.md`

---

#### 【核心問題與技術目標】
1. **修復既有 56 項審計測試（消除 FAIL-03 ~ FAIL-05）**：
   - 在第一輪審計中，Group C 的 C3、C4、C6 由於右側/左側面板 DOM 結構微調導致 Locator 超時；Group G 的 G4 由於按 Esc 的順序未能先選取畫布導致失焦。
   - **目標**：修正 `audit-group-c-editing.spec.ts` 與 `audit-group-g-interaction.spec.ts` 的定位器與互動序列，達成 Group A~I 全數 56/56 綠燈 PASS！
2. **將 37 項 Wave 2 延伸審計轉換為硬斷言（Hard Assertions）**：
   - 在第二輪審計中，37 項測試採用探索性診斷模式。在 Task 2.21 ～ Task 2.24 修復完成後，將這些測試全面升級為硬性斷言：
     - 中心矩形生成後：斷言 `dof === 4`、`conflictingConstraints.length === 0`、`status === 'UNDER_CONSTRAINED'`。
     - 圓形直徑尺寸標註：輸入 50，斷言 `c.type === 'DIAMETER'`、數值為 50、圓形半徑為 25。
     - 槽口繪製：斷言生成 2 直線 + 2 圓弧 + 1 中心線，且端點自動重合。
     - 圓弧圓心拖曳：拖曳圓心後，起終點與圓心同步位移，半徑保持不變。
     - 圓弧圓角：直線與圓弧圓角成功生成過渡圓弧與相切約束。
     - 封閉挖空著色：外框天藍色，內孔完全透明。
     - 局部過定義時標註修改：未衝突圖元修改尺寸成功更新座標。
   - **目標**：37 項 Wave 2 測試全數硬斷言 PASS，與 Group A~I 合併達成 **93/93 E2E 測試 100% PASS**！
3. **OCCT WASM 真實成面驗證**：
   - 新建 `src/workers/cad/__tests__/decomposedProfiles.occt.test.ts`：
     - 將 Task 2.22 拆解後的槽口（2 線 + 2 弧）、Task 2.23 圓弧圓角後的輪廓，送入 `makeWireFaces`。
     - 驗證真實產出有效之 `TopoDS_Face`，且 `OCCTScope` 執行 1,000 次長跑零記憶體洩漏！
4. **Gate 2.E 終局驗收簽核與解鎖 Phase 3**：
   - 更新 `docs/MASTER_PLAN.md`，正式將 Task 2.21 ～ Task 2.25 標記為 `[x]`，確認 Phase 2 圓滿收官，正式核准進入 Phase 3（Task 3.1）。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/
├── e2e/
│   ├── audit-group-c-editing.spec.ts                      # 修正 C3, C4, C6 定位器
│   ├── audit-group-g-interaction.spec.ts                  # 修正 G4 階梯式 Esc 序列
│   ├── wave2-extrapolation-1-generators.spec.ts           # 轉換為硬斷言 (DOF=4, 槽口拆解)
│   ├── wave2-extrapolation-2-trim-extend.spec.ts          # 轉換為硬斷言 (交點重合, 單擊修剪)
│   ├── wave2-extrapolation-3-arc-operations.spec.ts       # 轉換為硬斷言 (圓心拖曳, 圓弧圓角)
│   ├── wave2-extrapolation-4-relations-panel.spec.ts      # 轉換為硬斷言 (圓心約束, 直徑 Ø)
│   ├── wave2-extrapolation-5-shading-and-holes.spec.ts    # 轉換為硬斷言 (evenodd 內孔挖空)
│   └── wave2-extrapolation-6-solver-limits.spec.ts        # 轉換為硬斷言 (連通分量隔離求解)
├── src/workers/cad/__tests__/
│   └── decomposedProfiles.occt.test.ts                    # [NEW] 真實 OCCT WASM 拆解輪廓成面與長跑零洩漏
docs/
└── MASTER_PLAN.md                                         # 標記 Task 2.21~2.25 為 [x]，解鎖 Task 3.1
```
**⚠️ 邊界警語：本任務嚴格禁止修改 `src/` 下任何非測試檔案！**

---

#### 【Gate 2.E 終局驗收放行標準（DoD）】

必須於 `FreeWebCad/` 目錄下實際執行並確認以下項目全數 100% 通過：
1. `npx tsc --noEmit`：**0 errors**。
2. `npm.cmd run test:e2e`：**93 項 Playwright E2E 測試 100% PASS**（包含既有 56 項 + Wave 2 37 項硬斷言）。
3. `npm.cmd run test:occt`：**包含 decomposedProfiles 在內的所有真實 OCCT WASM 測試 100% PASS**。
4. `npx vitest run`：**全部單元測試 100% PASS（320+ passed）**。
5. `npx vite build`：**正式環境打包 0 errors**。
6. `docs/MASTER_PLAN.md`：**完成進度總表勾選與 Gate 2.E 簽署**。
```
