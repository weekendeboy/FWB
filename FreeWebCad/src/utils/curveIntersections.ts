/**
 * 2D 幾何精確求交運算函式庫 (curveIntersections)
 * File: FreeWebCad/src/utils/curveIntersections.ts
 *
 * 封裝線段、圓、圓弧、橢圓、橢圓弧與拋物線之幾何求交運算。
 */

import {
  Point2D,
  SketchArcEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
} from '../types/sketch';

export function isPointOnArc(pt: Point2D, arc: SketchArcEntity): boolean {
  let ang = Math.atan2(pt.y - arc.center.y, pt.x - arc.center.x);
  if (ang < 0) ang += Math.PI * 2;
  let normStart = arc.startAngle % (Math.PI * 2);
  if (normStart < 0) normStart += Math.PI * 2;
  let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
  if (sweep <= 0) sweep += Math.PI * 2;
  let diff = (ang - normStart) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  return diff <= sweep + 1e-4;
}

export function ellipseArcStartPoint(arc: SketchArcOfEllipseEntity): Point2D {
  const cosT = Math.cos(arc.rotation);
  const sinT = Math.sin(arc.rotation);
  const cosA = Math.cos(arc.startAngle);
  const sinA = Math.sin(arc.startAngle);
  return {
    x: arc.center.x + arc.majorRadius * cosA * cosT - arc.minorRadius * sinA * sinT,
    y: arc.center.y + arc.majorRadius * cosA * sinT + arc.minorRadius * sinA * cosT,
  };
}

export function ellipseArcEndPoint(arc: SketchArcOfEllipseEntity): Point2D {
  const cosT = Math.cos(arc.rotation);
  const sinT = Math.sin(arc.rotation);
  const cosA = Math.cos(arc.endAngle);
  const sinA = Math.sin(arc.endAngle);
  return {
    x: arc.center.x + arc.majorRadius * cosA * cosT - arc.minorRadius * sinA * sinT,
    y: arc.center.y + arc.majorRadius * cosA * sinT + arc.minorRadius * sinA * cosT,
  };
}

export function isPointOnEllipseArc(pt: Point2D, arc: SketchArcOfEllipseEntity): boolean {
  const cosT = Math.cos(arc.rotation);
  const sinT = Math.sin(arc.rotation);
  const rx = pt.x - arc.center.x;
  const ry = pt.y - arc.center.y;
  const lx = rx * cosT + ry * sinT;
  const ly = -rx * sinT + ry * cosT;

  let ang = Math.atan2(lx === 0 && ly === 0 ? 0 : ly / arc.minorRadius, lx / arc.majorRadius);
  if (ang < 0) ang += Math.PI * 2;

  let normStart = arc.startAngle % (Math.PI * 2);
  if (normStart < 0) normStart += Math.PI * 2;
  let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
  if (sweep <= 0) sweep += Math.PI * 2;
  let diff = (ang - normStart) % (Math.PI * 2);
  if (diff < 0) diff += Math.PI * 2;
  return diff <= sweep + 1e-4;
}

/**
 * 2D 兩線段求交 (Segment-Segment Intersection)
 */
export function intersectSegmentWithSegment(
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  p4: Point2D
): { point: Point2D; t: number; u: number } | null {
  const d1x = p2.x - p1.x;
  const d1y = p2.y - p1.y;
  const d2x = p4.x - p3.x;
  const d2y = p4.y - p3.y;

  const cross = d1x * d2y - d1y * d2x;
  if (Math.abs(cross) < 1e-10) {
    return null;
  }

  const t = ((p3.x - p1.x) * d2y - (p3.y - p1.y) * d2x) / cross;
  const u = ((p3.x - p1.x) * d1y - (p3.y - p1.y) * d1x) / cross;

  if (t >= -1e-6 && t <= 1 + 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) {
    const clampedT = Math.max(0, Math.min(1, t));
    const clampedU = Math.max(0, Math.min(1, u));
    return {
      point: {
        x: p1.x + clampedT * d1x,
        y: p1.y + clampedT * d1y,
      },
      t: clampedT,
      u: clampedU,
    };
  }

  return null;
}

/**
 * 線段與圓求交 (Segment-Circle Intersection)
 */
export function intersectSegmentWithCircle(
  p1: Point2D,
  p2: Point2D,
  center: Point2D,
  radius: number
): { point: Point2D; t: number; angle: number }[] {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  const fx = p1.x - center.x;
  const fy = p1.y - center.y;

  const a = dx * dx + dy * dy;
  if (a < 1e-12) return [];

  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - radius * radius;

  const discriminant = b * b - 4 * a * c;
  if (discriminant < -1e-6) {
    // 檢查線段端點或最近點是否精確切於圓周 (1e-4 mm 容差)
    const tClosest = Math.max(0, Math.min(1, -b / (2 * a)));
    const closestPt = { x: p1.x + tClosest * dx, y: p1.y + tClosest * dy };
    if (Math.abs(Math.hypot(closestPt.x - center.x, closestPt.y - center.y) - radius) <= 1e-4) {
      const ang = Math.atan2(closestPt.y - center.y, closestPt.x - center.x);
      return [{ point: closestPt, t: tClosest, angle: ang < 0 ? ang + Math.PI * 2 : ang }];
    }
    return [];
  }

  const results: { point: Point2D; t: number; angle: number }[] = [];
  const sqrtDisc = Math.sqrt(Math.max(0, discriminant));

  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);

  for (const t of [t1, t2]) {
    if (t >= -1e-4 && t <= 1 + 1e-4) {
      const clampedT = Math.max(0, Math.min(1, t));
      const pt = {
        x: p1.x + clampedT * dx,
        y: p1.y + clampedT * dy,
      };
      let angle = Math.atan2(pt.y - center.y, pt.x - center.x);
      if (angle < 0) angle += Math.PI * 2;
      results.push({ point: pt, t: clampedT, angle });
    }
  }

  return results;
}

/**
 * 線段與圓弧求交 (Segment-Arc Intersection)
 */
export function intersectSegmentWithArc(
  p1: Point2D,
  p2: Point2D,
  arc: SketchArcEntity
): { point: Point2D; t: number; angle: number }[] {
  const circleIntersections = intersectSegmentWithCircle(p1, p2, arc.center, arc.radius);
  let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
  if (sweep <= 0) sweep += Math.PI * 2;

  let normStart = arc.startAngle % (Math.PI * 2);
  if (normStart < 0) normStart += Math.PI * 2;

  return circleIntersections.filter((item) => {
    let diff = (item.angle - normStart) % (Math.PI * 2);
    if (diff < 0) diff += Math.PI * 2;
    return diff <= sweep + 1e-5;
  });
}

/**
 * 兩圓求交 (Circle-Circle Intersection)
 */
export function intersectCircleWithCircle(
  c1: Point2D,
  r1: number,
  c2: Point2D,
  r2: number
): Point2D[] {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  const EPS = 1e-4;

  if (d > r1 + r2 + EPS || d < Math.abs(r1 - r2) - EPS || d < 1e-10) {
    return [];
  }

  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, r1 * r1 - a * a));

  const x2 = c1.x + (a * dx) / d;
  const y2 = c1.y + (a * dy) / d;

  if (h < 1e-6) {
    return [{ x: x2, y: y2 }];
  }

  return [
    {
      x: x2 + (h * -dy) / d,
      y: y2 + (h * dx) / d,
    },
    {
      x: x2 - (h * -dy) / d,
      y: y2 - (h * dx) / d,
    },
  ];
}

/**
 * 線段與橢圓/部分橢圓求交 (Segment-Ellipse Intersection)
 */
export function intersectSegmentWithEllipse(
  p1: Point2D,
  p2: Point2D,
  ellipse: SketchEllipseEntity | SketchArcOfEllipseEntity
): { point: Point2D; t: number; angle: number }[] {
  const { center, majorRadius: a, minorRadius: b, rotation: rot } = ellipse;
  if (a < 1e-6 || b < 1e-6) return [];

  const cosT = Math.cos(rot);
  const sinT = Math.sin(rot);

  const p1RelX = p1.x - center.x;
  const p1RelY = p1.y - center.y;
  const p1LocalX = p1RelX * cosT + p1RelY * sinT;
  const p1LocalY = -p1RelX * sinT + p1RelY * cosT;

  const p2RelX = p2.x - center.x;
  const p2RelY = p2.y - center.y;
  const p2LocalX = p2RelX * cosT + p2RelY * sinT;
  const p2LocalY = -p2RelX * sinT + p2RelY * cosT;

  const dx = p2LocalX - p1LocalX;
  const dy = p2LocalY - p1LocalY;

  const A = (dx * dx) / (a * a) + (dy * dy) / (b * b);
  if (A < 1e-12) return [];

  const B = 2 * ((p1LocalX * dx) / (a * a) + (p1LocalY * dy) / (b * b));
  const C = (p1LocalX * p1LocalX) / (a * a) + (p1LocalY * p1LocalY) / (b * b) - 1;

  const disc = B * B - 4 * A * C;
  if (disc < -1e-8) return [];

  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  const tVals = [(-B - sqrtDisc) / (2 * A), (-B + sqrtDisc) / (2 * A)];

  const results: { point: Point2D; t: number; angle: number }[] = [];

  for (const t of tVals) {
    if (t >= -1e-5 && t <= 1 + 1e-5) {
      const clampedT = Math.max(0, Math.min(1, t));
      const ptLocalX = p1LocalX + clampedT * dx;
      const ptLocalY = p1LocalY + clampedT * dy;

      let angle = Math.atan2(ptLocalX === 0 && ptLocalY === 0 ? 0 : ptLocalY / b, ptLocalX / a);
      if (angle < 0) angle += Math.PI * 2;

      if (ellipse.type === 'ARC_OF_ELLIPSE') {
        let normStart = ellipse.startAngle % (Math.PI * 2);
        if (normStart < 0) normStart += Math.PI * 2;
        let sweep = (ellipse.endAngle - ellipse.startAngle) % (Math.PI * 2);
        if (sweep <= 0) sweep += Math.PI * 2;
        let diff = (angle - normStart) % (Math.PI * 2);
        if (diff < 0) diff += Math.PI * 2;
        if (diff > sweep + 1e-4) continue;
      }

      const ptGlobal: Point2D = {
        x: center.x + ptLocalX * cosT - ptLocalY * sinT,
        y: center.y + ptLocalX * sinT + ptLocalY * cosT,
      };

      if (!results.some((r) => Math.hypot(r.point.x - ptGlobal.x, r.point.y - ptGlobal.y) < 1e-4)) {
        results.push({ point: ptGlobal, t: clampedT, angle });
      }
    }
  }

  return results;
}

/**
 * 圓形與橢圓/部分橢圓求交 (Circle-Ellipse Intersection)
 */
export function intersectCircleWithEllipse(
  center: Point2D,
  radius: number,
  ellipse: SketchEllipseEntity | SketchArcOfEllipseEntity
): { point: Point2D; angle: number }[] {
  const { center: eCenter, majorRadius: a, minorRadius: b, rotation: rot } = ellipse;
  if (a < 1e-6 || b < 1e-6 || radius < 1e-6) return [];

  const cosT = Math.cos(rot);
  const sinT = Math.sin(rot);

  const cRelX = center.x - eCenter.x;
  const cRelY = center.y - eCenter.y;
  const cLocalX = cRelX * cosT + cRelY * sinT;
  const cLocalY = -cRelX * sinT + cRelY * cosT;

  const f = (phi: number) => {
    const ex = a * Math.cos(phi);
    const ey = b * Math.sin(phi);
    const dx = ex - cLocalX;
    const dy = ey - cLocalY;
    return dx * dx + dy * dy - radius * radius;
  };

  const steps = 64;
  const roots: number[] = [];
  let prevVal = f(0);

  for (let i = 0; i < steps; i++) {
    const phi0 = (i * 2 * Math.PI) / steps;
    const phi1 = ((i + 1) * 2 * Math.PI) / steps;
    const val1 = f(phi1);

    if (prevVal * val1 <= 0) {
      let low = phi0;
      let high = phi1;
      let fLow = prevVal;
      for (let iter = 0; iter < 20; iter++) {
        const mid = (low + high) / 2;
        const fMid = f(mid);
        if (Math.abs(fMid) < 1e-9) {
          low = mid;
          break;
        }
        if (fLow * fMid <= 0) {
          high = mid;
        } else {
          low = mid;
          fLow = fMid;
        }
      }
      roots.push((low + high) / 2);
    }
    prevVal = val1;
  }

  const results: { point: Point2D; angle: number }[] = [];
  for (const root of roots) {
    let angle = root % (2 * Math.PI);
    if (angle < 0) angle += 2 * Math.PI;

    if (ellipse.type === 'ARC_OF_ELLIPSE') {
      let normStart = ellipse.startAngle % (Math.PI * 2);
      if (normStart < 0) normStart += Math.PI * 2;
      let sweep = (ellipse.endAngle - ellipse.startAngle) % (Math.PI * 2);
      if (sweep <= 0) sweep += Math.PI * 2;
      let diff = (angle - normStart) % (Math.PI * 2);
      if (diff < 0) diff += Math.PI * 2;
      if (diff > sweep + 1e-4) continue;
    }

    const ex = a * Math.cos(angle);
    const ey = b * Math.sin(angle);
    const ptGlobal: Point2D = {
      x: eCenter.x + ex * cosT - ey * sinT,
      y: eCenter.y + ex * sinT + ey * cosT,
    };

    if (!results.some((r) => Math.hypot(r.point.x - ptGlobal.x, r.point.y - ptGlobal.y) < 1e-4)) {
      results.push({ point: ptGlobal, angle });
    }
  }

  return results;
}

/**
 * 圓弧與橢圓/部分橢圓求交 (Arc-Ellipse Intersection)
 */
export function intersectArcWithEllipse(
  arc: SketchArcEntity,
  ellipse: SketchEllipseEntity | SketchArcOfEllipseEntity
): { point: Point2D; angle: number }[] {
  const circleInter = intersectCircleWithEllipse(arc.center, arc.radius, ellipse);
  return circleInter.filter((item) => isPointOnArc(item.point, arc));
}

/**
 * 兩橢圓/部分橢圓求交 (Ellipse-Ellipse Intersection)
 */
export function intersectEllipseWithEllipse(
  e1: SketchEllipseEntity | SketchArcOfEllipseEntity,
  e2: SketchEllipseEntity | SketchArcOfEllipseEntity
): { point: Point2D; angle1: number; angle2: number }[] {
  const cos2 = Math.cos(e2.rotation);
  const sin2 = Math.sin(e2.rotation);

  const cos1 = Math.cos(e1.rotation);
  const sin1 = Math.sin(e1.rotation);

  const f = (phi1: number) => {
    const p1LocalX = e1.majorRadius * Math.cos(phi1);
    const p1LocalY = e1.minorRadius * Math.sin(phi1);
    const gx = e1.center.x + p1LocalX * cos1 - p1LocalY * sin1;
    const gy = e1.center.y + p1LocalX * sin1 + p1LocalY * cos1;

    const r2x = gx - e2.center.x;
    const r2y = gy - e2.center.y;
    const l2x = r2x * cos2 + r2y * sin2;
    const l2y = -r2x * sin2 + r2y * cos2;

    return (l2x * l2x) / (e2.majorRadius * e2.majorRadius) + (l2y * l2y) / (e2.minorRadius * e2.minorRadius) - 1;
  };

  const steps = 64;
  const roots1: number[] = [];
  let prevVal = f(0);

  for (let i = 0; i < steps; i++) {
    const phi0 = (i * 2 * Math.PI) / steps;
    const phi1 = ((i + 1) * 2 * Math.PI) / steps;
    const val1 = f(phi1);

    if (prevVal * val1 <= 0) {
      let low = phi0;
      let high = phi1;
      let fLow = prevVal;
      for (let iter = 0; iter < 20; iter++) {
        const mid = (low + high) / 2;
        const fMid = f(mid);
        if (Math.abs(fMid) < 1e-9) {
          low = mid;
          break;
        }
        if (fLow * fMid <= 0) {
          high = mid;
        } else {
          low = mid;
          fLow = fMid;
        }
      }
      roots1.push((low + high) / 2);
    }
    prevVal = val1;
  }

  const results: { point: Point2D; angle1: number; angle2: number }[] = [];
  for (const root of roots1) {
    let angle1 = root % (2 * Math.PI);
    if (angle1 < 0) angle1 += 2 * Math.PI;

    if (e1.type === 'ARC_OF_ELLIPSE') {
      let normStart1 = e1.startAngle % (Math.PI * 2);
      if (normStart1 < 0) normStart1 += Math.PI * 2;
      let sweep1 = (e1.endAngle - e1.startAngle) % (Math.PI * 2);
      if (sweep1 <= 0) sweep1 += Math.PI * 2;
      let diff1 = (angle1 - normStart1) % (Math.PI * 2);
      if (diff1 < 0) diff1 += Math.PI * 2;
      if (diff1 > sweep1 + 1e-4) continue;
    }

    const p1LocalX = e1.majorRadius * Math.cos(angle1);
    const p1LocalY = e1.minorRadius * Math.sin(angle1);
    const gx = e1.center.x + p1LocalX * cos1 - p1LocalY * sin1;
    const gy = e1.center.y + p1LocalX * sin1 + p1LocalY * cos1;

    const r2x = gx - e2.center.x;
    const r2y = gy - e2.center.y;
    const l2x = r2x * cos2 + r2y * sin2;
    const l2y = -r2x * sin2 + r2y * cos2;

    let angle2 = Math.atan2(l2x === 0 && l2y === 0 ? 0 : l2y / e2.minorRadius, l2x / e2.majorRadius);
    if (angle2 < 0) angle2 += Math.PI * 2;

    if (e2.type === 'ARC_OF_ELLIPSE') {
      let normStart2 = e2.startAngle % (Math.PI * 2);
      if (normStart2 < 0) normStart2 += Math.PI * 2;
      let sweep2 = (e2.endAngle - e2.startAngle) % (Math.PI * 2);
      if (sweep2 <= 0) sweep2 += Math.PI * 2;
      let diff2 = (angle2 - normStart2) % (Math.PI * 2);
      if (diff2 < 0) diff2 += Math.PI * 2;
      if (diff2 > sweep2 + 1e-4) continue;
    }

    const ptGlobal: Point2D = { x: gx, y: gy };
    if (!results.some((r) => Math.hypot(r.point.x - ptGlobal.x, r.point.y - ptGlobal.y) < 1e-4)) {
      results.push({ point: ptGlobal, angle1, angle2 });
    }
  }

  return results;
}

/**
 * 射線與線段求交
 */
export function intersectRayWithSegment(
  rayOrigin: Point2D,
  rayDir: Point2D,
  segStart: Point2D,
  segEnd: Point2D
): { point: Point2D; rayT: number; segU: number } | null {
  const dx = segEnd.x - segStart.x;
  const dy = segEnd.y - segStart.y;
  const cross = rayDir.x * dy - rayDir.y * dx;
  if (Math.abs(cross) < 1e-8) return null;

  const ox = segStart.x - rayOrigin.x;
  const oy = segStart.y - rayOrigin.y;

  const t = (ox * dy - oy * dx) / cross;
  const u = (ox * rayDir.y - oy * rayDir.x) / cross;

  if (t > 1e-4 && u >= -1e-5 && u <= 1 + 1e-5) {
    const clampedU = Math.max(0, Math.min(1, u));
    return {
      point: {
        x: segStart.x + clampedU * dx,
        y: segStart.y + clampedU * dy,
      },
      rayT: t,
      segU: clampedU,
    };
  }
  return null;
}

/**
 * 射線與圓求交
 */
export function intersectRayWithCircle(
  rayOrigin: Point2D,
  rayDir: Point2D,
  center: Point2D,
  radius: number
): { point: Point2D; rayT: number }[] {
  const fx = rayOrigin.x - center.x;
  const fy = rayOrigin.y - center.y;

  const a = rayDir.x * rayDir.x + rayDir.y * rayDir.y;
  const b = 2 * (fx * rayDir.x + fy * rayDir.y);
  const c = fx * fx + fy * fy - radius * radius;

  const disc = b * b - 4 * a * c;
  if (disc < 0) return [];

  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);

  const results: { point: Point2D; rayT: number }[] = [];
  for (const t of [t1, t2]) {
    if (t > 1e-4) {
      results.push({
        point: { x: rayOrigin.x + t * rayDir.x, y: rayOrigin.y + t * rayDir.y },
        rayT: t,
      });
    }
  }
  return results;
}
