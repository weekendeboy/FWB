# Task 3.74: 拓撲子圖元索引 $O(N)$ 雙軌加速、同步驟索引重用與 `SetToFillHistory(false)` 記憶體瘦身（階段三 P1）

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.73（布林防共面與倒角強化）
**執行模型建議**：`Argon`（涉及 `tesselate.ts` 雜湊桶裝演算法、WASM `TopExp.MapShapes` / `HashCode` 探測與 `booleanOps.ts` 歷史開關控制）

---

## 一、背景與目標（對應計畫書階段三 P1）

目前 [tesselate.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/tesselate.ts)（`L33–L93`）的 `buildSubShapeIndex` 在收集 `FACE`、`EDGE`、`VERTEX` 時，每走訪一個子圖元都對已收集陣列執行 `faces.some(f => f.IsSame(cur))` 線性掃描，時間複雜度為 $O(N^2)$。對於超過 `1,000` 條邊線的複雜工業模型（如多字元文字浮雕、多孔陣列或外部匯入 STEP 裝配件），光是建立索引與細分就會產生明顯的 JS↔WASM 跨界呼叫瓶頸。此外，單一特徵解析多個子圖元時常重複呼叫 `buildSubShapeIndex`，且即時預覽與非歷史追蹤布林運算仍預設填充 OCCT 內部歷史映射表，徒增 WASM 線性記憶體開銷。

本任務依計畫書**決策 C**與**階段三驗收基準**達成三大優化：
1. **`buildSubShapeIndex` 由 $O(N^2)$ 降至 $O(N)$（100% 保留既有 0-based 編號順序）**。
2. **同一步驟／單特徵週期重用 `SubShapeIndex`**，避免對同一實體重複進行全拓撲掃描。
3. **預覽與非歷史追蹤路徑主動呼叫 `SetToFillHistory(false)`**，消除無謂歷史記憶體配置。

---

## 二、具體技術規格

### 1. `buildSubShapeIndex` 雙軌加速（決策 C — 嚴格維持 0-based 順序契約）
在 [tesselate.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/tesselate.ts) 升級 `buildSubShapeIndex(oc, shape, scope)`：
- **路徑 1（優先探測原生 Map，並確認順序契約）**：
  - 探測當前 WASM 實例是否匯出可用且無例外之 `TopExp.MapShapes_*` 與 `TopTools_IndexedMapOfShape`。若原生 Map 可用 **且** 其產生之 `FACE` / `EDGE` / `VERTEX` 索引順序與既定 `TopExp_Explorer_2` 首次出現順序完全一致，方可使用；否則或為確保 100% 相容既有 TNP `localIndex` 與 `faceIdMap`/`edgeIdMap` 契約，採路徑 2。
- **路徑 2（`HashCode` 雜湊分桶 + 單桶 `IsSame`，保證 100% 一致順序）**：
  - 維持原本 `TopExp_Explorer_2` 走訪順序，改以 `Map<number, TopoDS_Shape[]>` 建立雜湊桶（Bucket）：
    - 對每個走訪到的 `cur`，呼叫 `cur.HashCode(1 << 30)`（或 `HashCode_1` 等實際綁定簽章，若不可用則平滑退回單純幾何/指標判定）取得 32-bit 雜湊碼 `h`。
    - 僅檢查 `buckets.get(h)` 桶內的少數候選形體是否滿足 `item.IsSame(cur)`；若無碰撞，將 `cur` 推入 `resultList` 與對應桶中（並對重複出現的暫存 `cur` 即時追蹤/釋放或交由 `scope` 管理，避免冗餘 `cur` 滯留）。
  - 複雜度從 $O(N^2)$ 降為均攤 $O(N)$，且產出的 `faces` / `edges` / `vertices` 陣列順序與原有實作 **100% 位元級一致**。

### 2. 同步驟／單特徵週期 `SubShapeIndex` 快取重用
- 盤點單次操作內對同一未變更 `TopoDS_Shape` 重複呼叫 `buildSubShapeIndex` 的熱路徑（包含但不限於 [TNPEngine.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/TNPEngine.ts) 多邊/多面批次解析、[dagReferenceResolver.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/dagReferenceResolver.ts)、[makeFilletChamfer.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts) 切線擴展與索引反查、[makeDraft.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeDraft.ts)、[makeThickSolid.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeThickSolid.ts)）：
  - 在 `tesselate.ts` 或 `TNPEngine.ts` 提供可傳入已建置 `subIndex?: SubShapeIndex` 的選擇性參數（或以 `WeakMap<object, SubShapeIndex>` 綁定在當前 `OCCTScope` 生命週期內，於 `scope.dispose()` 時自動清除引用），讓同一特徵解析 `N` 個邊／面時僅掃描一次拓撲，而非掃描 `N + 1` 次。
  - **生命週期鐵律**：快取之 `SubShapeIndex` 生命週期嚴格受限於當次 `OCCTScope`，絕不可跨特徵重算或跨 `scope.dispose()` 保留已刪除之 C++ 包裝物件。

### 3. `SetToFillHistory(false)` 預覽與非追蹤路徑記憶體瘦身
- 在 [booleanOps.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/booleanOps.ts) 的 `fuseShapes`、`cutShapes`、`commonShapes` 及 `runSingleBooleanOp` 支援 `fillHistory?: boolean` 選項（及在 [cad.worker.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/cad.worker.ts) `generateFeaturePreview` 執行上下文或透過旗標傳遞）：
  - 當處於即時預覽（`generateFeaturePreview`）或明確標記不需追蹤演變歷史之內部輔助布林運算（如內部輔助切刀或碎片比對）時，於 `mkOp.Build()` 前主動呼叫 `mkOp.SetToFillHistory?.(false)`（亦同步檢查 `BRepPrimAPI_MakePrism` / `BRepFilletAPI_MakeFillet` 等預覽路徑若無歷史需求時關閉歷史填充或確保最小暫存開銷）。
  - 需為 Task 3.75 保留選項介面：正式 `DAGEngine` 重算路徑預設可切換 `fillHistory = true` 以供階段四擷取 `Modified` / `Generated` / `IsDeleted` 演變對照，預覽路徑則全程強制 `fillHistory = false`。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :--- | :--- |
| `FreeWebCad/src/types/occ.ts` | 修改 | 確認/補齊 `TopoDS_Shape.HashCode`（含可能之多載）、`TopExp.MapShapes`、`SetToFillHistory` 嚴格型別 |
| `FreeWebCad/src/workers/cad/operations/tesselate.ts` | 修改 | 實作 `buildSubShapeIndex` `HashCode` 分桶（及原生 Map 探測）$O(N)$ 去重，支援 `OCCTScope` 綁定同週期重用 |
| `FreeWebCad/src/workers/cad/TNPEngine.ts` | 修改 | `resolveSubShapeRef` / `findMatchingSubShape` 支援重用同一 `shape + scope` 之 `SubShapeIndex`，消除批次查詢 $N$ 次重複掃描 |
| `FreeWebCad/src/workers/cad/operations/booleanOps.ts` | 修改 | 支援 `fillHistory` 參數並在 `false` 時呼叫 `SetToFillHistory(false)` |
| `FreeWebCad/src/workers/cad/cad.worker.ts` | 修改 | `generateFeaturePreview` 預覽路徑明確停用布林歷史填充 |
| `FreeWebCad/src/workers/__tests__/subShapeIndex.occt.test.ts` | 修改 | 補齊大型模型（`> 1,000` 邊線）`buildSubShapeIndex` 與舊版順序 100% 一致性及耗時基準測試 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`tsc --noEmit`**：零型別錯誤。
2. **`vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`vitest -c vitest.occt.config.ts --pool=forks --no-file-parallelism`**：
   - `subShapeIndex.occt.test.ts` 通過：驗證 `> 1,000` 邊模型（例如多列打孔矩陣／複合齒輪草圖伸長）之 `faces`/`edges`/`vertices` 0-based 編號與原本 `IsSame` 線性版 100% 一致，且索引建構耗時相較基準顯著下降（實測記錄於任務輸出）。
   - `SetToFillHistory(false)` 預覽路徑幾何輸出與既有完全一致。
4. **`npm run test:occt:stress`**：既有 30,000 次 `leak.tesselate.occt.stress.test.ts` 維持 `HEAPU8.byteLength` 零增長。
5. **`vite build`**：正式打包零錯誤，零 C++ 目錄污染。
