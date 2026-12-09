# Task 3.4：3D 邊界圓角（Fillet）、倒角（Chamfer）與薄殼掏空（Shell / ThickSolid）

> **所屬階段**：Phase 3 — 3D 參數化特徵建模與拓撲命名保護 (PartDesign & TNP)
> **預估工時**：1.5 週
> **前置依賴任務**：Task 3.3（3D 實體特徵管線與子圖元選取）

---

## 1. 任務目標與範圍 (Goal & Scope)

1. 實作 `makeFilletChamfer.ts`：封裝 `BRepFilletAPI_MakeFillet` 與 `BRepFilletAPI_MakeChamfer`，支援透過 3D 視埠點選多條 `TopoDS_Edge`（0-based `localIndex`）執行等半徑圓角（`FILLET`）、等距倒角與雙距離非對稱倒角（`CHAMFER`）。
2. 實作 `makeThickSolid.ts`：封裝 `BRepOffsetAPI_MakeThickSolid_1` 與 `TopTools_ListOfShape_1`，支援選取一個或多個開口表面（`openingFaces: TopoSubShapeRef[]`）與指定壁厚（向內負值或向外正值）執行薄殼掏空（`THICK_SOLID`）。
3. 實作 3D 修飾特徵屬性面板（`Fillet3DPropertyManager.tsx`、`Chamfer3DPropertyManager.tsx`、`ShellPropertyManager.tsx`）：即時同步視埠中 `selectedSubShapes` 的邊線/表面清單、支援移除單一參照、算式輸入與即時黃色半透明預覽。
   > **注意（檔案命名隔離）**：`FilletPropertyPanel.tsx` 已用於 2D 草圖圓角/倒角，3D 實體圓角與倒角面板必須命名為 `Fillet3DPropertyManager.tsx` 與 `Chamfer3DPropertyManager.tsx`，嚴禁覆寫 2D 草圖面板！

---

## 2. 嚴格檔案邊界 (Strict File Boundaries)

### 允許新增或修改的檔案 (`[NEW]` / `[EDIT]`)
- `[NEW] FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts`
- `[NEW] FreeWebCad/src/workers/cad/operations/makeThickSolid.ts`
- `[EDIT] FreeWebCad/src/types/occ.ts`
- `[EDIT] FreeWebCad/src/workers/cad/DAGEngine.ts`
- `[EDIT] FreeWebCad/src/workers/cad/cad.worker.ts`
- `[NEW] FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx`
- `[NEW] FreeWebCad/src/ui/LeftPanel/Chamfer3DPropertyManager.tsx`
- `[NEW] FreeWebCad/src/ui/LeftPanel/ShellPropertyManager.tsx`
- `[EDIT] FreeWebCad/src/ui/LeftPanel/PropertyManager.tsx`
- `[EDIT] FreeWebCad/src/ui/CommandManager/CommandManager.tsx`
- `[EDIT] FreeWebCad/src/viewport/CADViewport.tsx`
- `[NEW] FreeWebCad/src/workers/__tests__/makeFilletChamferShell.occt.test.ts`

### 唯讀參考索引 (Read-Only Reference Index)
- `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
- `docs/ARCHITECTURE_MAPPING.md`（第 1.1 節、第 2.3 節、第 3.3 節、第 4.5 節、第 4.7 節）
- `FreeWebCad/src/workers/cad/operations/tesselate.ts`（`buildSubShapeIndex`、`getSubShape` 0-based 子圖元查找）
- **精準點讀 C++ 原始碼（限制最多 3 個檔案，僅在需要核對演算法時開啟）**：
  1. `FreeCAD-main/src/Mod/PartDesign/App/FeatureFillet.cpp`
  2. `FreeCAD-main/src/Mod/PartDesign/App/FeatureChamfer.cpp`
  3. `FreeCAD-main/src/Mod/Part/App/TopoShape.cpp`（L3251-L3273：`makeThickSolid`）

---

## 3. 核心技術規格 (Core Technical Specifications)

1. **子圖元查找與已驗證 OCCT WASM 圓角/倒角簽章 (`makeFilletChamfer.ts`)**：
   - 使用 `tesselate.ts` 導出的 `buildSubShapeIndex(oc, baseShape, scope)` 與 `getSubShape(indexMap, 'EDGE', ref.localIndex)` 取得目標邊線，並以 `oc.TopoDS.Edge_1(edgeShape)` 轉型為 `TopoDS_Edge`（或若未來含 `persistentFingerprint`，優先透過 `TNPEngine` 解析最新 `localIndex`）。
   - **3D 圓角 (`FILLET`) — 已實測驗證之 WASM 簽章（注意建構子無 `_1` 後綴，`Build()` 無參數）**：
     ```ts
     const mkFillet = scope.track(
       new oc.BRepFilletAPI_MakeFillet(baseShape, oc.ChFi3d_FilletShape.ChFi3d_Rational)
     );
     for (const edge of targetEdges) {
       mkFillet.Add_2(radius, edge);
     }
     mkFillet.Build();
     if (!mkFillet.IsDone()) {
       throw new Error('Fillet operation failed: radius may exceed adjacent face limits.');
     }
     return mkFillet.Shape();
     ```
   - **3D 倒角 (`CHAMFER`) — 已實測驗證之 WASM 簽章（注意建構子無 `_1` 後綴，`Build()` 無參數）**：
     ```ts
     const mkChamfer = scope.track(new oc.BRepFilletAPI_MakeChamfer(baseShape));
     for (const edge of targetEdges) {
       if (distance2 !== undefined && distance2 > 0 && Math.abs(distance2 - distance) > 1e-6 && refFace) {
         mkChamfer.Add_3(distance, distance2, edge, refFace);
       } else {
         mkChamfer.Add_2(distance, edge);
       }
     }
     mkChamfer.Build();
     if (!mkChamfer.IsDone()) {
       throw new Error('Chamfer operation failed: distance may exceed edge neighborhood.');
     }
     return mkChamfer.Shape();
     ```
2. **薄殼掏空 (`THICK_SOLID`) — 已實測驗證之 WASM 簽章 (`makeThickSolid.ts`)**：
   - 透過 `buildSubShapeIndex(oc, baseShape, scope)` 與 `getSubShape(indexMap, 'FACE', ref.localIndex)` 取得欲移除之開口表面，並以 `oc.TopoDS.Face_1(faceShape)` 轉型為 `TopoDS_Face`。
   - 建立 `const closingFaces = scope.track(new oc.TopTools_ListOfShape_1());`，逐一呼叫 `closingFaces.Append_1(face)`。
   - **注意：本專案 WASM build 中 `MakeThickSolidByJoin` 共接受 9 個參數（無第 10 個 `Message_ProgressRange_1` 參數）**：
     ```ts
     const mkShell = scope.track(new oc.BRepOffsetAPI_MakeThickSolid_1());
     // 預設向內掏空傳入 -Math.abs(thickness)；若設定向外增厚則傳入 +Math.abs(thickness)
     mkShell.MakeThickSolidByJoin(
       baseShape,
       closingFaces,
       -Math.abs(thickness),
       1e-3,
       oc.BRepOffset_Mode.BRepOffset_Skin,
       false,
       false,
       oc.GeomAbs_JoinType.GeomAbs_Arc,
       false
     );
     if (!mkShell.IsDone()) {
       throw new Error('ThickSolid (Shell) operation failed.');
     }
     return mkShell.Shape();
     ```
3. **拓撲溢位與無效半徑/壁厚異常攔截**：
   - 當用戶輸入過大的圓角半徑、倒角距離或薄殼厚度導致 `IsDone() === false` 或 C++ 拋出例外時，Worker 必須安全捕獲錯誤、由 `finally { scope.dispose(); }` 釋放全部暫存 C++ 實例，並回傳可讀的結構化錯誤訊息供 UI `StatusBar` / `PropertyManager` 顯示紅字提示，嚴禁導致 Worker 崩潰或基體消失。

---

## 4. 驗收標準與測試案例 (Acceptance Criteria & Test Cases)

1. **立方體邊線圓角與倒角驗證（`makeFilletChamferShell.occt.test.ts`）**：
   - 在 $20 \times 20 \times 10\text{ mm}$ 立方體上選取 1 條頂部邊線執行 $R = 2\text{ mm}$ `Fillet`，驗證 `IsDone() === true`、表面數由 6 增加為 7，且體積精確減少 $(4 - \pi) \times 20 \approx 17.168\text{ mm}^3$。
   - 在同尺寸立方體上選取 1 條邊線執行 $d = 1.5\text{ mm}$ 等距 `Chamfer`，驗證表面數由 6 增加為 7，且體積精確減少 $\frac{1}{2} \times 1.5^2 \times 20 = 22.5\text{ mm}^3$。
2. **薄殼掏空（Shell）驗證**：
   - 在 $20 \times 20 \times 10\text{ mm}$ 實心方塊（原體積 $4000\text{ mm}^3$）上選取頂面（1 個開口面）執行壁厚 $t = 1\text{ mm}$ 向內薄殼掏空，驗證內部挖空區域為 $18 \times 18 \times 9 = 2916\text{ mm}^3$，剩餘薄殼實體體積精確等於 $4000 - 2916 = 1084\text{ mm}^3$。
3. **過大半徑防崩潰與記憶體零洩漏驗證**：
   - 故意在 $10\text{ mm}$ 高的方塊邊線上輸入 $R = 25\text{ mm}$ 圓角，驗證系統優雅攔截失敗並完整回收 `OCCTScope` 暫存實例，不影響後續正常建模。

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
- [ ] 確認 `TopTools_ListOfShape_1`、`BRepFilletAPI_MakeFillet`、`BRepFilletAPI_MakeChamfer`、`BRepOffsetAPI_MakeThickSolid_1` 100% 納入 `OCCTScope` 釋放。
