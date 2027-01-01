/**
 * 智慧型尺寸 (Smart Dimension) 確定放置與約束建構處理器
 * File: FreeWebCad/src/viewport/dimension/dimensionPlacementHandlers.ts
 */

import {
  Point2D,
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
  SketchEllipseEntity,
  SketchArcOfEllipseEntity,
  SketchParabolaEntity,
  SketchArcOfParabolaEntity,
  SketchBSplineEntity,
  SketchConstraint,
} from '../../types/sketch';
import { getTargetPoint2D } from '../../store/slices/sketchStoreHelpers';
import {
  DimensionTargetRef,
  generateDimId,
  checkLinesParallel,
  calculateLineIntersection,
  inferLinearPlacementType,
} from './dimensionMath';
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import { getDimensionPlacementPrompt } from '../../utils/sketchToolPrompts';

export interface DimensionPlacementContext {
  target1: DimensionTargetRef;
  target2: DimensionTargetRef | null;
  currentTarget: DimensionTargetRef | null;
  pt: Point2D;
  sx: number;
  sy: number;
  placingType: 'DISTANCE_X' | 'DISTANCE_Y' | 'DISTANCE' | 'ANGLE' | null;
  entities: Record<string, SketchEntity>;
  pushSketchSnapshot: () => void;
  addConstraint: (c: SketchConstraint) => void;
  setDimensionOffsets: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  setDimensionOffset: (id: string, offset: number) => void;
  setDimensionAngles: React.Dispatch<React.SetStateAction<Record<string, number>>>;
  setDimensionAngle: (id: string, angle: number) => void;
  openDimensionInput: (opts: {
    constraintId: string;
    initialValue: number;
    unit: 'mm' | 'deg';
    screenPosition: { x: number; y: number };
    isNew: boolean;
  }) => void;
  setTarget1: (t: DimensionTargetRef | null) => void;
  setTarget2: (t: DimensionTargetRef | null) => void;
  setIsPlacing: (p: boolean) => void;
  setPlacingType: (p: 'DISTANCE_X' | 'DISTANCE_Y' | 'DISTANCE' | 'ANGLE' | null) => void;
  setStatusMessage: (msg: string) => void;
}

export function handleDimensionPlacement(ctx: DimensionPlacementContext): boolean {
  const {
    target1,
    target2,
    currentTarget,
    pt,
    sx,
    sy,
    placingType,
    entities,
    pushSketchSnapshot,
    addConstraint,
    setDimensionOffsets,
    setDimensionOffset,
    setDimensionAngles,
    setDimensionAngle,
    openDimensionInput,
    setTarget1,
    setTarget2,
    setIsPlacing,
    setPlacingType,
    setStatusMessage,
  } = ctx;

  const ent1 = entities[target1.entityId];
  if (!ent1 && target1.entityId !== 'ORIGIN') {
    setIsPlacing(false);
    setTarget1(null);
    setTarget2(null);
    return true;
  }

  // 若使用者在已有 target1 (LINE) 時點擊了另一條線，優先識別為兩線夾角或平行線
  if (target1.type === 'LINE' && !target2) {
    if (currentTarget && currentTarget.type === 'LINE' && currentTarget.entityId !== target1.entityId) {
      const l1 = entities[target1.entityId] as SketchLineEntity | undefined;
      const l2 = entities[currentTarget.entityId] as SketchLineEntity | undefined;
      setTarget2(currentTarget);
      setIsPlacing(true);
      if (l1 && l2) {
        const { isParallel, isHorizontal, isVertical, dist } = checkLinesParallel(l1, l2);
        const isTouch = isTabletLayout(useUIStore.getState().layoutMode);
        if (isParallel) {
          const pType = isHorizontal ? 'DISTANCE_Y' : (isVertical ? 'DISTANCE_X' : 'DISTANCE');
          setPlacingType(pType);
          setStatusMessage(getDimensionPlacementPrompt('PARALLEL_LINES', isTouch, dist));
        } else {
          setPlacingType('ANGLE');
          setStatusMessage(getDimensionPlacementPrompt('ANGLE', isTouch));
        }
      }
      return true;
    }
  }

  // Case 1: 圓形直徑標註
  if (target1.type === 'CIRCLE' && !target2) {
    const circle = ent1 as SketchCircleEntity;
    const diameter = circle.radius * 2;
    const offsetDist = Math.hypot(pt.x - circle.center.x, pt.y - circle.center.y);
    const ang = Math.atan2(pt.y - circle.center.y, pt.x - circle.center.x);

    pushSketchSnapshot();
    const newConstraint: SketchConstraint = {
      id: generateDimId('dim-dia'),
      type: 'DIAMETER',
      targets: [{ entityId: circle.id }],
      value: diameter,
      isDriving: true,
      isDiameter: true,
    };
    addConstraint(newConstraint);
    const finalOffset = Math.max(offsetDist, circle.radius + 5);
    setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: finalOffset }));
    setDimensionOffset(newConstraint.id, finalOffset);
    setDimensionAngles((prev) => ({ ...prev, [newConstraint.id]: ang }));
    setDimensionAngle(newConstraint.id, ang);
    openDimensionInput({
      constraintId: newConstraint.id,
      initialValue: diameter,
      unit: 'mm',
      screenPosition: { x: sx, y: sy },
      isNew: true,
    });
    setTarget1(null);
    setTarget2(null);
    setIsPlacing(false);
    return true;
  }

  // Case 2: 圓弧或槽口半徑標註
  if ((target1.type === 'ARC' || target1.type === 'SLOT') && !target2) {
    const center =
      target1.type === 'SLOT'
        ? (ent1 as SketchSlotEntity).center2
        : (ent1 as SketchArcEntity).center;
    const radius = (ent1 as { radius: number }).radius;
    const offsetDist = Math.hypot(pt.x - center.x, pt.y - center.y);
    const ang = Math.atan2(pt.y - center.y, pt.x - center.x);

    pushSketchSnapshot();
    const newConstraint: SketchConstraint = {
      id: generateDimId('dim-rad'),
      type: 'DISTANCE',
      targets: [{ entityId: ent1.id }],
      value: radius,
      isDriving: true,
    };
    addConstraint(newConstraint);
    const finalOffset = Math.max(offsetDist, radius + 5);
    setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: finalOffset }));
    setDimensionOffset(newConstraint.id, finalOffset);
    setDimensionAngles((prev) => ({ ...prev, [newConstraint.id]: ang }));
    setDimensionAngle(newConstraint.id, ang);
    openDimensionInput({
      constraintId: newConstraint.id,
      initialValue: radius,
      unit: 'mm',
      screenPosition: { x: sx, y: sy },
      isNew: true,
    });
    setTarget1(null);
    setTarget2(null);
    setIsPlacing(false);
    return true;
  }

  // Case 2.2: 單一橢圓 / 部分橢圓弧長短半徑標註
  if ((target1.type === 'ELLIPSE' || target1.type === 'ARC_OF_ELLIPSE') && !target2) {
    const el = ent1 as SketchEllipseEntity | SketchArcOfEllipseEntity;
    const dx = pt.x - el.center.x;
    const dy = pt.y - el.center.y;
    const cos = Math.cos(el.rotation);
    const sin = Math.sin(el.rotation);
    const lx = dx * cos + dy * sin;
    const ly = -dx * sin + dy * cos;
    const preferMajor =
      Math.abs(lx) / Math.max(1e-4, el.majorRadius) >= Math.abs(ly) / Math.max(1e-4, el.minorRadius);

    pushSketchSnapshot();
    const initialVal = preferMajor ? el.majorRadius : el.minorRadius;
    const newConstraint: SketchConstraint = preferMajor
      ? {
          id: generateDimId('dim-ellipse-a'),
          type: 'DISTANCE',
          targets: [{ entityId: el.id, subIndex: 0 }],
          value: el.majorRadius,
          isDriving: true,
        }
      : {
          id: generateDimId('dim-ellipse-b'),
          type: 'DISTANCE',
          targets: [{ entityId: el.id, subIndex: 3 }],
          value: el.minorRadius,
          isDriving: true,
        };
    addConstraint(newConstraint);
    const savedOffset = Math.max(15, Math.hypot(dx, dy));
    setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: savedOffset }));
    setDimensionOffset(newConstraint.id, savedOffset);
    openDimensionInput({
      constraintId: newConstraint.id,
      initialValue: initialVal,
      unit: 'mm',
      screenPosition: { x: sx, y: sy },
      isNew: true,
    });
    setTarget1(null);
    setTarget2(null);
    setIsPlacing(false);
    setPlacingType(null);
    return true;
  }

  // Case 2.3: 拋物線焦距標註 (頂點 <-> 焦點)
  if ((target1.type === 'PARABOLA' || target1.type === 'ARC_OF_PARABOLA') && !target2) {
    const par = ent1 as SketchParabolaEntity | SketchArcOfParabolaEntity;
    const focal = par.focalLength;
    pushSketchSnapshot();
    const newConstraint: SketchConstraint = {
      id: generateDimId('dim-par-focal'),
      type: 'DISTANCE',
      targets: [
        { entityId: par.id, subIndex: 2 },
        { entityId: par.id, subIndex: 5 },
      ],
      value: focal,
      isDriving: true,
    };
    addConstraint(newConstraint);
    const savedOffset = 15;
    setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: savedOffset }));
    setDimensionOffset(newConstraint.id, savedOffset);
    openDimensionInput({
      constraintId: newConstraint.id,
      initialValue: focal,
      unit: 'mm',
      screenPosition: { x: sx, y: sy },
      isNew: true,
    });
    setTarget1(null);
    setTarget2(null);
    setIsPlacing(false);
    setPlacingType(null);
    return true;
  }

  // Case 2.4: 單一 B-Spline 首尾控制點跨距標註
  if (target1.type === 'BSPLINE' && !target2) {
    const bsp = ent1 as SketchBSplineEntity;
    if (bsp.poles.length >= 2) {
      const pStart = bsp.poles[0];
      const pEnd = bsp.poles[bsp.poles.length - 1];
      const endIdx = bsp.poles.length - 1;
      const chosenType = placingType ?? 'DISTANCE';
      const dx = Math.abs(pEnd.x - pStart.x);
      const dy = Math.abs(pEnd.y - pStart.y);
      const initialVal =
        chosenType === 'DISTANCE_X'
          ? dx
          : chosenType === 'DISTANCE_Y'
          ? dy
          : Math.hypot(dx, dy);
      const savedOffset = 15;

      pushSketchSnapshot();
      const newConstraint: SketchConstraint = {
        id: generateDimId(`dim-${chosenType.toLowerCase()}`),
        type: chosenType,
        targets: [
          { entityId: bsp.id, subIndex: 0 },
          { entityId: bsp.id, subIndex: endIdx },
        ],
        value: initialVal,
        isDriving: true,
      };
      addConstraint(newConstraint);
      setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: savedOffset }));
      setDimensionOffset(newConstraint.id, savedOffset);
      openDimensionInput({
        constraintId: newConstraint.id,
        initialValue: initialVal,
        unit: 'mm',
        screenPosition: { x: sx, y: sy },
        isNew: true,
      });
      setTarget1(null);
      setTarget2(null);
      setIsPlacing(false);
      setPlacingType(null);
      return true;
    }
  }

  // Case 2.5: 兩圓或圓弧間之距離標註 (P3-03: 支援 CENTER, MIN, MAX)
  if (
    target1 &&
    target2 &&
    (target1.type === 'CIRCLE' || target1.type === 'ARC') &&
    (target2.type === 'CIRCLE' || target2.type === 'ARC')
  ) {
    const ent2 = entities[target2.entityId];
    if (ent1 && ent2) {
      const c1 = (ent1 as { center: Point2D }).center;
      const c2 = (ent2 as { center: Point2D }).center;
      const centerDist = Math.hypot(c2.x - c1.x, c2.y - c1.y);

      pushSketchSnapshot();
      const newConstraint: SketchConstraint = {
        id: generateDimId('dim-circ-dist'),
        type: 'DISTANCE',
        targets: [
          { entityId: target1.entityId, subIndex: 2 },
          { entityId: target2.entityId, subIndex: 2 },
        ],
        circleDistanceMode: 'CENTER',
        value: centerDist,
        isDriving: true,
      };
      addConstraint(newConstraint);

      const midX = (c1.x + c2.x) / 2;
      const midY = (c1.y + c2.y) / 2;
      const len = centerDist || 1;
      const nx = -(c2.y - c1.y) / len;
      const ny = (c2.x - c1.x) / len;
      const savedOffset = (pt.x - midX) * nx + (pt.y - midY) * ny;

      setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: savedOffset }));
      setDimensionOffset(newConstraint.id, savedOffset);
      openDimensionInput({
        constraintId: newConstraint.id,
        initialValue: centerDist,
        unit: 'mm',
        screenPosition: { x: sx, y: sy },
        isNew: true,
      });
      setTarget1(null);
      setTarget2(null);
      setIsPlacing(false);
      setPlacingType(null);
      return true;
    }
  }

  // Case 3: 兩線段夾角或平行線標註
  if (target1.type === 'LINE' && target2?.type === 'LINE') {
    const line1 = entities[target1.entityId] as SketchLineEntity;
    const line2 = entities[target2.entityId] as SketchLineEntity;
    if (line1 && line2) {
      const dx1 = line1.end.x - line1.start.x;
      const dy1 = line1.end.y - line1.start.y;
      const dx2 = line2.end.x - line2.start.x;
      const dy2 = line2.end.y - line2.start.y;
      const len1 = Math.hypot(dx1, dy1) || 1;
      const len2 = Math.hypot(dx2, dy2) || 1;
      const dot = Math.abs((dx1 * dx2 + dy1 * dy2) / (len1 * len2));

      pushSketchSnapshot();
      if (dot >= 0.996) {
        const dist =
          Math.abs(
            (line1.start.x - line2.start.x) * dy2 - (line1.start.y - line2.start.y) * dx2
          ) / len2;
        const newConstraint: SketchConstraint = {
          id: generateDimId('dim-pdist'),
          type: 'DISTANCE',
          targets: [{ entityId: line1.id }, { entityId: line2.id }],
          value: dist,
          isDriving: true,
        };
        addConstraint(newConstraint);
        const isH = Math.abs(dy1 / len1) < 0.08 && Math.abs(dy2 / len2) < 0.08;
        const isV = Math.abs(dx1 / len1) < 0.08 && Math.abs(dx2 / len2) < 0.08;
        const offsetVal = isH ? pt.x : (isV ? pt.y : pt.x);
        setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: offsetVal }));
        setDimensionOffset(newConstraint.id, offsetVal);
        openDimensionInput({
          constraintId: newConstraint.id,
          initialValue: dist,
          unit: 'mm',
          screenPosition: { x: sx, y: sy },
          isNew: true,
        });
        setTarget1(null);
        setTarget2(null);
        setIsPlacing(false);
        return true;
      } else {
        let angleRad = Math.acos(Math.min(1, Math.max(-1, dot)));
        let angleDeg = (angleRad * 180) / Math.PI;
        const V = calculateLineIntersection(line1, line2);
        const offsetR = V ? Math.hypot(pt.x - V.x, pt.y - V.y) : 20;

        const newConstraint: SketchConstraint = {
          id: generateDimId('dim-angle'),
          type: 'ANGLE',
          targets: [{ entityId: line1.id }, { entityId: line2.id }],
          value: Math.round(angleDeg * 100) / 100,
          isDriving: true,
        };
        addConstraint(newConstraint);
        const finalOffset = Math.max(offsetR, 8);
        setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: finalOffset }));
        setDimensionOffset(newConstraint.id, finalOffset);
        openDimensionInput({
          constraintId: newConstraint.id,
          initialValue: Math.round(angleDeg * 100) / 100,
          unit: 'deg',
          screenPosition: { x: sx, y: sy },
          isNew: true,
        });
      }
      setTarget1(null);
      setTarget2(null);
      setIsPlacing(false);
      setPlacingType(null);
      return true;
    }
  }

  // Case 4: 單一直線長度標註 (無 target2，依落點位置決定水平/垂直/對齊，平板無 hover 亦生效)
  if (target1.type === 'LINE' && !target2) {
    const line1 = ent1 as SketchLineEntity;
    const dx = Math.abs(line1.end.x - line1.start.x);
    const dy = Math.abs(line1.end.y - line1.start.y);
    const chosenType =
      dx > 0.5 && dy > 0.5
        ? inferLinearPlacementType(line1.start, line1.end, pt)
        : placingType ?? 'DISTANCE';
    const midX = (line1.start.x + line1.end.x) / 2;
    const midY = (line1.start.y + line1.end.y) / 2;

    pushSketchSnapshot();
    let newConstraint: SketchConstraint;
    let initialVal = Math.hypot(dx, dy);
    let savedOffset = 15;

    if (chosenType === 'DISTANCE_X') {
      initialVal = dx;
      savedOffset = pt.y;
      newConstraint = {
        id: generateDimId('dim-distx'),
        type: 'DISTANCE_X',
        targets: [
          { entityId: line1.id, subIndex: 0 },
          { entityId: line1.id, subIndex: 1 },
        ],
        value: initialVal,
        isDriving: true,
      };
    } else if (chosenType === 'DISTANCE_Y') {
      initialVal = dy;
      savedOffset = pt.x;
      newConstraint = {
        id: generateDimId('dim-disty'),
        type: 'DISTANCE_Y',
        targets: [
          { entityId: line1.id, subIndex: 0 },
          { entityId: line1.id, subIndex: 1 },
        ],
        value: initialVal,
        isDriving: true,
      };
    } else {
      initialVal = Math.hypot(dx, dy);
      const len = Math.hypot(line1.end.x - line1.start.x, line1.end.y - line1.start.y) || 1;
      const nx = -(line1.end.y - line1.start.y) / len;
      const ny = (line1.end.x - line1.start.x) / len;
      savedOffset = (pt.x - midX) * nx + (pt.y - midY) * ny;
      newConstraint = {
        id: generateDimId('dim-len'),
        type: 'DISTANCE',
        targets: [{ entityId: line1.id }],
        value: initialVal,
        isDriving: true,
      };
    }

    addConstraint(newConstraint);
    setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: savedOffset }));
    setDimensionOffset(newConstraint.id, savedOffset);
    openDimensionInput({
      constraintId: newConstraint.id,
      initialValue: initialVal,
      unit: 'mm',
      screenPosition: { x: sx, y: sy },
      isNew: true,
    });
    setTarget1(null);
    setTarget2(null);
    setIsPlacing(false);
    setPlacingType(null);
    return true;
  }

  // Case 4.5: 點與線段距離標註
  if (
    target1 &&
    target2 &&
    ((target1.type === 'POINT' && target2.type === 'LINE') ||
      (target1.type === 'LINE' && target2.type === 'POINT'))
  ) {
    const pTarget = target1.type === 'POINT' ? target1 : target2;
    const lTarget = target1.type === 'LINE' ? target1 : target2;
    const line = entities[lTarget.entityId] as SketchLineEntity | undefined;
    const pCoords =
      pTarget.point ??
      getTargetPoint2D(entities, {
        entityId: pTarget.entityId,
        subIndex: pTarget.subIndex,
      });

    if (line && pCoords) {
      const dx = line.end.x - line.start.x;
      const dy = line.end.y - line.start.y;
      const len = Math.hypot(dx, dy) || 1;
      const dist = Math.abs((pCoords.x - line.start.x) * dy - (pCoords.y - line.start.y) * dx) / len;

      const u = ((pCoords.x - line.start.x) * dx + (pCoords.y - line.start.y) * dy) / (len * len);
      const proj = { x: line.start.x + u * dx, y: line.start.y + u * dy };
      const ux = dx / len;
      const uy = dy / len;
      const midX = (pCoords.x + proj.x) / 2;
      const midY = (pCoords.y + proj.y) / 2;
      const savedOffset = (pt.x - midX) * ux + (pt.y - midY) * uy;

      pushSketchSnapshot();
      const newConstraint: SketchConstraint = {
        id: generateDimId('dim-dist-p2l'),
        type: 'DISTANCE',
        targets: [
          { entityId: pTarget.entityId, subIndex: pTarget.subIndex },
          { entityId: lTarget.entityId },
        ],
        value: dist,
        isDriving: true,
      };
      addConstraint(newConstraint);
      setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: savedOffset }));
      setDimensionOffset(newConstraint.id, savedOffset);
      openDimensionInput({
        constraintId: newConstraint.id,
        initialValue: dist,
        unit: 'mm',
        screenPosition: { x: sx, y: sy },
        isNew: true,
      });
      setTarget1(null);
      setTarget2(null);
      setIsPlacing(false);
      setPlacingType(null);
      return true;
    }
  }

  // Case 5: 兩點標註 (水平 DISTANCE_X, 垂直 DISTANCE_Y, 或對齊 DISTANCE)
  if (target1 && target2) {
    const pt1 =
      target1.point ??
      getTargetPoint2D(entities, {
        entityId: target1.entityId,
        subIndex: target1.subIndex,
      });
    const pt2 =
      target2.point ??
      getTargetPoint2D(entities, {
        entityId: target2.entityId,
        subIndex: target2.subIndex,
      });

    if (pt1 && pt2) {
      const dx = Math.abs(pt2.x - pt1.x);
      const dy = Math.abs(pt2.y - pt1.y);
      if (Math.hypot(dx, dy) <= 1e-4) {
        return false;
      }
      const midX = (pt1.x + pt2.x) / 2;
      const midY = (pt1.y + pt2.y) / 2;
      // 直接以落點 pt 推導水平/垂直/對齊，避免觸控無 hover pointermove 時永遠落回 DISTANCE 斜距
      const chosenType = inferLinearPlacementType(pt1, pt2, pt);
      let initialVal = Math.hypot(dx, dy);
      let savedOffset = 15;

      if (chosenType === 'DISTANCE_X') {
        initialVal = dx;
        savedOffset = pt.y;
      } else if (chosenType === 'DISTANCE_Y') {
        initialVal = dy;
        savedOffset = pt.x;
      } else {
        initialVal = Math.hypot(dx, dy);
        const len = Math.hypot(pt2.x - pt1.x, pt2.y - pt1.y) || 1;
        const nx = -(pt2.y - pt1.y) / len;
        const ny = (pt2.x - pt1.x) / len;
        savedOffset = (pt.x - midX) * nx + (pt.y - midY) * ny;
      }

      pushSketchSnapshot();
      const newConstraint: SketchConstraint = {
        id: generateDimId(`dim-${chosenType.toLowerCase()}`),
        type: chosenType,
        targets: [
          { entityId: target1.entityId, subIndex: target1.subIndex },
          { entityId: target2.entityId, subIndex: target2.subIndex },
        ],
        value: initialVal,
        isDriving: true,
      };
      addConstraint(newConstraint);
      setDimensionOffsets((prev) => ({ ...prev, [newConstraint.id]: savedOffset }));
      setDimensionOffset(newConstraint.id, savedOffset);
      openDimensionInput({
        constraintId: newConstraint.id,
        initialValue: initialVal,
        unit: 'mm',
        screenPosition: { x: sx, y: sy },
        isNew: true,
      });
      setTarget1(null);
      setTarget2(null);
      setIsPlacing(false);
      setPlacingType(null);
      return true;
    }
  }

  return false;
}
