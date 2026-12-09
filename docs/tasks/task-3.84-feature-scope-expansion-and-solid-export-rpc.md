# Task 3.84: 多實體 Feature Scope 全特徵擴充與單體匯出 RPC（對應 P0 Stage 1 後續 Stage 2）

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.78（P0 Stage 1 核心）、Task 3.83（P0 Stage 6 核心完成後統一接入避免衝突）
**執行模型建議**：`Argon`（涉及全實體特徵 `FeatureScopeConfig` 作用域擴充、吸收鏈重寫回傳與 Comlink `Transferable ArrayBuffer` 單體匯出 RPC）
**設計規格藍本**：[p0-stage1.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage1.md)（後續階段 Stage 2）

---

## 一、背景與目標（對應 `p0-stage1.md` 後續 Stage 2）

Task 3.78 僅將 `FeatureScopeConfig` 接通至 `PAD` 與 `POCKET`，且尚未透過 `worker-rpc.ts` 與 `cad.worker.ts` 暴露給主執行緒。本任務將多實體局部作用域能力全面擴充至 PartDesign 全實體特徵，並打通 Worker RPC：

1. **契約層全面擴充（`src/types/features.ts`、`src/types/worker-rpc.ts`）**：
   - 將 `FeatureScopeConfig` 混入 `HoleFeature`、`RevolveFeature`、`GrooveFeature`、`SweepFeature`、`LoftFeature`、`RibFeature`、`LinearPatternFeature`、`CircularPatternFeature`、`MirrorFeature`（及配合局部單體邊/面特徵之作用域解析）；
   - `DAGRepairedFeatureUpdate` 新增 `targetSolidKeys?: string[]`（當上游發生 N→1 融合吸收時，通知前端將該特徵的舊 `solidKey` 自動轉址為存活主鍵）；
   - `DAGRecomputeMetadata` 新增 `solidCatalog?: Record<string, SolidCatalogEntry[]>`（按 `bodyId` 回報所有持久化實體目錄）；
   - `CADWorkerAPI` 新增 `getSolidCatalog?(bodyId: string): Promise<SolidCatalogEntry[]>`、`exportSolidSTEP(bodyId: string, solidKey: string): Promise<ArrayBuffer>` 與 `exportSolidSTL(bodyId: string, solidKey: string, linearDeflection: number): Promise<ArrayBuffer>`。
2. **全實體特徵接入 `solidScopeEngine`（`dagFeatureExecutor.ts` & `dagFingerprint.ts` & `DAGEngine.ts`）**：
   - `HOLE`、`REVOLVE`、`GROOVE`、`SWEEP`、`LOFT`、`RIB`、`LINEAR_PATTERN`、`CIRCULAR_PATTERN`、`MIRROR` 於 `solidRegistry` 啟用時統一走 `executeScopedBoolean` / `registerStandaloneSolids`（含 `mergeSolids === false` 獨立增料登記）；
   - 修飾特徵（`FILLET`、`CHAMFER`、`DRAFT`、`THICK_SOLID`）維持與 `solidRegistry` 同步（依目標子圖元鎖定單體或走 `syncRegistryFromCompoundFallback`），確保對 A 單體倒圓角後，B 單體的 `solidKey`、體積與面數仍 100% 保持原貌；
   - `dagFingerprint.ts` 將各特徵的 `scopeMode` 與 `targetSolidKeys` 納入 `computeFingerprint`，確保修改影響範圍精準觸發局部重算與血統重建。
3. **CAD Worker 零拷貝 RPC 接線（`cad.worker.ts`）**：
   - 實作 `getSolidCatalog`、`exportSolidSTEP` 與 `exportSolidSTL`，並透過 `Comlink.transfer(buffer, [buffer])` 零拷貝回傳獨立 `ArrayBuffer`；
   - `recomputeDocument` 結束後將 `solidCatalog` 隨 `DAGRecomputeMetadata` 同步供主執行緒查詢。

---

## 二、嚴格施工邊界

- **嚴禁修改 UI 與 Three.js 視埠檔案**（保留至 Task 3.86 專職處理 `src/ui/*`、`src/viewport/*`）。
- **零 C++ 盲搜**：嚴禁搜尋或修改工作區任何 `.h`/`.hxx`/`.cpp` 檔案。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/features.ts` | 修改 | 將 `FeatureScopeConfig` 混入 `HoleFeature`、`RevolveFeature`、`GrooveFeature`、`SweepFeature`、`LoftFeature`、`RibFeature`、`LinearPatternFeature`、`CircularPatternFeature`、`MirrorFeature` |
| `FreeWebCad/src/types/worker-rpc.ts` | 修改 | `DAGRepairedFeatureUpdate.targetSolidKeys`、`DAGRecomputeMetadata.solidCatalog`、`CADWorkerAPI` 新增 `getSolidCatalog` / `exportSolidSTEP` / `exportSolidSTL` |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 為全實體增減料與陣列鏡射特徵接通 `executeScopedBoolean` / `registerStandaloneSolids` 與吸收轉址回報 |
| `FreeWebCad/src/workers/cad/dagFingerprint.ts` | 修改 | 將 `scopeMode` / `targetSolidKeys` 併入對應特徵指紋計算 |
| `FreeWebCad/src/workers/cad/DAGEngine.ts` | 修改 | 於 `DAGRecomputeMetadata` 填充 `solidCatalog` 並同步寫回 `repairedFeatures.targetSolidKeys` |
| `FreeWebCad/src/workers/cad/cad.worker.ts` | 修改 | 實作 `getSolidCatalog`、`exportSolidSTEP`、`exportSolidSTL` RPC（`Comlink.transfer` 零拷貝） |
| `FreeWebCad/src/workers/__tests__/solidScopeExpansion.occt.test.ts` | 新增 | 真實 OCCT WASM 測試：驗證 `REVOLVE`、`GROOVE`、`HOLE`、`SWEEP`、`LOFT`、`RIB`、`PATTERN` 之局部 Scope 隔離、吸收轉址與跨特徵單體匯出零洩漏 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`vitest -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：`solidScopeExpansion.occt.test.ts` 與 `p0Stage1SolidScope.occt.test.ts` 全數 PASS（全庫 OCCT 零回歸）。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：所有 `exportSolidSTEP`/`exportSolidSTL` 連續呼叫均使用獨立 MEMFS 路徑與 `OCCTScope`，無 WASM 洩漏與 C++ 目錄污染。
