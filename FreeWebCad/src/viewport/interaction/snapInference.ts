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
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
  SnapType,
  SnapInference,
} from '../../types/sketch';
import {
  arcStartPoint,
  arcEndPoint,
  isAngleBetweenCCW,
} from '../../utils/sketchGeometry';

import { type FindSnapOptions } from './snapConstraintBuilder';
export { type FindSnapOptions, buildSnapConstraintsForPoint } from './snapConstraintBuilder';
import { findCurveAndAlignmentSnap } from './snapCurveAndAlignment';

/**
 * 智慧吸附推論計算核心 (Find Snap Inference)
 */
export function findSnapInference(
  rawCursor: Point2D,
  entities: Record<string, SketchEntity>,
  options: FindSnapOptions = {},
  sx?: number,
  sy?: number
): SnapInference | null {
  if (options.snapEnabled === false) {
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
  }

  const SNAP_PIXEL_THRESHOLD = options.thresholdPixels ?? 12;
  const ON_ENTITY_PIXEL_THRESHOLD = Math.min(SNAP_PIXEL_THRESHOLD, 7);
  const thresholdWorld = options.thresholdWorld ?? 0.5;
  const excludePoints = options.excludePoints ?? [];

  const isExcludedPoint = (pt: Point2D): boolean =>
    excludePoints.some((ep) => Math.hypot(ep.x - pt.x, ep.y - pt.y) < 1e-4);

  const getScreenDist = (pt: Point2D): number | null => {
    if (options.sketchToScreen && sx !== undefined && sy !== undefined) {
      const scr = options.sketchToScreen(pt);
      return scr ? Math.hypot(scr.x - sx, scr.y - sy) : null;
    }
    return null;
  };

  const isClose = (pt: Point2D): { close: boolean; dist: number } => {
    const sDist = getScreenDist(pt);
    if (sDist !== null) {
      return { close: sDist <= SNAP_PIXEL_THRESHOLD, dist: sDist };
    }
    const wDist = Math.hypot(pt.x - rawCursor.x, pt.y - rawCursor.y);
    return { close: wDist <= thresholdWorld, dist: wDist };
  };

  const isCloseOnEntity = (pt: Point2D): { close: boolean; dist: number } => {
    const sDist = getScreenDist(pt);
    if (sDist !== null) {
      return { close: sDist <= ON_ENTITY_PIXEL_THRESHOLD, dist: sDist };
    }
    const wDist = Math.hypot(pt.x - rawCursor.x, pt.y - rawCursor.y);
    return { close: wDist <= thresholdWorld, dist: wDist };
  };

  // 1. 原點吸附 (ORIGIN)
  if (!isExcludedPoint({ x: 0, y: 0 })) {
    const originRes = isClose({ x: 0, y: 0 });
    if (originRes.close) {
      return { point: { x: 0, y: 0 }, type: 'ORIGIN' };
    }
  }

  // 2. 特徵關鍵點候選集 (端點、控制點、圓心、中心、中點)
  const keyCandidates: {
    pt: Point2D;
    type: SnapType;
    dist: number;
    targetEntityId?: string;
    targetSubIndex?: number;
  }[] = [];

  const checkKeyPoint = (
    pt: Point2D,
    type: SnapType,
    targetEntityId?: string,
    targetSubIndex?: number
  ) => {
    if (isExcludedPoint(pt)) return;
    const res = isClose(pt);
    if (res.close) {
      keyCandidates.push({ pt, type, dist: res.dist, targetEntityId, targetSubIndex });
    }
  };

  for (const entity of Object.values(entities)) {
    if (entity.type === 'POINT') {
      const p = entity as SketchPointEntity;
      checkKeyPoint(p.position, 'ENDPOINT', p.id, 0);
    } else if (entity.type === 'LINE') {
      const l = entity as SketchLineEntity;
      checkKeyPoint(l.start, 'ENDPOINT', l.id, 0);
      checkKeyPoint(l.end, 'ENDPOINT', l.id, 1);
      checkKeyPoint(
        { x: (l.start.x + l.end.x) / 2, y: (l.start.y + l.end.y) / 2 },
        'MIDPOINT',
        l.id,
        -1
      );
    } else if (entity.type === 'CIRCLE') {
      const c = entity as SketchCircleEntity;
      checkKeyPoint(c.center, 'CENTER', c.id, 2);
    } else if (entity.type === 'ARC') {
      const a = entity as SketchArcEntity;
      checkKeyPoint(a.center, 'CENTER', a.id, 2);
      checkKeyPoint(arcStartPoint(a), 'ENDPOINT', a.id, 0);
      checkKeyPoint(arcEndPoint(a), 'ENDPOINT', a.id, 1);
    } else if (entity.type === 'SLOT') {
      const s = entity as SketchSlotEntity;
      checkKeyPoint(s.center1, 'CENTER', s.id, 0);
      checkKeyPoint(s.center2, 'CENTER', s.id, 1);
    } else if (entity.type === 'ELLIPSE') {
      const el = entity as SketchEllipseEntity;
      checkKeyPoint(el.center, 'CENTER', el.id, 2);
    } else if (entity.type === 'ARC_OF_ELLIPSE') {
      const ael = entity as SketchArcOfEllipseEntity;
      checkKeyPoint(ael.center, 'CENTER', ael.id, 2);
      // 端點
      const cos = Math.cos(ael.rotation);
      const sin = Math.sin(ael.rotation);
      const spLocal = { x: ael.majorRadius * Math.cos(ael.startAngle), y: ael.minorRadius * Math.sin(ael.startAngle) };
      const epLocal = { x: ael.majorRadius * Math.cos(ael.endAngle), y: ael.minorRadius * Math.sin(ael.endAngle) };
      checkKeyPoint(
        { x: ael.center.x + spLocal.x * cos - spLocal.y * sin, y: ael.center.y + spLocal.x * sin + spLocal.y * cos },
        'ENDPOINT',
        ael.id,
        0
      );
      checkKeyPoint(
        { x: ael.center.x + epLocal.x * cos - epLocal.y * sin, y: ael.center.y + epLocal.x * sin + epLocal.y * cos },
        'ENDPOINT',
        ael.id,
        1
      );
    } else if (entity.type === 'PARABOLA' || entity.type === 'ARC_OF_PARABOLA') {
      const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
      checkKeyPoint(par.vertex, 'ENDPOINT', par.id, 2);
      if (entity.type === 'ARC_OF_PARABOLA') {
        const apar = entity as SketchArcOfParabolaEntity;
        const cos = Math.cos(apar.rotation);
        const sin = Math.sin(apar.rotation);
        const evalPar = (v: number): Point2D => {
          const u = (v * v) / (4 * Math.max(1e-4, apar.focalLength));
          return {
            x: apar.vertex.x + u * cos - v * sin,
            y: apar.vertex.y + u * sin + v * cos,
          };
        };
        checkKeyPoint(evalPar(apar.startParam), 'ENDPOINT', apar.id, 0);
        checkKeyPoint(evalPar(apar.endParam), 'ENDPOINT', apar.id, 1);
      }
    } else if (entity.type === 'HYPERBOLA' || entity.type === 'ARC_OF_HYPERBOLA') {
      const hyp = entity as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
      checkKeyPoint(hyp.center, 'CENTER', hyp.id, 2);
      if (entity.type === 'ARC_OF_HYPERBOLA') {
        const ahyp = entity as SketchArcOfHyperbolaEntity;
        const cos = Math.cos(ahyp.rotation);
        const sin = Math.sin(ahyp.rotation);
        const evalHyp = (t: number): Point2D => {
          const lx = ahyp.majorRadius * Math.cosh(t);
          const ly = ahyp.minorRadius * Math.sinh(t);
          return {
            x: ahyp.center.x + lx * cos - ly * sin,
            y: ahyp.center.y + lx * sin + ly * cos,
          };
        };
        checkKeyPoint(evalHyp(ahyp.startParam), 'ENDPOINT', ahyp.id, 0);
        checkKeyPoint(evalHyp(ahyp.endParam), 'ENDPOINT', ahyp.id, 1);
      }
    } else if (entity.type === 'BSPLINE') {
      const bsp = entity as SketchBSplineEntity;
      bsp.poles.forEach((pole, idx) => {
        const isEnd = idx === 0 || idx === bsp.poles.length - 1;
        checkKeyPoint(pole, isEnd ? 'ENDPOINT' : 'CONTROL_POINT', bsp.id, idx);
      });
    }
  }

  if (keyCandidates.length > 0) {
    keyCandidates.sort((a, b) => a.dist - b.dist);
    return {
      point: keyCandidates[0].pt,
      type: keyCandidates[0].type,
      targetEntityId: keyCandidates[0].targetEntityId,
      targetSubIndex: keyCandidates[0].targetSubIndex,
      poleIndex: keyCandidates[0].type === 'CONTROL_POINT' ? keyCandidates[0].targetSubIndex : undefined,
    };
  }

  // 3. 焦點吸附 (FOCUS)
  const focusCandidates: {
    pt: Point2D;
    dist: number;
    entityId: string;
    focusIndex?: 1 | 2;
  }[] = [];

  for (const entity of Object.values(entities)) {
    if (entity.type === 'ELLIPSE' || entity.type === 'ARC_OF_ELLIPSE') {
      const el = entity as SketchEllipseEntity | SketchArcOfEllipseEntity;
      const a = el.majorRadius;
      const b = el.minorRadius;
      const c = Math.sqrt(Math.max(0, Math.abs(a * a - b * b)));
      const cos = Math.cos(el.rotation);
      const sin = Math.sin(el.rotation);

      // 長軸沿局部 X 軸或 Y 軸
      const f1Local = a >= b ? { x: c, y: 0 } : { x: 0, y: c };
      const f2Local = a >= b ? { x: -c, y: 0 } : { x: 0, y: -c };

      const f1 = {
        x: el.center.x + f1Local.x * cos - f1Local.y * sin,
        y: el.center.y + f1Local.x * sin + f1Local.y * cos,
      };
      const f2 = {
        x: el.center.x + f2Local.x * cos - f2Local.y * sin,
        y: el.center.y + f2Local.x * sin + f2Local.y * cos,
      };

      const res1 = isClose(f1);
      if (res1.close) {
        focusCandidates.push({ pt: f1, dist: res1.dist, entityId: el.id, focusIndex: 1 });
      }
      const res2 = isClose(f2);
      if (res2.close) {
        focusCandidates.push({ pt: f2, dist: res2.dist, entityId: el.id, focusIndex: 2 });
      }
    } else if (entity.type === 'PARABOLA' || entity.type === 'ARC_OF_PARABOLA') {
      const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
      const p = par.focalLength;
      const cos = Math.cos(par.rotation);
      const sin = Math.sin(par.rotation);
      const f = {
        x: par.vertex.x + p * cos,
        y: par.vertex.y + p * sin,
      };
      const res = isClose(f);
      if (res.close) {
        focusCandidates.push({ pt: f, dist: res.dist, entityId: par.id, focusIndex: 1 });
      }
    } else if (entity.type === 'HYPERBOLA' || entity.type === 'ARC_OF_HYPERBOLA') {
      const hyp = entity as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
      const c = Math.hypot(hyp.majorRadius, hyp.minorRadius);
      const cos = Math.cos(hyp.rotation);
      const sin = Math.sin(hyp.rotation);
      const f1 = { x: hyp.center.x + c * cos, y: hyp.center.y + c * sin };
      const f2 = { x: hyp.center.x - c * cos, y: hyp.center.y - c * sin };
      const r1 = isClose(f1);
      if (r1.close) {
        focusCandidates.push({ pt: f1, dist: r1.dist, entityId: hyp.id, focusIndex: 1 });
      }
      const r2 = isClose(f2);
      if (r2.close) {
        focusCandidates.push({ pt: f2, dist: r2.dist, entityId: hyp.id, focusIndex: 2 });
      }
    }
  }

  if (focusCandidates.length > 0) {
    focusCandidates.sort((a, b) => a.dist - b.dist);
    return {
      point: focusCandidates[0].pt,
      type: 'FOCUS',
      targetEntityId: focusCandidates[0].entityId,
      targetSubIndex: focusCandidates[0].focusIndex === 2 ? 6 : 5,
      focusIndex: focusCandidates[0].focusIndex,
    };
  }

  // 4. 象限點吸附 (QUADRANT: 圓形、圓弧、橢圓極值頂點)
  const quadCandidates: {
    pt: Point2D;
    dist: number;
    entityId: string;
    axis: 'HORIZONTAL' | 'VERTICAL';
  }[] = [];

  const checkCircleQuadrant = (
    entityId: string,
    cx: number,
    cy: number,
    r: number,
    arc?: SketchArcEntity
  ) => {
    const quadrants: { ang: number; pt: Point2D; axis: 'HORIZONTAL' | 'VERTICAL' }[] = [
      { ang: 0, pt: { x: cx + r, y: cy }, axis: 'HORIZONTAL' },
      { ang: Math.PI / 2, pt: { x: cx, y: cy + r }, axis: 'VERTICAL' },
      { ang: Math.PI, pt: { x: cx - r, y: cy }, axis: 'HORIZONTAL' },
      { ang: (3 * Math.PI) / 2, pt: { x: cx, y: cy - r }, axis: 'VERTICAL' },
    ];

    for (const q of quadrants) {
      if (arc) {
        if (!isAngleBetweenCCW(q.ang, arc.startAngle, arc.endAngle)) continue;
        const sp = arcStartPoint(arc);
        const ep = arcEndPoint(arc);
        if (Math.hypot(q.pt.x - sp.x, q.pt.y - sp.y) < 1e-4) continue;
        if (Math.hypot(q.pt.x - ep.x, q.pt.y - ep.y) < 1e-4) continue;
      }
      if (isExcludedPoint(q.pt)) continue;
      const res = isClose(q.pt);
      if (res.close) {
        quadCandidates.push({ pt: q.pt, dist: res.dist, entityId, axis: q.axis });
      }
    }
  };

  const checkEllipseQuadrant = (
    el: SketchEllipseEntity | SketchArcOfEllipseEntity
  ) => {
    const a = el.majorRadius;
    const b = el.minorRadius;
    const cos = Math.cos(el.rotation);
    const sin = Math.sin(el.rotation);

    const quadPoints: { pt: Point2D; axis: 'HORIZONTAL' | 'VERTICAL'; ang: number }[] = [
      // 長軸端點
      {
        pt: { x: el.center.x + a * cos, y: el.center.y + a * sin },
        axis: 'HORIZONTAL',
        ang: 0,
      },
      {
        pt: { x: el.center.x - a * cos, y: el.center.y - a * sin },
        axis: 'HORIZONTAL',
        ang: Math.PI,
      },
      // 短軸端點
      {
        pt: { x: el.center.x - b * sin, y: el.center.y + b * cos },
        axis: 'VERTICAL',
        ang: Math.PI / 2,
      },
      {
        pt: { x: el.center.x + b * sin, y: el.center.y - b * cos },
        axis: 'VERTICAL',
        ang: (3 * Math.PI) / 2,
      },
    ];

    const isArc = el.type === 'ARC_OF_ELLIPSE';
    const arcEl = isArc ? (el as SketchArcOfEllipseEntity) : null;

    for (const q of quadPoints) {
      if (arcEl) {
        const sweep = ((arcEl.endAngle - arcEl.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        const effSweep = sweep === 0 ? 2 * Math.PI : sweep;
        const diff = ((q.ang - arcEl.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        if (diff > effSweep + 1e-4) continue;
      }
      if (isExcludedPoint(q.pt)) continue;
      const res = isClose(q.pt);
      if (res.close) {
        quadCandidates.push({ pt: q.pt, dist: res.dist, entityId: el.id, axis: q.axis });
      }
    }
  };

  for (const entity of Object.values(entities)) {
    if (entity.type === 'CIRCLE') {
      const c = entity as SketchCircleEntity;
      checkCircleQuadrant(c.id, c.center.x, c.center.y, c.radius);
    } else if (entity.type === 'ARC') {
      const a = entity as SketchArcEntity;
      checkCircleQuadrant(a.id, a.center.x, a.center.y, a.radius, a);
    } else if (entity.type === 'ELLIPSE' || entity.type === 'ARC_OF_ELLIPSE') {
      checkEllipseQuadrant(entity as SketchEllipseEntity | SketchArcOfEllipseEntity);
    }
  }

  if (quadCandidates.length > 0) {
    quadCandidates.sort((a, b) => a.dist - b.dist);
    return {
      point: quadCandidates[0].pt,
      type: 'QUADRANT',
      targetEntityId: quadCandidates[0].entityId,
      targetSubIndex: 2,
      quadrantAxis: quadCandidates[0].axis,
    };
  }

  const HORIZ_VERT_PIXEL_TOL = 6;
  const HORIZ_VERT_ANGLE_TOL_RAD = (0.75 * Math.PI) / 180;
  const HORIZ_VERT_MIN_SEG_SCR_PX = 10;

  const isRefNearHorizontal = (): boolean => {
    if (!options.refPoint) return false;
    const ref = options.refPoint;
    const refScr = options.sketchToScreen ? options.sketchToScreen(ref) : null;
    if (refScr && sx !== undefined && sy !== undefined) {
      const dxs = sx - refScr.x;
      const dys = sy - refScr.y;
      if (Math.hypot(dxs, dys) < HORIZ_VERT_MIN_SEG_SCR_PX) return false;
      if (Math.abs(dys) > HORIZ_VERT_PIXEL_TOL) return false;
      return Math.atan2(Math.abs(dys), Math.abs(dxs)) <= HORIZ_VERT_ANGLE_TOL_RAD;
    }
    if (options.sketchToScreen) return false;
    const dxw = Math.abs(rawCursor.x - ref.x);
    const dyw = Math.abs(rawCursor.y - ref.y);
    return (
      dxw > 1e-6 &&
      dyw <= thresholdWorld &&
      Math.atan2(dyw, dxw) <= HORIZ_VERT_ANGLE_TOL_RAD
    );
  };

  const isRefNearVertical = (): boolean => {
    if (!options.refPoint) return false;
    const ref = options.refPoint;
    const refScr = options.sketchToScreen ? options.sketchToScreen(ref) : null;
    if (refScr && sx !== undefined && sy !== undefined) {
      const dxs = sx - refScr.x;
      const dys = sy - refScr.y;
      if (Math.hypot(dxs, dys) < HORIZ_VERT_MIN_SEG_SCR_PX) return false;
      if (Math.abs(dxs) > HORIZ_VERT_PIXEL_TOL) return false;
      return Math.atan2(Math.abs(dxs), Math.abs(dys)) <= HORIZ_VERT_ANGLE_TOL_RAD;
    }
    if (options.sketchToScreen) return false;
    const dxw = Math.abs(rawCursor.x - ref.x);
    const dyw = Math.abs(rawCursor.y - ref.y);
    return (
      dyw > 1e-6 &&
      dxw <= thresholdWorld &&
      Math.atan2(dxw, dyw) <= HORIZ_VERT_ANGLE_TOL_RAD
    );
  };

  return findCurveAndAlignmentSnap({
    rawCursor,
    entities,
    options,
    sx,
    sy,
    thresholdWorld,
    ON_ENTITY_PIXEL_THRESHOLD,
    SNAP_PIXEL_THRESHOLD,
    isExcludedPoint,
    getScreenDist,
    isClose,
    isCloseOnEntity,
    isRefNearHorizontal,
    isRefNearVertical,
  });
}

/** 供外部或測試別名呼叫 */
export const snapInference = findSnapInference;

