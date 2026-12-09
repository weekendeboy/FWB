import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  HelixCurveFeature,
  SketchFeature,
  PadFeature,
  SweepFeature,
} from '../../types/features';

function buildTriangleThreadSketch(
  id: string,
  name: string,
  innerRadius: number,
  outerRadius: number,
  halfWidth: number,
  yOffset = 0
): SketchFeature {
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: innerRadius, y: yOffset }, end: { x: outerRadius, y: yOffset + halfWidth } },
      l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: outerRadius, y: yOffset + halfWidth }, end: { x: outerRadius, y: yOffset - halfWidth } },
      l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: outerRadius, y: yOffset - halfWidth }, end: { x: innerRadius, y: yOffset } },
    },
    constraints: {},
  };
}

function buildCirclePadSketch(id: string, name: string, radius: number): SketchFeature {
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entities: {
      c1: { id: 'c1', type: 'CIRCLE', isConstruction: false, center: { x: 0, y: 0 }, radius },
    },
    constraints: {},
  };
}

describe('Task 3.53 Stress: 3D Helix Sweep 100x Leak Check', () => {
  it('OCCTScope 100 次螺旋生成與螺紋掃掠迴圈零洩漏壓測', async () => {
    await new Promise((r) => setTimeout(r, 50));
    const oc = await loadFreshOCCT();

    const helix: HelixCurveFeature = {
      id: 'hx-leak',
      name: 'HelixLeakTest',
      type: 'HELIX',
      isVisible: true,
      isSuppressed: false,
      definitionMode: 'PITCH_AND_REVOLUTIONS',
      basePlaneOrFaceRef: 'plane-top',
      radius: 6,
      pitch: 2.0,
      height: 4,
      revolutions: 2,
      startAngleDeg: 0,
      handedness: 'RIGHT_HAND',
    };

    const toothSketch = buildTriangleThreadSketch('sk-leak-tooth', 'ToothLeak', 5.5, 6.5, 0.5, 1.0);
    const sweepFeat: SweepFeature = {
      id: 'sw-leak',
      name: 'SweepLeakTest',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-leak-tooth',
      pathHelixId: 'hx-leak',
      orientationMode: 'AUXILIARY_SPINE',
      transitionMode: 'TRANSFORMED',
    };

    const cylSketch = buildCirclePadSketch('sk-leak-cyl', 'CylLeak', 6);
    const cylPad: PadFeature = {
      id: 'pad-leak-cyl',
      name: 'LeakShaft',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-leak-cyl',
      depth: 8,
      isSymmetric: false,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-leak',
      name: 'LeakDoc',
      activeBodyId: 'body-1',
      bodies: [
        {
          id: 'body-1',
          name: 'Body',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [cylSketch, cylPad, helix, toothSketch, sweepFeat],
        },
      ],
      variables: {},
      unit: 'MMGS',
      rollbackIndex: -1,
    };

    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const getHeapLen = () => {
      const mem = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      return mem ? mem.length : 0;
    };

    let heapAfterWarmup = 0;
    for (let i = 0; i < 100; i++) {
      engine.clearFingerprints();
      const payloads = engine.recomputeDocument(doc, oc);
      expect(payloads.length).toBeGreaterThan(0);

      registry.clear();
      engine.clearFeatureTools();

      if (i === 19) {
        heapAfterWarmup = getHeapLen();
      }
      if (i % 10 === 9) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const heapFinal = getHeapLen();
    const growth = heapFinal - heapAfterWarmup;
    console.log(`[Task 3.53 Stress Leak Check] Iter 20 -> 100 HEAPU8 growth: ${growth} bytes`);
    expect(growth).toBe(0);
  }, 300000);
});
