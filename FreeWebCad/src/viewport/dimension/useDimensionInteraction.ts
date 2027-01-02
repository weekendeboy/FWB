/**
 * SolidWorks 智慧型尺寸 (Smart Dimension) 視埠互動與狀態機 Hook
 * File: FreeWebCad/src/viewport/dimension/useDimensionInteraction.ts
 */

import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import * as THREE from 'three';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import { getDimensionPlacementPrompt } from '../../utils/sketchToolPrompts';
import {
  SketchPlaneDefinition,
  project2Dto3D,
  project3Dto2D,
  intersectRayWithPlane,
} from '../../utils/sketchPlaneMath';
import {
  Point2D,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchSlotEntity,
} from '../../types/sketch';
import {
  DimensionTargetRef,
  DimensionBadgeRect,
  DimensionHitItem,
  distToSegment,
  resolveTargetCoords,
  resolvePointToLineTargets,
  inferLinearPlacementType,
  checkLinesParallel,
  calculateLineIntersection,
} from './dimensionMath';
import {
  findDimensionHoverTarget,
  hitTestExistingDimensionItem,
} from './dimensionHitTest';
import { handleDimensionPlacement } from './dimensionPlacementHandlers';
import {
  drawTargetHighlight,
  drawDimensionPreview,
  drawExistingDimensions,
} from './dimensionRenderer';
import { findClosestEntityScreen } from '../interaction/hitTest';
import { shouldRejectPalmTouch } from '../interaction/touchGestureState';
import { getSketchHitPixelRadius } from '../sketchOverlay/sketchTouchHelpers';
import { arcStartPoint, arcEndPoint } from '../../utils/sketchGeometry';

export interface UseDimensionInteractionProps {
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera | null;
  plane: SketchPlaneDefinition;
  containerRef: React.RefObject<HTMLDivElement | null>;
  cameraVersion?: number;
}

export function useDimensionInteraction({
  camera,
  plane,
  containerRef,
  cameraVersion = 0,
}: UseDimensionInteractionProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const storePlane = useSketchStore((s) => s.plane);
  const effectivePlane = storePlane ?? plane;

  const {
    isSketching,
    activeTool,
    entities,
    constraints,
    dimensionOffsets: storeOffsets,
    dimensionAngles: storeAngles,
    setDimensionOffset,
    setDimensionAngle,
    addConstraint,
    openDimensionInput,
    pushSketchSnapshot,
  } = useSketchStore();

  const { setStatusMessage } = useUIStore();

  // 暫存尺寸標註選取與浮動放置狀態機
  const [target1, setTarget1] = useState<DimensionTargetRef | null>(null);
  const [target2, setTarget2] = useState<DimensionTargetRef | null>(null);
  const [isPlacing, setIsPlacing] = useState<boolean>(false);
  const [placingType, setPlacingType] = useState<
    'DISTANCE' | 'DISTANCE_X' | 'DISTANCE_Y' | 'ANGLE' | null
  >(null);

  const [hoverTarget, setHoverTarget] = useState<DimensionTargetRef | null>(null);
  const [currentCursor, setCurrentCursor] = useState<Point2D | null>(null);
  const [cursorScreen, setCursorScreen] = useState<{ x: number; y: number } | null>(null);

  // 尺寸放置距離與引線角度快取 (以草圖模型單位 mm/rad 儲存，確保縮放時等比例縮放)
  const [dimensionOffsets, setDimensionOffsets] = useState<Record<string, number>>({});
  const [dimensionAngles, setDimensionAngles] = useState<Record<string, number>>({});
  // 合併 store 與 local 快取
  const effectiveOffsets = useMemo(
    () => ({ ...storeOffsets, ...dimensionOffsets }),
    [storeOffsets, dimensionOffsets]
  );
  const effectiveAngles = useMemo(
    () => ({ ...storeAngles, ...dimensionAngles }),
    [storeAngles, dimensionAngles]
  );

  // 正在拖曳之既有尺寸狀態
  const [draggingDim, setDraggingDim] = useState<{
    id: string;
    type: string;
  } | null>(null);

  // 短按編輯 vs 拖曳移動分流狀態 (位移 < 6px 視為短按開啟數值編輯，>= 6px 才推入快照並進入拖曳)
  const DIMENSION_DRAG_THRESHOLD_PX = 6;
  const dimGestureRef = useRef<{
    pointerId: number;
    id: string;
    type: string;
    startX: number;
    startY: number;
    isDragging: boolean;
    snapshotPushed: boolean;
    viaContainerCapture: boolean;
  } | null>(null);

  // 滑鼠是否正懸浮在任何尺寸標籤或導引線上 (供常態模式下動態接管 pointer-events)
  const [isHoveringDimension, setIsHoveringDimension] = useState<boolean>(false);

  // 記錄已繪製尺寸的螢幕徽章範圍，供短按／雙擊編輯或拖曳偵測
  const badgeRectsRef = useRef<DimensionBadgeRect[]>([]);
  // 記錄尺寸可拖曳熱區 (徽章、尺寸線、圓弧)
  const dimensionHitsRef = useRef<DimensionHitItem[]>([]);

  // 多指穿透過濾與防掌壓追蹤
  const activeTouchPointersRef = useRef<Set<number>>(new Set());
  const isMultiTouchPassThroughRef = useRef<boolean>(false);
  const lastPenActiveMsRef = useRef<number>(-Infinity);
  const lastEditorCloseAtRef = useRef<number>(-Infinity);
  const wasEditorOpenRef = useRef<boolean>(false);

  // 追蹤尺寸編輯彈窗關閉時間，防止關閉瞬間誤點標籤重開編輯器
  const activeDimensionInput = useSketchStore((s) => s.activeDimensionInput);
  useEffect(() => {
    const isOpen = Boolean(activeDimensionInput);
    if (wasEditorOpenRef.current && !isOpen) {
      lastEditorCloseAtRef.current = performance.now();
    }
    wasEditorOpenRef.current = isOpen;
  }, [activeDimensionInput]);

  // 畫布尺寸
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>({
    width: 800,
    height: 600,
  });

  useEffect(() => {
    const updateSize = () => {
      if (containerRef.current) {
        setDimensions({
          width: containerRef.current.clientWidth || 800,
          height: containerRef.current.clientHeight || 600,
        });
      }
    };
    updateSize();
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, [containerRef]);

  // 工具切換時重設狀態
  useEffect(() => {
    if (activeTool !== 'SMART_DIMENSION') {
      setTarget1(null);
      setTarget2(null);
      setIsPlacing(false);
      setPlacingType(null);
      setHoverTarget(null);
      setDraggingDim(null);
      setIsHoveringDimension(false);
    }
  }, [activeTool]);

  // 全域觸控指標清理：防止 SmartDimensionOverlay 內 activeTouchPointersRef 洩漏
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onGlobalEnd = (ev: PointerEvent) => {
      if (ev.pointerType !== 'touch') return;
      const pid = ev.pointerId;
      queueMicrotask(() => {
        activeTouchPointersRef.current.delete(pid);
        if (activeTouchPointersRef.current.size === 0) {
          isMultiTouchPassThroughRef.current = false;
        }
      });
    };
    const onBlur = () => {
      activeTouchPointersRef.current.clear();
      isMultiTouchPassThroughRef.current = false;
      dimGestureRef.current = null;
      setDraggingDim(null);
    };
    window.addEventListener('pointerup', onGlobalEnd, true);
    window.addEventListener('pointercancel', onGlobalEnd, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerup', onGlobalEnd, true);
      window.removeEventListener('pointercancel', onGlobalEnd, true);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  // 統一命中既有尺寸標籤／尺寸線（觸控模式放大熱區）
  const hitTestDimensionForPointer = useCallback(
    (sx: number, sy: number, pointerType: string): DimensionHitItem | null => {
      let hitExisting = hitTestExistingDimensionItem(dimensionHitsRef.current, sx, sy);
      if (!hitExisting && pointerType === 'touch') {
        const touchRadius = getSketchHitPixelRadius('touch');
        const badgePad = Math.max(8, touchRadius - 6);
        for (const item of dimensionHitsRef.current) {
          const b = item.badgeRect;
          const hitBadge =
            sx >= b.x - badgePad &&
            sx <= b.x + b.width + badgePad &&
            sy >= b.y - badgePad &&
            sy <= b.y + b.height + badgePad;
          const hitLine =
            item.lineSegment &&
            distToSegment({ x: sx, y: sy }, item.lineSegment.p1, item.lineSegment.p2) <=
              touchRadius;
          const hitArc =
            item.arcCenter &&
            item.arcRadius &&
            Math.abs(Math.hypot(sx - item.arcCenter.x, sy - item.arcCenter.y) - item.arcRadius) <=
              touchRadius;
          if (hitBadge || hitLine || hitArc) {
            hitExisting = item;
            break;
          }
        }
      }
      return hitExisting;
    },
    []
  );

  // 開啟既有尺寸的數值編輯彈窗（平板會同步喚出 CadNumericKeypad）
  const openDimensionEditorById = useCallback(
    (constraintId: string, screenPosition: { x: number; y: number }) => {
      const matchedBadge = badgeRectsRef.current.find((b) => b.constraintId === constraintId);
      if (matchedBadge) {
        openDimensionInput({
          constraintId: matchedBadge.constraintId,
          initialValue: matchedBadge.value,
          unit: matchedBadge.unit,
          screenPosition,
          isNew: false,
        });
        return true;
      }
      const c = useSketchStore.getState().constraints[constraintId];
      if (!c) return false;
      const unit: 'mm' | 'deg' = c.type === 'ANGLE' ? 'deg' : 'mm';
      const initialValue = typeof c.value === 'number' && Number.isFinite(c.value) ? c.value : 0;
      openDimensionInput({
        constraintId: c.id,
        initialValue,
        unit,
        screenPosition,
        isNew: false,
      });
      return true;
    },
    [openDimensionInput]
  );

  // 監聽 container 滑鼠移動，僅於選取/智慧尺寸模式下在尺寸徽章或導引線上動態接管 pointer-events
  useEffect(() => {
    const container = containerRef?.current;
    if (!container) return;

    const onContainerMove = (e: PointerEvent) => {
      if (draggingDim) return;
      if (activeTool !== 'SMART_DIMENSION' && activeTool !== 'SELECT' && activeTool !== null) {
        setIsHoveringDimension(false);
        return;
      }
      const rect = container.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      const hit = Boolean(hitTestDimensionForPointer(sx, sy, e.pointerType));
      setIsHoveringDimension(hit);
    };

    container.addEventListener('pointermove', onContainerMove);
    return () => {
      container.removeEventListener('pointermove', onContainerMove);
    };
  }, [containerRef, draggingDim, activeTool, hitTestDimensionForPointer]);

  // 2D 草圖座標轉螢幕像素
  const sketchToScreen = useCallback(
    (p: Point2D): { x: number; y: number } | null => {
      if (!camera) return null;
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

  // 螢幕像素座標轉 2D 草圖座標
  const screenToSketch = useCallback(
    (sx: number, sy: number): Point2D | null => {
      if (!camera) return null;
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

  // 尋找游標鄰近的幾何拾取目標 (優先端點/關鍵點，其次線條與圓弧；觸控模式自動擴大命中容差)
  const findHoverTarget = useCallback(
    (sx: number, sy: number, pointerType = 'mouse'): DimensionTargetRef | null => {
      const hit = findDimensionHoverTarget(
        sx,
        sy,
        entities,
        sketchToScreen,
        screenToSketch,
        target1
      );
      if (hit || pointerType !== 'touch') {
        return hit;
      }

      const touchRadius = getSketchHitPixelRadius(pointerType);
      let bestPt: DimensionTargetRef | null = null;
      let bestPtDist = Infinity;

      const considerPt = (worldPt: Point2D, target: DimensionTargetRef) => {
        const scr = sketchToScreen(worldPt);
        if (!scr) return;
        const d = Math.hypot(scr.x - sx, scr.y - sy);
        if (d <= touchRadius && d < bestPtDist) {
          bestPt = target;
          bestPtDist = d;
        }
      };

      considerPt(
        { x: 0, y: 0 },
        { entityId: 'ORIGIN', subIndex: 0, type: 'POINT', point: { x: 0, y: 0 } }
      );
      for (const ent of Object.values(entities)) {
        if (ent.type === 'POINT') {
          considerPt(ent.position, { entityId: ent.id, type: 'POINT', point: ent.position });
        } else if (ent.type === 'LINE') {
          const l = ent as SketchLineEntity;
          considerPt(l.start, { entityId: l.id, subIndex: 0, type: 'POINT', point: l.start });
          considerPt(l.end, { entityId: l.id, subIndex: 1, type: 'POINT', point: l.end });
        } else if (ent.type === 'CIRCLE') {
          const c = ent as SketchCircleEntity;
          considerPt(c.center, { entityId: c.id, subIndex: 2, type: 'POINT', point: c.center });
        } else if (ent.type === 'ARC') {
          const a = ent as SketchArcEntity;
          const sp = arcStartPoint(a);
          const ep = arcEndPoint(a);
          considerPt(sp, { entityId: a.id, subIndex: 0, type: 'POINT', point: sp });
          considerPt(ep, { entityId: a.id, subIndex: 1, type: 'POINT', point: ep });
          considerPt(a.center, { entityId: a.id, subIndex: 2, type: 'POINT', point: a.center });
        }
      }

      const closest = findClosestEntityScreen(
        entities,
        { x: sx, y: sy },
        sketchToScreen,
        touchRadius
      );
      // 邊中段點選優先選邊：僅當手指明確貼近端點/圓心（半徑收斂）才選端點，避免短邊中段誤吸端點
      const strictEndpointRadius = Math.min(12, touchRadius * 0.55);
      if (bestPt && (!closest || (bestPtDist <= strictEndpointRadius && bestPtDist <= closest.distance + 4))) {
        return bestPt;
      }
      if (closest) {
        return { entityId: closest.entity.id, type: closest.entity.type };
      }
      return bestPt;
    },
    [entities, sketchToScreen, screenToSketch, target1]
  );

  // 共用更新拖曳中尺寸的偏移與角度
  const applyDraggedDimensionPosition = useCallback(
    (dimId: string, pt: Point2D) => {
      const state = useSketchStore.getState();
      const curConstraints = state.constraints;
      const curEntities = state.entities;
      const c = curConstraints[dimId];
      if (!c) return;

      if (c.type === 'DISTANCE_X') {
        setDimensionOffsets((prev) => ({ ...prev, [dimId]: pt.y }));
        setDimensionOffset(dimId, pt.y);
      } else if (c.type === 'DISTANCE_Y') {
        setDimensionOffsets((prev) => ({ ...prev, [dimId]: pt.x }));
        setDimensionOffset(dimId, pt.x);
      } else if (c.type === 'DISTANCE') {
        const isL2L =
          c.targets.length >= 2 &&
          curEntities[c.targets[0].entityId]?.type === 'LINE' &&
          c.targets[0].subIndex === undefined &&
          curEntities[c.targets[1].entityId]?.type === 'LINE' &&
          c.targets[1].subIndex === undefined;
        const p2l = !isL2L ? resolvePointToLineTargets(c.targets, curEntities) : null;
        if (isL2L) {
          const l1 = curEntities[c.targets[0].entityId] as SketchLineEntity;
          const l2 = curEntities[c.targets[1].entityId] as SketchLineEntity;
          const { isHorizontal, isVertical } = checkLinesParallel(l1, l2);
          const offsetVal = isHorizontal ? pt.x : isVertical ? pt.y : pt.x;
          setDimensionOffsets((prev) => ({ ...prev, [dimId]: offsetVal }));
          setDimensionOffset(dimId, offsetVal);
        } else if (p2l) {
          const ldx = p2l.line.end.x - p2l.line.start.x;
          const ldy = p2l.line.end.y - p2l.line.start.y;
          const lLen = Math.hypot(ldx, ldy) || 1;
          const ux = ldx / lLen;
          const uy = ldy / lLen;
          const midX = (p2l.point.x + p2l.proj.x) / 2;
          const midY = (p2l.point.y + p2l.proj.y) / 2;
          const offsetAlongLine = (pt.x - midX) * ux + (pt.y - midY) * uy;
          setDimensionOffsets((prev) => ({ ...prev, [dimId]: offsetAlongLine }));
          setDimensionOffset(dimId, offsetAlongLine);
        } else {
          const p1 = resolveTargetCoords(c.targets[0], curEntities);
          const p2 = c.targets[1] ? resolveTargetCoords(c.targets[1], curEntities) : null;
          if (p1 && p2) {
            const mid = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
            const dx = p2.x - p1.x;
            const dy = p2.y - p1.y;
            const len = Math.hypot(dx, dy) || 1;
            const nx = -dy / len;
            const ny = dx / len;
            const h = (pt.x - mid.x) * nx + (pt.y - mid.y) * ny;
            setDimensionOffsets((prev) => ({ ...prev, [dimId]: h }));
            setDimensionOffset(dimId, h);
          } else if (c.targets.length === 1 && curEntities[c.targets[0].entityId]?.type === 'LINE') {
            const l = curEntities[c.targets[0].entityId] as SketchLineEntity;
            const mid = { x: (l.start.x + l.end.x) / 2, y: (l.start.y + l.end.y) / 2 };
            const dx = l.end.x - l.start.x;
            const dy = l.end.y - l.start.y;
            const len = Math.hypot(dx, dy) || 1;
            const nx = -dy / len;
            const ny = dx / len;
            const h = (pt.x - mid.x) * nx + (pt.y - mid.y) * ny;
            setDimensionOffsets((prev) => ({ ...prev, [dimId]: h }));
            setDimensionOffset(dimId, h);
          } else if (p1) {
            const r = Math.hypot(pt.x - p1.x, pt.y - p1.y);
            setDimensionOffsets((prev) => ({ ...prev, [dimId]: Math.max(r, 5) }));
            setDimensionOffset(dimId, Math.max(r, 5));
          }
        }
      } else if (c.type === 'ANGLE') {
        const l1 = curEntities[c.targets[0].entityId] as SketchLineEntity | undefined;
        const l2 = curEntities[c.targets[1].entityId] as SketchLineEntity | undefined;
        if (l1 && l2) {
          const V = calculateLineIntersection(l1, l2);
          if (V) {
            const r = Math.hypot(pt.x - V.x, pt.y - V.y);
            setDimensionOffsets((prev) => ({ ...prev, [dimId]: Math.max(r, 8) }));
            setDimensionOffset(dimId, Math.max(r, 8));
          }
        }
      } else if (
        curEntities[c.targets[0]?.entityId]?.type === 'CIRCLE' ||
        curEntities[c.targets[0]?.entityId]?.type === 'ARC' ||
        curEntities[c.targets[0]?.entityId]?.type === 'SLOT'
      ) {
        const ent = curEntities[c.targets[0].entityId];
        const center =
          ent.type === 'SLOT'
            ? (ent as SketchSlotEntity).center2
            : (ent as { center: Point2D }).center;
        if (center) {
          const r = Math.hypot(pt.x - center.x, pt.y - center.y);
          const ang = Math.atan2(pt.y - center.y, pt.x - center.x);
          setDimensionOffsets((prev) => ({ ...prev, [dimId]: Math.max(r, 6) }));
          setDimensionOffset(dimId, Math.max(r, 6));
          setDimensionAngles((prev) => ({ ...prev, [dimId]: ang }));
          setDimensionAngle(dimId, ang);
        }
      }
    },
    [setDimensionOffset, setDimensionAngle]
  );

  // 選取模式下於 container 捕獲階段偵測對尺寸標籤的觸控／單擊，無需依賴 hover 即可短按編輯或拖曳
  useEffect(() => {
    const container = containerRef?.current;
    if (!container || !isSketching) return;
    if (activeTool !== 'SELECT' && activeTool !== null) return;

    const onContainerPointerDownCapture = (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType !== 'touch') return;
      // 僅攔截直接點在畫布上的事件，避免吃掉浮動工具列或彈窗按鈕
      const targetEl = e.target as HTMLElement | null;
      if (!targetEl || targetEl.tagName !== 'CANVAS') return;
      if (targetEl === canvasRef.current) return; // 已由 SmartDimensionOverlay 自身處理
      if (useSketchStore.getState().activeDimensionInput) return;
      if (performance.now() - lastEditorCloseAtRef.current < 350) return;

      const rect = container.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const hitExisting = hitTestDimensionForPointer(sx, sy, e.pointerType);
      if (!hitExisting) return;

      e.stopPropagation();
      dimGestureRef.current = {
        pointerId: e.pointerId,
        id: hitExisting.constraintId,
        type: hitExisting.type,
        startX: sx,
        startY: sy,
        isDragging: false,
        snapshotPushed: false,
        viaContainerCapture: true,
      };
    };

    const onWindowPointerMove = (e: PointerEvent) => {
      const g = dimGestureRef.current;
      if (!g || !g.viaContainerCapture || g.pointerId !== e.pointerId) return;
      const rect = container.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      if (!g.isDragging) {
        if (Math.hypot(sx - g.startX, sy - g.startY) >= DIMENSION_DRAG_THRESHOLD_PX) {
          g.isDragging = true;
          if (!g.snapshotPushed) {
            pushSketchSnapshot();
            g.snapshotPushed = true;
          }
          setDraggingDim({ id: g.id, type: g.type });
        } else {
          return;
        }
      }
      const pt = screenToSketch(sx, sy);
      if (pt) {
        applyDraggedDimensionPosition(g.id, pt);
      }
    };

    const onWindowPointerUp = (e: PointerEvent) => {
      const g = dimGestureRef.current;
      if (!g || !g.viaContainerCapture || g.pointerId !== e.pointerId) return;
      const rect = container.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const wasDragging = g.isDragging;
      const dimId = g.id;
      dimGestureRef.current = null;
      setDraggingDim(null);
      if (!wasDragging) {
        openDimensionEditorById(dimId, { x: sx, y: sy });
      }
    };

    const onWindowPointerCancel = (e: PointerEvent) => {
      const g = dimGestureRef.current;
      if (!g || !g.viaContainerCapture || g.pointerId !== e.pointerId) return;
      dimGestureRef.current = null;
      setDraggingDim(null);
    };

    container.addEventListener('pointerdown', onContainerPointerDownCapture, true);
    window.addEventListener('pointermove', onWindowPointerMove);
    window.addEventListener('pointerup', onWindowPointerUp);
    window.addEventListener('pointercancel', onWindowPointerCancel);
    return () => {
      container.removeEventListener('pointerdown', onContainerPointerDownCapture, true);
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerCancel);
    };
  }, [
    containerRef,
    isSketching,
    activeTool,
    hitTestDimensionForPointer,
    screenToSketch,
    pushSketchSnapshot,
    applyDraggedDimensionPosition,
    openDimensionEditorById,
  ]);

  // 滑鼠移動處理
  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen') {
      lastPenActiveMsRef.current = performance.now();
    } else if (e.pointerType === 'touch') {
      if (isMultiTouchPassThroughRef.current || activeTouchPointersRef.current.size >= 2) {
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
        return;
      }
    }

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    setCursorScreen({ x: sx, y: sy });
    const pt = screenToSketch(sx, sy);
    if (pt) {
      setCurrentCursor(pt);
    }

    // 1. 檢查是否正處於既有尺寸的短按/拖曳判定中 (位移 >= 6px 才推入快照並啟動拖曳)
    const gesture = dimGestureRef.current;
    if (gesture && !gesture.viaContainerCapture && gesture.pointerId === e.pointerId) {
      if (!gesture.isDragging) {
        if (Math.hypot(sx - gesture.startX, sy - gesture.startY) >= DIMENSION_DRAG_THRESHOLD_PX) {
          gesture.isDragging = true;
          if (!gesture.snapshotPushed) {
            pushSketchSnapshot();
            gesture.snapshotPushed = true;
          }
          setDraggingDim({ id: gesture.id, type: gesture.type });
        } else {
          return;
        }
      }
      if (pt) {
        applyDraggedDimensionPosition(gesture.id, pt);
      }
      return;
    }

    if (draggingDim && pt) {
      applyDraggedDimensionPosition(draggingDim.id, pt);
      return;
    }

    if (activeTool === 'SMART_DIMENSION') {
      // 2. 若處於放置浮動預覽狀態 (isPlacing)
      if (isPlacing) {
        if (target1 && target2 && pt) {
          if (target1.type === 'LINE' && target2.type === 'LINE') {
            const l1 = entities[target1.entityId] as SketchLineEntity | undefined;
            const l2 = entities[target2.entityId] as SketchLineEntity | undefined;
            if (l1 && l2) {
              const { isParallel, isHorizontal, isVertical, dist } = checkLinesParallel(l1, l2);
              if (isParallel) {
                const pType = isHorizontal ? 'DISTANCE_Y' : (isVertical ? 'DISTANCE_X' : 'DISTANCE');
                setPlacingType(pType);
                setStatusMessage(`智慧型尺寸：兩平行線距離 (${dist.toFixed(2)} mm) - 點擊空白處確定放置位置`);
              } else {
                setPlacingType('ANGLE');
                setStatusMessage('智慧型尺寸：角度尺寸 - 點擊空白處確定放置位置');
              }
            }
          } else if (
            (target1.type === 'POINT' && target2.type === 'LINE') ||
            (target1.type === 'LINE' && target2.type === 'POINT')
          ) {
            const pTarget = target1.type === 'POINT' ? target1 : target2;
            const lTarget = target1.type === 'LINE' ? target1 : target2;
            const line = entities[lTarget.entityId] as SketchLineEntity | undefined;
            const p =
              pTarget.point ??
              (pTarget.entityId === 'ORIGIN'
                ? { x: 0, y: 0 }
                : entities[pTarget.entityId]?.type === 'POINT'
                ? (entities[pTarget.entityId] as { position: Point2D }).position
                : null);
            if (line && p) {
              const dx = line.end.x - line.start.x;
              const dy = line.end.y - line.start.y;
              const len = Math.hypot(dx, dy) || 1;
              const dist = Math.abs((p.x - line.start.x) * dy - (p.y - line.start.y) * dx) / len;
              setPlacingType('DISTANCE');
              setStatusMessage(`智慧型尺寸：點至線段距離 (${dist.toFixed(2)} mm) - 點擊空白處確認放置`);
            }
          } else {
            const pt1 =
              target1.point ??
              (target1.entityId === 'ORIGIN'
                ? { x: 0, y: 0 }
                : entities[target1.entityId]?.type === 'POINT'
                ? (entities[target1.entityId] as { position: Point2D }).position
                : null);
            const pt2 =
              target2.point ??
              (target2.entityId === 'ORIGIN'
                ? { x: 0, y: 0 }
                : entities[target2.entityId]?.type === 'POINT'
                ? (entities[target2.entityId] as { position: Point2D }).position
                : null);
            if (pt1 && pt2) {
              const inferred = inferLinearPlacementType(pt1, pt2, pt);
              setPlacingType(inferred);
              if (inferred === 'DISTANCE_X') {
                setStatusMessage(
                  `智慧型尺寸：水平距離 (${Math.abs(pt2.x - pt1.x).toFixed(2)} mm) - 點擊確定放置位置`
                );
              } else if (inferred === 'DISTANCE_Y') {
                setStatusMessage(
                  `智慧型尺寸：垂直距離 (${Math.abs(pt2.y - pt1.y).toFixed(2)} mm) - 點擊確定放置位置`
                );
              } else {
                setStatusMessage(
                  `智慧型尺寸：對齊直線距離 (${Math.hypot(pt2.x - pt1.x, pt2.y - pt1.y).toFixed(2)} mm) - 點擊確定放置位置`
                );
              }
            }
          }
        } else if (target1 && !target2 && target1.type === 'LINE' && pt) {
          // 單一直線 3 模態判斷 (水平 DISTANCE_X, 垂直 DISTANCE_Y, 對齊 DISTANCE)
          const line = entities[target1.entityId] as SketchLineEntity | undefined;
          if (line) {
            const dx = Math.abs(line.end.x - line.start.x);
            const dy = Math.abs(line.end.y - line.start.y);

            if (dy > 0.5 && dx > 0.5) {
              const inferred = inferLinearPlacementType(line.start, line.end, pt);
              setPlacingType(inferred);
              if (inferred === 'DISTANCE_X') {
                setStatusMessage(`智慧型尺寸：水平距離 (${dx.toFixed(2)} mm) - 點擊空白處確認放置`);
              } else if (inferred === 'DISTANCE_Y') {
                setStatusMessage(`智慧型尺寸：垂直距離 (${dy.toFixed(2)} mm) - 點擊空白處確認放置`);
              } else {
                setStatusMessage(
                  `智慧型尺寸：對齊長度 (${Math.hypot(dx, dy).toFixed(2)} mm) - 點擊空白處確認放置`
                );
              }
            } else {
              setPlacingType('DISTANCE');
              setStatusMessage(
                `智慧型尺寸：線段長度 (${Math.hypot(dx, dy).toFixed(2)} mm) - 點擊空白處確認放置`
              );
            }
          }
        }
        return;
      }

      // 3. 常態尋找懸停目標
      const hover = findHoverTarget(sx, sy, e.pointerType);
      setHoverTarget(hover);
    }
  };

  // 滑鼠單擊事件：標註邏輯狀態機
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'pen') {
      lastPenActiveMsRef.current = performance.now();
    } else if (e.pointerType === 'touch') {
      activeTouchPointersRef.current.add(e.pointerId);
      if (activeTouchPointersRef.current.size >= 2) {
        isMultiTouchPassThroughRef.current = true;
        activeTouchPointersRef.current.forEach((pid) => {
          try {
            e.currentTarget.releasePointerCapture(pid);
          } catch {}
        });
        setDraggingDim(null);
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

    if (e.button !== 0) return; // 僅處理滑鼠左鍵

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const pt = screenToSketch(sx, sy);

    // 0. 優先檢查是否點在既有尺寸標籤或尺寸線/弧線上：
    // 先進入短按／拖曳分流（移動 < 6px 放開開啟修改彈窗；>= 6px 才推快照並拖曳位置）
    if (!isPlacing && !target1) {
      const hitExisting = hitTestDimensionForPointer(sx, sy, e.pointerType);
      if (hitExisting) {
        dimGestureRef.current = {
          pointerId: e.pointerId,
          id: hitExisting.constraintId,
          type: hitExisting.type,
          startX: sx,
          startY: sy,
          isDragging: false,
          snapshotPushed: false,
          viaContainerCapture: false,
        };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {}
        return;
      }
    }

    if (activeTool === 'SMART_DIMENSION') {
      const currentTarget = findHoverTarget(sx, sy, e.pointerType);

      // 若已選定兩個目標進入放置狀態，點擊一律執行放置（避免附近圖元吃掉點擊而無反應）
      const canSelectSecondTarget = !target2;
      const isSameEntityRef =
        !currentTarget ||
        !target1 ||
        (currentTarget.entityId === target1.entityId &&
          (currentTarget.subIndex === undefined ||
            target1.subIndex === undefined ||
            currentTarget.subIndex === target1.subIndex));

      let isCoincidentPoint = false;
      if (!isSameEntityRef && target1 && currentTarget && target1.type === 'POINT' && currentTarget.type === 'POINT') {
        const p1 = resolveTargetCoords(target1, entities);
        const p2 = resolveTargetCoords(currentTarget, entities);
        if (p1 && p2 && Math.hypot(p1.x - p2.x, p1.y - p2.y) <= 1e-4) {
          isCoincidentPoint = true;
        }
      }

      if (canSelectSecondTarget && !isSameEntityRef && isCoincidentPoint) {
        setStatusMessage('智慧型尺寸：與第一點重合，請點選其他參照點或線段');
        return;
      }

      const isDifferentTarget = canSelectSecondTarget && !isSameEntityRef && !isCoincidentPoint;

      if (isDifferentTarget) {
        if (target1.type === 'LINE' && currentTarget.type === 'LINE') {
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
          return;
        }
        if (
          (target1.type === 'CIRCLE' || target1.type === 'ARC') &&
          (currentTarget.type === 'CIRCLE' || currentTarget.type === 'ARC')
        ) {
          setTarget2(currentTarget);
          setIsPlacing(true);
          setPlacingType('DISTANCE');
          setStatusMessage(
            getDimensionPlacementPrompt('TWO_CIRCLES', isTabletLayout(useUIStore.getState().layoutMode))
          );
          return;
        }
        if (
          (target1.type === 'POINT' || target1.type === 'LINE' || target1.type === 'CIRCLE' || target1.type === 'ARC') &&
          (currentTarget.type === 'POINT' || currentTarget.type === 'LINE' || currentTarget.type === 'CIRCLE' || currentTarget.type === 'ARC')
        ) {
          setTarget2(currentTarget);
          setIsPlacing(true);
          setStatusMessage(
            getDimensionPlacementPrompt('DIRECTIONAL', isTabletLayout(useUIStore.getState().layoutMode))
          );
          return;
        }
      }

      // 階段 A：浮動放置狀態中點擊空白處 -> 確定放置位置與尺寸並彈出修改視窗
      if (isPlacing && target1 && pt) {
        const handled = handleDimensionPlacement({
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
        });
        if (handled) return;
      }

      // 階段 B：初次點選目標
      if (!isPlacing) {
        if (!target1) {
          if (currentTarget) {
            setTarget1(currentTarget);
            if (
              currentTarget.type === 'CIRCLE' ||
              currentTarget.type === 'ARC' ||
              currentTarget.type === 'SLOT' ||
              currentTarget.type === 'LINE'
            ) {
              setIsPlacing(true);
              setStatusMessage(
                getDimensionPlacementPrompt('SINGLE', isTabletLayout(useUIStore.getState().layoutMode))
              );
            } else {
              // 點目標 (POINT、端點 subIndex: 0|1、圓心 subIndex: 2、原點 'ORIGIN')
              // 嚴格鎖定兩點標註狀態機：嚴禁進入 isPlacing = true 放置狀態！
              setIsPlacing(false);
              setStatusMessage('智慧型尺寸：已選取第一點，請點擊第二個參照點或線段');
            }
          }
        } else {
          // target1 已經選定為點目標，若使用者在空白處點擊，維持提示不誤切換
          setStatusMessage('智慧型尺寸：已選取第一點，請點擊第二個參照點或線段');
        }
      }
    }
  };

  // 放開滑鼠/觸控按鈕：位移 < 6px 短按開啟數值編輯，>= 6px 結束尺寸拖曳
  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch') {
      activeTouchPointersRef.current.delete(e.pointerId);
      if (isMultiTouchPassThroughRef.current) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {}
        dimGestureRef.current = null;
        if (activeTouchPointersRef.current.size === 0) {
          isMultiTouchPassThroughRef.current = false;
        }
        return;
      }
    }
    const gesture = dimGestureRef.current;
    if (gesture && !gesture.viaContainerCapture && gesture.pointerId === e.pointerId) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      const wasDragging = gesture.isDragging;
      const dimId = gesture.id;
      dimGestureRef.current = null;
      setDraggingDim(null);
      if (!wasDragging) {
        if (performance.now() - lastEditorCloseAtRef.current < 350) {
          return;
        }
        const canvas = canvasRef.current;
        const rect = canvas?.getBoundingClientRect();
        const sx = rect ? e.clientX - rect.left : gesture.startX;
        const sy = rect ? e.clientY - rect.top : gesture.startY;
        openDimensionEditorById(dimId, { x: sx, y: sy });
      }
      return;
    }
    if (draggingDim) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {}
      setDraggingDim(null);
    }
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerType === 'touch') {
      activeTouchPointersRef.current.delete(e.pointerId);
    }
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
    dimGestureRef.current = null;
    if (draggingDim) {
      setDraggingDim(null);
    }
    if (activeTouchPointersRef.current.size === 0) {
      isMultiTouchPassThroughRef.current = false;
    }
  };

  // 雙擊事件：檢查是否雙擊在現存尺寸標註徽章上，觸發修改視窗
  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    for (const b of badgeRectsRef.current) {
      if (sx >= b.x && sx <= b.x + b.width && sy >= b.y && sy <= b.y + b.height) {
        openDimensionInput({
          constraintId: b.constraintId,
          initialValue: b.value,
          unit: b.unit,
          screenPosition: { x: sx, y: sy },
          isNew: false,
        });
        return;
      }
    }
  };

  // 右鍵單擊：取消當前尺寸標註流程
  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    if (target1 || isPlacing) {
      setTarget1(null);
      setTarget2(null);
      setIsPlacing(false);
      setPlacingType(null);
      setStatusMessage('已取消尺寸標註');
    }
  };

  // Canvas 2D 尺寸繪圖管線
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !camera) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, dimensions.width, dimensions.height);
    badgeRectsRef.current = [];
    dimensionHitsRef.current = [];

    // 1. 繪製所有現存持久化尺寸標註
    drawExistingDimensions(
      ctx,
      entities,
      constraints,
      sketchToScreen,
      badgeRectsRef.current,
      effectiveOffsets,
      dimensionHitsRef.current,
      effectiveAngles
    );

    // 2. 繪製進行中之目標高亮與動態尺寸橡皮筋預覽
    if (activeTool === 'SMART_DIMENSION') {
      // 繪製所有圓形與圓弧的圓心十字標記 (直徑 6px) - DEF-36
      ctx.save();
      ctx.lineWidth = 1.2;
      for (const ent of Object.values(entities)) {
        if (ent.type === 'CIRCLE' || ent.type === 'ARC') {
          const c = ent as SketchCircleEntity | SketchArcEntity;
          const cScr = sketchToScreen(c.center);
          if (cScr) {
            const isHovered =
              hoverTarget?.entityId === c.id && hoverTarget?.subIndex === 2;
            const isSelected =
              (target1?.entityId === c.id && target1?.subIndex === 2) ||
              (target2?.entityId === c.id && target2?.subIndex === 2);

            ctx.strokeStyle = isSelected
              ? '#3b82f6'
              : isHovered
              ? '#f59e0b'
              : '#94a3b8';
            ctx.beginPath();
            ctx.moveTo(cScr.x - 3, cScr.y);
            ctx.lineTo(cScr.x + 3, cScr.y);
            ctx.moveTo(cScr.x, cScr.y - 3);
            ctx.lineTo(cScr.x, cScr.y + 3);
            ctx.stroke();
          }
        }
      }
      ctx.restore();

      if (hoverTarget) {
        drawTargetHighlight(ctx, hoverTarget, entities, sketchToScreen);
      }
      if (target1) {
        drawTargetHighlight(ctx, target1, entities, sketchToScreen, true);
        if (target2) {
          drawTargetHighlight(ctx, target2, entities, sketchToScreen, true);
        }
        if (cursorScreen && currentCursor) {
          drawDimensionPreview(
            ctx,
            target1,
            target2,
            currentCursor,
            cursorScreen,
            entities,
            sketchToScreen,
            placingType
          );
        }
      }
    }
  }, [
    dimensions,
    camera,
    effectivePlane,
    entities,
    constraints,
    activeTool,
    target1,
    target2,
    isPlacing,
    placingType,
    hoverTarget,
    cursorScreen,
    currentCursor,
    dimensionOffsets,
    effectiveOffsets,
    effectiveAngles,
    sketchToScreen,
    cameraVersion,
  ]);

  return {
    canvasRef,
    dimensions,
    activeTool,
    isHoveringDimension,
    draggingDim,
    isPlacing,
    handlePointerMove,
    handlePointerDown,
    handlePointerUp,
    handlePointerCancel,
    handleDoubleClick,
    handleContextMenu,
    isSketching,
  };
}
