/**
 * SolidWorks 風格動態橡皮筋、幾何陣列與修改工具預覽線繪製
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchPreviewRenderer.ts
 */

import {
  Point2D,
  SketchEntity,
} from '../../types/sketch';
import { generateSketchTextEntities } from '../../utils/fontTextGenerator';
import { EllipsePreviewState } from '../tools/EllipseTool';
import { PartialEllipsePreviewState } from '../tools/PartialEllipseTool';
import { ParabolaPreviewState } from '../tools/ParabolaTool';
import { BSplinePreviewState } from '../tools/BSplineTool';
import { SketchTextDraftState } from '../tools/SketchTextTool';
import { evaluateBSplineSamples } from '../interaction/hitTest';


/** 繪製半透明資訊膠囊標籤 */
export function drawDimensionBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string
) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = '11px sans-serif';
  const textWidth = ctx.measureText(text).width;
  const padding = 5;
  const h = 18;

  // 深色半透明底色
  ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
  ctx.beginPath();
  ctx.roundRect(x, y - h + 4, textWidth + padding * 2, h, 4);
  ctx.fill();

  ctx.strokeStyle = 'rgba(148, 163, 184, 0.5)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // 文字
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(text, x + padding, y);
  ctx.restore();
}

export interface RubberBandPreviewState {
  lineStart: Point2D | null;
  polylineArcMode: boolean;
  polylineLastDir: Point2D | null;
  rectStart: Point2D | null;
  rectMode: 'CORNER' | 'CENTER' | '3POINT' | 'PARALLELOGRAM';
  rect3Step: number;
  rect3Pt1: Point2D | null;
  rect3Pt2: Point2D | null;
  circleCenter: Point2D | null;
  circleMode: 'CENTER' | '3POINT';
  circle3Step: number;
  circle3Pt1: Point2D | null;
  circle3Pt2: Point2D | null;
  arcMode: '3POINT' | 'CENTER' | 'TANGENT';
  arcStep: number;
  arcStartPt: Point2D | null;
  arcEndPt: Point2D | null;
  centerArcStep: number;
  centerArcCenter: Point2D | null;
  centerArcStart: Point2D | null;
  centerArcAccumulatedAngle?: number;
  tangentArcStep: number;
  tangentArcStart: Point2D | null;
  tangentArcDir: Point2D | null;
  polyCenter: Point2D | null;
  polygonSides: number;
  polygonMode: 'INSCRIBED' | 'CIRCUMSCRIBED';
  slotMode: 'STRAIGHT' | 'CENTER_STRAIGHT' | 'ARC' | '3POINT_ARC';
  slotStep: number;
  slotCenter1: Point2D | null;
  slotCenter2: Point2D | null;
  slotArcEnd: Point2D | null;
  isConstructionMode: boolean;
  ellipsePreview?: EllipsePreviewState | null;
  partialEllipsePreview?: PartialEllipsePreviewState | null;
  parabolaPreview?: ParabolaPreviewState | null;
  bsplinePreview?: BSplinePreviewState | null;
  textDraft?: SketchTextDraftState | null;
  sketchEntities?: Record<string, SketchEntity>;
}


export function drawSlotAndConicPreview(
  ctx: CanvasRenderingContext2D,
  activeTool: string | null,
  cursor: Point2D,
  curScr: { x: number; y: number },
  state: RubberBandPreviewState,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
): void {
  // 5. 槽口預覽
  if (activeTool === 'SLOT') {
    if (state.slotStep === 1 && state.slotCenter1) {
      const s1 = sketchToScreen(state.slotCenter1);
      if (s1) {
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.stroke();
      }
    } else if (state.slotStep === 2 && state.slotCenter1 && state.slotCenter2) {
      const c1 = state.slotCenter1;
      const c2 = state.slotCenter2;
      const dx = c2.x - c1.x;
      const dy = c2.y - c1.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-4) {
        const nx = -dy / len;
        const ny = dx / len;
        const r = Math.abs((cursor.x - c1.x) * nx + (cursor.y - c1.y) * ny);
        const ang = Math.atan2(dy, dx);

        const p1 = { x: c1.x + r * Math.cos(ang + Math.PI / 2), y: c1.y + r * Math.sin(ang + Math.PI / 2) };
        const p2 = { x: c2.x + r * Math.cos(ang + Math.PI / 2), y: c2.y + r * Math.sin(ang + Math.PI / 2) };
        const p4 = { x: c1.x + r * Math.cos(ang - Math.PI / 2), y: c1.y + r * Math.sin(ang - Math.PI / 2) };

        const s1 = sketchToScreen(p1);
        const s2 = sketchToScreen(p2);
        const s4 = sketchToScreen(p4);
        if (s1 && s2 && s4) {
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          for (let i = 1; i <= 16; i++) {
            const a = ang + Math.PI / 2 - (Math.PI * i) / 16;
            const pt = sketchToScreen({ x: c2.x + r * Math.cos(a), y: c2.y + r * Math.sin(a) });
            if (pt) ctx.lineTo(pt.x, pt.y);
          }
          ctx.lineTo(s4.x, s4.y);
          for (let i = 1; i <= 16; i++) {
            const a = ang - Math.PI / 2 - (Math.PI * i) / 16;
            const pt = sketchToScreen({ x: c1.x + r * Math.cos(a), y: c1.y + r * Math.sin(a) });
            if (pt) ctx.lineTo(pt.x, pt.y);
          }
          ctx.closePath();
          ctx.stroke();

          drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `槽口 (R: ${r.toFixed(1)} mm)`);
        }
      }
    }
  }

  // 6. 橢圓預覽 (ELLIPSE)
  if (activeTool === 'ELLIPSE' && state.ellipsePreview) {
    const ep = state.ellipsePreview;
    if (ep.step === 1 && ep.center) {
      const cScr = sketchToScreen(ep.center);
      if (cScr) {
        ctx.beginPath();
        ctx.moveTo(cScr.x, cScr.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.stroke();
        drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `長半徑 A: ${ep.majorRadius.toFixed(1)} mm`);
      }
    } else if (ep.step === 2 && ep.center && ep.majorRadius > 0 && ep.minorRadius > 0) {
      const SAMPLES = 48;
      const cosR = Math.cos(ep.rotation);
      const sinR = Math.sin(ep.rotation);
      ctx.beginPath();
      let first = true;
      for (let i = 0; i <= SAMPLES; i++) {
        const t = (i * 2 * Math.PI) / SAMPLES;
        const u = ep.majorRadius * Math.cos(t);
        const v = ep.minorRadius * Math.sin(t);
        const pt = {
          x: ep.center.x + u * cosR - v * sinR,
          y: ep.center.y + u * sinR + v * cosR,
        };
        const pScr = sketchToScreen(pt);
        if (pScr) {
          if (first) {
            ctx.moveTo(pScr.x, pScr.y);
            first = false;
          } else {
            ctx.lineTo(pScr.x, pScr.y);
          }
        }
      }
      ctx.closePath();
      ctx.stroke();

      // 十字輔助線
      const pMaj1 = sketchToScreen({ x: ep.center.x - ep.majorRadius * cosR, y: ep.center.y - ep.majorRadius * sinR });
      const pMaj2 = sketchToScreen({ x: ep.center.x + ep.majorRadius * cosR, y: ep.center.y + ep.majorRadius * sinR });
      const pMin1 = sketchToScreen({ x: ep.center.x + ep.minorRadius * sinR, y: ep.center.y - ep.minorRadius * cosR });
      const pMin2 = sketchToScreen({ x: ep.center.x - ep.minorRadius * sinR, y: ep.center.y + ep.minorRadius * cosR });
      if (pMaj1 && pMaj2) {
        ctx.beginPath();
        ctx.moveTo(pMaj1.x, pMaj1.y);
        ctx.lineTo(pMaj2.x, pMaj2.y);
        ctx.stroke();
      }
      if (pMin1 && pMin2) {
        ctx.beginPath();
        ctx.moveTo(pMin1.x, pMin1.y);
        ctx.lineTo(pMin2.x, pMin2.y);
        ctx.stroke();
      }
      drawDimensionBadge(
        ctx,
        curScr.x + 12,
        curScr.y + 12,
        `橢圓 A: ${ep.majorRadius.toFixed(1)}, B: ${ep.minorRadius.toFixed(1)} mm`
      );
    }
  }

  // 7. 部分橢圓弧預覽 (ARC_OF_ELLIPSE)
  if (activeTool === 'ARC_OF_ELLIPSE' && state.partialEllipsePreview) {
    const pep = state.partialEllipsePreview;
    if (pep.step === 1 && pep.center) {
      const cScr = sketchToScreen(pep.center);
      if (cScr) {
        ctx.beginPath();
        ctx.moveTo(cScr.x, cScr.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.stroke();
        drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `長半徑 A: ${pep.majorRadius.toFixed(1)} mm`);
      }
    } else if (pep.step === 2 && pep.center) {
      const SAMPLES = 48;
      const cosR = Math.cos(pep.rotation);
      const sinR = Math.sin(pep.rotation);
      ctx.beginPath();
      let first = true;
      for (let i = 0; i <= SAMPLES; i++) {
        const t = (i * 2 * Math.PI) / SAMPLES;
        const u = pep.majorRadius * Math.cos(t);
        const v = pep.minorRadius * Math.sin(t);
        const pt = {
          x: pep.center.x + u * cosR - v * sinR,
          y: pep.center.y + u * sinR + v * cosR,
        };
        const pScr = sketchToScreen(pt);
        if (pScr) {
          if (first) {
            ctx.moveTo(pScr.x, pScr.y);
            first = false;
          } else {
            ctx.lineTo(pScr.x, pScr.y);
          }
        }
      }
      ctx.closePath();
      ctx.stroke();
      drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `短半徑 B: ${pep.minorRadius.toFixed(1)} mm`);
    } else if (pep.step === 3 && pep.center) {
      const sweep = ((pep.endAngle - pep.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
      const SAMPLES = 36;
      const cosR = Math.cos(pep.rotation);
      const sinR = Math.sin(pep.rotation);
      ctx.beginPath();
      let first = true;
      for (let i = 0; i <= SAMPLES; i++) {
        const t = pep.startAngle + (effectiveSweep * i) / SAMPLES;
        const u = pep.majorRadius * Math.cos(t);
        const v = pep.minorRadius * Math.sin(t);
        const pt = {
          x: pep.center.x + u * cosR - v * sinR,
          y: pep.center.y + u * sinR + v * cosR,
        };
        const pScr = sketchToScreen(pt);
        if (pScr) {
          if (first) {
            ctx.moveTo(pScr.x, pScr.y);
            first = false;
          } else {
            ctx.lineTo(pScr.x, pScr.y);
          }
        }
      }
      ctx.stroke();

      // 輔助射線
      const cScr = sketchToScreen(pep.center);
      if (cScr) {
        ctx.beginPath();
        ctx.moveTo(cScr.x, cScr.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.stroke();
      }
      drawDimensionBadge(
        ctx,
        curScr.x + 12,
        curScr.y + 12,
        `橢圓弧掃掠: ${((effectiveSweep * 180) / Math.PI).toFixed(1)}°`
      );
    }
  }

  // 8. 拋物線預覽 (PARABOLA)
  if (activeTool === 'PARABOLA' && state.parabolaPreview) {
    const pp = state.parabolaPreview;
    if (pp.step === 1 && pp.vertex) {
      const vScr = sketchToScreen(pp.vertex);
      if (vScr) {
        ctx.beginPath();
        ctx.moveTo(vScr.x, vScr.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.stroke();
        drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `焦距 p: ${pp.focalLength.toFixed(1)} mm`);
      }
    } else if (pp.step === 2 && pp.vertex) {
      const cosR = Math.cos(pp.rotation);
      const sinR = Math.sin(pp.rotation);
      const p = Math.max(1e-4, pp.focalLength);
      const SAMPLES = 36;
      ctx.beginPath();
      let first = true;
      for (let i = 0; i <= SAMPLES; i++) {
        const v = pp.startParam + ((pp.endParam - pp.startParam) * i) / SAMPLES;
        const u = (v * v) / (4 * p);
        const pt = {
          x: pp.vertex.x + u * cosR - v * sinR,
          y: pp.vertex.y + u * sinR + v * cosR,
        };
        const pScr = sketchToScreen(pt);
        if (pScr) {
          if (first) {
            ctx.moveTo(pScr.x, pScr.y);
            first = false;
          } else {
            ctx.lineTo(pScr.x, pScr.y);
          }
        }
      }
      ctx.stroke();
      drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `拋物線 (p=${p.toFixed(1)})`);
    }
  }


  // 9. B-Spline 預覽 (BSPLINE)
  if (activeTool === 'BSPLINE' && state.bsplinePreview) {
    const bp = state.bsplinePreview;
    const allPoles = [...bp.poles, cursor];
    if (allPoles.length >= 2) {
      ctx.save();
      ctx.strokeStyle = '#f59e0b';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      let firstPoly = true;
      for (const pole of allPoles) {
        const scr = sketchToScreen(pole);
        if (scr) {
          if (firstPoly) {
            ctx.moveTo(scr.x, scr.y);
            firstPoly = false;
          } else {
            ctx.lineTo(scr.x, scr.y);
          }
        }
      }
      ctx.stroke();

      allPoles.forEach((pole) => {
        const scr = sketchToScreen(pole);
        if (scr) {
          ctx.beginPath();
          ctx.arc(scr.x, scr.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = '#fef3c7';
          ctx.fill();
          ctx.strokeStyle = '#f59e0b';
          ctx.stroke();
        }
      });

      const deg = Math.min(bp.degree, allPoles.length - 1);
      const samples = evaluateBSplineSamples(allPoles, deg, undefined, false, 48);
      if (samples.length > 1) {
        ctx.beginPath();
        let firstC = true;
        for (const s of samples) {
          const scr = sketchToScreen(s);
          if (scr) {
            if (firstC) {
              ctx.moveTo(scr.x, scr.y);
              firstC = false;
            } else {
              ctx.lineTo(scr.x, scr.y);
            }
          }
        }
        ctx.setLineDash([]);
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
      ctx.restore();

      drawDimensionBadge(
        ctx,
        curScr.x + 12,
        curScr.y + 12,
        `B-Spline (控制點: ${allPoles.length}, 雙擊/Enter 完成)`
      );
    }
  }

  // 10. 草圖向量文字游標即時預覽 (TEXT)
  if (activeTool === 'TEXT' && state.textDraft && !state.textDraft.pickingGuide) {
    const td = state.textDraft;
    if (td.text.trim().length > 0) {
      const previewOrigin = td.guideEntityId ? td.origin : cursor;
      const previewRes = generateSketchTextEntities(
        {
          id: '__preview-text__',
          text: td.text,
          origin: previewOrigin,
          height: td.height,
          charSpacingFactor: td.charSpacingFactor,
          italicAngleDeg: td.italicAngleDeg,
          alignment: td.alignment,
          angleDeg: td.angleDeg,
          guideEntityId: td.guideEntityId,
          reversePath: td.reversePath,
          offsetFromGuide: td.offsetFromGuide,
          fontSource: td.fontSource,
          customFontName: td.customFontName,
          customFontBase64: td.customFontBase64,
        },
        state.sketchEntities
      );

      ctx.save();
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.9)';
      ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.setLineDash([]);
      ctx.lineWidth = 1.6;
      for (const poly of previewRes.contours) {
        if (poly.length < 3) continue;
        ctx.beginPath();
        let started = false;
        for (const p of poly) {
          const scr = sketchToScreen(p);
          if (!scr) continue;
          if (!started) {
            ctx.moveTo(scr.x, scr.y);
            started = true;
          } else {
            ctx.lineTo(scr.x, scr.y);
          }
        }
        if (started) {
          ctx.closePath();
          ctx.stroke();
        }
      }
      ctx.restore();

      drawDimensionBadge(
        ctx,
        curScr.x + 14,
        curScr.y + 14,
        td.guideEntityId
          ? `文字路徑預覽「${td.text}」(H=${td.height}mm)`
          : `點擊置放文字「${td.text}」(H=${td.height}mm)`
      );
    }
  } else if (activeTool === 'TEXT' && state.textDraft?.pickingGuide) {
    drawDimensionBadge(ctx, curScr.x + 14, curScr.y + 14, '請點選直線、圓弧或圓作為排字路徑');
  }

}
