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
  type GeometryTolerance,
  type Point2D,
} from '../../types/sketch';
import {
  evaluateBSpline,
} from '../bsplineMath';
import {
  computePolygonBBox,
  computePolygonSignedArea,
  getInteriorTestPoint,
} from '../../workers/cad/operations/wireFaceNesting';

import { type Primitive2D, type SubSegment2D, type ElementaryLoop, TWO_PI, dist2D, normalizeAngle2Pi, evaluateEllipsePoint, evaluateEllipseTangent } from './contourPrimitives2D';

export function buildSplitSubSegments(
  primitives: Primitive2D[],
  splitParams: number[][],
  tol: GeometryTolerance
): { subSegments: SubSegment2D[]; isolatedClosedLoops: ElementaryLoop[] } {
  const subSegments: SubSegment2D[] = [];
  const isolatedClosedLoops: ElementaryLoop[] = [];
  let nextSegId = 0;

  const encodeSlotParam = (slotPartIndex: number, frac: number): number =>
    slotPartIndex >= 0 ? slotPartIndex + frac : frac;

  for (let i = 0; i < primitives.length; i++) {
    const prim = primitives[i];
    const rawSplits = splitParams[i];

    if (prim.kind === 'CIRCLE') {
      const angles = [...rawSplits].map(normalizeAngle2Pi).sort((a, b) => a - b);
      const uniqueAngles: number[] = [];
      const minAngDiff = Math.max(1e-6, tol.intersectionTolerance / Math.max(1e-4, prim.radius));
      for (const a of angles) {
        if (
          uniqueAngles.length === 0 ||
          (Math.abs(a - uniqueAngles[uniqueAngles.length - 1]) > minAngDiff &&
            TWO_PI - a + uniqueAngles[0] > minAngDiff)
        ) {
          uniqueAngles.push(a);
        }
      }

      if (uniqueAngles.length === 0) {
        const poly: Point2D[] = [];
        const steps = 48;
        for (let k = 0; k < steps; k++) {
          const th = (k / steps) * TWO_PI;
          poly.push({
            x: prim.center.x + prim.radius * Math.cos(th),
            y: prim.center.y + prim.radius * Math.sin(th),
          });
        }
        const bbox = {
          minX: prim.center.x - prim.radius,
          minY: prim.center.y - prim.radius,
          maxX: prim.center.x + prim.radius,
          maxY: prim.center.y + prim.radius,
        };
        isolatedClosedLoops.push({
          segments: [
            {
              sourceEntityId: prim.sourceEntityId,
              paramStart: 0,
              paramEnd: TWO_PI,
              reversed: false,
            },
          ],
          entityIds: [prim.sourceEntityId],
          polygon: poly,
          bbox,
          signedArea: Math.PI * prim.radius * prim.radius,
          testPoint: { ...prim.center },
          depth: 0,
        });
        continue;
      }

      if (uniqueAngles.length === 1) {
        const a0 = uniqueAngles[0];
        const poly: Point2D[] = [];
        const steps = 48;
        for (let k = 0; k < steps; k++) {
          const th = a0 + (k / steps) * TWO_PI;
          poly.push({
            x: prim.center.x + prim.radius * Math.cos(th),
            y: prim.center.y + prim.radius * Math.sin(th),
          });
        }
        const bbox = computePolygonBBox(poly);
        isolatedClosedLoops.push({
          segments: [
            {
              sourceEntityId: prim.sourceEntityId,
              paramStart: a0,
              paramEnd: a0 + TWO_PI,
              reversed: false,
            },
          ],
          entityIds: [prim.sourceEntityId],
          polygon: poly,
          bbox,
          signedArea: Math.PI * prim.radius * prim.radius,
          testPoint: { ...prim.center },
          depth: 0,
        });
        continue;
      }

      for (let k = 0; k < uniqueAngles.length; k++) {
        const a0 = uniqueAngles[k];
        const a1 = k + 1 < uniqueAngles.length ? uniqueAngles[k + 1] : uniqueAngles[0] + TWO_PI;
        const sweep = a1 - a0;
        if (sweep <= 1e-6) continue;
        const numSamples = Math.max(8, Math.ceil((sweep / TWO_PI) * 48));
        const samples: Point2D[] = [];
        for (let s = 0; s <= numSamples; s++) {
          const th = a0 + (sweep * s) / numSamples;
          samples.push({
            x: prim.center.x + prim.radius * Math.cos(th),
            y: prim.center.y + prim.radius * Math.sin(th),
          });
        }
        subSegments.push({
          id: nextSegId++,
          primIndex: i,
          kind: 'ARC',
          sourceEntityId: prim.sourceEntityId,
          slotPartIndex: -1,
          paramStart: a0,
          paramEnd: a1,
          startPt: samples[0],
          endPt: samples[samples.length - 1],
          samples,
          startAngleTangent: normalizeAngle2Pi(a0 + Math.PI / 2),
          startCurvatureSign: 1,
          endAngleTangent: normalizeAngle2Pi(a1 - Math.PI / 2),
          endCurvatureSign: -1,
          vStart: -1,
          vEnd: -1,
          primitive: prim,
        });
      }
      continue;
    }

    if (prim.kind === 'ELLIPSE') {
      const angles = [...rawSplits].map(normalizeAngle2Pi).sort((a, b) => a - b);
      const uniqueAngles: number[] = [];
      const minAngDiff = Math.max(
        1e-6,
        tol.intersectionTolerance / Math.max(1e-4, Math.min(prim.majorRadius, prim.minorRadius))
      );
      for (const a of angles) {
        if (
          uniqueAngles.length === 0 ||
          (Math.abs(a - uniqueAngles[uniqueAngles.length - 1]) > minAngDiff &&
            TWO_PI - a + uniqueAngles[0] > minAngDiff)
        ) {
          uniqueAngles.push(a);
        }
      }

      if (uniqueAngles.length <= 1) {
        const a0 = uniqueAngles.length === 1 ? uniqueAngles[0] : 0;
        const poly: Point2D[] = [];
        const steps = 48;
        for (let k = 0; k < steps; k++) {
          const th = a0 + (k / steps) * TWO_PI;
          poly.push(
            evaluateEllipsePoint(prim.center, prim.majorRadius, prim.minorRadius, prim.rotation, th)
          );
        }
        const bbox = computePolygonBBox(poly);
        isolatedClosedLoops.push({
          segments: [
            {
              sourceEntityId: prim.sourceEntityId,
              paramStart: a0,
              paramEnd: a0 + TWO_PI,
              reversed: false,
            },
          ],
          entityIds: [prim.sourceEntityId],
          polygon: poly,
          bbox,
          signedArea: Math.PI * prim.majorRadius * prim.minorRadius,
          testPoint: { ...prim.center },
          depth: 0,
        });
        continue;
      }

      for (let k = 0; k < uniqueAngles.length; k++) {
        const a0 = uniqueAngles[k];
        const a1 = k + 1 < uniqueAngles.length ? uniqueAngles[k + 1] : uniqueAngles[0] + TWO_PI;
        const sweep = a1 - a0;
        if (sweep <= 1e-6) continue;
        const numSamples = Math.max(8, Math.ceil((sweep / TWO_PI) * 48));
        const samples: Point2D[] = [];
        for (let s = 0; s <= numSamples; s++) {
          const th = a0 + (sweep * s) / numSamples;
          samples.push(
            evaluateEllipsePoint(prim.center, prim.majorRadius, prim.minorRadius, prim.rotation, th)
          );
        }
        subSegments.push({
          id: nextSegId++,
          primIndex: i,
          kind: 'ARC_OF_ELLIPSE',
          sourceEntityId: prim.sourceEntityId,
          slotPartIndex: -1,
          paramStart: a0,
          paramEnd: a1,
          startPt: samples[0],
          endPt: samples[samples.length - 1],
          samples,
          startAngleTangent: evaluateEllipseTangent(prim.majorRadius, prim.minorRadius, prim.rotation, a0, false),
          startCurvatureSign: 1,
          endAngleTangent: evaluateEllipseTangent(prim.majorRadius, prim.minorRadius, prim.rotation, a1, true),
          endCurvatureSign: -1,
          vStart: -1,
          vEnd: -1,
          primitive: prim,
        });
      }
      continue;
    }

    if (prim.kind === 'LINE') {
      const len = dist2D(prim.start, prim.end);
      const minParamDiff = Math.max(1e-7, 1e-5 / Math.max(1e-4, len));
      const allT = [0, ...rawSplits.filter((t) => t > minParamDiff && t < 1 - minParamDiff), 1].sort(
        (a, b) => a - b
      );
      const uniqueT: number[] = [];
      for (const t of allT) {
        if (uniqueT.length === 0 || t - uniqueT[uniqueT.length - 1] > minParamDiff) {
          uniqueT.push(t);
        } else if (t === 1) {
          uniqueT[uniqueT.length - 1] = 1;
        }
      }
      for (let k = 0; k < uniqueT.length - 1; k++) {
        const t0 = uniqueT[k];
        const t1 = uniqueT[k + 1];
        const p0: Point2D = {
          x: prim.start.x + t0 * (prim.end.x - prim.start.x),
          y: prim.start.y + t0 * (prim.end.y - prim.start.y),
        };
        const p1: Point2D = {
          x: prim.start.x + t1 * (prim.end.x - prim.start.x),
          y: prim.start.y + t1 * (prim.end.y - prim.start.y),
        };
        if (dist2D(p0, p1) <= 1e-6) continue;
        const fwdAngle = normalizeAngle2Pi(Math.atan2(p1.y - p0.y, p1.x - p0.x));
        const revAngle = normalizeAngle2Pi(Math.atan2(p0.y - p1.y, p0.x - p1.x));
        subSegments.push({
          id: nextSegId++,
          primIndex: i,
          kind: 'LINE',
          sourceEntityId: prim.sourceEntityId,
          slotPartIndex: prim.slotPartIndex,
          paramStart: encodeSlotParam(prim.slotPartIndex, t0),
          paramEnd: encodeSlotParam(prim.slotPartIndex, t1),
          startPt: p0,
          endPt: p1,
          samples: [p0, p1],
          startAngleTangent: fwdAngle,
          startCurvatureSign: 0,
          endAngleTangent: revAngle,
          endCurvatureSign: 0,
          vStart: -1,
          vEnd: -1,
          primitive: prim,
        });
      }
      continue;
    }

    if (prim.kind === 'ARC') {
      const minAngDiff = Math.max(1e-7, 1e-5 / Math.max(1e-4, prim.radius));
      const pMin = prim.startAngle;
      const pMax = prim.startAngle + prim.sweep;
      const allA = [
        pMin,
        ...rawSplits.filter((a) => a > pMin + minAngDiff && a < pMax - minAngDiff),
        pMax,
      ].sort((a, b) => a - b);
      const uniqueA: number[] = [];
      for (const a of allA) {
        if (uniqueA.length === 0 || a - uniqueA[uniqueA.length - 1] > minAngDiff) {
          uniqueA.push(a);
        } else if (a === pMax) {
          uniqueA[uniqueA.length - 1] = pMax;
        }
      }
      for (let k = 0; k < uniqueA.length - 1; k++) {
        const a0 = uniqueA[k];
        const a1 = uniqueA[k + 1];
        const sw = a1 - a0;
        if (sw <= minAngDiff) continue;
        const numSamples = Math.max(8, Math.ceil((sw / TWO_PI) * 48));
        const samples: Point2D[] = [];
        for (let s = 0; s <= numSamples; s++) {
          const th = a0 + (sw * s) / numSamples;
          samples.push({
            x: prim.center.x + prim.radius * Math.cos(th),
            y: prim.center.y + prim.radius * Math.sin(th),
          });
        }
        const frac0 = (a0 - prim.startAngle) / prim.sweep;
        const frac1 = (a1 - prim.startAngle) / prim.sweep;
        subSegments.push({
          id: nextSegId++,
          primIndex: i,
          kind: 'ARC',
          sourceEntityId: prim.sourceEntityId,
          slotPartIndex: prim.slotPartIndex,
          paramStart: prim.slotPartIndex >= 0 ? encodeSlotParam(prim.slotPartIndex, frac0) : a0,
          paramEnd: prim.slotPartIndex >= 0 ? encodeSlotParam(prim.slotPartIndex, frac1) : a1,
          startPt: samples[0],
          endPt: samples[samples.length - 1],
          samples,
          startAngleTangent: normalizeAngle2Pi(a0 + Math.PI / 2),
          startCurvatureSign: 1,
          endAngleTangent: normalizeAngle2Pi(a1 - Math.PI / 2),
          endCurvatureSign: -1,
          vStart: -1,
          vEnd: -1,
          primitive: prim,
        });
      }
      continue;
    }

    if (prim.kind === 'ARC_OF_ELLIPSE') {
      const charR = Math.max(1e-4, Math.min(prim.majorRadius, prim.minorRadius));
      const minAngDiff = Math.max(1e-7, 1e-5 / charR);
      const pMin = prim.startAngle;
      const pMax = prim.startAngle + prim.sweep;
      const allA = [
        pMin,
        ...rawSplits.filter((a) => a > pMin + minAngDiff && a < pMax - minAngDiff),
        pMax,
      ].sort((a, b) => a - b);
      const uniqueA: number[] = [];
      for (const a of allA) {
        if (uniqueA.length === 0 || a - uniqueA[uniqueA.length - 1] > minAngDiff) {
          uniqueA.push(a);
        } else if (a === pMax) {
          uniqueA[uniqueA.length - 1] = pMax;
        }
      }
      for (let k = 0; k < uniqueA.length - 1; k++) {
        const a0 = uniqueA[k];
        const a1 = uniqueA[k + 1];
        const sw = a1 - a0;
        if (sw <= minAngDiff) continue;
        const numSamples = Math.max(8, Math.ceil((sw / TWO_PI) * 48));
        const samples: Point2D[] = [];
        for (let s = 0; s <= numSamples; s++) {
          const th = a0 + (sw * s) / numSamples;
          samples.push(
            evaluateEllipsePoint(prim.center, prim.majorRadius, prim.minorRadius, prim.rotation, th)
          );
        }
        subSegments.push({
          id: nextSegId++,
          primIndex: i,
          kind: 'ARC_OF_ELLIPSE',
          sourceEntityId: prim.sourceEntityId,
          slotPartIndex: -1,
          paramStart: a0,
          paramEnd: a1,
          startPt: samples[0],
          endPt: samples[samples.length - 1],
          samples,
          startAngleTangent: evaluateEllipseTangent(prim.majorRadius, prim.minorRadius, prim.rotation, a0, false),
          startCurvatureSign: 1,
          endAngleTangent: evaluateEllipseTangent(prim.majorRadius, prim.minorRadius, prim.rotation, a1, true),
          endCurvatureSign: -1,
          vStart: -1,
          vEnd: -1,
          primitive: prim,
        });
      }
      continue;
    }

    if (prim.kind === 'BSPLINE') {
      const startPt = evaluateBSpline(prim.bspline, 0);
      const endPt = evaluateBSpline(prim.bspline, 1);
      const poles = prim.bspline.poles;
      const bsplineCloseTol = Math.max(tol.vertexTolerance, 0.1);
      const polesClosed =
        poles.length >= 3 && dist2D(poles[0], poles[poles.length - 1]) <= bsplineCloseTol;
      const isClosed =
        prim.bspline.periodic ||
        dist2D(startPt, endPt) <= tol.vertexTolerance ||
        (poles.length >= 3 && dist2D(startPt, endPt) <= bsplineCloseTol) ||
        polesClosed;
      if (isClosed && rawSplits.length <= 1) {
        const steps = Math.max(24, prim.bspline.poles.length * 8);
        const poly: Point2D[] = [];
        for (let k = 0; k < steps; k++) {
          poly.push(evaluateBSpline(prim.bspline, k / steps));
        }
        const signedArea = computePolygonSignedArea(poly);
        const oriented = signedArea < 0 ? [...poly].reverse() : poly;
        const bbox = computePolygonBBox(oriented);
        isolatedClosedLoops.push({
          segments: [
            {
              sourceEntityId: prim.sourceEntityId,
              paramStart: 0,
              paramEnd: 1,
              reversed: signedArea < 0,
            },
          ],
          entityIds: [prim.sourceEntityId],
          polygon: oriented,
          bbox,
          signedArea: Math.abs(signedArea),
          testPoint: getInteriorTestPoint(oriented, bbox),
          depth: 0,
        });
        continue;
      }

      const allT = [0, ...rawSplits.filter((t) => t > 1e-4 && t < 1 - 1e-4), 1].sort((a, b) => a - b);
      const uniqueT: number[] = [];
      for (const t of allT) {
        if (uniqueT.length === 0 || t - uniqueT[uniqueT.length - 1] > 1e-4) {
          uniqueT.push(t);
        } else if (t === 1) {
          uniqueT[uniqueT.length - 1] = 1;
        }
      }
      for (let k = 0; k < uniqueT.length - 1; k++) {
        const t0 = uniqueT[k];
        const t1 = uniqueT[k + 1];
        const numSamples = Math.max(12, prim.bspline.poles.length * 4);
        const samples: Point2D[] = [];
        for (let s = 0; s <= numSamples; s++) {
          samples.push(evaluateBSpline(prim.bspline, t0 + ((t1 - t0) * s) / numSamples));
        }
        if (dist2D(samples[0], samples[samples.length - 1]) <= 1e-6 && samples.length <= 2) continue;
        const tanStart = {
          x: samples[1].x - samples[0].x,
          y: samples[1].y - samples[0].y,
        };
        const tanEnd = {
          x: samples[samples.length - 2].x - samples[samples.length - 1].x,
          y: samples[samples.length - 2].y - samples[samples.length - 1].y,
        };
        subSegments.push({
          id: nextSegId++,
          primIndex: i,
          kind: 'BSPLINE',
          sourceEntityId: prim.sourceEntityId,
          slotPartIndex: -1,
          paramStart: t0,
          paramEnd: t1,
          startPt: samples[0],
          endPt: samples[samples.length - 1],
          samples,
          startAngleTangent: normalizeAngle2Pi(Math.atan2(tanStart.y, tanStart.x)),
          startCurvatureSign: 0,
          endAngleTangent: normalizeAngle2Pi(Math.atan2(tanEnd.y, tanEnd.x)),
          endCurvatureSign: 0,
          vStart: -1,
          vEnd: -1,
          primitive: prim,
        });
      }
    }
  }

  return { subSegments, isolatedClosedLoops };
}

export function clusterVertices(
  subSegments: SubSegment2D[],
  vertexTolerance: number
): Point2D[] {
  const endpoints: Point2D[] = [];
  for (const seg of subSegments) {
    endpoints.push(seg.startPt, seg.endPt);
  }
  const m = endpoints.length;
  const parent = new Int32Array(m);
  for (let i = 0; i < m; i++) parent[i] = i;

  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const unite = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      if (dist2D(endpoints[i], endpoints[j]) <= vertexTolerance) {
        unite(i, j);
      }
    }
  }

  const rootToVertexId = new Map<number, number>();
  const sums: Array<{ sx: number; sy: number; count: number }> = [];
  for (let i = 0; i < m; i++) {
    const r = find(i);
    let vid = rootToVertexId.get(r);
    if (vid === undefined) {
      vid = sums.length;
      rootToVertexId.set(r, vid);
      sums.push({ sx: 0, sy: 0, count: 0 });
    }
    sums[vid].sx += endpoints[i].x;
    sums[vid].sy += endpoints[i].y;
    sums[vid].count += 1;
  }

  const vertices: Point2D[] = sums.map((s) => ({
    x: s.sx / s.count,
    y: s.sy / s.count,
  }));

  for (let idx = 0; idx < subSegments.length; idx++) {
    const vStart = rootToVertexId.get(find(idx * 2))!;
    const vEnd = rootToVertexId.get(find(idx * 2 + 1))!;
    subSegments[idx].vStart = vStart;
    subSegments[idx].vEnd = vEnd;
  }

  return vertices;
}

export function deduplicateSegments(subSegments: SubSegment2D[], tol: number): SubSegment2D[] {
  const unique: SubSegment2D[] = [];
  for (const seg of subSegments) {
    const midA = seg.samples[Math.floor(seg.samples.length / 2)];
    const isDup = unique.some((existing) => {
      const samePair =
        (existing.vStart === seg.vStart && existing.vEnd === seg.vEnd) ||
        (existing.vStart === seg.vEnd && existing.vEnd === seg.vStart);
      if (!samePair) return false;
      const midB = existing.samples[Math.floor(existing.samples.length / 2)];
      return dist2D(midA, midB) <= Math.max(tol * 2, 1e-4);
    });
    if (!isDup) {
      unique.push(seg);
    }
  }
  return unique;
}

