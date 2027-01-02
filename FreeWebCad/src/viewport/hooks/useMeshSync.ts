/**
 * Worker 網格資料 (TransferableMeshPayload) 與 Three.js BufferGeometry/Mesh 映射同步與 GPU 釋放 Hook
 * File: FreeWebCad/src/viewport/hooks/useMeshSync.ts
 */

import React, { useEffect, useRef, useMemo } from 'react';
import * as THREE from 'three';
import { ViewportController } from '../ViewportController';
import { SelectionRaycaster } from '../SelectionRaycaster';
import { PreviewMeshRenderer } from '../PreviewMeshRenderer';
import { DatumPlaneRenderer } from '../DatumPlaneRenderer';
import { DatumGeometryRenderer } from '../scene/DatumGeometryRenderer';
import {
  createModelMeshGroup,
  disposeModelGroup,
  applyViewportStyleToGroup,
  applySelectionModeToGroup,
  getBvhBuildCount,
  resetBvhBuildCount,
  ModelMeshGroup,
} from '../RenderPipeline';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import type { DocumentTree } from '../../types/document';
import type { ViewportStyle, SelectionMode } from '../../types/viewport';
import {
  DatumPlaneFeature,
  DatumLineFeature,
  DatumPointFeature,
  CoordinateSystemFeature,
  SketchFeature,
} from '../../types/features';
import { tessellateSketchWireframe } from '../../workers/cad/operations/sketchWireframeTesselate';
import {
  computeSketchBoundingBox,
  computeSceneBoundingBox,
} from '../utils/viewportBoundingBox';

export interface MeshSyncStats {
  meshSyncCount: number;
  meshGroupsCreatedCount: number;
  bvhBuildCount: number;
  styleUpdateCount: number;
  selectionModeUpdateCount: number;
  zoomToFitCount: number;
}

const meshSyncCounters = {
  meshSyncCount: 0,
  meshGroupsCreatedCount: 0,
  styleUpdateCount: 0,
  selectionModeUpdateCount: 0,
  zoomToFitCount: 0,
};

/**
 * 讀取視埠網格同步、樣式/選取模式更新與 BVH 重建遙測統計（唯讀副本）
 */
export function getMeshSyncStats(): MeshSyncStats {
  return {
    ...meshSyncCounters,
    bvhBuildCount: getBvhBuildCount(),
  };
}

/**
 * 重置視埠網格同步與 BVH 統計計數器
 */
export function resetMeshSyncStats(): void {
  meshSyncCounters.meshSyncCount = 0;
  meshSyncCounters.meshGroupsCreatedCount = 0;
  meshSyncCounters.styleUpdateCount = 0;
  meshSyncCounters.selectionModeUpdateCount = 0;
  meshSyncCounters.zoomToFitCount = 0;
  resetBvhBuildCount();
}

export interface SavedPreviewOpacityState {
  faceTransparent: boolean;
  faceOpacity: number;
  faceDepthWrite: boolean;
  edgeTransparent: boolean;
  edgeOpacity: number;
  edgeDepthWrite: boolean;
}

/**
 * 釋放單一 ModelMeshGroup 的場景掛載與所有 GPU 資源 (BufferGeometry、boundsTree、dedicated Material)
 */
export function disposeMeshGroupEntry(
  scene: THREE.Scene,
  group: ModelMeshGroup,
  savedPreviewOpacityMap?: WeakMap<ModelMeshGroup, SavedPreviewOpacityState>
): void {
  scene.remove(group);
  disposeModelGroup(group);
  savedPreviewOpacityMap?.delete(group);
}

/**
 * 釋放場景與映射表內所有 ModelMeshGroup 的 GPU 資源並清空 Map
 */
export function disposeAllMeshGroups(
  scene: THREE.Scene,
  modelGroups: Map<string, ModelMeshGroup>,
  savedPreviewOpacityMap?: WeakMap<ModelMeshGroup, SavedPreviewOpacityState>
): void {
  modelGroups.forEach((group) => {
    disposeMeshGroupEntry(scene, group, savedPreviewOpacityMap);
  });
  modelGroups.clear();
}

/**
 * 安全替換或寫入指定 featureId 的 ModelMeshGroup；若已存在舊實例則先完整釋放，禁止直接覆寫引用
 */
export function replaceOrInsertMeshGroup(
  scene: THREE.Scene,
  modelGroups: Map<string, ModelMeshGroup>,
  featureId: string,
  nextGroup: ModelMeshGroup,
  savedPreviewOpacityMap?: WeakMap<ModelMeshGroup, SavedPreviewOpacityState>
): void {
  const existing = modelGroups.get(featureId);
  if (existing && existing !== nextGroup) {
    disposeMeshGroupEntry(scene, existing, savedPreviewOpacityMap);
  }
  scene.add(nextGroup);
  modelGroups.set(featureId, nextGroup);
}

export interface SyncMeshGroupsParams {
  scene: THREE.Scene;
  modelGroups: Map<string, ModelMeshGroup>;
  payloads: TransferableMeshPayload[];
  document: DocumentTree | null | undefined;
  viewportStyle: ViewportStyle;
  selectionMode: SelectionMode;
  savedPreviewOpacityMap?: WeakMap<ModelMeshGroup, SavedPreviewOpacityState>;
}

/**
 * 熱替換場景內所有特徵網格：先釋放全部舊 BufferGeometry（含 boundsTree）與專屬 Material，再建立並掛載新群組
 */
export function syncMeshGroupsInScene(params: SyncMeshGroupsParams): void {
  const {
    scene,
    modelGroups,
    payloads,
    document,
    viewportStyle,
    selectionMode,
    savedPreviewOpacityMap,
  } = params;

  disposeAllMeshGroups(scene, modelGroups, savedPreviewOpacityMap);
  meshSyncCounters.meshSyncCount += 1;

  if (!payloads || payloads.length === 0) {
    return;
  }

  const visibilityMap = new Map<string, boolean>();
  const sketchMap = new Map<string, SketchFeature>();
  if (document) {
    for (const body of document.bodies) {
      for (const feat of body.features) {
        visibilityMap.set(feat.id, feat.isVisible ?? true);
        if (feat.type === 'SKETCH') {
          sketchMap.set(feat.id, feat as SketchFeature);
        }
      }
    }
  }

  for (const payload of payloads) {
    const sketchFeat = sketchMap.get(payload.featureId);
    let effectivePayload = payload;
    let edgeEntityIds: string[] | undefined;

    if (sketchFeat && sketchFeat.plane) {
      const wf = tessellateSketchWireframe(
        sketchFeat.id,
        sketchFeat.entities,
        sketchFeat.plane
      );
      effectivePayload = {
        ...payload,
        edgePositions: wf.payload.edgePositions,
        edgeIdMap: wf.payload.edgeIdMap,
        vertexPositions:
          wf.payload.vertexPositions.length > 0
            ? wf.payload.vertexPositions
            : payload.vertexPositions,
      };
      edgeEntityIds = wf.edgeEntityIds;
    }

    const group = createModelMeshGroup(effectivePayload);
    meshSyncCounters.meshGroupsCreatedCount += 1;
    const isCurvePayload = effectivePayload.bodyKind === 'CURVE';
    if (sketchFeat) {
      group.userData.isSketchProfile = true;
      group.faceMesh.visible = false;
      group.edgeLines.material.color.setHex(0x0ea5e9);
    } else if (isCurvePayload) {
      group.userData.isReferenceCurve = true;
    }
    if (edgeEntityIds) {
      group.edgeLines.geometry.userData.edgeEntityIds = edgeEntityIds;
    }
    applyViewportStyleToGroup(group, viewportStyle);
    applySelectionModeToGroup(group, selectionMode);
    if (isCurvePayload) {
      group.faceMesh.visible = false;
      group.edgeLines.visible = true;
      group.edgeLines.material.color.setHex(0x14b8a6);
    }
    const isVis = visibilityMap.get(payload.featureId) ?? true;
    group.visible = isVis;
    replaceOrInsertMeshGroup(
      scene,
      modelGroups,
      payload.featureId,
      group,
      savedPreviewOpacityMap
    );
  }
}

export interface UseMeshSyncProps {
  sceneRef: React.RefObject<THREE.Scene | null>;
  controllerRef: React.RefObject<ViewportController | null>;
  modelGroupsRef: React.MutableRefObject<Map<string, ModelMeshGroup>>;
  raycasterRef: React.RefObject<SelectionRaycaster | null>;
  previewRendererRef: React.RefObject<PreviewMeshRenderer | null>;
  datumPlaneRendererRef: React.RefObject<DatumPlaneRenderer | null>;
  datumGeometryRendererRef?: React.RefObject<DatumGeometryRenderer | null>;
  activePayloads: TransferableMeshPayload[];
  activePreview: TransferableMeshPayload | null | undefined;
  activeSketchPlane: SketchPlaneDefinition;
  contextRestoreTick?: number;
  requestRender?: () => void;
}

export function useMeshSync({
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
  contextRestoreTick = 0,
  requestRender,
}: UseMeshSyncProps) {
  const {
    selectionMode,
    selectedIds,
    selectedSubShapes,
    hoveredSubShape,
    highlightedSolidKey,
    activeContourSketchId,
    document,
  } = useCadStore();

  const {
    viewportStyle,
    cameraProjection,
    visibleItems,
    activePropertyManager,
  } = useUIStore();

  const { isSketching } = useSketchStore();

  const tempAxisSketchRef = useRef<{
    sketchId: string;
    isTemporaryGroup: boolean;
    prevVisible: boolean;
  } | null>(null);

  const savedPreviewOpacityRef = useRef<WeakMap<ModelMeshGroup, SavedPreviewOpacityState>>(
    new WeakMap()
  );

  // 最新非同步讀取用 refs：讓重度幾何/BVH 同步 Effect 僅於 activePayloads 或 contextRestoreTick 變更時重建
  const documentRef = useRef(document);
  documentRef.current = document;
  const viewportStyleRef = useRef(viewportStyle);
  viewportStyleRef.current = viewportStyle;
  const selectionModeRef = useRef(selectionMode);
  selectionModeRef.current = selectionMode;
  const requestRenderRef = useRef(requestRender);
  requestRenderRef.current = requestRender;
  const prevPayloadsRef = useRef<TransferableMeshPayload[] | null>(null);

  // 模型資料熱替換連動：於 payload 集合變更或 WebGL Context 恢復時重建幾何與 BVH
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    const payloadsChanged = prevPayloadsRef.current !== activePayloads;
    prevPayloadsRef.current = activePayloads;

    tempAxisSketchRef.current = null;
    const modelGroups = modelGroupsRef.current;
    const savedPreviewOpacityMap = savedPreviewOpacityRef.current;

    syncMeshGroupsInScene({
      scene,
      modelGroups,
      payloads: activePayloads ?? [],
      document: documentRef.current,
      viewportStyle: viewportStyleRef.current,
      selectionMode: selectionModeRef.current,
      savedPreviewOpacityMap,
    });

    if (payloadsChanged && activePayloads && activePayloads.length > 0 && controllerRef.current) {
      controllerRef.current.zoomToFit();
      meshSyncCounters.zoomToFitCount += 1;
    }

    requestRenderRef.current?.();

    return () => {
      disposeAllMeshGroups(scene, modelGroups, savedPreviewOpacityMap);
    };
  }, [activePayloads, contextRestoreTick, sceneRef, controllerRef, modelGroupsRef]);

  // 3D 參考曲線 (HELIX) 選取高亮顏色連動
  useEffect(() => {
    modelGroupsRef.current.forEach((group, featId) => {
      if (group.userData?.isReferenceCurve) {
        const isSelected = selectedIds.includes(featId);
        group.edgeLines.material.color.setHex(isSelected ? 0x38bdf8 : 0x14b8a6);
      }
    });
    requestRenderRef.current?.();
  }, [selectedIds, activePayloads, modelGroupsRef]);

  // 解析旋轉填料/除料、3D 陣列或共用草圖輪廓拾取期間所需顯示線框之草圖特徵
  const targetAxisSketch = useMemo(() => {
    if (!document || !activePropertyManager) {
      return null;
    }
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return null;
    const sketches = activeBody.features.filter(
      (f): f is SketchFeature => f.type === 'SKETCH'
    );
    if (sketches.length === 0) return null;

    if (activeContourSketchId) {
      const activeContourSketch = sketches.find((s) => s.id === activeContourSketchId);
      if (activeContourSketch) return activeContourSketch;
    }

    const fType = activePropertyManager.featureType;
    if (
      fType !== 'REVOLVE' &&
      fType !== 'GROOVE' &&
      fType !== 'LINEAR_PATTERN' &&
      fType !== 'CIRCULAR_PATTERN'
    ) {
      return null;
    }

    if (activePropertyManager.editingFeatureId) {
      const feat = activeBody.features.find(
        (f) => f.id === activePropertyManager.editingFeatureId
      );
      if (feat && 'profileSketchId' in feat && typeof feat.profileSketchId === 'string') {
        const found = sketches.find((s) => s.id === feat.profileSketchId);
        if (found) return found;
      }
    }
    return sketches[sketches.length - 1];
  }, [document, activePropertyManager, activeContourSketchId]);

  // 當開啟旋轉或陣列面板時，若輪廓草圖為隱藏狀態，暫時將該草圖線條顯示以供拾取旋轉軸/方向
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;

    const cleanupTempSketch = () => {
      const info = tempAxisSketchRef.current;
      if (!info) return;
      const group = modelGroupsRef.current.get(info.sketchId);
      if (group) {
        if (info.isTemporaryGroup) {
          disposeMeshGroupEntry(scene, group, savedPreviewOpacityRef.current);
          modelGroupsRef.current.delete(info.sketchId);
        } else {
          group.visible = info.prevVisible;
          applyViewportStyleToGroup(group, viewportStyleRef.current);
        }
      }
      tempAxisSketchRef.current = null;
    };

    if (!targetAxisSketch) {
      cleanupTempSketch();
      return;
    }

    const existingGroup = modelGroupsRef.current.get(targetAxisSketch.id);
    if (existingGroup) {
      if (!tempAxisSketchRef.current) {
        tempAxisSketchRef.current = {
          sketchId: targetAxisSketch.id,
          isTemporaryGroup: false,
          prevVisible: existingGroup.visible,
        };
      }
      existingGroup.visible = true;
      existingGroup.edgeLines.visible = true;
    } else {
      cleanupTempSketch();
      if (targetAxisSketch.plane) {
        const wf = tessellateSketchWireframe(
          targetAxisSketch.id,
          targetAxisSketch.entities,
          targetAxisSketch.plane
        );
        const group = createModelMeshGroup({
          ...wf.payload,
          facePositions: new Float32Array(0),
          faceNormals: new Float32Array(0),
          faceIndices: new Uint32Array(0),
        });
        group.userData.isSketchProfile = true;
        group.faceMesh.visible = false;
        group.edgeLines.visible = true;
        group.edgeLines.material.color.setHex(0x0ea5e9);
        if (wf.edgeEntityIds) {
          group.edgeLines.geometry.userData.edgeEntityIds = wf.edgeEntityIds;
        }
        replaceOrInsertMeshGroup(
          scene,
          modelGroupsRef.current,
          targetAxisSketch.id,
          group,
          savedPreviewOpacityRef.current
        );
        tempAxisSketchRef.current = {
          sketchId: targetAxisSketch.id,
          isTemporaryGroup: true,
          prevVisible: false,
        };
      }
    }

    return cleanupTempSketch;
  }, [targetAxisSketch, activePayloads, sceneRef, modelGroupsRef]);

  // 即時預覽網格更新連動 (SolidWorks 黃色半透明特徵預覽)
  const isTransformPreviewActive =
    Boolean(activePreview) &&
    (activePropertyManager?.featureType === 'LINEAR_PATTERN' ||
      activePropertyManager?.featureType === 'CIRCULAR_PATTERN' ||
      activePropertyManager?.featureType === 'MIRRORED' ||
      activePropertyManager?.featureType === 'MOVE_BODY' ||
      activePropertyManager?.featureType === 'THICK_SOLID');

  useEffect(() => {
    const previewRenderer = previewRendererRef.current;
    previewRenderer?.setPreviewPayload(activePreview ?? null);
    requestRenderRef.current?.();
    return () => {
      previewRenderer?.clear();
      requestRenderRef.current?.();
    };
  }, [activePreview, previewRendererRef]);

  // 3D 陣列/鏡射預覽期間半透明化原有不透明本體與減淡舊接縫邊（保留邊線可見供拾取方向/軸線）
  useEffect(() => {
    const restoreAllGroups = () => {
      modelGroupsRef.current.forEach((group, featId) => {
        if (group.userData?.isSketchProfile) return;
        const saved = savedPreviewOpacityRef.current.get(group);
        if (saved) {
          const faceMat = group.faceMesh.material;
          const edgeMat = group.edgeLines.material;
          faceMat.transparent = saved.faceTransparent;
          faceMat.opacity = saved.faceOpacity;
          faceMat.depthWrite = saved.faceDepthWrite;
          faceMat.needsUpdate = true;
          edgeMat.transparent = saved.edgeTransparent;
          edgeMat.opacity = saved.edgeOpacity;
          edgeMat.depthWrite = saved.edgeDepthWrite;
          edgeMat.needsUpdate = true;
          savedPreviewOpacityRef.current.delete(group);
        }
        applyViewportStyleToGroup(group, viewportStyle);
        if (tempAxisSketchRef.current?.sketchId === featId) {
          group.edgeLines.visible = true;
        }
        applySelectionModeToGroup(group, selectionMode);
      });
    };

    if (!isTransformPreviewActive) {
      restoreAllGroups();
      return;
    }

    modelGroupsRef.current.forEach((group) => {
      if (group.userData?.isSketchProfile) return;
      const faceMat = group.faceMesh.material;
      const edgeMat = group.edgeLines.material;
      if (!savedPreviewOpacityRef.current.has(group)) {
        savedPreviewOpacityRef.current.set(group, {
          faceTransparent: faceMat.transparent,
          faceOpacity: faceMat.opacity,
          faceDepthWrite: faceMat.depthWrite,
          edgeTransparent: edgeMat.transparent,
          edgeOpacity: edgeMat.opacity,
          edgeDepthWrite: edgeMat.depthWrite,
        });
      }
      faceMat.transparent = true;
      faceMat.opacity = 0.22;
      faceMat.depthWrite = false;
      faceMat.needsUpdate = true;
      edgeMat.transparent = true;
      edgeMat.opacity = 0.12;
      edgeMat.depthWrite = false;
      edgeMat.needsUpdate = true;
      group.edgeLines.visible = true;
    });

    requestRenderRef.current?.();

    return () => {
      restoreAllGroups();
      requestRenderRef.current?.();
    };
  }, [
    isTransformPreviewActive,
    activePayloads,
    viewportStyle,
    selectionMode,
    modelGroupsRef,
  ]);

  // 基準面與參考幾何特徵集合萃取
  const { datumPlanes, datumLines, datumPoints, coordSystems } = useMemo(() => {
    const planes: DatumPlaneFeature[] = [];
    const lines: DatumLineFeature[] = [];
    const points: DatumPointFeature[] = [];
    const css: CoordinateSystemFeature[] = [];
    if (!document) {
      return { datumPlanes: planes, datumLines: lines, datumPoints: points, coordSystems: css };
    }
    const activeBodyId = document.activeBodyId ?? document.bodies[0]?.id;
    const rIdx = document.rollbackIndex ?? -1;
    for (const body of document.bodies) {
      const effective =
        body.id === activeBodyId && rIdx >= 0 && rIdx < body.features.length
          ? body.features.slice(0, rIdx + 1)
          : body.features;
      for (const feat of effective) {
        if (feat.type === 'DATUM_PLANE') {
          planes.push(feat as DatumPlaneFeature);
        } else if (feat.type === 'DATUM_LINE') {
          lines.push(feat as DatumLineFeature);
        } else if (feat.type === 'DATUM_POINT') {
          points.push(feat as DatumPointFeature);
        } else if (feat.type === 'COORDINATE_SYSTEM') {
          css.push(feat as CoordinateSystemFeature);
        }
      }
    }
    return { datumPlanes: planes, datumLines: lines, datumPoints: points, coordSystems: css };
  }, [document]);

  // 計算全域實體包圍盒以自適應縮放基準面大小
  const combinedBoundingBox = useMemo(() => {
    if (!activePayloads || activePayloads.length === 0) return null;
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (const p of activePayloads) {
      if (p.boundingBox) {
        minX = Math.min(minX, p.boundingBox.min.x);
        minY = Math.min(minY, p.boundingBox.min.y);
        minZ = Math.min(minZ, p.boundingBox.min.z);
        maxX = Math.max(maxX, p.boundingBox.max.x);
        maxY = Math.max(maxY, p.boundingBox.max.y);
        maxZ = Math.max(maxZ, p.boundingBox.max.z);
      }
    }
    if (!Number.isFinite(minX)) return null;
    return { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } };
  }, [activePayloads]);

  // 3D 視埠基準面渲染與可見性連動
  useEffect(() => {
    const renderer = datumPlaneRendererRef.current;
    if (!renderer) return;
    const isGlobalVis = visibleItems?.datumPlanes ?? true;
    renderer.updatePlanes(datumPlanes, isGlobalVis, combinedBoundingBox);
    requestRenderRef.current?.();
  }, [datumPlanes, visibleItems?.datumPlanes, combinedBoundingBox, datumPlaneRendererRef]);

  // 新建空白文件時重置視角，避免殘留前一份模型的緊密縮放距離
  const prevDocIdRef = useRef<string | null>(document?.id ?? null);
  useEffect(() => {
    const curDocId = document?.id ?? null;
    if (curDocId && prevDocIdRef.current && curDocId !== prevDocIdRef.current) {
      if (!activePayloads || activePayloads.length === 0) {
        controllerRef.current?.resetViewOrientation();
        requestRenderRef.current?.();
      }
    }
    prevDocIdRef.current = curDocId;
  }, [document?.id, activePayloads, controllerRef]);

  // 3D 視埠基準面選取高亮狀態連動
  useEffect(() => {
    datumPlaneRendererRef.current?.setSelectedPlaneIds(selectedIds);
    requestRenderRef.current?.();
  }, [selectedIds, datumPlaneRendererRef]);

  // 3D 視埠基準軸/基準點/局部座標系渲染與可見性連動
  useEffect(() => {
    const renderer = datumGeometryRendererRef?.current;
    if (!renderer) return;
    renderer.updateGeometries({
      lines: datumLines,
      points: datumPoints,
      coordSystems,
      visibleAxes: visibleItems?.axes ?? true,
      visiblePoints: visibleItems?.datumPoints ?? true,
      visibleCoordSystems: visibleItems?.coordSystems ?? true,
      boundingBox: combinedBoundingBox,
    });
    requestRenderRef.current?.();
  }, [
    datumLines,
    datumPoints,
    coordSystems,
    visibleItems?.axes,
    visibleItems?.datumPoints,
    visibleItems?.coordSystems,
    combinedBoundingBox,
    datumGeometryRendererRef,
  ]);

  // 3D 視埠參考幾何選取高亮狀態連動
  useEffect(() => {
    datumGeometryRendererRef?.current?.setSelectedIds(selectedIds);
    requestRenderRef.current?.();
  }, [selectedIds, datumGeometryRendererRef]);

  // 特徵與實體顯隱連動 (F3)：當 feature.isVisible 改變時，即時同步更新對應 ModelMeshGroup.visible
  useEffect(() => {
    if (!document) return;
    const visibilityMap = new Map<string, boolean>();
    for (const body of document.bodies) {
      for (const feat of body.features) {
        visibilityMap.set(feat.id, feat.isVisible ?? true);
      }
    }
    modelGroupsRef.current.forEach((group, featId) => {
      const isVis = visibilityMap.get(featId) ?? true;
      group.visible = tempAxisSketchRef.current?.sketchId === featId ? true : isVis;
    });
    requestRenderRef.current?.();
  }, [document, modelGroupsRef]);

  // 持久選取子圖元天藍亮顯連動 (SolidWorks #0284c7)：同步 selectedSubShapes 與模型更新
  useEffect(() => {
    const raycaster = raycasterRef.current;
    if (!raycaster) return;
    const groups = Array.from(modelGroupsRef.current.values());
    raycaster.syncSelectedSubShapes(selectedSubShapes, groups);
    requestRenderRef.current?.();
  }, [selectedSubShapes, activePayloads, document, raycasterRef, modelGroupsRef]);

  // 屬性面板清單懸停子圖元亮顯連動（如 Fillet 邊線清單懸停預覽）
  useEffect(() => {
    const raycaster = raycasterRef.current;
    if (!raycaster || isSketching) return;
    const groups = Array.from(modelGroupsRef.current.values());
    raycaster.highlightSubShapeRef(hoveredSubShape, groups);
    requestRenderRef.current?.();
  }, [hoveredSubShape, isSketching, activePayloads, document, raycasterRef, modelGroupsRef]);

  // 多實體 Solid Bodies 單體高亮連動 (青綠色 #06b6d4)：同步 highlightedSolidKey 與模型更新
  useEffect(() => {
    const raycaster = raycasterRef.current;
    if (!raycaster) return;
    const groups = Array.from(modelGroupsRef.current.values());
    raycaster.highlightSolid(groups, highlightedSolidKey);
    requestRenderRef.current?.();
  }, [highlightedSolidKey, activePayloads, document, raycasterRef, modelGroupsRef]);

  // 進入草圖模式時清除懸停預覽高亮
  useEffect(() => {
    if (isSketching) {
      raycasterRef.current?.clearHighlight();
      requestRenderRef.current?.();
    }
  }, [isSketching, raycasterRef]);

  // 視埠顯示樣式輕量更新連動（不重建幾何、BVH，亦不觸發 zoomToFit）
  useEffect(() => {
    meshSyncCounters.styleUpdateCount += 1;
    const savedPreviewOpacityMap = savedPreviewOpacityRef.current;
    modelGroupsRef.current.forEach((group, featId) => {
      if (savedPreviewOpacityMap.has(group)) {
        return;
      }
      applyViewportStyleToGroup(group, viewportStyle);
      if (tempAxisSketchRef.current?.sketchId === featId) {
        group.edgeLines.visible = true;
      }
    });
    requestRenderRef.current?.();
  }, [viewportStyle, modelGroupsRef]);

  // 選取模式輕量更新連動（僅切換 vertexPoints 可見度，不重建幾何、BVH 或觸發 zoomToFit）
  useEffect(() => {
    meshSyncCounters.selectionModeUpdateCount += 1;
    modelGroupsRef.current.forEach((group) => {
      applySelectionModeToGroup(group, selectionMode);
    });
    requestRenderRef.current?.();
  }, [selectionMode, modelGroupsRef]);

  // 視埠相機投影模式 (透視 / 正交) 連動
  useEffect(() => {
    controllerRef.current?.setProjectionMode(cameraProjection);
    requestRenderRef.current?.();
  }, [cameraProjection, controllerRef]);

  // 動態包圍盒提供器：供 F 鍵最適縮放即時取得草圖圖元或 3D 實體模型範圍
  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;

    controller.setBoundingBoxProvider(() => {
      const sketchState = useSketchStore.getState();
      if (sketchState.isSketching) {
        const effectivePlane = sketchState.plane ?? activeSketchPlane;
        return computeSketchBoundingBox(sketchState.entities, effectivePlane);
      }
      if (sceneRef.current) {
        return computeSceneBoundingBox(sceneRef.current);
      }
      return null;
    });
  }, [activeSketchPlane, controllerRef, sceneRef]);

  return {
    tempAxisSketchRef,
  };
}
