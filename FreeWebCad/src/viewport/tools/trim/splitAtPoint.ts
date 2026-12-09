/**
 * SolidWorks Split (分割實體) 幾何分割與約束遷移模組
 * File: FreeWebCad/src/viewport/tools/trim/splitAtPoint.ts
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
  SketchConstraint,
  ConstraintTarget,
} from '../../../types/sketch';
import {
  arcStartPoint,
  arcEndPoint,
  isAngleBetweenCCW,
} from '../../../utils/sketchGeometry';
import { evaluateBSpline, splitBSplineAtParam } from '../../../utils/bsplineMath';
import { expandSlotInSketchMap, generateId } from './splitEntity';
import { distancePointToLineOrArc } from './extendEntity';

export interface SplitResult {
  newEntities: SketchEntity[];
  removedEntityId: string;
  newConstraints: SketchConstraint[];
  migratedConstraints: SketchConstraint[];
}

/**
 * 計算外部相接圖元在目標圓 / 圓弧圓周上的幾何接觸角（供整圓/圓弧分割約束遷移使用，P2-04）
 */
export function resolvePartnerContactAngle(
  circleCenter: Point2D,
  circleRadius: number,
  partnerEntity: SketchEntity | undefined,
  partnerTarget: ConstraintTarget
): number | null {
  if (!partnerEntity) return null;

  let refPt: Point2D | null = null;
  if (partnerEntity.type === 'POINT') {
    refPt = partnerEntity.position;
  } else if (partnerEntity.type === 'LINE') {
    if (partnerTarget.subIndex === 0) {
      refPt = partnerEntity.start;
    } else if (partnerTarget.subIndex === 1) {
      refPt = partnerEntity.end;
    } else {
      // 線段與圓相切/相接：由圓心向無限直線作垂足取得切點座標
      const dx = partnerEntity.end.x - partnerEntity.start.x;
      const dy = partnerEntity.end.y - partnerEntity.start.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq > 1e-9) {
        const t =
          ((circleCenter.x - partnerEntity.start.x) * dx +
            (circleCenter.y - partnerEntity.start.y) * dy) /
          lenSq;
        refPt = {
          x: partnerEntity.start.x + t * dx,
          y: partnerEntity.start.y + t * dy,
        };
      }
    }
  } else if (partnerEntity.type === 'ARC') {
    if (partnerTarget.subIndex === 0) {
      refPt = arcStartPoint(partnerEntity);
    } else if (partnerTarget.subIndex === 1) {
      refPt = arcEndPoint(partnerEntity);
    } else {
      const dx = partnerEntity.center.x - circleCenter.x;
      const dy = partnerEntity.center.y - circleCenter.y;
      const d = Math.hypot(dx, dy);
      if (d > 1e-6) {
        const ux = dx / d;
        const uy = dy / d;
        const pPlus = { x: circleCenter.x + circleRadius * ux, y: circleCenter.y + circleRadius * uy };
        const pMinus = { x: circleCenter.x - circleRadius * ux, y: circleCenter.y - circleRadius * uy };
        const errPlus = Math.abs(Math.hypot(pPlus.x - partnerEntity.center.x, pPlus.y - partnerEntity.center.y) - partnerEntity.radius);
        const errMinus = Math.abs(Math.hypot(pMinus.x - partnerEntity.center.x, pMinus.y - partnerEntity.center.y) - partnerEntity.radius);
        refPt = errPlus <= errMinus ? pPlus : pMinus;
      }
    }
  } else if (partnerEntity.type === 'CIRCLE') {
    const dx = partnerEntity.center.x - circleCenter.x;
    const dy = partnerEntity.center.y - circleCenter.y;
    const d = Math.hypot(dx, dy);
    if (d > 1e-6) {
      const ux = dx / d;
      const uy = dy / d;
      const pPlus = { x: circleCenter.x + circleRadius * ux, y: circleCenter.y + circleRadius * uy };
      const pMinus = { x: circleCenter.x - circleRadius * ux, y: circleCenter.y - circleRadius * uy };
      const errPlus = Math.abs(Math.hypot(pPlus.x - partnerEntity.center.x, pPlus.y - partnerEntity.center.y) - partnerEntity.radius);
      const errMinus = Math.abs(Math.hypot(pMinus.x - partnerEntity.center.x, pMinus.y - partnerEntity.center.y) - partnerEntity.radius);
      refPt = errPlus <= errMinus ? pPlus : pMinus;
    }
  } else if (partnerEntity.type === 'SLOT') {
    if (partnerTarget.subIndex === 0) refPt = partnerEntity.center1;
    else if (partnerTarget.subIndex === 1) refPt = partnerEntity.center2;
    else {
      refPt = {
        x: (partnerEntity.center1.x + partnerEntity.center2.x) / 2,
        y: (partnerEntity.center1.y + partnerEntity.center2.y) / 2,
      };
    }
  }

  if (!refPt) return null;
  return Math.atan2(refPt.y - circleCenter.y, refPt.x - circleCenter.x);
}

/**
 * 分割線段、圓弧、整圓、橢圓、橢圓弧、B-Spline 或 SLOT 邊界為兩段 (P1-10, P2-04)
 */
export function splitEntityAtPoint(
  entityId: string,
  clickPoint: Point2D,
  allEntities: Record<string, SketchEntity>,
  allConstraints: Record<string, SketchConstraint> = {}
): SplitResult | null {
  const entity = allEntities[entityId];
  if (!entity || entity.isConstruction) return null;

  // 支援對 SLOT 複合圖元統一展開並分割點擊所屬邊界子圖元 (P1-10)
  if (entity.type === 'SLOT') {
    const expanded = expandSlotInSketchMap(entity, allEntities, allConstraints);
    const candidates: (SketchLineEntity | SketchArcEntity)[] = [
      expanded.decomposed.topLine,
      expanded.decomposed.bottomLine,
      expanded.decomposed.leftArc,
      expanded.decomposed.rightArc,
    ];
    let bestBound = candidates[0];
    let bestDist = distancePointToLineOrArc(clickPoint, bestBound);
    for (let i = 1; i < candidates.length; i++) {
      const d = distancePointToLineOrArc(clickPoint, candidates[i]);
      if (d < bestDist) {
        bestDist = d;
        bestBound = candidates[i];
      }
    }

    const subSplit = splitEntityAtPoint(
      bestBound.id,
      clickPoint,
      expanded.entities,
      expanded.constraints
    );
    if (!subSplit) return null;

    const remainingDecomposed = expanded.decomposed.entities.filter(
      (e) => e.id !== bestBound.id
    );

    return {
      newEntities: [...remainingDecomposed, ...subSplit.newEntities],
      removedEntityId: entity.id,
      newConstraints: subSplit.newConstraints,
      migratedConstraints: subSplit.migratedConstraints,
    };
  }

  if (entity.type === 'LINE') {
    const line = entity as SketchLineEntity;
    const vx = line.end.x - line.start.x;
    const vy = line.end.y - line.start.y;
    const lenSq = vx * vx + vy * vy;
    if (lenSq < 1e-6) return null;

    const t = ((clickPoint.x - line.start.x) * vx + (clickPoint.y - line.start.y) * vy) / lenSq;
    if (t <= 0.02 || t >= 0.98) return null;

    const splitPt: Point2D = {
      x: line.start.x + t * vx,
      y: line.start.y + t * vy,
    };

    const lineA: SketchLineEntity = {
      id: generateId('line-split-a'),
      type: 'LINE',
      start: { ...line.start },
      end: { ...splitPt },
      isConstruction: false,
    };

    const lineB: SketchLineEntity = {
      id: generateId('line-split-b'),
      type: 'LINE',
      start: { ...splitPt },
      end: { ...line.end },
      isConstruction: false,
    };

    const hasHorizOrVert = Object.values(allConstraints).some(
      (c) =>
        (c.type === 'HORIZONTAL' || c.type === 'VERTICAL') &&
        c.targets.some((t) => t.entityId === line.id)
    );

    const newConstraints: SketchConstraint[] = [
      {
        id: generateId('c-split-coinc'),
        type: 'COINCIDENT',
        targets: [
          { entityId: lineA.id, subIndex: 1 },
          { entityId: lineB.id, subIndex: 0 },
        ],
        isDriving: true,
      },
    ];

    if (!hasHorizOrVert) {
      newConstraints.push({
        id: generateId('c-split-para'),
        type: 'PARALLEL',
        targets: [
          { entityId: lineA.id, subIndex: -1 },
          { entityId: lineB.id, subIndex: -1 },
        ],
        isDriving: true,
      });
    }

    const migratedConstraints: SketchConstraint[] = [];

    for (const c of Object.values(allConstraints)) {
      const hasTarget = c.targets.some((t) => t.entityId === line.id);
      if (!hasTarget) {
        migratedConstraints.push(c);
        continue;
      }

      if (
        (c.type === 'DISTANCE' || c.type === 'DISTANCE_X' || c.type === 'DISTANCE_Y') &&
        c.targets.length === 1 &&
        c.targets[0].entityId === line.id
      ) {
        migratedConstraints.push({
          ...c,
          targets: [
            { entityId: lineA.id, subIndex: 0 },
            { entityId: lineB.id, subIndex: 1 },
          ],
        });
        continue;
      }

      if (
        c.type === 'HORIZONTAL' ||
        c.type === 'VERTICAL' ||
        c.type === 'PARALLEL' ||
        c.type === 'PERPENDICULAR'
      ) {
        if (c.targets.length === 1) {
          const cA: SketchConstraint = {
            ...c,
            id: generateId('c-migrated-a'),
            targets: c.targets.map((tgt) =>
              tgt.entityId === line.id ? { ...tgt, entityId: lineA.id } : tgt
            ),
          };
          const cB: SketchConstraint = {
            ...c,
            id: generateId('c-migrated-b'),
            targets: c.targets.map((tgt) =>
              tgt.entityId === line.id ? { ...tgt, entityId: lineB.id } : tgt
            ),
          };
          newConstraints.push(cA, cB);
        } else {
          // 雙目標 PARALLEL / PERPENDICULAR 僅遷移至單一子段，避免多線並聯冗餘
          migratedConstraints.push({
            ...c,
            targets: c.targets.map((tgt) =>
              tgt.entityId === line.id ? { ...tgt, entityId: lineA.id } : tgt
            ),
          });
        }
      } else {
        const updatedTargets = c.targets.map((tgt) => {
          if (tgt.entityId !== line.id) return tgt;
          if (tgt.subIndex === 0) return { ...tgt, entityId: lineA.id, subIndex: 0 };
          if (tgt.subIndex === 1) return { ...tgt, entityId: lineB.id, subIndex: 1 };
          return { ...tgt, entityId: lineA.id };
        });
        migratedConstraints.push({
          ...c,
          targets: updatedTargets,
        });
      }
    }

    return {
      newEntities: [lineA, lineB],
      removedEntityId: line.id,
      newConstraints,
      migratedConstraints,
    };
  } else if (entity.type === 'ARC') {
    const arc = entity as SketchArcEntity;
    let clickAngle = Math.atan2(clickPoint.y - arc.center.y, clickPoint.x - arc.center.x);
    if (clickAngle < 0) clickAngle += Math.PI * 2;

    let normStart = arc.startAngle % (Math.PI * 2);
    if (normStart < 0) normStart += Math.PI * 2;
    let sweep = (arc.endAngle - arc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;

    let diff = (clickAngle - normStart) % (Math.PI * 2);
    if (diff < 0) diff += Math.PI * 2;

    if (diff <= 0.05 || diff >= sweep - 0.05) return null;

    const splitAngle = normStart + diff;

    const arcA: SketchArcEntity = {
      id: generateId('arc-split-a'),
      type: 'ARC',
      center: { ...arc.center },
      radius: arc.radius,
      startAngle: normStart,
      endAngle: splitAngle,
      isConstruction: false,
    };

    const arcB: SketchArcEntity = {
      id: generateId('arc-split-b'),
      type: 'ARC',
      center: { ...arc.center },
      radius: arc.radius,
      startAngle: splitAngle,
      endAngle: normStart + sweep,
      isConstruction: false,
    };

    const newConstraints: SketchConstraint[] = [
      {
        id: generateId('c-split-arc-coinc'),
        type: 'COINCIDENT',
        targets: [
          { entityId: arcA.id, subIndex: 1 },
          { entityId: arcB.id, subIndex: 0 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-split-arc-conc'),
        type: 'CONCENTRIC',
        targets: [
          { entityId: arcA.id, subIndex: -1 },
          { entityId: arcB.id, subIndex: -1 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-split-arc-eqrad'),
        type: 'EQUAL_RADIUS',
        targets: [
          { entityId: arcA.id, subIndex: -1 },
          { entityId: arcB.id, subIndex: -1 },
        ],
        isDriving: true,
      },
    ];

    const migratedConstraints: SketchConstraint[] = [];
    for (const c of Object.values(allConstraints)) {
      if (!c.targets.some((t) => t.entityId === arc.id)) {
        migratedConstraints.push(c);
        continue;
      }

      const partnerTarget = c.targets.find((t) => t.entityId !== arc.id);
      let curveTargetArcId = arcA.id;
      if (
        partnerTarget &&
        (c.type === 'TANGENT' || c.type === 'POINT_ON_CURVE')
      ) {
        const contactAng = resolvePartnerContactAngle(
          arc.center,
          arc.radius,
          allEntities[partnerTarget.entityId],
          partnerTarget
        );
        if (contactAng !== null && !isAngleBetweenCCW(contactAng, arcA.startAngle, arcA.endAngle)) {
          curveTargetArcId = arcB.id;
        }
      }

      const updatedTargets = c.targets.map((tgt) => {
        if (tgt.entityId !== arc.id) return tgt;
        if (tgt.subIndex === 0) return { ...tgt, entityId: arcA.id, subIndex: 0 };
        if (tgt.subIndex === 1) return { ...tgt, entityId: arcB.id, subIndex: 1 };
        if (tgt.subIndex === 2) return { ...tgt, entityId: arcA.id, subIndex: 2 };
        return { ...tgt, entityId: curveTargetArcId };
      });
      migratedConstraints.push({
        ...c,
        targets: updatedTargets,
      });
    }

    return {
      newEntities: [arcA, arcB],
      removedEntityId: arc.id,
      newConstraints,
      migratedConstraints,
    };
  } else if (entity.type === 'CIRCLE') {
    const circle = entity as SketchCircleEntity;
    let clickAngle = Math.atan2(clickPoint.y - circle.center.y, clickPoint.x - circle.center.x);
    if (clickAngle < 0) clickAngle += Math.PI * 2;
    const oppAngle = clickAngle + Math.PI;

    const arcA: SketchArcEntity = {
      id: generateId('arc-split-a'),
      type: 'ARC',
      center: { ...circle.center },
      radius: circle.radius,
      startAngle: clickAngle,
      endAngle: oppAngle,
      isConstruction: false,
    };

    const arcB: SketchArcEntity = {
      id: generateId('arc-split-b'),
      type: 'ARC',
      center: { ...circle.center },
      radius: circle.radius,
      startAngle: oppAngle,
      endAngle: clickAngle + Math.PI * 2,
      isConstruction: false,
    };

    const newConstraints: SketchConstraint[] = [
      {
        id: generateId('c-split-circ-coinc1'),
        type: 'COINCIDENT',
        targets: [
          { entityId: arcA.id, subIndex: 1 },
          { entityId: arcB.id, subIndex: 0 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-split-circ-coinc2'),
        type: 'COINCIDENT',
        targets: [
          { entityId: arcB.id, subIndex: 1 },
          { entityId: arcA.id, subIndex: 0 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-split-circ-conc'),
        type: 'CONCENTRIC',
        targets: [
          { entityId: arcA.id, subIndex: -1 },
          { entityId: arcB.id, subIndex: -1 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-split-circ-eqrad'),
        type: 'EQUAL_RADIUS',
        targets: [
          { entityId: arcA.id, subIndex: -1 },
          { entityId: arcB.id, subIndex: -1 },
        ],
        isDriving: true,
      },
    ];

    // 整圓分割約束就近角度區間遷移至 arcA 或 arcB (P2-04)
    const migratedConstraints: SketchConstraint[] = [];
    for (const c of Object.values(allConstraints)) {
      if (!c.targets.some((t) => t.entityId === circle.id)) {
        migratedConstraints.push(c);
        continue;
      }

      const partnerTarget = c.targets.find((t) => t.entityId !== circle.id);
      const isCenterOrRadiusConstraint =
        c.type === 'CONCENTRIC' ||
        c.type === 'EQUAL_RADIUS' ||
        c.type === 'DIAMETER' ||
        c.type === 'BLOCK' ||
        (c.type === 'DISTANCE' && c.targets.length === 1);

      let chosenArcId = arcA.id;
      if (!isCenterOrRadiusConstraint && partnerTarget) {
        const contactAng = resolvePartnerContactAngle(
          circle.center,
          circle.radius,
          allEntities[partnerTarget.entityId],
          partnerTarget
        );
        if (contactAng !== null) {
          chosenArcId = isAngleBetweenCCW(contactAng, arcA.startAngle, arcA.endAngle)
            ? arcA.id
            : arcB.id;
        }
      }

      const updatedTargets = c.targets.map((tgt) => {
        if (tgt.entityId !== circle.id) return tgt;
        if (tgt.subIndex === 2 || tgt.subIndex === 0) {
          return { ...tgt, entityId: arcA.id, subIndex: 2 };
        }
        return { ...tgt, entityId: chosenArcId };
      });
      migratedConstraints.push({
        ...c,
        targets: updatedTargets,
      });
    }

    return {
      newEntities: [arcA, arcB],
      removedEntityId: circle.id,
      newConstraints,
      migratedConstraints,
    };
  } else if (entity.type === 'ELLIPSE') {
    const el = entity as SketchEllipseEntity;
    const cosT = Math.cos(el.rotation);
    const sinT = Math.sin(el.rotation);
    const rx = clickPoint.x - el.center.x;
    const ry = clickPoint.y - el.center.y;
    const lx = rx * cosT + ry * sinT;
    const ly = -rx * sinT + ry * cosT;

    let clickAngle = Math.atan2(lx === 0 && ly === 0 ? 0 : ly / el.minorRadius, lx / el.majorRadius);
    if (clickAngle < 0) clickAngle += Math.PI * 2;
    const oppAngle = clickAngle + Math.PI;

    const arcA: SketchArcOfEllipseEntity = {
      id: generateId('elarc-split-a'),
      type: 'ARC_OF_ELLIPSE',
      center: { ...el.center },
      majorRadius: el.majorRadius,
      minorRadius: el.minorRadius,
      rotation: el.rotation,
      startAngle: clickAngle,
      endAngle: oppAngle,
      isConstruction: false,
    };

    const arcB: SketchArcOfEllipseEntity = {
      id: generateId('elarc-split-b'),
      type: 'ARC_OF_ELLIPSE',
      center: { ...el.center },
      majorRadius: el.majorRadius,
      minorRadius: el.minorRadius,
      rotation: el.rotation,
      startAngle: oppAngle,
      endAngle: clickAngle + Math.PI * 2,
      isConstruction: false,
    };

    const newConstraints: SketchConstraint[] = [
      {
        id: generateId('c-split-el-coinc1'),
        type: 'COINCIDENT',
        targets: [
          { entityId: arcA.id, subIndex: 1 },
          { entityId: arcB.id, subIndex: 0 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-split-el-coinc2'),
        type: 'COINCIDENT',
        targets: [
          { entityId: arcB.id, subIndex: 1 },
          { entityId: arcA.id, subIndex: 0 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-split-el-conc'),
        type: 'CONCENTRIC',
        targets: [
          { entityId: arcA.id, subIndex: -1 },
          { entityId: arcB.id, subIndex: -1 },
        ],
        isDriving: true,
      },
    ];

    const migratedConstraints: SketchConstraint[] = [];
    for (const c of Object.values(allConstraints)) {
      if (!c.targets.some((t) => t.entityId === el.id)) {
        migratedConstraints.push(c);
        continue;
      }
      const updatedTargets = c.targets.map((tgt) => {
        if (tgt.entityId !== el.id) return tgt;
        return { ...tgt, entityId: arcA.id };
      });
      migratedConstraints.push({
        ...c,
        targets: updatedTargets,
      });
    }

    return {
      newEntities: [arcA, arcB],
      removedEntityId: el.id,
      newConstraints,
      migratedConstraints,
    };
  } else if (entity.type === 'ARC_OF_ELLIPSE') {
    const elArc = entity as SketchArcOfEllipseEntity;
    const cosT = Math.cos(elArc.rotation);
    const sinT = Math.sin(elArc.rotation);
    const rx = clickPoint.x - elArc.center.x;
    const ry = clickPoint.y - elArc.center.y;
    const lx = rx * cosT + ry * sinT;
    const ly = -rx * sinT + ry * cosT;

    let clickAngle = Math.atan2(lx === 0 && ly === 0 ? 0 : ly / elArc.minorRadius, lx / elArc.majorRadius);
    if (clickAngle < 0) clickAngle += Math.PI * 2;

    let normStart = elArc.startAngle % (Math.PI * 2);
    if (normStart < 0) normStart += Math.PI * 2;
    let sweep = (elArc.endAngle - elArc.startAngle) % (Math.PI * 2);
    if (sweep <= 0) sweep += Math.PI * 2;

    let diff = (clickAngle - normStart) % (Math.PI * 2);
    if (diff < 0) diff += Math.PI * 2;

    if (diff <= 0.05 || diff >= sweep - 0.05) return null;

    const splitAngle = normStart + diff;

    const arcA: SketchArcOfEllipseEntity = {
      id: generateId('elarc-split-a'),
      type: 'ARC_OF_ELLIPSE',
      center: { ...elArc.center },
      majorRadius: elArc.majorRadius,
      minorRadius: elArc.minorRadius,
      rotation: elArc.rotation,
      startAngle: normStart,
      endAngle: splitAngle,
      isConstruction: false,
    };

    const arcB: SketchArcOfEllipseEntity = {
      id: generateId('elarc-split-b'),
      type: 'ARC_OF_ELLIPSE',
      center: { ...elArc.center },
      majorRadius: elArc.majorRadius,
      minorRadius: elArc.minorRadius,
      rotation: elArc.rotation,
      startAngle: splitAngle,
      endAngle: normStart + sweep,
      isConstruction: false,
    };

    const newConstraints: SketchConstraint[] = [
      {
        id: generateId('c-split-elarc-coinc'),
        type: 'COINCIDENT',
        targets: [
          { entityId: arcA.id, subIndex: 1 },
          { entityId: arcB.id, subIndex: 0 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-split-elarc-conc'),
        type: 'CONCENTRIC',
        targets: [
          { entityId: arcA.id, subIndex: -1 },
          { entityId: arcB.id, subIndex: -1 },
        ],
        isDriving: true,
      },
    ];

    const migratedConstraints: SketchConstraint[] = [];
    for (const c of Object.values(allConstraints)) {
      if (!c.targets.some((t) => t.entityId === elArc.id)) {
        migratedConstraints.push(c);
        continue;
      }
      const updatedTargets = c.targets.map((tgt) => {
        if (tgt.entityId !== elArc.id) return tgt;
        if (tgt.subIndex === 0) return { ...tgt, entityId: arcA.id, subIndex: 0 };
        if (tgt.subIndex === 1) return { ...tgt, entityId: arcB.id, subIndex: 1 };
        return { ...tgt, entityId: arcA.id };
      });
      migratedConstraints.push({
        ...c,
        targets: updatedTargets,
      });
    }

    return {
      newEntities: [arcA, arcB],
      removedEntityId: elArc.id,
      newConstraints,
      migratedConstraints,
    };
  } else if (entity.type === 'BSPLINE') {
    const bsp = entity as SketchBSplineEntity;
    let bestT = 0.5;
    let minDist = Infinity;
    const steps = 64;
    for (let s = 1; s < steps; s++) {
      const t = s / steps;
      const pt = evaluateBSpline(bsp, t);
      const d = Math.hypot(clickPoint.x - pt.x, clickPoint.y - pt.y);
      if (d < minDist) {
        minDist = d;
        bestT = t;
      }
    }

    if (bestT <= 0.02 || bestT >= 0.98) return null;

    const [bspA, bspB] = splitBSplineAtParam(bsp, bestT);

    const newConstraints: SketchConstraint[] = [
      {
        id: generateId('c-split-bsp-coinc'),
        type: 'COINCIDENT',
        targets: [
          { entityId: bspA.id, subIndex: 1 },
          { entityId: bspB.id, subIndex: 0 },
        ],
        isDriving: true,
      },
    ];

    const migratedConstraints: SketchConstraint[] = [];
    for (const c of Object.values(allConstraints)) {
      if (!c.targets.some((t) => t.entityId === bsp.id)) {
        migratedConstraints.push(c);
        continue;
      }
      const updatedTargets = c.targets.map((tgt) => {
        if (tgt.entityId !== bsp.id) return tgt;
        if (tgt.subIndex === 0) return { ...tgt, entityId: bspA.id, subIndex: 0 };
        if (tgt.subIndex === 1) return { ...tgt, entityId: bspB.id, subIndex: 1 };
        return { ...tgt, entityId: bspA.id };
      });
      migratedConstraints.push({
        ...c,
        targets: updatedTargets,
      });
    }

    return {
      newEntities: [bspA, bspB],
      removedEntityId: bsp.id,
      newConstraints,
      migratedConstraints,
    };
  }

  return null;
}
