/**
 * Gate 4.B: 進階與機械結合數值測試 (WIDTH / SYMMETRIC / LIMIT / GEAR / SCREW)
 * 含中心差分雅可比精度 (< 1e-7)、Active-Set 拉格朗日釋放、多圈 Phase Unwrapping
 * File: FreeWebCad/src/workers/assembly/__tests__/advancedMates.test.ts
 */

import { describe, expect, it } from 'vitest';
import type {
  AssemblyComponentInstance,
  AssemblyDatumEntity,
  AssemblyMate,
  MateTarget,
} from '../../../types/assembly';
import { placementToMatrix4x4 } from '../../../utils/assemblyMath';
import {
  evaluateAdvancedMate,
  initializeMechanicalMateRef,
  type LimitBoundState,
} from '../advancedMateResiduals';
import { applyPoseStep, type BodyPoseState } from '../mateResiduals';
import { solveAssembly } from '../KinematicSolver';
import { expSO3, mat3Mul, mat3ToQuat, type Mat3, type Vec3 } from '../so3Math';

function makeDatum(
  id: string,
  kind: AssemblyDatumEntity['kind'],
  origin: [number, number, number],
  direction: [number, number, number] = [0, 1, 0],
  uDir?: [number, number, number],
  vDir?: [number, number, number]
): AssemblyDatumEntity {
  return {
    id,
    subType: kind === 'VERTEX' || kind === 'DATUM_POINT' ? 'VERTEX' : 'FACE',
    kind,
    localIndex: 0,
    origin: { x: origin[0], y: origin[1], z: origin[2] },
    direction: { x: direction[0], y: direction[1], z: direction[2] },
    uDir: uDir ? { x: uDir[0], y: uDir[1], z: uDir[2] } : undefined,
    vDir: vDir ? { x: vDir[0], y: vDir[1], z: vDir[2] } : undefined,
    areaOrLength: 100,
    subShapeRef: {
      persistentId: id,
      sourceFeatureId: id,
      subType: kind === 'VERTEX' || kind === 'DATUM_POINT' ? 'VERTEX' : 'FACE',
      localIndex: 0,
      fingerprint: {
        areaOrLength: 100,
        centroid: { x: origin[0], y: origin[1], z: origin[2] },
        normalOrDirection: { x: direction[0], y: direction[1], z: direction[2] },
        adjacentSubShapeHashes: [],
      },
    },
  };
}

function makeTarget(id: string, d: AssemblyDatumEntity): MateTarget {
  return { instanceId: id, subShapeRef: d.subShapeRef, cachedLocalDatum: d };
}

function makeBody(
  instanceId: string,
  p: Vec3,
  euler: Vec3 = [0, 0, 0],
  isFixed = false
): BodyPoseState {
  const R = mat3Mul(expSO3(euler[0], 0, 0), mat3Mul(expSO3(0, euler[1], 0), expSO3(0, 0, euler[2])));
  return { instanceId, p: [...p], R, isFixed, freeIndex: -1 };
}

function toInst(b: BodyPoseState): AssemblyComponentInstance {
  const placement = {
    position: { x: b.p[0], y: b.p[1], z: b.p[2] },
    rotation: mat3ToQuat(b.R),
  };
  return {
    instanceId: b.instanceId,
    partDocumentId: 'part',
    name: b.instanceId,
    placement,
    transformMatrix: placementToMatrix4x4(placement),
    isFixed: b.isFixed,
  };
}

function verifyJacobianFD(
  mate: AssemblyMate,
  bA: BodyPoseState,
  bB: BodyPoseState,
  bC: BodyPoseState | undefined,
  bound: LimitBoundState = 'NONE',
  Lc = 100
): number {
  const eps = 1e-6;
  const baseEval = evaluateAdvancedMate(mate, bA, bB, bC, Lc, bound);
  const bodies = [bA, bB, ...(bC ? [bC] : [])];
  let maxErr = 0;

  for (const targetBody of bodies) {
    for (let k = 0; k < 6; k++) {
      const clone = (b: BodyPoseState): BodyPoseState => ({
        ...b,
        p: [b.p[0], b.p[1], b.p[2]],
        R: [...b.R] as Mat3,
      });
      const step: Vec3 = [0, 0, 0];
      const wStep: Vec3 = [0, 0, 0];
      if (k < 3) step[k] = eps;
      else wStep[k - 3] = eps;

      const pA = clone(bA);
      const pB = clone(bB);
      const pC = bC ? clone(bC) : undefined;
      const mA = clone(bA);
      const mB = clone(bB);
      const mC = bC ? clone(bC) : undefined;

      const pickP = targetBody === bA ? pA : targetBody === bB ? pB : pC!;
      const pickM = targetBody === bA ? mA : targetBody === bB ? mB : mC!;
      applyPoseStep(pickP, step, wStep, Lc);
      applyPoseStep(pickM, [-step[0], -step[1], -step[2]], [-wStep[0], -wStep[1], -wStep[2]], Lc);

      const evP = evaluateAdvancedMate(mate, pA, pB, pC, Lc, bound);
      const evM = evaluateAdvancedMate(mate, mA, mB, mC, Lc, bound);

      for (let i = 0; i < baseEval.rowCount; i++) {
        const fd = (evP.residuals[i] - evM.residuals[i]) / (2 * eps);
        const term = baseEval.rowBodyJac[i].find((t) => t.instanceId === targetBody.instanceId);
        const ana = term ? term.j6[k] : 0;
        const err = Math.abs(fd - ana);
        if (err > maxErr) maxErr = err;
      }
    }
  }
  return maxErr;
}

describe('Gate 4.B — Advanced & Mechanical Mates', () => {
  it('matches central finite-difference Jacobians (< 1e-7) for WIDTH, SYMMETRIC, LIMIT, GEAR, SCREW', () => {
    const bA = makeBody('A', [12, -5, 8], [0.1, -0.05, 0.08]);
    const bB = makeBody('B', [-18, 7, 3], [-0.04, 0.09, -0.06]);
    const bC = makeBody('C', [2, 1, -4], [0.03, 0.02, -0.05]);

    const widthMate: AssemblyMate = {
      id: 'w1',
      name: 'w1',
      type: 'WIDTH',
      widthMode: 'CENTERED',
      entity1: makeTarget('A', makeDatum('a1', 'PLANE', [-20, 0, 0], [-1, 0, 0])),
      entity1Secondary: makeTarget('A', makeDatum('a2', 'PLANE', [20, 0, 0], [1, 0, 0])),
      entity2: makeTarget('B', makeDatum('b1', 'PLANE', [-8, 0, 0], [-1, 0, 0])),
      entity2Secondary: makeTarget('B', makeDatum('b2', 'PLANE', [8, 0, 0], [1, 0, 0])),
      isFlipped: false,
      isSuppressed: false,
    };
    expect(verifyJacobianFD(widthMate, bA, bB, undefined)).toBeLessThan(1e-7);

    const symPtMate: AssemblyMate = {
      id: 'sym_pt',
      name: 'sym_pt',
      type: 'SYMMETRIC',
      entity1: makeTarget('A', makeDatum('pa', 'VERTEX', [5, 3, 1])),
      entity2: makeTarget('B', makeDatum('pb', 'VERTEX', [-4, 2, -2])),
      symmetryPlane: makeTarget('C', makeDatum('pc', 'PLANE', [0, 0, 0], [1, 0, 0])),
      isFlipped: false,
      isSuppressed: false,
    };
    expect(verifyJacobianFD(symPtMate, bA, bB, bC)).toBeLessThan(1e-7);

    const symPlMate: AssemblyMate = {
      id: 'sym_pl',
      name: 'sym_pl',
      type: 'SYMMETRIC',
      entity1: makeTarget('A', makeDatum('pla', 'PLANE', [5, 3, 1], [0.6, 0.8, 0])),
      entity2: makeTarget('B', makeDatum('plb', 'PLANE', [-5, 3, 1], [-0.6, 0.8, 0])),
      symmetryPlane: makeTarget('C', makeDatum('plc', 'PLANE', [0, 0, 0], [1, 0, 0])),
      isFlipped: false,
      isSuppressed: false,
    };
    expect(verifyJacobianFD(symPlMate, bA, bB, bC)).toBeLessThan(1e-7);

    const limDistMate: AssemblyMate = {
      id: 'ld',
      name: 'ld',
      type: 'LIMIT_DISTANCE',
      entity1: makeTarget('A', makeDatum('la', 'PLANE', [0, 0, 0], [1, 0, 0])),
      entity2: makeTarget('B', makeDatum('lb', 'PLANE', [0, 0, 0], [1, 0, 0])),
      limitMin: 10,
      limitMax: 40,
      isFlipped: false,
      isSuppressed: false,
    };
    expect(verifyJacobianFD(limDistMate, bA, bB, undefined, 'UPPER')).toBeLessThan(1e-7);
    expect(verifyJacobianFD(limDistMate, bA, bB, undefined, 'LOWER')).toBeLessThan(1e-7);

    const limAngMate: AssemblyMate = {
      id: 'la',
      name: 'la',
      type: 'LIMIT_ANGLE',
      entity1: makeTarget('A', makeDatum('aa', 'PLANE', [0, 0, 0], [0, 1, 0], [1, 0, 0], [0, 0, -1])),
      entity2: makeTarget('B', makeDatum('ab', 'PLANE', [0, 0, 0], [0, 0.8, 0.6], [1, 0, 0], [0, -0.6, 0.8])),
      limitMin: 0,
      limitMax: 60,
      isFlipped: false,
      isSuppressed: false,
    };
    expect(verifyJacobianFD(limAngMate, bA, bB, undefined, 'UPPER')).toBeLessThan(1e-7);

    const gA = makeBody('A', [0, 0, 0], [0, 0, 0.1]);
    const gB = makeBody('B', [40, 0, 0], [0, 0, -0.2]);
    const gearMate: AssemblyMate = {
      id: 'g1',
      name: 'g1',
      type: 'GEAR',
      gearRatio: 2,
      entity1: makeTarget('A', makeDatum('ga', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
      entity2: makeTarget('B', makeDatum('gb', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
      isFlipped: false,
      isSuppressed: false,
    };
    gearMate.mechanicalRef = initializeMechanicalMateRef(gearMate, gA, gB);
    expect(verifyJacobianFD(gearMate, gA, gB, undefined)).toBeLessThan(1e-7);

    const sA = makeBody('A', [0, 0, 0], [0, 0, 0]);
    const sB = makeBody('B', [0, 0, 15], [0, 0, 0.25]);
    const screwMate: AssemblyMate = {
      id: 's1',
      name: 's1',
      type: 'SCREW',
      screwPitch: 5,
      entity1: makeTarget('A', makeDatum('sa', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
      entity2: makeTarget('B', makeDatum('sb', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
      isFlipped: false,
      isSuppressed: false,
    };
    screwMate.mechanicalRef = initializeMechanicalMateRef(screwMate, sA, sB);
    expect(verifyJacobianFD(screwMate, sA, sB, undefined)).toBeLessThan(1e-7);
  });

  it('clamps LIMIT_DISTANCE at upper wall and releases immediately when dragged back', () => {
    const base = toInst(makeBody('base', [0, 0, 0], [0, 0, 0], true));
    const slider = toInst(makeBody('slider', [20, 0, 0], [0, 0, 0], false));

    const limMate: AssemblyMate = {
      id: 'lim_x',
      name: 'lim_x',
      type: 'LIMIT_DISTANCE',
      entity1: makeTarget('base', makeDatum('bx', 'PLANE', [0, 0, 0], [1, 0, 0])),
      entity2: makeTarget('slider', makeDatum('sx', 'PLANE', [0, 0, 0], [1, 0, 0])),
      limitMin: 10,
      limitMax: 40,
      isFlipped: false,
      isSuppressed: false,
    };

    // Push past upper limit (target x = 80) -> clamped strictly at 40
    const pushOut = solveAssembly({
      instances: [base, slider],
      mates: [limMate],
      dragMode: true,
      softTarget: {
        instanceId: 'slider',
        localGrabPoint: { x: 0, y: 0, z: 0 },
        worldTarget: { x: 80, y: 0, z: 0 },
        weight: 0.025,
      },
    });
    expect(pushOut.poses.slider.placement.position.x).toBeCloseTo(40, 4);

    // Pull back inside range (target x = 22) -> Lagrange multiplier releases, moves freely!
    const clampedSlider = {
      ...slider,
      placement: pushOut.poses.slider.placement,
      transformMatrix: pushOut.poses.slider.transformMatrix,
    };
    const pullBack = solveAssembly({
      instances: [base, clampedSlider],
      mates: [limMate],
      dragMode: true,
      softTarget: {
        instanceId: 'slider',
        localGrabPoint: { x: 0, y: 0, z: 0 },
        worldTarget: { x: 22, y: 0, z: 0 },
        weight: 0.025,
      },
    });
    expect(pullBack.poses.slider.placement.position.x).toBeGreaterThan(20);
    expect(pullBack.poses.slider.placement.position.x).toBeLessThan(39.5);
  });

  it('tracks multi-turn GEAR (ratio 2:1) and SCREW (pitch 5mm) with continuous Phase Unwrapping', () => {
    // --- GEAR: 3 full revolutions of gear B (2:1) -> gear A rotates 6 revs ---
    const ground = toInst(makeBody('ground', [0, 0, 0], [0, 0, 0], true));
    const gA = makeBody('gA', [0, 0, 0], [0, 0, 0], false);
    const gB = makeBody('gB', [40, 0, 0], [0, 0, 0], false);

    const gearMate: AssemblyMate = {
      id: 'gear1',
      name: 'gear1',
      type: 'GEAR',
      gearRatio: 2,
      entity1: makeTarget('gA', makeDatum('ga', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
      entity2: makeTarget('gB', makeDatum('gb', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
      isFlipped: false,
      isSuppressed: false,
    };
    gearMate.mechanicalRef = initializeMechanicalMateRef(gearMate, gA, gB);

    let phaseState: Record<string, number> = {};
    let curA = toInst(gA);
    let curB = toInst(gB);
    const baseMates: AssemblyMate[] = [
      {
        id: 'pinA',
        name: 'pinA',
        type: 'CONCENTRIC',
        entity1: makeTarget('ground', makeDatum('g_a', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('gA', makeDatum('ga_p', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'plA',
        name: 'plA',
        type: 'COINCIDENT',
        entity1: makeTarget('ground', makeDatum('g_pa', 'PLANE', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('gA', makeDatum('ga_pp', 'PLANE', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'pinB',
        name: 'pinB',
        type: 'CONCENTRIC',
        entity1: makeTarget('ground', makeDatum('g_b', 'CYLINDER', [40, 0, 0], [0, 0, 1])),
        entity2: makeTarget('gB', makeDatum('gb_p', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      {
        id: 'plB',
        name: 'plB',
        type: 'COINCIDENT',
        entity1: makeTarget('ground', makeDatum('g_pb', 'PLANE', [0, 0, 0], [0, 0, 1])),
        entity2: makeTarget('gB', makeDatum('gb_pp', 'PLANE', [0, 0, 0], [0, 0, 1])),
        isFlipped: false,
        isSuppressed: false,
      },
      gearMate,
    ];

    // Rotate gear B as motor input by 3 full turns in 36 steps (30° per step)
    const steps = 36;
    for (let s = 1; s <= steps; s++) {
      const angB = (s * 30 * Math.PI) / 180;
      const qB = { x: 0, y: 0, z: Math.sin(angB / 2), w: Math.cos(angB / 2) };
      curB = { ...curB, isFixed: true, placement: { position: curB.placement.position, rotation: qB } };
      const res = solveAssembly({
        instances: [ground, curA, curB],
        mates: baseMates,
        dragMode: true,
        phaseState,
      });
      expect(res.maxResidual).toBeLessThan(1e-7);
      phaseState = res.phaseState ?? {};
      curA = { ...curA, placement: res.poses.gA.placement };
      curB = { ...curB, isFixed: false, placement: res.poses.gB.placement };
    }
    const totalB = phaseState['gear1:B'] - gearMate.mechanicalRef.angleB0;
    const totalA = phaseState['gear1:A'] - gearMate.mechanicalRef.angleA0;
    expect(totalB).toBeCloseTo(3 * 2 * Math.PI, 4);
    expect(totalA).toBeCloseTo(-2 * totalB, 4);

    // --- SCREW: 3 full turns of leadscrew bolt (fixed per step) at pitch = 5 mm -> nut translates exact 15 mm ---
    const frame = toInst(makeBody('frame', [0, 0, 0], [0, 0, 0], true));
    const bolt = makeBody('bolt', [0, 0, 0], [0, 0, 0], true);
    const nut = makeBody('nut', [0, 0, 0], [0, 0, 0], false);
    const screwMate: AssemblyMate = {
      id: 'screw1',
      name: 'screw1',
      type: 'SCREW',
      screwPitch: 5,
      entity1: makeTarget('bolt', makeDatum('ba', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
      entity2: makeTarget('nut', makeDatum('na', 'CYLINDER', [0, 0, 0], [0, 0, 1])),
      isFlipped: false,
      isSuppressed: false,
    };
    screwMate.mechanicalRef = initializeMechanicalMateRef(screwMate, bolt, nut);
    const antiRotMate: AssemblyMate = {
      id: 'anti_rot',
      name: 'anti_rot',
      type: 'PARALLEL',
      entity1: makeTarget('frame', makeDatum('fx', 'PLANE', [0, 0, 0], [1, 0, 0])),
      entity2: makeTarget('nut', makeDatum('nx', 'PLANE', [0, 0, 0], [1, 0, 0])),
      isFlipped: false,
      isSuppressed: false,
    };
    let screwPhase: Record<string, number> = {};
    let curNut = toInst(nut);
    let curBolt = toInst(bolt);

    for (let s = 1; s <= 36; s++) {
      const ang = (s * 30 * Math.PI) / 180;
      const qB = { x: 0, y: 0, z: Math.sin(ang / 2), w: Math.cos(ang / 2) };
      curBolt = { ...curBolt, isFixed: true, placement: { position: curBolt.placement.position, rotation: qB } };
      const res = solveAssembly({
        instances: [frame, curBolt, curNut],
        mates: [screwMate, antiRotMate],
        dragMode: true,
        phaseState: screwPhase,
      });
      expect(res.maxResidual).toBeLessThan(1e-7);
      screwPhase = res.phaseState ?? {};
      curNut = { ...curNut, placement: res.poses.nut.placement };
    }
    expect(Math.abs(curNut.placement.position.z)).toBeCloseTo(15.0, 5);
  });
});
