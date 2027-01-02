import type {
  AssemblyBomMode,
  AssemblyDatumKind,
  AssemblyPrimitiveSpec,
  MateAlignment,
  MateTarget,
  MateType,
  WidthMateMode,
} from './assembly';
import type { BoundingBox3D, Matrix4x4, Placement, Vector3D } from './math';
import type { CircleDistanceMode, ConstraintTarget, Point2D } from './sketch';
import type { CurveType, SurfaceType, TopoSubShapeRef } from './tnp';

/**
 * Headless Geometry Transaction Pipeline — 型別契約
 * 供純 TS AI Command Schema Validator、RevisionManager、Evidence Gate 與 Semantic Resolver 共用。
 */

export type HeadlessCommandMode = 'PREVIEW' | 'COMMIT';

/** 版本識別字，格式如 "rev-0", "rev-1", ... */
export type HeadlessRevisionId = string;

export type SemanticSubShapeType = 'EDGE' | 'FACE' | 'VERTEX';

export type SemanticSelectionCardinality = 'SINGLE' | 'MULTIPLE' | 'ALL_MATCHING';

export interface NumberRange {
  min?: number;
  max?: number;
}

export interface SemanticVector3Range {
  min?: Partial<Vector3D>;
  max?: Partial<Vector3D>;
}

export interface SemanticNearestPointQuery {
  point: Vector3D;
  maxDistance?: number;
}

export interface SemanticGeometryQuery {
  curveType?: CurveType;
  surfaceType?: SurfaceType;
  lengthRange?: NumberRange;
  areaRange?: NumberRange;
  centroidBounds?: SemanticVector3Range;
  /** 邊方向向量（搭配 directionToleranceDeg，預設 5 度） */
  direction?: Vector3D;
  directionToleranceDeg?: number;
  /** 面法向量（搭配 normalToleranceDeg，預設 5 度） */
  normal?: Vector3D;
  normalToleranceDeg?: number;
  /** 過濾鄰接面法向量 */
  adjacentFaceNormals?: Vector3D[];
  /** 距離目標點最近的子圖元查詢 */
  nearestPoint?: SemanticNearestPointQuery;
}

export interface PersistentIdTopoSelector {
  kind: 'PERSISTENT_ID';
  subType: SemanticSubShapeType;
  persistentId: string;
}

export interface LocalIndexTopoSelector {
  kind: 'LOCAL_INDEX';
  subType: SemanticSubShapeType;
  localIndex: number;
  sourceFeatureId?: string;
}

export interface GeometryQueryTopoSelector {
  kind: 'GEOMETRY_QUERY';
  subType: SemanticSubShapeType;
  query: SemanticGeometryQuery;
  cardinality?: SemanticSelectionCardinality;
  expectedCount?: number;
}

export type SemanticTopoSelector =
  | PersistentIdTopoSelector
  | LocalIndexTopoSelector
  | GeometryQueryTopoSelector;

export interface HeadlessVariableFilletControlPoint {
  /** 沿邊線正規化參數比例，嚴格範圍 (0, 1) */
  u: number;
  /** 控制站點圓角半徑（必須 > 0 且為有限數值） */
  radius: number;
}

export interface HeadlessVariableFilletEdgeSpec {
  /** 目標邊線選取器（須解析為單一 EDGE） */
  target: SemanticTopoSelector;
  /** 起點半徑（必須 > 0 且為有限數值） */
  startRadius: number;
  /** 終點半徑（必須 > 0 且為有限數值） */
  endRadius: number;
  /** 依 u 嚴格遞增排序之中間控制站點 */
  controlPoints?: HeadlessVariableFilletControlPoint[];
  /** 半徑過渡法則（預設 'SMOOTH'） */
  transitionMode?: 'LINEAR' | 'SMOOTH';
}

export interface HeadlessFilletOperation {
  type: 'FILLET';
  featureId?: string;
  name?: string;
  /** 圓角模式（預設 'CONSTANT'） */
  mode?: 'CONSTANT' | 'VARIABLE';
  /** 圓角半徑（CONSTANT 必填且 > 0；VARIABLE 選填，若提供須 > 0） */
  radius?: number;
  /** 目標拓撲選取器（CONSTANT 必填至少 1 項；VARIABLE 改由 variableSpecs 指定） */
  targets?: SemanticTopoSelector[];
  /** 變半徑圓角逐邊規格（mode === 'VARIABLE' 時必填至少 1 項） */
  variableSpecs?: HeadlessVariableFilletEdgeSpec[];
  tangentPropagation?: boolean;
}

export interface HeadlessChamferOperation {
  type: 'CHAMFER';
  featureId?: string;
  name?: string;
  /** 倒角距離（必須 > 0 且為有限數值） */
  distance: number;
  /** 可選第二距離（雙距離倒角，必須 > 0 且為有限數值） */
  distance2?: number;
  /** 目標拓撲選取器（至少 1 項） */
  targets: SemanticTopoSelector[];
  /** 可選參照面選取器（subType 必須為 'FACE'） */
  refFace?: SemanticTopoSelector;
}

export interface HeadlessThickSolidOperation {
  type: 'THICK_SOLID';
  featureId?: string;
  name?: string;
  /** 壁厚（必須 > 0 且為有限數值） */
  thickness: number;
  /** 開口面語意選取器（至少 1 項，且每項 subType 必須為 'FACE'） */
  openingFaces: SemanticTopoSelector[];
  /** 是否向外增厚（預設 false 為向內掏空） */
  isOutward?: boolean;
}

export type HeadlessDefaultPlaneId = 'plane-front' | 'plane-top' | 'plane-right';

export interface HeadlessDefaultPlaneSpec {
  kind: 'DEFAULT_PLANE';
  planeId: HeadlessDefaultPlaneId;
  offset?: number;
  reversed?: boolean;
}

export interface HeadlessFacePlaneSpec {
  kind: 'FACE';
  selector: SemanticTopoSelector;
  offset?: number;
  reversed?: boolean;
}

export interface HeadlessDatumPlaneSpec {
  kind: 'DATUM_PLANE';
  planeId: HeadlessFeatureTargetRef;
  offset?: number;
  reversed?: boolean;
}

export type HeadlessSketchPlaneSpec =
  | HeadlessDefaultPlaneSpec
  | HeadlessFacePlaneSpec
  | HeadlessDatumPlaneSpec;

export type HeadlessPointRef =
  | { kind: 'POINT3D'; point: Vector3D }
  | { kind: 'DATUM_POINT'; pointId: HeadlessFeatureTargetRef }
  | { kind: 'VERTEX'; selector: SemanticTopoSelector };

export type HeadlessAxisRef =
  | { kind: 'DATUM_LINE'; lineId: HeadlessFeatureTargetRef }
  | { kind: 'EDGE'; selector: SemanticTopoSelector }
  | { kind: 'AXIS_VECTOR'; origin?: Vector3D; direction: Vector3D };

export interface HeadlessRectangleProfile {
  kind: 'RECTANGLE';
  center: Point2D;
  width: number;
  height: number;
}

export interface HeadlessCircleProfile {
  kind: 'CIRCLE';
  center: Point2D;
  radius: number;
}

export interface HeadlessPolygonProfile {
  kind: 'POLYGON';
  points: Point2D[];
}

export interface HeadlessSlotProfile {
  kind: 'SLOT';
  center1: Point2D;
  center2: Point2D;
  radius: number;
}

export interface HeadlessPointEntitySpec {
  type: 'POINT';
  id?: string;
  isConstruction?: boolean;
  position: Point2D;
}

export interface HeadlessLineEntitySpec {
  type: 'LINE';
  id?: string;
  isConstruction?: boolean;
  start: Point2D;
  end: Point2D;
}

export interface HeadlessArcEntitySpec {
  type: 'ARC';
  id?: string;
  isConstruction?: boolean;
  center: Point2D;
  radius: number;
  startAngle: number;
  endAngle: number;
}

export interface HeadlessCircleEntitySpec {
  type: 'CIRCLE';
  id?: string;
  isConstruction?: boolean;
  center: Point2D;
  radius: number;
}

export interface HeadlessSlotEntitySpec {
  type: 'SLOT';
  id?: string;
  isConstruction?: boolean;
  center1: Point2D;
  center2: Point2D;
  radius: number;
}

export type HeadlessSketchEntitySpec =
  | HeadlessLineEntitySpec
  | HeadlessArcEntitySpec
  | HeadlessCircleEntitySpec;

export type HeadlessSketchEntityInput =
  | HeadlessPointEntitySpec
  | HeadlessLineEntitySpec
  | HeadlessArcEntitySpec
  | HeadlessCircleEntitySpec
  | HeadlessSlotEntitySpec;

export interface HeadlessEntitiesProfile {
  kind: 'ENTITIES';
  entities: HeadlessSketchEntitySpec[];
}

export interface HeadlessSketchRefProfile {
  kind: 'SKETCH_REF';
  sketchId: HeadlessFeatureTargetRef;
}

export type HeadlessSketchProfile =
  | HeadlessRectangleProfile
  | HeadlessCircleProfile
  | HeadlessPolygonProfile
  | HeadlessSlotProfile
  | HeadlessEntitiesProfile
  | HeadlessSketchRefProfile;

export interface HeadlessPadOperation {
  type: 'PAD';
  featureId?: string;
  sketchId?: string;
  name?: string;
  plane?: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  /** 主伸長深度（必須 > 0 且為有限數值） */
  depth: number;
  /** 可選方向 2 伸長深度（必須 > 0 且為有限數值） */
  depth2?: number;
  /** 是否對稱伸長（預設 false） */
  isSymmetric?: boolean;
  /** 是否反轉伸長方向（預設 false） */
  isReversed?: boolean;
  /** 是否合併至基底實體（預設 true） */
  mergeSolids?: boolean;
}

export interface HeadlessPocketOperation {
  type: 'POCKET';
  featureId?: string;
  sketchId?: string;
  name?: string;
  plane?: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  /** 盲孔深度（isThroughAll !== true 時必填且為有限正數；isThroughAll === true 時可省略或為有限非負數） */
  depth?: number;
  /** 是否完全貫穿（預設 false） */
  isThroughAll?: boolean;
  /** 是否兩側對稱伸長（預設 false） */
  isSymmetric?: boolean;
  /** 是否反轉伸長方向（預設 false，與 DAGEngine PocketFeature 語意一致） */
  isReversed?: boolean;
}

export type HeadlessRevolveNamedAxis =
  | 'axis-x'
  | 'axis-y'
  | 'axis-z'
  | 'u-axis'
  | 'v-axis';

export interface HeadlessRevolveLine2DAxis {
  kind: 'LINE_2D';
  start: Point2D;
  end: Point2D;
}

export type HeadlessRevolveAxisSpec =
  | HeadlessRevolveNamedAxis
  | HeadlessRevolveLine2DAxis;

export interface HeadlessRevolveOperation {
  type: 'REVOLVE';
  featureId?: string;
  sketchId?: string;
  name?: string;
  plane?: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  axis: HeadlessRevolveAxisSpec;
  /** 旋轉角度（預設 360，嚴格範圍 0 < angle <= 360） */
  angle?: number;
  /** 是否反轉旋轉方向（預設 false） */
  isReversed?: boolean;
  /** 是否合併至基底實體（預設 true） */
  mergeSolids?: boolean;
}

export interface HeadlessGrooveOperation {
  type: 'GROOVE';
  featureId?: string;
  sketchId?: string;
  name?: string;
  plane?: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  axis: HeadlessRevolveAxisSpec;
  /** 旋轉切除角度（預設 360，嚴格範圍 0 < angle <= 360） */
  angle?: number;
  /** 是否反轉旋轉方向（預設 false） */
  isReversed?: boolean;
}

export type HeadlessHoleType = 'SIMPLE' | 'COUNTERBORE' | 'COUNTERSUNK';

export interface HeadlessHoleOperation {
  type: 'HOLE';
  featureId?: string;
  sketchId?: string;
  name?: string;
  plane: HeadlessSketchPlaneSpec;
  /** 孔心 2D 座標清單（至少 1 點） */
  centers: Point2D[];
  holeType: HeadlessHoleType;
  /** 主孔直徑（必須 > 0 且為有限數值） */
  diameter: number;
  /** 盲孔深度（isThroughAll !== true 時必填且為有限正數；isThroughAll === true 時可省略） */
  depth?: number;
  /** 是否完全貫穿（預設 false） */
  isThroughAll?: boolean;
  /** 沉頭直徑（holeType === 'COUNTERBORE' 時必填且 > diameter） */
  cboreDiameter?: number;
  /** 沉頭深度（holeType === 'COUNTERBORE' 時必填且 > 0） */
  cboreDepth?: number;
  /** 皿頭外徑（holeType === 'COUNTERSUNK' 時必填且 > diameter） */
  csinkDiameter?: number;
  /** 皿頭錐角（deg，預設 90） */
  csinkAngle?: number;
  /** 鑽尖角度（deg，預設 180 平底；< 180 時為 ANGLED 鑽尖） */
  tipAngle?: number;
  /** 是否反轉打孔方向（預設 false） */
  isReversed?: boolean;
}

export interface HeadlessDraftOperation {
  type: 'DRAFT';
  featureId?: string;
  name?: string;
  /** 目標拔模側面（至少 1 項且每項 subType 必須為 'FACE'） */
  targetFaces: SemanticTopoSelector[];
  /** 中性平面（DEFAULT_PLANE 或 FACE selector） */
  neutralPlane: HeadlessSketchPlaneSpec;
  /** 拔模角度（deg，嚴格範圍 0.1 <= angle <= 45） */
  angle: number;
  /** 是否反轉拔模角度或方向（預設 false） */
  isReversed?: boolean;
}

export type HeadlessLoftOperationMode = 'ADD' | 'SUBTRACT';

export interface HeadlessLoftSectionTransform {
  /** 剖面平面內 2D 平移 (mm)，於縮放與旋轉後套用 */
  translate?: Point2D;
  /** 繞剖面原點 (0,0) 之逆時針平面旋轉角度 (deg) */
  rotateDeg?: number;
  /** 等比例 (> 0) 或非等比例 { x, y } (> 0) 縮放因子 */
  scale?: number | Point2D;
}

export interface HeadlessLoftSectionSpec {
  /** 選用之確定性截面草圖 ID */
  sketchId?: string;
  /** 截面所在基準面或實體平面 */
  plane: HeadlessSketchPlaneSpec;
  /** 2D 封閉輪廓 */
  profile: HeadlessSketchProfile;
  /** 選用之剖面內縮放/旋轉/平移變換（用於渦輪葉片扭轉與漸縮） */
  transform?: HeadlessLoftSectionTransform;
}

export interface HeadlessLoftOperation {
  type: 'LOFT';
  featureId?: string;
  name?: string;
  /** 增料（預設 'ADD'）或除料（'SUBTRACT'，需基底實體） */
  operation?: HeadlessLoftOperationMode;
  /** 有序放樣截面清單（至少 2 個；isClosed=true 時至少 3 個） */
  sections: HeadlessLoftSectionSpec[];
  /** 是否產生封閉實體（預設 true） */
  isSolid?: boolean;
  /** 是否為直紋放樣（預設 false = C2 平滑過渡） */
  isRuled?: boolean;
  /** 是否將末截面閉環回連首截面（預設 false） */
  isClosed?: boolean;
  /** 是否啟用 ThruSections 參數化平滑（預設 false） */
  useSmoothing?: boolean;
  /** 增料時是否與基底實體合併（預設 true） */
  mergeSolids?: boolean;
}

export type HeadlessSweepOperationMode = 'ADD' | 'SUBTRACT';

export type HeadlessSweepOrientationMode = 'STANDARD' | 'FRENET' | 'FIXED' | 'BINORMAL';

export type HeadlessSweepTransitionMode = 'TRANSFORMED' | 'RIGHT_CORNER' | 'ROUND_CORNER';

export interface HeadlessSweepSketchPathSpec {
  kind: 'SKETCH';
  sketchId?: string;
  plane: HeadlessSketchPlaneSpec;
  entities: HeadlessSketchEntitySpec[];
}

export interface HeadlessSweepEdgesPathSpec {
  kind: 'EDGES';
  targets: SemanticTopoSelector[];
}

export type HeadlessSweepPathSpec = HeadlessSweepSketchPathSpec | HeadlessSweepEdgesPathSpec;

export interface HeadlessSweepOperation {
  type: 'SWEEP';
  featureId?: string;
  profileSketchId?: string;
  name?: string;
  /** 增料（預設 'ADD'）或除料（'SUBTRACT'，需基底實體） */
  operation?: HeadlessSweepOperationMode;
  /** 截面所在基準面或實體平面 */
  profilePlane: HeadlessSketchPlaneSpec;
  /** 2D 封閉截面輪廓 */
  profile: HeadlessSketchProfile;
  /** 掃掠路徑（2D 路徑草圖或基底實體邊線選取器） */
  path: HeadlessSweepPathSpec;
  /** 掃掠標架方向模式（預設 'STANDARD'） */
  orientationMode?: HeadlessSweepOrientationMode;
  /** orientationMode === 'BINORMAL' 時之常數副法線向量 */
  binormalVector?: Vector3D;
  /** 轉角過渡模式（預設 'TRANSFORMED'） */
  transitionMode?: HeadlessSweepTransitionMode;
  /** 增料時是否與基底實體合併（預設 true） */
  mergeSolids?: boolean;
}

export type HeadlessPatternMode = 'POLAR' | 'LINEAR';

export type HeadlessPatternNamedAxis = 'axis-x' | 'axis-y' | 'axis-z';

export interface HeadlessPatternAxisSpec {
  /** 旋轉軸起點 (mm)，預設 { x: 0, y: 0, z: 0 } */
  origin?: Vector3D;
  /** 旋轉軸方向向量（非零） */
  direction: Vector3D;
}

export type HeadlessPatternAxisInput = HeadlessPatternNamedAxis | HeadlessPatternAxisSpec;

export type HeadlessPatternDirectionInput = HeadlessPatternNamedAxis | Vector3D;

/** 引用前序特徵之 ID 字串，或批次步驟輸出 { "$ref": "<commandId>.featureId" } */
export type HeadlessPatternTargetRef = string | HeadlessRefExpression;

export interface HeadlessPatternOperation {
  type: 'PATTERN';
  featureId?: string;
  name?: string;
  /** 陣列類型：'POLAR'（環狀陣列）或 'LINEAR'（線性陣列） */
  patternType: HeadlessPatternMode;
  /** 要複製的前序特徵 ID 或 $ref 清單（至少 1 項） */
  sourceFeatureIds: HeadlessPatternTargetRef[];
  /** 實例總數（含原始種子，必須為整數 >= 2） */
  count: number;
  /** POLAR 模式旋轉軸（預設 'axis-y'） */
  axis?: HeadlessPatternAxisInput;
  /** POLAR 模式總角度 deg（預設 360，範圍 0 < totalAngle <= 360） */
  totalAngle?: number;
  /** POLAR 模式是否等角度分佈（預設 true） */
  isEqualSpacing?: boolean;
  /** LINEAR 模式方向 1（預設 'axis-x' = { x: 1, y: 0, z: 0 }） */
  direction?: HeadlessPatternDirectionInput;
  /** LINEAR 模式方向 1 間距 (mm，必須 > 0) */
  spacing?: number;
  /** LINEAR 模式選填第二方向 */
  direction2?: HeadlessPatternDirectionInput;
  /** LINEAR 模式選填第二方向實例數（整數 >= 1） */
  count2?: number;
  /** LINEAR 模式選填第二方向間距 (mm，count2 >= 2 時必須 > 0) */
  spacing2?: number;
  /** LINEAR 模式是否反轉方向 2（預設 false） */
  isReversed2?: boolean;
  /** 是否反轉陣列方向（預設 false） */
  isReversed?: boolean;
  /** 要跳過之實例索引鍵（格式 "i" 或 "i,j"） */
  skippedInstances?: string[];
  /** 是否與基底實體合併（預設 true） */
  mergeSolids?: boolean;
}

export type HeadlessExportFormat = 'STEP' | 'STL' | 'OBJ' | 'GLB';

export type HeadlessExportDelivery = 'BASE64' | 'DATA_URL' | 'BLOB_URL' | 'BOTH';

export type HeadlessFeatureTargetRef = string | HeadlessRefExpression;

export interface HeadlessExportOperation {
  type: 'EXPORT';
  format: HeadlessExportFormat;
  featureId?: HeadlessFeatureTargetRef;
  filename?: string;
  linearDeflection?: number;
  delivery?: HeadlessExportDelivery;
  download?: boolean;
}

export interface HeadlessEditFeatureOperation {
  type: 'EDIT_FEATURE';
  featureId: HeadlessFeatureTargetRef;
  name?: string;
  params: Record<string, unknown>;
}

export interface HeadlessSuppressOperation {
  type: 'SUPPRESS';
  featureId: HeadlessFeatureTargetRef;
}

export interface HeadlessUnsuppressOperation {
  type: 'UNSUPPRESS';
  featureId: HeadlessFeatureTargetRef;
}

export interface HeadlessDeleteFeatureOperation {
  type: 'DELETE_FEATURE';
  featureId: HeadlessFeatureTargetRef;
  cascade?: boolean;
}

export type HeadlessDatumPlaneMode = 'OFFSET' | 'ANGLE' | 'MIDPLANE';

export interface HeadlessDatumPlaneOperation {
  type: 'DATUM_PLANE';
  featureId?: string;
  name?: string;
  mode: HeadlessDatumPlaneMode;
  basePlane: HeadlessSketchPlaneSpec;
  secondPlane?: HeadlessSketchPlaneSpec;
  offset?: number;
  flipNormal?: boolean;
  angle?: number;
  rotationAxis?: HeadlessAxisRef;
}

export type HeadlessDatumLineMode =
  | 'TWO_POINTS'
  | 'TWO_PLANES'
  | 'CYLINDER_AXIS'
  | 'POINT_NORMAL'
  | 'EDGE';

export interface HeadlessDatumLineOperation {
  type: 'DATUM_LINE';
  featureId?: string;
  name?: string;
  mode: HeadlessDatumLineMode;
  point1?: HeadlessPointRef;
  point2?: HeadlessPointRef;
  plane1?: HeadlessSketchPlaneSpec;
  plane2?: HeadlessSketchPlaneSpec;
  target?: SemanticTopoSelector;
  normalPlane?: HeadlessSketchPlaneSpec;
  normalDirection?: Vector3D;
  isReversed?: boolean;
  displayLength?: number;
}

export type HeadlessDatumPointMode =
  | 'COORDINATES'
  | 'CENTER_OF_MASS'
  | 'ON_CURVE_RATIO'
  | 'THREE_PLANES'
  | 'MIDPOINT';

export interface HeadlessDatumPointOperation {
  type: 'DATUM_POINT';
  featureId?: string;
  name?: string;
  mode: HeadlessDatumPointMode;
  coordinates?: Vector3D;
  curveRatio?: number;
  target?: SemanticTopoSelector;
  datumLineId?: HeadlessFeatureTargetRef;
  planes?: [HeadlessSketchPlaneSpec, HeadlessSketchPlaneSpec, HeadlessSketchPlaneSpec];
  point1?: HeadlessPointRef;
  point2?: HeadlessPointRef;
}

export type HeadlessHelixDefinitionMode =
  | 'PITCH_AND_REVOLUTIONS'
  | 'HEIGHT_AND_REVOLUTIONS'
  | 'HEIGHT_AND_PITCH'
  | 'VARIABLE_PITCH';

export interface HeadlessHelixVariablePitchRegion {
  revolution: number;
  pitch: number;
  diameter?: number;
}

export interface HeadlessHelixOperation {
  type: 'HELIX';
  featureId?: string;
  name?: string;
  basePlane?: HeadlessSketchPlaneSpec;
  center2D?: Point2D;
  definitionMode: HeadlessHelixDefinitionMode;
  radius: number;
  pitch?: number;
  height?: number;
  revolutions?: number;
  startAngleDeg?: number;
  handedness?: 'RIGHT_HAND' | 'LEFT_HAND';
  reverseDirection?: boolean;
  taperAngleDeg?: number;
  taperOutward?: boolean;
  variablePitchRegions?: HeadlessHelixVariablePitchRegion[];
}

export type HeadlessRibExtrusionMode = 'PARALLEL_TO_SKETCH' | 'NORMAL_TO_SKETCH';
export type HeadlessRibThicknessSide = 'BOTH' | 'FIRST' | 'SECOND';

export interface HeadlessRibOperation {
  type: 'RIB';
  featureId?: string;
  name?: string;
  sketchName?: string;
  plane?: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  thickness: number;
  thicknessSide?: HeadlessRibThicknessSide;
  extrusionMode?: HeadlessRibExtrusionMode;
  flipMaterialSide?: boolean;
  draftAngle?: number;
  draftOutward?: boolean;
}

export type HeadlessBooleanOpType = 'FUSE' | 'CUT' | 'COMMON';

export interface HeadlessBooleanOperation {
  type: 'BOOLEAN';
  featureId?: string;
  name?: string;
  operation: HeadlessBooleanOpType;
  targetBodyFeatureId: HeadlessFeatureTargetRef;
  toolBodyFeatureIds: HeadlessFeatureTargetRef[];
  keepTools?: boolean;
}

export type HeadlessSplitMode = 'SPLIT' | 'SLICE_APART' | 'BOOLEAN_FRAGMENTS';

export type HeadlessSplitToolSpec =
  | { kind: 'DEFAULT_PLANE'; planeId: HeadlessDefaultPlaneId; offset?: number; reversed?: boolean }
  | { kind: 'DATUM_PLANE'; planeId: HeadlessFeatureTargetRef; offset?: number; reversed?: boolean }
  | { kind: 'FACE'; selector: SemanticTopoSelector }
  | { kind: 'SKETCH'; plane: HeadlessSketchPlaneSpec; profile: HeadlessSketchProfile };

export interface HeadlessSplitOperation {
  type: 'SPLIT';
  featureId?: string;
  name?: string;
  mode?: HeadlessSplitMode;
  tools: HeadlessSplitToolSpec[];
  targetSolidFeatureIds?: HeadlessFeatureTargetRef[];
  keptBodyIndices?: number[];
  consumeCutBodies?: boolean;
}

export interface HeadlessMirrorOperation {
  type: 'MIRROR';
  featureId?: string;
  name?: string;
  mirrorPlane: HeadlessSketchPlaneSpec;
  sourceFeatureIds?: HeadlessFeatureTargetRef[];
  mergeSolids?: boolean;
}

export type HeadlessMeasureMode = 'AUTO' | 'DISTANCE' | 'ANGLE' | 'PROPERTIES';

export type HeadlessMeasureTarget =
  | {
      kind: 'TOPO';
      selector: SemanticTopoSelector;
      featureId?: HeadlessFeatureTargetRef;
    }
  | {
      kind: 'DATUM_PLANE';
      planeId: HeadlessFeatureTargetRef;
    }
  | {
      kind: 'DATUM_LINE';
      lineId: HeadlessFeatureTargetRef;
    }
  | {
      kind: 'DATUM_POINT';
      pointId: HeadlessFeatureTargetRef;
    }
  | {
      kind: 'POINT3D';
      point: Vector3D;
    };

export interface HeadlessMeasureOperation {
  type: 'MEASURE';
  targets: [HeadlessMeasureTarget] | [HeadlessMeasureTarget, HeadlessMeasureTarget];
  measureType?: HeadlessMeasureMode;
}

export type HeadlessClearanceTarget =
  | {
      kind: 'FEATURE_SOLID';
      featureId: HeadlessFeatureTargetRef;
    }
  | {
      kind: 'TOPO';
      selector: SemanticTopoSelector;
      featureId?: HeadlessFeatureTargetRef;
    };

export interface HeadlessClearanceOperation {
  type: 'CLEARANCE';
  featureIds?: HeadlessFeatureTargetRef[];
  targetA?: HeadlessClearanceTarget;
  targetB?: HeadlessClearanceTarget;
  minClearance?: number;
  fuzzyToleranceMm?: number;
}

export type HeadlessDraftPullDirectionSpec = HeadlessAxisRef | HeadlessSketchPlaneSpec;

export interface HeadlessDraftAnalysisOperation {
  type: 'DRAFT_ANALYSIS';
  pullDirection: HeadlessDraftPullDirectionSpec;
  reversePullDirection?: boolean;
  minDraftAngleDeg?: number;
  faces?: SemanticTopoSelector[];
  featureId?: HeadlessFeatureTargetRef;
  angleToleranceDeg?: number;
}

export type HeadlessGlobalVariableAction =
  | 'SET'
  | 'BATCH_SET'
  | 'DELETE'
  | 'LIST'
  | 'EVALUATE';

export interface HeadlessGlobalVariableEntryInput {
  name: string;
  expression: string;
  unit?: 'mm' | 'deg';
  description?: string;
}

export interface HeadlessGlobalVariableOperation {
  type: 'GLOBAL_VARIABLE';
  action: HeadlessGlobalVariableAction;
  name?: string;
  expression?: string;
  unit?: 'mm' | 'deg';
  description?: string;
  variables?: HeadlessGlobalVariableEntryInput[];
}

export type HeadlessSketchAction =
  | 'CREATE'
  | 'EDIT'
  | 'ADD_ENTITIES'
  | 'REMOVE_ENTITIES'
  | 'ADD_CONSTRAINTS'
  | 'UPDATE_CONSTRAINTS'
  | 'REMOVE_CONSTRAINTS'
  | 'SOLVE'
  | 'INSPECT';

export type HeadlessSketchConstraintType =
  | 'COINCIDENT'
  | 'HORIZONTAL'
  | 'VERTICAL'
  | 'PARALLEL'
  | 'PERPENDICULAR'
  | 'TANGENT'
  | 'CONCENTRIC'
  | 'EQUAL_LENGTH'
  | 'EQUAL_RADIUS'
  | 'DISTANCE'
  | 'DISTANCE_X'
  | 'DISTANCE_Y'
  | 'ANGLE'
  | 'FIXED'
  | 'POINT_ON_CURVE'
  | 'MIDPOINT'
  | 'SYMMETRIC'
  | 'ARC_LENGTH'
  | 'LOCK'
  | 'BLOCK'
  | 'DIAMETER';

export interface HeadlessSketchConstraintInput {
  id?: string;
  name?: string;
  type: HeadlessSketchConstraintType;
  targets: ConstraintTarget[];
  value?: number;
  expression?: string;
  valueX?: number;
  valueY?: number;
  isDriving?: boolean;
  isActive?: boolean;
  isDiameter?: boolean;
  circleDistanceMode?: CircleDistanceMode;
  direction?: 1 | -1;
}

export interface HeadlessSketchConstraintUpdateInput {
  id: string;
  name?: string;
  value?: number;
  expression?: string | null;
  valueX?: number;
  valueY?: number;
  isDriving?: boolean;
  isActive?: boolean;
  targets?: ConstraintTarget[];
  circleDistanceMode?: CircleDistanceMode;
  direction?: 1 | -1;
}

export interface HeadlessSketchOperation {
  type: 'SKETCH';
  action: HeadlessSketchAction;
  featureId?: string;
  sketchId?: HeadlessFeatureTargetRef;
  name?: string;
  plane?: HeadlessSketchPlaneSpec;
  planeOffset?: number;
  planeReversed?: boolean;
  profile?: HeadlessSketchProfile;
  entities?: HeadlessSketchEntityInput[];
  entityIds?: string[];
  removeEntityIds?: string[];
  constraints?: HeadlessSketchConstraintInput[];
  updates?: HeadlessSketchConstraintUpdateInput[];
  constraintIds?: string[];
  removeConstraintIds?: string[];
  solve?: boolean;
  allowOverConstrained?: boolean;
}

export type HeadlessSurfaceContinuity = 'C0' | 'G1' | 'G2';

export type HeadlessSurfaceEdgeRef =
  | {
      kind: 'EDGE';
      selector: SemanticTopoSelector;
      featureId?: HeadlessFeatureTargetRef;
    }
  | {
      kind: 'SKETCH_ENTITY';
      sketchId: HeadlessFeatureTargetRef;
      entityId: string;
    };

export interface HeadlessSurfaceExtrudeOperation {
  type: 'SURFACE_EXTRUDE';
  featureId?: string;
  sketchId?: string;
  name?: string;
  plane?: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  depth: number;
  depth2?: number;
  isSymmetric?: boolean;
  isReversed?: boolean;
  draftAngle?: number;
}

export interface HeadlessSurfaceRevolveOperation {
  type: 'SURFACE_REVOLVE';
  featureId?: string;
  sketchId?: string;
  name?: string;
  plane?: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  axis: HeadlessRevolveAxisSpec;
  angle?: number;
  isReversed?: boolean;
}

export interface HeadlessSurfaceSweepOperation {
  type: 'SURFACE_SWEEP';
  featureId?: string;
  profileSketchId?: string;
  name?: string;
  profilePlane: HeadlessSketchPlaneSpec;
  profile: HeadlessSketchProfile;
  path: HeadlessSweepPathSpec;
  orientationMode?: HeadlessSweepOrientationMode;
  binormalVector?: Vector3D;
  transitionMode?: HeadlessSweepTransitionMode;
  twistAngleDeg?: number;
  autoAlignProfile?: boolean;
  flipNormal?: boolean;
}

export interface HeadlessSurfaceLoftOperation {
  type: 'SURFACE_LOFT';
  featureId?: string;
  name?: string;
  sections: HeadlessLoftSectionSpec[];
  isRuled?: boolean;
  isClosed?: boolean;
  seamlessClosed?: boolean;
  useSmoothing?: boolean;
  stationDensity?: number;
  tolerance?: number;
}

export interface HeadlessSurfaceFillBoundaryInput {
  edgeRef: HeadlessSurfaceEdgeRef;
  continuity?: HeadlessSurfaceContinuity;
  supportFace?: SemanticTopoSelector;
}

export interface HeadlessSurfaceFillOperation {
  type: 'SURFACE_FILL';
  featureId?: string;
  name?: string;
  boundaries: HeadlessSurfaceFillBoundaryInput[];
  passingPoints?: Vector3D[];
  degree?: number;
  nbPtsOnCur?: number;
  nbIter?: number;
}

export interface HeadlessSurfaceSewOperation {
  type: 'SURFACE_SEW';
  featureId?: string;
  name?: string;
  surfaceFeatureIds: HeadlessFeatureTargetRef[];
  tolerance?: number;
  tryFormSolid?: boolean;
}

export type HeadlessSurfaceTrimToolSpec =
  | { kind: 'SURFACE'; surfaceFeatureId: HeadlessFeatureTargetRef }
  | { kind: 'DEFAULT_PLANE'; planeId: HeadlessDefaultPlaneId; offset?: number; reversed?: boolean }
  | { kind: 'DATUM_PLANE'; planeId: HeadlessFeatureTargetRef; offset?: number; reversed?: boolean }
  | { kind: 'SKETCH'; plane: HeadlessSketchPlaneSpec; profile: HeadlessSketchProfile };

export interface HeadlessSurfaceTrimOperation {
  type: 'SURFACE_TRIM';
  featureId?: string;
  name?: string;
  targetSurfaceFeatureId: HeadlessFeatureTargetRef;
  tool: HeadlessSurfaceTrimToolSpec;
  keepSeedPoint?: Vector3D;
  keepRegionIndex?: number;
  isReversed?: boolean;
}

export interface HeadlessSurfaceOffsetOperation {
  type: 'SURFACE_OFFSET';
  featureId?: string;
  name?: string;
  sourceFeatureId?: HeadlessFeatureTargetRef;
  targetFaces: SemanticTopoSelector[];
  offsetDistance: number;
  isReversed?: boolean;
}

export interface HeadlessPartingLineOperation {
  type: 'PARTING_LINE';
  featureId?: HeadlessFeatureTargetRef;
  pullDirection: HeadlessDraftPullDirectionSpec;
  reversePullDirection?: boolean;
  angleToleranceDeg?: number;
  edgeTargets?: SemanticTopoSelector[];
}

export type HeadlessPartingSurfaceMode = 'AUTO_PARTING_LINE' | 'PLANAR' | 'RULED_EXTEND';

export interface HeadlessPartingSurfaceOperation {
  type: 'PARTING_SURFACE';
  featureId?: HeadlessFeatureTargetRef;
  name?: string;
  mode?: HeadlessPartingSurfaceMode;
  pullDirection?: HeadlessDraftPullDirectionSpec;
  reversePullDirection?: boolean;
  partingPlane?: HeadlessSketchPlaneSpec;
  edgeTargets?: SemanticTopoSelector[];
  extensionDistance?: number;
  angleToleranceDeg?: number;
}

export interface HeadlessMoldBlockMargin {
  x?: number;
  y?: number;
  z?: number;
  uniform?: number;
}

export interface HeadlessCoreCavityOperation {
  type: 'CORE_CAVITY';
  featureId?: HeadlessFeatureTargetRef;
  name?: string;
  pullDirection: HeadlessDraftPullDirectionSpec;
  reversePullDirection?: boolean;
  partingPlane?: HeadlessSketchPlaneSpec;
  partingElevation?: number;
  edgeTargets?: SemanticTopoSelector[];
  blockMargin?: HeadlessMoldBlockMargin;
  angleToleranceDeg?: number;
}

/** Part Headless 幾何操作聯合型別 */
export type HeadlessOperation =
  | HeadlessFilletOperation
  | HeadlessChamferOperation
  | HeadlessThickSolidOperation
  | HeadlessPadOperation
  | HeadlessPocketOperation
  | HeadlessRevolveOperation
  | HeadlessGrooveOperation
  | HeadlessHoleOperation
  | HeadlessDraftOperation
  | HeadlessLoftOperation
  | HeadlessSweepOperation
  | HeadlessPatternOperation
  | HeadlessDatumPlaneOperation
  | HeadlessDatumLineOperation
  | HeadlessDatumPointOperation
  | HeadlessHelixOperation
  | HeadlessRibOperation
  | HeadlessBooleanOperation
  | HeadlessSplitOperation
  | HeadlessMirrorOperation
  | HeadlessMeasureOperation
  | HeadlessClearanceOperation
  | HeadlessDraftAnalysisOperation
  | HeadlessGlobalVariableOperation
  | HeadlessSketchOperation
  | HeadlessSurfaceExtrudeOperation
  | HeadlessSurfaceRevolveOperation
  | HeadlessSurfaceSweepOperation
  | HeadlessSurfaceLoftOperation
  | HeadlessSurfaceFillOperation
  | HeadlessSurfaceSewOperation
  | HeadlessSurfaceTrimOperation
  | HeadlessSurfaceOffsetOperation
  | HeadlessPartingLineOperation
  | HeadlessPartingSurfaceOperation
  | HeadlessCoreCavityOperation
  | HeadlessExportOperation
  | HeadlessEditFeatureOperation
  | HeadlessSuppressOperation
  | HeadlessUnsuppressOperation
  | HeadlessDeleteFeatureOperation;

/** 步驟間引用前步結果之 $ref 表達式，例如 { "$ref": "step1.instanceId" } */
export interface HeadlessRefExpression {
  $ref: string;
}

export interface HeadlessAsmCreateOperation {
  type: 'ASM_CREATE';
  name?: string;
}

export interface HeadlessAsmInsertPrimitiveSource {
  kind: 'PRIMITIVE';
  spec: AssemblyPrimitiveSpec;
}

export interface HeadlessAsmInsertPartJsonSource {
  kind: 'PART_JSON';
  name?: string;
  operations: ReadonlyArray<HeadlessOperation | AICommandEnvelope>;
}

export interface HeadlessAsmInsertExistingSource {
  kind: 'EXISTING';
  contentHash: string;
}

export type HeadlessAsmInsertSource =
  | HeadlessAsmInsertPrimitiveSource
  | HeadlessAsmInsertPartJsonSource
  | HeadlessAsmInsertExistingSource;

export interface HeadlessAsmInsertOperation {
  type: 'ASM_INSERT';
  name?: string;
  fixed?: boolean;
  initialTransform?: Placement | Matrix4x4;
  color?: [number, number, number];
  source: HeadlessAsmInsertSource;
}

export type HeadlessAsmQueryEntityKind = 'face' | 'edge' | 'axis' | 'vertex';

export type HeadlessAsmExtremeBy = 'minX' | 'maxX' | 'minY' | 'maxY' | 'minZ' | 'maxZ';

export interface HeadlessAsmQueryEntitiesOperation {
  type: 'ASM_QUERY_ENTITIES';
  instanceId: string;
  kind?: HeadlessAsmQueryEntityKind;
  normalHint?: Vector3D;
  extremeBy?: HeadlessAsmExtremeBy;
  surfaceType?: AssemblyDatumKind;
  radiusRange?: [number, number];
}

export interface HeadlessAsmSemanticMateTarget {
  instanceId: string;
  selector: SemanticTopoSelector;
}

export type HeadlessAsmMateTargetInput = MateTarget | HeadlessAsmSemanticMateTarget;

export interface HeadlessAsmAddMateOperation {
  type: 'ASM_ADD_MATE';
  name?: string;
  mateType: MateType;
  targetA: HeadlessAsmMateTargetInput;
  targetB: HeadlessAsmMateTargetInput;
  alignment?: MateAlignment;
  value?: number;
  lockRotation?: boolean;
  targetA2?: HeadlessAsmMateTargetInput;
  targetB2?: HeadlessAsmMateTargetInput;
  symmetryPlane?: HeadlessAsmMateTargetInput;
  widthMode?: WidthMateMode;
  limitMin?: number;
  limitMax?: number;
  gearRatio?: number;
  screwPitch?: number;
}

export interface HeadlessAsmRemoveMateOperation {
  type: 'ASM_REMOVE_MATE';
  mateId: string;
}

export interface HeadlessAsmFixOperation {
  type: 'ASM_FIX';
  instanceId: string;
  fixed: boolean;
}

export interface HeadlessAsmSnapshotOperation {
  type: 'ASM_SNAPSHOT';
  bomMode?: AssemblyBomMode;
}

export interface HeadlessAsmCheckInterferenceOperation {
  type: 'ASM_CHECK_INTERFERENCE';
  scope?: 'all' | string[];
  treatCoincidenceAsInterference?: boolean;
  minClearance?: number;
  fuzzyToleranceMm?: number;
  includeMesh?: boolean;
  timeoutMs?: number;
}

export interface HeadlessAsmCheckClearanceOperation {
  type: 'ASM_CHECK_CLEARANCE';
  scope?: 'all' | string[];
  minClearance?: number;
  fuzzyToleranceMm?: number;
  timeoutMs?: number;
}

export interface HeadlessAsmExportOperation {
  type: 'ASM_EXPORT';
  format: HeadlessExportFormat;
  schema?: 'AP214' | 'AP242';
  filename?: string;
  delivery?: HeadlessExportDelivery;
  download?: boolean;
}

export type HeadlessAsmExplodeAction =
  | 'UPSERT'
  | 'SET_PROGRESS'
  | 'ACTIVATE'
  | 'REMOVE'
  | 'EVALUATE';

export interface HeadlessAsmExplodeStepInput {
  stepId?: string;
  name?: string;
  instanceIds: string[];
  translation: Vector3D;
  radialOrigin?: Vector3D;
  radialAxis?: Vector3D;
  radialDistance?: number;
  rotationAxis?: Vector3D;
  rotationAngleDeg?: number;
}

export interface HeadlessAsmExplodeOperation {
  type: 'ASM_EXPLODE';
  action: HeadlessAsmExplodeAction;
  viewId?: string | null;
  name?: string;
  steps?: HeadlessAsmExplodeStepInput[];
  activate?: boolean;
  progress?: number;
}

export type HeadlessAssemblyOperation =
  | HeadlessAsmCreateOperation
  | HeadlessAsmInsertOperation
  | HeadlessAsmQueryEntitiesOperation
  | HeadlessAsmAddMateOperation
  | HeadlessAsmRemoveMateOperation
  | HeadlessAsmFixOperation
  | HeadlessAsmSnapshotOperation
  | HeadlessAsmCheckInterferenceOperation
  | HeadlessAsmCheckClearanceOperation
  | HeadlessAsmExplodeOperation
  | HeadlessAsmExportOperation;

export type HeadlessAssemblyOperationType = HeadlessAssemblyOperation['type'];

export type HeadlessAnyOperation = HeadlessOperation | HeadlessAssemblyOperation;

export interface AICommandEnvelope {
  schemaVersion: '1.0';
  commandId: string;
  baseRevision: HeadlessRevisionId;
  mode: HeadlessCommandMode;
  bodyId?: string;
  /** 可選，未來支援引用已驗收之 preview */
  previewId?: string;
  operation: HeadlessOperation;
}

export interface AIAssemblyCommandEnvelope {
  schemaVersion: '1.0';
  commandId: string;
  baseRevision: HeadlessRevisionId;
  mode: HeadlessCommandMode;
  bodyId?: string;
  previewId?: string;
  operation: HeadlessAssemblyOperation;
}

export type AIAnyCommandEnvelope = AICommandEnvelope | AIAssemblyCommandEnvelope;

export const HEADLESS_ERROR_CODES = [
  'SCHEMA_VALIDATION_ERROR',
  'REVISION_CONFLICT',
  'BODY_NOT_FOUND',
  'BASE_SOLID_MISSING',
  'TOPO_REF_MISSING',
  'TOPO_REF_AMBIGUOUS',
  'PRECHECK_FAILED',
  'KERNEL_EXECUTION_FAILED',
  'EVIDENCE_GATE_FAILED',
  'ROLLBACK_FAILED',
  'INSTANCE_NOT_FOUND',
  'MATE_NOT_FOUND',
  'MATE_CONFLICT',
  'REF_RESOLUTION_ERROR',
  'LOFT_SECTIONS_INVALID',
  'LOFT_KERNEL_FAILED',
  'SWEEP_PATH_INVALID',
  'SWEEP_KERNEL_FAILED',
  'PATTERN_PARAMS_INVALID',
  'PATTERN_SOURCE_NOT_FOUND',
  'PATTERN_KERNEL_FAILED',
  'FEATURE_NOT_FOUND',
  'FEATURE_HAS_DEPENDENTS',
  'EDIT_PARAMS_INVALID',
  'EXPORT_FAILED',
  'DATUM_PARAMS_INVALID',
  'DATUM_REF_NOT_FOUND',
  'HELIX_PARAMS_INVALID',
  'HELIX_KERNEL_FAILED',
  'RIB_PARAMS_INVALID',
  'RIB_KERNEL_FAILED',
  'BOOLEAN_TARGET_NOT_FOUND',
  'BOOLEAN_KERNEL_FAILED',
  'SPLIT_TOOLS_INVALID',
  'SPLIT_KERNEL_FAILED',
  'MIRROR_PARAMS_INVALID',
  'MIRROR_KERNEL_FAILED',
  'MEASURE_TARGETS_INVALID',
  'MEASURE_KERNEL_FAILED',
  'CLEARANCE_TARGETS_INVALID',
  'CLEARANCE_KERNEL_FAILED',
  'DRAFT_ANALYSIS_PARAMS_INVALID',
  'DRAFT_ANALYSIS_FAILED',
  'EXPLODE_PARAMS_INVALID',
  'EXPLODE_VIEW_NOT_FOUND',
  'VARIABLE_NAME_INVALID',
  'VARIABLE_NOT_FOUND',
  'VARIABLE_EXPRESSION_INVALID',
  'SKETCH_NOT_FOUND',
  'SKETCH_PARAMS_INVALID',
  'SKETCH_SOLVE_FAILED',
  'SURFACE_PARAMS_INVALID',
  'SURFACE_NOT_FOUND',
  'SURFACE_KERNEL_FAILED',
  'MOLD_PARAMS_INVALID',
  'MOLD_KERNEL_FAILED',
] as const;

export type HeadlessErrorCode = (typeof HEADLESS_ERROR_CODES)[number];

export interface HeadlessValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface HeadlessError {
  code: HeadlessErrorCode;
  message: string;
  issues?: HeadlessValidationIssue[];
  details?: Record<string, unknown>;
}

export interface RevisionSnapshotMeta {
  revision: HeadlessRevisionId;
  parentRevision: HeadlessRevisionId | null;
  commandId: string | null;
  docHash: string;
  timestampIso: string;
}

export interface BRepEvidenceMetrics {
  isValid: boolean;
  solidCount: number;
  shellCount: number;
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  volume: number;
  surfaceArea: number;
  boundingBox: BoundingBox3D | null;
  hasNaNGeometry?: boolean;
  isClosed?: boolean;
  watertight?: boolean;
  freeEdgeCount?: number;
  surfaceTypeCounts?: Partial<Record<SurfaceType, number>>;
  curveTypeCounts?: Partial<Record<CurveType, number>>;
}

export interface BRepEdgeTopologySummary {
  totalUniqueEdges: number;
  degeneratedEdgesSkipped: number;
  seamEdgesDetected: number;
  manifoldEdges: number;
  openEdges: number;
  sameOrientationEdges: number;
  nonManifoldEdges: number;
}

export interface BRepVertexTopologySummary {
  totalUniqueVertices: number;
  pinchVertices: number;
}

export interface BRepCrossSolidContactSummary {
  checked: boolean;
  sharedEdgesAcrossSolids: number;
  sharedVerticesAcrossSolids: number;
  hasZeroThicknessContact: boolean;
}

export interface BRepEvidenceDelta {
  solidCountDelta: number;
  shellCountDelta: number;
  faceCountDelta: number;
  edgeCountDelta: number;
  vertexCountDelta: number;
  volumeDelta: number;
  volumeDeltaRatio: number | null;
  surfaceAreaDelta: number;
  surfaceAreaDeltaRatio: number | null;
  boundingBoxChanged: boolean;
  newCurvedFaceCount?: number;
  newSurfaceTypes?: SurfaceType[];
  removedSurfaceTypes?: SurfaceType[];
}

export interface BRepEvidenceCheck {
  name: string;
  passed: boolean;
  expected?: string;
  actual?: string;
  message?: string;
}

export interface BRepEvidenceReport {
  passed: boolean;
  operationType: HeadlessOperation['type'];
  before: BRepEvidenceMetrics;
  after: BRepEvidenceMetrics;
  delta: BRepEvidenceDelta;
  checks: BRepEvidenceCheck[];
  warnings: string[];
  failureReasons: string[];
  /** 下列欄位供單形體 Evidence 擷取與 Gate 評估直接讀取（向下相容 Step 1.1） */
  valid?: boolean;
  brepValid?: boolean;
  isEmpty?: boolean;
  reasons?: string[];
  solidCount?: number;
  shellCount?: number;
  faceCount?: number;
  edgeCount?: number;
  vertexCount?: number;
  volume?: number;
  surfaceArea?: number;
  boundingBox?: BoundingBox3D | null;
  surfaceTypeCounts?: Partial<Record<SurfaceType, number>>;
  curvedFaceCount?: number;
  edgeSummary?: BRepEdgeTopologySummary;
  vertexSummary?: BRepVertexTopologySummary;
  crossSolidContact?: BRepCrossSolidContactSummary;
}

export interface SemanticResolveCandidate {
  localIndex: number;
  subType: SemanticSubShapeType;
  persistentId?: string;
  sourceFeatureId?: string;
  score: number;
  lengthOrArea?: number;
  centroid?: Vector3D;
  directionOrNormal?: Vector3D;
  curveType?: CurveType;
  surfaceType?: SurfaceType;
  distanceToPoint?: number;
  matchReasons: string[];
}

export interface SemanticResolveOutcome {
  ok: boolean;
  status?: 'MATCHED' | 'AMBIGUOUS' | 'MISSING';
  selector: SemanticTopoSelector;
  resolved: SemanticResolveCandidate[];
  matchedRefs?: TopoSubShapeRef[];
  candidates?: SemanticResolveCandidate[];
  errorCode?: 'TOPO_REF_MISSING' | 'TOPO_REF_AMBIGUOUS';
  message?: string;
}

export interface HeadlessTransactionResult {
  ok: boolean;
  mode: HeadlessCommandMode;
  commandId: string;
  operationType?: HeadlessAnyOperation['type'];
  baseRevision: HeadlessRevisionId;
  newRevision: HeadlessRevisionId;
  featureId?: string;
  previewId?: string;
  resolvedTargets?: SemanticResolveOutcome[];
  evidence?: BRepEvidenceReport;
  /** 組合件指令（ASM_*）或擴充指令之結構化回傳載荷（亦供 $ref 參照） */
  data?: Record<string, unknown>;
  error?: HeadlessError;
  rolledBack: boolean;
}

export interface HeadlessBatchOptions {
  /** 任一步驟失敗時是否整批回滾至 startRevision（預設 true） */
  atomic?: boolean;
  /** 是否自動將後續步驟之 baseRevision 串接為前一步成功 COMMIT 的 newRevision（預設 true） */
  autoChainRevision?: boolean;
}

export interface HeadlessBatchResult {
  ok: boolean;
  startRevision: HeadlessRevisionId;
  finalRevision: HeadlessRevisionId;
  rolledBack: boolean;
  failedStepIndex?: number;
  results: HeadlessTransactionResult[];
  error?: HeadlessError;
}

export interface HeadlessRollbackResult {
  ok: boolean;
  revision: HeadlessRevisionId;
  evidence?: BRepEvidenceReport;
  error?: {
    code: HeadlessErrorCode;
    message: string;
  };
}

export interface HeadlessTopoSubShapeSummary {
  localIndex: number;
  persistentId: string;
  subType: SemanticSubShapeType;
  surfaceType?: SurfaceType;
  curveType?: CurveType;
  areaOrLength: number;
  centroid: Vector3D;
  normalOrDirection?: Vector3D;
}

export interface HeadlessModelInspectionOptions {
  maxFaces?: number;
  maxEdges?: number;
  includeEvidence?: boolean;
}

export interface HeadlessModelInspection {
  revision: HeadlessRevisionId;
  bodyId: string;
  tipFeatureId: string;
  evidence?: BRepEvidenceReport;
  faceCount: number;
  edgeCount: number;
  faces: HeadlessTopoSubShapeSummary[];
  edges: HeadlessTopoSubShapeSummary[];
  truncatedFaces: boolean;
  truncatedEdges: boolean;
}

export type HeadlessAuditAction = 'INIT' | 'PREVIEW' | 'COMMIT' | 'ROLLBACK';

export interface HeadlessAuditEvidenceSummary {
  valid: boolean;
  solidCount: number;
  faceCount: number;
  volume: number;
  volumeDelta: number;
}

export interface HeadlessAuditLogEntry {
  /** 1-based 單調遞增序號 */
  seq: number;
  timestampIso: string;
  action: HeadlessAuditAction;
  commandId?: string;
  operationType?: HeadlessOperation['type'];
  baseRevision: HeadlessRevisionId;
  newRevision: HeadlessRevisionId;
  ok: boolean;
  rolledBack: boolean;
  errorCode?: HeadlessErrorCode;
  durationMs: number;
  evidenceSummary?: HeadlessAuditEvidenceSummary;
}
