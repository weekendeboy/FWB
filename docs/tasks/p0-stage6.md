# P0 Stage 6 設計圖：圓角頂點縮進（Setback Vertex Blend）七階段混合重建引擎與無 `GeomProjLib` 之面內 UV 橋接核心

> **階段目標**：在不更動 UI、Three.js 視埠、`cad.worker.ts`、`worker-rpc.ts`、`DAGEngine.ts`、`tesselate.ts`、`makeFilletChamfer.ts`、`filletHybridRecovery.ts` 與 `src/types/occ.ts` 的前提下，於 CAD Worker 核心層建立工業級 **「圓角頂點縮進（Setback Vertex Blend）」** 最小閉環：
> 1. **契約層向下相容擴充（`src/types/features.ts`）**：
>    - 新增 `SetbackPatchContinuity`（`'G1' | 'G2'`）、`SetbackEdgeDistance`、`SetbackVertexSpec`，並向下相容擴充既有 `FilletFeature`（新增可選欄位 `setbackVertices?: SetbackVertexSpec[]`）；
>    - 當 `setbackVertices` 為空或未設定時，既有等半徑／變半徑圓角 100% 原封不動走既定 `makeFilletChamfer.ts`，達成零回歸風險。
> 2. **七階段 2N 邊頂點縮進重建引擎（新增 `src/workers/cad/operations/makeSetbackFillet.ts`）**：
>    - 內建零 `any` 之執行期 WASM 綁定能力探針 `resolveSetbackFilletRuntimeApis(oc)`，嚴格避開本專案 `src/types/occ.ts` 未綁定的 `GeomProjLib`、`ShapeFix_Edge`、`GeomAPI_ProjectPointOnSurf`、`TopExp.MapShapesAndAncestors`、`BRepFilletAPI_MakeFillet::SetRadius/SetFilletShape/Generated/Modified/Contour/Abscissa`、`BRepOffsetAPI_MakeFilling::SetConstrParam/SetResolParam/SetApproxParam/G0Error/G1Error/G2Error`；
>    - **階段 1（單體深拷貝隔離＋TS 環狀鄰接圖）**：自多實體 `TopoDS_Compound` 以 `IsSame()` 鎖定目標單一 `TopoDS_Solid`，以 `BRepBuilderAPI_Copy_2(solid, true, false)` 獨立拷貝底層幾何，絕不汙染其餘獨立實體；以 `TopExp_Explorer_2` 重建圍繞頂點 $V$ 之逆時針有序環狀鄰接表 $(e_0, S_0, e_1, S_1, \dots, e_{N-1}, S_{N-1})$，計算各邊凸凹性與內部二面角 $\theta_i$；
>    - **階段 2（自然停止距離預檢與防呆夾限）**：對每張相鄰面 $S_k$ 精確計算彈簧線偏移寬度 $w_i = R_i \cot(\theta_i / 2)$ 與自然停止距離 $s_{i,k} = \frac{w_j + w_i \cos\alpha_{ij}}{\sin\alpha_{ij}}$，加上安全緩衝 $\delta_{\text{safe}} = 0.05 \max(R_i, R_{\text{adj}})$，同時校驗單邊總長與同邊雙端縮進不重疊（$d_{i,A} + d_{i,B} < L(e_i) - \epsilon_{\text{strip}}$），低於物理極限時立即拋出明確繁體中文錯誤；
>    - **階段 3（邊圓角條帶生成與正交截面截斷）**：沿每條參與邊 $e_i$ 自頂點 $V$ 退縮弧長 $d_i$ 求得截斷點 $C_i^{\text{pt}}$ 與切向 $\hat{t}_i$，透過無角點衝突之 `BRepFilletAPI_MakeFillet` 建構滾球圓角帶（必要時經 `ComputedSurface(ic, is)` 萃取），再以過 $C_i^{\text{pt}}$、法向平行 $\hat{t}_i$ 之正交切割面（`MakeFace_9`）搭配 `BRepAlgoAPI_Splitter_1` / `BRepAlgoAPI_Section_3` 垂直截斷並捨棄近頂點殘段，擷取圓角端弧 $C_i$、左右彈簧點 $P_{i,k}$ 與指向頂點之單位彈簧切向量 $\hat{T}_{i,k}$；
>    - **階段 4（無 `GeomProjLib` 之面內阻尼 LM UV 反算＋週期接縫解包＋G1 三次 Bézier 橋接邊直建）**：僅用已綁定之 `BRepAdaptor_Surface_2(S_k, true).D1()` 執行 9×9 粗網格＋阻尼 Levenberg-Marquardt UV 反算（收斂至 $< 10^{-11}\text{ mm}$），對圓柱／圓錐／球面／環面自動解包跨接縫週期參數，以第一基本形式反矩陣 $\mathbf{G}^{-1}$ 將 3D 彈簧切向量精確映射為 UV 切向量，採預設肩比 $k = 0.65$（區間 $[0.60, 0.67]$；無前向交點時自動退回弦長 Hermite 縮放）建立 `Geom2d_BSplineCurve_1`，並以 `BRepBuilderAPI_MakeEdge_31`＋`BRepLib.BuildCurve3d` 產出兼具合法 PCurve 與同步 3D 曲線之橋接邊 $B_k$；
>    - **階段 5（避開 0° 尖點之原始面零奇異重建）**：絕不對含殘留舊彈簧線之已倒圓面執行局部切割，改以原始未倒圓面 $S_k$ 依「未受影響外邊 → $e_i$ 保留彈簧邊 → 橋接邊 $B_k$ → $e_{i+1}$ 保留彈簧邊」組裝單一乾淨封閉外迴路，以 `BRepBuilderAPI_MakeFace_21`（平面可走 `MakeFace_16`）重建裁切面 $S'_k$，並以 `makeFace.Add(innerWire)` 100% 補回原始面既有內孔迴路；
>    - **階段 6（2N 邊變分補丁＋凹凸分類導引＋TS 邊界誤差採樣＋2N 四邊形放射備援）**：依嚴格循環順序將 $N$ 條圓角端弧 $C_i$ 與 $N$ 條橋接邊 $B_k$ 連同支撐面送入 `BRepOffsetAPI_MakeFilling`（`Add_2`），載入經雙射投影檢核之嚴格正交平面 `LoadInitSurface`；純凸／純凹角以最小平方切面交匯頂點折衷錨點 $P_{\text{center}} = \frac{1}{2}(C_b + A_{\text{apex}})$ 經 `Add_4` 防塌陷，混合凹凸鞍角（`MIXED_SADDLE`）嚴禁注入凸頂點；建構後於 TS 端每邊採樣 7 點驗證 G0 間隙 $\le 0.01\text{ mm}$、G1 法向角 $\le 0.5^\circ$，失敗或超標時自動拆為 $2N$ 張四邊形（$V=4N+1, E=6N, F=2N, \chi=1$）逐塊填補（優先 4 邊 G1 `MakeFilling`，極端塊降級 `GeomFill_BSplineCurves_4` CoonsStyle）；
>    - **階段 7（外法向校準＋階梯容差縫合＋實體閉合驗證＋多體無損重組）**：依平均參考外法向 $\hat{n}_{\text{avg}}$ 翻正補丁，走 `BRepBuilderAPI_Sewing(1e-4, true, true, true, false)`（`NbFreeEdges() > 0` 僅階梯放寬至 `5e-4` 重試一次）→ `BRepBuilderAPI_MakeSolid_3` → `BRepLib.OrientClosedSolid` → `BRepCheck_Analyzer(solid, true)`＋正體積驗證（異常時經 `ShapeFix_Shape_2` 修復，嚴禁盲目呼叫 `ShapeUpgrade_UnifySameDomain`），最後僅將重建後之單體換回多體 `TopoDS_Compound`。
> 3. **DAG 執行器與指紋依賴圖接線（`dagFeatureExecutor.ts` 與 `dagFingerprint.ts`）**：
>    - `dagFeatureExecutor.ts` 於 `case 'FILLET'` 透過既有 `resolveRefWithHistoryOrThrow` 解析所有 `setbackVertices` 內之 `vertexRef` 與 `edgeDistances[].edgeRef`；當 `setbackVertices?.length > 0` 時分流至 `makeSetbackFillet`，否則原封不動維持 `makeFilletChamfer`；
>    - `dagFingerprint.ts` 於 `case 'FILLET'` 補齊 `setbackVertices` 上游依賴追蹤與完整參數雜湊，確保修改任一縮進距離／連續性／肩比時精準失效重算、未更動時 100% 快取命中。
> 4. 以真實 OpenCASCADE WASM 無頭數學考卷驗收（`npm run test:occt -- src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts`）。
>
> **後續階段規劃（本關嚴禁越界修改）**：
> - **Stage 6B（Worker 預覽降載與 TNP 頂點回寫）**：於 `src/types/worker-rpc.ts` 擴充 `DAGRepairedFeatureUpdate.setbackVertices?: SetbackVertexSpec[]`、`src/workers/cad/dagFeatureExecutor.ts` 回寫修復後之 `setbackVertices`，以及於 `src/workers/cad/cad.worker.ts` 接通 `generateFeaturePreview` 輕量降載模式（`previewMode: true`：強制 `G1`、`Degree = 3`、`NbPtsOnCur = 10`、`NbIter = 1`，跳過 `ShapeFix_Shape_2` 深度檢查）。
> - **Stage 6C（前端互動 UI 與頂點選取）**：於 `src/ui/LeftPanel/Fillet3DPropertyManager.tsx` 新增頂點縮進清單、各匯聚邊縮進距離輸入框（顯示自然停止距離下限 $d_i^{\min}$）、G1/G2 切換與肩比滑桿，並於視埠 `SelectionRaycaster.ts` / `CADViewport.tsx` 支援在 `FILLET` 編輯模式同步點選匯聚頂點（`VERTEX`）。

---

## 一、 填空題介面（TypeScript 型別與函式簽章）

> 嚴格模式（**零 `any`**），所有 OCCT 呼叫僅限 `src/types/occ.ts` 已實測綁定簽章。
> **嚴禁呼叫**以下未綁定或高風險 API：
> - `GeomProjLib` / `ShapeFix_Edge` / `GeomAPI_ProjectPointOnSurf` / `ShapeAnalysis_Surface` / `BRep_Tool.CurveOnSurface`
> - `TopExp.MapShapesAndAncestors` / `TopTools_IndexedDataMapOfShapeListOfShape_1`（一律改用 `TopExp_Explorer_2` + `IsSame()` + `HashCode()` 於 TS 重建鄰接圖）
> - `BRepFilletAPI_MakeFillet.SetRadius` / `SetFilletShape` / `Generated` / `Modified` / `Contour` / `Abscissa`
> - `BRepOffsetAPI_MakeFilling.SetConstrParam` / `SetResolParam` / `SetApproxParam` / `G0Error` / `G1Error` / `G2Error`
> - `BRepTools.UVBounds_1` 傳入 JS 原始型別 number（C++ out-ref 不會回寫 JS primitive；一律改用 `BRepAdaptor_Surface_2(face, true)` 之 `FirstUParameter()` / `LastUParameter()` / `FirstVParameter()` / `LastVParameter()`）
> - `ShapeUpgrade_UnifySameDomain` 對已含自由曲面縮進補丁之單體無差別化簡（易破壞 G1 補丁邊界）
> - `BRepMesh_IncrementalMesh_2(..., inParallel = true)`（永遠強制 `inParallel = false`）

### 1.1 契約層型別（修改 `src/types/features.ts`）

在 `FilletFeature` 區域新增以下型別並向下相容擴充 `FilletFeature`：

```ts
export type SetbackPatchContinuity = 'G1' | 'G2';

export interface SetbackEdgeDistance {
  edgeRef: TopoSubShapeRef;            // 匯聚於該頂點的邊參照 (subType: 'EDGE')
  setbackDistance: number;             // 沿該邊自頂點退縮之弧長距離 d_i (mm)
}

export interface SetbackVertexSpec {
  vertexRef: TopoSubShapeRef;          // 縮進目標頂點參照 (subType: 'VERTEX')
  edgeDistances: SetbackEdgeDistance[];
  continuity?: SetbackPatchContinuity; // 預設 'G1'；高品質外觀面可選 'G2'
  shoulderRatio?: number;              // 橋接線 Bézier 肩比 k，預設 0.65（建議區間 0.60–0.67）
  allowQuadFallback?: boolean;         // 2N 邊 MakeFilling 失敗時是否自動降級 2N 四邊形細分，預設 true
}

export interface FilletFeature extends BaseFeatureNode {
  type: 'FILLET';
  mode?: FilletMode; // 預設 'CONSTANT'
  radius: number;
  targetEdges: TopoSubShapeRef[]; // 目標拓撲邊線
  variableSpecs?: VariableFilletEdgeSpec[];
  tangentPropagation?: boolean;
  setbackVertices?: SetbackVertexSpec[]; // P0 Stage 6 新增：指定一個或多個頂點的縮進距離設定
}
```

---

### 1.2 圓角頂點縮進幾何核心介面（新增 `src/workers/cad/operations/makeSetbackFillet.ts`）

```ts
import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Solid,
  TopoDS_Face,
  TopoDS_Edge,
  TopoDS_Vertex,
  BRepAdaptor_Surface,
} from '../../../types/occ';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type {
  FilletMode,
  SetbackPatchContinuity,
  SetbackVertexSpec,
  VariableFilletEdgeSpec,
} from '../../../types/features';
import type { OCCTScope } from '../OCCTScope';
import type { SubShapeIndex } from './tesselate';

/** 邊線於目標頂點處之凹凸性分類 */
export type EdgeConvexity = 'CONVEX' | 'CONCAVE' | 'SMOOTH';

/** 縮進目標頂點之整體角點凹凸分類 */
export type VertexCornerConvexity = 'ALL_CONVEX' | 'ALL_CONCAVE' | 'MIXED_SADDLE';

/** 頂點縮進補丁最終採用的曲面建構路徑 */
export type SetbackPatchStrategy =
  | 'VARIATIONAL_2N_G2'
  | 'VARIATIONAL_2N_G1'
  | 'QUAD_RADIAL_FILLING'
  | 'QUAD_RADIAL_COONS_FALLBACK';

/** 執行期 WASM 綁定能力探針（嚴格零 any，不觸碰任何未綁定符號） */
export interface SetbackFilletRuntimeApis {
  hasCopy2: boolean;
  hasSplitter1: boolean;
  hasSection3: boolean;
  hasMakeFace8: boolean;
  hasMakeFace9: boolean;
  hasMakeFace16: boolean;
  hasMakeFace21: boolean;
  hasGeom2dBSpline1: boolean;
  hasMakeFilling: boolean;
  hasLoadInitSurface: boolean;
  hasGeomFillBSplineCurves4: boolean;
  hasGeomFillBSplineCurves1: boolean;
  hasSewing: boolean;
  hasMakeSolid3: boolean;
  hasShapeFix2: boolean;
  hasExtremaDist2: boolean;
  hasOuterWire: boolean;
  hasSurface2: boolean;
  hasAdaptorSurfaceD1: boolean;
  hasAdaptorCurveD1: boolean;
}

/** 圍繞目標頂點 V 的單條匯聚邊拓撲與幾何資訊 */
export interface IncidentEdgeRecord {
  edgeIndexInSolid: number;
  edge: TopoDS_Edge;
  edgeLength: number;
  /** 自頂點 V 沿邊向外指向之單位切向量 */
  outgoingTangent: Vector3D;
  /** 該邊左右兩側相鄰面於單體面表之索引（遵循圍繞 V 之逆時針順序） */
  leftFaceIndex: number;
  rightFaceIndex: number;
  /** 實體內部二面角 θ_i ∈ (0, 2π)，凸邊 < π、凹邊 > π */
  internalDihedralRad: number;
  convexity: EdgeConvexity;
  /** 該邊於頂點 V 端適用之圓角半徑 R_i (mm) */
  filletRadius: number;
  /** 使用者指定（或預設）之縮進距離 d_i (mm) */
  setbackDistance: number;
  /** 此邊是否實際參與本特徵圓角 */
  isFilleted: boolean;
}

/** 圍繞目標頂點 V 之逆時針有序環狀鄰接圖 (e_0, S_0, e_1, S_1, ..., e_{N-1}, S_{N-1}) */
export interface VertexCyclicNeighborhood {
  vertex: TopoDS_Vertex;
  vertexPoint: Vector3D;
  /** 頂點處估計之單位平均外法向 */
  averageOutwardNormal: Vector3D;
  /** 逆時針有序匯聚邊（僅含參與圓角之邊或完整匯聚邊） */
  orderedEdges: IncidentEdgeRecord[];
  /** orderedFaces[k] 夾於 orderedEdges[k] 與 orderedEdges[(k + 1) % N] 之間 */
  orderedFaces: TopoDS_Face[];
  orderedFaceIndices: number[];
  /** 每張面 S_k 上兩條邊之面內夾角 α_{k, k+1} ∈ (0, π) */
  inFaceAnglesRad: number[];
  cornerConvexity: VertexCornerConvexity;
}

/** 自然停止距離預檢之單邊檢核結果 */
export interface EdgeSetbackValidationEntry {
  edgeIndex: number;
  filletRadius: number;
  requestedSetback: number;
  naturalStopDistance: number;
  minSafeSetback: number;
  maxAllowedByLength: number;
  valid: boolean;
  reason?: string;
}

/** 自然停止距離預檢總報告 */
export interface SetbackDistanceValidationReport {
  allValid: boolean;
  entries: EdgeSetbackValidationEntry[];
  firstErrorMessage?: string;
}

/** 2D 參數域 UV 反算結果 */
export interface SurfaceUVInversionResult {
  u: number;
  v: number;
  point3D: Vector3D;
  residualMm: number;
  iterations: number;
  converged: boolean;
}

/** 2D 參數域三次 Bézier 橋接曲線資料與品質指標 */
export interface BridgeBezier2DResult {
  poles2d: [
    { u: number; v: number },
    { u: number; v: number },
    { u: number; v: number },
    { u: number; v: number },
  ];
  usedRayIntersection: boolean;
  startCurvature2D: number;
  endCurvature2D: number;
  maxCurvature2D: number;
  minRadiusOfCurvature2D: number;
}

/** 單張相鄰面上已建構之縮進橋接邊結果（附合法 PCurve 與同步 3D 曲線） */
export interface SetbackBridgeEdgeResult {
  edge: TopoDS_Edge;
  poles2d: BridgeBezier2DResult['poles2d'];
  arcLengthMm: number;
  startTangentErrorDeg: number;
  endTangentErrorDeg: number;
  unwrappedPeriodicSeam: boolean;
}

/** 頂點補丁中心導引點計算結果（區分純凸／純凹角與混合鞍角） */
export interface SetbackCenterGuideResult {
  useCenterPoint: boolean;
  centerPoint: Vector3D;
  apexPoint?: Vector3D;
  boundaryCentroid: Vector3D;
  averageNormal: Vector3D;
  minNormalDot: number;
  bijectiveProjectionSafe: boolean;
}

/** 2N 四邊形放射細分拓撲驗證結構（供純數學與歐拉示性數驗證） */
export interface QuadRadialSubdivisionTopology {
  valenceN: number;
  vertexCount: number; // V = 4N + 1
  edgeCount: number;   // E = 6N
  faceCount: number;   // F = 2N
  eulerCharacteristic: number; // χ = V - E + F === 1
  quadCornerIndices: Array<[number, number, number, number]>;
}

/** TypeScript 端 2N 邊界 G0/G1 誤差採樣驗收報告（替代 occ.ts 缺失的 G0Error / G1Error） */
export interface PatchBoundaryContinuityReport {
  maxG0GapMm: number;
  maxG1AngleDeg: number;
  perEdgeMaxG0Mm: number[];
  perEdgeMaxG1Deg: number[];
  passedG0: boolean;
  passedG1: boolean;
}

/** 單一縮進頂點重建統計 */
export interface SetbackVertexPatchReport {
  vertexPoint: Vector3D;
  valenceN: number;
  cornerConvexity: VertexCornerConvexity;
  strategyUsed: SetbackPatchStrategy;
  usedCenterGuidePoint: boolean;
  patchAreaMm2: number;
  bridgeLengthsMm: number[];
  filletStripRemainingLengthsMm: number[];
  continuity: PatchBoundaryContinuityReport;
  warnings: string[];
}

/** 圓角頂點縮進主入口參數 */
export interface MakeSetbackFilletOptions {
  baseShape: TopoDS_Shape;
  mode?: FilletMode;
  radius: number;
  targetEdges: TopoSubShapeRef[];
  variableSpecs?: VariableFilletEdgeSpec[];
  tangentPropagation?: boolean;
  setbackVertices: SetbackVertexSpec[];
  subIndex?: SubShapeIndex;
  /** 預覽模式：強制 G1、Degree=3、NbPtsOnCur=10、NbIter=1，跳過深度 ShapeFix */
  previewMode?: boolean;
}

/** 圓角頂點縮進主入口回傳結果（shape 已自內部 scope untrack，呼叫端接管生命週期） */
export interface MakeSetbackFilletResult {
  shape: TopoDS_Shape;
  vertexReports: SetbackVertexPatchReport[];
  isolatedSolidIndex: number;
  totalSolidCount: number;
  sewingToleranceUsed: number;
  warnings: string[];
}

// ============================================================================
// 匯出函式簽章（純數學與分階段核心獨立匯出，供無頭數學考卷直接驗證真值）
// ============================================================================

/** 1. 偵測目前 WASM 模組可用的選用 API（零 any） */
export function resolveSetbackFilletRuntimeApis(
  oc: OpenCascadeInstance
): SetbackFilletRuntimeApis;

/**
 * 2. 單一相鄰面 S_k 上之滾球圓角彈簧線偏移寬度與自然停止距離閉式求解：
 *    w_i = R_i * cot(θ_i / 2)
 *    w_j = R_j * cot(θ_j / 2)
 *    s_{i,k} = (w_j + w_i * cos(α_{ij})) / sin(α_{ij})
 *    s_{j,k} = (w_i + w_j * cos(α_{ij})) / sin(α_{ij})
 */
export function computeNaturalStopDistanceOnFace(input: {
  radiusI: number;
  radiusJ: number;
  dihedralI: number;
  dihedralJ: number;
  inFaceAngleRad: number;
}): { widthI: number; widthJ: number; stopI: number; stopJ: number };

/**
 * 3. 彙整頂點 V 周圍全部 N 張相鄰面之自然停止距離與雙端總長防呆預檢：
 *    d_i^min = max(s_{i,left}, s_{i,right}) + 0.05 * max(R_i, R_adj)
 *    同時檢查 d_i < L(e_i) 與同邊雙端縮進 d_{i,A} + d_{i,B} < L(e_i) - 1e-2。
 */
export function validateVertexSetbackDistances(
  edges: ReadonlyArray<{
    edgeIndex: number;
    edgeLength: number;
    filletRadius: number;
    internalDihedralRad: number;
    requestedSetback: number;
    oppositeEndSetback?: number;
  }>,
  inFaceAnglesRad: readonly number[],
  safetyRatio?: number
): SetbackDistanceValidationReport;

/**
 * 4. 2D 參數域（或平面局部座標）三次 Bézier 橋接曲線建構與肩比曲率解析：
 *    - 預設肩比 k = 0.65（自動夾限於 [0.35, 0.90]）；
 *    - 若兩切線射線存在合理前向交點 Q，則 P1 = P0 + k*(Q - P0)、P2 = P3 + k*(Q - P3)；
 *    - 若無前向交點（平行／鈍角／鞍點雙曲退化），自動平滑降級為弦長 Hermite 縮放 (L/3)。
 */
export function computeCubicBezierBridge2D(input: {
  p0: { u: number; v: number };
  t0: { u: number; v: number }; // 指向轉角方向之 2D 切向量
  p3: { u: number; v: number };
  t3: { u: number; v: number }; // 指向轉角方向之 2D 切向量
  shoulderRatio?: number;
}): BridgeBezier2DResult;

/**
 * 5. 頂點凹凸分類與純凸／純凹 vs 混合鞍角中心高度導引點計算：
 *    - 檢核全場外法向雙射投影條件 min_i (n_i · n_avg) > 0.1；
 *    - 若為 ALL_CONVEX 或 ALL_CONCAVE：以最小平方切面交點 A_apex 計算折衷點
 *      P_center = 0.5 * (C_b + A_apex)，回傳 useCenterPoint = true；
 *    - 若為 MIXED_SADDLE：嚴禁注入切面交點，回傳 useCenterPoint = false。
 */
export function computeSetbackCenterGuidePoint(input: {
  cornerConvexity: VertexCornerConvexity;
  arcMidpoints: readonly Vector3D[];
  arcMidNormals: readonly Vector3D[];
  boundaryKeypoints: readonly Vector3D[];
}): SetbackCenterGuideResult;

/**
 * 6. 2N 四邊形放射細分拓撲生成與歐拉示性數檢核（N >= 3）：
 *    回傳嚴格滿足 V = 4N + 1、E = 6N、F = 2N、χ = V - E + F = 1 之結構化四邊形網格索引。
 */
export function computeQuadRadialSubdivisionTopology(
  valenceN: number
): QuadRadialSubdivisionTopology;

/**
 * 7. 無 GeomProjLib 之曲面阻尼 Levenberg-Marquardt UV 反算（僅依賴 BRepAdaptor_Surface_2.D1）：
 *    - 於 [FirstU..LastU] × [FirstV..LastV] 內先作 9×9 粗網格尋優初值；
 *    - 再以阻尼 Gauss-Newton 迭代求解 (G + λI) Δw = -J^T (S - P)，收斂至 < 1e-11 mm。
 */
export function invertSurfaceUVDampedLM(
  oc: OpenCascadeInstance,
  adaptor: BRepAdaptor_Surface,
  targetPoint: Vector3D,
  scope: OCCTScope,
  initialGuess?: { u: number; v: number }
): SurfaceUVInversionResult;

/**
 * 8. 透過第一基本形式反矩陣將 3D 彈簧切向量精確映射為曲面 UV 切向量：
 *    [du, dv]^T = G^{-1} [t · S_u, t · S_v]^T
 */
export function map3DTangentToSurfaceUV(
  tangent3D: Vector3D,
  dSu: Vector3D,
  dSv: Vector3D
): { u: number; v: number };

/**
 * 9. 於目標相鄰面 S_k 上直建兼具合法 PCurve 與 3D 曲線之 G1 三次 Bézier 橋接邊：
 *    - 自動偵測圓柱／圓錐／球面／環面並對跨接縫參數執行 ±2π 解包；
 *    - 以 scope.trackTransient 管理 Geom2d_BSplineCurve_1，透過 Handle_Geom2d_Curve_2 +
 *      BRep_Tool.Surface_2(face) + BRepBuilderAPI_MakeEdge_31(0, 1) + BRepLib.BuildCurve3d 建邊。
 */
export function buildSetbackBridgeEdgeOnFace(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  startPoint: Vector3D,
  startTangentTowardCorner: Vector3D,
  endPoint: Vector3D,
  endTangentTowardCorner: Vector3D,
  shoulderRatio: number,
  scope: OCCTScope
): SetbackBridgeEdgeResult;

/**
 * 10. 離線 TS 端 2N 邊界 G0 間隙與 G1 法向夾角採樣驗收（每條邊取 samplesPerEdge = 7 點，
 *     透過 BRepAdaptor_Surface_2.D1 比對補丁與鄰接支撐面法向，對齊 OCCT TolAng = 0.01 rad）。
 */
export function measurePatchBoundaryContinuity(
  oc: OpenCascadeInstance,
  patchFace: TopoDS_Face,
  boundaryConstraints: ReadonlyArray<{
    edge: TopoDS_Edge;
    supportFace: TopoDS_Face;
  }>,
  samplesPerEdge: number,
  scope: OCCTScope
): PatchBoundaryContinuityReport;

/**
 * 11. 主入口：七階段圓角頂點縮進混合重建引擎（單體隔離 -> 自然停止距離預檢 -> 圓角帶截斷 ->
 *     UV 反算與 G1 橋接邊直建 -> 零 0° 尖點原始面重建與內孔保留 -> 2N 邊 MakeFilling 與 2N 四邊形
 *     備援 -> 外法向校準、階梯縫合、實體驗證與多體無損重組）。
 *     所有權契約：result.shape 已自函式內部 OCCTScope untrack，呼叫端須接管其生命週期。
 */
export function makeSetbackFillet(
  oc: OpenCascadeInstance,
  options: MakeSetbackFilletOptions
): MakeSetbackFilletResult;
```

---

### 1.3 DAG 執行器與指紋依賴圖接線契約（修改 `dagFeatureExecutor.ts` 與 `dagFingerprint.ts`）

1. **`src/workers/cad/dagFeatureExecutor.ts`**：
   - 在 `case 'FILLET':` 中，於既有 `targetEdges` 與 `variableSpecs` 解析之後，檢查 `fil.setbackVertices`：
     - 若 `Array.isArray(fil.setbackVertices) && fil.setbackVertices.length > 0`：
       - 透過既有 `resolveRefWithHistoryOrThrow(currentSolid, sv.vertexRef, subIndex, ...)` 逐一解析每個 `vertexRef`（`subType: 'VERTEX'`）與其內含每條 `edgeDistances[].edgeRef`（`subType: 'EDGE'`），產生具備最新 `localIndex` 與 `fingerprint` 的 `resolvedSetbackVertices`；
       - 呼叫 `makeSetbackFillet(oc, { baseShape: currentSolid, mode: fil.mode, radius: fil.radius, targetEdges: resolvedEdges, variableSpecs: resolvedVariableSpecs, tangentPropagation: fil.tangentPropagation, setbackVertices: resolvedSetbackVertices, subIndex })`；
       - 將回傳的 `setbackResult.shape` 直接作為 `resultSolid` 存入 `shapeRegistry.set(fil.id, resultSolid)`（注意：`makeSetbackFillet` 內部已完成 `opScope.untrack`，直接交由 `shapeRegistry` 管理，不可重複 `untrack` 亦不可雙重釋放）。
     - 若 `fil.setbackVertices` 為空或未定義：**原封不動走既定 `makeFilletChamfer(...)`**（既有全部等半徑／變半徑圓角與混合恢復測試 100% 零改動）。
2. **`src/workers/cad/dagFingerprint.ts`**：
   - **`buildDependencyGraph`（`case 'FILLET':`）**：
     - 除既有 `targetEdges` 與 `variableSpecs` 外，遍歷 `fil.setbackVertices ?? []`，註冊 `sv.vertexRef?.sourceFeatureId` 與每筆 `ed.edgeRef?.sourceFeatureId` 之上游依賴。
   - **`computeFingerprint`（`case 'FILLET':`）**：
     - 將 `fil.setbackVertices`（含頂點參照、各邊 `setbackDistance`、`continuity`、`shoulderRatio`、`allowQuadFallback`）納入 `parts.push(...)`，確保修改任一縮進距離或連續性設定必精準觸發該 `FILLET` 節點重算，未更動時 100% 命中快取。

---

## 二、 施工名單（嚴格限制修改範圍：4 個生產檔案）

本關（P0 Stage 6）**僅允許新增或修改以下 4 個生產檔案**（另加 1 個獨立無頭驗收測試檔）：

| 序號 | 檔案路徑 | 動作 | 職責摘要 |
| :---: | :--- | :---: | :--- |
| 1 | `src/types/features.ts` | 修改 | 新增 `SetbackPatchContinuity`、`SetbackEdgeDistance`、`SetbackVertexSpec`；向下相容擴充 `FilletFeature.setbackVertices?: SetbackVertexSpec[]`。 |
| 2 | `src/workers/cad/operations/makeSetbackFillet.ts` | **新增** | 七階段圓角頂點縮進混合重建引擎：單體深拷貝隔離與 TS 環狀鄰接圖、自然停止距離閉式預檢、滾球圓角帶正交截斷、無 `GeomProjLib` 阻尼 LM UV 反算＋週期接縫解包＋第一基本形式 G1 三次 Bézier 橋接邊直建（`MakeEdge_31`＋`BuildCurve3d`）、零 0° 尖點原始面重建與內孔保留、2N 邊 `MakeFilling`（正交 `LoadInitSurface`＋凹凸分類中心導引＋TS 7 點 G0/G1 驗收）與 2N 四邊形放射備援、法向校準、階梯縫合與多體 `TopoDS_Compound` 無損重組。 |
| 3 | `src/workers/cad/dagFeatureExecutor.ts` | 修改 | 在 `case 'FILLET'` 解析 `fil.setbackVertices`（含頂點與各邊 TNP 重定位），當 `setbackVertices.length > 0` 時分流呼叫 `makeSetbackFillet`；無縮進設定時 100% 維持既有 `makeFilletChamfer`。 |
| 4 | `src/workers/cad/dagFingerprint.ts` | 修改 | 在 `buildDependencyGraph` 與 `computeFingerprint` 的 `case 'FILLET'` 補齊 `fil.setbackVertices` 上游依賴與參數雜湊，讓既定 `DAGEngine.ts` 無需修改即支援增量快取與局部失效。 |
| 考卷 | `src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts` | **新增（測試）** | 獨立無頭 OpenCASCADE WASM 6 大題數學驗收考卷。 |

> **嚴禁修改清單**：`DAGEngine.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts`、`makeFilletChamfer.ts`、`filletHybridRecovery.ts`、`src/types/occ.ts`、`src/ui/**`、`src/viewport/**`、`package.json`。

### 關鍵實作防呆檢查點（施工必讀）

1. **多實體嚴格單體隔離（Pitfall 6）**：
   - 先用 `TopExp_Explorer_2(baseShape, TopAbs_SOLID, TopAbs_SHAPE)` 列出所有獨立 `TopoDS_Solid`，僅對包含目標縮進頂點 $V$（以 `IsSame()` 或點距 $< 10^{-4}\text{ mm}$ 鎖定）的該顆單體執行 `new oc.BRepBuilderAPI_Copy_2(targetSolid, true, false)`（`copyGeom = true, copyMesh = false`）作為獨立工作副本。
   - 重建完成後，僅將該單體替換回新建之 `TopoDS_Compound`（單一實體輸入則直接回傳 `TopoDS_Solid`），其餘未受影響獨立實體 100% 原樣保留，絕不進 `BRepBuilderAPI_Sewing` 或 `ShapeFix_Shape_2`。
2. **自然停止距離夾限與雙端總長保護（Pitfall 2）**：
   - 嚴禁以 $d_i > R_i$ 充當合法下限；必須對每條邊左右相鄰面計算 $s_{i,k} = \frac{w_j + w_i \cos\alpha_{ij}}{\sin\alpha_{ij}}$（其中 $w = R\cot(\theta/2)$）並取 $d_i^{\min} = \max(s_{i,\text{left}}, s_{i,\text{right}}) + 0.05\max(R_i, R_{\text{adj}})$。
   - 橋接線 Bézier 肩比預設 $k = 0.65$（建議區間 $[0.60, 0.67]$）；同邊兩端皆設定縮進時必須檢查 $d_{i,A} + d_{i,B} < L(e_i) - 10^{-2}\text{ mm}$。
3. **無 `GeomProjLib` 之 PCurve 合法化與週期接縫解包（Pitfall 3）**：
   - 任何傳入 `BRepOffsetAPI_MakeFilling.Add_2(edge, supportFace, G1/G2, true)` 或非平面 `BRepBuilderAPI_MakeFace_21` 的橋接邊，都必須由 `Geom2d_BSplineCurve_1` + `Handle_Geom2d_Curve_2` + `BRep_Tool.Surface_2(face)` + `BRepBuilderAPI_MakeEdge_31(hC2d, hSurf, 0.0, 1.0)` + `BRepLib.BuildCurve3d(edge, 1e-5, GeomAbs_C1, 14, 0)` 建構；參數範圍嚴格保持 `0.0 < 1.0`（避免邊自動翻成 `REVERSED`）。
   - 圓柱／圓錐／球面／環面等週期面在 UV 反算後，若 $|u_B - u_A| > \pi$ 必須主動加減 $2\pi$ 解包，防止橋接邊反繞整圈。
4. **避開 0° 尖點之原始面外迴路重建與內孔保留（Pitfall 4）**：
   - 嚴禁對已執行完整圓角、尚殘留舊彈簧線的面呼叫 `BRepFeat_SplitShape` 局部切割。
   - 一律先以垂直於邊 $e_i$ 之橫切平面截斷圓角條帶並捨棄近頂點殘段，再於**原始未倒圓面** $S_k$ 上依首尾連續順序組裝單一乾淨外迴路（保留原外邊 + $e_i$ 保留彈簧邊 + 橋接邊 $B_k$ + $e_{i+1}$ 保留彈簧邊），以 `BRepBuilderAPI_MakeFace_21(surfHandle, outerWire, true)`（平面可用 `MakeFace_16`）重建裁切面；若原始面 $S_k$ 含多個 Wire，將非 `BRepTools.OuterWire(S_k)` 之所有內孔迴路以 `makeFace.Add(innerWire)` 完整補回。
5. **正交初始面、凹凸分類中心點與 2N 四邊形降級（Pitfall 5）**：
   - `BRepOffsetAPI_MakeFilling` 全部 10 項參數於建構子一次傳入：
     - 預覽降載：`previewMode === true` 強制 `(3, 10, 1, anisotropie, 1e-5, 1e-4, 1e-2, 0.1, 8, 9)` 並強制 `G1`；
     - 正式提交：`G1` 用 `(3, 15, 2, ...)`，`G2` 先試 `(4, 20, 3, ...)` 失敗自動降回 `G1`；當 $\max(d_i)/\min(d_i) > 2.5$ 自動設 `Anisotropie = true`。
   - 呼叫 `filling.LoadInitSurface(initPlaneFace)` 前由 `gp_Pln_3(C_b, n_avg)` + `MakeFace_9(-L, L, -L, L)` 建立嚴格正交平面（$\partial_u S_0 \cdot \partial_v S_0 = 0$）。
   - 僅當 `cornerConvexity === 'ALL_CONVEX' || 'ALL_CONCAVE'` 才以 `filling.Add_4(P_center)` 注入折衷錨點；`MIXED_SADDLE` 嚴禁注入。
   - 若單張 2N 邊補丁失敗，或 TS 7 點邊界驗收檢出 G0 $> 0.01\text{ mm}$ 或 G1 $> 0.5^\circ$ 且 `allowQuadFallback !== false`，自動切換 2N 四邊形放射細分（優先 4 邊 G1 `MakeFilling`，極端塊降級 `GeomFill_BSplineCurves_4(..., GeomFill_CoonsStyle)`）。
6. **法向翻正、階梯縫合與禁用同域化簡（Pitfall 6）**：
   - 縫合前在補丁參數中點呼叫 `D1` 並結合 `patchFace.Orientation()` 核對與 $\hat{n}_{\text{avg}}$ 內積，負值立即呼叫 `patchFace.Reverse()`。
   - 縫合起始容差 `1e-4`（`new oc.BRepBuilderAPI_Sewing(1e-4, true, true, true, false)`）；僅當 `NbFreeEdges() > 0` 時放寬至 `5e-4` 重試一次。確認 `NbFreeEdges() === 0` 後走 `MakeSolid_3` → `BRepLib.OrientClosedSolid` → `BRepCheck_Analyzer(solid, true)`＋正體積檢查（異常再走 `ShapeFix_Shape_2`）；**嚴禁呼叫 `ShapeUpgrade_UnifySameDomain`**。
7. **嚴格 `OCCTScope` 所有權切分與 1-based 容器封裝（Pitfall 7）**：
   - `Geom2d_BSplineCurve_1` 與 `Geom_BSplineCurve_1` 裸指標一律走 `scope.trackTransient(geom)`，嚴禁進 `scope.track()`；外層 `Handle_Geom2d_Curve_2` / `Handle_Geom_Curve_2` 則走 `scope.track(handle)`，杜絕 LIFO double-free。
   - 每個縮進頂點與每段條帶截斷／採樣迴圈皆包入獨立內層 `OCCTScope`，所有 1-based `TCol*` 陣列填入集中封裝輔助函式，杜絕 0-based `Standard_OutOfRange` 與 WASM Heap 線性增長。

---

## 三、 數學考卷（免開瀏覽器之真實 OpenCASCADE WASM 驗收測試）

執行指令：

```bash
npm run test:occt -- src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts
```

### 驗收題目總覽（6 大題，全數通過方算過關）

| 題號 | 測驗核心 | 數學真值 / 拓撲斷言 | 容許誤差 |
| :---: | :--- | :--- | :---: |
| **Q1** | 自然停止距離閉式公式＋肩比曲率掃描＋等徑／不等徑正交 3 邊角 3D 縮進重建 | **1A（純數學）**：不等徑正交角 $(R_i=3, R_j=8, \alpha=90^\circ)$ 得 $s_{i,k} = 8.000\text{ mm}$；$60^\circ$ 銳角等徑 $(R=5)$ 得 $s_{i,k} = 5\sqrt{3} \approx 8.660254\text{ mm}$；肩比 $k=0.45$ 端點曲率 $\approx 0.9053$、$k=0.65$ 最小曲率半徑 $> 2.5\text{ mm}$；自然極限估計點距理論球面點 $(2.1132,2.1132,2.1132)$ 誤差 $< 0.25\text{ mm}$；<br>**1B（等徑正交角，$40^3$ 立方體，$R=5, d=[10,10,10]$）**：`solidCount === 1`、`IsValid_2 === true`、`maxG0GapMm < 0.01 mm`、`maxG1AngleDeg < 0.5°`、3 條圓角帶剩餘長度 $\approx 30.0\text{ mm}$、3 條橋接邊實長嚴格大於端點弦長、補丁面積 $> \frac{\pi}{2} R^2$ 且體積異於純滾球圓角；輸入 $d=4.0 < d_{\min}$ 必拋出 `/縮進|自然停止/`；<br>**1C（不等徑正交角，$R=[3,5,8], d=[12,12,12]$）**：`solidCount === 1`、`IsValid_2 === true`、`maxG0GapMm < 0.01 mm`、`maxG1AngleDeg < 1.0°`。 | 公式 $< 10^{-6}$；G0 $< 0.01\text{ mm}$；G1 $< 0.5^\circ$（等徑）／$< 1.0^\circ$（不等徑） |
| **Q2** | 無 `GeomProjLib` 之阻尼 LM UV 反算＋圓柱週期接縫解包（$350^\circ \to 15^\circ$）＋自由曲面 `MakeEdge_31` PCurve 精度 | **2A（圓柱跨接縫，$R_{\text{cyl}}=20$）**：`invertSurfaceUVDampedLM` 殘差 $< 10^{-10}\text{ mm}$；`buildSetbackBridgeEdgeOnFace` 觸發 `unwrappedPeriodicSeam === true`，橋接邊長 $\approx R_{\text{cyl}} \cdot \frac{25\pi}{180} \approx 8.73\text{ mm}$（絕不反繞整圈 $> 100\text{ mm}$），3D 端點 G1 切向角誤差 $< 0.05^\circ$，且於曲面上具備合法 PCurve（可直接送入 `MakeFilling.Add_2(..., GeomAbs_G1, true)`）；<br>**2B（雙曲鞍面不對稱橋接）**：`invertSurfaceUVDampedLM` 殘差 $< 10^{-8}\text{ mm}$，橋接邊對原面 `BRepExtrema_DistShapeShape_2` 距離 $< 10^{-3}\text{ mm}$，端點 G1 誤差 $< 0.1^\circ$。 | UV 殘差 $< 10^{-8}\text{ mm}$；G1 切向 $< 0.1^\circ$；貼面 $< 10^{-3}\text{ mm}$ |
| **Q3** | 2 凸＋1 凹混合鞍角防誤注凸頂點＋4 邊高價金字塔頂點 8 邊補丁與 2N 四邊形放射備援 | **3A（L 型台階 2 凸＋1 凹鞍角）**：`cornerConvexity === 'MIXED_SADDLE'`、`usedCenterGuidePoint === false`、`minNormalDot > 0.5`，實體 `IsValid_2 === true`、`solidCount === 1`，包圍盒不超衝出原 L 型台階邊界框；<br>**3B（4 邊高價金字塔頂點，$N=4$）**：`computeQuadRadialSubdivisionTopology(4)` 嚴格滿足 $V=17, E=24, F=8, \chi=1$；於 4 邊高價頂點執行 `makeSetbackFillet`：`solidCount === 1`、`IsValid_2 === true`、`valenceN === 4`，且補丁面積 $> 0$。 | 歐拉 $\chi \equiv 1$；零超衝；`IsValid_2 === true` |
| **Q4** | $60^\circ$ 銳角斜柱體自然停止距離夾限＋含既有貫穿內孔之原面裁切保留 | **4A（$60^\circ$ 菱柱，$R=4$）**：自然停止距離 $s^{\text{nat}} = 4\sqrt{3} \approx 6.928\text{ mm}$，輸入 $d=6.0$ 被拒、輸入 $d=10.0$ 產出有效單實體（`IsValid_2 === true`）；<br>**4B（頂面含中央貫穿圓孔 $r=6$ 之 $40^3$ 立方體）**：對角點執行 $R=4, d=10$ 頂點縮進，重建裁切頂面 100% 保留內孔迴路，實體體積相較無孔縮進體精確減少 $\pi \cdot 6^2 \cdot 40 \approx 4523.89\text{ mm}^3$（相對誤差 $< 1\%$），`IsValid_2 === true`。 | 體積差相對 $< 1\%$；`IsValid_2 === true` |
| **Q5** | 多實體 `TopoDS_Compound` 單體無損隔離＋`DAGEngine` 增量快取與 `dagFingerprint` 精準失效 | 3 個獨立實體（Body A $40^3=64000$、Body B $30^3=27000$、Body C $20^3=8000$）組合成多實體 `DocumentTree`，僅對 Body A 頂點施加縮進圓角：<br>- 輸出維持 `solidCount === 3`，Body B 體積精確 $= 27000.0$、面數 $= 6$，Body C 體積精確 $= 8000.0$、面數 $= 6$（**零異動、絕不黏合**），僅 Body A 產生縮進補丁；<br>- 二次重算 `wasRecomputed('fillet-setback-1') === false`；<br>- 僅修改 `setbackDistance`（$10 \to 12$）：上游 3 個 `PAD` 皆維持快取命中，僅 `fillet-setback-1` 重算，且 Body A 體積隨縮進增大而嚴格遞減。 | 非目標實體體積誤差 $< 10^{-6}$、面數精確 $= 6$ |
| **Q6** | 多實體連續重算 WASM Heap 零洩漏與零 Double-Free 壓力測試 | 使用 `loadFreshOCCT()`，在 3 獨立實體複合體上交替以 `previewMode: true/false` 連續執行 25 輪（涵蓋 50 次 `makeSetbackFillet` 呼叫），第 5 輪暖機後至結束 `oc.HEAPU8.length` 成長量嚴格為 `0`，全數通過 `BRepCheck_Analyzer.IsValid_2()`，最終 `OCCTScope.size === 0`。 | Heap 增長 `=== 0` |

### 完整無頭驗收測試程式碼（`src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts`）

```ts
/**
 * P0 Stage 6 數學考卷：圓角頂點縮進（Setback Vertex Blend）無頭 OpenCASCADE WASM 驗收測試
 * 執行：npm run test:occt -- src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import {
  makeSetbackFillet,
  computeNaturalStopDistanceOnFace,
  validateVertexSetbackDistances,
  computeCubicBezierBridge2D,
  computeSetbackCenterGuidePoint,
  computeQuadRadialSubdivisionTopology,
  invertSurfaceUVDampedLM,
  buildSetbackBridgeEdgeOnFace,
} from '../cad/operations/makeSetbackFillet';
import { SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Solid,
  TopoDS_Face,
  TopoDS_Edge,
} from '../../types/occ';
import type { Vector3D } from '../../types/math';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { DocumentTree } from '../../types/document';
import type { SketchFeature, PadFeature, FilletFeature } from '../../types/features';

// ============================================================================
// 幾何量測與無 TopExp.MapShapesAndAncestors 輔助函式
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

function collectSolidsList(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Solid[] {
  const out: TopoDS_Solid[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    out.push(scope.track(oc.TopoDS.Solid_1(scope.track(exp.Current()))));
    exp.Next();
  }
  return out;
}

function findVertexRefNear(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  target: Vector3D,
  tol: number,
  scope: OCCTScope
): TopoSubShapeRef {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.vertexCount; i++) {
    const vtx = scope.track(oc.TopoDS.Vertex_1(subIndex.vertices[i]));
    const pt = scope.track(oc.BRep_Tool.Pnt(vtx));
    const d = Math.hypot(pt.X() - target.x, pt.Y() - target.y, pt.Z() - target.z);
    if (d <= tol) {
      return {
        persistentId: `${sourceFeatureId}:Vertex:${i}`,
        sourceFeatureId,
        subType: 'VERTEX',
        localIndex: i,
        fingerprint: computeSubShapeFingerprint(oc, subIndex.vertices[i], 'VERTEX', scope),
      };
    }
  }
  throw new Error(
    `測試輔助錯誤：找不到座標接近 (${target.x}, ${target.y}, ${target.z}) 的頂點`
  );
}

function findIncidentEdgeRefsAtVertex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  vertexPt: Vector3D,
  tol: number,
  scope: OCCTScope
): TopoSubShapeRef[] {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  const refs: TopoSubShapeRef[] = [];
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const edge = scope.track(oc.TopoDS.Edge_1(subIndex.edges[i]));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const p1 = scope.track(curve.Value(curve.FirstParameter()));
    const p2 = scope.track(curve.Value(curve.LastParameter()));
    const d1 = Math.hypot(p1.X() - vertexPt.x, p1.Y() - vertexPt.y, p1.Z() - vertexPt.z);
    const d2 = Math.hypot(p2.X() - vertexPt.x, p2.Y() - vertexPt.y, p2.Z() - vertexPt.z);
    if (d1 <= tol || d2 <= tol) {
      refs.push({
        persistentId: `${sourceFeatureId}:Edge:${i}`,
        sourceFeatureId,
        subType: 'EDGE',
        localIndex: i,
        fingerprint: computeSubShapeFingerprint(oc, subIndex.edges[i], 'EDGE', scope),
      });
    }
  }
  return refs;
}

function makePrismSolidFromPolygon2D(
  oc: OpenCascadeInstance,
  pts2d: ReadonlyArray<[number, number]>,
  heightZ: number,
  scope: OCCTScope
): TopoDS_Shape {
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < pts2d.length; i++) {
    const a = pts2d[i];
    const b = pts2d[(i + 1) % pts2d.length];
    const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], 0));
    const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], 0));
    const mkE = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkE.Edge()));
  }
  const face = scope.track(
    new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkWire.Wire()), true).Face()
  );
  const vec = scope.track(new oc.gp_Vec_4(0, 0, heightZ));
  const prism = scope.track(new oc.BRepPrimAPI_MakePrism_1(face, vec, true, true));
  return scope.track(prism.Shape());
}

function makeRectSketchFeature(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entities: {
      [`${id}-l1`]: {
        id: `${id}-l1`,
        type: 'LINE',
        isConstruction: false,
        x1: x0,
        y1: y0,
        x2: x1,
        y2: y0,
      },
      [`${id}-l2`]: {
        id: `${id}-l2`,
        type: 'LINE',
        isConstruction: false,
        x1: x1,
        y1: y0,
        x2: x1,
        y2: y1,
      },
      [`${id}-l3`]: {
        id: `${id}-l3`,
        type: 'LINE',
        isConstruction: false,
        x1: x1,
        y1: y1,
        x2: x0,
        y2: y1,
      },
      [`${id}-l4`]: {
        id: `${id}-l4`,
        type: 'LINE',
        isConstruction: false,
        x1: x0,
        y1: y1,
        x2: x0,
        y2: y0,
      },
    },
    constraints: {},
  };
}

function getWasmHeapLength(oc: OpenCascadeInstance): number {
  const heap = oc['HEAPU8'] as Uint8Array | undefined;
  return heap ? heap.length : 0;
}

function measureEdgeToShapeDistance(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  targetShape: TopoDS_Shape,
  samples: number,
  scope: OCCTScope
): number {
  const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u0 = curve.FirstParameter();
  const u1 = curve.LastParameter();
  let maxDist = 0;
  for (let i = 0; i <= samples; i++) {
    const u = u0 + ((u1 - u0) * i) / samples;
    const pt = scope.track(curve.Value(u));
    const vtx = scope.track(new oc.BRepBuilderAPI_MakeVertex(pt).Vertex());
    const dss = scope.track(
      new oc.BRepExtrema_DistShapeShape_2!(
        vtx,
        targetShape,
        oc.Extrema_ExtFlag?.Extrema_ExtFlag_MIN,
        oc.Extrema_ExtAlgo?.Extrema_ExtAlgo_Grad
      )
    );
    expect(dss.IsDone()).toBe(true);
    maxDist = Math.max(maxDist, dss.Value());
  }
  return maxDist;
}

// ============================================================================
// P0 Stage 6 數學考卷主體（6 大題）
// ============================================================================

describe('P0 Stage 6 數學考卷：圓角頂點縮進（Setback Vertex Blend）無頭 WASM 驗收', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  // --------------------------------------------------------------------------
  // Q1: 自然停止距離公式、肩比曲率解析、等徑與不等徑正交 3 邊角縮進重建
  // --------------------------------------------------------------------------
  it('Q1: 自然停止距離與肩比解析真值精確，且等徑／不等徑正交 3 邊角縮進實體 G0/G1 達標', () => {
    // 1A-1: 不等徑正交角 (R_i = 3, R_j = 8, α = 90°) => s_i = 8.000, s_j = 3.000
    const unequalStop = computeNaturalStopDistanceOnFace({
      radiusI: 3,
      radiusJ: 8,
      dihedralI: Math.PI / 2,
      dihedralJ: Math.PI / 2,
      inFaceAngleRad: Math.PI / 2,
    });
    expect(unequalStop.stopI).toBeCloseTo(8.0, 6);
    expect(unequalStop.stopJ).toBeCloseTo(3.0, 6);

    // 1A-2: 60° 銳角等徑 (R = 5) => s = 5*sqrt(3) ≈ 8.660254 mm
    const acuteStop = computeNaturalStopDistanceOnFace({
      radiusI: 5,
      radiusJ: 5,
      dihedralI: Math.PI / 2,
      dihedralJ: Math.PI / 2,
      inFaceAngleRad: Math.PI / 3,
    });
    expect(acuteStop.stopI).toBeCloseTo(5 * Math.sqrt(3), 5);
    expect(acuteStop.stopJ).toBeCloseTo(5 * Math.sqrt(3), 5);

    // 1A-2b: 自然停止距離與同邊雙端總長預檢防呆
    const invalidReport = validateVertexSetbackDistances(
      [
        { edgeIndex: 0, edgeLength: 40, filletRadius: 3, internalDihedralRad: Math.PI / 2, requestedSetback: 6.0 },
        { edgeIndex: 1, edgeLength: 40, filletRadius: 8, internalDihedralRad: Math.PI / 2, requestedSetback: 12.0 },
        { edgeIndex: 2, edgeLength: 40, filletRadius: 5, internalDihedralRad: Math.PI / 2, requestedSetback: 12.0 },
      ],
      [Math.PI / 2, Math.PI / 2, Math.PI / 2]
    );
    expect(invalidReport.allValid).toBe(false);
    expect(invalidReport.entries[0].naturalStopDistance).toBeCloseTo(8.0, 5);
    expect(invalidReport.entries[0].valid).toBe(false);

    // 1A-3: 肩比曲率對比 (R=[4,6], d=[10,12] => P0=(10,4), P3=(6,12), Q=(6,4))
    const bez045 = computeCubicBezierBridge2D({
      p0: { u: 10, v: 4 },
      t0: { u: -1, v: 0 },
      p3: { u: 6, v: 12 },
      t3: { u: 0, v: -1 },
      shoulderRatio: 0.45,
    });
    const bez065 = computeCubicBezierBridge2D({
      p0: { u: 10, v: 4 },
      t0: { u: -1, v: 0 },
      p3: { u: 6, v: 12 },
      t3: { u: 0, v: -1 },
      shoulderRatio: 0.65,
    });
    const bez085 = computeCubicBezierBridge2D({
      p0: { u: 10, v: 4 },
      t0: { u: -1, v: 0 },
      p3: { u: 6, v: 12 },
      t3: { u: 0, v: -1 },
      shoulderRatio: 0.85,
    });
    expect(bez045.usedRayIntersection).toBe(true);
    expect(bez045.startCurvature2D).toBeCloseTo(0.90535, 3);
    expect(bez065.minRadiusOfCurvature2D).toBeGreaterThan(2.5);
    expect(bez065.minRadiusOfCurvature2D).toBeGreaterThan(bez045.minRadiusOfCurvature2D);
    expect(bez065.minRadiusOfCurvature2D).toBeGreaterThan(bez085.minRadiusOfCurvature2D);

    // 1A-4: R = 5 等徑正交角自然極限中心估計點距理論球面點 (2.1132, 2.1132, 2.1132) < 0.25 mm
    const dArc = 5 - 5 / Math.SQRT2;
    const invSqrt2 = 1 / Math.SQRT2;
    const guideRes = computeSetbackCenterGuidePoint({
      cornerConvexity: 'ALL_CONVEX',
      arcMidpoints: [
        { x: 5, y: dArc, z: dArc },
        { x: dArc, y: 5, z: dArc },
        { x: dArc, y: dArc, z: 5 },
      ],
      arcMidNormals: [
        { x: 0, y: -invSqrt2, z: -invSqrt2 },
        { x: -invSqrt2, y: 0, z: -invSqrt2 },
        { x: -invSqrt2, y: -invSqrt2, z: 0 },
      ],
      boundaryKeypoints: [
        { x: 5, y: dArc, z: dArc },
        { x: dArc, y: 5, z: dArc },
        { x: dArc, y: dArc, z: 5 },
        { x: 5, y: 5, z: 0 },
        { x: 5, y: 0, z: 5 },
        { x: 0, y: 5, z: 5 },
      ],
    });
    expect(guideRes.useCenterPoint).toBe(true);
    expect(guideRes.bijectiveProjectionSafe).toBe(true);
    const theo = 5 - 5 / Math.sqrt(3);
    const errToSphere = Math.hypot(
      guideRes.centerPoint.x - theo,
      guideRes.centerPoint.y - theo,
      guideRes.centerPoint.z - theo
    );
    expect(errToSphere).toBeLessThan(0.25);

    // 1B: 40x40x40 立方體等徑正交角 (R = 5, d = [10, 10, 10]) 3D 重建與防呆
    const scope = new OCCTScope();
    try {
      const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 40).Shape());
      const cornerPt: Vector3D = { x: 0, y: 0, z: 0 };
      const vRef = findVertexRefNear(oc, box, 'box', cornerPt, 1e-4, scope);
      const incidentEdges = findIncidentEdgeRefsAtVertex(oc, box, 'box', cornerPt, 1e-4, scope);
      expect(incidentEdges.length).toBe(3);

      // 低於自然停止距離下限 (d = 4.0 < 5.25) 必拋明確錯誤
      expect(() =>
        makeSetbackFillet(oc, {
          baseShape: box,
          radius: 5,
          targetEdges: incidentEdges,
          setbackVertices: [
            {
              vertexRef: vRef,
              edgeDistances: incidentEdges.map((edgeRef) => ({
                edgeRef,
                setbackDistance: 4.0,
              })),
            },
          ],
        })
      ).toThrow(/縮進|自然停止/);

      // 合法縮進 d = [10, 10, 10]
      const res = makeSetbackFillet(oc, {
        baseShape: box,
        radius: 5,
        targetEdges: incidentEdges,
        setbackVertices: [
          {
            vertexRef: vRef,
            edgeDistances: incidentEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 10.0,
            })),
            continuity: 'G1',
            shoulderRatio: 0.65,
          },
        ],
      });
      scope.track(res.shape);

      const props = measureShapeProps(oc, res.shape, scope);
      expect(props.solidCount).toBe(1);
      expect(props.isValid).toBe(true);
      expect(props.volume).toBeGreaterThan(60000);
      expect(props.volume).toBeLessThan(64000);

      // 對照標準滾球圓角體積，證實縮進角點幾何確實不同
      const mkStd = scope.track(
        new oc.BRepFilletAPI_MakeFillet(box, oc.ChFi3d_FilletShape.ChFi3d_Rational)
      );
      const subIdx = buildSubShapeIndex(oc, box, scope);
      for (const er of incidentEdges) {
        mkStd.Add_2(5, scope.track(oc.TopoDS.Edge_1(subIdx.edges[er.localIndex])));
      }
      mkStd.Build();
      expect(mkStd.IsDone()).toBe(true);
      const stdProps = measureShapeProps(oc, scope.track(mkStd.Shape()), scope);
      expect(Math.abs(props.volume - stdProps.volume)).toBeGreaterThan(5.0);

      // 檢核補丁連續性、剩餘圓角條帶長度與橋接線弧長
      expect(res.vertexReports.length).toBe(1);
      const rep = res.vertexReports[0];
      expect(rep.valenceN).toBe(3);
      expect(rep.cornerConvexity).toBe('ALL_CONVEX');
      expect(rep.continuity.maxG0GapMm).toBeLessThan(0.01);
      expect(rep.continuity.maxG1AngleDeg).toBeLessThan(0.5);
      // 補丁面積必大於八分之一球面積 (π/2 * R^2 ≈ 39.27 mm^2)
      expect(rep.patchAreaMm2).toBeGreaterThan((Math.PI / 2) * 25);
      for (const remLen of rep.filletStripRemainingLengthsMm) {
        expect(Math.abs(remLen - 30.0)).toBeLessThan(0.25);
      }
      // 彈簧點直線弦長為 sqrt((10-5)^2 + (10-5)^2) = 5*sqrt(2) ≈ 7.071 mm，平滑橋接線必更長
      for (const bridgeLen of rep.bridgeLengthsMm) {
        expect(bridgeLen).toBeGreaterThan(5 * Math.SQRT2 + 0.15);
      }

      // 1C: 不等徑正交 3 邊角 (R = [3, 5, 8], d = [12, 12, 12])
      const unequalRadii = [3, 5, 8];
      const unequalRes = makeSetbackFillet(oc, {
        baseShape: box,
        mode: 'VARIABLE',
        radius: 5,
        targetEdges: incidentEdges,
        variableSpecs: incidentEdges.map((edgeRef, idx) => ({
          edgeRef,
          startRadius: unequalRadii[idx],
          endRadius: unequalRadii[idx],
        })),
        setbackVertices: [
          {
            vertexRef: vRef,
            edgeDistances: incidentEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 12.0,
            })),
            continuity: 'G1',
          },
        ],
      });
      scope.track(unequalRes.shape);
      const unequalProps = measureShapeProps(oc, unequalRes.shape, scope);
      expect(unequalProps.solidCount).toBe(1);
      expect(unequalProps.isValid).toBe(true);
      expect(unequalRes.vertexReports[0].continuity.maxG0GapMm).toBeLessThan(0.01);
      expect(unequalRes.vertexReports[0].continuity.maxG1AngleDeg).toBeLessThan(1.0);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q2: 無 GeomProjLib 之阻尼 LM UV 反算、圓柱跨接縫解包與自由曲面 G1 橋接邊
  // --------------------------------------------------------------------------
  it('Q2: 阻尼 LM UV 反算收斂至 1e-10 mm、圓柱跨 350°→15° 接縫無反繞且雙曲自由曲面橋接 G1 達標', () => {
    const scope = new OCCTScope();
    try {
      // 2A: R = 20 圓柱面，跨 u = 350° -> 15° (弧長約 20 * 25° = 8.7266 mm)
      const cylOrigin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const cylZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
      const cylX = scope.track(new oc.gp_Dir_4(1, 0, 0));
      const cylAx3 = scope.track(new oc.gp_Ax3_3(cylOrigin, cylZ, cylX));
      const cylGeom = scope.trackTransient(new oc.Geom_CylindricalSurface_1(cylAx3, 20));
      const hCyl = scope.track(new oc.Handle_Geom_Surface_2(cylGeom));
      const cylFace = scope.track(new oc.BRepBuilderAPI_MakeFace_8!(hCyl, 1e-6).Face());
      const cylAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(cylFace, true));

      const thA = (350 * Math.PI) / 180;
      const thB = (15 * Math.PI) / 180;
      const pA: Vector3D = { x: 20 * Math.cos(thA), y: 20 * Math.sin(thA), z: 10 };
      const pB: Vector3D = { x: 20 * Math.cos(thB), y: 20 * Math.sin(thB), z: 18 };
      const tA: Vector3D = { x: -Math.sin(thA), y: Math.cos(thA), z: 0 }; // 沿 +u 朝向接縫
      const tB: Vector3D = { x: 0, y: 0, z: -1 }; // 沿 -z 朝向轉角

      const invA = invertSurfaceUVDampedLM(oc, cylAdaptor, pA, scope);
      expect(invA.converged).toBe(true);
      expect(invA.residualMm).toBeLessThan(1e-10);

      const bridgeCyl = buildSetbackBridgeEdgeOnFace(
        oc,
        cylFace,
        pA,
        tA,
        pB,
        tB,
        0.65,
        scope
      );
      expect(bridgeCyl.unwrappedPeriodicSeam).toBe(true);
      // 最短路徑應約 11~15 mm，絕不可反繞整圈 (> 100 mm)
      expect(bridgeCyl.arcLengthMm).toBeGreaterThan(8.5);
      expect(bridgeCyl.arcLengthMm).toBeLessThan(20.0);
      expect(bridgeCyl.startTangentErrorDeg).toBeLessThan(0.05);
      expect(bridgeCyl.endTangentErrorDeg).toBeLessThan(0.05);

      const cylDist = measureEdgeToShapeDistance(oc, bridgeCyl.edge, cylFace, 10, scope);
      expect(cylDist).toBeLessThan(1e-3);

      // 驗證附掛之 PCurve 可直接被 MakeFilling.Add_2(..., G1) 接受而不拋 ConstructionError
      const mkCheckFill = scope.track(
        new oc.BRepOffsetAPI_MakeFilling!(3, 10, 1, false, 1e-5, 1e-4, 1e-2, 0.1, 8, 9)
      );
      expect(() =>
        mkCheckFill.Add_2(bridgeCyl.edge, cylFace, oc.GeomAbs_Shape.GeomAbs_G1, true)
      ).not.toThrow();

      // 2B: 雙曲鞍形自由 B-Spline 曲面 z(x, y) = 0.01 * (x^2 - y^2) 上建構不對稱橋接邊
      const mkEdgeBsp = (pts: Vector3D[]) => {
        const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
        for (let i = 0; i < pts.length; i++) {
          arr.SetValue(i + 1, scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z)));
        }
        const fit = scope.track(
          new oc.GeomAPI_PointsToBSpline_2(arr, 3, 5, oc.GeomAbs_Shape.GeomAbs_C2, 1e-5)
        );
        expect(fit.IsDone()).toBe(true);
        return scope.track(fit.Curve());
      };
      const sampleRow = (y: number): Vector3D[] =>
        [-20, -10, 0, 10, 20].map((x) => ({ x, y, z: 0.01 * (x * x - y * y) }));
      const sampleCol = (x: number): Vector3D[] =>
        [-20, -10, 0, 10, 20].map((y) => ({ x, y, z: 0.01 * (x * x - y * y) }));

      const c1 = mkEdgeBsp(sampleRow(-20));
      const c2 = mkEdgeBsp(sampleCol(20));
      const c3 = mkEdgeBsp(sampleRow(20));
      const c4 = mkEdgeBsp(sampleCol(-20));
      const gf = scope.track(new oc.GeomFill_BSplineCurves_1!());
      gf.Init_1(
        c1 as never,
        c2 as never,
        c3 as never,
        c4 as never,
        oc.GeomFill_FillingStyle!.GeomFill_CoonsStyle
      );
      const rawSurf = gf.Surface();
      const hFreeSurf = scope.track(new oc.Handle_Geom_Surface_2(rawSurf.get()));
      const freeFace = scope.track(new oc.BRepBuilderAPI_MakeFace_8!(hFreeSurf, 1e-6).Face());
      const freeAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(freeFace, true));

      const fPt = (x: number, y: number): Vector3D => ({ x, y, z: 0.01 * (x * x - y * y) });
      const fTanX = (x: number): Vector3D => {
        const dz = 0.02 * x;
        const len = Math.hypot(1, dz);
        return { x: -1 / len, y: 0, z: -dz / len };
      };
      const fTanY = (y: number): Vector3D => {
        const dz = -0.02 * y;
        const len = Math.hypot(1, dz);
        return { x: 0, y: -1 / len, z: -dz / len };
      };

      const fpA = fPt(14, -4);
      const fpB = fPt(-4, 6);
      const invFree = invertSurfaceUVDampedLM(oc, freeAdaptor, fpA, scope);
      expect(invFree.converged).toBe(true);
      expect(invFree.residualMm).toBeLessThan(1e-8);

      const bridgeFree = buildSetbackBridgeEdgeOnFace(
        oc,
        freeFace,
        fpA,
        fTanX(14),
        fpB,
        fTanY(6),
        0.65,
        scope
      );
      expect(bridgeFree.startTangentErrorDeg).toBeLessThan(0.1);
      expect(bridgeFree.endTangentErrorDeg).toBeLessThan(0.1);
      const freeDist = measureEdgeToShapeDistance(oc, bridgeFree.edge, freeFace, 10, scope);
      expect(freeDist).toBeLessThan(1e-3);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q3: 2 凸 + 1 凹混合鞍角防誤注凸頂點 + 4 邊高價金字塔頂點 8 邊補丁與備援
  // --------------------------------------------------------------------------
  it('Q3: 混合凹凸鞍角嚴禁注入凸頂點無包圍盒超衝，且 4 邊高價頂點滿足歐拉示性數 χ=1 並產出有效實體', () => {
    // 3A-1: 純數學驗證 MIXED_SADDLE 不啟用切面交點
    const saddleGuide = computeSetbackCenterGuidePoint({
      cornerConvexity: 'MIXED_SADDLE',
      arcMidpoints: [
        { x: 5, y: 1.464, z: 1.464 },
        { x: 1.464, y: 5, z: 1.464 },
        { x: -1.464, y: -1.464, z: 5 },
      ],
      arcMidNormals: [
        { x: 0, y: -Math.SQRT1_2, z: -Math.SQRT1_2 },
        { x: -Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 },
        { x: Math.SQRT1_2, y: Math.SQRT1_2, z: 0 },
      ],
      boundaryKeypoints: [
        { x: 5, y: 5, z: 0 },
        { x: 5, y: 0, z: 5 },
        { x: 0, y: 5, z: 5 },
      ],
    });
    expect(saddleGuide.useCenterPoint).toBe(false);

    // 3B-1: 2N 四邊形放射細分歐拉示性數驗證 (N = 3, 4, 5, 6)
    for (const n of [3, 4, 5, 6]) {
      const topo = computeQuadRadialSubdivisionTopology(n);
      expect(topo.vertexCount).toBe(4 * n + 1);
      expect(topo.edgeCount).toBe(6 * n);
      expect(topo.faceCount).toBe(2 * n);
      expect(topo.eulerCharacteristic).toBe(1);
    }

    const scope = new OCCTScope();
    try {
      // 3A-2: L 型台階實體（底塊 [0,50]x[0,50]x[0,20] + 上塊 [0,25]x[0,25]x[20,45]）
      // 內轉角頂點 (25, 25, 20) 匯聚 2 條凸邊與 1 條凹邊（沿 Z 向上）
      const baseBlock = scope.track(new oc.BRepPrimAPI_MakeBox_1(50, 50, 20).Shape());
      const topOrigin = scope.track(new oc.gp_Pnt_3(0, 0, 20));
      const topBlock = scope.track(new oc.BRepPrimAPI_MakeBox_2(topOrigin, 25, 25, 25).Shape());
      const fused = scope.track(new oc.BRepAlgoAPI_Fuse_3(baseBlock, topBlock).Shape());
      const baseBBox = measureShapeProps(oc, fused, scope).bbox;

      const saddlePt: Vector3D = { x: 25, y: 25, z: 20 };
      const saddleVRef = findVertexRefNear(oc, fused, 'l-step', saddlePt, 1e-3, scope);
      const saddleEdges = findIncidentEdgeRefsAtVertex(oc, fused, 'l-step', saddlePt, 1e-3, scope);
      expect(saddleEdges.length).toBe(3);

      const saddleRes = makeSetbackFillet(oc, {
        baseShape: fused,
        radius: 3.0,
        targetEdges: saddleEdges,
        setbackVertices: [
          {
            vertexRef: saddleVRef,
            edgeDistances: saddleEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 8.0,
            })),
            continuity: 'G1',
          },
        ],
      });
      scope.track(saddleRes.shape);
      const saddleProps = measureShapeProps(oc, saddleRes.shape, scope);
      expect(saddleProps.solidCount).toBe(1);
      expect(saddleProps.isValid).toBe(true);
      expect(saddleRes.vertexReports[0].cornerConvexity).toBe('MIXED_SADDLE');
      expect(saddleRes.vertexReports[0].usedCenterGuidePoint).toBe(false);
      // 包圍盒嚴格不超衝出原實體邊界框
      expect(saddleProps.bbox.minX).toBeGreaterThanOrEqual(baseBBox.minX - 0.05);
      expect(saddleProps.bbox.maxX).toBeLessThanOrEqual(baseBBox.maxX + 0.05);
      expect(saddleProps.bbox.minY).toBeGreaterThanOrEqual(baseBBox.minY - 0.05);
      expect(saddleProps.bbox.maxY).toBeLessThanOrEqual(baseBBox.maxY + 0.05);
      expect(saddleProps.bbox.minZ).toBeGreaterThanOrEqual(baseBBox.minZ - 0.05);
      expect(saddleProps.bbox.maxZ).toBeLessThanOrEqual(baseBBox.maxZ + 0.05);

      // 3B-2: 4 邊高價四角錐金字塔（底面 [-20,20]^2 於 z=0，頂點 (0,0,35)）
      const mkTriFace = (a: Vector3D, b: Vector3D, c: Vector3D): TopoDS_Face => {
        const w = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
        const pts = [a, b, c];
        for (let i = 0; i < 3; i++) {
          const p1 = scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
          const p2 = scope.track(
            new oc.gp_Pnt_3(pts[(i + 1) % 3].x, pts[(i + 1) % 3].y, pts[(i + 1) % 3].z)
          );
          w.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2).Edge()));
        }
        return scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(w.Wire()), true).Face());
      };
      const apex: Vector3D = { x: 0, y: 0, z: 35 };
      const b0: Vector3D = { x: -20, y: -20, z: 0 };
      const b1: Vector3D = { x: 20, y: -20, z: 0 };
      const b2: Vector3D = { x: 20, y: 20, z: 0 };
      const b3: Vector3D = { x: -20, y: 20, z: 0 };
      const sewer = scope.track(new oc.BRepBuilderAPI_Sewing!(1e-5, true, true, true, false));
      sewer.Add(mkTriFace(b0, b1, apex));
      sewer.Add(mkTriFace(b1, b2, apex));
      sewer.Add(mkTriFace(b2, b3, apex));
      sewer.Add(mkTriFace(b3, b0, apex));
      // 底面
      const baseW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      const basePts = [b0, b3, b2, b1];
      for (let i = 0; i < 4; i++) {
        const p1 = scope.track(new oc.gp_Pnt_3(basePts[i].x, basePts[i].y, basePts[i].z));
        const p2 = scope.track(
          new oc.gp_Pnt_3(basePts[(i + 1) % 4].x, basePts[(i + 1) % 4].y, basePts[(i + 1) % 4].z)
        );
        baseW.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2).Edge()));
      }
      sewer.Add(
        scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(baseW.Wire()), true).Face())
      );
      const prog =
        typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
          ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
          : undefined;
      sewer.Perform(prog);
      expect(sewer.NbFreeEdges()).toBe(0);
      const pyrShell = scope.track(oc.TopoDS.Shell_1(scope.track(sewer.SewedShape())));
      const pyrSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3!(pyrShell).Solid());
      oc.BRepLib.OrientClosedSolid(pyrSolid);

      const apexRef = findVertexRefNear(oc, pyrSolid, 'pyr', apex, 1e-3, scope);
      const apexEdges = findIncidentEdgeRefsAtVertex(oc, pyrSolid, 'pyr', apex, 1e-3, scope);
      expect(apexEdges.length).toBe(4);

      const pyrRes = makeSetbackFillet(oc, {
        baseShape: pyrSolid,
        radius: 2.5,
        targetEdges: apexEdges,
        setbackVertices: [
          {
            vertexRef: apexRef,
            edgeDistances: apexEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 9.0,
            })),
            continuity: 'G1',
            allowQuadFallback: true,
          },
        ],
      });
      scope.track(pyrRes.shape);
      const pyrProps = measureShapeProps(oc, pyrRes.shape, scope);
      expect(pyrProps.solidCount).toBe(1);
      expect(pyrProps.isValid).toBe(true);
      expect(pyrRes.vertexReports[0].valenceN).toBe(4);
      expect(pyrRes.vertexReports[0].patchAreaMm2).toBeGreaterThan(1.0);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q4: 60° 銳角菱柱自然停止距離防呆 + 含既有貫穿內孔之原面裁切保留
  // --------------------------------------------------------------------------
  it('Q4: 60° 銳角菱柱嚴格套用 4*sqrt(3) 停止距離下限，且含貫穿圓孔之原面裁切 100% 保留內孔', () => {
    const scope = new OCCTScope();
    try {
      // 4A: 60° 菱柱底面 (邊長 40, 高 40)
      const side = 40;
      const rhombSolid = makePrismSolidFromPolygon2D(
        oc,
        [
          [0, 0],
          [side, 0],
          [side + side * 0.5, side * (Math.sqrt(3) / 2)],
          [side * 0.5, side * (Math.sqrt(3) / 2)],
        ],
        40,
        scope
      );
      const acuteCorner: Vector3D = { x: 0, y: 0, z: 0 };
      const acuteVRef = findVertexRefNear(oc, rhombSolid, 'rhomb', acuteCorner, 1e-3, scope);
      const acuteEdges = findIncidentEdgeRefsAtVertex(
        oc,
        rhombSolid,
        'rhomb',
        acuteCorner,
        1e-3,
        scope
      );
      expect(acuteEdges.length).toBe(3);

      // R = 4 於 60° 面角自然停止距離 s_nat = 4*sqrt(3) ≈ 6.928 mm => d = 6.0 必被攔截
      expect(() =>
        makeSetbackFillet(oc, {
          baseShape: rhombSolid,
          radius: 4.0,
          targetEdges: acuteEdges,
          setbackVertices: [
            {
              vertexRef: acuteVRef,
              edgeDistances: acuteEdges.map((edgeRef) => ({
                edgeRef,
                setbackDistance: 6.0,
              })),
            },
          ],
        })
      ).toThrow(/縮進|自然停止/);

      // 合法 d = 10.0 成功產出有效實體
      const rhombRes = makeSetbackFillet(oc, {
        baseShape: rhombSolid,
        radius: 4.0,
        targetEdges: acuteEdges,
        setbackVertices: [
          {
            vertexRef: acuteVRef,
            edgeDistances: acuteEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 10.0,
            })),
          },
        ],
      });
      scope.track(rhombRes.shape);
      const rhombProps = measureShapeProps(oc, rhombRes.shape, scope);
      expect(rhombProps.solidCount).toBe(1);
      expect(rhombProps.isValid).toBe(true);

      // 4B: 40x40x40 立方體中央貫穿圓孔 r = 6 (孔體積 = π * 36 * 40 ≈ 4523.893 mm^3)
      const solidBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 40).Shape());
      const holeAxis = scope.track(
        new oc.gp_Ax2_3(
          scope.track(new oc.gp_Pnt_3(20, 20, -2)),
          scope.track(new oc.gp_Dir_4(0, 0, 1))
        )
      );
      const holeCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(holeAxis, 6, 44).Shape());
      const holedBox = scope.track(new oc.BRepAlgoAPI_Cut_3(solidBox, holeCyl).Shape());

      const corner: Vector3D = { x: 0, y: 0, z: 40 };
      const plainVRef = findVertexRefNear(oc, solidBox, 'plain', corner, 1e-3, scope);
      const plainEdges = findIncidentEdgeRefsAtVertex(oc, solidBox, 'plain', corner, 1e-3, scope);
      const holedVRef = findVertexRefNear(oc, holedBox, 'holed', corner, 1e-3, scope);
      const holedEdges = findIncidentEdgeRefsAtVertex(oc, holedBox, 'holed', corner, 1e-3, scope);

      const plainSetback = makeSetbackFillet(oc, {
        baseShape: solidBox,
        radius: 4.0,
        targetEdges: plainEdges,
        setbackVertices: [
          {
            vertexRef: plainVRef,
            edgeDistances: plainEdges.map((edgeRef) => ({ edgeRef, setbackDistance: 10.0 })),
          },
        ],
      });
      scope.track(plainSetback.shape);

      const holedSetback = makeSetbackFillet(oc, {
        baseShape: holedBox,
        radius: 4.0,
        targetEdges: holedEdges,
        setbackVertices: [
          {
            vertexRef: holedVRef,
            edgeDistances: holedEdges.map((edgeRef) => ({ edgeRef, setbackDistance: 10.0 })),
          },
        ],
      });
      scope.track(holedSetback.shape);

      const plainProps = measureShapeProps(oc, plainSetback.shape, scope);
      const holedProps = measureShapeProps(oc, holedSetback.shape, scope);
      expect(holedProps.solidCount).toBe(1);
      expect(holedProps.isValid).toBe(true);
      const expectedHoleVol = Math.PI * 36 * 40;
      const actualDiff = plainProps.volume - holedProps.volume;
      expect(Math.abs(actualDiff - expectedHoleVol) / expectedHoleVol).toBeLessThan(0.01);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q5: 多實體 TopoDS_Compound 單體嚴格隔離 + DAGEngine 增量快取與指紋精準失效
  // --------------------------------------------------------------------------
  it('Q5: 3 獨立實體複合體僅修改目標實體（另兩體零異動），且 DAGEngine 快取與縮進參數失效精準', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const skA = makeRectSketchFeature('sk-a', 0, 0, 40, 40);
    const padA: PadFeature = {
      id: 'pad-a',
      name: 'Body A',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-a',
      depth: 40,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const skB = makeRectSketchFeature('sk-b', 100, 0, 130, 30);
    const padB: PadFeature = {
      id: 'pad-b',
      name: 'Body B',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-b',
      depth: 30,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const skC = makeRectSketchFeature('sk-c', 200, 0, 220, 20);
    const padC: PadFeature = {
      id: 'pad-c',
      name: 'Body C',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-c',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };

    const doc: DocumentTree = {
      id: 'doc-stage6',
      name: 'Stage 6 Multi-Body Setback',
      version: '1.0',
      activeBodyId: 'body-1',
      bodies: [
        {
          id: 'body-1',
          name: 'Part',
          tipFeatureId: null,
          features: [skA, padA, skB, padB, skC, padC],
        },
      ],
    };

    dag.recomputeDocument(doc, oc);
    const preShape = registry.get('pad-c')!;
    expect(preShape).toBeDefined();

    // 擷取 Body A 頂點 (0,0,0) 與其 3 條匯聚邊參照
    let vRefA: TopoSubShapeRef;
    let edgeRefsA: TopoSubShapeRef[];
    const pickScope = new OCCTScope();
    try {
      vRefA = findVertexRefNear(oc, preShape, 'pad-c', { x: 0, y: 0, z: 0 }, 1e-3, pickScope);
      edgeRefsA = findIncidentEdgeRefsAtVertex(
        oc,
        preShape,
        'pad-c',
        { x: 0, y: 0, z: 0 },
        1e-3,
        pickScope
      );
      expect(edgeRefsA.length).toBe(3);
    } finally {
      pickScope.dispose();
    }

    const filletFeat: FilletFeature = {
      id: 'fillet-setback-1',
      name: 'Setback Fillet A',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      mode: 'CONSTANT',
      radius: 5,
      targetEdges: edgeRefsA,
      setbackVertices: [
        {
          vertexRef: vRefA,
          edgeDistances: edgeRefsA.map((edgeRef) => ({ edgeRef, setbackDistance: 10.0 })),
          continuity: 'G1',
          shoulderRatio: 0.65,
        },
      ],
    };
    doc.bodies[0].features.push(filletFeat);

    dag.recomputeDocument(doc, oc);
    expect(doc.bodies[0].tipFeatureId).toBe('fillet-setback-1');

    let volA10 = 0;
    const inspectScope1 = new OCCTScope();
    try {
      const resultCompound = registry.get('fillet-setback-1')!;
      const allProps = measureShapeProps(oc, resultCompound, inspectScope1);
      expect(allProps.solidCount).toBe(3);
      expect(allProps.isValid).toBe(true);

      const solids = collectSolidsList(oc, resultCompound, inspectScope1).map((s) =>
        measureShapeProps(oc, s, inspectScope1)
      );
      const bodyA = solids.find((s) => s.bbox.maxX < 50)!;
      const bodyB = solids.find((s) => s.bbox.minX > 90 && s.bbox.maxX < 140)!;
      const bodyC = solids.find((s) => s.bbox.minX > 190)!;

      // Body B 與 Body C 嚴格零異動（精確原始體積與 6 個面）
      expect(bodyB.faceCount).toBe(6);
      expect(Math.abs(bodyB.volume - 27000.0)).toBeLessThan(1e-4);
      expect(bodyC.faceCount).toBe(6);
      expect(Math.abs(bodyC.volume - 8000.0)).toBeLessThan(1e-4);

      // 僅 Body A 產生圓角與縮進補丁
      expect(bodyA.faceCount).toBeGreaterThan(6);
      expect(bodyA.volume).toBeLessThan(64000.0);
      volA10 = bodyA.volume;
    } finally {
      inspectScope1.dispose();
    }

    // 二次重算 100% 命中快取
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('pad-a')).toBe(false);
    expect(dag.wasRecomputed('pad-b')).toBe(false);
    expect(dag.wasRecomputed('pad-c')).toBe(false);
    expect(dag.wasRecomputed('fillet-setback-1')).toBe(false);

    // 僅修改縮進距離 10 -> 13：上游三實體全命中快取，僅 fillet-setback-1 精準重算
    filletFeat.setbackVertices![0].edgeDistances = filletFeat.setbackVertices![0].edgeDistances.map(
      (ed) => ({ ...ed, setbackDistance: 13.0 })
    );
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('pad-a')).toBe(false);
    expect(dag.wasRecomputed('pad-b')).toBe(false);
    expect(dag.wasRecomputed('pad-c')).toBe(false);
    expect(dag.wasRecomputed('fillet-setback-1')).toBe(true);

    const inspectScope2 = new OCCTScope();
    try {
      const updatedCompound = registry.get('fillet-setback-1')!;
      const solids2 = collectSolidsList(oc, updatedCompound, inspectScope2).map((s) =>
        measureShapeProps(oc, s, inspectScope2)
      );
      const bodyA2 = solids2.find((s) => s.bbox.maxX < 50)!;
      expect(bodyA2.isValid).toBe(true);
      // 縮進距離由 10 增至 13，角點平滑削去量增大 => 體積嚴格小於 d = 10
      expect(bodyA2.volume).toBeLessThan(volA10);
    } finally {
      inspectScope2.dispose();
    }

    registry.clear();
  });

  // --------------------------------------------------------------------------
  // Q6: 多實體連續重算 WASM Heap 零洩漏與零 Double-Free 壓力測試
  // --------------------------------------------------------------------------
  it('Q6: 3 實體複合體連續 25 輪（50 次）預覽／正式縮進重建，WASM HEAPU8 成長量嚴格為 0', async () => {
    const freshOc = await loadFreshOCCT();
    let heapAfterWarmup = 0;

    // 預建 3 實體 TopoDS_Compound 作為不變基底
    const baseScope = new OCCTScope();
    try {
      const comp = baseScope.track(new freshOc.TopoDS_Compound_1());
      const builder = baseScope.track(new freshOc.BRep_Builder_1());
      builder.MakeCompound(comp);
      builder.Add(comp, baseScope.track(new freshOc.BRepPrimAPI_MakeBox_1(40, 40, 40).Shape()));
      builder.Add(
        comp,
        baseScope.track(
          new freshOc.BRepPrimAPI_MakeBox_2(
            baseScope.track(new freshOc.gp_Pnt_3(100, 0, 0)),
            30,
            30,
            30
          ).Shape()
        )
      );
      builder.Add(
        comp,
        baseScope.track(
          new freshOc.BRepPrimAPI_MakeBox_2(
            baseScope.track(new freshOc.gp_Pnt_3(200, 0, 0)),
            20,
            20,
            20
          ).Shape()
        )
      );

      const vRef = findVertexRefNear(freshOc, comp, 'multi', { x: 0, y: 0, z: 0 }, 1e-3, baseScope);
      const eRefs = findIncidentEdgeRefsAtVertex(
        freshOc,
        comp,
        'multi',
        { x: 0, y: 0, z: 0 },
        1e-3,
        baseScope
      );
      expect(eRefs.length).toBe(3);

      for (let i = 0; i < 25; i++) {
        for (const previewMode of [true, false]) {
          const loopScope = new OCCTScope();
          try {
            const setbackDist = 10 + (i % 4);
            const res = makeSetbackFillet(freshOc, {
              baseShape: comp,
              radius: 4.5,
              targetEdges: eRefs,
              setbackVertices: [
                {
                  vertexRef: vRef,
                  edgeDistances: eRefs.map((edgeRef) => ({
                    edgeRef,
                    setbackDistance: setbackDist,
                  })),
                  continuity: 'G1',
                },
              ],
              previewMode,
            });
            loopScope.track(res.shape);
            const props = measureShapeProps(freshOc, res.shape, loopScope);
            expect(props.solidCount).toBe(3);
            expect(props.isValid).toBe(true);
          } finally {
            loopScope.dispose();
            expect(loopScope.size).toBe(0);
          }
        }

        if (i === 4) {
          heapAfterWarmup = getWasmHeapLength(freshOc);
        }
      }

      const heapFinal = getWasmHeapLength(freshOc);
      expect(heapFinal - heapAfterWarmup).toBe(0);
    } finally {
      baseScope.dispose();
    }
  }, 180000);
});
```
