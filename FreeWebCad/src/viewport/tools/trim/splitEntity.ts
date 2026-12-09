/**
 * 圖元分割、槽口展開與修剪約束遷移引擎 (splitEntity)
 * File: FreeWebCad/src/viewport/tools/trim/splitEntity.ts
 *
 * 封裝圖元與草圖其餘圖元精確求交切分、SLOT 就地展開、
 * 剪裁後約束遷移 (migrateConstraintsOnTrim) 與新生端點約束注入 (injectNewCutEndpointConstraints)。
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
} from '../../../types/sketch';
import { decomposeStraightSlot } from '../../generators/slotDecomposer';
import {
  isPointOnArc,
  intersectSegmentWithSegment,
  intersectSegmentWithCircle,
  intersectSegmentWithArc,
  intersectCircleWithCircle,
  intersectSegmentWithEllipse,
  intersectCircleWithEllipse,
  intersectArcWithEllipse,
  intersectEllipseWithEllipse,
} from '../../../utils/curveIntersections';
import {
  evaluateBSpline,
  splitBSplineAtParam,
  intersectSegmentWithBSpline,
  intersectCircleWithBSpline,
  intersectArcWithBSpline,
} from '../../../utils/bsplineMath';

import type { SubSegment } from './trimGeometryUtils';
import {
  generateId,
  pointDistanceToSegment,
  isPointOnArcCurve,
  doEntitiesIntersect,
  doesStrokeIntersectSubSegment,
} from './trimGeometryUtils';

export type { SubSegment };
export {
  generateId,
  pointDistanceToSegment,
  isPointOnArcCurve,
  doEntitiesIntersect,
  doesStrokeIntersectSubSegment,
};

import {
  expandSlotInSketchMap,
  flattenSlotsForIntersection,
  expandRelevantSlotsForStroke,
} from './slotFlattening';

export {
  expandSlotInSketchMap,
  flattenSlotsForIntersection,
  expandRelevantSlotsForStroke,
};

export function splitEntityByOtherEntities(
  target: SketchEntity,
  allEntities: Record<string, SketchEntity>
): SubSegment[] {
  if (target.isConstruction || target.type === 'POINT') {
    return [];
  }

  if (target.type === 'SLOT') {
    const dec = decomposeStraightSlot(target.center1, target.center2, target.radius, {
      isConstruction: target.isConstruction,
      autoInference: false,
    });
    const otherOnly: Record<string, SketchEntity> = {};
    for (const [id, ent] of Object.entries(allEntities)) {
      if (id !== target.id) otherOnly[id] = ent;
    }
    const slotBounds: (SketchLineEntity | SketchArcEntity)[] = [
      dec.topLine,
      dec.bottomLine,
      dec.leftArc,
      dec.rightArc,
    ];
    const allSegs: SubSegment[] = [];
    for (const bound of slotBounds) {
      const segs = splitEntityByOtherEntities(bound, {
        ...otherOnly,
        [dec.topLine.id]: dec.topLine,
        [dec.bottomLine.id]: dec.bottomLine,
        [dec.leftArc.id]: dec.leftArc,
        [dec.rightArc.id]: dec.rightArc,
      });
      allSegs.push(...segs.map((s) => ({ ...s, entityId: target.id })));
    }
    return allSegs;
  }

  const otherEntities = flattenSlotsForIntersection(allEntities).filter(
    (o) => o.id !== target.id
  );

  // 1. 直線圖元切割
  if (target.type === 'LINE') {
    const line = target as SketchLineEntity;
    const splitTs: number[] = [0, 1];

    for (const other of otherEntities) {
      if (other.type === 'LINE') {
        const inter = intersectSegmentWithSegment(line.start, line.end, other.start, other.end);
        if (inter && inter.t > 1e-4 && inter.t < 1 - 1e-4) {
          splitTs.push(inter.t);
        }
      } else if (other.type === 'CIRCLE') {
        const inters = intersectSegmentWithCircle(line.start, line.end, other.center, other.radius);
        for (const inter of inters) {
          if (inter.t > 1e-4 && inter.t < 1 - 1e-4) {
            splitTs.push(inter.t);
          }
        }
      } else if (other.type === 'ARC') {
        const inters = intersectSegmentWithArc(line.start, line.end, other);
        for (const inter of inters) {
          if (inter.t > 1e-4 && inter.t < 1 - 1e-4) {
            splitTs.push(inter.t);
          }
        }
      } else if (other.type === 'ELLIPSE' || other.type === 'ARC_OF_ELLIPSE') {
        const inters = intersectSegmentWithEllipse(line.start, line.end, other);
        for (const inter of inters) {
          if (inter.t > 1e-4 && inter.t < 1 - 1e-4) {
            splitTs.push(inter.t);
          }
        }
      } else if (other.type === 'BSPLINE') {
        const inters = intersectSegmentWithBSpline(line.start, line.end, other);
        for (const inter of inters) {
          if (inter.tSeg > 1e-4 && inter.tSeg < 1 - 1e-4) {
            splitTs.push(inter.tSeg);
          }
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

    const segments: SubSegment[] = [];
    for (let i = 0; i < uniqueTs.length - 1; i++) {
      const t0 = uniqueTs[i];
      const t1 = uniqueTs[i + 1];
      const pA: Point2D = {
        x: line.start.x + t0 * (line.end.x - line.start.x),
        y: line.start.y + t0 * (line.end.y - line.start.y),
      };
      const pB: Point2D = {
        x: line.start.x + t1 * (line.end.x - line.start.x),
        y: line.start.y + t1 * (line.end.y - line.start.y),
      };
      segments.push({
        entityId: line.id,
        type: 'LINE',
        entity: {
          id: generateId('line-sub'),
          type: 'LINE',
          start: pA,
          end: pB,
          isConstruction: false,
        },
      });
    }
    return segments;
  }

  // 2. 圓形圖元切割
  if (target.type === 'CIRCLE') {
    const circle = target as SketchCircleEntity;
    const splitAngles: number[] = [];

    for (const other of otherEntities) {
      if (other.type === 'LINE') {
        const inters = intersectSegmentWithCircle(other.start, other.end, circle.center, circle.radius);
        for (const inter of inters) {
          splitAngles.push(inter.angle);
        }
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
    for (const ang of splitAngles) {
      if (uniqueAngles.length === 0 || ang - uniqueAngles[uniqueAngles.length - 1] > 1e-4) {
        uniqueAngles.push(ang);
      }
    }

    if (uniqueAngles.length < 2) {
      return [];
    }

    const segments: SubSegment[] = [];
    const n = uniqueAngles.length;
    for (let i = 0; i < n; i++) {
      const a0 = uniqueAngles[i];
      const a1 = uniqueAngles[(i + 1) % n];
      segments.push({
        entityId: circle.id,
        type: 'ARC',
        entity: {
          id: generateId('arc-sub'),
          type: 'ARC',
          center: { ...circle.center },
          radius: circle.radius,
          startAngle: a0,
          endAngle: a1,
          isConstruction: false,
        },
      });
    }
    return segments;
  }

  // 3. 圓弧圖元切割
  if (target.type === 'ARC') {
    const arc = target as SketchArcEntity;
    let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;
    let normStart = arc.startAngle % (Math.PI * 2);
    if (normStart < 0) normStart += Math.PI * 2;

    const splitAngles: number[] = [0, sweep];

    for (const other of otherEntities) {
      if (other.type === 'LINE') {
        const inters = intersectSegmentWithArc(other.start, other.end, arc);
        for (const inter of inters) {
          let diff = (inter.angle - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) {
            splitAngles.push(diff);
          }
        }
      } else if (other.type === 'CIRCLE') {
        const pts = intersectCircleWithCircle(arc.center, arc.radius, other.center, other.radius);
        for (const pt of pts) {
          let ang = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x);
          if (ang < 0) ang += Math.PI * 2;
          let diff = (ang - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) {
            splitAngles.push(diff);
          }
        }
      } else if (other.type === 'ARC') {
        const pts = intersectCircleWithCircle(arc.center, arc.radius, other.center, other.radius);
        for (const pt of pts) {
          if (isPointOnArc(pt, other)) {
            let ang = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x);
            if (ang < 0) ang += Math.PI * 2;
            let diff = (ang - normStart) % (Math.PI * 2);
            if (diff < 0) diff += Math.PI * 2;
            if (diff > 1e-4 && diff < sweep - 1e-4) {
              splitAngles.push(diff);
            }
          }
        }
      } else if (other.type === 'ELLIPSE' || other.type === 'ARC_OF_ELLIPSE') {
        const inters = intersectArcWithEllipse(arc, other);
        for (const inter of inters) {
          let ang = Math.atan2(inter.point.y - arc.center.y, inter.point.x - arc.center.x);
          if (ang < 0) ang += Math.PI * 2;
          let diff = (ang - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) {
            splitAngles.push(diff);
          }
        }
      } else if (other.type === 'BSPLINE') {
        const inters = intersectArcWithBSpline(arc, other);
        for (const inter of inters) {
          let ang = Math.atan2(inter.point.y - arc.center.y, inter.point.x - arc.center.x);
          if (ang < 0) ang += Math.PI * 2;
          let diff = (ang - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) {
            splitAngles.push(diff);
          }
        }
      }
    }

    splitAngles.sort((a, b) => a - b);
    const uniqueDiffs: number[] = [];
    for (const d of splitAngles) {
      if (uniqueDiffs.length === 0 || d - uniqueDiffs[uniqueDiffs.length - 1] > 1e-4) {
        uniqueDiffs.push(d);
      }
    }

    const segments: SubSegment[] = [];
    for (let i = 0; i < uniqueDiffs.length - 1; i++) {
      const d0 = uniqueDiffs[i];
      const d1 = uniqueDiffs[i + 1];
      segments.push({
        entityId: arc.id,
        type: 'ARC',
        entity: {
          id: generateId('arc-sub'),
          type: 'ARC',
          center: { ...arc.center },
          radius: arc.radius,
          startAngle: normStart + d0,
          endAngle: normStart + d1,
          isConstruction: false,
        },
      });
    }
    return segments;
  }

  // 4. 橢圓圖元切割
  if (target.type === 'ELLIPSE') {
    const el = target as SketchEllipseEntity;
    const splitAngles: number[] = [];

    for (const other of otherEntities) {
      if (other.type === 'LINE') {
        const inters = intersectSegmentWithEllipse(other.start, other.end, el);
        for (const inter of inters) {
          splitAngles.push(inter.angle);
        }
      } else if (other.type === 'CIRCLE') {
        const inters = intersectCircleWithEllipse(other.center, other.radius, el);
        for (const inter of inters) {
          splitAngles.push(inter.angle);
        }
      } else if (other.type === 'ARC') {
        const inters = intersectArcWithEllipse(other, el);
        for (const inter of inters) {
          splitAngles.push(inter.angle);
        }
      } else if (other.type === 'ELLIPSE' || other.type === 'ARC_OF_ELLIPSE') {
        const inters = intersectEllipseWithEllipse(el, other);
        for (const inter of inters) {
          splitAngles.push(inter.angle1);
        }
      } else if (other.type === 'BSPLINE') {
        for (let s = 0; s < 32; s++) {
          const pA = evaluateBSpline(other, s / 32);
          const pB = evaluateBSpline(other, (s + 1) / 32);
          const inters = intersectSegmentWithEllipse(pA, pB, el);
          for (const inter of inters) {
            splitAngles.push(inter.angle);
          }
        }
      }
    }

    splitAngles.sort((a, b) => a - b);
    const uniqueAngles: number[] = [];
    for (const ang of splitAngles) {
      if (uniqueAngles.length === 0 || ang - uniqueAngles[uniqueAngles.length - 1] > 1e-4) {
        uniqueAngles.push(ang);
      }
    }
    if (
      uniqueAngles.length >= 2 &&
      Math.abs(uniqueAngles[0] - (uniqueAngles[uniqueAngles.length - 1] - 2 * Math.PI)) < 1e-4
    ) {
      uniqueAngles.pop();
    }

    if (uniqueAngles.length < 2) {
      return [];
    }

    const segments: SubSegment[] = [];
    const n = uniqueAngles.length;
    for (let i = 0; i < n; i++) {
      const a0 = uniqueAngles[i];
      let a1 = uniqueAngles[(i + 1) % n];
      if (a1 <= a0) a1 += 2 * Math.PI;
      segments.push({
        entityId: el.id,
        type: 'ARC_OF_ELLIPSE',
        entity: {
          id: generateId('el-arc-sub'),
          type: 'ARC_OF_ELLIPSE',
          center: { ...el.center },
          majorRadius: el.majorRadius,
          minorRadius: el.minorRadius,
          rotation: el.rotation,
          startAngle: a0,
          endAngle: a1,
          isConstruction: false,
        },
      });
    }
    return segments;
  }

  // 5. 橢圓弧圖元切割
  if (target.type === 'ARC_OF_ELLIPSE') {
    const elArc = target as SketchArcOfEllipseEntity;
    let sweep = (elArc.endAngle - elArc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;
    let normStart = elArc.startAngle % (Math.PI * 2);
    if (normStart < 0) normStart += Math.PI * 2;

    const splitAngles: number[] = [0, sweep];

    for (const other of otherEntities) {
      if (other.type === 'LINE') {
        const inters = intersectSegmentWithEllipse(other.start, other.end, elArc);
        for (const inter of inters) {
          let diff = (inter.angle - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) {
            splitAngles.push(diff);
          }
        }
      } else if (other.type === 'CIRCLE') {
        const inters = intersectCircleWithEllipse(other.center, other.radius, elArc);
        for (const inter of inters) {
          let diff = (inter.angle - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) {
            splitAngles.push(diff);
          }
        }
      } else if (other.type === 'ARC') {
        const inters = intersectArcWithEllipse(other, elArc);
        for (const inter of inters) {
          let diff = (inter.angle - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) {
            splitAngles.push(diff);
          }
        }
      } else if (other.type === 'ELLIPSE' || other.type === 'ARC_OF_ELLIPSE') {
        const inters = intersectEllipseWithEllipse(elArc, other);
        for (const inter of inters) {
          let diff = (inter.angle1 - normStart) % (Math.PI * 2);
          if (diff < 0) diff += Math.PI * 2;
          if (diff > 1e-4 && diff < sweep - 1e-4) {
            splitAngles.push(diff);
          }
        }
      }
    }

    splitAngles.sort((a, b) => a - b);
    const uniqueDiffs: number[] = [];
    for (const d of splitAngles) {
      if (uniqueDiffs.length === 0 || d - uniqueDiffs[uniqueDiffs.length - 1] > 1e-4) {
        uniqueDiffs.push(d);
      }
    }

    const segments: SubSegment[] = [];
    for (let i = 0; i < uniqueDiffs.length - 1; i++) {
      const d0 = uniqueDiffs[i];
      const d1 = uniqueDiffs[i + 1];
      segments.push({
        entityId: elArc.id,
        type: 'ARC_OF_ELLIPSE',
        entity: {
          id: generateId('el-arc-sub'),
          type: 'ARC_OF_ELLIPSE',
          center: { ...elArc.center },
          majorRadius: elArc.majorRadius,
          minorRadius: elArc.minorRadius,
          rotation: elArc.rotation,
          startAngle: normStart + d0,
          endAngle: normStart + d1,
          isConstruction: false,
        },
      });
    }
    return segments;
  }

  // 6. B-Spline 圖元切割
  if (target.type === 'BSPLINE') {
    const bsp = target as SketchBSplineEntity;
    const splitParams: number[] = [];

    for (const other of otherEntities) {
      if (other.type === 'LINE') {
        const inters = intersectSegmentWithBSpline(other.start, other.end, bsp);
        for (const inter of inters) {
          if (inter.tBSpline > 1e-3 && inter.tBSpline < 1 - 1e-3) {
            splitParams.push(inter.tBSpline);
          }
        }
      } else if (other.type === 'CIRCLE') {
        const inters = intersectCircleWithBSpline(other.center, other.radius, bsp);
        for (const inter of inters) {
          if (inter.tBSpline > 1e-3 && inter.tBSpline < 1 - 1e-3) {
            splitParams.push(inter.tBSpline);
          }
        }
      } else if (other.type === 'ARC') {
        const inters = intersectArcWithBSpline(other, bsp);
        for (const inter of inters) {
          if (inter.tBSpline > 1e-3 && inter.tBSpline < 1 - 1e-3) {
            splitParams.push(inter.tBSpline);
          }
        }
      }
    }

    splitParams.sort((a, b) => a - b);
    const uniqueParams: number[] = [];
    for (const p of splitParams) {
      if (uniqueParams.length === 0 || p - uniqueParams[uniqueParams.length - 1] > 1e-3) {
        uniqueParams.push(p);
      }
    }

    if (uniqueParams.length === 0) {
      return [];
    }

    const segments: SubSegment[] = [];
    let curBsp: SketchBSplineEntity = bsp;
    let tStart = 0;

    for (let i = 0; i < uniqueParams.length; i++) {
      const cutAbs = uniqueParams[i];
      const relParam = (cutAbs - tStart) / (1 - tStart);
      if (relParam > 1e-3 && relParam < 1 - 1e-3) {
        const [left, right] = splitBSplineAtParam(curBsp, relParam);
        segments.push({
          entityId: bsp.id,
          type: 'BSPLINE',
          entity: left,
        });
        curBsp = right;
        tStart = cutAbs;
      }
    }

    segments.push({
      entityId: bsp.id,
      type: 'BSPLINE',
      entity: curBsp,
    });

    return segments;
  }

  return [];
}

/**
 * 判定滑鼠筆觸線段 (P1, P2) 是否與某個子圖元相交
 */
import {
  findClosestKeptEntityForTarget,
  getEntityEndpoints,
  doesEntityTouchEntityEndpoint,
  migrateConstraintsOnTrim,
  cleanupCompositeConstraintsAfterTrim,
  removeRedundantPointOnCurveConstraints,
  injectNewCutEndpointConstraints,
} from './trimConstraintMigration';

export {
  findClosestKeptEntityForTarget,
  getEntityEndpoints,
  doesEntityTouchEntityEndpoint,
  migrateConstraintsOnTrim,
  cleanupCompositeConstraintsAfterTrim,
  removeRedundantPointOnCurveConstraints,
  injectNewCutEndpointConstraints,
};



