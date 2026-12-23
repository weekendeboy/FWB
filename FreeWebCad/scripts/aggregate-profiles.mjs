/**
 * 跨考題 CAD Kernel Performance Profile 彙總腳本
 * Usage: node scripts/aggregate-profiles.mjs [profilesDir]
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

function roundMs(value) {
  return Math.round(value * 1000) / 1000;
}

const targetDir = process.argv[2]
  ? path.resolve(process.cwd(), process.argv[2])
  : path.resolve(process.cwd(), 'reports/profiles');

if (!fs.existsSync(targetDir)) {
  console.error(`[aggregate-profiles] Directory not found: ${targetDir}`);
  process.exit(1);
}

const files = fs
  .readdirSync(targetDir)
  .filter((f) => f.endsWith('.profile.json'))
  .sort();

if (files.length === 0) {
  console.error(`[aggregate-profiles] No *.profile.json files found in: ${targetDir}`);
  process.exit(1);
}

const reports = files.map((file) => {
  const fullPath = path.join(targetDir, file);
  return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
});

const exams = reports.map((r) => ({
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

const featTypeAgg = new Map();
const procAgg = new Map();
const occtAgg = new Map();
const dupAgg = new Map();
const cacheAgg = new Map();

for (const r of reports) {
  for (const f of r.featureRankings ?? []) {
    const prev = featTypeAgg.get(f.featureType) ?? {
      featureType: f.featureType,
      exams: new Set(),
      callCount: 0,
      cacheHitCount: 0,
      totalInclusiveMs: 0,
      totalExclusiveMs: 0,
      maxInclusiveMs: 0,
    };
    prev.exams.add(r.examId);
    prev.callCount += f.callCount;
    prev.cacheHitCount += f.cacheHitCount;
    prev.totalInclusiveMs += f.totalInclusiveMs;
    prev.totalExclusiveMs += f.totalExclusiveMs;
    if (f.maxInclusiveMs > prev.maxInclusiveMs) prev.maxInclusiveMs = f.maxInclusiveMs;
    featTypeAgg.set(f.featureType, prev);
  }

  for (const p of r.procedureRankings ?? []) {
    const key = `${p.opType}::${p.operation}`;
    const prev = procAgg.get(key) ?? {
      operation: p.operation,
      opType: p.opType,
      callers: new Set(),
      callCount: 0,
      totalInclusiveMs: 0,
      totalExclusiveMs: 0,
      maxInclusiveMs: 0,
      errorCount: 0,
    };
    for (const c of p.callerSources ?? []) prev.callers.add(c);
    prev.callCount += p.callCount;
    prev.totalInclusiveMs += p.totalInclusiveMs;
    prev.totalExclusiveMs += p.totalExclusiveMs;
    if (p.maxInclusiveMs > prev.maxInclusiveMs) prev.maxInclusiveMs = p.maxInclusiveMs;
    prev.errorCount += p.errorCount;
    procAgg.set(key, prev);
  }

  for (const o of r.occtApiStats ?? []) {
    const key = `${o.opType}::${o.operation}`;
    const prev = occtAgg.get(key) ?? {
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
    prev.callCount += o.callCount;
    prev.totalInclusiveMs += o.totalInclusiveMs;
    prev.totalExclusiveMs += o.totalExclusiveMs;
    if (o.maxInclusiveMs > prev.maxInclusiveMs) prev.maxInclusiveMs = o.maxInclusiveMs;
    prev.errorCount += o.errorCount;
    prev.duplicateGroupCount += o.duplicateGroupCount;
    prev.duplicateExtraCallCount += o.duplicateExtraCallCount;
    prev.duplicateWastedInclusiveMs += o.duplicateWastedInclusiveMs;
    occtAgg.set(key, prev);
  }

  for (const g of r.duplicateCandidates ?? []) {
    const sortedCats = [...(g.categories ?? [])].sort();
    const patternKey = `${sortedCats.join('+')}::${g.opType}::${g.operation}`;
    const prev = dupAgg.get(patternKey) ?? {
      patternKey,
      categories: new Set(),
      operation: g.operation,
      opType: g.opType,
      exams: new Set(),
      totalGroupCount: 0,
      totalExtraCallCount: 0,
      totalWastedInclusiveMs: 0,
      totalWastedExclusiveMs: 0,
    };
    for (const c of sortedCats) prev.categories.add(c);
    prev.exams.add(r.examId);
    prev.totalGroupCount++;
    prev.totalExtraCallCount += g.extraCallCount;
    prev.totalWastedInclusiveMs += g.wastedInclusiveMs;
    prev.totalWastedExclusiveMs += g.wastedExclusiveMs;
    dupAgg.set(patternKey, prev);
  }

  for (const c of r.cacheStats ?? []) {
    const prev = cacheAgg.get(c.bucket) ?? { hits: 0, misses: 0 };
    prev.hits += c.hits;
    prev.misses += c.misses;
    cacheAgg.set(c.bucket, prev);
  }
}

const aggregate = {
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
  featureTypeRankings: Array.from(featTypeAgg.values())
    .map((e) => ({
      featureType: e.featureType,
      examCount: e.exams.size,
      callCount: e.callCount,
      cacheHitCount: e.cacheHitCount,
      totalInclusiveMs: roundMs(e.totalInclusiveMs),
      totalExclusiveMs: roundMs(e.totalExclusiveMs),
      avgInclusiveMs: roundMs(e.totalInclusiveMs / Math.max(1, e.callCount)),
      maxInclusiveMs: roundMs(e.maxInclusiveMs),
    }))
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs),
  procedureRankings: Array.from(procAgg.values())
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
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs),
  occtApiStats: Array.from(occtAgg.values())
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
    .sort((a, b) => b.totalInclusiveMs - a.totalInclusiveMs),
  recurringDuplicatePatterns: Array.from(dupAgg.values())
    .map((e) => ({
      patternKey: e.patternKey,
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
    .sort((a, b) => b.totalWastedInclusiveMs - a.totalWastedInclusiveMs),
  cacheStats: Array.from(cacheAgg.entries()).map(([bucket, c]) => {
    const total = c.hits + c.misses;
    return {
      bucket,
      hits: c.hits,
      misses: c.misses,
      total,
      hitRate: total > 0 ? roundMs((c.hits / total) * 100) : 0,
    };
  }),
};

const mdLines = [
  `# Multi-Exam CAD Kernel Profile Aggregate (${aggregate.examCount} exams)`,
  '',
  `- Generated: \`${aggregate.generatedAtIso}\``,
  `- Total Wall Duration: **${aggregate.totals.totalWallDurationMs.toFixed(2)} ms**`,
  `- Total Spans: Features **${aggregate.totals.totalFeatureSpanCount}**, Procedures **${aggregate.totals.totalProcedureSpanCount}**, OCCT APIs **${aggregate.totals.totalOcctApiSpanCount}**`,
  `- Duplicate Totals: **${aggregate.totals.totalDuplicateGroupCount}** groups, **${aggregate.totals.totalDuplicateExtraCallCount}** extra calls, wasted inclusive **${aggregate.totals.totalDuplicateWastedInclusiveMs.toFixed(2)} ms** (exclusive **${aggregate.totals.totalDuplicateWastedExclusiveMs.toFixed(2)} ms**)`,
  '',
  '## 1. Per-Exam Summary',
  '| Exam ID | Wall (ms) | Stages | Features | OCCT APIs | Dup Groups | Dup Extra | Wasted Incl (ms) |',
  '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...exams.map(
    (e) =>
      `| \`${e.examId}\` | ${e.wallDurationMs.toFixed(2)} | ${e.stageCount} | ${e.featureSpanCount} | ${e.occtApiSpanCount} | ${e.duplicateGroupCount} | ${e.duplicateExtraCallCount} | ${e.duplicateWastedInclusiveMs.toFixed(2)} |`
  ),
  '',
  '## 2. Aggregated Feature Type Rankings',
  '| Feature Type | Exams | Calls | Cache Hits | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) |',
  '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...aggregate.featureTypeRankings.map(
    (f) =>
      `| ${f.featureType} | ${f.examCount} | ${f.callCount} | ${f.cacheHitCount} | ${f.totalInclusiveMs.toFixed(2)} | ${f.totalExclusiveMs.toFixed(2)} | ${f.avgInclusiveMs.toFixed(2)} | ${f.maxInclusiveMs.toFixed(2)} |`
  ),
  '',
  '## 3. Aggregated OCCT API Stats',
  '| Operation | OpType | Calls | Total Incl (ms) | Total Excl (ms) | Avg (ms) | Max (ms) | Dup Extra | Dup Wasted (ms) |',
  '| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ...aggregate.occtApiStats.map(
    (o) =>
      `| \`${o.operation}\` | ${o.opType} | ${o.callCount} | ${o.totalInclusiveMs.toFixed(2)} | ${o.totalExclusiveMs.toFixed(2)} | ${o.avgInclusiveMs.toFixed(2)} | ${o.maxInclusiveMs.toFixed(2)} | ${o.duplicateExtraCallCount} | ${o.duplicateWastedInclusiveMs.toFixed(2)} |`
  ),
  '',
  '## 4. Top Recurring Duplicate Candidate Patterns',
  '| Categories | Operation | Exams | Groups | Extra Calls | Wasted Incl (ms) | Wasted Excl (ms) |',
  '| :--- | :--- | ---: | ---: | ---: | ---: | ---: |',
  ...aggregate.recurringDuplicatePatterns.slice(0, 30).map(
    (d) =>
      `| ${d.categories.join(', ')} | \`${d.operation}\` | ${d.examCount} | ${d.totalGroupCount} | ${d.totalExtraCallCount} | ${d.totalWastedInclusiveMs.toFixed(2)} | ${d.totalWastedExclusiveMs.toFixed(2)} |`
  ),
  '',
];

const jsonOut = path.join(targetDir, 'aggregate-summary.json');
const mdOut = path.join(targetDir, 'aggregate-summary.md');
fs.writeFileSync(jsonOut, JSON.stringify(aggregate, null, 2), 'utf8');
fs.writeFileSync(mdOut, mdLines.join('\n'), 'utf8');

console.log(`[aggregate-profiles] Aggregated ${reports.length} report(s)`);
console.log(`[aggregate-profiles] saved: ${jsonOut}`);
console.log(`[aggregate-profiles] saved: ${mdOut}`);
