import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, Copy, ArrowUpDown, Trash2 } from 'lucide-react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import { SurfaceOffsetFeature } from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import type { SelectionMode } from '../../../types/viewport';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { workerPool } from '../../../workers/workerPool';

export const SurfaceOffsetPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedSubShapes,
    setSelectedSubShapes,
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

  const [targetFaces, setTargetFaces] = useState<TopoSubShapeRef[]>([]);
  const [offsetExpr, setOffsetExpr] = useState<string>('2');
  const [isReversed, setIsReversed] = useState<boolean>(false);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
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

  useEffect(() => {
    if (editingFeatureId && activeBody) {
      const feat = activeBody.features.find(
        (f): f is SurfaceOffsetFeature =>
          f.id === editingFeatureId && f.type === 'SURFACE_OFFSET'
      );
      if (feat) {
        setTargetFaces(feat.targetFaces ?? []);
        setOffsetExpr(String(feat.offsetDistance));
        setIsReversed(Boolean(feat.isReversed));
        return;
      }
    }
    const initialFaces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    if (initialFaces.length > 0) {
      setTargetFaces(initialFaces);
    }
  }, [editingFeatureId, activeBody, selectedSubShapes]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const evaluatedOffset = useMemo(() => {
    const res = parseMathExpression(offsetExpr, 'mm', variableMap);
    return res.success ? Math.max(0, res.value) : 0;
  }, [offsetExpr, variableMap]);

  const isCopyMode = Math.abs(evaluatedOffset) <= 1e-6;

  useEffect(() => {
    let cancelled = false;
    if (!document || targetFaces.length === 0) {
      setPreviewMeshPayload(null);
      return;
    }
    const previewFeat: SurfaceOffsetFeature = {
      id: editingFeatureId ?? 'preview-surf-offset',
      name: 'Surface Offset Preview',
      type: 'SURFACE_OFFSET',
      isVisible: true,
      isSuppressed: false,
      targetFaces,
      offsetDistance: evaluatedOffset,
      isReversed,
    };

    const timer = setTimeout(async () => {
      try {
        const payload = await workerPool.scheduleFeaturePreview(document, previewFeat);
        if (!cancelled) setPreviewMeshPayload(payload);
      } catch {
        if (!cancelled) setPreviewMeshPayload(null);
      }
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      workerPool.cancelPendingPreviews();
    };
  }, [document, targetFaces, evaluatedOffset, isReversed, editingFeatureId, setPreviewMeshPayload]);

  const handleCaptureSelectedFaces = () => {
    const faces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    if (faces.length === 0) {
      setStatusMessage('請先在 3D 視埠選取目標表面 (FACE)');
      return;
    }
    setTargetFaces((prev) => {
      const existing = new Set(prev.map((f) => f.persistentId));
      const next = [...prev];
      for (const f of faces) {
        if (!existing.has(f.persistentId)) next.push(f);
      }
      return next;
    });
  };

  const handleConfirm = async () => {
    if (targetFaces.length === 0) {
      setStatusMessage('請至少選取 1 個目標表面');
      return;
    }
    if (editingFeatureId) {
      updateFeature(editingFeatureId, {
        targetFaces,
        offsetDistance: evaluatedOffset,
        isReversed,
      } as Partial<SurfaceOffsetFeature>);
    } else {
      const count =
        (activeBody?.features.filter((f) => f.type === 'SURFACE_OFFSET').length ?? 0) + 1;
      const newFeat: SurfaceOffsetFeature = {
        id: `surf-offset-${Date.now()}`,
        name: isCopyMode ? `複製曲面${count}` : `偏移曲面${count}`,
        type: 'SURFACE_OFFSET',
        isVisible: true,
        isSuppressed: false,
        targetFaces,
        offsetDistance: evaluatedOffset,
        isReversed,
      };
      addFeature(newFeat);
    }
    setPreviewMeshPayload(null);
    closePropertyManager();
    setSelectedSubShapes([]);
    await recomputeDocument();
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    closePropertyManager();
    setSelectedSubShapes([]);
  };

  const confirmRef = useRef<() => Promise<void>>(handleConfirm);
  confirmRef.current = handleConfirm;
  const cancelRef = useRef<() => void>(handleCancel);
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => {
        void confirmRef.current();
      },
      onCancel: () => cancelRef.current(),
    });
  }, [registerPropertyManagerCallbacks]);

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            data-testid="surface-offset-confirm-btn"
            aria-label="確認套用"
            onClick={() => void handleConfirm()}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow"
            title="確認套用 (✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            aria-label="取消"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow"
            title="取消 (✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
        <div className="font-semibold text-teal-300 text-xs truncate max-w-[180px]">
          {activePropertyManager?.title}
        </div>
      </div>

      <div className="p-3 space-y-3">
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
              <Copy className="w-3.5 h-3.5 text-teal-400" />
              目標表面 ({targetFaces.length})
            </span>
            <button
              type="button"
              data-testid="surface-offset-add-faces-btn"
              onClick={handleCaptureSelectedFaces}
              className="px-2 py-0.5 rounded bg-teal-600/30 hover:bg-teal-600/50 text-teal-200 border border-teal-500/40 text-[11px]"
            >
              加入已選面
            </button>
          </div>
          <div className="space-y-1 max-h-36 overflow-y-auto">
            {targetFaces.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請於 3D 視埠點選要偏移或複製的實體/曲面表面
              </div>
            ) : (
              targetFaces.map((f, idx) => (
                <div
                  key={f.persistentId}
                  className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 text-[11px] text-teal-300"
                >
                  <span className="truncate max-w-[190px]">{f.persistentId}</span>
                  <button
                    type="button"
                    onClick={() => setTargetFaces((prev) => prev.filter((_, i) => i !== idx))}
                    className="text-slate-400 hover:text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>偏移距離 (0mm = 複製曲面)</span>
            <button
              type="button"
              data-testid="surface-offset-reverse-btn"
              aria-label="反轉偏移方向"
              onClick={() => setIsReversed(!isReversed)}
              className={`p-1 rounded ${
                isReversed ? 'bg-teal-500/20 text-teal-300' : 'text-slate-400 hover:text-white'
              }`}
              title="反轉法向偏移方向"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="flex items-center space-x-1.5">
            <input
              type="text"
              aria-label="偏移距離"
              data-testid="surface-offset-distance-input"
              value={offsetExpr}
              onChange={(e) => setOffsetExpr(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
            />
            <span className="text-slate-400 text-xs shrink-0">mm</span>
          </div>
          <button
            type="button"
            onClick={() => setOffsetExpr('0')}
            className={`w-full py-1 rounded text-[11px] border transition-colors ${
              isCopyMode
                ? 'bg-teal-600/30 border-teal-500 text-teal-200 font-semibold'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-700'
            }`}
          >
            設為 0mm (複製曲面 Copy Surface)
          </button>
        </div>
      </div>
    </div>
  );
};
