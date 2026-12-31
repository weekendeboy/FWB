import React, { useRef, useCallback, useEffect } from 'react';
import * as THREE from 'three';
import {
  computeWorldPickThreshold,
} from '../SelectionRaycaster';
import { DatumGeometryRenderer } from '../scene/DatumGeometryRenderer';
import { ContourRegionOverlay } from '../scene/ContourRegionOverlay';
import {
  VariableFilletOverlay,
} from '../scene/VariableFilletOverlay';
import {
  TransformDraggerGizmo,
  TransformGizmoHUDState,
  getTransformGizmoExternalState,
  emitMoveBodyGizmoChange,
  emitSingleAxisGizmoChange,
  cleanZeroNumber,
} from '../scene/TransformDraggerGizmo';
import { BoxSelectionState } from '../BoxSelectionOverlay';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { Matrix4x4, Vector3D } from '../../types/math';
import type { useContextToolbarState } from './useContextToolbarState';
import type { ViewportController as OrbitController } from '../ViewportController';
import type { SelectionRaycaster as RaycasterManager } from '../SelectionRaycaster';
import type { CoordinateGizmo } from '../CoordinateGizmo';
import type { PreviewMeshRenderer } from '../PreviewMeshRenderer';
import type { DatumPlaneRenderer } from '../DatumPlaneRenderer';
import type { ModelMeshGroup } from '../RenderPipeline';
import type { AssemblyRenderer } from '../AssemblyRenderer';
import type { AssemblyDragController } from '../AssemblyDragController';
import type { SectionViewManager } from '../SectionViewManager';
import { assemblyController } from '../../utils/assemblyController';
import {
  executeViewportClickAndBoxSelect,
  getEffectiveSelectionMode,
} from '../interaction/viewportPointerUpHandler';
import {
  LONG_PRESS_DELAY_MS,
  MATE_TOUCH_DRAG_THRESHOLD_PX,
  MOUSE_DRAG_THRESHOLD_PX,
  TOUCH_DRAG_THRESHOLD_PX,
  clampContextToolbarPosition,
  getDragThresholdPx,
  getPickPixelRadius,
  shouldRejectPalmTouch,
} from '../interaction/touchGestureState';
import { isTabletLayout } from '../../utils/deviceProfile';
import { extractSketchPlaneFromMeshFace } from '../../utils/sketchPlaneMath';
import { computeMeshSubShapeSelectionMetadata } from '../raycast/subShapeFingerprint';
import { resolveSolidKeyFromFaceIndex } from '../SelectionRaycaster';
import type { MeshSolidSubRange } from '../../types/worker-rpc';
import type { TopoSubShapeRef } from '../../types/tnp';
import { logFacePickDiag } from '../interaction/facePickDiagnostics';

type ContextToolbarSetter = ReturnType<typeof useContextToolbarState>['setContextToolbarState'];

export interface UseViewportPointerInteractionParams {
  containerRef: React.RefObject<HTMLDivElement | null>;
  cameraRef: React.MutableRefObject<THREE.PerspectiveCamera | null>;
  controllerRef: React.MutableRefObject<OrbitController | null>;
  gizmoRef: React.MutableRefObject<CoordinateGizmo | null>;
  raycasterRef: React.MutableRefObject<RaycasterManager | null>;
  previewRendererRef: React.MutableRefObject<PreviewMeshRenderer | null>;
  datumPlaneRendererRef: React.MutableRefObject<DatumPlaneRenderer | null>;
  datumGeometryRendererRef: React.MutableRefObject<DatumGeometryRenderer | null>;
  contourRegionOverlayRef: React.MutableRefObject<ContourRegionOverlay | null>;
  variableFilletOverlayRef: React.MutableRefObject<VariableFilletOverlay | null>;
  isSketching: boolean;
  modelGroupsRef: React.MutableRefObject<Map<string, ModelMeshGroup>>;
  transformGizmoRef: React.MutableRefObject<TransformDraggerGizmo | null>;
  assemblyRendererRef?: React.MutableRefObject<AssemblyRenderer | null>;
  assemblyDragRef?: React.MutableRefObject<AssemblyDragController | null>;
  sectionViewManagerRef?: React.MutableRefObject<SectionViewManager | null>;
  gizmoDragSnapshotRef: React.MutableRefObject<GizmoDragSnapshot | null>;
  selectionMode: ReturnType<typeof useCadStore.getState>['selectionMode'];
  select: ReturnType<typeof useCadStore.getState>['select'];
  onMeshSelect?: (pickedId: string, subIndex?: number) => void;
  setStatusCoordinates: ReturnType<typeof useUIStore.getState>['setStatusCoordinates'];
  setContextToolbarState: ContextToolbarSetter;
  setBoxSelection: React.Dispatch<React.SetStateAction<BoxSelectionState>>;
  setGizmoHudState: React.Dispatch<React.SetStateAction<TransformGizmoHUDState>>;
  setIsGizmoHovered: React.Dispatch<React.SetStateAction<boolean>>;
}

export type GizmoDragSnapshot =

    | {
        mode: 'MOVE_BODY';
        pivot: THREE.Vector3;
        startTranslation: THREE.Vector3;
        startQuat: THREE.Quaternion;
        lastTranslation: Vector3D;
        lastEulerDeg: Vector3D;
      }
    | {
        mode: 'SINGLE_AXIS';
        featureType: 'PAD' | 'POCKET' | 'DATUM_PLANE';
        origin: THREE.Vector3;
        direction: THREE.Vector3;
        startValue: number;
        minValue: number;
        isSymmetric: boolean;
        lastValue: number;
        lastEmitTime: number;
      }
    | {
        mode: 'ASSEMBLY';
        instanceId: string;
        partDocumentId: string;
        startPos: THREE.Vector3;
        startQuat: THREE.Quaternion;
        startScale: THREE.Vector3;
      }
    | null;

export function useViewportPointerInteraction({
  containerRef,
  cameraRef,
  controllerRef,
  gizmoRef,
  raycasterRef,
  previewRendererRef,
  datumPlaneRendererRef,
  datumGeometryRendererRef,
  contourRegionOverlayRef,
  variableFilletOverlayRef,
  isSketching,
  modelGroupsRef,
  transformGizmoRef,
  assemblyRendererRef,
  assemblyDragRef,
  sectionViewManagerRef,
  gizmoDragSnapshotRef,
  selectionMode,
  select,
  onMeshSelect,
  setStatusCoordinates,
  setContextToolbarState,
  setBoxSelection,
  setGizmoHudState,
  setIsGizmoHovered,
}: UseViewportPointerInteractionParams) {
  // 框選狀態追蹤
  const isMouseDownRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const hasMovedRef = useRef(false);

  // 平板觸控與觸控筆狀態追蹤（防掌壓、多指互斥、長按快顯）
  const activeTouchPointersRef = useRef<Set<number>>(new Set());
  const touchPointerGenRef = useRef<Map<number, number>>(new Map());
  const touchPointerSeqRef = useRef<number>(0);
  const activePrimaryPointerIdRef = useRef<number | null>(null);
  const globalCleanupTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const lastPenActiveAtRef = useRef<number>(-Infinity);
  const dragThresholdRef = useRef<number>(MOUSE_DRAG_THRESHOLD_PX);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressTriggeredRef = useRef<boolean>(false);

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const clearGlobalCleanupTimers = useCallback(() => {
    globalCleanupTimersRef.current.forEach((timerId) => clearTimeout(timerId));
    globalCleanupTimersRef.current.clear();
  }, []);

  // 全域觸控指標清理（macrotask 兜底）：
  // 嚴禁使用 queueMicrotask！在 window capture 階段呼叫 queueMicrotask 會在同一事件傳遞到
  // React 氣泡階段 onPointerUp 前就先清空 isMouseDownRef，導致所有觸控單擊靜默早退。
  // 改以 setTimeout(..., 0) 搭配世代序號檢查：讓 React onPointerUp 完整同步執行完畢，
  // 僅在觸控放開於視埠外或被子層 stopPropagation 吞掉時才回收殘留 pointerId。
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleGlobalPointerEnd = (ev: PointerEvent) => {
      if (ev.pointerType !== 'touch') return;
      const pid = ev.pointerId;
      const capturedGen = touchPointerGenRef.current.get(pid);
      if (capturedGen === undefined) return;
      const timerId = setTimeout(() => {
        globalCleanupTimersRef.current.delete(timerId);
        if (touchPointerGenRef.current.get(pid) !== capturedGen) return;
        touchPointerGenRef.current.delete(pid);
        activeTouchPointersRef.current.delete(pid);
        if (
          activePrimaryPointerIdRef.current === pid &&
          activeTouchPointersRef.current.size === 0 &&
          isMouseDownRef.current
        ) {
          activePrimaryPointerIdRef.current = null;
          isMouseDownRef.current = false;
          dragStartRef.current = null;
          hasMovedRef.current = false;
        }
      }, 0);
      globalCleanupTimersRef.current.add(timerId);
    };
    const handleResetAllTouch = () => {
      clearGlobalCleanupTimers();
      activeTouchPointersRef.current.clear();
      touchPointerGenRef.current.clear();
      activePrimaryPointerIdRef.current = null;
      isMouseDownRef.current = false;
      dragStartRef.current = null;
      hasMovedRef.current = false;
      clearLongPressTimer();
    };
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        handleResetAllTouch();
      }
    };
    window.addEventListener('pointerup', handleGlobalPointerEnd, true);
    window.addEventListener('pointercancel', handleGlobalPointerEnd, true);
    window.addEventListener('blur', handleResetAllTouch);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pointerup', handleGlobalPointerEnd, true);
      window.removeEventListener('pointercancel', handleGlobalPointerEnd, true);
      window.removeEventListener('blur', handleResetAllTouch);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearGlobalCleanupTimers();
    };
  }, [clearLongPressTimer, clearGlobalCleanupTimers]);

  // 切換進入／退出 2D 草圖時強制清空 3D 視埠觸控追蹤表
  useEffect(() => {
    clearGlobalCleanupTimers();
    activeTouchPointersRef.current.clear();
    touchPointerGenRef.current.clear();
    activePrimaryPointerIdRef.current = null;
    isMouseDownRef.current = false;
    dragStartRef.current = null;
    hasMovedRef.current = false;
    clearLongPressTimer();
  }, [isSketching, clearLongPressTimer, clearGlobalCleanupTimers]);

  const cancelPendingBoxSelection = useCallback(() => {
    isMouseDownRef.current = false;
    activePrimaryPointerIdRef.current = null;
    dragStartRef.current = null;
    hasMovedRef.current = false;
    setBoxSelection((prev) =>
      prev.isActive
        ? { isActive: false, startX: 0, startY: 0, currentX: 0, currentY: 0 }
        : prev
    );
  }, [setBoxSelection]);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
      clearGlobalCleanupTimers();
    };
  }, [clearLongPressTimer, clearGlobalCleanupTimers]);

  // 滑鼠移動：射線求交懸停高亮與座標更新
  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType === 'pen') {
        lastPenActiveAtRef.current = performance.now();
      }
      if (useSketchStore.getState().isSketching) {
        clearLongPressTimer();
        raycasterRef.current?.clearHighlight();
        return;
      }
      if (
        controllerRef.current?.isOrbiting ||
        controllerRef.current?.isPanning ||
        controllerRef.current?.isTouchNavigating
      ) {
        clearLongPressTimer();
        cancelPendingBoxSelection();
        raycasterRef.current?.clearHighlight();
        return;
      }
      const activeCam = controllerRef.current?.activeCamera ?? cameraRef.current;
      if (!containerRef.current || !activeCam) return;
      const rect = containerRef.current.getBoundingClientRect();

      // 0a. 若正在進行組合件 60 FPS Soft-Target 拖曳 (零 React 重繪)
      if (assemblyDragRef?.current?.isDragging()) {
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        const mouseNDC = new THREE.Vector2(
          (localX / rect.width) * 2 - 1,
          -(localY / rect.height) * 2 + 1
        );
        assemblyDragRef.current.updateDrag(mouseNDC, activeCam);
        return;
      }

      // 0. 若正在拖曳 TransformDraggerGizmo，以 60 FPS 即時更新預覽矩陣與 HUD 數值標尺
      const transformGizmo = transformGizmoRef.current;
      if (transformGizmo?.isDragging()) {
        const localX = e.clientX - rect.left;
        const localY = e.clientY - rect.top;
        const mouseNDC = new THREE.Vector2(
          (localX / rect.width) * 2 - 1,
          -(localY / rect.height) * 2 + 1
        );
        const update = transformGizmo.updateDrag(
          mouseNDC,
          activeCam,
          { shiftKey: e.shiftKey, altKey: e.altKey },
          { x: localX, y: localY }
        );
        const snap = gizmoDragSnapshotRef.current;
        if (update && snap) {
          setGizmoHudState(update.hud);
          if (snap.mode === 'MOVE_BODY') {
            const tNew = snap.startTranslation.clone().add(update.deltaTranslation);
            const qNew = new THREE.Quaternion().multiplyQuaternions(
              update.deltaRotation,
              snap.startQuat
            );
            const eulerRad = new THREE.Euler().setFromQuaternion(qNew, 'XYZ');
            const eulerDeg: Vector3D = {
              x: cleanZeroNumber(Math.round(THREE.MathUtils.radToDeg(eulerRad.x) * 1000) / 1000),
              y: cleanZeroNumber(Math.round(THREE.MathUtils.radToDeg(eulerRad.y) * 1000) / 1000),
              z: cleanZeroNumber(Math.round(THREE.MathUtils.radToDeg(eulerRad.z) * 1000) / 1000),
            };
            const tVec: Vector3D = {
              x: cleanZeroNumber(Math.round(tNew.x * 1000) / 1000),
              y: cleanZeroNumber(Math.round(tNew.y * 1000) / 1000),
              z: cleanZeroNumber(Math.round(tNew.z * 1000) / 1000),
            };
            snap.lastTranslation = tVec;
            snap.lastEulerDeg = eulerDeg;

            // 移動 Gizmo 至最新姿態
            const gizmoWorldPos: Vector3D = {
              x: snap.pivot.x + tNew.x,
              y: snap.pivot.y + tNew.y,
              z: snap.pivot.z + tNew.z,
            };
            transformGizmo.setFull6DOFMode(gizmoWorldPos, qNew);
            transformGizmo.updateScale(activeCam, rect.height);

            // 60 FPS 即時對 PreviewMeshRenderer 套用相對變換矩陣（零 Worker 延遲）
            const p0 = snap.pivot.clone().add(snap.startTranslation);
            const rotatedP0 = p0.clone().applyQuaternion(update.deltaRotation);
            const previewPos = p0.clone().add(update.deltaTranslation).sub(rotatedP0);
            previewRendererRef.current?.setTransform(previewPos, update.deltaRotation);

            emitMoveBodyGizmoChange({
              translation: tVec,
              rotationEulerDeg: eulerDeg,
              isFinal: false,
            });
          } else if (snap.mode === 'SINGLE_AXIS') {
            const deltaScale = snap.isSymmetric ? 2 : 1;
            const nextVal = Math.max(
              snap.minValue,
              cleanZeroNumber(
                Math.round((snap.startValue + update.scalarDelta * deltaScale) * 1000) / 1000
              )
            );
            snap.lastValue = nextVal;
            const tipOffset = snap.isSymmetric ? nextVal / 2 : nextVal;
            transformGizmo.setSingleAxisMode(
              {
                x: snap.origin.x + snap.direction.x * tipOffset,
                y: snap.origin.y + snap.direction.y * tipOffset,
                z: snap.origin.z + snap.direction.z * tipOffset,
              },
              { x: snap.direction.x, y: snap.direction.y, z: snap.direction.z }
            );
            transformGizmo.updateScale(activeCam, rect.height);

            const now = performance.now();
            const minInterval = snap.featureType === 'DATUM_PLANE' ? 0 : 80;
            if (now - snap.lastEmitTime >= minInterval) {
              snap.lastEmitTime = now;
              emitSingleAxisGizmoChange({
                featureType: snap.featureType,
                value: nextVal,
                isFinal: false,
              });
            }
          } else if (snap.mode === 'ASSEMBLY') {
            const newPos = snap.startPos.clone().add(update.deltaTranslation);
            const newQuat = new THREE.Quaternion().multiplyQuaternions(
              update.deltaRotation,
              snap.startQuat
            );
            const mat4 = new THREE.Matrix4().compose(newPos, newQuat, snap.startScale);
            const arr = mat4.toArray();
            const matrix16: Matrix4x4 = [
              arr[0], arr[1], arr[2], arr[3],
              arr[4], arr[5], arr[6], arr[7],
              arr[8], arr[9], arr[10], arr[11],
              arr[12], arr[13], arr[14], arr[15],
            ];
            transformGizmo.setFull6DOFMode(
              { x: newPos.x, y: newPos.y, z: newPos.z },
              newQuat
            );
            transformGizmo.updateScale(activeCam, rect.height);

            const targetGroup =
              assemblyRendererRef?.current?.getInstanceObject(snap.instanceId) ??
              modelGroupsRef.current.get(snap.instanceId) ??
              modelGroupsRef.current.get(snap.partDocumentId);
            if (targetGroup) {
              targetGroup.position.copy(newPos);
              targetGroup.quaternion.copy(newQuat);
              targetGroup.updateMatrixWorld(true);
            }
            useAssemblyStore.getState().updateInstanceTransform(snap.instanceId, matrix16);
          }
        }
        return;
      }

      // 處理觸控移動：雙指導覽或預設模式下不啟動框選，超過 10px 取消長按
      if (e.pointerType === 'touch') {
        const activeTouchCount = Math.max(
          activeTouchPointersRef.current.size,
          controllerRef.current?.getActiveTouchCount() ?? 0
        );
        if (activeTouchCount >= 2 || controllerRef.current?.isTouchNavigating) {
          clearLongPressTimer();
          cancelPendingBoxSelection();
          return;
        }
        if (dragStartRef.current) {
          const dx = e.clientX - rect.left - dragStartRef.current.x;
          const dy = e.clientY - rect.top - dragStartRef.current.y;
          if (Math.hypot(dx, dy) >= TOUCH_DRAG_THRESHOLD_PX) {
            clearLongPressTimer();
          }
        }
        const uiState = useUIStore.getState();
        if (
          shouldRejectPalmTouch({
            pointerType: e.pointerType,
            activeTouchCount,
            inputPreference: uiState.inputPreference,
            nowMs: performance.now(),
            lastPenActiveMs: lastPenActiveAtRef.current,
          })
        ) {
          clearLongPressTimer();
          cancelPendingBoxSelection();
          return;
        }
        if (!uiState.isBoxSelectMode) {
          return;
        }
      }

      // 處理框選進行中 (依指標類型套用防手震位移閾值：滑鼠 4px、筆 5px、觸控 10px；
      // 單面拾取模式【選草圖平面／測量／組裝 Mate】嚴禁劫持為藍綠框選)
      if (isMouseDownRef.current && dragStartRef.current) {
        const uiForMove = useUIStore.getState();
        const asmForMove = useAssemblyStore.getState();
        const isSingleFacePicking =
          uiForMove.isWaitingForSketchPlane ||
          uiForMove.activeDialog === 'MEASURE' ||
          (asmForMove.isAssemblyMode &&
            (uiForMove.activePropertyManager?.data?.assemblyPanel === 'MATE' ||
              asmForMove.rebindMateContext !== null));
        const dx = e.clientX - rect.left - dragStartRef.current.x;
        const dy = e.clientY - rect.top - dragStartRef.current.y;
        const dist = Math.hypot(dx, dy);
        if (isSingleFacePicking) {
          // 單面拾取模式不啟動框選，僅在大位移拖曳（>= 24px）時取消誤判為點擊
          if (dist >= MATE_TOUCH_DRAG_THRESHOLD_PX * 1.5) {
            clearLongPressTimer();
            hasMovedRef.current = true;
            logFacePickDiag({
              stage: 'pointermove',
              pointerType: e.pointerType,
              pointerId: e.pointerId,
              hasMoved: true,
              selectionMode,
              isWaitingForSketchPlane: uiForMove.isWaitingForSketchPlane,
              isMeasuring: uiForMove.activeDialog === 'MEASURE',
              isAssemblyMode: asmForMove.isAssemblyMode,
              isMatePicking:
                asmForMove.isAssemblyMode &&
                (uiForMove.activePropertyManager?.data?.assemblyPanel === 'MATE' ||
                  asmForMove.rebindMateContext !== null),
              earlyReturnReason: 'single_face_pick_drag_exceeded_24px',
            });
          }
          return;
        }
        if (dist >= dragThresholdRef.current) {
          clearLongPressTimer();
          hasMovedRef.current = true;
          setContextToolbarState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
          setBoxSelection({
            isActive: true,
            startX: dragStartRef.current.x,
            startY: dragStartRef.current.y,
            currentX: e.clientX - rect.left,
            currentY: e.clientY - rect.top,
          });
        }
        return;
      }

      // 常規滑鼠懸停：計算正規化座標 (NDC)
      const mouseNDC = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );

      // 優先檢查 TransformDraggerGizmo 懸停高亮
      const gizmoHover = transformGizmo?.updateHover(mouseNDC, activeCam) ?? null;
      if (gizmoHover !== null) {
        setIsGizmoHovered(true);
        raycasterRef.current?.clearHighlight();
        datumGeometryRendererRef.current?.setHoveredId(null);
        datumPlaneRendererRef.current?.setHoveredPlaneId(null);
        return;
      }
      setIsGizmoHovered(false);

      const isWaiting = useUIStore.getState().isWaitingForSketchPlane;
      const activeProp = useUIStore.getState().activePropertyManager;
      const isPickingScopeSolid = useCadStore.getState().isPickingScopeSolid;
      const effectiveMode = getEffectiveSelectionMode(
        selectionMode,
        isWaiting,
        activeProp?.featureType,
        isPickingScopeSolid
      );

      // 組合件模式：兩階段 World AABB -> MeshBVH 懸停拾取
      if (useAssemblyStore.getState().isAssemblyMode && assemblyRendererRef?.current) {
        const asmHit = assemblyRendererRef.current.raycast(
          mouseNDC,
          activeCam,
          effectiveMode,
          rect.height
        );
        assemblyRendererRef.current.setHoverHit(asmHit);
        raycasterRef.current?.clearHighlight();
        return;
      }

      const groups = Array.from(modelGroupsRef.current.values());
      let hit = raycasterRef.current?.castRay(
        mouseNDC,
        activeCam,
        groups,
        effectiveMode,
        rect.height
      );
      if (
        !hit &&
        (activeProp?.featureType === 'LINEAR_PATTERN' ||
          activeProp?.featureType === 'CIRCULAR_PATTERN')
      ) {
        hit = raycasterRef.current?.castRay(
          mouseNDC,
          activeCam,
          groups,
          'FACE',
          rect.height
        );
      }

      // 基準面與參考基準幾何射線求交與懸停高亮
      const threeRaycaster = new THREE.Raycaster();
      threeRaycaster.setFromCamera(mouseNDC, activeCam);

      // 共用草圖閉合區域覆蓋層 60 FPS 懸停高亮判定
      if (!isSketching && useCadStore.getState().isContourPickingActive) {
        const contourHit = contourRegionOverlayRef.current?.raycast(threeRaycaster.ray) ?? null;
        if (contourHit) {
          if (useCadStore.getState().hoveredContourId !== contourHit.id) {
            useCadStore.getState().setHoveredContourId(contourHit.id);
          }
          raycasterRef.current?.clearHighlight();
          datumGeometryRendererRef.current?.setHoveredId(null);
          datumPlaneRendererRef.current?.setHoveredPlaneId(null);
          setStatusCoordinates({
            x: Math.round(contourHit.interiorPoint.x * 100) / 100,
            y: Math.round(contourHit.interiorPoint.y * 100) / 100,
            z: 0,
          });
          return;
        } else if (useCadStore.getState().hoveredContourId !== null) {
          useCadStore.getState().setHoveredContourId(null);
        }
      }

      const datumHit = datumPlaneRendererRef.current?.raycast(threeRaycaster);
      const pickRefDist = hit?.point ?? controllerRef.current?.target ?? new THREE.Vector3(0, 0, 0);
      const geoLineTol = computeWorldPickThreshold(activeCam, pickRefDist, 7, rect.height);
      const geoPointTol = computeWorldPickThreshold(activeCam, pickRefDist, 9, rect.height);
      const datumGeoHit = datumGeometryRendererRef.current?.raycast(
        threeRaycaster,
        geoLineTol,
        geoPointTol
      );

      const isDatumGeoHit = Boolean(
        datumGeoHit && (!hit || (hit.distance !== undefined && datumGeoHit.distance <= hit.distance + geoLineTol))
      );
      const isDatumHit = Boolean(
        !isDatumGeoHit &&
        datumHit &&
        (!hit || (hit.distance !== undefined && datumHit.distance < hit.distance))
      );

      if (isDatumGeoHit && datumGeoHit) {
        datumGeometryRendererRef.current?.setHoveredId(datumGeoHit.subRefId ?? datumGeoHit.featureId);
        datumPlaneRendererRef.current?.setHoveredPlaneId(null);
        raycasterRef.current?.clearHighlight();
        setStatusCoordinates({
          x: Math.round(datumGeoHit.point.x * 100) / 100,
          y: Math.round(datumGeoHit.point.y * 100) / 100,
          z: Math.round(datumGeoHit.point.z * 100) / 100,
        });
      } else if (isDatumHit && datumHit) {
        datumGeometryRendererRef.current?.setHoveredId(null);
        datumPlaneRendererRef.current?.setHoveredPlaneId(datumHit.planeId);
        raycasterRef.current?.clearHighlight();
        setStatusCoordinates({
          x: Math.round(datumHit.point.x * 100) / 100,
          y: Math.round(datumHit.point.y * 100) / 100,
          z: Math.round(datumHit.point.z * 100) / 100,
        });
      } else {
        datumGeometryRendererRef.current?.setHoveredId(null);
        datumPlaneRendererRef.current?.setHoveredPlaneId(null);
        if (hit) {
          setStatusCoordinates({
            x: Math.round(hit.point.x * 100) / 100,
            y: Math.round(hit.point.y * 100) / 100,
            z: Math.round(hit.point.z * 100) / 100,
          });
        }
      }
    },
    [selectionMode, setStatusCoordinates, setContextToolbarState, cameraRef, controllerRef, datumPlaneRendererRef, modelGroupsRef, raycasterRef]
  );

  // 滑鼠按下：判定是點擊、準備開始框選或中鍵旋轉支點拾取
  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();

    // 中鍵 (MMB) 表面錨點拾取與動態旋轉支點設定 (Task 3.21)
    if (e.button === 1 && !e.ctrlKey && !e.shiftKey) {
      setContextToolbarState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      const activeCam = controllerRef.current?.activeCamera ?? cameraRef.current;
      if (activeCam && raycasterRef.current) {
        const mouseNDC = new THREE.Vector2(
          ((e.clientX - rect.left) / rect.width) * 2 - 1,
          -((e.clientY - rect.top) / rect.height) * 2 + 1
        );
        const groups = Array.from(modelGroupsRef.current.values());
        const hit = raycasterRef.current.castRay(mouseNDC, activeCam, groups, 'FACE');
        raycasterRef.current.clearHighlight();
        if (hit) {
          controllerRef.current?.setOrbitPivot(hit.point);
        } else {
          controllerRef.current?.resetOrbitPivot();
        }
      }
      return;
    }

    // 2D 草圖期間由 SketchOverlay 接管觸控，嚴禁將該次 pointerId 登記進 3D 視埠追蹤表
    if (useSketchStore.getState().isSketching) {
      logFacePickDiag({
        stage: 'pointerdown',
        pointerType: e.pointerType,
        pointerId: e.pointerId,
        button: e.button,
        selectionMode,
        earlyReturnReason: 'is_sketching',
      });
      return;
    }

    // 記錄觸控筆最後活動時間戳以驅動防掌壓時間窗
    if (e.pointerType === 'pen') {
      lastPenActiveAtRef.current = performance.now();
    }

    // 追蹤觸控指標數量並即時處理雙指導覽互斥
    let activeTouchCount = 0;
    if (e.pointerType === 'touch') {
      touchPointerSeqRef.current += 1;
      touchPointerGenRef.current.set(e.pointerId, touchPointerSeqRef.current);
      activeTouchPointersRef.current.add(e.pointerId);
      activeTouchCount = Math.max(
        activeTouchPointersRef.current.size,
        controllerRef.current?.getActiveTouchCount() ?? 0
      );
      if (activeTouchCount >= 2 || controllerRef.current?.isTouchNavigating) {
        logFacePickDiag({
          stage: 'pointerdown',
          pointerType: e.pointerType,
          pointerId: e.pointerId,
          activeTouchCount,
          controllerTouchCount: controllerRef.current?.getActiveTouchCount() ?? 0,
          selectionMode,
          earlyReturnReason:
            activeTouchCount >= 2 ? 'multi_touch_down' : 'controller_touch_navigating_down',
        });
        clearLongPressTimer();
        cancelPendingBoxSelection();
        return;
      }
    }

    const uiState = useUIStore.getState();

    // 防掌壓：PEN_FIRST 或筆活動 450ms 內抑制單指手指誤觸選取／框選／長按
    if (
      shouldRejectPalmTouch({
        pointerType: e.pointerType,
        activeTouchCount,
        inputPreference: uiState.inputPreference,
        nowMs: performance.now(),
        lastPenActiveMs: lastPenActiveAtRef.current,
      })
    ) {
      logFacePickDiag({
        stage: 'pointerdown',
        pointerType: e.pointerType,
        pointerId: e.pointerId,
        activeTouchCount,
        selectionMode,
        earlyReturnReason: 'palm_rejected_down',
      });
      clearLongPressTimer();
      cancelPendingBoxSelection();
      return;
    }

    const isPrimaryDown = e.button === 0 || e.button === -1 || e.pointerType === 'touch';
    if (!isPrimaryDown) {
      logFacePickDiag({
        stage: 'pointerdown',
        pointerType: e.pointerType,
        pointerId: e.pointerId,
        button: e.button,
        selectionMode,
        earlyReturnReason: 'non_primary_button_down',
      });
      return; // 滑鼠/筆僅處理左鍵
    }

    // 先檢查是否點擊左下角 CoordinateGizmo（平板／觸控加大命中範圍）
    if (
      gizmoRef.current?.handleClick(e.clientX, e.clientY, rect, {
        pointerType: e.pointerType,
        isTablet: isTabletLayout(uiState.layoutMode),
      })
    ) {
      logFacePickDiag({
        stage: 'pointerdown',
        pointerType: e.pointerType,
        pointerId: e.pointerId,
        selectionMode,
        earlyReturnReason: 'coordinate_gizmo_hit',
      });
      clearLongPressTimer();
      return;
    }

    // 檢查是否命中 3D TransformDraggerGizmo 把手，若命中則暫停框選與相機鎖定
    const activeCam = controllerRef.current?.activeCamera ?? cameraRef.current;
    const transformGizmo = transformGizmoRef.current;
    if (activeCam && transformGizmo && transformGizmo.getMode() !== 'HIDDEN') {
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;
      const mouseNDC = new THREE.Vector2(
        (localX / rect.width) * 2 - 1,
        -(localY / rect.height) * 2 + 1
      );
      const hitHandle = transformGizmo.beginDrag(mouseNDC, activeCam, { x: localX, y: localY });
      if (hitHandle) {
        const ext = getTransformGizmoExternalState();
        const uiProp = useUIStore.getState().activePropertyManager;
        if (ext?.mode === 'MOVE_BODY' && uiProp?.featureType === 'MOVE_BODY') {
          const startEuler = ext.rotationEulerDeg;
          gizmoDragSnapshotRef.current = {
            mode: 'MOVE_BODY',
            pivot: new THREE.Vector3(ext.pivot.x, ext.pivot.y, ext.pivot.z),
            startTranslation: new THREE.Vector3(
              ext.translation.x,
              ext.translation.y,
              ext.translation.z
            ),
            startQuat: new THREE.Quaternion().setFromEuler(
              new THREE.Euler(
                THREE.MathUtils.degToRad(startEuler.x),
                THREE.MathUtils.degToRad(startEuler.y),
                THREE.MathUtils.degToRad(startEuler.z),
                'XYZ'
              )
            ),
            lastTranslation: { ...ext.translation },
            lastEulerDeg: { ...ext.rotationEulerDeg },
          };
        } else if (ext?.mode === 'SINGLE_AXIS' && uiProp?.featureType === ext.featureType) {
          const dir = new THREE.Vector3(
            ext.direction.x,
            ext.direction.y,
            ext.direction.z
          ).normalize();
          gizmoDragSnapshotRef.current = {
            mode: 'SINGLE_AXIS',
            featureType: ext.featureType,
            origin: new THREE.Vector3(ext.origin.x, ext.origin.y, ext.origin.z),
            direction: dir,
            startValue: ext.value,
            minValue: ext.minValue ?? 0.1,
            isSymmetric: Boolean(ext.isSymmetric),
            lastValue: ext.value,
            lastEmitTime: 0,
          };
        } else {
          const assemState = useAssemblyStore.getState();
          if (assemState.isAssemblyMode && assemState.selectedInstanceIds.length > 0) {
            const inst = assemState.instances[assemState.selectedInstanceIds[0]];
            if (inst && !inst.isFixed) {
              const mat = new THREE.Matrix4().fromArray(inst.transformMatrix);
              const startPos = new THREE.Vector3();
              const startQuat = new THREE.Quaternion();
              const startScale = new THREE.Vector3();
              mat.decompose(startPos, startQuat, startScale);
              gizmoDragSnapshotRef.current = {
                mode: 'ASSEMBLY',
                instanceId: inst.instanceId,
                partDocumentId: inst.partDocumentId,
                startPos,
                startQuat,
                startScale,
              };
            }
          }
        }
        controllerRef.current?.setInteractionLocked(true);
        setGizmoHudState(transformGizmo.getHUDState());
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // Synthetic pointer events in unit tests may not have an active pointerId
        }
        return;
      }
    }

    // 組合件 60 FPS Soft-Target 拖曳啟動 (activeTransformTool === 'MOVE' 且非 Mate 選面時直接抓取浮動件)
    const asmState = useAssemblyStore.getState();
    const isMatePickingDown =
      asmState.isAssemblyMode &&
      (uiState.activePropertyManager?.data?.assemblyPanel === 'MATE' ||
        asmState.rebindMateContext !== null);
    if (
      activeCam &&
      asmState.isAssemblyMode &&
      !isMatePickingDown &&
      asmState.activeTransformTool === 'MOVE' &&
      assemblyRendererRef?.current &&
      assemblyDragRef?.current
    ) {
      const mouseNDC = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      const hit = assemblyRendererRef.current.raycast(mouseNDC, activeCam, 'FACE', rect.height);
      if (hit) {
        const started = assemblyDragRef.current.startDrag(
          hit.instanceId,
          hit.point,
          activeCam,
          assemblyRendererRef.current,
          () => sectionViewManagerRef?.current?.syncTransforms()
        );
        if (started) {
          controllerRef.current?.setInteractionLocked(true);
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            // Ignore synthetic pointer capture failures
          }
          logFacePickDiag({
            stage: 'pointerdown',
            pointerType: e.pointerType,
            pointerId: e.pointerId,
            selectionMode,
            isAssemblyMode: true,
            earlyReturnReason: 'assembly_soft_drag_started',
          });
          return;
        }
      }
    }

    isMouseDownRef.current = true;
    activePrimaryPointerIdRef.current = e.pointerId;
    hasMovedRef.current = false;
    longPressTriggeredRef.current = false;
    const isSingleFacePickingDown =
      uiState.isWaitingForSketchPlane ||
      uiState.activeDialog === 'MEASURE' ||
      isMatePickingDown;
    const isTabletNow = isTabletLayout(uiState.layoutMode);
    dragThresholdRef.current = isSingleFacePickingDown
      ? MATE_TOUCH_DRAG_THRESHOLD_PX
      : isTabletNow
      ? Math.max(getDragThresholdPx(e.pointerType), TOUCH_DRAG_THRESHOLD_PX)
      : getDragThresholdPx(e.pointerType);
    const localStartX = e.clientX - rect.left;
    const localStartY = e.clientY - rect.top;
    dragStartRef.current = {
      x: localStartX,
      y: localStartY,
    };
    logFacePickDiag({
      stage: 'pointerdown',
      pointerType: e.pointerType,
      pointerId: e.pointerId,
      button: e.button,
      activeTouchCount,
      controllerTouchCount: controllerRef.current?.getActiveTouchCount() ?? 0,
      isMouseDown: true,
      selectionMode,
      isWaitingForSketchPlane: uiState.isWaitingForSketchPlane,
      isMeasuring: uiState.activeDialog === 'MEASURE',
      isAssemblyMode: asmState.isAssemblyMode,
      isMatePicking: isMatePickingDown,
      outcome: 'armed_for_pick',
    });

    // 單指觸控在預設模式 (!isBoxSelectMode) 下啟動長按 450ms 彈出表面快顯工具列
    clearLongPressTimer();
    if (
      e.pointerType === 'touch' &&
      activeTouchCount === 1 &&
      !uiState.isBoxSelectMode &&
      !uiState.isWaitingForSketchPlane &&
      !uiState.activePropertyManager &&
      !useAssemblyStore.getState().isAssemblyMode
    ) {
      const startClientX = e.clientX;
      const startClientY = e.clientY;
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        if (!containerRef.current || !raycasterRef.current) return;
        const currentCam = controllerRef.current?.activeCamera ?? cameraRef.current;
        if (!currentCam) return;
        if (useSketchStore.getState().isSketching) return;
        if (controllerRef.current?.isTouchNavigating) return;
        const curTouchCount = Math.max(
          activeTouchPointersRef.current.size,
          controllerRef.current?.getActiveTouchCount() ?? 0
        );
        if (curTouchCount !== 1) return;
        if (hasMovedRef.current || !isMouseDownRef.current) return;

        const latestUiState = useUIStore.getState();
        if (
          shouldRejectPalmTouch({
            pointerType: 'touch',
            activeTouchCount: curTouchCount,
            inputPreference: latestUiState.inputPreference,
            nowMs: performance.now(),
            lastPenActiveMs: lastPenActiveAtRef.current,
          })
        ) {
          return;
        }
        if (latestUiState.activePropertyManager || latestUiState.isWaitingForSketchPlane) {
          return;
        }

        const currentRect = containerRef.current.getBoundingClientRect();
        const curLocalX = startClientX - currentRect.left;
        const curLocalY = startClientY - currentRect.top;
        const mouseNDC = new THREE.Vector2(
          (curLocalX / currentRect.width) * 2 - 1,
          -(curLocalY / currentRect.height) * 2 + 1
        );
        const groups = Array.from(modelGroupsRef.current.values());
        const hit = raycasterRef.current.castRay(
          mouseNDC,
          currentCam,
          groups,
          'FACE',
          currentRect.height,
          getPickPixelRadius('touch', 8)
        );
        if (!hit || hit.target.type !== 'FACE') return;

        const featureId = hit.meshGroup?.userData?.featureId || hit.target.id.split(':')[0] || 'unknown';
        const localIndex = hit.target.subIndex ?? 0;
        const payload = useCadStore
          .getState()
          .meshPayloads.find((p) => p.featureId === featureId);
        if (!payload) return;

        const plane = extractSketchPlaneFromMeshFace(payload, localIndex, featureId);
        if (!plane) return;

        const solidRanges =
          payload.solidSubRanges ??
          (hit.meshGroup?.faceMesh?.geometry?.userData?.solidSubRanges as
            | MeshSolidSubRange[]
            | undefined) ??
          hit.meshGroup?.userData?.solidSubRanges;
        const fallbackSolidKey =
          resolveSolidKeyFromFaceIndex(solidRanges, localIndex) ?? undefined;
        const selectionMeta = computeMeshSubShapeSelectionMetadata(
          hit.meshGroup,
          'FACE',
          localIndex,
          {
            pickPoint: hit.point ?? plane.origin,
            fallbackNormal: hit.normal ?? plane.normal,
            solidKey: fallbackSolidKey,
            solidSubRanges: solidRanges,
            selectionIntent: 'SINGLE',
          }
        );
        const subShapeRef: TopoSubShapeRef = {
          persistentId: `${featureId}:Face:${localIndex}`,
          sourceFeatureId: featureId,
          subType: 'FACE',
          localIndex,
          fingerprint: selectionMeta.fingerprint,
          ...(selectionMeta.sourceSolidKey !== undefined
            ? { sourceSolidKey: selectionMeta.sourceSolidKey }
            : {}),
          ...(selectionMeta.pickPoint !== undefined
            ? { pickPoint: selectionMeta.pickPoint }
            : {}),
          selectionIntent: selectionMeta.selectionIntent,
          ...(selectionMeta.adjacentSupportFaces !== undefined
            ? { adjacentSupportFaces: selectionMeta.adjacentSupportFaces }
            : {}),
          ...(selectionMeta.incidentEdgeHints !== undefined
            ? { incidentEdgeHints: selectionMeta.incidentEdgeHints }
            : {}),
        };
        select(hit.target.id, false);
        onMeshSelect?.(hit.target.id, localIndex);
        useCadStore.getState().addSubShapeSelection(subShapeRef, false);

        const tbPos = clampContextToolbarPosition(
          curLocalX + 12,
          curLocalY - 58,
          currentRect.width,
          currentRect.height,
          300,
          56,
          10
        );
        setContextToolbarState({
          visible: true,
          position: tbPos,
          planeDef: plane,
          featureId,
        });
        longPressTriggeredRef.current = true;
      }, LONG_PRESS_DELAY_MS);
    }
  }, [
    setContextToolbarState,
    cameraRef,
    controllerRef,
    gizmoRef,
    modelGroupsRef,
    raycasterRef,
    containerRef,
    clearLongPressTimer,
    cancelPendingBoxSelection,
    select,
    onMeshSelect,
  ]);

  // 滑鼠放開：確認選取（單擊拾取或框選完成）或隱藏旋轉支點標誌
  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      clearLongPressTimer();
      const uiSnapshot = useUIStore.getState();
      const asmSnapshot = useAssemblyStore.getState();
      const isMatePickingNow =
        asmSnapshot.isAssemblyMode &&
        (uiSnapshot.activePropertyManager?.data?.assemblyPanel === 'MATE' ||
          asmSnapshot.rebindMateContext !== null);

      let prevTouchCount = 0;
      const controllerTouchCount = controllerRef.current?.getActiveTouchCount() ?? 0;
      if (e.pointerType === 'touch') {
        prevTouchCount = Math.max(activeTouchPointersRef.current.size, controllerTouchCount);
        touchPointerGenRef.current.delete(e.pointerId);
        activeTouchPointersRef.current.delete(e.pointerId);

        if (longPressTriggeredRef.current) {
          longPressTriggeredRef.current = false;
          logFacePickDiag({
            stage: 'pointerup',
            pointerType: e.pointerType,
            pointerId: e.pointerId,
            activeTouchCount: prevTouchCount,
            controllerTouchCount,
            isMouseDown: isMouseDownRef.current,
            selectionMode,
            isWaitingForSketchPlane: uiSnapshot.isWaitingForSketchPlane,
            isMeasuring: uiSnapshot.activeDialog === 'MEASURE',
            isAssemblyMode: asmSnapshot.isAssemblyMode,
            isMatePicking: isMatePickingNow,
            earlyReturnReason: 'long_press_already_triggered',
          });
          cancelPendingBoxSelection();
          return;
        }
        if (
          prevTouchCount >= 2 ||
          controllerRef.current?.isTouchNavigating ||
          controllerRef.current?.isRecentlyTouchNavigating()
        ) {
          logFacePickDiag({
            stage: 'pointerup',
            pointerType: e.pointerType,
            pointerId: e.pointerId,
            activeTouchCount: prevTouchCount,
            controllerTouchCount,
            isMouseDown: isMouseDownRef.current,
            selectionMode,
            isWaitingForSketchPlane: uiSnapshot.isWaitingForSketchPlane,
            isMeasuring: uiSnapshot.activeDialog === 'MEASURE',
            isAssemblyMode: asmSnapshot.isAssemblyMode,
            isMatePicking: isMatePickingNow,
            earlyReturnReason:
              prevTouchCount >= 2
                ? 'multi_touch_up'
                : controllerRef.current?.isTouchNavigating
                ? 'touch_navigating_active'
                : 'touch_navigating_cooldown',
          });
          cancelPendingBoxSelection();
          return;
        }
        if (!isMouseDownRef.current) {
          logFacePickDiag({
            stage: 'pointerup',
            pointerType: e.pointerType,
            pointerId: e.pointerId,
            activeTouchCount: prevTouchCount,
            controllerTouchCount,
            isMouseDown: false,
            selectionMode,
            isWaitingForSketchPlane: uiSnapshot.isWaitingForSketchPlane,
            isMeasuring: uiSnapshot.activeDialog === 'MEASURE',
            isAssemblyMode: asmSnapshot.isAssemblyMode,
            isMatePicking: isMatePickingNow,
            earlyReturnReason: 'not_mouse_down_on_touch_up',
          });
          cancelPendingBoxSelection();
          return;
        }
      }

      if (activePrimaryPointerIdRef.current === e.pointerId) {
        activePrimaryPointerIdRef.current = null;
      }

      if (e.button === 1) {
        controllerRef.current?.hideOrbitPivotIndicator();
        return;
      }
      const currentlySketching = useSketchStore.getState().isSketching;
      if (currentlySketching) {
        logFacePickDiag({
          stage: 'pointerup',
          pointerType: e.pointerType,
          pointerId: e.pointerId,
          selectionMode,
          earlyReturnReason: 'is_sketching_up',
        });
        return;
      }
      const activeCam = controllerRef.current?.activeCamera ?? cameraRef.current;
      const isPrimaryUp = e.button === 0 || e.button === -1 || e.pointerType === 'touch';
      if (!isPrimaryUp || !containerRef.current || !activeCam) {
        logFacePickDiag({
          stage: 'pointerup',
          pointerType: e.pointerType,
          pointerId: e.pointerId,
          button: e.button,
          selectionMode,
          earlyReturnReason: !isPrimaryUp
            ? 'non_primary_button_up'
            : !containerRef.current
            ? 'missing_container'
            : 'missing_camera',
        });
        return;
      }

      // 若正在進行組合件 Soft-Target 拖曳，放開後單次提交 Zustand 與 SVD/QR 診斷
      if (assemblyDragRef?.current?.isDragging()) {
        controllerRef.current?.setInteractionLocked(false);
        try {
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        } catch {
          // Ignore synthetic pointer capture release failures
        }
        void assemblyDragRef.current.endDrag(async () => {
          await assemblyController.solveAndCommit();
        });
        logFacePickDiag({
          stage: 'pointerup',
          pointerType: e.pointerType,
          pointerId: e.pointerId,
          selectionMode,
          earlyReturnReason: 'assembly_soft_drag_ended',
        });
        return;
      }

      // 若正在拖曳 TransformDraggerGizmo，放開後提交最終數值並觸發 Preview / Recompute
      const transformGizmo = transformGizmoRef.current;
      if (transformGizmo?.isDragging()) {
        const snap = gizmoDragSnapshotRef.current;
        if (snap?.mode === 'MOVE_BODY') {
          emitMoveBodyGizmoChange({
            translation: snap.lastTranslation,
            rotationEulerDeg: snap.lastEulerDeg,
            isFinal: true,
          });
        } else if (snap?.mode === 'SINGLE_AXIS') {
          emitSingleAxisGizmoChange({
            featureType: snap.featureType,
            value: snap.lastValue,
            isFinal: true,
          });
        }
        transformGizmo.endDrag();
        gizmoDragSnapshotRef.current = null;
        controllerRef.current?.setInteractionLocked(false);
        setGizmoHudState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        try {
          e.currentTarget.releasePointerCapture?.(e.pointerId);
        } catch {
          // Ignore synthetic pointer capture release failures
        }
        logFacePickDiag({
          stage: 'pointerup',
          pointerType: e.pointerType,
          pointerId: e.pointerId,
          selectionMode,
          earlyReturnReason: 'transform_gizmo_drag_ended',
        });
        return;
      }
      logFacePickDiag({
        stage: 'pointerup',
        pointerType: e.pointerType,
        pointerId: e.pointerId,
        button: e.button,
        activeTouchCount: prevTouchCount,
        controllerTouchCount,
        isMouseDown: isMouseDownRef.current,
        hasMoved: hasMovedRef.current,
        selectionMode,
        isWaitingForSketchPlane: uiSnapshot.isWaitingForSketchPlane,
        isMeasuring: uiSnapshot.activeDialog === 'MEASURE',
        isAssemblyMode: asmSnapshot.isAssemblyMode,
        isMatePicking: isMatePickingNow,
        outcome: 'dispatch_to_click_handler',
      });
      executeViewportClickAndBoxSelect({
        e,
        containerEl: containerRef.current,
        activeCam,
        controllerRef,
        datumPlaneRendererRef,
        datumGeometryRendererRef,
        contourRegionOverlayRef,
        variableFilletOverlayRef,
        isSketching: currentlySketching,
        modelGroupsRef,
        assemblyRendererRef,
        raycasterRef,
        isMouseDownRef,
        dragStartRef,
        hasMovedRef,
        selectionMode,
        select,
        onMeshSelect,
        setContextToolbarState,
        setBoxSelection,
      });
    },
    [
      selectionMode,
      select,
      onMeshSelect,
      setContextToolbarState,
      cameraRef,
      controllerRef,
      datumPlaneRendererRef,
      datumGeometryRendererRef,
      contourRegionOverlayRef,
      variableFilletOverlayRef,
      modelGroupsRef,
      assemblyRendererRef,
      assemblyDragRef,
      raycasterRef,
      containerRef,
      transformGizmoRef,
      gizmoDragSnapshotRef,
      setGizmoHudState,
      setBoxSelection,
      clearLongPressTimer,
      cancelPendingBoxSelection,
    ]
  );



  const handlePointerCancel = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      clearLongPressTimer();
      longPressTriggeredRef.current = false;
      if (e.pointerType === 'touch') {
        touchPointerGenRef.current.delete(e.pointerId);
        activeTouchPointersRef.current.delete(e.pointerId);
      }
      cancelPendingBoxSelection();
      raycasterRef.current?.clearHighlight();
    },
    [clearLongPressTimer, cancelPendingBoxSelection, raycasterRef]
  );

  const handlePointerLeave = useCallback(() => {
    clearLongPressTimer();
    raycasterRef.current?.clearHighlight();
    setIsGizmoHovered(false);
  }, [clearLongPressTimer, raycasterRef, setIsGizmoHovered]);

  return {
    handlePointerMove,
    handlePointerDown,
    handlePointerUp,
    handlePointerCancel,
    handlePointerLeave,
  };
}
