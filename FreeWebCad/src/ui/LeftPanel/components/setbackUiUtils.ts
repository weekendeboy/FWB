/**
 * 前端 3D 圓角頂點縮進 (Setback Fillet) 純資料幾何推算工具
 * File: FreeWebCad/src/ui/LeftPanel/components/setbackUiUtils.ts
 *
 * 嚴守 GEMINI.md 鐵律一＆三：100% 純 TypeScript 網格拓撲計算，絕不匯入 OpenCASCADE WASM。
 */

import type { TopoSubShapeRef } from '../../../types/tnp';
import type { TransferableMeshPayload } from '../../../types/worker-rpc';
import type { Vector3D } from '../../../types/math';
import {
  VARIABLE_SETBACK_UNLOCKED,
  type FilletRadiusProfileKind,
  type FilletSpecGuardInput,
  type FilletSpecGuardResult,
  type VariableFilletEdgeSpec,
} from '../../../types/features';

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

const RADIUS_EPS = 1e-6;
const STATION_EPS = 1e-6;
const SETBACK_OVERLAP_EPS = 1e-4;

/**
 * 將單條變半徑邊線規格分類為：
 * - `'ALONG_EDGE_VARIABLE'`：起終點半徑差 > 1e-6，或任一控制站點半徑與 startRadius 差 > 1e-6
 * - `'PER_EDGE_CONSTANT'`：startRadius === endRadius 且無異值控制站點（各邊分別固定常數半徑，如 R3 / R5 / R8）
 */
export function classifyFilletEdgeRadiusProfile(
  spec: VariableFilletEdgeSpec
): FilletRadiusProfileKind {
  if (Math.abs(spec.startRadius - spec.endRadius) > RADIUS_EPS) {
    return 'ALONG_EDGE_VARIABLE';
  }
  if (spec.controlPoints && spec.controlPoints.length > 0) {
    for (const cp of spec.controlPoints) {
      if (Math.abs(cp.radius - spec.startRadius) > RADIUS_EPS) {
        return 'ALONG_EDGE_VARIABLE';
      }
    }
  }
  return 'PER_EDGE_CONSTANT';
}

/**
 * 將整組變半徑邊線規格分類為 `'PER_EDGE_CONSTANT'` 或 `'ALONG_EDGE_VARIABLE'`。
 */
export function classifyFilletRadiusProfile(
  variableSpecs?: VariableFilletEdgeSpec[]
): FilletRadiusProfileKind {
  if (!variableSpecs || variableSpecs.length === 0) {
    return 'PER_EDGE_CONSTANT';
  }
  return variableSpecs.some(
    (spec) => classifyFilletEdgeRadiusProfile(spec) === 'ALONG_EDGE_VARIABLE'
  )
    ? 'ALONG_EDGE_VARIABLE'
    : 'PER_EDGE_CONSTANT';
}

/**
 * 判斷單條變半徑邊線規格是否為「同邊真變半徑」。
 * 若 startRadius === endRadius 且無異值控制站點（例如各邊分別固定 R3 / R5 / R8），
 * 屬於「每邊固定常數半徑」（回傳 false），可繼續合法搭配退縮接角。
 */
export function isTrueAlongEdgeVariableSpec(spec: VariableFilletEdgeSpec): boolean {
  return classifyFilletEdgeRadiusProfile(spec) === 'ALONG_EDGE_VARIABLE';
}

/**
 * 判斷變半徑規格陣列中是否包含至少一條「同邊真變半徑」
 */
export function hasTrueAlongEdgeVariableSpecs(
  variableSpecs?: VariableFilletEdgeSpec[]
): boolean {
  return classifyFilletRadiusProfile(variableSpecs) === 'ALONG_EDGE_VARIABLE';
}

function getEdgeCanonicalKey(edgeRef: TopoSubShapeRef): string {
  if (edgeRef.sourceFeatureId) {
    return `${edgeRef.sourceFeatureId}:${edgeRef.localIndex}`;
  }
  return edgeRef.persistentId;
}

function lookupEdgeLength(
  edgeRef: TopoSubShapeRef,
  edgeLengths?: Record<string, number> | ReadonlyMap<string, number>
): number | undefined {
  const canonical = getEdgeCanonicalKey(edgeRef);
  if (edgeLengths) {
    let found: number | undefined;
    if (typeof (edgeLengths as ReadonlyMap<string, number>).get === 'function') {
      const map = edgeLengths as ReadonlyMap<string, number>;
      found = map.get(edgeRef.persistentId) ?? map.get(canonical);
    } else {
      const rec = edgeLengths as Record<string, number>;
      found = rec[edgeRef.persistentId] ?? rec[canonical];
    }
    if (typeof found === 'number' && Number.isFinite(found) && found > 0) {
      return found;
    }
  }
  const fpLen = edgeRef.fingerprint?.areaOrLength;
  if (typeof fpLen === 'number' && Number.isFinite(fpLen) && fpLen > 0) {
    return fpLen;
  }
  return undefined;
}

/**
 * 共用純函式驗證器（UI Controller / Preview Effect / makeFilletChamfer.ts 統一呼叫）：
 * 1. 明確攔截「同邊真變半徑＋退縮接角」組合（禁止無聲降級）
 * 2. 檢查非正值／非有限值（半徑、站點半徑、退縮距離）
 * 3. 檢查控制站點 u 越界（不在 (0, 1) 開區間）、重複站點與未嚴格遞增
 * 4. 檢查同頂點同邊重複退縮，以及同邊兩端退縮距離重疊 (d1 + d2 >= edgeLength - 1e-4)
 */
export function validateFilletSpecGuard(
  input: FilletSpecGuardInput
): FilletSpecGuardResult {
  const variableSpecs = input.variableSpecs ?? [];
  const setbackVertices = input.setbackVertices ?? [];
  const variableSetbackUnlocked =
    input.variableSetbackUnlocked ?? VARIABLE_SETBACK_UNLOCKED;

  // 1. 同邊真變半徑＋退縮接角明確攔截（F01 驗收通過前停用；每邊固定不同常數半徑允許放行）
  if (
    !variableSetbackUnlocked &&
    setbackVertices.length > 0 &&
    hasTrueAlongEdgeVariableSpecs(variableSpecs)
  ) {
    return {
      valid: false,
      code: 'UNSUPPORTED_VARIABLE_RADIUS_WITH_SETBACK',
      message:
        '同邊變半徑與退縮接角組合尚未啟用（F01 驗收通過前已停用；每邊固定常數半徑仍可搭配退縮接角）。',
    };
  }

  // 2. 檢查非正值 / 非有限值
  if (input.radius !== undefined && (!Number.isFinite(input.radius) || input.radius <= 0)) {
    return {
      valid: false,
      code: 'INVALID_NON_POSITIVE_VALUE',
      message: `圓角半徑 (radius) 必須為大於 0 之有限正數（目前為 ${input.radius} mm）。`,
    };
  }

  for (let i = 0; i < variableSpecs.length; i++) {
    const spec = variableSpecs[i];
    if (!Number.isFinite(spec.startRadius) || spec.startRadius <= 0) {
      return {
        valid: false,
        code: 'INVALID_NON_POSITIVE_VALUE',
        message: `變化半徑圓角第 ${i + 1} 條邊線起點半徑 (startRadius) 必須為大於 0 之有限正數（目前為 ${spec.startRadius} mm）。`,
      };
    }
    if (!Number.isFinite(spec.endRadius) || spec.endRadius <= 0) {
      return {
        valid: false,
        code: 'INVALID_NON_POSITIVE_VALUE',
        message: `變化半徑圓角第 ${i + 1} 條邊線終點半徑 (endRadius) 必須為大於 0 之有限正數（目前為 ${spec.endRadius} mm）。`,
      };
    }

    const cps = spec.controlPoints ?? [];
    for (let k = 0; k < cps.length; k++) {
      const cp = cps[k];
      if (!Number.isFinite(cp.radius) || cp.radius <= 0) {
        return {
          valid: false,
          code: 'INVALID_NON_POSITIVE_VALUE',
          message: `變化半徑圓角第 ${i + 1} 條邊線控制站點 #${k + 1} 半徑必須為大於 0 之有限正數（目前為 ${cp.radius} mm）。`,
        };
      }
    }
  }

  for (let vIdx = 0; vIdx < setbackVertices.length; vIdx++) {
    const sv = setbackVertices[vIdx];
    for (const ed of sv.edgeDistances) {
      if (!Number.isFinite(ed.setbackDistance) || ed.setbackDistance <= 0) {
        return {
          valid: false,
          code: 'INVALID_NON_POSITIVE_VALUE',
          message: `頂點 <${sv.vertexRef.localIndex}> 邊線 <${ed.edgeRef.localIndex}> 退縮距離必須為大於 0 之有限正數（目前為 ${ed.setbackDistance} mm）。`,
        };
      }
    }
  }

  // 3. 檢查控制站點參數 u：嚴格位於 (0, 1)、不可重複、必須嚴格遞增
  for (let i = 0; i < variableSpecs.length; i++) {
    const cps = variableSpecs[i].controlPoints ?? [];
    for (let k = 0; k < cps.length; k++) {
      const u = cps[k].u;
      if (!Number.isFinite(u) || u <= 0 || u >= 1) {
        return {
          valid: false,
          code: 'INVALID_CONTROL_POINT_STATIONS',
          message: `變化半徑圓角控制站點比例 u 必須嚴格介於 (0, 1) 開區間內（目前為 ${u}）。`,
        };
      }
      if (k > 0) {
        const prevU = cps[k - 1].u;
        if (Math.abs(u - prevU) <= STATION_EPS) {
          return {
            valid: false,
            code: 'INVALID_CONTROL_POINT_STATIONS',
            message: `變化半徑圓角控制站點比例 u 不可重複（站點 #${k} 與 #${k + 1} 皆接近 ${u}）。`,
          };
        }
        if (u <= prevU) {
          return {
            valid: false,
            code: 'INVALID_CONTROL_POINT_STATIONS',
            message: `變化半徑圓角控制站點比例 u 必須嚴格遞增（站點 #${k} 為 ${prevU}，站點 #${k + 1} 為 ${u}）。`,
          };
        }
      }
    }
  }

  // 4. 檢查退縮設定重複與兩端距離重疊
  const edgeAccumulators = new Map<
    string,
    Array<{
      vertexKey: string;
      vertexLocalIndex: number;
      edgeLocalIndex: number;
      edgeRef: TopoSubShapeRef;
      distance: number;
    }>
  >();

  for (const sv of setbackVertices) {
    const vertexKey = sv.vertexRef.persistentId || `v:${sv.vertexRef.localIndex}`;
    const seenEdgesInVertex = new Set<string>();

    for (const ed of sv.edgeDistances) {
      const edgeKey = getEdgeCanonicalKey(ed.edgeRef);
      if (seenEdgesInVertex.has(edgeKey)) {
        return {
          valid: false,
          code: 'SETBACK_OVERLAP_OR_DUPLICATE',
          message: `頂點 <${sv.vertexRef.localIndex}> 對邊線 <${ed.edgeRef.localIndex}> 重複設定退縮距離。`,
        };
      }
      seenEdgesInVertex.add(edgeKey);

      const list = edgeAccumulators.get(edgeKey);
      const entry = {
        vertexKey,
        vertexLocalIndex: sv.vertexRef.localIndex,
        edgeLocalIndex: ed.edgeRef.localIndex,
        edgeRef: ed.edgeRef,
        distance: ed.setbackDistance,
      };
      if (list) {
        list.push(entry);
      } else {
        edgeAccumulators.set(edgeKey, [entry]);
      }
    }
  }

  for (const entries of edgeAccumulators.values()) {
    const distinctVertices = new Set(entries.map((e) => e.vertexKey));
    const edgeRef = entries[0].edgeRef;
    const edgeLength = lookupEdgeLength(edgeRef, input.edgeLengths);
    if (edgeLength === undefined) continue;

    const totalDistance = entries.reduce((sum, e) => sum + e.distance, 0);
    if (totalDistance >= edgeLength - SETBACK_OVERLAP_EPS) {
      return {
        valid: false,
        code: 'SETBACK_OVERLAP_OR_DUPLICATE',
        message:
          distinctVertices.size >= 2
            ? `邊線 <${entries[0].edgeLocalIndex}> 兩端退縮距離總和 (${totalDistance.toFixed(2)} mm) 重疊或超過邊長 (${edgeLength.toFixed(2)} mm)。`
            : `頂點 <${entries[0].vertexLocalIndex}> 邊線 <${entries[0].edgeLocalIndex}> 退縮距離 (${totalDistance.toFixed(2)} mm) 大於或等於邊長 (${edgeLength.toFixed(2)} mm)。`,
      };
    }
  }

  return { valid: true };
}
