/**
 * 3D 邊線投影與草圖實體轉換工具 (Convert Entities / 3D Edge Projection)
 * File: FreeWebCad/src/utils/sketchProjection.ts
 *
 * 職責：
 * 1. 將 3D 實體特徵邊線 (Edge3DData) 或外部草圖圖元投影至目標草圖基準面。
 * 2. 幾何重建與曲線擬合：
 *    - 兩點或多點共線擬合為單一直線 (Line)。
 *    - 空間圓形與圓弧擬合為 2D 圓 (Circle) 或圓弧 (Arc)。
 *    - 空間自由曲線離散為連續平滑線段序列。
 * 3. 跨草圖正交投影 (projectOtherSketchEntitiesToPlane)。
 * 4. 供 ConvertEntitiesTool 與草圖轉換/附著引擎共用。
 */

import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchCircleEntity,
  SketchSlotEntity,
  SketchPointEntity,
  SketchConstraint,
  Point2D,
} from '../types/sketch';
import { Vector3D } from '../types/math';
import {
  SketchPlaneDefinition,
  project3Dto2D,
  project2Dto3D,
  dotVec,
  normalizeVec,
  crossVec,
  addVec,
  scaleVec,
} from './sketchPlaneMath';
import {
  arcFromThreePoints,
  arcFromStartEndAndPoint,
  arcStartPoint,
  arcEndPoint,
} from './sketchGeometry';
import { SketchFeature } from '../types/features';

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export interface Edge3DData {
  points: Vector3D[];
  isClosed?: boolean;
}

/**
 * 判定一組 2D 點集是否全部共線 (Collinear)
 */
export function arePointsCollinear(points: Point2D[], tolerance = 1e-3): boolean {
  if (points.length <= 2) return true;
  const p0 = points[0];
  const pLast = points[points.length - 1];

  // 若首尾點重合 (閉合環)，且點數 > 2，則絕非單一條直線段
  if (Math.hypot(pLast.x - p0.x, pLast.y - p0.y) < tolerance) {
    return false;
  }

  const dx = pLast.x - p0.x;
  const dy = pLast.y - p0.y;
  const len = Math.hypot(dx, dy);

  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const dist = Math.abs((p.x - p0.x) * dy - (p.y - p0.y) * dx) / len;
    if (dist > tolerance) {
      return false;
    }
  }
  return true;
}

/**
 * 判定一組 2D 點集是否形成圓或圓弧 (Circular Arc)
 */
export function fitCircleOrArc(
  points: Point2D[],
  tolerance = 0.05
): {
  isCircular: boolean;
  isClosed: boolean;
  center: Point2D;
  radius: number;
  startAngle: number;
  endAngle: number;
} | null {
  if (points.length < 3) return null;

  const pStart = points[0];
  const pMid = points[Math.floor(points.length / 2)];
  const pEnd = points[points.length - 1];

  const isClosed = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) < 1e-3;

  const pSample3 = isClosed ? points[Math.floor((points.length * 2) / 3)] : pEnd;
  const arcFit = arcFromThreePoints(pStart, pMid, pSample3);
  if (!arcFit) return null;

  const { center, radius } = arcFit;

  for (const pt of points) {
    const d = Math.hypot(pt.x - center.x, pt.y - center.y);
    if (Math.abs(d - radius) > tolerance) {
      return null;
    }
  }

  let startAngle = Math.atan2(pStart.y - center.y, pStart.x - center.x);
  let endAngle = Math.atan2(pEnd.y - center.y, pEnd.x - center.x);
  if (startAngle < 0) startAngle += Math.PI * 2;
  if (endAngle < 0) endAngle += Math.PI * 2;

  return {
    isCircular: true,
    isClosed,
    center,
    radius,
    startAngle,
    endAngle,
  };
}

/**
 * 將一組 3D 邊界線點集投影至草圖平面並轉換為 2D 草圖圖元
 */
export function convertSingle3DEdgeToSketch(
  edge: Edge3DData,
  plane: SketchPlaneDefinition
): SketchEntity[] {
  if (edge.points.length < 2) return [];

  const points2D: Point2D[] = edge.points.map((pt) => project3Dto2D(pt, plane));
  const cleaned: Point2D[] = [];
  for (const pt of points2D) {
    if (
      cleaned.length === 0 ||
      Math.hypot(pt.x - cleaned[cleaned.length - 1].x, pt.y - cleaned[cleaned.length - 1].y) > 1e-4
    ) {
      cleaned.push(pt);
    }
  }

  if (cleaned.length < 2) return [];

  if (cleaned.length === 2) {
    return [
      {
        id: generateId('line-converted'),
        type: 'LINE',
        start: { ...cleaned[0] },
        end: { ...cleaned[1] },
        isConstruction: false,
      },
    ];
  }

  if (arePointsCollinear(cleaned)) {
    return [
      {
        id: generateId('line-converted'),
        type: 'LINE',
        start: { ...cleaned[0] },
        end: { ...cleaned[cleaned.length - 1] },
        isConstruction: false,
      },
    ];
  }

  const circFit = fitCircleOrArc(cleaned);
  if (circFit) {
    if (circFit.isClosed) {
      return [
        {
          id: generateId('circle-converted'),
          type: 'CIRCLE',
          center: circFit.center,
          radius: circFit.radius,
          isConstruction: false,
        },
      ];
    } else {
      return [
        {
          id: generateId('arc-converted'),
          type: 'ARC',
          center: circFit.center,
          radius: circFit.radius,
          startAngle: circFit.startAngle,
          endAngle: circFit.endAngle,
          isConstruction: false,
        },
      ];
    }
  }

  const lines: SketchLineEntity[] = [];
  for (let i = 0; i < cleaned.length - 1; i++) {
    lines.push({
      id: generateId('line-converted'),
      type: 'LINE',
      start: { ...cleaned[i] },
      end: { ...cleaned[i + 1] },
      isConstruction: false,
    });
  }
  return lines;
}

/**
 * 批次將 3D 邊線清單轉換為草圖圖元與固定約束
 */
export function convert3DEdgesToSketch(
  edges: Edge3DData[],
  plane: SketchPlaneDefinition
): {
  entities: SketchEntity[];
  constraints: SketchConstraint[];
} {
  const entities: SketchEntity[] = [];
  const constraints: SketchConstraint[] = [];

  for (const edge of edges) {
    const converted = convertSingle3DEdgeToSketch(edge, plane);
    for (const ent of converted) {
      entities.push(ent);

      constraints.push({
        id: generateId('c-fix-converted'),
        type: 'FIXED',
        targets: [{ entityId: ent.id, subIndex: -1 }],
        isDriving: true,
      });
    }

    if (converted.length > 1) {
      for (let i = 0; i < converted.length - 1; i++) {
        const entA = converted[i];
        const entB = converted[i + 1];
        if (entA.type === 'LINE' && entB.type === 'LINE') {
          constraints.push({
            id: generateId('c-coin-converted'),
            type: 'COINCIDENT',
            targets: [
              { entityId: entA.id, subIndex: 1 },
              { entityId: entB.id, subIndex: 0 },
            ],
            isDriving: true,
          });
        }
      }
    }
  }

  return { entities, constraints };
}

/**
 * 跨草圖外部幾何正交投影 (Cross-Sketch Entity Projection)
 */
export function projectOtherSketchEntitiesToPlane(
  sourceSketch: SketchFeature,
  targetPlane: SketchPlaneDefinition,
  targetEntityIds?: string[]
): {
  entities: SketchEntity[];
  constraints: SketchConstraint[];
} {
  const entities: SketchEntity[] = [];
  const constraints: SketchConstraint[] = [];
  const sourcePlane = sourceSketch.plane;

  const sourceList: SketchEntity[] =
    targetEntityIds && targetEntityIds.length > 0
      ? targetEntityIds
          .map((id) => sourceSketch.entities[id])
          .filter((e): e is SketchEntity => Boolean(e))
      : Object.values(sourceSketch.entities);

  const mapPt = (pt2D: Point2D): Point2D =>
    project3Dto2D(project2Dto3D(pt2D, sourcePlane), targetPlane);

  const srcNormal = normalizeVec(sourcePlane.normal);
  const dstNormal = normalizeVec(targetPlane.normal);
  const normalDot = dotVec(srcNormal, dstNormal);
  const isParallelPlane = Math.abs(Math.abs(normalDot) - 1.0) < 1e-4;
  const isOrthogonalPlane = Math.abs(normalDot) < 1e-4;

  const addFixedConstraint = (entityId: string, subIndex = -1) => {
    constraints.push({
      id: generateId('c-fix-projected'),
      type: 'FIXED',
      targets: [{ entityId, subIndex }],
      isDriving: true,
    });
  };

  for (const srcEnt of sourceList) {
    if (srcEnt.type === 'POINT') {
      const pos = mapPt(srcEnt.position);
      const newPt: SketchPointEntity = {
        id: generateId('point-projected'),
        type: 'POINT',
        position: pos,
        isConstruction: srcEnt.isConstruction,
      };
      entities.push(newPt);
      addFixedConstraint(newPt.id, 0);
    } else if (srcEnt.type === 'LINE') {
      const start = mapPt(srcEnt.start);
      const end = mapPt(srcEnt.end);
      if (Math.hypot(end.x - start.x, end.y - start.y) >= 1e-6) {
        const newLine: SketchLineEntity = {
          id: generateId('line-projected'),
          type: 'LINE',
          start,
          end,
          isConstruction: srcEnt.isConstruction,
        };
        entities.push(newLine);
        addFixedConstraint(newLine.id, -1);
      }
    } else if (srcEnt.type === 'CIRCLE') {
      if (isParallelPlane) {
        const center = mapPt(srcEnt.center);
        const newCircle: SketchCircleEntity = {
          id: generateId('circle-projected'),
          type: 'CIRCLE',
          center,
          radius: srcEnt.radius,
          isConstruction: srcEnt.isConstruction,
        };
        entities.push(newCircle);
        addFixedConstraint(newCircle.id, -1);
      } else if (isOrthogonalPlane) {
        const tangent3D = normalizeVec(crossVec(srcNormal, dstNormal));
        const center3D = project2Dto3D(srcEnt.center, sourcePlane);
        const p1 = project3Dto2D(addVec(center3D, scaleVec(tangent3D, -srcEnt.radius)), targetPlane);
        const p2 = project3Dto2D(addVec(center3D, scaleVec(tangent3D, srcEnt.radius)), targetPlane);
        if (Math.hypot(p2.x - p1.x, p2.y - p1.y) >= 1e-6) {
          const newLine: SketchLineEntity = {
            id: generateId('line-projected'),
            type: 'LINE',
            start: p1,
            end: p2,
            isConstruction: srcEnt.isConstruction,
          };
          entities.push(newLine);
          addFixedConstraint(newLine.id, -1);
        }
      } else {
        const samples = 24;
        const pts3D: Vector3D[] = [];
        for (let i = 0; i <= samples; i++) {
          const angle = (i / samples) * Math.PI * 2;
          const pt2D: Point2D = {
            x: srcEnt.center.x + srcEnt.radius * Math.cos(angle),
            y: srcEnt.center.y + srcEnt.radius * Math.sin(angle),
          };
          pts3D.push(project2Dto3D(pt2D, sourcePlane));
        }
        const conv = convert3DEdgesToSketch([{ points: pts3D, isClosed: true }], targetPlane);
        entities.push(...conv.entities);
        constraints.push(...conv.constraints);
      }
    } else if (srcEnt.type === 'ARC') {
      let sweep = srcEnt.endAngle - srcEnt.startAngle;
      while (sweep <= 0) sweep += Math.PI * 2;
      while (sweep > Math.PI * 2) sweep -= Math.PI * 2;

      if (isParallelPlane) {
        const pStart2D = mapPt(arcStartPoint(srcEnt));
        const pEnd2D = mapPt(arcEndPoint(srcEnt));
        const midAngle = srcEnt.startAngle + sweep * 0.5;
        const pMidSrc: Point2D = {
          x: srcEnt.center.x + srcEnt.radius * Math.cos(midAngle),
          y: srcEnt.center.y + srcEnt.radius * Math.sin(midAngle),
        };
        const pMid2D = mapPt(pMidSrc);
        const fitted =
          arcFromStartEndAndPoint(pStart2D, pEnd2D, pMid2D) ??
          arcFromThreePoints(pStart2D, pMid2D, pEnd2D);
        if (fitted) {
          let startAngle = fitted.startAngle;
          let endAngle = fitted.endAngle;
          if (startAngle < 0) startAngle += Math.PI * 2;
          if (endAngle < 0) endAngle += Math.PI * 2;

          const newArc: SketchArcEntity = {
            id: generateId('arc-projected'),
            type: 'ARC',
            center: fitted.center,
            radius: fitted.radius,
            startAngle,
            endAngle,
            isConstruction: srcEnt.isConstruction,
          };
          entities.push(newArc);
          addFixedConstraint(newArc.id, -1);
        }
      } else {
        const samples = 16;
        const pts3D: Vector3D[] = [];
        for (let i = 0; i <= samples; i++) {
          const angle = srcEnt.startAngle + (i / samples) * sweep;
          const pt2D: Point2D = {
            x: srcEnt.center.x + srcEnt.radius * Math.cos(angle),
            y: srcEnt.center.y + srcEnt.radius * Math.sin(angle),
          };
          pts3D.push(project2Dto3D(pt2D, sourcePlane));
        }
        const conv = convert3DEdgesToSketch([{ points: pts3D }], targetPlane);
        entities.push(...conv.entities);
        constraints.push(...conv.constraints);
      }
    } else if (srcEnt.type === 'SLOT') {
      const center1 = mapPt(srcEnt.center1);
      const center2 = mapPt(srcEnt.center2);
      const newSlot: SketchSlotEntity = {
        id: generateId('slot-projected'),
        type: 'SLOT',
        center1,
        center2,
        radius: srcEnt.radius,
        isConstruction: srcEnt.isConstruction,
      };
      entities.push(newSlot);
      addFixedConstraint(newSlot.id, -1);
    }
  }

  return { entities, constraints };
}
