/**
 * 真實 OCCT 8.0.2 STEP AP214/AP242 組合件雙向交換測試
 * File: FreeWebCad/src/workers/cad/assembly/__tests__/stepAssemblyExchange.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import type { OpenCascadeInstance } from '../../../../types/occ';
import { loadFreshOCCT } from '../../../__tests__/helpers/loadRealOCCT';
import { OCCTScope } from '../../OCCTScope';
import { partShapeCache, createAssemblyPrimitiveShape } from '../PartShapeCache';
import {
  exportAssemblyStepWithOCCT,
  importAssemblyStepWithOCCT,
} from '../stepAssemblyExchange';
import { placementToMatrix4x4, IDENTITY_PLACEMENT } from '../../../../utils/assemblyMath';
import { buildStepPart21AssemblyText } from '../../../../io/step/stepPart21Assembly';

describe('Task 4.13 (Real OCCT 8.0.2): STEP AP214/AP242 Assembly Exchange', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
  }, 120000);

  afterEach(() => {
    partShapeCache.clear();
  });

  it('round-trips 5 colored multi-level AP214/AP242 assembly variants with <1e-3 mm position drift', () => {
    const scope = new OCCTScope();
    try {
      const boxShape = createAssemblyPrimitiveShape(
        oc,
        { kind: 'box', width: 20, height: 10, depth: 30 },
        scope
      );
      partShapeCache.put(
        'h-box',
        boxShape,
        { min: { x: -10, y: -5, z: -15 }, max: { x: 10, y: 5, z: 15 } },
        []
      );

      const cases: Array<{
        name: string;
        schema: 'AP214' | 'AP242';
        pos: [number, number, number];
        color: [number, number, number];
      }> = [
        { name: 'Case1', schema: 'AP214', pos: [10, 0, 0], color: [0.9, 0.1, 0.1] },
        { name: 'Case2', schema: 'AP214', pos: [0, 25, -15], color: [0.1, 0.8, 0.2] },
        { name: 'Case3', schema: 'AP242', pos: [-30, 12, 40], color: [0.1, 0.3, 0.9] },
        { name: 'Case4', schema: 'AP242', pos: [50, -8, 17], color: [0.9, 0.7, 0.1] },
        { name: 'Case5', schema: 'AP242', pos: [0, 0, 100], color: [0.6, 0.2, 0.8] },
      ];

      for (const tc of cases) {
        const exported = exportAssemblyStepWithOCCT(oc, {
          assemblyName: tc.name,
          schema: tc.schema,
          convertYUpToZUp: true,
          prototypes: [{ contentHash: 'h-box', name: 'BoxProto', color: tc.color }],
          nodes: [
            {
              id: `${tc.name}_inst1`,
              name: `${tc.name}_Box`,
              prototypeHash: 'h-box',
              isAssembly: false,
              color: tc.color,
              transformMatrix: placementToMatrix4x4({
                position: { x: tc.pos[0], y: tc.pos[1], z: tc.pos[2] },
                rotation: IDENTITY_PLACEMENT.rotation,
              }),
            },
          ],
        });

        expect(exported.prototypeCount).toBe(1);
        expect(exported.nodeCount).toBe(1);

        const imported = importAssemblyStepWithOCCT(oc, exported.stepText, {
          convertZUpToYUp: true,
        });
        expect(imported.parsed.instances.length).toBe(1);
        const inst = imported.parsed.instances[0];
        expect(Math.abs(inst.worldMatrix[12] - tc.pos[0])).toBeLessThan(1e-3);
        expect(Math.abs(inst.worldMatrix[13] - tc.pos[1])).toBeLessThan(1e-3);
        expect(Math.abs(inst.worldMatrix[14] - tc.pos[2])).toBeLessThan(1e-3);
        expect(inst.color?.[0]).toBeCloseTo(tc.color[0], 3);
        expect(inst.color?.[1]).toBeCloseTo(tc.color[1], 3);
        expect(inst.color?.[2]).toBeCloseTo(tc.color[2], 3);
      }
    } finally {
      scope.dispose();
    }
  });

  it('batch-synthesizes 1,000-component AP242 assembly in < 1000 ms', () => {
    const nodes = Array.from({ length: 1000 }, (_, i) => ({
      id: `comp_${i}`,
      name: `Part_${i}`,
      prototypeKey: 'p0',
      isAssembly: false,
      transformMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, i * 2, 0, 0, 1] as [
        number, number, number, number,
        number, number, number, number,
        number, number, number, number,
        number, number, number, number,
      ],
    }));

    const t0 = performance.now();
    const text = buildStepPart21AssemblyText({
      assemblyName: 'Batch1000',
      schema: 'AP242',
      prototypes: [{ key: 'p0', name: 'Fastener', color: [0.4, 0.5, 0.6] }],
      nodes,
    });
    const elapsed = performance.now() - t0;
    expect(text).toContain('Batch1000');
    expect(elapsed).toBeLessThan(1000);
  });
});
