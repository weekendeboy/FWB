# Task 3.79: P0 Stage 2 — 平面蝸線幾何核心（Planar Spiral）與無扭轉掃掠連動

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.78（確保 `src/types/features.ts` 與 `dagFeatureExecutor.ts` 依序演進不衝突）
**執行模型建議**：`Argon`（涉及解析蝸線微分幾何、漸開線 $\theta=0$ 奇異極限處理、Thomas Algorithm Clamped Cubic B-Spline、`Standard_Transient` 三層記憶體管理與 `makeSweep` 法向鎖定）
**設計規格藍本**：[p0-stage2.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage2.md)

---

## 一、背景與目標（對應 P0 Stage 2）

繼 Task 3.53 實作 3D 螺旋曲線（`HELIX`）後，系統尚缺平面內的蝸線曲線（如阿基米德蚊香線、對數螺線、圓漸開線）與無扭轉扁彈簧／平面流道掃掠能力。本任務依 [p0-stage2.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage2.md) 在 CAD Worker 層建立最小閉環（嚴禁觸動 UI、Three.js 視埠、`DAGEngine.ts`、`dagFingerprint.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`）：

1. **契約層擴充**：於 `src/types/features.ts` 新增 `'SPIRAL'`、`SpiralLawType`、`SpiralDirection`、`SpiralHandedness`、`SpiralCurveFeature` 及 `SweepFeature.pathSpiralId`，並更新 `isSolidFeature` 與 `isReferenceCurveFeature`，讓既定 `DAGEngine.ts` 自動輸出 `bodyKind: 'CURVE'` 且絕不污染 `body.tipFeatureId`。
2. **平面蝸線幾何核心（`makeSpiral.ts`）**：
   - 支援阿基米德（`ARCHIMEDEAN`）、對數（`LOGARITHMIC`）、圓漸開線（`INVOLUTE`：$\theta < 10^{-7}$ 採解析極限單位切向量防零導數奇異）三種定律，與 `OUTWARD`/`INWARD`（穿越零半徑強制拋錯防呆）、`CCW`/`CW` 雙向手性；
   - 弦高自適應取樣 + 弦長參數化 Clamped Cubic $C^2$ B-Spline（O(M) Thomas Algorithm）+ `Geom_BSplineCurve_1`（`scope.trackTransient`）+ 超長多圈（$>4$ 圈或 $>180$ 點）自動切段 $C^1$ 連續組裝；
   - 實作 2D 嚴格共面等寬條帶建面器 `makeSpiralStripFace`（`FLAT` 直線封頭 / `ROUND` 半圓弧封頭，並做過寬自交預檢）。
3. **執行器與無扭轉掃掠接線**：`dagFeatureExecutor.ts` 新增 `case 'SPIRAL'`；`makeSweep.ts` 接通 `pathSpiralId` 脊線解析、對未指定 `BINORMAL` 之 `SPIRAL` 掃掠自動升級鎖定 `SetMode_3(spiralFrame.zDir)` 杜絕扭轉，並對多圈阿基米德蝸線執行截面徑向跨距自交預檢。

---

## 二、嚴格施工邊界（依 `p0-stage2.md` 第二節）

- **僅允許修改／新增下列 4 個生產檔案＋1 個 OCCT 測試檔**；嚴禁修改 `DAGEngine.ts`、`dagFingerprint.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts` 或任何 `src/ui/*`、`src/viewport/*` 檔案。
- **嚴禁使用未綁定 API**：無 `Geom_Spiral`、`GeomAPI_Interpolate`、`Geom2dAPI_PointsToBSpline`；嚴禁對 `Geom_ConicalSurface_1` 傳入 $\pi/2$。
- **完整介面與數學考卷**：詳見 [p0-stage2.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage2.md)（Q1–Q5）。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/types/features.ts` | 修改 | 新增 `'SPIRAL'`、`SpiralCurveFeature` 與相關列舉；擴充 `SweepFeature.pathSpiralId`；更新 `FeatureNode`、`isSolidFeature`、`isReferenceCurveFeature` |
| `FreeWebCad/src/workers/cad/operations/makeSpiral.ts` | 新增 | 實作三定律求值、弦高取樣、Thomas $C^2$ B-Spline、1-based 容器封裝、`makeSpiral`、`makeSpiralStripFace`、`sampleSpiralWirePoints` |
| `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` | 修改 | 新增 `case 'SPIRAL'` 寫入 `shapeRegistry` 並支援 `basePlaneOrFaceRef` TNP 修復回報，不觸動 `currentSolid` |
| `FreeWebCad/src/workers/cad/operations/makeSweep.ts` | 修改 | 支援 `pathSpiralId` 脊線解析（含多段 Edge 統計）、自動鎖定 `BINORMAL` (`SetMode_3`) 防扭轉與徑向過寬自交預檢 |
| `FreeWebCad/src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts` | 新增 | 真實 OCCT WASM 數學考卷（Q1 三定律微積分弧長/共面/手性、Q2 8 圈分段 $C^1$ 與內向越界防呆、Q3 條帶面積定理與拉伸、Q4 `CURVE` 隔離＋扁彈簧零扭轉掃掠、Q5 `loadFreshOCCT` 10 輪 `HEAPU8` 零增長） |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試通過。
3. **`npm run test:occt -- src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts`**：Q1～Q5 全數 PASS（且全量 OCCT 測試零回歸）。
4. **`npm run build`**：`vite build` 正式打包零錯誤。
5. **記憶體與隔離檢查**：`Geom_BSplineCurve_1` 100% 經 `scope.trackTransient` 管理，Q5 `HEAPU8.length` 成長量嚴格為 `0`，零 C++ 目錄污染。
