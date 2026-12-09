/**
 * SolidWorks 風格草圖圖元、格線與基準面座標軸繪圖渲染器
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchEntityRenderer.ts
 */

import {
  Point2D,
} from '../../types/sketch';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';

/** 繪製獨立點（各點具備獨立 beginPath 與 fill，避免多點被連接為多邊形或三角形） */

/** 繪製 2D 草圖像素格線 (次格線、主格線每 5 格加粗、原點軸心) */
export function drawSketchGrid(
  ctx: CanvasRenderingContext2D,
  _plane: SketchPlaneDefinition,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  screenToSketch: (sx: number, sy: number) => Point2D | null,
  dimensions: { width: number; height: number },
  gridSize = 10
) {
  if (gridSize <= 0) return;
  const p00 = screenToSketch(0, 0);
  const p10 = screenToSketch(dimensions.width, 0);
  const p01 = screenToSketch(0, dimensions.height);
  const p11 = screenToSketch(dimensions.width, dimensions.height);

  if (!p00 || !p10 || !p01 || !p11) return;

  const minX = Math.min(p00.x, p10.x, p01.x, p11.x);
  const maxX = Math.max(p00.x, p10.x, p01.x, p11.x);
  const minY = Math.min(p00.y, p10.y, p01.y, p11.y);
  const maxY = Math.max(p00.y, p10.y, p01.y, p11.y);

  if (!isFinite(minX) || !isFinite(maxX) || !isFinite(minY) || !isFinite(maxY)) return;

  let step = gridSize;
  const spanX = maxX - minX;
  const spanY = maxY - minY;

  // 自適應降採樣，避免相機拉遠時繪製超過 120 條格線造成掉幀
  if (spanX / step > 120 || spanY / step > 120) {
    const factor = Math.ceil(Math.max(spanX, spanY) / (120 * gridSize));
    step = gridSize * factor;
  }

  const startX = Math.floor(minX / step) * step;
  const endX = Math.ceil(maxX / step) * step;
  const startY = Math.floor(minY / step) * step;
  const endY = Math.ceil(maxY / step) * step;

  ctx.save();

  // 垂直格線 (X 常數)
  for (let x = startX; x <= endX; x += step) {
    const s1 = sketchToScreen({ x, y: minY - step });
    const s2 = sketchToScreen({ x, y: maxY + step });
    if (!s1 || !s2) continue;

    const isMajor = Math.round(x / gridSize) % 5 === 0;
    ctx.beginPath();
    ctx.moveTo(s1.x, s1.y);
    ctx.lineTo(s2.x, s2.y);
    if (isMajor) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1.0;
    } else {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.lineWidth = 0.5;
    }
    ctx.stroke();
  }

  // 水平格線 (Y 常數)
  for (let y = startY; y <= endY; y += step) {
    const s1 = sketchToScreen({ x: minX - step, y });
    const s2 = sketchToScreen({ x: maxX + step, y });
    if (!s1 || !s2) continue;

    const isMajor = Math.round(y / gridSize) % 5 === 0;
    ctx.beginPath();
    ctx.moveTo(s1.x, s1.y);
    ctx.lineTo(s2.x, s2.y);
    if (isMajor) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.lineWidth = 1.0;
    } else {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
      ctx.lineWidth = 0.5;
    }
    ctx.stroke();
  }

  ctx.restore();
}

/** 繪製草圖基準面的座標軸心 (X: 紅色箭頭, Y: 綠色箭頭, 原點: 空心雙向標記) */
export function drawSketchPlaneAxes(
  ctx: CanvasRenderingContext2D,
  _plane: SketchPlaneDefinition,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
) {
  const oScr = sketchToScreen({ x: 0, y: 0 });
  const xScr = sketchToScreen({ x: 40, y: 0 });
  const yScr = sketchToScreen({ x: 0, y: 40 });

  if (!oScr) return;

  ctx.save();

  // SolidWorks 標準草圖原點 Gizmo：空心紅圈標記，中心完全透明不遮蔽貫穿孔洞
  ctx.beginPath();
  ctx.arc(oScr.x, oScr.y, 4, 0, Math.PI * 2);
  ctx.strokeStyle = '#ef4444'; // red-500
  ctx.lineWidth = 1.5;
  ctx.stroke();

  // X 軸 (紅色空心雙向/指向箭頭)
  if (xScr) {
    const dx = xScr.x - oScr.x;
    const dy = xScr.y - oScr.y;
    const len = Math.hypot(dx, dy);
    if (len > 4) {
      const ux = dx / len;
      const uy = dy / len;
      const px = -uy;
      const py = ux;

      ctx.beginPath();
      ctx.moveTo(oScr.x + ux * 4, oScr.y + uy * 4);
      ctx.lineTo(xScr.x, xScr.y);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 箭頭
      const arrowLen = 6;
      const arrowWidth = 3;
      ctx.beginPath();
      ctx.moveTo(xScr.x, xScr.y);
      ctx.lineTo(xScr.x - arrowLen * ux + arrowWidth * px, xScr.y - arrowLen * uy + arrowWidth * py);
      ctx.moveTo(xScr.x, xScr.y);
      ctx.lineTo(xScr.x - arrowLen * ux - arrowWidth * px, xScr.y - arrowLen * uy - arrowWidth * py);
      ctx.stroke();

      ctx.fillStyle = '#ef4444';
      ctx.font = 'bold 10px monospace';
      ctx.fillText('X', xScr.x + 4, xScr.y + 3);
    }
  }

  // Y 軸 (綠色空心雙向/指向箭頭)
  if (yScr) {
    const dx = yScr.x - oScr.x;
    const dy = yScr.y - oScr.y;
    const len = Math.hypot(dx, dy);
    if (len > 4) {
      const ux = dx / len;
      const uy = dy / len;
      const px = -uy;
      const py = ux;

      ctx.beginPath();
      ctx.moveTo(oScr.x + ux * 4, oScr.y + uy * 4);
      ctx.lineTo(yScr.x, yScr.y);
      ctx.strokeStyle = '#22c55e'; // green-500
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 箭頭
      const arrowLen = 6;
      const arrowWidth = 3;
      ctx.beginPath();
      ctx.moveTo(yScr.x, yScr.y);
      ctx.lineTo(yScr.x - arrowLen * ux + arrowWidth * px, yScr.y - arrowLen * uy + arrowWidth * py);
      ctx.moveTo(yScr.x, yScr.y);
      ctx.lineTo(yScr.x - arrowLen * ux - arrowWidth * px, yScr.y - arrowLen * uy - arrowWidth * py);
      ctx.stroke();

      ctx.fillStyle = '#22c55e';
      ctx.font = 'bold 10px monospace';
      ctx.fillText('Y', yScr.x - 3, yScr.y - 4);
    }
  }

  ctx.restore();
}

/** 點到線段的二維距離 */
export function distToSegment(
  p: { x: number; y: number },
  v: { x: number; y: number },
  w: { x: number; y: number }
): number {
  const l2 = Math.hypot(v.x - w.x, v.y - w.y) ** 2;
  if (l2 === 0) return Math.hypot(p.x - v.x, p.y - v.y);
  let t = ((p.x - v.x) * (w.x - v.x) + (p.y - v.y) * (w.y - v.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (v.x + t * (w.x - v.x)), p.y - (v.y + t * (w.y - v.y)));
}


