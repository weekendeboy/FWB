/**
 * SolidWorks 表面選取懸浮迷你快捷工具列狀態與動作 Hook
 * File: FreeWebCad/src/viewport/hooks/useContextToolbarState.ts
 */

import React, { useState, useEffect, useCallback } from 'react';
import { ViewportController } from '../ViewportController';
import { ModelMeshGroup } from '../RenderPipeline';
import { resolveSolidKeyFromFaceIndex } from '../SelectionRaycaster';
import { computeMeshSubShapeSelectionMetadata } from '../raycast/subShapeFingerprint';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import { TopoSubShapeRef } from '../../types/tnp';
import { MeshSolidSubRange } from '../../types/worker-rpc';
import {
  FeatureNode,
  FilletFeature,
  ChamferFeature,
  ThickSolidFeature,
} from '../../types/features';

export interface UseContextToolbarStateProps {
  controllerRef: React.RefObject<ViewportController | null>;
  modelGroupsRef: React.MutableRefObject<Map<string, ModelMeshGroup>>;
}

export function useContextToolbarState({
  controllerRef,
  modelGroupsRef,
}: UseContextToolbarStateProps) {
  const { isSketching } = useSketchStore();
  const activeDialog = useUIStore((s) => s.activeDialog);
  const selectedSubShapes = useCadStore((s) => s.selectedSubShapes);
  const selectedIds = useCadStore((s) => s.selectedIds);

  const [contextToolbarState, setContextToolbarState] = useState<{
    visible: boolean;
    position: { x: number; y: number };
    planeDef: SketchPlaneDefinition | null;
    featureId: string;
  }>({
    visible: false,
    position: { x: 0, y: 0 },
    planeDef: null,
    featureId: '',
  });

  useEffect(() => {
    if (isSketching || activeDialog === 'MEASURE') {
      setContextToolbarState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }
    setContextToolbarState((prev) => {
      if (!prev.visible) return prev;
      const isSubShapeSelected = selectedSubShapes.some(
        (s) => s.sourceFeatureId === prev.featureId
      );
      const isFeatureSelected = selectedIds.includes(prev.featureId);
      if (!isSubShapeSelected && !isFeatureSelected) {
        return { ...prev, visible: false };
      }
      return prev;
    });
  }, [selectedSubShapes, selectedIds, isSketching, activeDialog]);

  // 表面懸浮快捷選單動作：草圖繪製
  const handleStartSketchOnFace = useCallback(
    (plane: SketchPlaneDefinition, featId: string) => {
      const doc = useCadStore.getState().document;
      const isDatum =
        featId.startsWith('datum-') ||
        featId.startsWith('plane-') ||
        Boolean(
          doc?.bodies.some((b) => b.features.some((f) => f.id === featId && f.type === 'DATUM_PLANE'))
        );

      let supportFaceRef: TopoSubShapeRef | undefined;
      if (!isDatum) {
        const selectedSubs = useCadStore.getState().selectedSubShapes;
        const targetSub = selectedSubs.find(
          (s) => s.subType === 'FACE' && s.sourceFeatureId === featId
        );
        const localIndex = targetSub?.localIndex ?? 0;
        const targetGroup = modelGroupsRef.current.get(featId);
        const payload = useCadStore
          .getState()
          .meshPayloads.find((p) => p.featureId === featId);
        const solidRanges =
          payload?.solidSubRanges ??
          (targetGroup?.faceMesh?.geometry?.userData?.solidSubRanges as
            | MeshSolidSubRange[]
            | undefined) ??
          targetGroup?.userData?.solidSubRanges;
        const fallbackSolidKey =
          targetSub?.sourceSolidKey ??
          resolveSolidKeyFromFaceIndex(solidRanges, localIndex) ??
          undefined;
        const selectionMeta = targetGroup
          ? computeMeshSubShapeSelectionMetadata(targetGroup, 'FACE', localIndex, {
              pickPoint: targetSub?.pickPoint ?? plane.origin,
              fallbackNormal: plane.normal,
              solidKey: fallbackSolidKey,
              solidSubRanges: solidRanges,
              selectionIntent: targetSub?.selectionIntent ?? 'SINGLE',
            })
          : undefined;
        const fingerprint = selectionMeta?.fingerprint ??
          targetSub?.fingerprint ?? {
            surfaceType: 'PLANE' as const,
            areaOrLength: 0,
            centroid: plane.origin,
            normalOrDirection: plane.normal,
            adjacentSubShapeHashes: [],
          };

        const sourceSolidKey = selectionMeta?.sourceSolidKey ?? targetSub?.sourceSolidKey;
        const sketchEntityId = targetSub?.sketchEntityId;
        const pickPoint = targetSub?.pickPoint ?? selectionMeta?.pickPoint;
        const edgePickParam = targetSub?.edgePickParam ?? selectionMeta?.edgePickParam;
        const selectionIntent =
          targetSub?.selectionIntent ?? selectionMeta?.selectionIntent ?? 'SINGLE';
        const adjacentSupportFaces =
          selectionMeta?.adjacentSupportFaces && selectionMeta.adjacentSupportFaces.length > 0
            ? selectionMeta.adjacentSupportFaces
            : targetSub?.adjacentSupportFaces ??
              fingerprint.adjacentSupportFaces ??
              selectionMeta?.adjacentSupportFaces;
        const incidentEdgeHints =
          selectionMeta?.incidentEdgeHints && selectionMeta.incidentEdgeHints.length > 0
            ? selectionMeta.incidentEdgeHints
            : targetSub?.incidentEdgeHints ??
              fingerprint.incidentEdgeHints ??
              selectionMeta?.incidentEdgeHints;

        supportFaceRef = {
          persistentId: targetSub?.persistentId ?? `${featId}:Face:${localIndex}`,
          sourceFeatureId: featId,
          subType: 'FACE',
          localIndex,
          fingerprint,
          ...(sourceSolidKey !== undefined ? { sourceSolidKey } : {}),
          ...(sketchEntityId !== undefined ? { sketchEntityId } : {}),
          ...(pickPoint !== undefined ? { pickPoint } : {}),
          ...(edgePickParam !== undefined ? { edgePickParam } : {}),
          selectionIntent,
          ...(adjacentSupportFaces !== undefined ? { adjacentSupportFaces } : {}),
          ...(incidentEdgeHints !== undefined ? { incidentEdgeHints } : {}),
        };
      }

      useUIStore.getState().setIsWaitingForSketchPlane(false);
      useUIStore.getState().setActiveRibbonTab('SKETCH');
      useSketchStore
        .getState()
        .startSketch(`sketch-${Date.now()}`, plane.id, plane, supportFaceRef);
      controllerRef.current?.setNormalToPlane(plane);
      useUIStore.getState().setStatusMessage(`已於${isDatum ? '基準面' : '實體平面'} [${plane.name}] 開啟草圖`);
      setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
    },
    [controllerRef, modelGroupsRef]
  );

  // 表面懸浮快捷選單動作：正視於 (Ctrl+8)
  const handleNormalToFace = useCallback(
    (plane: SketchPlaneDefinition) => {
      controllerRef.current?.setNormalToPlane(plane);
      useUIStore.getState().setStatusMessage(`正視於表面 [${plane.name}] (Ctrl+8)`);
    },
    [controllerRef]
  );

  // 表面懸浮快捷選單動作：編輯特徵
  const handleEditFeatureFace = useCallback(
    (featId: string) => {
      const doc = useCadStore.getState().document;
      let targetFeat: FeatureNode | undefined;
      if (doc) {
        for (const body of doc.bodies) {
          targetFeat = body.features.find((f) => f.id === featId);
          if (targetFeat) break;
        }
      }
      if (targetFeat) {
        if (targetFeat.type === 'SKETCH') {
          useSketchStore.getState().editSketch(targetFeat.id);
          useUIStore.getState().setActiveRibbonTab('SKETCH');
        } else {
          if (targetFeat.type === 'FILLET' || targetFeat.type === 'CHAMFER') {
            const subEdges = (targetFeat as FilletFeature | ChamferFeature).targetEdges ?? [];
            useCadStore.getState().setSelectedSubShapes([...subEdges]);
          } else if (targetFeat.type === 'THICK_SOLID') {
            useCadStore.getState().setSelectionMode('FACE');
            const openFaces = (targetFeat as ThickSolidFeature).openingFaces ?? [];
            useCadStore.getState().setSelectedSubShapes([...openFaces]);
          }
          useUIStore.getState().openPropertyManager({
            title: `編輯 ${targetFeat.name}`,
            featureType: targetFeat.type,
            editingFeatureId: targetFeat.id,
          });
        }
      }
      setContextToolbarState({ visible: false, position: { x: 0, y: 0 }, planeDef: null, featureId: '' });
    },
    []
  );

  return {
    contextToolbarState,
    setContextToolbarState,
    handleStartSketchOnFace,
    handleNormalToFace,
    handleEditFeatureFace,
  };
}
