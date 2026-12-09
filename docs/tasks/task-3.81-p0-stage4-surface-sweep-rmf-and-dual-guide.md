# Task 3.81: P0 Stage 4 — 掃出曲面（Swept Surface）四路徑核心、RMF 框架與雙引導線非等向縮放

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.80（共用 `src/types/features.ts`、`dagFeatureExecutor.ts`，並可消費 `SPIRAL`/`PROJECTED_CURVE` 作為脊線或引導線）
**執行模型建議**：`Argon`（涉及 Double-Reflection RMF + Holonomy 補償、四步 `gp_Trsf_1` 剛體鏈、牛頓—二分法平面求交、2-Rail 非等向重建、G0 尖角圓角/斜接、`ThruSections(false)` 開殼控制與三層 WASM 記憶體管理）
**設計規格藍本**：[p0-stage4.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage4.md)

---

## 一、背景與目標（對應 P0 Stage 4）

既有 `SURFACE_EXTRUDE` 與 `SURFACE_REVOLVE` 無法滿足沿任意 3D 脊線、貼合支撐曲面法向、具扭轉／縮放或雙導引線變寬的自由開殼曲面建模需求。本任務依 [p0-stage4.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage4.md) 在 CAD Worker 層建立工業級 **掃出曲面（`SURFACE_SWEEP`）** 最小閉環（嚴禁觸動 UI、Three.js 視埠、`DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`occ.ts`）：

1. **契約層擴充**：於 `src/types/features.ts` 新增 `'SURFACE_SWEEP'`、`SurfaceSweepOrientationMode`、`SurfaceSweepGuideContactMode`、`SurfaceSweepScalingMode`、`SurfaceSweepProfileRef`、`SurfaceSweepGuideRef`、`SurfaceSweepFeature`，納入 `SurfaceBodyFeature`、`FeatureNode` 與 `isSurfaceFeature()`（自動分流為 `bodyKind: 'SURFACE'`，絕不覆寫 `body.tipFeatureId`）。
2. **掃出曲面四路徑核心（`makeSurfaceSweep.ts`）**：
   - 執行期零 `any` 能力探針 `resolveSurfaceSweepRuntimeApis(oc)`；
   - **路徑 1（`PIPE_SHELL_NATIVE`）**：單輪廓無扭轉／縮放／導引線之 G1 脊線直通 `BRepOffsetAPI_MakePipeShell`（**嚴禁呼叫 `MakeSolid()`**），含 `autoAlignProfile` 起點剛體對齊；
   - **路徑 2（`SURFACE_SUPPORT`）**：以 `BRepAdaptor_Surface_2.D1` 提取 Darboux 曲面法向輔助脊線鎖定方向；
   - **路徑 3（`SINGLE_GUIDE_NATIVE`）**：執行期檢查 `BRepFill_Contact` / `BRepFill_ContactOnBorder` 並接通 `SetMode_5`，缺失時自動降級路徑 4；
   - **路徑 4（`RMF_THRU_SECTIONS`）**：純 TS Double-Reflection RMF（Wang et al. 2008）+ 閉環 Holonomy 均勻補償 + 四步 `gp_Trsf_1` 剛體鏈 + 保底牛頓—二分導引線法平面求交 + 2-Rail 單軸非等向拱高不變重建 + `ThruSections(false, false, tol)`（`CheckCompatibility(false)` + `SetMaxDegree(5)`，超 4 圈扭轉自動分段縫合）；
   - **品質與防呆守衛**：非流形分岔脊線檢查（`orderEdgesIntoSingleSpine`）、G0 尖角強化（`ROUND_CORNER` 微圓角 / `RIGHT_CORNER` 雙側 `ExtendFace` + `Splitter_1` 斜接）、內凹曲率預檢（$1 - \kappa \cdot d_{\text{in}} \le 0.05$）、非鄰接面自交偵測與 `Sewing` + `ShapeFix_Shape_2` 修復。
3. **執行器與指紋接線**：`dagFeatureExecutor.ts`（`executeSurfaceFeatureShape` 多型態輪廓/脊線/支撐面/引導線解析與 `supportFaceRef` TNP 修復）與 `dagFingerprint.ts`（`case 'SURFACE_SWEEP'` 依賴圖與完整欄位雜湊）。

---

## 二、嚴格施工邊界（依 `p0-stage4.md` 第二節）

- **僅允許修改／新增下列 4 個生產檔案＋1 個 OCCT 測試檔**；嚴禁修改 `DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`src/types/occ.ts`、`package.json` 或任何 `src/ui/*`、`src/viewport/*` 檔案。
- **嚴禁呼叫未綁定／禁呼 API**：嚴禁呼叫 `MakePipeShell.MakeSolid()`、`SetLaw`、`Add_2`、`SetMaxDegree`（PipeShell）、`gp_GTrsf`、`gp_Trsf.SetDisplacement`、`BRepMesh_IncrementalMesh_2(..., true)` 等（詳見 `p0-stage4.md` 第一節清單）。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/features.ts` | 修改 | 新增 `'SURFACE_SWEEP'`、`SurfaceSweepFeature` 與相關列舉／參照型別；納入 `SurfaceBodyFeature`、`FeatureNode`、`isSurfaceFeature()` |
| `FreeWebCad/src/workers/cad/operations/makeSurfaceSweep.ts` | 新增 | 實作四路徑分流器、Double-Reflection RMF、四步 `gp_Trsf_1` 鏈、牛頓—二分求交、2-Rail 非等向重建、G0 尖角強化、曲率自交預檢、品質檢查與 Sewing 修復 |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 於 `executeFeature` 與 `executeSurfaceFeatureShape` 掛接 `'SURFACE_SWEEP'` 多型態輪廓／脊線／支撐面／引導線解析與 `makeSurfaceSweep` |
| `FreeWebCad/src/workers/cad/dagFingerprint.ts` | 修改 | 補齊 `buildDependencyGraph` 與 `computeFingerprint` 之 `case 'SURFACE_SWEEP'` |
| `FreeWebCad/src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts` | 新增 | 真實 OCCT WASM 數學考卷（Q1 Pappus 開管與遠端自動對齊、Q2 S 曲線 RMF 無翻轉 + 3D 閉環 Holonomy + 扭轉縮放、Q3 雙導引線非等向拱高不變、Q4 尖角圓角/斜接與曲率/分岔攔截、Q5 `DAGEngine` 加厚閉環與 `consumedSurfaceIds`、Q6 20 輪 `HEAPU8` 零洩漏） |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts`**：Q1～Q6 全數 PASS（且全量 OCCT 測試零回歸）。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：`solidCount === 0`、每站迴圈皆使用獨立內層 `OCCTScope`，Q6 `HEAPU8.length` 成長量嚴格為 `0`，零 C++ 目錄污染。
