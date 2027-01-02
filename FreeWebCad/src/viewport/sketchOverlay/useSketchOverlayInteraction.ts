/**
 * 2D 參數化草圖視埠互動邏輯與渲染管線 Hook (useSketchOverlayInteraction)
 * File: FreeWebCad/src/viewport/sketchOverlay/useSketchOverlayInteraction.ts
 */

import React, { useRef, useEffect, useState, useCallback } from 'react';
import * as THREE from 'three';
import { useSketchStore, SnapInference } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import {
  SketchPlaneDefinition,
  project2Dto3D,
  project3Dto2D,
  intersectRayWithPlane,
} from '../../utils/sketchPlaneMath';
import {
  Point2D,
} from '../../types/sketch';
import { findSnapInference } from '../interaction/snapInference';
import { findClosestEntityScreen } from '../interaction/hitTest';
import { shouldRejectPalmTouch } from '../interaction/touchGestureState';
import {
  getSketchHitPixelRadius,
  getSketchSnapPixelRadius,
  type TouchLoupeState,
} from './sketchTouchHelpers';

import {
  BoxSelectState,
  DragState,
  SketchToolActionContext,
} from './sketchOverlayTypes';
import { renderSketchOverlayCanvas } from './sketchOverlayCanvasRenderer';
import {
  isPointOverDraggable,
  updateFilletChamferHoverPreview,
  scheduleDragSolve,
} from './sketchPointerMoveHover';
import { handleDrawToolsPointerDown } from './sketchDrawToolsHandler';
import { handleModifyToolsPointerDown } from './sketchModifyToolsHandler';
import { handleSelectPointerDown } from './sketchSelectHandler';
import { cloneEntitiesWithInternalConstraints } from '../tools/TransformEntitiesTool';
import {
  deduplicateTrailingBSplinePoles,
  consumeBSplineSnapConstraints,
} from './sketchDrawCurveTools';
import { useSketchDrawState } from './useSketchDrawState';
import { useSketchOverlayPreviewSubscriptions } from './useSketchOverlayPreviewSubscriptions';

/**
 * 依據當前草圖工具與繪製步驟過濾鎖點推論：
 * - SELECT 閒置時僅保留端點/圓心/原點鎖點
 * - 三點弧 (ARC / 3POINT) 指定第 3 點（弧上經過點）時僅保留明確點位鎖點，避免誤吸基準軸 (X=0 / Y=0) 或鄰近曲線
 */
import { useSketchPointerUpAndKeys } from './useSketchPointerUpAndKeys';
export function filterSnapForActiveTool(
  snap: SnapInference | null,
  activeTool: string | null,
  isDragging: boolean,
  arcMode: string,
  arcStep: number
): SnapInference | null {
  if (!snap) return null;
  if ((activeTool === 'SELECT' || activeTool === null) && !isDragging) {
    return snap.type === 'ENDPOINT' || snap.type === 'CENTER' || snap.type === 'ORIGIN' ? snap : null;
  }
  if (activeTool === 'ARC' && arcMode === '3POINT' && arcStep === 2) {
    return snap.type === 'ENDPOINT' || snap.type === 'CENTER' || snap.type === 'ORIGIN' || snap.type === 'MIDPOINT'
      ? snap
      : null;
  }
  return snap;
}

export interface UseSketchOverlayInteractionProps {
  camera: THREE.Camera;
  plane?: SketchPlaneDefinition;
  containerRef: React.RefObject<HTMLDivElement | null>;
  cameraVersion?: number;
}

export function useSketchOverlayInteraction({
  camera,
  plane,
  containerRef,
  cameraVersion = 0,
}: UseSketchOverlayInteractionProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const storePlane = useSketchStore((s) => s.plane);
  const effectivePlane = storePlane ?? plane;

  const {
    isSketching,
    activeTool,
    entities,
    constraints,
    selectedEntityIds,
    selectedTargets,
    isConstructionMode,
    rectMode,
    rectCornerRadius,
    circleMode,
    arcMode,
    slotMode,
    filletRadius,
    filletPreserveCorner,
    chamferMode,
    chamferDistance,
    chamferDistance2,
    chamferAngle,
    polygonSides,
    polygonMode,
    snapEnabled,
    showGrid,
    gridSnapEnabled,
    gridSize,
    solverStatus,
    entityDofMap,
    conflictingConstraintIds,
    redundantConstraintIds,
    partiallyRedundantConstraintIds,
    showConstraintIcons,
    selectedConstraintId,
    selectConstraint,
    addEntity,
    addEntities,
    addConstraints,
    selectEntity,
    selectEntities,
    selectTarget,
    clearSketchSelection,
    setActiveSnap,
    activeSketchId,
    dragSolve,
    solveSketch,
    pushSketchSnapshot,
    undoSketch,
  } = useSketchStore();

  const { setStatusCoordinates, setStatusMessage, setActiveSketchId } = useUIStore();

  useEffect(() => {
    setActiveSketchId(activeSketchId);
    return () => {
      setActiveSketchId(null);
    };
  }, [activeSketchId, setActiveSketchId]);

  const {
    drawState,
    cancelDrawing,
    isDrawingActive,
    trimToolRef,
    ellipseToolRef,
    partialEllipseToolRef,
    parabolaToolRef,
    bsplineToolRef,
    centerArcLastCursorAngleRef,
    centerArcAccumulatedAngleRef,
  } = useSketchDrawState();

  const {
    lineStart,
    polylineArcMode,
    polylineLastDir,
    setPolylineArcMode,
    setLineStart,
    rectStart,
    rect3Step,
    rect3Pt1,
    rect3Pt2,
    circleCenter,
    circle3Step,
    circle3Pt1,
    circle3Pt2,
    arcStep,
    arcStartPt,
    arcEndPt,
    centerArcStep,
    centerArcCenter,
    centerArcStart,
    tangentArcStep,
    tangentArcStart,
    tangentArcDir,
    polyCenter,
    slotStep,
    slotCenter1,
    slotCenter2,
    slotArcEnd,
  } = drawState;

  const [currentCursor, setCurrentCursor] = useState<Point2D | null>(null);
  const [activeSnapState, setActiveSnapLocal] = useState<SnapInference | null>(null);
  const [touchLoupe, setTouchLoupe] = useState<TouchLoupeState | null>(null);

  const activeTouchPointersRef = useRef<Set<number>>(new Set());
  const isMultiTouchPassThroughRef = useRef<boolean>(false);
  const lastPenActiveMsRef = useRef<number>(-Infinity);
  const lastTouchDownActionRef = useRef<{
    timestamp: number;
    entityCountBefore: number;
    didStartDrawing: boolean;
  } | null>(null);

  const dragStateRef = useRef<DragState | null>(null);
  const drawDragStartRef = useRef<{
    tool: 'RECT' | 'CIRCLE';
    pointerId: number;
    startPt: Point2D;
    startSnap: SnapInference | null;
    sx: number;
    sy: number;
  } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [hasHoverDraggable, setHasHoverDraggable] = useState(false);

  const [boxSelectState, setBoxSelectState] = useState<BoxSelectState>({
    isActive: false,
    startX: 0,
    startY: 0,
    currentX: 0,
    currentY: 0,
  });
  const dragInFlightRef = useRef(false);
  const pendingDragTargetRef = useRef<{
    entityId: string;
    subIndex: number;
    x: number;
    y: number;
  } | null>(null);

  const {
    patternPreviewConfig,
    offsetPreviewConfig,
    filletPreviewState,
    textDraftState,
    dimensions,
  } = useSketchOverlayPreviewSubscriptions(activeTool, containerRef);

  useEffect(() => {
    cancelDrawing();
    setActiveSnapLocal(null);
    setActiveSnap(null);
    trimToolRef.current.endStroke();
  }, [activeTool, rectMode, circleMode, arcMode, setActiveSnap, cancelDrawing]);

  const sketchToScreen = useCallback(
    (p: Point2D): { x: number; y: number } | null => {
      if (!camera || !effectivePlane) return null;
      const p3d = project2Dto3D(p, effectivePlane);
      const v = new THREE.Vector3(p3d.x, p3d.y, p3d.z);
      v.project(camera);
      if (v.z > 1) return null;
      return {
        x: ((v.x + 1) / 2) * dimensions.width,
        y: ((-v.y + 1) / 2) * dimensions.height,
      };
    },
    [camera, effectivePlane, dimensions, cameraVersion]
  );

  const screenToSketch = useCallback(
    (sx: number, sy: number): Point2D | null => {
      if (!camera || !effectivePlane) return null;
      const ndcX = (sx / dimensions.width) * 2 - 1;
      const ndcY = -(sy / dimensions.height) * 2 + 1;

      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);

      const hit3D = intersectRayWithPlane(
        { x: raycaster.ray.origin.x, y: raycaster.ray.origin.y, z: raycaster.ray.origin.z },
        { x: raycaster.ray.direction.x, y: raycaster.ray.direction.y, z: raycaster.ray.direction.z },
        effectivePlane
      );

      if (!hit3D) return null;
      return project3Dto2D(hit3D, effectivePlane);
    },
    [camera, effectivePlane, dimensions, cameraVersion]
  );

  const findSnapInferenceLocal = useCallback(
    (rawCursor: Point2D, sx: number, sy: number, thresholdPixels?: number): SnapInference | null => {
      let refPoint: Point2D | null = null;
      if (lineStart) refPoint = lineStart;
      else if (rectStart) refPoint = rectStart;
      else if (rect3Step === 1 && rect3Pt1) refPoint = rect3Pt1;
      else if (slotStep === 1 && slotCenter1) refPoint = slotCenter1;
      else if (arcStep === 1 && arcStartPt) refPoint = arcStartPt;
      else if (centerArcStep === 1 && centerArcCenter) refPoint = centerArcCenter;

      let excludePoints: Point2D[] | undefined;
      let disableEntitySnap = false;
      if (activeTool === 'ARC' && arcMode === '3POINT' && arcStep === 2) {
        const excludes: Point2D[] = [];
        if (arcStartPt) excludes.push(arcStartPt);
        if (arcEndPt) excludes.push(arcEndPt);
        excludePoints = excludes;
        disableEntitySnap = true;
      } else if (activeTool === 'CIRCLE' && circleMode === '3POINT' && circle3Step === 2) {
        const excludes: Point2D[] = [];
        if (circle3Pt1) excludes.push(circle3Pt1);
        if (circle3Pt2) excludes.push(circle3Pt2);
        excludePoints = excludes;
        disableEntitySnap = true;
      }

      return findSnapInference(
        rawCursor,
        entities,
        {
          sketchToScreen,
          snapEnabled,
          gridSnapEnabled,
          gridSize,
          refPoint,
          excludePoints,
          disableEntitySnap,
          thresholdPixels,
        },
        sx,
        sy
      );
    },
    [
      activeTool,
      arcMode,
      arcEndPt,
      circleMode,
      circle3Step,
      circle3Pt1,
      circle3Pt2,
      snapEnabled,
      gridSnapEnabled,
      gridSize,
      sketchToScreen,
      entities,
      lineStart,
      rectStart,
      rect3Step,
      rect3Pt1,
      slotStep,
      slotCenter1,
      arcStep,
      arcStartPt,
      centerArcStep,
      centerArcCenter,
    ]
  );

  const requestDragSolve = useCallback(
    (entityId: string, subIndex: number, x: number, y: number) => {
      scheduleDragSolve(
        entityId,
        subIndex,
        x,
        y,
        dragInFlightRef,
        pendingDragTargetRef,
        dragSolve
      );
    },
    [dragSolve]
  );

  const abortSingleTouchInteraction = useCallback(
    (targetEl?: HTMLCanvasElement | null) => {
      if (targetEl) {
        activeTouchPointersRef.current.forEach((pid) => {
          try {
            targetEl.releasePointerCapture(pid);
          } catch {}
        });
      }
      if (dragStateRef.current) {
        dragStateRef.current = null;
        pendingDragTargetRef.current = null;
        setIsDragging(false);
      }
      setBoxSelectState({
        isActive: false,
        startX: 0,
        startY: 0,
        currentX: 0,
        currentY: 0,
      });
      trimToolRef.current.endStroke();
      setTouchLoupe(null);

      const lastAction = lastTouchDownActionRef.current;
      if (lastAction && performance.now() - lastAction.timestamp <= 250) {
        const currCount = Object.keys(useSketchStore.getState().entities).length;
        if (currCount > lastAction.entityCountBefore) {
          useSketchStore.getState().undoSketch();
        }
      }
      lastTouchDownActionRef.current = null;
      cancelDrawing();
    },
    [cancelDrawing, trimToolRef]
  );

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen') {
      lastPenActiveMsRef.current = performance.now();
      setTouchLoupe(null);
    } else if (e.pointerType === 'touch') {
      if (isMultiTouchPassThroughRef.current || activeTouchPointersRef.current.size >= 2) {
        setTouchLoupe(null);
        return;
      }
      const rejected = shouldRejectPalmTouch({
        pointerType: 'touch',
        activeTouchCount: Math.max(1, activeTouchPointersRef.current.size),
        inputPreference: useUIStore.getState().inputPreference,
        nowMs: performance.now(),
        lastPenActiveMs: lastPenActiveMsRef.current,
      });
      if (rejected) {
        setTouchLoupe(null);
        return;
      }
    } else {
      setTouchLoupe(null);
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    const rawPt = screenToSketch(sx, sy);
    if (!rawPt) return;

    const bypassSnap = e.altKey;
    const snapRadiusPx = getSketchSnapPixelRadius(e.pointerType);
    const snap =
      activeTool === 'TRIM' || bypassSnap
        ? null
        : findSnapInferenceLocal(rawPt, sx, sy, snapRadiusPx);
    const filteredSnap = filterSnapForActiveTool(
      snap,
      activeTool,
      Boolean(dragStateRef.current),
      arcMode,
      arcStep
    );
    const effectivePt = filteredSnap ? filteredSnap.point : rawPt;

    setCurrentCursor(effectivePt);
    setActiveSnapLocal(filteredSnap);
    setActiveSnap(filteredSnap);

    if (e.pointerType === 'touch' && (isDrawingActive || Boolean(dragStateRef.current))) {
      setTouchLoupe({
        screenPt: { x: sx, y: sy },
        sketchPt: effectivePt,
        snapType: filteredSnap?.type ?? null,
      });
    } else if (e.pointerType === 'touch') {
      setTouchLoupe(null);
    }

    setStatusCoordinates({
      x: Math.round(effectivePt.x * 100) / 100,
      y: Math.round(effectivePt.y * 100) / 100,
      z: 0,
    });

    if (boxSelectState.isActive) {
      setBoxSelectState((prev) => ({
        ...prev,
        currentX: sx,
        currentY: sy,
      }));
      return;
    }

    if (activeTool === 'ARC' && arcMode === 'CENTER' && centerArcStep === 2 && centerArcCenter) {
      const curAngle = Math.atan2(effectivePt.y - centerArcCenter.y, effectivePt.x - centerArcCenter.x);
      if (centerArcLastCursorAngleRef.current !== null) {
        let delta = curAngle - centerArcLastCursorAngleRef.current;
        delta = Math.atan2(Math.sin(delta), Math.cos(delta));
        centerArcAccumulatedAngleRef.current += delta;
      }
      centerArcLastCursorAngleRef.current = curAngle;

      if (centerArcStart) {
        const r = Math.hypot(centerArcStart.x - centerArcCenter.x, centerArcStart.y - centerArcCenter.y);
        const theta1 = Math.atan2(centerArcStart.y - centerArcCenter.y, centerArcStart.x - centerArcCenter.x);
        const accum = centerArcAccumulatedAngleRef.current;
        const isClockwise =
          Math.abs(accum) > 1e-4
            ? accum < 0
            : Math.atan2(Math.sin(curAngle - theta1), Math.cos(curAngle - theta1)) < 0;
        const sAng = isClockwise ? curAngle : theta1;
        const eAng = isClockwise ? theta1 : curAngle;
        let sweep = ((eAng - sAng) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
        if (sweep < 1e-4) sweep = 2 * Math.PI;
        const sweepDeg = (sweep * 180) / Math.PI;
        setStatusMessage(
          `圓心弧：指定終點 (R=${r.toFixed(2)} mm, Δθ=${sweepDeg.toFixed(1)}°, ${isClockwise ? 'CW' : 'CCW'})`
        );
      }
    }

    if (dragStateRef.current) {
      const currentDrag = dragStateRef.current;
      if (currentDrag.pendingCtrlClone) {
        const startScr = currentDrag.startScreen;
        const movePx = startScr ? Math.hypot(sx - startScr.x, sy - startScr.y) : 999;
        if (movePx < 4) {
          return;
        }
        // 位移超過 4px 才正式執行 Ctrl+拖曳複製
        pushSketchSnapshot();
        const sourceIds = currentDrag.ctrlCloneSourceIds ?? [currentDrag.entityId];
        const { newEntities, newConstraints, idMap } = cloneEntitiesWithInternalConstraints(
          entities,
          constraints,
          sourceIds,
          { x: 0, y: 0 }
        );
        addEntities(newEntities);
        if (newConstraints.length > 0) {
          addConstraints(newConstraints);
        }
        const newTargetId = idMap.get(currentDrag.entityId) ?? currentDrag.entityId;
        selectEntities(
          newEntities.map((ent) => ent.id),
          false
        );
        currentDrag.entityId = newTargetId;
        currentDrag.pendingCtrlClone = false;
        currentDrag.ctrlCloneSourceIds = undefined;
        setStatusMessage(`Ctrl+拖曳複製圖元 (${newEntities.length} 個複本)`);
      }
      const draggedEnt = entities[currentDrag.entityId];
      if (draggedEnt && draggedEnt.type === 'CIRCLE' && currentDrag.subIndex === -1) {
        const locking = Object.values(constraints).filter(
          (c) =>
            c.isActive !== false &&
            (c.type === 'FIXED' || c.type === 'COINCIDENT') &&
            c.targets.some(
              (t) =>
                t.entityId === draggedEnt.id &&
                (t.subIndex === 2 || t.subIndex === 0 || t.subIndex === undefined)
            )
        );
        if (locking.length > 0) {
          if (!currentDrag.lockWarningShown) {
            currentDrag.lockWarningShown = true;
            const reasons = Array.from(
              new Set(locking.map((c) => (c.type === 'FIXED' ? '固定' : '重合')))
            ).join('／');
            setStatusMessage(
              `此圓心已被「${reasons}」約束鎖定，無法拖曳移動；請改拖圓周方塊把手改半徑，或點選下方「解鎖」`,
              { severity: 'warning' }
            );
          }
          return;
        }
        const offset = currentDrag.dragOffset ?? { x: 0, y: 0 };
        requestDragSolve(
          currentDrag.entityId,
          currentDrag.subIndex,
          effectivePt.x + offset.x,
          effectivePt.y + offset.y
        );
        return;
      }
      requestDragSolve(currentDrag.entityId, currentDrag.subIndex, effectivePt.x, effectivePt.y);
      return;
    }

    if (activeTool === 'TRIM' && trimToolRef.current.isActive()) {
      const trimRes = trimToolRef.current.appendStroke(effectivePt, entities, constraints);
      if (trimRes.trimmed) {
        useSketchStore.setState((state) => {
          state.entities = trimRes.newEntities;
          state.constraints = trimRes.newConstraints;
        });
        solveSketch().catch(() => {});
        setStatusMessage('已修剪圖元');
      }
      return;
    }

    if (activeTool === 'ELLIPSE') {
      ellipseToolRef.current.onMouseMove(effectivePt, filteredSnap);
    } else if (activeTool === 'ARC_OF_ELLIPSE') {
      partialEllipseToolRef.current.onMouseMove(effectivePt, filteredSnap);
    } else if (activeTool === 'PARABOLA') {
      parabolaToolRef.current.onMouseMove(effectivePt, filteredSnap);
    } else if (activeTool === 'BSPLINE') {
      bsplineToolRef.current.onMouseMove(effectivePt, filteredSnap);
    }

    if (activeTool === 'FILLET' || activeTool === 'CHAMFER') {
      updateFilletChamferHoverPreview({
        activeTool,
        effectivePt,
        entities,
        constraints,
        selectedEntityIds,
        filletRadius,
        filletPreserveCorner,
        chamferMode,
        chamferDistance,
        chamferDistance2,
        chamferAngle,
        sketchToScreen,
      });
    }

    if (activeTool === 'SELECT' || activeTool === null) {
      const over = isPointOverDraggable(
        sx,
        sy,
        rawPt,
        entities,
        sketchToScreen
      );
      setHasHoverDraggable(over);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen') {
      lastPenActiveMsRef.current = performance.now();
      setTouchLoupe(null);
    } else if (e.pointerType === 'touch') {
      activeTouchPointersRef.current.add(e.pointerId);
      if (activeTouchPointersRef.current.size >= 2) {
        isMultiTouchPassThroughRef.current = true;
        abortSingleTouchInteraction(e.currentTarget);
        return;
      }
      if (isMultiTouchPassThroughRef.current) {
        return;
      }
      const rejected = shouldRejectPalmTouch({
        pointerType: 'touch',
        activeTouchCount: activeTouchPointersRef.current.size,
        inputPreference: useUIStore.getState().inputPreference,
        nowMs: performance.now(),
        lastPenActiveMs: lastPenActiveMsRef.current,
      });
      if (rejected) {
        return;
      }
    }

    if (e.button !== 0) return;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const rawPt = screenToSketch(sx, sy);
    const bypassSnapAndAuto = e.altKey;

    let effectiveSnap = bypassSnapAndAuto ? null : activeSnapState;
    let pt = bypassSnapAndAuto ? rawPt : currentCursor ?? rawPt;

    // 觸控點擊通常無前置 hover pointermove，於 pointerdown 當下即時以放大吸附半徑重新推論
    if (e.pointerType === 'touch' && rawPt && !bypassSnapAndAuto && activeTool !== 'TRIM') {
      const snapRadiusPx = getSketchSnapPixelRadius('touch');
      const freshSnap = filterSnapForActiveTool(
        findSnapInferenceLocal(rawPt, sx, sy, snapRadiusPx),
        activeTool,
        Boolean(dragStateRef.current),
        arcMode,
        arcStep
      );
      effectiveSnap = freshSnap;
      pt = freshSnap ? freshSnap.point : rawPt;
      setCurrentCursor(pt);
      setActiveSnapLocal(freshSnap);
      setActiveSnap(freshSnap);
      if (activeTool !== 'SELECT' && activeTool !== null) {
        setTouchLoupe({
          screenPt: { x: sx, y: sy },
          sketchPt: pt,
          snapType: freshSnap?.type ?? null,
        });
      }
    }
    if (!pt) return;

    if (e.pointerType === 'touch') {
      lastTouchDownActionRef.current = {
        timestamp: performance.now(),
        entityCountBefore: Object.keys(useSketchStore.getState().entities).length,
        didStartDrawing: !isDrawingActive,
      };
    }

    const ctx: SketchToolActionContext = {
      activeTool,
      pt,
      sx,
      sy,
      activeSnapState: effectiveSnap,
      bypassAutoConstraints: bypassSnapAndAuto,
      isConstructionMode,
      rectMode,
      rectCornerRadius,
      circleMode,
      arcMode,
      slotMode,
      polygonSides,
      polygonMode,
      filletRadius,
      filletPreserveCorner,
      chamferMode,
      chamferDistance,
      chamferDistance2,
      chamferAngle,
      entities,
      constraints,
      selectedEntityIds,
      drawState,
      pushSketchSnapshot,
      undoSketch,
      addEntity,
      addEntities,
      addConstraints,
      solveSketch,
      setStatusMessage,
      selectEntity,
      selectEntities,
      selectConstraint,
      clearSketchSelection,
      sketchToScreen,
      screenToSketch,
      trimTool: trimToolRef.current,
      ellipseTool: ellipseToolRef.current,
      partialEllipseTool: partialEllipseToolRef.current,
      parabolaTool: parabolaToolRef.current,
      bsplineTool: bsplineToolRef.current,
    };

    const wasAwaitingRectStart =
      activeTool === 'RECT' &&
      (rectMode === 'CORNER' || rectMode === 'CENTER') &&
      rectStart === null;
    const wasAwaitingCircleCenter =
      activeTool === 'CIRCLE' && circleMode === 'CENTER' && circleCenter === null;

    if (handleDrawToolsPointerDown(ctx)) {
      if (wasAwaitingRectStart) {
        drawDragStartRef.current = {
          tool: 'RECT',
          pointerId: e.pointerId,
          startPt: { ...pt },
          startSnap: effectiveSnap ? { ...effectiveSnap } : null,
          sx,
          sy,
        };
      } else if (wasAwaitingCircleCenter) {
        drawDragStartRef.current = {
          tool: 'CIRCLE',
          pointerId: e.pointerId,
          startPt: { ...pt },
          startSnap: effectiveSnap ? { ...effectiveSnap } : null,
          sx,
          sy,
        };
      } else {
        drawDragStartRef.current = null;
      }
      return;
    }
    if (handleModifyToolsPointerDown(ctx, e)) return;

    // 觸控模式下擴大選取命中容差 (18px)，避免修改未授權檔案 sketchSelectHandler.ts
    let selectSx = sx;
    let selectSy = sy;
    if (e.pointerType === 'touch') {
      const hitRadius = getSketchHitPixelRadius('touch');
      const closestHit = findClosestEntityScreen(
        entities,
        { x: sx, y: sy },
        sketchToScreen,
        hitRadius
      );
      if (closestHit && closestHit.distance > 12) {
        const ent = closestHit.entity;
        let snappedScr: { x: number; y: number } | null = null;
        if (ent.type === 'POINT') {
          snappedScr = sketchToScreen(ent.position);
        } else if (ent.type === 'LINE') {
          const s1 = sketchToScreen(ent.start);
          const s2 = sketchToScreen(ent.end);
          if (s1 && s2) {
            const dx = s2.x - s1.x;
            const dy = s2.y - s1.y;
            const lenSq = dx * dx + dy * dy;
            const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((sx - s1.x) * dx + (sy - s1.y) * dy) / lenSq)) : 0;
            snappedScr = { x: s1.x + t * dx, y: s1.y + t * dy };
          }
        } else if (ent.type === 'CIRCLE' || ent.type === 'ARC') {
          const sc = sketchToScreen(ent.center);
          const se = sketchToScreen({ x: ent.center.x + ent.radius, y: ent.center.y });
          if (sc && se) {
            const r = Math.hypot(se.x - sc.x, se.y - sc.y);
            const dx = sx - sc.x;
            const dy = sy - sc.y;
            const d = Math.hypot(dx, dy);
            if (d > 1e-6 && r > 1e-6) {
              snappedScr = { x: sc.x + (dx / d) * r, y: sc.y + (dy / d) * r };
            }
          }
        }
        if (snappedScr) {
          selectSx = snappedScr.x;
          selectSy = snappedScr.y;
        }
      }
    }

    handleSelectPointerDown({
      e,
      pt,
      rawPt: rawPt ?? pt,
      sx: selectSx,
      sy: selectSy,
      showConstraintIcons,
      entities,
      constraints,
      selectedEntityIds,
      dragStateRef,
      setIsDragging,
      setBoxSelectState,
      selectConstraint,
      selectEntities,
      selectTarget,
      clearSketchSelection,
      pushSketchSnapshot,
      addEntities,
      addConstraints,
      setStatusMessage,
      sketchToScreen,
    });
  };

  const {
    handlePointerUp: rawHandlePointerUp,
    handleDoubleClick,
    handleContextMenu,
  } = useSketchPointerUpAndKeys({
    trimToolRef,
    setStatusMessage,
    dragStateRef,
    pendingDragTargetRef,
    setIsDragging,
    boxSelectState,
    sketchToScreen,
    setBoxSelectState,
    setLineStart,
    bsplineToolRef,
    canvasRef,
    isDrawingActive,
    cancelDrawing,
    lineStart,
    polylineLastDir,
    setPolylineArcMode,
    ellipseToolRef,
    partialEllipseToolRef,
    parabolaToolRef,
  });

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch') {
      activeTouchPointersRef.current.delete(e.pointerId);
      setTouchLoupe(null);
      if (isMultiTouchPassThroughRef.current) {
        drawDragStartRef.current = null;
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {}
        if (activeTouchPointersRef.current.size === 0) {
          isMultiTouchPassThroughRef.current = false;
        }
        return;
      }
    }

    // 支援邊角矩形／中心矩形／圓心圓「拖曳放開即完成」，保留短點兩下操作相容性
    const dragStart = drawDragStartRef.current;
    drawDragStartRef.current = null;
    if (dragStart && dragStart.pointerId === e.pointerId) {
      const rect = e.currentTarget.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const dragPx = Math.hypot(sx - dragStart.sx, sy - dragStart.sy);
      if (dragPx >= 16) {
        const rawPt = screenToSketch(sx, sy);
        if (rawPt) {
          const freshSnap = snapEnabled && !e.altKey ? findSnapInferenceLocal(rawPt, sx, sy) : null;
          const endPt = freshSnap ? freshSnap.point : rawPt;
          const releaseDrawState = {
            ...drawState,
            rectStart: dragStart.tool === 'RECT' ? dragStart.startPt : drawState.rectStart,
            rectStartSnap: dragStart.tool === 'RECT' ? dragStart.startSnap : drawState.rectStartSnap,
            circleCenter:
              dragStart.tool === 'CIRCLE' ? dragStart.startPt : drawState.circleCenter,
            circleCenterSnap:
              dragStart.tool === 'CIRCLE' ? dragStart.startSnap : drawState.circleCenterSnap,
          };
          handleDrawToolsPointerDown({
            activeTool: dragStart.tool,
            pt: endPt,
            sx,
            sy,
            activeSnapState: freshSnap,
            bypassAutoConstraints: e.altKey,
            isConstructionMode,
            rectMode,
            rectCornerRadius,
            circleMode,
            arcMode,
            slotMode,
            polygonSides,
            polygonMode,
            filletRadius,
            filletPreserveCorner,
            chamferMode,
            chamferDistance,
            chamferDistance2,
            chamferAngle,
            entities,
            constraints,
            selectedEntityIds,
            drawState: releaseDrawState,
            pushSketchSnapshot,
            undoSketch,
            addEntity,
            addEntities,
            addConstraints,
            solveSketch,
            setStatusMessage,
            selectEntity,
            selectEntities,
            selectConstraint,
            clearSketchSelection,
            sketchToScreen,
            screenToSketch,
            trimTool: trimToolRef.current,
            ellipseTool: ellipseToolRef.current,
            partialEllipseTool: partialEllipseToolRef.current,
            parabolaTool: parabolaToolRef.current,
            bsplineTool: bsplineToolRef.current,
          });
        }
      }
    }

    rawHandlePointerUp(e);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch') {
      activeTouchPointersRef.current.delete(e.pointerId);
      setTouchLoupe(null);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    if (dragStateRef.current) {
      dragStateRef.current = null;
      pendingDragTargetRef.current = null;
      setIsDragging(false);
    }
    setBoxSelectState({
      isActive: false,
      startX: 0,
      startY: 0,
      currentX: 0,
      currentY: 0,
    });
    trimToolRef.current.endStroke();
    if (activeTouchPointersRef.current.size === 0) {
      isMultiTouchPassThroughRef.current = false;
    }
  };

  const finishDrawing = useCallback(() => {
    if (activeTool === 'LINE' && lineStart) {
      setLineStart(null);
      setStatusMessage('已結束線段繪製；可繼續繪製、標註尺寸，或按「結束草圖」');
    } else if (activeTool === 'BSPLINE') {
      const res = bsplineToolRef.current.handleKeyDown('Enter');
      if (res.entity) {
        const finalEntity = deduplicateTrailingBSplinePoles(res.entity);
        pushSketchSnapshot();
        finalEntity.isConstruction = isConstructionMode;
        addEntity(finalEntity);
        const snapConstraints = consumeBSplineSnapConstraints(
          bsplineToolRef.current,
          finalEntity.id,
          finalEntity.poles.length
        );
        if (snapConstraints.length > 0) {
          addConstraints(snapConstraints);
        }
        solveSketch().catch(() => {});
        setStatusMessage(
          `已建立 B-Spline 曲線: 階數=${finalEntity.degree}, 控制點=${finalEntity.poles.length}`
        );
      }
    } else {
      cancelDrawing();
      setStatusMessage('已完成當前繪圖步驟');
    }
    setTouchLoupe(null);
  }, [
    activeTool,
    lineStart,
    setLineStart,
    setStatusMessage,
    bsplineToolRef,
    pushSketchSnapshot,
    isConstructionMode,
    addEntity,
    addConstraints,
    solveSketch,
    cancelDrawing,
  ]);

  // Canvas 2D 主渲染管線 (Render Pipeline)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !camera || !effectivePlane) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    renderSketchOverlayCanvas({
      ctx,
      dimensions,
      effectivePlane,
      showGrid,
      gridSize,
      sketchToScreen,
      screenToSketch,
      entities,
      selectedEntityIds,
      selectedTargets,
      constraints,
      solverStatus,
      entityDofMap,
      conflictingConstraintIds,
      redundantConstraintIds,
      partiallyRedundantConstraintIds,
      showConstraintIcons,
      selectedConstraintId,
      activeSnapState,
      currentCursor,
      activeTool,
      rubberBandState: {
        lineStart,
        polylineArcMode,
        polylineLastDir,
        rectStart,
        rectMode,
        rect3Step,
        rect3Pt1,
        rect3Pt2,
        circleCenter,
        circleMode,
        circle3Step,
        circle3Pt1,
        circle3Pt2,
        arcMode,
        arcStep,
        arcStartPt,
        arcEndPt,
        centerArcStep,
        centerArcCenter,
        centerArcStart,
        centerArcAccumulatedAngle: centerArcAccumulatedAngleRef.current,
        tangentArcStep,
        tangentArcStart,
        tangentArcDir,
        polyCenter,
        polygonSides,
        polygonMode,
        slotMode,
        slotStep,
        slotCenter1,
        slotCenter2,
        slotArcEnd,
        isConstructionMode,
        ellipsePreview: ellipseToolRef.current.getPreview(),
        partialEllipsePreview: partialEllipseToolRef.current.getPreview(),
        parabolaPreview: parabolaToolRef.current.getPreview(),
        bsplinePreview: bsplineToolRef.current.getPreview(),
        textDraft: textDraftState,
        sketchEntities: entities,
      },
      trimTrail: trimToolRef.current.getTrail(),
      patternPreviewConfig,
      offsetPreviewConfig,
      filletPreviewState,
      touchLoupe,
    });
  }, [
    dimensions,
    camera,
    effectivePlane,
    entities,
    selectedEntityIds,
    selectedTargets,
    activeTool,
    currentCursor,
    activeSnapState,
    lineStart,
    polylineArcMode,
    polylineLastDir,
    rectStart,
    rectMode,
    rect3Step,
    rect3Pt1,
    rect3Pt2,
    circleCenter,
    circleMode,
    circle3Step,
    circle3Pt1,
    circle3Pt2,
    arcMode,
    arcStep,
    arcStartPt,
    arcEndPt,
    centerArcStep,
    centerArcCenter,
    centerArcStart,
    tangentArcStep,
    tangentArcStart,
    tangentArcDir,
    polyCenter,
    polygonSides,
    polygonMode,
    slotMode,
    slotStep,
    slotCenter1,
    slotCenter2,
    slotArcEnd,
    isConstructionMode,
    solverStatus,
    conflictingConstraintIds,
    redundantConstraintIds,
    partiallyRedundantConstraintIds,
    showConstraintIcons,
    selectedConstraintId,
    selectConstraint,
    constraints,
    patternPreviewConfig,
    offsetPreviewConfig,
    filletPreviewState,
    textDraftState,
    sketchToScreen,
    screenToSketch,
    cameraVersion,
    entityDofMap,
    gridSize,
    showGrid,
    touchLoupe,
  ]);

  return {
    canvasRef,
    dimensions,
    handlePointerMove,
    handlePointerDown,
    handlePointerUp,
    handlePointerCancel,
    handleDoubleClick,
    handleContextMenu,
    boxSelectState,
    isDragging,
    hasHoverDraggable,
    activeTool,
    isSketching,
    isDrawingActive,
    finishDrawing,
    cancelDrawing,
    sketchToScreen,
  };
}