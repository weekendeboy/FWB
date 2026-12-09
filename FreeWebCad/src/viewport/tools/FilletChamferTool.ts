/**
 * SolidWorks 草圖圓角 (Sketch Fillet) 與草圖倒角 (Sketch Chamfer) 核心幾何運算引擎
 * File: FreeWebCad/src/viewport/tools/FilletChamferTool.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
} from '../../types/sketch';
import { generateId } from './trim/splitEntity';
import {
  type FilletableEntity,
  type CurveIntersectionInfo,
  normalizeAngle,
  findIntersectionOrSharedEndpoint,
  findCurveIntersectionOrSharedEndpoint,
  migrateCornerConstraints,
} from './fillet/filletChamferMath';
import { computeCurveFillet } from './fillet/computeCurveFillet';

export type { FilletableEntity, CurveIntersectionInfo };
export { findIntersectionOrSharedEndpoint, findCurveIntersectionOrSharedEndpoint };

export interface FilletResult {
  newArc: SketchArcEntity;
  trimmedLines: SketchLineEntity[];
  trimmedEntities: (SketchLineEntity | SketchArcEntity)[];
  newConstraints: SketchConstraint[];
  migratedConstraints: SketchConstraint[];
  virtualCornerPoint?: SketchPointEntity;
}

export interface ChamferResult {
  newChamferLine: SketchLineEntity;
  trimmedLines: SketchLineEntity[];
  trimmedEntities: (SketchLineEntity | SketchArcEntity)[];
  newConstraints: SketchConstraint[];
  migratedConstraints: SketchConstraint[];
  virtualCornerPoint?: SketchPointEntity;
}

export interface ChamferOptions {
  preserveCorner?: boolean;
  mode?: 'EQUAL_DISTANCE' | 'TWO_DISTANCES' | 'ANGLE_DISTANCE';
  angleDeg?: number;
}

export interface FilletOptions {
  preserveCorner?: boolean;
  hintPoint?: Point2D;
}

export interface CornerCandidate {
  point: Point2D;
  entity1: SketchLineEntity | SketchArcEntity;
  entity2: SketchLineEntity | SketchArcEntity;
  entity1EndpointIndex: 0 | 1; // 0: start, 1: end
  entity2EndpointIndex: 0 | 1;
  line1?: SketchLineEntity;
  line2?: SketchLineEntity;
  line1EndpointIndex?: 0 | 1;
  line2EndpointIndex?: 0 | 1;
}

export interface FilletChamferPreviewState {
  newArc?: SketchArcEntity;
  newChamferLine?: SketchLineEntity;
  trimmedEntities?: (SketchLineEntity | SketchArcEntity)[];
  errorReason?: string | null;
  cursorPoint?: Point2D | null;
}

export type FilletPreviewListener = (state: FilletChamferPreviewState | null) => void;
let activeFilletPreviewState: FilletChamferPreviewState | null = null;
const filletPreviewListeners: Set<FilletPreviewListener> = new Set();

export function setActiveFilletPreview(state: FilletChamferPreviewState | null): void {
  activeFilletPreviewState = state;
  filletPreviewListeners.forEach((listener) => listener(state));
}

export function getActiveFilletPreview(): FilletChamferPreviewState | null {
  return activeFilletPreviewState;
}

export function subscribeFilletPreview(listener: FilletPreviewListener): () => void {
  filletPreviewListeners.add(listener);
  return () => {
    filletPreviewListeners.delete(listener);
  };
}

/**
 * 計算兩直線草圖圓角 (Sketch Fillet) 純幾何與約束推導
 */
export function computeLineLineFillet(
  line1: SketchLineEntity,
  line2: SketchLineEntity,
  radius: number,
  existingConstraints: Record<string, SketchConstraint> = {},
  options?: FilletOptions
): FilletResult | null {
  if (radius <= 1e-4) return null;

  const cornerInfo = findIntersectionOrSharedEndpoint(line1, line2);
  if (!cornerInfo) return null;

  const P = cornerInfo.intersection;
  const otherPt1 = cornerInfo.l1End === 0 ? line1.end : line1.start;
  const otherPt2 = cornerInfo.l2End === 0 ? line2.end : line2.start;

  const v1 = { x: otherPt1.x - P.x, y: otherPt1.y - P.y };
  const v2 = { x: otherPt2.x - P.x, y: otherPt2.y - P.y };

  const len1 = Math.hypot(v1.x, v1.y);
  const len2 = Math.hypot(v2.x, v2.y);
  if (len1 < 1e-4 || len2 < 1e-4) return null;

  const u1 = { x: v1.x / len1, y: v1.y / len1 };
  const u2 = { x: v2.x / len2, y: v2.y / len2 };

  const dot = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
  if (dot > 0.9999 || dot < -0.9999) return null;

  const theta = Math.acos(dot);
  const halfTheta = theta / 2;
  const tanHalf = Math.tan(halfTheta);
  const sinHalf = Math.sin(halfTheta);

  if (tanHalf < 1e-5 || sinHalf < 1e-5) return null;

  const tanDist = radius / tanHalf;
  if (tanDist >= len1 || tanDist >= len2) {
    return null;
  }

  const T1: Point2D = { x: P.x + tanDist * u1.x, y: P.y + tanDist * u1.y };
  const T2: Point2D = { x: P.x + tanDist * u2.x, y: P.y + tanDist * u2.y };

  const bisectorX = u1.x + u2.x;
  const bisectorY = u1.y + u2.y;
  const bisLen = Math.hypot(bisectorX, bisectorY);
  if (bisLen < 1e-5) return null;
  const uBis = { x: bisectorX / bisLen, y: bisectorY / bisLen };

  const centerDist = radius / sinHalf;
  const center: Point2D = {
    x: P.x + centerDist * uBis.x,
    y: P.y + centerDist * uBis.y,
  };

  const a1 = Math.atan2(T1.y - center.y, T1.x - center.x);
  const a2 = Math.atan2(T2.y - center.y, T2.x - center.x);

  const normA1 = normalizeAngle(a1);
  const normA2 = normalizeAngle(a2);

  const sweep1 = normalizeAngle(normA2 - normA1) || 2 * Math.PI;
  const midAngle1 = normA1 + sweep1 / 2;
  const mid1: Point2D = {
    x: center.x + radius * Math.cos(midAngle1),
    y: center.y + radius * Math.sin(midAngle1),
  };
  const distMid1ToP = Math.hypot(mid1.x - P.x, mid1.y - P.y);

  const sweep2 = normalizeAngle(normA1 - normA2) || 2 * Math.PI;
  const midAngle2 = normA2 + sweep2 / 2;
  const mid2: Point2D = {
    x: center.x + radius * Math.cos(midAngle2),
    y: center.y + radius * Math.sin(midAngle2),
  };
  const distMid2ToP = Math.hypot(mid2.x - P.x, mid2.y - P.y);

  let arcStartAngle: number;
  let arcEndAngle: number;
  let arcStartIsT1: boolean;

  if (distMid1ToP < distMid2ToP) {
    arcStartAngle = normA1;
    arcEndAngle = normA1 + sweep1;
    arcStartIsT1 = true;
  } else {
    arcStartAngle = normA2;
    arcEndAngle = normA2 + sweep2;
    arcStartIsT1 = false;
  }

  const arcId = generateId('fillet-arc');
  const newArc: SketchArcEntity = {
    id: arcId,
    type: 'ARC',
    center,
    radius,
    startAngle: arcStartAngle,
    endAngle: arcEndAngle,
    isConstruction: false,
  };

  const trimmedLine1: SketchLineEntity = {
    ...line1,
    start: cornerInfo.l1End === 0 ? T1 : line1.start,
    end: cornerInfo.l1End === 1 ? T1 : line1.end,
  };

  const trimmedLine2: SketchLineEntity = {
    ...line2,
    start: cornerInfo.l2End === 0 ? T2 : line2.start,
    end: cornerInfo.l2End === 1 ? T2 : line2.end,
  };

  const newConstraints: SketchConstraint[] = [];
  const arcT1SubIndex = arcStartIsT1 ? 0 : 1;
  const arcT2SubIndex = arcStartIsT1 ? 1 : 0;

  newConstraints.push(
    {
      id: generateId('c-fillet-coinc1'),
      type: 'COINCIDENT',
      targets: [
        { entityId: arcId, subIndex: arcT1SubIndex },
        { entityId: line1.id, subIndex: cornerInfo.l1End },
      ],
      isDriving: true,
    },
    {
      id: generateId('c-fillet-coinc2'),
      type: 'COINCIDENT',
      targets: [
        { entityId: arcId, subIndex: arcT2SubIndex },
        { entityId: line2.id, subIndex: cornerInfo.l2End },
      ],
      isDriving: true,
    },
    {
      id: generateId('c-fillet-tan1'),
      type: 'TANGENT',
      targets: [
        { entityId: arcId, subIndex: -1 },
        { entityId: line1.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: generateId('c-fillet-tan2'),
      type: 'TANGENT',
      targets: [
        { entityId: arcId, subIndex: -1 },
        { entityId: line2.id, subIndex: -1 },
      ],
      isDriving: true,
    },
    {
      id: generateId('c-fillet-rad'),
      type: 'DISTANCE',
      targets: [{ entityId: arcId, subIndex: -1 }],
      value: radius,
      isDriving: true,
    }
  );

  let virtualCornerPoint: SketchPointEntity | undefined;
  if (options?.preserveCorner) {
    virtualCornerPoint = {
      id: generateId('pt-corner'),
      type: 'POINT',
      position: { x: P.x, y: P.y },
      isConstruction: true,
    };
    newConstraints.push(
      {
        id: generateId('c-fillet-poc1'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: virtualCornerPoint.id, subIndex: 0 },
          { entityId: line1.id, subIndex: -1 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-fillet-poc2'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: virtualCornerPoint.id, subIndex: 0 },
          { entityId: line2.id, subIndex: -1 },
        ],
        isDriving: true,
      }
    );
  }

  const migratedConstraints = migrateCornerConstraints(
    line1,
    line2,
    cornerInfo.l1End,
    cornerInfo.l2End,
    T1,
    T2,
    existingConstraints,
    virtualCornerPoint
  );

  return {
    newArc,
    trimmedLines: [trimmedLine1, trimmedLine2],
    trimmedEntities: [trimmedLine1, trimmedLine2],
    newConstraints,
    migratedConstraints,
    virtualCornerPoint,
  };
}

/**
 * 通用草圖圓角 (Sketch Fillet) 幾何與約束推導：支援 Line+Line, Line+Arc, Arc+Arc (P1-03 / DEF-09)
 */
export function computeFillet(
  entity1: FilletableEntity,
  entity2: FilletableEntity,
  radius: number,
  existingConstraints: Record<string, SketchConstraint> = {},
  options?: FilletOptions
): FilletResult | null {
  if (entity1.type === 'LINE' && entity2.type === 'LINE') {
    return computeLineLineFillet(
      entity1 as SketchLineEntity,
      entity2 as SketchLineEntity,
      radius,
      existingConstraints,
      options
    );
  }
  return computeCurveFillet(entity1, entity2, radius, existingConstraints, options);
}

/**
 * 診斷草圖圓角無法建立之具體原因 (P3-01)
 */
export function diagnoseFilletFailure(
  entity1: FilletableEntity,
  entity2: FilletableEntity,
  radius: number
): string {
  if (radius <= 1e-4) {
    return '圓角半徑必須大於 0';
  }
  if (entity1.id === entity2.id) {
    return '無法對同一圖元自身建立圓角';
  }

  if (entity1.type === 'LINE' && entity2.type === 'LINE') {
    const cornerInfo = findIntersectionOrSharedEndpoint(entity1, entity2);
    if (!cornerInfo) {
      return '兩直線平行或共線，無法建立圓角';
    }
    const P = cornerInfo.intersection;
    const otherPt1 = cornerInfo.l1End === 0 ? entity1.end : entity1.start;
    const otherPt2 = cornerInfo.l2End === 0 ? entity2.end : entity2.start;
    const len1 = Math.hypot(otherPt1.x - P.x, otherPt1.y - P.y);
    const len2 = Math.hypot(otherPt2.x - P.x, otherPt2.y - P.y);
    if (len1 < 1e-4 || len2 < 1e-4) {
      return '線段長度過短，無法容納圓角';
    }
    const u1 = { x: (otherPt1.x - P.x) / len1, y: (otherPt1.y - P.y) / len1 };
    const u2 = { x: (otherPt2.x - P.x) / len2, y: (otherPt2.y - P.y) / len2 };
    const dot = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
    if (dot > 0.9999 || dot < -0.9999) {
      return '兩直線平行或共線，無法建立圓角';
    }
    const tanDist = radius / Math.tan(Math.acos(dot) / 2);
    if (tanDist >= len1 || tanDist >= len2) {
      const maxR = Math.min(len1, len2) * Math.tan(Math.acos(dot) / 2);
      return `圓角半徑 ${radius.toFixed(1)} mm 過大（目前角隅最大容許約 ${Math.max(0.1, maxR).toFixed(1)} mm）`;
    }
  }

  if (
    (entity1.type === 'ARC' || entity1.type === 'CIRCLE') &&
    (entity2.type === 'ARC' || entity2.type === 'CIRCLE')
  ) {
    const dCenter = Math.hypot(entity1.center.x - entity2.center.x, entity1.center.y - entity2.center.y);
    if (dCenter < 1e-6) {
      return '兩圓弧或圓同心，無法建立過渡圓角';
    }
    if (dCenter > entity1.radius + entity2.radius + 2 * radius) {
      return `兩圓弧或圓距離過遠，半徑 ${radius.toFixed(1)} mm 無法橋接相切`;
    }
  }

  return '圓角半徑過大或兩曲線幾何關係不支援相切圓角';
}

/**
 * 計算草圖倒角 (Sketch Chamfer) 純幾何與約束推導
 */
export function computeChamfer(
  line1: SketchLineEntity,
  line2: SketchLineEntity,
  distance1: number,
  distance2: number = distance1,
  existingConstraints: Record<string, SketchConstraint> = {},
  options?: ChamferOptions
): ChamferResult | null {
  if (distance1 <= 1e-4) return null;

  const cornerInfo = findIntersectionOrSharedEndpoint(line1, line2);
  if (!cornerInfo) return null;

  const P = cornerInfo.intersection;
  const otherPt1 = cornerInfo.l1End === 0 ? line1.end : line1.start;
  const otherPt2 = cornerInfo.l2End === 0 ? line2.end : line2.start;

  const v1 = { x: otherPt1.x - P.x, y: otherPt1.y - P.y };
  const v2 = { x: otherPt2.x - P.x, y: otherPt2.y - P.y };

  const len1 = Math.hypot(v1.x, v1.y);
  const len2 = Math.hypot(v2.x, v2.y);
  if (len1 < 1e-4 || len2 < 1e-4) return null;

  const u1 = { x: v1.x / len1, y: v1.y / len1 };
  const u2 = { x: v2.x / len2, y: v2.y / len2 };

  const dot = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
  const theta = Math.acos(dot);
  if (theta <= 1e-4 || theta >= Math.PI - 1e-4) return null;

  let effectiveD2 = distance2;
  const isAngleMode = options?.mode === 'ANGLE_DISTANCE';

  if (isAngleMode) {
    const alphaDeg = options?.angleDeg ?? 45;
    const alpha = (alphaDeg * Math.PI) / 180;
    if (alpha <= 1e-4 || theta + alpha >= Math.PI - 1e-4) {
      throw new Error(
        `倒角角度超出幾何可行範圍: alpha=${alphaDeg.toFixed(2)}°, theta=${((theta * 180) / Math.PI).toFixed(2)}°`
      );
    }
    effectiveD2 = distance1 * (Math.sin(alpha) / Math.sin(theta + alpha));
  } else {
    if (effectiveD2 <= 1e-4) return null;
  }

  if (distance1 >= len1 || effectiveD2 >= len2) return null;

  const T1: Point2D = { x: P.x + distance1 * u1.x, y: P.y + distance1 * u1.y };
  const T2: Point2D = { x: P.x + effectiveD2 * u2.x, y: P.y + effectiveD2 * u2.y };

  const chamferLineId = generateId('chamfer-line');
  const newChamferLine: SketchLineEntity = {
    id: chamferLineId,
    type: 'LINE',
    start: T1,
    end: T2,
    isConstruction: false,
  };

  const trimmedLine1: SketchLineEntity = {
    ...line1,
    start: cornerInfo.l1End === 0 ? T1 : line1.start,
    end: cornerInfo.l1End === 1 ? T1 : line1.end,
  };

  const trimmedLine2: SketchLineEntity = {
    ...line2,
    start: cornerInfo.l2End === 0 ? T2 : line2.start,
    end: cornerInfo.l2End === 1 ? T2 : line2.end,
  };

  const newConstraints: SketchConstraint[] = [
    {
      id: generateId('c-chamfer-coinc1'),
      type: 'COINCIDENT',
      targets: [
        { entityId: chamferLineId, subIndex: 0 },
        { entityId: line1.id, subIndex: cornerInfo.l1End },
      ],
      isDriving: true,
    },
    {
      id: generateId('c-chamfer-coinc2'),
      type: 'COINCIDENT',
      targets: [
        { entityId: chamferLineId, subIndex: 1 },
        { entityId: line2.id, subIndex: cornerInfo.l2End },
      ],
      isDriving: true,
    },
  ];

  let virtualCornerPoint: SketchPointEntity | undefined;
  if (options?.preserveCorner) {
    virtualCornerPoint = {
      id: generateId('pt-corner'),
      type: 'POINT',
      position: { x: P.x, y: P.y },
      isConstruction: true,
    };
    newConstraints.push(
      {
        id: generateId('c-chamfer-poc1'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: virtualCornerPoint.id, subIndex: 0 },
          { entityId: line1.id, subIndex: -1 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-chamfer-poc2'),
        type: 'POINT_ON_CURVE',
        targets: [
          { entityId: virtualCornerPoint.id, subIndex: 0 },
          { entityId: line2.id, subIndex: -1 },
        ],
        isDriving: true,
      },
      {
        id: generateId('c-chamfer-d1'),
        type: 'DISTANCE',
        targets: [
          { entityId: virtualCornerPoint.id, subIndex: 0 },
          { entityId: line1.id, subIndex: cornerInfo.l1End },
        ],
        value: distance1,
        isDriving: true,
      }
    );

    if (!isAngleMode) {
      newConstraints.push({
        id: generateId('c-chamfer-d2'),
        type: 'DISTANCE',
        targets: [
          { entityId: virtualCornerPoint.id, subIndex: 0 },
          { entityId: line2.id, subIndex: cornerInfo.l2End },
        ],
        value: effectiveD2,
        isDriving: true,
      });
    }
  } else {
    newConstraints.push({
      id: generateId('c-chamfer-len'),
      type: 'DISTANCE',
      targets: [{ entityId: chamferLineId, subIndex: -1 }],
      value: Math.hypot(T2.x - T1.x, T2.y - T1.y),
      isDriving: true,
    });
  }

  if (isAngleMode) {
    const alphaDeg = options?.angleDeg ?? 45;
    const l1Vec = {
      x: trimmedLine1.end.x - trimmedLine1.start.x,
      y: trimmedLine1.end.y - trimmedLine1.start.y,
    };
    const chamferVec = {
      x: newChamferLine.end.x - newChamferLine.start.x,
      y: newChamferLine.end.y - newChamferLine.start.y,
    };
    const norm1 = Math.hypot(l1Vec.x, l1Vec.y);
    const normC = Math.hypot(chamferVec.x, chamferVec.y);
    const cosAngle = Math.max(
      -1,
      Math.min(1, (l1Vec.x * chamferVec.x + l1Vec.y * chamferVec.y) / (norm1 * normC))
    );
    const actualAngleDeg = (Math.acos(cosAngle) * 180) / Math.PI;

    const angleValue =
      Math.abs(actualAngleDeg - alphaDeg) <= Math.abs(actualAngleDeg - (180 - alphaDeg))
        ? alphaDeg
        : 180 - alphaDeg;

    newConstraints.push({
      id: generateId('c-chamfer-ang'),
      type: 'ANGLE',
      targets: [
        { entityId: line1.id, subIndex: -1 },
        { entityId: chamferLineId, subIndex: -1 },
      ],
      value: angleValue,
      isDriving: true,
    });
  }

  const migratedConstraints = migrateCornerConstraints(
    line1,
    line2,
    cornerInfo.l1End,
    cornerInfo.l2End,
    T1,
    T2,
    existingConstraints,
    virtualCornerPoint
  );

  return {
    newChamferLine,
    trimmedLines: [trimmedLine1, trimmedLine2],
    trimmedEntities: [trimmedLine1, trimmedLine2],
    newConstraints,
    migratedConstraints,
    virtualCornerPoint,
  };
}

/**
 * 診斷草圖倒角無法建立之具體原因 (P3-01)
 */
export function diagnoseChamferFailure(
  entity1: FilletableEntity,
  entity2: FilletableEntity,
  distance1: number,
  distance2: number = distance1,
  options?: ChamferOptions
): string {
  if (entity1.type !== 'LINE' || entity2.type !== 'LINE') {
    return '草圖倒角目前僅支援直線圖元';
  }
  if (distance1 <= 1e-4) {
    return '倒角距離 1 必須大於 0';
  }
  const cornerInfo = findIntersectionOrSharedEndpoint(entity1, entity2);
  if (!cornerInfo) {
    return '兩直線平行或共線，無法建立倒角';
  }
  const P = cornerInfo.intersection;
  const otherPt1 = cornerInfo.l1End === 0 ? entity1.end : entity1.start;
  const otherPt2 = cornerInfo.l2End === 0 ? entity2.end : entity2.start;
  const len1 = Math.hypot(otherPt1.x - P.x, otherPt1.y - P.y);
  const len2 = Math.hypot(otherPt2.x - P.x, otherPt2.y - P.y);
  if (len1 < 1e-4 || len2 < 1e-4) {
    return '線段長度過短，無法容納倒角';
  }
  const u1 = { x: (otherPt1.x - P.x) / len1, y: (otherPt1.y - P.y) / len1 };
  const u2 = { x: (otherPt2.x - P.x) / len2, y: (otherPt2.y - P.y) / len2 };
  const dot = Math.max(-1, Math.min(1, u1.x * u2.x + u1.y * u2.y));
  const theta = Math.acos(dot);
  if (theta <= 1e-4 || theta >= Math.PI - 1e-4) {
    return '兩直線平行或共線，無法建立倒角';
  }

  let effectiveD2 = distance2;
  if (options?.mode === 'ANGLE_DISTANCE') {
    const alphaDeg = options?.angleDeg ?? 45;
    const alpha = (alphaDeg * Math.PI) / 180;
    if (alpha <= 1e-4 || theta + alpha >= Math.PI - 1e-4) {
      return `倒角角度 ${alphaDeg.toFixed(1)}° 超出幾何可行範圍`;
    }
    effectiveD2 = distance1 * (Math.sin(alpha) / Math.sin(theta + alpha));
  }

  if (distance1 >= len1 || effectiveD2 >= len2) {
    return `倒角距離過大，超出線段可用長度 (${Math.min(len1, len2).toFixed(1)} mm)`;
  }

  return '無法在此兩線間建立倒角';
}

/**
 * 尋找草圖中所有相鄰線段/圓弧組成的候選角隅 (DEF-09)
 */
export function findFilletableCorners(
  entities: Record<string, SketchEntity>
): CornerCandidate[] {
  const curves = Object.values(entities).filter(
    (e): e is SketchLineEntity | SketchArcEntity =>
      (e.type === 'LINE' || e.type === 'ARC') && !e.isConstruction
  );

  const candidates: CornerCandidate[] = [];
  for (let i = 0; i < curves.length; i++) {
    for (let j = i + 1; j < curves.length; j++) {
      const corner = findCurveIntersectionOrSharedEndpoint(curves[i], curves[j]);
      if (corner && corner.isExplicitShared) {
        const isBothLines = curves[i].type === 'LINE' && curves[j].type === 'LINE';
        candidates.push({
          point: corner.intersection,
          entity1: curves[i],
          entity2: curves[j],
          entity1EndpointIndex: corner.e1End,
          entity2EndpointIndex: corner.e2End,
          line1: isBothLines ? (curves[i] as SketchLineEntity) : undefined,
          line2: isBothLines ? (curves[j] as SketchLineEntity) : undefined,
          line1EndpointIndex: isBothLines ? corner.e1End : undefined,
          line2EndpointIndex: isBothLines ? corner.e2End : undefined,
        });
      }
    }
  }

  return candidates;
}

export class FilletChamferTool {
  public static executeFillet = computeFillet;
  public static executeChamfer = computeChamfer;
  public static findCorners = findFilletableCorners;
  public static diagnoseFilletFailure = diagnoseFilletFailure;
  public static diagnoseChamferFailure = diagnoseChamferFailure;
  public static setActiveFilletPreview = setActiveFilletPreview;
  public static getActiveFilletPreview = getActiveFilletPreview;
  public static subscribeFilletPreview = subscribeFilletPreview;
}
