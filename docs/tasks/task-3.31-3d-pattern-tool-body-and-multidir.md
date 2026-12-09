# Task 3.31：3D 特徵工具體分離 (`featureToolRegistry`) 與陣列/鏡射全面升級

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.30 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.31：3D 特徵工具體分離 (`featureToolRegistry`) 與陣列/鏡射全面升級（解決 P0-03/U-3D-03, P0-04, P1-04, P1-14, N-12）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：DAG 引擎單一特徵工具體與累積本體分離架構、`BRep_Builder` 獨立多本體 (`mergeSolids`)、3D 陣列方向 2 / 跳過實例 / 自訂邊線軸向選取與相依圖譜同步。
   - **零 C++ 盲搜**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**；OCCT API 簽章以 `docs/ARCHITECTURE_MAPPING.md` 第 4 節為準。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope RAII 記憶體零洩漏規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/features.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`
   - `FreeWebCad/src/workers/cad/ShapeRegistry.ts`
   - `FreeWebCad/src/workers/cad/operations/makeTransform.ts`
   - `FreeWebCad/src/workers/cad/operations/makeRevol.ts`
   - `FreeWebCad/src/workers/cad/operations/booleanOps.ts`
   - `FreeWebCad/src/workers/cad/cad.worker.ts`
   - `FreeWebCad/src/ui/LeftPanel/Pattern3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx`
   - `FreeWebCad/src/viewport/CADViewport.tsx`

---

#### 【核心問題與技術目標】

1. **【P0-03 (U-3D-03) 實作 `featureToolRegistry` 分離「累積結果體 (`resultShape`)」與「特徵工具體 (`toolShape` + `FUSE/CUT`)」】**：
   - **現狀根因**：
     - `DAGEngine.shapeRegistry` 僅儲存每個特徵布林完成後的累積整個本體；`Pattern3DPropertyManager.tsx:287, 300, 314` 將 `sourceFeatureIds` 寫死為 `[]`；`makeTransform.ts` 一律執行 `BRepAlgoAPI_Fuse_3`。
     - 若針對除料孔（`POCKET` / `GROOVE`）執行陣列，系統會將「整塊含孔的本體」複製平移後聯集，反而把原孔洞填平！
   - **修補方案**：
     - 在 `DAGEngine.ts` 建立專屬 `featureToolRegistry = new Map<string, { op: 'FUSE' | 'CUT'; shape: TopoDS_Shape }>()`（新增工具方法安全覆寫與清除，所有被替換或淘汰的 C++ `TopoDS_Shape` 必須呼叫 `.delete()` 釋放，嚴禁直接丟棄引用造成 WASM 洩漏！）。
     - 在 `PAD` / `REVOLVE` 重算時將未與主體布林前的 `prismShape` / `revolShape` 深層複製（或保留獨立句柄）存入 `featureToolRegistry` 標記 `op: 'FUSE'`；在 `POCKET` / `GROOVE` 重算時將切削柱體 `toolShape` 存入 `featureToolRegistry` 標記 `op: 'CUT'`。
     - 升級 `makeLinearPattern`、`makeCircularPattern`、`makeMirrored`（`makeTransform.ts`）與 `DAGEngine.ts`：
       - 當指定了非空 `sourceFeatureIds` 時，依序取得各來源特徵的 `{ op, shape: toolShape }`：
         - 計算所有陣列/鏡射實例之變換後工具體（排除本體 `k=0` 原始位置）；
         - 若 `op === 'FUSE'` 且 `mergeSolids !== false`，與 `currentSolidShape` 執行 `fuseShapes`；
         - 若 `op === 'CUT'`，將所有變換後切削工具體先合併或逐一對 `currentSolidShape` 執行 `cutShapes`（真正打出陣列孔洞而非填平！）。
       - 若 `sourceFeatureIds` 為空（預設「整個實體」模式），仍支援對當前主體 `currentSolidShape` 進行整體陣列/鏡射。
     - 在 `Pattern3DPropertyManager.tsx` 新增 **「要陣列/鏡射之特徵 (`sourceFeatureIds`)」選取清單 UI**（可勾選設計樹既有 3D 特徵，或切換「操作對象：特徵 (Features) vs 整個實體 (Bodies)」）。

2. **【P0-04 & N-12 線性/環狀陣列自訂 3D 邊線/草圖線/圓柱軸選取與 DAG 依賴圖譜連動】**：
   - **現狀根因**：
     - `Pattern3DPropertyManager.tsx` 僅有 X/Y/Z 固定軸按鈕，不支援點選視埠中的 3D 邊線、草圖直線或圓柱面中心軸；`DAGEngine.ts:1294-1301` 呼叫 `resolveRevolutionAxis` 時未傳入草圖平面、草圖圖元，也未處理 `LinearPatternFeature.directionRef`。
     - `DAGEngine.buildDependencyGraph` 未將陣列引用之 `sourceFeatureIds` 與自訂軸 `TopoSubShapeRef.sourceFeatureId` 納入依賴圖，導致來源特徵更新時陣列未連帶標記為 dirty（`N-12`）。
   - **修補方案**：
     - 在 `types/features.ts` 擴充：
       - `LinearPatternFeature` 新增 `directionRef?: string | TopoSubShapeRef`（自訂方向邊線/草圖線）、`direction2?: Vector3D`、`direction2Ref?: string | TopoSubShapeRef`、`count2?: number`、`spacing2?: number`、`isReversed2?: boolean`、`skippedInstances?: string[]`、`mergeSolids?: boolean`。
       - `CircularPatternFeature` 新增 `axisSubShapeRef?: TopoSubShapeRef`（支援直接點選 3D 直線邊或圓柱面 `CYLINDER` 萃取中心旋轉軸）、`mergeSolids?: boolean`。
       - `MirroredFeature` 與 `PadFeature`、`RevolveFeature` 新增 `mergeSolids?: boolean`（預設 `true`）。
     - 在 `DAGEngine.ts` 實作 `extractAxisFromSubShapeRef(oc, solid, subRef, scope)`：若為直線 `EDGE` 回傳兩端方向；若為 `CYLINDER` 圓柱面或 `CIRCLE` 邊（透過 `BRepAdaptor_Surface_2.Cylinder().Axis()` 或 `BRepAdaptor_Curve_2.Circle().Axis()`）精準萃取軸心原點與方向向量！
     - 在 `DAGEngine.buildDependencyGraph` 與 `computeFingerprint` 完整登錄 `sourceFeatureIds`、`directionRef`、`direction2Ref`、`axisSubShapeRef` 之上游特徵 ID 與最新指紋。

3. **【P1-04 合併結果 (`mergeSolids`) vs 獨立多本體 (`TopoDS_Compound`)】**：
   - 在 `DAGEngine.ts` 與 `makeTransform.ts` 支援 `mergeSolids === false` 模式：
     - 當 `mergeSolids === false` 時，不執行 `BRepAlgoAPI_Fuse_3`，改用 `oc.BRep_Builder_1` + `oc.TopoDS_Compound_1` 將所有產出的實例 `TopoDS_Solid` 組裝為獨立多實體複合體（`cad.worker.ts` 預覽管線同步對齊）。
   - 在 `PadPropertyManager.tsx`、`RevolvePropertyManager.tsx`、`Pattern3DPropertyManager.tsx` 新增「合併結果 (Merge Result)」核取方塊（預設勾選，取消勾選即產生獨立實體）。

4. **【P1-14 3D 線性陣列「方向 2 (2D 矩陣)」與「跳過實例 (Skip Instances)」】**：
   - 在 `makeLinearPattern`（`makeTransform.ts`）支援雙層迴圈 `(i in 0..count-1, j in 0..count2-1)`（跳過 `(0, 0)` 與位於 `skippedInstances` 集合中的 `"${i},${j}"` 索引鍵）。
   - 在 `Pattern3DPropertyManager.tsx` 補齊「方向 2 (Direction 2)」折疊設定區（含方向選擇、反向、間距、數量）及「跳過實例」索引輸入/列表控制。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── features.ts                                         # [EDIT] 擴充 Pattern/Mirror/Pad/Revolve 的 mergeSolids、directionRef、方向2與跳過實例欄位
├── workers/
│   ├── cad/
│   │   ├── DAGEngine.ts                                    # [EDIT] 實作 featureToolRegistry 生命週期管理、依賴圖與多本體/FUSE/CUT 陣列
│   │   ├── operations/makeTransform.ts                     # [EDIT] 支援工具體變換、方向 2 矩陣、跳過實例與獨立實體 Compound 輸出
│   │   └── cad.worker.ts                                   # [EDIT] generateFeaturePreview 對齊支援工具體陣列與方向 2/獨立實體預覽
│   └── __tests__/
│       └── patternToolBodyAndMultidir.occt.test.ts         # [NEW] 真實 OCCT WASM 測試：除料孔陣列(CUT)、方向2矩陣、跳過實例、獨立實體與記憶體零洩漏
├── ui/LeftPanel/
│   ├── Pattern3DPropertyManager.tsx                        # [EDIT] 特徵選取、自訂 3D 軸/邊線拾取、合併結果開關、方向 2 與跳過實例 UI
│   ├── PadPropertyManager.tsx                              # [EDIT] 新增「合併結果 (Merge Result)」開關
│   └── RevolvePropertyManager.tsx                          # [EDIT] 新增「合併結果 (Merge Result)」開關
└── viewport/
    └── CADViewport.tsx                                     # [EDIT] Pattern3DPropertyManager 開啟時允許點選 3D EDGE/CYLINDER 作為方向或軸線
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過。
- [ ] `npm run test:occt -- src/workers/__tests__/patternToolBodyAndMultidir.occt.test.ts src/workers/__tests__/makeTransformAndTNP.occt.test.ts` 真實 OCCT WASM 測試全數通過（含除料孔陣列體積正確減少、多本體不合併實例數檢驗、以及 `featureToolRegistry` 覆寫與 `disposeAll` 零洩漏量測）。
- [ ] `npm run build` 正式打包零錯誤。
```
