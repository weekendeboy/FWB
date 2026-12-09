/**
 * SolidWorks Trim to Closest (修剪至最近端) 單擊修剪模組
 * File: FreeWebCad/src/viewport/tools/trim/trimToClosest.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchConstraint,
} from '../../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../../utils/sketchGeometry';
import { decomposeStraightSlot } from '../../generators/slotDecomposer';
import {
  isPointOnArc,
  intersectSegmentWithSegment,
  intersectSegmentWithCircle,
  intersectSegmentWithArc,
  intersectCircleWithCircle,
  intersectCircleWithEllipse,
} from '../../../utils/curveIntersections';
import { evaluateBSpline, intersectCircleWithBSpline } from '../../../utils/bsplineMath';
import {
  pointDistanceToSegment,
  expandSlotInSketchMap,
  doEntitiesIntersect,
  migrateConstraintsOnTrim,
  cleanupCompositeConstraintsAfterTrim,
  injectNewCutEndpointConstraints,
  generateId,
} from './splitEntity';

/**
 * 計算點到曲線圖元的距離 (支援 LINE, ARC, CIRCLE, ELLIPSE, ARC_OF_ELLIPSE, BSPLINE)
 */
export function distPointToCurve(clickPt: Point2D, ent: SketchEntity): number {
  if (ent.type === 'LINE') {
    return pointDistanceToSegment(clickPt, ent.start, ent.end).dist;
  }
  if (ent.type === 'ARC') {
    const dC = Math.hypot(clickPt.x - ent.center.x, clickPt.y - ent.center.y);
    if (isPointOnArc(clickPt, ent)) {
      return Math.abs(dC - ent.radius);
    }
    const sp = arcStartPoint(ent);
    const ep = arcEndPoint(ent);
    return Math.min(
      Math.hypot(clickPt.x - sp.x, clickPt.y - sp.y),
      Math.hypot(clickPt.x - ep.x, clickPt.y - ep.y)
    );
  }
  if (ent.type === 'CIRCLE') {
    return Math.abs(Math.hypot(clickPt.x - ent.center.x, clickPt.y - ent.center.y) - ent.radius);
  }
  if (ent.type === 'ELLIPSE' || ent.type === 'ARC_OF_ELLIPSE') {
    const rx = clickPt.x - ent.center.x;
    const ry = clickPt.y - ent.center.y;
    const cosT = Math.cos(ent.rotation);
    const sinT = Math.sin(ent.rotation);
    const lx = rx * cosT + ry * sinT;
    const ly = -rx * sinT + ry * cosT;
    const ang = Math.atan2(lx === 0 && ly === 0 ? 0 : ly / ent.minorRadius, lx / ent.majorRadius);
    const ex = ent.majorRadius * Math.cos(ang);
    const ey = ent.minorRadius * Math.sin(ang);
    const gx = ent.center.x + ex * cosT - ey * sinT;
    const gy = ent.center.y + ex * sinT + ey * cosT;
    return Math.hypot(clickPt.x - gx, clickPt.y - gy);
  }
  if (ent.type === 'BSPLINE') {
    let minDist = Infinity;
    for (let i = 0; i <= 32; i++) {
      const p = evaluateBSpline(ent, i / 32);
      const d = Math.hypot(clickPt.x - p.x, clickPt.y - p.y);
      if (d < minDist) minDist = d;
    }
    return minDist;
  }
  return Infinity;
}

/**
 * 尋找最近可修剪之圖元 (Line, Arc, Circle, Slot)
 */
export function findNearestEntityForTrim(
  clickPt: Point2D,
  entities: Record<string, SketchEntity>,
  maxTol: number = 2.0
): SketchEntity | null {
  let bestEntity: SketchEntity | null = null;
  let bestDist = Infinity;

  for (const ent of Object.values(entities)) {
    if (ent.isConstruction) continue;
    let d = Infinity;
    if (ent.type === 'SLOT') {
      const dec = decomposeStraightSlot(ent.center1, ent.center2, ent.radius, {
        isConstruction: ent.isConstruction,
        autoInference: false,
      });
      d = Math.min(
        distPointToCurve(clickPt, dec.topLine),
        distPointToCurve(clickPt, dec.bottomLine),
        distPointToCurve(clickPt, dec.leftArc),
        distPointToCurve(clickPt, dec.rightArc)
      );
    } else {
      d = distPointToCurve(clickPt, ent);
    }
    if (d < bestDist) {
      bestDist = d;
      bestEntity = ent;
    }
  }

  return bestDist <= maxTol ? bestEntity : null;
}

/**
 * SolidWorks Trim to Closest (修剪至最近端) 單擊修剪核心演算法 (P1-10 / DEF-07)
 */
export function trimToClosest(
  clickPt: Point2D,
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>,
  targetEntityId?: string,
  tolerance: number = 2.0
): {
  trimmed: boolean;
  newEntities: Record<string, SketchEntity>;
  newConstraints: Record<string, SketchConstraint>;
  trimmedEntityId?: string;
} {
  let workingEntities: Record<string, SketchEntity> = { ...entities };
  let workingConstraints: Record<string, SketchConstraint> = { ...constraints };

  let target = targetEntityId
    ? workingEntities[targetEntityId]
    : findNearestEntityForTrim(clickPt, workingEntities, tolerance);
  if (!target || target.isConstruction) {
    return { trimmed: false, newEntities: entities, newConstraints: constraints };
  }

  // 若目標本身為 SLOT，先展開再選擇最接近點擊位置之邊界子段
  if (target.type === 'SLOT') {
    const expanded = expandSlotInSketchMap(target, workingEntities, workingConstraints);
    workingEntities = expanded.entities;
    workingConstraints = expanded.constraints;
    const candidates: (SketchLineEntity | SketchArcEntity)[] = [
      expanded.decomposed.topLine,
      expanded.decomposed.bottomLine,
      expanded.decomposed.leftArc,
      expanded.decomposed.rightArc,
    ];
    let bestBound = candidates[0];
    let bestD = distPointToCurve(clickPt, bestBound);
    for (let i = 1; i < candidates.length; i++) {
      const d = distPointToCurve(clickPt, candidates[i]);
      if (d < bestD) {
        bestD = d;
        bestBound = candidates[i];
      }
    }
    target = bestBound;
  }

  // 若草圖中尚有其他與 target 相交之 SLOT，先一併展開
  for (const ent of Object.values(workingEntities)) {
    if (ent.id !== target.id && ent.type === 'SLOT' && !ent.isConstruction) {
      if (doEntitiesIntersect(target, ent)) {
        const expanded = expandSlotInSketchMap(ent, workingEntities, workingConstraints);
        workingEntities = expanded.entities;
        workingConstraints = expanded.constraints;
      }
    }
  }

  const nextEntities: Record<string, SketchEntity> = { ...workingEntities };
  let nextConstraints: Record<string, SketchConstraint> = { ...workingConstraints };
  const preTrimConstraints = { ...nextConstraints };

  // 1. 直線單擊修剪至最近交點
  if (target.type === 'LINE') {
    const line = target as SketchLineEntity;
    const vx = line.end.x - line.start.x;
    const vy = line.end.y - line.start.y;
    const len = Math.hypot(vx, vy);
    if (len < 1e-4) {
      delete nextEntities[line.id];
      nextConstraints = migrateConstraintsOnTrim(line, [], nextConstraints, workingEntities);
      nextConstraints = cleanupCompositeConstraintsAfterTrim(
        line,
        [],
        preTrimConstraints,
        nextEntities,
        nextConstraints
      );
      return { trimmed: true, newEntities: nextEntities, newConstraints: nextConstraints, trimmedEntityId: line.id };
    }

    const splitTs: number[] = [0, 1];
    for (const other of Object.values(workingEntities)) {
      if (other.id === line.id || other.isConstruction) continue;
      if (other.type === 'LINE') {
        const inter = intersectSegmentWithSegment(line.start, line.end, other.start, other.end);
        if (inter && inter.t > 1e-4 && inter.t < 1 - 1e-4) {
          splitTs.push(inter.t);
        }
      } else if (other.type === 'CIRCLE') {
        const inters = intersectSegmentWithCircle(line.start, line.end, other.center, other.radius);
        for (const inter of inters) {
          if (inter.t > 1e-4 && inter.t < 1 - 1e-4) splitTs.push(inter.t);
        }
      } else if (other.type === 'ARC') {
        const inters = intersectSegmentWithArc(line.start, line.end, other);
        for (const inter of inters) {
          if (inter.t > 1e-4 && inter.t < 1 - 1e-4) splitTs.push(inter.t);
        }
      }
    }

    splitTs.sort((a, b) => a - b);
    const uniqueTs: number[] = [];
    for (const t of splitTs) {
      if (uniqueTs.length === 0 || t - uniqueTs[uniqueTs.length - 1] > 1e-4) {
        uniqueTs.push(t);
      }
    }

    if (uniqueTs.length <= 2 && uniqueTs[0] === 0 && uniqueTs[1] === 1) {
      delete nextEntities[line.id];
      nextConstraints = migrateConstraintsOnTrim(line, [], nextConstraints, workingEntities);
      nextConstraints = cleanupCompositeConstraintsAfterTrim(
        line,
        [],
        preTrimConstraints,
        nextEntities,
        nextConstraints
      );
      return { trimmed: true, newEntities: nextEntities, newConstraints: nextConstraints, trimmedEntityId: line.id };
    }

    const clickT = Math.max(0, Math.min(1, ((clickPt.x - line.start.x) * vx + (clickPt.y - line.start.y) * vy) / (len * len)));

    let segIdx = 0;
    for (let i = 0; i < uniqueTs.length - 1; i++) {
      if (clickT >= uniqueTs[i] - 1e-4 && clickT <= uniqueTs[i + 1] + 1e-4) {
        segIdx = i;
        break;
      }
    }

    const tA = uniqueTs[segIdx];
    const tB = uniqueTs[segIdx + 1];

    const kept: SketchEntity[] = [];

    if (tA > 1e-4 && tA * len >= 1e-4) {
      const pB: Point2D = {
        x: line.start.x + tA * vx,
        y: line.start.y + tA * vy,
      };
      kept.push({
        id: generateId('line-sub'),
        type: 'LINE',
        start: { ...line.start },
        end: pB,
        isConstruction: false,
      });
    }

    if (1 - tB > 1e-4 && (1 - tB) * len >= 1e-4) {
      const pA: Point2D = {
        x: line.start.x + tB * vx,
        y: line.start.y + tB * vy,
      };
      kept.push({
        id: generateId('line-sub'),
        type: 'LINE',
        start: pA,
        end: { ...line.end },
        isConstruction: false,
      });
    }

    delete nextEntities[line.id];
    for (const k of kept) nextEntities[k.id] = k;
    nextConstraints = migrateConstraintsOnTrim(line, kept, nextConstraints, workingEntities);
    nextConstraints = cleanupCompositeConstraintsAfterTrim(
      line,
      kept,
      preTrimConstraints,
      nextEntities,
      nextConstraints
    );
    nextConstraints = injectNewCutEndpointConstraints(kept, line, nextEntities, nextConstraints);
    return { trimmed: true, newEntities: nextEntities, newConstraints: nextConstraints, trimmedEntityId: line.id };
  }

  // 2. 圓弧單擊修剪至最近交點
  if (target.type === 'ARC') {
    const arc = target as SketchArcEntity;
    let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;
    let normStart = arc.startAngle % (Math.PI * 2);
    if (normStart < 0) normStart += Math.PI * 2;

    const splitAngles: number[] = [0, sweep];
    for (const other of Object.values(workingEntities)) {
      if (other.id === arc.id || other.isConstruction) continue;
      if (other.type === 'LINE') {
        const inters = intersectSegmentWithArc(other.start, other.end, arc);
        for (const inter of inters) {
          let diff = (inter.angle - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) splitAngles.push(diff);
        }
      } else if (other.type === 'CIRCLE') {
        const pts = intersectCircleWithCircle(arc.center, arc.radius, other.center, other.radius);
        for (const pt of pts) {
          let ang = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x);
          if (ang < 0) ang += Math.PI * 2;
          let diff = (ang - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) splitAngles.push(diff);
        }
      } else if (other.type === 'ARC') {
        const pts = intersectCircleWithCircle(arc.center, arc.radius, other.center, other.radius);
        for (const pt of pts) {
          if (isPointOnArc(pt, other)) {
            let ang = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x);
            if (ang < 0) ang += Math.PI * 2;
            let diff = (ang - normStart) % (Math.PI * 2);
            if (diff < 0) diff += Math.PI * 2;
            if (diff > 1e-4 && diff < sweep - 1e-4) splitAngles.push(diff);
          }
        }
      }
    }

    splitAngles.sort((a, b) => a - b);
    const uniqueAngles: number[] = [];
    for (const d of splitAngles) {
      if (uniqueAngles.length === 0 || d - uniqueAngles[uniqueAngles.length - 1] > 1e-4) {
        uniqueAngles.push(d);
      }
    }

    if (uniqueAngles.length <= 2 && uniqueAngles[0] === 0 && Math.abs(uniqueAngles[1] - sweep) < 1e-4) {
      delete nextEntities[arc.id];
      nextConstraints = migrateConstraintsOnTrim(arc, [], nextConstraints, workingEntities);
      return { trimmed: true, newEntities: nextEntities, newConstraints: nextConstraints, trimmedEntityId: arc.id };
    }

    let clickAng = Math.atan2(clickPt.y - arc.center.y, clickPt.x - arc.center.x);
    if (clickAng < 0) clickAng += Math.PI * 2;
    let clickDiff = (clickAng - normStart) % (Math.PI * 2);
    if (clickDiff < 0) clickDiff += Math.PI * 2;
    clickDiff = Math.max(0, Math.min(sweep, clickDiff));

    let segIdx = 0;
    for (let i = 0; i < uniqueAngles.length - 1; i++) {
      if (clickDiff >= uniqueAngles[i] - 1e-4 && clickDiff <= uniqueAngles[i + 1] + 1e-4) {
        segIdx = i;
        break;
      }
    }

    const dA = uniqueAngles[segIdx];
    const dB = uniqueAngles[segIdx + 1];

    const kept: SketchEntity[] = [];

    if (dA > 1e-4 && dA * arc.radius >= 1e-4) {
      kept.push({
        id: generateId('arc-sub'),
        type: 'ARC',
        center: { ...arc.center },
        radius: arc.radius,
        startAngle: normStart,
        endAngle: normStart + dA,
        isConstruction: false,
      });
    }

    if (sweep - dB > 1e-4 && (sweep - dB) * arc.radius >= 1e-4) {
      kept.push({
        id: generateId('arc-sub'),
        type: 'ARC',
        center: { ...arc.center },
        radius: arc.radius,
        startAngle: normStart + dB,
        endAngle: normStart + sweep,
        isConstruction: false,
      });
    }

    delete nextEntities[arc.id];
    for (const k of kept) nextEntities[k.id] = k;
    nextConstraints = migrateConstraintsOnTrim(arc, kept, nextConstraints, workingEntities);
    nextConstraints = injectNewCutEndpointConstraints(kept, arc, nextEntities, nextConstraints);
    return { trimmed: true, newEntities: nextEntities, newConstraints: nextConstraints, trimmedEntityId: arc.id };
  }

  // 3. 圓形單擊修剪至最近交點
  if (target.type === 'CIRCLE') {
    const circle = target as SketchCircleEntity;
    const splitAngles: number[] = [];

    for (const other of Object.values(workingEntities)) {
      if (other.id === circle.id || other.isConstruction) continue;
      if (other.type === 'LINE') {
        const inters = intersectSegmentWithCircle(other.start, other.end, circle.center, circle.radius);
        for (const inter of inters) splitAngles.push(inter.angle);
      } else if (other.type === 'CIRCLE') {
        const pts = intersectCircleWithCircle(circle.center, circle.radius, other.center, other.radius);
        for (const pt of pts) {
          let ang = Math.atan2(pt.y - circle.center.y, pt.x - circle.center.x);
          if (ang < 0) ang += Math.PI * 2;
          splitAngles.push(ang);
        }
      } else if (other.type === 'ARC') {
        const pts = intersectCircleWithCircle(circle.center, circle.radius, other.center, other.radius);
        for (const pt of pts) {
          if (isPointOnArc(pt, other)) {
            let ang = Math.atan2(pt.y - circle.center.y, pt.x - circle.center.x);
            if (ang < 0) ang += Math.PI * 2;
            splitAngles.push(ang);
          }
        }
      } else if (other.type === 'ELLIPSE' || other.type === 'ARC_OF_ELLIPSE') {
        const inters = intersectCircleWithEllipse(circle.center, circle.radius, other);
        for (const inter of inters) {
          let ang = Math.atan2(inter.point.y - circle.center.y, inter.point.x - circle.center.x);
          if (ang < 0) ang += Math.PI * 2;
          splitAngles.push(ang);
        }
      } else if (other.type === 'BSPLINE') {
        const inters = intersectCircleWithBSpline(circle.center, circle.radius, other);
        for (const inter of inters) {
          let ang = Math.atan2(inter.point.y - circle.center.y, inter.point.x - circle.center.x);
          if (ang < 0) ang += Math.PI * 2;
          splitAngles.push(ang);
        }
      }
    }

    splitAngles.sort((a, b) => a - b);
    const uniqueAngles: number[] = [];
    for (const a of splitAngles) {
      if (uniqueAngles.length === 0 || a - uniqueAngles[uniqueAngles.length - 1] > 1e-4) {
        uniqueAngles.push(a);
      }
    }

    if (uniqueAngles.length < 2) {
      delete nextEntities[circle.id];
      nextConstraints = migrateConstraintsOnTrim(circle, [], nextConstraints, workingEntities);
      return { trimmed: true, newEntities: nextEntities, newConstraints: nextConstraints, trimmedEntityId: circle.id };
    }

    let clickAng = Math.atan2(clickPt.y - circle.center.y, clickPt.x - circle.center.x);
    if (clickAng < 0) clickAng += Math.PI * 2;

    const n = uniqueAngles.length;
    let segIdx = 0;
    for (let i = 0; i < n; i++) {
      const a0 = uniqueAngles[i];
      const a1 = uniqueAngles[(i + 1) % n];
      const sectorSweep = (a1 - a0 + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
      const d = (clickAng - a0 + Math.PI * 2) % (Math.PI * 2);
      if (d <= sectorSweep + 1e-4) {
        segIdx = i;
        break;
      }
    }

    const cutStart = uniqueAngles[segIdx];
    const cutEnd = uniqueAngles[(segIdx + 1) % n];
    const cutSweep = (cutEnd - cutStart + Math.PI * 2) % (Math.PI * 2) || Math.PI * 2;
    const remainingSweep = Math.PI * 2 - cutSweep;

    const kept: SketchEntity[] = [];
    if (remainingSweep > 1e-4 && remainingSweep * circle.radius >= 1e-4) {
      kept.push({
        id: generateId('arc-sub'),
        type: 'ARC',
        center: { ...circle.center },
        radius: circle.radius,
        startAngle: cutEnd,
        endAngle: cutEnd + remainingSweep,
        isConstruction: false,
      });
    }

    delete nextEntities[circle.id];
    for (const k of kept) nextEntities[k.id] = k;
    nextConstraints = migrateConstraintsOnTrim(circle, kept, nextConstraints, workingEntities);
    nextConstraints = injectNewCutEndpointConstraints(kept, circle, nextEntities, nextConstraints);
    return { trimmed: true, newEntities: nextEntities, newConstraints: nextConstraints, trimmedEntityId: circle.id };
  }

  return { trimmed: false, newEntities: entities, newConstraints: constraints };
}
