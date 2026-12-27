import { describe, it, expect } from 'vitest';
import { solveAssembly } from '../KinematicSolver';
import { IDENTITY_MATRIX4X4, placementToMatrix4x4 } from '../../../utils/assemblyMath';
import type {
  AssemblyComponentInstance,
  AssemblyDatumEntity,
  AssemblyMate,
} from '../../../types/assembly';

function datum(
  kind: AssemblyDatumEntity['kind'],
  origin: [number, number, number],
  direction?: [number, number, number],
  radius?: number
): AssemblyDatumEntity {
  const dir = direction ? { x: direction[0], y: direction[1], z: direction[2] } : undefined;
  return {
    id: `d-${kind}-${origin.join(',')}`,
    subType: kind === 'VERTEX' || kind === 'DATUM_POINT' ? 'VERTEX' : 'FACE',
    kind,
    localIndex: 0,
    origin: { x: origin[0], y: origin[1], z: origin[2] },
    direction: dir,
    radius,
    areaOrLength: 100,
    subShapeRef: {
      persistentId: `p:${kind}:0`,
      sourceFeatureId: 'p',
      subType: 'FACE',
      localIndex: 0,
      fingerprint: {
        areaOrLength: 100,
        centroid: { x: origin[0], y: origin[1], z: origin[2] },
        normalOrDirection: dir,
        adjacentSubShapeHashes: [],
      },
    },
  };
}

function inst(id: string, pos: [number, number, number], isFixed = false): AssemblyComponentInstance {
  const placement = {
    position: { x: pos[0], y: pos[1], z: pos[2] },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };
  return {
    instanceId: id,
    partDocumentId: `part-${id}`,
    name: id,
    placement,
    transformMatrix: pos[0] === 0 && pos[1] === 0 && pos[2] === 0 ? IDENTITY_MATRIX4X4 : placementToMatrix4x4(placement),
    isFixed,
    isSuppressed: false,
  };
}

describe('Task 4.3: KinematicSolver (Hybrid 6-DOF + SVD/QR Diagnostics)', () => {
  it('solves acyclic LOCK chains via analytical fast path (0 LM iterations)', () => {
    const base = inst('base', [0, 0, 0], true);
    const mid = inst('mid', [500, 500, 500], false);
    const tip = inst('tip', [-100, 200, -300], false);
    const mates: AssemblyMate[] = [
      {
        id: 'L1', name: 'L1', type: 'LOCK', isFlipped: false, isSuppressed: false,
        lockedRelPos: { x: 10, y: 20, z: 30 },
        lockedRelRot: { x: 0, y: 0, z: 0, w: 1 },
        entity1: { instanceId: 'base', subShapeRef: datum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef },
        entity2: { instanceId: 'mid', subShapeRef: datum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef },
      },
      {
        id: 'L2', name: 'L2', type: 'LOCK', isFlipped: false, isSuppressed: false,
        lockedRelPos: { x: 5, y: -10, z: 15 },
        lockedRelRot: { x: 0, y: 0, z: 0, w: 1 },
        entity1: { instanceId: 'mid', subShapeRef: datum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef },
        entity2: { instanceId: 'tip', subShapeRef: datum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef },
      },
    ];

    const res = solveAssembly({ instances: [base, mid, tip], mates });
    expect(res.ok).toBe(true);
    expect(res.usedFastPath).toBe(true);
    expect(res.iterations).toBe(0);
    expect(res.dofReport.totalDof).toBe(0);
    expect(res.poses['mid'].placement.position.x).toBeCloseTo(10, 9);
    expect(res.poses['tip'].placement.position.x).toBeCloseTo(15, 9);
    expect(res.poses['tip'].placement.position.y).toBeCloseTo(10, 9);
    expect(res.poses['tip'].placement.position.z).toBeCloseTo(45, 9);
  });

  it('solves Peg-in-Hole (Concentric + Coincident -> DOF 1, + LockRotation -> DOF 0)', () => {
    const plate = inst('plate', [0, 0, 0], true);
    const pin = inst('pin', [35, 40, -25], false);

    const boreDatum = datum('CYLINDER', [12, 0, -5], [0, 1, 0], 10);
    const plateTop = datum('PLANE', [0, 15, 0], [0, 1, 0]);
    const pinCyl = datum('CYLINDER', [0, 0, 0], [0, 1, 0], 10);
    const pinBottom = datum('PLANE', [0, 0, 0], [0, -1, 0]);

    const mates: AssemblyMate[] = [
      {
        id: 'M_Conc', name: 'Concentric', type: 'CONCENTRIC', isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'plate', subShapeRef: boreDatum.subShapeRef, cachedLocalDatum: boreDatum },
        entity2: { instanceId: 'pin', subShapeRef: pinCyl.subShapeRef, cachedLocalDatum: pinCyl },
      },
      {
        id: 'M_Coin', name: 'Coincident', type: 'COINCIDENT', isFlipped: true, alignment: 'ANTI_ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'plate', subShapeRef: plateTop.subShapeRef, cachedLocalDatum: plateTop },
        entity2: { instanceId: 'pin', subShapeRef: pinBottom.subShapeRef, cachedLocalDatum: pinBottom },
      },
    ];

    const res1 = solveAssembly({ instances: [plate, pin], mates });
    expect(res1.ok).toBe(true);
    expect(res1.maxResidual).toBeLessThan(1e-8);
    expect(res1.poses['pin'].placement.position.x).toBeCloseTo(12, 6);
    expect(res1.poses['pin'].placement.position.y).toBeCloseTo(15, 6);
    expect(res1.poses['pin'].placement.position.z).toBeCloseTo(-5, 6);
    expect(res1.dofReport.instances['pin'].remainingDof).toBe(1);
    expect(res1.dofReport.instances['pin'].status).toBe('UNDER_DEFINED');

    // Lock rotation drops remaining DOF from 1 -> 0
    mates[0].lockRotation = true;
    const res2 = solveAssembly({ instances: [plate, pin], mates });
    expect(res2.ok).toBe(true);
    expect(res2.dofReport.totalDof).toBe(0);
    expect(res2.dofReport.instances['pin'].status).toBe('FULLY_DEFINED');
  });

  it('localizes exact over-constrained conflict mates with zero false positives', () => {
    const floor = inst('floor', [0, 0, 0], true);
    const block = inst('block', [5, 10, 5], false);

    const floorY = datum('PLANE', [0, 0, 0], [0, 1, 0]);
    const blockY = datum('PLANE', [0, 0, 0], [0, 1, 0]);
    const floorX = datum('PLANE', [0, 0, 0], [1, 0, 0]);
    const blockX = datum('PLANE', [0, 0, 0], [1, 0, 0]);
    const floorZ = datum('PLANE', [0, 0, 0], [0, 0, 1]);
    const blockZ = datum('PLANE', [0, 0, 0], [0, 0, 1]);

    const mates: AssemblyMate[] = [
      {
        id: 'M_Floor', name: 'Floor', type: 'COINCIDENT', isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'floor', subShapeRef: floorY.subShapeRef, cachedLocalDatum: floorY },
        entity2: { instanceId: 'block', subShapeRef: blockY.subShapeRef, cachedLocalDatum: blockY },
      },
      {
        id: 'M_DistX_10mm', name: 'DistX10', type: 'DISTANCE', value: 10, isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'floor', subShapeRef: floorX.subShapeRef, cachedLocalDatum: floorX },
        entity2: { instanceId: 'block', subShapeRef: blockX.subShapeRef, cachedLocalDatum: blockX },
      },
      {
        id: 'M_DistX_15mm', name: 'DistX15', type: 'DISTANCE', value: 15, isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'floor', subShapeRef: floorX.subShapeRef, cachedLocalDatum: floorX },
        entity2: { instanceId: 'block', subShapeRef: blockX.subShapeRef, cachedLocalDatum: blockX },
      },
      {
        id: 'M_DistZ_5mm', name: 'DistZ5', type: 'DISTANCE', value: 5, isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'floor', subShapeRef: floorZ.subShapeRef, cachedLocalDatum: floorZ },
        entity2: { instanceId: 'block', subShapeRef: blockZ.subShapeRef, cachedLocalDatum: blockZ },
      },
    ];

    const res = solveAssembly({ instances: [floor, block], mates });
    expect(res.ok).toBe(false);
    expect(res.status).toBe('OVERCONSTRAINED_CONFLICT');
    expect(res.conflictingMateIds).toContain('M_DistX_10mm');
    expect(res.conflictingMateIds).toContain('M_DistX_15mm');
    expect(res.conflictingMateIds).not.toContain('M_Floor');
    expect(res.conflictingMateIds).not.toContain('M_DistZ_5mm');
  });

  it('distinguishes compatible redundant constraints from real conflicts', () => {
    const base = inst('base', [0, 0, 0], true);
    const part = inst('part', [0, 20, 0], false);

    const pY = datum('PLANE', [0, 0, 0], [0, 1, 0]);
    const mates: AssemblyMate[] = [
      {
        id: 'M_Coin', name: 'Coincident', type: 'COINCIDENT', isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'base', subShapeRef: pY.subShapeRef, cachedLocalDatum: pY },
        entity2: { instanceId: 'part', subShapeRef: pY.subShapeRef, cachedLocalDatum: pY },
      },
      {
        id: 'M_ParDup', name: 'ParallelRedundant', type: 'PARALLEL', isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'base', subShapeRef: pY.subShapeRef, cachedLocalDatum: pY },
        entity2: { instanceId: 'part', subShapeRef: pY.subShapeRef, cachedLocalDatum: pY },
      },
    ];

    const res = solveAssembly({ instances: [base, part], mates });
    expect(res.ok).toBe(true);
    expect(res.status).toBe('CONVERGED');
    expect(res.conflictingMateIds).toHaveLength(0);
    expect(res.redundantMateIds.length).toBeGreaterThanOrEqual(1);
    expect(res.maxResidual).toBeLessThan(1e-8);
  });
});
