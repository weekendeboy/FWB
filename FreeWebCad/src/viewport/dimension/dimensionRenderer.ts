/**
 * SolidWorks 智慧型尺寸 (Smart Dimension) Canvas 2D 繪圖渲染引擎
 * File: FreeWebCad/src/viewport/dimension/dimensionRenderer.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchConstraint,
} from '../../types/sketch';
import {
  DimensionTargetRef,
  DimensionBadgeRect,
  DimensionHitItem,
  resolveTargetCoords,
  resolvePointToLineTargets,
  checkLinesParallel,
  calculateLineIntersection,
  getDimensionDisplayValue,
  formatDimensionBadge,
} from './dimensionMath';

import {
  drawArrow,
  drawDimensionText,
  drawTargetHighlight,
  drawHorizontalDimensionGraphic,
  drawVerticalDimensionGraphic,
  drawLinearDimensionGraphic,
  drawParallelLinesDimensionGraphic,
  drawParallelLinesExistingGraphic,
  drawAngularDimensionGraphic,
} from './dimensionGraphicPrimitives';

export {
  drawArrow,
  drawDimensionText,
  drawTargetHighlight,
  drawHorizontalDimensionGraphic,
  drawVerticalDimensionGraphic,
  drawLinearDimensionGraphic,
  drawParallelLinesDimensionGraphic,
  drawParallelLinesExistingGraphic,
  drawAngularDimensionGraphic,
};

/** 繪製即時尺寸橡皮筋預覽線 (Preview Dimension) */
export function drawDimensionPreview(
  ctx: CanvasRenderingContext2D,
  t1: DimensionTargetRef,
  t2: DimensionTargetRef | null,
  _cursor: Point2D,
  curScr: { x: number; y: number },
  entities: Record<string, SketchEntity>,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  placingType?: 'DISTANCE_X' | 'DISTANCE_Y' | 'DISTANCE' | 'ANGLE' | null
) {
  ctx.save();
  ctx.strokeStyle = '#38bdf8'; // sky-400
  ctx.fillStyle = '#38bdf8';
  ctx.lineWidth = 1.4;

  const ent1 = entities[t1.entityId];
  if (!ent1 && t1.entityId !== 'ORIGIN') {
    ctx.restore();
    return;
  }

  // 1. 圓或圓弧半徑 / 直徑預覽
  if (t1.type === 'CIRCLE' && !t2) {
    const circle = ent1 as SketchCircleEntity;
    const cScr = sketchToScreen(circle.center);
    if (cScr) {
      ctx.beginPath();
      ctx.moveTo(cScr.x, cScr.y);
      ctx.lineTo(curScr.x, curScr.y);
      ctx.stroke();
      drawArrow(ctx, cScr.x, cScr.y, curScr.x, curScr.y);
      drawDimensionText(ctx, curScr.x + 10, curScr.y - 10, `Ø ${(circle.radius * 2).toFixed(2)} mm`);
    }
    ctx.restore();
    return;
  }

  if ((t1.type === 'ARC' || t1.type === 'SLOT') && !t2) {
    const center =
      t1.type === 'SLOT'
        ? (ent1 as SketchSlotEntity).center2
        : (ent1 as SketchArcEntity).center;
    const radius = (ent1 as { radius: number }).radius;
    const cScr = sketchToScreen(center);
    if (cScr) {
      ctx.beginPath();
      ctx.moveTo(cScr.x, cScr.y);
      ctx.lineTo(curScr.x, curScr.y);
      ctx.stroke();
      drawArrow(ctx, cScr.x, cScr.y, curScr.x, curScr.y);
      drawDimensionText(ctx, curScr.x + 10, curScr.y - 10, `R ${radius.toFixed(2)} mm`);
    }
    ctx.restore();
    return;
  }

  // 1.5 雙圓/雙弧間距離預覽
  if (
    (t1.type === 'CIRCLE' || t1.type === 'ARC') &&
    t2 &&
    (t2.type === 'CIRCLE' || t2.type === 'ARC')
  ) {
    const ent2 = entities[t2.entityId];
    if (ent1 && ent2) {
      const c1 = (ent1 as { center: Point2D }).center;
      const c2 = (ent2 as { center: Point2D }).center;
      const p1Scr = sketchToScreen(c1);
      const p2Scr = sketchToScreen(c2);
      if (p1Scr && p2Scr) {
        const dist = Math.hypot(c2.x - c1.x, c2.y - c1.y);
        drawLinearDimensionGraphic(
          ctx,
          p1Scr,
          p2Scr,
          curScr,
          `${dist.toFixed(2)} mm`
        );
      }
    }
    ctx.restore();
    return;
  }

  // 2. 兩線夾角或兩平行線距離預覽
  if (t1.type === 'LINE' && t2?.type === 'LINE') {
    const line1 = ent1 as SketchLineEntity;
    const line2 = entities[t2.entityId] as SketchLineEntity | undefined;
    if (line1 && line2) {
      const { isParallel, isHorizontal, isVertical, dist } = checkLinesParallel(line1, line2);
      if (isParallel) {
        drawParallelLinesDimensionGraphic(
          ctx,
          line1,
          line2,
          _cursor,
          curScr,
          `${dist.toFixed(2)} mm`,
          sketchToScreen,
          isHorizontal,
          isVertical
        );
        ctx.restore();
        return;
      }
      const V = calculateLineIntersection(line1, line2);
      const curPt = _cursor;
      const offsetR = V ? Math.hypot(curPt.x - V.x, curPt.y - V.y) : 20;
      const dx1 = line1.end.x - line1.start.x;
      const dy1 = line1.end.y - line1.start.y;
      const dx2 = line2.end.x - line2.start.x;
      const dy2 = line2.end.y - line2.start.y;
      const len1 = Math.hypot(dx1, dy1) || 1;
      const len2 = Math.hypot(dx2, dy2) || 1;
      const dot = Math.abs((dx1 * dx2 + dy1 * dy2) / (len1 * len2));
      const angleDeg = (Math.acos(Math.min(1, Math.max(-1, dot))) * 180) / Math.PI;

      drawAngularDimensionGraphic(
        ctx,
        line1,
        line2,
        offsetR,
        `${angleDeg.toFixed(1)}°`,
        sketchToScreen
      );
    }
    ctx.restore();
    return;
  }

  // 3. 單一線段長度預覽 (尚未選中 Target 2，支援 3 模態)
  if (t1.type === 'LINE' && (!t2 || t2.entityId === t1.entityId)) {
    const line = ent1 as SketchLineEntity;
    const p1Scr = sketchToScreen(line.start);
    const p2Scr = sketchToScreen(line.end);
    if (p1Scr && p2Scr) {
      const dx = Math.abs(line.end.x - line.start.x);
      const dy = Math.abs(line.end.y - line.start.y);

      if (placingType === 'DISTANCE_X') {
        drawHorizontalDimensionGraphic(ctx, p1Scr, p2Scr, curScr.y, `${dx.toFixed(2)} mm`);
      } else if (placingType === 'DISTANCE_Y') {
        drawVerticalDimensionGraphic(ctx, p1Scr, p2Scr, curScr.x, `${dy.toFixed(2)} mm`);
      } else {
        drawLinearDimensionGraphic(
          ctx,
          p1Scr,
          p2Scr,
          curScr,
          `${Math.hypot(dx, dy).toFixed(2)} mm`
        );
      }
    }
    ctx.restore();
    return;
  }

  // 4. 兩點或點到線預覽
  const pt1 =
    t1.point ??
    (t1.entityId === 'ORIGIN'
      ? { x: 0, y: 0 }
      : ent1?.type === 'POINT'
      ? (ent1 as { position: Point2D }).position
      : null);
  const pt2 =
    t2?.point ??
    (t2?.entityId === 'ORIGIN'
      ? { x: 0, y: 0 }
      : t2 && entities[t2.entityId]?.type === 'POINT'
      ? (entities[t2.entityId] as { position: Point2D }).position
      : null);

  if (pt1 && pt2) {
    const p1Scr = sketchToScreen(pt1);
    const p2Scr = sketchToScreen(pt2);
    if (p1Scr && p2Scr) {
      const dx = Math.abs(pt2.x - pt1.x);
      const dy = Math.abs(pt2.y - pt1.y);

      if (placingType === 'DISTANCE_X') {
        drawHorizontalDimensionGraphic(ctx, p1Scr, p2Scr, curScr.y, `${dx.toFixed(2)} mm`);
      } else if (placingType === 'DISTANCE_Y') {
        drawVerticalDimensionGraphic(ctx, p1Scr, p2Scr, curScr.x, `${dy.toFixed(2)} mm`);
      } else {
        drawLinearDimensionGraphic(ctx, p1Scr, p2Scr, curScr, `${Math.hypot(dx, dy).toFixed(2)} mm`);
      }
    }
  } else if (
    (t1.type === 'POINT' && t2?.type === 'LINE') ||
    (t1.type === 'LINE' && t2?.type === 'POINT')
  ) {
    const pTarget = t1.type === 'POINT' ? t1 : t2!;
    const lTarget = t1.type === 'LINE' ? t1 : t2!;
    const line = entities[lTarget.entityId] as SketchLineEntity | undefined;
    const p =
      pTarget.point ??
      (pTarget.entityId === 'ORIGIN'
        ? { x: 0, y: 0 }
        : entities[pTarget.entityId]?.type === 'POINT'
        ? (entities[pTarget.entityId] as { position: Point2D }).position
        : null);

    if (line && p) {
      const dx = line.end.x - line.start.x;
      const dy = line.end.y - line.start.y;
      const len = Math.hypot(dx, dy) || 1;
      const dist = Math.abs((p.x - line.start.x) * dy - (p.y - line.start.y) * dx) / len;
      const u = ((p.x - line.start.x) * dx + (p.y - line.start.y) * dy) / (len * len);
      const proj = { x: line.start.x + u * dx, y: line.start.y + u * dy };
      const pScr = sketchToScreen(p);
      const projScr = sketchToScreen(proj);
      if (pScr && projScr) {
        if (u < 0 || u > 1) {
          const anchorScr = sketchToScreen(u < 0 ? line.start : line.end);
          if (anchorScr) {
            ctx.save();
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(anchorScr.x, anchorScr.y);
            ctx.lineTo(projScr.x, projScr.y);
            ctx.stroke();
            ctx.restore();
          }
        }
        drawLinearDimensionGraphic(ctx, pScr, projScr, curScr, `${dist.toFixed(2)} mm`);
      }
    }
  }

  ctx.restore();
}

/** 繪製所有已生效的持久幾何尺寸標註 (SolidWorks 標準工程樣式，模型單位 mm 座標等比縮放) */
export function drawExistingDimensions(
  ctx: CanvasRenderingContext2D,
  entities: Record<string, SketchEntity>,
  constraints: Record<string, SketchConstraint>,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  badgeRects: DimensionBadgeRect[],
  dimensionOffsets: Record<string, number> = {},
  hitItems: DimensionHitItem[] = [],
  dimensionAngles: Record<string, number> = {}
) {
  ctx.save();
  ctx.strokeStyle = '#38bdf8'; // sky-400
  ctx.fillStyle = '#38bdf8';
  ctx.lineWidth = 1.3;

  for (const c of Object.values(constraints)) {
    const dimTypes = ['DISTANCE', 'DISTANCE_X', 'DISTANCE_Y', 'ANGLE', 'DIAMETER'];
    if (!dimTypes.includes(c.type)) continue;

    const dispVal = getDimensionDisplayValue(c, entities);
    if (isNaN(dispVal) || dispVal === undefined) continue;

    // 1. 單一線段或圓弧/圓形半徑直徑尺寸
    if ((c.type === 'DISTANCE' || c.type === 'DIAMETER') && c.targets.length === 1) {
      const ent = entities[c.targets[0].entityId];
      if (!ent) continue;

      if (ent.type === 'LINE') {
        const l = ent as SketchLineEntity;
        const midX = (l.start.x + l.end.x) / 2;
        const midY = (l.start.y + l.end.y) / 2;
        const dx = l.end.x - l.start.x;
        const dy = l.end.y - l.start.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const offsetH = dimensionOffsets[c.id] ?? 12; // mm

        const midPt: Point2D = { x: midX + nx * offsetH, y: midY + ny * offsetH };
        const sScr = sketchToScreen(l.start);
        const eScr = sketchToScreen(l.end);
        const offsetScr = sketchToScreen(midPt);

        if (sScr && eScr && offsetScr) {
          const badgeText = formatDimensionBadge(dispVal, '', 'mm', c.isDriving);
          const badge = drawLinearDimensionGraphic(
            ctx,
            sScr,
            eScr,
            offsetScr,
            badgeText
          );
          if (badge) {
            badgeRects.push({
              constraintId: c.id,
              x: badge.x,
              y: badge.y,
              width: badge.width,
              height: badge.height,
              value: dispVal,
              unit: 'mm',
            });
            hitItems.push({
              constraintId: c.id,
              type: 'DISTANCE',
              badgeRect: badge,
              lineSegment: {
                p1: { x: sScr.x + (offsetScr.x - (sScr.x + eScr.x) / 2), y: sScr.y + (offsetScr.y - (sScr.y + eScr.y) / 2) },
                p2: { x: eScr.x + (offsetScr.x - (sScr.x + eScr.x) / 2), y: eScr.y + (offsetScr.y - (sScr.y + eScr.y) / 2) },
              },
            });
          }
        }
      } else if (ent.type === 'CIRCLE' || ent.type === 'ARC' || ent.type === 'SLOT') {
        const isCirc = ent.type === 'CIRCLE';
        const center =
          ent.type === 'SLOT'
            ? (ent as SketchSlotEntity).center2
            : (ent as { center: Point2D }).center;
        const radius = (ent as { radius: number }).radius;
        const offsetR = dimensionOffsets[c.id] ?? (radius + 12);
        const defaultAng = ent.type === 'ARC'
          ? ((ent as SketchArcEntity).startAngle + (ent as SketchArcEntity).endAngle) / 2
          : Math.PI / 4;
        const ang = dimensionAngles[c.id] ?? defaultAng;
        const edgePt: Point2D = {
          x: center.x + radius * Math.cos(ang),
          y: center.y + radius * Math.sin(ang),
        };
        const tipPt: Point2D = {
          x: center.x + offsetR * Math.cos(ang),
          y: center.y + offsetR * Math.sin(ang),
        };

        const cScr = sketchToScreen(center);
        const eScr = sketchToScreen(edgePt);
        const tScr = sketchToScreen(tipPt);

        if (cScr && eScr && tScr) {
          ctx.beginPath();
          ctx.moveTo(eScr.x, eScr.y);
          ctx.lineTo(tScr.x, tScr.y);
          ctx.stroke();
          drawArrow(ctx, cScr.x, cScr.y, eScr.x, eScr.y);

          const isDia = c.type === 'DIAMETER' || isCirc;
          const displayDiameter = c.type === 'DIAMETER' ? dispVal : (isCirc ? dispVal * 2 : dispVal);
          const badgeText = isDia
            ? formatDimensionBadge(displayDiameter, 'Ø ', 'mm', c.isDriving)
            : formatDimensionBadge(dispVal, 'R ', 'mm', c.isDriving);
          const badge = drawDimensionText(ctx, tScr.x + 8, tScr.y, badgeText);
          badgeRects.push({
            constraintId: c.id,
            x: badge.x,
            y: badge.y,
            width: badge.width,
            height: badge.height,
            value: isDia ? displayDiameter : dispVal,
            unit: 'mm',
          });
          hitItems.push({
            constraintId: c.id,
            type: isCirc ? 'CIRCLE' : 'ARC',
            badgeRect: badge,
            lineSegment: { p1: eScr, p2: tScr },
          });
        }
      }
    }

    // 2. 兩點、點至線段或兩平行線對齊尺寸 (DISTANCE)
    if (c.type === 'DISTANCE' && c.targets.length >= 2) {
      const isL2L =
        entities[c.targets[0].entityId]?.type === 'LINE' &&
        c.targets[0].subIndex === undefined &&
        entities[c.targets[1].entityId]?.type === 'LINE' &&
        c.targets[1].subIndex === undefined;
      if (isL2L) {
        const l1 = entities[c.targets[0].entityId] as SketchLineEntity;
        const l2 = entities[c.targets[1].entityId] as SketchLineEntity;
        drawParallelLinesExistingGraphic(
          ctx,
          c,
          l1,
          l2,
          dispVal,
          dimensionOffsets[c.id],
          sketchToScreen,
          badgeRects,
          hitItems
        );
        continue;
      }

      // 點至線段距離：必須使用點對線段的垂直投影點 (proj)，絕不可退回 line.start
      const p2l = resolvePointToLineTargets(c.targets, entities);
      if (p2l) {
        const { point: ptRef, line, proj, u } = p2l;
        const ldx = line.end.x - line.start.x;
        const ldy = line.end.y - line.start.y;
        const lLen = Math.hypot(ldx, ldy) || 1;
        const ux = ldx / lLen;
        const uy = ldy / lLen;
        const offsetAlongLine = dimensionOffsets[c.id] ?? 12;
        const midPt: Point2D = {
          x: (ptRef.x + proj.x) / 2 + ux * offsetAlongLine,
          y: (ptRef.y + proj.y) / 2 + uy * offsetAlongLine,
        };
        const pScr = sketchToScreen(ptRef);
        const projScr = sketchToScreen(proj);
        const offsetScr = sketchToScreen(midPt);
        if (pScr && projScr && offsetScr) {
          // 若垂足落在線段延長線上，繪製線段端點至垂足的虛線延伸參考線
          if (u < 0 || u > 1) {
            const anchorScr = sketchToScreen(u < 0 ? line.start : line.end);
            if (anchorScr) {
              ctx.save();
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              ctx.moveTo(anchorScr.x, anchorScr.y);
              ctx.lineTo(projScr.x, projScr.y);
              ctx.stroke();
              ctx.restore();
            }
          }
          const badgeText = formatDimensionBadge(dispVal, '', 'mm', c.isDriving);
          const badge = drawLinearDimensionGraphic(ctx, pScr, projScr, offsetScr, badgeText);
          if (badge) {
            badgeRects.push({
              constraintId: c.id,
              x: badge.x,
              y: badge.y,
              width: badge.width,
              height: badge.height,
              value: dispVal,
              unit: 'mm',
            });
            hitItems.push({
              constraintId: c.id,
              type: 'DISTANCE',
              badgeRect: badge,
              lineSegment: {
                p1: {
                  x: pScr.x + (offsetScr.x - (pScr.x + projScr.x) / 2),
                  y: pScr.y + (offsetScr.y - (pScr.y + projScr.y) / 2),
                },
                p2: {
                  x: projScr.x + (offsetScr.x - (pScr.x + projScr.x) / 2),
                  y: projScr.y + (offsetScr.y - (pScr.y + projScr.y) / 2),
                },
              },
            });
          }
        }
        continue;
      }

      let p1 = resolveTargetCoords(c.targets[0], entities);
      let p2 = resolveTargetCoords(c.targets[1], entities);
      if (p1 && p2) {
        const ent1 = entities[c.targets[0].entityId];
        const ent2 = entities[c.targets[1].entityId];
        const isTwoCircles =
          (ent1?.type === 'CIRCLE' || ent1?.type === 'ARC') &&
          (ent2?.type === 'CIRCLE' || ent2?.type === 'ARC');

        if (isTwoCircles && c.circleDistanceMode && c.circleDistanceMode !== 'CENTER') {
          const r1 = (ent1 as { radius: number }).radius ?? 0;
          const r2 = (ent2 as { radius: number }).radius ?? 0;
          const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
          const ux = (p2.x - p1.x) / dist;
          const uy = (p2.y - p1.y) / dist;
          if (c.circleDistanceMode === 'MIN') {
            p1 = { x: p1.x + ux * r1, y: p1.y + uy * r1 };
            p2 = { x: p2.x - ux * r2, y: p2.y - uy * r2 };
          } else if (c.circleDistanceMode === 'MAX') {
            p1 = { x: p1.x - ux * r1, y: p1.y - uy * r1 };
            p2 = { x: p2.x + ux * r2, y: p2.y + uy * r2 };
          }
        }

        const midX = (p1.x + p2.x) / 2;
        const midY = (p1.y + p2.y) / 2;
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        const offsetH = dimensionOffsets[c.id] ?? 12; // mm

        const midPt: Point2D = { x: midX + nx * offsetH, y: midY + ny * offsetH };
        const sScr = sketchToScreen(p1);
        const eScr = sketchToScreen(p2);
        const offsetScr = sketchToScreen(midPt);

        if (sScr && eScr && offsetScr) {
          const modePrefix =
            c.circleDistanceMode === 'MIN' ? '(Min) ' : c.circleDistanceMode === 'MAX' ? '(Max) ' : '';
          const badgeText = formatDimensionBadge(dispVal, modePrefix, 'mm', c.isDriving);
          const badge = drawLinearDimensionGraphic(
            ctx,
            sScr,
            eScr,
            offsetScr,
            badgeText
          );
          if (badge) {
            badgeRects.push({
              constraintId: c.id,
              x: badge.x,
              y: badge.y,
              width: badge.width,
              height: badge.height,
              value: dispVal,
              unit: 'mm',
            });
            hitItems.push({
              constraintId: c.id,
              type: 'DISTANCE',
              badgeRect: badge,
              lineSegment: {
                p1: { x: sScr.x + (offsetScr.x - (sScr.x + eScr.x) / 2), y: sScr.y + (offsetScr.y - (sScr.y + eScr.y) / 2) },
                p2: { x: eScr.x + (offsetScr.x - (sScr.x + eScr.x) / 2), y: eScr.y + (offsetScr.y - (sScr.y + eScr.y) / 2) },
              },
            });
          }
        }
      }
    }

    // 3. 水平尺寸 (DISTANCE_X)
    if (c.type === 'DISTANCE_X') {
      const p1 = resolveTargetCoords(c.targets[0], entities);
      const p2 = c.targets[1] ? resolveTargetCoords(c.targets[1], entities) : null;
      if (p1 && p2) {
        const dimSketchY = dimensionOffsets[c.id] ?? (Math.max(p1.y, p2.y) + 12);
        const sScr = sketchToScreen(p1);
        const eScr = sketchToScreen(p2);
        const dimScr = sketchToScreen({ x: (p1.x + p2.x) / 2, y: dimSketchY });
        if (sScr && eScr && dimScr) {
          const dimY = dimScr.y;
          const badgeText = formatDimensionBadge(dispVal, '', 'mm', c.isDriving);
          const badge = drawHorizontalDimensionGraphic(
            ctx,
            sScr,
            eScr,
            dimY,
            badgeText
          );
          if (badge) {
            badgeRects.push({
              constraintId: c.id,
              x: badge.x,
              y: badge.y,
              width: badge.width,
              height: badge.height,
              value: dispVal,
              unit: 'mm',
            });
            hitItems.push({
              constraintId: c.id,
              type: 'DISTANCE_X',
              badgeRect: badge,
              lineSegment: {
                p1: { x: Math.min(sScr.x, eScr.x), y: dimY },
                p2: { x: Math.max(sScr.x, eScr.x), y: dimY },
              },
            });
          }
        }
      }
    }

    // 4. 垂直尺寸 (DISTANCE_Y)
    if (c.type === 'DISTANCE_Y') {
      const p1 = resolveTargetCoords(c.targets[0], entities);
      const p2 = c.targets[1] ? resolveTargetCoords(c.targets[1], entities) : null;
      if (p1 && p2) {
        const dimSketchX = dimensionOffsets[c.id] ?? (Math.max(p1.x, p2.x) + 12);
        const sScr = sketchToScreen(p1);
        const eScr = sketchToScreen(p2);
        const dimScr = sketchToScreen({ x: dimSketchX, y: (p1.y + p2.y) / 2 });
        if (sScr && eScr && dimScr) {
          const dimX = dimScr.x;
          const badgeText = formatDimensionBadge(dispVal, '', 'mm', c.isDriving);
          const badge = drawVerticalDimensionGraphic(
            ctx,
            sScr,
            eScr,
            dimX,
            badgeText
          );
          if (badge) {
            badgeRects.push({
              constraintId: c.id,
              x: badge.x,
              y: badge.y,
              width: badge.width,
              height: badge.height,
              value: dispVal,
              unit: 'mm',
            });
            hitItems.push({
              constraintId: c.id,
              type: 'DISTANCE_Y',
              badgeRect: badge,
              lineSegment: {
                p1: { x: dimX, y: Math.min(sScr.y, eScr.y) },
                p2: { x: dimX, y: Math.max(sScr.y, eScr.y) },
              },
            });
          }
        }
      }
    }

    // 5. 角度尺寸標註 (ANGLE)
    if (c.type === 'ANGLE' && c.targets.length >= 2) {
      const l1 = entities[c.targets[0].entityId] as SketchLineEntity | undefined;
      const l2 = entities[c.targets[1].entityId] as SketchLineEntity | undefined;
      if (l1 && l2) {
        const offsetR = dimensionOffsets[c.id] ?? 20;
        const badgeText = formatDimensionBadge(dispVal, '', '°', c.isDriving, 1);
        const res = drawAngularDimensionGraphic(
          ctx,
          l1,
          l2,
          offsetR,
          badgeText,
          sketchToScreen
        );
        if (res) {
          badgeRects.push({
            constraintId: c.id,
            x: res.badge.x,
            y: res.badge.y,
            width: res.badge.width,
            height: res.badge.height,
            value: dispVal,
            unit: 'deg',
          });
          hitItems.push({
            constraintId: c.id,
            type: 'ANGLE',
            badgeRect: res.badge,
            arcCenter: res.centerScr,
            arcRadius: res.radiusPx,
          });
        }
      }
    }
  }

  ctx.restore();
}
