# Task 3.87: 平面蝸線、3D 空間投影曲線（含 Scribe 刻劃線）與掃掠路徑前端 UI 閉環

**狀態**：已完成 (`[x]`)
**依賴**：Task 3.85（指紋依賴圖、TNP 回寫與線框即時預覽就緒；建議於 Task 3.86 後接續以避免共用檔案衝突）
**執行模型建議**：`3.8 High`（純前端 React / Zustand / Three.js 視埠任務，嚴格遵守 `GEMINI.md` 鐵律一：**零 C++ 讀取**）
**設計規格藍本**：[p0-stage2.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage2.md) (Stage 4)、[p0-stage3.md](file:///d:/AI%20test/FWC/docs/tasks/p0-stage3.md) (Stage 4)

---

## 一、背景與目標（對應 `p0-stage2.md` Stage 4 ＋ `p0-stage3.md` Stage 4）

Worker 端已於 Task 3.79、3.80、3.85 完成平面蝸線（`SPIRAL`）、四模式 3D 空間投影曲線（`PROJECTED_CURVE`）及與 `SWEEP` 的無扭轉／Darboux 曲面法向跟隨連動。本任務在純前端 UI 與 Three.js 視埠補齊建立、編輯、路徑選取與刻劃線操作閉環：

1. **Ribbon 指令入口與特徵樹整合（`CommandManager.tsx` / `SurfaceRibbon.tsx` / `FeatureManagerTree.tsx` / `PropertyManager.tsx`）**：
   - 於特徵／曲線工具區新增「平面蝸線 (`SPIRAL`)」、「投影曲線 (`PROJECTED_CURVE`)」按鈕；
   - 於曲面／分模工具區新增「分模線 / 刻劃線（Scribe）」快捷入口：引導選取目標面＋投影曲線（或草圖），透過既定 `SPLIT_BODY` / `BRepAlgoAPI_Splitter_1` 機制（或組合「投影曲線 → 分割面」工作流）於實體表面刻劃出分模邊界線；
   - `FeatureManagerTree.tsx` 補齊 `SPIRAL` 與 `PROJECTED_CURVE` 專屬曲線圖示、`CURVE` 顯隱控制、錯誤狀態標記與雙擊編輯回填；`PropertyManager.tsx` 註冊兩個新面板。
2. **平面蝸線屬性面板（`SpiralPropertyManager.tsx` [NEW]）**：
   - 支援定律切換：`ARCHIMEDEAN`（阿基米德）、`LOGARITHMIC`（對數）、`INVOLUTE`（圓漸開線）；
   - 支援基準面／實體平坦面選取槽（`basePlaneOrFaceRef`）、圓心偏移 `{ u, v }`、起始半徑 `startRadius`、螺距 `pitch` / 增長率 `growthRate`（依定律動態顯隱與校驗）、圈數 `revolutions`、起始角 `startAngleDeg`、展開／收斂方向（`OUTWARD` / `INWARD`）、手性（`CCW` / `CW`）與法向反轉 `isReversed`，搭配即時黃色預覽（`useFeaturePreview`）。
3. **3D 空間投影曲線屬性面板（`ProjectedCurvePropertyManager.tsx` [NEW]）**：
   - 四模式切換：`SKETCH_ON_FACE`（草圖/邊線投向面）、`SKETCH_ON_SKETCH`（雙草圖交線）、`NORMAL_TO_FACE`（曲面法向正交投影）、`CONICAL_TO_FACE`（錐形透視投影）；
   - 依模式動態呈現來源槽（`sourceSketchId` / `sourceCurveFeatureId` / `sourceEdgeRefs`）、第二草圖與拉伸方向覆寫（模式 B）、目標面／基準面（`targetFaces` / `targetPlaneId`）、方向參照／自訂向量／反轉／雙向／結果濾波（`CLOSEST_TO_SOURCE` / `FIRST_HIT_ALONG_DIR` / `BOTH_DIRECTIONS_ALL`）、錐頂基準點或座標（模式 D）、近似容差與分段開關（模式 C）。
4. **掃掠面板擴充與視埠線框拾取高亮（`SweepPropertyManager.tsx` / 視埠 `CURVE` 互動）**：
   - `SweepPropertyManager.tsx` 的路徑選取器支援點選或下拉選擇 `SPIRAL`（`pathSpiralId`）與 `PROJECTED_CURVE`（`pathCurveFeatureId`），選取投影曲線時提供「沿目標曲面法向跟隨（自動鎖定 `AUXILIARY_SPINE`）」開關，選取平面蝸線時提示預設無扭轉 `BINORMAL` 鎖定；
   - `SelectionRaycaster.ts` / `CADViewport.tsx` / `RenderPipeline.ts` 確保 `bodyKind === 'CURVE'` 之獨立 `SPIRAL` / `PROJECTED_CURVE` 線框可被滑鼠懸停高亮、點選作為 `SWEEP` 路徑或 `PROJECTED_CURVE` 來源曲線，且預覽與銷毀 100% 釋放 Three.js GPU 資源。

---

## 二、嚴格施工邊界

- **零 C++ 讀取**：嚴禁開啟或搜尋 `FreeCAD-main/`、`refs/` 或任何 `.h`/`.hxx`/`.cpp` 檔案。
- **主執行緒零 WASM 引入**：嚴禁在 UI / Store / Viewport 引入 `opencascade.js` 或 `@salusoft89/planegcs`。

---

## 三、影響檔案清單

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :---: | :--- |
| `FreeWebCad/src/ui/CommandManager/CommandManager.tsx`（及 `SurfaceRibbon.tsx`） | 修改 | 新增「平面蝸線」、「投影曲線」與「刻劃線（Scribe）」指令按鈕 |
| `FreeWebCad/src/ui/LeftPanel/SpiralPropertyManager.tsx` | 新增 | `SPIRAL` 屬性編輯面板（三定律、參數防呆與即時預覽） |
| `FreeWebCad/src/ui/LeftPanel/ProjectedCurvePropertyManager.tsx` | 新增 | `PROJECTED_CURVE` 四模式屬性編輯面板（動態欄位與即時預覽） |
| `FreeWebCad/src/ui/LeftPanel/SweepPropertyManager.tsx` | 修改 | 擴充選取 `pathSpiralId` / `pathCurveFeatureId` 與「沿曲面法向跟隨 (`AUXILIARY_SPINE`)」選項 |
| `FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`、`FeatureManagerTree.tsx` | 修改 | 註冊面板路由、補齊 `SPIRAL` / `PROJECTED_CURVE` 特徵樹圖示與顯隱／編輯互動 |
| `FreeWebCad/src/viewport/SelectionRaycaster.ts`、`CADViewport.tsx`、`RenderPipeline.ts` | 修改 | 支援 `CURVE` 線框滑鼠懸停高亮與拾取為路徑／來源曲線 |
| `FreeWebCad/src/ui/__tests__/spiralAndProjectedCurveUi.test.tsx` | 新增 | 前端單元測試：驗證 `SpiralPropertyManager` / `ProjectedCurvePropertyManager` 表單切換、`SweepPropertyManager` 路徑互斥與法向跟隨連動 |

---

## 四、驗收基準與自我檢查閘門 (`GEMINI.md` 鐵律五)

1. **`npx tsc --noEmit`**：零型別錯誤（零 `any`）。
2. **`npx vitest run --pool=forks --no-file-parallelism`**：全量純單元測試（含 `spiralAndProjectedCurveUi.test.tsx`）100% PASS。
3. **`npm run build`**：`vite build` 正式打包零錯誤。
4. **GPU 資源與隔離檢查**：線框預覽與高亮材質／Geometry 100% `.dispose()`；主執行緒零 WASM import、零 C++ 目錄接觸。
