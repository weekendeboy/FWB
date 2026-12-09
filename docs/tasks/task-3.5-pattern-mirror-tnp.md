# Task 3.5：線性/環狀陣列、鏡射特徵與基礎拓撲命名保護（TNP Engine）

> **所屬階段**：Phase 3 — 3D 參數化特徵建模與拓撲命名保護 (PartDesign & TNP)
> **預估工時**：1.5 週
> **前置依賴任務**：Task 3.4（圓角、倒角、薄殼修飾特徵）

---

## 1. 任務目標與範圍 (Goal & Scope)

1. 實作 `makeTransform.ts`：封裝 `gp_Trsf_1`（`SetTranslation_1`、`SetRotation_1`、`SetMirror_3`）與 `BRepBuilderAPI_Transform_2`，支援 3D **線性陣列（`LINEAR_PATTERN`）**、**環狀陣列（`CIRCULAR_PATTERN`）** 與 **鏡射特徵（`MIRRORED`）**。
2. 實作 `TNPEngine.ts`（Topological Naming Problem 防護與幾何指紋比對器）：為選取的 `TopoSubShapeRef`（Face / Edge / Vertex）提取空間幾何指紋（`GeometryFingerprint`：質心座標 `centroid`、表面法向或切線方向 `normalOrTangent`、面積或長度 `areaOrLength`、曲面型別 `surfaceType`）。當上游特徵參數變更導致 B-Rep 重算、子圖元 `localIndex` 編號洗牌時，透過加權歐氏距離與法向內積自動尋回對應子圖元！
3. 實作 `Pattern3DPropertyManager.tsx`：提供 3D 線性陣列、3D 環狀陣列與 3D 鏡射三合一參數輸入面板與即時黃色半透明預覽。
   > **注意（檔案命名隔離）**：`PatternPropertyPanel.tsx` 與 `MirrorPropertyPanel.tsx` 已用於 2D 草圖陣列與鏡射，3D 實體陣列/鏡射面板必須命名為 `Pattern3DPropertyManager.tsx`，嚴禁覆寫 2D 草圖面板！

---

## 2. 嚴格檔案邊界 (Strict File Boundaries)

### 允許新增或修改的檔案 (`[NEW]` / `[EDIT]`)
- `[NEW] FreeWebCad/src/workers/cad/operations/makeTransform.ts`
- `[NEW] FreeWebCad/src/workers/cad/TNPEngine.ts`
- `[EDIT] FreeWebCad/src/types/occ.ts`
- `[EDIT] FreeWebCad/src/workers/cad/DAGEngine.ts`
- `[EDIT] FreeWebCad/src/workers/cad/cad.worker.ts`
- `[EDIT] FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts`
- `[EDIT] FreeWebCad/src/workers/cad/operations/makeThickSolid.ts`
- `[NEW] FreeWebCad/src/ui/LeftPanel/Pattern3DPropertyManager.tsx`
- `[EDIT] FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`
- `[EDIT] FreeWebCad/src/ui/CommandManager/CommandManager.tsx`
- `[NEW] FreeWebCad/src/workers/__tests__/makeTransformAndTNP.occt.test.ts`

### 唯讀參考索引 (Read-Only Reference Index)
- `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
- `docs/ARCHITECTURE_MAPPING.md`（第 1.1 節、第 2.1 節、第 2.3 節、第 3.3 節、第 4.1 節、第 4.5 節）
- `FreeWebCad/src/types/tnp.ts`、`FreeWebCad/src/types/features.ts`
- **精準點讀 C++ 原始碼（限制最多 3 個檔案，僅在需要核對演算法時開啟）**：
  1. `FreeCAD-main/src/App/ElementNamingUtils.h`
  2. `FreeCAD-main/src/Mod/PartDesign/App/FeatureLinearPattern.cpp`
  3. `FreeCAD-main/src/Mod/PartDesign/App/FeaturePolarPattern.cpp`

---

## 3. 核心技術規格 (Core Technical Specifications)

1. **3D 陣列與鏡射變換 (`makeTransform.ts`) — 已實測驗證之 WASM 簽章**：
   - **線性陣列 (`LINEAR_PATTERN`)**：
     - 給定單位方向 $\vec{u}$、間距 $s = \text{spacing}$、總數 $N = \text{count}$（$N \ge 2$）：
     - 對 $k = 1 \dots N-1$，建立平移向量 $\vec{v}_k = k \cdot s \cdot \vec{u}$：
       ```ts
       const trsf = scope.track(new oc.gp_Trsf_1());
       const vec = scope.track(new oc.gp_Vec_4(vk.x, vk.y, vk.z));
       trsf.SetTranslation_1(vec);
       const xform = scope.track(new oc.BRepBuilderAPI_Transform_2(sourceShape, trsf, true));
       const instShape = scope.track(xform.Shape());
       ```
     - 將各實例依序以 `BRepAlgoAPI_Fuse_3(accShape, instShape)` 聯集至主實體。
   - **環狀陣列 (`CIRCULAR_PATTERN`)**：
     - 根據 `axisRef` 建立旋轉軸 `gp_Ax1_2(axisOrigin, axisDir)`。
     - 若 `isEqualSpacing === true`，步進角 $\Delta\theta = \frac{\text{totalAngle}}{N} \cdot \frac{\pi}{180}$（若 $\text{totalAngle} = 360^\circ$ 則為 $\frac{2\pi}{N}$）；否則 $\Delta\theta = \text{totalAngle} \cdot \frac{\pi}{180}$。
     - 對 $k = 1 \dots N-1$，呼叫 `trsf.SetRotation_1(ax1, k * deltaRad)` 與 `new oc.BRepBuilderAPI_Transform_2(sourceShape, trsf, true)`，再以 `BRepAlgoAPI_Fuse_3` 聯集。
   - **鏡射特徵 (`MIRRORED`)**：
     - 根據 `mirrorPlaneRef`（基準面 `'plane-front'` / `'plane-top'` / `'plane-right'`、`DatumPlaneFeature` 或 3D 實體平面 `TopoSubShapeRef`）提取鏡射平面原點 $O$ 與法向 $\vec{n}$。
     - 建立 `const mirrorAx2 = scope.track(new oc.gp_Ax2_3(originPnt, normalDir));`（2 參數多載已於本 WASM build 實測通過），呼叫 `trsf.SetMirror_3(mirrorAx2)` 與 `new oc.BRepBuilderAPI_Transform_2(sourceShape, trsf, true)`，最後以 `BRepAlgoAPI_Fuse_3(baseShape, mirroredShape)` 聯集。
2. **拓撲命名保護與幾何指紋比對器 (`TNPEngine.ts`) — 已實測驗證之 WASM 簽章**：
   - **提取指紋 (`computeSubShapeFingerprint`)**：
     - **關鍵綁定警告**：本專案 WASM build 中，`oc.BRepGProp.SurfaceProperties_1` 與 `oc.BRepGProp.LinearProperties` **強制要求傳入 4 個參數** `(shape, props, skipShared, useTriangulation)`（僅傳 3 個參數會拋出 `BindingError: expected 4 args!`）！
     - **對 `FACE`**：
       ```ts
       const props = scope.track(new oc.GProp_GProps_1());
       oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
       const area = props.Mass();
       const com = scope.track(props.CentreOfMass());
       const centroid = { x: com.X(), y: com.Y(), z: com.Z() };
       const surfAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
       const surfTypeEnum = surfAdaptor.GetType();
       ```
       - 若為平面（`surfTypeEnum === oc.GeomAbs_SurfaceType.GeomAbs_Plane`），透過 `surfAdaptor.Plane().Axis().Direction()` 提取單位法向量（若 `face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED` 則取反）。
     - **對 `EDGE`**：
       ```ts
       const props = scope.track(new oc.GProp_GProps_1());
       oc.BRepGProp.LinearProperties(edge, props, false, false);
       const length = props.Mass();
       const com = scope.track(props.CentreOfMass());
       ```
   - **指紋尋回演算法 (`resolveSubShapeRef`)**：
     - 當上游形體重算後，先檢查原 `ref.localIndex` 處的子圖元指紋是否與 `ref.persistentFingerprint` 高度吻合（快速路徑）。
     - 若原 `localIndex` 不吻合（或超出索引範圍），走訪新形體中同類型（`FACE` / `EDGE` / `VERTEX`）的所有候選子圖元，過濾掉 `surfaceType` 不一致者，計算加權匹配分數：
       $$S_i = w_c \frac{\|\mathbf{c}_i - \mathbf{c}_{\text{ref}}\|}{\max(L_{\text{char}}, 1.0)} + w_n \bigl(1 - |\hat{\mathbf{n}}_i \cdot \hat{\mathbf{n}}_{\text{ref}}|\bigr) + w_a \frac{|A_i - A_{\text{ref}}|}{\max(A_{\text{ref}}, 10^{-3})}$$
     - 選取分數最低且滿足閾值（例如法向夾角 $< 30^\circ$、面積相對誤差 $< 50\%$）的候選索引作為更新後的 `localIndex`，使下游 `Fillet`、`Chamfer`、`ThickSolid` 與 `Sketch.supportFaceRef` 在上游尺寸修改或鑽孔插入後自動跟隨，不發生跳邊或破面！

---

## 4. 驗收標準與測試案例 (Acceptance Criteria & Test Cases)

1. **線性陣列、環狀陣列與鏡射體積驗證（`makeTransformAndTNP.occt.test.ts`）**：
   - 建立 $20 \times 20 \times 10\text{ mm}$ 實心方塊（體積 $4000\text{ mm}^3$），以 $X=0$ 平面執行 `MIRRORED` 鏡射合併，驗證合併後體積精確為 $8000\text{ mm}^3$。
   - 建立圓柱凸台並執行 $N=4$、`spacing = 25` 之 `LINEAR_PATTERN` 與 $N=6$、`360°` 之 `CIRCULAR_PATTERN`，驗證實例數量與總體積完全符合理論值。
2. **TNP 拓撲重洗牌自動尋回驗證（核心驗收）**：
   - 建立基礎方塊 `Pad1` $\rightarrow$ 在頂面某條邊建立 `Fillet1`（記錄該邊的 `persistentFingerprint`）。
   - 修改 `Pad1` 尺寸並在 `Fillet1` 之前插入一個貫穿除料孔 `Pocket1`（導致底層 `TopExp_Explorer` 的邊線 `localIndex` 順序徹底改變）。
   - 驗證 `TNPEngine.resolveSubShapeRef` 能透過 `persistentFingerprint`（質心、切線方向、長度）100% 尋回原本那條頂部邊線的新 `localIndex`，使 `Fillet1` 重算成功且不跳到錯誤的孔邊上！
3. **3D 表面附著草圖 TNP 聯動驗證**：
   - 當 `Sketch` 附著於 `Pad1` 某側面（`supportFaceRef` 含 `persistentFingerprint`），當 `Pad1` 厚度改變或上游特徵拓撲索引變動時，`DAGEngine` 透過 `TNPEngine` 尋回該側面並更新草圖平面位置。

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
- [ ] 確認 `TNPEngine.ts` 中 `GProp_GProps_1`、`props.CentreOfMass()`、`BRepAdaptor_Surface_2` 及 `makeTransform.ts` 中所有 `gp_Trsf_1`、`BRepBuilderAPI_Transform_2` 實例 100% 納入 `OCCTScope` 釋放。
