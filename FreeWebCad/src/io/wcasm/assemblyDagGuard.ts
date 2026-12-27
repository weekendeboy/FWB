/**
 * 組合件多層子組裝 DAG 循環參照防護 (三色 DFS)
 * File: FreeWebCad/src/io/wcasm/assemblyDagGuard.ts
 *
 * 對 G_ref = (V_doc, E_ref) 執行標準 White/Gray/Black 三色深度優先搜尋，
 * 防止 SubA -> SubB -> SubA 或更深層循環參照造成無限遞迴或記憶體溢位。
 */

import type { Matrix4x4 } from '../../types/math';
import { IDENTITY_MATRIX4X4, multiplyMatrix4x4 } from '../../utils/assemblyMath';

export type AssemblyReferenceGraph = Map<string, string[]>;

export interface CycleCheckResult {
  hasCycle: boolean;
  cyclePath: string[];
}

const WHITE = 0;
const GRAY = 1;
const BLACK = 2;

export function detectAssemblyReferenceCycle(
  graph: AssemblyReferenceGraph | Record<string, string[]>
): CycleCheckResult {
  const adj: AssemblyReferenceGraph =
    graph instanceof Map ? graph : new Map(Object.entries(graph));

  const nodes = new Set<string>();
  for (const [parent, children] of adj.entries()) {
    nodes.add(parent);
    for (const child of children) {
      nodes.add(child);
    }
  }

  const color = new Map<string, number>();
  const stack: string[] = [];

  const dfs = (u: string): CycleCheckResult | null => {
    color.set(u, GRAY);
    stack.push(u);

    const neighbors = adj.get(u) ?? [];
    for (const v of neighbors) {
      const c = color.get(v) ?? WHITE;
      if (c === GRAY) {
        const startIdx = stack.indexOf(v);
        const cyclePath = [...stack.slice(startIdx), v];
        return { hasCycle: true, cyclePath };
      }
      if (c === WHITE) {
        const res = dfs(v);
        if (res) return res;
      }
    }

    stack.pop();
    color.set(u, BLACK);
    return null;
  };

  for (const node of nodes) {
    if ((color.get(node) ?? WHITE) === WHITE) {
      const res = dfs(node);
      if (res) return res;
    }
  }

  return { hasCycle: false, cyclePath: [] };
}

export function assertNoAssemblyCycle(
  graph: AssemblyReferenceGraph | Record<string, string[]>,
  parentId: string,
  childId: string
): void {
  const copy: AssemblyReferenceGraph = new Map();
  const entries = graph instanceof Map ? graph.entries() : Object.entries(graph);
  for (const [k, v] of entries) {
    copy.set(k, [...v]);
  }
  const list = copy.get(parentId) ?? [];
  list.push(childId);
  copy.set(parentId, list);

  const check = detectAssemblyReferenceCycle(copy);
  if (check.hasCycle) {
    throw new Error(
      `Assembly cycle reference detected: ${check.cyclePath.join(' -> ')}`
    );
  }
}

/**
 * 沿 instancePath 由根至葉連乘計算世界變換矩陣 M_world = M_0 * M_1 * ... * M_d
 */
export function computeWorldTransformAlongPath(localMatrices: Matrix4x4[]): Matrix4x4 {
  let acc: Matrix4x4 = [...IDENTITY_MATRIX4X4] as Matrix4x4;
  for (const local of localMatrices) {
    acc = multiplyMatrix4x4(acc, local);
  }
  return acc;
}
