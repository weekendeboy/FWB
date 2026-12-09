/**
 * SolidWorks 風格 3D 加強肋屬性面板 (RibPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/RibPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 草圖輪廓選擇器：支援開放單線/折線/圓弧/B-Spline 骨架草圖及封閉輪廓，確認後自動隱藏消費草圖
 * 3. 厚度對齊模式：單側 1 (FIRST_SIDE) / 兩側對稱 (BOTH_SIDES) / 單側 2 (SECOND_SIDE)
 * 4. 延伸方向模式：平行於草圖 (PARALLEL_TO_SKETCH) / 垂直於草圖 (NORMAL_TO_SKETCH)
 * 5. 肋板厚度與可選側面拔模角輸入框 (支援 mathExpressionParser 與全域設計變數)
 * 6. 即時琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Check,
  X,
  Layers,
  Sliders,
  ArrowUpDown,
  AlertCircle,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  FeatureScopeMode,
  RibFeature,
  RibThicknessMode,
  RibExtrudeMode,
  SketchFeature,
} from '../../types/features';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { workerPool } from '../../workers/workerPool';
import {
  FeatureScopeSection,
  buildFeatureScopeFields,
  getDefaultScopeMode,
} from './components/FeatureScopeSection';

export const RibPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedIds,
    activeFeatureId,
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
      (f): f is RibFeature => f.id === editingFeatureId && f.type === 'RIB'
    );
  }, [editingFeatureId, document]);

  const availableSketches = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is SketchFeature => f.type === 'SKETCH');
  }, [document]);

  const defaultSketchId = useMemo(() => {
    const selected = availableSketches.find(
      (s) => selectedIds.includes(s.id) || s.id === activeFeatureId
    );
    if (selected) return selected.id;
    if (availableSketches.length > 0) return availableSketches[availableSketches.length - 1].id;
    return '';
  }, [availableSketches, selectedIds, activeFeatureId]);

  const [selectedSketchId, setSelectedSketchId] = useState<string>(defaultSketchId);
  const [thicknessExpr, setThicknessExpr] = useState<string>('6');
  const [thicknessMode, setThicknessMode] = useState<RibThicknessMode>('BOTH_SIDES');
  const [extrudeMode, setExtrudeMode] = useState<RibExtrudeMode>('PARALLEL_TO_SKETCH');
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [hasDraft, setHasDraft] = useState<boolean>(false);
  const [draftAngleExpr, setDraftAngleExpr] = useState<string>('0');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    () => editingFeature?.scopeMode ?? getDefaultScopeMode(false)
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(() =>
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );

  useEffect(() => {
    if (editingFeature) {
      setSelectedSketchId(editingFeature.sketchId);
      setThicknessExpr(String(editingFeature.thickness));
      setThicknessMode(editingFeature.thicknessMode ?? 'BOTH_SIDES');
      setExtrudeMode(editingFeature.extrudeMode ?? 'PARALLEL_TO_SKETCH');
      setIsReversed(Boolean(editingFeature.isReversed));
      const draftVal = editingFeature.draftAngle ?? 0;
      setHasDraft(draftVal > 0);
      setDraftAngleExpr(String(draftVal));
      setScopeMode(editingFeature.scopeMode ?? getDefaultScopeMode(false));
      setTargetSolidKeys(
        editingFeature.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
      );
    }
  }, [editingFeature]);

  useEffect(() => {
    return () => {
      setPreviewMeshPayload(null);
    };
  }, [setPreviewMeshPayload]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedThickness = useMemo(() => {
    const res = parseMathExpression(thicknessExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 0;
  }, [thicknessExpr, variableMap]);

  const parsedDraftAngle = useMemo(() => {
    if (!hasDraft) return 0;
    const res = parseMathExpression(draftAngleExpr, 'deg', variableMap);
    return res.success ? Math.max(0, Math.min(45, res.value)) : 0;
  }, [hasDraft, draftAngleExpr, variableMap]);

  const previewTokenRef = useRef(0);

  useEffect(() => {
    if (!document || !selectedSketchId || parsedThickness <= 0) {
      setPreviewMeshPayload(null);
      return;
    }

    const currentToken = ++previewTokenRef.current;

    const tempRib: RibFeature = {
      id: editingFeatureId ?? `rib-preview-${Date.now()}`,
      name: editingFeature ? editingFeature.name : '加強肋預覽',
      type: 'RIB',
      isVisible: true,
      isSuppressed: false,
      sketchId: selectedSketchId,
      thickness: parsedThickness,
      thicknessMode,
      extrudeMode,
      draftAngle: hasDraft && parsedDraftAngle > 0 ? parsedDraftAngle : undefined,
      isReversed,
      ...buildFeatureScopeFields(false, undefined, scopeMode, targetSolidKeys),
    };

    workerPool
      .getCADWorker()
      .generateFeaturePreview(document, tempRib)
      .then((payload: TransferableMeshPayload | null) => {
        if (previewTokenRef.current === currentToken) {
          if (payload) {
            setPreviewMeshPayload(payload);
            setErrorMessage(null);
          } else {
            setPreviewMeshPayload(null);
            setErrorMessage('加強肋未能與基底實體交會，請嘗試切換「反轉延伸方向」或延伸模式');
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
    selectedSketchId,
    parsedThickness,
    thicknessMode,
    extrudeMode,
    hasDraft,
    parsedDraftAngle,
    isReversed,
    scopeMode,
    targetSolidKeys,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) return;
    if (!selectedSketchId) {
      setStatusMessage('請先選擇包含開放骨架線或輪廓之草圖');
      return;
    }
    if (parsedThickness <= 0) {
      setStatusMessage('加強肋厚度必須為大於 0 之正數');
      return;
    }

    setPreviewMeshPayload(null);

    const scopeFields = buildFeatureScopeFields(
      false,
      undefined,
      scopeMode,
      targetSolidKeys
    );

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        sketchId: selectedSketchId,
        thickness: parsedThickness,
        thicknessMode,
        extrudeMode,
        draftAngle: hasDraft && parsedDraftAngle > 0 ? parsedDraftAngle : undefined,
        isReversed,
        ...scopeFields,
      });
      consumeSketchFeature(selectedSketchId);
      closePropertyManager();
      setStatusMessage(`已更新加強肋「${editingFeature.name}」 (t=${parsedThickness} mm)`);
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const ribCount = activeBody
      ? activeBody.features.filter((f) => f.type === 'RIB').length + 1
      : 1;

    const newRib: RibFeature = {
      id: `rib-${Date.now()}`,
      name: `加強肋${ribCount}`,
      type: 'RIB',
      isVisible: true,
      isSuppressed: false,
      sketchId: selectedSketchId,
      thickness: parsedThickness,
      thicknessMode,
      extrudeMode,
      draftAngle: hasDraft && parsedDraftAngle > 0 ? parsedDraftAngle : undefined,
      isReversed,
      ...buildFeatureScopeFields(false, undefined, scopeMode, targetSolidKeys),
    };

    addFeature(newRib);
    consumeSketchFeature(selectedSketchId);
    closePropertyManager();

    try {
      await recomputeDocument();
      setStatusMessage(`已成功建立加強肋 (t=${parsedThickness} mm)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`加強肋建立失敗: ${msg}`);
    }
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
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

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 綠勾 ✓ / 紅叉 ✗ 頂部確認列 */}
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

        <div className="font-semibold text-slate-200 text-xs truncate max-w-[170px] flex items-center gap-1.5">
          <Sliders className="w-4 h-4 text-amber-400" />
          <span>{activePropertyManager?.title || '加強肋 (Rib)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-3.5">
        {errorMessage && (
          <div className="p-2 rounded bg-rose-950/70 border border-rose-500/50 text-rose-200 text-[11px] flex items-start gap-1.5">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 1. 骨架草圖選擇器 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-blue-400" />
            <span>加強肋骨架草圖 (Rib Sketch)</span>
          </div>
          <select
            aria-label="加強肋草圖"
            value={selectedSketchId}
            onChange={(e) => setSelectedSketchId(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
          >
            {availableSketches.length === 0 ? (
              <option value="">-- 無可用草圖 --</option>
            ) : (
              availableSketches.map((sk) => (
                <option key={sk.id} value={sk.id}>
                  {sk.name}
                </option>
              ))
            )}
          </select>
          <p className="text-[10px] text-slate-400 leading-snug">
            支援開放單線段、折線、圓弧、B-Spline 骨架草圖（自動延伸貼合實體表面），無須手動封閉。
          </p>
        </div>

        {/* 2. 厚度與單側/對稱模式 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-amber-400" />
            <span>肋板厚度與對齊 (Thickness)</span>
          </div>

          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { id: 'FIRST_SIDE', label: '第一側' },
                { id: 'BOTH_SIDES', label: '兩側對稱' },
                { id: 'SECOND_SIDE', label: '第二側' },
              ] as { id: RibThicknessMode; label: string }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setThicknessMode(item.id)}
                className={`py-1 px-1.5 rounded border text-[11px] font-medium transition-colors ${
                  thicknessMode === item.id
                    ? 'bg-blue-600/30 text-blue-200 border-blue-500'
                    : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex items-center space-x-1.5">
            <input
              type="text"
              aria-label="肋板厚度"
              value={thicknessExpr}
              onChange={(e) => setThicknessExpr(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
            />
            <span className="text-slate-400 text-xs shrink-0 font-medium">mm</span>
          </div>
        </div>

        {/* 3. 延伸方向模式與反轉 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>延伸方向 (Extrusion Direction)</span>
            <button
              type="button"
              onClick={() => setIsReversed((prev) => !prev)}
              className={`flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] transition-colors ${
                isReversed
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/50'
                  : 'bg-slate-900 text-slate-300 border-slate-700 hover:bg-slate-750'
              }`}
              title="反轉指向實體之延伸方向"
            >
              <ArrowUpDown className="w-3 h-3" />
              <span>{isReversed ? '已反轉' : '反轉材料方向'}</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setExtrudeMode('PARALLEL_TO_SKETCH')}
              className={`py-1.5 px-2 rounded border text-[11px] font-medium transition-colors ${
                extrudeMode === 'PARALLEL_TO_SKETCH'
                  ? 'bg-amber-600/25 text-amber-200 border-amber-500'
                  : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200'
              }`}
            >
              平行於草圖
            </button>
            <button
              type="button"
              onClick={() => setExtrudeMode('NORMAL_TO_SKETCH')}
              className={`py-1.5 px-2 rounded border text-[11px] font-medium transition-colors ${
                extrudeMode === 'NORMAL_TO_SKETCH'
                  ? 'bg-amber-600/25 text-amber-200 border-amber-500'
                  : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200'
              }`}
            >
              垂直於草圖
            </button>
          </div>

          {/* 選填拔模斜度 */}
          <div className="pt-1 border-t border-slate-700/60 space-y-2">
            <label className="flex items-center space-x-2 cursor-pointer">
              <input
                type="checkbox"
                checked={hasDraft}
                onChange={(e) => setHasDraft(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-blue-500"
              />
              <span className="text-[11px] text-slate-300">啟用肋板拔模斜度 (Draft)</span>
            </label>
            {hasDraft && (
              <div className="flex items-center space-x-1.5">
                <input
                  type="text"
                  aria-label="肋板拔模角度"
                  value={draftAngleExpr}
                  onChange={(e) => setDraftAngleExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
                <span className="text-slate-400 text-xs shrink-0 font-medium">deg</span>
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
