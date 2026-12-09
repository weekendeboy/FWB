/**
 * 草圖強力剪裁 (Power Trim) 筆觸求交與圖元分割執行器
 * File: FreeWebCad/src/viewport/tools/trim/executePowerTrim.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  SketchConstraint,
} from '../../../types/sketch';
import {
  intersectSegmentWithSegment,
  intersectSegmentWithCircle,
  intersectSegmentWithArc,
  intersectSegmentWithEllipse,
} from '../../../utils/curveIntersections';
import { intersectSegmentWithBSpline } from '../../../utils/bsplineMath';
import {
  expandRelevantSlotsForStroke,
} from './slotFlattening';
import {
  splitEntityByOtherEntities,
  doesStrokeIntersectSubSegment,
} from './splitEntity';
import {
  migrateConstraintsOnTrim,
  cleanupCompositeConstraintsAfterTrim,
  injectNewCutEndpointConstraints,
} from './trimConstraintMigration';

export function executePowerTrim(
  strokeStart: Point2D,
  strokeEnd: Point2D,
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>
): {
  newEntities: Record<string, SketchEntity>;
  newConstraints: Record<string, SketchConstraint>;
  trimmedCount: number;
} {
  const prep = expandRelevantSlotsForStroke(strokeStart, strokeEnd, entities, constraints);
  const workingEntities = prep.entities;
  const nextEntities: Record<string, SketchEntity> = { ...workingEntities };
  let nextConstraints: Record<string, SketchConstraint> = { ...prep.constraints };
  let trimmedCount = 0;

  for (const entity of Object.values(workingEntities)) {
    if (entity.isConstruction) continue;

    if (entity.type === 'LINE') {
      const line = entity as SketchLineEntity;
      const directInter = intersectSegmentWithSegment(strokeStart, strokeEnd, line.start, line.end);
      if (directInter) {
        const preTrimConstraints = { ...nextConstraints };
        const subSegments = splitEntityByOtherEntities(entity, workingEntities);
        if (subSegments.length <= 1) {
          delete nextEntities[entity.id];
          trimmedCount++;
          nextConstraints = migrateConstraintsOnTrim(entity, [], nextConstraints, workingEntities);
          nextConstraints = cleanupCompositeConstraintsAfterTrim(
            entity,
            [],
            preTrimConstraints,
            nextEntities,
            nextConstraints
          );
          continue;
        } else {
          const crossedIdx = subSegments.findIndex((sub) =>
            doesStrokeIntersectSubSegment(strokeStart, strokeEnd, sub)
          );
          if (crossedIdx !== -1) {
            delete nextEntities[entity.id];
            const kept: SketchEntity[] = [];
            for (let i = 0; i < subSegments.length; i++) {
              if (i !== crossedIdx) {
                const keep = subSegments[i].entity;
                nextEntities[keep.id] = keep;
                kept.push(keep);
              }
            }
            trimmedCount++;
            nextConstraints = migrateConstraintsOnTrim(entity, kept, nextConstraints, workingEntities);
            nextConstraints = cleanupCompositeConstraintsAfterTrim(
              entity,
              kept,
              preTrimConstraints,
              nextEntities,
              nextConstraints
            );
            nextConstraints = injectNewCutEndpointConstraints(kept, entity, nextEntities, nextConstraints);
            continue;
          }
        }
      }
    } else if (entity.type === 'CIRCLE') {
      const circle = entity as SketchCircleEntity;
      const inters = intersectSegmentWithCircle(strokeStart, strokeEnd, circle.center, circle.radius);
      if (inters.length > 0) {
        const subSegments = splitEntityByOtherEntities(entity, workingEntities);
        if (subSegments.length === 0) {
          delete nextEntities[entity.id];
          trimmedCount++;
          nextConstraints = migrateConstraintsOnTrim(entity, [], nextConstraints, workingEntities);
          continue;
        } else {
          const crossedIdx = subSegments.findIndex((sub) =>
            doesStrokeIntersectSubSegment(strokeStart, strokeEnd, sub)
          );
          if (crossedIdx !== -1) {
            delete nextEntities[entity.id];
            const kept: SketchEntity[] = [];
            for (let i = 0; i < subSegments.length; i++) {
              if (i !== crossedIdx) {
                const keep = subSegments[i].entity;
                nextEntities[keep.id] = keep;
                kept.push(keep);
              }
            }
            trimmedCount++;
            nextConstraints = migrateConstraintsOnTrim(entity, kept, nextConstraints, workingEntities);
            nextConstraints = injectNewCutEndpointConstraints(kept, entity, nextEntities, nextConstraints);
            continue;
          }
        }
      }
    } else if (entity.type === 'ARC') {
      const arc = entity as SketchArcEntity;
      const inters = intersectSegmentWithArc(strokeStart, strokeEnd, arc);
      if (inters.length > 0) {
        const preTrimConstraints = { ...nextConstraints };
        const subSegments = splitEntityByOtherEntities(entity, workingEntities);
        if (subSegments.length <= 1) {
          delete nextEntities[entity.id];
          trimmedCount++;
          nextConstraints = migrateConstraintsOnTrim(entity, [], nextConstraints, workingEntities);
          nextConstraints = cleanupCompositeConstraintsAfterTrim(
            entity,
            [],
            preTrimConstraints,
            nextEntities,
            nextConstraints
          );
          continue;
        } else {
          const crossedIdx = subSegments.findIndex((sub) =>
            doesStrokeIntersectSubSegment(strokeStart, strokeEnd, sub)
          );
          if (crossedIdx !== -1) {
            delete nextEntities[entity.id];
            const kept: SketchEntity[] = [];
            for (let i = 0; i < subSegments.length; i++) {
              if (i !== crossedIdx) {
                const keep = subSegments[i].entity;
                nextEntities[keep.id] = keep;
                kept.push(keep);
              }
            }
            trimmedCount++;
            nextConstraints = migrateConstraintsOnTrim(entity, kept, nextConstraints, workingEntities);
            nextConstraints = cleanupCompositeConstraintsAfterTrim(
              entity,
              kept,
              preTrimConstraints,
              nextEntities,
              nextConstraints
            );
            nextConstraints = injectNewCutEndpointConstraints(kept, entity, nextEntities, nextConstraints);
            continue;
          }
        }
      }
    } else if (entity.type === 'ELLIPSE') {
      const el = entity as SketchEllipseEntity;
      const inters = intersectSegmentWithEllipse(strokeStart, strokeEnd, el);
      if (inters.length > 0) {
        const subSegments = splitEntityByOtherEntities(entity, workingEntities);
        if (subSegments.length <= 1) {
          delete nextEntities[entity.id];
          trimmedCount++;
          nextConstraints = migrateConstraintsOnTrim(entity, [], nextConstraints, workingEntities);
          continue;
        } else {
          const crossedIdx = subSegments.findIndex((sub) =>
            doesStrokeIntersectSubSegment(strokeStart, strokeEnd, sub)
          );
          if (crossedIdx !== -1) {
            delete nextEntities[entity.id];
            const kept: SketchEntity[] = [];
            for (let i = 0; i < subSegments.length; i++) {
              if (i !== crossedIdx) {
                const keep = subSegments[i].entity;
                nextEntities[keep.id] = keep;
                kept.push(keep);
              }
            }
            trimmedCount++;
            nextConstraints = migrateConstraintsOnTrim(entity, kept, nextConstraints, workingEntities);
            nextConstraints = injectNewCutEndpointConstraints(kept, entity, nextEntities, nextConstraints);
            continue;
          }
        }
      }
    } else if (entity.type === 'ARC_OF_ELLIPSE') {
      const elArc = entity as SketchArcOfEllipseEntity;
      const inters = intersectSegmentWithEllipse(strokeStart, strokeEnd, elArc);
      if (inters.length > 0) {
        const subSegments = splitEntityByOtherEntities(entity, workingEntities);
        if (subSegments.length <= 1) {
          delete nextEntities[entity.id];
          trimmedCount++;
          nextConstraints = migrateConstraintsOnTrim(entity, [], nextConstraints, workingEntities);
          continue;
        } else {
          const crossedIdx = subSegments.findIndex((sub) =>
            doesStrokeIntersectSubSegment(strokeStart, strokeEnd, sub)
          );
          if (crossedIdx !== -1) {
            delete nextEntities[entity.id];
            const kept: SketchEntity[] = [];
            for (let i = 0; i < subSegments.length; i++) {
              if (i !== crossedIdx) {
                const keep = subSegments[i].entity;
                nextEntities[keep.id] = keep;
                kept.push(keep);
              }
            }
            trimmedCount++;
            nextConstraints = migrateConstraintsOnTrim(entity, kept, nextConstraints, workingEntities);
            nextConstraints = injectNewCutEndpointConstraints(kept, entity, nextEntities, nextConstraints);
            continue;
          }
        }
      }
    } else if (entity.type === 'BSPLINE') {
      const bsp = entity as SketchBSplineEntity;
      const inters = intersectSegmentWithBSpline(strokeStart, strokeEnd, bsp);
      if (inters.length > 0) {
        const subSegments = splitEntityByOtherEntities(entity, workingEntities);
        if (subSegments.length <= 1) {
          delete nextEntities[entity.id];
          trimmedCount++;
          nextConstraints = migrateConstraintsOnTrim(entity, [], nextConstraints, workingEntities);
          continue;
        } else {
          const crossedIdx = subSegments.findIndex((sub) =>
            doesStrokeIntersectSubSegment(strokeStart, strokeEnd, sub)
          );
          if (crossedIdx !== -1) {
            delete nextEntities[entity.id];
            const kept: SketchEntity[] = [];
            for (let i = 0; i < subSegments.length; i++) {
              if (i !== crossedIdx) {
                const keep = subSegments[i].entity;
                nextEntities[keep.id] = keep;
                kept.push(keep);
              }
            }
            trimmedCount++;
            nextConstraints = migrateConstraintsOnTrim(entity, kept, nextConstraints, workingEntities);
            nextConstraints = injectNewCutEndpointConstraints(kept, entity, nextEntities, nextConstraints);
            continue;
          }
        }
      }
    }
  }

  return {
    newEntities: nextEntities,
    newConstraints: nextConstraints,
    trimmedCount,
  };
}
