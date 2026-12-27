/**
 * 純 TypeScript Float64 右手 Y-up 剛體數學工具
 * File: FreeWebCad/src/utils/assemblyMath.ts
 *
 * Matrix4x4 一律採用 Column-Major (與 Three.js Matrix4.elements 完全一致)。
 */

import type { BoundingBox3D, Matrix4x4, Placement, Quaternion, Vector3D } from '../types/math';

export const IDENTITY_QUATERNION: Quaternion = { x: 0, y: 0, z: 0, w: 1 };

export const IDENTITY_PLACEMENT: Placement = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

export const IDENTITY_MATRIX4X4: Matrix4x4 = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

export function cloneMatrix4x4(m: Matrix4x4): Matrix4x4 {
  return [
    m[0], m[1], m[2], m[3],
    m[4], m[5], m[6], m[7],
    m[8], m[9], m[10], m[11],
    m[12], m[13], m[14], m[15],
  ];
}

export function clonePlacement(p: Placement): Placement {
  return {
    position: { x: p.position.x, y: p.position.y, z: p.position.z },
    rotation: { x: p.rotation.x, y: p.rotation.y, z: p.rotation.z, w: p.rotation.w },
  };
}

export function normalizeVector3(v: Vector3D): Vector3D {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-15) {
    return { x: 0, y: 1, z: 0 };
  }
  const inv = 1 / len;
  return { x: v.x * inv, y: v.y * inv, z: v.z * inv };
}

export function normalizeQuaternion(q: Quaternion): Quaternion {
  const len = Math.hypot(q.x, q.y, q.z, q.w);
  if (len < 1e-15) {
    return { x: 0, y: 0, z: 0, w: 1 };
  }
  const inv = 1 / len;
  return {
    x: q.x * inv,
    y: q.y * inv,
    z: q.z * inv,
    w: q.w * inv,
  };
}

export function placementToMatrix4x4(p: Placement): Matrix4x4 {
  const q = normalizeQuaternion(p.rotation);
  const { x, y, z, w } = q;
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
    1 - (yy + zz), xy + wz, xz - wy, 0,
    xy - wz, 1 - (xx + zz), yz + wx, 0,
    xz + wy, yz - wx, 1 - (xx + yy), 0,
    p.position.x, p.position.y, p.position.z, 1,
  ];
}

export function matrix4x4ToPlacement(m: Matrix4x4): Placement {
  const m00 = m[0];
  const m10 = m[1];
  const m20 = m[2];
  const m01 = m[4];
  const m11 = m[5];
  const m21 = m[6];
  const m02 = m[8];
  const m12 = m[9];
  const m22 = m[10];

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

  return {
    position: { x: m[12], y: m[13], z: m[14] },
    rotation: normalizeQuaternion({ x, y, z, w }),
  };
}

/**
 * Column-Major 4x4 矩陣相乘：C = A * B
 */
export function multiplyMatrix4x4(a: Matrix4x4, b: Matrix4x4): Matrix4x4 {
  const out = new Array<number>(16) as Matrix4x4;
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

/**
 * 剛體正交矩陣快速反矩陣 (det(R) = +1)
 */
export function invertRigidMatrix4x4(m: Matrix4x4): Matrix4x4 {
  const r00 = m[0];
  const r10 = m[1];
  const r20 = m[2];
  const r01 = m[4];
  const r11 = m[5];
  const r21 = m[6];
  const r02 = m[8];
  const r12 = m[9];
  const r22 = m[10];
  const tx = m[12];
  const ty = m[13];
  const tz = m[14];

  return [
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    -(r00 * tx + r10 * ty + r20 * tz),
    -(r01 * tx + r11 * ty + r21 * tz),
    -(r02 * tx + r12 * ty + r22 * tz),
    1,
  ];
}

export function transformPointByMatrix(p: Vector3D, m: Matrix4x4): Vector3D {
  return {
    x: m[0] * p.x + m[4] * p.y + m[8] * p.z + m[12],
    y: m[1] * p.x + m[5] * p.y + m[9] * p.z + m[13],
    z: m[2] * p.x + m[6] * p.y + m[10] * p.z + m[14],
  };
}

export function transformDirectionByMatrix(d: Vector3D, m: Matrix4x4): Vector3D {
  return normalizeVector3({
    x: m[0] * d.x + m[4] * d.y + m[8] * d.z,
    y: m[1] * d.x + m[5] * d.y + m[9] * d.z,
    z: m[2] * d.x + m[6] * d.y + m[10] * d.z,
  });
}

/**
 * 由單位法向量/軸向量建構穩定右手正交基底 (u, v, n)，滿足 u x v = n
 */
export function buildOrthonormalBasis(normal: Vector3D): {
  u: Vector3D;
  v: Vector3D;
  n: Vector3D;
} {
  const n = normalizeVector3(normal);
  const ref = Math.abs(n.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  // u = normalize(ref x n)
  const ux = ref.y * n.z - ref.z * n.y;
  const uy = ref.z * n.x - ref.x * n.z;
  const uz = ref.x * n.y - ref.y * n.x;
  const u = normalizeVector3({ x: ux, y: uy, z: uz });
  // v = n x u (確保 u x v = n)
  const v: Vector3D = {
    x: n.y * u.z - n.z * u.y,
    y: n.z * u.x - n.x * u.z,
    z: n.x * u.y - n.y * u.x,
  };
  return { u, v, n };
}

export function computeTransformedBoundingBox(
  localBox: BoundingBox3D,
  m: Matrix4x4
): BoundingBox3D {
  const xs = [localBox.min.x, localBox.max.x];
  const ys = [localBox.min.y, localBox.max.y];
  const zs = [localBox.min.z, localBox.max.z];

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const pt = transformPointByMatrix({ x, y, z }, m);
        if (pt.x < minX) minX = pt.x;
        if (pt.y < minY) minY = pt.y;
        if (pt.z < minZ) minZ = pt.z;
        if (pt.x > maxX) maxX = pt.x;
        if (pt.y > maxY) maxY = pt.y;
        if (pt.z > maxZ) maxZ = pt.z;
      }
    }
  }

  return {
    min: { x: minX, y: minY, z: minZ },
    max: { x: maxX, y: maxY, z: maxZ },
  };
}

/**
 * 計算兩剛體姿態之最大差異 (位置歐氏距離 mm + 旋轉角度弧度等效值)
 */
export function maxPoseDifferenceMm(a: Placement, b: Placement): number {
  const dp = Math.hypot(
    a.position.x - b.position.x,
    a.position.y - b.position.y,
    a.position.z - b.position.z
  );
  const qa = normalizeQuaternion(a.rotation);
  const qb = normalizeQuaternion(b.rotation);
  const dot = Math.min(1, Math.abs(qa.x * qb.x + qa.y * qb.y + qa.z * qb.z + qa.w * qb.w));
  const angleRad = 2 * Math.acos(dot);
  return Math.max(dp, angleRad);
}
