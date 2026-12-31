/**
 * 8 大標準結合 (Standard Mates) 雙重無因次化殘差與解析雅可比建構器
 * File: FreeWebCad/src/workers/assembly/mateResiduals.ts
 *
 * 完整支援：
 * COINCIDENT, CONCENTRIC, PARALLEL, PERPENDICULAR, TANGENT, DISTANCE, ANGLE, LOCK
 * 切空間未知數：xi_i = [delta_p_tilde_i, delta_omega_i] in R^6, delta_p_i = L_c * delta_p_tilde_i
 */

import type { AssemblyDatumEntity, AssemblyMate } from '../../types/assembly';
import {
  buildBasisFromUnitDir,
  expSO3,
  leftJacobianInverseSO3,
  logSO3,
  mat3Mul,
  mat3MulTransposeVec,
  mat3MulVec,
  mat3Transpose,
  quatToMat3,
  rotationAligningVectors,
  toVec3,
  vec3Cross,
  vec3Dot,
  vec3Norm,
  vec3Normalize,
  vec3Scale,
  vec3Sub,
  type Mat3,
  type Vec3,
} from './so3Math';

export interface BodyPoseState {
  instanceId: string;
  p: Vec3;
  R: Mat3;
  isFixed: boolean;
  /** -1 if fixed; 0..numFree-1 otherwise */
  freeIndex: number;
}

export interface MateEvalResult {
  /** Number of scalar residual rows */
  rowCount: number;
  residuals: number[];
  /** Each entry is [d_pA(3), d_wA(3), d_pB(3), d_wB(3)] in dimensionless space */
  jacobianRows: number[][];
}

function getAlignmentSign(mate: AssemblyMate): number {
  if (mate.alignment === 'ANTI_ALIGNED') return -1;
  if (mate.alignment === 'ALIGNED') return 1;
  return mate.isFlipped ? -1 : 1;
}

function resolveLocalDatum(datum?: AssemblyDatumEntity): {
  p: Vec3;
  n: Vec3;
  u: Vec3;
  v: Vec3;
  radius: number;
  kind: AssemblyDatumEntity['kind'];
} {
  if (!datum) {
    return {
      p: [0, 0, 0],
      n: [0, 1, 0],
      u: [1, 0, 0],
      v: [0, 0, -1],
      radius: 0,
      kind: 'PLANE',
    };
  }
  const p = toVec3(datum.origin);
  const rawN = datum.direction ? toVec3(datum.direction) : ([0, 1, 0] as Vec3);
  const basis =
    datum.uDir && datum.vDir
      ? {
          n: vec3Normalize(rawN),
          u: vec3Normalize(toVec3(datum.uDir)),
          v: vec3Normalize(toVec3(datum.vDir)),
        }
      : buildBasisFromUnitDir(rawN);
  return {
    p,
    n: basis.n,
    u: basis.u,
    v: basis.v,
    radius: datum.radius ?? 0,
    kind: datum.kind,
  };
}

function isPlanarKind(k: AssemblyDatumEntity['kind']): boolean {
  return k === 'PLANE' || k === 'DATUM_PLANE';
}

function isLinearAxisKind(k: AssemblyDatumEntity['kind']): boolean {
  return k === 'LINE' || k === 'DATUM_AXIS' || k === 'CYLINDER' || k === 'CONE' || k === 'CIRCLE';
}

function isPointKind(k: AssemblyDatumEntity['kind']): boolean {
  return k === 'VERTEX' || k === 'DATUM_POINT' || k === 'SPHERE';
}

function makeRow(): number[] {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
}

/**
 * 方向點積約束：h = aDir . bDir = 0
 * 其中 aDir 為剛體 A 上的向量，bDir 為剛體 B 上的向量
 */
function addDotZeroRow(
  residuals: number[],
  jacobianRows: number[][],
  aDir: Vec3,
  bDir: Vec3,
  target = 0
): void {
  residuals.push(vec3Dot(aDir, bDir) - target);
  const dWA = vec3Cross(aDir, bDir);
  const dWB = vec3Cross(bDir, aDir);
  const row = makeRow();
  row[3] = dWA[0];
  row[4] = dWA[1];
  row[5] = dWA[2];
  row[9] = dWB[0];
  row[10] = dWB[1];
  row[11] = dWB[2];
  jacobianRows.push(row);
}

/**
 * 雙方向平行約束 (2 DOF)：u_A . (s n_B) = 0, v_A . (s n_B) = 0
 * 當 c = n_A . (s n_B) < 0.2 時啟用立體投影 (2 tan(theta/2)) 並保留完整商法則導數；
 * 當 c <= -0.95 (180° 反極區) 時改用平滑非零排斥殘差與連續極限雅可比，徹底消除 90° 零梯度停滯與 180° 偽根。
 */
function addParallel2Rows(
  residuals: number[],
  jacobianRows: number[][],
  uA: Vec3,
  vA: Vec3,
  nA: Vec3,
  nB: Vec3,
  s: number
): void {
  const snB: Vec3 = [nB[0] * s, nB[1] * s, nB[2] * s];
  const c = vec3Dot(nA, snB);

  if (c >= 0.2) {
    addDotZeroRow(residuals, jacobianRows, uA, snB);
    addDotZeroRow(residuals, jacobianRows, vA, snB);
    return;
  }

  // 反極區保護 (c <= -0.95)：避免 1 + c -> 0 發散與 c = -1 時 u.snB = v.snB = 0 的 180° 偽根
  if (c <= -0.95) {
    const uDot = vec3Dot(uA, snB);
    const vDot = vec3Dot(vA, snB);
    const sLen = Math.hypot(uDot, vDot);
    const dirU = sLen > 1e-6 ? uDot / sLen : 1;
    const dirV = sLen > 1e-6 ? vDot / sLen : 0;
    // 在 c = -0.95 處連續銜接 2*sqrt(1-0.95^2)/0.05 ≈ 12.49，並隨 c -> -1 單調遞增
    const targetNorm = 12.5 + 10 * (-0.95 - c);
    const gScale = 40; // 2 / (1 + (-0.95)) 之連續極限斜率

    residuals.push(targetNorm * dirU);
    const rowU = makeRow();
    // d(r_u)/dwA = -gScale * vA, d(r_u)/dwB = +gScale * vA
    rowU[3] = -gScale * vA[0];
    rowU[4] = -gScale * vA[1];
    rowU[5] = -gScale * vA[2];
    rowU[9] = gScale * vA[0];
    rowU[10] = gScale * vA[1];
    rowU[11] = gScale * vA[2];
    jacobianRows.push(rowU);

    residuals.push(targetNorm * dirV);
    const rowV = makeRow();
    // d(r_v)/dwA = +gScale * uA, d(r_v)/dwB = -gScale * uA
    rowV[3] = gScale * uA[0];
    rowV[4] = gScale * uA[1];
    rowV[5] = gScale * uA[2];
    rowV[9] = -gScale * uA[0];
    rowV[10] = -gScale * uA[1];
    rowV[11] = -gScale * uA[2];
    jacobianRows.push(rowV);
    return;
  }

  // 立體投影區域 (-0.95 < c < 0.2)：denom = 1 + c > 0.05，完整保留商法則導數
  const denom = 1 + c;
  const dC_wA = vec3Cross(nA, snB);
  const dC_wB = vec3Cross(snB, nA);

  for (const eA of [uA, vA]) {
    const num = vec3Dot(eA, snB);
    const val = (2 * num) / denom;
    residuals.push(val);

    const dNum_wA = vec3Cross(eA, snB);
    const dNum_wB = vec3Cross(snB, eA);
    const invD = 2 / denom;
    const dScale = val / denom;

    const row = makeRow();
    row[3] = invD * dNum_wA[0] - dScale * dC_wA[0];
    row[4] = invD * dNum_wA[1] - dScale * dC_wA[1];
    row[5] = invD * dNum_wA[2] - dScale * dC_wA[2];
    row[9] = invD * dNum_wB[0] - dScale * dC_wB[0];
    row[10] = invD * dNum_wB[1] - dScale * dC_wB[1];
    row[11] = invD * dNum_wB[2] - dScale * dC_wB[2];
    jacobianRows.push(row);
  }
}

/**
 * 有號平面投影距離約束 (1 DOF)：g = (1/L_c) * ((x_B - x_A) . e_A - d)
 * 其中 e_A 為附著在 A 上之單位向量 (n_A / u_A / v_A)，r_A = x_A - p_A
 */
function addSignedPlaneDistRow(
  residuals: number[],
  jacobianRows: number[][],
  eA: Vec3,
  pA: Vec3,
  xA: Vec3,
  xB: Vec3,
  rB: Vec3,
  d: number,
  Lc: number
): void {
  const invLc = 1 / Lc;
  const xB_minus_xA = vec3Sub(xB, xA);
  const g = invLc * (vec3Dot(xB_minus_xA, eA) - d);
  residuals.push(g);

  // 注意：使用不變量 r_A . e_A = const 消除誤差：
  // d/dwA ((xB - pA - rA).eA) = eA x (xB - pA)
  const dWA = vec3Scale(vec3Cross(eA, vec3Sub(xB, pA)), invLc);
  const dWB = vec3Scale(vec3Cross(rB, eA), invLc);

  const row = makeRow();
  row[0] = -eA[0];
  row[1] = -eA[1];
  row[2] = -eA[2];
  row[3] = dWA[0];
  row[4] = dWA[1];
  row[5] = dWA[2];
  row[6] = eA[0];
  row[7] = eA[1];
  row[8] = eA[2];
  row[9] = dWB[0];
  row[10] = dWB[1];
  row[11] = dWB[2];
  jacobianRows.push(row);
}

/**
 * 點-點 3D 重合 (3 DOF)：r = (1/L_c) * (x_B - x_A)
 */
function addPointCoincident3Rows(
  residuals: number[],
  jacobianRows: number[][],
  xA: Vec3,
  rA: Vec3,
  xB: Vec3,
  rB: Vec3,
  Lc: number
): void {
  const invLc = 1 / Lc;
  const diff = vec3Sub(xB, xA);
  for (let axis = 0; axis < 3; axis++) {
    residuals.push(diff[axis] * invLc);
    const row = makeRow();
    // d(xB - xA)/dp = [-e_axis, +e_axis] (times Lc / Lc = 1)
    row[axis] = -1;
    row[6 + axis] = 1;
    // dx/dw = -[r]_x -> d(-xA)/dwA = +[rA]_x, d(xB)/dwB = -[rB]_x
    const e: Vec3 = [0, 0, 0];
    e[axis] = 1;
    const dWA = vec3Scale(vec3Cross(e, rA), invLc);
    const dWB = vec3Scale(vec3Cross(rB, e), invLc);
    row[3] = dWA[0];
    row[4] = dWA[1];
    row[5] = dWA[2];
    row[9] = dWB[0];
    row[10] = dWB[1];
    row[11] = dWB[2];
    jacobianRows.push(row);
  }
}

/**
 * 建立結合前預旋浮動件（優先旋 B；若 B 固定而 A 浮動則旋 A），
 * 防止方向結合落入 180° 反向偽根或垂直結合落入 nA x nB = 0 奇異點。
 */
export function preAlignMateHemisphere(
  bodyA: BodyPoseState,
  bodyB: BodyPoseState,
  mate: AssemblyMate,
  alignedBodyIds?: Set<string>
): void {
  const canRotateB = !bodyB.isFixed && !(alignedBodyIds?.has(bodyB.instanceId) ?? false);
  const canRotateA = !bodyA.isFixed && !(alignedBodyIds?.has(bodyA.instanceId) ?? false);
  if (!canRotateB && !canRotateA) return;

  const dA = resolveLocalDatum(mate.entity1.cachedLocalDatum);
  const dB = resolveLocalDatum(mate.entity2.cachedLocalDatum);
  if (isPointKind(dA.kind) || isPointKind(dB.kind)) return;

  const planarPlanar = isPlanarKind(dA.kind) && isPlanarKind(dB.kind);
  const axisAxis = isLinearAxisKind(dA.kind) && isLinearAxisKind(dB.kind);
  const planarAxis =
    (isPlanarKind(dA.kind) && isLinearAxisKind(dB.kind)) ||
    (isLinearAxisKind(dA.kind) && isPlanarKind(dB.kind));

  const s = getAlignmentSign(mate);
  let orientationMode: 'PARALLEL' | 'PERPENDICULAR' | 'ANGLE' | 'NONE' = 'NONE';
  let parallelSign = s;

  switch (mate.type) {
    case 'COINCIDENT':
    case 'PARALLEL':
      if (planarPlanar || axisAxis) orientationMode = 'PARALLEL';
      else if (planarAxis) orientationMode = 'PERPENDICULAR';
      break;
    case 'CONCENTRIC':
      if (!(dA.kind === 'SPHERE' && dB.kind === 'SPHERE')) orientationMode = 'PARALLEL';
      break;
    case 'PERPENDICULAR':
      if (planarAxis) orientationMode = 'PARALLEL';
      else if (planarPlanar || axisAxis) orientationMode = 'PERPENDICULAR';
      break;
    case 'DISTANCE':
      orientationMode = 'PARALLEL';
      break;
    case 'TANGENT':
      if (dA.kind === 'CYLINDER' && dB.kind === 'CYLINDER') orientationMode = 'PARALLEL';
      else if (
        (isPlanarKind(dA.kind) && dB.kind === 'CYLINDER') ||
        (dA.kind === 'CYLINDER' && isPlanarKind(dB.kind))
      ) {
        orientationMode = 'PERPENDICULAR';
      }
      break;
    case 'ANGLE': {
      const alphaRad = ((mate.value ?? 0) * Math.PI) / 180;
      if (Math.abs(Math.sin(alphaRad)) < 1e-2) {
        orientationMode = 'PARALLEL';
        parallelSign = Math.cos(alphaRad) >= 0 ? s : -s;
      } else {
        orientationMode = 'ANGLE';
      }
      break;
    }
    default:
      break;
  }

  if (orientationMode === 'NONE') return;

  const nA = mat3MulVec(bodyA.R, dA.n);
  const nB = mat3MulVec(bodyB.R, dB.n);
  const rotateB = canRotateB;

  if (orientationMode === 'PARALLEL') {
    if (rotateB) {
      const targetDir = vec3Scale(nA, parallelSign);
      if (vec3Dot(nB, targetDir) < 0.25) {
        const rotFix = rotationAligningVectors(nB, targetDir);
        bodyB.R = mat3Mul(rotFix, bodyB.R);
        alignedBodyIds?.add(bodyB.instanceId);
      }
    } else {
      const targetDir = vec3Scale(nB, parallelSign);
      if (vec3Dot(nA, targetDir) < 0.25) {
        const rotFix = rotationAligningVectors(nA, targetDir);
        bodyA.R = mat3Mul(rotFix, bodyA.R);
        alignedBodyIds?.add(bodyA.instanceId);
      }
    }
    return;
  }

  // PERPENDICULAR 或一般 ANGLE：避開 |nA . nB| ≈ 1 的 nA x nB = 0 奇異點
  const absDot = Math.abs(vec3Dot(nA, nB));
  const singularThreshold = orientationMode === 'PERPENDICULAR' ? 0.95 : 0.99;
  if (absDot > singularThreshold) {
    if (rotateB) {
      const orthoTarget = mat3MulVec(bodyA.R, dA.u);
      const rotFix = rotationAligningVectors(nB, orthoTarget);
      bodyB.R = mat3Mul(rotFix, bodyB.R);
      alignedBodyIds?.add(bodyB.instanceId);
    } else {
      const orthoTarget = mat3MulVec(bodyB.R, dB.u);
      const rotFix = rotationAligningVectors(nA, orthoTarget);
      bodyA.R = mat3Mul(rotFix, bodyA.R);
      alignedBodyIds?.add(bodyA.instanceId);
    }
  }
}

/**
 * 計算單一標準結合之無因次殘差與解析雅可比列 (相對於 [delta_p_tilde_A, delta_w_A, delta_p_tilde_B, delta_w_B])
 */
export function evaluateMateResidualAndJacobian(
  mate: AssemblyMate,
  bodyA: BodyPoseState,
  bodyB: BodyPoseState,
  characteristicLength: number
): MateEvalResult {
  const Lc = Math.max(characteristicLength, 100);
  const residuals: number[] = [];
  const jacobianRows: number[][] = [];

  const dA = resolveLocalDatum(mate.entity1.cachedLocalDatum);
  const dB = resolveLocalDatum(mate.entity2.cachedLocalDatum);

  const rA = mat3MulVec(bodyA.R, dA.p);
  const xA = [bodyA.p[0] + rA[0], bodyA.p[1] + rA[1], bodyA.p[2] + rA[2]] as Vec3;
  const nA = mat3MulVec(bodyA.R, dA.n);
  const uA = mat3MulVec(bodyA.R, dA.u);
  const vA = mat3MulVec(bodyA.R, dA.v);

  const rB = mat3MulVec(bodyB.R, dB.p);
  const xB = [bodyB.p[0] + rB[0], bodyB.p[1] + rB[1], bodyB.p[2] + rB[2]] as Vec3;
  const nB = mat3MulVec(bodyB.R, dB.n);
  const vB = mat3MulVec(bodyB.R, dB.v);

  const s = getAlignmentSign(mate);

  switch (mate.type) {
    case 'COINCIDENT': {
      if (isPointKind(dA.kind) && isPointKind(dB.kind)) {
        addPointCoincident3Rows(residuals, jacobianRows, xA, rA, xB, rB, Lc);
      } else if (isPlanarKind(dA.kind) && isPlanarKind(dB.kind)) {
        addSignedPlaneDistRow(residuals, jacobianRows, nA, bodyA.p, xA, xB, rB, 0, Lc);
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, s);
      } else if (isPlanarKind(dA.kind) && isPointKind(dB.kind)) {
        addSignedPlaneDistRow(residuals, jacobianRows, nA, bodyA.p, xA, xB, rB, 0, Lc);
      } else if (isPointKind(dA.kind) && isPlanarKind(dB.kind)) {
        addSignedPlaneDistRow(residuals, jacobianRows, nB, bodyB.p, xB, xA, rA, 0, Lc);
        // Swap A/B columns for last row
        const row = jacobianRows[jacobianRows.length - 1];
        for (let i = 0; i < 6; i++) {
          const tmp = row[i];
          row[i] = row[i + 6];
          row[i + 6] = tmp;
        }
      } else if (isPlanarKind(dA.kind) && isLinearAxisKind(dB.kind)) {
        addSignedPlaneDistRow(residuals, jacobianRows, nA, bodyA.p, xA, xB, rB, 0, Lc);
        addDotZeroRow(residuals, jacobianRows, nA, nB, 0);
      } else if (isLinearAxisKind(dA.kind) && isPlanarKind(dB.kind)) {
        addSignedPlaneDistRow(residuals, jacobianRows, nB, bodyB.p, xB, xA, rA, 0, Lc);
        const row = jacobianRows[jacobianRows.length - 1];
        for (let i = 0; i < 6; i++) {
          const tmp = row[i];
          row[i] = row[i + 6];
          row[i + 6] = tmp;
        }
        addDotZeroRow(residuals, jacobianRows, nA, nB, 0);
      } else if (isLinearAxisKind(dA.kind) && isPointKind(dB.kind)) {
        addSignedPlaneDistRow(residuals, jacobianRows, uA, bodyA.p, xA, xB, rB, 0, Lc);
        addSignedPlaneDistRow(residuals, jacobianRows, vA, bodyA.p, xA, xB, rB, 0, Lc);
      } else if (isPointKind(dA.kind) && isLinearAxisKind(dB.kind)) {
        addSignedPlaneDistRow(residuals, jacobianRows, mat3MulVec(bodyB.R, dB.u), bodyB.p, xB, xA, rA, 0, Lc);
        let row = jacobianRows[jacobianRows.length - 1];
        for (let i = 0; i < 6; i++) {
          const tmp = row[i];
          row[i] = row[i + 6];
          row[i + 6] = tmp;
        }
        addSignedPlaneDistRow(residuals, jacobianRows, vB, bodyB.p, xB, xA, rA, 0, Lc);
        row = jacobianRows[jacobianRows.length - 1];
        for (let i = 0; i < 6; i++) {
          const tmp = row[i];
          row[i] = row[i + 6];
          row[i + 6] = tmp;
        }
      } else {
        // Axis-Axis coincident (4 DOF)
        addSignedPlaneDistRow(residuals, jacobianRows, uA, bodyA.p, xA, xB, rB, 0, Lc);
        addSignedPlaneDistRow(residuals, jacobianRows, vA, bodyA.p, xA, xB, rB, 0, Lc);
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, s);
      }
      break;
    }

    case 'CONCENTRIC': {
      if (dA.kind === 'SPHERE' && dB.kind === 'SPHERE') {
        addPointCoincident3Rows(residuals, jacobianRows, xA, rA, xB, rB, Lc);
      } else {
        addSignedPlaneDistRow(residuals, jacobianRows, uA, bodyA.p, xA, xB, rB, 0, Lc);
        addSignedPlaneDistRow(residuals, jacobianRows, vA, bodyA.p, xA, xB, rB, 0, Lc);
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, s);
        if (mate.lockRotation) {
          addDotZeroRow(residuals, jacobianRows, uA, vB, 0);
        }
      }
      break;
    }

    case 'PARALLEL': {
      if (isPlanarKind(dA.kind) && isLinearAxisKind(dB.kind)) {
        addDotZeroRow(residuals, jacobianRows, nA, nB, 0);
      } else if (isLinearAxisKind(dA.kind) && isPlanarKind(dB.kind)) {
        addDotZeroRow(residuals, jacobianRows, nA, nB, 0);
      } else {
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, s);
      }
      break;
    }

    case 'PERPENDICULAR': {
      if (isPlanarKind(dA.kind) && isLinearAxisKind(dB.kind)) {
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, s);
      } else if (isLinearAxisKind(dA.kind) && isPlanarKind(dB.kind)) {
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, s);
      } else {
        addDotZeroRow(residuals, jacobianRows, nA, nB, 0);
      }
      break;
    }

    case 'TANGENT': {
      const sTan = s;
      if (isPlanarKind(dA.kind) && dB.kind === 'CYLINDER') {
        addDotZeroRow(residuals, jacobianRows, nA, nB, 0);
        addSignedPlaneDistRow(residuals, jacobianRows, nA, bodyA.p, xA, xB, rB, sTan * dB.radius, Lc);
      } else if (dA.kind === 'CYLINDER' && isPlanarKind(dB.kind)) {
        addDotZeroRow(residuals, jacobianRows, nA, nB, 0);
        addSignedPlaneDistRow(residuals, jacobianRows, nB, bodyB.p, xB, xA, rA, sTan * dA.radius, Lc);
        const row = jacobianRows[jacobianRows.length - 1];
        for (let i = 0; i < 6; i++) {
          const tmp = row[i];
          row[i] = row[i + 6];
          row[i + 6] = tmp;
        }
      } else if (isPlanarKind(dA.kind) && dB.kind === 'SPHERE') {
        addSignedPlaneDistRow(residuals, jacobianRows, nA, bodyA.p, xA, xB, rB, sTan * dB.radius, Lc);
      } else {
        // Cylinder-Cylinder parallel axes (3 DOF)
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, s);
        const rTgt = s > 0 ? dA.radius + dB.radius : Math.abs(dA.radius - dB.radius);
        if (rTgt < 1e-4) {
          addSignedPlaneDistRow(residuals, jacobianRows, uA, bodyA.p, xA, xB, rB, 0, Lc);
          addSignedPlaneDistRow(residuals, jacobianRows, vA, bodyA.p, xA, xB, rB, 0, Lc);
        } else {
          const delta = vec3Sub(xB, xA);
          const proj = vec3Dot(delta, nA);
          const deltaPerp = vec3Sub(delta, vec3Scale(nA, proj));
          const dist = vec3Norm(deltaPerp);
          const e = dist > 1e-12 ? vec3Scale(deltaPerp, 1 / dist) : uA;
          const invLc = 1 / Lc;
          residuals.push(invLc * (dist - rTgt));

          // d(dist)/dpB = e, d(dist)/dpA = -e
          // d(dist)/dwA = -(rA x e) - (delta . nA) * (nA x e)
          // d(dist)/dwB = rB x e
          const dWA = vec3Scale(
            vec3Sub(
              vec3Scale(vec3Cross(rA, e), -1),
              vec3Scale(vec3Cross(nA, e), proj)
            ),
            invLc
          );
          const dWB = vec3Scale(vec3Cross(rB, e), invLc);
          const row = makeRow();
          row[0] = -e[0];
          row[1] = -e[1];
          row[2] = -e[2];
          row[3] = dWA[0];
          row[4] = dWA[1];
          row[5] = dWA[2];
          row[6] = e[0];
          row[7] = e[1];
          row[8] = e[2];
          row[9] = dWB[0];
          row[10] = dWB[1];
          row[11] = dWB[2];
          jacobianRows.push(row);
        }
      }
      break;
    }

    case 'DISTANCE': {
      const distVal = mate.value ?? 0;
      if (isPointKind(dA.kind) && isPointKind(dB.kind)) {
        if (Math.abs(distVal) < 1e-5) {
          addPointCoincident3Rows(residuals, jacobianRows, xA, rA, xB, rB, Lc);
        } else {
          const delta = vec3Sub(xB, xA);
          const len = vec3Norm(delta);
          const e: Vec3 = len > 1e-12 ? vec3Scale(delta, 1 / len) : [1, 0, 0];
          const invLc = 1 / Lc;
          residuals.push(invLc * (len - Math.abs(distVal)));
          const dWA = vec3Scale(vec3Cross(e, rA), invLc);
          const dWB = vec3Scale(vec3Cross(rB, e), invLc);
          const row = makeRow();
          row[0] = -e[0];
          row[1] = -e[1];
          row[2] = -e[2];
          row[3] = dWA[0];
          row[4] = dWA[1];
          row[5] = dWA[2];
          row[6] = e[0];
          row[7] = e[1];
          row[8] = e[2];
          row[9] = dWB[0];
          row[10] = dWB[1];
          row[11] = dWB[2];
          jacobianRows.push(row);
        }
      } else if (isPlanarKind(dA.kind) && isPointKind(dB.kind)) {
        addSignedPlaneDistRow(residuals, jacobianRows, nA, bodyA.p, xA, xB, rB, s * distVal, Lc);
      } else {
        // Plane-Plane distance (3 DOF)
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, s);
        addSignedPlaneDistRow(residuals, jacobianRows, nA, bodyA.p, xA, xB, rB, distVal, Lc);
      }
      break;
    }

    case 'ANGLE': {
      const alphaDeg = mate.value ?? 0;
      const alphaRad = (alphaDeg * Math.PI) / 180;
      if (Math.abs(Math.sin(alphaRad)) < 1e-2) {
        // 0 deg / 180 deg singularity guard -> switch to 2-DOF Parallel
        const cosSign = Math.cos(alphaRad) >= 0 ? s : -s;
        addParallel2Rows(residuals, jacobianRows, uA, vA, nA, nB, cosSign);
      } else {
        const snB = vec3Scale(nB, s);
        addDotZeroRow(residuals, jacobianRows, nA, snB, Math.cos(alphaRad));
      }
      break;
    }

    case 'LOCK': {
      const tRel: Vec3 = mate.lockedRelPos ? toVec3(mate.lockedRelPos) : [0, 0, 0];
      const RRel: Mat3 = mate.lockedRelRot ? quatToMat3(mate.lockedRelRot) : ([1, 0, 0, 0, 1, 0, 0, 0, 1] as Mat3);
      const invLc = 1 / Lc;
      const dp = vec3Sub(bodyB.p, bodyA.p);
      const rTransLocal = vec3Sub(mat3MulTransposeVec(bodyA.R, dp), tRel);

      // Translational 3 rows: r_t = (1/Lc) * (R_A^T * (p_B - p_A) - t_rel)
      const RAT = mat3Transpose(bodyA.R);
      const dpCross = vec3Scale(dp, 1);
      for (let i = 0; i < 3; i++) {
        residuals.push(rTransLocal[i] * invLc);
        const row = makeRow();
        // e_i^T R_A^T = row i of R_A^T = column i of R_A
        const raCol: Vec3 = [RAT[i * 3], RAT[i * 3 + 1], RAT[i * 3 + 2]];
        row[0] = -raCol[0];
        row[1] = -raCol[1];
        row[2] = -raCol[2];
        row[6] = raCol[0];
        row[7] = raCol[1];
        row[8] = raCol[2];
        // d(R_A^T dp)/dwA = R_A^T * (dp x _) -> row i = (raCol x dp)
        const dWA = vec3Scale(vec3Cross(raCol, dpCross), invLc);
        row[3] = dWA[0];
        row[4] = dWA[1];
        row[5] = dWA[2];
        jacobianRows.push(row);
      }

      // Rotational 3 rows: r_r = log(R_err), where R_err = R_A * R_rel * R_B^T -> I
      // Under left perturbation R_A <- exp(wA) R_A, R_B <- exp(wB) R_B:
      // R_err' = exp(wA) R_err exp(-wB) => d(log R_err) = J_l^-1(w) * (wA - R_err wB)
      const targetRB = mat3Mul(bodyA.R, RRel);
      const RErr = mat3Mul(targetRB, mat3Transpose(bodyB.R));
      const wErr = logSO3(RErr);
      const JlInv = leftJacobianInverseSO3(wErr);

      for (let i = 0; i < 3; i++) {
        residuals.push(wErr[i]);
        const jRow: Vec3 = [JlInv[i * 3], JlInv[i * 3 + 1], JlInv[i * 3 + 2]];
        const jRotB = vec3Scale(mat3MulTransposeVec(RErr, jRow), -1);
        const row = makeRow();
        row[3] = jRow[0];
        row[4] = jRow[1];
        row[5] = jRow[2];
        row[9] = jRotB[0];
        row[10] = jRotB[1];
        row[11] = jRotB[2];
        jacobianRows.push(row);
      }
      break;
    }
  }

  return {
    rowCount: residuals.length,
    residuals,
    jacobianRows,
  };
}

/**
 * 將左微擾步長 xi = [dpTilde, dw] 回縮至 R^3 x SO(3)
 */
export function applyPoseStep(body: BodyPoseState, dpTilde: Vec3, dw: Vec3, Lc: number): void {
  body.p = [
    body.p[0] + dpTilde[0] * Lc,
    body.p[1] + dpTilde[1] * Lc,
    body.p[2] + dpTilde[2] * Lc,
  ];
  const dR = expSO3(dw[0], dw[1], dw[2]);
  body.R = mat3Mul(dR, body.R);
}
