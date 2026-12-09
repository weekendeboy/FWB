/**
 * SolidWorks 風格 3D 空間投影曲線屬性面板 (ProjectedCurvePropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/ProjectedCurvePropertyManager.tsx
 *
 * 支援四種工業級投影模式：
 * - 模式 A (SKETCH_ON_FACE): 草圖 / 曲線 / 邊線沿指定方向平行投影至曲面或基準面
 * - 模式 B (SKETCH_ON_SKETCH): 雙草圖沿各自法向拉伸求 3D 交線
 * - 模式 C (NORMAL_TO_FACE): 曲線沿目標曲面最短距離法向正交投影（含容差、密度與間斷分段）
 * - 模式 D (CONICAL_TO_FACE): 由點光源 / 錐頂點透視投影至目標曲面
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import type {
  DatumLineFeature,
  DatumPlaneFeature,
  DatumPointFeature,
  FeatureNode,
  ProjectedCurveFeature,
  ProjectedCurveMode,
  ProjectionResultFilter,
  SketchFeature,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { SelectionMode } from '../../../types/viewport';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { workerPool } from '../../../workers/workerPool';

export type SourceKind = 'SKETCH' | 'CURVE' | 'EDGES';
export type PickSlot = 'SOURCE_CURVE' | 'SOURCE_EDGES' | 'TARGET_FACES' | 'APEX_VERTEX';

export function inferInitialSourceKind(feat: ProjectedCurveFeature | undefined): SourceKind {
  if (!feat) return 'SKETCH';
  if (feat.sourceCurveFeatureId) return 'CURVE';
  if (feat.sourceEdgeRefs && feat.sourceEdgeRefs.length > 0) return 'EDGES';
  return 'SKETCH';
}

export function useProjectedCurveController() {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedIds,
    selectedSubShapes,
    setSelectionMode,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;

  const activeBody = useMemo(() => {
    if (!document) return undefined;
    return document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
  }, [document]);

  const upstreamFeatures = useMemo<FeatureNode[]>(() => {
    if (!activeBody || !document) return [];
    const rIdx = document.rollbackIndex;
    const effective =
      rIdx >= 0 && rIdx < activeBody.features.length
        ? activeBody.features.slice(0, rIdx + 1)
        : activeBody.features;
    const limitIdx = editingFeatureId
      ? effective.findIndex((f) => f.id === editingFeatureId)
      : effective.length;
    const sliced = limitIdx >= 0 ? effective.slice(0, limitIdx) : effective;
    return sliced.filter((f) => !f.isSuppressed);
  }, [activeBody, document, editingFeatureId]);

  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !activeBody) return undefined;
    return activeBody.features.find(
      (f): f is ProjectedCurveFeature =>
        f.id === editingFeatureId && f.type === 'PROJECTED_CURVE'
    );
  }, [editingFeatureId, activeBody]);

  const availableSketches = useMemo(
    () => upstreamFeatures.filter((f): f is SketchFeature => f.type === 'SKETCH'),
    [upstreamFeatures]
  );

  const availableCurves = useMemo(
    () =>
      upstreamFeatures.filter(
        (f) =>
          f.type === 'HELIX' ||
          f.type === 'SPIRAL' ||
          (f.type === 'PROJECTED_CURVE' && f.id !== editingFeatureId)
      ),
    [upstreamFeatures, editingFeatureId]
  );

  const availableDatumPlanes = useMemo(() => {
    const defaults = getDefaultDatumPlanes();
    const defaultIds = new Set(defaults.map((p) => p.id));
    const custom = upstreamFeatures.filter(
      (f): f is DatumPlaneFeature =>
        f.type === 'DATUM_PLANE' && !defaultIds.has(f.id)
    );
    return [...defaults, ...custom];
  }, [upstreamFeatures]);

  const availableDatumLines = useMemo(
    () => upstreamFeatures.filter((f): f is DatumLineFeature => f.type === 'DATUM_LINE'),
    [upstreamFeatures]
  );

  const availableDatumPoints = useMemo(
    () => upstreamFeatures.filter((f): f is DatumPointFeature => f.type === 'DATUM_POINT'),
    [upstreamFeatures]
  );

  const [mode, setMode] = useState<ProjectedCurveMode>(
    () => editingFeature?.mode ?? 'SKETCH_ON_FACE'
  );
  const [sourceKind, setSourceKind] = useState<SourceKind>(() =>
    inferInitialSourceKind(editingFeature)
  );
  const [sourceSketchId, setSourceSketchId] = useState<string>(
    () =>
      editingFeature?.sourceSketchId ??
      availableSketches[availableSketches.length - 1]?.id ??
      ''
  );
  const [sourceCurveFeatureId, setSourceCurveFeatureId] = useState<string>(
    () => editingFeature?.sourceCurveFeatureId ?? availableCurves[0]?.id ?? ''
  );
  const [sourceEdgeRefs, setSourceEdgeRefs] = useState<TopoSubShapeRef[]>(() =>
    editingFeature?.sourceEdgeRefs ? [...editingFeature.sourceEdgeRefs] : []
  );

  // 模式 B (SKETCH_ON_SKETCH)
  const [secondarySketchId, setSecondarySketchId] = useState<string>(
    () =>
      editingFeature?.secondarySketchId ??
      (availableSketches.length >= 2
        ? availableSketches[availableSketches.length - 2].id
        : '')
  );
  const [primaryExtrudeDirRef, setPrimaryExtrudeDirRef] = useState<string>(() =>
    typeof editingFeature?.primaryExtrudeDirectionRef === 'string'
      ? editingFeature.primaryExtrudeDirectionRef
      : ''
  );
  const [secondaryExtrudeDirRef, setSecondaryExtrudeDirRef] = useState<string>(() =>
    typeof editingFeature?.secondaryExtrudeDirectionRef === 'string'
      ? editingFeature.secondaryExtrudeDirectionRef
      : ''
  );

  // 模式 A / C / D 目標曲面／基準面
  const [targetFaces, setTargetFaces] = useState<TopoSubShapeRef[]>(() =>
    editingFeature?.targetFaces ? [...editingFeature.targetFaces] : []
  );
  const [targetPlaneId, setTargetPlaneId] = useState<string>(
    () => editingFeature?.targetPlaneId ?? ''
  );

  // 模式 A 方向與過濾
  const [directionMode, setDirectionMode] = useState<'AUTO' | 'REF' | 'CUSTOM'>(() =>
    editingFeature?.customDirection
      ? 'CUSTOM'
      : editingFeature?.directionRef
      ? 'REF'
      : 'AUTO'
  );
  const [directionRef, setDirectionRef] = useState<string>(() =>
    typeof editingFeature?.directionRef === 'string'
      ? editingFeature.directionRef
      : 'plane-front'
  );
  const [dirXExpr, setDirXExpr] = useState<string>(() =>
    String(editingFeature?.customDirection?.x ?? 0)
  );
  const [dirYExpr, setDirYExpr] = useState<string>(() =>
    String(editingFeature?.customDirection?.y ?? 0)
  );
  const [dirZExpr, setDirZExpr] = useState<string>(() =>
    String(editingFeature?.customDirection?.z ?? -1)
  );
  const [reverseDirection, setReverseDirection] = useState<boolean>(() =>
    Boolean(editingFeature?.reverseDirection)
  );
  const [bidirectional, setBidirectional] = useState<boolean>(() =>
    Boolean(editingFeature?.bidirectional)
  );
  const [resultFilter, setResultFilter] = useState<ProjectionResultFilter>(
    () => editingFeature?.resultFilter ?? 'CLOSEST_TO_SOURCE'
  );

  // 模式 D 錐頂點
  const [apexMode, setApexMode] = useState<'DATUM_POINT' | 'COORDS'>(() =>
    editingFeature?.apexPointRef ? 'DATUM_POINT' : 'COORDS'
  );
  const [apexPointRefId, setApexPointRefId] = useState<string>(() =>
    typeof editingFeature?.apexPointRef === 'string'
      ? editingFeature.apexPointRef
      : availableDatumPoints[0]?.id ?? ''
  );
  const [apexXExpr, setApexXExpr] = useState<string>(() =>
    String(editingFeature?.apexPoint?.x ?? 0)
  );
  const [apexYExpr, setApexYExpr] = useState<string>(() =>
    String(editingFeature?.apexPoint?.y ?? 50)
  );
  const [apexZExpr, setApexZExpr] = useState<string>(() =>
    String(editingFeature?.apexPoint?.z ?? 50)
  );

  // 模式 C 法向正交參數
  const [approxTolExpr, setApproxTolExpr] = useState<string>(() =>
    String(editingFeature?.approximationTolerance ?? 0.01)
  );
  const [sampleDensityExpr, setSampleDensityExpr] = useState<string>(() =>
    String(editingFeature?.sampleDensity ?? 64)
  );
  const [splitAtDiscontinuity, setSplitAtDiscontinuity] = useState<boolean>(
    () => editingFeature?.splitAtDiscontinuity !== false
  );

  const [activePickSlot, setActivePickSlot] = useState<PickSlot>('TARGET_FACES');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  const lastSubShapesKeyRef = useRef<string>(
    selectedSubShapes.map((s) => s.persistentId).join(',')
  );
  const lastSelectedIdsKeyRef = useRef<string>(selectedIds.join(','));

  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    setSelectionMode('FACE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  // 切換主動拾取插槽時自動同步視埠 SelectionMode
  const activatePickSlot = (slot: PickSlot) => {
    setActivePickSlot(slot);
    if (slot === 'TARGET_FACES') {
      setSelectionMode('FACE');
    } else if (slot === 'APEX_VERTEX') {
      setSelectionMode('VERTEX');
    } else {
      setSelectionMode('EDGE');
    }
  };

  // 編輯既有特徵時回填參數
  useEffect(() => {
    if (!editingFeature) return;
    setMode(editingFeature.mode);
    setSourceKind(inferInitialSourceKind(editingFeature));
    setSourceSketchId(editingFeature.sourceSketchId ?? '');
    setSourceCurveFeatureId(editingFeature.sourceCurveFeatureId ?? '');
    setSourceEdgeRefs(
      editingFeature.sourceEdgeRefs ? [...editingFeature.sourceEdgeRefs] : []
    );
    setSecondarySketchId(editingFeature.secondarySketchId ?? '');
    setPrimaryExtrudeDirRef(
      typeof editingFeature.primaryExtrudeDirectionRef === 'string'
        ? editingFeature.primaryExtrudeDirectionRef
        : ''
    );
    setSecondaryExtrudeDirRef(
      typeof editingFeature.secondaryExtrudeDirectionRef === 'string'
        ? editingFeature.secondaryExtrudeDirectionRef
        : ''
    );
    setTargetFaces(editingFeature.targetFaces ? [...editingFeature.targetFaces] : []);
    setTargetPlaneId(editingFeature.targetPlaneId ?? '');
    setDirectionMode(
      editingFeature.customDirection
        ? 'CUSTOM'
        : editingFeature.directionRef
        ? 'REF'
        : 'AUTO'
    );
    if (typeof editingFeature.directionRef === 'string') {
      setDirectionRef(editingFeature.directionRef);
    }
    if (editingFeature.customDirection) {
      setDirXExpr(String(editingFeature.customDirection.x));
      setDirYExpr(String(editingFeature.customDirection.y));
      setDirZExpr(String(editingFeature.customDirection.z));
    }
    setReverseDirection(Boolean(editingFeature.reverseDirection));
    setBidirectional(Boolean(editingFeature.bidirectional));
    setResultFilter(editingFeature.resultFilter ?? 'CLOSEST_TO_SOURCE');
    setApexMode(editingFeature.apexPointRef ? 'DATUM_POINT' : 'COORDS');
    if (typeof editingFeature.apexPointRef === 'string') {
      setApexPointRefId(editingFeature.apexPointRef);
    }
    if (editingFeature.apexPoint) {
      setApexXExpr(String(editingFeature.apexPoint.x));
      setApexYExpr(String(editingFeature.apexPoint.y));
      setApexZExpr(String(editingFeature.apexPoint.z));
    }
    setApproxTolExpr(String(editingFeature.approximationTolerance ?? 0.01));
    setSampleDensityExpr(String(editingFeature.sampleDensity ?? 64));
    setSplitAtDiscontinuity(editingFeature.splitAtDiscontinuity !== false);
  }, [editingFeature]);

  // 監聽視埠子圖元點選（目標面 FACE / 來源邊 EDGE / 錐頂點 VERTEX）
  useEffect(() => {
    const key = selectedSubShapes.map((s) => s.persistentId).join(',');
    if (key === lastSubShapesKeyRef.current) return;
    lastSubShapesKeyRef.current = key;

    const latest = selectedSubShapes[selectedSubShapes.length - 1];
    if (!latest) return;

    if (activePickSlot === 'TARGET_FACES' && latest.subType === 'FACE') {
      setTargetFaces(selectedSubShapes.filter((s) => s.subType === 'FACE'));
    } else if (activePickSlot === 'SOURCE_EDGES' && latest.subType === 'EDGE') {
      setSourceKind('EDGES');
      setSourceEdgeRefs(selectedSubShapes.filter((s) => s.subType === 'EDGE'));
    } else if (
      activePickSlot === 'APEX_VERTEX' &&
      latest.subType === 'VERTEX' &&
      latest.fingerprint?.centroid
    ) {
      setApexMode('COORDS');
      setApexXExpr(latest.fingerprint.centroid.x.toFixed(3));
      setApexYExpr(latest.fingerprint.centroid.y.toFixed(3));
      setApexZExpr(latest.fingerprint.centroid.z.toFixed(3));
    }
  }, [selectedSubShapes, activePickSlot]);

  // 監聽設計樹／視埠 ID 點選（獨立 3D 曲線、草圖、基準點）
  useEffect(() => {
    const key = selectedIds.join(',');
    if (key === lastSelectedIdsKeyRef.current) return;
    lastSelectedIdsKeyRef.current = key;

    const latestRaw = selectedIds[selectedIds.length - 1];
    if (!latestRaw) return;
    const baseId = latestRaw.split(':')[0];

    const matchedCurve = availableCurves.find((c) => c.id === baseId);
    if (matchedCurve) {
      setSourceKind('CURVE');
      setSourceCurveFeatureId(matchedCurve.id);
      return;
    }

    const matchedPt = availableDatumPoints.find((dp) => dp.id === baseId);
    if (matchedPt && mode === 'CONICAL_TO_FACE') {
      setApexMode('DATUM_POINT');
      setApexPointRefId(matchedPt.id);
    }
  }, [selectedIds, availableCurves, availableDatumPoints, mode]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedExtra = useMemo(() => {
    const parseVal = (expr: string, fallback: number) => {
      const res = parseMathExpression(expr, 'mm', variableMap);
      return res.success ? res.value : fallback;
    };
    const customDir = {
      x: parseVal(dirXExpr, 0),
      y: parseVal(dirYExpr, 0),
      z: parseVal(dirZExpr, -1),
    };
    const apexPt = {
      x: parseVal(apexXExpr, 0),
      y: parseVal(apexYExpr, 50),
      z: parseVal(apexZExpr, 50),
    };
    const approxTol = Math.max(1e-5, parseVal(approxTolExpr, 0.01));
    const sampleDensity = Math.max(8, Math.round(parseVal(sampleDensityExpr, 64)));
    return { customDir, apexPt, approxTol, sampleDensity };
  }, [
    dirXExpr,
    dirYExpr,
    dirZExpr,
    apexXExpr,
    apexYExpr,
    apexZExpr,
    approxTolExpr,
    sampleDensityExpr,
    variableMap,
  ]);

  const validationError = useMemo<string | null>(() => {
    if (mode === 'SKETCH_ON_SKETCH') {
      if (!sourceSketchId) return '請選擇第一條來源草圖';
      if (!secondarySketchId) return '請選擇第二條交叉草圖';
      if (sourceSketchId === secondarySketchId) return '雙草圖交線模式需選擇兩個不同的草圖';
      return null;
    }

    if (sourceKind === 'SKETCH' && !sourceSketchId) {
      return '請選擇來源 2D 草圖';
    }
    if (sourceKind === 'CURVE' && !sourceCurveFeatureId) {
      return '請選擇或於視埠點選來源 3D 曲線';
    }
    if (sourceKind === 'EDGES' && sourceEdgeRefs.length === 0) {
      return '請於視埠點選至少一條實體邊線作為投影來源';
    }
    if (targetFaces.length === 0 && !targetPlaneId) {
      return '請於視埠選取至少一個目標曲面 (FACE) 或選擇目標基準面';
    }
    if (
      mode === 'SKETCH_ON_FACE' &&
      directionMode === 'CUSTOM' &&
      Math.hypot(parsedExtra.customDir.x, parsedExtra.customDir.y, parsedExtra.customDir.z) < 1e-6
    ) {
      return '自訂投影方向向量不可為零向量';
    }
    if (mode === 'CONICAL_TO_FACE' && apexMode === 'DATUM_POINT' && !apexPointRefId) {
      return '請選擇一個基準點作為透視錐頂點，或改用座標輸入';
    }
    return null;
  }, [
    mode,
    sourceKind,
    sourceSketchId,
    sourceCurveFeatureId,
    sourceEdgeRefs.length,
    secondarySketchId,
    targetFaces.length,
    targetPlaneId,
    directionMode,
    parsedExtra.customDir,
    apexMode,
    apexPointRefId,
  ]);

  const buildFeatureData = (
    name: string
  ): Omit<ProjectedCurveFeature, 'id'> => {
    const baseSource: Pick<
      ProjectedCurveFeature,
      'sourceSketchId' | 'sourceCurveFeatureId' | 'sourceEdgeRefs'
    > =
      mode === 'SKETCH_ON_SKETCH'
        ? { sourceSketchId }
        : sourceKind === 'SKETCH'
        ? { sourceSketchId }
        : sourceKind === 'CURVE'
        ? { sourceCurveFeatureId }
        : { sourceEdgeRefs: sourceEdgeRefs.map((e) => ({ ...e })) };

    if (mode === 'SKETCH_ON_SKETCH') {
      return {
        name,
        type: 'PROJECTED_CURVE',
        isVisible: editingFeature?.isVisible ?? true,
        isSuppressed: false,
        mode,
        ...baseSource,
        secondarySketchId,
        primaryExtrudeDirectionRef: primaryExtrudeDirRef || undefined,
        secondaryExtrudeDirectionRef: secondaryExtrudeDirRef || undefined,
      };
    }

    const commonTarget = {
      targetFaces: targetFaces.length > 0 ? targetFaces.map((f) => ({ ...f })) : undefined,
      targetPlaneId: targetPlaneId || undefined,
    };

    if (mode === 'SKETCH_ON_FACE') {
      return {
        name,
        type: 'PROJECTED_CURVE',
        isVisible: editingFeature?.isVisible ?? true,
        isSuppressed: false,
        mode,
        ...baseSource,
        ...commonTarget,
        directionRef: directionMode === 'REF' ? directionRef : undefined,
        customDirection:
          directionMode === 'CUSTOM' ? { ...parsedExtra.customDir } : undefined,
        reverseDirection,
        bidirectional,
        resultFilter,
      };
    }

    if (mode === 'NORMAL_TO_FACE') {
      return {
        name,
        type: 'PROJECTED_CURVE',
        isVisible: editingFeature?.isVisible ?? true,
        isSuppressed: false,
        mode,
        ...baseSource,
        ...commonTarget,
        approximationTolerance: parsedExtra.approxTol,
        sampleDensity: parsedExtra.sampleDensity,
        splitAtDiscontinuity,
      };
    }

    return {
      name,
      type: 'PROJECTED_CURVE',
      isVisible: editingFeature?.isVisible ?? true,
      isSuppressed: false,
      mode,
      ...baseSource,
      ...commonTarget,
      apexPointRef: apexMode === 'DATUM_POINT' ? apexPointRefId : undefined,
      apexPoint: apexMode === 'COORDS' ? { ...parsedExtra.apexPt } : undefined,
    };
  };

  // 即時產生線框預覽
  useEffect(() => {
    if (!document || validationError) {
      setPreviewMeshPayload(null);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const candidate: ProjectedCurveFeature = {
          id: editingFeature?.id ?? 'projected-curve-preview',
          ...buildFeatureData(editingFeature?.name ?? 'ProjectedCurvePreview'),
        };
        const preview = await workerPool
          .getCADWorker()
          .generateFeaturePreview(document, candidate);
        if (!cancelled) {
          setPreviewMeshPayload(preview);
          setErrorMessage(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewMeshPayload(null);
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    document,
    editingFeature,
    mode,
    sourceKind,
    sourceSketchId,
    sourceCurveFeatureId,
    sourceEdgeRefs,
    secondarySketchId,
    primaryExtrudeDirRef,
    secondaryExtrudeDirRef,
    targetFaces,
    targetPlaneId,
    directionMode,
    directionRef,
    parsedExtra,
    reverseDirection,
    bidirectional,
    resultFilter,
    apexMode,
    apexPointRefId,
    splitAtDiscontinuity,
    validationError,
    setPreviewMeshPayload,
  ]);

  const handleConfirm = async () => {
    if (!document) return;
    if (validationError) {
      setErrorMessage(validationError);
      setStatusMessage(validationError);
      return;
    }
    if (!activeBody) return;

    const projCount =
      activeBody.features.filter((f) => f.type === 'PROJECTED_CURVE').length + 1;
    const featureData = buildFeatureData(
      editingFeature?.name ?? `ProjectedCurve-${projCount}`
    );

    if (editingFeature) {
      updateFeature(editingFeature.id, featureData);
    } else {
      addFeature({
        id: `proj-curve-${Date.now()}`,
        ...featureData,
      });
    }

    setPreviewMeshPayload(null);
    closePropertyManager();
    await recomputeDocument();
    setStatusMessage(
      editingFeature
        ? `已更新投影曲線「${featureData.name}」`
        : `已建立投影曲線「${featureData.name}」`
    );
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    closePropertyManager();
  };

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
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

  const modeTabs: Array<{ value: ProjectedCurveMode; label: string }> = [
    { value: 'SKETCH_ON_FACE', label: 'A. 平行投面' },
    { value: 'SKETCH_ON_SKETCH', label: 'B. 雙草圖交線' },
    { value: 'NORMAL_TO_FACE', label: 'C. 曲面法向' },
    { value: 'CONICAL_TO_FACE', label: 'D. 錐形透視' },
  ];

  return {
    activePropertyManager,
    handleConfirm,
    handleCancel,
    errorMessage,
    validationError,
    modeTabs,
    setMode,
    mode,
    setSourceKind,
    activatePickSlot,
    sourceKind,
    sourceSketchId,
    setSourceSketchId,
    availableSketches,
    sourceCurveFeatureId,
    setSourceCurveFeatureId,
    availableCurves,
    sourceEdgeRefs,
    activePickSlot,
    setSourceEdgeRefs,
    secondarySketchId,
    setSecondarySketchId,
    primaryExtrudeDirRef,
    setPrimaryExtrudeDirRef,
    availableDatumLines,
    secondaryExtrudeDirRef,
    setSecondaryExtrudeDirRef,
    targetFaces,
    setTargetFaces,
    targetPlaneId,
    setTargetPlaneId,
    availableDatumPlanes,
    setDirectionMode,
    directionMode,
    directionRef,
    setDirectionRef,
    dirXExpr,
    setDirXExpr,
    dirYExpr,
    setDirYExpr,
    dirZExpr,
    setDirZExpr,
    reverseDirection,
    setReverseDirection,
    bidirectional,
    setBidirectional,
    resultFilter,
    setResultFilter,
    approxTolExpr,
    setApproxTolExpr,
    sampleDensityExpr,
    setSampleDensityExpr,
    splitAtDiscontinuity,
    setSplitAtDiscontinuity,
    setApexMode,
    apexMode,
    apexPointRefId,
    setApexPointRefId,
    availableDatumPoints,
    apexXExpr,
    setApexXExpr,
    apexYExpr,
    setApexYExpr,
    apexZExpr,
    setApexZExpr,
  };
}
