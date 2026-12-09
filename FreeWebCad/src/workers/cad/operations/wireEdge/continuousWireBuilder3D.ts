/**
 * 3D 空間邊線端點萃取、連續掃掠路徑 Wire 排序與草圖路徑建立
 * File: FreeWebCad/src/workers/cad/operations/wireEdge/continuousWireBuilder3D.ts
 */

/**
 * 4. 所有暫存 C++ 物件無條件登記於傳入之 internalScope，確保無任何記憶體洩漏
 */

import type {
  OpenCascadeInstance,
  TopoDS_Wire,
  TopoDS_Edge,
} from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import {
  SketchEntity,
} from '../../../../types/sketch';
import { SketchPlaneDefinition } from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import { normalizeSketchEntities } from './sketchLoopBuilder2D';
import { buildEdgeSegmentsAndLoops } from './sketchWireSegments2D';

export interface EdgeEndpoints3D {
  start: Vector3D;
  end: Vector3D;
  startTangent: Vector3D;
  endTangent: Vector3D;
  length: number;
  isClosed: boolean;
  samplePoints: Vector3D[];
}

export interface ContinuousWireOptions {
  tolerance?: number;
  minLength?: number;
  anchorPoints3D?: Vector3D[];
  anchorTolerance?: number;
  matchesProfile?: (samplePoints: Vector3D[]) => boolean;
}

export interface ContinuousWireResult {
  wire: TopoDS_Wire;
  totalLength: number;
  isClosed: boolean;
  hasSharpCorner: boolean;
  edgeCount: number;
  startPoint: Vector3D;
  endPoint: Vector3D;
}

function dist3D(a: Vector3D, b: Vector3D): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function normalizeVector3D(v: Vector3D): Vector3D {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len <= 1e-12) return { x: 0, y: 0, z: 0 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function getEdgeOrientationReversed(oc: OpenCascadeInstance, edge: TopoDS_Edge): boolean {
  const revRaw = oc.TopAbs_Orientation.TopAbs_REVERSED;
  const revVal =
    typeof revRaw === 'object' && revRaw !== null && 'value' in revRaw
      ? revRaw.value
      : Number(revRaw);
  const oriRaw =
    typeof edge.Orientation_1 === 'function' ? edge.Orientation_1() : edge.Orientation();
  const oriVal =
    typeof oriRaw === 'object' && oriRaw !== null && 'value' in oriRaw
      ? oriRaw.value
      : Number(oriRaw);
  return oriVal === revVal;
}

/**
 * 提取單一 TopoDS_Edge 之起終點座標、單位切線向量、曲線長度與採樣點
 * 注意：回傳之 start/end/tangent 嚴格對應底層幾何參數方向 [FirstParameter -> LastParameter]
 */
export function extractEdgeEndpoints3D(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  _scope?: OCCTScope
): EdgeEndpoints3D {
  const internalScope = new OCCTScope();
  try {
    const props = internalScope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(edge, props, false, false);
    const length = props.Mass();

    const adaptor = internalScope.track(new oc.BRepAdaptor_Curve_2(edge));
    const uMin = adaptor.FirstParameter();
    const uMax = adaptor.LastParameter();

    const pStartGp = internalScope.track(adaptor.Value(uMin));
    const pEndGp = internalScope.track(adaptor.Value(uMax));
    const start: Vector3D = { x: pStartGp.X(), y: pStartGp.Y(), z: pStartGp.Z() };
    const end: Vector3D = { x: pEndGp.X(), y: pEndGp.Y(), z: pEndGp.Z() };

    const sampleCount = 8;
    const samplePoints: Vector3D[] = [];
    const span = uMax - uMin;
    for (let i = 0; i <= sampleCount; i++) {
      const u = uMin + (span * i) / sampleCount;
      const gp = internalScope.track(adaptor.Value(u));
      samplePoints.push({ x: gp.X(), y: gp.Y(), z: gp.Z() });
    }

    const evalTangent = (u: number, isStart: boolean): Vector3D => {
      if (typeof adaptor.D1 === 'function') {
        try {
          const pt = internalScope.track(new oc.gp_Pnt_1());
          const vec = internalScope.track(new oc.gp_Vec_1());
          adaptor.D1(u, pt, vec);
          const norm = normalizeVector3D({ x: vec.X(), y: vec.Y(), z: vec.Z() });
          if (Math.hypot(norm.x, norm.y, norm.z) > 1e-6) {
            return norm;
          }
        } catch {
          // 若無法求導，退回有限差分切線
        }
      }
      const delta = Math.max(1e-5, Math.abs(span) * 1e-3);
      const uA = isStart ? uMin : Math.max(uMin, uMax - delta);
      const uB = isStart ? Math.min(uMax, uMin + delta) : uMax;
      const pA = internalScope.track(adaptor.Value(uA));
      const pB = internalScope.track(adaptor.Value(uB));
      return normalizeVector3D({
        x: pB.X() - pA.X(),
        y: pB.Y() - pA.Y(),
        z: pB.Z() - pA.Z(),
      });
    };

    const startTangent = evalTangent(uMin, true);
    const endTangent = evalTangent(uMax, false);
    const isClosed = length > 1e-6 && dist3D(start, end) <= 1e-4;

    return {
      start,
      end,
      startTangent,
      endTangent,
      length,
      isClosed,
      samplePoints,
    };
  } finally {
    internalScope.dispose();
  }
}

interface IndexedPathEdge {
  edge: TopoDS_Edge;
  info: EdgeEndpoints3D;
}

interface OrderedPathEdge {
  edge: TopoDS_Edge;
  info: EdgeEndpoints3D;
  curveReversed: boolean;
}

/**
 * 將一組空間 TopoDS_Edge 依幾何端點鄰接拓撲自動排序首尾相連成單一有序連續 TopoDS_Wire。
 * 支援開放鏈（直線/圓弧/圓錐/B-Spline 混合）、封閉環（O-Ring 圓或封閉迴路）與多子鏈選取交會截面之單鏈。
 */
export function buildOrderedContinuousWireFromEdges(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope,
  options?: ContinuousWireOptions
): ContinuousWireResult {
  if (!edges || edges.length === 0) {
    throw new Error('掃掠路徑為空：未找到任何有效曲線或邊線。');
  }

  const tol = options?.tolerance ?? 1e-3;
  const minLength = options?.minLength ?? 1e-4;
  const anchorTolerance = options?.anchorTolerance ?? 1e-1;
  const anchorPoints = options?.anchorPoints3D ?? [];

  const internalScope = new OCCTScope();
  try {
    const uniqueEdges: TopoDS_Edge[] = [];
    for (const e of edges) {
      if (!e || e.IsNull()) continue;
      const dup = uniqueEdges.some((existing) =>
        typeof existing.IsSame === 'function' ? existing.IsSame(e) : existing === e
      );
      if (!dup) {
        uniqueEdges.push(e);
      }
    }

    if (uniqueEdges.length === 0) {
      throw new Error('掃掠路徑為空：未找到任何有效曲線或邊線。');
    }

    const items: IndexedPathEdge[] = [];
    let rawTotalLength = 0;
    for (const edge of uniqueEdges) {
      const info = extractEdgeEndpoints3D(oc, edge, internalScope);
      rawTotalLength += info.length;
      if (info.length > 1e-7) {
        items.push({ edge, info });
      }
    }

    if (items.length === 0 || rawTotalLength < minLength) {
      throw new Error('掃掠路徑長度過短（小於 1e-4 mm），請繪製或選取有效長度的路徑曲線。');
    }

    interface OpenComponent {
      edgeIndices: number[];
      isSingleClosed: boolean;
      degree1NodeIndices: number[];
    }

    interface VertexCluster {
      point: Vector3D;
      incidentEdges: Array<{ edgeIdx: number; isStart: boolean }>;
    }

    const components: OpenComponent[] = [];
    const openEdgeIndices: number[] = [];

    for (let i = 0; i < items.length; i++) {
      if (items[i].info.isClosed) {
        components.push({
          edgeIndices: [i],
          isSingleClosed: true,
          degree1NodeIndices: [],
        });
      } else {
        openEdgeIndices.push(i);
      }
    }

    const vertexClusters: VertexCluster[] = [];
    const edgeStartNode = new Map<number, number>();
    const edgeEndNode = new Map<number, number>();

    const findOrCreateCluster = (pt: Vector3D, edgeIdx: number, isStart: boolean): number => {
      for (let c = 0; c < vertexClusters.length; c++) {
        if (dist3D(vertexClusters[c].point, pt) <= tol) {
          vertexClusters[c].incidentEdges.push({ edgeIdx, isStart });
          return c;
        }
      }
      const newIdx = vertexClusters.length;
      vertexClusters.push({
        point: { ...pt },
        incidentEdges: [{ edgeIdx, isStart }],
      });
      return newIdx;
    };

    for (const eIdx of openEdgeIndices) {
      const info = items[eIdx].info;
      edgeStartNode.set(eIdx, findOrCreateCluster(info.start, eIdx, true));
      edgeEndNode.set(eIdx, findOrCreateCluster(info.end, eIdx, false));
    }

    // 依連通分量拆分開放邊群
    const visitedOpenEdges = new Set<number>();
    for (const seedEdge of openEdgeIndices) {
      if (visitedOpenEdges.has(seedEdge)) continue;

      const compEdges: number[] = [];
      const compNodes = new Set<number>();
      const queue: number[] = [seedEdge];
      visitedOpenEdges.add(seedEdge);

      while (queue.length > 0) {
        const curEdge = queue.shift()!;
        compEdges.push(curEdge);
        const sNode = edgeStartNode.get(curEdge)!;
        const eNode = edgeEndNode.get(curEdge)!;
        compNodes.add(sNode);
        compNodes.add(eNode);

        for (const nodeIdx of [sNode, eNode]) {
          for (const inc of vertexClusters[nodeIdx].incidentEdges) {
            if (!visitedOpenEdges.has(inc.edgeIdx)) {
              visitedOpenEdges.add(inc.edgeIdx);
              queue.push(inc.edgeIdx);
            }
          }
        }
      }

      const degree1Nodes: number[] = [];
      for (const nodeIdx of compNodes) {
        const deg = vertexClusters[nodeIdx].incidentEdges.length;
        if (deg > 2) {
          throw new Error('掃掠路徑包含分支或 T 型交點，無法組成單一連續路徑線框。');
        }
        if (deg === 1) {
          degree1Nodes.push(nodeIdx);
        }
      }

      components.push({
        edgeIndices: compEdges,
        isSingleClosed: false,
        degree1NodeIndices: degree1Nodes,
      });
    }

    let selectedComponent = components[0];
    if (components.length > 1) {
      let matchedComp: OpenComponent | undefined;

      if (anchorPoints.length > 0) {
        const intersecting = components.filter((comp) => {
          let minD = Infinity;
          for (const eIdx of comp.edgeIndices) {
            for (const sp of items[eIdx].info.samplePoints) {
              for (const ap of anchorPoints) {
                const d = dist3D(sp, ap);
                if (d < minD) minD = d;
              }
            }
          }
          return minD <= anchorTolerance;
        });
        if (intersecting.length === 1) {
          matchedComp = intersecting[0];
        }
      }

      if (!matchedComp && options?.matchesProfile) {
        const predicate = options.matchesProfile;
        const intersecting = components.filter((comp) => {
          const pts: Vector3D[] = [];
          for (const eIdx of comp.edgeIndices) {
            pts.push(...items[eIdx].info.samplePoints);
          }
          return predicate(pts);
        });
        if (intersecting.length === 1) {
          matchedComp = intersecting[0];
        }
      }

      if (matchedComp) {
        selectedComponent = matchedComp;
      } else {
        throw new Error(
          `掃掠路徑斷裂為 ${components.length} 條互不相連的子鏈，請確保路徑曲線首尾相連成單一連續路徑。`
        );
      }
    }

    const orderedChain: OrderedPathEdge[] = [];
    let isLoopClosed = false;

    const minDistToAnchors = (pt: Vector3D): number => {
      if (anchorPoints.length === 0) return Infinity;
      let best = Infinity;
      for (const ap of anchorPoints) {
        const d = dist3D(pt, ap);
        if (d < best) best = d;
      }
      return best;
    };

    if (selectedComponent.isSingleClosed) {
      const idx = selectedComponent.edgeIndices[0];
      orderedChain.push({
        edge: items[idx].edge,
        info: items[idx].info,
        curveReversed: false,
      });
      isLoopClosed = true;
    } else {
      const compEdgeSet = new Set(selectedComponent.edgeIndices);
      const usedEdges = new Set<number>();

      let startNodeIdx: number;
      if (selectedComponent.degree1NodeIndices.length === 2) {
        isLoopClosed = false;
        const [nA, nB] = selectedComponent.degree1NodeIndices;
        if (anchorPoints.length > 0) {
          startNodeIdx =
            minDistToAnchors(vertexClusters[nB].point) <
            minDistToAnchors(vertexClusters[nA].point)
              ? nB
              : nA;
        } else {
          startNodeIdx = nA;
        }
      } else if (selectedComponent.degree1NodeIndices.length === 0) {
        isLoopClosed = true;
        let chosenEdge = selectedComponent.edgeIndices[0];
        let bestDist = Infinity;
        if (anchorPoints.length > 0) {
          for (const eIdx of selectedComponent.edgeIndices) {
            const sD = minDistToAnchors(items[eIdx].info.start);
            if (sD < bestDist) {
              bestDist = sD;
              chosenEdge = eIdx;
            }
          }
        }
        startNodeIdx = edgeStartNode.get(chosenEdge)!;
      } else {
        throw new Error(
          '掃掠路徑拓撲異常：存在多個開放端點，無法排序成單一連續路徑。'
        );
      }

      let curNodeIdx = startNodeIdx;
      while (usedEdges.size < selectedComponent.edgeIndices.length) {
        const cluster = vertexClusters[curNodeIdx];
        const nextInc = cluster.incidentEdges.find(
          (inc) => compEdgeSet.has(inc.edgeIdx) && !usedEdges.has(inc.edgeIdx)
        );
        if (!nextInc) {
          break;
        }
        usedEdges.add(nextInc.edgeIdx);
        const curveReversed = !nextInc.isStart;
        orderedChain.push({
          edge: items[nextInc.edgeIdx].edge,
          info: items[nextInc.edgeIdx].info,
          curveReversed,
        });
        curNodeIdx = curveReversed
          ? edgeStartNode.get(nextInc.edgeIdx)!
          : edgeEndNode.get(nextInc.edgeIdx)!;
      }

      if (orderedChain.length !== selectedComponent.edgeIndices.length) {
        throw new Error(
          '掃掠路徑無法排序成單一連續鏈，請檢查路徑曲線端點是否重合。'
        );
      }
    }

    let totalLength = 0;
    let hasSharpCorner = false;

    const effectiveStartTangent = (item: OrderedPathEdge): Vector3D =>
      item.curveReversed
        ? {
            x: -item.info.endTangent.x,
            y: -item.info.endTangent.y,
            z: -item.info.endTangent.z,
          }
        : item.info.startTangent;

    const effectiveEndTangent = (item: OrderedPathEdge): Vector3D =>
      item.curveReversed
        ? {
            x: -item.info.startTangent.x,
            y: -item.info.startTangent.y,
            z: -item.info.startTangent.z,
          }
        : item.info.endTangent;

    for (let i = 0; i < orderedChain.length; i++) {
      totalLength += orderedChain[i].info.length;
      if (i + 1 < orderedChain.length) {
        const tOut = effectiveEndTangent(orderedChain[i]);
        const tIn = effectiveStartTangent(orderedChain[i + 1]);
        const dot = tOut.x * tIn.x + tOut.y * tIn.y + tOut.z * tIn.z;
        if (dot < 0.995) {
          hasSharpCorner = true;
        }
      }
    }

    if (isLoopClosed && orderedChain.length > 1) {
      const tOut = effectiveEndTangent(orderedChain[orderedChain.length - 1]);
      const tIn = effectiveStartTangent(orderedChain[0]);
      const dot = tOut.x * tIn.x + tOut.y * tIn.y + tOut.z * tIn.z;
      if (dot < 0.995) {
        hasSharpCorner = true;
      }
    }

    if (totalLength < minLength) {
      throw new Error('掃掠路徑長度過短（小於 1e-4 mm），請繪製或選取有效長度的路徑曲線。');
    }

    const mkWire = internalScope.track(new oc.BRepBuilderAPI_MakeWire_1());
    for (const item of orderedChain) {
      const isCurrentlyReversed = getEdgeOrientationReversed(oc, item.edge);
      if (item.curveReversed !== isCurrentlyReversed && typeof item.edge.Reversed === 'function') {
        const revShape = internalScope.track(item.edge.Reversed());
        const revEdge = internalScope.track(oc.TopoDS.Edge_1(revShape));
        mkWire.Add_1(revEdge);
      } else {
        mkWire.Add_1(item.edge);
      }
    }

    if (!mkWire.IsDone()) {
      throw new Error('掃掠路徑無法組裝成有效連續線框 (BRepBuilderAPI_MakeWire 失敗)。');
    }

    const wire = scope.track(mkWire.Wire());
    const firstItem = orderedChain[0];
    const lastItem = orderedChain[orderedChain.length - 1];
    const startPoint = firstItem.curveReversed ? firstItem.info.end : firstItem.info.start;
    const endPoint = lastItem.curveReversed ? lastItem.info.start : lastItem.info.end;

    return {
      wire,
      totalLength,
      isClosed: isLoopClosed,
      hasSharpCorner,
      edgeCount: orderedChain.length,
      startPoint,
      endPoint,
    };
  } finally {
    internalScope.dispose();
  }
}

/**
 * 將 2D 路徑草圖內的非建構圖元（直線/圓弧/圓/橢圓/拋物線/雙曲線/B-Spline）轉為有序連續 TopoDS_Wire
 */
export function buildSketchPathWire(
  oc: OpenCascadeInstance,
  entities: SketchEntity[] | Record<string, SketchEntity>,
  plane: SketchPlaneDefinition,
  scope: OCCTScope,
  options?: ContinuousWireOptions
): ContinuousWireResult {
  const internalScope = new OCCTScope();
  try {
    const normalized = normalizeSketchEntities(entities);
    const { closedLoops, segments } = buildEdgeSegmentsAndLoops(
      oc,
      normalized,
      plane,
      internalScope
    );

    const pathEdges: TopoDS_Edge[] = [];
    for (const seg of segments) {
      pathEdges.push(seg.edge);
    }
    for (const loop of closedLoops) {
      const exp = internalScope.track(
        new oc.TopExp_Explorer_2(
          loop.wire,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (exp.More()) {
        const cur = internalScope.track(exp.Current());
        const edge = internalScope.track(oc.TopoDS.Edge_1(cur));
        pathEdges.push(edge);
        exp.Next();
      }
    }

    const rawCurveCount =
      normalized.lines.length +
      normalized.arcs.length +
      normalized.circles.length +
      normalized.ellipses.length +
      normalized.arcOfEllipses.length +
      normalized.hyperbolas.length +
      normalized.arcOfHyperbolas.length +
      normalized.parabolas.length +
      normalized.arcOfParabolas.length +
      normalized.bsplines.length;

    if (pathEdges.length === 0) {
      if (rawCurveCount > 0) {
        throw new Error('掃掠路徑長度過短（小於 1e-4 mm），請繪製或選取有效長度的路徑曲線。');
      }
      throw new Error('路徑草圖中沒有可用的非建構幾何曲線（直線、圓弧、圓、橢圓或 B-Spline）。');
    }

    return buildOrderedContinuousWireFromEdges(oc, pathEdges, scope, options);
  } finally {
    internalScope.dispose();
  }
}
