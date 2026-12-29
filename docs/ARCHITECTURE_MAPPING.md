# Web-Native Parametric 3D CAD 架構字典與對照索引規範
# File: docs/ARCHITECTURE_MAPPING.md

> **最高開發原則聲明**：
> 本文件為本專案全生命週期的**唯一權威技術字典檔**。所有後續負責撰寫 TypeScript 程式碼、Web Worker 通訊、OCCT WASM 幾何計算、PlaneGCS 草圖約束求解與 FreeCAD `.FCStd` 解析的 AI 代理人（包含 `3.8 High` 與 `3.8 Low`），在開始執行任何子任務前，**必須無條件先讀取本文件**。
>
> 依據根目錄 `GEMINI.md` 最高開發憲法：
> 1. **嚴禁對工作區 `FreeCAD-main` 或 OCCT 參考目錄執行全文檢索（`grep` / `ripgrep`）或遞迴全庫列舉**。
> 2. **嚴禁憑直覺猜測 `opencascade.js` 的 C++ 類別建構子多載後綴（如 `_1`、`_2`、`_3`）或向下轉型方法**，所有簽章必須 100% 依據本文件第 4 節。
> 3. **主執行緒（UI 層）嚴禁引入 `opencascade.js` 或 `@salusoft89/planegcs`**。
> 4. **CAD Worker 內所有 C++ 暫存物件必須由 `OCCTScope` RAII Disposer 管理釋放**，徹底杜絕 WASM 記憶體洩漏。

---

## 目錄導覽 (Table of Contents)

1. [【第 1 節：Web 前端完整目錄骨架與模組邊界（Frontend Skeleton）】](#第-1-節web-前端完整目錄骨架與模組邊界frontend-skeleton)
   - 1.1 前端專案目錄樹與職責分配
   - 1.2 執行緒邊界與依賴隔離鐵律
   - 1.3 SolidWorks UI 佈局分區與元件對應表
2. [【第 2 節：核心 TypeScript 資料結構與 Worker Comlink RPC 介面契約】](#第-2-節核心-typescript-資料結構與-worker-comlink-rpc-介面契約)
   - 2.1 基礎數值、空間變換與幾何指紋
   - 2.2 草圖圖元 (`SketchEntity`) 與約束 (`SketchConstraint`)
   - 2.3 參數化特徵樹 (`DocumentTree`, `FeatureNode`, `TNP`)
   - 2.4 組裝件模型 (`AssemblyInstance`, `AssemblyMate`)
   - 2.5 零拷貝網格緩衝負載 (`TransferableMeshPayload`)
   - 2.6 Worker Comlink RPC 介面規範 (`CADWorkerAPI`, `SketchWorkerAPI`, `AssemblyWorkerAPI`)
3. [【第 3 節：前端模組 ⇄ FreeCAD C++ 原始碼精準點讀索引表】](#第-3-節前端模組--freecad-c-原始碼精準點讀索引表)
   - 3.1 `.FCStd` 解壓、XML 解析與四元數姿態
   - 3.2 Sketcher 草圖工作台與 `planegcs` 求解映射
   - 3.3 PartDesign 參數化特徵、布林與 TNP 拓撲命名保護
   - 3.4 Assembly 組裝機構與 6-DOF 自由度方程式
4. [【第 4 節：前端幾何動作 ⇄ OCCT `.hxx` 標頭檔與 `opencascade.js` 多載簽章速查表】](#第-4-節前端幾何動作--occt-hxx-標頭檔與-opencascadejs-多載簽章速查表)
   - 4.1 基礎向量、點、軸與座標系 (`gp_*`)
   - 4.2 2D 輪廓與空間線框成面 (`BRepBuilderAPI_MakeEdge / MakeWire / MakeFace`)
   - 4.3 實體特徵造型 (`BRepPrimAPI_MakePrism / MakeRevol`)
   - 4.4 實體布林運算 (`BRepAlgoAPI_Fuse / Cut / Common`)
   - 4.5 修飾幾何 (`BRepFilletAPI_*`, `BRepOffsetAPI_MakeThickSolid`)
   - 4.6 網格細分與三角剖分提取 (`BRepMesh_IncrementalMesh`, `BRep_Tool::Triangulation`)
   - 4.7 拓撲圖走訪與向下轉型 (`TopExp_Explorer`, `TopoDS`)
   - 4.8 檔案交換引擎 (`STEPControl_Reader / Writer`, `BRepTools::Read / Write`)
5. [【第 5 節：WASM 記憶體強制釋放清單與 `OCCTScope` 實作規範】](#第-5-節wasm-記憶體強制釋放清單與-occtscope-實作規範)
   - 5.1 C++ 實例強制釋放完整清單
   - 5.2 `OCCTScope` RAII 核心實作樣式
   - 5.3 `ShapeRegistry` 快取生命週期與覆寫汰換原則
   - 5.4 主執行緒 Three.js GPU 顯存釋放規範
   - 5.5 Phase 1 ～ Phase 4（Task 1.1 ～ Task 4.15）章節精準查閱索引陣列
   - 5.6 Phase 2 階段二自動化測試套件對照表 (Gate 2.A ～ Gate 2.G)
   - 5.7 Phase 3 階段三自動化測試套件與 Gate 3.A ～ Gate 3.F 終局驗收矩陣 (解鎖 Phase 4)

---

## 第 1 節：Web 前端完整目錄骨架與模組邊界（Frontend Skeleton）

### 1.1 前端專案目錄樹與職責分配

本專案嚴格遵守工作區邊界規範：**工作區根目錄維持僅放置 `GEMINI.md`、`docs/` 與唯讀 C++ 參考庫**；所有生成之前端專案設定檔與原始碼**一律強制放入 `FreeWebCad/` 資料夾內**（即 `FreeWebCad/package.json`、`FreeWebCad/vite.config.ts`、`FreeWebCad/tsconfig.json`、`FreeWebCad/public/occ/...`、`FreeWebCad/src/...`）。既有的 `FreeWebCad/public/occ/` WASM 2 分塊二進位檔必須妥善保留不可誤刪。所有檔案路徑與命名必須 100% 遵守以下約定，嚴禁隨意新增未定義的根目錄：

```text
FreeWebCad/
├── index.html                           # 網頁進入點 (包含 Canvas 容器與全螢幕樣式)
├── package.json                         # 專案依賴 (React 19, Three.js, Zustand 5, Tailwind v4 等)
├── vite.config.ts                       # Vite 配置 (Worker 模組格式、SharedArrayBuffer 跨域標頭)
├── tsconfig.json                        # TypeScript Strict 配置 (嚴格模式，禁用 any)
├── public/
│   ├── occ/                             # OpenCASCADE 8.0.2 客製 WASM 檔案發布目錄 (occt-8.0.2-bce8225, V8_0_2, Emscripten 6.0.1, exnref)
│   │   ├── manifest.json                # WASM 2 分塊分段資訊清單 (totalSize: 25,213,080 bytes = 24.05 MiB raw / 7.31 MiB gzip, sha256)
│   │   ├── opencascade.wasm.js          # Emscripten 膠水程式碼 (self.initOpenCascade)
│   │   ├── opencascade.wasm.part0.bin   # 分塊 0
│   │   └── opencascade.wasm.part1.bin   # 分塊 1
│   └── icons/                           # SolidWorks 風格 SVG 圖示
└── src/
    ├── main.tsx                         # React 19 根實例掛載
    ├── App.tsx                          # 頂層 CAD 視窗佈局、快捷鍵監聽與 window.fwcHeadless 橋接掛載
    │
    ├── components/                      # 共用純視覺元件庫
    │   └── icons/                       # 24x24 雙色等角 SVG 圖示庫 (7 檔：iconBase / CadIcons / FeatureIcons / FeatureIconMapper / SketchIcons / SurfaceIcons / AssemblyEvalViewIcons)
    │
    ├── types/                           # 核心資料契約與型別定義 (12 檔, Zero Any, Pure Strict TS)
    │   ├── math.ts                      # 向量、四元數、矩陣、幾何變換型別
    │   ├── occ.ts                       # OpenCASCADE.js WASM C++ 綁定嚴格介面型別 (Zero Any)
    │   ├── tnp.ts                       # 拓撲命名保護 (TNP) 幾何指紋與語意識別碼
    │   ├── document.ts                  # DocumentTree、Part、Body、特徵 DAG 節點定義
    │   ├── sketch.ts                    # 草圖圖元 (Point, Line, Arc, Circle...) 與幾何約束定義
    │   ├── features.ts                  # 42 種特徵參數契約 (含曲面、螺旋/蝸線、投影曲線、作用域、縮進圓角)
    │   ├── assembly.ts                  # 組裝件 Instance、6-DOF 自由度約束 Mate、干涉結果定義
    │   ├── headless.ts                  # Headless 幾何交易管線、版本與 B-Rep 證據型別契約
    │   ├── headlessBridge.ts            # window.fwcHeadless 瀏覽器 AI 橋接型別契約
    │   ├── io.ts                        # .FCStd, STEP, STL, DXF, .wcad 序列化結構
    │   ├── worker-rpc.ts                # Comlink Transferable 介面、ShellSandbox/Headless RPC 與 STL 驗證錯誤契約
    │   └── viewport.ts                  # 選取模式 (Face/Edge/Vertex)、視角模式、Highlight 狀態
    │
    ├── store/                           # 狀態管理層 (Zustand 5 + Immer，門面與職責切片)
    │   ├── useCadStore.ts               # CAD 文件與選取作用域薄封裝入口 (31 LOC)
    │   ├── useSketchStore.ts            # 草圖編輯狀態薄封裝入口 (61 LOC)
    │   ├── useAssemblyStore.ts          # 當前組裝階層、零件實例矩陣、結合關係、動態機構拖曳
    │   ├── useUIStore.ts                # CommandManager Tab、PropertyManager 狀態 (綠勾/紅叉)、對話框
    │   ├── useHistoryStore.ts           # Undo / Redo 交易快照歷史佇列
    │   └── slices/                      # CAD 4 大切片 + Sketch 6 大切片 (共 10 檔)
    │       ├── cadDocumentSlice.ts      # 文件建立/重算/變數表切片
    │       ├── cadFeatureTreeSlice.ts   # 特徵樹 CRUD/Rollback/排序切片
    │       ├── cadSelectionScopeSlice.ts # 子圖元/多本體作用域/Catalog 匯出切片
    │       ├── cadStoreHelpers.ts       # CAD Store 純輔助函式與預設實體邏輯
    │       ├── sketchLifecycleSlice.ts  # 草圖啟動/編輯/提交/重新依附切片
    │       ├── sketchEntityConstraintSlice.ts # 草圖圖元與約束 CRUD 切片
    │       ├── sketchDiagnosticsSolverSlice.ts # 診斷、四階段自動癒合與 PlaneGCS 求解切片
    │       ├── sketchHistoryClipboardSlice.ts # 草圖快照與剪貼簿切片
    │       ├── sketchToolSelectionSlice.ts # 工具切換與選取狀態切片
    │       └── sketchStoreHelpers.ts    # 草圖 Store 跨切片純輔助函式
    │
    ├── viewport/                        # 3D 視埠渲染與互動層 (Three.js + three-mesh-bvh)
    │   ├── CADViewport.tsx              # Three.js Canvas 裝配容器 (417 LOC)
    │   ├── ViewportController.ts        # SolidWorks 專業滑鼠與視角切換器 (863 LOC，高內聚單狀態機)
    │   ├── RenderPipeline.ts            # 獨立拆分之三層網格 (Face Mesh, Edge LineSegments, Vertex Points)
    │   ├── SelectionRaycaster.ts        # three-mesh-bvh 快速射線求交 (搭配 raycast/ 3 檔)
    │   ├── BoxSelectionOverlay.tsx      # 左至右藍色實線框 (完全包含)、右至左綠色虛線框 (碰觸即選取)
    │   ├── SketchOverlay.tsx            # 2D 參數化草圖視埠疊加層入口 (111 LOC)
    │   ├── SmartDimensionOverlay.tsx    # 智慧型尺寸標註入口 (搭配 dimension/ 6 檔)
    │   ├── SketchDiagnostics.ts        # 草圖即時拓撲診斷轉發門面
    │   ├── PreviewMeshRenderer.ts       # 特徵建立/編輯中的半透明黃色預覽網格管線
    │   ├── CoordinateGizmo.ts           # 視埠左下角 SolidWorks 標準 XYZ 座標球指示器
    │   ├── HeadsUpViewToolbar.tsx       # 視埠正頂部懸浮工具列 (整頁模式、視角方位、剖面檢視、顯示樣式)
    │   ├── ConfirmationCorner.tsx       # 視埠右上角確認角落 (綠勾 ✓ 儲存確認、紅叉 ✗ 放棄取消)
    │   ├── DatumPlaneRenderer.ts        # 基準面與參考幾何視覺化渲染器
    │   ├── FaceContextToolbar.tsx       # 3D 實體表面點選快顯工具列 (正視於、建立草圖)
    │   ├── hooks/                       # Three.js 場景、網格同步、表面快顯與指標互動 Hooks (4 檔)
    │   │   ├── useThreeScene.ts         # WebGLRenderer、相機與 ResizeObserver 初始化
    │   │   ├── useMeshSync.ts           # Payload 網格映射同步與 Three.js GPU .dispose()
    │   │   ├── useContextToolbarState.ts # 表面懸浮快捷選單狀態
    │   │   └── useViewportPointerInteraction.ts # Move/Down/Leave 指標與 TransformGizmo 互動
    │   ├── interaction/                 # 命中測試、吸附推論與框選放開運算 (5 檔)
    │   │   ├── hitTest.ts               # 12 種 2D 草圖圖元統一螢幕採樣命中測試 (803 LOC)
    │   │   ├── snapInference.ts         # 關鍵點/原點/焦點/象限吸附總控 (498 LOC)
    │   │   ├── snapConstraintBuilder.ts # 鎖點結果自動轉草圖約束建構器
    │   │   ├── snapCurveAndAlignment.ts # 雙向複合鎖點、在線上、切線/垂直/平行引導
    │   │   └── viewportPointerUpHandler.ts # 3D 單擊拾取與藍綠框選放開處理器
    │   ├── scene/                       # 3D 視埠輔助覆疊與 Gizmo 控制器 (6 檔)
    │   │   ├── TransformDraggerGizmo.ts # 6-DOF/單軸拖曳操控器 (695 LOC)
    │   │   ├── transformGizmoMath.ts    # Gizmo 射線投影/平面求交/吸附數學與事件匯流排
    │   │   ├── transformGizmoMeshBuilders.ts # 三軸箭頭/平面滑塊/旋轉圓環網格建構器
    │   │   ├── DatumGeometryRenderer.ts # 基準軸/基準點/局部座標系 3D 渲染器
    │   │   ├── ContourRegionOverlay.ts  # 共用草圖閉環輪廓 3D 高亮覆疊層
    │   │   └── VariableFilletOverlay.ts # 變化半徑圓角 (u, R) 3D 控制站點標記
    │   ├── sketchOverlay/               # 2D 草圖畫布互動、繪製、修剪、預覽與渲染管線 (22 檔)
    │   │   ├── useSketchOverlayInteraction.ts # 草圖畫布 PointerDown/Move 主控 (739 LOC)
    │   │   ├── useSketchOverlayPreviewSubscriptions.ts # 工具預覽與畫布尺寸訂閱 Hook
    │   │   ├── useSketchPointerUpAndKeys.ts # PointerUp/雙擊/右鍵與 Enter/A/Esc 快捷鍵
    │   │   ├── sketchEntityRenderer.ts  # 12 種草圖圖元渲染器
    │   │   ├── sketchGridAndAxesRenderer.ts # 像素格線與基準座標軸繪製器
    │   │   ├── sketchPreviewRenderer.ts # 基礎幾何動態橡皮筋預覽線繪製
    │   │   └── sketchSlotAndConicPreview.ts # 槽口、橢圓、拋物線、B-Spline 與文字路徑預覽
    │   ├── generators/                  # 視埠複合幾何生成器與自動推論 (3 檔)
    │   │   ├── autoInference.ts         # 雙向複合鎖點推論引擎
    │   │   ├── centerRectangleGenerator.ts # 中心點/三點矩形幾何與約束生成器
    │   │   └── slotDecomposer.ts        # SLOT 槽口圖元拆解與對稱約束生成器
    │   └── tools/                       # 視埠草圖幾何工具庫 (含 mirrorConstraintBuilder 與 fillet/offset/pattern/trim 子目錄)
    │       ├── BSplineTool.ts           # B-Spline 自由曲線工具
    │       ├── ConvertEntitiesTool.ts   # 實體邊線轉草圖圖元
    │       ├── EllipseTool.ts           # 完整橢圓繪製工具
    │       ├── ExtendSplitTool.ts       # 草圖延伸與分割薄轉發門面
    │       ├── FilletChamferTool.ts     # 草圖圓角與倒角工具
    │       ├── JoinCurvesTool.ts        # 草圖曲線合併轉發門面
    │       ├── MirrorEntitiesTool.ts    # 草圖圖元鏡射 (637 LOC，約束邏輯抽離至 mirrorConstraintBuilder.ts)
    │       ├── OffsetEntitiesTool.ts    # 草圖圖元等距偏置
    │       ├── ParabolaTool.ts          # 拋物線繪製工具
    │       ├── PartialEllipseTool.ts    # 部分橢圓弧繪製工具
    │       ├── PatternEntitiesTool.ts   # 草圖圖元陣列
    │       ├── PowerTrimTool.ts         # 強力修剪工具 (搭配 trim/ 9 檔，含 trimConstraintMigration.ts + trimCutEndpointConstraints.ts)
    │       ├── SketchTextTool.ts        # [Stage 8 Task 3.59] 草圖向量文字工具
    │       └── TransformEntitiesTool.ts # 草圖幾何變換工具
    │
    ├── ui/                              # SolidWorks 專業工程風格介面元件
    │   ├── CommandManager/              # 頂部動態大圖示 Ribbon (含 sketchRibbon/ 4 檔)
    │   │   ├── CommandManager.tsx       # 頂部分頁切換器 (特徵 / 草圖 / 曲面 / 組裝件 / 評估)
    │   │   ├── AssemblyRibbon.tsx       # 組裝工具群
    │   │   ├── EvaluateRibbon.tsx       # 評估工具群
    │   │   ├── SurfaceRibbon.tsx        # 曲面工具群
    │   │   └── SketchRibbon.tsx         # 草圖工具群
    │   ├── LeftPanel/                   # 左側雙模核心面板（大型面板皆採 Controller Hook + 子區段元件架構）
    │   │   ├── LeftDockPanel.tsx        # 模式路由器 (FeatureManager ⇄ PropertyManager)
    │   │   ├── FeatureManagerTree.tsx   # 特徵設計樹主容器 (509 LOC，子元件拆分至 featureTree/ 5 檔)
    │   │   ├── PropertyManager.tsx      # 3D 特徵參數面板總成與路由
    │   │   ├── PadPropertyManager.tsx   # 3D 伸長填料屬性面板
    │   │   ├── PocketPropertyManager.tsx # 3D 伸長除料屬性面板
    │   │   ├── RevolvePropertyManager.tsx # 3D 旋轉填料屬性面板
    │   │   ├── GroovePropertyManager.tsx # 3D 旋轉除料屬性面板
    │   │   ├── Fillet3DPropertyManager.tsx # 3D 實體邊線圓角視圖 (229 LOC，邏輯拆分至 fillet3d/ 5 檔)
    │   │   ├── Chamfer3DPropertyManager.tsx # 3D 實體邊線倒角屬性面板
    │   │   ├── ShellPropertyManager.tsx # 3D 薄殼掏空屬性面板
    │   │   ├── DraftPropertyManager.tsx # 3D 拔模斜度視圖 (553 LOC，邏輯拆分至 draft/useDraftController.ts)
    │   │   ├── SplitBodyPropertyManager.tsx # 實體分割與布林碎片屬性面板
    │   │   ├── EmbossWrapPropertyManager.tsx # 曲面包覆與浮雕屬性面板
    │   │   ├── BooleanPropertyManager.tsx # 多實體布林運算屬性面板
    │   │   ├── HolePropertyManager.tsx  # 螺紋孔精靈視圖 (635 LOC，搭配 hole/ 2 檔)
    │   │   ├── LoftPropertyManager.tsx  # 實體多截面放樣視圖 (搭配 loft/ 2 檔)
    │   │   ├── RibPropertyManager.tsx   # 加強肋屬性面板
    │   │   ├── TransformBodyPropertyManager.tsx # 移動/複製實體屬性面板
    │   │   ├── HelixPropertyManager.tsx # 3D 螺旋曲線屬性面板
    │   │   ├── SpiralPropertyManager.tsx # 平面蝸線屬性面板
    │   │   ├── ProjectedCurvePropertyManager.tsx # 3D 投影曲線視圖 (搭配 projectedCurve/useProjectedCurveController.ts)
    │   │   ├── SweepPropertyManager.tsx # 3D 路徑掃掠視圖 (572 LOC，搭配 sweep/useSweepController.ts)
    │   │   ├── Pattern3DPropertyManager.tsx # 3D 陣列/鏡射視圖 (287 LOC，搭配 pattern3d/ 7 檔)
    │   │   ├── DatumPlanePropertyManager.tsx # 3D 基準面屬性面板 (搭配 datumPlane/ 3 檔)
    │   │   ├── DatumLinePointCSPropertyManager.tsx # 基準軸/點/座標系薄殼入口 (90 LOC，搭配 datumLinePointCS/ 7 檔)
    │   │   ├── surface/                 # 自由曲面與實曲混合屬性子面板 (9 檔 + boundary/ + sweep/ 控制器)
    │   │   │   ├── SurfaceFillPropertyManager.tsx
    │   │   │   ├── SurfaceGeomFillPropertyManager.tsx
    │   │   │   ├── SurfaceSweepPropertyManager.tsx # 搭配 sweep/useSurfaceSweepController.ts
    │   │   │   ├── SurfaceLoftPropertyManager.tsx
    │   │   │   ├── SurfaceBoundaryPropertyManager.tsx # 搭配 boundary/useSurfaceBoundaryController.ts
    │   │   │   ├── SurfaceOffsetPropertyManager.tsx
    │   │   │   ├── SurfaceExtrudeRevolvePropertyManager.tsx
    │   │   │   ├── SurfaceEditPropertyManager.tsx
    │   │   │   └── SurfaceHybridPropertyManager.tsx
    │   │   ├── featureTree/             # FeatureManagerTree 子模組群 (5 檔：Row / SolidBodies / RollbackDrag / Reassign / ContextMenus)
    │   │   ├── components/              # PropertyManager 共用表頭/範圍/終止面/縮進 UI 輔助 (6 檔)
    │   │   ├── hooks/                   # 共用預覽與公式輸入 Hooks (2 檔)
    │   │   ├── sketchRelations/         # 草圖約束面板子元件 (4 檔)
    │   │   ├── SketchRelationsPanel.tsx # 草圖幾何約束管理器
    │   │   ├── SketchTextPropertyPanel.tsx # 草圖向量文字屬性面板
    │   │   └── ... (Arc/BSpline/Ellipse/Fillet/Mirror/Offset/Pattern/Polygon/Rectangle/Slot/TransformPropertyPanel.tsx)
    │   ├── StatusBar/                   # 視窗底部狀態列
    │   │   └── StatusBar.tsx            # 滑鼠游標三維座標、草圖定義狀態、單位系統 (MMGS)
    │   └── Dialogs/                     # 懸浮彈出視窗 (4 檔)
    │       ├── OpenFileDialog.tsx       # 開啟本機檔案 (.FCStd / STEP / STL / DXF / .wcad)
    │       ├── ExportDialog.tsx         # 匯出幾何檔案對話框 (STEP / STL / DXF / SVG / .wcad)
    │       ├── DimensionInputPopover.tsx # 智慧型尺寸輸入快顯對話框
    │       └── HeadlessDebugDrawer.tsx  # Headless AI 幾何交易管線偵錯與指令抽屜
    │
    ├── workers/                         # Web Worker 幾何與數值運算核心 (173 檔，隔離於主執行緒外)
    │   ├── workerPool.ts                # WorkerPool 生命週期管理器 (CAD/Sketch/Assembly 雙向 RPC 與熱回收)
    │   ├── shellSandboxPool.ts          # 抽殼隔離沙盒 WorkerPool (硬 terminate 逾時防禦與並發槽位)
    │   ├── cad/                         # OpenCASCADE.js 8.0.2 幾何建模工作執行緒 (157 檔：主層 27 + executors 11 + headless 20 + io 6 + operations 87 + profiler 6)
    │   │   ├── cad.worker.ts            # Worker 進入點 (整合 DAG/Headless/ShellSandbox/Profiler RPC)
    │   │   ├── occtCompat.ts            # OCCT 7.6+ 相容層 (installOCCT76CompatLayer: ProgressRange / Triangulation / Clean)
    │   │   ├── shellSandbox.worker.ts   # 獨立抽殼隔離沙盒 Worker (無文件狀態、支援 BinTools / ASCII BRep)
    │   │   ├── shellSandboxGuard.ts     # 抽殼沙盒軟硬超時、預檢與失敗分類守衛
    │   │   ├── DAGEngine.ts             # 參數化特徵樹增量重算與 Rollback 主引擎 (搭配 dagMeshAndHistoryHelpers.ts)
    │   │   ├── dagFeatureExecutor.ts    # 特徵執行總控協調門面 (委派 executors/ 11 檔專用執行器)
    │   │   ├── dagFingerprint.ts        # 指紋雜湊薄轉發門面 (邏輯拆分至 dagDependencyGraph.ts 與 dagFeatureHasher.ts)
    │   │   ├── dagReferenceResolver.ts  # 實體面/圓弧軸/基準幾何參照解析器
    │   │   ├── featureToolRegistry.ts   # 陣列除料專用工具體快取池
    │   │   ├── solidScopeEngine.ts      # 多實體作用域薄轉發門面 (solidIdentityRegistry / solidScopeResolver / solidScopeBooleanExecutor)
    │   │   ├── OCCTScope.ts             # RAII 模式的 C++ WASM 記憶體回收管家 (Dispose Manager)
    │   │   ├── OCCTLoader.ts            # 平行分塊 WASM 下載、Cache Storage 快取與初始化
    │   │   ├── ShapeRegistry.ts         # 拓撲實體快取池 (依據 FeatureID 儲存 TopoDS_Shape)
    │   │   ├── TNPEngine.ts             # 拓撲命名薄轉發門面 (tnpEvolutionHistory / tnpFingerprintExtractor / tnpFingerprintResolver)
    │   │   ├── previewContext.ts / previewCoordinator.ts / previewPrimaryGenerator.ts / previewModifySurfaceGenerator.ts
    │   │   ├── executors/               # 依特徵職責拆解之 11 個高內聚特徵執行器模組
    │   │   │   ├── executorTypes.ts / datumAndCurveExecutor.ts / extrudeHoleRevolveExecutor.ts
    │   │   │   ├── sweepLoftExecutor.ts / dressupModifyExecutor.ts / patternBooleanMoveExecutor.ts
    │   │   │   ├── scopedBooleanExecutor.ts / scopedPatternAndSplitExecutor.ts
    │   │   │   └── advancedLoftBoundaryAdapter.ts / surfaceCreateExecutor.ts / surfaceEditDispatchExecutor.ts
    │   │   ├── headless/                # [Headless Pipeline Phase 1–5] 交易式 AI 幾何建模管線 (11 核心 + 9 adapters)
    │   │   │   ├── index.ts / commandSchema.ts / transactionEngine.ts / revisionManager.ts / auditLog.ts
    │   │   │   ├── brepEvidence.ts / semanticTopoResolver.ts / modelInspector.ts / operationRegistry.ts
    │   │   │   ├── sketchProfileBuilder.ts / exportVerified.ts
    │   │   │   └── adapters/ (chamfer / draft / fillet / groove / hole / pad / pocket / revolve / thickSolid)
    │   │   ├── profiler/                # 4 層無頭 CAD 核心效能剖析器 (6 檔)
    │   │   │   └── index.ts / kernelProfiler.ts / occtApiProfilerHooks.ts / profilerReport.ts / profilerTypes.ts / shapeIdentityTracker.ts
    │   │   ├── operations/              # OCCT 幾何核心運算 (87 檔：40 主模組/門面 + 11 個演算法子目錄)
    │   │   │   ├── booleanOps.ts        # 布林聯/差/交轉發門面 (拆分至 booleanOps/ 5 檔，含 batchBooleanShapes)
    │   │   │   ├── contourResolver.ts   # OCCT 端共用草圖輪廓解析橋接
    │   │   │   ├── featureInputGuard.ts / geometryValidation.ts / sweepGeometryValidation.ts # 特徵輸入與三態驗證守衛
    │   │   │   ├── localizedBooleanFuse.ts # 複雜凸台局部相鄰面 Fuse 加速
    │   │   │   ├── filletHybridRecovery.ts # 混合圓角修復 (搭配 filletRecovery/ 2 檔)
    │   │   │   ├── filletSeamRelocation.ts # 圓柱/錐面縫線局部重定位
    │   │   │   ├── makeDatum.ts         # 基準幾何求值
    │   │   │   ├── makeDraft.ts         # 拔模轉發門面 (拆分至 draft/ 4 檔)
    │   │   │   ├── makeEmbossWrap.ts    # 曲面包覆與浮雕 (搭配 embossWrapContextBuilder.ts)
    │   │   │   ├── makeFilletChamfer.ts # 固定/變化半徑圓角與倒角 (搭配 filletChamfer/ 3 檔)
    │   │   │   ├── makeSetbackFillet.ts # 頂點縮進混合補丁協調器 (階段邏輯拆入 setbackFillet/ 5 檔)
    │   │   │   ├── makeHelix.ts         # 3D 螺旋曲線建構
    │   │   │   ├── makeSpiral.ts        # 平面蝸線 (搭配 spiralMathSolver.ts)
    │   │   │   ├── makeProjectedCurve.ts # 投影曲線轉發門面 (拆分至 projectedCurve/ 6 檔)
    │   │   │   ├── makeHole.ts          # ISO 沉頭/皿頭/螺紋孔幾何減料
    │   │   │   ├── makeLoft.ts          # 實體多截面放樣運算
    │   │   │   ├── makeBoundaryAndGuidedLoft.ts # 多導引放樣與邊界曲面門面 (拆分至 loftBoundary/ 6 檔)
    │   │   │   ├── makeSplit.ts         # 實體分割與碎片化 (搭配 splitToolBuilder.ts)
    │   │   │   ├── makeSurface.ts       # 曲面建立
    │   │   │   ├── makeSurfaceSweep.ts  # 掃出曲面 (搭配 surfaceSweep/ 4 檔)
    │   │   │   ├── makeSurfaceOps.ts    # 曲面編修與實曲混合
    │   │   │   ├── makePrism.ts         # 伸長填料/除料運算
    │   │   │   ├── makeRevol.ts         # 旋轉填料/除料運算
    │   │   │   ├── makeRib.ts           # 加強肋幾何 (搭配 ribProfile2DBuilder.ts)
    │   │   │   ├── makeSweep.ts         # 實體路徑掃掠 (搭配 sweepPathSpineBuilder.ts)
    │   │   │   ├── makeThickSolid.ts    # 掏空薄殼協調器 (搭配 thickSolid/ 7 檔 + shellAssembly.ts)
    │   │   │   ├── makeTransform.ts     # 陣列/鏡射/移動實體變換
    │   │   │   ├── makeWireFace.ts      # 2D 輪廓轉帶孔平面
    │   │   │   ├── sketchWireframeTesselate.ts # 2D 草圖 / 3D 曲線離散化
    │   │   │   ├── wireEdgeBuilder.ts   # Wire/Edge 轉發門面 (拆分至 wireEdge/ 3 檔)
    │   │   │   ├── wireFaceNesting.ts   # 2D 奇偶嵌套分類器
    │   │   │   └── tesselate.ts         # 水密自適應網格細分與 Transferable 打包 (搭配 tessellation/ 2 檔)
    │   │   └── io/                      # CAD Worker 端檔案解析、驗證與格式還原 (6 檔)
    │   │       └── brepReader.ts / memfsTempPath.ts / stepReader.ts / stepWriter.ts / stlValidation.ts / stlWriter.ts
    │   │
    │   └── sketch/                      # 2D 草圖幾何約束求解執行緒 (14 檔)
    │       ├── sketch.worker.ts         # Worker 進入點，暴露 SketchWorkerAPI
    │       ├── PlaneGCSSolver.ts        # 封裝 @salusoft89/planegcs 變分求解器 (DisjointSet 分群求解)
    │       ├── GCSMapper.ts             # 前端 SketchEntity / SketchConstraint 轉 GCS 參數指標
    │       ├── gcsConstraintRegistrar.ts / gcsTangentConstraintRegistrar.ts # 約束註冊與相切解析
    │       ├── gcsWrapper.ts / gcsEntityRegistrar.ts / gcsEntityExtractor.ts # PlaneGCS WASM 底層包裝與實體映射
    │       ├── sketchSolver.ts / sketchConstraintWrapperRegistrar.ts # 草圖全量求解排程與約束註冊
    │       ├── dofCalculator.ts / DOFAnalyzer.ts # 自由度與欠定義分析
    │       └── dragHandler.ts / DragKinematics.ts # 欠定義圖元即時動態拖曳求解
    │
    ├── io/                              # 主執行緒輕量檔案串流與壓縮解封裝
    │   ├── fcstd/                       # FreeCAD .FCStd 雙層檔案讀取引擎
    │   │   ├── FCStdArchive.ts          # 以 fflate 解開 ZIP 封裝，提取 Document.xml 與 .brp 串流
    │   │   ├── DocumentXmlParser.ts     # 解析 Document.xml 建立層級樹 (App::Part / Body / Placement)
    │   │   └── GuiXmlParser.ts          # 解析 GuiDocument.xml 取得零件顏色與檢視狀態
    │   ├── wcad/                        # 專案自有原生高效格式 (.wcad)
    │   │   ├── WCADWriter.ts            # 模型特徵樹 + 幾何快取二進位打包
    │   │   └── WCADReader.ts            # 原生高速載入
    │   ├── dxf/                         # 2D DXF 匯入匯出
    │   │   ├── dxfParser.ts             # 解析 DXF 組碼並轉為草圖圖元
    │   │   ├── dxfExporter.ts           # 將草圖輪廓匯出為 DXF R12/2000
    │   │   ├── DxfReader.ts / DxfWriter.ts # 向後相容轉發門面
    │   └── svg/                         # 2D SVG 向量雙向交換
    │       ├── svgParser.ts / svgPathParser.ts / svgExporter.ts
    │       └── SvgReader.ts / SvgWriter.ts # 向後相容轉發門面
    │
    └── utils/                           # 基礎工具函式庫 (26 檔：主層 17 檔 + 子目錄 3 群)
        ├── contourResolver2D.ts         # 純 2D 共用草圖輪廓拓撲解析協調器 (階段拆分至 contour/ 3 檔)
        ├── datumPlanes.ts               # 基準面與空間座標契約單一來源
        ├── fontTextGenerator.ts         # [Stage 8 Task 3.59] 向量文字排字門面 (字庫與 TTF 解析拆分至 font/ 4 檔)
        ├── headlessBrowserBridge.ts     # 瀏覽器主執行緒 window.fwcHeadless AI 幾何橋接層 (零 OCCT 依賴)
        ├── holeStandards.ts             # ISO 公制粗細牙螺紋 (M2~M24) 與沉頭/皿頭標準查表
        ├── hotkeys.ts                   # 全域鍵盤快捷鍵分派器 (已實作 S/Space/D/Enter/Esc/Delete/Ctrl+N/A/C/X/V/Z/Y)
        ├── mathExpressionParser.ts      # 尺寸算式與數學表達式解析器
        ├── sketchAutoHeal.ts / sketchDiagnostics.ts / sketchJoinCurves.ts # 草圖診斷與四階段癒合
        ├── sketchGeometry.ts / generators/ (2 檔) # 2D 草圖幾何純函式與複合圖形產生器
        ├── sketchPlaneMath.ts / sketchProjection.ts / sketchTransformUtils.ts
        ├── curveIntersections.ts / bsplineMath.ts / subShapeRangeLookup.ts
        ├── contour/                     # 2D 輪廓圖元/求交/切分子模組 (3 檔)
        └── font/                        # ISO 無襯線字庫分段與 SFNT .ttf 解析子模組 (4 檔)
```

### 1.2 執行緒邊界與依賴隔離鐵律

為確保 60 FPS 的絲滑 SolidWorks 級操作手感，必須絕對執行**主執行緒與 Web Worker 嚴格隔離**：

```mermaid
flowchart LR
    subgraph MainThread["主執行緒 (UI & 視埠)"]
        UI["React 19 UI (SolidWorks 風格)"]
        Three["Three.js 渲染管線 (WebGL)"]
        BVH["three-mesh-bvh 快速拾取"]
        Store["Zustand 5 狀態中心"]
        Fflate["fflate .FCStd ZIP 解壓縮"]
    end

    subgraph Workers["背景 Web Workers (Comlink RPC)"]
        CADWorker["CAD Worker (OpenCASCADE.js 8.0.2 客製 WASM)"]
        ShellSandbox["Shell Sandbox Worker (隔離抽殼沙盒 / 硬 terminate)"]
        SketchWorker["Sketch Worker (@salusoft89/planegcs)"]
        AssemWorker["Assembly Worker (Phase 4 待建: 6-DOF 剛體機構求解)"]
    end

    Store <-->|Comlink RPC / DAG & Headless Session| CADWorker
    Store <-->|Comlink RPC / 隔離抽殼二進位流| ShellSandbox
    Store <-->|Comlink RPC / 圖元與約束| SketchWorker
    Store <-->|Comlink RPC / 實例矩陣與結合| AssemWorker
    CADWorker -->|Comlink.transfer 零拷貝 ArrayBuffer| Three
```

- **絕對禁止事項**：
  1. 主執行緒任何檔案嚴禁出現 `import ... from 'opencascade.js'` 或 `import ... from '@salusoft89/planegcs'`。
  2. Worker 嚴禁存取任何 DOM 物件（`window`、`document`、`HTMLElement`）或 Three.js 實例（`THREE.Mesh`、`THREE.Scene`）。
  3. Worker 傳回網格時，**嚴禁使用 JSON 序列化陣列**，必須將頂點（`positions`）、法向量（`normals`）、三角面索引（`indices`）、拓撲識別碼映射（`faceIdMap`、`edgeIdMap`）打包成 `Float32Array` / `Uint32Array`，並透過 `Comlink.transfer(payload, [buffers...])` 轉移所有權。

### 1.3 SolidWorks UI 佈局分區與元件對應表

UI 必須嚴格對齊 SolidWorks 的五大視窗佈局分區：

| 分區名稱 | 螢幕佈局位置 | 對應實作元件 | 核心互動行為與視覺規範 |
| :--- | :--- | :--- | :--- |
| **CommandManager** | 視窗最頂部 (寬度 100%) | `FreeWebCad/src/ui/CommandManager/CommandManager.tsx` | 包含特徵、草圖、組裝件、評估分頁標籤；點選工具後啟動操作流程。 |
| **Left Dock Panel** | 視窗左側 (寬 320px) | `FreeWebCad/src/ui/LeftPanel/LeftDockPanel.tsx` | **雙模切換**：常態顯示 `FeatureManager`（特徵樹與 Rollback 回溯棒）；點擊任何建模指令時，自動平滑切換為 `PropertyManager`。 |
| **PropertyManager** | 左側面板指令中展開 | `FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx` | 面板最頂端固定具有 SolidWorks 經典**綠勾 `✓`（確認）** 與 **紅叉 `✗`（取消）**；下方依序排列深度、角度、反向切換與參考面選擇框。 |
| **Heads-Up 工具列** | 3D 視埠頂部水平置中 | `FreeWebCad/src/viewport/HeadsUpViewToolbar.tsx` | 半透明膠囊懸浮列：縮放至最適大小（`F`）、視角方位方塊（`Space`）、剖面檢視、帶邊邊著色（Shaded with Edges）/ 線架構切換。 |
| **Confirmation Corner** | 3D 視埠右上角 (右偏 20px) | `FreeWebCad/src/viewport/ConfirmationCorner.tsx` | 進入草圖模式或執行特徵指令時浮現；包含草圖離開圖示或特徵確認綠勾 `✓` / 取消紅叉 `✗`。支援鍵盤 `D` 鍵將確認按鈕瞬間瞬移至滑鼠游標旁。 |
| **Status Bar** | 視窗最底部 (高度 28px) | `FreeWebCad/src/ui/StatusBar/StatusBar.tsx` | 顯示當前滑鼠三維世界座標、草圖即時狀態（「完全定義」、「欠定義 (DOF: n)」、「過定義」）及單位系統（MMGS：公釐、公克、秒）。 |

### 1.4 空間座標系契約與 FreeCAD 模型轉換 (Coordinate System Contract)

本系統依循 SolidWorks 專業 CAD 慣例，**文件世界座標系統一為 Y-up**（+Y 朝上、+Z 朝前、+X 朝右）。所有 3D 視埠相機、草圖基準面與組裝自由度皆以此為基準。

#### 1. 預設基準面契約 (單一來源：`FreeWebCad/src/utils/datumPlanes.ts`)

| 基準面名稱 | 系統唯一 ID | 基準原點 (Origin) | 平面法向 N | 草圖 X 軸 U | 草圖 Y 軸 V = N × U | 旋轉四元數 (x, y, z, w) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **前基準面 (Front)** | `plane-front` | (0, 0, 0) | +Z (0, 0, 1) | +X (1, 0, 0) | +Y (0, 1, 0) | `(0, 0, 0, 1)` |
| **上基準面 (Top)** | `plane-top` | (0, 0, 0) | +Y (0, 1, 0) | +X (1, 0, 0) | -Z (0, 0, -1) | `(-sqrt(1/2), 0, 0, sqrt(1/2))` |
| **右基準面 (Right)** | `plane-right` | (0, 0, 0) | +X (1, 0, 0) | -Z (0, 0, -1) | +Y (0, 1, 0) | `(0, sqrt(1/2), 0, sqrt(1/2))` |

#### 2. FreeCAD (Z-up) 至文件世界 (Y-up) 固定轉換矩陣 C

FreeCAD 採用工程軟體 Z-up 慣例 (+Z 朝上, +Y 朝前, +X 朝右)。為使匯入之 FreeCAD 模型在 SolidWorks 風格之 Y-up 視埠中自然直立（而非側躺）：
- **轉換定義**：繞世界 X 軸順時針旋轉 -90°：
  $$ (x, y, z) \to (x, z, -y) $$
- **套用邊界嚴格限制**：
  1. **僅套用於 `.FCStd` 匯入邊界**（`OpenFileDialog.tsx` 解析 FreeCAD Body 之 Placement 矩陣 $M \to C \cdot M$，以及將 `.brp` 拓撲細分之頂點、法向量與包圍盒進行座標轉換）。
  2. **STEP (`.step`/`.stp`)、STL (`.stl`)、原生專案 (`.wcad`) 絕對不套用此轉換**，維持其檔案內原始座標。

---

## 第 2 節：核心 TypeScript 資料結構與 Worker Comlink RPC 介面契約

所有資料結構嚴格置於 `FreeWebCad/src/types/`，以下為系統核心合約定義：

### 2.1 基礎數值、空間變換與幾何指紋 (`math.ts`, `tnp.ts`)

```ts
// FreeWebCad/src/types/math.ts
export interface Vector3D {
  x: number;
  y: number;
  z: number;
}

export interface Quaternion {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** 4x4 齊次幾何變換矩陣，Col-Major 16 元素陣列 (相容 Three.js 與 OCCT gp_Trsf) */
export type Matrix4x4 = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number
];

export interface Placement {
  position: Vector3D;
  rotation: Quaternion;
}

export interface BoundingBox3D {
  min: Vector3D;
  max: Vector3D;
}
```

```ts
// FreeWebCad/src/types/tnp.ts
export type TopoShapeType = 'SOLID' | 'SHELL' | 'FACE' | 'WIRE' | 'EDGE' | 'VERTEX';

export type SurfaceType = 'PLANE' | 'CYLINDER' | 'CONE' | 'SPHERE' | 'TORUS' | 'BSPLINE' | 'REVOLUTION' | 'EXTRUSION';
export type CurveType = 'LINE' | 'CIRCLE' | 'ELLIPSE' | 'HYPERBOLA' | 'PARABOLA' | 'BSPLINE';

/**
 * 拓撲特徵指紋 (Geometric Fingerprint)
 * 解決拓撲命名問題 (TNP)：即使上游幾何特徵重算造成 OCCT 內部拓撲索引跳號，
 * 仍能藉由幾何不變量（曲面類型、幾何中心、表面積、法向量等）精準重新對齊。
 */
export interface TopoFingerprint {
  surfaceType?: SurfaceType;
  curveType?: CurveType;
  areaOrLength: number;         // 面積 (Face) 或 長度 (Edge)
  centroid: Vector3D;           // 質量重心
  normalOrDirection?: Vector3D; // 平面法向量或直線方向向量
  adjacentSubShapeHashes: string[]; // 鄰接拓撲指紋摘要
}

/**
 * 持久化子幾何參照
 * 格式範例：`${featureId}:LateralFace:${entityId}` 或 `${featureId}:CapFace:Start`
 */
export interface TopoSubShapeRef {
  persistentId: string;         // 語意持久化路徑
  sourceFeatureId: string;      // 來源特徵 ID
  subType: TopoShapeType;       // 子圖元類型
  localIndex: number;           // 當前形體內暫存索引 (0-based)
  fingerprint: TopoFingerprint; // 穩健幾何指紋
}
```

### 2.2 草圖圖元 (`SketchEntity`) 與約束 (`SketchConstraint`) (`sketch.ts`)

```ts
// FreeWebCad/src/types/sketch.ts
export type SketchEntityType =
  | 'POINT'
  | 'LINE'
  | 'CIRCLE'
  | 'ARC'
  | 'SLOT'
  | 'ELLIPSE'
  | 'ARC_OF_ELLIPSE'
  | 'HYPERBOLA'
  | 'ARC_OF_HYPERBOLA'
  | 'PARABOLA'
  | 'ARC_OF_PARABOLA'
  | 'BSPLINE';

export interface BaseSketchEntity {
  id: string;
  type: SketchEntityType;
  isConstruction: boolean;      // 是否為建構線
}

export interface Point2D {
  x: number;
  y: number;
}

export interface SketchPointEntity extends BaseSketchEntity {
  type: 'POINT';
  position: Point2D;
}

export interface SketchLineEntity extends BaseSketchEntity {
  type: 'LINE';
  start: Point2D;
  end: Point2D;
}

export interface SketchCircleEntity extends BaseSketchEntity {
  type: 'CIRCLE';
  center: Point2D;
  radius: number;
}

export interface SketchArcEntity extends BaseSketchEntity {
  type: 'ARC';
  center: Point2D;
  radius: number;
  startAngle: number;           // 弧度 (rad，逆時針為正)
  endAngle: number;             // 弧度 (rad；掃過角 = ((endAngle - startAngle) mod 2π + 2π) mod 2π，值域 (0, 2π])
}

export interface SketchSlotEntity extends BaseSketchEntity {
  type: 'SLOT';
  center1: Point2D;
  center2: Point2D;
  radius: number;
}

export interface SketchEllipseEntity extends BaseSketchEntity {
  type: 'ELLIPSE';
  center: Point2D;
  majorRadius: number;
  minorRadius: number;
  rotation: number;             // 旋轉弧度 (rad)
}

export interface SketchArcOfEllipseEntity extends BaseSketchEntity {
  type: 'ARC_OF_ELLIPSE';
  center: Point2D;
  majorRadius: number;
  minorRadius: number;
  rotation: number;
  startAngle: number;
  endAngle: number;
}

export interface SketchHyperbolaEntity extends BaseSketchEntity {
  type: 'HYPERBOLA';
  center: Point2D;
  majorRadius: number;
  minorRadius: number;
  rotation: number;
}

export interface SketchArcOfHyperbolaEntity extends BaseSketchEntity {
  type: 'ARC_OF_HYPERBOLA';
  center: Point2D;
  majorRadius: number;
  minorRadius: number;
  rotation: number;
  startParam: number;
  endParam: number;
}

export interface SketchParabolaEntity extends BaseSketchEntity {
  type: 'PARABOLA';
  vertex: Point2D;
  focalLength: number;
  rotation: number;
}

export interface SketchArcOfParabolaEntity extends BaseSketchEntity {
  type: 'ARC_OF_PARABOLA';
  vertex: Point2D;
  focalLength: number;
  rotation: number;
  startParam: number;
  endParam: number;
}

export interface SketchBSplineEntity extends BaseSketchEntity {
  type: 'BSPLINE';
  degree: number;
  poles: Point2D[];
  weights?: number[];
  knots?: number[];
  mults?: number[];
  periodic: boolean;
  showControlPolygon?: boolean;
}

export type SketchEntity =
  | SketchPointEntity
  | SketchLineEntity
  | SketchCircleEntity
  | SketchArcEntity
  | SketchSlotEntity
  | SketchEllipseEntity
  | SketchArcOfEllipseEntity
  | SketchHyperbolaEntity
  | SketchArcOfHyperbolaEntity
  | SketchParabolaEntity
  | SketchArcOfParabolaEntity
  | SketchBSplineEntity;

export type SketchConstraintType =
  | 'COINCIDENT'                // 重合
  | 'HORIZONTAL'                // 水平
  | 'VERTICAL'                  // 垂直
  | 'PARALLEL'                  // 平行
  | 'PERPENDICULAR'             // 垂直 (正交)
  | 'TANGENT'                   // 相切
  | 'CONCENTRIC'                // 同心
  | 'EQUAL_LENGTH'              // 等長
  | 'EQUAL_RADIUS'              // 等半徑
  | 'EQUAL_RADII'               // 雙橢圓長短軸等長 / 雙雙曲線等軸
  | 'EQUAL_FOCUS'               // 雙拋物線等焦距
  | 'TANGENT_AT_KNOT'           // B-Spline 節點切線方向約束
  | 'DISTANCE'                  // 距離 (點到點 / 點到線)
  | 'DISTANCE_X'                // 水平尺寸
  | 'DISTANCE_Y'                // 垂直尺寸
  | 'ANGLE'                     // 角度
  | 'FIXED'                     // 固定錨定
  | 'POINT_ON_CURVE'            // 點在曲線上
  | 'MIDPOINT'                  // 中點重合
  | 'SYMMETRIC'                 // 對稱
  | 'ARC_LENGTH'                // 圓弧弧長尺寸
  | 'LOCK'                      // 座標鎖定
  | 'BLOCK';                    // 圖元全參數硬鎖定

export interface ConstraintTarget {
  entityId: string;
  subIndex?: number;            // 0: Start, 1: End, 2: Center, -1: Whole body
}

export interface SketchConstraint {
  id: string;
  name?: string;                // 選填，供約束自訂命名
  type: SketchConstraintType;
  targets: ConstraintTarget[];
  value?: number;               // 尺寸驅動數值 (公釐 mm 或 角度 deg)
  valueX?: number;              // 選填，供 LOCK 指定鎖定 X 座標
  valueY?: number;              // 選填，供 LOCK 指定鎖定 Y 座標
  expression?: string;          // 選填，動態尺寸公式算式 (如 "= PlateWidth * HoleRatio" 或 "= Width / 2")
  isDriving: boolean;           // 是否為驅動尺寸 (false 表示僅為參考標註)
  isActive?: boolean;           // 是否啟用 (預設 true，false 代表停用/抑制該約束)
}

export type SketchSolverStatus = 'FULLY_CONSTRAINED' | 'UNDER_CONSTRAINED' | 'OVER_CONSTRAINED' | 'EMPTY' | 'FAILED';

export interface SketchSolveResult {
  status: SketchSolverStatus;
  dof: number;                  // 剩餘自由度 (Degree of Freedom)
  entities: Record<string, SketchEntity>;
  conflictingConstraints: string[]; // 衝突約束 ID
  redundantConstraints: string[];   // 冗餘過定義約束 ID
  partiallyRedundantConstraints?: string[]; // 部分冗餘約束 ID
  entityDofMap?: Record<string, boolean>;   // 個別圖元定義狀態映射表 (true: 完全定義黑; false: 欠定義藍)
}

// 草圖即時拓撲診斷回傳結構 (Task 2.30 擴充)
export interface SketchDiagnosticReport {
  openVertices: Point2D[];                  // 懸空開放端點 (非建構線端點度數 === 1)
  selfIntersections: Point2D[];             // 自相交異常節點
  overlappingSegments: string[][];          // 共線重疊之線段或重複圖元 ID 對
  degenerateEntities?: string[];            // 零長度或退化極小圖元 ID 清單
  nonManifoldVertices?: Point2D[];          // 分支度數 > 2 之非流形交點
  tJunctions?: Array<{                      // T-Junction (丁字交點)：端點落在另一線段或圓弧內部中段
    endpointTarget: ConstraintTarget;
    hostEntityId: string;
    point: Point2D;
    paramT: number;
  }>;
  danglingWhiskers?: Array<{                // 過長穿出毛刺 (Over-shoot Whiskers)：交叉後一端懸空且長度 <= maxWhiskerLength
    entityId: string;
    trimEndSubIndex: 0 | 1;
    intersectionPoint: Point2D;
    length: number;
  }>;
  canMakeWireFace: boolean;                 // 是否符合成面流形標準
}

// 草圖自動吸附推論型別 (Zero Fake Snap)
export type SnapType =
  | 'ORIGIN'
  | 'ENDPOINT'
  | 'MIDPOINT'
  | 'CENTER'
  | 'INTERSECTION'
  | 'GRID'
  | 'ON_ENTITY'
  | 'QUADRANT'
  | 'HORIZONTAL'
  | 'VERTICAL';

// 鏡射與陣列設定契約
export interface MirrorConfig {
  sourceEntityIds: string[];
  symmetryAxisId: string;
  copy: boolean; // true: 複製鏡射; false: 僅鏡射搬移
}

export interface LinearPatternConfig {
  sourceEntityIds: string[];
  dirX: number;
  dirY: number;
  count: number;
  spacing: number;
  dir2X?: number; // 方向 2 (Direction 2) 雙軸矩陣陣列
  dir2Y?: number;
  count2?: number;
  spacing2?: number;
}

export interface CircularPatternConfig {
  sourceEntityIds: string[];
  center: Point2D;
  count: number;
  totalAngle: number; // 角度 deg (預設 360)
  equalSpacing?: boolean; // true: 總角度等分; false: 單步增量角度
}
```

### 2.3 參數化特徵樹 (`DocumentTree`, `FeatureNode`) (`document.ts`, `features.ts`)

```ts
// FreeWebCad/src/types/features.ts
import { TopoSubShapeRef } from './tnp';
import { SketchEntity, SketchConstraint, SketchPlaneDefinition } from './sketch';
import { Placement, Vector3D } from './math';

export type FeatureType =
  | 'DATUM_PLANE'               // 基準面
  | 'SKETCH'                    // 2D 草圖
  | 'PAD'                       // 伸長填料
  | 'POCKET'                    // 伸長除料
  | 'REVOLVE'                   // 旋轉填料
  | 'GROOVE'                    // 旋轉除料
  | 'FILLET'                    // 圓角
  | 'CHAMFER'                   // 倒角
  | 'THICK_SOLID'               // 薄殼 (Shell)
  | 'LINEAR_PATTERN'            // 線性陣列
  | 'CIRCULAR_PATTERN'          // 環狀陣列
  | 'MIRRORED'                  // 鏡射
  | 'IMPORTED_SOLID';           // 外部匯入實體 (STEP / BREP / FCStd)

export interface BaseFeatureNode {
  id: string;
  name: string;
  type: FeatureType;
  isVisible: boolean;
  isSuppressed: boolean;        // 是否被抑制
  parentFeatureId?: string;     // DAG 上游依賴節點
}

export type DatumPlaneReferenceMode = 'OFFSET' | 'ANGLE' | 'MIDPLANE';

export interface DatumPlaneFeature extends BaseFeatureNode {
  type: 'DATUM_PLANE';
  placement: Placement;
  referenceMode?: DatumPlaneReferenceMode; // 預設 'OFFSET'
  referenceFace?: TopoSubShapeRef;
  referencePlaneId?: string;
  referenceEdge?: TopoSubShapeRef;        // 供 ANGLE 模式指定旋轉軸
  referenceFace2?: TopoSubShapeRef;       // 供 MIDPLANE 模式指定第二面
  referencePlaneId2?: string;
  offsetDistance: number;                 // 平移距離 (mm)
  angle?: number;                         // 旋轉夾角 (deg)
  isReversed?: boolean;                   // 方向反轉
}

export interface SketchFeature extends BaseFeatureNode {
  type: 'SKETCH';
  supportPlaneId: string;               // 'plane-front' | 'plane-top' | 'plane-right' | DatumPlane ID | Face Ref Key
  plane: SketchPlaneDefinition;         // 供 CAD Worker (DAGEngine / makeWireFace / makePrism) 直接消費之空間平面定義
  supportFaceRef?: TopoSubShapeRef;     // 若建立於 3D 實體平面上，記錄其 0-based localIndex 參照供下游參數化更新
  attachmentOffset?: number;            // 沿平面有效法向平移之偏移距離 (mm，預設 0)
  isPlaneReversed?: boolean;            // 是否反轉平面法向 N -> -N 與局部軸 U -> -U (維持右手系，預設 false)
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
}

export interface PadFeature extends BaseFeatureNode {
  type: 'PAD';
  sketchId: string;
  depth: number;
  depth2?: number;              // 雙向伸長
  isSymmetric: boolean;         // 對稱伸長
  isReversed: boolean;          // 反向
  draftAngle?: number;          // 拔模角
  mergeSolids?: boolean;        // 合併結果 (預設 true)
}

export interface PocketFeature extends BaseFeatureNode {
  type: 'POCKET';
  sketchId: string;
  depth: number;
  isThroughAll: boolean;        // 完全貫穿
  isSymmetric?: boolean;        // 兩側對稱
  isReversed: boolean;
}

export interface RevolveFeature extends BaseFeatureNode {
  type: 'REVOLVE';
  sketchId: string;
  axisRef: string;              // 旋轉軸 (草圖線條 ID 或 基準軸)
  angle: number;                // 旋轉角度 (預設 360 度)
  isReversed: boolean;
  mergeSolids?: boolean;        // 合併結果 (預設 true)
}

export interface GrooveFeature extends BaseFeatureNode {
  type: 'GROOVE';
  sketchId: string;
  axisRef: string;              // 旋轉軸 (草圖線條 ID 或 基準軸)
  angle: number;                // 旋轉切除角度 (預設 360 度)
  isReversed: boolean;
}

export interface FilletFeature extends BaseFeatureNode {
  type: 'FILLET';
  radius: number;
  targetEdges: TopoSubShapeRef[]; // 目標拓撲邊線
}

export interface ChamferFeature extends BaseFeatureNode {
  type: 'CHAMFER';
  distance: number;
  distance2?: number;
  targetEdges: TopoSubShapeRef[];
  refFaceSubShapeRef?: TopoSubShapeRef; // 雙距離倒角指定基準參考面
}

export interface ThickSolidFeature extends BaseFeatureNode {
  type: 'THICK_SOLID';
  thickness: number;
  openingFaces: TopoSubShapeRef[]; // 移除並形成開口的表面 (若為空陣列 [] 則生成封閉中空實體)
}

export interface LinearPatternFeature extends BaseFeatureNode {
  type: 'LINEAR_PATTERN';
  sourceFeatureIds: string[];
  direction: Vector3D;
  directionRef?: string | TopoSubShapeRef; // 自訂方向邊線/草圖線
  isReversed?: boolean;
  count: number;
  spacing: number;
  direction2?: Vector3D;                  // 方向 2 (Direction 2) 雙軸擴展
  direction2Ref?: string | TopoSubShapeRef;
  count2?: number;
  spacing2?: number;
  isReversed2?: boolean;
  skippedInstances?: string[];            // 跳過實例索引鍵，格式 "${i},${j}"
  mergeSolids?: boolean;                  // 預設 true (false 產生獨立多本體 Compound)
}

export interface CircularPatternFeature extends BaseFeatureNode {
  type: 'CIRCULAR_PATTERN';
  sourceFeatureIds: string[];
  axisRef: string;                        // 旋轉軸心 (基準軸或旋轉曲面參照)
  axisSubShapeRef?: TopoSubShapeRef;      // 支援直接點選 3D 直線邊或圓柱面 CYLINDER 萃取中心旋轉軸
  isReversed?: boolean;
  count: number;                          // 實例數量
  totalAngle: number;                     // 總分佈角度 (例如 360 度)
  isEqualSpacing: boolean;                // 等間距分佈
  skippedInstances?: string[];            // 跳過實例索引
  mergeSolids?: boolean;                  // 預設 true
}

export interface MirroredFeature extends BaseFeatureNode {
  type: 'MIRRORED';
  sourceFeatureIds: string[];
  mirrorPlaneRef: TopoSubShapeRef | string; // 鏡射基準面 (基準面 ID 或幾何面參照)
  mergeSolids?: boolean;                  // 預設 true
}

export interface ImportedSolidFeature extends BaseFeatureNode {
  type: 'IMPORTED_SOLID';
  sourceFormat?: 'STEP' | 'BREP' | 'FCSTD';
  sourceFileName?: string;
}

export type FeatureNode =
  | DatumPlaneFeature | DatumLineFeature | DatumPointFeature | CoordinateSystemFeature
  | HelixCurveFeature | SpiralCurveFeature | ProjectedCurveFeature
  | SketchFeature | PadFeature | PocketFeature | HoleFeature
  | RevolveFeature | GrooveFeature | SweepFeature | LoftFeature
  | FilletFeature | ChamferFeature | ThickSolidFeature | DraftFeature
  | RibFeature | BooleanFeature | SplitBodyFeature | EmbossWrapFeature
  | LinearPatternFeature | CircularPatternFeature | MirroredFeature | MoveCopyBodyFeature
  | ImportedSolidFeature
  | SurfaceExtrudeFeature | SurfaceRevolveFeature | SurfaceSweepFeature | SurfaceLoftFeature
  | SurfaceBoundaryFeature | SurfaceFillFeature | SurfaceGeomFillFeature | SurfaceOffsetFeature
  | SurfaceExtendFeature | SurfaceTrimFeature | SurfaceSewFeature
  | SurfaceThickenFeature | CutWithSurfaceFeature | ReplaceFaceFeature; // 共 42 種特徵 (詳見 features.ts L938-981)

/** 判斷特徵節點是否為獨立自由曲面特徵 (SURFACE_SEW / SURFACE_BOUNDARY tryFormSolid===true 除外) */
export function isSurfaceFeature(feat: FeatureNode): feat is SurfaceBodyFeature;
/** 判斷特徵節點是否為 3D 實體特徵 (排除 SKETCH、4 類基準幾何、HELIX/SPIRAL/PROJECTED_CURVE 與純曲面) */
export function isSolidFeature(feat: FeatureNode): boolean;
/** 判斷特徵節點是否為 3D 參考曲線特徵 (HELIX / SPIRAL / PROJECTED_CURVE) */
export function isReferenceCurveFeature(feat: FeatureNode): boolean;
// P0 新增關鍵契約 (types/features.ts)：FeatureScopeMode ('ALL_BODIES' | 'AUTO_SELECTED' | 'SELECTED_BODIES')、
// SetbackVertexSpec (FilletFeature.setbackVertices)、LoftGuideCurveRef / LoftEndConstraint、
// SurfaceSweepFeature (RMF/雙引導線) 與 SurfaceBoundaryFeature (C0/G1/G2 + tryFormSolid)。
```

```ts
// FreeWebCad/src/types/document.ts
import { FeatureNode } from './features';
import { Placement } from './math';

export interface PartBody {
  id: string;
  name: string;
  placement: Placement;
  tipFeatureId: string | null;  // 指向當前實體狀態之頂端特徵 ID
  features: FeatureNode[];      // 特徵序列 (保證拓撲 DAG 順序)
}

export interface DocumentTree {
  id: string;
  name: string;
  unit: 'MMGS' | 'IPS';
  bodies: PartBody[];
  activeBodyId: string;
  rollbackIndex: number;        // Rollback 回溯棒位置 (-1 表示無回溯，維持在最底端)
  variables?: Record<string, {  // 全域設計變數表 (Design Variables / Equations)
    expression: string;
    value: number;
    unit?: 'mm' | 'deg';
    description?: string;
  }>;
}
```

### 2.4 組裝件模型 (`AssemblyInstance`, `AssemblyMate`) (`assembly.ts`)

```ts
// FreeWebCad/src/types/assembly.ts
import { Placement, Matrix4x4 } from './math';
import { TopoSubShapeRef } from './tnp';

export interface AssemblyComponentInstance {
  instanceId: string;
  partDocumentId: string;       // 參照之零件檔案 ID (共用同一個 Shape 記憶體)
  name: string;
  placement: Placement;         // 實例當前於組裝世界之變換
  transformMatrix: Matrix4x4;   // 4x4 矩陣
  isFixed: boolean;             // 是否固定本體 (Ground/Fix)
  color?: [number, number, number];
}

export type MateType =
  | 'COINCIDENT'                // 重合 (面-面共面、軸-軸重合)
  | 'CONCENTRIC'                // 同軸心 (圓柱面-圓柱面)
  | 'PARALLEL'                  // 平行
  | 'PERPENDICULAR'             // 垂直
  | 'DISTANCE'                  // 距離約束
  | 'ANGLE'                     // 角度約束
  | 'LOCK';                     // 相對鎖定

export interface MateTarget {
  instanceId: string;
  subShapeRef: TopoSubShapeRef; // 選定之幾何面、邊、軸或頂點
}

export interface AssemblyMate {
  id: string;
  name: string;
  type: MateType;
  entity1: MateTarget;
  entity2: MateTarget;
  value?: number;               // 針對距離或角度結合之尺寸值
  isFlipped: boolean;           // 反轉法線對齊方向 (Aligned / Anti-Aligned)
  isSuppressed: boolean;
}

export interface InterferenceResult {
  instance1Id: string;
  instance2Id: string;
  hasCollision: boolean;
  interferenceVolume: number;   // 干涉體積 (mm³)
  interferenceMeshBuffer?: ArrayBuffer; // 紅色干涉重疊實體之網格
}
```

### 2.5 零拷貝網格緩衝負載 (`TransferableMeshPayload`) 與 DAG 重算元資料 (`worker-rpc.ts`)

```ts
// FreeWebCad/src/types/worker-rpc.ts
import { BoundingBox3D, Placement } from './math';
import { TopoSubShapeRef } from './tnp';
import { SketchPlaneDefinition } from './sketch';

/**
 * DAG 重算時由 TNPEngine 重定位/修復之特徵狀態更新負載
 */
export interface DAGRepairedFeatureUpdate {
  featureId: string;
  supportFaceRef?: TopoSubShapeRef;
  plane?: SketchPlaneDefinition;
  referenceFace?: TopoSubShapeRef;
  placement?: Placement;
  targetEdges?: TopoSubShapeRef[];
  openingFaces?: TopoSubShapeRef[];
  mirrorPlaneRef?: string | TopoSubShapeRef;
}

export type DAGFeatureStatus = 'SUCCESS' | 'FAILED' | 'SUPPRESSED' | 'ROLLED_BACK' | 'PAUSED';

/**
 * DAG 增量重算完成後之元資料 (含最新實體 Tip ID、TNP 修復特徵清單、診斷與版本控制)
 */
export interface DAGRecomputeMetadata {
  bodyId: string;
  tipFeatureId: string | null;
  repairedFeatures: DAGRepairedFeatureUpdate[];
  featureErrors?: Record<string, string>;
  featureDiagnostics?: Record<string, FeatureValidationDiagnostic>;
  featureStatuses?: Record<string, DAGFeatureStatus>;
  pausedFeatureIds?: Record<string, string>;
  recomputeVersion?: number;
  isGeometryStale?: boolean;
  tnpDiagnostics?: Record<string, TnpFeatureDiagnostic[]>;
  bodyTips?: Record<string, string | null>;
  solidCatalog?: Record<string, SolidCatalogEntry[]>;
  evaluatedDatumLines?: Record<string, EvaluatedDatumLinePose>;
  evaluatedDatumPoints?: Record<string, EvaluatedDatumPointPose>;
  evaluatedCoordSystems?: Record<string, EvaluatedCoordSystemPose>;
}

/**
 * 轉移所有權回傳主執行緒之三角網格與邊線緩衝區
 * 100% 透過 Transferable ArrayBuffer 零拷貝傳遞，零 JSON 負擔！
 */
export interface TransferableMeshPayload {
  featureId: string;
  bodyKind?: 'SOLID' | 'SURFACE' | 'CURVE';
  boundingBox: BoundingBox3D;
  importHealth?: StepImportHealthReport;
  solidSubRanges?: MeshSolidSubRange[];
  faceRanges?: SubShapePrimitiveRange[];      // 嚴格遞增之 0-based 面區間索引 (O(log F) 二分反查)
  edgeRanges?: SubShapePrimitiveRange[];      // 嚴格遞增之 0-based 邊區間索引 (O(log E) 二分反查)
  tessellationMeta?: TessellationMetrics;     // PREVIEW/QUALITY 偏差與解析法線統計
  qualityDiagnostics?: MeshQualityDiagnostics;// 缺面/非有限值/退化/開邊/翻面診斷
  previewDiagnostic?: FeatureValidationDiagnostic; // 三態驗證診斷 (PASSED | FAILED | INCOMPLETE)

  // 1. 表面 Mesh (Face 三角化)
  facePositions: Float32Array;  // [x0, y0, z0, x1, y1, z1, ...]
  faceNormals: Float32Array;    // [nx0, ny0, nz0, ...]
  faceIndices: Uint32Array;     // [i0, i1, i2, ...]
  faceIdMap: Uint32Array;       // 每個三角形對應之局部 FaceIndex (供 Raycast 快速辨識實體面)

  // 2. 輪廓與邊界 LineSegments (Edge 走訪)
  edgePositions: Float32Array;  // 兩點一線段 [x0, y0, z0, x1, y1, z1, ...]
  edgeIdMap: Uint32Array;       // 每個線段對應之局部 EdgeIndex (供 Edge 拾取高亮)

  // 3. 關鍵頂點 (Vertex Points)
  vertexPositions: Float32Array;// [x, y, z, ...]
}
// 完整介面與 STL 製造驗證契約 (StlExportErrorPayload / StlExportOptions / ShellSandbox* / Headless*)
// 請直接參閱 FreeWebCad/src/types/worker-rpc.ts。
```

### 2.6 Worker Comlink RPC 介面規範 (`worker-rpc.ts`)

```ts
// FreeWebCad/src/types/worker-rpc.ts
import { DocumentTree } from './document';
import { FeatureNode } from './features';
import { SketchEntity, SketchConstraint, SketchSolveResult, SketchPlaneDefinition } from './sketch';
import { AssemblyComponentInstance, AssemblyMate, InterferenceResult } from './assembly';

/** CAD 幾何運算核心 Worker API (OpenCASCADE.js) */
export interface CADWorkerAPI {
  /** 初始化 OpenCASCADE WASM 模組 (可傳入重組後之 WASM 二進位 Buffer，或由加載器自動下載) */
  initKernel(wasmBinary?: ArrayBuffer, onProgress?: (progress: number) => void): Promise<boolean>;

  /** 依據 DocumentTree DAG 特徵序列執行重算，回傳最新網格清單 */
  recomputeDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]>;

  /** [P3 Stage 4] 熱回收替補 Worker 後無縫重水合與重算 + 記憶體遙測 */
  rehydrateDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]>;
  getMemoryTelemetry(): Promise<WorkerMemoryTelemetry>;

  /** 特徵建立/編輯即時預覽 (產生黃色半透明網格，不寫入快取；requestSeq 用於搶佔淘汰) */
  generateFeaturePreview(doc: DocumentTree, activeFeature: FeatureNode, requestSeq?: number): Promise<TransferableMeshPayload | null>;

  /** 預覽計算參考基準幾何 (基準軸 / 基準點 / 局部座標系) 之空間姿態 */
  evaluateDatumPreview?(doc: DocumentTree, activeFeature: FeatureNode): Promise<DAGRepairedFeatureUpdate | null>;

  /** 從 .brp (BRep) 二進位或文字串流還原 TopoDS_Shape 並網格化 */
  loadBrepStream(featureId: string, brepBuffer: ArrayBuffer): Promise<TransferableMeshPayload>;

  /** 從 STEP 檔案串流還原實體並網格化 (含 BRepCheck_Analyzer 與自動縫合修復) */
  loadStepStream?(featureId: string, stepBuffer: ArrayBuffer): Promise<TransferableMeshPayload>;

  /** 匯出 STEP AP214 / Binary STL 實體檔案 (STL 含前後雙重驗證與版本核實) */
  exportSTEP(doc: DocumentTree): Promise<ArrayBuffer>;
  exportSTL(doc: DocumentTree, linearDeflection: number, options?: StlExportOptions): Promise<ArrayBuffer>;

  /** [P0 Stage 1 / Task 3.84] 查詢指定 Body 多實體目錄與零拷貝匯出單一 solidKey 為 STEP / STL */
  getSolidCatalog?(bodyId: string): Promise<SolidCatalogEntry[]>;
  exportSolidSTEP(bodyId: string, solidKey: string): Promise<ArrayBuffer>;
  exportSolidSTL(bodyId: string, solidKey: string, linearDeflection: number, options?: StlExportOptions): Promise<ArrayBuffer>;

  /** 將草圖圖元轉為 TopoDS_Wire / TopoDS_Face，存入 ShapeRegistry 並細分回傳網格 */
  tessellateSketchProfile(
    sketchId: string,
    entities: Record<string, SketchEntity>,
    plane: SketchPlaneDefinition
  ): Promise<TransferableMeshPayload>;

  /** [P1 Stage 2] 解析草圖所有閉合輪廓區域 (Regions + 懸掛診斷) */
  resolveSketchContours(
    sketchIdOrEntities: string | SketchEntity[] | Record<string, SketchEntity>,
    entities?: SketchEntity[] | Record<string, SketchEntity>
  ): Promise<{ regions: ContourRegion[]; diagnostics: ContourResolveDiagnostics }>;

  /** 清空指定特徵或全部 ShapeRegistry 記憶體快取 */
  disposeFeatureShape(featureId: string): Promise<void>;
  disposeAll(): Promise<void>;

  /** 取得最近一次 recomputeDocument 之 TNP 修復元資料與實體 Tip ID */
  getLastRecomputeMetadata(): Promise<DAGRecomputeMetadata | null>;

  /** 查詢指定特徵（預設為當前實體 Tip）之精確 OCCT B-Rep 體積與表面積 */
  getBRepMassProperties?(featureId?: string): Promise<BRepMassProperties | null>;

  /** [Shell Sandbox Sprint 1–2] 抽殼隔離沙盒二進位流擷取與結果注入 */
  prepareShellSandboxInput?(doc: DocumentTree, targetFeature: FeatureNode): Promise<ShellSandboxInputPayload | null>;
  injectPrecomputedShellResult?(
    featureId: string, fingerprint: string, shapeBuffer: ArrayBuffer | null,
    format: ShellTransferFormat, errorMessage?: string
  ): Promise<void>;

  /** [Headless Pipeline Phase 1–5] 獨立 Headless Session RPC (完全隔離於 UI 主狀態) */
  initHeadlessSession?(doc: DocumentTree): Promise<{ revision: HeadlessRevisionId; inspection: HeadlessModelInspection | null }>;
  inspectHeadlessModel?(bodyId?: string, options?: HeadlessModelInspectionOptions): Promise<HeadlessModelInspection | null>;
  executeHeadlessCommand?(rawCommand: unknown): Promise<HeadlessTransactionResult>;
  executeHeadlessBatch?(commands: readonly unknown[], options?: HeadlessBatchOptions): Promise<HeadlessBatchResult>;
  rollbackHeadlessSession?(targetRevision: HeadlessRevisionId): Promise<HeadlessRollbackResult>;
  getHeadlessAuditLog?(): Promise<readonly HeadlessAuditLogEntry[]>;
  exportHeadlessSTEP?(bodyId?: string): Promise<ArrayBuffer>;
  exportHeadlessSTL?(bodyId?: string, linearDeflection?: number): Promise<ArrayBuffer>;
  exportHeadlessWCAD?(bodyId?: string, options?: { includeMeshCache?: boolean }): Promise<ArrayBuffer>;
}

/** [Shell Sandbox Sprint 1–2] 隔離抽殼沙盒 Worker API (可隨時硬 terminate()) */
export interface ShellSandboxWorkerAPI {
  initFromModule(wasmModule: WebAssembly.Module): Promise<boolean>;
  initFromBinary(wasmBinary: ArrayBuffer): Promise<boolean>;
  runShellSolidV2(request: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse>;
}

/** 2D 草圖幾何約束求解 Worker API (@salusoft89/planegcs) */
export interface SketchWorkerAPI {
  /** 求解草圖約束並回傳收斂座標與自由度診斷 */
  solveSketch(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>
  ): Promise<SketchSolveResult>;

  /** 欠定義頂點拖曳動態求解 (即時反饋滑鼠拖拉軌跡) */
  dragSolve(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>,
    draggedEntityId: string,
    draggedSubIndex: number,
    targetX: number,
    targetY: number
  ): Promise<SketchSolveResult>;
}

/** 3D 組裝機構與干涉求解 Worker API */
export interface AssemblyWorkerAPI {
  /** 6-DOF 剛體約束機構連動求解 */
  solveKinematics(
    instances: Record<string, AssemblyComponentInstance>,
    mates: Record<string, AssemblyMate>,
    draggedInstanceId?: string,
    deltaMatrix?: number[]
  ): Promise<Record<string, number[]>>; // 回傳各 Instance 最新 4x4 矩陣

  /** 執行組件實體干涉檢查 (AABB 快篩 + BRepAlgoAPI_Common) */
  checkInterference(
    instance1Mesh: TransferableMeshPayload,
    instance2Mesh: TransferableMeshPayload
  ): Promise<InterferenceResult>;
}
```

---

## 第 3 節：前端模組 ⇄ FreeCAD C++ 原始碼精準點讀索引表

在實作前端各模組時，必須遵循「兩段式精準點讀」鐵律。以下為工作區 `FreeCAD-main` 內已驗證存在的精準檔案路徑與核心類別/函式索引：

### 3.1 `.FCStd` 解壓、XML 解析與四元數姿態

| 前端功能需求 | FreeCAD 來源路徑 | 關鍵類別 / 標頭檔 | 核心函式 / 解析邏輯摘要 |
| :--- | :--- | :--- | :--- |
| **`.FCStd` 檔案結構與解壓** | `src/App/Document.cpp` | `App::Document` | `RestoreDocFile(Base::Reader& reader)`：展示 `.FCStd` 內部為標準 ZIP 封裝，依序包含 `Document.xml`（物件與屬性）、`GuiDocument.xml`（色彩視圖）與各形體 `.brp` 檔案。 |
| **`Placement` 四元數與位置解析** | `src/App/PropertyGeo.cpp` | `App::PropertyPlacement` | `Save()` 與 `Restore()`（L843-L890）：屬性格式為 `<PropertyPlacement Px=".." Py=".." Pz=".." Q0=".." Q1=".." Q2=".." Q3=".." A=".." Ox=".." Oy=".." Oz=".."/>`。其中 `(Px, Py, Pz)` 為位置向量，`(Q0, Q1, Q2, Q3)` 即為 `(x, y, z, w)` 四元數。 |
| **`App::Part` 容器階層** | `src/App/Part.h`<br>`src/App/Part.cpp` | `App::Part` | `OriginGroupExtension`：定義零組件階層容器，包含預設原點（`Origin`）、基準面集合與子零件/主體關聯。 |
| **`PartDesign::Body` 主體結構** | `src/Mod/PartDesign/App/Body.h`<br>`src/Mod/PartDesign/App/Body.cpp` | `PartDesign::Body` | `Tip` 屬性（L45-L70）：代表當前實體頂端特徵；`Group`：有序特徵鏈。提供回溯（Rollback）與單一連續實體約束驗證。 |
| **`.brp` 實體串流載入** | `src/Mod/Part/App/TopoShape.cpp` | `Part::TopoShape` | `importBrep(std::istream& str)`（L808-L824）：透過 `BRep_Builder aBuilder; BRepTools::Read(aShape, str, aBuilder);` 達成 100% 無損 B-Rep 實體還原。 |
| **封閉輪廓成面演算法** | `src/Mod/Part/App/FaceMakerBuildFace.h`<br>`src/Mod/Part/App/FaceMakerBullseye.cpp` | `Part::FaceMakerBuildFace`<br>`Part::FaceMakerBullseye` | `collectBoundedFaces()` / `Build()`：剖析外圍邊界與內部島嶼洞孔，自動識別槽口與同心圓洞孔並嵌套為單一帶孔 `TopoDS_Face`。 |

### 3.2 Sketcher 草圖工作台與 `planegcs` 求解映射

本專案採用之 `@salusoft89/planegcs` 與 FreeCAD `Sketcher/App/planegcs` 完全同源：

| 前端草圖約束 / 圖元 | FreeCAD 來源路徑 | 關鍵類別與列舉 | 求解器底層方法與參數映射 |
| :--- | :--- | :--- | :--- |
| **求解器核心系統** | `src/Mod/Sketcher/App/planegcs/GCS.h`<br>`src/Mod/Sketcher/App/planegcs/GCS.cpp` | `GCS::System` | `System::solve_BFGS()`、`System::solve_LM()`、`System::solve_DL()`。提供自由度分析 `dofs` 與診斷 `identifyConflictingRedundantConstraints()`。 |
| **草圖基礎圖元參數結構** | `src/Mod/Sketcher/App/planegcs/Geo.h` | `GCS::Point`, `GCS::Line`, `GCS::Circle`, `GCS::Arc` | `Point(double* px, double* py)`：所有圖元均持有未知數 double 指標，透過指標位址共享達成連動求解。 |
| **圓錐曲線圖元結構** | `src/Mod/Sketcher/App/planegcs/Geo.h` | `GCS::Ellipse`, `GCS::ArcOfEllipse`, `GCS::Hyperbola`, `GCS::Parabola` | 註冊中心/頂點座標 `(x, y)`、半長/短軸 `(r1, r2)`、焦距 `f`、傾角 `rot` 與起終參數，直接映射至 GCS 方程式。 |
| **B-Spline 自由曲線結構** | `src/Mod/Sketcher/App/planegcs/Geo.h`<br>`src/Mod/Sketcher/App/planegcs/BSpline.h` | `GCS::BSpline` | 註冊 $N$ 個控制頂點 Poles $(P_0, \dots, P_{n})$ 為 `GCS::Point` 實例，由 De Boor 演算法插值並維持 C0/C1/C2 連續性。 |
| **約束型別常數** | `src/Mod/Sketcher/App/planegcs/Constraints.h` | `GCS::ConstraintType` (L49-L88) | `Equal` (1), `Difference` (2), `P2PDistance` (3), `P2PAngle` (4), `P2LDistance` (5), `PointOnLine` (6), `Parallel` (8), `Perpendicular` (9), `TangentCircumf` (12), `EqualLineLength` (25)。 |
| **重合與等長約束** | `src/Mod/Sketcher/App/planegcs/GCS.h` | `GCS::System` | `addConstraintEqual(double* p1, double* p2, int tagId)`。 |
| **點對點距離與尺寸** | `src/Mod/Sketcher/App/planegcs/GCS.h` | `GCS::System` | `addConstraintP2PDistance(Point& p1, Point& p2, double* distance, int tagId)`。 |
| **平行與垂直約束** | `src/Mod/Sketcher/App/planegcs/GCS.h` | `GCS::System` | `addConstraintParallel(Line& l1, Line& l2, int tagId)`、`addConstraintPerpendicular(Line& l1, Line& l2, int tagId)`。 |
| **圓錐/自由曲線相切與同心** | `src/Mod/Sketcher/App/planegcs/Constraints.cpp` | `GCS::ConstraintTangentCircumf`<br>`GCS::ConstraintPointOnCurve` | 求解直線與橢圓/B-Spline 切點法線正交殘差；同心約束綁定中心座標與對稱軸向；`POINT_ON_CURVE` 依代數曲線方程式求解。 |
| **圓錐曲線專屬約束** | `src/Mod/Sketcher/App/planegcs/Constraints.h` | `GCS::System` | `EQUAL_RADII`（綁定長短軸雙參數 Equal）、`EQUAL_FOCUS`（綁定拋物線焦距 f）、`TANGENT_AT_KNOT`（限制 B-Spline 邊界切線方向向量）。 |
| **滑鼠欠定義動態拖曳** | `src/Mod/Sketcher/App/planegcs/GCS.h` | `GCS::SpecialTag` (L101-L105) | `DefaultTemporaryConstraint = -1`：拖曳時暫時加入 tag 為 -1 的低優先級暫存目標約束（支援直線端點、圓弧半徑、橢圓軸向握把、B-Spline 控制頂點），求解後立即呼叫 `clearByTag(-1)` 清理。 |
| **草圖自由度 (DOF) 分析** | `src/Mod/Sketcher/App/planegcs/GCS.cpp` | `GCS::System::dofs` | 精確 DOF 計算：點 2、線 4、圓 3、圓弧 5、槽口 4、橢圓 5、橢圓弧 7、雙曲線 5、雙曲線弧 7、拋物線 4、拋物線弧 6、B-Spline $2 \times N$（$N$ 為 Poles 數量）。扣除有效獨立約束數即為系統剩餘 DOF。 |

### 3.3 PartDesign 參數化特徵、布林與 TNP 拓撲命名保護

| 前端特徵動作 | FreeCAD 來源路徑 | 關鍵類別 | 核心演算法與 OCCT 銜接 |
| :--- | :--- | :--- | :--- |
| **伸長填料 (Pad)** | `src/Mod/PartDesign/App/FeaturePad.cpp`<br>`src/Mod/PartDesign/App/FeatureExtrude.cpp` | `PartDesign::Pad`<br>`PartDesign::FeatureExtrude` | 讀取草圖平面法向，計算雙向距離與對稱長度，呼叫 `BRepPrimAPI_MakePrism` 生成柱體後，以 `FCBRepAlgoAPI_Fuse` 與基礎實體熔接。 |
| **伸長除料 (Pocket)** | `src/Mod/PartDesign/App/FeaturePocket.cpp` | `PartDesign::Pocket` | 建立柱體工具實體後，以 `FCBRepAlgoAPI_Cut` 執行差集挖槽。支援 `ThroughAll`（依模型整體 BoundingBox 最大跨距延伸切除）。 |
| **旋轉填料 / 除料** | `src/Mod/PartDesign/App/FeatureRevolution.cpp`<br>`src/Mod/PartDesign/App/FeatureRevolved.cpp` | `PartDesign::Revolution` | 依指定草圖線段提取旋轉軸 `gp_Ax1`，呼叫 `BRepPrimAPI_MakeRevol` 執行角度旋轉（預設 360°），並依填料/除料執行 Fuse 或 Cut。 |
| **圓角特徵 (Fillet)** | `src/Mod/PartDesign/App/FeatureFillet.cpp`<br>`src/Mod/Part/App/FeatureFillet.cpp` | `PartDesign::Fillet` | 走訪目標邊線索引，呼叫 `BRepFilletAPI_MakeFillet::Add(radius, edge)` 產生連續光滑過渡曲面。 |
| **倒角特徵 (Chamfer)** | `src/Mod/PartDesign/App/FeatureChamfer.cpp` | `PartDesign::Chamfer` | 走訪邊線並關聯相鄰基準面，呼叫 `BRepFilletAPI_MakeChamfer::Add(dist, edge)` 或雙距離多載建立斜角。 |
| **薄殼掏空 (Shell)** | `src/Mod/Part/App/TopoShape.cpp` | `Part::TopoShape` | `makeThickSolid()`（L3251-L3273）：使用 `BRepOffsetAPI_MakeThickSolid::MakeThickSolidByJoin`，傳入需移除的表面列表與指定厚度。 |
| **線性 / 環狀陣列** | `src/Mod/PartDesign/App/FeatureLinearPattern.cpp`<br>`src/Mod/PartDesign/App/FeaturePolarPattern.cpp` | `LinearPattern`<br>`PolarPattern` | 計算偏移矩陣 `gp_Trsf`，呼叫 `BRepBuilderAPI_Transform` 複製形體並以 `BRepAlgoAPI_Fuse` 多重合併。 |
| **拓撲命名保護 (TNP)** | `src/App/ElementNamingUtils.h`<br>`src/Mod/Part/App/TopoShapeOpCode.h` | `Data::ElementNameConstants` | 借鑑其語意標籤規則：`;:G`（生成）、`;:M`（修改）、`;:H`（雜湊識別碼），在特徵前後追蹤幾何面不變量。 |

### 3.4 Assembly 組裝機構與 6-DOF 自由度方程式

| 前端組裝功能 | FreeCAD 來源路徑 | 關鍵類別 | 數值方程式與演算參照 |
| :--- | :--- | :--- | :--- |
| **組裝件主體與階層** | `src/Mod/Assembly/App/AssemblyObject.cpp`<br>`src/Mod/Assembly/App/AssemblyLink.cpp` | `Assembly::AssemblyObject`<br>`Assembly::AssemblyLink` | 管理零部件的樹狀連結 (`App::Link`) 與相對 Placement 四元數矩陣變換。 |
| **標準接頭約束 (Joints)** | `src/Mod/Assembly/App/JointObject.py`<br>`src/Mod/Assembly/App/UtilsAssembly.py` | `JointObject` | 定義重合（Fixed 6-DOF）、旋轉轉動副（Revolute 1-DOF）、圓柱滑動副（Cylindrical 2-DOF）、滑塊移動副（Slider 1-DOF）之齊次座標變換方程式。 |
| **實體碰撞干涉檢查** | `src/Mod/Part/App/FCBRepAlgoAPI_Common.cpp` | `Part::FCBRepAlgoAPI_Common` | 先計算實例 BoundingBox 之 AABB 是否交疊（快篩），若交疊則將兩形體置入相同世界座標系，呼叫 `BRepAlgoAPI_Common` 計算布林交集實體；若交集體積大於零則回報干涉。 |

---

## 第 4 節：前端幾何動作 ⇄ OCCT `.hxx` 標頭檔與 `opencascade.js` 多載簽章速查表

在 `opencascade.js` Emscripten 綁定中，C++ 建構子與多載方法會產生帶有 `_數字` 的後綴。以下簽章全部依據 OCCT 7.8 標頭檔規範整理，**禁止臆測其他名稱**：

### 4.1 基礎幾何與空間轉換 (`gp_*`, `TopLoc_*`)

```ts
// 1. 三維空間點 gp_Pnt (gp_Pnt.hxx)
const p0 = new oc.gp_Pnt_1(); // 預設原點 (0, 0, 0)
const p1 = new oc.gp_Pnt_3(x, y, z); // 指定三軸座標 (Standard_Real, Standard_Real, Standard_Real)

// 2. 三維空間向量 gp_Vec (gp_Vec.hxx)
const v0 = new oc.gp_Vec_1(); // 預設零向量 (0, 0, 0)
const v1 = new oc.gp_Vec_4(x, y, z); // 指定座標分量
const v2 = new oc.gp_Vec_2(p1, p2); // 兩點差向量 (Point1 -> Point2)

// 3. 三維方向單位向量 gp_Dir (gp_Dir.hxx)
const d0 = new oc.gp_Dir_1(); // 預設 +Z 方向 (0, 0, 1)
const d1 = new oc.gp_Dir_4(x, y, z); // 自動正規化為長度 1 的單位方向
const d2 = new oc.gp_Dir_2(vec); // 從向量轉為單位方向

// 4. 定向軸線 gp_Ax1 (gp_Ax1.hxx，常用於旋轉特徵與鏡射軸)
const ax1_default = new oc.gp_Ax1_1(); // 原點與 +Z 軸
const ax1 = new oc.gp_Ax1_2(pnt, dir); // 通過 pnt 點，沿著 dir 方向之軸線

// 5. 局部直角座標系 gp_Ax2 / gp_Ax3 (gp_Ax2.hxx, gp_Ax3.hxx，常用於基準面與圓弧成形)
const ax2 = new oc.gp_Ax2_3(originPnt, normalDir, xDir); // 指定原點、主法向 Z、以及 X 軸正向
const ax3 = new oc.gp_Ax3_1(); // 預設全局座標系
const ax3_custom = new oc.gp_Ax3_3(originPnt, normalDir, xDir);

// 6. 三維幾何變換 gp_Trsf (gp_Trsf.hxx，用於平移、旋轉、鏡射、矩陣映射)
const trsf = new oc.gp_Trsf_1(); // 單位矩陣 (Identity)
trsf.SetTranslation_1(vec); // 平移向量 (const gp_Vec&)
trsf.SetRotation_1(ax1, angleInRad); // 繞軸旋轉 (const gp_Ax1&, Standard_Real)
trsf.SetMirror_1(originPnt); // 對稱於點鏡射 (const gp_Pnt&)
trsf.SetMirror_2(ax1); // 對稱於軸鏡射 (const gp_Ax1&)
trsf.SetMirror_3(ax2); // 對稱於平面鏡射 (const gp_Ax2&)
trsf.SetScale(originPnt, scaleFactor); // 縮放 (const gp_Pnt&, Standard_Real)

// 7. 拓撲形體位置 TopLoc_Location (TopLoc_Location.hxx)
const loc_identity = new oc.TopLoc_Location_1();
const loc = new oc.TopLoc_Location_2(trsf); // 包裝 gp_Trsf 為拓撲位置
```

### 4.2 2D 輪廓與空間線框成面 (`BRepBuilderAPI_*`)

```ts
// 1. 直線與空間線段成邊 BRepBuilderAPI_MakeEdge (BRepBuilderAPI_MakeEdge.hxx)
const mkEdge_line = new oc.BRepBuilderAPI_MakeEdge_2(pnt1, pnt2); // 兩端點連線
const edge_line: oc.TopoDS_Edge = mkEdge_line.Edge();

// 2. 圓弧成邊 (從幾何曲線 Handle_Geom_Curve)
// 先透過 GC_MakeArcOfCircle 生成 Geom_TrimmedCurve
const mkArc = new oc.GC_MakeArcOfCircle_4(startPnt, midPnt, endPnt);
if (mkArc.IsDone()) {
  const curveHandle = mkArc.Value(); // Handle_Geom_TrimmedCurve
  const mkEdge_arc = new oc.BRepBuilderAPI_MakeEdge_24(curveHandle);
  const edge_arc = mkEdge_arc.Edge();
}

// 3. 完整封閉圓成邊
const gp_circ = new oc.gp_Circ_2(ax2, radius); // 建立圓 (gp_Ax2, Standard_Real)
const mkEdge_circle = new oc.BRepBuilderAPI_MakeEdge_8(gp_circ);
const edge_circle = mkEdge_circle.Edge();

// 3.1 完整封閉橢圓成邊 gp_Elips (gp_Elips.hxx, BRepBuilderAPI_MakeEdge.hxx)
const elips = new oc.gp_Elips_2(ax2, majorRadius, minorRadius);
const mkEdge_elips = new oc.BRepBuilderAPI_MakeEdge_12(elips);
const edge_elips = mkEdge_elips.Edge();

// 3.2 橢圓弧成邊 GC_MakeArcOfEllipse (GC_MakeArcOfEllipse.hxx)
const mkArcElips = new oc.GC_MakeArcOfEllipse_1(elips, startAngle, endAngle, true);
const edge_arcElips = new oc.BRepBuilderAPI_MakeEdge_24(mkArcElips.Value()).Edge();

// 3.3 雙曲弧成邊 gp_Hypr / GC_MakeArcOfHyperbola (gp_Hypr.hxx, GC_MakeArcOfHyperbola.hxx)
const hypr = new oc.gp_Hypr_2(ax2, majorRadius, minorRadius);
const mkArcHypr = new oc.GC_MakeArcOfHyperbola_1(hypr, startParam, endParam, true);
const edge_arcHypr = new oc.BRepBuilderAPI_MakeEdge_24(mkArcHypr.Value()).Edge();

// 3.4 拋物弧成邊 gp_Parab / GC_MakeArcOfParabola (gp_Parab.hxx, GC_MakeArcOfParabola.hxx)
const parab = new oc.gp_Parab_2(ax2, focalLength);
const mkArcParab = new oc.GC_MakeArcOfParabola_1(parab, startParam, endParam, true);
const edge_arcParab = new oc.BRepBuilderAPI_MakeEdge_24(mkArcParab.Value()).Edge();

// 3.5 B-Spline 自由曲線成邊 Geom_BSplineCurve (Geom_BSplineCurve.hxx)
const bsplineCurve = new oc.Geom_BSplineCurve_2(polesArray, weightsArray, knotsArray, multsArray, degree, periodic, false);
const edge_bspline = new oc.BRepBuilderAPI_MakeEdge_24(new oc.Handle_Geom_Curve_2(bsplineCurve)).Edge();

// 4. 連續邊線組裝線框 BRepBuilderAPI_MakeWire (BRepBuilderAPI_MakeWire.hxx)
const mkWire = new oc.BRepBuilderAPI_MakeWire_1();
mkWire.Add_1(edge1); // 加入邊線 (const TopoDS_Edge&)
mkWire.Add_1(edge2);
if (mkWire.IsDone()) {
  const wire: oc.TopoDS_Wire = mkWire.Wire();
}

// 5. 封閉線框生成平面 BRepBuilderAPI_MakeFace (BRepBuilderAPI_MakeFace.hxx)
// 情況 A：單一外圍封閉線框直接成面
const mkFace = new oc.BRepBuilderAPI_MakeFace_15(outerWire, true); // (const TopoDS_Wire&, OnlyPlane=true)
const baseFace: oc.TopoDS_Face = mkFace.Face();

// 情況 B：外圍面嵌套內部島嶼洞孔 (Holes)
const mkFaceWithHoles = new oc.BRepBuilderAPI_MakeFace_15(outerWire, true);
let currentFace = mkFaceWithHoles.Face();
for (const innerHoleWire of innerHoleWires) {
  const mkFaceHole = new oc.BRepBuilderAPI_MakeFace_17(currentFace, innerHoleWire);
  currentFace = mkFaceHole.Face();
}
```

### 4.3 實體特徵造型 (`BRepPrimAPI_*`)

```ts
// 1. 伸長填料 / 除料柱體 BRepPrimAPI_MakePrism (BRepPrimAPI_MakePrism.hxx)
// (const TopoDS_Shape& S, const gp_Vec& V, Standard_Boolean Copy=false, Standard_Boolean Canonize=true)
const mkPrism = new oc.BRepPrimAPI_MakePrism_1(profileFace, extrudeVec, false, true);
if (mkPrism.IsDone()) {
  const prismSolid: oc.TopoDS_Shape = mkPrism.Shape();
}

// 2. 旋轉實體 BRepPrimAPI_MakeRevol (BRepPrimAPI_MakeRevol.hxx)
// 情況 A：指定旋轉軸與弧度角 (const TopoDS_Shape& S, const gp_Ax1& A, Standard_Real D, Standard_Boolean Copy=false)
const mkRevol = new oc.BRepPrimAPI_MakeRevol_1(profileFace, rotAx1, angleRad, false);

// 情況 B：旋轉完整 360 度 (const TopoDS_Shape& S, const gp_Ax1& A, Standard_Boolean Copy=false)
const mkRevol360 = new oc.BRepPrimAPI_MakeRevol_2(profileFace, rotAx1, false);
const revolSolid: oc.TopoDS_Shape = mkRevol.Shape();

// 3. 圓錐實體建構 BRepPrimAPI_MakeCone (Task 3.45 Hole 鑽孔尖角/皿頭錐體)
// (const gp_Ax2& Axes, Standard_Real R1, Standard_Real R2, Standard_Real H)
const mkCone = new oc.BRepPrimAPI_MakeCone_3(holeAx2, tipRadius, 0, tipHeight);
mkCone.Build();
const coneSolid: oc.TopoDS_Shape = mkCone.Shape();

// 4. 路徑掃掠 BRepOffsetAPI_MakePipe / BRepOffsetAPI_MakePipeShell (Task 3.46 Sweep，已實機驗證)
// 基礎掃掠：(const TopoDS_Wire& Spine, const TopoDS_Shape& Profile)
const mkPipe = new oc.BRepOffsetAPI_MakePipe_1(spineWire, profileFace);
mkPipe.Build();
// 進階殼層掃掠（支援 Frenet / 轉角過渡）：
const mkPipeShell = new oc.BRepOffsetAPI_MakePipeShell(spineWire);
mkPipeShell.SetMode_1(true); // Frenet 模式
mkPipeShell.SetTransitionMode(oc.BRepBuilderAPI_TransitionMode.BRepBuilderAPI_RoundCorner);
mkPipeShell.Add_1(profileWire, false, false);
mkPipeShell.Build();
mkPipeShell.MakeSolid();
const pipeSolid: oc.TopoDS_Shape = mkPipeShell.Shape();

// 5. 多截面放樣 BRepOffsetAPI_ThruSections (Task 3.47 Loft，已實機驗證：建構子無 _1 後綴)
// (Standard_Boolean isSolid=false, Standard_Boolean ruled=false, Standard_Real pres3d=1e-6)
const mkLoft = new oc.BRepOffsetAPI_ThruSections(true, isRuled, 1e-6);
mkLoft.AddWire(sectionWire1);
mkLoft.AddWire(sectionWire2);
mkLoft.CheckCompatibility(true);
mkLoft.Build();
const loftSolid: oc.TopoDS_Shape = mkLoft.Shape();

// 6. 3D 螺旋曲線與防扭轉輔助脊線掃掠 (Task 3.53 Helix + SetMode_5，已實機驗證)
const cyl = new oc.Geom_CylindricalSurface_1(ax3, radius);
const line2d = new oc.Geom2d_Line_3(p2d, d2d);
const mkHelixEdge = new oc.BRepBuilderAPI_MakeEdge_31(hLine2d, hSurf, 0, segLen);
const helixEdge = mkHelixEdge.Edge();
oc.BRepLib.BuildCurve3d(helixEdge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 0);
// 錐度/變螺距螺旋：new oc.GeomAPI_PointsToBSpline_2(ptsArray, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, 1e-3)
const mkPipeHelix = new oc.BRepOffsetAPI_MakePipeShell(helixWire);
mkPipeHelix.SetMode_5(auxAxisWire, true, oc.BRepFill_TypeOfContact.BRepFill_NoContact);
mkPipeHelix.Add_1(profileWire, false, false);
mkPipeHelix.Build();
mkPipeHelix.MakeSolid();
```

### 4.4 實體布林運算與同域面統一 (`BRepAlgoAPI_*`, `ShapeUpgrade_UnifySameDomain`)

```ts
// 注意：經實測 public/occ/opencascade.wasm，BRepAlgoAPI_* 未綁定 SetFuzzyValue，嚴禁臆測呼叫！
// 正確做法：在 Build() 後呼叫 SimplifyResult(unifyEdges, unifyFaces, angularTol) 並搭配 ShapeUpgrade_UnifySameDomain_2

// 1. 布林聯集 (Fuse) - BRepAlgoAPI_Fuse.hxx
// (const TopoDS_Shape& S1, const TopoDS_Shape& S2)
const mkFuse = new oc.BRepAlgoAPI_Fuse_3(baseSolid, toolSolid);
mkFuse.Build();
if (mkFuse.IsDone()) {
  mkFuse.SimplifyResult(true, true, 1e-4);
  const fusedShape: oc.TopoDS_Shape = mkFuse.Shape();
}

// 2. 布林差集 (Cut) - BRepAlgoAPI_Cut.hxx (用於除料 Pocket / 旋轉切除 Groove / Hole)
const mkCut = new oc.BRepAlgoAPI_Cut_3(baseSolid, toolSolid);
mkCut.Build();
if (mkCut.IsDone()) {
  mkCut.SimplifyResult(true, true, 1e-4);
  const cutShape: oc.TopoDS_Shape = mkCut.Shape();
}

// 3. 布林交集 (Common) - BRepAlgoAPI_Common.hxx (用於干涉碰撞體積檢驗與多實體交集)
const mkCommon = new oc.BRepAlgoAPI_Common_3(solidA, solidB);
mkCommon.Build();
if (mkCommon.IsDone()) {
  mkCommon.SimplifyResult(true, true, 1e-4);
  const commonShape: oc.TopoDS_Shape = mkCommon.Shape();
}

// 4. 獨立同域面與內部接縫消除 ShapeUpgrade_UnifySameDomain_2 (Task 3.43 陣列/鏡射合併結果核心)
// (const TopoDS_Shape& aShape, Standard_Boolean unifyEdges=true, Standard_Boolean unifyFaces=true, Standard_Boolean concatBSplines=false)
const unifier = new oc.ShapeUpgrade_UnifySameDomain_2(shape, true, true, false);
unifier.SetLinearTolerance(1e-4);
unifier.SetAngularTolerance(1e-4);
unifier.Build();
const cleanUnifiedShape: oc.TopoDS_Shape = unifier.Shape();
```

### 4.5 修飾幾何與幾何屬性量測 (`BRepFilletAPI_*`, `BRepOffsetAPI_*`, `BRepGProp`)

```ts
// 1. 三維圓角 BRepFilletAPI_MakeFillet (BRepFilletAPI_MakeFillet.hxx)
// 注意：本 WASM build 僅單一建構子，無 _1 後綴！(const TopoDS_Shape& S, ChFi3d_FilletShape FShape=ChFi3d_Rational)
const mkFillet = new oc.BRepFilletAPI_MakeFillet(baseSolid, oc.ChFi3d_FilletShape.ChFi3d_Rational);
// 固定半徑 (Standard_Real Radius, const TopoDS_Edge& E)
mkFillet.Add_2(radius, targetEdge);
// 變化半徑起終點 (Task 3.52)：Add_3(r1, r2, targetEdge)
// 變化半徑多站點 (Task 3.52)：const arr = new oc.TColgp_Array1OfPnt2d_2(1, pts.length); arr.SetValue(i+1, new oc.gp_Pnt2d_3(u, r)); mkFillet.Add_5(arr, targetEdge);
mkFillet.Build(); // 無參數 (本 WASM build 無 Message_ProgressRange_1)
if (mkFillet.IsDone()) {
  const filletSolid: oc.TopoDS_Shape = mkFillet.Shape();
}
// 容差調校與 ComputedSurface 擷取 / ShapeFix_Shape_2 修復 (Task 3.70，已實機驗證)：
// mkFillet.SetParams(tang, tolesp, tol2d, tolapp3d, tol2d2, fleche);
// const status = mkFillet.StripeStatus(ic); const nSurf = mkFillet.NbComputedSurfaces(ic);
// const hSurf = mkFillet.ComputedSurface(ic, is); // 回傳 Handle_Geom_Surface，可直接傳入 BRepBuilderAPI_MakeFace_8
// const sfs = new oc.ShapeFix_Shape_2(shape); sfs.Perform(new oc.Handle_Message_ProgressIndicator_1());

// 2. 三維倒角 BRepFilletAPI_MakeChamfer (BRepFilletAPI_MakeChamfer.hxx)
// 注意：本 WASM build 僅單一建構子，無 _1 後綴！(const TopoDS_Shape& S)
const mkChamfer = new oc.BRepFilletAPI_MakeChamfer(baseSolid);
// 等距倒角 (Standard_Real Dis, const TopoDS_Edge& E)
mkChamfer.Add_2(chamferDistance, targetEdge);
// 非對稱雙距離倒角 (Standard_Real Dis1, Standard_Real Dis2, const TopoDS_Edge& E, const TopoDS_Face& F)
// mkChamfer.Add_3(dist1, dist2, targetEdge, refFace);
mkChamfer.Build(); // 無參數
if (mkChamfer.IsDone()) {
  const chamferSolid: oc.TopoDS_Shape = mkChamfer.Shape();
}

// 3. 薄殼掏空 BRepOffsetAPI_MakeThickSolid (BRepOffsetAPI_MakeThickSolid.hxx)
const mkShell = new oc.BRepOffsetAPI_MakeThickSolid_1();
// 建立 TopTools_ListOfShape 放開口面
const closingFaces = new oc.TopTools_ListOfShape_1();
for (const face of openingFaces) {
  closingFaces.Append_1(face);
}
// MakeThickSolidByJoin(S, closingFaces, offset, tol, mode, intersection, selfInter, joinType, removeIntEdges) 共 9 個參數
mkShell.MakeThickSolidByJoin(
  baseSolid,
  closingFaces,
  -thickness, // 負數代表向內掏空
  1e-3,       // 公差 (tol)
  oc.BRepOffset_Mode.BRepOffset_Skin,
  false,
  false,
  oc.GeomAbs_JoinType.GeomAbs_Arc,
  false
);
if (mkShell.IsDone()) {
  const shellSolid: oc.TopoDS_Shape = mkShell.Shape();
}

// 4. 實體側面拔模 BRepOffsetAPI_DraftAngle (BRepOffsetAPI_DraftAngle.hxx，用於 PadFeature.draftAngle)
const mkDraft = new oc.BRepOffsetAPI_DraftAngle_2(prismSolid);
// (const TopoDS_Face& F, const gp_Dir& Direction, Standard_Real AngleRad, const gp_Pln& NeutralPlane, Standard_Boolean Flag=true)
mkDraft.Add(lateralFace, pullDir, angleRad, neutralPln, true);
mkDraft.Build();
if (mkDraft.IsDone()) {
  const draftedSolid: oc.TopoDS_Shape = mkDraft.Shape();
}

// 5. 幾何質量、面積、長度與質心量測 BRepGProp / GProp_GProps (用於 TNPEngine 與質量屬性)
// 注意：SurfaceProperties_1 與 LinearProperties 於本 WASM build 強制要求 4 個參數 (shape, props, skipShared, useTriangulation)！
const props = new oc.GProp_GProps_1();
oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
const area = props.Mass();
const com = props.CentreOfMass(); // 回傳新 gp_Pnt 實例，必須納入 OCCTScope 或手動 .delete()！

// 6. 自由曲面建立、編修與實曲混合 (Task 3.54 ～ 3.55 Surface/，已實機驗證)
const mkFill = new oc.BRepOffsetAPI_MakeFilling(3, 15, 2, false, 1e-4, 1e-4, 1e-2, 0.1, 8, 9);
mkFill.Add_1(edge, oc.GeomAbs_Shape.GeomAbs_C0, true); // 亦支援 Add_2(edge, supportFace, G1/G2, true) 與 Add_4(gpPnt)
mkFill.Build();
const gf = new oc.GeomFill_BSplineCurves_1();
gf.Init_3(c1, c2, c3, c4, oc.GeomFill_FillingStyle.GeomFill_CoonsStyle); // 亦支援 Init_1 (2邊), Init_2 (3邊)
const coonsFace = new oc.BRepBuilderAPI_MakeFace_8(new oc.Handle_Geom_Surface_2(gf.Surface().get()), 1e-6).Face();
const outExtFace = new oc.TopoDS_Face(); // 無 _1 後綴
oc.BRepLib.ExtendFace(face, extDist, true, true, true, true, outExtFace);
const sew = new oc.BRepBuilderAPI_Sewing(tol, true, true, true, false);
sew.Perform(new oc.Handle_Message_ProgressIndicator_1()); // 強制要求 1 個 ProgressIndicator 參數

// 7. 實體分割/布林碎片、分模線分割與曲面包覆浮雕 (Task 3.57 ～ 3.60，已實機驗證)
const gfBuilder = new oc.BRepAlgoAPI_BuilderAlgo_1();
gfBuilder.SetArguments(argList); // General Fuse 交集碎片化 (BOOLEAN_FRAGMENTS)
gfBuilder.Build();
const splitShape = new oc.BRepFeat_SplitShape_2(baseSolid);
splitShape.Add_3(projectedWire, targetFace); // 沿分模線/蝕刻線分割表面 (PARTING_LINE / SCRIBE)
splitShape.Build();
const proj = new oc.BRepProj_Projection_1(wire, targetFace, pullDir); // 沿拉模方向投影 Wire 至曲面
const uvBSpline = new oc.Geom2d_BSplineCurve_1(poles2d, knots, mults, degree, false); // 2D UV 等弧長包覆曲線
const cylSurf = new oc.Geom_CylindricalSurface_1(ax3, effRadius); // 同心柱面浮雕/凹雕偏置
const offSurf = new oc.Geom_OffsetSurface(baseSurfHandle, offsetDist, true); // 自由曲面法向等距偏置
const sewSolid = oc.TopoDS.Solid_1(new oc.BRepBuilderAPI_MakeSolid_3(oc.TopoDS.Shell_1(sew.SewedShape())).Shape());
oc.BRepLib.OrientClosedSolid(sewSolid);
const thick = new oc.BRepOffsetAPI_MakeThickSolid_1();
thick.MakeThickSolidBySimple(surfaceShape, signedThickness); // 須搭配 OrientClosedSolid 翻正有號體積
const splitter = new oc.BRepAlgoAPI_Splitter_1();
splitter.SetArguments(argsList); splitter.SetTools(toolsList); splitter.Build();

// 7. Stage 8 擴充核心類別（經 opencascade.wasm binary 存在性確認；實作時須依 opencascade.wasm.js 或點讀單一 .hxx 核對方法多載後綴）
// - Task 3.57 布林碎片與一般化融合：BRepAlgoAPI_BuilderAlgo_1 / _2
// - Task 3.58 分模線沿面分割與投影：BRepFeat_SplitShape_2 + BRepProj_Projection_1 + GeomProjLib
// - Task 3.60 柱面/錐面等弧長 UV 展開與 2D pcurve：Geom_CylindricalSurface + Geom_ConicalSurface + Geom2d_BSplineCurve + Geom_OffsetSurface + BRepLib.BuildCurve3d
```

### 4.6 網格細分與三角剖分提取 (`BRepMesh_*`, `BRep_Tool`, `BRepAdaptor_*`)

```ts
// 1. 執行 B-Rep 幾何多邊形細分
// (const TopoDS_Shape& S, Standard_Real LinDeflection, Standard_Boolean isRelative, Standard_Real AngDeflection, Standard_Boolean InParallel)
const linDeflection = 0.1; // 弦高誤差 (mm)
const angDeflection = 0.4; // 角度誤差 (rad 約 23°)
scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, linDeflection, false, angDeflection, true));

// 2. 走訪表面並提取 Poly_Triangulation 網格
const faceExp = new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
const loc = new oc.TopLoc_Location_1();

while (faceExp.More()) {
  const currentShape = faceExp.Current();
  const face = oc.TopoDS.Face_1(currentShape);
  const triangulationHandle = oc.BRep_Tool.Triangulation(face, loc);
  if (!triangulationHandle.IsNull()) {
    const triangulation = triangulationHandle.get();
    const nbNodes = triangulation.NbNodes();
    const nbTriangles = triangulation.NbTriangles();

    // 注意：loc.Transformation() 回傳之 gp_Trsf 實例必須呼叫 .delete() 釋放！
    // 警告：triangulationHandle.get() 回傳之 raw pointer 由 Handle 管理，嚴禁對其呼叫 .delete()！
    const trsf = loc.Transformation();

    // 提取節點座標 (1-based index)
    for (let i = 1; i <= nbNodes; i++) {
      const node = triangulation.Node(i);
      const pnt = node.Transformed(trsf);
      // 寫入 positions Float32Array: pnt.X(), pnt.Y(), pnt.Z()
      pnt.delete();
      node.delete();
    }

    // 提取三角面索引 (1-based index)
    const isReversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    for (let i = 1; i <= nbTriangles; i++) {
      const tri = triangulation.Triangle(i);
      let n1 = tri.Value(1);
      let n2 = tri.Value(2);
      let n3 = tri.Value(3);
      if (isReversed) {
        // 反向面需對調 (n2, n3) 頂點索引順序以確保法向量朝外
        const tmp = n2;
        n2 = n3;
        n3 = tmp;
      }
      // 注意：需轉為 0-based 存入 indices Uint32Array (n1 - 1, n2 - 1, n3 - 1)
      tri.delete?.();
    }
    trsf.delete();
  }
  triangulationHandle.delete();
  face.delete();
  currentShape.delete(); // Current() 產生的包裝物件必須釋放
  faceExp.Next();
}
loc.delete();
faceExp.delete();

// 3. 邊線曲線採樣 (BRepAdaptor_Curve)
const curve = new oc.BRepAdaptor_Curve_2(edge); // const TopoDS_Edge&
const curveType = curve.GetType();
const isLine = curveType.value === (oc.GeomAbs_CurveType.GeomAbs_Line as { value: number }).value;
const pntStart = curve.Value(curve.FirstParameter());
curve.delete();
pntStart.delete();

// 4. 頂點三維座標提取 (BRep_Tool::Pnt)
const vertPnt = oc.BRep_Tool.Pnt(vert); // (const TopoDS_Vertex&) -> gp_Pnt
// 讀取 vertPnt.X(), vertPnt.Y(), vertPnt.Z()
vertPnt.delete();
```

### 4.7 拓撲圖走訪、向下轉型與子圖元唯一索引契約 (`TopExp_Explorer`, `TopoDS`, `SubShapeIndex`)

```ts
// 1. 拓撲形體搜尋走訪 TopExp_Explorer (TopExp_Explorer.hxx)
// 搜尋所有邊 (TopAbs_EDGE)，但排除線框外的雜訊
const edgeExp = new oc.TopExp_Explorer_2(
  solidShape,
  oc.TopAbs_ShapeEnum.TopAbs_EDGE,
  oc.TopAbs_ShapeEnum.TopAbs_SHAPE
);

while (edgeExp.More()) {
  const currentShape = edgeExp.Current();
  // 2. 向下轉型 TopoDS (TopoDS.hxx) - 絕對禁用猜測，依據下表嚴格轉型
  const edge: oc.TopoDS_Edge = oc.TopoDS.Edge_1(currentShape);
  edge.delete();
  currentShape.delete(); // 必須釋放 Explorer.Current()
  edgeExp.Next();
}
edgeExp.delete();

// 支援的 TopoDS 向下轉型唯一合法方法：
// oc.TopoDS.Solid_1(shape)    -> 轉為 TopoDS_Solid
// oc.TopoDS.Shell_1(shape)    -> 轉為 TopoDS_Shell
// oc.TopoDS.Face_1(shape)     -> 轉為 TopoDS_Face
// oc.TopoDS.Wire_1(shape)     -> 轉為 TopoDS_Wire
// oc.TopoDS.Edge_1(shape)     -> 轉為 TopoDS_Edge
// oc.TopoDS.Vertex_1(shape)   -> 轉為 TopoDS_Vertex
// oc.TopoDS.Compound_1(shape) -> 轉為 TopoDS_Compound

/**
 * 【子圖元索引契約 (SubShapeIndex Contract)】
 * 實測探測說明：
 * 本專案之 OpenCASCADE.js WASM 模組未綁定 NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher>，
 * TopTools_IndexedMapOfShape 不存在；呼叫 TopExp.MapShapes_1 / _2 / _3 會引發 unbound types 例外。
 * 因此系統改由 buildSubShapeIndex(oc, shape, scope) 透過 TopExp_Explorer_2 配合 shape.IsSame(other) 進行拓撲去重。
 *
 * 已實測探測之符號功能：
 * - TopoDS_Shape:
 *   - shape.Moved(loc): 回傳套用 Location 之後的新 TopoDS_Shape
 *   - shape.Location_1(): 取得當前 TopLoc_Location (唯讀)
 *   - shape.Location_2(loc): 設定形體之 TopLoc_Location
 *   - shape.ShapeType(): 回傳 TopAbs_ShapeEnum
 *   - shape.IsSame(other): 拓撲幾何同一性判定（忽略 Orientation）
 *   - shape.HashCode(upper): 計算雜湊整數值
 * - BRepBuilderAPI_Transform:
 *   - BRepBuilderAPI_Transform_1(trsf)
 *   - BRepBuilderAPI_Transform_2(shape, trsf, copyGeom)
 * - BRepPrimAPI_MakeBox:
 *   - BRepPrimAPI_MakeBox_1(dx, dy, dz)
 *   - BRepPrimAPI_MakeBox_2(pnt, dx, dy, dz)
 *   - BRepPrimAPI_MakeBox_3(p1, p2)
 *   - BRepPrimAPI_MakeBox_4(axes, dx, dy, dz)
 * - BRepPrimAPI_MakeCylinder:
 *   - BRepPrimAPI_MakeCylinder_1(R, H)
 *   - BRepPrimAPI_MakeCylinder_2(R, H, angle)
 *   - BRepPrimAPI_MakeCylinder_3(axes, R, H)
 *   - BRepPrimAPI_MakeCylinder_4(axes, R, H, angle)
 * - BRepAlgoAPI_Cut:
 *   - BRepAlgoAPI_Cut_3(S1, S2)
 * - BRep_Tool:
 *   - BRep_Tool.Pnt(vert): 回傳 gp_Pnt
 *   - BRep_Tool.Triangulation(face, loc): 回傳 Handle_Poly_Triangulation
 *   - BRep_Tool.PolygonOnTriangulation_1 / _2 / _3: 邊線多邊形
 * - BRepTools:
 *   - BRepTools.Clean(shape): 清除形體網格
 *   - BRepTools.Read_2(shape, file, builder): 從檔案還原 B-Rep
 *   - BRepTools.Write_2: 本 build 需 3 參數但於 MEMFS 拋 FS error，不可用於輸出
 *
 * 契約規則：
 * 1. 對外契約一律為 0-based 索引 (0, 1, 2, ..., N - 1)。
 * 2. 索引順序嚴格等同於 TopExp_Explorer 首次走訪該子幾何的插入順序。
 * 3. faceIdMap、edgeIdMap 與頂點輸出皆由該唯一索引驅動，共用邊與共用頂點僅輸出一次。
 * 4. 若需與 FreeCAD 或原生 OCCT 1-based IndexedMap 對照，換算公式為：occt1BasedIndex = subIndex + 1。
 * 5. 所有子圖元 TopoDS_Shape 生命週期受外部傳入之 OCCTScope 管理，不可手動越權提早銷毀。
 */
```

### 4.8 檔案交換引擎 (`STEPControl_*`, `BRepTools`)

```ts
// 1. 讀入 STEP 檔案 (STEPControl_Reader.hxx)
const reader = new oc.STEPControl_Reader_1();
// 寫入 Emscripten MEMFS 虛擬檔案系統
oc.FS.writeFile('/input.step', new Uint8Array(stepBuffer));
const status = reader.ReadFile('/input.step');
if (status === oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
  reader.TransferRoots();
  const stepShape: oc.TopoDS_Shape = reader.OneShape();
}
oc.FS.unlink('/input.step');

// 2. 輸出 STEP AP214 實體檔案 (STEPControl_Writer.hxx)
const writer = new oc.STEPControl_Writer_1();
// 本 build 中 Transfer 需傳入 3 個參數：(shape, modelType, compgraph=true)
writer.Transfer(solidShape, oc.STEPControl_StepModelType.STEPControl_AsIs, true);
writer.Write('output.step');
const stepOutputArray: Uint8Array = oc.FS.readFile('output.step');
oc.FS.unlink('output.step');

// 3. 讀入 FreeCAD .brp 串流 (BRepTools.hxx)
oc.FS.writeFile('/temp.brp', new Uint8Array(brpBuffer));
const restoredShape = new oc.TopoDS_Shape_1();
const builder = new oc.BRep_Builder_1();
oc.BRepTools.Read_2(restoredShape, '/temp.brp', builder);
oc.FS.unlink('/temp.brp');
```

---

## 第 5 節：WASM 記憶體強制釋放清單與 `OCCTScope` 實作規範

JavaScript 垃圾回收機制（GC）**完全不會**回收 Emscripten WebAssembly 線性記憶體中透過 `new oc.*()` 配置的 C++ 實例。任何未呼叫 `.delete()` 的暫存實例，都會造成 WASM 記憶體不可逆增長，引發記憶體耗盡（OOM）崩潰。

### 5.1 C++ 實例強制釋放完整清單

在每次幾何演算完畢後，除了存入 `ShapeRegistry` 的最終形體外，以下類型實例**必須 100% 呼叫 `.delete()` 釋放**：

1. **空間代數與座標**：`gp_Pnt`、`gp_Vec`、`gp_Dir`、`gp_Ax1`、`gp_Ax2`、`gp_Ax3`、`gp_Pln`、`gp_Circ`、`gp_Trsf`、`TopLoc_Location`。
2. **建構工具類別 (Builders & API)**：
   - `BRepBuilderAPI_MakeEdge`、`BRepBuilderAPI_MakeWire`、`BRepBuilderAPI_MakeFace`、`BRepBuilderAPI_Transform`、`BRepBuilderAPI_MakeVertex`。
   - `BRepPrimAPI_MakePrism`、`BRepPrimAPI_MakeRevol`、`BRepPrimAPI_MakeBox`、`BRepPrimAPI_MakeCylinder`、`BRepPrimAPI_MakeCone`。
   - `BRepAlgoAPI_Fuse`、`BRepAlgoAPI_Cut`、`BRepAlgoAPI_Common`、`BRepAlgoAPI_Section`、`ShapeUpgrade_UnifySameDomain`。
   - `BRepFilletAPI_MakeFillet`、`BRepFilletAPI_MakeChamfer`、`BRepOffsetAPI_MakeThickSolid`、`BRepOffsetAPI_DraftAngle`、`BRepOffsetAPI_MakePipe`、`BRepOffsetAPI_MakePipeShell`、`BRepOffsetAPI_ThruSections`。
3. **走訪器與檢查器**：`TopExp_Explorer`、`BRepCheck_Analyzer`、`BRepMesh_IncrementalMesh`。
4. **容器集合**：`TopTools_ListOfShape`、`TopTools_IndexedMapOfShape`。
5. **中介未保存的形體**：運算中產生的臨時 `TopoDS_Shape`、`TopoDS_Face`、`TopoDS_Wire`、`TopoDS_Edge`、`TopoDS_Vertex`。

### 5.2 `OCCTScope` RAII 核心實作樣式

在 CAD Worker 內，凡涉及幾何運算的區塊，**必須無條件包裹於 `OCCTScope` 之中**：

```ts
// FreeWebCad/src/workers/cad/OCCTScope.ts
export interface Deletable {
  delete(): void;
  isDeleted?: boolean | (() => boolean);
}

export class OCCTScope {
  private tracker: Deletable[] = [];

  /** 追蹤並登記一個或多個需在生命週期結束時銷毀的 C++ 實例 */
  public track<T extends Deletable>(obj: T): T {
    if (obj && typeof obj.delete === 'function') {
      this.tracker.push(obj);
    }
    return obj;
  }

  /** 批次追蹤陣列 */
  public trackAll<T extends Deletable>(objs: T[]): T[] {
    for (const obj of objs) {
      this.track(obj);
    }
    return objs;
  }

  /** 解除追蹤特定實例 (例如結果 Shape 轉交外部管理) */
  public untrack<T extends Deletable>(obj: T): T {
    const idx = this.tracker.lastIndexOf(obj);
    if (idx !== -1) {
      this.tracker.splice(idx, 1);
    }
    return obj;
  }

  /**
   * 釋放所有被追蹤的 C++ 實例 (逆序銷毀，確保依賴項先於底層幾何解構)
   * 嚴格相容 Emscripten Embind 原生 isDeleted(): boolean 函式與單元測試布林值
   */
  public dispose(): void {
    while (this.tracker.length > 0) {
      const item = this.tracker.pop();
      try {
        if (item && typeof item.delete === 'function') {
          const alreadyDeleted =
            typeof item.isDeleted === 'function'
              ? item.isDeleted()
              : Boolean(item.isDeleted);
          if (!alreadyDeleted) {
            item.delete();
            if (typeof item.isDeleted !== 'function') {
              item.isDeleted = true;
            }
          }
        }
      } catch (err) {
        console.warn('OCCTScope.dispose error:', err);
      }
    }
  }
}
```

#### 標準呼叫樣板：
```ts
export function executePadOperation(oc: OpenCascadeInstance, face: oc.TopoDS_Face, vec: Vector3D): oc.TopoDS_Shape {
  const scope = new OCCTScope();
  try {
    const extVec = scope.track(new oc.gp_Vec_4(vec.x, vec.y, vec.z));
    const mkPrism = scope.track(new oc.BRepPrimAPI_MakePrism_1(face, extVec, false, true));
    mkPrism.Build();
    if (!mkPrism.IsDone()) {
      throw new Error('Pad extrusion failed');
    }
    // 僅最終結果 Shape 不放入當前臨時 scope，轉交外部呼叫者或 ShapeRegistry 管理！
    return mkPrism.Shape();
  } finally {
    scope.dispose(); // 立即釋放 extVec, mkPrism
  }
}
```

### 5.3 `ShapeRegistry` 快取生命週期與覆寫汰換原則

1. **實體特徵緩存池**：`ShapeRegistry` 負責持有當前生效的特徵形體（Key: `featureId`，Value: `TopoDS_Shape`）。
2. **覆寫防洩漏**：當用戶修改特徵參數導致 DAG 局部重算時，若 `ShapeRegistry.has(featureId)` 為真，**必須先呼叫舊實例的 `oldShape.delete()`**，方可存入新生成的 `newShape`。
3. **回溯棒（Rollback）連動**：當用戶拖動 Rollback 棒使後續特徵處於抑制狀態時，受抑制特徵所佔用的 WASM 快取視需求主動卸載，防止長特徵鏈過度消耗記憶體。

### 5.4 主執行緒 Three.js GPU 顯存釋放規範

特徵重算或零件刪除時，主執行緒必須主動釋放 WebGL GPU 顯存：

```ts
// 擴充 Three.js BufferGeometry 介面以支援 three-mesh-bvh 加速樹
export interface BVHBufferGeometry extends THREE.BufferGeometry {
  boundsTree?: {
    dispose?: () => void;
  };
  disposeBoundsTree?: () => void;
}

export function disposeThreeMesh(mesh: THREE.Mesh | THREE.LineSegments | THREE.Points) {
  if (mesh.geometry) {
    const geom = mesh.geometry as BVHBufferGeometry;
    // 釋放 three-mesh-bvh 空間加速樹
    if (geom.boundsTree && typeof geom.disposeBoundsTree === 'function') {
      geom.disposeBoundsTree();
    }
    geom.dispose();
  }
  if (mesh.material) {
    if (Array.isArray(mesh.material)) {
      mesh.material.forEach((mat) => mat.dispose());
    } else {
      mesh.material.dispose();
    }
  }
}
```

### 5.5 Phase 1 ～ Phase 4（Task 1.1 ～ Task 4.4）章節精準查閱索引陣列

後續執行各階段任務檔時，AI 開發代理人應依下表直接索引點讀對應章節與 C++ 檔案，嚴禁漫無目的搜尋全庫：

| 任務編號 | 任務名稱 | 核心查閱章節 | 必讀 C++ 檔案路徑與標頭檔 (精準點讀) |
| :--- | :--- | :--- | :--- |
| **Task 1.1** | 專案基底 Vite + React 19 + Tailwind v4 + TS | 第 1 節 (全) | 無需讀取 C++ 檔案（純前端 UI 骨架） |
| **Task 1.2** | 雙 Worker 架構 + Comlink + Chunked WASM | 第 1.2 節, 第 5.1-5.3 節 | `FreeWebCad/public/occ/manifest.json`<br>`FreeWebCad/public/occ/opencascade.wasm.js` |
| **Task 1.3** | Three.js 視埠 + BVH 拾取 + 三層網格管線 | 第 1.3 節, 第 4.6 節 | `src/Mod/Part/App/BRepMesh.cpp`<br>`src/Mod/Part/App/TopoShape.cpp` (L3880-L3920) |
| **Task 1.4** | 雙層 .FCStd 解壓 + STEP/STL/DXF 匯出入 | 第 3.1 節, 第 4.8 節 | `src/App/Document.cpp`<br>`src/App/PropertyGeo.cpp` (L843-L890)<br>`src/Mod/Part/App/TopoShape.cpp` (L808-L860) |
| **Task 2.1** | 基準面與 2D 草圖繪製圖元 (Line, Rect...) | 第 2.2 節, 第 4.1-4.2 節 | `src/Mod/Sketcher/App/planegcs/Geo.h` (L39-L220) |
| **Task 2.2** | @salusoft89/planegcs WASM 整合與約束映射 | 第 3.2 節 | `src/Mod/Sketcher/App/planegcs/GCS.h`<br>`src/Mod/Sketcher/App/planegcs/Constraints.h` (L49-L88) |
| **Task 2.3** | 智慧型尺寸 (Smart Dimension) 與欠定義拖曳 | 第 2.2 節, 第 3.2 節 | `src/Mod/Sketcher/App/planegcs/GCS.h` (L90-L105 SpecialTag) |
| **Task 2.4** | Power Trim、轉換圖元與封閉輪廓分類器 | 第 3.1 節, 第 4.2 節 | `src/Mod/Part/App/FaceMakerBuildFace.h`<br>`src/Mod/Part/App/FaceMakerBullseye.cpp` |
| **Task 3.1** | 參數化 DAG 特徵樹重算引擎與 Rollback 棒 | 第 2.3 節, 第 5.3 節 | `src/Mod/PartDesign/App/Body.h`<br>`src/Mod/PartDesign/App/Body.cpp` |
| **Task 3.2** | 伸長填料與除料 (Pad & Pocket) 及預覽 | 第 3.3 節, 第 4.3 節, 第 4.4 節 | `src/Mod/PartDesign/App/FeaturePad.cpp`<br>`src/Mod/PartDesign/App/FeatureExtrude.cpp` |
| **Task 3.3** | 旋轉填料與除料 (Revolve Boss & Groove) | 第 3.3 節, 第 4.3 節, 第 4.4 節 | `src/Mod/PartDesign/App/FeatureRevolution.cpp`<br>`src/Mod/PartDesign/App/FeatureRevolved.cpp` |
| **Task 3.4** | 圓角、倒角、薄殼 (Fillet, Chamfer, Shell) | 第 3.3 節, 第 4.5 節 | `src/Mod/PartDesign/App/FeatureFillet.cpp`<br>`src/Mod/PartDesign/App/FeatureChamfer.cpp`<br>`src/Mod/Part/App/TopoShape.cpp` (L3251-L3273) |
| **Task 3.5** | 陣列與鏡射 (Pattern/Mirror) 及基礎 TNP | 第 2.1 節, 第 3.3 節 | `src/App/ElementNamingUtils.h`<br>`src/Mod/PartDesign/App/FeatureLinearPattern.cpp` |
| **Task 3.10～3.16** | Gate 3.A 基準面、雙向拉伸、等距/角度倒角、多方向陣列 | 第 2.3 節, 第 4.1-4.5 節 | `src/Mod/PartDesign/App/FeatureDatumPlane.cpp`<br>`src/Mod/PartDesign/App/FeatureChamfer.cpp` |
| **Task 3.20～3.25** | Gate 3.B 旋轉多軸向、空心薄殼、TNP 拓撲追蹤、STEP 串流解析 | 第 2.1 節, 第 4.3-4.8 節 | `src/Mod/PartDesign/App/FeatureRevolution.cpp`<br>`src/Mod/Import/App/ReaderStep.cpp` |
| **Task 3.30～3.36** | Gate 3.C～Gate 3.E 全量雙報告缺陷防禦、除料工具體陣列、背面遮擋防誤選、相交圓成面預檢、中空薄殼、>1200mm 貫穿除料、複合鎖點、首尺寸等比縮放、線弧 Offset 閉合、SLOT 修剪 | 第 2.1-2.6 節, 第 4.1-4.7 節 | `src/Mod/PartDesign/App/FeatureLinearPattern.cpp`<br>`src/Mod/Part/App/FaceMakerBullseye.cpp` |
| **Task 3.37～3.42** | 圓錐曲線（橢圓/雙曲線/拋物線）與 B-Spline 全棧貫通、PlaneGCS WASM 約束拖曳、視埠繪圖工具與屬性面板、複合編輯與 DXF/SVG 交換、3D 特徵造型與 Gate 3.F 終局放行 | 第 2.1-2.2 節, 第 3.2 節, 第 4.1-4.5 節, 第 4.8 節 | `src/Mod/Sketcher/App/planegcs/GCS.h`<br>`src/Mod/Part/App/TopoShape.cpp` |
| **Task 3.43** | 3D 陣列/鏡射/布林同域面統一 (`UnifySameDomain`) 與 2D 圓錐/B-Spline 選取及互動全修復 | 第 4.4 節, 第 5.1 節 | 無需讀取 C++ 檔案（使用已驗證之 `ShapeUpgrade_UnifySameDomain_2` 與全前端 TS 修補） |
| **Task 3.44** | 參考基準幾何擴充（獨立基準軸 `DatumLine`、基準點 `DatumPoint`、局部座標系 `CoordinateSystem`） | 第 1.4 節, 第 2.3 節 | `src/Mod/PartDesign/App/DatumLine.h`/`.cpp`<br>`src/Mod/PartDesign/App/DatumPoint.h`/`.cpp`<br>`src/Mod/PartDesign/App/DatumCS.h`/`.cpp` |
| **Task 3.45** | 工程標準螺紋孔精靈 (`Hole`：沉頭孔 / 皿頭孔 / ISO 公制 M2~M24 / 鑽孔尖角) | 第 4.3-4.4 節 | `src/Mod/PartDesign/App/FeatureHole.h`/`.cpp` |
| **Task 3.46** | 路徑掃掠增料與除料 (`AdditivePipe` / `SubtractivePipe` / `SWEEP`) | 第 4.2-4.4 節 | `src/Mod/PartDesign/App/FeaturePipe.h`/`.cpp` |
| **Task 3.47** | 多截面放樣增料與除料 (`AdditiveLoft` / `SubtractiveLoft` / `LOFT`) | 第 4.2-4.4 節 | `src/Mod/PartDesign/App/FeatureLoft.h`/`.cpp` |
| **Task 3.48** | 獨立拔模斜度 (`Draft`)、加強肋 (`Rib`) 與多實體布林 (`PartDesign::Boolean`) | 第 4.4-4.5 節 | `src/Mod/PartDesign/App/FeatureDraft.h`/`.cpp`<br>`src/Mod/PartDesign/App/FeatureBoolean.h`/`.cpp` |
| **Task 3.49** | 3D 互動變換拖曳手柄 (`TransformDraggerGizmo`) 與實體移動旋轉 (`MOVE_BODY`) | 第 5.4 節 | `src/Gui/Inventor/Draggers/SoTransformDragger.h`/`.cpp`<br>`src/Gui/Inventor/Draggers/Gizmo.h`/`.cpp`<br>`src/Gui/TaskTransform.h`/`.cpp` |
| **Task 3.50** | Gate 3.G 實測修復與進階 PartDesign 全量自動驗收閘門 | 第 5.7 節 | 無需讀取 C++ 檔案（全量 Vitest / OCCT / E2E 驗收） |
| **Task 3.51～3.56** | 丙級立體製圖加固、變化半徑圓角 (`Add_3/Add_5`)、3D 螺旋曲線與螺紋掃掠 (`SetMode_5`)、自由曲面建模與實曲混合 (`Surface/`) 與 Gate 3.H 終局放行 | 第 4.3-4.5 節, 第 5.7 節 | `src/Mod/Surface/App/FeatureFilling.cpp`<br>`src/Mod/Surface/App/FeatureGeomFillSurface.cpp` |
| **Task 3.57** | 實體分割、切片分離與布林碎片化 (`SPLIT_BODY` / `SLICE_APART` / `BOOLEAN_FRAGMENTS`) | 第 4.4-4.5 節 | 僅必要時點讀 `BRepAlgoAPI_BuilderAlgo.hxx`（優先以 `opencascade.wasm.js` / WASM 探測為主） |
| **Task 3.58** | 進階分模線與雙向／階梯拔模 (`PARTING_LINE_DRAFT` / `STEP_DRAFT`) | 第 4.5 節 | 僅必要時點讀 `BRepFeat_SplitShape.hxx` / `BRepProj_Projection.hxx` |
| **Task 3.59** | 2D 草圖向量文字與曲線路徑排字 (`SKETCH_TEXT` / `DrawSketchHandlerText`) | 第 1.1 節, 第 4.2 節 | 無需讀取 C++ 檔案（純前端工程字庫與 `.ttf` 解析，可對照 `DrawSketchHandlerText.h` UI 契約） |
| **Task 3.60** | 曲面包覆與浮雕／蝕刻 (`EMBOSS_WRAP`：柱/錐面等弧長 UV 展開＋自由曲面投影) | 第 4.5 節 | 僅必要時點讀 `BRepProj_Projection.hxx` / `Geom2d_BSplineCurve.hxx` / `Geom_OffsetSurface.hxx` |
| **Task 3.61** | Gate 3.I 分割、階梯拔模、草圖文字與曲面包覆浮雕全量終局驗收閘門 | 第 5.7 節 | 無需讀取 C++ 檔案（全量 Vitest / OCCT / Playwright E2E 驗收） |
| **Task 3.72** | STEP 匯入健檢 (`BRepCheck_Analyzer`)、`ShapeFix_Shape_2` 自動修復、開放殼層漸進縫合與實陰體積校正 | 第 4.8 節, 第 5.7 節 | 無需新增 C++ 掃描（沿用既有 `STEPControl_Reader` / `ShapeFix_Shape_2` / `BRepBuilderAPI_Sewing` 契約） |
| **Task 3.73** | 附著表面 `POCKET` 起點微偏移、前置 `UnifySameDomain` 與多邊 `CHAMFER` 分批降級及條件式 `SetGlue` 守衛 | 第 4.4 節, 第 5.7 節 | 無需讀取 C++ 檔案（沿用既有 `BRepAlgoAPI_*` / `BRepFilletAPI_MakeChamfer` 契約） |
| **Task 3.74** | `buildSubShapeIndex` $O(N)$ 雙軌索引（`TopExp.MapShapes` + `HashCode` 分桶）與預覽路徑 `SetToFillHistory(false)` | 第 4.6 節, 第 5.7 節 | 無需讀取 C++ 檔案（使用已驗證之 `TopoDS_Shape.HashCode` / `OCCTScope.onDispose`） |
| **Task 3.75** | TNP 運算演變歷史優先尋回層（`Modified`/`Generated`/`IsDeleted`）、`gp_Ax3::Direct` 方向校正與嚴格 `DANGLING` 守衛 | 第 4.5 節, 第 5.7 節 | 無需讀取 C++ 檔案（使用 `BRepBuilderAPI_MakeShape` / `ShapeUpgrade_UnifySameDomain_2.History_1` 契約） |
| **Task 3.76** | Gate 3.J OCCT 防禦性強化與效能優化全量終局回歸驗收閘門 | 第 5.7 節 | 無需讀取 C++ 檔案（全量 Vitest / OCCT / WASM Stress / Playwright E2E 驗收） |
| **Task 3.78** | P0 Stage 1 — 多實體作用域 (`solidScopeEngine.ts`) 與單體 STEP / Binary STL 無洩漏匯出 | 第 1.1, 2.3, 2.6, 5.7 節 | 無需讀取 C++ 檔案（使用已驗證之 `TopExp_Explorer` / `STEPControl_Writer` / `OCCTScope`） |
| **Task 3.79** | P0 Stage 2 — 平面蝸線 (`makeSpiral.ts`) 與無扭轉扁彈簧掃掠 | 第 1.1, 4.2, 5.7 節 | 無需讀取 C++ 檔案（純數值三定律擬合 + `GeomAPI_PointsToBSpline_1`） |
| **Task 3.80** | P0 Stage 3 — 3D 空間投影曲線四模式 (`makeProjectedCurve.ts`) 與 `AUXILIARY_SPINE` 跟隨掃掠 | 第 1.1, 4.5, 5.7 節 | 僅必要時點讀 `BRepProj_Projection.hxx`（已整合純 D1 BFGS-LM 與交線求解） |
| **Task 3.81** | P0 Stage 4 — 掃出曲面四路徑核心 (`makeSurfaceSweep.ts`：Double-Reflection RMF + Holonomy + 2-Rail) | 第 1.1, 4.5, 5.7 節 | 無需讀取 C++ 檔案（`BRepOffsetAPI_MakePipeShell` + 曲面品質守衛） |
| **Task 3.82** | P0 Stage 5 — 多導引放樣與統一邊界曲面 (`makeBoundaryAndGuidedLoft.ts`) | 第 1.1, 4.5, 5.7 節 | 無需讀取 C++ 檔案（切比雪夫 Hermite + `BRepOffsetAPI_MakeFilling` / `ThruSections`） |
| **Task 3.83** | P0 Stage 6 — 圓角頂點縮進七階段混合重建 (`makeSetbackFillet.ts`) | 第 1.1, 4.5, 5.7 節 | 無需讀取 C++ 檔案（自然停止距離 + 無 `GeomProjLib` 阻尼 LM UV + `MakeFilling`） |
| **Task 3.84** | 多實體 Feature Scope 全特徵擴充與 `exportSolidSTEP`/`exportSolidSTL` 零拷貝匯出 RPC | 第 2.6, 5.7 節 | 無需讀取 C++ 檔案（純 Worker RPC 與 `dagFeatureExecutor.ts` 整合） |
| **Task 3.85** | P0 曲線/曲面/縮進之 Worker 指紋、TNP 修復、降載預覽與 `tesselate.ts` (`CURVE`/`solidSubRanges`) | 第 1.1, 2.5, 5.7 節 | 無需讀取 C++ 檔案（Worker 執行緒隔離與零拷貝 Transferable） |
| **Task 3.86 ～ 3.88** | 多實體 Scope/單體右鍵匯出、Setback 頂點、蝸線/投影曲線、`SURFACE_SWEEP`/`LOFT`/`BOUNDARY` 前端 UI 與視埠渲染 | 第 1.1, 1.3, 5.7 節 | 無需讀取 C++ 檔案（純前端 React UI + Three.js 雙面微染色渲染） |
| **Task 3.89** | Gate 3.K P0 Stage 1～6 全 UI E2E、五大自我檢查閘門與既有考題全量終局驗收閘門 | 第 5.7 節 | 無需讀取 C++ 檔案（全量 Vitest / OCCT / WASM Stress / Playwright E2E 驗收） |
| **Task 4.1** | **[Phase 4A]** 組合件資料契約、`.wcasm` ZIP、三色 DFS 環保護與 `useAssemblyStore` | 第 2.4 節, `reports/phase4-assembly-architecture-research.md` §1.1 | 無需讀取 C++ 檔案（純 TS / `fflate` / Zustand） |
| **Task 4.2** | **[Phase 4A]** `AssemblyRenderer` (方案 A 共享幾何/BVH)、`PartShapeCache` (`TopLoc_Location`)、`InsertComponentDialog`、`AssemblyManagerTree` | 第 1.1, 1.3, 2.4, 4.1 節 | 僅依 `src/types/occ.ts` 查核 `TopLoc_Location` / `BRepAdaptor_*` |
| **Task 4.3** | **[Phase 4A]** 零 WASM `Assembly Solver Worker` (8 標準結合、雙重縮放 $\mathbb{R}^3 \times SO(3)$ LM、解析快解、SVD/QR 診斷) | 第 2.4 節, `reports/phase4-assembly-architecture-research.md` §2 | 無需讀取 C++ 檔案（純 TS `Float64Array`） |
| **Task 4.4** | **[Phase 4A]** SmartMate 8×8、`MatePopupToolbar`、`MatePropertyManager` 與 Headless `window.fwcHeadless.asm.*` | 第 1.1, 1.3, 2.4 節 | 無需讀取 C++ 檔案 |
| **Task 4.5** | **[Phase 4A]** Gate 4.A 組合件基礎架構 E2E 與五維品質簽核 | 第 5.7 節 | 無需讀取 C++ 檔案 |
| **Task 4.6** | **[Phase 4B]** `rigidClusterReduction.ts` (RCR)、`KinematicSolver.ts` Soft-Target 子步/阻尼、`AssemblyDragController.ts` (60 FPS 直寫 `Object3D`)、`AssemblyRenderer` 衝突高亮與 `AssemblyManagerTree` 診斷橫幅 | 第 2.4 節, `reports/phase4-assembly-architecture-research.md` §2.1, §2.3 | 無需讀取 C++ 檔案（純 TS `Float64Array`） |
| **Task 4.7** | **[Phase 4B]** `advancedMateResiduals.ts` (`WIDTH`/`SYMMETRIC`/`LIMIT_DISTANCE`/`LIMIT_ANGLE`/`GEAR`/`SCREW`)、Active-Set 拉格朗日釋放與 Phase Unwrapping | 第 2.4 節, `reports/phase4-assembly-architecture-research.md` §2.2 | 無需讀取 C++ 檔案（純 TS） |
| **Task 4.8** | **[Phase 4B]** `interferenceBroadPhase.ts` (AABB+OBB SAT)、`interferenceKernel.ts` (`FuzzyBoolean` + 4 層貼合過濾 + `#0032960` 烘焙間隙)、`interferenceSandbox.worker.ts`、`interferenceSandboxPool.ts`、`InterferenceModal.tsx` | 第 2.4, 4.4 節, `reports/phase4-assembly-architecture-research.md` §3.1 | `FwcKernelFacade.FuzzyBoolean` / `BRepExtrema_DistShapeShape_2` |
| **Task 4.9** | **[Phase 4B]** `SectionViewManager.ts` (1–3 平面多色 Stencil 三階段、`ZeroStencilOp`、`1e-4 mm` 微重疊)、`SectionViewPropertyManager.tsx`、`massPropertiesKernel.ts` (6 軸慣性重建)、`assemblyMassProperties.ts`、`AssemblyMassPropertiesModal.tsx` | 第 1.3, 2.4 節, `reports/phase4-assembly-architecture-research.md` §3.2, §4.2 | `GProp_GProps.MomentOfInertia`（無需 `gp_Mat`） |
| **Task 4.10** | **[Phase 4B]** Gate 4.B 閉環運動學、干涉/間隙基準、三剖面多色 Stencil 像素回歸 (`assembly-phase4b-gate4b.spec.ts`) 與五維品質簽核 | 第 5.7 節 | 無需讀取 C++ 檔案 |
| **Task 4.11～4.15** | **[Phase 4C]** 多層子組裝、Lightweight、跨件 TNP `(?)`、陣列/爆炸圖/BOM、最小 C++ XCAF Facade (`.FCStd`/STEP)、OPFS/`S` 輪盤、Gate 4.C | `reports/phase4-assembly-architecture-research.md` §1, §4, §5 | `tools/occt-custom-build/custom-occt-7.8.yml` |

### 5.6 Phase 2 階段二自動化測試套件對照表 (Gate 2.A ～ Gate 2.G)

階段二所有草圖幾何引擎、約束映射、歷史防護、全域變數、格式交換、3D 表面附著與 OCCT 成面驗證由以下核心測試檔案承載：

| 測試檔案路徑 | 閘門分區 | 核心驗證職責 |
| :--- | :--- | :--- |
| `src/viewport/__tests__/snapAndChamferGate2A.test.ts` | **Gate 2.A** | Zero Fake Snap (ORIGIN, ENDPOINT, MIDPOINT, ON_ENTITY, QUADRANT) 真實約束建立與拖曳保持、倒角 ANGLE_DISTANCE 正弦定理角度約束、相切弧 CW/CCW 順逆時針與起終點覆蓋、正多邊形 N=3,4,5,6,8 幾何與拖曳運動學、Polyline 連續繪製與閉合。 |
| `src/viewport/__tests__/pattern2dAndSlotGate2B.test.ts` | **Gate 2.B** | 2D 矩陣線性陣列 (Direction 1 & 2 / Rows x Columns) 生成樹約束無閉環衝突、SLOT 直槽口與中心點直槽口拖曳、標註與逐步扣除 DOF 至 0 (FULLY_CONSTRAINED)。 |
| `src/workers/__tests__/advancedSketchContours.occt.test.ts` | **Gate 2.B / Gate 2** | 10 種複雜組合輪廓 (含槽口、多邊形、陣列、鏡射、圓弧槽口) 之真實 OCCT WASM 成面與理論面積核對、CCW 外框與內孔奇偶分類。 |
| `src/ui/__tests__/sketchHotkeysAndDrivenGate2C.test.ts` | **Gate 2.C** | `<input>` / `<textarea>` 焦點鍵盤事件隔離、子工具 Enter 防護、階梯式 Esc 狀態機 (第 4 階安全 No-Op 不退出草圖)、從動尺寸 (Driven) 動態回算與切回 Driving 衝突自動回退、圓弧槽口 5 弧變分求解、兩階段一鍵清理預覽確認與 0.2mm / 0.05mm 合法微小特徵保護。 |
| `src/workers/__tests__/planeGCSAllConstraints.test.ts` | **Task 2.14** | `isActive` 動態約束啟用/停用、`ARC_LENGTH` 弧長尺寸收斂 (<1e-5)、Via Point `ANGLE` / `PERPENDICULAR` 切線約束、`BLOCK` / `LOCK` 剛體鎖定與部分冗餘約束診斷。 |
| `src/ui/__tests__/sketchDiagnosticsUI.test.ts` | **Task 2.15** | 求解診斷面板閉環、衝突與冗餘約束標紅與一鍵移除、Canvas 幾何約束徽章符號繪製與欠定義圖元快捷選取。 |
| `src/viewport/__tests__/transformEntities.test.ts` | **Task 2.16** | Move 平移、Rotate 旋轉、Scale 縮放變形工具與剪貼簿 (Copy/Paste) 圖元及相對約束復刻。 |
| `src/viewport/__tests__/offsetEntities.test.ts` | **Task 2.17** | 等距圖元 Spanning-Tree 參數化驅動約束鏈、三點圓弧槽口、圓角矩形建構與 DXF SLOT 往返測試。 |
| `src/viewport/__tests__/validateSketchAndGridSnap.test.ts` | **Task 2.18** | 草圖驗證自動補齊重合 (Auto-Repair Coincidences)、CAD Worker 成面未封閉圖元定位回報、2D 格線繪製與吸附切換開關、特徵樹眼睛圖示與視埠網格連動。 |
| `src/workers/__tests__/largeSketchBenchmark.test.ts` | **Gate 2.D** | 200+ 圖元大草圖 (204 個圖元，411 條約束) 全量求解 (<150ms，實測 ~6ms)、欠定義頂點連續 10 幀拖曳 (<16ms，實測 ~4ms，達 200 FPS) 與 500 次求解零洩漏長跑壓測 (0 殘留參數)。 |
| `src/viewport/__tests__/sketchTopologyAutoHeal.test.ts` | **Task 2.30** | T-Junction 丁字交點分割、過長穿出毛刺 (Whiskers) 自動修剪、微短碎片熔接與 3D 建模成面安全防護網。 |
| `src/utils/__tests__/parametricExpressionEngine.test.ts` | **Task 2.31** | 全域設計變數表 (`DocumentTree.variables`)、跨尺寸動態公式求值、變數拓撲 DAG 依賴排序、循環參照阻斷與 PlaneGCS 聯動。 |
| `src/io/__tests__/dxfSvgExchange.test.ts` | **Task 2.32** | DXF Bulge 頂點凸度圓弧、SVG 2D 向量雙向交換、Y-down 轉 Y-up 座標轉換、建構線過濾與 1:1 mm 實體尺寸雙向無損往返。 |
| `src/viewport/__tests__/sketch3DSurfaceAttachment.test.ts` | **Task 2.33** | 3D 實體表面草圖附著偏移 (`attachmentOffset`)、法向反轉 (`isPlaneReversed`)、變更支撐面 (`reattachSketchPlane`) 與跨草圖外部幾何投影。 |
| `src/workers/__tests__/gate2GPhase3Readiness.test.ts` | **Gate 2.G / Task 2.34** | 階段二終局總驗收 Gate 2.G：四大核心能力端到端閉環串聯、OCCTScope 連續成面長跑零洩漏、Phase 3 (Task 3.1 DAGEngine / Task 3.2 Pad & Pocket / Task 3.3 Revolve) 介面契約完形預檢與正式放行。 |

### 5.7 Phase 3 階段三自動化測試套件與 Gate 3.A ～ Gate 3.F 終局驗收矩陣 (解鎖 Phase 4)

階段三所有 3D 實體特徵、DAG 增量重算、TNP 拓撲追蹤、STEP 串流解析、除料工具體陣列、雙報告缺陷防禦、圓錐曲線與 B-Spline 由以下核心測試檔案承載：

| 測試檔案路徑 | 閘門分區 / 任務 | 核心驗證職責 |
| :--- | :--- | :--- |
| `src/workers/__tests__/dagEngine.test.ts` | **Task 3.1** | DAG 有向無環圖依賴建構、拓撲排序、指紋雜湊比對、Dirty 標記傳播與 Rollback 回溯棒截斷。 |
| `src/workers/__tests__/makePrism.occt.test.ts` | **Task 3.2** | Pad（單向、對稱、雙向非對稱、拔模斜度）與 Pocket（盲孔、貫穿除料）真實 OCCT 運算與孔洞防填平。 |
| `src/workers/__tests__/makeRevol.occt.test.ts` | **Task 3.3** | 旋轉填料與切除、草圖中心線/實體邊線/圓柱面軸心解析、輪廓跨軸自相交嚴格預檢。 |
| `src/workers/__tests__/makeFilletChamferShell.occt.test.ts` | **Task 3.4** | 多邊線圓角（圓弧邊與直線邊）、等距倒角、雙距離倒角（指定參考面與方向反轉）與薄殼實體建構。 |
| `src/workers/__tests__/makeTransformAndTNP.occt.test.ts` | **Task 3.5** | 線性陣列、環狀陣列、鏡射特徵與 TNP 基礎拓撲持久化追蹤驗證。 |
| `src/workers/__tests__/tnpConfidenceAndCircleEdge.occt.test.ts` | **Task 3.30** | BRepGProp 圓弧邊線 curveType CIRCLE 指紋識別、可信度評分 confidence、3D 拾取背面遮擋防穿透誤選。 |
| `src/workers/__tests__/patternToolBodyAndMultidir.occt.test.ts` | **Task 3.31** | 3D 陣列除料特徵專屬工具體（Tool Body）複製差集、方向 2 雙軸陣列、skippedInstances 與 mergeSolids: false 獨立多本體 Compound。 |
| `src/workers/__tests__/stepImportDagErrorsAndWireFace.occt.test.ts` | **Task 3.32** | loadStepStream STEP 串流匯入防清空、特徵失敗顯式錯誤隔離（保留上游實體）與 makeWireFaces 相交雙圓預檢攔截。 |
| `src/workers/__tests__/shellRevolvePrismDeepening.occt.test.ts` | **Task 3.33** | 無開口面封閉中空薄殼（openingFaces: []）、旋轉填料跨軸自相交預檢防護、>1200mm 大工件 Through All 完全貫穿。 |
| `src/viewport/__tests__/dualSnapHitTestAndFirstDimScale.test.ts` | **Task 3.34** | 2D 雙向複合鎖點推論（ON_ENTITY + 水平/垂直）、首尺寸修改全形狀等比縮放、切換工具幽靈圓防護。 |
| `src/viewport/__tests__/compoundCurveToolsRemediation.test.ts` | **Task 3.35** | 圓角矩形/槽口等距偏置連續線弧端點 100% 閉合加蓋、非相交雙圓弧 Fillet 切線過渡、SLOT 最近端修剪與 Mirror DSU 冗餘防護。 |
| `src/workers/__tests__/conicsAndBSplineWireFace.occt.test.ts` | **Task 3.37** | 橢圓、雙曲線、拋物線與 B-Spline Wire/Face 幾何建構、離散拓撲組裝與 OCCT WASM 成面驗證。 |
| `src/workers/__tests__/conicsAndBSplinePlaneGCS.test.ts` | **Task 3.38** | 圓錐曲線與 B-Spline PlaneGCS 參數註冊、約束求解、自由度精確計算與欠定義握把動態拖曳。 |
| `src/viewport/__tests__/conicsAndBSplineViewportTools.test.ts` | **Task 3.39** | EllipseTool、PartialEllipseTool、ParabolaTool、BSplineTool 視埠交互式繪製流程與屬性面板即時驅動。 |
| `src/viewport/__tests__/conicsAndBSplineEditAndIo.test.ts` | **Task 3.40** | PowerTrim 修剪圓錐/自由曲線、自適應 Offset 偏置、Extend/Split 分割、AutoCAD ELLIPSE/SPLINE DXF 與 SVG 雙向無損交換。 |
| `src/workers/__tests__/conicsAndBSpline3DFeaturesAndTNP.occt.test.ts` | **Task 3.41** | 圓錐曲線與 B-Spline 封閉輪廓 3D Pad、Pocket、Revolve、Groove、Fillet、Chamfer、Shell、Pattern、DAG 增量重算與 TNP 拓撲指紋保護。 |
| `e2e/manual-issues-regression-gate3d.spec.ts` | **Gate 3.D E2E** | Playwright 端到端驗收第一輪手動自審問題（3D 圓弧邊線拾取、貫穿切除、2D 尺寸等比縮放）。 |
| `e2e/audit-issues-regression-gate3e.spec.ts` | **Gate 3.E E2E** | Playwright 端到端驗收全量雙報告 6 大核心測項（圓弧指紋/背面遮擋、陣列工具體/方向 2、STEP 匯入/相交圓成面預檢、中空薄殼/>1200mm 貫穿、複合鎖點/首尺寸縮放、線弧 Offset 閉合/非相交雙弧 Fillet/SLOT 修剪）。 |
| `e2e/conics-bspline-gate3f.spec.ts` | **Gate 3.F E2E / Task 3.42** | Playwright 端到端全量驗收 6 大核心測項：橢圓繪製與 Pad、橢圓弧閉合成面、B-Spline 控制多邊形拖曳與 Pocket、PowerTrim 修剪自由曲線成面、DXF/SVG 進階交換、DAG 聯動重算與 TNP 拓撲保護。 |
| `src/workers/__tests__/patternMirrorUnifyRemediation.occt.test.ts` | **Task 3.43** | 3D 鏡射/陣列同域面統一 (`ShapeUpgrade_UnifySameDomain_2` / `SimplifyResult`)、基準面注入、TNP 索引修復與 `mergeSolids: false` 多本體驗證。 |
| `src/viewport/__tests__/conicsBSplineSelectionAndModify.test.ts` | **Task 3.43** | 2D 橢圓/拋物線/雙曲線/B-Spline 統一命中測試、控制握把選取/拖曳、藍綠框選、Split/Offset/SmartDimension 與焦距編輯。 |
| `src/workers/__tests__/datumGeometry.occt.test.ts` | **Task 3.44** | 獨立基準軸 (`DATUM_LINE`)、基準點 (`DATUM_POINT`)、局部座標系 (`COORDINATE_SYSTEM`) 幾何求值與對旋轉/陣列軸參照驗證。 |
| `src/utils/__tests__/holeWizard.test.ts` | **Task 3.45** | ISO 公制粗牙/細牙螺紋表 (M2~M24) 與標準沉頭/皿頭參數查詢及預覽幾何驗證。 |
| `src/workers/__tests__/holeWizard.occt.test.ts` | **Task 3.45** | 真實 OCCT WASM 沉頭孔 (Counterbore)、90° 皿頭孔 (Countersink)、118° 鑽尖角扣減與體積/面拓撲驗證。 |
| `src/workers/__tests__/makeSweep.occt.test.ts` | **Task 3.46** | 真實 OCCT WASM 路徑掃掠增料與除料 (`BRepOffsetAPI_MakePipeShell` / `MakePipe`) 單翼/L型彎管/Frenet 與接觸模式驗證。 |
| `src/workers/__tests__/makeLoft.occt.test.ts` | **Task 3.47** | 真實 OCCT WASM 多截面放樣增料與除料 (`BRepOffsetAPI_ThruSections`) 異構方變圓過渡、直紋/平滑及扭轉對齊驗證。 |
| `src/workers/__tests__/draftRibBoolean.occt.test.ts` | **Task 3.48** | 真實 OCCT WASM 獨立拔模 (`BRepOffsetAPI_DraftAngle_2`)、開放骨架加強肋 (`makeRib`)、多實體布林 (`FUSE`/`CUT`/`COMMON`) 與 200 次洩漏壓測。 |
| `src/viewport/__tests__/transformDragger.test.ts` | **Task 3.49** | `TransformDraggerGizmo` 三軸/平面/旋轉圓環射線拾取、步進吸附、等像素自適應縮放與 GPU 資源 100% `.dispose()`。 |
| `src/workers/__tests__/moveBody.occt.test.ts` | **Task 3.49** | `MOVE_BODY` 實體移動/複製變換 (`BRepBuilderAPI_Transform` + 歐拉旋轉支點) 真實 OCCT WASM 驗證與零洩漏。 |
| `e2e/advanced-partdesign-gate3g.spec.ts` | **Gate 3.G E2E / Task 3.50** | Playwright 端到端全量驗收 6 大核心測項（16 原子測項）：鏡射/陣列 UnifySameDomain 無接縫與多本體、2D 圓錐/B-Spline 選取與修改、`DatumLine/Point/CS`、`Hole` 沉頭/皿頭孔、`Sweep`/`Loft`、`Draft`/`Rib`/`Boolean` 與 `TransformDraggerGizmo`。 |
| `src/workers/__tests__/variableFillet.occt.test.ts` | **Task 3.52** | 真實 OCCT WASM 變化半徑圓角 (`Add_3` 雙端漸變與 `Add_5` 多控制點 `(u, R)` 漸變)、多邊線過渡、STEP 往返與 100 次零洩漏。 |
| `src/workers/__tests__/helixAndThreadSweep.occt.test.ts` | **Task 3.53** | 3D 螺旋曲線（解析柱面螺旋 / 錐度 / 變螺距）弧長精度、實體螺紋 `SUBTRACT` / `ADD` (`SetMode_5` 防扭轉)、牙型過寬防護與 100 次零洩漏。 |
| `src/workers/__tests__/surfaceCreation.occt.test.ts` | **Task 3.54** | `MakeFilling` (C0/G1 + 通過點)、`GeomFill_BSplineCurves` (2/3/4 邊)、`Offset/Copy`、`SurfaceExtrude/Revolve` 與 Hybrid Solid+Surface DAG 整合。 |
| `src/workers/__tests__/surfaceOpsAndHybrid.occt.test.ts` | **Task 3.55** | `ExtendFace`、`TrimSurface`、`Sew` 轉實體、`Thicken` (`OrientClosedSolid`)、`CutWithSurface`、`ReplaceFace` 與 100 次零洩漏。 |
| `e2e/advanced-surface-varfillet-helix-gate3h.spec.ts` | **Gate 3.H E2E / Task 3.56** | Playwright 全 UI 端到端驗收 6 項測試：變化半徑圓角、3D 螺旋線外螺紋切槽 (`SUBTRACT`) 與凸牙熔接 (`ADD`)、自由曲面建立/延伸/加厚、曲面縫合轉實體、替換面與曲面切除實體含反轉側及 STEP 往返閉環。 |
| `src/workers/__tests__/makeSplit.occt.test.ts` | **Task 3.57** | 實體單刀/多刀分割、多本體切片分離 (`SLICE_APART`) 與 `BOOLEAN_FRAGMENTS` 交集碎片拆解及 100 次零洩漏驗證。 |
| `src/workers/__tests__/partingLineDraft.occt.test.ts` | **Task 3.58** | 分模線投影分割側壁 (`BRepFeat_SplitShape_2`)、雙向對稱/非對稱局部錨定中性面拔模與階梯台階補面拔模。 |
| `src/utils/__tests__/sketchTextGenerator.test.ts` & `sketchTextExtrude.occt.test.ts` | **Task 3.59** | 純 TS 工程字庫＋`.ttf` 閉合輪廓（含 `O`/`8`/`A`/`B` 孔島）與沿弧排字單元測試 + OCCT 凹凸字拉伸驗證。 |
| `src/workers/__tests__/embossWrap.occt.test.ts` | **Task 3.60** | 180° 半柱面等弧長解析包覆體積公式嚴格比對、圓柱文字包覆凹凸與自由曲面 `SCRIBE` 蝕刻零洩漏。 |
| `e2e/advanced-split-draft-text-wrap-gate3i.spec.ts` | **Gate 3.I E2E / Task 3.61** | Playwright 全 UI 端到端驗收分割/切片/布林碎片、雙向階梯拔模、草圖文字凹凸字與圓柱包覆浮雕含 STEP 閉環。 |
| `src/workers/__tests__/stepImportHealing.occt.test.ts` | **Task 3.72** | `readStepStreamWithHealing` / `loadStepToMesh` 健康檢查（`HEALTHY_SOLID`、`HEALED_SOLID` 漸進縫合＋開槽倒圓角、`OPEN_SURFACE_FALLBACK`、`normalizeSolidOrientations` 及 100 次零洩漏）。 |
| `src/workers/__tests__/coplanarPocketAndChamferResilience.occt.test.ts` | **Task 3.73** | 附著面共面盲孔 `POCKET` `startClearance`、前置 `UnifySameDomain`、多邊 `CHAMFER` 分批降級及條件式 `SetGlue` 體積守衛（<= 0.01%）。 |
| `src/workers/__tests__/subShapeIndex.occt.test.ts` | **Task 3.74** | `buildSubShapeIndex` $O(N)$ `HashCode` 分桶與同 scope 快取基準（1,320 邊與 0-based 順序契約 100% 一致）及 100 次零洩漏。 |
| `src/workers/__tests__/tnpEvolutionAndDanglingGuard.occt.test.ts` | **Task 3.75** | TNP Layer-1 演變歷史追蹤、`gp_Ax3::Direct` 法向校正、`requireMatchingSubShape` 嚴格 `DANGLING` 錯誤隔離與上游健康實體保留及重選恢復。 |
| `e2e/occt-resilience-gate3j.spec.ts` | **Gate 3.J E2E / Task 3.76** | Playwright 全 UI 端到端驗收 3 項：微隙開放 STEP 匯入縫合加工（`POCKET` + `FILLET`）、共面盲孔＋多邊倒角 STEP 精確體積（<= 0.01%）、`DANGLING` 特徵樹報錯隔離與重選恢復。 |
| `src/workers/__tests__/p0Stage1*.occt.test.ts` & `solidScopeExpansion.occt.test.ts` | **P0 Stage 1 / Task 3.78, 3.84** | 多實體作用域 (`SELECTED_BODIES` / `AUTO_SELECTED`) 全特徵隔離操作、持久化 `solidCatalog` 與單體 STEP / Binary STL 無洩漏匯出驗證。 |
| `src/workers/__tests__/p0Stage2PlanarSpiralAndSweep.occt.test.ts` & `p0Stage3ProjectedCurveAndSweep.occt.test.ts` | **P0 Stage 2-3 / Task 3.79-3.80** | 阿基米德／對數／漸開線蝸線與 4 模式 3D 空間投影曲線精度及無扭轉 (`BINORMAL` / `AUXILIARY_SPINE`) 掃掠閉環驗證。 |
| `src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts` & `p0Stage5LoftBoundarySurface.occt.test.ts` | **P0 Stage 4-5 / Task 3.81-3.82** | RMF／Holonomy／2-Rail 掃出曲面、多導引／切向約束放樣與統一邊界曲面（虛擬帶狀面與實心轉換）及雙面染色渲染契約。 |
| `src/workers/__tests__/p0Stage6SetbackFillet.occt.test.ts` | **P0 Stage 6 / Task 3.83** | 圓角頂點縮進自然停止距離預檢、無 `GeomProjLib` 阻尼 LM UV 與 `2N` `MakeFilling` 多面轉角補丁融合及 STEP 實體合法性驗證。 |
| `src/workers/__tests__/localizedBooleanFuse.occt.test.ts` & `filletSeamRelocation.occt.test.ts` | **Exam 301-1 / 302-1 強化** | 局部相鄰面 `BRepAlgoAPI_Fuse_1` 聯集加速 (`exam-302-1`) 與 `BRepTools_ReShape` 圓柱縫線無損重定位 (`exam-301-1` / `AUTO_SELECTED` 單體旁路)。 |
| `e2e/p0-advanced-modeling-gate3k.spec.ts` | **Gate 3.K E2E / Task 3.89** | Playwright 全 UI 端到端驗收 P0 Stage 1～6 六大場景（雙實體局部切除＋單體 STEP/STL 匯出、平面蝸線扁彈簧、3D 投影曲線貼面掃掠、掃出曲面加厚＋隱藏原曲面、G1 邊界曲面＋相切權重放樣、立方體 3 邊縮進圓角＋STEP 閉環）。 |

#### 階段三終局放行簽核紀錄 (Gate 3.F ～ Gate 3.K Sign-off)
- **Gate 3.F 測試狀態**：Vitest 100 檔單元與 WASM 整合測試 100% 通過（38,626 LOC），Playwright 36/36 核心閘門測試通過。
- **Gate 3.G 測試狀態 (Task 3.43 ～ Task 3.50)**：
  - TypeScript 嚴格型別檢查：`npx tsc --noEmit` **0 錯誤**。
  - Vitest 單元與邏輯測試：`77` 檔共 **`719/719` 100% 通過**（`25,592` LOC，另含測試輔助 `helpers/loadRealOCCT.ts` `84` LOC）。
  - OCCT WASM 幾何整合與零洩漏壓測：`32` 檔共 **`176/176` 100% 通過**（`13,549` LOC，含 WASM Heap 30,000 次迴圈固定 `67,108,864` bytes 零洩漏）。
  - Playwright Gate 3.G E2E 驗收套件（`e2e/advanced-partdesign-gate3g.spec.ts`，`1,552` LOC）：**`16/16` 100% 通過**（59.8s）。
  - Vite 正式生產打包：`npm run build` **0 錯誤通過**。
- **Gate 3.H 測試狀態 (Task 3.52 ～ Task 3.56)**：
  - `npx tsc --noEmit` **0 錯誤**、`vitest run` **78/78 檔 731/731 100% 通過**、`vitest.occt.config.ts` **37/37 檔 202/202 100% 通過**（含 30,000 次 WASM Heap 固定 `64.00 MB` 零洩漏壓測）、Playwright `e2e/advanced-surface-varfillet-helix-gate3h.spec.ts` **6/6 100% 通過**、`vite build` **0 錯誤通過**。
- **Gate 3.I 測試狀態 (Task 3.57 ～ Task 3.61)**：
  - `tsc --noEmit` **0 錯誤**、`vitest run` **79/79 檔 735/735 100% 通過**、`vitest.occt.config.ts` **41/41 檔 214/214 100% 通過**（含 30,000 次 WASM Heap 固定 `64.00 MB` 零洩漏壓測）、Playwright `e2e/advanced-split-draft-text-wrap-gate3i.spec.ts` **5/5 100% 通過**（`gate3h` 6/6、`exam-308-*` 0 回歸）、`vite build` **0 錯誤通過**。
- **Gate 3.J 測試狀態 (Task 3.72 ～ Task 3.76)**：
  - `tsc --noEmit` **0 錯誤**、`vitest run` **83/83 檔 751/751 100% 通過**、`vitest.occt.config.ts` **57/57 檔 266/266 100% 通過**、`vitest.occt.stress.config.ts` **3/3 檔 4/4 100% 通過**（`HEAPU8` 固定 `64.00 MB` 零洩漏）、Playwright **11 套件 / 37 測項 100% 通過**（`gate3j` 3/3、`gate3g` 16/16、`gate3h` 6/6、`gate3i` 5/5 與 `301-1`/`302-1`/`303-2`/`304-3-3`/`308-1`/`308-2`/`308-3` 全數通過）、`vite build` **0 錯誤通過**。
- **Gate 3.K 測試狀態 (Task 3.78 ～ Task 3.89)**：
  - `tsc --noEmit` **0 錯誤**、`vitest run --pool=forks --no-file-parallelism` **86/86 檔 766/766 通過**、`vitest.occt.config.ts --pool=forks --no-file-parallelism` **67/67 檔 311/311 通過**、`vitest.occt.stress.config.ts --pool=forks --no-file-parallelism` **3/3 檔 4/4 通過**（`HEAPU8` 固定 `67,108,864 bytes / 64.00 MB`，`0 bytes` 增長）、Playwright **12 套件 / 43 測項 100% 通過**（Gate 3.G～3.K 批次 `36/36`，含 `p0-advanced-modeling-gate3k.spec.ts` 6/6、`gate3g` 16/16、`gate3h` 6/6、`gate3i` 5/5、`gate3j` 3/3；丙級考題批次 `exam-301-1` & `exam-302-1` `2/2` 與 `303-2`/`304-3-3`/`308-1`～`308-3` `5/5` 全數通過）、`vite build` **0 錯誤通過**（2330 模組）。
- **Post-Gate 3.K 重大演進 (2026-12-04 ～ 2026-12-27，邁向 Phase 4 組合圖前基線)**：
  - **客製 OCCT 8.0.2 WASM 與相容層（`baseline-occt-8.0.2`）**：已部署 2 分塊客製 WASM `occt-8.0.2-bce8225`（`V8_0_2`、Emscripten `6.0.1`、純 `exnref`、`custom-occt-8.0.yml` + `FwcPrismBuilder`；`totalSize: 25,213,080 bytes` = `24.05 MiB` raw / `7.31 MiB` gzip vs `17.7 MiB` 基線，SHA-256 `df53a15c61fe4cef9eb1106cc49274637abae1a3a7d7d51c9a202c4e9dd33d0a`），並統一經由 `occtCompat.ts`（`installOCCT76CompatLayer(oc)`）與 `getOcctEnumToken` / `isSameOcctEnum` 橋接 `Message_ProgressRange` / `Triangulation` / `BRepTools.Clean` / Emscripten 6.0.1 enum 比較。Stage 3 全回歸通過：**112/112 `.occt.test.*`**（受影響 53 檔 276/276 重驗通過）、**118/118 單元測試（971/971）**、**65/65 Playwright E2E**、`tsc --noEmit` 與 `vite build` 0 錯誤。
  - **P1/P3 輪廓解析與效能引擎 (`Task 3.90 ～ 3.97`)**：已實作 `contourResolver2D.ts`、`SelectedContoursSection.tsx`、`ContourRegionOverlay.ts`、`batchBooleanShapes`、`faceRanges`/`edgeRanges` 二分反查、平行分塊 WASM 啟動＋熱回收 `rehydrateDocument` 與 `e2e/contour-resolver-and-perf-gate3l.spec.ts`。
  - **Shell 隔離沙盒與 4 層效能剖析器**：已完成 `shellSandbox.worker.ts`、`shellSandboxPool.ts`、`shellBinTransfer.ts`（Sprint 1–2）以及 `workers/cad/profiler/`＋`PERF-1/2/3a/3b/3c`。
  - **Sprint 1–6A 幾何強韌度與製造驗證**：完成布林穩定化／SL1–SL3、TNP 持久演變（T01–T04）、變化半徑／縮進圓角（F01–F04）、拔模／掃掠／放樣三態診斷（D01–D02 / S01–S02 / L01–L02）與水密 Binary STL 製造驗證（M01–M03）。
  - **丙級考題與 OCCT 歷史債清零**：完成 `exam-301-1`～`308-3`、`301-3` Loft 與 **9/9 OCCT 歷史技術債清零（`96/96 GREEN`，tag: `baseline-occt-debt-9of9-pass`）**。
  - **Headless 幾何交易管線 Phase 1–5 (`tag: baseline-headless-phase5`)**：完成 `workers/cad/headless/`（11 核心 + 9 adapters）、`window.fwcHeadless` 瀏覽器 AI 橋接、`HeadlessDebugDrawer.tsx`、`e2e/headlessBridge.spec.ts` 與 Y-up 指令 Schema 文件（`a11bd61`）。
  - **Phase 4 組裝件架構定案與 Phase 4A 模組骨架**：依 [`docs/reports/phase4-assembly-architecture-research.md`](reports/phase4-assembly-architecture-research.md) 拆分為 Phase 4A (`Task 4.1`–`4.5`) / 4B (`4.6`–`4.10`) / 4C (`4.11`–`4.15`)。Phase 4A 新增/擴充模組：`src/io/wcasm/` (`sha256.ts`、`assemblyDagGuard.ts`、`WCASMWriter.ts`、`WCASMReader.ts`)、`src/utils/` (`assemblyMath.ts`、`assemblyController.ts`、`headlessAssemblyBridge.ts`)、`src/workers/cad/assembly/PartShapeCache.ts`、`src/workers/assembly/` (`so3Math.ts`、`mateResiduals.ts`、`analyticalFastPath.ts`、`KinematicSolver.ts`、`assembly.worker.ts`)、`src/viewport/` (`AssemblyRenderer.ts`、`SmartMateManager.ts`、`MatePopupToolbar.tsx`)、`src/ui/Dialogs/InsertComponentDialog.tsx`、`src/ui/LeftPanel/` (`AssemblyManagerTree.tsx`、`MatePropertyManager.tsx`)。

---
*文件修訂記錄：v2.3 (2026-12-29 Phase 4C `Task 4.11`–`4.15` / Gate 4.C 總驗收簽核，對齊 `baseline-occt-8.0.2`：新增多層子組裝 `subAssemblyHierarchy.ts`、跨零件三級 TNP `crossPartTnpRepair.ts`、`componentPatterns.ts`、`explodedView.ts` + `ExplodeTrailRenderer.ts`、`assemblyBom.ts` + `AssemblyBomModal.tsx`、`viewportCaptureRegistry.ts`、ISO-10303-21 `stepPart21Assembly.ts` + `stepAssemblyExchange.ts` + 守衛式 `FwcXcafFacade`、`FCStdAssemblyImporter.ts`、`ParametricMapper.ts`、`opfsCache.ts`、`storageQuota.ts`、`backupManager.ts`、`ShortcutPalette.tsx`；驗證全庫 Vitest **124/124 檔 989/989 PASS**、全量 OCCT 8.0.2 **114/114 檔 567/567 PASS**［含 150 實例壓測 `100.00 MiB` 零增長］、Playwright Gate 4A–4C **11/11 PASS**、`tsc` 與 `vite build` **0 錯誤**、YAML 同步 **OK**)*
*先前修訂：v2.2 (2026-12-29 升級至 OCCT 8.0.2 `occt-8.0.2-bce8225` / `V8_0_2` / Emscripten `6.0.1` / 純 `exnref` / 2 分塊 `24.05 MiB` raw / `7.31 MiB` gzip vs `17.7 MiB` 基線)*
