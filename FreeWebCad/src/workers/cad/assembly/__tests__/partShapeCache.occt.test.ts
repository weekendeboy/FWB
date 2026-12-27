import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from '../../../__tests__/helpers/loadRealOCCT';
import { OCCTScope } from '../../OCCTScope';
import {
  PartShapeCache,
  computeCachedBoundingBox,
  createAssemblyPrimitiveShape,
  createLocatedInstanceShape,
  extractPartEntityCatalog,
} from '../PartShapeCache';
import { placementToMatrix4x4 } from '../../../../utils/assemblyMath';
import type { OpenCascadeInstance } from '../../../../types/occ';

describe('Task 4.2: PartShapeCache & TopLoc_Location (Real OCCT 7.6.2)', () => {
  it('extracts analytical planes/cylinders and locates 50 shared instances with zero heap growth', async () => {
    const oc = await loadFreshOCCT();
    const cache = new PartShapeCache();
    const scope = new OCCTScope();

    try {
      const plateShape = createAssemblyPrimitiveShape(
        oc,
        { kind: 'plateWithHole', width: 80, height: 60, thickness: 15, holeRadius: 10 },
        scope
      );
      const plateBox = computeCachedBoundingBox(oc, plateShape, scope);
      const plateCatalog = extractPartEntityCatalog(oc, plateShape, 'plate-1', scope);
      cache.put('hash-plate', plateShape, plateBox, plateCatalog);

      const pinShape = createAssemblyPrimitiveShape(
        oc,
        { kind: 'cylinder', radius: 10, height: 50 },
        scope
      );
      const pinBox = computeCachedBoundingBox(oc, pinShape, scope);
      const pinCatalog = extractPartEntityCatalog(oc, pinShape, 'pin-1', scope);
      cache.put('hash-pin', pinShape, pinBox, pinCatalog);

      // Plate has 6 planar faces + 1 cylindrical bore face (radius 10)
      const platePlanes = plateCatalog.filter((e) => e.subType === 'FACE' && e.kind === 'PLANE');
      const plateCyls = plateCatalog.filter((e) => e.subType === 'FACE' && e.kind === 'CYLINDER');
      expect(platePlanes.length).toBeGreaterThanOrEqual(6);
      expect(plateCyls.length).toBeGreaterThanOrEqual(1);
      expect(plateCyls[0].radius).toBeCloseTo(10, 4);

      // Top face has outward normal +Y (0, 1, 0)
      const topFace = platePlanes.find((f) => (f.direction?.y ?? 0) > 0.99);
      expect(topFace).toBeDefined();
      expect(topFace!.origin.y).toBeCloseTo(15, 3);

      // Pin cylinder has radius 10 and circular edge with adjacent planar end-face info
      const pinCyl = pinCatalog.find((e) => e.subType === 'FACE' && e.kind === 'CYLINDER');
      expect(pinCyl).toBeDefined();
      expect(pinCyl!.radius).toBeCloseTo(10, 4);

      const pinCircEdge = pinCatalog.find((e) => e.subType === 'EDGE' && e.kind === 'CIRCLE');
      expect(pinCircEdge).toBeDefined();
      expect(pinCircEdge!.adjacentPlaneNormal).toBeDefined();

      // Locate 50 shared instances
      const heapBefore = (oc as OpenCascadeInstance & { HEAPU8?: Uint8Array }).HEAPU8?.byteLength ?? 0;
      for (let i = 0; i < 50; i++) {
        const iterScope = new OCCTScope();
        try {
          const mat = placementToMatrix4x4({
            position: { x: i * 30, y: 5, z: -i * 10 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          });
          const located = createLocatedInstanceShape(oc, pinShape, mat, iterScope);
          expect(located.shape.IsNull()).toBe(false);
          const bb = computeCachedBoundingBox(oc, located.shape, iterScope);
          expect(bb.min.x).toBeCloseTo(i * 30 - 10, 1);
          expect(bb.max.x).toBeCloseTo(i * 30 + 10, 1);
        } finally {
          iterScope.dispose();
        }
      }
      const heapAfter = (oc as OpenCascadeInstance & { HEAPU8?: Uint8Array }).HEAPU8?.byteLength ?? 0;
      expect(heapAfter).toBe(heapBefore);

      expect(cache.getStats().entryCount).toBe(2);
      cache.release('hash-plate');
      cache.release('hash-pin');
      expect(cache.getStats().entryCount).toBe(0);
    } finally {
      cache.clear();
      scope.dispose();
    }
  });
});
