/**
 * SolidWorks 風格 3D 曲面包覆與浮雕／凹雕／蝕刻屬性面板 (EmbossWrapPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/EmbossWrapPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列，支援確認角落與 Enter/Esc 聯動
 * 2. 三大包覆方式：浮雕 (EMBOSS) / 凹雕 (DEBOSS) / 蝕刻分面 (SCRIBE)
 * 3. 雙演算法模式：解析等弧長展開 (ANALYTICAL_SPLINE) vs 法向投影 (SIMPLE_PROJECTION)
 * 4. 支援來源 2D 草圖選取、目標曲面多選插槽、深度算式輸入、U/V 偏移與平面旋轉微調
 * 5. 即時 Worker 琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Check,
  X,
  Stamp,
  Layers,
  Sliders,
  ArrowUpDown,
  RotateCw,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  EmbossWrapFeature,
  FeatureNode,
  SketchFeature,
  WrapMethod,
  WrapType,
  isSolidFeature,
  isSurfaceFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { TransferableMeshPayload } from '../../types/worker-rpc';
import { parseMathExpression } from '../../utils/mathExpressionParser';
import { workerPool } from '../../workers/workerPool';

export const EmbossWrapPropertyManager: React.FC = () => {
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
    addFeature,
    updateFeature,
    consumeSketchFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;

  const activeBody = useMemo(() => {
    if (!document) return undefined;
    return document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
  }, [document]);

  const upstreamFeatures = useMemo<FeatureNode[]>(() => {
    if (!activeBody || !document) return [];
    const rIdx = document.rollbackIndex;
    const effective =
      rIdx >= 0 && rIdx < activeBody.features.length
        ? activeBody.features.slice(0, rIdx + 1)
        : activeBody.features;
    const limitIdx = editingFeatureId
      ? effective.findIndex((f) => f.id === editingFeatureId)
      : effective.length;
    const sliced = limitIdx >= 0 ? effective.slice(0, limitIdx) : effective;
    return sliced.filter((f) => !f.isSuppressed);
  }, [activeBody, document, editingFeatureId]);

  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !activeBody) return undefined;
    return activeBody.features.find(
      (f): f is EmbossWrapFeature =>
        f.id === editingFeatureId && f.type === 'EMBOSS_WRAP'
    );
  }, [editingFeatureId, activeBody]);

  const availableSketches = useMemo(
    () => upstreamFeatures.filter((f): f is SketchFeature => f.type === 'SKETCH'),
    [upstreamFeatures]
  );

  const availableTargetBodies = useMemo(
    () => upstreamFeatures.filter((f) => isSolidFeature(f) || isSurfaceFeature(f)),
    [upstreamFeatures]
  );

  const defaultSketchId = useMemo(() => {
    const sel = availableSketches.find(
      (s) => selectedIds.includes(s.id) || s.id === activeFeatureId
    );
    if (sel) return sel.id;
    return availableSketches.length > 0
      ? availableSketches[availableSketches.length - 1].id
      : '';
  }, [availableSketches, selectedIds, activeFeatureId]);

  const [sourceSketchId, setSourceSketchId] = useState<string>(defaultSketchId);
  const [targetSolidFeatureId, setTargetSolidFeatureId] = useState<string>('');
  const [targetFaces, setTargetFaces] = useState<TopoSubShapeRef[]>([]);
  const initialWrapMethod: WrapMethod =
    editingFeature?.wrapMethod ??
    (activePropertyManager?.data?.wrapMethod === 'SCRIBE' ||
    activePropertyManager?.data?.wrapMethod === 'DEBOSS'
      ? activePropertyManager.data.wrapMethod
      : 'EMBOSS');
  const [wrapMethod, setWrapMethod] = useState<WrapMethod>(initialWrapMethod);
  const [wrapType, setWrapType] = useState<WrapType>('ANALYTICAL_SPLINE');
  const [depthExpr, setDepthExpr] = useState<string>('2');
  const [offsetXExpr, setOffsetXExpr] = useState<string>('0');
  const [offsetYExpr, setOffsetYExpr] = useState<string>('0');
  const [rotationExpr, setRotationExpr] = useState<string>('0');
  const [scaleUExpr, setScaleUExpr] = useState<string>('1');
  const [isReversed, setIsReversed] = useState<boolean>(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    if (editingFeature) {
      setSourceSketchId(editingFeature.sourceSketchId);
      setTargetSolidFeatureId(editingFeature.targetSolidFeatureId ?? '');
      setTargetFaces([...(editingFeature.targetFaces ?? [])]);
      setWrapMethod(editingFeature.wrapMethod);
      setWrapType(editingFeature.wrapType);
      setDepthExpr(String(editingFeature.depth ?? 2));
      setOffsetXExpr(String(editingFeature.originOffsetX ?? 0));
      setOffsetYExpr(String(editingFeature.originOffsetY ?? 0));
      setRotationExpr(String(editingFeature.rotationDeg ?? 0));
      setScaleUExpr(String(editingFeature.scaleU ?? 1));
      setIsReversed(Boolean(editingFeature.isReversed));
    } else if (
      activePropertyManager?.data?.wrapMethod === 'SCRIBE' ||
      activePropertyManager?.data?.wrapMethod === 'DEBOSS' ||
      activePropertyManager?.data?.wrapMethod === 'EMBOSS'
    ) {
      setWrapMethod(activePropertyManager.data.wrapMethod);
    }
  }, [editingFeature, activePropertyManager?.data?.wrapMethod]);

  // 確保選取模式設定為 FACE 並於卸載時清空預覽
  useEffect(() => {
    const prevMode = useCadStore.getState().selectionMode;
    setSelectionMode('FACE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevMode);
      }
      setPreviewMeshPayload(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload]);

  // 同步 3D 視埠點選的曲面 (FACE) 至目標曲面插槽
  useEffect(() => {
    const pickedFaces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    if (pickedFaces.length > 0) {
      setTargetFaces(pickedFaces);
      if (!targetSolidFeatureId && pickedFaces[0]?.sourceFeatureId) {
        setTargetSolidFeatureId(pickedFaces[0].sourceFeatureId);
      }
    }
  }, [selectedSubShapes, targetSolidFeatureId]);

  const variableMap = useMemo(() => {
    const map: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        map[k] = v.value;
      }
    }
    return map;
  }, [document?.variables]);

  const parsedDepth = useMemo(() => {
    if (wrapMethod === 'SCRIBE') return 0;
    const res = parseMathExpression(depthExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 2.0;
  }, [wrapMethod, depthExpr, variableMap]);

  const parsedOffsetX = useMemo(() => {
    const res = parseMathExpression(offsetXExpr, 'mm', variableMap);
    return res.success ? res.value : 0;
  }, [offsetXExpr, variableMap]);

  const parsedOffsetY = useMemo(() => {
    const res = parseMathExpression(offsetYExpr, 'mm', variableMap);
    return res.success ? res.value : 0;
  }, [offsetYExpr, variableMap]);

  const parsedRotation = useMemo(() => {
    const res = parseMathExpression(rotationExpr, 'deg', variableMap);
    return res.success ? res.value : 0;
  }, [rotationExpr, variableMap]);

  const parsedScaleU = useMemo(() => {
    const res = parseMathExpression(scaleUExpr, 'mm', variableMap);
    return res.success && res.value > 0 ? res.value : 1.0;
  }, [scaleUExpr, variableMap]);

  const previewTokenRef = useRef(0);

  // 即時產生黃色半透明浮雕／蝕刻預覽
  useEffect(() => {
    if (!document || !sourceSketchId || targetFaces.length === 0) {
      setPreviewMeshPayload(null);
      setPreviewError(null);
      return;
    }

    const token = ++previewTokenRef.current;
    const draftFeature: EmbossWrapFeature = {
      id: editingFeatureId ?? `emboss-preview-${Date.now()}`,
      name: editingFeature ? editingFeature.name : '包覆預覽',
      type: 'EMBOSS_WRAP',
      isVisible: true,
      isSuppressed: false,
      sourceSketchId,
      targetSolidFeatureId: targetSolidFeatureId || undefined,
      targetFaces,
      wrapType,
      wrapMethod,
      depth: parsedDepth,
      isReversed,
      originOffsetX: parsedOffsetX,
      originOffsetY: parsedOffsetY,
      rotationDeg: parsedRotation,
      scaleU: parsedScaleU !== 1.0 ? parsedScaleU : undefined,
    };

    const timer = setTimeout(() => {
      workerPool
        .getCADWorker()
        .generateFeaturePreview(document, draftFeature)
        .then((payload: TransferableMeshPayload | null) => {
          if (previewTokenRef.current !== token) return;
          setPreviewMeshPayload(payload);
          setPreviewError(null);
        })
        .catch((err: unknown) => {
          if (previewTokenRef.current !== token) return;
          const msg = err instanceof Error ? err.message : String(err);
          setPreviewError(msg);
          setPreviewMeshPayload(null);
        });
    }, 90);

    return () => {
      clearTimeout(timer);
    };
  }, [
    document,
    sourceSketchId,
    targetSolidFeatureId,
    targetFaces,
    wrapType,
    wrapMethod,
    parsedDepth,
    isReversed,
    parsedOffsetX,
    parsedOffsetY,
    parsedRotation,
    parsedScaleU,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
  ]);

  const handleConfirm = async () => {
    if (!document) return;
    if (!sourceSketchId) {
      setStatusMessage('請先選取來源 2D 草圖輪廓（含幾何或向量文字）');
      return;
    }
    if (targetFaces.length === 0) {
      setStatusMessage('請至少在視埠點選 1 個圓柱、圓錐或自由曲面 (FACE) 作為包覆目標面');
      return;
    }
    if (wrapMethod !== 'SCRIBE' && parsedDepth <= 1e-4) {
      setStatusMessage('浮雕或凹雕深度必須大於 0 mm');
      return;
    }

    setPreviewMeshPayload(null);

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        sourceSketchId,
        targetSolidFeatureId: targetSolidFeatureId || undefined,
        targetFaces,
        wrapType,
        wrapMethod,
        depth: parsedDepth,
        isReversed,
        originOffsetX: parsedOffsetX,
        originOffsetY: parsedOffsetY,
        rotationDeg: parsedRotation,
        scaleU: parsedScaleU !== 1.0 ? parsedScaleU : undefined,
      } as Partial<EmbossWrapFeature>);
      consumeSketchFeature(sourceSketchId);
      closePropertyManager();
      await recomputeDocument();
      setStatusMessage(`已更新曲面包覆特徵「${editingFeature.name}」`);
      return;
    }

    const wrapCount =
      (activeBody?.features.filter((f) => f.type === 'EMBOSS_WRAP').length ?? 0) + 1;
    const methodTitle =
      wrapMethod === 'EMBOSS'
        ? '浮雕包覆'
        : wrapMethod === 'DEBOSS'
        ? '凹雕包覆'
        : '蝕刻分面';

    const newWrap: EmbossWrapFeature = {
      id: `emboss-wrap-${Date.now()}`,
      name: `${methodTitle}${wrapCount}`,
      type: 'EMBOSS_WRAP',
      isVisible: true,
      isSuppressed: false,
      sourceSketchId,
      targetSolidFeatureId: targetSolidFeatureId || undefined,
      targetFaces,
      wrapType,
      wrapMethod,
      depth: parsedDepth,
      isReversed,
      originOffsetX: parsedOffsetX,
      originOffsetY: parsedOffsetY,
      rotationDeg: parsedRotation,
      scaleU: parsedScaleU !== 1.0 ? parsedScaleU : undefined,
    };

    addFeature(newWrap);
    consumeSketchFeature(sourceSketchId);
    closePropertyManager();

    try {
      await recomputeDocument();
      setStatusMessage(`已套用「${newWrap.name}」(${wrapType})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`曲面包覆運算失敗: ${msg}`);
    }
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    closePropertyManager();
  };

  const confirmRef = useRef<() => Promise<void>>(handleConfirm);
  const cancelRef = useRef<() => void>(handleCancel);
  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => {
        void confirmRef.current();
      },
      onCancel: () => cancelRef.current(),
    });
    return () => {
      registerPropertyManagerCallbacks({});
    };
  }, [registerPropertyManagerCallbacks]);

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 確認控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750 shrink-0">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            data-testid="pm-confirm"
            onClick={() => void handleConfirm()}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="確認套用 (Enter / ✓)"
            aria-label="確認套用"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            data-testid="pm-cancel"
            onClick={handleCancel}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="放棄取消 (Esc / ✗)"
            aria-label="放棄取消"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 font-semibold text-amber-300 text-xs truncate">
          <Stamp className="w-4 h-4 shrink-0" />
          <span>{editingFeature ? `編輯 ${editingFeature.name}` : '曲面包覆 (Wrap)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-3">
        {/* 包覆類型 (Emboss / Deboss / Scribe) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300">
            包覆成形模式 (Wrap Method)
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { id: 'EMBOSS', label: '浮雕 Emboss' },
                { id: 'DEBOSS', label: '凹雕 Deboss' },
                { id: 'SCRIBE', label: '蝕刻 Scribe' },
              ] as Array<{ id: WrapMethod; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                data-testid={`wrap-method-${opt.id}`}
                onClick={() => setWrapMethod(opt.id)}
                className={`px-1.5 py-1.5 rounded text-[11px] font-medium border transition-colors ${
                  wrapMethod === opt.id
                    ? 'bg-amber-500/25 border-amber-400 text-amber-200'
                    : 'bg-slate-900/80 border-slate-700 text-slate-400 hover:text-slate-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* 包覆方法 (Analytical vs Simple Projection) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300">
            貼合演算法 (Wrap Type)
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              data-testid="wrap-type-ANALYTICAL_SPLINE"
              onClick={() => setWrapType('ANALYTICAL_SPLINE')}
              className={`px-2 py-1.5 rounded text-[11px] font-medium border transition-colors ${
                wrapType === 'ANALYTICAL_SPLINE'
                  ? 'bg-blue-500/25 border-blue-400 text-blue-200'
                  : 'bg-slate-900/80 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
              title="維持真實表面展開弧長（圓柱/圓錐/自由曲面無弦長壓縮畸變）"
            >
              等弧長包覆 (Analytical)
            </button>
            <button
              type="button"
              data-testid="wrap-type-SIMPLE_PROJECTION"
              onClick={() => setWrapType('SIMPLE_PROJECTION')}
              className={`px-2 py-1.5 rounded text-[11px] font-medium border transition-colors ${
                wrapType === 'SIMPLE_PROJECTION'
                  ? 'bg-blue-500/25 border-blue-400 text-blue-200'
                  : 'bg-slate-900/80 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
              title="沿貼合中心法向正交投影至曲面"
            >
              法向投影 (Projection)
            </button>
          </div>
        </div>

        {/* 來源草圖與目標曲面參照 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-blue-400" />
            來源草圖與包覆曲面 (Parameters)
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1">
              來源 2D 草圖 (Source Sketch)
            </label>
            <select
              data-testid="wrap-source-sketch-select"
              value={sourceSketchId}
              onChange={(e) => setSourceSketchId(e.target.value)}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5 text-slate-200 text-xs focus:outline-none focus:border-blue-500"
            >
              <option value="">-- 請選擇來源草圖 --</option>
              {availableSketches.map((sk) => (
                <option key={sk.id} value={sk.id}>
                  {sk.name}
                </option>
              ))}
            </select>
          </div>

          {availableTargetBodies.length > 0 && (
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                目標本體 (選填，預設為當前實體)
              </label>
              <select
                value={targetSolidFeatureId}
                onChange={(e) => setTargetSolidFeatureId(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-300 text-xs focus:outline-none focus:border-blue-500"
              >
                <option value="">自動追蹤作用中實體 / 選取面來源</option>
                {availableTargetBodies.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
              <span>目標曲面 ({targetFaces.length} 已選取)</span>
              {targetFaces.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTargetFaces([])}
                  className="text-[10px] text-rose-400 hover:text-rose-300"
                >
                  清空
                </button>
              )}
            </div>
            <div className="min-h-[42px] max-h-24 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
              {targetFaces.length === 0 ? (
                <div className="text-[11px] text-slate-500 italic p-0.5">
                  請在 3D 視埠點選圓柱面、圓錐面或自由曲面 (FACE)...
                </div>
              ) : (
                targetFaces.map((f, idx) => (
                  <div
                    key={`${f.persistentId}-${idx}`}
                    className="flex items-center justify-between text-[11px] px-2 py-0.5 rounded bg-cyan-950/60 border border-cyan-500/40 text-cyan-200"
                  >
                    <span className="truncate">
                      曲面 #{f.localIndex} ({f.fingerprint?.surfaceType ?? 'FACE'})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setTargetFaces((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-slate-400 hover:text-rose-300 ml-1 shrink-0"
                      title="移除此面"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* 深度與 UV 貼合微調 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-amber-400" />
              高度與對位微調 (Depth & UV Offset)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed((r) => !r)}
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border transition-colors ${
                isReversed
                  ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
              title="反轉展開 U 軸鏡向/方向"
            >
              <ArrowUpDown className="w-3 h-3" />
              <span>反轉 U 向</span>
            </button>
          </div>

          {wrapMethod !== 'SCRIBE' && (
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                {wrapMethod === 'EMBOSS' ? '浮雕凸起高度 (mm)' : '凹雕蝕刻深度 (mm)'}
              </label>
              <div className="flex items-center space-x-1.5">
                <input
                  type="text"
                  data-testid="wrap-depth-input"
                  value={depthExpr}
                  onChange={(e) => setDepthExpr(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
                />
                <span className="text-slate-400 text-[11px] shrink-0">mm</span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">U 向平移 (mm)</label>
              <input
                type="text"
                value={offsetXExpr}
                onChange={(e) => setOffsetXExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">V 向平移 (mm)</label>
              <input
                type="text"
                value={offsetYExpr}
                onChange={(e) => setOffsetYExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="flex items-center gap-1 text-[10px] text-slate-400 mb-0.5">
                <RotateCw className="w-3 h-3" />
                <span>平面旋轉 (deg)</span>
              </label>
              <input
                type="text"
                value={rotationExpr}
                onChange={(e) => setRotationExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-400 mb-0.5">U 向縮放倍率</label>
              <input
                type="text"
                value={scaleUExpr}
                onChange={(e) => setScaleUExpr(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
              />
            </div>
          </div>
        </div>

        {previewError && (
          <div className="flex items-start gap-1.5 p-2 rounded bg-rose-950/60 border border-rose-500/40 text-rose-200 text-[11px]">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{previewError}</span>
          </div>
        )}
      </div>
    </div>
  );
};
