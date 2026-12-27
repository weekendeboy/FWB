import { describe, it, expect } from 'vitest';
import {
  applyPoseStep,
  evaluateMateResidualAndJacobian,
  type BodyPoseState,
} from '../mateResiduals';
import { computeConditionNumberFromJTJ, expSO3, mat3Mul } from '../so3Math';
import type { AssemblyDatumEntity, AssemblyMate } from '../../../types/assembly';

function makeDatum(
  kind: AssemblyDatumEntity['kind'],
  origin: [number, number, number],
  direction?: [number, number, number],
  radius?: number
): AssemblyDatumEntity {
  const dir = direction ? { x: direction[0], y: direction[1], z: direction[2] } : undefined;
  return {
    id: `d-${kind}`,
    subType: kind === 'VERTEX' || kind === 'DATUM_POINT' ? 'VERTEX' : kind === 'LINE' || kind === 'CIRCLE' || kind === 'DATUM_AXIS' ? 'EDGE' : 'FACE',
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

function makeBody(id: string, p: [number, number, number], w: [number, number, number]): BodyPoseState {
  return {
    instanceId: id,
    p: [...p],
    R: expSO3(w[0], w[1], w[2]),
    isFixed: false,
    freeIndex: 0,
  };
}

function cloneBody(b: BodyPoseState): BodyPoseState {
  return {
    instanceId: b.instanceId,
    p: [...b.p],
    R: [...b.R],
    isFixed: b.isFixed,
    freeIndex: b.freeIndex,
  };
}

function verifyJacobianAgainstFiniteDiff(mate: AssemblyMate, bodyA: BodyPoseState, bodyB: BodyPoseState, Lc = 250): number {
  const eps = 1e-7;
  const eval0 = evaluateMateResidualAndJacobian(mate, bodyA, bodyB, Lc);
  let maxErr = 0;

  for (let col = 0; col < 12; col++) {
    const aPlus = cloneBody(bodyA);
    const bPlus = cloneBody(bodyB);
    const aMinus = cloneBody(bodyA);
    const bMinus = cloneBody(bodyB);

    const dp: [number, number, number] = [0, 0, 0];
    const dw: [number, number, number] = [0, 0, 0];
    if (col % 6 < 3) dp[col % 6] = eps;
    else dw[(col % 6) - 3] = eps;

    const dpNeg: [number, number, number] = [-dp[0], -dp[1], -dp[2]];
    const dwNeg: [number, number, number] = [-dw[0], -dw[1], -dw[2]];

    if (col < 6) {
      applyPoseStep(aPlus, dp, dw, Lc);
      applyPoseStep(aMinus, dpNeg, dwNeg, Lc);
    } else {
      applyPoseStep(bPlus, dp, dw, Lc);
      applyPoseStep(bMinus, dpNeg, dwNeg, Lc);
    }

    const ePlus = evaluateMateResidualAndJacobian(mate, aPlus, bPlus, Lc);
    const eMinus = evaluateMateResidualAndJacobian(mate, aMinus, bMinus, Lc);

    for (let row = 0; row < eval0.rowCount; row++) {
      const fd = (ePlus.residuals[row] - eMinus.residuals[row]) / (2 * eps);
      const ana = eval0.jacobianRows[row][col];
      const err = Math.abs(fd - ana);
      if (err > maxErr) maxErr = err;
    }
  }
  return maxErr;
}

describe('Task 4.3: Analytical Jacobians & Double-Scaled Conditioning', () => {
  const baseBodyA = makeBody('A', [12, -8, 25], [0.23, -0.41, 0.17]);
  const baseBodyB = makeBody('B', [47, 19, -11], [-0.15, 0.32, 0.28]);

  const cases: Array<{ name: string; mate: AssemblyMate }> = [
    {
      name: 'COINCIDENT Plane-Plane',
      mate: {
        id: 'm1', name: 'm1', type: 'COINCIDENT', isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [5, 10, -3], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [5, 10, -3], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [-4, 2, 7], [0.2, 0.9, -0.3]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [-4, 2, 7], [0.2, 0.9, -0.3]) },
      },
    },
    {
      name: 'COINCIDENT Plane-Line',
      mate: {
        id: 'm2', name: 'm2', type: 'COINCIDENT', isFlipped: false, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [1, 2, 3], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [1, 2, 3], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('LINE', [4, -1, 2], [1, 0.3, -0.2]).subShapeRef, cachedLocalDatum: makeDatum('LINE', [4, -1, 2], [1, 0.3, -0.2]) },
      },
    },
    {
      name: 'COINCIDENT Plane-Point',
      mate: {
        id: 'm3', name: 'm3', type: 'COINCIDENT', isFlipped: false, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [2, 5, 1], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [2, 5, 1], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('VERTEX', [-3, 7, 4]).subShapeRef, cachedLocalDatum: makeDatum('VERTEX', [-3, 7, 4]) },
      },
    },
    {
      name: 'COINCIDENT Point-Point',
      mate: {
        id: 'm4', name: 'm4', type: 'COINCIDENT', isFlipped: false, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('VERTEX', [3, -2, 6]).subShapeRef, cachedLocalDatum: makeDatum('VERTEX', [3, -2, 6]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('VERTEX', [-5, 4, 1]).subShapeRef, cachedLocalDatum: makeDatum('VERTEX', [-5, 4, 1]) },
      },
    },
    {
      name: 'CONCENTRIC Cyl-Cyl + LockRotation',
      mate: {
        id: 'm5', name: 'm5', type: 'CONCENTRIC', isFlipped: false, lockRotation: true, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('CYLINDER', [2, 0, -4], [0, 1, 0], 10).subShapeRef, cachedLocalDatum: makeDatum('CYLINDER', [2, 0, -4], [0, 1, 0], 10) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('CYLINDER', [-1, 5, 3], [0.1, 0.98, 0.15], 10).subShapeRef, cachedLocalDatum: makeDatum('CYLINDER', [-1, 5, 3], [0.1, 0.98, 0.15], 10) },
      },
    },
    {
      name: 'PARALLEL Plane-Plane',
      mate: {
        id: 'm6', name: 'm6', type: 'PARALLEL', isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0.2, 0.95, -0.2]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0.2, 0.95, -0.2]) },
      },
    },
    {
      name: 'PERPENDICULAR Plane-Plane',
      mate: {
        id: 'm7', name: 'm7', type: 'PERPENDICULAR', isFlipped: false, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [0, 0, 0], [1, 0.2, 0.1]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [1, 0.2, 0.1]) },
      },
    },
    {
      name: 'TANGENT Plane-Cylinder',
      mate: {
        id: 'm8', name: 'm8', type: 'TANGENT', isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 10, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 10, 0], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('CYLINDER', [3, 2, -1], [1, 0, 0], 12).subShapeRef, cachedLocalDatum: makeDatum('CYLINDER', [3, 2, -1], [1, 0, 0], 12) },
      },
    },
    {
      name: 'TANGENT Cylinder-Cylinder',
      mate: {
        id: 'm9', name: 'm9', type: 'TANGENT', isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('CYLINDER', [2, 3, -1], [0, 1, 0], 10).subShapeRef, cachedLocalDatum: makeDatum('CYLINDER', [2, 3, -1], [0, 1, 0], 10) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('CYLINDER', [-4, 1, 5], [0.1, 0.99, -0.08], 8).subShapeRef, cachedLocalDatum: makeDatum('CYLINDER', [-4, 1, 5], [0.1, 0.99, -0.08], 8) },
      },
    },
    {
      name: 'DISTANCE Plane-Plane',
      mate: {
        id: 'm10', name: 'm10', type: 'DISTANCE', value: 25, isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [2, 3, 4], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [2, 3, 4], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [-1, 5, 2], [0.15, 0.97, 0.1]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [-1, 5, 2], [0.15, 0.97, 0.1]) },
      },
    },
    {
      name: 'DISTANCE Point-Point',
      mate: {
        id: 'm11', name: 'm11', type: 'DISTANCE', value: 40, isFlipped: false, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('VERTEX', [1, 2, 3]).subShapeRef, cachedLocalDatum: makeDatum('VERTEX', [1, 2, 3]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('VERTEX', [6, -4, 2]).subShapeRef, cachedLocalDatum: makeDatum('VERTEX', [6, -4, 2]) },
      },
    },
    {
      name: 'ANGLE Plane-Plane (45 deg)',
      mate: {
        id: 'm12', name: 'm12', type: 'ANGLE', value: 45, isFlipped: false, alignment: 'ALIGNED', isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0.6, 0.7, 0.3]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0.6, 0.7, 0.3]) },
      },
    },
    {
      name: 'LOCK (6-DOF)',
      mate: {
        id: 'm13', name: 'm13', type: 'LOCK', isFlipped: false, isSuppressed: false,
        lockedRelPos: { x: 15, y: -10, z: 22 },
        lockedRelRot: { x: 0.1, y: 0.2, z: -0.05, w: Math.sqrt(1 - 0.01 - 0.04 - 0.0025) },
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
      },
    },
  ];

  for (const tc of cases) {
    it(`matches central finite-difference Jacobian < 1e-7 for ${tc.name}`, () => {
      const err = verifyJacobianAgainstFiniteDiff(tc.mate, baseBodyA, baseBodyB, 250);
      expect(err).toBeLessThan(1e-7);
    });
  }

  it('keeps stereographic hemisphere guard Jacobian accurate < 1e-7 near antipodal directions', () => {
    const bodyA = makeBody('A', [0, 0, 0], [0, 0, 0]);
    const bodyB = makeBody('B', [0, 10, 0], [Math.PI * 0.9, 0.2, 0]);
    const mate: AssemblyMate = {
      id: 'hemi',
      name: 'hemi',
      type: 'PARALLEL',
      isFlipped: false,
      alignment: 'ALIGNED',
      isSuppressed: false,
      entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
      entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
    };
    const err = verifyJacobianAgainstFiniteDiff(mate, bodyA, bodyB, 100);
    expect(err).toBeLessThan(1e-7);
  });

  it('keeps double-scaled JTJ condition number < 50 on a 500mm bracket assembly', () => {
    const Lc = 500;
    const bodyA = makeBody('A', [0, 0, 0], [0, 0, 0]);
    const bodyB = makeBody('B', [400, 100, 200], [0.05, 0.1, -0.05]);
    bodyB.R = mat3Mul(expSO3(0.05, 0, 0), bodyB.R);

    const mates: AssemblyMate[] = [
      {
        id: 'y', name: 'y', type: 'DISTANCE', value: 0, isFlipped: false, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 1, 0]) },
      },
      {
        id: 'x', name: 'x', type: 'DISTANCE', value: 250, isFlipped: false, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 0, 0], [1, 0, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [1, 0, 0]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [0, 0, 0], [1, 0, 0]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [1, 0, 0]) },
      },
      {
        id: 'z', name: 'z', type: 'DISTANCE', value: 150, isFlipped: false, isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 0, 1]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 0, 1]) },
        entity2: { instanceId: 'B', subShapeRef: makeDatum('PLANE', [0, 0, 0], [0, 0, 1]).subShapeRef, cachedLocalDatum: makeDatum('PLANE', [0, 0, 0], [0, 0, 1]) },
      },
    ];

    const rows: number[][] = [];
    for (const m of mates) {
      const ev = evaluateMateResidualAndJacobian(m, bodyA, bodyB, Lc);
      for (const r of ev.jacobianRows) {
        rows.push(r.slice(6, 12)); // only free body B
      }
    }

    const n = 6;
    const JTJ = new Float64Array(n * n);
    for (const r of rows) {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          JTJ[i * n + j] += r[i] * r[j];
        }
      }
    }
    const cond = computeConditionNumberFromJTJ(JTJ, n);
    expect(cond).toBeLessThan(50);
  });
});
