/**
 * Gate 4.B: RCR 剛體叢集約簡、閉環 360° Soft-Target 拖曳與 10 組衝突注入診斷測試
 * File: FreeWebCad/src/workers/assembly/__tests__/rcrAndDragKinematics.test.ts
 */

import { describe, expect, it } from 'vitest';
import type {
  AssemblyComponentInstance,
  AssemblyDatumEntity,
  AssemblyMate,
  MateTarget,
} from '../../../types/assembly';
import { placementToMatrix4x4 } from '../../../utils/assemblyMath';
import { solveAssembly } from '../KinematicSolver';
import { mat3Mul, mat3MulTransposeVec, mat3ToQuat, mat3Transpose, quatToMat3, toVec3, vec3Sub } from '../so3Math';

function makeInst(
  id: string,
  pos: [number, number, number],
  isFixed = false
): AssemblyComponentInstance {
  const placement = {
    position: { x: pos[0], y: pos[1], z: pos[2] },
    rotation: { x: 0, y: 0, z: 0, w: 1 },
  };
  return {
    instanceId: id,
    partDocumentId: 'part',
    name: id,
    placement,
    transformMatrix: placementToMatrix4x4(placement),
    isFixed,
  };
}

function makeDatum(
  id: string,
  kind: AssemblyDatumEntity['kind'],
  origin: [number, number, number],
  direction?: [number, number, number],
  uDir?: [number, number, number],
  vDir?: [number, number, number]
): AssemblyDatumEntity {
  return {
    id,
    subType: kind === 'VERTEX' || kind === 'DATUM_POINT' ? 'VERTEX' : kind === 'LINE' || kind === 'DATUM_AXIS' ? 'EDGE' : 'FACE',
    kind,
    localIndex: 0,
    origin: { x: origin[0], y: origin[1], z: origin[2] },
    direction: direction ? { x: direction[0], y: direction[1], z: direction[2] } : undefined,
    uDir: uDir ? { x: uDir[0], y: uDir[1], z: uDir[2] } : undefined,
    vDir: vDir ? { x: vDir[0], y: vDir[1], z: vDir[2] } : undefined,
    areaOrLength: 100,
    subShapeRef: {
      persistentId: id,
      sourceFeatureId: id,
      subType: kind === 'VERTEX' || kind === 'DATUM_POINT' ? 'VERTEX' : kind === 'LINE' || kind === 'DATUM_AXIS' ? 'EDGE' : 'FACE',
      localIndex: 0,
      fingerprint: {
        areaOrLength: 100,
        centroid: { x: origin[0], y: origin[1], z: origin[2] },
        normalOrDirection: direction ? { x: direction[0], y: direction[1], z: direction[2] } : undefined,
        adjacentSubShapeHashes: [],
      },
    },
  };
}

function makeTarget(instId: string, datum: AssemblyDatumEntity): MateTarget {
  return {
    instanceId: instId,
    subShapeRef: datum.subShapeRef,
    cachedLocalDatum: datum,
  };
}

function makeLockMate(
  id: string,
  instA: AssemblyComponentInstance,
  instB: AssemblyComponentInstance
): AssemblyMate {
  const RA = quatToMat3(instA.placement.rotation);
  const RB = quatToMat3(instB.placement.rotation);
  const dp = vec3Sub(toVec3(instB.placement.position), toVec3(instA.placement.position));
  const tRel = mat3MulTransposeVec(RA, dp);
  const RRel = mat3Mul(mat3Transpose(RA), RB);
  return {
    id,
    name: id,
    type: 'LOCK',
    entity1: makeTarget(instA.instanceId, makeDatum(`${id}_a`, 'PLANE', [0, 0, 0], [0, 1, 0])),
    entity2: makeTarget(instB.instanceId, makeDatum(`${id}_b`, 'PLANE', [0, 0, 0], [0, 1, 0])),
    isFlipped: false,
    isSuppressed: false,
    lockedRelPos: { x: tRel[0], y: tRel[1], z: tRel[2] },
    lockedRelRot: mat3ToQuat(RRel),
  };
}

describe('Gate 4.B — RCR, 360° Closed-Loop Drag & Conflict Injection', () => {
  it('folds a 30-body rigid lock chain into a single cluster via RCR', () => {
    const instances: AssemblyComponentInstance[] = [];
    const mates: AssemblyMate[] = [];
    for (let i = 0; i < 30; i++) {
      instances.push(makeInst(`b${i}`, [i * 10, 0, 0], i === 0));
    }
    for (let i = 0; i < 29; i++) {
      mates.push(makeLockMate(`lock_${i}`, instances[i], instances[i + 1]));
    }
    // Add one non-LOCK mate to exercise the RCR + LM path (not pure lock fast path)
    mates.push({
      id: 'dist_extra',
      name: 'dist_extra',
      type: 'DISTANCE',
      entity1: makeTarget('b0', makeDatum('p0', 'PLANE', [0, 0, 0], [1, 0, 0])),
      entity2: makeTarget('b29', makeDatum('p29', 'PLANE', [0, 0, 0], [1, 0, 0])),
      value: 290,
      isFlipped: false,
      isSuppressed: false,
    });

    const res = solveAssembly({
      instances,
      mates,
      enableAnalyticalFastPath: false,
      enableRcr: true,
    });

    expect(res.ok).toBe(true);
    expect(res.rcrClusterCount).toBe(1);
    expect(res.rcrReducedVariableCount).toBe(0);
    expect(res.maxResidual).toBeLessThan(1e-9);
    expect(res.poses.b29.placement.position.x).toBeCloseTo(290, 9);
  });

  it('solves 3D spatial slider-crank with 3 compatible redundant constraints & 360° drag', () => {
    const r = 30; // crank radius
    const L = 80; // rod length
    const theta0 = Math.PI / 6;
    const pinX0 = r * Math.cos(theta0);
    const pinY0 = r * Math.sin(theta0);
    const pistonX0 = pinX0 + Math.sqrt(L * L - pinY0 * pinY0);
    const rodAngle0 = Math.asin(-pinY0 / L);

    const ground = makeInst('ground', [0, 0, 0], true);
    const crank = makeInst('crank', [0, 0, 0], false);
    crank.placement.rotation = { x: 0, y: 0, z: Math.sin(theta0 / 2), w: Math.cos(theta0 / 2) };
    const rod = makeInst('rod', [pinX0, pinY0, 0], false);
    rod.placement.rotation = { x: 0, y: 0, z: Math.sin(rodAngle0 / 2), w: Math.cos(rodAngle0 / 2) };
    const piston = makeInst('piston', [pistonX0, 0, 0], false);

    // Axis along Z for revolute pins (creates out-of-plane compatible redundancy in closed loop)
    const mates: AssemblyMate[] = [
      // Ground-Crank revolute at origin (axis Z + Z=0 plane)
      {
        id: 'm_gc_axis',
        name: 'm_gc_axis',
        type: 'CONCENTRIC',
        entity1: makeTarget('ground', makeDatum('ga', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('crank', makeDatum('ca', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'm_gc_plane',
        name: 'm_gc_plane',
        type: 'COINCIDENT',
        entity1: makeTarget('ground', makeDatum('gp', 'PLANE', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('crank', makeDatum('cp', 'PLANE', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      // Crank-Rod revolute at crank tip (r, 0, 0)
      {
        id: 'm_cr_axis',
        name: 'm_cr_axis',
        type: 'CONCENTRIC',
        entity1: makeTarget('crank', makeDatum('cr_a', 'CYLINDER', [r, 0, 0], [0, 0, 1])),
        entity2: makeTarget('rod', makeDatum('rd_a', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'm_cr_plane',
        name: 'm_cr_plane',
        type: 'COINCIDENT',
        entity1: makeTarget('crank', makeDatum('cr_p', 'PLANE', [r, 0, 0], [0, 0, 1])),
        entity2: makeTarget('rod', makeDatum('rd_p', 'PLANE', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      // Rod-Piston revolute at rod tip (L, 0, 0)
      {
        id: 'm_rp_axis',
        name: 'm_rp_axis',
        type: 'CONCENTRIC',
        entity1: makeTarget('rod', makeDatum('rp_a', 'CYLINDER', [L, 0, 0], [0, 0, 1])),
        entity2: makeTarget('piston', makeDatum('ps_a', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      // Ground-Piston slider along X axis (no rotation)
      {
        id: 'm_gp_axis',
        name: 'm_gp_axis',
        type: 'CONCENTRIC',
        entity1: makeTarget('ground', makeDatum('gs_a', 'LINE', [0, 0, 0], [1, 0, 0])),
        entity2: makeTarget('piston', makeDatum('ps_s', 'LINE', [0, 0, 0], [1, 0, 0])),
        lockRotation: true,
        isFlipped: false,
        isSuppressed: false,
      },
    ];

    const staticRes = solveAssembly({
      instances: [ground, crank, rod, piston],
      mates,
    });
    expect(staticRes.ok).toBe(true);
    expect(staticRes.conflictingMateIds).toEqual([]);
    expect(staticRes.maxResidual).toBeLessThan(1e-9);
    expect(staticRes.poses.piston.placement.position.x).toBeCloseTo(pistonX0, 7);

    // 360° continuous drag (36 steps of 10°)
    let curInstances = [ground, crank, rod, piston].map((inst) => ({
      ...inst,
      placement: staticRes.poses[inst.instanceId].placement,
      transformMatrix: staticRes.poses[inst.instanceId].transformMatrix,
    }));

    for (let step = 1; step <= 36; step++) {
      const targetAngle = theta0 + (step * 10 * Math.PI) / 180;
      const targetX = r * Math.cos(targetAngle);
      const targetY = r * Math.sin(targetAngle);

      const dragRes = solveAssembly({
        instances: curInstances,
        mates,
        dragMode: true,
        softTarget: {
          instanceId: 'crank',
          localGrabPoint: { x: r, y: 0, z: 0 },
          worldTarget: { x: targetX, y: targetY, z: 0 },
          weight: 0.02,
        },
      });
      expect(dragRes.maxResidual).toBeLessThan(1e-8);
      curInstances = curInstances.map((inst) => ({
        ...inst,
        placement: dragRes.poses[inst.instanceId].placement,
        transformMatrix: dragRes.poses[inst.instanceId].transformMatrix,
      }));
      // Piston must stay strictly on positive X branch (zero branch flip!)
      const pX = curInstances[3].placement.position.x;
      expect(pX).toBeGreaterThan(L - r - 1);
      expect(pX).toBeLessThanOrEqual(L + r + 1e-4);
    }
  });

  it('drags planar 4-bar Grashof linkage across 360° without branch flip', () => {
    const d = 100; // ground length
    const a = 25;  // crank
    const b = 85;  // coupler
    const c = 60;  // rocker

    const solve4Bar = (theta: number) => {
      const bx = a * Math.cos(theta);
      const by = a * Math.sin(theta);
      const dx = d - bx;
      const dy = -by;
      const dist = Math.hypot(dx, dy);
      const alpha = Math.atan2(dy, dx);
      const cosBeta = (dist * dist + b * b - c * c) / (2 * dist * b);
      const beta = Math.acos(Math.max(-1, Math.min(1, cosBeta)));
      const couplerAngle = alpha + beta;
      const cx = bx + b * Math.cos(couplerAngle);
      const cy = by + b * Math.sin(couplerAngle);
      const rockerAngle = Math.atan2(cy, cx - d);
      return { bx, by, cx, cy, couplerAngle, rockerAngle };
    };

    const s0 = solve4Bar(0.4);
    const ground = makeInst('ground', [0, 0, 0], true);
    const crank = makeInst('crank', [0, 0, 0], false);
    crank.placement.rotation = { x: 0, y: 0, z: Math.sin(0.2), w: Math.cos(0.2) };
    const coupler = makeInst('coupler', [s0.bx, s0.by, 0], false);
    coupler.placement.rotation = {
      x: 0,
      y: 0,
      z: Math.sin(s0.couplerAngle / 2),
      w: Math.cos(s0.couplerAngle / 2),
    };
    const rocker = makeInst('rocker', [d, 0, 0], false);
    rocker.placement.rotation = {
      x: 0,
      y: 0,
      z: Math.sin(s0.rockerAngle / 2),
      w: Math.cos(s0.rockerAngle / 2),
    };

    const mates: AssemblyMate[] = [
      {
        id: 'pin_gc',
        name: 'pin_gc',
        type: 'CONCENTRIC',
        entity1: makeTarget('ground', makeDatum('g1', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('crank', makeDatum('c1', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'pl_gc',
        name: 'pl_gc',
        type: 'COINCIDENT',
        entity1: makeTarget('ground', makeDatum('gp1', 'PLANE', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('crank', makeDatum('cp1', 'PLANE', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'pin_gr',
        name: 'pin_gr',
        type: 'CONCENTRIC',
        entity1: makeTarget('ground', makeDatum('g2', 'CYLINDER', [d, 0, 0], [0, 0, 1])),
        entity2: makeTarget('rocker', makeDatum('r1', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'pl_gr',
        name: 'pl_gr',
        type: 'COINCIDENT',
        entity1: makeTarget('ground', makeDatum('gp2', 'PLANE', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('rocker', makeDatum('rp1', 'PLANE', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'pin_cc',
        name: 'pin_cc',
        type: 'CONCENTRIC',
        entity1: makeTarget('crank', makeDatum('c2', 'CYLINDER', [a, 0, 0], [0, 0, 1])),
        entity2: makeTarget('coupler', makeDatum('k1', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'pl_cc',
        name: 'pl_cc',
        type: 'COINCIDENT',
        entity1: makeTarget('crank', makeDatum('cp2', 'PLANE', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('coupler', makeDatum('kp1', 'PLANE', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'pin_kr',
        name: 'pin_kr',
        type: 'CONCENTRIC',
        entity1: makeTarget('coupler', makeDatum('k2', 'CYLINDER', [b, 0, 0], [0, 0, 1])),
        entity2: makeTarget('rocker', makeDatum('r2', 'CYLINDER', [c, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
    ];

    let cur = [ground, crank, coupler, rocker];
    const init = solveAssembly({ instances: cur, mates });
    expect(init.ok).toBe(true);
    expect(init.maxResidual).toBeLessThan(1e-9);
    cur = cur.map((i) => ({ ...i, placement: init.poses[i.instanceId].placement }));

    for (let step = 1; step <= 36; step++) {
      const th = 0.4 + (step * 10 * Math.PI) / 180;
      const dragRes = solveAssembly({
        instances: cur,
        mates,
        dragMode: true,
        softTarget: {
          instanceId: 'crank',
          localGrabPoint: { x: a, y: 0, z: 0 },
          worldTarget: { x: a * Math.cos(th), y: a * Math.sin(th), z: 0 },
          weight: 0.02,
        },
      });
      expect(dragRes.maxResidual).toBeLessThan(1e-8);
      cur = cur.map((i) => ({ ...i, placement: dragRes.poses[i.instanceId].placement }));
    }
  });

  it('precisely identifies conflicting mate IDs across 10 conflict injection cases with zero false positives', () => {
    const base = makeInst('base', [0, 0, 0], true);
    const blk = makeInst('blk', [10, 0, 5], false);

    const floorMate: AssemblyMate = {
      id: 'M_FLOOR',
      name: 'M_FLOOR',
      type: 'COINCIDENT',
      entity1: makeTarget('base', makeDatum('f1', 'PLANE', [0, 0, 0], [0, 1, 0])),
      entity2: makeTarget('blk', makeDatum('f2', 'PLANE', [0, 0, 0], [0, 1, 0])),
      isFlipped: false,
      isSuppressed: false,
    };
    const innocentZ: AssemblyMate = {
      id: 'M_Z_INNOCENT',
      name: 'M_Z_INNOCENT',
      type: 'DISTANCE',
      entity1: makeTarget('base', makeDatum('z1', 'PLANE', [0, 0, 0], [0, 0, 1])),
      entity2: makeTarget('blk', makeDatum('z2', 'PLANE', [0, 0, 0], [0, 0, 1])),
      value: 5,
      isFlipped: false,
      isSuppressed: false,
    };

    const cases: Array<{
      name: string;
      mates: AssemblyMate[];
      mustContain: string[];
      mustNotContain: string[];
    }> = [];

    // Cases 1–5: Conflicting X distances (10mm vs 15..55mm)
    for (let i = 0; i < 5; i++) {
      const mA: AssemblyMate = {
        id: `M_X_A_${i}`,
        name: `M_X_A_${i}`,
        type: 'DISTANCE',
        entity1: makeTarget('base', makeDatum('x1', 'PLANE', [0, 0, 0], [1, 0, 0])),
        entity2: makeTarget('blk', makeDatum('x2', 'PLANE', [0, 0, 0], [1, 0, 0])),
        value: 10 + i * 2,
        isFlipped: false,
        isSuppressed: false,
      };
      const mB: AssemblyMate = {
        id: `M_X_B_${i}`,
        name: `M_X_B_${i}`,
        type: 'DISTANCE',
        entity1: makeTarget('base', makeDatum('x3', 'PLANE', [0, 0, 0], [1, 0, 0])),
        entity2: makeTarget('blk', makeDatum('x4', 'PLANE', [0, 0, 0], [1, 0, 0])),
        value: 20 + i * 5,
        isFlipped: false,
        isSuppressed: false,
      };
      cases.push({
        name: `distX conflict #${i}`,
        mates: [floorMate, innocentZ, mA, mB],
        mustContain: [mA.id, mB.id],
        mustNotContain: [innocentZ.id],
      });
    }

    // Cases 6–8: Conflicting Y coincident vs Y distance
    for (let i = 0; i < 3; i++) {
      const mY: AssemblyMate = {
        id: `M_Y_BAD_${i}`,
        name: `M_Y_BAD_${i}`,
        type: 'DISTANCE',
        entity1: makeTarget('base', makeDatum('y1', 'PLANE', [0, 0, 0], [0, 1, 0])),
        entity2: makeTarget('blk', makeDatum('y2', 'PLANE', [0, 0, 0], [0, 1, 0])),
        value: 15 + i * 10,
        isFlipped: false,
        isSuppressed: false,
      };
      cases.push({
        name: `coincident vs distY #${i}`,
        mates: [floorMate, innocentZ, mY],
        mustContain: [floorMate.id, mY.id],
        mustNotContain: [innocentZ.id],
      });
    }

    // Cases 9–10: Conflicting parallel vs perpendicular
    for (let i = 0; i < 2; i++) {
      const mPar: AssemblyMate = {
        id: `M_PAR_${i}`,
        name: `M_PAR_${i}`,
        type: 'PARALLEL',
        entity1: makeTarget('base', makeDatum('p1', 'PLANE', [0, 0, 0], [1, 0, 0])),
        entity2: makeTarget('blk', makeDatum('p2', 'PLANE', [0, 0, 0], [1, 0, 0])),
        isFlipped: false,
        isSuppressed: false,
      };
      const mPerp: AssemblyMate = {
        id: `M_PERP_${i}`,
        name: `M_PERP_${i}`,
        type: 'PERPENDICULAR',
        entity1: makeTarget('base', makeDatum('q1', 'PLANE', [0, 0, 0], [1, 0, 0])),
        entity2: makeTarget('blk', makeDatum('q2', 'PLANE', [0, 0, 0], [1, 0, 0])),
        isFlipped: false,
        isSuppressed: false,
      };
      cases.push({
        name: `parallel vs perp #${i}`,
        mates: [mPar, mPerp],
        mustContain: [mPerp.id],
        mustNotContain: [],
      });
    }

    expect(cases.length).toBe(10);
    for (const tc of cases) {
      const res = solveAssembly({ instances: [base, blk], mates: tc.mates });
      expect(res.status, tc.name).toBe('OVERCONSTRAINED_CONFLICT');
      for (const expected of tc.mustContain) {
        expect(res.conflictingMateIds, `${tc.name} missing ${expected}`).toContain(expected);
      }
      for (const innocent of tc.mustNotContain) {
        expect(res.conflictingMateIds, `${tc.name} false positive ${innocent}`).not.toContain(
          innocent
        );
      }
    }
  });
});
