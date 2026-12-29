import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X, ArrowUpDown, Sliders, Layers } from 'lucide-react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import {
  SurfaceExtrudeFeature,
  SurfaceRevolveFeature,
  SketchFeature,
  DatumLineFeature,
} from '../../../types/features';
import { parseMathExpression } from '../../../utils/mathExpressionParser';
import { useFeaturePreviewSession } from '../useFeaturePreviewSession';

export const SurfaceExtrudeRevolvePropertyManager: React.FC = () => {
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

  const isRevolve = activePropertyManager?.featureType === 'SURFACE_REVOLVE';
  const editingFeatureId = activePropertyManager?.editingFeatureId;

  const activeBody = useMemo(() => {
    if (!document) return undefined;
    return document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
  }, [document]);

  const availableSketches = useMemo(() => {
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is SketchFeature => f.type === 'SKETCH');
  }, [activeBody]);

  const availableDatumLines = useMemo(() => {
    if (!activeBody) return [];
    return activeBody.features.filter((f): f is DatumLineFeature => f.type === 'DATUM_LINE');
  }, [activeBody]);

  const defaultSketchId = useMemo(() => {
    const selectedSketch = availableSketches.find(
      (s) => selectedIds.includes(s.id) || s.id === activeFeatureId
    );
    if (selectedSketch) return selectedSketch.id;
    return availableSketches.length > 0 ? availableSketches[availableSketches.length - 1].id : '';
  }, [availableSketches, selectedIds, activeFeatureId]);

  const [selectedSketchId, setSelectedSketchId] = useState<string>(defaultSketchId);
  const [depthExpr, setDepthExpr] = useState<string>('20');
  const [depth2Expr, setDepth2Expr] = useState<string>('0');
  const [isSymmetric, setIsSymmetric] = useState<boolean>(false);
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [axisRef, setAxisRef] = useState<string>('axis-y');
  const [angleExpr, setAngleExpr] = useState<string>('360');

  useEffect(() => {
    if (!editingFeatureId || !activeBody) return;
    const feat = activeBody.features.find((f) => f.id === editingFeatureId);
    if (!feat) return;
    if (feat.type === 'SURFACE_EXTRUDE') {
      const se = feat as SurfaceExtrudeFeature;
      setSelectedSketchId(se.sketchId);
      setDepthExpr(String(se.depth));
      setDepth2Expr(String(se.depth2 ?? 0));
      setIsSymmetric(Boolean(se.isSymmetric));
      setIsReversed(Boolean(se.isReversed));
    } else if (feat.type === 'SURFACE_REVOLVE') {
      const sr = feat as SurfaceRevolveFeature;
      setSelectedSketchId(sr.sketchId);
      setAxisRef(sr.axisRef || 'axis-y');
      setAngleExpr(String(sr.angle));
      setIsReversed(Boolean(sr.isReversed));
    }
  }, [editingFeatureId, activeBody]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const evaluatedDepth = useMemo(() => {
    const res = parseMathExpression(depthExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 20;
  }, [depthExpr, variableMap]);

  const evaluatedDepth2 = useMemo(() => {
    const res = parseMathExpression(depth2Expr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 0;
  }, [depth2Expr, variableMap]);

  const evaluatedAngle = useMemo(() => {
    const res = parseMathExpression(angleExpr, 'deg', variableMap);
    return res.success && res.value > 0 ? Math.min(360, res.value) : 360;
  }, [angleExpr, variableMap]);

  const previewSession = useFeaturePreviewSession();

  useEffect(() => {
    if (!document || !selectedSketchId) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      return;
    }
    const previewFeat: SurfaceExtrudeFeature | SurfaceRevolveFeature = isRevolve
      ? {
          id: editingFeatureId ?? 'preview-surf-rev',
          name: 'Surface Revolve Preview',
          type: 'SURFACE_REVOLVE',
          isVisible: true,
          isSuppressed: false,
          sketchId: selectedSketchId,
          axisRef,
          angle: evaluatedAngle,
          isReversed,
        }
      : {
          id: editingFeatureId ?? 'preview-surf-ext',
          name: 'Surface Extrude Preview',
          type: 'SURFACE_EXTRUDE',
          isVisible: true,
          isSuppressed: false,
          sketchId: selectedSketchId,
          depth: evaluatedDepth,
          depth2: evaluatedDepth2 > 0 ? evaluatedDepth2 : undefined,
          isSymmetric,
          isReversed,
        };

    return previewSession.schedule(
      document,
      () => previewFeat,
      {
        debounceMs: 100,
        onResult: (payload) => {
          setPreviewMeshPayload(payload);
        },
        onError: () => {
          setPreviewMeshPayload(null);
        },
      }
    );
  }, [
    document,
    selectedSketchId,
    isRevolve,
    editingFeatureId,
    evaluatedDepth,
    evaluatedDepth2,
    isSymmetric,
    isReversed,
    axisRef,
    evaluatedAngle,
    previewSession,
    setPreviewMeshPayload,
  ]);

  const handleConfirm = async () => {
    if (!selectedSketchId) {
      setStatusMessage('請先選擇草圖輪廓');
      return;
    }
    if (editingFeatureId) {
      if (isRevolve) {
        updateFeature(editingFeatureId, {
          sketchId: selectedSketchId,
          axisRef,
          angle: evaluatedAngle,
          isReversed,
        } as Partial<SurfaceRevolveFeature>);
      } else {
        updateFeature(editingFeatureId, {
          sketchId: selectedSketchId,
          depth: evaluatedDepth,
          depth2: evaluatedDepth2 > 0 ? evaluatedDepth2 : undefined,
          isSymmetric,
          isReversed,
        } as Partial<SurfaceExtrudeFeature>);
      }
    } else {
      const count =
        (activeBody?.features.filter((f) =>
          isRevolve ? f.type === 'SURFACE_REVOLVE' : f.type === 'SURFACE_EXTRUDE'
        ).length ?? 0) + 1;
      const newFeat: SurfaceExtrudeFeature | SurfaceRevolveFeature = isRevolve
        ? {
            id: `surf-rev-${Date.now()}`,
            name: `旋轉曲面${count}`,
            type: 'SURFACE_REVOLVE',
            isVisible: true,
            isSuppressed: false,
            sketchId: selectedSketchId,
            axisRef,
            angle: evaluatedAngle,
            isReversed,
          }
        : {
            id: `surf-ext-${Date.now()}`,
            name: `拉伸曲面${count}`,
            type: 'SURFACE_EXTRUDE',
            isVisible: true,
            isSuppressed: false,
            sketchId: selectedSketchId,
            depth: evaluatedDepth,
            depth2: evaluatedDepth2 > 0 ? evaluatedDepth2 : undefined,
            isSymmetric,
            isReversed,
          };
      addFeature(newFeat);
      consumeSketchFeature(selectedSketchId);
    }
    previewSession.beginCommit();
    closePropertyManager();
    await recomputeDocument();
  };

  const handleCancel = () => {
    previewSession.cancel({ clearMesh: true, cancelWorker: true });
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
        <div className="font-semibold text-sky-300 text-xs truncate max-w-[180px]">
          {activePropertyManager?.title}
        </div>
      </div>

      <div className="p-3 space-y-3">
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-sky-400" />
            輪廓草圖 (開放或封閉曲線)
          </div>
          <select
            value={selectedSketchId}
            onChange={(e) => setSelectedSketchId(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
          >
            <option value="">-- 請選擇草圖 --</option>
            {availableSketches.map((sk) => (
              <option key={sk.id} value={sk.id}>
                {sk.name}
              </option>
            ))}
          </select>
        </div>

        {!isRevolve ? (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span className="flex items-center gap-1.5">
                <Sliders className="w-3.5 h-3.5 text-sky-400" />
                拉伸參數
              </span>
              <button
                type="button"
                onClick={() => setIsReversed(!isReversed)}
                className={`p-1 rounded ${
                  isReversed ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-white'
                }`}
                title="反轉方向"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">深度 1 (mm)</label>
              <input
                type="text"
                value={depthExpr}
                onChange={(e) => setDepthExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
            <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={isSymmetric}
                onChange={(e) => setIsSymmetric(e.target.checked)}
                className="rounded border-slate-600"
              />
              兩側對稱拉伸 (Mid Plane)
            </label>
            {!isSymmetric && (
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">深度 2 (mm，選填)</label>
                <input
                  type="text"
                  value={depth2Expr}
                  onChange={(e) => setDepth2Expr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
                />
              </div>
            )}
          </div>
        ) : (
          <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
              <span>旋轉軸與角度</span>
              <button
                type="button"
                onClick={() => setIsReversed(!isReversed)}
                className={`p-1 rounded ${
                  isReversed ? 'bg-sky-500/20 text-sky-300' : 'text-slate-400 hover:text-white'
                }`}
                title="反轉方向"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
              </button>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">旋轉軸 (Axis)</label>
              <select
                value={axisRef}
                onChange={(e) => setAxisRef(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs"
              >
                <option value="axis-x">X 軸 (World X)</option>
                <option value="axis-y">Y 軸 (World Y)</option>
                <option value="axis-z">Z 軸 (World Z)</option>
                <option value="u-axis">草圖水平軸 (U-Axis)</option>
                <option value="v-axis">草圖垂直軸 (V-Axis)</option>
                {availableDatumLines.map((dl) => (
                  <option key={dl.id} value={dl.id}>
                    {dl.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">旋轉角度 (deg)</label>
              <input
                type="text"
                value={angleExpr}
                onChange={(e) => setAngleExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
