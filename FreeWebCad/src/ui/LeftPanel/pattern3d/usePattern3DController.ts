/**
 * SolidWorks 風格 3D 陣列與鏡射屬性面板 (Pattern3DPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/Pattern3DPropertyManager.tsx
 *
 * 嚴格區隔於 2D 草圖陣列面板 (PatternPropertyPanel.tsx) 與鏡射面板 (MirrorPropertyPanel.tsx)。
 *
 * 規格：
 * 1. 支援 3D 線性陣列 (LINEAR_PATTERN)、3D 環狀陣列 (CIRCULAR_PATTERN) 與 3D 鏡射 (MIRRORED)。
 * 2. 綠勾 ✓ 與紅叉 ✗ 確認控制列 (支援 Enter / Esc 與 ConfirmationCorner 同步)。
 * 3. 尺寸輸入框支援全域設計變數與純手寫 mathExpressionParser 算式求值。
 * 4. 即時琥珀色半透明幾何預覽 (CADWorker.generateFeaturePreview)。
 * 5. 記憶體零洩漏管理與視埠選取模式安全復原。
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  FeatureNode,
  FeatureScopeMode,
  SketchFeature,
  DatumPlaneFeature,
  DatumLineFeature,
  CoordinateSystemFeature,
  LinearPatternFeature,
  CircularPatternFeature,
  MirroredFeature,
  isSolidFeature,
} from '../../../types/features';
import { Vector3D } from '../../../types/math';
import { TopoSubShapeRef } from '../../../types/tnp';
import { TransferableMeshPayload } from '../../../types/worker-rpc';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { workerPool } from '../../../workers/workerPool';
import {
  Pattern3DType,
  AxisPreset,
  PickTarget,
  presetToVector,
  inferAxisPresetAndReverse,
  parseSkippedInstances,
  buildPatternFeature,
} from './pattern3dUtils';


export function usePattern3DController() {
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
    setSelectedSubShapes,
    addFeature,
    updateFeature,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const body = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return body?.features.find(
      (f): f is LinearPatternFeature | CircularPatternFeature | MirroredFeature =>
        f.id === editingFeatureId &&
        (f.type === 'LINEAR_PATTERN' || f.type === 'CIRCULAR_PATTERN' || f.type === 'MIRRORED')
    );
  }, [editingFeatureId, document]);

  const initialType: Pattern3DType =
    (activePropertyManager?.featureType as Pattern3DType) || 'LINEAR_PATTERN';

  const [patternType, setPatternType] = useState<Pattern3DType>(initialType);

  // 可選之既有 3D 特徵清單與「特徵 vs 整個實體」操作對象狀態
  const activeBodyFeatures = useMemo<FeatureNode[]>(() => {
    if (!document) return [];
    const body = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!body) return [];
    const rIdx = document.rollbackIndex;
    const effective =
      rIdx >= 0 && rIdx < body.features.length ? body.features.slice(0, rIdx + 1) : body.features;
    if (editingFeatureId) {
      const idx = effective.findIndex((f) => f.id === editingFeatureId);
      if (idx >= 0) return effective.slice(0, idx);
    }
    return effective;
  }, [document, editingFeatureId]);

  const patternableFeatures = useMemo(() => {
    return activeBodyFeatures.filter(
      (f) =>
        isSolidFeature(f) &&
        !f.isSuppressed &&
        f.type !== 'LINEAR_PATTERN' &&
        f.type !== 'CIRCULAR_PATTERN' &&
        f.type !== 'MIRRORED'
    );
  }, [activeBodyFeatures]);

  const availableSketches = useMemo(() => {
    return activeBodyFeatures.filter((f): f is SketchFeature => f.type === 'SKETCH');
  }, [activeBodyFeatures]);

  const availableCustomDatumPlanes = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is DatumPlaneFeature =>
        f.type === 'DATUM_PLANE' &&
        f.id !== 'plane-front' &&
        f.id !== 'plane-top' &&
        f.id !== 'plane-right'
    );
  }, [activeBodyFeatures]);

  const availableDatumLinesAndCS = useMemo(() => {
    const lines = activeBodyFeatures.filter(
      (f): f is DatumLineFeature => f.type === 'DATUM_LINE' && !f.isSuppressed
    );
    const css = activeBodyFeatures.filter(
      (f): f is CoordinateSystemFeature => f.type === 'COORDINATE_SYSTEM' && !f.isSuppressed
    );
    return { lines, css };
  }, [activeBodyFeatures]);

  const preselectedFeatureIds = useMemo(() => {
    const matched: string[] = [];
    const seen = new Set<string>();
    for (const rawId of selectedIds) {
      const baseId = rawId.split(':')[0];
      if (!seen.has(baseId) && patternableFeatures.some((f) => f.id === baseId)) {
        seen.add(baseId);
        matched.push(baseId);
      }
    }
    return matched;
  }, [selectedIds, patternableFeatures]);

  const [scopeMode, setScopeMode] = useState<'FEATURES' | 'BODY'>(() =>
    preselectedFeatureIds.length > 0 ? 'FEATURES' : 'BODY'
  );
  const [selectedSourceFeatureIds, setSelectedSourceFeatureIds] = useState<string[]>(
    () => preselectedFeatureIds
  );
  const [bodyScopeMode, setBodyScopeMode] = useState<FeatureScopeMode>('ALL_BODIES');
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>([]);
  const [mergeSolids, setMergeSolids] = useState<boolean>(true);
  const [activePickTarget, setActivePickTarget] = useState<PickTarget>(() =>
    initialType === 'CIRCULAR_PATTERN'
      ? 'CIRC_AXIS'
      : initialType === 'MIRRORED'
      ? 'MIRROR_FACE'
      : 'DIR1'
  );
  const [referenceSketchId, setReferenceSketchId] = useState<string>('');

  // 線性陣列：方向 1
  const [linearDirPreset, setLinearDirPreset] = useState<AxisPreset>('X');
  const [linearDirectionRef, setLinearDirectionRef] = useState<string | TopoSubShapeRef | null>(null);
  const [linearSpacingExpr, setLinearSpacingExpr] = useState<string>('20');
  const [linearCount, setLinearCount] = useState<number>(3);
  const [linearIsReversed, setLinearIsReversed] = useState<boolean>(false);

  // 線性陣列：方向 2 (2D 矩陣)
  const [enableDirection2, setEnableDirection2] = useState<boolean>(false);
  const [showDirection2Panel, setShowDirection2Panel] = useState<boolean>(false);
  const [linearDir2Preset, setLinearDir2Preset] = useState<AxisPreset>('Y');
  const [linearDirection2Ref, setLinearDirection2Ref] = useState<string | TopoSubShapeRef | null>(null);
  const [linearSpacing2Expr, setLinearSpacing2Expr] = useState<string>('20');
  const [linearCount2, setLinearCount2] = useState<number>(2);
  const [linearIsReversed2, setLinearIsReversed2] = useState<boolean>(false);

  // 跳過實例
  const [showSkipPanel, setShowSkipPanel] = useState<boolean>(false);
  const [skippedInstancesText, setSkippedInstancesText] = useState<string>('');

  // 環狀陣列狀態
  const [circularAxisRef, setCircularAxisRef] = useState<string>('axis-z');
  const [circularAxisSubShapeRef, setCircularAxisSubShapeRef] = useState<TopoSubShapeRef | null>(null);
  const [circularIsReversed, setCircularIsReversed] = useState<boolean>(false);
  const [circularCount, setCircularCount] = useState<number>(6);
  const [circularAngleExpr, setCircularAngleExpr] = useState<string>('360');
  const [circularIsEqualSpacing, setCircularIsEqualSpacing] = useState<boolean>(true);

  // 鏡射狀態
  const [mirrorPlanePreset, setMirrorPlanePreset] = useState<string>(() => {
    const preselectedPlane = selectedIds.find(
      (id) =>
        id === 'plane-front' ||
        id === 'plane-top' ||
        id === 'plane-right' ||
        availableCustomDatumPlanes.some((dp) => dp.id === id)
    );
    return preselectedPlane ?? 'plane-right';
  });
  const [mirrorFaceRef, setMirrorFaceRef] = useState<TopoSubShapeRef | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const lastHandledSubShapeRef = useRef<TopoSubShapeRef | null>(
    selectedSubShapes.length > 0 ? selectedSubShapes[selectedSubShapes.length - 1] : null
  );

  // 若處於編輯既有特徵模式，自動回填既有參數
  useEffect(() => {
    if (editingFeature) {
      setPatternType(editingFeature.type);
      const srcIds = editingFeature.sourceFeatureIds ?? [];
      setScopeMode(srcIds.length > 0 ? 'FEATURES' : 'BODY');
      setSelectedSourceFeatureIds([...srcIds]);
      setBodyScopeMode(editingFeature.scopeMode ?? 'ALL_BODIES');
      setTargetSolidKeys([...(editingFeature.targetSolidKeys ?? [])]);
      setMergeSolids(editingFeature.mergeSolids !== false);

      if (editingFeature.type === 'LINEAR_PATTERN') {
        const lf = editingFeature as LinearPatternFeature;
        setActivePickTarget('DIR1');
        setLinearCount(lf.count);
        setLinearSpacingExpr(String(lf.spacing));
        setLinearDirectionRef(lf.directionRef ?? null);
        const inferred1 = inferAxisPresetAndReverse(lf.direction, lf.isReversed);
        setLinearDirPreset(inferred1.preset);
        setLinearIsReversed(inferred1.isReversed);

        const hasDir2 = Boolean((lf.count2 && lf.count2 > 1) || lf.direction2 || lf.direction2Ref);
        setEnableDirection2(hasDir2);
        setShowDirection2Panel(hasDir2);
        setLinearCount2(lf.count2 ?? 2);
        setLinearSpacing2Expr(String(lf.spacing2 ?? 20));
        setLinearDirection2Ref(lf.direction2Ref ?? null);
        const inferred2 = inferAxisPresetAndReverse(
          lf.direction2 ?? { x: 0, y: 1, z: 0 },
          lf.isReversed2
        );
        setLinearDir2Preset(inferred2.preset);
        setLinearIsReversed2(inferred2.isReversed);

        const skippedList = lf.skippedInstances ?? [];
        setSkippedInstancesText(skippedList.join(', '));
        setShowSkipPanel(skippedList.length > 0);
      } else if (editingFeature.type === 'CIRCULAR_PATTERN') {
        const cf = editingFeature as CircularPatternFeature;
        setActivePickTarget('CIRC_AXIS');
        setCircularAxisRef(cf.axisRef || 'axis-z');
        setCircularAxisSubShapeRef(cf.axisSubShapeRef ?? null);
        setCircularIsReversed(Boolean(cf.isReversed));
        setCircularCount(cf.count);
        setCircularAngleExpr(String(cf.totalAngle));
        setCircularIsEqualSpacing(cf.isEqualSpacing);
        const skippedList = cf.skippedInstances ?? [];
        setSkippedInstancesText(skippedList.join(', '));
        setShowSkipPanel(skippedList.length > 0);
      } else if (editingFeature.type === 'MIRRORED') {
        const mf = editingFeature as MirroredFeature;
        setActivePickTarget('MIRROR_FACE');
        if (typeof mf.mirrorPlaneRef === 'string') {
          setMirrorPlanePreset(mf.mirrorPlaneRef);
          setMirrorFaceRef(null);
        } else if (mf.mirrorPlaneRef) {
          setMirrorFaceRef(mf.mirrorPlaneRef);
          lastHandledSubShapeRef.current = mf.mirrorPlaneRef;
          setSelectedSubShapes([mf.mirrorPlaneRef]);
        }
      }
    }
  }, [editingFeature, setSelectedSubShapes]);

  // 同步當前型態至 activePropertyManager 與選取模式，並清理卸載狀態
  useEffect(() => {
    const prevMode = useCadStore.getState().selectionMode;
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevMode === 'EDGE' || prevMode === 'FACE' ? prevMode : 'FACE');
      }
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  useEffect(() => {
    const targetMode = patternType === 'MIRRORED' ? 'FACE' : 'EDGE';
    setSelectionMode(targetMode);
    useUIStore.setState((state) => {
      if (
        state.activePropertyManager &&
        (state.activePropertyManager.featureType === 'LINEAR_PATTERN' ||
          state.activePropertyManager.featureType === 'CIRCULAR_PATTERN' ||
          state.activePropertyManager.featureType === 'MIRRORED')
      ) {
        state.activePropertyManager.featureType = patternType;
        state.activePropertyManager.data = {
          ...(state.activePropertyManager.data ?? {}),
          selectedSketchId: referenceSketchId || undefined,
        };
      }
    });
  }, [patternType, referenceSketchId, setSelectionMode]);

  // 監聽視埠子圖元點選 (EDGE / CYLINDER FACE / PLANE FACE) 並依 activePickTarget 填入對應參照框
  useEffect(() => {
    const latest = selectedSubShapes[selectedSubShapes.length - 1] ?? null;
    if (!latest || latest === lastHandledSubShapeRef.current) {
      return;
    }
    lastHandledSubShapeRef.current = latest;

    if (patternType === 'LINEAR_PATTERN') {
      if (activePickTarget === 'DIR2' && enableDirection2) {
        setLinearDirection2Ref(latest);
      } else {
        setLinearDirectionRef(latest);
      }
    } else if (patternType === 'CIRCULAR_PATTERN') {
      setCircularAxisSubShapeRef(latest);
      const labelRef =
        latest.persistentId ||
        `${latest.sourceFeatureId}:${latest.subType === 'FACE' ? 'Face' : 'Edge'}:${latest.localIndex}`;
      setCircularAxisRef(labelRef);
    } else if (patternType === 'MIRRORED' && latest.subType === 'FACE') {
      setMirrorFaceRef(latest);
    }
  }, [selectedSubShapes, patternType, activePickTarget, enableDirection2]);

  // 監聽 3D 基準面、基準軸與局部座標系軸向點選
  useEffect(() => {
    const latestId = selectedIds[selectedIds.length - 1];
    if (!latestId) return;

    if (patternType === 'MIRRORED' && activePickTarget === 'MIRROR_FACE') {
      if (selectedSubShapes.length > 0) return;
      const pickedPlaneId = selectedIds.find(
        (id) =>
          id === 'plane-front' ||
          id === 'plane-top' ||
          id === 'plane-right' ||
          availableCustomDatumPlanes.some((dp) => dp.id === id)
      );
      if (pickedPlaneId) {
        setMirrorPlanePreset(pickedPlaneId);
        setMirrorFaceRef(null);
      }
      return;
    }

    const baseId = latestId.split(':')[0];
    const isDatumLine = availableDatumLinesAndCS.lines.some((dl) => dl.id === latestId);
    const isCoordSys = availableDatumLinesAndCS.css.some((cs) => cs.id === baseId);
    if (!isDatumLine && !isCoordSys) return;

    const axisRefVal = isCoordSys && !/:(X|Y|Z)$/i.test(latestId) ? `${baseId}:Z` : latestId;

    if (patternType === 'LINEAR_PATTERN') {
      if (activePickTarget === 'DIR2' && enableDirection2) {
        setLinearDirection2Ref(axisRefVal);
      } else {
        setLinearDirectionRef(axisRefVal);
      }
    } else if (patternType === 'CIRCULAR_PATTERN') {
      setCircularAxisSubShapeRef(null);
      setCircularAxisRef(axisRefVal);
    }
  }, [
    selectedIds,
    selectedSubShapes.length,
    patternType,
    activePickTarget,
    enableDirection2,
    availableCustomDatumPlanes,
    availableDatumLinesAndCS,
  ]);

  // 變數表字典映射
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  // 解析線性陣列間距 1 & 2
  const parsedLinearSpacing = useMemo(() => {
    const res = parseMathExpression(linearSpacingExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 20;
  }, [linearSpacingExpr, variableMap]);

  const parsedLinearSpacing2 = useMemo(() => {
    const res = parseMathExpression(linearSpacing2Expr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 20;
  }, [linearSpacing2Expr, variableMap]);

  // 解析環狀陣列角度
  const parsedCircularAngle = useMemo(() => {
    const res = parseMathExpression(circularAngleExpr, 'deg', variableMap);
    return res.success && res.value > 0 ? res.value : 360;
  }, [circularAngleExpr, variableMap]);

  // 有效來源特徵清單
  const effectiveSourceFeatureIds = useMemo(() => {
    return scopeMode === 'FEATURES' ? selectedSourceFeatureIds : [];
  }, [scopeMode, selectedSourceFeatureIds]);

  // 有效跳過實例陣列
  const parsedSkippedInstances = useMemo(() => {
    return parseSkippedInstances(skippedInstancesText);
  }, [skippedInstancesText]);

  // 基準線性方向向量 (不帶負號，反向統一交由 isReversed 控制)
  const baseLinearDirection1 = useMemo<Vector3D>(
    () => presetToVector(linearDirPreset),
    [linearDirPreset]
  );

  const baseLinearDirection2 = useMemo<Vector3D>(
    () => presetToVector(linearDir2Preset),
    [linearDir2Preset]
  );

  const preselectedSourceCount = !editingFeature ? preselectedFeatureIds.length : 0;

  const toggleSourceFeature = (featId: string) => {
    setScopeMode('FEATURES');
    setSelectedSourceFeatureIds((prev) =>
      prev.includes(featId) ? prev.filter((id) => id !== featId) : [...prev, featId]
    );
  };

  const clearSourceFeatures = () => {
    setScopeMode('FEATURES');
    setSelectedSourceFeatureIds([]);
  };

  const selectAllSourceFeatures = () => {
    setScopeMode('FEATURES');
    setSelectedSourceFeatureIds(patternableFeatures.map((f) => f.id));
  };

  const toggleSkippedInstanceKey = (key: string) => {
    const current = new Set(parsedSkippedInstances);
    if (current.has(key)) {
      current.delete(key);
    } else {
      current.add(key);
    }
    setSkippedInstancesText(Array.from(current).join(', '));
  };

  const featureOptions = useMemo(() => ({
    id: editingFeatureId ?? `pattern-preview-${Date.now()}`,
    name: editingFeature ? editingFeature.name : '3D變換預覽',
    patternType,
    effectiveSourceFeatureIds,
    mergeSolids,
    baseLinearDirection1,
    linearDirectionRef,
    linearIsReversed,
    linearCount,
    parsedLinearSpacing,
    enableDirection2,
    baseLinearDirection2,
    linearDirection2Ref,
    linearCount2,
    parsedLinearSpacing2,
    linearIsReversed2,
    parsedSkippedInstances,
    circularAxisRef,
    circularAxisSubShapeRef,
    circularIsReversed,
    circularCount,
    parsedCircularAngle,
    circularIsEqualSpacing,
    mirrorFaceRef,
    mirrorPlanePreset,
    bodyScopeMode,
    targetSolidKeys,
  }), [
    editingFeatureId,
    editingFeature,
    patternType,
    effectiveSourceFeatureIds,
    mergeSolids,
    baseLinearDirection1,
    linearDirectionRef,
    linearIsReversed,
    linearCount,
    parsedLinearSpacing,
    enableDirection2,
    baseLinearDirection2,
    linearDirection2Ref,
    linearCount2,
    parsedLinearSpacing2,
    linearIsReversed2,
    parsedSkippedInstances,
    circularAxisRef,
    circularAxisSubShapeRef,
    circularIsReversed,
    circularCount,
    parsedCircularAngle,
    circularIsEqualSpacing,
    mirrorFaceRef,
    mirrorPlanePreset,
    bodyScopeMode,
    targetSolidKeys,
  ]);

  const previewTokenRef = useRef(0);

  // 即時預覽管線 (防抖 150ms 避免快速切換軸向/特徵時連續排入重度 OCCT 布林預覽阻塞 Worker)
  useEffect(() => {
    if (!document) return;
    if (scopeMode === 'FEATURES' && selectedSourceFeatureIds.length === 0) {
      setPreviewMeshPayload(null);
      setErrorMessage(null);
      return;
    }

    const currentToken = ++previewTokenRef.current;
    const tempFeature = buildPatternFeature(featureOptions);

    const timer = window.setTimeout(() => {
      if (currentToken !== previewTokenRef.current) return;
      workerPool
        .getCADWorker()
        .generateFeaturePreview(document, tempFeature)
        .then((payload: TransferableMeshPayload | null) => {
          if (currentToken === previewTokenRef.current) {
            setPreviewMeshPayload(payload);
            setErrorMessage(null);
          }
        })
        .catch((err: unknown) => {
          if (currentToken === previewTokenRef.current) {
            setPreviewMeshPayload(null);
            const msg = err instanceof Error ? err.message : String(err);
            setErrorMessage(msg);
          }
        });
    }, 300);

    return () => {
      window.clearTimeout(timer);
    };
  }, [document, featureOptions, scopeMode, selectedSourceFeatureIds.length, setPreviewMeshPayload]);

  // 確認套用
  const handleConfirm = async () => {
    try {
      if (editingFeatureId && editingFeature) {
        const feature = buildPatternFeature(featureOptions);
        updateFeature(editingFeatureId, feature);
        setPreviewMeshPayload(null);
        setSelectedSubShapes([]);
        closePropertyManager();
        setStatusMessage(`已成功更新 3D 變換特徵「${editingFeature.name}」`);
        return;
      }

      const countLabel =
        patternType === 'LINEAR_PATTERN'
          ? enableDirection2
            ? `${linearCount}x${linearCount2}`
            : `${linearCount}x`
          : patternType === 'CIRCULAR_PATTERN'
          ? `${circularCount}x`
          : '';
      const autoName =
        patternType === 'LINEAR_PATTERN'
          ? `線性陣列<${countLabel}>`
          : patternType === 'CIRCULAR_PATTERN'
          ? `環狀陣列<${countLabel}>`
          : '鏡射特徵';

      const feature = buildPatternFeature({
        ...featureOptions,
        id: `${patternType.toLowerCase()}-${Date.now()}`,
        name: autoName,
      });

      addFeature(feature);
      setPreviewMeshPayload(null);
      setSelectedSubShapes([]);
      closePropertyManager();
      setStatusMessage('3D 變換特徵建立完成');
    } catch (err) {
      console.error('Failed to create pattern feature:', err);
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    setSelectedSubShapes([]);
    closePropertyManager();
  };

  const confirmRef = useRef(handleConfirm);
  const cancelRef = useRef(handleCancel);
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

  const sketchLines = useMemo(() => {
    const out: Array<{ sketchId: string; sketchName: string; lineId: string; isConstruction: boolean }> = [];
    for (const sk of availableSketches) {
      for (const ent of Object.values(sk.entities ?? {})) {
        if (ent.type === 'LINE') {
          out.push({
            sketchId: sk.id,
            sketchName: sk.name,
            lineId: ent.id,
            isConstruction: ent.isConstruction,
          });
        }
      }
    }
    return out;
  }, [availableSketches]);

  return {
    activePropertyManager,
    patternType,
    handleConfirm,
    handleCancel,
    setPatternType,
    setActivePickTarget,
    scopeMode,
    setScopeMode,
    bodyScopeMode,
    setBodyScopeMode,
    targetSolidKeys,
    setTargetSolidKeys,
    patternableFeatures,
    selectedSourceFeatureIds,
    preselectedSourceCount,
    toggleSourceFeature,
    clearSourceFeatures,
    selectAllSourceFeatures,
    linearIsReversed,
    setLinearIsReversed,
    linearDirPreset,
    setLinearDirPreset,
    linearDirectionRef,
    setLinearDirectionRef,
    activePickTarget,
    availableSketches,
    referenceSketchId,
    setReferenceSketchId,
    sketchLines,
    linearSpacingExpr,
    setLinearSpacingExpr,
    linearCount,
    setLinearCount,
    enableDirection2,
    setEnableDirection2,
    showDirection2Panel,
    setShowDirection2Panel,
    linearIsReversed2,
    setLinearIsReversed2,
    linearDir2Preset,
    setLinearDir2Preset,
    linearDirection2Ref,
    setLinearDirection2Ref,
    linearSpacing2Expr,
    setLinearSpacing2Expr,
    linearCount2,
    setLinearCount2,
    circularIsReversed,
    setCircularIsReversed,
    circularAxisRef,
    setCircularAxisRef,
    circularAxisSubShapeRef,
    setCircularAxisSubShapeRef,
    circularAngleExpr,
    setCircularAngleExpr,
    circularCount,
    setCircularCount,
    circularIsEqualSpacing,
    setCircularIsEqualSpacing,
    showSkipPanel,
    setShowSkipPanel,
    parsedSkippedInstances,
    skippedInstancesText,
    setSkippedInstancesText,
    toggleSkippedInstanceKey,
    mirrorPlanePreset,
    setMirrorPlanePreset,
    mirrorFaceRef,
    setMirrorFaceRef,
    availableCustomDatumPlanes,
    mergeSolids,
    setMergeSolids,
    errorMessage,
  };
}
