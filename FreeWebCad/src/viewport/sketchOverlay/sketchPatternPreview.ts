/**
 * SolidWorks 風格草圖陣列即時預覽虛線 (2D 雙軸矩陣與環狀陣列)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchPatternPreview.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  LinearPatternConfig,
  CircularPatternConfig,
} from '../../types/sketch';

/** 繪製草圖陣列即時預覽虛線 (2D 雙軸矩陣與環狀陣列) */
export function drawPatternPreview(
  ctx: CanvasRenderingContext2D,
  config: LinearPatternConfig | CircularPatternConfig,
  entities: Record<string, SketchEntity>,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
): void {
  const sources = config.sourceEntityIds
    .map((id) => entities[id])
    .filter((e): e is SketchEntity => Boolean(e));
  if (sources.length === 0) return;

  ctx.save();
  ctx.strokeStyle = '#eab308'; // SolidWorks 經典陣列預覽黃色 (yellow-500)
  ctx.lineWidth = 1.5;
  ctx.setLineDash([4, 4]);
  ctx.beginPath();

  if ('dirX' in config) {
    // 2D 雙軸矩陣線性陣列 (Rows × Columns)
    const count1 = Math.max(1, Math.floor(config.count || 1));
    const count2 = Math.max(1, Math.floor(config.count2 ?? 1));
    const spacing1 = config.spacing;
    const spacing2 = config.spacing2 ?? 20;

    let d1x = config.dirX;
    let d1y = config.dirY;
    const mag1 = Math.hypot(d1x, d1y);
    if (mag1 < 1e-6) {
      d1x = 1;
      d1y = 0;
    } else {
      d1x /= mag1;
      d1y /= mag1;
    }

    let d2x = config.dir2X ?? 0;
    let d2y = config.dir2Y ?? 1;
    const mag2 = Math.hypot(d2x, d2y);
    if (mag2 < 1e-6) {
      d2x = 0;
      d2y = 1;
    } else {
      d2x /= mag2;
      d2y /= mag2;
    }

    for (let r = 0; r < count2; r++) {
      for (let c = 0; c < count1; c++) {
        if (r === 0 && c === 0) continue;
        const offsetX = c * spacing1 * d1x + r * spacing2 * d2x;
        const offsetY = c * spacing1 * d1y + r * spacing2 * d2y;

        for (const ent of sources) {
          drawTransformedEntityPath(ctx, ent, offsetX, offsetY, 0, { x: 0, y: 0 }, sketchToScreen);
        }
      }
    }
  } else if ('totalAngle' in config) {
    // 環狀陣列 (Circular Pattern)
    const { center, count, totalAngle } = config;
    if (count >= 2) {
      const angleStepDeg = (config.equalSpacing ?? true) ? totalAngle / count : totalAngle;
      const angleStepRad = (angleStepDeg * Math.PI) / 180;

      for (let k = 1; k < count; k++) {
        const rot = k * angleStepRad;
        for (const ent of sources) {
          drawTransformedEntityPath(ctx, ent, 0, 0, rot, center, sketchToScreen);
        }
      }
    }
  }

  ctx.stroke();
  ctx.restore();
}

export function drawTransformedEntityPath(
  ctx: CanvasRenderingContext2D,
  ent: SketchEntity,
  offsetX: number,
  offsetY: number,
  rotRad: number,
  rotCenter: Point2D,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
): void {
  const transformPt = (p: Point2D): Point2D => {
    let x = p.x;
    let y = p.y;
    if (rotRad !== 0) {
      const cos = Math.cos(rotRad);
      const sin = Math.sin(rotRad);
      const dx = x - rotCenter.x;
      const dy = y - rotCenter.y;
      x = rotCenter.x + dx * cos - dy * sin;
      y = rotCenter.y + dx * sin + dy * cos;
    }
    return { x: x + offsetX, y: y + offsetY };
  };

  switch (ent.type) {
    case 'POINT': {
      const pt = ent as SketchPointEntity;
      const p = transformPt(pt.position);
      const scr = sketchToScreen(p);
      if (scr) {
        ctx.moveTo(scr.x + 3, scr.y);
        ctx.arc(scr.x, scr.y, 3, 0, Math.PI * 2);
      }
      break;
    }
    case 'LINE': {
      const l = ent as SketchLineEntity;
      const p1 = sketchToScreen(transformPt(l.start));
      const p2 = sketchToScreen(transformPt(l.end));
      if (p1 && p2) {
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
      }
      break;
    }
    case 'CIRCLE': {
      const c = ent as SketchCircleEntity;
      const center = transformPt(c.center);
      const cScr = sketchToScreen(center);
      if (cScr) {
        const SAMPLES = 36;
        for (let i = 0; i <= SAMPLES; i++) {
          const ang = (i * 2 * Math.PI) / SAMPLES;
          const pt = {
            x: center.x + c.radius * Math.cos(ang),
            y: center.y + c.radius * Math.sin(ang),
          };
          const scr = sketchToScreen(pt);
          if (scr) {
            if (i === 0) ctx.moveTo(scr.x, scr.y);
            else ctx.lineTo(scr.x, scr.y);
          }
        }
      }
      break;
    }
    case 'ARC': {
      const a = ent as SketchArcEntity;
      const center = transformPt(a.center);
      const sweep = ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const startAngle = a.startAngle + rotRad;
      const SAMPLES = 24;
      for (let i = 0; i <= SAMPLES; i++) {
        const ang = startAngle + (sweep * i) / SAMPLES;
        const pt = { x: center.x + a.radius * Math.cos(ang), y: center.y + a.radius * Math.sin(ang) };
        const scr = sketchToScreen(pt);
        if (scr) {
          if (i === 0) ctx.moveTo(scr.x, scr.y);
          else ctx.lineTo(scr.x, scr.y);
        }
      }
      break;
    }
    case 'SLOT': {
      const s = ent as SketchSlotEntity;
      const c1 = transformPt(s.center1);
      const c2 = transformPt(s.center2);
      const r = s.radius;
      const dx = c2.x - c1.x;
      const dy = c2.y - c1.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-4) {
        const ang = Math.atan2(dy, dx);
        const pA = { x: c1.x - r * Math.sin(ang), y: c1.y + r * Math.cos(ang) };
        const pB = { x: c2.x - r * Math.sin(ang), y: c2.y + r * Math.cos(ang) };
        const pC = { x: c2.x + r * Math.sin(ang), y: c2.y - r * Math.cos(ang) };
        const pD = { x: c1.x + r * Math.sin(ang), y: c1.y - r * Math.cos(ang) };

        const sA = sketchToScreen(pA);
        const sB = sketchToScreen(pB);
        const sC = sketchToScreen(pC);
        const sD = sketchToScreen(pD);
        if (sA && sB && sC && sD) {
          ctx.moveTo(sA.x, sA.y);
          ctx.lineTo(sB.x, sB.y);
          for (let i = 1; i <= 16; i++) {
            const a = ang - Math.PI / 2 + (Math.PI * i) / 16;
            const pt = sketchToScreen({ x: c2.x + r * Math.cos(a), y: c2.y + r * Math.sin(a) });
            if (pt) ctx.lineTo(pt.x, pt.y);
          }
          ctx.lineTo(sD.x, sD.y);
          for (let i = 1; i <= 16; i++) {
            const a = ang + Math.PI / 2 + (Math.PI * i) / 16;
            const pt = sketchToScreen({ x: c1.x + r * Math.cos(a), y: c1.y + r * Math.sin(a) });
            if (pt) ctx.lineTo(pt.x, pt.y);
          }
        }
      }
      break;
    }
  }
}
