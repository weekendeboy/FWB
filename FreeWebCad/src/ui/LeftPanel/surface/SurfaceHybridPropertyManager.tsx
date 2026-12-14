import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, Slice, Replace, ArrowUpDown, Trash2 } from 'lucide-react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  FeatureNode,
  CutWithSurfaceFeature,
  ReplaceFaceFeature,
  isSurfaceFeature,
  isSolidFeature,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import { getDefaultDatumPlanes } from '../../../utils/datumPlanes';
import { workerPool } from '../../../workers/workerPool';

export const SurfaceHybridPropertyManager: React.FC = () => {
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
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const featureType = activePropertyManager?.featureType as 'CUT_WITH_SURFACE' | 'REPLACE_FACE';
  const editingFeatureId = activePropertyManager?.editingFeatureId;

  const activeBody = useMemo(() => {
    if (!document) return undefined;
    return document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
  }, [document]);

  const surfaceAndPlaneOptions = useMemo(() => {
    const surfs = (activeBody?.features ?? [])
      .filter((f) => f.id !== editingFeatureId && !f.isSuppressed && isSurfaceFeature(f))
      .map((f) => ({ id: f.id, label: `[曲面] ${f.name}` }));
    if (featureType === 'CUT_WITH_SURFACE') {
      const defaults = getDefaultDatumPlanes().map((d) => ({ id: d.id, label: `[基準面] ${d.name}` }));
      const defaultIds = new Set(defaults.map((d) => d.id));
      const customPlanes = (activeBody?.features ?? [])
        .filter((f) => f.type === 'DATUM_PLANE' && !f.isSuppressed && !defaultIds.has(f.id))
        .map((f) => ({ id: f.id, label: `[基準面] ${f.name}` }));
      return [...surfs, ...defaults, ...customPlanes];
    }
    return surfs;
  }, [activeBody, editingFeatureId, featureType]);

  const upstreamSolidFeatures = useMemo(() => {
    const feats = activeBody?.features ?? [];
    const editIdx = editingFeatureId ? feats.findIndex((f) => f.id === editingFeatureId) : feats.length;
    return feats
      .slice(0, editIdx >= 0 ? editIdx : feats.length)
      .filter((f) => !f.isSuppressed && isSolidFeature(f));
  }, [activeBody, editingFeatureId]);

  const [targetSolidFeatureId, setTargetSolidFeatureId] = useState<string>('');
  const [surfaceId, setSurfaceId] = useState<string>('');
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [autoExtendSurface, setAutoExtendSurface] = useState<boolean>(true);
  const [targetFaces, setTargetFaces] = useState<TopoSubShapeRef[]>([]);

  useEffect(() => {
    if (editingFeatureId && activeBody) {
      const existing = activeBody.features.find((f) => f.id === editingFeatureId);
      if (existing) {
        if (existing.type === 'CUT_WITH_SURFACE') {
          const cws = existing as CutWithSurfaceFeature;
          setTargetSolidFeatureId(cws.targetSolidFeatureId ?? '');
          setSurfaceId(cws.surfaceFeatureId ?? '');
          setIsReversed(Boolean(cws.isReversed));
          setAutoExtendSurface(cws.autoExtendSurface !== false);
        } else if (existing.type === 'REPLACE_FACE') {
          const rf = existing as ReplaceFaceFeature;
          setTargetFaces(rf.targetFaces ?? []);
          setSurfaceId(rf.replacingSurfaceFeatureId ?? '');
          setIsReversed(Boolean(rf.isReversed));
        }
        return;
      }
    }

    const selFaces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    if (featureType === 'REPLACE_FACE' && selFaces.length > 0) {
      setTargetFaces(selFaces);
    }
    const selSurf = selectedIds.find((id) =>
      surfaceAndPlaneOptions.some((opt) => opt.id === id)
    );
    setSurfaceId((prev) => {
      if (prev) return prev;
      if (selSurf) return selSurf;
      return surfaceAndPlaneOptions[0]?.id ?? '';
    });
  }, [
    editingFeatureId,
    activeBody,
    featureType,
    selectedIds,
    selectedSubShapes,
    surfaceAndPlaneOptions,
  ]);

  const buildFeatureNode = (): FeatureNode | null => {
    if (featureType === 'CUT_WITH_SURFACE') {
      if (!surfaceId) return null;
      return {
        id: editingFeatureId ?? `cut-surf-${Date.now()}`,
        name: `曲面切除${(activeBody?.features.filter((f) => f.type === 'CUT_WITH_SURFACE').length ?? 0) + 1}`,
        type: 'CUT_WITH_SURFACE',
        isVisible: true,
        isSuppressed: false,
        ...(targetSolidFeatureId ? { targetSolidFeatureId } : {}),
        surfaceFeatureId: surfaceId,
        isReversed,
        autoExtendSurface,
      };
    }
    if (targetFaces.length === 0 || !surfaceId) return null;
    return {
      id: editingFeatureId ?? `replace-face-${Date.now()}`,
      name: `替換面${(activeBody?.features.filter((f) => f.type === 'REPLACE_FACE').length ?? 0) + 1}`,
      type: 'REPLACE_FACE',
      isVisible: true,
      isSuppressed: false,
      targetFaces,
      replacingSurfaceFeatureId: surfaceId,
      isReversed,
    };
  };

  useEffect(() => {
    let cancelled = false;
    const previewFeat = buildFeatureNode();
    if (!document || !previewFeat) {
      setPreviewMeshPayload(null);
      return;
    }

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
  }, [
    document,
    featureType,
    editingFeatureId,
    targetSolidFeatureId,
    surfaceId,
    isReversed,
    autoExtendSurface,
    targetFaces,
    setPreviewMeshPayload,
  ]);

  const handleCaptureFaces = () => {
    const faces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    if (faces.length === 0) {
      setStatusMessage('請先在 3D 視埠點選欲被替換的實體表面 (FACE)');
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
    const feat = buildFeatureNode();
    if (!feat) {
      setStatusMessage(
        featureType === 'CUT_WITH_SURFACE'
          ? '請選取切割曲面或基準面'
          : '請選取目標實體面與替換自由曲面'
      );
      return;
    }
    if (editingFeatureId) {
      updateFeature(editingFeatureId, feat as Partial<FeatureNode>);
    } else {
      addFeature(feat);
    }
    setPreviewMeshPayload(null);
    closePropertyManager();
    await recomputeDocument();
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    closePropertyManager();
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
            data-testid="surface-hybrid-confirm-btn"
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
        <div className="font-semibold text-emerald-300 text-xs truncate max-w-[180px] flex items-center gap-1">
          {featureType === 'CUT_WITH_SURFACE' ? (
            <Slice className="w-3.5 h-3.5 text-rose-400" />
          ) : (
            <Replace className="w-3.5 h-3.5 text-emerald-400" />
          )}
          <span>{activePropertyManager?.title}</span>
        </div>
      </div>

      <div className="p-3 space-y-3">
        {featureType === 'REPLACE_FACE' && (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-300">
                欲替換之目標實體面 ({targetFaces.length})
              </span>
              <button
                type="button"
                onClick={handleCaptureFaces}
                className="px-2 py-0.5 rounded bg-emerald-600/30 hover:bg-emerald-600/50 text-emerald-200 border border-emerald-500/40 text-[11px]"
              >
                加入已選面
              </button>
            </div>
            <div className="space-y-1 max-h-32 overflow-y-auto">
              {targetFaces.length === 0 ? (
                <div className="text-[11px] text-slate-500 italic p-1">
                  請於 3D 視埠點選實體表面
                </div>
              ) : (
                targetFaces.map((f, idx) => (
                  <div
                    key={f.persistentId}
                    className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 text-[11px] text-emerald-300"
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
        )}

        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-300">
              {featureType === 'CUT_WITH_SURFACE' ? '切割曲面 / 基準面' : '替換自由曲面'}
            </span>
            <button
              type="button"
              data-testid="surface-hybrid-reverse-btn"
              onClick={() => setIsReversed(!isReversed)}
              className={`p-1 rounded flex items-center gap-1 text-[11px] ${
                isReversed ? 'bg-rose-500/20 text-rose-300' : 'text-slate-400 hover:text-white'
              }`}
              title="反轉切除/保留方向"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              <span>反轉方向</span>
            </button>
          </div>
          <select
            aria-label="切割曲面或基準面"
            value={surfaceId}
            onChange={(e) => setSurfaceId(e.target.value)}
            className="w-full px-2 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 text-xs"
          >
            <option value="">-- 請選擇曲面 --</option>
            {surfaceAndPlaneOptions.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>

          {featureType === 'CUT_WITH_SURFACE' && (
            <div className="space-y-2 pt-1">
              <div className="space-y-1">
                <label className="text-[11px] font-semibold text-slate-300 block">
                  目標實體 (選填，預設為當前主體)
                </label>
                <select
                  aria-label="目標切割實體"
                  value={targetSolidFeatureId}
                  onChange={(e) => setTargetSolidFeatureId(e.target.value)}
                  className="w-full px-2 py-1.5 rounded bg-slate-900 border border-slate-700 text-slate-200 text-xs"
                >
                  <option value="">自動 (當前模型主體)</option>
                  {upstreamSolidFeatures.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name} ({f.type})
                    </option>
                  ))}
                </select>
              </div>
              <label className="flex items-center gap-2 cursor-pointer text-[11px] text-slate-300">
                <input
                  type="checkbox"
                  data-testid="surface-hybrid-auto-extend"
                  checked={autoExtendSurface}
                  onChange={(e) => setAutoExtendSurface(e.target.checked)}
                />
                <span>自動延伸曲面確保完全貫穿實體</span>
              </label>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
