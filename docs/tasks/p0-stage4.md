# P0 Stage 4 設計圖：掃出曲面（Swept Surface）四路徑核心、RMF 雙重反射框架與雙引導線非等向縮放

> **階段目標**：在不更動 UI、Three.js 視埠、`cad.worker.ts`、`worker-rpc.ts`、`DAGEngine.ts` 與 `tesselate.ts` 的前提下，於 CAD Worker 核心層建立工業級 **掃出曲面（`SURFACE_SWEEP`）** 最小閉環：
> 1. 契約層平行擴充 `SurfaceSweepFeature`（`'SURFACE_SWEEP'`），納入 `SurfaceBodyFeature`、`FeatureNode` 與 `isSurfaceFeature()`，讓既定 `DAGEngine.ts` 與 `tesselate.ts` 自動輸出 `bodyKind: 'SURFACE'`（絕不覆寫 `body.tipFeatureId`），並可直接被下游 `SURFACE_EXTEND`、`SURFACE_TRIM`、`SURFACE_SEW`、`SURFACE_THICKEN` 與 `SPLIT_BODY` 無縫銜接與自動隱藏（`consumedSurfaceIds`）；
> 2. 新增掃出曲面核心引擎 `src/workers/cad/operations/makeSurfaceSweep.ts`：
>    - 內建零 `any` 之執行期綁定能力偵測 `resolveSurfaceSweepRuntimeApis(oc)`，絕不觸碰任何未綁定 WASM 類別或方法；
>    - 嚴格實作 **四路徑自動分流器**：
>      - **路徑 1（`PIPE_SHELL_NATIVE`）**：單開放/封閉輪廓、無扭轉/縮放/導引線、G1 平滑脊線時直通 `BRepOffsetAPI_MakePipeShell`（**嚴禁呼叫 `MakeSolid()`**），支援 `STANDARD`、`FRENET`、`FIXED`、`BINORMAL`、`DISCRETE`、`AUXILIARY_SPINE`；
>      - **路徑 2（`SURFACE_SUPPORT`）**：指定支撐曲面 `supportFaceRef` 時，沿脊線取樣並透過 `BRepAdaptor_Surface_2.D1` 提取精確 Darboux 曲面法向合成輔助脊線（或於 `SetMode_4` 不可用/失效時自動降級為 `SetMode_5` 輔助脊線法），避免對單一 `TopoDS_Face` 依賴脆弱 PCurve；
>      - **路徑 3（`SINGLE_GUIDE_NATIVE`）**：單引導線時優先嘗試 `SetMode_5(guideWire, curvilinearEquivalence, contactMode)`（於執行期偵測 `BRepFill_Contact` / `BRepFill_ContactOnBorder` 是否存在，缺失時無縫降級至路徑 4）；
>      - **路徑 4（`RMF_THRU_SECTIONS`）**：凡含 **扭轉角 `twistAngleDeg`、線性/二次縮放 `scalingMode`、`RMF_CUSTOM` 雙重反射防翻轉框架、閉合脊線 Holonomy 均勻補償、雙引導線非等向單軸拉寬（`DUAL_GUIDE_ANISOTROPIC`）、多截面沿脊線放樣或強制 `G0` 折角強化**，一律繞開 WASM 缺失的 `SetLaw`/`Law_Function`/`gp_GTrsf`，改以純 TS **Double-Reflection RMF + 四步 `gp_Trsf_1` 剛體鏈 + 保底牛頓二分求交 + 2-Rail 非等向點重建 B-Spline Wire + `BRepOffsetAPI_ThruSections(false, false, tol)`（`CheckCompatibility(false)` + `SetMaxDegree(5)`）** 合成零厚度開殼曲面；
>    - 內建 **G0 尖角強化引擎（策略 A 脊線微圓角 `GC_MakeArcOfCircle_4` + 策略 B 分段掃出 + `BRepLib.ExtendFace` + `BRepAlgoAPI_Splitter_1` 精確斜接）**、**掃出前曲率自交預檢（$1 - \kappa \cdot d_{\text{in}} \le 0.05$ 攔截）**、**非流形分岔脊線拓撲守衛**、**掃出後非鄰接面 `BRepAlgoAPI_Section_3` 自交偵測** 與 **`BRepBuilderAPI_Sewing` 法向統一 + `ShapeFix_Shape_2` 修復管線**；
> 3. 接通 `dagFeatureExecutor.ts`（`case 'SURFACE_SWEEP'` + `executeSurfaceFeatureShape` 多型態輪廓/脊線/支撐面/引導線解析與 TNP 修復）與 `dagFingerprint.ts`（補齊 `'SURFACE_SWEEP'` 上游依賴圖與完整欄位指紋，讓增量快取與局部失效開箱即用）；
> 4. 以真實 OpenCASCADE WASM 無頭數學考卷驗收（`npm run test:occt -- src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts`）。
>
> **後續階段規劃（本關嚴禁越界修改）**：
> - **Stage 4B（Worker 預覽與網格安全）**：`cad.worker.ts` 串接 `previewMode: true` 粗採樣（12–16 站）與 `150ms` 防抖黃色預覽、`worker-rpc.ts` 擴充 `DAGRepairedFeatureUpdate` 以回傳引導線/輪廓邊 TNP 修復結果，以及 `tesselate.ts` 全面核實 `BRepMesh_IncrementalMesh_2(..., inParallel = false)` 避免 Emscripten pthreads 陷阱。
> - **Stage 4C（前端 UI 與雙面法向視覺化）**：`SurfaceRibbon.tsx` 新增「掃出曲面」指令按鈕、新增 `SurfaceSweepPropertyManager.tsx`（輪廓/脊線/引導線/支撐面選取槽、RMF 與扭轉/縮放控制、即時自交與品質警告徽章），以及 Three.js 視埠開殼曲面 `THREE.DoubleSide` 正反面微染色渲染。

---

## 一、 填空題介面（TypeScript 型別與函式簽章）

> 嚴格模式（**零 `any`**），所有 OCCT 呼叫僅限 `src/types/occ.ts` 既定 WASM 綁定。
> **嚴禁呼叫**以下未綁定或高風險 API：
> - `BRepOffsetAPI_MakePipeShell.MakeSolid`（**本特徵為開殼曲面，絕對禁止呼叫！**）
> - `BRepOffsetAPI_MakePipeShell.SetLaw` / `Law_Function` / `Law_Linear` / `Law_S`
> - `BRepOffsetAPI_MakePipeShell.Add_2`（雙參數 `Profile, Location`） / `Simulate` / `GetStatus` / `SetMaxDegree`
> - `GeomFill_Pipe` / `GeomAPI_IntCS` / `gp_GTrsf` / `BRepBuilderAPI_GTransform`
> - `gp_Trsf.SetDisplacement` / `gp_Trsf.SetTransformation`
> - `BOPAlgo_CheckerSI` / `ShapeFix_Shell` / `BRepTools_WireExplorer` / `BRepBuilderAPI_MakeWire.Add(TopTools_ListOfShape)`
> - `BRepMesh_IncrementalMesh_2` 的 `inParallel = true`（若在掃出流程需任何網格操作，強制 `inParallel = false`）

### 1.1 契約層型別（修改 `src/types/features.ts`）

在 `FeatureType` 聯集加入 `'SURFACE_SWEEP'`，並新增以下型別定義：

```ts
export type SurfaceSweepOrientationMode =
  | 'STANDARD'        // Corrected Frenet (SetMode_1(false))
  | 'FRENET'          // 經典 Frenet-Serret (SetMode_1(true))
  | 'FIXED'           // 常數平行平移 (SetMode_2(ax2))
  | 'BINORMAL'        // 固定副法線方向 (SetMode_3(dir))
  | 'SURFACE_SUPPORT' // 沿支撐曲面法向（Darboux Frame，SetMode_4 或純 TS 合成輔助脊線）
  | 'DISCRETE'        // 離散折線防扭轉 (SetDiscreteMode)
  | 'AUXILIARY_SPINE' // 輔助脊線鎖定方向 (SetMode_5)
  | 'RMF_CUSTOM';     // 純 TS Double-Reflection RMF 防反曲點翻轉 + 閉環 Holonomy 補償

export type SurfaceSweepGuideContactMode =
  | 'NO_CONTACT'        // 僅控制朝向，不強制縮放（BRepFill_NoContact）
  | 'CONTACT'           // 輪廓接觸引導線（單線等向縮放 / 雙線非等向拉寬）
  | 'CONTACT_ON_BORDER';// 輪廓邊界端點鎖定於引導線（BRepFill_ContactOnBorder）

export type SurfaceSweepScalingMode =
  | 'NONE'                   // 等截面掃出
  | 'LINEAR_UNIFORM'         // 沿弧長歸一化 s ∈ [0, 1] 等向線性縮放 1 -> endScaleFactor
  | 'QUADRATIC_UNIFORM'      // 沿弧長二次平滑縮放 1 + (endScaleFactor - 1) * (3s^2 - 2s^3)
  | 'GUIDE_UNIFORM'          // 單引導線距離比例等向縮放
  | 'DUAL_GUIDE_ANISOTROPIC';// 雙引導線：僅沿兩導引線弦向拉寬，垂直拱高嚴格不變

export interface SurfaceSweepProfileRef {
  refType: 'SKETCH' | 'EDGE_CHAIN' | 'DATUM_POINT';
  sketchId?: string;              // refType === 'SKETCH'（支援開放折線/單弧或封閉迴路）
  edgeRefs?: TopoSubShapeRef[];   // refType === 'EDGE_CHAIN'（1..N 條連續 3D 邊線）
  datumPointId?: string;          // refType === 'DATUM_POINT'（僅可用於多截面首尾收斂尖點）
  stationRatio?: number;          // 多截面模式指定沿脊線歸一化弧長位置 s ∈ [0, 1]，省略時均勻分佈
}

export interface SurfaceSweepGuideRef {
  refType: 'SKETCH' | 'EDGE_CHAIN' | 'CURVE_FEATURE';
  sketchId?: string;              // 2D 草圖作為引導線
  edgeRefs?: TopoSubShapeRef[];   // 3D 拓撲邊線鏈作為引導線
  curveFeatureId?: string;        // 既有 3D 基準曲線特徵 ID（HELIX / PROJECTED_CURVE）
}

export interface SurfaceSweepFeature extends BaseFeatureNode {
  type: 'SURFACE_SWEEP';

  // --- 截面輪廓（單輪廓開放/封閉皆可；多輪廓依序沿脊線放樣掃出） ---
  profileSketchId?: string;               // 快捷單輪廓 2D 草圖 ID（與 profiles 擇一提供）
  profileEdgeRefs?: TopoSubShapeRef[];    // 快捷單輪廓 3D 邊線鏈
  profiles?: SurfaceSweepProfileRef[];    // 多輪廓序列（優先度高於快捷單輪廓欄位）

  // --- 主脊線（Spine，擇一提供，嚴禁分岔拓撲） ---
  pathSketchId?: string;                  // 2D 路徑草圖 ID
  pathEdgeRefs?: TopoSubShapeRef[];       // 3D 實體或曲面邊線鏈
  pathHelixId?: string;                   // 3D 螺旋曲線特徵 ID (HELIX)
  pathCurveFeatureId?: string;            // 通用 3D 參考曲線特徵 ID（例如 PROJECTED_CURVE）

  // --- 方向與框架控制 ---
  orientationMode: SurfaceSweepOrientationMode; // 預設 'STANDARD'（扭轉/縮放/雙導引時自動切入 RMF）
  binormalVector?: Vector3D;              // orientationMode === 'BINORMAL' 時之常數副法線向量
  supportFaceRef?: TopoSubShapeRef;       // orientationMode === 'SURFACE_SUPPORT' 時之支撐面（支援 TNP 修復）
  auxiliarySpineFeatureId?: string;       // orientationMode === 'AUXILIARY_SPINE' 時之輔助脊線特徵 ID

  // --- 引導線（0 條 = 無導引；1 條 = 單導引；2 條 = 雙導引非等向/等向縮放） ---
  guideCurveRefs?: SurfaceSweepGuideRef[];
  guideContactMode?: SurfaceSweepGuideContactMode; // 預設 'CONTACT'
  guideCurvilinearEquivalence?: boolean;  // true = 弧長參數化對應；false = 正交法平面即時求交（預設 false）

  // --- 扭轉、縮放與對齊 ---
  twistAngleDeg?: number;                 // 沿脊線總扭轉角（度，預設 0；> 1440° 或 > 4 圈自動分段縫合）
  scalingMode?: SurfaceSweepScalingMode;  // 預設 'NONE'
  endScaleFactor?: number;                // LINEAR_UNIFORM / QUADRATIC_UNIFORM 之終點倍率（嚴格 > 0.01，預設 1.0）
  autoAlignProfile?: boolean;             // true 時自動將未接觸脊線起點之輪廓剛體對齊至脊線起點框架（預設 true）

  // --- G0 尖角轉折與平滑 ---
  transitionMode?: SweepTransitionMode;   // 'TRANSFORMED' | 'RIGHT_CORNER' | 'ROUND_CORNER'（預設 'TRANSFORMED'）
  cornerFilletRadius?: number;            // transitionMode === 'ROUND_CORNER' 且為 G0 折角時之脊線微圓角半徑 (mm)
  forceApproxC1?: boolean;                // 傳入 MakePipeShell.SetForceApproxC1（預設 true，提升 G1 接縫平滑度）
  preserveTangency?: boolean;             // 啟用 Sewing 與 UnifySameDomain 清理共面冗餘邊（預設 true）
  flipNormal?: boolean;                   // 翻轉最終開殼曲面朝向（呼叫 shape.Reversed()，預設 false）

  // --- 幾何容差與防呆控制 ---
  tolerance?: number;                     // 縫合與近似容差（預設 1e-4 mm，夾制於 [1e-6, 1e-2]）
  stationCount?: number;                  // RMF / ThruSections 強制取樣站數覆寫（預設依曲率與扭轉自適應，[8, 128]）
  enableCurvatureCheck?: boolean;         // 掃出前內凹半徑自交預檢（預設 true）
  enableSelfIntersectionCheck?: boolean;  // 掃出後非鄰接面交線偵測（預設 true，預覽模式自動關閉）
}
```

並更新 `SurfaceBodyFeature`、`FeatureNode` 聯集與 `isSurfaceFeature` 守衛（由於 `isSolidFeature(feat)` 內部已判斷 `!isSurfaceFeature(feat)`，此處改完後 `DAGEngine.ts` 無需修改一行即可自動分流）：

```ts
export type SurfaceBodyFeature =
  | SurfaceExtrudeFeature
  | SurfaceRevolveFeature
  | SurfaceSweepFeature
  | SurfaceFillFeature
  | SurfaceGeomFillFeature
  | SurfaceOffsetFeature
  | SurfaceExtendFeature
  | SurfaceTrimFeature
  | SurfaceSewFeature;

export type FeatureNode =
  // ...保留所有既有成員
  | SurfaceSweepFeature;

export function isSurfaceFeature(feat: FeatureNode): feat is SurfaceBodyFeature {
  return (
    feat.type === 'SURFACE_EXTRUDE' ||
    feat.type === 'SURFACE_REVOLVE' ||
    feat.type === 'SURFACE_SWEEP' ||
    feat.type === 'SURFACE_FILL' ||
    feat.type === 'SURFACE_GEOMFILL' ||
    feat.type === 'SURFACE_OFFSET' ||
    feat.type === 'SURFACE_EXTEND' ||
    feat.type === 'SURFACE_TRIM' ||
    feat.type === 'SURFACE_SEW'
  );
}
```

---

### 1.2 掃出曲面幾何核心介面（新增 `src/workers/cad/operations/makeSurfaceSweep.ts`）

```ts
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Wire,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Vertex,
  gp_Trsf_1,
  BRepFill_TypeOfContact,
  BRepOffsetAPI_MakePipeShell,
} from '../../../types/occ';
import type { Vector3D } from '../../../types/math';
import type {
  SurfaceSweepOrientationMode,
  SurfaceSweepGuideContactMode,
  SurfaceSweepScalingMode,
  SweepTransitionMode,
} from '../../../types/features';
import type { OCCTScope } from '../OCCTScope';

/** 四路徑自動分流器最終採用的演算法標籤 */
export type SurfaceSweepDispatchedPath =
  | 'PIPE_SHELL_NATIVE'
  | 'SURFACE_SUPPORT'
  | 'SINGLE_GUIDE_NATIVE'
  | 'CORNER_ENHANCED'
  | 'RMF_THRU_SECTIONS';

/** 執行期 WASM 綁定能力探針（嚴禁 any） */
export interface SurfaceSweepRuntimeApis {
  hasSetMode4: boolean;
  hasSetDiscreteMode: boolean;
  hasSetForceApproxC1: boolean;
  hasSetTolerance: boolean;
  hasContactEnum: boolean;
  hasContactOnBorderEnum: boolean;
  hasSewing: boolean;
  hasShapeFix: boolean;
  hasUnifySameDomain: boolean;
  hasSection3: boolean;
  hasSplitter1: boolean;
  hasCopy2: boolean;
  hasExtremaDist: boolean;
  hasAdaptorSurfaceD1: boolean;
  hasAdaptorCurveD1: boolean;
}

/** 離散脊線採樣站之 3D 局部正交座標系（右手系：t × r = s） */
export interface SweepFrame {
  s: number;        // 歸一化弧長參數 ∈ [0, 1]
  arcLength: number;// 實際累積弧長 (mm)
  u: number;        // 對應脊線組合曲線參數
  origin: Vector3D; // 脊線點 P(s)
  tangent: Vector3D;// 單位切線 T(s)
  normal: Vector3D; // 單位參考法向量 R(s)（垂直於 T）
  binormal: Vector3D;// 單位副法向量 S(s) = T(s) × R(s)
  curvature: number;// 該站估算曲率 κ (1/mm)
}

/** 脊線連續性與拓撲解析結果 */
export interface SpineTopologyAnalysis {
  orderedEdges: TopoDS_Edge[];
  wire: TopoDS_Wire;
  totalLength: number;
  isClosed: boolean;
  isClosedG1: boolean;
  sharpCornerIndices: number[]; // 鄰邊切線夾角 > 2° 之頂點索引（於 orderedEdges[i] 末端）
  sharpCornerAnglesRad: number[];
}

/** Double-Reflection RMF 計算結果 */
export interface RMFSequenceResult {
  frames: SweepFrame[];
  holonomyAngleRad: number;     // 閉環首尾未補償前之總和樂扭角（開放曲線為 0）
  compensatedClosed: boolean;   // 是否已套用均勻弧長 Holonomy 補償
}

/** 曲率自交預檢報告 */
export interface SweepCurvatureCheckResult {
  safe: boolean;
  minRadiusOfCurvature: number; // 脊線最小曲率半徑 R_min = 1 / κ_max (mm)
  maxInwardProfileOffset: number;// 輪廓朝曲率中心側最大突出距離 d_in (mm)
  minJacobianRatio: number;     // min(1 - κ * d_in)，≤ 0.05 判定必然自交
  offendingStationIndex: number;
  message?: string;
}

/** 掃出後開殼幾何品質報告 */
export interface SurfaceSweepQualityReport {
  isValid: boolean;
  solidCount: number;           // 必須嚴格為 0
  faceCount: number;
  freeEdgeCount: number;        // 開放邊界總邊數
  totalArea: number;
  selfIntersectionDetected: boolean;
  warnings: string[];
}

/** 單一輪廓輸入（已由 dagFeatureExecutor 轉換為 OCCT 拓撲） */
export interface SurfaceSweepProfileInput {
  wire?: TopoDS_Wire;           // 開放或封閉輪廓 Wire（不可與 vertex 同時缺失）
  vertex?: TopoDS_Vertex;       // 多截面首尾收斂尖點（僅允許首站或末站）
  isClosed: boolean;
  stationRatio?: number;        // 多截面位置 s ∈ [0, 1]
  planeOrigin?: Vector3D;       // 若來源為 2D 草圖，記錄其草圖原點與座標軸以供 autoAlignProfile
  planeXDir?: Vector3D;
  planeYDir?: Vector3D;
  planeNormal?: Vector3D;
}

/** 核心執行參數 */
export interface SurfaceSweepOptions {
  profiles: SurfaceSweepProfileInput[]; // 至少 1 個輪廓
  spineWire?: TopoDS_Wire;              // 已串接之脊線 Wire（與 spineEdges 擇一）
  spineEdges?: TopoDS_Edge[];           // 原始脊線邊陣列（將通過非分岔檢查與順序重建）
  orientationMode?: SurfaceSweepOrientationMode; // 預設 'STANDARD'
  binormalVector?: Vector3D;
  supportFace?: TopoDS_Face;            // SURFACE_SUPPORT 支撐面
  auxiliarySpineWire?: TopoDS_Wire;     // AUXILIARY_SPINE 輔助脊線
  guideWires?: TopoDS_Wire[];           // 0、1 或 2 條引導線 Wire
  guideContactMode?: SurfaceSweepGuideContactMode; // 預設 'CONTACT'
  guideCurvilinearEquivalence?: boolean;// 預設 false
  twistAngleDeg?: number;               // 預設 0
  scalingMode?: SurfaceSweepScalingMode;// 預設 'NONE'
  endScaleFactor?: number;              // 預設 1.0
  autoAlignProfile?: boolean;           // 預設 true
  transitionMode?: SweepTransitionMode; // 預設 'TRANSFORMED'
  cornerFilletRadius?: number;
  forceApproxC1?: boolean;              // 預設 true
  preserveTangency?: boolean;           // 預設 true
  flipNormal?: boolean;                 // 預設 false
  tolerance?: number;                   // 預設 1e-4
  stationCount?: number;                // 預設自動估算
  previewMode?: boolean;                // true = 互動預覽（低採樣 14 站、跳過自交與繁重 Unify）
  enableCurvatureCheck?: boolean;       // 預設 true
  enableSelfIntersectionCheck?: boolean;// 預設 !previewMode
}

/** 核心回傳結果（shape 已經由外部 scope.untrack 或獨立存活，呼叫端負責接管生命週期） */
export interface MakeSurfaceSweepResult {
  shape: TopoDS_Shape;                  // 嚴格為開殼 TopoDS_Shell / TopoDS_Face（solidCount === 0）
  dispatchedPath: SurfaceSweepDispatchedPath;
  stationCountUsed: number;
  holonomyAngleRad: number;
  quality: SurfaceSweepQualityReport;
}

// ============================================================================
// 匯出函式簽章（純演算法函式獨立匯出以供無頭數學考卷直接單元驗證）
// ============================================================================

/** 1. 偵測目前 WASM 模組可用的選用 API（零 any） */
export function resolveSurfaceSweepRuntimeApis(
  oc: OpenCascadeInstance
): SurfaceSweepRuntimeApis;

/**
 * 2. 將無序 3D 邊線集合驗證為單一連續無分岔脊線 Wire，並量測總長度、閉合性與所有 G0 折角。
 *    若存在頂點度數 > 2（T 型/Y 型分岔）或多個不連通分量，必須立即拋出繁體中文錯誤。
 */
export function orderEdgesIntoSingleSpine(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  tolerance: number,
  scope: OCCTScope
): SpineTopologyAnalysis;

/**
 * 3. 純 TS Double-Reflection RMF（Wang et al. 2008）計算引擎：
 *    - 對任意空間點列 P_0..P_N 與切線 T_0..T_N 計算無反曲點翻轉的連續正交框架；
 *    - 當 isClosedG1 === true 時，計算首尾和樂角 holonomyAngleRad 並按累積弧長均勻反向旋轉補償，
 *      確保首尾法向內積 R_0 · R_N > 0.999999。
 */
export function computeDoubleReflectionRMF(
  points: readonly Vector3D[],
  tangents: readonly Vector3D[],
  arcLengths: readonly number[],
  options?: {
    initialNormal?: Vector3D;
    isClosedG1?: boolean;
    curvatures?: readonly number[];
  }
): RMFSequenceResult;

/**
 * 4. 將 3×3 正交旋轉矩陣 R = [X_t, Y_t, Z_t] · [X_0, Y_0, Z_0]^T 穩健分解為軸角 (axis, angleRad)。
 *    完整處理 θ ≈ 0 與 θ ≈ π 奇異分支（從 (R + I)/2 最大對角元求取旋轉軸），杜絕 acos 溢位與 NaN。
 */
export function decomposeRotationMatrixToAxisAngle(
  srcFrame: { x: Vector3D; y: Vector3D; z: Vector3D },
  dstFrame: { x: Vector3D; y: Vector3D; z: Vector3D }
): { axis: Vector3D; angleRad: number };

/**
 * 5. 四步剛體鏈建構 gp_Trsf_1（嚴格避開未綁定的 gp_Trsf.SetDisplacement / SetTransformation）：
 *    T_total = T_toTarget · T_twist · T_scale · T_rot · T_toOrigin
 *    內部所有中間 gp_Trsf_1 / gp_Pnt / gp_Ax1 / gp_Vec 皆由傳入 scope 管理，
 *    回傳之 gp_Trsf_1 亦已註冊於 scope。
 */
export function buildFrameAlignmentTrsf(
  oc: OpenCascadeInstance,
  srcFrame: SweepFrame,
  dstFrame: SweepFrame,
  options: {
    scaleFactor?: number;
    twistAngleRad?: number;
  },
  scope: OCCTScope
): gp_Trsf_1;

/**
 * 6. 導引線與脊線站點法平面 π_i: (X - P_i) · T_i = 0 之保底牛頓－二分混合求交器：
 *    - 以分段線性掃描鎖定所有跨符號區間 [u_a, u_b]，挑選距離 P_i 最近之候選根；
 *    - 區間內以 1D 牛頓法迭代，若步長越界或 |g'| < 1e-10 立即退回二分法；
 *    - 收斂條件 |g(u)| < 1e-7 mm，失敗時退回局部最近點並標記 converged = false。
 */
export function intersectGuideCurveWithNormalPlane(
  oc: OpenCascadeInstance,
  guideWire: TopoDS_Wire,
  planeOrigin: Vector3D,
  planeNormal: Vector3D,
  scope: OCCTScope
): { point: Vector3D; distanceToOrigin: number; converged: boolean };

/**
 * 7. 雙引導線非等向單軸拉寬（2-Rail Anisotropic Section Rebuild）：
 *    將原輪廓離散點在源框架中分解為沿雙導引弦向座標 c ∈ [0, 1] 與垂直於弦向之拱高分量 h_perp，
 *    於目標站點僅將弦長 L_0 伸縮至 L_i = |G2_i - G1_i|，而 h_perp 嚴格維持原值不縮放，
 *    輸出目標站 3D 截面點列（繞開 WASM 缺失的 gp_GTrsf / BRepBuilderAPI_GTransform）。
 */
export function computeAnisotropicSectionPoints(
  baseProfilePoints: readonly Vector3D[],
  baseGuide1: Vector3D,
  baseGuide2: Vector3D,
  baseNormalHint: Vector3D,
  targetGuide1: Vector3D,
  targetGuide2: Vector3D,
  targetNormalHint: Vector3D
): Vector3D[];

/**
 * 8. 由 3D 空間點列建立 3 次（或低點數降階）C2 Clamped B-Spline Wire：
 *    強制使用 scope.trackTransient 管理 Geom_BSplineCurve_1 與 Handle_Geom_Curve_2，
 *    支援開放曲線與閉合迴路（首尾重疊判定）。
 */
export function buildBSplineWireFromPoints(
  oc: OpenCascadeInstance,
  points: readonly Vector3D[],
  isClosed: boolean,
  scope: OCCTScope
): TopoDS_Wire;

/**
 * 9. 掃出前內凹曲率自交預檢：
 *    計算各站輪廓頂點朝脊線曲率中心方向之最大投影距離 d_in，
 *    當 1 - κ_i * d_in <= 0.05 時判定必然產生局部捲曲自交並回傳詳細診斷。
 */
export function checkSweepCurvatureSafety(
  frames: readonly SweepFrame[],
  profilePointsInBaseFrame: readonly Vector3D[],
  baseFrame: SweepFrame
): SweepCurvatureCheckResult;

/**
 * 10. 掃出後品質與非鄰接面自交檢查：
 *     核實 solidCount === 0、BRepCheck_Analyzer.IsValid_2()，並可選針對非共享邊的成對 Face
 *     以 BRepAlgoAPI_Section_3 偵測是否產生非預期內部交線。
 */
export function inspectSurfaceSweepQuality(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  checkSelfIntersection: boolean,
  scope: OCCTScope
): SurfaceSweepQualityReport;

/**
 * 11. G0 尖角策略 A（ROUND_CORNER）：於每處折角依 cornerFilletRadius（自動夾制不超過相鄰邊長 45%）
 *     以 GC_MakeArcOfCircle_4 插入 C1 切線相切圓弧，將多段折線脊線平滑為單一 G1 Wire。
 */
export function buildCornerRoundedG1Spine(
  oc: OpenCascadeInstance,
  orderedEdges: readonly TopoDS_Edge[],
  filletRadius: number,
  scope: OCCTScope
): TopoDS_Wire;

/**
 * 12. G0 尖角策略 B（RIGHT_CORNER）：分段掃出後利用 BRepLib.ExtendFace 雙側微延伸，
 *     搭配 BRepAlgoAPI_Splitter_1 相互裁切並以距離脊線角點最近原則保留斜接翼片再縫合。
 */
export function buildMiteredSegmentedSurfaceSweep(
  oc: OpenCascadeInstance,
  orderedEdges: readonly TopoDS_Edge[],
  sweepSingleSegment: (edge: TopoDS_Edge, segScope: OCCTScope) => TopoDS_Shape,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Shape;

/**
 * 13. 多面縫合、法向一致性統一與拓撲修復（BRepBuilderAPI_Sewing + ShapeFix_Shape_2 + 可選 UnifySameDomain）。
 *     若 flipNormal === true，對最終開殼呼叫 shape.Reversed()。
 */
export function sewAndOrientSurfaceSweep(
  oc: OpenCascadeInstance,
  rawShape: TopoDS_Shape,
  options: {
    tolerance: number;
    preserveTangency: boolean;
    flipNormal: boolean;
  },
  scope: OCCTScope
): TopoDS_Shape;

/**
 * 14. 主入口：掃出曲面四路徑自動分流引擎（絕不呼叫 MakeSolid，輸出永遠為零厚度開殼曲面）。
 *     注意所有權契約：result.shape 已脫離函式內部 OCCTScope（untracked），
 *     呼叫端（如 executeSurfaceFeatureShape）須立即將其納入自身 scope 或 ShapeRegistry 管理。
 */
export function makeSurfaceSweep(
  oc: OpenCascadeInstance,
  options: SurfaceSweepOptions
): MakeSurfaceSweepResult;
```

---

### 1.3 DAG 執行器與指紋依賴圖接線契約（修改 `dagFeatureExecutor.ts` 與 `dagFingerprint.ts`）

1. **`src/workers/cad/dagFeatureExecutor.ts`**：
   - 在 `executeFeature` 的 `switch (feat.type)` 中，將 `case 'SURFACE_SWEEP':` 加入既有 `case 'SURFACE_EXTRUDE': ... case 'SURFACE_TRIM':` 群組（`executeSurfaceFeatureShape` -> `scope.untrack(shape)` -> `ctx.shapeRegistry.set(feat.id, shape)`）。
   - 在 `executeSurfaceFeatureShape(ctx, feat)` 補上 `if (feat.type === 'SURFACE_SWEEP')` 分支：
     - 解析 **輪廓**（優先讀 `feat.profiles`，否則退回 `feat.profileSketchId` / `feat.profileEdgeRefs`）：
       - `SKETCH`：先以 `makeWireFaces` 偵測是否為封閉迴路（取 `BRepTools.OuterWire`），否則呼叫 `buildSketchPathWire` 取得開放輪廓 Wire，同時帶入該草圖 `plane` 供 `autoAlignProfile` 使用；
       - `EDGE_CHAIN`：經 `resolveTopoSubShape` 解析每條邊線並串接；
       - `DATUM_POINT`：從 `ctx.evaluatedDatumPoints.get(ref.datumPointId)` 建出 `BRepBuilderAPI_MakeVertex`；
     - 解析 **脊線**：依序支援 `pathSketchId`（`buildSketchPathWire`）、`pathEdgeRefs`（`resolveTopoSubShape`）、`pathHelixId` / `pathCurveFeatureId`（從 `ctx.shapeRegistry` 取出並擷取連續邊或首條 Wire）；
     - 解析 **支撐面 `supportFaceRef`**（經 `resolveTopoSubShape`，若發生 TNP 修復則直接寫入既有 `DAGRepairedFeatureUpdate.supportFaceRef`，無需改動 `worker-rpc.ts`）；
     - 解析 **輔助脊線 `auxiliarySpineFeatureId`** 與 **引導線 `guideCurveRefs`**（0–2 條）；
     - 呼叫 `makeSurfaceSweep(oc, options)`，將返回的 `result.shape` 以 `scope.track(result.shape)` 交回外層（對齊既有 `makeSurfaceExtrude` 等函式與 `executeFeature` 中 `scope.untrack(shape)` 的統一所有權規約）。
2. **`src/workers/cad/dagFingerprint.ts`**：
   - `buildDependencyGraph` 新增 `case 'SURFACE_SWEEP':`：註冊所有輪廓草圖/邊線來源特徵/基準點、脊線草圖/邊線來源特徵/螺旋/曲線特徵、`supportFaceRef.sourceFeatureId`、`auxiliarySpineFeatureId` 以及每條 `guideCurveRefs` 的上游相依特徵 ID。
   - `computeFingerprint` 新增 `case 'SURFACE_SWEEP':`：雜湊 `SurfaceSweepFeature` 所有幾何、方向、引導線、扭轉、縮放、轉折與容差欄位（含上游草圖實體與約束雜湊），確保任一上游參數或草圖變更皆能精準觸發重算、未變更時 100% 命中快取。

---

## 二、 施工名單（嚴格限制修改範圍：4 個生產檔案）

本關僅允許新增或修改以下 **4 個生產檔案**（另加 1 個獨立無頭驗收測試檔）：

| 序號 | 檔案路徑 | 動作 | 職責摘要 |
| :---: | :--- | :---: | :--- |
| 1 | `src/types/features.ts` | 修改 | 新增 `'SURFACE_SWEEP'`、`SurfaceSweepFeature` 與相關列舉/參照型別；納入 `SurfaceBodyFeature`、`FeatureNode` 與 `isSurfaceFeature()`。 |
| 2 | `src/workers/cad/operations/makeSurfaceSweep.ts` | **新增** | 掃出曲面四路徑引擎、Double-Reflection RMF + Holonomy 補償、四步 `gp_Trsf_1` 鏈、保底牛頓二分求交、2-Rail 非等向重建、G0 尖角強化（策略 A/B）、曲率自交預檢、非鄰接面自交偵測與 Sewing 修復管線。 |
| 3 | `src/workers/cad/dagFeatureExecutor.ts` | 修改 | 在 `executeFeature` 與 `executeSurfaceFeatureShape` 掛接 `'SURFACE_SWEEP'`，解析多輪廓/開放與封閉草圖/脊線/支撐面/引導線並對接 `makeSurfaceSweep`。 |
| 4 | `src/workers/cad/dagFingerprint.ts` | 修改 | 補齊 `buildDependencyGraph` 與 `computeFingerprint` 之 `case 'SURFACE_SWEEP'`，使既定 `DAGEngine.ts` 無需改動即具備增量快取與下游連動能力。 |
| 考卷 | `src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts` | **新增（測試）** | 獨立無頭 OpenCASCADE WASM 6 題數學驗收考卷。 |

> **嚴禁修改清單**：`DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`src/ui/**`、`src/viewport/**`、`package.json`、`src/types/occ.ts`。

### 關鍵實作防呆檢查點（施工必讀）

1. **所有權與零洩漏鐵律（Pitfall 1）**：
   - `makeSurfaceSweep` 內部必須建立頂層 `const opScope = new OCCTScope()`；回傳前先對最終 `finalShape` 呼叫 `opScope.untrack(finalShape)`，並於 `finally` 釋放 `opScope.dispose()`。
   - RMF / `ThruSections` 的 **每一取樣站迴圈內部必須建立獨立內層 `const stationScope = new OCCTScope()`**，僅將傳給 `thruSections.AddWire(w)` 的 `TopoDS_Wire` 掛到外層 `opScope`（或保留在 `sectionWires` 清單於 `thruSections.Build()` 完成後統一釋放），防止每站產生的暫存 `gp_Pnt`、`gp_Trsf_1`、`TColgp_Array1OfPnt_2` 累積撐爆 WASM Heap。
   - 所有繼承自 `Standard_Transient` 的物件（`Geom_BSplineCurve_1`、`Handle_Geom_Curve_2`、`Handle_Message_ProgressIndicator_1`、`GC_MakeArcOfCircle_4` 產生的 `Handle_Geom_TrimmedCurve`）**必須透過 `scope.trackTransient(...)` 管理**，嚴禁傳給 `scope.track(...)`。
2. **絕不對開殼曲面呼叫 `MakeSolid()`（Pitfall 2）**：
   - 即使單一輪廓是封閉圓形（例如中空管狀曲面），`SURFACE_SWEEP` 亦嚴禁呼叫 `pipeShell.MakeSolid()`；`ThruSections` 建構子第一參數 `isSolid` **永遠固定為 `false`**。產出形體的 `TopAbs_SOLID` 計數必須恆為 `0`。
3. **輸入形體保護（Pitfall 3）**：
   - 呼叫 `BRepOffsetAPI_MakePipeShell`、`BRepOffsetAPI_ThruSections` 或 `BRepBuilderAPI_Transform_2` 前，若 `hasCopy2` 為真，對外部傳入的 `profile.wire` 與 `spineWire` 以 `new oc.BRepBuilderAPI_Copy_2(shape, true, false)` 深拷貝後再送入，且 `BRepBuilderAPI_Transform_2` 第三參數 `copy` 永遠傳 `true`，避免污染上游草圖或實體快取的原始拓撲。
4. **`ThruSections` 反扭與高階防爆（Pitfall 4）**：
   - 凡經路徑 4 呼叫 `BRepOffsetAPI_ThruSections` 時，**強制**執行 `thru.CheckCompatibility(false)`（因 RMF 已保證所有截面定向完全一致，開啟預設檢查反而會在開線或對稱截面引發隨機翻轉）與 `thru.SetMaxDegree(5)`（避免預設 8 次以上引發 Runge 震盪與 NURBS 退化）。
   - 當 `|twistAngleDeg| > 1440`（超過 4 圈）時，強制自動切分為每段 $\le 720^\circ$ 的子段分別執行 `ThruSections(false, false, tol)`，再以 `BRepBuilderAPI_Sewing` 無縫縫合為單一 `TopoDS_Shell`。
5. **非線性 `BRepFill_TypeOfContact` 執行期安全檢查（Pitfall 5）**：
   - `src/types/occ.ts` 中 `BRepFill_TypeOfContact` 僅明確宣告 `BRepFill_NoContact` 其餘為索引簽章。存取 `oc.BRepFill_TypeOfContact['BRepFill_Contact']` 與 `['BRepFill_ContactOnBorder']` 前必須做執行期非 `undefined` 斷言，不可用時自動降級至路徑 4（`RMF_THRU_SECTIONS`），嚴禁靜默傳入 `undefined` 造成 C++ Embind 例外。
6. **單點對齊與 `autoAlignProfile`（Pitfall 6）**：
   - 當 `autoAlignProfile !== false` 且輸入輪廓不在脊線起點（例如輪廓在原點 $(0,0,0)$ 而脊線從 $(30,0,0)$ 出發），利用 `buildFrameAlignmentTrsf` 將輪廓剛體平移／旋轉至脊線起點框架 `frames[0]`，再送入 `MakePipeShell` 或 `ThruSections`，徹底消除 `MakePipeShell` 的「跨距拉扯畸變」。
   - 僅當輪廓已明確位於脊線起點附近（點到起點距離 $\le \max(10^{-2}, 0.05 \cdot L_{\text{profile}})$ 且輪廓平面法向近似脊線起點切線）時才直接原位掃出，避免不必要旋轉。
7. **2-Rail 非等向拉寬數學約束（Pitfall 7）**：
   - `computeAnisotropicSectionPoints` 必須以局部正交基底：
     - $\mathbf{u}_0 = \frac{G_{2,0} - G_{1,0}}{\|G_{2,0} - G_{1,0}\|}$（基準弦向單位向量），$L_0 = \|G_{2,0} - G_{1,0}\|$；
     - $\mathbf{n}_0 = \text{normalize}(\text{proj}_{\perp \mathbf{u}_0}(\text{baseNormalHint}))$（拱高軸）；
     - $\mathbf{w}_0 = \mathbf{u}_0 \times \mathbf{n}_0$（沿脊線切向深度分量）；
     對每個輪廓點 $Q_k$ 計算無因次弦向座標 $\alpha_k = \frac{(Q_k - G_{1,0}) \cdot \mathbf{u}_0}{L_0}$ 與真實物理拱高 $h_k = (Q_k - G_{1,0}) \cdot \mathbf{n}_0$、深度 $d_k = (Q_k - G_{1,0}) \cdot \mathbf{w}_0$；
     於目標站點重建為 $Q'_k = G_{1,i} + (\alpha_k \cdot L_i)\,\mathbf{u}_i + h_k\,\mathbf{n}_i + d_k\,\mathbf{w}_i$。藉此保證寬度嚴格隨雙導引線從 $L_0 \to L_i$ 拉寬，同時拱高 $h_k$ 精確保持 1:1 不變。

---

## 三、 數學考卷（免開瀏覽器之真實 OpenCASCADE WASM 驗收測試）

執行指令：

```bash
npm run test:occt -- src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts
```

### 驗收題目總覽（6 大題，全數通過方算過關）

| 題號 | 測驗核心 | 數學真值 / 拓撲斷言 | 容許誤差 |
| :---: | :--- | :--- | :---: |
| **Q1** | `PIPE_SHELL_NATIVE` 封閉圓掃出開管 + 開放線 `autoAlignProfile` 自動對齊 | **1A**：圓 $r=5$ 沿 $R=20$ 四分之一圓弧掃出開管，Pappus-Guldinus 精確面積 $A = \pi^2 r R = 100\pi^2 \approx 986.96044\text{ mm}^2$，`solidCount === 0`，`IsValid_2 === true`，開放邊界總長 $= 2 \cdot 2\pi r = 20\pi \approx 62.832\text{ mm}$（證實兩端未封蓋）。<br>**1B**：原點線段 $(-5,0,0)\to(5,0,0)$ 沿遠端脊線 $(30,0,0)\to(30,0,40)$ 自動對齊掃出，面積 $= 400.0\text{ mm}^2$，邊界框 $x \in [25,35]$、$z \in [0,40]$。 | 相對 $< 10^{-3}$；座標 $\pm 0.05\text{ mm}$ |
| **Q2** | Double-Reflection RMF 反曲點無翻轉 + 3D 閉環 Holonomy 補償 + 扭轉縮放 `ThruSections(false)` | **2A**：三次 S 曲線 $P(t)=(40t, 15(t-0.5)^3, 0)$（$t=0.5$ 反曲點 Frenet 翻轉 $180^\circ$）：$\min_i (\mathbf{r}_i \cdot \mathbf{r}_{i+1}) > 0.999$，寬度 10 條帶面積 $= 10 \cdot L_{\text{S}}$，$z \in [-5, 5]$。<br>**2B**：非平面 3D 閉環 $P(t)=(25\cos t, 25\sin t, 6\sin 2t + 3\cos 3t)$：未補償 $|\theta_{\text{hol}}| > 1^\circ$，補償後 $\mathbf{r}_0 \cdot \mathbf{r}_N > 0.999999$。<br>**2C**：寬 10 線段沿 $z \in [0,50]$ 扭轉 $90^\circ$ 且線性縮放 $1 \to 2$：`dispatchedPath === 'RMF_THRU_SECTIONS'`、`solidCount === 0`、面積吻合雙重辛普森數值積分、末站 $y \in [-10, +10]$。 | RMF $> 0.999$；面積相對 $< 5 \times 10^{-3}$ |
| **Q3** | 雙引導線非等向拉寬（`DUAL_GUIDE_ANISOTROPIC`）+ 保底牛頓二分求交 | 脊線 $(0,0,0)\to(0,0,40)$；雙導引線從 $x=\pm 5$ 漸擴至 $x=\pm 10$（寬度 2×）；拋物線拱門輪廓 $(-5,0,0)\to(0,4,0)\to(5,0,0)$（拱高 $h=4$）。<br>- 直接驗證 `intersectGuideCurveWithNormalPlane` 平面殘差 $< 10^{-8}\text{ mm}$。<br>- 掃出結果：$x \in [-10,+10]$（寬度 2×），**且 $y_{\max} = 4.0 \pm 0.05\text{ mm}$（拱高嚴格不膨脹為 8.0）**，面積吻合雙重辛普森積分。 | 殘差 $< 10^{-8}$；$y_{\max} \pm 0.05\text{ mm}$；面積相對 $< 5 \times 10^{-3}$ |
| **Q4** | G0 尖角強化（策略 A 圓角 / 策略 B 斜接）+ 內凹曲率預檢 + 分岔脊線守衛 | **4A**：$90^\circ$ L 脊線 $(0,0,0)\to(0,0,30)\to(30,0,30)$ 搭 `ROUND_CORNER`（$r=6$）掃出寬 8 條帶，精確面積 $= 8 \cdot (48 + 3\pi) \approx 459.398\text{ mm}^2$。<br>**4B**：同 L 脊線搭 `RIGHT_CORNER` 精確斜接，面積 $= 8 \cdot 60 = 480.0\text{ mm}^2$。<br>**4C**：內凹半徑 $R=5$ 搭配向內突出 $6\text{ mm}$ 輪廓（$1 - 6/5 = -0.2 \le 0.05$）必須拋出 `/曲率|自交/`；T 型分岔脊線（頂點度數 3）必須拋出 `/分岔|分支/`。 | 面積相對 $< 5 \times 10^{-3}$；錯誤必攔截 |
| **Q5** | `DAGEngine` 混合實體+曲面端到端閉環、`dagFingerprint` 增量快取與下游 `SURFACE_THICKEN` | 遠端實體 `pad-base`（$V=1000\text{ mm}^3$）+ `SURFACE_SWEEP`（`surf-sweep-1`，寬 10 沿 $R=20$ 四分之一圓弧掃出，面積 $100\pi \approx 314.159\text{ mm}^2$）：<br>- `tipFeatureId === 'pad-base'`，`surf-sweep-1` 輸出 `bodyKind === 'SURFACE'`；<br>- 二次重算命中快取（`wasRecomputed('surf-sweep-1') === false`），修改上游草圖精準失效重算；<br>- 串接 `SURFACE_THICKEN`（`thickness: 2.0`, `BOTH_SIDES`, `mergeSolids: false`）後：`surf-sweep-1` 自動被 `consumedSurfaceIds` 隱藏，合併後總體積 $= 1000 + 2.0 \cdot 100\pi \approx 1628.319\text{ mm}^3$，且 `BRepCheck_Analyzer.IsValid_1 === true`。 | 體積相對 $< 10^{-2}$ |
| **Q6** | WASM Heap 零洩漏壓力測試 | 使用 `loadFreshOCCT()` 交替執行 20 輪（`previewMode: true/false`）RMF + 2-Rail 非等向掃出 + Sewing。第 5 輪暖機後至第 20 輪，確認 `oc.HEAPU8.length` 成長量嚴格為 `0` 且最終 `OCCTScope.size === 0`。 | Heap 增長 `=== 0` |

### 完整無頭驗收測試程式碼（`src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts`）

```ts
/**
 * P0 Stage 4 數學考卷：掃出曲面（SURFACE_SWEEP）無頭 OpenCASCADE WASM 驗收測試
 * 執行：npm run test:occt -- src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  makeSurfaceSweep,
  computeDoubleReflectionRMF,
  intersectGuideCurveWithNormalPlane,
  orderEdgesIntoSingleSpine,
  checkSweepCurvatureSafety,
} from '../cad/operations/makeSurfaceSweep';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_RIGHT,
} from '../../utils/sketchPlaneMath';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Wire,
} from '../../types/occ';
import type { Vector3D } from '../../types/math';
import type { DocumentTree } from '../../types/document';
import type {
  SketchFeature,
  PadFeature,
  SurfaceSweepFeature,
  SurfaceThickenFeature,
} from '../../types/features';

// ============================================================================
// 幾何量測與數值積分輔助函式
// ============================================================================

function measureShapeProps(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): {
  solidCount: number;
  faceCount: number;
  area: number;
  volume: number;
  isValid: boolean;
  bbox: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  };
} {
  let solidCount = 0;
  const sExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (sExp.More()) {
    solidCount++;
    sExp.Next();
  }

  let faceCount = 0;
  const fExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (fExp.More()) {
    faceCount++;
    fExp.Next();
  }

  const aProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, aProps, false, false);
  const vProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, vProps, false, false, false);

  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true, false));
  const isValid = analyzer.IsValid_2();

  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, bnd, false);
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());

  return {
    solidCount,
    faceCount,
    area: Math.abs(aProps.Mass()),
    volume: Math.abs(vProps.Mass()),
    isValid,
    bbox: {
      minX: cMin.X(),
      maxX: cMax.X(),
      minY: cMin.Y(),
      maxY: cMax.Y(),
      minZ: cMin.Z(),
      maxZ: cMax.Z(),
    },
  };
}

function measureFreeBoundaryLength(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const edgeFaceMap = scope.track(new oc.TopTools_IndexedDataMapOfShapeListOfShape_1());
  oc.TopExp.MapShapesAndAncestors(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_EDGE,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    edgeFaceMap
  );
  let totalLen = 0;
  const count = edgeFaceMap.Extent();
  for (let i = 1; i <= count; i++) {
    const faceList = edgeFaceMap.FindFromIndex(i);
    if (faceList.Extent() === 1) {
      const edgeShape = scope.track(edgeFaceMap.FindKey(i));
      const lProps = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edgeShape, lProps, false, false);
      totalLen += Math.abs(lProps.Mass());
    }
  }
  return totalLen;
}

function makeLineEdge(
  oc: OpenCascadeInstance,
  p1: [number, number, number],
  p2: [number, number, number],
  scope: OCCTScope
): TopoDS_Edge {
  const gp1 = scope.track(new oc.gp_Pnt_3(p1[0], p1[1], p1[2]));
  const gp2 = scope.track(new oc.gp_Pnt_3(p2[0], p2[1], p2[2]));
  const mk = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(gp1, gp2));
  return scope.track(mk.Edge());
}

function makeWireFromEdges(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope
): TopoDS_Wire {
  const mk = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (const e of edges) {
    mk.Add_1(e);
  }
  return scope.track(mk.Wire());
}

function makeCircleWireOnXY(
  oc: OpenCascadeInstance,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  scope: OCCTScope
): TopoDS_Wire {
  const origin = scope.track(new oc.gp_Pnt_3(cx, cy, cz));
  const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const ax2 = scope.track(new oc.gp_Ax2_3(origin, dirZ));
  const circ = scope.track(new oc.gp_Circ_2(ax2, radius));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ));
  const edge = scope.track(mkEdge.Edge());
  return makeWireFromEdges(oc, [edge], scope);
}

/** 建立 3D 三次 B-Spline Wire（用於 S 曲線與拋物線拱門） */
function makeCubicInterpolatedWire(
  oc: OpenCascadeInstance,
  pts: readonly Vector3D[],
  scope: OCCTScope
): TopoDS_Wire {
  const n = pts.length;
  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, n));
  for (let i = 0; i < n; i++) {
    const gp = scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
    arr.SetValue(i + 1, gp);
  }
  const degree = Math.min(3, n - 1);
  // Clamped uniform knots for B-spline control polygon (using enough dense points or exact parabola)
  const numKnots = n - degree + 1;
  const knots = scope.track(new oc.TColStd_Array1OfReal_2(1, numKnots));
  const mults = scope.track(new oc.TColStd_Array1OfInteger_2(1, numKnots));
  for (let i = 1; i <= numKnots; i++) {
    knots.SetValue(i, (i - 1) / Math.max(1, numKnots - 1));
    mults.SetValue(i, i === 1 || i === numKnots ? degree + 1 : 1);
  }
  const bspline = scope.trackTransient(
    new oc.Geom_BSplineCurve_1(arr, knots, mults, degree, false)
  );
  const handle = scope.trackTransient(new oc.Handle_Geom_Curve_2(bspline));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(handle));
  const edge = scope.track(mkEdge.Edge());
  return makeWireFromEdges(oc, [edge], scope);
}

/** 1D 辛普森數值積分 */
function simpson1D(fn: (t: number) => number, a: number, b: number, n = 200): number {
  const h = (b - a) / n;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < n; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * fn(a + i * h);
  }
  return (sum * h) / 3;
}

/** 2D 辛普森數值面積積分 ||∂S/∂u × ∂S/∂v|| */
function simpsonSurfaceArea2D(
  surface: (u: number, v: number) => Vector3D,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  nu = 60,
  nv = 60
): number {
  const eps = 1e-5;
  const integrand = (u: number, v: number): number => {
    const du1 = surface(Math.min(u1, u + eps), v);
    const du0 = surface(Math.max(u0, u - eps), v);
    const duDen = Math.min(u1, u + eps) - Math.max(u0, u - eps);
    const su: Vector3D = {
      x: (du1.x - du0.x) / duDen,
      y: (du1.y - du0.y) / duDen,
      z: (du1.z - du0.z) / duDen,
    };

    const dv1 = surface(u, Math.min(v1, v + eps));
    const dv0 = surface(u, Math.max(v0, v - eps));
    const dvDen = Math.min(v1, v + eps) - Math.max(v0, v - eps);
    const sv: Vector3D = {
      x: (dv1.x - dv0.x) / dvDen,
      y: (dv1.y - dv0.y) / dvDen,
      z: (dv1.z - dv0.z) / dvDen,
    };

    const cx = su.y * sv.z - su.z * sv.y;
    const cy = su.z * sv.x - su.x * sv.z;
    const cz = su.x * sv.y - su.y * sv.x;
    return Math.hypot(cx, cy, cz);
  };

  return simpson1D((v) => simpson1D((u) => integrand(u, v), u0, u1, nu), v0, v1, nv);
}

// ============================================================================
// 6 大題無頭數學考卷
// ============================================================================

describe('P0 Stage 4: 掃出曲面（SURFACE_SWEEP）核心數學考卷', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  // --------------------------------------------------------------------------
  // Q1: PIPE_SHELL_NATIVE 封閉圓開管 + 開放線自動對齊
  // --------------------------------------------------------------------------
  it('Q1: PIPE_SHELL_NATIVE 開管精確 Pappus 面積 (solidCount===0) 與開放線 autoAlignProfile', () => {
    const scope = new OCCTScope();
    try {
      // --- 1A: 圓 r=5 在 XY 平面，沿 YZ 平面 R=20 四分之一圓弧 (0,0,0)->(0,20,-20) 掃出開管 ---
      const r = 5;
      const R = 20;
      const profileCircle = makeCircleWireOnXY(oc, 0, 0, 0, r, scope);

      // 四分之一圓弧：起點 (0,0,0)（切線 (0,0,-1) 垂直於 XY 平面），中點 (0, 20-10√2, -10√2)，終點 (0,20,-20)
      const pStart = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const pMid = scope.track(
        new oc.gp_Pnt_3(0, R * (1 - Math.SQRT1_2), -R * Math.SQRT1_2)
      );
      const pEnd = scope.track(new oc.gp_Pnt_3(0, R, -R));
      const mkArc = scope.track(new oc.GC_MakeArcOfCircle_4(pStart, pMid, pEnd));
      const arcTrimmed = scope.trackTransient(mkArc.Value());
      const arcHandle = scope.trackTransient(new oc.Handle_Geom_Curve_2(arcTrimmed.get()));
      const arcEdge = scope.track(
        scope.track(new oc.BRepBuilderAPI_MakeEdge_24(arcHandle)).Edge()
      );
      const spineArc = makeWireFromEdges(oc, [arcEdge], scope);

      const res1A = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: profileCircle,
            isClosed: true,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 1, z: 0 },
            planeNormal: { x: 0, y: 0, z: 1 },
          },
        ],
        spineWire: spineArc,
        orientationMode: 'STANDARD',
        autoAlignProfile: true,
      });
      scope.track(res1A.shape);

      expect(res1A.dispatchedPath).toBe('PIPE_SHELL_NATIVE');
      const props1A = measureShapeProps(oc, res1A.shape, scope);
      expect(props1A.solidCount).toBe(0);
      expect(props1A.isValid).toBe(true);

      // Pappus-Guldinus 理論面積：A = (2πr) * (πR/2) = π^2 * r * R = 100π^2 ≈ 986.96044
      const expectedArea1A = Math.PI * Math.PI * r * R;
      expect(Math.abs(props1A.area - expectedArea1A) / expectedArea1A).toBeLessThan(1e-3);

      // 兩端未封蓋，自由邊界總長應等於兩個端圓周長 2 * (2πr) = 20π ≈ 62.83185
      const freeLen1A = measureFreeBoundaryLength(oc, res1A.shape, scope);
      const expectedFreeLen = 4 * Math.PI * r;
      expect(Math.abs(freeLen1A - expectedFreeLen) / expectedFreeLen).toBeLessThan(2e-3);

      // --- 1B: 遠端脊線 autoAlignProfile 剛體對齊驗證 ---
      const openLineEdge = makeLineEdge(oc, [-5, 0, 0], [5, 0, 0], scope);
      const openLineWire = makeWireFromEdges(oc, [openLineEdge], scope);
      const remoteSpineEdge = makeLineEdge(oc, [30, 0, 0], [30, 0, 40], scope);
      const remoteSpineWire = makeWireFromEdges(oc, [remoteSpineEdge], scope);

      const res1B = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: openLineWire,
            isClosed: false,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 1, z: 0 },
            planeNormal: { x: 0, y: 0, z: 1 },
          },
        ],
        spineWire: remoteSpineWire,
        orientationMode: 'STANDARD',
        autoAlignProfile: true,
      });
      scope.track(res1B.shape);

      const props1B = measureShapeProps(oc, res1B.shape, scope);
      expect(props1B.solidCount).toBe(0);
      expect(props1B.isValid).toBe(true);
      expect(props1B.area).toBeCloseTo(400.0, 1);
      expect(props1B.bbox.minX).toBeCloseTo(25.0, 1);
      expect(props1B.bbox.maxX).toBeCloseTo(35.0, 1);
      expect(props1B.bbox.minZ).toBeCloseTo(0.0, 1);
      expect(props1B.bbox.maxZ).toBeCloseTo(40.0, 1);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q2: Double-Reflection RMF 反曲點無翻轉 + 閉環 Holonomy 補償 + 扭轉縮放
  // --------------------------------------------------------------------------
  it('Q2: RMF 反曲點防翻轉、閉環 Holonomy 補償與 90° 扭轉 + 2x 線性縮放 ThruSections(false)', () => {
    const scope = new OCCTScope();
    try {
      // --- 2A: 三次 S 型平面曲線 P(t) = (40t, 15(t-0.5)^3, 0)，t=0.5 為反曲點 ---
      const nS = 40;
      const sPts: Vector3D[] = [];
      const sTans: Vector3D[] = [];
      const sArcs: number[] = [0];
      for (let i = 0; i <= nS; i++) {
        const t = i / nS;
        const p: Vector3D = { x: 40 * t, y: 15 * Math.pow(t - 0.5, 3), z: 0 };
        const dx = 40;
        const dy = 45 * Math.pow(t - 0.5, 2);
        const norm = Math.hypot(dx, dy);
        sPts.push(p);
        sTans.push({ x: dx / norm, y: dy / norm, z: 0 });
        if (i > 0) {
          const prev = sPts[i - 1];
          sArcs.push(sArcs[i - 1] + Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z));
        }
      }

      const rmfS = computeDoubleReflectionRMF(sPts, sTans, sArcs, {
        initialNormal: { x: 0, y: 0, z: 1 },
        isClosedG1: false,
      });
      let minDot = 1;
      for (let i = 0; i < rmfS.frames.length - 1; i++) {
        const a = rmfS.frames[i].normal;
        const b = rmfS.frames[i + 1].normal;
        minDot = Math.min(minDot, a.x * b.x + a.y * b.y + a.z * b.z);
      }
      // 絕無 180° Frenet 突變翻轉
      expect(minDot).toBeGreaterThan(0.999);

      // 精確 Bézier 對應三次 S 曲線控制點（使 OCCT Wire 精確等價 P(t)）
      // P(t) = (40t, 15(t-0.5)^3, 0) 之三次 Bézier 控制點：
      // B0=(0,-1.875,0), B1=(40/3, 1.875, 0), B2=(80/3, -1.875, 0), B3=(40, 1.875, 0)
      const bezierPts: Vector3D[] = [
        { x: 0, y: -1.875, z: 0 },
        { x: 40 / 3, y: 1.875, z: 0 },
        { x: 80 / 3, y: -1.875, z: 0 },
        { x: 40, y: 1.875, z: 0 },
      ];
      const sCurveWire = makeCubicInterpolatedWire(oc, bezierPts, scope);
      const stripProfileEdge = makeLineEdge(oc, [0, -1.875, -5], [0, -1.875, 5], scope);
      const stripProfileWire = makeWireFromEdges(oc, [stripProfileEdge], scope);

      const res2A = makeSurfaceSweep(oc, {
        profiles: [{ wire: stripProfileWire, isClosed: false }],
        spineWire: sCurveWire,
        orientationMode: 'RMF_CUSTOM',
        autoAlignProfile: false,
        stationCount: 28,
      });
      scope.track(res2A.shape);

      expect(res2A.dispatchedPath).toBe('RMF_THRU_SECTIONS');
      const props2A = measureShapeProps(oc, res2A.shape, scope);
      expect(props2A.solidCount).toBe(0);
      expect(props2A.isValid).toBe(true);

      const exactSLength = simpson1D(
        (t) => Math.hypot(40, 45 * Math.pow(t - 0.5, 2)),
        0,
        1,
        200
      );
      const expectedArea2A = 10 * exactSLength;
      expect(Math.abs(props2A.area - expectedArea2A) / expectedArea2A).toBeLessThan(2e-3);
      expect(props2A.bbox.minZ).toBeCloseTo(-5.0, 1);
      expect(props2A.bbox.maxZ).toBeCloseTo(5.0, 1);

      // --- 2B: 非平面 3D 閉環 Holonomy 補償驗證 ---
      const nLoop = 120;
      const loopPts: Vector3D[] = [];
      const loopTans: Vector3D[] = [];
      const loopArcs: number[] = [0];
      for (let i = 0; i <= nLoop; i++) {
        const t = (2 * Math.PI * i) / nLoop;
        const p: Vector3D = {
          x: 25 * Math.cos(t),
          y: 25 * Math.sin(t),
          z: 6 * Math.sin(2 * t) + 3 * Math.cos(3 * t),
        };
        const dx = -25 * Math.sin(t);
        const dy = 25 * Math.cos(t);
        const dz = 12 * Math.cos(2 * t) - 9 * Math.sin(3 * t);
        const len = Math.hypot(dx, dy, dz);
        loopPts.push(p);
        loopTans.push({ x: dx / len, y: dy / len, z: dz / len });
        if (i > 0) {
          const prev = loopPts[i - 1];
          loopArcs.push(
            loopArcs[i - 1] + Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z)
          );
        }
      }
      const rmfClosed = computeDoubleReflectionRMF(loopPts, loopTans, loopArcs, {
        isClosedG1: true,
      });
      expect(rmfClosed.compensatedClosed).toBe(true);
      // 非平面 3D 閉環幾何和樂角不為零（> 1°）
      expect(Math.abs(rmfClosed.holonomyAngleRad)).toBeGreaterThan(Math.PI / 180);
      const r0 = rmfClosed.frames[0].normal;
      const rN = rmfClosed.frames[rmfClosed.frames.length - 1].normal;
      const closureDot = r0.x * rN.x + r0.y * rN.y + r0.z * rN.z;
      expect(closureDot).toBeGreaterThan(0.999999);

      // --- 2C: 扭轉 90° + 線性縮放 1 -> 2 掃出螺旋扇葉曲面 ---
      const prof2C = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [-5, 0, 0], [5, 0, 0], scope)],
        scope
      );
      const spine2C = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [0, 0, 0], [0, 0, 50], scope)],
        scope
      );
      const res2C = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: prof2C,
            isClosed: false,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 1, z: 0 },
            planeNormal: { x: 0, y: 0, z: 1 },
          },
        ],
        spineWire: spine2C,
        orientationMode: 'RMF_CUSTOM',
        twistAngleDeg: 90,
        scalingMode: 'LINEAR_UNIFORM',
        endScaleFactor: 2.0,
        stationCount: 24,
      });
      scope.track(res2C.shape);

      expect(res2C.dispatchedPath).toBe('RMF_THRU_SECTIONS');
      const props2C = measureShapeProps(oc, res2C.shape, scope);
      expect(props2C.solidCount).toBe(0);
      expect(props2C.isValid).toBe(true);

      // 參數曲面真值：S(u, s) = (u*(1+s)*cos(πs/2), u*(1+s)*sin(πs/2), 50s), u∈[-5,5], s∈[0,1]
      const expectedArea2C = simpsonSurfaceArea2D(
        (u, s) => {
          const scale = 1 + s;
          const theta = (Math.PI / 2) * s;
          return {
            x: u * scale * Math.cos(theta),
            y: u * scale * Math.sin(theta),
            z: 50 * s,
          };
        },
        -5,
        5,
        0,
        1,
        40,
        60
      );
      expect(Math.abs(props2C.area - expectedArea2C) / expectedArea2C).toBeLessThan(5e-3);
      // z=50 處旋轉 90° 且寬度從 10 放大至 20 => y 跨度應為 [-10, +10]
      expect(props2C.bbox.minY).toBeCloseTo(-10.0, 1);
      expect(props2C.bbox.maxY).toBeCloseTo(10.0, 1);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q3: 雙引導線非等向拉寬（寬度 2x，拱高嚴格不變）+ 保底牛頓二分求交
  // --------------------------------------------------------------------------
  it('Q3: DUAL_GUIDE_ANISOTROPIC 單軸拉寬保持拱高 y_max=4.0 不變 & 牛頓二分求交精度 < 1e-8', () => {
    const scope = new OCCTScope();
    try {
      const spine = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [0, 0, 0], [0, 0, 40], scope)],
        scope
      );
      const guideLeft = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [-5, 0, 0], [-10, 0, 40], scope)],
        scope
      );
      const guideRight = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [5, 0, 0], [10, 0, 40], scope)],
        scope
      );

      // 直接測試保底牛頓－二分求交器（於 z=20 處，左導引線理論交點為 (-7.5, 0, 20)）
      const hit = intersectGuideCurveWithNormalPlane(
        oc,
        guideLeft,
        { x: 0, y: 0, z: 20 },
        { x: 0, y: 0, z: 1 },
        scope
      );
      expect(hit.converged).toBe(true);
      expect(Math.abs(hit.point.z - 20)).toBeLessThan(1e-8);
      expect(Math.abs(hit.point.x - -7.5)).toBeLessThan(1e-6);

      // 精確二次拋物線拱門：x(u) = 5*(2u-1), y(u) = 4*(1 - (2u-1)^2), z=0
      // 二次 Bézier 控制點：P0=(-5,0,0), P1=(0,8,0), P2=(5,0,0) => u=0.5 時精確高度 y = 4.0
      const archWire = makeCubicInterpolatedWire(
        oc,
        [
          { x: -5, y: 0, z: 0 },
          { x: 0, y: 8, z: 0 },
          { x: 5, y: 0, z: 0 },
        ],
        scope
      );

      const res3 = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: archWire,
            isClosed: false,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 1, z: 0 },
            planeNormal: { x: 0, y: 0, z: 1 },
          },
        ],
        spineWire: spine,
        guideWires: [guideLeft, guideRight],
        guideContactMode: 'CONTACT',
        scalingMode: 'DUAL_GUIDE_ANISOTROPIC',
        orientationMode: 'RMF_CUSTOM',
        stationCount: 20,
      });
      scope.track(res3.shape);

      expect(res3.dispatchedPath).toBe('RMF_THRU_SECTIONS');
      const props3 = measureShapeProps(oc, res3.shape, scope);
      expect(props3.solidCount).toBe(0);
      expect(props3.isValid).toBe(true);

      // 寬度由 10 拉寬至 20 => x ∈ [-10, +10]
      expect(props3.bbox.minX).toBeCloseTo(-10.0, 1);
      expect(props3.bbox.maxX).toBeCloseTo(10.0, 1);
      // 關鍵驗收：拱高嚴格保持 4.0mm（絕未等向膨脹至 8.0mm！）
      expect(props3.bbox.maxY).toBeGreaterThan(3.95);
      expect(props3.bbox.maxY).toBeLessThan(4.05);

      // 面積真值：S(u, s) = ((5 + 5s)*(2u - 1), 4*(1 - (2u - 1)^2), 40s), u∈[0,1], s∈[0,1]
      const expectedArea3 = simpsonSurfaceArea2D(
        (u, s) => {
          const xi = 2 * u - 1;
          return {
            x: (5 + 5 * s) * xi,
            y: 4 * (1 - xi * xi),
            z: 40 * s,
          };
        },
        0,
        1,
        0,
        1,
        40,
        40
      );
      expect(Math.abs(props3.area - expectedArea3) / expectedArea3).toBeLessThan(5e-3);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q4: G0 尖角強化（策略 A 圓角 / 策略 B 斜接）+ 曲率預檢 + 分岔脊線守衛
  // --------------------------------------------------------------------------
  it('Q4: G0 尖角 ROUND_CORNER/RIGHT_CORNER 精確面積、曲率自交預檢與分岔脊線攔截', () => {
    const scope = new OCCTScope();
    try {
      // L 型 90° 脊線：(0,0,0) -> (0,0,30) -> (30,0,30)
      const leg1 = makeLineEdge(oc, [0, 0, 0], [0, 0, 30], scope);
      const leg2 = makeLineEdge(oc, [0, 0, 30], [30, 0, 30], scope);
      // 寬度 8 垂直於 L 平面之開放條帶 (0,-4,0) -> (0,4,0)
      const barWire = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [0, -4, 0], [0, 4, 0], scope)],
        scope
      );

      // --- 4A: 策略 A ROUND_CORNER (r = 6mm) ---
      // 總長 = (30 - 6) + (30 - 6) + (π/2)*6 = 48 + 3π；面積 = 8 * (48 + 3π) ≈ 459.3982
      const res4A = makeSurfaceSweep(oc, {
        profiles: [{ wire: barWire, isClosed: false }],
        spineEdges: [leg1, leg2],
        orientationMode: 'STANDARD',
        transitionMode: 'ROUND_CORNER',
        cornerFilletRadius: 6,
        autoAlignProfile: false,
      });
      scope.track(res4A.shape);

      const props4A = measureShapeProps(oc, res4A.shape, scope);
      expect(props4A.solidCount).toBe(0);
      expect(props4A.isValid).toBe(true);
      const expectedArea4A = 8 * (48 + 3 * Math.PI);
      expect(Math.abs(props4A.area - expectedArea4A) / expectedArea4A).toBeLessThan(2e-3);

      // --- 4B: 策略 B RIGHT_CORNER 精確斜接 ---
      // 兩段皆為寬 8 × 長 30（垂直於折角平面，無內外側投影損耗），面積 = 8 * 60 = 480.0
      const res4B = makeSurfaceSweep(oc, {
        profiles: [{ wire: barWire, isClosed: false }],
        spineEdges: [leg1, leg2],
        orientationMode: 'STANDARD',
        transitionMode: 'RIGHT_CORNER',
        autoAlignProfile: false,
      });
      scope.track(res4B.shape);

      const props4B = measureShapeProps(oc, res4B.shape, scope);
      expect(props4B.solidCount).toBe(0);
      expect(props4B.isValid).toBe(true);
      expect(Math.abs(props4B.area - 480.0) / 480.0).toBeLessThan(5e-3);

      // --- 4C-1: 內凹曲率自交預檢（脊線半徑 R=5，輪廓向內凹圓心延伸 d_in=6 > R） ---
      const tightArcP1 = scope.track(new oc.gp_Pnt_3(5, 0, 0));
      const tightArcPM = scope.track(
        new oc.gp_Pnt_3(5 * Math.SQRT1_2, 5 * Math.SQRT1_2, 0)
      );
      const tightArcP2 = scope.track(new oc.gp_Pnt_3(0, 5, 0));
      const mkTight = scope.track(new oc.GC_MakeArcOfCircle_4(tightArcP1, tightArcPM, tightArcP2));
      const tightTrimmed = scope.trackTransient(mkTight.Value());
      const tightHandle = scope.trackTransient(new oc.Handle_Geom_Curve_2(tightTrimmed.get()));
      const tightEdge = scope.track(
        scope.track(new oc.BRepBuilderAPI_MakeEdge_24(tightHandle)).Edge()
      );
      const tightSpine = makeWireFromEdges(oc, [tightEdge], scope);
      // 輪廓從 x=5 向圓心 (0,0,0) 延伸至 x=-1（向內偏移 6mm > R=5mm，1 - 6/5 = -0.2 <= 0.05）
      const wideInwardProf = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [-1, 0, 0], [5, 0, 0], scope)],
        scope
      );

      expect(() =>
        makeSurfaceSweep(oc, {
          profiles: [{ wire: wideInwardProf, isClosed: false }],
          spineWire: tightSpine,
          orientationMode: 'STANDARD',
          autoAlignProfile: false,
          enableCurvatureCheck: true,
        })
      ).toThrow(/曲率|自交/);

      // 直接單元呼叫 checkSweepCurvatureSafety 亦應明確標記 unsafe
      const dummyFrames = [
        {
          s: 0,
          arcLength: 0,
          u: 0,
          origin: { x: 5, y: 0, z: 0 },
          tangent: { x: 0, y: 1, z: 0 },
          normal: { x: -1, y: 0, z: 0 },
          binormal: { x: 0, y: 0, z: 1 },
          curvature: 1 / 5,
        },
        {
          s: 1,
          arcLength: (Math.PI * 5) / 2,
          u: Math.PI / 2,
          origin: { x: 0, y: 5, z: 0 },
          tangent: { x: -1, y: 0, z: 0 },
          normal: { x: 0, y: -1, z: 0 },
          binormal: { x: 0, y: 0, z: 1 },
          curvature: 1 / 5,
        },
      ];
      const curvReport = checkSweepCurvatureSafety(
        dummyFrames,
        [
          { x: -1, y: 0, z: 0 },
          { x: 5, y: 0, z: 0 },
        ],
        dummyFrames[0]
      );
      expect(curvReport.safe).toBe(false);
      expect(curvReport.minJacobianRatio).toBeLessThanOrEqual(0.05);

      // --- 4C-2: T 型分岔脊線（頂點度數 = 3）拓撲守衛 ---
      const b1 = makeLineEdge(oc, [0, 0, 0], [10, 0, 0], scope);
      const b2 = makeLineEdge(oc, [10, 0, 0], [20, 0, 0], scope);
      const b3 = makeLineEdge(oc, [10, 0, 0], [10, 10, 0], scope);
      expect(() => orderEdgesIntoSingleSpine(oc, [b1, b2, b3], 1e-4, scope)).toThrow(
        /分岔|分支/
      );
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q5: DAGEngine 混合實體+曲面端到端閉環、快取命中與 SURFACE_THICKEN 連動
  // --------------------------------------------------------------------------
  it('Q5: DAGEngine 混合實體+SURFACE_SWEEP、指紋快取失效與 SURFACE_THICKEN 體積閉環', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    // 遠端基準實體：x∈[50,60], y∈[0,10], z∈[0,10]，體積 = 1000 mm^3
    const skPad: SketchFeature = {
      id: 'sk-pad',
      name: 'Sketch Pad',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        p1: { id: 'p1', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 60, y: 0 }, isConstruction: false },
        p2: { id: 'p2', type: 'LINE', start: { x: 60, y: 0 }, end: { x: 60, y: 10 }, isConstruction: false },
        p3: { id: 'p3', type: 'LINE', start: { x: 60, y: 10 }, end: { x: 50, y: 10 }, isConstruction: false },
        p4: { id: 'p4', type: 'LINE', start: { x: 50, y: 10 }, end: { x: 50, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    const padBase: PadFeature = {
      id: 'pad-base',
      name: 'Pad Base',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-pad',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    // 掃出曲面輪廓草圖（Front 平面，開放線段 x∈[-5,5], y=0，寬度 10）
    const skSweepProf: SketchFeature = {
      id: 'sk-sweep-prof',
      name: 'Sweep Profile',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        sp1: { id: 'sp1', type: 'LINE', start: { x: -5, y: 0 }, end: { x: 5, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    // 掃出曲面脊線草圖（Right 平面：xDir=(0,0,-1), yDir=(0,1,0)）
    // 圓心 2D (0, 20)，半徑 R=20，角度 -π/2 -> 0：
    // 對應 3D 起點 (0,0,0)（切線 (0,0,-1) 垂直於 Front 平面）至終點 (0,20,-20)，弧長 = 10π
    const skSweepPath: SketchFeature = {
      id: 'sk-sweep-path',
      name: 'Sweep Path',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-right',
      plane: SKETCH_PLANE_RIGHT,
      entities: {
        arc1: {
          id: 'arc1',
          type: 'ARC',
          center: { x: 0, y: 20 },
          radius: 20,
          startAngle: -Math.PI / 2,
          endAngle: 0,
          isConstruction: false,
        },
      },
      constraints: {},
    };

    const surfSweep: SurfaceSweepFeature = {
      id: 'surf-sweep-1',
      name: 'Surface Sweep 1',
      type: 'SURFACE_SWEEP',
      isVisible: true,
      isSuppressed: false,
      profileSketchId: 'sk-sweep-prof',
      pathSketchId: 'sk-sweep-path',
      orientationMode: 'STANDARD',
      autoAlignProfile: true,
    };

    const doc: DocumentTree = {
      id: 'doc-p0-stage4',
      name: 'P0Stage4Hybrid',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Part1',
          tipFeatureId: null,
          placement: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          features: [skPad, padBase, skSweepProf, skSweepPath, surfSweep],
        },
      ],
    };

    // 1. 首次重算：實體 tip 不被曲面覆寫，且輸出獨立 SURFACE payload
    const payloads1 = dag.recomputeDocument(doc, oc);
    expect(doc.bodies[0].tipFeatureId).toBe('pad-base');
    expect(dag.getLastRecomputeMetadata()?.tipFeatureId).toBe('pad-base');
    const surfPayload = payloads1.find((p) => p.featureId === 'surf-sweep-1');
    expect(surfPayload?.bodyKind).toBe('SURFACE');
    expect(surfPayload!.facePositions.length).toBeGreaterThan(0);

    // 驗證掃出曲面面積 = 10 * (10π) = 100π ≈ 314.159265
    const checkScope = new OCCTScope();
    try {
      const surfShape = registry.get('surf-sweep-1');
      expect(surfShape).toBeDefined();
      const props = measureShapeProps(oc, surfShape!, checkScope);
      expect(props.solidCount).toBe(0);
      expect(Math.abs(props.area - 100 * Math.PI) / (100 * Math.PI)).toBeLessThan(2e-3);
    } finally {
      checkScope.dispose();
    }

    // 2. 原樣二次重算：100% 命中快取
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('surf-sweep-1')).toBe(false);

    // 3. 修改上游輪廓草圖寬度（10 -> 12）並改回 10：驗證依賴失效與指紋敏感度
    skSweepProf.entities.sp1 = {
      id: 'sp1',
      type: 'LINE',
      start: { x: -6, y: 0 },
      end: { x: 6, y: 0 },
      isConstruction: false,
    };
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('surf-sweep-1')).toBe(true);

    skSweepProf.entities.sp1 = {
      id: 'sp1',
      type: 'LINE',
      start: { x: -5, y: 0 },
      end: { x: 5, y: 0 },
      isConstruction: false,
    };
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('surf-sweep-1')).toBe(true);

    // 4. 串接下游 SURFACE_THICKEN（厚度 2.0mm 雙側加厚，不合併）
    const surfThicken: SurfaceThickenFeature = {
      id: 'thicken-1',
      name: 'Thicken 1',
      type: 'SURFACE_THICKEN',
      isVisible: true,
      isSuppressed: false,
      targetSurfaceFeatureId: 'surf-sweep-1',
      thickness: 2.0,
      thicknessSide: 'BOTH_SIDES',
      mergeSolids: false,
    };
    doc.bodies[0].features.push(surfThicken);

    const payloads2 = dag.recomputeDocument(doc, oc);
    // 被加厚消費的掃出曲面應自動從輸出列表隱藏
    expect(payloads2.find((p) => p.featureId === 'surf-sweep-1')).toBeUndefined();
    expect(doc.bodies[0].tipFeatureId).toBe('thicken-1');

    const finalScope = new OCCTScope();
    try {
      const tipShape = registry.get('thicken-1');
      expect(tipShape).toBeDefined();
      const propsFinal = measureShapeProps(oc, tipShape!, finalScope);
      expect(propsFinal.isValid).toBe(true);
      // 總體積 = padBase (1000) + 雙側加厚曲面體積 (2.0 * 100π ≈ 628.3185)
      const expectedTotalVol = 1000 + 2.0 * 100 * Math.PI;
      expect(Math.abs(propsFinal.volume - expectedTotalVol) / expectedTotalVol).toBeLessThan(1e-2);
    } finally {
      finalScope.dispose();
    }

    registry.clear();
  });

  // --------------------------------------------------------------------------
  // Q6: WASM Heap 零洩漏壓力測試
  // --------------------------------------------------------------------------
  it('Q6: 20 輪交替執行 RMF + 2-Rail 非等向掃出 + Sewing，WASM HEAPU8 成長量嚴格為 0', async () => {
    const freshOc = await loadFreshOCCT();
    let heapAfterWarmup = 0;

    for (let i = 0; i < 20; i++) {
      const loopScope = new OCCTScope();
      try {
        const spine = makeWireFromEdges(
          freshOc,
          [makeLineEdge(freshOc, [0, 0, 0], [0, 0, 40], loopScope)],
          loopScope
        );
        const guideL = makeWireFromEdges(
          freshOc,
          [makeLineEdge(freshOc, [-5, 0, 0], [-8 - (i % 3), 0, 40], loopScope)],
          loopScope
        );
        const guideR = makeWireFromEdges(
          freshOc,
          [makeLineEdge(freshOc, [5, 0, 0], [8 + (i % 3), 0, 40], loopScope)],
          loopScope
        );
        const arch = makeCubicInterpolatedWire(
          freshOc,
          [
            { x: -5, y: 0, z: 0 },
            { x: 0, y: 8, z: 0 },
            { x: 5, y: 0, z: 0 },
          ],
          loopScope
        );

        const res = makeSurfaceSweep(freshOc, {
          profiles: [{ wire: arch, isClosed: false }],
          spineWire: spine,
          guideWires: [guideL, guideR],
          guideContactMode: 'CONTACT',
          scalingMode: 'DUAL_GUIDE_ANISOTROPIC',
          orientationMode: 'RMF_CUSTOM',
          previewMode: i % 2 === 0,
          stationCount: i % 2 === 0 ? 12 : 20,
        });
        loopScope.track(res.shape);
        expect(res.shape.IsNull()).toBe(false);
        expect(res.quality.solidCount).toBe(0);
      } finally {
        loopScope.dispose();
        expect(loopScope.size).toBe(0);
      }

      if (i === 4) {
        heapAfterWarmup = freshOc.HEAPU8.length;
      }
    }

    const heapFinal = freshOc.HEAPU8.length;
    expect(heapFinal - heapAfterWarmup).toBe(0);
  }, 120000);
});
```
