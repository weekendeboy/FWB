/**
 * 2D 輪廓多邊形面積、包含測試與 Bullseye 奇偶嵌套拓撲分析器
 * File: FreeWebCad/src/workers/cad/operations/wireFaceNesting.ts
 *
 * 職責：
 * 1. computePolygonSignedArea: Shoelace 算式計算 2D 輪廓有號面積 (CCW 逆時針為正，CW 順時針為負)。
 * 2. isPointInPolygon & getInteriorTestPoint: 2D 射線求交判斷點是否位於多邊形內部與取樣。
 * 3. computePolygonBBox: 2D 多邊形包圍盒計算。
 * 4. checkSegmentsIntersection & distPointToSegment: 兩線段相交檢測與點到線段距離。
 * 5. isPolygonStrictlyInside: 嚴格判定內孔多邊形是否完全被外框包含且具最小安全淨空。
 * 6. buildInwardOffsetPolygon: 凹孔與相切內孔沿法向微內縮保護 (P2-07 凹孔相切防護)。
 * 7. isAngleStrictlyOnArc: 判斷角度是否嚴格落於圓弧有效掃描區間。
 */

import { Point2D } from '../../../types/sketch';

/**
 * 計算 2D 多邊形之有號面積 (Shoelace formula，逆時針為正，順時針為負)
 */
export function computePolygonSignedArea(pts: Point2D[]): number {
  const n = pts.length;
  if (n < 3) return 0;
  let area = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return area * 0.5;
}

/**
 * 2D 射線求交判斷點是否位於多邊形內部 (Point-in-Polygon)
 */
export function isPointInPolygon(p: Point2D, poly: Point2D[]): boolean {
  const n = poly.length;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;

    const intersect =
      yi > p.y !== yj > p.y &&
      p.x < ((xj - xi) * (p.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * 計算多邊形之包圍盒
 */
export function computePolygonBBox(pts: Point2D[]): {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of pts) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * 取得多邊形內部的代表性取樣點
 */
export function getInteriorTestPoint(
  pts: Point2D[],
  bbox: { minX: number; minY: number; maxX: number; maxY: number }
): Point2D {
  // 先嘗試幾何重心
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= pts.length;
  cy /= pts.length;
  const centroid = { x: cx, y: cy };
  if (isPointInPolygon(centroid, pts)) {
    return centroid;
  }

  // 若重心不在多邊形內部 (如凹多邊形)，沿對角線向內取樣
  const midX = (bbox.minX + bbox.maxX) * 0.5;
  const midY = (bbox.minY + bbox.maxY) * 0.5;
  for (let i = 0; i < pts.length; i++) {
    const sample = {
      x: pts[i].x * 0.9 + midX * 0.1,
      y: pts[i].y * 0.9 + midY * 0.1,
    };
    if (isPointInPolygon(sample, pts)) {
      return sample;
    }
  }

  return pts[0];
}

/**
 * 2D 兩線段相交檢測 (非端點穿透交會判定)
 */
export function checkSegmentsIntersection(
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  p4: Point2D,
  tol = 1e-4
): { intersects: boolean; point?: Point2D } {
  const d1x = p2.x - p1.x;
  const d1y = p2.y - p1.y;
  const d2x = p4.x - p3.x;
  const d2y = p4.y - p3.y;

  const cross = d1x * d2y - d1y * d2x;
  if (Math.abs(cross) < 1e-10) {
    return { intersects: false };
  }

  const dx = p3.x - p1.x;
  const dy = p3.y - p1.y;

  const t = (dx * d2y - dy * d2x) / cross;
  const u = (dx * d1y - dy * d1x) / cross;

  if (t > tol && t < 1 - tol && u > tol && u < 1 - tol) {
    return {
      intersects: true,
      point: {
        x: p1.x + t * d1x,
        y: p1.y + t * d1y,
      },
    };
  }

  return { intersects: false };
}

/**
 * 點到線段之垂直/最短歐式距離
 */
export function distPointToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

/**
 * 點到多邊形邊界之最短距離
 */
export function minDistancePointToPolygonBoundary(p: Point2D, poly: Point2D[]): number {
  let minDist = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const d = distPointToSegment(p, a, b);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

/**
 * 計算兩 2D 多邊形頂點與邊界間之最小距離
 */
export function computeMinPolygonDistance(poly1: Point2D[], poly2: Point2D[]): number {
  let minDist = Infinity;
  for (let i = 0; i < poly1.length; i++) {
    const d = minDistancePointToPolygonBoundary(poly1[i], poly2);
    if (d < minDist) minDist = d;
  }
  for (let j = 0; j < poly2.length; j++) {
    const d = minDistancePointToPolygonBoundary(poly2[j], poly1);
    if (d < minDist) minDist = d;
  }
  return minDist;
}

/**
 * 檢驗內孔多邊形是否所有頂點與邊中點皆嚴格位於外框多邊形內部且具最小淨空
 */
export function isPolygonStrictlyInside(
  innerPoly: Point2D[],
  outerPoly: Point2D[],
  minClearance = 1e-6
): boolean {
  if (innerPoly.length < 3 || outerPoly.length < 3) return false;
  for (let i = 0; i < innerPoly.length; i++) {
    const p = innerPoly[i];
    const next = innerPoly[(i + 1) % innerPoly.length];
    if (!isPointInPolygon(p, outerPoly)) return false;
    if (minDistancePointToPolygonBoundary(p, outerPoly) <= minClearance) return false;

    const mid: Point2D = { x: (p.x + next.x) * 0.5, y: (p.y + next.y) * 0.5 };
    if (!isPointInPolygon(mid, outerPoly)) return false;
  }
  return computeMinPolygonDistance(innerPoly, outerPoly) > minClearance;
}

/**
 * 去重連續重合頂點並為每個內孔頂點計算沿多邊形內部法向之區域內縮偏移 (P2-07 凹孔相切防護)
 */
export function buildInwardOffsetPolygon(
  holePoly: Point2D[],
  outerPoly: Point2D[],
  offset = 2e-4
): Point2D[] | null {
  const deduped: Point2D[] = [];
  for (const pt of holePoly) {
    if (
      deduped.length === 0 ||
      Math.hypot(pt.x - deduped[deduped.length - 1].x, pt.y - deduped[deduped.length - 1].y) > 1e-7
    ) {
      deduped.push({ x: pt.x, y: pt.y });
    }
  }
  if (
    deduped.length > 1 &&
    Math.hypot(
      deduped[0].x - deduped[deduped.length - 1].x,
      deduped[0].y - deduped[deduped.length - 1].y
    ) <= 1e-7
  ) {
    deduped.pop();
  }

  const n = deduped.length;
  if (n < 3) return null;

  const area = computePolygonSignedArea(deduped);
  if (Math.abs(area) < 1e-10) return null;
  const inwardSign = area > 0 ? 1 : -1;

  const outerArea = computePolygonSignedArea(outerPoly);
  const outerInwardSign = outerArea > 0 ? 1 : -1;

  const normals: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const a = deduped[i];
    const b = deduped[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-12) {
      const tx = dx / len;
      const ty = dy / len;
      normals.push({ x: -ty * inwardSign, y: tx * inwardSign });
    } else {
      normals.push({ x: 0, y: 0 });
    }
  }

  const findNearestOuterInwardNormal = (p: Point2D): Point2D | null => {
    let bestDist = Infinity;
    let bestNormal: Point2D | null = null;
    for (let i = 0; i < outerPoly.length; i++) {
      const a = outerPoly[i];
      const b = outerPoly[(i + 1) % outerPoly.length];
      const d = distPointToSegment(p, a, b);
      if (d < bestDist) {
        bestDist = d;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len > 1e-12) {
          bestNormal = {
            x: (-dy / len) * outerInwardSign,
            y: (dx / len) * outerInwardSign,
          };
        }
      }
    }
    return bestNormal;
  };

  const result: Point2D[] = [];
  for (let i = 0; i < n; i++) {
    const p = deduped[i];
    const nPrev = normals[(i - 1 + n) % n];
    const nNext = normals[i];
    const bx = nPrev.x + nNext.x;
    const by = nPrev.y + nNext.y;
    const bLen = Math.hypot(bx, by);

    const candidates: Point2D[] = [];
    if (bLen > 1e-6) {
      const ux = bx / bLen;
      const uy = by / bLen;
      const cosHalf = ux * nNext.x + uy * nNext.y;
      const step = cosHalf > 0.25 ? Math.min(offset / cosHalf, offset * 3) : offset;
      candidates.push({ x: p.x + ux * step, y: p.y + uy * step });
    }
    candidates.push(
      { x: p.x + nPrev.x * offset, y: p.y + nPrev.y * offset },
      { x: p.x + nNext.x * offset, y: p.y + nNext.y * offset }
    );
    const outerN = findNearestOuterInwardNormal(p);
    if (outerN) {
      candidates.push({ x: p.x + outerN.x * offset, y: p.y + outerN.y * offset });
    }

    let chosen = candidates[0];
    for (const cand of candidates) {
      if (
        isPointInPolygon(cand, outerPoly) &&
        minDistancePointToPolygonBoundary(cand, outerPoly) > 1e-6
      ) {
        chosen = cand;
        break;
      }
    }
    result.push(chosen);
  }

  return isPolygonStrictlyInside(result, outerPoly, 1e-6) ? result : null;
}

/**
 * 判斷弧度角是否嚴格落於圓弧掃描區間 (排除極小端點容差)
 */
export function isAngleStrictlyOnArc(
  theta: number,
  startAngle: number,
  sweep: number,
  eps = 1e-4
): boolean {
  const twoPi = Math.PI * 2;
  let rel = (theta - startAngle) % twoPi;
  if (rel < 0) rel += twoPi;
  return rel > eps && rel < sweep - eps;
}
