# Task 3.85: 曲線／進階曲面／頂點縮進之 Worker 指紋、TNP 回寫、黃色即時預覽與網格安全閉環

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.84（依序銜接 `worker-rpc.ts`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`cad.worker.ts`）
**執行模型建議**：`Argon`（整合 P0 Stage 2～6 全部 Worker B 階段：指紋依賴圖、TNP 修復負載、降載即時黃色預覽、`tesselate.ts` 防重複網格化與 `inParallel = false` 護欄）
**設計規格藍本**：[p0-stage2.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage2.md) (Stage 3)、[p0-stage3.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage3.md) (Stage 3B)、[p0-stage4.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage4.md) (Stage 4B)、[p0-stage5.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage5.md) (Stage 5B)、[p0-stage6.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage6.md) (Stage 6B)

---

## 一、背景與目標（匯總 P0 Stage 2～6 後續 Worker B 階段）

Task 3.79～3.83 已交付各幾何運算核心，但仍有五項跨模組 Worker 接線尚未打通，須於前端 UI 接入前一次完成閉環：

1. **補齊 `dagFingerprint.ts` 與 `DAGEngine.ts` 上游依賴連動（Stage 2B / 3B）**：
   - `buildDependencyGraph` 與 `computeFingerprint` 補齊 `case 'SPIRAL'` 與 `case 'PROJECTED_CURVE'`（完整追蹤 `basePlaneOrFaceRef`、`sourceSketchId`、`sourceCurveFeatureId`、`sourceEdgeRefs`、`secondarySketchId`、`targetFaces`、`targetPlaneId`、`directionRef`、`apexPointRef` 等上游特徵與基準面/軸/點依賴）；
   - `case 'SWEEP'` 明確納入 `pathSpiralId`、`pathCurveFeatureId` 與 `auxiliarySpineFeatureId` 獨立切換指紋，確保在兩者之間切換或編輯上游 `DatumPlane` 時精準失效重算。
2. **擴充 `DAGRepairedFeatureUpdate` TNP 修復負載與回寫（Stage 3B / 4B / 5B / 6B）**：
   - 在 `src/types/worker-rpc.ts` 為 `DAGRepairedFeatureUpdate` 補齊：
     - `sourceEdgeRefs?: TopoSubShapeRef[]`、`directionRef?: string | TopoSubShapeRef`（`PROJECTED_CURVE`）；
     - `profileEdgeRefs?: TopoSubShapeRef[]`、`pathEdgeRefs?: TopoSubShapeRef[]`、`supportFaceRef?: TopoSubShapeRef`、`guideCurveRefs?: SurfaceSweepGuideRef[]`（`SURFACE_SWEEP`）；
     - `guideCurves?: LoftGuideCurveRef[]`、`startConstraint?: LoftEndConstraint`、`endConstraint?: LoftEndConstraint`、`direction1Curves?: SurfaceBoundaryEdgeSpec[]`、`direction2Curves?: SurfaceBoundaryEdgeSpec[]`（`LOFT` / `SURFACE_LOFT` / `SURFACE_BOUNDARY`）；
     - `setbackVertices?: SetbackVertexSpec[]`（`FILLET` 頂點與各匯聚邊縮進 TNP 重定位回寫）。
   - 於 `dagFeatureExecutor.ts` 確保上述所有修復欄位在 TNP 發生局部幾何重定位時真實回寫並隨 `repairedFeatures` 送回主執行緒。
3. **接通 `cad.worker.ts` 輕量黃色即時預覽（Stage 2B / 3B / 4B / 5B / 6B）**：
   - `generateFeaturePreview(doc, activeFeature)` 完整支援：
     - `'SPIRAL'`：輸出 `bodyKind: 'CURVE'` 黃色線框預覽；
     - `'PROJECTED_CURVE'`：輸出 `bodyKind: 'CURVE'` 黃色空間線框預覽；
     - `'SURFACE_SWEEP'`：自動啟用 `previewMode: true`（12–16 站粗採樣、跳過繁重自交檢測與 `UnifySameDomain`）輸出 `bodyKind: 'SURFACE'` 黃色預覽；
     - `'LOFT'`（進階）/`'SURFACE_LOFT'`/`'SURFACE_BOUNDARY'`：自動啟用 `previewMode: true`（`stationDensity = 5`、`NbPtsOnCur = 8, NbIter = 1`）；
     - `'FILLET'`（含 `setbackVertices`）：自動啟用 `previewMode: true`（強制 `G1`、`Degree = 3`、`NbPtsOnCur = 10`、`NbIter = 1`，跳過深度 `ShapeFix_Shape_2`）。
4. **全面核實 `tesselate.ts` 網格安全與多實體分塊識別**：
   - 全檔案核實 `BRepMesh_IncrementalMesh_2(..., inParallel = false)`，杜絕 Emscripten pthreads 執行期崩潰；
   - 對重網格化或自快取形體複製進入細分之路徑，確保透過 `BRepBuilderAPI_Copy_2(shape, true, false)`（`copyMesh = false`）清除舊三角化快取，防範重複網格化無窮迴圈或跨輪殘影；
   - 支援在 `TransferableMeshPayload`（如選擇性 `solidSubRanges` 或按 `solidRegistry` Face 分組對照資料，不破壞既有零拷貝 `ArrayBuffer` 契約）提供主執行緒單體選取與高亮所需映射。

---

## 二、嚴格施工邊界

- **僅限 Worker 層與 RPC 契約**：嚴禁修改 `src/ui/*` 與 `src/viewport/*`（留待 Task 3.86～3.88）。
- **零 C++ 盲搜**：嚴禁搜尋或開啟 `FreeCAD-main/` 或 OCCT 參考目錄。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/worker-rpc.ts` | 修改 | 擴充 `DAGRepairedFeatureUpdate` 所有 P0 新特徵 TNP 回寫欄位，並按需擴充單體網格識別中繼資料 |
| `FreeWebCad/src/workers/cad/dagFingerprint.ts` | 修改 | 補齊 `SPIRAL`、`PROJECTED_CURVE` 依賴圖與指紋，補齊 `SWEEP` 螺旋/投影路徑切換指紋 |
| `FreeWebCad/src/workers/cad/DAGEngine.ts` | 修改 | 確保 `DatumPlane` 變更連動 `SPIRAL`/`PROJECTED_CURVE`，並將 TNP 修復陣列完整匯出至 metadata |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 回寫 `sourceEdgeRefs`、`directionRef`、`guideCurves`、`startConstraint`、`endConstraint`、`direction1Curves`、`direction2Curves`、`setbackVertices` 等修復結果 |
| `FreeWebCad/src/workers/cad/cad.worker.ts` | 修改 | `generateFeaturePreview` 接通五大能力輕量降載即時預覽（`previewMode: true`） |
| `FreeWebCad/src/workers/cad/operations/tesselate.ts` | 修改 | 核實 `inParallel = false`、`BRepBuilderAPI_Copy_2` 清除舊網格快取與多實體 Face-Solid 歸屬標記支援 |
| `FreeWebCad/src/workers/__tests__/p0WorkerPreviewAndTnp.occt.test.ts` | 新增 | 真實 OCCT WASM 測試：驗證 `DatumPlane` 變更觸發 `SPIRAL`/`PROJECTED_CURVE` 重算、`SWEEP` 路徑切換、五大預覽降載路徑、TNP 修復回寫與 50 次重網格化 `HEAPU8` 零洩漏 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`vitest -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：`p0WorkerPreviewAndTnp.occt.test.ts` 與既有全量 OCCT 測試 100% PASS。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：重網格化 `Copy_2` 與預覽路徑 100% 經 `OCCTScope` 釋放，零 C++ 目錄污染。
