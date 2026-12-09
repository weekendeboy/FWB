/**
 * SolidWorks 智慧型尺寸 (Smart Dimension) 基本繪圖圖元與幾何引線
 * File: FreeWebCad/src/viewport/dimension/dimensionGraphicPrimitives.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../types/sketch';
import {
  DimensionTargetRef,
  DimensionBadgeRect,
  DimensionHitItem,
  resolveTargetCoords,
  calculateLineIntersection,
  formatDimensionBadge,
} from './dimensionMath';

export interface DimensionTextBadge {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 繪製尺寸箭頭指示 */
export function drawArrow(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number
) {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return;

  const ux = dx / len;
  const uy = dy / len;
  const arrowLength = 7;
  const arrowWidth = 2.5;

  const px = toX - ux * arrowLength;
  const py = toY - uy * arrowLength;

  ctx.beginPath();
  ctx.moveTo(toX, toY);
  ctx.lineTo(px - uy * arrowWidth, py + ux * arrowWidth);
  ctx.lineTo(px + uy * arrowWidth, py - ux * arrowWidth);
  ctx.closePath();
  ctx.fill();
}

/** 繪製尺寸文字標籤 (底色氣泡框) */
export function drawDimensionText(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  text: string,
  options?: { isSelected?: boolean; isDriving?: boolean }
): DimensionTextBadge {
  ctx.save();
  ctx.font = 'bold 11px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const metrics = ctx.measureText(text);
  const paddingX = 4;
  const w = metrics.width + paddingX * 2;
  const h = 16;
  const x = cx - w / 2;
  const y = cy - h / 2;

  // 標籤背景底色
  if (options?.isSelected) {
    ctx.fillStyle = '#1e3a8a'; // blue-900
    ctx.strokeStyle = '#60a5fa'; // blue-400
  } else {
    ctx.fillStyle = '#0f172a'; // slate-900
    ctx.strokeStyle = options?.isDriving === false ? '#94a3b8' : '#38bdf8'; // slate-400 : sky-400
  }
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 3);
  ctx.fill();
  ctx.stroke();

  // 文字本體
  ctx.fillStyle = options?.isDriving === false ? '#cbd5e1' : '#ffffff';
  ctx.fillText(text, cx, cy);

  ctx.restore();
  return { x, y, width: w, height: h };
}

/** 繪製選取/懸浮對象高亮線或點 */
export function drawTargetHighlight(
  ctx: CanvasRenderingContext2D,
  target: DimensionTargetRef,
  entities: Record<string, SketchEntity>,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  isSelected = false
) {
  const ent = entities[target.entityId];
  if (!ent) return;

  ctx.save();
  ctx.strokeStyle = isSelected ? '#38bdf8' : '#f59e0b'; // sky-400 : amber-500
  ctx.fillStyle = isSelected ? '#38bdf8' : '#f59e0b';
  ctx.lineWidth = 2.5;

  if (target.subIndex !== undefined && target.subIndex >= 0) {
    const pt = resolveTargetCoords(target, entities);
    if (pt) {
      const scr = sketchToScreen(pt);
      if (scr) {
        ctx.beginPath();
        ctx.arc(scr.x, scr.y, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (ent.type === 'LINE') {
    const l = ent as SketchLineEntity;
    const p1 = sketchToScreen(l.start);
    const p2 = sketchToScreen(l.end);
    if (p1 && p2) {
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
  } else if (ent.type === 'CIRCLE') {
    const c = ent as SketchCircleEntity;
    const centerScr = sketchToScreen(c.center);
    const rScr = sketchToScreen({ x: c.center.x + c.radius, y: c.center.y });
    if (centerScr && rScr) {
      const r = Math.hypot(rScr.x - centerScr.x, rScr.y - centerScr.y);
      ctx.beginPath();
      ctx.arc(centerScr.x, centerScr.y, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (ent.type === 'ARC') {
    const a = ent as SketchArcEntity;
    const centerScr = sketchToScreen(a.center);
    if (centerScr) {
      let sweep = a.endAngle - a.startAngle;
      while (sweep < 0) sweep += Math.PI * 2;
      const SAMPLES = 32;
      ctx.beginPath();
      for (let i = 0; i <= SAMPLES; i++) {
        const ang = a.startAngle + (sweep * i) / SAMPLES;
        const pt = {
          x: a.center.x + a.radius * Math.cos(ang),
          y: a.center.y + a.radius * Math.sin(ang),
        };
        const scr = sketchToScreen(pt);
        if (scr) {
          if (i === 0) ctx.moveTo(scr.x, scr.y);
          else ctx.lineTo(scr.x, scr.y);
        }
      }
      ctx.stroke();
    }
  }

  ctx.restore();
}

/** 繪製水平方向尺寸標註線 (DISTANCE_X) */
export function drawHorizontalDimensionGraphic(
  ctx: CanvasRenderingContext2D,
  p1Scr: { x: number; y: number },
  p2Scr: { x: number; y: number },
  curY: number,
  text: string
): DimensionTextBadge {
  const minX = Math.min(p1Scr.x, p2Scr.x);
  const maxX = Math.max(p1Scr.x, p2Scr.x);
  const midX = (minX + maxX) / 2;

  // 1. 引出線 (Extension Lines)
  ctx.save();
  ctx.setLineDash([2, 2]);
  ctx.beginPath();
  ctx.moveTo(p1Scr.x, p1Scr.y);
  ctx.lineTo(p1Scr.x, curY);
  ctx.moveTo(p2Scr.x, p2Scr.y);
  ctx.lineTo(p2Scr.x, curY);
  ctx.stroke();
  ctx.restore();

  // 2. 尺寸本體線 (Dimension Line)
  ctx.beginPath();
  ctx.moveTo(minX, curY);
  ctx.lineTo(maxX, curY);
  ctx.stroke();

  // 3. 兩側箭頭
  drawArrow(ctx, minX + 15, curY, minX, curY);
  drawArrow(ctx, maxX - 15, curY, maxX, curY);

  // 4. 文字氣泡
  return drawDimensionText(ctx, midX, curY, text);
}

/** 繪製垂直方向尺寸標註線 (DISTANCE_Y) */
export function drawVerticalDimensionGraphic(
  ctx: CanvasRenderingContext2D,
  p1Scr: { x: number; y: number },
  p2Scr: { x: number; y: number },
  curX: number,
  text: string
): DimensionTextBadge {
  const minY = Math.min(p1Scr.y, p2Scr.y);
  const maxY = Math.max(p1Scr.y, p2Scr.y);
  const midY = (minY + maxY) / 2;

  // 1. 引出線
  ctx.save();
  ctx.setLineDash([2, 2]);
  ctx.beginPath();
  ctx.moveTo(p1Scr.x, p1Scr.y);
  ctx.lineTo(curX, p1Scr.y);
  ctx.moveTo(p2Scr.x, p2Scr.y);
  ctx.lineTo(curX, p2Scr.y);
  ctx.stroke();
  ctx.restore();

  // 2. 尺寸本體線
  ctx.beginPath();
  ctx.moveTo(curX, minY);
  ctx.lineTo(curX, maxY);
  ctx.stroke();

  // 3. 兩側箭頭
  drawArrow(ctx, curX, minY + 15, curX, minY);
  drawArrow(ctx, curX, maxY - 15, curX, maxY);

  // 4. 文字氣泡
  return drawDimensionText(ctx, curX, midY, text);
}

/** 繪製對齊/平行方向線性尺寸 (DISTANCE) */
export function drawLinearDimensionGraphic(
  ctx: CanvasRenderingContext2D,
  p1Scr: { x: number; y: number },
  p2Scr: { x: number; y: number },
  curScr: { x: number; y: number },
  text: string
): DimensionTextBadge {
  const dx = p2Scr.x - p1Scr.x;
  const dy = p2Scr.y - p1Scr.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) {
    return drawDimensionText(ctx, curScr.x, curScr.y, text);
  }

  // 計算單位法向量 (normal)
  const nx = -dy / len;
  const ny = dx / len;

  // 計算游標到 p1-p2 線段的法向投影位移 offset
  const vCurX = curScr.x - p1Scr.x;
  const vCurY = curScr.y - p1Scr.y;
  const offset = vCurX * nx + vCurY * ny;

  // 尺寸線端點
  const d1x = p1Scr.x + nx * offset;
  const d1y = p1Scr.y + ny * offset;
  const d2x = p2Scr.x + nx * offset;
  const d2y = p2Scr.y + ny * offset;

  // 1. 引出線
  ctx.save();
  ctx.setLineDash([2, 2]);
  ctx.beginPath();
  ctx.moveTo(p1Scr.x, p1Scr.y);
  ctx.lineTo(d1x, d1y);
  ctx.moveTo(p2Scr.x, p2Scr.y);
  ctx.lineTo(d2x, d2y);
  ctx.stroke();
  ctx.restore();

  // 2. 尺寸本體線
  ctx.beginPath();
  ctx.moveTo(d1x, d1y);
  ctx.lineTo(d2x, d2y);
  ctx.stroke();

  // 3. 兩側箭頭
  drawArrow(ctx, (d1x + d2x) / 2, (d1y + d2y) / 2, d1x, d1y);
  drawArrow(ctx, (d1x + d2x) / 2, (d1y + d2y) / 2, d2x, d2y);

  // 4. 文字氣泡
  return drawDimensionText(ctx, (d1x + d2x) / 2, (d1y + d2y) / 2, text);
}

/** 繪製兩平行線間距之即時預覽標註線 */
export function drawParallelLinesDimensionGraphic(
  ctx: CanvasRenderingContext2D,
  line1: SketchLineEntity,
  line2: SketchLineEntity,
  _cursor: Point2D,
  curScr: { x: number; y: number },
  text: string,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  isHorizontal?: boolean,
  isVertical?: boolean
) {
  const p1a = sketchToScreen(line1.start);
  const p1b = sketchToScreen(line1.end);
  const p2a = sketchToScreen(line2.start);
  const p2b = sketchToScreen(line2.end);
  if (!p1a || !p1b || !p2a || !p2b) return;

  if (isHorizontal) {
    drawHorizontalDimensionGraphic(ctx, p1a, p2a, curScr.y, text);
  } else if (isVertical) {
    drawVerticalDimensionGraphic(ctx, p1a, p2a, curScr.x, text);
  } else {
    drawLinearDimensionGraphic(ctx, p1a, p2a, curScr, text);
  }
}

/** 繪製已存在之兩平行線間距標註圖元 */
export function drawParallelLinesExistingGraphic(
  ctx: CanvasRenderingContext2D,
  c: SketchConstraint,
  l1: SketchLineEntity,
  l2: SketchLineEntity,
  dispVal: number,
  offsetVal: number | undefined,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  badgeRects: DimensionBadgeRect[],
  hitItems: DimensionHitItem[]
) {
  const p1a = sketchToScreen(l1.start);
  const p1b = sketchToScreen(l1.end);
  const p2a = sketchToScreen(l2.start);
  const p2b = sketchToScreen(l2.end);
  if (!p1a || !p1b || !p2a || !p2b) return;

  const dx = l1.end.x - l1.start.x;
  const dy = l1.end.y - l1.start.y;
  const len = Math.hypot(dx, dy) || 1;
  const isH = Math.abs(dy / len) < 0.08;
  const isV = Math.abs(dx / len) < 0.08;
  const badgeText = formatDimensionBadge(dispVal, '', ' mm', c.isDriving);

  if (isH) {
    const yVal = offsetVal ?? (l1.start.y + l2.start.y) / 2;
    const scrPt = sketchToScreen({ x: (l1.start.x + l1.end.x) / 2, y: yVal });
    if (!scrPt) return;
    const badge = drawHorizontalDimensionGraphic(ctx, p1a, p2a, scrPt.y, badgeText);
    badgeRects.push({ constraintId: c.id, ...badge, value: dispVal, unit: 'mm' });
    hitItems.push({
      constraintId: c.id,
      badgeRect: badge,
      type: 'DISTANCE_Y',
    });
  } else if (isV) {
    const xVal = offsetVal ?? (l1.start.x + l2.start.x) / 2;
    const scrPt = sketchToScreen({ x: xVal, y: (l1.start.y + l1.end.y) / 2 });
    if (!scrPt) return;
    const badge = drawVerticalDimensionGraphic(ctx, p1a, p2a, scrPt.x, badgeText);
    badgeRects.push({ constraintId: c.id, ...badge, value: dispVal, unit: 'mm' });
    hitItems.push({
      constraintId: c.id,
      badgeRect: badge,
      type: 'DISTANCE_X',
    });
  } else {
    const mid1 = { x: (p1a.x + p1b.x) / 2, y: (p1a.y + p1b.y) / 2 };
    const dx2 = p2b.x - p2a.x;
    const dy2 = p2b.y - p2a.y;
    const len2 = Math.hypot(dx2, dy2);
    if (len2 < 1e-4) return;
    const t = ((mid1.x - p2a.x) * dx2 + (mid1.y - p2a.y) * dy2) / (len2 * len2);
    const proj2 = { x: p2a.x + t * dx2, y: p2a.y + t * dy2 };
    const curScr = { x: (mid1.x + proj2.x) / 2, y: (mid1.y + proj2.y) / 2 };
    const badge = drawLinearDimensionGraphic(ctx, mid1, proj2, curScr, badgeText);
    badgeRects.push({ constraintId: c.id, ...badge, value: dispVal, unit: 'mm' });
    hitItems.push({
      constraintId: c.id,
      badgeRect: badge,
      type: 'DISTANCE',
    });
  }
}

/** 繪製兩相交線角度尺寸標註圓弧與箭頭 (ANGLE) */
export function drawAngularDimensionGraphic(
  ctx: CanvasRenderingContext2D,
  line1: SketchLineEntity,
  line2: SketchLineEntity,
  offsetR: number,
  text: string,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
): { badge: DimensionTextBadge; centerScr: { x: number; y: number }; radiusPx: number } | null {
  const V = calculateLineIntersection(line1, line2);
  if (!V) return null;
  const vScr = sketchToScreen(V);
  const p1Scr = sketchToScreen(line1.end);
  const p2Scr = sketchToScreen(line2.end);
  if (!vScr || !p1Scr || !p2Scr) return null;

  let ang1 = Math.atan2(p1Scr.y - vScr.y, p1Scr.x - vScr.x);
  let ang2 = Math.atan2(p2Scr.y - vScr.y, p2Scr.x - vScr.x);

  const norm = (a: number) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  ang1 = norm(ang1);
  ang2 = norm(ang2);

  let sweep = ang2 - ang1;
  while (sweep < 0) sweep += Math.PI * 2;
  while (sweep >= Math.PI * 2) sweep -= Math.PI * 2;

  let startAng = ang1;
  if (sweep > Math.PI) {
    startAng = ang2;
    sweep = Math.PI * 2 - sweep;
  }

  const r = Math.max(24, offsetR);
  const SAMPLES = 32;
  const screenPts: { x: number; y: number }[] = [];
  for (let i = 0; i <= SAMPLES; i++) {
    const a = startAng + (sweep * i) / SAMPLES;
    screenPts.push({
      x: vScr.x + r * Math.cos(a),
      y: vScr.y + r * Math.sin(a),
    });
  }

  ctx.beginPath();
  screenPts.forEach((pt, idx) => {
    if (idx === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  });
  ctx.stroke();

  ctx.save();
  const pStart = screenPts[0];
  const pStartNext = screenPts[1];
  const pEnd = screenPts[screenPts.length - 1];
  const pEndPrev = screenPts[screenPts.length - 2];
  drawArrow(ctx, pStartNext.x, pStartNext.y, pStart.x, pStart.y);
  drawArrow(ctx, pEndPrev.x, pEndPrev.y, pEnd.x, pEnd.y);
  ctx.restore();

  const midScr = screenPts[Math.floor(screenPts.length / 2)];
  const badge = drawDimensionText(ctx, midScr.x, midScr.y, text);
  return {
    badge,
    centerScr: vScr,
    radiusPx: r,
  };
}
