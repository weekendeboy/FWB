/**
 * Binary STL 匯出驗證與實體存在性止損檢查（純 TS，無執行期 OCCT / React 依賴）
 * File: FreeWebCad/src/workers/cad/io/stlValidation.ts
 *
 * 對應計畫 6A.3 / S1-SL3 與 Sprint 6A 任務 S6A-3（製造級水密驗證）：
 * 1. 嚴格由實際 Float32 位元組讀回並驗證 `byteLength === 84 + 50 * N`、`N > 0`、零 NaN/Infinity；
 * 2. 任意單一三角形於 Float32 量化後面積退化即攔截；
 * 3. 精確 Float32 頂點鍵（不可跨薄壁焊接）分殼與流形水密檢查：
 *    `openEdgeCount === 0`、`nonManifoldEdgeCount === 0`、`sameDirectionEdgeCount === 0`、`pinchVertexCount === 0`；
 * 4. 逐片法向點積驗證（`minNormalDot > 0.999`）與分殼有號體積（外殼正體積、內腔負體積且總淨體積 > 0）；
 * 5. AABB + 精確非相鄰三角形穿透檢測（`selfIntersectingPairCount` 與碰撞座標）；
 * 6. 回傳結構化缺陷清單與保持向後相容介面。
 */

import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';

export const BINARY_STL_HEADER_BYTES = 84;
export const BINARY_STL_FACET_BYTES = 50;
export const DEFAULT_MIN_NORMAL_DOT_THRESHOLD = 0.999;

export type StlDefectKind =
  | 'EMPTY_BUFFER'
  | 'INVALID_HEADER_SIZE'
  | 'ZERO_TRIANGLES'
  | 'BYTE_LENGTH_MISMATCH'
  | 'NON_FINITE_VALUE'
  | 'DEGENERATE_TRIANGLE'
  | 'OPEN_EDGE'
  | 'NON_MANIFOLD_EDGE'
  | 'SAME_DIRECTION_EDGE'
  | 'PINCH_VERTEX'
  | 'NORMAL_MISMATCH'
  | 'INVALID_SHELL_VOLUME'
  | 'INVALID_NET_VOLUME'
  | 'SELF_INTERSECTING_TRIANGLES';

export interface StlPoint3D {
  x: number;
  y: number;
  z: number;
}

export interface StlValidationDefect {
  kind: StlDefectKind;
  /** 所屬連通殼層索引（全域或跨殼缺陷為 null） */
  shellIndex: number | null;
  count: number;
  /** 代表性缺陷座標（如退化面重心、pinch vertex 或碰撞座標） */
  position?: StlPoint3D;
  /** 若為邊缺陷，記錄邊的兩端點座標 */
  edgePositions?: [StlPoint3D, StlPoint3D];
  /** 若為三角形穿透缺陷，記錄碰撞座標清單（最多保留 64 筆） */
  intersectionPoints?: StlPoint3D[];
  message: string;
}

export interface BinaryStlValidationResult {
  valid: boolean;
  triangleCount: number;
  byteLength: number;
  signedVolumeMm3: number;
  degenerateTriangleCount: number;
  nonFiniteValueCount: number;
  shellCount: number;
  shellVolumesMm3: number[];
  openEdgeCount: number;
  nonManifoldEdgeCount: number;
  sameDirectionEdgeCount: number;
  pinchVertexCount: number;
  normalMismatchCount: number;
  minNormalDot: number;
  selfIntersectingPairCount: number;
  intersectionPoints: StlPoint3D[];
  defects: StlValidationDefect[];
  reason?: string;
}

export interface BinaryStlValidationOptions {
  /** 是否要求封閉實體有號體積大於 minVolumeMm3（預設 true） */
  requirePositiveVolume?: boolean;
  /** 最小合法體積閾值 (mm³)，預設 1e-9 */
  minVolumeMm3?: number;
  /** 任意單一三角形於 Float32 量化後面積退化即拒絕（預設 true） */
  requireNoDegenerateTriangles?: boolean;
  /** 是否檢查流形水密拓撲（開放邊、非流形邊、同向邊、pinch vertex）（預設 true） */
  requireWatertightManifold?: boolean;
  /** 儲存法向與繞序法向點積最小門檻（預設 0.999，需嚴格大於此值） */
  minNormalDotThreshold?: number;
  /** 是否檢查非相鄰三角形穿透（預設 true） */
  checkSelfIntersection?: boolean;
  /** 是否允許負體積內腔殼層（須被正體積外殼包圍且總淨體積 > minVolumeMm3，預設 true） */
  allowInternalCavities?: boolean;
  /** Float32 頂點鍵量化容差（預設 0 = 精確 Float32 位元比對，不可設大公差掩蓋裂縫） */
  vertexQuantizeEps?: number;
}

function normalizeFloat(v: number, eps: number): number {
  if (eps > 0) {
    const q = Math.round(v / eps) * eps;
    return q === 0 ? 0 : q;
  }
  return v === 0 ? 0 : v;
}

function makeEarlyFailureResult(
  triangleCount: number,
  byteLength: number,
  defect: StlValidationDefect,
  extra?: Partial<BinaryStlValidationResult>
): BinaryStlValidationResult {
  return {
    valid: false,
    triangleCount,
    byteLength,
    signedVolumeMm3: 0,
    degenerateTriangleCount: 0,
    nonFiniteValueCount: 0,
    shellCount: 0,
    shellVolumesMm3: [],
    openEdgeCount: 0,
    nonManifoldEdgeCount: 0,
    sameDirectionEdgeCount: 0,
    pinchVertexCount: 0,
    normalMismatchCount: 0,
    minNormalDot: 0,
    selfIntersectingPairCount: 0,
    intersectionPoints: [],
    defects: [defect],
    reason: defect.message,
    ...extra,
  };
}

// ============================================================================
// 幾何與空間相交純函數（無外部依賴）
// ============================================================================

const PLANE_EPS = 1e-7;
const BARY_EDGE_EPS = 1e-7;
const COPLANAR_SIN_EPS = 1e-6;
const COPLANAR_DIST_EPS = 1e-5;
const MAX_STORED_INTERSECTION_POINTS = 64;

function pointInTriangle3D(
  px: number,
  py: number,
  pz: number,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  unx: number,
  uny: number,
  unz: number
): boolean {
  // Edge 0: A -> B
  const e0x = bx - ax;
  const e0y = by - ay;
  const e0z = bz - az;
  const l0 = Math.hypot(e0x, e0y, e0z);
  if (l0 <= 1e-12) return false;
  const p0x = px - ax;
  const p0y = py - ay;
  const p0z = pz - az;
  const c0x = e0y * p0z - e0z * p0y;
  const c0y = e0z * p0x - e0x * p0z;
  const c0z = e0x * p0y - e0y * p0x;
  if ((c0x * unx + c0y * uny + c0z * unz) / l0 < -BARY_EDGE_EPS) return false;

  // Edge 1: B -> C
  const e1x = cx - bx;
  const e1y = cy - by;
  const e1z = cz - bz;
  const l1 = Math.hypot(e1x, e1y, e1z);
  if (l1 <= 1e-12) return false;
  const p1x = px - bx;
  const p1y = py - by;
  const p1z = pz - bz;
  const c1x = e1y * p1z - e1z * p1y;
  const c1y = e1z * p1x - e1x * p1z;
  const c1z = e1x * p1y - e1y * p1x;
  if ((c1x * unx + c1y * uny + c1z * unz) / l1 < -BARY_EDGE_EPS) return false;

  // Edge 2: C -> A
  const e2x = ax - cx;
  const e2y = ay - cy;
  const e2z = az - cz;
  const l2 = Math.hypot(e2x, e2y, e2z);
  if (l2 <= 1e-12) return false;
  const p2x = px - cx;
  const p2y = py - cy;
  const p2z = pz - cz;
  const c2x = e2y * p2z - e2z * p2y;
  const c2y = e2z * p2x - e2x * p2z;
  const c2z = e2x * p2y - e2y * p2x;
  if ((c2x * unx + c2y * uny + c2z * unz) / l2 < -BARY_EDGE_EPS) return false;

  return true;
}

function orient2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointInTriangle2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number
): boolean {
  const s = orient2D(ax, ay, bx, by, cx, cy);
  const sign = s >= 0 ? 1 : -1;
  const l0 = Math.hypot(bx - ax, by - ay);
  const l1 = Math.hypot(cx - bx, cy - by);
  const l2 = Math.hypot(ax - cx, ay - cy);
  if (l0 <= 1e-12 || l1 <= 1e-12 || l2 <= 1e-12) return false;
  const d0 = (sign * orient2D(ax, ay, bx, by, px, py)) / l0;
  const d1 = (sign * orient2D(bx, by, cx, cy, px, py)) / l1;
  const d2 = (sign * orient2D(cx, cy, ax, ay, px, py)) / l2;
  return d0 >= -BARY_EDGE_EPS && d1 >= -BARY_EDGE_EPS && d2 >= -BARY_EDGE_EPS;
}

function segmentIntersect2D(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): number | null {
  const rX = bx - ax;
  const rY = by - ay;
  const sX = dx - cx;
  const sY = dy - cy;
  const denom = rX * sY - rY * sX;
  const rLen = Math.hypot(rX, rY);
  const sLen = Math.hypot(sX, sY);
  if (rLen <= 1e-12 || sLen <= 1e-12) return null;
  if (Math.abs(denom) <= 1e-12 * rLen * sLen) {
    return null;
  }
  const qpx = cx - ax;
  const qpy = cy - ay;
  const t = (qpx * sY - qpy * sX) / denom;
  const u = (qpx * rY - qpy * rX) / denom;
  if (t >= -1e-7 && t <= 1 + 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
    return Math.min(1, Math.max(0, t));
  }
  return null;
}

function coplanarTrianglesIntersect3D(
  a0x: number,
  a0y: number,
  a0z: number,
  a1x: number,
  a1y: number,
  a1z: number,
  a2x: number,
  a2y: number,
  a2z: number,
  b0x: number,
  b0y: number,
  b0z: number,
  b1x: number,
  b1y: number,
  b1z: number,
  b2x: number,
  b2y: number,
  b2z: number,
  nx: number,
  ny: number,
  nz: number
): StlPoint3D | null {
  const axAbs = Math.abs(nx);
  const ayAbs = Math.abs(ny);
  const azAbs = Math.abs(nz);

  let u0: number, v0: number, u1: number, v1: number, u2: number, v2: number;
  let p0: number, q0: number, p1: number, q1: number, p2: number, q2: number;

  if (axAbs >= ayAbs && axAbs >= azAbs) {
    u0 = a0y; v0 = a0z; u1 = a1y; v1 = a1z; u2 = a2y; v2 = a2z;
    p0 = b0y; q0 = b0z; p1 = b1y; q1 = b1z; p2 = b2y; q2 = b2z;
  } else if (ayAbs >= axAbs && ayAbs >= azAbs) {
    u0 = a0x; v0 = a0z; u1 = a1x; v1 = a1z; u2 = a2x; v2 = a2z;
    p0 = b0x; q0 = b0z; p1 = b1x; q1 = b1z; p2 = b2x; q2 = b2z;
  } else {
    u0 = a0x; v0 = a0y; u1 = a1x; v1 = a1y; u2 = a2x; v2 = a2y;
    p0 = b0x; q0 = b0y; p1 = b1x; q1 = b1y; p2 = b2x; q2 = b2y;
  }

  const aEdges2D: [number, number, number, number, number, number, number, number, number, number][] = [
    [u0, v0, u1, v1, a0x, a0y, a0z, a1x, a1y, a1z],
    [u1, v1, u2, v2, a1x, a1y, a1z, a2x, a2y, a2z],
    [u2, v2, u0, v0, a2x, a2y, a2z, a0x, a0y, a0z],
  ];
  const bEdges2D: [number, number, number, number][] = [
    [p0, q0, p1, q1],
    [p1, q1, p2, q2],
    [p2, q2, p0, q0],
  ];

  for (const ae of aEdges2D) {
    for (const be of bEdges2D) {
      const t = segmentIntersect2D(ae[0], ae[1], ae[2], ae[3], be[0], be[1], be[2], be[3]);
      if (t !== null) {
        return {
          x: ae[4] + t * (ae[7] - ae[4]),
          y: ae[5] + t * (ae[8] - ae[5]),
          z: ae[6] + t * (ae[9] - ae[6]),
        };
      }
    }
  }

  if (pointInTriangle2D(u0, v0, p0, q0, p1, q1, p2, q2)) return { x: a0x, y: a0y, z: a0z };
  if (pointInTriangle2D(u1, v1, p0, q0, p1, q1, p2, q2)) return { x: a1x, y: a1y, z: a1z };
  if (pointInTriangle2D(u2, v2, p0, q0, p1, q1, p2, q2)) return { x: a2x, y: a2y, z: a2z };

  if (pointInTriangle2D(p0, q0, u0, v0, u1, v1, u2, v2)) return { x: b0x, y: b0y, z: b0z };
  if (pointInTriangle2D(p1, q1, u0, v0, u1, v1, u2, v2)) return { x: b1x, y: b1y, z: b1z };
  if (pointInTriangle2D(p2, q2, u0, v0, u1, v1, u2, v2)) return { x: b2x, y: b2y, z: b2z };

  return null;
}

function testEdgeAgainstTriangle(
  px: number,
  py: number,
  pz: number,
  qx: number,
  qy: number,
  qz: number,
  dp: number,
  dq: number,
  t0x: number,
  t0y: number,
  t0z: number,
  t1x: number,
  t1y: number,
  t1z: number,
  t2x: number,
  t2y: number,
  t2z: number,
  unx: number,
  uny: number,
  unz: number
): StlPoint3D | null {
  if ((dp > PLANE_EPS && dq < -PLANE_EPS) || (dp < -PLANE_EPS && dq > PLANE_EPS)) {
    const t = dp / (dp - dq);
    const ix = px + t * (qx - px);
    const iy = py + t * (qy - py);
    const iz = pz + t * (qz - pz);
    if (pointInTriangle3D(ix, iy, iz, t0x, t0y, t0z, t1x, t1y, t1z, t2x, t2y, t2z, unx, uny, unz)) {
      return { x: ix, y: iy, z: iz };
    }
    return null;
  }
  if (Math.abs(dp) <= PLANE_EPS) {
    if (pointInTriangle3D(px, py, pz, t0x, t0y, t0z, t1x, t1y, t1z, t2x, t2y, t2z, unx, uny, unz)) {
      return { x: px, y: py, z: pz };
    }
  }
  return null;
}

function trianglesIntersect3D(
  a0x: number,
  a0y: number,
  a0z: number,
  a1x: number,
  a1y: number,
  a1z: number,
  a2x: number,
  a2y: number,
  a2z: number,
  anx: number,
  any: number,
  anz: number,
  b0x: number,
  b0y: number,
  b0z: number,
  b1x: number,
  b1y: number,
  b1z: number,
  b2x: number,
  b2y: number,
  b2z: number,
  bnx: number,
  bny: number,
  bnz: number
): StlPoint3D | null {
  // Distance of A's vertices to B's plane
  const dB = -(bnx * b0x + bny * b0y + bnz * b0z);
  const da0 = bnx * a0x + bny * a0y + bnz * a0z + dB;
  const da1 = bnx * a1x + bny * a1y + bnz * a1z + dB;
  const da2 = bnx * a2x + bny * a2y + bnz * a2z + dB;
  if (
    (da0 > PLANE_EPS && da1 > PLANE_EPS && da2 > PLANE_EPS) ||
    (da0 < -PLANE_EPS && da1 < -PLANE_EPS && da2 < -PLANE_EPS)
  ) {
    return null;
  }

  // Distance of B's vertices to A's plane
  const dA = -(anx * a0x + any * a0y + anz * a0z);
  const db0 = anx * b0x + any * b0y + anz * b0z + dA;
  const db1 = anx * b1x + any * b1y + anz * b1z + dA;
  const db2 = anx * b2x + any * b2y + anz * b2z + dA;
  if (
    (db0 > PLANE_EPS && db1 > PLANE_EPS && db2 > PLANE_EPS) ||
    (db0 < -PLANE_EPS && db1 < -PLANE_EPS && db2 < -PLANE_EPS)
  ) {
    return null;
  }

  // Coplanar check
  const cx = any * bnz - anz * bny;
  const cy = anz * bnx - anx * bnz;
  const cz = anx * bny - any * bnx;
  const sinAngle = Math.hypot(cx, cy, cz);

  if (
    sinAngle <= COPLANAR_SIN_EPS &&
    Math.abs(da0) <= COPLANAR_DIST_EPS &&
    Math.abs(da1) <= COPLANAR_DIST_EPS &&
    Math.abs(da2) <= COPLANAR_DIST_EPS
  ) {
    return coplanarTrianglesIntersect3D(
      a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z,
      b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z,
      bnx, bny, bnz
    );
  }

  // Check edges of A against B and edges of B against A
  const hits: StlPoint3D[] = [];
  const p1 = testEdgeAgainstTriangle(
    a0x, a0y, a0z, a1x, a1y, a1z, da0, da1,
    b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, bnx, bny, bnz
  );
  if (p1) hits.push(p1);
  const p2 = testEdgeAgainstTriangle(
    a1x, a1y, a1z, a2x, a2y, a2z, da1, da2,
    b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, bnx, bny, bnz
  );
  if (p2) hits.push(p2);
  const p3 = testEdgeAgainstTriangle(
    a2x, a2y, a2z, a0x, a0y, a0z, da2, da0,
    b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z, bnx, bny, bnz
  );
  if (p3) hits.push(p3);

  const p4 = testEdgeAgainstTriangle(
    b0x, b0y, b0z, b1x, b1y, b1z, db0, db1,
    a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, anx, any, anz
  );
  if (p4) hits.push(p4);
  const p5 = testEdgeAgainstTriangle(
    b1x, b1y, b1z, b2x, b2y, b2z, db1, db2,
    a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, anx, any, anz
  );
  if (p5) hits.push(p5);
  const p6 = testEdgeAgainstTriangle(
    b2x, b2y, b2z, b0x, b0y, b0z, db2, db0,
    a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z, anx, any, anz
  );
  if (p6) hits.push(p6);

  if (hits.length === 0) return null;
  if (hits.length === 1) return hits[0];
  return {
    x: 0.5 * (hits[0].x + hits[1].x),
    y: 0.5 * (hits[0].y + hits[1].y),
    z: 0.5 * (hits[0].z + hits[1].z),
  };
}

/** Möller-Trumbore ray-triangle hit test (returns distance t > 0, or -1 if miss, or -2 if near edge) */
function rayHitsTriangle(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  v0x: number,
  v0y: number,
  v0z: number,
  v1x: number,
  v1y: number,
  v1z: number,
  v2x: number,
  v2y: number,
  v2z: number
): number {
  const e1x = v1x - v0x;
  const e1y = v1y - v0y;
  const e1z = v1z - v0z;
  const e2x = v2x - v0x;
  const e2y = v2y - v0y;
  const e2z = v2z - v0z;

  const px = dy * e2z - dz * e2y;
  const py = dz * e2x - dx * e2z;
  const pz = dx * e2y - dy * e2x;

  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return -1;

  const invDet = 1 / det;
  const tx = ox - v0x;
  const ty = oy - v0y;
  const tz = oz - v0z;
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return -1;

  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return -1;

  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  if (t <= 1e-7) return -1;

  // Grazing edge/vertex indicator for robust multi-ray voting
  if (u < 1e-5 || v < 1e-5 || u + v > 1 - 1e-5) {
    return -2;
  }
  return t;
}

const PROBE_RAY_DIRS: readonly [number, number, number][] = [
  [0.6180339887, 0.5123475383, 0.5961820714],
  [0.3713906764, 0.8192319205, 0.4368291042],
  [0.7427813527, 0.2891047218, 0.6038219412],
  [0.4259182736, 0.4519283746, 0.7839201827],
  [0.8512938471, 0.4129384712, 0.3238471928],
];

/**
 * 驗證 Binary STL ArrayBuffer 的標頭完整性、實際 Float32 數值有限性、退化面、
 * 精確鄰接流形水密、分殼方向/體積、儲存法向一致性與非相鄰穿透。
 */
export function validateBinaryStlBuffer(
  buffer: ArrayBuffer,
  options?: BinaryStlValidationOptions
): BinaryStlValidationResult {
  const requirePositiveVolume = options?.requirePositiveVolume !== false;
  const minVolumeMm3 = options?.minVolumeMm3 ?? 1e-9;
  const requireNoDegenerateTriangles = options?.requireNoDegenerateTriangles !== false;
  const requireWatertightManifold = options?.requireWatertightManifold !== false;
  const minNormalDotThreshold =
    options?.minNormalDotThreshold ?? DEFAULT_MIN_NORMAL_DOT_THRESHOLD;
  const checkSelfIntersection = options?.checkSelfIntersection !== false;
  const allowInternalCavities = options?.allowInternalCavities !== false;
  const vertexQuantizeEps = options?.vertexQuantizeEps ?? 0;

  const byteLength = buffer ? buffer.byteLength : 0;

  if (!buffer || byteLength === 0) {
    return makeEarlyFailureResult(0, byteLength, {
      kind: 'EMPTY_BUFFER',
      shellIndex: null,
      count: 1,
      message: 'STL 緩衝區為空 (0 bytes)',
    });
  }

  if (byteLength < BINARY_STL_HEADER_BYTES) {
    return makeEarlyFailureResult(0, byteLength, {
      kind: 'INVALID_HEADER_SIZE',
      shellIndex: null,
      count: 1,
      message: `STL 長度不足 84-byte 標頭 (實際 ${byteLength} bytes)`,
    });
  }

  const view = new DataView(buffer);
  const triangleCount = view.getUint32(80, true);

  if (byteLength === BINARY_STL_HEADER_BYTES || triangleCount === 0) {
    return makeEarlyFailureResult(triangleCount, byteLength, {
      kind: 'ZERO_TRIANGLES',
      shellIndex: null,
      count: 1,
      message: `拒絕匯出空 STL：三角形數量為 0 (${byteLength} bytes)`,
    });
  }

  const expectedByteLength =
    BINARY_STL_HEADER_BYTES + triangleCount * BINARY_STL_FACET_BYTES;
  if (byteLength !== expectedByteLength) {
    return makeEarlyFailureResult(triangleCount, byteLength, {
      kind: 'BYTE_LENGTH_MISMATCH',
      shellIndex: null,
      count: 1,
      message: `STL 位元組長度不符：header 宣告 ${triangleCount} 個三角形，預期 ${expectedByteLength} bytes，實際 ${byteLength} bytes`,
    });
  }

  // 1. 由實際 Float32 位元組讀回並量化頂點索引
  const vertexKeyToId = new Map<string, number>();
  const vertX: number[] = [];
  const vertY: number[] = [];
  const vertZ: number[] = [];

  const triV0 = new Int32Array(triangleCount);
  const triV1 = new Int32Array(triangleCount);
  const triV2 = new Int32Array(triangleCount);
  const triDegenerate = new Uint8Array(triangleCount);

  // Float64 copies of Float32 readback values for fast downstream geometric checks
  const triCoords = new Float64Array(triangleCount * 9);
  const triUnitNormal = new Float64Array(triangleCount * 3);
  const triNormalDot = new Float64Array(triangleCount);
  const triNormalMismatch = new Uint8Array(triangleCount);

  const getOrCreateVertexId = (rawX: number, rawY: number, rawZ: number): number => {
    const x = normalizeFloat(rawX, vertexQuantizeEps);
    const y = normalizeFloat(rawY, vertexQuantizeEps);
    const z = normalizeFloat(rawZ, vertexQuantizeEps);
    const key = `${x},${y},${z}`;
    const existing = vertexKeyToId.get(key);
    if (existing !== undefined) return existing;
    const id = vertX.length;
    vertexKeyToId.set(key, id);
    vertX.push(x);
    vertY.push(y);
    vertZ.push(z);
    return id;
  };

  let signedVolumeMm3 = 0;
  let degenerateTriangleCount = 0;
  let nonFiniteValueCount = 0;
  let firstNonFinitePos: StlPoint3D | undefined;

  let offset = BINARY_STL_HEADER_BYTES;
  for (let t = 0; t < triangleCount; t++) {
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);

    const v1x = view.getFloat32(offset + 12, true);
    const v1y = view.getFloat32(offset + 16, true);
    const v1z = view.getFloat32(offset + 20, true);

    const v2x = view.getFloat32(offset + 24, true);
    const v2y = view.getFloat32(offset + 28, true);
    const v2z = view.getFloat32(offset + 32, true);

    const v3x = view.getFloat32(offset + 36, true);
    const v3y = view.getFloat32(offset + 40, true);
    const v3z = view.getFloat32(offset + 44, true);

    offset += BINARY_STL_FACET_BYTES;

    let rowNonFinite = 0;
    if (!Number.isFinite(nx)) rowNonFinite++;
    if (!Number.isFinite(ny)) rowNonFinite++;
    if (!Number.isFinite(nz)) rowNonFinite++;
    if (!Number.isFinite(v1x)) rowNonFinite++;
    if (!Number.isFinite(v1y)) rowNonFinite++;
    if (!Number.isFinite(v1z)) rowNonFinite++;
    if (!Number.isFinite(v2x)) rowNonFinite++;
    if (!Number.isFinite(v2y)) rowNonFinite++;
    if (!Number.isFinite(v2z)) rowNonFinite++;
    if (!Number.isFinite(v3x)) rowNonFinite++;
    if (!Number.isFinite(v3y)) rowNonFinite++;
    if (!Number.isFinite(v3z)) rowNonFinite++;
    nonFiniteValueCount += rowNonFinite;

    if (
      !Number.isFinite(v1x) ||
      !Number.isFinite(v1y) ||
      !Number.isFinite(v1z) ||
      !Number.isFinite(v2x) ||
      !Number.isFinite(v2y) ||
      !Number.isFinite(v2z) ||
      !Number.isFinite(v3x) ||
      !Number.isFinite(v3y) ||
      !Number.isFinite(v3z)
    ) {
      if (!firstNonFinitePos) {
        firstNonFinitePos = {
          x: Number.isFinite(v1x) ? v1x : 0,
          y: Number.isFinite(v1y) ? v1y : 0,
          z: Number.isFinite(v1z) ? v1z : 0,
        };
      }
      continue;
    }

    const vid0 = getOrCreateVertexId(v1x, v1y, v1z);
    const vid1 = getOrCreateVertexId(v2x, v2y, v2z);
    const vid2 = getOrCreateVertexId(v3x, v3y, v3z);

    triV0[t] = vid0;
    triV1[t] = vid1;
    triV2[t] = vid2;

    const p0x = vertX[vid0];
    const p0y = vertY[vid0];
    const p0z = vertZ[vid0];
    const p1x = vertX[vid1];
    const p1y = vertY[vid1];
    const p1z = vertZ[vid1];
    const p2x = vertX[vid2];
    const p2y = vertY[vid2];
    const p2z = vertZ[vid2];

    const cBase = t * 9;
    triCoords[cBase] = p0x;
    triCoords[cBase + 1] = p0y;
    triCoords[cBase + 2] = p0z;
    triCoords[cBase + 3] = p1x;
    triCoords[cBase + 4] = p1y;
    triCoords[cBase + 5] = p1z;
    triCoords[cBase + 6] = p2x;
    triCoords[cBase + 7] = p2y;
    triCoords[cBase + 8] = p2z;

    const ax = p1x - p0x;
    const ay = p1y - p0y;
    const az = p1z - p0z;
    const bx = p2x - p0x;
    const by = p2y - p0y;
    const bz = p2z - p0z;
    const cx = p2x - p1x;
    const cy = p2y - p1y;
    const cz = p2z - p1z;

    const maxEdgeLenSq = Math.max(
      ax * ax + ay * ay + az * az,
      bx * bx + by * by + bz * bz,
      cx * cx + cy * cy + cz * cz
    );

    const crossX = ay * bz - az * by;
    const crossY = az * bx - ax * bz;
    const crossZ = ax * by - ay * bx;
    const areaDouble = Math.hypot(crossX, crossY, crossZ);

    const isDeg =
      vid0 === vid1 ||
      vid1 === vid2 ||
      vid2 === vid0 ||
      areaDouble <= 1e-12 ||
      areaDouble <= 1e-12 * maxEdgeLenSq;

    if (isDeg) {
      triDegenerate[t] = 1;
      degenerateTriangleCount++;
      triNormalDot[t] = 1;
    } else {
      const wx = crossX / areaDouble;
      const wy = crossY / areaDouble;
      const wz = crossZ / areaDouble;
      triUnitNormal[t * 3] = wx;
      triUnitNormal[t * 3 + 1] = wy;
      triUnitNormal[t * 3 + 2] = wz;

      const storedLen = Math.hypot(nx, ny, nz);
      let dot = 0;
      if (storedLen > 1e-9) {
        dot = (nx * wx + ny * wy + nz * wz) / storedLen;
      }
      triNormalDot[t] = dot;
      if (!(dot > minNormalDotThreshold)) {
        triNormalMismatch[t] = 1;
      }
    }

    // 全域有號四面體體積：dot(v1, cross(v2, v3)) / 6
    const v2xv3x = p1y * p2z - p1z * p2y;
    const v2xv3y = p1z * p2x - p1x * p2z;
    const v2xv3z = p1x * p2y - p1y * p2x;
    signedVolumeMm3 += (p0x * v2xv3x + p0y * v2xv3y + p0z * v2xv3z) / 6;
  }

  if (nonFiniteValueCount > 0) {
    return makeEarlyFailureResult(
      triangleCount,
      byteLength,
      {
        kind: 'NON_FINITE_VALUE',
        shellIndex: null,
        count: nonFiniteValueCount,
        position: firstNonFinitePos,
        message: `STL 含非有限浮點數 (NaN/Infinity)，共 ${nonFiniteValueCount} 個欄位異常`,
      },
      {
        signedVolumeMm3,
        degenerateTriangleCount,
        nonFiniteValueCount,
      }
    );
  }

  // 2. 依精確頂點連通性建立殼層（Union-Find over vertices）
  const vertexCount = vertX.length;
  const parent = new Int32Array(vertexCount);
  const rank = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;

  const findRoot = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (cur !== r) {
      const nxt = parent[cur];
      parent[cur] = r;
      cur = nxt;
    }
    return r;
  };

  const unionRoots = (a: number, b: number): void => {
    let ra = findRoot(a);
    let rb = findRoot(b);
    if (ra === rb) return;
    if (rank[ra] < rank[rb]) {
      const tmp = ra;
      ra = rb;
      rb = tmp;
    }
    parent[rb] = ra;
    if (rank[ra] === rank[rb]) rank[ra]++;
  };

  for (let t = 0; t < triangleCount; t++) {
    unionRoots(triV0[t], triV1[t]);
    unionRoots(triV1[t], triV2[t]);
  }

  const rootToShell = new Map<number, number>();
  const triShell = new Int32Array(triangleCount);
  let shellCount = 0;
  for (let t = 0; t < triangleCount; t++) {
    const r = findRoot(triV0[t]);
    let s = rootToShell.get(r);
    if (s === undefined) {
      s = shellCount++;
      rootToShell.set(r, s);
    }
    triShell[t] = s;
  }

  // 3. 分殼計算 AABB、有號體積、法向點積與退化面統計
  const shellVolumesMm3 = new Array<number>(shellCount).fill(0);
  const shellOriginSet = new Uint8Array(shellCount);
  const shellOriginX = new Float64Array(shellCount);
  const shellOriginY = new Float64Array(shellCount);
  const shellOriginZ = new Float64Array(shellCount);
  const shellMinX = new Float64Array(shellCount).fill(Infinity);
  const shellMinY = new Float64Array(shellCount).fill(Infinity);
  const shellMinZ = new Float64Array(shellCount).fill(Infinity);
  const shellMaxX = new Float64Array(shellCount).fill(-Infinity);
  const shellMaxY = new Float64Array(shellCount).fill(-Infinity);
  const shellMaxZ = new Float64Array(shellCount).fill(-Infinity);
  const shellTriangles: number[][] = Array.from({ length: shellCount }, () => []);

  const shellDegCount = new Int32Array(shellCount);
  const shellDegPos: (StlPoint3D | undefined)[] = new Array(shellCount).fill(undefined);

  const shellNormMismatchCount = new Int32Array(shellCount);
  const shellNormMismatchPos: (StlPoint3D | undefined)[] = new Array(shellCount).fill(undefined);

  let minNormalDot = 1;
  let hasNonDegenerateTriangle = false;
  let normalMismatchCount = 0;

  for (let t = 0; t < triangleCount; t++) {
    const s = triShell[t];
    shellTriangles[s].push(t);

    const cBase = t * 9;
    const p0x = triCoords[cBase];
    const p0y = triCoords[cBase + 1];
    const p0z = triCoords[cBase + 2];
    const p1x = triCoords[cBase + 3];
    const p1y = triCoords[cBase + 4];
    const p1z = triCoords[cBase + 5];
    const p2x = triCoords[cBase + 6];
    const p2y = triCoords[cBase + 7];
    const p2z = triCoords[cBase + 8];

    if (!shellOriginSet[s]) {
      shellOriginSet[s] = 1;
      shellOriginX[s] = p0x;
      shellOriginY[s] = p0y;
      shellOriginZ[s] = p0z;
    }

    const ox = shellOriginX[s];
    const oy = shellOriginY[s];
    const oz = shellOriginZ[s];
    const q0x = p0x - ox;
    const q0y = p0y - oy;
    const q0z = p0z - oz;
    const q1x = p1x - ox;
    const q1y = p1y - oy;
    const q1z = p1z - oz;
    const q2x = p2x - ox;
    const q2y = p2y - oy;
    const q2z = p2z - oz;

    const cX = q1y * q2z - q1z * q2y;
    const cY = q1z * q2x - q1x * q2z;
    const cZ = q1x * q2y - q1y * q2x;
    shellVolumesMm3[s] += (q0x * cX + q0y * cY + q0z * cZ) / 6;

    const tMinX = Math.min(p0x, p1x, p2x);
    const tMinY = Math.min(p0y, p1y, p2y);
    const tMinZ = Math.min(p0z, p1z, p2z);
    const tMaxX = Math.max(p0x, p1x, p2x);
    const tMaxY = Math.max(p0y, p1y, p2y);
    const tMaxZ = Math.max(p0z, p1z, p2z);
    if (tMinX < shellMinX[s]) shellMinX[s] = tMinX;
    if (tMinY < shellMinY[s]) shellMinY[s] = tMinY;
    if (tMinZ < shellMinZ[s]) shellMinZ[s] = tMinZ;
    if (tMaxX > shellMaxX[s]) shellMaxX[s] = tMaxX;
    if (tMaxY > shellMaxY[s]) shellMaxY[s] = tMaxY;
    if (tMaxZ > shellMaxZ[s]) shellMaxZ[s] = tMaxZ;

    const centroid: StlPoint3D = {
      x: (p0x + p1x + p2x) / 3,
      y: (p0y + p1y + p2y) / 3,
      z: (p0z + p1z + p2z) / 3,
    };

    if (triDegenerate[t]) {
      shellDegCount[s]++;
      if (!shellDegPos[s]) shellDegPos[s] = centroid;
    } else {
      hasNonDegenerateTriangle = true;
      const dot = triNormalDot[t];
      if (dot < minNormalDot) minNormalDot = dot;
      if (triNormalMismatch[t]) {
        normalMismatchCount++;
        shellNormMismatchCount[s]++;
        if (!shellNormMismatchPos[s]) shellNormMismatchPos[s] = centroid;
      }
    }
  }

  if (!hasNonDegenerateTriangle) {
    minNormalDot = 0;
  }

  // 4. 精確拓撲邊鄰接與頂點 1-ring 連通性（Pinch Vertex）檢查
  interface EdgeAccum {
    shell: number;
    u: number;
    v: number;
    forwardCount: number;
    backwardCount: number;
  }
  const edgeMap = new Map<string, EdgeAccum>();
  const vertIncidentTris: number[][] = Array.from({ length: vertexCount }, () => []);

  const recordDirectedEdge = (shell: number, a: number, b: number): void => {
    const u = a < b ? a : b;
    const v = a < b ? b : a;
    const key = `${u}:${v}`;
    let rec = edgeMap.get(key);
    if (!rec) {
      rec = { shell, u, v, forwardCount: 0, backwardCount: 0 };
      edgeMap.set(key, rec);
    }
    if (a < b) {
      rec.forwardCount++;
    } else {
      rec.backwardCount++;
    }
  };

  for (let t = 0; t < triangleCount; t++) {
    if (triDegenerate[t]) continue;
    const s = triShell[t];
    const v0 = triV0[t];
    const v1 = triV1[t];
    const v2 = triV2[t];
    recordDirectedEdge(s, v0, v1);
    recordDirectedEdge(s, v1, v2);
    recordDirectedEdge(s, v2, v0);
    vertIncidentTris[v0].push(t);
    vertIncidentTris[v1].push(t);
    vertIncidentTris[v2].push(t);
  }

  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  let sameDirectionEdgeCount = 0;

  const shellOpenEdgeCount = new Int32Array(shellCount);
  const shellOpenEdgePos: ([StlPoint3D, StlPoint3D] | undefined)[] = new Array(shellCount).fill(undefined);

  const shellNonManifoldEdgeCount = new Int32Array(shellCount);
  const shellNonManifoldEdgePos: ([StlPoint3D, StlPoint3D] | undefined)[] = new Array(shellCount).fill(undefined);

  const shellSameDirEdgeCount = new Int32Array(shellCount);
  const shellSameDirEdgePos: ([StlPoint3D, StlPoint3D] | undefined)[] = new Array(shellCount).fill(undefined);

  for (const rec of edgeMap.values()) {
    const totalUses = rec.forwardCount + rec.backwardCount;
    const s = rec.shell;
    const makeEdgePts = (): [StlPoint3D, StlPoint3D] => [
      { x: vertX[rec.u], y: vertY[rec.u], z: vertZ[rec.u] },
      { x: vertX[rec.v], y: vertY[rec.v], z: vertZ[rec.v] },
    ];

    if (totalUses === 1) {
      openEdgeCount++;
      shellOpenEdgeCount[s]++;
      if (!shellOpenEdgePos[s]) shellOpenEdgePos[s] = makeEdgePts();
    } else if (totalUses > 2) {
      nonManifoldEdgeCount++;
      shellNonManifoldEdgeCount[s]++;
      if (!shellNonManifoldEdgePos[s]) shellNonManifoldEdgePos[s] = makeEdgePts();
    } else if (rec.forwardCount !== 1 || rec.backwardCount !== 1) {
      // totalUses === 2 且同向 (2,0) 或 (0,2)
      sameDirectionEdgeCount++;
      shellSameDirEdgeCount[s]++;
      if (!shellSameDirEdgePos[s]) shellSameDirEdgePos[s] = makeEdgePts();
    }
  }

  // 頂點鄰域（1-ring link）連通性：偵測僅共一點之 pinch vertex
  let pinchVertexCount = 0;
  const shellPinchCount = new Int32Array(shellCount);
  const shellPinchPos: (StlPoint3D | undefined)[] = new Array(shellCount).fill(undefined);

  for (let v = 0; v < vertexCount; v++) {
    const inc = vertIncidentTris[v];
    const k = inc.length;
    if (k <= 1) continue;

    // 檢查 incident triangles 之間是否能透過共用含 v 的邊（即另一個頂點相同）連通成單一 fan
    const visited = new Uint8Array(k);
    const queue: number[] = [0];
    visited[0] = 1;
    let visitedCount = 1;

    while (queue.length > 0) {
      const idx = queue.pop()!;
      const tCur = inc[idx];
      const a0 = triV0[tCur];
      const a1 = triV1[tCur];
      const a2 = triV2[tCur];
      const otherA1 = a0 === v ? a1 : a0;
      const otherA2 = a2 === v ? a1 : a2;

      for (let j = 0; j < k; j++) {
        if (visited[j]) continue;
        const tOther = inc[j];
        const b0 = triV0[tOther];
        const b1 = triV1[tOther];
        const b2 = triV2[tOther];
        if (
          b0 === otherA1 ||
          b1 === otherA1 ||
          b2 === otherA1 ||
          b0 === otherA2 ||
          b1 === otherA2 ||
          b2 === otherA2
        ) {
          visited[j] = 1;
          visitedCount++;
          queue.push(j);
        }
      }
    }

    if (visitedCount < k) {
      pinchVertexCount++;
      const s = triShell[inc[0]];
      shellPinchCount[s]++;
      if (!shellPinchPos[s]) {
        shellPinchPos[s] = { x: vertX[v], y: vertY[v], z: vertZ[v] };
      }
    }
  }

  // 5. 非相鄰三角形穿透檢測（AABB Sweep-and-Prune + 精確 3D 三角形相交）
  let selfIntersectingPairCount = 0;
  const intersectionPoints: StlPoint3D[] = [];
  const shellSelfIntCount = new Int32Array(shellCount);
  const shellSelfIntPoints: StlPoint3D[][] = Array.from({ length: shellCount }, () => []);
  let interShellSelfIntCount = 0;
  const interShellSelfIntPoints: StlPoint3D[] = [];

  if (checkSelfIntersection && triangleCount > 1) {
    // 計算各三角形 AABB 並選擇變異最大的軸進行掃描排序
    const aabbMinX = new Float64Array(triangleCount);
    const aabbMinY = new Float64Array(triangleCount);
    const aabbMinZ = new Float64Array(triangleCount);
    const aabbMaxX = new Float64Array(triangleCount);
    const aabbMaxY = new Float64Array(triangleCount);
    const aabbMaxZ = new Float64Array(triangleCount);

    let gMinX = Infinity, gMinY = Infinity, gMinZ = Infinity;
    let gMaxX = -Infinity, gMaxY = -Infinity, gMaxZ = -Infinity;

    for (let t = 0; t < triangleCount; t++) {
      if (triDegenerate[t]) continue;
      const cBase = t * 9;
      const x0 = triCoords[cBase], y0 = triCoords[cBase + 1], z0 = triCoords[cBase + 2];
      const x1 = triCoords[cBase + 3], y1 = triCoords[cBase + 4], z1 = triCoords[cBase + 5];
      const x2 = triCoords[cBase + 6], y2 = triCoords[cBase + 7], z2 = triCoords[cBase + 8];
      const minX = Math.min(x0, x1, x2);
      const minY = Math.min(y0, y1, y2);
      const minZ = Math.min(z0, z1, z2);
      const maxX = Math.max(x0, x1, x2);
      const maxY = Math.max(y0, y1, y2);
      const maxZ = Math.max(z0, z1, z2);
      aabbMinX[t] = minX; aabbMinY[t] = minY; aabbMinZ[t] = minZ;
      aabbMaxX[t] = maxX; aabbMaxY[t] = maxY; aabbMaxZ[t] = maxZ;
      if (minX < gMinX) gMinX = minX;
      if (minY < gMinY) gMinY = minY;
      if (minZ < gMinZ) gMinZ = minZ;
      if (maxX > gMaxX) gMaxX = maxX;
      if (maxY > gMaxY) gMaxY = maxY;
      if (maxZ > gMaxZ) gMaxZ = maxZ;
    }

    const spanX = gMaxX - gMinX;
    const spanY = gMaxY - gMinY;
    const spanZ = gMaxZ - gMinZ;
    const axisMin =
      spanX >= spanY && spanX >= spanZ
        ? aabbMinX
        : spanY >= spanZ
          ? aabbMinY
          : aabbMinZ;
    const axisMax =
      spanX >= spanY && spanX >= spanZ
        ? aabbMaxX
        : spanY >= spanZ
          ? aabbMaxY
          : aabbMaxZ;

    const activeTris: number[] = [];
    for (let t = 0; t < triangleCount; t++) {
      if (!triDegenerate[t]) activeTris.push(t);
    }
    activeTris.sort((a, b) => axisMin[a] - axisMin[b]);

    const AABB_PAD = 1e-7;
    const m = activeTris.length;
    for (let i = 0; i < m; i++) {
      const ti = activeTris[i];
      const tiLimit = axisMax[ti] + AABB_PAD;
      const ai0 = triV0[ti], ai1 = triV1[ti], ai2 = triV2[ti];
      const cA = ti * 9;
      const nA = ti * 3;

      for (let j = i + 1; j < m; j++) {
        const tj = activeTris[j];
        if (axisMin[tj] > tiLimit) break;

        if (
          aabbMinX[tj] > aabbMaxX[ti] + AABB_PAD ||
          aabbMaxX[tj] < aabbMinX[ti] - AABB_PAD ||
          aabbMinY[tj] > aabbMaxY[ti] + AABB_PAD ||
          aabbMaxY[tj] < aabbMinY[ti] - AABB_PAD ||
          aabbMinZ[tj] > aabbMaxZ[ti] + AABB_PAD ||
          aabbMaxZ[tj] < aabbMinZ[ti] - AABB_PAD
        ) {
          continue;
        }

        // 僅對非相鄰三角形對（不共用任何頂點）執行精確穿透檢查
        const bj0 = triV0[tj], bj1 = triV1[tj], bj2 = triV2[tj];
        if (
          ai0 === bj0 || ai0 === bj1 || ai0 === bj2 ||
          ai1 === bj0 || ai1 === bj1 || ai1 === bj2 ||
          ai2 === bj0 || ai2 === bj1 || ai2 === bj2
        ) {
          continue;
        }

        const cB = tj * 9;
        const nB = tj * 3;
        const hit = trianglesIntersect3D(
          triCoords[cA], triCoords[cA + 1], triCoords[cA + 2],
          triCoords[cA + 3], triCoords[cA + 4], triCoords[cA + 5],
          triCoords[cA + 6], triCoords[cA + 7], triCoords[cA + 8],
          triUnitNormal[nA], triUnitNormal[nA + 1], triUnitNormal[nA + 2],
          triCoords[cB], triCoords[cB + 1], triCoords[cB + 2],
          triCoords[cB + 3], triCoords[cB + 4], triCoords[cB + 5],
          triCoords[cB + 6], triCoords[cB + 7], triCoords[cB + 8],
          triUnitNormal[nB], triUnitNormal[nB + 1], triUnitNormal[nB + 2]
        );

        if (hit) {
          selfIntersectingPairCount++;
          if (intersectionPoints.length < MAX_STORED_INTERSECTION_POINTS) {
            intersectionPoints.push(hit);
          }
          const si = triShell[ti];
          const sj = triShell[tj];
          if (si === sj) {
            shellSelfIntCount[si]++;
            if (shellSelfIntPoints[si].length < MAX_STORED_INTERSECTION_POINTS) {
              shellSelfIntPoints[si].push(hit);
            }
          } else {
            interShellSelfIntCount++;
            if (interShellSelfIntPoints.length < MAX_STORED_INTERSECTION_POINTS) {
              interShellSelfIntPoints.push(hit);
            }
          }
        }
      }
    }
  }

  // 6. 組裝結構化缺陷清單
  const defects: StlValidationDefect[] = [];

  if (degenerateTriangleCount === triangleCount) {
    defects.push({
      kind: 'DEGENERATE_TRIANGLE',
      shellIndex: shellCount === 1 ? 0 : null,
      count: degenerateTriangleCount,
      position: shellDegPos[0],
      message: `STL 所有 ${triangleCount} 個三角形皆為退化零面積面`,
    });
  } else if (requireNoDegenerateTriangles && degenerateTriangleCount > 0) {
    for (let s = 0; s < shellCount; s++) {
      if (shellDegCount[s] > 0) {
        defects.push({
          kind: 'DEGENERATE_TRIANGLE',
          shellIndex: s,
          count: shellDegCount[s],
          position: shellDegPos[s],
          message: `殼層 #${s} 存在 ${shellDegCount[s]} 個 Float32 量化後退化三角形`,
        });
      }
    }
  }

  if (requireWatertightManifold) {
    for (let s = 0; s < shellCount; s++) {
      if (shellOpenEdgeCount[s] > 0) {
        const ep = shellOpenEdgePos[s];
        defects.push({
          kind: 'OPEN_EDGE',
          shellIndex: s,
          count: shellOpenEdgeCount[s],
          position: ep
            ? {
                x: 0.5 * (ep[0].x + ep[1].x),
                y: 0.5 * (ep[0].y + ep[1].y),
                z: 0.5 * (ep[0].z + ep[1].z),
              }
            : undefined,
          edgePositions: ep,
          message: `殼層 #${s} 存在 ${shellOpenEdgeCount[s]} 條開放邊（缺面或裂縫，非水密）`,
        });
      }
      if (shellNonManifoldEdgeCount[s] > 0) {
        const ep = shellNonManifoldEdgePos[s];
        defects.push({
          kind: 'NON_MANIFOLD_EDGE',
          shellIndex: s,
          count: shellNonManifoldEdgeCount[s],
          position: ep
            ? {
                x: 0.5 * (ep[0].x + ep[1].x),
                y: 0.5 * (ep[0].y + ep[1].y),
                z: 0.5 * (ep[0].z + ep[1].z),
              }
            : undefined,
          edgePositions: ep,
          message: `殼層 #${s} 存在 ${shellNonManifoldEdgeCount[s]} 條非流形共邊（邊使用次數 > 2）`,
        });
      }
      if (shellSameDirEdgeCount[s] > 0) {
        const ep = shellSameDirEdgePos[s];
        defects.push({
          kind: 'SAME_DIRECTION_EDGE',
          shellIndex: s,
          count: shellSameDirEdgeCount[s],
          position: ep
            ? {
                x: 0.5 * (ep[0].x + ep[1].x),
                y: 0.5 * (ep[0].y + ep[1].y),
                z: 0.5 * (ep[0].z + ep[1].z),
              }
            : undefined,
          edgePositions: ep,
          message: `殼層 #${s} 存在 ${shellSameDirEdgeCount[s]} 條同向共邊（相鄰三角形繞序衝突 / 反繞序）`,
        });
      }
      if (shellPinchCount[s] > 0) {
        defects.push({
          kind: 'PINCH_VERTEX',
          shellIndex: s,
          count: shellPinchCount[s],
          position: shellPinchPos[s],
          message: `殼層 #${s} 存在 ${shellPinchCount[s]} 個非流形奇異頂點 (pinch vertex)`,
        });
      }
    }
  }

  if (normalMismatchCount > 0) {
    for (let s = 0; s < shellCount; s++) {
      if (shellNormMismatchCount[s] > 0) {
        defects.push({
          kind: 'NORMAL_MISMATCH',
          shellIndex: s,
          count: shellNormMismatchCount[s],
          position: shellNormMismatchPos[s],
          message: `殼層 #${s} 有 ${shellNormMismatchCount[s]} 個三角形儲存法向與繞序法向不一致 (minNormalDot=${minNormalDot.toFixed(6)} <= ${minNormalDotThreshold})`,
        });
      }
    }
  }

  // 分殼方向與內腔包圍驗證
  if (requirePositiveVolume) {
    const positiveShells: number[] = [];
    for (let s = 0; s < shellCount; s++) {
      if (shellVolumesMm3[s] > minVolumeMm3) {
        positiveShells.push(s);
      }
    }

    for (let s = 0; s < shellCount; s++) {
      const sv = shellVolumesMm3[s];
      if (Math.abs(sv) <= minVolumeMm3) {
        defects.push({
          kind: 'INVALID_SHELL_VOLUME',
          shellIndex: s,
          count: 1,
          message: `殼層 #${s} 有號體積接近零 (${sv.toFixed(6)} mm³)`,
        });
        continue;
      }

      if (sv < -minVolumeMm3) {
        if (!allowInternalCavities) {
          defects.push({
            kind: 'INVALID_SHELL_VOLUME',
            shellIndex: s,
            count: 1,
            message: `殼層 #${s} 有號體積為負 (${sv.toFixed(6)} mm³)，不允許獨立負體積殼層`,
          });
          continue;
        }

        // 確認此負體積殼層確實被某個較大的正體積外殼包圍（即合法內腔殼）
        let isContainedInOuter = false;
        const sampleTri = shellTriangles[s].find((ti) => !triDegenerate[ti]);
        const samplePt: StlPoint3D =
          sampleTri !== undefined
            ? {
                x:
                  (triCoords[sampleTri * 9] +
                    triCoords[sampleTri * 9 + 3] +
                    triCoords[sampleTri * 9 + 6]) /
                  3,
                y:
                  (triCoords[sampleTri * 9 + 1] +
                    triCoords[sampleTri * 9 + 4] +
                    triCoords[sampleTri * 9 + 7]) /
                  3,
                z:
                  (triCoords[sampleTri * 9 + 2] +
                    triCoords[sampleTri * 9 + 5] +
                    triCoords[sampleTri * 9 + 8]) /
                  3,
              }
            : {
                x: 0.5 * (shellMinX[s] + shellMaxX[s]),
                y: 0.5 * (shellMinY[s] + shellMaxY[s]),
                z: 0.5 * (shellMinZ[s] + shellMaxZ[s]),
              };

        for (const os of positiveShells) {
          if (shellVolumesMm3[os] <= Math.abs(sv)) continue;
          if (
            shellMinX[s] < shellMinX[os] - 1e-5 ||
            shellMaxX[s] > shellMaxX[os] + 1e-5 ||
            shellMinY[s] < shellMinY[os] - 1e-5 ||
            shellMaxY[s] > shellMaxY[os] + 1e-5 ||
            shellMinZ[s] < shellMinZ[os] - 1e-5 ||
            shellMaxZ[s] > shellMaxZ[os] + 1e-5
          ) {
            continue;
          }

          // 射線奇偶次數判定 samplePt 是否落於外殼 os 內部
          const outerTris = shellTriangles[os];
          for (const [rx, ry, rz] of PROBE_RAY_DIRS) {
            let hits = 0;
            let ambiguous = false;
            for (const ot of outerTris) {
              if (triDegenerate[ot]) continue;
              const ob = ot * 9;
              const res = rayHitsTriangle(
                samplePt.x,
                samplePt.y,
                samplePt.z,
                rx,
                ry,
                rz,
                triCoords[ob],
                triCoords[ob + 1],
                triCoords[ob + 2],
                triCoords[ob + 3],
                triCoords[ob + 4],
                triCoords[ob + 5],
                triCoords[ob + 6],
                triCoords[ob + 7],
                triCoords[ob + 8]
              );
              if (res === -2) {
                ambiguous = true;
                break;
              }
              if (res > 0) hits++;
            }
            if (!ambiguous) {
              if (hits % 2 === 1) {
                isContainedInOuter = true;
              }
              break;
            }
          }
          if (isContainedInOuter) break;
        }

        if (!isContainedInOuter) {
          defects.push({
            kind: 'INVALID_SHELL_VOLUME',
            shellIndex: s,
            count: 1,
            position: samplePt,
            message: `殼層 #${s} 有號體積為負 (${sv.toFixed(6)} mm³) 且未包圍於任何正體積外殼內（可能為法線內外翻轉實體）`,
          });
        }
      }
    }

    if (signedVolumeMm3 <= minVolumeMm3) {
      defects.push({
        kind: 'INVALID_NET_VOLUME',
        shellIndex: shellCount === 1 ? 0 : null,
        count: 1,
        message: `STL 有號體積不合法 (淨體積 ${signedVolumeMm3.toFixed(6)} mm³ <= ${minVolumeMm3} mm³)，可能為開曲面或法線內外翻轉`,
      });
    }
  }

  if (checkSelfIntersection && selfIntersectingPairCount > 0) {
    for (let s = 0; s < shellCount; s++) {
      if (shellSelfIntCount[s] > 0) {
        const pts = shellSelfIntPoints[s];
        defects.push({
          kind: 'SELF_INTERSECTING_TRIANGLES',
          shellIndex: s,
          count: shellSelfIntCount[s],
          position: pts[0],
          intersectionPoints: pts,
          message: `殼層 #${s} 存在 ${shellSelfIntCount[s]} 組非相鄰三角形穿透自交`,
        });
      }
    }
    if (interShellSelfIntCount > 0) {
      defects.push({
        kind: 'SELF_INTERSECTING_TRIANGLES',
        shellIndex: null,
        count: interShellSelfIntCount,
        position: interShellSelfIntPoints[0],
        intersectionPoints: interShellSelfIntPoints,
        message: `不同殼層間存在 ${interShellSelfIntCount} 組非相鄰三角形穿透碰撞`,
      });
    }
  }

  if (defects.length > 0) {
    return {
      valid: false,
      triangleCount,
      byteLength,
      signedVolumeMm3,
      degenerateTriangleCount,
      nonFiniteValueCount,
      shellCount,
      shellVolumesMm3,
      openEdgeCount,
      nonManifoldEdgeCount,
      sameDirectionEdgeCount,
      pinchVertexCount,
      normalMismatchCount,
      minNormalDot,
      selfIntersectingPairCount,
      intersectionPoints,
      defects,
      reason: defects.map((d) => d.message).join('；'),
    };
  }

  return {
    valid: true,
    triangleCount,
    byteLength,
    signedVolumeMm3,
    degenerateTriangleCount,
    nonFiniteValueCount,
    shellCount,
    shellVolumesMm3,
    openEdgeCount,
    nonManifoldEdgeCount,
    sameDirectionEdgeCount,
    pinchVertexCount,
    normalMismatchCount,
    minNormalDot,
    selfIntersectingPairCount,
    intersectionPoints,
    defects: [],
  };
}

/**
 * 檢查指定 TopoDS_Shape 是否至少包含 1 個非空 TopAbs_SOLID（嚴格以 OCCTScope 釋放）。
 */
export function hasExportableSolid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): boolean {
  if (!shape || (typeof shape.IsNull === 'function' && shape.IsNull())) {
    return false;
  }
  const scope = new OCCTScope();
  try {
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (exp.More()) {
      const cur = scope.track(exp.Current());
      if (cur && (typeof cur.IsNull !== 'function' || !cur.IsNull())) {
        return true;
      }
      exp.Next();
    }
    return false;
  } finally {
    scope.dispose();
  }
}
