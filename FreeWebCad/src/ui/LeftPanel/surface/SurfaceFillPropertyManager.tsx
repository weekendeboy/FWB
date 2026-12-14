import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, Plus, Trash2, Waves, Crosshair } from 'lucide-react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  SketchFeature,
  SurfaceFillFeature,
  SurfaceFillBoundaryEdge,
  SurfaceBoundaryContinuity,
} from '../../../types/features';
import { Vector3D } from '../../../types/math';
import type { SelectionMode } from '../../../types/viewport';
import { workerPool } from '../../../workers/workerPool';

export const SurfaceFillPropertyManager: React.FC = () => {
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

  const availableSketchCurves = useMemo(() => {
    if (!activeBody) return [];
    const items: Array<{ key: string; sketchId: string; entityId: string; label: string }> = [];
    for (const f of activeBody.features) {
      if (f.type !== 'SKETCH' || f.isSuppressed) continue;
      const sk = f as SketchFeature;
      for (const ent of Object.values(sk.entities ?? {})) {
        if (ent.isConstruction || ent.type === 'POINT') continue;
        items.push({
          key: `${sk.id}::${ent.id}`,
          sketchId: sk.id,
          entityId: ent.id,
          label: `[草圖] ${sk.name} : ${ent.type} (${ent.id})`,
        });
      }
    }
    return items;
  }, [activeBody]);

  const [boundaries, setBoundaries] = useState<SurfaceFillBoundaryEdge[]>([]);
  const [sketchCurvePicker, setSketchCurvePicker] = useState<string>('');
  const [passingPoints, setPassingPoints] = useState<Vector3D[]>([]);
  const [ptInput, setPtInput] = useState<{ x: string; y: string; z: string }>({
    x: '0',
    y: '0',
    z: '0',
  });

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    setSelectionMode('EDGE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  useEffect(() => {
    if (!editingFeatureId || !activeBody) return;
    const feat = activeBody.features.find(
      (f): f is SurfaceFillFeature => f.id === editingFeatureId && f.type === 'SURFACE_FILL'
    );
    if (feat) {
      setBoundaries(feat.boundaries ?? []);
      setPassingPoints(
        (feat.passingPoints ?? [])
          .map((p) => p.coords)
          .filter((c): c is Vector3D => Boolean(c))
      );
    }
  }, [editingFeatureId, activeBody]);

  // 自動收集視埠選取的邊線與鄰面
  const handleCaptureSelectedEdges = () => {
    const selectedEdges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
    if (selectedEdges.length === 0) {
      setStatusMessage('請先在 3D 視埠選取邊界邊線 (EDGE)');
      return;
    }
    setBoundaries((prev) => {
      const existingIds = new Set(
        prev.map((b) => ('persistentId' in b.edgeRef ? b.edgeRef.persistentId : ''))
      );
      const next = [...prev];
      for (const edgeRef of selectedEdges) {
        if (!existingIds.has(edgeRef.persistentId)) {
          next.push({ edgeRef, continuity: 'C0' });
        }
      }
      return next;
    });
  };

  const handleAddSketchCurveBoundary = () => {
    if (!sketchCurvePicker) return;
    const sepIdx = sketchCurvePicker.indexOf('::');
    if (sepIdx < 0) return;
    const sketchId = sketchCurvePicker.slice(0, sepIdx);
    const entityId = sketchCurvePicker.slice(sepIdx + 2);
    setBoundaries((prev) => {
      const exists = prev.some(
        (b) =>
          !('persistentId' in b.edgeRef) &&
          b.edgeRef.sketchId === sketchId &&
          b.edgeRef.entityId === entityId
      );
      if (exists) return prev;
      return [...prev, { edgeRef: { sketchId, entityId }, continuity: 'C0' }];
    });
    setSketchCurvePicker('');
  };

  const handleAssignSupportFace = (idx: number) => {
    const selectedFace = selectedSubShapes.find((s) => s.subType === 'FACE');
    if (!selectedFace) {
      setStatusMessage('請先在 3D 視埠點選一個鄰接表面 (FACE) 作為相切支撐面');
      return;
    }
    setBoundaries((prev) =>
      prev.map((b, i) => (i === idx ? { ...b, supportFaceRef: selectedFace } : b))
    );
  };

  const handleAddPassingPoint = () => {
    const x = parseFloat(ptInput.x) || 0;
    const y = parseFloat(ptInput.y) || 0;
    const z = parseFloat(ptInput.z) || 0;
    setPassingPoints((prev) => [...prev, { x, y, z }]);
  };

  useEffect(() => {
    let cancelled = false;
    if (!document || boundaries.length === 0) {
      setPreviewMeshPayload(null);
      return;
    }
    const previewFeat: SurfaceFillFeature = {
      id: editingFeatureId ?? 'preview-surf-fill',
      name: 'Surface Fill Preview',
      type: 'SURFACE_FILL',
      isVisible: true,
      isSuppressed: false,
      boundaries,
      passingPoints: passingPoints.map((coords) => ({ coords })),
    };

    const timer = setTimeout(async () => {
      try {
        const payload = await workerPool.scheduleFeaturePreview(document, previewFeat);
        if (!cancelled) setPreviewMeshPayload(payload);
      } catch {
        if (!cancelled) setPreviewMeshPayload(null);
      }
    }, 200);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      workerPool.cancelPendingPreviews();
    };
  }, [document, boundaries, passingPoints, editingFeatureId, setPreviewMeshPayload]);

  const handleConfirm = async () => {
    if (boundaries.length === 0) {
      setStatusMessage('填充曲面至少需要 1 條邊界曲線');
      return;
    }
    const pointList = passingPoints.map((coords) => ({ coords }));
    if (editingFeatureId) {
      updateFeature(editingFeatureId, {
        boundaries,
        passingPoints: pointList,
      } as Partial<SurfaceFillFeature>);
    } else {
      const count =
        (activeBody?.features.filter((f) => f.type === 'SURFACE_FILL').length ?? 0) + 1;
      const newFeat: SurfaceFillFeature = {
        id: `surf-fill-${Date.now()}`,
        name: `填充曲面${count}`,
        type: 'SURFACE_FILL',
        isVisible: true,
        isSuppressed: false,
        boundaries,
        passingPoints: pointList,
      };
      addFeature(newFeat);
    }
    setPreviewMeshPayload(null);
    setSelectedSubShapes([]);
    closePropertyManager();
    await recomputeDocument();
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    setSelectedSubShapes([]);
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
            data-testid="surface-fill-confirm-btn"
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
        <div className="font-semibold text-cyan-300 text-xs truncate max-w-[180px]">
          {activePropertyManager?.title}
        </div>
      </div>

      <div className="p-3 space-y-3">
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
              <Waves className="w-3.5 h-3.5 text-cyan-400" />
              修補邊界 ({boundaries.length})
            </span>
            <button
              type="button"
              data-testid="surface-fill-add-edges-btn"
              onClick={handleCaptureSelectedEdges}
              className="px-2 py-0.5 rounded bg-cyan-600/30 hover:bg-cyan-600/50 text-cyan-200 border border-cyan-500/40 text-[11px]"
            >
              加入已選邊線
            </button>
          </div>

          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {boundaries.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請於 3D 視埠點選邊界邊線後按「加入已選邊線」，或於下方加入草圖曲線
              </div>
            ) : (
              boundaries.map((b, idx) => (
                <div
                  key={idx}
                  className="p-1.5 rounded bg-slate-900/90 border border-slate-700 space-y-1"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] text-cyan-300 truncate max-w-[130px]">
                      {'persistentId' in b.edgeRef
                        ? b.edgeRef.persistentId
                        : `${b.edgeRef.sketchId}:${b.edgeRef.entityId}`}
                    </span>
                    <div className="flex items-center gap-1">
                      <select
                        value={b.continuity}
                        onChange={(e) => {
                          const val = e.target.value as SurfaceBoundaryContinuity;
                          setBoundaries((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, continuity: val } : item))
                          );
                        }}
                        className="bg-slate-800 border border-slate-600 rounded px-1 py-0.5 text-[10px]"
                      >
                        <option value="C0">接觸 (C0)</option>
                        <option value="G1">相切 (G1)</option>
                        <option value="G2">曲率 (G2)</option>
                      </select>
                      <button
                        type="button"
                        onClick={() =>
                          setBoundaries((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="text-slate-400 hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {(b.continuity === 'G1' || b.continuity === 'G2') && (
                    <div className="flex items-center justify-between text-[10px] text-slate-400">
                      <span className="truncate max-w-[150px]">
                        鄰面: {b.supportFaceRef?.persistentId ?? '未指定'}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAssignSupportFace(idx)}
                        className="text-sky-400 hover:underline"
                      >
                        指定選取面
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          {availableSketchCurves.length > 0 && (
            <div className="flex items-center gap-1 pt-1 border-t border-slate-700/60">
              <select
                aria-label="加入草圖曲線邊界"
                data-testid="surface-fill-sketch-curve-select"
                value={sketchCurvePicker}
                onChange={(e) => setSketchCurvePicker(e.target.value)}
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[11px] text-slate-200 min-w-0"
              >
                <option value="">-- 加入草圖曲線邊界 --</option>
                {availableSketchCurves.map((item) => (
                  <option key={item.key} value={item.key}>
                    {item.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="加入草圖邊界"
                data-testid="surface-fill-add-sketch-curve-btn"
                disabled={!sketchCurvePicker}
                onClick={handleAddSketchCurveBoundary}
                className="p-1.5 rounded bg-cyan-600/80 hover:bg-cyan-500 text-white disabled:opacity-40 shrink-0"
                title="加入所選草圖曲線為填充邊界"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Crosshair className="w-3.5 h-3.5 text-amber-400" />
            內部通過點約束 ({passingPoints.length})
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(['x', 'y', 'z'] as const).map((axis) => (
              <input
                key={axis}
                type="number"
                step="any"
                aria-label={`通過點${axis.toUpperCase()}`}
                data-testid={`surface-fill-pt-${axis}`}
                value={ptInput[axis]}
                onChange={(e) => setPtInput((p) => ({ ...p, [axis]: e.target.value }))}
                placeholder={axis.toUpperCase()}
                className="bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-slate-100 font-mono text-[11px]"
              />
            ))}
          </div>
          <button
            type="button"
            data-testid="surface-fill-add-pt-btn"
            onClick={handleAddPassingPoint}
            className="w-full flex items-center justify-center gap-1 py-1 rounded bg-slate-700 hover:bg-slate-600 text-slate-200 text-[11px]"
          >
            <Plus className="w-3.5 h-3.5" /> 加入通過點
          </button>
          {passingPoints.map((pt, idx) => (
            <div
              key={idx}
              className="flex items-center justify-between px-2 py-0.5 rounded bg-slate-900 text-[11px] font-mono text-amber-300"
            >
              <span>
                ({pt.x}, {pt.y}, {pt.z})
              </span>
              <button
                type="button"
                onClick={() => setPassingPoints((prev) => prev.filter((_, i) => i !== idx))}
                className="text-slate-400 hover:text-rose-400"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
