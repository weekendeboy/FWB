# P0 Stage 3 設計圖：3D 空間投影曲線（Projected Curve）四模式核心與曲面跟隨掃掠連動

> **階段目標**：在不更動 UI、Three.js 視埠、`cad.worker.ts`、`worker-rpc.ts`、`DAGEngine.ts`、`dagFingerprint.ts` 與 `tesselate.ts` 的前提下，於 CAD Worker 核心層建立 3D 空間投影曲線（Projected Curve）最小閉環：
> 1. 契約層平行擴充 `ProjectedCurveFeature`（`'PROJECTED_CURVE'`，涵蓋 `SKETCH_ON_FACE`、`SKETCH_ON_SKETCH`、`NORMAL_TO_FACE`、`CONICAL_TO_FACE` 四模式）與 `SweepFeature.pathCurveFeatureId`，並更新 `isSolidFeature` / `isReferenceCurveFeature`，讓既定 `DAGEngine.ts` 與 `tesselate.ts` 自動分流輸出 `bodyKind: 'CURVE'`（單線 `TopoDS_Wire` 或斷裂多線 `TopoDS_Compound` 皆可線框取樣）且絕不覆寫 `body.tipFeatureId`；
> 2. 新增 3D 投影曲線幾何核心 `src/workers/cad/operations/makeProjectedCurve.ts`：
>    - 內建零 `any` 之執行期綁定能力偵測 `resolveProjectionApis(oc)`；
>    - 支援 **平行投影（`SKETCH_ON_FACE`）**（`BRepProj_Projection_1`、有界基準面 `buildPlaneEnvelopeFace`、穿透深度與 `BRepExtrema_DistShapeShape_2` 濾波、保留原曲線前進方向）；
>    - 支援 **雙草圖交線（`SKETCH_ON_SKETCH`）**（平行法向防呆、動態 `Bnd_Box_1` 拉伸跨度 `H = max(2.5*D, 50)`、`MakePrism_1(..., true, true)`、`BRepAlgoAPI_Section_3(..., false)` + `Approximation(true)` + `BRepLib.BuildCurve3d` + 兩階段切向優先斷邊鏈接器）；
>    - 支援 **曲面法向投影（`NORMAL_TO_FACE`）**（繞開缺失的 `BRepOffsetAPI_NormalProjection` / `GeomAPI_ProjectPointOnSurf`，以純 TS 多起點 9×9 Top-3 + 2×2 BFGS-LM **純一階導數 `D1`** 阻尼求解器搭配 U/V 週期接縫展開、`BRepExtrema_DistShapeShape_2` 內孔裁剪偵測 + 8～10 次二分邊界逼近，以及 Clamped Cubic $C^2$ 3D B-Spline 擬合）；
>    - 支援 **錐形透視投影（`CONICAL_TO_FACE`）**（頂點距離防呆、`gp_Trsf_1.SetScale_1` 強制放大延伸、`BRepOffsetAPI_ThruSections(false, true, 1e-4)` 直紋錐面 + `BRepAlgoAPI_Section_3` 求交鏈接）；
>    - 提供下游曲面貼合掃掠輔助脊線生成器 `buildSurfaceNormalAuxSpineWire`，透過 `BRepOffsetAPI_MakePipeShell.SetMode_5(..., true, BRepFill_NoContact)` 穩定鎖定 Darboux 曲面法向而不依賴 PCurve；
> 3. 接通 `dagFeatureExecutor.ts`（`case 'PROJECTED_CURVE'` 與 `case 'SWEEP'` 傳遞 `evaluatedDatumPoints`）與 `makeSweep.ts`（`pathCurveFeatureId` 支援單線/多線 Compound 脊線挑選、自動偵測曲面投影曲線並以 `SetMode_5` 鎖定曲面法向）；
> 4. 以真實 OpenCASCADE WASM 無頭數學考卷驗收（`npm run test:occt -- src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts`）。
>
> **後續階段規劃（本關嚴禁越界修改）**：
> - Stage 3B：`dagFingerprint.ts` 補齊 `'PROJECTED_CURVE'` 上游面/草圖/方向依賴圖與 `SWEEP.pathCurveFeatureId` 獨立切換指紋、`worker-rpc.ts` 擴充 `DAGRepairedFeatureUpdate.sourceEdgeRefs` / `directionRef`、`cad.worker.ts` 黃色即時預覽。
> - Stage 4：前端特徵樹圖示、Projected Curve 屬性面板（`ProjectedCurvePropertyManager.tsx`）、Sweep 面板 3D 投影曲線路徑與「沿曲面法向跟隨」選取器，以及「分模線/刻劃線（Scribe via `BRepAlgoAPI_Splitter_1`）」工具按鈕。

---

## 一、 填空題介面（TypeScript 型別與函式簽章）

> 嚴格模式（零 `any`），所有 OCCT 呼叫僅限 `src/types/occ.ts` 既定 WASM 綁定。**嚴禁呼叫**以下未綁定 API：`GeomProjLib`、`BRepOffsetAPI_NormalProjection`、`BRepProj_Projection_2`、`GeomAPI_ProjectPointOnSurf`、`BRepClass_FaceClassifier`、`ShapeAnalysis_FreeBounds`、`ShapeFix_Wire`、`BRepTools_WireExplorer`、`BOPTools_AlgoTools2D`、`SetFuzzyValue`、`BRepPrimAPI_MakePrism_2`、`BRepAdaptor_Surface.D2`、`IsUPeriodic`。

### 1.1 契約層型別（修改 `src/types/features.ts`）

在 `FeatureType` 聯集加入 `'PROJECTED_CURVE'`，並新增以下型別定義：

```ts
export type ProjectedCurveMode =
  | 'SKETCH_ON_FACE'     // 模式 A：草圖/邊線沿固定方向平行投影至曲面或基準面
  | 'SKETCH_ON_SKETCH'   // 模式 B：雙草圖沿各自法向拉伸曲面交線（3D 空間合成曲線）
  | 'NORMAL_TO_FACE'     // 模式 C：3D/2D 曲線逐點沿目標曲面法向最短距離正交投影（支援接縫與孔洞自動分段）
  | 'CONICAL_TO_FACE';   // 模式 D：由點光源/頂點發射錐形透視投影至目標曲面

export type ProjectionResultFilter =
  | 'CLOSEST_TO_SOURCE'   // 僅保留距離來源曲線幾何中心最近之穿透分支（穿透圓柱時只留近側前壁，預設值）
  | 'FIRST_HIT_ALONG_DIR' // 僅保留沿投影方向 +D 首次命中之最近分支（點積投影距離最小者）
  | 'BOTH_DIRECTIONS_ALL';// 保留正反雙向所有穿透交線分支（多線輸出為 TopoDS_Compound）

export interface ProjectedCurveFeature extends BaseFeatureNode {
  type: 'PROJECTED_CURVE';
  mode: ProjectedCurveMode;

  // --- 來源曲線（擇一或組合，支援單一草圖、3D 基準曲線或實體邊線 TNP 參照） ---
  sourceSketchId?: string;              // 來源 2D 草圖特徵 ID（四模式皆可用）
  sourceCurveFeatureId?: string;        // 來源 3D 曲線特徵 ID（HELIX / 既有 PROJECTED_CURVE 等）
  sourceEdgeRefs?: TopoSubShapeRef[];   // 來源拓撲邊線參照（B-Rep Edge TNP 陣列）

  // --- 模式 B（SKETCH_ON_SKETCH）第二草圖 ---
  secondarySketchId?: string;           // 第二個 2D 草圖 ID（其平面法向不可與來源草圖平行）
  primaryExtrudeDirectionRef?: string | TopoSubShapeRef;   // 可選覆寫草圖 1 拉伸方向（預設取草圖 1 平面法向）
  secondaryExtrudeDirectionRef?: string | TopoSubShapeRef; // 可選覆寫草圖 2 拉伸方向（預設取草圖 2 平面法向）

  // --- 模式 A / C / D 目標曲面或基準面 ---
  targetFaces?: TopoSubShapeRef[];      // 目標實體/曲面面（支援多面縫合目標與 TNP 修復）
  targetPlaneId?: string;               // 目標無限基準面 ID（如 'plane-front' / 自訂 DatumPlane，系統自動建立有界平面）

  // --- 模式 A 平行投影方向控制 ---
  directionRef?: string | TopoSubShapeRef; // 投影方向參照（基準面法向、DatumLine、線性邊線或平坦面法向）
  customDirection?: Vector3D;              // 自訂 3D 方向向量（優先度低於 directionRef，未提供時退回來源草圖平面法向）
  reverseDirection?: boolean;              // 反轉投影方向 (+D -> -D)
  bidirectional?: boolean;                 // 是否同時向 +D 與 -D 雙向投影（預設 true 搭配 resultFilter 過濾）
  resultFilter?: ProjectionResultFilter;   // 穿透多面結果過濾策略（預設 'CLOSEST_TO_SOURCE'）

  // --- 模式 D 錐形透視投影頂點 ---
  apexPointRef?: string | TopoSubShapeRef; // 錐頂基準點 ID（DatumPoint）或頂點 TNP 參照
  apexPoint?: Vector3D;                    // 錐頂直接 3D 座標 (mm)

  // --- 模式 C 法向投影精度與分段參數 ---
  approximationTolerance?: number;         // 擬合與斷點容差（預設 1e-3 mm，內部夾制於 [1e-4, 5e-2]）
  sampleDensity?: number;                  // 每條來源邊最低取樣點數（預設 48，內部夾制於 [16, 256]）
  splitAtDiscontinuity?: boolean;          // 遇孔洞、面邊界或 > 5° 切線折角時是否自動斷開為獨立 Wire（預設 true）
}
```

在 `SweepFeature` 補上通用 3D 參考曲線路徑參照欄位（不破壞既有 `pathSketchId` / `pathEdgeRefs` / `pathHelixId`）：

```ts
export interface SweepFeature extends BaseFeatureNode {
  // ...保留所有既有欄位
  pathHelixId?: string;        // 3D 螺旋曲線特徵 ID (HELIX)
  pathCurveFeatureId?: string; // 通用 3D 參考曲線特徵 ID（PROJECTED_CURVE 等）
}
```

並更新 `FeatureNode` 聯集與既定型別守衛（讓 `DAGEngine.ts` 無需改動即可自動分流並輸出 `bodyKind: 'CURVE'`）：

```ts
export type FeatureNode =
  | DatumPlaneFeature
  | DatumLineFeature
  | DatumPointFeature
  | CoordinateSystemFeature
  | HelixCurveFeature
  | ProjectedCurveFeature
  // ...其餘既有特徵型別
  ;

export function isSolidFeature(feat: FeatureNode): boolean {
  return (
    feat.type !== 'SKETCH' &&
    feat.type !== 'DATUM_PLANE' &&
    feat.type !== 'DATUM_LINE' &&
    feat.type !== 'DATUM_POINT' &&
    feat.type !== 'COORDINATE_SYSTEM' &&
    feat.type !== 'HELIX' &&
    feat.type !== 'PROJECTED_CURVE' &&
    !isSurfaceFeature(feat)
  );
}

export function isReferenceCurveFeature(
  feat: FeatureNode
): feat is HelixCurveFeature | ProjectedCurveFeature {
  return feat.type === 'HELIX' || feat.type === 'PROJECTED_CURVE';
}
```

---

### 1.2 3D 投影曲線核心引擎（新增 `src/workers/cad/operations/makeProjectedCurve.ts`）

```ts
import type { Vector3D } from '../../../types/math';
import type {
  BRepAlgoAPI_Section,
  BRepExtrema_DistShapeShape,
  BRepProj_Projection,
  Geom2d_BSplineCurve,
  OpenCascadeInstance,
  ShapeFix_Shape,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../types/occ';
import type {
  FeatureNode,
  ProjectedCurveFeature,
  ProjectedCurveMode,
  SketchFeature,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { SketchPlaneDefinition } from '../../../utils/sketchPlaneMath';
import type { OCCTScope } from '../OCCTScope';

/**
 * 執行期能力偵測結果（嚴格零 any，集中檢查 occ.ts 中標記為可選的 WASM 建構子）
 */
export interface ProjectionRuntimeApis {
  BRepProj_Projection_1?: new (
    wire: TopoDS_Shape,
    shape: TopoDS_Shape,
    dir: InstanceType<OpenCascadeInstance['gp_Dir_4']>
  ) => BRepProj_Projection;
  BRepAlgoAPI_Section_3?: new (
    s1: TopoDS_Shape,
    s2: TopoDS_Shape,
    performNow: boolean
  ) => BRepAlgoAPI_Section;
  BRepExtrema_DistShapeShape_2?: new (
    s1: TopoDS_Shape,
    s2: TopoDS_Shape,
    flag: OpenCascadeInstance['Extrema_ExtFlag']['Extrema_ExtFlag_MINMAX']
  ) => BRepExtrema_DistShapeShape;
  ShapeFix_Shape_2?: new (shape: TopoDS_Shape) => ShapeFix_Shape;
  Geom2d_BSplineCurve_1?: new (
    poles: InstanceType<OpenCascadeInstance['TColgp_Array1OfPnt2d_2']>,
    knots: InstanceType<OpenCascadeInstance['TColStd_Array1OfReal_2']>,
    mults: InstanceType<OpenCascadeInstance['TColStd_Array1OfInteger_2']>,
    degree: number,
    periodic: boolean
  ) => Geom2d_BSplineCurve;
}

/** 投影曲線評估上下文（由 dagFeatureExecutor 或單元測試傳入） */
export interface ProjectedCurveEvalContext {
  oc: OpenCascadeInstance;
  allFeatures: FeatureNode[];
  sketchMap: Map<string, SketchFeature>;
  currentSolid?: TopoDS_Shape;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines: Map<string, { origin: Vector3D; direction: Vector3D }>;
  evaluatedDatumPoints: Map<string, Vector3D>;
  resolveShapeByFeatureId: (featureId: string) => TopoDS_Shape | undefined;
}

/** 純 TS 2x2 BFGS-LM（僅需 D1）曲面最近點求解結果 */
export interface SurfaceClosestPointResult {
  u: number;               // 收斂之曲面參數 u
  v: number;               // 收斂之曲面參數 v
  point: Vector3D;         // 曲面對應 3D 點 S(u, v)
  normal: Vector3D;        // 單位外法向 (dS/du × dS/dv) / ||...||（考量 face.Orientation()）
  distance: number;        // ||S(u, v) - P|| (mm)
  onFace: boolean;         // 是否位於含內孔裁剪面內（BRepExtrema_DistShapeShape_2 <= tol）
  converged: boolean;      // 梯度或步長是否達收斂準則
  iterations: number;      // 實際疊代次數
}

/** Clamped Cubic C² 3D B-Spline 數學解（純 TS 陣列，寫入 OCCT 1-based 容器） */
export interface ClampedCubicBSpline3DData {
  poles: Vector3D[];
  knots: number[];
  mults: number[];
  degree: 3;
}

/** Clamped Cubic C² 2D UV B-Spline 數學解（供未來進階 PCurve / 曲面建邊選用） */
export interface ClampedCubicBSpline2DData {
  poles: Array<{ u: number; v: number }>;
  knots: number[];
  mults: number[];
  degree: 3;
}

/** 兩階段無序斷邊鏈接器結果 */
export interface ChainedWireResult {
  wires: TopoDS_Wire[];      // 每一條皆已透過 BRepBuilderAPI_MakeWire_1 串接且 untracked
  edgeCounts: number[];      // 每條 Wire 所含之 TopoDS_Edge 數
  closedFlags: boolean[];    // 每條 Wire 首尾是否閉合
  bridgedGapCount: number;   // 階段二容差內以微線段橋接之斷口數
}

/** makeProjectedCurve 主輸出結果（shape 為 untracked，由呼叫端或 ShapeRegistry 接管生命週期） */
export interface MakeProjectedCurveResult {
  shape: TopoDS_Shape;             // 單線時為 TopoDS_Wire；多條斷開分支時為 TopoDS_Compound
  mode: ProjectedCurveMode;
  wireCount: number;               // 有效連續線框數量 (>= 1)
  edgeCount: number;               // 總 TopoDS_Edge 數量 (>= 1)
  totalLength: number;             // BRepGProp.LinearProperties 精確總弧長 (mm)
  isClosed: boolean;               // 單線且首尾閉合時為 true
  samplePoints: Vector3D[];        // 依序採樣之 3D 空間點集（便於數學斷言與預覽）
  repairedTargetFaces?: TopoSubShapeRef[]; // 若經 TNP 修復目標面，回傳更新陣列供 DAG 寫回
}

/**
 * 1. 執行期能力偵測（零 any）：集中檢查 BRepProj_Projection_1、BRepAlgoAPI_Section_3、
 *    BRepExtrema_DistShapeShape_2、ShapeFix_Shape_2、Geom2d_BSplineCurve_1 並於缺失時明確拋錯。
 */
export function resolveProjectionApis(oc: OpenCascadeInstance): ProjectionRuntimeApis;

/**
 * 2. 純 TS 多起點 9×9 Top-3 + 2×2 BFGS-LM（嚴格僅呼叫 BRepAdaptor_Surface.D1，絕不呼 D2）
 *    曲面最近點求解器：
 *    - 透過比對 (uMin, vMid) 與 (uMax, vMid) 3D 距離自動偵測圓柱/環面週期接縫（不依賴缺失的 IsUPeriodic）；
 *    - 若提供 prevUV 暖啟動種子則優先啟動，搭配 9×9 網格 Top-3 防凹面焦點區局部極小；
 *    - 採用 Active-Set KKT 邊界投影與單步 0.25 參數跨距限幅，並在 C⁰ 折角處退回有限差分梯降；
 *    - 收斂後透過 BRepExtrema_DistShapeShape_2(vertex, face).Value() <= trimTol 判定是否落於裁剪面有效區（含內孔剔除）。
 */
export function projectPointOntoSurfaceBFGSLM(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  queryPoint: Vector3D,
  options?: {
    prevUV?: { u: number; v: number };
    trimTolerance?: number;
    maxIterations?: number;
  }
): SurfaceClosestPointResult;

/**
 * 3. 非均勻弦長參數化 Clamped Cubic C² 3D B-Spline 求解器（純 TS，O(M) Thomas Algorithm）：
 *    - 建構嚴格遞增弦長節點 [t_0, ..., t_M]，端點切向可由外部指定或以三點二次拋物線估算；
 *    - 產出可直接寫入 OCCT 1-based 容器並以 scope.trackTransient(new oc.Geom_BSplineCurve_1(...)) 建邊之控制點。
 */
export function solveClampedCubicBSpline3D(
  points: Vector3D[],
  startTangent?: Vector3D,
  endTangent?: Vector3D
): ClampedCubicBSpline3DData;

/**
 * 4. 2D 參數空間 Clamped Cubic C² B-Spline 求解器（純 TS，處理 U/V 週期接縫展開後之參數線擬合）
 */
export function solveClampedCubicBSpline2D(
  uvPoints: Array<{ u: number; v: number }>,
  startTangent?: { du: number; dv: number },
  endTangent?: { du: number; dv: number }
): ClampedCubicBSpline2DData;

/**
 * 5. 兩階段無序斷邊拓撲鏈接器（取代缺失的 ShapeAnalysis_FreeBounds 與 BRepTools_WireExplorer）：
 *    - 每條邊先呼叫 BRepLib.BuildCurve3d(edge, 1e-5, GeomAbs_C1, 14, 30) 確保具 3D 曲線；
 *    - 嚴格依據 edge.Orientation() === TopAbs_REVERSED 交換首尾端點與反向切向；
 *    - 階段一以 strictTol (1e-4 mm) 優先選擇切線夾角最小之相接邊；
 *    - 階段二以 relaxTol (1e-3 mm) 銜接微小數值裂縫並以 BRepBuilderAPI_MakeEdge_3 補齊微橋接線段。
 */
export function chainEdgesToWires(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope,
  options?: {
    strictTolerance?: number;
    relaxTolerance?: number;
    preserveDirectionHint?: Vector3D;
  }
): ChainedWireResult;

/**
 * 6. 下游「沿目標曲面法向無扭轉掃掠」輔助脊線生成器（回傳 untracked TopoDS_Wire）：
 *    - 沿投影曲線取樣 P_i，以 projectPointOntoSurfaceBFGSLM 求得目標曲面之連續外法向 N_i（並確保相鄰 N_i · N_{i-1} > 0）；
 *    - 生成沿法向微幅偏移（預設 offsetMm = 1.0 mm）之輔助軌跡點 Q_i = P_i + offsetMm * N_i，擬合為 3 次 C² B-Spline Wire；
 *    - 供 makeSweep 傳入 BRepOffsetAPI_MakePipeShell.SetMode_5(auxWire, true, BRepFill_NoContact) 鎖定 Darboux 架構。
 */
export function buildSurfaceNormalAuxSpineWire(
  oc: OpenCascadeInstance,
  spineWire: TopoDS_Wire,
  targetFaces: TopoDS_Face[],
  scope: OCCTScope,
  options?: {
    offsetMm?: number;
    sampleCount?: number;
  }
): TopoDS_Wire;

/**
 * 7. 對投影曲線（TopoDS_Wire 或 TopoDS_Compound）取樣離散 3D 座標（供預覽、方向校驗與單元測試共用）
 */
export function sampleProjectedCurvePoints(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  minSamplesPerWire: number,
  scope: OCCTScope
): Vector3D[];

/**
 * 8. 3D 空間投影曲線總控主入口（回傳 untracked shape，涵蓋 A/B/C/D 四模式）：
 *    - SKETCH_ON_FACE:   BRepProj_Projection_1 + 有界平面支持 + 穿透濾波 + 方向對齊
 *    - SKETCH_ON_SKETCH: 雙草圖法向夾角檢查 + 動態跨距 MakePrism_1(..., true, true) + BRepAlgoAPI_Section_3 + chainEdgesToWires
 *    - NORMAL_TO_FACE:   多起點 BFGS-LM + 週期展開 + BRepExtrema 孔洞裁剪 + 8～10 次二分邊界逼近 + C² B-Spline 分段建 Wire
 *    - CONICAL_TO_FACE:  錐頂距離保護 + SetScale_1 延伸輪廓 + 直紋 ThruSections + BRepAlgoAPI_Section_3 + chainEdgesToWires
 */
export function makeProjectedCurve(
  feature: ProjectedCurveFeature,
  ctx: ProjectedCurveEvalContext,
  scope: OCCTScope
): MakeProjectedCurveResult;
```

---

### 1.3 `dagFeatureExecutor.ts` 與 `makeSweep.ts` 擴充契約

1. **`src/workers/cad/dagFeatureExecutor.ts`**：
   - 於 `executeFeature` 的 `switch (feat.type)` 新增 `case 'PROJECTED_CURVE':`（與 `case 'HELIX':` 平行）：
     - 呼叫 `makeProjectedCurve(pc, { oc, allFeatures, sketchMap, currentSolid, evaluatedDatumPlanes, evaluatedDatumLines, evaluatedDatumPoints, resolveShapeByFeatureId: (id) => shapeRegistry.get(id) }, scope)`；
     - 將 `projRes.shape`（untracked `TopoDS_Wire` 或 `TopoDS_Compound`）寫入 `shapeRegistry.set(pc.id, projRes.shape)`；
     - **絕不回傳 `newSolid` 或 `lastSolidId`**（確保不覆寫 `currentSolid` 與 `body.tipFeatureId`）；
     - 若 `projRes.repairedTargetFaces` 存在，寫回 `pc.targetFaces` 並透過既定 `DAGRepairedFeatureUpdate.targetFaces` 欄位回傳 `{ repairedFeature: { featureId: pc.id, targetFaces: projRes.repairedTargetFaces } }`（不需更動 `worker-rpc.ts`）。
   - 於 `case 'SWEEP':` 傳遞 `evaluatedDatumPoints` 至 `makeSweep(...)`，以支援下游掃掠即席重算 `CONICAL_TO_FACE` 類投影曲線。
2. **`src/workers/cad/operations/makeSweep.ts`**：
   - 於 `MakeSweepParams` 擴充可選欄位 `evaluatedDatumPoints?: Map<string, Vector3D>`；
   - 於 `buildPathSpineWire` 新增 `hasPathCurve` 分支（優先權與 `hasPathHelix` 並列）：
     - 自 `allFeatures` 尋找 `sweep.pathCurveFeatureId` 對應之 `ProjectedCurveFeature`；若 `resolveShapeByFeatureId` 未快取，則即席呼叫 `makeProjectedCurve`；
     - 若結果為 `TopAbs_WIRE`，直接使用；若結果為多線 `TopAbs_COMPOUND`，計算各 `TopoDS_Wire` 至輪廓草圖重心（或原點）之距離並挑選最近之連續 `TopoDS_Wire`（避免 `MakePipeShell` 拒絕 Compound）；
     - 精確統計該 `TopoDS_Wire` 的真實 `edgeCount`、`totalLength` 與首尾點。
   - 於 `makeSweepToolShape` 擴充「曲面投影曲線 Darboux 鎖定」：
     - 當 `hasPathCurve` 指向之 `ProjectedCurveFeature` 帶有 `targetFaces`（或 `targetPlaneId`）且 `sweep.orientationMode === 'AUXILIARY_SPINE'` 但未顯式提供 `sweep.auxiliarySpineFeatureId` 時：
       - 解析目標面並呼叫 `buildSurfaceNormalAuxSpineWire(oc, spineWire, targetFaces, scope)` 建構法向偏移輔助脊線；
       - 透過 `pipeShell.SetMode_5(auxSpineWire, true, oc.BRepFill_TypeOfContact.BRepFill_NoContact)` 鎖定截面隨目標曲面法向無扭轉貼合掃掠（**絕不**對無 PCurve 之 3D B-Spline 投影曲線盲呼 `SetMode_4`）。

---

## 二、 施工名單（嚴格限制修改範圍：4 個生產檔案）

本關（P0 Stage 3）**只能建立或修改下列 4 個生產檔案**，嚴禁修改 `DAGEngine.ts`、`dagFingerprint.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts` 或任何 `src/ui/*`、`src/viewport/*` 檔案：

| # | 檔案路徑 | 操作 | 明確職責與改動邊界 |
| :-: | :--- | :-: | :--- |
| 1 | `src/types/features.ts` | 修改 | 新增 `'PROJECTED_CURVE'`、`ProjectedCurveMode`、`ProjectionResultFilter`、`ProjectedCurveFeature`；於 `SweepFeature` 加入 `pathCurveFeatureId?: string`；將 `ProjectedCurveFeature` 加入 `FeatureNode`；更新 `isSolidFeature`（排除 `'PROJECTED_CURVE'`）與 `isReferenceCurveFeature`（納入 `'PROJECTED_CURVE'`）。 |
| 2 | `src/workers/cad/operations/makeProjectedCurve.ts` | **新增** | 實作 `resolveProjectionApis`、`projectPointOntoSurfaceBFGSLM`、`solveClampedCubicBSpline3D`、`solveClampedCubicBSpline2D`、`chainEdgesToWires`、`buildSurfaceNormalAuxSpineWire`、`sampleProjectedCurvePoints`、`makeProjectedCurve` 與四種投影模式核心。 |
| 3 | `src/workers/cad/dagFeatureExecutor.ts` | 修改 | 匯入 `ProjectedCurveFeature` 與 `makeProjectedCurve`，於 `executeFeature` 新增 `case 'PROJECTED_CURVE':`（寫入 `shapeRegistry` 並回報 `repairedTargetFaces`，絕不觸動 `currentSolid`）；於 `case 'SWEEP':` 傳遞 `evaluatedDatumPoints`。 |
| 4 | `src/workers/cad/operations/makeSweep.ts` | 修改 | 匯入 `ProjectedCurveFeature`、`makeProjectedCurve` 與 `buildSurfaceNormalAuxSpineWire`；擴充 `MakeSweepParams.evaluatedDatumPoints`；於 `buildPathSpineWire` 支援 `pathCurveFeatureId`（含 Compound 選線）；於 `makeSweepToolShape` 接通 `SetMode_5` 曲面法向跟隨掃掠。 |

> **獨立驗證測試檔（不計入生產改動）**：
> - `src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts`（新增，見第三節數學考卷）

### 關鍵實作防呆檢查點（施工必讀）

1. **為何不需改動 `DAGEngine.ts`、`dagFingerprint.ts` 與 `tesselate.ts`**：
   - `DAGEngine.ts` 已透過 `isSolidFeature(feat)` 與 `isReferenceCurveFeature(feat)` 控制分流與 `bodyKind: 'CURVE'` 線框網格輸出；只要在 `src/types/features.ts` 更新這兩個函式，`PROJECTED_CURVE` 就會自動輸出 `bodyKind: 'CURVE'`（`facePositions.length === 0`、`edgePositions.length > 0`）且絕不覆寫 `body.tipFeatureId`。
   - `tesselate.ts` 透過 `TopExp_Explorer_2(..., TopAbs_EDGE, ...)` 遍歷邊線，天生同時相容單一 `TopoDS_Wire` 與斷裂多線 `TopoDS_Compound`。
   - `dagFingerprint.ts` 的 `computeFingerprint` 已有 `default: parts.push(JSON.stringify(feat))`，修改投影參數會自動觸發重算。
2. **坑 1：`BRepProj_Projection_1` 基準面無界、面拓撲異常與雙面穿透防護**：
   - 投向 `targetPlaneId`（如 `'plane-front'` 或自訂 `DatumPlane`）時，**禁止**建置無限平面；必須重用 `makeSurfaceOps.ts` 的 `buildPlaneEnvelopeFace`（取來源曲線 AABB 投影範圍並外擴至少 `max(2.5 * diag, 200)` mm），建置有限界 `TopoDS_Face`。
   - 執行 `BRepProj_Projection_1(sourceWire, targetShape, projDir)` 前，以 `BRepCheck_Analyzer(targetFace, true)` 檢查，若不合法且 `ShapeFix_Shape_2` 存在則先修復。
   - 若 `bidirectional !== false`，分別沿 `+D` 與 `-D`（`gp_Dir_4`）執行並收集所有 `More() / Current() / Next()` 產出之 `TopoDS_Wire`（若同一條 Wire 雙向重複命中，依中點距離 `< 1e-2 mm` 去重）。
   - 穿透濾波：
     - `CLOSEST_TO_SOURCE`：取來源曲線中心點 $C_{\text{src}}$，以 `BRepExtrema_DistShapeShape_2`（或取樣點距離）計算每條候選 Wire 至 $C_{\text{src}}$ 的最短距離，僅留最小者；
     - `FIRST_HIT_ALONG_DIR`：計算各候選 Wire 質心 $C_i$ 沿投影方向 $\hat{d}$ 之有號位移 $(C_i - C_{\text{src}})\cdot\hat{d}$，篩選 $\ge -10^{-3}$ 中最小者；
     - `BOTH_DIRECTIONS_ALL`：保留全部去重後 Wire，多於一條時裝入 `TopoDS_Compound_1`（以 `BRep_Builder_1.Add` 組裝）。
   - 方向對齊：對單一開放 Wire 比較首尾點方向與來源曲線首尾點方向之點積，若 $< 0$ 則反轉邊序與單邊 `Reversed()`，避免下游掃掠起終點跳變。
3. **坑 2：`SKETCH_ON_SKETCH` 平行平面退化與交線遺失防護**：
   - 優先計算兩草圖拉伸方向之叉積模長 $\|\hat{n}_1 \times \hat{n}_2\|$；若 $< 10^{-4}$ 立即拋出中文錯誤（如「兩草圖投影方向平行，無法產生 3D 交線」），杜絕共面重疊無限解。
   - 以 `Bnd_Box_1` + `BRepBndLib.Add` 取得兩來源 Wire 合併包圍盒對角線長度 $D$，令拉伸總高度 $H = \max(2.5 D, 50)$；先以 `gp_Trsf_1.SetTranslation_1` 將來源 Wire 沿 $-\frac{H}{2}\hat{n}$ 平移，再呼叫 `BRepPrimAPI_MakePrism_1(shiftedWire, vec(H * n), true, true)`（第 4 參數 `canonize = true` 極關鍵，確保產生解析圓柱面/平面而非高次 NURBS）。
   - 呼叫 `BRepAlgoAPI_Section_3(surf1, surf2, false)`，接著依序呼叫 `section.ComputePCurveOn1(true)`、`section.ComputePCurveOn2(true)`、`section.Approximation(true)`、`section.Build()`；驗證 `section.IsDone()` 且交線邊數 $> 0$。
4. **坑 3：交線無序斷邊、缺失 3D 曲線與 `TopAbs_REVERSED` 拓撲陷阱**：
   - `BRepAlgoAPI_Section_3` 回傳之 `TopoDS_Compound` 內含未排序且可能僅有 PCurve 的 `TopoDS_Edge`：
     - 進入鏈接器前，對每條邊強制執行 `oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30)`；
     - 透過 `BRepAdaptor_Curve_2` 讀取 `[uFirst, uLast]` 的 `D1` 端點與切向量，**嚴格判斷** `edge.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED`：若為 `REVERSED`，必須將邏輯起終點互換且切向量乘 `-1`！
     - 兩階段鏈接：先在 `strictTolerance = 1e-4 mm` 內貪婪串接且於多分支候選時選取切線內積最大者；若仍有斷裂微縫，於 `relaxTolerance = 1e-3 mm` 內對接並使用 `BRepBuilderAPI_MakeEdge_3(pEnd, pNextStart)` 補入微橋接邊，最後以 `BRepBuilderAPI_MakeWire_1.Add_1` 建線。
5. **坑 4：`NORMAL_TO_FACE` 嚴格一階導數 BFGS-LM、週期接縫展開與內孔裁剪**：
   - **禁止**呼叫不存在的 `BRepAdaptor_Surface.D2` 與 `IsUPeriodic`：
     - 週期性自行偵測：取 `vMid = 0.5*(vMin + vMax)`，若 `uMax - uMin > 1e-6` 且 `dist(S(uMin, vMid), S(uMax, vMid)) < 1e-4`，判定 U 方向為週期曲面（圓柱/圓錐/環面/球面），於更新 `(u, v)` 時將 `u` 折回 `[uMin, uMax)`；V 方向同理。
     - 能量函數 $f(u,v) = \frac{1}{2}\|S(u,v) - P\|^2$，梯度 $g = [(S-P)\cdot S_u,\; (S-P)\cdot S_v]^T$，高斯-牛頓主項 $J^T J = \begin{bmatrix} S_u\cdot S_u & S_u\cdot S_v \\ S_u\cdot S_v & S_v\cdot S_v \end{bmatrix}$；僅用 `D1` 即可建構初始正定近似 Hessian $H_0 = J^T J + \lambda I$，後續疊代以 2×2 BFGS 校正曲率項（滿足 $s^T y > 10^{-12}\|s\|\|y\|$ 時更新，否則保持正定 LM 阻尼，並在凹面焦點區自動增大 $\lambda$ 確保嚴格下降）。
     - 單步限幅 $|\Delta u| \le 0.25(u_{\max}-u_{\min})$、$|\Delta v| \le 0.25(v_{\max}-v_{\min})$，並以 Active-Set KKT 投影維持於非週期參數盒內；最多 25 步，收斂條件 $\|g\|_\infty < 10^{-8}$ 或步長 $< 10^{-9}$。
   - **多起點暖啟動與防跳面**：首點於 9×9 網格取距離最小之前 3 個種子分別求解取最優；後續取樣點先以 `prevUV` 暖啟動，若與 9×9 網格最佳點距離差超過 `1e-3` mm 則補跑網格 Top-3，杜絕凹面焦點跳躍。
   - **裁剪面與內孔自動分段**：對每個收斂點 $S(u_k, v_k)$，以 `BRepBuilderAPI_MakeVertex` 建點並呼叫 `BRepExtrema_DistShapeShape_2(vtx, face, Extrema_ExtFlag_MINMAX).Value()`；若 $> \text{trimTol}$ 則標記為「孔外/邊界外 (`onFace = false`)」。凡相鄰兩取樣點發生 `in -> out` 或 `out -> in` 轉態，在參數區間 $[t_k, t_{k+1}]$ 執行 **8～10 次二分法**精確定位孔緣交點 $t^*$，再將連續有效段分別以 `solveClampedCubicBSpline3D` -> `Geom_BSplineCurve_1`（`trackTransient!`）-> `Handle_Geom_Curve_2` -> `BRepBuilderAPI_MakeEdge_24` 建線，超過一條有效段時封裝為 `TopoDS_Compound`。
6. **坑 5：`CONICAL_TO_FACE` 錐頂重合防呆與強制延伸直紋錐面**：
   - 先驗證所有來源取樣點至錐頂 `apex` 的最小距離 $> 10^{-3}$ mm，否則立即拋錯（「透視投影頂點與來源曲線重合，無法建構投影錐面」）。
   - 依來源點與目標面合併 AABB 估算最大射線穿透倍率 $s_{\text{scale}} = \max(s_{\text{far}} / s_{\text{near}} \cdot 1.5,\; 2.5)$，使用 `gp_Trsf_1.SetScale_1(apexPnt, s_scale)` + `BRepBuilderAPI_Transform_2` 將來源 Wire 沿射線等比放大越過目標面。
   - 建立 `BRepOffsetAPI_ThruSections(false, true, 1e-4)`（`isSolid = false, ruled = true`），依序 `AddVertex(apexVtx)`、`AddWire(scaledSourceWire)`、`Build()` 產出精確直紋圓錐/多面錐殼，再以 `BRepAlgoAPI_Section_3(coneShell, targetShape, false)` + `Approximation(true)` + `chainEdgesToWires` 提取透視交線（並過濾掉位於錐頂反向負射線之無效分支，僅保留與來源同側 $\overrightarrow{\text{apex}\to P}\cdot\overrightarrow{\text{apex}\to Q} > 0$ 的正向透視交線）。
7. **坑 6 與 7：下游掃掠 `SetMode_5` 法向鎖定與 WASM 記憶體三軌零洩漏規範**：
   - `Geom_BSplineCurve_1` 與 `Geom2d_BSplineCurve_1` **強制使用 `scope.trackTransient(...)`** 再交由 `Handle_Geom_Curve_2` / `Handle_Geom2d_Curve_2` 管理；所有回傳之最終 `TopoDS_Wire` / `TopoDS_Compound` 透過 `scope.untrack(shape)` 移交給 `ShapeRegistry` 或呼叫端。
   - 凡 `NORMAL_TO_FACE` 逐點迴圈內產生的 `BRepAdaptor_Surface_2`、`gp_Pnt_1`、`gp_Vec_1`、`BRepBuilderAPI_MakeVertex`、`BRepExtrema_DistShapeShape_2` 等高頻短命物件，**必須包覆於每步內層 `OCCTScope.run((innerScope) => { ... })`** 即刻釋放，確保千點取樣下 WASM 線性堆積零膨脹。

---

## 三、 數學考卷（免開瀏覽器之真實 OpenCASCADE WASM 驗收測試）

檔案路徑：`src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts`  
執行指令：`npm run test:occt -- src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts`

### 驗收標準總覽

| 考題 | 幾何場景 | 必須通過的精確數學斷言 |
| :--- | :--- | :--- |
| **Q1** | **模式 A（`SKETCH_ON_FACE`）平行投影**：<br>(1A) 水平線段 $x \in [-10, 10], y = -35, z = 20$ 沿 $+Y$ 投向半徑 $R = 20, H = 40$ 圓柱面（對比 `CLOSEST_TO_SOURCE` 與 `BOTH_DIRECTIONS_ALL`）；<br>(1B) 空間斜線 $(0,0,20)\to(10,10,30)$ 沿 $-Z$ 投向無限基準面 `'plane-front'` ($z=0$)；<br>(1C) 偏離目標圓柱之線段 $x \in [50, 60]$ 防呆 | (1A) `CLOSEST_TO_SOURCE`：`wireCount === 1`，通過 `BRepCheck_Analyzer.IsValid_2()`，弧長對齊精確閉式解 $20\pi/3 \approx 20.94395\text{ mm}$（相對誤差 $< 10^{-3}$），全點位於前壁 $y < 0$ 且 $|\sqrt{x^2+y^2}-20| < 10^{-3}$，並保留首尾 $+X$ 方向；`BOTH_DIRECTIONS_ALL`：`wireCount === 2`，總弧長對齊 $40\pi/3$；<br>(1B) 有界基準面投影產出 `wireCount === 1`，長度對齊 $10\sqrt{2} \approx 14.14214\text{ mm}$（相對誤差 $< 10^{-3}$），$\max |z| < 10^{-5}$；<br>(1C) 未命中目標面主動拋錯。 |
| **Q2** | **模式 B（`SKETCH_ON_SKETCH`）雙草圖交線**：<br>(2A) 草圖 1 為 `plane-front` 上圓 $x^2+y^2=10^2$、草圖 2 為 `plane-top` 上 $45^\circ$ 斜線 $z=x$；<br>(2B) 兩草圖位於平行平面（$z=0$ 與 $z=20$）防呆 | (2A) 兩拉伸曲面交線為封閉 3D 橢圓（半長軸 $a = 10\sqrt{2}$、半短軸 $b = 10$）：`wireCount === 1`、`isClosed === true`、`BRepCheck_Analyzer.IsValid_2() === true`；弧長對齊第二類完全橢圓積分 $4aE(\sqrt{2}/2) \approx 76.403956\text{ mm}$（相對誤差 $< 10^{-3}$）；全取樣點滿足 $|\sqrt{x^2+y^2}-10| < 10^{-3}$ 且 $|z - x| < 10^{-3}$；<br>(2B) 平行平面法向夾角為 0 主動拋錯。 |
| **Q3** | **模式 C（`NORMAL_TO_FACE`）曲面法向正交投影 + BFGS-LM 求解器單測**：<br>(3A) 空間斜線 $(30,-15,5)\to(30,15,35)$ 法向投向 $R=15$ 圓柱面並跨越 $u = 0 / 2\pi$ 接縫 + 凹面焦點區點 $(1.0, 0.5, 20.0)$ 直接單測 `projectPointOntoSurfaceBFGSLM`；<br>(3B) 線段 $(5,20,25)\to(35,20,25)$ 法向投向帶中心 $r=6$ 圓孔之 $40\times 40$ 平面（$z=10$） | (3A) 跨接縫維持單一連續線框 `wireCount === 1`、`BRepCheck_Analyzer.IsValid_2() === true`，弧長對齊高階 Simpson 積分精確值 $L = \int_0^1 \sqrt{(15\theta'(s))^2 + 30^2}\,ds \approx 32.996\text{ mm}$（相對誤差 $< 2\times 10^{-3}$），全點貼合 $|\sqrt{x^2+y^2}-15| < 10^{-3}$；凹面焦點區 `projectPointOntoSurfaceBFGSLM` 必收斂、`iterations <= 15`、殘差距離對齊 $15 - \sqrt{1.25}$ 誤差 $< 10^{-5}\text{ mm}$；<br>(3B) 穿越圓孔自動斷開為 `wireCount === 2`（`TopAbs_COMPOUND`），總弧長對齊 $18.0 \pm 0.05\text{ mm}$，且無任何取樣點落入孔內（$\sqrt{(x-20)^2+(y-20)^2} \ge 5.95$）。 |
| **Q4** | **模式 D（`CONICAL_TO_FACE`）錐形透視投影**：<br>(4A) 錐頂 $(0,0,0)$、來源圓 $r_1=5$ 位於 $z=10$、目標平面位於 $z=30$；<br>(4B) 錐頂與來源圓上點重合 $(5,0,10)$ 防呆 | (4A) 依相似三角形 3 倍透視放大得 $r_2 = 15\text{ mm}$：`wireCount === 1`、`isClosed === true`、`BRepCheck_Analyzer.IsValid_2() === true`，總周長對齊 $30\pi \approx 94.24778\text{ mm}$（相對誤差 $< 10^{-3}$），全取樣點滿足 $|z - 30| < 10^{-3}$ 與 $|\sqrt{x^2+y^2}-15| < 10^{-3}$；<br>(4B) 錐頂重合來源曲線主動拋錯。 |
| **Q5** | **端到端 `DAGEngine` CURVE 隔離 + `SWEEP` 曲面跟隨（`SetMode_5`）+ WASM 記憶體零洩漏壓測**：<br>(5A) `PAD` 圓柱 + `PROJECTED_CURVE` (`SKETCH_ON_FACE`) 完整 `DAGEngine` 重算；<br>(5B) 下游 `SWEEP` 引用 `pathCurveFeatureId` 並以 `AUXILIARY_SPINE`（`SetMode_5`）掃掠 $2\times 4\text{ mm}$ 矩形肋條；<br>(5C) `loadFreshOCCT` 連續 10 輪四模式全流程建構與釋放 | (5A) `PROJECTED_CURVE` 輸出 `bodyKind === 'CURVE'`、`facePositions.length === 0`、`edgePositions.length > 0`，且 `meta.tipFeatureId === 'pad-cyl'` 絕不被覆寫；<br>(5B) 掃掠實體通過 `BRepCheck_Analyzer.IsValid_1`，體積對齊帕普斯精確值 $V = (2\times 4)\cdot(20\pi/3) \approx 167.55\text{ mm}^3$（相對誤差 $< 5\times 10^{-3}$），且網格 $Z$ 邊界嚴格維持 $[19.0, 21.0] \pm 0.05\text{ mm}$（Darboux 零扭轉鐵證）；<br>(5C) 第 3 輪預熱後至第 10 輪結束，`oc.HEAPU8.length` 成長量嚴格 `=== 0`。 |

### 完整考卷程式碼骨架（可直接落地執行）

```ts
/**
 * P0 Stage 3 數學考卷：3D 空間投影曲線四模式核心、BFGS-LM 法向求解、曲面跟隨掃掠與 WASM 零洩漏壓測
 * File: FreeWebCad/src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts
 * 執行指令: npm run test:occt -- src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  makeProjectedCurve,
  projectPointOntoSurfaceBFGSLM,
  type ProjectedCurveEvalContext,
} from '../cad/operations/makeProjectedCurve';
import { tesselateShape } from '../cad/operations/tesselate';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
  type SketchPlaneDefinition,
} from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  FeatureNode,
  PadFeature,
  ProjectedCurveFeature,
  SketchFeature,
  SweepFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../types/occ';

/** 複合辛普森數值積分（供高階精確比對橢圓周長與圓柱斜線法向投影弧長，誤差 < 1e-12） */
function simpsonIntegrate(fn: (t: number) => number, a: number, b: number, panels = 400): number {
  const n = panels % 2 === 0 ? panels : panels + 1;
  const h = (b - a) / n;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < n; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * fn(a + i * h);
  }
  return (sum * h) / 3;
}

/** Q2 3D 空間橢圓周長：x = R cos t, y = R sin t, z = R cos t => ds/dt = R * sqrt(1 + sin^2 t) */
function exactTiltedCylinderEllipsePerimeter(radius: number): number {
  return simpsonIntegrate((t) => radius * Math.sqrt(1 + Math.sin(t) ** 2), 0, 2 * Math.PI, 400);
}

/** Q3A 空間斜線 (30, -15+30s, 5+30s) 法向投影至半徑 R 圓柱之精確弧長 */
function exactCylinderNormalProjectedSegmentLength(radius: number): number {
  return simpsonIntegrate(
    (s) => {
      const y = -15 + 30 * s;
      const dThetaDs = (30 * 30) / (30 * 30 + y * y);
      return Math.hypot(radius * dThetaDs, 30);
    },
    0,
    1,
    400
  );
}

function measureCurveLength(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(shape, props, false, false);
  return props.Mass();
}

function measureSolidVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

/** 找出實體中第一個圓柱側面（GeomAbs_Cylinder）之 TopoDS_Face 與 1-based Face Index */
function findCylindricalFaceRef(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  sourceFeatureId: string,
  scope: OCCTScope
): { face: TopoDS_Face; ref: TopoSubShapeRef } {
  const map = scope.track(new oc.TopTools_IndexedMapOfShape_1());
  oc.TopExp.MapShapes_1(solid, oc.TopAbs_ShapeEnum.TopAbs_FACE, map);
  for (let i = 1; i <= map.Extent(); i++) {
    const face = scope.track(oc.TopoDS.Face_1(map.FindKey(i)));
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (surf.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) {
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const c = scope.track(props.CentreOfMass());
      return {
        face,
        ref: {
          subShapeType: 'FACE',
          subShapeIndex: i,
          sourceFeatureId,
          centroid: { x: c.X(), y: c.Y(), z: c.Z() },
          surfaceType: 'CYLINDER',
        },
      };
    }
  }
  throw new Error('Test setup failed: cylindrical face not found');
}

/** 找出實體中位於指定 Z 高度之平坦頂面（GeomAbs_Plane）之 TopoDS_Face 與 1-based Face Index */
function findPlanarFaceAtZRef(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  targetZ: number,
  sourceFeatureId: string,
  scope: OCCTScope
): { face: TopoDS_Face; ref: TopoSubShapeRef } {
  const map = scope.track(new oc.TopTools_IndexedMapOfShape_1());
  oc.TopExp.MapShapes_1(solid, oc.TopAbs_ShapeEnum.TopAbs_FACE, map);
  for (let i = 1; i <= map.Extent(); i++) {
    const face = scope.track(oc.TopoDS.Face_1(map.FindKey(i)));
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (surf.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Plane) {
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const c = scope.track(props.CentreOfMass());
      if (Math.abs(c.Z() - targetZ) < 1e-2) {
        return {
          face,
          ref: {
            subShapeType: 'FACE',
            subShapeIndex: i,
            sourceFeatureId,
            centroid: { x: c.X(), y: c.Y(), z: c.Z() },
            surfaceType: 'PLANE',
          },
        };
      }
    }
  }
  throw new Error(`Test setup failed: planar face at z=${targetZ} not found`);
}

function makeLineSketch(
  id: string,
  plane: SketchPlaneDefinition,
  start: { x: number; y: number },
  end: { x: number; y: number }
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start, end },
    },
    constraints: {},
  };
}

function makeCircleSketch(
  id: string,
  plane: SketchPlaneDefinition,
  radius: number,
  center = { x: 0, y: 0 }
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      c1: { id: 'c1', type: 'CIRCLE', isConstruction: false, center, radius },
    },
    constraints: {},
  };
}

function makeRectSketch(
  id: string,
  plane: SketchPlaneDefinition,
  widthU: number,
  heightV: number
): SketchFeature {
  const hw = widthU / 2;
  const hh = heightV / 2;
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: -hw, y: -hh }, end: { x: hw, y: -hh } },
      l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: hw, y: -hh }, end: { x: hw, y: hh } },
      l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: hw, y: hh }, end: { x: -hw, y: hh } },
      l4: { id: 'l4', type: 'LINE', isConstruction: false, start: { x: -hw, y: hh }, end: { x: -hw, y: -hh } },
    },
    constraints: {},
  };
}

function makeBaseEvalCtx(
  oc: OpenCascadeInstance,
  sketches: SketchFeature[],
  extra?: Partial<ProjectedCurveEvalContext>
): ProjectedCurveEvalContext {
  const sketchMap = new Map<string, SketchFeature>();
  for (const sk of sketches) {
    sketchMap.set(sk.id, sk);
  }
  const planes = new Map<string, SketchPlaneDefinition>([
    ['plane-front', SKETCH_PLANE_FRONT],
    ['plane-top', SKETCH_PLANE_TOP],
    ['plane-right', SKETCH_PLANE_RIGHT],
  ]);
  return {
    oc,
    allFeatures: [...sketches],
    sketchMap,
    evaluatedDatumPlanes: planes,
    evaluatedDatumLines: new Map(),
    evaluatedDatumPoints: new Map(),
    resolveShapeByFeatureId: () => undefined,
    ...extra,
  };
}

function makeDoc(id: string, features: FeatureNode[]): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body 1',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

describe('P0 Stage 3 數學考卷：3D 空間投影曲線四模式核心與曲面跟隨掃掠連動', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('Q1: SKETCH_ON_FACE 圓柱穿透濾波（20π/3 vs 40π/3）、有界基準面投影（10√2）與空投防呆', () => {
    const scope = new OCCTScope();
    try {
      // 建立半徑 R=20, H=40 圓柱體（軸沿 +Z）
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(20, 40));
      const cylSolid = scope.track(mkCyl.Shape());
      const { ref: cylFaceRef } = findCylindricalFaceRef(oc, cylSolid, 'cyl-1', scope);

      // 來源草圖位於 y = -35 平面：2D (u, v) -> 3D (u, -35, v)，水平線段 x ∈ [-10, 10], z = 20
      const srcPlaneYNeg: SketchPlaneDefinition = {
        id: 'plane-y-neg-35',
        name: 'YNeg35',
        origin: { x: 0, y: -35, z: 0 },
        normal: { x: 0, y: 1, z: 0 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };
      const skLine = makeLineSketch('sk-q1-line', srcPlaneYNeg, { x: -10, y: 20 }, { x: 10, y: 20 });
      const skMiss = makeLineSketch('sk-q1-miss', srcPlaneYNeg, { x: 50, y: 20 }, { x: 60, y: 20 });

      // 1B 傾斜平面：origin=(0,0,20), xDir=(1,0,0), yDir=(0, 1/√2, 1/√2) -> (0,0)->(0,0,20), (10,10√2)->(10,10,30)
      const invSqrt2 = Math.SQRT1_2;
      const tiltedPlane: SketchPlaneDefinition = {
        id: 'plane-tilted-q1',
        name: 'TiltedQ1',
        origin: { x: 0, y: 0, z: 20 },
        normal: { x: 0, y: -invSqrt2, z: invSqrt2 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: invSqrt2, z: invSqrt2 },
      };
      const skTilted = makeLineSketch(
        'sk-q1-tilted',
        tiltedPlane,
        { x: 0, y: 0 },
        { x: 10, y: 10 * Math.SQRT2 }
      );

      const ctx = makeBaseEvalCtx(oc, [skLine, skMiss, skTilted], {
        currentSolid: cylSolid,
        resolveShapeByFeatureId: (id) => (id === 'cyl-1' ? cylSolid : undefined),
      });

      // 1A-i. CLOSEST_TO_SOURCE：僅保留近側前壁 (y < 0)，精確弧長 20π/3
      const featClosest: ProjectedCurveFeature = {
        id: 'pc-q1-closest',
        name: 'ProjClosest',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'SKETCH_ON_FACE',
        sourceSketchId: 'sk-q1-line',
        targetFaces: [cylFaceRef],
        customDirection: { x: 0, y: 1, z: 0 },
        bidirectional: true,
        resultFilter: 'CLOSEST_TO_SOURCE',
      };
      const resClosest = makeProjectedCurve(featClosest, ctx, scope);
      scope.track(resClosest.shape);

      expect(resClosest.wireCount).toBe(1);
      const chkClosest = scope.track(new oc.BRepCheck_Analyzer(resClosest.shape, true));
      expect(chkClosest.IsValid_2()).toBe(true);

      const expectedSingleArc = (20 * Math.PI) / 3;
      const measuredSingleArc = measureCurveLength(oc, resClosest.shape, scope);
      expect(Math.abs(measuredSingleArc - expectedSingleArc) / expectedSingleArc).toBeLessThan(1e-3);
      expect(resClosest.samplePoints.length).toBeGreaterThanOrEqual(8);

      for (const p of resClosest.samplePoints) {
        expect(p.y).toBeLessThan(0);
        expect(Math.abs(Math.hypot(p.x, p.y) - 20)).toBeLessThan(1e-3);
        expect(Math.abs(p.z - 20)).toBeLessThan(1e-3);
      }
      // 驗證方向一致性：起點 x < 終點 x（對應來源 (-10 -> +10)）
      const firstPt = resClosest.samplePoints[0];
      const lastPt = resClosest.samplePoints[resClosest.samplePoints.length - 1];
      expect(firstPt.x).toBeLessThan(lastPt.x);

      // 1A-ii. BOTH_DIRECTIONS_ALL：保留前後雙壁，共 2 條線框，總弧長 40π/3
      const featAll: ProjectedCurveFeature = {
        ...featClosest,
        id: 'pc-q1-all',
        resultFilter: 'BOTH_DIRECTIONS_ALL',
      };
      const resAll = makeProjectedCurve(featAll, ctx, scope);
      scope.track(resAll.shape);

      expect(resAll.wireCount).toBe(2);
      const measuredDoubleArc = measureCurveLength(oc, resAll.shape, scope);
      expect(Math.abs(measuredDoubleArc - 2 * expectedSingleArc) / (2 * expectedSingleArc)).toBeLessThan(1e-3);

      // 1B. 投影至無限基準面 plane-front (z = 0)：自動建置有界平面，結果長度精確為 10√2
      const featPlane: ProjectedCurveFeature = {
        id: 'pc-q1-plane',
        name: 'ProjToFrontPlane',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'SKETCH_ON_FACE',
        sourceSketchId: 'sk-q1-tilted',
        targetPlaneId: 'plane-front',
        customDirection: { x: 0, y: 0, z: -1 },
        resultFilter: 'CLOSEST_TO_SOURCE',
      };
      const resPlane = makeProjectedCurve(featPlane, ctx, scope);
      scope.track(resPlane.shape);

      expect(resPlane.wireCount).toBe(1);
      const expectedDiag = 10 * Math.SQRT2;
      const measuredDiag = measureCurveLength(oc, resPlane.shape, scope);
      expect(Math.abs(measuredDiag - expectedDiag) / expectedDiag).toBeLessThan(1e-3);
      expect(Math.max(...resPlane.samplePoints.map((p) => Math.abs(p.z)))).toBeLessThan(1e-5);

      // 1C. 完全偏離目標圓柱面 -> 必須明確拋錯
      const featMiss: ProjectedCurveFeature = {
        ...featClosest,
        id: 'pc-q1-miss',
        sourceSketchId: 'sk-q1-miss',
      };
      expect(() => makeProjectedCurve(featMiss, ctx, scope)).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('Q2: SKETCH_ON_SKETCH 圓柱面與 45° 斜面交線為封閉 3D 橢圓（周長 4aE(√2/2)）與平行平面防呆', () => {
    const scope = new OCCTScope();
    try {
      // 草圖 1 (plane-front, z=0): 圓 x^2 + y^2 = 10^2
      const skCircle = makeCircleSketch('sk-q2-circle', SKETCH_PLANE_FRONT, 10);
      // 草圖 2 (plane-top, y=0, xDir=(1,0,0), yDir=(0,0,-1)): 2D (-20,20)->(20,-20) 對應 3D (-20,0,-20)->(20,0,20)，即 z = x
      const skSlope = makeLineSketch('sk-q2-slope', SKETCH_PLANE_TOP, { x: -20, y: 20 }, { x: 20, y: -20 });

      // 平行平面草圖（法向同為 +Z）供防呆測試
      const parallelPlane: SketchPlaneDefinition = {
        ...SKETCH_PLANE_FRONT,
        id: 'plane-front-z20',
        origin: { x: 0, y: 0, z: 20 },
      };
      const skParallel = makeLineSketch('sk-q2-parallel', parallelPlane, { x: -10, y: 0 }, { x: 10, y: 0 });

      const ctx = makeBaseEvalCtx(oc, [skCircle, skSlope, skParallel]);

      // 2A. 雙草圖合成封閉 3D 橢圓
      const featEllipse: ProjectedCurveFeature = {
        id: 'pc-q2-ellipse',
        name: 'SketchOnSketchEllipse',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'SKETCH_ON_SKETCH',
        sourceSketchId: 'sk-q2-circle',
        secondarySketchId: 'sk-q2-slope',
      };
      const res = makeProjectedCurve(featEllipse, ctx, scope);
      scope.track(res.shape);

      expect(res.wireCount).toBe(1);
      expect(res.isClosed).toBe(true);
      const chk = scope.track(new oc.BRepCheck_Analyzer(res.shape, true));
      expect(chk.IsValid_2()).toBe(true);

      const expectedPerimeter = exactTiltedCylinderEllipsePerimeter(10); // ~76.403956 mm
      const measuredPerimeter = measureCurveLength(oc, res.shape, scope);
      expect(Math.abs(measuredPerimeter - expectedPerimeter) / expectedPerimeter).toBeLessThan(1e-3);

      for (const p of res.samplePoints) {
        expect(Math.abs(Math.hypot(p.x, p.y) - 10)).toBeLessThan(1e-3);
        expect(Math.abs(p.z - p.x)).toBeLessThan(1e-3);
      }

      // 2B. 兩草圖平面法向平行 -> 必須主動拋錯
      const featParallel: ProjectedCurveFeature = {
        id: 'pc-q2-parallel',
        name: 'ParallelError',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'SKETCH_ON_SKETCH',
        sourceSketchId: 'sk-q2-circle',
        secondarySketchId: 'sk-q2-parallel',
      };
      expect(() => makeProjectedCurve(featParallel, ctx, scope)).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('Q3: NORMAL_TO_FACE 跨圓柱接縫連續投影 + 凹面焦點 BFGS-LM 單測 + 帶孔裁剪面自動斷開 (18.0 mm)', () => {
    const scope = new OCCTScope();
    try {
      // 3A. 半徑 R=15 圓柱（u = 0 / 2π 接縫位於 +X 軸）
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(15, 40));
      const cylSolid = scope.track(mkCyl.Shape());
      const { face: cylFace, ref: cylFaceRef } = findCylindricalFaceRef(oc, cylSolid, 'cyl-q3', scope);

      // 直接單測純 TS D1-only BFGS-LM 求解器：查詢點位於圓柱內部近軸凹面焦點區 (1.0, 0.5, 20.0)
      const focalRes = projectPointOntoSurfaceBFGSLM(oc, cylFace, { x: 1.0, y: 0.5, z: 20.0 });
      expect(focalRes.converged).toBe(true);
      expect(focalRes.iterations).toBeLessThanOrEqual(15);
      const expectedFocalDist = 15 - Math.hypot(1.0, 0.5);
      expect(Math.abs(focalRes.distance - expectedFocalDist)).toBeLessThan(1e-5);
      expect(Math.abs(Math.hypot(focalRes.point.x, focalRes.point.y) - 15)).toBeLessThan(1e-5);
      expect(Math.abs(focalRes.point.z - 20.0)).toBeLessThan(1e-5);

      // 空間斜線跨越 +X 軸接縫：x = 30, y ∈ [-15, 15], z ∈ [5, 35]
      const planeX30: SketchPlaneDefinition = {
        id: 'plane-x30',
        name: 'PlaneX30',
        origin: { x: 30, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 },
        xDir: { x: 0, y: 1, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };
      const skSeamLine = makeLineSketch('sk-q3-seam', planeX30, { x: -15, y: 5 }, { x: 15, y: 35 });

      const ctxSeam = makeBaseEvalCtx(oc, [skSeamLine], {
        currentSolid: cylSolid,
        resolveShapeByFeatureId: (id) => (id === 'cyl-q3' ? cylSolid : undefined),
      });

      const featSeam: ProjectedCurveFeature = {
        id: 'pc-q3-seam',
        name: 'NormalAcrossSeam',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'NORMAL_TO_FACE',
        sourceSketchId: 'sk-q3-seam',
        targetFaces: [cylFaceRef],
        approximationTolerance: 1e-3,
        sampleDensity: 48,
        splitAtDiscontinuity: true,
      };
      const resSeam = makeProjectedCurve(featSeam, ctxSeam, scope);
      scope.track(resSeam.shape);

      expect(resSeam.wireCount).toBe(1);
      const chkSeam = scope.track(new oc.BRepCheck_Analyzer(resSeam.shape, true));
      expect(chkSeam.IsValid_2()).toBe(true);

      const expectedSeamLen = exactCylinderNormalProjectedSegmentLength(15);
      const measuredSeamLen = measureCurveLength(oc, resSeam.shape, scope);
      expect(Math.abs(measuredSeamLen - expectedSeamLen) / expectedSeamLen).toBeLessThan(2e-3);

      for (const p of resSeam.samplePoints) {
        expect(Math.abs(Math.hypot(p.x, p.y) - 15)).toBeLessThan(1e-3);
        expect(p.z).toBeGreaterThanOrEqual(5 - 1e-3);
        expect(p.z).toBeLessThanOrEqual(35 + 1e-3);
      }

      // 3B. 帶中心 r=6 圓孔之 [0,40]x[0,40] 平板 (頂面 z = 10)
      const mkPlate = scope.track(new oc.BRepPrimAPI_MakeBox_2(40, 40, 10));
      const plateSolid = scope.track(mkPlate.Shape());
      const holeOrigin = scope.track(new oc.gp_Pnt_3(20, 20, -5));
      const holeDir = scope.track(new oc.gp_Dir_4(0, 0, 1));
      const holeAx2 = scope.track(new oc.gp_Ax2_3(holeOrigin, holeDir));
      const mkHoleCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3(holeAx2, 6, 20));
      const holeSolid = scope.track(mkHoleCyl.Shape());
      const mkCut = scope.track(new oc.BRepAlgoAPI_Cut_3(plateSolid, holeSolid));
      const holedPlate = scope.track(mkCut.Shape());
      const { ref: topFaceRef } = findPlanarFaceAtZRef(oc, holedPlate, 10, 'plate-holed', scope);

      // 來源線段位於 z = 25：(5, 20, 25) -> (35, 20, 25)，貫穿 (20, 20) r=6 圓孔 => 有效殘長 9 + 9 = 18 mm
      const planeZ25: SketchPlaneDefinition = {
        ...SKETCH_PLANE_FRONT,
        id: 'plane-z25',
        origin: { x: 0, y: 0, z: 25 },
      };
      const skHoleLine = makeLineSketch('sk-q3-hole-line', planeZ25, { x: 5, y: 20 }, { x: 35, y: 20 });

      const ctxHole = makeBaseEvalCtx(oc, [skHoleLine], {
        currentSolid: holedPlate,
        resolveShapeByFeatureId: (id) => (id === 'plate-holed' ? holedPlate : undefined),
      });

      const featHole: ProjectedCurveFeature = {
        id: 'pc-q3-hole',
        name: 'NormalAcrossHole',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'NORMAL_TO_FACE',
        sourceSketchId: 'sk-q3-hole-line',
        targetFaces: [topFaceRef],
        approximationTolerance: 1e-3,
        sampleDensity: 60,
        splitAtDiscontinuity: true,
      };
      const resHole = makeProjectedCurve(featHole, ctxHole, scope);
      scope.track(resHole.shape);

      expect(resHole.wireCount).toBe(2);
      expect(resHole.shape.ShapeType()).toBe(oc.TopAbs_ShapeEnum.TopAbs_COMPOUND);
      const measuredHoleLen = measureCurveLength(oc, resHole.shape, scope);
      expect(Math.abs(measuredHoleLen - 18.0)).toBeLessThan(0.05);

      for (const p of resHole.samplePoints) {
        expect(Math.abs(p.z - 10)).toBeLessThan(1e-3);
        expect(Math.hypot(p.x - 20, p.y - 20)).toBeGreaterThanOrEqual(6 - 0.05);
      }
    } finally {
      scope.dispose();
    }
  });

  it('Q4: CONICAL_TO_FACE 3 倍透視放大圓周長 (30π) 與錐頂重合防呆', () => {
    const scope = new OCCTScope();
    try {
      // 目標平板：[-30,30]x[-30,30]x[20,30]，取頂面 z = 30
      const pMin = scope.track(new oc.gp_Pnt_3(-30, -30, 20));
      const pMax = scope.track(new oc.gp_Pnt_3(30, 30, 30));
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_4(pMin, pMax));
      const targetBox = scope.track(mkBox.Shape());
      const { ref: z30FaceRef } = findPlanarFaceAtZRef(oc, targetBox, 30, 'box-z30', scope);

      // 來源圓：r1 = 5 位於 z = 10，錐頂位於 (0, 0, 0) => z=30 處應精準放大 3 倍成 r2 = 15
      const planeZ10: SketchPlaneDefinition = {
        ...SKETCH_PLANE_FRONT,
        id: 'plane-z10',
        origin: { x: 0, y: 0, z: 10 },
      };
      const skCircle = makeCircleSketch('sk-q4-circle', planeZ10, 5);

      const ctx = makeBaseEvalCtx(oc, [skCircle], {
        currentSolid: targetBox,
        evaluatedDatumPoints: new Map([['dp-origin', { x: 0, y: 0, z: 0 }]]),
        resolveShapeByFeatureId: (id) => (id === 'box-z30' ? targetBox : undefined),
      });

      const featConical: ProjectedCurveFeature = {
        id: 'pc-q4-conical',
        name: 'ConicalMagnify3x',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'CONICAL_TO_FACE',
        sourceSketchId: 'sk-q4-circle',
        targetFaces: [z30FaceRef],
        apexPointRef: 'dp-origin',
      };
      const res = makeProjectedCurve(featConical, ctx, scope);
      scope.track(res.shape);

      expect(res.wireCount).toBe(1);
      expect(res.isClosed).toBe(true);
      const chk = scope.track(new oc.BRepCheck_Analyzer(res.shape, true));
      expect(chk.IsValid_2()).toBe(true);

      const expectedCircumference = 2 * Math.PI * 15; // 30π ≈ 94.24778 mm
      const measuredCircumference = measureCurveLength(oc, res.shape, scope);
      expect(Math.abs(measuredCircumference - expectedCircumference) / expectedCircumference).toBeLessThan(1e-3);

      for (const p of res.samplePoints) {
        expect(Math.abs(p.z - 30)).toBeLessThan(1e-3);
        expect(Math.abs(Math.hypot(p.x, p.y) - 15)).toBeLessThan(1e-3);
      }

      // 4B. 錐頂重合來源圓上點 (5, 0, 10) -> 必須主動拋錯
      const featBadApex: ProjectedCurveFeature = {
        ...featConical,
        id: 'pc-q4-bad-apex',
        apexPointRef: undefined,
        apexPoint: { x: 5, y: 0, z: 10 },
      };
      expect(() => makeProjectedCurve(featBadApex, ctx, scope)).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('Q5: DAGEngine CURVE 隔離 + 下游 SWEEP 曲面跟隨 (SetMode_5) 精確體積與零扭轉 + 10 輪 WASM 零洩漏壓測', async () => {
    // --- 5A & 5B: 完整 DAGEngine 管線整合 ---
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const skCyl = makeCircleSketch('sk-cyl', SKETCH_PLANE_FRONT, 20);
    const padCyl: PadFeature = {
      id: 'pad-cyl',
      name: 'BaseCylinder',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-cyl',
      depth: 40,
      isSymmetric: false,
      isReversed: false,
    };

    // 先算基礎圓柱以取得精確圓柱側面 TNP Ref
    engine.recomputeDocument(makeDoc('doc-q5-init', [skCyl, padCyl]), oc);
    const initScope = new OCCTScope();
    let cylFaceRef: TopoSubShapeRef;
    try {
      const baseSolid = registry.get('pad-cyl')!;
      expect(baseSolid).toBeDefined();
      cylFaceRef = findCylindricalFaceRef(oc, baseSolid, 'pad-cyl', initScope).ref;
    } finally {
      initScope.dispose();
    }

    const srcPlaneYNeg: SketchPlaneDefinition = {
      id: 'plane-q5-yneg',
      name: 'YNeg35',
      origin: { x: 0, y: -35, z: 0 },
      normal: { x: 0, y: 1, z: 0 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 0, z: 1 },
    };
    const skSrcLine = makeLineSketch('sk-q5-src', srcPlaneYNeg, { x: -10, y: 20 }, { x: 10, y: 20 });

    const projFeat: ProjectedCurveFeature = {
      id: 'pc-q5-arc',
      name: 'CylProjectedArc',
      type: 'PROJECTED_CURVE',
      isVisible: true,
      isSuppressed: false,
      mode: 'SKETCH_ON_FACE',
      sourceSketchId: 'sk-q5-src',
      targetFaces: [cylFaceRef],
      customDirection: { x: 0, y: 1, z: 0 },
      bidirectional: true,
      resultFilter: 'CLOSEST_TO_SOURCE',
    };

    // 5A. 僅有 PAD + PROJECTED_CURVE：驗證 CURVE 輸出且不覆寫 pad-cyl 之 tipFeatureId
    const curvePayloads = engine.recomputeDocument(
      makeDoc('doc-q5-curve', [skCyl, padCyl, skSrcLine, projFeat]),
      oc
    );
    const curveMeta = engine.getLastRecomputeMetadata();
    expect(curveMeta?.featureErrors).toEqual({});
    expect(curveMeta?.tipFeatureId).toBe('pad-cyl');

    const projPayload = curvePayloads.find((p) => p.featureId === 'pc-q5-arc');
    expect(projPayload).toBeDefined();
    expect(projPayload!.bodyKind).toBe('CURVE');
    expect(projPayload!.facePositions.length).toBe(0);
    expect(projPayload!.edgePositions.length).toBeGreaterThan(0);

    // 5B. 下游 SWEEP 引用 pathCurveFeatureId + AUXILIARY_SPINE（觸發 buildSurfaceNormalAuxSpineWire + SetMode_5）
    // 起點位於 (-10, -10√3, 20)，弧切向 t = (√3/2, -1/2, 0)，xDir = (0,0,1)，yDir = t × xDir = (-1/2, -√3/2, 0) = 圓柱外法向
    const startNormalPlane: SketchPlaneDefinition = {
      id: 'plane-q5-sweep-profile',
      name: 'SweepProfileNormal',
      origin: { x: -10, y: -10 * Math.sqrt(3), z: 20 },
      normal: { x: Math.sqrt(3) / 2, y: -0.5, z: 0 },
      xDir: { x: 0, y: 0, z: 1 },
      yDir: { x: -0.5, y: -Math.sqrt(3) / 2, z: 0 },
    };
    // 矩形截面：沿 Z 高 2.0 mm，沿圓柱徑向寬 4.0 mm
    const skProfile = makeRectSketch('sk-q5-profile', startNormalPlane, 2.0, 4.0);
    const sweepFeat: SweepFeature = {
      id: 'sw-q5-rib',
      name: 'SurfaceFollowRib',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-q5-profile',
      pathCurveFeatureId: 'pc-q5-arc',
      orientationMode: 'AUXILIARY_SPINE', // 未填 auxiliarySpineFeatureId -> 自動貼合目標曲面法向 (SetMode_5)
      transitionMode: 'TRANSFORMED',
      mergeSolids: false,
    };

    const sweepPayloads = engine.recomputeDocument(
      makeDoc('doc-q5-sweep', [skCyl, padCyl, skSrcLine, projFeat, skProfile, sweepFeat]),
      oc
    );
    expect(engine.getLastRecomputeMetadata()?.featureErrors).toEqual({});
    expect(sweepPayloads.some((p) => p.featureId === 'sw-q5-rib' && p.bodyKind === 'SOLID')).toBe(true);

    const sweepScope = new OCCTScope();
    try {
      const ribSolid = registry.get('sw-q5-rib')!;
      expect(ribSolid).toBeDefined();
      const chk = sweepScope.track(new oc.BRepCheck_Analyzer(ribSolid, true));
      expect(chk.IsValid_1(ribSolid)).toBe(true);

      // 依帕普斯質心定理：矩形質心沿 R=20 圓弧行進 20π/3，無扭轉精確體積 V = (2 * 4) * (20π/3)
      const expectedVol = 2.0 * 4.0 * ((20 * Math.PI) / 3);
      const measuredVol = measureSolidVolume(oc, ribSolid, sweepScope);
      expect(Math.abs(measuredVol - expectedVol) / expectedVol).toBeLessThan(5e-3);

      // 零扭轉鐵證：掃掠後全肋條網格 Z 範圍嚴格維持在 [19.0, 21.0] ± 0.05 mm
      const mesh = tesselateShape(oc, ribSolid, 0.25);
      let zMin = Infinity;
      let zMax = -Infinity;
      for (let i = 2; i < mesh.facePositions.length; i += 3) {
        const z = mesh.facePositions[i];
        if (z < zMin) zMin = z;
        if (z > zMax) zMax = z;
      }
      expect(Math.abs(zMin - 19.0)).toBeLessThan(0.05);
      expect(Math.abs(zMax - 21.0)).toBeLessThan(0.05);
    } finally {
      sweepScope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }

    // --- 5C: 獨立新鮮 WASM 實例連續 10 輪四模式全流程零洩漏壓測 ---
    const freshOc = await loadFreshOCCT();
    let baselineHeap = 0;

    for (let round = 1; round <= 10; round++) {
      const iterScope = new OCCTScope();
      try {
        const cyl = iterScope.track(iterScope.track(new freshOc.BRepPrimAPI_MakeCylinder_1(15, 40)).Shape());
        const { ref: cylRef } = findCylindricalFaceRef(freshOc, cyl, 'cyl-stress', iterScope);

        const pMin = iterScope.track(new freshOc.gp_Pnt_3(-30, -30, 20));
        const pMax = iterScope.track(new freshOc.gp_Pnt_3(30, 30, 30));
        const box = iterScope.track(iterScope.track(new freshOc.BRepPrimAPI_MakeBox_4(pMin, pMax)).Shape());
        const { ref: boxRef } = findPlanarFaceAtZRef(freshOc, box, 30, 'box-stress', iterScope);

        const skA = makeLineSketch(
          'sk-a',
          {
            id: 'p-a',
            name: 'PA',
            origin: { x: 0, y: -30, z: 0 },
            normal: { x: 0, y: 1, z: 0 },
            xDir: { x: 1, y: 0, z: 0 },
            yDir: { x: 0, y: 0, z: 1 },
          },
          { x: -7, y: 20 },
          { x: 7, y: 20 }
        );
        const skB1 = makeCircleSketch('sk-b1', SKETCH_PLANE_FRONT, 8);
        const skB2 = makeLineSketch('sk-b2', SKETCH_PLANE_TOP, { x: -15, y: 15 }, { x: 15, y: -15 });
        const skD = makeCircleSketch(
          'sk-d',
          { ...SKETCH_PLANE_FRONT, id: 'p-z10', origin: { x: 0, y: 0, z: 10 } },
          4
        );

        const ctx = makeBaseEvalCtx(freshOc, [skA, skB1, skB2, skD], {
          currentSolid: cyl,
          resolveShapeByFeatureId: (id) => (id === 'cyl-stress' ? cyl : id === 'box-stress' ? box : undefined),
        });

        const r1 = makeProjectedCurve(
          {
            id: `pc-a-${round}`,
            name: 'A',
            type: 'PROJECTED_CURVE',
            isVisible: true,
            isSuppressed: false,
            mode: 'SKETCH_ON_FACE',
            sourceSketchId: 'sk-a',
            targetFaces: [cylRef],
            customDirection: { x: 0, y: 1, z: 0 },
            resultFilter: 'CLOSEST_TO_SOURCE',
          },
          ctx,
          iterScope
        );
        iterScope.track(r1.shape);

        const r2 = makeProjectedCurve(
          {
            id: `pc-b-${round}`,
            name: 'B',
            type: 'PROJECTED_CURVE',
            isVisible: true,
            isSuppressed: false,
            mode: 'SKETCH_ON_SKETCH',
            sourceSketchId: 'sk-b1',
            secondarySketchId: 'sk-b2',
          },
          ctx,
          iterScope
        );
        iterScope.track(r2.shape);

        const r3 = makeProjectedCurve(
          {
            id: `pc-c-${round}`,
            name: 'C',
            type: 'PROJECTED_CURVE',
            isVisible: true,
            isSuppressed: false,
            mode: 'NORMAL_TO_FACE',
            sourceSketchId: 'sk-a',
            targetFaces: [cylRef],
            sampleDensity: 32,
          },
          ctx,
          iterScope
        );
        iterScope.track(r3.shape);

        const r4 = makeProjectedCurve(
          {
            id: `pc-d-${round}`,
            name: 'D',
            type: 'PROJECTED_CURVE',
            isVisible: true,
            isSuppressed: false,
            mode: 'CONICAL_TO_FACE',
            sourceSketchId: 'sk-d',
            targetFaces: [boxRef],
            apexPoint: { x: 0, y: 0, z: 0 },
          },
          ctx,
          iterScope
        );
        iterScope.track(r4.shape);

        expect(r1.totalLength).toBeGreaterThan(10);
        expect(r2.totalLength).toBeGreaterThan(50);
        expect(r3.totalLength).toBeGreaterThan(10);
        expect(r4.totalLength).toBeGreaterThan(60);
      } finally {
        iterScope.dispose();
      }

      if (round === 3) {
        baselineHeap = freshOc.HEAPU8.length;
      }
    }

    expect(freshOc.HEAPU8.length - baselineHeap).toBe(0);
  }, 180000);
});
```
