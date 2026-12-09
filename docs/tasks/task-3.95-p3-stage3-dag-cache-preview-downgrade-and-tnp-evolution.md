# Task 3.95: P3 Stage 3 — DAG 重算網格快取跳過、預覽畫質降載、非活躍網格清理與四階段 TNP 演變映射

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.91（批次布林、自適應細分與安全網格清理核心）、Task 3.92（共用草圖 DAG 接線完工後統一修改 `DAGEngine.ts` 與 `cad.worker.ts`，避免平行衝突）
**執行模型建議**：`Argon`（涉及 `DAGEngine.ts` 細分快取與安全網格回收、`cad.worker.ts` 兩段式畫質調度、多工具特徵批次布林接入與 `TNPEngine.ts` 四階段拓撲演變追蹤）
**設計規格藍本**：[p3-stage1-perf-kernel-core.md](file:///d:/AI%20test/FWC/docs/tasks/p3-stage1-perf-kernel-core.md)（後續階段 P3 Stage 3 — 對應建模速度 Dimension 3 與長時穩定性 Dimension 5；註：藍本所稱 `topoHistory.ts` 對應本專案實際模組 `FreeWebCad/src/workers/cad/TNPEngine.ts`）

---

## 一、背景與目標（對應 P3 Stage 3）

Task 3.91 建立了 `batchBooleanShapes`、`computeAdaptiveTessellationParams`（`'PREVIEW'` vs `'QUALITY'`）與 `cleanShapeTriangulation`，本任務將這些能力全面接通至 DAG 重算調度層、`cad.worker.ts` 預覽／正式管線及 `TNPEngine.ts` 拓撲演變追蹤：

1. **DAG 細分快取跳過與非活躍歷史網格回收（`FreeWebCad/src/workers/cad/DAGEngine.ts`）**：
   - **Tip 未變更快取跳過**：當 Body Tip 特徵 ID、特徵指紋與底層 `TopoDS_Shape` 均未變更時，跳過冗餘 `tesselateShape` 細分，直接複用或快速回報；
   - **非活躍歷史節點 `Poly_Triangulation` 安全回收**：每次 `recomputeDocument` 結束後，蒐集所有活躍保護形體（當前各 Body Tip 形體與 `solidRegistry` 內活躍單體），對非活躍中間快取節點呼叫 `cleanShapeTriangulation(oc, histShape, activeProtectedShapes, scope)`；藉 `IsPartner` 跨子面保護確保絕不誤刪活躍實體共用的三角網格。
2. **多工具布林熱點全面接入 `batchBooleanShapes`（`FreeWebCad/src/workers/cad/operations/booleanOps.ts` / `dagFeatureExecutor.ts`）**：
   - 確保特徵管線中多工具布林熱點（如 `LINEAR_PATTERN` / `CIRCULAR_PATTERN` / `MIRROR`、`HOLE` 多孔、`SKETCH_TEXT` 多字元聯集等）預設透過 `batchBooleanShapes`（`SetNonDestructive(true)`＋`SetArguments`/`SetTools` 單次提交）執行加速，同時維持 TNP 歷史收集相容。
3. **預覽降載與正式自適應高品質切換（`FreeWebCad/src/workers/cad/cad.worker.ts`）**：
   - `generateFeaturePreview` 全面切換為 `tesselateShape(oc, previewShape, previewId, { quality: 'PREVIEW' })`（低面數 0.50 rad 互動拖曳預覽，並維持 `fillHistory: false`）；
   - `recomputeDocument` 正式重算全面切換為 `tesselateShape(oc, tipShape, tipFeatureId, { quality: 'QUALITY', solidMetadata, cleanCachedMesh: false })`（全域尺度自適應 0.35 rad＋解析光滑法線，並完整保留 `solidSubRanges` 與非破壞性既有面網格複用）。
4. **四階段 TNP 拓撲演變追蹤補齊（`FreeWebCad/src/workers/cad/TNPEngine.ts`）**：
   - 在現有 `Modified` / `IsDeleted` 演變紀錄上補齊 `Generated` 拓撲演變查詢與記錄，建立完整的上對下（Parent→Child：`Modified` / `Generated` / `Deleted`）與下對上（Child→Parent 溯源）四階段 ElementMap 演變查核；
   - 確保 `batchBooleanShapes`（`SetNonDestructive(true)`）與 `UnifySameDomain` 後下游圓角／倒角／草圖附著面之 TNP 尋回更精準，嚴格維持 Task 3.75 `DANGLING` 不靜默回退舊索引的安全原則。
5. **真實 OCCT WASM 整合測試（`FreeWebCad/src/workers/__tests__/p3Stage3DagCacheAndTnpEvolution.occt.test.ts`）**：
   - 驗證 Tip 未變更重算跳過細分、非活躍歷史節點三角網格已清理且活躍 Tip 網格 100% 完好、`PREVIEW` 預覽三角形數量顯著少於 `QUALITY`、四階段 `Generated`/`Modified` TNP 歷史追蹤正確與 `OCCTScope` 零洩漏。

---

## 二、嚴格施工邊界

- **Strict File Allowlist（僅限 CAD Worker 核心層與測試）**：
  - `FreeWebCad/src/workers/cad/DAGEngine.ts`
  - `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts`
  - `FreeWebCad/src/workers/cad/cad.worker.ts`
  - `FreeWebCad/src/workers/cad/TNPEngine.ts`
  - `FreeWebCad/src/workers/__tests__/p3Stage3DagCacheAndTnpEvolution.occt.test.ts`（新增）
- **明確禁改清單**：嚴禁修改 `OCCTLoader.ts`、`workerPool.ts`、`src/ui/**`、`src/viewport/**`、`src/store/**` 或 `package.json`。
- **零 C++ 盲搜**：依 `GEMINI.md` 鐵律一，嚴禁搜尋或修改 C++ 參考目錄。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/workers/cad/DAGEngine.ts` | 修改 | 實作 Tip 未變更快取跳過細分與非活躍歷史節點 `cleanShapeTriangulation` 安全清理 |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 確保多工具布林與預覽路徑完整對接 `batchBooleanShapes` 與 `EvolutionHistorySession` |
| `FreeWebCad/src/workers/cad/cad.worker.ts` | 修改 | `generateFeaturePreview` 切換 `quality: 'PREVIEW'`；`recomputeDocument` 切換 `quality: 'QUALITY'` 並保留 `solidMetadata` |
| `FreeWebCad/src/workers/cad/TNPEngine.ts` | 修改 | 補齊 `Generated` 拓撲演變與四階段上對下／下對上追蹤查核 |
| `FreeWebCad/src/workers/__tests__/p3Stage3DagCacheAndTnpEvolution.occt.test.ts` | 新增 | DAG 細分跳過、非活躍清理、`PREVIEW`/`QUALITY` 降載與 `Generated`/`Modified` TNP OCCT 整合測試 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/p3Stage3DagCacheAndTnpEvolution.occt.test.ts src/workers/__tests__/tnpEvolutionAndDanglingGuard.occt.test.ts src/workers/__tests__/p0WorkerPreviewAndTnp.occt.test.ts`**：全數 PASS 且全庫 OCCT 零回歸。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：無 WASM 洩漏且無污染 C++ 參考目錄。
