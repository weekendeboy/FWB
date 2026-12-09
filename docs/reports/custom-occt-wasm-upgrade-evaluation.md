# FreeWebCAD 客製化 OCCT WASM 升級與 C++ Facade 技術規格書

> **對應任務**：[Task 3.77](file:///d:/AI%20test/FWC/docs/tasks/task-3.77-custom-occt-wasm-upgrade-evaluation.md)（階段五長期評估軌）  
> **安全基準點**：Git Tag `baseline-wave4-verified`（Commit `e806c638`；Wave 1–4 完工且單元測試 `781/781`、OCCT `347/347`、`308-2` / `301-1` 全 UI E2E 零退化通過）  
> **目標升級版本**：**OCCT 7.7.1+ / 7.8.x 單執行緒優先**（`donalffons/opencascade.js` Custom YAML Build），未來可擴展雙軌 `pthreads` 變體

---

## 第 1 節｜執行摘要與現行 7.4 WASM 活體基準

### 1.1 現行二進位實測規格（`VERIFIED`）

針對 [FreeWebCad/public/occ/](file:///d:/AI%20test/FWC/FreeWebCad/public/occ/manifest.json) 執行活體 WASM 探測與 [FreeWebCad/src/](file:///d:/AI%20test/FWC/FreeWebCad/src) 靜態 AST 掃描（排除 `__tests__`），確認現行執行期環境如下：

| 觀測項目 | 實測數值 / 結果 | 證據來源 |
|---|---|---|
| **OCCT 核心世代** | **`Open CASCADE 7.4`**（非先前推測的 7.6） | `STEPControl_Writer` 輸出檔頭 `'Open CASCADE STEP processor 7.4'` |
| **WASM 總大小 / 分塊** | **`65,864,037` bytes（約 `62.8 MiB`）**；`part0.bin` ～ `part3.bin` | [manifest.json](file:///d:/AI%20test/FWC/FreeWebCad/public/occ/manifest.json) |
| **匯出鍵總數** | **`19,908` 個 `oc` 頂層符號鍵**（未經裁剪之巨型單體建置） | Node + `loadFreshOCCT()` 活體列舉 |
| **專案實際使用符號** | **`141` 個頂層 `oc.*` 符號**（僅佔總匯出符號 **0.71%**） | `src/` 全域正則掃描 |
| **宿主瀏覽器隔離標頭** | `COOP: same-origin` 與 `COEP: require-corp` **已就緒** | [vite.config.ts](file:///d:/AI%20test/FWC/FreeWebCad/vite.config.ts#L14-L31) |
| **本機編譯鏈現況** | 具備 `wsl.exe`、`python.exe`；**尚未安裝 `docker` / `emcc`** | 宿主環境實測 |

### 1.2 更正 `Task 3.77` 的符號認知差異

活體探測推翻部分舊假設，區分「現行 7.4 已有」與「真正必須升級 OCCT 7.7.1+ / 7.8+ 才能取得」的能力：

- **現行 7.4 WASM 實測已存在（無需為此升級）**：
  - `ShapeFix_Wireframe` / `_1` / `_2`
  - `TopExp.MapShapes_1` / `_2` / `_3`（註：`TopTools_IndexedMapOfShape_1` 確實未匯出）
  - `IGESControl_Reader` / `_1`、`IGESControl_Writer`
  - `BRepTools.Clean`、`BRepTools.CleanGeometry`、`BRepBndLib.AddOptimal`、`BRepBndLib.AddOBB`
  - `BRepAlgoAPI_Fuse_1.prototype.SetNonDestructive`、`SetCheckInverted`、`SimplifyResult`
  - `BRepMesh_IncrementalMesh.SetParallelDefault`（純單執行緒環境下實質為 no-op）
- **現行 7.4 WASM 實測確實缺失（升級目標核心價值）**：
  1. **Fuzzy Boolean 選項**：`BOPAlgo_Options::SetFuzzyValue`、`SetUseOBB`、`SetRunParallel`（實測皆 `undefined`）。
  2. **OCCT 7.5+ 進度系統與 7.6–7.8 幾何缺陷修復**：`Message_ProgressRange`、BOP 邊多邊形汙染修復（`#0030292` at 7.7.1）、`BRepTools::Clean` 強制模式與帶 `Location` 幾何清理（`#0033049` at 7.6.3）、`BRepBuilderAPI_Transform` / `UnifySameDomain` / `BRepMesh` 縫邊掛起修復（`#0032716`、`#0032719`、`#0032767` at 7.6.2–7.6.3）及 `BRepMesh` `--force_face_def` 緩解（`#0031251`）。
  3. **MEMFS 10-byte 路徑 Bug 根除**：現行 7.4 Emscripten 膠水與四個檔案 IO 路徑受限於 `<= 10 ASCII bytes`（目前以 [memfsTempPath.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/io/memfsTempPath.ts) 繞過）；升級同時可透過 C++ `std::stringstream` Facade 徹底免除 MEMFS 臨時檔寫入。
  4. **原生 C++ ABI 例外與體積壓縮**：從 `19,908` 鍵未裁剪版（`62.8 MiB`）精簡為僅覆蓋 CAD 核心與 I/O 的 **15–25 MiB** Custom YAML Build，並移除對 `TKV3d` 視覺化模組的連帶編譯依賴。

---

## 第 2 節｜141 個現用 `oc.*` 符號完整盤點清單

以下清單**完整涵蓋** `FreeWebCad/src/`（不含 `__tests__`）目前實際參照的全部 **`141` 個頂層 `oc.*` 符號**，附實測出現次數（Occurrences）與涉及檔案數（Files），並標註升級至 OCCT `7.7.1+ / 7.8+` 之遷移風險等級：

### 2.1 基礎拓撲、幾何、數學與集合（`TKernel`, `TKMath`, `TKBRep`, `TKG2d`, `TKG3d` — 共 53 項）

| # | 符號名稱 | 次數 | 檔案數 | 所屬模組 | 7.4 → 7.7+/7.8+ 狀態與遷移說明 |
|---:|---|---:|---:|---|---|
| 1 | `FS` | 8 | 4 | Emscripten | 隨 `EXPORTED_RUNTIME_METHODS=['FS']` 保留；`.brp` 建議改走 Facade `stringstream` |
| 2 | `HEAPU8` | 1 | 1 | Emscripten | 需納入 `EXPORTED_RUNTIME_METHODS=['FS','HEAPU8']` |
| 3 | `Bnd_Box_1` | 32 | 19 | `TKMath` | 穩定；建構子多載需與 `.d.ts` 對齊 |
| 4 | `BRep_Builder` | 2 | 2 | `TKBRep` | 穩定（搭配 `BRep_Builder_1`） |
| 5 | `BRep_Builder_1` | 17 | 14 | `TKBRep` | 穩定；無參數預設建構子 |
| 6 | `BRep_Tool` | 48 | 23 | `TKBRep` | **【高風險】** `Triangulation(face, loc)` 於 OCCT 7.6 新增第 3 選填參數 `Poly_MeshPurpose` |
| 7 | `BRepAdaptor_Curve_2` | 53 | 32 | `TKBRep` | 穩定；若 `BRepAdaptor_Curve` 建構子多載微調須核對 `_2` 編號 |
| 8 | `BRepAdaptor_Surface_2` | 45 | 28 | `TKBRep` | 穩定；核對 `_2` 編號 |
| 9 | `BRepTools` | 24 | 8 | `TKBRep` | **【高風險】** `Clean(shape, theForce)` 與 `Read_2(..., ProgressRange)` 簽章變更 |
| 10 | `BRepTools_ReShape` | 2 | 1 | `TKBRep` | 穩定 |
| 11 | `GeomAbs_CurveType` | 14 | 8 | `TKMath` | 列舉型別；確認 `Standard_Type` / enum `.value` 存取 |
| 12 | `GeomAbs_JoinType` | 17 | 5 | `TKMath` | 列舉型別 |
| 13 | `GeomAbs_Shape` | 27 | 13 | `TKMath` | 列舉型別 |
| 14 | `GeomAbs_SurfaceType` | 38 | 18 | `TKMath` | 列舉型別 |
| 15 | `Geom2d_BSplineCurve_1` | 7 | 4 | `TKG2d` | 核對建構子多載編號 |
| 16 | `Geom2d_Line_3` | 1 | 1 | `TKG2d` | 核對建構子多載編號 |
| 17 | `Geom_BSplineCurve_1` | 5 | 5 | `TKG3d` | 核對建構子多載編號 |
| 18 | `Geom_BSplineCurve_2` | 1 | 1 | `TKG3d` | 核對建構子多載編號 |
| 19 | `Geom_ConicalSurface_1` | 1 | 1 | `TKG3d` | 穩定 |
| 20 | `Geom_CylindricalSurface_1` | 3 | 3 | `TKG3d` | 穩定 |
| 21 | `Geom_OffsetSurface` | 2 | 1 | `TKG3d` | 穩定 |
| 22 | `gp_Ax1_2` | 7 | 5 | `TKMath` | 穩定 |
| 23 | `gp_Ax2_2` | 9 | 4 | `TKMath` | 穩定 |
| 24 | `gp_Ax2_3` | 4 | 2 | `TKMath` | 穩定 |
| 25 | `gp_Ax3_3` | 2 | 2 | `TKMath` | 穩定 |
| 26 | `gp_Circ_2` | 2 | 2 | `TKMath` | 穩定 |
| 27 | `gp_Dir_4` | 44 | 19 | `TKMath` | 穩定 |
| 28 | `gp_Dir2d_4` | 1 | 1 | `TKMath` | 穩定 |
| 29 | `gp_Elips_2` | 3 | 2 | `TKMath` | 穩定 |
| 30 | `gp_Hypr_2` | 1 | 1 | `TKMath` | 穩定 |
| 31 | `gp_Parab_2` | 1 | 1 | `TKMath` | 穩定 |
| 32 | `gp_Pln_3` | 9 | 8 | `TKMath` | 穩定 |
| 33 | `gp_Pnt_1` | 25 | 14 | `TKMath` | 穩定 |
| 34 | `gp_Pnt_3` | 129 | 43 | `TKMath` | 穩定 |
| 35 | `gp_Pnt2d_3` | 5 | 4 | `TKMath` | 穩定 |
| 36 | `gp_Trsf_1` | 32 | 14 | `TKMath` | 穩定 |
| 37 | `gp_Vec_1` | 37 | 14 | `TKMath` | 穩定 |
| 38 | `gp_Vec_4` | 33 | 13 | `TKMath` | 穩定 |
| 39 | `Handle_Geom2d_Curve_2` | 3 | 3 | `TKG2d` | 穩定（Handle wrapper） |
| 40 | `Handle_Geom_Curve_2` | 16 | 10 | `TKG3d` | 穩定（Handle wrapper） |
| 41 | `Handle_Geom_Surface_2` | 9 | 7 | `TKG3d` | 穩定（Handle wrapper） |
| 42 | `Handle_Message_ProgressIndicator_1` | 44 | 16 | `TKernel` | **【極高風險】** OCCT 7.5+ 移除，必須全面替換為 `Message_ProgressRange` 或 C++ Facade |
| 43 | `TColgp_Array1OfDir_2` | 2 | 1 | `TKMath` | 若網格法線改走 Facade 可考慮移除依賴 |
| 44 | `TColgp_Array1OfPnt_2` | 12 | 11 | `TKMath` | 穩定 |
| 45 | `TColgp_Array1OfPnt2d_2` | 3 | 3 | `TKMath` | 穩定 |
| 46 | `TColStd_Array1OfInteger_2` | 9 | 7 | `TKernel` | 穩定 |
| 47 | `TColStd_Array1OfReal_2` | 10 | 7 | `TKernel` | 穩定 |
| 48 | `TopAbs_Orientation` | 19 | 14 | `TKBRep` | 穩定 |
| 49 | `TopAbs_ShapeEnum` | 287 | 54 | `TKBRep` | 穩定 |
| 50 | `TopAbs_State` | 19 | 7 | `TKBRep` | 穩定 |
| 51 | `TopExp_Explorer_2` | 125 | 50 | `TKBRep` | 穩定 |
| 52 | `TopLoc_Location_1` | 7 | 6 | `TKBRep` | 穩定 |
| 53 | `TopoDS` | 228 | 62 | `TKBRep` | 穩定（`Face_1` / `Edge_1` / `Shell_1` / `Solid_1` / `Wire_1` / `Vertex_1`） |

*(接續拓撲形體建構子與容器類別 — 同屬 `TKBRep`, `TKTopAlgo`)*：

| # | 符號名稱 | 次數 | 檔案數 | 所屬模組 | 7.4 → 7.7+/7.8+ 狀態與遷移說明 |
|---:|---|---:|---:|---|---|
| 54 | `TopoDS_Compound_1` | 16 | 12 | `TKBRep` | 穩定 |
| 55 | `TopoDS_Face` | 15 | 5 | `TKBRep` | 穩定 |
| 56 | `TopoDS_Shape` | 1 | 1 | `TKBRep` | **【中風險】** 確認 Embind 是否產出 `_1` 或無後綴主類 |
| 57 | `TopoDS_Shape_1` | 1 | 1 | `TKBRep` | **【中風險】** [brepReader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/io/brepReader.ts#L37) 已有雙重相容退避 |
| 58 | `TopTools_ListOfShape_1` | 32 | 14 | `TKBRep` | 穩定 |

### 2.2 幾何建構、曲線曲面、特徵建模與量測（`TKGeomBase`, `TKGeomAlgo`, `TKTopAlgo`, `TKPrim`, `TKBO`, `TKBool`, `TKFillet`, `TKOffset`, `TKFeat` — 共 68 項）

| # | 符號名稱 | 次數 | 檔案數 | 所屬模組 | 7.4 → 7.7+/7.8+ 狀態與遷移說明 |
|---:|---|---:|---:|---|---|
| 59 | `BRepBndLib` | 37 | 19 | `TKTopAlgo` | 7.7.1 修復邊多邊形問題；`Add` / `AddOptimal` 維持相容 |
| 60 | `BRepBuilderAPI_Copy_1` | 4 | 2 | `TKTopAlgo` | 穩定 |
| 61 | `BRepBuilderAPI_Copy_2` | 42 | 18 | `TKTopAlgo` | 穩定（建議核對 `.d.ts` `copyGeom`/`copyMesh` 預設簽章與 `ModifiedShape`） |
| 62 | `BRepBuilderAPI_MakeEdge_3` | 25 | 18 | `TKTopAlgo` | **【中風險】** 多載數量極多（35+ 個），升級後務必逐一比對 `_3/_8/_12/_24/_31` |
| 63 | `BRepBuilderAPI_MakeEdge_8` | 2 | 2 | `TKTopAlgo` | **【中風險】** 須逐一比對新 `.d.ts` 編號 |
| 64 | `BRepBuilderAPI_MakeEdge_12` | 2 | 2 | `TKTopAlgo` | **【中風險】** 須逐一比對新 `.d.ts` 編號 |
| 65 | `BRepBuilderAPI_MakeEdge_24` | 16 | 10 | `TKTopAlgo` | **【中風險】** 須逐一比對新 `.d.ts` 編號 |
| 66 | `BRepBuilderAPI_MakeEdge_31` | 3 | 3 | `TKTopAlgo` | **【中風險】** 須逐一比對新 `.d.ts` 編號 |
| 67 | `BRepBuilderAPI_MakeFace_8` | 13 | 8 | `TKTopAlgo` | **【中風險】** `MakeFace` 多載多，須核對新 `.d.ts` 編號 |
| 68 | `BRepBuilderAPI_MakeFace_9` | 9 | 5 | `TKTopAlgo` | **【中風險】** 須核對新 `.d.ts` 編號 |
| 69 | `BRepBuilderAPI_MakeFace_15` | 17 | 14 | `TKTopAlgo` | **【中風險】** 須核對新 `.d.ts` 編號 |
| 70 | `BRepBuilderAPI_MakeFace_16` | 11 | 5 | `TKTopAlgo` | **【中風險】** 須核對新 `.d.ts` 編號 |
| 71 | `BRepBuilderAPI_MakeFace_21` | 5 | 3 | `TKTopAlgo` | **【中風險】** 須核對新 `.d.ts` 編號 |
| 72 | `BRepBuilderAPI_MakeSolid_1` | 2 | 1 | `TKTopAlgo` | 穩定 |
| 73 | `BRepBuilderAPI_MakeSolid_3` | 25 | 15 | `TKTopAlgo` | **【中風險】** 核對 `_3` 編號是否漂移 |
| 74 | `BRepBuilderAPI_MakeVertex` | 17 | 11 | `TKTopAlgo` | 穩定 |
| 75 | `BRepBuilderAPI_MakeWire_1` | 41 | 26 | `TKTopAlgo` | 穩定 |
| 76 | `BRepBuilderAPI_Sewing` | 44 | 19 | `TKTopAlgo` | **【極高風險】** `Perform(ProgressRange)` 在 7.5+ 簽章改變 |
| 77 | `BRepBuilderAPI_Transform_2` | 26 | 14 | `TKTopAlgo` | 7.6.3 修復網格副作用；核對 `_2` 編號 |
| 78 | `BRepBuilderAPI_TransitionMode` | 2 | 2 | `TKTopAlgo` | 列舉型別 |
| 79 | `BRepCheck_Analyzer` | 56 | 27 | `TKTopAlgo` | **【低/中風險】** 7.5+ 增加預設無/單參數多載，確認 `IsValid_1` / `IsValid_2` 編號 |
| 80 | `BRepClass3d_SolidClassifier_2` | 15 | 7 | `TKTopAlgo` | 穩定 |
| 81 | `BRepExtrema_DistShapeShape_2` | 20 | 10 | `TKTopAlgo` | **【低/中風險】** 7.5+ 部分多載改接收 `Message_ProgressRange`，核對 `_2` 編號 |
| 82 | `BRepGProp` | 95 | 36 | `TKTopAlgo` | **【中風險】** 核對 `VolumeProperties_1` 參數預設值與多載編號 |
| 83 | `BRepGProp_Face_2` | 2 | 1 | `TKTopAlgo` | 穩定（僅 `thickSolidPocketAndFlangeFallback.ts` 使用） |
| 84 | `BRepLib` | 43 | 18 | `TKTopAlgo` | 穩定（含 `OrientClosedSolid`、`BuildCurves3d`、`FindSurface`）；可於 7.6+ 直接提供 `BRepLib_ToolTriangulatedShape` |
| 85 | `BRepPrimAPI_MakeBox_2` | 2 | 1 | `TKPrim` | 核對 `_2` 編號 |
| 86 | `BRepPrimAPI_MakeCone_3` | 4 | 1 | `TKPrim` | 核對 `_3` 編號 |
| 87 | `BRepPrimAPI_MakeCylinder_3` | 3 | 1 | `TKPrim` | 核對 `_3` 編號 |
| 88 | `BRepPrimAPI_MakePrism_1` | 13 | 9 | `TKPrim` | 穩定 |
| 89 | `BRepPrimAPI_MakeRevol_1` | 3 | 3 | `TKPrim` | 穩定 |
| 90 | `BRepPrimAPI_MakeRevol_2` | 2 | 2 | `TKPrim` | 穩定 |
| 91 | `BRepAlgoAPI_BuilderAlgo_1` | 4 | 2 | `TKBO` | **【升級受惠】** 7.7+ `Build(ProgressRange)` 與 `SetFuzzyValue` / `SetUseOBB` 可用 |
| 92 | `BRepAlgoAPI_Common_1` | 2 | 2 | `TKBO` | **【升級受惠】** 可啟用 `SetFuzzyValue` / `SetUseOBB` |
| 93 | `BRepAlgoAPI_Common_3` | 2 | 2 | `TKBO` | 建議全面淘汰（目前僅在 `previewOps.ts` 等少量位置殘留） |
| 94 | `BRepAlgoAPI_Cut_1` | 2 | 2 | `TKBO` | **【升級受惠】** |
| 95 | `BRepAlgoAPI_Cut_3` | 1 | 1 | `TKBO` | 同上 |
| 96 | `BRepAlgoAPI_Defeaturing` | 9 | 2 | `TKBO` | 穩定（OCCT 7.3+ 引入，`Perform` / `Build` 注意進度參數） |
| 97 | `BRepAlgoAPI_Fuse_1` | 2 | 2 | `TKBO` | **【升級受惠】** |
| 98 | `BRepAlgoAPI_Fuse_3` | 1 | 1 | `TKBO` | 同上 |
| 99 | `BRepAlgoAPI_Section_3` | 6 | 4 | `TKBO` | 核對 `_3` 編號與無參 `Build()` 是否需 `ProgressRange` |
| 100 | `BRepAlgoAPI_Splitter_1` | 21 | 11 | `TKBO` | 核對 `SetFuzzyValue` 整合潛力 |
| 101 | `BRepFeat_SplitShape_2` | 4 | 2 | `TKFeat` | 穩定 |
| 102 | `BRepFill_TypeOfContact` | 9 | 5 | `TKBool` | 列舉型別 |
| 103 | `BRepFilletAPI_MakeChamfer` | 2 | 2 | `TKFillet` | 穩定（`Add_2`/`Add_3` 核對） |
| 104 | `BRepFilletAPI_MakeFillet` | 10 | 7 | `TKFillet` | 穩定（`Add_2` 核對） |
| 105 | `ChFi3d_FilletShape` | 19 | 7 | `TKFillet` | 列舉型別 |
| 106 | `BRepOffset_Mode` | 5 | 3 | `TKOffset` | 列舉型別 |
| 107 | `BRepOffsetAPI_DraftAngle_2` | 4 | 4 | `TKOffset` | 核對 `_2` 編號 |
| 108 | `BRepOffsetAPI_MakeFilling` | 16 | 7 | `TKOffset` | 穩定 |
| 109 | `BRepOffsetAPI_MakeOffset_2` | 2 | 1 | `TKOffset` | 穩定 |
| 110 | `BRepOffsetAPI_MakeOffsetShape_1` | 10 | 3 | `TKOffset` | 穩定（7.7+ 有部分 Offset bug fix） |
| 111 | `BRepOffsetAPI_MakePipe_1` | 1 | 1 | `TKOffset` | 穩定 |
| 112 | `BRepOffsetAPI_MakePipeShell` | 4 | 4 | `TKOffset` | 穩定 |
| 113 | `BRepOffsetAPI_MakeThickSolid_1` | 2 | 2 | `TKOffset` | **【中風險】** 7.5+ `MakeThickSolidByJoin` 末尾可能新增 `Message_ProgressRange` 預設參數 |
| 114 | `BRepOffsetAPI_ThruSections` | 9 | 5 | `TKOffset` | 穩定 |
| 115 | `BRepProj_Projection_1` | 4 | 2 | `TKBool` | 穩定 |
| 116 | `Extrema_ExtAlgo` | 14 | 8 | `TKGeomBase` | 列舉型別 |
| 117 | `Extrema_ExtFlag` | 14 | 8 | `TKGeomBase` | 列舉型別 |
| 118 | `GC_MakeArcOfCircle_4` | 4 | 4 | `TKGeomBase` | 穩定 |
| 119 | `GC_MakeArcOfEllipse_1` | 2 | 2 | `TKGeomBase` | 穩定 |
| 120 | `GC_MakeArcOfHyperbola_1` | 1 | 1 | `TKGeomBase` | 穩定 |
| 121 | `GC_MakeArcOfParabola_1` | 1 | 1 | `TKGeomBase` | 穩定 |
| 122 | `GeomAPI_PointsToBSpline_2` | 7 | 6 | `TKGeomAlgo` | 核對多載編號 |
| 123 | `GeomFill_BSplineCurves_1` | 11 | 7 | `TKGeomAlgo` | 穩定 |
| 124 | `GeomFill_BSplineCurves_4` | 1 | 1 | `TKGeomAlgo` | 穩定 |
| 125 | `GeomFill_FillingStyle` | 4 | 4 | `TKGeomAlgo` | 列舉型別 |
| 126 | `GProp_GProps_1` | 61 | 36 | `TKMath` | 穩定（搭配 `BRepGProp` 量測體積、面積與質心） |

### 2.3 修復 Healing、網格細分與 STEP 資料交換（`TKShHealing`, `TKMesh`, `TKV3d`, `TKSTEP`, `TKXSBase` — 共 15 項）

| # | 符號名稱 | 次數 | 檔案數 | 所屬模組 | 7.4 → 7.7+/7.8+ 狀態與遷移說明 |
|---:|---|---:|---:|---|---|
| 127 | `BRepMesh_IncrementalMesh_2` | 9 | 6 | `TKMesh` | **【中風險】** 7.5+ `IMeshTools_Parameters` / `Message_ProgressRange` 多載調整，須對齊建構子 |
| 128 | `Poly_Connect_2` | 2 | 1 | `TKMath` | 與 `StdPrs_ToolTriangulatedShape` 配套；若網格法線改走 Facade 可移除 |
| 129 | `StdPrs_ToolTriangulatedShape` | 2 | 1 | `TKV3d` | **【高價值替換項】** 僅 `tesselate.ts` 呼叫 1 次，改用 `BRepLib_ToolTriangulatedShape::ComputeNormals` 即可**砍除整包 `TKV3d` 以大幅瘦身 WASM** |
| 130 | `ShapeAnalysis_Wire_2` | 2 | 1 | `TKShHealing` | 穩定 |
| 131 | `ShapeFix_Face_2` | 2 | 1 | `TKShHealing` | 穩定 |
| 132 | `ShapeFix_FixSmallFace` | 2 | 1 | `TKShHealing` | 穩定（`Perform()` 注意是否吃 `ProgressRange`） |
| 133 | `ShapeFix_Shape_2` | 22 | 11 | `TKShHealing` | **【極高風險】** `Perform(ProgressRange)` 在 7.5+ 簽章改變 |
| 134 | `ShapeFix_ShapeTolerance` | 4 | 2 | `TKShHealing` | 穩定 |
| 135 | `ShapeFix_Wire_2` | 2 | 1 | `TKShHealing` | 穩定 |
| 136 | `ShapeUpgrade_UnifySameDomain_1` | 3 | 2 | `TKShHealing` | 7.6.2 修復網格錯誤輸出；穩定 |
| 137 | `ShapeUpgrade_UnifySameDomain_2` | 3 | 2 | `TKShHealing` | 穩定 |
| 138 | `IFSelect_ReturnStatus` | 3 | 3 | `TKXSBase` | 列舉型別 |
| 139 | `STEPControl_Reader_1` | 1 | 1 | `TKSTEP` | **【中風險】** `TransferRoots(ProgressRange)` 在 7.5+ 簽章變更（雖有預設參數仍需核對 Embind 綁定） |
| 140 | `STEPControl_StepModelType` | 2 | 2 | `TKSTEP` | 列舉型別 |
| 141 | `STEPControl_Writer_1` | 2 | 2 | `TKSTEP` | `Transfer(..., ProgressRange)` 須核對 Embind 綁定 |

> 注：以上 §2.1（58）+ §2.2（68）+ §2.3（15）= **精準 141 個不重複頂層 `oc.*` 符號**，已以自動化掃描腳本交叉驗證零遺漏。

---

## 第 3 節｜目標版本定案與 Custom YAML 裁剪配置草案（15–25 MiB）

### 3.1 版本定案與套件裁剪策略

1. **首階段目標**：以 `donalffons/opencascade.js` Docker 建置框架編譯 **OCCT `7.7.1+` 或 `7.8.x` 單執行緒 Custom Build**，確保 Zero-COOP 降級環境亦可運行且避免第一階段即同時處理 Emscripten `pthreads` WASM 相容變數。
2. **拔除 `TKV3d` 與非必要格式模組**：
   - 全案僅 [tesselate.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/tesselate.ts#L224) 使用 `TKV3d` 中的 `StdPrs_ToolTriangulatedShape.Normal`。
   - OCCT 7.6+ 已將該法線演算法下沉至 `TKTopAlgo` 的 `BRepLib_ToolTriangulatedShape::ComputeNormals`（`#include <BRepLib_ToolTriangulatedShape.hxx>`）。一旦切換至此符號（或透過第 4 節 `FwcKernelFacade` 封裝），即可**從 WASM 中完全剃除 `TKV3d`、`TKOpenGl`、`TKService` 與字體/Shader 資源**。
   - **僅保留工具包**：`TKernel`、`TKMath`、`TKG2d`、`TKG3d`、`TKGeomBase`、`TKBRep`、`TKGeomAlgo`、`TKTopAlgo`、`TKPrim`、`TKBO`、`TKBool`、`TKFillet`、`TKOffset`、`TKFeat`、`TKShHealing`、`TKMesh`、`TKXSBase`、`TKSTEPBase`、`TKSTEPAttr`、`TKSTEP209`、`TKSTEP`、`TKSTL`（如保留 STL 二進位匯出則甚至無需 `TKSTL`）。排除 `TKIGES`（除非後續排入 IGES 匯入）、`TKVRML`、`TKXCAF`、`TKVCAF`、`TKV3d`。

### 3.2 `custom-occt-7.8.yml` 裁剪配置草案

```yaml
# FreeWebCAD Custom OCCT 7.7.1+ / 7.8.x WASM Build Config (Single-Threaded Phase 1)
# 使用方式（於 WSL2 / Docker 獨立建置環境執行）:
# docker run --rm -v "${PWD}:/src" -u "$(id -u):$(id -g)" donalffons/opencascade.js custom-occt-7.8.yml

mainBuild:
  name: opencascade.wasm.js

  # Emscripten 編譯與連結旗標
  emccFlags:
    - -O3
    - -sEXPORT_ES6=1
    - -sUSE_ES6_IMPORT_META=0
    - -sALLOW_MEMORY_GROWTH=1
    - -sINITIAL_MEMORY=67108864        # 64 MB 起步
    - -sMAXIMUM_MEMORY=4294967296      # 上限 4 GB (WASM32 最大定址 2~4GB 視瀏覽器)
    - -sEXPORTED_RUNTIME_METHODS=['FS','HEAPU8','UTF8ToString','_malloc','_free']
    # [關鍵鐵律] 絕對禁止加入 -sDISABLE_EXCEPTION_CATCHING=1，否則 OCCT 內部幾何例外將直接 abort() WASM！
    # 若目標 Emscripten 預設不開例外捕獲，應改明確啟用 -fexceptions（與 Embind RTTI 一致）：
    - -fexceptions

  # 141 個現用符號對應之必要類 + OCCT 7.7+/7.8+ 升級必備符號 + C++ Facade
  bindings:
    # --- 核心版本與進度 ---
    - symbol: Standard_Version
    - symbol: Message_ProgressRange

    # --- 基礎數學 / 幾何 ---
    - symbol: gp_Pnt
    - symbol: gp_Pnt2d
    - symbol: gp_Vec
    - symbol: gp_Dir
    - symbol: gp_Dir2d
    - symbol: gp_Ax1
    - symbol: gp_Ax2
    - symbol: gp_Ax3
    - symbol: gp_Pln
    - symbol: gp_Circ
    - symbol: gp_Elips
    - symbol: gp_Hypr
    - symbol: gp_Parab
    - symbol: gp_Trsf
    - symbol: Bnd_Box
    - symbol: GeomAbs_CurveType
    - symbol: GeomAbs_JoinType
    - symbol: GeomAbs_Shape
    - symbol: GeomAbs_SurfaceType
    - symbol: TColgp_Array1OfPnt
    - symbol: TColgp_Array1OfPnt2d
    - symbol: TColgp_Array1OfDir
    - symbol: TColStd_Array1OfInteger
    - symbol: TColStd_Array1OfReal

    # --- 2D / 3D 解析與 B-Spline 曲線曲面 ---
    - symbol: GC_MakeArcOfCircle
    - symbol: GC_MakeArcOfEllipse
    - symbol: GC_MakeArcOfHyperbola
    - symbol: GC_MakeArcOfParabola
    - symbol: Geom_Curve
    - symbol: Handle_Geom_Curve
    - symbol: Geom_Surface
    - symbol: Handle_Geom_Surface
    - symbol: Geom_BSplineCurve
    - symbol: Geom_ConicalSurface
    - symbol: Geom_CylindricalSurface
    - symbol: Geom_OffsetSurface
    - symbol: Geom2d_Curve
    - symbol: Handle_Geom2d_Curve
    - symbol: Geom2d_BSplineCurve
    - symbol: Geom2d_Line
    - symbol: GeomAPI_PointsToBSpline
    - symbol: GeomFill_BSplineCurves
    - symbol: GeomFill_FillingStyle

    # --- 拓撲與容器 ---
    - symbol: TopAbs_ShapeEnum
    - symbol: TopAbs_Orientation
    - symbol: TopAbs_State
    - symbol: TopLoc_Location
    - symbol: TopoDS
    - symbol: TopoDS_Shape
    - symbol: TopoDS_Vertex
    - symbol: TopoDS_Edge
    - symbol: TopoDS_Wire
    - symbol: TopoDS_Face
    - symbol: TopoDS_Shell
    - symbol: TopoDS_Solid
    - symbol: TopoDS_Compound
    - symbol: TopExp
    - symbol: TopExp_Explorer
    - symbol: TopTools_ListOfShape
    - symbol: TopTools_IndexedMapOfShape   # [新增] 供快速 O(N) 去重索引
    - symbol: BRep_Builder
    - symbol: BRep_Tool
    - symbol: BRepTools
    - symbol: BRepTools_ReShape
    - symbol: BRepAdaptor_Curve
    - symbol: BRepAdaptor_Surface

    # --- 特徵建模 / 基礎建構 / 量測 ---
    - symbol: BRepBuilderAPI_MakeVertex
    - symbol: BRepBuilderAPI_MakeEdge
    - symbol: BRepBuilderAPI_MakeWire
    - symbol: BRepBuilderAPI_MakeFace
    - symbol: BRepBuilderAPI_MakeSolid
    - symbol: BRepBuilderAPI_Copy
    - symbol: BRepBuilderAPI_Transform
    - symbol: BRepBuilderAPI_Sewing
    - symbol: BRepBuilderAPI_TransitionMode
    - symbol: BRepPrimAPI_MakeBox
    - symbol: BRepPrimAPI_MakeCone
    - symbol: BRepPrimAPI_MakeCylinder
    - symbol: BRepPrimAPI_MakePrism
    - symbol: BRepPrimAPI_MakeRevol
    - symbol: BRepCheck_Analyzer
    - symbol: BRepClass3d_SolidClassifier
    - symbol: BRepBndLib
    - symbol: BRepLib
    - symbol: BRepLib_ToolTriangulatedShape # [新增] 取代 TKV3d StdPrs_ToolTriangulatedShape
    - symbol: GProp_GProps
    - symbol: BRepGProp
    - symbol: BRepGProp_Face
    - symbol: BRepExtrema_DistShapeShape
    - symbol: Extrema_ExtAlgo
    - symbol: Extrema_ExtFlag

    # --- Boolean / Fillet / Offset / Loft / Split ---
    - symbol: BOPAlgo_Options               # [新增] 確保 SetFuzzyValue / SetUseOBB / SetRunParallel 完整綁定
    - symbol: BOPAlgo_GlueEnum
    - symbol: BOPAlgo_Operation
    - symbol: BRepAlgoAPI_Algo
    - symbol: BRepAlgoAPI_BooleanOperation
    - symbol: BRepAlgoAPI_BuilderAlgo
    - symbol: BRepAlgoAPI_Fuse
    - symbol: BRepAlgoAPI_Cut
    - symbol: BRepAlgoAPI_Common
    - symbol: BRepAlgoAPI_Section
    - symbol: BRepAlgoAPI_Splitter
    - symbol: BRepAlgoAPI_Defeaturing
    - symbol: BRepFeat_SplitShape
    - symbol: BRepFilletAPI_MakeFillet
    - symbol: BRepFilletAPI_MakeChamfer
    - symbol: ChFi3d_FilletShape
    - symbol: BRepFilletAPI_LocalOperation
    - symbol: BRepOffset_Mode
    - symbol: BRepOffsetAPI_DraftAngle
    - symbol: BRepOffsetAPI_MakeFilling
    - symbol: BRepOffsetAPI_MakeOffset
    - symbol: BRepOffsetAPI_MakeOffsetShape
    - symbol: BRepOffsetAPI_MakePipe
    - symbol: BRepOffsetAPI_MakePipeShell
    - symbol: BRepOffsetAPI_MakeThickSolid
    - symbol: BRepOffsetAPI_ThruSections
    - symbol: BRepProj_Projection
    - symbol: BRepFill_TypeOfContact

    # --- Healing 與 網格 ---
    - symbol: ShapeAnalysis_Wire
    - symbol: ShapeFix_Root
    - symbol: ShapeFix_Shape
    - symbol: ShapeFix_Face
    - symbol: ShapeFix_Wire
    - symbol: ShapeFix_FixSmallFace
    - symbol: ShapeFix_ShapeTolerance
    - symbol: ShapeUpgrade_UnifySameDomain
    - symbol: BRepMesh_IncrementalMesh
    - symbol: Poly_Triangulation
    - symbol: Handle_Poly_Triangulation
    - symbol: Poly_MeshPurpose              # [新增] OCCT 7.6+ Triangulation 第三參數列舉
    - symbol: Poly_Triangle
    - symbol: Poly_Connect

    # --- STEP 資料交換 ---
    - symbol: IFSelect_ReturnStatus
    - symbol: STEPControl_Reader
    - symbol: STEPControl_Writer
    - symbol: STEPControl_StepModelType
    - symbol: XSControl_Reader

    # --- 自訂 C++ Facade ---
    - symbol: FwcBooleanResult
    - symbol: FwcKernelFacade

  # additionalCppCode 請見第 4 節 FwcKernelFacade 實作設計
```

> **注意事項**：部分 `opencascade.js` YAML 解析器以「明確列出所需類別之相關聯 `.hxx` 檔或具體方法」進一步瘦身；實機編譯 POC 時可開啟 symbol dependency 檢查，確認是否多帶入視覺化/OCC Draw 相關相依並將未壓縮體積控制於 **15–25 MiB**（Brotli 壓縮後約 **5–8 MiB**）。

### 3.3 分塊、`manifest.json` 與雙軌 Pthreads 部署規劃

1. **分塊策略**：產出 20 MiB 級 `.wasm` 後，仍沿用現行 `manifest.json`（每塊 ~10–15 MiB 切分為 2 塊）與 Cache Storage，並**務必在 `manifest.json` 填入明確 `"version": "occt-7.8.x-custom-v1"`**，讓 [OCCTLoader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/OCCTLoader.ts#L226-L227) 的 `cacheKey` 自動使舊版 7.4 瀏覽器快取失效。
2. **雙軌 Fallback（階段二可選）**：因 [vite.config.ts](file:///d:/AI%20test/FWC/FreeWebCad/vite.config.ts#L14-L31) 已開啟 `COOP/COEP`，待單執行緒 7.8 WASM 通過全部回歸後，才考慮另編 `occ-mt/`（`-pthread -sUSE_PTHREADS=1 -sPTHREAD_POOL_SIZE=navigator.hardwareConcurrency`），於 `OCCTLoader.ts` 依 `globalThis.crossOriginIsolated === true` 切換載入路徑。

---

## 第 4 節｜輕量 C++ Facade 門面類別設計（`FwcKernelFacade`）

依據 `opencascade.js` Embind 解析規則，`additionalCppCode` 必須封裝為 **C++ `class` / `struct`**（禁止獨立自由函式）。以下設計完全針對 Wave 1–4 暴露的跨界成本與 7.4→7.8 破壞面，將 C++ 側暫存 `BRepAlgoAPI_*`、`Message_ProgressRange`、`TopTools_IndexedMapOfShape` 與 `std::stringstream` 留在 C++ 棧上自動解構：

```cpp
// 置於 YAML 之 additionalCppCode 區塊（OCCT 7.7.1+ / 7.8.x 相容）
#include <string>
#include <sstream>
#include <Standard_Failure.hxx>
#include <Standard_Version.hxx>
#include <Message_ProgressRange.hxx>
#include <BRep_Builder.hxx>
#include <BRepTools.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepLib_ToolTriangulatedShape.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Tool.hxx>
#include <Poly_Triangulation.hxx>
#include <Poly_MeshPurpose.hxx>
#include <ShapeFix_Shape.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>

struct FwcBooleanResult {
  bool ok = false;
  bool isDone = false;
  TopoDS_Shape shape;
  std::string errorMessage;
};

class FwcKernelFacade {
public:
  static std::string OcctVersion() {
    return std::string(OCC_VERSION_COMPLETE);
  }

  /**
   * 1. 安全非破壞 Fuzzy Boolean（一次在 C++ 棧完成 FuzzyValue / OBB / NonDestructive / Simplify）
   *    opKind: 0 = FUSE, 1 = CUT, 2 = COMMON
   */
  static FwcBooleanResult FuzzyBoolean(
    int opKind,
    const TopoDS_Shape& baseShape,
    const TopoDS_Shape& toolShape,
    double fuzzyValue,
    bool useOBB,
    bool nonDestructive,
    bool simplifyResult
  ) {
    FwcBooleanResult out;
    if (baseShape.IsNull() || toolShape.IsNull()) {
      out.errorMessage = "Null input shape";
      return out;
    }
    try {
      BRepAlgoAPI_BooleanOperation* op = nullptr;
      BRepAlgoAPI_Fuse fuseOp;
      BRepAlgoAPI_Cut cutOp;
      BRepAlgoAPI_Common commonOp;

      if (opKind == 0) op = &fuseOp;
      else if (opKind == 1) op = &cutOp;
      else op = &commonOp;

      TopTools_ListOfShape args, tools;
      args.Append(baseShape);
      tools.Append(toolShape);
      op->SetArguments(args);
      op->SetTools(tools);
      op->SetNonDestructive(nonDestructive);
      op->SetCheckInverted(true);
      if (fuzzyValue > 0.0) {
        op->SetFuzzyValue(fuzzyValue);
      }
      op->SetUseOBB(useOBB);

      Message_ProgressRange prog;
      op->Build(prog);
      out.isDone = op->IsDone();
      if (!out.isDone) {
        out.errorMessage = "BRepAlgoAPI::Build IsDone() == false";
        return out;
      }
      if (simplifyResult) {
        op->SimplifyResult(true, true, 1e-4);
      }
      out.shape = op->Shape();
      out.ok = !out.shape.IsNull();
      return out;
    } catch (const Standard_Failure& ex) {
      out.errorMessage = ex.GetMessageString() ? ex.GetMessageString() : "OCCT Standard_Failure";
      return out;
    }
  }

  /**
   * 2. Exact Mesh-Free 安全深/淺隔離複製與就地清網格（7.6+ Clean 帶 force 旗標）
   */
  static TopoDS_Shape CopyWithoutMesh(const TopoDS_Shape& src, bool copyGeom) {
    if (src.IsNull()) return src;
    BRepBuilderAPI_Copy copier(src, copyGeom, Standard_False);
    if (!copier.IsDone()) return TopoDS_Shape();
    TopoDS_Shape copy = copier.Shape();
    if (!copy.IsNull()) {
      BRepTools::Clean(copy, Standard_True);
    }
    return copy;
  }

  /**
   * 3. 收斂 44 處 Message_ProgressRange 樣板：縫合 / ShapeFix 封裝
   */
  static TopoDS_Shape SewShapes(
    const TopTools_ListOfShape& shapes,
    double tolerance,
    bool optionSewFaces
  ) {
    BRepBuilderAPI_Sewing sewer(tolerance, optionSewFaces, true, true, false);
    for (TopTools_ListIteratorOfListOfShape it(shapes); it.More(); it.Next()) {
      sewer.Add(it.Value());
    }
    Message_ProgressRange prog;
    sewer.Perform(prog);
    return sewer.SewedShape();
  }

  static TopoDS_Shape FixShape(const TopoDS_Shape& src, double precision, double maxTol) {
    if (src.IsNull()) return src;
    ShapeFix_Shape sfs(src);
    if (precision > 0.0) sfs.SetPrecision(precision);
    if (maxTol > 0.0) sfs.SetMaxTolerance(maxTol);
    Message_ProgressRange prog;
    sfs.Perform(prog);
    TopoDS_Shape res = sfs.Shape();
    return res.IsNull() ? src : res;
  }

  /**
   * 4. O(N) C++ 原生拓撲去重索引（取代 JS 端 TopExp_Explorer + IsSame 迴圈）
   */
  static TopTools_ListOfShape ExtractIndexedSubShapes(
    const TopoDS_Shape& shape,
    TopAbs_ShapeEnum shapeType
  ) {
    TopTools_ListOfShape out;
    if (shape.IsNull()) return out;
    TopTools_IndexedMapOfShape map;
    TopExp::MapShapes(shape, shapeType, map);
    for (Standard_Integer i = 1; i <= map.Extent(); ++i) {
      out.Append(map.FindKey(i));
    }
    return out;
  }

  /**
   * 5. BRep 記憶體串流序列化（免除 Emscripten MEMFS <= 10-byte 檔名限制與磁碟 IO）
   */
  static std::string WriteBRepToString(const TopoDS_Shape& src) {
    if (src.IsNull()) return std::string();
    std::ostringstream oss(std::ios::binary);
    Message_ProgressRange prog;
    BRepTools::Write(src, oss, Standard_False, Standard_False, TopTools_FormatVersion_CURRENT, prog);
    return oss.str();
  }

  static TopoDS_Shape ReadBRepFromString(const std::string& data) {
    TopoDS_Shape out;
    if (data.empty()) return out;
    std::istringstream iss(data, std::ios::binary);
    BRep_Builder builder;
    Message_ProgressRange prog;
    BRepTools::Read(out, iss, builder, prog);
    return out;
  }
};
```

> **記憶體所有權契約**：即便經過 `FwcKernelFacade`，回傳至 JS 端的 `FwcBooleanResult` 與任何新 `TopoDS_Shape` Wrapper 仍屬 Embind Heap 物件，**TypeScript 端仍必須遵循 `OCCTScope.track()` / `ShapeRegistry` 單一所有權並呼叫 `.delete()`**。

---

## 第 5 節｜`7.4 → 7.7+/7.8+` 破壞性 API 遷移清單

### 5.1 `Handle_Message_ProgressIndicator_1` → `Message_ProgressRange` 全量替換點

OCCT 7.5 移除舊版 `Handle(Message_ProgressIndicator)`，改以值語意 `Message_ProgressRange` 傳入。全專案實測共有 **1 個型別檔（6 處）+ 16 個直接參照程式檔 + 2 個透過 `createProgressIndicator` 匯入檔（合計 18 個實作檔、44 處 `oc.Handle_Message_ProgressIndicator_1`）**：

| # | 檔案路徑 | 行號 / 符號 | 呼叫端 OCCT API | 遷移方式 |
|---:|---|---|---|---|
| 0 | [occ.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/types/occ.ts#L649-L1048) | `L649, L654, L664, L838, L844, L1048` | `BRepBuilderAPI_Sewing`, `ShapeFix_Shape`, `BRepTools.Read_2/Write_2` | 改定義 `Message_ProgressRange` 與選填參數 |
| 1 | [brepReader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/io/brepReader.ts#L47-L53) | `L47–53` | `BRepTools.Read_2` | 優先改走 `FwcKernelFacade.ReadBRepFromString`，保留 `Message_ProgressRange` 相容層 |
| 2 | [stepReader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/io/stepReader.ts#L117-L155) | `L117, L139, L155` | `ShapeFix_Shape_2.Perform`, `BRepBuilderAPI_Sewing.Perform` | 呼叫統一 helper 或 `FwcKernelFacade.FixShape/SewShapes` |
| 3 | [booleanToleranceAndCutHealing.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/booleanOps/booleanToleranceAndCutHealing.ts#L165-L482) | `L165, L283, L481` | `ShapeFix_Shape_2.Perform`, `BRepBuilderAPI_Sewing.Perform` | 同上（注意 Cut Healing 位於共用熱路徑） |
| 4 | [filletEdgeRemapper.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/filletChamfer/filletEdgeRemapper.ts#L80) | `L80` | `ShapeFix_Shape_2.Perform` | 替換為 `createProgressRange(oc, scope)` |
| 5 | [filletShapeHealer.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/filletRecovery/filletShapeHealer.ts#L191-L352) | `L191–196, L215, L352` | 提供 `createProgressIndicator`；`ShapeFix_Shape_2`, `BRepBuilderAPI_Sewing` | **關鍵集中點**：將 `createProgressIndicator` 改版（兼支援 7.4/7.8 雙簽章過渡） |
| 6 | [filletHybridRecovery.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/filletHybridRecovery.ts#L527) | `L45, L527`（透過 `createProgressIndicator`） | `BRepBuilderAPI_Sewing.Perform` | 隨 #5 集中更新 |
| 7 | [filletHybridStageAB.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/filletRecovery/filletHybridStageAB.ts#L120) | `L31, L120`（透過 `createProgressIndicator`） | `BRepBuilderAPI_Sewing.Perform` | 隨 #5 集中更新 |
| 8 | [filletSeamRelocation.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/filletSeamRelocation.ts#L650) | `L650` | `BRepBuilderAPI_Sewing.Perform` | 改用共用 `createProgressRange` |
| 9 | [localizedBooleanFuse.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/localizedBooleanFuse.ts#L920) | `L920` | `BRepBuilderAPI_Sewing.Perform` | 改用共用 `createProgressRange` |
| 10 | [boundarySurfacePipeline.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/loftBoundary/boundarySurfacePipeline.ts#L465) | `L465` | `BRepBuilderAPI_Sewing.Perform` | 改用共用 `createProgressRange` |
| 11 | [guidedLoftPipeline.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/loftBoundary/guidedLoftPipeline.ts#L145-L550) | `L145, L550` | `BRepBuilderAPI_Sewing.Perform`（2 處） | 改用共用 `createProgressRange` |
| 12 | [makeEmbossWrap.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeEmbossWrap.ts#L149-L167) | `L149, L167` | `BRepBuilderAPI_Sewing.Perform` | **注意 `L150` 有硬檢查 `typeof oc.Handle_Message_ProgressIndicator_1 !== 'function'`**，必須改寫 |
| 13 | [makeSurface.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeSurface.ts#L142-L675) | `L142–147, L303, L586, L675` | 內建區域 `createProgressIndicator` + 3 處 `Sewing.Perform` | 改用共用 `createProgressRange` |
| 14 | [makeSurfaceOps.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeSurfaceOps.ts#L415-L499) | `L415, L422, L487, L499` | `BRepBuilderAPI_Sewing.Perform`（2 處） | **注意 `L415` 與 `L487` 有硬檢查並會拋錯**，必須改寫 |
| 15 | [makeThickSolid.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeThickSolid.ts#L203) | `L203` | `BRepBuilderAPI_Sewing.Perform` | 改用共用 `createProgressRange` |
| 16 | [setbackVertexStage5To7.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/setbackFillet/setbackVertexStage5To7.ts#L543-L589) | `L543, L589` | `BRepBuilderAPI_Sewing.Perform`, `ShapeFix_Shape_2.Perform` | 改用共用 `createProgressRange` |
| 17 | [sweepBSplineSection.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/surfaceSweep/sweepBSplineSection.ts#L461) | `L461` | `BRepBuilderAPI_Sewing.Perform` | 改用共用 `createProgressRange` |
| 18 | [sweepG1CornerAndMiter.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/surfaceSweep/sweepG1CornerAndMiter.ts#L221) | `L221` | `BRepBuilderAPI_Sewing.Perform` | 改用共用 `createProgressRange` |

> **安全過渡設計**：可設計統一的 `createProgressArg(oc, scope)`：若存在 `oc.Message_ProgressRange_1` 則建立並追蹤之；否則退回 `oc.Handle_Message_ProgressIndicator_1`。藉此能於過渡期同時支援 7.4 與 7.8 雙建置比較。

### 5.2 高風險 API 簽章變更與多載編號漂移對照表

| 分類 | 現行 7.4 寫法 / 呼叫點 | OCCT 7.7.1+ / 7.8+ 變化 | 專案風險評估與處置建議 |
|---|---|---|---|
| **`StdPrs_ToolTriangulatedShape`** | [tesselate.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/tesselate.ts#L224)（`StdPrs_ToolTriangulatedShape.Normal`） | OCCT 7.6 將 `Normal()` 移轉為 `BRepLib_ToolTriangulatedShape::ComputeNormals` | 改寫為呼叫 `BRepLib_ToolTriangulatedShape.ComputeNormals`（並相容偵測舊名），即可移除 `TKV3d` |
| **`BRep_Tool.Triangulation`** | [tesselate.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/tesselate.ts#L189)、[localizedBooleanFuse.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/localizedBooleanFuse.ts#L249)、[makeSurfaceOps.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeSurfaceOps.ts#L247)、[makeThickSolid.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/makeThickSolid.ts#L120) | 7.6+ 新增第 3 參數 `thePurpose = Poly_MeshPurpose_NONE`；Embind 可能要求明確傳 3 參數或分裂為 `_1`/`_2` | 封裝 `getFaceTriangulation(oc, face, loc)`：依 `Poly_MeshPurpose` 存在性自動擇用 2 參或 3 參版本 |
| **`Poly_Triangulation` 節點存取** | 全專案已使用 `tri.Node(i)` / `tri.Triangle(i)`（實測 `0` 處使用已廢棄的 `Nodes()` / `Triangles()`） | 7.6 廢棄整塊 `Nodes()` / `Triangles()` 回傳陣列參考 | **無需修改**（已安全免疫 7.6 破壞性移除） |
| **`BRepTools.Clean`** | [tesselate.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/operations/tesselate.ts#L86)（已改用 Render Clone；另 `cleanShapeTriangulation` 保留予 `p3Stage3`） | 7.6+ 新增第 2 參數 `theForce = Standard_False`，與無網格時亦清理邊多邊形行為 | 建議封裝 `safeCleanTriangulation(oc, shape)`，存在 2 參版本時明確傳 `true` |
| **`STEPControl_Reader.TransferRoots` / `Writer.Transfer`** | [stepReader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/io/stepReader.ts#L492)、[stepWriter.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/io/stepWriter.ts) | 7.5+ 新增 `Message_ProgressRange` 預設參數 | 依新 `.d.ts` 決定無參直呼或傳入 `createProgressArg` |
| **Embind 多載後綴 `_1` / `_2` / `_3` 漂移** | 高風險類別：`BRepBuilderAPI_MakeEdge_{3,8,12,24,31}`、`BRepBuilderAPI_MakeFace_{8,9,15,16,21}`、`BRepBuilderAPI_MakeSolid_{1,3}`、`BRepPrimAPI_Make*`、`BRepGProp`、`BRepCheck_Analyzer`、`ShapeUpgrade_UnifySameDomain_{1,2}`、`BRepMesh_IncrementalMesh_2`、`BRepOffsetAPI_MakeThickSolid_1` | OCCT 7.5–7.8 增加或刪減某類別重載會導致 Embind 自動序號 `_N` **全數順移** | **嚴禁憑記憶手動推測**：必須在產出 `.d.ts` 後先以自動化腳本對照 141 個現用符號與多載參數簽章表，並在 CI 執行 [symbolProbe.occt.test.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/__tests__/symbolProbe.occt.test.ts) 全數校驗 |
| **`OCCTLoader.ts` ES6 模組與例外橋接** | [OCCTLoader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/OCCTLoader.ts#L377-L500) 預設以 `self.initOpenCascade` IIFE 腳本加載 + JS RTTI 橋接 | 若改用 `-sEXPORT_ES6=1`，需切換 Dynamic ES Module Factory 載入；若 Emscripten 已原生鏈入 `__cxa_can_catch`，則可評估保留/簡化 `installOCCTExceptionBridge` | 依 [OCCTLoader.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/workers/cad/OCCTLoader.ts#L390) 支援 ES6 default export `initOpenCascade({ wasmBinary })`，並新增單獨測試驗證 C++ `Standard_Failure` 可安全 catch |

---

## 第 6 節｜WSL2 / Docker POC 分階段驗證路線圖與回滾策略

待您審閱通過本規格書並核准建立獨立分支（如 `feat/occt-7.8-upgrade`，以 `baseline-wave4-verified` 為起點）後，建議依序執行以下四個階段：

1. **階段 P0（獨立建置環境與產出 `.d.ts`）**：
   - 於 WSL2 內配置 Docker（或 `emsdk` + OCCT 7.7.1+ / 7.8.x 原始碼）並以第 3.2 節 `custom-occt-7.8.yml` + 第 4 節 `FwcKernelFacade` 進行首次編譯。
   - 驗收產出 `.wasm` 原始體積落在 **15–25 MiB**，並匯出完整 TypeScript `.d.ts` 以檢查 `141` 個現用符號多載編號與 `FwcKernelFacade` 綁定。
2. **階段 P1（非破壞性適配層與 18 檔遷移）**：
   - 新增 `createProgressArg`、`getFaceTriangulation` 與 `BRepLib_ToolTriangulatedShape` 雙版本兼容層；於 [occ.ts](file:///d:/AI%20test/FWC/FreeWebCad/src/types/occ.ts) 與上述 18 個實作檔完成 44 處 `Message_ProgressRange` 與多載號同步。
   - 分塊寫入獨立檢驗目錄並更新 `manifest.json` `"version"`，檢查 `OCCTLoader` + `installOCCTExceptionBridge`（含 `Standard_Failure` 故意觸發不崩潰測試）。
3. **階段 P2（全量 Gate 回歸比對）**：
   - 嚴格不放寬任何門檻，依序跑通：
     1. `tsc --noEmit`（0 錯誤）
     2. `vitest run`（`90/90` 檔案、`781/781` 測試）
     3. `vitest --config vitest.occt.config.ts run`（`74/74` 檔案、`347/347` 測試，零 worker timeout）
     4. `vite build`
     5. Playwright `exam-308-2-blade.spec.ts`（精準 24 面）與 `exam-301-1-faucet-handle.spec.ts`（Stage 1–3 + Gate 1/2）。
4. **階段 P3（安全導入 Fuzzy Boolean 與回滾守衛）**：
   - 若 P2 全綠，再將 `FwcKernelFacade.FuzzyBoolean`（例如共面/極細幾何容差退避級聯）與 `.brp` 串流免 MEMFS 逐步導入，並比較 `302-1` / `304-2` / `304-3-3` 耗時與記憶體峰值。
   - **一鍵回滾保證**：任何階段遇不可預期退化，透過 `git checkout baseline-wave4-verified -- FreeWebCad/public/occ FreeWebCad/src` 即可瞬間無損回到 Wave 1–4 驗證通過的 7.4 基線。
