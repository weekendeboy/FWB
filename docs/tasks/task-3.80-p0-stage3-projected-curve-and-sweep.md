# Task 3.80: P0 Stage 3 — 3D 空間投影曲線（Projected Curve）四模式核心與曲面跟隨掃掠連動

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.79（共用 `src/types/features.ts`、`dagFeatureExecutor.ts` 與 `makeSweep.ts`）
**執行模型建議**：`Argon`（涉及 `BRepProj_Projection_1`、`BRepAlgoAPI_Section_3`、兩階段切向優先無序斷邊鏈接器、純 D1 9×9 Top-3 + 2×2 BFGS-LM 曲面最近點求解、週期接縫展開與內孔二分裁剪）
**設計規格藍本**：[p0-stage3.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage3.md)

---

## 一、背景與目標（對應 P0 Stage 3）

空間投影曲線（Projected Curve）是建立複雜曲面交線、瓶身防滑槽、分模脊線與曲面貼合掃掠的核心基礎。本任務依 [p0-stage3.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage3.md) 在 CAD Worker 層建立四模式 3D 投影曲線與曲面跟隨掃掠最小閉環（嚴禁觸動 UI、Three.js 視埠、`DAGEngine.ts`、`dagFingerprint.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`）：

1. **契約層擴充**：於 `src/types/features.ts` 新增 `'PROJECTED_CURVE'`、`ProjectedCurveMode`、`ProjectionResultFilter`、`ProjectedCurveFeature` 與 `SweepFeature.pathCurveFeatureId`，更新 `FeatureNode`、`isSolidFeature` 與 `isReferenceCurveFeature`（使單線 `TopoDS_Wire` 與斷裂多線 `TopoDS_Compound` 皆自動輸出 `bodyKind: 'CURVE'`）。
2. **四模式 3D 投影曲線引擎（`makeProjectedCurve.ts`）**：
   - 執行期零 `any` 能力偵測 `resolveProjectionApis(oc)`；
   - **模式 A（`SKETCH_ON_FACE`）**：`BRepProj_Projection_1` + 有界基準面 `buildPlaneEnvelopeFace` + 雙向穿透與 `CLOSEST_TO_SOURCE` / `FIRST_HIT_ALONG_DIR` / `BOTH_DIRECTIONS_ALL` 濾波 + 首尾方向對齊；
   - **模式 B（`SKETCH_ON_SKETCH`）**：雙草圖拉伸法向平行防呆 + 動態跨距 `MakePrism_1(..., true, true)` + `BRepAlgoAPI_Section_3`（`ComputePCurveOn1/2` + `Approximation(true)`）+ `BRepLib.BuildCurve3d` + 兩階段切向優先斷邊鏈接器 `chainEdgesToWires`（嚴格處理 `TopAbs_REVERSED`）；
   - **模式 C（`NORMAL_TO_FACE`）**：繞開缺失的 `BRepOffsetAPI_NormalProjection` / `GeomAPI_ProjectPointOnSurf` / `D2` / `IsUPeriodic`，以純 TS 9×9 Top-3 + 2×2 BFGS-LM（純 `D1`）求解 + 週期接縫自動偵測展開 + `BRepExtrema_DistShapeShape_2` 內孔裁剪偵測與 8–10 次二分邊界逼近 + Clamped Cubic $C^2$ B-Spline 分段組裝；
   - **模式 D（`CONICAL_TO_FACE`）**：錐頂重合防呆 + `gp_Trsf_1.SetScale_1` 延伸 + `ThruSections(false, true, 1e-4)` 直紋錐面求交 + 正向射線分支過濾；
   - **下游輔助脊線**：`buildSurfaceNormalAuxSpineWire` 沿目標面法向偏移建構輔線供 `SetMode_5` 鎖定 Darboux 架構（絕不對無 PCurve 曲線盲呼 `SetMode_4`）。
3. **執行器與掃掠接線**：`dagFeatureExecutor.ts` 新增 `case 'PROJECTED_CURVE'` 與傳遞 `evaluatedDatumPoints`；`makeSweep.ts` 支援 `pathCurveFeatureId`（含從 Compound 挑選最近 Wire）與 `AUXILIARY_SPINE` 曲面法向跟隨 `SetMode_5`。

---

## 二、嚴格施工邊界（依 `p0-stage3.md` 第二節）

- **僅允許修改／新增下列 4 個生產檔案＋1 個 OCCT 測試檔**；嚴禁修改 `DAGEngine.ts`、`dagFingerprint.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts` 或任何 `src/ui/*`、`src/viewport/*` 檔案。
- **嚴禁呼叫未綁定 API**：見 [p0-stage3.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage3.md) 第一節禁呼清單（`GeomProjLib`、`BRepOffsetAPI_NormalProjection`、`BRepProj_Projection_2`、`GeomAPI_ProjectPointOnSurf`、`BRepClass_FaceClassifier`、`ShapeAnalysis_FreeBounds`、`ShapeFix_Wire`、`BRepTools_WireExplorer`、`BRepAdaptor_Surface.D2`、`IsUPeriodic` 等）。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/features.ts` | 修改 | 新增 `'PROJECTED_CURVE'`、`ProjectedCurveMode`、`ProjectionResultFilter`、`ProjectedCurveFeature`；擴充 `SweepFeature.pathCurveFeatureId`；更新 `FeatureNode`、`isSolidFeature`、`isReferenceCurveFeature` |
| `FreeWebCad/src/workers/cad/operations/makeProjectedCurve.ts` | 新增 | 實作 `resolveProjectionApis`、`projectPointOntoSurfaceBFGSLM`、3D/2D Cubic B-Spline 求解、`chainEdgesToWires`、`buildSurfaceNormalAuxSpineWire`、`sampleProjectedCurvePoints`、`makeProjectedCurve` 四模式 |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 新增 `case 'PROJECTED_CURVE'`（回報 `repairedTargetFaces`，絕不觸動 `currentSolid`）；`case 'SWEEP'` 傳遞 `evaluatedDatumPoints` |
| `FreeWebCad/src/workers/cad/operations/makeSweep.ts` | 修改 | 擴充 `MakeSweepParams.evaluatedDatumPoints`、支援 `pathCurveFeatureId`（含 Compound 選線）與 `SetMode_5` 曲面法向跟隨掃掠 |
| `FreeWebCad/src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts` | 新增 | 真實 OCCT WASM 數學考卷（Q1 平行投影圓柱/平面/防呆、Q2 雙草圖 3D 橢圓交線與平行防呆、Q3 法向投影跨接縫/BFGS-LM/內孔斷開、Q4 錐形透視 3x 放大、Q5 `CURVE` 隔離＋`SetMode_5` 無扭轉掃掠與 10 輪 `HEAPU8` 零洩漏） |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts`**：Q1～Q5 全數 PASS（且全量 OCCT 測試零回歸）。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：逐點迴圈內層 100% 包入獨立 `OCCTScope`、`Geom_BSplineCurve_1` 走 `trackTransient`，Q5 `HEAPU8.length` 成長量嚴格為 `0`，零 C++ 目錄污染。
