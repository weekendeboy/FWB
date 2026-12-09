/**
 * SolidWorks 智慧型尺寸 (Smart Dimension) 幾何數值運算、座標解析與字串格式化
 * File: FreeWebCad/src/viewport/dimension/dimensionMath.ts
 */

import * as THREE from 'three';
import {
  Point2D,
  SketchEntity,
  SketchEntityType,
  SketchLineEntity,
  SketchConstraint,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';

export interface SmartDimensionOverlayProps {
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera | null;
  plane: SketchPlaneDefinition;
  containerRef: React.RefObject<HTMLDivElement | null>;
  cameraVersion?: number;
}

export interface DimensionTargetRef {
  entityId: string;
  subIndex?: number;
  type: SketchEntityType;
  point?: Point2D;
}

export interface DimensionBadgeRect {
  constraintId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  value: number;
  unit: 'mm' | 'deg';
}

export interface DimensionHitItem {
  constraintId: string;
  type: string;
  badgeRect: { x: number; y: number; width: number; height: number };
  lineSegment?: { p1: { x: number; y: number }; p2: { x: number; y: number } };
  arcCenter?: { x: number; y: number };
  arcRadius?: number;
}

export function generateDimId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function distToSegment(
  p: { x: number; y: number },
  v: { x: number; y: number },
  w: { x: number; y: number }
): number {
  const l2 = Math.hypot(v.x - w.x, v.y - w.y) ** 2;
  if (l2 === 0) return Math.hypot(p.x - v.x, p.y - v.y);
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (v.x + t * (w.x - v.x)), p.y - (v.y + t * (w.y - v.y)));
}

/** 輔助解析約束 Target 之草圖座標 */
export function resolveTargetCoords(
  target: { entityId: string; subIndex?: number },
  entities: Record<string, SketchEntity>
): Point2D | null {
  if (target.entityId === 'ORIGIN') return { x: 0, y: 0 };
  const ent = entities[target.entityId];
  if (!ent) return null;

  if (ent.type === 'POINT') return ent.position;
  if (ent.type === 'LINE') {
    if (target.subIndex === 1) return ent.end;
    return ent.start;
  }
  if (ent.type === 'CIRCLE' || ent.type === 'ARC') {
    if (ent.type === 'ARC') {
      if (target.subIndex === 0) return arcStartPoint(ent);
      if (target.subIndex === 1) return arcEndPoint(ent);
    }
    return ent.center;
  }
  if (ent.type === 'SLOT') {
    return target.subIndex === 1 ? ent.center2 : ent.center1;
  }
  return null;
}

/** 判斷兩直線是否幾何平行，並回傳垂直/水平取向與法向距離 */
export function checkLinesParallel(
  line1: SketchLineEntity,
  line2: SketchLineEntity
): { isParallel: boolean; isHorizontal: boolean; isVertical: boolean; dist: number } {
  const dx1 = line1.end.x - line1.start.x;
  const dy1 = line1.end.y - line1.start.y;
  const dx2 = line2.end.x - line2.start.x;
  const dy2 = line2.end.y - line2.start.y;
  const len1 = Math.hypot(dx1, dy1) || 1;
  const len2 = Math.hypot(dx2, dy2) || 1;
  const dot = Math.abs((dx1 * dx2 + dy1 * dy2) / (len1 * len2));
  const isParallel = dot >= 0.996;
  const isHorizontal = Math.abs(dy1 / len1) < 0.08 && Math.abs(dy2 / len2) < 0.08;
  const isVertical = Math.abs(dx1 / len1) < 0.08 && Math.abs(dx2 / len2) < 0.08;
  const dist =
    Math.abs((line1.start.x - line2.start.x) * dy2 - (line1.start.y - line2.start.y) * dx2) / len2;
  return { isParallel, isHorizontal, isVertical, dist };
}

/** 計算兩線段之無窮延伸交點 (Intersection) */
export function calculateLineIntersection(
  l1: SketchLineEntity,
  l2: SketchLineEntity
): Point2D | null {
  const x1 = l1.start.x, y1 = l1.start.y;
  const x2 = l1.end.x, y2 = l1.end.y;
  const x3 = l2.start.x, y3 = l2.start.y;
  const x4 = l2.end.x, y4 = l2.end.y;

  const det = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(det) < 1e-6) return null;

  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / det;
  return { x: x1 + t * (x2 - x1), y: y1 + t * (y2 - y1) };
}

/** 即時測量圖元尺寸 (支援從動參考尺寸與驅動尺寸) */
export function getDimensionDisplayValue(
  c: SketchConstraint,
  entities: Record<string, SketchEntity>
): number {
  if (c.isDriving && c.value !== undefined) {
    return c.value;
  }

  if (c.type === 'DIAMETER') {
    if (c.isDriving && c.value !== undefined) {
      return c.value;
    }
    const ent = entities[c.targets[0]?.entityId];
    if (ent?.type === 'CIRCLE' || ent?.type === 'ARC' || ent?.type === 'SLOT') {
      return (ent as { radius: number }).radius * 2;
    }
    return c.value ?? 0;
  }

  if (c.type === 'DISTANCE') {
    if (c.targets.length === 1) {
      const ent = entities[c.targets[0].entityId];
      if (ent?.type === 'LINE') {
        const l = ent as SketchLineEntity;
        return Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y);
      }
      if (ent?.type === 'CIRCLE' || ent?.type === 'ARC' || ent?.type === 'SLOT') {
        return (ent as { radius: number }).radius;
      }
    } else if (c.targets.length >= 2) {
      if (
        entities[c.targets[0].entityId]?.type === 'LINE' &&
        entities[c.targets[1].entityId]?.type === 'LINE'
      ) {
        const l1 = entities[c.targets[0].entityId] as SketchLineEntity;
        const l2 = entities[c.targets[1].entityId] as SketchLineEntity;
        const dx2 = l2.end.x - l2.start.x;
        const dy2 = l2.end.y - l2.start.y;
        const len2 = Math.hypot(dx2, dy2) || 1;
        return (
          Math.abs((l1.start.x - l2.start.x) * dy2 - (l1.start.y - l2.start.y) * dx2) / len2
        );
      }
      const isTwoCircles =
        (entities[c.targets[0].entityId]?.type === 'CIRCLE' ||
          entities[c.targets[0].entityId]?.type === 'ARC') &&
        (entities[c.targets[1].entityId]?.type === 'CIRCLE' ||
          entities[c.targets[1].entityId]?.type === 'ARC');
      if (isTwoCircles && c.circleDistanceMode) {
        const ent1 = entities[c.targets[0].entityId] as { center: Point2D; radius: number };
        const ent2 = entities[c.targets[1].entityId] as { center: Point2D; radius: number };
        const centerDist = Math.hypot(ent2.center.x - ent1.center.x, ent2.center.y - ent1.center.y);
        if (c.circleDistanceMode === 'MIN') {
          return Math.max(0, centerDist - ent1.radius - ent2.radius);
        } else if (c.circleDistanceMode === 'MAX') {
          return centerDist + ent1.radius + ent2.radius;
        }
        return centerDist;
      }
      const p1 = resolveTargetCoords(c.targets[0], entities);
      const p2 = resolveTargetCoords(c.targets[1], entities);
      if (p1 && p2) return Math.hypot(p2.x - p1.x, p2.y - p1.y);
    }
  } else if (c.type === 'DISTANCE_X') {
    if (c.targets.length >= 2) {
      const p1 = resolveTargetCoords(c.targets[0], entities);
      const p2 = resolveTargetCoords(c.targets[1], entities);
      if (p1 && p2) return Math.abs(p2.x - p1.x);
    }
  } else if (c.type === 'DISTANCE_Y') {
    if (c.targets.length >= 2) {
      const p1 = resolveTargetCoords(c.targets[0], entities);
      const p2 = resolveTargetCoords(c.targets[1], entities);
      if (p1 && p2) return Math.abs(p2.y - p1.y);
    }
  } else if (c.type === 'ANGLE') {
    if (c.targets.length >= 2) {
      const l1 = entities[c.targets[0].entityId] as SketchLineEntity | undefined;
      const l2 = entities[c.targets[1].entityId] as SketchLineEntity | undefined;
      if (l1 && l2) {
        const a1 = Math.atan2(l1.end.y - l1.start.y, l1.end.x - l1.start.x);
        const a2 = Math.atan2(l2.end.y - l2.start.y, l2.end.x - l2.start.x);
        let diff = Math.abs(a2 - a1) * (180 / Math.PI);
        if (diff > 180) diff = 360 - diff;
        return diff;
      }
    }
  }

  return c.value ?? 0;
}

/** 格式化尺寸標籤字串 (從動參考尺寸以括號樣式呈顯，如 (50.00)) */
export function formatDimensionBadge(
  value: number,
  prefix: string,
  suffix: string,
  isDriving: boolean,
  decimals: number = 2
): string {
  const formatted = `${prefix}${value.toFixed(decimals)}${suffix ? ' ' + suffix : ''}`.trim();
  return isDriving ? formatted : `(${formatted})`;
}
