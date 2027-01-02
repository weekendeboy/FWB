import { describe, it, expect } from 'vitest';
import { solveAssembly } from '../KinematicSolver';
import {
  applyPoseStep,
  evaluateMateResidualAndJacobian,
  type BodyPoseState,
} from '../mateResiduals';
import { expSO3 } from '../so3Math';
import {
  IDENTITY_MATRIX4X4,
  placementToMatrix4x4,
  transformDirectionByMatrix,
  transformPointByMatrix,
} from '../../../utils/assemblyMath';
import type {
  AssemblyComponentInstance,
  AssemblyDatumEntity,
  AssemblyMate,
} from '../../../types/assembly';

type Quaternion = AssemblyComponentInstance['placement']['rotation'];

function makeFaceDatum(
  id: string,
  kind: AssemblyDatumEntity['kind'],
  origin: [number, number, number],
  direction: [number, number, number],
  localIndex: number,
  radius?: number
): AssemblyDatumEntity {
  const dir = { x: direction[0], y: direction[1], z: direction[2] };
  return {
    id,
    subType: 'FACE',
    kind,
    localIndex,
    origin: { x: origin[0], y: origin[1], z: origin[2] },
    direction: dir,
    radius,
    areaOrLength: 100,
    subShapeRef: {
      persistentId: `${id}:FACE:${localIndex}`,
      sourceFeatureId: id,
      subType: 'FACE',
      localIndex,
      fingerprint: {
        areaOrLength: 100,
        centroid: { x: origin[0], y: origin[1], z: origin[2] },
        normalOrDirection: dir,
        adjacentSubShapeHashes: [],
      },
    },
  };
}

function makeBoxFaces(partId: string, sx: number, sy: number, sz: number): AssemblyDatumEntity[] {
  const hx = sx / 2;
  const hy = sy / 2;
  const hz = sz / 2;
  return [
    makeFaceDatum(partId, 'PLANE', [hx, 0, 0], [1, 0, 0], 0),
    makeFaceDatum(partId, 'PLANE', [-hx, 0, 0], [-1, 0, 0], 1),
    makeFaceDatum(partId, 'PLANE', [0, hy, 0], [0, 1, 0], 2),
    makeFaceDatum(partId, 'PLANE', [0, -hy, 0], [0, -1, 0], 3),
    makeFaceDatum(partId, 'PLANE', [0, 0, hz], [0, 0, 1], 4),
    makeFaceDatum(partId, 'PLANE', [0, 0, -hz], [0, 0, -1], 5),
  ];
}

function makeInstance(
  id: string,
  pos: [number, number, number],
  isFixed: boolean,
  rotation: Quaternion = { x: 0, y: 0, z: 0, w: 1 }
): AssemblyComponentInstance {
  const placement = {
    position: { x: pos[0], y: pos[1], z: pos[2] },
    rotation,
  };
  const isIdentity =
    pos[0] === 0 &&
    pos[1] === 0 &&
    pos[2] === 0 &&
    rotation.x === 0 &&
    rotation.y === 0 &&
    rotation.z === 0 &&
    rotation.w === 1;
  return {
    instanceId: id,
    partDocumentId: `part-${id}`,
    name: id,
    placement,
    transformMatrix: isIdentity ? IDENTITY_MATRIX4X4 : placementToMatrix4x4(placement),
    isFixed,
    isSuppressed: false,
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

describe('Coincident Mate Solver Regression (90°/180° stereographic gradient & fixed-bodyB pre-alignment)', () => {
  it('matches finite-difference Jacobian accurately at 90° (c = 0) and obtuse 135° (c < 0)', () => {
    const dA = makeFaceDatum('a', 'PLANE', [0, 0, 10], [0, 0, 1], 0);
    const dB90 = makeFaceDatum('b', 'PLANE', [0, -20, 0], [0, -1, 0], 1);
    const dB135 = makeFaceDatum(
      'b',
      'PLANE',
      [10, -5, -10],
      [Math.SQRT1_2, 0, -Math.SQRT1_2],
      2
    );

    for (const [label, dB] of [
      ['90 deg (c = 0)', dB90],
      ['135 deg (c = -0.707)', dB135],
    ] as const) {
      const bodyA: BodyPoseState = {
        instanceId: 'A',
        p: [10, -5, 3],
        R: expSO3(0.05, -0.03, 0.08),
        isFixed: false,
        freeIndex: 0,
      };
      const bodyB: BodyPoseState = {
        instanceId: 'B',
        p: [90, 15, -20],
        R: expSO3(-0.04, 0.02, -0.06),
        isFixed: false,
        freeIndex: 1,
      };
      const mate: AssemblyMate = {
        id: `m-${label}`,
        name: label,
        type: 'COINCIDENT',
        isFlipped: false,
        isSuppressed: false,
        entity1: { instanceId: 'A', subShapeRef: dA.subShapeRef, cachedLocalDatum: dA },
        entity2: { instanceId: 'B', subShapeRef: dB.subShapeRef, cachedLocalDatum: dB },
      };

      const Lc = 200;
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
          maxErr = Math.max(maxErr, Math.abs(eval0.jacobianRows[row][col] - fd));
        }
      }

      expect(maxErr, `FD error for ${label}`).toBeLessThan(1e-5);
    }
  });

  it('produces non-zero antipodal repulsion residual at exact 180° (c = -1) instead of false zero root', () => {
    const dA = makeFaceDatum('a', 'PLANE', [0, 0, 0], [0, 0, 1], 0);
    const dB = makeFaceDatum('b', 'PLANE', [0, 0, 0], [0, 0, -1], 1);
    const bodyA: BodyPoseState = {
      instanceId: 'A',
      p: [0, 0, 0],
      R: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      isFixed: true,
      freeIndex: -1,
    };
    const bodyB: BodyPoseState = {
      instanceId: 'B',
      p: [50, 0, 0],
      R: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      isFixed: false,
      freeIndex: 0,
    };
    const mate: AssemblyMate = {
      id: 'm-180',
      name: '180deg',
      type: 'COINCIDENT',
      alignment: 'ALIGNED', // expects nA . nB = +1, current is -1 (exact 180 deg)
      isFlipped: false,
      isSuppressed: false,
      entity1: { instanceId: 'A', subShapeRef: dA.subShapeRef, cachedLocalDatum: dA },
      entity2: { instanceId: 'B', subShapeRef: dB.subShapeRef, cachedLocalDatum: dB },
    };

    const res = evaluateMateResidualAndJacobian(mate, bodyA, bodyB, 100);
    const parallelResNorm = Math.hypot(res.residuals[1], res.residuals[2]);
    expect(parallelResNorm).toBeGreaterThan(10);
  });

  it('solves COINCIDENT cleanly across all 6x6 face pairs for fixed-A, fixed-B, both-free, and rotated poses', () => {
    const plateFaces = makeBoxFaces('plate', 80, 60, 15);
    const blockFaces = makeBoxFaces('block', 60, 20, 40);

    const idQ: Quaternion = { x: 0, y: 0, z: 0, w: 1 };
    const qRy90: Quaternion = { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 };
    const qRx90: Quaternion = { x: Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 };
    const qRx180: Quaternion = { x: 1, y: 0, z: 0, w: 0 };

    const scenarios: Array<{
      name: string;
      fixPlate: boolean;
      fixBlock: boolean;
      rotPlate: Quaternion;
      rotBlock: Quaternion;
      swapOrder: boolean;
    }> = [
      { name: 'Plate(fix) -> Block(free)', fixPlate: true, fixBlock: false, rotPlate: idQ, rotBlock: idQ, swapOrder: false },
      { name: 'Block(free) -> Plate(fix)', fixPlate: true, fixBlock: false, rotPlate: idQ, rotBlock: idQ, swapOrder: true },
      { name: 'Plate(free) -> Block(fix)', fixPlate: false, fixBlock: true, rotPlate: idQ, rotBlock: idQ, swapOrder: false },
      { name: 'Plate(free) -> Block(free)', fixPlate: false, fixBlock: false, rotPlate: idQ, rotBlock: idQ, swapOrder: false },
      { name: 'Ry90 Plate(free) -> Ry90 Block(fix)', fixPlate: false, fixBlock: true, rotPlate: qRy90, rotBlock: qRy90, swapOrder: false },
      { name: 'Rx90 Plate(fix) -> Rx180 Block(free)', fixPlate: true, fixBlock: false, rotPlate: qRx90, rotBlock: qRx180, swapOrder: false },
    ];

    for (const sc of scenarios) {
      for (const fP of plateFaces) {
        for (const fB of blockFaces) {
          for (const alignment of ['ALIGNED', 'ANTI_ALIGNED'] as const) {
            const plate = makeInstance('plate', [0, 0, 0], sc.fixPlate, sc.rotPlate);
            const block = makeInstance('block', [90, 15, -20], sc.fixBlock, sc.rotBlock);

            const targetPlate = { instanceId: 'plate', subShapeRef: fP.subShapeRef, cachedLocalDatum: fP };
            const targetBlock = { instanceId: 'block', subShapeRef: fB.subShapeRef, cachedLocalDatum: fB };

            const mate: AssemblyMate = {
              id: 'm1',
              name: 'Coincident_1',
              type: 'COINCIDENT',
              alignment,
              isFlipped: alignment === 'ANTI_ALIGNED',
              isSuppressed: false,
              entity1: sc.swapOrder ? targetBlock : targetPlate,
              entity2: sc.swapOrder ? targetPlate : targetBlock,
            };

            const res = solveAssembly({
              instances: [plate, block],
              mates: [mate],
            });

            expect(res.ok, `${sc.name} P#${fP.localIndex} B#${fB.localIndex} ${alignment}`).toBe(true);
            expect(res.status).toBe('CONVERGED');
            expect(res.dofReport.conflictingMateIds).toEqual([]);
            expect(res.maxResidual).toBeLessThan(1e-6);

            // Verify flush coplanar contact & expected normal alignment
            const matP = res.poses['plate'].transformMatrix;
            const matB = res.poses['block'].transformMatrix;
            const oP = transformPointByMatrix(fP.origin, matP);
            const oB = transformPointByMatrix(fB.origin, matB);
            const nP = transformDirectionByMatrix(fP.direction!, matP);
            const nB = transformDirectionByMatrix(fB.direction!, matB);

            const dot = nP.x * nB.x + nP.y * nB.y + nP.z * nB.z;
            const expectedSign = alignment === 'ALIGNED' ? 1 : -1;
            expect(Math.abs(dot - expectedSign)).toBeLessThan(1e-5);

            const planeGap = Math.abs(
              (oB.x - oP.x) * nP.x + (oB.y - oP.y) * nP.y + (oB.z - oP.z) * nP.z
            );
            expect(planeGap).toBeLessThan(1e-4);
          }
        }
      }
    }
  });

  it('solves COINCIDENT between PLANE and CYLINDER axis even when initially parallel (nA x nB = 0)', () => {
    const planeFace = makeFaceDatum('plate', 'PLANE', [0, 0, 7.5], [0, 0, 1], 0);
    const cylFace = makeFaceDatum('pin', 'CYLINDER', [0, 0, 0], [0, 0, 1], 1, 10);

    for (const [fixPlate, fixPin, swap] of [
      [true, false, false],
      [true, false, true],
      [false, true, false],
    ] as const) {
      const plate = makeInstance('plate', [0, 0, 0], fixPlate);
      const pin = makeInstance('pin', [80, 20, -30], fixPin);
      const tPlate = { instanceId: 'plate', subShapeRef: planeFace.subShapeRef, cachedLocalDatum: planeFace };
      const tPin = { instanceId: 'pin', subShapeRef: cylFace.subShapeRef, cachedLocalDatum: cylFace };

      const res = solveAssembly({
        instances: [plate, pin],
        mates: [
          {
            id: 'm-pc',
            name: 'PlaneCyl',
            type: 'COINCIDENT',
            isFlipped: false,
            isSuppressed: false,
            entity1: swap ? tPin : tPlate,
            entity2: swap ? tPlate : tPin,
          },
        ],
      });

      expect(res.ok).toBe(true);
      expect(res.status).toBe('CONVERGED');
      expect(res.maxResidual).toBeLessThan(1e-6);
    }
  });
});
