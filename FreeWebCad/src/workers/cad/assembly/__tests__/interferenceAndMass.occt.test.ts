/**
 * Gate 4.B 真實 OCCT 7.6.2 WASM 檢驗套件：
 * 1. 10 組貼合接觸 (Touching) -> 0% 誤報干涉
 * 2. 5 組已知重疊體積干涉 -> 體積誤差 < 0.1%
 * 3. OCCT 7.6.2 Bug #0032960 間隙驗證 -> 烘焙相對變換後誤差 < 1e-4 mm
 * 4. 6 軸原型局部慣性張量重建 -> 對照解析公式誤差 < 1e-7，零 HEAPU8 洩漏
 * File: FreeWebCad/src/workers/cad/assembly/__tests__/interferenceAndMass.occt.test.ts
 */

import { describe, expect, it } from 'vitest';
import type { OpenCascadeInstance } from '../../../../types/occ';
import { placementToMatrix4x4 } from '../../../../utils/assemblyMath';
import { loadFreshOCCT } from '../../../__tests__/helpers/loadRealOCCT';
import { OCCTScope } from '../../OCCTScope';
import { createAssemblyPrimitiveShape } from '../PartShapeCache';
import {
  checkPairInterferenceOCCT,
  computePairClearanceOCCT,
} from '../interferenceKernel';
import { computePrototypeLocalMassProps } from '../massPropertiesKernel';

function matAt(x: number, y: number, z: number) {
  return placementToMatrix4x4({
    position: { x, y, z },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  });
}

describe('Gate 4.B — Real OCCT 7.6.2 Interference, Clearance (#0032960) & Inertia', () => {
  it('passes 10 touching pairs (0% FP), 5 interference pairs (<0.1%), clearance (<1e-4mm), and 6-axis inertia', async () => {
    const oc: OpenCascadeInstance = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const box20 = createAssemblyPrimitiveShape(
        oc,
        { kind: 'box', width: 20, height: 20, depth: 20 },
        scope
      );
      const box30 = createAssemblyPrimitiveShape(
        oc,
        { kind: 'box', width: 30, height: 10, depth: 40 },
        scope
      );

      // 1. 10 Touching Contact pairs -> 0% false positive interference
      const touchingOffsets: Array<[number, number, number]> = [
        [20, 0, 0],
        [-20, 0, 0],
        [0, 20, 0],
        [0, -20, 0],
        [0, 0, 20],
        [0, 0, -20],
        [20, 10, 0],
        [20, 0, 10],
        [0, 20, 5],
        [-20, -5, 5],
      ];
      expect(touchingOffsets.length).toBe(10);
      for (const [dx, dy, dz] of touchingOffsets) {
        const res = checkPairInterferenceOCCT(oc, box20, matAt(0, 0, 0), box20, matAt(dx, dy, dz));
        expect(res.hasCollision, `touching at (${dx},${dy},${dz})`).toBe(false);
        expect(res.classification).not.toBe('INTERFERENCE');
      }

      // 2. 5 Known Interference pairs -> volume error < 0.1%
      const overlapCases: Array<{ pos: [number, number, number]; expectedVol: number }> = [
        { pos: [15, 0, 0], expectedVol: 5 * 20 * 20 }, // 2000
        { pos: [10, 0, 0], expectedVol: 10 * 20 * 20 }, // 4000
        { pos: [10, 10, 0], expectedVol: 10 * 10 * 20 }, // 2000
        { pos: [15, 15, 15], expectedVol: 5 * 5 * 5 }, // 125
        { pos: [12, 14, 16], expectedVol: 8 * 6 * 4 }, // 192
      ];
      for (const tc of overlapCases) {
        const res = checkPairInterferenceOCCT(
          oc,
          box20,
          matAt(0, 0, 0),
          box20,
          matAt(tc.pos[0], tc.pos[1], tc.pos[2])
        );
        expect(res.classification).toBe('INTERFERENCE');
        expect(res.hasCollision).toBe(true);
        const relErr = Math.abs(res.volumeMm3 - tc.expectedVol) / tc.expectedVol;
        expect(relErr).toBeLessThan(0.001);
      }

      // 3. OCCT 7.6.2 Bug #0032960 Clearance check (translated boxes with exact gaps)
      for (const gap of [1.0, 2.5, 10.0]) {
        const cl = computePairClearanceOCCT(oc, box20, matAt(0, 0, 0), box20, matAt(20 + gap, 0, 0));
        expect(cl).not.toBeNull();
        expect(Math.abs(cl!.clearanceMm - gap)).toBeLessThan(1e-4);
      }

      // 4. 6-axis Prototype Inertia reconstruction vs analytical box formula: Ixx = V/12 * (h^2 + d^2)
      const props = computePrototypeLocalMassProps(oc, box30, scope);
      const V = 30 * 10 * 40; // 12000
      expect(Math.abs(props.volume - V) / V).toBeLessThan(1e-7);
      const expIxx = (V / 12) * (10 * 10 + 40 * 40);
      const expIyy = (V / 12) * (30 * 30 + 40 * 40);
      const expIzz = (V / 12) * (30 * 30 + 10 * 10);
      expect(Math.abs(props.unitInertiaTensor[0] - expIxx) / expIxx).toBeLessThan(1e-7);
      expect(Math.abs(props.unitInertiaTensor[1] - expIyy) / expIyy).toBeLessThan(1e-7);
      expect(Math.abs(props.unitInertiaTensor[2] - expIzz) / expIzz).toBeLessThan(1e-7);
      // Off-diagonal products vanish for axis-aligned box
      expect(Math.abs(props.unitInertiaTensor[3])).toBeLessThan(1e-6);
      expect(Math.abs(props.unitInertiaTensor[4])).toBeLessThan(1e-6);
      expect(Math.abs(props.unitInertiaTensor[5])).toBeLessThan(1e-6);

      // 5. Memory leak check across 20 repeated checks
      const ocHeap = oc as unknown as { HEAPU8?: Uint8Array };
      const heapBefore = ocHeap.HEAPU8?.byteLength ?? 0;
      for (let i = 0; i < 20; i++) {
        checkPairInterferenceOCCT(oc, box20, matAt(0, 0, 0), box20, matAt(15, 0, 0));
        computePairClearanceOCCT(oc, box20, matAt(0, 0, 0), box20, matAt(25, 0, 0));
        computePrototypeLocalMassProps(oc, box20, scope);
      }
      const heapAfter = ocHeap.HEAPU8?.byteLength ?? 0;
      expect(heapAfter).toBe(heapBefore);
    } finally {
      scope.dispose();
    }
  }, 60000);
});
