/**
 * SolidWorks 轉換實體圖元 (Convert Entities) 投影工具
 * File: FreeWebCad/src/viewport/tools/ConvertEntitiesTool.ts
 *
 * 規格說明：
 * 1. 選取現有 3D 實體特徵的邊界線 (Edge)，投影至當前草圖基準面。
 * 2. 幾何重建：
 *    - 空間線段投影至草圖平面生成草圖直線 (Line)。
 *    - 空間圓形與圓弧投影至草圖平面生成圓 (Circle) 或圓弧 (Arc)。
 *    - 複雜空間曲線離散重建成平滑連續多段直線。
 * 3. 約束自動維護：
 *    - 自動為轉換出的草圖圖元建立固定約束 (Fixed Constraint) 以維持幾何穩定性。
 *    - 自動維護連續端點之重合約束 (Coincident Constraint)。
 */

import {
  SketchEntity,
  SketchConstraint,
} from '../../types/sketch';
import { Vector3D } from '../../types/math';
import {
  SketchPlaneDefinition,
  subVec,
  addVec,
  scaleVec,
  dotVec,
  crossVec,
  lengthVec,
} from '../../utils/sketchPlaneMath';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { SketchFeature } from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import {
  Edge3DData,
  arePointsCollinear,
  fitCircleOrArc,
  convertSingle3DEdgeToSketch,
  convert3DEdgesToSketch,
  projectOtherSketchEntitiesToPlane,
} from '../../utils/sketchProjection';

export {
  type Edge3DData,
  arePointsCollinear,
  fitCircleOrArc,
  convertSingle3DEdgeToSketch,
  convert3DEdgesToSketch,
  projectOtherSketchEntitiesToPlane,
};

/**
 * 從 TransferableMeshPayload 提取指定索引的 3D 邊線座標
 */
export function extractEdgesFromPayload(
  payload: TransferableMeshPayload,
  edgeIndices: number[]
): Edge3DData[] {
  const result: Edge3DData[] = [];
  const targetSet = new Set(edgeIndices);

  const pos = payload.edgePositions;
  const idMap = payload.edgeIdMap;
  const numSegments = idMap.length;

  // 依據 edgeIndex 分組邊線段
  const edgeSegmentsMap = new Map<number, Vector3D[]>();

  for (let i = 0; i < numSegments; i++) {
    const eIdx = idMap[i];
    if (targetSet.has(eIdx)) {
      if (!edgeSegmentsMap.has(eIdx)) {
        edgeSegmentsMap.set(eIdx, []);
      }
      const pts = edgeSegmentsMap.get(eIdx)!;
      const x0 = pos[i * 6 + 0];
      const y0 = pos[i * 6 + 1];
      const z0 = pos[i * 6 + 2];
      const x1 = pos[i * 6 + 3];
      const y1 = pos[i * 6 + 4];
      const z1 = pos[i * 6 + 5];

      if (pts.length === 0) {
        pts.push({ x: x0, y: y0, z: z0 });
      }
      pts.push({ x: x1, y: y1, z: z1 });
    }
  }

  edgeSegmentsMap.forEach((pts) => {
    if (pts.length >= 2) {
      result.push({ points: pts });
    }
  });

  return result;
}

/**
 * 計算三維空間點至三維線段 AB 之最短距離
 */
function pointToSegmentDistance3D(p: Vector3D, a: Vector3D, b: Vector3D): number {
  const ab = subVec(b, a);
  const ap = subVec(p, a);
  const lenSq = dotVec(ab, ab);
  if (lenSq < 1e-12) {
    return lengthVec(ap);
  }
  const t = Math.max(0, Math.min(1, dotVec(ap, ab) / lenSq));
  const proj = addVec(a, scaleVec(ab, t));
  return lengthVec(subVec(p, proj));
}

/**
 * 從 TransferableMeshPayload 提取指定 3D 表面 (faceLocalIndex) 的所有外圍與內孔周界邊線
 * 演算法：
 * 1. 掃描 faceIdMap 收集屬於 faceLocalIndex 的所有三角面，統計無向邊出現次數。
 * 2. 僅出現 1 次的半邊 (Half-Edge) 即為該面的真實周界邊線（包含外框與所有內部孔洞，內部共用對角線出現 2 次自動抵消）。
 * 3. 若 payload.edgePositions 具備與該面周界吻合之 B-Rep 拓撲邊線，優先回傳拓撲邊線；
 *    否則將周界半邊串接成封閉迴路並自動合併共線相鄰線段後回傳。
 */
export function extractFaceBoundaryEdgesFromPayload(
  payload: TransferableMeshPayload,
  faceLocalIndex: number
): Edge3DData[] {
  const { facePositions, faceIndices, faceIdMap, edgePositions, edgeIdMap } = payload;
  const numTriangles = faceIdMap.length;
  if (numTriangles === 0) return [];

  const vKey = (p: Vector3D): string =>
    `${Math.round(p.x * 1e4)}_${Math.round(p.y * 1e4)}_${Math.round(p.z * 1e4)}`;

  interface HalfEdge3D {
    start: Vector3D;
    end: Vector3D;
    startKey: string;
    endKey: string;
    undirKey: string;
  }

  const allHalfEdges: HalfEdge3D[] = [];
  const undirCounts = new Map<string, number>();

  for (let t = 0; t < numTriangles; t++) {
    if (faceIdMap[t] !== faceLocalIndex) continue;

    const i0 = faceIndices[t * 3];
    const i1 = faceIndices[t * 3 + 1];
    const i2 = faceIndices[t * 3 + 2];

    const p0: Vector3D = {
      x: facePositions[i0 * 3],
      y: facePositions[i0 * 3 + 1],
      z: facePositions[i0 * 3 + 2],
    };
    const p1: Vector3D = {
      x: facePositions[i1 * 3],
      y: facePositions[i1 * 3 + 1],
      z: facePositions[i1 * 3 + 2],
    };
    const p2: Vector3D = {
      x: facePositions[i2 * 3],
      y: facePositions[i2 * 3 + 1],
      z: facePositions[i2 * 3 + 2],
    };

    const cross = crossVec(subVec(p1, p0), subVec(p2, p0));
    if (lengthVec(cross) < 1e-10) continue;

    const triVerts: [Vector3D, Vector3D][] = [
      [p0, p1],
      [p1, p2],
      [p2, p0],
    ];

    for (const [a, b] of triVerts) {
      const kA = vKey(a);
      const kB = vKey(b);
      if (kA === kB) continue;
      const undirKey = kA < kB ? `${kA}|${kB}` : `${kB}|${kA}`;
      undirCounts.set(undirKey, (undirCounts.get(undirKey) ?? 0) + 1);
      allHalfEdges.push({ start: a, end: b, startKey: kA, endKey: kB, undirKey });
    }
  }

  // 只出現一次的半邊即為該 Face 的周界邊界（含外框與內孔）
  const boundaryHalfEdges = allHalfEdges.filter(
    (he) => undirCounts.get(he.undirKey) === 1
  );

  if (boundaryHalfEdges.length === 0) return [];

  // 若 payload 內含有 B-Rep 拓撲邊線且能完整覆蓋此 Face 的周界，優先匹配拓撲邊線
  if (edgePositions && edgePositions.length > 0 && edgeIdMap && edgeIdMap.length > 0) {
    const uniqueEdgeIds = Array.from(new Set(Array.from(edgeIdMap)));
    const allTopoEdges = extractEdgesFromPayload(payload, uniqueEdgeIds);
    const matchedTopoEdges: Edge3DData[] = [];
    const tol = 0.08;

    for (const topoEdge of allTopoEdges) {
      if (topoEdge.points.length < 2) continue;
      const allPointsOnBoundary = topoEdge.points.every((pt) =>
        boundaryHalfEdges.some((he) => pointToSegmentDistance3D(pt, he.start, he.end) <= tol)
      );
      if (allPointsOnBoundary) {
        matchedTopoEdges.push(topoEdge);
      }
    }

    if (matchedTopoEdges.length > 0) {
      // 驗證所有 boundaryHalfEdges 的中點是否都被匹配到的拓撲邊線覆蓋
      const allCovered = boundaryHalfEdges.every((he) => {
        const mid: Vector3D = {
          x: (he.start.x + he.end.x) * 0.5,
          y: (he.start.y + he.end.y) * 0.5,
          z: (he.start.z + he.end.z) * 0.5,
        };
        return matchedTopoEdges.some((te) => {
          for (let i = 0; i < te.points.length - 1; i++) {
            if (pointToSegmentDistance3D(mid, te.points[i], te.points[i + 1]) <= tol) {
              return true;
            }
          }
          return false;
        });
      });

      if (allCovered) {
        return matchedTopoEdges;
      }
    }
  }

  // 將周界半邊串接成有向封閉迴路，並自動合併共線相鄰區段
  const outgoingMap = new Map<string, HalfEdge3D[]>();
  for (const he of boundaryHalfEdges) {
    const list = outgoingMap.get(he.startKey) ?? [];
    list.push(he);
    outgoingMap.set(he.startKey, list);
  }

  const visited = new Set<HalfEdge3D>();
  const resultEdges: Edge3DData[] = [];

  const areCollinear3D = (a: Vector3D, b: Vector3D, c: Vector3D): boolean => {
    const ab = subVec(b, a);
    const bc = subVec(c, b);
    const lenAB = lengthVec(ab);
    const lenBC = lengthVec(bc);
    if (lenAB < 1e-8 || lenBC < 1e-8) return true;
    const dirAB = scaleVec(ab, 1 / lenAB);
    const dirBC = scaleVec(bc, 1 / lenBC);
    return dotVec(dirAB, dirBC) > 1 - 1e-4;
  };

  for (const startHe of boundaryHalfEdges) {
    if (visited.has(startHe)) continue;

    const loopHalfEdges: HalfEdge3D[] = [];
    let curr: HalfEdge3D | undefined = startHe;

    while (curr && !visited.has(curr)) {
      visited.add(curr);
      loopHalfEdges.push(curr);
      const nextCandidates: HalfEdge3D[] = outgoingMap.get(curr.endKey) ?? [];
      curr = nextCandidates.find((cand: HalfEdge3D) => !visited.has(cand));
    }

    if (loopHalfEdges.length === 0) continue;

    // 萃取迴路頂點序列並合併共線中繼點
    const loopVertices: Vector3D[] = loopHalfEdges.map((he) => he.start);
    const isLoopClosed =
      loopHalfEdges[loopHalfEdges.length - 1].endKey === loopHalfEdges[0].startKey;

    if (isLoopClosed && loopVertices.length >= 3) {
      const simplified: Vector3D[] = [];
      for (let i = 0; i < loopVertices.length; i++) {
        const prev =
          simplified.length > 0
            ? simplified[simplified.length - 1]
            : loopVertices[(i - 1 + loopVertices.length) % loopVertices.length];
        const pt = loopVertices[i];
        const next = loopVertices[(i + 1) % loopVertices.length];
        if (!areCollinear3D(prev, pt, next)) {
          simplified.push(pt);
        }
      }

      // 若首尾仍共線再檢查一次
      if (
        simplified.length >= 3 &&
        areCollinear3D(
          simplified[simplified.length - 2],
          simplified[simplified.length - 1],
          simplified[0]
        )
      ) {
        simplified.pop();
      }

      if (simplified.length >= 3) {
        for (let i = 0; i < simplified.length; i++) {
          const pA = simplified[i];
          const pB = simplified[(i + 1) % simplified.length];
          resultEdges.push({ points: [{ ...pA }, { ...pB }] });
        }
      }
    } else {
      // 開放鏈逐段合併共線邊
      let segStart = loopHalfEdges[0].start;
      let segEnd = loopHalfEdges[0].end;
      for (let i = 1; i < loopHalfEdges.length; i++) {
        const nextEnd = loopHalfEdges[i].end;
        if (areCollinear3D(segStart, segEnd, nextEnd)) {
          segEnd = nextEnd;
        } else {
          resultEdges.push({ points: [{ ...segStart }, { ...segEnd }] });
          segStart = segEnd;
          segEnd = nextEnd;
        }
      }
      resultEdges.push({ points: [{ ...segStart }, { ...segEnd }] });
    }
  }

  return resultEdges;
}

/**
 * ConvertEntitiesTool 元件介面
 */
export class ConvertEntitiesTool {
  public static convertSelectedSubShapes(
    payloads: TransferableMeshPayload[],
    selectedSubShapes: TopoSubShapeRef[],
    plane: SketchPlaneDefinition
  ): { entities: SketchEntity[]; constraints: SketchConstraint[] } {
    const edgesToConvert: Edge3DData[] = [];

    for (const ref of selectedSubShapes) {
      if (ref.subType === 'EDGE') {
        const payload = payloads.find((p) => p.featureId === ref.sourceFeatureId);
        if (payload) {
          const extracted = extractEdgesFromPayload(payload, [ref.localIndex]);
          edgesToConvert.push(...extracted);
        }
      } else if (ref.subType === 'FACE') {
        const payload = payloads.find((p) => p.featureId === ref.sourceFeatureId);
        if (payload) {
          const extracted = extractFaceBoundaryEdgesFromPayload(payload, ref.localIndex);
          edgesToConvert.push(...extracted);
        }
      }
    }

    return convert3DEdgesToSketch(edgesToConvert, plane);
  }

  public static convertSelectedEdges(
    payloads: TransferableMeshPayload[],
    selectedEdgeKeys: string[],
    plane: SketchPlaneDefinition
  ): { entities: SketchEntity[]; constraints: SketchConstraint[] } {
    const edgesToConvert: Edge3DData[] = [];

    for (const key of selectedEdgeKeys) {
      // 鍵名格式如: "featureId:EDGE:subIndex" 或 "featureId:FACE:subIndex"
      const parts = key.split(':');
      if (parts.length >= 3 && parts[1] === 'EDGE') {
        const featId = parts[0];
        const edgeIdx = parseInt(parts[2], 10);
        const payload = payloads.find((p) => p.featureId === featId);
        if (payload) {
          const extracted = extractEdgesFromPayload(payload, [edgeIdx]);
          edgesToConvert.push(...extracted);
        }
      } else if (parts.length >= 3 && parts[1] === 'FACE') {
        const featId = parts[0];
        const faceIdx = parseInt(parts[2], 10);
        const payload = payloads.find((p) => p.featureId === featId);
        if (payload) {
          const extracted = extractFaceBoundaryEdgesFromPayload(payload, faceIdx);
          edgesToConvert.push(...extracted);
        }
      }
    }

    return convert3DEdgesToSketch(edgesToConvert, plane);
  }

  public static projectSketchEntities(
    sourceSketch: SketchFeature,
    targetPlane: SketchPlaneDefinition,
    targetEntityIds?: string[]
  ): { entities: SketchEntity[]; constraints: SketchConstraint[] } {
    return projectOtherSketchEntitiesToPlane(sourceSketch, targetPlane, targetEntityIds);
  }
}
