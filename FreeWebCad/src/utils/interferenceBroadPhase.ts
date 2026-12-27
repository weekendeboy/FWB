/**
 * 干涉檢驗兩階段 Broad-Phase 粗篩管線 (World AABB Sweep-and-Prune + 15 軸 OBB SAT)
 * File: FreeWebCad/src/utils/interferenceBroadPhase.ts
 *
 * 純 TS、零 WASM；過濾遠離實例與 L 型/旋轉包圍盒假陽性，大幅減少 OCCT BRepAlgoAPI_Common 呼叫。
 */

import type { AssemblyComponentInstance, AssemblyPartPrototype } from '../types/assembly';
import type { BoundingBox3D, Matrix4x4 } from '../types/math';

export interface BroadPhaseItem {
  instanceId: string;
  contentHash: string;
  localBbox: BoundingBox3D;
  worldMatrix: Matrix4x4;
  worldAabb: BoundingBox3D;
}

export interface BroadPhaseCandidatePair {
  instance1Id: string;
  instance2Id: string;
  contentHash1: string;
  contentHash2: string;
}

export interface BroadPhaseOptions {
  /** Only check pairs involving these instances (if provided) */
  scopeIds?: string[];
  /** Inflation margin in mm (e.g. max(0.05, minClearance)) */
  inflateMm?: number;
  /** Enable 15-axis OBB SAT filter after World AABB Sweep-and-Prune */
  useObbSat?: boolean;
}

/**
 * 計算剛體變換後之膨脹 World AABB
 */
export function computeWorldAabb(
  localBbox: BoundingBox3D,
  matrix: Matrix4x4,
  inflate = 0
): BoundingBox3D {
  const cx = 0.5 * (localBbox.min.x + localBbox.max.x);
  const cy = 0.5 * (localBbox.min.y + localBbox.max.y);
  const cz = 0.5 * (localBbox.min.z + localBbox.max.z);
  const hx = 0.5 * (localBbox.max.x - localBbox.min.x) + inflate;
  const hy = 0.5 * (localBbox.max.y - localBbox.min.y) + inflate;
  const hz = 0.5 * (localBbox.max.z - localBbox.min.z) + inflate;

  // Column-major 4x4: basis columns are (m0,m1,m2), (m4,m5,m6), (m8,m9,m10), trans (m12,m13,m14)
  const wcx = matrix[0] * cx + matrix[4] * cy + matrix[8] * cz + matrix[12];
  const wcy = matrix[1] * cx + matrix[5] * cy + matrix[9] * cz + matrix[13];
  const wcz = matrix[2] * cx + matrix[6] * cy + matrix[10] * cz + matrix[14];

  const ex = Math.abs(matrix[0]) * hx + Math.abs(matrix[4]) * hy + Math.abs(matrix[8]) * hz;
  const ey = Math.abs(matrix[1]) * hx + Math.abs(matrix[5]) * hy + Math.abs(matrix[9]) * hz;
  const ez = Math.abs(matrix[2]) * hx + Math.abs(matrix[6]) * hy + Math.abs(matrix[10]) * hz;

  return {
    min: { x: wcx - ex, y: wcy - ey, z: wcz - ez },
    max: { x: wcx + ex, y: wcy + ey, z: wcz + ez },
  };
}

function aabbOverlaps(a: BoundingBox3D, b: BoundingBox3D): boolean {
  return (
    a.min.x <= b.max.x &&
    a.max.x >= b.min.x &&
    a.min.y <= b.max.y &&
    a.max.y >= b.min.y &&
    a.min.z <= b.max.z &&
    a.max.z >= b.min.z
  );
}

/**
 * 15 軸分離軸定理 (OBB SAT) 精確檢測兩旋轉盒體是否重疊
 */
export function testObbSatOverlap(
  localA: BoundingBox3D,
  matA: Matrix4x4,
  localB: BoundingBox3D,
  matB: Matrix4x4,
  inflate = 0
): boolean {
  const eps = 1e-9;

  // Centers in local space -> world space
  const lca = [
    0.5 * (localA.min.x + localA.max.x),
    0.5 * (localA.min.y + localA.max.y),
    0.5 * (localA.min.z + localA.max.z),
  ];
  const lcb = [
    0.5 * (localB.min.x + localB.max.x),
    0.5 * (localB.min.y + localB.max.y),
    0.5 * (localB.min.z + localB.max.z),
  ];
  const aExt = [
    0.5 * (localA.max.x - localA.min.x) + inflate,
    0.5 * (localA.max.y - localA.min.y) + inflate,
    0.5 * (localA.max.z - localA.min.z) + inflate,
  ];
  const bExt = [
    0.5 * (localB.max.x - localB.min.x) + inflate,
    0.5 * (localB.max.y - localB.min.y) + inflate,
    0.5 * (localB.max.z - localB.min.z) + inflate,
  ];

  // Axes of A and B (unit columns of rotation part)
  const A: number[][] = [
    [matA[0], matA[1], matA[2]],
    [matA[4], matA[5], matA[6]],
    [matA[8], matA[9], matA[10]],
  ];
  const B: number[][] = [
    [matB[0], matB[1], matB[2]],
    [matB[4], matB[5], matB[6]],
    [matB[8], matB[9], matB[10]],
  ];

  const cA = [
    matA[0] * lca[0] + matA[4] * lca[1] + matA[8] * lca[2] + matA[12],
    matA[1] * lca[0] + matA[5] * lca[1] + matA[9] * lca[2] + matA[13],
    matA[2] * lca[0] + matA[6] * lca[1] + matA[10] * lca[2] + matA[14],
  ];
  const cB = [
    matB[0] * lcb[0] + matB[4] * lcb[1] + matB[8] * lcb[2] + matB[12],
    matB[1] * lcb[0] + matB[5] * lcb[1] + matB[9] * lcb[2] + matB[13],
    matB[2] * lcb[0] + matB[6] * lcb[1] + matB[10] * lcb[2] + matB[14],
  ];

  const tWorld = [cB[0] - cA[0], cB[1] - cA[1], cB[2] - cA[2]];
  // Express t in A's frame
  const t = [
    tWorld[0] * A[0][0] + tWorld[1] * A[0][1] + tWorld[2] * A[0][2],
    tWorld[0] * A[1][0] + tWorld[1] * A[1][1] + tWorld[2] * A[1][2],
    tWorld[0] * A[2][0] + tWorld[1] * A[2][1] + tWorld[2] * A[2][2],
  ];

  // R[i][j] = A[i] . B[j]
  const R: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const AbsR: number[][] = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const d = A[i][0] * B[j][0] + A[i][1] * B[j][1] + A[i][2] * B[j][2];
      R[i][j] = d;
      AbsR[i][j] = Math.abs(d) + eps;
    }
  }

  // Test axes L = A0, A1, A2
  for (let i = 0; i < 3; i++) {
    const ra = aExt[i];
    const rb = bExt[0] * AbsR[i][0] + bExt[1] * AbsR[i][1] + bExt[2] * AbsR[i][2];
    if (Math.abs(t[i]) > ra + rb) return false;
  }

  // Test axes L = B0, B1, B2
  for (let j = 0; j < 3; j++) {
    const ra = aExt[0] * AbsR[0][j] + aExt[1] * AbsR[1][j] + aExt[2] * AbsR[2][j];
    const rb = bExt[j];
    const proj = Math.abs(t[0] * R[0][j] + t[1] * R[1][j] + t[2] * R[2][j]);
    if (proj > ra + rb) return false;
  }

  // Test 9 cross-product axes L = Ai x Bj
  // A0 x B0
  if (Math.abs(t[2] * R[1][0] - t[1] * R[2][0]) > aExt[1] * AbsR[2][0] + aExt[2] * AbsR[1][0] + bExt[1] * AbsR[0][2] + bExt[2] * AbsR[0][1]) return false;
  // A0 x B1
  if (Math.abs(t[2] * R[1][1] - t[1] * R[2][1]) > aExt[1] * AbsR[2][1] + aExt[2] * AbsR[1][1] + bExt[0] * AbsR[0][2] + bExt[2] * AbsR[0][0]) return false;
  // A0 x B2
  if (Math.abs(t[2] * R[1][2] - t[1] * R[2][2]) > aExt[1] * AbsR[2][2] + aExt[2] * AbsR[1][2] + bExt[0] * AbsR[0][1] + bExt[1] * AbsR[0][0]) return false;
  // A1 x B0
  if (Math.abs(t[0] * R[2][0] - t[2] * R[0][0]) > aExt[0] * AbsR[2][0] + aExt[2] * AbsR[0][0] + bExt[1] * AbsR[1][2] + bExt[2] * AbsR[1][1]) return false;
  // A1 x B1
  if (Math.abs(t[0] * R[2][1] - t[2] * R[0][1]) > aExt[0] * AbsR[2][1] + aExt[2] * AbsR[0][1] + bExt[0] * AbsR[1][2] + bExt[2] * AbsR[1][0]) return false;
  // A1 x B2
  if (Math.abs(t[0] * R[2][2] - t[2] * R[0][2]) > aExt[0] * AbsR[2][2] + aExt[2] * AbsR[0][2] + bExt[0] * AbsR[1][1] + bExt[1] * AbsR[1][0]) return false;
  // A2 x B0
  if (Math.abs(t[1] * R[0][0] - t[0] * R[1][0]) > aExt[0] * AbsR[1][0] + aExt[1] * AbsR[0][0] + bExt[1] * AbsR[2][2] + bExt[2] * AbsR[2][1]) return false;
  // A2 x B1
  if (Math.abs(t[1] * R[0][1] - t[0] * R[1][1]) > aExt[0] * AbsR[1][1] + aExt[1] * AbsR[0][1] + bExt[0] * AbsR[2][2] + bExt[2] * AbsR[2][0]) return false;
  // A2 x B2
  if (Math.abs(t[1] * R[0][2] - t[0] * R[1][2]) > aExt[0] * AbsR[1][2] + aExt[1] * AbsR[0][2] + bExt[0] * AbsR[2][1] + bExt[1] * AbsR[2][0]) return false;

  return true;
}

/**
 * Stage 1A (Sweep-and-Prune World AABB) + Stage 1B (15 軸 OBB SAT)
 */
export function findBroadPhaseCandidatePairs(
  instances: AssemblyComponentInstance[],
  prototypes: Record<string, AssemblyPartPrototype>,
  options: BroadPhaseOptions = {}
): BroadPhaseCandidatePair[] {
  const inflate = options.inflateMm ?? 0.05;
  const useObbSat = options.useObbSat ?? true;
  const scopeSet = options.scopeIds && options.scopeIds.length > 0 ? new Set(options.scopeIds) : null;

  const items: BroadPhaseItem[] = [];
  for (const inst of instances) {
    if (inst.isSuppressed) continue;
    const hash = inst.contentHash ?? inst.partDocumentId;
    const proto = prototypes[hash];
    if (!proto) continue;
    items.push({
      instanceId: inst.instanceId,
      contentHash: hash,
      localBbox: proto.boundingBox,
      worldMatrix: inst.transformMatrix,
      worldAabb: computeWorldAabb(proto.boundingBox, inst.transformMatrix, inflate),
    });
  }

  // Sweep-and-Prune along X axis
  items.sort((a, b) => a.worldAabb.min.x - b.worldAabb.min.x);

  const pairs: BroadPhaseCandidatePair[] = [];
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    for (let j = i + 1; j < items.length; j++) {
      const b = items[j];
      if (b.worldAabb.min.x > a.worldAabb.max.x) break;
      if (scopeSet && !scopeSet.has(a.instanceId) && !scopeSet.has(b.instanceId)) continue;
      if (!aabbOverlaps(a.worldAabb, b.worldAabb)) continue;
      if (
        useObbSat &&
        !testObbSatOverlap(a.localBbox, a.worldMatrix, b.localBbox, b.worldMatrix, inflate)
      ) {
        continue;
      }
      pairs.push({
        instance1Id: a.instanceId,
        instance2Id: b.instanceId,
        contentHash1: a.contentHash,
        contentHash2: b.contentHash,
      });
    }
  }

  return pairs;
}
