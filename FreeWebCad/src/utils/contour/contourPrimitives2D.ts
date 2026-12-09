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
  DEFAULT_GEOMETRY_TOLERANCE,
  type ContourSegmentRef,
  type GeometryTolerance,
  type Point2D,
  type SketchBSplineEntity,
  type SketchEntity,
  type SketchSlotEntity,
} from '../../types/sketch';
import {
  evaluateBSpline,
} from '../bsplineMath';


export type Primitive2D =
  | {
      kind: 'LINE';
      sourceEntityId: string;
      slotPartIndex: number;
      start: Point2D;
      end: Point2D;
    }
  | {
      kind: 'CIRCLE';
      sourceEntityId: string;
      slotPartIndex: number;
      center: Point2D;
      radius: number;
    }
  | {
      kind: 'ARC';
      sourceEntityId: string;
      slotPartIndex: number;
      center: Point2D;
      radius: number;
      startAngle: number;
      sweep: number;
    }
  | {
      kind: 'ELLIPSE';
      sourceEntityId: string;
      slotPartIndex: number;
      center: Point2D;
      majorRadius: number;
      minorRadius: number;
      rotation: number;
    }
  | {
      kind: 'ARC_OF_ELLIPSE';
      sourceEntityId: string;
      slotPartIndex: number;
      center: Point2D;
      majorRadius: number;
      minorRadius: number;
      rotation: number;
      startAngle: number;
      sweep: number;
    }
  | {
      kind: 'BSPLINE';
      sourceEntityId: string;
      slotPartIndex: number;
      bspline: SketchBSplineEntity;
    };

export interface SubSegment2D {
  id: number;
  primIndex: number;
  kind: 'LINE' | 'ARC' | 'ARC_OF_ELLIPSE' | 'BSPLINE' | 'CLOSED_CIRCLE' | 'CLOSED_ELLIPSE' | 'CLOSED_BSPLINE';
  sourceEntityId: string;
  slotPartIndex: number;
  paramStart: number;
  paramEnd: number;
  startPt: Point2D;
  endPt: Point2D;
  /** 沿正向 (paramStart -> paramEnd) 之離散點列，含起終點 */
  samples: Point2D[];
  /** 正向起始切線角與曲率符號 */
  startAngleTangent: number;
  startCurvatureSign: number;
  /** 反向起始切線角（從 endPt 往 startPt）與曲率符號 */
  endAngleTangent: number;
  endCurvatureSign: number;
  vStart: number;
  vEnd: number;
  primitive: Primitive2D;
}

export interface HalfEdge {
  id: number;
  from: number;
  to: number;
  seg: SubSegment2D;
  reversed: boolean;
  outAngle: number;
  curvatureSign: number;
  twinId: number;
}

export interface ElementaryLoop {
  segments: ContourSegmentRef[];
  entityIds: string[];
  polygon: Point2D[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  signedArea: number;
  testPoint: Point2D;
  depth: number;
}

export const TWO_PI = Math.PI * 2;
export const MIN_LOOP_AREA = 1e-6;

export function mergeTolerances(partial?: Partial<GeometryTolerance>): GeometryTolerance {
  return {
    vertexTolerance: partial?.vertexTolerance ?? DEFAULT_GEOMETRY_TOLERANCE.vertexTolerance,
    intersectionTolerance:
      partial?.intersectionTolerance ?? DEFAULT_GEOMETRY_TOLERANCE.intersectionTolerance,
    approximationTolerance:
      partial?.approximationTolerance ?? DEFAULT_GEOMETRY_TOLERANCE.approximationTolerance,
    fuzzyTolerance: partial?.fuzzyTolerance ?? DEFAULT_GEOMETRY_TOLERANCE.fuzzyTolerance,
  };
}

export function toEntityArray(entities: SketchEntity[] | Record<string, SketchEntity>): SketchEntity[] {
  return Array.isArray(entities) ? entities : Object.values(entities);
}

export function normalizeAngle2Pi(angle: number): number {
  let a = angle % TWO_PI;
  if (a < 0) a += TWO_PI;
  if (Math.abs(a - TWO_PI) < 1e-12) a = 0;
  return a;
}

export function normalizeArcSweep(startAngle: number, endAngle: number): number {
  let sweep = (endAngle - startAngle) % TWO_PI;
  if (sweep <= 0) sweep += TWO_PI;
  return sweep;
}

export function dist2D(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function evaluateEllipsePoint(
  center: Point2D,
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  theta: number
): Point2D {
  const cosT = Math.cos(rotation);
  const sinT = Math.sin(rotation);
  const lx = majorRadius * Math.cos(theta);
  const ly = minorRadius * Math.sin(theta);
  return {
    x: center.x + lx * cosT - ly * sinT,
    y: center.y + lx * sinT + ly * cosT,
  };
}

export function evaluateEllipseTangent(
  majorRadius: number,
  minorRadius: number,
  rotation: number,
  theta: number,
  reverse = false
): number {
  const cosT = Math.cos(rotation);
  const sinT = Math.sin(rotation);
  const dlx = -majorRadius * Math.sin(theta);
  const dly = minorRadius * Math.cos(theta);
  const gx = dlx * cosT - dly * sinT;
  const gy = dlx * sinT + dly * cosT;
  return normalizeAngle2Pi(Math.atan2(reverse ? -gy : gy, reverse ? -gx : gx));
}

export function expandEntitiesToPrimitives(
  entityList: SketchEntity[]
): { primitives: Primitive2D[]; activeSourceIds: string[] } {
  const primitives: Primitive2D[] = [];
  const activeSourceIds: string[] = [];

  for (const ent of entityList) {
    if (ent.isConstruction || ent.type === 'POINT') continue;

    switch (ent.type) {
      case 'LINE': {
        if (dist2D(ent.start, ent.end) <= 1e-6) continue;
        activeSourceIds.push(ent.id);
        primitives.push({
          kind: 'LINE',
          sourceEntityId: ent.id,
          slotPartIndex: -1,
          start: { ...ent.start },
          end: { ...ent.end },
        });
        break;
      }
      case 'CIRCLE': {
        if (ent.radius <= 1e-6) continue;
        activeSourceIds.push(ent.id);
        primitives.push({
          kind: 'CIRCLE',
          sourceEntityId: ent.id,
          slotPartIndex: -1,
          center: { ...ent.center },
          radius: ent.radius,
        });
        break;
      }
      case 'ARC': {
        const sweep = normalizeArcSweep(ent.startAngle, ent.endAngle);
        if (ent.radius <= 1e-6 || sweep <= 1e-6) continue;
        activeSourceIds.push(ent.id);
        primitives.push({
          kind: 'ARC',
          sourceEntityId: ent.id,
          slotPartIndex: -1,
          center: { ...ent.center },
          radius: ent.radius,
          startAngle: ent.startAngle,
          sweep,
        });
        break;
      }
      case 'ELLIPSE': {
        if (ent.majorRadius <= 1e-6 || ent.minorRadius <= 1e-6) continue;
        activeSourceIds.push(ent.id);
        primitives.push({
          kind: 'ELLIPSE',
          sourceEntityId: ent.id,
          slotPartIndex: -1,
          center: { ...ent.center },
          majorRadius: ent.majorRadius,
          minorRadius: ent.minorRadius,
          rotation: ent.rotation,
        });
        break;
      }
      case 'ARC_OF_ELLIPSE': {
        const sweep = normalizeArcSweep(ent.startAngle, ent.endAngle);
        if (ent.majorRadius <= 1e-6 || ent.minorRadius <= 1e-6 || sweep <= 1e-6) continue;
        activeSourceIds.push(ent.id);
        primitives.push({
          kind: 'ARC_OF_ELLIPSE',
          sourceEntityId: ent.id,
          slotPartIndex: -1,
          center: { ...ent.center },
          majorRadius: ent.majorRadius,
          minorRadius: ent.minorRadius,
          rotation: ent.rotation,
          startAngle: ent.startAngle,
          sweep,
        });
        break;
      }
      case 'BSPLINE': {
        if (!ent.poles || ent.poles.length < 2) continue;
        activeSourceIds.push(ent.id);
        primitives.push({
          kind: 'BSPLINE',
          sourceEntityId: ent.id,
          slotPartIndex: -1,
          bspline: ent,
        });
        break;
      }
      case 'SLOT': {
        const slot = ent as SketchSlotEntity;
        const dx = slot.center2.x - slot.center1.x;
        const dy = slot.center2.y - slot.center1.y;
        const len = Math.hypot(dx, dy);
        const r = slot.radius;
        if (len <= 1e-6 || r <= 1e-6) continue;
        activeSourceIds.push(ent.id);
        const ang = Math.atan2(dy, dx);
        const pA: Point2D = { x: slot.center1.x - r * Math.sin(ang), y: slot.center1.y + r * Math.cos(ang) };
        const pB: Point2D = { x: slot.center2.x - r * Math.sin(ang), y: slot.center2.y + r * Math.cos(ang) };
        const pC: Point2D = { x: slot.center2.x + r * Math.sin(ang), y: slot.center2.y - r * Math.cos(ang) };
        const pD: Point2D = { x: slot.center1.x + r * Math.sin(ang), y: slot.center1.y - r * Math.cos(ang) };
        primitives.push(
          { kind: 'LINE', sourceEntityId: slot.id, slotPartIndex: 0, start: pA, end: pB },
          {
            kind: 'ARC',
            sourceEntityId: slot.id,
            slotPartIndex: 1,
            center: { ...slot.center2 },
            radius: r,
            startAngle: ang - Math.PI / 2,
            sweep: Math.PI,
          },
          { kind: 'LINE', sourceEntityId: slot.id, slotPartIndex: 2, start: pC, end: pD },
          {
            kind: 'ARC',
            sourceEntityId: slot.id,
            slotPartIndex: 3,
            center: { ...slot.center1 },
            radius: r,
            startAngle: ang + Math.PI / 2,
            sweep: Math.PI,
          }
        );
        break;
      }
      default:
        break;
    }
  }

  return { primitives, activeSourceIds };
}

export function getPrimitiveEndpoints(prim: Primitive2D): Point2D[] {
  switch (prim.kind) {
    case 'LINE':
      return [prim.start, prim.end];
    case 'ARC': {
      const startPt = {
        x: prim.center.x + prim.radius * Math.cos(prim.startAngle),
        y: prim.center.y + prim.radius * Math.sin(prim.startAngle),
      };
      const endPt = {
        x: prim.center.x + prim.radius * Math.cos(prim.startAngle + prim.sweep),
        y: prim.center.y + prim.radius * Math.sin(prim.startAngle + prim.sweep),
      };
      return [startPt, endPt];
    }
    case 'ARC_OF_ELLIPSE':
      return [
        evaluateEllipsePoint(prim.center, prim.majorRadius, prim.minorRadius, prim.rotation, prim.startAngle),
        evaluateEllipsePoint(
          prim.center,
          prim.majorRadius,
          prim.minorRadius,
          prim.rotation,
          prim.startAngle + prim.sweep
        ),
      ];
    case 'BSPLINE': {
      if (prim.bspline.periodic) return [];
      const s = evaluateBSpline(prim.bspline, 0);
      const e = evaluateBSpline(prim.bspline, 1);
      return dist2D(s, e) <= 1e-4 ? [] : [s, e];
    }
    default:
      return [];
  }
}

