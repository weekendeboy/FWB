/**
 * 草圖直槽口 (SLOT) 複合圖元展開與扁平求交模組
 * File: FreeWebCad/src/viewport/tools/trim/slotFlattening.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchSlotEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../../types/sketch';
import {
  decomposeStraightSlot,
  DecomposedSlotResult,
} from '../../../utils/sketchGeometry';
import {
  intersectSegmentWithSegment,
  intersectSegmentWithCircle,
  intersectSegmentWithArc,
} from '../../../utils/curveIntersections';
import { findClosestKeptEntityForTarget } from './trimConstraintMigration';
import { doEntitiesIntersect } from './trimGeometryUtils';

/**
 * 將 SLOT 複合圖元就地展開為 2 直線 + 2 圓弧 + 1 中心線，並無損遷移外部約束 (P1-10 / N-08)
 */
export function expandSlotInSketchMap(
  slot: SketchSlotEntity,
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>
): {
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  decomposed: DecomposedSlotResult;
} {
  const decomposed = decomposeStraightSlot(slot.center1, slot.center2, slot.radius, {
    isConstruction: slot.isConstruction,
    autoInference: false,
  });

  const nextEntities: Record<string, SketchEntity> = { ...entities };
  delete nextEntities[slot.id];
  for (const ent of decomposed.entities) {
    nextEntities[ent.id] = ent;
  }

  const nextConstraints: Record<string, SketchConstraint> = {};
  for (const c of decomposed.constraints) {
    nextConstraints[c.id] = c;
  }

  const boundaryPieces: (SketchLineEntity | SketchArcEntity)[] = [
    decomposed.topLine,
    decomposed.bottomLine,
    decomposed.leftArc,
    decomposed.rightArc,
  ];

  for (const [cId, c] of Object.entries(constraints)) {
    const hasSlot = c.targets.some((t) => t.entityId === slot.id);
    if (!hasSlot) {
      nextConstraints[cId] = c;
      continue;
    }

    const partnerTarget = c.targets.find((t) => t.entityId !== slot.id);
    const updatedTargets = c.targets.map((t) => {
      if (t.entityId !== slot.id) return t;
      if (t.subIndex === 0) {
        return { entityId: decomposed.leftArc.id, subIndex: 2 };
      }
      if (t.subIndex === 1) {
        return { entityId: decomposed.rightArc.id, subIndex: 2 };
      }
      if (c.type === 'DISTANCE' || c.type === 'DIAMETER' || c.type === 'EQUAL_RADIUS') {
        return { entityId: decomposed.leftArc.id, subIndex: -1 };
      }
      if (
        c.type === 'HORIZONTAL' ||
        c.type === 'VERTICAL' ||
        c.type === 'PARALLEL' ||
        c.type === 'PERPENDICULAR'
      ) {
        return { entityId: decomposed.centerLine.id, subIndex: -1 };
      }
      if (partnerTarget && (c.type === 'TANGENT' || c.type === 'POINT_ON_CURVE')) {
        const bestPiece = findClosestKeptEntityForTarget(
          partnerTarget.entityId,
          boundaryPieces,
          nextEntities
        );
        return { entityId: bestPiece.id, subIndex: -1 };
      }
      return { entityId: decomposed.topLine.id, subIndex: -1 };
    });

    nextConstraints[cId] = {
      ...c,
      targets: updatedTargets,
    };
  }

  return {
    entities: nextEntities,
    constraints: nextConstraints,
    decomposed,
  };
}

/**
 * 展開臨時實體集合中的所有 SLOT 以供純幾何交點計算
 */
export function flattenSlotsForIntersection(allEntities: Record<string, SketchEntity>): SketchEntity[] {
  const flat: SketchEntity[] = [];
  for (const ent of Object.values(allEntities)) {
    if (ent.isConstruction) continue;
    if (ent.type === 'SLOT') {
      const dec = decomposeStraightSlot(ent.center1, ent.center2, ent.radius, {
        isConstruction: ent.isConstruction,
        autoInference: false,
      });
      flat.push(dec.topLine, dec.bottomLine, dec.leftArc, dec.rightArc);
    } else {
      flat.push(ent);
    }
  }
  return flat;
}

/**
 * 當修剪筆觸經過或與 SLOT 有交點時，自動預先就地展開該槽口為基本圖元
 */
export function expandRelevantSlotsForStroke(
  strokeStart: Point2D,
  strokeEnd: Point2D,
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>
): { entities: Record<string, SketchEntity>; constraints: Record<string, SketchConstraint> } {
  let workEntities = { ...entities };
  let workConstraints = { ...constraints };

  const slots = Object.values(entities).filter(
    (e): e is SketchSlotEntity => e.type === 'SLOT' && !e.isConstruction
  );
  if (slots.length === 0) {
    return { entities: workEntities, constraints: workConstraints };
  }

  const strokeHitEntities = Object.values(entities).filter((e) => {
    if (e.isConstruction || e.type === 'POINT' || e.type === 'SLOT') return false;
    if (e.type === 'LINE') return intersectSegmentWithSegment(strokeStart, strokeEnd, e.start, e.end) !== null;
    if (e.type === 'CIRCLE') return intersectSegmentWithCircle(strokeStart, strokeEnd, e.center, e.radius).length > 0;
    if (e.type === 'ARC') return intersectSegmentWithArc(strokeStart, strokeEnd, e).length > 0;
    return false;
  });

  for (const slot of slots) {
    const dec = decomposeStraightSlot(slot.center1, slot.center2, slot.radius, {
      isConstruction: slot.isConstruction,
      autoInference: false,
    });
    const strokeHitsSlot =
      intersectSegmentWithSegment(strokeStart, strokeEnd, dec.topLine.start, dec.topLine.end) !== null ||
      intersectSegmentWithSegment(strokeStart, strokeEnd, dec.bottomLine.start, dec.bottomLine.end) !== null ||
      intersectSegmentWithArc(strokeStart, strokeEnd, dec.leftArc).length > 0 ||
      intersectSegmentWithArc(strokeStart, strokeEnd, dec.rightArc).length > 0;

    const hitEntityCrossesSlot = strokeHitEntities.some((he) => doEntitiesIntersect(he, slot));

    if (strokeHitsSlot || hitEntityCrossesSlot) {
      const expanded = expandSlotInSketchMap(slot, workEntities, workConstraints);
      workEntities = expanded.entities;
      workConstraints = expanded.constraints;
    }
  }

  return { entities: workEntities, constraints: workConstraints };
}
