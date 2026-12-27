/**
 * 剛體叢集約簡 (Rigid Cluster Reduction, RCR)
 * File: FreeWebCad/src/workers/assembly/rigidClusterReduction.ts
 *
 * 將圖內由相容 LOCK 結合鎖死之元件摺疊為單一超級剛體 (Super-Body)：
 * - 遇到與既有叢集姿態或兩個固定件衝突之 LOCK 邊時，保留該邊不摺疊，交由 LM + SVD 精準定位衝突。
 * - 純 TS、零 WASM，可在 60 FPS 拖曳前大幅削減未知數維度。
 */

import type { AssemblyDatumEntity, AssemblyMate, MateTarget } from '../../types/assembly';
import {
  fromVec3,
  logSO3,
  mat3Identity,
  mat3Mul,
  mat3MulVec,
  mat3Transpose,
  quatToMat3,
  toVec3,
  vec3Add,
  vec3Norm,
  vec3Sub,
  type Mat3,
  type Vec3,
} from './so3Math';
import type { BodyPoseState } from './mateResiduals';

export interface RigidTransformOffset {
  /** Member origin expressed in cluster root frame: p_member = p_root + R_root * tRel */
  tRel: Vec3;
  /** Member rotation expressed in cluster root frame: R_member = R_root * RRel */
  RRel: Mat3;
}

export interface RigidCluster {
  clusterId: string;
  rootBodyId: string;
  isFixed: boolean;
  memberIds: string[];
  memberOffsets: Map<string, RigidTransformOffset>;
}

export interface RigidClusterReductionResult {
  clusters: RigidCluster[];
  bodyToClusterId: Map<string, string>;
  bodyToOffset: Map<string, RigidTransformOffset>;
  collapsedMateIds: Set<string>;
  reducedMates: AssemblyMate[];
  clusterBodyMap: Map<string, BodyPoseState>;
  clusterOrder: string[];
}

function composeOffset(a: RigidTransformOffset, b: RigidTransformOffset): RigidTransformOffset {
  return {
    tRel: vec3Add(a.tRel, mat3MulVec(a.RRel, b.tRel)),
    RRel: mat3Mul(a.RRel, b.RRel),
  };
}

function invertOffset(a: RigidTransformOffset): RigidTransformOffset {
  const RT = mat3Transpose(a.RRel);
  const neg = mat3MulVec(RT, a.tRel);
  return {
    tRel: [-neg[0], -neg[1], -neg[2]],
    RRel: RT,
  };
}

function offsetsAgree(
  a: RigidTransformOffset,
  b: RigidTransformOffset,
  posTol = 1e-4,
  rotTol = 1e-4
): boolean {
  const dp = vec3Norm(vec3Sub(a.tRel, b.tRel));
  if (dp > posTol) return false;
  const rErr = mat3Mul(mat3Transpose(a.RRel), b.RRel);
  const wErr = logSO3(rErr);
  return vec3Norm(wErr) <= rotTol;
}

/**
 * 將零件局部幾何目標映射至所屬剛體叢集根座標系
 */
export function transformTargetToCluster(
  target: MateTarget,
  clusterRootId: string,
  offset: RigidTransformOffset
): MateTarget {
  const d = target.cachedLocalDatum;
  if (!d) {
    return {
      ...target,
      instanceId: clusterRootId,
    };
  }
  const newOrigin = vec3Add(offset.tRel, mat3MulVec(offset.RRel, toVec3(d.origin)));
  const mappedDatum: AssemblyDatumEntity = {
    ...d,
    origin: fromVec3(newOrigin),
    direction: d.direction ? fromVec3(mat3MulVec(offset.RRel, toVec3(d.direction))) : undefined,
    uDir: d.uDir ? fromVec3(mat3MulVec(offset.RRel, toVec3(d.uDir))) : undefined,
    vDir: d.vDir ? fromVec3(mat3MulVec(offset.RRel, toVec3(d.vDir))) : undefined,
    adjacentPlaneOrigin: d.adjacentPlaneOrigin
      ? fromVec3(vec3Add(offset.tRel, mat3MulVec(offset.RRel, toVec3(d.adjacentPlaneOrigin))))
      : undefined,
    adjacentPlaneNormal: d.adjacentPlaneNormal
      ? fromVec3(mat3MulVec(offset.RRel, toVec3(d.adjacentPlaneNormal)))
      : undefined,
  };
  return {
    ...target,
    instanceId: clusterRootId,
    cachedLocalDatum: mappedDatum,
  };
}

function mapTargetIfPresent(
  target: MateTarget | undefined,
  bodyToClusterId: Map<string, string>,
  bodyToOffset: Map<string, RigidTransformOffset>
): MateTarget | undefined {
  if (!target) return undefined;
  const cid = bodyToClusterId.get(target.instanceId);
  const off = bodyToOffset.get(target.instanceId);
  if (!cid || !off) return target;
  return transformTargetToCluster(target, cid, off);
}

/**
 * 建立剛體叢集約簡結果；保留所有不相容之 LOCK 邊以供 LM + SVD 衝突診斷
 */
export function buildRigidClusters(
  compIds: string[],
  compMates: AssemblyMate[],
  bodyMap: Map<string, BodyPoseState>
): RigidClusterReductionResult {
  // Per-node union-find storing offset relative to parent: p_x = p_parent + R_parent * offsetToParent[x]
  const parent = new Map<string, string>();
  const offsetToParent = new Map<string, RigidTransformOffset>();
  const hasFixedInSet = new Map<string, boolean>();
  const fixedRootOfSet = new Map<string, string>();

  for (const id of compIds) {
    const body = bodyMap.get(id)!;
    parent.set(id, id);
    offsetToParent.set(id, { tRel: [0, 0, 0], RRel: mat3Identity() });
    hasFixedInSet.set(id, body.isFixed);
    if (body.isFixed) {
      fixedRootOfSet.set(id, id);
    }
  }

  const find = (x: string): { root: string; offset: RigidTransformOffset } => {
    const p = parent.get(x)!;
    if (p === x) {
      return { root: x, offset: { tRel: [0, 0, 0], RRel: mat3Identity() } };
    }
    const up = find(p);
    const local = offsetToParent.get(x)!;
    const composed = composeOffset(up.offset, local);
    parent.set(x, up.root);
    offsetToParent.set(x, composed);
    return { root: up.root, offset: composed };
  };

  const collapsedMateIds = new Set<string>();
  const lockMates = compMates.filter((m) => !m.isSuppressed && m.type === 'LOCK');

  for (const m of lockMates) {
    const idA = m.entity1.instanceId;
    const idB = m.entity2.instanceId;
    if (!parent.has(idA) || !parent.has(idB)) continue;

    const edgeAB: RigidTransformOffset = {
      tRel: m.lockedRelPos ? toVec3(m.lockedRelPos) : [0, 0, 0],
      RRel: m.lockedRelRot ? quatToMat3(m.lockedRelRot) : mat3Identity(),
    };

    const fA = find(idA);
    const fB = find(idB);

    if (fA.root === fB.root) {
      // Already in same cluster — check loop consistency
      const expectedB = composeOffset(fA.offset, edgeAB);
      if (offsetsAgree(fB.offset, expectedB)) {
        collapsedMateIds.add(m.id);
      }
      // Otherwise leave uncollapsed so SVD reports conflict!
      continue;
    }

    const fixedA = hasFixedInSet.get(fA.root) ?? false;
    const fixedB = hasFixedInSet.get(fB.root) ?? false;

    if (fixedA && fixedB) {
      // Check if two fixed roots agree with edgeAB given their fixed world poses
      const rABody = bodyMap.get(fA.root)!;
      const rBBody = bodyMap.get(fB.root)!;
      const invRA = mat3Transpose(rABody.R);
      const worldRel: RigidTransformOffset = {
        tRel: mat3MulVec(invRA, vec3Sub(rBBody.p, rABody.p)),
        RRel: mat3Mul(invRA, rBBody.R),
      };
      const impliedRootB = composeOffset(composeOffset(fA.offset, edgeAB), invertOffset(fB.offset));
      if (offsetsAgree(worldRel, impliedRootB)) {
        collapsedMateIds.add(m.id);
      }
      continue;
    }

    // Merge non-fixed root into fixed root (or rootB into rootA)
    if (fixedB && !fixedA) {
      // Make fB.root the parent of fA.root
      // fA.offset * edgeAB = rootA->B, so rootA->rootB = fA.offset * edgeAB * inv(fB.offset)
      // rootB->rootA = fB.offset * inv(edgeAB) * inv(fA.offset)
      const rootBToRootA = composeOffset(
        composeOffset(fB.offset, invertOffset(edgeAB)),
        invertOffset(fA.offset)
      );
      parent.set(fA.root, fB.root);
      offsetToParent.set(fA.root, rootBToRootA);
      collapsedMateIds.add(m.id);
    } else {
      // Make fA.root the parent of fB.root
      const rootAToRootB = composeOffset(
        composeOffset(fA.offset, edgeAB),
        invertOffset(fB.offset)
      );
      parent.set(fB.root, fA.root);
      offsetToParent.set(fB.root, rootAToRootB);
      collapsedMateIds.add(m.id);
    }
  }

  // Group members by root
  const clusterMembers = new Map<string, string[]>();
  const bodyToClusterId = new Map<string, string>();
  const bodyToOffset = new Map<string, RigidTransformOffset>();

  for (const id of compIds) {
    const f = find(id);
    const list = clusterMembers.get(f.root) ?? [];
    list.push(id);
    clusterMembers.set(f.root, list);
    bodyToClusterId.set(id, f.root);
    bodyToOffset.set(id, f.offset);
  }

  const clusters: RigidCluster[] = [];
  const clusterBodyMap = new Map<string, BodyPoseState>();
  const clusterOrder: string[] = [];

  for (const [rootId, memberIds] of clusterMembers.entries()) {
    const rootBody = bodyMap.get(rootId)!;
    const isFixed = memberIds.some((mid) => bodyMap.get(mid)?.isFixed);
    const memberOffsets = new Map<string, RigidTransformOffset>();
    for (const mid of memberIds) {
      memberOffsets.set(mid, bodyToOffset.get(mid)!);
    }
    clusters.push({
      clusterId: rootId,
      rootBodyId: rootId,
      isFixed,
      memberIds,
      memberOffsets,
    });
    clusterOrder.push(rootId);
    clusterBodyMap.set(rootId, {
      instanceId: rootId,
      p: [rootBody.p[0], rootBody.p[1], rootBody.p[2]],
      R: [...rootBody.R] as Mat3,
      isFixed,
      freeIndex: -1,
    });
  }

  // Map all non-collapsed mates into cluster space
  const reducedMates: AssemblyMate[] = [];
  for (const m of compMates) {
    if (m.isSuppressed || collapsedMateIds.has(m.id)) continue;
    const entity1 = mapTargetIfPresent(m.entity1, bodyToClusterId, bodyToOffset)!;
    const entity2 = mapTargetIfPresent(m.entity2, bodyToClusterId, bodyToOffset)!;
    reducedMates.push({
      ...m,
      entity1,
      entity2,
      entity1Secondary: mapTargetIfPresent(m.entity1Secondary, bodyToClusterId, bodyToOffset),
      entity2Secondary: mapTargetIfPresent(m.entity2Secondary, bodyToClusterId, bodyToOffset),
      symmetryPlane: mapTargetIfPresent(m.symmetryPlane, bodyToClusterId, bodyToOffset),
    });
  }

  return {
    clusters,
    bodyToClusterId,
    bodyToOffset,
    collapsedMateIds,
    reducedMates,
    clusterBodyMap,
    clusterOrder,
  };
}

/**
 * 將已求解之叢集根姿態展開回填所有成員剛體
 */
export function expandClusterPoses(
  clusters: RigidCluster[],
  clusterBodyMap: Map<string, BodyPoseState>,
  bodyMap: Map<string, BodyPoseState>
): void {
  for (const cluster of clusters) {
    const rootState = clusterBodyMap.get(cluster.rootBodyId);
    if (!rootState) continue;
    for (const memberId of cluster.memberIds) {
      const memberState = bodyMap.get(memberId);
      const off = cluster.memberOffsets.get(memberId);
      if (!memberState || !off) continue;
      if (memberState.isFixed) continue;
      memberState.p = vec3Add(rootState.p, mat3MulVec(rootState.R, off.tRel));
      memberState.R = mat3Mul(rootState.R, off.RRel);
    }
  }
}
