# Task 3.52：變化半徑圓角（Variable Radius Fillet）全棧實作

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.50 (Gate 3.G), Task 3.51 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.52：變化半徑圓角（Variable Radius Fillet）全棧實作

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：升級既有 3D 實體圓角引擎與 UI，使 `FILLET` 除了既有的單一固定半徑（Constant Radius）模式外，正式支援**變化半徑圓角（Variable Radius Fillet）**——包含單條／多條邊線之起終點雙半徑線性／平滑過渡（例如 `R3 → R2`、`R3 → R1`），以及沿邊線參數 $u \in (0, 1)$ 插入多個中間控制點站位（如 `R3 → R1 → R2.5`）。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，本任務所有 OCCT WASM 簽章均已於實體模組探測驗證完畢，**嚴禁對 `FreeCAD-main/` 或 `refs/` 目錄執行任何搜尋或開啟任何 `.h`/`.cpp` 檔案**。
2. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律、OCCTScope RAII 零洩漏與自我檢查閘門）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/features.ts` & `FreeWebCad/src/types/occ.ts`
   - `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts`
   - `FreeWebCad/src/workers/cad/dagFeatureExecutor.ts` & `dagFingerprint.ts` & `cad.worker.ts`
   - `FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx`
   - `FreeWebCad/src/viewport/CADViewport.tsx` & `FreeWebCad/src/viewport/hooks/useMeshSync.ts`

---

#### 【核心問題與技術目標】

1. **資料契約與強型別擴充（`FreeWebCad/src/types/features.ts`, `FreeWebCad/src/types/occ.ts`）**：
   - 於 `features.ts` 新增變化半徑圓角型別契約（100% 向後相容既有 `radius` + `targetEdges`）：
     ```ts
     export type FilletMode = 'CONSTANT' | 'VARIABLE';
     export type FilletTransitionMode = 'LINEAR' | 'SMOOTH';

     export interface VariableFilletControlPoint {
       u: number; // 沿邊線正規化參數比例，嚴格範圍 (0, 1)
       radius: number; // 控制站點圓角半徑 (mm)
     }

     export interface VariableFilletEdgeSpec {
       edgeRef: TopoSubShapeRef;
       startRadius: number; // 起點 V1 半徑 (u = 0)
       endRadius: number; // 終點 V2 半徑 (u = 1)
       controlPoints?: VariableFilletControlPoint[]; // 依 u 由小到大排序之中間站點
       transitionMode?: FilletTransitionMode; // 預設 'SMOOTH'
     }
     ```
   - 擴充 `FilletFeature`：
     - 新增 `mode?: FilletMode;`（預設 `'CONSTANT'`）
     - 新增 `variableSpecs?: VariableFilletEdgeSpec[];`
     - 補齊契約欄位 `tangentPropagation?: boolean;`
   - 於 `occ.ts` 補齊以下**已實測於 `FreeWebCad/public/occ/` WASM 通過驗證之簽章**（嚴格禁止臆測其他多載後綴）：
     - `gp_Pnt2d_3(x: number, y: number)`（建構 `(u, radius)` 控制點）
     - `TColgp_Array1OfPnt2d_2(theLower: number, theUpper: number)` + `SetValue(theIndex: number, theValue: gp_Pnt2d)`
     - `BRepFilletAPI_MakeFillet` 方法擴充：
       - `Add_2(radius: number, edge: TopoDS_Edge): void`（既有的固定半徑）
       - `Add_3(r1: number, r2: number, edge: TopoDS_Edge): void`（起終點變化半徑，已在 WASM 實測 `Add_3(3.0, 1.0, e1)` ➔ `IsDone() === true`）
       - `Add_5(uAndRArray: TColgp_Array1OfPnt2d, edge: TopoDS_Edge): void`（多站點 `(u, r)` 變化半徑陣列，已在 WASM 實測 3 站點 `Add_5(arr, e1)` ➔ `IsDone() === true`）
       - `SetContinuity(internalContinuity: unknown, angularTolerance: number): void`
       - `GetBounds(ic: number, e: TopoDS_Edge): unknown`

2. **OCCT WASM 變化半徑圓角引擎（`FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts`）**：
   - 當 `params.mode === 'VARIABLE'` 時（或 `variableSpecs?.length > 0`）：
     - 對每條 `spec` 之 `spec.edgeRef` 執行 `resolveSubShapeRef` 完成 TNP 拓撲重定位，取得最新 `TopoDS_Edge` 與更新後之 `repairedFeature.variableSpecs[i].edgeRef`。
     - **參數護欄檢核**：驗證 `startRadius > 0`、`endRadius > 0`、所有 `controlPoints[k]` 之 `0 < u < 1` 且 `radius > 0`；無效值或過大半徑必須立即拋出清楚中文錯誤，禁止未捕捉 C++ Abort。
     - **兩端點變化分支**（`!spec.controlPoints || spec.controlPoints.length === 0`）：
       呼叫實測通過之 `mkFillet.Add_3(spec.startRadius, spec.endRadius, edge)`；並根據 `spec.transitionMode` 在 `ChFi3d_FilletShape`（`ChFi3d_Rational` 平滑 vs `ChFi3d_QuasiAngular` / `ChFi3d_Polynomial` 線性過渡）或 `SetContinuity` 設定適當連續度。
     - **多站點控制點分支**（`spec.controlPoints.length > 0`）：
       組裝有序站點列表 `[{ u: 0, radius: spec.startRadius }, ...sortedControlPoints, { u: 1, radius: spec.endRadius }]`（對 `u` 差異 `< 1e-4` 進行去重），建立 `scope.track(new oc.TColgp_Array1OfPnt2d_2(1, pts.length))`，依序以 `scope.track(new oc.gp_Pnt2d_3(pt.u, pt.radius))` 填入 `SetValue(i + 1, pnt2d)`，呼叫實測通過之 `mkFillet.Add_5(arr, edge)`。
     - 保留並相容 `tangentPropagation`（固定半徑繼續沿切線邊擴展；變化半徑主邊採用 `variableSpecs`，若有切線連鎖邊則自動銜接鄰接端半徑或給出明確提示）。
     - 所有 `gp_Pnt2d_3`、`TColgp_Array1OfPnt2d_2`、`TopExp_Explorer`、`BRepFilletAPI_MakeFillet`、`BRepCheck_Analyzer` 實例 100% 納入 `OCCTScope` 自動釋放，並在 `Build()` 後以 `BRepCheck_Analyzer` 檢查實體合法性。

3. **DAG 調度、指紋雜湊與即時預覽（`dagFingerprint.ts`, `dagFeatureExecutor.ts`, `cad.worker.ts`）**：
   - `dagFingerprint.ts`：將 `FilletFeature.mode` 與 `variableSpecs`（含各站點 `u`、`radius`、`edgeRef.persistentId`、`transitionMode`）納入特徵指紋計算，確保修改任一站點半徑即精準觸發重算且命中快取規則正確。
   - `dagFeatureExecutor.ts`：傳遞 `mode`、`variableSpecs` 與 `tangentPropagation` 至 `makeFilletChamfer`，並完整寫回 TNP 修復後之 `variableSpecs` 至 `repairedFeature`。
   - `cad.worker.ts`：`generateFeaturePreview` 支援變化半徑圓角即時半透明預覽網格生成。

4. **3D 視埠站點控制標記渲染（`FreeWebCad/src/viewport/scene/VariableFilletOverlay.ts` [NEW], `CADViewport.tsx`）**：
   - 當開啟 `Fillet3DPropertyManager` 且切換至「變化半徑 (Variable)」模式時，於 3D 視埠選定邊線的 `V1 (u=0)`、`V2 (u=1)` 及所有中間控制點 `u ∈ (0, 1)` 位置繪製清晰的高對比控制球標與 `R` 半徑提示（依據選定邊線的離散折線弧長內插計算 3D 世界座標），點擊邊線上不同位置可快速新增控制站點或聚焦對應輸入欄位。

5. **SolidWorks 風格 UI 面板升級（`FreeWebCad/src/ui/LeftPanel/Fillet3DPropertyManager.tsx`）**：
   - 在現有面板頂部新增模式切換分段按鈕：**「固定半徑 (Constant)」** ⇄ **「變化半徑 (Variable)」**。
   - 選擇「變化半徑」時：
     - 保留原有 3D 邊線拾取清單（與視埠 `EDGE` 選取模式同步），點選邊線自動為該邊建立預設 `variableSpec`（預設 `startRadius = 3`, `endRadius = 2`）。
     - 為目前聚焦或展開的每條邊線渲染專屬變化半徑設定卡：
       - `起點半徑 R1 (V1)` 與 `終點半徑 R2 (V2)` 輸入框（完整接入 `parseMathExpression` 與全域設計變數）。
       - **「反轉起終點 (Swap V1/V2)」** 按鈕（方便邊線方向與預期相反時一鍵互換 `startRadius ↔ endRadius` 與反轉中間點 `u -> 1 - u`）。
       - **中間控制站點清單**：支援「新增控制點 (`+ 新增站點`)」、編輯 `u (0.01 ~ 0.99)` 比例與 `半徑 R (mm)`、以及刪除單一控制點。
       - 過渡曲線模式切換：**平滑過渡 (Smooth)** / **線性過渡 (Linear)**。
   - 支援在「特徵樹雙擊既有變化半徑圓角特徵」時完整原位回填 `mode` 與全部 `variableSpecs` 參數並進入編輯模式；所有變更觸發即時預覽網格並支援綠勾 ✓／紅叉 ✗（`ConfirmationCorner` 同步）。

6. **真實 OCCT WASM 整合與零洩漏測試（`FreeWebCad/src/workers/__tests__/variableFillet.occt.test.ts` [NEW]）**：
   - **驗證 1（單邊雙端漸變 `R3 → R2` 與 `R3 → R1`）**：對 $20\times 20\times 20$ 立方體頂緣施加 `R3 → R1` 變化圓角，驗證 `BRepCheck_Analyzer.IsValid_1` 為 `true`、單一閉合 Solid，且結果體積嚴格介於固定 `R3` 圓角體積與固定 `R1` 圓角體積之間；STEP 匯出並以 `STEPControl_Reader` 重讀幾何不失真。
   - **驗證 2（3 站點多控制點變化半徑 `Add_5`）**：沿單邊施加 `(u=0, R=3) → (u=0.5, R=1) → (u=1, R=2.5)`，驗證成型合法且兩端與中段半徑剖面呈現對應凹腰過渡。
   - **驗證 3（多邊線同步變化半徑與反轉方向）**：對 2 條鄰接邊同時設定變化半徑，確認無接縫錯誤。
   - **驗證 4（異常邊界與 `OCCTScope` 100 次迴圈零洩漏壓測）**：半徑過大或負半徑須拋出明確中文錯誤；連續執行 100 次變化圓角運算後確認 WASM Heap 無洩漏增長。

---

#### 【已實測驗證之 OCCT WASM API 簽章（嚴格遵守）】

```ts
// 1. 兩端點漸變半徑（u=0 -> r1, u=1 -> r2）
const mkFillet = scope.track(
  new oc.BRepFilletAPI_MakeFillet(baseShape, oc.ChFi3d_FilletShape.ChFi3d_Rational)
);
mkFillet.Add_3(startRadius, endRadius, edge);
mkFillet.Build();

// 2. 多站點 (u, r) 漸變半徑陣列（u 嚴格遞增且涵蓋 0.0 ~ 1.0）
const arr = scope.track(new oc.TColgp_Array1OfPnt2d_2(1, points.length));
for (let i = 0; i < points.length; i++) {
  const p2d = scope.track(new oc.gp_Pnt2d_3(points[i].u, points[i].radius));
  arr.SetValue(i + 1, p2d);
}
mkFillet.Add_5(arr, edge);
mkFillet.Build();
```

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 擴充 FilletMode, VariableFilletEdgeSpec, FilletFeature
│   └── occ.ts                                              # [EDIT] 補齊 Add_3 / Add_5 / TColgp_Array1OfPnt2d_2 / gp_Pnt2d_3 簽章
├── workers/
│   ├── cad/
│   │   ├── operations/makeFilletChamfer.ts                 # [EDIT] 實作變化半徑 Add_3 / Add_5 與 TNP 重定位同步
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 傳遞與修復 variableSpecs
│   │   ├── dagFingerprint.ts                               # [EDIT] 將 mode 與 variableSpecs 納入指紋
│   │   └── cad.worker.ts                                   # [EDIT] 支援變化半徑圓角即時預覽
│   └── __tests__/
│       └── variableFillet.occt.test.ts                     # [NEW] 真實 OCCT WASM 變化半徑圓角與零洩漏測試
├── viewport/
│   ├── scene/VariableFilletOverlay.ts                      # [NEW] 3D 邊線 V1 / V2 / 中間 u 站點球標與互動提示
│   └── CADViewport.tsx                                     # [EDIT] 掛載 VariableFilletOverlay 渲染與點擊控制站點連動
└── ui/
    └── LeftPanel/Fillet3DPropertyManager.tsx               # [EDIT] 新增固定/變化模式切換、V1/V2、中間站點管理與算式求值
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全部單元測試通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism src/workers/__tests__/variableFillet.occt.test.ts` 全數通過（含 100 次迴圈零洩漏驗證）。
- [ ] `vite build` 正式打包零錯誤。
- [ ] 所有新建 `gp_Pnt2d_3` / `TColgp_Array1OfPnt2d_2` / `BRepFilletAPI_MakeFillet` 100% 納入 `OCCTScope` 釋放，且 Three.js Overlay 資源具備 `dispose()` 清理路徑。
````
