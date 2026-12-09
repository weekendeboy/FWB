/**
 * 2D 草圖輪廓 SVG 匯出器 (升級支援圓錐曲線與 B-Spline)
 * File: FreeWebCad/src/io/svg/svgExporter.ts
 *
 * 輸出標準 SVG 1.1 向量圖檔，全面支援：
 * - LINE, CIRCLE, ARC, POINT, SLOT
 * - ELLIPSE: 輸出 <ellipse> 或高精度路徑
 * - ARC_OF_ELLIPSE: 輸出 <path d="M ... A rx ry ...">
 * - BSPLINE: 3 階 4 控制點輸出為高精度貝茲曲線 <path d="M ... C ...">，2 階 3 控制點輸出為 <path d="M ... Q ...">
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPointEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  Point2D,
} from '../../types/sketch';
import {
  ellipseArcStartPoint,
  ellipseArcEndPoint,
  evaluateBSpline,
} from '../../viewport/tools/PowerTrimTool';

export interface SvgExportOptions {
  padding?: number; // 邊距 (公釐 mm)，預設 5
  strokeWidth?: number; // 線寬 (公釐 mm)，預設 0.2
  strokeColor?: string; // 實線顏色，預設 '#000000'
  constructionColor?: string; // 建構線顏色，預設 '#64748b'
  includeConstruction?: boolean; // 是否包含建構輔助線 (預設 false)
  precision?: number; // 數值小數位數，預設 3
}

export class SvgExporter {
  /**
   * 將草圖圖元清單匯出為標準 1:1 公釐 (mm) 規格的 SVG 字串
   */
  public static exportSketch(
    entities: SketchEntity[] | Record<string, SketchEntity>,
    options?: SvgExportOptions
  ): string {
    const list = Array.isArray(entities) ? entities : Object.values(entities);

    const padding = options?.padding ?? 5;
    const strokeWidth = options?.strokeWidth ?? 0.2;
    const strokeColor = options?.strokeColor ?? '#000000';
    const constructionColor = options?.constructionColor ?? '#64748b';
    const includeConstruction = options?.includeConstruction ?? false;
    const precision = options?.precision ?? 3;

    const round = (val: number) => val.toFixed(precision);

    const activeEntities = list.filter((ent) => includeConstruction || !ent.isConstruction);

    if (activeEntities.length === 0) {
      return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="100mm" height="100mm" viewBox="0 0 100 100">',
        '</svg>',
      ].join('\n');
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    const expand = (pt: Point2D) => {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    };

    for (const ent of activeEntities) {
      switch (ent.type) {
        case 'LINE': {
          const l = ent as SketchLineEntity;
          expand(l.start);
          expand(l.end);
          break;
        }
        case 'CIRCLE': {
          const c = ent as SketchCircleEntity;
          expand({ x: c.center.x - c.radius, y: c.center.y - c.radius });
          expand({ x: c.center.x + c.radius, y: c.center.y + c.radius });
          break;
        }
        case 'ARC': {
          const a = ent as SketchArcEntity;
          const cx = a.center.x;
          const cy = a.center.y;
          const r = a.radius;

          expand({ x: cx + r * Math.cos(a.startAngle), y: cy + r * Math.sin(a.startAngle) });
          expand({ x: cx + r * Math.cos(a.endAngle), y: cy + r * Math.sin(a.endAngle) });

          const sweep = ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          const totalSweep = sweep === 0 ? 2 * Math.PI : sweep;
          const testAngles = [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2];
          for (const ang of testAngles) {
            const rel = ((ang - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
            if (rel <= totalSweep) {
              expand({ x: cx + r * Math.cos(ang), y: cy + r * Math.sin(ang) });
            }
          }
          break;
        }
        case 'POINT': {
          const p = ent as SketchPointEntity;
          expand(p.position);
          break;
        }
        case 'SLOT': {
          const s = ent as SketchSlotEntity;
          const r = s.radius;
          expand({ x: s.center1.x - r, y: s.center1.y - r });
          expand({ x: s.center1.x + r, y: s.center1.y + r });
          expand({ x: s.center2.x - r, y: s.center2.y - r });
          expand({ x: s.center2.x + r, y: s.center2.y + r });
          break;
        }
        case 'ELLIPSE': {
          const el = ent as SketchEllipseEntity;
          const maxR = Math.max(el.majorRadius, el.minorRadius);
          expand({ x: el.center.x - maxR, y: el.center.y - maxR });
          expand({ x: el.center.x + maxR, y: el.center.y + maxR });
          break;
        }
        case 'ARC_OF_ELLIPSE': {
          const elArc = ent as SketchArcOfEllipseEntity;
          const sp = ellipseArcStartPoint(elArc);
          const ep = ellipseArcEndPoint(elArc);
          expand(sp);
          expand(ep);
          const maxR = Math.max(elArc.majorRadius, elArc.minorRadius);
          expand({ x: elArc.center.x - maxR, y: elArc.center.y - maxR });
          expand({ x: elArc.center.x + maxR, y: elArc.center.y + maxR });
          break;
        }
        case 'BSPLINE': {
          const bsp = ent as SketchBSplineEntity;
          for (const p of bsp.poles) {
            expand(p);
          }
          break;
        }
      }
    }

    if (!isFinite(minX) || !isFinite(maxX) || !isFinite(minY) || !isFinite(maxY)) {
      minX = 0;
      maxX = 100;
      minY = 0;
      maxY = 100;
    }

    const cadX0 = minX - padding;
    const cadX1 = maxX + padding;
    const cadY0 = minY - padding;
    const cadY1 = maxY + padding;

    const width = Math.max(cadX1 - cadX0, 1);
    const height = Math.max(cadY1 - cadY0, 1);

    const toSvg = (p: Point2D): Point2D => ({
      x: p.x - cadX0,
      y: cadY1 - p.y,
    });

    const svgLines: string[] = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${round(width)}mm" height="${round(height)}mm" viewBox="0 0 ${round(width)} ${round(height)}">`,
    ];

    for (const ent of activeEntities) {
      const isConst = ent.isConstruction;
      const stroke = isConst ? constructionColor : strokeColor;
      const dash = isConst ? ' stroke-dasharray="1.5,1.5"' : '';

      switch (ent.type) {
        case 'LINE': {
          const l = ent as SketchLineEntity;
          const p1 = toSvg(l.start);
          const p2 = toSvg(l.end);
          svgLines.push(
            `  <line x1="${round(p1.x)}" y1="${round(p1.y)}" x2="${round(p2.x)}" y2="${round(p2.y)}" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} stroke-linecap="round" />`
          );
          break;
        }
        case 'CIRCLE': {
          const c = ent as SketchCircleEntity;
          const p = toSvg(c.center);
          svgLines.push(
            `  <circle cx="${round(p.x)}" cy="${round(p.y)}" r="${round(c.radius)}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} />`
          );
          break;
        }
        case 'ARC': {
          const a = ent as SketchArcEntity;
          const cx = a.center.x;
          const cy = a.center.y;
          const r = a.radius;

          const pStartCad = {
            x: cx + r * Math.cos(a.startAngle),
            y: cy + r * Math.sin(a.startAngle),
          };
          const pEndCad = {
            x: cx + r * Math.cos(a.endAngle),
            y: cy + r * Math.sin(a.endAngle),
          };

          const p1 = toSvg(pStartCad);
          const p2 = toSvg(pEndCad);

          const sweep = ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          const totalSweep = sweep === 0 ? 2 * Math.PI : sweep;
          const largeArc = totalSweep > Math.PI ? 1 : 0;

          svgLines.push(
            `  <path d="M ${round(p1.x)} ${round(p1.y)} A ${round(r)} ${round(r)} 0 ${largeArc} 0 ${round(p2.x)} ${round(p2.y)}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} stroke-linecap="round" />`
          );
          break;
        }
        case 'POINT': {
          const pt = ent as SketchPointEntity;
          const p = toSvg(pt.position);
          svgLines.push(
            `  <circle cx="${round(p.x)}" cy="${round(p.y)}" r="${round(strokeWidth * 1.5)}" fill="${stroke}" stroke="none" />`
          );
          break;
        }
        case 'SLOT': {
          const s = ent as SketchSlotEntity;
          const c1 = s.center1;
          const c2 = s.center2;
          const r = s.radius;
          const dx = c2.x - c1.x;
          const dy = c2.y - c1.y;
          const len = Math.hypot(dx, dy);

          if (len > 1e-4 && r > 1e-4) {
            const ang = Math.atan2(dy, dx);
            const pA = toSvg({ x: c1.x - r * Math.sin(ang), y: c1.y + r * Math.cos(ang) });
            const pB = toSvg({ x: c2.x - r * Math.sin(ang), y: c2.y + r * Math.cos(ang) });
            const pC = toSvg({ x: c2.x + r * Math.sin(ang), y: c2.y - r * Math.cos(ang) });
            const pD = toSvg({ x: c1.x + r * Math.sin(ang), y: c1.y - r * Math.cos(ang) });

            svgLines.push(
              `  <path d="M ${round(pA.x)} ${round(pA.y)} L ${round(pB.x)} ${round(pB.y)} A ${round(r)} ${round(r)} 0 0 0 ${round(pC.x)} ${round(pC.y)} L ${round(pD.x)} ${round(pD.y)} A ${round(r)} ${round(r)} 0 0 0 ${round(pA.x)} ${round(pA.y)} Z" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} stroke-linejoin="round" />`
            );
          }
          break;
        }
        case 'ELLIPSE': {
          const el = ent as SketchEllipseEntity;
          const c = toSvg(el.center);
          if (Math.abs(el.rotation) < 1e-4) {
            svgLines.push(
              `  <ellipse cx="${round(c.x)}" cy="${round(c.y)}" rx="${round(el.majorRadius)}" ry="${round(el.minorRadius)}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} />`
            );
          } else {
            const rotDeg = (-el.rotation * 180) / Math.PI;
            svgLines.push(
              `  <ellipse cx="${round(c.x)}" cy="${round(c.y)}" rx="${round(el.majorRadius)}" ry="${round(el.minorRadius)}" transform="rotate(${round(rotDeg)} ${round(c.x)} ${round(c.y)})" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} />`
            );
          }
          break;
        }
        case 'ARC_OF_ELLIPSE': {
          const elArc = ent as SketchArcOfEllipseEntity;
          const pStartCad = ellipseArcStartPoint(elArc);
          const pEndCad = ellipseArcEndPoint(elArc);
          const p1 = toSvg(pStartCad);
          const p2 = toSvg(pEndCad);

          const sweep = ((elArc.endAngle - elArc.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
          const totalSweep = sweep === 0 ? 2 * Math.PI : sweep;
          const largeArc = totalSweep > Math.PI ? 1 : 0;
          const rotDeg = (-elArc.rotation * 180) / Math.PI;

          svgLines.push(
            `  <path d="M ${round(p1.x)} ${round(p1.y)} A ${round(elArc.majorRadius)} ${round(elArc.minorRadius)} ${round(rotDeg)} ${largeArc} 0 ${round(p2.x)} ${round(p2.y)}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} stroke-linecap="round" />`
          );
          break;
        }
        case 'BSPLINE': {
          const bsp = ent as SketchBSplineEntity;
          if (bsp.degree === 3 && bsp.poles.length === 4) {
            const p0 = toSvg(bsp.poles[0]);
            const p1 = toSvg(bsp.poles[1]);
            const p2 = toSvg(bsp.poles[2]);
            const p3 = toSvg(bsp.poles[3]);
            svgLines.push(
              `  <path d="M ${round(p0.x)} ${round(p0.y)} C ${round(p1.x)} ${round(p1.y)}, ${round(p2.x)} ${round(p2.y)}, ${round(p3.x)} ${round(p3.y)}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} stroke-linecap="round" />`
            );
          } else if (bsp.degree === 2 && bsp.poles.length === 3) {
            const p0 = toSvg(bsp.poles[0]);
            const p1 = toSvg(bsp.poles[1]);
            const p2 = toSvg(bsp.poles[2]);
            svgLines.push(
              `  <path d="M ${round(p0.x)} ${round(p0.y)} Q ${round(p1.x)} ${round(p1.y)}, ${round(p2.x)} ${round(p2.y)}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} stroke-linecap="round" />`
            );
          } else {
            const steps = 32;
            const pts: Point2D[] = [];
            for (let s = 0; s <= steps; s++) {
              pts.push(toSvg(evaluateBSpline(bsp, s / steps)));
            }
            const d = `M ${round(pts[0].x)} ${round(pts[0].y)} ` + pts.slice(1).map((p) => `L ${round(p.x)} ${round(p.y)}`).join(' ');
            svgLines.push(
              `  <path d="${d}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}"${dash} stroke-linecap="round" />`
            );
          }
          break;
        }
        default:
          break;
      }
    }

    svgLines.push('</svg>');
    return svgLines.join('\n');
  }
}
