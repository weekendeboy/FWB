/**
 * SolidWorks 風格路徑掃掠屬性面板 (SweepPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/SweepPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列（支援 Enter / Esc 與 ConfirmationCorner 同步）
 * 2. 操作模式切換：掃掠填料 (ADD / AdditivePipe) ⇄ 掃掠除料 (SUBTRACT / SubtractivePipe)
 * 3. 雙選取插槽：
 *    - 藍色插槽：輪廓截面 (Profile Sketch)，支援下拉選單與特徵樹/視埠點選
 *    - 紫色插槽：掃掠路徑 (Path Sketch / 3D Edges)，支援 2D 路徑草圖與 3D 實體邊線多選 (EDGE 模式)
 * 4. 方向標架模式 (Standard / Frenet / Fixed / Binormal，含副法線向量輸入) 與轉角過渡模式 (Transformed / Right Corner / Round Corner)
 * 5. 即時產生黃色半透明預覽網格 (CADWorker.generateFeaturePreview)
 * 6. 確認套用時消費並隱藏輪廓草圖與路徑草圖
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  FeatureScopeMode,
  SweepFeature,
  SweepOperation,
  SweepOrientationMode,
  SweepTransitionMode,
  SketchFeature,
  HelixCurveFeature,
  SpiralCurveFeature,
  ProjectedCurveFeature,
} from '../../../types/features';
import type { TopoSubShapeRef } from '../../../types/tnp';
import type { Vector3D } from '../../../types/math';
import type { SelectionMode } from '../../../types/viewport';
import type { TransferableMeshPayload } from '../../../types/worker-rpc';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { workerPool } from '../../../workers/workerPool';
import {
  buildFeatureScopeFields,
  getDefaultScopeMode,
} from '../components/FeatureScopeSection';

export type SelectionSlot = 'PROFILE' | 'PATH';
export type PathSourceMode =
  | 'SKETCH'
  | 'HELIX'
  | 'SPIRAL'
  | 'PROJECTED_CURVE'
  | 'EDGES';

export function useSweepController() {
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
    setSelectedSubShapes,
    addFeature,
    updateFeature,
    consumeSketchFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is SweepFeature => f.id === editingFeatureId && f.type === 'SWEEP'
    );
  }, [editingFeatureId, document]);

  const availableSketches = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is SketchFeature => f.type === 'SKETCH');
  }, [document]);

  const availableHelices = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is HelixCurveFeature => f.type === 'HELIX');
  }, [document]);

  const availableSpirals = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is SpiralCurveFeature => f.type === 'SPIRAL');
  }, [document]);

  const availableProjectedCurves = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter(
      (f): f is ProjectedCurveFeature => f.type === 'PROJECTED_CURVE'
    );
  }, [document]);

  const initialOperation: SweepOperation =
    editingFeature?.operation ??
    (activePropertyManager?.data?.operation === 'SUBTRACT' ? 'SUBTRACT' : 'ADD');

  const initialDefaults = useMemo(() => {
    if (editingFeature) {
      return {
        profileId: editingFeature.profileSketchId,
        pathId: editingFeature.pathSketchId ?? '',
        helixId: editingFeature.pathHelixId ?? '',
        spiralId: editingFeature.pathSpiralId ?? '',
        curveId: editingFeature.pathCurveFeatureId ?? '',
        pathMode: (
          editingFeature.pathHelixId
            ? 'HELIX'
            : editingFeature.pathSpiralId
            ? 'SPIRAL'
            : editingFeature.pathCurveFeatureId
            ? 'PROJECTED_CURVE'
            : editingFeature.pathEdgeRefs && editingFeature.pathEdgeRefs.length > 0
            ? 'EDGES'
            : 'SKETCH'
        ) as PathSourceMode,
      };
    }

    const baseSelectedIds = selectedIds.map((id) => id.split(':')[0]);
    const selectedSketch = availableSketches.find(
      (s) => baseSelectedIds.includes(s.id) || s.id === activeFeatureId
    );
    const selectedHelix = availableHelices.find(
      (h) => baseSelectedIds.includes(h.id) || h.id === activeFeatureId
    );
    const selectedSpiral = availableSpirals.find(
      (sp) => baseSelectedIds.includes(sp.id) || sp.id === activeFeatureId
    );
    const selectedProjCurve = availableProjectedCurves.find(
      (pc) => baseSelectedIds.includes(pc.id) || pc.id === activeFeatureId
    );

    let profileId = '';
    let pathId = '';
    const helixId = selectedHelix?.id ?? '';
    const spiralId = selectedSpiral?.id ?? '';
    const curveId = selectedProjCurve?.id ?? '';

    if (selectedSketch) {
      profileId = selectedSketch.id;
      const other = availableSketches.find((s) => s.id !== profileId);
      pathId = other?.id ?? '';
    } else if (availableSketches.length >= 2) {
      profileId = availableSketches[availableSketches.length - 2].id;
      pathId = availableSketches[availableSketches.length - 1].id;
    } else if (availableSketches.length === 1) {
      profileId = availableSketches[0].id;
    }

    const inferredMode: PathSourceMode = helixId
      ? 'HELIX'
      : spiralId
      ? 'SPIRAL'
      : curveId
      ? 'PROJECTED_CURVE'
      : 'SKETCH';

    return {
      profileId,
      pathId,
      helixId,
      spiralId,
      curveId,
      pathMode: inferredMode,
    };
  }, [
    editingFeature,
    availableSketches,
    availableHelices,
    availableSpirals,
    availableProjectedCurves,
    selectedIds,
    activeFeatureId,
  ]);

  const [operation, setOperation] = useState<SweepOperation>(initialOperation);
  const [activeSlot, setActiveSlot] = useState<SelectionSlot>('PATH');
  const [profileSketchId, setProfileSketchId] = useState<string>(initialDefaults.profileId);
  const [pathMode, setPathMode] = useState<PathSourceMode>(initialDefaults.pathMode);
  const [pathSketchId, setPathSketchId] = useState<string>(initialDefaults.pathId);
  const [pathHelixId, setPathHelixId] = useState<string>(initialDefaults.helixId);
  const [pathSpiralId, setPathSpiralId] = useState<string>(initialDefaults.spiralId);
  const [pathCurveFeatureId, setPathCurveFeatureId] = useState<string>(
    initialDefaults.curveId
  );
  const [pathEdgeRefs, setPathEdgeRefs] = useState<TopoSubShapeRef[]>(
    editingFeature?.pathEdgeRefs ? [...editingFeature.pathEdgeRefs] : []
  );
  const [orientationMode, setOrientationMode] = useState<SweepOrientationMode>(
    editingFeature?.orientationMode ??
      (initialDefaults.pathMode === 'HELIX' ||
      initialDefaults.pathMode === 'PROJECTED_CURVE'
        ? 'AUXILIARY_SPINE'
        : initialDefaults.pathMode === 'SPIRAL'
        ? 'BINORMAL'
        : 'STANDARD')
  );
  const [binormalXExpr, setBinormalXExpr] = useState<string>(
    String(editingFeature?.binormalVector?.x ?? 0)
  );
  const [binormalYExpr, setBinormalYExpr] = useState<string>(
    String(editingFeature?.binormalVector?.y ?? 1)
  );
  const [binormalZExpr, setBinormalZExpr] = useState<string>(
    String(editingFeature?.binormalVector?.z ?? 0)
  );
  const [transitionMode, setTransitionMode] = useState<SweepTransitionMode>(
    editingFeature?.transitionMode ?? 'TRANSFORMED'
  );
  const [mergeSolids, setMergeSolids] = useState<boolean>(
    editingFeature?.mergeSolids !== false
  );
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    editingFeature?.scopeMode ?? getDefaultScopeMode(initialOperation === 'ADD')
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  const lastSelectedIdsKeyRef = useRef<string>(selectedIds.join(','));
  const lastSubShapesKeyRef = useRef<string>(
    selectedSubShapes.map((s) => s.persistentId).join(',')
  );

  // 掛載時保存原本選取模式，卸載時僅當已無活躍 PropertyManager 才安全復原 (P3-06)
  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  // 切換至 3D 邊線路徑選取模式時自動切換視埠拾取為 EDGE
  useEffect(() => {
    if (pathMode === 'EDGES') {
      setSelectionMode('EDGE');
    }
  }, [pathMode, setSelectionMode]);

  // 編輯既有特徵時回填所有欄位
  useEffect(() => {
    if (!editingFeature) return;
    setOperation(editingFeature.operation);
    setProfileSketchId(editingFeature.profileSketchId);
    if (editingFeature.pathHelixId) {
      setPathMode('HELIX');
      setPathHelixId(editingFeature.pathHelixId);
      setPathSpiralId('');
      setPathCurveFeatureId('');
      setPathSketchId('');
      setPathEdgeRefs([]);
    } else if (editingFeature.pathSpiralId) {
      setPathMode('SPIRAL');
      setPathSpiralId(editingFeature.pathSpiralId);
      setPathHelixId('');
      setPathCurveFeatureId('');
      setPathSketchId('');
      setPathEdgeRefs([]);
    } else if (editingFeature.pathCurveFeatureId) {
      setPathMode('PROJECTED_CURVE');
      setPathCurveFeatureId(editingFeature.pathCurveFeatureId);
      setPathHelixId('');
      setPathSpiralId('');
      setPathSketchId('');
      setPathEdgeRefs([]);
    } else if (editingFeature.pathEdgeRefs && editingFeature.pathEdgeRefs.length > 0) {
      setPathMode('EDGES');
      setPathEdgeRefs([...editingFeature.pathEdgeRefs]);
      setPathSketchId(editingFeature.pathSketchId ?? '');
      setPathHelixId('');
      setPathSpiralId('');
      setPathCurveFeatureId('');
      lastSubShapesKeyRef.current = editingFeature.pathEdgeRefs
        .map((s) => s.persistentId)
        .join(',');
      setSelectedSubShapes([...editingFeature.pathEdgeRefs]);
    } else {
      setPathMode('SKETCH');
      setPathSketchId(editingFeature.pathSketchId ?? '');
      setPathHelixId('');
      setPathSpiralId('');
      setPathCurveFeatureId('');
      setPathEdgeRefs([]);
    }
    setOrientationMode(editingFeature.orientationMode ?? 'STANDARD');
    setBinormalXExpr(String(editingFeature.binormalVector?.x ?? 0));
    setBinormalYExpr(String(editingFeature.binormalVector?.y ?? 1));
    setBinormalZExpr(String(editingFeature.binormalVector?.z ?? 0));
    setTransitionMode(editingFeature.transitionMode ?? 'TRANSFORMED');
    setMergeSolids(editingFeature.mergeSolids !== false);
    setScopeMode(
      editingFeature.scopeMode ??
        getDefaultScopeMode(editingFeature.operation === 'ADD')
    );
    setTargetSolidKeys(
      editingFeature.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
    );
  }, [editingFeature, setSelectedSubShapes]);

  // 未編輯模式中切換建立類型時同步 operation
  useEffect(() => {
    if (editingFeature) return;
    const op = activePropertyManager?.data?.operation;
    if (op === 'ADD' || op === 'SUBTRACT') {
      setOperation(op);
      setScopeMode((prev) =>
        prev === 'SELECTED_BODIES' ? prev : getDefaultScopeMode(op === 'ADD')
      );
    }
  }, [editingFeature, activePropertyManager?.data?.operation]);

  // 監聽視埠/特徵樹點選草圖節點，填入當前啟用之藍色/紫色插槽
  useEffect(() => {
    const key = selectedIds.join(',');
    if (key === lastSelectedIdsKeyRef.current) return;
    lastSelectedIdsKeyRef.current = key;

    const latestRaw = selectedIds[selectedIds.length - 1];
    if (!latestRaw) return;
    const latestId = latestRaw.split(':')[0];

    const helixMatch = availableHelices.find((h) => h.id === latestId);
    if (helixMatch && activeSlot === 'PATH') {
      setPathMode('HELIX');
      setPathHelixId(helixMatch.id);
      setOrientationMode('AUXILIARY_SPINE');
      return;
    }

    const spiralMatch = availableSpirals.find((sp) => sp.id === latestId);
    if (spiralMatch && activeSlot === 'PATH') {
      setPathMode('SPIRAL');
      setPathSpiralId(spiralMatch.id);
      setOrientationMode('BINORMAL');
      return;
    }

    const curveMatch = availableProjectedCurves.find((pc) => pc.id === latestId);
    if (curveMatch && activeSlot === 'PATH') {
      setPathMode('PROJECTED_CURVE');
      setPathCurveFeatureId(curveMatch.id);
      setOrientationMode('AUXILIARY_SPINE');
      return;
    }

    const sketchMatch = availableSketches.find((s) => s.id === latestId);
    if (!sketchMatch) return;

    if (activeSlot === 'PROFILE') {
      setProfileSketchId(sketchMatch.id);
      if (pathSketchId === sketchMatch.id) {
        const alt = availableSketches.find((s) => s.id !== sketchMatch.id);
        setPathSketchId(alt?.id ?? '');
      }
    } else if (activeSlot === 'PATH' && pathMode === 'SKETCH') {
      if (sketchMatch.id !== profileSketchId) {
        setPathSketchId(sketchMatch.id);
      }
    }
  }, [
    selectedIds,
    availableSketches,
    availableHelices,
    availableSpirals,
    availableProjectedCurves,
    activeSlot,
    pathMode,
    profileSketchId,
    pathSketchId,
  ]);

  // 監聽 3D 視埠 EDGE 選取並填入紫色路徑邊線插槽
  useEffect(() => {
    if (pathMode !== 'EDGES') return;
    const key = selectedSubShapes.map((s) => s.persistentId).join(',');
    if (key === lastSubShapesKeyRef.current) return;
    lastSubShapesKeyRef.current = key;

    const edgeSelections = selectedSubShapes.filter((s) => s.subType === 'EDGE');
    const latest = edgeSelections[edgeSelections.length - 1];
    if (latest) {
      const clickedSketch = availableSketches.find(
        (s) => s.id === latest.sourceFeatureId && s.id !== profileSketchId
      );
      if (clickedSketch) {
        setPathMode('SKETCH');
        setPathSketchId(clickedSketch.id);
        setPathEdgeRefs([]);
        return;
      }
    }
    setPathEdgeRefs(edgeSelections);
  }, [pathMode, selectedSubShapes, availableSketches, profileSketchId]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedBinormal = useMemo<Vector3D>(() => {
    const rx = parseMathExpression(binormalXExpr, 'mm', variableMap);
    const ry = parseMathExpression(binormalYExpr, 'mm', variableMap);
    const rz = parseMathExpression(binormalZExpr, 'mm', variableMap);
    return {
      x: rx.success ? rx.value : Number(binormalXExpr) || 0,
      y: ry.success ? ry.value : Number(binormalYExpr) || 0,
      z: rz.success ? rz.value : Number(binormalZExpr) || 0,
    };
  }, [binormalXExpr, binormalYExpr, binormalZExpr, variableMap]);

  const hasValidPath =
    pathMode === 'EDGES'
      ? pathEdgeRefs.length > 0
      : pathMode === 'HELIX'
      ? Boolean(pathHelixId)
      : pathMode === 'SPIRAL'
      ? Boolean(pathSpiralId)
      : pathMode === 'PROJECTED_CURVE'
      ? Boolean(pathCurveFeatureId)
      : Boolean(pathSketchId) && pathSketchId !== profileSketchId;

  const isBinormalValid =
    orientationMode !== 'BINORMAL' ||
    Math.hypot(parsedBinormal.x, parsedBinormal.y, parsedBinormal.z) > 1e-6;

  const buildSweepPayload = (id: string, name: string): SweepFeature => ({
    id,
    name,
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation,
    profileSketchId,
    pathSketchId: pathMode === 'SKETCH' && pathSketchId ? pathSketchId : undefined,
    pathHelixId: pathMode === 'HELIX' && pathHelixId ? pathHelixId : undefined,
    pathSpiralId: pathMode === 'SPIRAL' && pathSpiralId ? pathSpiralId : undefined,
    pathCurveFeatureId:
      pathMode === 'PROJECTED_CURVE' && pathCurveFeatureId
        ? pathCurveFeatureId
        : undefined,
    pathEdgeRefs:
      pathMode === 'EDGES' && pathEdgeRefs.length > 0
        ? pathEdgeRefs.map((ref) => ({ ...ref }))
        : undefined,
    orientationMode,
    binormalVector: orientationMode === 'BINORMAL' ? { ...parsedBinormal } : undefined,
    transitionMode,
    mergeSolids: operation === 'ADD' ? mergeSolids : undefined,
    ...buildFeatureScopeFields(
      operation === 'ADD',
      operation === 'ADD' ? mergeSolids : undefined,
      scopeMode,
      targetSolidKeys
    ),
  });

  const previewTokenRef = useRef(0);

  // 即時產生黃色半透明掃掠預覽網格
  useEffect(() => {
    if (!document || !profileSketchId || !hasValidPath || !isBinormalValid) {
      setPreviewMeshPayload(null);
      if (!isBinormalValid) {
        setErrorMessage('BINORMAL 模式之副法線向量不可為零向量');
      } else {
        setErrorMessage(null);
      }
      return;
    }

    const currentToken = ++previewTokenRef.current;
    const tempSweep = buildSweepPayload(
      editingFeatureId ?? `sweep-preview-${Date.now()}`,
      editingFeature ? editingFeature.name : '掃掠預覽'
    );

    workerPool
      .getCADWorker()
      .generateFeaturePreview(document, tempSweep)
      .then((payload: TransferableMeshPayload | null) => {
        if (previewTokenRef.current === currentToken) {
          if (payload) {
            setPreviewMeshPayload(payload);
            setErrorMessage(null);
          } else {
            setPreviewMeshPayload(null);
            setErrorMessage('無法產生掃掠預覽，請確認截面與路徑為連續且無自相交的幾何曲線');
          }
        }
      })
      .catch((err: unknown) => {
        if (previewTokenRef.current === currentToken) {
          const msg = err instanceof Error ? err.message : String(err);
          setErrorMessage(msg);
          setPreviewMeshPayload(null);
        }
      });
  }, [
    document,
    editingFeatureId,
    editingFeature,
    operation,
    profileSketchId,
    pathMode,
    pathSketchId,
    pathHelixId,
    pathSpiralId,
    pathCurveFeatureId,
    pathEdgeRefs,
    orientationMode,
    parsedBinormal,
    transitionMode,
    mergeSolids,
    scopeMode,
    targetSolidKeys,
    hasValidPath,
    isBinormalValid,
    setPreviewMeshPayload,
  ]);

  const handleRemoveEdgeRef = (persistentId: string) => {
    const next = pathEdgeRefs.filter((e) => e.persistentId !== persistentId);
    const nextSubShapes = selectedSubShapes.filter((s) => s.persistentId !== persistentId);
    lastSubShapesKeyRef.current = nextSubShapes.map((s) => s.persistentId).join(',');
    setPathEdgeRefs(next);
    setSelectedSubShapes(nextSubShapes);
  };

  const handleClearEdgeRefs = () => {
    const nextSubShapes = selectedSubShapes.filter((s) => s.subType !== 'EDGE');
    lastSubShapesKeyRef.current = nextSubShapes.map((s) => s.persistentId).join(',');
    setPathEdgeRefs([]);
    setSelectedSubShapes(nextSubShapes);
  };

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) {
      closePropertyManager();
      setSelectedSubShapes([]);
      return;
    }

    if (!profileSketchId) {
      const msg = '請先選擇一個封閉 2D 草圖作為掃掠輪廓截面';
      setErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    if (!hasValidPath) {
      const msg =
        pathMode === 'EDGES'
          ? '請在 3D 視埠點選至少一條實體邊線作為掃掠路徑'
          : pathMode === 'HELIX'
          ? '請選擇一條 3D 螺旋曲線作為掃掠路徑'
          : pathMode === 'SPIRAL'
          ? '請選擇一條平面蝸線作為掃掠路徑'
          : pathMode === 'PROJECTED_CURVE'
          ? '請選擇一條 3D 投影曲線作為掃掠路徑'
          : '請選擇與輪廓截面不同的 2D 路徑草圖';
      setErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    if (!isBinormalValid) {
      const msg = 'BINORMAL 模式之副法線向量不可為零向量';
      setErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    setPreviewMeshPayload(null);

    if (editingFeatureId && editingFeature) {
      consumeSketchFeature(profileSketchId);
      if (pathMode === 'SKETCH' && pathSketchId) {
        consumeSketchFeature(pathSketchId);
      }
      const updated = buildSweepPayload(editingFeatureId, editingFeature.name);
      updateFeature(editingFeatureId, updated);
      closePropertyManager();
      setSelectedSubShapes([]);
      setStatusMessage(`已更新掃掠特徵「${editingFeature.name}」`);
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const sweepCount =
      (activeBody?.features.filter((f) => f.type === 'SWEEP').length ?? 0) + 1;
    const prefix = operation === 'SUBTRACT' ? '掃掠除料' : '掃掠填料';
    const newSweep = buildSweepPayload(`sweep-${Date.now()}`, `${prefix}${sweepCount}`);

    consumeSketchFeature(profileSketchId);
    if (pathMode === 'SKETCH' && pathSketchId) {
      consumeSketchFeature(pathSketchId);
    }
    addFeature(newSweep);
    closePropertyManager();
    setSelectedSubShapes([]);
    await recomputeDocument();
    setStatusMessage(`已建立${prefix}「${newSweep.name}」`);
  };

  const handleCancel = () => {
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
    activePropertyManager,
    operation,
    handleConfirm,
    handleCancel,
    setOperation,
    setActiveSlot,
    activeSlot,
    availableSketches,
    profileSketchId,
    setProfileSketchId,
    pathSketchId,
    setPathSketchId,
    setPathMode,
    pathMode,
    setOrientationMode,
    setSelectionMode,
    pathHelixId,
    setPathHelixId,
    availableHelices,
    pathSpiralId,
    setPathSpiralId,
    availableSpirals,
    pathCurveFeatureId,
    setPathCurveFeatureId,
    availableProjectedCurves,
    orientationMode,
    pathEdgeRefs,
    handleClearEdgeRefs,
    handleRemoveEdgeRef,
    setBinormalXExpr,
    setBinormalYExpr,
    setBinormalZExpr,
    binormalXExpr,
    binormalYExpr,
    binormalZExpr,
    transitionMode,
    setTransitionMode,
    mergeSolids,
    setMergeSolids,
    scopeMode,
    setScopeMode,
    targetSolidKeys,
    setTargetSolidKeys,
    errorMessage,
  };
}
