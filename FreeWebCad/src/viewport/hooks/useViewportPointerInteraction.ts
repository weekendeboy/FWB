import React, { useRef, useCallback } from 'react';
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

const DRAG_THRESHOLD = 4;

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

  // 滑鼠移動：射線求交懸停高亮與座標更新
  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (useSketchStore.getState().isSketching) {
        raycasterRef.current?.clearHighlight();
        return;
      }
      if (controllerRef.current?.isOrbiting || controllerRef.current?.isPanning) {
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

      // 處理框選進行中 (加入 4px 防手震位移閾值，徹底杜絕滑鼠微小抖動誤判)
      if (isMouseDownRef.current && dragStartRef.current) {
        const dx = e.clientX - rect.left - dragStartRef.current.x;
        const dy = e.clientY - rect.top - dragStartRef.current.y;
        if (Math.hypot(dx, dy) >= DRAG_THRESHOLD) {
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

    if (useSketchStore.getState().isSketching) return;
    if (e.button !== 0) return; // 僅處理左鍵

    // 先檢查是否點擊左下角 CoordinateGizmo
    if (gizmoRef.current?.handleClick(e.clientX, e.clientY, rect)) {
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

    // 組合件 60 FPS Soft-Target 拖曳啟動 (activeTransformTool === 'MOVE' 時直接抓取浮動件)
    const asmState = useAssemblyStore.getState();
    if (
      activeCam &&
      asmState.isAssemblyMode &&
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
          return;
        }
      }
    }

    isMouseDownRef.current = true;
    hasMovedRef.current = false;
    dragStartRef.current = {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }, [setContextToolbarState, cameraRef, controllerRef, gizmoRef, modelGroupsRef, raycasterRef]);

  // 滑鼠放開：確認選取（單擊拾取或框選完成）或隱藏旋轉支點標誌
  const handlePointerUp = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button === 1) {
        controllerRef.current?.hideOrbitPivotIndicator();
        return;
      }
      if (useSketchStore.getState().isSketching) return;
      const activeCam = controllerRef.current?.activeCamera ?? cameraRef.current;
      if (e.button !== 0 || !containerRef.current || !activeCam) return;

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
        return;
      }
      executeViewportClickAndBoxSelect({
        e,
        containerEl: containerRef.current,
        activeCam,
        controllerRef,
        datumPlaneRendererRef,
        datumGeometryRendererRef,
        contourRegionOverlayRef,
        variableFilletOverlayRef,
        isSketching,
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
    [selectionMode, select, onMeshSelect, setContextToolbarState, cameraRef, controllerRef, datumPlaneRendererRef, modelGroupsRef, raycasterRef, containerRef, transformGizmoRef, gizmoDragSnapshotRef, setGizmoHudState, setBoxSelection]
  );



  const handlePointerLeave = useCallback(() => {
    raycasterRef.current?.clearHighlight();
    setIsGizmoHovered(false);
  }, [raycasterRef, setIsGizmoHovered]);

  return {
    handlePointerMove,
    handlePointerDown,
    handlePointerUp,
    handlePointerLeave,
  };
}
