# Task 3.82: P0 Stage 5 — 多路徑導引放樣（Multi-Guide / Tangent Loft）與統一邊界曲面（Boundary Surface）核心

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.81（共用 `src/types/features.ts`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`）
**執行模型建議**：`Argon`（涉及切比雪夫節點三次 Hermite 截面合成、週期／夾持三次殘差場變形、自由曲面高斯—牛頓法向反算、虛擬相切帶狀面 PCurve、雙層 `MakeFilling` WASM 算力守門員與混合基底 5×5 正交守衛）
**設計規格藍本**：[p0-stage5.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage5.md)

---

## 一、背景與目標（對應 P0 Stage 5）

既有 `makeLoft.ts` 僅支援純多截面放樣，而 `SURFACE_FILL` 與 `SURFACE_GEOMFILL` 分離且對純草圖邊線施加 G1 缺少虛擬帶狀面、對 3 邊 Coons 易產生 UV 退化極點毀掉加厚／圓角。本任務依 [p0-stage5.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage5.md) 在 CAD Worker 層建立 **多路徑導引／首尾相切放樣（`LOFT` 擴充 + `SURFACE_LOFT`）** 與 **統一邊界曲面（`SURFACE_BOUNDARY`）** 最小閉環（嚴禁觸動 UI、Three.js 視埠、`DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`makeLoft.ts`、`makeSurface.ts`、`occ.ts`）：

1. **契約層擴充**：於 `src/types/features.ts` 新增 `LoftTangencyType`、`LoftEndConstraint`、`LoftGuideCurveRef` 並向下相容擴充 `LoftFeature`；新增 `'SURFACE_LOFT'`（`SurfaceLoftFeature`）與 `'SURFACE_BOUNDARY'`（`SurfaceBoundaryFeature`），納入 `SurfaceBodyFeature`、`FeatureNode` 與 `isSurfaceFeature()`。
2. **三大前處理與四大引擎路由核心（`makeBoundaryAndGuidedLoft.ts`）**：
   - **切比雪夫節點三次 Hermite 截面合成**：權重安全夾限 `[0.6, 2.5]`（低權重 `[0.4, 0.6)` 自動加密至 13–15 站），對自由曲面支撐面採粗網格＋3–5 步高斯—牛頓法（純 `D1`）反算精確法向；
   - **多導引線穿刺檢核＋三次殘差插值變形**：`BRepExtrema_DistShapeShape_2` 穿刺檢核（$\le 10^{-3}\text{ mm}$）、導引線 0 鎖定接縫與繞向統一、$O(K)$ 循環／夾持三對角殘差場疊加、1 主脊＋1 輔線 `MakePipeShell.SetMode_5` 快速路徑、非平面端蓋 `MakeFilling`＋`Sewing`＋`MakeSolid_3`＋`OrientClosedSolid` 封閉成實體，以及無接縫閉環半環縫合；
   - **統一邊界曲面路由與雙層 WASM 算力守門員**：2/4 邊 C0 走 `GeomFill_BSplineCurves_1()` + `Init_1/3`（非有理 B-Spline＋位元級角點閉合）、3 邊預設走 `MakeFilling`（C0）消除 UV 退化極點、純草圖邊 G1 建構 `ribbonFace`/`ribbonEdge` 虛擬相切帶狀面、角點夾角檢核放寬/自動降級 C0、預覽（`NbPtsOnCur=8, NbIter=1`）與正式提交（峰值 $N \le 540$, `NbIter<=2`, 長寬比 $>3$ 開啟 `Anisotropie`）算力守門員、混合基底 `LoadInitSurface` 前 5×5 `D1` 正交守衛（$|\hat{S}_u \cdot \hat{S}_v| < 0.3$）及事後 G0 貼合檢核（$\le 5\times 10^{-3}\text{ mm}$）。
3. **執行器與指紋接線**：`dagFeatureExecutor.ts` 分流進階 `LOFT`（純多截面保持走既有 `makeLoft` 零回歸）、`SURFACE_LOFT` 與 `SURFACE_BOUNDARY`；`dagFingerprint.ts` 補齊上游依賴圖與完整雜湊。

---

## 二、嚴格施工邊界（依 `p0-stage5.md` 第二節）

- **僅允許修改／新增下列 4 個生產檔案＋1 個 OCCT 測試檔**；嚴禁修改 `DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`makeLoft.ts`、`makeSurface.ts`、`src/types/occ.ts`、`package.json` 或任何 `src/ui/*`、`src/viewport/*` 檔案。
- **嚴禁呼叫未綁定／禁呼 API**：`GeomFill_Gordon`、`Geom_BSplineSurface`、`GeomAPI_PointsToBSplineSurface`、`GeomAPI_Interpolate`、`GeomFill_BSplineCurves_3`、`ThruSections.SetContinuity/SetParType/SetCriteriumWeight`、`MakeFilling.G0Error/G1Error/Set*Param`、`ShapeFix_Wire`、`ShapeAnalysis_Surface`、`BRep_Tool.CurveOnSurface` 等（詳見 `p0-stage5.md` 第一節）。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/features.ts` | 修改 | 新增 `LoftTangencyType`、`LoftEndConstraint`、`LoftGuideCurveRef`、`SurfaceLoftFeature`、`SurfaceBoundaryFeature`；擴充 `LoftFeature`；更新 `SurfaceBodyFeature`、`FeatureNode`、`isSurfaceFeature()` |
| `FreeWebCad/src/workers/cad/operations/makeBoundaryAndGuidedLoft.ts` | 新增 | 實作多導引／相切放樣與統一邊界曲面引擎、切比雪夫 Hermite、殘差插值、高斯—牛頓法向、虛擬帶狀面、角點檢核、算力守門員與非平面端蓋封閉 |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 接通 `LOFT` 進階分流、`case 'SURFACE_LOFT'` 與 `case 'SURFACE_BOUNDARY'`（含 `tryFormSolid` 雙向分流） |
| `FreeWebCad/src/workers/cad/dagFingerprint.ts` | 修改 | 擴充 `LOFT` 並補齊 `SURFACE_LOFT`、`SURFACE_BOUNDARY` 依賴圖與指紋雜湊 |
| `FreeWebCad/src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts` | 新增 | 真實 OCCT WASM 數學考卷（Q1 4 條非共面導引線與脫離防呆、Q2 切比雪夫相切與權重夾限/GN 法向、Q3 雙軌掃掠/無縫閉環/非平面端蓋、Q4 虛擬帶狀面 G1/角點降級/混合基底正交守衛、Q5 3 邊無奇異加厚與 `DAGEngine` 隔離快取、Q6 20 輪 `HEAPU8` 零洩漏） |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts`**：Q1～Q6 全數 PASS（且全量 `makeLoft` / `surfaceCreation` 等 OCCT 測試零回歸）。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：各站點與邊線迴圈皆採獨立內層 `OCCTScope`，`Geom_BSplineCurve_1` 走 `trackTransient`，Q6 `HEAPU8.length` 成長量嚴格為 `0`，零 C++ 目錄污染。
