/**
 * Task 4.15 (Real OCCT 8.0.2): 150 實例（50 獨立零件）PartShapeCache 與 WASM Heap 壓測
 * File: FreeWebCad/src/workers/cad/assembly/__tests__/phase4cStress150.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { AssemblyPrimitiveSpec } from '../../../../types/assembly';
import { loadFreshOCCT } from '../../../__tests__/helpers/loadRealOCCT';
import { OCCTScope } from '../../OCCTScope';
import {
  partShapeCache,
  createAssemblyPrimitiveShape,
  createLocatedInstanceShape,
  computeCachedBoundingBox,
} from '../PartShapeCache';
import { placementToMatrix4x4, IDENTITY_PLACEMENT } from '../../../../utils/assemblyMath';

const WASM_HEAP_LIMIT_BYTES = 160 * 1024 * 1024; // 160 MiB DoD

function makeSpec(idx: number): AssemblyPrimitiveSpec {
  const kindIdx = idx % 3;
  if (kindIdx === 0) {
    return {
      kind: 'box',
      width: 10 + (idx % 10),
      height: 8 + (idx % 7),
      depth: 12 + (idx % 5),
    };
  }
  if (kindIdx === 1) {
    return {
      kind: 'cylinder',
      radius: 3 + (idx % 6) * 0.5,
      height: 15 + (idx % 9),
    };
  }
  return {
    kind: 'plateWithHole',
    width: 30 + (idx % 8),
    height: 20 + (idx % 6),
    thickness: 4 + (idx % 4),
    holeRadius: 2.5 + (idx % 4) * 0.4,
  };
}

describe('Task 4.15 (Real OCCT 8.0.2): 150 Instances / 50 Unique Parts Stress Benchmark', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 120000);

  afterEach(() => {
    partShapeCache.clear();
  });

  it('shares 50 unique OCCT 8.0.2 prototypes across 150 located instances within <=160 MiB WASM heap', () => {
    const runRound = (): { heapBytes: number; entryCount: number; totalRefCount: number } => {
      const scope = new OCCTScope();
      try {
        for (let i = 0; i < 50; i++) {
          const hash = `proto-${i}`;
          const spec = makeSpec(i);
          const shape = createAssemblyPrimitiveShape(oc, spec, scope);
          const bbox = computeCachedBoundingBox(oc, shape, scope);
          // 注意：PartShapeCache 接管原型生命週期，先用 BRepBuilderAPI_Copy 隔離或直接交由 cache clear() 釋放
          const copyOp = scope.track(new oc.BRepBuilderAPI_Copy_2!(shape, true, false));
          const ownedProto = copyOp.Shape();
          partShapeCache.put(hash, ownedProto, bbox, []);
          // 額外 acquire 2 次 -> 每原型共 3 個實例 (50 * 3 = 150)
          partShapeCache.acquire(hash);
          partShapeCache.acquire(hash);
        }

        const stats = partShapeCache.getStats();
        // 以 TopLoc_Location 建立 150 個臨時定位實例並立即交由 OCCTScope 釋放
        for (let i = 0; i < 50; i++) {
          const entry = partShapeCache.get(`proto-${i}`);
          expect(entry).toBeDefined();
          if (!entry) continue;
          for (let j = 0; j < 3; j++) {
            const mat = placementToMatrix4x4({
              position: { x: i * 12, y: j * 18, z: (i % 5) * 20 },
              rotation: IDENTITY_PLACEMENT.rotation,
            });
            const located = createLocatedInstanceShape(oc, entry.protoShape, mat, scope);
            expect(located.shape.IsNull()).toBe(false);
            expect(located.usedZeroCopyLocation).toBe(true);
          }
        }

        const heap = oc.HEAPU8 as Uint8Array | undefined;
        return {
          heapBytes: heap?.byteLength ?? 0,
          entryCount: stats.entryCount,
          totalRefCount: stats.totalRefCount,
        };
      } finally {
        scope.dispose();
      }
    };

    const round1 = runRound();
    expect(round1.entryCount).toBe(50);
    expect(round1.totalRefCount).toBe(150);
    expect(round1.heapBytes).toBeLessThanOrEqual(WASM_HEAP_LIMIT_BYTES);

    partShapeCache.clear();
    expect(partShapeCache.getStats().entryCount).toBe(0);

    const round2 = runRound();
    expect(round2.entryCount).toBe(50);
    expect(round2.totalRefCount).toBe(150);
    expect(round2.heapBytes).toBeLessThanOrEqual(WASM_HEAP_LIMIT_BYTES);
    // 重覆建構與清空不應造成線性記憶體持續增長
    expect(round2.heapBytes - round1.heapBytes).toBeLessThanOrEqual(4 * 1024 * 1024);

    console.log(
      `[Phase4C Stress150 OCCT 8.0.2] R1=${(round1.heapBytes / 1048576).toFixed(2)} MiB, R2=${(round2.heapBytes / 1048576).toFixed(2)} MiB (limit=160 MiB)`
    );
  });
});
