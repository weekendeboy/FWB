/**
 * 前端 3D 圓角頂點縮進 (Setback Fillet) 純資料幾何推算工具
 * File: FreeWebCad/src/ui/LeftPanel/components/setbackUiUtils.ts
 *
 * 嚴守 GEMINI.md 鐵律一＆三：100% 純 TypeScript 網格拓撲計算，絕不匯入 OpenCASCADE WASM。
 */

import type { TopoSubShapeRef } from '../../../types/tnp';
import type { TransferableMeshPayload } from '../../../types/worker-rpc';
import type { Vector3D } from '../../../types/math';

export interface IncidentEdgeCandidate {
  edgeRef: TopoSubShapeRef;
  tangentFromVertex: Vector3D;
  edgeLength: number;
}

/**
 * 自前端 TransferableMeshPayload 反查匯聚於指定頂點 (VERTEX) 之相連拓撲邊線，
 * 並計算每條邊自該頂點出發的單位切向量與總弧長。
 */
export function findIncidentEdgesForVertex(
  vertexRef: TopoSubShapeRef,
  meshPayloads: TransferableMeshPayload[],
  preferredEdgeRefs: TopoSubShapeRef[] = []
): IncidentEdgeCandidate[] {
  const payload =
    meshPayloads.find((p) => p.featureId === vertexRef.sourceFeatureId) ??
    meshPayloads[meshPayloads.length - 1];

  if (!payload) {
    return preferredEdgeRefs.map((edgeRef) => ({
      edgeRef,
      tangentFromVertex: edgeRef.fingerprint?.normalOrDirection ?? { x: 1, y: 0, z: 0 },
      edgeLength: edgeRef.fingerprint?.areaOrLength ?? 0,
    }));
  }

  let vx = vertexRef.fingerprint?.centroid?.x;
  let vy = vertexRef.fingerprint?.centroid?.y;
  let vz = vertexRef.fingerprint?.centroid?.z;

  const vBase = vertexRef.localIndex * 3;
  if (
    payload.vertexPositions &&
    vertexRef.localIndex >= 0 &&
    vBase + 2 < payload.vertexPositions.length
  ) {
    vx = payload.vertexPositions[vBase];
    vy = payload.vertexPositions[vBase + 1];
    vz = payload.vertexPositions[vBase + 2];
  }

  if (vx === undefined || vy === undefined || vz === undefined) {
    return preferredEdgeRefs.map((edgeRef) => ({
      edgeRef,
      tangentFromVertex: edgeRef.fingerprint?.normalOrDirection ?? { x: 1, y: 0, z: 0 },
      edgeLength: edgeRef.fingerprint?.areaOrLength ?? 0,
    }));
  }

  const segsByEdge = new Map<number, number[]>();
  const { edgePositions, edgeIdMap } = payload;
  const segCount = Math.min(edgeIdMap.length, Math.floor(edgePositions.length / 6));

  for (let s = 0; s < segCount; s++) {
    const edgeIdx = edgeIdMap[s];
    let list = segsByEdge.get(edgeIdx);
    if (!list) {
      list = [];
      segsByEdge.set(edgeIdx, list);
    }
    list.push(s);
  }

  const tol = 0.08; // mm (涵蓋線性離散化浮點誤差)
  const candidates: IncidentEdgeCandidate[] = [];

  for (const [edgeIdx, segIndices] of segsByEdge.entries()) {
    if (segIndices.length === 0) continue;

    let length = 0;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;

    for (const s of segIndices) {
      const o = s * 6;
      const x0 = edgePositions[o];
      const y0 = edgePositions[o + 1];
      const z0 = edgePositions[o + 2];
      const x1 = edgePositions[o + 3];
      const y1 = edgePositions[o + 4];
      const z1 = edgePositions[o + 5];
      length += Math.hypot(x1 - x0, y1 - y0, z1 - z0);
      sumX += (x0 + x1) * 0.5;
      sumY += (y0 + y1) * 0.5;
      sumZ += (z0 + z1) * 0.5;
    }

    const firstOff = segIndices[0] * 6;
    const lastOff = segIndices[segIndices.length - 1] * 6;

    const dStart = Math.hypot(
      edgePositions[firstOff] - vx,
      edgePositions[firstOff + 1] - vy,
      edgePositions[firstOff + 2] - vz
    );
    const dEnd = Math.hypot(
      edgePositions[lastOff + 3] - vx,
      edgePositions[lastOff + 4] - vy,
      edgePositions[lastOff + 5] - vz
    );

    if (dStart > tol && dEnd > tol) {
      continue;
    }

    let tx = 0;
    let ty = 0;
    let tz = 0;
    if (dStart <= dEnd) {
      tx = edgePositions[firstOff + 3] - edgePositions[firstOff];
      ty = edgePositions[firstOff + 4] - edgePositions[firstOff + 1];
      tz = edgePositions[firstOff + 5] - edgePositions[firstOff + 2];
    } else {
      tx = edgePositions[lastOff] - edgePositions[lastOff + 3];
      ty = edgePositions[lastOff + 1] - edgePositions[lastOff + 4];
      tz = edgePositions[lastOff + 2] - edgePositions[lastOff + 5];
    }
    const tMag = Math.hypot(tx, ty, tz) || 1;
    const tangentFromVertex: Vector3D = { x: tx / tMag, y: ty / tMag, z: tz / tMag };

    const existing = preferredEdgeRefs.find(
      (ref) =>
        ref.subType === 'EDGE' &&
        ref.localIndex === edgeIdx &&
        ref.sourceFeatureId === payload.featureId
    );

    const edgeRef: TopoSubShapeRef = existing ?? {
      persistentId: `${payload.featureId}:Edge:${edgeIdx}`,
      subType: 'EDGE',
      sourceFeatureId: payload.featureId,
      localIndex: edgeIdx,
      fingerprint: {
        areaOrLength: Number(length.toFixed(4)),
        centroid: {
          x: sumX / segIndices.length,
          y: sumY / segIndices.length,
          z: sumZ / segIndices.length,
        },
        normalOrDirection: tangentFromVertex,
        adjacentSubShapeHashes: [],
      },
    };

    candidates.push({
      edgeRef,
      tangentFromVertex,
      edgeLength: length,
    });
  }

  candidates.sort((a, b) => a.edgeRef.localIndex - b.edgeRef.localIndex);
  if (candidates.length === 0 && preferredEdgeRefs.length > 0) {
    return preferredEdgeRefs.map((edgeRef) => ({
      edgeRef,
      tangentFromVertex: edgeRef.fingerprint?.normalOrDirection ?? { x: 1, y: 0, z: 0 },
      edgeLength: edgeRef.fingerprint?.areaOrLength ?? 0,
    }));
  }
  return candidates;
}

/**
 * 依據圓角半徑與頂點匯聚邊夾角估算自然停止距離下限 d_i^min (mm)
 * 公式對齊 P0 Stage 6：s_{i,k} = (R_j + R_i * cos α) / sin α，
 * d_i^min = max_k(s_{i,k}) + 0.05 * max(R_i, R_j)
 */
export function estimateMinimumSetbackDistance(
  edgeIndexInGroup: number,
  candidates: IncidentEdgeCandidate[],
  getEdgeRadius: (edgeRef: TopoSubShapeRef) => number
): number {
  const self = candidates[edgeIndexInGroup];
  if (!self) return 0;

  const rSelf = Math.max(0.01, getEdgeRadius(self.edgeRef));
  if (candidates.length < 2) {
    return Number((rSelf * 1.05).toFixed(3));
  }

  let maxStop = rSelf;
  let maxRadiusPair = rSelf;

  for (let j = 0; j < candidates.length; j++) {
    if (j === edgeIndexInGroup) continue;
    const other = candidates[j];
    const rOther = Math.max(0.01, getEdgeRadius(other.edgeRef));
    maxRadiusPair = Math.max(maxRadiusPair, rOther);

    const t1 = self.tangentFromVertex;
    const t2 = other.tangentFromVertex;
    const dot = Math.max(-0.98, Math.min(0.98, t1.x * t2.x + t1.y * t2.y + t1.z * t2.z));
    const sinAlpha = Math.max(0.2, Math.sqrt(Math.max(0, 1 - dot * dot)));
    const s = (rOther + rSelf * dot) / sinAlpha;
    if (Number.isFinite(s) && s > maxStop) {
      maxStop = s;
    }
  }

  return Number((maxStop + 0.05 * maxRadiusPair).toFixed(3));
}
