/**
 * 純 2D 共用草圖輪廓拓撲解析引擎（Zero OCCT Imports，主執行緒與 Worker 共用）
 * File: FreeWebCad/src/utils/contourResolver2D.ts
 *
 * 職責：
 * 1. resolveSketchContours2D：純 2D 幾何求交（含交叉與 T 型交點切分）、懸掛毛刺剝離、
 *    Planar Half-Edge 最小封閉面域提取與 Bullseye 巢狀區域組裝。
 * 2. 嚴禁引入任何 opencascade.js 或 @salusoft89/planegcs 模組，以遵守 GEMINI.md 鐵律三。
 */

import {
  type ContourRegion,
  type ContourResolveDiagnostics,
  type ContourResolveOptions,
  type ContourSegmentRef,
  type Point2D,
  type SketchEntity,
} from '../types/sketch';
import {
  computePolygonBBox,
  computePolygonSignedArea,
  getInteriorTestPoint,
  isPointInPolygon,
  minDistancePointToPolygonBoundary,
} from '../workers/cad/operations/wireFaceNesting';

import {
  type SubSegment2D,
  type HalfEdge,
  type ElementaryLoop,
  TWO_PI,
  MIN_LOOP_AREA,
  mergeTolerances,
  toEntityArray,
  dist2D,
  evaluateEllipsePoint,
  expandEntitiesToPrimitives,
} from './contour/contourPrimitives2D';
import { collectPrimitiveIntersections } from './contour/contourIntersections2D';
import {
  buildSplitSubSegments,
  clusterVertices,
  deduplicateSegments,
} from './contour/contourSplitSegments2D';

export { TWO_PI, mergeTolerances, toEntityArray, dist2D, evaluateEllipsePoint };

function findBridgeSegmentIds(
  segments: SubSegment2D[],
  numVertices: number
): Set<number> {
  const adj: Array<Array<{ to: number; segId: number }>> = Array.from(
    { length: numVertices },
    () => []
  );
  for (const s of segments) {
    adj[s.vStart].push({ to: s.vEnd, segId: s.id });
    adj[s.vEnd].push({ to: s.vStart, segId: s.id });
  }

  const visited = new Uint8Array(numVertices);
  const disc = new Int32Array(numVertices);
  const low = new Int32Array(numVertices);
  const bridges = new Set<number>();
  let timer = 0;

  const dfs = (u: number, parentSegId: number): void => {
    visited[u] = 1;
    disc[u] = low[u] = ++timer;
    for (const edge of adj[u]) {
      if (edge.segId === parentSegId) continue;
      if (visited[edge.to]) {
        if (disc[edge.to] < low[u]) low[u] = disc[edge.to];
      } else {
        dfs(edge.to, edge.segId);
        if (low[edge.to] < low[u]) low[u] = low[edge.to];
        if (low[edge.to] > disc[u]) {
          bridges.add(edge.segId);
        }
      }
    }
  };

  for (let v = 0; v < numVertices; v++) {
    if (!visited[v] && adj[v].length > 0) {
      dfs(v, -1);
    }
  }

  return bridges;
}

function extractPlanarElementaryLoops(
  survivingSegments: SubSegment2D[],
  numVertices: number
): { loops: ElementaryLoop[]; droppedDegenerateLoopCount: number } {
  const halfEdges: HalfEdge[] = [];
  const outgoing: HalfEdge[][] = Array.from({ length: numVertices }, () => []);

  for (const seg of survivingSegments) {
    const fwdId = halfEdges.length;
    const revId = fwdId + 1;
    const fwd: HalfEdge = {
      id: fwdId,
      from: seg.vStart,
      to: seg.vEnd,
      seg,
      reversed: false,
      outAngle: seg.startAngleTangent,
      curvatureSign: seg.startCurvatureSign,
      twinId: revId,
    };
    const rev: HalfEdge = {
      id: revId,
      from: seg.vEnd,
      to: seg.vStart,
      seg,
      reversed: true,
      outAngle: seg.endAngleTangent,
      curvatureSign: seg.endCurvatureSign,
      twinId: fwdId,
    };
    halfEdges.push(fwd, rev);
    outgoing[fwd.from].push(fwd);
    outgoing[rev.from].push(rev);
  }

  const posInOutgoing = new Int32Array(halfEdges.length);
  for (let v = 0; v < numVertices; v++) {
    outgoing[v].sort((a, b) => {
      const dAng = a.outAngle - b.outAngle;
      if (Math.abs(dAng) > 1e-6) return dAng;
      if (a.curvatureSign !== b.curvatureSign) return a.curvatureSign - b.curvatureSign;
      return a.id - b.id;
    });
    for (let k = 0; k < outgoing[v].length; k++) {
      posInOutgoing[outgoing[v][k].id] = k;
    }
  }

  const used = new Uint8Array(halfEdges.length);
  const loops: ElementaryLoop[] = [];
  let droppedDegenerateLoopCount = 0;
  const maxSteps = halfEdges.length + 2;

  for (let i = 0; i < halfEdges.length; i++) {
    if (used[i]) continue;
    const startHe = halfEdges[i];
    const cycle: HalfEdge[] = [];
    let cur: HalfEdge | undefined = startHe;
    let closed = false;

    for (let step = 0; step < maxSteps; step++) {
      if (!cur || used[cur.id]) break;
      used[cur.id] = 1;
      cycle.push(cur);

      const outs: HalfEdge[] = outgoing[cur.to];
      if (outs.length === 0) break;
      const twinPos = posInOutgoing[cur.twinId];
      const nextPos = (twinPos - 1 + outs.length) % outs.length;
      const nextHe: HalfEdge = outs[nextPos];
      if (nextHe.id === startHe.id) {
        closed = true;
        break;
      }
      cur = nextHe;
    }

    if (!closed || cycle.length === 0) continue;

    const poly: Point2D[] = [];
    const segRefs: ContourSegmentRef[] = [];
    const entityIds: string[] = [];

    for (const he of cycle) {
      const pts = he.reversed ? [...he.seg.samples].reverse() : he.seg.samples;
      if (poly.length === 0) {
        poly.push(...pts);
      } else {
        poly.push(...pts.slice(1));
      }
      segRefs.push({
        sourceEntityId: he.seg.sourceEntityId,
        paramStart: he.seg.paramStart,
        paramEnd: he.seg.paramEnd,
        reversed: he.reversed,
      });
      if (!entityIds.includes(he.seg.sourceEntityId)) {
        entityIds.push(he.seg.sourceEntityId);
      }
    }
    if (poly.length > 1 && dist2D(poly[0], poly[poly.length - 1]) <= 1e-4) {
      poly.pop();
    }

    const signedArea = computePolygonSignedArea(poly);
    if (Math.abs(signedArea) <= MIN_LOOP_AREA) {
      droppedDegenerateLoopCount++;
      continue;
    }
    if (signedArea < 0) {
      // Unbounded outer CW face or outer CW boundary of a hole component
      continue;
    }

    const bbox = computePolygonBBox(poly);
    loops.push({
      segments: segRefs,
      entityIds,
      polygon: poly,
      bbox,
      signedArea,
      testPoint: getInteriorTestPoint(poly, bbox),
      depth: 0,
    });
  }

  return { loops, droppedDegenerateLoopCount };
}

function findRegionInteriorPoint(
  outerPolygon: Point2D[],
  innerPolygons: Point2D[][],
  bbox: { minX: number; minY: number; maxX: number; maxY: number }
): Point2D {
  const isStrictlyInsideRegion = (p: Point2D): boolean => {
    if (!isPointInPolygon(p, outerPolygon)) return false;
    for (const hole of innerPolygons) {
      if (isPointInPolygon(p, hole)) return false;
    }
    return true;
  };

  const marginClearance = (p: Point2D): number => {
    let minD = minDistancePointToPolygonBoundary(p, outerPolygon);
    for (const hole of innerPolygons) {
      const hd = minDistancePointToPolygonBoundary(p, hole);
      if (hd < minD) minD = hd;
    }
    return minD;
  };

  const quick = getInteriorTestPoint(outerPolygon, bbox);
  if (isStrictlyInsideRegion(quick) && marginClearance(quick) > 1e-4) {
    return quick;
  }

  const gridN = 12;
  const dx = Math.max(1e-4, bbox.maxX - bbox.minX);
  const dy = Math.max(1e-4, bbox.maxY - bbox.minY);
  let bestPt = quick;
  let bestClearance = -1;

  for (let gx = 1; gx < gridN; gx++) {
    const x = bbox.minX + (dx * gx) / gridN;
    for (let gy = 1; gy < gridN; gy++) {
      const y = bbox.minY + (dy * gy) / gridN;
      const cand = { x, y };
      if (!isStrictlyInsideRegion(cand)) continue;
      const c = marginClearance(cand);
      if (c > bestClearance) {
        bestClearance = c;
        bestPt = cand;
      }
    }
  }

  return bestPt;
}

function hashRegionId(
  depth: number,
  area: number,
  bbox: { minX: number; minY: number; maxX: number; maxY: number },
  interiorPoint: Point2D,
  outerContour: string[]
): string {
  const sortedIds = [...outerContour].sort().join(',');
  const signature = [
    depth,
    Math.round(area * 1000),
    Math.round(bbox.minX * 1000),
    Math.round(bbox.minY * 1000),
    Math.round(bbox.maxX * 1000),
    Math.round(bbox.maxY * 1000),
    Math.round(interiorPoint.x * 1000),
    Math.round(interiorPoint.y * 1000),
    sortedIds,
  ].join('|');

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < signature.length; i++) {
    const ch = signature.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `region-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * 純 2D 草圖輪廓拓撲解析（無需 OCCT 實例）
 */
export function resolveSketchContours2D(
  entities: SketchEntity[] | Record<string, SketchEntity>,
  options?: Pick<ContourResolveOptions, 'tolerances'>
): {
  regions: ContourRegion[];
  diagnostics: ContourResolveDiagnostics;
} {
  const tol = mergeTolerances(options?.tolerances);
  const entityList = toEntityArray(entities);
  const { primitives, activeSourceIds } = expandEntitiesToPrimitives(entityList);

  if (primitives.length === 0) {
    return {
      regions: [],
      diagnostics: {
        danglingEntityIds: [],
        openEndpoints: [],
        intersectionPoints: [],
        droppedDegenerateLoopCount: 0,
        repairedWireCount: 0,
      },
    };
  }

  const { splitParams, intersectionPoints } = collectPrimitiveIntersections(primitives, tol);
  const { subSegments, isolatedClosedLoops } = buildSplitSubSegments(primitives, splitParams, tol);

  const vertices = clusterVertices(subSegments, tol.vertexTolerance);

  // 自我閉合單邊迴路（如單一點相切之圓）直接轉入 isolatedClosedLoops
  const openGraphSegments: SubSegment2D[] = [];
  for (const seg of subSegments) {
    if (seg.vStart === seg.vEnd) {
      const poly =
        seg.samples.length > 1 && dist2D(seg.samples[0], seg.samples[seg.samples.length - 1]) <= 1e-3
          ? seg.samples.slice(0, -1)
          : [...seg.samples];
      const signedArea = computePolygonSignedArea(poly);
      if (Math.abs(signedArea) > MIN_LOOP_AREA) {
        const reversed = signedArea < 0;
        const oriented = reversed ? [...poly].reverse() : poly;
        const bbox = computePolygonBBox(oriented);
        isolatedClosedLoops.push({
          segments: [
            {
              sourceEntityId: seg.sourceEntityId,
              paramStart: seg.paramStart,
              paramEnd: seg.paramEnd,
              reversed,
            },
          ],
          entityIds: [seg.sourceEntityId],
          polygon: oriented,
          bbox,
          signedArea: Math.abs(signedArea),
          testPoint: getInteriorTestPoint(oriented, bbox),
          depth: 0,
        });
      }
    } else {
      openGraphSegments.push(seg);
    }
  }

  const dedupedSegments = deduplicateSegments(openGraphSegments, tol.vertexTolerance);

  // 統計初始頂點度數以記錄原始開放端點 (度數 === 1)
  const deg = new Int32Array(vertices.length);
  for (const s of dedupedSegments) {
    deg[s.vStart]++;
    deg[s.vEnd]++;
  }
  const openEndpoints: Point2D[] = [];
  for (let v = 0; v < vertices.length; v++) {
    if (deg[v] === 1) {
      openEndpoints.push({ ...vertices[v] });
    }
  }

  // 迭代剝離懸掛毛刺 (度數 <= 1)
  const alive = new Uint8Array(dedupedSegments.length).fill(1);
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < dedupedSegments.length; i++) {
      if (!alive[i]) continue;
      const s = dedupedSegments[i];
      if (deg[s.vStart] <= 1 || deg[s.vEnd] <= 1) {
        alive[i] = 0;
        deg[s.vStart]--;
        deg[s.vEnd]--;
        changed = true;
      }
    }
  }

  let survivingSegments = dedupedSegments.filter((_, idx) => alive[idx] === 1);

  // 剝離橋接邊 (Bridges) 防止不相交獨立迴路透過單線段誤併
  if (survivingSegments.length > 0) {
    const bridges = findBridgeSegmentIds(survivingSegments, vertices.length);
    if (bridges.size > 0) {
      survivingSegments = survivingSegments.filter((s) => !bridges.has(s.id));
      // 橋接剝離後再次清潔度數 <= 1 殘邊
      const deg2 = new Int32Array(vertices.length);
      for (const s of survivingSegments) {
        deg2[s.vStart]++;
        deg2[s.vEnd]++;
      }
      const alive2 = new Uint8Array(survivingSegments.length).fill(1);
      let ch2 = true;
      while (ch2) {
        ch2 = false;
        for (let i = 0; i < survivingSegments.length; i++) {
          if (!alive2[i]) continue;
          const s = survivingSegments[i];
          if (deg2[s.vStart] <= 1 || deg2[s.vEnd] <= 1) {
            alive2[i] = 0;
            deg2[s.vStart]--;
            deg2[s.vEnd]--;
            ch2 = true;
          }
        }
      }
      survivingSegments = survivingSegments.filter((_, idx) => alive2[idx] === 1);
    }
  }

  const { loops: extractedLoops, droppedDegenerateLoopCount } = extractPlanarElementaryLoops(
    survivingSegments,
    vertices.length
  );

  const allLoops: ElementaryLoop[] = [...isolatedClosedLoops, ...extractedLoops];
  if (allLoops.length === 0) {
    return {
      regions: [],
      diagnostics: {
        danglingEntityIds: Array.from(new Set(activeSourceIds)),
        openEndpoints,
        intersectionPoints,
        droppedDegenerateLoopCount,
        repairedWireCount: 0,
      },
    };
  }

  // Bullseye 巢狀包含深度計算
  for (let i = 0; i < allLoops.length; i++) {
    for (let j = 0; j < allLoops.length; j++) {
      if (i === j) continue;
      const outer = allLoops[j];
      const inner = allLoops[i];
      if (
        outer.signedArea > inner.signedArea + MIN_LOOP_AREA &&
        outer.bbox.minX <= inner.bbox.minX + 1e-4 &&
        outer.bbox.minY <= inner.bbox.minY + 1e-4 &&
        outer.bbox.maxX >= inner.bbox.maxX - 1e-4 &&
        outer.bbox.maxY >= inner.bbox.maxY - 1e-4
      ) {
        if (
          isPointInPolygon(inner.testPoint, outer.polygon) &&
          minDistancePointToPolygonBoundary(inner.testPoint, outer.polygon) > 1e-5
        ) {
          inner.depth += 1;
        }
      }
    }
  }

  const regions: ContourRegion[] = [];
  const participatingEntityIds = new Set<string>();

  for (const outer of allLoops) {
    if (outer.depth % 2 !== 0) continue;

    const holes = allLoops.filter(
      (cand) =>
        cand.depth === outer.depth + 1 &&
        outer.bbox.minX <= cand.bbox.minX + 1e-4 &&
        outer.bbox.minY <= cand.bbox.minY + 1e-4 &&
        outer.bbox.maxX >= cand.bbox.maxX - 1e-4 &&
        outer.bbox.maxY >= cand.bbox.maxY - 1e-4 &&
        isPointInPolygon(cand.testPoint, outer.polygon)
    );

    const innerContours: string[][] = [];
    const innerSegments: ContourSegmentRef[][] = [];
    const innerPolygons: Point2D[][] = [];
    let holesArea = 0;

    for (const hole of holes) {
      holesArea += hole.signedArea;
      // 內孔依契約轉為 CW 順時針
      const cwPoly = [...hole.polygon].reverse();
      const cwSegs = [...hole.segments]
        .reverse()
        .map((seg) => ({ ...seg, reversed: !seg.reversed }));
      const cwIds = [...hole.entityIds].reverse();
      innerPolygons.push(cwPoly);
      innerSegments.push(cwSegs);
      innerContours.push(cwIds);
    }

    const netArea = outer.signedArea - holesArea;
    if (netArea <= MIN_LOOP_AREA) continue;

    const sourceIdSet = new Set<string>(outer.entityIds);
    for (const holeIds of innerContours) {
      for (const hid of holeIds) sourceIdSet.add(hid);
    }
    const sourceEntityIds = Array.from(sourceIdSet);
    for (const sid of sourceEntityIds) participatingEntityIds.add(sid);

    const interiorPoint = findRegionInteriorPoint(outer.polygon, innerPolygons, outer.bbox);
    const id = hashRegionId(outer.depth, netArea, outer.bbox, interiorPoint, outer.entityIds);

    regions.push({
      id,
      outerContour: [...outer.entityIds],
      innerContours,
      sourceEntityIds,
      outerSegments: outer.segments,
      innerSegments,
      outerPolygon: outer.polygon,
      innerPolygons,
      bbox: { ...outer.bbox },
      interiorPoint,
      area: netArea,
      depth: outer.depth,
      isClosed: true,
      isValid: true,
    });
  }

  regions.sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (Math.abs(a.bbox.minY - b.bbox.minY) > 1e-3) return a.bbox.minY - b.bbox.minY;
    if (Math.abs(a.bbox.minX - b.bbox.minX) > 1e-3) return a.bbox.minX - b.bbox.minX;
    return b.area - a.area;
  });

  const danglingEntityIds = Array.from(
    new Set(activeSourceIds.filter((id) => !participatingEntityIds.has(id)))
  );

  return {
    regions,
    diagnostics: {
      danglingEntityIds,
      openEndpoints,
      intersectionPoints,
      droppedDegenerateLoopCount,
      repairedWireCount: 0,
    },
  };
}

