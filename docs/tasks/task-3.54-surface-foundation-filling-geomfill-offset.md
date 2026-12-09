# Task 3.54：曲面建模基礎架構、邊界填充曲面（Filling）、網格曲面（GeomFill）與偏移曲面（Offset Surface）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.50 (Gate 3.G), Task 3.51 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.54：曲面建模基礎架構、邊界填充曲面（Filling）、網格曲面（GeomFill）與偏移曲面（Offset Surface）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：正式補齊對照表第 20 項長期標註為 `N/A` 的 **`Surface/` 自由曲面建模模組**基礎架構與四大建立工具：**邊界約束填充曲面 (`SURFACE_FILL` / OCCT `BRepOffsetAPI_MakeFilling`)**、**Coons／網格邊界曲面 (`SURFACE_GEOMFILL` / OCCT `GeomFill_BSplineCurves`)**、**偏移／複製曲面 (`SURFACE_OFFSET`)** 以及 **開放輪廓拉伸／旋轉曲面 (`SURFACE_EXTRUDE` / `SURFACE_REVOLVE`)**；同時建立「**實體本體 (`SOLID`) ⇄ 曲面本體 (`SURFACE`) 共存於同一零件文件樹**」的混合建模（Hybrid Modeling）底層管線與 SolidWorks 風格「曲面 (Surfaces)」Ribbon 分頁。
2. **精準點讀 C++ 參考庫（僅允許開啟下列 2 個已登錄於對照表之檔案，嚴禁全庫搜尋）**：
   - `FreeCAD-main/src/Mod/Surface/App/FeatureFilling.cpp`（重點點讀 `Filling::execute` `L262–L333`）
   - `FreeCAD-main/src/Mod/Surface/App/FeatureGeomFillSurface.cpp`（重點點讀 `createBezierSurface` `L272–L323`、`createBSplineSurface` `L325–L396`）
3. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCTScope 零洩漏與 Three.js GPU 釋放規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/features.ts`、`occ.ts`、`worker-rpc.ts`
   - `FreeWebCad/src/store/useUIStore.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`cad.worker.ts`、`ShapeRegistry.ts`
   - `FreeWebCad/src/viewport/RenderPipeline.ts`、`viewport/hooks/useMeshSync.ts`
   - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx`、`ui/LeftPanel/PropertyManager.tsx`、`FeatureManagerTree.tsx`

---

#### 【核心問題與技術目標】

1. **實體 + 曲面雙本體共存架構（Hybrid Solid + Surface DAG & Viewport）**：
   - **特徵契約分類（`FreeWebCad/src/types/features.ts`）**：
     - 擴充 `FeatureType` 新增 `'SURFACE_EXTRUDE' | 'SURFACE_REVOLVE' | 'SURFACE_FILL' | 'SURFACE_GEOMFILL' | 'SURFACE_OFFSET'`。
     - 新增型別守衛 `isSurfaceFeature(feat)`，並更新 `isSolidFeature(feat)` 排除獨立開放曲面特徵：
       **關鍵設計鐵律**：所有開放零厚度曲面特徵（`SurfaceBodyFeature`）**絕對不覆寫 `body.tipFeatureId` 實體指針**，而是以各自獨立之 `feature.id` 鍵值儲存 `TopoDS_Face` / `TopoDS_Shell` 於 `ShapeRegistry`。
   - **多本體網格輸出（`worker-rpc.ts`, `DAGEngine.ts`, `tesselate.ts`）**：
     - `TransferableMeshPayload` 新增 `bodyKind?: 'SOLID' | 'SURFACE' | 'CURVE'`（預設 `'SOLID'`）。
     - 升級 `DAGEngine.recomputeDocument` 輸出管線：於回傳當前累積實體（`tipFeatureId` 或 `mergeSolids=false` 之多實體 Compound）的同時，逐一將本體樹中所有未抑制、未隱藏且**未被下游縫合/加厚特徵消耗 (`consumedSurfaceIds`)** 之獨立曲面特徵細分為 `bodyKind: 'SURFACE'` 網格並透過 `Comlink.transfer` 零拷貝送回主執行緒！
     - 同步支援特徵樹節點選取曲面邊界進行 TNP 參照（`TNPEngine` 可針對特定曲面特徵 ID 對應之 `ShapeRegistry.get(ref.sourceFeatureId)` 解析 `FACE` / `EDGE` / `VERTEX`）。
   - **視埠與材質區隔（`RenderPipeline.ts`, `useMeshSync.ts`）**：
     - 當 `payload.bodyKind === 'SURFACE'` 時，Face Mesh 自動採用 **SolidWorks 經典透明青銀雙面曲面材質**（`color: 0x38bdf8` / `#7dd3fc`, `opacity: 0.85`, `transparent: true`, `side: THREE.DoubleSide`），開放邊界 Edge LineSegments 呈亮青藍色以清晰區別於封閉鋁灰實體，確保正面背面皆可正確著色與 BVH 射線拾取；材質與 Geometry 銷毀時 100% 呼叫 `dispose()`。

2. **四大曲面建立特徵契約與 OCCT WASM 核心引擎（`FreeWebCad/src/workers/cad/operations/makeSurface.ts` [NEW]）**：
   - 定義四大介面契約：
     - `SurfaceExtrudeFeature`: `{ type: 'SURFACE_EXTRUDE'; sketchId: string; depth: number; depth2?: number; isSymmetric?: boolean; isReversed?: boolean; draftAngle?: number }`（允許草圖為**單條/多條開放線段、圓弧或 B-Spline**，亦相容封閉輪廓僅取外框生成薄壁管殼！使用 `buildSketchPathWire` 取得開放或封閉線框后以 `BRepPrimAPI_MakePrism_1` 直接拉伸出 `TopoDS_Shell` / `TopoDS_Face`）
     - `SurfaceRevolveFeature`: `{ type: 'SURFACE_REVOLVE'; sketchId: string; axisRef: string; angle: number; isReversed?: boolean }`（以開放曲線線框繞軸呼叫 `BRepPrimAPI_MakeRevol_1` 生成旋轉曲面殼）
     - `SurfaceFillBoundaryEdge`: `{ edgeRef: TopoSubShapeRef | { sketchId: string; entityId: string }; continuity: 'C0' | 'G1' | 'G2'; supportFaceRef?: TopoSubShapeRef }`
     - `SurfaceFillFeature`: `{ type: 'SURFACE_FILL'; boundaries: SurfaceFillBoundaryEdge[]; passingPoints?: Array<{ pointRef?: TopoSubShapeRef; coords?: Vector3D }>; guideEdges?: TopoSubShapeRef[]; degree?: number; nbPtsOnCur?: number; nbIter?: number }`
     - `SurfaceGeomFillFeature`: `{ type: 'SURFACE_GEOMFILL'; boundaryRefs: Array<TopoSubShapeRef | { sketchId: string; entityId: string }>; fillingStyle: 'STRETCH' | 'COONS' | 'CURVED' }`（支援 2～4 條邊界曲線）
     - `SurfaceOffsetFeature`: `{ type: 'SURFACE_OFFSET'; targetFaces: TopoSubShapeRef[]; offsetDistance: number; isReversed?: boolean }`（`offsetDistance === 0` 即為 SolidWorks **等距曲面 0mm＝複製曲面 Knit/Extract Surface**，直接擷取所選實體表面為獨立自由曲面本體）
   - **邊界填充曲面演算法 (`makeSurfaceFill`)**：
     - 呼叫實測通過之 `new oc.BRepOffsetAPI_MakeFilling(degree ?? 3, nbPtsOnCur ?? 15, nbIter ?? 2, false, 1e-4, 1e-4, 1e-2, 0.1, 8, 9)`。
     - 對每條邊界，若要求 `G1` / `G2` 且有鄰接 `supportFaceRef`，呼叫 `mkFill.Add_2(edge, supportFace, continuityEnum, true)`；否則呼叫 `mkFill.Add_1(edge, oc.GeomAbs_Shape.GeomAbs_C0, true)`（`G0/C0`）。
     - 若有內部通過點約束則呼叫 `mkFill.Add_4(gpPnt)`；若有內部非邊界導引邊則呼叫 `mkFill.Add_1(guideEdge, oc.GeomAbs_Shape.GeomAbs_C0, false)`。
     - 檢查 `mkFill.IsDone()` 與 `!shape.IsNull()`；失敗時拋出明確中文診斷訊息（如「邊界曲線未構成連續封閉空間環或 G1 鄰面曲率衝突」）。
   - **網格／Coons 邊界曲面演算法 (`makeSurfaceGeomFill`)**：
     - 收集 2、3 或 4 條空間邊界邊（支援來自實體邊線、曲面自由邊線或 2D/3D 草圖弧線），透過 `BRepAdaptor_Curve_2` + `GeomConvert.CurveToBSplineCurve` 統一轉為 `Handle_Geom_BSplineCurve`，並自動檢測曲線首尾端點距離校正方向翻轉（保證 Coons 網路順接無交叉扭轉！）。
     - 呼叫實測通過之 `new oc.GeomFill_BSplineCurves_1()` + `Init_1(c1, c2, style)`（2 邊直紋放樣曲面）/ `Init_2(c1, c2, c3, style)`（3 邊退化 Coons 曲面）/ `Init_3(c1, c2, c3, c4, style)`（4 邊標準 Coons/Stretch/Curved 網格曲面），再透過 `Handle_Geom_Surface_2(gf.Surface().get())` + `BRepBuilderAPI_MakeFace_8(hSurf, 1e-6)` 轉為合法 `TopoDS_Face`。
   - **偏移／複製曲面演算法 (`makeSurfaceOffset`)**：
     - 解析 1 至多個 `targetFaces`（經 TNP 重定位），當 `Math.abs(offsetDistance) <= 1e-6` 時以 `BRepBuilderAPI_Copy` 擷取複製該些面（若多面則以 `BRepBuilderAPI_Sewing` 合併為單一 `TopoDS_Shell`）；
     - 當 `offsetDistance !== 0` 時使用 `BRepOffsetAPI_MakeOffsetShape_1`（`PerformByJoin` / `PerformBySimple` 回退）沿有效法向偏移出等距開放曲面。

3. **Ribbon 分頁、左側屬性面板與特徵樹整合**：
   - **`useUIStore.ts` & `CommandManager.tsx` & `SurfaceRibbon.tsx` [NEW]**：
     - `RibbonTab` 擴充 `'SURFACES'`，頂部導覽列新增 **`曲面 (Surfaces)`** 分頁。
     - `SurfaceRibbon.tsx` 提供第一批按鈕：「拉伸曲面」、「旋轉曲面」、「填充曲面 (Filling)」、「網格曲面 (GeomFill)」、「偏移/複製曲面」（並預留縫合/加厚/延伸/修剪/切除/替換面分組位供 Task 3.55 啟用）。
   - **`FreeWebCad/src/ui/LeftPanel/surface/`**：
     - 新建 `SurfaceFillPropertyManager.tsx`（邊界清單 + 每邊連續性 `C0`/`G1`/`G2` 與鄰面選取 + 通過點清單）、`SurfaceGeomFillPropertyManager.tsx`（2～4 邊收集與 `STRETCH`/`COONS`/`CURVED` 切換）、`SurfaceOffsetPropertyManager.tsx`（選面 + `0mm` 複製快捷開關 + 偏移距離與反轉）、`SurfaceExtrudeRevolvePropertyManager.tsx`（支援草圖選擇、深度/角度/對稱/雙向/旋轉軸）。
     - 接入 `PropertyManager.tsx` 與 `FeatureManagerTree.tsx`（含「曲面本體」區段標記、顯隱控制與雙擊重編輯）。

4. **真實 OCCT WASM 測試（`FreeWebCad/src/workers/__tests__/surfaceCreation.occt.test.ts` [NEW]）**：
   - **驗證 1 (`makeSurfaceFill`)**：4 條非共面空間邊（角點帶 `Z=4` 翹曲）＋中心隆起約束點 `(10, 10, 5)` 填充成面，驗證曲面真實通過 `(10, 10, 5)` 誤差 `< 0.05 mm` 且與實體鄰面 `G1` 邊界夾角連續。
   - **驗證 2 (`makeSurfaceGeomFill`)**：分別測試 2 邊、3 邊、4 邊之 `COONS`、`STRETCH`、`CURVED` 網格曲面生成與無交叉扭轉。
   - **驗證 3 (`makeSurfaceExtrude` / `makeSurfaceRevolve` / `makeSurfaceOffset`)**：開放曲線草圖拉伸/旋轉生成零厚度表面（體積 = 0、表面積精確符合理論值）；0mm 複製體表面與 +3mm 偏移曲面。
   - **驗證 4 (Hybrid Solid + Surface DAG 整合)**：`DAGEngine` 同時包含方塊實體特徵與獨立自由曲面特徵時，驗證兩者網格同步輸出、實體 `tipFeatureId` 不被曲面覆蓋，並通過 100 次迴圈 `OCCTScope` 零洩漏壓測。

---

#### 【已實測驗證之 OCCT WASM API 簽章（嚴格遵守）】

```ts
// 1. 邊界約束填充曲面 (MakeFilling)
const fill = scope.track(
  new oc.BRepOffsetAPI_MakeFilling(3, 15, 2, false, 1e-4, 1e-4, 1e-2, 0.1, 8, 9)
);
fill.Add_1(edge, oc.GeomAbs_Shape.GeomAbs_C0, true); // 純邊界約束
// fill.Add_2(edge, supportFace, oc.GeomAbs_Shape.GeomAbs_G1, true); // 帶相切連續
// fill.Add_4(constraintPnt); // 內部點約束
fill.Build();
const filledFace = fill.Shape(); // ShapeType === TopAbs_FACE (4)

// 2. Coons / 網格曲面 (GeomFill_BSplineCurves)
const gf = scope.track(new oc.GeomFill_BSplineCurves_1());
// 或 4 邊使用 GeomFill_BSplineCurves_2(c1, c2, c3, c4, style) 已實測通過！
gf.Init_3(c1, c2, c3, c4, oc.GeomFill_FillingStyle.GeomFill_CoonsStyle);
const surf = gf.Surface();
const hSurf = scope.track(new oc.Handle_Geom_Surface_2(surf.get()));
const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_8(hSurf, 1e-6));
const coonsFace = mkFace.Face();
```

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 5 大曲面特徵契約與 isSurfaceFeature 守衛
│   ├── occ.ts                                              # [EDIT] 補齊 MakeFilling / GeomFill_BSplineCurves / GeomAbs_Shape / GeomFill_FillingStyle
│   └── worker-rpc.ts                                       # [EDIT] TransferableMeshPayload 擴充 bodyKind
├── store/
│   └── useUIStore.ts                                       # [EDIT] RibbonTab 擴充 'SURFACES'
├── workers/
│   ├── cad/
│   │   ├── operations/makeSurface.ts                       # [NEW] Filling / GeomFill / Offset / SurfaceExtrude / SurfaceRevolve
│   │   ├── DAGEngine.ts                                    # [EDIT] Hybrid Solid + Surface 雙本體增量重算與獨立網格輸出
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 執行與 TNP 修復 5 大曲面建立特徵
│   │   ├── dagFingerprint.ts                               # [EDIT] 曲面特徵指紋計算
│   │   └── cad.worker.ts                                   # [EDIT] 曲面即時預覽生成
│   └── __tests__/
│       └── surfaceCreation.occt.test.ts                    # [NEW] Filling / GeomFill / Offset / Hybrid DAG WASM 測試
├── viewport/
│   ├── RenderPipeline.ts                                   # [EDIT] bodyKind === 'SURFACE' 雙面半透明青銀材質與邊線樣式
│   └── hooks/useMeshSync.ts                                # [EDIT] 同步多本體 SURFACE payload 至視埠
└── ui/
    ├── CommandManager/
    │   ├── CommandManager.tsx                              # [EDIT] 新增「曲面 (Surfaces)」分頁切換
    │   └── SurfaceRibbon.tsx                               # [NEW] SolidWorks 風格曲面工具列
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 5 大曲面建立面板
        ├── FeatureManagerTree.tsx                          # [EDIT] 顯示曲面本體清單、顯隱切換與雙擊重編輯
        └── surface/
            ├── SurfaceFillPropertyManager.tsx              # [NEW] Filling 邊界與 C0/G1/G2 連續性/點約束面板
            ├── SurfaceGeomFillPropertyManager.tsx          # [NEW] GeomFill 2~4 邊 Coons/Stretch/Curved 面板
            ├── SurfaceOffsetPropertyManager.tsx            # [NEW] Offset/Copy Surface 偏移與 0mm 複製面面板
            └── SurfaceExtrudeRevolvePropertyManager.tsx    # [NEW] 拉伸曲面與旋轉曲面屬性面板
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全部單元測試通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism src/workers/__tests__/surfaceCreation.occt.test.ts` 全數通過（含 100 次迴圈零洩漏驗證）。
- [ ] `vite build` 正式打包零錯誤。
- [ ] 所有 OCCT `BRepOffsetAPI_MakeFilling`、`GeomFill_BSplineCurves`、`Handle_Geom_*` 100% 受 `OCCTScope` 回收，且主執行緒雙面曲面材質正確釋放。
````
