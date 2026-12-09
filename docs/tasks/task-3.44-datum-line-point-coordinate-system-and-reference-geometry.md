# Task 3.44：參考基準幾何擴充 — 獨立基準軸 (`DatumLine`)、基準點 (`DatumPoint`) 與局部座標系 (`CoordinateSystem`)

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.43 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.44：參考基準幾何擴充 — 獨立基準軸 (`DatumLine`)、基準點 (`DatumPoint`) 與局部座標系 (`CoordinateSystem`)

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：建立除現有基準面 (`DATUM_PLANE`) 之外的三大 3D 工程基準參考幾何——**基準軸 (`DATUM_LINE`)**、**基準點 (`DATUM_POINT`)** 與 **局部座標系 (`COORDINATE_SYSTEM`)**，並全面接通 3D 視埠渲染、射線拾取、PropertyManager 參數面板，以及與旋轉 (`Revolve`/`Groove`)、陣列 (`Pattern`)、拔模 (`Draft`)、放樣 (`Loft`) 的上游參數關聯與 DAG 重算。
2. **精準點讀 C++ 參考庫（僅允許開啟下列 6 個檔案，嚴禁全庫搜尋）**：
   - `FreeCAD-main/src/Mod/PartDesign/App/DatumLine.h` / `.cpp`
   - `FreeCAD-main/src/Mod/PartDesign/App/DatumPoint.h` / `.cpp`
   - `FreeCAD-main/src/Mod/PartDesign/App/DatumCS.h` / `.cpp`
3. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope RAII 管理）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/features.ts` & `FreeWebCad/src/types/tnp.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts` & `dagReferenceResolver.ts` & `dagFingerprint.ts` & `dagFeatureExecutor.ts`
   - `FreeWebCad/src/viewport/DatumPlaneRenderer.ts`
   - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx` & `FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **基準幾何資料契約擴充（`FreeWebCad/src/types/features.ts` & `worker-rpc.ts`）**：
   - 擴充 `FeatureType`：`... | 'DATUM_LINE' | 'DATUM_POINT' | 'COORDINATE_SYSTEM'`，於 `isSolidFeature` 維持將其歸類為非實體之輔助參考幾何（不截斷實體 Tip 指標）。
   - **基準軸 `DatumLineFeature`**：
     - `mode`: `'TWO_POINTS' | 'TWO_PLANES' | 'CYLINDER_AXIS' | 'POINT_NORMAL' | 'EDGE'`
     - 參照欄位：`pointRef1` / `pointRef2`（頂點、`DatumPoint` ID 或世界座標）、`planeRef1` / `planeRef2`（基準面 ID 或平坦面 `TopoSubShapeRef`）、`targetRef`（圓柱/圓錐面或直線邊線 `TopoSubShapeRef`）。
     - 計算結果：`origin: Vector3D`, `direction: Vector3D`, `displayLength?: number`。
   - **基準點 `DatumPointFeature`**：
     - `mode`: `'COORDINATES' | 'CENTER_OF_MASS' | 'ON_CURVE_RATIO' | 'THREE_PLANES' | 'MIDPOINT'`
     - 參照欄位：`coordinates?: Vector3D`（絕對或相對基準座標系偏移）、`targetRef?: TopoSubShapeRef`（面心、圓心、弧心或邊線）、`ratio?: number`（沿邊線/基準軸比例 $t \in [0, 1]$）、`planeRefs?: Array<string | TopoSubShapeRef>`（三平面交點）。
     - 計算結果：`position: Vector3D`。
   - **局部座標系 `CoordinateSystemFeature`**：
     - `mode`: `'ORIGIN_AXES' | 'OFFSET_EULER'`
     - 參照欄位：`originRef`、`xAxisRef`、`zAxisRef`、偏移 `(offsetX, offsetY, offsetZ)` 與尤拉角 `(rotX, rotY, rotZ)`。
     - 計算結果：`placement: Placement`（正交基底原點與 `xDir / yDir / zDir`）。

2. **Worker 幾何求交引擎與 DAG 整合（`src/workers/cad/operations/makeDatum.ts`）**：
   - 新建純函數/OCCT 結合模組 `makeDatum.ts`：
     - **兩平面交線 (`TWO_PLANES`)**：兩法向向量叉積 $\vec{d} = \vec{n}_1 \times \vec{n}_2$（若 $\|\vec{d}\| < 10^{-6}$ 則顯式拋出「兩平面平行不相交」錯誤），以克萊姆/最小範數法解聯立方程 $n_1 \cdot P = d_1, n_2 \cdot P = d_2, (\vec{d}) \cdot P = 0$ 求得直線上定點。
     - **三平面交點 (`THREE_PLANES`)**：計算 $3\times 3$ 行列式 $\det([\vec{n}_1, \vec{n}_2, \vec{n}_3])$，非奇異時求解唯一交點。
     - **圓柱/圓錐面軸心與面質心/邊線比例點**：利用 `OCCTScope` 包裹 `BRepAdaptor_Surface_2`（提取 `GeomAbs_Cylinder` / `GeomAbs_Cone` 之 `Axis()`）、`BRepGProp.SurfaceProperties_1`（計算面質心）與 `BRepAdaptor_Curve_2`（按弧長或參數比例 `FirstParameter() + t * (Last - First)` 取點）。
   - 於 `DAGEngine.ts` 與 `dagFeatureExecutor.ts` 維護 `evaluatedDatumLines`、`evaluatedDatumPoints`、`evaluatedCoordSystems` 三張空間求值表；讓 `REVOLVE` / `GROOVE` / `LINEAR_PATTERN` / `CIRCULAR_PATTERN` / `DRAFT` 可直接消費 `DatumLineFeature.id` 或 `CoordinateSystemFeature.id + ':X/:Y/:Z'` 作為旋轉/陣列/拔模方向參考。
   - 更新 `dagFingerprint.ts` 建立基準軸/點/座標系之上游依賴與指紋雜湊計算。

3. **3D 視埠渲染與射線拾取器（`src/viewport/scene/DatumGeometryRenderer.ts`）**：
   - 依附於 `CADViewport.tsx` 與 `useMeshSync.ts`，並與底部 Status / `HeadsUpViewToolbar` 的顯隱控制（基準軸/基準點/座標系切換）聯動：
     - **基準軸**：繪製雙點劃線 (`THREE.LineDashedMaterial`)，預設金色 `#f59e0b`，選取時高亮藍色 `#38bdf8`。
     - **基準點**：繪製 3D 正交十字星號 (`LineSegments` + 中心小圓點)。
     - **局部座標系**：繪製紅 (`+X`)、綠 (`+Y`)、藍 (`+Z`) 三色正交小軸與原點球，支持隨模型包圍盒自適應縮放尺寸與獨立點擊拾取。

4. **UI 入口與屬性管理面板（`CommandManager.tsx`, `DatumLinePointCSPropertyManager.tsx`）**：
   - 於 `CommandManager.tsx` 的「特徵 (Features)」Ribbon 下將「基準面」升級為「參考幾何 (Reference Geometry)」分割下拉或並列快速按鈕：「基準面」、「基準軸」、「基準點」、「座標系」。
   - 新建 `FreeWebCad/src/ui/LeftPanel/DatumLinePointCSPropertyManager.tsx`，提供頁籤/模式切換、視埠點擊面/邊/頂點自動帶入參照插槽、即時 3D 預覽與確認/取消委派。

5. **自動化測試（`datumGeometry.occt.test.ts`）**：
   - 驗證兩相交基準面產出正確交線、三正交基準面產出精準交點、圓柱側面自動提取中心軸線、`DatumLine` 驅動 `Revolve` 旋轉軸、`OCCTScope` 500 次求值零洩漏。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 DATUM_LINE, DATUM_POINT, COORDINATE_SYSTEM 型別契約
│   └── worker-rpc.ts                                       # [EDIT] 擴充 DAGRecomputeMetadata 回傳求值後之基準幾何姿態
├── workers/
│   ├── cad/
│   │   ├── operations/
│   │   │   └── makeDatum.ts                                # [NEW] 基準軸/點/座標系空間幾何與 OCCT 曲線曲面求值器
│   │   ├── DAGEngine.ts                                    # [EDIT] 維護 evaluatedDatumLines / Points / CoordSystems
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 調度 DATUM_LINE / DATUM_POINT / COORDINATE_SYSTEM
│   │   ├── dagFingerprint.ts                               # [EDIT] 依賴圖與指紋計算支援新基準幾何
│   │   ├── dagReferenceResolver.ts                         # [EDIT] 支援以 DatumLine 與 CoordinateSystem 軸向作為方向/旋轉軸參照
│   │   └── cad.worker.ts                                   # [EDIT] 新增預覽產生支援
│   └── __tests__/
│       └── datumGeometry.occt.test.ts                      # [NEW] 基準軸/點/座標系真實 OCCT WASM 幾何求值與洩漏測試
├── viewport/
│   ├── scene/
│   │   └── DatumGeometryRenderer.ts                        # [NEW] Three.js 基準軸/基準點/局部座標系渲染與射線拾取器
│   ├── CADViewport.tsx                                     # [EDIT] 整合 DatumGeometryRenderer 拾取與懸停高亮
│   ├── HeadsUpViewToolbar.tsx                              # [EDIT] 擴充顯隱控制選項 (基準軸/基準點/座標系)
│   └── hooks/useMeshSync.ts                                # [EDIT] 同步基準幾何渲染資料
└── ui/
    ├── CommandManager/CommandManager.tsx                   # [EDIT] 新增參考幾何按鈕群 (基準軸、基準點、座標系)
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 DATUM_LINE / DATUM_POINT / COORDINATE_SYSTEM
        ├── FeatureManagerTree.tsx                          # [EDIT] 顯示基準軸/點/座標系圖示、顯隱切換與雙擊編輯
        └── DatumLinePointCSPropertyManager.tsx             # [NEW] 基準軸/基準點/局部座標系專屬屬性面板
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過。
- [ ] `npm run test:occt` 通過（含 `datumGeometry.occt.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
