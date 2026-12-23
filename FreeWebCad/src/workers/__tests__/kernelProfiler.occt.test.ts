/**
 * CAD Kernel Performance Profiler 真實 OCCT 整合與記憶體零洩漏驗證測試
 * File: FreeWebCad/src/workers/__tests__/kernelProfiler.occt.test.ts
 */

import { afterAll, describe, expect, it } from 'vitest';
import type { OpenCascadeInstance } from '../../types/occ';
import { OCCTScope } from '../cad/OCCTScope';
import {
  buildKernelProfileReport,
  disableKernelProfiler,
  enableKernelProfiler,
  getKernelProfiler,
  installOCCTProfilerHooks,
  resetKernelProfiler,
  tagRegistryShape,
} from '../cad/profiler';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { fuseShapes, cutShapes, commonShapes } from '../cad/operations/booleanOps';
import { validateGeometry } from '../cad/operations/geometryValidation';
import { tesselateShape } from '../cad/operations/tesselate';

function getHeapByteLength(oc: OpenCascadeInstance): number {
  const rec = oc as unknown as {
    HEAPU8?: Uint8Array;
    wasmMemory?: { buffer: ArrayBuffer };
  };
  return rec.HEAPU8?.byteLength ?? rec.wasmMemory?.buffer.byteLength ?? 0;
}

function makeBox(
  oc: OpenCascadeInstance,
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  dz: number,
  scope: OCCTScope
) {
  const origin = scope.track(new oc.gp_Pnt_3(x, y, z));
  const maker = scope.track(new oc.BRepPrimAPI_MakeBox_2(origin, dx, dy, dz));
  return scope.track(maker.Shape());
}

function runSampleGeometry(oc: OpenCascadeInstance): { volume: number; faces: number } {
  const scope = new OCCTScope();
  try {
    const boxA = makeBox(oc, 0, 0, 0, 20, 20, 10, scope);
    tagRegistryShape('box-a', boxA);

    const boxB = makeBox(oc, 10, 0, 0, 20, 20, 10, scope);
    tagRegistryShape('box-b', boxB);

    const fused = scope.track(fuseShapes(oc, boxA, boxB, scope));
    tagRegistryShape('fused-ab', fused);

    const cutter = makeBox(oc, 12, 5, -2, 6, 10, 14, scope);
    tagRegistryShape('cutter', cutter);

    const cut = scope.track(cutShapes(oc, fused, cutter, scope));
    tagRegistryShape('cut-res', cut);

    const overlap = scope.track(commonShapes(oc, boxA, boxB, scope));
    void overlap;

    // Deliberate duplicate checks on the exact same registered shape
    const v1 = validateGeometry(oc, cut, scope, { expectedKind: 'SOLID' });
    const v2 = validateGeometry(oc, cut, scope, { expectedKind: 'SOLID' });
    expect(v1.valid).toBe(true);
    expect(v2.valid).toBe(true);

    const mesh = tesselateShape(oc, cut, 'cut-res', { quality: 'QUALITY' });
    expect(mesh.faceIndices.length).toBeGreaterThan(0);

    // Explicit shape copy check
    if (typeof oc.BRepBuilderAPI_Copy_2 === 'function') {
      const copyMaker = scope.track(new oc.BRepBuilderAPI_Copy_2(cut, false, false));
      const copied = scope.track(copyMaker.Shape());
      expect(copied.IsNull()).toBe(false);
    }

    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(cut, props, false, false, false);
    const volume = props.Mass();

    const checker = scope.track(new oc.BRepCheck_Analyzer(cut, true));
    expect(checker.IsValid_1(cut)).toBe(true);

    return { volume, faces: v1.faceCount };
  } finally {
    scope.dispose();
  }
}

describe('CAD Kernel Performance Profiler — 真實 OCCT 整合與零洩漏驗證', () => {
  afterAll(() => {
    disableKernelProfiler();
  });

  it('Profiler ON/OFF 幾何結果 100% 一致，且能捕獲主要 OCCT API 與重複檢查', async () => {
    const oc = await loadFreshOCCT();

    // Baseline OFF
    disableKernelProfiler();
    const offMetrics = runSampleGeometry(oc);

    // Profiled ON
    resetKernelProfiler({ examId: 'profiler-occt-sanity', testFile: 'kernelProfiler.occt.test.ts' });
    enableKernelProfiler();
    installOCCTProfilerHooks(oc);

    const stageId = getKernelProfiler().startStage('OCCT Sanity Stage');
    const onMetrics = runSampleGeometry(oc);
    getKernelProfiler().endStage(stageId, 'OK');
    disableKernelProfiler();

    expect(onMetrics.volume).toBeCloseTo(offMetrics.volume, 6);
    expect(onMetrics.faces).toBe(offMetrics.faces);

    const report = buildKernelProfileReport(getKernelProfiler());
    const opTypes = new Set(report.occtApiStats.map((o) => o.opType));
    expect(opTypes.has('OCCT_BOX')).toBe(true);
    expect(opTypes.has('OCCT_FUSE')).toBe(true);
    expect(opTypes.has('OCCT_CUT')).toBe(true);
    expect(opTypes.has('OCCT_COMMON')).toBe(true);
    expect(opTypes.has('OCCT_BREP_CHECK')).toBe(true);
    expect(opTypes.has('OCCT_VOLUME_PROPERTIES')).toBe(true);
    expect(opTypes.has('OCCT_SHAPE_COPY')).toBe(true);
    expect(opTypes.has('OCCT_TESSELLATION')).toBe(true);

    // Verify duplicate detection catches repeated BRepCheck on cut-res
    const hasDupBrepCheck = report.duplicateCandidates.some((g) =>
      g.categories.includes('DUPLICATE_BREP_CHECK')
    );
    expect(hasDupBrepCheck).toBe(true);
  }, 120_000);

  it('連續 100 次開啟 Profiler + OCCT 運算，WASM 線性記憶體零成長', async () => {
    const oc = await loadFreshOCCT();
    resetKernelProfiler({ examId: 'profiler-occt-leak', testFile: 'kernelProfiler.occt.test.ts' });
    enableKernelProfiler();
    installOCCTProfilerHooks(oc);

    const runOnce = (iter: number): void => {
      const scope = new OCCTScope();
      try {
        const box = makeBox(oc, 0, 0, 0, 10, 10, 10, scope);
        const checker = scope.track(new oc.BRepCheck_Analyzer(box, true));
        expect(checker.IsValid_1(box)).toBe(true);
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.VolumeProperties_1(box, props, false, false, false);
        expect(props.Mass()).toBeCloseTo(1000, 3);
        if (iter === 0) {
          tagRegistryShape('warmup-box', box);
        }
      } finally {
        scope.dispose();
      }
    };

    // Warmup to stabilize initial WASM heap allocation
    for (let i = 0; i < 20; i++) {
      runOnce(i);
    }
    const heapAfterWarmup = getHeapByteLength(oc);

    for (let i = 20; i < 120; i++) {
      runOnce(i);
    }
    const heapAfterLoop = getHeapByteLength(oc);
    disableKernelProfiler();

    expect(heapAfterLoop).toBe(heapAfterWarmup);
  }, 120_000);
});
