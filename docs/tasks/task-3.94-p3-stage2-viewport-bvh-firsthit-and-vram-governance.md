# Task 3.94: P3 Stage 2 — Three.js 視埠 BVH 拾取加速（firstHitOnly）、O(1) 區間切片高亮與 VRAM 零洩漏治理

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.91（`TransferableMeshPayload` 新增 `faceRanges` / `edgeRanges` / `tessellationMeta`）
**執行模型建議**：`3.8 High`（Three.js `three-mesh-bvh` 射線加速、`faceRanges`/`edgeRanges` $O(\log F)$ 反查與 $O(1)$ 切片高亮、WebGL VRAM 釋放生命週期治理；**零 C++ 讀取**）
**設計規格藍本**：[p3-stage1-perf-kernel-core.md](file:///d:/AI%20test/FWC/docs/tasks/p3-stage1-perf-kernel-core.md)（後續階段 P3 Stage 2 — 對應操作速度 Dimension 2 與 VRAM 穩定性 Dimension 5）

---

## 一、背景與目標（對應 P3 Stage 2）

Task 3.91 已讓 CAD Worker 輸出嚴格遞增的連續圖元區間索引 `faceRanges` / `edgeRanges`，但前端 Three.js 視埠尚未利用這些區間進行高速拾取與高亮，也尚未為 `three-mesh-bvh` 開啟 `firstHitOnly = true` 提前剪枝。本任務在視埠渲染與拾取層落地高效能管線：

1. **雙端共用純 TS 二分反查工具（`FreeWebCad/src/utils/subShapeRangeLookup.ts`）**：
   - 將 `findSubShapeRangeByPrimitive`（及按 `id` 查詢之快速索引輔助）抽離至純 TS `src/utils/subShapeRangeLookup.ts`，由 `tesselate.ts` 與視埠模組共同使用，嚴格遵守主執行緒零 WASM `import`（`GEMINI.md` 鐵律三）。
2. **`FreeWebCad/src/viewport/SelectionRaycaster.ts`（`firstHitOnly` + $O(\log F)$ 二分反查）**：
   - 為 `THREE.Raycaster` 啟用 `raycaster.firstHitOnly = true`（搭配 `three-mesh-bvh` 提前剪枝降低射線測試成本），同時確保多實體／基準面／邊線疊加拾取仍維持正確深度遮擋與 `Task 3.26` `indirect: true` 索引不變量；
   - 當 `mesh.userData.faceRanges` / `edgeRanges` 存在時，使用 `findSubShapeRangeByPrimitive` 以 $O(\log F)$ 反查精確 `faceIndex` / `edgeIndex`，缺失時無縫回退既有 `faceIdMap` / `edgeIdMap`。
3. **`FreeWebCad/src/viewport/RenderPipeline.ts`（掛載 `ranges` 與 VRAM 零洩漏治理）**：
   - 接收 `TransferableMeshPayload` 建構 Mesh / LineSegments 時，將 `faceRanges`、`edgeRanges`、`tessellationMeta` 掛載於對應 `userData`（並可建立 `Map<number, SubShapePrimitiveRange>` 快取）；
   - 強化熱更新與零件卸載時的 WebGL GPU 資源釋放：保證對舊的 `BufferGeometry` 依序執行 `disposeBoundsTree()`、`geometry.dispose()` 與專屬 `Material.dispose()`，杜絕顯存洩漏。
4. **`FreeWebCad/src/viewport/raycast/highlightMeshBuilder.ts`（$O(1)$ 區間切片高亮）**：
   - 升級 `appendFaceTriangles` 與 `appendEdgeSegments`：若存在 `faceRanges` / `edgeRanges`（或快取 `Map`），直接以 `[first, first + count)` 連續區間切片提取高亮頂點／索引緩衝區，將單次懸停／點選高亮由 $O(N_{\text{tri}})$ 全陣列線性掃描降為 $O(k_{\text{face}})$（尋址 $O(1)$）；若未附帶 `ranges` 則安全回退既有掃描邏輯。
5. **視埠效能與 VRAM 零洩漏測試（`FreeWebCad/src/viewport/__tests__/p3Stage2ViewportPerfAndVram.test.ts`）**：
   - 驗證 `firstHitOnly = true` 啟用狀態、$O(1)$ 區間切片高亮與舊全陣列掃描輸出頂點 100% 位元等價、連續 100 輪網格熱更新後追蹤幾何體／材質／BVH 資源零殘留洩漏。

---

## 二、嚴格施工邊界

- **Strict File Allowlist（僅限下列檔案與測試）**：
  - `FreeWebCad/src/utils/subShapeRangeLookup.ts`（新增純 TS 工具）
  - `FreeWebCad/src/workers/cad/operations/tesselate.ts`（僅改為 re-export `findSubShapeRangeByPrimitive`，不重複實作）
  - `FreeWebCad/src/viewport/SelectionRaycaster.ts`
  - `FreeWebCad/src/viewport/RenderPipeline.ts`
  - `FreeWebCad/src/viewport/raycast/highlightMeshBuilder.ts`
  - `FreeWebCad/src/viewport/__tests__/p3Stage2ViewportPerfAndVram.test.ts`（新增）
- **明確禁改清單**：嚴禁修改 `DAGEngine.ts`、`cad.worker.ts`、`booleanOps.ts`、`OCCTLoader.ts`、`workerPool.ts` 及任何 `src/ui/**`。
- **零 C++ 讀取與零 WASM 隔離**：依 `GEMINI.md` 鐵律一與三，零 C++ 讀取，主執行緒嚴禁引入任何 Worker/WASM 模組。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/utils/subShapeRangeLookup.ts` | 新增 | 純 TS `findSubShapeRangeByPrimitive`（$O(\log F)$ 二分搜尋）與範圍查詢索引輔助 |
| `FreeWebCad/src/workers/cad/operations/tesselate.ts` | 修改 | 改為從 `subShapeRangeLookup.ts` re-export `findSubShapeRangeByPrimitive` |
| `FreeWebCad/src/viewport/SelectionRaycaster.ts` | 修改 | 開啟 `raycaster.firstHitOnly = true`（維持 `indirect: true` 與遮擋邏輯），整合 $O(\log F)$ `ranges` 反查 |
| `FreeWebCad/src/viewport/RenderPipeline.ts` | 修改 | 掛載 `faceRanges` / `edgeRanges` / `tessellationMeta` 至 `userData`，強化 `disposeBoundsTree` / `geometry.dispose` / `material.dispose` |
| `FreeWebCad/src/viewport/raycast/highlightMeshBuilder.ts` | 修改 | `appendFaceTriangles` / `appendEdgeSegments` 升級 $O(1)$ 區間切片萃取＋無 `ranges` 安全回退 |
| `FreeWebCad/src/viewport/__tests__/p3Stage2ViewportPerfAndVram.test.ts` | 新增 | 驗證 `firstHitOnly`、切片高亮位元等價性與 100 輪熱更新 VRAM 零洩漏 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量單元與視埠測試（含 `bvhIndirectFaceSelection.test.ts` 與新測試）100% PASS。
3. **`npm run build`**：`vite build` 正式打包零錯誤。
4. **GPU 資源與隔離檢查**：100 輪網格替換後舊幾何體／BVH／材質 100% `dispose()`；零讀取 C++ 目錄。
