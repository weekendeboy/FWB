# Task 3.76: Gate 3.J — OCCT 防禦性幾何強化與效能優化全量回歸驗收閘門

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.72、Task 3.73、Task 3.74、Task 3.75（建議與 Task 3.71 同步或接續完檢）
**執行模型建議**：`3.8 High`（全量單元 / OCCT / Playwright E2E 端到端回歸驗收、架構契約對齊與正式簽核，不新增未授權功能）

---

## 一、背景與目標（對應計畫書階段一～四總驗收基準）

完成 Task 3.72 ～ Task 3.75 四大立即執行期程後，須透過統一的終局品質閘門 **Gate 3.J** 進行端到端實證驗收，確保：
1. **外部破面 STEP 匯入修復閉環**：可於全 UI 流程匯入含微小縫隙／開放殼層之外部 STEP 檔並接續執行 `POCKET` 與 `FILLET`，且狀態列呈現健康度摘要。
2. **共面 Pocket 與多邊倒角防禦零退化**：共面除料無薄皮破面且盲孔底深完全精確；前置 `UnifySameDomain` 與多邊倒角分批降級正常工作。
3. **大圖元索引加速與記憶體零洩漏**：`buildSubShapeIndex` $O(N)$ 雙軌實作與既有 `faceIdMap` / `edgeIdMap` 編號 100% 一致，高強度 WASM 壓測維持零增長。
4. **TNP 演變歷史與嚴格 `DANGLING` 保護**：端到端驗證刪除上游參照面／邊時，特徵樹精確高亮錯誤訊息、視埠保留健康實體絕不空白或誤切，且使用者於屬性面板重選新圖元後立即恢復成功。
5. **既有所有考題與閘門套件零回歸**：全部丙級立體製圖考題與歷史 Gate 套件維持 100% PASS。

---

## 二、具體驗收項目與端到端覆蓋設計

### 1. 新增 Gate 3.J 專屬 Playwright 全 UI E2E 驗收套件（`e2e/occt-resilience-gate3j.spec.ts`）
涵蓋四大端到端真實操作場景（全程啟用錯誤監控，零 `pageerror` / console error）：
1. **STEP 修復匯入與二次加工閉環**：透過 `OpenFileDialog` 匯入含開放殼層／微小縫隙之測試 `.stp`，驗證視埠呈現實體、狀態回饋健康資訊，並接續於匯入實體表面開草圖執行 `POCKET` + `FILLET` 通過 `BRepCheck`。
2. **共面 `POCKET` 與多邊 `CHAMFER` 全 UI 驗證**：於實體頂面繪製草圖執行盲孔 `POCKET` 並量測匯出 STEP 體積精確度（誤差 `< 0.01%`），再對含共面交界之多條邊執行 `CHAMFER`，驗證無破面與體積正確。
3. **TNP 懸掛參照（`DANGLING`）隔離與重新選邊恢復閉環**：建立「草圖1 → Pad → 選邊 Fillet」模型後，回頭修改草圖1刪除該邊對應輪廓邊並確認重算：
   - 斷言 `FeatureManagerTree` 該 `FILLET` 節點顯示 `FAILED` 錯誤狀態與 `DANGLING` 遺失提示；
   - 斷言 3D 視埠仍顯示上游健康的 `Pad` 實體（絕不空白、絕不誤切其他邊）；
   - 雙擊進入該 `FILLET` 屬性面板重新點選有效邊確認後，斷言錯誤清除並恢復 `SUCCESS`。

### 2. 全量既有考題與核心 Gate 回歸矩陣
- **無頭 OCCT 回歸**：
  - `exam-301-1-headless.occt.test.ts`、`exam-302-1-headless.occt.test.ts`、`exam-304-2-headless.occt.test.ts`、`exam-308-1-headless.occt.test.ts`、`exam-308-2-headless.occt.test.ts`、`exam-308-3-headless.occt.test.ts` 全數 PASS。
  - `stepImportHealing.occt.test.ts`、`coplanarPocketAndChamferResilience.occt.test.ts`、`subShapeIndex.occt.test.ts`、`tnpEvolutionAndDanglingGuard.occt.test.ts` 全數 PASS。
- **全 UI Playwright E2E 核心考題回歸**（`BypassSandbox: true`）：
  - `e2e/exam-301-1-faucet-handle.spec.ts`
  - `e2e/exam-302-1-bottle.spec.ts`
  - `e2e/exam-303-2-boring-slider.spec.ts`
  - `e2e/exam-304-3-3-rubber-cap.spec.ts`
  - `e2e/exam-308-1-rotary-base.spec.ts`
  - `e2e/exam-308-2-blade.spec.ts`
  - `e2e/exam-308-3-upper-housing.spec.ts`
  - `e2e/advanced-partdesign-gate3g.spec.ts`、`e2e/advanced-surface-varfillet-helix-gate3h.spec.ts`、`e2e/advanced-split-draft-text-wrap-gate3i.spec.ts`

### 3. 文件與契約同步
- 更新 [MASTER_PLAN.md](file:///d:/AI%20test/FWC/docs/MASTER_PLAN.md) 將 Task 3.72 ～ Task 3.76 勾選為 `[x]` 並記錄實測數據（單測 / OCCT / 壓測 / E2E / 大模型索引耗時對比）。
- 更新 [ARCHITECTURE_MAPPING.md](file:///d:/AI%20test/FWC/docs/ARCHITECTURE_MAPPING.md) 第 5.5 / 5.7 節補列 Task 3.72 ～ Task 3.76 測試矩陣與簽核紀錄。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :--- | :--- |
| `FreeWebCad/e2e/occt-resilience-gate3j.spec.ts` | 新增 | Gate 3.J 全 UI E2E 驗收套件（STEP 匯入修復加工、共面除料＋倒角、TNP `DANGLING` 隔離與重選恢復） |
| `docs/MASTER_PLAN.md` | 修改 | 簽核並記錄 Gate 3.J 全量實測數據 |
| `docs/ARCHITECTURE_MAPPING.md` | 修改 | 增補 Gate 3.J 測試檔案與 API 契約說明 |

---

## 四、自我檢查與放行閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：0 型別錯誤。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試 100% PASS。
3. **`npx vitest run -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：全量 OCCT 整合測試 100% PASS。
4. **`npm run test:occt:stress`**：高強度 WASM 記憶體洩漏壓測（30,000 次 / 100 次長跑）100% PASS，`HEAPU8.byteLength` 零增長。
5. **Playwright E2E (`BypassSandbox: true`)**：`e2e/occt-resilience-gate3j.spec.ts` 與所有列舉之考題／Gate E2E 套件 100% PASS。
6. **`npm run build`**：正式生產打包 0 錯誤。
7. **唯讀隔離檢查**：未編譯或污染任何 FreeCAD / OCCT C++ 參考原始碼目錄。

---

## 五、Gate 3.J 實測驗收紀錄（2026-11-30）

1. **`npx tsc --noEmit`**：0 錯誤。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：`83` 檔 / `751` 測試 100% PASS。
3. **`npx vitest run -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：`57` 檔 / `266` 測試 100% PASS。
4. **`npx vitest run -c vitest.occt.stress.config.ts --pool=forks --no-file-parallelism`**：`3` 檔 / `4` 高強度壓測 100% PASS（WASM `HEAPU8` 固定 `67,108,864` bytes / `64.00 MB`，零線性增長）。
5. **Playwright E2E (`BypassSandbox: true`)**：**11 套件 / 37 測項 100% PASS**：
   - `e2e/occt-resilience-gate3j.spec.ts`：3/3 PASS
   - `e2e/advanced-partdesign-gate3g.spec.ts`：16/16 PASS
   - `e2e/advanced-surface-varfillet-helix-gate3h.spec.ts`：6/6 PASS
   - `e2e/advanced-split-draft-text-wrap-gate3i.spec.ts`：5/5 PASS
   - 丙級考題全 UI 套件（`exam-301-1` / `302-1` / `303-2` / `304-3-3` / `308-1` / `308-2` / `308-3`）：7/7 PASS
6. **`vite build`**：0 錯誤通過。
7. **回歸驗收連帶修復**：
   - `src/workers/cad/TNPEngine.ts`、`src/types/occ.ts`：修正左手系 `gp_Ax3` (`!pos.Direct()`) 平面法向翻轉，消除 `exam-304-3-3` 旋轉底面於嚴格 `DANGLING` 守衛下之 `180°` 誤判。
   - `src/workers/cad/operations/makeTransform.ts`：中小型陣列 (`<= 6`) 改採依序 `fuseWithCompoundFallback`，避免相鄰共面實例於 `TopoDS_Compound` 批次聯集遺留接縫。
   - `src/workers/cad/operations/makeRib.ts`：改用包圍盒各軸向獨立夾限（±0.45 mm），兼顧 45° 斜向肋板內角完整包覆與匯出 STEP 跨距受控。
