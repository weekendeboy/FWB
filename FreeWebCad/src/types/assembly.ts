import type { BoundingBox3D, Matrix4x4, Placement, Quaternion, Vector3D } from './math';
import type { TopoShapeType, TopoSubShapeRef } from './tnp';
import type { DocumentTree } from './document';
import type { TransferableMeshPayload } from './worker-rpc';

export type InstanceLoadState = 'RESOLVED' | 'LIGHTWEIGHT' | 'SUPPRESSED';

export type InstanceDofStatus =
  | 'FIXED'
  | 'FULLY_DEFINED'
  | 'UNDER_DEFINED'
  | 'OVER_DEFINED'
  | 'BROKEN_REF';

export type MateAlignment = 'ALIGNED' | 'ANTI_ALIGNED' | 'CLOSEST';

export type MateSolveStatus = 'OK' | 'REDUNDANT' | 'CONFLICT' | 'BROKEN_REF' | 'SUPPRESSED';

export type AssemblyDatumKind =
  | 'PLANE'
  | 'CYLINDER'
  | 'CONE'
  | 'SPHERE'
  | 'LINE'
  | 'CIRCLE'
  | 'VERTEX'
  | 'DATUM_PLANE'
  | 'DATUM_AXIS'
  | 'DATUM_POINT';

/**
 * 零件局部座標系下的解析幾何基準實體（供 6-DOF 求解、SmartMate 與 Headless 語意查詢）
 */
export interface AssemblyDatumEntity {
  id: string;
  subType: TopoShapeType;
  kind: AssemblyDatumKind;
  localIndex: number;
  origin: Vector3D;
  direction?: Vector3D;
  uDir?: Vector3D;
  vDir?: Vector3D;
  radius?: number;
  semiAngle?: number;
  areaOrLength: number;
  subShapeRef: TopoSubShapeRef;
  adjacentPlaneOrigin?: Vector3D;
  adjacentPlaneNormal?: Vector3D;
}

export type AssemblyPartSourceFormat = 'WCAD' | 'STEP' | 'PRIMITIVE' | 'ACTIVE_PART';

export type AssemblyPrimitiveSpec =
  | {
      kind: 'box';
      width: number;
      height: number;
      depth: number;
    }
  | {
      kind: 'cylinder';
      radius: number;
      height: number;
    }
  | {
      kind: 'plateWithHole';
      width: number;
      height: number;
      thickness: number;
      holeRadius: number;
      holeOffsetX?: number;
      holeOffsetZ?: number;
    };

/**
 * 內容尋址之組合件零件原型（依 SHA-256 去重共享幾何與 B-Rep）
 */
export interface AssemblyLocalMassProps {
  volume: number; // mm^3
  surfaceArea: number; // mm^2
  localCenterOfMass: Vector3D; // mm (prototype local frame)
  /** Unit-density inertia tensor at local COM: [Ixx, Iyy, Izz, Ixy, Ixz, Iyz] (mm^5, products as -∫xy dV) */
  unitInertiaTensor: [number, number, number, number, number, number];
}

export interface AssemblyMassPropertiesReport {
  totalMassKg: number;
  totalVolumeMm3: number;
  totalSurfaceAreaMm2: number;
  centerOfMassMm: Vector3D;
  /** World-frame inertia tensor at assembly COM: [Ixx, Iyy, Izz, Ixy, Ixz, Iyz] (kg·mm^2, products as -∫xy dm) */
  inertiaTensorAtCom: [number, number, number, number, number, number];
  /** Principal moments sorted ascending [I1, I2, I3] (kg·mm^2) */
  principalMoments: [number, number, number];
  /** Orthonormal unit eigenvectors corresponding to principalMoments */
  principalAxes: [Vector3D, Vector3D, Vector3D];
  includedInstanceCount: number;
  skippedInstanceIds: string[];
}

export interface SectionPlaneConfig {
  id: string;
  enabled: boolean;
  /** Unit normal pointing toward the retained (visible) side or clipped side; clipped side is dot(p, n) + offset < 0 */
  normal: Vector3D;
  offset: number;
  flipped?: boolean;
  color?: string;
}

export type InterferenceClassification =
  | 'INTERFERENCE'
  | 'TOUCHING'
  | 'CLEAR'
  | 'TIMEOUT_FALLBACK'
  | 'ERROR';

export interface InterferencePairReport {
  instance1Id: string;
  instance2Id: string;
  classification: InterferenceClassification;
  hasCollision: boolean;
  volumeMm3: number;
  surfaceAreaMm2: number;
  effectiveThicknessMm: number;
  centroid?: Vector3D;
  clearanceMm?: number;
  closestPoint1?: Vector3D;
  closestPoint2?: Vector3D;
  timedOut?: boolean;
  degradedNote?: string;
  interferenceMesh?: TransferableMeshPayload;
}

export interface AssemblyInterferenceReport {
  ok: boolean;
  pairs: InterferencePairReport[];
  interferenceCount: number;
  touchingCount: number;
  timeoutCount: number;
  broadPhaseCandidateCount: number;
  elapsedMs: number;
}

export interface AssemblyPartPrototype {
  partId: string;
  contentHash: string;
  name: string;
  sourceFormat?: AssemblyPartSourceFormat;
  sourceFileName?: string;
  primitiveSpec?: AssemblyPrimitiveSpec;
  document?: DocumentTree;
  boundingBox: BoundingBox3D;
  entityCatalog: AssemblyDatumEntity[];
  meshPayload?: TransferableMeshPayload;
  wcadBytes?: Uint8Array;
  brepBinBytes?: Uint8Array;
  localMassProps?: AssemblyLocalMassProps;
}

export interface AssemblyComponentInstance {
  instanceId: string;
  partDocumentId: string; // 參照之零件檔案 ID (共用同一個 Shape 記憶體)
  name: string;
  placement: Placement; // 實例當前於組裝世界之變換
  transformMatrix: Matrix4x4; // 4x4 矩陣 (Col-Major)
  isFixed: boolean; // 是否固定本體 (Ground/Fix)
  color?: [number, number, number];
  densityKgPerMm3?: number; // 材質密度 (預設鋼材 7.85e-6 kg/mm^3)
  // Phase 4A 擴充欄位 (皆為選填以維持舊呼叫端 100% 相容)
  instancePath?: string[];
  contentHash?: string;
  loadState?: InstanceLoadState;
  isVisible?: boolean;
  isSuppressed?: boolean;
  opacity?: number;
  dofStatus?: InstanceDofStatus;
  remainingDof?: number;
  freeTranslationAxes?: Vector3D[];
  freeRotationAxes?: Vector3D[];
  // Phase 4C 多層子組裝、陣列與 BOM 擴充欄位
  parentSubAssemblyId?: string;
  patternId?: string;
  patternIndex?: number;
  isDrivenPatternInstance?: boolean;
  isReferenceEnvelope?: boolean;
  configurationId?: string;
}

export type MateType =
  | 'COINCIDENT' // 重合 (面-面共面、軸-軸重合、面-線、面-點、點-點)
  | 'CONCENTRIC' // 同軸心 (圓柱面/圓錐面/圓弧/軸)
  | 'PARALLEL' // 平行
  | 'PERPENDICULAR' // 垂直
  | 'TANGENT' // 相切 (面-圓柱、面-球、圓柱-圓柱)
  | 'DISTANCE' // 距離約束
  | 'ANGLE' // 角度約束
  | 'LOCK' // 相對鎖定 (6-DOF)
  | 'WIDTH' // 寬度對中/百分比/間隙結合 (Phase 4B)
  | 'SYMMETRIC' // 三剛體對稱結合 (Phase 4B)
  | 'LIMIT_DISTANCE' // 單/雙邊限位距離 Active-Set (Phase 4B)
  | 'LIMIT_ANGLE' // 單/雙邊限位角度 Active-Set (Phase 4B)
  | 'GEAR' // 齒輪比傳動含連續 Phase Unwrapping (Phase 4B)
  | 'SCREW'; // 螺桿進給含連續 Phase Unwrapping (Phase 4B)

export type WidthMateMode = 'CENTERED' | 'FREE' | 'DIMENSION' | 'PERCENT';

export interface MechanicalMateRef {
  angleA0: number;
  angleB0: number;
  axialDist0: number;
  unwrappedAngleA?: number;
  unwrappedAngleB?: number;
  unwrappedRelAngle?: number;
}

export interface MateTarget {
  instanceId: string;
  subShapeRef: TopoSubShapeRef; // 選定之幾何面、邊、軸或頂點
  instancePath?: string[];
  partId?: string;
  cachedLocalDatum?: AssemblyDatumEntity;
}

export interface AssemblyMate {
  id: string;
  name: string;
  type: MateType;
  entity1: MateTarget;
  entity2: MateTarget;
  value?: number; // 針對距離 (mm) 或角度 (deg) 結合之尺寸值
  isFlipped: boolean; // 反轉法線對齊方向 (Aligned / Anti-Aligned)
  isSuppressed: boolean;
  // Phase 4A 擴充欄位
  alignment?: MateAlignment;
  lockRotation?: boolean;
  status?: MateSolveStatus;
  residual?: number;
  /** LOCK 結合鎖存之相對平移 (於 A 局部座標系) */
  lockedRelPos?: Vector3D;
  /** LOCK 結合鎖存之相對旋轉 (q_rel = q_A^-1 * q_B) */
  lockedRelRot?: Quaternion;
  // Phase 4B 進階與機械結合欄位
  entity1Secondary?: MateTarget;
  entity2Secondary?: MateTarget;
  widthMode?: WidthMateMode;
  symmetryPlane?: MateTarget;
  limitMin?: number;
  limitMax?: number;
  gearRatio?: number;
  screwPitch?: number;
  mechanicalRef?: MechanicalMateRef;
  // Phase 4C 跨零件 TNP 三級容錯欄位
  entity1Broken?: boolean;
  entity2Broken?: boolean;
  tnpWarningTier?: 2 | 3;
  tnpScore?: number;
  tnpMessage?: string;
}

export type CrossPartTnpTier = 1 | 2 | 3;

export interface CrossPartTnpTargetResult {
  slot: 1 | 2;
  tier: CrossPartTnpTier;
  score: number;
  matchedEntityId?: string;
  reason: string;
}

export interface CrossPartTnpMateResult {
  mateId: string;
  mateName: string;
  worstTier: CrossPartTnpTier;
  targets: CrossPartTnpTargetResult[];
}

export interface CrossPartTnpRepairReport {
  partKey: string;
  tier1Count: number;
  tier2Count: number;
  tier3Count: number;
  mateResults: CrossPartTnpMateResult[];
  brokenInstanceIds: string[];
  updatedMates: AssemblyMate[];
}

export type ComponentPatternType = 'LINEAR' | 'CIRCULAR' | 'FEATURE_DRIVEN';

export interface ComponentPatternNode {
  patternId: string;
  name: string;
  type: ComponentPatternType;
  seedInstanceIds: string[];
  isSuppressed?: boolean;
  skippedIndices: number[];
  // LINEAR
  direction?: Vector3D;
  spacing?: number;
  count?: number;
  direction2?: Vector3D;
  spacing2?: number;
  count2?: number;
  // CIRCULAR
  axisOrigin?: Vector3D;
  axisDirection?: Vector3D;
  angleStepDeg?: number;
  equalSpacing?: boolean;
  // FEATURE_DRIVEN
  featureTransforms?: Matrix4x4[];
}

export interface ExplodeStep {
  stepId: string;
  name: string;
  instanceIds: string[];
  translation: Vector3D;
  radialOrigin?: Vector3D;
  radialAxis?: Vector3D;
  radialDistance?: number;
  rotationAxis?: Vector3D;
  rotationAngleDeg?: number;
}

export interface ExplodedView {
  viewId: string;
  name: string;
  steps: ExplodeStep[];
}

export type AssemblyBomMode = 'TOP_LEVEL' | 'PARTS_ONLY' | 'INDENTED';

export interface AssemblyBomRow {
  itemNumber: string;
  level: number;
  kind: 'PART' | 'SUBASSEMBLY';
  id: string;
  name: string;
  partId?: string;
  configurationId?: string;
  contentHash?: string;
  quantity: number;
  unitMassKg?: number;
  totalMassKg?: number;
  instanceIds: string[];
}

export interface AssemblyBomReport {
  mode: AssemblyBomMode;
  assemblyName: string;
  rows: AssemblyBomRow[];
  totalPartCount: number;
  excludedSuppressedCount: number;
  excludedEnvelopeCount: number;
}

export interface AssemblySubAssemblyNode {
  subAssemblyId: string;
  name: string;
  mode: 'RIGID' | 'FLEXIBLE';
  childInstanceIds: string[];
  childSubAssemblyIds: string[];
  placement: Placement;
  transformMatrix: Matrix4x4;
  // Phase 4C 擴充欄位
  parentSubAssemblyId?: string;
  isFixed?: boolean;
  isSuppressed?: boolean;
  isVisible?: boolean;
  instancePath?: string[];
}

export interface AssemblyPartIndexEntry {
  partId: string;
  contentHash: string;
  name: string;
  sourceFormat?: AssemblyPartSourceFormat;
  sourceFileName?: string;
  primitiveSpec?: AssemblyPrimitiveSpec;
}

export interface AssemblyDocument {
  version: '1.0.0';
  id: string;
  name: string;
  unit: 'MMGS' | 'IPS';
  upAxis: 'Y';
  instances: AssemblyComponentInstance[];
  subAssemblies: AssemblySubAssemblyNode[];
  mates: AssemblyMate[];
  partIndex: Record<string, AssemblyPartIndexEntry>;
  // Phase 4C 擴充欄位 (選填以相容舊版 .wcasm)
  patterns?: ComponentPatternNode[];
  explodedViews?: ExplodedView[];
  activeExplodedViewId?: string | null;
  explodeProgress?: number;
}

export interface InstanceDofReport {
  instanceId: string;
  status: InstanceDofStatus;
  remainingDof: number;
  freeTranslationAxes: Vector3D[];
  freeRotationAxes: Vector3D[];
}

export interface AssemblyDofReport {
  totalDof: number;
  status: 'SOLVED' | 'UNDER_DEFINED' | 'FULLY_DEFINED' | 'OVERCONSTRAINED_CONFLICT' | 'SINGULAR';
  instances: Record<string, InstanceDofReport>;
  conflictingMateIds: string[];
  redundantMateIds: string[];
  singularMateIds: string[];
  conditionNumber: number;
  rank: number;
  equationCount: number;
  variableCount: number;
}

export type AssemblySolveOverallStatus =
  | 'CONVERGED'
  | 'OVERCONSTRAINED_CONFLICT'
  | 'DID_NOT_CONVERGE'
  | 'SINGULAR';

export interface AssemblySolveRequest {
  instances: AssemblyComponentInstance[];
  mates: AssemblyMate[];
  maxIterations?: number;
  tolerance?: number;
  /** 啟用時對單連通無環開鏈執行閉式快解 */
  enableAnalyticalFastPath?: boolean;
  /** 拖曳模式軟目標 (Phase 4B Soft-Target) */
  softTarget?: {
    instanceId: string;
    localGrabPoint: Vector3D;
    worldTarget: Vector3D;
    weight: number;
  };
  /** 拖曳模式：跳過完整 SVD/QR 與 preAlignMateHemisphere 確保 60 FPS 與連續分支 */
  dragMode?: boolean;
  /** 拖曳期間對非抓持自由度施加的微弱錨定阻尼權重 (預設 1e-4) */
  dampingWeight?: number;
  /** 跨幀連續展開角狀態 (GEAR/SCREW Phase Unwrapping) */
  phaseState?: Record<string, number>;
  /** 是否啟用剛體叢集約簡 (RCR, 預設 true) */
  enableRcr?: boolean;
}

export interface AssemblyPoseUpdate {
  placement: Placement;
  transformMatrix: Matrix4x4;
}

export interface AssemblySolveResponse {
  ok: boolean;
  status: AssemblySolveOverallStatus;
  poses: Record<string, AssemblyPoseUpdate>;
  /** 依 instanceOrder 打包之零拷貝位姿陣列：[px,py,pz,qx,qy,qz,qw] * N */
  instanceOrder: string[];
  packedPoses: Float64Array;
  dofReport: AssemblyDofReport;
  mateStatuses: Record<string, MateSolveStatus>;
  mateResiduals: Record<string, number>;
  conflictingMateIds: string[];
  redundantMateIds: string[];
  maxResidual: number;
  iterations: number;
  conditionNumber: number;
  usedFastPath: boolean;
  phaseState?: Record<string, number>;
  rcrClusterCount?: number;
  rcrReducedVariableCount?: number;
}

export interface SmartMateCandidate {
  datum: AssemblyDatumEntity;
  worldOrigin: Vector3D;
  worldDirection?: Vector3D;
}

export interface SmartMateRecommendation {
  primary: MateType;
  secondary: MateType[];
  isPegInHoleComposite: boolean;
  suggestedAlignment: MateAlignment;
  suggestedDistance?: number;
  suggestedAngleDeg?: number;
  useTempAxisForSecondary?: boolean;
}

export interface InterferenceResult {
  instance1Id: string;
  instance2Id: string;
  hasCollision: boolean;
  interferenceVolume: number; // 干涉體積 (mm³)
  interferenceMeshBuffer?: ArrayBuffer; // 紅色干涉重疊實體之網格
}
