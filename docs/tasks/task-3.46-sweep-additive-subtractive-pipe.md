# Task 3.46：路徑掃掠增料與除料 (`AdditivePipe` / `SubtractivePipe`) — 空間路徑管路與溝槽建模

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.44, Task 3.45 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.46：路徑掃掠增料與除料 (`AdditivePipe` / `SubtractivePipe`) — 空間路徑管路與溝槽建模

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：實作參數化路徑掃掠增料 (`ADD`) 與路徑掃掠切除除料 (`SUBTRACT`) 特徵，對應 FreeCAD `PartDesign::AdditivePipe` 與 `PartDesign::SubtractivePipe`，支援 2D 截面沿另一張 2D 草圖路徑曲線（直線/圓弧/橢圓/拋物線/B-Spline 混合連續路徑）或 3D 實體表面邊線鏈掃掠出管路、O 型環密封槽或流道模型。
2. **精準點讀 C++ 參考庫（僅允許開啟下列 2 個檔案，嚴禁全庫搜尋）**：
   - `FreeCAD-main/src/Mod/PartDesign/App/FeaturePipe.h`
   - `FreeCAD-main/src/Mod/PartDesign/App/FeaturePipe.cpp`（重點點讀 `Pipe::execute`、`makePipeShell` 與 `Trihedron` 標架模式轉換）
3. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 `OCCTScope` RAII 管理）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`（第 4.2 節成線框、第 4.4 節布林、第 5 節記憶體規範）
   - `FreeWebCad/src/types/features.ts` & `FreeWebCad/src/types/occ.ts`
   - `FreeWebCad/src/workers/cad/operations/wireEdgeBuilder.ts` & `makeWireFace.ts`
   - `FreeWebCad/src/workers/cad/operations/booleanOps.ts`
   - `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` & `dagFingerprint.ts` & `dagReferenceResolver.ts` & `cad.worker.ts`

---

#### 【核心問題與技術目標】

1. **掃掠資料契約與 OpenCASCADE 綁定（`src/types/features.ts` & `src/types/occ.ts`）**：
   - 擴充 `FeatureType`：`... | 'SWEEP'`。
   - 新增 `SweepFeature` 介面：
     - `operation`: `'ADD' | 'SUBTRACT'`（增料對應 `AdditivePipe` / 除料對應 `SubtractivePipe`）
     - `profileSketchId: string`（截面輪廓草圖 ID，支援單迴路與內孔同心雙迴路如空心圓管）
     - `pathSketchId?: string`（選用另一張 2D 草圖作為掃掠路徑骨架，自動串聯其開放或封閉曲線群為連續 G0/G1 `TopoDS_Wire`）
     - `pathEdgeRefs?: TopoSubShapeRef[]`（選用 3D 實體上點選的單條或多條連續邊線作為空間 3D 掃掠路徑，並經 TNP 解析）
     - `orientationMode`: `'STANDARD' | 'FRENET' | 'FIXED' | 'BINORMAL'`（預設 `'STANDARD'` 修正 Frenet、`BRepOffsetAPI_MakePipeShell`）
     - `binormalVector?: Vector3D`（當 `orientationMode === 'BINORMAL'` 時之指定常數副法線/導引向量）
     - `transitionMode`: `'TRANSFORMED' | 'RIGHT_CORNER' | 'ROUND_CORNER'`（轉角處理方式，對應實測驗證之 `BRepBuilderAPI_TransitionMode`）
     - `mergeSolids?: boolean`（增料時是否與主實體合併，預設 `true`）
   - 在 `src/types/occ.ts` 補齊經實測驗證之 `opencascade.js` 綁定介面：
     - `BRepOffsetAPI_MakePipe_1(spineWire, profileShape)`
     - `BRepOffsetAPI_MakePipe_2(spineWire, profileShape, trihedronMode, forceApproxC1)`（搭配 `GeomFill_Trihedron`）
     - `BRepOffsetAPI_MakePipeShell(spineWire)`：`.SetMode_1(isFrenet)`、`.SetMode_2(binormalDir)`、`.SetTransitionMode(mode)`、`.Add_1(profileWire, withContact, withCorrection)`、`.Build()`、`.MakeSolid()`、`.IsDone()`、`.Shape()`。

2. **路徑線框組裝器與 OCCT 掃掠運算核心（`FreeWebCad/src/workers/cad/operations/makeSweep.ts`）**：
   - **連續路徑 `TopoDS_Wire` 建構 (`buildPathSpineWire`)**：
     - 復用 `wireEdgeBuilder.ts` 的曲線幾何建構函式將 `pathSketchId` 內的非建構幾何圖元轉為 `TopoDS_Edge` 陣列，或透過 `resolveSubShapeRef` 解析 `pathEdgeRefs` 提取 3D 邊線；使用幾何端點鄰接拓撲自動排序首尾相連成單一有序 `TopoDS_Wire`（支援直線+圓弧相切、多段 B-Spline、封閉環形 O-Ring 路徑）。
     - **前置檢查**：若路徑斷裂成多條互不相連的子鏈或路徑長度 $< 10^{-4}\text{mm}$，明確拋出可讀中文錯誤訊息；支援僅取與截面交會之連通路徑。
   - **單孔/多孔空心掃掠支援**：
     - 對 `profileSketchId` 利用 `makeWireFace` / `wireFaceNesting` 萃取外環與內孔 `TopoDS_Wire`（或直接取得 `TopoDS_Face`）。
     - 若為 `STANDARD` 無特殊轉角要求且單面，呼叫 `new oc.BRepOffsetAPI_MakePipe_1(spineWire, profileFace)`；若需指定 `FRENET`、`FIXED`、`BINORMAL` 或 `RIGHT_CORNER` / `ROUND_CORNER` 轉角，使用 `BRepOffsetAPI_MakePipeShell(spineWire)` 分別將外環與各內孔線框掃掠為 Solid (`Add_1(wire, false, false)` -> `Build()` -> `MakeSolid()`)，並對內孔執行 `cutShapes` 相減，確保空心圓管壁完全貫通不封堵！
   - **增料 / 除料與工具體註冊**：
     - 產出掃掠工具體後透過 `setFeatureTool(sweep.id, operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy)` 註冊以供後續陣列/鏡射，並依 `operation` 呼叫 `fuseShapes` / `cutShapes`（含 `unifySameDomain`）。
     - 嚴格使用 `OCCTScope` 追蹤所有中間產物與 `BRepOffsetAPI_MakePipe*` 實例，100% 零洩漏。

3. **DAG 執行、預覽與 PropertyManager UI（`SweepPropertyManager.tsx`）**：
   - 更新 `dagFingerprint.ts` 建立 `SWEEP` 對 `profileSketchId`、`pathSketchId` 與 `pathEdgeRefs[*].sourceFeatureId` 的 DAG 依賴圖。
   - 更新 `cad.worker.ts` 實作 `SWEEP` 黃色半透明預覽網格生成。
   - 於 `CommandManager.tsx` Features 分頁新增 **「掃掠填料 (Sweep Boss)」** 與 **「掃掠除料 (Sweep Cut)」** 按鈕。
   - 新建 `FreeWebCad/src/ui/LeftPanel/SweepPropertyManager.tsx`：
     - 雙選取插槽：藍色「輪廓截面 (Profile Sketch)」下拉與視埠點擊、紫色「掃掠路徑 (Path Sketch / 3D Edges)」多模式選擇器（切換為 `EDGE` 選取模式時支持點選多段實體邊線或路徑草圖線段）。
     - 方向模式（Standard / Frenet / Fixed / Binormal）與轉角過渡模式（Transformed / Right Corner / Round Corner）切換。
     - 於 `FeatureManagerTree.tsx` 消費隱藏 `profileSketchId` 與 `pathSketchId`，雙擊支援原位參數重編。

4. **真實 OCCT WASM 測試（`makeSweep.occt.test.ts`）**：
   - 測試 1：圓形截面沿 L 型「直線+1/4圓弧」2D 草圖路徑掃掠彎管，驗證體積近似 $V = \pi r^2 L_{\text{spine}}$（誤差 $< 0.5\%$）。
   - 測試 2：同心雙圓環截面掃掠空心圓管，驗證內孔貫通且實測體積符合 $\pi (R_{\text{out}}^2 - R_{\text{in}}^2) L$。
   - 測試 3：`SubtractivePipe` 沿長方體上表面環形或 B-Spline 槽道掃掠切除 O 型環溝槽，驗證體積正確減少且水密無破面。
   - 測試 4：`pathEdgeRefs` 沿既有立方體邊線掃掠並經 TNP 與 `OCCTScope` 200 次迴圈零記憶體洩漏驗證。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 SWEEP 與 SweepFeature 型別契約
│   └── occ.ts                                              # [EDIT] 補齊 BRepOffsetAPI_MakePipe_1/_2, MakePipeShell 與枚舉綁定
├── workers/
│   ├── cad/
│   │   ├── operations/
│   │   │   ├── wireEdgeBuilder.ts                          # [EDIT] 匯出開放路徑排序成單一連續 TopoDS_Wire 輔助函式
│   │   │   └── makeSweep.ts                                # [NEW] 路徑掃掠增料/除料幾何建構與轉角標架引擎
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 新增 SWEEP 特徵執行調度與工具體快取
│   │   ├── dagFingerprint.ts                               # [EDIT] 新增 SWEEP 依賴圖與指紋計算
│   │   └── cad.worker.ts                                   # [EDIT] 新增 SWEEP 特徵即時預覽
│   └── __tests__/
│       └── makeSweep.occt.test.ts                          # [NEW] 彎管/空心管/O-Ring除料溝槽/B-Spline路徑真實 OCCT WASM 測試
└── ui/
    ├── CommandManager/CommandManager.tsx                   # [EDIT] 新增「掃掠填料」與「掃掠除料」工具按鈕
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 SWEEP -> SweepPropertyManager
        └── SweepPropertyManager.tsx                        # [NEW] 雙選取框掃掠特徵屬性面板
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過。
- [ ] `npm run test:occt` 通過（含 `makeSweep.occt.test.ts`）。
- [ ] `npm run build` 正式打包零錯誤。
```
