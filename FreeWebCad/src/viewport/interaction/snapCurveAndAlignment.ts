/**
 * 2D 草圖智慧推論吸附引擎 (Snap Inference Engine)
 * File: FreeWebCad/src/viewport/interaction/snapInference.ts
 *
 * 規格說明：
 * 1. 支援所有 2D 草圖幾何特徵點之自動吸附 (Snap)：
 *    - 原點 (ORIGIN)
 *    - 端點 (ENDPOINT) 與 B-Spline 控制頂點 (CONTROL_POINT)
 *    - 線段中點 (MIDPOINT)
 *    - 幾何中心 (CENTER: 圓心、弧心、雙中心槽口、橢圓中心、雙曲線中心)
 *    - 象限點 (QUADRANT: 圓形/圓弧/橢圓長短軸 4 個極值頂點)
 *    - 幾何焦點 (FOCUS: 橢圓焦點 F1/F2、拋物線焦點 F、雙曲線焦點)
 *    - 圖元本體投影吸附 (ON_ENTITY)
 *    - 繪製期相切 (TANGENT)、垂直 (PERPENDICULAR)、平行 (PARALLEL)
 * 2. 雙向複合鎖點推論 (Dual Snap Inference: 在線上 + 水平/垂直引導線)。
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
  SnapInference,
} from '../../types/sketch';
import {
  arcStartPoint,
  arcEndPoint,
  isAngleBetweenCCW,
  intersectRayWithEntity,
} from '../../utils/sketchGeometry';
import {
  inferTangentToCurve,
  inferPerpendicularToLine,
  inferParallelToLine,
} from '../generators/autoInference';
import {
  closestPointOnEllipse,
  closestPointOnArcOfEllipse,
  closestPointOnParabola,
  closestPointOnHyperbola,
  closestPointOnBSpline,
} from './hitTest';

import type { FindSnapOptions } from './snapConstraintBuilder';

export function findCurveAndAlignmentSnap(params: {
  rawCursor: Point2D;
  entities: Record<string, SketchEntity>;
  options: FindSnapOptions;
  sx?: number;
  sy?: number;
  thresholdWorld: number;
  ON_ENTITY_PIXEL_THRESHOLD: number;
  SNAP_PIXEL_THRESHOLD: number;
  isExcludedPoint: (pt: Point2D) => boolean;
  getScreenDist: (pt: Point2D) => number | null;
  isClose: (pt: Point2D) => { close: boolean; dist: number };
  isCloseOnEntity: (pt: Point2D) => { close: boolean; dist: number };
  isRefNearHorizontal: () => boolean;
  isRefNearVertical: () => boolean;
}): SnapInference | null {
  const {
    rawCursor,
    entities,
    options,
    sx,
    sy,
    thresholdWorld,
    isExcludedPoint,
    isCloseOnEntity,
    isRefNearHorizontal,
    isRefNearVertical,
  } = params;
  // 5. 雙向複合鎖點推論：在線上 + 水平/垂直幾何交點鎖定
  if (options.refPoint && !options.disableEntitySnap) {
    const ref = options.refPoint;
    const isNearHoriz = isRefNearHorizontal();
    const isNearVert = isRefNearVertical();

    if (isNearHoriz) {
      let bestInter: Point2D | null = null;
      let bestDist = Infinity;
      let bestEntId: string | null = null;

      for (const entity of Object.values(entities)) {
        const pts = intersectRayWithEntity(entity, { axis: 'HORIZONTAL', coord: ref.y });
        for (const pt of pts) {
          if (isExcludedPoint(pt)) continue;
          const res = isCloseOnEntity(pt);
          if (res.close && res.dist < bestDist) {
            bestDist = res.dist;
            bestInter = pt;
            bestEntId = entity.id;
          }
        }
      }

      if (bestInter && bestEntId) {
        return {
          point: bestInter,
          type: 'ON_ENTITY',
          targetEntityId: bestEntId,
          guideHorizontal: true,
          guideLine: { x1: -5000, y1: ref.y, x2: 5000, y2: ref.y },
          isSelfAlignment: true,
          isOriginTracking: false,
          secondaryConstraint: 'HORIZONTAL',
          secondaryTargetId: bestEntId,
        };
      }
    }

    if (isNearVert) {
      let bestInter: Point2D | null = null;
      let bestDist = Infinity;
      let bestEntId: string | null = null;

      for (const entity of Object.values(entities)) {
        const pts = intersectRayWithEntity(entity, { axis: 'VERTICAL', coord: ref.x });
        for (const pt of pts) {
          if (isExcludedPoint(pt)) continue;
          const res = isCloseOnEntity(pt);
          if (res.close && res.dist < bestDist) {
            bestDist = res.dist;
            bestInter = pt;
            bestEntId = entity.id;
          }
        }
      }

      if (bestInter && bestEntId) {
        return {
          point: bestInter,
          type: 'ON_ENTITY',
          targetEntityId: bestEntId,
          guideVertical: true,
          guideLine: { x1: ref.x, y1: -5000, x2: ref.x, y2: 5000 },
          isSelfAlignment: true,
          isOriginTracking: false,
          secondaryConstraint: 'VERTICAL',
          secondaryTargetId: bestEntId,
        };
      }
    }
  }

  // 6. 圖元本體投影吸附 (ON_ENTITY)
  if (!options.disableEntitySnap) {
    const onEntityCandidates: {
      pt: Point2D;
      dist: number;
      entityId: string;
    }[] = [];

    for (const entity of Object.values(entities)) {
      if (entity.type === 'LINE') {
        const l = entity as SketchLineEntity;
        const dx = l.end.x - l.start.x;
        const dy = l.end.y - l.start.y;
        const lenSq = dx * dx + dy * dy;
        if (lenSq > 1e-6) {
          const t = ((rawCursor.x - l.start.x) * dx + (rawCursor.y - l.start.y) * dy) / lenSq;
          if (t >= 0.02 && t <= 0.98) {
            const proj = { x: l.start.x + t * dx, y: l.start.y + t * dy };
            const res = isCloseOnEntity(proj);
            if (res.close) {
              onEntityCandidates.push({ pt: proj, dist: res.dist, entityId: l.id });
            }
          }
        }
      } else if (entity.type === 'CIRCLE') {
        const c = entity as SketchCircleEntity;
        const cd = Math.hypot(rawCursor.x - c.center.x, rawCursor.y - c.center.y);
        if (cd > 1e-4) {
          const ang = Math.atan2(rawCursor.y - c.center.y, rawCursor.x - c.center.x);
          const proj = {
            x: c.center.x + c.radius * Math.cos(ang),
            y: c.center.y + c.radius * Math.sin(ang),
          };
          const res = isCloseOnEntity(proj);
          if (res.close) {
            onEntityCandidates.push({ pt: proj, dist: res.dist, entityId: c.id });
          }
        }
      } else if (entity.type === 'ARC') {
        const a = entity as SketchArcEntity;
        const ad = Math.hypot(rawCursor.x - a.center.x, rawCursor.y - a.center.y);
        if (ad > 1e-4) {
          const ang = Math.atan2(rawCursor.y - a.center.y, rawCursor.x - a.center.x);
          if (isAngleBetweenCCW(ang, a.startAngle, a.endAngle)) {
            const proj = {
              x: a.center.x + a.radius * Math.cos(ang),
              y: a.center.y + a.radius * Math.sin(ang),
            };
            const sp = arcStartPoint(a);
            const ep = arcEndPoint(a);
            if (
              Math.hypot(proj.x - sp.x, proj.y - sp.y) > 1e-4 &&
              Math.hypot(proj.x - ep.x, proj.y - ep.y) > 1e-4
            ) {
              const res = isCloseOnEntity(proj);
              if (res.close) {
                onEntityCandidates.push({ pt: proj, dist: res.dist, entityId: a.id });
              }
            }
          }
        }
      } else if (entity.type === 'ELLIPSE') {
        const el = entity as SketchEllipseEntity;
        const cp = closestPointOnEllipse(rawCursor, el.center, el.majorRadius, el.minorRadius, el.rotation);
        const res = isCloseOnEntity(cp.point);
        if (res.close) {
          onEntityCandidates.push({ pt: cp.point, dist: res.dist, entityId: el.id });
        }
      } else if (entity.type === 'ARC_OF_ELLIPSE') {
        const ael = entity as SketchArcOfEllipseEntity;
        const cp = closestPointOnArcOfEllipse(
          rawCursor,
          ael.center,
          ael.majorRadius,
          ael.minorRadius,
          ael.rotation,
          ael.startAngle,
          ael.endAngle
        );
        const res = isCloseOnEntity(cp.point);
        if (res.close) {
          onEntityCandidates.push({ pt: cp.point, dist: res.dist, entityId: ael.id });
        }
      } else if (entity.type === 'PARABOLA' || entity.type === 'ARC_OF_PARABOLA') {
        const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
        const sp = 'startParam' in par ? par.startParam : -50;
        const ep = 'endParam' in par ? par.endParam : 50;
        const cp = closestPointOnParabola(rawCursor, par.vertex, par.focalLength, par.rotation, sp, ep);
        const res = isCloseOnEntity(cp.point);
        if (res.close) {
          onEntityCandidates.push({ pt: cp.point, dist: res.dist, entityId: par.id });
        }
      } else if (entity.type === 'HYPERBOLA' || entity.type === 'ARC_OF_HYPERBOLA') {
        const hyp = entity as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
        const sp = 'startParam' in hyp ? hyp.startParam : -2;
        const ep = 'endParam' in hyp ? hyp.endParam : 2;
        const cp = closestPointOnHyperbola(rawCursor, hyp.center, hyp.majorRadius, hyp.minorRadius, hyp.rotation, sp, ep);
        const res = isCloseOnEntity(cp.point);
        if (res.close) {
          onEntityCandidates.push({ pt: cp.point, dist: res.dist, entityId: hyp.id });
        }
      } else if (entity.type === 'BSPLINE') {
        const bsp = entity as SketchBSplineEntity;
        const cp = closestPointOnBSpline(rawCursor, bsp.poles, bsp.degree, bsp.knots, bsp.periodic);
        const res = isCloseOnEntity(cp.point);
        if (res.close) {
          onEntityCandidates.push({ pt: cp.point, dist: res.dist, entityId: bsp.id });
        }
      }
    }

    if (onEntityCandidates.length > 0) {
      onEntityCandidates.sort((a, b) => a.dist - b.dist);
      return {
        point: onEntityCandidates[0].pt,
        type: 'ON_ENTITY',
        targetEntityId: onEntityCandidates[0].entityId,
      };
    }
  }

  // 7. 水平與垂直幾何推論引導線 (Inference Alignment)
  if (options.refPoint) {
    const ref = options.refPoint;
    if (isRefNearHorizontal()) {
      return {
        point: { x: rawCursor.x, y: ref.y },
        type: 'HORIZONTAL',
        guideLine: { x1: -5000, y1: ref.y, x2: 5000, y2: ref.y },
        isSelfAlignment: true,
        isOriginTracking: false,
      };
    }
    if (isRefNearVertical()) {
      return {
        point: { x: ref.x, y: rawCursor.y },
        type: 'VERTICAL',
        guideLine: { x1: ref.x, y1: -5000, x2: ref.x, y2: 5000 },
        isSelfAlignment: true,
        isOriginTracking: false,
      };
    }
  }

  // 原點追蹤線
  const originScr = options.sketchToScreen ? options.sketchToScreen({ x: 0, y: 0 }) : null;
  if (originScr && sy !== undefined && sx !== undefined) {
    if (Math.abs(sy - originScr.y) <= 8) {
      return {
        point: { x: rawCursor.x, y: 0 },
        type: 'HORIZONTAL',
        guideLine: { x1: -5000, y1: 0, x2: 5000, y2: 0 },
        isSelfAlignment: false,
        isOriginTracking: true,
      };
    }
    if (Math.abs(sx - originScr.x) <= 8) {
      return {
        point: { x: 0, y: rawCursor.y },
        type: 'VERTICAL',
        guideLine: { x1: 0, y1: -5000, x2: 0, y2: 5000 },
        isSelfAlignment: false,
        isOriginTracking: true,
      };
    }
  } else if (!options.sketchToScreen) {
    if (Math.abs(rawCursor.y) <= thresholdWorld) {
      return {
        point: { x: rawCursor.x, y: 0 },
        type: 'HORIZONTAL',
        guideLine: { x1: -5000, y1: 0, x2: 5000, y2: 0 },
        isSelfAlignment: false,
        isOriginTracking: true,
      };
    }
    if (Math.abs(rawCursor.x) <= thresholdWorld) {
      return {
        point: { x: 0, y: rawCursor.y },
        type: 'VERTICAL',
        guideLine: { x1: 0, y1: -5000, x2: 0, y2: 5000 },
        isSelfAlignment: false,
        isOriginTracking: true,
      };
    }
  }

  // 8. 繪製期相切 (TANGENT)、垂直 (PERPENDICULAR) 與平行 (PARALLEL)
  if (options.refPoint && !options.disableEntitySnap) {
    const tanRes = inferTangentToCurve(options.refPoint, rawCursor, entities, 5);
    if (tanRes) {
      return {
        point: tanRes.snappedPoint,
        type: 'TANGENT',
        targetEntityId: tanRes.targetEntityId,
        secondaryTargetId: tanRes.targetEntityId,
        secondaryConstraint: 'TANGENT',
        guideLine: tanRes.guideLine,
        isSelfAlignment: true,
      };
    }

    const perpRes = inferPerpendicularToLine(options.refPoint, rawCursor, entities, 5);
    if (perpRes) {
      return {
        point: perpRes.snappedPoint,
        type: 'PERPENDICULAR',
        targetEntityId: perpRes.targetEntityId,
        secondaryTargetId: perpRes.targetEntityId,
        secondaryConstraint: 'PERPENDICULAR',
        guideLine: perpRes.guideLine,
        isSelfAlignment: true,
      };
    }

    const paraRes = inferParallelToLine(options.refPoint, rawCursor, entities, 5);
    if (paraRes) {
      return {
        point: paraRes.snappedPoint,
        type: 'PARALLEL',
        targetEntityId: paraRes.targetEntityId,
        secondaryTargetId: paraRes.targetEntityId,
        secondaryConstraint: 'PARALLEL',
        guideLine: paraRes.guideLine,
        isSelfAlignment: true,
      };
    }
  }

  if (options.gridSnapEnabled) {
    const gSize = options.gridSize ?? 10;
    if (gSize > 0) {
      const gx = Math.round(rawCursor.x / gSize) * gSize;
      const gy = Math.round(rawCursor.y / gSize) * gSize;
      return {
        point: { x: Number(gx.toFixed(6)), y: Number(gy.toFixed(6)) },
        type: 'GRID',
      };
    }
  }

  return null;
  return null;
}
