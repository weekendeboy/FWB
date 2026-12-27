/**
 * 純 TypeScript Float64 SO(3) 李群/李代數與稠密線性代數工具
 * File: FreeWebCad/src/workers/assembly/so3Math.ts
 *
 * 零 WASM、零外部依賴，專為 Assembly Solver Worker 6-DOF 求解與 SVD/QR 診斷設計。
 */

import type { Matrix4x4, Quaternion, Vector3D } from '../../types/math';

export type Vec3 = [number, number, number];
/** Row-Major 3x3 matrix (length 9) */
export type Mat3 = [
  number, number, number,
  number, number, number,
  number, number, number,
];

export function vec3Add(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function vec3Sub(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function vec3Scale(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function vec3Dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function vec3Cross(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function vec3Norm(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function vec3Normalize(a: Vec3): Vec3 {
  const len = Math.hypot(a[0], a[1], a[2]);
  if (len < 1e-15) return [0, 1, 0];
  const inv = 1 / len;
  return [a[0] * inv, a[1] * inv, a[2] * inv];
}

export function toVec3(v: Vector3D): Vec3 {
  return [v.x, v.y, v.z];
}

export function fromVec3(v: Vec3): Vector3D {
  return { x: v[0], y: v[1], z: v[2] };
}

export function mat3Identity(): Mat3 {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

export function mat3Mul(a: Mat3, b: Mat3): Mat3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  ];
}

export function mat3Transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

export function mat3MulVec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function mat3MulTransposeVec(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
    m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
    m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
  ];
}

/**
 * Rodrigues 指數映射 exp([w]_x) in SO(3)
 */
export function expSO3(wx: number, wy: number, wz: number): Mat3 {
  const thetaSq = wx * wx + wy * wy + wz * wz;
  const theta = Math.sqrt(thetaSq);

  let A: number;
  let B: number;
  if (theta < 1e-7) {
    A = 1 - thetaSq / 6 + (thetaSq * thetaSq) / 120;
    B = 0.5 - thetaSq / 24 + (thetaSq * thetaSq) / 720;
  } else {
    A = Math.sin(theta) / theta;
    B = (1 - Math.cos(theta)) / thetaSq;
  }

  const xx = wx * wx;
  const yy = wy * wy;
  const zz = wz * wz;
  const xy = wx * wy;
  const xz = wx * wz;
  const yz = wy * wz;

  return [
    1 - B * (yy + zz), B * xy - A * wz, B * xz + A * wy,
    B * xy + A * wz, 1 - B * (xx + zz), B * yz - A * wx,
    B * xz - A * wy, B * yz + A * wx, 1 - B * (xx + yy),
  ];
}

/**
 * SO(3) 對數映射 log(R) -> w in R^3 (支援接近 0 與接近 pi 之穩定展開)
 */
export function logSO3(R: Mat3): Vec3 {
  const tr = R[0] + R[4] + R[8];
  const cosTheta = Math.max(-1, Math.min(1, 0.5 * (tr - 1)));
  const theta = Math.acos(cosTheta);

  if (theta < 1e-7) {
    return [
      0.5 * (R[7] - R[5]),
      0.5 * (R[2] - R[6]),
      0.5 * (R[3] - R[1]),
    ];
  }

  if (Math.PI - theta < 1e-4) {
    const q = mat3ToQuat(R);
    const sign = q.w < 0 ? -1 : 1;
    const vx = q.x * sign;
    const vy = q.y * sign;
    const vz = q.z * sign;
    const vLen = Math.hypot(vx, vy, vz);
    if (vLen < 1e-12) return [0, 0, 0];
    const s = theta / vLen;
    return [vx * s, vy * s, vz * s];
  }

  const s = theta / (2 * Math.sin(theta));
  return [
    (R[7] - R[5]) * s,
    (R[2] - R[6]) * s,
    (R[3] - R[1]) * s,
  ];
}

/**
 * 左微擾李代數逆雅可比近似 J_l^-1(w) 用於 log(R_err) 之精確導數：
 * J_l^-1(w) = I - 0.5 [w]_x + (1/theta^2 - (1+cos theta)/(2 theta sin theta)) [w]_x^2
 */
export function leftJacobianInverseSO3(w: Vec3): Mat3 {
  const theta = vec3Norm(w);
  const wx = w[0];
  const wy = w[1];
  const wz = w[2];
  const xx = wx * wx;
  const yy = wy * wy;
  const zz = wz * wz;
  const xy = wx * wy;
  const xz = wx * wz;
  const yz = wy * wz;

  let beta: number;
  if (theta < 1e-4) {
    beta = 1 / 12 + (theta * theta) / 720;
  } else {
    beta = 1 / (theta * theta) - (1 + Math.cos(theta)) / (2 * theta * Math.sin(theta));
  }

  return [
    1 - beta * (yy + zz), 0.5 * wz + beta * xy, -0.5 * wy + beta * xz,
    -0.5 * wz + beta * xy, 1 - beta * (xx + zz), 0.5 * wx + beta * yz,
    0.5 * wy + beta * xz, -0.5 * wx + beta * yz, 1 - beta * (xx + yy),
  ];
}

export function quatToMat3(q: Quaternion): Mat3 {
  const len = Math.hypot(q.x, q.y, q.z, q.w) || 1;
  const x = q.x / len;
  const y = q.y / len;
  const z = q.z / len;
  const w = q.w / len;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;

  return [
    1 - (yy + zz), xy - wz, xz + wy,
    xy + wz, 1 - (xx + zz), yz - wx,
    xz - wy, yz + wx, 1 - (xx + yy),
  ];
}

export function mat3ToQuat(m: Mat3): Quaternion {
  const m00 = m[0];
  const m01 = m[1];
  const m02 = m[2];
  const m10 = m[3];
  const m11 = m[4];
  const m12 = m[5];
  const m20 = m[6];
  const m21 = m[7];
  const m22 = m[8];

  const trace = m00 + m11 + m22;
  let x = 0;
  let y = 0;
  let z = 0;
  let w = 1;

  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1.0);
    w = 0.25 / s;
    x = (m21 - m12) * s;
    y = (m02 - m20) * s;
    z = (m10 - m01) * s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m00 - m11 - m22);
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = 2.0 * Math.sqrt(1.0 + m11 - m00 - m22);
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = 2.0 * Math.sqrt(1.0 + m22 - m00 - m11);
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }

  const len = Math.hypot(x, y, z, w) || 1;
  return { x: x / len, y: y / len, z: z / len, w: w / len };
}

export function poseToMatrix4x4(p: Vec3, R: Mat3): Matrix4x4 {
  // Column-major
  return [
    R[0], R[3], R[6], 0,
    R[1], R[4], R[7], 0,
    R[2], R[5], R[8], 0,
    p[0], p[1], p[2], 1,
  ];
}

export function buildBasisFromUnitDir(dir: Vec3): { u: Vec3; v: Vec3; n: Vec3 } {
  const n = vec3Normalize(dir);
  const ref: Vec3 = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = vec3Normalize(vec3Cross(ref, n));
  const v = vec3Cross(n, u);
  return { u, v, n };
}

/**
 * 旋轉矩陣使單位向量 from 對齊單位向量 to (最小弧長四元數/矩陣)
 */
export function rotationAligningVectors(from: Vec3, to: Vec3): Mat3 {
  const a = vec3Normalize(from);
  const b = vec3Normalize(to);
  const c = vec3Dot(a, b);
  if (c > 1 - 1e-12) return mat3Identity();
  if (c < -1 + 1e-12) {
    const ref: Vec3 = Math.abs(a[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const axis = vec3Normalize(vec3Cross(a, ref));
    return expSO3(axis[0] * Math.PI, axis[1] * Math.PI, axis[2] * Math.PI);
  }
  const v = vec3Cross(a, b);
  const vLen = vec3Norm(v);
  const angle = Math.atan2(vLen, c);
  const scale = angle / vLen;
  return expSO3(v[0] * scale, v[1] * scale, v[2] * scale);
}

/**
 * 對稱正定矩陣 Cholesky 分解求解 A x = b (row-major n*n)
 */
export function solveCholesky(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = A[i * n + j];
      for (let k = 0; k < j; k++) {
        sum -= L[i * n + k] * L[j * n + k];
      }
      if (i === j) {
        if (sum <= 1e-15 || !Number.isFinite(sum)) {
          return null;
        }
        L[i * n + j] = Math.sqrt(sum);
      } else {
        L[i * n + j] = sum / L[j * n + j];
      }
    }
  }

  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) {
      sum -= L[i * n + k] * y[k];
    }
    y[i] = sum / L[i * n + i];
  }

  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = y[i];
    for (let k = i + 1; k < n; k++) {
      sum -= L[k * n + i] * x[k];
    }
    x[i] = sum / L[i * n + i];
  }
  return x;
}

/**
 * 高斯列主元消去法回退求解 A x = b
 */
export function solveGaussianElimination(
  A: Float64Array,
  b: Float64Array,
  n: number
): Float64Array | null {
  const M = new Float64Array(A);
  const rhs = new Float64Array(b);

  for (let k = 0; k < n; k++) {
    let maxRow = k;
    let maxVal = Math.abs(M[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(M[i * n + k]);
      if (v > maxVal) {
        maxVal = v;
        maxRow = i;
      }
    }
    if (maxVal < 1e-15 || !Number.isFinite(maxVal)) {
      return null;
    }
    if (maxRow !== k) {
      for (let j = k; j < n; j++) {
        const tmp = M[k * n + j];
        M[k * n + j] = M[maxRow * n + j];
        M[maxRow * n + j] = tmp;
      }
      const tr = rhs[k];
      rhs[k] = rhs[maxRow];
      rhs[maxRow] = tr;
    }

    const pivot = M[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = M[i * n + k] / pivot;
      M[i * n + k] = 0;
      for (let j = k + 1; j < n; j++) {
        M[i * n + j] -= f * M[k * n + j];
      }
      rhs[i] -= f * rhs[k];
    }
  }

  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let sum = rhs[i];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i * n + j] * x[j];
    }
    x[i] = sum / M[i * n + i];
  }
  return x;
}

export function solveSymmetricWithFallback(
  A: Float64Array,
  b: Float64Array,
  n: number
): Float64Array | null {
  return solveCholesky(A, b, n) ?? solveGaussianElimination(A, b, n);
}

export interface FullSVDResult {
  /** m x m column-major or row-major? Row-major m x m */
  U: Float64Array;
  /** length = min(m, n), descending */
  S: Float64Array;
  /** Row-major n x n (V, NOT V^T) */
  V: Float64Array;
  m: number;
  n: number;
}

/**
 * 單邊 Jacobi 完整 SVD：A (m x n, row-major) = U (m x m) * diag(S) * V^T (n x n)
 * 穩定度高、零依賴，適用於 m, n <= 120 之 RCR 連通分量診斷。
 */
export function computeFullSVD(A: Float64Array, m: number, n: number): FullSVDResult {
  if (m === 0 || n === 0) {
    return {
      U: new Float64Array(m * m),
      S: new Float64Array(0),
      V: new Float64Array(n * n),
      m,
      n,
    };
  }

  // 若 m < n，對 A^T (n x m) 分解再交換 U 與 V，確保內核永遠處理高矩陣 (rows >= cols)
  if (m < n) {
    const AT = new Float64Array(n * m);
    for (let i = 0; i < m; i++) {
      for (let j = 0; j < n; j++) {
        AT[j * m + i] = A[i * n + j];
      }
    }
    const res = computeFullSVD(AT, n, m);
    return {
      U: res.V,
      S: res.S,
      V: res.U,
      m,
      n,
    };
  }

  // 高矩陣 m >= n: 對 W = A 做單邊 Jacobi 欄正交化，同步累乘 V
  const W = new Float64Array(A);
  const V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    V[i * n + i] = 1;
  }

  const maxSweeps = 50;
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let converged = true;
    for (let p = 0; p < n - 1; p++) {
      for (let q = p + 1; q < n; q++) {
        let alpha = 0;
        let beta = 0;
        let gamma = 0;
        for (let i = 0; i < m; i++) {
          const wp = W[i * n + p];
          const wq = W[i * n + q];
          alpha += wp * wp;
          beta += wq * wq;
          gamma += wp * wq;
        }
        if (Math.abs(gamma) <= 1e-14 * Math.sqrt(alpha * beta)) {
          continue;
        }
        converged = false;
        const zeta = (beta - alpha) / (2 * gamma);
        const t = (zeta >= 0 ? 1 : -1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = c * t;

        for (let i = 0; i < m; i++) {
          const wp = W[i * n + p];
          const wq = W[i * n + q];
          W[i * n + p] = c * wp - s * wq;
          W[i * n + q] = s * wp + c * wq;
        }
        for (let i = 0; i < n; i++) {
          const vp = V[i * n + p];
          const vq = V[i * n + q];
          V[i * n + p] = c * vp - s * vq;
          V[i * n + q] = s * vp + c * vq;
        }
      }
    }
    if (converged) break;
  }

  const norms = new Float64Array(n);
  const order = Array.from({ length: n }, (_, i) => i);
  for (let j = 0; j < n; j++) {
    let sum = 0;
    for (let i = 0; i < m; i++) {
      const v = W[i * n + j];
      sum += v * v;
    }
    norms[j] = Math.sqrt(sum);
  }
  order.sort((a, b) => norms[b] - norms[a]);

  const S = new Float64Array(n);
  const U = new Float64Array(m * m);
  const VSorted = new Float64Array(n * n);

  for (let j = 0; j < n; j++) {
    const src = order[j];
    const sigma = norms[src];
    S[j] = sigma;
    for (let i = 0; i < n; i++) {
      VSorted[i * n + j] = V[i * n + src];
    }
    if (sigma > 1e-14) {
      const inv = 1 / sigma;
      for (let i = 0; i < m; i++) {
        U[i * m + j] = W[i * n + src] * inv;
      }
    }
  }

  // 以修正 Gram-Schmidt 補齊 U 剩餘 m - n 個正交基底向量 (供左零空間 U_0 診斷)
  let filled = 0;
  for (let j = 0; j < n; j++) {
    if (S[j] > 1e-14) filled++;
  }
  for (let col = 0; col < m && filled < m; col++) {
    const vec = new Float64Array(m);
    if (filled < n && S[filled] <= 1e-14) {
      // Fall through to pick basis vector e_col
    }
    vec[col] = 1;
    for (let prev = 0; prev < filled; prev++) {
      let dot = 0;
      for (let i = 0; i < m; i++) {
        dot += vec[i] * U[i * m + prev];
      }
      for (let i = 0; i < m; i++) {
        vec[i] -= dot * U[i * m + prev];
      }
    }
    let normSq = 0;
    for (let i = 0; i < m; i++) {
      normSq += vec[i] * vec[i];
    }
    const norm = Math.sqrt(normSq);
    if (norm > 1e-8) {
      const inv = 1 / norm;
      for (let i = 0; i < m; i++) {
        U[i * m + filled] = vec[i] * inv;
      }
      filled++;
    }
  }

  return { U, S, V: VSorted, m, n };
}

/**
 * Householder 列主元 QR 分解於 AT (rows x cols)，回傳欄置換索引 pivot[]
 * 末尾 cols - rank 欄即為可容忍之相容冗餘約束。
 */
export function columnPivotedQR(
  AT: Float64Array,
  rows: number,
  cols: number,
  rankTol = 1e-6
): { pivot: number[]; rank: number } {
  const M = new Float64Array(AT);
  const pivot = Array.from({ length: cols }, (_, i) => i);
  const limit = Math.min(rows, cols);

  let maxNorm = 0;
  for (let j = 0; j < cols; j++) {
    let s = 0;
    for (let i = 0; i < rows; i++) {
      const v = M[i * cols + j];
      s += v * v;
    }
    const nrm = Math.sqrt(s);
    if (nrm > maxNorm) maxNorm = nrm;
  }

  let rank = 0;
  for (let k = 0; k < limit; k++) {
    let bestCol = k;
    let bestNormSq = -1;
    for (let j = k; j < cols; j++) {
      let s = 0;
      for (let i = k; i < rows; i++) {
        const v = M[i * cols + j];
        s += v * v;
      }
      if (s > bestNormSq) {
        bestNormSq = s;
        bestCol = j;
      }
    }

    const bestNorm = Math.sqrt(Math.max(0, bestNormSq));
    if (bestNorm <= rankTol * Math.max(maxNorm, 1e-12)) {
      break;
    }
    rank++;

    if (bestCol !== k) {
      for (let i = 0; i < rows; i++) {
        const tmp = M[i * cols + k];
        M[i * cols + k] = M[i * cols + bestCol];
        M[i * cols + bestCol] = tmp;
      }
      const tp = pivot[k];
      pivot[k] = pivot[bestCol];
      pivot[bestCol] = tp;
    }

    // Householder reflection on column k from row k..rows-1
    const vLen = rows - k;
    const v = new Float64Array(vLen);
    let normXSq = 0;
    for (let i = 0; i < vLen; i++) {
      const val = M[(k + i) * cols + k];
      v[i] = val;
      normXSq += val * val;
    }
    const normX = Math.sqrt(normXSq);
    if (normX < 1e-15) continue;
    v[0] += v[0] >= 0 ? normX : -normX;
    let vNormSq = 0;
    for (let i = 0; i < vLen; i++) vNormSq += v[i] * v[i];
    if (vNormSq < 1e-30) continue;

    for (let j = k; j < cols; j++) {
      let dot = 0;
      for (let i = 0; i < vLen; i++) {
        dot += v[i] * M[(k + i) * cols + j];
      }
      const scale = (2 * dot) / vNormSq;
      for (let i = 0; i < vLen; i++) {
        M[(k + i) * cols + j] -= scale * v[i];
      }
    }
  }

  return { pivot, rank };
}

/**
 * 計算對稱半正定正規矩陣 (J^T J) 之數值條件數 cond = sigma_max / sigma_min
 */
export function computeConditionNumberFromJTJ(JTJ: Float64Array, n: number): number {
  if (n === 0) return 1;
  const svd = computeFullSVD(JTJ, n, n);
  const sMax = svd.S[0] ?? 0;
  const sMin = svd.S[svd.S.length - 1] ?? 0;
  if (sMin <= 1e-15) return Infinity;
  return sMax / sMin;
}
