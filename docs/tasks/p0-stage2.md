# P0 Stage 2 設計圖：平面蝸線幾何核心（Planar Spiral）與無扭轉掃掠連動

> **階段目標**：在不更動 UI、Three.js 視埠、`cad.worker.ts`、`worker-rpc.ts`、`DAGEngine.ts`、`dagFingerprint.ts` 與 `tesselate.ts` 的前提下，於 CAD Worker 核心層建立平面蝸線（Planar Spiral）最小閉環：
> 1. 契約層平行擴充 `SpiralCurveFeature`（`'SPIRAL'`）與 `SweepFeature.pathSpiralId`，並更新 `isSolidFeature` / `isReferenceCurveFeature`，讓既定 `DAGEngine.ts` 與 `tesselate.ts` 自動分流輸出 `bodyKind: 'CURVE'` 且絕不覆寫 `body.tipFeatureId`；
> 2. 新增解析幾何核心 `src/workers/cad/operations/makeSpiral.ts`：支援三種蝸線定律（阿基米德 `ARCHIMEDEAN`、對數 `LOGARITHMIC`、圓漸開線 `INVOLUTE`）、弦高自適應取樣與 `INWARD` 零半徑穿越防呆、弦長參數化 Clamped Cubic $C^2$ B-Spline（Thomas Algorithm）直建 `Geom_BSplineCurve_1`、超長多圈（$> 4$ 圈或 $> 180$ 點）分段 $C^1$ 銜接 `TopoDS_Wire`，以及 2D 嚴格共面等寬條帶建面器 `makeSpiralStripFace`；
> 3. 接通 `dagFeatureExecutor.ts`（`case 'SPIRAL'`）與 `makeSweep.ts`（`pathSpiralId` 脊線解析、預設 `BINORMAL`／`SetMode_3` 法向鎖定零扭轉，以及多圈徑向跨距自交預檢）；
> 4. 以真實 OpenCASCADE WASM 無頭數學考卷驗收（`npm run test:occt -- src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts`）。
>
> **後續階段規劃（本關嚴禁越界修改）**：
> - Stage 3：`dagFingerprint.ts` 補齊 `'SPIRAL'` 依賴圖與 `SWEEP.pathSpiralId` 獨立切換指紋、`DAGEngine.ts` 補齊上游 `DatumPlane` 變更連動、`cad.worker.ts` 黃色即時預覽。
> - Stage 4：前端特徵樹圖示、Spiral 屬性面板（`SpiralPropertyManager.tsx`）、Sweep 面板平面蝸線路徑選取器與視埠線框拾取高亮。

---

## 一、 填空題介面（TypeScript 型別與函式簽章）

> 嚴格模式（零 `any`），所有 OCCT 呼叫僅限 `src/types/occ.ts` 既定 WASM 綁定（無 `Geom_Spiral`、無 `GeomAPI_Interpolate`、無 `Geom2dAPI_PointsToBSpline`；嚴禁對 `Geom_ConicalSurface_1` 傳入 $\pi/2$ 半錐角）。

### 1.1 契約層型別（修改 `src/types/features.ts`）

在 `FeatureType` 聯集加入 `'SPIRAL'`，並新增以下型別定義：

```ts
export type SpiralLawType = 'ARCHIMEDEAN' | 'LOGARITHMIC' | 'INVOLUTE';
export type SpiralDirection = 'OUTWARD' | 'INWARD';
export type SpiralHandedness = 'CCW' | 'CW';

export interface SpiralCurveFeature extends BaseFeatureNode {
  type: 'SPIRAL';
  lawType: SpiralLawType;
  basePlaneOrFaceRef: string | TopoSubShapeRef; // 起點所屬基準面 ID（如 'plane-front' / 'plane-top' / DatumPlane ID）或實體平坦面
  centerOffset?: { u: number; v: number };      // 於基準面局部 (xDir, yDir) 內之圓心偏移 (mm)
  startRadius: number;                          // 起始半徑 r0 (mm，漸開線代表基圓半徑，須 >= 1e-3)
  pitch: number;                                // 阿基米德每圈間距 p (mm/rev，ARCHIMEDEAN 必填 > 0)
  growthRate?: number;                          // 對數蝸線增長因子 k，r(θ) = r0 * exp(±k * θ)（LOGARITHMIC 必填 > 0）
  revolutions: number;                          // 總圈數 N（支援小數，須 > 1e-4）
  startAngleDeg: number;                        // 起始角 φ0 (deg，預設 0°)
  direction: SpiralDirection;                   // 'OUTWARD' (向外展開) | 'INWARD' (向內收斂)
  handedness: SpiralHandedness;                 // 'CCW' (逆時針) | 'CW' (順時針)
  isReversed?: boolean;                         // 翻轉基準面法向 (+N -> -N，同時重算右手系 yDir)
}
```

在 `SweepFeature` 補上平面蝸線路徑參照欄位（不破壞既有欄位）：

```ts
export interface SweepFeature extends BaseFeatureNode {
  // ...保留所有既有欄位
  pathHelixId?: string;  // 3D 螺旋曲線特徵 ID (HELIX)
  pathSpiralId?: string; // 2D 平面蝸線特徵 ID (SPIRAL)
}
```

並更新 `FeatureNode` 聯集與既定型別守衛（讓 `DAGEngine.ts` 無需改動即可自動分流與線框網格化）：

```ts
export type FeatureNode =
  | DatumPlaneFeature
  | DatumLineFeature
  | DatumPointFeature
  | CoordinateSystemFeature
  | HelixCurveFeature
  | SpiralCurveFeature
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
    feat.type !== 'SPIRAL' &&
    !isSurfaceFeature(feat)
  );
}

export function isReferenceCurveFeature(
  feat: FeatureNode
): feat is HelixCurveFeature | SpiralCurveFeature {
  return feat.type === 'HELIX' || feat.type === 'SPIRAL';
}
```

---

### 1.2 平面蝸線解析幾何引擎（新增 `src/workers/cad/operations/makeSpiral.ts`）

```ts
import type { Vector3D } from '../../../types/math';
import type {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Wire,
} from '../../../types/occ';
import type {
  SpiralCurveFeature,
  SpiralDirection,
  SpiralHandedness,
  SpiralLawType,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { SketchPlaneDefinition } from '../../../utils/sketchPlaneMath';
import type { OCCTScope } from '../OCCTScope';

/** 平面蝸線評估上下文（對齊 HelixEvalContext，便於 dagFeatureExecutor 與 makeSweep 共用） */
export interface SpiralEvalContext {
  oc: OpenCascadeInstance;
  currentSolid?: TopoDS_Shape;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  resolveShapeByFeatureId: (featureId: string) => TopoDS_Shape | undefined;
}

/** 校驗與正規化後之平面蝸線參數 */
export interface ResolvedSpiralParams {
  lawType: SpiralLawType;
  startRadius: number;
  endRadius: number;
  pitch: number;
  growthRate: number;
  revolutions: number;
  startAngleDeg: number;
  direction: SpiralDirection;
  handedness: SpiralHandedness;
  isReversed: boolean;
}

/** 蝸線所屬局部右手座標系 (Origin, xDir, yDir, zDir = xDir × yDir) */
export interface SpiralFrame {
  origin: Vector3D;
  xDir: Vector3D;
  yDir: Vector3D;
  zDir: Vector3D;
}

/** 單一參數取樣點（含嚴格共面 3D 位置、單位切向量、平面內法向、瞬時曲率與半徑） */
export interface SpiralSamplePoint {
  theta: number;          // 參數角度 (rad)
  radius: number;         // 至中心距離 r (mm)
  point: Vector3D;        // 嚴格共面 3D 座標 P(θ)
  unitTangent: Vector3D;  // 沿曲線前進方向之單位切向量 t̂(θ)（漸開線 θ=0 採解析極限方向，必非零）
  unitNormal: Vector3D;   // 平面內單位法向 n̂(θ) = zDir × t̂(θ)
  curvature: number;      // 局部曲率 κ(θ) >= 0 (1/mm)
}

/** Clamped Cubic C² B-Spline 數學解（純 TS 陣列，可直接寫入 OCCT 1-based 容器） */
export interface ClampedCubicBSplineData {
  poles: Vector3D[];      // 長度 M + 3（M = 取樣點數 - 1 >= 2；若 M === 1 則為 4 個 Hermite 控制點）
  knots: number[];        // 嚴格遞增弦長節點 [t_0, t_1, ..., t_M]
  mults: number[];        // [4, 1, 1, ..., 1, 4]（M === 1 時為 [4, 4]）
  degree: 3;
}

export type SpiralStripCapStyle = 'FLAT' | 'ROUND';

/** makeSpiral 輸出結果（wire 為 untracked，由呼叫端或 ShapeRegistry 接管生命週期） */
export interface MakeSpiralResult {
  wire: TopoDS_Wire;
  frame: SpiralFrame;
  params: ResolvedSpiralParams;
  arcLength: number;              // BRepGProp.LinearProperties 精確總弧長 (mm)
  minRadiusOfCurvature: number;   // 最小曲率半徑 R_min = 1 / κ_max (mm)，供下游掃掠與條帶偏移預檢
  edgeCount: number;              // 分段 TopoDS_Edge 總數（<= 4 圈通常為 1，多圈自動分段）
  samplePoints: Vector3D[];
  repairedBasePlaneOrFaceRef?: TopoSubShapeRef;
}

/** makeSpiralStripFace 輸出結果（face 為 untracked，由呼叫端或 ShapeRegistry 接管生命週期） */
export interface MakeSpiralStripFaceResult {
  face: TopoDS_Face;
  frame: SpiralFrame;
  params: ResolvedSpiralParams;
  area: number;                   // BRepGProp.SurfaceProperties_1 實測面積 (mm²)
  centerlineLength: number;       // 中心蝸線總弧長 (mm)
}

/**
 * 1. 參數防呆校驗：
 *    - 強制 startRadius >= 1e-3 mm、revolutions > 1e-4
 *    - ARCHIMEDEAN 強制 pitch > 1e-4 mm；INWARD 時強制 endRadius = r0 - N*p >= 1e-3 mm（否則明確拋錯）
 *    - LOGARITHMIC 強制 growthRate > 1e-6；INWARD 時強制 endRadius = r0 * exp(-k * 2πN) >= 1e-3 mm
 *    - INVOLUTE 計算展開最大半徑 r0 * sqrt(1 + (2πN)^2)
 */
export function resolveSpiralParameters(spiral: SpiralCurveFeature): ResolvedSpiralParams;

/**
 * 2. 解析平面蝸線局部右手座標系 (Origin, xDir, yDir, zDir)：
 *    - 支援預設基準面 ID ('plane-front' / 'plane-top' / 'plane-right')、自訂 DatumPlane ID、實體平坦面 TopoSubShapeRef（含 TNP 修復）
 *    - 套用 centerOffset { u, v } 與 isReversed 法向翻轉
 */
export function resolveSpiralFrame(
  spiral: SpiralCurveFeature,
  ctx: SpiralEvalContext,
  scope: OCCTScope
): { frame: SpiralFrame; repairedBasePlaneOrFaceRef?: TopoSubShapeRef };

/**
 * 3. 三種蝸線定律之精確解析位置、單位切向量與局部曲率求值器（純 TS，無 OCCT 依賴）
 *    - ARCHIMEDEAN: r(θ) = r0 + d*(p/2π)*θ
 *    - LOGARITHMIC: r(θ) = r0 * exp(d*k*θ)
 *    - INVOLUTE:    u = r0*(cos α + s*θ*sin α), v = r0*(sin α - s*θ*cos α)，且於 θ -> 0⁺ 使用解析極限單位切向 (cos φ0, sin φ0) 避免零導數奇異
 */
export function evaluateSpiralPointAndDerivative(
  params: ResolvedSpiralParams,
  frame: SpiralFrame,
  theta: number
): SpiralSamplePoint;

/**
 * 4. 弦高自適應取樣與退化點濾除（純 TS）：
 *    - 步長 Δθ_i = clamp(sqrt(8 * sagTol / max(r(θ_i), 0.1)), 0.5°, 10°)（預設 sagTol = 1e-3 mm）
 *    - 濾除與前點距離 < 1e-4 mm 之重複點（強制保留起終點）
 *    - 同步計算沿線最小曲率半徑 minRadiusOfCurvature
 */
export function computeAdaptiveSpiralSamples(
  params: ResolvedSpiralParams,
  frame: SpiralFrame,
  thetaStart: number,
  thetaEnd: number,
  sagTolerance?: number
): { samples: SpiralSamplePoint[]; minRadiusOfCurvature: number };

/**
 * 5. 非均勻弦長參數化 Clamped Cubic C² B-Spline 求解器（純 TS，O(M) Thomas Algorithm）：
 *    - 以相鄰弦長建構嚴格遞增節點 t_0 < t_1 < ... < t_M
 *    - 端點一階導數鎖定為解析單位切向量 startTangent / endTangent（確保多段銜接 G¹/C¹ 精確相切且漸開線起點無退化控制點）
 */
export function solveClampedCubicBSpline(
  points: Vector3D[],
  startTangent: Vector3D,
  endTangent: Vector3D
): ClampedCubicBSplineData;

/**
 * 6. 對平面蝸線 TopoDS_Wire 取樣離散 3D 折線座標（供預覽、量測與 makeSweep 共用）
 */
export function sampleSpiralWirePoints(
  oc: OpenCascadeInstance,
  wire: TopoDS_Wire,
  minSamples: number,
  scope: OCCTScope
): Vector3D[];

/**
 * 7. 建構平面蝸線 TopoDS_Wire（主入口，回傳 untracked wire）：
 *    - 每段限制 <= 4 圈且 <= 180 取樣點，超長多圈自動切分 K 段連續子區間
 *    - 每段以 solveClampedCubicBSpline -> Geom_BSplineCurve_1 (trackTransient!) -> Handle_Geom_Curve_2 -> BRepBuilderAPI_MakeEdge_24 建邊
 *    - 以 BRepBuilderAPI_MakeWire_1 串接全部邊，並以 BRepCheck_Analyzer(wire, true).IsValid_2() 檢驗拓撲合法性
 *    - 以 BRepGProp.LinearProperties 計算精確 arcLength
 */
export function makeSpiral(
  spiral: SpiralCurveFeature,
  ctx: SpiralEvalContext,
  scope: OCCTScope
): MakeSpiralResult;

/**
 * 8. 建構嚴格共面之 2D 等寬封閉蝸線條帶 Face（回傳 untracked face，可直接送入 PAD / MakePrism）：
 *    - 自交預檢：width / 2 < min(R_min, pitch / 2) * 0.95（不符即明確拋錯，杜絕內側折返自交）
 *    - 以解析單位法向同步生成外緣 P+(θ) 與反序內緣 P-(θ) 兩條 3 次 C² B-Spline 邊（多圈分段比照主線）
 *    - 首尾以直線（FLAT: BRepBuilderAPI_MakeEdge_3）或半圓弧（ROUND: GC_MakeArcOfCircle_4）閉合
 *    - 透過 BRepBuilderAPI_MakeFace_15(closedWire, true) 生成嚴格共面 TopoDS_Face 並驗證 BRepCheck_Analyzer
 */
export function makeSpiralStripFace(
  spiral: SpiralCurveFeature,
  width: number,
  capStyle: SpiralStripCapStyle,
  ctx: SpiralEvalContext,
  scope: OCCTScope
): MakeSpiralStripFaceResult;
```

---

### 1.3 `dagFeatureExecutor.ts` 與 `makeSweep.ts` 擴充契約

1. **`src/workers/cad/dagFeatureExecutor.ts`**：
   - 於 `executeFeature` 的 `switch (feat.type)` 新增 `case 'SPIRAL':`（與 `case 'HELIX':` 平行）：
     - 呼叫 `makeSpiral(sp, { oc, currentSolid, evaluatedDatumPlanes, resolveShapeByFeatureId: (id) => shapeRegistry.get(id) }, scope)`；
     - 將 `spiralRes.wire` 寫入 `shapeRegistry.set(sp.id, spiralRes.wire)`；
     - **絕不回傳 `newSolid` 或 `lastSolidId`**（確保不覆寫 `currentSolid` 與 `body.tipFeatureId`）；
     - 若 `spiralRes.repairedBasePlaneOrFaceRef` 存在，寫回並回傳 `{ repairedFeature: { featureId: sp.id, basePlaneOrFaceRef: spiralRes.repairedBasePlaneOrFaceRef } }`。
2. **`src/workers/cad/operations/makeSweep.ts`**：
   - 於 `buildPathSpineWire` 平行新增 `hasPathSpiral` 分支（優先權與 `hasPathHelix` 並列）：
     - 從 `allFeatures` 尋找 `SpiralCurveFeature`；若 `resolveShapeByFeatureId` 未快取則即席呼叫 `makeSpiral`；
     - 計算真實 `edgeCount`（遍歷 `TopAbs_EDGE`，不可寫死 `1`，因超過 4 圈為多段 Edge）、`totalLength`（`BRepGProp.LinearProperties`）與起終點。
   - 於 `makeSweepToolShape` 擴充平面蝸線連動：
     - 當 `hasPathSpiral` 為真且 `sweep.orientationMode` 為 `'STANDARD'`（或未指定）時，**自動鎖定 `orientationMode = 'BINORMAL'`**；
     - 當 `hasPathSpiral` 且 `sweep.binormalVector` 未顯式提供時，**自動綁定 `binormalVector = spiralFrame.zDir`**（呼叫 `BRepOffsetAPI_MakePipeShell.SetMode_3(planeNormalDir)` 確保零扭轉）；
     - 多圈自交預檢：對 `ARCHIMEDEAN` 且 `revolutions > 1` 之平面蝸線，將截面輪廓點投影至蝸線平面內（沿起點徑向方向 $\hat{u}_{\text{rad}}$），計算截面徑向跨距 `radialSpan`；若 `radialSpan >= spiralParams.pitch - 1e-3`，主動拋出含「自交」字樣之中文錯誤訊息。

---

## 二、 施工名單（嚴格限制修改範圍：4 個生產檔案）

本關（P0 Stage 2）**只能建立或修改下列 4 個生產檔案**，嚴禁修改 `DAGEngine.ts`、`dagFingerprint.ts`、`tesselate.ts`、`cad.worker.ts`、`worker-rpc.ts` 或任何 `src/ui/*`、`src/viewport/*` 檔案：

| # | 檔案路徑 | 操作 | 明確職責與改動邊界 |
| :-: | :--- | :-: | :--- |
| 1 | `src/types/features.ts` | 修改 | 新增 `'SPIRAL'`、`SpiralLawType`、`SpiralDirection`、`SpiralHandedness`、`SpiralCurveFeature`；於 `SweepFeature` 加入 `pathSpiralId?: string`；將 `SpiralCurveFeature` 加入 `FeatureNode`；更新 `isSolidFeature`（排除 `'SPIRAL'`）與 `isReferenceCurveFeature`（納入試別 `'SPIRAL'`）。 |
| 2 | `src/workers/cad/operations/makeSpiral.ts` | **新增** | 實作 `resolveSpiralParameters`、`resolveSpiralFrame`、`evaluateSpiralPointAndDerivative`、`computeAdaptiveSpiralSamples`、`solveClampedCubicBSpline`、`sampleSpiralWirePoints`、`makeSpiral`、`makeSpiralStripFace` 與內部 1-based 陣列寫入封裝。 |
| 3 | `src/workers/cad/dagFeatureExecutor.ts` | 修改 | 匯入 `SpiralCurveFeature` 與 `makeSpiral`，於 `executeFeature` 新增 `case 'SPIRAL':`，將線框寫入 `shapeRegistry` 並支援 `basePlaneOrFaceRef` TNP 修復回報，不觸動 `currentSolid`。 |
| 4 | `src/workers/cad/operations/makeSweep.ts` | 修改 | 匯入 `SpiralCurveFeature` 與 `makeSpiral` / `resolveSpiralParameters` / `resolveSpiralFrame` / `sampleSpiralWirePoints`；於 `buildPathSpineWire` 支援 `pathSpiralId`；於 `makeSweepToolShape` 預設鎖定 `BINORMAL` (`SetMode_3`) 至蝸線法向並加入徑向過寬自交預檢。 |

> **獨立驗證測試檔（不計入生產改動）**：
> - `src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts`（新增，見第三節數學考卷）

### 關鍵實作防呆檢查點（施工必讀）

1. **為何不需改動 `DAGEngine.ts`、`dagFingerprint.ts` 與 `tesselate.ts`**：
   - `DAGEngine.ts` 已透過 `isSolidFeature(feat)` 與 `isReferenceCurveFeature(feat)` 控制分流與 `bodyKind: 'CURVE'` 線框網格輸出；只要在 `src/types/features.ts` 更新這兩個函式，`SPIRAL` 就會自動輸出 `bodyKind: 'CURVE'`（空 `facePositions`、非空 `edgePositions`）且絕不污染 `tipFeatureId`。
   - `dagFingerprint.ts` 的 `computeFingerprint` 已有 `default: parts.push(JSON.stringify(feat))`，會自動對 `SPIRAL` 所有幾何參數雜湊，修改蝸線參數即觸發下游 `SWEEP` 重算。
   - `tesselate.ts` 已支援零面純線框 `TopoDS_Wire` 的自適應邊線取樣與 AABB 計算。
2. **`Standard_Transient` 禁止雙重釋放（坑 6）**：
   - 建立 `Geom_BSplineCurve_1` 時**必須**使用 `scope.trackTransient(new oc.Geom_BSplineCurve_1(...))`（絕不可呼叫 `scope.track(...)`），再以 `scope.track(new oc.Handle_Geom_Curve_2(bspline))` 交由 Handle 引用計數管理；否則 `scope.dispose()` 會觸發 Emscripten double-free 崩潰。
   - `TColgp_Array1OfPnt_2(1, N)`、`TColStd_Array1OfReal_2(1, M)`、`TColStd_Array1OfInteger_2(1, M)` 皆為 **1-based** 索引，必須封裝 `buildPntArray1` / `buildRealArray1` / `buildIntArray1`，於內部統一做 `i + 1` 並對每個暫存 `gp_Pnt_3` 呼叫 `scope.track(pnt)`。
3. **圓漸開線（`INVOLUTE`）於 $\theta = 0$ 之零導數奇異點防護**：
   - 漸開線解析導數為 $u'(\theta) = r_0\theta\cos\alpha$、$v'(\theta) = r_0\theta\sin\alpha$，在 $\theta = 0$ 時 $\|P'(0)\| = 0$。
   - 採用**弦長參數化**搭配**單位切向量** clamped 端點條件：當 $\theta < 10^{-7}$ 時，`evaluateSpiralPointAndDerivative` 直接回傳解析極限單位切向 $\hat{t}(0^+) = \pm(\cos\phi_0\,\hat{U} + \sin\phi_0\,\hat{V})$（`OUTWARD` 為正、`INWARD` 反序遍歷時為負），徹底杜絕 $Q_0 = Q_1$ 退化控制點與 `BRepCheck_Analyzer` 報錯。
4. **多圈分段 $C^1$ 連續組裝（坑 3）**：
   - 將總角跨距切分為每段不超過 `4` 圈且單段取樣點數 $\le 180$ 的連續子區間 $[\Theta_0, \Theta_1], \dots, [\Theta_{K-1}, \Theta_K]$；相鄰兩段在邊界 $\Theta_j$ 共用完全相同的浮點座標 $P(\Theta_j)$ 與單位切向量 $\hat{t}(\Theta_j)$，逐段建邊後以 `BRepBuilderAPI_MakeWire_1.Add_1(edge)` 串接成單一連續 `TopoDS_Wire`。
5. **`makeSpiralStripFace` 內側反序與法向一致性**：
   - 外緣曲線 $P_+(\theta) = P(\theta) + \frac{w}{2}\hat{n}(\theta)$ 按 $\theta$ 正序建邊；內緣曲線 $P_-(\theta) = P(\theta) - \frac{w}{2}\hat{n}(\theta)$ 按 $\theta$ **反序**建邊（切向量同乘 $-1$）；
   - 首尾閉合邊：
     - `FLAT`：兩條直線 `BRepBuilderAPI_MakeEdge_3` 連接 $(P_+(\theta_{\text{end}}) \to P_-(\theta_{\text{end}}))$ 與 $(P_-(\theta_0) \to P_+(\theta_0))$；
     - `ROUND`：於終點與起點各取半圓中點 $M_{\text{end}} = P(\theta_{\text{end}}) + \frac{w}{2}\hat{t}(\theta_{\text{end}})$、$M_{\text{start}} = P(\theta_0) - \frac{w}{2}\hat{t}(\theta_0)$，以 `GC_MakeArcOfCircle_4` 建立兩個半圓弧邊閉合。
   - 若面法向與 `frame.zDir` 相反，不影響共面性與正面積（`Math.abs(props.Mass())`），並須通過 `BRepCheck_Analyzer(face, true).IsValid_2()`。

---

## 三、 數學考卷（免開瀏覽器之真實 OpenCASCADE WASM 驗收測試）

檔案路徑：`src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts`  
執行指令：`npm run test:occt -- src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts`

### 驗收標準總覽

| 考題 | 幾何場景 | 必須通過的精確數學斷言 |
| :--- | :--- | :--- |
| **Q1** | 三種平面蝸線定律（均置於 `plane-front`，$z=0$）：<br>(A) 阿基米德 $r_0=10, p=4, N=3$ (`OUTWARD`, `CCW`)<br>(B) 對數 $r_0=5, k=0.15, N=2$ (`OUTWARD`, `CCW`)<br>(C) 圓漸開線 $r_0=10, N=1$ (`OUTWARD`, `CCW`)<br>(D) 手性對照：阿基米德 `CW` vs `CCW` | (A) `BRepGProp.LinearProperties` 弧長對比精確微積分閉式解 $L_{\text{arch}} = \frac{1}{2a}\left[r\sqrt{r^2+a^2}+a^2\operatorname{asinh}(r/a)\right]_{10}^{22} \approx 301.83\text{ mm}$，相對誤差 $< 5\times 10^{-4}$；<br>(B) 對數蝸線弧長對比 $L_{\text{log}} = \frac{\sqrt{1+k^2}}{k}(r_0 e^{4\pi k} - r_0) \approx 188.43\text{ mm}$，相對誤差 $< 5\times 10^{-4}$；<br>(C) 漸開線弧長對比 $L_{\text{inv}} = \frac{1}{2}r_0(2\pi)^2 = 20\pi^2 \approx 197.392\text{ mm}$，相對誤差 $< 5\times 10^{-4}$；<br>三者皆通過 `BRepCheck_Analyzer.IsValid_2()`、最大離面誤差 $\max |z| < 10^{-5}\text{ mm}$；<br>(D) `CCW` 與 `CW` 在 $1/4$ 圈處之 $y$ 座標符號相反。 |
| **Q2** | (A) 8 圈長阿基米德蝸線（$r_0=5, p=3, N=8$）多段連續組裝；<br>(B) 內向收斂穿越原點（`INWARD`, $r_0=10, p=4, N=3 \implies r_{\text{end}}=-2$）防呆檢驗 | (A) 邊數 `edgeCount >= 2`、通過 `BRepCheck_Analyzer.IsValid_2()`、相鄰兩段交接點距離 $< 10^{-5}\text{ mm}$ 且單位切向點積 $> 0.9999$、總弧長相對誤差 $< 5\times 10^{-4}$；<br>(B) 直接呼叫 `makeSpiral` 主動拋錯，置入 `DAGEngine` 時 `featureStatuses['sp-bad'] === 'FAILED'` 且 `featureErrors['sp-bad']` 非空。 |
| **Q3** | 2D 等寬封閉蝸線條帶 `makeSpiralStripFace`（$r_0=10, p=6, N=2.5, w=2\text{ mm}$）：<br>(A) 平頭 `FLAT`；(B) 圓頭 `ROUND`；(C) `MakePrism` 沿 $+Z$ 拉伸 $h=5\text{ mm}$；(D) 過寬自交 $w=6\text{ mm}$ | 依微分幾何精確面積定理（對稱偏移曲率項積分恆為 0）：<br>(A) 平頭面積 $A_{\text{flat}} = w \cdot L$（相對誤差 $< 2\times 10^{-3}$）；<br>(B) 圓頭面積 $A_{\text{round}} = w \cdot L + \pi(w/2)^2$（相對誤差 $< 2\times 10^{-3}$）；<br>(C) 拉伸實體通過 `BRepCheck_Analyzer.IsValid_1`，體積 $V = A_{\text{flat}} \cdot 5$（相對誤差 $< 2\times 10^{-3}$）；<br>(D) 條帶過寬主動拋錯。 |
| **Q4** | 完整 `DAGEngine` 管線整合：<br>基準方塊 `pad-base` + 3 圈平面蝸線 `sp-3t` ($r_0=10, p=6, N=3$) + 下游兩組無扭轉 `SWEEP`（A: 圓管 $r_c=1.2\text{ mm}$；B: 矩形扁彈簧 $1.5 \times 4.0\text{ mm}$；C: 徑向過寬 $6.5\text{ mm}$ 自交預檢） | (1) `SPIRAL` 輸出 `bodyKind === 'CURVE'`、`facePositions.length === 0`、`edgePositions.length > 0`，且不覆寫 `pad-base` 之 `tipFeatureId`；<br>(2) 圓管掃掠通過 `BRepCheck_Analyzer.IsValid_1`，體積對齊 Weyl 精確公式 $V = \pi r_c^2 L$（相對誤差 $< 5\times 10^{-3}$）；<br>(3) 矩形扁彈簧預設鎖定 `BINORMAL` (`SetMode_3`)，體積對齊 $1.5 \times 4.0 \times L$（相對誤差 $< 5\times 10^{-3}$）且網格包圍盒 $z \in [-2.0, +2.0] \pm 0.05\text{ mm}$（零扭轉鐵證）；<br>(4) 徑向寬度 $\ge p$ 主動拋出 `/自交/` 錯誤。 |
| **Q5** | 連續 10 輪 `SPIRAL` + `makeSpiralStripFace` + `DAGEngine` 蝸線掃掠重算與釋放壓測（`loadFreshOCCT`） | 第 3 輪預熱後至第 10 輪結束，`oc.HEAPU8.length` 成長量嚴格 `=== 0`，證明 `trackTransient` 與 1-based 容器無任何記憶體洩漏或 double-free。 |

### 完整考卷程式碼骨架（可直接落地執行）

```ts
/**
 * P0 Stage 2 數學考卷：平面蝸線幾何核心（Planar Spiral）、等寬條帶建面與無扭轉掃掠連動
 * File: FreeWebCad/src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts
 * 執行指令: npm run test:occt -- src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  makeSpiral,
  makeSpiralStripFace,
  type SpiralEvalContext,
} from '../cad/operations/makeSpiral';
import { makeSweep } from '../cad/operations/makeSweep';
import { tesselateShape } from '../cad/operations/tesselate';
import {
  SKETCH_PLANE_FRONT,
  crossVec,
  normalizeVec,
  type SketchPlaneDefinition,
} from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  FeatureNode,
  PadFeature,
  SketchFeature,
  SpiralCurveFeature,
  SweepFeature,
} from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Edge, TopoDS_Shape } from '../../types/occ';

/** 阿基米德蝸線精確解析弧長：L = (1 / 2a) * |[r*sqrt(r^2+a^2) + a^2*asinh(r/a)]_{r0}^{r1}| */
function exactArchimedeanArcLength(r0: number, pitch: number, revolutions: number, outward = true): number {
  const a = pitch / (2 * Math.PI);
  const r1 = outward ? r0 + pitch * revolutions : r0 - pitch * revolutions;
  const antideriv = (r: number) =>
    0.5 * (r * Math.hypot(r, a) + a * a * Math.asinh(r / a));
  return Math.abs(antideriv(r1) - antideriv(r0)) / a;
}

/** 對數蝸線精確解析弧長：L = (sqrt(1 + k^2) / k) * |r0 * exp(±k * 2πN) - r0| */
function exactLogarithmicArcLength(r0: number, k: number, revolutions: number, outward = true): number {
  const sign = outward ? 1 : -1;
  const r1 = r0 * Math.exp(sign * k * 2 * Math.PI * revolutions);
  return (Math.hypot(1, k) / k) * Math.abs(r1 - r0);
}

/** 圓漸開線精確解析弧長：L = 0.5 * r0 * (2πN)^2 */
function exactInvoluteArcLength(r0: number, revolutions: number): number {
  const theta = 2 * Math.PI * revolutions;
  return 0.5 * r0 * theta * theta;
}

function measureWireLength(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(shape, props, false, false);
  return props.Mass();
}

function measureSurfaceArea(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
  return Math.abs(props.Mass());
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

function makeFrontEvalCtx(oc: OpenCascadeInstance): SpiralEvalContext {
  return {
    oc,
    evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
      ['plane-front', SKETCH_PLANE_FRONT],
    ]),
    resolveShapeByFeatureId: () => undefined,
  };
}

/** 建立垂直於平面蝸線起點切線之截面草圖平面（原點位於 (r0, 0, 0)，yDir 嚴格平行 +Z 法向） */
function makeSpiralStartNormalPlane(r0: number, pitch: number): SketchPlaneDefinition {
  const a = pitch / (2 * Math.PI);
  const tangent = normalizeVec({ x: a, y: r0, z: 0 });
  const zAxis = { x: 0, y: 0, z: 1 };
  const xDir = normalizeVec(crossVec(zAxis, tangent));
  return {
    id: 'plane-spiral-start-normal',
    name: 'SpiralStartNormal',
    origin: { x: r0, y: 0, z: 0 },
    normal: tangent,
    xDir,
    yDir: zAxis,
  };
}

function makeCircleProfileSketch(id: string, plane: SketchPlaneDefinition, radius: number): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      c1: {
        id: 'c1',
        type: 'CIRCLE',
        isConstruction: false,
        center: { x: 0, y: 0 },
        radius,
      },
    },
    constraints: {},
  };
}

function makeRectProfileSketch(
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

describe('P0 Stage 2 數學考卷：平面蝸線幾何核心與無扭轉掃掠連動', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('Q1: 阿基米德、對數、圓漸開線之弧長精度 (<0.05%)、嚴格共面性 (<1e-5 mm) 與手性符號驗證', () => {
    const scope = new OCCTScope();
    try {
      const ctx = makeFrontEvalCtx(oc);

      // 1A. 阿基米德蝸線 (r0=10, p=4, N=3, OUTWARD, CCW)
      const archFeat: SpiralCurveFeature = {
        id: 'sp-arch',
        name: 'Archimedean-3T',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'ARCHIMEDEAN',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 10,
        pitch: 4,
        revolutions: 3,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };
      const archRes = makeSpiral(archFeat, ctx, scope);
      scope.track(archRes.wire);

      const archCheck = scope.track(new oc.BRepCheck_Analyzer(archRes.wire, true));
      expect(archCheck.IsValid_2()).toBe(true);

      const archExpected = exactArchimedeanArcLength(10, 4, 3, true);
      const archMeasured = measureWireLength(oc, archRes.wire, scope);
      expect(Math.abs(archMeasured - archExpected) / archExpected).toBeLessThan(5e-4);
      expect(Math.abs(archRes.arcLength - archMeasured)).toBeLessThan(1e-3);

      // 嚴格共面性：全取樣點皆位於 z = 0 平面
      const maxAbsZArch = Math.max(...archRes.samplePoints.map((p) => Math.abs(p.z)));
      expect(maxAbsZArch).toBeLessThan(1e-5);

      // 1B. 對數蝸線 (r0=5, k=0.15, N=2, OUTWARD, CCW)
      const logFeat: SpiralCurveFeature = {
        id: 'sp-log',
        name: 'Logarithmic-2T',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'LOGARITHMIC',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 5,
        pitch: 1,
        growthRate: 0.15,
        revolutions: 2,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };
      const logRes = makeSpiral(logFeat, ctx, scope);
      scope.track(logRes.wire);

      const logCheck = scope.track(new oc.BRepCheck_Analyzer(logRes.wire, true));
      expect(logCheck.IsValid_2()).toBe(true);

      const logExpected = exactLogarithmicArcLength(5, 0.15, 2, true);
      const logMeasured = measureWireLength(oc, logRes.wire, scope);
      expect(Math.abs(logMeasured - logExpected) / logExpected).toBeLessThan(5e-4);
      expect(Math.max(...logRes.samplePoints.map((p) => Math.abs(p.z)))).toBeLessThan(1e-5);

      // 1C. 圓漸開線 (r0=10, N=1, OUTWARD, CCW) — 檢驗 θ=0 奇異點不退化且弧長對齊 0.5*r0*(2π)^2
      const invFeat: SpiralCurveFeature = {
        id: 'sp-inv',
        name: 'Involute-1T',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'INVOLUTE',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 10,
        pitch: 1,
        revolutions: 1,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };
      const invRes = makeSpiral(invFeat, ctx, scope);
      scope.track(invRes.wire);

      const invCheck = scope.track(new oc.BRepCheck_Analyzer(invRes.wire, true));
      expect(invCheck.IsValid_2()).toBe(true);

      const invExpected = exactInvoluteArcLength(10, 1);
      const invMeasured = measureWireLength(oc, invRes.wire, scope);
      expect(Math.abs(invMeasured - invExpected) / invExpected).toBeLessThan(5e-4);
      expect(Math.max(...invRes.samplePoints.map((p) => Math.abs(p.z)))).toBeLessThan(1e-5);

      // 1D. CW vs CCW 手性對照：於前 1/4 圈位置，CCW (y > 0) 與 CW (y < 0) 必符號相反
      const cwFeat: SpiralCurveFeature = {
        ...archFeat,
        id: 'sp-arch-cw',
        handedness: 'CW',
      };
      const cwRes = makeSpiral(cwFeat, ctx, scope);
      scope.track(cwRes.wire);

      const qIdx = Math.max(1, Math.floor(archRes.samplePoints.length / 12));
      expect(archRes.samplePoints[qIdx].y * cwRes.samplePoints[qIdx].y).toBeLessThan(0);
    } finally {
      scope.dispose();
    }
  });

  it('Q2: (A) 8 圈長蝸線自動分段 C¹ 銜接；(B) INWARD 穿越原點主動拋錯並於 DAG 標記 FAILED', () => {
    const scope = new OCCTScope();
    try {
      const ctx = makeFrontEvalCtx(oc);

      // 2A. 8 圈阿基米德蝸線 (r0=5, p=3, N=8) -> 必自動切分 >= 2 段且相接處 C¹ 連續
      const longFeat: SpiralCurveFeature = {
        id: 'sp-long-8t',
        name: 'Archimedean-8T',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'ARCHIMEDEAN',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 5,
        pitch: 3,
        revolutions: 8,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };
      const longRes = makeSpiral(longFeat, ctx, scope);
      scope.track(longRes.wire);

      expect(longRes.edgeCount).toBeGreaterThanOrEqual(2);
      const longCheck = scope.track(new oc.BRepCheck_Analyzer(longRes.wire, true));
      expect(longCheck.IsValid_2()).toBe(true);

      const longExpected = exactArchimedeanArcLength(5, 3, 8, true);
      const longMeasured = measureWireLength(oc, longRes.wire, scope);
      expect(Math.abs(longMeasured - longExpected) / longExpected).toBeLessThan(5e-4);

      // 逐段檢查相鄰 Edge 之端點重合 (<1e-5 mm) 與切線同向 (dot > 0.9999)
      const edges: TopoDS_Edge[] = [];
      const exp = scope.track(
        new oc.TopExp_Explorer_2(
          longRes.wire,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (exp.More()) {
        const cur = scope.track(exp.Current());
        edges.push(scope.track(oc.TopoDS.Edge_1(cur)));
        exp.Next();
      }
      expect(edges.length).toBe(longRes.edgeCount);

      for (let i = 0; i + 1 < edges.length; i++) {
        const adA = scope.track(new oc.BRepAdaptor_Curve_2(edges[i]));
        const adB = scope.track(new oc.BRepAdaptor_Curve_2(edges[i + 1]));

        const pA = scope.track(new oc.gp_Pnt_1());
        const vA = scope.track(new oc.gp_Vec_1());
        adA.D1(adA.LastParameter(), pA, vA);

        const pB = scope.track(new oc.gp_Pnt_1());
        const vB = scope.track(new oc.gp_Vec_1());
        adB.D1(adB.FirstParameter(), pB, vB);

        const gap = Math.hypot(pA.X() - pB.X(), pA.Y() - pB.Y(), pA.Z() - pB.Z());
        expect(gap).toBeLessThan(1e-5);

        const tA = normalizeVec({ x: vA.X(), y: vA.Y(), z: vA.Z() });
        const tB = normalizeVec({ x: vB.X(), y: vB.Y(), z: vB.Z() });
        const dot = tA.x * tB.x + tA.y * tB.y + tA.z * tB.z;
        expect(dot).toBeGreaterThan(0.9999);
      }

      // 2B. INWARD 穿越原點 (r0=10, p=4, N=3 => r_end = -2 <= 0) 必須主動拋錯
      const invalidInward: SpiralCurveFeature = {
        id: 'sp-inward-bad',
        name: 'InvalidInward',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'ARCHIMEDEAN',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 10,
        pitch: 4,
        revolutions: 3,
        startAngleDeg: 0,
        direction: 'INWARD',
        handedness: 'CCW',
      };
      expect(() => makeSpiral(invalidInward, ctx, scope)).toThrow();

      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      engine.recomputeDocument(makeDoc('doc-bad-spiral', [invalidInward]), oc);
      const meta = engine.getLastRecomputeMetadata();
      expect(meta?.featureStatuses?.['sp-inward-bad']).toBe('FAILED');
      expect(meta?.featureErrors?.['sp-inward-bad']).toBeTruthy();

      engine.clearFingerprints();
      registry.clear();
    } finally {
      scope.dispose();
    }
  });

  it('Q3: 2D 等寬封閉蝸線條帶面積驗證（平頭 w*L、圓頭 w*L + π(w/2)²）、拉伸成體與過寬自交防呆', () => {
    const scope = new OCCTScope();
    try {
      const ctx = makeFrontEvalCtx(oc);
      const spiralFeat: SpiralCurveFeature = {
        id: 'sp-strip',
        name: 'StripSpiral',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'ARCHIMEDEAN',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 10,
        pitch: 6,
        revolutions: 2.5,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };

      const width = 2.0;
      const expectedLen = exactArchimedeanArcLength(10, 6, 2.5, true);

      // 3A. 平頭條帶：精確面積 A = w * L
      const flatRes = makeSpiralStripFace(spiralFeat, width, 'FLAT', ctx, scope);
      scope.track(flatRes.face);

      const flatCheck = scope.track(new oc.BRepCheck_Analyzer(flatRes.face, true));
      expect(flatCheck.IsValid_2()).toBe(true);

      const flatArea = measureSurfaceArea(oc, flatRes.face, scope);
      const expectedFlatArea = width * expectedLen;
      expect(Math.abs(flatArea - expectedFlatArea) / expectedFlatArea).toBeLessThan(2e-3);

      // 3B. 圓頭條帶：精確面積 A = w * L + π * (w / 2)^2
      const roundRes = makeSpiralStripFace(spiralFeat, width, 'ROUND', ctx, scope);
      scope.track(roundRes.face);

      const roundCheck = scope.track(new oc.BRepCheck_Analyzer(roundRes.face, true));
      expect(roundCheck.IsValid_2()).toBe(true);

      const roundArea = measureSurfaceArea(oc, roundRes.face, scope);
      const expectedRoundArea = width * expectedLen + Math.PI * (width / 2) ** 2;
      expect(Math.abs(roundArea - expectedRoundArea) / expectedRoundArea).toBeLessThan(2e-3);

      // 3C. 條帶 Face 直接沿 +Z 拉伸 h=5 mm 產出合法 3D 實體，體積 V = A_flat * 5
      const prismVec = scope.track(new oc.gp_Vec_4(0, 0, 5));
      const mkPrism = scope.track(new oc.BRepPrimAPI_MakePrism_1(flatRes.face, prismVec, false, true));
      const solid = scope.track(mkPrism.Shape());
      const solidCheck = scope.track(new oc.BRepCheck_Analyzer(solid, true));
      expect(solidCheck.IsValid_1(solid)).toBe(true);

      const solidVol = measureSolidVolume(oc, solid, scope);
      expect(Math.abs(solidVol - expectedFlatArea * 5) / (expectedFlatArea * 5)).toBeLessThan(2e-3);

      // 3D. 過寬條帶 (w = 6 >= pitch = 6) 必主動拋錯防止自交
      expect(() => makeSpiralStripFace(spiralFeat, 6.0, 'FLAT', ctx, scope)).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('Q4: DAGEngine CURVE 分流不污染 tipFeatureId + 圓管與矩形扁彈簧無扭轉掃掠（SetMode_3）與過寬自交預檢', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // 建立一個不接觸蝸線之遠端方塊，驗證 SPIRAL 絕不覆寫其 tipFeatureId
    const baseSk: SketchFeature = {
      id: 'sk-base',
      name: 'BaseSk',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: -80, y: -10 }, end: { x: -70, y: -10 } },
        l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: -70, y: -10 }, end: { x: -70, y: 10 } },
        l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: -70, y: 10 }, end: { x: -80, y: 10 } },
        l4: { id: 'l4', type: 'LINE', isConstruction: false, start: { x: -80, y: 10 }, end: { x: -80, y: -10 } },
      },
      constraints: {},
    };
    const basePad: PadFeature = {
      id: 'pad-base',
      name: 'BasePad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-base',
      depth: 5,
      isSymmetric: false,
      isReversed: false,
    };

    const spiral: SpiralCurveFeature = {
      id: 'sp-sweep-3t',
      name: 'PlanarSpiral-3T',
      type: 'SPIRAL',
      isVisible: true,
      isSuppressed: false,
      lawType: 'ARCHIMEDEAN',
      basePlaneOrFaceRef: 'plane-front',
      startRadius: 10,
      pitch: 6,
      revolutions: 3,
      startAngleDeg: 0,
      direction: 'OUTWARD',
      handedness: 'CCW',
    };

    // 4A. 僅有 PAD + SPIRAL 時，驗證 CURVE 輸出且 tipFeatureId 仍為 pad-base
    const docCurveOnly = makeDoc('doc-curve-only', [baseSk, basePad, spiral]);
    const curvePayloads = engine.recomputeDocument(docCurveOnly, oc);
    const curveMeta = engine.getLastRecomputeMetadata();
    expect(curveMeta?.featureErrors).toEqual({});
    expect(curveMeta?.tipFeatureId).toBe('pad-base');

    const spiralPayload = curvePayloads.find((p) => p.featureId === 'sp-sweep-3t');
    expect(spiralPayload).toBeDefined();
    expect(spiralPayload!.bodyKind).toBe('CURVE');
    expect(spiralPayload!.facePositions.length).toBe(0);
    expect(spiralPayload!.edgePositions.length).toBeGreaterThan(0);

    // 4B. 圓形截面掃掠 (r_c = 1.2 mm) -> 體積精準對齊 Weyl 管狀公式 V = π * r_c^2 * L
    const normalPlane = makeSpiralStartNormalPlane(10, 6);
    const circleSk = makeCircleProfileSketch('sk-circle', normalPlane, 1.2);
    const circleSweep: SweepFeature = {
      id: 'sw-circle',
      name: 'SpiralTube',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-circle',
      pathSpiralId: 'sp-sweep-3t',
      orientationMode: 'STANDARD', // 測試 makeSweep 對 SPIRAL 自動升級為 BINORMAL + 法向鎖定
      transitionMode: 'TRANSFORMED',
      mergeSolids: false,
    };

    const expectedLen = exactArchimedeanArcLength(10, 6, 3, true);
    const docCircle = makeDoc('doc-circle-sweep', [spiral, circleSk, circleSweep]);
    engine.clearFingerprints();
    registry.clear();
    engine.clearFeatureTools();

    const circlePayloads = engine.recomputeDocument(docCircle, oc);
    expect(engine.getLastRecomputeMetadata()?.featureErrors).toEqual({});
    expect(circlePayloads.some((p) => p.featureId === 'sw-circle' && p.bodyKind === 'SOLID')).toBe(true);

    const scope = new OCCTScope();
    try {
      const tubeShape = registry.get('sw-circle')!;
      expect(tubeShape).toBeDefined();
      const tubeCheck = scope.track(new oc.BRepCheck_Analyzer(tubeShape, true));
      expect(tubeCheck.IsValid_1(tubeShape)).toBe(true);

      const expectedTubeVol = Math.PI * 1.2 * 1.2 * expectedLen;
      const measuredTubeVol = measureSolidVolume(oc, tubeShape, scope);
      expect(Math.abs(measuredTubeVol - expectedTubeVol) / expectedTubeVol).toBeLessThan(5e-3);

      // 4C. 矩形扁彈簧截面 (1.5 mm 徑向寬 x 4.0 mm 法向高) -> 驗證零扭轉 (Z 邊界嚴格維持 [-2, +2])
      const rectSk = makeRectProfileSketch('sk-rect', normalPlane, 1.5, 4.0);
      const rectSweep: SweepFeature = {
        id: 'sw-rect',
        name: 'SpiralFlatSpring',
        type: 'SWEEP',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        profileSketchId: 'sk-rect',
        pathSpiralId: 'sp-sweep-3t',
        orientationMode: 'BINORMAL',
        transitionMode: 'TRANSFORMED',
        mergeSolids: false,
      };
      const docRect = makeDoc('doc-rect-sweep', [spiral, rectSk, rectSweep]);
      engine.clearFingerprints();
      registry.clear();
      engine.clearFeatureTools();

      engine.recomputeDocument(docRect, oc);
      expect(engine.getLastRecomputeMetadata()?.featureErrors).toEqual({});

      const springShape = registry.get('sw-rect')!;
      const springCheck = scope.track(new oc.BRepCheck_Analyzer(springShape, true));
      expect(springCheck.IsValid_1(springShape)).toBe(true);

      const expectedSpringVol = 1.5 * 4.0 * expectedLen;
      const measuredSpringVol = measureSolidVolume(oc, springShape, scope);
      expect(Math.abs(measuredSpringVol - expectedSpringVol) / expectedSpringVol).toBeLessThan(5e-3);

      const springMesh = tesselateShape(oc, springShape, 'sw-rect', 0.1, 0.4);
      expect(Math.abs(springMesh.boundingBox.min.z - -2.0)).toBeLessThan(0.05);
      expect(Math.abs(springMesh.boundingBox.max.z - 2.0)).toBeLessThan(0.05);

      // 4D. 截面徑向寬度 (6.5 mm >= pitch 6.0 mm) 必主動拋出含「自交」之錯誤
      const wideSk = makeRectProfileSketch('sk-wide', normalPlane, 6.5, 2.0);
      const wideSweep: SweepFeature = {
        ...rectSweep,
        id: 'sw-wide-fail',
        profileSketchId: 'sk-wide',
      };
      expect(() =>
        makeSweep(
          oc,
          {
            sweep: wideSweep,
            allFeatures: [spiral, wideSk, wideSweep],
            evaluatedSketchPlanes: new Map([['sk-wide', normalPlane]]),
            evaluatedDatumPlanes: new Map([['plane-front', SKETCH_PLANE_FRONT]]),
            resolveShapeByFeatureId: (id) => registry.get(id),
          },
          scope
        )
      ).toThrow(/自交/);
    } finally {
      scope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }
  });

  it('Q5: 連續 10 輪平面蝸線、條帶建面與掃掠重算零洩漏冒煙壓測（HEAPU8.length 成長 === 0）', async () => {
    const freshOc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const spiral: SpiralCurveFeature = {
      id: 'sp-leak',
      name: 'SpiralLeak',
      type: 'SPIRAL',
      isVisible: true,
      isSuppressed: false,
      lawType: 'ARCHIMEDEAN',
      basePlaneOrFaceRef: 'plane-front',
      startRadius: 10,
      pitch: 6,
      revolutions: 2,
      startAngleDeg: 0,
      direction: 'OUTWARD',
      handedness: 'CCW',
    };
    const normalPlane = makeSpiralStartNormalPlane(10, 6);
    const circleSk = makeCircleProfileSketch('sk-leak', normalPlane, 1.0);
    const sweepFeat: SweepFeature = {
      id: 'sw-leak',
      name: 'SpiralSweepLeak',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-leak',
      pathSpiralId: 'sp-leak',
      orientationMode: 'BINORMAL',
      transitionMode: 'TRANSFORMED',
    };
    const doc = makeDoc('doc-spiral-leak', [spiral, circleSk, sweepFeat]);
    const ctx = makeFrontEvalCtx(freshOc);

    const getHeapLen = () => {
      const mem = (freshOc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      return mem ? mem.length : 0;
    };

    let heapAfterWarmup = 0;
    for (let i = 0; i < 10; i++) {
      engine.clearFingerprints();
      const payloads = engine.recomputeDocument(doc, freshOc);
      expect(payloads.length).toBeGreaterThanOrEqual(2);

      const stripScope = new OCCTScope();
      try {
        const strip = makeSpiralStripFace(spiral, 1.5, 'FLAT', ctx, stripScope);
        stripScope.track(strip.face);
        expect(strip.area).toBeGreaterThan(100);
      } finally {
        stripScope.dispose();
      }

      registry.clear();
      engine.clearFeatureTools();

      if (i === 2) {
        heapAfterWarmup = getHeapLen();
      }
    }

    const heapFinal = getHeapLen();
    expect(heapFinal - heapAfterWarmup).toBe(0);
  }, 120000);
});
```
