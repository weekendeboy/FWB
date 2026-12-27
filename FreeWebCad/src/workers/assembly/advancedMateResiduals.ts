/**
 * 進階與機械結合 (Advanced & Mechanical Mates) 雙重無因次化殘差與解析雅可比
 * File: FreeWebCad/src/workers/assembly/advancedMateResiduals.ts
 *
 * 支援：
 * - WIDTH (CENTERED / FREE / DIMENSION / PERCENT)
 * - SYMMETRIC (3-body: A, B, C symmetry plane)
 * - LIMIT_DISTANCE / LIMIT_ANGLE (Active-Set bilateral inequality)
 * - GEAR (ratio + continuous Phase Unwrapping)
 * - SCREW (Concentric 4-DOF + pitch helical + continuous Phase Unwrapping)
 */

import type { AssemblyDatumEntity, AssemblyMate } from '../../types/assembly';
import {
  buildBasisFromUnitDir,
  mat3MulVec,
  toVec3,
  vec3Add,
  vec3Cross,
  vec3Dot,
  vec3Norm,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  type Vec3,
} from './so3Math';
import type { BodyPoseState } from './mateResiduals';

export type Vec6 = [number, number, number, number, number, number];

export interface SparseJacTerm {
  instanceId: string;
  j6: Vec6;
}

export type LimitBoundState = 'NONE' | 'LOWER' | 'UPPER';

export interface GeneralMateEvalResult {
  rowCount: number;
  residuals: number[];
  rowBodyJac: SparseJacTerm[][];
  isLimitMate?: boolean;
  limitMeasure?: number;
  limitMin?: number;
  limitMax?: number;
  activeBound?: LimitBoundState;
  /** Index of the active inequality row within `residuals` (if activeBound !== 'NONE') */
  activeLimitRowIdx?: number;
  /** Updated unwrapped phase angles for Gear / Screw */
  updatedPhase?: Record<string, number>;
}

interface WorldDatum {
  p: Vec3;
  r: Vec3;
  x: Vec3;
  n: Vec3;
  u: Vec3;
  v: Vec3;
  radius: number;
  kind: AssemblyDatumEntity['kind'];
}

function getWorldDatum(body: BodyPoseState, datum?: AssemblyDatumEntity): WorldDatum {
  const lp = datum ? toVec3(datum.origin) : ([0, 0, 0] as Vec3);
  const rawN = datum?.direction ? toVec3(datum.direction) : ([0, 1, 0] as Vec3);
  const basis =
    datum?.uDir && datum?.vDir
      ? {
          n: vec3Normalize(rawN),
          u: vec3Normalize(toVec3(datum.uDir)),
          v: vec3Normalize(toVec3(datum.vDir)),
        }
      : buildBasisFromUnitDir(rawN);
  const r = mat3MulVec(body.R, lp);
  return {
    p: body.p,
    r,
    x: vec3Add(body.p, r),
    n: vec3Normalize(mat3MulVec(body.R, basis.n)),
    u: vec3Normalize(mat3MulVec(body.R, basis.u)),
    v: vec3Normalize(mat3MulVec(body.R, basis.v)),
    radius: datum?.radius ?? 0,
    kind: datum?.kind ?? 'PLANE',
  };
}

function isPlanarKind(k: AssemblyDatumEntity['kind']): boolean {
  return k === 'PLANE' || k === 'DATUM_PLANE';
}

function isPointKind(k: AssemblyDatumEntity['kind']): boolean {
  return k === 'VERTEX' || k === 'DATUM_POINT' || k === 'SPHERE';
}

function getAlignmentSign(mate: AssemblyMate): number {
  if (mate.alignment === 'ANTI_ALIGNED') return -1;
  if (mate.alignment === 'ALIGNED') return 1;
  return mate.isFlipped ? -1 : 1;
}

export function wrapToPi(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * 確定性世界參考基底 (不隨剛體繞轉軸旋轉而跳動)，供 Gear 連續角量測
 */
function canonicalPerpBasis(axis: Vec3): { e1: Vec3; e2: Vec3 } {
  const d = vec3Normalize(axis);
  const ref: Vec3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = vec3Normalize(vec3Cross(ref, d));
  const e2 = vec3Normalize(vec3Cross(d, e1));
  return { e1, e2 };
}

/**
 * 計算兩面中平面 (同時支援平行對向面與拔模斜面的角平分面)
 */
function computeMidplane(
  w1: WorldDatum,
  w2: WorldDatum
): {
  xMid: Vec3;
  rMid: Vec3;
  nMid: Vec3;
  uMid: Vec3;
  vMid: Vec3;
  halfWidth: number;
} {
  const xMid: Vec3 = [
    0.5 * (w1.x[0] + w2.x[0]),
    0.5 * (w1.x[1] + w2.x[1]),
    0.5 * (w1.x[2] + w2.x[2]),
  ];
  const rMid: Vec3 = [
    0.5 * (w1.r[0] + w2.r[0]),
    0.5 * (w1.r[1] + w2.r[1]),
    0.5 * (w1.r[2] + w2.r[2]),
  ];
  // 對向平面法向相減得一致指向 n1 的角平分方向；同向平面法向相加
  const dot = vec3Dot(w1.n, w2.n);
  const nSum = dot < 0 ? vec3Sub(w1.n, w2.n) : vec3Add(w1.n, w2.n);
  const nMid = vec3Norm(nSum) > 1e-9 ? vec3Normalize(nSum) : w1.n;
  // 將 w1.u 投影至 nMid 垂直平面以確保 (uMid, vMid, nMid) 隨剛體嚴格剛性旋轉
  const uProj = vec3Sub(w1.u, vec3Scale(nMid, vec3Dot(w1.u, nMid)));
  const uMid = vec3Norm(uProj) > 1e-6 ? vec3Normalize(uProj) : buildBasisFromUnitDir(nMid).u;
  const vMid = vec3Normalize(vec3Cross(nMid, uMid));
  const halfWidth = 0.5 * Math.abs(vec3Dot(vec3Sub(w2.x, w1.x), nMid));
  return {
    xMid,
    rMid,
    nMid,
    uMid,
    vMid,
    halfWidth,
  };
}

function makeDotRow(
  idA: string,
  aDir: Vec3,
  idB: string,
  bDir: Vec3,
  target = 0
): { res: number; terms: SparseJacTerm[] } {
  const res = vec3Dot(aDir, bDir) - target;
  const dWA = vec3Cross(aDir, bDir);
  const dWB = vec3Cross(bDir, aDir);
  return {
    res,
    terms: [
      { instanceId: idA, j6: [0, 0, 0, dWA[0], dWA[1], dWA[2]] },
      { instanceId: idB, j6: [0, 0, 0, dWB[0], dWB[1], dWB[2]] },
    ],
  };
}

function addParallel2(
  residuals: number[],
  rowBodyJac: SparseJacTerm[][],
  idA: string,
  uA: Vec3,
  vA: Vec3,
  nA: Vec3,
  idB: string,
  nB: Vec3,
  s: number
): void {
  const snB = vec3Scale(nB, s);
  const dotN = vec3Dot(nA, snB);
  if (dotN >= 0.2) {
    const r1 = makeDotRow(idA, uA, idB, snB, 0);
    const r2 = makeDotRow(idA, vA, idB, snB, 0);
    residuals.push(r1.res, r2.res);
    rowBodyJac.push(r1.terms, r2.terms);
    return;
  }
  const denom = 1 + Math.max(dotN, 1e-3);
  const invD = 2 / denom;
  const clamped = dotN > 1e-3;
  for (const e of [uA, vA]) {
    const num = vec3Dot(e, snB);
    residuals.push(num * invD);
    const dNumA = vec3Cross(e, snB);
    const dNumB = vec3Cross(snB, e);
    if (clamped) {
      const k = -num * invD / denom;
      const dDenA = vec3Cross(nA, snB);
      const dDenB = vec3Cross(snB, nA);
      rowBodyJac.push([
        {
          instanceId: idA,
          j6: [
            0, 0, 0,
            dNumA[0] * invD + k * dDenA[0],
            dNumA[1] * invD + k * dDenA[1],
            dNumA[2] * invD + k * dDenA[2],
          ],
        },
        {
          instanceId: idB,
          j6: [
            0, 0, 0,
            dNumB[0] * invD + k * dDenB[0],
            dNumB[1] * invD + k * dDenB[1],
            dNumB[2] * invD + k * dDenB[2],
          ],
        },
      ]);
    } else {
      rowBodyJac.push([
        { instanceId: idA, j6: [0, 0, 0, dNumA[0] * invD, dNumA[1] * invD, dNumA[2] * invD] },
        { instanceId: idB, j6: [0, 0, 0, dNumB[0] * invD, dNumB[1] * invD, dNumB[2] * invD] },
      ]);
    }
  }
}

function makeSignedPlaneDistRow(
  idA: string,
  nA: Vec3,
  pA: Vec3,
  xA: Vec3,
  idB: string,
  xB: Vec3,
  rB: Vec3,
  targetDist: number,
  Lc: number
): { res: number; terms: SparseJacTerm[] } {
  const invLc = 1 / Lc;
  const res = invLc * (vec3Dot(vec3Sub(xB, xA), nA) - targetDist);
  const dWA = vec3Scale(vec3Cross(nA, vec3Sub(xB, pA)), invLc);
  const dWB = vec3Scale(vec3Cross(rB, nA), invLc);
  return {
    res,
    terms: [
      { instanceId: idA, j6: [-nA[0], -nA[1], -nA[2], dWA[0], dWA[1], dWA[2]] },
      { instanceId: idB, j6: [nA[0], nA[1], nA[2], dWB[0], dWB[1], dWB[2]] },
    ],
  };
}

/**
 * 評估兩個齒輪/螺桿建立當下的參考初始角度與軸向間距 (零跳變鎖存)
 */
export function initializeMechanicalMateRef(
  mate: AssemblyMate,
  bodyA: BodyPoseState,
  bodyB: BodyPoseState
): NonNullable<AssemblyMate['mechanicalRef']> {
  const wA = getWorldDatum(bodyA, mate.entity1.cachedLocalDatum);
  const wB = getWorldDatum(bodyB, mate.entity2.cachedLocalDatum);
  if (mate.type === 'GEAR') {
    const bA = canonicalPerpBasis(wA.n);
    const bB = canonicalPerpBasis(wB.n);
    const angleA0 = Math.atan2(vec3Dot(wA.u, bA.e2), vec3Dot(wA.u, bA.e1));
    const angleB0 = Math.atan2(vec3Dot(wB.u, bB.e2), vec3Dot(wB.u, bB.e1));
    return {
      angleA0,
      angleB0,
      axialDist0: 0,
      unwrappedAngleA: angleA0,
      unwrappedAngleB: angleB0,
    };
  }
  // SCREW
  const rel0 = Math.atan2(vec3Dot(wB.u, wA.v), vec3Dot(wB.u, wA.u));
  const axialDist0 = vec3Dot(vec3Sub(wB.x, wA.x), wA.n);
  return {
    angleA0: 0,
    angleB0: 0,
    axialDist0,
    unwrappedRelAngle: rel0,
  };
}

export function isAdvancedMateType(type: AssemblyMate['type']): boolean {
  return (
    type === 'WIDTH' ||
    type === 'SYMMETRIC' ||
    type === 'LIMIT_DISTANCE' ||
    type === 'LIMIT_ANGLE' ||
    type === 'GEAR' ||
    type === 'SCREW'
  );
}

/**
 * 評估進階與機械結合殘差與精確稀疏雅可比
 */
export function evaluateAdvancedMate(
  mate: AssemblyMate,
  bodyA: BodyPoseState,
  bodyB: BodyPoseState,
  bodyC: BodyPoseState | undefined,
  Lc: number,
  activeBound: LimitBoundState = 'NONE',
  phaseState?: Record<string, number>
): GeneralMateEvalResult {
  const residuals: number[] = [];
  const rowBodyJac: SparseJacTerm[][] = [];
  const s = getAlignmentSign(mate);

  const wA = getWorldDatum(bodyA, mate.entity1.cachedLocalDatum);
  const wB = getWorldDatum(bodyB, mate.entity2.cachedLocalDatum);

  switch (mate.type) {
    case 'WIDTH': {
      const wA2 = getWorldDatum(
        bodyA,
        mate.entity1Secondary?.cachedLocalDatum ?? mate.entity1.cachedLocalDatum
      );
      const midA = computeMidplane(wA, wA2);
      const hasTabPair = Boolean(mate.entity2Secondary);

      if (hasTabPair) {
        const wB2 = getWorldDatum(bodyB, mate.entity2Secondary!.cachedLocalDatum);
        const midB = computeMidplane(wB, wB2);
        const mode = mate.widthMode ?? 'CENTERED';

        if (mode === 'CENTERED') {
          const distRow = makeSignedPlaneDistRow(
            bodyA.instanceId,
            midA.nMid,
            bodyA.p,
            midA.xMid,
            bodyB.instanceId,
            midB.xMid,
            midB.rMid,
            0,
            Lc
          );
          residuals.push(distRow.res);
          rowBodyJac.push(distRow.terms);
          addParallel2(
            residuals,
            rowBodyJac,
            bodyA.instanceId,
            midA.uMid,
            midA.vMid,
            midA.nMid,
            bodyB.instanceId,
            midB.nMid,
            s
          );
        } else if (mode === 'DIMENSION') {
          const offset = mate.value ?? 0;
          addParallel2(
            residuals,
            rowBodyJac,
            bodyA.instanceId,
            midA.uMid,
            midA.vMid,
            midA.nMid,
            bodyB.instanceId,
            midB.nMid,
            s
          );
          const distRow = makeSignedPlaneDistRow(
            bodyA.instanceId,
            midA.nMid,
            bodyA.p,
            midA.xMid,
            bodyB.instanceId,
            midB.xMid,
            midB.rMid,
            offset,
            Lc
          );
          residuals.push(distRow.res);
          rowBodyJac.push(distRow.terms);
        } else if (mode === 'PERCENT') {
          const pct = Math.max(0, Math.min(100, mate.value ?? 50));
          const clearance = Math.max(0, midA.halfWidth - midB.halfWidth);
          const targetOffset = ((pct / 100) - 0.5) * 2 * clearance;
          addParallel2(
            residuals,
            rowBodyJac,
            bodyA.instanceId,
            midA.uMid,
            midA.vMid,
            midA.nMid,
            bodyB.instanceId,
            midB.nMid,
            s
          );
          const distRow = makeSignedPlaneDistRow(
            bodyA.instanceId,
            midA.nMid,
            bodyA.p,
            midA.xMid,
            bodyB.instanceId,
            midB.xMid,
            midB.rMid,
            targetOffset,
            Lc
          );
          residuals.push(distRow.res);
          rowBodyJac.push(distRow.terms);
        } else {
          // FREE mode -> bilateral active-set limit on midplane distance
          const clearance = Math.max(0, midA.halfWidth - midB.halfWidth);
          addParallel2(
            residuals,
            rowBodyJac,
            bodyA.instanceId,
            midA.uMid,
            midA.vMid,
            midA.nMid,
            bodyB.instanceId,
            midB.nMid,
            s
          );
          const g = vec3Dot(vec3Sub(midB.xMid, midA.xMid), midA.nMid);
          let activeLimitRowIdx: number | undefined;
          if (activeBound === 'UPPER') {
            const rRow = makeSignedPlaneDistRow(
              bodyA.instanceId,
              midA.nMid,
              bodyA.p,
              midA.xMid,
              bodyB.instanceId,
              midB.xMid,
              midB.rMid,
              clearance,
              Lc
            );
            activeLimitRowIdx = residuals.length;
            residuals.push(rRow.res);
            rowBodyJac.push(rRow.terms);
          } else if (activeBound === 'LOWER') {
            const rRow = makeSignedPlaneDistRow(
              bodyA.instanceId,
              midA.nMid,
              bodyA.p,
              midA.xMid,
              bodyB.instanceId,
              midB.xMid,
              midB.rMid,
              -clearance,
              Lc
            );
            activeLimitRowIdx = residuals.length;
            residuals.push(-rRow.res);
            rowBodyJac.push(
              rRow.terms.map((t) => ({
                instanceId: t.instanceId,
                j6: [-t.j6[0], -t.j6[1], -t.j6[2], -t.j6[3], -t.j6[4], -t.j6[5]],
              }))
            );
          }
          return {
            rowCount: residuals.length,
            residuals,
            rowBodyJac,
            isLimitMate: true,
            limitMeasure: g,
            limitMin: -clearance,
            limitMax: clearance,
            activeBound,
            activeLimitRowIdx,
          };
        }
      } else if (isPointKind(wB.kind)) {
        // Point centered in groove midplane (1 DOF)
        const distRow = makeSignedPlaneDistRow(
          bodyA.instanceId,
          midA.nMid,
          bodyA.p,
          midA.xMid,
          bodyB.instanceId,
          wB.x,
          wB.r,
          0,
          Lc
        );
        residuals.push(distRow.res);
        rowBodyJac.push(distRow.terms);
      } else {
        // Cylinder/Axis centered in groove midplane (2 DOF)
        const distRow = makeSignedPlaneDistRow(
          bodyA.instanceId,
          midA.nMid,
          bodyA.p,
          midA.xMid,
          bodyB.instanceId,
          wB.x,
          wB.r,
          0,
          Lc
        );
        residuals.push(distRow.res);
        rowBodyJac.push(distRow.terms);
        const dotRow = makeDotRow(bodyA.instanceId, midA.nMid, bodyB.instanceId, wB.n, 0);
        residuals.push(dotRow.res);
        rowBodyJac.push(dotRow.terms);
      }
      break;
    }

    case 'SYMMETRIC': {
      // 3-body symmetric constraint (C defaults to fixed world YZ plane if omitted)
      const cId = bodyC?.instanceId ?? '__world_yz__';
      const cIsReal = Boolean(bodyC);
      const xC: Vec3 = bodyC
        ? getWorldDatum(bodyC, mate.symmetryPlane?.cachedLocalDatum).x
        : [0, 0, 0];
      const nC: Vec3 = bodyC
        ? getWorldDatum(bodyC, mate.symmetryPlane?.cachedLocalDatum).n
        : [1, 0, 0];
      const uC: Vec3 = bodyC
        ? getWorldDatum(bodyC, mate.symmetryPlane?.cachedLocalDatum).u
        : [0, 1, 0];
      const vC: Vec3 = bodyC
        ? getWorldDatum(bodyC, mate.symmetryPlane?.cachedLocalDatum).v
        : [0, 0, 1];
      const invLc = 1 / Lc;

      // Row 0: midpoint of A and B lies on symmetry plane C
      const midAB: Vec3 = [
        0.5 * (wA.x[0] + wB.x[0]),
        0.5 * (wA.x[1] + wB.x[1]),
        0.5 * (wA.x[2] + wB.x[2]),
      ];
      const dMid = vec3Sub(midAB, xC);
      residuals.push(invLc * vec3Dot(dMid, nC));
      const dWA0 = vec3Scale(vec3Cross(wA.r, nC), 0.5 * invLc);
      const dWB0 = vec3Scale(vec3Cross(wB.r, nC), 0.5 * invLc);
      const row0Terms: SparseJacTerm[] = [
        { instanceId: bodyA.instanceId, j6: [0.5 * nC[0], 0.5 * nC[1], 0.5 * nC[2], dWA0[0], dWA0[1], dWA0[2]] },
        { instanceId: bodyB.instanceId, j6: [0.5 * nC[0], 0.5 * nC[1], 0.5 * nC[2], dWB0[0], dWB0[1], dWB0[2]] },
      ];
      if (cIsReal) {
        // d((midAB - xC) . nC)/dwC = nC x (midAB - pC) - Note: -dxC . nC = -dpC.nC + (rC x nC).dwC, plus dMid . dnC = (dMid x nC).dwC
        // Combined: -(rC x nC) + (dMid x nC) = ((dMid - rC) x nC) = (midAB - pC) x nC = -(nC x (midAB - pC))
        // Wait verify sign: d(nC)/dwC = wC x nC => dMid . (wC x nC) = (nC x dMid) . wC
        // And d(-xC)/dwC = -(wC x rC) => -(wC x rC) . nC = -(rC x nC) . wC = (nC x rC) . wC
        // Sum: nC x (dMid + rC) = nC x (midAB - xC + rC) = nC x (midAB - pC)!
        const dWC0 = vec3Scale(vec3Cross(nC, vec3Sub(midAB, bodyC!.p)), invLc);
        row0Terms.push({
          instanceId: cId,
          j6: [-nC[0], -nC[1], -nC[2], dWC0[0], dWC0[1], dWC0[2]],
        });
      }
      rowBodyJac.push(row0Terms);

      if (isPointKind(wA.kind) && isPointKind(wB.kind)) {
        // Rows 1 & 2: (xB - xA) . uC = 0 and (xB - xA) . vC = 0
        const diffAB = vec3Sub(wB.x, wA.x);
        for (const tC of [uC, vC]) {
          residuals.push(invLc * vec3Dot(diffAB, tC));
          const dWA = vec3Scale(vec3Cross(tC, wA.r), invLc);
          const dWB = vec3Scale(vec3Cross(wB.r, tC), invLc);
          const terms: SparseJacTerm[] = [
            { instanceId: bodyA.instanceId, j6: [-tC[0], -tC[1], -tC[2], dWA[0], dWA[1], dWA[2]] },
            { instanceId: bodyB.instanceId, j6: [tC[0], tC[1], tC[2], dWB[0], dWB[1], dWB[2]] },
          ];
          if (cIsReal) {
            const dWC = vec3Scale(vec3Cross(tC, diffAB), invLc);
            terms.push({
              instanceId: cId,
              j6: [0, 0, 0, dWC[0], dWC[1], dWC[2]],
            });
          }
          rowBodyJac.push(terms);
        }
      } else {
        // Plane-plane symmetric: mirrored normal nMir = nA - 2*(nA.nC)*nC aligns with s*nB
        const dotAC = vec3Dot(wA.n, nC);
        const nMir = vec3Sub(wA.n, vec3Scale(nC, 2 * dotAC));
        const snMir = vec3Scale(nMir, s);
        for (const eB of [wB.u, wB.v]) {
          residuals.push(vec3Dot(eB, snMir));
          // Exact derivatives of f = s * eB . (nA - 2 (nA.nC) nC)
          // Let q = eB - 2 (eB.nC) nC  => df/dnA = s * q
          const dotBC = vec3Dot(eB, nC);
          const qA = vec3Scale(vec3Sub(eB, vec3Scale(nC, 2 * dotBC)), s);
          const dWA = vec3Cross(wA.n, qA);
          const dWB = vec3Cross(eB, snMir);
          const terms: SparseJacTerm[] = [
            { instanceId: bodyA.instanceId, j6: [0, 0, 0, dWA[0], dWA[1], dWA[2]] },
            { instanceId: bodyB.instanceId, j6: [0, 0, 0, dWB[0], dWB[1], dWB[2]] },
          ];
          if (cIsReal) {
            // df/dnC = -2 s * [ dotAC * eB + dotBC * nA ]
            const qC = vec3Scale(
              vec3Add(vec3Scale(eB, dotAC), vec3Scale(wA.n, dotBC)),
              -2 * s
            );
            const dWC = vec3Cross(nC, qC);
            terms.push({
              instanceId: cId,
              j6: [0, 0, 0, dWC[0], dWC[1], dWC[2]],
            });
          }
          rowBodyJac.push(terms);
        }
      }
      break;
    }

    case 'LIMIT_DISTANCE': {
      const gMin = mate.limitMin ?? 0;
      const gMax = mate.limitMax ?? 100;
      let g = 0;
      let activeLimitRowIdx: number | undefined;

      if (isPointKind(wA.kind) && isPointKind(wB.kind)) {
        const delta = vec3Sub(wB.x, wA.x);
        const len = vec3Norm(delta);
        g = len;
        if (activeBound !== 'NONE') {
          const e: Vec3 = len > 1e-12 ? vec3Scale(delta, 1 / len) : [1, 0, 0];
          const invLc = 1 / Lc;
          const sign = activeBound === 'UPPER' ? 1 : -1;
          const boundVal = activeBound === 'UPPER' ? gMax : gMin;
          const res = sign * invLc * (len - boundVal);
          const dWA = vec3Scale(vec3Cross(e, wA.r), sign * invLc);
          const dWB = vec3Scale(vec3Cross(wB.r, e), sign * invLc);
          activeLimitRowIdx = residuals.length;
          residuals.push(res);
          rowBodyJac.push([
            { instanceId: bodyA.instanceId, j6: [-sign * e[0], -sign * e[1], -sign * e[2], dWA[0], dWA[1], dWA[2]] },
            { instanceId: bodyB.instanceId, j6: [sign * e[0], sign * e[1], sign * e[2], dWB[0], dWB[1], dWB[2]] },
          ]);
        }
      } else if (isPlanarKind(wA.kind) && isPointKind(wB.kind)) {
        g = s * vec3Dot(vec3Sub(wB.x, wA.x), wA.n);
        if (activeBound !== 'NONE') {
          const sign = activeBound === 'UPPER' ? 1 : -1;
          const boundVal = activeBound === 'UPPER' ? gMax : gMin;
          const snA = vec3Scale(wA.n, s);
          const row = makeSignedPlaneDistRow(
            bodyA.instanceId,
            snA,
            bodyA.p,
            wA.x,
            bodyB.instanceId,
            wB.x,
            wB.r,
            boundVal,
            Lc
          );
          activeLimitRowIdx = residuals.length;
          residuals.push(sign * row.res);
          rowBodyJac.push(
            row.terms.map((t) => ({
              instanceId: t.instanceId,
              j6: [
                sign * t.j6[0], sign * t.j6[1], sign * t.j6[2],
                sign * t.j6[3], sign * t.j6[4], sign * t.j6[5],
              ],
            }))
          );
        }
      } else {
        // Plane-plane limit distance: always keep 2 parallel rows + active inequality row
        addParallel2(
          residuals,
          rowBodyJac,
          bodyA.instanceId,
          wA.u,
          wA.v,
          wA.n,
          bodyB.instanceId,
          wB.n,
          s
        );
        const dirA = vec3Scale(wA.n, s);
        g = vec3Dot(vec3Sub(wB.x, wA.x), dirA);
        if (activeBound !== 'NONE') {
          const sign = activeBound === 'UPPER' ? 1 : -1;
          const boundVal = activeBound === 'UPPER' ? gMax : gMin;
          const row = makeSignedPlaneDistRow(
            bodyA.instanceId,
            dirA,
            bodyA.p,
            wA.x,
            bodyB.instanceId,
            wB.x,
            wB.r,
            boundVal,
            Lc
          );
          activeLimitRowIdx = residuals.length;
          residuals.push(sign * row.res);
          rowBodyJac.push(
            row.terms.map((t) => ({
              instanceId: t.instanceId,
              j6: [
                sign * t.j6[0], sign * t.j6[1], sign * t.j6[2],
                sign * t.j6[3], sign * t.j6[4], sign * t.j6[5],
              ],
            }))
          );
        }
      }
      return {
        rowCount: residuals.length,
        residuals,
        rowBodyJac,
        isLimitMate: true,
        limitMeasure: g,
        limitMin: gMin,
        limitMax: gMax,
        activeBound,
        activeLimitRowIdx,
      };
    }

    case 'LIMIT_ANGLE': {
      const gMin = ((mate.limitMin ?? 0) * Math.PI) / 180;
      const gMax = ((mate.limitMax ?? 90) * Math.PI) / 180;
      // Reference hinge axis k (orthogonal to nA): use uA so derivative wrt rotation around uA is exact
      const k = wA.u;
      const c = vec3Dot(wA.n, wB.n);
      const sn = vec3Dot(vec3Cross(wA.n, wB.n), k);
      const g = Math.atan2(sn, c);
      let activeLimitRowIdx: number | undefined;

      if (activeBound !== 'NONE') {
        const sign = activeBound === 'UPPER' ? 1 : -1;
        const boundVal = activeBound === 'UPPER' ? gMax : gMin;
        const res = sign * (g - boundVal);
        // d(atan2(sn, c)) = (c * d(sn) - sn * d(c)) / (sn^2 + c^2)
        const denom = Math.max(sn * sn + c * c, 1e-12);
        const invDenom = sign / denom;
        const crossNBK = vec3Cross(wB.n, k);
        const crossKNA = vec3Cross(k, wA.n);
        const crossNANB = vec3Cross(wA.n, wB.n);
        // d(sn)/dwA = (nA x (nB x k)) + (k x (nA x nB))
        const dSnA = vec3Add(vec3Cross(wA.n, crossNBK), vec3Cross(k, crossNANB));
        // d(sn)/dwB = (nB x (k x nA))
        const dSnB = vec3Cross(wB.n, crossKNA);
        // d(c)/dwA = nA x nB, d(c)/dwB = nB x nA
        const dCA = crossNANB;
        const dCB = vec3Scale(crossNANB, -1);

        const dWA: Vec3 = [
          (c * dSnA[0] - sn * dCA[0]) * invDenom,
          (c * dSnA[1] - sn * dCA[1]) * invDenom,
          (c * dSnA[2] - sn * dCA[2]) * invDenom,
        ];
        const dWB: Vec3 = [
          (c * dSnB[0] - sn * dCB[0]) * invDenom,
          (c * dSnB[1] - sn * dCB[1]) * invDenom,
          (c * dSnB[2] - sn * dCB[2]) * invDenom,
        ];

        activeLimitRowIdx = residuals.length;
        residuals.push(res);
        rowBodyJac.push([
          { instanceId: bodyA.instanceId, j6: [0, 0, 0, dWA[0], dWA[1], dWA[2]] },
          { instanceId: bodyB.instanceId, j6: [0, 0, 0, dWB[0], dWB[1], dWB[2]] },
        ]);
      }

      return {
        rowCount: residuals.length,
        residuals,
        rowBodyJac,
        isLimitMate: true,
        limitMeasure: g,
        limitMin: gMin,
        limitMax: gMax,
        activeBound,
        activeLimitRowIdx,
      };
    }

    case 'GEAR': {
      const ratio = mate.gearRatio ?? 1;
      const sRev = mate.isFlipped ? 1 : -1;
      const ref = mate.mechanicalRef ?? initializeMechanicalMateRef(mate, bodyA, bodyB);
      const bA = canonicalPerpBasis(wA.n);
      const bB = canonicalPerpBasis(wB.n);

      const rawA = Math.atan2(vec3Dot(wA.u, bA.e2), vec3Dot(wA.u, bA.e1));
      const rawB = Math.atan2(vec3Dot(wB.u, bB.e2), vec3Dot(wB.u, bB.e1));

      const prevA = phaseState?.[`${mate.id}:A`] ?? ref.unwrappedAngleA ?? ref.angleA0;
      const prevB = phaseState?.[`${mate.id}:B`] ?? ref.unwrappedAngleB ?? ref.angleB0;

      const thetaA = prevA + wrapToPi(rawA - prevA);
      const thetaB = prevB + wrapToPi(rawB - prevB);

      // (thetaA - thetaA0) - sRev * ratio * (thetaB - thetaB0) = 0
      const res = (thetaA - ref.angleA0) - sRev * ratio * (thetaB - ref.angleB0);
      const kB = -sRev * ratio;

      residuals.push(res);
      rowBodyJac.push([
        { instanceId: bodyA.instanceId, j6: [0, 0, 0, wA.n[0], wA.n[1], wA.n[2]] },
        { instanceId: bodyB.instanceId, j6: [0, 0, 0, kB * wB.n[0], kB * wB.n[1], kB * wB.n[2]] },
      ]);

      return {
        rowCount: 1,
        residuals,
        rowBodyJac,
        updatedPhase: {
          [`${mate.id}:A`]: thetaA,
          [`${mate.id}:B`]: thetaB,
        },
      };
    }

    case 'SCREW': {
      const pitch = mate.screwPitch ?? 2.0;
      const sHand = mate.isFlipped ? -1 : 1;
      const ref = mate.mechanicalRef ?? initializeMechanicalMateRef(mate, bodyA, bodyB);
      const invLc = 1 / Lc;

      // 4-DOF Concentric
      const d = vec3Sub(wB.x, wA.x);
      residuals.push(invLc * vec3Dot(d, wA.u));
      {
        const dWA = vec3Scale(vec3Cross(wA.u, vec3Sub(wB.x, bodyA.p)), invLc);
        const dWB = vec3Scale(vec3Cross(wB.r, wA.u), invLc);
        rowBodyJac.push([
          { instanceId: bodyA.instanceId, j6: [-wA.u[0], -wA.u[1], -wA.u[2], dWA[0], dWA[1], dWA[2]] },
          { instanceId: bodyB.instanceId, j6: [wA.u[0], wA.u[1], wA.u[2], dWB[0], dWB[1], dWB[2]] },
        ]);
      }
      residuals.push(invLc * vec3Dot(d, wA.v));
      {
        const dWA = vec3Scale(vec3Cross(wA.v, vec3Sub(wB.x, bodyA.p)), invLc);
        const dWB = vec3Scale(vec3Cross(wB.r, wA.v), invLc);
        rowBodyJac.push([
          { instanceId: bodyA.instanceId, j6: [-wA.v[0], -wA.v[1], -wA.v[2], dWA[0], dWA[1], dWA[2]] },
          { instanceId: bodyB.instanceId, j6: [wA.v[0], wA.v[1], wA.v[2], dWB[0], dWB[1], dWB[2]] },
        ]);
      }
      addParallel2(
        residuals,
        rowBodyJac,
        bodyA.instanceId,
        wA.u,
        wA.v,
        wA.n,
        bodyB.instanceId,
        wB.n,
        s
      );

      // 5th helical row with continuous Phase Unwrapping
      const rawRel = Math.atan2(vec3Dot(wB.u, wA.v), vec3Dot(wB.u, wA.u));
      const prevRel = phaseState?.[`${mate.id}:rel`] ?? ref.unwrappedRelAngle ?? 0;
      const thetaRel = prevRel + wrapToPi(rawRel - prevRel);
      const leadPerRad = (sHand * pitch) / (2 * Math.PI);
      const theta0 = ref.unwrappedRelAngle ?? 0;
      const axial = vec3Dot(d, wA.n);
      const res = invLc * (axial - ref.axialDist0 - leadPerRad * (thetaRel - theta0));

      const dWAAxial = vec3Scale(vec3Cross(wA.n, vec3Sub(wB.x, bodyA.p)), invLc);
      const dWBAxial = vec3Scale(vec3Cross(wB.r, wA.n), invLc);
      const kAng = leadPerRad * invLc;
      // d(thetaRel)/dwA = -nA, d(thetaRel)/dwB = +nA (since aligned axes)
      const dWA: Vec3 = [
        dWAAxial[0] + kAng * wA.n[0],
        dWAAxial[1] + kAng * wA.n[1],
        dWAAxial[2] + kAng * wA.n[2],
      ];
      const dWB: Vec3 = [
        dWBAxial[0] - kAng * wA.n[0],
        dWBAxial[1] - kAng * wA.n[1],
        dWBAxial[2] - kAng * wA.n[2],
      ];
      residuals.push(res);
      rowBodyJac.push([
        { instanceId: bodyA.instanceId, j6: [-wA.n[0], -wA.n[1], -wA.n[2], dWA[0], dWA[1], dWA[2]] },
        { instanceId: bodyB.instanceId, j6: [wA.n[0], wA.n[1], wA.n[2], dWB[0], dWB[1], dWB[2]] },
      ]);

      return {
        rowCount: residuals.length,
        residuals,
        rowBodyJac,
        updatedPhase: {
          [`${mate.id}:rel`]: thetaRel,
        },
      };
    }

    default:
      break;
  }

  return {
    rowCount: residuals.length,
    residuals,
    rowBodyJac,
  };
}
