/**
 * 草圖環狀陣列 (Circular Pattern) 幾何引擎
 * File: FreeWebCad/src/viewport/tools/pattern/circularPattern.ts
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
  CircularPatternConfig,
  Point2D,
} from '../../../types/sketch';
import {
  PatternResult,
  generatePatternId,
  rotatePoint,
  createInternalCoincidentConstraints,
} from './patternHelpers';

export function executeCircularPattern(
  sourceEntities: SketchEntity[],
  config: CircularPatternConfig
): PatternResult {
  const { center, count, totalAngle } = config;
  if (count < 2 || sourceEntities.length === 0) {
    return { newEntities: [], newConstraints: [] };
  }

  // 計算角度步進 (deg 轉 rad)：equalSpacing=false 時代表每次步進角度即為 totalAngle
  const angleStepDeg = (config.equalSpacing ?? true) ? totalAngle / count : totalAngle;
  const angleStepRad = (angleStepDeg * Math.PI) / 180;

  const newEntities: SketchEntity[] = [];
  const newConstraints: SketchConstraint[] = [];
  const instances: SketchEntity[][] = [];

  const getAnchorSubIdx = (ent: SketchEntity): number => {
    return ent.type === 'CIRCLE' ||
      ent.type === 'ARC' ||
      ent.type === 'ELLIPSE' ||
      ent.type === 'ARC_OF_ELLIPSE' ||
      ent.type === 'HYPERBOLA' ||
      ent.type === 'ARC_OF_HYPERBOLA'
      ? 2
      : 0;
  };

  const getAnchorPoint = (ent: SketchEntity): Point2D | null => {
    if (ent.type === 'POINT') return ent.position;
    if (ent.type === 'LINE') return ent.start;
    if (ent.type === 'CIRCLE' || ent.type === 'ARC') return ent.center;
    if (ent.type === 'SLOT') return ent.center1;
    if (ent.type === 'ELLIPSE' || ent.type === 'ARC_OF_ELLIPSE') return ent.center;
    if (ent.type === 'PARABOLA' || ent.type === 'ARC_OF_PARABOLA') return ent.vertex;
    if (ent.type === 'HYPERBOLA' || ent.type === 'ARC_OF_HYPERBOLA') return ent.center;
    if (ent.type === 'BSPLINE' && ent.poles.length > 0) return ent.poles[0];
    return null;
  };

  const isCenterOrigin = Math.hypot(center.x, center.y) < 1e-4;
  const stepSin = Math.abs(Math.sin(angleStepRad));
  const isCollinearStep = stepSin < 1e-3;

  for (let k = 1; k < count; k++) {
    const rot = k * angleStepRad;
    const currentInstance: SketchEntity[] = [];

    for (let i = 0; i < sourceEntities.length; i++) {
      const src = sourceEntities[i];

      if (src.type === 'POINT') {
        const pt = src as SketchPointEntity;
        const newPos = rotatePoint(pt.position, center, rot);
        const newPt: SketchPointEntity = {
          id: generatePatternId('pt-circ-pat'),
          type: 'POINT',
          position: newPos,
          isConstruction: pt.isConstruction,
        };
        newEntities.push(newPt);
        currentInstance.push(newPt);
      } else if (src.type === 'LINE') {
        const l = src as SketchLineEntity;
        const newStart = rotatePoint(l.start, center, rot);
        const newEnd = rotatePoint(l.end, center, rot);
        const newLine: SketchLineEntity = {
          id: generatePatternId('line-circ-pat'),
          type: 'LINE',
          start: newStart,
          end: newEnd,
          isConstruction: l.isConstruction,
        };
        newEntities.push(newLine);
        currentInstance.push(newLine);

        newConstraints.push({
          id: generatePatternId('c-eq-len'),
          type: 'EQUAL_LENGTH',
          targets: [
            { entityId: l.id, subIndex: -1 },
            { entityId: newLine.id, subIndex: -1 },
          ],
          isDriving: true,
        });

        // 依旋轉角建立方向角度關聯約束 (PARALLEL / PERPENDICULAR / ANGLE) (P2-02)
        if (Math.abs(Math.sin(rot)) < 1e-4) {
          newConstraints.push({
            id: generatePatternId('c-circ-para'),
            type: 'PARALLEL',
            targets: [
              { entityId: l.id, subIndex: -1 },
              { entityId: newLine.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        } else if (Math.abs(Math.cos(rot)) < 1e-4) {
          newConstraints.push({
            id: generatePatternId('c-circ-perp'),
            type: 'PERPENDICULAR',
            targets: [
              { entityId: l.id, subIndex: -1 },
              { entityId: newLine.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        } else {
          const v1x = l.end.x - l.start.x;
          const v1y = l.end.y - l.start.y;
          const v2x = newLine.end.x - newLine.start.x;
          const v2y = newLine.end.y - newLine.start.y;
          const len1 = Math.hypot(v1x, v1y);
          const len2 = Math.hypot(v2x, v2y);
          if (len1 > 1e-6 && len2 > 1e-6) {
            const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
            const deg = (Math.acos(cosA) * 180) / Math.PI;
            if (deg > 1e-3 && deg < 180 - 1e-3) {
              newConstraints.push({
                id: generatePatternId('c-circ-ang'),
                type: 'ANGLE',
                targets: [
                  { entityId: l.id, subIndex: -1 },
                  { entityId: newLine.id, subIndex: -1 },
                ],
                value: deg,
                isDriving: true,
              });
            }
          }
        }
      } else if (src.type === 'CIRCLE') {
        const c = src as SketchCircleEntity;
        const newCenter = rotatePoint(c.center, center, rot);
        const newCircle: SketchCircleEntity = {
          id: generatePatternId('circle-circ-pat'),
          type: 'CIRCLE',
          center: newCenter,
          radius: c.radius,
          isConstruction: c.isConstruction,
        };
        newEntities.push(newCircle);
        currentInstance.push(newCircle);

        newConstraints.push({
          id: generatePatternId('c-eq-rad'),
          type: 'EQUAL_RADIUS',
          targets: [
            { entityId: c.id, subIndex: -1 },
            { entityId: newCircle.id, subIndex: -1 },
          ],
          isDriving: true,
        });
      } else if (src.type === 'ARC') {
        const a = src as SketchArcEntity;
        const newCenter = rotatePoint(a.center, center, rot);
        const newArc: SketchArcEntity = {
          id: generatePatternId('arc-circ-pat'),
          type: 'ARC',
          center: newCenter,
          radius: a.radius,
          startAngle: a.startAngle + rot,
          endAngle: a.endAngle + rot,
          isConstruction: a.isConstruction,
        };
        newEntities.push(newArc);
        currentInstance.push(newArc);

        newConstraints.push({
          id: generatePatternId('c-eq-rad'),
          type: 'EQUAL_RADIUS',
          targets: [
            { entityId: a.id, subIndex: -1 },
            { entityId: newArc.id, subIndex: -1 },
          ],
          isDriving: true,
        });
      } else if (src.type === 'SLOT') {
        const s = src as SketchSlotEntity;
        const newC1 = rotatePoint(s.center1, center, rot);
        const newC2 = rotatePoint(s.center2, center, rot);
        const newSlot: SketchSlotEntity = {
          id: generatePatternId('slot-circ-pat'),
          type: 'SLOT',
          center1: newC1,
          center2: newC2,
          radius: s.radius,
          isConstruction: s.isConstruction,
        };
        newEntities.push(newSlot);
        currentInstance.push(newSlot);

        newConstraints.push({
          id: generatePatternId('c-eqrad-slot'),
          type: 'EQUAL_RADIUS',
          targets: [
            { entityId: s.id, subIndex: -1 },
            { entityId: newSlot.id, subIndex: -1 },
          ],
          isDriving: true,
        });
      } else if (src.type === 'ELLIPSE') {
        const el = src as SketchEllipseEntity;
        const newCenter = rotatePoint(el.center, center, rot);
        const newRot = (el.rotation + rot) % (2 * Math.PI);
        const newEl: SketchEllipseEntity = {
          id: generatePatternId('ellipse-circ-pat'),
          type: 'ELLIPSE',
          center: newCenter,
          majorRadius: el.majorRadius,
          minorRadius: el.minorRadius,
          rotation: newRot,
          isConstruction: el.isConstruction,
        };
        newEntities.push(newEl);
        currentInstance.push(newEl);
      } else if (src.type === 'ARC_OF_ELLIPSE') {
        const elArc = src as SketchArcOfEllipseEntity;
        const newCenter = rotatePoint(elArc.center, center, rot);
        const newRot = (elArc.rotation + rot) % (2 * Math.PI);
        const newArc: SketchArcOfEllipseEntity = {
          id: generatePatternId('elarc-circ-pat'),
          type: 'ARC_OF_ELLIPSE',
          center: newCenter,
          majorRadius: elArc.majorRadius,
          minorRadius: elArc.minorRadius,
          rotation: newRot,
          startAngle: elArc.startAngle,
          endAngle: elArc.endAngle,
          isConstruction: elArc.isConstruction,
        };
        newEntities.push(newArc);
        currentInstance.push(newArc);
      } else if (src.type === 'PARABOLA') {
        const pb = src as SketchParabolaEntity;
        const newVertex = rotatePoint(pb.vertex, center, rot);
        const newRot = (pb.rotation + rot) % (2 * Math.PI);
        const newPb: SketchParabolaEntity = {
          id: generatePatternId('parabola-circ-pat'),
          type: 'PARABOLA',
          vertex: newVertex,
          focalLength: pb.focalLength,
          rotation: newRot,
          isConstruction: pb.isConstruction,
        };
        newEntities.push(newPb);
        currentInstance.push(newPb);
      } else if (src.type === 'ARC_OF_PARABOLA') {
        const pb = src as SketchArcOfParabolaEntity;
        const newVertex = rotatePoint(pb.vertex, center, rot);
        const newRot = (pb.rotation + rot) % (2 * Math.PI);
        const newPb: SketchArcOfParabolaEntity = {
          id: generatePatternId('parabola-arc-circ-pat'),
          type: 'ARC_OF_PARABOLA',
          vertex: newVertex,
          focalLength: pb.focalLength,
          rotation: newRot,
          startParam: pb.startParam,
          endParam: pb.endParam,
          isConstruction: pb.isConstruction,
        };
        newEntities.push(newPb);
        currentInstance.push(newPb);
      } else if (src.type === 'HYPERBOLA') {
        const hyp = src as SketchHyperbolaEntity;
        const newCenter = rotatePoint(hyp.center, center, rot);
        const newRot = (hyp.rotation + rot) % (2 * Math.PI);
        const newHyp: SketchHyperbolaEntity = {
          id: generatePatternId('hyperbola-circ-pat'),
          type: 'HYPERBOLA',
          center: newCenter,
          majorRadius: hyp.majorRadius,
          minorRadius: hyp.minorRadius,
          rotation: newRot,
          isConstruction: hyp.isConstruction,
        };
        newEntities.push(newHyp);
        currentInstance.push(newHyp);
      } else if (src.type === 'ARC_OF_HYPERBOLA') {
        const hyp = src as SketchArcOfHyperbolaEntity;
        const newCenter = rotatePoint(hyp.center, center, rot);
        const newRot = (hyp.rotation + rot) % (2 * Math.PI);
        const newHyp: SketchArcOfHyperbolaEntity = {
          id: generatePatternId('hyperbola-arc-circ-pat'),
          type: 'ARC_OF_HYPERBOLA',
          center: newCenter,
          majorRadius: hyp.majorRadius,
          minorRadius: hyp.minorRadius,
          rotation: newRot,
          startParam: hyp.startParam,
          endParam: hyp.endParam,
          isConstruction: hyp.isConstruction,
        };
        newEntities.push(newHyp);
        currentInstance.push(newHyp);
      } else if (src.type === 'BSPLINE') {
        const bsp = src as SketchBSplineEntity;
        const newPoles = bsp.poles.map((p) => rotatePoint(p, center, rot));
        const newBsp: SketchBSplineEntity = {
          id: generatePatternId('bspline-circ-pat'),
          type: 'BSPLINE',
          degree: bsp.degree,
          poles: newPoles,
          knots: bsp.knots ? [...bsp.knots] : undefined,
          mults: bsp.mults ? [...bsp.mults] : undefined,
          weights: bsp.weights ? [...bsp.weights] : undefined,
          periodic: bsp.periodic,
          isConstruction: bsp.isConstruction,
        };
        newEntities.push(newBsp);
        currentInstance.push(newBsp);
      }
    }

    // 為各旋轉實例的代表錨點建立對旋轉中心與前鄰實例的幾何約束，確保拖曳維持圓周分佈 (P2-02)
    const prevInstance = k === 1 ? sourceEntities : instances[k - 2];
    const prevEnt0 = prevInstance[0];
    const currEnt0 = currentInstance[0];
    if (prevEnt0 && currEnt0) {
      const prevPt = getAnchorPoint(prevEnt0);
      const currPt = getAnchorPoint(currEnt0);
      const subPrev = getAnchorSubIdx(prevEnt0);
      const subCurr = getAnchorSubIdx(currEnt0);

      if (prevPt && currPt) {
        const radiusToCenter = Math.hypot(currPt.x - center.x, currPt.y - center.y);
        const dChord = Math.hypot(currPt.x - prevPt.x, currPt.y - prevPt.y);

        if (radiusToCenter < 1e-4) {
          if (
            (prevEnt0.type === 'CIRCLE' || prevEnt0.type === 'ARC') &&
            (currEnt0.type === 'CIRCLE' || currEnt0.type === 'ARC')
          ) {
            newConstraints.push({
              id: generatePatternId('c-circ-conc'),
              type: 'CONCENTRIC',
              targets: [
                { entityId: prevEnt0.id, subIndex: -1 },
                { entityId: currEnt0.id, subIndex: -1 },
              ],
              isDriving: true,
            });
          } else {
            newConstraints.push({
              id: generatePatternId('c-circ-coinc'),
              type: 'COINCIDENT',
              targets: [
                { entityId: prevEnt0.id, subIndex: subPrev },
                { entityId: currEnt0.id, subIndex: subCurr },
              ],
              isDriving: true,
            });
          }
        } else if (dChord > 1e-4) {
          if (isCenterOrigin && !isCollinearStep) {
            // 旋轉中心為原點且非 180° 共線時：半徑距原點 + 相鄰弦長，嚴格 2 方程式滿秩維持圓周軌跡
            newConstraints.push(
              {
                id: generatePatternId('c-circ-rad-origin'),
                type: 'DISTANCE',
                targets: [
                  { entityId: currEnt0.id, subIndex: subCurr },
                  { entityId: 'ORIGIN', subIndex: 0 },
                ],
                value: radiusToCenter,
                isDriving: true,
              },
              {
                id: generatePatternId('c-circ-chord'),
                type: 'DISTANCE',
                targets: [
                  { entityId: prevEnt0.id, subIndex: subPrev },
                  { entityId: currEnt0.id, subIndex: subCurr },
                ],
                value: dChord,
                isDriving: true,
              }
            );
          } else {
            const dx = currPt.x - prevPt.x;
            const dy = currPt.y - prevPt.y;
            if (Math.abs(dx) < 1e-4) {
              newConstraints.push(
                {
                  id: generatePatternId('c-circ-vert'),
                  type: 'VERTICAL',
                  targets: [
                    { entityId: prevEnt0.id, subIndex: subPrev },
                    { entityId: currEnt0.id, subIndex: subCurr },
                  ],
                  isDriving: true,
                },
                {
                  id: generatePatternId('c-circ-dy'),
                  type: 'DISTANCE_Y',
                  targets: [
                    { entityId: prevEnt0.id, subIndex: subPrev },
                    { entityId: currEnt0.id, subIndex: subCurr },
                  ],
                  value: Math.abs(dy),
                  isDriving: true,
                }
              );
            } else if (Math.abs(dy) < 1e-4) {
              newConstraints.push(
                {
                  id: generatePatternId('c-circ-horiz'),
                  type: 'HORIZONTAL',
                  targets: [
                    { entityId: prevEnt0.id, subIndex: subPrev },
                    { entityId: currEnt0.id, subIndex: subCurr },
                  ],
                  isDriving: true,
                },
                {
                  id: generatePatternId('c-circ-dx'),
                  type: 'DISTANCE_X',
                  targets: [
                    { entityId: prevEnt0.id, subIndex: subPrev },
                    { entityId: currEnt0.id, subIndex: subCurr },
                  ],
                  value: Math.abs(dx),
                  isDriving: true,
                }
              );
            } else {
              newConstraints.push({
                id: generatePatternId('c-circ-chord'),
                type: 'DISTANCE',
                targets: [
                  { entityId: prevEnt0.id, subIndex: subPrev },
                  { entityId: currEnt0.id, subIndex: subCurr },
                ],
                value: dChord,
                isDriving: true,
              });
              if (Math.abs(dx) >= Math.abs(dy)) {
                newConstraints.push({
                  id: generatePatternId('c-circ-dy'),
                  type: 'DISTANCE_Y',
                  targets: [
                    { entityId: prevEnt0.id, subIndex: subPrev },
                    { entityId: currEnt0.id, subIndex: subCurr },
                  ],
                  value: Math.abs(dy),
                  isDriving: true,
                });
              } else {
                newConstraints.push({
                  id: generatePatternId('c-circ-dx'),
                  type: 'DISTANCE_X',
                  targets: [
                    { entityId: prevEnt0.id, subIndex: subPrev },
                    { entityId: currEnt0.id, subIndex: subCurr },
                  ],
                  value: Math.abs(dx),
                  isDriving: true,
                });
              }
            }
          }
        }
      }
    }

    instances.push(currentInstance);
  }

  // 自動為各旋轉實例建立內部重合約束
  createInternalCoincidentConstraints(instances, newConstraints);

  return {
    newEntities,
    newConstraints,
  };
}

/**
 * PatternEntitiesTool 類別介面
 */
