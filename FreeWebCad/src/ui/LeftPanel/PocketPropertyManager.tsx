/**
 * SolidWorks 風格伸長除料屬性面板 (PocketPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/PocketPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 草圖輪廓選擇器 (自動選取目標草圖)
 * 3. 結束條件：給定深度 (Blind) / 完全貫穿 (Through All) / 兩側對稱 (Mid Plane)
 * 4. 反轉方向按鈕、參數算式解析 (parseMathExpression 與全域變數)
 * 5. 即時產生黃色半透明除料切削預覽網格 (CADWorker.generateFeaturePreview)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, ArrowUpDown, Sliders, Layers, AlertCircle } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  ExtrudeEndCondition,
  FeatureScopeMode,
  PocketFeature,
  SketchFeature,
  SurfaceOffsetTerminationMode,
} from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { resolveDefaultSketchId } from './defaultSketchResolver';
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

export const PocketPropertyManager: React.FC = () => {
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
    return activeBody?.features.find((f): f is PocketFeature => f.id === editingFeatureId && f.type === 'POCKET');
  }, [editingFeatureId, document]);

  // 1. 可用草圖清單
  const activeBodyFeatures = useMemo(() => {
    if (!document) return [];
    const activeBody = document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features ?? [];
  }, [document]);

  const availableSketches = useMemo(
    () => activeBodyFeatures.filter((f): f is SketchFeature => f.type === 'SKETCH'),
    [activeBodyFeatures]
  );

  // 2. 預設選中草圖（最新未被消耗草圖優先）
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
  const [depthExpr, setDepthExpr] = useState<string>('10');
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [hasDraft, setHasDraft] = useState<boolean>(false);
  const [draftAngleExpr, setDraftAngleExpr] = useState<string>('0');

  // 曲面 / 基準面終止參數 (Task 3.69)
  const [targetSurfaceFeatureId, setTargetSurfaceFeatureId] = useState<string>('');
  const [targetSurfaceRef, setTargetSurfaceRef] = useState<TopoSubShapeRef | null>(null);
  const [surfaceOffsetExpr, setSurfaceOffsetExpr] = useState<string>('5');
  const [surfaceOffsetMode, setSurfaceOffsetMode] = useState<SurfaceOffsetTerminationMode>('NORMAL');
  const [reverseSurfaceOffset, setReverseSurfaceOffset] = useState<boolean>(false);
  const [autoExtendSurface, setAutoExtendSurface] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    () => editingFeature?.scopeMode ?? getDefaultScopeMode(false)
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(() =>
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );

  const isSurfaceMode =
    endCondition === 'UP_TO_SURFACE' || endCondition === 'OFFSET_FROM_SURFACE';

  // 若處於編輯既有特徵模式，自動回填既有參數
  useEffect(() => {
    if (editingFeature) {
      setSelectedSketchId(editingFeature.sketchId);
      setEndCondition(
        editingFeature.endCondition ??
          (editingFeature.isThroughAll
            ? 'THROUGH_ALL'
            : editingFeature.isSymmetric
            ? 'MID_PLANE'
            : 'BLIND')
      );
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
      setScopeMode(editingFeature.scopeMode ?? getDefaultScopeMode(false));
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

  // 3. 變數表字典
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
    return res.success && res.value > 0 ? res.value : 10;
  }, [depthExpr, variableMap]);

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
        id: editingFeatureId ?? `pocket-preview-${Date.now()}`,
        name: editingFeature ? editingFeature.name : '除料預覽',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: selectedSketchId,
        depth: parsedDepth,
        isThroughAll: endCondition === 'THROUGH_ALL',
        isSymmetric: endCondition === 'MID_PLANE',
        isReversed,
        draftAngle: hasDraft ? parsedDraftAngle : undefined,
        ...contourFields,
        ...buildFeatureScopeFields(false, undefined, scopeMode, targetSolidKeys),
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
          console.warn('PocketPropertyManager: preview failed', err);
        },
      }
    );
  }, [
    document,
    selectedSketchId,
    endCondition,
    isSurfaceMode,
    parsedDepth,
    hasDraft,
    parsedDraftAngle,
    isReversed,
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

  // 卸載時清除單軸 Gizmo（預覽網格與排程由 previewSession 負責清理）
  useEffect(() => {
    return () => {
      publishTransformGizmoState(null);
    };
  }, []);

  // 同步單軸除料深度拖曳手柄 (Single-Axis Gizmo)
  useEffect(() => {
    const sk = availableSketches.find((s) => s.id === selectedSketchId);
    if (!sk?.plane || endCondition === 'THROUGH_ALL' || isSurfaceMode) {
      publishTransformGizmoState(null);
      return;
    }
    const sign = isReversed ? -1 : 1;
    publishTransformGizmoState({
      mode: 'SINGLE_AXIS',
      featureType: 'POCKET',
      origin: sk.plane.origin,
      direction: {
        x: sk.plane.normal.x * sign,
        y: sk.plane.normal.y * sign,
        z: sk.plane.normal.z * sign,
      },
      value: parsedDepth,
      minValue: 0.1,
      label: 'Depth',
      isSymmetric: endCondition === 'MID_PLANE',
    });
  }, [availableSketches, selectedSketchId, parsedDepth, isReversed, endCondition, isSurfaceMode]);

  useEffect(() => {
    return subscribeSingleAxisGizmoChange((ev) => {
      if (ev.featureType === 'POCKET') {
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

    const surfaceFields: Partial<PocketFeature> = {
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
      false,
      undefined,
      scopeMode,
      targetSolidKeys
    );

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        sketchId: selectedSketchId,
        depth: parsedDepth,
        isThroughAll: endCondition === 'THROUGH_ALL',
        isSymmetric: endCondition === 'MID_PLANE',
        isReversed,
        draftAngle: hasDraft ? parsedDraftAngle : undefined,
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
    const pocketCount = activeBody
      ? activeBody.features.filter((f) => f.type === 'POCKET').length + 1
      : 1;

    const newPocket: PocketFeature = {
      id: `pocket-${Date.now()}`,
      name: `伸長除料${pocketCount}`,
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: selectedSketchId,
      depth: parsedDepth,
      isThroughAll: endCondition === 'THROUGH_ALL',
      isSymmetric: endCondition === 'MID_PLANE',
      isReversed,
      draftAngle: hasDraft ? parsedDraftAngle : undefined,
      ...contourFields,
      ...scopeFields,
      ...surfaceFields,
    };

    addFeature(newPocket);
    consumeSketchFeature(selectedSketchId);
    closePropertyManager();
    setSelectedSubShapes([]);
    await recomputeDocument();
  };

  // 7. 放棄取消 (✗ / Esc)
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
          title={activePropertyManager?.title || '伸長除料 (Cut / Pocket)'}
        >
          {activePropertyManager?.title || '伸長除料 (Cut / Pocket)'}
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
              尚無可用草圖，請先在實體表面或基準面建立草圖。
            </div>
          ) : (
            <select
              aria-label="選取草圖"
              data-testid="pocket-sketch-select"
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
              <Sliders className="w-3.5 h-3.5 text-red-400" />
              方向 1 (Direction 1)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed(!isReversed)}
              className={`p-1 rounded transition-colors ${
                isReversed ? 'bg-red-500/20 text-red-300 border border-red-500/40' : 'text-slate-400 hover:text-slate-200'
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
              data-testid="pocket-end-condition-select"
              value={endCondition}
              onChange={(e) => {
                setEndCondition(e.target.value as ExtrudeEndCondition);
                setErrorMessage(null);
              }}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500 mb-2"
            >
              <option value="BLIND">給定深度 (Blind)</option>
              <option value="THROUGH_ALL">完全貫穿 (Through All)</option>
              <option value="MID_PLANE">兩側對稱 (Mid Plane)</option>
              <option value="UP_TO_SURFACE">成形到一面 (Up to Surface)</option>
              <option value="OFFSET_FROM_SURFACE">到曲面平移處 (Offset from Surface)</option>
            </select>
          </div>

          {!isSurfaceMode && endCondition !== 'THROUGH_ALL' && (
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
                  data-testid="pocket-depth-input"
                  keypadLabel="深度"
                  keypadUnit="mm"
                  value={depthExpr}
                  onChange={(e) => setDepthExpr(e.target.value)}
                  placeholder="10 或算式"
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
                <span className="text-slate-400 text-xs shrink-0 font-medium">mm</span>
              </div>
            </div>
          )}

          {isSurfaceMode && (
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

          {/* 拔模角 (Draft Angle -60° ~ +60°) */}
          <div className="pt-1 border-t border-slate-750/70">
            <label className="flex items-center space-x-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                aria-label="拔模開/關"
                data-testid="pocket-draft-toggle"
                checked={hasDraft}
                onChange={(e) => setHasDraft(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
              />
              <span>拔模開/關 (Draft Angle)</span>
            </label>

            {hasDraft && (
              <div className="mt-2 pl-4">
                <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1">
                  <span>拔模角度 (-60° ~ +60°)</span>
                  <span className="font-mono text-slate-500">= {parsedDraftAngle.toFixed(2)}°</span>
                </div>
                <div className="flex items-center space-x-1.5">
                  <CadNumberInput
                    type="text"
                    aria-label="拔模角度"
                    data-testid="pocket-draft-angle-input"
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

        {/* 特徵範圍 (Feature Scope) */}
        <FeatureScopeSection
          isAdditive={false}
          scopeMode={scopeMode}
          onScopeModeChange={setScopeMode}
          targetSolidKeys={targetSolidKeys}
          onTargetSolidKeysChange={setTargetSolidKeys}
        />
      </div>
    </div>
  );
};
