# Task 3.3：旋轉填料與除料（Revolve Boss & Groove）

> **所屬階段**：Phase 3 — 3D 參數化特徵建模與拓撲命名保護 (PartDesign & TNP)
> **預估工時**：1 週
> **前置依賴任務**：Task 3.2（`booleanOps.ts` 與預覽管線）

---

## 1. 任務目標與範圍 (Goal & Scope)

1. 實作 `makeRevol.ts`：封裝 `BRepPrimAPI_MakeRevol_1`（指定弧度角）與 `BRepPrimAPI_MakeRevol_2`（完整 $360^\circ$），支援草圖繞指定中心線、草圖線段、基準軸或 3D 直線邊進行旋轉填料（`REVOLVE`）與旋轉切除（`GROOVE`）。
2. 實作 `RevolvePropertyManager.tsx` 與 `GroovePropertyManager.tsx`：提供旋轉軸選取（自動偵測草圖內第一條建構線 `isConstruction: true` 作為預設旋轉軸）、旋轉角度輸入（支援算式與全域變數，預設 `360°`）、反向切換與即時黃色半透明預覽。

---

## 2. 嚴格檔案邊界 (Strict File Boundaries)

### 允許新增或修改的檔案 (`[NEW]` / `[EDIT]`)
- `[NEW] FreeWebCad/src/workers/cad/operations/makeRevol.ts`
- `[EDIT] FreeWebCad/src/types/occ.ts`
- `[EDIT] FreeWebCad/src/workers/cad/DAGEngine.ts`
- `[EDIT] FreeWebCad/src/workers/cad/cad.worker.ts`
- `[NEW] FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx`
- `[NEW] FreeWebCad/src/ui/LeftPanel/GroovePropertyManager.tsx`
- `[EDIT] FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`
- `[EDIT] FreeWebCad/src/ui/CommandManager/CommandManager.tsx`
- `[NEW] FreeWebCad/src/workers/__tests__/makeRevol.occt.test.ts`

### 唯讀參考索引 (Read-Only Reference Index)
- `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
- `docs/ARCHITECTURE_MAPPING.md`（第 1.1 節、第 2.3 節、第 3.3 節、第 4.1 節、第 4.3–4.4 節）
- `FreeWebCad/src/types/features.ts`、`FreeWebCad/src/workers/cad/operations/makeWireFace.ts`
- **精準點讀 C++ 原始碼（限制最多 3 個檔案，僅在需要核對演算法時開啟）**：
  1. `FreeCAD-main/src/Mod/PartDesign/App/FeatureRevolution.cpp`
  2. `FreeCAD-main/src/Mod/PartDesign/App/FeatureGroove.cpp`
  3. `FreeCAD-main/src/Mod/PartDesign/App/FeatureRevolved.cpp`

---

## 3. 核心技術規格 (Core Technical Specifications)

1. **旋轉軸解析與 `gp_Ax1` 建構 (`makeRevol.ts`)**：
   - 依據 `RevolveFeature.axisRef` / `GrooveFeature.axisRef` 支援三類軸線來源：
     1. **草圖內部線段 ID（優先自動選取草圖內 `isConstruction === true` 之中心線）**：從 `sketch.entities[axisRef]` 取得 `SketchLineEntity` 的起點与終點 `SketchPointEntity`，透過 `project2Dto3D(pStart, sketch.plane)` 與 `project2Dto3D(pEnd, sketch.plane)` 轉為三維世界座標 $P_1, P_2$，計算方向向量 $\vec{v} = P_2 - P_1$。
     2. **標準基準軸或草圖局部軸**：`'axis-x'` $(1,0,0)$、`'axis-y'` $(0,1,0)$、`'axis-z'` $(0,0,1)$，或草圖平面局部 `'u-axis'`（`sketch.plane.uAxis`）、`'v-axis'`（`sketch.plane.vAxis`），通過 `sketch.plane.origin`。
     3. **3D 實體直線邊參照（`${featureId}:Edge:${localIndex}`）**：從 `ShapeRegistry` 取得對應 `TopoDS_Edge`，透過 `BRepAdaptor_Curve_2(edge)` 提取起終點計算軸線。
   - 若 `isReversed === true`，將軸方向反轉（$\vec{v} \leftarrow -\vec{v}$）。
   - 使用 `scope.track(new oc.gp_Pnt_3(p1.x, p1.y, p1.z))` 與 `scope.track(new oc.gp_Dir_4(v.x, v.y, v.z))` 建立 `scope.track(new oc.gp_Ax1_2(pnt, dir))`。
2. **旋轉實體建構與布林整合（已驗證 WASM 簽章）**：
   - 將角度轉為弧度：$\theta = \text{angle} \times \frac{\pi}{180}$（限制 $0 < \text{angle} \le 360$）。
   - 當 $|\text{angle} - 360| < 10^{-6}$ 時，可呼叫 `new oc.BRepPrimAPI_MakeRevol_2(profileShape, ax1, false)` 或 `new oc.BRepPrimAPI_MakeRevol_1(profileShape, ax1, 2 * Math.PI, false)`；部分角度則呼叫 `new oc.BRepPrimAPI_MakeRevol_1(profileShape, ax1, angleRad, false)`。
   - **Revolve（旋轉填料）**：若當前 `PartBody` 無前置實體，直接回傳旋轉實體；否則呼叫 `booleanOps` 的 `BRepAlgoAPI_Fuse_3(baseShape, revolShape)`。
   - **Groove（旋轉除料）**：呼叫 `booleanOps` 的 `BRepAlgoAPI_Cut_3(baseShape, revolShape)` 從基底實體切除旋轉槽。
3. **輪廓跨越旋轉軸防呆檢查**：
   - 執行旋轉前，檢查草圖封閉輪廓頂點是否橫跨旋轉軸兩側（即有向距離同時存在正值與負值且絕對值 $> 10^{-5}$）；若橫跨旋轉軸導致自相交，明確回報錯誤訊息提醒用戶修正草圖輪廓。

---

## 4. 驗收標準與測試案例 (Acceptance Criteria & Test Cases)

1. **$360^\circ$ 圓環體 / 空心圓筒旋轉填料驗證（`makeRevol.occt.test.ts`）**：
   - 建立距離旋轉軸（$Y$ 軸或草圖建構中心線）半徑 $R_{\text{in}} = 10\text{ mm}$ 至 $R_{\text{out}} = 20\text{ mm}$、高度 $H = 15\text{ mm}$ 的矩形草圖，執行 $360^\circ$ `Revolve`，驗證生成之空心圓筒體積精確等於 $\pi (20^2 - 10^2) \times 15 = 14137.167\text{ mm}^3$。
2. **部分角度旋轉（$180^\circ$）與 `Groove` 旋轉挖槽驗證**：
   - 在上述圓筒外緣建立 $4 \times 4\text{ mm}$ 截面草圖並執行 $360^\circ$ `Groove` 旋轉除料，驗證環形凹槽切除後之體積與表面拓撲數量完全正確。
3. **WASM 記憶體零洩漏驗證**：確認 `gp_Ax1_2`、`BRepPrimAPI_MakeRevol_1` / `_2` 全數由 `OCCTScope` 自動回收。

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
- [ ] `tsc --noEmit` 零錯誤、零 `any`。
- [ ] `vitest run` 與 `npm run test:occt` 全數通過。
- [ ] `vite build` 打包成功。
- [ ] 確認所有 `gp_Pnt`、`gp_Dir`、`gp_Ax1`、`BRepPrimAPI_MakeRevol_*` 實例 100% 納入 `OCCTScope` 釋放。
