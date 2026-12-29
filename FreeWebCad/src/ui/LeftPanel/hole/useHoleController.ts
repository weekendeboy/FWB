/**
 * SolidWorks 風格工程標準螺紋孔精靈屬性面板 (HolePropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/HolePropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 動態 2D 剖面 SVG 工程示意圖（標示沉頭深/徑、皿頭角、主孔深、螺紋牙線與 118°/135° 鑽尖）
 * 3. 一鍵選擇 ISO 公制粗牙/細牙 (M2~M24) 與配合等級 (Close/Normal/Loose) 自動聯動填值
 * 4. 整合 parseMathExpression 與全域變數算式輸入
 * 5. 支援 2D 草圖孔位自動萃取與 3D 表面直接點選打孔座標，並即時產生黃色半透明預覽網格
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  DatumPointFeature,
  FeatureScopeMode,
  HoleCutType,
  HoleDepthType,
  HoleDrillPointType,
  HoleFeature,
  HoleFitType,
  HolePlacementPoint,
  HoleThreadStandard,
  SketchFeature,
} from '../../../types/features';
import { TransferableMeshPayload } from '../../../types/worker-rpc';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import {
  resolveHoleStandardValues,
  validateHoleParameters,
} from '../../../utils/holeStandards';
import { useFeaturePreviewSession } from '../useFeaturePreviewSession';
import {
  buildFeatureScopeFields,
  getDefaultScopeMode,
} from '../components/FeatureScopeSection';
import type { PlacementMode } from './HoleProfileSvg';


export function useHoleController() {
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
    activeFeatureId,
    setSelectionMode,
    addFeature,
    updateFeature,
    consumeSketchFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is HoleFeature => f.id === editingFeatureId && f.type === 'HOLE'
    );
  }, [editingFeatureId, document]);

  const availableSketches = useMemo(() => {
    if (!document) return [];
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is SketchFeature => f.type === 'SKETCH');
  }, [document]);

  const availableDatumPoints = useMemo(() => {
    if (!document) return [];
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is DatumPointFeature => f.type === 'DATUM_POINT');
  }, [document]);

  const defaultSketchId = useMemo(() => {
    const selectedSketch = availableSketches.find(
      (s) => selectedIds.includes(s.id) || s.id === activeFeatureId
    );
    if (selectedSketch) return selectedSketch.id;
    if (availableSketches.length > 0) return availableSketches[availableSketches.length - 1].id;
    return '';
  }, [availableSketches, selectedIds, activeFeatureId]);

  const [placementMode, setPlacementMode] = useState<PlacementMode>(
    editingFeature?.placementPoints && editingFeature.placementPoints.length > 0 && !editingFeature.sketchId
      ? 'SURFACE_POINTS'
      : availableSketches.length > 0
      ? 'SKETCH'
      : 'SURFACE_POINTS'
  );
  const [selectedSketchId, setSelectedSketchId] = useState<string>(defaultSketchId);
  const [placementPoints, setPlacementPoints] = useState<HolePlacementPoint[]>(
    editingFeature?.placementPoints ?? []
  );

  const [holeCutType, setHoleCutType] = useState<HoleCutType>(
    editingFeature?.holeCutType ?? 'NONE'
  );
  const [threadStandard, setThreadStandard] = useState<HoleThreadStandard>(
    editingFeature?.threadStandard ?? 'ISO_METRIC_COARSE'
  );
  const [threadSize, setThreadSize] = useState<string>(editingFeature?.threadSize ?? 'M6');
  const [fitType, setFitType] = useState<HoleFitType>(editingFeature?.fitType ?? 'NORMAL');
  const [threaded, setThreaded] = useState<boolean>(editingFeature?.threaded ?? false);
  const [modelThreadRelief, setModelThreadRelief] = useState<boolean>(
    editingFeature?.modelThreadRelief ?? false
  );

  const initialStd = resolveHoleStandardValues({
    threadStandard: editingFeature?.threadStandard ?? 'ISO_METRIC_COARSE',
    threadSize: editingFeature?.threadSize ?? 'M6',
    fitType: editingFeature?.fitType ?? 'NORMAL',
    threaded: editingFeature?.threaded ?? false,
    holeCutType: editingFeature?.holeCutType ?? 'NONE',
  });

  const [diameterExpr, setDiameterExpr] = useState<string>(
    String(editingFeature?.diameter ?? initialStd.diameter)
  );
  const [depthType, setDepthType] = useState<HoleDepthType>(
    editingFeature?.depthType ?? 'DIMENSION'
  );
  const [depthExpr, setDepthExpr] = useState<string>(String(editingFeature?.depth ?? 15));
  const [holeCutDiaExpr, setHoleCutDiaExpr] = useState<string>(
    String(editingFeature?.holeCutDiameter ?? initialStd.holeCutDiameter ?? 11)
  );
  const [holeCutDepthExpr, setHoleCutDepthExpr] = useState<string>(
    String(editingFeature?.holeCutDepth ?? initialStd.holeCutDepth ?? 6.4)
  );
  const [holeCutAngleExpr, setHoleCutAngleExpr] = useState<string>(
    String(editingFeature?.holeCutAngle ?? initialStd.holeCutAngle ?? 90)
  );
  const [drillPoint, setDrillPoint] = useState<HoleDrillPointType>(
    editingFeature?.drillPoint ?? 'ANGLED'
  );
  const [drillPointAngleExpr, setDrillPointAngleExpr] = useState<string>(
    String(editingFeature?.drillPointAngle ?? 118)
  );
  const [threadPitch, setThreadPitch] = useState<number>(
    editingFeature?.threadPitch ?? initialStd.threadPitch
  );
  const [threadDepthExpr, setThreadDepthExpr] = useState<string>(
    String(editingFeature?.threadDepth ?? 12)
  );
  const [isReversed, setIsReversed] = useState<boolean>(
    Boolean(editingFeature?.isReversed)
  );
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    editingFeature?.scopeMode ?? getDefaultScopeMode(false)
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  // 切換至 3D 表面座標點選時啟用 FACE 拾取模式
  useEffect(() => {
    if (placementMode === 'SURFACE_POINTS') {
      setSelectionMode('FACE');
    }
  }, [placementMode, setSelectionMode]);

  // 編輯既有特徵時回填參數
  useEffect(() => {
    if (!editingFeature) return;
    setPlacementMode(
      editingFeature.placementPoints &&
        editingFeature.placementPoints.length > 0 &&
        !editingFeature.sketchId
        ? 'SURFACE_POINTS'
        : 'SKETCH'
    );
    if (editingFeature.sketchId) setSelectedSketchId(editingFeature.sketchId);
    setPlacementPoints(editingFeature.placementPoints ?? []);
    setHoleCutType(editingFeature.holeCutType);
    setThreadStandard(editingFeature.threadStandard);
    setThreadSize(editingFeature.threadSize ?? 'M6');
    setFitType(editingFeature.fitType ?? 'NORMAL');
    setThreaded(editingFeature.threaded);
    setModelThreadRelief(Boolean(editingFeature.modelThreadRelief));
    setDiameterExpr(String(editingFeature.diameter));
    setDepthType(editingFeature.depthType);
    setDepthExpr(String(editingFeature.depth));
    if (editingFeature.holeCutDiameter !== undefined) {
      setHoleCutDiaExpr(String(editingFeature.holeCutDiameter));
    }
    if (editingFeature.holeCutDepth !== undefined) {
      setHoleCutDepthExpr(String(editingFeature.holeCutDepth));
    }
    if (editingFeature.holeCutAngle !== undefined) {
      setHoleCutAngleExpr(String(editingFeature.holeCutAngle));
    }
    setDrillPoint(editingFeature.drillPoint);
    setDrillPointAngleExpr(String(editingFeature.drillPointAngle));
    if (editingFeature.threadPitch !== undefined) {
      setThreadPitch(editingFeature.threadPitch);
    }
    if (editingFeature.threadDepth !== undefined) {
      setThreadDepthExpr(String(editingFeature.threadDepth));
    }
    setIsReversed(Boolean(editingFeature.isReversed));
    setScopeMode(editingFeature.scopeMode ?? getDefaultScopeMode(false));
    setTargetSolidKeys(
      editingFeature.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
    );
  }, [editingFeature]);

  // 監聽 3D 視埠點選表面加入打孔座標
  const lastConsumedFacePidRef = useRef<string | null>(null);
  useEffect(() => {
    if (placementMode !== 'SURFACE_POINTS' || selectedSubShapes.length === 0) return;
    const latestFace = [...selectedSubShapes].reverse().find((s) => s.subType === 'FACE');
    if (!latestFace || latestFace.persistentId === lastConsumedFacePidRef.current) return;
    lastConsumedFacePidRef.current = latestFace.persistentId;

    const pt = latestFace.fingerprint?.centroid;
    const n = latestFace.fingerprint?.normalOrDirection ?? { x: 0, y: 0, z: 1 };
    if (!pt) return;

    setPlacementPoints((prev) => {
      const exists = prev.some(
        (p) =>
          Math.abs(p.point.x - pt.x) < 1e-3 &&
          Math.abs(p.point.y - pt.y) < 1e-3 &&
          Math.abs(p.point.z - pt.z) < 1e-3
      );
      if (exists) return prev;
      return [...prev, { point: { ...pt }, normal: { ...n } }];
    });
  }, [placementMode, selectedSubShapes]);

  // 標準參數聯動計算
  const applyStandardPreset = (
    nextStandard: HoleThreadStandard,
    nextSize: string,
    nextFit: HoleFitType,
    nextThreaded: boolean,
    nextCutType: HoleCutType
  ) => {
    if (nextStandard === 'NONE') return;
    const resolved = resolveHoleStandardValues({
      threadStandard: nextStandard,
      threadSize: nextSize,
      fitType: nextFit,
      threaded: nextThreaded,
      holeCutType: nextCutType,
    });
    setDiameterExpr(String(resolved.diameter));
    setThreadPitch(resolved.threadPitch);
    if (resolved.holeCutDiameter !== undefined) {
      setHoleCutDiaExpr(String(resolved.holeCutDiameter));
    }
    if (resolved.holeCutDepth !== undefined) {
      setHoleCutDepthExpr(String(resolved.holeCutDepth));
    }
    if (resolved.holeCutAngle !== undefined) {
      setHoleCutAngleExpr(String(resolved.holeCutAngle));
    }
  };

  // 全域變數映射表
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedDiameter = useMemo(() => {
    const res = parseMathExpression(diameterExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 6;
  }, [diameterExpr, variableMap]);

  const parsedDepth = useMemo(() => {
    const res = parseMathExpression(depthExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 15;
  }, [depthExpr, variableMap]);

  const parsedHoleCutDia = useMemo(() => {
    const res = parseMathExpression(holeCutDiaExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : parsedDiameter * 1.8;
  }, [holeCutDiaExpr, variableMap, parsedDiameter]);

  const parsedHoleCutDepth = useMemo(() => {
    const res = parseMathExpression(holeCutDepthExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : parsedDiameter;
  }, [holeCutDepthExpr, variableMap, parsedDiameter]);

  const parsedHoleCutAngle = useMemo(() => {
    const res = parseMathExpression(holeCutAngleExpr, 'deg', variableMap);
    return res.success && res.value > 1 && res.value < 179 ? res.value : 90;
  }, [holeCutAngleExpr, variableMap]);

  const parsedDrillPointAngle = useMemo(() => {
    const res = parseMathExpression(drillPointAngleExpr, 'deg', variableMap);
    return res.success && res.value > 1 && res.value < 179 ? res.value : 118;
  }, [drillPointAngleExpr, variableMap]);

  const parsedThreadDepth = useMemo(() => {
    const res = parseMathExpression(threadDepthExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : Math.max(1, parsedDepth - 2);
  }, [threadDepthExpr, variableMap, parsedDepth]);

  const sketchPointCount = useMemo(() => {
    const sk = availableSketches.find((s) => s.id === selectedSketchId);
    if (!sk) return 0;
    let count = 0;
    for (const ent of Object.values(sk.entities ?? {})) {
      if (ent.type === 'POINT') count++;
      else if ((ent.type === 'CIRCLE' || ent.type === 'ARC') && !ent.isConstruction) count++;
    }
    return count;
  }, [availableSketches, selectedSketchId]);

  const buildFeaturePayload = (id: string, name: string): HoleFeature => ({
    id,
    name,
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    sketchId: placementMode === 'SKETCH' && selectedSketchId ? selectedSketchId : undefined,
    placementPoints:
      placementMode === 'SURFACE_POINTS' && placementPoints.length > 0
        ? placementPoints.map((p) => ({ point: { ...p.point }, normal: { ...p.normal } }))
        : undefined,
    holeCutType,
    threadStandard,
    threadSize: threadStandard !== 'NONE' ? threadSize : undefined,
    fitType: !threaded && threadStandard !== 'NONE' ? fitType : undefined,
    diameter: parsedDiameter,
    depthType,
    depth: parsedDepth,
    holeCutDiameter: holeCutType !== 'NONE' ? parsedHoleCutDia : undefined,
    holeCutDepth: holeCutType === 'COUNTERBORE' ? parsedHoleCutDepth : undefined,
    holeCutAngle: holeCutType === 'COUNTERSINK' ? parsedHoleCutAngle : undefined,
    drillPoint,
    drillPointAngle: parsedDrillPointAngle,
    threaded,
    modelThreadRelief: threaded ? modelThreadRelief : false,
    threadPitch: threaded ? threadPitch : undefined,
    threadDepth: threaded ? parsedThreadDepth : undefined,
    isReversed,
    ...buildFeatureScopeFields(false, undefined, scopeMode, targetSolidKeys),
  });

  // 即時產生黃色半透明預覽（統一走防抖 + 搶佔取消 + 過期結果防護）
  const previewSession = useFeaturePreviewSession();
  useEffect(() => {
    if (!document) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }

    const check = validateHoleParameters({
      diameter: parsedDiameter,
      depth: parsedDepth,
      depthType,
      holeCutType,
      holeCutDiameter: parsedHoleCutDia,
      holeCutDepth: parsedHoleCutDepth,
      holeCutAngle: parsedHoleCutAngle,
      drillPoint,
      drillPointAngle: parsedDrillPointAngle,
    });
    if (!check.valid) {
      setValidationError(check.error ?? '無效的孔參數');
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }
    setValidationError(null);

    const hasLocations =
      (placementMode === 'SKETCH' && Boolean(selectedSketchId) && sketchPointCount > 0) ||
      (placementMode === 'SURFACE_POINTS' && placementPoints.length > 0);
    if (!hasLocations) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }

    return previewSession.schedule(
      document,
      () =>
        buildFeaturePayload(
          editingFeatureId ?? `hole-preview-${Date.now()}`,
          editingFeature ? editingFeature.name : '螺紋孔預覽'
        ),
      {
        debounceMs: 120,
        onResult: (payload: TransferableMeshPayload | null) => {
          setPreviewMeshPayload(payload);
        },
        onError: (err: unknown) => {
          console.warn('HolePropertyManager: preview failed', err);
        },
      }
    );
  }, [
    document,
    editingFeature,
    editingFeatureId,
    placementMode,
    selectedSketchId,
    sketchPointCount,
    placementPoints,
    holeCutType,
    threadStandard,
    threadSize,
    fitType,
    threaded,
    modelThreadRelief,
    parsedDiameter,
    depthType,
    parsedDepth,
    parsedHoleCutDia,
    parsedHoleCutDepth,
    parsedHoleCutAngle,
    drillPoint,
    parsedDrillPointAngle,
    threadPitch,
    parsedThreadDepth,
    isReversed,
    scopeMode,
    targetSolidKeys,
    previewSession,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) {
      closePropertyManager();
      return;
    }

    const check = validateHoleParameters({
      diameter: parsedDiameter,
      depth: parsedDepth,
      depthType,
      holeCutType,
      holeCutDiameter: parsedHoleCutDia,
      holeCutDepth: parsedHoleCutDepth,
      holeCutAngle: parsedHoleCutAngle,
      drillPoint,
      drillPointAngle: parsedDrillPointAngle,
    });
    if (!check.valid) {
      setValidationError(check.error ?? '孔參數不合法');
      setStatusMessage(check.error ?? '孔參數不合法');
      return;
    }

    if (placementMode === 'SKETCH' && (!selectedSketchId || sketchPointCount === 0)) {
      const msg = '請選擇包含點 (POINT) 或非建構圓/弧 (CIRCLE/ARC) 之定位草圖';
      setValidationError(msg);
      setStatusMessage(msg);
      return;
    }
    if (placementMode === 'SURFACE_POINTS' && placementPoints.length === 0) {
      const msg = '請至少在 3D 表面點選或新增一個打孔座標';
      setValidationError(msg);
      setStatusMessage(msg);
      return;
    }

    previewSession.beginCommit();

    if (editingFeatureId && editingFeature) {
      const updated = buildFeaturePayload(editingFeatureId, editingFeature.name);
      updateFeature(editingFeatureId, updated);
      if (placementMode === 'SKETCH' && selectedSketchId) {
        consumeSketchFeature(selectedSketchId);
      }
      closePropertyManager();
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const holeCount = activeBody
      ? activeBody.features.filter((f) => f.type === 'HOLE').length + 1
      : 1;
    const prefix =
      holeCutType === 'COUNTERBORE'
        ? '沉頭孔'
        : holeCutType === 'COUNTERSINK'
        ? '皿頭孔'
        : threaded
        ? '螺紋孔'
        : '標準孔';
    const sizeSuffix = threadStandard !== 'NONE' ? ` ${threadSize}` : '';
    const newHole = buildFeaturePayload(`hole-${Date.now()}`, `${prefix}${sizeSuffix} #${holeCount}`);

    addFeature(newHole);
    if (placementMode === 'SKETCH' && selectedSketchId) {
      consumeSketchFeature(selectedSketchId);
    }
    closePropertyManager();
    await recomputeDocument();
  };

  const handleCancel = () => {
    previewSession.cancel({ clearMesh: true, cancelWorker: true });
    closePropertyManager();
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

  const handleAddManualPoint = () => {
    setPlacementPoints((prev) => [
      ...prev,
      { point: { x: 0, y: 0, z: 0 }, normal: { x: 0, y: 0, z: 1 } },
    ]);
  };

  const handleAddFromDatumPoint = (dpId: string) => {
    const dp = availableDatumPoints.find((d) => d.id === dpId);
    if (!dp) return;
    setPlacementPoints((prev) => [
      ...prev,
      { point: { ...dp.position }, normal: { x: 0, y: 0, z: 1 } },
    ]);
  };

  return {
    activePropertyManager,
    handleConfirm,
    handleCancel,
    holeCutType,
    parsedDiameter,
    parsedDepth,
    depthType,
    parsedHoleCutDia,
    parsedHoleCutDepth,
    parsedHoleCutAngle,
    drillPoint,
    parsedDrillPointAngle,
    threaded,
    threadStandard,
    threadSize,
    threadPitch,
    validationError,
    setHoleCutType,
    applyStandardPreset,
    fitType,
    setThreadStandard,
    setThreadSize,
    setThreaded,
    setFitType,
    modelThreadRelief,
    setModelThreadRelief,
    threadDepthExpr,
    setThreadDepthExpr,
    setIsReversed,
    isReversed,
    diameterExpr,
    setDiameterExpr,
    setDepthType,
    depthExpr,
    setDepthExpr,
    setDrillPoint,
    setDrillPointAngleExpr,
    drillPointAngleExpr,
    holeCutDiaExpr,
    setHoleCutDiaExpr,
    holeCutDepthExpr,
    setHoleCutDepthExpr,
    setHoleCutAngleExpr,
    holeCutAngleExpr,
    setPlacementMode,
    placementMode,
    availableSketches,
    selectedSketchId,
    setSelectedSketchId,
    sketchPointCount,
    handleAddManualPoint,
    availableDatumPoints,
    handleAddFromDatumPoint,
    placementPoints,
    setPlacementPoints,
    scopeMode,
    setScopeMode,
    targetSolidKeys,
    setTargetSolidKeys,
  };
}
