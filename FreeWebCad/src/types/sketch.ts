import type { Vector3D } from './math';

/**
 * 草圖基準面幾何定義
 * 包含原點 O 與正交規範化三維基底向量 (U, V, N)
 */
export interface SketchPlaneDefinition {
  id: string;
  name: string;
  origin: Vector3D;
  normal: Vector3D; // 法向量 N (長度為 1)
  xDir: Vector3D;   // 草圖 X 軸 U (長度為 1)
  yDir: Vector3D;   // 草圖 Y 軸 V = N × U (長度為 1)
}

export type SketchEntityType =
  | 'POINT'
  | 'LINE'
  | 'CIRCLE'
  | 'ARC'
  | 'SLOT'
  | 'ELLIPSE'
  | 'ARC_OF_ELLIPSE'
  | 'HYPERBOLA'
  | 'ARC_OF_HYPERBOLA'
  | 'PARABOLA'
  | 'ARC_OF_PARABOLA'
  | 'BSPLINE';

export interface BaseSketchEntity {
  id: string;
  type: SketchEntityType;
  isConstruction: boolean; // 是否為建構線
  textGroupId?: string; // 若由草圖向量文字群組 (SketchTextGroup) 自動生成，標記所屬群組 ID 供非破壞性雙向編輯
}

export interface Point2D {
  x: number;
  y: number;
}

export interface SketchPointEntity extends BaseSketchEntity {
  type: 'POINT';
  position: Point2D;
}

export interface SketchLineEntity extends BaseSketchEntity {
  type: 'LINE';
  start: Point2D;
  end: Point2D;
}

export interface SketchCircleEntity extends BaseSketchEntity {
  type: 'CIRCLE';
  center: Point2D;
  radius: number;
}

export interface SketchArcEntity extends BaseSketchEntity {
  type: 'ARC';
  center: Point2D;
  radius: number;
  startAngle: number; // 弧度 (rad，逆時針為正)
  endAngle: number; // 弧度 (rad；掃過角 = ((endAngle - startAngle) mod 2π + 2π) mod 2π，值域 (0, 2π])
}

export interface SketchSlotEntity extends BaseSketchEntity {
  type: 'SLOT';
  center1: Point2D;
  center2: Point2D;
  radius: number;
}

export interface SketchEllipseEntity extends BaseSketchEntity {
  type: 'ELLIPSE';
  center: Point2D;
  majorRadius: number;
  minorRadius: number;
  rotation: number; // 旋轉弧度 (rad)
}

export interface SketchArcOfEllipseEntity extends BaseSketchEntity {
  type: 'ARC_OF_ELLIPSE';
  center: Point2D;
  majorRadius: number;
  minorRadius: number;
  rotation: number; // 旋轉弧度 (rad)
  startAngle: number; // 弧度 (rad，逆時針為正)
  endAngle: number;
}

export interface SketchHyperbolaEntity extends BaseSketchEntity {
  type: 'HYPERBOLA';
  center: Point2D;
  majorRadius: number;
  minorRadius: number;
  rotation: number; // 旋轉弧度 (rad)
}

export interface SketchArcOfHyperbolaEntity extends BaseSketchEntity {
  type: 'ARC_OF_HYPERBOLA';
  center: Point2D;
  majorRadius: number;
  minorRadius: number;
  rotation: number; // 旋轉弧度 (rad)
  startParam: number;
  endParam: number;
}

export interface SketchParabolaEntity extends BaseSketchEntity {
  type: 'PARABOLA';
  vertex: Point2D;
  focalLength: number;
  rotation: number; // 旋轉弧度 (rad)
}

export interface SketchArcOfParabolaEntity extends BaseSketchEntity {
  type: 'ARC_OF_PARABOLA';
  vertex: Point2D;
  focalLength: number;
  rotation: number; // 旋轉弧度 (rad)
  startParam: number;
  endParam: number;
}

export interface SketchBSplineEntity extends BaseSketchEntity {
  type: 'BSPLINE';
  degree: number;
  poles: Point2D[];
  weights?: number[];
  knots?: number[];
  mults?: number[];
  periodic: boolean;
  showControlPolygon?: boolean;
}

export type SketchEntity =
  | SketchPointEntity
  | SketchLineEntity
  | SketchCircleEntity
  | SketchArcEntity
  | SketchSlotEntity
  | SketchEllipseEntity
  | SketchArcOfEllipseEntity
  | SketchHyperbolaEntity
  | SketchArcOfHyperbolaEntity
  | SketchParabolaEntity
  | SketchArcOfParabolaEntity
  | SketchBSplineEntity;

export type SketchConstraintType =
  | 'COINCIDENT' // 重合
  | 'HORIZONTAL' // 水平
  | 'VERTICAL' // 垂直
  | 'PARALLEL' // 平行
  | 'PERPENDICULAR' // 垂直 (正交)
  | 'TANGENT' // 相切
  | 'CONCENTRIC' // 同心
  | 'EQUAL_LENGTH' // 等長
  | 'EQUAL_RADIUS' // 等半徑
  | 'EQUAL_RADII' // 雙橢圓長短軸等長 / 雙雙曲線等軸
  | 'EQUAL_FOCUS' // 雙拋物線等焦距
  | 'TANGENT_AT_KNOT' // B-Spline 節點切線方向約束
  | 'DISTANCE' // 距離 (點到點 / 點到線)
  | 'DISTANCE_X' // 水平尺寸
  | 'DISTANCE_Y' // 垂直尺寸
  | 'ANGLE' // 角度
  | 'FIXED' // 固定錨定
  | 'POINT_ON_CURVE' // 點在曲線上
  | 'MIDPOINT' // 中點重合
  | 'SYMMETRIC' // 對稱
  | 'ARC_LENGTH' // 圓弧弧長尺寸
  | 'LOCK' // 座標鎖定
  | 'BLOCK' // 圖元全參數硬鎖定
  | 'DIAMETER'; // 直徑約束

export interface ConstraintTarget {
  entityId: string;
  subIndex?: number; // 0: Start, 1: End, 2: Center, -1: Whole body
}

export type CircleDistanceMode = 'CENTER' | 'MIN' | 'MAX';

export interface SketchConstraint {
  id: string;
  name?: string; // 選填，供約束自訂命名
  type: SketchConstraintType;
  targets: ConstraintTarget[];
  value?: number; // 尺寸驅動數值 (公釐 mm 或 角度 deg)
  expression?: string; // 選填，保存使用者輸入的原始算式字串 (如 "Width / 2" 或 "d1 * 1.5")
  valueX?: number; // 選填，供 LOCK 指定鎖定 X 座標
  valueY?: number; // 選填，供 LOCK 指定鎖定 Y 座標
  isDriving: boolean; // 是否為驅動尺寸 (false 表示僅為參考標註)
  isActive?: boolean; // 是否啟用 (預設 true，false 代表停用/抑制該約束)
  isDiameter?: boolean; // 是否為直徑標註 (選填)
  circleDistanceMode?: CircleDistanceMode; // 雙圓距離模式：圓心距 (CENTER)、最小內距 (MIN)、最大外距 (MAX)
  direction?: 1 | -1; // 顯式符號方向 (1: 正向, -1: 反向)
  knotIndex?: number; // 選填，供 TANGENT_AT_KNOT 指定 B-Spline 節點索引
}

export type SketchSolverStatus =
  | 'FULLY_CONSTRAINED'
  | 'UNDER_CONSTRAINED'
  | 'OVER_CONSTRAINED'
  | 'EMPTY'
  | 'FAILED';

export interface SketchSolveResult {
  status: SketchSolverStatus;
  dof: number; // 剩餘自由度 (Degree of Freedom)
  entities: Record<string, SketchEntity>;
  conflictingConstraints: string[]; // 衝突約束 ID
  redundantConstraints: string[]; // 冗餘過定義約束 ID
  partiallyRedundantConstraints?: string[]; // 部分冗餘約束 ID
  // 個別圖元定義狀態映射表：true 代表完全定義 (無自由度，著深黑色)；false 代表欠定義 (具自由度，著亮藍色)
  entityDofMap?: Record<string, boolean>;
}

// 草圖即時拓撲診斷回傳結構
export interface SketchDiagnosticReport {
  openVertices: Point2D[]; // 懸空開放端點 (非建構線端點度數 === 1)
  selfIntersections: Point2D[]; // 自相交異常節點
  overlappingSegments: string[][]; // 共線重疊之線段或重複圖元 ID 對
  degenerateEntities?: string[]; // 零長度或退化極小圖元 ID 清單
  nonManifoldVertices?: Point2D[]; // 分支度數 > 2 之非流形交點
  tJunctions?: Array<{
    endpointTarget: ConstraintTarget;
    hostEntityId: string;
    point: Point2D;
    paramT: number;
  }>; // T-Junction (丁字交點)：端點落在另一線段或圓弧內部中段
  danglingWhiskers?: Array<{
    entityId: string;
    trimEndSubIndex: 0 | 1;
    intersectionPoint: Point2D;
    length: number;
  }>; // 過長穿出毛刺 (Over-shoot Whiskers)：交叉後一端懸空且長度 <= maxWhiskerLength
  canMakeWireFace: boolean; // 是否符合成面流形標準
}

// 數學表達式解析結果契約
export interface MathExpressionResult {
  success: boolean;
  value: number;
  error?: string;
  warning?: string;
}

// 鏡射與陣列參數設定契約
export interface MirrorConfig {
  sourceEntityIds: string[];
  symmetryAxisId: string;
  copy: boolean; // true: 複製鏡射; false: 僅鏡射搬移
}

export interface LinearPatternConfig {
  sourceEntityIds: string[];
  dirX: number;
  dirY: number;
  count: number;
  spacing: number;
  dir2X?: number;
  dir2Y?: number;
  count2?: number;
  spacing2?: number;
}

export interface CircularPatternConfig {
  sourceEntityIds: string[];
  center: Point2D;
  count: number;
  totalAngle: number; // 角度 deg (預設 360)
  equalSpacing?: boolean; // true: 總角度等分 (totalAngle / count); false: 單步增量角度為 totalAngle
}

export type SnapType =
  | 'ORIGIN'
  | 'ENDPOINT'
  | 'MIDPOINT'
  | 'CENTER'
  | 'INTERSECTION'
  | 'GRID'
  | 'ON_ENTITY'
  | 'QUADRANT'
  | 'FOCUS'
  | 'CONTROL_POINT'
  | 'HORIZONTAL'
  | 'VERTICAL'
  | 'TANGENT'
  | 'PERPENDICULAR'
  | 'PARALLEL';

export type SketchToolType =
  | 'SELECT'
  | 'POINT'
  | 'LINE'
  | 'RECT'
  | 'CIRCLE'
  | 'ARC'
  | 'SLOT'
  | 'POLYGON'
  | 'ELLIPSE'
  | 'ARC_OF_ELLIPSE'
  | 'PARABOLA'
  | 'BSPLINE'
  | 'TEXT';

export type SketchTextAlignment = 'LEFT' | 'CENTER' | 'RIGHT';
export type SketchTextFontSource = 'BUILTIN_ISO_SANS' | 'CUSTOM_TTF';

export interface SketchTextGroup {
  id: string;
  text: string;
  origin: Point2D;
  height: number; // 字高 (mm)
  charSpacingFactor?: number; // 字距倍率 (預設 1.0)
  italicAngleDeg?: number; // 傾斜角 (0 或 15°)
  alignment?: SketchTextAlignment;
  angleDeg?: number; // 水平旋轉角
  guideEntityId?: string; // 沿草圖直線/圓弧/圓路徑排字之導引圖元 ID
  reversePath?: boolean; // 翻轉路徑文字方向
  offsetFromGuide?: number; // 距離導引線垂直/徑向偏移 (mm)
  fontSource?: SketchTextFontSource;
  customFontName?: string;
  customFontBase64?: string; // 本機上傳 .ttf 之輕量封裝以便重繪與序列化保留
  generatedEntityIds: string[];
  generatedConstraintIds: string[];
}

export interface SnapInference {
  point: Point2D;
  type: SnapType;
  targetEntityId?: string;
  targetSubIndex?: number;
  secondaryEntityId?: string;
  secondaryTargetId?: string;
  secondaryConstraint?: 'HORIZONTAL' | 'VERTICAL' | 'TANGENT' | 'PERPENDICULAR' | 'PARALLEL';
  quadrantAxis?: 'HORIZONTAL' | 'VERTICAL';
  focusIndex?: 1 | 2;
  poleIndex?: number;
  guideHorizontal?: boolean;
  guideVertical?: boolean;
  guideLine?: { x1: number; y1: number; x2: number; y2: number };
  isSelfAlignment?: boolean; // 是否相對於自身起點 (refPoint)
  isOriginTracking?: boolean; // 是否相對於原點 (0,0) 的追蹤線
}

/**
 * 分層幾何容差配置（禁止以單一硬編碼常數混用於所有幾何層）
 */
export interface GeometryTolerance {
  /** 2D 頂點合併與閉合判定容差 (mm)，預設 1e-3 (1 μm) */
  vertexTolerance: number;
  /** 2D 曲線求交與 T 型交點切分容差 (mm)，預設 1e-4 */
  intersectionTolerance: number;
  /** 曲線離散近似弦高 / 角度容差 (mm)，預設 1e-3 */
  approximationTolerance: number;
  /** OCCT 拓撲與布林運算預留容差 (mm)，預設 1e-4 */
  fuzzyTolerance: number;
}

export const DEFAULT_GEOMETRY_TOLERANCE: GeometryTolerance = {
  vertexTolerance: 1e-3,
  intersectionTolerance: 1e-4,
  approximationTolerance: 1e-3,
  fuzzyTolerance: 1e-4,
};

/**
 * 切分後的單一 2D 輪廓子邊紀錄（保留來源 Sketch Entity 追蹤資訊）
 */
export interface ContourSegmentRef {
  /** 來源原始草圖圖元 ID（含 SLOT 展開前的父圖元 ID） */
  sourceEntityId: string;
  /** 該子邊於原始圖元上的參數起點（LINE 為 t∈[0,1]，ARC/CIRCLE 為弧度角） */
  paramStart: number;
  /** 該子邊於原始圖元上的參數終點 */
  paramEnd: number;
  /** 走訪該迴路時是否反向取用原始幾何 */
  reversed: boolean;
}

/**
 * 解析後的單一封閉面域（Region），表達一個外輪廓與其直接隸屬之內孔
 */
export interface ContourRegion {
  /** 決定性區域 ID（依正規化外環幾何指紋產生，重算穩定） */
  id: string;
  /** 外輪廓所使用之來源草圖 Entity IDs（有序去重） */
  outerContour: string[];
  /** 內部孔洞清單，每個子陣列為一個內孔的來源草圖 Entity IDs */
  innerContours: string[][];
  /** 此區域（外環＋所有直接內孔）使用到的所有原始草圖 Entity IDs */
  sourceEntityIds: string[];
  /** 外輪廓切分後的有序子邊定義（供 OCCT 精確重建幾何邊） */
  outerSegments: ContourSegmentRef[];
  /** 內孔切分後的有序子邊定義（與 innerContours 一一對應） */
  innerSegments: ContourSegmentRef[][];
  /** 外輪廓 2D 離散多邊形（CCW 逆時針） */
  outerPolygon: Point2D[];
  /** 內孔 2D 離散多邊形（CW 順時針） */
  innerPolygons: Point2D[][];
  /** 區域包圍盒 */
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  /** 區域內部代表性取樣點（必嚴格位於外環內且在所有內孔外） */
  interiorPoint: Point2D;
  /** 區域淨面積（外環面積 − 所有直接內孔面積，單位 mm²） */
  area: number;
  /** Bullseye 巢狀偶數層級（0=最外層, 2=孔中島嶼, ...） */
  depth: number;
  isClosed: boolean;
  isValid: boolean;
}

/**
 * 應用層「選擇輪廓」資料契約（供未來 Pad / Pocket / Revolve / Groove 共用）
 */
export interface SelectedContours {
  sketchId: string;
  regions: ContourRegion[];
}

/**
 * ContourResolver 執行選項
 */
export interface ContourResolveOptions {
  /** 自訂幾何容差（未提供欄位自動回退至 DEFAULT_GEOMETRY_TOLERANCE） */
  tolerances?: Partial<GeometryTolerance>;
  /** 依區域 ID 篩選要轉為 OCCT Face 的輪廓子集；未提供時輸出全部合法 Region */
  selectedContourIds?: string[];
  /** 依應用層 SelectedContours 篩選（支援以 region.id 或 interiorPoint 匹配） */
  selectedContours?: SelectedContours;
  /** 是否啟用 ShapeFix_Wire 自動修復非嚴格閉合/排序異常之 Wire，預設 true */
  useShapeFix?: boolean;
}

/**
 * 輪廓解析過程之拓撲診斷報告
 */
export interface ContourResolveDiagnostics {
  /** 未參與任何封閉區域之懸掛線段 / 開放鏈來源 Entity IDs */
  danglingEntityIds: string[];
  /** 偵測到的開放端點座標（度數 === 1） */
  openEndpoints: Point2D[];
  /** 2D 幾何求交切分產生的交點座標（含交叉交點與 T 型交點） */
  intersectionPoints: Point2D[];
  /** 被剔除的退化/零面積迴路數量 */
  droppedDegenerateLoopCount: number;
  /** 經 ShapeFix_Wire 修復的 Wire 數量 */
  repairedWireCount: number;
}

