/**
 * CAD 核心四層效能分析器（Stage / Feature / Procedure / OCCT API）
 * File: FreeWebCad/src/workers/cad/profiler/kernelProfiler.ts
 */

import type {
  CacheBucketName,
  FeatureDependencyTelemetry,
  ParamPrimitive,
  ProfileLayer,
  ProfileSpanRecord,
  ProfileSpanStatus,
  ProfilerContextStore,
  ProfilerSessionOptions,
  ProfilerSpanPatch,
  ProfilerStartSpanOptions,
  ShapeIdentityRef,
} from './profilerTypes';
import { getOrAssignShapeIdentity, resetShapeIdentityTracker } from './shapeIdentityTracker';

const CACHE_BUCKETS: readonly CacheBucketName[] = [
  'dagFeatureCache',
  'tipMeshCache',
  'solidMassCache',
  'fusePairCheckCache',
];

let profilerEnabled = false;

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function createInitialCacheCounts(): Record<CacheBucketName, { hits: number; misses: number }> {
  return {
    dagFeatureCache: { hits: 0, misses: 0 },
    tipMeshCache: { hits: 0, misses: 0 },
    solidMassCache: { hits: 0, misses: 0 },
    fusePairCheckCache: { hits: 0, misses: 0 },
  };
}

export function isKernelProfilerEnabled(): boolean {
  return profilerEnabled;
}

export function enableKernelProfiler(): void {
  profilerEnabled = true;
}

export function disableKernelProfiler(): void {
  profilerEnabled = false;
}

export interface ProcedureMetaOptions {
  inputShapes?: unknown[];
  params?: Record<string, ParamPrimitive>;
  tolerance?: number | null;
}

export class KernelProfiler {
  private sessionStartMs = nowMs();
  private examId = 'unnamed-exam';
  private testFile = '';
  private spans: ProfileSpanRecord[] = [];
  private nextSpanId = 1;
  private activeStageSpanId: number | null = null;
  private syncStack: number[] = [];
  private contextStore: ProfilerContextStore;
  private featureDeps: FeatureDependencyTelemetry[] = [];
  private cacheCounts = createInitialCacheCounts();

  constructor() {
    this.contextStore = {
      getStack: () => this.syncStack,
      runWithStack: <T>(stack: number[], fn: () => T): T => {
        const prev = this.syncStack;
        this.syncStack = stack;
        try {
          return fn();
        } finally {
          this.syncStack = prev;
        }
      },
    };
  }

  public setContextStore(store: ProfilerContextStore): void {
    this.contextStore = store;
  }

  public reset(options?: ProfilerSessionOptions): void {
    resetShapeIdentityTracker();
    this.sessionStartMs = nowMs();
    this.examId = options?.examId ?? 'unnamed-exam';
    this.testFile = options?.testFile ?? '';
    this.spans = [];
    this.nextSpanId = 1;
    this.activeStageSpanId = null;
    this.syncStack = [];
    this.featureDeps = [];
    this.cacheCounts = createInitialCacheCounts();
  }

  public getSessionMetadata(): { examId: string; testFile: string; elapsedMs: number } {
    return {
      examId: this.examId,
      testFile: this.testFile,
      elapsedMs: Math.max(0, nowMs() - this.sessionStartMs),
    };
  }

  public getCurrentSpanId(): number | null {
    const stack = this.contextStore.getStack();
    if (stack.length > 0) {
      return stack[stack.length - 1];
    }
    return this.activeStageSpanId;
  }

  public getCurrentStageSpanId(): number | null {
    const curId = this.getCurrentSpanId();
    if (curId !== null) {
      const span = this.getSpanById(curId);
      if (span) {
        return span.layer === 'STAGE' ? span.spanId : span.stageSpanId;
      }
    }
    return this.activeStageSpanId;
  }

  public getSpanById(spanId: number): ProfileSpanRecord | undefined {
    const idx = spanId - 1;
    if (idx < 0 || idx >= this.spans.length) {
      return undefined;
    }
    return this.spans[idx];
  }

  public getAllSpans(): readonly ProfileSpanRecord[] {
    return this.spans;
  }

  public getFeatureDependencies(): readonly FeatureDependencyTelemetry[] {
    return this.featureDeps;
  }

  public getCacheCounts(): Record<CacheBucketName, { hits: number; misses: number }> {
    return {
      dagFeatureCache: { ...this.cacheCounts.dagFeatureCache },
      tipMeshCache: { ...this.cacheCounts.tipMeshCache },
      solidMassCache: { ...this.cacheCounts.solidMassCache },
      fusePairCheckCache: { ...this.cacheCounts.fusePairCheckCache },
    };
  }

  private resolveParentAndInherited(
    layer: ProfileLayer,
    explicitFeatureId: string | null | undefined,
    explicitFeatureType: string | null | undefined,
    explicitCallerSource: string | null | undefined
  ): {
    parentSpanId: number | null;
    stageSpanId: number | null;
    featureId: string | null;
    featureType: string | null;
    callerSource: string | null;
  } {
    const stack = this.contextStore.getStack();
    const stackTop = stack.length > 0 ? stack[stack.length - 1] : null;
    const parentSpanId =
      layer === 'STAGE' ? null : (stackTop ?? this.activeStageSpanId);

    let stageSpanId: number | null = layer === 'STAGE' ? null : this.activeStageSpanId;
    let featureId: string | null = explicitFeatureId ?? null;
    let featureType: string | null = explicitFeatureType ?? null;
    let callerSource: string | null = explicitCallerSource ?? null;

    if (parentSpanId !== null) {
      const immediateParent = this.getSpanById(parentSpanId);
      if (immediateParent && callerSource === null) {
        callerSource = immediateParent.operation;
      }
      let cursor: ProfileSpanRecord | undefined = immediateParent;
      let guard = 0;
      while (cursor && guard < 64) {
        guard++;
        if (stageSpanId === null && cursor.layer === 'STAGE') {
          stageSpanId = cursor.spanId;
        } else if (stageSpanId === null && cursor.stageSpanId !== null) {
          stageSpanId = cursor.stageSpanId;
        }
        if (featureId === null && cursor.featureId !== null) {
          featureId = cursor.featureId;
        }
        if (featureType === null && cursor.featureType !== null) {
          featureType = cursor.featureType;
        }
        if (stageSpanId !== null && featureId !== null && featureType !== null) {
          break;
        }
        cursor = cursor.parentSpanId !== null ? this.getSpanById(cursor.parentSpanId) : undefined;
      }
    }

    return { parentSpanId, stageSpanId, featureId, featureType, callerSource };
  }

  public startSpan(opts: ProfilerStartSpanOptions): number {
    const spanId = this.nextSpanId++;
    const inherited = this.resolveParentAndInherited(
      opts.layer,
      opts.featureId,
      opts.featureType,
      opts.callerSource
    );
    const startMs = Math.max(0, nowMs() - this.sessionStartMs);
    const record: ProfileSpanRecord = {
      spanId,
      parentSpanId: inherited.parentSpanId,
      stageSpanId: opts.layer === 'STAGE' ? spanId : inherited.stageSpanId,
      layer: opts.layer,
      operation: opts.operation,
      opType: opts.opType,
      featureId: inherited.featureId,
      featureType: inherited.featureType,
      callerSource: inherited.callerSource,
      startMs,
      endMs: startMs,
      inclusiveMs: 0,
      exclusiveMs: 0,
      inputShapes: opts.inputShapes ? [...opts.inputShapes] : [],
      outputShapes: opts.outputShapes ? [...opts.outputShapes] : [],
      ...(opts.params ? { params: { ...opts.params } } : {}),
      ...(opts.tolerance !== undefined ? { tolerance: opts.tolerance } : {}),
      status: 'OK',
      cacheStatus: opts.cacheStatus ?? 'N/A',
      ...(opts.upstreamFeatureIds ? { upstreamFeatureIds: [...opts.upstreamFeatureIds] } : {}),
    };
    this.spans.push(record);
    return spanId;
  }

  public endSpan(
    spanId: number,
    status: ProfileSpanStatus = 'OK',
    errorMessage?: string
  ): void {
    const span = this.getSpanById(spanId);
    if (!span) return;
    const endMs = Math.max(span.startMs, nowMs() - this.sessionStartMs);
    span.endMs = endMs;
    span.inclusiveMs = endMs - span.startMs;
    span.status = status;
    if (errorMessage !== undefined) {
      span.errorMessage = errorMessage;
    }
  }

  public annotateSpan(spanId: number, patch: ProfilerSpanPatch): void {
    const span = this.getSpanById(spanId);
    if (!span) return;
    if (patch.inputShapes) {
      span.inputShapes = [...patch.inputShapes];
    }
    if (patch.outputShapes) {
      span.outputShapes = [...patch.outputShapes];
    }
    if (patch.params) {
      span.params = { ...(span.params ?? {}), ...patch.params };
    }
    if (patch.tolerance !== undefined) {
      span.tolerance = patch.tolerance;
    }
    if (patch.status !== undefined) {
      span.status = patch.status;
    }
    if (patch.errorMessage !== undefined) {
      span.errorMessage = patch.errorMessage;
    }
    if (patch.cacheStatus !== undefined) {
      span.cacheStatus = patch.cacheStatus;
    }
  }

  public annotateCurrentSpan(patch: ProfilerSpanPatch): void {
    const spanId = this.getCurrentSpanId();
    if (spanId !== null) {
      this.annotateSpan(spanId, patch);
    }
  }

  public recordInstantSpan(
    opts: ProfilerStartSpanOptions & { status: ProfileSpanStatus; errorMessage?: string }
  ): number {
    const spanId = this.startSpan(opts);
    this.endSpan(spanId, opts.status, opts.errorMessage);
    return spanId;
  }

  public startStage(name: string, params?: Record<string, ParamPrimitive>): number {
    const spanId = this.startSpan({
      layer: 'STAGE',
      operation: name,
      opType: 'STAGE',
      callerSource: 'test-runner',
      params,
    });
    this.activeStageSpanId = spanId;
    return spanId;
  }

  public endStage(
    stageSpanId: number,
    status: ProfileSpanStatus = 'OK',
    errorMessage?: string
  ): void {
    this.endSpan(stageSpanId, status, errorMessage);
    if (this.activeStageSpanId === stageSpanId) {
      this.activeStageSpanId = null;
    }
  }

  public withSpan<T>(opts: ProfilerStartSpanOptions, fn: (spanId: number) => T): T {
    const spanId = this.startSpan(opts);
    const nextStack = [...this.contextStore.getStack(), spanId];
    let failed = false;
    let errMsg: string | undefined;
    try {
      return this.contextStore.runWithStack(nextStack, () => fn(spanId));
    } catch (err) {
      failed = true;
      errMsg = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      this.endSpan(spanId, failed ? 'ERROR' : this.getSpanById(spanId)?.status ?? 'OK', errMsg);
    }
  }

  public async withSpanAsync<T>(
    opts: ProfilerStartSpanOptions,
    fn: (spanId: number) => Promise<T>
  ): Promise<T> {
    const spanId = this.startSpan(opts);
    const nextStack = [...this.contextStore.getStack(), spanId];
    let failed = false;
    let errMsg: string | undefined;
    try {
      return await this.contextStore.runWithStack(nextStack, () => fn(spanId));
    } catch (err) {
      failed = true;
      errMsg = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      this.endSpan(spanId, failed ? 'ERROR' : this.getSpanById(spanId)?.status ?? 'OK', errMsg);
    }
  }

  public recordCacheEvent(bucket: CacheBucketName, hit: boolean): void {
    const entry = this.cacheCounts[bucket];
    if (hit) {
      entry.hits++;
    } else {
      entry.misses++;
    }
  }

  public recordFeatureDependency(telemetry: FeatureDependencyTelemetry): void {
    this.featureDeps.push({
      ...telemetry,
      upstreamFeatureIds: [...telemetry.upstreamFeatureIds],
    });
  }

  public getCacheBucketNames(): readonly CacheBucketName[] {
    return CACHE_BUCKETS;
  }
}

const kernelProfilerSingleton = new KernelProfiler();

export function getKernelProfiler(): KernelProfiler {
  return kernelProfilerSingleton;
}

export function setProfilerContextStore(store: ProfilerContextStore): void {
  kernelProfilerSingleton.setContextStore(store);
}

export function resetKernelProfiler(options?: ProfilerSessionOptions): void {
  kernelProfilerSingleton.reset(options);
}

export function recordCacheEvent(bucket: CacheBucketName, hit: boolean): void {
  if (!profilerEnabled) return;
  kernelProfilerSingleton.recordCacheEvent(bucket, hit);
}

export function recordFeatureDependency(telemetry: FeatureDependencyTelemetry): void {
  if (!profilerEnabled) return;
  kernelProfilerSingleton.recordFeatureDependency(telemetry);
}

function resolveInputShapeRefs(shapes?: unknown[]): ShapeIdentityRef[] | undefined {
  if (!shapes || shapes.length === 0) return undefined;
  const refs: ShapeIdentityRef[] = [];
  for (const s of shapes) {
    const ref = getOrAssignShapeIdentity(s);
    if (ref) refs.push(ref);
  }
  return refs.length > 0 ? refs : undefined;
}

export function profileFeature<T>(
  featureId: string,
  featureType: string,
  upstreamFeatureIds: string[],
  fn: (spanId: number) => T
): T {
  if (!profilerEnabled) {
    return fn(-1);
  }
  return kernelProfilerSingleton.withSpan(
    {
      layer: 'FEATURE',
      operation: `${featureType}:${featureId}`,
      opType: featureType,
      featureId,
      featureType,
      callerSource: 'DAGEngine.recomputeDocument',
      upstreamFeatureIds,
      cacheStatus: 'MISS',
    },
    fn
  );
}

export function profileProcedure<T>(
  operation: string,
  opType: string,
  callerSource: string,
  fn: () => T,
  meta?: ProcedureMetaOptions
): T {
  if (!profilerEnabled) {
    return fn();
  }
  const inputShapes = resolveInputShapeRefs(meta?.inputShapes);
  return kernelProfilerSingleton.withSpan(
    {
      layer: 'PROCEDURE',
      operation,
      opType,
      callerSource,
      ...(inputShapes ? { inputShapes } : {}),
      ...(meta?.params ? { params: meta.params } : {}),
      ...(meta?.tolerance !== undefined ? { tolerance: meta.tolerance } : {}),
    },
    () => fn()
  );
}

export async function profileProcedureAsync<T>(
  operation: string,
  opType: string,
  callerSource: string,
  fn: () => Promise<T>,
  meta?: ProcedureMetaOptions
): Promise<T> {
  if (!profilerEnabled) {
    return fn();
  }
  const inputShapes = resolveInputShapeRefs(meta?.inputShapes);
  return kernelProfilerSingleton.withSpanAsync(
    {
      layer: 'PROCEDURE',
      operation,
      opType,
      callerSource,
      ...(inputShapes ? { inputShapes } : {}),
      ...(meta?.params ? { params: meta.params } : {}),
      ...(meta?.tolerance !== undefined ? { tolerance: meta.tolerance } : {}),
    },
    () => fn()
  );
}

export function profileOcctCall<T>(
  operation: string,
  opType: string,
  callerSource: string | null,
  fn: (spanId: number) => T,
  meta?: ProcedureMetaOptions
): T {
  if (!profilerEnabled) {
    return fn(-1);
  }
  const inputShapes = resolveInputShapeRefs(meta?.inputShapes);
  return kernelProfilerSingleton.withSpan(
    {
      layer: 'OCCT_API',
      operation,
      opType,
      callerSource,
      ...(inputShapes ? { inputShapes } : {}),
      ...(meta?.params ? { params: meta.params } : {}),
      ...(meta?.tolerance !== undefined ? { tolerance: meta.tolerance } : {}),
    },
    fn
  );
}
