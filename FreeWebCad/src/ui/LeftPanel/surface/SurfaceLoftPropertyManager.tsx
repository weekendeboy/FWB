/**
 * SolidWorks 風格多導引放樣曲面屬性面板 (SurfaceLoftPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/surface/SurfaceLoftPropertyManager.tsx
 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Blend,
  Layers,
  Sliders,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Crosshair,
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
import type {
  FeatureValidationDiagnostic,
  TransferableMeshPayload,
} from '../../../types/worker-rpc';
import { workerPool } from '../../../workers/workerPool';
import { useFeaturePreviewSession } from '../useFeaturePreviewSession';
import { PropertyManagerHeader } from '../components/PropertyManagerHeader';
import {
  LoftGuideAndConstraintSection,
  clampLoftTangencyWeight,
} from '../components/LoftGuideAndConstraintSection';
import {
  extractLoftValidationDiagnostic,
  formatLoftDiagnosticFeedback,
  type LoftDiagnosticFeedback,
} from '../LoftPropertyManager';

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
    previewMeshPayload,
    featureErrors,
    select,
    setHoveredSubShape,
    setSelectionMode,
    addFeature,
    updateFeature,
    removeFeature,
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

  const featureNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of activeBody?.features ?? []) {
      map.set(f.id, f.name);
    }
    return map;
  }, [activeBody]);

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
  const [localErrorMessage, setLocalErrorMessage] = useState<string | null>(null);
  const [runtimeDiagnostic, setRuntimeDiagnostic] =
    useState<FeatureValidationDiagnostic | null>(null);

  const prevSelectionModeRef = useRef<SelectionMode>(useCadStore.getState().selectionMode);
  const pendingCommitFeatureIdRef = useRef<string | null>(null);

  useEffect(() => {
    prevSelectionModeRef.current = useCadStore.getState().selectionMode;
    setSelectionMode('EDGE');
    return () => {
      if (useUIStore.getState().activePropertyManager === null) {
        setSelectionMode(prevSelectionModeRef.current);
      }
      setPreviewMeshPayload(null);
      setHoveredSubShape(null);
    };
  }, [setSelectionMode, setPreviewMeshPayload, setHoveredSubShape]);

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
        return `基準點僅可置於放樣首段或末段截面（截面 #${i + 1}）`;
      }
    }
    return null;
  }, [sections]);

  const activeDiagnostic = useMemo<FeatureValidationDiagnostic | null>(() => {
    if (runtimeDiagnostic) return runtimeDiagnostic;
    const injectedDiag = extractLoftValidationDiagnostic(
      activePropertyManager?.data?.diagnostic,
      'SURFACE_LOFT',
      editingFeatureId,
      'COMMIT'
    );
    if (injectedDiag) return injectedDiag;

    const previewDiag = extractLoftValidationDiagnostic(
      previewMeshPayload?.previewDiagnostic,
      'SURFACE_LOFT',
      editingFeatureId,
      'PREVIEW'
    );
    if (previewDiag) return previewDiag;

    const trackedId = editingFeatureId ?? pendingCommitFeatureIdRef.current ?? undefined;
    if (trackedId && featureErrors[trackedId]) {
      return extractLoftValidationDiagnostic(
        featureErrors[trackedId],
        'SURFACE_LOFT',
        trackedId,
        'COMMIT'
      );
    }
    return null;
  }, [
    runtimeDiagnostic,
    activePropertyManager?.data?.diagnostic,
    previewMeshPayload?.previewDiagnostic,
    editingFeatureId,
    featureErrors,
  ]);

  const diagnosticFeedback = useMemo<LoftDiagnosticFeedback | null>(
    () =>
      formatLoftDiagnosticFeedback(activeDiagnostic, {
        sections,
        guideCurves,
        centerlineRef,
        resolveFeatureName: (id) => featureNameById.get(id),
      }),
    [activeDiagnostic, sections, guideCurves, centerlineRef, featureNameById]
  );

  const highlightOffendingTarget = useCallback(
    (fb: LoftDiagnosticFeedback | null) => {
      if (!fb || fb.checkStatus === 'PASSED') return;
      if (fb.offendingEdgeRef) {
        setHoveredSubShape(fb.offendingEdgeRef);
      }
      if (fb.offendingFeatureId) {
        select(fb.offendingFeatureId);
      }
    },
    [select, setHoveredSubShape]
  );

  const highlightSectionRow = useCallback(
    (sec: SurfaceLoftSectionRef) => {
      if ((sec.refType === 'SKETCH' || sec.refType === 'DATUM_POINT') && sec.refId) {
        select(sec.refId);
      } else if (sec.edgeRefs?.[0]) {
        setHoveredSubShape(sec.edgeRefs[0]);
      }
    },
    [select, setHoveredSubShape]
  );

  const lastAutoHighlightKeyRef = useRef<string>('');
  useEffect(() => {
    if (!diagnosticFeedback || diagnosticFeedback.checkStatus === 'PASSED') {
      lastAutoHighlightKeyRef.current = '';
      return;
    }
    const key = [
      diagnosticFeedback.checkStatus,
      diagnosticFeedback.failureType ?? '',
      diagnosticFeedback.offendingFeatureId ?? '',
      diagnosticFeedback.offendingEdgeRef?.persistentId ?? '',
    ].join('|');
    if (!key || key === lastAutoHighlightKeyRef.current) return;
    lastAutoHighlightKeyRef.current = key;
    if (diagnosticFeedback.offendingEdgeRef || diagnosticFeedback.offendingFeatureId) {
      highlightOffendingTarget(diagnosticFeedback);
    }
  }, [diagnosticFeedback, highlightOffendingTarget]);

  const buildPayload = (id: string, name: string): SurfaceLoftFeature => ({
    id,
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

  const previewSession = useFeaturePreviewSession();

  useEffect(() => {
    if (!document || sections.length < 2 || middleDatumPointError) {
      previewSession.cancel({ clearMesh: true, cancelWorker: true });
      if (middleDatumPointError) {
        setLocalErrorMessage(middleDatumPointError);
        setRuntimeDiagnostic(
          extractLoftValidationDiagnostic(
            middleDatumPointError,
            'SURFACE_LOFT',
            editingFeatureId,
            'PREVIEW'
          )
        );
      } else {
        setLocalErrorMessage(null);
        setRuntimeDiagnostic(null);
      }
      return;
    }

    return previewSession.schedule(
      document,
      () =>
        buildPayload(
          editingFeature?.id ?? 'surf-loft-preview',
          editingFeature?.name ?? 'SurfaceLoftPreview'
        ),
      {
        debounceMs: 150,
        onResult: (preview: TransferableMeshPayload | null) => {
          if (preview) {
            setPreviewMeshPayload(preview);
            setLocalErrorMessage(null);
            const structuredDiag = extractLoftValidationDiagnostic(
              preview.previewDiagnostic,
              'SURFACE_LOFT',
              editingFeatureId,
              'PREVIEW'
            );
            setRuntimeDiagnostic(structuredDiag);
          } else {
            const msg = '無法產生曲面放樣預覽，請檢查截面順序與導引曲線是否穿刺接觸';
            setPreviewMeshPayload(null);
            setLocalErrorMessage(msg);
            setRuntimeDiagnostic(
              extractLoftValidationDiagnostic(msg, 'SURFACE_LOFT', editingFeatureId, 'PREVIEW')
            );
          }
        },
        onError: (err: unknown) => {
          const diag = extractLoftValidationDiagnostic(
            err,
            'SURFACE_LOFT',
            editingFeatureId,
            'PREVIEW'
          );
          setPreviewMeshPayload(null);
          setRuntimeDiagnostic(diag);
          setLocalErrorMessage(
            diag?.reason ?? (err instanceof Error ? err.message : String(err))
          );
        },
      }
    );
  }, [
    document,
    editingFeature,
    editingFeatureId,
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
    previewSession,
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
      const msg = '放樣曲面至少需要 2 個有序截面';
      setLocalErrorMessage(msg);
      setRuntimeDiagnostic(
        extractLoftValidationDiagnostic(msg, 'SURFACE_LOFT', editingFeatureId, 'COMMIT')
      );
      setStatusMessage(msg);
      return;
    }
    if (middleDatumPointError) {
      setLocalErrorMessage(middleDatumPointError);
      setRuntimeDiagnostic(
        extractLoftValidationDiagnostic(
          middleDatumPointError,
          'SURFACE_LOFT',
          editingFeatureId,
          'COMMIT'
        )
      );
      setStatusMessage(middleDatumPointError);
      return;
    }

    previewSession.beginCommit();

    let targetFeatureId: string;
    let targetFeatureName: string;

    if (editingFeature) {
      targetFeatureId = editingFeature.id;
      targetFeatureName = editingFeature.name;
      const built = buildPayload(targetFeatureId, targetFeatureName);
      const { id: _ignored, ...rest } = built;
      updateFeature(editingFeature.id, rest);
    } else if (pendingCommitFeatureIdRef.current) {
      targetFeatureId = pendingCommitFeatureIdRef.current;
      const existingPending = activeBody.features.find((f) => f.id === targetFeatureId);
      targetFeatureName = existingPending?.name ?? 'SurfaceLoft-1';
      const built = buildPayload(targetFeatureId, targetFeatureName);
      const { id: _ignored, ...rest } = built;
      updateFeature(targetFeatureId, rest);
    } else {
      const count =
        activeBody.features.filter((f) => f.type === 'SURFACE_LOFT').length + 1;
      targetFeatureId = `surf-loft-${Date.now()}`;
      targetFeatureName = `SurfaceLoft-${count}`;
      const built = buildPayload(targetFeatureId, targetFeatureName);
      pendingCommitFeatureIdRef.current = targetFeatureId;
      addFeature(built);
    }

    try {
      await recomputeDocument();
      const latestState = useCadStore.getState();
      let metaDiag: FeatureValidationDiagnostic | null = null;
      try {
        const cadWorker = workerPool.getCADWorker();
        if (typeof cadWorker.getLastRecomputeMetadata === 'function') {
          const meta = await cadWorker.getLastRecomputeMetadata();
          const candidate = meta?.featureDiagnostics?.[targetFeatureId];
          if (candidate && candidate.featureType === 'SURFACE_LOFT') {
            metaDiag = candidate;
          }
        }
      } catch {
        // 忽略測試環境未提供 metadata 查詢之情境
      }

      const featureErr = latestState.featureErrors[targetFeatureId];
      const featureStatus = latestState.featureStatuses[targetFeatureId];
      const commitDiag =
        metaDiag ??
        (featureErr
          ? extractLoftValidationDiagnostic(
              featureErr,
              'SURFACE_LOFT',
              targetFeatureId,
              'COMMIT'
            )
          : null);

      if (
        featureErr ||
        featureStatus === 'FAILED' ||
        (commitDiag && commitDiag.checkStatus !== 'PASSED')
      ) {
        const resolvedDiag: FeatureValidationDiagnostic =
          commitDiag ?? {
            featureId: targetFeatureId,
            featureType: 'SURFACE_LOFT',
            mode: 'COMMIT',
            checkStatus: 'FAILED',
            failureType: 'LOFT_GEOMETRY_FAILED',
            reason: featureErr ?? '放樣曲面提交驗證未通過，請檢視截面順序與導引設定',
          };
        setRuntimeDiagnostic(resolvedDiag);
        setLocalErrorMessage(resolvedDiag.reason ?? featureErr ?? null);
        const formatted = formatLoftDiagnosticFeedback(resolvedDiag, {
          sections,
          guideCurves,
          centerlineRef,
          resolveFeatureName: (id) => featureNameById.get(id),
        });
        setStatusMessage(formatted?.summary ?? resolvedDiag.reason ?? '放樣曲面驗證未通過');
        // 保留面板開啟與原有截面／導引欄位供使用者修正
        previewSession.endCommit();
        return;
      }

      pendingCommitFeatureIdRef.current = null;
      setRuntimeDiagnostic(null);
      setLocalErrorMessage(null);
      closePropertyManager();
      setStatusMessage(
        editingFeature
          ? `已更新放樣曲面「${targetFeatureName}」`
          : `已建立放樣曲面「${targetFeatureName}」`
      );
    } catch (err) {
      const diag = extractLoftValidationDiagnostic(
        err,
        'SURFACE_LOFT',
        targetFeatureId,
        'COMMIT'
      );
      setRuntimeDiagnostic(diag);
      setLocalErrorMessage(diag?.reason ?? (err instanceof Error ? err.message : String(err)));
      setStatusMessage(diag?.reason ?? '放樣曲面驗證失敗，已保留原欄位');
      previewSession.endCommit();
    }
  };

  const handleCancel = () => {
    if (pendingCommitFeatureIdRef.current && !editingFeature) {
      removeFeature(pendingCommitFeatureIdRef.current);
      pendingCommitFeatureIdRef.current = null;
      void recomputeDocument();
    }
    previewSession.cancel({ clearMesh: true, cancelWorker: true });
    setHoveredSubShape(null);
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

  const hasSectionIssue =
    diagnosticFeedback !== null &&
    diagnosticFeedback.checkStatus !== 'PASSED' &&
    (diagnosticFeedback.zeroBasedSectionIndex !== undefined ||
      diagnosticFeedback.isInnerLoopIssue);

  const hasGuideOrCenterlineIssue =
    diagnosticFeedback !== null &&
    diagnosticFeedback.checkStatus !== 'PASSED' &&
    (diagnosticFeedback.displayGuideNumber !== undefined ||
      diagnosticFeedback.isCenterlineIssue);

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
        {/* S5-5 / S5-6 三態幾何診斷回饋卡片 */}
        {diagnosticFeedback ? (
          <div
            data-testid="surface-loft-diagnostic-banner"
            data-check-status={diagnosticFeedback.checkStatus}
            className={`p-2.5 rounded border text-[11px] space-y-1.5 ${
              diagnosticFeedback.checkStatus === 'PASSED'
                ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200'
                : diagnosticFeedback.checkStatus === 'INCOMPLETE'
                ? 'bg-amber-950/60 border-amber-500/50 text-amber-200'
                : 'bg-rose-950/65 border-rose-500/50 text-rose-200'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-semibold">
                {diagnosticFeedback.checkStatus === 'PASSED' ? (
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-400" />
                ) : diagnosticFeedback.checkStatus === 'INCOMPLETE' ? (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                ) : (
                  <AlertCircle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
                )}
                <span>{diagnosticFeedback.title}</span>
              </div>
              <span
                data-testid={
                  diagnosticFeedback.checkStatus === 'INCOMPLETE'
                    ? 'surface-loft-incomplete-badge'
                    : 'surface-loft-status-badge'
                }
                className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-mono border ${
                  diagnosticFeedback.checkStatus === 'PASSED'
                    ? 'bg-emerald-900/60 border-emerald-400/50 text-emerald-200'
                    : diagnosticFeedback.checkStatus === 'INCOMPLETE'
                    ? 'bg-amber-900/70 border-amber-400/60 text-amber-100'
                    : 'bg-rose-900/70 border-rose-400/60 text-rose-100'
                }`}
              >
                {diagnosticFeedback.badgeLabel}
              </span>
            </div>

            <div className="leading-snug">{diagnosticFeedback.summary}</div>

            {diagnosticFeedback.detail &&
              diagnosticFeedback.detail !== diagnosticFeedback.summary && (
                <div className="text-[10px] opacity-85 leading-snug border-t border-current/20 pt-1">
                  原始診斷：{diagnosticFeedback.detail}
                </div>
              )}

            {diagnosticFeedback.checkStatus !== 'PASSED' && (
              <div className="flex items-center justify-between gap-2 pt-0.5 text-[10px] opacity-90">
                <span>已保留原截面與導引欄位，請修正後重新預覽或套用。</span>
                {(diagnosticFeedback.offendingFeatureId ||
                  diagnosticFeedback.offendingEdgeRef) && (
                  <button
                    type="button"
                    data-testid="surface-loft-diagnostic-highlight-btn"
                    onClick={() => highlightOffendingTarget(diagnosticFeedback)}
                    className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 border border-current/40"
                  >
                    <Crosshair className="w-3 h-3" />
                    定位高亮
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          localErrorMessage && (
            <div className="p-2 rounded bg-rose-950/60 border border-rose-500/40 text-rose-300 text-[11px] flex items-start gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
              <span>{localErrorMessage}</span>
            </div>
          )
        )}

        {/* 1. 開放／封閉截面清單 */}
        <div
          className={`rounded p-2.5 bg-slate-800/80 space-y-2 border transition-colors ${
            hasSectionIssue
              ? diagnosticFeedback?.checkStatus === 'INCOMPLETE'
                ? 'border-amber-400/80 ring-1 ring-amber-400/40'
                : 'border-rose-500/80 ring-1 ring-rose-500/40'
              : 'border-slate-750'
          }`}
        >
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
            {sections.map((sec, idx) => {
              const isOffendingRow =
                diagnosticFeedback !== null &&
                diagnosticFeedback.checkStatus !== 'PASSED' &&
                diagnosticFeedback.zeroBasedSectionIndex === idx;
              return (
                <div
                  key={idx}
                  data-offending={isOffendingRow ? 'true' : undefined}
                  onClick={() => highlightSectionRow(sec)}
                  className={`flex items-center justify-between px-2 py-1 rounded text-[10px] border cursor-pointer transition-colors ${
                    isOffendingRow
                      ? diagnosticFeedback.checkStatus === 'INCOMPLETE'
                        ? 'bg-amber-950/70 border-amber-400/80 text-amber-100'
                        : 'bg-rose-950/70 border-rose-500/80 text-rose-100'
                      : 'bg-slate-900 border-slate-700 hover:border-slate-500'
                  }`}
                >
                  <span className="truncate flex items-center gap-1.5">
                    <span className={isOffendingRow ? 'font-semibold' : 'text-sky-200'}>
                      #{idx + 1}{' '}
                      {sec.refType === 'SKETCH'
                        ? `[草圖] ${availableSketches.find((s) => s.id === sec.refId)?.name ?? sec.refId}`
                        : sec.refType === 'DATUM_POINT'
                        ? `[基準點] ${availableDatumPoints.find((d) => d.id === sec.refId)?.name ?? sec.refId}`
                        : `[邊線鏈] ${sec.edgeRefs?.length ?? 0} 條`}
                    </span>
                    {isOffendingRow && (
                      <span
                        data-testid={`surface-loft-offending-section-${idx}`}
                        className="shrink-0 px-1 py-0.2 rounded bg-rose-900/80 border border-rose-400/60 text-[9px] text-rose-100"
                      >
                        異常截面
                      </span>
                    )}
                  </span>
                  <div
                    className="flex items-center gap-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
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
              );
            })}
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

        {/* 2. 多導引線、中心脊線與首尾相切約束（含異常反白定位提示） */}
        <div
          className={
            hasGuideOrCenterlineIssue
              ? `rounded p-1 -m-1 transition-colors border ${
                  diagnosticFeedback?.checkStatus === 'INCOMPLETE'
                    ? 'border-amber-400/80 bg-amber-950/20'
                    : 'border-rose-500/80 bg-rose-950/20'
                }`
              : undefined
          }
        >
          {hasGuideOrCenterlineIssue && diagnosticFeedback && (
            <div
              data-testid="surface-loft-offending-guide-highlight"
              className={`mb-2 flex items-center justify-between gap-2 px-2 py-1.5 rounded text-[10px] border ${
                diagnosticFeedback.checkStatus === 'INCOMPLETE'
                  ? 'bg-amber-950/70 border-amber-500/50 text-amber-200'
                  : 'bg-rose-950/75 border-rose-500/60 text-rose-200'
              }`}
            >
              <span className="leading-snug">
                {diagnosticFeedback.isCenterlineIssue
                  ? '異常定位：中心脊線約束衝突'
                  : `異常定位：${diagnosticFeedback.offendingGuideLabel ?? '導引線'}`}
                {diagnosticFeedback.segmentNumber !== undefined
                  ? ` · 區段 #${diagnosticFeedback.segmentNumber}`
                  : ''}
                {diagnosticFeedback.worstDeviationMm !== undefined
                  ? ` · 最差偏差 ${diagnosticFeedback.worstDeviationMm.toFixed(4)} mm`
                  : ''}
              </span>
              {(diagnosticFeedback.offendingFeatureId ||
                diagnosticFeedback.offendingEdgeRef) && (
                <button
                  type="button"
                  onClick={() => highlightOffendingTarget(diagnosticFeedback)}
                  className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-900/80 hover:bg-slate-800 border border-current/40 text-[10px]"
                >
                  <Crosshair className="w-3 h-3" />
                  高亮定位
                </button>
              )}
            </div>
          )}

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
        </div>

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
