# Task 3.55：曲面延伸／修剪／縫合轉實體／加厚與實體曲面混合造型（Cut with Surface & Replace Face）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.54 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.55：曲面延伸／修剪／縫合轉實體／加厚與實體曲面混合造型（Cut with Surface & Replace Face）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：在 Task 3.54 建立好的「實體＋曲面雙本體共存架構」上，補齊完整工業級**曲面編修與實曲混合（Hybrid Surface-to-Solid）六大特徵**：**延伸曲面 (`SURFACE_EXTEND`)**、**修剪曲面 (`SURFACE_TRIM`)**、**縫合曲面／轉成實體 (`SURFACE_SEW`)**、**曲面加厚 (`SURFACE_THICKEN`)**、**使用曲面切除實體 (`CUT_WITH_SURFACE`)**，以及 **替換面 (`REPLACE_FACE`)**。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，本任務所有核心 OCCT WASM 簽章（含 `BRepLib.ExtendFace`、`BRepAlgoAPI_Splitter_1`、`BRepBuilderAPI_Sewing.Perform(Handle_Message_ProgressIndicator_1)`、`BRepOffsetAPI_MakeThickSolid_1.MakeThickSolidBySimple`、`BRepLib.OrientClosedSolid`）均已於真實 WASM 探測與執行驗證完畢，**嚴禁搜尋或開啟 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope 零洩漏規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `docs/tasks/task-3.54-surface-foundation-filling-geomfill-offset.md`
   - `FreeWebCad/src/types/features.ts` & `occ.ts`
   - `FreeWebCad/src/workers/cad/operations/makeSurface.ts`、`booleanOps.ts`、`makeThickSolid.ts`
   - `FreeWebCad/src/workers/cad/TNPEngine.ts`、`DAGEngine.ts`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`cad.worker.ts`
   - `FreeWebCad/src/ui/CommandManager/SurfaceRibbon.tsx` & `ui/LeftPanel/PropertyManager.tsx` & `FeatureManagerTree.tsx`

---

#### 【核心問題與技術目標】

1. **六大曲面編修／混合特徵資料契約（`FreeWebCad/src/types/features.ts`, `occ.ts`）**：
   - 擴充 `FeatureType` 新增 `'SURFACE_EXTEND' | 'SURFACE_TRIM' | 'SURFACE_SEW' | 'SURFACE_THICKEN' | 'CUT_WITH_SURFACE' | 'REPLACE_FACE'`。
   - 明確分類規則：
     - **純曲面特徵**（保留為曲面本體，不取代主實體 `tipFeatureId`）：`SURFACE_EXTEND`、`SURFACE_TRIM`、以及 `tryFormSolid !== true` 時的 `SURFACE_SEW`。
     - **實體產生／變形特徵**（會更新或融併至累積實體並更新 `tipFeatureId`）：`SURFACE_THICKEN`、`CUT_WITH_SURFACE`、`REPLACE_FACE`、以及 `tryFormSolid === true` 時的 `SURFACE_SEW`。
   - 具體契約定義：
     - `SurfaceExtendFeature`: `{ type: 'SURFACE_EXTEND'; targetSurfaceFeatureId: string; targetEdges?: TopoSubShapeRef[]; distance: number; extendType?: 'SAME_SURFACE' | 'TANGENT'; uMin?: boolean; uMax?: boolean; vMin?: boolean; vMax?: boolean }`
     - `SurfaceTrimFeature`: `{ type: 'SURFACE_TRIM'; targetSurfaceFeatureId: string; trimToolType: 'SURFACE' | 'DATUM_PLANE' | 'SKETCH'; trimToolRef: string | TopoSubShapeRef; keepSeedPoint?: Vector3D; keepRegionIndex?: number; isReversed?: boolean }`
     - `SurfaceSewFeature`: `{ type: 'SURFACE_SEW'; surfaceFeatureIds: string[]; tolerance?: number; tryFormSolid?: boolean; mergeSolids?: boolean }`
     - `SurfaceThickenFeature`: `{ type: 'SURFACE_THICKEN'; targetSurfaceFeatureId: string; thickness: number; thicknessSide: 'SIDE_1' | 'SIDE_2' | 'BOTH_SIDES'; mergeSolids?: boolean }`
     - `CutWithSurfaceFeature`: `{ type: 'CUT_WITH_SURFACE'; targetSolidFeatureId?: string; surfaceFeatureId?: string; surfaceFaceRef?: TopoSubShapeRef; isReversed?: boolean; autoExtendSurface?: boolean }`
     - `ReplaceFaceFeature`: `{ type: 'REPLACE_FACE'; targetFaces: TopoSubShapeRef[]; replacingSurfaceFeatureId?: string; replacingFaceRef?: TopoSubShapeRef; isReversed?: boolean }`
   - 於 `occ.ts` 補齊以下**已於真實 WASM 實測通過**之簽章（嚴禁臆測）：
     - `TopoDS_Face` 無參數建構子（注意：本 WASM 中為 `new oc.TopoDS_Face()`，無 `_1`！）
     - `BRepLib.ExtendFace(theF: TopoDS_Face, theExtVal: number, theExtUMin: boolean, theExtUMax: boolean, theExtVMin: boolean, theExtVMax: boolean, theFExtended: TopoDS_Face): void`
     - `BRepLib.OrientClosedSolid(solid: TopoDS_Solid): boolean`
     - `BRepBuilderAPI_Sewing(tolerance: number, option1: boolean, option2: boolean, option3: boolean, option4: boolean)` + `Add(shape)` + `Perform(progress: Handle_Message_ProgressIndicator)` + `SewedShape()` + `NbFreeEdges()`
     - `Handle_Message_ProgressIndicator_1()`（`Sewing.Perform` 必傳參數）
     - `BRepBuilderAPI_MakeSolid_3(S: TopoDS_Shell)`
     - `BRepAlgoAPI_Splitter_1()` + `SetArguments(TopTools_ListOfShape)` + `SetTools(TopTools_ListOfShape)` + `Build()` + `Shape()`
     - `BRepOffsetAPI_MakeThickSolid_1.MakeThickSolidBySimple(S: TopoDS_Shape, OffsetValue: number): void`

2. **OCCT WASM 六大曲面操作與混合造型核心（`FreeWebCad/src/workers/cad/operations/makeSurfaceOps.ts` [NEW]）**：
   - **`extendSurface` (`SURFACE_EXTEND`)**：
     - 從 `targetSurfaceFeatureId` 取得單一曲面 `TopoDS_Face`（或多面殼中選定要延伸之端邊鄰面），建立 `outFace = scope.track(new oc.TopoDS_Face())`，依選定邊界 UV 方向（或由邊界邊之 `SurfaceParameters` 自動判定最對應之 `uMin/uMax/vMin/vMax` 旗標）呼叫實測通過之：
       `oc.BRepLib.ExtendFace(oc.TopoDS.Face_1(face), distance, uMin, uMax, vMin, vMax, outFace)`。
     - 若輸入原本是多面 Shell，延伸指定面後透過 `BRepBuilderAPI_Sewing` 重新縫合回單一連續 Shell。
   - **`trimSurface` (`SURFACE_TRIM`)**：
     - 支援以另一曲面本體、基準面（轉無限/包絡大平面 `TopoDS_Face`）或 2D 草圖（建立拉伸切割面）作為 `toolShape`，送入實測通過之 `BRepAlgoAPI_Splitter_1`（`SetArguments([targetSurface])`, `SetTools([toolShape])`, `Build()`）。
     - 走訪分割結果中的所有 `TopAbs_FACE`；若數量 `< 2` 代表工具與目標面未完全貫穿相交，拋出清楚中文錯誤；依 `keepSeedPoint`（與各片曲面質心距離最近）或 `keepRegionIndex` + `isReversed` 精確挑出保留曲面回傳。
   - **`sewSurfaces` (`SURFACE_SEW`)**：
     - 建立 `sew = scope.track(new oc.BRepBuilderAPI_Sewing(tolerance ?? 1e-3, true, true, true, false))`，加入所有輸入曲面本體，並傳入 `prog = scope.track(new oc.Handle_Message_ProgressIndicator_1())` 呼叫實測通過之 `sew.Perform(prog)`（注意：**本 WASM 中 `Perform` 強制要求 1 個 `Handle_Message_ProgressIndicator` 參數，傳 0 個會擲出 `BindingError`！**）。
     - 取得 `sewed = sew.SewedShape()`。若 `tryFormSolid === true`：檢查 `sew.NbFreeEdges() === 0`，若仍有開放自由邊則拋出清楚中文錯誤（回報尚存多少條未閉合自由邊與建議公差）；閉合時以 `BRepBuilderAPI_MakeSolid_3(oc.TopoDS.Shell_1(sewed))` 封裝為實體，並務必呼叫 `oc.BRepLib.OrientClosedSolid(solid)` + `BRepCheck_Analyzer` 確保法向朝外與拓撲水密；若 `mergeSolids && currentSolid` 則與既有主實體聯集。
   - **`thickenSurface` (`SURFACE_THICKEN`)**：
     - 建立 `thick = scope.track(new oc.BRepOffsetAPI_MakeThickSolid_1())`，依 `thicknessSide`：
       - `'SIDE_1'`：呼叫 `thick.MakeThickSolidBySimple(surface, +Math.abs(thickness))`
       - `'SIDE_2'`：呼叫 `thick.MakeThickSolidBySimple(surface, -Math.abs(thickness))`
       - `'BOTH_SIDES'`：對正負兩側分別以 `thickness / 2` 生成實體並聯集為對稱雙向加厚單體（或在支持時偏移基礎面 `thickness/2` 再 `MakeThickSolidBySimple(..., thickness)`，**優先採後者一次生成避免共面誤差**）。
     - **關鍵 WASM 實測防呆**：在本 WASM 版本中 `MakeThickSolidBySimple` 預設產出朝內法向（`VolumeProperties_1` 讀得負有號體積如 `-913.86`），**建構完成後必須對每個實心執行 `oc.BRepLib.OrientClosedSolid(oc.TopoDS.Solid_1(res))`**，實測已證實可立刻翻正為精確正體積 `+810.62`！再經 `BRepCheck_Analyzer` 驗算合法。
     - 若勾選 `mergeSolids && currentSolid` 則透過 `fuseShapes` 與現有主實體合併。
   - **`cutSolidWithSurface` (`CUT_WITH_SURFACE` — 使用曲面切除實體)**：
     - 解析待切實體 `baseSolid` 與切割工具曲面 `toolSurface`（支援選取獨立曲面本體或參考基準面）。
     - 若 `autoExtendSurface !== false` 且切割曲面是單一 `TopoDS_Face`，當其包圍盒尚未完全寬於實體包圍盒時，自動計算差值並呼叫 `BRepLib.ExtendFace` 延伸至確保完整貫穿實體兩側，大幅降低使用者「曲面差 1mm 沒切穿」的失敗率。
     - 呼叫實測通過之 `BRepAlgoAPI_Splitter_1`（`SetArguments([baseSolid])`, `SetTools([toolSurface])`, `Build()`）。
     - 遍歷結果內所有 `TopAbs_SOLID`：若塊數 `< 2`，拋出明確中文錯誤（提示切割曲面未能完全貫穿將實體分割為兩半）。
     - 計算各分塊質心沿切割曲面幾何中心平均法向 $\vec{N}_{surf}$ 的投影純量，依 `isReversed`（預設切除 $+N$ 側保留 $-N$ 側，反轉時對調）精準保留目標側實體，並呼叫 `OrientClosedSolid` + `unifySameDomain` 清理切面拓撲。
   - **`replaceFaceOnSolid` (`REPLACE_FACE` — 替換面)**：
     - 透過 `TNPEngine` 解析實體上被替換之 1 個或多個平坦／圓柱目標面 `targetFaces`，並取得替換自由曲面 `replacingSurface`。
     - **雙向相容策略（向內削切＋向外延伸皆可用）**：
       1. 若替換曲面延伸後足以貫穿既有實體：優先結合目標面法向與質心判斷保留側，透過延伸後替換曲面進行 `BRepAlgoAPI_Splitter_1`（`CUT_WITH_SURFACE` 語意保留背離目標面之本體）完成削形替換；
       2. 若替換曲面局部或整體高於目標面外側（例如要把方塊頂面「長高成波浪隆起曲面」）：沿目標面外法向建立局部包絡延伸柱（或以目標面外環線邊線擠出超過替換曲面最大包絡高度之臨時延伸體），將兩者 `fuseShapes` 合併為過大毛坯後，再以延伸後之 `replacingSurface` 執行 `BRepAlgoAPI_Splitter_1` 切去多餘上方部分，並以 `OrientClosedSolid` + `unifySameDomain` + `BRepCheck_Analyzer` 完成水密合模！

3. **DAG 曲面本體生命週期（消耗隱藏）、即時預覽與 UI 面板**：
   - **`DAGEngine.ts`**：建立「已消耗曲面集合（`consumedSurfaceIds`）」機制：當某獨立曲面已被 `SURFACE_EXTEND` / `SURFACE_TRIM` 接管衍生（可選消耗原版）、被 `SURFACE_SEW` 縫合消耗、或被 `SURFACE_THICKEN (consume)` 轉為實體後，舊的原始自由曲面預設於視埠自動隱藏不再重疊干擾（保留在特徵樹可供展開/編輯）。
   - **Ribbon 與屬性面板**：
     - 擴充 `SurfaceRibbon.tsx` 補齊：「延伸曲面」、「修剪曲面」、「縫合曲面」、「曲面加厚」、「曲面切除」、「替換面」共 6 顆按鈕。
     - 新建 `SurfaceEditPropertyManager.tsx`（統一封裝 `SURFACE_EXTEND`、`SURFACE_TRIM`、`SURFACE_SEW`、`SURFACE_THICKEN` 之模式參數表單、多選列表、公差與 `tryFormSolid` 開關）與 `SurfaceHybridPropertyManager.tsx`（封裝 `CUT_WITH_SURFACE` 與 `REPLACE_FACE` 之目標實體面／切割曲面拾取與方向反轉預覽）。
     - 接入 `PropertyManager.tsx`、`FeatureManagerTree.tsx`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`cad.worker.ts`。

4. **真實 OCCT WASM 整合與零洩漏測試（`FreeWebCad/src/workers/__tests__/surfaceOpsAndHybrid.occt.test.ts` [NEW]）**：
   - **驗證 1 (`extendSurface` & `trimSurface`)**：對彎曲 Filling 面施加 `5 mm` 延伸，面積顯著擴張並維持 `TopAbs_FACE`；用正交平面將擴張曲面 `trimSurface` 切半並測試 `isReversed` 選取兩側片段。
   - **驗證 2 (`sewSurfaces` 轉水密實體)**：建構 5 個平面＋1 個隆起自由 Filling 頂面，呼叫 `sewSurfaces({ tryFormSolid: true })` ➔ 驗證回傳單一合法閉合 Solid（`BRepCheck_Analyzer.IsValid_1 === true`、正體積符合理論積分值）；刻意抽掉 1 個面後確認立即拋出含自由邊提示之中文錯誤。
   - **驗證 3 (`thickenSurface`)**：對 $20\times 20$ 彎曲 Filling 面分別測試 `SIDE_1 (2mm)`、`SIDE_2 (2mm)` 與 `BOTH_SIDES (2mm)` 加厚，驗證皆輸出**正體積**（證明 `OrientClosedSolid` 修復負體積有效，誤差 `< 2%`）與合法閉合實體。
   - **驗證 4 (`cutSolidWithSurface`)**：以翹曲 `MakeFilling` 曲面一刀斜切 $16\times 16\times 15$ 方塊（`3840 mm³`），驗證兩側分別保留時兩者體積和大於零且總和精確等於 `3840.0 ± 0.1 mm³`。
   - **驗證 5 (`replaceFaceOnSolid`)**：將 $20\times 20\times 10$ 方塊頂面 (`Z=10`) 替換為高於頂面（中心隆起至 `Z=15`）之自由 Filling 曲面，驗證結果為單一合法水密實體、底面與四側壁尺寸不變、體積嚴格大於原方塊 `4000 mm³`，且 STEP 匯出含 `B_SPLINE_SURFACE`。
   - **驗證 6 (`OCCTScope` 100 次迴圈零洩漏)**：對 `extendSurface` + `thickenSurface` + `cutSolidWithSurface` 連續執行 100 輪次測試，確認 WASM Heap 零洩漏。

---

#### 【已實測驗證之 OCCT WASM API 簽章（嚴格遵守）】

```ts
// 1. 延伸曲面 (注意：TopoDS_Face 無 _1 後綴)
const outFace = scope.track(new oc.TopoDS_Face());
oc.BRepLib.ExtendFace(oc.TopoDS.Face_1(face), extVal, uMin, uMax, vMin, vMax, outFace);

// 2. 曲面縫合 (Perform 必須傳 Handle_Message_ProgressIndicator_1)
const sew = scope.track(new oc.BRepBuilderAPI_Sewing(tol, true, true, true, false));
for (const s of shapes) sew.Add(s);
const prog = scope.track(new oc.Handle_Message_ProgressIndicator_1());
sew.Perform(prog);
const sewed = sew.SewedShape();
const solid = scope.track(
  oc.TopoDS.Solid_1(scope.track(new oc.BRepBuilderAPI_MakeSolid_3(oc.TopoDS.Shell_1(sewed))).Shape())
);
oc.BRepLib.OrientClosedSolid(solid);

// 3. 曲面加厚 (必須搭配 OrientClosedSolid 翻正有號體積)
const thick = scope.track(new oc.BRepOffsetAPI_MakeThickSolid_1());
thick.MakeThickSolidBySimple(surfaceFaceOrShell, signedThickness);
thick.Build();
const thickSolid = oc.TopoDS.Solid_1(thick.Shape());
oc.BRepLib.OrientClosedSolid(thickSolid);

// 4. 曲面分割/切除實體 (Cut with Surface / Trim Surface)
const splitter = scope.track(new oc.BRepAlgoAPI_Splitter_1());
const args = scope.track(new oc.TopTools_ListOfShape_1());
args.Append_1(targetShape);
const tools = scope.track(new oc.TopTools_ListOfShape_1());
tools.Append_1(toolSurface);
splitter.SetArguments(args);
splitter.SetTools(tools);
splitter.Build();
```

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 6 大曲面編修/混合特徵型別與守衛更新
│   └── occ.ts                                              # [EDIT] 補齊 ExtendFace/OrientClosedSolid/Sewing/Splitter/BySimple 簽章
├── workers/
│   ├── cad/
│   │   ├── operations/makeSurfaceOps.ts                    # [NEW] Extend / Trim / Sew / Thicken / CutWithSurface / ReplaceFace
│   │   ├── DAGEngine.ts                                    # [EDIT] 曲面消耗自動隱藏機制與混合重建管理
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 調度 6 大曲面編修/實曲混合特徵
│   │   ├── dagFingerprint.ts                               # [EDIT] 新增 6 大特徵指紋計算
│   │   └── cad.worker.ts                                   # [EDIT] 即時預覽 (切割反轉箭頭/加厚雙側/延伸)
│   └── __tests__/
│       └── surfaceOpsAndHybrid.occt.test.ts                # [NEW] 6 大進階曲面運算與零洩漏 WASM 測試套件
└── ui/
    ├── CommandManager/SurfaceRibbon.tsx                    # [EDIT] 啟用延伸/修剪/縫合/加厚/曲面切除/替換面按鈕
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 6 大曲面操作面板
        ├── FeatureManagerTree.tsx                          # [EDIT] 被縫合/加厚消耗曲面自動收摺/隱藏標記與雙擊重編輯
        └── surface/
            ├── SurfaceEditPropertyManager.tsx              # [NEW] Extend / Trim / Sew / Thicken 共用或分頁屬性面板
            └── SurfaceHybridPropertyManager.tsx            # [NEW] Cut with Surface / Replace Face 屬性面板
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全部單元測試通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism src/workers/__tests__/surfaceOpsAndHybrid.occt.test.ts` 全數通過（含 100 次迴圈零洩漏驗證）。
- [ ] `vite build` 正式打包零錯誤。
- [ ] `MakeFilling` / `BRepAlgoAPI_Splitter_1` / `BRepBuilderAPI_Sewing` / `Handle_Message_ProgressIndicator_1` 等全部 C++ 實例 100% 受 `OCCTScope` 釋放。
````
