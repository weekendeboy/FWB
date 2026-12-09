/**
 * SolidWorks Extend (延伸實體) 幾何延伸與自動約束建立模組
 * File: FreeWebCad/src/viewport/tools/trim/extendEntity.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchConstraint,
} from '../../../types/sketch';
import {
  arcStartPoint,
  arcEndPoint,
  isAngleBetweenCCW,
} from '../../../utils/sketchGeometry';
import { decomposeStraightSlot } from '../../generators/slotDecomposer';
import {
  intersectRayWithSegment,
  intersectRayWithCircle,
  intersectSegmentWithCircle,
  intersectCircleWithCircle,
  intersectCircleWithEllipse,
  intersectSegmentWithEllipse,
} from '../../../utils/curveIntersections';
import {
  intersectSegmentWithBSpline,
  intersectCircleWithBSpline,
} from '../../../utils/bsplineMath';
import { expandSlotInSketchMap, generateId } from './splitEntity';

export interface ExtendResult {
  updatedEntity: SketchEntity;
  newConstraints: SketchConstraint[];
  targetHitEntityId?: string;
  removedConstraintIds?: string[];
  removedEntityIds?: string[];
  addedEntities?: SketchEntity[];
  migratedConstraints?: SketchConstraint[];
}

export function distancePointToLineOrArc(
  pt: Point2D,
  ent: SketchLineEntity | SketchArcEntity
): number {
  if (ent.type === 'LINE') {
    const dx = ent.end.x - ent.start.x;
    const dy = ent.end.y - ent.start.y;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-12) return Math.hypot(pt.x - ent.start.x, pt.y - ent.start.y);
    const t = Math.max(0, Math.min(1, ((pt.x - ent.start.x) * dx + (pt.y - ent.start.y) * dy) / lenSq));
    return Math.hypot(pt.x - (ent.start.x + t * dx), pt.y - (ent.start.y + t * dy));
  }
  const ang = Math.atan2(pt.y - ent.center.y, pt.x - ent.center.x);
  if (isAngleBetweenCCW(ang, ent.startAngle, ent.endAngle)) {
    return Math.abs(Math.hypot(pt.x - ent.center.x, pt.y - ent.center.y) - ent.radius);
  }
  const sp = arcStartPoint(ent);
  const ep = arcEndPoint(ent);
  return Math.min(Math.hypot(pt.x - sp.x, pt.y - sp.y), Math.hypot(pt.x - ep.x, pt.y - ep.y));
}

/**
 * 建立用於延伸求交之候選邊界列表（將其他 SLOT 展開並標記所屬原始 SLOT ID）
 */
export function buildExtendTargets(
  excludeEntityId: string,
  allEntities: Record<string, SketchEntity>
): Array<{ entity: SketchEntity; parentSlotId?: string }> {
  const list: Array<{ entity: SketchEntity; parentSlotId?: string }> = [];
  for (const other of Object.values(allEntities)) {
    if (other.id === excludeEntityId || other.isConstruction) continue;
    if (other.type === 'SLOT') {
      const dec = decomposeStraightSlot(other.center1, other.center2, other.radius, {
        isConstruction: other.isConstruction,
        autoInference: false,
      });
      list.push(
        { entity: dec.topLine, parentSlotId: other.id },
        { entity: dec.bottomLine, parentSlotId: other.id },
        { entity: dec.leftArc, parentSlotId: other.id },
        { entity: dec.rightArc, parentSlotId: other.id }
      );
    } else {
      list.push({ entity: other });
    }
  }
  return list;
}

/**
 * 延伸線段、圓弧或 SLOT 邊界至最接近之草圖實體交點
 */
export function extendEntity(
  entityId: string,
  nearPoint: Point2D,
  allEntities: Record<string, SketchEntity>,
  _allConstraints: Record<string, SketchConstraint> = {}
): ExtendResult | null {
  const entity = allEntities[entityId];
  if (!entity || entity.isConstruction) return null;

  // 支援對 SLOT 複合圖元展開後延伸其最近邊界子段 (P1-10)
  if (entity.type === 'SLOT') {
    const expanded = expandSlotInSketchMap(entity, allEntities, _allConstraints);
    const candidates: (SketchLineEntity | SketchArcEntity)[] = [
      expanded.decomposed.topLine,
      expanded.decomposed.bottomLine,
      expanded.decomposed.leftArc,
      expanded.decomposed.rightArc,
    ];
    let bestBound = candidates[0];
    let bestDist = distancePointToLineOrArc(nearPoint, bestBound);
    for (let i = 1; i < candidates.length; i++) {
      const d = distancePointToLineOrArc(nearPoint, candidates[i]);
      if (d < bestDist) {
        bestDist = d;
        bestBound = candidates[i];
      }
    }

    const subRes = extendEntity(
      bestBound.id,
      nearPoint,
      expanded.entities,
      expanded.constraints
    );
    if (!subRes) return null;

    const addedEntities = expanded.decomposed.entities.map((e) =>
      e.id === subRes.updatedEntity.id ? subRes.updatedEntity : e
    );
    if (subRes.addedEntities) {
      addedEntities.push(...subRes.addedEntities);
    }
    const removedIds = [entity.id, ...(subRes.removedEntityIds ?? [])];
    const nextMigrated = { ...expanded.constraints };
    if (subRes.removedConstraintIds) {
      for (const rId of subRes.removedConstraintIds) {
        delete nextMigrated[rId];
      }
    }
    if (subRes.migratedConstraints) {
      for (const mc of subRes.migratedConstraints) {
        nextMigrated[mc.id] = mc;
      }
    }

    return {
      updatedEntity: subRes.updatedEntity,
      newConstraints: subRes.newConstraints,
      targetHitEntityId: subRes.targetHitEntityId,
      removedConstraintIds: subRes.removedConstraintIds,
      removedEntityIds: removedIds,
      addedEntities,
      migratedConstraints: Object.values(nextMigrated),
    };
  }

  if (entity.type === 'LINE') {
    const line = entity as SketchLineEntity;
    const dStart = Math.hypot(nearPoint.x - line.start.x, nearPoint.y - line.start.y);
    const dEnd = Math.hypot(nearPoint.x - line.end.x, nearPoint.y - line.end.y);

    const isStart = dStart < dEnd;
    const origin = isStart ? line.start : line.end;
    const base = isStart ? line.end : line.start;

    const vx = origin.x - base.x;
    const vy = origin.y - base.y;
    const len = Math.hypot(vx, vy);
    if (len < 1e-4) return null;

    const dir = { x: vx / len, y: vy / len };
    const targets = buildExtendTargets(line.id, allEntities);

    let closestHit: {
      point: Point2D;
      rayT: number;
      hitEntity: SketchEntity;
      parentSlotId?: string;
      isHitEndpoint?: boolean;
      hitSubIndex?: number;
    } | null = null;

    for (const { entity: other, parentSlotId } of targets) {
      if (other.type === 'LINE') {
        const hit = intersectRayWithSegment(origin, dir, other.start, other.end);
        if (hit && (!closestHit || hit.rayT < closestHit.rayT)) {
          const isAtStart = Math.hypot(hit.point.x - other.start.x, hit.point.y - other.start.y) < 1e-2;
          const isAtEnd = Math.hypot(hit.point.x - other.end.x, hit.point.y - other.end.y) < 1e-2;
          closestHit = {
            point: hit.point,
            rayT: hit.rayT,
            hitEntity: other,
            parentSlotId,
            isHitEndpoint: isAtStart || isAtEnd,
            hitSubIndex: isAtStart ? 0 : isAtEnd ? 1 : undefined,
          };
        }
      } else if (other.type === 'CIRCLE') {
        const hits = intersectRayWithCircle(origin, dir, other.center, other.radius);
        for (const hit of hits) {
          if (!closestHit || hit.rayT < closestHit.rayT) {
            closestHit = {
              point: hit.point,
              rayT: hit.rayT,
              hitEntity: other,
              parentSlotId,
            };
          }
        }
      } else if (other.type === 'ARC') {
        const hits = intersectRayWithCircle(origin, dir, other.center, other.radius);
        for (const hit of hits) {
          let ang = Math.atan2(hit.point.y - other.center.y, hit.point.x - other.center.x);
          if (ang < 0) ang += Math.PI * 2;
          let normStart = other.startAngle % (Math.PI * 2);
          if (normStart < 0) normStart += Math.PI * 2;
          let sweep = (other.endAngle - other.startAngle) % (Math.PI * 2);
          if (sweep <= 0) sweep += Math.PI * 2;
          let diff = (ang - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;

          if (diff <= sweep + 1e-4) {
            if (!closestHit || hit.rayT < closestHit.rayT) {
              const sp = arcStartPoint(other);
              const ep = arcEndPoint(other);
              const isAtStart = Math.hypot(hit.point.x - sp.x, hit.point.y - sp.y) < 1e-2;
              const isAtEnd = Math.hypot(hit.point.x - ep.x, hit.point.y - ep.y) < 1e-2;
              closestHit = {
                point: hit.point,
                rayT: hit.rayT,
                hitEntity: other,
                parentSlotId,
                isHitEndpoint: isAtStart || isAtEnd,
                hitSubIndex: isAtStart ? 0 : isAtEnd ? 1 : undefined,
              };
            }
          }
        }
      } else if (other.type === 'ELLIPSE' || other.type === 'ARC_OF_ELLIPSE') {
        const farEnd: Point2D = { x: origin.x + 1e5 * dir.x, y: origin.y + 1e5 * dir.y };
        const hits = intersectSegmentWithEllipse(origin, farEnd, other);
        for (const hit of hits) {
          const rayT = Math.hypot(hit.point.x - origin.x, hit.point.y - origin.y);
          if (rayT > 1e-4 && (!closestHit || rayT < closestHit.rayT)) {
            closestHit = {
              point: hit.point,
              rayT,
              hitEntity: other,
              parentSlotId,
            };
          }
        }
      } else if (other.type === 'BSPLINE') {
        const farEnd: Point2D = { x: origin.x + 1e5 * dir.x, y: origin.y + 1e5 * dir.y };
        const hits = intersectSegmentWithBSpline(origin, farEnd, other);
        for (const hit of hits) {
          const rayT = Math.hypot(hit.point.x - origin.x, hit.point.y - origin.y);
          if (rayT > 1e-4 && (!closestHit || rayT < closestHit.rayT)) {
            closestHit = {
              point: hit.point,
              rayT,
              hitEntity: other,
              parentSlotId,
            };
          }
        }
      }
    }

    if (!closestHit) return null;

    // 若射線命中一個未展開的 SLOT 邊界，先將該 SLOT 展開為可參照之直線與圓弧
    let workingEntities = allEntities;
    let removedEntityIds: string[] | undefined;
    let addedEntities: SketchEntity[] | undefined;
    let migratedConstraints: SketchConstraint[] | undefined;

    if (closestHit.parentSlotId && allEntities[closestHit.parentSlotId]?.type === 'SLOT') {
      const hitSlot = allEntities[closestHit.parentSlotId] as SketchSlotEntity;
      const expandedHit = expandSlotInSketchMap(hitSlot, allEntities, _allConstraints);
      workingEntities = expandedHit.entities;
      removedEntityIds = [hitSlot.id];
      addedEntities = expandedHit.decomposed.entities;
      migratedConstraints = Object.values(expandedHit.constraints);

      const decParts: (SketchLineEntity | SketchArcEntity)[] = [
        expandedHit.decomposed.topLine,
        expandedHit.decomposed.bottomLine,
        expandedHit.decomposed.leftArc,
        expandedHit.decomposed.rightArc,
      ];
      let bestPart = decParts[0];
      let bestD = distancePointToLineOrArc(closestHit.point, bestPart);
      for (let i = 1; i < decParts.length; i++) {
        const d = distancePointToLineOrArc(closestHit.point, decParts[i]);
        if (d < bestD) {
          bestD = d;
          bestPart = decParts[i];
        }
      }
      closestHit.hitEntity = bestPart;
      closestHit.isHitEndpoint = false;
      closestHit.hitSubIndex = undefined;
    }

    const extendedLine: SketchLineEntity = {
      ...line,
      start: isStart ? closestHit.point : line.start,
      end: isStart ? line.end : closestHit.point,
    };

    const newConstraints: SketchConstraint[] = [];
    const extendedSubIndex = isStart ? 0 : 1;

    let endpointMatch: { entityId: string; subIndex: number } | null = null;
    if (closestHit.isHitEndpoint && closestHit.hitSubIndex !== undefined) {
      endpointMatch = { entityId: closestHit.hitEntity.id, subIndex: closestHit.hitSubIndex };
    } else {
      for (const other of Object.values(workingEntities)) {
        if (other.id === line.id || other.isConstruction) continue;
        if (other.type === 'LINE') {
          const oL = other as SketchLineEntity;
          if (Math.hypot(closestHit.point.x - oL.start.x, closestHit.point.y - oL.start.y) < 1e-2) {
            endpointMatch = { entityId: oL.id, subIndex: 0 };
            break;
          }
          if (Math.hypot(closestHit.point.x - oL.end.x, closestHit.point.y - oL.end.y) < 1e-2) {
            endpointMatch = { entityId: oL.id, subIndex: 1 };
            break;
          }
        } else if (other.type === 'ARC') {
          const oA = other as SketchArcEntity;
          const sp = arcStartPoint(oA);
          const ep = arcEndPoint(oA);
          if (Math.hypot(closestHit.point.x - sp.x, closestHit.point.y - sp.y) < 1e-2) {
            endpointMatch = { entityId: oA.id, subIndex: 0 };
            break;
          }
          if (Math.hypot(closestHit.point.x - ep.x, closestHit.point.y - ep.y) < 1e-2) {
            endpointMatch = { entityId: oA.id, subIndex: 1 };
            break;
          }
        }
      }
    }

    const removedConstraintIds: string[] = [];

    if (endpointMatch) {
      newConstraints.push({
        id: generateId('c-extend-coinc'),
        type: 'COINCIDENT',
        targets: [
          { entityId: line.id, subIndex: extendedSubIndex },
          { entityId: endpointMatch.entityId, subIndex: endpointMatch.subIndex },
        ],
        isDriving: true,
      });

      const targetIds = new Set<string>([endpointMatch.entityId, closestHit.hitEntity.id]);
      for (const [cid, c] of Object.entries(_allConstraints)) {
        if (c.type === 'POINT_ON_CURVE') {
          const hasLine = c.targets.some((t) => t.entityId === line.id);
          const hasTarget = c.targets.some((t) => targetIds.has(t.entityId));
          if (hasLine && hasTarget) {
            removedConstraintIds.push(cid);
          }
        }
      }
    } else {
      newConstraints.push({
        id: generateId('c-extend-poc'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: line.id, subIndex: extendedSubIndex },
          { entityId: closestHit.hitEntity.id, subIndex: -1 },
        ],
        isDriving: true,
      });
    }

    return {
      updatedEntity: extendedLine,
      newConstraints,
      targetHitEntityId: closestHit.hitEntity.id,
      removedConstraintIds,
      removedEntityIds,
      addedEntities,
      migratedConstraints,
    };
  } else if (entity.type === 'ARC') {
    const arc = entity as SketchArcEntity;
    const sp = arcStartPoint(arc);
    const ep = arcEndPoint(arc);
    const dStart = Math.hypot(nearPoint.x - sp.x, nearPoint.y - sp.y);
    const dEnd = Math.hypot(nearPoint.x - ep.x, nearPoint.y - ep.y);
    const isStart = dStart < dEnd;

    let normStart = arc.startAngle % (Math.PI * 2);
    if (normStart < 0) normStart += Math.PI * 2;
    let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;
    const normEnd = (normStart + sweep) % (Math.PI * 2);

    let closestHit: {
      point: Point2D;
      angleDelta: number;
      hitAngle: number;
      hitEntity: SketchEntity;
      parentSlotId?: string;
      isHitEndpoint?: boolean;
      hitSubIndex?: number;
    } | null = null;

    const considerCandidate = (
      pt: Point2D,
      other: SketchEntity,
      parentSlotId?: string,
      isHitEndpoint?: boolean,
      hitSubIndex?: number
    ) => {
      let ang = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x);
      if (ang < 0) ang += Math.PI * 2;
      let inArcDiff = (ang - normStart) % (Math.PI * 2);
      if (inArcDiff < 0) inArcDiff += Math.PI * 2;
      if (inArcDiff <= sweep + 1e-4) return;

      const delta = isStart
        ? (normStart - ang + Math.PI * 2) % (Math.PI * 2)
        : (ang - normEnd + Math.PI * 2) % (Math.PI * 2);
      if (delta > 1e-4 && sweep + delta < Math.PI * 2 - 1e-4) {
        if (!closestHit || delta < closestHit.angleDelta) {
          closestHit = {
            point: pt,
            angleDelta: delta,
            hitAngle: ang,
            hitEntity: other,
            parentSlotId,
            isHitEndpoint,
            hitSubIndex,
          };
        }
      }
    };

    const targets = buildExtendTargets(arc.id, allEntities);
    for (const { entity: other, parentSlotId } of targets) {
      if (other.type === 'LINE') {
        const hits = intersectSegmentWithCircle(other.start, other.end, arc.center, arc.radius);
        for (const h of hits) {
          const isAtStart = Math.hypot(h.point.x - other.start.x, h.point.y - other.start.y) < 1e-2;
          const isAtEnd = Math.hypot(h.point.x - other.end.x, h.point.y - other.end.y) < 1e-2;
          considerCandidate(
            h.point,
            other,
            parentSlotId,
            isAtStart || isAtEnd,
            isAtStart ? 0 : isAtEnd ? 1 : undefined
          );
        }
      } else if (other.type === 'CIRCLE') {
        const pts = intersectCircleWithCircle(arc.center, arc.radius, other.center, other.radius);
        for (const pt of pts) {
          considerCandidate(pt, other, parentSlotId);
        }
      } else if (other.type === 'ARC') {
        const pts = intersectCircleWithCircle(arc.center, arc.radius, other.center, other.radius);
        let oStart = other.startAngle % (Math.PI * 2);
        if (oStart < 0) oStart += Math.PI * 2;
        let oSweep = (other.endAngle - other.startAngle) % (Math.PI * 2);
        if (oSweep <= 0) oSweep += Math.PI * 2;
        const oSp = arcStartPoint(other);
        const oEp = arcEndPoint(other);
        for (const pt of pts) {
          let oAng = Math.atan2(pt.y - other.center.y, pt.x - other.center.x);
          if (oAng < 0) oAng += Math.PI * 2;
          let oDiff = (oAng - oStart) % (Math.PI * 2);
          if (oDiff < 0) oDiff += Math.PI * 2;
          if (oDiff <= oSweep + 1e-4) {
            const isAtStart = Math.hypot(pt.x - oSp.x, pt.y - oSp.y) < 1e-2;
            const isAtEnd = Math.hypot(pt.x - oEp.x, pt.y - oEp.y) < 1e-2;
            considerCandidate(
              pt,
              other,
              parentSlotId,
              isAtStart || isAtEnd,
              isAtStart ? 0 : isAtEnd ? 1 : undefined
            );
          }
        }
      } else if (other.type === 'ELLIPSE' || other.type === 'ARC_OF_ELLIPSE') {
        const hits = intersectCircleWithEllipse(arc.center, arc.radius, other);
        for (const hit of hits) {
          considerCandidate(hit.point, other, parentSlotId);
        }
      } else if (other.type === 'BSPLINE') {
        const hits = intersectCircleWithBSpline(arc.center, arc.radius, other);
        for (const hit of hits) {
          considerCandidate(hit.point, other, parentSlotId);
        }
      }
    }

    if (!closestHit) return null;
    const finalHit = closestHit as {
      point: Point2D;
      angleDelta: number;
      hitAngle: number;
      hitEntity: SketchEntity;
      parentSlotId?: string;
      isHitEndpoint?: boolean;
      hitSubIndex?: number;
    };

    let workingEntities = allEntities;
    let removedEntityIds: string[] | undefined;
    let addedEntities: SketchEntity[] | undefined;
    let migratedConstraints: SketchConstraint[] | undefined;

    if (finalHit.parentSlotId && allEntities[finalHit.parentSlotId]?.type === 'SLOT') {
      const hitSlot = allEntities[finalHit.parentSlotId] as SketchSlotEntity;
      const expandedHit = expandSlotInSketchMap(hitSlot, allEntities, _allConstraints);
      workingEntities = expandedHit.entities;
      removedEntityIds = [hitSlot.id];
      addedEntities = expandedHit.decomposed.entities;
      migratedConstraints = Object.values(expandedHit.constraints);

      const decParts: (SketchLineEntity | SketchArcEntity)[] = [
        expandedHit.decomposed.topLine,
        expandedHit.decomposed.bottomLine,
        expandedHit.decomposed.leftArc,
        expandedHit.decomposed.rightArc,
      ];
      let bestPart = decParts[0];
      let bestD = distancePointToLineOrArc(finalHit.point, bestPart);
      for (let i = 1; i < decParts.length; i++) {
        const d = distancePointToLineOrArc(finalHit.point, decParts[i]);
        if (d < bestD) {
          bestD = d;
          bestPart = decParts[i];
        }
      }
      finalHit.hitEntity = bestPart;
      finalHit.isHitEndpoint = false;
      finalHit.hitSubIndex = undefined;
    }

    const newStartAngle = isStart ? normStart - finalHit.angleDelta : normStart;
    const newEndAngle = isStart ? normStart + sweep : normStart + sweep + finalHit.angleDelta;

    const extendedArc: SketchArcEntity = {
      ...arc,
      startAngle: newStartAngle,
      endAngle: newEndAngle,
    };

    const extendedSubIndex = isStart ? 0 : 1;
    const newConstraints: SketchConstraint[] = [];

    let endpointMatch: { entityId: string; subIndex: number } | null = null;
    if (finalHit.isHitEndpoint && finalHit.hitSubIndex !== undefined) {
      endpointMatch = { entityId: finalHit.hitEntity.id, subIndex: finalHit.hitSubIndex };
    } else {
      for (const other of Object.values(workingEntities)) {
        if (other.id === arc.id || other.isConstruction) continue;
        if (other.type === 'LINE') {
          const oL = other as SketchLineEntity;
          if (Math.hypot(finalHit.point.x - oL.start.x, finalHit.point.y - oL.start.y) < 1e-2) {
            endpointMatch = { entityId: oL.id, subIndex: 0 };
            break;
          }
          if (Math.hypot(finalHit.point.x - oL.end.x, finalHit.point.y - oL.end.y) < 1e-2) {
            endpointMatch = { entityId: oL.id, subIndex: 1 };
            break;
          }
        } else if (other.type === 'ARC') {
          const oA = other as SketchArcEntity;
          const sp2 = arcStartPoint(oA);
          const ep2 = arcEndPoint(oA);
          if (Math.hypot(finalHit.point.x - sp2.x, finalHit.point.y - sp2.y) < 1e-2) {
            endpointMatch = { entityId: oA.id, subIndex: 0 };
            break;
          }
          if (Math.hypot(finalHit.point.x - ep2.x, finalHit.point.y - ep2.y) < 1e-2) {
            endpointMatch = { entityId: oA.id, subIndex: 1 };
            break;
          }
        }
      }
    }

    const removedConstraintIds: string[] = [];

    if (endpointMatch) {
      newConstraints.push({
        id: generateId('c-extend-coinc'),
        type: 'COINCIDENT',
        targets: [
          { entityId: arc.id, subIndex: extendedSubIndex },
          { entityId: endpointMatch.entityId, subIndex: endpointMatch.subIndex },
        ],
        isDriving: true,
      });

      const targetIds = new Set<string>([endpointMatch.entityId, finalHit.hitEntity.id]);
      for (const [cid, c] of Object.entries(_allConstraints)) {
        if (c.type === 'POINT_ON_CURVE') {
          const hasArc = c.targets.some((t) => t.entityId === arc.id);
          const hasTarget = c.targets.some((t) => targetIds.has(t.entityId));
          if (hasArc && hasTarget) {
            removedConstraintIds.push(cid);
          }
        }
      }
    } else {
      newConstraints.push({
        id: generateId('c-extend-poc'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: arc.id, subIndex: extendedSubIndex },
          { entityId: finalHit.hitEntity.id, subIndex: -1 },
        ],
        isDriving: true,
      });
    }

    return {
      updatedEntity: extendedArc,
      newConstraints,
      targetHitEntityId: finalHit.hitEntity.id,
      removedConstraintIds,
      removedEntityIds,
      addedEntities,
      migratedConstraints,
    };
  }

  return null;
}
