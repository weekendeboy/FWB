/**
 * 連通分量拆解與無環開鏈解析快解 (Analytical Closed-Form Fast Path)
 * File: FreeWebCad/src/workers/assembly/analyticalFastPath.ts
 */

import type { AssemblyMate } from '../../types/assembly';
import {
  mat3Mul,
  mat3MulVec,
  quatToMat3,
  toVec3,
  vec3Add,
  vec3Sub,
} from './so3Math';
import type { BodyPoseState } from './mateResiduals';

/**
 * 並查集 (Union-Find) 拆解約束圖之連通分量
 */
export function findConnectedComponents(
  instanceIds: string[],
  mates: AssemblyMate[]
): string[][] {
  const parent = new Map<string, string>();
  for (const id of instanceIds) parent.set(id, id);

  const find = (x: string): string => {
    let root = x;
    while (parent.get(root) !== root) {
      root = parent.get(root)!;
    }
    let cur = x;
    while (parent.get(cur) !== root) {
      const nxt = parent.get(cur)!;
      parent.set(cur, root);
      cur = nxt;
    }
    return root;
  };

  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  for (const mate of mates) {
    if (mate.isSuppressed) continue;
    const a = mate.entity1.instanceId;
    const b = mate.entity2.instanceId;
    if (parent.has(a) && parent.has(b)) {
      union(a, b);
    }
    const c = mate.symmetryPlane?.instanceId;
    if (c && parent.has(a) && parent.has(c)) {
      union(a, c);
    }
  }

  const groups = new Map<string, string[]>();
  for (const id of instanceIds) {
    const r = find(id);
    const list = groups.get(r) ?? [];
    list.push(id);
    groups.set(r, list);
  }
  return Array.from(groups.values());
}

/**
 * 若單一連通分量為由固定件為根之無環 LOCK 鏈，直接以 BFS 閉式單趟求解 (零迭代)。
 * 回傳 true 表示已完全解析求解，無需啟動 LM。
 */
export function trySolveAcyclicLockFastPath(
  componentIds: string[],
  activeMates: AssemblyMate[],
  bodyMap: Map<string, BodyPoseState>
): boolean {
  const compSet = new Set(componentIds);
  const compMates = activeMates.filter(
    (m) =>
      !m.isSuppressed &&
      compSet.has(m.entity1.instanceId) &&
      compSet.has(m.entity2.instanceId)
  );
  if (compMates.length === 0) return true;

  // 若含有非 LOCK 結合，交由 LM 統一求解
  if (!compMates.every((m) => m.type === 'LOCK')) return false;

  const fixedRoots = componentIds.filter((id) => bodyMap.get(id)?.isFixed);
  if (fixedRoots.length !== 1) return false;
  if (compMates.length !== componentIds.length - 1) return false;

  const adj = new Map<string, Array<{ next: string; mate: AssemblyMate; forward: boolean }>>();
  for (const id of componentIds) adj.set(id, []);
  for (const m of compMates) {
    adj.get(m.entity1.instanceId)?.push({ next: m.entity2.instanceId, mate: m, forward: true });
    adj.get(m.entity2.instanceId)?.push({ next: m.entity1.instanceId, mate: m, forward: false });
  }

  const visited = new Set<string>(fixedRoots);
  const queue = [...fixedRoots];
  while (queue.length > 0) {
    const curId = queue.shift()!;
    const curBody = bodyMap.get(curId)!;
    for (const edge of adj.get(curId) ?? []) {
      if (visited.has(edge.next)) continue;
      const nextBody = bodyMap.get(edge.next)!;
      const tRel = edge.mate.lockedRelPos ? toVec3(edge.mate.lockedRelPos) : ([0, 0, 0] as [number, number, number]);
      const RRel = edge.mate.lockedRelRot
        ? quatToMat3(edge.mate.lockedRelRot)
        : ([1, 0, 0, 0, 1, 0, 0, 0, 1] as const);

      if (edge.forward) {
        nextBody.R = mat3Mul(curBody.R, [
          RRel[0], RRel[1], RRel[2],
          RRel[3], RRel[4], RRel[5],
          RRel[6], RRel[7], RRel[8],
        ]);
        nextBody.p = vec3Add(curBody.p, mat3MulVec(curBody.R, tRel));
      } else {
        const RRelT: [number, number, number, number, number, number, number, number, number] = [
          RRel[0], RRel[3], RRel[6],
          RRel[1], RRel[4], RRel[7],
          RRel[2], RRel[5], RRel[8],
        ];
        nextBody.R = mat3Mul(curBody.R, RRelT);
        nextBody.p = vec3Sub(curBody.p, mat3MulVec(nextBody.R, tRel));
      }

      visited.add(edge.next);
      queue.push(edge.next);
    }
  }

  return visited.size === componentIds.length;
}
