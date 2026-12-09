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

describe('G1 Smoke: makeWireFace 500 Leak Measurement', () => {
  it('runs 500 smoke iterations of makeWireFaces and verifies zero linear heap growth (5k stress in test:occt:stress)', async () => {
    const oc = await loadFreshOCCT();

    // 100x100 outer rect + 2x Phi 15 holes + 1 slot + 2 construction lines
    const entities: SketchEntity[] = [
      ...makeRectLines('rect-outer', 0, 0, 100, 100),
      {
        id: 'hole-1',
        type: 'CIRCLE',
        center: { x: 25, y: 25 },
        radius: 7.5,
        isConstruction: false,
      },
      {
        id: 'hole-2',
        type: 'CIRCLE',
        center: { x: 75, y: 25 },
        radius: 7.5,
        isConstruction: false,
      },
      {
        id: 'slot-1',
        type: 'SLOT',
        center1: { x: 30, y: 70 },
        center2: { x: 70, y: 70 },
        radius: 8,
        isConstruction: false,
      },
      {
        id: 'construction-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 100, y: 100 },
        isConstruction: true,
      },
      {
        id: 'construction-2',
        type: 'LINE',
        start: { x: 0, y: 100 },
        end: { x: 100, y: 0 },
        isConstruction: true,
      },
    ];

    const snapshots: Record<number, { heap: number; elapsedMs: number }> = {};
    const startTime = Date.now();
    const milestones = [1, 100, 500];
    const targetIterations = 500;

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
      }
    }

    expect(snapshots[100]).toBeDefined();
    expect(snapshots[500]).toBeDefined();
    const heapGrowth = snapshots[500].heap - snapshots[100].heap;
    expect(heapGrowth).toBe(0);
  }, 60000);
});
