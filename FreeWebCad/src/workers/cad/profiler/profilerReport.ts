/**
 * CAD 核心效能報告產生器、重複運算分類器、Markdown 摘要與跨考題彙總工具
 * File: FreeWebCad/src/workers/cad/profiler/profilerReport.ts
 */

import type {
  CacheBucketName,
  CacheBucketStats,
  DuplicateCandidateCategory,
  DuplicateCandidateGroup,
  FeatureCallGraphNode,
  FeatureRankingEntry,
  KernelProfileReport,
  MultiExamAggregateReport,
  MultiExamDuplicatePattern,
  MultiExamFeatureTypeRanking,
  MultiExamSummaryRow,
  OcctApiSummaryEntry,
  ParamPrimitive,
  ProcedureRankingEntry,
  ProfileSpanRecord,
  ShapeIdentityRef,
  StageSummary,
  TopSlowProcedureEntry,
} from './profilerTypes';
import { canonicalizeShapeRef } from './shapeIdentityTracker';
import { getKernelProfiler, type KernelProfiler } from './kernelProfiler';

const COMMUTATIVE_TWO_INPUT_OPS = new Set<string>(['OCCT_COMMON', 'OCCT_FUSE']);

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function stableParamsObject(params?: Record<string, ParamPrimitive>): Record<string, ParamPrimitive> | undefined {
  if (!params) return undefined;
  const keys = Object.keys(params).sort();
  if (keys.length === 0) return undefined;
  const out: Record<string, ParamPrimitive> = {};
  for (const k of keys) {
    out[k] = params[k];
  }
  return out;
}

function formatShapeKey(ref: ShapeIdentityRef): string {
  return `${ref.shapeId}@${ref.revision}`;
}

function buildDedupKey(span: ProfileSpanRecord): string | undefined {
  if (span.layer !== 'OCCT_API' || span.inputShapes.length === 0) {
    return undefined;
  }
  const shapeKeys = span.inputShapes.map(formatShapeKey);
  if (COMMUTATIVE_TWO_INPUT_OPS.has(span.opType) && shapeKeys.length === 2) {
    shapeKeys.sort();
  }
  const sortedParams = stableParamsObject(span.params);
  return JSON.stringify({
    opType: span.opType,
    operation: span.operation,
    inputs: shapeKeys,
    params: sortedParams ?? {},
    tol: span.tolerance ?? null,
  });
}

function computeExclusiveTimes(spans: ProfileSpanRecord[]): void {
  const childrenByParent = new Map<number, ProfileSpanRecord[]>();
  for (const s of spans) {
    if (s.parentSpanId === null) continue;
    let list = childrenByParent.get(s.parentSpanId);
    if (!list) {
      list = [];
      childrenByParent.set(s.parentSpanId, list);
    }
    list.push(s);
  }

  for (const s of spans) {
    const children = childrenByParent.get(s.spanId);
    if (!children || children.length === 0) {
      s.exclusiveMs = roundMs(Math.max(0, s.inclusiveMs));
      continue;
    }
    const intervals: Array<[number, number]> = [];
    for (const c of children) {
      const a = Math.max(s.startMs, c.startMs);
      const b = Math.min(s.endMs, c.endMs);
      if (b > a) {
        intervals.push([a, b]);
      }
    }
    intervals.sort((x, y) => (x[0] !== y[0] ? x[0] - y[0] : x[1] - y[1]));
    let covered = 0;
    let curStart = -1;
    let curEnd = -1;
    for (const [a, b] of intervals) {
      if (curStart < 0) {
        curStart = a;
        curEnd = b;
      } else if (a <= curEnd) {
        if (b > curEnd) curEnd = b;
      } else {
        covered += curEnd - curStart;
        curStart = a;
        curEnd = b;
      }
    }
    if (curStart >= 0) {
      covered += curEnd - curStart;
    }
    s.inclusiveMs = roundMs(Math.max(0, s.endMs - s.startMs));
    s.exclusiveMs = roundMs(Math.max(0, s.inclusiveMs - covered));
  }
}

function cloneAndCanonicalizeSpans(rawSpans: readonly ProfileSpanRecord[]): ProfileSpanRecord[] {
  return rawSpans.map((s) => ({
    ...s,
    startMs: roundMs(s.startMs),
    endMs: roundMs(s.endMs),
    inclusiveMs: roundMs(Math.max(0, s.endMs - s.startMs)),
    exclusiveMs: 0,
    inputShapes: s.inputShapes.map(canonicalizeShapeRef),
    outputShapes: s.outputShapes.map(canonicalizeShapeRef),
    ...(s.params ? { params: { ...s.params } } : {}),
    ...(s.upstreamFeatureIds ? { upstreamFeatureIds: [...s.upstreamFeatureIds] } : {}),
  }));
}

function getParentProcedureName(
  span: ProfileSpanRecord,
  spanById: Map<number, ProfileSpanRecord>
): string {
  let cursor: ProfileSpanRecord | undefined =
    span.parentSpanId !== null ? spanById.get(span.parentSpanId) : undefined;
  let guard = 0;
  while (cursor && guard < 64) {
    guard++;
    if (cursor.layer === 'PROCEDURE' || cursor.layer === 'FEATURE') {
      return cursor.operation;
    }
    cursor = cursor.parentSpanId !== null ? spanById.get(cursor.parentSpanId) : undefined;
  }
  return span.callerSource ?? '(root)';
}

function classifyOcctDuplicateCategories(
  opType: string,
  callerSources: string[],
  parentProcedures: string[]
): DuplicateCandidateCategory[] {
  const categories: DuplicateCandidateCategory[] = [];
  if (opType === 'OCCT_BREP_CHECK') {
    categories.push('DUPLICATE_BREP_CHECK');
  } else if (opType === 'OCCT_VOLUME_PROPERTIES') {
    categories.push('DUPLICATE_VOLUME_CALC');
  } else if (opType === 'OCCT_COMMON' || opType === 'OCCT_CUT' || opType === 'OCCT_FUSE') {
    categories.push('REBUILT_INTERMEDIATE_BOOLEAN');
  } else {
    categories.push('DUPLICATE_OCCT_OP');
  }
  if (callerSources.length >= 2 || parentProcedures.length >= 2) {
    categories.push('CROSS_MODULE_DUPLICATE');
  }
  return categories;
}

export function buildKernelProfileReport(profiler?: KernelProfiler): KernelProfileReport {
  const target = profiler ?? getKernelProfiler();
  const session = target.getSessionMetadata();
  const spans = cloneAndCanonicalizeSpans(target.getAllSpans());
  computeExclusiveTimes(spans);

  const spanById = new Map<number, ProfileSpanRecord>();
  for (const s of spans) {
    spanById.set(s.spanId, s);
  }

  for (const s of spans) {
    const key = buildDedupKey(s);
    if (key !== undefined) {
      s.dedupKey = key;
    }
  }

  // 1. Stage 彙總
  const stageNameById = new Map<number, string>();
  const stageMap = new Map<number, StageSummary>();
  for (const s of spans) {
    if (s.layer === 'STAGE') {
      stageNameById.set(s.spanId, s.operation);
      stageMap.set(s.spanId, {
        spanId: s.spanId,
        name: s.operation,
        startMs: s.startMs,
        endMs: s.endMs,
        inclusiveMs: s.inclusiveMs,
        exclusiveMs: s.exclusiveMs,
        status: s.status,
        featureCount: 0,
        recomputedFeatureCount: 0,
        cacheHitFeatureCount: 0,
        procedureCallCount: 0,
        occtApiCallCount: 0,
      });
    }
  }
  for (const s of spans) {
    if (s.stageSpanId === null) continue;
    const st = stageMap.get(s.stageSpanId);
    if (!st) continue;
    if (s.layer === 'FEATURE') {
      st.featureCount++;
      if (s.status === 'CACHE_HIT') st.cacheHitFeatureCount++;
      else if (s.status === 'OK' || s.status === 'ERROR') st.recomputedFeatureCount++;
    } else if (s.layer === 'PROCEDURE') {
      st.procedureCallCount++;
    } else if (s.layer === 'OCCT_API') {
      st.occtApiCallCount++;
    }
  }
  const stages = Array.from(stageMap.values()).sort((a, b) => a.startMs - b.startMs);

  // 2. 重複運算候選清單
  const groupsByDedupKey = new Map<string, ProfileSpanRecord[]>();
  for (const s of spans) {
    if (s.layer !== 'OCCT_API' || !s.dedupKey) continue;
    let bucket = groupsByDedupKey.get(s.dedupKey);
    if (!bucket) {
      bucket = [];
      groupsByDedupKey.set(s.dedupKey, bucket);
    }
    bucket.push(s);
  }

  const duplicateCandidates: DuplicateCandidateGroup[] = [];
  let dupGroupSeq = 1;
  for (const [dedupKey, groupSpans] of groupsByDedupKey.entries()) {
    if (groupSpans.length < 2) continue;
    const sample = groupSpans[0];
    const callerSet = new Set<string>();
    const parentProcSet = new Set<string>();
    const featureSet = new Set<string>();
    let totalInclusive = 0;
    let totalExclusive = 0;
    for (const gs of groupSpans) {
      if (gs.callerSource) callerSet.add(gs.callerSource);
      parentProcSet.add(getParentProcedureName(gs, spanById));
      if (gs.featureId) featureSet.add(gs.featureId);
      totalInclusive += gs.inclusiveMs;
      totalExclusive += gs.exclusiveMs;
    }
    const callerSources = Array.from(callerSet).sort();
    const parentProcedures = Array.from(parentProcSet).sort();
    const categories = classifyOcctDuplicateCategories(sample.opType, callerSources, parentProcedures);
    const groupKey = `DUP-${dupGroupSeq++}`;
    for (const gs of groupSpans) {
      gs.duplicateCandidateCategories = [...categories];
      gs.duplicateGroupKey = groupKey;
    }
    duplicateCandidates.push({
      groupKey,
      categories,
      operation: sample.operation,
      opType: sample.opType,
      dedupKey,
      callCount: groupSpans.length,
      extraCallCount: groupSpans.length - 1,
      totalInclusiveMs: roundMs(totalInclusive),
      totalExclusiveMs: roundMs(totalExclusive),
      wastedInclusiveMs: roundMs(Math.max(0, totalInclusive - sample.inclusiveMs)),
      wastedExclusiveMs: roundMs(Math.max(0, totalExclusive - sample.exclusiveMs)),
      callerSources,
      parentProcedures,
      featureIds: Array.from(featureSet).sort(),
      inputShapes: sample.inputShapes,
      ...(sample.params ? { params: sample.params } : {}),
      ...(sample.tolerance !== undefined ? { tolerance: sample.tolerance } : {}),
      spanIds: groupSpans.map((gs) => gs.spanId),
    });
  }

  // 未改變上游仍重算之下游特徵
  const featureDeps = target.getFeatureDependencies().map((d) => ({
    ...d,
    upstreamFeatureIds: [...d.upstreamFeatureIds],
  }));
  for (const dep of featureDeps) {
    if (dep.recomputed && !dep.hasDirtyUpstream && dep.fingerprintMatched) {
      const fSpan = spanById.get(dep.spanId);
      if (!fSpan) continue;
      const groupKey = `DUP-${dupGroupSeq++}`;
      const cats: DuplicateCandidateCategory[] = ['UNNECESSARY_DOWNSTREAM_RECOMPUTE'];
      fSpan.duplicateCandidateCategories = [
        ...(fSpan.duplicateCandidateCategories ?? []),
        ...cats,
      ];
      fSpan.duplicateGroupKey = groupKey;
      duplicateCandidates.push({
        groupKey,
        categories: cats,
        operation: `${dep.featureType}:${dep.featureId}`,
        opType: dep.featureType,
        dedupKey: `DOWNSTREAM_RECOMPUTE:${dep.featureId}:${dep.stageSpanId ?? 'root'}`,
        callCount: 1,
        extraCallCount: 1,
        totalInclusiveMs: fSpan.inclusiveMs,
        totalExclusiveMs: fSpan.exclusiveMs,
        wastedInclusiveMs: fSpan.inclusiveMs,
        wastedExclusiveMs: fSpan.exclusiveMs,
        callerSources: ['DAGEngine.recomputeDocument'],
        parentProcedures: ['DAGEngine.recomputeDocument'],
        featureIds: [dep.featureId],
        inputShapes: fSpan.inputShapes,
        spanIds: [fSpan.spanId],
        note: '上游依賴皆未異動且指紋相符，但下游特徵仍被重新計算（多因 upstreamChanged 線性傳播）。',
      });
    }
  }
  duplicateCandidates.sort((a, b) => b.wastedInclusiveMs - a.wastedInclusiveMs);

  // 3. Feature 排名
  const featureAgg = new Map<string, FeatureRankingEntry>();
  for (const s of spans) {
    if (s.layer === 'FEATURE' && s.featureId) {
      const key = `${s.stageSpanId ?? 'root'}::${s.featureId}`;
      let entry = featureAgg.get(key);
      if (!entry) {
        entry = {
          featureId: s.featureId,
          featureType: s.featureType ?? s.opType,
          stageSpanId: s.stageSpanId,
          stageName: s.stageSpanId !== null ? (stageNameById.get(s.stageSpanId) ?? null) : null,
          callCount: 0,
          cacheHitCount: 0,
          skippedCount: 0,
          pausedCount: 0,
          errorCount: 0,
          totalInclusiveMs: 0,
          totalExclusiveMs: 0,
          maxInclusiveMs: 0,
          occtApiCallCount: 0,
          procedureCallCount: 0,
          upstreamFeatureIds: s.upstreamFeatureIds ? [...s.upstreamFeatureIds] : [],
        };
        featureAgg.set(key, entry);
      }
      entry.callCount++;
      if (s.status === 'CACHE_HIT') entry.cacheHitCount++;
      else if (s.status === 'SKIPPED') entry.skippedCount++;
      else if (s.status === 'PAUSED') entry.pausedCount++;
      else if (s.status === 'ERROR') entry.errorCount++;
      entry.totalInclusiveMs = roundMs(entry.totalInclusiveMs + s.inclusiveMs);
      entry.totalExclusiveMs = roundMs(entry.totalExclusiveMs + s.exclusiveMs);
      if (s.inclusiveMs > entry.maxInclusiveMs) {
        entry.maxInclusiveMs = s.inclusiveMs;
      }
    }
  }
  for (const s of spans) {
    if (!s.featureId || (s.layer !== 'PROCEDURE' && s.layer !== 'OCCT_API')) continue;
    const key = `${s.stageSpanId ?? 'root'}::${s.featureId}`;
    const entry = featureAgg.get(key);
    if (!entry) continue;
    if (s.layer === 'PROCEDURE') entry.procedureCallCount++;
    else entry.occtApiCallCount++;
  }
  const featureRankings = Array.from(featureAgg.values()).sort(
    (a, b) => b.totalInclusiveMs - a.totalInclusiveMs
  );

  // 4. Procedure 排名
  const procAgg = new Map<
    string,
    {
      operation: string;
      opType: string;
      callers: Set<string>;
      callCount: number;
      totalInclusiveMs: number;
      totalExclusiveMs: number;
      maxInclusiveMs: number;
      errorCount: number;
    }
  >();
  for (const s of spans) {
    if (s.layer !== 'PROCEDURE') continue;
    const key = `${s.opType}::${s.operation}`;
    let entry = procAgg.get(key);
    if (!entry) {
      entry = {
        operation: s.operation,
        opType: s.opType,
        callers: new Set<string>(),
        callCount: 0,
        totalInclusiveMs: 0,
        totalExclusiveMs: 0,
        maxInclusiveMs: 0,
        errorCount: 0,
      };
      procAgg.set(key, entry);
    }
    if (s.callerSource) entry.callers.add(s.callerSource);
    entry.callCount++;
    entry.totalInclusiveMs += s.inclusiveMs;
    entry.totalExclusiveMs += s.exclusiveMs;
    if (s.inclusiveMs > entry.maxInclusiveMs) entry.maxInclusiveMs = s.inclusiveMs;
    if (s.status === 'ERROR') entry.errorCount++;
  }
  const procedureRankings: ProcedureRankingEntry[] = Array.from(procAgg.values())
    .map((e) => ({
      operation: e.operation,
      opType: e.opType,
      callerSources: Array.from(e.callers).sort(),
      callCount: e.callCount,
      totalInclusiveMs: roundMs(e.totalInclusiveMs),
      totalExclusiveMs: roundMs(e.totalExclusiveMs),
      avgInclusiveMs: roundMs(e.totalInclusiveMs / Math.max(1, e.callCount)),
      maxInclusiveMs: roundMs(e.maxInclusiveMs),
      errorCount: e.errorCount,
    }))
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs);

  // 5. OCCT API 統計
  const dupByOpKey = new Map<string, { groups: number; extra: number; wastedMs: number }>();
  for (const g of duplicateCandidates) {
    if (g.categories.includes('UNNECESSARY_DOWNSTREAM_RECOMPUTE')) continue;
    const key = `${g.opType}::${g.operation}`;
    const prev = dupByOpKey.get(key) ?? { groups: 0, extra: 0, wastedMs: 0 };
    prev.groups++;
    prev.extra += g.extraCallCount;
    prev.wastedMs += g.wastedInclusiveMs;
    dupByOpKey.set(key, prev);
  }
  const occtAgg = new Map<
    string,
    {
      operation: string;
      opType: string;
      callCount: number;
      totalInclusiveMs: number;
      totalExclusiveMs: number;
      maxInclusiveMs: number;
      errorCount: number;
    }
  >();
  for (const s of spans) {
    if (s.layer !== 'OCCT_API') continue;
    const key = `${s.opType}::${s.operation}`;
    let entry = occtAgg.get(key);
    if (!entry) {
      entry = {
        operation: s.operation,
        opType: s.opType,
        callCount: 0,
        totalInclusiveMs: 0,
        totalExclusiveMs: 0,
        maxInclusiveMs: 0,
        errorCount: 0,
      };
      occtAgg.set(key, entry);
    }
    entry.callCount++;
    entry.totalInclusiveMs += s.inclusiveMs;
    entry.totalExclusiveMs += s.exclusiveMs;
    if (s.inclusiveMs > entry.maxInclusiveMs) entry.maxInclusiveMs = s.inclusiveMs;
    if (s.status === 'ERROR') entry.errorCount++;
  }
  const occtApiStats: OcctApiSummaryEntry[] = Array.from(occtAgg.entries())
    .map(([key, e]) => {
      const dup = dupByOpKey.get(key) ?? { groups: 0, extra: 0, wastedMs: 0 };
      return {
        operation: e.operation,
        opType: e.opType,
        callCount: e.callCount,
        totalInclusiveMs: roundMs(e.totalInclusiveMs),
        totalExclusiveMs: roundMs(e.totalExclusiveMs),
        avgInclusiveMs: roundMs(e.totalInclusiveMs / Math.max(1, e.callCount)),
        maxInclusiveMs: roundMs(e.maxInclusiveMs),
        errorCount: e.errorCount,
        duplicateGroupCount: dup.groups,
        duplicateExtraCallCount: dup.extra,
        duplicateWastedInclusiveMs: roundMs(dup.wastedMs),
      };
    })
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs);

  // 6. Cache 統計
  const rawCaches = target.getCacheCounts();
  const cacheStats: CacheBucketStats[] = target.getCacheBucketNames().map((bucket) => {
    const c = rawCaches[bucket];
    const total = c.hits + c.misses;
    return {
      bucket,
      hits: c.hits,
      misses: c.misses,
      total,
      hitRate: total > 0 ? roundMs((c.hits / total) * 100) : 0,
    };
  });

  // 7. Feature 上下游與呼叫關係圖
  const callGraphMap = new Map<
    string,
    {
      featureId: string;
      featureType: string;
      upstream: Set<string>;
      downstream: Set<string>;
      procs: Map<string, { operation: string; opType: string; callCount: number; totalInclusiveMs: number }>;
      occts: Map<string, { operation: string; opType: string; callCount: number; totalInclusiveMs: number }>;
      recomputed: boolean;
      cacheHit: boolean;
      totalInclusiveMs: number;
    }
  >();
  for (const s of spans) {
    if (s.layer === 'FEATURE' && s.featureId) {
      let node = callGraphMap.get(s.featureId);
      if (!node) {
        node = {
          featureId: s.featureId,
          featureType: s.featureType ?? s.opType,
          upstream: new Set<string>(),
          downstream: new Set<string>(),
          procs: new Map(),
          occts: new Map(),
          recomputed: false,
          cacheHit: false,
          totalInclusiveMs: 0,
        };
        callGraphMap.set(s.featureId, node);
      }
      if (s.status === 'CACHE_HIT') node.cacheHit = true;
      else if (s.status === 'OK' || s.status === 'ERROR') node.recomputed = true;
      node.totalInclusiveMs += s.inclusiveMs;
      for (const up of s.upstreamFeatureIds ?? []) {
        node.upstream.add(up);
      }
    }
  }
  for (const node of callGraphMap.values()) {
    for (const upId of node.upstream) {
      const upNode = callGraphMap.get(upId);
      if (upNode) {
        upNode.downstream.add(node.featureId);
      }
    }
  }
  for (const s of spans) {
    if (!s.featureId || (s.layer !== 'PROCEDURE' && s.layer !== 'OCCT_API')) continue;
    const node = callGraphMap.get(s.featureId);
    if (!node) continue;
    const targetMap = s.layer === 'PROCEDURE' ? node.procs : node.occts;
    const key = `${s.opType}::${s.operation}`;
    let item = targetMap.get(key);
    if (!item) {
      item = { operation: s.operation, opType: s.opType, callCount: 0, totalInclusiveMs: 0 };
      targetMap.set(key, item);
    }
    item.callCount++;
    item.totalInclusiveMs = roundMs(item.totalInclusiveMs + s.inclusiveMs);
  }
  const featureCallGraph: FeatureCallGraphNode[] = Array.from(callGraphMap.values())
    .map((n) => ({
      featureId: n.featureId,
      featureType: n.featureType,
      upstreamFeatureIds: Array.from(n.upstream).sort(),
      downstreamFeatureIds: Array.from(n.downstream).sort(),
      procedures: Array.from(n.procs.values()).sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs),
      occtApis: Array.from(n.occts.values()).sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs),
      recomputed: n.recomputed,
      cacheHit: n.cacheHit,
      totalInclusiveMs: roundMs(n.totalInclusiveMs),
    }))
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs);

  // 8. 最耗時前 20 個程序（Procedure / OCCT_API）
  const top20SlowestProcedures: TopSlowProcedureEntry[] = spans
    .filter((s): s is ProfileSpanRecord & { layer: 'PROCEDURE' | 'OCCT_API' } =>
      s.layer === 'PROCEDURE' || s.layer === 'OCCT_API'
    )
    .sort((a, b) => b.inclusiveMs - a.inclusiveMs)
    .slice(0, 20)
    .map((s, idx) => ({
      rank: idx + 1,
      spanId: s.spanId,
      layer: s.layer,
      operation: s.operation,
      opType: s.opType,
      featureId: s.featureId,
      featureType: s.featureType,
      callerSource: s.callerSource,
      stageName: s.stageSpanId !== null ? (stageNameById.get(s.stageSpanId) ?? null) : null,
      inclusiveMs: s.inclusiveMs,
      exclusiveMs: s.exclusiveMs,
      status: s.status,
      inputShapes: s.inputShapes,
      ...(s.duplicateCandidateCategories
        ? { duplicateCandidateCategories: s.duplicateCandidateCategories }
        : {}),
    }));

  // 9. Totals
  const stageSumMs = roundMs(stages.reduce((sum, st) => sum + st.inclusiveMs, 0));
  const duplicateExtraCallCount = duplicateCandidates.reduce((sum, g) => sum + g.extraCallCount, 0);
  const duplicateWastedInclusiveMs = roundMs(
    duplicateCandidates.reduce((sum, g) => sum + g.wastedInclusiveMs, 0)
  );
  const duplicateWastedExclusiveMs = roundMs(
    duplicateCandidates.reduce((sum, g) => sum + g.wastedExclusiveMs, 0)
  );

  return {
    schemaVersion: '1.0.0',
    examId: session.examId,
    testFile: session.testFile,
    generatedAtIso: new Date().toISOString(),
    totals: {
      wallDurationMs: roundMs(session.elapsedMs),
      stageSumMs,
      spanCount: spans.length,
      stageCount: stages.length,
      featureSpanCount: spans.filter((s) => s.layer === 'FEATURE').length,
      procedureSpanCount: spans.filter((s) => s.layer === 'PROCEDURE').length,
      occtApiSpanCount: spans.filter((s) => s.layer === 'OCCT_API').length,
      duplicateGroupCount: duplicateCandidates.length,
      duplicateExtraCallCount,
      duplicateWastedInclusiveMs,
      duplicateWastedExclusiveMs,
      errorSpanCount: spans.filter((s) => s.status === 'ERROR').length,
    },
    stages,
    featureRankings,
    procedureRankings,
    occtApiStats,
    duplicateCandidates,
    cacheStats,
    featureCallGraph,
    top20SlowestProcedures,
    featureDependencies: featureDeps,
    spans,
  };
}

export function formatProfileSummaryMarkdown(report: KernelProfileReport): string {
  const lines: string[] = [];
  lines.push(`# CAD Kernel Performance Profile — ${report.examId}`);
  lines.push('');
  lines.push(`- Test File: \`${report.testFile}\``);
  lines.push(`- Generated: \`${report.generatedAtIso}\``);
  lines.push(`- Wall Duration: **${report.totals.wallDurationMs.toFixed(2)} ms** (Stage sum: **${report.totals.stageSumMs.toFixed(2)} ms**)`);
  lines.push(
    `- Spans: total **${report.totals.spanCount}** (Stage ${report.totals.stageCount} / Feature ${report.totals.featureSpanCount} / Procedure ${report.totals.procedureSpanCount} / OCCT API ${report.totals.occtApiSpanCount})`
  );
  lines.push(
    `- Duplicate Candidates: **${report.totals.duplicateGroupCount}** groups, **${report.totals.duplicateExtraCallCount}** extra calls, wasted inclusive **${report.totals.duplicateWastedInclusiveMs.toFixed(2)} ms** (exclusive **${report.totals.duplicateWastedExclusiveMs.toFixed(2)} ms**)`
  );
  lines.push('');

  lines.push('## 1. Stage 耗時');
  lines.push('| Stage | Status | Inclusive (ms) | Exclusive (ms) | Features (Recomp / Cache) | Procedures | OCCT APIs |');
  lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: |');
  for (const st of report.stages) {
    lines.push(
      `| ${st.name} | ${st.status} | ${st.inclusiveMs.toFixed(2)} | ${st.exclusiveMs.toFixed(2)} | ${st.featureCount} (${st.recomputedFeatureCount}/${st.cacheHitFeatureCount}) | ${st.procedureCallCount} | ${st.occtApiCallCount} |`
    );
  }
  lines.push('');

  lines.push('## 2. Feature 耗時排名 (Top 25)');
  lines.push('| Feature ID | Type | Stage | Inclusive (ms) | Exclusive (ms) | Calls (Hit/Skip/Pause) | Procedures | OCCT APIs |');
  lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: |');
  for (const f of report.featureRankings.slice(0, 25)) {
    lines.push(
      `| \`${f.featureId}\` | ${f.featureType} | ${f.stageName ?? '-'} | ${f.totalInclusiveMs.toFixed(2)} | ${f.totalExclusiveMs.toFixed(2)} | ${f.callCount} (${f.cacheHitCount}/${f.skippedCount}/${f.pausedCount}) | ${f.procedureCallCount} | ${f.occtApiCallCount} |`
    );
  }
  lines.push('');

  lines.push('## 3. Procedure 耗時排名 (Top 25)');
  lines.push('| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) |');
  lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: |');
  for (const p of report.procedureRankings.slice(0, 25)) {
    lines.push(
      `| \`${p.operation}\` | ${p.opType} | ${p.callCount} | ${p.totalInclusiveMs.toFixed(2)} | ${p.totalExclusiveMs.toFixed(2)} | ${p.avgInclusiveMs.toFixed(2)} | ${p.maxInclusiveMs.toFixed(2)} |`
    );
  }
  lines.push('');

  lines.push('## 4. OCCT API 統計');
  lines.push('| Operation | OpType | Calls | Inclusive (ms) | Exclusive (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |');
  lines.push('| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const o of report.occtApiStats) {
    lines.push(
      `| \`${o.operation}\` | ${o.opType} | ${o.callCount} | ${o.totalInclusiveMs.toFixed(2)} | ${o.totalExclusiveMs.toFixed(2)} | ${o.avgInclusiveMs.toFixed(2)} | ${o.maxInclusiveMs.toFixed(2)} | ${o.duplicateExtraCallCount} | ${o.duplicateWastedInclusiveMs.toFixed(2)} |`
    );
  }
  lines.push('');

  lines.push('## 5. 重複運算候選清單 (Top 30)');
  lines.push('| Group | Categories | Operation | Calls (Extra) | Wasted Incl (ms) | Wasted Excl (ms) | Inputs | Callers |');
  lines.push('| :--- | :--- | :--- | ---: | ---: | ---: | :--- | :--- |');
  for (const g of report.duplicateCandidates.slice(0, 30)) {
    const inputsStr = g.inputShapes.map(formatShapeKey).join(', ');
    lines.push(
      `| ${g.groupKey} | ${g.categories.join(', ')} | \`${g.operation}\` | ${g.callCount} (${g.extraCallCount}) | ${g.wastedInclusiveMs.toFixed(2)} | ${g.wastedExclusiveMs.toFixed(2)} | ${inputsStr || '-'} | ${g.parentProcedures.slice(0, 3).join(', ')} |`
    );
  }
  lines.push('');

  lines.push('## 6. Cache 命中統計');
  lines.push('| Bucket | Hits | Misses | Total | Hit Rate (%) |');
  lines.push('| :--- | ---: | ---: | ---: | ---: |');
  for (const c of report.cacheStats) {
    lines.push(`| \`${c.bucket}\` | ${c.hits} | ${c.misses} | ${c.total} | ${c.hitRate.toFixed(2)}% |`);
  }
  lines.push('');

  lines.push('## 7. 最耗時前 20 個程序 (Single Span)');
  lines.push('| Rank | Layer | Operation | Feature | Caller | Inclusive (ms) | Exclusive (ms) | Status |');
  lines.push('| ---: | :--- | :--- | :--- | :--- | ---: | ---: | :--- |');
  for (const t of report.top20SlowestProcedures) {
    lines.push(
      `| ${t.rank} | ${t.layer} | \`${t.operation}\` | ${t.featureId ?? '-'} | ${t.callerSource ?? '-'} | ${t.inclusiveMs.toFixed(2)} | ${t.exclusiveMs.toFixed(2)} | ${t.status} |`
    );
  }
  lines.push('');

  lines.push('## 8. Feature 上下游呼叫關係 (Top 20)');
  lines.push('| Feature ID | Type | Upstream | Downstream | Inclusive (ms) | Top Procedures | Top OCCT APIs |');
  lines.push('| :--- | :--- | :--- | :--- | ---: | :--- | :--- |');
  for (const n of report.featureCallGraph.slice(0, 20)) {
    const topP = n.procedures.slice(0, 2).map((p) => `${p.operation}(${p.callCount})`).join(', ');
    const topO = n.occtApis.slice(0, 2).map((o) => `${o.operation}(${o.callCount})`).join(', ');
    lines.push(
      `| \`${n.featureId}\` | ${n.featureType} | ${n.upstreamFeatureIds.join(', ') || '-'} | ${n.downstreamFeatureIds.join(', ') || '-'} | ${n.totalInclusiveMs.toFixed(2)} | ${topP || '-'} | ${topO || '-'} |`
    );
  }
  lines.push('');
  return lines.join('\n');
}

export function aggregateProfileReports(reports: KernelProfileReport[]): MultiExamAggregateReport {
  const exams: MultiExamSummaryRow[] = reports.map((r) => ({
    examId: r.examId,
    testFile: r.testFile,
    wallDurationMs: r.totals.wallDurationMs,
    stageCount: r.totals.stageCount,
    featureSpanCount: r.totals.featureSpanCount,
    occtApiSpanCount: r.totals.occtApiSpanCount,
    duplicateGroupCount: r.totals.duplicateGroupCount,
    duplicateExtraCallCount: r.totals.duplicateExtraCallCount,
    duplicateWastedInclusiveMs: r.totals.duplicateWastedInclusiveMs,
    errorSpanCount: r.totals.errorSpanCount,
  }));

  const featTypeAgg = new Map<
    string,
    {
      exams: Set<string>;
      callCount: number;
      cacheHitCount: number;
      totalInclusiveMs: number;
      totalExclusiveMs: number;
      maxInclusiveMs: number;
    }
  >();
  const procAgg = new Map<
    string,
    {
      operation: string;
      opType: string;
      callers: Set<string>;
      callCount: number;
      totalInclusiveMs: number;
      totalExclusiveMs: number;
      maxInclusiveMs: number;
      errorCount: number;
    }
  >();
  const occtAgg = new Map<
    string,
    {
      operation: string;
      opType: string;
      callCount: number;
      totalInclusiveMs: number;
      totalExclusiveMs: number;
      maxInclusiveMs: number;
      errorCount: number;
      duplicateGroupCount: number;
      duplicateExtraCallCount: number;
      duplicateWastedInclusiveMs: number;
    }
  >();
  const dupPatternAgg = new Map<
    string,
    {
      categories: Set<DuplicateCandidateCategory>;
      operation: string;
      opType: string;
      exams: Set<string>;
      totalGroupCount: number;
      totalExtraCallCount: number;
      totalWastedInclusiveMs: number;
      totalWastedExclusiveMs: number;
    }
  >();
  const cacheAgg = new Map<CacheBucketName, { hits: number; misses: number }>();

  for (const report of reports) {
    for (const f of report.featureRankings) {
      let entry = featTypeAgg.get(f.featureType);
      if (!entry) {
        entry = {
          exams: new Set<string>(),
          callCount: 0,
          cacheHitCount: 0,
          totalInclusiveMs: 0,
          totalExclusiveMs: 0,
          maxInclusiveMs: 0,
        };
        featTypeAgg.set(f.featureType, entry);
      }
      entry.exams.add(report.examId);
      entry.callCount += f.callCount;
      entry.cacheHitCount += f.cacheHitCount;
      entry.totalInclusiveMs += f.totalInclusiveMs;
      entry.totalExclusiveMs += f.totalExclusiveMs;
      if (f.maxInclusiveMs > entry.maxInclusiveMs) entry.maxInclusiveMs = f.maxInclusiveMs;
    }

    for (const p of report.procedureRankings) {
      const key = `${p.opType}::${p.operation}`;
      let entry = procAgg.get(key);
      if (!entry) {
        entry = {
          operation: p.operation,
          opType: p.opType,
          callers: new Set<string>(),
          callCount: 0,
          totalInclusiveMs: 0,
          totalExclusiveMs: 0,
          maxInclusiveMs: 0,
          errorCount: 0,
        };
        procAgg.set(key, entry);
      }
      for (const c of p.callerSources) entry.callers.add(c);
      entry.callCount += p.callCount;
      entry.totalInclusiveMs += p.totalInclusiveMs;
      entry.totalExclusiveMs += p.totalExclusiveMs;
      if (p.maxInclusiveMs > entry.maxInclusiveMs) entry.maxInclusiveMs = p.maxInclusiveMs;
      entry.errorCount += p.errorCount;
    }

    for (const o of report.occtApiStats) {
      const key = `${o.opType}::${o.operation}`;
      let entry = occtAgg.get(key);
      if (!entry) {
        entry = {
          operation: o.operation,
          opType: o.opType,
          callCount: 0,
          totalInclusiveMs: 0,
          totalExclusiveMs: 0,
          maxInclusiveMs: 0,
          errorCount: 0,
          duplicateGroupCount: 0,
          duplicateExtraCallCount: 0,
          duplicateWastedInclusiveMs: 0,
        };
        occtAgg.set(key, entry);
      }
      entry.callCount += o.callCount;
      entry.totalInclusiveMs += o.totalInclusiveMs;
      entry.totalExclusiveMs += o.totalExclusiveMs;
      if (o.maxInclusiveMs > entry.maxInclusiveMs) entry.maxInclusiveMs = o.maxInclusiveMs;
      entry.errorCount += o.errorCount;
      entry.duplicateGroupCount += o.duplicateGroupCount;
      entry.duplicateExtraCallCount += o.duplicateExtraCallCount;
      entry.duplicateWastedInclusiveMs += o.duplicateWastedInclusiveMs;
    }

    for (const g of report.duplicateCandidates) {
      const sortedCats = [...g.categories].sort();
      const patternKey = `${sortedCats.join('+')}::${g.opType}::${g.operation}`;
      let entry = dupPatternAgg.get(patternKey);
      if (!entry) {
        entry = {
          categories: new Set<DuplicateCandidateCategory>(),
          operation: g.operation,
          opType: g.opType,
          exams: new Set<string>(),
          totalGroupCount: 0,
          totalExtraCallCount: 0,
          totalWastedInclusiveMs: 0,
          totalWastedExclusiveMs: 0,
        };
        dupPatternAgg.set(patternKey, entry);
      }
      for (const c of g.categories) entry.categories.add(c);
      entry.exams.add(report.examId);
      entry.totalGroupCount++;
      entry.totalExtraCallCount += g.extraCallCount;
      entry.totalWastedInclusiveMs += g.wastedInclusiveMs;
      entry.totalWastedExclusiveMs += g.wastedExclusiveMs;
    }

    for (const c of report.cacheStats) {
      const prev = cacheAgg.get(c.bucket) ?? { hits: 0, misses: 0 };
      prev.hits += c.hits;
      prev.misses += c.misses;
      cacheAgg.set(c.bucket, prev);
    }
  }

  const featureTypeRankings: MultiExamFeatureTypeRanking[] = Array.from(featTypeAgg.entries())
    .map(([featureType, e]) => ({
      featureType,
      examCount: e.exams.size,
      callCount: e.callCount,
      cacheHitCount: e.cacheHitCount,
      totalInclusiveMs: roundMs(e.totalInclusiveMs),
      totalExclusiveMs: roundMs(e.totalExclusiveMs),
      avgInclusiveMs: roundMs(e.totalInclusiveMs / Math.max(1, e.callCount)),
      maxInclusiveMs: roundMs(e.maxInclusiveMs),
    }))
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs);

  const procedureRankings: ProcedureRankingEntry[] = Array.from(procAgg.values())
    .map((e) => ({
      operation: e.operation,
      opType: e.opType,
      callerSources: Array.from(e.callers).sort(),
      callCount: e.callCount,
      totalInclusiveMs: roundMs(e.totalInclusiveMs),
      totalExclusiveMs: roundMs(e.totalExclusiveMs),
      avgInclusiveMs: roundMs(e.totalInclusiveMs / Math.max(1, e.callCount)),
      maxInclusiveMs: roundMs(e.maxInclusiveMs),
      errorCount: e.errorCount,
    }))
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs);

  const occtApiStats: OcctApiSummaryEntry[] = Array.from(occtAgg.values())
    .map((e) => ({
      operation: e.operation,
      opType: e.opType,
      callCount: e.callCount,
      totalInclusiveMs: roundMs(e.totalInclusiveMs),
      totalExclusiveMs: roundMs(e.totalExclusiveMs),
      avgInclusiveMs: roundMs(e.totalInclusiveMs / Math.max(1, e.callCount)),
      maxInclusiveMs: roundMs(e.maxInclusiveMs),
      errorCount: e.errorCount,
      duplicateGroupCount: e.duplicateGroupCount,
      duplicateExtraCallCount: e.duplicateExtraCallCount,
      duplicateWastedInclusiveMs: roundMs(e.duplicateWastedInclusiveMs),
    }))
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs);

  const recurringDuplicatePatterns: MultiExamDuplicatePattern[] = Array.from(dupPatternAgg.entries())
    .map(([patternKey, e]) => ({
      patternKey,
      categories: Array.from(e.categories).sort(),
      operation: e.operation,
      opType: e.opType,
      examCount: e.exams.size,
      examIds: Array.from(e.exams).sort(),
      totalGroupCount: e.totalGroupCount,
      totalExtraCallCount: e.totalExtraCallCount,
      totalWastedInclusiveMs: roundMs(e.totalWastedInclusiveMs),
      totalWastedExclusiveMs: roundMs(e.totalWastedExclusiveMs),
    }))
    .sort((a, b) => b.totalWastedInclusiveMs - a.totalWastedInclusiveMs);

  const cacheStats: CacheBucketStats[] = Array.from(cacheAgg.entries()).map(([bucket, c]) => {
    const total = c.hits + c.misses;
    return {
      bucket,
      hits: c.hits,
      misses: c.misses,
      total,
      hitRate: total > 0 ? roundMs((c.hits / total) * 100) : 0,
    };
  });

  return {
    schemaVersion: '1.0.0',
    generatedAtIso: new Date().toISOString(),
    examCount: reports.length,
    totals: {
      totalWallDurationMs: roundMs(reports.reduce((s, r) => s + r.totals.wallDurationMs, 0)),
      totalStageCount: reports.reduce((s, r) => s + r.totals.stageCount, 0),
      totalFeatureSpanCount: reports.reduce((s, r) => s + r.totals.featureSpanCount, 0),
      totalProcedureSpanCount: reports.reduce((s, r) => s + r.totals.procedureSpanCount, 0),
      totalOcctApiSpanCount: reports.reduce((s, r) => s + r.totals.occtApiSpanCount, 0),
      totalDuplicateGroupCount: reports.reduce((s, r) => s + r.totals.duplicateGroupCount, 0),
      totalDuplicateExtraCallCount: reports.reduce((s, r) => s + r.totals.duplicateExtraCallCount, 0),
      totalDuplicateWastedInclusiveMs: roundMs(
        reports.reduce((s, r) => s + r.totals.duplicateWastedInclusiveMs, 0)
      ),
      totalDuplicateWastedExclusiveMs: roundMs(
        reports.reduce((s, r) => s + r.totals.duplicateWastedExclusiveMs, 0)
      ),
    },
    exams,
    featureTypeRankings,
    procedureRankings,
    occtApiStats,
    recurringDuplicatePatterns,
    cacheStats,
  };
}
