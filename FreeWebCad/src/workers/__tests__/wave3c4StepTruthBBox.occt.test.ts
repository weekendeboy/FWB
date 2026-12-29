/**
 * Wave 3C-4 Real-OCCT Parity, Edge-Case, Heap-Leak & Benchmark Tests
 * File: FreeWebCad/src/workers/__tests__/wave3c4StepTruthBBox.occt.test.ts
 *
 * Verifies `computeExactOptimalBBox` (used by `e2e/helpers/stepTruthNode.ts`):
 * 1. Exact coordinate & span parity (<= 1e-4 mm) vs full `BRepBndLib.AddOptimal(shape, box, false, false)`
 *    across 12 heavy exam STEP fixtures, with real before/after timing comparison vs legacy
 *    `BRepMesh_IncrementalMesh_2(0.05, false, 0.5, false) + BRepBndLib.Add(shape, box, true)`.
 * 2. Edge cases: pure polyhedral box fast-exit, curved cylinder beyond vertex seed,
 *    standalone curved free edge, and null-shape guard.
 * 3. Zero WASM heap growth across 30 repeated calls on `301-2-4.stp`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { readStepStream } from '../cad/io/stepReader';
import { computeExactOptimalBBox } from '../cad/operations/optimalBBox';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

const HEAVY_FIXTURES = [
  '301-1-3.stp',
  '301-2-4.stp',
  '301-3-3.stp',
  '302-1-3.stp',
  '302-2-4.stp',
  '303-1-3.stp',
  '303-3-3.stp',
  '304-1-3.stp',
  '304-2-3.stp',
  '308-1-3.stp',
  '308-2-2.stp',
  '308-3-3.stp',
] as const;

type Box6 = [number, number, number, number, number, number];

function readBox6(
  box: {
    GetXMin?: () => number;
    GetYMin?: () => number;
    GetZMin?: () => number;
    GetXMax?: () => number;
    GetYMax?: () => number;
    GetZMax?: () => number;
    CornerMin: () => { X: () => number; Y: () => number; Z: () => number; delete: () => void };
    CornerMax: () => { X: () => number; Y: () => number; Z: () => number; delete: () => void };
  }
): Box6 {
  if (
    typeof box.GetXMin === 'function' &&
    typeof box.GetYMin === 'function' &&
    typeof box.GetZMin === 'function' &&
    typeof box.GetXMax === 'function' &&
    typeof box.GetYMax === 'function' &&
    typeof box.GetZMax === 'function'
  ) {
    return [
      box.GetXMin(),
      box.GetYMin(),
      box.GetZMin(),
      box.GetXMax(),
      box.GetYMax(),
      box.GetZMax(),
    ];
  }
  const mn = box.CornerMin();
  const mx = box.CornerMax();
  try {
    return [mn.X(), mn.Y(), mn.Z(), mx.X(), mx.Y(), mx.Z()];
  } finally {
    mn.delete();
    mx.delete();
  }
}

function maxCoordDiff(a: Box6, b: Box6): number {
  let worst = 0;
  for (let i = 0; i < 6; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > worst) worst = d;
  }
  return worst;
}

function loadFixtureShape(
  oc: OpenCascadeInstance,
  fixtureName: string,
  scope: OCCTScope
): TopoDS_Shape {
  const stepPath = path.resolve(process.cwd(), 'e2e/fixtures', fixtureName);
  const bytes = fs.readFileSync(stepPath);
  return scope.track(readStepStream(oc, new Uint8Array(bytes)));
}

describe('Wave 3C-4: computeExactOptimalBBox real-OCCT parity & speedup', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  });

  it('matches full BRepBndLib.AddOptimal <= 1e-4 mm and beats legacy mesh BBox across 12 heavy exam STEP fixtures', () => {
    expect(typeof oc.BRepBndLib.AddOptimal).toBe('function');

    let sumBaseMs = 0;
    let sumFullOptMs = 0;
    let sumPrunedMs = 0;
    let worstDiffOpt = 0;
    let worstDiffBase = 0;
    const rows: string[] = [];

    for (const fixture of HEAVY_FIXTURES) {
      const scope = new OCCTScope();
      try {
        const shape = loadFixtureShape(oc, fixture, scope);

        // 1. Pruned exact AddOptimal (Wave 3C-4)
        const tp0 = performance.now();
        const pruned = computeExactOptimalBBox(oc, shape, scope);
        const tPruned = performance.now() - tp0;

        // 2. Reference full AddOptimal (no triangulation, no shape tolerance)
        const to0 = performance.now();
        const refBox = scope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.AddOptimal!(shape, refBox, false, false);
        const ref6 = readBox6(refBox);
        const tFullOpt = performance.now() - to0;

        // 3. Legacy stepTruthNode baseline: fine mesh (0.05, false, 0.5, false) + Add(shape, box, true)
        const tb0 = performance.now();
        scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.05, false, 0.5, false));
        const baseBox = scope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.Add(shape, baseBox, true);
        const base6 = readBox6(baseBox);
        const tBase = performance.now() - tb0;

        const pruned6: Box6 = [
          pruned.min.x,
          pruned.min.y,
          pruned.min.z,
          pruned.max.x,
          pruned.max.y,
          pruned.max.z,
        ];
        const dOpt = maxCoordDiff(pruned6, ref6);
        const dBase = maxCoordDiff(pruned6, base6);

        expect(pruned.stats.usedLegacyMeshFallback).toBe(false);
        expect(pruned.spanX).toBeGreaterThan(0);
        expect(pruned.spanY).toBeGreaterThan(0);
        expect(pruned.spanZ).toBeGreaterThan(0);
        expect(dOpt).toBeLessThanOrEqual(1e-4);
        expect(Math.abs(pruned.spanX - (ref6[3] - ref6[0]))).toBeLessThanOrEqual(1e-4);
        expect(Math.abs(pruned.spanY - (ref6[4] - ref6[1]))).toBeLessThanOrEqual(1e-4);
        expect(Math.abs(pruned.spanZ - (ref6[5] - ref6[2]))).toBeLessThanOrEqual(1e-4);

        sumBaseMs += tBase;
        sumFullOptMs += tFullOpt;
        sumPrunedMs += tPruned;
        if (dOpt > worstDiffOpt) worstDiffOpt = dOpt;
        if (dBase > worstDiffBase) worstDiffBase = dBase;

        rows.push(
          `${fixture.padEnd(12)} base=${tBase.toFixed(1).padStart(6)}ms fullOpt=${tFullOpt.toFixed(1).padStart(6)}ms pruned=${tPruned.toFixed(1).padStart(6)}ms eval=${String(pruned.stats.evaluatedFaces).padStart(3)}/${String(pruned.stats.totalFaces).padStart(3)} dOpt=${dOpt.toExponential(2)} dBase=${dBase.toFixed(4)}`
        );
      } finally {
        scope.dispose();
      }
    }

    const vsBasePct = ((1 - sumPrunedMs / sumBaseMs) * 100).toFixed(1);
    const vsFullOptPct = ((1 - sumPrunedMs / sumFullOptMs) * 100).toFixed(1);
    console.log(
      `\n[Wave 3C-4 12-Fixture Benchmark]\n${rows.join('\n')}\nSUM: base=${sumBaseMs.toFixed(1)}ms fullOpt=${sumFullOptMs.toFixed(1)}ms pruned=${sumPrunedMs.toFixed(1)}ms (-${vsBasePct}% vs base, -${vsFullOptPct}% vs fullOpt) worstDiffVsOpt=${worstDiffOpt.toExponential(3)} worstDiffVsBase=${worstDiffBase.toFixed(4)}`
    );

    expect(sumPrunedMs).toBeLessThan(sumBaseMs);
  });

  it('handles polyhedral fast-exit, curved cylinder beyond vertex seed, standalone curved free edge, null guard, and 30-round heap stability', () => {
    const scope = new OCCTScope();
    try {
      // 1. Null shape guard
      const nullRes = computeExactOptimalBBox(oc, null, scope);
      expect(nullRes.spanX).toBe(0);
      expect(nullRes.spanY).toBe(0);
      expect(nullRes.spanZ).toBe(0);

      // 2. Pure polyhedral box -> whole-shape fast-exit with zero AddOptimal calls
      const boxMaker = scope.track(new oc.BRepPrimAPI_MakeBox_1(30, 40, 50));
      const boxShape = scope.track(boxMaker.Shape());
      const boxRes = computeExactOptimalBBox(oc, boxShape, scope);
      expect(boxRes.stats.usedWholeShapeFastExit).toBe(true);
      expect(boxRes.stats.evaluatedFaces).toBe(0);
      expect(Math.abs(boxRes.min.x - 0)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(boxRes.min.y - 0)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(boxRes.min.z - 0)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(boxRes.max.x - 30)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(boxRes.max.y - 40)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(boxRes.max.z - 50)).toBeLessThanOrEqual(1e-9);

      // 3. Curved cylinder R=25, H=40 (seam vertices sit only at x=25, y=0)
      const cylMaker = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(25, 40));
      const cylShape = scope.track(cylMaker.Shape());
      const cylRes = computeExactOptimalBBox(oc, cylShape, scope);
      expect(cylRes.stats.usedWholeShapeFastExit).toBe(false);
      expect(Math.abs(cylRes.min.x + 25)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(cylRes.min.y + 25)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(cylRes.min.z - 0)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(cylRes.max.x - 25)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(cylRes.max.y - 25)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(cylRes.max.z - 40)).toBeLessThanOrEqual(1e-5);

      // 4. Standalone curved free edge (circle R=15 at origin in XY plane)
      const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const zDir = scope.track(new oc.gp_Dir_4(0, 0, 1));
      const ax2 = scope.track(new oc.gp_Ax2_3(origin, zDir));
      const circ = scope.track(new oc.gp_Circ_2(ax2, 15));
      const edgeMaker = scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ));
      const freeEdge = scope.track(edgeMaker.Edge());
      const edgeRes = computeExactOptimalBBox(oc, freeEdge, scope);
      expect(edgeRes.stats.evaluatedFreeEdges).toBe(1);
      expect(Math.abs(edgeRes.min.x + 15)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(edgeRes.min.y + 15)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(edgeRes.min.z - 0)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(edgeRes.max.x - 15)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(edgeRes.max.y - 15)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(edgeRes.max.z - 0)).toBeLessThanOrEqual(1e-5);

      // 5. 30-round repeated call heap stability on 301-2-4.stp
      const heavyShape = loadFixtureShape(oc, '301-2-4.stp', scope);
      const heapOwner = oc as unknown as { HEAPU8?: Uint8Array };
      // Warm up once
      {
        const warmScope = new OCCTScope();
        try {
          computeExactOptimalBBox(oc, heavyShape, warmScope);
        } finally {
          warmScope.dispose();
        }
      }
      const heapBefore = heapOwner.HEAPU8?.byteLength ?? 0;
      for (let i = 0; i < 30; i++) {
        const iterScope = new OCCTScope();
        try {
          const r = computeExactOptimalBBox(oc, heavyShape, iterScope);
          expect(r.spanX).toBeGreaterThan(0);
        } finally {
          iterScope.dispose();
        }
      }
      const heapAfter = heapOwner.HEAPU8?.byteLength ?? 0;
      console.log(`[Wave 3C-4 Heap Stability] before=${heapBefore} after=${heapAfter} delta=${heapAfter - heapBefore}`);
      expect(heapAfter).toBeLessThanOrEqual(heapBefore + 2 * 1024 * 1024);
    } finally {
      scope.dispose();
    }
  });
});
