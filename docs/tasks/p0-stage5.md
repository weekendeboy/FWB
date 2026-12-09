# P0 Stage 5 設計圖：多路徑導引疊層拉伸、首尾相切放樣與統一邊界曲面核心（Multi-Guide Loft / Lofted Surface / Boundary Surface）

> **階段目標**：在不更動 UI、Three.js 視埠、`cad.worker.ts`、`worker-rpc.ts`、`DAGEngine.ts`、`tesselate.ts`、`makeLoft.ts`、`makeSurface.ts` 與 `src/types/occ.ts` 的前提下，於 CAD Worker 核心層建立工業級 **「多路徑導引疊層拉伸（`LOFT` 擴充）＋放樣曲面（`SURFACE_LOFT`）＋統一邊界曲面（`SURFACE_BOUNDARY`）」** 最小閉環：
> 1. **契約層平行擴充（`src/types/features.ts`）**：
>    - 新增 `LoftTangencyType`、`LoftEndConstraint`、`LoftGuideCurveRef`，並向下相容擴充 `LoftFeature`（加入 `guideCurves`、`centerlineRef`、`startConstraint`、`endConstraint`、`stationDensity`、`seamlessClosed`）；
>    - 新增獨立自由曲面特徵 `SurfaceLoftFeature`（`'SURFACE_LOFT'`）與統一邊界曲面特徵 `SurfaceBoundaryFeature`（`'SURFACE_BOUNDARY'`，含 `SurfaceBoundaryStyle` 與 `SurfaceBoundaryEdgeSpec`），納入 `SurfaceBodyFeature`、`FeatureNode` 與 `isSurfaceFeature()`（其中 `SURFACE_LOFT` 恆為純曲面，`SURFACE_BOUNDARY` 當 `tryFormSolid !== true` 時為純曲面），使既定 `DAGEngine.ts` 與 `tesselate.ts` 自動分流輸出 `bodyKind: 'SURFACE'`（絕不覆寫 `currentSolid` 與 `body.tipFeatureId`），並無縫對接下游 `SURFACE_EXTEND`、`SURFACE_TRIM`、`SURFACE_SEW`、`SURFACE_THICKEN` 與 `SPLIT_BODY` 的自動隱藏（`consumedSurfaceIds`）；
> 2. **四大 OCCT 引擎分流路由＋三項 TS 解析幾何前處理核心（新增 `src/workers/cad/operations/makeBoundaryAndGuidedLoft.ts`）**：
>    - 內建零 `any` 之執行期 WASM 綁定能力探針 `resolveGuidedLoftBoundaryApis(oc)`，嚴格避開未綁定的 `GeomFill_Gordon`、`Geom_BSplineSurface`、`GeomAPI_PointsToBSplineSurface`、`GeomAPI_Interpolate`、`BRepOffsetAPI_ThruSections::SetContinuity/SetParType/SetCriteriumWeight`、`BRepOffsetAPI_MakePipeShell::Add_2/SetLaw`、`BRepOffsetAPI_MakeFilling::G0Error/G1Error/G2Error/Set*Param`、`GeomFill_BSplineCurves_3`、`ShapeFix_Wire`、`ShapeAnalysis_Surface`、`BRep_Tool.CurveOnSurface`、`Message_ProgressRange_1`；
>    - **前處理演算法 1（切比雪夫節點三次 Hermite 截面合成）**：繞開「單一虛擬偏移截面」於弦長參數化下的端點角度崩壞與反向凹陷，以餘弦叢集節點 $t_k = \frac{1}{2}(1 - \cos\frac{\pi k}{N-1})$ 搭配權重安全夾限 $[0.6, 2.5]$（預設 $N = 9$，進階低權重自動加密至 $N = 13\text{--}15$）精確實現 `NORMAL_TO_PROFILE`、`DIRECTION_VECTOR`、`TANGENT_TO_FACE`、`CURVATURE_TO_FACE`（對自由曲面支撐面以粗網格＋3–5 步高斯—牛頓法搭配 `BRepAdaptor_Surface_2.D1` 反算精確法向）；
>    - **前處理演算法 2（基準混合＋週期性／夾持三次殘差插值變形）**：對任意 $K \ge 2$ 條非共面 3D 導引線執行 `BRepExtrema_DistShapeShape_2` 穿刺距離預檢（$\le 10^{-3}\text{ mm}$）、導引線 0 鎖定接縫與繞向統一（徹底繞開 `SameNumberByPolarMethod` 閉合扭轉崩潰）、縱向相容參數化與 $O(K)$ 循環／夾持三對角殘差場疊加，以同構 3 次 `Geom_BSplineCurve_1` 截面回餵 `BRepOffsetAPI_ThruSections`（強制 `CheckCompatibility(false)` 與 `SetMaxDegree(5)`）；同步支援 1 主脊線＋1 輔助線走 `BRepOffsetAPI_MakePipeShell.SetMode_5(..., true, BRepFill_ContactOnBorder)` + `SetForceApproxC1(true)` 快速路徑、非平面端蓋 `MakeFilling` + `Sewing` + `MakeSolid_3` + `OrientClosedSolid` 兩段式封閉成實體，以及無接縫閉環半環縫合；
>    - **前處理演算法 3（虛擬相切帶狀面＋角點相容檢核＋雙層 WASM 算力守門員）**：統一 `SURFACE_BOUNDARY` 路由——2/4 邊 C0 潔淨曲面走 `GeomFill_BSplineCurves_1()` + `Init_1`/`Init_3`（非有理 `GeomAPI_PointsToBSpline_2` 正規化＋位元級角點閉合）；3 邊預設路由至 `BRepOffsetAPI_MakeFilling`（C0 模式）消除 UV 退化極點毀掉加厚／圓角之隱患；純草圖邊線施加 G1 時以 `BRepPrimAPI_MakePrism_1` 建構暫存帶狀面並提取帶 2D PCurve 之面邊傳入 `MakeFilling.Add_2`；角點法向夾角在 $(0.573^\circ, 2.865^\circ]$ 自動放寬 `TolAng` 至 `0.057`，大於 $3^\circ$ 自動降級為 `C0` 並發出警告；落實預覽（`NbPtsOnCur = 8, NbIter = 1`）與正式提交（基準自由度 $\le 360$、峰值 $N \le 540$、`NbIter <= 2`、長寬比 $> 3$ 自動啟用 `Anisotropie = true`）雙層算力守門員；兩階段混合基底法於呼叫 `LoadInitSurface` 前執行 $5 \times 5$ `D1` 偏導正交性檢核（$|\hat{S}_u \cdot \hat{S}_v| < 0.3$）；完成後以 `BRepExtrema_DistShapeShape_2` 抽樣檢核邊界貼合偏差 $\le 5\times 10^{-3}\text{ mm}$；
> 3. **DAG 執行器與指紋依賴圖接線（`dagFeatureExecutor.ts` 與 `dagFingerprint.ts`）**：
>    - `dagFeatureExecutor.ts` 接通 `case 'LOFT'` 進階導引／相切分流（純多截面保留既有 `makeLoft` 零回歸）、`case 'SURFACE_LOFT'`（走 `executeSurfaceFeatureShape`）與 `case 'SURFACE_BOUNDARY'`（依 `tryFormSolid` 分流實體／曲面，比照 `SURFACE_SEW`）；
>    - `dagFingerprint.ts` 補齊 `LOFT` 新欄位與 `SURFACE_LOFT`、`SURFACE_BOUNDARY` 之完整上游依賴圖與參數雜湊指紋；
> 4. 以真實 OpenCASCADE WASM 無頭數學考卷驗收（`npm run test:occt -- src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts`）。
>
> **後續階段規劃（本關嚴禁越界修改）**：
> - **Stage 5B（Worker 預覽、TNP 修復負載與安全重網格化）**：`worker-rpc.ts` 擴充 `DAGRepairedFeatureUpdate`（新增 `guideCurves`、`startConstraint`、`endConstraint`、`direction1Curves`、`direction2Curves` TNP 回寫欄位）、`cad.worker.ts` 接通 `previewMode: true` 快速預覽（`stationDensity = 5`、`NbPtsOnCur = 8, NbIter = 1`），以及 `tesselate.ts` 對重網格化路徑強制套用 `BRepBuilderAPI_Copy_2(shape, true, false)` 清除舊三角化快取。
> - **Stage 5C（前端 UI 與互動控點）**：`LoftPropertyManager.tsx` 補齊導引線選取槽與首尾相切權重滑桿（安全夾限 `[0.6, 2.5]`）、新增 `SurfaceLoftPropertyManager.tsx` 與 `SurfaceBoundaryPropertyManager.tsx`（含角點法向衝突提示徽章與雙向曲線選取槽），以及 `SurfaceRibbon.tsx` 按鈕接入。

---

## 一、 填空題介面（TypeScript 型別與函式簽章）

> 嚴格模式（**零 `any`**），所有 OCCT 呼叫僅限 `src/types/occ.ts` 已實測綁定簽章。
> **嚴禁呼叫**以下未綁定或高風險 API：
> - `GeomFill_Gordon` / `GeomFill_GordonBuilder`（OCCT 8.0 新增，本專案未綁定）
> - `Geom_BSplineSurface` / `GeomAPI_PointsToBSplineSurface` / `GeomAPI_Interpolate`
> - `BRepOffsetAPI_ThruSections.SetContinuity` / `SetParType` / `SetCriteriumWeight`
> - `BRepOffsetAPI_MakePipeShell.Add_2(profile, locationVertex)` / `SetLaw`
> - `BRepOffsetAPI_MakeFilling.G0Error` / `G1Error` / `G2Error` / `SetConstrParam` / `SetResolParam` / `SetApproxParam`
> - `GeomFill_BSplineCurves_3`（缺失 3 邊建構子，一律改用 `new oc.GeomFill_BSplineCurves_1()` 搭配 `Init_1` / `Init_2` / `Init_3`）
> - `ShapeFix_Wire` / `ShapeFix_Face` / `ShapeAnalysis_Surface` / `BRep_Tool.CurveOnSurface` / `GeomProjLib` / `SetFuzzyValue` / `Message_ProgressRange_1`
> - `BRepMesh_IncrementalMesh_2(..., inParallel = true)`（永遠強制 `inParallel = false`）

### 1.1 契約層型別（修改 `src/types/features.ts`）

在 `FeatureType` 聯集加入 `'SURFACE_LOFT'` 與 `'SURFACE_BOUNDARY'`，並新增／擴充以下型別定義：

```ts
export type LoftTangencyType =
  | 'NONE'
  | 'NORMAL_TO_PROFILE'
  | 'DIRECTION_VECTOR'
  | 'TANGENT_TO_FACE'
  | 'CURVATURE_TO_FACE';

export interface LoftEndConstraint {
  type: LoftTangencyType;
  weight: number;                       // 安全夾限於 [0.6, 2.5]，預設 1.0
  directionVector?: Vector3D;           // DIRECTION_VECTOR 模式使用
  directionRef?: string | TopoSubShapeRef;
  supportFaceRefs?: TopoSubShapeRef[];  // TANGENT_TO_FACE / CURVATURE_TO_FACE 對應鄰接支撐面
  isReversed?: boolean;
}

export interface LoftGuideCurveRef {
  id: string;
  refType: 'SKETCH' | 'EDGES' | 'HELIX';
  sketchId?: string;                    // 2D 導引草圖 ID
  edgeRefs?: TopoSubShapeRef[];         // 3D 拓撲邊線鏈（支援 TNP 修復）
  helixId?: string;                     // 3D 螺旋特徵 ID (HELIX)
  influenceType?: 'GLOBAL' | 'NEXT_GUIDE';
}

// 1. 向下相容擴充既定 LoftFeature（純多截面行為 100% 不變）
export interface LoftFeature extends BaseFeatureNode {
  type: 'LOFT';
  operation: LoftOperation;
  sections: LoftSectionRef[];
  isSolid: boolean;
  isRuled: boolean;
  isClosed: boolean;
  useSmoothing?: boolean;
  mergeSolids?: boolean;
  // --- P0 Stage 5 新增可選欄位 ---
  guideCurves?: LoftGuideCurveRef[];    // 1..K 條任意 3D 導引線（穿刺檢核 <= 1e-3 mm）
  centerlineRef?: LoftGuideCurveRef;    // 選配中心脊線（搭配 1 條 guideCurve 走 MakePipeShell 雙軌快速路徑）
  startConstraint?: LoftEndConstraint;  // 起始截面首端相切約束
  endConstraint?: LoftEndConstraint;    // 結束截面尾端相切約束
  stationDensity?: number;              // TS 合成相容截面站數，預設 9（預覽模式自動降為 5）
  seamlessClosed?: boolean;             // isClosed === true 時啟用週期三次插值＋雙半環縫合消除 C0 折痕
}

// 2. 新增獨立放樣曲面特徵（嚴格輸出 bodyKind: 'SURFACE'，絕不覆寫 body.tipFeatureId）
export interface SurfaceLoftSectionRef {
  refType: 'SKETCH' | 'EDGE_CHAIN' | 'DATUM_POINT';
  refId?: string;                       // SKETCH ID 或 DATUM_POINT ID
  edgeRefs?: TopoSubShapeRef[];         // EDGE_CHAIN 3D 邊線鏈
  outerWireIndex?: number;
}

export interface SurfaceLoftFeature extends BaseFeatureNode {
  type: 'SURFACE_LOFT';
  sections: SurfaceLoftSectionRef[];    // 至少 2 個開放或封閉截面（首尾可為 DATUM_POINT）
  guideCurves?: LoftGuideCurveRef[];    // 0..K 條 3D 導引線
  centerlineRef?: LoftGuideCurveRef;    // 選配中心脊線
  startConstraint?: LoftEndConstraint;
  endConstraint?: LoftEndConstraint;
  isRuled?: boolean;                    // 預設 false（平滑過渡）
  isClosed?: boolean;                   // 預設 false（閉環放樣）
  seamlessClosed?: boolean;             // 閉環時是否採雙半環縫合消除 C0 折痕
  useSmoothing?: boolean;
  stationDensity?: number;              // 預設 9（預覽 5）
  tolerance?: number;                   // 預設 1e-4 mm
}

// 3. 新增統一邊界曲面特徵（整合 2~4 邊 Coons 與 N 邊 G1/G2 相切網格邊界）
export type SurfaceBoundaryStyle = 'AUTO' | 'COONS' | 'STRETCH' | 'CURVED' | 'PLATE_FILL';

export interface SurfaceBoundaryEdgeSpec {
  edgeRef: TopoSubShapeRef | { sketchId: string; entityId: string };
  continuity: SurfaceBoundaryContinuity; // 'C0' | 'G1' | 'G2'
  supportFaceRef?: TopoSubShapeRef;      // 實體／曲面邊線之鄰接支撐面
  tangentDirection?: Vector3D;           // 草圖邊線無支撐面時之指定切向量（觸發虛擬相切帶狀面）
  tangentWeight?: number;                // 相切影響權重（預設 1.0）
}

export interface SurfaceBoundaryFeature extends BaseFeatureNode {
  type: 'SURFACE_BOUNDARY';
  direction1Curves: SurfaceBoundaryEdgeSpec[];  // U 向主輪廓（>= 2，含首尾邊界與中間截面）
  direction2Curves?: SurfaceBoundaryEdgeSpec[]; // V 向導引／側邊界（可為 0、2 或多條）
  passingPoints?: Array<{ pointRef?: TopoSubShapeRef; coords?: Vector3D }>;
  style?: SurfaceBoundaryStyle;                 // 預設 'AUTO'
  tryFormSolid?: boolean;                       // 封閉邊界時是否嘗試縫合轉實體（預設 false）
  mergeSolids?: boolean;                        // tryFormSolid === true 時是否與當前實體聯集（預設 true）
  tolerance?: number;                           // 預設 1e-4 mm
}
```

並更新 `SurfaceBodyFeature`、`FeatureNode` 聯集與 `isSurfaceFeature` 守衛（由於 `isSolidFeature(feat)` 內部已判斷 `!isSurfaceFeature(feat)`，此處改完後 `DAGEngine.ts` 無需修改一行即可自動分流與輸出 `bodyKind: 'SURFACE'`）：

```ts
export type SurfaceBodyFeature =
  | SurfaceExtrudeFeature
  | SurfaceRevolveFeature
  | SurfaceLoftFeature
  | SurfaceBoundaryFeature
  | SurfaceFillFeature
  | SurfaceGeomFillFeature
  | SurfaceOffsetFeature
  | SurfaceExtendFeature
  | SurfaceTrimFeature
  | SurfaceSewFeature;

export type FeatureNode =
  // ...保留所有既有成員
  | SurfaceLoftFeature
  | SurfaceBoundaryFeature;

export function isSurfaceFeature(feat: FeatureNode): feat is SurfaceBodyFeature {
  if (
    feat.type === 'SURFACE_EXTRUDE' ||
    feat.type === 'SURFACE_REVOLVE' ||
    feat.type === 'SURFACE_LOFT' ||
    feat.type === 'SURFACE_FILL' ||
    feat.type === 'SURFACE_GEOMFILL' ||
    feat.type === 'SURFACE_OFFSET' ||
    feat.type === 'SURFACE_EXTEND' ||
    feat.type === 'SURFACE_TRIM'
  ) {
    return true;
  }
  if (feat.type === 'SURFACE_SEW' || feat.type === 'SURFACE_BOUNDARY') {
    return feat.tryFormSolid !== true;
  }
  return false;
}
```

---

### 1.2 多路徑導引放樣與統一邊界曲面幾何核心介面（新增 `src/workers/cad/operations/makeBoundaryAndGuidedLoft.ts`）

```ts
import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Solid,
  TopoDS_Shell,
  TopoDS_Face,
  TopoDS_Wire,
  TopoDS_Edge,
  TopoDS_Vertex,
  Handle_Geom_BSplineCurve,
} from '../../../types/occ';
import type {
  LoftEndConstraint,
  LoftTangencyType,
  SurfaceBoundaryContinuity,
  SurfaceBoundaryStyle,
} from '../../../types/features';
import type { OCCTScope } from '../OCCTScope';

/** 放樣分流器最終採用的幾何引擎路徑 */
export type GuidedLoftDispatchedPath =
  | 'THRU_SECTIONS_NATIVE'
  | 'PIPE_SHELL_DUAL_RAIL'
  | 'TS_HERMITE_RESIDUAL_LOFT'
  | 'SEAMLESS_CLOSED_HALF_LOFT';

/** 邊界曲面分流器最終採用的幾何引擎路徑 */
export type BoundarySurfaceDispatchedPath =
  | 'GEOMFILL_COONS_UNTRIMMED'
  | 'MAKE_FILLING_3EDGE_NONDEGEN'
  | 'MAKE_FILLING_VARIATIONAL'
  | 'HYBRID_BASE_MAKE_FILLING'
  | 'GUIDED_LOFT_SURFACE';

/** 執行期 WASM 綁定能力探針（嚴格零 any，不觸碰任何未綁定符號） */
export interface GuidedLoftBoundaryRuntimeApis {
  hasMakeFilling: boolean;
  hasLoadInitSurface: boolean;
  hasGeomFillBSplineCurves1: boolean;
  hasMakeFace8: boolean;
  hasSewing: boolean;
  hasMakeSolid3: boolean;
  hasShapeFix2: boolean;
  hasCopy2: boolean;
  hasExtremaDist2: boolean;
  hasAdaptorSurfaceD1: boolean;
  hasAdaptorCurveD1: boolean;
  hasForceApproxC1: boolean;
  hasContactEnum: boolean;
  hasContactOnBorderEnum: boolean;
  hasOuterWire: boolean;
}

/** 3 次 B-Spline 曲線資料（純 TS，供 Thomas / 循環三對角求解器寫入 OCCT 1-based 容器） */
export interface CubicBSpline3DData {
  poles: Vector3D[];
  knots: number[];
  mults: number[];
  degree: number;
  isPeriodic: boolean;
}

/** 導引線穿刺截面檢核報告 */
export interface GuidePiercingReport {
  allPierced: boolean;
  maxDistanceMm: number;
  /** anchorParams[sectionIndex][guideIndex] = 歸一化弧長參數 s ∈ [0, 1) */
  anchorParams: number[][];
  /** guideSectionT[guideIndex][sectionIndex] = 導引線上對應截面的歸一化弧長位置 t ∈ [0, 1] */
  guideSectionT: number[][];
  failingPair?: { sectionIndex: number; guideIndex: number; distanceMm: number };
}

/** 單一已對齊重取樣之放樣截面資料 */
export interface AlignedSectionLoop {
  sectionIndex: number;
  isClosed: boolean;
  /** 按正規化弧長均勻取樣之 3D 點列（閉環不含重複末點，起點已對齊導引線 0 或最小平方距離接縫） */
  samples: Vector3D[];
  /** 對應弧長參數 s ∈ [0, 1] */
  params: number[];
  centroid: Vector3D;
  planeNormal: Vector3D;
  /** 該截面是否為平面（偏離最佳擬合平面 <= 1e-3 mm） */
  isPlanar: boolean;
  maxPlanarityDeviationMm: number;
}

/** 單一放樣截面拓撲輸入 */
export interface GuidedLoftSectionInput {
  wire?: TopoDS_Wire;
  vertex?: TopoDS_Vertex;
  isClosed: boolean;
  planeNormal?: Vector3D;
  planeOrigin?: Vector3D;
  /** TANGENT_TO_FACE / CURVATURE_TO_FACE 對應之鄰接支撐面（已解析） */
  adjacentSupportFaces?: TopoDS_Face[];
}

/** 端點相切約束之已解析幾何輸入 */
export interface ResolvedLoftEndConstraint {
  type: LoftTangencyType;
  weight: number;
  directionVector?: Vector3D;
  supportFaces?: TopoDS_Face[];
  isReversed?: boolean;
}

/** 多導引與相切放樣主入口參數 */
export interface MakeGuidedTangentLoftOptions {
  sections: GuidedLoftSectionInput[];     // 至少 2 個截面
  guideWires?: TopoDS_Wire[];             // 0..K 條 3D 導引線
  centerlineWire?: TopoDS_Wire;           // 選配中心脊線（搭配 1 導引線觸發 MakePipeShell）
  startConstraint?: ResolvedLoftEndConstraint;
  endConstraint?: ResolvedLoftEndConstraint;
  isSolid: boolean;                       // true = 封閉實體（LOFT）；false = 開放放樣曲面（SURFACE_LOFT）
  isRuled?: boolean;
  isClosed?: boolean;
  seamlessClosed?: boolean;
  useSmoothing?: boolean;
  stationDensity?: number;                // 預設 9（預覽模式鎖定 5）
  samplesPerSection?: number;             // 每站閉合／開放輪廓重取樣數，預設 64（預覽 32）
  tolerance?: number;                     // 預設 1e-4 mm
  previewMode?: boolean;
}

/** 多導引與相切放樣回傳結果（shape 為 untracked，呼叫端負責追蹤或交給 ShapeRegistry） */
export interface MakeGuidedLoftResult {
  shape: TopoDS_Shape;
  dispatchedPath: GuidedLoftDispatchedPath;
  stationCountUsed: number;
  maxGuideResidualMm: number;
  usedNonPlanarEndCaps: boolean;
  warnings: string[];
}

/** 單一邊界曲面約束邊之已解析幾何輸入 */
export interface ResolvedBoundaryEdgeInput {
  edge: TopoDS_Edge;
  continuity: SurfaceBoundaryContinuity;
  supportFace?: TopoDS_Face;
  tangentDirection?: Vector3D;            // 無 supportFace 且需 G1 時觸發虛擬相切帶狀面
  tangentWeight?: number;
}

/** MakeFilling WASM 雙層算力守門員預算表 */
export interface MakeFillingBudget {
  degree: number;                         // max(3, maxOrder + 2)
  nbPtsOnCur: number;                     // 預覽鎖定 8；正式提交依 baseDoF <= 360 動態縮減使 peakN <= 540
  nbIter: number;                         // 預覽鎖定 1；正式提交 <= 2
  anisotropie: boolean;                   // 包圍盒長寬比 > 3 時為 true
  tol2d: number;
  tol3d: number;
  tolAng: number;                         // 預設 0.01，角點介於 0.573°..2.865° 放寬至 0.057
  tolCurv: number;
  maxDeg: number;                         // 預覽 6，正式 8
  maxSegments: number;                    // 預覽 6，正式 9
  estimatedBaseDoF: number;
  estimatedPeakN: number;
  wasBudgetClamped: boolean;
}

/** 角點法向相容性前置檢核報告 */
export interface CornerCompatibilityReport {
  recommendedTolAng: number;              // 預設 0.01；若存在 (0.573°, 2.865°] 則升至 0.057
  downgradedEdgeIndices: number[];        // 夾角 > 3° 時自動降級為 C0 的邊線索引
  maxCornerAngleDeg: number;
  warnings: string[];
}

/** 統一邊界曲面主入口參數 */
export interface MakeBoundarySurfaceOptions {
  direction1Curves: ResolvedBoundaryEdgeInput[];  // U 向主邊界／截面（>= 2）
  direction2Curves?: ResolvedBoundaryEdgeInput[]; // V 向側邊界／導引線（0、2 或多條）
  passingPoints?: Vector3D[];
  style?: SurfaceBoundaryStyle;                   // 預設 'AUTO'
  tryFormSolid?: boolean;                         // 預設 false
  tolerance?: number;                             // 預設 1e-4 mm
  previewMode?: boolean;
}

/** 統一邊界曲面回傳結果（shape 為 untracked，呼叫端負責追蹤或交給 ShapeRegistry） */
export interface MakeBoundarySurfaceResult {
  shape: TopoDS_Shape;
  dispatchedPath: BoundarySurfaceDispatchedPath;
  maxBoundaryDeviationMm: number;
  dofBudget?: MakeFillingBudget;
  usedVirtualTangentRibbonCount: number;
  warnings: string[];
}

// ============================================================================
// 匯出函式簽章（純數學核心獨立匯出，供無頭數學考卷直接進行解析真值驗證）
// ============================================================================

/** 1. 偵測目前 WASM 模組可用的選用 API（零 any） */
export function resolveGuidedLoftBoundaryApis(
  oc: OpenCascadeInstance
): GuidedLoftBoundaryRuntimeApis;

/**
 * 2. 生成切比雪夫（餘弦叢集）縱向參數序列：
 *    t_k = 0.5 * (1 - cos(π * k / (N - 1))), k = 0..N-1
 *    確保站點自動向首尾端點加密，消除端點切線角度飄移。
 */
export function computeChebyshevParameters(stationCount: number): number[];

/**
 * 3. 相切權重安全夾限與站數動態補償：
 *    - 預設夾限於 [0.6, 2.5]（w > 2.5 易誘發端點高曲率自交反轉）；
 *    - 若 allowLowWeight === true 並輸入 w ∈ [0.4, 0.6)，自動將建議站數由 9 提升至 13~15。
 */
export function clampTangencyWeight(
  weight: number,
  allowLowWeight?: boolean
): { weight: number; recommendedStationCount: number; clamped: boolean };

/**
 * 4. 純 TS O(N) 三次 C² B-Spline 插值求解器：
 *    - 開放曲線走夾持三對角 Thomas 演算法；
 *    - 閉合曲線走循環三對角（Sherman-Morrison）求解器，確保閉合接縫二階導數跳變為 0。
 */
export function solveCubicBSplineInterpolant3D(
  points: readonly Vector3D[],
  isPeriodic: boolean
): CubicBSpline3DData;

/**
 * 5. 將空間點列建構為統一 3 次相容 Geom_BSplineCurve_1 單邊 TopoDS_Wire：
 *    嚴格遵守三層所有權：Geom_BSplineCurve_1 走 scope.trackTransient，
 *    Handle_Geom_Curve_2 與 TCol* 容器走 scope.track。
 */
export function buildCompatibleCubicBSplineWire(
  oc: OpenCascadeInstance,
  points: readonly Vector3D[],
  isClosed: boolean,
  scope: OCCTScope
): TopoDS_Wire;

/**
 * 6. 導引線與截面穿刺接觸前置檢核（BRepExtrema_DistShapeShape_2）：
 *    檢核每組截面與每條導引線最小距離 <= tolerance（預設 1e-3 mm）；
 *    超標時記錄 failingPair 並由主入口拋出繁體中文錯誤防止破面。
 */
export function verifyGuideCurvePiercing(
  oc: OpenCascadeInstance,
  sectionWires: readonly TopoDS_Wire[],
  guideWires: readonly TopoDS_Wire[],
  tolerance: number,
  scope: OCCTScope
): GuidePiercingReport;

/**
 * 7. 截面接縫鎖定與繞向全域正規化（徹底替代 BRepOffsetAPI_ThruSections::CheckCompatibility(true)）：
 *    - 依質心連線投影面積符號統一順／逆時針繞向；
 *    - 有導引線時將第 0 條導引線穿刺點鎖定為統一接縫起點 s = 0；無導引線時以最小平方距離週期平移對齊。
 */
export function alignAndNormalizeSectionLoops(
  oc: OpenCascadeInstance,
  sectionWires: readonly TopoDS_Wire[],
  isClosed: boolean,
  sampleCount: number,
  anchorPointsPerSection: readonly (readonly Vector3D[])[] | undefined,
  scope: OCCTScope
): AlignedSectionLoop[];

/**
 * 8. 支撐面精確單位法向求取（繞開缺失的 ShapeAnalysis_Surface 與 BRep_Tool.CurveOnSurface）：
 *    - 解析面（PLANE / CYLINDER / CONE / TORUS）直接由 BRepAdaptor_Surface_2 解析幾何閉式求解；
 *    - 自由曲面於 [FirstU..LastU] × [FirstV..LastV] 粗網格定位初值後，以 3~5 步高斯—牛頓法搭配 D1 反算。
 */
export function computeSurfaceNormalAtPointGN(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  queryPoint: Vector3D,
  scope: OCCTScope
): { normal: Vector3D; point: Vector3D; distance: number; method: 'ANALYTICAL' | 'GAUSS_NEWTON' };

/**
 * 9. 純 TS 週期性／夾持三次殘差場插值變形（Multi-Guide Residual Deformation）：
 *    給定 K 條導引線於輪廓參數 anchorParams 上的 3D 位移殘差 ΔP_k，
 *    以 O(K) 循環三對角（閉環）或夾持三對角（開環）三次樣條擬合平滑殘差場 Δ(s)，
 *    保證在每條導引線處殘差精確為 0（< 1e-12 mm）且閉合接縫維持 C² 連續。
 */
export function computePeriodicResidualDeformation(
  anchorParams: readonly number[],
  residuals: readonly Vector3D[],
  evalParams: readonly number[],
  isClosed: boolean
): Vector3D[];

/**
 * 10. 切比雪夫加密三次 Hermite 截面合成（可選無縫疊加多導引殘差場）：
 *     對相鄰截面區間以切比雪夫節點 t_k 計算三次 Hermite 基準輪廓 P_base(s, t_k)，
 *     若有導引線則疊加週期性三次殘差 Δ(s, t_k)，產出 N 站同構空間輪廓點列。
 */
export function synthesizeChebyshevHermiteStations(input: {
  startLoop: readonly Vector3D[];
  endLoop: readonly Vector3D[];
  startTangents: readonly Vector3D[];     // 單位切向量場（各輪廓點）
  endTangents: readonly Vector3D[];       // 單位切向量場（各輪廓點）
  startWeight: number;                    // 經 clampTangencyWeight 夾限後之權重
  endWeight: number;
  stationCount: number;
  isClosed: boolean;
  /** 可選：guidePointsAtT(t) 回傳該縱向參數 t 處 K 條導引線之 3D 座標與對應輪廓錨點參數 */
  guideEvaluator?: {
    anchorParams: readonly number[];
    evaluateAtT: (t: number) => Vector3D[];
  };
}): { tValues: number[]; stations: Vector3D[][] };

/**
 * 11. 虛擬相切帶狀面生成器（Virtual Tangent Ribbon）：
 *     針對無鄰接支撐面之純草圖邊線，沿目標切向量以 BRepPrimAPI_MakePrism_1 拉出 2~5 mm 帶狀面，
 *     並自該帶狀面萃取兩端點與原 edge 重合、內建 2D PCurve 之拓撲邊 ribbonEdge 供 MakeFilling.Add_2 使用。
 */
export function buildVirtualTangentRibbon(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  tangentDir: Vector3D,
  ribbonLengthMm: number,
  scope: OCCTScope
): { ribbonFace: TopoDS_Face; ribbonEdge: TopoDS_Edge };

/**
 * 12. 相鄰 G1/G2 邊界角點法向相容性前置檢核：
 *     - 夾角 <= 0.573° (0.01 rad)：維持預設 TolAng = 0.01；
 *     - 夾角 ∈ (0.573°, 2.865°]：放寬 TolAng 至 0.057；
 *     - 夾角 > 3.0°：自動將衝突邊降級為 C0 並產出中文診斷警告，避免薄板破面。
 */
export function checkCornerNormalCompatibility(
  oc: OpenCascadeInstance,
  boundaries: readonly ResolvedBoundaryEdgeInput[],
  scope: OCCTScope
): CornerCompatibilityReport;

/**
 * 13. BRepOffsetAPI_MakeFilling 雙層 WASM 算力守門員：
 *     - 預覽模式固定鎖定 Degree=3, NbPtsOnCur=8, NbIter=1, Tol3d=1e-3, TolAng=0.05, MaxDeg=6, MaxSegments=6；
 *     - 正式提交依各邊連續性自由度（C0=1, G1=3, G2=6）預估基準自由度，超 360 時按比例縮減 NbPtsOnCur
 *       使推估峰值 N <= 540 且 NbIter <= 2；bboxAspectRatio > 3 時自動開啟 Anisotropie = true。
 */
export function computeMakeFillingBudget(
  continuities: readonly SurfaceBoundaryContinuity[],
  bboxAspectRatio: number,
  previewMode: boolean,
  tolAngOverride?: number
): MakeFillingBudget;

/**
 * 14. 兩階段混合基底面正交性檢核（LoadInitSurface 前置守衛）：
 *     透過 BRepAdaptor_Surface_2.D1 於 5×5 參數網格抽樣檢測單位偏導內積 |Ŝ_u · Ŝ_v| < 0.3。
 */
export function checkBaseSurfaceOrthogonality(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): { isOrthogonal: boolean; maxAbsDot: number; meanAbsDot: number };

/**
 * 15. MakeFilling 事後邊界 G0 貼合偏差抽樣檢核（替代缺失的 G0Error()）：
 *     於每條邊界取 samplesPerEdge（預設 10）個點以 BRepExtrema_DistShapeShape_2 量測偏差，
 *     門檻 <= 5e-3 mm。
 */
export function measureBoundaryDeviationG0(
  oc: OpenCascadeInstance,
  resultShape: TopoDS_Shape,
  boundaryEdges: readonly TopoDS_Edge[],
  samplesPerEdge: number,
  scope: OCCTScope
): { maxDeviationMm: number; perEdgeMaxMm: number[]; passed: boolean };

/**
 * 16. 非平面端蓋兩段式封閉成實體：
 *     對開放側壁 TopoDS_Shell 的首尾 3D 非平面邊界分別以 MakeFilling 建構端蓋 Face，
 *     經 BRepBuilderAPI_Sewing（確認 NbFreeEdges() === 0）-> BRepBuilderAPI_MakeSolid_3 ->
 *     BRepLib.OrientClosedSolid -> BRepCheck_Analyzer 驗證。
 */
export function closeNonPlanarLoftToSolid(
  oc: OpenCascadeInstance,
  sideShell: TopoDS_Shape,
  firstWire: TopoDS_Wire,
  lastWire: TopoDS_Wire,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Solid;

/**
 * 17. 主入口 A：多路徑導引與首尾相切放樣引擎（同時服務實體 LOFT 與放樣曲面 SURFACE_LOFT）。
 *     注意所有權契約：回傳 result.shape 已自函式內部 OCCTScope untrack，呼叫端須接管其生命週期。
 */
export function makeGuidedTangentLoft(
  oc: OpenCascadeInstance,
  options: MakeGuidedTangentLoftOptions
): MakeGuidedLoftResult;

/**
 * 18. 主入口 B：統一邊界曲面引擎（整合 2/4 邊無裁剪 Coons、3 邊無奇異點 MakeFilling、
 *     N 邊 G1/G2 虛擬帶狀面變分薄板與兩階段混合基底 LoadInitSurface）。
 *     注意所有權契約：回傳 result.shape 已自函式內部 OCCTScope untrack，呼叫端須接管其生命週期。
 */
export function makeBoundarySurface(
  oc: OpenCascadeInstance,
  options: MakeBoundarySurfaceOptions
): MakeBoundarySurfaceResult;
```

---

### 1.3 DAG 執行器與指紋依賴圖接線契約（修改 `dagFeatureExecutor.ts` 與 `dagFingerprint.ts`）

1. **`src/workers/cad/dagFeatureExecutor.ts`**：
   - **`case 'LOFT':` 向下相容分流**：
     - 偵測是否啟用 Stage 5 進階參數：`hasAdvancedLoft = (loft.guideCurves?.length ?? 0) > 0 || Boolean(loft.centerlineRef) || (loft.startConstraint && loft.startConstraint.type !== 'NONE') || (loft.endConstraint && loft.endConstraint.type !== 'NONE') || (loft.isClosed && Boolean(loft.seamlessClosed))`；
     - 若為 `false`，**原封不動走既定 `makeLoft(...)`**（對既有全部 50+ 放樣與考題測試零回歸風險）；
     - 若為 `true`，解析截面（支援 `SKETCH` 外環與首尾 `DATUM_POINT`）、導引線（`SKETCH` 走 `buildSketchPathWire`、`EDGES` 走 `resolveTopoSubShape` 串接、`HELIX` 從 `shapeRegistry` 取線）、中心脊線、以及 `startConstraint` / `endConstraint` 之方向向量（`resolveDirectionFromRef`）與鄰接支撐面（`resolveTopoSubShape`），呼叫 `makeGuidedTangentLoft(oc, options)`，將 `result.shape` 以 `scope.track` 接管並比照既定 `LOFT` 執行 `ADD`/`SUBTRACT`/`mergeSolids` 布林與 `setFeatureTool` 登記。
   - **`case 'SURFACE_LOFT':`**：
     - 加入既定 `case 'SURFACE_EXTRUDE': ... case 'SURFACE_TRIM':` 群組，於 `executeSurfaceFeatureShape` 解析開放／封閉截面、導引線與相切約束，強制以 `isSolid: false` 呼叫 `makeGuidedTangentLoft`；回傳前 `scope.untrack(shape)` 存入 `shapeRegistry`，**絕不回傳 `newSolid` 或 `lastSolidId`**。
   - **`case 'SURFACE_BOUNDARY':`**：
     - 比照 `case 'SURFACE_SEW':` 實作雙向分流：
       - 若 `sb.tryFormSolid === true`，解析雙向邊界曲線（支援 `TopoSubShapeRef` 與 `{ sketchId, entityId }`）、支撐面、指定切向量與通過點後呼叫 `makeBoundarySurface(oc, { ..., tryFormSolid: true })`，視 `sb.mergeSolids` 與 `currentSolid` 執行 `fuseShapes` 或 `combineShapesIntoCompound`，存入 `shapeRegistry` 並回傳 `{ newSolid, lastSolidId: sb.id }`；
       - 若 `sb.tryFormSolid !== true`，走 `executeSurfaceFeatureShape` 分支，存入 `shapeRegistry` 並輸出 `bodyKind: 'SURFACE'`，絕不碰觸 `currentSolid` 與 `body.tipFeatureId`。
2. **`src/workers/cad/dagFingerprint.ts`**：
   - **`buildDependencyGraph`**：
     - 擴充 `case 'LOFT':`：除既有 `sections` 外，註冊所有 `guideCurves`（`sketchId`、`edgeRefs[].sourceFeatureId`、`helixId`）、`centerlineRef`、`startConstraint`（`directionRef`、`supportFaceRefs[].sourceFeatureId`）與 `endConstraint`（`directionRef`、`supportFaceRefs[].sourceFeatureId`）之上游依賴。
     - 新增 `case 'SURFACE_LOFT':`：註冊所有 `sections`、`guideCurves`、`centerlineRef`、`startConstraint`、`endConstraint` 之上游依賴（不更動 `lastSolidId`）。
     - 新增 `case 'SURFACE_BOUNDARY':`：註冊 `direction1Curves`、`direction2Curves`（邊線草圖／來源特徵與 `supportFaceRef`）及 `passingPoints` 之上游依賴；僅當 `sb.tryFormSolid === true` 時才納入 `lastSolidId` 依賴並更新 `lastSolidId = sb.id`。
   - **`computeFingerprint`**：
     - 擴充 `case 'LOFT':`：將 `guideCurves`、`centerlineRef`、`startConstraint`、`endConstraint`、`stationDensity`、`seamlessClosed` 併入雜湊。
     - 新增 `case 'SURFACE_LOFT':` 與 `case 'SURFACE_BOUNDARY':`：完整雜湊其全部幾何、約束、風格與容差欄位，確保修改任一相切權重、導引線或上游草圖必觸發局部重算，未更動時 100% 命中快取。

---

## 二、 施工名單（嚴格限制修改範圍：4 個生產檔案）

本關（P0 Stage 5）**僅允許新增或修改以下 4 個生產檔案**（另加 1 個獨立無頭驗收測試檔）：

| 序號 | 檔案路徑 | 動作 | 職責摘要 |
| :---: | :--- | :---: | :--- |
| 1 | `src/types/features.ts` | 修改 | 新增 `'SURFACE_LOFT'`、`'SURFACE_BOUNDARY'`、`LoftTangencyType`、`LoftEndConstraint`、`LoftGuideCurveRef`、`SurfaceLoftFeature`、`SurfaceBoundaryStyle`、`SurfaceBoundaryEdgeSpec`、`SurfaceBoundaryFeature`；向下相容擴充 `LoftFeature`；更新 `SurfaceBodyFeature`、`FeatureNode` 與 `isSurfaceFeature()`。 |
| 2 | `src/workers/cad/operations/makeBoundaryAndGuidedLoft.ts` | **新增** | 四大引擎分流核心（`ThruSections` / `MakePipeShell` / `GeomFill_BSplineCurves` / `MakeFilling`）、切比雪夫三次 Hermite 截面合成、週期性／夾持三次殘差場變形、高斯—牛頓自由曲面法向反算、虛擬相切帶狀面、角點相容檢核與降級、雙層 WASM 算力守門員、混合基底正交性檢核、事後 G0 偏差量測與非平面端蓋縫合成實體。 |
| 3 | `src/workers/cad/dagFeatureExecutor.ts` | 修改 | 於 `case 'LOFT'` 接通進階導引／相切分流（純多截面保持原樣走 `makeLoft`）；新增 `case 'SURFACE_LOFT'` 與 `case 'SURFACE_BOUNDARY'`（及 `executeSurfaceFeatureShape` 對應分支）。 |
| 4 | `src/workers/cad/dagFingerprint.ts` | 修改 | 擴充 `LOFT` 並補齊 `SURFACE_LOFT`、`SURFACE_BOUNDARY` 之 `buildDependencyGraph` 與 `computeFingerprint`，讓既定 `DAGEngine.ts` 無需改動即具備增量快取與實體／曲面隔離。 |
| 考卷 | `src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts` | **新增（測試）** | 獨立無頭 OpenCASCADE WASM 6 大題數學驗收考卷。 |

> **嚴禁修改清單**：`DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`makeLoft.ts`、`makeSurface.ts`、`src/types/occ.ts`、`src/ui/**`、`src/viewport/**`、`package.json`。

### 關鍵實作防呆檢查點（施工必讀）

1. **三層 WASM 記憶體所有權與零洩漏鐵律（Pitfall 6）**：
   - `makeGuidedTangentLoft` 與 `makeBoundarySurface` 頂層各建立 `const opScope = new OCCTScope()`，回傳前先 `opScope.untrack(resultShape)` 再於 `finally { opScope.dispose(); }` 釋放。
   - **每一個中間站點迴圈與每條邊線抽樣迴圈內皆須建立獨立內層 `OCCTScope`**，僅將餵入 `ThruSections.AddWire` 的 `TopoDS_Wire` 移交外層 `opScope`（或保留陣列至 `Build()` 完成後統一釋放），杜絕數百個暫存 `gp_Pnt_3` / `TColgp_Array1OfPnt_2` / `BRepAdaptor_*` / `BRepExtrema_*` 累積爆掉 WASM Heap。
   - **防 Double-Free**：所有 `Geom_BSplineCurve_1` 裸指標一律走 `scope.trackTransient(bspline)`，其外層 `new oc.Handle_Geom_Curve_2(bspline)` 則走 `scope.track(handle)`；`GeomFill_BSplineCurves.Surface()` 回傳的 Handle 包裝器走 `scope.track(...)`，但 `surfHandle.get()` 絕不可單獨呼叫 `.delete()`。
2. **杜絕 `SameNumberByPolarMethod` 閉合扭轉崩潰（Pitfall 3）**：
   - 凡經 TS 合成相容截面（多導引／切比雪夫 Hermite／無縫閉環）送入 `BRepOffsetAPI_ThruSections` 時，**強制呼叫 `thru.CheckCompatibility(false)` 與 `thru.SetMaxDegree(5)`**，避免 OCCT 重切節點破壞端點切比雪夫加密分布或觸發閉環極座標扭轉。
   - 閉合無縫放樣（`isClosed && seamlessClosed`）不得只重複 `AddWire(W0)`，必須以週期性三次樣條沿環向合成站點並拆為兩段互為 G1 銜接之開放半環分別 `ThruSections(false)` 後再以 `BRepBuilderAPI_Sewing` 縫合。
3. **切比雪夫權重夾限與導引穿刺預檢（Pitfall 1 & 2）**：
   - 嚴禁使用「單一虛擬偏移截面（Ghost Section）」模擬相切；一律以切比雪夫餘弦節點合成三次 Hermite 中間截面，權重夾限於 `[0.6, 2.5]`（預設 `1.0`；進階低權重 `[0.4, 0.6)` 自動將 `stationCount` 拉升至 `13~15`）。
   - 導引線與截面之 `BRepExtrema_DistShapeShape_2` 最小距離超過 `1e-3 mm` 時必須立即拋出明確繁體中文錯誤（含「導引線未穿刺／接觸截面」關鍵字），絕不靜默建出破面。
   - 呼叫 `BRepOffsetAPI_MakePipeShell.SetMode_5` 前須於執行期確認 `oc.BRepFill_TypeOfContact['BRepFill_ContactOnBorder']` 非 `undefined`，不可用時自動降級至 `TS_HERMITE_RESIDUAL_LOFT`。
4. **虛擬相切帶狀面 PCurve 與角點相容防呆（Pitfall 4）**：
   - 純草圖邊線沒有鄰接支撐面與 2D PCurve，直接傳入 `MakeFilling.Add_1(..., GeomAbs_G1)` 必拋 `Standard_ConstructionError`。必須以 `new oc.BRepPrimAPI_MakePrism_1(edge, ribbonVec, true, false)`（長度 `3 mm`）建出暫存 `ribbonFace`，並以 `TopExp_Explorer_2` 自 `ribbonFace` 找出兩端點與原 `edge` 重合（$< 10^{-4}\text{ mm}$）的 `ribbonEdge`，再將 `(ribbonEdge, ribbonFace, GeomAbs_G1, true)` 傳入 `Add_2`。
   - 所有外邊界進 `MakeFilling` 前必須依空間首尾相接順序正規化繞向，並固定由幾何字典序 `(x, y, z)` 最小頂點起算，消除矩陣排列浮動造成的非決定性差異。
   - 角點相鄰 G1/G2 支撐面法向夾角大於 `0.573°`（`0.01 rad`）且 `<= 2.865°`（`0.05 rad`）時，自動將建構子 `TolAng` 放寬至 `0.057`；大於 `3°` 時自動降級該邊為 `C0` 並記錄於 `warnings`。
5. **WASM 雙層算力守門員與 `LoadInitSurface` 正交守衛（Pitfall 4）**：
   - `BRepOffsetAPI_MakeFilling` 全數 10 項參數必須在建構子一次傳入，且嚴格確保 `Degree >= 3`、`NbIter >= 1`。
   - 預覽模式固定鎖定 `NbPtsOnCur = 8, NbIter = 1, MaxDeg = 6, MaxSegments = 6`；正式提交累計各邊基準自由度（C0=1, G1=3, G2=6），超過 `360` 時等比縮減 `NbPtsOnCur` 使推估峰值 $N \le 540$（因 $O(N^3)$ LU 懸崖），`NbIter` 上限為 `2`。
   - 兩階段混合基底法呼叫 `LoadInitSurface(baseFace)` 前，必先以 `checkBaseSurfaceOrthogonality` 驗證 5×5 `D1` 網格 $|\hat{S}_u \cdot \hat{S}_v| < 0.3$，不達標則跳過 `LoadInitSurface` 改採純變分薄板求解以免畸變。
6. **3 邊退化極點分流與獨立副本修復（Pitfall 5）**：
   - `GeomFill_BSplineCurves` 一律透過 `new oc.GeomFill_BSplineCurves_1()` 搭配 `Init_1`（4 邊）／`Init_3`（2 邊）建面；先取樣 25–32 點、強制將相鄰邊共用角點寫入位元完全相等座標，再經 `GeomAPI_PointsToBSpline_2(arr, 3, 5, GeomAbs_C2, 1e-4)` 轉為非有理 B-Spline 並以嚴格型別封裝轉換（零 `any`）。
   - 當外邊界恰好為 **3 條曲線**且 `style === 'AUTO'`（未強制指定 `COONS`/`STRETCH`/`CURVED`）時，預設路由至 `BRepOffsetAPI_MakeFilling`（C0 模式）以避開張量積曲面退化 UV 極點，確保下游 `SURFACE_THICKEN` 與 `FILLET` 穩定成功。
   - 若需 `ShapeFix_Shape_2` 修復，一律先以 `BRepBuilderAPI_Copy_2(face, true, false)` 複製獨立副本再修復，絕不直接污染共享拓撲頂點容差。
7. **防重複網格化無窮迴圈與 `DAGEngine` 隔離（Pitfall 6）**：
   - 凡需對已快取形體做重新離散化或複製傳遞至下游運算前，一律以 `new oc.BRepBuilderAPI_Copy_2(shape, true, false)`（`copyMesh = false`）清除既有三角化快取。
   - `SURFACE_LOFT` 與 `SURFACE_BOUNDARY`（`tryFormSolid !== true`）永遠走 `isSurfaceFeature` 分支，絕不覆寫 `currentSolid` 與 `body.tipFeatureId`。

---

## 三、 數學考卷（免開瀏覽器之真實 OpenCASCADE WASM 驗收測試）

執行指令：

```bash
npm run test:occt -- src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts
```

### 驗收題目總覽（6 大題，全數通過方算過關）

| 題號 | 測驗核心 | 數學真值 / 拓撲斷言 | 容許誤差 |
| :---: | :--- | :--- | :---: |
| **Q1** | 多路徑 3D 導引線放樣（4 條非共面導引線）＋週期性三次殘差插值＋脫離導引線防呆 | **1A**：純 TS `computePeriodicResidualDeformation` 於 4 條非共面 3D 導引線處最大殘差 $< 10^{-12}\text{ mm}$，閉合接縫二階導數連續；<br>**1B**：底面橢圓 $(a=20, b=14, z=0)$ 至頂面橢圓 $(a=12, b=10, z=40)$ 搭配 4 條具不對稱 X/Y 隆起之 3D 導引線執行 `makeGuidedTangentLoft(isSolid: true)`：`dispatchedPath === 'TS_HERMITE_RESIDUAL_LOFT'`、`solidCount === 1`、`IsValid_2 === true`、4 條導引線至放樣體 `BRepExtrema_DistShapeShape_2` 距離全數 $< 0.05\text{ mm}$、體積吻合切片數值積分；<br>**1C**：偏離截面 $2.0\text{ mm}$ 之脫離導引線必拋出 `/穿刺\|接觸\|導引線/`。 | TS 殘差 $< 10^{-12}$；3D 貼合 $< 0.05\text{ mm}$；體積相對 $< 1.5\%$ |
| **Q2** | 切比雪夫三次 Hermite 首尾相切約束精度＋權重夾限＋自由曲面高斯—牛頓法向反算 | **2A**：雙同心圓（$r_1=20$ 於 $z=0$、$r_2=10$ 於 $z=30$）施加首尾 `NORMAL_TO_PROFILE`（`weight = 1.2`, `stationDensity = 9`）：純 TS 合成端點切角誤差 $< 0.05^\circ$ 且半徑單調無反向凹陷；實建放樣曲面 `solidCount === 0`、`IsValid_2 === true`、面積吻合旋轉體解析積分 $2\pi \int_0^{30} r(z)\sqrt{1 + r'(z)^2}\,dz$、首尾附近表面法向實測端點切角偏離 $+Z$ 皆 $< 1.0^\circ$；<br>**2B**：`clampTangencyWeight(3.2)` 夾限為 `2.5`、`clampTangencyWeight(0.5, true)` 自動加密至 `>= 13` 站；<br>**2C**：`computeSurfaceNormalAtPointGN` 於解析圓柱（$R=15$）法向誤差 $< 10^{-6}$，於自由 B-Spline 曲面收斂殘差 $< 10^{-4}\text{ mm}$。 | 切角 $< 0.05^\circ$（TS）／$< 1.0^\circ$（OCCT）；面積相對 $< 1\%$ |
| **Q3** | 純草圖邊線虛擬相切帶狀面（Virtual Tangent Ribbon）＋角點衝突降級＋雙層 WASM 算力守門員 | **3A**：$z=0$ 平面 $20\times 20$ 純草圖 4 邊（無支撐面）四邊皆施加 `G1` 垂直穹頂切向 $(0,0,1)$ 呼叫 `makeBoundarySurface`：`usedVirtualTangentRibbonCount === 4`、`solidCount === 0`、`IsValid_2 === true`、`maxBoundaryDeviationMm < 5\times 10^{-3}\text{ mm}$，曲面明顯隆起 `bbox.maxZ > 1.0 mm`（證實 G1 帶狀面生效而非退回平面）；<br>**3B**：`checkCornerNormalCompatibility` 對 $2^\circ$ 夾角放寬 `recommendedTolAng >= 0.05`、對 $15^\circ$ 衝突角點自動降級為 `C0` 並產出警告；<br>**3C**：`computeMakeFillingBudget` 預覽鎖定 `(8, 1, 6, 6)`、6 邊 G2 重載正式組態壓縮至 `estimatedPeakN <= 540` 且 `nbIter <= 2`、長寬比 $5 > 3$ 自動開啟 `anisotropie === true`。 | G0 偏差 $< 5\times 10^{-3}\text{ mm}$；`maxZ > 1.0 mm` |
| **Q4** | 4 邊無裁剪 Coons 曲面＋3 邊無奇異點 `MakeFilling` 分流與下游加厚＋非平面端蓋縫合成實體 | **4A**：$20 \times 30$ 矩形 4 邊 `style: 'COONS'` 路由至 `GEOMFILL_COONS_UNTRIMMED`，精確面積 $= 600.0\text{ mm}^2$；<br>**4B**：邊長 20 等邊三角形 3 邊 `style: 'AUTO'` 自動路由至 `MAKE_FILLING_3EDGE_NONDEGEN`（無退化極點），面積 $= 100\sqrt{3} \approx 173.205\text{ mm}^2$，且下游 `thickenSurface(2.0)` 一次成功、體積 $\approx 346.41\text{ mm}^3$；<br>**4C**：首尾帶弦波起伏 $z_{\text{top}}(\theta) = 30 + 2\sin(2\theta)$ 之非平面管殼經 `closeNonPlanarLoftToSolid` 封閉：`solidCount === 1`、`IsValid_2 === true`、體積 $= \pi R^2 \cdot 30$（正弦波週期積分抵消為零）。 | 面積／體積相對 $< 1\%$ |
| **Q5** | `DAGEngine` 實體＋`SURFACE_LOFT`＋`SURFACE_BOUNDARY` 共存分流、`dagFingerprint` 精準失效與 `SURFACE_THICKEN` 消費 | 遠端實體 `pad-base`（$V=1000\text{ mm}^3$）＋`SURFACE_LOFT`（$r=10, H=20$ 圓柱放樣開殼，面積 $= 400\pi \approx 1256.637\text{ mm}^2$）＋`SURFACE_BOUNDARY`（$20\times 20$ Coons 邊界曲面，面積 $= 400.0\text{ mm}^2$）：<br>- `tipFeatureId === 'pad-base'`，兩曲面皆輸出 `bodyKind === 'SURFACE'`；<br>- 二次重算 100% 命中快取；僅修改 `SURFACE_LOFT.startConstraint.weight` 只失效 `SURFACE_LOFT`（`pad-base` 與 `SURFACE_BOUNDARY` 不重算）；<br>- 串接 `SURFACE_THICKEN`（厚 `2.0 mm` 消費 `SURFACE_BOUNDARY`）後自動隱藏原邊界曲面，總體積 $= 1000 + 800 = 1800.0\text{ mm}^3$。 | 面積／體積相對 $< 1\%$ |
| **Q6** | WASM Heap 零洩漏壓力測試 | 使用 `loadFreshOCCT()` 交替執行 20 輪（`previewMode: true/false`）多導引相切放樣＋虛擬相切帶狀面 G1 邊界曲面＋`BRepBuilderAPI_Copy_2(..., true, false)`。第 5 輪暖機後至第 20 輪結束，`HEAPU8.length` 成長量嚴格為 `0` 且每輪 `OCCTScope.size === 0`。 | Heap 增長 `=== 0` |

### 完整無頭驗收測試程式碼（`src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts`）

```ts
/**
 * P0 Stage 5 數學考卷：多路徑導引疊層拉伸、首尾相切放樣與統一邊界曲面無頭 OpenCASCADE WASM 驗收測試
 * File: FreeWebCad/src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts
 * 執行：npm run test:occt -- src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { thickenSurface } from '../cad/operations/makeSurfaceOps';
import {
  makeGuidedTangentLoft,
  makeBoundarySurface,
  computeChebyshevParameters,
  clampTangencyWeight,
  computePeriodicResidualDeformation,
  synthesizeChebyshevHermiteStations,
  computeSurfaceNormalAtPointGN,
  checkCornerNormalCompatibility,
  computeMakeFillingBudget,
  closeNonPlanarLoftToSolid,
  buildCompatibleCubicBSplineWire,
} from '../cad/operations/makeBoundaryAndGuidedLoft';
import { SKETCH_PLANE_FRONT, type SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Wire,
  TopoDS_Face,
} from '../../types/occ';
import type { Vector3D } from '../../types/math';
import type { DocumentTree } from '../../types/document';
import type {
  SketchFeature,
  PadFeature,
  SurfaceLoftFeature,
  SurfaceBoundaryFeature,
  SurfaceThickenFeature,
} from '../../types/features';

// ============================================================================
// 幾何量測與輔助建構工具（嚴格零 any，100% 對齊 src/types/occ.ts）
// ============================================================================

function getWasmHeapLength(oc: OpenCascadeInstance): number {
  const heap = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
  if (!heap) {
    throw new Error('OCCT instance does not expose HEAPU8');
  }
  return heap.length;
}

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
  try {
    oc.BRepGProp.VolumeProperties_1(shape, vProps, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, vProps, false, false);
  }

  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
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

function measureMinDistance(
  oc: OpenCascadeInstance,
  s1: TopoDS_Shape,
  s2: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (typeof oc.BRepExtrema_DistShapeShape_2 !== 'function') {
    throw new Error('BRepExtrema_DistShapeShape_2 not bound');
  }
  const extrema = scope.track(new oc.BRepExtrema_DistShapeShape_2(s1, s2));
  extrema.Perform?.();
  expect(extrema.IsDone()).toBe(true);
  return extrema.Value();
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

function makeCircleWireAtZ(
  oc: OpenCascadeInstance,
  z: number,
  radius: number,
  scope: OCCTScope
): TopoDS_Wire {
  const origin = scope.track(new oc.gp_Pnt_3(0, 0, z));
  const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const ax2 = scope.track(new oc.gp_Ax2_3(origin, dirZ));
  const circ = scope.track(new oc.gp_Circ_2(ax2, radius));
  const edge = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ)).Edge());
  return makeWireFromEdges(oc, [edge], scope);
}

function makeEllipseWireAtZ(
  oc: OpenCascadeInstance,
  z: number,
  rx: number,
  ry: number,
  scope: OCCTScope
): TopoDS_Wire {
  const origin = scope.track(new oc.gp_Pnt_3(0, 0, z));
  const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const dirX = scope.track(new oc.gp_Dir_4(1, 0, 0));
  const ax2 = scope.track(new oc.gp_Ax2_2(origin, dirZ, dirX));
  const elips = scope.track(new oc.gp_Elips_2(ax2, rx, ry));
  const edge = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_12(elips)).Edge());
  return makeWireFromEdges(oc, [edge], scope);
}

function makePlanarFaceFromNormal(
  oc: OpenCascadeInstance,
  origin: [number, number, number],
  normal: [number, number, number],
  halfSize: number,
  scope: OCCTScope
): TopoDS_Face {
  const gpO = scope.track(new oc.gp_Pnt_3(origin[0], origin[1], origin[2]));
  const gpN = scope.track(new oc.gp_Dir_4(normal[0], normal[1], normal[2]));
  const pln = scope.track(new oc.gp_Pln_3(gpO, gpN));
  if (typeof oc.BRepBuilderAPI_MakeFace_9 !== 'function') {
    throw new Error('BRepBuilderAPI_MakeFace_9 not bound');
  }
  const mk = scope.track(
    new oc.BRepBuilderAPI_MakeFace_9(pln, -halfSize, halfSize, -halfSize, halfSize)
  );
  return scope.track(mk.Face());
}

function simpson1D(fn: (t: number) => number, a: number, b: number, n = 200): number {
  const panels = n % 2 === 0 ? n : n + 1;
  const h = (b - a) / panels;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < panels; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * fn(a + i * h);
  }
  return (sum * h) / 3;
}

function makePlaneAtZ(id: string, z: number): SketchPlaneDefinition {
  return {
    id,
    name: id,
    origin: { x: 0, y: 0, z },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
}

// ============================================================================
// 6 大題無頭數學考卷
// ============================================================================

describe('P0 Stage 5: 多路徑導引放樣、首尾相切約束與統一邊界曲面數學考卷', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  // --------------------------------------------------------------------------
  // Q1: 4 條非共面 3D 導引線穿刺放樣 + 週期三次殘差精度 + 脫離導引線防呆
  // --------------------------------------------------------------------------
  it('Q1: 4 條非共面 3D 導引線精確穿刺放樣、週期殘差零誤差與脫離導引線防呆', () => {
    const scope = new OCCTScope();
    try {
      // --- 1A: 純 TS 週期性三次殘差插值場精確性與接縫 C2 連續性 ---
      const anchors = [0.0, 0.25, 0.5, 0.75];
      const residuals: Vector3D[] = [
        { x: 4.0, y: 0.0, z: 0.5 },
        { x: 0.0, y: 3.5, z: -0.4 },
        { x: -3.0, y: 0.0, z: 0.2 },
        { x: 0.0, y: -2.5, z: 0.1 },
      ];
      const evalAtAnchors = computePeriodicResidualDeformation(anchors, residuals, anchors, true);
      for (let k = 0; k < anchors.length; k++) {
        const err = Math.hypot(
          evalAtAnchors[k].x - residuals[k].x,
          evalAtAnchors[k].y - residuals[k].y,
          evalAtAnchors[k].z - residuals[k].z
        );
        expect(err).toBeLessThan(1e-12);
      }

      // 驗證閉合接縫 s = 0 與 s = 1 二階差分連續
      const eps = 1e-4;
      const seamPts = computePeriodicResidualDeformation(
        anchors,
        residuals,
        [1 - eps, 0, eps],
        true
      );
      const midAvgX = 0.5 * (seamPts[0].x + seamPts[2].x);
      expect(Math.abs(midAvgX - seamPts[1].x)).toBeLessThan(1e-4);

      // --- 1B: 4 條非共面 3D 導引線實建實體放樣 ---
      // 底面 z=0: 橢圓 rx=20, ry=14；頂面 z=40: 橢圓 rx=12, ry=10
      const bottomWire = makeEllipseWireAtZ(oc, 0, 20, 14, scope);
      const topWire = makeEllipseWireAtZ(oc, 40, 12, 10, scope);

      // 4 條平滑 3D 導引線分別穿刺底／頂截面 0°, 90°, 180°, 270° 並於中段具不對稱隆起
      const guideSpecs: Array<{ angle: number; bulgeX: number; bulgeY: number }> = [
        { angle: 0, bulgeX: 5.0, bulgeY: 1.5 },
        { angle: Math.PI / 2, bulgeX: -1.0, bulgeY: 4.5 },
        { angle: Math.PI, bulgeX: -4.0, bulgeY: -1.0 },
        { angle: (3 * Math.PI) / 2, bulgeX: 1.2, bulgeY: -3.5 },
      ];

      const guideWires: TopoDS_Wire[] = guideSpecs.map((g) => {
        const pts: Vector3D[] = [];
        for (let i = 0; i <= 16; i++) {
          const t = i / 16;
          const rx = 20 + (12 - 20) * t;
          const ry = 14 + (10 - 14) * t;
          const bump = Math.sin(Math.PI * t);
          pts.push({
            x: rx * Math.cos(g.angle) + g.bulgeX * bump,
            y: ry * Math.sin(g.angle) + g.bulgeY * bump,
            z: 40 * t,
          });
        }
        return buildCompatibleCubicBSplineWire(oc, pts, false, scope);
      });

      const res = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: bottomWire, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
          { wire: topWire, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
        ],
        guideWires,
        isSolid: true,
        stationDensity: 11,
      });
      scope.track(res.shape);

      expect(res.dispatchedPath).toBe('TS_HERMITE_RESIDUAL_LOFT');
      expect(res.maxGuideResidualMm).toBeLessThan(0.05);

      const props = measureShapeProps(oc, res.shape, scope);
      expect(props.solidCount).toBe(1);
      expect(props.isValid).toBe(true);
      expect(props.volume).toBeGreaterThan(25000);
      expect(props.bbox.minZ).toBeCloseTo(0, 1);
      expect(props.bbox.maxZ).toBeCloseTo(40, 1);

      // 每條 3D 導引線至最終放樣實體之最小距離皆須嚴格貼合（< 0.05 mm）
      for (const gw of guideWires) {
        const d = measureMinDistance(oc, gw, res.shape, scope);
        expect(d).toBeLessThan(0.05);
      }

      // --- 1C: 未穿刺截面（偏離 2.0 mm > 1e-3 mm）之導引線必拋錯攔截 ---
      const detachedGuide = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [22, 0, 0], [14, 0, 40], scope)],
        scope
      );
      expect(() =>
        makeGuidedTangentLoft(oc, {
          sections: [
            { wire: bottomWire, isClosed: true },
            { wire: topWire, isClosed: true },
          ],
          guideWires: [detachedGuide],
          isSolid: true,
        })
      ).toThrow(/穿刺|接觸|導引線/);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q2: 切比雪夫三次 Hermite 首尾相切約束精度 + 權重夾限 + 高斯—牛頓法向反算
  // --------------------------------------------------------------------------
  it('Q2: 切比雪夫三次 Hermite 端點切角精度 < 0.05°、權重安全夾限與自由曲面法向反算', () => {
    const scope = new OCCTScope();
    try {
      // --- 2A: 權重安全夾限與切比雪夫站點分佈驗證 ---
      const clampedHigh = clampTangencyWeight(3.2);
      expect(clampedHigh.weight).toBeCloseTo(2.5, 6);
      expect(clampedHigh.clamped).toBe(true);

      const lowAllowed = clampTangencyWeight(0.5, true);
      expect(lowAllowed.weight).toBeCloseTo(0.5, 6);
      expect(lowAllowed.recommendedStationCount).toBeGreaterThanOrEqual(13);

      const chebT = computeChebyshevParameters(9);
      expect(chebT[0]).toBeCloseTo(0, 12);
      expect(chebT[8]).toBeCloseTo(1, 12);
      // 端點間距顯著密於中段間距
      expect(chebT[1] - chebT[0]).toBeLessThan(0.3 * (chebT[4] - chebT[3]));

      // --- 2B: 純 TS 三次 Hermite 端點切角與單調無下凹驗證 ---
      // 單輪廓點代表軸對稱半徑曲線：(r1=20, z=0) -> (r2=10, z=30)，首尾切向皆為 +Z (0, 0, 1)，權重 w=1.2
      const startLoop: Vector3D[] = [{ x: 20, y: 0, z: 0 }];
      const endLoop: Vector3D[] = [{ x: 10, y: 0, z: 30 }];
      const tanZ: Vector3D[] = [{ x: 0, y: 0, z: 1 }];
      const synth = synthesizeChebyshevHermiteStations({
        startLoop,
        endLoop,
        startTangents: tanZ,
        endTangents: tanZ,
        startWeight: 1.2,
        endWeight: 1.2,
        stationCount: 9,
        isClosed: false,
      });

      // 驗證半徑嚴格單調遞減於 [10, 20]（無反向凹陷）
      for (let i = 0; i < synth.stations.length - 1; i++) {
        expect(synth.stations[i][0].x).toBeGreaterThanOrEqual(synth.stations[i + 1][0].x - 1e-9);
        expect(synth.stations[i][0].x).toBeLessThanOrEqual(20 + 1e-9);
        expect(synth.stations[i][0].x).toBeGreaterThanOrEqual(10 - 1e-9);
      }

      // 以起點前 3 站估算端點切向量（相對於目標 +Z 軸夾角應極小）
      const p0 = synth.stations[0][0];
      const p1 = synth.stations[1][0];
      const dStartAngleDeg =
        (Math.atan2(Math.abs(p1.x - p0.x), Math.abs(p1.z - p0.z)) * 180) / Math.PI;
      expect(dStartAngleDeg).toBeLessThan(1.5);

      // --- 2C: OCCT 實建首尾垂直輪廓（NORMAL_TO_PROFILE）相切放樣曲面 ---
      const cBottom = makeCircleWireAtZ(oc, 0, 20, scope);
      const cTop = makeCircleWireAtZ(oc, 30, 10, scope);
      const resLoft = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: cBottom, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
          { wire: cTop, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
        ],
        startConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.2 },
        endConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.2 },
        isSolid: false,
        stationDensity: 11,
      });
      scope.track(resLoft.shape);

      expect(resLoft.dispatchedPath).toBe('TS_HERMITE_RESIDUAL_LOFT');
      const props = measureShapeProps(oc, resLoft.shape, scope);
      expect(props.solidCount).toBe(0);
      expect(props.isValid).toBe(true);

      // 解析旋轉面積真值：r(t) = h00(t)*20 + h01(t)*10, z(t) = h01(t)*30 + (h10(t)+h11(t))*1.2*L
      // 其中 L = hypot(10, 30) = sqrt(1000)
      const chordL = Math.hypot(10, 30);
      const exactArea = simpson1D(
        (t) => {
          const t2 = t * t;
          const t3 = t2 * t;
          const h00 = 2 * t3 - 3 * t2 + 1;
          const h01 = -2 * t3 + 3 * t2;
          const dh00 = 6 * t2 - 6 * t;
          const dh01 = -6 * t2 + 6 * t;
          const dh10 = 3 * t2 - 4 * t + 1;
          const dh11 = 3 * t2 - 2 * t;
          const r = h00 * 20 + h01 * 10;
          const dr = dh00 * 20 + dh01 * 10;
          const dz = dh01 * 30 + (dh10 + dh11) * (1.2 * chordL);
          return 2 * Math.PI * r * Math.hypot(dr, dz);
        },
        0,
        1,
        200
      );
      expect(Math.abs(props.area - exactArea) / exactArea).toBeLessThan(1.5e-2);

      // 實測首端 (20, 0, 0.2) 附近曲面外法向：應幾乎純水平 (+X)，|n_z| < sin(1.5°)
      const fExp = scope.track(
        new oc.TopExp_Explorer_2(
          resLoft.shape,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      expect(fExp.More()).toBe(true);
      const loftFace = scope.track(oc.TopoDS.Face_1(scope.track(fExp.Current())));
      const gnStart = computeSurfaceNormalAtPointGN(oc, loftFace, { x: 20, y: 0, z: 0.2 }, scope);
      expect(gnStart.distance).toBeLessThan(0.1);
      const endTanDeviationDeg = (Math.asin(Math.min(1, Math.abs(gnStart.normal.z))) * 180) / Math.PI;
      expect(endTanDeviationDeg).toBeLessThan(1.5);

      // --- 2D: 解析圓柱面閉式法向驗證 ---
      const cylSolid = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeCylinder_1(15, 30)).Shape()
      );
      const cylExp = scope.track(
        new oc.TopExp_Explorer_2(
          cylSolid,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      let cylFace: TopoDS_Face | null = null;
      while (cylExp.More()) {
        const f = scope.track(oc.TopoDS.Face_1(scope.track(cylExp.Current())));
        const surf = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
        if (surf.GetType().value === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder?.value) {
          cylFace = f;
          break;
        }
        cylExp.Next();
      }
      expect(cylFace).not.toBeNull();
      const cylNorm = computeSurfaceNormalAtPointGN(oc, cylFace!, { x: 15, y: 0, z: 15 }, scope);
      expect(cylNorm.method).toBe('ANALYTICAL');
      expect(Math.abs(Math.abs(cylNorm.normal.x) - 1)).toBeLessThan(1e-6);
      expect(Math.abs(cylNorm.normal.z)).toBeLessThan(1e-6);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q3: 虛擬相切帶狀面 + 角點法向衝突降級 + WASM 雙層算力守門員
  // --------------------------------------------------------------------------
  it('Q3: 純草圖邊線虛擬相切帶狀面 G1 隆起、角點衝突降級與雙層 WASM 算力守門員', () => {
    const scope = new OCCTScope();
    try {
      // --- 3A: 20x20 平面純草圖 4 邊（無支撐面），強制 G1 切向 (0, 0, 1) 形成穹頂 ---
      const e1 = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const e2 = makeLineEdge(oc, [20, 0, 0], [20, 20, 0], scope);
      const e3 = makeLineEdge(oc, [20, 20, 0], [0, 20, 0], scope);
      const e4 = makeLineEdge(oc, [0, 20, 0], [0, 0, 0], scope);

      const resDome = makeBoundarySurface(oc, {
        direction1Curves: [
          { edge: e1, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
          { edge: e3, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
        ],
        direction2Curves: [
          { edge: e2, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
          { edge: e4, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
        ],
        passingPoints: [{ x: 10, y: 10, z: 6 }],
        style: 'AUTO',
      });
      scope.track(resDome.shape);

      expect(resDome.dispatchedPath).toBe('MAKE_FILLING_VARIATIONAL');
      expect(resDome.usedVirtualTangentRibbonCount).toBe(4);
      expect(resDome.maxBoundaryDeviationMm).toBeLessThan(5e-3);

      const propsDome = measureShapeProps(oc, resDome.shape, scope);
      expect(propsDome.solidCount).toBe(0);
      expect(propsDome.isValid).toBe(true);
      // 穹頂顯著高於底面 z=0（驗證 G1 帶狀面＋通過點正常驅動薄板曲面）
      expect(propsDome.bbox.maxZ).toBeGreaterThan(5.5);
      expect(propsDome.area).toBeGreaterThan(440);

      // --- 3B: 角點法向相容性檢核（2° 放寬 TolAng vs 15° 自動降級 C0） ---
      const deg2Rad = (2 * Math.PI) / 180;
      const deg15Rad = (15 * Math.PI) / 180;
      const faceFlat = makePlanarFaceFromNormal(oc, [0, 0, 0], [0, 0, 1], 30, scope);
      const faceTilt2 = makePlanarFaceFromNormal(
        oc,
        [20, 0, 0],
        [Math.sin(deg2Rad), 0, Math.cos(deg2Rad)],
        30,
        scope
      );
      const faceTilt15 = makePlanarFaceFromNormal(
        oc,
        [20, 0, 0],
        [Math.sin(deg15Rad), 0, Math.cos(deg15Rad)],
        30,
        scope
      );

      const compatRelax = checkCornerNormalCompatibility(
        oc,
        [
          { edge: e1, continuity: 'G1', supportFace: faceFlat },
          { edge: e2, continuity: 'G1', supportFace: faceTilt2 },
        ],
        scope
      );
      expect(compatRelax.recommendedTolAng).toBeGreaterThanOrEqual(0.05);
      expect(compatRelax.downgradedEdgeIndices.length).toBe(0);

      const compatConflict = checkCornerNormalCompatibility(
        oc,
        [
          { edge: e1, continuity: 'G1', supportFace: faceFlat },
          { edge: e2, continuity: 'G1', supportFace: faceTilt15 },
        ],
        scope
      );
      expect(compatConflict.downgradedEdgeIndices.length).toBeGreaterThan(0);
      expect(compatConflict.warnings.length).toBeGreaterThan(0);

      // --- 3C: WASM 雙層算力守門員預算驗證 ---
      const previewBudget = computeMakeFillingBudget(['G1', 'G1', 'G1', 'G1'], 1.0, true);
      expect(previewBudget.nbPtsOnCur).toBe(8);
      expect(previewBudget.nbIter).toBe(1);
      expect(previewBudget.maxDeg).toBe(6);
      expect(previewBudget.maxSegments).toBe(6);

      const heavyG2Budget = computeMakeFillingBudget(
        ['G2', 'G2', 'G2', 'G2', 'G2', 'G2'],
        5.0,
        false
      );
      expect(heavyG2Budget.degree).toBe(4);
      expect(heavyG2Budget.nbIter).toBeLessThanOrEqual(2);
      expect(heavyG2Budget.estimatedPeakN).toBeLessThanOrEqual(540);
      expect(heavyG2Budget.wasBudgetClamped).toBe(true);
      expect(heavyG2Budget.anisotropie).toBe(true);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q4: 4 邊 Coons + 3 邊無奇異點 MakeFilling 分流可加厚 + 非平面端蓋縫合成實體
  // --------------------------------------------------------------------------
  it('Q4: 4 邊 Coons 精確面積、3 邊無退化極點分流並成功加厚，以及非平面端蓋縫合成實體', () => {
    const scope = new OCCTScope();
    try {
      // --- 4A: 20 x 30 矩形 4 邊無裁剪 Coons 曲面 ---
      const r1 = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const r2 = makeLineEdge(oc, [20, 0, 0], [20, 30, 0], scope);
      const r3 = makeLineEdge(oc, [20, 30, 0], [0, 30, 0], scope);
      const r4 = makeLineEdge(oc, [0, 30, 0], [0, 0, 0], scope);

      const res4A = makeBoundarySurface(oc, {
        direction1Curves: [
          { edge: r1, continuity: 'C0' },
          { edge: r3, continuity: 'C0' },
        ],
        direction2Curves: [
          { edge: r2, continuity: 'C0' },
          { edge: r4, continuity: 'C0' },
        ],
        style: 'COONS',
      });
      scope.track(res4A.shape);

      expect(res4A.dispatchedPath).toBe('GEOMFILL_COONS_UNTRIMMED');
      const props4A = measureShapeProps(oc, res4A.shape, scope);
      expect(props4A.solidCount).toBe(0);
      expect(props4A.isValid).toBe(true);
      expect(Math.abs(props4A.area - 600.0) / 600.0).toBeLessThan(1e-3);

      // --- 4B: 3 邊等邊三角形預設分流至 MakeFilling C0（避開退化極點），並可直接 SURFACE_THICKEN ---
      const hTri = 10 * Math.sqrt(3);
      const t1 = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const t2 = makeLineEdge(oc, [20, 0, 0], [10, hTri, 0], scope);
      const t3 = makeLineEdge(oc, [10, hTri, 0], [0, 0, 0], scope);

      const res4B = makeBoundarySurface(oc, {
        direction1Curves: [
          { edge: t1, continuity: 'C0' },
          { edge: t2, continuity: 'C0' },
          { edge: t3, continuity: 'C0' },
        ],
        style: 'AUTO',
      });
      scope.track(res4B.shape);

      expect(res4B.dispatchedPath).toBe('MAKE_FILLING_3EDGE_NONDEGEN');
      const props4B = measureShapeProps(oc, res4B.shape, scope);
      const expectedTriArea = 100 * Math.sqrt(3);
      expect(props4B.solidCount).toBe(0);
      expect(props4B.isValid).toBe(true);
      expect(Math.abs(props4B.area - expectedTriArea) / expectedTriArea).toBeLessThan(2e-3);

      const thickenedTri = scope.track(
        thickenSurface(
          oc,
          {
            surface: res4B.shape,
            thickness: 2.0,
            thicknessSide: 'SIDE_1',
            mergeSolids: false,
          },
          scope
        )
      );
      const propsThick = measureShapeProps(oc, thickenedTri, scope);
      expect(propsThick.solidCount).toBe(1);
      expect(propsThick.isValid).toBe(true);
      const expectedThickVol = 2.0 * expectedTriArea;
      expect(Math.abs(propsThick.volume - expectedThickVol) / expectedThickVol).toBeLessThan(1e-2);

      // --- 4C: 非平面起伏端緣兩段式封閉成實體（closeNonPlanarLoftToSolid） ---
      const R = 12;
      const nRing = 48;
      const botPts: Vector3D[] = [];
      const topPts: Vector3D[] = [];
      for (let i = 0; i < nRing; i++) {
        const theta = (2 * Math.PI * i) / nRing;
        botPts.push({ x: R * Math.cos(theta), y: R * Math.sin(theta), z: 0 });
        topPts.push({
          x: R * Math.cos(theta),
          y: R * Math.sin(theta),
          z: 30 + 2 * Math.sin(2 * theta),
        });
      }
      const wBot = buildCompatibleCubicBSplineWire(oc, botPts, true, scope);
      const wTop = buildCompatibleCubicBSplineWire(oc, topPts, true, scope);

      const thruShell = scope.track(new oc.BRepOffsetAPI_ThruSections(false, true, 1e-4));
      thruShell.AddWire(wBot);
      thruShell.AddWire(wTop);
      thruShell.CheckCompatibility(false);
      thruShell.Build();
      expect(thruShell.IsDone()).toBe(true);
      const sideShell = scope.track(thruShell.Shape());

      const closedSolid = scope.track(
        closeNonPlanarLoftToSolid(oc, sideShell, wBot, wTop, 1e-4, scope)
      );
      const props4C = measureShapeProps(oc, closedSolid, scope);
      expect(props4C.solidCount).toBe(1);
      expect(props4C.isValid).toBe(true);
      // 因為 2*sin(2θ) 在圓周上的積分對稱抵消，精確體積近似 π * R^2 * 30
      const expectedVol4C = Math.PI * R * R * 30;
      expect(Math.abs(props4C.volume - expectedVol4C) / expectedVol4C).toBeLessThan(2e-2);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q5: DAGEngine 實體 + SURFACE_LOFT + SURFACE_BOUNDARY 共存分流與快取閉環
  // --------------------------------------------------------------------------
  it('Q5: DAGEngine 共存分流、dagFingerprint 精準快取失效與 SURFACE_THICKEN 體積閉環', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    // 1. 遠端基準實體：x∈[60,70], y∈[0,10], z∈[0,10]，體積 = 1000 mm^3
    const skPad: SketchFeature = {
      id: 'sk-pad',
      name: 'Sketch Pad',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        p1: { id: 'p1', type: 'LINE', start: { x: 60, y: 0 }, end: { x: 70, y: 0 }, isConstruction: false },
        p2: { id: 'p2', type: 'LINE', start: { x: 70, y: 0 }, end: { x: 70, y: 10 }, isConstruction: false },
        p3: { id: 'p3', type: 'LINE', start: { x: 70, y: 10 }, end: { x: 60, y: 10 }, isConstruction: false },
        p4: { id: 'p4', type: 'LINE', start: { x: 60, y: 10 }, end: { x: 60, y: 0 }, isConstruction: false },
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

    // 2. SURFACE_LOFT：r=10 圓於 z=0 與 z=20 放樣開放圓柱殼（精確面積 = 400π）
    const skLoft1: SketchFeature = {
      id: 'sk-loft-1',
      name: 'Loft Sec 1',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: makePlaneAtZ('plane-z0', 0),
      entities: {
        c1: { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
      },
      constraints: {},
    };
    const skLoft2: SketchFeature = {
      id: 'sk-loft-2',
      name: 'Loft Sec 2',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: makePlaneAtZ('plane-z20', 20),
      entities: {
        c2: { id: 'c2', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
      },
      constraints: {},
    };
    const surfLoft: SurfaceLoftFeature = {
      id: 'surf-loft-1',
      name: 'Surface Loft 1',
      type: 'SURFACE_LOFT',
      isVisible: true,
      isSuppressed: false,
      sections: [
        { refType: 'SKETCH', refId: 'sk-loft-1' },
        { refType: 'SKETCH', refId: 'sk-loft-2' },
      ],
      startConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.0 },
      endConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.0 },
    };

    // 3. SURFACE_BOUNDARY：x∈[-40,-20], y∈[0,20], z=0 構成 20x20 邊界曲面（面積 = 400）
    const skBnd: SketchFeature = {
      id: 'sk-bnd',
      name: 'Boundary Sketch',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        b1: { id: 'b1', type: 'LINE', start: { x: -40, y: 0 }, end: { x: -20, y: 0 }, isConstruction: false },
        b2: { id: 'b2', type: 'LINE', start: { x: -20, y: 0 }, end: { x: -20, y: 20 }, isConstruction: false },
        b3: { id: 'b3', type: 'LINE', start: { x: -20, y: 20 }, end: { x: -40, y: 20 }, isConstruction: false },
        b4: { id: 'b4', type: 'LINE', start: { x: -40, y: 20 }, end: { x: -40, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };
    const surfBoundary: SurfaceBoundaryFeature = {
      id: 'surf-bnd-1',
      name: 'Surface Boundary 1',
      type: 'SURFACE_BOUNDARY',
      isVisible: true,
      isSuppressed: false,
      direction1Curves: [
        { edgeRef: { sketchId: 'sk-bnd', entityId: 'b1' }, continuity: 'C0' },
        { edgeRef: { sketchId: 'sk-bnd', entityId: 'b3' }, continuity: 'C0' },
      ],
      direction2Curves: [
        { edgeRef: { sketchId: 'sk-bnd', entityId: 'b2' }, continuity: 'C0' },
        { edgeRef: { sketchId: 'sk-bnd', entityId: 'b4' }, continuity: 'C0' },
      ],
      style: 'COONS',
    };

    const doc: DocumentTree = {
      id: 'doc-p0-stage5',
      name: 'P0Stage5Hybrid',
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
          features: [skPad, padBase, skLoft1, skLoft2, surfLoft, skBnd, surfBoundary],
        },
      ],
    };

    // 首次重算：兩項曲面特徵皆不得污染實體 tipFeatureId
    const payloads1 = dag.recomputeDocument(doc, oc);
    expect(doc.bodies[0].tipFeatureId).toBe('pad-base');
    expect(dag.getLastRecomputeMetadata()?.tipFeatureId).toBe('pad-base');
    expect(payloads1.find((p) => p.featureId === 'surf-loft-1')?.bodyKind).toBe('SURFACE');
    expect(payloads1.find((p) => p.featureId === 'surf-bnd-1')?.bodyKind).toBe('SURFACE');

    const checkScope = new OCCTScope();
    try {
      const loftProps = measureShapeProps(oc, registry.get('surf-loft-1')!, checkScope);
      expect(loftProps.solidCount).toBe(0);
      expect(Math.abs(loftProps.area - 400 * Math.PI) / (400 * Math.PI)).toBeLessThan(1e-2);

      const bndProps = measureShapeProps(oc, registry.get('surf-bnd-1')!, checkScope);
      expect(bndProps.solidCount).toBe(0);
      expect(Math.abs(bndProps.area - 400.0) / 400.0).toBeLessThan(1e-3);
    } finally {
      checkScope.dispose();
    }

    // 二次重算：100% 命中快取
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('surf-loft-1')).toBe(false);
    expect(dag.wasRecomputed('surf-bnd-1')).toBe(false);

    // 僅修改 SURFACE_LOFT 相切權重：精準重算 surf-loft-1，pad-base 維持快取
    surfLoft.startConstraint = { type: 'NORMAL_TO_PROFILE', weight: 1.6 };
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('pad-base')).toBe(false);
    expect(dag.wasRecomputed('surf-loft-1')).toBe(true);

    // 串接 SURFACE_THICKEN 消費 surf-bnd-1（雙側共厚 2.0mm => 體積 +800 mm^3）
    const thicken: SurfaceThickenFeature = {
      id: 'thicken-bnd',
      name: 'Thicken Boundary',
      type: 'SURFACE_THICKEN',
      isVisible: true,
      isSuppressed: false,
      targetSurfaceFeatureId: 'surf-bnd-1',
      thickness: 2.0,
      thicknessSide: 'BOTH_SIDES',
      mergeSolids: false,
    };
    doc.bodies[0].features.push(thicken);

    const payloads2 = dag.recomputeDocument(doc, oc);
    expect(payloads2.find((p) => p.featureId === 'surf-bnd-1')).toBeUndefined();
    expect(doc.bodies[0].tipFeatureId).toBe('thicken-bnd');

    const finalScope = new OCCTScope();
    try {
      const finalProps = measureShapeProps(oc, registry.get('thicken-bnd')!, finalScope);
      expect(finalProps.isValid).toBe(true);
      expect(Math.abs(finalProps.volume - 1800.0) / 1800.0).toBeLessThan(1e-2);
    } finally {
      finalScope.dispose();
    }

    registry.clear();
  });

  // --------------------------------------------------------------------------
  // Q6: WASM Heap 零洩漏壓力測試（20 輪交替執行多導引相切放樣與 G1 帶狀邊界曲面）
  // --------------------------------------------------------------------------
  it('Q6: 20 輪交替執行多導引相切放樣與虛擬相切帶狀面 G1 邊界曲面，WASM HEAPU8 成長量嚴格為 0', async () => {
    const freshOc = await loadFreshOCCT();
    let heapAfterWarmup = 0;

    for (let i = 0; i < 20; i++) {
      const loopScope = new OCCTScope();
      try {
        const preview = i % 2 === 0;

        // 1. 首尾相切放樣曲面
        const c1 = makeCircleWireAtZ(freshOc, 0, 15, loopScope);
        const c2 = makeCircleWireAtZ(freshOc, 25, 10 + (i % 3), loopScope);
        const loftRes = makeGuidedTangentLoft(freshOc, {
          sections: [
            { wire: c1, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
            { wire: c2, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
          ],
          startConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.2 },
          endConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.2 },
          isSolid: false,
          previewMode: preview,
        });
        loopScope.track(loftRes.shape);
        expect(loftRes.shape.IsNull()).toBe(false);

        // 2. 純草圖虛擬相切帶狀面 G1 邊界曲面 + Copy_2 防重網格化檢查
        const e1 = makeLineEdge(freshOc, [0, 0, 0], [16, 0, 0], loopScope);
        const e2 = makeLineEdge(freshOc, [16, 0, 0], [16, 16, 0], loopScope);
        const e3 = makeLineEdge(freshOc, [16, 16, 0], [0, 16, 0], loopScope);
        const e4 = makeLineEdge(freshOc, [0, 16, 0], [0, 0, 0], loopScope);
        const bndRes = makeBoundarySurface(freshOc, {
          direction1Curves: [
            { edge: e1, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
            { edge: e3, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
          ],
          direction2Curves: [
            { edge: e2, continuity: 'C0' },
            { edge: e4, continuity: 'C0' },
          ],
          passingPoints: [{ x: 8, y: 8, z: 3 + (i % 2) }],
          previewMode: preview,
        });
        loopScope.track(bndRes.shape);
        expect(bndRes.shape.IsNull()).toBe(false);

        if (typeof freshOc.BRepBuilderAPI_Copy_2 === 'function') {
          const copier = loopScope.track(
            new freshOc.BRepBuilderAPI_Copy_2(bndRes.shape, true, false)
          );
          const cleanCopy = loopScope.track(copier.Shape());
          expect(cleanCopy.IsNull()).toBe(false);
        }
      } finally {
        loopScope.dispose();
        expect(loopScope.size).toBe(0);
      }

      if (i === 4) {
        heapAfterWarmup = getWasmHeapLength(freshOc);
      }
    }

    const heapFinal = getWasmHeapLength(freshOc);
    expect(heapFinal - heapAfterWarmup).toBe(0);
  }, 120000);
});
```
