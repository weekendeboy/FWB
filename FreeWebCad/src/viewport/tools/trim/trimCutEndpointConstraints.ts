/**
 * 草圖修剪約束智慧遷移與補齊模組
 * File: FreeWebCad/src/viewport/tools/trim/trimConstraintMigration.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  SketchConstraint,
} from '../../../types/sketch';
import {
  arcStartPoint,
  arcEndPoint,
} from '../../../utils/sketchGeometry';
import {
  ellipseArcStartPoint,
  ellipseArcEndPoint,
} from '../../../utils/curveIntersections';
import {
  pointDistanceToSegment,
  isPointOnArcCurve,
  generateId,
} from './trimGeometryUtils';

/**
 * 輔助函式：計算某目標實體與保留子段群中最接近的一段
 */

export function findClosestKeptEntityForTarget(
  targetId: string,
  keptEntities: SketchEntity[],
  allEntities: Record<string, SketchEntity>
): SketchEntity {
  const partner = allEntities[targetId];
  if (!partner || keptEntities.length <= 1) return keptEntities[0];

  const dist = (p1: Point2D, p2: Point2D) => Math.hypot(p1.x - p2.x, p1.y - p2.y);

  if (partner.type === 'LINE') {
    const l = partner as SketchLineEntity;
    const midPartner = { x: (l.start.x + l.end.x) / 2, y: (l.start.y + l.end.y) / 2 };
    let bestDist = Infinity;
    let bestSub = keptEntities[0];
    for (const sub of keptEntities) {
      if (sub.type === 'ARC') {
        const a = sub as SketchArcEntity;
        const sp = arcStartPoint(a);
        const ep = arcEndPoint(a);
        const midA = {
          x: a.center.x + a.radius * Math.cos((a.startAngle + a.endAngle) / 2),
          y: a.center.y + a.radius * Math.sin((a.startAngle + a.endAngle) / 2),
        };
        const d = Math.min(
          dist(midPartner, midA),
          dist(l.start, sp),
          dist(l.start, ep),
          dist(l.end, ep)
        );
        if (d < bestDist) {
          bestDist = d;
          bestSub = sub;
        }
      } else if (sub.type === 'LINE') {
        const subL = sub as SketchLineEntity;
        const midSub = { x: (subL.start.x + subL.end.x) / 2, y: (subL.start.y + subL.end.y) / 2 };
        const d = dist(midPartner, midSub);
        if (d < bestDist) {
          bestDist = d;
          bestSub = sub;
        }
      }
    }
    return bestSub;
  }

  if (partner.type === 'ARC' || partner.type === 'CIRCLE') {
    const c = (partner as SketchArcEntity | SketchCircleEntity).center;
    const spP = partner.type === 'ARC' ? arcStartPoint(partner as SketchArcEntity) : null;
    const epP = partner.type === 'ARC' ? arcEndPoint(partner as SketchArcEntity) : null;
    let bestDist = Infinity;
    let bestSub = keptEntities[0];
    for (const sub of keptEntities) {
      if (sub.type === 'LINE') {
        const subL = sub as SketchLineEntity;
        const dPts = [pointDistanceToSegment(c, subL.start, subL.end).dist];
        if (spP) dPts.push(dist(subL.start, spP), dist(subL.end, spP));
        if (epP) dPts.push(dist(subL.start, epP), dist(subL.end, epP));
        const d = Math.min(...dPts);
        if (d < bestDist) {
          bestDist = d;
          bestSub = sub;
        }
      } else if (sub.type === 'ARC') {
        const a = sub as SketchArcEntity;
        const midA = {
          x: a.center.x + a.radius * Math.cos((a.startAngle + a.endAngle) / 2),
          y: a.center.y + a.radius * Math.sin((a.startAngle + a.endAngle) / 2),
        };
        const d = dist(c, midA);
        if (d < bestDist) {
          bestDist = d;
          bestSub = sub;
        }
      }
    }
    return bestSub;
  }

  return keptEntities[0];
}

export function getEntityEndpoints(ent: SketchEntity): Point2D[] {
  if (ent.type === 'POINT') return [ent.position];
  if (ent.type === 'LINE') return [ent.start, ent.end];
  if (ent.type === 'ARC') return [arcStartPoint(ent), arcEndPoint(ent)];
  if (ent.type === 'ARC_OF_ELLIPSE') return [ellipseArcStartPoint(ent), ellipseArcEndPoint(ent)];
  if (ent.type === 'BSPLINE') return ent.poles.length > 0 ? [ent.poles[0], ent.poles[ent.poles.length - 1]] : [];
  return [];
}

export function doesEntityTouchEntityEndpoint(a: SketchEntity, b: SketchEntity, tol = 1e-3): boolean {
  const ptsA = getEntityEndpoints(a);
  const ptsB = getEntityEndpoints(b);
  for (const pa of ptsA) {
    for (const pb of ptsB) {
      if (Math.hypot(pa.x - pb.x, pa.y - pb.y) < tol) return true;
    }
  }
  return false;
}

/**
 * 輔助函式：當圖元被修剪時，智慧遷移約束並清理中心矩形/正多邊形複合冗餘約束 (P2-05)
 */

export function removeRedundantPointOnCurveConstraints(
  constraints: Record<string, SketchConstraint>,
  entityIdsGroup1: string[],
  entityId2: string
): void {
  const group1 = new Set(entityIdsGroup1.filter(Boolean));
  for (const [cid, c] of Object.entries(constraints)) {
    if (c.type === 'POINT_ON_CURVE') {
      const hasFrom1 = c.targets.some((t) => group1.has(t.entityId));
      const hasFrom2 = c.targets.some((t) => t.entityId === entityId2);
      if (hasFrom1 && hasFrom2) {
        delete constraints[cid];
      }
    }
  }
}

export function injectNewCutEndpointConstraints(
  keptEntities: SketchEntity[],
  originalEntity: SketchEntity,
  allEntities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>
): Record<string, SketchConstraint> {
  const result: Record<string, SketchConstraint> = { ...constraints };
  const dist = (p1: Point2D, p2: Point2D) => Math.hypot(p1.x - p2.x, p1.y - p2.y);
  const keptGroupIds = [keptEntities.map((k) => k.id), originalEntity.id].flat();

  for (const kept of keptEntities) {
    if (
      kept.type !== 'LINE' &&
      kept.type !== 'ARC' &&
      kept.type !== 'ARC_OF_ELLIPSE' &&
      kept.type !== 'BSPLINE'
    )
      continue;

    const endpoints: { pt: Point2D; subIndex: number; isNew: boolean }[] = [];

    if (kept.type === 'LINE') {
      const line = kept as SketchLineEntity;
      const origLine = originalEntity.type === 'LINE' ? (originalEntity as SketchLineEntity) : null;
      endpoints.push({
        pt: line.start,
        subIndex: 0,
        isNew: !origLine || dist(line.start, origLine.start) > 1e-4,
      });
      endpoints.push({
        pt: line.end,
        subIndex: 1,
        isNew: !origLine || dist(line.end, origLine.end) > 1e-4,
      });
    } else if (kept.type === 'ARC') {
      const arc = kept as SketchArcEntity;
      const sp = arcStartPoint(arc);
      const ep = arcEndPoint(arc);
      const origArc = originalEntity.type === 'ARC' ? (originalEntity as SketchArcEntity) : null;
      const origSp = origArc ? arcStartPoint(origArc) : null;
      const origEp = origArc ? arcEndPoint(origArc) : null;
      endpoints.push({
        pt: sp,
        subIndex: 0,
        isNew: !origSp || dist(sp, origSp) > 1e-4,
      });
      endpoints.push({
        pt: ep,
        subIndex: 1,
        isNew: !origEp || dist(ep, origEp) > 1e-4,
      });
    } else if (kept.type === 'ARC_OF_ELLIPSE') {
      const el = kept as SketchArcOfEllipseEntity;
      const sp = ellipseArcStartPoint(el);
      const ep = ellipseArcEndPoint(el);
      const origEl = originalEntity.type === 'ARC_OF_ELLIPSE' ? (originalEntity as SketchArcOfEllipseEntity) : null;
      const origSp = origEl ? ellipseArcStartPoint(origEl) : null;
      const origEp = origEl ? ellipseArcEndPoint(origEl) : null;
      endpoints.push({
        pt: sp,
        subIndex: 0,
        isNew: !origSp || dist(sp, origSp) > 1e-4,
      });
      endpoints.push({
        pt: ep,
        subIndex: 1,
        isNew: !origEp || dist(ep, origEp) > 1e-4,
      });
    } else if (kept.type === 'BSPLINE') {
      const bs = kept as SketchBSplineEntity;
      if (bs.poles.length > 0) {
        endpoints.push({ pt: bs.poles[0], subIndex: 0, isNew: true });
        endpoints.push({ pt: bs.poles[bs.poles.length - 1], subIndex: 1, isNew: true });
      }
    }

    for (const ep of endpoints) {
      if (!ep.isNew) continue;

      let matched = false;

      // 1. 優先檢測 COINCIDENT：是否與其他實體端點重合
      for (const other of Object.values(allEntities)) {
        if (other.isConstruction || other.id === kept.id) continue;

        if (other.type === 'POINT') {
          const ptOther = other;
          if (dist(ep.pt, ptOther.position) < 1e-4) {
            removeRedundantPointOnCurveConstraints(result, keptGroupIds, other.id);
            const exists = Object.values(result).some(
              (c) =>
                c.type === 'COINCIDENT' &&
                c.targets.some((tTgt) => tTgt.entityId === kept.id && tTgt.subIndex === ep.subIndex) &&
                c.targets.some((tTgt) => tTgt.entityId === other.id)
            );
            if (!exists) {
              const id = generateId('c-trim-coinc');
              result[id] = {
                id,
                type: 'COINCIDENT',
                targets: [
                  { entityId: kept.id, subIndex: ep.subIndex },
                  { entityId: other.id, subIndex: 0 },
                ],
                isDriving: true,
              };
            }
            matched = true;
            break;
          }
        } else if (other.type === 'LINE') {
          const oLine = other as SketchLineEntity;
          const dStart = dist(ep.pt, oLine.start);
          const dEnd = dist(ep.pt, oLine.end);
          if (dStart < 1e-4 || dEnd < 1e-4) {
            const otherSub = dStart < 1e-4 ? 0 : 1;
            removeRedundantPointOnCurveConstraints(result, keptGroupIds, other.id);
            const exists = Object.values(result).some(
              (c) =>
                c.type === 'COINCIDENT' &&
                c.targets.some((tTgt) => tTgt.entityId === kept.id && tTgt.subIndex === ep.subIndex) &&
                c.targets.some((tTgt) => tTgt.entityId === other.id && tTgt.subIndex === otherSub)
            );
            if (!exists) {
              const id = generateId('c-trim-coinc');
              result[id] = {
                id,
                type: 'COINCIDENT',
                targets: [
                  { entityId: kept.id, subIndex: ep.subIndex },
                  { entityId: other.id, subIndex: otherSub },
                ],
                isDriving: true,
              };
            }
            matched = true;
            break;
          }
        } else if (other.type === 'ARC') {
          const oArc = other as SketchArcEntity;
          const dStart = dist(ep.pt, arcStartPoint(oArc));
          const dEnd = dist(ep.pt, arcEndPoint(oArc));
          if (dStart < 1e-4 || dEnd < 1e-4) {
            const otherSub = dStart < 1e-4 ? 0 : 1;
            removeRedundantPointOnCurveConstraints(result, keptGroupIds, other.id);
            const exists = Object.values(result).some(
              (c) =>
                c.type === 'COINCIDENT' &&
                c.targets.some((tTgt) => tTgt.entityId === kept.id && tTgt.subIndex === ep.subIndex) &&
                c.targets.some((tTgt) => tTgt.entityId === other.id && tTgt.subIndex === otherSub)
            );
            if (!exists) {
              const id = generateId('c-trim-coinc');
              result[id] = {
                id,
                type: 'COINCIDENT',
                targets: [
                  { entityId: kept.id, subIndex: ep.subIndex },
                  { entityId: other.id, subIndex: otherSub },
                ],
                isDriving: true,
              };
            }
            matched = true;
            break;
          }
        }
      }

      if (matched) continue;

      // 2. 若無端點重合，檢測 POINT_ON_CURVE：是否切在其他曲線內部
      for (const other of Object.values(allEntities)) {
        if (other.isConstruction || other.id === kept.id) continue;

        if (other.type === 'LINE') {
          const oLine = other as SketchLineEntity;
          const { dist: dSeg, t } = pointDistanceToSegment(ep.pt, oLine.start, oLine.end);
          if (dSeg < 1e-4 && t > 1e-4 && t < 1 - 1e-4) {
            const exists = Object.values(result).some(
              (c) =>
                c.type === 'POINT_ON_CURVE' &&
                c.targets.some((tTgt) => tTgt.entityId === kept.id && tTgt.subIndex === ep.subIndex) &&
                c.targets.some((tTgt) => tTgt.entityId === oLine.id)
            );
            if (!exists) {
              const id = generateId('c-trim-poc');
              result[id] = {
                id,
                type: 'POINT_ON_CURVE',
                targets: [
                  { entityId: kept.id, subIndex: ep.subIndex },
                  { entityId: oLine.id, subIndex: -1 },
                ],
                isDriving: true,
              };
            }
            matched = true;
            break;
          }
        } else if (other.type === 'ARC') {
          const oArc = other as SketchArcEntity;
          if (isPointOnArcCurve(ep.pt, oArc, 1e-4)) {
            const dStart = dist(ep.pt, arcStartPoint(oArc));
            const dEnd = dist(ep.pt, arcEndPoint(oArc));
            if (dStart > 1e-4 && dEnd > 1e-4) {
              const exists = Object.values(result).some(
                (c) =>
                  c.type === 'POINT_ON_CURVE' &&
                  c.targets.some((tTgt) => tTgt.entityId === kept.id && tTgt.subIndex === ep.subIndex) &&
                  c.targets.some((tTgt) => tTgt.entityId === oArc.id)
              );
              if (!exists) {
                const id = generateId('c-trim-poc');
                result[id] = {
                  id,
                  type: 'POINT_ON_CURVE',
                  targets: [
                    { entityId: kept.id, subIndex: ep.subIndex },
                    { entityId: oArc.id, subIndex: -1 },
                  ],
                  isDriving: true,
                };
              }
              matched = true;
              break;
            }
          }
        } else if (other.type === 'CIRCLE') {
          const oCirc = other as SketchCircleEntity;
          const dCirc = Math.abs(dist(ep.pt, oCirc.center) - oCirc.radius);
          if (dCirc < 1e-4) {
            const exists = Object.values(result).some(
              (c) =>
                c.type === 'POINT_ON_CURVE' &&
                c.targets.some((tTgt) => tTgt.entityId === kept.id && tTgt.subIndex === ep.subIndex) &&
                c.targets.some((tTgt) => tTgt.entityId === oCirc.id)
            );
            if (!exists) {
              const id = generateId('c-trim-poc');
              result[id] = {
                id,
                type: 'POINT_ON_CURVE',
                targets: [
                  { entityId: kept.id, subIndex: ep.subIndex },
                  { entityId: oCirc.id, subIndex: -1 },
                ],
                isDriving: true,
              };
            }
            matched = true;
            break;
          }
        }
      }
    }
  }

  return result;
}

