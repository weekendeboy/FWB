/**
 * SolidWorks Offset Entities (等距實體) 單一曲線與解析曲線等距生成器
 * File: FreeWebCad/src/viewport/tools/offset/offsetCurveGenerator.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchBSplineEntity,
  SketchSlotEntity,
  SketchConstraint,
} from '../../../types/sketch';
import {
  arcStartPoint,
  arcFromStartEndAndPoint,
} from '../../../utils/sketchGeometry';
import {
  evaluateBSpline,
  evaluateBSplineDerivative,
  getFlatKnotVector,
} from '../../../utils/bsplineMath';
import { generateId } from '../trim/splitEntity';
import { dist2D } from './offsetChainBuilder';

/**
 * 2D 兩無限長直線求交點
 * Line 1: p1 + t * d1
 * Line 2: p2 + u * d2
 */
export function intersectInfiniteLines(
  p1: Point2D,
  d1: Point2D,
  p2: Point2D,
  d2: Point2D
): Point2D | null {
  const cross = d1.x * d2.y - d1.y * d2.x;
  if (Math.abs(cross) < 1e-8) {
    return null; // 平行或共線
  }
  const t = ((p2.x - p1.x) * d2.y - (p2.y - p1.y) * d2.x) / cross;
  return {
    x: p1.x + t * d1.x,
    y: p1.y + t * d1.y,
  };
}

/**
 * 無限長直線與整圓求交點
 */
export function intersectInfiniteLineWithCircle(
  p1: Point2D,
  dir: Point2D,
  center: Point2D,
  radius: number
): Point2D[] {
  const dirLen = Math.hypot(dir.x, dir.y);
  if (dirLen < 1e-9) return [];
  const ux = dir.x / dirLen;
  const uy = dir.y / dirLen;
  const fx = p1.x - center.x;
  const fy = p1.y - center.y;
  const b = 2 * (fx * ux + fy * uy);
  const c = fx * fx + fy * fy - radius * radius;
  const disc = b * b - 4 * c;
  if (disc < -1e-4) return [];
  const sqrtD = Math.sqrt(Math.max(0, disc));
  const t1 = (-b - sqrtD) / 2;
  const t2 = (-b + sqrtD) / 2;
  const pts: Point2D[] = [{ x: p1.x + t1 * ux, y: p1.y + t1 * uy }];
  if (Math.abs(t2 - t1) > 1e-6) {
    pts.push({ x: p1.x + t2 * ux, y: p1.y + t2 * uy });
  }
  return pts;
}

/**
 * 兩整圓求交點
 */
export function intersectTwoCircles(
  c1: Point2D,
  r1: number,
  c2: Point2D,
  r2: number
): Point2D[] {
  const dx = c2.x - c1.x;
  const dy = c2.y - c1.y;
  const d = Math.hypot(dx, dy);
  if (d < 1e-9 || d > r1 + r2 + 1e-4 || d < Math.abs(r1 - r2) - 1e-4) {
    return [];
  }
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const hSq = Math.max(0, r1 * r1 - a * a);
  const h = Math.sqrt(hSq);
  const xm = c1.x + (a * dx) / d;
  const ym = c1.y + (a * dy) / d;
  if (h < 1e-6) {
    return [{ x: xm, y: ym }];
  }
  return [
    { x: xm + (h * -dy) / d, y: ym + (h * dx) / d },
    { x: xm - (h * -dy) / d, y: ym - (h * dx) / d },
  ];
}

/**
 * 展開 SLOT 圖元為逆時針外框 LINE 與 ARC 序列，並標記哪些為臨時合成圖元 ID
 */
export function expandEntitiesWithMeta(entities: SketchEntity[]): {
  expanded: SketchEntity[];
  syntheticIds: Set<string>;
} {
  const result: SketchEntity[] = [];
  const syntheticIds = new Set<string>();

  for (const ent of entities) {
    if (ent.type === 'SLOT') {
      const slot = ent as SketchSlotEntity;
      const c1 = slot.center1;
      const c2 = slot.center2;
      const r = slot.radius;
      const dx = c2.x - c1.x;
      const dy = c2.y - c1.y;
      const len = Math.hypot(dx, dy);
      if (len > 1e-4) {
        const ang = Math.atan2(dy, dx);
        const nx = -Math.sin(ang);
        const ny = Math.cos(ang);
        const p1Top: Point2D = { x: c1.x + r * nx, y: c1.y + r * ny };
        const p2Top: Point2D = { x: c2.x + r * nx, y: c2.y + r * ny };
        const p2Bot: Point2D = { x: c2.x - r * nx, y: c2.y - r * ny };
        const p1Bot: Point2D = { x: c1.x - r * nx, y: c1.y - r * ny };

        const botLine: SketchLineEntity = {
          id: generateId('slot-bot'),
          type: 'LINE',
          start: p1Bot,
          end: p2Bot,
          isConstruction: slot.isConstruction,
        };
        const rightArc: SketchArcEntity = {
          id: generateId('slot-rarc'),
          type: 'ARC',
          center: { ...c2 },
          radius: r,
          startAngle: ang - Math.PI / 2,
          endAngle: ang + Math.PI / 2,
          isConstruction: slot.isConstruction,
        };
        const topLine: SketchLineEntity = {
          id: generateId('slot-top'),
          type: 'LINE',
          start: p2Top,
          end: p1Top,
          isConstruction: slot.isConstruction,
        };
        const leftArc: SketchArcEntity = {
          id: generateId('slot-larc'),
          type: 'ARC',
          center: { ...c1 },
          radius: r,
          startAngle: ang + Math.PI / 2,
          endAngle: ang + (3 * Math.PI) / 2,
          isConstruction: slot.isConstruction,
        };

        syntheticIds.add(botLine.id);
        syntheticIds.add(rightArc.id);
        syntheticIds.add(topLine.id);
        syntheticIds.add(leftArc.id);

        result.push(botLine, rightArc, topLine, leftArc);
      }
    } else {
      result.push(ent);
    }
  }

  return { expanded: result, syntheticIds };
}

/**
 * 單一圓形等距
 */
export function offsetCircle(
  circle: SketchCircleEntity,
  dist: number,
  bidirectional: boolean
): SketchCircleEntity[] {
  const result: SketchCircleEntity[] = [];

  const r1 = Math.max(0.1, circle.radius + dist);
  result.push({
    id: generateId('circle-offset'),
    type: 'CIRCLE',
    center: { ...circle.center },
    radius: r1,
    isConstruction: false,
  });

  if (bidirectional) {
    const r2 = Math.max(0.1, circle.radius - Math.abs(dist));
    result.push({
      id: generateId('circle-offset'),
      type: 'CIRCLE',
      center: { ...circle.center },
      radius: r2,
      isConstruction: false,
    });
  }

  return result;
}

/**
 * 單一圓弧等距
 */
export function offsetArc(
  arc: SketchArcEntity,
  dist: number
): SketchArcEntity {
  const newRadius = Math.max(0.1, arc.radius + dist);
  return {
    id: generateId('arc-offset'),
    type: 'ARC',
    center: { ...arc.center },
    radius: newRadius,
    startAngle: arc.startAngle,
    endAngle: arc.endAngle,
    isConstruction: false,
  };
}

/**
 * 橢圓等距
 */
export function offsetEllipse(
  el: SketchEllipseEntity,
  dist: number,
  bidirectional: boolean
): SketchEllipseEntity[] {
  const dVals = bidirectional ? [dist, -dist] : [dist];
  const res: SketchEllipseEntity[] = [];
  for (const d of dVals) {
    const a = el.majorRadius + d;
    const b = el.minorRadius + d;
    if (a > 1e-4 && b > 1e-4) {
      res.push({
        id: generateId('ellipse-offset'),
        type: 'ELLIPSE',
        center: { ...el.center },
        majorRadius: a,
        minorRadius: b,
        rotation: el.rotation,
        isConstruction: false,
      });
    }
  }
  return res;
}

/**
 * 橢圓弧等距
 */
export function offsetArcOfEllipse(
  arc: SketchArcOfEllipseEntity,
  dist: number
): SketchArcOfEllipseEntity | null {
  const a = arc.majorRadius + dist;
  const b = arc.minorRadius + dist;
  if (a <= 1e-4 || b <= 1e-4) return null;
  return {
    id: generateId('elarc-offset'),
    type: 'ARC_OF_ELLIPSE',
    center: { ...arc.center },
    majorRadius: a,
    minorRadius: b,
    rotation: arc.rotation,
    startAngle: arc.startAngle,
    endAngle: arc.endAngle,
    isConstruction: false,
  };
}

export function getEllipseTangentAtAngle(arc: SketchArcOfEllipseEntity, angle: number): Point2D {
  const cosT = Math.cos(arc.rotation);
  const sinT = Math.sin(arc.rotation);
  const cosA = Math.cos(angle);
  const sinA = Math.sin(angle);
  const vx = -arc.majorRadius * sinA;
  const vy = arc.minorRadius * cosA;
  const tx = vx * cosT - vy * sinT;
  const ty = vx * sinT + vy * cosT;
  const len = Math.hypot(tx, ty) || 1e-6;
  return { x: tx / len, y: ty / len };
}

/**
 * B-Spline Cox-de Boor 基底函數計算
 */
export function bsplineBasis(i: number, p: number, t: number, u: number[]): number {
  if (p === 0) {
    if (t >= u[i] && t < u[i + 1]) return 1.0;
    if (t === u[u.length - 1] && t === u[i + 1] && u[i] < u[i + 1]) return 1.0;
    return 0.0;
  }
  let c1 = 0;
  const d1 = u[i + p] - u[i];
  if (Math.abs(d1) > 1e-12) {
    c1 = ((t - u[i]) / d1) * bsplineBasis(i, p - 1, t, u);
  }
  let c2 = 0;
  const d2 = u[i + p + 1] - u[i + 1];
  if (Math.abs(d2) > 1e-12) {
    c2 = ((u[i + p + 1] - t) / d2) * bsplineBasis(i + 1, p - 1, t, u);
  }
  return c1 + c2;
}

/**
 * 求解稠密線性方程組 Ax = b（高斯消去法附主元）
 */
export function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row) => [...row]);
  const x = [...b];
  for (let i = 0; i < n; i++) {
    let maxRow = i;
    for (let k = i + 1; k < n; k++) {
      if (Math.abs(M[k][i]) > Math.abs(M[maxRow][i])) {
        maxRow = k;
      }
    }
    const tempRow = M[i];
    M[i] = M[maxRow];
    M[maxRow] = tempRow;
    const tempB = x[i];
    x[i] = x[maxRow];
    x[maxRow] = tempB;

    const pivot = M[i][i];
    if (Math.abs(pivot) < 1e-12) continue;
    for (let k = i + 1; k < n; k++) {
      const factor = M[k][i] / pivot;
      for (let j = i; j < n; j++) {
        M[k][j] -= factor * M[i][j];
      }
      x[k] -= factor * x[i];
    }
  }

  const res = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = x[i];
    for (let j = i + 1; j < n; j++) {
      sum -= M[i][j] * res[j];
    }
    res[i] = Math.abs(M[i][i]) > 1e-12 ? sum / M[i][i] : 0;
  }
  return res;
}

/**
 * B-Spline 法向自適應等距曲線生成（Greville 節點平均法與樣條擬合）
 */
export function offsetBSpline(
  bsp: SketchBSplineEntity,
  distance: number
): SketchBSplineEntity {
  const knots = getFlatKnotVector(bsp);
  const p = bsp.degree;
  const N = bsp.poles.length;

  const tVals: number[] = new Array(N);
  tVals[0] = 0;
  tVals[N - 1] = 1;
  for (let i = 1; i < N - 1; i++) {
    let sum = 0;
    for (let j = 1; j <= p; j++) {
      sum += knots[i + j];
    }
    tVals[i] = sum / p;
  }

  const qx: number[] = new Array(N);
  const qy: number[] = new Array(N);

  for (let i = 0; i < N; i++) {
    const t = tVals[i];
    const c = evaluateBSpline(bsp, t);
    const d = evaluateBSplineDerivative(bsp, t);
    const lenD = Math.hypot(d.x, d.y) || 1e-6;
    const nx = -d.y / lenD;
    const ny = d.x / lenD;
    qx[i] = c.x + distance * nx;
    qy[i] = c.y + distance * ny;
  }

  const M: number[][] = [];
  for (let i = 0; i < N; i++) {
    const row: number[] = [];
    const t = tVals[i];
    for (let j = 0; j < N; j++) {
      row.push(bsplineBasis(j, p, t, knots));
    }
    M.push(row);
  }

  const solX = solveLinearSystem(M, qx);
  const solY = solveLinearSystem(M, qy);

  const newPoles: Point2D[] = solX.map((x, idx) => ({ x, y: solY[idx] }));

  return {
    id: generateId('bspline-offset'),
    type: 'BSPLINE',
    degree: bsp.degree,
    poles: newPoles,
    knots: bsp.knots ? [...bsp.knots] : undefined,
    mults: bsp.mults ? [...bsp.mults] : undefined,
    weights: bsp.weights ? [...bsp.weights] : undefined,
    periodic: bsp.periodic,
    isConstruction: false,
  };
}

/**
 * 依據封口兩端點與向外切線方向建立半圓弧封口 (P1-11)
 * 消除硬編碼 +X 偏移造成的垂直線段三點共線退化問題
 */
export function buildArcCap(
  pPos: Point2D,
  pNeg: Point2D,
  outwardTangent: Point2D,
  distance: number
): SketchArcEntity | null {
  const chord = dist2D(pPos, pNeg);
  if (chord < 1e-4) return null;

  const tLen = Math.hypot(outwardTangent.x, outwardTangent.y);
  const ux = tLen > 1e-6 ? outwardTangent.x / tLen : 1;
  const uy = tLen > 1e-6 ? outwardTangent.y / tLen : 0;

  const midBase: Point2D = {
    x: (pPos.x + pNeg.x) * 0.5,
    y: (pPos.y + pNeg.y) * 0.5,
  };
  const capOffset = Math.max(chord * 0.5, Math.abs(distance) * 0.5);
  const apex: Point2D = {
    x: midBase.x + ux * capOffset,
    y: midBase.y + uy * capOffset,
  };

  const arcData = arcFromStartEndAndPoint(pPos, pNeg, apex);
  if (!arcData) return null;

  return {
    id: generateId('arc-cap'),
    type: 'ARC',
    center: arcData.center,
    radius: arcData.radius,
    startAngle: arcData.startAngle,
    endAngle: arcData.endAngle,
    isConstruction: false,
  };
}

/**
 * 為雙向開放鏈（純直線鏈或線弧混合鏈）加上端點封口 (LINE / ARC)
 */
export function appendBidirectionalCaps(
  posEndPos: { point: Point2D; entityId: string; subIndex: number },
  posEndNeg: { point: Point2D; entityId: string; subIndex: number },
  outwardTangent: Point2D,
  distance: number,
  capEnds: 'LINE' | 'ARC' | 'NONE',
  newEntities: SketchEntity[],
  newConstraints: SketchConstraint[]
): void {
  if (capEnds === 'NONE') return;

  if (capEnds === 'LINE') {
    const cap: SketchLineEntity = {
      id: generateId('line-cap'),
      type: 'LINE',
      start: { ...posEndPos.point },
      end: { ...posEndNeg.point },
      isConstruction: false,
    };
    newEntities.push(cap);
    newConstraints.push(
      {
        id: generateId('c-cap-pos'),
        type: 'COINCIDENT',
        targets: [
          { entityId: posEndPos.entityId, subIndex: posEndPos.subIndex },
          { entityId: cap.id, subIndex: 0 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-cap-neg'),
        type: 'COINCIDENT',
        targets: [
          { entityId: posEndNeg.entityId, subIndex: posEndNeg.subIndex },
          { entityId: cap.id, subIndex: 1 },
        ],
        isDriving: true,
      }
    );
  } else if (capEnds === 'ARC') {
    const capArc = buildArcCap(posEndPos.point, posEndNeg.point, outwardTangent, distance);
    if (capArc) {
      newEntities.push(capArc);
      const sp = arcStartPoint(capArc);
      const startIsPos = dist2D(sp, posEndPos.point) <= dist2D(sp, posEndNeg.point);
      newConstraints.push(
        {
          id: generateId('c-cap-arc-pos'),
          type: 'COINCIDENT',
          targets: [
            { entityId: posEndPos.entityId, subIndex: posEndPos.subIndex },
            { entityId: capArc.id, subIndex: startIsPos ? 0 : 1 },
          ],
          isDriving: true,
        },
        {
          id: generateId('c-cap-arc-neg'),
          type: 'COINCIDENT',
          targets: [
            { entityId: posEndNeg.entityId, subIndex: posEndNeg.subIndex },
            { entityId: capArc.id, subIndex: startIsPos ? 1 : 0 },
          ],
          isDriving: true,
        }
      );
    }
  }
}
