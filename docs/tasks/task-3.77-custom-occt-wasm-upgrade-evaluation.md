# Task 3.77: 客製化 OCCT WASM 升級與 pthreads / COOP-COEP 長期獨立評估（階段五）

**狀態**：待實作 (`[ ]`) — **長期獨立評估軌（不阻塞階段一～四、Gate 3.J 與 Phase 4 上線）**
**依賴**：Task 3.76（Gate 3.J 完工後或任何獨立空檔期執行，與主線程式碼零耦合）
**執行模型建議**：`3.8 High` / `Argon`（產出技術評估報告與實驗性建置規格書；未獲使用者核准前不得改動正式 `public/occ/` 執行期二進位與部署標頭）

---

## 一、背景與目標（對應計畫書階段五與確認決策 3）

現有預編譯 `opencascade.wasm`（位於 [public/occ/](file:///d:/AI%20test/FWC/FreeWebCad/public/occ/manifest.json)，以分塊 `part0.bin` ～ `part3.bin` 載入）缺少以下三類進階符號與能力：
1. **Fuzzy Boolean 模糊容差 API**：`BOPAlgo_Options::SetFuzzyValue(Standard_Real)`（與 `SetUseOBB`）。
2. **進階線框與破面修復 API**：`ShapeFix_Wireframe`（以及選擇性的 `IGESControl_Reader` 支援評估）。
3. **多執行緒並行運算**：OCCT `OSD_Parallel` + Emscripten `pthreads`（搭配 `BOPAlgo_Options::SetRunParallel(true)` 與並行 `BRepMesh_IncrementalMesh`）。

由於重新編譯客製化 OCCT WASM 牽涉 Emscripten 工具鏈版本、匯出符號裁剪（檔案體積／Chunk 分割策略）、C++ RTTI/Exception 膠水層整合（Task 3.70 `installOCCTExceptionBridge` 亦需評估原生化或對齊），以及 **`pthreads` 強制依賴瀏覽器跨來源隔離（COOP/COEP 標頭與 `SharedArrayBuffer`）**，依**確認決策 3**列為獨立評估里程碑，專門產出可執行的建置規格與部署相容性決策報告。

---

## 二、具體評估項目與交付產物

本任務為**唯讀盤點、基準評估與規格產出任務**（除非額外核准建立獨立 POC 分支，否則嚴禁改動主線 `FreeWebCad/public/occ/` 或 Vite 正式標頭）：

1. **客製化符號裁剪與體積／載入影響評估**：
   - 盤點現行 [occ.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/types/occ.ts) 與 `public/occ/manifest.json` 實際使用之全部 OCCT 類別與函式清單。
   - 列舉建議新增匯出清單：`BOPAlgo_Options::SetFuzzyValue`、`SetUseOBB`、`SetRunParallel`、`ShapeFix_Wireframe`、`TopExp::MapShapes` / `TopTools_IndexedMapOfShape`（視 Task 3.74 探測結果）、選擇性 `IGESControl_Reader`，以及確認不再遺漏 `___cxa_can_catch` / `___cxa_is_pointer_type`。
   - 估算重新編譯後之 `.wasm` 原始體積、gzip/brotli 傳輸大小與分塊 `manifest.json` 拆分策略。
2. **Emscripten `pthreads` 與 COOP / COEP 部署可行性評估**：
   - 盤點啟用 `COOP: same-origin` 與 `COEP: require-corp`（或 `credentialless`）對現有 Vite dev server（[vite.config.ts](file:///d:/AI%20test/FWC/FreeWebCad/vite.config.ts)）、Playwright E2E 測試、靜態託管平台（GitHub Pages / Vercel / Cloudflare / Nginx）及第三方資源載入的影響。
   - 設計「雙軌 Fallback 載入架構評估」：支援 `crossOriginIsolated === true` 時啟用 pthreads WASM、否則自動降級至單執行緒 WASM 的切換機制評估。
3. **效能與幾何增益預測矩陣**：
   - 整理哪些現有瓶頸可望透過 `SetFuzzyValue`、`ShapeFix_Wireframe` 與 `SetRunParallel` 獲得進一步收益（例如多字元文字布林聯集、複雜薄殼與大網格細分），並對照階段一～四（Task 3.72 ～ 3.75）完成後的剩餘痛點，給出「是否啟動正式編譯」的 ROI 建議。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :--- | :--- |
| `docs/reports/custom-occt-wasm-upgrade-evaluation.md` | 新增 | 階段五完整技術評估報告（YAML/YAML-free YAML frontmatter 不強求，含匯出符號規格、Docker/Emscripten 編譯腳本草案、體積預估、COOP/COEP 矩陣與 ROI 決策建議） |
| `docs/MASTER_PLAN.md` | 修改 | 完工後勾選 Task 3.77 評估軌條目並附上報告連結 |

---

## 四、驗收基準與自我檢查閘門

1. **評估報告完整性**：涵蓋「精確 C++ 匯出符號清單（YAML/build config 規格）」、「WASM 體積與 Chunk 載入影響」、「COOP/COEP + `SharedArrayBuffer` 瀏覽器相容與部署門檻」、「與 Task 3.70 RTTI 橋接之相容策略」及「雙軌降級架構評估」五大章節。
2. **零主線侵入**：確認未更動 `FreeWebCad/public/occ/`、未破壞現行 `tsc --noEmit`、`vitest run` 與 `vite build`。
3. **唯讀隔離檢查**：零修改或編譯工作區內之 C++ 唯讀參考目錄。
