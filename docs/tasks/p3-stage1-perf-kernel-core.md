# P3 Stage 1 設計圖：非破壞性批次布林引擎與全域尺度自適應解析法線細分核心

> **階段目標**：對應《瀏覽器端 OpenCASCADE (OCCT / WASM) 高效能 CAD 系統五大效能面向深度工程分析》之 **操作速度（Dimension 2）**、**建模速度（Dimension 3）** 與 **長時穩定性基礎（Dimension 5）**，在不重新編譯 WASM、不動 UI / Three.js 視埠 / `DAGEngine.ts` / `cad.worker.ts` 的前提下，於 CAD Worker 核心層建立最小可驗收閉環：
> 1. **補齊實測驗證之 WASM 綁定契約（`src/types/occ.ts`、`src/types/worker-rpc.ts`）**：
>    - 補上已於本專案 `public/occ/opencascade.wasm.*` 實測通過的 `BRepAlgoAPI_Fuse_1` / `Cut_1` / `Common_1`、`SetNonDestructive`、`SetArguments` / `SetTools`、`StdPrs_ToolTriangulatedShape.Normal`、`Poly_Connect_2`、`TColgp_Array1OfDir_2`、`TopLoc_Location.IsIdentity`、`BRepTools.Clean`、`TopoDS_Shape.IsPartner`、`ShapeUpgrade_UnifySameDomain.SetSafeInputMode` / `KeepShape`；
>    - 於 `TransferableMeshPayload` 向下相容新增 `faceRanges`、`edgeRanges`（`brep_faces` 有序區間索引）與 `tessellationMeta`。
> 2. **操作速度核心（`src/workers/cad/operations/tesselate.ts`）**：
>    - 修復現行 `BRepMesh_IncrementalMesh_2(..., inParallel = true)` 單緒 WASM 誤設，全面強制 `inParallel = false`；
>    - 建立 **全域尺度自適應偏差引擎** `computeAdaptiveTessellationParams`（依整體包圍盒對角線統一換算，支援 `'PREVIEW'` 與 `'QUALITY'` 兩段式畫質檔位，嚴禁對子件個別設 `isRelative = true`）；
>    - 導入 **解析曲面光滑法線**（`StdPrs_ToolTriangulatedShape.Normal`＋非恆等 `TopLoc_Location` 法向變換）與 **`loc.IsIdentity()` 零配置快速路徑**（消除每頂點多餘 Embind `gp_Pnt` 配置與曲面著色折痕）；
>    - 輸出有序 `faceRanges` / `edgeRanges` 並提供 $O(\log F)$ 二分反查 `findSubShapeRangeByPrimitive`；
>    - 提供含 **`IsPartner` 共享 `TShape` 防護** 之 `cleanShapeTriangulation`（安全封裝 `BRepTools.Clean`）。
> 3. **建模速度核心（`src/workers/cad/operations/booleanOps.ts`）**：
>    - 全面開啟 `SetNonDestructive(true)`（修復 OCCT Issue #25957，保護上游 `ShapeRegistry` 形體並讓未變動面天然複用既有三角網格）與 `ShapeUpgrade_UnifySameDomain.SetSafeInputMode(true)`；
>    - 新增 **單次批次多工具布林引擎** `batchBooleanShapes`（透過 `BRepAlgoAPI_*_1` + `SetArguments` + `SetTools` 一次提交全體工具體，免除 $N$ 次串聯布林與中間拓撲重建，失敗自動無縫回退逐一模式）；
>    - 新增 **受保護 `BOPAlgo_Glue` 前置預檢與安全回退** `checkGluePrecondition`（防止對實質穿透實體誤開 Glue 導致靜默破體）。
> 4. **無頭數學考卷驗收**：`npm run test:occt -- src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts`。
>
> **後續階段規劃（本關嚴禁越界修改）**：
> - **P3 Stage 2（視埠拾取與 VRAM 治理）**：`SelectionRaycaster.ts` 開啟 `raycaster.firstHitOnly = true`、`RenderPipeline.ts` 掛載 `faceRanges`/`edgeRanges`、`highlightMeshBuilder.ts` 以 $O(1)$ 區間切片取代 $O(N_{\text{tri}})$ 全陣列掃描，並納入 `renderer.info.memory` 零洩漏斷言。
> - **P3 Stage 3（重算引擎快取、預覽降載與四階段 ElementMap）**：`DAGEngine.ts` 跳過未變更 Tip 之重複細分、對非活躍歷史節點呼叫 `cleanShapeTriangulation`；`cad.worker.ts` 於 `generateFeaturePreview` 切換 `quality: 'PREVIEW'`；`topoHistory.ts` 補齊 `Generated` 與上對下／下對上四階段命名。
> - **P3 Stage 4（啟動加速與長時穩定性熱回收）**：`OCCTLoader.ts` 改採平行分塊下載與模組快取；`workerPool.ts` + `cad.worker.ts` 實作 WASM Heap 高水位線監測（`HEAPU8.byteLength`）、搶佔式雙 Worker 池與 `worker.terminate()` 熱回收重水合。

---

## 0. WASM 符號實測核對（已於本專案 `public/occ/opencascade.wasm.*` 實測確認）

| 類別／方法 | 實測狀態與行為 | 本關用途與關鍵注意事項 |
|---|---|---|
| `BRepAlgoAPI_Fuse_1` / `Cut_1` / `Common_1` | 已確認存在；支援 `SetArguments`、`SetTools`、`SetNonDestructive(true)`、`Build()` | 單次批次多工具布林核心；搭配 `TopTools_ListOfShape_1.Append_1(shape)` 提交參數 |
| `BRepAlgoAPI_*.SetNonDestructive(true)` | 已確認存在且 `NonDestructive() === true` | 實測驗證：開孔後未變動之 4/7 側面直接保留既有 `Poly_Triangulation`，上游原形體 6/6 面 100% 完好 |
| `ShapeUpgrade_UnifySameDomain_2` | 已確認具 `SetSafeInputMode(true)`、`KeepShape(s)`、`AllowInternalEdges(b)` | 防止化簡就地改寫輸入 `TShape`，並可保護關鍵邊／頂點 |
| `StdPrs_ToolTriangulatedShape.Normal(face, pc, arr)` | 已確認存在並可執行（本版 WASM 無 `BRepLib_ToolTriangulatedShape`） | **重要實測發現**：(1) 輸出的 `gp_Dir` **已內含 `face.Orientation()`**（內孔 `REVERSED` 面直接指向孔軸心，絕不可重複翻轉）；(2) 輸出為**局部座標系**，若 `!loc.IsIdentity()` 必須再呼叫 `dir.Transformed(trsf)`（旋轉與鏡射實測 6/6 面全朝外） |
| `Poly_Connect_2(hTri)` + `TColgp_Array1OfDir_2(1, nbNodes)` | 已確認存在 | 配合 `StdPrs_ToolTriangulatedShape.Normal` 一次計算整面所有頂點之精確解析法線 |
| `TopLoc_Location.IsIdentity()` | 已確認存在 | 當 `loc.IsIdentity() === true` 時直接讀取 `tri.Node(i)` 與 `normalsArr.Value(i)`，省去每頂點額外 `.Transformed(trsf)` Embind 物件配置與釋放 |
| `BRepTools.Clean(shape)` | 已確認存在（單參數 `Clean(shape)`） | 釋放形體附掛之 `Poly_Triangulation`（實測清除前後 `Triangulation.IsNull()` 由 `false` 轉 `true`） |
| `TopoDS_Shape.IsPartner(other)` | 已確認存在（共享 `TShape` 時回傳 `true`） | 執行 `BRepTools.Clean` 前逐一核對受保護活躍實體及其子面，若存在共享 `TShape` 則安全略過 |

### 明確禁呼之未綁定／危險 API（嚴禁出現於程式碼中）
- `SetFuzzyValue`、`SetUseOBB`、`BOPAlgo_PaveFiller`、`BinTools`、`BRepLib_ToolTriangulatedShape`、`Message_ProgressRange_1`（現行 WASM 均未匯出）
- `new oc.BRepMesh_IncrementalMesh_2(shape, lin, rel, ang, true)`（**永遠禁止 `inParallel = true`**）
- 對裝配體個別子件啟用 `isRelative = true`（一律由整體包圍盒換算全域線性偏差，傳入 `isRelative = false`）

---

## 一、 填空題介面（TypeScript 型別與函式簽章）

> 嚴格模式（**零 `any`**），全面向下相容既有 API 與全部既有測試。

### 1.1 `src/types/occ.ts` 補充綁定型別

在對應介面內補充以下已實測存在之方法與建構子（不動任何既有欄位）：

```ts
// 1. TopoDS_Shape 補充：
export interface TopoDS_Shape extends Deletable {
  // ...既有欄位維持不變
  IsPartner?(other: TopoDS_Shape): boolean;
}

// 2. gp_Dir 補充：
export interface gp_Dir extends Deletable {
  // ...既有欄位維持不變
  Transformed?(trsf: gp_Trsf): gp_Dir;
}

// 3. TopLoc_Location 補充：
export interface TopLoc_Location extends Deletable {
  // ...既有欄位維持不變
  IsIdentity?(): boolean;
}

// 4. 新增 TColgp_Array1OfDir / Poly_Connect / StdPrs_ToolTriangulatedShape_Static：
export interface TColgp_Array1OfDir extends Deletable {
  Value(index: number): gp_Dir;
  Length(): number;
  Lower(): number;
  Upper(): number;
}

export interface Poly_Connect extends Deletable {
  Triangulation?(): Handle_Poly_Triangulation;
}

export interface StdPrs_ToolTriangulatedShape_Static {
  Normal?(face: TopoDS_Face, pc: Poly_Connect, normals: TColgp_Array1OfDir): void;
  IsTriangulated?(shape: TopoDS_Shape): boolean;
  [key: string]: unknown;
}

// 5. BRepTools_Static 補充：
export interface BRepTools_Static {
  // ...既有欄位維持不變
  Clean?(shape: TopoDS_Shape): void;
}

// 6. BRepAlgoAPI_Fuse / Cut / Common / BuilderAlgo 共用選項補充：
// 在 BRepAlgoAPI_BuilderAlgo 與 BRepAlgoAPI_BooleanOperation（或 Fuse/Cut/Common）介面補充：
export interface BRepAlgoAPI_BatchOptions {
  SetArguments?(args: TopTools_ListOfShape): void;
  SetTools?(tools: TopTools_ListOfShape): void;
  SetNonDestructive?(theFlag: boolean): void;
  NonDestructive?(): boolean;
  SetGlue?(theGlue: unknown): void;
  Glue?(): unknown;
  SetToFillHistory?(theHist: boolean): void;
  SimplifyResult?(unifyEdges?: boolean, unifyFaces?: boolean, angularTol?: number): void;
}

// 7. ShapeUpgrade_UnifySameDomain 補充：
export interface ShapeUpgrade_UnifySameDomain extends Deletable {
  // ...既有欄位維持不變
  SetSafeInputMode?(theValue: boolean): void;
  AllowInternalEdges?(theValue: boolean): void;
  KeepShape?(theShape: TopoDS_Shape): void;
}

// 8. OpenCascadeInstance 補充建構子與靜態物件：
export interface OpenCascadeInstance {
  // ...既有欄位維持不變
  BRepAlgoAPI_Fuse_1?: new () => BRepAlgoAPI_Fuse;
  BRepAlgoAPI_Cut_1?: new () => BRepAlgoAPI_Cut;
  BRepAlgoAPI_Common_1?: new () => BRepAlgoAPI_Common;
  Poly_Connect_2?: new (triangulation: Handle_Poly_Triangulation) => Poly_Connect;
  TColgp_Array1OfDir_2?: new (lower: number, upper: number) => TColgp_Array1OfDir;
  StdPrs_ToolTriangulatedShape?: StdPrs_ToolTriangulatedShape_Static;
}
```

---

### 1.2 `src/types/worker-rpc.ts` 向下相容契約擴充

```ts
/** 兩段式網格離散畫質檔位（對齊報告：互動預覽 0.5 rad、靜止高畫質 0.35 rad） */
export type TessellationQualityPreset = 'PREVIEW' | 'QUALITY';

/**
 * 連續圖元區間映射（對應 occt-import-js brep_faces 設計）
 * 嚴格按 first 遞增且互不重疊，支援 O(log F) 二分反查與 O(1) 高亮切片
 */
export interface SubShapePrimitiveRange {
  /** 對應之 0-based 拓撲子圖元編號（FaceIndex 或 EdgeIndex） */
  id: number;
  /** 起始圖元索引（Face 為起始三角形索引；Edge 為起始線段索引） */
  first: number;
  /** 連續包含的圖元數量 */
  count: number;
}

/** 網格離散執行指標（供無頭考卷與效能剖析驗證，不渲染於 UI） */
export interface TessellationMetrics {
  quality: TessellationQualityPreset;
  linearDeflection: number;
  angularDeflection: number;
  diagonalLength: number;
  analyticalNormalFaces: number;
  fallbackNormalFaces: number;
  identityTransformFaces: number;
}

export interface TransferableMeshPayload {
  // ...既有所有欄位 100% 維持不變
  /** 按三角形起始位置嚴格排序之拓撲面區間索引（與 faceIdMap 1:1 等價） */
  faceRanges?: SubShapePrimitiveRange[];
  /** 按線段起始位置嚴格排序之拓撲邊區間索引（與 edgeIdMap 1:1 等價） */
  edgeRanges?: SubShapePrimitiveRange[];
  /** 本次細分採用之偏差參數與法線／快速路徑統計 */
  tessellationMeta?: TessellationMetrics;
}
```

---

### 1.3 `src/workers/cad/operations/tesselate.ts` 新增型別與匯出函式

```ts
import type {
  TransferableMeshPayload,
  TessellationQualityPreset,
  SubShapePrimitiveRange,
} from '../../../types/worker-rpc';

/** 全域尺度自適應偏差計算結果 */
export interface AdaptiveTessellationParams {
  quality: TessellationQualityPreset;
  diagonalLength: number;
  linearDeflection: number;
  angularDeflection: number;
  /** 嚴格維持 false（已由整體包圍盒對角線換算為統一絕對偏差） */
  isRelative: false;
  /** 單執行緒 WASM 永遠為 false */
  inParallel: false;
}

/** tesselateShape 進階選項（向下相容既有位置參數呼叫） */
export interface TessellationOptions {
  /** 畫質檔位，預設 'QUALITY' */
  quality?: TessellationQualityPreset;
  /** 若顯式指定數值，覆寫自適應線性偏差 (mm) */
  linearDeflection?: number;
  /** 若顯式指定數值，覆寫畫質檔位角偏差 (rad) */
  angularDeflection?: number;
  /** 啟用依整體包圍盒自動換算線性偏差，預設 true（當使用 options 物件呼叫時） */
  adaptive?: boolean;
  /** 是否優先以 StdPrs_ToolTriangulatedShape.Normal 求解析光滑法線，預設 true */
  useAnalyticalNormals?: boolean;
  /** 可重用外部已建立之 SubShapeIndex（避免同一步驟重複掃描拓撲） */
  subIndex?: SubShapeIndex;
}

/** 安全卸載歷史形體三角網格之結果 */
export interface CleanTriangulationResult {
  cleaned: boolean;
  skippedReason?: 'NULL_SHAPE' | 'API_UNAVAILABLE' | 'SHARED_TSHAPE_WITH_PROTECTED';
}

/**
 * 1. 全域尺度自適應偏差計算：
 *    - 以 Bnd_Box_1 + BRepBndLib.Add(shape, bnd, false) 計算整體包圍盒對角線 D
 *    - 'QUALITY' 預設：coeff = 0.001, angDeflection = 0.35 rad (≈ 20°), lin ∈ [0.005, 2.0] mm
 *    - 'PREVIEW' 預設：coeff = 0.0025, angDeflection = 0.50 rad (≈ 28.6°), lin ∈ [0.02, 5.0] mm
 *    - 固定輸出 isRelative: false, inParallel: false
 */
export function computeAdaptiveTessellationParams(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  quality?: TessellationQualityPreset,
  scope?: OCCTScope,
  overrides?: { linearDeflection?: number; angularDeflection?: number }
): AdaptiveTessellationParams;

/**
 * 2. O(log F) 二分搜尋反查：
 *    依據三角形索引或邊線段索引，於嚴格遞增之 SubShapePrimitiveRange[] 中定位對應拓撲區間；
 *    越界或無命中時回傳 null。
 */
export function findSubShapeRangeByPrimitive(
  ranges: readonly SubShapePrimitiveRange[],
  primitiveIndex: number
): SubShapePrimitiveRange | null;

/**
 * 3. 安全卸載非活躍形體之 Poly_Triangulation（封裝 BRepTools.Clean）：
 *    - 先對 protectedShapes 逐一檢查 top-level 與子面之 IsPartner() 共享關係；
 *    - 只要任一受保護活躍實體（或其子面）與目標 shape 共用同一底層 TopoDS_TShape，
 *      立即略過清理並回傳 { cleaned: false, skippedReason: 'SHARED_TSHAPE_WITH_PROTECTED' }；
 *    - 確認無共享後呼叫 oc.BRepTools.Clean(shape) 釋放三角網格記憶體。
 */
export function cleanShapeTriangulation(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  protectedShapes?: ReadonlyArray<TopoDS_Shape>,
  scope?: OCCTScope
): CleanTriangulationResult;

/**
 * 4. 網格細分與緩衝區萃取主入口（100% 向下相容既有 3/4/5 參數簽章）：
 *    - 傳統呼叫 tesselateShape(oc, shape, featureId, 0.1, 0.4) 行為與型別完全相容
 *    - 新呼叫 tesselateShape(oc, shape, featureId, { quality: 'QUALITY' | 'PREVIEW', ... })
 *      自動套用全域尺度自適應偏差、解析光滑法線、loc.IsIdentity() 快速路徑與 faceRanges/edgeRanges
 *    - 內部所有路徑一律強制 BRepMesh_IncrementalMesh_2(..., inParallel = false)
 */
export function tesselateShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  featureId: string,
  linDeflectionOrOptions?: number | TessellationOptions,
  angDeflection?: number
): TransferableMeshPayload;
```

---

### 1.4 `src/workers/cad/operations/booleanOps.ts` 新增型別與匯出函式

```ts
export interface BooleanOpOptions {
  /** 是否啟用 OCCT 內部拓撲歷史紀錄（預設 false） */
  fillHistory?: boolean;
  /** 可選 OCCT 共面膠合模式 (BOPAlgo_GlueEnum) */
  glueMode?: BooleanGlueMode;
  /** 於布林運算物件銷毀前接收歷史查詢介面與最終結果形體 */
  onHistory?: (op: OCCTHistoryProvider, finalShape: TopoDS_Shape) => void;
  /** 是否保護輸入形體免被就地改寫（預設 true，對應 SetNonDestructive(true)） */
  nonDestructive?: boolean;
  /** 多工具布林是否優先採單次 SetArguments + SetTools 批次提交（預設 true） */
  useBatch?: boolean;
  /** 啟用 Glue 模式時是否執行穿透預檢與結果合法性驗證回退（預設 true） */
  guardGlue?: boolean;
  /** UnifySameDomain 化簡時需保護免被合併之拓撲子形體清單 */
  keepShapes?: TopoDS_Shape[];
}

export interface UnifySameDomainOptions {
  unifyEdges?: boolean;
  unifyFaces?: boolean;
  concatBSplines?: boolean;
  /** 預設 true，防止 UnifySameDomain 就地修改輸入 TShape */
  safeInputMode?: boolean;
  allowInternalEdges?: boolean;
  linearTolerance?: number;
  angularTolerance?: number;
  keepShapes?: TopoDS_Shape[];
}

/** BOPAlgo_Glue 前置安全性預檢報告 */
export interface GluePreconditionReport {
  requestedMode: BooleanGlueMode;
  effectiveMode: BooleanGlueMode;
  safeToGlue: boolean;
  reason:
    | 'GLUE_OFF'
    | 'ALLOWED_SURFACE_CONTACT'
    | 'REJECTED_INTERIOR_OVERLAP'
    | 'REJECTED_DISJOINT_OR_EMPTY';
  overlapDepthMm: number;
}

/** 單次批次多工具布林結果 */
export interface BatchBooleanResult {
  shape: TopoDS_Shape;
  usedBatchPath: boolean;
  glueApplied: BooleanGlueMode;
  fellBackFromGlue: boolean;
  fellBackFromBatch: boolean;
}

/**
 * 1. BOPAlgo_Glue 前置幾何安全預檢：
 *    計算 baseShape 與每個 toolShape 的精確 3D AABB 交集厚度（三個座標軸重疊長度之最小值）：
 *    - 若所有工具體與基底在至少一軸僅為邊界貼合（minAxisOverlap <= contactTol，如 1e-2 mm）
 *      且另外兩軸具正投影重疊，判定為 ALLOWED_SURFACE_CONTACT；
 *    - 若任一工具體在三軸皆有實質穿透（minAxisOverlap > contactTol），嚴格降級回 'OFF'
 *      並回傳 REJECTED_INTERIOR_OVERLAP，從源頭阻斷 Glue 誤用破體。
 */
export function checkGluePrecondition(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: ReadonlyArray<TopoDS_Shape>,
  requestedGlue: BooleanGlueMode,
  scope: OCCTScope,
  contactToleranceMm?: number
): GluePreconditionReport;

/**
 * 2. 單次批次多工具布林引擎：
 *    - 當 operation 為 'FUSE' | 'CUT' | 'COMMON' 且 WASM 支援對應 BRepAlgoAPI_*_1 時，
 *      透過 TopTools_ListOfShape_1 一次填入 SetArguments([effectiveBase]) 與 SetTools(validTools)，
 *      一律開啟 SetNonDestructive(options?.nonDestructive !== false)；
 *    - 若啟用 glueMode !== 'OFF' 且 guardGlue !== false，先經 checkGluePrecondition 驗證；
 *      若進入 Glue 模式但運算後 BRepCheck_Analyzer 失敗或體積異常，自動降級為 glueMode = 'OFF' 重算；
 *    - 若批次運算拋錯或 IsDone() 為 false，無縫回退既有逐一執行路徑並標記 fellBackFromBatch = true；
 *    - 回傳結果形體（不納入呼叫端 scope，由呼叫端接管所有權）。
 */
export function batchBooleanShapes(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  toolShapes: TopoDS_Shape[],
  operation: BooleanOperationType,
  simplify: boolean,
  scope: OCCTScope,
  options?: BooleanOpOptions
): BatchBooleanResult;

/**
 * 3. 安全化同域面與共線邊合併（向下相容既有 6 參數簽章，並支援傳入 UnifySameDomainOptions）：
 *    - 預設呼叫 SetSafeInputMode(true)
 *    - 依序呼叫 KeepShape(s) 保護關鍵子形體
 *    - 驗證輸出非空，發生例外或失敗時安全回傳原 shape
 */
export function unifySameDomain(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope,
  unifyEdgesOrOptions?: boolean | UnifySameDomainOptions,
  unifyFaces?: boolean,
  concatBSplines?: boolean
): TopoDS_Shape;
```

---

## 二、 施工名單（Strict File Allowlist：限改 4 個生產檔案）

本關（P3 Stage 1）**僅允許修改以下 4 個生產檔案**，另新增 1 個無頭測試考卷檔：

| 序號 | 檔案路徑 | 動作 | 允許修改範圍 |
| :---: | :--- | :---: | :--- |
| 1 | `src/types/occ.ts` | 修改 | 僅補充第 1.1 節實測驗證存在之介面欄位與建構子，不動任何既有綁定 |
| 2 | `src/types/worker-rpc.ts` | 修改 | 僅新增 `TessellationQualityPreset`、`SubShapePrimitiveRange`、`TessellationMetrics` 及 `TransferableMeshPayload` 之三個可選欄位 |
| 3 | `src/workers/cad/operations/tesselate.ts` | 修改 | 修復 `inParallel = false`；新增 `computeAdaptiveTessellationParams`、`findSubShapeRangeByPrimitive`、`cleanShapeTriangulation`；於 `tesselateShape` 整合解析光滑法線、`loc.IsIdentity()` 快速路徑與 `faceRanges`/`edgeRanges` 輸出 |
| 4 | `src/workers/cad/operations/booleanOps.ts` | 修改 | 於 `configureBooleanOp` 預設開啟 `SetNonDestructive(true)`；升級 `unifySameDomain` 開啟 `SetSafeInputMode(true)` 與 `keepShapes`；新增 `checkGluePrecondition` 與 `batchBooleanShapes` 並讓 `multiBooleanShapes` 複用其批次加速路徑 |
| 考卷 | `src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts` | **新增（測試）** | 寫入第 三 節 6 大題無頭 OpenCASCADE WASM 數學與效能契約考卷 |

### 明確禁改清單（本關嚴禁觸碰）
- **禁止修改**：`src/workers/cad/DAGEngine.ts`、`src/workers/cad/cad.worker.ts`、`src/workers/cad/OCCTLoader.ts`、`src/workers/workerPool.ts`、`src/workers/cad/ShapeRegistry.ts`、`src/workers/cad/topoHistory.ts`
- **禁止修改**：`src/viewport/**`（`RenderPipeline.ts`、`SelectionRaycaster.ts`、`highlightMeshBuilder.ts` 均留待 P3 Stage 2）
- **禁止修改**：`src/ui/**`、`src/store/**`、`package.json`

### 關鍵實作防呆檢查點（施工必讀）

1. **`StdPrs_ToolTriangulatedShape.Normal` 方向與座標系鐵律**：
   - `StdPrs_ToolTriangulatedShape.Normal(face, polyConnect, normalsArr)` 內部**已依 `face.Orientation()` 處理正反面**（實測內孔 `REVERSED` 面直接指向孔軸心、外柱面直接指向外），因此採用解析法線時**絕不可再因 `isReversed` 手動取負號**！
   - 反之，其輸出位於面之局部座標系：當 `loc.IsIdentity()` 為 `false` 時，**必須**呼叫 `const worldDir = dir.Transformed(trsf)`（並在內圈立即 `.delete()` 避免洩漏）；當 `loc.IsIdentity()` 為 `true` 時，直接讀取 `dir.X(), dir.Y(), dir.Z()` 跳過 `.Transformed(trsf)` 配置。
   - 若某張退化面導致 `StdPrs_ToolTriangulatedShape.Normal` 拋錯或產生非有限／零向量，單張面自動回退既有三角面叉積平均法線，並累計 `fallbackNormalFaces++`（不得中斷整顆實體細分）。
2. **嚴格禁止 `inParallel = true` 與跨子件 `isRelative = true`**：
   - `new oc.BRepMesh_IncrementalMesh_2(shape, linDeflection, false, angDeflection, false)` 第 3 與第 5 參數恆為 `false`。
   - 傳統位置參數呼叫 `tesselateShape(oc, shape, featureId)`（未傳入 options 物件且未傳第 4 參數）預設維持 `linDeflection = 0.1, angDeflection = 0.4`（確保既有 `tesselate.occt.test.ts` 與所有回歸測試行為 100% 一致）；傳入 `TessellationOptions` 物件（如 `{ quality: 'QUALITY' }` 或 `{ quality: 'PREVIEW' }`）時啟用全域尺度自適應偏差計算。
3. **`cleanShapeTriangulation` 共享 `TShape` 防呆**：
   - 檢查 `protectedShapes` 時，除了比對頂層 `shape.IsPartner(p)`，還必須對 `shape` 內之 `TopAbs_FACE` 與每個 `protectedShape` 內之 `TopAbs_FACE` 以 `HashCode` 分桶＋`IsPartner` 交叉檢查；因 `SetNonDestructive(true)` 運算後上下游實體會共享未改動面之 `TShape`，只要命中任一共享面即安全略過 `BRepTools.Clean`，避免誤刪活躍實體網格。
4. **批次布林與 Glue 回退之 `OCCTScope` 零洩漏紀律**：
   - `TopTools_ListOfShape_1`、`BRepAlgoAPI_*_1`、`Bnd_Box_1`、`BRepCheck_Analyzer`、`Poly_Connect_2`、`TColgp_Array1OfDir_2` 一律納入內層 `OCCTScope` 並於 `finally` 釋放。
   - `batchBooleanShapes` 僅在最終勝出形體確定後，將被淘汰的試探形體（例如失敗的 Glue 結果）交由 `scope.track(...)` 釋放，且確保回傳之 `result.shape` 不在內部暫存 scope 內被雙重釋放。
5. **型別安全與回歸驗證**：
   - 必須零 `any`、通過 `npm run build`（`tsc --noEmit && vite build`），並全數跑通既有 `tesselate.occt.test.ts`、`leak.tesselate.occt.test.ts` 與本關新考卷。

---

## 三、 數學考卷（免開瀏覽器之真實 OpenCASCADE WASM 驗收測試）

執行指令（純 Node.js + 真實 OpenCASCADE WASM，不開瀏覽器）：

```bash
npm run test:occt -- src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts
```

同時必跑既有回歸與編譯檢查：

```bash
npm run build
npm run test:occt -- src/workers/__tests__/tesselate.occt.test.ts src/workers/__tests__/leak.tesselate.occt.test.ts
```

### 驗收題目總覽（6 大題，全數通過方算過關）

| 題號 | 測驗核心 | 數學真值 / 工程不變量斷言 | 容許誤差 |
| :---: | :--- | :--- | :---: |
| **Q1** | 全域尺度自適應偏差（1 mm 微型件 vs 500 mm 大型件）與 `PREVIEW`/`QUALITY` 兩段畫質 | `isRelative === false`、`inParallel === false`；500 mm 大圓柱在 `QUALITY` 自適應下三角面數顯著低於固定 `0.1 mm` 絕對偏差（至少縮減 $\ge 3\times$）；`PREVIEW` 三角面數嚴格少於 `QUALITY`；1 mm 微型圓柱離散面積逼近理論側＋端面總面積 $2\pi R^2 + 2\pi R H$ 誤差 $< 1.5\%$ | 面積相對 $< 1.5\%$；縮減倍率 $\ge 3\times$ |
| **Q2** | 解析曲面光滑法線精確度、內孔 `REVERSED`、旋轉 $90^\circ$ 與鏡射 `TopLoc_Location` 不變量 | 實心圓柱側面全頂點法線與解析徑向向量內積 $> 0.9999$；挖孔內壁（`REVERSED`）全頂點法線指向軸心（內積 $< -0.999$）；旋轉 $90^\circ$ 圓柱與鏡射方塊全頂點法線 100% 朝外（內積 $> 0.999$）；恆等變換面計入 `identityTransformFaces > 0` | 方向誤差 $< 0.8^\circ$（$\cos\theta > 0.9999$） |
| **Q3** | `faceRanges` / `edgeRanges` 連續單調性與 $O(\log F)$ 二分反查 1:1 等價性 | 多孔實體之 `faceRanges` 與 `edgeRanges` 嚴格單調無重疊、總和精確等於 `faceIdMap.length` / `edgeIdMap.length`；逐一驗證所有三角形與邊線段經 `findSubShapeRangeByPrimitive` 反查之 `id` 與 `faceIdMap[i]` / `edgeIdMap[i]` 100% 吻合；負數與越界回傳 `null` | 100% 精確一致 |
| **Q4** | 單次批次多工具布林 `batchBooleanShapes` + `SetNonDestructive(true)` + 多實體獨立性 | **4A**：單次批次切除 6 貫穿圓孔，`usedBatchPath === true`，體積 $= 120\cdot 50\cdot 20 - 6\pi\cdot 4^2\cdot 20$，預先網格化之 `base` 仍保有 6/6 面網格且結果直接複用 4 個未改動側面網格；<br>**4B**：單次批次聯集 4 凸台，`IsValid_2 === true`，體積精確 $= V_{\text{base}} + 4 V_{\text{boss}}$；<br>**4C**：兩顆獨立實體複合體僅切 Body A，Body B 體積精確維持 $27000.0\text{ mm}^3$、面數精確 $= 6$ | 體積相對 $< 10^{-4}$；非目標實體誤差 $< 10^{-6}$ |
| **Q5** | 受保護 `BOPAlgo_Glue` 前置檢核＋實質穿透誤用自動安全回退 | **5A**：$z=20$ 共面貼合雙盒 `checkGluePrecondition` 回傳 `safeToGlue === true`，聯集體積 $= V_1 + V_2$ 且 `IsValid_2 === true`；<br>**5B**：50% 實質交疊雙盒刻意要求 `glueMode: 'FULL', guardGlue: true`，成功攔截降級回 `OFF`，聯集體積嚴格 $= V_1 + V_2 - V_{\cap}$ 且 `IsValid_2 === true` | 體積誤差 $< 10^{-3}\text{ mm}^3$ |
| **Q6** | `cleanShapeTriangulation` 共用 `TShape` 安全防呆＋連續 50 輪批次建模與細分 WASM Heap 零增長 | **6A**：與活躍 `cutRes` 共用側面 `TShape` 之 `base` 被安全略過（`SHARED_TSHAPE_WITH_PROTECTED`），`cutRes` 網格完好；獨立拷貝 `orphanCopy` 成功清空所有面網格（`cleaned === true`）；<br>**6B**：`loadFreshOCCT()` 連續執行 50 輪批次布林＋交替畫質細分＋網格清理，第 10 輪暖機後至第 50 輪 `oc.HEAPU8.length` 嚴格零增長 | Heap 增長 `=== 0` |

### 完整無頭驗收測試程式碼（`src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts`）

```ts
/**
 * P3 Stage 1 數學考卷：非破壞性批次布林引擎與全域尺度自適應解析法線細分核心
 * 執行：npm run test:occt -- src/workers/__tests__/p3Stage1PerfKernelCore.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import {
  tesselateShape,
  computeAdaptiveTessellationParams,
  findSubShapeRangeByPrimitive,
  cleanShapeTriangulation,
} from '../cad/operations/tesselate';
import {
  batchBooleanShapes,
  checkGluePrecondition,
  extractSolidsFromShape,
} from '../cad/operations/booleanOps';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  return Math.abs(props.Mass());
}

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_2();
}

function countFacesAndTriangulated(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { totalFaces: number; triangulatedFaces: number } {
  let totalFaces = 0;
  let triangulatedFaces = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const face = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
    const loc = scope.track(new oc.TopLoc_Location_1());
    const hTri = scope.track(oc.BRep_Tool.Triangulation(face, loc));
    totalFaces++;
    if (!hTri.IsNull()) {
      triangulatedFaces++;
    }
    exp.Next();
  }
  return { totalFaces, triangulatedFaces };
}

function computeMeshSurfaceArea(payload: TransferableMeshPayload): number {
  const pos = payload.facePositions;
  const idx = payload.faceIndices;
  let totalArea = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const i1 = idx[i] * 3;
    const i2 = idx[i + 1] * 3;
    const i3 = idx[i + 2] * 3;
    const ux = pos[i2] - pos[i1];
    const uy = pos[i2 + 1] - pos[i1 + 1];
    const uz = pos[i2 + 2] - pos[i1 + 2];
    const vx = pos[i3] - pos[i1];
    const vy = pos[i3 + 1] - pos[i1 + 1];
    const vz = pos[i3 + 2] - pos[i1 + 2];
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    totalArea += 0.5 * Math.hypot(cx, cy, cz);
  }
  return totalArea;
}

describe('P3 Stage 1 數學考卷：非破壞性批次布林與自適應解析法線細分核心', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('Q1：全域尺度自適應偏差（1 mm 微型件 vs 500 mm 大型件）與 PREVIEW/QUALITY 兩段畫質', () => {
    const scope = new OCCTScope();
    try {
      // 1A. 500 mm 半徑、1000 mm 高之大型圓柱（對角線 ≈ 1732 mm）
      const largeCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(500, 1000)).Shape();
      scope.track(largeCyl);

      const qParams = computeAdaptiveTessellationParams(oc, largeCyl, 'QUALITY', scope);
      const pParams = computeAdaptiveTessellationParams(oc, largeCyl, 'PREVIEW', scope);

      expect(qParams.isRelative).toBe(false);
      expect(qParams.inParallel).toBe(false);
      expect(pParams.isRelative).toBe(false);
      expect(pParams.inParallel).toBe(false);
      expect(qParams.diagonalLength).toBeGreaterThan(1500);
      expect(qParams.linearDeflection).toBeGreaterThan(1.0);
      expect(qParams.angularDeflection).toBeCloseTo(0.35, 3);
      expect(pParams.angularDeflection).toBeCloseTo(0.5, 3);
      expect(pParams.linearDeflection).toBeGreaterThan(qParams.linearDeflection);

      // 比較固定 0.1 mm 絕對偏差 vs QUALITY 自適應偏差 vs PREVIEW 自適應偏差（獨立拷貝避免舊網格殘留）
      const largeFixed = scope.track(new oc.BRepBuilderAPI_Copy_2!(largeCyl, true, false)).Shape();
      scope.track(largeFixed);
      const largeQuality = scope.track(new oc.BRepBuilderAPI_Copy_2!(largeCyl, true, false)).Shape();
      scope.track(largeQuality);
      const largePreview = scope.track(new oc.BRepBuilderAPI_Copy_2!(largeCyl, true, false)).Shape();
      scope.track(largePreview);

      const meshFixed = tesselateShape(oc, largeFixed, 'large-fixed', 0.1, 0.35);
      const meshQuality = tesselateShape(oc, largeQuality, 'large-quality', { quality: 'QUALITY' });
      const meshPreview = tesselateShape(oc, largePreview, 'large-preview', { quality: 'PREVIEW' });

      const triFixed = meshFixed.faceIndices.length / 3;
      const triQuality = meshQuality.faceIndices.length / 3;
      const triPreview = meshPreview.faceIndices.length / 3;

      expect(triFixed).toBeGreaterThan(triQuality * 3);
      expect(triPreview).toBeLessThan(triQuality);
      expect(meshQuality.tessellationMeta?.quality).toBe('QUALITY');
      expect(meshPreview.tessellationMeta?.quality).toBe('PREVIEW');

      // 1B. 1 mm 半徑、4 mm 高之微型圓柱：自適應偏差不可過粗，離散面積應精確逼近理論值
      const tinyCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(1, 4)).Shape();
      scope.track(tinyCyl);
      const tinyParams = computeAdaptiveTessellationParams(oc, tinyCyl, 'QUALITY', scope);
      expect(tinyParams.linearDeflection).toBeLessThanOrEqual(0.02);

      const tinyMesh = tesselateShape(oc, tinyCyl, 'tiny-quality', { quality: 'QUALITY' });
      const exactTinyArea = 2 * Math.PI * 1 * 1 + 2 * Math.PI * 1 * 4; // 10π ≈ 31.4159 mm²
      const measuredTinyArea = computeMeshSurfaceArea(tinyMesh);
      expect(Math.abs(measuredTinyArea - exactTinyArea) / exactTinyArea).toBeLessThan(0.015);
    } finally {
      scope.dispose();
    }
  });

  it('Q2：解析曲面光滑法線精確度、內孔 REVERSED、旋轉 90° 與鏡射 TopLoc_Location 不變量', () => {
    const scope = new OCCTScope();
    try {
      // 2A. 實心外圓柱 (R=10, H=20)：所有側面頂點法線須精確指向徑向單位向量 (x/R, y/R, 0)
      const cyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(10, 20)).Shape();
      scope.track(cyl);
      const cylMesh = tesselateShape(oc, cyl, 'outer-cyl', { quality: 'PREVIEW', useAnalyticalNormals: true });
      expect(cylMesh.tessellationMeta?.analyticalNormalFaces).toBeGreaterThanOrEqual(3);
      expect(cylMesh.tessellationMeta?.identityTransformFaces).toBeGreaterThanOrEqual(3);

      let sideVertexChecks = 0;
      for (let i = 0; i < cylMesh.facePositions.length; i += 3) {
        const x = cylMesh.facePositions[i];
        const y = cylMesh.facePositions[i + 1];
        const z = cylMesh.facePositions[i + 2];
        const nx = cylMesh.faceNormals[i];
        const ny = cylMesh.faceNormals[i + 1];
        const nz = cylMesh.faceNormals[i + 2];
        // 僅檢驗側面（法線 Z 分量接近 0，避免端蓋圓周頂點）
        if (Math.abs(nz) < 0.1 && z >= -0.01 && z <= 20.01) {
          const r = Math.hypot(x, y);
          const dot = (x / r) * nx + (y / r) * ny;
          expect(dot).toBeGreaterThan(0.9999);
          sideVertexChecks++;
        }
      }
      expect(sideVertexChecks).toBeGreaterThan(16);

      // 2B. 挖孔方塊內孔圓柱面 (TopAbs_REVERSED)：法線必須指向孔軸心 (20, 20)
      const base = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 20)).Shape();
      scope.track(base);
      const ax2 = scope.track(
        new oc.gp_Ax2_3(scope.track(new oc.gp_Pnt_3(20, 20, -2)), scope.track(new oc.gp_Dir_4(0, 0, 1)))
      );
      const holeTool = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, 6, 24)).Shape();
      scope.track(holeTool);
      const boredRes = batchBooleanShapes(oc, base, [holeTool], 'CUT', true, scope);
      scope.track(boredRes.shape);

      const boredMesh = tesselateShape(oc, boredRes.shape, 'bored-box', { quality: 'QUALITY' });
      let holeVertChecks = 0;
      for (let i = 0; i < boredMesh.facePositions.length; i += 3) {
        const x = boredMesh.facePositions[i];
        const y = boredMesh.facePositions[i + 1];
        const nx = boredMesh.faceNormals[i];
        const ny = boredMesh.faceNormals[i + 1];
        const nz = boredMesh.faceNormals[i + 2];
        const dx = x - 20;
        const dy = y - 20;
        const r = Math.hypot(dx, dy);
        if (Math.abs(r - 6) < 0.05 && Math.abs(nz) < 0.1) {
          const dot = (dx / r) * nx + (dy / r) * ny;
          expect(dot).toBeLessThan(-0.999);
          holeVertChecks++;
        }
      }
      expect(holeVertChecks).toBeGreaterThan(16);

      // 2C. 旋轉 90° 圓柱 (!loc.IsIdentity())：法線必須經 trsf 轉換後仍精確指向外徑向
      const rotTrsf = scope.track(new oc.gp_Trsf_1());
      const rotAxis = scope.track(
        new oc.gp_Ax1_2(scope.track(new oc.gp_Pnt_3(0, 0, 0)), scope.track(new oc.gp_Dir_4(0, 0, 1)))
      );
      rotTrsf.SetRotation_1(rotAxis, Math.PI / 2);
      const rotCyl = scope.track(new oc.BRepBuilderAPI_Transform_2(cyl, rotTrsf, false)).Shape();
      scope.track(rotCyl);
      const rotMesh = tesselateShape(oc, rotCyl, 'rot-cyl', { quality: 'QUALITY' });
      let rotChecks = 0;
      for (let i = 0; i < rotMesh.facePositions.length; i += 3) {
        const x = rotMesh.facePositions[i];
        const y = rotMesh.facePositions[i + 1];
        const nx = rotMesh.faceNormals[i];
        const ny = rotMesh.faceNormals[i + 1];
        const nz = rotMesh.faceNormals[i + 2];
        if (Math.abs(nz) < 0.1) {
          const r = Math.hypot(x, y);
          expect((x / r) * nx + (y / r) * ny).toBeGreaterThan(0.9999);
          rotChecks++;
        }
      }
      expect(rotChecks).toBeGreaterThan(16);

      // 2D. 鏡射立方體 (trsf.IsNegative() === true)：中心 (-10, 10, 10)，所有頂點法線朝外
      const box20 = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20)).Shape();
      scope.track(box20);
      const mirTrsf = scope.track(new oc.gp_Trsf_1());
      const mirAx2 = scope.track(
        new oc.gp_Ax2_3(scope.track(new oc.gp_Pnt_3(0, 0, 0)), scope.track(new oc.gp_Dir_4(1, 0, 0)))
      );
      mirTrsf.SetMirror_3!(mirAx2);
      const mirBox = scope.track(new oc.BRepBuilderAPI_Transform_2(box20, mirTrsf, false)).Shape();
      scope.track(mirBox);
      const mirMesh = tesselateShape(oc, mirBox, 'mir-box', { quality: 'QUALITY' });
      for (let i = 0; i < mirMesh.facePositions.length; i += 3) {
        const dx = mirMesh.facePositions[i] - -10;
        const dy = mirMesh.facePositions[i + 1] - 10;
        const dz = mirMesh.facePositions[i + 2] - 10;
        const dot = dx * mirMesh.faceNormals[i] + dy * mirMesh.faceNormals[i + 1] + dz * mirMesh.faceNormals[i + 2];
        expect(dot).toBeGreaterThan(0);
      }
    } finally {
      scope.dispose();
    }
  });

  it('Q3：faceRanges / edgeRanges 連續單調契約與 O(log F) 二分反查 1:1 等價性', () => {
    const scope = new OCCTScope();
    try {
      const base = scope.track(new oc.BRepPrimAPI_MakeBox_1(80, 40, 15)).Shape();
      scope.track(base);
      const tools: TopoDS_Shape[] = [];
      for (let i = 0; i < 3; i++) {
        const ax2 = scope.track(
          new oc.gp_Ax2_3(
            scope.track(new oc.gp_Pnt_3(16 + i * 24, 20, -2)),
            scope.track(new oc.gp_Dir_4(0, 0, 1))
          )
        );
        const c = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, 5, 20)).Shape();
        scope.track(c);
        tools.push(c);
      }
      const res = batchBooleanShapes(oc, base, tools, 'CUT', true, scope);
      scope.track(res.shape);

      const payload = tesselateShape(oc, res.shape, 'ranges-test', { quality: 'QUALITY' });
      expect(payload.faceRanges).toBeDefined();
      expect(payload.edgeRanges).toBeDefined();

      const fRanges = payload.faceRanges!;
      const eRanges = payload.edgeRanges!;
      expect(fRanges.length).toBeGreaterThanOrEqual(9); // 6 外面 + 3 圓孔內壁
      expect(eRanges.length).toBeGreaterThanOrEqual(18);

      // 驗證 faceRanges 嚴格連續無間隙且 1:1 等價於 faceIdMap
      let expectedFirst = 0;
      for (const r of fRanges) {
        expect(r.first).toBe(expectedFirst);
        expect(r.count).toBeGreaterThan(0);
        expectedFirst += r.count;
      }
      expect(expectedFirst).toBe(payload.faceIdMap.length);

      for (let t = 0; t < payload.faceIdMap.length; t++) {
        const hit = findSubShapeRangeByPrimitive(fRanges, t);
        expect(hit).not.toBeNull();
        expect(hit!.id).toBe(payload.faceIdMap[t]);
      }
      expect(findSubShapeRangeByPrimitive(fRanges, -1)).toBeNull();
      expect(findSubShapeRangeByPrimitive(fRanges, payload.faceIdMap.length)).toBeNull();

      // 驗證 edgeRanges 嚴格連續無間隙且 1:1 等價於 edgeIdMap
      let expectedEdgeFirst = 0;
      for (const r of eRanges) {
        expect(r.first).toBe(expectedEdgeFirst);
        expect(r.count).toBeGreaterThan(0);
        expectedEdgeFirst += r.count;
      }
      expect(expectedEdgeFirst).toBe(payload.edgeIdMap.length);

      for (let s = 0; s < payload.edgeIdMap.length; s++) {
        const hit = findSubShapeRangeByPrimitive(eRanges, s);
        expect(hit).not.toBeNull();
        expect(hit!.id).toBe(payload.edgeIdMap[s]);
      }
      expect(findSubShapeRangeByPrimitive(eRanges, -1)).toBeNull();
      expect(findSubShapeRangeByPrimitive(eRanges, payload.edgeIdMap.length)).toBeNull();
    } finally {
      scope.dispose();
    }
  });

  it('Q4：單次批次多工具布林 + SetNonDestructive(true) 增量網格複用 + 多實體無損隔離', () => {
    const scope = new OCCTScope();
    try {
      // 4A. 120x50x20 基座先網格化，再單次批次切除 6 貫穿圓孔 (R=4)
      const base = scope.track(new oc.BRepPrimAPI_MakeBox_1(120, 50, 20)).Shape();
      scope.track(base);
      scope.track(new oc.BRepMesh_IncrementalMesh_2(base, 0.1, false, 0.35, false));

      const holeTools: TopoDS_Shape[] = [];
      for (let i = 0; i < 6; i++) {
        const ax2 = scope.track(
          new oc.gp_Ax2_3(
            scope.track(new oc.gp_Pnt_3(15 + i * 18, 25, -2)),
            scope.track(new oc.gp_Dir_4(0, 0, 1))
          )
        );
        const cyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, 4, 24)).Shape();
        scope.track(cyl);
        holeTools.push(cyl);
      }

      const cutBatch = batchBooleanShapes(oc, base, holeTools, 'CUT', false, scope, {
        nonDestructive: true,
        useBatch: true,
      });
      scope.track(cutBatch.shape);

      expect(cutBatch.usedBatchPath).toBe(true);
      expect(cutBatch.fellBackFromBatch).toBe(false);
      expect(isShapeValid(oc, cutBatch.shape, scope)).toBe(true);
      expect(extractSolidsFromShape(oc, cutBatch.shape, scope)).toHaveLength(1);

      const expectedCutVol = 120 * 50 * 20 - 6 * Math.PI * 16 * 20;
      const actualCutVol = measureVolume(oc, cutBatch.shape, scope);
      expect(Math.abs(actualCutVol - expectedCutVol) / expectedCutVol).toBeLessThan(1e-4);

      // 非破壞性驗證：上游 base 仍完整保有 6/6 面網格，且結果未改動之 4 個側面天然複用既有網格
      const baseTri = countFacesAndTriangulated(oc, base, scope);
      expect(baseTri.totalFaces).toBe(6);
      expect(baseTri.triangulatedFaces).toBe(6);

      const resPreMeshTri = countFacesAndTriangulated(oc, cutBatch.shape, scope);
      expect(resPreMeshTri.triangulatedFaces).toBeGreaterThanOrEqual(4);

      // 4B. 單次批次聯集 4 顆凸台 (12x20x10)
      const bossTools: TopoDS_Shape[] = [];
      for (let i = 0; i < 4; i++) {
        const b = scope
          .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(10 + i * 26, 15, 20)), 12, 20, 10))
          .Shape();
        scope.track(b);
        bossTools.push(b);
      }
      const fuseBatch = batchBooleanShapes(oc, base, bossTools, 'FUSE', true, scope, {
        nonDestructive: true,
        useBatch: true,
      });
      scope.track(fuseBatch.shape);
      expect(fuseBatch.usedBatchPath).toBe(true);
      expect(isShapeValid(oc, fuseBatch.shape, scope)).toBe(true);
      const expectedFuseVol = 120 * 50 * 20 + 4 * 12 * 20 * 10;
      expect(Math.abs(measureVolume(oc, fuseBatch.shape, scope) - expectedFuseVol)).toBeLessThan(1e-2);

      // 4C. 多實體獨立性：Body A (40³ at [0..40]) + Body B (30³ at [100..130])，僅切 Body A 中心圓孔
      const bodyA = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 40)).Shape();
      scope.track(bodyA);
      const bodyB = scope
        .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(100, 0, 0)), 30, 30, 30))
        .Shape();
      scope.track(bodyB);

      const builder = scope.track(new oc.BRep_Builder_1());
      const compound = scope.track(new oc.TopoDS_Compound_1());
      builder.MakeCompound(compound);
      builder.Add(compound, bodyA);
      builder.Add(compound, bodyB);

      const toolOnA = scope
        .track(
          new oc.BRepPrimAPI_MakeCylinder_3!(
            scope.track(
              new oc.gp_Ax2_3(scope.track(new oc.gp_Pnt_3(20, 20, -2)), scope.track(new oc.gp_Dir_4(0, 0, 1)))
            ),
            8,
            44
          )
        )
        .Shape();
      scope.track(toolOnA);

      const multiCut = batchBooleanShapes(oc, compound, [toolOnA], 'CUT', true, scope);
      scope.track(multiCut.shape);
      const outSolids = extractSolidsFromShape(oc, multiCut.shape, scope);
      expect(outSolids).toHaveLength(2);

      const solidMetrics = outSolids
        .map((s) => ({
          vol: measureVolume(oc, s, scope),
          faces: countFacesAndTriangulated(oc, s, scope).totalFaces,
        }))
        .sort((a, b) => a.vol - b.vol);

      // 較小實體為未受影響之 Body B：體積精確 27000 mm³、面數精確 6
      expect(Math.abs(solidMetrics[0].vol - 27000)).toBeLessThan(1e-6);
      expect(solidMetrics[0].faces).toBe(6);
      // 較大實體為已開孔之 Body A：體積精確 64000 - π*64*40
      const expectedBodyAVol = 64000 - Math.PI * 64 * 40;
      expect(Math.abs(solidMetrics[1].vol - expectedBodyAVol) / expectedBodyAVol).toBeLessThan(1e-4);
    } finally {
      scope.dispose();
    }
  });

  it('Q5：受保護 BOPAlgo_Glue 前置檢核＋實質穿透誤用自動安全回退', () => {
    const scope = new OCCTScope();
    try {
      // 5A. 合法共面貼合：下盒 [0..30]x[0..30]x[0..20] 與上盒 [5..25]x[5..25]x[20..35] 僅於 z=20 貼合
      const lowerBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(30, 30, 20)).Shape();
      scope.track(lowerBox);
      const touchingTopBox = scope
        .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(5, 5, 20)), 20, 20, 15))
        .Shape();
      scope.track(touchingTopBox);

      const preSafe = checkGluePrecondition(oc, lowerBox, [touchingTopBox], 'SHIFT', scope);
      expect(preSafe.safeToGlue).toBe(true);
      expect(preSafe.effectiveMode).toBe('SHIFT');
      expect(preSafe.reason).toBe('ALLOWED_SURFACE_CONTACT');

      const gluedFuse = batchBooleanShapes(oc, lowerBox, [touchingTopBox], 'FUSE', true, scope, {
        glueMode: 'SHIFT',
        guardGlue: true,
      });
      scope.track(gluedFuse.shape);
      expect(isShapeValid(oc, gluedFuse.shape, scope)).toBe(true);
      expect(Math.abs(measureVolume(oc, gluedFuse.shape, scope) - (30 * 30 * 20 + 20 * 20 * 15))).toBeLessThan(1e-2);

      // 5B. 危險穿透誤用：第二盒 [15..45]x[0..30]x[0..20] 與下盒有 15x30x20 = 9000 mm³ 實質重疊
      const overlappingBox = scope
        .track(new oc.BRepPrimAPI_MakeBox_2(scope.track(new oc.gp_Pnt_3(15, 0, 0)), 30, 30, 20))
        .Shape();
      scope.track(overlappingBox);

      const preUnsafe = checkGluePrecondition(oc, lowerBox, [overlappingBox], 'FULL', scope);
      expect(preUnsafe.safeToGlue).toBe(false);
      expect(preUnsafe.effectiveMode).toBe('OFF');
      expect(preUnsafe.reason).toBe('REJECTED_INTERIOR_OVERLAP');
      expect(preUnsafe.overlapDepthMm).toBeCloseTo(15, 2);

      const guardedFuse = batchBooleanShapes(oc, lowerBox, [overlappingBox], 'FUSE', true, scope, {
        glueMode: 'FULL',
        guardGlue: true,
      });
      scope.track(guardedFuse.shape);
      expect(guardedFuse.glueApplied).toBe('OFF');
      expect(isShapeValid(oc, guardedFuse.shape, scope)).toBe(true);
      // 精確聯集體積 = 45 * 30 * 20 = 27000 mm³（絕不重複疊加或破體）
      expect(Math.abs(measureVolume(oc, guardedFuse.shape, scope) - 27000)).toBeLessThan(1e-2);
    } finally {
      scope.dispose();
    }
  });

  it('Q6：cleanShapeTriangulation 共享 TShape 安全防呆＋連續 50 輪 WASM Heap 零增長壓測', async () => {
    const freshOc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 6A. 共享 TShape 防護驗證
      const base = scope.track(new freshOc.BRepPrimAPI_MakeBox_1(60, 40, 20)).Shape();
      scope.track(base);
      scope.track(new freshOc.BRepMesh_IncrementalMesh_2(base, 0.1, false, 0.35, false));

      const hole = scope
        .track(
          new freshOc.BRepPrimAPI_MakeCylinder_3!(
            scope.track(
              new freshOc.gp_Ax2_3(
                scope.track(new freshOc.gp_Pnt_3(30, 20, -2)),
                scope.track(new freshOc.gp_Dir_4(0, 0, 1))
              )
            ),
            6,
            24
          )
        )
        .Shape();
      scope.track(hole);

      const cutRes = batchBooleanShapes(freshOc, base, [hole], 'CUT', false, scope, {
        nonDestructive: true,
      });
      scope.track(cutRes.shape);
      scope.track(new freshOc.BRepMesh_IncrementalMesh_2(cutRes.shape, 0.1, false, 0.35, false));

      // base 與活躍 cutRes 共享 4 個側面 TShape -> 必須安全略過清理，不可誤刪 cutRes 網格
      const blockedClean = cleanShapeTriangulation(freshOc, base, [cutRes.shape], scope);
      expect(blockedClean.cleaned).toBe(false);
      expect(blockedClean.skippedReason).toBe('SHARED_TSHAPE_WITH_PROTECTED');
      const activeAfterBlocked = countFacesAndTriangulated(freshOc, cutRes.shape, scope);
      expect(activeAfterBlocked.triangulatedFaces).toBe(activeAfterBlocked.totalFaces);

      // 獨立深拷貝無共享 TShape -> 應成功清理全數三角網格
      const orphanCopy = scope.track(new freshOc.BRepBuilderAPI_Copy_2!(base, true, true)).Shape();
      scope.track(orphanCopy);
      scope.track(new freshOc.BRepMesh_IncrementalMesh_2(orphanCopy, 0.1, false, 0.35, false));
      expect(countFacesAndTriangulated(freshOc, orphanCopy, scope).triangulatedFaces).toBe(6);

      const okClean = cleanShapeTriangulation(freshOc, orphanCopy, [cutRes.shape], scope);
      expect(okClean.cleaned).toBe(true);
      expect(countFacesAndTriangulated(freshOc, orphanCopy, scope).triangulatedFaces).toBe(0);
    } finally {
      scope.dispose();
    }

    // 6B. 連續 50 輪「批次多孔布林 + 交替畫質自適應細分 + 網格清理」WASM Heap 零增長壓測
    let heapAfterWarmup = 0;
    let heapAtEnd = 0;
    for (let round = 1; round <= 50; round++) {
      const iterScope = new OCCTScope();
      try {
        const b = iterScope.track(new freshOc.BRepPrimAPI_MakeBox_1(80, 30, 15)).Shape();
        iterScope.track(b);
        const h1 = iterScope
          .track(
            new freshOc.BRepPrimAPI_MakeCylinder_3!(
              iterScope.track(
                new freshOc.gp_Ax2_3(
                  iterScope.track(new freshOc.gp_Pnt_3(20, 15, -2)),
                  iterScope.track(new freshOc.gp_Dir_4(0, 0, 1))
                )
              ),
              4,
              19
            )
          )
          .Shape();
        iterScope.track(h1);
        const h2 = iterScope
          .track(
            new freshOc.BRepPrimAPI_MakeCylinder_3!(
              iterScope.track(
                new freshOc.gp_Ax2_3(
                  iterScope.track(new freshOc.gp_Pnt_3(60, 15, -2)),
                  iterScope.track(new freshOc.gp_Dir_4(0, 0, 1))
                )
              ),
              4,
              19
            )
          )
          .Shape();
        iterScope.track(h2);

        const res = batchBooleanShapes(freshOc, b, [h1, h2], 'CUT', true, iterScope);
        iterScope.track(res.shape);
        const quality = round % 2 === 0 ? 'QUALITY' : 'PREVIEW';
        const mesh = tesselateShape(freshOc, res.shape, `stress-${round}`, { quality });
        expect(mesh.faceRanges && mesh.faceRanges.length).toBeGreaterThanOrEqual(8);
        cleanShapeTriangulation(freshOc, res.shape, [], iterScope);
      } finally {
        iterScope.dispose();
      }

      const curHeap = (freshOc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
      if (round === 10) {
        heapAfterWarmup = curHeap;
      }
      if (round === 50) {
        heapAtEnd = curHeap;
      }
    }

    expect(heapAfterWarmup).toBeGreaterThan(0);
    expect(heapAtEnd - heapAfterWarmup).toBe(0);
  }, 60000);
});
```