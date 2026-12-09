/**
 * SolidWorks 風格動態橡皮筋、幾何陣列與修改工具預覽線繪製
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchPreviewRenderer.ts
 */

import {
  Point2D,
} from '../../types/sketch';
import {
  arcFromStartEndAndPoint,
  tangentArcFromPointAndDir,
} from '../../utils/sketchGeometry';

import {
  drawDimensionBadge,
  type RubberBandPreviewState,
  drawSlotAndConicPreview,
} from './sketchSlotAndConicPreview';
export {
  drawDimensionBadge,
  type RubberBandPreviewState,
} from './sketchSlotAndConicPreview';

/** 繪製動態橡皮筋預覽線 (Rubber-Band Preview) */
export function drawRubberBandPreview(
  ctx: CanvasRenderingContext2D,
  activeTool: string | null,
  cursor: Point2D,
  state: RubberBandPreviewState,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
) {
  const curScr = sketchToScreen(cursor);
  if (!curScr) return;

  ctx.save();
  ctx.strokeStyle = '#f59e0b'; // amber-500
  ctx.lineWidth = 1.5;
  ctx.setLineDash(state.isConstructionMode ? [6, 4] : [4, 4]);

  // 1. 直線 / 連續線相切弧預覽
  if (activeTool === 'LINE' && state.lineStart) {
    const sScr = sketchToScreen(state.lineStart);
    if (sScr) {
      if (state.polylineArcMode && state.polylineLastDir) {
        const arcData = tangentArcFromPointAndDir(state.lineStart, state.polylineLastDir, cursor);
        if (arcData) {
          ctx.beginPath();
          const pStart = {
            x: arcData.center.x + arcData.radius * Math.cos(arcData.startAngle),
            y: arcData.center.y + arcData.radius * Math.sin(arcData.startAngle),
          };
          const pStartScr = sketchToScreen(pStart);
          if (pStartScr) ctx.moveTo(pStartScr.x, pStartScr.y);

          const sweep = ((arcData.endAngle - arcData.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
          const steps = 32;

          for (let i = 1; i <= steps; i++) {
            const ang = arcData.startAngle + (effectiveSweep * i) / steps;
            const pt = {
              x: arcData.center.x + arcData.radius * Math.cos(ang),
              y: arcData.center.y + arcData.radius * Math.sin(ang),
            };
            const pScr = sketchToScreen(pt);
            if (pScr) ctx.lineTo(pScr.x, pScr.y);
          }
          ctx.stroke();

          const cScr = sketchToScreen(arcData.center);
          if (cScr) {
            ctx.beginPath();
            ctx.arc(cScr.x, cScr.y, 2.5, 0, Math.PI * 2);
            ctx.fillStyle = '#f59e0b';
            ctx.fill();
          }

          drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `R: ${arcData.radius.toFixed(1)} mm (相切弧模式 A)`);
        }
      } else {
        ctx.beginPath();
        ctx.moveTo(sScr.x, sScr.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.stroke();

        const len = Math.hypot(cursor.x - state.lineStart.x, cursor.y - state.lineStart.y);
        drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `${len.toFixed(1)} mm`);
      }
    }
  }

  // 2. 矩形預覽 (四種模式)
  if (activeTool === 'RECT') {
    if (state.rectMode === 'CORNER' && state.rectStart) {
      const sScr = sketchToScreen(state.rectStart);
      const c1 = sketchToScreen({ x: cursor.x, y: state.rectStart.y });
      const c2 = sketchToScreen({ x: state.rectStart.x, y: cursor.y });
      if (sScr && c1 && c2) {
        ctx.beginPath();
        ctx.moveTo(sScr.x, sScr.y);
        ctx.lineTo(c1.x, c1.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.lineTo(c2.x, c2.y);
        ctx.closePath();
        ctx.stroke();

        const w = Math.abs(cursor.x - state.rectStart.x);
        const h = Math.abs(cursor.y - state.rectStart.y);
        drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `${w.toFixed(1)} × ${h.toFixed(1)} mm`);
      }
    } else if (state.rectMode === 'CENTER' && state.rectStart) {
      const C = state.rectStart;
      const dx = Math.abs(cursor.x - C.x);
      const dy = Math.abs(cursor.y - C.y);
      const p1 = sketchToScreen({ x: C.x - dx, y: C.y - dy });
      const p2 = sketchToScreen({ x: C.x + dx, y: C.y - dy });
      const p3 = sketchToScreen({ x: C.x + dx, y: C.y + dy });
      const p4 = sketchToScreen({ x: C.x - dx, y: C.y + dy });
      if (p1 && p2 && p3 && p4) {
        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.lineTo(p3.x, p3.y);
        ctx.lineTo(p4.x, p4.y);
        ctx.closePath();
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p3.x, p3.y);
        ctx.moveTo(p2.x, p2.y);
        ctx.lineTo(p4.x, p4.y);
        ctx.stroke();

        drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `${(dx * 2).toFixed(1)} × ${(dy * 2).toFixed(1)} mm`);
      }
    } else if (state.rectMode === '3POINT' || state.rectMode === 'PARALLELOGRAM') {
      if (state.rect3Step === 1 && state.rect3Pt1) {
        const s1 = sketchToScreen(state.rect3Pt1);
        if (s1) {
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(curScr.x, curScr.y);
          ctx.stroke();
        }
      } else if (state.rect3Step === 2 && state.rect3Pt1 && state.rect3Pt2) {
        const p1 = state.rect3Pt1;
        const p2 = state.rect3Pt2;
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const len = Math.hypot(dx, dy);

        let p3: Point2D;
        let p4: Point2D;

        if (state.rectMode === 'PARALLELOGRAM') {
          p3 = cursor;
          const offX = cursor.x - p2.x;
          const offY = cursor.y - p2.y;
          p4 = { x: p1.x + offX, y: p1.y + offY };
        } else {
          if (len > 1e-4) {
            const ux = dx / len;
            const uy = dy / len;
            const nx = -uy;
            const ny = ux;
            const h = (cursor.x - p2.x) * nx + (cursor.y - p2.y) * ny;
            p3 = { x: p2.x + h * nx, y: p2.y + h * ny };
            p4 = { x: p1.x + h * nx, y: p1.y + h * ny };
          } else {
            p3 = cursor;
            p4 = cursor;
          }
        }

        const s1 = sketchToScreen(p1);
        const s2 = sketchToScreen(p2);
        const s3 = sketchToScreen(p3);
        const s4 = sketchToScreen(p4);
        if (s1 && s2 && s3 && s4) {
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(s2.x, s2.y);
          ctx.lineTo(s3.x, s3.y);
          ctx.lineTo(s4.x, s4.y);
          ctx.closePath();
          ctx.stroke();
        }
      }
    }
  }

  // 3. 圓形預覽 (CENTER / 3POINT)
  if (activeTool === 'CIRCLE') {
    if (state.circleMode === '3POINT') {
      if (state.circle3Step === 1 && state.circle3Pt1) {
        const s1 = sketchToScreen(state.circle3Pt1);
        if (s1) {
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(curScr.x, curScr.y);
          ctx.stroke();
        }
      } else if (state.circle3Step === 2 && state.circle3Pt1 && state.circle3Pt2) {
        const arcData = arcFromStartEndAndPoint(state.circle3Pt1, state.circle3Pt2, cursor);
        if (arcData) {
          ctx.beginPath();
          const SAMPLES = 48;
          for (let i = 0; i <= SAMPLES; i++) {
            const ang = (i * 2 * Math.PI) / SAMPLES;
            const pt = {
              x: arcData.center.x + arcData.radius * Math.cos(ang),
              y: arcData.center.y + arcData.radius * Math.sin(ang),
            };
            const scr = sketchToScreen(pt);
            if (scr) {
              if (i === 0) ctx.moveTo(scr.x, scr.y);
              else ctx.lineTo(scr.x, scr.y);
            }
          }
          ctx.closePath();
          ctx.stroke();
          drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `R: ${arcData.radius.toFixed(1)} mm`);
        }
      }
    } else if (state.circleCenter) {
      const radius = Math.hypot(cursor.x - state.circleCenter.x, cursor.y - state.circleCenter.y);
      const cScr = sketchToScreen(state.circleCenter);
      if (cScr && radius > 1e-4) {
        ctx.beginPath();
        const SAMPLES = 48;
        for (let i = 0; i <= SAMPLES; i++) {
          const ang = (i * 2 * Math.PI) / SAMPLES;
          const pt = {
            x: state.circleCenter.x + radius * Math.cos(ang),
            y: state.circleCenter.y + radius * Math.sin(ang),
          };
          const scr = sketchToScreen(pt);
          if (scr) {
            if (i === 0) ctx.moveTo(scr.x, scr.y);
            else ctx.lineTo(scr.x, scr.y);
          }
        }
        ctx.closePath();
        ctx.stroke();

        // 半徑導引線
        ctx.beginPath();
        ctx.moveTo(cScr.x, cScr.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.stroke();

        drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `R: ${radius.toFixed(1)} mm`);
      }
    }
  }

  // 4. 圓弧預覽
  if (activeTool === 'ARC') {
    if (state.arcMode === 'CENTER') {
      if (state.centerArcStep === 1 && state.centerArcCenter) {
        const cScr = sketchToScreen(state.centerArcCenter);
        if (cScr) {
          ctx.beginPath();
          ctx.moveTo(cScr.x, cScr.y);
          ctx.lineTo(curScr.x, curScr.y);
          ctx.stroke();
          const r = Math.hypot(cursor.x - state.centerArcCenter.x, cursor.y - state.centerArcCenter.y);
          drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `R: ${r.toFixed(1)} mm`);
        }
      } else if (state.centerArcStep === 2 && state.centerArcCenter && state.centerArcStart) {
        const C = state.centerArcCenter;
        const S = state.centerArcStart;
        const r = Math.hypot(S.x - C.x, S.y - C.y);
        const theta1 = Math.atan2(S.y - C.y, S.x - C.x);
        const theta2 = Math.atan2(cursor.y - C.y, cursor.x - C.x);
        const accum = state.centerArcAccumulatedAngle ?? 0;

        let startAngle: number;
        let endAngle: number;
        let isClockwise = false;

        if (Math.abs(accum) > 1e-4) {
          isClockwise = accum < 0;
        } else {
          let diff = Math.atan2(Math.sin(theta2 - theta1), Math.cos(theta2 - theta1));
          isClockwise = diff < 0;
        }

        if (isClockwise) {
          startAngle = theta2;
          endAngle = theta1;
        } else {
          startAngle = theta1;
          endAngle = theta2;
        }

        let sweep = ((endAngle - startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        if (sweep < 1e-4) sweep = 2 * Math.PI;

        const cScr = sketchToScreen(C);
        const sScr = sketchToScreen(S);
        if (cScr && sScr) {
          ctx.beginPath();
          ctx.moveTo(cScr.x, cScr.y);
          ctx.lineTo(sScr.x, sScr.y);
          ctx.moveTo(cScr.x, cScr.y);
          ctx.lineTo(curScr.x, curScr.y);
          ctx.stroke();

          ctx.beginPath();
          const pStart = { x: C.x + r * Math.cos(startAngle), y: C.y + r * Math.sin(startAngle) };
          const pStartScr = sketchToScreen(pStart);
          if (pStartScr) ctx.moveTo(pStartScr.x, pStartScr.y);

          const steps = 32;
          for (let i = 1; i <= steps; i++) {
            const ang = startAngle + (sweep * i) / steps;
            const pt = { x: C.x + r * Math.cos(ang), y: C.y + r * Math.sin(ang) };
            const pScr = sketchToScreen(pt);
            if (pScr) ctx.lineTo(pScr.x, pScr.y);
          }
          ctx.stroke();
          drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `R: ${r.toFixed(1)} mm`);
        }
      }
    } else if (state.arcMode === 'TANGENT') {
      if (state.tangentArcStep === 1 && state.tangentArcStart && state.tangentArcDir) {
        const arcData = tangentArcFromPointAndDir(state.tangentArcStart, state.tangentArcDir, cursor);
        if (arcData) {
          const sStart = sketchToScreen(state.tangentArcStart);
          if (sStart) {
            ctx.beginPath();
            ctx.moveTo(sStart.x, sStart.y);
            const sweep = ((arcData.endAngle - arcData.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
            const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
            const steps = 32;
            for (let i = 1; i <= steps; i++) {
              const ang = arcData.startAngle + (effectiveSweep * i) / steps;
              const pt = {
                x: arcData.center.x + arcData.radius * Math.cos(ang),
                y: arcData.center.y + arcData.radius * Math.sin(ang),
              };
              const ptScr = sketchToScreen(pt);
              if (ptScr) ctx.lineTo(ptScr.x, ptScr.y);
            }
            ctx.stroke();
            drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `R: ${arcData.radius.toFixed(1)} mm`);
          }
        }
      }
    } else {
      // 3POINT 弧預覽
      if (state.arcStep === 1 && state.arcStartPt) {
        const s1 = sketchToScreen(state.arcStartPt);
        if (s1) {
          ctx.beginPath();
          ctx.moveTo(s1.x, s1.y);
          ctx.lineTo(curScr.x, curScr.y);
          ctx.stroke();
        }
      } else if (state.arcStep === 2 && state.arcStartPt && state.arcEndPt) {
        const arcData = arcFromStartEndAndPoint(state.arcStartPt, state.arcEndPt, cursor);
        if (arcData) {
          const startPt = {
            x: arcData.center.x + arcData.radius * Math.cos(arcData.startAngle),
            y: arcData.center.y + arcData.radius * Math.sin(arcData.startAngle),
          };
          const sStart = sketchToScreen(startPt);
          if (sStart) {
            ctx.beginPath();
            ctx.moveTo(sStart.x, sStart.y);
            const sweep = ((arcData.endAngle - arcData.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
            const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
            const steps = 32;

            for (let i = 1; i <= steps; i++) {
              const ang = arcData.startAngle + (effectiveSweep * i) / steps;
              const pt = {
                x: arcData.center.x + arcData.radius * Math.cos(ang),
                y: arcData.center.y + arcData.radius * Math.sin(ang),
              };
              const ptScr = sketchToScreen(pt);
              if (ptScr) ctx.lineTo(ptScr.x, ptScr.y);
            }
            ctx.stroke();

            drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `R: ${arcData.radius.toFixed(1)} mm`);
          }
        }
      }
    }
  }

  // 4.5 正多邊形預覽
  if (activeTool === 'POLYGON' && state.polyCenter) {
    const C = state.polyCenter;
    const R = Math.hypot(cursor.x - C.x, cursor.y - C.y);
    const N = state.polygonSides;
    if (R > 1e-2 && N >= 3) {
      const theta0 = Math.atan2(cursor.y - C.y, cursor.x - C.x);
      const Rv = state.polygonMode === 'CIRCUMSCRIBED' ? R / Math.cos(Math.PI / N) : R;
      const startAngle = state.polygonMode === 'CIRCUMSCRIBED' ? theta0 - Math.PI / N : theta0;

      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const a = startAngle + (2 * Math.PI * i) / N;
        const pt = { x: C.x + Rv * Math.cos(a), y: C.y + Rv * Math.sin(a) };
        const scr = sketchToScreen(pt);
        if (scr) {
          if (i === 0) ctx.moveTo(scr.x, scr.y);
          else ctx.lineTo(scr.x, scr.y);
        }
      }
      ctx.closePath();
      ctx.stroke();

      const cScr = sketchToScreen(C);
      if (cScr && R > 1e-4) {
        ctx.beginPath();
        const SAMPLES = 36;
        for (let i = 0; i <= SAMPLES; i++) {
          const ang = (i * 2 * Math.PI) / SAMPLES;
          const pt = { x: C.x + R * Math.cos(ang), y: C.y + R * Math.sin(ang) };
          const scr = sketchToScreen(pt);
          if (scr) {
            if (i === 0) ctx.moveTo(scr.x, scr.y);
            else ctx.lineTo(scr.x, scr.y);
          }
        }
        ctx.closePath();
        ctx.stroke();

        ctx.beginPath();
        ctx.moveTo(cScr.x, cScr.y);
        ctx.lineTo(curScr.x, curScr.y);
        ctx.stroke();
      }

      drawDimensionBadge(ctx, curScr.x + 12, curScr.y + 12, `${N} 邊形 (R: ${R.toFixed(1)} mm)`);
    }
  }

  drawSlotAndConicPreview(ctx, activeTool, cursor, curScr, state, sketchToScreen);

  ctx.restore();
}

export { drawPatternPreview, drawTransformedEntityPath } from './sketchPatternPreview';


