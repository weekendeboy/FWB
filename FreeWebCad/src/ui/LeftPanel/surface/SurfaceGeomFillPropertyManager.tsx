import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, Grid, Trash2 } from 'lucide-react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  SurfaceGeomFillFeature,
  SurfaceGeomFillStyle,
} from '../../../types/features';
import { TopoSubShapeRef } from '../../../types/tnp';
import { workerPool } from '../../../workers/workerPool';

export const SurfaceGeomFillPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedSubShapes,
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

  const [boundaryRefs, setBoundaryRefs] = useState<
    Array<TopoSubShapeRef | { sketchId: string; entityId: string }>
  >([]);
  const [fillingStyle, setFillingStyle] = useState<SurfaceGeomFillStyle>('COONS');

  useEffect(() => {
    if (!editingFeatureId || !activeBody) return;
    const feat = activeBody.features.find(
      (f): f is SurfaceGeomFillFeature =>
        f.id === editingFeatureId && f.type === 'SURFACE_GEOMFILL'
    );
    if (feat) {
      setBoundaryRefs(feat.boundaryRefs ?? []);
      setFillingStyle(feat.fillingStyle ?? 'COONS');
    }
  }, [editingFeatureId, activeBody]);

  const handleCaptureSelectedEdges = () => {
    const selectedEdges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
    if (selectedEdges.length === 0) {
      setStatusMessage('請先在 3D 視埠選取 2 至 4 條邊界邊線 (EDGE)');
      return;
    }
    setBoundaryRefs((prev) => {
      const existing = new Set(prev.map((r) => ('persistentId' in r ? r.persistentId : '')));
      const next = [...prev];
      for (const edgeRef of selectedEdges) {
        if (!existing.has(edgeRef.persistentId) && next.length < 4) {
          next.push(edgeRef);
        }
      }
      return next;
    });
  };

  useEffect(() => {
    let cancelled = false;
    if (!document || boundaryRefs.length < 2 || boundaryRefs.length > 4) {
      setPreviewMeshPayload(null);
      return;
    }
    const previewFeat: SurfaceGeomFillFeature = {
      id: editingFeatureId ?? 'preview-surf-geomfill',
      name: 'Surface GeomFill Preview',
      type: 'SURFACE_GEOMFILL',
      isVisible: true,
      isSuppressed: false,
      boundaryRefs,
      fillingStyle,
    };

    const timer = setTimeout(async () => {
      try {
        const payload = await workerPool.getCADWorker().generateFeaturePreview(document, previewFeat);
        if (!cancelled) setPreviewMeshPayload(payload);
      } catch {
        if (!cancelled) setPreviewMeshPayload(null);
      }
    }, 100);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [document, boundaryRefs, fillingStyle, editingFeatureId, setPreviewMeshPayload]);

  const handleConfirm = async () => {
    if (boundaryRefs.length < 2 || boundaryRefs.length > 4) {
      setStatusMessage('網格曲面需要 2 至 4 條邊界曲線');
      return;
    }
    if (editingFeatureId) {
      updateFeature(editingFeatureId, {
        boundaryRefs,
        fillingStyle,
      } as Partial<SurfaceGeomFillFeature>);
    } else {
      const count =
        (activeBody?.features.filter((f) => f.type === 'SURFACE_GEOMFILL').length ?? 0) + 1;
      const newFeat: SurfaceGeomFillFeature = {
        id: `surf-geomfill-${Date.now()}`,
        name: `網格曲面${count}`,
        type: 'SURFACE_GEOMFILL',
        isVisible: true,
        isSuppressed: false,
        boundaryRefs,
        fillingStyle,
      };
      addFeature(newFeat);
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
            onClick={() => void handleConfirm()}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow"
            title="確認套用 (✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow"
            title="取消 (✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
        <div className="font-semibold text-cyan-300 text-xs truncate max-w-[180px]">
          {activePropertyManager?.title}
        </div>
      </div>

      <div className="p-3 space-y-3">
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
              <Grid className="w-3.5 h-3.5 text-cyan-400" />
              邊界曲線 ({boundaryRefs.length} / 4)
            </span>
            <button
              type="button"
              onClick={handleCaptureSelectedEdges}
              className="px-2 py-0.5 rounded bg-cyan-600/30 hover:bg-cyan-600/50 text-cyan-200 border border-cyan-500/40 text-[11px]"
            >
              加入已選邊線
            </button>
          </div>
          <div className="space-y-1 max-h-40 overflow-y-auto">
            {boundaryRefs.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請選取 2～4 條空間邊界邊線
              </div>
            ) : (
              boundaryRefs.map((ref, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 text-[11px] text-cyan-300"
                >
                  <span className="truncate max-w-[190px]">
                    {'persistentId' in ref ? ref.persistentId : `${ref.sketchId}:${ref.entityId}`}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setBoundaryRefs((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="text-slate-400 hover:text-rose-400"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <label className="block text-[11px] font-semibold text-slate-300">
            網格插值演算法 (Filling Style)
          </label>
          <select
            value={fillingStyle}
            onChange={(e) => setFillingStyle(e.target.value as SurfaceGeomFillStyle)}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
          >
            <option value="COONS">Coons 雙線性網格 (COONS)</option>
            <option value="STRETCH">平直張力網格 (STRETCH)</option>
            <option value="CURVED">曲率平滑網格 (CURVED)</option>
          </select>
        </div>
      </div>
    </div>
  );
};
