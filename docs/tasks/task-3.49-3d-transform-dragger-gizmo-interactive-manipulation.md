# Task 3.49：3D 互動變換拖曳手柄 (`TransformDragger` / 3D Triad Gizmo) — 視埠三軸平移與旋轉圓環操控器

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.44, Task 3.48 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.49：3D 互動變換拖曳手柄 (`TransformDragger` / 3D Triad Gizmo) — 視埠三軸平移與旋轉圓環操控器

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：於 3D 視埠打造純 Three.js 零外部依賴的工業級 3D 三軸互動變換拖曳手柄（3D Triad Transform Dragger / Gizmo），對應 FreeCAD `SoTransformDragger` / `Gizmo` / `TaskTransform` 與 SolidWorks 3D Triad 操控器，支援三軸平移箭頭 (X/Y/Z)、三平面拖曳方片 (XY/YZ/XZ) 與三軸旋轉圓環，直接操控獨立實體空間位置、參數化深度/基準面偏移以及組裝體零組件預定位。
2. **精準點讀 C++ 參考庫（僅允許開啟下列 6 個檔案，嚴禁全庫搜尋）**：
   - `FreeCAD-main/src/Gui/Inventor/Draggers/SoTransformDragger.h` / `.cpp`
   - `FreeCAD-main/src/Gui/Inventor/Draggers/Gizmo.h` / `.cpp`
   - `FreeCAD-main/src/Gui/TaskTransform.h` / `.cpp`
3. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律、Three.js GPU 資源釋放規範與雙執行緒隔離）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 5.4 節 `disposeThreeMesh` 資源回收規範）
   - `FreeWebCad/src/types/features.ts` & `FreeWebCad/src/types/math.ts` & `FreeWebCad/src/types/assembly.ts`
   - `FreeWebCad/src/viewport/CADViewport.tsx` & `ViewportController.ts` & `hooks/useMeshSync.ts`
   - `FreeWebCad/src/workers/cad/operations/makeTransform.ts` & `dagFeatureExecutor.ts`

---

#### 【核心問題與技術目標】

1. **Three.js 3D Triad Gizmo 核心引擎（`FreeWebCad/src/viewport/scene/TransformDraggerGizmo.ts`）**：
   - **視覺構件設計（完全自繪 Three.js 幾何並嚴格釋放資源）**：
     - **三軸平移箭頭**：+X（紅 `#ef4444`）、+Y（綠 `#22c55e`）、+Z（藍 `#3b82f6`），由 `CylinderGeometry` 軸桿與 `ConeGeometry` 箭頭組成；配設獨立隱藏寬容度碰撞管 (`MeshBasicMaterial visible: false`) 以提升滑鼠細箭頭拾取準確率。
     - **三平面雙軸平移滑塊**：XY / YZ / XZ 象限半透明色塊 (`PlaneGeometry`)，供滑鼠沿雙軸平面自由平行拖曳。
     - **三軸旋轉圓環**：分別垂直於 X / Y / Z 軸之彩色圓弧圓環 (`TorusGeometry`)，顯示角度刻度弧。
   - **固定螢幕像素自適應縮放**：
     - 每幀 `updateScale(camera)` 依據攝影機至 Gizmo 原點之投影距離（正交相機依 `top - bottom`；透視相機依 `distance * Math.tan(fov / 2)`）動態縮放 Gizmo Scale，確保無論鏡頭縮放遠近，操作手把始終佔據約 `90~110px` 清楚可點大小。
   - **精準射線投影與步進吸附數學演算法**：
     - **單軸平移**：將前後兩幀滑鼠 NDC 射線對拖曳軸線 $\vec{u}$ 計算最近點連線參數 $t$，求得精確位移差 $\Delta d = t_{\text{cur}} - t_{\text{start}}$。
     - **雙軸平面平移**：將射線求交於固定操作平面（如法向為 Z 之 XY 平面），求得 $(\Delta x, \Delta y)$。
     - **繞軸旋轉**：射線求交於通過原點、法向為旋轉軸 $\vec{u}$ 之平面，計算起始向量與當前向量之間的有號夾角 $\Delta \theta = \text{atan2}((\vec{v}_0 \times \vec{v}_1)\cdot \vec{u}, \vec{v}_0 \cdot \vec{v}_1)$。
     - **工程步進吸附 (Snapping)**：平移預設對齊 `1 mm`（按住 `Shift` 時切換為 `5 mm`，按住 `Alt` 時關閉吸附進入 `0.01 mm` 微調）；旋轉預設對齊 `5°`（按住 `Shift` 為 `15°`）。
   - **與相機軌道鎖定互斥**：當滑鼠在 Gizmo 軸線上觸發 `pointerdown` 時，暫停 `ViewportController` 左鍵選區/框選事件並在 HUD 上即時呈現浮動數值標尺（例如 `ΔX = +15.0 mm` 或 `ΔRz = -45.0°`）。
   - **GPU 顯存零洩漏**：`dispose()` 遍歷釋放所有 Gizmo `BufferGeometry` 與 `Material`。

2. **3D 實體移動/複製變換特徵 (`MOVE_BODY`) 與局部座標對齊（`types/features.ts`, `cad/dagFeatureExecutor.ts`, `TransformBodyPropertyManager.tsx`）**：
   - 新增特徵類型 `'MOVE_BODY'` (`MoveCopyBodyFeature`)：
     - 參數：`sourceFeatureIds?: string[]`（指定獨立本體或全體）、`translation: Vector3D`、rotationEulerDeg?: Vector3D`（繞支點 `pivot: Vector3D` 依 XYZ 歐拉角或四元數旋轉）、`copyBody?: boolean`（移動原實體或複製新獨立本體 `TopoDS_Compound`）。
   - Worker 運算 (`operations/makeTransform.ts`)：利用 `gp_Trsf` 依序組合旋轉四元數/軸角 (`SetRotation_1`) 與平移 (`SetTranslation_1`)，透過 `BRepBuilderAPI_Transform_2` 完成幾何移動或複製，全面納入 `OCCTScope`。
   - **即時互動雙向同步**：拖曳 `TransformDraggerGizmo` 時，主執行緒以 60 FPS 即時預覽矩陣變換 Three.js `Object3D.position / quaternion`（零卡頓），滑鼠釋放 `pointerup` 後自動將累積之 `(Δx, Δy, Δz, rx, ry, rz)` 寫入 `TransformBodyPropertyManager` 狀態並觸發 Preview/Recompute。

3. **多場景整合：參數化拖曳手柄 & 組裝預定位**：
   - 在 `CADViewport.tsx` 整合 `TransformDraggerGizmo` 實例：
     1. 當開啟 **`MOVE_BODY`** 面板時自動於目標本體包圍盒質心顯示完整 6-DOF 三軸平移 + 旋轉 Gizmo。
     2. 當開啟 **`DATUM_PLANE`**（`OFFSET` 模式）或 **`PAD` / `POCKET`** 面板時，支援顯示單軸法向拖曳箭頭手柄，拖曳箭頭即可視覺化拉動草圖偏移距離或伸長深度！
     3. 在 `Assembly` 組裝模式下點擊實例，可啟用自由拖曳 Gizmo 進行配合前預擺位（更新 `useAssemblyStore` 的 `updateInstanceTransform`）。
   - 於 `FeatureManagerTree.tsx` 右鍵功能表（與按鈕）及 `CommandManager.tsx` 新增 **「移動/旋轉實體 (Move / Transform)」** 指令。

4. **單元與 OCCT WASM 測試（`transformDragger.test.ts` & `moveBody.occt.test.ts`）**：
   - 測試 Ray-to-Axis 最近參數數學投影誤差 $< 10^{-5}$、平面旋轉角度計算正負號與步進吸附、`TransformDraggerGizmo.dispose()` 零資源殘留；驗證 `MOVE_BODY` 在真實 OCCT WASM 中移動/複製/旋轉後包圍盒與質心精確位移且 `OCCTScope` 零洩漏。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── features.ts                                         # [EDIT] 新增 MOVE_BODY 與 MoveCopyBodyFeature 型別契約
├── workers/
│   ├── cad/
│   │   ├── operations/makeTransform.ts                     # [EDIT] 新增 makeMoveCopyBody 剛體平移旋轉運算
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 新增 MOVE_BODY 執行分支
│   │   ├── dagFingerprint.ts                               # [EDIT] 新增 MOVE_BODY 依賴圖與指紋計算
│   │   └── cad.worker.ts                                   # [EDIT] 新增 MOVE_BODY 即時預覽支援
│   └── __tests__/
│       └── moveBody.occt.test.ts                           # [NEW] MOVE_BODY 移動/旋轉/複製實體真實 OCCT WASM 測試
├── viewport/
│   ├── scene/
│   │   └── TransformDraggerGizmo.ts                        # [NEW] Three.js 3D 三軸平移箭頭/平面塊/旋轉圓環操控器與 HUD
│   ├── CADViewport.tsx                                     # [EDIT] 整合 TransformDraggerGizmo 射線攔截、拖曳與互斥鎖定
│   ├── ViewportController.ts                               # [EDIT] 支援 Gizmo 拖曳期間暫時鎖定視角變換
│   └── __tests__/
│       └── transformDragger.test.ts                        # [NEW] 射線單軸投影、平面旋轉角度、吸附與 GPU 釋放單元測試
└── ui/
    ├── CommandManager/CommandManager.tsx                   # [EDIT] 新增「移動/旋轉實體」指令入口
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 MOVE_BODY -> TransformBodyPropertyManager
        ├── FeatureManagerTree.tsx                          # [EDIT] 右鍵/按鈕啟動移動旋轉實體
        └── TransformBodyPropertyManager.tsx                # [NEW] 3D 實體平移/歐拉旋轉/複製開關與 Gizmo 連動面板
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過（含 `transformDragger.test.ts`）。
- [ ] `npm run test:occt` 通過（含 `moveBody.occt.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
