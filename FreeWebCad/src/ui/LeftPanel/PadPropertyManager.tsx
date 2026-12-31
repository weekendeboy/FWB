/**
 * SolidWorks 風格伸長填料屬性面板 (PadPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/PadPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 草圖輪廓選擇器 (自動選取當前或最近草圖)
 * 3. 方向 1：給定深度 (Blind) / 兩側對稱 (Mid Plane)、反轉方向按鈕、參數算式解析、拔模角度
 * 4. 方向 2 (Direction 2)：啟用核取方塊、次深度輸入
 * 5. 即時產生黃色半透明預覽網格 (CADWorker.generateFeaturePreview)
 * 6. 整合全域變數 (DocumentTree.variables) 與 parseMathExpression
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, ArrowUpDown, Sliders, Layers, CornerDownRight, AlertCircle } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  ExtrudeEndCondition,
  FeatureScopeMode,
  PadFeature,
  SketchFeature,
  SurfaceOffsetTerminationMode,
} from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import { resolveDefaultSketchId } from './defaultSketchResolver';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { resolveSketchContours2D } from '../../utils/contourResolver2D';
import { useFeaturePreviewSession } from './useFeaturePreviewSession';
import {
  publishTransformGizmoState,
  subscribeSingleAxisGizmoChange,
} from '../../viewport/scene/TransformDraggerGizmo';
import { ExtrudeSurfaceTerminationSection } from './components/ExtrudeSurfaceTerminationSection';
import {
  FeatureScopeSection,
  buildFeatureScopeFields,
  getDefaultScopeMode,
} from './components/FeatureScopeSection';
import {
  SelectedContoursSection,
  buildSelectedContoursFields,
} from './components/SelectedContoursSection';
import { CadNumberInput } from './components/CadNumberInput';

export const PadPropertyManager: React.FC = () => {
  const { activePropertyManager, closePropertyManager, registerPropertyManagerCallbacks } = useUIStore();
  const {
    document,
    selectedIds,
    activeFeatureId,
    addFeature,
    updateFeature,
    consumeSketchFeature,
    recomputeDocument,
    setPreviewMeshPayload,
    setSelectedSubShapes,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find((f): f is PadFeature => f.id === editingFeatureId && f.type === 'PAD');
  }, [editingFeatureId, document]);

  // 1. 取得文件中所有可用的草圖清單
  const activeBodyFeatures = useMemo(() => {
    if (!document) return [];
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features ?? [];
  }, [document]);

  const availableSketches = useMemo(
    () => activeBodyFeatures.filter((f): f is SketchFeature => f.type === 'SKETCH'),
    [activeBodyFeatures]
  );

  // 2. 初始草圖推斷：優先選中最新建立且尚未被消耗的草圖，避免殘留選取停在舊草圖
  const defaultSketchId = useMemo(
    () => resolveDefaultSketchId(activeBodyFeatures, selectedIds, activeFeatureId, availableSketches),
    [activeBodyFeatures, availableSketches, selectedIds, activeFeatureId]
  );

  const [selectedSketchId, setSelectedSketchId] = useState<string>(defaultSketchId);
  const [selectedContourIds, setSelectedContourIds] = useState<string[]>(() =>
    editingFeature?.selectedContourIds
      ? [...editingFeature.selectedContourIds]
      : editingFeature?.selectedContours?.regions.map((r) => r.id) ?? []
  );
  const [endCondition, setEndCondition] = useState<ExtrudeEndCondition>('BLIND');
  const [depthExpr, setDepthExpr] = useState<string>('20');
  const [isReversed, setIsReversed] = useState<boolean>(false);

  // 曲面 / 基準面終止參數 (Task 3.69)
  const [targetSurfaceFeatureId, setTargetSurfaceFeatureId] = useState<string>('');
  const [targetSurfaceRef, setTargetSurfaceRef] = useState<TopoSubShapeRef | null>(null);
  const [surfaceOffsetExpr, setSurfaceOffsetExpr] = useState<string>('5');
  const [surfaceOffsetMode, setSurfaceOffsetMode] = useState<SurfaceOffsetTerminationMode>('NORMAL');
  const [reverseSurfaceOffset, setReverseSurfaceOffset] = useState<boolean>(false);
  const [autoExtendSurface, setAutoExtendSurface] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // 拔模角設定
  const [hasDraft, setHasDraft] = useState<boolean>(false);
  const [draftAngleExpr, setDraftAngleExpr] = useState<string>('0');

  // 方向 2 設定
  const [hasDirection2, setHasDirection2] = useState<boolean>(false);
  const [depth2Expr, setDepth2Expr] = useState<string>('10');
  const [mergeSolids, setMergeSolids] = useState<boolean>(true);
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    () => editingFeature?.scopeMode ?? getDefaultScopeMode(true)
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(() =>
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );

  const isSymmetric = endCondition === 'MID_PLANE';
  const isSurfaceMode =
    endCondition === 'UP_TO_SURFACE' || endCondition === 'OFFSET_FROM_SURFACE';

  // 若處於編輯既有特徵模式，自動回填既有參數
  useEffect(() => {
    if (editingFeature) {
      setSelectedSketchId(editingFeature.sketchId);
      const initCond: ExtrudeEndCondition =
        editingFeature.endCondition ?? (editingFeature.isSymmetric ? 'MID_PLANE' : 'BLIND');
      setEndCondition(initCond);
      setDepthExpr(String(editingFeature.depth));
      setIsReversed(Boolean(editingFeature.isReversed));
      setTargetSurfaceFeatureId(editingFeature.targetSurfaceFeatureId ?? '');
      setTargetSurfaceRef(editingFeature.targetSurfaceRef ?? null);
      setSurfaceOffsetExpr(String(editingFeature.surfaceOffset ?? 5));
      setSurfaceOffsetMode(editingFeature.surfaceOffsetMode ?? 'NORMAL');
      setReverseSurfaceOffset(Boolean(editingFeature.reverseSurfaceOffset));
      setAutoExtendSurface(editingFeature.autoExtendSurface !== false);
      setHasDraft(
        editingFeature.draftAngle !== undefined && Math.abs(editingFeature.draftAngle) > 1e-4
      );
      setDraftAngleExpr(String(editingFeature.draftAngle ?? 0));
      const hasD2 = editingFeature.depth2 !== undefined && editingFeature.depth2 > 0;
      setHasDirection2(hasD2);
      setDepth2Expr(String(editingFeature.depth2 ?? 10));
      setMergeSolids(editingFeature.mergeSolids !== false);
      setScopeMode(editingFeature.scopeMode ?? getDefaultScopeMode(true));
      setTargetSolidKeys(
        editingFeature.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
      );
      setSelectedContourIds(
        editingFeature.selectedContourIds
          ? [...editingFeature.selectedContourIds]
          : editingFeature.selectedContours?.regions.map((r) => r.id) ?? []
      );
    }
  }, [editingFeature]);

  const currentSketch = useMemo(
    () => availableSketches.find((s) => s.id === selectedSketchId),
    [availableSketches, selectedSketchId]
  );

  const candidateRegions = useMemo(
    () => (currentSketch ? resolveSketchContours2D(currentSketch.entities).regions : []),
    [currentSketch]
  );

  const contourFields = useMemo(
    () => buildSelectedContoursFields(selectedSketchId, selectedContourIds, candidateRegions),
    [selectedSketchId, selectedContourIds, candidateRegions]
  );

  // 3. 變數表字典映射
  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  // 4. 解析數值
  const parsedDepth = useMemo(() => {
    const res = parseMathExpression(depthExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 20;
  }, [depthExpr, variableMap]);

  const parsedDepth2 = useMemo(() => {
    const res = parseMathExpression(depth2Expr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 10;
  }, [depth2Expr, variableMap]);

  const parsedDraftAngle = useMemo(() => {
    if (!hasDraft) return 0;
    const res = parseMathExpression(draftAngleExpr, 'deg', variableMap);
    return res.success ? Math.max(-60, Math.min(60, res.value)) : 0;
  }, [hasDraft, draftAngleExpr, variableMap]);

  const parsedSurfaceOffset = useMemo(() => {
    const res = parseMathExpression(surfaceOffsetExpr, 'mm', variableMap);
    return res.success ? Math.max(0, res.value) : 0;
  }, [surfaceOffsetExpr, variableMap]);

  const previewSession = useFeaturePreviewSession();

  // 5. 即時更新黃色半透明預覽（統一走防抖 + 搶佔取消 + 過期結果防護）
  useEffect(() => {
    if (!document || !selectedSketchId) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }
    if (isSurfaceMode && !targetSurfaceFeatureId && !targetSurfaceRef) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }

    return previewSession.schedule(
      document,
      () => ({
        id: editingFeatureId ?? `pad-preview-${Date.now()}`,
        name: editingFeature ? editingFeature.name : '伸長預覽',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: selectedSketchId,
        depth: parsedDepth,
        depth2: !isSymmetric && hasDirection2 ? parsedDepth2 : undefined,
        isSymmetric,
        isReversed,
        draftAngle: hasDraft ? parsedDraftAngle : 0,
        mergeSolids,
        ...contourFields,
        ...buildFeatureScopeFields(true, mergeSolids, scopeMode, targetSolidKeys),
        endCondition,
        targetSurfaceFeatureId: isSurfaceMode && targetSurfaceFeatureId ? targetSurfaceFeatureId : undefined,
        targetSurfaceRef: isSurfaceMode && targetSurfaceRef ? targetSurfaceRef : undefined,
        surfaceOffset: endCondition === 'OFFSET_FROM_SURFACE' ? parsedSurfaceOffset : 0,
        surfaceOffsetMode: endCondition === 'OFFSET_FROM_SURFACE' ? surfaceOffsetMode : undefined,
        reverseSurfaceOffset:
          endCondition === 'OFFSET_FROM_SURFACE' ? reverseSurfaceOffset : undefined,
        autoExtendSurface: isSurfaceMode ? autoExtendSurface : undefined,
      }),
      {
        debounceMs: 150,
        onResult: (payload: TransferableMeshPayload | null) => {
          setPreviewMeshPayload(payload);
        },
        onError: (err: unknown) => {
          console.warn('PadPropertyManager: preview failed', err);
        },
      }
    );
  }, [
    document,
    selectedSketchId,
    endCondition,
    isSurfaceMode,
    parsedDepth,
    parsedDepth2,
    hasDirection2,
    isSymmetric,
    isReversed,
    hasDraft,
    parsedDraftAngle,
    mergeSolids,
    scopeMode,
    targetSolidKeys,
    targetSurfaceFeatureId,
    targetSurfaceRef,
    parsedSurfaceOffset,
    surfaceOffsetMode,
    reverseSurfaceOffset,
    autoExtendSurface,
    contourFields,
    editingFeatureId,
    editingFeature,
    previewSession,
    setPreviewMeshPayload,
  ]);

  // 元件卸載時清除單軸 Gizmo（預覽網格與排程由 previewSession 負責清理）
  useEffect(() => {
    return () => {
      publishTransformGizmoState(null);
    };
  }, []);

  // 同步單軸伸長深度拖曳手柄 (Single-Axis Gizmo)
  useEffect(() => {
    const sk = availableSketches.find((s) => s.id === selectedSketchId);
    if (!sk?.plane || isSurfaceMode) {
      publishTransformGizmoState(null);
      return;
    }
    const sign = isReversed ? -1 : 1;
    publishTransformGizmoState({
      mode: 'SINGLE_AXIS',
      featureType: 'PAD',
      origin: sk.plane.origin,
      direction: {
        x: sk.plane.normal.x * sign,
        y: sk.plane.normal.y * sign,
        z: sk.plane.normal.z * sign,
      },
      value: parsedDepth,
      minValue: 0.1,
      label: 'Depth',
      isSymmetric,
    });
  }, [availableSketches, selectedSketchId, parsedDepth, isReversed, isSymmetric, isSurfaceMode]);

  useEffect(() => {
    return subscribeSingleAxisGizmoChange((ev) => {
      if (ev.featureType === 'PAD') {
        setDepthExpr(String(ev.value));
      }
    });
  }, []);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  // 6. 確認套用 (✓ / Enter)
  const handleConfirm = async () => {
    if (!document || !selectedSketchId) {
      closePropertyManager();
      return;
    }
    if (isSurfaceMode && !targetSurfaceFeatureId && !targetSurfaceRef) {
      setErrorMessage('請先點選 3D 表面或選擇目標曲面／基準面');
      return;
    }
    setErrorMessage(null);
    previewSession.beginCommit();

    const surfaceFields: Partial<PadFeature> = {
      endCondition,
      targetSurfaceFeatureId: isSurfaceMode && targetSurfaceFeatureId ? targetSurfaceFeatureId : undefined,
      targetSurfaceRef: isSurfaceMode && targetSurfaceRef ? targetSurfaceRef : undefined,
      surfaceOffset: endCondition === 'OFFSET_FROM_SURFACE' ? parsedSurfaceOffset : undefined,
      surfaceOffsetMode: endCondition === 'OFFSET_FROM_SURFACE' ? surfaceOffsetMode : undefined,
      reverseSurfaceOffset:
        endCondition === 'OFFSET_FROM_SURFACE' ? reverseSurfaceOffset : undefined,
      autoExtendSurface: isSurfaceMode ? autoExtendSurface : undefined,
    };

    const scopeFields = buildFeatureScopeFields(
      true,
      mergeSolids,
      scopeMode,
      targetSolidKeys
    );

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        sketchId: selectedSketchId,
        depth: parsedDepth,
        depth2: !isSymmetric && hasDirection2 ? parsedDepth2 : undefined,
        isSymmetric,
        isReversed,
        draftAngle: hasDraft ? parsedDraftAngle : 0,
        mergeSolids,
        ...contourFields,
        ...scopeFields,
        ...surfaceFields,
      });
      consumeSketchFeature(selectedSketchId);
      closePropertyManager();
      setSelectedSubShapes([]);
      await recomputeDocument();
      return;
    }

    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const padCount = activeBody ? activeBody.features.filter((f) => f.type === 'PAD').length + 1 : 1;

    const newPad: PadFeature = {
      id: `pad-${Date.now()}`,
      name: `伸長填料${padCount}`,
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: selectedSketchId,
      depth: parsedDepth,
      depth2: !isSymmetric && hasDirection2 ? parsedDepth2 : undefined,
      isSymmetric,
      isReversed,
      draftAngle: hasDraft ? parsedDraftAngle : 0,
      mergeSolids,
      ...contourFields,
      ...scopeFields,
      ...surfaceFields,
    };

    addFeature(newPad);
    consumeSketchFeature(selectedSketchId);
    closePropertyManager();
    setSelectedSubShapes([]);
    await recomputeDocument();
  };

  // 7. 取消放棄 (✗ / Esc)
  const handleCancel = () => {
    previewSession.cancel({ clearMesh: true, cancelWorker: true });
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

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 頂部 SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleConfirm}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用 (Enter / ✓)"
            aria-label="確認套用"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="放棄取消 (Esc / ✗)"
            aria-label="放棄取消"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>

        <div
          className="font-semibold text-slate-200 text-xs min-w-0 flex-1 pl-2 text-right truncate"
          title={activePropertyManager?.title || '伸長 (Pad / Extrude)'}
        >
          {activePropertyManager?.title || '伸長 (Pad / Extrude)'}
        </div>
      </div>

      <div className="p-3 space-y-4">
        {/* 草圖輪廓選擇器 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300 mb-1.5">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              選取草圖 (Sketch Profile)
            </span>
          </div>

          {availableSketches.length === 0 ? (
            <div className="text-[11px] text-amber-400/90 italic p-1 bg-amber-950/30 rounded border border-amber-500/30">
              尚無可用草圖，請先在基準面建立閉合草圖。
            </div>
          ) : (
            <select
              aria-label="選取草圖"
              data-testid="pad-sketch-select"
              value={selectedSketchId}
              onChange={(e) => {
                setSelectedSketchId(e.target.value);
                setSelectedContourIds([]);
              }}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
            >
              {availableSketches.map((sk) => (
                <option key={sk.id} value={sk.id}>
                  {sk.name} ({Object.keys(sk.entities).length} 圖元)
                </option>
              ))}
            </select>
          )}
        </div>

        <SelectedContoursSection
          sketchId={selectedSketchId}
          sketchEntities={currentSketch?.entities}
          selectedContourIds={selectedContourIds}
          onChangeSelectedContourIds={setSelectedContourIds}
          initialSelectedContours={editingFeature?.selectedContours}
        />

        {/* 方向 1 (Direction 1) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-amber-400" />
              方向 1 (Direction 1)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed(!isReversed)}
              className={`p-1 rounded transition-colors ${
                isReversed ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40' : 'text-slate-400 hover:text-slate-200'
              }`}
              title="反轉方向"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">結束條件 (End Condition)</label>
            <select
              aria-label="結束條件"
              data-testid="pad-end-condition-select"
              value={endCondition}
              onChange={(e) => {
                setEndCondition(e.target.value as ExtrudeEndCondition);
                setErrorMessage(null);
              }}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500 mb-2"
            >
              <option value="BLIND">給定深度 (Blind)</option>
              <option value="MID_PLANE">兩側對稱 (Mid Plane)</option>
              <option value="UP_TO_SURFACE">成形到一面 (Up to Surface)</option>
              <option value="OFFSET_FROM_SURFACE">到曲面平移處 (Offset from Surface)</option>
            </select>
          </div>

          {!isSurfaceMode ? (
            <div>
              <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                <span>深度 (Depth)</span>
                <span className="text-[10px] text-slate-500 font-mono">
                  = {parsedDepth.toFixed(2)} mm
                </span>
              </div>
              <div className="flex items-center space-x-1.5">
                <CadNumberInput
                  type="text"
                  aria-label="深度"
                  data-testid="pad-depth-input"
                  keypadLabel="深度"
                  keypadUnit="mm"
                  value={depthExpr}
                  onChange={(e) => setDepthExpr(e.target.value)}
                  placeholder="20 或算式 =Width/2"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
                <span className="text-slate-400 text-xs shrink-0 font-medium">mm</span>
              </div>
            </div>
          ) : (
            <ExtrudeSurfaceTerminationSection
              document={document}
              endCondition={endCondition}
              targetSurfaceFeatureId={targetSurfaceFeatureId}
              setTargetSurfaceFeatureId={(id) => {
                setTargetSurfaceFeatureId(id);
                setErrorMessage(null);
              }}
              targetSurfaceRef={targetSurfaceRef}
              setTargetSurfaceRef={(ref) => {
                setTargetSurfaceRef(ref);
                setErrorMessage(null);
              }}
              surfaceOffsetExpr={surfaceOffsetExpr}
              setSurfaceOffsetExpr={setSurfaceOffsetExpr}
              parsedSurfaceOffset={parsedSurfaceOffset}
              surfaceOffsetMode={surfaceOffsetMode}
              setSurfaceOffsetMode={setSurfaceOffsetMode}
              reverseSurfaceOffset={reverseSurfaceOffset}
              setReverseSurfaceOffset={setReverseSurfaceOffset}
              autoExtendSurface={autoExtendSurface}
              setAutoExtendSurface={setAutoExtendSurface}
            />
          )}

          {errorMessage && (
            <div className="flex items-start gap-1.5 text-[11px] text-rose-300 bg-rose-950/50 border border-rose-500/40 rounded p-2">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* 拔模角 (Draft) */}
          <div className="pt-1 border-t border-slate-750/70">
            <label className="flex items-center space-x-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                aria-label="拔模開/關"
                data-testid="pad-draft-toggle"
                checked={hasDraft}
                onChange={(e) => setHasDraft(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
              />
              <span>拔模開/關 (Draft Angle)</span>
            </label>

            {hasDraft && (
              <div className="mt-2 pl-4">
                <div className="flex items-center space-x-1.5">
                  <CadNumberInput
                    type="text"
                    aria-label="拔模角度"
                    data-testid="pad-draft-angle-input"
                    keypadLabel="拔模角度"
                    keypadUnit="deg"
                    value={draftAngleExpr}
                    onChange={(e) => setDraftAngleExpr(e.target.value)}
                    placeholder="0"
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  />
                  <span className="text-slate-400 text-xs shrink-0 font-medium">deg</span>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* 方向 2 (Direction 2) */}
        {!isSymmetric && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
            <label className="flex items-center space-x-2 text-[11px] font-semibold text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={hasDirection2}
                onChange={(e) => setHasDirection2(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
              />
              <span className="flex items-center gap-1">
                <CornerDownRight className="w-3.5 h-3.5 text-indigo-400" />
                方向 2 (Direction 2)
              </span>
            </label>

            {hasDirection2 && (
              <div className="pt-2 pl-4 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span>次深度 (Depth 2)</span>
                  <span className="text-[10px] text-slate-500 font-mono">
                    = {parsedDepth2.toFixed(2)} mm
                  </span>
                </div>
                <div className="flex items-center space-x-1.5">
                  <CadNumberInput
                    type="text"
                    keypadLabel="次深度"
                    keypadUnit="mm"
                    value={depth2Expr}
                    onChange={(e) => setDepth2Expr(e.target.value)}
                    placeholder="10"
                    className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                  />
                  <span className="text-slate-400 text-xs shrink-0 font-medium">mm</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 合併結果 (Merge Result) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={mergeSolids}
              onChange={(e) => setMergeSolids(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
            />
            <span>合併結果 (Merge Result)</span>
          </label>
          {!mergeSolids && (
            <div className="text-[10px] text-amber-300/90 mt-1 pl-5">
              取消勾選將建立獨立多本體 (TopoDS_Compound)
            </div>
          )}
        </div>

        {/* 特徵範圍 (Feature Scope) */}
        <FeatureScopeSection
          isAdditive={true}
          mergeSolids={mergeSolids}
          scopeMode={scopeMode}
          onScopeModeChange={setScopeMode}
          targetSolidKeys={targetSolidKeys}
          onTargetSolidKeysChange={setTargetSolidKeys}
        />
      </div>
    </div>
  );
};
