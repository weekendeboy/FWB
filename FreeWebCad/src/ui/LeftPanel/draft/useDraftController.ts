/**
 * SolidWorks 風格 3D 拔模斜度屬性面板 (DraftPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/DraftPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列 (支援 Enter / Esc 與 ConfirmationCorner 同步)
 * 2. 拔模類型切換：中性面 (NEUTRAL_PLANE) / 分模線 (PARTING_LINE) / 階梯拔模 (STEP_DRAFT)
 * 3. 拔模角度輸入框 (0.1° ~ 45°)：支援全域設計變數與 mathExpressionParser 算式求值，以及雙向對稱/非對稱第二角度 α₂
 * 4. 中性平面 / 拉模方向：支援預設基準面、自訂基準面、基準軸、實體面與直線邊，並可翻轉拉模上下判定
 * 5. 分模線定義槽位：支援視埠多選 3D 分模邊線 (EDGE) 或指定 2D 分模草圖，並可切換自動沿拉模方向分割側壁面
 * 6. 階梯台階形式切換：斜面過渡台階 (TAPERED_STEP) vs 垂直插穿台階 (PERPENDICULAR_STEP)
 * 7. 即時琥珀色半透明幾何預覽 (CADWorker.generateFeaturePreview)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  DraftFeature,
  DraftMode,
  DraftBothSidesMode,
  StepDraftTransition,
  DatumPlaneFeature,
  DatumLineFeature,
  SketchFeature,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import { TransferableMeshPayload } from '../../../types/worker-rpc';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { workerPool } from '../../../workers/workerPool';

export type DraftPickMode = 'TARGET_FACES' | 'NEUTRAL_FACE' | 'PULL_REF' | 'PARTING_EDGES';

export function areSubShapeRefsEqual(
  a: TopoSubShapeRef[],
  b: TopoSubShapeRef[]
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, idx) =>
        item.persistentId === b[idx]?.persistentId &&
        item.subType === b[idx]?.subType
    )
  );
}

export function useDraftController(options?: {
  previewTimerRef?: React.MutableRefObject<number | null>;
  clearPendingPreview?: () => void;
}) {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedSubShapes,
    setSelectionMode,
    setSelectedSubShapes,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is DraftFeature => f.id === editingFeatureId && f.type === 'DRAFT'
    );
  }, [editingFeatureId, document]);

  const activeBodyFeatures = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features ?? [];
  }, [document]);

  const customDatumPlanes = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is DatumPlaneFeature =>
        f.type === 'DATUM_PLANE' &&
        !f.isSuppressed &&
        f.id !== 'plane-front' &&
        f.id !== 'plane-top' &&
        f.id !== 'plane-right'
    );
  }, [activeBodyFeatures]);

  const datumLines = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is DatumLineFeature => f.type === 'DATUM_LINE' && !f.isSuppressed
    );
  }, [activeBodyFeatures]);

  const availableSketches = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is SketchFeature => f.type === 'SKETCH' && !f.isSuppressed
    );
  }, [activeBodyFeatures]);

  const [draftMode, setDraftMode] = useState<DraftMode>('NEUTRAL_PLANE');
  const [angleExpr, setAngleExpr] = useState<string>('5');
  const [angle2Expr, setAngle2Expr] = useState<string>('5');
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [reversePull, setReversePull] = useState<boolean>(false);
  const [neutralPlanePreset, setNeutralPlanePreset] = useState<string>('plane-front');
  const [neutralFaceRef, setNeutralFaceRef] = useState<TopoSubShapeRef | null>(null);
  const [pullDirectionPreset, setPullDirectionPreset] = useState<string>('AUTO');
  const [pullSubShapeRef, setPullSubShapeRef] = useState<TopoSubShapeRef | null>(null);
  const [targetFaces, setTargetFaces] = useState<TopoSubShapeRef[]>(() =>
    selectedSubShapes.filter((s) => s.subType === 'FACE')
  );
  const [partingEdges, setPartingEdges] = useState<TopoSubShapeRef[]>(() =>
    selectedSubShapes.filter((s) => s.subType === 'EDGE')
  );
  const [partingSketchId, setPartingSketchId] = useState<string>('');
  const [allowFaceSplit, setAllowFaceSplit] = useState<boolean>(true);
  const [bothSidesMode, setBothSidesMode] = useState<DraftBothSidesMode>('SINGLE_SIDE');
  const [stepTransition, setStepTransition] = useState<StepDraftTransition>('TAPERED_STEP');
  const [pickMode, setPickMode] = useState<DraftPickMode>('TARGET_FACES');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const lastHandledSubCountRef = useRef<number>(selectedSubShapes.length);
  const targetFacesRef = useRef<TopoSubShapeRef[]>(targetFaces);
  targetFacesRef.current = targetFaces;

  // 編輯既有特徵時回填參數
  useEffect(() => {
    if (editingFeature) {
      setDraftMode(editingFeature.draftMode ?? 'NEUTRAL_PLANE');
      setAngleExpr(String(editingFeature.angle));
      setAngle2Expr(String(editingFeature.angle2 ?? editingFeature.angle));
      setIsReversed(Boolean(editingFeature.isReversed));
      setReversePull(Boolean(editingFeature.reversePull));
      setTargetFaces([...(editingFeature.targetFaces ?? [])]);
      setPartingEdges([...(editingFeature.partingEdges ?? [])]);
      setPartingSketchId(editingFeature.partingSketchId ?? '');
      setAllowFaceSplit(editingFeature.allowFaceSplit !== false);
      setBothSidesMode(editingFeature.bothSidesMode ?? 'SINGLE_SIDE');
      setStepTransition(editingFeature.stepTransition ?? 'TAPERED_STEP');

      if (typeof editingFeature.neutralPlaneRef === 'string') {
        setNeutralPlanePreset(editingFeature.neutralPlaneRef);
        setNeutralFaceRef(null);
      } else if (editingFeature.neutralPlaneRef) {
        setNeutralFaceRef(editingFeature.neutralPlaneRef);
      }
      if (!editingFeature.pullDirectionRef) {
        setPullDirectionPreset('AUTO');
        setPullSubShapeRef(null);
      } else if (typeof editingFeature.pullDirectionRef === 'string') {
        setPullDirectionPreset(editingFeature.pullDirectionRef);
        setPullSubShapeRef(null);
      } else {
        setPullSubShapeRef(editingFeature.pullDirectionRef);
      }
    }
  }, [editingFeature]);

  // 切換至 FACE 選取模式，卸載時安全復原
  useEffect(() => {
    const prevMode = useCadStore.getState().selectionMode;
    setSelectionMode('FACE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevMode);
      }
      clearPendingPreview();
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  // 依據當前拾取欄位同步視埠點選之子圖元
  useEffect(() => {
    if (selectedSubShapes.length === 0) {
      lastHandledSubCountRef.current = 0;
      return;
    }

    if (pickMode === 'TARGET_FACES') {
      const faces = selectedSubShapes.filter((s) => s.subType === 'FACE');
      if (faces.length > 0) {
        setTargetFaces((prev) => (areSubShapeRefsEqual(prev, faces) ? prev : faces));
      }
      lastHandledSubCountRef.current = selectedSubShapes.length;
      return;
    }

    if (pickMode === 'PARTING_EDGES') {
      const edges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
      if (edges.length > 0) {
        setPartingEdges((prev) => (areSubShapeRefsEqual(prev, edges) ? prev : edges));
      }
      lastHandledSubCountRef.current = selectedSubShapes.length;
      return;
    }

    const latest = selectedSubShapes[selectedSubShapes.length - 1];
    if (!latest) return;

    if (pickMode === 'NEUTRAL_FACE' && latest.subType === 'FACE') {
      setNeutralFaceRef(latest);
      setPickMode('TARGET_FACES');
      setSelectionMode('FACE');
      setSelectedSubShapes(targetFacesRef.current);
    } else if (pickMode === 'PULL_REF') {
      setPullSubShapeRef(latest);
      setPickMode('TARGET_FACES');
      setSelectionMode('FACE');
      setSelectedSubShapes(targetFacesRef.current);
    }
    lastHandledSubCountRef.current = selectedSubShapes.length;
  }, [selectedSubShapes, pickMode, setSelectionMode, setSelectedSubShapes]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedAngle = useMemo(() => {
    const res = parseMathExpression(angleExpr, 'deg', variableMap);
    return res.success ? res.value : 0;
  }, [angleExpr, variableMap]);

  const parsedAngle2 = useMemo(() => {
    const res = parseMathExpression(angle2Expr, 'deg', variableMap);
    return res.success ? res.value : 0;
  }, [angle2Expr, variableMap]);

  const effectiveNeutralPlaneRef: string | TopoSubShapeRef = useMemo(() => {
    return neutralFaceRef ?? neutralPlanePreset;
  }, [neutralFaceRef, neutralPlanePreset]);

  const effectivePullDirectionRef: string | TopoSubShapeRef | undefined = useMemo(() => {
    if (pullSubShapeRef) return pullSubShapeRef;
    if (pullDirectionPreset === 'AUTO') return undefined;
    return pullDirectionPreset;
  }, [pullSubShapeRef, pullDirectionPreset]);

  const switchPickSlot = (nextMode: DraftPickMode) => {
    if (nextMode === pickMode) {
      setPickMode('TARGET_FACES');
      setSelectionMode('FACE');
      setSelectedSubShapes(targetFaces);
      return;
    }
    setPickMode(nextMode);
    if (nextMode === 'PARTING_EDGES') {
      setSelectionMode('EDGE');
      setSelectedSubShapes(partingEdges);
    } else if (nextMode === 'PULL_REF') {
      setSelectionMode('EDGE');
    } else {
      setSelectionMode('FACE');
      if (nextMode === 'TARGET_FACES') {
        setSelectedSubShapes(targetFaces);
      }
    }
  };

  const handleRemoveTargetFace = (persistentId: string) => {
    const next = targetFaces.filter((f) => f.persistentId !== persistentId);
    setTargetFaces(next);
    if (pickMode === 'TARGET_FACES') {
      setSelectedSubShapes(next);
    }
  };

  const handleClearTargetFaces = () => {
    setTargetFaces([]);
    if (pickMode === 'TARGET_FACES') {
      setSelectedSubShapes([]);
    }
  };

  const handleRemovePartingEdge = (persistentId: string) => {
    const next = partingEdges.filter((e) => e.persistentId !== persistentId);
    setPartingEdges(next);
    if (pickMode === 'PARTING_EDGES') {
      setSelectedSubShapes(next);
    }
  };

  const handleClearPartingEdges = () => {
    setPartingEdges([]);
    if (pickMode === 'PARTING_EDGES') {
      setSelectedSubShapes([]);
    }
  };

  const previewTokenRef = useRef(0);
  const localPreviewTimerRef = useRef<number | null>(null);
  const previewTimerRef = options?.previewTimerRef ?? localPreviewTimerRef;
  const isPartingOrStep = draftMode === 'PARTING_LINE' || draftMode === 'STEP_DRAFT';
  const hasPartingSource = Boolean(partingSketchId) || partingEdges.length > 0;

  const clearPendingPreview = options?.clearPendingPreview ?? (() => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
  });

  // 即時更新黃色半透明預覽
  useEffect(() => {
    const ready =
      draftMode === 'NEUTRAL_PLANE' ? targetFaces.length > 0 : hasPartingSource;
    const validAngle2 =
      !isPartingOrStep ||
      bothSidesMode !== 'ASYMMETRIC' ||
      (parsedAngle2 >= 0.1 && parsedAngle2 <= 45);

    if (
      !document ||
      !ready ||
      parsedAngle < 0.1 ||
      parsedAngle > 45 ||
      !validAngle2
    ) {
      clearPendingPreview();
      setPreviewMeshPayload(null);
      if (parsedAngle !== 0 && (parsedAngle < 0.1 || parsedAngle > 45)) {
        setErrorMessage('拔模角度必須介於 0.1° ~ 45° 之間');
      } else if (isPartingOrStep && bothSidesMode === 'ASYMMETRIC' && parsedAngle2 !== 0 && (parsedAngle2 < 0.1 || parsedAngle2 > 45)) {
        setErrorMessage('第二側拔模角度必須介於 0.1° ~ 45° 之間');
      } else {
        setErrorMessage(null);
      }
      return;
    }

    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    let cancelled = false;
    const currentToken = ++previewTokenRef.current;

    const timer = window.setTimeout(() => {
      previewTimerRef.current = null;
      if (cancelled) return;
      const tempDraft: DraftFeature = {
        id: editingFeatureId ?? `draft-preview-${Date.now()}`,
        name: editingFeature ? editingFeature.name : '拔模預覽',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces,
        neutralPlaneRef: effectiveNeutralPlaneRef,
        pullDirectionRef: effectivePullDirectionRef,
        angle: parsedAngle,
        isReversed,
        draftMode,
        partingEdges: isPartingOrStep ? partingEdges : undefined,
        partingSketchId: isPartingOrStep && partingSketchId ? partingSketchId : undefined,
        allowFaceSplit: isPartingOrStep ? allowFaceSplit : undefined,
        bothSidesMode: isPartingOrStep ? bothSidesMode : undefined,
        angle2: isPartingOrStep && bothSidesMode === 'ASYMMETRIC' ? parsedAngle2 : undefined,
        reversePull: isPartingOrStep ? reversePull : undefined,
        stepTransition: draftMode === 'STEP_DRAFT' ? stepTransition : undefined,
      };

      workerPool
        .getCADWorker()
        .generateFeaturePreview(document, tempDraft)
        .then((payload: TransferableMeshPayload | null) => {
          if (!cancelled && previewTokenRef.current === currentToken) {
            if (payload) {
              setPreviewMeshPayload(payload);
              setErrorMessage(null);
            } else {
              setPreviewMeshPayload(null);
              setErrorMessage('所選表面可能平行於拉拔平面，或分模線未能切穿側壁導致幾何無法拔模');
            }
          }
        })
        .catch((err: unknown) => {
          if (!cancelled && previewTokenRef.current === currentToken) {
            const msg = err instanceof Error ? err.message : String(err);
            setErrorMessage(msg);
            setPreviewMeshPayload(null);
          }
        });
    }, 150);
    previewTimerRef.current = timer;

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (previewTimerRef.current === timer) {
        previewTimerRef.current = null;
      }
    };
  }, [
    document,
    draftMode,
    isPartingOrStep,
    hasPartingSource,
    targetFaces,
    partingEdges,
    partingSketchId,
    allowFaceSplit,
    bothSidesMode,
    stepTransition,
    reversePull,
    effectiveNeutralPlaneRef,
    effectivePullDirectionRef,
    parsedAngle,
    parsedAngle2,
    isReversed,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) return;
    if (draftMode === 'NEUTRAL_PLANE' && targetFaces.length === 0) {
      setStatusMessage('請先在視埠中點選至少一個欲施加拔模斜度的側面');
      return;
    }
    if (isPartingOrStep && !hasPartingSource) {
      setStatusMessage('分模線／階梯拔模請先選擇 2D 分模草圖或於視埠點選 3D 分模邊線');
      return;
    }
    if (parsedAngle < 0.1 || parsedAngle > 45) {
      setStatusMessage('拔模角度必須介於 0.1° 至 45° 之間');
      return;
    }
    if (
      isPartingOrStep &&
      bothSidesMode === 'ASYMMETRIC' &&
      (parsedAngle2 < 0.1 || parsedAngle2 > 45)
    ) {
      setStatusMessage('第二側拔模角度必須介於 0.1° 至 45° 之間');
      return;
    }

    clearPendingPreview();
    setPreviewMeshPayload(null);

    const draftPayload: Partial<DraftFeature> = {
      targetFaces,
      neutralPlaneRef: effectiveNeutralPlaneRef,
      pullDirectionRef: effectivePullDirectionRef,
      angle: parsedAngle,
      isReversed,
      draftMode,
      partingEdges: isPartingOrStep ? partingEdges : undefined,
      partingSketchId: isPartingOrStep && partingSketchId ? partingSketchId : undefined,
      allowFaceSplit: isPartingOrStep ? allowFaceSplit : undefined,
      bothSidesMode: isPartingOrStep ? bothSidesMode : undefined,
      angle2: isPartingOrStep && bothSidesMode === 'ASYMMETRIC' ? parsedAngle2 : undefined,
      reversePull: isPartingOrStep ? reversePull : undefined,
      stepTransition: draftMode === 'STEP_DRAFT' ? stepTransition : undefined,
    };

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, draftPayload);
      closePropertyManager();
      setSelectedSubShapes([]);
      setStatusMessage(`已更新拔模特徵「${editingFeature.name}」 (${parsedAngle}°)`);
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const draftCount = activeBody
      ? activeBody.features.filter((f) => f.type === 'DRAFT').length + 1
      : 1;

    const newDraft: DraftFeature = {
      id: `draft-${Date.now()}`,
      name: `拔模${draftCount}`,
      type: 'DRAFT',
      isVisible: true,
      isSuppressed: false,
      targetFaces,
      neutralPlaneRef: effectiveNeutralPlaneRef,
      pullDirectionRef: effectivePullDirectionRef,
      angle: parsedAngle,
      isReversed,
      draftMode,
      partingEdges: isPartingOrStep ? partingEdges : undefined,
      partingSketchId: isPartingOrStep && partingSketchId ? partingSketchId : undefined,
      allowFaceSplit: isPartingOrStep ? allowFaceSplit : undefined,
      bothSidesMode: isPartingOrStep ? bothSidesMode : undefined,
      angle2: isPartingOrStep && bothSidesMode === 'ASYMMETRIC' ? parsedAngle2 : undefined,
      reversePull: isPartingOrStep ? reversePull : undefined,
      stepTransition: draftMode === 'STEP_DRAFT' ? stepTransition : undefined,
    };

    addFeature(newDraft);
    closePropertyManager();
    setSelectedSubShapes([]);

    try {
      await recomputeDocument();
      setStatusMessage(`已套用 3D 拔模斜度 (${parsedAngle}°)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`3D 拔模建立失敗: ${msg}`);
    }
  };

  const handleCancel = () => {
    clearPendingPreview();
    setPreviewMeshPayload(null);
    closePropertyManager();
    setSelectedSubShapes([]);
  };

  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
    return () => {
      registerPropertyManagerCallbacks({});
    };
  }, [registerPropertyManagerCallbacks]);

  return {
    handleConfirm,
    handleCancel,
    activePropertyManager,
    errorMessage,
    setDraftMode,
    draftMode,
    setIsReversed,
    isReversed,
    angleExpr,
    setAngleExpr,
    isPartingOrStep,
    setBothSidesMode,
    bothSidesMode,
    angle2Expr,
    setAngle2Expr,
    setStepTransition,
    stepTransition,
    switchPickSlot,
    pickMode,
    neutralFaceRef,
    setNeutralFaceRef,
    neutralPlanePreset,
    setNeutralPlanePreset,
    customDatumPlanes,
    setReversePull,
    reversePull,
    pullSubShapeRef,
    setPullSubShapeRef,
    pullDirectionPreset,
    setPullDirectionPreset,
    datumLines,
    partingSketchId,
    setPartingSketchId,
    availableSketches,
    partingEdges,
    handleClearPartingEdges,
    handleRemovePartingEdge,
    allowFaceSplit,
    setAllowFaceSplit,
    targetFaces,
    handleClearTargetFaces,
    handleRemoveTargetFace,
  };
}
