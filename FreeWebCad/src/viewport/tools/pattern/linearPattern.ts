/**
 * 草圖線性陣列 (Linear Pattern) 幾何引擎
 * File: FreeWebCad/src/viewport/tools/pattern/linearPattern.ts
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
  LinearPatternConfig,
} from '../../../types/sketch';
import {
  PatternResult,
  generatePatternId,
  createInternalCoincidentConstraints,
} from './patternHelpers';

export function executeLinearPattern(
  sourceEntities: SketchEntity[],
  config: LinearPatternConfig
): PatternResult {
  const count1 = Math.max(1, Math.floor(config.count || 1));
  const count2 = Math.max(1, Math.floor(config.count2 ?? 1));

  if (count1 * count2 < 2 || sourceEntities.length === 0) {
    return { newEntities: [], newConstraints: [] };
  }

  if (count1 > 1 && config.spacing <= 1e-4) {
    return { newEntities: [], newConstraints: [] };
  }
  const spacing2 = config.spacing2 ?? 20;
  if (count2 > 1 && spacing2 <= 1e-4) {
    return { newEntities: [], newConstraints: [] };
  }

  // Direction 1 單位向量正規化 (預設 X 軸正向)
  let d1x = config.dirX;
  let d1y = config.dirY;
  const mag1 = Math.hypot(d1x, d1y);
  if (mag1 < 1e-6) {
    d1x = 1;
    d1y = 0;
  } else {
    d1x /= mag1;
    d1y /= mag1;
  }
  const isPure1X = Math.abs(d1y) < 1e-4 && Math.abs(Math.abs(d1x) - 1) < 1e-4;
  const isPure1Y = Math.abs(d1x) < 1e-4 && Math.abs(Math.abs(d1y) - 1) < 1e-4;

  // Direction 2 單位向量正規化 (預設 Y 軸正向)
  let d2x = config.dir2X ?? 0;
  let d2y = config.dir2Y ?? 1;
  const mag2 = Math.hypot(d2x, d2y);
  if (mag2 < 1e-6) {
    d2x = 0;
    d2y = 1;
  } else {
    d2x /= mag2;
    d2y /= mag2;
  }
  const isPure2X = Math.abs(d2y) < 1e-4 && Math.abs(Math.abs(d2x) - 1) < 1e-4;
  const isPure2Y = Math.abs(d2x) < 1e-4 && Math.abs(Math.abs(d2y) - 1) < 1e-4;

  // 雙軸啟用時檢查非平行退化
  if (count1 > 1 && count2 > 1) {
    const cross = Math.abs(d1x * d2y - d1y * d2x);
    if (cross < 1e-3) {
      return { newEntities: [], newConstraints: [] };
    }
  }

  const newEntities: SketchEntity[] = [];
  const newConstraints: SketchConstraint[] = [];
  const allInstances: SketchEntity[][] = [];

  // 建立 count2 (列 Rows) × count1 (行 Columns) 網格結構
  const grid: SketchEntity[][][] = [];
  for (let r = 0; r < count2; r++) {
    grid[r] = [];
  }
  grid[0][0] = sourceEntities;

  // 1. 產生所有複本圖元並施加對應原圖元的剛體尺寸保持約束
  for (let r = 0; r < count2; r++) {
    for (let c = 0; c < count1; c++) {
      if (r === 0 && c === 0) continue;

      const offsetX = c * config.spacing * d1x + r * spacing2 * d2x;
      const offsetY = c * config.spacing * d1y + r * spacing2 * d2y;
      const currentInstance: SketchEntity[] = [];

      for (let i = 0; i < sourceEntities.length; i++) {
        const src = sourceEntities[i];

        if (src.type === 'POINT') {
          const pt = src as SketchPointEntity;
          const newPt: SketchPointEntity = {
            id: generatePatternId('pt-pat'),
            type: 'POINT',
            position: { x: pt.position.x + offsetX, y: pt.position.y + offsetY },
            isConstruction: pt.isConstruction,
          };
          newEntities.push(newPt);
          currentInstance.push(newPt);
        } else if (src.type === 'LINE') {
          const l = src as SketchLineEntity;
          const newLine: SketchLineEntity = {
            id: generatePatternId('line-pat'),
            type: 'LINE',
            start: { x: l.start.x + offsetX, y: l.start.y + offsetY },
            end: { x: l.end.x + offsetX, y: l.end.y + offsetY },
            isConstruction: l.isConstruction,
          };
          newEntities.push(newLine);
          currentInstance.push(newLine);

          // 等長約束 (EQUAL_LENGTH) 與平行方向約束 (PARALLEL)
          newConstraints.push(
            {
              id: generatePatternId('c-eq-len'),
              type: 'EQUAL_LENGTH',
              targets: [
                { entityId: l.id, subIndex: -1 },
                { entityId: newLine.id, subIndex: -1 },
              ],
              isDriving: true,
            },
            {
              id: generatePatternId('c-para-pat'),
              type: 'PARALLEL',
              targets: [
                { entityId: l.id, subIndex: -1 },
                { entityId: newLine.id, subIndex: -1 },
              ],
              isDriving: true,
            }
          );
        } else if (src.type === 'CIRCLE') {
          const ci = src as SketchCircleEntity;
          const newCircle: SketchCircleEntity = {
            id: generatePatternId('circle-pat'),
            type: 'CIRCLE',
            center: { x: ci.center.x + offsetX, y: ci.center.y + offsetY },
            radius: ci.radius,
            isConstruction: ci.isConstruction,
          };
          newEntities.push(newCircle);
          currentInstance.push(newCircle);

          newConstraints.push({
            id: generatePatternId('c-eq-rad'),
            type: 'EQUAL_RADIUS',
            targets: [
              { entityId: ci.id, subIndex: -1 },
              { entityId: newCircle.id, subIndex: -1 },
            ],
            isDriving: true,
          });
        } else if (src.type === 'ARC') {
          const a = src as SketchArcEntity;
          const newArc: SketchArcEntity = {
            id: generatePatternId('arc-pat'),
            type: 'ARC',
            center: { x: a.center.x + offsetX, y: a.center.y + offsetY },
            radius: a.radius,
            startAngle: a.startAngle,
            endAngle: a.endAngle,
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
          const newSlot: SketchSlotEntity = {
            id: generatePatternId('slot-pat'),
            type: 'SLOT',
            center1: { x: s.center1.x + offsetX, y: s.center1.y + offsetY },
            center2: { x: s.center2.x + offsetX, y: s.center2.y + offsetY },
            radius: s.radius,
            isConstruction: s.isConstruction,
          };
          newEntities.push(newSlot);
          currentInstance.push(newSlot);

          newConstraints.push(
            {
              id: generatePatternId('c-eq-rad'),
              type: 'EQUAL_RADIUS',
              targets: [
                { entityId: s.id, subIndex: -1 },
                { entityId: newSlot.id, subIndex: -1 },
              ],
              isDriving: true,
            },
            {
              id: generatePatternId('c-para-slot'),
              type: 'PARALLEL',
              targets: [
                { entityId: s.id, subIndex: -1 },
                { entityId: newSlot.id, subIndex: -1 },
              ],
              isDriving: true,
            }
          );
        } else if (src.type === 'ELLIPSE') {
          const el = src as SketchEllipseEntity;
          const newEl: SketchEllipseEntity = {
            id: generatePatternId('ellipse-pat'),
            type: 'ELLIPSE',
            center: { x: el.center.x + offsetX, y: el.center.y + offsetY },
            majorRadius: el.majorRadius,
            minorRadius: el.minorRadius,
            rotation: el.rotation,
            isConstruction: el.isConstruction,
          };
          newEntities.push(newEl);
          currentInstance.push(newEl);
        } else if (src.type === 'ARC_OF_ELLIPSE') {
          const elArc = src as SketchArcOfEllipseEntity;
          const newArc: SketchArcOfEllipseEntity = {
            id: generatePatternId('elarc-pat'),
            type: 'ARC_OF_ELLIPSE',
            center: { x: elArc.center.x + offsetX, y: elArc.center.y + offsetY },
            majorRadius: elArc.majorRadius,
            minorRadius: elArc.minorRadius,
            rotation: elArc.rotation,
            startAngle: elArc.startAngle,
            endAngle: elArc.endAngle,
            isConstruction: elArc.isConstruction,
          };
          newEntities.push(newArc);
          currentInstance.push(newArc);
        } else if (src.type === 'PARABOLA') {
          const pb = src as SketchParabolaEntity;
          const newPb: SketchParabolaEntity = {
            id: generatePatternId('parabola-pat'),
            type: 'PARABOLA',
            vertex: { x: pb.vertex.x + offsetX, y: pb.vertex.y + offsetY },
            focalLength: pb.focalLength,
            rotation: pb.rotation,
            isConstruction: pb.isConstruction,
          };
          newEntities.push(newPb);
          currentInstance.push(newPb);
        } else if (src.type === 'ARC_OF_PARABOLA') {
          const pb = src as SketchArcOfParabolaEntity;
          const newPb: SketchArcOfParabolaEntity = {
            id: generatePatternId('parabola-arc-pat'),
            type: 'ARC_OF_PARABOLA',
            vertex: { x: pb.vertex.x + offsetX, y: pb.vertex.y + offsetY },
            focalLength: pb.focalLength,
            rotation: pb.rotation,
            startParam: pb.startParam,
            endParam: pb.endParam,
            isConstruction: pb.isConstruction,
          };
          newEntities.push(newPb);
          currentInstance.push(newPb);
        } else if (src.type === 'HYPERBOLA') {
          const hyp = src as SketchHyperbolaEntity;
          const newHyp: SketchHyperbolaEntity = {
            id: generatePatternId('hyperbola-pat'),
            type: 'HYPERBOLA',
            center: { x: hyp.center.x + offsetX, y: hyp.center.y + offsetY },
            majorRadius: hyp.majorRadius,
            minorRadius: hyp.minorRadius,
            rotation: hyp.rotation,
            isConstruction: hyp.isConstruction,
          };
          newEntities.push(newHyp);
          currentInstance.push(newHyp);
        } else if (src.type === 'ARC_OF_HYPERBOLA') {
          const hyp = src as SketchArcOfHyperbolaEntity;
          const newHyp: SketchArcOfHyperbolaEntity = {
            id: generatePatternId('hyperbola-arc-pat'),
            type: 'ARC_OF_HYPERBOLA',
            center: { x: hyp.center.x + offsetX, y: hyp.center.y + offsetY },
            majorRadius: hyp.majorRadius,
            minorRadius: hyp.minorRadius,
            rotation: hyp.rotation,
            startParam: hyp.startParam,
            endParam: hyp.endParam,
            isConstruction: hyp.isConstruction,
          };
          newEntities.push(newHyp);
          currentInstance.push(newHyp);
        } else if (src.type === 'BSPLINE') {
          const bsp = src as SketchBSplineEntity;
          const newPoles = bsp.poles.map((p) => ({ x: p.x + offsetX, y: p.y + offsetY }));
          const newBsp: SketchBSplineEntity = {
            id: generatePatternId('bspline-pat'),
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

      grid[r][c] = currentInstance;
      allInstances.push(currentInstance);
    }
  }

  // 2. 代表錨點索引 (圓與弧取圓心 2，其餘取 0)
  const getSubIdx = (ent: SketchEntity): number => {
    return ent.type === 'CIRCLE' ||
      ent.type === 'ARC' ||
      ent.type === 'ELLIPSE' ||
      ent.type === 'ARC_OF_ELLIPSE' ||
      ent.type === 'HYPERBOLA' ||
      ent.type === 'ARC_OF_HYPERBOLA'
      ? 2
      : 0;
  };

  // 2.1 列首 (r, 0) 連向 (r-1, 0) — 沿 Direction 2 施加約束 (r >= 1)
  for (let r = 1; r < count2; r++) {
    const ent0 = grid[r - 1][0][0];
    const ent1 = grid[r][0][0];
    if (!ent0 || !ent1) continue;
    const subIdx0 = getSubIdx(ent0);
    const subIdx1 = getSubIdx(ent1);

    if (isPure2Y) {
      newConstraints.push(
        {
          id: generatePatternId('c-dist-y'),
          type: 'DISTANCE_Y',
          targets: [
            { entityId: ent0.id, subIndex: subIdx0 },
            { entityId: ent1.id, subIndex: subIdx1 },
          ],
          value: spacing2,
          isDriving: true,
        },
        {
          id: generatePatternId('c-align-vert'),
          type: 'VERTICAL',
          targets: [
            { entityId: ent0.id, subIndex: subIdx0 },
            { entityId: ent1.id, subIndex: subIdx1 },
          ],
          isDriving: true,
        }
      );
    } else if (isPure2X) {
      newConstraints.push(
        {
          id: generatePatternId('c-dist-x'),
          type: 'DISTANCE_X',
          targets: [
            { entityId: ent0.id, subIndex: subIdx0 },
            { entityId: ent1.id, subIndex: subIdx1 },
          ],
          value: spacing2,
          isDriving: true,
        },
        {
          id: generatePatternId('c-align-horiz'),
          type: 'HORIZONTAL',
          targets: [
            { entityId: ent0.id, subIndex: subIdx0 },
            { entityId: ent1.id, subIndex: subIdx1 },
          ],
          isDriving: true,
        }
      );
    } else {
      newConstraints.push({
        id: generatePatternId('c-dist'),
        type: 'DISTANCE',
        targets: [
          { entityId: ent0.id, subIndex: subIdx0 },
          { entityId: ent1.id, subIndex: subIdx1 },
        ],
        value: spacing2,
        isDriving: true,
      });
      if (Math.abs(d2x) > 1e-4 && Math.abs(d2y) > 1e-4) {
        newConstraints.push({
          id: generatePatternId('c-dist-y'),
          type: 'DISTANCE_Y',
          targets: [
            { entityId: ent0.id, subIndex: subIdx0 },
            { entityId: ent1.id, subIndex: subIdx1 },
          ],
          value: Math.abs(spacing2 * d2y),
          isDriving: true,
        });
      }
    }
  }

  // 2.2 列內 (r, c) 僅連向左鄰 (r, c-1) — 沿 Direction 1 施加約束 (c >= 1)
  for (let r = 0; r < count2; r++) {
    for (let c = 1; c < count1; c++) {
      const ent0 = grid[r][c - 1][0];
      const ent1 = grid[r][c][0];
      if (!ent0 || !ent1) continue;
      const subIdx0 = getSubIdx(ent0);
      const subIdx1 = getSubIdx(ent1);

      if (isPure1X) {
        newConstraints.push(
          {
            id: generatePatternId('c-dist-x'),
            type: 'DISTANCE_X',
            targets: [
              { entityId: ent0.id, subIndex: subIdx0 },
              { entityId: ent1.id, subIndex: subIdx1 },
            ],
            value: config.spacing,
            isDriving: true,
          },
          {
            id: generatePatternId('c-align-horiz'),
            type: 'HORIZONTAL',
            targets: [
              { entityId: ent0.id, subIndex: subIdx0 },
              { entityId: ent1.id, subIndex: subIdx1 },
            ],
            isDriving: true,
          }
        );
      } else if (isPure1Y) {
        newConstraints.push(
          {
            id: generatePatternId('c-dist-y'),
            type: 'DISTANCE_Y',
            targets: [
              { entityId: ent0.id, subIndex: subIdx0 },
              { entityId: ent1.id, subIndex: subIdx1 },
            ],
            value: config.spacing,
            isDriving: true,
          },
          {
            id: generatePatternId('c-align-vert'),
            type: 'VERTICAL',
            targets: [
              { entityId: ent0.id, subIndex: subIdx0 },
              { entityId: ent1.id, subIndex: subIdx1 },
            ],
            isDriving: true,
          }
        );
      } else {
        newConstraints.push({
          id: generatePatternId('c-dist'),
          type: 'DISTANCE',
          targets: [
            { entityId: ent0.id, subIndex: subIdx0 },
            { entityId: ent1.id, subIndex: subIdx1 },
          ],
          value: config.spacing,
          isDriving: true,
        });
        if (Math.abs(d1x) > 1e-4 && Math.abs(d1y) > 1e-4) {
          newConstraints.push({
            id: generatePatternId('c-dist-x'),
            type: 'DISTANCE_X',
            targets: [
              { entityId: ent0.id, subIndex: subIdx0 },
              { entityId: ent1.id, subIndex: subIdx1 },
            ],
            value: Math.abs(config.spacing * d1x),
            isDriving: true,
          });
        }
      }
    }
  }

  // 3. 自動為各複製實例建立內部重合約束 (保持相連閉環)
  createInternalCoincidentConstraints(allInstances, newConstraints);

  return {
    newEntities,
    newConstraints,
  };
}

/**
 * 執行草圖環狀陣列 (Circular Pattern)
 */
