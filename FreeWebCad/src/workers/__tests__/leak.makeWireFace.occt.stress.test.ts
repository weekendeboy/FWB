import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { OCCTScope } from '../cad/OCCTScope';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';

function makeRectLines(id: string, x1: number, y1: number, x2: number, y2: number): SketchEntity[] {
  return [
    { id: `${id}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${id}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${id}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${id}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

describe('G1 Stress: makeWireFace 5,000 Long-run Leak Measurement', () => {
  it('runs 5000 iterations of makeWireFaces and verifies zero linear heap growth', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const oc = await loadFreshOCCT();

    const entities: SketchEntity[] = [
      ...makeRectLines('rect-outer', 0, 0, 100, 100),
      { id: 'hole-1', type: 'CIRCLE', center: { x: 25, y: 25 }, radius: 7.5, isConstruction: false },
      { id: 'hole-2', type: 'CIRCLE', center: { x: 75, y: 25 }, radius: 7.5, isConstruction: false },
      { id: 'slot-1', type: 'SLOT', center1: { x: 30, y: 70 }, center2: { x: 70, y: 70 }, radius: 8, isConstruction: false },
      { id: 'construction-1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 100, y: 100 }, isConstruction: true },
      { id: 'construction-2', type: 'LINE', start: { x: 0, y: 100 }, end: { x: 100, y: 0 }, isConstruction: true },
    ];

    const initialHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
    console.log(`[makeWireFaces 5000] Initial WASM HEAP: ${initialHeap} bytes (${(initialHeap / 1024 / 1024).toFixed(2)} MB)`);

    const snapshots: Record<number, { heap: number; elapsedMs: number }> = {};
    const startTime = Date.now();
    const milestones = [1, 1000, 2500, 5000];
    const targetIterations = 5000;

    for (let i = 1; i <= targetIterations; i++) {
      const iterScope = new OCCTScope();
      try {
        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, iterScope);
        expect(faces.length).toBeGreaterThan(0);
      } finally {
        iterScope.dispose();
      }

      if (milestones.includes(i)) {
        const curHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        snapshots[i] = { heap: curHeap, elapsedMs: Date.now() - startTime };
        console.log(`[makeWireFaces Iteration ${i}] WASM HEAP = ${curHeap} bytes, Elapsed = ${snapshots[i].elapsedMs}ms`);
      }
    }

    expect(snapshots[1000]).toBeDefined();
    expect(snapshots[5000]).toBeDefined();
    const heapGrowth = snapshots[5000].heap - snapshots[1000].heap;
    console.log(`[makeWireFaces 5000] Heap growth from iter 1000 to iter 5000: ${heapGrowth} bytes`);
    expect(heapGrowth).toBe(0);
  }, 300000);
});
