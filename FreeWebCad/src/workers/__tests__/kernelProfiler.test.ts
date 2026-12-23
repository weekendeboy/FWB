/**
 * CAD Kernel Performance Profiler 單元測試
 * File: FreeWebCad/src/workers/__tests__/kernelProfiler.test.ts
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { afterEach, describe, expect, it } from 'vitest';
import {
  aggregateProfileReports,
  buildKernelProfileReport,
  disableKernelProfiler,
  enableKernelProfiler,
  formatProfileSummaryMarkdown,
  getKernelProfiler,
  isKernelProfilerEnabled,
  profileFeature,
  profileOcctCall,
  profileProcedure,
  profileProcedureAsync,
  recordCacheEvent,
  recordFeatureDependency,
  resetKernelProfiler,
  setProfilerContextStore,
  tagBuilderOutputShape,
  tagExtractedSubSolid,
  tagRegistryShape,
} from '../cad/profiler';

function busyWaitMs(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // intentional short spin for deterministic inclusive/exclusive timing assertions
  }
}

describe('CAD Kernel Performance Profiler', () => {
  afterEach(() => {
    disableKernelProfiler();
  });

  it('未啟用時零記錄且不影響回傳值', () => {
    resetKernelProfiler({ examId: 'disabled-test', testFile: 'disabled.test.ts' });
    disableKernelProfiler();
    expect(isKernelProfilerEnabled()).toBe(false);

    const out = profileFeature('f1', 'PAD', [], () =>
      profileProcedure('validateGeometry', 'VALIDATION', 'geometryValidation', () =>
        profileOcctCall('BRepCheck_Analyzer', 'OCCT_BREP_CHECK', 'geometryValidation', () => 42)
      )
    );
    expect(out).toBe(42);
    expect(getKernelProfiler().getAllSpans().length).toBe(0);
  });

  it('完整追蹤四層階層與 ancestor 屬性繼承', () => {
    resetKernelProfiler({ examId: 'hierarchy-test', testFile: 'hierarchy.test.ts' });
    enableKernelProfiler();
    const profiler = getKernelProfiler();
    const stageId = profiler.startStage('Stage 1');

    profileFeature('pad-base', 'PAD', ['sk-base'], (featSpanId) => {
      expect(featSpanId).toBeGreaterThan(0);
      profileProcedure('validateGeometry', 'VALIDATION', 'geometryValidation', () => {
        profileOcctCall('BRepCheck_Analyzer', 'OCCT_BREP_CHECK', 'geometryValidation', () => {
          busyWaitMs(4);
          return true;
        });
      });
    });

    profiler.endStage(stageId, 'OK');
    const report = buildKernelProfileReport(profiler);

    expect(report.totals.stageCount).toBe(1);
    expect(report.totals.featureSpanCount).toBe(1);
    expect(report.totals.procedureSpanCount).toBe(1);
    expect(report.totals.occtApiSpanCount).toBe(1);

    const occtSpan = report.spans.find((s) => s.layer === 'OCCT_API')!;
    const procSpan = report.spans.find((s) => s.layer === 'PROCEDURE')!;
    const featSpan = report.spans.find((s) => s.layer === 'FEATURE')!;

    expect(featSpan.parentSpanId).toBe(stageId);
    expect(procSpan.parentSpanId).toBe(featSpan.spanId);
    expect(occtSpan.parentSpanId).toBe(procSpan.spanId);
    expect(occtSpan.stageSpanId).toBe(stageId);
    expect(occtSpan.featureId).toBe('pad-base');
    expect(occtSpan.featureType).toBe('PAD');
    expect(occtSpan.callerSource).toBe('geometryValidation');
  });

  it('巢狀同步與重疊非同步 Promise.all 的 Inclusive / Exclusive 時間不重複加總', async () => {
    const als = new AsyncLocalStorage<number[]>();
    setProfilerContextStore({
      getStack: () => als.getStore() ?? [],
      runWithStack: <T>(stack: number[], fn: () => T): T => als.run(stack, fn),
    });

    resetKernelProfiler({ examId: 'timing-test', testFile: 'timing.test.ts' });
    enableKernelProfiler();
    const profiler = getKernelProfiler();
    const stageId = profiler.startStage('Async Stage');

    // Sync nested: outer ~10ms, inner ~5ms -> exclusive ~5ms
    profileProcedure('outerSync', 'BOOLEAN_PIPELINE', 'test', () => {
      busyWaitMs(3);
      profileProcedure('innerSync', 'VALIDATION', 'test', () => {
        busyWaitMs(5);
      });
      busyWaitMs(2);
    });

    // Overlapping async children: two ~25ms awaits in parallel inside one parent
    await profileProcedureAsync('asyncParent', 'BOOLEAN_PIPELINE', 'test', async () => {
      await Promise.all([
        profileProcedureAsync('asyncChildA', 'COVERAGE', 'test', async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }),
        profileProcedureAsync('asyncChildB', 'COVERAGE', 'test', async () => {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }),
      ]);
    });

    profiler.endStage(stageId, 'OK');
    const report = buildKernelProfileReport(profiler);

    const outer = report.spans.find((s) => s.operation === 'outerSync')!;
    const inner = report.spans.find((s) => s.operation === 'innerSync')!;
    expect(outer.inclusiveMs).toBeGreaterThanOrEqual(inner.inclusiveMs);
    expect(outer.exclusiveMs).toBeGreaterThanOrEqual(0);
    expect(outer.exclusiveMs).toBeLessThanOrEqual(outer.inclusiveMs);
    expect(Math.abs(outer.exclusiveMs - (outer.inclusiveMs - inner.inclusiveMs))).toBeLessThanOrEqual(1.0);

    const asyncParent = report.spans.find((s) => s.operation === 'asyncParent')!;
    const asyncChildA = report.spans.find((s) => s.operation === 'asyncChildA')!;
    const asyncChildB = report.spans.find((s) => s.operation === 'asyncChildB')!;
    expect(asyncChildA.parentSpanId).toBe(asyncParent.spanId);
    expect(asyncChildB.parentSpanId).toBe(asyncParent.spanId);
    // Overlapping children must be interval-merged so exclusiveMs stays non-negative and small
    expect(asyncParent.exclusiveMs).toBeGreaterThanOrEqual(0);
    expect(asyncParent.exclusiveMs).toBeLessThan(15);
    expect(asyncParent.inclusiveMs).toBeGreaterThanOrEqual(20);
  });

  it('正確分類全部 6 種重複運算候選且不誤判不同輸入/版本/參數', () => {
    resetKernelProfiler({ examId: 'dup-test', testFile: 'dup.test.ts' });
    enableKernelProfiler();
    const profiler = getKernelProfiler();
    const stageId = profiler.startStage('Dup Stage');

    const shapeA = { id: 'A' };
    const shapeB = { id: 'B' };
    const shapeC = { id: 'C' };
    const subA0 = { id: 'A0' };
    const rawCutOut = { id: 'rawCutOut' };

    tagRegistryShape('feat-a', shapeA); // feat:feat-a@1
    tagRegistryShape('feat-b', shapeB); // feat:feat-b@1
    tagExtractedSubSolid(shapeA, subA0, 0);

    // 1. DUPLICATE_BREP_CHECK + CROSS_MODULE_DUPLICATE
    profileProcedure('modA', 'VALIDATION', 'modA', () => {
      profileOcctCall('BRepCheck_Analyzer', 'OCCT_BREP_CHECK', 'modA', () => true, {
        inputShapes: [shapeA],
        params: { geomControls: true },
      });
    });
    profileProcedure('modB', 'VALIDATION', 'modB', () => {
      profileOcctCall('BRepCheck_Analyzer', 'OCCT_BREP_CHECK', 'modB', () => true, {
        inputShapes: [shapeA],
        params: { geomControls: true },
      });
    });

    // 2. DUPLICATE_VOLUME_CALC
    profileOcctCall('BRepGProp.VolumeProperties_1', 'OCCT_VOLUME_PROPERTIES', 'modA', () => 10, {
      inputShapes: [subA0],
      params: { onlyClosed: false },
    });
    profileOcctCall('BRepGProp.VolumeProperties_1', 'OCCT_VOLUME_PROPERTIES', 'modA', () => 10, {
      inputShapes: [subA0],
      params: { onlyClosed: false },
    });

    // 3. REBUILT_INTERMEDIATE_BOOLEAN (and commutative sorting for COMMON)
    profileOcctCall('BRepAlgoAPI_Common.Build', 'OCCT_COMMON', 'modA', () => rawCutOut, {
      inputShapes: [shapeA, shapeB],
      tolerance: 0,
    });
    profileOcctCall('BRepAlgoAPI_Common.Build', 'OCCT_COMMON', 'modA', () => ({}), {
      inputShapes: [shapeB, shapeA],
      tolerance: 0,
    });

    // 4. DUPLICATE_OCCT_OP (shape copy) + alias canonicalization check
    tagBuilderOutputShape('OCCT_CUT', 999, rawCutOut);
    profileOcctCall('BRepBuilderAPI_Copy_2', 'OCCT_SHAPE_COPY', 'modA', () => ({}), {
      inputShapes: [rawCutOut],
      params: { copyGeom: false },
    });
    tagRegistryShape('feat-cut', rawCutOut); // aliases out:OCCT_CUT#999@1 -> feat:feat-cut@1
    profileOcctCall('BRepBuilderAPI_Copy_2', 'OCCT_SHAPE_COPY', 'modA', () => ({}), {
      inputShapes: [rawCutOut],
      params: { copyGeom: false },
    });

    // 5. UNNECESSARY_DOWNSTREAM_RECOMPUTE
    profileFeature('feat-downstream', 'FILLET', ['feat-a'], (fSpanId) => {
      recordFeatureDependency({
        featureId: 'feat-downstream',
        featureType: 'FILLET',
        stageSpanId: stageId,
        upstreamFeatureIds: ['feat-a'],
        hasDirtyUpstream: false,
        upstreamChanged: true,
        fingerprintMatched: true,
        recomputed: true,
        cacheHit: false,
        spanId: fSpanId,
      });
    });

    // Negative cases: different shape, different tolerance, different revision
    tagRegistryShape('feat-c', shapeC);
    profileOcctCall('BRepCheck_Analyzer', 'OCCT_BREP_CHECK', 'modA', () => true, {
      inputShapes: [shapeC],
      params: { geomControls: true },
    });
    profileOcctCall('BRepCheck_Analyzer', 'OCCT_BREP_CHECK', 'modA', () => true, {
      inputShapes: [shapeA],
      params: { geomControls: false },
    });
    tagRegistryShape('feat-a', shapeA); // bumps revision to @2
    profileOcctCall('BRepCheck_Analyzer', 'OCCT_BREP_CHECK', 'modA', () => true, {
      inputShapes: [shapeA],
      params: { geomControls: true },
    });

    recordCacheEvent('dagFeatureCache', true);
    recordCacheEvent('dagFeatureCache', false);

    profiler.endStage(stageId, 'OK');
    const report = buildKernelProfileReport(profiler);

    const allCats = new Set(report.duplicateCandidates.flatMap((g) => g.categories));
    expect(allCats.has('DUPLICATE_BREP_CHECK')).toBe(true);
    expect(allCats.has('CROSS_MODULE_DUPLICATE')).toBe(true);
    expect(allCats.has('DUPLICATE_VOLUME_CALC')).toBe(true);
    expect(allCats.has('REBUILT_INTERMEDIATE_BOOLEAN')).toBe(true);
    expect(allCats.has('DUPLICATE_OCCT_OP')).toBe(true);
    expect(allCats.has('UNNECESSARY_DOWNSTREAM_RECOMPUTE')).toBe(true);

    // Ensure BRepCheck duplicate group has strictly 2 calls (shapeC, geomControls=false, and @2 were NOT merged in)
    const brepDup = report.duplicateCandidates.find((g) =>
      g.categories.includes('DUPLICATE_BREP_CHECK')
    )!;
    expect(brepDup.callCount).toBe(2);
    expect(brepDup.extraCallCount).toBe(1);

    const md = formatProfileSummaryMarkdown(report);
    expect(md).toContain('# CAD Kernel Performance Profile');
    expect(md).toContain('DUPLICATE_BREP_CHECK');

    // Cross-exam aggregation check
    const agg = aggregateProfileReports([report, report]);
    expect(agg.examCount).toBe(2);
    expect(agg.totals.totalOcctApiSpanCount).toBe(report.totals.occtApiSpanCount * 2);
    expect(agg.totals.totalDuplicateGroupCount).toBe(report.totals.duplicateGroupCount * 2);
  });
});
