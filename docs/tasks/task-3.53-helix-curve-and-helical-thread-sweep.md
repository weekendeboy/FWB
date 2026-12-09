# Task 3.53：3D 螺旋曲線（Helix Curve）與真實實體螺紋掃掠（Helical Screw Thread Sweep）

<!-- 指定執行模型：Argon | 前置依賴任務：Task 3.44, Task 3.46, Task 3.52 | 程式碼根目錄：FreeWebCad/ -->

> **可以直接複製下方區塊作為獨立對話的 `/goal` 啟動提示詞：**

````markdown
/goal 執行 Task 3.53：3D 螺旋曲線（Helix Curve）與真實實體螺紋掃掠（Helical Screw Thread Sweep）

#### 【第一步：讀取邊界與點讀清單（嚴格遵守 GEMINI.md 鐵律一）】
1. **本任務性質**：補齊缺失的 3D 螺旋曲線幾何產生器（`HELIX`）並打通「螺旋線 ➔ 牙型截面掃掠（`SWEEP` with Auxiliary Spine）」的工業級實體螺紋製作管線，使 FreeWebCAD 除了 Task 3.45 的標準鑽孔＋虛擬螺紋參數外，能真正掃掠出**瓶蓋外凸牙、螺栓外螺紋切削、內螺紋牙槽與蝸桿等真實 3D 實體螺紋幾何**。
   - **零 C++ 讀取**：嚴格遵守 `GEMINI.md` 鐵律一，本任務所有 OCCT WASM 簽章（含解析柱面 2D 直線螺旋法、B-Spline 變螺距/錐度螺旋法與 `SetMode_5` 輔助脊線防扭轉螺紋掃掠）均已於真實 WASM 實測驗證通過，**嚴禁搜尋或開啟 `FreeCAD-main/` 或 `refs/` 目錄**。
2. **開工必讀前端檔案清單**：
   - `GEMINI.md`（五大鐵律與 OCCTScope 零洩漏管理）
   - `docs/freecad_vs_freewebcad_module_comparison_catalog.md`
   - `docs/ARCHITECTURE_MAPPING.md`
   - `FreeWebCad/src/types/features.ts`、`occ.ts`、`worker-rpc.ts`
   - `FreeWebCad/src/utils/holeStandards.ts`（共用 ISO 公制 M2～M24 螺距表）
   - `FreeWebCad/src/workers/cad/operations/makeSweep.ts` & `makeDatum.ts`
   - `FreeWebCad/src/workers/cad/DAGEngine.ts`、`dagFeatureExecutor.ts`、`dagFingerprint.ts`、`cad.worker.ts`
   - `FreeWebCad/src/viewport/scene/DatumGeometryRenderer.ts` & `viewport/hooks/useMeshSync.ts`
   - `FreeWebCad/src/ui/CommandManager/CommandManager.tsx` & `ui/LeftPanel/PropertyManager.tsx` & `FeatureManagerTree.tsx` & `SweepPropertyManager.tsx`

---

#### 【核心問題與技術目標】

1. **資料契約擴充（`FreeWebCad/src/types/features.ts`, `occ.ts`, `worker-rpc.ts`）**：
   - 於 `FeatureType` 新增 `'HELIX'`。
   - 更新 `isSolidFeature(feat)`（排除 `'HELIX'`），並新增型別守衛 `isReferenceCurveFeature(feat)` 判定輔助 3D 曲線特徵，確保 `HELIX` **不會覆寫或污染當前實體的 `body.tipFeatureId`**，而是作為獨立 3D 參考曲線實體存放於 `ShapeRegistry` 並輸出 `bodyKind: 'CURVE'` 供視埠渲染與 `SWEEP` 路徑引用。
   - 定義 `HelixCurveFeature`：
     ```ts
     export type HelixDefinitionMode =
       | 'PITCH_AND_REVOLUTIONS'
       | 'HEIGHT_AND_REVOLUTIONS'
       | 'HEIGHT_AND_PITCH';
     export type HelixHandedness = 'RIGHT_HAND' | 'LEFT_HAND';

     export interface VariablePitchRegion {
       revolution: number; // 累計圈數 (由 0 起算遞增)
       pitch: number; // 該區段螺距 (mm)
       radius: number; // 該區段半徑 (mm)
     }

     export interface HelixCurveFeature extends BaseFeatureNode {
       type: 'HELIX';
       definitionMode: HelixDefinitionMode;
       basePlaneOrFaceRef: string | TopoSubShapeRef; // 起點所屬基準面 / 實體平坦面 / 圓柱端面
       axisRef?: string | TopoSubShapeRef; // 選填旋轉中心軸 (DatumLine ID / 圓柱面 / 邊線)
       centerOffset?: { u: number; v: number }; // 於基準面內偏離原點之圓心座標 (mm)
       radius: number; // 起始半徑 R (mm，可從圓形邊/面自動推導)
       pitch: number; // 螺距 P (mm/轉)
       height: number; // 總高度 H (mm)
       revolutions: number; // 圈數 N (支援小數，如 3.5 圈)
       startAngleDeg: number; // 起始角 (deg，預設 0°)
       handedness: HelixHandedness; // 'RIGHT_HAND' (右旋) | 'LEFT_HAND' (左旋)
       taperAngleDeg?: number; // 錐度角 (deg，預設 0°，錐形管螺紋用)
       taperOutward?: boolean; // true 向外擴張，false 向內收斂
       isVariablePitch?: boolean; // 啟用變螺距/變徑表格
       variablePitchRegions?: VariablePitchRegion[];
       isReversed?: boolean; // 反轉螺旋軸延伸方向 (-Normal)
     }
     ```
   - 擴充 `SweepOrientationMode` 與 `SweepFeature`：
     - `SweepOrientationMode` 新增 `'AUXILIARY_SPINE'`（螺旋螺紋防扭轉專用的中心軸輔助脊線模式！）。
     - `SweepFeature` 新增 `pathHelixId?: string;` 與 `auxiliarySpineFeatureId?: string;`。
   - 於 `worker-rpc.ts` 之 `TransferableMeshPayload` 新增 `bodyKind?: 'SOLID' | 'SURFACE' | 'CURVE'`（預設 `'SOLID'`）。
   - 於 `occ.ts` 補齊以下**已於真實 WASM 實測通過**之 API 簽章：
     - `gp_Ax3_4(p: gp_Pnt, n: gp_Dir)`、`gp_Pnt2d_3(x: number, y: number)`、`gp_Dir2d_4(vx: number, vy: number)`
     - `Geom_CylindricalSurface_1(A3: gp_Ax3, Radius: number)`、`Geom_ConicalSurface_1(A3: gp_Ax3, Ang: number, Radius: number)`
     - `Geom2d_Line_3(P: gp_Pnt2d, V: gp_Dir2d)`
     - `Handle_Geom2d_Curve_2(c: unknown)`、`Handle_Geom_Surface_2(s: unknown)`
     - `BRepBuilderAPI_MakeEdge_31(L2d: Handle_Geom2d_Curve, S: Handle_Geom_Surface, p1: number, p2: number)`
     - `BRepLib.BuildCurve3d(E: TopoDS_Edge, Tolerance: number, Continuity: unknown, MaxDegree: number, MaxSegment: number): boolean`
     - `TColgp_Array1OfPnt_2(Lower: number, Upper: number)` + `SetValue(idx: number, pnt: gp_Pnt)`
     - `GeomAPI_PointsToBSpline_2(Points: TColgp_Array1OfPnt, DegMin: number, DegMax: number, Continuity: unknown, Tol3D: number)`
     - `BRepOffsetAPI_MakePipeShell.SetMode_5(SpineSupport: TopoDS_Shape, CurvilinearEquivalence: boolean, KeepContact: unknown): void`
     - `oc.BRepFill_TypeOfContact.BRepFill_NoContact`

2. **OCCT WASM 3D 螺旋曲線運算引擎（`FreeWebCad/src/workers/cad/operations/makeHelix.ts` [NEW]）**：
   - 依據 `definitionMode` 與輸入參數完成幾何聯動推導（確保 `height === pitch * revolutions` 一致並檢查正值合理性）。
   - 解析 `basePlaneOrFaceRef` + `axisRef` + `centerOffset` 決定局部右手螺旋座標系原點 $O$、軸向方向 $\vec{Z}_{ax}$（受 `isReversed` 控制）、起始徑向軸 $\vec{X}_{ax}$（依 `startAngleDeg` 旋轉）與 $\vec{Y}_{ax}$。
   - **雙路徑穩定生成演算法**：
     - **路徑 A（等螺距圓柱螺旋解析曲線 — 優先採用）**：當 `!isVariablePitch` 且 `!taperAngleDeg`（標準等徑等距螺旋）時，透過 `gp_Ax3_4(O, Z_ax)` 建構 `Geom_CylindricalSurface_1(ax3, radius)`，於柱面 $(u, v)$ 參數域建構斜直線 `Geom2d_Line_3(gp_Pnt2d_3(startRad, 0), gp_Dir2d_4(handSign * 2 * Math.PI, pitch))`，計算總參數長度 `segLen = Math.hypot(2 * Math.PI, pitch) * revolutions`，以 `BRepBuilderAPI_MakeEdge_31` 生成曲面上邊線，**務必呼叫 `oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 0)` 生成 3D 曲線表達**（已在 WASM 實測通過），再封裝為單一連續 `TopoDS_Wire`。
     - **路徑 B（錐度螺旋／變螺距／多段連續 B-Spline 螺旋法）**：依據圈數與每圈高密度取樣（至少 `Math.max(36, Math.ceil(revolutions * 48))` 點），精確計算錐角張縮或分段斜率插值點填入 `TColgp_Array1OfPnt_2`，呼叫實測通過之 `GeomAPI_PointsToBSpline_2(pts, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, 1e-3)` + `BRepBuilderAPI_MakeEdge_24` ➔ `BRepBuilderAPI_MakeWire_2`。
   - **輔助軸脊線生成（`buildHelixAxisWire`）**：依據同一原點與總高（含上下延伸 0.1 mm 安全餘裕）建構直線 `TopoDS_Wire` 供 `makeSweep` 進行螺紋防扭轉掃掠。
   - **視埠離散折線採樣**：從生成之 `TopoDS_Wire` 取樣至少 `revolutions * 64` 個 3D 點座標回傳主執行緒，供視埠與預覽高亮渲染。
   - 全程使用 `OCCTScope` 管理所有暫存幾何物件，確保記憶體零洩漏。

3. **螺旋螺紋掃掠防扭轉強化（`FreeWebCad/src/workers/cad/operations/makeSweep.ts`）**：
   - 路徑解析 `buildPathSpineWire` 擴充：支援讀取 `sweep.pathHelixId` 對應之 `ShapeRegistry` 螺旋 `TopoDS_Wire`，並自動定位至螺旋起點。
   - **防扭轉輔助脊線模式（`AUXILIARY_SPINE`）**：當 `orientationMode === 'AUXILIARY_SPINE'`（或路徑為 `HELIX` 時預設採用），呼叫 `buildHelixAxisWire` 建構螺旋中心軸線框並呼叫實測通過之：
     ```ts
     mkPS.SetMode_5(auxAxisWire, true, oc.BRepFill_TypeOfContact.BRepFill_NoContact);
     ```
     徹底消除 Frenet 標架繞螺旋線翻轉造成的截面扭曲與布林切削崩潰！
   - **牙型過寬自交預檢**：對照路徑 `HelixCurveFeature.pitch` 與截面草圖沿螺旋軸方向的跨距，若單圈牙型高度 $\ge$ `pitch - 1e-3`（相鄰圈必然撞穿導致 OCCT 自交破面），立即拋出可讀中文錯誤（提示「牙型寬度超出螺距將產生自交」）。
   - 支援 `SUBTRACT`（切出真實內／外螺紋槽）與 `ADD`（於瓶蓋內外壁／軸身熔接實體凸牙與蝸桿齒）；並對收尾結果維持 `cutShapes` / `fuseShapes` 與 `unifySameDomain` 相容。

4. **DAG、視埠 3D 螺旋曲線渲染與 UI 全棧整合**：
   - **`DAGEngine.ts` & `dagFeatureExecutor.ts` & `dagFingerprint.ts` & `cad.worker.ts`**：支援 `HELIX` 增量重算、`CURVE` 網格封裝輸出、即時預覽（虛線預覽曲線 + 軸線指示）與跨特徵依賴指紋（當圓柱外徑或平面位置改變、或 `HelixCurveFeature` 參數改變時，下游 `SWEEP` 螺紋自動重算）。
   - **`DatumGeometryRenderer.ts` & `useMeshSync.ts`**：渲染 `bodyKind === 'CURVE'` 的青綠色工程螺旋線（`Line2` / `LineSegments`）、起點小箭頭方向提示與點選高亮（支援在視埠直接點選螺旋線進入 `SweepPropertyManager`）。
   - **`CommandManager.tsx` & `PropertyManager.tsx` & `FeatureManagerTree.tsx`**：在頂部參考幾何群組新增 **「螺旋曲線 (Helix)」** 按鈕；特徵樹顯示專屬螺旋圖示與隱藏/抑制/雙擊重編輯操作。
   - **新建 `FreeWebCad/src/ui/LeftPanel/HelixPropertyManager.tsx`**：
     - 3 種定義方式切換（螺距與圈數 / 高度與圈數 / 高度與螺距，動態計算鎖定第 3 欄）。
     - 起點平面的選擇（支援基準面、圓柱端面圓心自動帶出半徑）、反轉方向、右旋 (`RH`)／左旋 (`LH`)、起始角 (`deg`)、錐度角 (`deg`) 及「ISO 公制螺距快捷參考」（引用 `holeStandards.ts` 一鍵代入 `M4×0.7`、`M6×1.0`、`M8×1.25`、`M10×1.5`、`M12×1.75` 等標準參數）。
     - 切換「變螺距 (Variable Pitch)」表格編輯器；全數欄位支援 `parseMathExpression` 與全域設計變數，具備綠勾 ✓／紅叉 ✗。
   - **升級 `FreeWebCad/src/ui/LeftPanel/SweepPropertyManager.tsx`**：
     - 掃掠路徑選擇來源新增「3D 螺旋曲線 (`HELIX`)」選單與視埠點擊綁定。
     - 選中螺旋線作為路徑時，方向導引（Orientation Mode）下拉選單自動切換預設為 **「螺旋軸防扭轉 (Auxiliary Spine)」**，確保開箱即得正確朝向圓心的實體螺紋牙型。

5. **真實 OCCT WASM 整合與零洩漏測試（`FreeWebCad/src/workers/__tests__/helixAndThreadSweep.occt.test.ts` [NEW]）**：
   - **驗證 1（解析圓柱螺旋線與錐度/變螺距螺旋線）**：驗證 `R=10, pitch=4, turns=2` 螺旋線總弧長嚴格等於 $2 \cdot \sqrt{(2\pi \cdot 10)^2 + 4^2} \pm 0.05\text{ mm}$；驗證右旋與左旋 Z/方向符號正確；驗證 `taperAngle = 5°` 錐度螺旋與變螺距 `B-Spline` 螺旋合法。
   - **驗證 2（`SUBTRACT` M12 外螺紋真實切削）**：於 $R=6\text{ mm}$ 圓柱建立螺旋路徑並以三角形 $60^\circ$ 牙型草圖執行 `SWEEP (SUBTRACT, AUXILIARY_SPINE)`，驗證產出單一合法實體（`BRepCheck_Analyzer.IsValid_1 === true`）、體積精確扣減對應螺旋溝槽體積、STEP 匯出與重讀誤差 `<= 0.1 mm`。
   - **驗證 3（`ADD` 瓶蓋凸出螺旋牙與蝸桿）**：於圓筒外/內壁掃掠梯形／圓弧牙型並與圓筒 `ADD` 熔接，驗證單體水密並檢查牙型過寬自交時主動拋出明確錯誤訊息。
   - **驗證 4（`OCCTScope` 100 次迴圈零洩漏壓測）**：連續執行 100 次螺旋生成與螺紋掃掠運算，確認 WASM 線性記憶體無持續爬升洩漏。

---

#### 【已實測驗證之 OCCT WASM API 簽章（嚴格遵守）】

```ts
// 1. 解析等螺距圓柱螺旋 (Cylindrical UV Line -> 3D Edge)
const ax3 = scope.track(new oc.gp_Ax3_4(originPnt, axisDir));
const cyl = scope.track(new oc.Geom_CylindricalSurface_1(ax3, radius));
const hSurf = scope.track(new oc.Handle_Geom_Surface_2(cyl));
const p2d = scope.track(new oc.gp_Pnt2d_3(startRad, 0));
const d2d = scope.track(new oc.gp_Dir2d_4(handSign * 2 * Math.PI, pitch));
const line2d = scope.track(new oc.Geom2d_Line_3(p2d, d2d));
const hLine2d = scope.track(new oc.Handle_Geom2d_Curve_2(line2d));
const segLen = Math.hypot(2 * Math.PI, pitch) * revolutions;
const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_31(hLine2d, hSurf, 0, segLen));
const edge = scope.track(mkEdge.Edge());
oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 0);

// 2. 錐度 / 變螺距螺旋 (高密度 B-Spline 插值)
const bsp = scope.track(
  new oc.GeomAPI_PointsToBSpline_2(ptsArray, 3, 8, oc.GeomAbs_Shape.GeomAbs_C2, 1e-3)
);

// 3. 螺旋中心軸輔助脊線掃掠 (防止螺紋牙型繞曲線翻轉自交)
const pipe = scope.track(new oc.BRepOffsetAPI_MakePipeShell(helixWire));
pipe.SetMode_5(auxAxisWire, true, oc.BRepFill_TypeOfContact.BRepFill_NoContact);
pipe.Add_1(profileWire, false, false);
pipe.Build();
pipe.MakeSolid();
```

---

#### 【嚴格實作檔案邊界】

```text
FreeWebCad/src/
├── types/
│   ├── features.ts                                         # [EDIT] 新增 HelixCurveFeature、pathHelixId 與 AUXILIARY_SPINE
│   ├── occ.ts                                              # [EDIT] 補齊螺旋與 SetMode_5 所需之 OCCT WASM 強型別簽章
│   └── worker-rpc.ts                                       # [EDIT] TransferableMeshPayload 擴充 bodyKind?: 'SOLID'|'SURFACE'|'CURVE'
├── workers/
│   ├── cad/
│   │   ├── operations/
│   │   │   ├── makeHelix.ts                                # [NEW] 解析柱面螺旋 + B-Spline 錐度/變螺距螺旋 + 輔助軸脊線引擎
│   │   │   └── makeSweep.ts                                # [EDIT] 支援 pathHelixId、SetMode_5 防扭轉模式與牙型自交保護
│   │   ├── DAGEngine.ts                                    # [EDIT] 參考曲線與實體分離輸出、不覆蓋 tipFeatureId
│   │   ├── dagFeatureExecutor.ts                           # [EDIT] 調度 HELIX 與傳遞螺旋參數至 SWEEP
│   │   ├── dagFingerprint.ts                               # [EDIT] HELIX 與螺旋 SWEEP 指紋計算
│   │   └── cad.worker.ts                                   # [EDIT] 支援 HELIX 即時預覽
│   └── __tests__/
│       └── helixAndThreadSweep.occt.test.ts                # [NEW] 螺旋線精準度、外/內螺紋掃掠切槽/凸牙與零洩漏壓測
├── viewport/
│   ├── scene/DatumGeometryRenderer.ts                      # [EDIT] 渲染 3D 青綠螺旋曲線 (CURVE) 與起點切向指示
│   └── hooks/useMeshSync.ts                                # [EDIT] 同步 CURVE payload 至視埠並區分 Solid 群組
└── ui/
    ├── CommandManager/CommandManager.tsx                   # [EDIT] 新增「螺旋曲線 (Helix)」Ribbon 按鈕
    └── LeftPanel/
        ├── PropertyManager.tsx                             # [EDIT] 路由 HELIX
        ├── FeatureManagerTree.tsx                          # [EDIT] 支援 HELIX 節點顯示、顯隱與雙擊再編輯
        ├── HelixPropertyManager.tsx                        # [NEW] 螺旋定義模式、正反旋、錐度、變螺距與 ISO 螺距快捷面板
        └── SweepPropertyManager.tsx                        # [EDIT] 支援挑選 HELIX 路徑與自動預設 AUXILIARY_SPINE 模式
```

---

#### 【強制自我檢查閘門 (Self-Check Gate)】
- [ ] `tsc --noEmit` 零型別錯誤（Strict 模式，嚴禁 `any`）。
- [ ] `vitest run --pool=forks --no-file-parallelism` 全部單元測試通過。
- [ ] `vitest run --config vitest.occt.config.ts --pool=forks --no-file-parallelism src/workers/__tests__/helixAndThreadSweep.occt.test.ts` 全數通過（含 100 次迴圈零洩漏驗證）。
- [ ] `vite build` 正式打包零錯誤。
- [ ] 主執行緒嚴禁直接匯入 `opencascade.js`；所有 OCCT 螺旋與掃掠中間物件 100% 納入 `OCCTScope` 釋放。
````
