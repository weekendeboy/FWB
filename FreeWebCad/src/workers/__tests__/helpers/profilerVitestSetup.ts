/**
 * Vitest Headless OCCT 效能分析自動掛鉤 Setup（無須修改任何既有測試檔）
 * File: FreeWebCad/src/workers/__tests__/helpers/profilerVitestSetup.ts
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect } from 'vitest';
import {
  buildKernelProfileReport,
  disableKernelProfiler,
  enableKernelProfiler,
  formatProfileSummaryMarkdown,
  getKernelProfiler,
  resetKernelProfiler,
  setProfilerContextStore,
} from '../../cad/profiler';

const spanStackStorage = new AsyncLocalStorage<number[]>();
setProfilerContextStore({
  getStack: () => spanStackStorage.getStore() ?? [],
  runWithStack: <T>(stack: number[], fn: () => T): T => spanStackStorage.run(stack, fn),
});

let setupStageSpanId: number | null = null;
let activeTestStageSpanId: number | null = null;
let resolvedExamId = 'headless-occt';
let resolvedTestFile = '';

function deriveExamId(testPath: string | undefined): string {
  if (!testPath) return 'headless-occt';
  const base = path.basename(testPath);
  return base.replace(/\.occt\.test\.ts$/i, '').replace(/\.test\.ts$/i, '');
}

beforeAll(() => {
  const testPath = expect.getState().testPath;
  resolvedTestFile = testPath ? path.relative(process.cwd(), testPath).replace(/\\/g, '/') : '';
  resolvedExamId = deriveExamId(testPath);
  resetKernelProfiler({ examId: resolvedExamId, testFile: resolvedTestFile });
  enableKernelProfiler();
  setupStageSpanId = getKernelProfiler().startStage('beforeAll / setup');
});

beforeEach((ctx) => {
  const profiler = getKernelProfiler();
  if (setupStageSpanId !== null) {
    profiler.endStage(setupStageSpanId, 'OK');
    setupStageSpanId = null;
  }
  activeTestStageSpanId = profiler.startStage(ctx.task.name);
});

afterEach((ctx) => {
  const profiler = getKernelProfiler();
  if (activeTestStageSpanId !== null) {
    const failed = ctx.task.result?.state === 'fail';
    const firstErr = ctx.task.result?.errors?.[0];
    const errMsg = firstErr ? String(firstErr.message ?? firstErr) : undefined;
    profiler.endStage(activeTestStageSpanId, failed ? 'ERROR' : 'OK', errMsg);
    activeTestStageSpanId = null;
  }
});

afterAll(() => {
  const profiler = getKernelProfiler();
  if (activeTestStageSpanId !== null) {
    profiler.endStage(activeTestStageSpanId, 'OK');
    activeTestStageSpanId = null;
  }
  if (setupStageSpanId !== null) {
    profiler.endStage(setupStageSpanId, 'OK');
    setupStageSpanId = null;
  }

  const report = buildKernelProfileReport(profiler);
  const outDir = process.env.FWC_PROFILE_OUT_DIR
    ? path.resolve(process.cwd(), process.env.FWC_PROFILE_OUT_DIR)
    : path.resolve(process.cwd(), 'reports/profiles');
  fs.mkdirSync(outDir, { recursive: true });

  const jsonPath = path.join(outDir, `${resolvedExamId}.profile.json`);
  const mdPath = path.join(outDir, `${resolvedExamId}.profile.md`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(mdPath, formatProfileSummaryMarkdown(report), 'utf8');

  const topFeatures = report.featureRankings
    .slice(0, 5)
    .map((f) => `${f.featureId}(${f.totalInclusiveMs.toFixed(0)}ms)`)
    .join(', ');
  const topOcct = report.occtApiStats
    .slice(0, 5)
    .map((o) => `${o.operation}×${o.callCount}(${o.totalInclusiveMs.toFixed(0)}ms)`)
    .join(', ');
  const topDups = report.duplicateCandidates
    .slice(0, 5)
    .map((d) => `${d.groupKey}:${d.operation}×${d.callCount}(+${d.wastedInclusiveMs.toFixed(0)}ms)`)
    .join(', ');

  console.log(
    `[KERNEL_PROFILER] exam=${report.examId} wall=${report.totals.wallDurationMs.toFixed(1)}ms spans=${report.totals.spanCount} (S=${report.totals.stageCount}/F=${report.totals.featureSpanCount}/P=${report.totals.procedureSpanCount}/O=${report.totals.occtApiSpanCount}) dups=${report.totals.duplicateGroupCount} extraCalls=${report.totals.duplicateExtraCallCount} wastedIncl=${report.totals.duplicateWastedInclusiveMs.toFixed(1)}ms`
  );
  console.log(`[KERNEL_PROFILER] topFeatures: ${topFeatures || 'none'}`);
  console.log(`[KERNEL_PROFILER] topOcctApis: ${topOcct || 'none'}`);
  console.log(`[KERNEL_PROFILER] topDuplicates: ${topDups || 'none'}`);
  console.log(`[KERNEL_PROFILER] saved: ${jsonPath}`);
  console.log(`[KERNEL_PROFILER] saved: ${mdPath}`);

  disableKernelProfiler();
});
