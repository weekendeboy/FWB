# Task 3.2：伸長填料與除料（Pad & Pocket）及黃色半透明即時預覽

> **所屬階段**：Phase 3 — 3D 參數化特徵建模與拓撲命名保護 (PartDesign & TNP)
> **預估工時**：1.5 週
> **前置依賴任務**：Task 3.1（`DAGEngine.ts` 與回溯引擎）

---

## 1. 任務目標與範圍 (Goal & Scope)

1. 實作 `makePrism.ts` 與 `booleanOps.ts`：封裝 `BRepPrimAPI_MakePrism_1`、`BRepAlgoAPI_Fuse_3`、`BRepAlgoAPI_Cut_3`、`BRepAlgoAPI_Common_3` 與 `BRepOffsetAPI_DraftAngle_2`，支援單向、雙向（`depth` + `depth2`）、對稱（`isSymmetric`）、反向（`isReversed`）、完全貫穿（`isThroughAll`）與拔模角（`draftAngle`）之填料（Pad / Boss-Extrude）與除料（Pocket / Cut-Extrude）。
2. 串聯 **SolidWorks 風格黃色半透明即時預覽網格（`PreviewMeshRenderer.ts` ⇄ `CADViewport.tsx`）**：當用戶在左側 `PropertyManager`（`PadPropertyManager.tsx` / `PocketPropertyManager.tsx`）調整深度或切換方向時，CAD Worker 透過 `generateFeaturePreview` 即時計算預覽網格（不寫入 `ShapeRegistry` 快取），回傳主執行緒以黃色半透明網格渲染。
3. 支援參數算式輸入（整合 `parseMathExpression` 與全域設計變數 `DocumentTree.variables`），並於按下綠勾 `✓`（或 `Enter`）後正式寫入 `DocumentTree` 並觸發 `DAGEngine` 重算。

---

## 2. 嚴格檔案邊界 (Strict File Boundaries)

### 允許新增或修改的檔案 (`[NEW]` / `[EDIT]`)
- `[NEW] FreeWebCad/src/workers/cad/operations/makePrism.ts`
- `[NEW] FreeWebCad/src/workers/cad/operations/booleanOps.ts`
- `[EDIT] FreeWebCad/src/types/occ.ts`
- `[EDIT] FreeWebCad/src/workers/cad/DAGEngine.ts`
- `[EDIT] FreeWebCad/src/workers/cad/cad.worker.ts`
- `[EDIT] FreeWebCad/src/viewport/PreviewMeshRenderer.ts`
- `[EDIT] FreeWebCad/src/viewport/CADViewport.tsx`
- `[NEW] FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx`
- `[NEW] FreeWebCad/src/ui/LeftPanel/PocketPropertyManager.tsx`
- `[EDIT] FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`
- `[EDIT] FreeWebCad/src/ui/CommandManager/CommandManager.tsx`
- `[NEW] FreeWebCad/src/workers/__tests__/makePrism.occt.test.ts`

### 唯讀參考索引 (Read-Only Reference Index)
- `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
- `docs/ARCHITECTURE_MAPPING.md`（第 1.1 節、第 2.3 節、第 3.3 節、第 4.3–4.5 節、第 5 節）
- `FreeWebCad/src/types/features.ts`、`FreeWebCad/src/types/worker-rpc.ts`
- **精準點讀 C++ 原始碼（限制最多 3 個檔案，僅在需要核對演算法時開啟）**：
  1. `FreeCAD-main/src/Mod/PartDesign/App/FeaturePad.cpp`
  2. `FreeCAD-main/src/Mod/PartDesign/App/FeaturePocket.cpp`
  3. `FreeCAD-main/src/Mod/PartDesign/App/FeatureExtrude.cpp`

---

## 3. 核心技術規格 (Core Technical Specifications)

1. **伸長向量與多重輪廓處理 (`makePrism.ts`)**：
   - 從對應 `SketchFeature` 讀取空間平面法向 $\vec{n} =$ `sketch.plane.normal`（已反映 `attachmentOffset` 與 `isPlaneReversed`）。
   - 若 `isReversed === true`，則有效主方向 $\vec{d} = -\vec{n}$，否則 $\vec{d} = \vec{n}$。
   - **支援多重分離外圍輪廓**：當 `makeWireFaces` 對同一草圖回傳多個 `TopoDS_Face`（或 `TopoDS_Compound`）時，`makePrism` 可直接將 `TopoDS_Face` 或 `TopoDS_Compound` 傳入 `new oc.BRepPrimAPI_MakePrism_1(profileShape, vec, false, true)`。
   - **單向伸長（Blind）**：建立 `gp_Vec_4(d.x * depth, d.y * depth, d.z * depth)`，呼叫 `new oc.BRepPrimAPI_MakePrism_1(profileShape, vec, false, true)`。
   - **對稱伸長（`isSymmetric === true` / Mid Plane）**：先將輪廓沿 $-\vec{d} \cdot (\text{depth} / 2)$ 以 `BRepBuilderAPI_Transform_2` 平移，再沿 $+\vec{d} \cdot \text{depth}$ 伸長（或正向與反向各伸長 $\text{depth}/2$ 後以 `BRepAlgoAPI_Fuse_3` 聯集）。
   - **雙向非對稱伸長（`depth2 !== undefined && depth2 > 0`）**：分別沿 $+\vec{d} \cdot \text{depth}$ 與 $-\vec{d} \cdot \text{depth2}$ 產生兩組柱體，再以 `BRepAlgoAPI_Fuse_3` 合併。
   - **完全貫穿（`PocketFeature.isThroughAll === true`）**：計算基底實體在方向 $\vec{d}$ 上的最大跨距（或取安全穿透深度 $\ge \max(\text{depth}, 1000\text{ mm})$），確保完全貫穿目標實體。
   - **拔模角（`PadFeature.draftAngle`）**：若 `draftAngle` 非零，使用本專案 WASM 已驗證綁定的 `new oc.BRepOffsetAPI_DraftAngle_2(prismSolid)`，走訪柱體側面（法向與 $\vec{d}$ 垂直之平面）呼叫 `draft.Add(lateralFace, pullDir, angleRad, neutralPln, true)` 並執行 `draft.Build()`（**注意：嚴禁呼叫不存在的 `BRepOffsetAPI_MakeDraft_1`**）。
2. **布林運算封裝 (`booleanOps.ts`) 與已驗證 WASM 簽章**：
   - **重要綁定提醒**：本專案 `public/occ/opencascade.wasm` 為 OCCT 7.4/7.5 綁定，**不存在 `Message_ProgressRange_1`**！所有布林建構子僅接受 2 個形體參數：
     - 聯集：`const mkFuse = scope.track(new oc.BRepAlgoAPI_Fuse_3(baseShape, toolShape));`
     - 差集：`const mkCut = scope.track(new oc.BRepAlgoAPI_Cut_3(baseShape, toolShape));`
     - 交集：`const mkCommon = scope.track(new oc.BRepAlgoAPI_Common_3(baseShape, toolShape));`
   - **Pad（填料）**：若當前 `PartBody` 尚無前置 3D 實體（首個實體特徵），直接以 `prismShape` 作為主體；若已有前置實體 `baseShape`，執行 `BRepAlgoAPI_Fuse_3(baseShape, prismShape)`。
   - **Pocket（除料）**：必須存在前置實體 `baseShape`，執行 `BRepAlgoAPI_Cut_3(baseShape, prismShape)`。
3. **黃色半透明預覽管線 (`PreviewMeshRenderer.ts` ⇄ `CADViewport.tsx`)**：
   - `CADWorker.generateFeaturePreview(doc, activeFeature)`：執行臨時 `makePrism`（與必要的布林或單獨工具體預覽）並呼叫 `tesselateShape`，透過 `Comlink.transfer` 回傳 `TransferableMeshPayload`，並在 `finally` 中將該臨時預覽 `TopoDS_Shape` 立即 `.delete()`（**絕不寫入 `ShapeRegistry`**）。
   - `CADViewport.tsx` 掛載 `PreviewMeshRenderer` 實例：接收預覽 Payload 渲染半透明黃色網格與深黃色邊線；當用戶點擊綠勾 `✓`（確認）或紅叉 `✗`（取消）時，立即呼叫 `previewRenderer.clear()` 並 `.dispose()` 釋放預覽 `BufferGeometry` 與 `boundsTree`。

---

## 4. 驗收標準與測試案例 (Acceptance Criteria & Test Cases)

1. **填料與除料體積精確驗證（`makePrism.occt.test.ts`）**：
   - 建立 $40 \times 40\text{ mm}$ 矩形草圖，執行 `Pad`（`depth = 20`），以 `BRepGProp.VolumeProperties_1` 驗證實體體積為 $32000\text{ mm}^3$，表面數 = 6、邊線數 = 12。
   - 於頂面建立 $R = 5\text{ mm}$ 圓形草圖，執行 `Pocket`（`isThroughAll = true`, `isReversed = true`），驗證貫穿圓孔切除後體積精確減少 $\pi \times 5^2 \times 20 \approx 1570.796\text{ mm}^3$。
2. **對稱與雙向伸長驗證**：驗證 `isSymmetric = true` 與 `depth2 = 10` 之雙向伸長邊界座標與體積完全符合理論值。
3. **預覽記憶體零洩漏驗證**：連續觸發 30 次 `generateFeaturePreview` 並清除預覽，驗證 `ShapeRegistry` 項目數不變、WASM 線性記憶體無洩漏，且 Three.js `PreviewMeshRenderer.clear()` 正確釋放 `BufferGeometry`。

---

## 5. 強制自我檢查協定 (Self-Check Protocol)

完成本任務後，代理人必須於終端機實際執行以下指令並確認全數通過：
```powershell
cd FreeWebCad
npx.cmd tsc --noEmit
npx.cmd vitest run
npm.cmd run test:occt
npx.cmd vite build
```
- [ ] `tsc --noEmit` 零錯誤、零 `any`（`types/occ.ts` 完整宣告新增之 OCCT 類別）。
- [ ] `vitest run` 與 `npm run test:occt` 全數通過。
- [ ] `vite build` 打包成功。
- [ ] 確認 `makePrism.ts` 與 `booleanOps.ts` 中所有暫存 `gp_Vec`、`BRepPrimAPI_MakePrism_1`、`BRepAlgoAPI_*` 100% 納入 `OCCTScope` 釋放。
