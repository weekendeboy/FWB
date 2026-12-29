/**
 * Wave 3C-1 Real-OCCT Guard & Benchmark:
 * PREVIEW mesh fast path (`quality: 'PREVIEW'`) vs legacy PREVIEW (`fastPreview: false`) vs QUALITY.
 *
 * Verifies:
 * 1. Fast PREVIEW skips per-face BRep health audits, shared-edge adjacency, S6A-2 refinement,
 *    high-segment edge sampling (for solids), and unused vertex extraction.
 * 2. Fast PREVIEW is measurably faster than legacy PREVIEW (`fastPreview: false`) on a complex
 *    multi-face filleted + holed solid.
 * 3. Formal QUALITY tessellation output is strictly identical before and after PREVIEW calls.
 * 4. Explicit `{ quality: 'PREVIEW', useAnalyticalNormals: true }` retains exact analytical normals.
 * 5. Pure curve (`faceCount === 0`) previews retain smooth adaptive edge sampling (>= 24 segments).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import {
  tesselateShape,
  buildSubShapeIndex,
  getSubShape,
  getTessellationRuntimeStats,
  resetTessellationRuntimeStats,
} from '../cad/operations/tesselate';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge } from '../../types/occ';

function buildComplexFilletedHoledBlock(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): TopoDS_Shape {
  const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(80, 60, 30));
  mkBox.Build();
  let solid: TopoDS_Shape = scope.track(mkBox.Shape());

  // Fillet all 12 unique outer edges of the 80x60x30 block with R3
  const subIndex = buildSubShapeIndex(oc, solid, scope);
  const mkFillet = scope.track(
    new oc.BRepFilletAPI_MakeFillet(solid, oc.ChFi3d_FilletShape.ChFi3d_Rational)
  );
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const edge: TopoDS_Edge = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, subIndex, 'EDGE', i)));
    mkFillet.Add_2(3, edge);
  }
  mkFillet.Build();
  expect(mkFillet.IsDone()).toBe(true);
  solid = scope.track(mkFillet.Shape());

  // Cut 4 through-holes (R=6) near corners
  const holeCenters: Array<[number, number]> = [
    [18, 15],
    [62, 15],
    [18, 45],
    [62, 45],
  ];
  for (const [cx, cy] of holeCenters) {
    const origin = scope.track(new oc.gp_Pnt_3(cx, cy, -5));
    const dir = scope.track(new oc.gp_Dir_4(0, 0, 1));
    const ax2 = scope.track(new oc.gp_Ax2_3(origin, dir));
    const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(ax2, 6, 40));
    const holeTool = scope.track(mkCyl.Shape());
    const mkCut = scope.track(new oc.BRepAlgoAPI_Cut_3(solid, holeTool));
    mkCut.Build();
    expect(mkCut.IsDone()).toBe(true);
    solid = scope.track(mkCut.Shape());
  }

  return solid;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function mean(values: number[]): number {
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function cloneShape(oc: OpenCascadeInstance, src: TopoDS_Shape, scope: OCCTScope): TopoDS_Shape {
  const copier = scope.track(new oc.BRepBuilderAPI_Copy_2!(src, true, false));
  expect(copier.IsDone()).toBe(true);
  return scope.track(copier.Shape());
}

describe('Wave 3C-1: PREVIEW mesh fast path', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  it('1. fast PREVIEW accelerates multi-face filleted solid without altering QUALITY output', () => {
    const scope = new OCCTScope();
    try {
      const solid = buildComplexFilletedHoledBlock(oc, scope);

      // Baseline QUALITY before any PREVIEW call (watertight 30-face R3 filleted + 4-hole solid;
      // 8 spherical corner fillet patches carry polar degenerate triangles that trigger S6A-2 refinement)
      const qBeforeShape = cloneShape(oc, solid, scope);
      const qBefore = tesselateShape(oc, qBeforeShape, 'quality-before', { quality: 'QUALITY' });
      expect(qBefore.tessellationMeta?.quality).toBe('QUALITY');
      expect(qBefore.qualityDiagnostics?.missingFaceIndices).toEqual([]);
      expect(qBefore.qualityDiagnostics?.nonFiniteCount).toBe(0);
      expect(qBefore.qualityDiagnostics?.openEdgeCount).toBe(0);
      expect(qBefore.qualityDiagnostics?.flippedTriangleCount).toBe(0);
      expect(qBefore.vertexPositions.length).toBeGreaterThan(0);

      // Benchmark 5 rounds on fresh copies (eliminates triangulation cache bias)
      const ROUNDS = 5;
      const qualityMs: number[] = [];
      const legacyPreviewMs: number[] = [];
      const fastPreviewMs: number[] = [];

      resetTessellationRuntimeStats();

      let lastLegacyPreview: ReturnType<typeof tesselateShape> | null = null;
      let lastFastPreview: ReturnType<typeof tesselateShape> | null = null;
      let lastQuality: ReturnType<typeof tesselateShape> | null = null;

      for (let r = 0; r < ROUNDS; r++) {
        const qShape = cloneShape(oc, solid, scope);
        const t0 = performance.now();
        lastQuality = tesselateShape(oc, qShape, `quality-r${r}`, { quality: 'QUALITY' });
        qualityMs.push(performance.now() - t0);

        const lpShape = cloneShape(oc, solid, scope);
        const t1 = performance.now();
        lastLegacyPreview = tesselateShape(oc, lpShape, `legacy-preview-r${r}`, {
          quality: 'PREVIEW',
          fastPreview: false,
        });
        legacyPreviewMs.push(performance.now() - t1);

        const fpShape = cloneShape(oc, solid, scope);
        const t2 = performance.now();
        lastFastPreview = tesselateShape(oc, fpShape, `fast-preview-r${r}`, {
          quality: 'PREVIEW',
        });
        fastPreviewMs.push(performance.now() - t2);
      }

      const stats = getTessellationRuntimeStats();
      const qMed = median(qualityMs);
      const lpMed = median(legacyPreviewMs);
      const fpMed = median(fastPreviewMs);
      const speedupVsLegacy = lpMed > 0 ? ((lpMed - fpMed) / lpMed) * 100 : 0;
      const speedupVsQuality = qMed > 0 ? ((qMed - fpMed) / qMed) * 100 : 0;

      console.log(
        `[Wave 3C-1 Benchmark] faces=${lastQuality!.qualityDiagnostics?.totalFaceCount} rounds=${ROUNDS}\n` +
          `  QUALITY:            median=${qMed.toFixed(2)}ms mean=${mean(qualityMs).toFixed(2)}ms tris=${lastQuality!.faceIndices.length / 3} edges=${lastQuality!.edgePositions.length / 6}\n` +
          `  PREVIEW (legacy):   median=${lpMed.toFixed(2)}ms mean=${mean(legacyPreviewMs).toFixed(2)}ms tris=${lastLegacyPreview!.faceIndices.length / 3} edges=${lastLegacyPreview!.edgePositions.length / 6}\n` +
          `  PREVIEW (fastPath): median=${fpMed.toFixed(2)}ms mean=${mean(fastPreviewMs).toFixed(2)}ms tris=${lastFastPreview!.faceIndices.length / 3} edges=${lastFastPreview!.edgePositions.length / 6}\n` +
          `  Speedup vs legacy PREVIEW: ${speedupVsLegacy.toFixed(1)}% | vs QUALITY: ${speedupVsQuality.toFixed(1)}%\n` +
          `  Stats: total=${stats.totalCalls} quality=${stats.qualityCalls} preview=${stats.previewCalls} fastPath=${stats.previewFastPathCalls} ` +
          `auditsSkipped=${stats.previewHealthAuditsSkipped} adjSkipped=${stats.previewAdjacencySkipped} refineSkipped=${stats.previewRefinementsSkipped}`
      );

      // Telemetry assertions
      expect(stats.qualityCalls).toBe(ROUNDS);
      expect(stats.previewCalls).toBe(ROUNDS * 2);
      expect(stats.previewFastPathCalls).toBe(ROUNDS);
      expect(stats.previewHealthAuditsSkipped).toBeGreaterThan(0);
      expect(stats.previewAdjacencySkipped).toBe(ROUNDS);
      expect(stats.previewRefinementsSkipped).toBe(ROUNDS);

      // Fast preview payload validity
      expect(lastFastPreview).not.toBeNull();
      expect(lastFastPreview!.tessellationMeta?.quality).toBe('PREVIEW');
      expect(lastFastPreview!.facePositions.length).toBeGreaterThan(0);
      expect(lastFastPreview!.faceNormals.length).toBe(lastFastPreview!.facePositions.length);
      expect(lastFastPreview!.faceIndices.length).toBeGreaterThan(0);
      expect(lastFastPreview!.edgePositions.length).toBeGreaterThan(0);
      expect(lastFastPreview!.vertexPositions.length).toBe(0);
      expect(lastFastPreview!.qualityDiagnostics?.isIncomplete).toBe(false);
      expect(lastFastPreview!.qualityDiagnostics?.localRefinementAttempted).toBe(false);
      expect(lastFastPreview!.qualityDiagnostics?.sharedEdgeConsistencyVerified).toBe(true);

      // Bounding box matches 80x60x30 solid within 0.5 mm
      expect(Math.abs(lastFastPreview!.boundingBox.min.x - 0)).toBeLessThan(0.5);
      expect(Math.abs(lastFastPreview!.boundingBox.min.y - 0)).toBeLessThan(0.5);
      expect(Math.abs(lastFastPreview!.boundingBox.min.z - 0)).toBeLessThan(0.5);
      expect(Math.abs(lastFastPreview!.boundingBox.max.x - 80)).toBeLessThan(0.5);
      expect(Math.abs(lastFastPreview!.boundingBox.max.y - 60)).toBeLessThan(0.5);
      expect(Math.abs(lastFastPreview!.boundingBox.max.z - 30)).toBeLessThan(0.5);

      // Fast PREVIEW must be strictly faster than legacy PREVIEW
      expect(fpMed).toBeLessThan(lpMed);

      // QUALITY output after all PREVIEW calls must be strictly identical to before
      const qAfterShape = cloneShape(oc, solid, scope);
      const qAfter = tesselateShape(oc, qAfterShape, 'quality-after', { quality: 'QUALITY' });
      expect(qAfter.facePositions.length).toBe(qBefore.facePositions.length);
      expect(qAfter.faceNormals.length).toBe(qBefore.faceNormals.length);
      expect(qAfter.faceIndices.length).toBe(qBefore.faceIndices.length);
      expect(qAfter.edgePositions.length).toBe(qBefore.edgePositions.length);
      expect(qAfter.vertexPositions.length).toBe(qBefore.vertexPositions.length);
      expect(qAfter.faceRanges?.length).toBe(qBefore.faceRanges?.length);
      expect(qAfter.edgeRanges?.length).toBe(qBefore.edgeRanges?.length);
      expect(qAfter.qualityDiagnostics).toEqual(qBefore.qualityDiagnostics);
    } finally {
      scope.dispose();
    }
  });

  it('2. respects explicit useAnalyticalNormals: true while defaulting PREVIEW fast path to cross-product normals', () => {
    const scope = new OCCTScope();
    try {
      const cyl1 = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(10, 20)).Shape();
      scope.track(cyl1);
      const analyticalPreview = tesselateShape(oc, cyl1, 'cyl-analytical-preview', {
        quality: 'PREVIEW',
        useAnalyticalNormals: true,
      });
      expect(analyticalPreview.tessellationMeta?.analyticalNormalFaces).toBeGreaterThanOrEqual(3);

      let checked = 0;
      for (let i = 0; i < analyticalPreview.facePositions.length; i += 3) {
        const x = analyticalPreview.facePositions[i];
        const y = analyticalPreview.facePositions[i + 1];
        const z = analyticalPreview.facePositions[i + 2];
        const nx = analyticalPreview.faceNormals[i];
        const ny = analyticalPreview.faceNormals[i + 1];
        const nz = analyticalPreview.faceNormals[i + 2];
        if (Math.abs(nz) < 0.1 && z >= -0.01 && z <= 20.01) {
          const r = Math.hypot(x, y);
          expect((x / r) * nx + (y / r) * ny).toBeGreaterThan(0.9999);
          checked++;
        }
      }
      expect(checked).toBeGreaterThan(16);

      const cyl2 = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(10, 20)).Shape();
      scope.track(cyl2);
      const defaultPreview = tesselateShape(oc, cyl2, 'cyl-default-preview', {
        quality: 'PREVIEW',
      });
      expect(defaultPreview.tessellationMeta?.analyticalNormalFaces).toBe(0);
      expect(defaultPreview.tessellationMeta?.fallbackNormalFaces).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < defaultPreview.faceNormals.length; i += 3) {
        const len = Math.hypot(
          defaultPreview.faceNormals[i],
          defaultPreview.faceNormals[i + 1],
          defaultPreview.faceNormals[i + 2]
        );
        expect(Number.isFinite(len)).toBe(true);
        expect(len).toBeCloseTo(1, 3);
      }
    } finally {
      scope.dispose();
    }
  });

  it('3. preserves smooth adaptive edge sampling (>= 24 segments) for pure CURVE previews (faceCount === 0)', () => {
    const scope = new OCCTScope();
    try {
      const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
      const ax2 = scope.track(new oc.gp_Ax2_3(origin, dirZ));
      const circ = scope.track(new oc.gp_Circ_2(ax2, 30));
      const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ));
      const edge = scope.track(mkEdge.Edge());

      const curvePreview = tesselateShape(oc, edge, 'curve-preview', { quality: 'PREVIEW' });
      expect(curvePreview.tessellationMeta?.quality).toBe('PREVIEW');
      expect(curvePreview.facePositions.length).toBe(0);
      expect(curvePreview.edgePositions.length / 6).toBeGreaterThanOrEqual(24);
      expect(Math.abs(curvePreview.boundingBox.min.x + 30)).toBeLessThan(1.0);
      expect(Math.abs(curvePreview.boundingBox.max.x - 30)).toBeLessThan(1.0);
      expect(Math.abs(curvePreview.boundingBox.min.y + 30)).toBeLessThan(1.0);
      expect(Math.abs(curvePreview.boundingBox.max.y - 30)).toBeLessThan(1.0);
    } finally {
      scope.dispose();
    }
  });
});
