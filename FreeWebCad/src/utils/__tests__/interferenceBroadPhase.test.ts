/**
 * Gate 4.B: Broad-Phase World AABB Sweep-and-Prune + 15 軸 OBB SAT 單元測試
 * File: FreeWebCad/src/utils/__tests__/interferenceBroadPhase.test.ts
 */

import { describe, expect, it } from 'vitest';
import type { AssemblyComponentInstance, AssemblyPartPrototype } from '../../types/assembly';
import { placementToMatrix4x4 } from '../assemblyMath';
import {
  findBroadPhaseCandidatePairs,
  testObbSatOverlap,
} from '../interferenceBroadPhase';

function makeBoxInst(
  id: string,
  pos: [number, number, number],
  rotZDeg = 0
): AssemblyComponentInstance {
  const rad = (rotZDeg * Math.PI) / 180;
  const placement = {
    position: { x: pos[0], y: pos[1], z: pos[2] },
    rotation: { x: 0, y: 0, z: Math.sin(rad / 2), w: Math.cos(rad / 2) },
  };
  return {
    instanceId: id,
    partDocumentId: 'bar',
    contentHash: 'bar',
    name: id,
    placement,
    transformMatrix: placementToMatrix4x4(placement),
    isFixed: false,
  };
}

describe('Gate 4.B — Broad-Phase AABB + OBB SAT', () => {
  it('filters out rotated bars whose AABBs overlap but OBBs are separated', () => {
    const barBbox = { min: { x: -50, y: -5, z: -5 }, max: { x: 50, y: 5, z: 5 } };
    const prototypes: Record<string, AssemblyPartPrototype> = {
      bar: {
        partId: 'bar',
        contentHash: 'bar',
        name: 'bar',
        boundingBox: barBbox,
        entityCatalog: [],
      },
    };

    // Two parallel 45-degree bars offset perpendicular by 15 mm -> AABBs overlap, OBBs do NOT
    const b1 = makeBoxInst('b1', [0, 0, 0], 45);
    const b2 = makeBoxInst('b2', [-15, 15, 0], 45);
    const b3 = makeBoxInst('b3', [3, 3, 0], -45); // crosses b1

    expect(testObbSatOverlap(barBbox, b1.transformMatrix, barBbox, b2.transformMatrix, 0.05)).toBe(false);
    expect(testObbSatOverlap(barBbox, b1.transformMatrix, barBbox, b3.transformMatrix, 0.05)).toBe(true);

    const aabbOnly = findBroadPhaseCandidatePairs([b1, b2, b3], prototypes, {
      useObbSat: false,
      inflateMm: 0.05,
    });
    const withObb = findBroadPhaseCandidatePairs([b1, b2, b3], prototypes, {
      useObbSat: true,
      inflateMm: 0.05,
    });
    expect(aabbOnly.length).toBeGreaterThanOrEqual(withObb.length);
    expect(
      withObb.some(
        (p) =>
          (p.instance1Id === 'b1' && p.instance2Id === 'b2') ||
          (p.instance1Id === 'b2' && p.instance2Id === 'b1')
      )
    ).toBe(false);
    expect(
      withObb.some(
        (p) =>
          (p.instance1Id === 'b1' && p.instance2Id === 'b3') ||
          (p.instance1Id === 'b3' && p.instance2Id === 'b1')
      )
    ).toBe(true);
  });
});
