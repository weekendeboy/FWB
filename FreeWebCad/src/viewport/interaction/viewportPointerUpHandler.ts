import React from 'react';
import * as THREE from 'three';
import {
  computeWorldPickThreshold,
  resolveSolidKeyFromFaceIndex,
  type SelectionRaycaster,
} from '../SelectionRaycaster';
import { computeMeshSubShapeSelectionMetadata } from '../raycast/subShapeFingerprint';
import { DatumGeometryRenderer } from '../scene/DatumGeometryRenderer';
import { ContourRegionOverlay } from '../scene/ContourRegionOverlay';
import {
  VariableFilletOverlay,
  getVariableFilletOverlayState,
  emitVariableFilletStationClick,
  computeEdgeParamAtWorldPoint,
} from '../scene/VariableFilletOverlay';
import { BoxSelectionState } from '../BoxSelectionOverlay';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { computeMeasureSummary, useMeasureStore, type MeasureTarget } from '../../store/useMeasureStore';
import { resolveSketchLineEntityIdFromEdge } from '../../workers/cad/operations/tesselate';
import { getSketchPlaneFromId, extractSketchPlaneFromMeshFace } from '../../utils/sketchPlaneMath';
import { MeshSolidSubRange } from '../../types/worker-rpc';
import { TnpSelectionIntent, TopoSubShapeRef } from '../../types/tnp';
import { SketchFeature } from '../../types/features';
import { executeBoxSelection } from '../utils/boxSelectionUtils';
import type { useContextToolbarState } from '../hooks/useContextToolbarState';
import type { ViewportController } from '../ViewportController';
import type { DatumPlaneRenderer } from '../DatumPlaneRenderer';
import type { ModelMeshGroup } from '../RenderPipeline';
import type { AssemblyRenderer } from '../AssemblyRenderer';
import type { AssemblyDatumEntity, MateTarget } from '../../types/assembly';
import type { SelectionMode } from '../../types/viewport';
import type { FeatureType } from '../../types/features';
import { isTabletLayout } from '../../utils/deviceProfile';
import {
  clampContextToolbarPosition,
  getPickPixelRadius,
} from './touchGestureState';
import { logFacePickDiag } from './facePickDiagnostics';

export function getEffectiveSelectionMode(
  baseMode: SelectionMode,
  isWaitingForSketchPlane: boolean,
  featureType?: FeatureType,
  isPickingScopeSolid = false,
  isMeasuring = false
): SelectionMode {
  if (isWaitingForSketchPlane || isPickingScopeSolid) return 'FACE';
  if (isMeasuring) {
    return baseMode === 'EDGE' || baseMode === 'VERTEX' ? baseMode : 'FACE';
  }
  if (
    baseMode === 'CONTOUR_REGION' &&
    (featureType === 'PAD' ||
      featureType === 'POCKET' ||
      featureType === 'REVOLVE' ||
      featureType === 'GROOVE')
  ) {
    return 'CONTOUR_REGION';
  }
  if (featureType === 'FILLET') {
    if (baseMode === 'VERTEX' || baseMode === 'FACE') {
      return baseMode;
    }
    return 'EDGE';
  }
  if (featureType === 'CHAMFER') {
    return baseMode === 'FACE' ? 'FACE' : 'EDGE';
  }
  if (
    featureType === 'REVOLVE' ||
    featureType === 'GROOVE' ||
    featureType === 'LINEAR_PATTERN' ||
    featureType === 'CIRCULAR_PATTERN'
  ) {
    return 'EDGE';
  }
  if (featureType === 'THICK_SOLID' || featureType === 'MIRRORED') {
    return 'FACE';
  }
  return baseMode;
}

function readOptionalSelectionIntent(obj: unknown): TnpSelectionIntent | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const val = (obj as Record<string, unknown>).selectionIntent;
  return val === 'SINGLE' || val === 'CHAIN' ? val : undefined;
}

function isChainModeEnabled(obj: unknown): boolean {
  if (!obj || typeof obj !== 'object') return false;
  const rec = obj as Record<string, unknown>;
  return rec.isChainSelectionMode === true || rec.chainSelection === true || rec.tangentPropagation === true;
}

type ContextToolbarSetter = ReturnType<typeof useContextToolbarState>['setContextToolbarState'];

export interface ViewportClickAndBoxSelectParams {
  e: React.PointerEvent<HTMLDivElement>;
  containerEl: HTMLDivElement;
  activeCam: THREE.Camera;
  controllerRef: React.MutableRefObject<ViewportController | null>;
  datumPlaneRendererRef: React.MutableRefObject<DatumPlaneRenderer | null>;
  datumGeometryRendererRef: React.MutableRefObject<DatumGeometryRenderer | null>;
  contourRegionOverlayRef: React.MutableRefObject<ContourRegionOverlay | null>;
  variableFilletOverlayRef: React.MutableRefObject<VariableFilletOverlay | null>;
  isSketching: boolean;
  modelGroupsRef: React.MutableRefObject<Map<string, ModelMeshGroup>>;
  assemblyRendererRef?: React.MutableRefObject<AssemblyRenderer | null>;
  raycasterRef: React.MutableRefObject<SelectionRaycaster | null>;
  isMouseDownRef: React.MutableRefObject<boolean>;
  dragStartRef: React.MutableRefObject<{ x: number; y: number } | null>;
  hasMovedRef: React.MutableRefObject<boolean>;
  selectionMode: ReturnType<typeof useCadStore.getState>['selectionMode'];
  select: ReturnType<typeof useCadStore.getState>['select'];
  onMeshSelect?: (pickedId: string, subIndex?: number) => void;
  setContextToolbarState: ContextToolbarSetter;
  setBoxSelection: React.Dispatch<React.SetStateAction<BoxSelectionState>>;
}

export function executeViewportClickAndBoxSelect(params: ViewportClickAndBoxSelectParams): void {
  const {
    e,
    containerEl,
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
  } = params;
  const containerRef = { current: containerEl };

      try {
        const rect = containerRef.current.getBoundingClientRect();
        const currentPos = {
          x: e.clientX - rect.left,
          y: e.clientY - rect.top,
        };

        if (!hasMovedRef.current) {
          // 單擊拾取 (Click Select)
          const mouseNDC = new THREE.Vector2(
            (currentPos.x / rect.width) * 2 - 1,
            -(currentPos.y / rect.height) * 2 + 1
          );

          const isWaiting = useUIStore.getState().isWaitingForSketchPlane;
          const isMeasuring = useUIStore.getState().activeDialog === 'MEASURE';
          const activeProp = useUIStore.getState().activePropertyManager;
          const isPickingScopeSolid = useCadStore.getState().isPickingScopeSolid;
          const effectiveMode = getEffectiveSelectionMode(
            selectionMode,
            isWaiting,
            activeProp?.featureType,
            isPickingScopeSolid,
            isMeasuring
          );

          // 組合件模式單擊選取與待結合幾何拾取
          if (useAssemblyStore.getState().isAssemblyMode && assemblyRendererRef?.current) {
            const asmState = useAssemblyStore.getState();
            const isMultiSelectActive = Boolean(
              e.ctrlKey || e.metaKey || useUIStore.getState().isMultiSelectMode
            );
            const isRebindingMate = asmState.rebindMateContext !== null;
            const isMatePicking =
              activeProp?.data?.assemblyPanel === 'MATE' || isRebindingMate || isMultiSelectActive;
            const asmPickMode: SelectionMode = isMatePicking ? 'FACE' : effectiveMode;
            const asmHit = assemblyRendererRef.current.raycast(
              mouseNDC,
              activeCam,
              asmPickMode,
              rect.height
            );
            logFacePickDiag({
              stage: 'raycast',
              pointerType: e.pointerType,
              pointerId: e.pointerId,
              selectionMode,
              effectiveMode: asmPickMode,
              isAssemblyMode: true,
              isMatePicking,
              raycastHit: asmHit
                ? {
                    id: `${asmHit.instanceId}:${asmHit.subType}:${asmHit.localIndex}`,
                    type: asmHit.subType,
                    subIndex: asmHit.localIndex,
                    distance: asmHit.distance,
                  }
                : null,
            });
            const uiState = useUIStore.getState();
            if (asmHit) {
              asmState.selectInstance(asmHit.instanceId, isMultiSelectActive);
              if (isMatePicking) {
                const proto = asmState.prototypes[asmHit.contentHash];
                const catalogDatum: AssemblyDatumEntity | undefined = proto?.entityCatalog.find(
                  (d) => d.subType === asmHit.subType && d.localIndex === asmHit.localIndex
                );
                const fallbackRef: TopoSubShapeRef = catalogDatum?.subShapeRef ?? {
                  persistentId: `${asmHit.partDocumentId}:${asmHit.subType}:${asmHit.localIndex}`,
                  sourceFeatureId: asmHit.partDocumentId,
                  subType: asmHit.subType,
                  localIndex: asmHit.localIndex,
                  fingerprint: {
                    areaOrLength: 1,
                    centroid: { x: asmHit.point.x, y: asmHit.point.y, z: asmHit.point.z },
                    normalOrDirection: asmHit.normal
                      ? { x: asmHit.normal.x, y: asmHit.normal.y, z: asmHit.normal.z }
                      : undefined,
                    adjacentSubShapeHashes: [],
                  },
                };
                const target: MateTarget = {
                  instanceId: asmHit.instanceId,
                  instancePath: [asmHit.instanceId],
                  partId: proto?.partId ?? asmHit.partDocumentId,
                  subShapeRef: fallbackRef,
                  cachedLocalDatum: catalogDatum,
                };
                const pushResult = asmState.pushPendingMateTarget(target, {
                  x: currentPos.x,
                  y: currentPos.y,
                });
                const instName = asmState.instances[asmHit.instanceId]?.name ?? asmHit.instanceId;
                const nextCount = useAssemblyStore.getState().pendingMateTargets.length;
                if (pushResult === 'DUPLICATE_FACE') {
                  uiState.setStatusMessage(
                    `已選取過「${instName}」的同一個幾何面，請點選另一零件上的面`,
                    { severity: 'warning', lockMs: 2500 }
                  );
                } else if (pushResult === 'SAME_INSTANCE') {
                  uiState.setStatusMessage(
                    `無法結合同一零件（「${instName}」），請點選另一個零件的幾何面`,
                    { severity: 'warning', lockMs: 2500 }
                  );
                } else {
                  uiState.setStatusMessage(
                    nextCount >= 2
                      ? `已選取 2/2 結合幾何（${instName}），請確認結合類型並點擊 ✓`
                      : `已選取 ${nextCount}/2 結合幾何（${instName}），請再點選另一零件的面`
                  );
                }
                logFacePickDiag({
                  stage: 'outcome',
                  pointerType: e.pointerType,
                  isAssemblyMode: true,
                  isMatePicking: true,
                  outcome: `asm_mate_${pushResult.toLowerCase()}_count_${nextCount}`,
                });
              }
            } else if (isMatePicking) {
              uiState.setStatusMessage('未點中零件幾何面，請對準零件表面再點擊一次', {
                severity: 'warning',
                lockMs: 2000,
              });
              logFacePickDiag({
                stage: 'outcome',
                pointerType: e.pointerType,
                isAssemblyMode: true,
                isMatePicking: true,
                outcome: 'asm_mate_miss',
              });
            } else if (!isMultiSelectActive) {
              asmState.clearSelection();
            }
            return;
          }
          const groups = Array.from(modelGroupsRef.current.values());
          const basePickRadius =
            effectiveMode === 'VERTEX' || effectiveMode === 'FACE' || effectiveMode === 'BODY'
              ? 8
              : 7;
          const pickPixelRadius = getPickPixelRadius(e.pointerType, basePickRadius);
          let hit = raycasterRef.current?.castRay(
            mouseNDC,
            activeCam,
            groups,
            effectiveMode,
            rect.height,
            pickPixelRadius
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
              rect.height,
              getPickPixelRadius(e.pointerType, 8)
            );
          }

          // 基準面與參考基準幾何射線求交拾取
          const threeRaycaster = new THREE.Raycaster();
          threeRaycaster.setFromCamera(mouseNDC, activeCam);

          // 共用草圖閉合區域點選切換 (Selected Contours)
          if (!isSketching && useCadStore.getState().isContourPickingActive) {
            const contourHit = contourRegionOverlayRef.current?.raycast(threeRaycaster.ray) ?? null;
            if (contourHit) {
              useCadStore.getState().toggleSelectedContourId(contourHit.id);
              const updatedCount = useCadStore.getState().selectedContourIds.length;
              useUIStore
                .getState()
                .setStatusMessage(
                  `已更新所選輪廓（面積 ${contourHit.area.toFixed(1)} mm²，共選 ${updatedCount} 區）`
                );
              return;
            }
          }

          // 變化半徑圓角控制站點球標優先拾取與邊線上快速新增站點
          const curVarFilletState = getVariableFilletOverlayState();
          if (activeProp?.featureType === 'FILLET' && curVarFilletState?.active) {
            const markerHit = variableFilletOverlayRef.current?.raycastMarkers(threeRaycaster);
            if (markerHit) {
              emitVariableFilletStationClick({
                edgePersistentId: markerHit.edgePersistentId,
                stationType: markerHit.stationType,
                controlIndex: markerHit.controlIndex,
                u: markerHit.u,
              });
              return;
            }
            if (hit && hit.target.type === 'EDGE') {
              const rawParts = hit.target.id.split(':');
              const hitFeatId = hit.meshGroup?.userData?.featureId || rawParts[0] || '';
              const hitLocalIdx =
                hit.target.subIndex ?? (rawParts.length >= 3 ? parseInt(rawParts[2], 10) : -1);
              const existingSpec = curVarFilletState.specs.find(
                (s) =>
                  s.edgeRef.localIndex === hitLocalIdx &&
                  (!hitFeatId || s.edgeRef.sourceFeatureId === hitFeatId)
              );
              if (existingSpec) {
                const u = computeEdgeParamAtWorldPoint(
                  existingSpec.edgeRef,
                  hit.point,
                  modelGroupsRef.current
                );
                emitVariableFilletStationClick({
                  edgePersistentId: existingSpec.edgeRef.persistentId,
                  stationType: 'ADD_ON_EDGE',
                  u: u ?? 0.5,
                });
                return;
              }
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

          // 選面模式（等待選草圖平面／測量／實體面選取）下，實體表面優先於半透明基準面，
          // 避免巨大預設基準面在視覺前方攔截對 3D 模型表面的點擊；點擊實體外部仍可正常選中基準面。
          const preferSolidFaceOverDatum = Boolean(
            hit &&
            hit.target.type === 'FACE' &&
            (isWaiting || isMeasuring || effectiveMode === 'FACE')
          );

          // 判定是否命中基準面（無實體模型命中，或非實體面優先情境且基準面更近）
          const isDatumHit = Boolean(
            !isDatumGeoHit &&
            !preferSolidFaceOverDatum &&
            datumHit &&
            (!hit || (hit.distance !== undefined && datumHit.distance < hit.distance))
          );

          logFacePickDiag({
            stage: 'raycast',
            pointerType: e.pointerType,
            pointerId: e.pointerId,
            selectionMode,
            effectiveMode,
            isWaitingForSketchPlane: isWaiting,
            isMeasuring,
            isAssemblyMode: false,
            raycastHit: hit
              ? {
                  id: hit.target.id,
                  type: hit.target.type,
                  subIndex: hit.target.subIndex,
                  distance: hit.distance,
                }
              : null,
            datumHit: datumHit
              ? { planeId: datumHit.planeId, distance: datumHit.distance }
              : null,
          });

          // 測量工具模式 (Evaluate -> Measure)：收集 1~2 個幾何目標並即時回報距離/面積/夾角
          if (isMeasuring) {
            const uiStateMeasure = useUIStore.getState();
            let measureTarget: MeasureTarget | null = null;

            if (hit && (hit.target.type === 'FACE' || hit.target.type === 'EDGE' || hit.target.type === 'VERTEX')) {
              const rawParts = hit.target.id.split(':');
              const featureId = hit.meshGroup?.userData?.featureId || rawParts[0] || 'solid';
              const subType: 'FACE' | 'EDGE' | 'VERTEX' =
                hit.target.type === 'FACE'
                  ? 'FACE'
                  : hit.target.type === 'EDGE'
                  ? 'EDGE'
                  : 'VERTEX';
              const localIndex =
                hit.target.subIndex ?? (rawParts.length >= 3 ? parseInt(rawParts[2], 10) : 0);
              const payload = useCadStore
                .getState()
                .meshPayloads.find((p) => p.featureId === featureId);
              const selectionMeta = computeMeshSubShapeSelectionMetadata(
                hit.meshGroup,
                subType,
                localIndex,
                {
                  pickPoint: hit.point,
                  fallbackNormal: hit.normal,
                  selectionIntent: 'SINGLE',
                }
              );
              const planarDef =
                subType === 'FACE' && payload
                  ? extractSketchPlaneFromMeshFace(payload, localIndex, featureId)
                  : null;
              const typeText = subType === 'FACE' ? '實體面' : subType === 'EDGE' ? '邊線' : '頂點';
              measureTarget = {
                id: `${featureId}:${subType}:${localIndex}`,
                label: `${typeText} #${localIndex + 1}`,
                subType,
                point: planarDef
                  ? planarDef.origin
                  : selectionMeta.fingerprint.centroid ?? {
                      x: hit.point.x,
                      y: hit.point.y,
                      z: hit.point.z,
                    },
                normal: planarDef
                  ? planarDef.normal
                  : selectionMeta.fingerprint.normalOrDirection ??
                    (hit.normal ? { x: hit.normal.x, y: hit.normal.y, z: hit.normal.z } : undefined),
                areaOrLength: selectionMeta.fingerprint.areaOrLength,
                isPlanar: subType === 'FACE' ? Boolean(planarDef) : undefined,
              };
              select(hit.target.id, false);
            } else if (isDatumHit && datumHit) {
              const doc = useCadStore.getState().document;
              const plane = getSketchPlaneFromId(datumHit.planeId, doc);
              if (plane) {
                measureTarget = {
                  id: `datum:${datumHit.planeId}`,
                  label: `基準面 (${plane.name})`,
                  subType: 'DATUM_PLANE',
                  point: plane.origin,
                  normal: plane.normal,
                  isPlanar: true,
                };
                select(datumHit.planeId, false);
              }
            }

            if (measureTarget) {
              const nextTargets = useMeasureStore.getState().addMeasureTarget(measureTarget);
              const summary = computeMeasureSummary(nextTargets);
              if (nextTargets.length === 2) {
                if (summary.parallelPlaneDistance !== undefined) {
                  uiStateMeasure.setStatusMessage(
                    `測量完成：平行面法向間距 ${summary.parallelPlaneDistance.toFixed(2)} mm`
                  );
                } else if (summary.pointToPlaneDistance !== undefined) {
                  uiStateMeasure.setStatusMessage(
                    `測量完成：點至平面法向距 ${summary.pointToPlaneDistance.toFixed(2)} mm`
                  );
                } else if (summary.distance !== undefined) {
                  const angleSuffix =
                    summary.angleDeg !== undefined ? `｜夾角 ${summary.angleDeg.toFixed(2)}°` : '';
                  uiStateMeasure.setStatusMessage(
                    `測量完成：距離 ${summary.distance.toFixed(2)} mm${angleSuffix}`
                  );
                }
              } else {
                const areaSuffix =
                  summary.singleArea !== undefined ? `（面積 ${summary.singleArea.toFixed(2)} mm²）` : '';
                uiStateMeasure.setStatusMessage(
                  `測量：已選取 ${measureTarget.label}${areaSuffix}，請再點選第 2 個幾何以計算間距`
                );
              }
              logFacePickDiag({
                stage: 'outcome',
                pointerType: e.pointerType,
                isMeasuring: true,
                outcome: `measure_added_count_${nextTargets.length}`,
              });
            } else {
              uiStateMeasure.setStatusMessage(
                '測量模式：未點中幾何面、邊線或頂點，請對準模型表面再點擊',
                { severity: 'warning', lockMs: 2200 }
              );
              logFacePickDiag({
                stage: 'outcome',
                pointerType: e.pointerType,
                isMeasuring: true,
                outcome: 'measure_miss',
              });
            }
            setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
            return;
          }

          if (isWaiting) {
            if (isDatumHit && datumHit) {
              const doc = useCadStore.getState().document;
              const plane = getSketchPlaneFromId(datumHit.planeId, doc);
              if (plane) {
                useUIStore.getState().setIsWaitingForSketchPlane(false);
                useUIStore.getState().setActiveRibbonTab('SKETCH');
                useSketchStore
                  .getState()
                  .startSketch(`sketch-${Date.now()}`, plane.id, plane, undefined);
                controllerRef.current?.setNormalToPlane(plane);
                useUIStore.getState().setStatusMessage(`已於基準面 [${plane.name}] 開啟草圖`);
                setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
                return;
              }
            }
            if (hit && hit.target.type === 'FACE') {
              const featureId = hit.meshGroup?.userData?.featureId || 'unknown';
              const localIndex = hit.target.subIndex ?? 0;
              const payload = useCadStore
                .getState()
                .meshPayloads.find((p) => p.featureId === featureId);
              if (payload) {
                const plane = extractSketchPlaneFromMeshFace(payload, localIndex, featureId);
                if (plane) {
                  useUIStore.getState().setIsWaitingForSketchPlane(false);
                  useUIStore.getState().setActiveRibbonTab('SKETCH');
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
                      fallbackNormal: plane.normal,
                      solidKey: fallbackSolidKey,
                      solidSubRanges: solidRanges,
                      selectionIntent: 'SINGLE',
                    }
                  );
                  const supportFaceRef: TopoSubShapeRef = {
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
                  useSketchStore
                    .getState()
                    .startSketch(
                      `sketch-${Date.now()}`,
                      plane.id,
                      plane,
                      supportFaceRef
                    );
                  controllerRef.current?.setNormalToPlane(plane);
                  useUIStore.getState().setStatusMessage(`已於實體平面 [${plane.name}] 開啟草圖`);
                  setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
                  logFacePickDiag({
                    stage: 'outcome',
                    pointerType: e.pointerType,
                    isWaitingForSketchPlane: true,
                    outcome: `sketch_started_on_face_${featureId}_${localIndex}`,
                  });
                  return;
                } else {
                  useUIStore
                    .getState()
                    .setStatusMessage('所點表面為曲面，請選取平坦表面或基準面以建立草圖', {
                      severity: 'warning',
                      lockMs: 2500,
                    });
                  logFacePickDiag({
                    stage: 'outcome',
                    pointerType: e.pointerType,
                    isWaitingForSketchPlane: true,
                    outcome: 'sketch_face_non_planar',
                  });
                  return;
                }
              }
            }
            useUIStore
              .getState()
              .setStatusMessage('未點中實體平坦表面或基準面，請點選模型平面再試一次', {
                severity: 'warning',
                lockMs: 2200,
              });
            logFacePickDiag({
              stage: 'outcome',
              pointerType: e.pointerType,
              isWaitingForSketchPlane: true,
              outcome: 'sketch_pick_miss',
            });
            return;
          }

          // 常規點擊選取（非等待選面狀態）
          const uiStateForPick = useUIStore.getState();
          const isTablet = isTabletLayout(uiStateForPick.layoutMode);
          const isModifierMulti = Boolean(
            e.ctrlKey || e.metaKey || e.shiftKey || uiStateForPick.isMultiSelectMode
          );

          if (isDatumGeoHit && datumGeoHit) {
            const multi = isModifierMulti;
            const pickedId = datumGeoHit.subRefId ?? datumGeoHit.featureId;
            select(pickedId, multi);
            if (!multi) {
              useCadStore.getState().setSelectedSubShapes([]);
            }
            onMeshSelect?.(pickedId);
            setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
            const typeLabel =
              datumGeoHit.datumType === 'DATUM_LINE'
                ? '基準軸'
                : datumGeoHit.datumType === 'DATUM_POINT'
                ? '基準點'
                : '局部座標系';
            useUIStore.getState().setStatusMessage(`已選取${typeLabel} [${pickedId}]`);
          } else if (isDatumHit && datumHit) {
            const multi = isModifierMulti;
            select(datumHit.planeId, multi);
            if (!multi) {
              useCadStore.getState().setSelectedSubShapes([]);
            }
            onMeshSelect?.(datumHit.planeId);

            if (!multi && !activeProp) {
              const doc = useCadStore.getState().document;
              const plane = getSketchPlaneFromId(datumHit.planeId, doc);
              if (plane) {
                const tbPos = isTablet
                  ? clampContextToolbarPosition(
                      currentPos.x + 12,
                      currentPos.y - 58,
                      rect.width,
                      rect.height,
                      300,
                      56,
                      10
                    )
                  : {
                      x: Math.min(Math.max(10, currentPos.x + 12), rect.width - 240),
                      y: Math.max(10, currentPos.y - 42),
                    };
                setContextToolbarState({
                  visible: true,
                  position: tbPos,
                  planeDef: plane,
                  featureId: datumHit.planeId,
                });
                useUIStore.getState().setStatusMessage(`已選取基準面 [${plane.name}]`);
              }
            } else {
              setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
            }
          } else if (hit) {
            if (isPickingScopeSolid && hit.target.type === 'FACE') {
              const solidRanges = hit.meshGroup?.userData?.solidSubRanges as
                | MeshSolidSubRange[]
                | undefined;
              const localFaceIdx = hit.target.subIndex ?? 0;
              const solidKey = resolveSolidKeyFromFaceIndex(solidRanges, localFaceIdx);
              if (solidKey) {
                useCadStore.getState().notifyScopeSolidPicked(solidKey);
                useUIStore
                  .getState()
                  .setStatusMessage(`已選取特徵作用實體 [${solidKey}]`);
                return;
              }
            }

            const isMultiSubShapeOp =
              activeProp?.featureType === 'FILLET' ||
              activeProp?.featureType === 'CHAMFER' ||
              activeProp?.featureType === 'THICK_SOLID' ||
              activeProp?.featureType === 'DRAFT' ||
              activeProp?.featureType === 'SURFACE_OFFSET' ||
              activeProp?.featureType === 'REPLACE_FACE';
            const multi = Boolean(isModifierMulti || isMultiSubShapeOp);
            select(hit.target.id, multi);
            onMeshSelect?.(hit.target.id, hit.target.subIndex);

            // 若處於 Assembly 組裝模式，同步選取對應零件實例以啟用 3D Triad 預擺位 Gizmo
            const assemState = useAssemblyStore.getState();
            if (assemState.isAssemblyMode) {
              const hitFeatId = hit.meshGroup?.userData?.featureId || hit.target.id.split(':')[0];
              const matchedInst = Object.values(assemState.instances).find(
                (inst) => inst.instanceId === hitFeatId || inst.partDocumentId === hitFeatId
              );
              if (matchedInst) {
                assemState.selectInstance(matchedInst.instanceId, isModifierMulti);
              }
            }

            if (hit.target.type === 'FACE' || hit.target.type === 'EDGE' || hit.target.type === 'VERTEX') {
              const rawParts = hit.target.id.split(':');
              const featureId = hit.meshGroup?.userData?.featureId || rawParts[0] || 'unknown';
              const subType: 'FACE' | 'EDGE' | 'VERTEX' =
                hit.target.type === 'FACE'
                  ? 'FACE'
                  : hit.target.type === 'EDGE'
                  ? 'EDGE'
                  : 'VERTEX';
              const localIndex = hit.target.subIndex ?? (rawParts.length >= 3 ? parseInt(rawParts[2], 10) : 0);

              const payload = useCadStore
                .getState()
                .meshPayloads.find((p) => p.featureId === featureId);
              const solidRanges =
                payload?.solidSubRanges ??
                (hit.meshGroup?.faceMesh?.geometry?.userData?.solidSubRanges as
                  | MeshSolidSubRange[]
                  | undefined) ??
                hit.meshGroup?.userData?.solidSubRanges;
              const fallbackSolidKey =
                subType === 'FACE'
                  ? resolveSolidKeyFromFaceIndex(solidRanges, localIndex) ?? undefined
                  : undefined;
              const explicitIntent =
                readOptionalSelectionIntent(hit) ?? readOptionalSelectionIntent(activeProp);
              const isChainSelectionMode =
                isChainModeEnabled(hit) || isChainModeEnabled(activeProp);

              const selectionMeta = computeMeshSubShapeSelectionMetadata(
                hit.meshGroup,
                subType,
                localIndex,
                {
                  pickPoint: hit.point,
                  fallbackNormal: hit.normal,
                  solidKey: fallbackSolidKey,
                  solidSubRanges: solidRanges,
                  selectionIntent: explicitIntent,
                  isChainSelectionMode,
                }
              );
              const fingerprint = selectionMeta.fingerprint;

              let persistentId = `${featureId}:${subType === 'FACE' ? 'Face' : subType === 'EDGE' ? 'Edge' : 'Vertex'}:${localIndex}`;
              let sketchEntityId: string | undefined;
              if (subType === 'EDGE') {
                const doc = useCadStore.getState().document;
                let sketchFeat: SketchFeature | undefined;
                if (doc) {
                  for (const body of doc.bodies) {
                    const found = body.features.find(
                      (f): f is SketchFeature => f.id === featureId && f.type === 'SKETCH'
                    );
                    if (found) {
                      sketchFeat = found;
                      break;
                    }
                  }
                }
                if (sketchFeat) {
                  const edgeEntityIds = hit.meshGroup?.edgeLines?.geometry?.userData?.edgeEntityIds as
                    | string[]
                    | undefined;
                  const lineEntityId = resolveSketchLineEntityIdFromEdge(
                    sketchFeat,
                    edgeEntityIds,
                    localIndex,
                    fingerprint.centroid,
                    fingerprint.normalOrDirection
                  );
                  if (lineEntityId) {
                    persistentId = lineEntityId;
                    sketchEntityId = lineEntityId;
                  }
                }
              }

              const subShapeRef: TopoSubShapeRef = {
                persistentId,
                sourceFeatureId: featureId,
                subType,
                localIndex,
                fingerprint,
                ...(selectionMeta.sourceSolidKey !== undefined
                  ? { sourceSolidKey: selectionMeta.sourceSolidKey }
                  : {}),
                ...(sketchEntityId !== undefined ? { sketchEntityId } : {}),
                ...(selectionMeta.pickPoint !== undefined
                  ? { pickPoint: selectionMeta.pickPoint }
                  : {}),
                ...(selectionMeta.edgePickParam !== undefined
                  ? { edgePickParam: selectionMeta.edgePickParam }
                  : {}),
                selectionIntent: selectionMeta.selectionIntent,
                ...(selectionMeta.adjacentSupportFaces !== undefined
                  ? { adjacentSupportFaces: selectionMeta.adjacentSupportFaces }
                  : {}),
                ...(selectionMeta.incidentEdgeHints !== undefined
                  ? { incidentEdgeHints: selectionMeta.incidentEdgeHints }
                  : {}),
              };
              useCadStore.getState().addSubShapeSelection(subShapeRef, multi);

              // 若為單選平坦表面 (FACE) 且無多選、非特徵次級圖元拾取模式，彈出 FaceContextToolbar
              if (subType === 'FACE' && !multi && !activeProp) {
                const payload = useCadStore
                  .getState()
                  .meshPayloads.find((p) => p.featureId === featureId);
                if (payload) {
                  const plane = extractSketchPlaneFromMeshFace(payload, localIndex, featureId);
                  if (plane) {
                    const tbPos = isTablet
                      ? clampContextToolbarPosition(
                          currentPos.x + 12,
                          currentPos.y - 58,
                          rect.width,
                          rect.height,
                          300,
                          56,
                          10
                        )
                      : {
                          x: Math.min(Math.max(10, currentPos.x + 12), rect.width - 240),
                          y: Math.max(10, currentPos.y - 42),
                        };
                    setContextToolbarState({
                      visible: true,
                      position: tbPos,
                      planeDef: plane,
                      featureId,
                    });
                  } else {
                    setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
                  }
                } else {
                  setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
                }
              } else {
                setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
              }
            }
          } else if (!isModifierMulti && !activeProp) {
            // 點擊空白處取消選取
            useCadStore.getState().clearSelection();
            useCadStore.getState().setSelectedSubShapes([]);
            datumPlaneRendererRef.current?.setSelectedPlaneIds([]);
            datumGeometryRendererRef.current?.setSelectedIds([]);
            setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
          }
        } else {
          // 框選結束 (Box Selection Finished)
          logFacePickDiag({
            stage: 'outcome',
            pointerType: e.pointerType,
            hasMoved: true,
            selectionMode,
            earlyReturnReason: 'box_selection_branch_taken',
          });
          if (dragStartRef.current) {
            const selectedFeatureIds = executeBoxSelection(
              dragStartRef.current.x,
              dragStartRef.current.y,
              currentPos.x,
              currentPos.y,
              rect,
              activeCam,
              modelGroupsRef.current
            );
            if (selectedFeatureIds.length > 0) {
              selectedFeatureIds.forEach((id) => select(id, true));
            }
          }
        }
      } finally {
        // 重設框選狀態：放開滑鼠時無論任何分支或早退，100% 重設框選狀態，徹底杜絕後續滑鼠移動誤判為框選拖曳
        isMouseDownRef.current = false;
        dragStartRef.current = null;
        hasMovedRef.current = false;
        setBoxSelection({
          isActive: false,
          startX: 0,
          startY: 0,
          currentX: 0,
          currentY: 0,
        });
      }
}
