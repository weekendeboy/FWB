/**
 * SolidWorks 風格多導引放樣曲面屬性面板 (SurfaceLoftPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/surface/SurfaceLoftPropertyManager.tsx
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Blend,
  Layers,
  Sliders,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  AlertCircle,
} from 'lucide-react';
import { useUIStore } from '../../../store/useUIStore';
import { useCadStore } from '../../../store/useCadStore';
import type {
  DatumPointFeature,
  FeatureNode,
  HelixCurveFeature,
  LoftEndConstraint,
  LoftGuideCurveRef,
  SketchFeature,
  SurfaceLoftFeature,
  SurfaceLoftSectionRef,
} from '../../../types/features';
import type { SelectionMode } from '../../../types/viewport';
import { workerPool } from '../../../workers/workerPool';
import { PropertyManagerHeader } from '../components/PropertyManagerHeader';
import {
  LoftGuideAndConstraintSection,
  clampLoftTangencyWeight,
} from '../components/LoftGuideAndConstraintSection';

export const SurfaceLoftPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedSubShapes,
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
      (f): f is SurfaceLoftFeature =>
        f.id === editingFeatureId && f.type === 'SURFACE_LOFT'
    );
  }, [editingFeatureId, activeBody]);

  const availableSketches = useMemo(
    () => upstreamFeatures.filter((f): f is SketchFeature => f.type === 'SKETCH'),
    [upstreamFeatures]
  );

  const availableDatumPoints = useMemo(
    () => upstreamFeatures.filter((f): f is DatumPointFeature => f.type === 'DATUM_POINT'),
    [upstreamFeatures]
  );

  const availableHelices = useMemo(
    () => upstreamFeatures.filter((f): f is HelixCurveFeature => f.type === 'HELIX'),
    [upstreamFeatures]
  );

  const [sections, setSections] = useState<SurfaceLoftSectionRef[]>(() => {
    if (editingFeature?.sections?.length) {
      return editingFeature.sections.map((s) => ({
        ...s,
        edgeRefs: s.edgeRefs ? [...s.edgeRefs] : undefined,
      }));
    }
    if (availableSketches.length >= 2) {
      return [
        { refType: 'SKETCH', refId: availableSketches[availableSketches.length - 2].id },
        { refType: 'SKETCH', refId: availableSketches[availableSketches.length - 1].id },
      ];
    }
    return [];
  });
  const [sectionPicker, setSectionPicker] = useState<string>('');
  const [guideCurves, setGuideCurves] = useState<LoftGuideCurveRef[]>(() =>
    editingFeature?.guideCurves ? editingFeature.guideCurves.map((g) => ({ ...g })) : []
  );
  const [centerlineRef, setCenterlineRef] = useState<LoftGuideCurveRef | undefined>(
    () => editingFeature?.centerlineRef
  );
  const [startConstraint, setStartConstraint] = useState<LoftEndConstraint>(
    () => editingFeature?.startConstraint ?? { type: 'NONE', weight: 1.0 }
  );
  const [endConstraint, setEndConstraint] = useState<LoftEndConstraint>(
    () => editingFeature?.endConstraint ?? { type: 'NONE', weight: 1.0 }
  );
  const [isRuled, setIsRuled] = useState<boolean>(() => Boolean(editingFeature?.isRuled));
  const [isClosed, setIsClosed] = useState<boolean>(() => Boolean(editingFeature?.isClosed));
  const [seamlessClosed, setSeamlessClosed] = useState<boolean>(
    () => editingFeature?.seamlessClosed !== false
  );
  const [useSmoothing, setUseSmoothing] = useState<boolean>(() =>
    Boolean(editingFeature?.useSmoothing)
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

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
    if (!editingFeature) return;
    setSections(
      editingFeature.sections.map((s) => ({
        ...s,
        edgeRefs: s.edgeRefs ? [...s.edgeRefs] : undefined,
      }))
    );
    setGuideCurves(
      editingFeature.guideCurves ? editingFeature.guideCurves.map((g) => ({ ...g })) : []
    );
    setCenterlineRef(editingFeature.centerlineRef);
    setStartConstraint(editingFeature.startConstraint ?? { type: 'NONE', weight: 1.0 });
    setEndConstraint(editingFeature.endConstraint ?? { type: 'NONE', weight: 1.0 });
    setIsRuled(Boolean(editingFeature.isRuled));
    setIsClosed(Boolean(editingFeature.isClosed));
    setSeamlessClosed(editingFeature.seamlessClosed !== false);
    setUseSmoothing(Boolean(editingFeature.useSmoothing));
  }, [editingFeature]);

  const middleDatumPointError = useMemo(() => {
    for (let i = 1; i < sections.length - 1; i++) {
      if (sections[i].refType === 'DATUM_POINT') {
        return `基準點僅可置於放樣首段或末段截面`;
      }
    }
    return null;
  }, [sections]);

  const buildPayload = (name: string): SurfaceLoftFeature => ({
    id: editingFeature?.id ?? 'surf-loft-preview',
    name,
    type: 'SURFACE_LOFT',
    isVisible: editingFeature?.isVisible ?? true,
    isSuppressed: false,
    sections: sections.map((s) => ({
      ...s,
      edgeRefs: s.edgeRefs ? s.edgeRefs.map((e) => ({ ...e })) : undefined,
    })),
    guideCurves:
      guideCurves.length > 0 ? guideCurves.map((g) => ({ ...g })) : undefined,
    centerlineRef,
    startConstraint:
      startConstraint.type !== 'NONE'
        ? { ...startConstraint, weight: clampLoftTangencyWeight(startConstraint.weight) }
        : undefined,
    endConstraint:
      endConstraint.type !== 'NONE'
        ? { ...endConstraint, weight: clampLoftTangencyWeight(endConstraint.weight) }
        : undefined,
    isRuled,
    isClosed: isClosed && sections.length >= 3,
    seamlessClosed: isClosed && sections.length >= 3 ? seamlessClosed : undefined,
    useSmoothing,
  });

  useEffect(() => {
    if (!document || sections.length < 2 || middleDatumPointError) {
      setPreviewMeshPayload(null);
      if (middleDatumPointError) setErrorMessage(middleDatumPointError);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const candidate = buildPayload(editingFeature?.name ?? 'SurfaceLoftPreview');
        const preview = await workerPool
          .getCADWorker()
          .generateFeaturePreview(document, candidate);
        if (!cancelled) {
          setPreviewMeshPayload(preview);
          setErrorMessage(null);
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewMeshPayload(null);
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      }
    }, 150);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [
    document,
    editingFeature,
    sections,
    guideCurves,
    centerlineRef,
    startConstraint,
    endConstraint,
    isRuled,
    isClosed,
    seamlessClosed,
    useSmoothing,
    middleDatumPointError,
    setPreviewMeshPayload,
  ]);

  const handleAddSection = () => {
    if (!sectionPicker) return;
    if (sectionPicker === '__EDGES__') {
      const edges = selectedSubShapes.filter((s) => s.subType === 'EDGE');
      if (edges.length === 0) {
        setStatusMessage('請先在 3D 視埠點選邊線 (EDGE)');
        return;
      }
      setSections((prev) => [
        ...prev,
        { refType: 'EDGE_CHAIN', edgeRefs: edges.map((e) => ({ ...e })) },
      ]);
      setSectionPicker('');
      return;
    }
    const [kind, id] = sectionPicker.split(':');
    if (kind === 'SKETCH' || kind === 'DATUM_POINT') {
      setSections((prev) => [...prev, { refType: kind, refId: id }]);
    }
    setSectionPicker('');
  };

  const handleConfirm = async () => {
    if (!document || !activeBody) return;
    if (sections.length < 2) {
      setErrorMessage('放樣曲面至少需要 2 個有序截面');
      return;
    }
    if (middleDatumPointError) {
      setErrorMessage(middleDatumPointError);
      return;
    }

    const count =
      activeBody.features.filter((f) => f.type === 'SURFACE_LOFT').length + 1;
    const built = buildPayload(editingFeature?.name ?? `SurfaceLoft-${count}`);
    const { id: _ignored, ...rest } = built;

    if (editingFeature) {
      updateFeature(editingFeature.id, rest);
    } else {
      addFeature({ id: `surf-loft-${Date.now()}`, ...rest });
    }

    setPreviewMeshPayload(null);
    closePropertyManager();
    await recomputeDocument();
    setStatusMessage(
      editingFeature
        ? `已更新放樣曲面「${built.name}」`
        : `已建立放樣曲面「${built.name}」`
    );
  };

  const handleCancel = () => {
    setPreviewMeshPayload(null);
    closePropertyManager();
  };

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});
  confirmRef.current = handleConfirm;
  cancelRef.current = handleCancel;

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: () => confirmRef.current(),
      onCancel: () => cancelRef.current(),
    });
    return () => registerPropertyManagerCallbacks({});
  }, [registerPropertyManagerCallbacks]);

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      <PropertyManagerHeader
        title={activePropertyManager?.title || '放樣曲面 (Lofted Surface)'}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="surface-loft-pm-confirm"
        cancelTestId="surface-loft-pm-cancel"
        icon={<Blend className="w-4 h-4 text-sky-300" />}
      />

      <div className="p-3 space-y-3">
        {errorMessage && (
          <div className="p-2 rounded bg-rose-950/60 border border-rose-500/40 text-rose-300 text-[11px] flex items-start gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 1. 開放／封閉截面清單 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-sky-400" />
              <span>截面順序清單 (開放/封閉/基準點)</span>
            </span>
            <span className="text-[10px] text-sky-400">{sections.length} 個</span>
          </div>

          <div
            data-testid="surface-loft-sections-list"
            className="space-y-1 max-h-36 overflow-y-auto"
          >
            {sections.map((sec, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between px-2 py-1 rounded bg-slate-900 border border-slate-700 text-[10px]"
              >
                <span className="truncate text-sky-200">
                  #{idx + 1}{' '}
                  {sec.refType === 'SKETCH'
                    ? `[草圖] ${availableSketches.find((s) => s.id === sec.refId)?.name ?? sec.refId}`
                    : sec.refType === 'DATUM_POINT'
                    ? `[基準點] ${availableDatumPoints.find((d) => d.id === sec.refId)?.name ?? sec.refId}`
                    : `[邊線鏈] ${sec.edgeRefs?.length ?? 0} 條`}
                </span>
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() =>
                      setSections((prev) => {
                        const next = [...prev];
                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                        return next;
                      })
                    }
                    className="p-0.5 text-slate-400 hover:text-white disabled:opacity-30"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={idx === sections.length - 1}
                    onClick={() =>
                      setSections((prev) => {
                        const next = [...prev];
                        [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                        return next;
                      })
                    }
                    className="p-0.5 text-slate-400 hover:text-white disabled:opacity-30"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSections((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="p-0.5 text-slate-500 hover:text-rose-400"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-1">
            <select
              aria-label="加入曲面放樣截面"
              value={sectionPicker}
              onChange={(e) => setSectionPicker(e.target.value)}
              className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px]"
            >
              <option value="">-- 加入草圖 / 基準點 / 視埠邊線鏈 --</option>
              {availableSketches.map((sk) => (
                <option key={sk.id} value={`SKETCH:${sk.id}`}>
                  [草圖] {sk.name}
                </option>
              ))}
              {availableDatumPoints.map((dp) => (
                <option key={dp.id} value={`DATUM_POINT:${dp.id}`}>
                  [基準點] {dp.name}
                </option>
              ))}
              <option value="__EDGES__">[視埠已選邊線鏈]</option>
            </select>
            <button
              type="button"
              disabled={!sectionPicker}
              onClick={handleAddSection}
              className="p-1.5 rounded bg-sky-600/80 hover:bg-sky-500 text-white disabled:opacity-40"
              aria-label="加入曲面放樣截面"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* 2. 多導引線、中心脊線與首尾相切約束 */}
        <LoftGuideAndConstraintSection
          availableSketches={availableSketches}
          availableHelices={availableHelices}
          guideCurves={guideCurves}
          onGuideCurvesChange={setGuideCurves}
          centerlineRef={centerlineRef}
          onCenterlineChange={setCenterlineRef}
          startConstraint={startConstraint}
          onStartConstraintChange={setStartConstraint}
          endConstraint={endConstraint}
          onEndConstraintChange={setEndConstraint}
        />

        {/* 3. 平滑 / 直紋 / 閉環選項 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-amber-400" />
            <span>過渡與封閉選項</span>
          </div>
          <label className="flex items-center space-x-2 text-[11px] cursor-pointer">
            <input
              type="checkbox"
              checked={isRuled}
              onChange={(e) => setIsRuled(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-sky-500"
            />
            <span>直紋曲面 (Ruled)</span>
          </label>
          <label className="flex items-center space-x-2 text-[11px] cursor-pointer">
            <input
              type="checkbox"
              checked={useSmoothing}
              onChange={(e) => setUseSmoothing(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-sky-500"
            />
            <span>參數化平滑過渡 (Smoothing)</span>
          </label>
          <label className="flex items-center space-x-2 text-[11px] cursor-pointer">
            <input
              type="checkbox"
              checked={isClosed}
              disabled={sections.length < 3}
              onChange={(e) => setIsClosed(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-sky-500 disabled:opacity-40"
            />
            <span className={sections.length < 3 ? 'text-slate-500' : ''}>
              首尾閉環 (Closed{sections.length < 3 ? '，需 ≥ 3 截面' : ''})
            </span>
          </label>
          {isClosed && sections.length >= 3 && (
            <label className="flex items-center space-x-2 text-[11px] text-cyan-200 cursor-pointer pl-4">
              <input
                type="checkbox"
                data-testid="surface-loft-seamless-closed"
                checked={seamlessClosed}
                onChange={(e) => setSeamlessClosed(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-cyan-500"
              />
              <span>雙半環無縫閉環 (Seamless Closed)</span>
            </label>
          )}
        </div>
      </div>
    </div>
  );
};
