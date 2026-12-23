import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { tesselateShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';

describe('V1 Stress Tesselation Leak Measurement', () => {
  it('runs 30000 iterations on 10mm box and records heap and instance counts', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(10, 10, 10));
    const boxShape = mkBox.Shape();

    const initialHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
    console.log(`[Box 30000] Initial WASM HEAP: ${initialHeap} bytes (${(initialHeap / 1024 / 1024).toFixed(2)} MB)`);

    const snapshots: Record<number, { heap: number; elapsedMs: number }> = {};
    const startTime = Date.now();

    const milestones = [1, 1000, 5000, 10000, 30000];
    const targetIterations = 30000;

    for (let i = 1; i <= targetIterations; i++) {
      tesselateShape(oc, boxShape, `box-iter-${i}`);

      if (milestones.includes(i)) {
        const curHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        snapshots[i] = { heap: curHeap, elapsedMs: Date.now() - startTime };
        console.log(`[Box Iteration ${i}] WASM HEAP = ${curHeap} bytes, Elapsed = ${snapshots[i].elapsedMs}ms`);
      }
    }

    scope.dispose();

    expect(initialHeap).toBe(104857600);
    expect(snapshots[30000].heap - snapshots[10000].heap).toBe(0);
  }, 600000);

  it('runs 30000 iterations on 10mm cylinder and records heap and instance counts', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(5, 10));
    const cylShape = mkCyl.Shape();

    const initialHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
    console.log(`[Cylinder 30000] Initial WASM HEAP: ${initialHeap} bytes (${(initialHeap / 1024 / 1024).toFixed(2)} MB)`);

    const snapshots: Record<number, { heap: number; elapsedMs: number }> = {};
    const startTime = Date.now();

    const milestones = [1, 1000, 5000, 10000, 30000];
    const targetIterations = 30000;

    for (let i = 1; i <= targetIterations; i++) {
      tesselateShape(oc, cylShape, `cyl-iter-${i}`);

      if (milestones.includes(i)) {
        const curHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        snapshots[i] = { heap: curHeap, elapsedMs: Date.now() - startTime };
        console.log(`[Cylinder Iteration ${i}] WASM HEAP = ${curHeap} bytes, Elapsed = ${snapshots[i].elapsedMs}ms`);
      }
    }

    scope.dispose();

    expect(initialHeap).toBe(104857600);
    expect(snapshots[30000].heap - snapshots[10000].heap).toBe(0);
  }, 600000);
});
