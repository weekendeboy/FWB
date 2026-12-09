# Task 3.91: P3 Stage 1 — 非破壞性批次布林引擎與全域尺度自適應解析法線細分核心

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.90（共用 `src/types/occ.ts`，採順序執行避免衝突）
**執行模型建議**：`Argon`（涉及 `BRepAlgoAPI_*_1` 批次多工具布林、`SetNonDestructive(true)`、`BOPAlgo_Glue` 前置防呆回退、`StdPrs_ToolTriangulatedShape.Normal` 解析法線、`TopLoc_Location.IsIdentity()` 零配置快速路徑與 `IsPartner` 共享 `TShape` 網格清理防呆）
**設計規格藍本**：[p3-stage1-perf-kernel-core.md](file:///d:/AI%20test/FWC/docs/tasks/p3-stage1-perf-kernel-core.md)

---

## 一、背景與目標（對應 P3 Stage 1：操作速度 / 建模速度 / 長時穩定性核心）

現行 CAD Worker 中，`BRepMesh_IncrementalMesh_2` 使用固定偏差且部分參數需規範為 `inParallel = false`，尚缺全域包圍盒尺度自適應偏差、解析曲面光滑法線、`faceRanges`/`edgeRanges` 連續區間索引與安全網格卸載；同時 `booleanOps.ts` 尚未啟用 `SetNonDestructive(true)` 與單次批次多工具提交（`SetArguments` + `SetTools`）。本任務依 [p3-stage1-perf-kernel-core.md](file:///d:/AI%20test/FWC/docs/tasks/p3-stage1-perf-kernel-core.md) 建立核心引擎最小閉環：

1. **補齊實測 WASM 契約與 RPC 負載結構（`src/types/occ.ts`、`src/types/worker-rpc.ts`）**：
   - 於 `src/types/occ.ts` 補上 `TopoDS_Shape.IsPartner`、`gp_Dir.Transformed`、`TopLoc_Location.IsIdentity`、`TColgp_Array1OfDir`、`Poly_Connect`、`StdPrs_ToolTriangulatedShape`、`BRepTools.Clean`、`BRepAlgoAPI_BatchOptions`、`BRepAlgoAPI_Fuse_1`/`Cut_1`/`Common_1`、`Poly_Connect_2`、`TColgp_Array1OfDir_2`、`ShapeUpgrade_UnifySameDomain` 安全輸入選項。
   - 於 `src/types/worker-rpc.ts` 新增 `TessellationQualityPreset`（`'PREVIEW' | 'QUALITY'`）、`SubShapePrimitiveRange`、`TessellationMetrics`，並於 `TransferableMeshPayload` 向下相容新增可選欄位 `faceRanges`、`edgeRanges`、`tessellationMeta`。
2. **操作速度與安全清理核心（`src/workers/cad/operations/tesselate.ts`）**：
   - 強制所有 `BRepMesh_IncrementalMesh_2` 呼叫傳入 `isRelative = false, inParallel = false`；
   - 新增 `computeAdaptiveTessellationParams`：以 `Bnd_Box_1 + BRepBndLib.Add` 計算整體包圍盒對角線 `D`，換算 `'QUALITY'`（`coeff=0.001`, `0.35 rad`, `[0.005, 2.0] mm`）與 `'PREVIEW'`（`coeff=0.0025`, `0.50 rad`, `[0.02, 5.0] mm`）；
   - `tesselateShape` 整合 `StdPrs_ToolTriangulatedShape.Normal` 解析光滑法線（嚴禁對 `REVERSED` 面重複取負號；`!loc.IsIdentity()` 時須呼叫 `dir.Transformed(trsf)` 並即時 `.delete()`；退化面逐面回退叉積平均法線並計入 `fallbackNormalFaces`）與 `loc.IsIdentity()` 零配置快速路徑；
   - 輸出嚴格遞增無重疊之 `faceRanges`/`edgeRanges` 與 `tessellationMeta`，並匯出 $O(\log F)$ 二分反查 `findSubShapeRangeByPrimitive`；
   - 實作含頂層＋子面 `HashCode`/`IsPartner` 共享 `TShape` 防護之 `cleanShapeTriangulation`（安全封裝 `BRepTools.Clean`）。
3. **建模速度與非破壞性批次布林核心（`src/workers/cad/operations/booleanOps.ts`）**：
   - 全面預設開啟 `SetNonDestructive(options?.nonDestructive !== false)` 與 `ShapeUpgrade_UnifySameDomain.SetSafeInputMode(true)`＋`KeepShape(s)`；
   - 新增 `checkGluePrecondition`：計算 3D AABB 三軸交集厚度，僅對純表面貼合（`ALLOWED_SURFACE_CONTACT`）放行 Glue，遇實質穿透（`REJECTED_INTERIOR_OVERLAP`）嚴格降級回 `'OFF'`；
   - 新增 `batchBooleanShapes`：透過 `BRepAlgoAPI_*_1` + `TopTools_ListOfShape_1` 一次提交 `SetArguments` + `SetTools`，若 Glue 結果不合法則自動降級 `'OFF'` 重算，若批次失敗則無縫回退逐一模式；並讓 `multiBooleanShapes` 複用其批次加速路徑。
4. **無頭數學與長時壓測考卷（`src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts`）**：
   - 實作 Q1～Q6（含 1mm vs 500mm 自適應、內孔/旋轉90°/鏡射法線不變量、`faceRanges` 1:1 等價、6孔/4凸台批次布林與多實體無損隔離、Glue 貼合放行與穿透回退、`IsPartner` 防護與 50 輪 WASM `HEAPU8.length` 嚴格零增長）。

---

## 二、嚴格施工邊界與既有相容性檢查點

- **Strict File Allowlist（僅限修改／新增以下 4 個生產檔 + 1 個測試檔）**：
  1. `FreeWebCad/src/types/occ.ts`
  2. `FreeWebCad/src/types/worker-rpc.ts`
  3. `FreeWebCad/src/workers/cad/operations/tesselate.ts`
  4. `FreeWebCad/src/workers/cad/operations/booleanOps.ts`
  5. `FreeWebCad/src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts`
- **明確禁改清單**：嚴禁修改 `DAGEngine.ts`、`cad.worker.ts`、`OCCTLoader.ts`、`workerPool.ts`、`ShapeRegistry.ts`、`TNPEngine.ts`、任何 `src/viewport/**`、`src/ui/**`、`src/store/**` 或 `package.json`。
- **關鍵既有相容性檢查點（防呆避坑）**：
  1. **`tesselateShape` 既有 6 參數與 `TesselateShapeOptions` 相容**：現行 `tesselate.ts` 已包含 Task 3.85 之 `TesselateShapeOptions`（`solidMetadata`、`cleanCachedMesh`）與 `tesselateShape(oc, shape, featureId, linDeflection, angDeflection, options)` 呼叫形狀。擴充第 4 參數為 `linDeflectionOrOptions?: number | TessellationOptions` 時，`TessellationOptions` 須相容保留 `solidMetadata` 與 `cleanCachedMesh`（並保留 `TesselateShapeOptions` 匯出），確保多實體 `solidSubRanges` 及既有 `shouldCopyClean` 邏輯不破壞既有測試，亦不干擾 Q4/Q6 之非破壞性網格複用與清理驗證。
  2. **`BooleanGlueMode` 既有枚舉相容**：現行 `booleanOps.ts`（Task 3.73）已匯出 `BooleanGlueMode = 'NONE' | 'COINCIDENT' | 'SHIFT'`，而藍本考卷使用 `'OFF' | 'SHIFT' | 'FULL'`。實作時須將 `BooleanGlueMode` 擴充為向下相容聯集 `'OFF' | 'NONE' | 'SHIFT' | 'FULL' | 'COINCIDENT'`，內部正規化 `'NONE' → 'OFF'`、`'COINCIDENT' → 'FULL'`，確保既有 Task 3.73 測試與 Q5 考卷皆 100% PASS。
  3. **明確禁呼清單**：嚴禁出現 `SetFuzzyValue`、`SetUseOBB`、`BOPAlgo_PaveFiller`、`BinTools`、`BRepLib_ToolTriangulatedShape`、`Message_ProgressRange_1` 及 `inParallel = true`。
- **零 C++ 盲搜**：依 `GEMINI.md` 鐵律一，嚴禁對 `FreeCAD-main/` 或 OCCT 參考目錄執行全域搜尋。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/occ.ts` | 修改 | 補齊 `IsPartner`、`Transformed`、`IsIdentity`、`Poly_Connect_2`、`TColgp_Array1OfDir_2`、`StdPrs_ToolTriangulatedShape`、`BRepTools.Clean`、`BRepAlgoAPI_*_1`、`BRepAlgoAPI_BatchOptions`、`ShapeUpgrade_UnifySameDomain` 安全模式 |
| `FreeWebCad/src/types/worker-rpc.ts` | 修改 | 新增 `TessellationQualityPreset`、`SubShapePrimitiveRange`、`TessellationMetrics` 及 `TransferableMeshPayload` 之可選欄位 |
| `FreeWebCad/src/workers/cad/operations/tesselate.ts` | 修改 | 強制 `inParallel=false`；實作 `computeAdaptiveTessellationParams`、`findSubShapeRangeByPrimitive`、`cleanShapeTriangulation`、解析法線、`IsIdentity` 快速路徑與 `faceRanges`/`edgeRanges` |
| `FreeWebCad/src/workers/cad/operations/booleanOps.ts` | 修改 | 開啟 `SetNonDestructive(true)` 與 `SetSafeInputMode(true)`；新增 `checkGluePrecondition`、`batchBooleanShapes` 並讓 `multiBooleanShapes` 複用批次加速 |
| `FreeWebCad/src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts` | 新增 | Q1～Q6 無頭真實 OCCT WASM 數學與 50 輪 Heap 零增長考卷 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts src/workers/__tests__/tesselate.occt.test.ts src/workers/__tests__/leak.tesselate.occt.test.ts`**：Q1～Q6 與既有細分/洩漏測試 100% PASS。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：50 輪壓測第 10 輪後 `HEAPU8.length` 嚴格零增長，無污染 C++ 參考目錄。
