/**
 * 2D 草圖輪廓 DXF 匯出器 (支援 R12/2000/2004+ 圓錐曲線與 B-Spline)
 * File: FreeWebCad/src/io/dxf/dxfExporter.ts
 *
 * 輸出標準 AutoCAD DXF 格式，全面支援：
 * - LINE, CIRCLE, ARC, POINT, SLOT
 * - ELLIPSE 與 ARC_OF_ELLIPSE: 輸出完整中心點 (10/20)、主軸向量 (11/21)、短長軸比率 (40)、起訖弧度 (41/42)
 * - BSPLINE: 輸出完整 SPLINE 區段，包含階數 (71)、節點數 (72)、控制點數 (73)、節點向量 (40)、控制點 (10/20) 與權重 (41)
 * 支援建構線過濾或獨立 CONSTRUCTION 圖層隔離。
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
} from '../../types/sketch';

export interface DxfExportOptions {
  layerName?: string;
  includeConstruction?: boolean;
  separateConstructionLayer?: boolean;
}

function getClampedKnots(degree: number, numPoles: number, customKnots?: number[]): number[] {
  if (customKnots && customKnots.length === numPoles + degree + 1) {
    return customKnots;
  }
  const knots: number[] = [];
  const m = numPoles + degree + 1;
  const numInternal = m - 2 * (degree + 1);
  for (let i = 0; i <= degree; i++) knots.push(0);
  for (let i = 1; i <= numInternal; i++) knots.push(i / (numInternal + 1));
  for (let i = 0; i <= degree; i++) knots.push(1);
  return knots;
}

export class DxfExporter {
  /**
   * 將草圖圖元清單匯出為 ASCII DXF 字串
   * @param entities 圖元陣列或字典
   * @param optionsOrLayer 圖層名稱字串或匯出選項物件
   */
  public static exportSketch(
    entities: SketchEntity[] | Record<string, SketchEntity>,
    optionsOrLayer: string | DxfExportOptions = '0'
  ): string {
    const list = Array.isArray(entities) ? entities : Object.values(entities);

    let defaultLayer = '0';
    let includeConstruction = false;
    let separateConstructionLayer = false;

    if (typeof optionsOrLayer === 'string') {
      defaultLayer = optionsOrLayer || '0';
    } else if (optionsOrLayer && typeof optionsOrLayer === 'object') {
      defaultLayer = optionsOrLayer.layerName || '0';
      includeConstruction = optionsOrLayer.includeConstruction ?? false;
      separateConstructionLayer = optionsOrLayer.separateConstructionLayer ?? false;
    }

    const lines: string[] = [
      '0', 'SECTION',
      '2', 'HEADER',
      '9', '$ACADVER',
      '1', 'AC1015', // AutoCAD 2000 完整支援 ELLIPSE 與 SPLINE
      '0', 'ENDSEC',
      '0', 'SECTION',
      '2', 'TABLES',
      '0', 'TABLE',
      '2', 'LAYER',
      '70', '2',
      '0', 'LAYER',
      '2', defaultLayer,
      '70', '0',
      '62', '7',
      '6', 'CONTINUOUS',
    ];

    if (separateConstructionLayer) {
      lines.push(
        '0', 'LAYER',
        '2', 'CONSTRUCTION',
        '70', '0',
        '62', '1',
        '6', 'DASHED'
      );
    }

    lines.push(
      '0', 'ENDTAB',
      '0', 'ENDSEC',
      '0', 'SECTION',
      '2', 'ENTITIES'
    );

    for (const ent of list) {
      let currentLayer = defaultLayer;
      if (ent.isConstruction) {
        if (separateConstructionLayer) {
          currentLayer = 'CONSTRUCTION';
        } else if (!includeConstruction) {
          continue;
        }
      }

      switch (ent.type) {
        case 'LINE': {
          const l = ent as SketchLineEntity;
          lines.push(
            '0', 'LINE',
            '8', currentLayer,
            '10', l.start.x.toFixed(6),
            '20', l.start.y.toFixed(6),
            '30', '0.0',
            '11', l.end.x.toFixed(6),
            '21', l.end.y.toFixed(6),
            '31', '0.0'
          );
          break;
        }
        case 'CIRCLE': {
          const c = ent as SketchCircleEntity;
          lines.push(
            '0', 'CIRCLE',
            '8', currentLayer,
            '10', c.center.x.toFixed(6),
            '20', c.center.y.toFixed(6),
            '30', '0.0',
            '40', c.radius.toFixed(6)
          );
          break;
        }
        case 'ARC': {
          const a = ent as SketchArcEntity;
          let startDeg = (a.startAngle * 180) / Math.PI;
          let endDeg = (a.endAngle * 180) / Math.PI;
          while (startDeg < 0) startDeg += 360;
          while (endDeg < 0) endDeg += 360;

          lines.push(
            '0', 'ARC',
            '8', currentLayer,
            '10', a.center.x.toFixed(6),
            '20', a.center.y.toFixed(6),
            '30', '0.0',
            '40', a.radius.toFixed(6),
            '50', startDeg.toFixed(6),
            '51', endDeg.toFixed(6)
          );
          break;
        }
        case 'POINT': {
          const p = ent as SketchPointEntity;
          lines.push(
            '0', 'POINT',
            '8', currentLayer,
            '10', p.position.x.toFixed(6),
            '20', p.position.y.toFixed(6),
            '30', '0.0'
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
            const pA = { x: c1.x - r * Math.sin(ang), y: c1.y + r * Math.cos(ang) };
            const pB = { x: c2.x - r * Math.sin(ang), y: c2.y + r * Math.cos(ang) };
            const pC = { x: c2.x + r * Math.sin(ang), y: c2.y - r * Math.cos(ang) };
            const pD = { x: c1.x + r * Math.sin(ang), y: c1.y - r * Math.cos(ang) };

            lines.push(
              '0', 'LINE',
              '8', currentLayer,
              '10', pA.x.toFixed(6),
              '20', pA.y.toFixed(6),
              '30', '0.0',
              '11', pB.x.toFixed(6),
              '21', pB.y.toFixed(6),
              '31', '0.0'
            );
            lines.push(
              '0', 'LINE',
              '8', currentLayer,
              '10', pC.x.toFixed(6),
              '20', pC.y.toFixed(6),
              '30', '0.0',
              '11', pD.x.toFixed(6),
              '21', pD.y.toFixed(6),
              '31', '0.0'
            );

            let a1StartDeg = ((ang - Math.PI / 2) * 180) / Math.PI;
            let a1EndDeg = ((ang + Math.PI / 2) * 180) / Math.PI;
            while (a1StartDeg < 0) a1StartDeg += 360;
            while (a1EndDeg < 0) a1EndDeg += 360;

            let a2StartDeg = ((ang + Math.PI / 2) * 180) / Math.PI;
            let a2EndDeg = ((ang + (Math.PI * 3) / 2) * 180) / Math.PI;
            while (a2StartDeg < 0) a2StartDeg += 360;
            while (a2EndDeg < 0) a2EndDeg += 360;

            lines.push(
              '0', 'ARC',
              '8', currentLayer,
              '10', c2.x.toFixed(6),
              '20', c2.y.toFixed(6),
              '30', '0.0',
              '40', r.toFixed(6),
              '50', a1StartDeg.toFixed(6),
              '51', a1EndDeg.toFixed(6)
            );
            lines.push(
              '0', 'ARC',
              '8', currentLayer,
              '10', c1.x.toFixed(6),
              '20', c1.y.toFixed(6),
              '30', '0.0',
              '40', r.toFixed(6),
              '50', a2StartDeg.toFixed(6),
              '51', a2EndDeg.toFixed(6)
            );
          }
          break;
        }
        case 'ELLIPSE': {
          const el = ent as SketchEllipseEntity;
          const mx = el.majorRadius * Math.cos(el.rotation);
          const my = el.majorRadius * Math.sin(el.rotation);
          const ratio = el.majorRadius > 1e-6 ? el.minorRadius / el.majorRadius : 1.0;

          lines.push(
            '0', 'ELLIPSE',
            '8', currentLayer,
            '10', el.center.x.toFixed(6),
            '20', el.center.y.toFixed(6),
            '30', '0.0',
            '11', mx.toFixed(6),
            '21', my.toFixed(6),
            '31', '0.0',
            '40', ratio.toFixed(6),
            '41', '0.000000',
            '42', (2 * Math.PI).toFixed(6)
          );
          break;
        }
        case 'ARC_OF_ELLIPSE': {
          const elArc = ent as SketchArcOfEllipseEntity;
          const mx = elArc.majorRadius * Math.cos(elArc.rotation);
          const my = elArc.majorRadius * Math.sin(elArc.rotation);
          const ratio = elArc.majorRadius > 1e-6 ? elArc.minorRadius / elArc.majorRadius : 1.0;

          lines.push(
            '0', 'ELLIPSE',
            '8', currentLayer,
            '10', elArc.center.x.toFixed(6),
            '20', elArc.center.y.toFixed(6),
            '30', '0.0',
            '11', mx.toFixed(6),
            '21', my.toFixed(6),
            '31', '0.0',
            '40', ratio.toFixed(6),
            '41', elArc.startAngle.toFixed(6),
            '42', elArc.endAngle.toFixed(6)
          );
          break;
        }
        case 'BSPLINE': {
          const bsp = ent as SketchBSplineEntity;
          const degree = bsp.degree;
          const poles = bsp.poles;
          const knots = getClampedKnots(degree, poles.length, bsp.knots);
          const hasWeights = bsp.weights && bsp.weights.length === poles.length;

          let flags = 8; // Planar
          if (bsp.periodic) flags |= 2;
          if (hasWeights) flags |= 4;

          lines.push(
            '0', 'SPLINE',
            '8', currentLayer,
            '70', flags.toString(),
            '71', degree.toString(),
            '72', knots.length.toString(),
            '73', poles.length.toString(),
            '74', '0'
          );

          for (const k of knots) {
            lines.push('40', k.toFixed(6));
          }

          for (let pIdx = 0; pIdx < poles.length; pIdx++) {
            lines.push(
              '10', poles[pIdx].x.toFixed(6),
              '20', poles[pIdx].y.toFixed(6),
              '30', '0.0'
            );
            if (hasWeights && bsp.weights) {
              lines.push('41', bsp.weights[pIdx].toFixed(6));
            }
          }
          break;
        }
        default:
          break;
      }
    }

    lines.push('0', 'ENDSEC', '0', 'EOF');
    return lines.join('\n');
  }
}
