/**
 * SolidWorks 風格草圖框選（Window 完全包含 / Crossing 接觸即選）求交判定
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchBoxSelection.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
} from '../../types/sketch';
import { sampleSketchEntityPolyline } from '../../utils/sketchGeometry';

/** 判斷 2D 點是否在矩形邊界內 (包含邊界) */
export function ptInRect(
  p: { x: number; y: number },
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  return p.x >= minX - 1e-4 && p.x <= maxX + 1e-4 && p.y >= minY - 1e-4 && p.y <= maxY + 1e-4;
}

/** 判斷兩線段是否相交 (CCW 跨立實驗) */
export function ccw(
  a: { x: number; y: number },
  b: { x: number; y: number },
  c: { x: number; y: number }
): boolean {
  return (c.y - a.y) * (b.x - a.x) > (b.y - a.y) * (c.x - a.x);
}

export function segmentsIntersect(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  p3: { x: number; y: number },
  p4: { x: number; y: number }
): boolean {
  return ccw(p1, p3, p4) !== ccw(p2, p3, p4) && ccw(p1, p2, p3) !== ccw(p1, p2, p4);
}

/** 判斷線段與軸對齊矩形是否相交 (含完全落入或穿透) */
export function lineIntersectsRect(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  minX: number,
  minY: number,
  maxX: number,
  maxY: number
): boolean {
  if (ptInRect(p1, minX, minY, maxX, maxY) || ptInRect(p2, minX, minY, maxX, maxY)) {
    return true;
  }
  const tl = { x: minX, y: minY };
  const tr = { x: maxX, y: minY };
  const br = { x: maxX, y: maxY };
  const bl = { x: minX, y: maxY };

  return (
    segmentsIntersect(p1, p2, tl, tr) ||
    segmentsIntersect(p1, p2, tr, br) ||
    segmentsIntersect(p1, p2, br, bl) ||
    segmentsIntersect(p1, p2, bl, tl)
  );
}

/** 判斷圖元是否落入 SolidWorks 框選範圍 (Window 完全包含 / Crossing 接觸即選) */
export function isEntityInBox(
  entity: SketchEntity,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
  isWindow: boolean,
  sketchToScreen: (pt: Point2D) => { x: number; y: number } | null
): boolean {
  if (entity.type === 'POINT') {
    const p = entity as SketchPointEntity;
    const s = sketchToScreen(p.position);
    if (!s) return false;
    return ptInRect(s, minX, minY, maxX, maxY);
  }

  if (entity.type === 'LINE') {
    const l = entity as SketchLineEntity;
    const p1 = sketchToScreen(l.start);
    const p2 = sketchToScreen(l.end);
    if (!p1 || !p2) return false;
    const p1In = ptInRect(p1, minX, minY, maxX, maxY);
    const p2In = ptInRect(p2, minX, minY, maxX, maxY);
    if (isWindow) {
      return p1In && p2In;
    } else {
      return p1In || p2In || lineIntersectsRect(p1, p2, minX, minY, maxX, maxY);
    }
  }

  if (entity.type === 'CIRCLE') {
    const c = entity as SketchCircleEntity;
    const cScr = sketchToScreen(c.center);
    if (!cScr) return false;
    const SAMPLES = 24;
    const scrPts: { x: number; y: number }[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const ang = (i * 2 * Math.PI) / SAMPLES;
      const pt = {
        x: c.center.x + c.radius * Math.cos(ang),
        y: c.center.y + c.radius * Math.sin(ang),
      };
      const scr = sketchToScreen(pt);
      if (scr) scrPts.push(scr);
    }
    if (scrPts.length < SAMPLES) return false;

    if (isWindow) {
      return scrPts.every(
        (p) => p.x >= minX - 1e-2 && p.x <= maxX + 1e-2 && p.y >= minY - 1e-2 && p.y <= maxY + 1e-2
      );
    } else {
      if (cScr.x >= minX && cScr.x <= maxX && cScr.y >= minY && cScr.y <= maxY) return true;
      return scrPts.some(
        (p) => p.x >= minX - 1e-2 && p.x <= maxX + 1e-2 && p.y >= minY - 1e-2 && p.y <= maxY + 1e-2
      );
    }
  }

  if (entity.type === 'ARC') {
    const a = entity as SketchArcEntity;
    const sweep = ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
    const steps = 16;
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= steps; i++) {
      const ang = a.startAngle + (effectiveSweep * i) / steps;
      const pt = {
        x: a.center.x + a.radius * Math.cos(ang),
        y: a.center.y + a.radius * Math.sin(ang),
      };
      const scr = sketchToScreen(pt);
      if (!scr) return false;
      pts.push(scr);
    }

    if (isWindow) {
      return pts.every((p) => ptInRect(p, minX, minY, maxX, maxY));
    } else {
      for (let i = 0; i < pts.length; i++) {
        if (ptInRect(pts[i], minX, minY, maxX, maxY)) return true;
        if (i > 0 && lineIntersectsRect(pts[i - 1], pts[i], minX, minY, maxX, maxY)) return true;
      }
      return false;
    }
  }

  if (entity.type === 'SLOT') {
    const s = entity as SketchSlotEntity;
    const dx = s.center2.x - s.center1.x;
    const dy = s.center2.y - s.center1.y;
    const ang = Math.atan2(dy, dx);
    const r = s.radius;

    const boundaryPts: Point2D[] = [
      { x: s.center1.x + r * Math.cos(ang + Math.PI / 2), y: s.center1.y + r * Math.sin(ang + Math.PI / 2) },
      { x: s.center2.x + r * Math.cos(ang + Math.PI / 2), y: s.center2.y + r * Math.sin(ang + Math.PI / 2) },
    ];
    for (let i = 1; i <= 8; i++) {
      const a = ang + Math.PI / 2 - (Math.PI * i) / 8;
      boundaryPts.push({ x: s.center2.x + r * Math.cos(a), y: s.center2.y + r * Math.sin(a) });
    }
    boundaryPts.push(
      { x: s.center2.x + r * Math.cos(ang - Math.PI / 2), y: s.center2.y + r * Math.sin(ang - Math.PI / 2) },
      { x: s.center1.x + r * Math.cos(ang - Math.PI / 2), y: s.center1.y + r * Math.sin(ang - Math.PI / 2) }
    );
    for (let i = 1; i <= 8; i++) {
      const a = ang - Math.PI / 2 - (Math.PI * i) / 8;
      boundaryPts.push({ x: s.center1.x + r * Math.cos(a), y: s.center1.y + r * Math.sin(a) });
    }

    const scrPts = boundaryPts
      .map((p) => sketchToScreen(p))
      .filter((p): p is { x: number; y: number } => p !== null);

    if (scrPts.length < boundaryPts.length) return false;

    if (isWindow) {
      return scrPts.every((p) => ptInRect(p, minX, minY, maxX, maxY));
    } else {
      for (let i = 0; i < scrPts.length; i++) {
        if (ptInRect(scrPts[i], minX, minY, maxX, maxY)) return true;
        const next = scrPts[(i + 1) % scrPts.length];
        if (lineIntersectsRect(scrPts[i], next, minX, minY, maxX, maxY)) return true;
      }
      return false;
    }
  }

  if (
    entity.type === 'ELLIPSE' ||
    entity.type === 'ARC_OF_ELLIPSE' ||
    entity.type === 'PARABOLA' ||
    entity.type === 'ARC_OF_PARABOLA' ||
    entity.type === 'HYPERBOLA' ||
    entity.type === 'ARC_OF_HYPERBOLA' ||
    entity.type === 'BSPLINE'
  ) {
    const sampleCount = entity.type === 'BSPLINE' ? 48 : 36;
    const pts = sampleSketchEntityPolyline(entity, sampleCount);
    if (pts.length === 0) return false;

    const mapped = pts.map((p) => sketchToScreen(p));
    if (isWindow) {
      if (mapped.some((p) => p === null)) return false;
      return mapped.every((p) => p !== null && ptInRect(p, minX, minY, maxX, maxY));
    } else {
      for (let i = 0; i < mapped.length; i++) {
        const cur = mapped[i];
        if (!cur) continue;
        if (ptInRect(cur, minX, minY, maxX, maxY)) return true;
        if (i + 1 < mapped.length) {
          const next = mapped[i + 1];
          if (next && lineIntersectsRect(cur, next, minX, minY, maxX, maxY)) {
            return true;
          }
        }
      }
      return false;
    }
  }

  return false;
}
