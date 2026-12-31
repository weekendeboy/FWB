/**
 * Three.js 3D CAD 視埠渲染容器 (CADViewport)
 * File: FreeWebCad/src/viewport/CADViewport.tsx
 *
 * 規格：
 * 1. 封裝 WebGLRenderer 與 ResizeObserver 自適應畫布縮放 (useThreeScene)
 * 2. 整合 SolidWorks 標準滑鼠導覽控制器 (ViewportController)
 * 3. 視埠左下角整合 XYZ 座標軸系 (CoordinateGizmo)
 * 4. 整合 three-mesh-bvh 快速拾取求交器 (SelectionRaycaster)
 * 5. 整合 SolidWorks 藍綠框選機制 (BoxSelectionOverlay & executeBoxSelection)
 * 6. 連動 useCadStore 與 useUIStore (樣式切換、選取狀態、座標更新)
 * 7. 3D 模型資料同步與 GPU 釋放 (useMeshSync)
 * 8. 表面懸浮快捷迷你工具列 (useContextToolbarState)
 */

import React, { useRef, useState, useEffect } from 'react';
import * as THREE from 'three';
import { DatumGeometryRenderer } from './scene/DatumGeometryRenderer';
import { ContourRegionOverlay } from './scene/ContourRegionOverlay';
import {
  VariableFilletOverlay,
  VariableFilletOverlayState,
  getVariableFilletOverlayState,
  subscribeVariableFilletOverlayState,
} from './scene/VariableFilletOverlay';
import {
  TransformDraggerGizmo,
  TransformGizmoHUDState,
  TransformGizmoExternalState,
  getTransformGizmoExternalState,
  subscribeTransformGizmoState,
} from './scene/TransformDraggerGizmo';
import { BoxSelectionOverlay, BoxSelectionState } from './BoxSelectionOverlay';
import { FaceContextToolbar } from './FaceContextToolbar';
import { TabletViewportControls } from './TabletViewportControls';
import { TouchNavigationCluster } from './TouchNavigationCluster';
import { MateBottomSheet } from '../ui/LeftPanel/MateBottomSheet';
import { SketchOverlay } from './SketchOverlay';
import { SmartDimensionOverlay } from './SmartDimensionOverlay';
import { DimensionInputPopover } from '../ui/Dialogs/DimensionInputPopover';
import { useCadStore } from '../store/useCadStore';
import { useUIStore } from '../store/useUIStore';
import { isTabletLayout } from '../utils/deviceProfile';
import { useSketchStore } from '../store/useSketchStore';
import { useAssemblyStore } from '../store/useAssemblyStore';
import { AssemblyRenderer } from './AssemblyRenderer';
import { AssemblyDragController } from './AssemblyDragController';
import { SectionViewManager } from './SectionViewManager';
import { evaluateExplodedView } from '../utils/explodedView';
import {
  registerViewportCaptureHandler,
  type CapturedInspectionView,
  type InspectionViewPreset,
} from '../utils/viewportCaptureRegistry';
import type { ViewOrientation } from '../types/viewport';
import { MatePopupToolbar } from './MatePopupToolbar';
import { Vector3D } from '../types/math';
import {
  getSketchPlaneFromId,
} from '../utils/sketchPlaneMath';
import { TransferableMeshPayload } from '../types/worker-rpc';
import { SketchFeature } from '../types/features';
import { useThreeScene } from './hooks/useThreeScene';
import { useMeshSync } from './hooks/useMeshSync';
import { useContextToolbarState } from './hooks/useContextToolbarState';

import { useViewportPointerInteraction, type GizmoDragSnapshot } from './hooks/useViewportPointerInteraction';
export interface CADViewportProps {
  initialPayloads?: TransferableMeshPayload[];
  payloads?: TransferableMeshPayload[];
  previewPayload?: TransferableMeshPayload | null;
  onMeshSelect?: (targetId: string, subIndex?: number) => void;
}

 // 螢幕像素防手震閾值 (歐氏距離 >= 4px 才啟動框選)

export { getEffectiveSelectionMode } from './interaction/viewportPointerUpHandler';

const EMPTY_PAYLOADS: TransferableMeshPayload[] = [];

export const CADViewport: React.FC<CADViewportProps> = ({
  initialPayloads = EMPTY_PAYLOADS,
  payloads,
  previewPayload,
  onMeshSelect,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const {
    selectionMode,
    select,
    meshPayloads,
    previewMeshPayload,
    document,
  } = useCadStore();

  const { setStatusCoordinates } = useUIStore();
  const activePropertyManager = useUIStore((s) => s.activePropertyManager);
  const isWaitingForSketchPlane = useUIStore((s) => s.isWaitingForSketchPlane);
  const sketchPlanePicker = useUIStore((s) => s.sketchPlanePicker);
  const setIsWaitingForSketchPlane = useUIStore((s) => s.setIsWaitingForSketchPlane);
  const openSketchPlanePicker = useUIStore((s) => s.openSketchPlanePicker);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const mateBottomSheetHeightPx = useUIStore((s) => s.mateBottomSheetHeightPx);
  const activeContourSketchId = useCadStore((s) => s.activeContourSketchId);
  const candidateContourRegions = useCadStore((s) => s.candidateContourRegions);
  const hoveredContourId = useCadStore((s) => s.hoveredContourId);
  const selectedContourIds = useCadStore((s) => s.selectedContourIds);
  const { isSketching, plane: storeSketchPlane, supportPlaneId } = useSketchStore();
  const {
    isAssemblyMode,
    instances,
    prototypes,
    selectedInstanceIds,
    sectionPlanes,
    lastInterferenceReport,
    explodedViews,
    activeExplodedViewId,
    explodeProgress,
  } = useAssemblyStore();
  const isSectionViewActive = useUIStore((s) => s.isSectionViewActive);
  const viewportStyle = useUIStore((s) => s.viewportStyle);
  const layoutMode = useUIStore((s) => s.layoutMode);
  const isTablet = isTabletLayout(layoutMode);

  const activeSketchPlane =
    storeSketchPlane ?? getSketchPlaneFromId(supportPlaneId, document, storeSketchPlane);

  const activePayloads = payloads ?? (meshPayloads.length > 0 ? meshPayloads : initialPayloads);
  const activePreview = previewPayload !== undefined ? previewPayload : previewMeshPayload;

  const [boxSelection, setBoxSelection] = useState<BoxSelectionState>({
    isActive: false,
    startX: 0,
    startY: 0,
    currentX: 0,
    currentY: 0,
  });

  // 1. 初始化 Three.js WebGL 場景與控制器
  const {
    cameraTick,
    isWebGLContextLost,
    contextRestoreTick,
    requestRender,
    sceneRef,
    cameraRef,
    rendererRef,
    controllerRef,
    gizmoRef,
    raycasterRef,
    previewRendererRef,
    datumPlaneRendererRef,
    modelGroupsRef,
  } = useThreeScene({ containerRef, canvasRef });

  // 1.5 初始化參考基準幾何渲染器 (基準軸 / 基準點 / 局部座標系)、變化半徑圓角覆蓋層與 3D Triad 變換拖曳手柄
  const datumGeometryRendererRef = useRef<DatumGeometryRenderer | null>(null);
  const contourRegionOverlayRef = useRef<ContourRegionOverlay | null>(null);
  const variableFilletOverlayRef = useRef<VariableFilletOverlay | null>(null);
  const transformGizmoRef = useRef<TransformDraggerGizmo | null>(null);
  const assemblyRendererRef = useRef<AssemblyRenderer | null>(null);
  const assemblyDragRef = useRef<AssemblyDragController | null>(null);
  const sectionViewManagerRef = useRef<SectionViewManager | null>(null);
  const [varFilletState, setVarFilletState] = useState<VariableFilletOverlayState | null>(
    () => getVariableFilletOverlayState()
  );
  const [gizmoExternalState, setGizmoExternalState] = useState<TransformGizmoExternalState | null>(
    () => getTransformGizmoExternalState()
  );
  const [gizmoHudState, setGizmoHudState] = useState<TransformGizmoHUDState>({
    visible: false,
    text: '',
    screenX: 0,
    screenY: 0,
    color: '#facc15',
  });
  const [isGizmoHovered, setIsGizmoHovered] = useState(false);

  const gizmoDragSnapshotRef = useRef<GizmoDragSnapshot | null>(null);
  useEffect(() => {
    const gizmoBottom = isTablet
      ? mateBottomSheetHeightPx > 0
        ? mateBottomSheetHeightPx + 120
        : 124
      : 16;
    gizmoRef.current?.setBottomOffset(gizmoBottom);
    requestRender();
  }, [isTablet, mateBottomSheetHeightPx, gizmoRef, requestRender]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const renderer = new DatumGeometryRenderer(scene);
    datumGeometryRendererRef.current = renderer;
    const contourOverlay = new ContourRegionOverlay(scene);
    contourRegionOverlayRef.current = contourOverlay;
    const varFilletOverlay = new VariableFilletOverlay(scene);
    variableFilletOverlayRef.current = varFilletOverlay;
    const transformGizmo = new TransformDraggerGizmo(scene);
    transformGizmoRef.current = transformGizmo;
    const assemblyRenderer = new AssemblyRenderer(scene);
    assemblyRenderer.setVisible(useAssemblyStore.getState().isAssemblyMode);
    assemblyRendererRef.current = assemblyRenderer;
    const sectionViewManager = new SectionViewManager(scene);
    sectionViewManagerRef.current = sectionViewManager;
    assemblyDragRef.current = new AssemblyDragController();
    return () => {
      renderer.dispose();
      datumGeometryRendererRef.current = null;
      contourOverlay.dispose();
      contourRegionOverlayRef.current = null;
      varFilletOverlay.dispose();
      variableFilletOverlayRef.current = null;
      transformGizmo.dispose();
      transformGizmoRef.current = null;
      assemblyDragRef.current?.cancelDrag();
      assemblyDragRef.current = null;
      sectionViewManager.dispose(assemblyRenderer);
      sectionViewManagerRef.current = null;
      assemblyRenderer.dispose();
      assemblyRendererRef.current = null;
    };
  }, [sceneRef]);

  // 同步多色 Stencil 動態剖面 (1–3 平面) 與干涉紅色重疊網格
  useEffect(() => {
    const mgr = sectionViewManagerRef.current;
    const asmRenderer = assemblyRendererRef.current;
    if (!mgr || !asmRenderer) return;
    if (!isAssemblyMode || (!isSectionViewActive && sectionPlanes.every((p) => !p.enabled))) {
      mgr.clear(asmRenderer);
      return;
    }
    mgr.update(sectionPlanes, asmRenderer);
  }, [isAssemblyMode, isSectionViewActive, sectionPlanes, instances, prototypes]);

  useEffect(() => {
    const asmRenderer = assemblyRendererRef.current;
    if (!asmRenderer) return;
    if (!isAssemblyMode || !lastInterferenceReport) {
      asmRenderer.clearInterferenceMeshes();
      return;
    }
    const meshes = lastInterferenceReport.pairs
      .filter((p) => p.classification === 'INTERFERENCE' && p.interferenceMesh)
      .map((p) => p.interferenceMesh!);
    asmRenderer.setInterferenceMeshes(meshes);
  }, [isAssemblyMode, lastInterferenceReport]);

  // 同步組合件共享幾何渲染器 (Scheme A) 與零件模式顯隱隔離
  const hasFittedAssemblyRef = useRef(false);
  useEffect(() => {
    const asmRenderer = assemblyRendererRef.current;
    if (!asmRenderer) return;
    asmRenderer.setVisible(isAssemblyMode);
    modelGroupsRef.current.forEach((group) => {
      if (isAssemblyMode) {
        group.visible = false;
      } else {
        group.visible = true;
      }
    });
    if (isAssemblyMode) {
      asmRenderer.syncInstances(
        instances,
        prototypes,
        viewportStyle,
        selectionMode,
        selectedInstanceIds
      );
      const count = Object.keys(instances).length;
      if (count === 0) {
        hasFittedAssemblyRef.current = false;
      } else if (!hasFittedAssemblyRef.current) {
        const box = new THREE.Box3().setFromObject(asmRenderer.getRootGroup());
        if (!box.isEmpty()) {
          controllerRef.current?.zoomToFit(box);
          hasFittedAssemblyRef.current = true;
        }
      }
    } else {
      hasFittedAssemblyRef.current = false;
    }
  }, [
    isAssemblyMode,
    instances,
    prototypes,
    viewportStyle,
    selectionMode,
    selectedInstanceIds,
    modelGroupsRef,
    controllerRef,
  ]);

  // 同步非破壞性爆炸視圖覆寫矩陣與虛線軌跡線 (絕不改寫 Store 名義位姿)
  useEffect(() => {
    const asmRenderer = assemblyRendererRef.current;
    if (!asmRenderer) return;
    if (!isAssemblyMode || !activeExplodedViewId || explodeProgress <= 1e-6) {
      asmRenderer.clearExplodeOverrides(instances);
      return;
    }
    const view = explodedViews[activeExplodedViewId];
    if (!view) {
      asmRenderer.clearExplodeOverrides(instances);
      return;
    }
    const evaluated = evaluateExplodedView(instances, view, explodeProgress);
    asmRenderer.setExplodeOverrides(evaluated.renderMatrices, evaluated.trails);
  }, [isAssemblyMode, activeExplodedViewId, explodedViews, explodeProgress, instances]);

  // 註冊 Headless asm.captureInspectionViews 截圖回呼
  useEffect(() => {
    const presetMap: Record<InspectionViewPreset, ViewOrientation> = {
      iso: 'ISOMETRIC',
      front: 'FRONT',
      top: 'TOP',
      right: 'RIGHT',
    };

    registerViewportCaptureHandler(async ({ presets, width = 640, height = 400 }) => {
      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const controller = controllerRef.current;
      const asmRenderer = assemblyRendererRef.current;
      if (!renderer || !scene || !controller) return [];

      const activeCam = controller.activeCamera;
      const savedPos = activeCam.position.clone();
      const savedUp = activeCam.up.clone();
      const savedQuat = activeCam.quaternion.clone();

      const results: CapturedInspectionView[] = [];
      try {
        for (const preset of presets) {
          controller.setOrientation(presetMap[preset], false);
          if (asmRenderer && useAssemblyStore.getState().isAssemblyMode) {
            const box = new THREE.Box3().setFromObject(asmRenderer.getRootGroup());
            if (!box.isEmpty()) {
              controller.zoomToFit(box);
            }
          }
          renderer.render(scene, controller.activeCamera);

          let dataUrl = '';
          const srcCanvas = renderer.domElement;
          if (typeof window !== 'undefined' && typeof window.document !== 'undefined') {
            const outCanvas = window.document.createElement('canvas');
            outCanvas.width = width;
            outCanvas.height = height;
            const ctx = outCanvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(srcCanvas, 0, 0, width, height);
              dataUrl = outCanvas.toDataURL('image/png');
            } else {
              dataUrl = srcCanvas.toDataURL('image/png');
            }
          }
          results.push({ preset, width, height, dataUrl });
        }
      } finally {
        activeCam.position.copy(savedPos);
        activeCam.up.copy(savedUp);
        activeCam.quaternion.copy(savedQuat);
        activeCam.updateMatrixWorld(true);
        renderer.render(scene, activeCam);
      }
      return results;
    });

    return () => {
      registerViewportCaptureHandler(null);
    };
  }, [rendererRef, sceneRef, controllerRef]);

  useEffect(() => {
    return subscribeTransformGizmoState((nextState) => {
      setGizmoExternalState(nextState);
    });
  }, []);

  useEffect(() => {
    return subscribeVariableFilletOverlayState((nextState) => {
      setVarFilletState(nextState);
    });
  }, []);

  useEffect(() => {
    const overlay = contourRegionOverlayRef.current;
    if (!overlay) return;
    if (
      isSketching ||
      !activePropertyManager ||
      !activeContourSketchId ||
      candidateContourRegions.length === 0 ||
      !document
    ) {
      overlay.clear();
      return;
    }
    const skFeat = document.bodies
      .flatMap((b) => b.features)
      .find((f): f is SketchFeature => f.type === 'SKETCH' && f.id === activeContourSketchId);
    const plane =
      skFeat?.plane ??
      (skFeat?.supportPlaneId ? getSketchPlaneFromId(skFeat.supportPlaneId, document) : null);
    overlay.update({
      active: Boolean(plane),
      regions: candidateContourRegions,
      plane,
      selectedContourIds,
      hoveredContourId,
    });
  }, [
    isSketching,
    activePropertyManager,
    activeContourSketchId,
    candidateContourRegions,
    selectedContourIds,
    hoveredContourId,
    document,
  ]);

  useEffect(() => {
    const overlay = variableFilletOverlayRef.current;
    if (!overlay) return;
    if (isSketching || activePropertyManager?.featureType !== 'FILLET') {
      overlay.clear();
      return;
    }
    const activeCam = controllerRef.current?.activeCamera ?? cameraRef.current;
    overlay.update(varFilletState, modelGroupsRef.current, activeCam);
  }, [varFilletState, activePayloads, cameraTick, isSketching, activePropertyManager, controllerRef, cameraRef, modelGroupsRef]);

  // 同步 TransformDraggerGizmo 顯示模式、空間姿態與螢幕固定像素自適應縮放
  useEffect(() => {
    const gizmo = transformGizmoRef.current;
    if (!gizmo) return;

    if (gizmo.isDragging()) {
      const activeCam = controllerRef.current?.activeCamera ?? cameraRef.current;
      gizmo.updateScale(activeCam, containerRef.current?.clientHeight || 600);
      return;
    }

    if (isSketching) {
      gizmo.hide();
      return;
    }

    if (
      gizmoExternalState?.mode === 'MOVE_BODY' &&
      activePropertyManager?.featureType === 'MOVE_BODY'
    ) {
      const { pivot, translation, rotationEulerDeg } = gizmoExternalState;
      const pos: Vector3D = {
        x: pivot.x + translation.x,
        y: pivot.y + translation.y,
        z: pivot.z + translation.z,
      };
      const quat = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(
          THREE.MathUtils.degToRad(rotationEulerDeg.x),
          THREE.MathUtils.degToRad(rotationEulerDeg.y),
          THREE.MathUtils.degToRad(rotationEulerDeg.z),
          'XYZ'
        )
      );
      gizmo.setFull6DOFMode(pos, quat);
    } else if (
      gizmoExternalState?.mode === 'SINGLE_AXIS' &&
      activePropertyManager?.featureType === gizmoExternalState.featureType
    ) {
      const { origin, direction, value, label, isSymmetric } = gizmoExternalState;
      const offsetDist = isSymmetric ? value / 2 : value;
      const tipPos: Vector3D = {
        x: origin.x + direction.x * offsetDist,
        y: origin.y + direction.y * offsetDist,
        z: origin.z + direction.z * offsetDist,
      };
      gizmo.setSingleAxisMode(tipPos, direction, { label });
    } else if (isAssemblyMode && selectedInstanceIds.length > 0 && !activePropertyManager) {
      const inst = instances[selectedInstanceIds[0]];
      if (inst && !inst.isFixed) {
        const mat = new THREE.Matrix4().fromArray(inst.transformMatrix);
        const pos = new THREE.Vector3();
        const quat = new THREE.Quaternion();
        const scl = new THREE.Vector3();
        mat.decompose(pos, quat, scl);
        gizmo.setFull6DOFMode({ x: pos.x, y: pos.y, z: pos.z }, quat);
      } else {
        gizmo.hide();
      }
    } else {
      gizmo.hide();
    }

    const activeCam = controllerRef.current?.activeCamera ?? cameraRef.current;
    gizmo.updateScale(activeCam, containerRef.current?.clientHeight || 600);
  }, [
    isSketching,
    gizmoExternalState,
    activePropertyManager,
    isAssemblyMode,
    selectedInstanceIds,
    instances,
    cameraTick,
    controllerRef,
    cameraRef,
  ]);

  // 選取／剖面／裝配體或 UI 狀態變更時喚醒平板按需渲染
  useEffect(() => {
    requestRender();
  }, [
    isAssemblyMode,
    isSectionViewActive,
    sectionPlanes,
    instances,
    prototypes,
    selectedInstanceIds,
    lastInterferenceReport,
    activeExplodedViewId,
    explodeProgress,
    viewportStyle,
    selectionMode,
    isSketching,
    activePropertyManager,
    activeContourSketchId,
    candidateContourRegions,
    selectedContourIds,
    hoveredContourId,
    varFilletState,
    gizmoExternalState,
    requestRender,
  ]);

  // 2. 網格資料映射同步與 GPU 釋放
  useMeshSync({
    sceneRef,
    controllerRef,
    modelGroupsRef,
    raycasterRef,
    previewRendererRef,
    datumPlaneRendererRef,
    datumGeometryRendererRef,
    activePayloads,
    activePreview,
    activeSketchPlane,
    contextRestoreTick,
    requestRender,
  });

  // 3. 表面懸浮快捷選單狀態與動作
  const {
    contextToolbarState,
    setContextToolbarState,
    handleStartSketchOnFace,
    handleNormalToFace,
    handleEditFeatureFace,
  } = useContextToolbarState({ controllerRef, modelGroupsRef });

  const {
    handlePointerMove,
    handlePointerDown,
    handlePointerUp,
    handlePointerCancel,
    handlePointerLeave,
  } = useViewportPointerInteraction({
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
    modelGroupsRef,
    transformGizmoRef,
    assemblyRendererRef,
    assemblyDragRef,
    sectionViewManagerRef,
    gizmoDragSnapshotRef,
    isSketching,
    selectionMode,
    select,
    onMeshSelect,
    setStatusCoordinates,
    setContextToolbarState,
    setBoxSelection,
    setGizmoHudState,
    setIsGizmoHovered,
  });

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerLeave}
      className={`w-full h-full relative overflow-hidden select-none outline-none touch-none ${
        gizmoHudState.visible ? 'cursor-grabbing' : isGizmoHovered ? 'cursor-pointer' : 'cursor-default'
      }`}
      tabIndex={0}
    >
      {/* 3D WebGL Canvas 實體 */}
      <canvas ref={canvasRef} className="w-full h-full block touch-none" />

      {/* 等待點選 3D 模型平坦表面建立草圖之非阻斷橫幅 */}
      {isWaitingForSketchPlane && !isSketching && !sketchPlanePicker?.isOpen && (
        <div
          data-testid="waiting-sketch-plane-banner"
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute inset-x-0 top-14 z-30 flex justify-center px-3"
        >
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            className="pointer-events-auto flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900/95 border border-sky-400/70 text-sky-100 text-xs font-medium shadow-xl backdrop-blur-sm"
          >
            <span>請直接點選 3D 模型平坦表面（或基準面）以建立草圖</span>
            <button
              type="button"
              data-testid="waiting-plane-open-picker-btn"
              onClick={() => openSketchPlanePicker('SELECT')}
              className="min-h-[32px] px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-600 text-[11px] text-slate-200 cursor-pointer shrink-0"
            >
              選基準面
            </button>
            <button
              type="button"
              data-testid="waiting-plane-cancel-btn"
              onClick={() => {
                setIsWaitingForSketchPlane(false);
                setStatusMessage('已取消建立草圖');
              }}
              className="min-h-[32px] px-2 rounded-lg bg-slate-800 hover:bg-rose-700/80 border border-slate-600 text-[11px] text-slate-300 hover:text-white cursor-pointer shrink-0"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* WebGL Context Lost 恢復中輕量非阻斷橫幅 */}
      {isWebGLContextLost && (
        <div
          data-testid="webgl-context-lost-overlay"
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute inset-x-0 top-16 z-40 flex justify-center px-4"
        >
          <div className="px-4 py-2 rounded-lg bg-slate-900/95 border border-amber-500/60 text-amber-200 text-xs font-medium shadow-lg backdrop-blur-sm">
            3D 視埠恢復中… / Restoring 3D Viewport…
          </div>
        </div>
      )}

      {/* 3D TransformDraggerGizmo 即時數值標尺 HUD */}
      {gizmoHudState.visible && (
        <div
          data-testid="transform-gizmo-hud"
          className="pointer-events-none absolute z-30 px-2.5 py-1 rounded bg-slate-900/95 border border-slate-600 shadow-lg font-mono text-xs font-semibold whitespace-nowrap"
          style={{
            left: `${Math.max(8, gizmoHudState.screenX + 14)}px`,
            top: `${Math.max(8, gizmoHudState.screenY - 28)}px`,
            color: gizmoHudState.color,
          }}
        >
          {gizmoHudState.text}
        </div>
      )}

      {/* 2D 草圖即時疊加繪製與智慧型尺寸層 */}
      {isSketching && (
        <>
          <SketchOverlay
            camera={controllerRef.current?.activeCamera ?? cameraRef.current}
            plane={activeSketchPlane}
            containerRef={containerRef}
            cameraVersion={cameraTick}
          />
          <SmartDimensionOverlay
            camera={controllerRef.current?.activeCamera ?? cameraRef.current}
            plane={activeSketchPlane}
            containerRef={containerRef}
            cameraVersion={cameraTick}
          />
          <DimensionInputPopover />
        </>
      )}

      {/* SolidWorks 藍綠框選覆蓋層 */}
      {!isSketching && <BoxSelectionOverlay selectionState={boxSelection} />}

      {/* 組合件 Quick Mates 懸浮操作列 */}
      {!isSketching && isAssemblyMode && <MatePopupToolbar />}

      {/* 3D 實體表面選取懸浮迷你工具列 (SolidWorks Context Toolbar) */}
      {!isSketching && (
        <FaceContextToolbar
          visible={contextToolbarState.visible}
          position={contextToolbarState.position}
          planeDef={contextToolbarState.planeDef}
          featureId={contextToolbarState.featureId}
          isTablet={isTablet}
          onStartSketch={handleStartSketchOnFace}
          onNormalTo={handleNormalToFace}
          onEditFeature={handleEditFeatureFace}
        />
      )}

      {/* 平板專用浮動快捷／修飾動作條（僅 isTabletLayout && !isSketching 渲染） */}
      <TabletViewportControls
        onZoomToFit={() => {
          controllerRef.current?.zoomToFit();
        }}
      />

      {/* 觸控模式左下角獨立虛擬旋轉搖桿與可展開縮放滑桿 */}
      <TouchNavigationCluster controllerRef={controllerRef} />

      {/* 平板／窄螢幕精簡底部結合面板（展開時同步推升 Gizmo 與搖桿） */}
      <MateBottomSheet />
    </div>
  );
};
