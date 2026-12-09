# Task 3.96: P3 Stage 4 — OCCT WASM 平行分塊啟動加速、高水位記憶體監測與搶佔式雙 Worker 熱回收

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.95（`cad.worker.ts` 兩段式細分與 DAG 快取完工）
**執行模型建議**：`Argon`（涉及 `OCCTLoader.ts` 平行分塊下載與 Cache Storage 快取、`workerPool.ts` 搶佔式請求淘汰與雙 Worker 調度、`HEAPU8.byteLength` 高水位監測與 `worker.terminate()` 熱回收無縫重水合）
**設計規格藍本**：[p3-stage1-perf-kernel-core.md](file:///d:/AI%20test/FWC/docs/tasks/p3-stage1-perf-kernel-core.md)（後續階段 P3 Stage 4 — 對應啟動加速 Dimension 1 與長時穩定性 Dimension 5）

---

## 一、背景與目標（對應 P3 Stage 4）

為確保大型瀏覽器端 CAD 在冷啟動與長時高密度建模下依然快速且不發生記憶體膨脹或 OOM 崩潰，本任務完成系統啟動加速與 Worker 生命週期熱回收治理：

1. **平行分塊載入與本地快取（`FreeWebCad/src/workers/cad/OCCTLoader.ts`）**：
   - 將目前序列下載 `public/occ/` 分塊的邏輯升級為受控並發（並發池大小可設，預設 4–6）的平行抓取，精確計算各分塊已下載位元組並確保進度條單調遞增不回退；
   - 支援 Cache Storage API（當執行環境提供 `caches` 且非 Node 無頭測試時，依 `manifest` 版本雜湊快取已組裝／分塊二進位；不支援或私密模式異常時自動無縫降級走標準 `fetch`，絕不拋錯阻塞）。
2. **WASM Heap 記憶體遙測與文件重水合契約（`src/types/worker-rpc.ts`、`src/workers/cad/cad.worker.ts`）**：
   - 新增 `WorkerMemoryTelemetry`（回報 `wasmHeapBytes` 即 `HEAPU8.byteLength`、`cachedShapeCount`、`solidRegistryCount`、`recomputeCount`）與 `CADWorkerAPI.getMemoryTelemetry()`；
   - `cad.worker.ts` 支援 `rehydrateDocument(doc: DocumentTree)` 快速重水合與可取消／版本化預覽請求編號（新預覽到達即早期捨棄過期排程，避免拖曳滑桿卡頓）。
3. **搶佔式請求排程與高水位熱回收機制（`FreeWebCad/src/workers/workerPool.ts`）**：
   - **搶佔式最新請求優先（Last-Write-Wins）**：對高頻 `generateFeaturePreview` 請求僅保留最新待執行版本，自動取消或跳過中間過期任務；
   - **備援預熱與熱回收池**：支援可設定高水位門檻（預設例如 512 MB，測試可覆寫）與閒置安全時機檢查；當 `wasmHeapBytes` 觸及門檻時，於背景預熱替補 CAD Worker、等待當前排程任務安全落盤後對舊 Worker 呼叫 `worker.terminate()` 徹底歸還 OS 實體記憶體，並以最新 `DocumentTree` 自動重水合新 Worker，全程對使用者無感（建模狀態、特徵樹與選取不遺失）。
4. **單元與生命週期模擬測試（`FreeWebCad/src/workers/__tests__/p3Stage4LoaderAndHotRecycle.test.ts`）**：
   - 驗證平行分塊下載正確按原始順序組裝二進位、進度回呼單調遞增、Cache Storage 命中／降級容錯、高頻預覽搶佔淘汰過期請求、高水位觸發 `terminate()` 與重水合後重算結果一致。

---

## 二、嚴格施工邊界

- **Strict File Allowlist（僅限下列檔案與測試）**：
  - `FreeWebCad/src/workers/cad/OCCTLoader.ts`
  - `FreeWebCad/src/workers/workerPool.ts`
  - `FreeWebCad/src/workers/cad/cad.worker.ts`
  - `FreeWebCad/src/types/worker-rpc.ts`
  - `FreeWebCad/src/workers/__tests__/p3Stage4LoaderAndHotRecycle.test.ts`（新增）
  - （若須傳遞 `DocumentTree` 快照觸發重水合，僅可於 `src/store/` 呼叫既有同步介面，禁止改動任何建模屬性面板或視埠幾何邏輯）
- **明確禁改清單**：嚴禁修改 `tesselate.ts`、`booleanOps.ts`、`contourResolver.ts`、`TNPEngine.ts`、`src/viewport/**`。
- **零 C++ 盲搜**：依 `GEMINI.md` 鐵律一，嚴禁搜尋或讀取 `.h`/`.hxx`/`.cpp` 檔案。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/worker-rpc.ts` | 修改 | 新增 `WorkerMemoryTelemetry` 與 `getMemoryTelemetry` / `rehydrateDocument` RPC 契約 |
| `FreeWebCad/src/workers/cad/OCCTLoader.ts` | 修改 | 平行分塊下載池（並發 4–6）、單調進度彙報與 Cache Storage 版本快取（含安全降級） |
| `FreeWebCad/src/workers/cad/cad.worker.ts` | 修改 | 實作 `getMemoryTelemetry`、`rehydrateDocument` 與預覽請求版本號早期中止 |
| `FreeWebCad/src/workers/workerPool.ts` | 修改 | 實作高頻預覽搶佔排程、WASM Heap 高水位監測、雙 Worker 預熱與 `terminate()` 熱回收重水合 |
| `FreeWebCad/src/workers/__tests__/p3Stage4LoaderAndHotRecycle.test.ts` | 新增 | 平行下載組裝、Cache 降級、搶佔排程與高水位熱回收重水合測試 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試（含 `occtLoader.test.ts`、`workerPool.test.ts` 與新測試）100% PASS。
3. **`npm run test:occt -- src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts`**：OCCT 核心測試無回歸。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **生命週期檢查**：熱回收前確認無懸掛未決 Promise 洩漏，舊 Worker 確實呼叫 `terminate()`，且無污染 C++ 參考目錄。
