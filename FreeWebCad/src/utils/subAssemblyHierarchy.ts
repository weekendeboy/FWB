/**
 * 多層子組裝 DAG 階層計算、循環防護與求解器投影 (Rigid / Flexible)
 * File: FreeWebCad/src/utils/subAssemblyHierarchy.ts
 */

import type {
  AssemblyComponentInstance,
  AssemblyDocument,
  AssemblyMate,
  AssemblySubAssemblyNode,
} from '../types/assembly';
import type { Matrix4x4 } from '../types/math';
import {
  assertNoAssemblyCycle,
  computeWorldTransformAlongPath,
  detectAssemblyReferenceCycle,
  type CycleCheckResult,
} from '../io/wcasm/assemblyDagGuard';
import { IDENTITY_MATRIX4X4 } from './assemblyMath';
import {
  mat3Mul,
  mat3MulTransposeVec,
  mat3ToQuat,
  mat3Transpose,
  quatToMat3,
  toVec3,
  vec3Sub,
} from '../workers/assembly/so3Math';

export interface SubAssemblySolverProjection {
  activeInstances: AssemblyComponentInstance[];
  activeMates: AssemblyMate[];
  syntheticRigidMateIds: string[];
  suppressedInstanceIds: string[];
  drivenPatternInstanceIds: string[];
}

export function buildAssemblyReferenceGraph(
  doc: Pick<AssemblyDocument, 'id' | 'instances' | 'subAssemblies'>
): Record<string, string[]> {
  const graph: Record<string, string[]> = {};
  const rootChildren = new Set<string>();

  for (const sub of doc.subAssemblies) {
    if (!sub.parentSubAssemblyId) {
      rootChildren.add(sub.subAssemblyId);
    }
    const children = new Set<string>(sub.childSubAssemblyIds);
    for (const instId of sub.childInstanceIds) {
      const inst = doc.instances.find((i) => i.instanceId === instId);
      if (inst) {
        children.add(inst.partDocumentId);
      }
    }
    graph[sub.subAssemblyId] = Array.from(children);
  }

  for (const inst of doc.instances) {
    if (!inst.parentSubAssemblyId) {
      rootChildren.add(inst.partDocumentId);
    }
  }

  graph[doc.id] = Array.from(rootChildren);
  return graph;
}

export function checkSubAssemblyGraphCycle(
  doc: Pick<AssemblyDocument, 'id' | 'instances' | 'subAssemblies'>
): CycleCheckResult {
  const graph = buildAssemblyReferenceGraph(doc);
  return detectAssemblyReferenceCycle(graph);
}

export function validateSubAssemblyLink(
  doc: Pick<AssemblyDocument, 'id' | 'instances' | 'subAssemblies'>,
  parentSubId: string,
  childSubId: string
): void {
  const graph = buildAssemblyReferenceGraph(doc);
  assertNoAssemblyCycle(graph, parentSubId, childSubId);
}

export function computeInstancePath(
  subAssemblies: Record<string, AssemblySubAssemblyNode>,
  instance: AssemblyComponentInstance
): string[] {
  const path: string[] = [instance.instanceId];
  const visited = new Set<string>([instance.instanceId]);
  let cursor = instance.parentSubAssemblyId;

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    path.unshift(cursor);
    cursor = subAssemblies[cursor]?.parentSubAssemblyId;
  }
  return path;
}

export function computeSubAssemblyPath(
  subAssemblies: Record<string, AssemblySubAssemblyNode>,
  subAssemblyId: string
): string[] {
  const path: string[] = [];
  const visited = new Set<string>();
  let cursor: string | undefined = subAssemblyId;

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    path.unshift(cursor);
    cursor = subAssemblies[cursor]?.parentSubAssemblyId;
  }
  return path;
}

/**
 * 沿 instancePath 由根至葉連乘計算世界變換矩陣 M_world = M_local,0 * ... * M_local,d
 */
export function computeWorldTransformFromPath(
  subAssemblies: Record<string, AssemblySubAssemblyNode>,
  instance: AssemblyComponentInstance
): Matrix4x4 {
  const localMatrices: Matrix4x4[] = [];
  const visited = new Set<string>();
  let cursor = instance.parentSubAssemblyId;

  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const sub = subAssemblies[cursor];
    if (!sub) break;
    localMatrices.unshift(sub.transformMatrix ?? IDENTITY_MATRIX4X4);
    cursor = sub.parentSubAssemblyId;
  }

  localMatrices.push(instance.transformMatrix);
  return computeWorldTransformAlongPath(localMatrices);
}

export function isInstanceEffectivelySuppressed(
  subAssemblies: Record<string, AssemblySubAssemblyNode>,
  instance: AssemblyComponentInstance
): boolean {
  if (instance.isSuppressed) return true;
  const visited = new Set<string>();
  let cursor = instance.parentSubAssemblyId;
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const sub = subAssemblies[cursor];
    if (!sub) break;
    if (sub.isSuppressed) return true;
    cursor = sub.parentSubAssemblyId;
  }
  return false;
}

export function collectSubAssemblyLeafInstanceIds(
  subAssemblyId: string,
  subAssemblies: Record<string, AssemblySubAssemblyNode>,
  instances: Record<string, AssemblyComponentInstance>
): string[] {
  const result = new Set<string>();
  const visitedSubs = new Set<string>();

  const walk = (subId: string): void => {
    if (visitedSubs.has(subId)) return;
    visitedSubs.add(subId);
    const sub = subAssemblies[subId];
    if (!sub) return;
    for (const instId of sub.childInstanceIds) {
      if (instances[instId]) result.add(instId);
    }
    for (const inst of Object.values(instances)) {
      if (inst.parentSubAssemblyId === subId) {
        result.add(inst.instanceId);
      }
    }
    for (const childSubId of sub.childSubAssemblyIds) {
      walk(childSubId);
    }
    for (const maybeChild of Object.values(subAssemblies)) {
      if (maybeChild.parentSubAssemblyId === subId) {
        walk(maybeChild.subAssemblyId);
      }
    }
  };

  walk(subAssemblyId);
  return Array.from(result);
}

function buildSyntheticLockMate(
  anchor: AssemblyComponentInstance,
  member: AssemblyComponentInstance,
  subId: string
): AssemblyMate {
  const rA = quatToMat3(anchor.placement.rotation);
  const rB = quatToMat3(member.placement.rotation);
  const pA = toVec3(anchor.placement.position);
  const pB = toVec3(member.placement.position);
  const relPosArr = mat3MulTransposeVec(rA, vec3Sub(pB, pA));
  const relRot = mat3ToQuat(mat3Mul(mat3Transpose(rA), rB));

  const mateId = `__rigid_sub_${subId}_${anchor.instanceId}_${member.instanceId}`;
  return {
    id: mateId,
    name: `RigidLock(${subId})`,
    type: 'LOCK',
    entity1: {
      instanceId: anchor.instanceId,
      subShapeRef: {
        persistentId: mateId,
        subType: 'FACE',
        localIndex: 0,
        sourceFeatureId: anchor.partDocumentId,
        fingerprint: { areaOrLength: 1, centroid: { x: 0, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
      },
    },
    entity2: {
      instanceId: member.instanceId,
      subShapeRef: {
        persistentId: mateId,
        subType: 'FACE',
        localIndex: 0,
        sourceFeatureId: member.partDocumentId,
        fingerprint: { areaOrLength: 1, centroid: { x: 0, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
      },
    },
    isFlipped: false,
    isSuppressed: false,
    alignment: 'ALIGNED',
    status: 'OK',
    lockedRelPos: { x: relPosArr[0], y: relPosArr[1], z: relPosArr[2] },
    lockedRelRot: relRot,
  };
}

/**
 * 將多層子組裝投影至扁平化 6-DOF 求解視圖：
 * - 排除已抑制 (含祖先抑制) 與陣列從屬實例
 * - RIGID 子組裝合成內部虛擬 LOCK，由 RCR 自動折疊為單一剛體叢集
 * - FLEXIBLE 子組裝直接暴露葉實例與內部結合供全局聯動求解
 */
export function projectSubAssembliesForSolver(
  instancesInput: AssemblyComponentInstance[] | Record<string, AssemblyComponentInstance>,
  subAssembliesInput: AssemblySubAssemblyNode[] | Record<string, AssemblySubAssemblyNode>,
  matesInput: AssemblyMate[] | Record<string, AssemblyMate>
): SubAssemblySolverProjection {
  const instMap: Record<string, AssemblyComponentInstance> = {};
  const instList = Array.isArray(instancesInput) ? instancesInput : Object.values(instancesInput);
  for (const inst of instList) {
    instMap[inst.instanceId] = inst;
  }

  const subMap: Record<string, AssemblySubAssemblyNode> = {};
  const subList = Array.isArray(subAssembliesInput)
    ? subAssembliesInput
    : Object.values(subAssembliesInput);
  for (const sub of subList) {
    subMap[sub.subAssemblyId] = sub;
  }

  const mateList = Array.isArray(matesInput) ? matesInput : Object.values(matesInput);

  const activeInstances: AssemblyComponentInstance[] = [];
  const activeIdSet = new Set<string>();
  const suppressedInstanceIds: string[] = [];
  const drivenPatternInstanceIds: string[] = [];

  for (const inst of instList) {
    if (isInstanceEffectivelySuppressed(subMap, inst)) {
      suppressedInstanceIds.push(inst.instanceId);
      continue;
    }
    if (inst.isDrivenPatternInstance) {
      drivenPatternInstanceIds.push(inst.instanceId);
      continue;
    }
    activeInstances.push(inst);
    activeIdSet.add(inst.instanceId);
  }

  const activeMates: AssemblyMate[] = [];
  for (const mate of mateList) {
    if (mate.isSuppressed) continue;
    if (!activeIdSet.has(mate.entity1.instanceId) || !activeIdSet.has(mate.entity2.instanceId)) {
      continue;
    }
    if (
      mate.symmetryPlane &&
      !activeIdSet.has(mate.symmetryPlane.instanceId)
    ) {
      continue;
    }
    activeMates.push(mate);
  }

  const syntheticRigidMateIds: string[] = [];
  const processedPairs = new Set<string>();

  for (const sub of subList) {
    if (sub.mode !== 'RIGID' || sub.isSuppressed) continue;
    const leafIds = collectSubAssemblyLeafInstanceIds(sub.subAssemblyId, subMap, instMap).filter(
      (id) => activeIdSet.has(id)
    );
    if (leafIds.length < 2) continue;

    // 優先以固定葉實例作為剛性叢集錨點
    const anchorId = leafIds.find((id) => instMap[id]?.isFixed) ?? leafIds[0];
    const anchor = instMap[anchorId];
    if (!anchor) continue;

    // 若子組裝本身被鎖定在 RIGID 模式下，忽略其內部非剛性衝突結合
    const leafSet = new Set(leafIds);
    for (let i = activeMates.length - 1; i >= 0; i--) {
      const m = activeMates[i];
      if (
        !m.id.startsWith('__rigid_sub_') &&
        leafSet.has(m.entity1.instanceId) &&
        leafSet.has(m.entity2.instanceId)
      ) {
        activeMates.splice(i, 1);
      }
    }

    for (const memberId of leafIds) {
      if (memberId === anchorId) continue;
      const pairKey =
        anchorId < memberId ? `${anchorId}::${memberId}` : `${memberId}::${anchorId}`;
      if (processedPairs.has(pairKey)) continue;
      processedPairs.add(pairKey);

      const member = instMap[memberId];
      if (!member) continue;
      const lockMate = buildSyntheticLockMate(anchor, member, sub.subAssemblyId);
      activeMates.push(lockMate);
      syntheticRigidMateIds.push(lockMate.id);
    }
  }

  return {
    activeInstances,
    activeMates,
    syntheticRigidMateIds,
    suppressedInstanceIds,
    drivenPatternInstanceIds,
  };
}
