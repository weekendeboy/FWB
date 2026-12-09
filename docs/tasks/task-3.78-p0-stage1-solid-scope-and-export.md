# Task 3.78: P0 Stage 1 — 多實體特徵作用域核心（Feature Scope）與單體 STEP / STL 匯出

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.76（Gate 3.J 全量回歸驗收完工）
**執行模型建議**：`Argon`（涉及 `solidScopeEngine.ts` 多實體血統註冊、Extract-Operate-Recombine 局部布林、`TopAbs_REVERSED` Binary STL 序列化與 `OCCTScope` 所有權嚴格隔離）
**設計規格藍本**：[p0-stage1.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage1.md)

---

## 一、背景與目標（對應 P0 Stage 1）

在當前多實體（`mergeSolids: false`）工作流中，`PAD` 與 `POCKET` 對全體 `currentSolid` 執行布林與 `ShapeUpgrade_UnifySameDomain`，導致跨界特徵誤黏合或誤切鄰近獨立實體，且缺乏獨立單體 STEP / Binary STL 匯出核心。本任務依 [p0-stage1.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage1.md) 在 CAD Worker 層建立最小閉環（嚴禁觸動 UI、Three.js 視埠與 `cad.worker.ts` RPC 外殼）：

1. **契約層擴充**：定義 `FeatureScopeMode`（`'ALL_BODIES' | 'AUTO_SELECTED' | 'SELECTED_BODIES'`）、`FeatureScopeConfig` 與純資料 `SolidCatalogEntry`，並向後相容混入 `PadFeature` 與 `PocketFeature`。
2. **持久化多實體血統註冊表與 Extract-Operate-Recombine 引擎（`solidScopeEngine.ts`）**：
   - `SolidIdentityRegistry` 平行於 `ShapeRegistry` 維護每個 `solidKey` 的獨立 `BRepBuilderAPI_Copy_2` 深拷貝副本、體積、質心與 AABB，並支援多進一出吸收鏈追蹤（`recordAbsorption` / `resolveAbsorbedKey`）與全量 `.delete()` 釋放。
   - `resolveFeatureScope` 與 `executeScopedBoolean`：僅對 `targeted` 實體執行 `fuseShapes` / 逐體 AABB 預檢 `cutShapes`，使 `UnifySameDomain` 絕不波及 `untouched` 實體；維護 1→1、1→N（`${oldKey}#0..N-1` 按質心排序）、N→1 血統演進；`SELECTED_BODIES` 缺失時**必須明確拋錯**（嚴禁靜默回退全域）。
3. **單體無洩漏匯出核心**：實作 `exportSingleSolidSTEP`（`STEPControl_Writer_1` + 唯一定名 MEMFS 路徑）與 `exportSingleSolidSTL`（不依賴 `StlAPI_Writer`，`inParallel = false`，遇 `TopAbs_REVERSED` 必翻轉 `(n1, n2, n3) → (n1, n3, n2)` 輸出 Little-Endian Binary STL）。
4. **DAGEngine 與執行器接線**：`dagFeatureExecutor.ts` 接通 `PAD` / `POCKET` 局部作用域；`DAGEngine.ts` 維護跨輪重建、指紋失效（納入 `scopeMode` / `targetSolidKeys`）與暴露 `getSolidCatalog` / `exportSolidSTEP` / `exportSolidSTL`。

---

## 二、嚴格施工邊界（依 `p0-stage1.md` 第二節）

- **僅允許修改／新增下列 4 個生產檔案＋1 個 OCCT 測試檔**；嚴禁修改 `cad.worker.ts`、`worker-rpc.ts`、`dagFingerprint.ts`、`booleanOps.ts` 或任何 `src/ui/*`、`src/viewport/*` 檔案。
- **零 C++ 盲搜**：依 `GEMINI.md` 鐵律一，嚴禁全域搜尋 `FreeCAD-main/` 或 OCCT 參考目錄。
- **介面與測試細節**：完整 TypeScript 簽章、防呆檢查點與 Q1～Q4 數學考卷骨架請直接依 [p0-stage1.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage1.md) 實作。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/features.ts` | 修改 | 新增 `FeatureScopeMode`、`FeatureScopeConfig`、`SolidCatalogEntry`；混入 `PadFeature` 與 `PocketFeature` |
| `FreeWebCad/src/workers/cad/solidScopeEngine.ts` | 新增 | `SolidIdentityRegistry`、幾何指紋計算、`deepCopySolid`、`resolveFeatureScope`、`executeScopedBoolean`、`registerStandaloneSolids`、`syncRegistryFromCompoundFallback`、`exportSingleSolidSTEP`、`exportSingleSolidSTL` |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | `FeatureExecutionContext` 新增 `bodyId?`、`solidRegistry?`；改寫 `case 'PAD'` 與 `case 'POCKET'` 接入作用域管線 |
| `FreeWebCad/src/workers/cad/DAGEngine.ts` | 修改 | 持有 `solidRegistry`、維護每 Body 血統重建／孤兒清理／指紋失效，暴露 `getSolidCatalog`、`exportSolidSTEP`、`exportSolidSTL` |
| `FreeWebCad/src/workers/__tests__/p0Stage1SolidScope.occt.test.ts` | 新增 | 真實 OCCT WASM 數學考卷（Q1 共面雙實體隔離切/Q2 跨界增料不黏合/Q3 一刀兩斷衍生 `#0/#1` 與 `FAILED` 保護/Q4 單體 STEP/STL 散度定理驗算與 20 次壓測） |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/p0Stage1SolidScope.occt.test.ts`**：Q1～Q4 全數 PASS（且全量 `vitest -c vitest.occt.config.ts --pool=forks --no-file-parallelism` 零回歸）。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：`SolidIdentityRegistry` 覆寫/刪除/清空 100% 呼叫 `.delete()`，無洩漏且無污染 C++ 唯讀參考目錄。
