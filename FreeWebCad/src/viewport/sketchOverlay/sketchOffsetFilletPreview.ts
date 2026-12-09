/**
 * 草圖 Offset 與 Fillet/Chamfer 工具之動態 Canvas 預覽
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchOffsetFilletPreview.ts
 */

import { Point2D } from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { OffsetPreviewConfig } from '../tools/OffsetEntitiesTool';
import { FilletChamferPreviewState } from '../tools/FilletChamferTool';

/**
 * 繪製投影至螢幕座標之 2D 圓弧或整圓折線
 */
export function strokeProjectedArc(
  ctx: CanvasRenderingContext2D,
  center: Point2D,
  radius: number,
  startAngle: number,
  sweepAngle: number,
  sketchToScreen: (pt: Point2D) => { x: number; y: number } | null,
  steps = 48
): void {
  if (radius <= 1e-6) return;
  let started = false;
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const ang = startAngle + (sweepAngle * i) / steps;
    const sp = sketchToScreen({
      x: center.x + radius * Math.cos(ang),
      y: center.y + radius * Math.sin(ang),
    });
    if (!sp) continue;
    if (!started) {
      ctx.moveTo(sp.x, sp.y);
      started = true;
    } else {
      ctx.lineTo(sp.x, sp.y);
    }
  }
  if (started) {
    ctx.stroke();
  }
}

/**
 * 繪製草圖等距 (OFFSET) 半透明黃色即時預覽輪廓 (P3-02)
 */
export function drawOffsetPreview(
  ctx: CanvasRenderingContext2D,
  config: OffsetPreviewConfig,
  sketchToScreen: (pt: Point2D) => { x: number; y: number } | null
): void {
  if (!config.previewEntities || config.previewEntities.length === 0) return;

  ctx.save();
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.9)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  for (const ent of config.previewEntities) {
    if (ent.type === 'LINE') {
      const s1 = sketchToScreen(ent.start);
      const s2 = sketchToScreen(ent.end);
      if (!s1 || !s2) continue;
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.stroke();
    } else if (ent.type === 'ARC') {
      let sweep = ent.endAngle - ent.startAngle;
      while (sweep <= 0) sweep += Math.PI * 2;
      while (sweep > Math.PI * 2 + 1e-6) sweep -= Math.PI * 2;
      const steps = Math.max(16, Math.ceil((sweep / (Math.PI * 2)) * 64));
      strokeProjectedArc(ctx, ent.center, ent.radius, ent.startAngle, sweep, sketchToScreen, steps);
    } else if (ent.type === 'CIRCLE') {
      strokeProjectedArc(ctx, ent.center, ent.radius, 0, Math.PI * 2, sketchToScreen, 64);
    } else if (ent.type === 'SLOT') {
      const dx = ent.center2.x - ent.center1.x;
      const dy = ent.center2.y - ent.center1.y;
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) {
        strokeProjectedArc(ctx, ent.center1, ent.radius, 0, Math.PI * 2, sketchToScreen, 64);
      } else {
        const baseAngle = Math.atan2(dy, dx);
        const nx = (-dy / len) * ent.radius;
        const ny = (dx / len) * ent.radius;
        const sTop1 = sketchToScreen({ x: ent.center1.x + nx, y: ent.center1.y + ny });
        const sTop2 = sketchToScreen({ x: ent.center2.x + nx, y: ent.center2.y + ny });
        const sBot1 = sketchToScreen({ x: ent.center1.x - nx, y: ent.center1.y - ny });
        const sBot2 = sketchToScreen({ x: ent.center2.x - nx, y: ent.center2.y - ny });
        if (sTop1 && sTop2) {
          ctx.beginPath();
          ctx.moveTo(sTop1.x, sTop1.y);
          ctx.lineTo(sTop2.x, sTop2.y);
          ctx.stroke();
        }
        if (sBot1 && sBot2) {
          ctx.beginPath();
          ctx.moveTo(sBot1.x, sBot1.y);
          ctx.lineTo(sBot2.x, sBot2.y);
          ctx.stroke();
        }
        strokeProjectedArc(ctx, ent.center1, ent.radius, baseAngle + Math.PI / 2, Math.PI, sketchToScreen, 32);
        strokeProjectedArc(ctx, ent.center2, ent.radius, baseAngle - Math.PI / 2, Math.PI, sketchToScreen, 32);
      }
    }
  }

  ctx.restore();
}

/**
 * 繪製草圖圓角 / 倒角 (FILLET / CHAMFER) 半透明黃色即時預覽與游標旁失敗提示 (P3-01)
 */
export function drawFilletChamferPreview(
  ctx: CanvasRenderingContext2D,
  preview: FilletChamferPreviewState,
  sketchToScreen: (pt: Point2D) => { x: number; y: number } | null
): void {
  ctx.save();

  // 1. 繪製修剪/延伸後之預覽曲線虛線
  if (preview.trimmedEntities && preview.trimmedEntities.length > 0) {
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.55)';
    ctx.lineWidth = 1.75;
    ctx.setLineDash([4, 4]);
    for (const te of preview.trimmedEntities) {
      if (te.type === 'LINE') {
        const s1 = sketchToScreen(te.start);
        const s2 = sketchToScreen(te.end);
        if (!s1 || !s2) continue;
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);
        ctx.stroke();
      } else if (te.type === 'ARC') {
        let sweep = te.endAngle - te.startAngle;
        while (sweep <= 0) sweep += Math.PI * 2;
        while (sweep > Math.PI * 2 + 1e-6) sweep -= Math.PI * 2;
        const steps = Math.max(16, Math.ceil((sweep / (Math.PI * 2)) * 64));
        strokeProjectedArc(ctx, te.center, te.radius, te.startAngle, sweep, sketchToScreen, steps);
      }
    }
  }

  // 2. 繪製圓角弧或倒角線本體 (高亮黃色)
  ctx.strokeStyle = 'rgba(250, 204, 21, 0.95)';
  ctx.fillStyle = 'rgba(250, 204, 21, 0.95)';
  ctx.lineWidth = 2.5;
  ctx.setLineDash([]);

  if (preview.newArc) {
    let sweep = preview.newArc.endAngle - preview.newArc.startAngle;
    while (sweep <= 0) sweep += Math.PI * 2;
    while (sweep > Math.PI * 2 + 1e-6) sweep -= Math.PI * 2;
    const steps = Math.max(16, Math.ceil((sweep / (Math.PI * 2)) * 64));
    strokeProjectedArc(
      ctx,
      preview.newArc.center,
      preview.newArc.radius,
      preview.newArc.startAngle,
      sweep,
      sketchToScreen,
      steps
    );
    const sp = sketchToScreen(arcStartPoint(preview.newArc));
    const ep = sketchToScreen(arcEndPoint(preview.newArc));
    for (const pt of [sp, ep]) {
      if (!pt) continue;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (preview.newChamferLine) {
    const s1 = sketchToScreen(preview.newChamferLine.start);
    const s2 = sketchToScreen(preview.newChamferLine.end);
    if (s1 && s2) {
      ctx.beginPath();
      ctx.moveTo(s1.x, s1.y);
      ctx.lineTo(s2.x, s2.y);
      ctx.stroke();
      for (const pt of [s1, s2]) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // 3. 若參數不合法導致無法生成，於游標旁顯示明確紅色提示氣泡
  if (preview.errorReason && preview.cursorPoint) {
    const sc = sketchToScreen(preview.cursorPoint);
    if (sc) {
      const msg = `! ${preview.errorReason}`;
      ctx.font = '11px "Inter", "Microsoft JhengHei", sans-serif';
      const textWidth = ctx.measureText(msg).width;
      const boxX = sc.x + 14;
      const boxY = sc.y - 26;
      const boxW = textWidth + 14;
      const boxH = 20;

      ctx.fillStyle = 'rgba(127, 29, 29, 0.92)';
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.95)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#fecaca';
      ctx.textBaseline = 'middle';
      ctx.fillText(msg, boxX + 7, boxY + boxH / 2);
    }
  }

  ctx.restore();
}
