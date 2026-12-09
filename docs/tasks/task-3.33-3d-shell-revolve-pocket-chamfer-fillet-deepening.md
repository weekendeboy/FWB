# Task 3.33：3D 實體建模深化（無開口封閉薄殼、曲線旋轉軸/跨軸檢查、動態貫穿與倒角圓角增強）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.32 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

```markdown
/goal 執行 Task 3.33：3D 實體建模深化（解決 P0-05, P0-09/N-05, N-04, P1-06, P1-09, P1-13, P2-10, P2-11, P3-04, P3-05）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：3D 薄殼 (`Shell`) 無開口中空掏空與多實體支援、旋轉 (`Revolve`/`Groove`) 曲線段跨軸與圓弧邊圓心軸解析、完全貫穿 (`Through All`) 動態包圍盒跨距、非對稱倒角參照面 UI 與圓角面邊界環/相切傳播。
   - **零 C++ 盲搜**：嚴格遵守 `GEMINI.md` 鐵律一，**嚴禁開啟或搜尋 `FreeCAD-main/` 或 `refs/` 目錄**；若需查核 OCCT API 簽章（如 `BRepOffsetAPI_MakeOffsetShape`、`Bnd_Box`、`BRepBndLib`），僅限查閱 `docs/ARCHITECTURE_MAPPING.md` 或針對 `FreeWebCad/src/types/occ.ts` 及單一指定標頭檔點讀。
2. **開工必讀檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope RAII 規範）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/occ.ts`
   - `FreeWebCad/src/types/features.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`
   - `FreeWebCad/src/workers/cad/operations/makeThickSolid.ts`
   - `FreeWebCad/src/workers/cad/operations/makeRevol.ts`
   - `FreeWebCad/src/workers/cad/operations/makePrism.ts`
   - `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts`
   - `FreeWebCad/src/ui/LeftPanel/Chamfer3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/GroovePropertyManager.tsx`
   - `FreeWebCad/src/ui/LeftPanel/RevolvePropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **【P0-05 & P2-10 3D 薄殼 (`makeThickSolid.ts`) 支援無開口封閉掏空與多 Solid 複合體】**：
   - **現狀根因**：
     - `ShellPropertyManager.tsx:271` 明確提示「若不選則保留為封閉中空掏空」，但 `makeThickSolid.ts:85-95` 將空 `closingFaces` 送入 `MakeThickSolidByJoin` 導致失敗。
     - 當上游 `Pocket` 或 `Groove` 將實體完全切斷成含多個 Solid 的 `TopoDS_Compound` 時（`P2-10`），直接呼叫 `MakeThickSolidByJoin` 也會因頂層型別非單一 Solid 而失敗。
   - **修補方案**：
     - 針對無開口面（`openingFaces.length === 0`）：使用 `BRepOffsetAPI_MakeOffsetShape`（透過 `PerformByJoin` 向內偏移 `-Math.abs(thickness)` 生成內腔實體），再以 `BRepAlgoAPI_Cut_3(baseShape, innerSolid)` 挖除內腔形成真實封閉中空薄殼（若實測 OCCT WASM 版本支援其他穩定 API 需於 `.occt.test.ts` 實測驗證並全數納入 `OCCTScope`）。
     - 針對 `baseShape` 為含多個 `TopAbs_SOLID` 的 `TopoDS_Compound`（`P2-10`）：先透過 `TopExp_Explorer_2(..., TopAbs_SOLID)` 拆出各獨立 Solid，若 Solid 數 `> 1`，僅對包含目標開口面（或全體積足夠容納壁厚）的 Solid 分別套用薄殼運算，最後以 `BRep_Builder_1` 重組回 `TopoDS_Compound`。

2. **【P0-09 (N-05), N-04, P1-13, P3-05, P2-11 旋轉曲線跨軸檢查、圓弧邊軸線解析與預設軸對齊】**：
   - **修補方案**：
     - **曲線中段跨軸防呆 (`N-05`)**：升級 `makeRevol.ts` 的 `checkProfileCrossesAxis`，除了遍歷 `TopAbs_VERTEX`，再透過 `TopExp_Explorer_2` 遍歷所有 `TopAbs_EDGE`，取得 `BRepAdaptor_Curve_2` 在 `[FirstParameter, LastParameter]` 區間等距採樣（例如 24 個樣本點）計算有向距離，徹底攔截「端點在軸同側但弧肚穿過旋轉軸」或「整圓跨軸」的自相交輪廓。
     - **圓弧/圓邊軸線萃取 (`N-04`, `P2-11`)**：修改 `makeRevol.ts:112-133` 與 `DAGEngine.ts:103-145`（`extractEdgeAxisFromSolid`）：先檢查 `curve.GetType()`，若為 `GeomAbs_Circle` 圓或圓弧，透過 `curve.Circle().Axis()` 提取**圓心位置與圓面法向軸**作為旋轉軸（避免封閉圓端點弦長為 0 或方向錯誤）；非直線且非圓弧之曲線不應以首尾弦向量冒充軸線，應明確報錯要求選取直線或圓弧軸。
     - **首個旋轉特徵跨草圖參照 (`P1-13`)**：在 `DAGEngine.ts` 與 `makeRevol.ts` 當 `baseShape` 為空時，若 `axisRef` 引用其他草圖線段 ID（如 `"sketchId:lineId"`），允許從 `allFeatures` 查找該草圖平面與線段座標建構旋轉軸。
     - **預設軸一致化 (`P3-05`)**：檢查 `GroovePropertyManager.tsx:89` 與 `DAGEngine.ts:1129` 之 fallback，當草圖無建構線且未指定軸時，統一與 `Revolve` 一致使用草圖局部 `'v-axis'`（並在 UI 清楚區分「草圖 V 軸 / U 軸」與「世界 X/Y/Z 軸」）。

3. **【P1-09 伸長除料 (`Pocket`) `Through All` 動態包圍盒跨距計算】**：
   - **現狀根因**：`makePrism.ts:40, 81-83` 宣告了 `baseShapeForThroughAll` 參數卻未解構使用，硬編碼 `Math.max(Math.abs(depth), 1000)`，當零件尺寸超過 `1000 mm` 時無法貫穿。
   - **修補方案**：
     - 在 `makePrism.ts` 解構 `baseShapeForThroughAll`；當 `isThroughAll === true` 且 `baseShapeForThroughAll` 非空時，透過 `oc.Bnd_Box_1` 與 `oc.BRepBndLib.Add`（若 `occ.ts` 缺宣告則查核 `ARCHITECTURE_MAPPING.md` / 單一 `.hxx` 補齊並納入 `OCCTScope`）取得基底實體包圍盒對角線長度 `diagSpan`，設定 `effectiveDepth = Math.max(Math.abs(depth) || 0, diagSpan * 2 + 50)`，確保任意尺度模型都能徹底貫穿！

4. **【P1-06 & P3-04 非對稱倒角參照面選取 UI、3D 圓角整面邊界環與相切傳播】**：
   - 在 `Chamfer3DPropertyManager.tsx`：勾選「雙距離 (非對稱)」時，新增「參照面 (Reference Face)」選取欄（允許在視埠切換點選相鄰面填入 `refFaceSubShapeRef`）與「反轉方向 (對調 D1 / D2)」按鈕，並在 `DAGEngine.ts:1189` 與 `cad.worker.ts` 完整傳遞 `refFaceSubShapeRef` 至 `makeFilletChamfer`。
   - 在 `Fillet3DPropertyManager.tsx` 與 `makeFilletChamfer.ts`：新增「選取面邊界 (Face Edges)」按鈕與「相切傳播 (Tangent Propagation)」選項，當於圓角模式點選 `FACE` 或勾選相切傳播時，自動走訪該面所有邊界 `EDGE` 或在幾何上連續相切之鄰接邊（切線點積 `> 0.999`）批量加入 `targetEdges`。

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   └── occ.ts                                              # [EDIT] 如需 Bnd_Box / BRepBndLib / BRepOffsetAPI_MakeOffsetShape，依嚴格簽章補齊（零 any）
├── workers/
│   ├── cad/
│   │   ├── DAGEngine.ts                                    # [EDIT] 傳遞 chamfer.refFaceSubShapeRef、首特徵草圖軸解析、圓弧邊軸線萃取
│   │   ├── cad.worker.ts                                   # [EDIT] generateFeaturePreview 同步傳遞 refFaceSubShapeRef 與輔助查詢
│   │   └── operations/
│   │       ├── makeThickSolid.ts                           # [EDIT] 實作無開口封閉薄殼 (Offset + Cut) 與多 Solid Compound 拆解薄殼
│   │       ├── makeRevol.ts                                # [EDIT] 曲線段採樣跨軸檢查、圓弧圓心軸萃取與跨草圖線段軸解析
│   │       ├── makePrism.ts                                # [EDIT] 使用 baseShapeForThroughAll 動態計算完全貫穿跨距
│   │       └── makeFilletChamfer.ts                        # [EDIT] 支援面邊界環與相切連續邊線自動擴展傳播
│   └── __tests__/
│       └── shellRevolvePrismDeepening.occt.test.ts         # [NEW] 真實 OCCT WASM 測試：封閉中空薄殼、多 Solid 薄殼、弧線跨軸攔截、圓弧軸、>1500mm 貫穿、非對稱倒角參照面
└── ui/LeftPanel/
    ├── Chamfer3DPropertyManager.tsx                        # [EDIT] 雙距離模式增補參照面選取與 D1/D2 反轉按鈕
    ├── Fillet3DPropertyManager.tsx                         # [EDIT] 新增整面選邊與相切傳播選項
    └── GroovePropertyManager.tsx                           # [EDIT] 統一預設軸 fallback 語意為 v-axis
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `npx tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `npx vitest run` 全部單元測試通過。
- [ ] `npm run test:occt -- src/workers/__tests__/shellRevolvePrismDeepening.occt.test.ts src/workers/__tests__/makeFilletChamferShell.occt.test.ts src/workers/__tests__/makeRevol.occt.test.ts src/workers/__tests__/makePrism.occt.test.ts` 全數通過。
- [ ] `npm run build` 正式打包零錯誤。
```
