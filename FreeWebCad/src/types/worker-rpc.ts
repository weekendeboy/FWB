import type { BoundingBox3D, Matrix4x4, Placement, Vector3D } from './math';
import type { DocumentTree } from './document';
import type {
  FeatureNode,
  LoftEndConstraint,
  LoftGuideCurveRef,
  SetbackVertexSpec,
  SolidCatalogEntry,
  SurfaceBoundaryEdgeSpec,
  SurfaceFillBoundaryEdge,
  SurfaceSweepGuideRef,
  ThickSolidFaceOverride,
  VariableFilletEdgeSpec,
} from './features';
import type { TopoSubShapeRef } from './tnp';
import type {
  SketchEntity,
  SketchConstraint,
  SketchSolveResult,
  SketchPlaneDefinition,
  ContourRegion,
  ContourResolveDiagnostics,
} from './sketch';
import type {
  AssemblyComponentInstance,
  AssemblyDatumEntity,
  AssemblyLocalMassProps,
  AssemblyMate,
  AssemblyPrimitiveSpec,
  InterferenceClassification,
  InterferenceResult,
} from './assembly';
import type {
  HeadlessAuditLogEntry,
  HeadlessBatchOptions,
  HeadlessBatchResult,
  HeadlessError,
  HeadlessModelInspection,
  HeadlessModelInspectionOptions,
  HeadlessRevisionId,
  HeadlessRollbackResult,
  HeadlessTransactionResult,
} from './headless';

export interface EvaluatedDatumLinePose {
  origin: Vector3D;
  direction: Vector3D;
}

export interface EvaluatedDatumPointPose {
  position: Vector3D;
}

export interface EvaluatedCoordSystemPose {
  placement: Placement;
  xDir: Vector3D;
  yDir: Vector3D;
  zDir: Vector3D;
}

export interface TnpDiagnosticCandidate {
  index: number;
  persistentId?: string;
  summary: string;
  score: number;
}

export interface TnpFeatureDiagnostic {
  featureId: string;
  refField: string;
  status: 'AMBIGUOUS' | 'MISSING' | 'DELETED';
  message: string;
  candidates: TnpDiagnosticCandidate[];
  sourceVersion: number;
}

/** 特徵預覽與提交共用之幾何驗證三態結果（S5-6） */
export type FeatureCheckStatus = 'PASSED' | 'FAILED' | 'INCOMPLETE';

/** 參與預覽／提交一致性核對與結構化診斷之特徵類別 */
export type FeatureDiagnosticCategory =
  | 'DRAFT'
  | 'SWEEP'
  | 'SURFACE_SWEEP'
  | 'LOFT'
  | 'SURFACE_LOFT'
  | 'FILLET';

/** 特徵預覽／正式提交失敗或未完成時回傳給呼叫端之結構化診斷 */
export interface FeatureValidationDiagnostic {
  featureId?: string;
  featureType: FeatureDiagnosticCategory;
  mode: 'PREVIEW' | 'COMMIT';
  checkStatus: FeatureCheckStatus;
  failureType?: string;
  failedSide?: 'UPPER' | 'LOWER' | 'BOTH';
  failedFaceIds?: Array<string | number>;
  stationIndex?: number;
  stationRange?: {
    startRatio: number;
    endRatio: number;
    startIndex?: number;
    endIndex?: number;
  };
  pathParameter?: number;
  guideIndex?: number;
  worstDeviation?: number;
  incompleteReason?: string;
  reason?: string;
  warnings?: string[];
}

/**
 * DAG 重算時由 TNPEngine 重定位/修復之特徵狀態更新負載
 */
export interface DAGRepairedFeatureUpdate {
  featureId: string;
  repairVersion?: number;
  supportFaceRef?: TopoSubShapeRef;
  plane?: SketchPlaneDefinition;
  referenceFace?: TopoSubShapeRef;
  placement?: Placement;
  origin?: Vector3D;
  direction?: Vector3D;
  position?: Vector3D;
  xDir?: Vector3D;
  yDir?: Vector3D;
  zDir?: Vector3D;
  targetEdges?: TopoSubShapeRef[];
  variableSpecs?: VariableFilletEdgeSpec[];
  openingFaces?: TopoSubShapeRef[];
  faceThicknessOverrides?: ThickSolidFaceOverride[];
  mirrorPlaneRef?: string | TopoSubShapeRef;
  basePlaneOrFaceRef?: TopoSubShapeRef;
  partingEdges?: TopoSubShapeRef[];
  targetFaces?: TopoSubShapeRef[];
  targetSurfaceRef?: TopoSubShapeRef;
  boundaries?: SurfaceFillBoundaryEdge[];
  boundaryRefs?: Array<TopoSubShapeRef | { sketchId: string; entityId: string }>;
  guideEdges?: TopoSubShapeRef[];
  sourceEdgeRefs?: TopoSubShapeRef[];
  directionRef?: string | TopoSubShapeRef;
  profileEdgeRefs?: TopoSubShapeRef[];
  pathEdgeRefs?: TopoSubShapeRef[];
  guideCurveRefs?: SurfaceSweepGuideRef[];
  guideCurves?: LoftGuideCurveRef[];
  startConstraint?: LoftEndConstraint;
  endConstraint?: LoftEndConstraint;
  direction1Curves?: SurfaceBoundaryEdgeSpec[];
  direction2Curves?: SurfaceBoundaryEdgeSpec[];
  setbackVertices?: SetbackVertexSpec[];
  targetSolidKeys?: string[];
}

export type DAGFeatureStatus = 'SUCCESS' | 'FAILED' | 'SUPPRESSED' | 'ROLLED_BACK' | 'PAUSED';

/**
 * DAG 增量重算完成後之元資料 (含最新實體 Tip ID、TNP 修復特徵清單、重算版本與暫停/失敗狀態)
 */
export interface DAGRecomputeMetadata {
  bodyId: string;
  tipFeatureId: string | null;
  repairedFeatures: DAGRepairedFeatureUpdate[];
  featureErrors?: Record<string, string>;
  featureDiagnostics?: Record<string, FeatureValidationDiagnostic>;
  featureStatuses?: Record<string, DAGFeatureStatus>;
  pausedFeatureIds?: Record<string, string>;
  recomputeVersion?: number;
  isGeometryStale?: boolean;
  tnpDiagnostics?: Record<string, TnpFeatureDiagnostic[]>;
  bodyTips?: Record<string, string | null>;
  solidCatalog?: Record<string, SolidCatalogEntry[]>;
  evaluatedDatumLines?: Record<string, EvaluatedDatumLinePose>;
  evaluatedDatumPoints?: Record<string, EvaluatedDatumPointPose>;
  evaluatedCoordSystems?: Record<string, EvaluatedCoordSystemPose>;
}

/** 單一薄殼特徵於本輪重算中透過隔離沙盒執行之診斷遙測紀錄（供診斷與 DF05 驗證） */
export interface ShellSandboxRunTelemetry {
  featureId: string;
  /** 本輪重算截至目前之沙盒執行次數（1-based 序號） */
  runCount: number;
  ok: boolean;
  timedOut: boolean;
  hardTerminated?: boolean;
  cancelled?: boolean;
  failureReason?: ShellSandboxFailureReason;
  errorMessage?: string;
  phaseTimings?: ShellSandboxPhaseTimings;
  totalMs?: number;
}

/** workerPool.recomputeDocumentWithMetadata 回傳之同一輪原子重算結果 */
export interface RecomputeDocumentResult {
  payloads: TransferableMeshPayload[];
  metadata: DAGRecomputeMetadata | null;
  shellSandboxTelemetry?: ShellSandboxRunTelemetry[];
}

export type StepImportHealthStatus = 'HEALTHY_SOLID' | 'HEALED_SOLID' | 'OPEN_SURFACE_FALLBACK';

export interface StepImportHealthReport {
  status: StepImportHealthStatus;
  repaired: boolean;
  solidCount: number;
  shellCount: number;
  faceCount: number;
  freeEdgeCount: number;
  isValid: boolean;
  diagnosticMessage: string;
}

export interface MeshSolidSubRange {
  solidKey: string;
  solidIndex: number;
  faceIndices: number[];
  triangleStart: number;
  triangleCount: number;
}

/** 兩段式網格離散畫質檔位（對齊報告：互動預覽 0.5 rad、靜止高畫質 0.35 rad） */
export type TessellationQualityPreset = 'PREVIEW' | 'QUALITY';

/**
 * 連續圖元區間映射（對應 occt-import-js brep_faces 設計）
 * 嚴格按 first 遞增且互不重疊，支援 O(log F) 二分反查與 O(1) 高亮切片
 */
export interface SubShapePrimitiveRange {
  /** 對應之 0-based 拓撲子圖元編號（FaceIndex 或 EdgeIndex） */
  id: number;
  /** 起始圖元索引（Face 為起始三角形索引；Edge 為起始線段索引） */
  first: number;
  /** 連續包含的圖元數量 */
  count: number;
}

/** 網格離散執行指標（供無頭考卷與效能剖析驗證，不渲染於 UI） */
export interface TessellationMetrics {
  quality: TessellationQualityPreset;
  linearDeflection: number;
  angularDeflection: number;
  diagonalLength: number;
  analyticalNormalFaces: number;
  fallbackNormalFaces: number;
  identityTransformFaces: number;
}

/** 單一網格 payload 之結構化網格品質診斷（可回指原 0-based 拓撲面索引） */
export interface MeshQualityDiagnostics {
  /** 預期存在拓撲面總數 */
  totalFaceCount: number;
  /** 缺少有效三角網格之 0-based 拓撲面索引清單 */
  missingFaceIndices: number[];
  /** 頂點座標或法線出現 NaN / Infinity 之總數量 */
  nonFiniteCount: number;
  /** 含非有限座標／法線之 0-based 拓撲面索引清單 */
  nonFiniteFaceIndices: number[];
  /** 零面積或重複頂點索引之退化三角形數量 */
  degenerateTriangleCount: number;
  /** 含退化三角形之 0-based 拓撲面索引清單 */
  degenerateFaceIndices: number[];
  /** 預期封閉實體之未配對開邊數量（非封閉曲面／線框則為 0） */
  openEdgeCount: number;
  /** 含開邊之 0-based 拓撲面索引清單 */
  openEdgeFaceIndices: number[];
  /** 翻面三角形數量（繞序法向與解析曲面法向相反） */
  flippedTriangleCount: number;
  /** 含翻面三角形之 0-based 拓撲面索引清單 */
  flippedFaceIndices: number[];
  /** 是否對缺陷面與相鄰面執行過局部加密重網格 */
  localRefinementAttempted: boolean;
  /** 實際重網格之 0-based 拓撲面索引清單（含問題面與相鄰面） */
  refinedFaceIndices: number[];
  /** 局部重網格後相鄰面共邊一致性驗證是否通過 */
  sharedEdgeConsistencyVerified: boolean;
  /** 若仍存在缺面或無法修復缺陷則為 true（禁止靜默隱藏） */
  isIncomplete: boolean;
}

/**
 * 轉移所有權回傳主執行緒之三角網格與邊線緩衝區
 * 100% 透過 Transferable ArrayBuffer 零拷貝傳遞，零 JSON 負擔！
 */
export interface TransferableMeshPayload {
  featureId: string;
  bodyKind?: 'SOLID' | 'SURFACE' | 'CURVE';
  boundingBox: BoundingBox3D;
  importHealth?: StepImportHealthReport;
  solidSubRanges?: MeshSolidSubRange[];
  /** 按三角形起始位置嚴格排序之拓撲面區間索引（與 faceIdMap 1:1 等價） */
  faceRanges?: SubShapePrimitiveRange[];
  /** 按線段起始位置嚴格排序之拓撲邊區間索引（與 edgeIdMap 1:1 等價） */
  edgeRanges?: SubShapePrimitiveRange[];
  /** 本次細分採用之偏差參數與法線／快速路徑統計 */
  tessellationMeta?: TessellationMetrics;
  /** 結構化網格品質診斷（缺面、非有限座標、退化三角形、開邊、翻面與局部重網格追蹤） */
  qualityDiagnostics?: MeshQualityDiagnostics;
  /** 預覽或重建期間產出之輕量結構化幾何驗證診斷（含三態 PASSED | FAILED | INCOMPLETE） */
  previewDiagnostic?: FeatureValidationDiagnostic;

  // 1. 表面 Mesh (Face 三角化)
  facePositions: Float32Array; // [x0, y0, z0, x1, y1, z1, ...]
  faceNormals: Float32Array; // [nx0, ny0, nz0, ...]
  faceIndices: Uint32Array; // [i0, i1, i2, ...]
  faceIdMap: Uint32Array; // 每個三角形對應之局部 FaceIndex (供 Raycast 快速辨識實體面)

  // 2. 輪廓與邊界 LineSegments (Edge 走訪)
  edgePositions: Float32Array; // 兩點一線段 [x0, y0, z0, x1, y1, z1, ...]
  edgeIdMap: Uint32Array; // 每個線段對應之局部 EdgeIndex (供 Edge 拾取高亮)

  // 3. 關鍵頂點 (Vertex Points)
  vertexPositions: Float32Array; // [x, y, z, ...]
}

/** 實體精確 B-Rep 質量屬性（由 Worker OCCT BRepGProp 解析積分計算） */
export interface BRepMassProperties {
  volume: number;
  surfaceArea: number;
}

/** CAD Worker WASM Heap 與幾何快取記憶體遙測數據 */
export interface WorkerMemoryTelemetry {
  wasmHeapBytes: number;
  cachedShapeCount: number;
  solidRegistryCount: number;
  recomputeCount: number;
}

export type StlExportDefectKind =
  | 'STALE_GEOMETRY'
  | 'RECOMPUTE_VERSION_MISMATCH'
  | 'EMPTY_DOCUMENT'
  | 'SOLID_NOT_FOUND'
  | 'OPEN_SURFACE_NOT_SOLID'
  | 'INCOMPLETE_FACE_COVERAGE'
  | 'TOPOLOGY_NOT_CLOSED'
  | 'EMPTY_BUFFER'
  | 'INVALID_HEADER_SIZE'
  | 'ZERO_TRIANGLES'
  | 'BYTE_LENGTH_MISMATCH'
  | 'NON_FINITE_VALUE'
  | 'DEGENERATE_TRIANGLE'
  | 'OPEN_EDGE'
  | 'NON_MANIFOLD_EDGE'
  | 'SAME_DIRECTION_EDGE'
  | 'PINCH_VERTEX'
  | 'NORMAL_MISMATCH'
  | 'INVALID_SHELL_VOLUME'
  | 'INVALID_NET_VOLUME'
  | 'SELF_INTERSECTING_TRIANGLES';

export interface StlExportPoint3D {
  x: number;
  y: number;
  z: number;
}

export interface StlExportStructuredDefect {
  solidKey: string | null;
  kind: StlExportDefectKind;
  count: number;
  shellIndex?: number | null;
  faceIndices?: number[];
  position?: StlExportPoint3D;
  edgePositions?: [StlExportPoint3D, StlExportPoint3D];
  intersectionPoints?: StlExportPoint3D[];
  message: string;
}

export interface StlExportErrorPayload {
  code: 'STL_EXPORT_VALIDATION_FAILED';
  solidKey: string | null;
  kind: StlExportDefectKind;
  count: number;
  position?: StlExportPoint3D;
  defects: StlExportStructuredDefect[];
  recomputeVersion?: number;
  expectedRecomputeVersion?: number;
  message: string;
}

export interface StlExportOptions {
  /** 呼叫端預期對應之重算版本；與 Worker 當前版本不符時立即拒絕 */
  expectedRecomputeVersion?: number;
  /** 文件幾何是否處於陳舊或錯誤狀態 */
  isGeometryStale?: boolean;
  /** 儲存法向與繞序法向點積最小門檻（預設 > 0.999） */
  minNormalDotThreshold?: number;
  /** 是否執行非相鄰三角形穿透自交檢查（預設 true） */
  checkSelfIntersection?: boolean;
}

/** CAD 幾何運算核心 Worker API (OpenCASCADE.js) */
export interface CADWorkerAPI {
  /** 初始化 OpenCASCADE WASM 模組 (可傳入重組後之 WASM 二進位 Buffer，或由加載器自動下載) */
  initKernel(wasmBinary?: ArrayBuffer, onProgress?: (progress: number) => void): Promise<boolean>;

  /** 依據 DocumentTree DAG 特徵序列執行重算，回傳最新網格清單 */
  recomputeDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]>;

  /** 熱回收替補 Worker 後以既有 DocumentTree 進行無縫重水合與重算 */
  rehydrateDocument(doc: DocumentTree): Promise<TransferableMeshPayload[]>;

  /** 取得當前 Worker WASM Heap、快取形體與重算次數遙測（供高水位監測） */
  getMemoryTelemetry(): Promise<WorkerMemoryTelemetry>;

  /** 特徵建立/編輯即時預覽 (產生黃色半透明網格，不寫入快取；requestSeq 用於搶佔淘汰過期版本) */
  generateFeaturePreview(
    doc: DocumentTree,
    activeFeature: FeatureNode,
    requestSeq?: number
  ): Promise<TransferableMeshPayload | null>;

  /** 預覽計算參考基準幾何 (基準軸 / 基準點 / 局部座標系) 之空間姿態 */
  evaluateDatumPreview?(
    doc: DocumentTree,
    activeFeature: FeatureNode
  ): Promise<DAGRepairedFeatureUpdate | null>;

  /** 從 .brp (BRep) 二進位或文字串流還原 TopoDS_Shape 並網格化 */
  loadBrepStream(featureId: string, brepBuffer: ArrayBuffer): Promise<TransferableMeshPayload>;

  /** 從 STEP 檔案串流還原實體並網格化 */
  loadStepStream?(featureId: string, stepBuffer: ArrayBuffer): Promise<TransferableMeshPayload>;

  /** 匯出 STEP AP214 實體檔案 */
  exportSTEP(doc: DocumentTree): Promise<ArrayBuffer>;

  /** 匯出 STL 二進位網格檔案（含前後雙重驗證與版本核實） */
  exportSTL(
    doc: DocumentTree,
    linearDeflection: number,
    options?: StlExportOptions
  ): Promise<ArrayBuffer>;

  /** 查詢指定 Body 當前持久化多實體目錄 */
  getSolidCatalog?(bodyId: string): Promise<SolidCatalogEntry[]>;

  /** 匯出指定 Body 內單一 solidKey 為 STEP AP214 ArrayBuffer（零拷貝傳輸） */
  exportSolidSTEP(bodyId: string, solidKey: string): Promise<ArrayBuffer>;

  /** 匯出指定 Body 內單一 solidKey 為 Binary STL ArrayBuffer（零拷貝傳輸，含前後雙重驗證與版本核實） */
  exportSolidSTL(
    bodyId: string,
    solidKey: string,
    linearDeflection: number,
    options?: StlExportOptions
  ): Promise<ArrayBuffer>;

  /** 將草圖圖元轉為 TopoDS_Wire / TopoDS_Face，存入 ShapeRegistry 並細分回傳網格 */
  tessellateSketchProfile(
    sketchId: string,
    entities: Record<string, SketchEntity>,
    plane: SketchPlaneDefinition
  ): Promise<TransferableMeshPayload>;

  /** 解析草圖所有閉合輪廓區域 (Regions + 懸掛診斷，供 UI 挑選共用草圖區域) */
  resolveSketchContours(
    sketchIdOrEntities: string | SketchEntity[] | Record<string, SketchEntity>,
    entities?: SketchEntity[] | Record<string, SketchEntity>
  ): Promise<{ regions: ContourRegion[]; diagnostics: ContourResolveDiagnostics }>;

  /** 清空指定特徵或全部 ShapeRegistry 記憶體快取 */
  disposeFeatureShape(featureId: string): Promise<void>;
  disposeAll(): Promise<void>;

  /** 取得最近一次 recomputeDocument 之 TNP 修復元資料與實體 Tip ID */
  getLastRecomputeMetadata(): Promise<DAGRecomputeMetadata | null>;

  /** 查詢指定特徵（預設為當前實體 Tip）之精確 OCCT B-Rep 體積與表面積 */
  getBRepMassProperties?(featureId?: string): Promise<BRepMassProperties | null>;

  /** Sprint 1: 擷取目標實體之無網格 BinTools/BRep 二進位流與 0-based 開口面索引供隔離沙盒抽殼 */
  prepareShellSandboxInput?(
    doc: DocumentTree,
    targetFeature: FeatureNode
  ): Promise<ShellSandboxInputPayload | null>;

  /** Sprint 1: 將隔離沙盒算完之抽殼實體二進位流（或逾時失敗診斷）注入主狀態 DAGEngine */
  injectPrecomputedShellResult?(
    featureId: string,
    fingerprint: string,
    shapeBuffer: ArrayBuffer | null,
    format: ShellTransferFormat,
    errorMessage?: string
  ): Promise<void>;

  /** Headless Session RPC（完全隔離於 UI 主狀態 dagEngine / shapeRegistry） */
  initHeadlessSession?(
    doc: DocumentTree
  ): Promise<{ revision: HeadlessRevisionId; inspection: HeadlessModelInspection | null }>;

  inspectHeadlessModel?(
    bodyId?: string,
    options?: HeadlessModelInspectionOptions
  ): Promise<HeadlessModelInspection | null>;

  executeHeadlessCommand?(rawCommand: unknown): Promise<HeadlessTransactionResult>;

  executeHeadlessBatch?(
    commands: readonly unknown[],
    options?: HeadlessBatchOptions
  ): Promise<HeadlessBatchResult>;

  rollbackHeadlessSession?(targetRevision: HeadlessRevisionId): Promise<HeadlessRollbackResult>;

  getHeadlessAuditLog?(): Promise<readonly HeadlessAuditLogEntry[]>;

  exportHeadlessSTEP?(bodyId?: string): Promise<ArrayBuffer>;

  exportHeadlessSTL?(bodyId?: string, linearDeflection?: number): Promise<ArrayBuffer>;

  exportHeadlessWCAD?(
    bodyId?: string,
    options?: { includeMeshCache?: boolean }
  ): Promise<ArrayBuffer>;

  /** 於完全隔離的臨時 HeadlessTransactionEngine 執行 Part 操作並回傳 DocumentTree（不污染目前零件與 UI） */
  buildHeadlessPartDocument?(
    baseDoc: DocumentTree,
    operations: readonly unknown[]
  ): Promise<
    | { ok: true; document: DocumentTree }
    | { ok: false; failedStepIndex?: number; error: HeadlessError }
  >;

  // Phase 4A: Assembly PartShapeCache RPC
  registerAssemblyPartFromPrimitive?(
    contentHash: string,
    partId: string,
    spec: AssemblyPrimitiveSpec
  ): Promise<AssemblyPartRegistrationResult>;

  registerAssemblyPartFromDoc?(
    contentHash: string,
    partId: string,
    doc: DocumentTree
  ): Promise<AssemblyPartRegistrationResult>;

  registerAssemblyPartFromStep?(
    contentHash: string,
    partId: string,
    stepBuffer: ArrayBuffer
  ): Promise<AssemblyPartRegistrationResult>;

  registerAssemblyPartFromActiveBody?(
    contentHash: string,
    partId: string,
    bodyId?: string
  ): Promise<AssemblyPartRegistrationResult>;

  releaseAssemblyPart?(contentHash: string): Promise<void>;

  exportAssemblyPrototypeBin?(
    contentHash: string
  ): Promise<{ format: ShellTransferFormat; buffer: ArrayBuffer } | null>;

  getAssemblyPartCacheStats?(): Promise<{
    entryCount: number;
    totalRefCount: number;
    hashes: string[];
  }>;

  clearAssemblyPartCache?(): Promise<void>;

  // Phase 4C: STEP AP214/AP242 Assembly Exchange (XCAF or Part 21 + OCCT 8.0.2)
  exportAssemblyStep?(request: {
    assemblyName: string;
    schema: 'AP214' | 'AP242';
    convertYUpToZUp?: boolean;
    prototypes: Array<{
      contentHash: string;
      name: string;
      color?: [number, number, number];
    }>;
    nodes: Array<{
      id: string;
      name: string;
      parentId?: string;
      prototypeHash?: string;
      transformMatrix: Matrix4x4;
      color?: [number, number, number];
      isAssembly: boolean;
    }>;
  }): Promise<{
    backend: 'XCAF' | 'PART21_FALLBACK';
    stepText: string;
    prototypeCount: number;
    nodeCount: number;
  }>;

  importAssemblyStep?(
    stepText: string,
    options?: { convertZUpToYUp?: boolean }
  ): Promise<{
    backend: 'XCAF' | 'PART21_FALLBACK';
    schema: string;
    productNames: string[];
    instanceCount: number;
    nodeCount: number;
    solidCount: number;
    centroidMm?: { x: number; y: number; z: number };
    warnings: string[];
  }>;
}

export interface AssemblyPartRegistrationResult {
  contentHash: string;
  partId: string;
  boundingBox: BoundingBox3D;
  entityCatalog: AssemblyDatumEntity[];
  meshPayload: TransferableMeshPayload;
  localMassProps?: AssemblyLocalMassProps;
}

export interface InterferenceSandboxPairRequest {
  instance1Id: string;
  instance2Id: string;
  contentHash1: string;
  contentHash2: string;
  matrix1: Matrix4x4;
  matrix2: Matrix4x4;
  shape1Buffer?: ArrayBuffer;
  shape1Format?: ShellTransferFormat;
  shape2Buffer?: ArrayBuffer;
  shape2Format?: ShellTransferFormat;
  fuzzyToleranceMm?: number;
  volumeThresholdMm3?: number;
  thicknessThresholdMm?: number;
  treatCoincidenceAsInterference?: boolean;
  includeMesh?: boolean;
  computeClearance?: boolean;
}

export interface InterferenceSandboxPairResponse {
  ok: boolean;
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
  interferenceMesh?: TransferableMeshPayload;
  heapBytes: number;
  errorMessage?: string;
}

export interface InterferenceSandboxWorkerAPI {
  initFromModule(wasmModule: WebAssembly.Module): Promise<boolean>;
  initFromBinary(wasmBinary: ArrayBuffer): Promise<boolean>;
  checkPair(request: InterferenceSandboxPairRequest): Promise<InterferenceSandboxPairResponse>;
  clearCache(): Promise<void>;
}

/** 抽殼跨執行緒二進位交換格式（優先 OCCT BinTools，未重建 WASM 前無縫相容無網格 ASCII BRep） */
export type ShellTransferFormat = 'BINTOOLS' | 'BREP_ASCII';

/** C++ ShellPreflightReport 風險位元遮罩（與 FwcKernelFacade.hpp 嚴格對齊） */
export const SHELL_RISK_FLAGS = {
  MULTI_SHELL_CAVITY: 1,
  NON_FINITE_BSPLINE: 2,
  SHARP_SMOOTH_CHAIN: 4,
  NONCOPLANAR_CREASE_OPENING: 8,
  SINGLE_FACE_OFFSET_COLLAPSE: 16,
  CHECK_INPUT_DATA_FAILED: 32,
  PERIODIC_REVOLUTION_PRESENT: 64,
} as const;

export const SHELL_V2_OPTIONS = {
  NORMALIZE_ANALYTIC: 1,
  DIVIDE_CLOSED_FACES: 2,
  PACK_BIN_RESULT: 4,
  PREFLIGHT_ONLY: 8,
} as const;

export interface ShellTransferFaceAnchor {
  expectedIndex: number;
  persistentId?: string;
  area: number;
  centroid: [number, number, number];
  normal?: [number, number, number];
  surfaceType?: string;
  boundingBox?: {
    min: [number, number, number];
    max: [number, number, number];
  };
}

export interface ShellTransferSolidAnchor {
  expectedSolidIndex: number;
  solidCount: number;
  volume: number;
  centroid: [number, number, number];
  faceCount: number;
}

export interface ShellTransferThicknessOverride {
  thickness: number;
  faceIndices: number[];
  faceAnchors: ShellTransferFaceAnchor[];
}

export interface ShellSandboxInputPayload {
  featureId: string;
  fingerprint: string;
  shapeBuffer: ArrayBuffer;
  format: ShellTransferFormat;
  openingFaceIndices: number[];
  signedOffset: number;
  closingTolerance: number;
  hasFaceOverrides: boolean;
  openingFaceAnchors?: ShellTransferFaceAnchor[];
  targetSolidAnchor?: ShellTransferSolidAnchor;
  faceThicknessOverrides?: ShellTransferThicknessOverride[];
}

export type ShellSandboxFailureReason =
  | 'INIT_TIMEOUT'
  | 'INIT_FAILED'
  | 'EXEC_TIMEOUT'
  | 'CANCELLED'
  | 'UNSUPPORTED_GEOMETRY'
  | 'WORKER_CRASH'
  | 'DISPOSED';

export interface ShellSandboxPhaseTimings {
  initMs: number;
  queueWaitMs: number;
  execMs: number;
  totalMs: number;
}

/** 隔離抽殼沙盒結構化錯誤中繼資料（供 WorkerPool 與 UI 失敗分類共用） */
export interface ShellSandboxErrorDetails {
  failureReason: ShellSandboxFailureReason;
  timedOut: boolean;
  cancelled: boolean;
  riskFlags: number;
  phaseTimings?: ShellSandboxPhaseTimings;
  statusCode?: number;
}

export interface ShellSandboxRunRequest {
  featureId: string;
  shapeBuffer: ArrayBuffer;
  format: ShellTransferFormat;
  openingFaceIndices: number[];
  signedOffset: number;
  closingTolerance: number;
  softDeadlineMs: number;
  optionsBitmask: number;
  wantPreviewMesh: boolean;
  jobSeq?: number;
  slotId?: number;
  attemptBudgetMs?: number;
  openingFaceAnchors?: ShellTransferFaceAnchor[];
  targetSolidAnchor?: ShellTransferSolidAnchor;
  faceThicknessOverrides?: ShellTransferThicknessOverride[];
}

export interface ShellSandboxRunResponse {
  ok: boolean;
  timedOut: boolean;
  hardTerminated?: boolean;
  cancelled?: boolean;
  failureReason?: ShellSandboxFailureReason;
  jobSeq?: number;
  slotId?: number;
  phaseTimings?: ShellSandboxPhaseTimings;
  statusCode: number;
  riskFlags: number;
  totalMs: number;
  format: ShellTransferFormat;
  shapeBuffer?: ArrayBuffer;
  previewMesh?: TransferableMeshPayload;
  preflightJson?: string;
  timingsJson?: string;
  errorMessage?: string;
}

/** Sprint 1 隔離抽殼沙盒 Worker API（無文件狀態、可隨時硬 terminate()） */
export interface ShellSandboxWorkerAPI {
  initFromModule(wasmModule: WebAssembly.Module): Promise<boolean>;
  initFromBinary(wasmBinary: ArrayBuffer): Promise<boolean>;
  runShellSolidV2(request: ShellSandboxRunRequest): Promise<ShellSandboxRunResponse>;
}

/** 2D 草圖幾何約束求解 Worker API (@salusoft89/planegcs) */
export interface SketchWorkerAPI {
  /** 求解草圖約束並回傳收斂座標與自由度診斷 */
  solveSketch(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>
  ): Promise<SketchSolveResult>;

  /** 欠定義頂點拖曳動態求解 (即時反饋滑鼠拖拉軌跡) */
  dragSolve(
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>,
    draggedEntityId: string,
    draggedSubIndex: number,
    targetX: number,
    targetY: number
  ): Promise<SketchSolveResult>;
}

/** 3D 組裝機構與干涉求解 Worker API */
export interface AssemblyWorkerAPI {
  /** 6-DOF 剛體約束機構連動求解 */
  solveKinematics(
    instances: Record<string, AssemblyComponentInstance>,
    mates: Record<string, AssemblyMate>,
    draggedInstanceId?: string,
    deltaMatrix?: number[]
  ): Promise<Record<string, number[]>>; // 回傳各 Instance 最新 4x4 矩陣

  /** 執行組件實體干涉檢查 (AABB 快篩 + BRepAlgoAPI_Common) */
  checkInterference(
    instance1Mesh: TransferableMeshPayload,
    instance2Mesh: TransferableMeshPayload
  ): Promise<InterferenceResult>;
}
