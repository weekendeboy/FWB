import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { tesselateShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';
import { readBrepStream } from '../cad/io/brepReader';
import { shapeRegistry } from '../cad/ShapeRegistry';

describe('V1 Smoke Tesselation Leak Measurement', () => {
  it('runs 1000 smoke iterations on 10mm box and verifies zero heap growth (30k stress in test:occt:stress)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(10, 10, 10));
    const boxShape = mkBox.Shape();

    const initialHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
    const snapshots: Record<number, { heap: number; elapsedMs: number }> = {};
    const startTime = Date.now();
    const milestones = [1, 250, 1000];
    const targetIterations = 1000;

    for (let i = 1; i <= targetIterations; i++) {
      tesselateShape(oc, boxShape, `box-iter-${i}`);

      if (milestones.includes(i)) {
        const curHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        snapshots[i] = { heap: curHeap, elapsedMs: Date.now() - startTime };
      }
    }

    scope.dispose();

    expect(initialHeap).toBeGreaterThanOrEqual(67108864);
    expect(snapshots[1000].heap).toBe(initialHeap);
    expect(snapshots[1000].heap - snapshots[250].heap).toBe(0);
  }, 60000);

  it('runs 1000 smoke iterations on 10mm cylinder and verifies zero heap growth (30k stress in test:occt:stress)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(5, 10));
    const cylShape = mkCyl.Shape();

    const initialHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
    const snapshots: Record<number, { heap: number; elapsedMs: number }> = {};
    const startTime = Date.now();
    const milestones = [1, 250, 1000];
    const targetIterations = 1000;

    for (let i = 1; i <= targetIterations; i++) {
      tesselateShape(oc, cylShape, `cyl-iter-${i}`);

      if (milestones.includes(i)) {
        const curHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        snapshots[i] = { heap: curHeap, elapsedMs: Date.now() - startTime };
      }
    }

    scope.dispose();

    expect(initialHeap).toBeGreaterThanOrEqual(67108864);
    expect(snapshots[1000].heap).toBe(initialHeap);
    expect(snapshots[1000].heap - snapshots[250].heap).toBe(0);
  }, 60000);

  it('evaluates readBrepStream repeated loading with <=10B MEMFS path and ShapeRegistry overwrite', async () => {
    const oc = await loadFreshOCCT();
    shapeRegistry.clear();
    const scope = new OCCTScope();
    const tmpPath = 'b1.brp';

    try {
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(12, 10, 8));
      const box = scope.track(mkBox.Shape());
      const prog = oc.Handle_Message_ProgressIndicator_1
        ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
        : undefined;
      const writeOk = oc.BRepTools.Write_2?.(box, tmpPath, prog);
      expect(writeOk).toBe(true);
      const brepBytes = new Uint8Array(oc.FS.readFile(tmpPath));
      try {
        oc.FS.unlink(tmpPath);
      } catch {
        // ignore
      }

      // Warmup 2 iterations
      for (let i = 0; i < 2; i++) {
        readBrepStream(oc, 'load-brp-leak', brepBytes, true);
      }
      const heapStart = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      for (let i = 0; i < 30; i++) {
        const payload = readBrepStream(oc, 'load-brp-leak', brepBytes, true);
        expect(payload.facePositions.length).toBeGreaterThan(0);
      }
      const heapEnd = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      expect(heapEnd - heapStart).toBe(0);
    } finally {
      shapeRegistry.clear();
      scope.dispose();
    }
  });
});
