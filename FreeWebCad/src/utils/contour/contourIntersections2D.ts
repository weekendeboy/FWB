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
  type SketchArcOfEllipseEntity,
  type SketchEllipseEntity,
} from '../../types/sketch';
import {
  evaluateBSpline,
  intersectArcWithBSpline,
  intersectCircleWithBSpline,
  intersectSegmentWithBSpline,
} from '../bsplineMath';
import {
  intersectArcWithEllipse,
  intersectCircleWithCircle,
  intersectCircleWithEllipse,
  intersectEllipseWithEllipse,
  intersectSegmentWithCircle,
  intersectSegmentWithEllipse,
} from '../curveIntersections';

import { type Primitive2D, TWO_PI, dist2D, normalizeAngle2Pi, evaluateEllipsePoint, getPrimitiveEndpoints } from './contourPrimitives2D';

export function mapPointToPrimitiveParam(
  pt: Point2D,
  prim: Primitive2D,
  tol: GeometryTolerance
): { param: number; isInterior: boolean; projPoint: Point2D } | null {
  const maxTol = Math.max(tol.intersectionTolerance, tol.vertexTolerance);
  switch (prim.kind) {
    case 'LINE': {
      const dx = prim.end.x - prim.start.x;
      const dy = prim.end.y - prim.start.y;
      const lenSq = dx * dx + dy * dy;
      const len = Math.sqrt(lenSq);
      if (len < 1e-8) return null;
      const t = ((pt.x - prim.start.x) * dx + (pt.y - prim.start.y) * dy) / lenSq;
      const tolT = maxTol / len;
      if (t < -tolT || t > 1 + tolT) return null;
      const clampedT = Math.max(0, Math.min(1, t));
      const proj = { x: prim.start.x + clampedT * dx, y: prim.start.y + clampedT * dy };
      if (dist2D(pt, proj) > maxTol) return null;
      const edgeEps = Math.max(1e-6, tol.intersectionTolerance / len);
      const isInterior = clampedT > edgeEps && clampedT < 1 - edgeEps;
      return { param: clampedT, isInterior, projPoint: proj };
    }
    case 'CIRCLE': {
      const r = dist2D(pt, prim.center);
      if (Math.abs(r - prim.radius) > maxTol) return null;
      const ang = normalizeAngle2Pi(Math.atan2(pt.y - prim.center.y, pt.x - prim.center.x));
      return {
        param: ang,
        isInterior: true,
        projPoint: {
          x: prim.center.x + prim.radius * Math.cos(ang),
          y: prim.center.y + prim.radius * Math.sin(ang),
        },
      };
    }
    case 'ARC': {
      const r = dist2D(pt, prim.center);
      if (Math.abs(r - prim.radius) > maxTol) return null;
      const ang = normalizeAngle2Pi(Math.atan2(pt.y - prim.center.y, pt.x - prim.center.x));
      const angTol = maxTol / Math.max(1e-4, prim.radius);
      const diff = normalizeAngle2Pi(ang - prim.startAngle);
      let rel = diff;
      if (rel > prim.sweep + angTol && TWO_PI - rel <= angTol) {
        rel = 0;
      }
      if (rel > prim.sweep + angTol) return null;
      const clampedRel = Math.max(0, Math.min(prim.sweep, rel));
      const theta = prim.startAngle + clampedRel;
      const epsAng = Math.max(1e-6, tol.intersectionTolerance / Math.max(1e-4, prim.radius));
      return {
        param: theta,
        isInterior: clampedRel > epsAng && clampedRel < prim.sweep - epsAng,
        projPoint: {
          x: prim.center.x + prim.radius * Math.cos(theta),
          y: prim.center.y + prim.radius * Math.sin(theta),
        },
      };
    }
    case 'ELLIPSE': {
      const cosT = Math.cos(prim.rotation);
      const sinT = Math.sin(prim.rotation);
      const rx = pt.x - prim.center.x;
      const ry = pt.y - prim.center.y;
      const lx = rx * cosT + ry * sinT;
      const ly = -rx * sinT + ry * cosT;
      const ang = normalizeAngle2Pi(Math.atan2(ly / prim.minorRadius, lx / prim.majorRadius));
      const proj = evaluateEllipsePoint(prim.center, prim.majorRadius, prim.minorRadius, prim.rotation, ang);
      if (dist2D(pt, proj) > maxTol) return null;
      return { param: ang, isInterior: true, projPoint: proj };
    }
    case 'ARC_OF_ELLIPSE': {
      const cosT = Math.cos(prim.rotation);
      const sinT = Math.sin(prim.rotation);
      const rx = pt.x - prim.center.x;
      const ry = pt.y - prim.center.y;
      const lx = rx * cosT + ry * sinT;
      const ly = -rx * sinT + ry * cosT;
      const ang = normalizeAngle2Pi(Math.atan2(ly / prim.minorRadius, lx / prim.majorRadius));
      const charR = Math.max(1e-4, Math.min(prim.majorRadius, prim.minorRadius));
      const angTol = maxTol / charR;
      let diff = normalizeAngle2Pi(ang - prim.startAngle);
      if (diff > prim.sweep + angTol && TWO_PI - diff <= angTol) diff = 0;
      if (diff > prim.sweep + angTol) return null;
      const clampedRel = Math.max(0, Math.min(prim.sweep, diff));
      const theta = prim.startAngle + clampedRel;
      const proj = evaluateEllipsePoint(prim.center, prim.majorRadius, prim.minorRadius, prim.rotation, theta);
      if (dist2D(pt, proj) > maxTol) return null;
      const epsAng = Math.max(1e-6, tol.intersectionTolerance / charR);
      return {
        param: theta,
        isInterior: clampedRel > epsAng && clampedRel < prim.sweep - epsAng,
        projPoint: proj,
      };
    }
    case 'BSPLINE': {
      const steps = 64;
      let bestT = 0;
      let bestDist = Infinity;
      let bestPt = evaluateBSpline(prim.bspline, 0);
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const p = evaluateBSpline(prim.bspline, t);
        const d = dist2D(pt, p);
        if (d < bestDist) {
          bestDist = d;
          bestT = t;
          bestPt = p;
        }
      }
      if (bestDist > maxTol * 4) return null;
      return {
        param: bestT,
        isInterior: bestT > 1e-4 && bestT < 1 - 1e-4,
        projPoint: bestPt,
      };
    }
  }
}

export function recordIntersectionPoint(
  points: Point2D[],
  pt: Point2D,
  tol: number
): void {
  const dedupTol = Math.max(tol, 1e-4);
  if (!points.some((p) => dist2D(p, pt) <= dedupTol)) {
    points.push({ x: pt.x, y: pt.y });
  }
}

export function collectPrimitiveIntersections(
  primitives: Primitive2D[],
  tol: GeometryTolerance
): { splitParams: number[][]; intersectionPoints: Point2D[] } {
  const n = primitives.length;
  const splitParams: number[][] = Array.from({ length: n }, () => []);
  const intersectionPoints: Point2D[] = [];

  const registerHitOnPair = (
    idxA: number,
    idxB: number,
    pt: Point2D,
    forceRecord = false
  ): void => {
    const mapA = mapPointToPrimitiveParam(pt, primitives[idxA], tol);
    const mapB = mapPointToPrimitiveParam(pt, primitives[idxB], tol);
    if (!mapA || !mapB) return;
    if (mapA.isInterior) splitParams[idxA].push(mapA.param);
    if (mapB.isInterior) splitParams[idxB].push(mapB.param);
    if (forceRecord || mapA.isInterior || mapB.isInterior) {
      recordIntersectionPoint(intersectionPoints, mapA.projPoint, tol.intersectionTolerance);
    }
  };

  for (let i = 0; i < n; i++) {
    const a = primitives[i];
    for (let j = i + 1; j < n; j++) {
      const b = primitives[j];

      // 1. 端點落於另一圖元內部檢查 (T 型交點 / 微間隙貼合)
      for (const ep of getPrimitiveEndpoints(b)) {
        const hitOnA = mapPointToPrimitiveParam(ep, a, tol);
        if (hitOnA && hitOnA.isInterior) {
          splitParams[i].push(hitOnA.param);
          recordIntersectionPoint(intersectionPoints, hitOnA.projPoint, tol.intersectionTolerance);
        }
      }
      for (const ep of getPrimitiveEndpoints(a)) {
        const hitOnB = mapPointToPrimitiveParam(ep, b, tol);
        if (hitOnB && hitOnB.isInterior) {
          splitParams[j].push(hitOnB.param);
          recordIntersectionPoint(intersectionPoints, hitOnB.projPoint, tol.intersectionTolerance);
        }
      }

      // 2. 兩圖元解析/數值求交
      if (a.kind === 'LINE' && b.kind === 'LINE') {
        const d1x = a.end.x - a.start.x;
        const d1y = a.end.y - a.start.y;
        const d2x = b.end.x - b.start.x;
        const d2y = b.end.y - b.start.y;
        const len1 = Math.hypot(d1x, d1y);
        const len2 = Math.hypot(d2x, d2y);
        const cross = d1x * d2y - d1y * d2x;
        if (Math.abs(cross) > 1e-9 * Math.max(1, len1 * len2)) {
          const t = ((b.start.x - a.start.x) * d2y - (b.start.y - a.start.y) * d2x) / cross;
          const u = ((b.start.x - a.start.x) * d1y - (b.start.y - a.start.y) * d1x) / cross;
          const tolT = tol.vertexTolerance / Math.max(1e-6, len1);
          const tolU = tol.vertexTolerance / Math.max(1e-6, len2);
          if (t >= -tolT && t <= 1 + tolT && u >= -tolU && u <= 1 + tolU) {
            const ct = Math.max(0, Math.min(1, t));
            const cu = Math.max(0, Math.min(1, u));
            const pA = { x: a.start.x + ct * d1x, y: a.start.y + ct * d1y };
            const pB = { x: b.start.x + cu * d2x, y: b.start.y + cu * d2y };
            if (dist2D(pA, pB) <= Math.max(tol.intersectionTolerance, tol.vertexTolerance) * 2) {
              registerHitOnPair(i, j, { x: (pA.x + pB.x) * 0.5, y: (pA.y + pB.y) * 0.5 });
            }
          }
        }
      } else if (a.kind === 'LINE' && (b.kind === 'CIRCLE' || b.kind === 'ARC')) {
        const hits = intersectSegmentWithCircle(a.start, a.end, b.center, b.radius);
        for (const h of hits) registerHitOnPair(i, j, h.point);
      } else if ((a.kind === 'CIRCLE' || a.kind === 'ARC') && b.kind === 'LINE') {
        const hits = intersectSegmentWithCircle(b.start, b.end, a.center, a.radius);
        for (const h of hits) registerHitOnPair(i, j, h.point);
      } else if (
        (a.kind === 'CIRCLE' || a.kind === 'ARC') &&
        (b.kind === 'CIRCLE' || b.kind === 'ARC')
      ) {
        const hits = intersectCircleWithCircle(a.center, a.radius, b.center, b.radius);
        for (const pt of hits) registerHitOnPair(i, j, pt);
      } else if (a.kind === 'LINE' && (b.kind === 'ELLIPSE' || b.kind === 'ARC_OF_ELLIPSE')) {
        const entB: SketchEllipseEntity | SketchArcOfEllipseEntity =
          b.kind === 'ELLIPSE'
            ? {
                id: b.sourceEntityId,
                type: 'ELLIPSE',
                center: b.center,
                majorRadius: b.majorRadius,
                minorRadius: b.minorRadius,
                rotation: b.rotation,
                isConstruction: false,
              }
            : {
                id: b.sourceEntityId,
                type: 'ARC_OF_ELLIPSE',
                center: b.center,
                majorRadius: b.majorRadius,
                minorRadius: b.minorRadius,
                rotation: b.rotation,
                startAngle: b.startAngle,
                endAngle: b.startAngle + b.sweep,
                isConstruction: false,
              };
        const hits = intersectSegmentWithEllipse(a.start, a.end, entB);
        for (const h of hits) registerHitOnPair(i, j, h.point);
      } else if ((a.kind === 'ELLIPSE' || a.kind === 'ARC_OF_ELLIPSE') && b.kind === 'LINE') {
        const entA: SketchEllipseEntity | SketchArcOfEllipseEntity =
          a.kind === 'ELLIPSE'
            ? {
                id: a.sourceEntityId,
                type: 'ELLIPSE',
                center: a.center,
                majorRadius: a.majorRadius,
                minorRadius: a.minorRadius,
                rotation: a.rotation,
                isConstruction: false,
              }
            : {
                id: a.sourceEntityId,
                type: 'ARC_OF_ELLIPSE',
                center: a.center,
                majorRadius: a.majorRadius,
                minorRadius: a.minorRadius,
                rotation: a.rotation,
                startAngle: a.startAngle,
                endAngle: a.startAngle + a.sweep,
                isConstruction: false,
              };
        const hits = intersectSegmentWithEllipse(b.start, b.end, entA);
        for (const h of hits) registerHitOnPair(i, j, h.point);
      } else if (
        (a.kind === 'CIRCLE' || a.kind === 'ARC') &&
        (b.kind === 'ELLIPSE' || b.kind === 'ARC_OF_ELLIPSE')
      ) {
        const entB: SketchEllipseEntity | SketchArcOfEllipseEntity =
          b.kind === 'ELLIPSE'
            ? {
                id: b.sourceEntityId,
                type: 'ELLIPSE',
                center: b.center,
                majorRadius: b.majorRadius,
                minorRadius: b.minorRadius,
                rotation: b.rotation,
                isConstruction: false,
              }
            : {
                id: b.sourceEntityId,
                type: 'ARC_OF_ELLIPSE',
                center: b.center,
                majorRadius: b.majorRadius,
                minorRadius: b.minorRadius,
                rotation: b.rotation,
                startAngle: b.startAngle,
                endAngle: b.startAngle + b.sweep,
                isConstruction: false,
              };
        const hits =
          a.kind === 'CIRCLE'
            ? intersectCircleWithEllipse(a.center, a.radius, entB)
            : intersectArcWithEllipse(
                {
                  id: a.sourceEntityId,
                  type: 'ARC',
                  center: a.center,
                  radius: a.radius,
                  startAngle: a.startAngle,
                  endAngle: a.startAngle + a.sweep,
                  isConstruction: false,
                },
                entB
              );
        for (const h of hits) registerHitOnPair(i, j, h.point);
      } else if (
        (a.kind === 'ELLIPSE' || a.kind === 'ARC_OF_ELLIPSE') &&
        (b.kind === 'CIRCLE' || b.kind === 'ARC')
      ) {
        const entA: SketchEllipseEntity | SketchArcOfEllipseEntity =
          a.kind === 'ELLIPSE'
            ? {
                id: a.sourceEntityId,
                type: 'ELLIPSE',
                center: a.center,
                majorRadius: a.majorRadius,
                minorRadius: a.minorRadius,
                rotation: a.rotation,
                isConstruction: false,
              }
            : {
                id: a.sourceEntityId,
                type: 'ARC_OF_ELLIPSE',
                center: a.center,
                majorRadius: a.majorRadius,
                minorRadius: a.minorRadius,
                rotation: a.rotation,
                startAngle: a.startAngle,
                endAngle: a.startAngle + a.sweep,
                isConstruction: false,
              };
        const hits =
          b.kind === 'CIRCLE'
            ? intersectCircleWithEllipse(b.center, b.radius, entA)
            : intersectArcWithEllipse(
                {
                  id: b.sourceEntityId,
                  type: 'ARC',
                  center: b.center,
                  radius: b.radius,
                  startAngle: b.startAngle,
                  endAngle: b.startAngle + b.sweep,
                  isConstruction: false,
                },
                entA
              );
        for (const h of hits) registerHitOnPair(i, j, h.point);
      } else if (
        (a.kind === 'ELLIPSE' || a.kind === 'ARC_OF_ELLIPSE') &&
        (b.kind === 'ELLIPSE' || b.kind === 'ARC_OF_ELLIPSE')
      ) {
        const makeEnt = (p: typeof a): SketchEllipseEntity | SketchArcOfEllipseEntity =>
          p.kind === 'ELLIPSE'
            ? {
                id: p.sourceEntityId,
                type: 'ELLIPSE',
                center: p.center,
                majorRadius: p.majorRadius,
                minorRadius: p.minorRadius,
                rotation: p.rotation,
                isConstruction: false,
              }
            : {
                id: p.sourceEntityId,
                type: 'ARC_OF_ELLIPSE',
                center: p.center,
                majorRadius: p.majorRadius,
                minorRadius: p.minorRadius,
                rotation: p.rotation,
                startAngle: p.startAngle,
                endAngle: p.startAngle + p.sweep,
                isConstruction: false,
              };
        const hits = intersectEllipseWithEllipse(makeEnt(a), makeEnt(b));
        for (const h of hits) registerHitOnPair(i, j, h.point);
      } else if (a.kind === 'BSPLINE' || b.kind === 'BSPLINE') {
        const bspPrim = a.kind === 'BSPLINE' ? a : (b as Extract<Primitive2D, { kind: 'BSPLINE' }>);
        const otherPrim = a.kind === 'BSPLINE' ? b : a;
        const bspIdx = a.kind === 'BSPLINE' ? i : j;
        const otherIdx = a.kind === 'BSPLINE' ? j : i;
        if (otherPrim.kind === 'LINE') {
          const hits = intersectSegmentWithBSpline(otherPrim.start, otherPrim.end, bspPrim.bspline);
          for (const h of hits) {
            registerHitOnPair(bspIdx, otherIdx, h.point);
          }
        } else if (otherPrim.kind === 'CIRCLE') {
          const hits = intersectCircleWithBSpline(otherPrim.center, otherPrim.radius, bspPrim.bspline);
          for (const h of hits) {
            registerHitOnPair(bspIdx, otherIdx, h.point);
          }
        } else if (otherPrim.kind === 'ARC') {
          const hits = intersectArcWithBSpline(
            {
              id: otherPrim.sourceEntityId,
              type: 'ARC',
              center: otherPrim.center,
              radius: otherPrim.radius,
              startAngle: otherPrim.startAngle,
              endAngle: otherPrim.startAngle + otherPrim.sweep,
              isConstruction: false,
            },
            bspPrim.bspline
          );
          for (const h of hits) {
            registerHitOnPair(bspIdx, otherIdx, h.point);
          }
        }
      }
    }
  }

  return { splitParams, intersectionPoints };
}

