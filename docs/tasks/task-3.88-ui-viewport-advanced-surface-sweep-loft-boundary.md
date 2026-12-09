# Task 3.88: 掃出／放樣／邊界曲面、多導引放樣前端 UI 及雙面法向微染色視埠渲染

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.85（Worker 預覽降載與 TNP 回寫就緒；建議於 Task 3.87 後接續以對齊 `SurfaceRibbon.tsx`、`PropertyManager.tsx`、`FeatureManagerTree.tsx`）
**執行模型建議**：`3.8 High`（純前端 React / Zustand / Three.js 視埠任務，嚴格遵守 `GEMINI.md` 鐵律一：**零 C++ 讀取**）
**設計規格藍本**：[p0-stage4.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage4.md) (Stage 4C)、[p0-stage5.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage5.md) (Stage 5C)

---

## 一、背景與目標（對應 `p0-stage4.md` Stage 4C ＋ `p0-stage5.md` Stage 5C）

Worker 端已於 Task 3.81、3.82、3.85 建立工業級掃出曲面（`SURFACE_SWEEP`）、多導引／首尾相切放樣（`LOFT` 擴充與 `SURFACE_LOFT`）及統一邊界曲面（`SURFACE_BOUNDARY`）。本任務完成曲面 Ribbon、四大屬性面板以及 Three.js 開殼曲面正反面視覺化：

1. **`Surfaces` Ribbon 與特徵樹路由（`SurfaceRibbon.tsx` / `FeatureManagerTree.tsx` / `PropertyManager.tsx`）**：
   - `SurfaceRibbon.tsx` 新增「掃出曲面 (`SURFACE_SWEEP`)」、「放樣曲面 (`SURFACE_LOFT`)」與「邊界曲面 (`SURFACE_BOUNDARY`)」指令按鈕；
   - `FeatureManagerTree.tsx` 納入新曲面特徵圖示、`consumedSurfaceIds` 自動隱藏提示與雙擊重編輯；`PropertyManager.tsx` 掛載新面板。
2. **掃出曲面屬性面板（`surface/SurfaceSweepPropertyManager.tsx` [NEW]）**：
   - 輪廓管理（支援單/多輪廓、`SKETCH` 開放／封閉、`EDGE_CHAIN` 與首尾收斂 `DATUM_POINT`）；
   - 主脊線選取槽（`pathSketchId` / `pathEdgeRefs` / `pathHelixId` / `pathCurveFeatureId`）；
   - 方向模式選單（涵蓋 `STANDARD`、`FRENET`、`FIXED`、`BINORMAL`、`SURFACE_SUPPORT`、`DISCRETE`、`AUXILIARY_SPINE`、`RMF_CUSTOM`）＋支撐面 `supportFaceRef`／輔助脊線槽；
   - 0～2 條引導線選取槽（`guideCurveRefs`）、接觸模式與縮放模式（含 `DUAL_GUIDE_ANISOTROPIC`）、扭轉角、縮放倍率、G0 轉角策略（`TRANSFORMED` / `RIGHT_CORNER` / `ROUND_CORNER`）與即時曲率／自交／品質警告徽章顯示。
3. **多導引／相切放樣面板升級與曲面面板（`LoftPropertyManager.tsx` & `surface/SurfaceLoftPropertyManager.tsx` [NEW] & `surface/SurfaceBoundaryPropertyManager.tsx` [NEW]）**：
   - **`LoftPropertyManager.tsx`**：補齊導引線選取槽（`guideCurves`）、中心脊線槽（`centerlineRef`）、首尾相切約束（`startConstraint` / `endConstraint`，支援 `NONE` / `NORMAL_TO_PROFILE` / `DIRECTION_VECTOR` / `TANGENT_TO_FACE` / `CURVATURE_TO_FACE`）與安全夾限權重滑桿（`[0.6, 2.5]`）及無縫閉環 `seamlessClosed` 開關；
   - **`SurfaceLoftPropertyManager.tsx`**：支援開放／封閉輪廓與首尾 `DATUM_POINT` 截面、多導引線、首尾相切權重滑桿與平滑／直紋選項；
   - **`SurfaceBoundaryPropertyManager.tsx`**：提供 U 向（`direction1Curves`）與 V 向（`direction2Curves`）雙向曲線列表（含逐邊連續性 `C0`/`G1`/`G2`、鄰接支撐面與草圖邊指定切向量）、通過點 `passingPoints`、樣式（`AUTO` / `COONS` / `STRETCH` / `CURVED` / `PLATE_FILL`）、轉實體 `tryFormSolid` 開關，以及角點法向衝突自動降級警告徽章顯示。
4. **Three.js 視埠開殼曲面正反面微染色渲染（`RenderPipeline.ts` / `useMeshSync.ts`）**：
   - 對 `bodyKind === 'SURFACE'` 之開殼網格，實作 `THREE.DoubleSide` 正反面視覺區分（正面維持經典透明青銀，背面呈微偏深藍／暖灰微染色，或透過雙面 shader / 雙層背向渲染），使使用者無需切線框即可直觀辨識 `flipNormal` 翻轉結果；所有新增材質與 Geometry 銷毀時 100% 呼叫 `.dispose()`。

---

## 二、嚴格施工邊界

- **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/`、`refs/` 或任何 `.h`/`.hxx`/`.cpp` 檔案。
- **主執行緒零 WASM 引入**：嚴禁在 UI / Store / Viewport 引入 `opencascade.js` 或 `@salusoft89/planegcs`。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/ui/CommandManager/SurfaceRibbon.tsx` | 修改 | 新增「掃出曲面」、「放樣曲面」、「邊界曲面」按鈕 |
| `FreeWebCad/src/ui/LeftPanel/surface/SurfaceSweepPropertyManager.tsx` | 新增 | `SURFACE_SWEEP` 完整參數、引導線、RMF/扭轉/縮放與警告徽章面板 |
| `FreeWebCad/src/ui/LeftPanel/surface/SurfaceLoftPropertyManager.tsx` | 新增 | `SURFACE_LOFT` 開放/封閉截面、多導引線與相切權重面板 |
| `FreeWebCad/src/ui/LeftPanel/surface/SurfaceBoundaryPropertyManager.tsx` | 新增 | `SURFACE_BOUNDARY` 雙向曲線、`C0`/`G1`/`G2` 連續性、轉實體與角點衝突提示面板 |
| `FreeWebCad/src/ui/LeftPanel/LoftPropertyManager.tsx` | 修改 | 補齊多導引線選取槽、中心脊線、首尾相切約束與權重滑桿 `[0.6, 2.5]` |
| `FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`、`FeatureManagerTree.tsx` | 修改 | 掛載三個曲面屬性面板與特徵樹圖示／`consumedSurfaceIds` 連動 |
| `FreeWebCad/src/viewport/RenderPipeline.ts`、`useMeshSync.ts` | 修改 | 實作開殼曲面 `THREE.DoubleSide` 正反面微染色渲染與 `.dispose()` 清理 |
| `FreeWebCad/src/ui/__tests__/advancedSurfacePropertyManagers.test.tsx` | 新增 | 前端單元測試：驗證三大曲面面板＋`LoftPropertyManager` 權重夾限 `[0.6, 2.5]` 與雙向邊界連續性狀態更新 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試（含 `advancedSurfacePropertyManagers.test.tsx`）100% PASS。
3. **`npm run build`**：`vite build` 正式打包零錯誤。
4. **GPU 資源與隔離檢查**：開殼正反面材質切換與清理 100% 呼叫 `.dispose()`；主執行緒零 WASM import、零 C++ 目錄接觸。
