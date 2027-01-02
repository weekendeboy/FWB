/**
 * 2D 草圖選擇工具單擊狀態機 (SELECT, 幾何約束徽章命中, Ctrl+拖曳複製, 藍綠框選啟動)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchSelectHandler.ts
 */

import React from 'react';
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
  SketchHyperbolaEntity,
  SketchArcOfHyperbolaEntity,
  SketchBSplineEntity,
  SketchConstraint,
} from '../../types/sketch';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';
import { findClosestEntityScreen } from '../interaction/hitTest';
import {
  computeConstraintBadgePositions,
  ConstraintBadgeInfo,
} from './sketchConstraintBadges';
import { BoxSelectState, DragState } from './sketchOverlayTypes';

export interface SketchSelectHandlerParams {
  e: React.PointerEvent<HTMLCanvasElement>;
  pt: Point2D;
  rawPt: Point2D;
  sx: number;
  sy: number;
  showConstraintIcons: boolean;
  entities: Record<string, SketchEntity>;
  constraints: Record<string, SketchConstraint>;
  selectedEntityIds: string[];
  dragStateRef: React.MutableRefObject<DragState | null>;
  setIsDragging: (val: boolean) => void;
  setBoxSelectState: React.Dispatch<React.SetStateAction<BoxSelectState>>;
  selectConstraint: (id: string | null) => void;
  selectEntities: (ids: string[], multi?: boolean) => void;
  selectTarget: (target: { entityId: string; subIndex?: number }, multi?: boolean) => void;
  clearSketchSelection: () => void;
  pushSketchSnapshot: () => void;
  addEntities: (ents: SketchEntity[]) => void;
  addConstraints: (cons: SketchConstraint[]) => void;
  setStatusMessage: (msg: string) => void;
  sketchToScreen: (p: Point2D) => { x: number; y: number } | null;
}

export function handleSelectPointerDown(params: SketchSelectHandlerParams): boolean {
  const {
    e,
    pt,
    sx,
    sy,
    showConstraintIcons,
    entities,
    constraints,
    selectedEntityIds,
    dragStateRef,
    setIsDragging,
    setBoxSelectState,
    selectConstraint,
    selectTarget,
    clearSketchSelection,
    pushSketchSnapshot,
    setStatusMessage,
    sketchToScreen,
  } = params;

  const PICK_THRESHOLD = 12;

  // 先評估最近關鍵點 (包含原點與所有圖元端點/圓心/控制點) 與最近曲線本體
  type HandleCandidate = { entityId: string; subIndex: number; dist: number; isOrigin?: boolean };
  const bestHandleHolder: { current: HandleCandidate | null } = { current: null };

  const considerHandle = (
    worldPt: Point2D,
    entityId: string,
    subIndex: number,
    isOrigin = false
  ) => {
    const scr = sketchToScreen(worldPt);
    if (!scr) return;
    const dist = Math.hypot(scr.x - sx, scr.y - sy);
    if (dist > PICK_THRESHOLD) return;
    const current = bestHandleHolder.current;
    if (!current) {
      bestHandleHolder.current = { entityId, subIndex, dist, isOrigin };
    } else if (isOrigin) {
      // 實體關鍵點優先於原點；僅在嚴格更近時選取原點
      if (dist < current.dist - 0.5) {
        bestHandleHolder.current = { entityId, subIndex, dist, isOrigin: true };
      }
    } else if (current.isOrigin) {
      if (dist <= current.dist + 0.5) {
        bestHandleHolder.current = { entityId, subIndex, dist, isOrigin: false };
      }
    } else if (dist < current.dist - 0.5) {
      bestHandleHolder.current = { entityId, subIndex, dist, isOrigin: false };
    }
  };

  considerHandle({ x: 0, y: 0 }, 'ORIGIN', 0, true);

  for (const entity of Object.values(entities)) {
    if (entity.type === 'POINT') {
      considerHandle(entity.position, entity.id, 0);
    } else if (entity.type === 'LINE') {
      const l = entity as SketchLineEntity;
      considerHandle(l.start, l.id, 0);
      considerHandle(l.end, l.id, 1);
    } else if (entity.type === 'CIRCLE') {
      const c = entity as SketchCircleEntity;
      considerHandle(c.center, c.id, 2);
      if (selectedEntityIds.includes(c.id)) {
        considerHandle({ x: c.center.x + c.radius, y: c.center.y }, c.id, 3);
      }
    } else if (entity.type === 'ARC') {
      const a = entity as SketchArcEntity;
      considerHandle(a.center, a.id, 2);
      considerHandle(arcStartPoint(a), a.id, 0);
      considerHandle(arcEndPoint(a), a.id, 1);
    } else if (entity.type === 'SLOT') {
      const s = entity as SketchSlotEntity;
      considerHandle(s.center1, s.id, 0);
      considerHandle(s.center2, s.id, 1);
    } else if (entity.type === 'ELLIPSE') {
      const el = entity as SketchEllipseEntity;
      const cos = Math.cos(el.rotation);
      const sin = Math.sin(el.rotation);
      const a = el.majorRadius;
      const b = el.minorRadius;
      const c = Math.sqrt(Math.max(0, Math.abs(a * a - b * b)));
      const fLocal = a >= b ? { x: c, y: 0 } : { x: 0, y: c };
      const handles: Array<{ pt: Point2D; subIndex: number }> = [
        { pt: el.center, subIndex: 2 },
        { pt: { x: el.center.x + a * cos, y: el.center.y + a * sin }, subIndex: 0 },
        { pt: { x: el.center.x - a * cos, y: el.center.y - a * sin }, subIndex: 1 },
        { pt: { x: el.center.x - b * sin, y: el.center.y + b * cos }, subIndex: 3 },
        { pt: { x: el.center.x + b * sin, y: el.center.y - b * cos }, subIndex: 4 },
        {
          pt: {
            x: el.center.x + fLocal.x * cos - fLocal.y * sin,
            y: el.center.y + fLocal.x * sin + fLocal.y * cos,
          },
          subIndex: 5,
        },
      ];
      for (const h of handles) {
        considerHandle(h.pt, el.id, h.subIndex);
      }
    } else if (entity.type === 'ARC_OF_ELLIPSE') {
      const ael = entity as SketchArcOfEllipseEntity;
      const cos = Math.cos(ael.rotation);
      const sin = Math.sin(ael.rotation);
      const evalPt = (ang: number): Point2D => {
        const lx = ael.majorRadius * Math.cos(ang);
        const ly = ael.minorRadius * Math.sin(ang);
        return { x: ael.center.x + lx * cos - ly * sin, y: ael.center.y + lx * sin + ly * cos };
      };
      const a = ael.majorRadius;
      const b = ael.minorRadius;
      const c = Math.sqrt(Math.max(0, Math.abs(a * a - b * b)));
      const fLocal = a >= b ? { x: c, y: 0 } : { x: 0, y: c };
      const handles: Array<{ pt: Point2D; subIndex: number }> = [
        { pt: evalPt(ael.startAngle), subIndex: 0 },
        { pt: evalPt(ael.endAngle), subIndex: 1 },
        { pt: ael.center, subIndex: 2 },
        {
          pt: {
            x: ael.center.x + fLocal.x * cos - fLocal.y * sin,
            y: ael.center.y + fLocal.x * sin + fLocal.y * cos,
          },
          subIndex: 5,
        },
      ];
      for (const h of handles) {
        considerHandle(h.pt, ael.id, h.subIndex);
      }
    } else if (entity.type === 'PARABOLA' || entity.type === 'ARC_OF_PARABOLA') {
      const par = entity as SketchParabolaEntity | SketchArcOfParabolaEntity;
      const cos = Math.cos(par.rotation);
      const sin = Math.sin(par.rotation);
      const handles: Array<{ pt: Point2D; subIndex: number }> = [
        { pt: par.vertex, subIndex: 2 },
        {
          pt: { x: par.vertex.x + par.focalLength * cos, y: par.vertex.y + par.focalLength * sin },
          subIndex: 5,
        },
      ];
      if ('startParam' in par) {
        const evalPar = (v: number): Point2D => {
          const u = (v * v) / (4 * Math.max(1e-4, par.focalLength));
          return { x: par.vertex.x + u * cos - v * sin, y: par.vertex.y + u * sin + v * cos };
        };
        handles.unshift(
          { pt: evalPar(par.startParam), subIndex: 0 },
          { pt: evalPar(par.endParam), subIndex: 1 }
        );
      }
      for (const h of handles) {
        considerHandle(h.pt, par.id, h.subIndex);
      }
    } else if (entity.type === 'HYPERBOLA' || entity.type === 'ARC_OF_HYPERBOLA') {
      const hyp = entity as SketchHyperbolaEntity | SketchArcOfHyperbolaEntity;
      const cos = Math.cos(hyp.rotation);
      const sin = Math.sin(hyp.rotation);
      const c = Math.hypot(hyp.majorRadius, hyp.minorRadius);
      const handles: Array<{ pt: Point2D; subIndex: number }> = [
        { pt: hyp.center, subIndex: 2 },
        { pt: { x: hyp.center.x + c * cos, y: hyp.center.y + c * sin }, subIndex: 5 },
      ];
      if ('startParam' in hyp) {
        const evalHyp = (t: number): Point2D => {
          const lx = hyp.majorRadius * Math.cosh(t);
          const ly = hyp.minorRadius * Math.sinh(t);
          return { x: hyp.center.x + lx * cos - ly * sin, y: hyp.center.y + lx * sin + ly * cos };
        };
        handles.unshift(
          { pt: evalHyp(hyp.startParam), subIndex: 0 },
          { pt: evalHyp(hyp.endParam), subIndex: 1 }
        );
      }
      for (const h of handles) {
        considerHandle(h.pt, hyp.id, h.subIndex);
      }
    } else if (entity.type === 'BSPLINE') {
      const bsp = entity as SketchBSplineEntity;
      for (let i = 0; i < bsp.poles.length; i++) {
        considerHandle(bsp.poles[i], bsp.id, i);
      }
    }
  }

  const closestCurve = findClosestEntityScreen(
    entities,
    { x: sx, y: sy },
    sketchToScreen,
    PICK_THRESHOLD
  );
  const bestHandle = bestHandleHolder.current;
  const isSameCurveCenter =
    Boolean(bestHandle && closestCurve) &&
    bestHandle!.subIndex === 2 &&
    bestHandle!.entityId === closestCurve!.entity.id;
  const preferCurveMidOverHandle =
    Boolean(bestHandle && closestCurve) &&
    closestCurve!.entity.type !== 'POINT' &&
    ((closestCurve!.distance <= 4 &&
      bestHandle!.dist >= 7 &&
      closestCurve!.distance < bestHandle!.dist - 4) ||
      (isSameCurveCenter &&
        closestCurve!.distance <= 3 &&
        bestHandle!.dist >= 4.5 &&
        closestCurve!.distance < bestHandle!.dist - 3));
  const dragTarget: { entityId: string; subIndex: number } | null =
    preferCurveMidOverHandle
      ? { entityId: closestCurve!.entity.id, subIndex: -1 }
      : bestHandle
        ? { entityId: bestHandle.entityId, subIndex: bestHandle.subIndex }
        : closestCurve
          ? { entityId: closestCurve.entity.id, subIndex: -1 }
          : null;

  // 1. 檢查是否點擊了幾何約束徽章；在多選流程或按住 Shift/Ctrl 且命中圖元時優先選取幾何圖元
  if (showConstraintIcons !== false) {
    const badges = computeConstraintBadgePositions(entities, constraints);
    const BADGE_SIZE = 16;
    const GAP = 3;
    let clickedBadge: ConstraintBadgeInfo | null = null;
    for (const b of badges) {
      const scr = sketchToScreen(b.baseAnchor);
      if (!scr) continue;
      const bx = scr.x + 8 + b.offsetIndex * (BADGE_SIZE + GAP);
      const by = scr.y - BADGE_SIZE - 4;
      if (sx >= bx && sx <= bx + BADGE_SIZE && sy >= by && sy <= by + BADGE_SIZE) {
        clickedBadge = b;
        break;
      }
    }
    const minGeomDist = Math.min(
      bestHandle ? bestHandle.dist : Infinity,
      closestCurve ? closestCurve.distance : Infinity
    );
    const preferGeometryOverBadge =
      Boolean(dragTarget) &&
      (e.ctrlKey || e.shiftKey || selectedEntityIds.length > 0 || minGeomDist <= 6);
    if (clickedBadge && !preferGeometryOverBadge) {
      selectConstraint(clickedBadge.constraintId);
      const c = constraints[clickedBadge.constraintId];
      setStatusMessage(`已選取幾何約束: [${c?.type ?? clickedBadge.type}]`);
      return true;
    }
  }

  // 2. 啟動多選 / 單選 / 延遲 Ctrl+拖曳複製 / 框選
  if (dragTarget) {
    if (dragTarget.entityId === 'ORIGIN') {
      selectTarget({ entityId: 'ORIGIN', subIndex: 0 }, e.ctrlKey || e.shiftKey);
      setStatusMessage('已選取草圖原點');
      return true;
    }

    if (e.ctrlKey) {
      const ctrlCloneSourceIds = selectedEntityIds.includes(dragTarget.entityId)
        ? [...selectedEntityIds]
        : [dragTarget.entityId];
      selectTarget(
        { entityId: dragTarget.entityId, subIndex: dragTarget.subIndex },
        true
      );
      dragStateRef.current = {
        entityId: dragTarget.entityId,
        subIndex: dragTarget.subIndex,
        startPt: { ...pt },
        startScreen: { x: sx, y: sy },
        pendingCtrlClone: true,
        ctrlCloneSourceIds,
      };
      setIsDragging(true);
      setStatusMessage(`已多選圖元: ${dragTarget.entityId} (拖曳 >= 4px 可複製)`);
    } else {
      pushSketchSnapshot();
      selectTarget(
        { entityId: dragTarget.entityId, subIndex: dragTarget.subIndex },
        e.shiftKey
      );
      const hitEntity = entities[dragTarget.entityId];
      let dragOffset: Point2D | undefined;
      if (hitEntity && hitEntity.type === 'CIRCLE' && dragTarget.subIndex === -1) {
        const c = hitEntity as SketchCircleEntity;
        dragOffset = { x: c.center.x - pt.x, y: c.center.y - pt.y };
      }
      dragStateRef.current = {
        entityId: dragTarget.entityId,
        subIndex: dragTarget.subIndex,
        startPt: { ...pt },
        startScreen: { x: sx, y: sy },
        dragOffset,
      };
      setIsDragging(true);
      if (hitEntity && hitEntity.type === 'CIRCLE') {
        if (dragTarget.subIndex === 3) {
          setStatusMessage('拖曳圓周把手以調整圓形半徑');
        } else if (dragTarget.subIndex === -1) {
          setStatusMessage('拖曳圓邊可移動圓心位置（拖曳圓周方塊把手改半徑）');
        } else {
          setStatusMessage(`選取並拖曳圖元: ${dragTarget.entityId}`);
        }
      } else {
        setStatusMessage(`選取並拖曳圖元: ${dragTarget.entityId}`);
      }
    }
  } else {
    if (!e.ctrlKey && !e.shiftKey) {
      clearSketchSelection();
      selectConstraint(null);
    }
    setBoxSelectState({
      isActive: true,
      startX: sx,
      startY: sy,
      currentX: sx,
      currentY: sy,
    });
  }

  return true;
}
