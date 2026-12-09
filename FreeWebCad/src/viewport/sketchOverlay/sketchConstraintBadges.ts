/**
 * SolidWorks 風格幾何約束徽章定位、符號對應與群聚偏移演算法
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchConstraintBadges.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchConstraint,
  SketchConstraintType,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';

export interface ConstraintBadgeInfo {
  constraintId: string;
  type: SketchConstraintType;
  symbol: string;
  position: Point2D;
  baseAnchor: Point2D;
  offsetIndex: number;
  targetEntityIds: string[];
  isActive: boolean;
}

/**
 * 取得約束幾何符號字元
 */
export function getConstraintBadgeSymbol(type: SketchConstraintType): string {
  switch (type) {
    case 'HORIZONTAL':
      return 'H';
    case 'VERTICAL':
      return 'V';
    case 'PERPENDICULAR':
      return '⊥';
    case 'PARALLEL':
      return '//';
    case 'EQUAL_LENGTH':
    case 'EQUAL_RADIUS':
      return '=';
    case 'TANGENT':
      return 'T';
    case 'CONCENTRIC':
      return '◎';
    case 'COINCIDENT':
    case 'POINT_ON_CURVE':
      return '●';
    case 'MIDPOINT':
      return 'M';
    case 'SYMMETRIC':
      return 'S';
    case 'FIXED':
    case 'BLOCK':
    case 'LOCK':
      return 'F';
    default:
      return 'C';
  }
}

/**
 * 取得幾何圖元或子點（端點/圓心/焦點等）之代表性錨點座標
 */
export function getEntityRepresentativePoint(
  entity: SketchEntity,
  subIndex?: number
): Point2D | null {
  if (entity.type === 'POINT') return entity.position;
  if (entity.type === 'LINE') {
    if (subIndex === 0) return entity.start;
    if (subIndex === 1) return entity.end;
    return {
      x: (entity.start.x + entity.end.x) / 2,
      y: (entity.start.y + entity.end.y) / 2,
    };
  }
  if (entity.type === 'CIRCLE') {
    return entity.center;
  }
  if (entity.type === 'ARC') {
    if (subIndex === 0) return arcStartPoint(entity);
    if (subIndex === 1) return arcEndPoint(entity);
    if (subIndex === 2) return entity.center;
    const sweep = ((entity.endAngle - entity.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const midAngle = entity.startAngle + (sweep === 0 ? Math.PI : sweep / 2);
    return {
      x: entity.center.x + entity.radius * Math.cos(midAngle),
      y: entity.center.y + entity.radius * Math.sin(midAngle),
    };
  }
  if (entity.type === 'SLOT') {
    if (subIndex === 0) return entity.center1;
    if (subIndex === 1) return entity.center2;
    return {
      x: (entity.center1.x + entity.center2.x) / 2,
      y: (entity.center1.y + entity.center2.y) / 2,
    };
  }
  if (entity.type === 'ELLIPSE' || entity.type === 'ARC_OF_ELLIPSE') {
    return entity.center;
  }
  if (entity.type === 'PARABOLA' || entity.type === 'ARC_OF_PARABOLA') {
    return entity.vertex;
  }
  if (entity.type === 'HYPERBOLA' || entity.type === 'ARC_OF_HYPERBOLA') {
    return entity.center;
  }
  if (entity.type === 'BSPLINE') {
    if (subIndex !== undefined && entity.poles[subIndex]) {
      return entity.poles[subIndex];
    }
    return entity.poles[0] || null;
  }
  return null;
}

/**
 * 計算所有活躍約束的徽章定位與群聚避讓偏移
 */
export function computeConstraintBadgePositions(
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>
): ConstraintBadgeInfo[] {
  const result: ConstraintBadgeInfo[] = [];

  for (const c of Object.values(constraints)) {
    // 排除尺寸標註類約束 (由 SmartDimensionOverlay 處理)
    if (
      c.type === 'DISTANCE' ||
      c.type === 'DISTANCE_X' ||
      c.type === 'DISTANCE_Y' ||
      c.type === 'ANGLE' ||
      c.type === 'ARC_LENGTH' ||
      c.value !== undefined
    ) {
      continue;
    }

    if (!c.targets || c.targets.length === 0) continue;

    let anchor: Point2D | null = null;
    const targetEntityIds = Array.from(new Set(c.targets.map((t) => t.entityId)));

    if (c.type === 'COINCIDENT' || c.type === 'POINT_ON_CURVE') {
      const t0 = c.targets[0];
      const e0 = entities[t0.entityId];
      if (e0) {
        anchor = getEntityRepresentativePoint(e0, t0.subIndex);
      }
    } else if (c.type === 'HORIZONTAL' || c.type === 'VERTICAL') {
      if (c.targets.length === 1) {
        const ent = entities[c.targets[0].entityId];
        if (ent) anchor = getEntityRepresentativePoint(ent, c.targets[0].subIndex);
      } else if (c.targets.length >= 2) {
        const e1 = entities[c.targets[0].entityId];
        const e2 = entities[c.targets[1].entityId];
        const p1 = e1 ? getEntityRepresentativePoint(e1, c.targets[0].subIndex) : null;
        const p2 = e2 ? getEntityRepresentativePoint(e2, c.targets[1].subIndex) : null;
        if (p1 && p2) {
          anchor = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
        } else {
          anchor = p1 || p2;
        }
      }
    } else if (c.type === 'MIDPOINT') {
      const t0 = c.targets[0];
      const e0 = entities[t0.entityId];
      if (e0) anchor = getEntityRepresentativePoint(e0, t0.subIndex);
    } else if (c.type === 'SYMMETRIC') {
      if (c.targets.length >= 2) {
        const e1 = entities[c.targets[0].entityId];
        const e2 = entities[c.targets[1].entityId];
        const p1 = e1 ? getEntityRepresentativePoint(e1, c.targets[0].subIndex) : null;
        const p2 = e2 ? getEntityRepresentativePoint(e2, c.targets[1].subIndex) : null;
        if (p1 && p2) {
          anchor = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
        } else {
          anchor = p1 || p2;
        }
      }
    } else {
      // PERPENDICULAR, PARALLEL, EQUAL_LENGTH, EQUAL_RADIUS, TANGENT, CONCENTRIC, FIXED, BLOCK, LOCK
      const t0 = c.targets[0];
      const e0 = entities[t0.entityId];
      if (e0) anchor = getEntityRepresentativePoint(e0, t0.subIndex);
    }

    if (!anchor) continue;

    result.push({
      constraintId: c.id,
      type: c.type,
      symbol: getConstraintBadgeSymbol(c.type),
      position: { x: anchor.x, y: anchor.y },
      baseAnchor: { x: anchor.x, y: anchor.y },
      offsetIndex: 0,
      targetEntityIds,
      isActive: c.isActive !== false,
    });
  }

  // 同一位置的多個約束水平排列偏移防重疊 (間距 3mm)
  const posMap = new Map<string, number>();
  for (const item of result) {
    const key = `${Math.round(item.baseAnchor.x * 50) / 50},${Math.round(item.baseAnchor.y * 50) / 50}`;
    const count = posMap.get(key) || 0;
    item.offsetIndex = count;
    item.position = {
      x: item.baseAnchor.x + count * 3.0,
      y: item.baseAnchor.y,
    };
    posMap.set(key, count + 1);
  }

  return result;
}
