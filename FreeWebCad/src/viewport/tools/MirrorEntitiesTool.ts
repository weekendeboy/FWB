/**
 * SolidWorks 草圖鏡射 (Mirror Entities) 幾何引擎
 * File: FreeWebCad/src/viewport/tools/MirrorEntitiesTool.ts
 *
 * 規格說明：
 * 1. 支援選取多個來源圖元 (點、線段、圓、圓弧、直槽口) 與 1 條對稱基準線 (中心線或實線)。
 * 2. 對稱座標幾何變換與向量防翻轉演算法 (歷史問題 4.4 RCA 對策)。
 * 3. 約束派發與 DSU 生成樹防冗餘過定義 (P2-03)：
 *    - 內部端點重合使用並查集 (Disjoint Set Union) 生成樹，確保 K 個節點僅建立 K-1 條重合約束，
 *      徹底消除封閉多邊形與多叉節點鏡射後之閉環過定義。
 *    - 已被對稱軸或內部 COINCIDENT 鎖定之線段端點不再重複施壓 SYMMETRIC，確保自由度精準滿秩。
 */

import {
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
  SketchConstraint,
  Point2D,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';

import { type MirroredCurveMeta, buildMirrorConstraints } from './mirrorConstraintBuilder';
export interface MirrorOptions {
  /** 是否複製 (true: 保留原圖元並建立鏡射複本; false: 僅鏡射搬移原圖元) */
  copy?: boolean;
}

export interface MirrorResult {
  newEntities: SketchEntity[];
  modifiedEntities: SketchEntity[];
  newConstraints: SketchConstraint[];
}

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

const TOL = 0.05; // 50 微米 (0.05 mm) 端點容許誤差

/**
 * 將點 P 沿通過 A 且方向為 u 的對稱軸進行法向反射
 */
export function mirrorPointAcrossLine(p: Point2D, lineStart: Point2D, lineEnd: Point2D): Point2D {
  const dx = lineEnd.x - lineStart.x;
  const dy = lineEnd.y - lineStart.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-12) {
    return { ...p };
  }

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const wax = p.x - lineStart.x;
  const way = p.y - lineStart.y;
  const dn = wax * nx + way * ny;

  return {
    x: p.x - 2 * dn * nx,
    y: p.y - 2 * dn * ny,
  };
}

/**
 * 計算點 P 到對稱軸直線之最短垂直距離
 */
export function distanceToLine(p: Point2D, lineStart: Point2D, lineEnd: Point2D): number {
  const dx = lineEnd.x - lineStart.x;
  const dy = lineEnd.y - lineStart.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-12) return Math.hypot(p.x - lineStart.x, p.y - lineStart.y);
  const nx = -dy / len;
  const ny = dx / len;
  return Math.abs((p.x - lineStart.x) * nx + (p.y - lineStart.y) * ny);
}

/**
 * 草圖鏡射運算核心函式
 */
export function mirrorEntities(
  sourceEntities: SketchEntity[],
  symmetryAxis: SketchLineEntity,
  options: MirrorOptions = {}
): MirrorResult {
  const copy = options.copy ?? true;
  const newEntities: SketchEntity[] = [];
  const modifiedEntities: SketchEntity[] = [];
  const newConstraints: SketchConstraint[] = [];

  const axisStart = symmetryAxis.start;
  const axisEnd = symmetryAxis.end;

  const axisDx = axisEnd.x - axisStart.x;
  const axisDy = axisEnd.y - axisStart.y;
  const axisLen = Math.hypot(axisDx, axisDy) || 1;
  const uAxisX = axisDx / axisLen;
  const uAxisY = axisDy / axisLen;

  const idMap = new Map<string, string>();
  const mirroredCurves: MirroredCurveMeta[] = [];
  const pinnedSubIndices = new Map<string, Set<0 | 1>>();

  const markPinned = (entityId: string, sub: 0 | 1) => {
    let set = pinnedSubIndices.get(entityId);
    if (!set) {
      set = new Set<0 | 1>();
      pinnedSubIndices.set(entityId, set);
    }
    set.add(sub);
  };

  for (const ent of sourceEntities) {
    if (ent.id === symmetryAxis.id) continue;

    if (ent.type === 'POINT') {
      const p = ent as SketchPointEntity;
      const mirPos = mirrorPointAcrossLine(p.position, axisStart, axisEnd);

      if (copy) {
        const newPoint: SketchPointEntity = {
          id: generateId('pt-mir'),
          type: 'POINT',
          position: mirPos,
          isConstruction: p.isConstruction,
        };
        newEntities.push(newPoint);
        idMap.set(p.id, newPoint.id);

        if (distanceToLine(p.position, axisStart, axisEnd) < TOL) {
          newConstraints.push({
            id: generateId('c-coin-axis'),
            type: 'COINCIDENT',
            targets: [
              { entityId: p.id, subIndex: -1 },
              { entityId: newPoint.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        } else {
          newConstraints.push({
            id: generateId('c-sym'),
            type: 'SYMMETRIC',
            targets: [
              { entityId: p.id, subIndex: -1 },
              { entityId: newPoint.id, subIndex: -1 },
              { entityId: symmetryAxis.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        }
      } else {
        modifiedEntities.push({
          ...p,
          position: mirPos,
        });
      }
    } else if (ent.type === 'LINE') {
      const l = ent as SketchLineEntity;
      const mirStart = mirrorPointAcrossLine(l.start, axisStart, axisEnd);
      const mirEnd = mirrorPointAcrossLine(l.end, axisStart, axisEnd);

      const v1x = l.end.x - l.start.x;
      const v1y = l.end.y - l.start.y;
      const v2x = mirEnd.x - mirStart.x;
      const v2y = mirEnd.y - mirStart.y;

      const proj1 = v1x * uAxisX + v1y * uAxisY;
      const proj2 = v2x * uAxisX + v2y * uAxisY;

      let finalStart = mirStart;
      let finalEnd = mirEnd;
      let inverted = false;

      if (Math.abs(proj1) > 1e-6 && Math.abs(proj2) > 1e-6 && proj1 * proj2 < 0) {
        finalStart = mirEnd;
        finalEnd = mirStart;
        inverted = true;
      }

      if (copy) {
        const newLine: SketchLineEntity = {
          id: generateId('line-mir'),
          type: 'LINE',
          start: finalStart,
          end: finalEnd,
          isConstruction: l.isConstruction,
        };
        newEntities.push(newLine);
        idMap.set(l.id, newLine.id);
        mirroredCurves.push({ kind: 'LINE', src: l, mir: newLine, inverted });

        if (distanceToLine(l.start, axisStart, axisEnd) < TOL) {
          const mirSub: 0 | 1 = inverted ? 1 : 0;
          newConstraints.push({
            id: generateId('c-coin-axis-s'),
            type: 'COINCIDENT',
            targets: [
              { entityId: l.id, subIndex: 0 },
              { entityId: newLine.id, subIndex: mirSub },
            ],
            isDriving: true,
          });
          markPinned(newLine.id, mirSub);
        }
        if (distanceToLine(l.end, axisStart, axisEnd) < TOL) {
          const mirSub: 0 | 1 = inverted ? 0 : 1;
          newConstraints.push({
            id: generateId('c-coin-axis-e'),
            type: 'COINCIDENT',
            targets: [
              { entityId: l.id, subIndex: 1 },
              { entityId: newLine.id, subIndex: mirSub },
            ],
            isDriving: true,
          });
          markPinned(newLine.id, mirSub);
        }
      } else {
        modifiedEntities.push({
          ...l,
          start: finalStart,
          end: finalEnd,
        });
      }
    } else if (ent.type === 'CIRCLE') {
      const c = ent as SketchCircleEntity;
      const mirCenter = mirrorPointAcrossLine(c.center, axisStart, axisEnd);

      if (copy) {
        const newCircle: SketchCircleEntity = {
          id: generateId('circle-mir'),
          type: 'CIRCLE',
          center: mirCenter,
          radius: c.radius,
          isConstruction: c.isConstruction,
        };
        newEntities.push(newCircle);
        idMap.set(c.id, newCircle.id);

        newConstraints.push(
          {
            id: generateId('c-sym'),
            type: 'SYMMETRIC',
            targets: [
              { entityId: c.id, subIndex: 2 },
              { entityId: newCircle.id, subIndex: 2 },
              { entityId: symmetryAxis.id, subIndex: -1 },
            ],
            isDriving: true,
          },
          {
            id: generateId('c-eq-rad'),
            type: 'EQUAL_RADIUS',
            targets: [
              { entityId: c.id, subIndex: -1 },
              { entityId: newCircle.id, subIndex: -1 },
            ],
            isDriving: true,
          }
        );
      } else {
        modifiedEntities.push({
          ...c,
          center: mirCenter,
        });
      }
    } else if (ent.type === 'ARC') {
      const a = ent as SketchArcEntity;
      const mirCenter = mirrorPointAcrossLine(a.center, axisStart, axisEnd);
      const origStart = arcStartPoint(a);
      const origEnd = arcEndPoint(a);
      const mirEnd = mirrorPointAcrossLine(origEnd, axisStart, axisEnd);

      const sweep = ((a.endAngle - a.startAngle) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || (2 * Math.PI);
      const angStart = (Math.atan2(mirEnd.y - mirCenter.y, mirEnd.x - mirCenter.x) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      const angEnd = angStart + sweep;

      if (copy) {
        const newArc: SketchArcEntity = {
          id: generateId('arc-mir'),
          type: 'ARC',
          center: mirCenter,
          radius: a.radius,
          startAngle: angStart,
          endAngle: angEnd,
          isConstruction: a.isConstruction,
        };
        newEntities.push(newArc);
        idMap.set(a.id, newArc.id);
        mirroredCurves.push({ kind: 'ARC', src: a, mir: newArc, inverted: true });

        if (distanceToLine(origStart, axisStart, axisEnd) < TOL) {
          newConstraints.push({
            id: generateId('c-coin-axis-s'),
            type: 'COINCIDENT',
            targets: [
              { entityId: a.id, subIndex: 0 },
              { entityId: newArc.id, subIndex: 1 },
            ],
            isDriving: true,
          });
          markPinned(newArc.id, 1);
        }
        if (distanceToLine(origEnd, axisStart, axisEnd) < TOL) {
          newConstraints.push({
            id: generateId('c-coin-axis-e'),
            type: 'COINCIDENT',
            targets: [
              { entityId: a.id, subIndex: 1 },
              { entityId: newArc.id, subIndex: 0 },
            ],
            isDriving: true,
          });
          markPinned(newArc.id, 0);
        }
      } else {
        modifiedEntities.push({
          ...a,
          center: mirCenter,
          startAngle: angStart,
          endAngle: angEnd,
        });
      }
    } else if (ent.type === 'SLOT') {
      const s = ent as SketchSlotEntity;
      const mirC1 = mirrorPointAcrossLine(s.center1, axisStart, axisEnd);
      const mirC2 = mirrorPointAcrossLine(s.center2, axisStart, axisEnd);

      if (copy) {
        const newSlot: SketchSlotEntity = {
          id: generateId('slot-mir'),
          type: 'SLOT',
          center1: mirC1,
          center2: mirC2,
          radius: s.radius,
          isConstruction: s.isConstruction,
        };
        newEntities.push(newSlot);
        idMap.set(s.id, newSlot.id);

        newConstraints.push(
          {
            id: generateId('c-sym-slot-c1'),
            type: 'SYMMETRIC',
            targets: [
              { entityId: s.id, subIndex: 0 },
              { entityId: newSlot.id, subIndex: 0 },
              { entityId: symmetryAxis.id, subIndex: -1 },
            ],
            isDriving: true,
          },
          {
            id: generateId('c-sym-slot-c2'),
            type: 'SYMMETRIC',
            targets: [
              { entityId: s.id, subIndex: 1 },
              { entityId: newSlot.id, subIndex: 1 },
              { entityId: symmetryAxis.id, subIndex: -1 },
            ],
            isDriving: true,
          },
          {
            id: generateId('c-eqrad-slot'),
            type: 'EQUAL_RADIUS',
            targets: [
              { entityId: s.id, subIndex: -1 },
              { entityId: newSlot.id, subIndex: -1 },
            ],
            isDriving: true,
          }
        );
      } else {
        modifiedEntities.push({
          ...s,
          center1: mirC1,
          center2: mirC2,
        });
      }
    } else if (ent.type === 'ELLIPSE') {
      const el = ent as SketchEllipseEntity;
      const mirCenter = mirrorPointAcrossLine(el.center, axisStart, axisEnd);
      const axisAngle = Math.atan2(axisDy, axisDx);
      let mirRot = (2 * axisAngle - el.rotation) % (2 * Math.PI);
      if (mirRot < 0) mirRot += 2 * Math.PI;

      if (copy) {
        const newEl: SketchEllipseEntity = {
          id: generateId('ellipse-mir'),
          type: 'ELLIPSE',
          center: mirCenter,
          majorRadius: el.majorRadius,
          minorRadius: el.minorRadius,
          rotation: mirRot,
          isConstruction: el.isConstruction,
        };
        newEntities.push(newEl);
        idMap.set(el.id, newEl.id);

        newConstraints.push({
          id: generateId('c-sym-el'),
          type: 'SYMMETRIC',
          targets: [
            { entityId: el.id, subIndex: 2 },
            { entityId: newEl.id, subIndex: 2 },
            { entityId: symmetryAxis.id, subIndex: -1 },
          ],
          isDriving: true,
        });
      } else {
        modifiedEntities.push({
          ...el,
          center: mirCenter,
          rotation: mirRot,
        });
      }
    } else if (ent.type === 'ARC_OF_ELLIPSE') {
      const elArc = ent as SketchArcOfEllipseEntity;
      const mirCenter = mirrorPointAcrossLine(elArc.center, axisStart, axisEnd);
      const axisAngle = Math.atan2(axisDy, axisDx);
      let mirRot = (2 * axisAngle - elArc.rotation) % (2 * Math.PI);
      if (mirRot < 0) mirRot += 2 * Math.PI;

      let sStart = (2 * Math.PI - elArc.endAngle) % (2 * Math.PI);
      if (sStart < 0) sStart += 2 * Math.PI;
      let sweep = (elArc.endAngle - elArc.startAngle) % (2 * Math.PI);
      if (sweep <= 0) sweep += 2 * Math.PI;
      const sEnd = sStart + sweep;

      if (copy) {
        const newArc: SketchArcOfEllipseEntity = {
          id: generateId('elarc-mir'),
          type: 'ARC_OF_ELLIPSE',
          center: mirCenter,
          majorRadius: elArc.majorRadius,
          minorRadius: elArc.minorRadius,
          rotation: mirRot,
          startAngle: sStart,
          endAngle: sEnd,
          isConstruction: elArc.isConstruction,
        };
        newEntities.push(newArc);
        idMap.set(elArc.id, newArc.id);

        newConstraints.push({
          id: generateId('c-sym-elarc'),
          type: 'SYMMETRIC',
          targets: [
            { entityId: elArc.id, subIndex: 2 },
            { entityId: newArc.id, subIndex: 2 },
            { entityId: symmetryAxis.id, subIndex: -1 },
          ],
          isDriving: true,
        });
      } else {
        modifiedEntities.push({
          ...elArc,
          center: mirCenter,
          rotation: mirRot,
          startAngle: sStart,
          endAngle: sEnd,
        });
      }
    } else if (ent.type === 'PARABOLA') {
      const pb = ent as SketchParabolaEntity;
      const mirVertex = mirrorPointAcrossLine(pb.vertex, axisStart, axisEnd);
      const axisAngle = Math.atan2(axisDy, axisDx);
      let mirRot = (2 * axisAngle - pb.rotation) % (2 * Math.PI);
      if (mirRot < 0) mirRot += 2 * Math.PI;

      if (copy) {
        const newPb: SketchParabolaEntity = {
          id: generateId('parabola-mir'),
          type: 'PARABOLA',
          vertex: mirVertex,
          focalLength: pb.focalLength,
          rotation: mirRot,
          isConstruction: pb.isConstruction,
        };
        newEntities.push(newPb);
        idMap.set(pb.id, newPb.id);
      } else {
        modifiedEntities.push({
          ...pb,
          vertex: mirVertex,
          rotation: mirRot,
        });
      }
    } else if (ent.type === 'ARC_OF_PARABOLA') {
      const pb = ent as SketchArcOfParabolaEntity;
      const mirVertex = mirrorPointAcrossLine(pb.vertex, axisStart, axisEnd);
      const axisAngle = Math.atan2(axisDy, axisDx);
      let mirRot = (2 * axisAngle - pb.rotation) % (2 * Math.PI);
      if (mirRot < 0) mirRot += 2 * Math.PI;

      if (copy) {
        const newPb: SketchArcOfParabolaEntity = {
          id: generateId('parabola-arc-mir'),
          type: 'ARC_OF_PARABOLA',
          vertex: mirVertex,
          focalLength: pb.focalLength,
          rotation: mirRot,
          startParam: -pb.endParam,
          endParam: -pb.startParam,
          isConstruction: pb.isConstruction,
        };
        newEntities.push(newPb);
        idMap.set(pb.id, newPb.id);
      } else {
        modifiedEntities.push({
          ...pb,
          vertex: mirVertex,
          rotation: mirRot,
          startParam: -pb.endParam,
          endParam: -pb.startParam,
        });
      }
    } else if (ent.type === 'HYPERBOLA') {
      const hyp = ent as SketchHyperbolaEntity;
      const mirCenter = mirrorPointAcrossLine(hyp.center, axisStart, axisEnd);
      const axisAngle = Math.atan2(axisDy, axisDx);
      let mirRot = (2 * axisAngle - hyp.rotation) % (2 * Math.PI);
      if (mirRot < 0) mirRot += 2 * Math.PI;

      if (copy) {
        const newHyp: SketchHyperbolaEntity = {
          id: generateId('hyperbola-mir'),
          type: 'HYPERBOLA',
          center: mirCenter,
          majorRadius: hyp.majorRadius,
          minorRadius: hyp.minorRadius,
          rotation: mirRot,
          isConstruction: hyp.isConstruction,
        };
        newEntities.push(newHyp);
        idMap.set(hyp.id, newHyp.id);
      } else {
        modifiedEntities.push({
          ...hyp,
          center: mirCenter,
          rotation: mirRot,
        });
      }
    } else if (ent.type === 'ARC_OF_HYPERBOLA') {
      const hyp = ent as SketchArcOfHyperbolaEntity;
      const mirCenter = mirrorPointAcrossLine(hyp.center, axisStart, axisEnd);
      const axisAngle = Math.atan2(axisDy, axisDx);
      let mirRot = (2 * axisAngle - hyp.rotation) % (2 * Math.PI);
      if (mirRot < 0) mirRot += 2 * Math.PI;

      if (copy) {
        const newHyp: SketchArcOfHyperbolaEntity = {
          id: generateId('hyperbola-arc-mir'),
          type: 'ARC_OF_HYPERBOLA',
          center: mirCenter,
          majorRadius: hyp.majorRadius,
          minorRadius: hyp.minorRadius,
          rotation: mirRot,
          startParam: -hyp.endParam,
          endParam: -hyp.startParam,
          isConstruction: hyp.isConstruction,
        };
        newEntities.push(newHyp);
        idMap.set(hyp.id, newHyp.id);
      } else {
        modifiedEntities.push({
          ...hyp,
          center: mirCenter,
          rotation: mirRot,
          startParam: -hyp.endParam,
          endParam: -hyp.startParam,
        });
      }
    } else if (ent.type === 'BSPLINE') {
      const bsp = ent as SketchBSplineEntity;
      const mirPoles = bsp.poles.map((p) => mirrorPointAcrossLine(p, axisStart, axisEnd));

      if (copy) {
        const newBsp: SketchBSplineEntity = {
          id: generateId('bspline-mir'),
          type: 'BSPLINE',
          degree: bsp.degree,
          poles: mirPoles,
          knots: bsp.knots ? [...bsp.knots] : undefined,
          mults: bsp.mults ? [...bsp.mults] : undefined,
          weights: bsp.weights ? [...bsp.weights] : undefined,
          periodic: bsp.periodic,
          isConstruction: bsp.isConstruction,
        };
        newEntities.push(newBsp);
        idMap.set(bsp.id, newBsp.id);
      } else {
        modifiedEntities.push({
          ...bsp,
          poles: mirPoles,
        });
      }
    }
  }

  const built = buildMirrorConstraints({ copy, newEntities, mirroredCurves, symmetryAxis, pinnedSubIndices, markPinned, TOL, generateId });
  newConstraints.push(...built);

  return {
    newEntities,
    modifiedEntities,
    newConstraints,
  };
}

/**
 * MirrorEntitiesTool 類別介面
 */
export class MirrorEntitiesTool {
  public static execute(
    sourceEntities: SketchEntity[],
    symmetryAxis: SketchLineEntity,
    options: MirrorOptions = {}
  ): MirrorResult {
    return mirrorEntities(sourceEntities, symmetryAxis, options);
  }

  public static mirrorEntities = mirrorEntities;
}
