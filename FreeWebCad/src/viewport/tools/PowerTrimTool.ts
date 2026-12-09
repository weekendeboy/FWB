/**
 * SolidWorks Power Trim 強力修剪互動與幾何求交運算引擎
 * File: FreeWebCad/src/viewport/tools/PowerTrimTool.ts
 */

import { Point2D, SketchEntity, SketchConstraint } from '../../types/sketch';
import { executePowerTrim } from './trim/executePowerTrim';
import { splitEntityByOtherEntities } from './trim/splitEntity';

export { executePowerTrim } from './trim/executePowerTrim';
import { trimToClosest } from './trim/trimToClosest';

// Re-export curve intersections math
export {
  isPointOnArc,
  ellipseArcStartPoint,
  ellipseArcEndPoint,
  isPointOnEllipseArc,
  intersectSegmentWithSegment,
  intersectSegmentWithCircle,
  intersectSegmentWithArc,
  intersectCircleWithCircle,
  intersectSegmentWithEllipse,
  intersectCircleWithEllipse,
  intersectArcWithEllipse,
  intersectEllipseWithEllipse,
} from '../../utils/curveIntersections';

// Re-export B-Spline math
export {
  createClampedKnotVector,
  getFlatKnotVector,
  evaluateBSpline,
  evaluateBSplineDerivative,
  insertKnotBoehm,
  splitBSplineAtParam,
  intersectSegmentWithBSpline,
  intersectCircleWithBSpline,
  intersectArcWithBSpline,
} from '../../utils/bsplineMath';

// Re-export split & trim operations
export {
  type SubSegment,
  pointDistanceToSegment,
  isPointOnArcCurve,
  expandSlotInSketchMap,
  flattenSlotsForIntersection,
  doEntitiesIntersect,
  splitEntityByOtherEntities,
  doesStrokeIntersectSubSegment,
  findClosestKeptEntityForTarget,
  migrateConstraintsOnTrim,
  cleanupCompositeConstraintsAfterTrim,
  removeRedundantPointOnCurveConstraints,
  injectNewCutEndpointConstraints,
  expandRelevantSlotsForStroke,
} from './trim/splitEntity';

// Re-export trim to closest
export {
  distPointToCurve,
  findNearestEntityForTrim,
  trimToClosest,
} from './trim/trimToClosest';

/**
 * SolidWorks PowerTrimTool 互動狀態控制器
 */
export class PowerTrimTool {
  private isMouseDown = false;
  private trail: Point2D[] = [];
  private hasTrimmedDuringDrag = false;

  public startStroke(pt: Point2D): void {
    this.isMouseDown = true;
    this.hasTrimmedDuringDrag = false;
    this.trail = [{ ...pt }];
  }

  public appendStroke(
    pt: Point2D,
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>
  ): {
    trimmed: boolean;
    newEntities: Record<string, SketchEntity>;
    newConstraints: Record<string, SketchConstraint>;
  } {
    if (!this.isMouseDown || this.trail.length === 0) {
      return { trimmed: false, newEntities: entities, newConstraints: constraints };
    }

    const prevPt = this.trail[this.trail.length - 1];
    const dist = Math.hypot(pt.x - prevPt.x, pt.y - prevPt.y);
    if (dist < 0.5) {
      return { trimmed: false, newEntities: entities, newConstraints: constraints };
    }

    this.trail.push({ ...pt });
    if (this.trail.length > 100) {
      this.trail.shift();
    }

    const res = executePowerTrim(prevPt, pt, entities, constraints);
    if (res.trimmedCount > 0) {
      this.hasTrimmedDuringDrag = true;
    }
    return {
      trimmed: res.trimmedCount > 0,
      newEntities: res.newEntities,
      newConstraints: res.newConstraints,
    };
  }

  public trimToClosest(
    clickPt: Point2D,
    entities: Record<string, SketchEntity>,
    constraints: Record<string, SketchConstraint>,
    targetEntityId?: string,
    tolerance?: number
  ) {
    return trimToClosest(clickPt, entities, constraints, targetEntityId, tolerance);
  }

  public didTrimDuringDrag(): boolean {
    return this.hasTrimmedDuringDrag;
  }

  public endStroke(): void {
    this.isMouseDown = false;
    this.trail = [];
    this.hasTrimmedDuringDrag = false;
  }

  public getTrail(): Point2D[] {
    return [...this.trail];
  }

  public isActive(): boolean {
    return this.isMouseDown;
  }

  public static splitEntityByOtherEntities = splitEntityByOtherEntities;
  public static executePowerTrim = executePowerTrim;
  public static trimToClosest = trimToClosest;
}
