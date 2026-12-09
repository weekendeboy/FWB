# Task 3.43：3D 陣列/鏡射合併結果同域面統一 (`UnifySameDomain`) 與 2D 圓錐曲線/B-Spline 選取及互動全鏈路修復

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.42 (Gate 3.F) | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.43：3D 陣列/鏡射合併結果同域面統一 (`UnifySameDomain`) 與 2D 圓錐曲線/B-Spline 選取及互動全鏈路修復

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：修復實測兩大問題及其「舉一反三」全庫連帶缺陷（涵蓋 3D 陣列/鏡射/拉伸布林合併與基準面解析、以及 2D 圓錐曲線與 B-Spline 選取、拖曳、框選、修改工具、智慧尺寸與屬性面板）。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁對 `FreeCAD-main/` 或 `refs/` 目錄執行任何搜尋或開啟任何 `.h`/`.cpp` 檔案**。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCTScope 零洩漏與自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - 3D 相關模組：
     - `FreeWebCad/src/workers/cad/operations/booleanOps.ts`
     - `FreeWebCad/src/workers/cad/operations/makeTransform.ts`
     - `FreeWebCad/src/workers/cad/DAGEngine.ts`
     - `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts`
     - `FreeWebCad/src/workers/cad/dagReferenceResolver.ts`
     - `FreeWebCad/src/workers/cad/cad.worker.ts`
     - `FreeWebCad/src/ui/LeftPanel/Pattern3DPropertyManager.tsx`
     - `FreeWebCad/src/ui/LeftPanel/pattern3d/PatternScopeSection.tsx`
     - `FreeWebCad/src/viewport/CADViewport.tsx`
   - 2D 相關模組：
     - `FreeWebCad/src/utils/sketchGeometry.ts`
     - `FreeWebCad/src/viewport/interaction/hitTest.ts`
     - `FreeWebCad/src/viewport/interaction/snapInference.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchSelectHandler.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchPointerMoveHover.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchBoxSelection.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchModifyToolsHandler.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/sketchDrawCurveTools.ts`
     - `FreeWebCad/src/viewport/sketchOverlay/useSketchOverlayInteraction.ts`
     - `FreeWebCad/src/viewport/dimension/dimensionHitTest.ts`
     - `FreeWebCad/src/viewport/dimension/dimensionPlacementHandlers.ts`
     - `FreeWebCad/src/store/slices/sketchStoreHelpers.ts`
     - `FreeWebCad/src/workers/sketch/dragHandler.ts`
     - `FreeWebCad/src/ui/LeftPanel/LeftDockPanel.tsx`
     - `FreeWebCad/src/ui/LeftPanel/EllipsePropertyPanel.tsx`
     - `FreeWebCad/src/ui/LeftPanel/sketchRelations/RelationDefinitions.tsx`

---

#### 【實測問題根因總覽與「舉一反三」全庫缺陷清冊 (Defect Register)】

##### A. 實測問題 1 及其舉一反三缺陷（3D 線性陣列、環狀陣列、鏡射與基準面重算）

- **`[3D-BUG-01]`（主因）布林聯集/差集缺少同域面與內部接縫消除 (`booleanOps.ts`, `makeTransform.ts`)**
  - **現象**：線性陣列、環狀陣列或鏡射勾選「合併結果 (`mergeSolids: true`)」後，兩個相鄰或共面接觸的幾何在 3D 視埠上依然中間隔著一圈黑線、共面被切成兩塊，看起來與點選效果皆像「分開的沒有合併」。
  - **根因**：`booleanOps.ts`（`L18–L62`）直接回傳 `BRepAlgoAPI_Fuse_3` / `BRepAlgoAPI_Cut_3` 的 `Shape()`，未呼叫 `SimplifyResult` 或 `ShapeUpgrade_UnifySameDomain_2`。實測 `public/occ/opencascade.wasm`：兩緊鄰 10mm 方塊鏡射經原始 `BRepAlgoAPI_Fuse_3` 輸出 `{ faces: 10, edges: 40, solids: 1 }`（保留 4 個共面分割與 4 條接縫邊）；呼叫 `SimplifyResult(true, true, 1e-4)` 與 `ShapeUpgrade_UnifySameDomain_2(shape, true, true, false)` 後收斂為乾淨單體 `{ faces: 6, edges: 24, solids: 1 }`。
  - **舉一反三**：`PAD` / `REVOLVE`（`dagFeatureExecutor.ts` `L287, L410`）與 `POCKET`（`L353`）共面熔接時亦會殘留相同分割接縫。

- **`[3D-BUG-02]` 特徵模式 (`scopeMode === 'FEATURES'`) 共面零穿透與順序布林融合效能/合併不完全 (`makeTransform.ts`)**
  - **根因**：在 `makeTransform.ts` (`L234–L240`) 中，`applyPatternTransforms` 對每個 `instShapes[idx]` 在迴圈內逐次執行 `fuseShapes` 且未於融合後執行 `unifySameDomain`，也未處理「原本多本體 `TopoDS_Compound` 在後續勾選 `mergeSolids: true` 時應優先與各子 Solid 嚐試布林聯集並統一簡化」；而旋轉與鏡射工具體在零穿透共面接觸時若未執行 `SimplifyResult` 與法向檢查，極易保留冗餘縫線或分離殼層。

- **`[3D-BUG-03]`（舉一反三）`MIRRORED` 基準面解析失敗與 `DAGEngine` 基準面快取法向歸零 Bug (`DAGEngine.ts`, `dagFeatureExecutor.ts`, `cad.worker.ts`, `dagReferenceResolver.ts`)**
  - **根因 1**：`DAGEngine.ts` (`L251`) 建立 `evaluatedDatumPlanes = new Map()` 後**未預先注入預設三基準面**（`'plane-front'`, `'plane-top'`, `'plane-right'`）。當 `MIRRORED` 選用 `'plane-front'` 或 `'plane-top'` 時，`dagFeatureExecutor.ts` (`L718–L729`) 查找兩張 Map 皆失敗，靜默退回預設值 `normal = { x: 1, y: 0, z: 0 }`（變成對 `plane-right` 鏡射！），造成「預覽對、按下打勾卻往完全不同軸向鏡射」。
  - **根因 2**：`dagFeatureExecutor.ts` (`L735–L741`) 與 `cad.worker.ts` (`L617–L623`) 對 `TopoSubShapeRef` 鏡射面呼叫 `resolveSubShapeRef` 後**丟棄了回傳的匹配索引**，仍將未更新的 `mf.mirrorPlaneRef.localIndex` 傳給 `extractPlaneFromSolidFace`；同理 `dagReferenceResolver.ts` (`L191–L225`) 的 `CIRCULAR_PATTERN` `axisSubShapeRef` 也未經 TNP 解析且不支援 `GeomAbs_Cone` 圓錐面旋轉軸心。
  - **根因 3**：`DAGEngine.ts` (`L305–L314`) 在 `DATUM_PLANE` 命中快取 (`isCached === true`) 時，強制寫死 `normal: { x: 0, y: 0, z: 1 }, xDir: { x: 1, y: 0, z: 0 }, yDir: { x: 0, y: 1, z: 0 }`，覆寫掉自訂角度/基準面原本的四元數方向！

- **`[3D-BUG-04]`（舉一反三）`Pattern3DPropertyManager.tsx` 預選取格式不匹配、雙重重算與預覽遮擋 (`Pattern3DPropertyManager.tsx`, `useMeshSync.ts`)**
  - **根因 1**：3D 視埠點選面時 `selectedIds` 存入 `"pad-1:Face:2"`，`Pattern3DPropertyManager.tsx` (`L130–L137`) 直接用 `f.id === id` 比對導致無法預選特徵；且點選 3D 基準面時 `CADViewport.tsx` (`L411–L416`) 清空 `selectedSubShapes` 但未自動帶入 `MirrorPatternSection` / `DatumPlanePropertyManager`。
  - **根因 2**：`Pattern3DPropertyManager.tsx` (`L483–L487`) 呼叫 `addFeature(feature)`（內部已非同步觸發 `recomputeDocument()`）後又立即 `await recomputeDocument()`，引發重複重算；編輯模式 (`L454`) 僅更新無 await。同時預覽顯示期間原不透明實體仍與黃色半透明預覽重疊，舊接縫邊穿透預覽網格干擾判斷。

##### B. 實測問題 2 及其舉一反三缺陷（2D 草圖圓錐曲線與 B-Spline 點選與全鏈路互動）

- **`[2D-BUG-01]`（主因）雙份 `hitTestSketchEntityScreen` 且舊版遺漏圓錐曲線與 B-Spline (`utils/sketchGeometry.ts` vs `viewport/interaction/hitTest.ts`)**
  - **根因**：`utils/sketchGeometry.ts` (`L431–L512`) 僅實作 `POINT`、`LINE`、`CIRCLE`、`ARC`、`SLOT`，對 `ELLIPSE`、`ARC_OF_ELLIPSE`、`PARABOLA`、`ARC_OF_PARABOLA`、`HYPERBOLA`、`ARC_OF_HYPERBOLA`、`BSPLINE` 一律在 `L511` 回傳 `false`。儘管 `viewport/interaction/hitTest.ts` (`L532–L653`) 已補上採樣命中邏輯，但 `sketchSelectHandler.ts` (`L16`)、`sketchPointerMoveHover.ts` (`L19`)、`sketchModifyToolsHandler.ts` (`L17`)、`dimensionHitTest.ts` (`L17`) **全部從 `utils/sketchGeometry` 引入殘缺版本**，導致畫完 B-Spline、橢圓、拋物線後完全無法點擊選中！

- **`[2D-BUG-02]`（舉一反三）控制點/特徵點拾取、Hover 游標與雙點完成互動缺失 (`sketchSelectHandler.ts`, `sketchPointerMoveHover.ts`, `dragHandler.ts`, `useSketchOverlayInteraction.ts`)**
  - **根因**：
    - `sketchSelectHandler.ts` (`L102–L160`) 漏掉 `ELLIPSE`（中心/長短軸頂點/焦點）、`ARC_OF_ELLIPSE`（起終點/中心）、`PARABOLA`/`ARC_OF_PARABOLA`（起終點/頂點/焦點）、`HYPERBOLA` 與 `BSPLINE`（控制點 `poles[i]`）之握把拾取。
    - `sketchPointerMoveHover.ts` `isPointOverDraggable` (`L25–L97`) 僅支援 `POINT`、`LINE`、`CIRCLE`、`ARC`，移至橢圓/拋物線/B-Spline/槽口時游標不會提示可抓取。
    - `dragHandler.ts` (`L314–L440`) 缺少 `ARC_OF_ELLIPSE` 整體/中心拖曳與 `PARABOLA` / `ARC_OF_PARABOLA` / `HYPERBOLA` 拖曳分支；`useSketchOverlayInteraction.ts` (`L607–L616`) 雙擊結束 `BSPLINE` 前兩個 `pointerdown` 可能產生重複控制點。

- **`[2D-BUG-03]`（舉一反三）藍綠框選 (`sketchBoxSelection.ts`) 無法框選任何圓錐曲線與 B-Spline**
  - **根因**：`sketchBoxSelection.ts` (`isEntityInBox`, `L71–L201`) 於 `L200` 對 `ELLIPSE`、`ARC_OF_ELLIPSE`、`PARABOLA`、`ARC_OF_PARABOLA`、`HYPERBOLA`、`ARC_OF_HYPERBOLA`、`BSPLINE` 直接 `return false`。

- **`[2D-BUG-04]`（舉一反三）修改工具 `SPLIT` / `OFFSET` / `EXTEND` 阻擋圓錐曲線與 B-Spline (`sketchModifyToolsHandler.ts`)**
  - **根因**：`EXTEND` (`L375`)、`SPLIT` (`L427`) 寫死白名單 `LINE | ARC | CIRCLE | SLOT`（即使底層 `splitAtPoint.ts` 已支援分割圓錐與 B-Spline）；`OFFSET` (`L465–L515`) 手寫計算僅涵蓋 `LINE | CIRCLE | ARC | SLOT`，無法點選 `ELLIPSE`、`ARC_OF_ELLIPSE`、`PARABOLA`、`BSPLINE` 進行等距偏移。

- **`[2D-BUG-05]`（舉一反三）智慧尺寸標註、Store 目標點與複合鎖點缺口 (`dimensionHitTest.ts`, `sketchStoreHelpers.ts`, `sketchGeometry.ts`, `snapInference.ts`)**
  - **根因**：
    - `dimensionHitTest.ts` (`L73–L135`) 端點搜尋略過圓錐/B-Spline 特徵點且呼叫舊版命中函式；`sketchStoreHelpers.ts` `getTargetPoint2D` (`L74–L96`) 對圓錐與 B-Spline 一律回傳 `null`；`dimensionPlacementHandlers.ts` 缺少對拋物線焦距、橢圓長短半徑與 B-Spline 端點間距之直覺標註。
    - `sketchGeometry.ts` `intersectRayWithEntity` (`L303–L404`) 未支援與圓錐/B-Spline 雙重水平/垂直交點鎖點；`snapInference.ts` (`L454–L459`) `FOCUS` 鎖點遺漏 `targetSubIndex: 5`，導致吸附焦點後寫入錯誤的 `subIndex: 0`。

- **`[2D-BUG-06]`（舉一反三）屬性面板對 `ARC_OF_PARABOLA` 反灰且繪製完成未補自動鎖點約束 (`LeftDockPanel.tsx`, `EllipsePropertyPanel.tsx`, `sketchDrawCurveTools.ts`, `RelationDefinitions.tsx`)**
  - **根因**：`ParabolaTool` 產生 `'ARC_OF_PARABOLA'`，但 `LeftDockPanel.tsx` (`L141`) 只比對 `'PARABOLA'`、`EllipsePropertyPanel.tsx` (`L53`) 只比對 `'ELLIPSE' | 'ARC_OF_ELLIPSE'`，造成點選拋物線時屬性面板輸入框全部 `disabled`！`sketchDrawCurveTools.ts` (`L87–L154`) 建立四種進階曲線時未寫入首點/中心鎖點約束；`RelationDefinitions.tsx` 未開放圓錐曲線與 B-Spline 套用相切/同心/固定與特徵點標籤顯示。

---

#### 【詳細技術與修復規格】

1. **OCCT WASM 同域面統一與布林清理 (`booleanOps.ts` & `makeTransform.ts`)**：
   - 在 `booleanOps.ts` 新增並導出 `unifySameDomain(oc, shape, scope, unifyEdges = true, unifyFaces = true, concatBSplines = false): TopoDS_Shape`：
     - **嚴禁呼叫 `SetFuzzyValue`**（經 WASM 二進位實測，本 build 無此綁定會拋 TypeError）。
     - 在 `fuseShapes`、`cutShapes`、`commonShapes` 成功執行 `Build()` 後，檢查並呼叫 `mkOp.SimplifyResult(true, true, 1e-4)`（本 WASM build 已驗證可移除共面 splitter 邊並合併共面）；若共面仍可進一步合併，於 `makeTransform.ts` 對 `mergeSolids !== false` 之融合結果呼叫 `unifySameDomain(oc, accShape, scope, true, true, false)`：
       ```ts
       const unifier = scope.track(
         new oc.ShapeUpgrade_UnifySameDomain_2(shape, unifyEdges, unifyFaces, concatBSplines)
       );
       unifier.SetLinearTolerance(1e-4);
       unifier.SetAngularTolerance(1e-4);
       unifier.Build();
       return unifier.Shape();
       ```
   - 更新 `makeTransform.ts`：當 `mergeSolids !== false` 且實例與基底實體存在接觸/重疊時，融合後必須透過 `unifySameDomain` 消除所有內部接縫邊與分割共面，同時保持單元實體 (`TopAbs_SOLID === 1`) 與清潔幾何拓撲；若某組裝變換實例彼此不重疊（真正分離於空間），保持多實體不失敗，但不得因假性邊界切割而失敗。

2. **DAG 基準面初始化、快取法向修復與 TNP 鏡射/軸線解析 (`DAGEngine.ts`, `dagFeatureExecutor.ts`, `dagReferenceResolver.ts`, `cad.worker.ts`)**：
   - `DAGEngine.ts`：於每個 Body 執行迴圈開頭，從 `getDefaultDatumPlanes()` 將 `'plane-front'`、`'plane-top'`、`'plane-right'` 預先注入 `evaluatedDatumPlanes`；`DATUM_PLANE` 命中快取時，根據 `dp.placement`（含旋轉四元數轉換出 `normal`, `xDir`, `yDir`）重建正確的 `SketchPlaneDefinition`，嚴禁寫死 `(0, 0, 1)`。
   - `dagFeatureExecutor.ts`（`L730–L746`）與 `cad.worker.ts`（`L612–L628`）：使用 `findMatchingSubShape` 或 `resolveSubShapeRef` 解析到的**實際 `resolvedIndex`**（並回傳 `repairedFeature`），再傳入 `extractPlaneFromSolidFace` 提取鏡射面。
   - `dagReferenceResolver.ts`：為 `extractPlaneFromSolidFace`、`extractEdgeAxisFromSolid` 與 `extractAxisFromSubShapeRef` 支援傳入完整 `TopoSubShapeRef` 時先經過 `findMatchingSubShape` 校準索引，並新增 `GeomAbs_Cone` 圓錐面軸線萃取。

3. **3D UI 預選取與預覽改善 (`Pattern3DPropertyManager.tsx`, `CADViewport.tsx`, `useMeshSync.ts`)**：
   - 在 `Pattern3DPropertyManager.tsx` 初始化 `selectedSourceFeatureIds` 時，同時識別 `"pad-1"` 與 `"pad-1:Face:2"` / `"pad-1:Edge:0"` 提取基礎 `featureId`；當在鏡射或特徵預覽模式下且 `activePreview` 有值時，將原實體群組適度半透明化或暫避重疊邊線干擾，消除預覽錯覺；清理雙重 `recomputeDocument()` 調用。

4. **2D 圓錐曲線與 B-Spline 單一權威命中測試 (`utils/sketchGeometry.ts`, `viewport/interaction/hitTest.ts`)**：
   - 移除 `utils/sketchGeometry.ts` 內重複且不完整的 `hitTestSketchEntityScreen` 實作（保留 `HitTestScreenOptions` 型別向後相容），將 `viewport/interaction/hitTest.ts` 統一支援所有 12 種 `SketchEntityType`（並補齊 `SLOT`、`HYPERBOLA`、`ARC_OF_HYPERBOLA` 採樣）的 `hitTestSketchEntityScreen` 作為全庫唯一實作（於 `sketchGeometry.ts` 可作為 adapter re-export 或統一直接從 `viewport/interaction/hitTest.ts` 匯入）。
   - 嚴格支援 `ELLIPSE`、`ARC_OF_ELLIPSE`、`PARABOLA`、`ARC_OF_PARABOLA`、`HYPERBOLA`、`ARC_OF_HYPERBOLA`、`BSPLINE`（包含建構線模式）。

5. **控制點拾取、拖曳、Hover、框選、修改工具、智慧尺寸與屬性面板補齊**：
   - **`sketchSelectHandler.ts` & `sketchPointerMoveHover.ts`**：支援選取與懸停識別 `ELLIPSE`（中心 `2`、長軸頂點 `0, 1`、焦點 `5`、短軸握把 `3, 4`）、`ARC_OF_ELLIPSE`（起點 `0`、終點 `1`、中心 `2`）、`PARABOLA` / `ARC_OF_PARABOLA`（起點 `0`、終點 `1`、頂點 `2`、焦點 `5`）、`BSPLINE`（各控制點 `poles[i]` ➔ `subIndex: i`）。
   - **`dragHandler.ts` & `useSketchOverlayInteraction.ts`**：補齊 `ARC_OF_ELLIPSE` 整體平移及 `PARABOLA` / `ARC_OF_PARABOLA` 頂點/焦點/端點動態拖曳；`BSPLINE` 雙擊完成時對距離過近（`< 1e-3`）的雙擊末尾重複控制點進行去重清理。
   - **`sketchBoxSelection.ts`**：於 `isEntityInBox` 為 `ELLIPSE`、`ARC_OF_ELLIPSE`、`PARABOLA`、`ARC_OF_PARABOLA`、`HYPERBOLA`、`ARC_OF_HYPERBOLA`、`BSPLINE` 實作基於曲線離散採樣點之藍框（全部落入）與綠框（任一點落入或採樣線段相交）判定。
   - **`sketchModifyToolsHandler.ts`**：移除 `EXTEND`、`SPLIT`、`OFFSET` 的舊圖元類型白名單限制，統一調用全域 `hitTestSketchEntityScreen` 並開放 `ELLIPSE`、`ARC_OF_ELLIPSE`、`PARABOLA`、`ARC_OF_PARABOLA`、`BSPLINE` 參與修剪/延伸/分割/等距選取。
   - **`dimensionHitTest.ts`、`sketchStoreHelpers.ts`、`dimensionPlacementHandlers.ts`、`snapInference.ts`**：統一 `getTargetPoint2D` 支援所有圓錐曲線關鍵點（`subIndex` 與 `gcsWrapper.ts` 100% 對齊）與 B-Spline 控制點；修正 `snapInference.ts` `FOCUS` 鎖點帶出 `targetSubIndex: 5`；擴充 `intersectRayWithEntity` 折線段採樣求交支援 `ELLIPSE`/`ARC_OF_ELLIPSE`/`PARABOLA`/`ARC_OF_PARABOLA`/`BSPLINE`。
   - **`LeftDockPanel.tsx`、`EllipsePropertyPanel.tsx`、`sketchDrawCurveTools.ts`、`RelationDefinitions.tsx`**：讓 `LeftDockPanel.tsx` 與 `EllipsePropertyPanel.tsx` 正確支援 `'PARABOLA'` 與 `'ARC_OF_PARABOLA'`（顯示與雙向編輯頂點 X/Y、焦距 `focalLength`、旋轉角與起始/終止參數範圍）；在 `sketchDrawCurveTools.ts` 建立曲線時寫入鎖點自動約束；更新 `RelationDefinitions.tsx` 標籤與適用性。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── utils/
│   └── sketchGeometry.ts                                   # [EDIT] 消除殘缺 hitTest 重複實作，擴充 intersectRayWithEntity 支援圓錐與 B-Spline
├── store/slices/
│   └── sketchStoreHelpers.ts                               # [EDIT] getTargetPoint2D 補齊圓錐曲線關鍵點與 B-Spline 控制點解析
├── workers/
│   ├── cad/
│   │   ├── DAGEngine.ts                                    # [EDIT] 預先注入預設三基準面，修復 DATUM_PLANE 快取法向還原
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 修復 MIRRORED TNP 解析索引回寫與 PAD/REVOLVE 簡化融合
│   │   ├── dagReferenceResolver.ts                         # [EDIT] 補齊 SubShapeRef TNP 解析與 GeomAbs_Cone 軸心萃取
│   │   ├── cad.worker.ts                                   # [EDIT] 同步修復預覽時鏡射面 TNP 解析
│   │   └── operations/
│   │       ├── booleanOps.ts                               # [EDIT] 整合 SimplifyResult 與新增 unifySameDomain (ShapeUpgrade_UnifySameDomain_2)
│   │       └── makeTransform.ts                            # [EDIT] mergeSolids: true 融合後執行同域面與接縫邊消除
│   ├── sketch/
│   │   └── dragHandler.ts                                  # [EDIT] 補齊 ARC_OF_ELLIPSE / PARABOLA / ARC_OF_PARABOLA / HYPERBOLA 拖曳支援
│   └── __tests__/
│       └── patternMirrorUnifyRemediation.occt.test.ts      # [NEW] 陣列/鏡射 UnifySameDomain 消除接縫與 Plane-Front/Top 鏡射真實 OCCT 測試
├── viewport/
│   ├── interaction/
│   │   ├── hitTest.ts                                      # [EDIT] 作為全庫唯一 hitTestSketchEntityScreen，補齊 SLOT 與雙曲線採樣
│   │   └── snapInference.ts                                # [EDIT] 修正 FOCUS 鎖點 targetSubIndex: 5 並強化圓錐曲線吸附
│   ├── sketchOverlay/
│   │   ├── sketchSelectHandler.ts                          # [EDIT] 改用完整 hitTest 並補齊圓錐曲線/B-Spline 控制握把選取
│   │   ├── sketchPointerMoveHover.ts                       # [EDIT] isPointOverDraggable 支援圓錐曲線、B-Spline 與 SLOT
│   │   ├── sketchBoxSelection.ts                           # [EDIT] isEntityInBox 支援圓錐曲線與 B-Spline 藍綠框選
│   │   ├── sketchModifyToolsHandler.ts                     # [EDIT] SPLIT / OFFSET / EXTEND 開放選取圓錐曲線與 B-Spline
│   │   ├── sketchDrawCurveTools.ts                         # [EDIT] 建立圓錐曲線與 B-Spline 時補寫鎖點自動約束
│   │   └── useSketchOverlayInteraction.ts                  # [EDIT] BSPLINE 雙擊結束過濾末尾重複控制點
│   ├── dimension/
│   │   ├── dimensionHitTest.ts                             # [EDIT] 支援圓錐/B-Spline 關鍵點與曲線本體尺寸拾取
│   │   └── dimensionPlacementHandlers.ts                   # [EDIT] 補齊拋物線焦距、橢圓半軸與 B-Spline 端點尺寸標註
│   ├── hooks/
│   │   └── useMeshSync.ts                                  # [EDIT] 陣列/鏡射預覽期間避開原不透明實體 edge 穿透誤導
│   └── __tests__/
│       └── conicsBSplineSelectionAndModify.test.ts         # [NEW] B-Spline/橢圓/拋物線點擊/框選/控制點/Split/Offset/SmartDim 單元回歸測試
└── ui/LeftPanel/
    ├── Pattern3DPropertyManager.tsx                        # [EDIT] 支援子圖元預選萃取基礎 featureId 與修正雙重重算
    ├── LeftDockPanel.tsx                                   # [EDIT] 納入 ARC_OF_PARABOLA 面板路由
    ├── EllipsePropertyPanel.tsx                            # [EDIT] 支援 PARABOLA / ARC_OF_PARABOLA 幾何參數檢視與雙向編輯
    └── sketchRelations/RelationDefinitions.tsx             # [EDIT] 擴充圓錐/B-Spline 約束標籤與相切/同心/固定適用性
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `conicsBSplineSelectionAndModify.test.ts`）。
- [ ] `npm run test:occt` 真實 OCCT WASM 整合測試通過（驗證相鄰方塊陣列與鏡射合併後 `faces === 6, edges === 24, solids === 1`、`plane-front`/`plane-top` 鏡射位置精準，以及 `OCCTScope` 500 次迴圈零記憶體洩漏）。
- [ ] `npm run build` 正式打包零錯誤。
```
