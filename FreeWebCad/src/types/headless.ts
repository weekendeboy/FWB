import type { BoundingBox3D, Vector3D } from './math';
import type { Point2D } from './sketch';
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

export interface HeadlessFilletOperation {
  type: 'FILLET';
  featureId?: string;
  name?: string;
  /** 預留未來擴充 'VARIABLE' */
  mode?: 'CONSTANT';
  /** 圓角半徑（必須 > 0 且為有限數值） */
  radius: number;
  /** 目標拓撲選取器（至少 1 項） */
  targets: SemanticTopoSelector[];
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

export type HeadlessSketchPlaneSpec = HeadlessDefaultPlaneSpec | HeadlessFacePlaneSpec;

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

export type HeadlessSketchProfile =
  | HeadlessRectangleProfile
  | HeadlessCircleProfile
  | HeadlessPolygonProfile;

export interface HeadlessPadOperation {
  type: 'PAD';
  featureId?: string;
  sketchId?: string;
  name?: string;
  plane: HeadlessSketchPlaneSpec;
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
  plane: HeadlessSketchPlaneSpec;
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

/** 預留聯合擴充點（未來可加入 REVOLVE / GROOVE 等） */
export type HeadlessOperation =
  | HeadlessFilletOperation
  | HeadlessChamferOperation
  | HeadlessThickSolidOperation
  | HeadlessPadOperation
  | HeadlessPocketOperation;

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

export type HeadlessErrorCode =
  | 'SCHEMA_VALIDATION_ERROR'
  | 'REVISION_CONFLICT'
  | 'BODY_NOT_FOUND'
  | 'BASE_SOLID_MISSING'
  | 'TOPO_REF_MISSING'
  | 'TOPO_REF_AMBIGUOUS'
  | 'PRECHECK_FAILED'
  | 'KERNEL_EXECUTION_FAILED'
  | 'EVIDENCE_GATE_FAILED'
  | 'ROLLBACK_FAILED';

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
  baseRevision: HeadlessRevisionId;
  newRevision: HeadlessRevisionId;
  featureId?: string;
  previewId?: string;
  resolvedTargets?: SemanticResolveOutcome[];
  evidence?: BRepEvidenceReport;
  error?: HeadlessError;
  rolledBack: boolean;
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
