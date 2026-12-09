# Task 3.47：多截面放樣增料與除料 (`AdditiveLoft` / `SubtractiveLoft`) — 跨截面平滑過渡建模

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.44, Task 3.46 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.47：多截面放樣增料與除料 (`AdditiveLoft` / `SubtractiveLoft`) — 跨截面平滑過渡建模

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：實作多截面放樣增料 (`ADD`) 與多截面放樣切除除料 (`SUBTRACT`) 特徵，對應 FreeCAD `PartDesign::AdditiveLoft` 與 `PartDesign::SubtractiveLoft`，將 2 個以上位於不同空間平面之異形 2D 草圖截面（例如方變圓轉接管、螺旋槳葉片截面、B-Spline 漸變曲面）或頂點 (`DatumPoint` / 草圖單點) 平滑過渡或直紋放樣成 3D 實體或切除腔室。
2. **精準點讀 C++ 參考庫（僅允許開啟下列 2 個檔案，嚴禁全庫搜尋）**：
   - `FreeCAD-main/src/Mod/PartDesign/App/FeatureLoft.h`
   - `FreeCAD-main/src/Mod/PartDesign/App/FeatureLoft.cpp`（重點點讀 `Loft::execute`、`BRepOffsetAPI_ThruSections` 的外環與內孔迴路處理）
3. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 `OCCTScope` RAII 管理）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 4.2–4.5 節與第 5 節記憶體規範）
   - `FreeWebCad/src/types/features.ts` & `FreeWebCad/src/types/occ.ts`
   - `FreeWebCad/src/workers/cad/operations/wireEdgeBuilder.ts` & `wireFaceNesting.ts`
   - `FreeWebCad/src/workers/cad/operations/booleanOps.ts`
   - `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` & `dagFingerprint.ts` & `cad.worker.ts`

---

#### 【核心問題與技術目標】

1. **放樣資料契約與 OpenCASCADE 綁定（`src/types/features.ts` & `src/types/occ.ts`）**：
   - 擴充 `FeatureType`：`... | 'LOFT'`。
   - 新增 `LoftFeature` 介面：
     - `operation`: `'ADD' | 'SUBTRACT'`（增料對應 `AdditiveLoft` / 除料對應 `SubtractiveLoft`）
     - `sections`: `Array<{ refType: 'SKETCH' | 'DATUM_POINT'; refId: string; outerWireIndex?: number }>`（有序截面清單，至少 2 個截面，支援首尾端點 `DATUM_POINT` 收斂成尖錐）
     - `isSolid`: `boolean`（預設 `true` 生成封閉實體）
     - `isRuled`: `boolean`（`false` 為 C2 平滑曲面過渡；`true` 為截面間直線段直紋放樣）
     - `isClosed`: `boolean`（預設 `false`；設為 `true` 時將末截面回連首截面形成閉環環體）
     - `useSmoothing?: boolean`（是否啟用參數化平滑 `SetSmoothing(true)`）
     - `mergeSolids?: boolean`（增料時是否與既有實體聯集，預設 `true`）
   - 在 `src/types/occ.ts` 補齊經實測驗證之 `BRepOffsetAPI_ThruSections` 強型別綁定（構造子為無數字後綴：`new oc.BRepOffsetAPI_ThruSections(isSolid, isRuled, pres3d)`，具備 `Init`, `AddWire`, `AddVertex`, `CheckCompatibility`, `SetSmoothing`, `SetMaxDegree`, `Build`, `IsDone`, `Shape`）。

2. **OCCT WASM 多截面放樣核心（`FreeWebCad/src/workers/cad/operations/makeLoft.ts`）**：
   - **異形截面與內外孔洞同步放樣演算法**：
     - 走訪每個 `section`：
       - 若為 `DATUM_POINT`（或草圖僅含單一 `POINT` 圖元）：僅允許位於首段或末段位置，透過 `BRepBuilderAPI_MakeVertex(gpPnt).Vertex()` 取得 `TopoDS_Vertex` 呼叫 `thruMaker.AddVertex(vertex)`（中間截面必須為封閉線框）。
       - 若為 `SKETCH`：透過 `wireEdgeBuilder` + `wireFaceNesting` 萃取最外層輪廓 `TopoDS_Wire` 以及內部孔洞迴路清單 `holeWires`。
     - **自動扭轉消除與相容性校準**：
       - 建立外環 `thruMaker = scope.track(new oc.BRepOffsetAPI_ThruSections(isSolid, isRuled, 1e-6))`。
       - 若 `useSmoothing` 為真，呼叫 `thruMaker.SetSmoothing(true)`。
       - 依序加入各截面外環 `AddWire` / `AddVertex`。
       - **強制呼叫 `thruMaker.CheckCompatibility(true)`**：自動重排或插入頂點使其與前序截面具備相同拓撲方向與參數起點，防止方形轉圓形截面發生 45°~180° 蝴蝶結自相交扭曲！
     - **空心貫穿變徑放樣（Hole Loops Handling）**：
       - 若全部非頂點截面均具備一致數量之內孔迴路（$K \ge 1$），比照 FreeCAD `FeatureLoft.cpp` 演算法，為第 $k$ 組內孔迴路群額外建構一組內部 `BRepOffsetAPI_ThruSections(true, isRuled, 1e-6)` 生成內芯實體，最後對外實體執行 `cutShapes` 相減；若僅部分截面含孔洞且數量不匹配，則明確拋出可讀中文警告錯誤。
   - **增料/除料融合與工具體快取**：
     - 將放樣成型之工具體透過 `setFeatureTool(loft.id, operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy)` 註冊至 `featureToolRegistry`，再依 `operation` 與 `currentSolid` 執行 `fuseShapes` / `cutShapes`（含 `SimplifyResult` 與 `unifySameDomain`）。
   - **防共面退化檢查**：當兩相鄰截面位於完全重合的共面（法向距離 $< 10^{-4}\text{mm}$ 且無任何偏移）時，前置檢查攔截並提示「相鄰放樣截面不可重疊在同一平面上」。

3. **DAG 執行、預覽與 PropertyManager UI（`LoftPropertyManager.tsx`）**：
   - 更新 `dagFingerprint.ts` 建立 `LOFT` 對所有截面 `SKETCH` / `DATUM_POINT` 的上游依賴，任一草圖平面偏移或草圖尺寸調整皆觸發下游放樣即時重算。
   - 更新 `cad.worker.ts` 新增 `LOFT` 即時黃色半透明預覽網格生成。
   - 於 `CommandManager.tsx` Features 分頁新增 **「放樣填料 (Loft Boss)」** 與 **「放樣除料 (Loft Cut)」** 按鈕。
   - 新建 `FreeWebCad/src/ui/LeftPanel/LoftPropertyManager.tsx`：
     - 提供有序截面清單盒（Profile Sections Order List），支援從列表點選加入草圖或 `DatumPoint`，並提供 **`↑` 上移** / **`↓` 下移** / **`✕` 移除** 按鈕以精確控制放樣連接順序。
     - 提供 **直紋曲面 (`Ruled`)**、**首尾閉環 (`Closed`)**、**平滑過渡 (`Smoothing`)**、**合併結果 (`Merge Result`)** 開關。
     - 於 `FeatureManagerTree.tsx` 消費隱藏所有被放樣引用之草圖，雙擊 `LOFT` 可原地修改截面順序或選項。

4. **真實 OCCT WASM 測試（`makeLoft.occt.test.ts`）**：
   - 測試 1：**方轉圓變徑管實心放樣**（截面 1 為 $Z=0$ 的 $40\times 40$ 矩形，截面 2 為 $Z=30$ 的 $R=10$ 圓形）：驗證生成合法單體 Solid (`IsNull() === false`)、底面積 $= 1600$、頂面積 $\approx \pi \cdot 10^2 = 314.16$ 且體積落於理論截錐/過渡範圍內。
   - 測試 2：**帶內孔方管轉圓管中空放樣**：驗證內孔貫通、體積精確扣減內部芯體體積。
   - 測試 3：**直紋面 (`isRuled: true`) vs 平滑 B-Spline 過渡 3 截面放樣**：驗證頂點/B-Spline 截面與 `DatumPoint` 尖錐放樣正常收斂。
   - 測試 4：`SubtractiveLoft` 在長方體內切除梯形變圓形錐孔，以及 `OCCTScope` 200 次迴圈零記憶體洩漏驗證。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 LOFT 與 LoftFeature 型別契約
│   └── occ.ts                                              # [EDIT] 補齊 BRepOffsetAPI_ThruSections 與 MakeVertex 強型別
├── workers/
│   ├── cad/
│   │   ├── operations/
│   │   │   └── makeLoft.ts                                 # [NEW] 多截面平滑/直紋/帶孔與頂點收斂放樣運算核心
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 新增 LOFT 特徵執行調度與工具體快取
│   │   ├── dagFingerprint.ts                               # [EDIT] 新增 LOFT 依賴圖與指紋計算
│   │   └── cad.worker.ts                                   # [EDIT] 新增 LOFT 特徵即時預覽
│   └── __tests__/
│       └── makeLoft.occt.test.ts                           # [NEW] 方變圓/帶孔變徑管/直紋/除料放樣真實 OCCT WASM 測試
└── ui/
    ├── CommandManager/CommandManager.tsx                   # [EDIT] 新增「放樣填料」與「放樣除料」工具按鈕
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 LOFT -> LoftPropertyManager
        └── LoftPropertyManager.tsx                         # [NEW] 截面排序與放樣選項專屬屬性面板
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過。
- [ ] `npm run test:occt` 通過（含 `makeLoft.occt.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
