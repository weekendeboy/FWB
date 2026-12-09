# Task 3.70: OCCT WASM C++ RTTI 例外橋接、雙向自由曲面奇異點混合圓角重建 (`ChFi3d` 分治子殼層 + `ComputedSurface` + `G1` 馬鞍面融合)、`XSAlgo` 癒合與實曲差集修復

**狀態**：已完成
**依賴**：Task 3.68（硬體 GPU WebGL 與 TNP 曲線相容修復）、Task 3.69（`PAD`/`POCKET` 成形到一面與曲面平移處）
**執行模型建議**：`Argon`（涉及 Emscripten Itanium C++ ABI RTTI 執行期橋接、`ChFi3d_FilBuilder` 分治重建與滾球曲面縫合、`XSAlgo` STEP 退化極邊癒合、實曲偏移與差集後修復）

---

## 一、目標與數學／底層根因剖析

在多曲面匯流之工業級實體造型（典型如丙級立體製圖 `301-1` 水龍頭把手 Stage 2 `feat-fillet-r2-s2` 與 Stage 3 變化圓角／曲面偏移凹雕／旋轉除料）中，當連續 `G1` 固定半徑圓角迴圈同時跨越「解析面群（`Plane`、`Cylinder`、`Torus`）」與「雙向自由曲面圓角馬鞍面（`GeomAbs_BSplineSurface`）」，並在肩部收斂至兩片相切圓角面共界於第三支撐面的**零二面角奇異尖點（Vanishing-Angle Cusp）** 時，`opencascade.wasm` 面臨三大底層阻礙：

1. **WASM 缺少 Itanium C++ ABI RTTI 執行期符號 (`___cxa_can_catch` / `___cxa_is_pointer_type`)**：
   - `public/occ/opencascade.wasm` 雖以 `-fexceptions` 編譯且匯出 `Module.___getTypeName`、`_free`、`UTF8ToString` 與 `HEAPU32`，但預設膠水層未實作 `___cxa_can_catch` 與 `___cxa_is_pointer_type`。
   - 當 `ChFi3d_Builder` / `BRepAlgoAPI` / `ShapeFix` 內部 `try { ... } catch (const Standard_Failure&)` 試圖捕捉可恢復的 `Standard_ConstructionError` 時，WASM 執行期直接拋出未捕獲的 JS `ReferenceError`，導致無法記錄 `StripeStatus` 與已完成分段 `ComputedSurface` 便強制中止。
2. **`ChFi3d_FilBuilder::PerformTwoCorner` / `PerformMoreThreeCorner` 於奇異尖點與自由曲面修剪段發散，且馬鞍面易呈 G1 雙片分裂**：
   - 當單一 `G1` 連續圓角迴圈同時包含「規則解析邊」與「`BSpline` 自由曲面邊 + 零角尖點（Vanishing Cusp）」時，`ChFi3d_FilBuilder` 全局求交會在馬鞍面尖點處拋出 `Standard_ConstructionError`；即使捕捉例外，整包 `Build()` 仍回傳 `IsDone() === false`。
   - 原生前代 `R15` 馬鞍圓角在外凸交界亦可能呈相切連續雙片 `BSpline` 面（多 1 個內部接縫麵），導致直接貼片縫合後的面數從 `31` 面膨脹為 `32` 面；此外，在零二面角尖點以較寬縫合公差（如 `0.03 mm`）閉環時，尖端極短邊雖已空間收斂但可能未自動標記 `Degenerated` 旗標。
3. **跨執行階段曲面偏移、`CUT_WITH_SURFACE` 後實曲差集法向反転，以及開放草圖 DAG 快取失效**：
   - `makeSurface.ts` 舊有兩處 `BRepBuilderAPI_Sewing.Perform()` 未傳入 `Handle_Message_ProgressIndicator` 導致多面偏移縫合拋出 `BindingError`，且整殼 `PerformByJoin` 失敗後直接降級為整體 `Geom_OffsetSurface` 而丟失解析環面。
   - 含 `Torus + Geom_OffsetSurface` 工具體與自由曲面交集執行 `BRepAlgoAPI_Cut_3` + `SimplifyResult` / `UnifySameDomain` 後，偶發遺留反向微殼導致 `BRepCheck_Analyzer` 失敗與 `BRepGProp` 積分體積反向偏差。
   - `DAGEngine` 未為「無實體成面輸出之開放路徑草圖」（如掃出路徑 `sk-sweep-path`）紀錄快取集合，導致每次增量重算皆從第一支草圖重頭重算全樹。

---

## 二、三大通用突破方案與架構設計（嚴禁任何題目特例）

### 支柱 1：32-bit Itanium C++ ABI RTTI 執行期例外橋接 (`OCCTLoader.ts` + `loadRealOCCT.ts`)
- 新增並匯出 `installOCCTExceptionBridge(ocInstance)`，於 Worker 初始化（`initOCCT`）與測試輔助（`loadFreshOCCT`）掛載：
  - `___cxa_is_pointer_type` / `__cxa_is_pointer_type`：解析 `type_info` 的 `vtable - 4` RTTI 名稱判斷是否為 `pointer_type_info`。
  - `___cxa_can_catch` / `__cxa_can_catch`：遞迴遍歷 32 位元 Itanium ABI `__si_class_type_info`（偏移 `+8`）與 `__vmi_class_type_info`（偏移 `+12` baseCount、每項 8 bytes 含 `+16` base `type_info` 與 `+20` `offset_flags`，驗證 public base 旗標 `(flags & 2) !== 0` 並依 virtual base 調整 `adjustedPtr`）。
- 完全以嚴格 TypeScript 介面 `EmscriptenRttiModule` 實作（零 `any`），使 OCCT 內部所有 `Standard_Failure` 衍生例外皆可安全被 C++ `catch` 區塊接住並回報診斷資訊。

### 支柱 2：4 階段分治子殼層與 `ComputedSurface` 混合圓角重建 (`filletHybridRecovery.ts` + `makeFilletChamfer.ts`)
當固定半徑 `FILLET` 經原生 `ChFi3d_Rational`、`ChFi3d_Polynomial`、`ShapeFix_Shape_2` 預修復與 `SetParams` 容差微調及逐邊重試均無法一次完成全部邊線時，啟用通用 4 階段混合重建 (`tryHybridFilletRecovery`)：
1. **階段 A — 規則子殼層分離圓角 (`mkReg`)**：
   - 依鄰接面是否含自由曲面（`BSplineSurface` / `BezierSurface` / `OffsetSurface`）與消失角頂點，將目標邊分為 `singTargetEdges` 與 `regTargetEdges`；將剩餘面縫合為開放規則子殼層 `regShell` 執行原生 `BRepFilletAPI_MakeFillet`。
2. **階段 B — 橋接面橫向解耦切割與 `ComputedSurface` 滾球曲面擷取 (`mkSing`)**：
   - 建立橫切平面取得包含 `singTargetEdges` 的局部半實體 `singHalf`，連同 `singTargetEdges` 與截斷後的橋接延續邊一起執行 `BRepFilletAPI_MakeFillet`，抽取 `mkSing.ComputedSurface(ic, is)`（`Handle_Geom_Surface`）重建精確 UV 邊界 `TopoDS_Face`。
3. **階段 C — 逐支撐面連續導軌法向刀片修剪 (`GeomFill_BSplineCurves` + `BRepAlgoAPI_Splitter_1`)**：
   - 提取 `singFilletFaces` 與 `bridgeFilletFaces` 兩側等參切觸導軌與法向，端點串接並微延伸建立 `GeomFill_BSplineCurves` 帶狀切刀分割支撐面並去除圓角帶內廢料條。
   - **G1 雙片分裂自由曲面合併 (`consolidateSmoothSplitBSplineFaces`)**：當單片被修剪的 `BSpline` 支撐面與相鄰 `BSpline` 共用單一邊界且跨越呈切線連續時，以 `BRepOffsetAPI_MakeFilling` 取樣雙面內點與共邊點重建為單一連續自由曲面（面積誤差檢核 `< 3%`）。
4. **階段 D — 水密縫合、重建實體與 `XSAlgo` STEP 退化極邊癒合**：
   - 由緊至寬嘗試 `BRepBuilderAPI_Sewing` 公差直達 `NbFreeEdges() === 0`，重建 `TopoDS_Shell` → `BRepBuilderAPI_MakeSolid_3` → `orientAllSolids` → `ShapeFix_Shape_2`。
   - 若 `BRepCheck_Analyzer` 仍檢出零角尖點壓縮極小邊容差異常，透過記憶體内 STEP 匯出入（`healViaStepRoundTrip`）調用 OCCT `STEPControl XSAlgo` C++ 修復管線並以 `0.001 mm` 重縫升格實體。
   - 同步提供 `healFilletedSolidIfInvalid` 並接入 `executeVariableFillet`（含 `SetParams` 重試與結果後癒合）。

### 支柱 3：多面 `SurfaceOffset` / 自由曲面布林差集後修復與開放草圖 DAG 快取 (`makeSurface.ts` + `booleanOps.ts` + `DAGEngine.ts`)
- **`makeSurface.ts`**：修正 `sewer.Perform(createProgressIndicator(oc, internalScope))` 參數契約；當多面 `SURFACE_OFFSET` 整殼 `PerformByJoin` 失敗時，改採「逐面優先 `PerformByJoin`（保留 `Torus` 等解析曲面）、單面回退 `PerformBySimple`、再 `BRepBuilderAPI_Sewing` 縫合」策略。
- **`booleanOps.ts`**：於 `cutShapes` 與 `runSingleBooleanOp(..., 'CUT')` 共用新增 `healInvalidBooleanCut` 通用後修復守衛：僅當差集結果未通過 `BRepCheck_Analyzer` 或正體積超出 `baseVol` 門檻時，依序嘗試回退未簡化 `rawShape`/`preSimplifyRaw`、`ShapeFix_Shape_2` 及逐面 `Copy_2 + Sewing(5e-3) + MakeSolid_3 + OrientClosedSolid + ShapeFix_Shape_2`。
- **`DAGEngine.ts`**：新增 `openSketchIds` 集合追蹤不含實體成面（開放路徑草圖）之指紋快取命中判定，確保多階段參數化特徵樹增量重算零冗餘。

---

## 三、修改與新增檔案清冊

| 檔案路徑 | 異動性質 | 說明 |
| :--- | :--- | :--- |
| `docs/tasks/task-3.70-chfi3d-exception-bridge-and-hybrid-fillet-recovery.md` | 新增 | Task 3.70 完整技術設計與驗收規格書 |
| `docs/MASTER_PLAN.md` | 修改 | 登錄並勾選完工 Task 3.70 條目 |
| `docs/ARCHITECTURE_MAPPING.md` | 修改 | 增列 `filletHybridRecovery.ts` 與 `ComputedSurface`/`ShapeFix_Shape_2` API 契約 |
| `FreeWebCad/src/types/occ.ts` | 修改 | 擴充 `BRepFilletAPI_MakeFillet` 診斷與 `ComputedSurface` 方法、`ShapeFix_Shape_2` 與 `ChFiDS_ErrorStatus` 嚴格型別 |
| `FreeWebCad/src/workers/cad/OCCTLoader.ts` | 修改 | 實作並匯出 `installOCCTExceptionBridge`（Itanium 32-bit C++ ABI RTTI 橋接） |
| `FreeWebCad/src/workers/__tests__/helpers/loadRealOCCT.ts` | 修改 | 於 `loadFreshOCCT()` 掛載 `installOCCTExceptionBridge(oc)` |
| `FreeWebCad/src/workers/cad/operations/filletHybridRecovery.ts` | 新增 | 4 階段分治子殼層 + `ComputedSurface` + G1 融合 + `XSAlgo` 混合圓角重建引擎 |
| `FreeWebCad/src/workers/cad/operations/makeFilletChamfer.ts` | 修改 | 整合預癒合重試、`tryHybridFilletRecovery` 與變化圓角 `SetParams`/後癒合保護 |
| `FreeWebCad/src/workers/cad/operations/makeSurface.ts` | 修改 | 修正 `BRepBuilderAPI_Sewing.Perform(prog)` 參數並加入多面逐面解析偏移縫合回退 |
| `FreeWebCad/src/workers/cad/operations/booleanOps.ts` | 修改 | 新增通用 `healInvalidBooleanCut` 保護，修復實曲差集殼層法向與拓撲容差 |
| `FreeWebCad/src/workers/cad/DAGEngine.ts` | 修改 | 補齊 `openSketchIds` 開放路徑草圖快取追蹤，消除全樹重複重算 |
| `FreeWebCad/src/workers/__tests__/filletHybridRecovery.occt.test.ts` | 新增 | RTTI 例外捕獲、自由曲面奇異圓角與 WASM 記憶體零洩漏回歸測試 (3/3 PASS) |
| `FreeWebCad/src/workers/__tests__/exam-301-1-headless.occt.test.ts` | 新增 | 丙級 `301-1` Stage 1 (`8` 面)、Stage 2 (`31` 面)、Stage 3 (`50` 面) 無頭對齊驗證 |

---

## 四、自我檢查與驗收閘門 (`GEMINI.md` 鐵律五)

1. `tsc --noEmit`：0 型別錯誤（嚴格模式，零 `any`）。
2. `vitest run`：全量純單元測試 100% PASS。
3. `vitest -c vitest.occt.config.ts`：`filletHybridRecovery.occt.test.ts`、`makeFilletChamferShell.occt.test.ts`、`extrudeUpToSurfaceOffset.occt.test.ts`、`variableFillet.occt.test.ts`、`surfaceCreation.occt.test.ts`、`surfaceOpsAndHybrid.occt.test.ts` 與 `exam-301-1-headless.occt.test.ts`（Stage 1 `8` 面 `0.00035%`、Stage 2 **`31` 面** `0.017%`、Stage 3 **`50` 面** `0.105%`）全數 PASS。
4. `vite build`：正式建置 0 錯誤。
5. 所有 Worker 暫存 C++ 實例 100% 由 `OCCTScope` 釋放，`HEAPU8.byteLength` 零增長，且無污染任何 C++ 唯讀參考目錄。
