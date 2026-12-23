/**
 * CAD 核心效能分析器型別契約（零依賴、純嚴格 TypeScript）
 * File: FreeWebCad/src/workers/cad/profiler/profilerTypes.ts
 */

export type ProfileLayer = 'STAGE' | 'FEATURE' | 'PROCEDURE' | 'OCCT_API';

export type ProfileSpanStatus = 'OK' | 'ERROR' | 'CACHE_HIT' | 'SKIPPED' | 'PAUSED';

export type CacheStatus = 'HIT' | 'MISS' | 'N/A';

export type CacheBucketName =
  | 'dagFeatureCache'
  | 'tipMeshCache'
  | 'solidMassCache'
  | 'fusePairCheckCache';

export type ShapeIdentityOrigin =
  | 'REGISTRY'
  | 'SOLID_REGISTRY'
  | 'TOOL_REGISTRY'
  | 'BUILDER_OUT'
  | 'SUB_SOLID'
  | 'EPHEMERAL';

export interface ShapeIdentityRef {
  shapeId: string;
  revision: number;
  origin: ShapeIdentityOrigin;
}

export type ParamPrimitive = string | number | boolean | null;

export type DuplicateCandidateCategory =
  | 'DUPLICATE_OCCT_OP'
  | 'DUPLICATE_BREP_CHECK'
  | 'DUPLICATE_VOLUME_CALC'
  | 'REBUILT_INTERMEDIATE_BOOLEAN'
  | 'UNNECESSARY_DOWNSTREAM_RECOMPUTE'
  | 'CROSS_MODULE_DUPLICATE';

export interface ProfileSpanRecord {
  spanId: number;
  parentSpanId: number | null;
  stageSpanId: number | null;
  layer: ProfileLayer;
  operation: string;
  opType: string;
  featureId: string | null;
  featureType: string | null;
  callerSource: string | null;
  startMs: number;
  endMs: number;
  inclusiveMs: number;
  exclusiveMs: number;
  inputShapes: ShapeIdentityRef[];
  outputShapes: ShapeIdentityRef[];
  params?: Record<string, ParamPrimitive>;
  tolerance?: number | null;
  status: ProfileSpanStatus;
  errorMessage?: string;
  cacheStatus: CacheStatus;
  dedupKey?: string;
  duplicateCandidateCategories?: DuplicateCandidateCategory[];
  duplicateGroupKey?: string | null;
  upstreamFeatureIds?: string[];
}

export interface FeatureDependencyTelemetry {
  featureId: string;
  featureType: string;
  stageSpanId: number | null;
  upstreamFeatureIds: string[];
  hasDirtyUpstream: boolean;
  upstreamChanged: boolean;
  fingerprintMatched: boolean;
  recomputed: boolean;
  cacheHit: boolean;
  spanId: number;
}

export interface ProfilerContextStore {
  getStack(): number[];
  runWithStack<T>(stack: number[], fn: () => T): T;
}

export interface ProfilerSessionOptions {
  examId?: string;
  testFile?: string;
}

export interface ProfilerStartSpanOptions {
  layer: ProfileLayer;
  operation: string;
  opType: string;
  featureId?: string | null;
  featureType?: string | null;
  callerSource?: string | null;
  inputShapes?: ShapeIdentityRef[];
  outputShapes?: ShapeIdentityRef[];
  params?: Record<string, ParamPrimitive>;
  tolerance?: number | null;
  cacheStatus?: CacheStatus;
  upstreamFeatureIds?: string[];
}

export interface ProfilerSpanPatch {
  inputShapes?: ShapeIdentityRef[];
  outputShapes?: ShapeIdentityRef[];
  params?: Record<string, ParamPrimitive>;
  tolerance?: number | null;
  status?: ProfileSpanStatus;
  errorMessage?: string;
  cacheStatus?: CacheStatus;
}

export interface StageSummary {
  spanId: number;
  name: string;
  startMs: number;
  endMs: number;
  inclusiveMs: number;
  exclusiveMs: number;
  status: ProfileSpanStatus;
  featureCount: number;
  recomputedFeatureCount: number;
  cacheHitFeatureCount: number;
  procedureCallCount: number;
  occtApiCallCount: number;
}

export interface FeatureRankingEntry {
  featureId: string;
  featureType: string;
  stageSpanId: number | null;
  stageName: string | null;
  callCount: number;
  cacheHitCount: number;
  skippedCount: number;
  pausedCount: number;
  errorCount: number;
  totalInclusiveMs: number;
  totalExclusiveMs: number;
  maxInclusiveMs: number;
  occtApiCallCount: number;
  procedureCallCount: number;
  upstreamFeatureIds: string[];
}

export interface ProcedureRankingEntry {
  operation: string;
  opType: string;
  callerSources: string[];
  callCount: number;
  totalInclusiveMs: number;
  totalExclusiveMs: number;
  avgInclusiveMs: number;
  maxInclusiveMs: number;
  errorCount: number;
}

export interface OcctApiSummaryEntry {
  operation: string;
  opType: string;
  callCount: number;
  totalInclusiveMs: number;
  totalExclusiveMs: number;
  avgInclusiveMs: number;
  maxInclusiveMs: number;
  errorCount: number;
  duplicateGroupCount: number;
  duplicateExtraCallCount: number;
  duplicateWastedInclusiveMs: number;
}

export interface DuplicateCandidateGroup {
  groupKey: string;
  categories: DuplicateCandidateCategory[];
  operation: string;
  opType: string;
  dedupKey: string;
  callCount: number;
  extraCallCount: number;
  totalInclusiveMs: number;
  totalExclusiveMs: number;
  wastedInclusiveMs: number;
  wastedExclusiveMs: number;
  callerSources: string[];
  parentProcedures: string[];
  featureIds: string[];
  inputShapes: ShapeIdentityRef[];
  params?: Record<string, ParamPrimitive>;
  tolerance?: number | null;
  spanIds: number[];
  note?: string;
}

export interface CacheBucketStats {
  bucket: CacheBucketName;
  hits: number;
  misses: number;
  total: number;
  hitRate: number;
}

export interface FeatureCallGraphNode {
  featureId: string;
  featureType: string;
  upstreamFeatureIds: string[];
  downstreamFeatureIds: string[];
  procedures: Array<{
    operation: string;
    opType: string;
    callCount: number;
    totalInclusiveMs: number;
  }>;
  occtApis: Array<{
    operation: string;
    opType: string;
    callCount: number;
    totalInclusiveMs: number;
  }>;
  recomputed: boolean;
  cacheHit: boolean;
  totalInclusiveMs: number;
}

export interface TopSlowProcedureEntry {
  rank: number;
  spanId: number;
  layer: 'PROCEDURE' | 'OCCT_API';
  operation: string;
  opType: string;
  featureId: string | null;
  featureType: string | null;
  callerSource: string | null;
  stageName: string | null;
  inclusiveMs: number;
  exclusiveMs: number;
  status: ProfileSpanStatus;
  inputShapes: ShapeIdentityRef[];
  duplicateCandidateCategories?: DuplicateCandidateCategory[];
}

export interface KernelProfileTotals {
  wallDurationMs: number;
  stageSumMs: number;
  spanCount: number;
  stageCount: number;
  featureSpanCount: number;
  procedureSpanCount: number;
  occtApiSpanCount: number;
  duplicateGroupCount: number;
  duplicateExtraCallCount: number;
  duplicateWastedInclusiveMs: number;
  duplicateWastedExclusiveMs: number;
  errorSpanCount: number;
}

export interface KernelProfileReport {
  schemaVersion: '1.0.0';
  examId: string;
  testFile: string;
  generatedAtIso: string;
  totals: KernelProfileTotals;
  stages: StageSummary[];
  featureRankings: FeatureRankingEntry[];
  procedureRankings: ProcedureRankingEntry[];
  occtApiStats: OcctApiSummaryEntry[];
  duplicateCandidates: DuplicateCandidateGroup[];
  cacheStats: CacheBucketStats[];
  featureCallGraph: FeatureCallGraphNode[];
  top20SlowestProcedures: TopSlowProcedureEntry[];
  featureDependencies: FeatureDependencyTelemetry[];
  spans: ProfileSpanRecord[];
}

export interface MultiExamSummaryRow {
  examId: string;
  testFile: string;
  wallDurationMs: number;
  stageCount: number;
  featureSpanCount: number;
  occtApiSpanCount: number;
  duplicateGroupCount: number;
  duplicateExtraCallCount: number;
  duplicateWastedInclusiveMs: number;
  errorSpanCount: number;
}

export interface MultiExamDuplicatePattern {
  patternKey: string;
  categories: DuplicateCandidateCategory[];
  operation: string;
  opType: string;
  examCount: number;
  examIds: string[];
  totalGroupCount: number;
  totalExtraCallCount: number;
  totalWastedInclusiveMs: number;
  totalWastedExclusiveMs: number;
}

export interface MultiExamFeatureTypeRanking {
  featureType: string;
  examCount: number;
  callCount: number;
  cacheHitCount: number;
  totalInclusiveMs: number;
  totalExclusiveMs: number;
  avgInclusiveMs: number;
  maxInclusiveMs: number;
}

export interface MultiExamAggregateReport {
  schemaVersion: '1.0.0';
  generatedAtIso: string;
  examCount: number;
  totals: {
    totalWallDurationMs: number;
    totalStageCount: number;
    totalFeatureSpanCount: number;
    totalProcedureSpanCount: number;
    totalOcctApiSpanCount: number;
    totalDuplicateGroupCount: number;
    totalDuplicateExtraCallCount: number;
    totalDuplicateWastedInclusiveMs: number;
    totalDuplicateWastedExclusiveMs: number;
  };
  exams: MultiExamSummaryRow[];
  featureTypeRankings: MultiExamFeatureTypeRanking[];
  procedureRankings: ProcedureRankingEntry[];
  occtApiStats: OcctApiSummaryEntry[];
  recurringDuplicatePatterns: MultiExamDuplicatePattern[];
  cacheStats: CacheBucketStats[];
}
