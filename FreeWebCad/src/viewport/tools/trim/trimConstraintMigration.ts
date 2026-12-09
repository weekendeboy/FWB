/**
 * 草圖修剪約束智慧遷移與補齊模組
 * File: FreeWebCad/src/viewport/tools/trim/trimConstraintMigration.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../../types/sketch';
import {
  arcStartPoint,
  arcEndPoint,
} from '../../../utils/sketchGeometry';
import {
  generateId,
} from './trimGeometryUtils';

/**
 * 輔助函式：計算某目標實體與保留子段群中最接近的一段
 */
import {
  findClosestKeptEntityForTarget,
  doesEntityTouchEntityEndpoint,
} from './trimCutEndpointConstraints';
export {
  findClosestKeptEntityForTarget,
  getEntityEndpoints,
  doesEntityTouchEntityEndpoint,
  removeRedundantPointOnCurveConstraints,
  injectNewCutEndpointConstraints,
} from './trimCutEndpointConstraints';

export function migrateConstraintsOnTrim(
  originalEntity: SketchEntity,
  keptEntities: SketchEntity[],
  constraints: Record<string, SketchConstraint>,
  allEntities: Record<string, SketchEntity> = {}
): Record<string, SketchConstraint> {
  const result: Record<string, SketchConstraint> = {};
  const isKept = keptEntities.length > 0;
  const equalLengthPartners: { id: string; subIndex?: number; constraint: SketchConstraint }[] = [];

  for (const [cId, c] of Object.entries(constraints)) {
    const hasTarget = c.targets.some((t) => t.entityId === originalEntity.id);
    if (!hasTarget) {
      result[cId] = c;
      continue;
    }

    if (c.type === 'EQUAL_LENGTH' && originalEntity.type === 'LINE') {
      const otherTgt = c.targets.find((t) => t.entityId !== originalEntity.id);
      if (otherTgt && allEntities[otherTgt.entityId]) {
        equalLengthPartners.push({ id: otherTgt.entityId, subIndex: otherTgt.subIndex, constraint: c });
      }
      continue;
    }

    if (
      originalEntity.type === 'LINE' &&
      (c.type === 'MIDPOINT' || c.type === 'SYMMETRIC')
    ) {
      continue;
    }

    if (!isKept) {
      continue;
    }

    const isLineSingleLengthDim =
      originalEntity.type === 'LINE' &&
      (c.type === 'DISTANCE' || c.type === 'DISTANCE_X' || c.type === 'DISTANCE_Y') &&
      c.targets.length === 1;
    if (isLineSingleLengthDim) {
      if (keptEntities.length >= 2) {
        const origL = originalEntity as SketchLineEntity;
        const firstSub = keptEntities.find(
          (s) => s.type === 'LINE' && Math.hypot(s.start.x - origL.start.x, s.start.y - origL.start.y) < 1e-4
        );
        const lastSub = keptEntities.find(
          (s) => s.type === 'LINE' && Math.hypot(s.end.x - origL.end.x, s.end.y - origL.end.y) < 1e-4
        );
        if (firstSub && lastSub) {
          result[cId] = {
            ...c,
            targets: [
              { entityId: firstSub.id, subIndex: 0 },
              { entityId: lastSub.id, subIndex: 1 },
            ],
          };
        }
      }
      continue;
    }

    const isSingleLineHV =
      (c.type === 'HORIZONTAL' || c.type === 'VERTICAL') &&
      c.targets.length === 1 &&
      originalEntity.type === 'LINE';

    const isPureBodyTargetForOriginal = c.targets.every(
      (t) => t.entityId !== originalEntity.id || t.subIndex === undefined || t.subIndex === -1
    );

    const isBodyConstraint =
      isSingleLineHV ||
      c.type === 'PARALLEL' ||
      c.type === 'PERPENDICULAR' ||
      (isPureBodyTargetForOriginal && c.type !== 'HORIZONTAL' && c.type !== 'VERTICAL');

    if (isBodyConstraint) {
      const isSingleRadiusOrCenterConstraint =
        (originalEntity.type === 'CIRCLE' || originalEntity.type === 'ARC') &&
        (c.type === 'DISTANCE' ||
          c.type === 'DIAMETER' ||
          c.type === 'CONCENTRIC' ||
          c.type === 'EQUAL_RADIUS' ||
          c.type === 'FIXED');

      if (isSingleRadiusOrCenterConstraint) {
        result[cId] = {
          ...c,
          targets: c.targets.map((t) =>
            t.entityId === originalEntity.id ? { ...t, entityId: keptEntities[0].id } : t
          ),
        };
        continue;
      }

      if (c.type === 'TANGENT' || c.type === 'POINT_ON_CURVE') {
        const partnerTarget = c.targets.find((t) => t.entityId !== originalEntity.id);
        const partnerEnt = partnerTarget ? allEntities[partnerTarget.entityId] : undefined;

        if (c.type === 'TANGENT' && partnerEnt) {
          const originallyCoincident = Object.values(constraints).some(
            (cc) =>
              cc.type === 'COINCIDENT' &&
              cc.targets.some((t) => t.entityId === originalEntity.id) &&
              cc.targets.some((t) => t.entityId === partnerEnt.id)
          );
          if (originallyCoincident) {
            const touchingKept = keptEntities.find((sub) =>
              doesEntityTouchEntityEndpoint(sub, partnerEnt, 1e-3)
            );
            if (!touchingKept) {
              continue;
            }
            result[cId] = {
              ...c,
              targets: c.targets.map((t) =>
                t.entityId === originalEntity.id ? { ...t, entityId: touchingKept.id } : t
              ),
            };
            continue;
          }
        }

        const bestSub = partnerTarget
          ? findClosestKeptEntityForTarget(partnerTarget.entityId, keptEntities, allEntities)
          : keptEntities[0];

        result[cId] = {
          ...c,
          targets: c.targets.map((t) =>
            t.entityId === originalEntity.id ? { ...t, entityId: bestSub.id } : t
          ),
        };
        continue;
      }

      if (
        (c.type === 'PARALLEL' || c.type === 'PERPENDICULAR') &&
        c.targets.length >= 2
      ) {
        const partnerTarget = c.targets.find((t) => t.entityId !== originalEntity.id);
        const bestSub = partnerTarget
          ? findClosestKeptEntityForTarget(partnerTarget.entityId, keptEntities, allEntities)
          : keptEntities[0];
        result[cId] = {
          ...c,
          targets: c.targets.map((t) =>
            t.entityId === originalEntity.id ? { ...t, entityId: bestSub.id } : t
          ),
        };
        continue;
      }

      for (let i = 0; i < keptEntities.length; i++) {
        const sub = keptEntities[i];
        const newCId = i === 0 ? cId : generateId('c-trim-migrated');
        result[newCId] = {
          ...c,
          id: newCId,
          targets: c.targets.map((t) =>
            t.entityId === originalEntity.id ? { ...t, entityId: sub.id } : t
          ),
        };
      }
      continue;
    }

    const dist = (p1: Point2D, p2: Point2D) => Math.hypot(p1.x - p2.x, p1.y - p2.y);
    let remapped = false;
    for (const sub of keptEntities) {
      if (originalEntity.type === 'LINE' && sub.type === 'LINE') {
        const origL = originalEntity as SketchLineEntity;
        const subL = sub as SketchLineEntity;

        const updatedTargets = c.targets.map((t) => {
          if (t.entityId !== originalEntity.id) return t;
          if (t.subIndex === 0 && dist(origL.start, subL.start) < 1e-4) {
            remapped = true;
            return { ...t, entityId: sub.id, subIndex: 0 };
          }
          if (t.subIndex === 1 && dist(origL.end, subL.end) < 1e-4) {
            remapped = true;
            return { ...t, entityId: sub.id, subIndex: 1 };
          }
          return t;
        });

        if (remapped) {
          result[cId] = {
            ...c,
            targets: updatedTargets,
          };
          break;
        }
      } else if (originalEntity.type === 'ARC' && sub.type === 'ARC') {
        const origA = originalEntity as SketchArcEntity;
        const subA = sub as SketchArcEntity;
        const origSp = arcStartPoint(origA);
        const origEp = arcEndPoint(origA);
        const subSp = arcStartPoint(subA);
        const subEp = arcEndPoint(subA);

        const updatedTargets = c.targets.map((t) => {
          if (t.entityId !== originalEntity.id) return t;
          if (t.subIndex === 2) {
            remapped = true;
            return { ...t, entityId: keptEntities[0].id, subIndex: 2 };
          }
          if (t.subIndex === 0 && dist(origSp, subSp) < 1e-4) {
            remapped = true;
            return { ...t, entityId: sub.id, subIndex: 0 };
          }
          if (t.subIndex === 1 && dist(origEp, subEp) < 1e-4) {
            remapped = true;
            return { ...t, entityId: sub.id, subIndex: 1 };
          }
          return t;
        });

        if (remapped) {
          result[cId] = {
            ...c,
            targets: updatedTargets,
          };
          break;
        }
      } else if (originalEntity.type === 'CIRCLE' && sub.type === 'ARC') {
        const updatedTargets = c.targets.map((t) => {
          if (t.entityId !== originalEntity.id) return t;
          if (t.subIndex === 2 || t.subIndex === 0) {
            remapped = true;
            return { ...t, entityId: keptEntities[0].id, subIndex: 2 };
          }
          return t;
        });

        if (remapped) {
          result[cId] = {
            ...c,
            targets: updatedTargets,
          };
          break;
        }
      }
    }
  }

  if (equalLengthPartners.length >= 2) {
    const anchor = equalLengthPartners[0];
    for (let i = 1; i < equalLengthPartners.length; i++) {
      const other = equalLengthPartners[i];
      const newEqId = generateId('c-trim-eqlen');
      result[newEqId] = {
        id: newEqId,
        type: 'EQUAL_LENGTH',
        targets: [
          { entityId: anchor.id, subIndex: anchor.subIndex ?? -1 },
          { entityId: other.id, subIndex: other.subIndex ?? -1 },
        ],
        isDriving: anchor.constraint.isDriving,
      };
    }
  }

  if (originalEntity.type === 'LINE' && keptEntities.length >= 2) {
    const hasHV = Object.values(constraints).some(
      (c) =>
        (c.type === 'HORIZONTAL' || c.type === 'VERTICAL') &&
        c.targets.length === 1 &&
        c.targets[0].entityId === originalEntity.id
    );
    if (!hasHV) {
      for (let i = 1; i < keptEntities.length; i++) {
        const parId = generateId('c-trim-par');
        result[parId] = {
          id: parId,
          type: 'PARALLEL',
          targets: [
            { entityId: keptEntities[0].id, subIndex: -1 },
            { entityId: keptEntities[i].id, subIndex: -1 },
          ],
          isDriving: true,
        };
      }
    }
  }

  if (
    (originalEntity.type === 'CIRCLE' || originalEntity.type === 'ARC') &&
    keptEntities.length >= 2
  ) {
    const firstArc = keptEntities[0];
    for (let i = 1; i < keptEntities.length; i++) {
      const subArc = keptEntities[i];
      const concId = generateId('c-trim-conc');
      const eqRadId = generateId('c-trim-eqrad');
      result[concId] = {
        id: concId,
        type: 'CONCENTRIC',
        targets: [
          { entityId: firstArc.id, subIndex: -1 },
          { entityId: subArc.id, subIndex: -1 },
        ],
        isDriving: true,
      };
      result[eqRadId] = {
        id: eqRadId,
        type: 'EQUAL_RADIUS',
        targets: [
          { entityId: firstArc.id, subIndex: -1 },
          { entityId: subArc.id, subIndex: -1 },
        ],
        isDriving: true,
      };
    }
  }

  return result;
}

export function cleanupCompositeConstraintsAfterTrim(
  originalEntity: SketchEntity,
  keptEntities: SketchEntity[],
  preTrimConstraints: Record<string, SketchConstraint>,
  nextEntities: Record<string, SketchEntity>,
  nextConstraints: Record<string, SketchConstraint>
): Record<string, SketchConstraint> {
  if (originalEntity.type !== 'LINE') return nextConstraints;

  const origL = originalEntity as SketchLineEntity;
  const origLen = Math.hypot(origL.end.x - origL.start.x, origL.end.y - origL.start.y);
  const isModified =
    keptEntities.length !== 1 ||
    (keptEntities[0].type === 'LINE' &&
      Math.hypot(
        keptEntities[0].end.x - keptEntities[0].start.x,
        keptEntities[0].end.y - keptEntities[0].start.y
      ) < origLen - 1e-4);

  if (!isModified) return nextConstraints;

  const connectedConstructionIds = new Set<string>();
  const origPts = [origL.start, origL.end];

  for (const ent of Object.values(nextEntities)) {
    if (!ent.isConstruction) continue;
    if (ent.type === 'LINE') {
      const sharesCoinc = Object.values(preTrimConstraints).some(
        (c) =>
          c.type === 'COINCIDENT' &&
          c.targets.some((t) => t.entityId === ent.id) &&
          c.targets.some((t) => t.entityId === originalEntity.id)
      );
      const touchesEndpoint = origPts.some(
        (op) =>
          Math.hypot(ent.start.x - op.x, ent.start.y - op.y) < 1e-3 ||
          Math.hypot(ent.end.x - op.x, ent.end.y - op.y) < 1e-3
      );
      if (sharesCoinc || touchesEndpoint) {
        connectedConstructionIds.add(ent.id);
      }
    }
  }

  if (connectedConstructionIds.size > 0) {
    const centerPointIds = new Set<string>();
    for (const c of Object.values(preTrimConstraints)) {
      if (c.type === 'MIDPOINT' && c.targets.some((t) => connectedConstructionIds.has(t.entityId))) {
        for (const t of c.targets) {
          if (nextEntities[t.entityId]?.type === 'POINT') {
            centerPointIds.add(t.entityId);
          }
        }
      }
    }

    for (const c of Object.values(preTrimConstraints)) {
      if (c.type === 'MIDPOINT' && c.targets.some((t) => centerPointIds.has(t.entityId))) {
        for (const t of c.targets) {
          if (nextEntities[t.entityId]?.isConstruction && nextEntities[t.entityId]?.type === 'LINE') {
            connectedConstructionIds.add(t.entityId);
          }
        }
      }
    }
  }

  if (connectedConstructionIds.size === 0) return nextConstraints;

  const cleaned: Record<string, SketchConstraint> = { ...nextConstraints };
  for (const [cid, c] of Object.entries(cleaned)) {
    if (c.type === 'MIDPOINT' || c.type === 'SYMMETRIC') {
      if (c.targets.some((t) => connectedConstructionIds.has(t.entityId))) {
        delete cleaned[cid];
      }
    }
  }

  return cleaned;
}
