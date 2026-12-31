/**
 * SolidWorks 風格草圖圖元、格線與基準面座標軸繪圖渲染器
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchEntityRenderer.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { evaluateBSplineSamples } from '../interaction/hitTest';

/** 繪製獨立點（各點具備獨立 beginPath 與 fill，避免多點被連接為多邊形或三角形） */
export {
  drawSketchGrid,
  drawSketchPlaneAxes,
  distToSegment,
} from './sketchGridAndAxesRenderer';

export function drawCanvasDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** 繪製選取的特徵頂點高亮 (SolidWorks 經典青藍色外環 + 白色內芯) */
export function drawHighlightVertex(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(x, y, 5.5, 0, Math.PI * 2);
  ctx.fillStyle = '#06b6d4'; // cyan-500
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x, y, 2.2, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.restore();
}

/** 繪製單一草圖圖元 (SolidWorks 經典色彩語意) */
export function drawEntity(
  ctx: CanvasRenderingContext2D,
  entity: SketchEntity,
  isSelected: boolean,
  selectedSubIndices: number[],
  solverStatus: string,
  isConflicting: boolean,
  isRedundant: boolean,
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null,
  isFullyDefinedPerEntity?: boolean
) {
  ctx.save();

  // 若僅選取該圖元的特定端點/圓心，圖元本體不呈現高亮，保持求解器原始狀態色
  const isBodySelected =
    isSelected && (selectedSubIndices.length === 0 || selectedSubIndices.includes(-1));

  // SolidWorks 經典色彩語意：
  // 1. 本體選取：青藍色 (#06b6d4)
  // 2. 建構線：淡石板灰 (#94a3b8) 虛線
  // 3. 衝突過定義：紅色 (#ef4444)
  // 4. 冗餘過定義：黃色 (#eab308)
  // 5. 完全定義：SolidWorks 經典工程深黑色 (#0f172a, 具備高對比底襯)
  // 6. 欠定義：SolidWorks 經典高亮藍色 (#3b82f6)
  let strokeColor: string;
  if (isBodySelected) {
    strokeColor = '#06b6d4';
  } else if (entity.isConstruction) {
    strokeColor = '#94a3b8';
  } else if (isConflicting) {
    strokeColor = '#ef4444';
  } else if (isRedundant) {
    strokeColor = '#eab308';
  } else if (isFullyDefinedPerEntity !== undefined ? isFullyDefinedPerEntity : solverStatus === 'FULLY_CONSTRAINED') {
    strokeColor = '#0f172a';
  } else {
    strokeColor = '#3b82f6';
  }

  const isFullyDefined = strokeColor === '#0f172a';
  ctx.strokeStyle = strokeColor;
  ctx.fillStyle = strokeColor;
  ctx.lineWidth = isBodySelected ? 2.5 : entity.isConstruction ? 1.5 : 2.0;

  if (entity.isConstruction) {
    ctx.setLineDash([6, 4]);
  } else {
    ctx.setLineDash([]);
  }

  // 完全定義 (黑色) 輔助高對比襯線函式
  const strokeWithUnderlay = () => {
    if (isFullyDefined) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
      ctx.lineWidth = 3.8;
      ctx.stroke();
      ctx.restore();
    }
    ctx.stroke();
  };

  if (entity.type === 'POINT') {
    const p = entity as SketchPointEntity;
    const pScr = sketchToScreen(p.position);
    if (pScr) {
      ctx.beginPath();
      ctx.arc(pScr.x, pScr.y, isSelected ? 4.5 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();
      if (isFullyDefined) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
      if (isSelected || selectedSubIndices.length > 0) {
        drawHighlightVertex(ctx, pScr.x, pScr.y);
      }
    }
  } else if (entity.type === 'LINE') {
    const l = entity as SketchLineEntity;
    const p1 = sketchToScreen(l.start);
    const p2 = sketchToScreen(l.end);
    if (p1 && p2) {
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      strokeWithUnderlay();

      // 端點小點
      ctx.setLineDash([]);
      drawCanvasDot(ctx, p1.x, p1.y, 3);
      drawCanvasDot(ctx, p2.x, p2.y, 3);

      // 選取端點專屬青藍色發光圓環
      if (selectedSubIndices.includes(0)) {
        drawHighlightVertex(ctx, p1.x, p1.y);
      }
      if (selectedSubIndices.includes(1)) {
        drawHighlightVertex(ctx, p2.x, p2.y);
      }
    }
  } else if (entity.type === 'CIRCLE') {
    const c = entity as SketchCircleEntity;
    const cScr = sketchToScreen(c.center);
    if (cScr) {
      // 沿圓周採樣 48 點進行 3D 空間投影，在斜視或透視旋轉時自然呈現為平滑透視橢圓
      ctx.beginPath();
      const SAMPLES = 48;
      let first = true;
      for (let i = 0; i <= SAMPLES; i++) {
        const ang = (i * 2 * Math.PI) / SAMPLES;
        const pt = {
          x: c.center.x + c.radius * Math.cos(ang),
          y: c.center.y + c.radius * Math.sin(ang),
        };
        const ptScr = sketchToScreen(pt);
        if (ptScr) {
          if (first) {
            ctx.moveTo(ptScr.x, ptScr.y);
            first = false;
          } else {
            ctx.lineTo(ptScr.x, ptScr.y);
          }
        }
      }
      ctx.closePath();
      strokeWithUnderlay();

      // 圓心指示點
      ctx.setLineDash([]);
      drawCanvasDot(ctx, cScr.x, cScr.y, 3);

      // 選取圓心專屬高亮
      if (selectedSubIndices.includes(2)) {
        drawHighlightVertex(ctx, cScr.x, cScr.y);
      }

      // 圓周專屬半徑調整把手 (subIndex = 3)，僅在圓被選取時顯著繪製，避免雜訊
      if (isSelected || selectedSubIndices.includes(3)) {
        const rHandleScr = sketchToScreen({ x: c.center.x + c.radius, y: c.center.y });
        if (rHandleScr) {
          const hs = 5;
          ctx.save();
          ctx.fillStyle = selectedSubIndices.includes(3) ? '#38bdf8' : '#0f172a';
          ctx.strokeStyle = '#38bdf8';
          ctx.lineWidth = 2;
          ctx.fillRect(rHandleScr.x - hs, rHandleScr.y - hs, hs * 2, hs * 2);
          ctx.strokeRect(rHandleScr.x - hs, rHandleScr.y - hs, hs * 2, hs * 2);
          ctx.restore();
        }
      }
    }
  } else if (entity.type === 'ARC') {
    const a = entity as SketchArcEntity;
    const cScr = sketchToScreen(a.center);
    const sp = arcStartPoint(a);
    const ep = arcEndPoint(a);
    const spScr = sketchToScreen(sp);
    const epScr = sketchToScreen(ep);

    if (cScr && spScr && epScr) {
      // 採樣 32 點平滑曲線繪製圓弧
      ctx.beginPath();
      ctx.moveTo(spScr.x, spScr.y);

      const sweep = ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
      const steps = 32;

      for (let i = 1; i <= steps; i++) {
        const ang = a.startAngle + (effectiveSweep * i) / steps;
        const pt = {
          x: a.center.x + a.radius * Math.cos(ang),
          y: a.center.y + a.radius * Math.sin(ang),
        };
        const ptScr = sketchToScreen(pt);
        if (ptScr) {
          ctx.lineTo(ptScr.x, ptScr.y);
        }
      }
      strokeWithUnderlay();

      // 端點與圓心標記 (各自獨立繪製填色，嚴防連接成三角形)
      ctx.setLineDash([]);
      drawCanvasDot(ctx, spScr.x, spScr.y, 3);
      drawCanvasDot(ctx, epScr.x, epScr.y, 3);

      // 圓弧圓心一級標記 (淺橘色十字錨點 + 中心圓點)
      ctx.save();
      ctx.strokeStyle = 'rgba(249, 115, 22, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cScr.x - 4, cScr.y);
      ctx.lineTo(cScr.x + 4, cScr.y);
      ctx.moveTo(cScr.x, cScr.y - 4);
      ctx.lineTo(cScr.x, cScr.y + 4);
      ctx.stroke();
      ctx.restore();
      drawCanvasDot(ctx, cScr.x, cScr.y, 2.5);

      // 選取特定端點/圓心高亮
      if (selectedSubIndices.includes(0)) {
        drawHighlightVertex(ctx, spScr.x, spScr.y);
      }
      if (selectedSubIndices.includes(1)) {
        drawHighlightVertex(ctx, epScr.x, epScr.y);
      }
      if (selectedSubIndices.includes(2)) {
        drawHighlightVertex(ctx, cScr.x, cScr.y);
      }
    }
  } else if (entity.type === 'SLOT') {
    const s = entity as SketchSlotEntity;
    const c1Scr = sketchToScreen(s.center1);
    const c2Scr = sketchToScreen(s.center2);

    if (c1Scr && c2Scr) {
      const dx = s.center2.x - s.center1.x;
      const dy = s.center2.y - s.center1.y;
      const ang = Math.atan2(dy, dx);
      const r = s.radius;

      // 槽口 4 個關鍵角隅點
      const p1 = { x: s.center1.x + r * Math.cos(ang + Math.PI / 2), y: s.center1.y + r * Math.sin(ang + Math.PI / 2) };
      const p2 = { x: s.center2.x + r * Math.cos(ang + Math.PI / 2), y: s.center2.y + r * Math.sin(ang + Math.PI / 2) };
      const p3 = { x: s.center2.x + r * Math.cos(ang - Math.PI / 2), y: s.center2.y + r * Math.sin(ang - Math.PI / 2) };
      const p4 = { x: s.center1.x + r * Math.cos(ang - Math.PI / 2), y: s.center1.y + r * Math.sin(ang - Math.PI / 2) };

      const s1 = sketchToScreen(p1);
      const s2 = sketchToScreen(p2);
      const s3 = sketchToScreen(p3);
      const s4 = sketchToScreen(p4);

      if (s1 && s2 && s3 && s4) {
        ctx.beginPath();
        ctx.moveTo(s1.x, s1.y);
        ctx.lineTo(s2.x, s2.y);

        // 圓頭 2 採樣弧
        for (let i = 1; i <= 16; i++) {
          const a = ang + Math.PI / 2 - (Math.PI * i) / 16;
          const arcPt = sketchToScreen({ x: s.center2.x + r * Math.cos(a), y: s.center2.y + r * Math.sin(a) });
          if (arcPt) ctx.lineTo(arcPt.x, arcPt.y);
        }

        ctx.lineTo(s4.x, s4.y);

        // 圓頭 1 採樣弧
        for (let i = 1; i <= 16; i++) {
          const a = ang - Math.PI / 2 - (Math.PI * i) / 16;
          const arcPt = sketchToScreen({ x: s.center1.x + r * Math.cos(a), y: s.center1.y + r * Math.sin(a) });
          if (arcPt) ctx.lineTo(arcPt.x, arcPt.y);
        }

        ctx.closePath();
        strokeWithUnderlay();

        // 中心線 (建構線)
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(c1Scr.x, c1Scr.y);
        ctx.lineTo(c2Scr.x, c2Scr.y);
        ctx.stroke();

        ctx.setLineDash([]);
        drawCanvasDot(ctx, c1Scr.x, c1Scr.y, 2.5);
        drawCanvasDot(ctx, c2Scr.x, c2Scr.y, 2.5);
      }
    }
  } else if (entity.type === 'ELLIPSE') {
    const el = entity as SketchEllipseEntity;
    const cScr = sketchToScreen(el.center);
    if (cScr) {
      const SAMPLES = 48;
      ctx.beginPath();
      const cosR = Math.cos(el.rotation);
      const sinR = Math.sin(el.rotation);
      let first = true;
      for (let i = 0; i <= SAMPLES; i++) {
        const t = (i * 2 * Math.PI) / SAMPLES;
        const u = el.majorRadius * Math.cos(t);
        const v = el.minorRadius * Math.sin(t);
        const pt = {
          x: el.center.x + u * cosR - v * sinR,
          y: el.center.y + u * sinR + v * cosR,
        };
        const ptScr = sketchToScreen(pt);
        if (ptScr) {
          if (first) {
            ctx.moveTo(ptScr.x, ptScr.y);
            first = false;
          } else {
            ctx.lineTo(ptScr.x, ptScr.y);
          }
        }
      }
      ctx.closePath();
      strokeWithUnderlay();

      // 繪製中心點
      ctx.setLineDash([]);
      drawCanvasDot(ctx, cScr.x, cScr.y, 3);
      if (selectedSubIndices.includes(0)) {
        drawHighlightVertex(ctx, cScr.x, cScr.y);
      }

      // 4 個極值頂點 (Quadrant points)
      const qAngles = [0, Math.PI, Math.PI / 2, (3 * Math.PI) / 2];
      qAngles.forEach((ang, idx) => {
        const subIdx = idx + 1;
        const u = el.majorRadius * Math.cos(ang);
        const v = el.minorRadius * Math.sin(ang);
        const qPt = {
          x: el.center.x + u * cosR - v * sinR,
          y: el.center.y + u * sinR + v * cosR,
        };
        const qScr = sketchToScreen(qPt);
        if (qScr) {
          if (isSelected) {
            drawCanvasDot(ctx, qScr.x, qScr.y, 2.5);
          }
          if (selectedSubIndices.includes(subIdx)) {
            drawHighlightVertex(ctx, qScr.x, qScr.y);
          }
        }
      });

      // 焦點 (Foci)
      if (el.majorRadius > el.minorRadius) {
        const cDist = Math.sqrt(el.majorRadius * el.majorRadius - el.minorRadius * el.minorRadius);
        const f1 = {
          x: el.center.x + cDist * cosR,
          y: el.center.y + cDist * sinR,
        };
        const f2 = {
          x: el.center.x - cDist * cosR,
          y: el.center.y - cDist * sinR,
        };
        const f1Scr = sketchToScreen(f1);
        const f2Scr = sketchToScreen(f2);
        if (f1Scr && isSelected) {
          drawCanvasDot(ctx, f1Scr.x, f1Scr.y, 2);
        }
        if (f2Scr && isSelected) {
          drawCanvasDot(ctx, f2Scr.x, f2Scr.y, 2);
        }
        if (f1Scr && selectedSubIndices.includes(5)) drawHighlightVertex(ctx, f1Scr.x, f1Scr.y);
        if (f2Scr && selectedSubIndices.includes(6)) drawHighlightVertex(ctx, f2Scr.x, f2Scr.y);
      }

      // 選取時繪製十字長短軸輔助中心線
      if (isSelected) {
        ctx.save();
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        const pMaj1 = sketchToScreen({
          x: el.center.x - el.majorRadius * cosR,
          y: el.center.y - el.majorRadius * sinR,
        });
        const pMaj2 = sketchToScreen({
          x: el.center.x + el.majorRadius * cosR,
          y: el.center.y + el.majorRadius * sinR,
        });
        const pMin1 = sketchToScreen({
          x: el.center.x + el.minorRadius * sinR,
          y: el.center.y - el.minorRadius * cosR,
        });
        const pMin2 = sketchToScreen({
          x: el.center.x - el.minorRadius * sinR,
          y: el.center.y + el.minorRadius * cosR,
        });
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
        ctx.restore();
      }
    }
  } else if (entity.type === 'ARC_OF_ELLIPSE') {
    const arcEl = entity as SketchArcOfEllipseEntity;
    const cScr = sketchToScreen(arcEl.center);
    if (cScr) {
      const SAMPLES = 36;
      const sweep = ((arcEl.endAngle - arcEl.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const effectiveSweep = sweep === 0 ? 2 * Math.PI : sweep;
      const cosR = Math.cos(arcEl.rotation);
      const sinR = Math.sin(arcEl.rotation);

      ctx.beginPath();
      let first = true;
      for (let i = 0; i <= SAMPLES; i++) {
        const t = arcEl.startAngle + (effectiveSweep * i) / SAMPLES;
        const u = arcEl.majorRadius * Math.cos(t);
        const v = arcEl.minorRadius * Math.sin(t);
        const pt = {
          x: arcEl.center.x + u * cosR - v * sinR,
          y: arcEl.center.y + u * sinR + v * cosR,
        };
        const ptScr = sketchToScreen(pt);
        if (ptScr) {
          if (first) {
            ctx.moveTo(ptScr.x, ptScr.y);
            first = false;
          } else {
            ctx.lineTo(ptScr.x, ptScr.y);
          }
        }
      }
      strokeWithUnderlay();

      const sp = {
        x: arcEl.center.x + arcEl.majorRadius * Math.cos(arcEl.startAngle) * cosR - arcEl.minorRadius * Math.sin(arcEl.startAngle) * sinR,
        y: arcEl.center.y + arcEl.majorRadius * Math.cos(arcEl.startAngle) * sinR + arcEl.minorRadius * Math.sin(arcEl.startAngle) * cosR,
      };
      const ep = {
        x: arcEl.center.x + arcEl.majorRadius * Math.cos(arcEl.endAngle) * cosR - arcEl.minorRadius * Math.sin(arcEl.endAngle) * sinR,
        y: arcEl.center.y + arcEl.majorRadius * Math.cos(arcEl.endAngle) * sinR + arcEl.minorRadius * Math.sin(arcEl.endAngle) * cosR,
      };
      const spScr = sketchToScreen(sp);
      const epScr = sketchToScreen(ep);
      ctx.setLineDash([]);
      if (spScr) drawCanvasDot(ctx, spScr.x, spScr.y, 3);
      if (epScr) drawCanvasDot(ctx, epScr.x, epScr.y, 3);
      drawCanvasDot(ctx, cScr.x, cScr.y, 2.5);

      if (selectedSubIndices.includes(0)) drawHighlightVertex(ctx, cScr.x, cScr.y);
      if (selectedSubIndices.includes(1) && spScr) drawHighlightVertex(ctx, spScr.x, spScr.y);
      if (selectedSubIndices.includes(2) && epScr) drawHighlightVertex(ctx, epScr.x, epScr.y);
    }
  } else if (entity.type === 'PARABOLA' || entity.type === 'ARC_OF_PARABOLA') {
    const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
    const cosR = Math.cos(par.rotation);
    const sinR = Math.sin(par.rotation);
    const p = par.focalLength;
    const startParam = ('startParam' in par && par.startParam !== undefined) ? par.startParam : -20;
    const endParam = ('endParam' in par && par.endParam !== undefined) ? par.endParam : 20;

    const SAMPLES = 36;
    ctx.beginPath();
    let first = true;
    for (let i = 0; i <= SAMPLES; i++) {
      const v = startParam + ((endParam - startParam) * i) / SAMPLES;
      const u = (v * v) / (4 * Math.max(1e-4, p));
      const pt = {
        x: par.vertex.x + u * cosR - v * sinR,
        y: par.vertex.y + u * sinR + v * cosR,
      };
      const ptScr = sketchToScreen(pt);
      if (ptScr) {
        if (first) {
          ctx.moveTo(ptScr.x, ptScr.y);
          first = false;
        } else {
          ctx.lineTo(ptScr.x, ptScr.y);
        }
      }
    }
    strokeWithUnderlay();

    const vScr = sketchToScreen(par.vertex);
    const fPt = {
      x: par.vertex.x + p * cosR,
      y: par.vertex.y + p * sinR,
    };
    const fScr = sketchToScreen(fPt);
    ctx.setLineDash([]);
    if (vScr) drawCanvasDot(ctx, vScr.x, vScr.y, 3);
    if (fScr && isSelected) drawCanvasDot(ctx, fScr.x, fScr.y, 2.5);
    if (vScr && selectedSubIndices.includes(0)) drawHighlightVertex(ctx, vScr.x, vScr.y);
    if (fScr && selectedSubIndices.includes(1)) drawHighlightVertex(ctx, fScr.x, fScr.y);
  } else if (entity.type === 'HYPERBOLA' || entity.type === 'ARC_OF_HYPERBOLA') {
    const hyp = entity as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
    const cosR = Math.cos(hyp.rotation);
    const sinR = Math.sin(hyp.rotation);
    const a = hyp.majorRadius;
    const b = hyp.minorRadius;
    const startParam = ('startParam' in hyp && hyp.startParam !== undefined) ? hyp.startParam : -1.5;
    const endParam = ('endParam' in hyp && hyp.endParam !== undefined) ? hyp.endParam : 1.5;

    const SAMPLES = 36;
    ctx.beginPath();
    let first = true;
    for (let i = 0; i <= SAMPLES; i++) {
      const t = startParam + ((endParam - startParam) * i) / SAMPLES;
      const u = a * Math.cosh(t);
      const v = b * Math.sinh(t);
      const pt = {
        x: hyp.center.x + u * cosR - v * sinR,
        y: hyp.center.y + u * sinR + v * cosR,
      };
      const ptScr = sketchToScreen(pt);
      if (ptScr) {
        if (first) {
          ctx.moveTo(ptScr.x, ptScr.y);
          first = false;
        } else {
          ctx.lineTo(ptScr.x, ptScr.y);
        }
      }
    }
    strokeWithUnderlay();
  } else if (entity.type === 'BSPLINE') {
    const bs = entity as SketchBSplineEntity;
    if (bs.poles && bs.poles.length >= 2) {
      const curveSamples = evaluateBSplineSamples(bs.poles, bs.degree, bs.knots, bs.periodic, 64);
      if (curveSamples.length > 1) {
        ctx.beginPath();
        let first = true;
        for (const pt of curveSamples) {
          const ptScr = sketchToScreen(pt);
          if (ptScr) {
            if (first) {
              ctx.moveTo(ptScr.x, ptScr.y);
              first = false;
            } else {
              ctx.lineTo(ptScr.x, ptScr.y);
            }
          }
        }
        strokeWithUnderlay();
      }

      const shouldShowPolygon = isSelected || bs.showControlPolygon !== false;
      if (shouldShowPolygon) {
        ctx.save();
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        let firstPoly = true;
        for (const pole of bs.poles) {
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
        ctx.restore();

        bs.poles.forEach((pole, idx) => {
          const scr = sketchToScreen(pole);
          if (scr) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(scr.x, scr.y, 3.5, 0, Math.PI * 2);
            ctx.fillStyle = selectedSubIndices.includes(idx) ? '#06b6d4' : '#ffffff';
            ctx.fill();
            ctx.strokeStyle = '#3b82f6';
            ctx.lineWidth = 1.5;
            ctx.stroke();
            ctx.restore();

            if (selectedSubIndices.includes(idx)) {
              drawHighlightVertex(ctx, scr.x, scr.y);
            }
          }
        });
      } else {
        const pFirst = sketchToScreen(bs.poles[0]);
        const pLast = sketchToScreen(bs.poles[bs.poles.length - 1]);
        ctx.setLineDash([]);
        if (pFirst) drawCanvasDot(ctx, pFirst.x, pFirst.y, 3);
        if (pLast) drawCanvasDot(ctx, pLast.x, pLast.y, 3);
      }
    }
  }

  ctx.restore();
}

