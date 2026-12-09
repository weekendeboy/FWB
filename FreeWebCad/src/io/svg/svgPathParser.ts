/**
 * SVG Path <path d="..."> 指令解析與貝茲曲線自適應細分 (SvgPathParser)
 * File: FreeWebCad/src/io/svg/svgPathParser.ts
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  Point2D,
} from '../../types/sketch';
import type { SvgParseOptions } from './svgParser';

export class SvgPathParser {
  public static parsePathD(
    d: string,
    tolerance: number,
    nextId: (prefix: string) => string,
    options?: SvgParseOptions
  ): SketchEntity[] {
    const shouldDiscretize = options?.curveTolerance !== undefined && options?.bezierAsBSpline !== true;
    const entities: SketchEntity[] = [];

    const tokens: (string | number)[] = [];
    const combinedRegex = /([a-df-z])|([-+]?(?:\d*\.\d+|\d+)(?:[eE][-+]?\d+)?)/gi;
    let match: RegExpExecArray | null;

    while ((match = combinedRegex.exec(d)) !== null) {
      if (match[1]) {
        tokens.push(match[1]);
      } else if (match[2]) {
        tokens.push(parseFloat(match[2]));
      }
    }

    let curX = 0;
    let curY = 0;
    let startSubpathX = 0;
    let startSubpathY = 0;
    let lastControlX: number | null = null;
    let lastControlY: number | null = null;

    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (typeof tok !== 'string') {
        i++;
        continue;
      }

      let cmd = tok;
      i++;

      while (i < tokens.length && typeof tokens[i] === 'number') {
        const isRel = cmd === cmd.toLowerCase();
        const upperCmd = cmd.toUpperCase();

        if (upperCmd === 'M') {
          const x = tokens[i++] as number;
          const y = tokens[i++] as number;
          curX = isRel ? curX + x : x;
          curY = isRel ? curY + y : y;
          startSubpathX = curX;
          startSubpathY = curY;
          lastControlX = null;
          lastControlY = null;
          cmd = isRel ? 'l' : 'L';
        } else if (upperCmd === 'L') {
          const x = tokens[i++] as number;
          const y = tokens[i++] as number;
          const nextX = isRel ? curX + x : x;
          const nextY = isRel ? curY + y : y;

          if (Math.hypot(nextX - curX, nextY - curY) > 1e-6) {
            entities.push({
              id: nextId('path-line'),
              type: 'LINE',
              isConstruction: false,
              start: { x: curX, y: -curY },
              end: { x: nextX, y: -nextY },
            });
          }
          curX = nextX;
          curY = nextY;
          lastControlX = null;
          lastControlY = null;
        } else if (upperCmd === 'H') {
          const x = tokens[i++] as number;
          const nextX = isRel ? curX + x : x;

          if (Math.abs(nextX - curX) > 1e-6) {
            entities.push({
              id: nextId('path-hline'),
              type: 'LINE',
              isConstruction: false,
              start: { x: curX, y: -curY },
              end: { x: nextX, y: -curY },
            });
          }
          curX = nextX;
          lastControlX = null;
          lastControlY = null;
        } else if (upperCmd === 'V') {
          const y = tokens[i++] as number;
          const nextY = isRel ? curY + y : y;

          if (Math.abs(nextY - curY) > 1e-6) {
            entities.push({
              id: nextId('path-vline'),
              type: 'LINE',
              isConstruction: false,
              start: { x: curX, y: -curY },
              end: { x: curX, y: -nextY },
            });
          }
          curY = nextY;
          lastControlX = null;
          lastControlY = null;
        } else if (upperCmd === 'C') {
          const x1 = tokens[i++] as number;
          const y1 = tokens[i++] as number;
          const x2 = tokens[i++] as number;
          const y2 = tokens[i++] as number;
          const x = tokens[i++] as number;
          const y = tokens[i++] as number;

          const cp1 = { x: isRel ? curX + x1 : x1, y: isRel ? curY + y1 : y1 };
          const cp2 = { x: isRel ? curX + x2 : x2, y: isRel ? curY + y2 : y2 };
          const pEnd = { x: isRel ? curX + x : x, y: isRel ? curY + y : y };

          if (shouldDiscretize) {
            const lines = SvgPathParser.subdivideCubicBezier(
              { x: curX, y: curY },
              cp1,
              cp2,
              pEnd,
              tolerance,
              nextId
            );
            entities.push(...lines);
          } else {
            const bsp: SketchBSplineEntity = {
              id: nextId('path-bspline-c'),
              type: 'BSPLINE',
              isConstruction: false,
              degree: 3,
              poles: [
                { x: curX, y: -curY },
                { x: cp1.x, y: -cp1.y },
                { x: cp2.x, y: -cp2.y },
                { x: pEnd.x, y: -pEnd.y },
              ],
              knots: [0, 0, 0, 0, 1, 1, 1, 1],
              periodic: false,
            };
            entities.push(bsp);
          }

          curX = pEnd.x;
          curY = pEnd.y;
          lastControlX = cp2.x;
          lastControlY = cp2.y;
        } else if (upperCmd === 'S') {
          let cp1X = curX;
          let cp1Y = curY;
          if (lastControlX !== null && lastControlY !== null) {
            cp1X = 2 * curX - lastControlX;
            cp1Y = 2 * curY - lastControlY;
          }

          const x2 = tokens[i++] as number;
          const y2 = tokens[i++] as number;
          const x = tokens[i++] as number;
          const y = tokens[i++] as number;

          const cp2 = { x: isRel ? curX + x2 : x2, y: isRel ? curY + y2 : y2 };
          const pEnd = { x: isRel ? curX + x : x, y: isRel ? curY + y : y };

          if (shouldDiscretize) {
            const lines = SvgPathParser.subdivideCubicBezier(
              { x: curX, y: curY },
              { x: cp1X, y: cp1Y },
              cp2,
              pEnd,
              tolerance,
              nextId
            );
            entities.push(...lines);
          } else {
            const bsp: SketchBSplineEntity = {
              id: nextId('path-bspline-s'),
              type: 'BSPLINE',
              isConstruction: false,
              degree: 3,
              poles: [
                { x: curX, y: -curY },
                { x: cp1X, y: -cp1Y },
                { x: cp2.x, y: -cp2.y },
                { x: pEnd.x, y: -pEnd.y },
              ],
              knots: [0, 0, 0, 0, 1, 1, 1, 1],
              periodic: false,
            };
            entities.push(bsp);
          }

          curX = pEnd.x;
          curY = pEnd.y;
          lastControlX = cp2.x;
          lastControlY = cp2.y;
        } else if (upperCmd === 'Q') {
          const x1 = tokens[i++] as number;
          const y1 = tokens[i++] as number;
          const x = tokens[i++] as number;
          const y = tokens[i++] as number;

          const cp1 = { x: isRel ? curX + x1 : x1, y: isRel ? curY + y1 : y1 };
          const pEnd = { x: isRel ? curX + x : x, y: isRel ? curY + y : y };

          if (shouldDiscretize) {
            const lines = SvgPathParser.subdivideQuadraticBezier(
              { x: curX, y: curY },
              cp1,
              pEnd,
              tolerance,
              nextId
            );
            entities.push(...lines);
          } else {
            const bsp: SketchBSplineEntity = {
              id: nextId('path-bspline-q'),
              type: 'BSPLINE',
              isConstruction: false,
              degree: 2,
              poles: [
                { x: curX, y: -curY },
                { x: cp1.x, y: -cp1.y },
                { x: pEnd.x, y: -pEnd.y },
              ],
              knots: [0, 0, 0, 1, 1, 1],
              periodic: false,
            };
            entities.push(bsp);
          }

          curX = pEnd.x;
          curY = pEnd.y;
          lastControlX = cp1.x;
          lastControlY = cp1.y;
        } else if (upperCmd === 'T') {
          let cp1X = curX;
          let cp1Y = curY;
          if (lastControlX !== null && lastControlY !== null) {
            cp1X = 2 * curX - lastControlX;
            cp1Y = 2 * curY - lastControlY;
          }

          const x = tokens[i++] as number;
          const y = tokens[i++] as number;
          const pEnd = { x: isRel ? curX + x : x, y: isRel ? curY + y : y };

          if (shouldDiscretize) {
            const lines = SvgPathParser.subdivideQuadraticBezier(
              { x: curX, y: curY },
              { x: cp1X, y: cp1Y },
              pEnd,
              tolerance,
              nextId
            );
            entities.push(...lines);
          } else {
            const bsp: SketchBSplineEntity = {
              id: nextId('path-bspline-t'),
              type: 'BSPLINE',
              isConstruction: false,
              degree: 2,
              poles: [
                { x: curX, y: -curY },
                { x: cp1X, y: -cp1Y },
                { x: pEnd.x, y: -pEnd.y },
              ],
              knots: [0, 0, 0, 1, 1, 1],
              periodic: false,
            };
            entities.push(bsp);
          }

          curX = pEnd.x;
          curY = pEnd.y;
          lastControlX = cp1X;
          lastControlY = cp1Y;
        } else if (upperCmd === 'A') {
          const rx = tokens[i++] as number;
          const ry = tokens[i++] as number;
          const xRot = tokens[i++] as number;
          const largeArc = tokens[i++] as number;
          const sweep = tokens[i++] as number;
          const x = tokens[i++] as number;
          const y = tokens[i++] as number;

          const nextX = isRel ? curX + x : x;
          const nextY = isRel ? curY + y : y;

          const arcEntities = SvgPathParser.parseSvgArc(
            { x: curX, y: curY },
            { x: nextX, y: nextY },
            rx,
            ry,
            xRot,
            largeArc,
            sweep,
            nextId
          );
          entities.push(...arcEntities);

          curX = nextX;
          curY = nextY;
          lastControlX = null;
          lastControlY = null;
        } else {
          i++;
        }
      }

      if (cmd.toUpperCase() === 'Z') {
        if (Math.hypot(curX - startSubpathX, curY - startSubpathY) > 1e-6) {
          entities.push({
            id: nextId('path-close'),
            type: 'LINE',
            isConstruction: false,
            start: { x: curX, y: -curY },
            end: { x: startSubpathX, y: -startSubpathY },
          });
        }
        curX = startSubpathX;
        curY = startSubpathY;
        lastControlX = null;
        lastControlY = null;
      }
    }

    return entities;
  }

  /**
   * 解析 SVG 橢圓/圓弧 (A/a 指令) 並轉入 CAD Y-up 座標
   */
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
    const x1 = p1.x;
    const y1 = p1.y;
    const x2 = p2.x;
    const y2 = p2.y;

    let rx = Math.abs(rxRaw);
    let ry = Math.abs(ryRaw);

    const dChord = Math.hypot(x2 - x1, y2 - y1);
    if (dChord < 1e-6 || rx < 1e-6 || ry < 1e-6) {
      if (dChord > 1e-6) {
        return [
          {
            id: nextId('arc-line'),
            type: 'LINE',
            isConstruction: false,
            start: { x: x1, y: -y1 },
            end: { x: x2, y: -y2 },
          },
        ];
      }
      return [];
    }

    const phi = (xRotDeg * Math.PI) / 180;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);

    const dx = (x1 - x2) / 2;
    const dy = (y1 - y2) / 2;

    const x1Prime = cosPhi * dx + sinPhi * dy;
    const y1Prime = -sinPhi * dx + cosPhi * dy;

    const lambda = (x1Prime * x1Prime) / (rx * rx) + (y1Prime * y1Prime) / (ry * ry);
    if (lambda > 1) {
      const sqrtLambda = Math.sqrt(lambda);
      rx *= sqrtLambda;
      ry *= sqrtLambda;
    }

    const rxSq = rx * rx;
    const rySq = ry * ry;
    const x1PrimeSq = x1Prime * x1Prime;
    const y1PrimeSq = y1Prime * y1Prime;

    let radCandidate =
      (rxSq * rySq - rxSq * y1PrimeSq - rySq * x1PrimeSq) /
      (rxSq * y1PrimeSq + rySq * x1PrimeSq);
    if (radCandidate < 0) radCandidate = 0;

    const sign = (largeArcFlag === 1) === (sweepFlag === 1) ? -1 : 1;
    const factor = sign * Math.sqrt(radCandidate);

    const cxPrime = factor * ((rx * y1Prime) / ry);
    const cyPrime = factor * (-(ry * x1Prime) / rx);

    const cx = cosPhi * cxPrime - sinPhi * cyPrime + (x1 + x2) / 2;
    const cy = sinPhi * cxPrime + cosPhi * cyPrime + (y1 + y2) / 2;

    const isCircular = Math.abs(rx - ry) / Math.max(rx, ry) < 0.02 && Math.abs(phi) < 1e-4;
    const p1Cad: Point2D = { x: x1, y: -y1 };
    const p2Cad: Point2D = { x: x2, y: -y2 };
    const centerCad: Point2D = { x: cx, y: -cy };

    const normalizeAngle = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);

    if (isCircular) {
      const r = (rx + ry) / 2;
      const theta1 = Math.atan2(p1Cad.y - centerCad.y, p1Cad.x - centerCad.x);
      const theta2 = Math.atan2(p2Cad.y - centerCad.y, p2Cad.x - centerCad.x);

      let startAngle: number;
      let endAngle: number;

      if (sweepFlag === 0) {
        startAngle = normalizeAngle(theta1);
        endAngle = normalizeAngle(theta2);
      } else {
        startAngle = normalizeAngle(theta2);
        endAngle = normalizeAngle(theta1);
      }

      return [
        {
          id: nextId('path-arc'),
          type: 'ARC',
          isConstruction: false,
          center: centerCad,
          radius: r,
          startAngle,
          endAngle,
        },
      ];
    }

    // 橢圓弧 (ARC_OF_ELLIPSE)
    // 轉換至 CAD 旋轉角度 rotCad = -phi
    let rotCad = (-phi) % (2 * Math.PI);
    if (rotCad < 0) rotCad += 2 * Math.PI;

    // 計算在局部橢圓座標系下的起訖參數
    const toLocalAngle = (p: Point2D): number => {
      const relX = p.x - centerCad.x;
      const relY = p.y - centerCad.y;
      const cosR = Math.cos(rotCad);
      const sinR = Math.sin(rotCad);
      const lx = relX * cosR + relY * sinR;
      const ly = -relX * sinR + relY * cosR;
      return normalizeAngle(Math.atan2(ly / ry, lx / rx));
    };

    const ang1 = toLocalAngle(p1Cad);
    const ang2 = toLocalAngle(p2Cad);

    let startAngle: number;
    let endAngle: number;

    if (sweepFlag === 0) {
      startAngle = ang1;
      endAngle = ang2 > ang1 ? ang2 : ang2 + 2 * Math.PI;
    } else {
      startAngle = ang2;
      endAngle = ang1 > ang2 ? ang1 : ang1 + 2 * Math.PI;
    }

    return [
      {
        id: nextId('path-elarc'),
        type: 'ARC_OF_ELLIPSE',
        isConstruction: false,
        center: centerCad,
        majorRadius: Math.max(rx, ry),
        minorRadius: Math.min(rx, ry),
        rotation: rotCad,
        startAngle,
        endAngle,
      },
    ];
  }

  /**
   * 三次貝茲曲線自適應折線離散 (De Casteljau 演算法)
   */
  public static subdivideCubicBezier(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    p3: Point2D,
    tolerance: number,
    nextId: (prefix: string) => string
  ): SketchLineEntity[] {
    const lines: SketchLineEntity[] = [];

    const recurse = (a: Point2D, b: Point2D, c: Point2D, d: Point2D, depth: number) => {
      const chordLen = Math.hypot(d.x - a.x, d.y - a.y);
      let dev = 0;
      if (chordLen < 1e-6) {
        dev = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - a.x, c.y - a.y));
      } else {
        const num1 = Math.abs((d.y - a.y) * b.x - (d.x - a.x) * b.y + d.x * a.y - d.y * a.x);
        const num2 = Math.abs((d.y - a.y) * c.x - (d.x - a.x) * c.y + d.x * a.y - d.y * a.x);
        dev = Math.max(num1, num2) / chordLen;
      }

      if (dev <= tolerance || depth >= 8) {
        if (chordLen > 1e-6) {
          lines.push({
            id: nextId('cubic-seg'),
            type: 'LINE',
            isConstruction: false,
            start: { x: a.x, y: -a.y },
            end: { x: d.x, y: -d.y },
          });
        }
        return;
      }

      const ab = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const bc = { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
      const cd = { x: (c.x + d.x) / 2, y: (c.y + d.y) / 2 };
      const abc = { x: (ab.x + bc.x) / 2, y: (ab.y + bc.y) / 2 };
      const bcd = { x: (bc.x + cd.x) / 2, y: (bc.y + cd.y) / 2 };
      const mid = { x: (abc.x + bcd.x) / 2, y: (abc.y + bcd.y) / 2 };

      recurse(a, ab, abc, mid, depth + 1);
      recurse(mid, bcd, cd, d, depth + 1);
    };

    recurse(p0, p1, p2, p3, 0);
    return lines;
  }

  /**
   * 二次貝茲曲線自適應折線離散 (De Casteljau 演算法)
   */
  public static subdivideQuadraticBezier(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    tolerance: number,
    nextId: (prefix: string) => string
  ): SketchLineEntity[] {
    const lines: SketchLineEntity[] = [];

    const recurse = (a: Point2D, b: Point2D, c: Point2D, depth: number) => {
      const chordLen = Math.hypot(c.x - a.x, c.y - a.y);
      let dev = 0;
      if (chordLen < 1e-6) {
        dev = Math.hypot(b.x - a.x, b.y - a.y);
      } else {
        const num = Math.abs((c.y - a.y) * b.x - (c.x - a.x) * b.y + c.x * a.y - c.y * a.x);
        dev = num / chordLen;
      }

      if (dev <= tolerance || depth >= 8) {
        if (chordLen > 1e-6) {
          lines.push({
            id: nextId('quad-seg'),
            type: 'LINE',
            isConstruction: false,
            start: { x: a.x, y: -a.y },
            end: { x: c.x, y: -c.y },
          });
        }
        return;
      }

      const ab = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const bc = { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
      const mid = { x: (ab.x + bc.x) / 2, y: (ab.y + bc.y) / 2 };

      recurse(a, ab, mid, depth + 1);
      recurse(mid, bc, c, depth + 1);
    };

    recurse(p0, p1, p2, 0);
    return lines;
  }

}
