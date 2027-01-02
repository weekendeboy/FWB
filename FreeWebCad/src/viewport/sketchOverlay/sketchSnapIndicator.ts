/**
 * SolidWorks 風格智慧吸附指標視覺化 (Snap Indicator)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchSnapIndicator.ts
 */

import { Point2D } from '../../types/sketch';
import { SnapInference, SnapType } from '../../store/useSketchStore';

/** 繪製指標吸附標記 (Snap Indicator) */
export function drawSnapIndicator(
  ctx: CanvasRenderingContext2D,
  snap: SnapInference,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null
) {
  const scr = sketchToScreen(snap.point);
  if (!scr) return;

  ctx.save();

  // 若有幾何推論導引虛線 (水平/垂直線)
  if (snap.guideLine) {
    const g1 = sketchToScreen({ x: snap.guideLine.x1, y: snap.guideLine.y1 });
    const g2 = sketchToScreen({ x: snap.guideLine.x2, y: snap.guideLine.y2 });
    if (g1 && g2) {
      ctx.beginPath();
      ctx.setLineDash([5, 5]);
      ctx.moveTo(g1.x, g1.y);
      ctx.lineTo(g2.x, g2.y);
      ctx.strokeStyle = '#eab308'; // yellow-500
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
  }

  ctx.setLineDash([]);
  ctx.strokeStyle = '#22c55e'; // green-500
  ctx.fillStyle = '#22c55e';
  ctx.lineWidth = 1.8;

  const size = 6;

  switch (snap.type) {
    case 'ENDPOINT':
      // 綠色方框 (Square)
      ctx.strokeRect(scr.x - size, scr.y - size, size * 2, size * 2);
      break;
    case 'MIDPOINT':
      // 綠色三角形 (Triangle)
      ctx.beginPath();
      ctx.moveTo(scr.x, scr.y - size);
      ctx.lineTo(scr.x + size, scr.y + size);
      ctx.lineTo(scr.x - size, scr.y + size);
      ctx.closePath();
      ctx.stroke();
      break;
    case 'CENTER':
      // 綠色圓形
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, size, 0, Math.PI * 2);
      ctx.stroke();
      break;
    case 'ORIGIN': {
      // 醒目橘黃雙環 + 十字準星 + 中心實點，明確區別於一般圓心
      const outerR = size + 4;
      const crossR = size + 7;
      ctx.strokeStyle = '#f97316'; // orange-500
      ctx.fillStyle = '#f97316';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, outerR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(scr.x - crossR, scr.y);
      ctx.lineTo(scr.x + crossR, scr.y);
      ctx.moveTo(scr.x, scr.y - crossR);
      ctx.lineTo(scr.x, scr.y + crossR);
      ctx.stroke();
      ctx.font = 'bold 10px sans-serif';
      ctx.textBaseline = 'top';
      ctx.textAlign = 'left';
      ctx.fillText('原點', scr.x + outerR + 4, scr.y + 3);
      break;
    }
    case 'QUADRANT':
      // SolidWorks 經典黃色菱形 + 十字記號
      ctx.strokeStyle = '#eab308'; // yellow-500
      ctx.fillStyle = '#eab308';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(scr.x, scr.y - size);
      ctx.lineTo(scr.x + size, scr.y);
      ctx.lineTo(scr.x, scr.y + size);
      ctx.lineTo(scr.x - size, scr.y);
      ctx.closePath();
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(scr.x - size, scr.y);
      ctx.lineTo(scr.x + size, scr.y);
      ctx.moveTo(scr.x, scr.y - size);
      ctx.lineTo(scr.x, scr.y + size);
      ctx.stroke();
      break;
    case 'ON_ENTITY':
      // SolidWorks 沙漏 / 貼合圓點記號
      ctx.strokeStyle = '#eab308';
      ctx.fillStyle = '#eab308';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(scr.x - size, scr.y - size);
      ctx.lineTo(scr.x + size, scr.y - size);
      ctx.lineTo(scr.x - size, scr.y + size);
      ctx.lineTo(scr.x + size, scr.y + size);
      ctx.closePath();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(scr.x, scr.y, 2.5, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'GRID':
      ctx.strokeStyle = '#38bdf8'; // sky-400
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(scr.x - 5, scr.y);
      ctx.lineTo(scr.x + 5, scr.y);
      ctx.moveTo(scr.x, scr.y - 5);
      ctx.lineTo(scr.x, scr.y + 5);
      ctx.stroke();
      break;
    case 'TANGENT':
      ctx.strokeStyle = '#22c55e';
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, size, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('T', scr.x, scr.y);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';
      break;
    case 'PERPENDICULAR':
      ctx.strokeStyle = '#22c55e';
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, size, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = 'bold 10px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⊥', scr.x, scr.y);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';
      break;
    case 'PARALLEL':
      ctx.strokeStyle = '#22c55e';
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, size, 0, Math.PI * 2);
      ctx.stroke();
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('//', scr.x, scr.y);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';
      break;
    case 'FOCUS':
      // SolidWorks 焦點十字星標記
      ctx.strokeStyle = '#f97316'; // orange-500
      ctx.fillStyle = '#f97316';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(scr.x - size, scr.y);
      ctx.lineTo(scr.x + size, scr.y);
      ctx.moveTo(scr.x, scr.y - size);
      ctx.lineTo(scr.x, scr.y + size);
      ctx.stroke();
      break;
    case 'CONTROL_POINT':
      // B-Spline 控制頂點 (白色填充圓點 + 藍色邊框)
      ctx.strokeStyle = '#3b82f6'; // blue-500
      ctx.fillStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
    case 'HORIZONTAL':
    case 'VERTICAL':
    default:
      ctx.beginPath();
      ctx.arc(scr.x, scr.y, 4, 0, Math.PI * 2);
      ctx.fill();
      break;
  }

  // 吸附文字標籤
  ctx.font = '10px sans-serif';
  ctx.fillStyle = snap.type === 'QUADRANT' || snap.type === 'ON_ENTITY' || snap.type === 'FOCUS' ? '#facc15' : '#4ade80';
  const labelMap: Record<SnapType, string> = {
    ENDPOINT: '端點 (Endpoint)',
    MIDPOINT: '中點 (Midpoint)',
    CENTER: '圓心 (Center)',
    ORIGIN: '原點 (Origin)',
    HORIZONTAL: '水平 (Horizontal)',
    VERTICAL: '垂直 (Vertical)',
    INTERSECTION: '交點 (Intersection)',
    GRID: '網格 (Grid)',
    ON_ENTITY: 'On Entity',
    QUADRANT: 'Quadrant',
    FOCUS: '焦點 (Focus)',
    CONTROL_POINT: '控制點 (Control Point)',
    TANGENT: '相切 (Tangent)',
    PERPENDICULAR: '垂直 (Perpendicular)',
    PARALLEL: '平行 (Parallel)',
  };
  const extraDesc =
    snap.type === 'ON_ENTITY'
      ? snap.guideHorizontal
        ? ' + 水平'
        : snap.guideVertical
        ? ' + 垂直'
        : ''
      : '';
  ctx.fillText((labelMap[snap.type] || '') + extraDesc, scr.x + 8, scr.y - 8);

  ctx.restore();
}

/** 繪製懸空開放端點琥珀色警示圓圈 (Amber Ring，附十字標記) */
export function drawOpenVertexWarning(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  // 1. 琥珀色半透明發光光暈
  ctx.beginPath();
  ctx.arc(x, y, 7.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(245, 158, 11, 0.25)';
  ctx.fill();

  // 2. 琥珀色發光外圈
  ctx.beginPath();
  ctx.arc(x, y, 7.5, 0, Math.PI * 2);
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 3. 內附精準十字標記 (Crosshair)
  ctx.beginPath();
  ctx.moveTo(x - 4, y);
  ctx.lineTo(x + 4, y);
  ctx.moveTo(x, y - 4);
  ctx.lineTo(x, y + 4);
  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();
}

/** 繪製自相交異常紅色警示標記 */
export function drawSelfIntersectionWarning(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  // 1. 紅色半透明外圈光暈
  ctx.beginPath();
  ctx.arc(x, y, 6.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
  ctx.fill();

  // 2. 紅色警示外圈
  ctx.beginPath();
  ctx.arc(x, y, 6.5, 0, Math.PI * 2);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 3. 內附紅色 X 標記
  ctx.beginPath();
  ctx.moveTo(x - 3.5, y - 3.5);
  ctx.lineTo(x + 3.5, y + 3.5);
  ctx.moveTo(x + 3.5, y - 3.5);
  ctx.lineTo(x - 3.5, y + 3.5);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.restore();
}

