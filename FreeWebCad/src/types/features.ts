import type { TopoSubShapeRef } from './tnp';
import type {
  SketchEntity,
  SketchConstraint,
  SketchPlaneDefinition,
  SketchTextGroup,
  SelectedContours,
} from './sketch';
import type { BoundingBox3D, Placement, Vector3D } from './math';

export type FeatureType =
  | 'DATUM_PLANE' // 基準面
  | 'DATUM_LINE' // 基準軸
  | 'DATUM_POINT' // 基準點
  | 'COORDINATE_SYSTEM' // 局部座標系
  | 'HELIX' // 3D 螺旋曲線
  | 'SPIRAL' // 2D 平面蝸線曲線
  | 'PROJECTED_CURVE' // 3D 空間投影曲線
  | 'SKETCH' // 2D 草圖
  | 'PAD' // 伸長填料
  | 'POCKET' // 伸長除料
  | 'HOLE' // 工程標準異型孔 / 螺紋孔
  | 'REVOLVE' // 旋轉填料
  | 'GROOVE' // 旋轉除料
  | 'SWEEP' // 路徑掃掠填料 / 除料 (AdditivePipe / SubtractivePipe)
  | 'LOFT' // 多截面放樣填料 / 除料 (AdditiveLoft / SubtractiveLoft)
  | 'FILLET' // 圓角
  | 'CHAMFER' // 倒角
  | 'THICK_SOLID' // 薄殼 (Shell)
  | 'DRAFT' // 獨立拔模斜度 (Draft)
  | 'RIB' // 加強肋 (Rib)
  | 'BOOLEAN' // 多實體布林組合 (Fuse / Cut / Common)
  | 'SPLIT_BODY' // 實體分割 / 切片分離 / 布林碎片 (Split / Slice Apart / Boolean Fragments)
  | 'EMBOSS_WRAP' // 曲面包覆與浮雕 / 凹雕 / 蝕刻分面 (Emboss / Deboss / Scribe Wrap)
  | 'LINEAR_PATTERN' // 線性陣列
  | 'CIRCULAR_PATTERN' // 環狀陣列
  | 'MIRRORED' // 鏡射
  | 'MOVE_BODY' // 移動/複製實體 (3D 剛體變換)
  | 'IMPORTED_SOLID' // 外部匯入實體 (STEP / BREP / FCStd)
  | 'SURFACE_EXTRUDE' // 開放/封閉輪廓拉伸曲面
  | 'SURFACE_REVOLVE' // 開放/封閉輪廓旋轉曲面
  | 'SURFACE_SWEEP' // 掃出曲面 (Swept Surface)
  | 'SURFACE_LOFT' // 放樣曲面 (Lofted Surface)
  | 'SURFACE_BOUNDARY' // 統一邊界曲面 (Boundary Surface)
  | 'SURFACE_FILL' // 邊界約束填充曲面 (Filling)
  | 'SURFACE_GEOMFILL' // Coons / 網格邊界曲面 (GeomFill)
  | 'SURFACE_OFFSET' // 偏移 / 複製曲面 (Offset / Copy Surface)
  | 'SURFACE_EXTEND' // 延伸曲面 (Extend Surface)
  | 'SURFACE_TRIM' // 修剪曲面 (Trim Surface)
  | 'SURFACE_SEW' // 縫合曲面 / 轉成實體 (Sew / Knit Surfaces)
  | 'SURFACE_THICKEN' // 曲面加厚成實體 (Thicken Surface)
  | 'CUT_WITH_SURFACE' // 使用曲面切除實體 (Cut with Surface)
  | 'REPLACE_FACE'; // 替換面 (Replace Face)

export interface BaseFeatureNode {
  id: string;
  name: string;
  type: FeatureType;
  isVisible: boolean;
  isSuppressed: boolean; // 是否被抑制
  parentFeatureId?: string; // DAG 上游依賴節點
}

export type DatumPlaneReferenceMode = 'OFFSET' | 'ANGLE' | 'MIDPLANE';

export interface DatumPlaneFeature extends BaseFeatureNode {
  type: 'DATUM_PLANE';
  placement: Placement;
  referenceMode?: DatumPlaneReferenceMode; // 預設 'OFFSET'
  referenceFace?: TopoSubShapeRef;
  referencePlaneId?: string;
  referenceEdge?: TopoSubShapeRef; // 供 ANGLE 模式指定旋轉軸
  referenceFace2?: TopoSubShapeRef; // 供 MIDPLANE 模式指定第二面
  referencePlaneId2?: string;
  offsetDistance: number; // 平移距離 (mm)
  angle?: number; // 旋轉夾角 (deg)
  isReversed?: boolean; // 方向反轉
}

export type DatumPointRef = string | TopoSubShapeRef | Vector3D;

export type DatumLineMode =
  | 'TWO_POINTS'
  | 'TWO_PLANES'
  | 'CYLINDER_AXIS'
  | 'POINT_NORMAL'
  | 'EDGE';

export interface DatumLineFeature extends BaseFeatureNode {
  type: 'DATUM_LINE';
  mode: DatumLineMode;
  pointRef1?: DatumPointRef; // 頂點、DatumPoint ID、'origin' 或世界座標
  pointRef2?: DatumPointRef;
  planeRef1?: string | TopoSubShapeRef; // 基準面 ID 或平坦面 TopoSubShapeRef
  planeRef2?: string | TopoSubShapeRef;
  targetRef?: TopoSubShapeRef; // 圓柱/圓錐面或直線邊線 TopoSubShapeRef
  normalRef?: string | TopoSubShapeRef; // POINT_NORMAL 模式之法向/方向參考
  isReversed?: boolean;
  origin: Vector3D; // 計算結果：軸線上起點
  direction: Vector3D; // 計算結果：正規化方向向量
  displayLength?: number; // 視埠顯示長度 (mm)
}

export type DatumPointMode =
  | 'COORDINATES'
  | 'CENTER_OF_MASS'
  | 'ON_CURVE_RATIO'
  | 'THREE_PLANES'
  | 'MIDPOINT';

export interface DatumPointFeature extends BaseFeatureNode {
  type: 'DATUM_POINT';
  mode: DatumPointMode;
  coordinates?: Vector3D; // 絕對或相對基準座標系偏移
  baseCoordSystemId?: string; // COORDINATES 模式可選局部座標系 ID
  targetRef?: TopoSubShapeRef; // 面心、圓心、弧心或邊線
  datumLineId?: string; // ON_CURVE_RATIO 沿基準軸取點
  pointRef1?: DatumPointRef; // MIDPOINT 兩點之中點
  pointRef2?: DatumPointRef;
  ratio?: number; // 沿邊線/基準軸比例 t in [0, 1]
  planeRefs?: Array<string | TopoSubShapeRef>; // 三平面交點
  position: Vector3D; // 計算結果：3D 世界座標
}

export type CoordinateSystemMode = 'ORIGIN_AXES' | 'OFFSET_EULER';

export interface CoordinateSystemFeature extends BaseFeatureNode {
  type: 'COORDINATE_SYSTEM';
  mode: CoordinateSystemMode;
  originRef?: DatumPointRef; // 原點參照 (DatumPoint ID、頂點、世界座標)
  xAxisRef?: string | TopoSubShapeRef; // X 軸向參考 (DatumLine ID、CS:X/Y/Z、邊線、法向)
  zAxisRef?: string | TopoSubShapeRef; // Z 軸向參考
  baseCoordSystemId?: string; // OFFSET_EULER 相對基準座標系 ID
  offsetX?: number;
  offsetY?: number;
  offsetZ?: number;
  rotX?: number; // 尤拉角 (deg)
  rotY?: number;
  rotZ?: number;
  placement: Placement; // 計算結果：正交基底原點與四元數姿態
  xDir?: Vector3D; // 計算結果：局部 +X 單位方向
  yDir?: Vector3D; // 計算結果：局部 +Y 單位方向
  zDir?: Vector3D; // 計算結果：局部 +Z 單位方向
}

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

export type SpiralLawType = 'ARCHIMEDEAN' | 'LOGARITHMIC' | 'INVOLUTE';
export type SpiralDirection = 'OUTWARD' | 'INWARD';
export type SpiralHandedness = 'CCW' | 'CW';

export interface SpiralCurveFeature extends BaseFeatureNode {
  type: 'SPIRAL';
  lawType: SpiralLawType;
  basePlaneOrFaceRef: string | TopoSubShapeRef; // 起點所屬基準面 ID（如 'plane-front' / 'plane-top' / DatumPlane ID）或實體平坦面
  centerOffset?: { u: number; v: number }; // 於基準面局部 (xDir, yDir) 內之圓心偏移 (mm)
  startRadius: number; // 起始半徑 r0 (mm，漸開線代表基圓半徑，須 >= 1e-3)
  pitch: number; // 阿基米德每圈間距 p (mm/rev，ARCHIMEDEAN 必填 > 0)
  growthRate?: number; // 對數蝸線增長因子 k，r(θ) = r0 * exp(±k * θ)（LOGARITHMIC 必填 > 0）
  revolutions: number; // 總圈數 N（支援小數，須 > 1e-4）
  startAngleDeg: number; // 起始角 φ0 (deg，預設 0°)
  direction: SpiralDirection; // 'OUTWARD' (向外展開) | 'INWARD' (向內收斂)
  handedness: SpiralHandedness; // 'CCW' (逆時針) | 'CW' (順時針)
  isReversed?: boolean; // 翻轉基準面法向 (+N -> -N，同時重算右手系 yDir)
}

export type ProjectedCurveMode =
  | 'SKETCH_ON_FACE' // 模式 A：草圖/邊線沿固定方向平行投影至曲面或基準面
  | 'SKETCH_ON_SKETCH' // 模式 B：雙草圖沿各自法向拉伸曲面交線（3D 空間合成曲線）
  | 'NORMAL_TO_FACE' // 模式 C：3D/2D 曲線逐點沿目標曲面法向最短距離正交投影（支援接縫與孔洞自動分段）
  | 'CONICAL_TO_FACE'; // 模式 D：由點光源/頂點發射錐形透視投影至目標曲面

export type ProjectionResultFilter =
  | 'CLOSEST_TO_SOURCE' // 僅保留距離來源曲線幾何中心最近之穿透分支（預設值）
  | 'FIRST_HIT_ALONG_DIR' // 僅保留沿投影方向 +D 首次命中之最近分支
  | 'BOTH_DIRECTIONS_ALL'; // 保留正反雙向所有穿透交線分支（多線輸出為 TopoDS_Compound）

export interface ProjectedCurveFeature extends BaseFeatureNode {
  type: 'PROJECTED_CURVE';
  mode: ProjectedCurveMode;
  // 來源曲線（擇一或組合，支援單一草圖、3D 基準曲線或實體邊線 TNP 參照）
  sourceSketchId?: string;
  sourceCurveFeatureId?: string;
  sourceEdgeRefs?: TopoSubShapeRef[];
  // 模式 B (SKETCH_ON_SKETCH) 第二草圖
  secondarySketchId?: string;
  primaryExtrudeDirectionRef?: string | TopoSubShapeRef;
  secondaryExtrudeDirectionRef?: string | TopoSubShapeRef;
  // 模式 A / C / D 目標曲面或基準面
  targetFaces?: TopoSubShapeRef[];
  targetPlaneId?: string;
  // 模式 A 平行投影方向控制
  directionRef?: string | TopoSubShapeRef;
  customDirection?: Vector3D;
  reverseDirection?: boolean;
  bidirectional?: boolean;
  resultFilter?: ProjectionResultFilter;
  // 模式 D 錐形透視投影頂點
  apexPointRef?: string | TopoSubShapeRef;
  apexPoint?: Vector3D;
  // 模式 C 法向投影精度與分段參數
  approximationTolerance?: number;
  sampleDensity?: number;
  splitAtDiscontinuity?: boolean;
}

export interface SketchFeature extends BaseFeatureNode {
  type: 'SKETCH';
  supportPlaneId: string; // 'plane-front' | 'plane-top' | 'plane-right' | DatumPlane ID | Face Ref Key
  plane: SketchPlaneDefinition; // 供 CAD Worker (DAGEngine / makeWireFace / makePrism) 直接消費之空間平面定義
  supportFaceRef?: TopoSubShapeRef; // 若建立於 3D 實體平面上，記錄其 0-based localIndex 參照供下游參數化更新
  attachmentOffset?: number; // 沿平面有效法向平移之偏移距離 (mm，預設 0)
  isPlaneReversed?: boolean; // 是否反轉平面法向 N -> -N 與局部軸 U -> -U (維持右手系，預設 false)
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  textGroups?: SketchTextGroup[]; // 非破壞性參數化草圖向量文字群組
}

export type ExtrudeEndCondition =
  | 'BLIND'
  | 'MID_PLANE'
  | 'THROUGH_ALL'
  | 'UP_TO_SURFACE'
  | 'OFFSET_FROM_SURFACE';

export type SurfaceOffsetTerminationMode = 'NORMAL' | 'TRANSLATE';

/** 多實體特徵影響範圍模式 */
export type FeatureScopeMode = 'ALL_BODIES' | 'AUTO_SELECTED' | 'SELECTED_BODIES';

/**
 * 通用特徵影響範圍設定（混入 PadFeature / PocketFeature）
 * 向後相容預設值：
 * - 增料特徵（PAD, mergeSolids !== false）未指定時預設 'AUTO_SELECTED'
 * - 除料特徵（POCKET）未指定時預設 'ALL_BODIES'
 */
export interface FeatureScopeConfig {
  scopeMode?: FeatureScopeMode;
  /** 指定作用目標之持久化實體鍵清單，例如 ['pad_a'] 或 ['pad_a#0'] */
  targetSolidKeys?: string[];
}

/** 供外部查詢、目錄呈現與單體匯出使用之純資料實體指紋項目（不含 WASM 指標） */
export interface SolidCatalogEntry {
  /** 持久化實體鍵，例如 "pad_1"、"pad_1#0" */
  solidKey: string;
  /** 誕生或最後改寫該實體之特徵 ID */
  sourceFeatureId: string;
  name: string;
  volume: number;
  centroid: Vector3D;
  boundingBox: BoundingBox3D;
}

export interface PadFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'PAD';
  sketchId: string;
  depth: number;
  depth2?: number; // 雙向伸長
  isSymmetric: boolean; // 對稱伸長
  isReversed: boolean; // 反向
  draftAngle?: number; // 拔模角
  mergeSolids?: boolean; // 合併結果 (預設 true)
  selectedContourIds?: string[]; // 共用草圖指定要拉伸的閉合區域 ID 清單
  selectedContours?: SelectedContours; // 共用草圖選取輪廓元資料 (含 interiorPoint 拓撲追蹤後備)
  endCondition?: ExtrudeEndCondition; // 結束條件 (預設依 isSymmetric 推斷)
  targetSurfaceRef?: TopoSubShapeRef; // 成形目標實體表面 / 曲面面
  targetSurfaceFeatureId?: string; // 成形目標自由曲面特徵或基準面 ID
  surfaceOffset?: number; // 離目標面平移 / 等距距離 (mm)
  surfaceOffsetMode?: SurfaceOffsetTerminationMode; // NORMAL(法向等距) | TRANSLATE(沿伸長方向平移)
  reverseSurfaceOffset?: boolean; // 反轉偏移 / 平移方向
  autoExtendSurface?: boolean; // 自動延伸曲面確保完整截斷 (預設 true)
}

export interface PocketFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'POCKET';
  sketchId: string;
  depth: number;
  isThroughAll: boolean; // 完全貫穿
  isSymmetric?: boolean; // 兩側對稱
  isReversed: boolean;
  draftAngle?: number; // 側面拔模角 (-60° ~ +60°，選填)
  selectedContourIds?: string[]; // 共用草圖指定要除料的閉合區域 ID 清單
  selectedContours?: SelectedContours; // 共用草圖選取輪廓元資料 (含 interiorPoint 拓撲追蹤後備)
  endCondition?: ExtrudeEndCondition; // 結束條件 (預設依 isThroughAll/isSymmetric 推斷)
  targetSurfaceRef?: TopoSubShapeRef; // 成形目標實體表面 / 曲面面
  targetSurfaceFeatureId?: string; // 成形目標自由曲面特徵或基準面 ID
  surfaceOffset?: number; // 離目標面平移 / 等距距離 (mm)
  surfaceOffsetMode?: SurfaceOffsetTerminationMode; // NORMAL(法向等距) | TRANSLATE(沿伸長方向平移)
  reverseSurfaceOffset?: boolean; // 反轉偏移 / 平移方向
  autoExtendSurface?: boolean; // 自動延伸曲面確保完整截斷 (預設 true)
}

export interface RevolveFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'REVOLVE';
  sketchId: string;
  axisRef: string; // 旋轉軸 (草圖線條 ID 或 基準軸)
  angle: number; // 旋轉角度 (預設 360 度)
  isReversed: boolean;
  mergeSolids?: boolean; // 合併結果 (預設 true)
  selectedContourIds?: string[]; // 共用草圖指定要旋轉的閉合區域 ID 清單
  selectedContours?: SelectedContours; // 共用草圖選取輪廓元資料 (含 interiorPoint 拓撲追蹤後備)
}

export interface GrooveFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'GROOVE';
  sketchId: string;
  axisRef: string; // 旋轉軸 (草圖線條 ID 或 基準軸)
  angle: number; // 旋轉切除角度 (預設 360 度)
  isReversed: boolean;
  selectedContourIds?: string[]; // 共用草圖指定要旋轉除料的閉合區域 ID 清單
  selectedContours?: SelectedContours; // 共用草圖選取輪廓元資料 (含 interiorPoint 拓撲追蹤後備)
}

export type SweepOperation = 'ADD' | 'SUBTRACT';
export type SweepOrientationMode =
  | 'STANDARD'
  | 'FRENET'
  | 'FIXED'
  | 'BINORMAL'
  | 'AUXILIARY_SPINE';
export type SweepTransitionMode = 'TRANSFORMED' | 'RIGHT_CORNER' | 'ROUND_CORNER';

export interface SweepFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'SWEEP';
  operation: SweepOperation; // 'ADD' (AdditivePipe) | 'SUBTRACT' (SubtractivePipe)
  profileSketchId: string; // 截面輪廓草圖 ID（支援單迴路與內孔同心雙迴路）
  pathSketchId?: string; // 2D 掃掠路徑草圖 ID（直線/圓弧/橢圓/拋物線/B-Spline 混合連續路徑）
  pathEdgeRefs?: TopoSubShapeRef[]; // 3D 實體表面單條或多條連續邊線參照（經 TNP 解析）
  pathHelixId?: string; // 3D 螺旋曲線特徵 ID (HELIX)
  pathSpiralId?: string; // 2D 平面蝸線特徵 ID (SPIRAL)
  pathCurveFeatureId?: string; // 通用 3D 參考曲線特徵 ID（PROJECTED_CURVE 等）
  auxiliarySpineFeatureId?: string; // 輔助脊線特徵 ID（如指定螺旋中心軸）
  orientationMode: SweepOrientationMode; // 預設 'STANDARD'（螺旋路徑時預設 'AUXILIARY_SPINE'）
  binormalVector?: Vector3D; // orientationMode === 'BINORMAL' 時指定之常數副法線向量
  transitionMode: SweepTransitionMode; // 預設 'TRANSFORMED'
  mergeSolids?: boolean; // 增料時是否與主實體合併（預設 true）
}

export type LoftOperation = 'ADD' | 'SUBTRACT';

export type LoftTangencyType =
  | 'NONE'
  | 'NORMAL_TO_PROFILE'
  | 'DIRECTION_VECTOR'
  | 'TANGENT_TO_FACE'
  | 'CURVATURE_TO_FACE';

export interface LoftEndConstraint {
  type: LoftTangencyType;
  weight: number; // 安全夾限於 [0.6, 2.5]，預設 1.0
  directionVector?: Vector3D; // DIRECTION_VECTOR 模式使用
  directionRef?: string | TopoSubShapeRef;
  supportFaceRefs?: TopoSubShapeRef[]; // TANGENT_TO_FACE / CURVATURE_TO_FACE 對應鄰接支撐面
  isReversed?: boolean;
}

export interface LoftGuideCurveRef {
  id: string;
  refType: 'SKETCH' | 'EDGES' | 'HELIX';
  sketchId?: string; // 2D 導引草圖 ID
  edgeRefs?: TopoSubShapeRef[]; // 3D 拓撲邊線鏈（支援 TNP 修復）
  helixId?: string; // 3D 螺旋特徵 ID (HELIX)
  influenceType?: 'GLOBAL' | 'NEXT_GUIDE';
}

export interface LoftSectionRef {
  refType: 'SKETCH' | 'DATUM_POINT';
  refId: string;
  outerWireIndex?: number;
}

export interface LoftFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'LOFT';
  operation: LoftOperation; // 'ADD' (AdditiveLoft) | 'SUBTRACT' (SubtractiveLoft)
  sections: LoftSectionRef[]; // 有序截面清單，至少 2 個截面，支援首尾端點 DATUM_POINT 收斂成尖錐
  isSolid: boolean; // 預設 true 生成封閉實體
  isRuled: boolean; // false 為 C2 平滑曲面過渡；true 為截面間直線段直紋放樣
  isClosed: boolean; // 預設 false；設為 true 時將末截面回連首截面形成閉環環體
  useSmoothing?: boolean; // 是否啟用參數化平滑 SetSmoothing(true)
  mergeSolids?: boolean; // 增料時是否與既有實體聯集，預設 true
  guideCurves?: LoftGuideCurveRef[]; // 1..K 條任意 3D 導引線（穿刺檢核 <= 1e-3 mm）
  centerlineRef?: LoftGuideCurveRef; // 選配中心脊線（搭配 1 條 guideCurve 走 MakePipeShell 雙軌快速路徑）
  startConstraint?: LoftEndConstraint; // 起始截面首端相切約束
  endConstraint?: LoftEndConstraint; // 結束截面尾端相切約束
  stationDensity?: number; // TS 合成相容截面站數，預設 9（預覽模式自動降為 5）
  seamlessClosed?: boolean; // isClosed === true 時啟用週期三次插值＋雙半環縫合消除 C0 折痕
}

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

export type SetbackPatchContinuity = 'G1' | 'G2';

export interface SetbackEdgeDistance {
  edgeRef: TopoSubShapeRef; // 匯聚於該頂點的邊參照 (subType: 'EDGE')
  setbackDistance: number; // 沿該邊自頂點退縮之弧長距離 d_i (mm)
}

export interface SetbackVertexSpec {
  vertexRef: TopoSubShapeRef; // 縮進目標頂點參照 (subType: 'VERTEX')
  edgeDistances: SetbackEdgeDistance[];
  continuity?: SetbackPatchContinuity; // 預設 'G1'；高品質外觀面可選 'G2'
  shoulderRatio?: number; // 橋接線 Bézier 肩比 k，預設 0.65（建議區間 0.60–0.67）
  allowQuadFallback?: boolean; // 2N 邊 MakeFilling 失敗時是否自動降級 2N 四邊形細分，預設 true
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

/**
 * F01 解鎖旗標：在 F01（同邊真變半徑＋退縮接角）驗收通過前維持 false。
 * 為 false 時，UI 與 Worker 皆明確停用並阻擋「同邊真變半徑＋Setback 退縮接角」組合，
 * 但載入舊檔時 100% 保留原始參數，嚴禁無聲降級為固定半徑。
 */
export const VARIABLE_SETBACK_UNLOCKED = true as const;

/** 明確區分「各邊固定常數半徑」與「同邊沿線真變半徑」 */
export type FilletRadiusProfileKind = 'PER_EDGE_CONSTANT' | 'ALONG_EDGE_VARIABLE';

export type FilletGuardErrorCode =
  | 'UNSUPPORTED_VARIABLE_RADIUS_WITH_SETBACK'
  | 'INVALID_NON_POSITIVE_VALUE'
  | 'INVALID_CONTROL_POINT_STATIONS'
  | 'SETBACK_OVERLAP_OR_DUPLICATE';

export interface FilletSpecGuardResult {
  valid: boolean;
  code?: FilletGuardErrorCode;
  message?: string;
}

export interface FilletSpecGuardInput {
  mode?: FilletMode;
  radius?: number;
  variableSpecs?: VariableFilletEdgeSpec[];
  setbackVertices?: SetbackVertexSpec[];
  /** 可選：已知邊長對照表（key 可為 edgeRef.persistentId 或 `${sourceFeatureId}:${localIndex}`） */
  edgeLengths?: Record<string, number> | ReadonlyMap<string, number>;
  /** 可選：覆寫 F01 解鎖狀態（未指定時預設讀取 VARIABLE_SETBACK_UNLOCKED） */
  variableSetbackUnlocked?: boolean;
}

export interface ChamferFeature extends BaseFeatureNode {
  type: 'CHAMFER';
  distance: number;
  distance2?: number;
  targetEdges: TopoSubShapeRef[];
  refFaceSubShapeRef?: TopoSubShapeRef;
}

export interface ThickSolidFaceOverride {
  id: string;
  thickness: number; // 特殊面目標壁厚 (mm，> 0)
  faces: TopoSubShapeRef[]; // 套用此特殊壁厚之表面清單
}

export interface ThickSolidFeature extends BaseFeatureNode {
  type: 'THICK_SOLID';
  thickness: number;
  openingFaces: TopoSubShapeRef[]; // 移除並形成開口的表面
  isOutward?: boolean; // 是否向外增厚（預設 false 為向內掏空）
  faceThicknessOverrides?: ThickSolidFaceOverride[]; // 特殊面厚度覆寫清單 (Multi-Thickness Shell)
}

export type DraftMode = 'NEUTRAL_PLANE' | 'PARTING_LINE' | 'STEP_DRAFT';
export type DraftBothSidesMode = 'SINGLE_SIDE' | 'SYMMETRIC' | 'ASYMMETRIC';
export type StepDraftTransition = 'TAPERED_STEP' | 'PERPENDICULAR_STEP';

export interface DraftFeature extends BaseFeatureNode {
  type: 'DRAFT';
  targetFaces: TopoSubShapeRef[]; // 選定要施加拔模斜度的側面陣列 (經 TNP 解析)
  neutralPlaneRef: string | TopoSubShapeRef; // 中性平面：該面與拔模面交線尺寸保持固定
  pullDirectionRef?: string | TopoSubShapeRef; // 脫模拉拔方向；未指定時自動沿中性平面法向
  angle: number; // 拔模角度 deg，合法範圍 0.1° ~ 45°
  isReversed?: boolean; // 反轉拔模角度或拉拔方向
  draftMode?: DraftMode; // 預設 'NEUTRAL_PLANE'
  partingEdges?: TopoSubShapeRef[]; // 選取之 3D 實線或圓弧邊線構成的分模迴路
  partingSketchId?: string; // 2D 草圖分模線（沿 pullDirection 投影分割側壁面）
  allowFaceSplit?: boolean; // 允許沿分模線自動分割側壁面，預設 true
  bothSidesMode?: DraftBothSidesMode; // 單側、雙向對稱同角、雙向非對稱獨立角度
  angle2?: number; // 第二側獨立拔模角 (deg)
  reversePull?: boolean; // 整體翻轉拉模上下判定
  stepTransition?: StepDraftTransition; // 階梯分模台階過渡型態（預設 'TAPERED_STEP'）
}

export type RibThicknessMode = 'FIRST_SIDE' | 'BOTH_SIDES' | 'SECOND_SIDE';
export type RibExtrudeMode = 'PARALLEL_TO_SKETCH' | 'NORMAL_TO_SKETCH';

export interface RibFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'RIB';
  sketchId: string; // 允許開放線段、折線、圓弧或 B-Spline 單線骨架草圖，亦相容封閉輪廓
  thickness: number; // 肋板厚度 (mm)
  thicknessMode: RibThicknessMode; // 單側加厚 / 對稱兩側加厚
  extrudeMode: RibExtrudeMode; // 平行於草圖平面延伸貼合至實體 / 垂直於草圖平面延伸至下一實體
  draftAngle?: number; // 選填肋板側面拔模角 (deg)
  isReversed?: boolean; // 反轉指向實體之延伸方向
}

export type BooleanOperationType = 'FUSE' | 'CUT' | 'COMMON';

export interface BooleanFeature extends BaseFeatureNode {
  type: 'BOOLEAN';
  operation: BooleanOperationType; // 聯集合併 / 差集挖除 / 交集保留重疊
  targetBodyFeatureId?: string; // 基底主體特徵 ID，預設自動追蹤當前累積實體或複合體內首個 Solid
  toolBodyFeatureIds: string[]; // 一個或多個獨立特徵/本體 ID
  simplifyResult?: boolean; // 預設 true，執行 SimplifyResult 與 unifySameDomain
}

export type SplitBodyMode = 'SPLIT' | 'SLICE_APART' | 'BOOLEAN_FRAGMENTS';

export type SplitBodyToolType = 'DATUM_PLANE' | 'SKETCH' | 'SURFACE' | 'FACE';

export interface SplitBodyToolRef {
  id: string;
  toolType: SplitBodyToolType;
  featureId: string;
  subShapeRef?: TopoSubShapeRef;
}

export interface SplitBodyChunkMetadata {
  index: number;
  volume: number;
  centroid: Vector3D;
  boundingBox: {
    min: Vector3D;
    max: Vector3D;
  };
  colorHex: string;
}

export interface SplitBodyFeature extends BaseFeatureNode {
  type: 'SPLIT_BODY';
  mode: SplitBodyMode;
  targetSolidFeatureIds?: string[];
  tools: SplitBodyToolRef[];
  keptBodyIndices?: number[];
  consumeCuttingSurfaces?: boolean;
  autoExtendTools?: boolean;
  mergeCoincidentInterfaces?: boolean;
  resultBodyCount?: number;
  chunkMetadata?: SplitBodyChunkMetadata[];
}

export type WrapType = 'ANALYTICAL_SPLINE' | 'SIMPLE_PROJECTION';
export type WrapMethod = 'EMBOSS' | 'DEBOSS' | 'SCRIBE';

export interface EmbossWrapFeature extends BaseFeatureNode {
  type: 'EMBOSS_WRAP';
  sourceSketchId: string; // 來源 2D 草圖 (含幾何輪廓與文字輪廓)
  targetSolidFeatureId?: string; // 目標實體（或自由曲面本體）
  targetFaces: TopoSubShapeRef[]; // 被包覆貼合的一個或多個圓柱/圓錐/自由曲面
  wrapType: WrapType; // Analytical 等弧長展開 vs Simple 法向投影
  wrapMethod: WrapMethod; // EMBOSS(凸起) | DEBOSS(凹陷) | SCRIBE(蝕刻分面)
  depth: number; // 浮雕高度 / 雕刻深度 (mm)，SCRIBE 時可為 0
  pullDirectionRef?: string | TopoSubShapeRef; // Simple 投影方向
  isReversed?: boolean; // 反轉方向或反轉包覆 UV U軸方向
  originOffsetX?: number; // 貼合基準 U 向微調 (mm)
  originOffsetY?: number; // 貼合基準 V 向微調 (mm)
  rotationDeg?: number; // 2D 輪廓在曲面展開座標系的平面內旋轉角 (deg)
  scaleU?: number; // 自由曲面正規化包覆覆蓋率 (選填)
}

export interface LinearPatternFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'LINEAR_PATTERN';
  sourceFeatureIds: string[];
  direction: Vector3D;
  directionRef?: string | TopoSubShapeRef; // 自訂方向邊線/草圖線
  isReversed?: boolean;
  count: number;
  spacing: number;
  direction2?: Vector3D;
  direction2Ref?: string | TopoSubShapeRef;
  count2?: number;
  spacing2?: number;
  isReversed2?: boolean;
  skippedInstances?: string[]; // 跳過實例索引鍵，格式 "${i},${j}"
  mergeSolids?: boolean; // 預設 true
}

export interface CircularPatternFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'CIRCULAR_PATTERN';
  sourceFeatureIds: string[];
  axisRef: string; // 旋轉軸心 (基準軸或旋轉曲面參照)
  axisSubShapeRef?: TopoSubShapeRef; // 支援直接點選 3D 直線邊或圓柱面 CYLINDER 萃取中心旋轉軸
  isReversed?: boolean;
  count: number; // 實例數量
  totalAngle: number; // 總分佈角度 (例如 360 度)
  isEqualSpacing: boolean; // 等間距分佈
  skippedInstances?: string[];
  mergeSolids?: boolean; // 預設 true
}

export interface MirroredFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'MIRRORED';
  sourceFeatureIds: string[];
  mirrorPlaneRef: TopoSubShapeRef | string; // 鏡射基準面 (基準面 ID 或幾何面參照)
  mergeSolids?: boolean; // 預設 true
}

export interface MoveCopyBodyFeature extends BaseFeatureNode {
  type: 'MOVE_BODY';
  /** 指定獨立本體特徵 ID 清單；若省略或空陣列則變換整體累積實體 */
  sourceFeatureIds?: string[];
  /** 平移向量 (mm) */
  translation: Vector3D;
  /** 繞支點旋轉之 XYZ 歐拉角 (度 deg) */
  rotationEulerDeg?: Vector3D;
  /** 旋轉支點 (mm，預設為目標本體包圍盒質心) */
  pivot?: Vector3D;
  /** true: 複製為獨立新本體 (TopoDS_Compound); false: 移動原實體 */
  copyBody?: boolean;
}

export interface ImportedSolidFeature extends BaseFeatureNode {
  type: 'IMPORTED_SOLID';
  sourceFormat?: 'STEP' | 'BREP' | 'FCSTD';
  sourceFileName?: string;
}

export type HoleCutType = 'NONE' | 'COUNTERBORE' | 'COUNTERSINK';
export type HoleThreadStandard = 'NONE' | 'ISO_METRIC_COARSE' | 'ISO_METRIC_FINE';
export type HoleFitType = 'CLOSE' | 'NORMAL' | 'LOOSE';
export type HoleDepthType = 'DIMENSION' | 'THROUGH_ALL';
export type HoleDrillPointType = 'FLAT' | 'ANGLED';

export interface HolePlacementPoint {
  point: Vector3D;
  normal: Vector3D;
}

export interface HoleFeature extends BaseFeatureNode, FeatureScopeConfig {
  type: 'HOLE';
  sketchId?: string;
  placementPoints?: HolePlacementPoint[];
  holeCutType: HoleCutType;
  threadStandard: HoleThreadStandard;
  threadSize?: string;
  fitType?: HoleFitType;
  diameter: number;
  depthType: HoleDepthType;
  depth: number;
  holeCutDiameter?: number;
  holeCutDepth?: number;
  holeCutAngle?: number;
  drillPoint: HoleDrillPointType;
  drillPointAngle: number;
  threaded: boolean;
  modelThreadRelief?: boolean;
  threadPitch?: number;
  threadDepth?: number;
  isReversed?: boolean;
}

export interface SurfaceExtrudeFeature extends BaseFeatureNode {
  type: 'SURFACE_EXTRUDE';
  sketchId: string;
  depth: number;
  depth2?: number;
  isSymmetric?: boolean;
  isReversed?: boolean;
  draftAngle?: number;
  selectedContourIds?: string[];
  selectedContours?: SelectedContours;
}

export interface SurfaceRevolveFeature extends BaseFeatureNode {
  type: 'SURFACE_REVOLVE';
  sketchId: string;
  axisRef: string;
  angle: number;
  isReversed?: boolean;
  selectedContourIds?: string[];
  selectedContours?: SelectedContours;
}

export type SurfaceSweepOrientationMode =
  | 'STANDARD' // Corrected Frenet (SetMode_1(false))
  | 'FRENET' // 經典 Frenet-Serret (SetMode_1(true))
  | 'FIXED' // 常數平行平移 (SetMode_2(ax2))
  | 'BINORMAL' // 固定副法線方向 (SetMode_3(dir))
  | 'SURFACE_SUPPORT' // 沿支撐曲面法向（Darboux Frame，SetMode_4 或純 TS 合成輔助脊線）
  | 'DISCRETE' // 離散折線防扭轉 (SetDiscreteMode)
  | 'AUXILIARY_SPINE' // 輔助脊線鎖定方向 (SetMode_5)
  | 'RMF_CUSTOM'; // 純 TS Double-Reflection RMF 防反曲點翻轉 + 閉環 Holonomy 補償

export type SurfaceSweepGuideContactMode =
  | 'NO_CONTACT' // 僅控制朝向，不強制縮放（BRepFill_NoContact）
  | 'CONTACT' // 輪廓接觸引導線（單線等向縮放 / 雙線非等向拉寬）
  | 'CONTACT_ON_BORDER'; // 輪廓邊界端點鎖定於引導線（BRepFill_ContactOnBorder）

export type SurfaceSweepScalingMode =
  | 'NONE' // 等截面掃出
  | 'LINEAR_UNIFORM' // 沿弧長歸一化 s ∈ [0, 1] 等向線性縮放 1 -> endScaleFactor
  | 'QUADRATIC_UNIFORM' // 沿弧長二次平滑縮放 1 + (endScaleFactor - 1) * (3s^2 - 2s^3)
  | 'GUIDE_UNIFORM' // 單引導線距離比例等向縮放
  | 'DUAL_GUIDE_ANISOTROPIC'; // 雙引導線：僅沿兩導引線弦向拉寬，垂直拱高嚴格不變

export interface SurfaceSweepProfileRef {
  refType: 'SKETCH' | 'EDGE_CHAIN' | 'DATUM_POINT';
  sketchId?: string;
  edgeRefs?: TopoSubShapeRef[];
  datumPointId?: string;
  stationRatio?: number;
}

export interface SurfaceSweepGuideRef {
  refType: 'SKETCH' | 'EDGE_CHAIN' | 'CURVE_FEATURE';
  sketchId?: string;
  edgeRefs?: TopoSubShapeRef[];
  curveFeatureId?: string;
}

export interface SurfaceSweepFeature extends BaseFeatureNode {
  type: 'SURFACE_SWEEP';
  profileSketchId?: string;
  profileEdgeRefs?: TopoSubShapeRef[];
  profiles?: SurfaceSweepProfileRef[];
  pathSketchId?: string;
  pathEdgeRefs?: TopoSubShapeRef[];
  pathHelixId?: string;
  pathCurveFeatureId?: string;
  orientationMode: SurfaceSweepOrientationMode;
  binormalVector?: Vector3D;
  supportFaceRef?: TopoSubShapeRef;
  auxiliarySpineFeatureId?: string;
  guideCurveRefs?: SurfaceSweepGuideRef[];
  guideContactMode?: SurfaceSweepGuideContactMode;
  guideCurvilinearEquivalence?: boolean;
  twistAngleDeg?: number;
  scalingMode?: SurfaceSweepScalingMode;
  endScaleFactor?: number;
  autoAlignProfile?: boolean;
  transitionMode?: SweepTransitionMode;
  cornerFilletRadius?: number;
  forceApproxC1?: boolean;
  preserveTangency?: boolean;
  flipNormal?: boolean;
  tolerance?: number;
  stationCount?: number;
  enableCurvatureCheck?: boolean;
  enableSelfIntersectionCheck?: boolean;
}

export type SurfaceBoundaryContinuity = 'C0' | 'G1' | 'G2';

export interface SurfaceLoftSectionRef {
  refType: 'SKETCH' | 'EDGE_CHAIN' | 'DATUM_POINT';
  refId?: string; // SKETCH ID 或 DATUM_POINT ID
  edgeRefs?: TopoSubShapeRef[]; // EDGE_CHAIN 3D 邊線鏈
  outerWireIndex?: number;
}

export interface SurfaceLoftFeature extends BaseFeatureNode {
  type: 'SURFACE_LOFT';
  sections: SurfaceLoftSectionRef[]; // 至少 2 個開放或封閉截面（首尾可為 DATUM_POINT）
  guideCurves?: LoftGuideCurveRef[]; // 0..K 條 3D 導引線
  centerlineRef?: LoftGuideCurveRef; // 選配中心脊線
  startConstraint?: LoftEndConstraint;
  endConstraint?: LoftEndConstraint;
  isRuled?: boolean; // 預設 false（平滑過渡）
  isClosed?: boolean; // 預設 false（閉環放樣）
  seamlessClosed?: boolean; // 閉環時是否採雙半環縫合消除 C0 折痕
  useSmoothing?: boolean;
  stationDensity?: number; // 預設 9（預覽 5）
  tolerance?: number; // 預設 1e-4 mm
}

export type SurfaceBoundaryStyle = 'AUTO' | 'COONS' | 'STRETCH' | 'CURVED' | 'PLATE_FILL';

export interface SurfaceBoundaryEdgeSpec {
  edgeRef: TopoSubShapeRef | { sketchId: string; entityId: string };
  continuity: SurfaceBoundaryContinuity; // 'C0' | 'G1' | 'G2'
  supportFaceRef?: TopoSubShapeRef; // 實體／曲面邊線之鄰接支撐面
  tangentDirection?: Vector3D; // 草圖邊線無支撐面時之指定切向量（觸發虛擬相切帶狀面）
  tangentWeight?: number; // 相切影響權重（預設 1.0）
}

export interface SurfaceBoundaryFeature extends BaseFeatureNode {
  type: 'SURFACE_BOUNDARY';
  direction1Curves: SurfaceBoundaryEdgeSpec[]; // U 向主輪廓（>= 2，含首尾邊界與中間截面）
  direction2Curves?: SurfaceBoundaryEdgeSpec[]; // V 向導引／側邊界（可為 0、2 或多條）
  passingPoints?: Array<{ pointRef?: TopoSubShapeRef; coords?: Vector3D }>;
  style?: SurfaceBoundaryStyle; // 預設 'AUTO'
  tryFormSolid?: boolean; // 封閉邊界時是否嘗試縫合轉實體（預設 false）
  mergeSolids?: boolean; // tryFormSolid === true 時是否與當前實體聯集（預設 true）
  tolerance?: number; // 預設 1e-4 mm
}

export interface SurfaceFillBoundaryEdge {
  edgeRef: TopoSubShapeRef | { sketchId: string; entityId: string };
  continuity: SurfaceBoundaryContinuity;
  supportFaceRef?: TopoSubShapeRef;
}

export interface SurfaceFillFeature extends BaseFeatureNode {
  type: 'SURFACE_FILL';
  boundaries: SurfaceFillBoundaryEdge[];
  passingPoints?: Array<{ pointRef?: TopoSubShapeRef; coords?: Vector3D }>;
  guideEdges?: TopoSubShapeRef[];
  degree?: number;
  nbPtsOnCur?: number;
  nbIter?: number;
}

export type SurfaceGeomFillStyle = 'STRETCH' | 'COONS' | 'CURVED';

export interface SurfaceGeomFillFeature extends BaseFeatureNode {
  type: 'SURFACE_GEOMFILL';
  boundaryRefs: Array<TopoSubShapeRef | { sketchId: string; entityId: string }>;
  fillingStyle: SurfaceGeomFillStyle;
}

export interface SurfaceOffsetFeature extends BaseFeatureNode {
  type: 'SURFACE_OFFSET';
  targetFaces: TopoSubShapeRef[];
  offsetDistance: number;
  isReversed?: boolean;
}

export interface SurfaceExtendFeature extends BaseFeatureNode {
  type: 'SURFACE_EXTEND';
  targetSurfaceFeatureId: string;
  targetEdges?: TopoSubShapeRef[];
  distance: number;
  extendType?: 'SAME_SURFACE' | 'TANGENT';
  uMin?: boolean;
  uMax?: boolean;
  vMin?: boolean;
  vMax?: boolean;
}

export interface SurfaceTrimFeature extends BaseFeatureNode {
  type: 'SURFACE_TRIM';
  targetSurfaceFeatureId: string;
  trimToolType: 'SURFACE' | 'DATUM_PLANE' | 'SKETCH';
  trimToolRef: string | TopoSubShapeRef;
  keepSeedPoint?: Vector3D;
  keepRegionIndex?: number;
  isReversed?: boolean;
}

export interface SurfaceSewFeature extends BaseFeatureNode {
  type: 'SURFACE_SEW';
  surfaceFeatureIds: string[];
  tolerance?: number;
  tryFormSolid?: boolean;
  mergeSolids?: boolean;
}

export interface SurfaceThickenFeature extends BaseFeatureNode {
  type: 'SURFACE_THICKEN';
  targetSurfaceFeatureId: string;
  thickness: number;
  thicknessSide: 'SIDE_1' | 'SIDE_2' | 'BOTH_SIDES';
  mergeSolids?: boolean;
}

export interface CutWithSurfaceFeature extends BaseFeatureNode {
  type: 'CUT_WITH_SURFACE';
  targetSolidFeatureId?: string;
  surfaceFeatureId?: string;
  surfaceFaceRef?: TopoSubShapeRef;
  isReversed?: boolean;
  autoExtendSurface?: boolean;
}

export interface ReplaceFaceFeature extends BaseFeatureNode {
  type: 'REPLACE_FACE';
  targetFaces: TopoSubShapeRef[];
  replacingSurfaceFeatureId?: string;
  replacingFaceRef?: TopoSubShapeRef;
  isReversed?: boolean;
}

export type SurfaceBodyFeature =
  | SurfaceExtrudeFeature
  | SurfaceRevolveFeature
  | SurfaceSweepFeature
  | SurfaceLoftFeature
  | SurfaceBoundaryFeature
  | SurfaceFillFeature
  | SurfaceGeomFillFeature
  | SurfaceOffsetFeature
  | SurfaceExtendFeature
  | SurfaceTrimFeature
  | SurfaceSewFeature;

export type FeatureNode =
  | DatumPlaneFeature
  | DatumLineFeature
  | DatumPointFeature
  | CoordinateSystemFeature
  | HelixCurveFeature
  | SpiralCurveFeature
  | ProjectedCurveFeature
  | SketchFeature
  | PadFeature
  | PocketFeature
  | HoleFeature
  | RevolveFeature
  | GrooveFeature
  | SweepFeature
  | LoftFeature
  | FilletFeature
  | ChamferFeature
  | ThickSolidFeature
  | DraftFeature
  | RibFeature
  | BooleanFeature
  | SplitBodyFeature
  | EmbossWrapFeature
  | LinearPatternFeature
  | CircularPatternFeature
  | MirroredFeature
  | MoveCopyBodyFeature
  | ImportedSolidFeature
  | SurfaceExtrudeFeature
  | SurfaceRevolveFeature
  | SurfaceSweepFeature
  | SurfaceLoftFeature
  | SurfaceBoundaryFeature
  | SurfaceFillFeature
  | SurfaceGeomFillFeature
  | SurfaceOffsetFeature
  | SurfaceExtendFeature
  | SurfaceTrimFeature
  | SurfaceSewFeature
  | SurfaceThickenFeature
  | CutWithSurfaceFeature
  | ReplaceFaceFeature;

/**
 * 判斷特徵節點是否為獨立自由曲面特徵 (Surface Body Feature)
 * 注意：SURFACE_SEW 與 SURFACE_BOUNDARY 當 tryFormSolid === true 時會產出實體，不屬於純曲面特徵
 */
export function isSurfaceFeature(feat: FeatureNode): feat is SurfaceBodyFeature {
  if (
    feat.type === 'SURFACE_EXTRUDE' ||
    feat.type === 'SURFACE_REVOLVE' ||
    feat.type === 'SURFACE_SWEEP' ||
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

/**
 * 判斷特徵節點是否為 3D 實體特徵 (Solid Feature)
 * 基準幾何 (DATUM_PLANE / DATUM_LINE / DATUM_POINT / COORDINATE_SYSTEM)、3D 參考曲線 (HELIX)、
 * 2D 草圖 (SKETCH) 與獨立自由曲面 (SURFACE_*) 皆不屬於實體特徵，絕不覆寫 body.tipFeatureId
 */
export function isSolidFeature(feat: FeatureNode): boolean {
  return (
    feat.type !== 'SKETCH' &&
    feat.type !== 'DATUM_PLANE' &&
    feat.type !== 'DATUM_LINE' &&
    feat.type !== 'DATUM_POINT' &&
    feat.type !== 'COORDINATE_SYSTEM' &&
    feat.type !== 'HELIX' &&
    feat.type !== 'SPIRAL' &&
    feat.type !== 'PROJECTED_CURVE' &&
    !isSurfaceFeature(feat)
  );
}

/**
 * 判斷特徵節點是否為 3D 參考曲線特徵 (如 HELIX / SPIRAL / PROJECTED_CURVE)
 */
export function isReferenceCurveFeature(
  feat: FeatureNode
): feat is HelixCurveFeature | SpiralCurveFeature | ProjectedCurveFeature {
  return (
    feat.type === 'HELIX' ||
    feat.type === 'SPIRAL' ||
    feat.type === 'PROJECTED_CURVE'
  );
}
