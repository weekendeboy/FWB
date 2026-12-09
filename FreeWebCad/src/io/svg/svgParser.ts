import { SvgPathParser } from './svgPathParser';
/**
 * 2D SVG 向量檔案解析讀取器 (升級支援圓錐曲線與 B-Spline)
 * File: FreeWebCad/src/io/svg/svgParser.ts
 *
 * 支援解析：
 * - <line>, <rect>, <circle>, <polyline>, <polygon>
 * - <ellipse cx="" cy="" rx="" ry=""/> -> SketchEllipseEntity
 * - <path d="... A rx ry xRot largeArc sweep x y ..."> -> SketchArcOfEllipseEntity / SketchArcEntity
 * - <path d="... C x1 y1 x2 y2 x y ..."> -> 3 次 SketchBSplineEntity (零折線離散損失)
 * - <path d="... Q x1 y1 x y ..."> -> 2 次 SketchBSplineEntity
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchConstraint,
  Point2D,
} from '../../types/sketch';
import { autoRepairMissingCoincidences } from '../../utils/sketchAutoHeal';

export interface ParsedSvgResult {
  entities: SketchEntity[];
  viewBox?: { x: number; y: number; width: number; height: number };
  constraints?: SketchConstraint[];
}

export interface SvgParseOptions {
  autoMergeCoincidences?: boolean;
  maxGap?: number;
  curveTolerance?: number;
  bezierAsBSpline?: boolean;
}

interface SvgElementAttr {
  tag: string;
  attributes: Record<string, string>;
}

export class SvgParser {
  /**
   * 解析 SVG 字串並輸出草圖圖元清單 (Y 軸已翻轉為 Y-up)
   */
  public static parse(svgText: string, options?: SvgParseOptions): ParsedSvgResult {
    const tolerance = options?.curveTolerance ?? 0.05;
    const elements = SvgParser.extractElements(svgText);

    const entities: SketchEntity[] = [];
    let idCounter = 0;
    const nextId = (prefix: string) => `svg-${prefix}-${Date.now()}-${++idCounter}`;

    let parsedViewBox: { x: number; y: number; width: number; height: number } | undefined;

    for (const el of elements) {
      const { tag, attributes: attr } = el;

      if (tag === 'svg') {
        const vb = attr['viewbox'] || attr['viewBox'];
        if (vb) {
          const parts = vb.trim().split(/[\s,]+/).map(Number);
          if (parts.length >= 4 && parts.every((n) => !isNaN(n))) {
            parsedViewBox = { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
          }
        }
      } else if (tag === 'line') {
        const x1 = parseFloat(attr['x1'] || '0') || 0;
        const y1 = parseFloat(attr['y1'] || '0') || 0;
        const x2 = parseFloat(attr['x2'] || '0') || 0;
        const y2 = parseFloat(attr['y2'] || '0') || 0;

        const lineEnt: SketchLineEntity = {
          id: nextId('line'),
          type: 'LINE',
          isConstruction: false,
          start: { x: x1, y: -y1 },
          end: { x: x2, y: -y2 },
        };
        entities.push(lineEnt);
      } else if (tag === 'circle') {
        const cx = parseFloat(attr['cx'] || '0') || 0;
        const cy = parseFloat(attr['cy'] || '0') || 0;
        const r = Math.abs(parseFloat(attr['r'] || '0') || 0);

        if (r > 1e-6) {
          const circleEnt: SketchCircleEntity = {
            id: nextId('circle'),
            type: 'CIRCLE',
            isConstruction: false,
            center: { x: cx, y: -cy },
            radius: r,
          };
          entities.push(circleEnt);
        }
      } else if (tag === 'ellipse') {
        const cx = parseFloat(attr['cx'] || '0') || 0;
        const cy = parseFloat(attr['cy'] || '0') || 0;
        const rx = Math.abs(parseFloat(attr['rx'] || '0') || 0);
        const ry = Math.abs(parseFloat(attr['ry'] || '0') || 0);

        if (rx > 1e-6 && ry > 1e-6) {
          const isCircle = Math.abs(rx - ry) < 1e-4;
          if (isCircle) {
            entities.push({
              id: nextId('circle'),
              type: 'CIRCLE',
              isConstruction: false,
              center: { x: cx, y: -cy },
              radius: rx,
            });
          } else {
            const elEnt: SketchEllipseEntity = {
              id: nextId('ellipse'),
              type: 'ELLIPSE',
              isConstruction: false,
              center: { x: cx, y: -cy },
              majorRadius: Math.max(rx, ry),
              minorRadius: Math.min(rx, ry),
              rotation: rx >= ry ? 0 : Math.PI / 2,
            };
            entities.push(elEnt);
          }
        }
      } else if (tag === 'rect') {
        const x = parseFloat(attr['x'] || '0') || 0;
        const y = parseFloat(attr['y'] || '0') || 0;
        const w = Math.abs(parseFloat(attr['width'] || '0') || 0);
        const h = Math.abs(parseFloat(attr['height'] || '0') || 0);
        const rxAttr = attr['rx'];
        const ryAttr = attr['ry'];

        let rx = rxAttr ? Math.abs(parseFloat(rxAttr) || 0) : 0;
        let ry = ryAttr ? Math.abs(parseFloat(ryAttr) || 0) : 0;
        if (rx > 0 && ry === 0) ry = rx;
        if (ry > 0 && rx === 0) rx = ry;

        rx = Math.min(rx, w / 2);
        ry = Math.min(ry, h / 2);

        if (w > 1e-6 && h > 1e-6) {
          if (rx > 1e-4 && ry > 1e-4 && Math.abs(rx - ry) < 1e-4) {
            const rCorner = rx;
            const x0 = x;
            const x1 = x + w;
            const y0 = -y - h;
            const y1 = -y;

            entities.push({
              id: nextId('rect-top'),
              type: 'LINE',
              isConstruction: false,
              start: { x: x0 + rCorner, y: y1 },
              end: { x: x1 - rCorner, y: y1 },
            });
            entities.push({
              id: nextId('rect-right'),
              type: 'LINE',
              isConstruction: false,
              start: { x: x1, y: y1 - rCorner },
              end: { x: x1, y: y0 + rCorner },
            });
            entities.push({
              id: nextId('rect-bottom'),
              type: 'LINE',
              isConstruction: false,
              start: { x: x1 - rCorner, y: y0 },
              end: { x: x0 + rCorner, y: y0 },
            });
            entities.push({
              id: nextId('rect-left'),
              type: 'LINE',
              isConstruction: false,
              start: { x: x0, y: y0 + rCorner },
              end: { x: x0, y: y1 - rCorner },
            });

            entities.push({
              id: nextId('rect-arc-tr'),
              type: 'ARC',
              isConstruction: false,
              center: { x: x1 - rCorner, y: y1 - rCorner },
              radius: rCorner,
              startAngle: 0,
              endAngle: Math.PI / 2,
            });
            entities.push({
              id: nextId('rect-arc-tl'),
              type: 'ARC',
              isConstruction: false,
              center: { x: x0 + rCorner, y: y1 - rCorner },
              radius: rCorner,
              startAngle: Math.PI / 2,
              endAngle: Math.PI,
            });
            entities.push({
              id: nextId('rect-arc-bl'),
              type: 'ARC',
              isConstruction: false,
              center: { x: x0 + rCorner, y: y0 + rCorner },
              radius: rCorner,
              startAngle: Math.PI,
              endAngle: (3 * Math.PI) / 2,
            });
            entities.push({
              id: nextId('rect-arc-br'),
              type: 'ARC',
              isConstruction: false,
              center: { x: x1 - rCorner, y: y0 + rCorner },
              radius: rCorner,
              startAngle: (3 * Math.PI) / 2,
              endAngle: 2 * Math.PI,
            });
          } else {
            const x0 = x;
            const x1 = x + w;
            const y0 = -y - h;
            const y1 = -y;

            entities.push({
              id: nextId('rect-top'),
              type: 'LINE',
              isConstruction: false,
              start: { x: x0, y: y1 },
              end: { x: x1, y: y1 },
            });
            entities.push({
              id: nextId('rect-right'),
              type: 'LINE',
              isConstruction: false,
              start: { x: x1, y: y1 },
              end: { x: x1, y: y0 },
            });
            entities.push({
              id: nextId('rect-bottom'),
              type: 'LINE',
              isConstruction: false,
              start: { x: x1, y: y0 },
              end: { x: x0, y: y0 },
            });
            entities.push({
              id: nextId('rect-left'),
              type: 'LINE',
              isConstruction: false,
              start: { x: x0, y: y0 },
              end: { x: x0, y: y1 },
            });
          }
        }
      } else if (tag === 'polyline' || tag === 'polygon') {
        const rawPts = attr['points'] || '';
        const pts = SvgParser.parsePointsString(rawPts);
        const count = pts.length;
        if (count >= 2) {
          for (let i = 0; i < count - 1; i++) {
            entities.push({
              id: nextId(`${tag}-seg-${i}`),
              type: 'LINE',
              isConstruction: false,
              start: { x: pts[i].x, y: -pts[i].y },
              end: { x: pts[i + 1].x, y: -pts[i + 1].y },
            });
          }
          if (tag === 'polygon' && count > 2) {
            entities.push({
              id: nextId('polygon-close'),
              type: 'LINE',
              isConstruction: false,
              start: { x: pts[count - 1].x, y: -pts[count - 1].y },
              end: { x: pts[0].x, y: -pts[0].y },
            });
          }
        }
      } else if (tag === 'path') {
        const d = attr['d'] || '';
        if (d.trim().length > 0) {
          const pathEntities = SvgParser.parsePathD(d, tolerance, nextId, options);
          entities.push(...pathEntities);
        }
      }
    }

    if (options?.autoMergeCoincidences && entities.length > 0) {
      const entMap: Record<string, SketchEntity> = {};
      for (const ent of entities) entMap[ent.id] = ent;
      const repair = autoRepairMissingCoincidences(entMap, {}, options.maxGap ?? 0.05);
      return {
        entities: Object.values(repair.updatedEntities),
        viewBox: parsedViewBox,
        constraints: repair.newConstraints,
      };
    }

    return {
      entities,
      viewBox: parsedViewBox,
    };
  }

  public static parsePointsString(str: string): Point2D[] {
    const tokens = str.trim().split(/[\s,]+/);
    const pts: Point2D[] = [];
    for (let i = 0; i < tokens.length - 1; i += 2) {
      const x = parseFloat(tokens[i]);
      const y = parseFloat(tokens[i + 1]);
      if (!isNaN(x) && !isNaN(y)) {
        pts.push({ x, y });
      }
    }
    return pts;
  }

  /**
   * 解析 SVG <path d="..."> 指令
   * 包含對 C/S 與 Q/T 貝茲曲線轉為高精度 B-Spline（或依公差自適應離散），對 A 轉為 ARC 或 ARC_OF_ELLIPSE
   */
  public static parsePathD(
    d: string,
    tolerance: number,
    nextId: (prefix: string) => string,
    options?: SvgParseOptions
  ): SketchEntity[] {
    return SvgPathParser.parsePathD(d, tolerance, nextId, options);
  }

  public static parseSvgArc(
    p1: Point2D,
    p2: Point2D,
    rxRaw: number,
    ryRaw: number,
    xRotDeg: number,
    largeArcFlag: number,
    sweepFlag: number,
    nextId: (prefix: string) => string
  ): (SketchArcEntity | SketchArcOfEllipseEntity | SketchLineEntity)[] {
    return SvgPathParser.parseSvgArc(
      p1, p2, rxRaw, ryRaw, xRotDeg, largeArcFlag, sweepFlag, nextId
    );
  }

  public static subdivideCubicBezier(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    p3: Point2D,
    tolerance: number,
    nextId: (prefix: string) => string
  ): SketchLineEntity[] {
    return SvgPathParser.subdivideCubicBezier(p0, p1, p2, p3, tolerance, nextId);
  }

  public static subdivideQuadraticBezier(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    tolerance: number,
    nextId: (prefix: string) => string
  ): SketchLineEntity[] {
    return SvgPathParser.subdivideQuadraticBezier(p0, p1, p2, tolerance, nextId);
  }

  private static extractElements(svgText: string): SvgElementAttr[] {
    if (typeof DOMParser !== 'undefined') {
      try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(svgText, 'image/svg+xml');
        const result: SvgElementAttr[] = [];

        const walk = (node: Element) => {
          const tag = node.tagName.toLowerCase();
          const attrObj: Record<string, string> = {};
          for (let i = 0; i < node.attributes.length; i++) {
            const attr = node.attributes[i];
            attrObj[attr.name.toLowerCase()] = attr.value;
          }
          result.push({ tag, attributes: attrObj });

          for (let i = 0; i < node.children.length; i++) {
            walk(node.children[i]);
          }
        };

        if (doc.documentElement) {
          walk(doc.documentElement);
          return result;
        }
      } catch (e) {
        console.warn('DOMParser fallback:', e);
      }
    }

    const result: SvgElementAttr[] = [];
    const tagRegex = /<([a-zA-Z0-9:-]+)([^>]*?)(\/?>)/g;
    let match: RegExpExecArray | null;

    while ((match = tagRegex.exec(svgText)) !== null) {
      const rawTag = match[1];
      const attrString = match[2];
      const tag = rawTag.toLowerCase().replace(/^[a-z0-9]+:/, '');

      const attrObj: Record<string, string> = {};
      const attrRegex = /([a-zA-Z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
      let attrMatch: RegExpExecArray | null;

      while ((attrMatch = attrRegex.exec(attrString)) !== null) {
        const attrName = attrMatch[1].toLowerCase();
        const attrVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
        attrObj[attrName] = attrVal;
      }

      result.push({ tag, attributes: attrObj });
    }

    return result;
  }
}
