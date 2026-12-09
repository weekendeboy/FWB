/**
 * SolidWorks 風格多截面放樣屬性面板 (LoftPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/LoftPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列（支援 Enter / Esc 與 ConfirmationCorner 同步）
 * 2. 操作模式切換：放樣填料 (ADD / AdditiveLoft) ⇄ 放樣除料 (SUBTRACT / SubtractiveLoft)
 * 3. 有序截面清單盒 (Profile Sections Order List)：
 *    - 支援從下拉清單或特徵樹點選加入 2D 草圖 (`SKETCH`) 與參考基準點 (`DATUM_POINT`)
 *    - 提供 ↑ 上移 / ↓ 下移 / ✕ 移除 按鈕精確控制放樣連接順序
 * 4. 放樣選項：直紋曲面 (`Ruled`)、首尾閉環 (`Closed`)、平滑過渡 (`Smoothing`)、實體封閉 (`Solid`) 與合併結果 (`Merge Result`)
 * 5. 即時產生黃色半透明預覽網格 (CADWorker.generateFeaturePreview)
 * 6. 確認套用時消費並隱藏所有被放樣引用之草圖，支援雙擊特徵原地修改
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Blend,
  Layers,
  Sliders,
  Plus,
  AlertCircle,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  FeatureScopeMode,
  HelixCurveFeature,
  LoftEndConstraint,
  LoftFeature,
  LoftGuideCurveRef,
  LoftOperation,
  LoftSectionRef,
  SketchFeature,
  DatumPointFeature,
  FeatureNode,
} from '../../types/features';
import type { TransferableMeshPayload } from '../../types/worker-rpc';
import { workerPool } from '../../workers/workerPool';
import { PropertyManagerHeader } from './components/PropertyManagerHeader';
import {
  FeatureScopeSection,
  buildFeatureScopeFields,
  getDefaultScopeMode,
} from './components/FeatureScopeSection';
import {
  LoftGuideAndConstraintSection,
  clampLoftTangencyWeight,
} from './components/LoftGuideAndConstraintSection';
import { type CandidateSectionItem, type LoftSectionOrderListProps, LoftSectionOrderList } from './loft/LoftSectionOrderList';
import { collectConsumedSketchIds, resolveDefaultLoftSections } from './loft/loftSectionHelpers';

export { type CandidateSectionItem, type LoftSectionOrderListProps, LoftSectionOrderList, collectConsumedSketchIds, resolveDefaultLoftSections };

export const LoftPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    selectedIds,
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
      (f): f is LoftFeature => f.id === editingFeatureId && f.type === 'LOFT'
    );
  }, [editingFeatureId, document]);

  const activeBodyFeatures = useMemo<FeatureNode[]>(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features ?? [];
  }, [document]);

  const availableSketches = useMemo(() => {
    return activeBodyFeatures.filter(
      (f): f is SketchFeature => f.type === 'SKETCH' && !f.isSuppressed
    );
  }, [activeBodyFeatures]);

  const availableDatumPoints = useMemo(() => {
    if (!document) return [];
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!activeBody) return [];
    return activeBody.features.filter(
      (f): f is DatumPointFeature => f.type === 'DATUM_POINT' && !f.isSuppressed
    );
  }, [document]);

  const availableHelices = useMemo(
    () =>
      activeBodyFeatures.filter(
        (f): f is HelixCurveFeature => f.type === 'HELIX' && !f.isSuppressed
      ),
    [activeBodyFeatures]
  );

  const allCandidates = useMemo<CandidateSectionItem[]>(() => {
    const items: CandidateSectionItem[] = [];
    for (const sk of availableSketches) {
      items.push({
        refType: 'SKETCH',
        refId: sk.id,
        name: sk.name,
        detail: `${Object.keys(sk.entities).length} 圖元`,
      });
    }
    for (const dpt of availableDatumPoints) {
      items.push({
        refType: 'DATUM_POINT',
        refId: dpt.id,
        name: dpt.name,
        detail: `(${dpt.position.x.toFixed(1)}, ${dpt.position.y.toFixed(1)}, ${dpt.position.z.toFixed(1)})`,
      });
    }
    return items;
  }, [availableSketches, availableDatumPoints]);

  const candidateById = useMemo(() => {
    const map = new Map<string, CandidateSectionItem>();
    for (const item of allCandidates) {
      map.set(item.refId, item);
    }
    return map;
  }, [allCandidates]);

  const initialOperation: LoftOperation =
    editingFeature?.operation ??
    (activePropertyManager?.data?.operation === 'SUBTRACT' ? 'SUBTRACT' : 'ADD');

  const initialSections = useMemo<LoftSectionRef[]>(() => {
    if (editingFeature) {
      return editingFeature.sections.map((s) => ({ ...s }));
    }
    return resolveDefaultLoftSections(
      activeBodyFeatures,
      availableSketches,
      candidateById,
      selectedIds
    );
  }, [editingFeature, activeBodyFeatures, availableSketches, candidateById, selectedIds]);

  const [operation, setOperation] = useState<LoftOperation>(initialOperation);
  const [sections, setSections] = useState<LoftSectionRef[]>(initialSections);
  const [pickerValue, setPickerValue] = useState<string>('');
  const [isSolid, setIsSolid] = useState<boolean>(editingFeature?.isSolid !== false);
  const [isRuled, setIsRuled] = useState<boolean>(Boolean(editingFeature?.isRuled));
  const [isClosed, setIsClosed] = useState<boolean>(Boolean(editingFeature?.isClosed));
  const [seamlessClosed, setSeamlessClosed] = useState<boolean>(
    () => editingFeature?.seamlessClosed !== false
  );
  const [useSmoothing, setUseSmoothing] = useState<boolean>(Boolean(editingFeature?.useSmoothing));
  const [mergeSolids, setMergeSolids] = useState<boolean>(editingFeature?.mergeSolids !== false);
  const [guideCurves, setGuideCurves] = useState<LoftGuideCurveRef[]>(() =>
    editingFeature?.guideCurves ? editingFeature.guideCurves.map((g) => ({ ...g })) : []
  );
  const [centerlineRef, setCenterlineRef] = useState<LoftGuideCurveRef | undefined>(
    () => editingFeature?.centerlineRef
  );
  const [startConstraint, setStartConstraint] = useState<LoftEndConstraint>(
    () =>
      editingFeature?.startConstraint ?? {
        type: 'NONE',
        weight: 1.0,
      }
  );
  const [endConstraint, setEndConstraint] = useState<LoftEndConstraint>(
    () =>
      editingFeature?.endConstraint ?? {
        type: 'NONE',
        weight: 1.0,
      }
  );
  const [scopeMode, setScopeMode] = useState<FeatureScopeMode>(
    editingFeature?.scopeMode ?? getDefaultScopeMode(initialOperation === 'ADD')
  );
  const [targetSolidKeys, setTargetSolidKeys] = useState<string[]>(
    editingFeature?.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const lastSelectedIdsKeyRef = useRef<string>(selectedIds.join(','));

  // 卸載時清除預覽網格
  useEffect(() => {
    return () => {
      setPreviewMeshPayload(null);
    };
  }, [setPreviewMeshPayload]);

  // 編輯既有特徵時回填所有欄位
  useEffect(() => {
    if (!editingFeature) return;
    setOperation(editingFeature.operation);
    setSections(editingFeature.sections.map((s) => ({ ...s })));
    setIsSolid(editingFeature.isSolid !== false);
    setIsRuled(Boolean(editingFeature.isRuled));
    setIsClosed(Boolean(editingFeature.isClosed));
    setSeamlessClosed(editingFeature.seamlessClosed !== false);
    setUseSmoothing(Boolean(editingFeature.useSmoothing));
    setMergeSolids(editingFeature.mergeSolids !== false);
    setGuideCurves(
      editingFeature.guideCurves ? editingFeature.guideCurves.map((g) => ({ ...g })) : []
    );
    setCenterlineRef(editingFeature.centerlineRef);
    setStartConstraint(
      editingFeature.startConstraint ?? { type: 'NONE', weight: 1.0 }
    );
    setEndConstraint(
      editingFeature.endConstraint ?? { type: 'NONE', weight: 1.0 }
    );
    setScopeMode(
      editingFeature.scopeMode ??
        getDefaultScopeMode(editingFeature.operation === 'ADD')
    );
    setTargetSolidKeys(
      editingFeature.targetSolidKeys ? [...editingFeature.targetSolidKeys] : []
    );
  }, [editingFeature]);

  // 未編輯模式切換建立類型時同步 operation
  useEffect(() => {
    if (editingFeature) return;
    const op = activePropertyManager?.data?.operation;
    if (op === 'ADD' || op === 'SUBTRACT') {
      setOperation(op);
      setScopeMode((prev) =>
        prev === 'SELECTED_BODIES' ? prev : getDefaultScopeMode(op === 'ADD')
      );
    }
  }, [editingFeature, activePropertyManager?.data?.operation]);

  // 監聽特徵樹/視埠點選草圖或基準點，自動加入有序截面清單
  useEffect(() => {
    const key = selectedIds.join(',');
    if (key === lastSelectedIdsKeyRef.current) return;
    lastSelectedIdsKeyRef.current = key;

    const latestId = selectedIds[selectedIds.length - 1];
    if (!latestId) return;
    const cand = candidateById.get(latestId);
    if (!cand) return;

    setSections((prev) => {
      if (prev.some((s) => s.refId === cand.refId)) return prev;
      return [...prev, { refType: cand.refType, refId: cand.refId }];
    });
  }, [selectedIds, candidateById]);

  const middleDatumPointError = useMemo(() => {
    for (let i = 1; i < sections.length - 1; i++) {
      if (sections[i].refType === 'DATUM_POINT') {
        const name = candidateById.get(sections[i].refId)?.name ?? sections[i].refId;
        return `基準點「${name}」僅可位於放樣首段或末段，請調整截面順序`;
      }
    }
    return null;
  }, [sections, candidateById]);

  const remainingCandidates = useMemo(() => {
    const usedIds = new Set(sections.map((s) => s.refId));
    return allCandidates.filter((c) => !usedIds.has(c.refId));
  }, [allCandidates, sections]);

  const handleAddSectionById = (refId: string) => {
    if (!refId) return;
    const cand = candidateById.get(refId);
    if (!cand) return;
    setSections((prev) => {
      if (prev.some((s) => s.refId === cand.refId)) return prev;
      return [...prev, { refType: cand.refType, refId: cand.refId }];
    });
    setPickerValue('');
  };

  const handleMoveSection = (index: number, delta: -1 | 1) => {
    setSections((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const temp = next[index];
      next[index] = next[target];
      next[target] = temp;
      return next;
    });
  };

  const handleRemoveSection = (index: number) => {
    setSections((prev) => prev.filter((_, idx) => idx !== index));
  };

  const buildLoftPayload = (id: string, name: string): LoftFeature => ({
    id,
    name,
    type: 'LOFT',
    isVisible: true,
    isSuppressed: false,
    operation,
    sections: sections.map((s) => ({ ...s })),
    isSolid: operation === 'SUBTRACT' ? true : isSolid,
    isRuled,
    isClosed: isClosed && sections.length >= 3,
    seamlessClosed: isClosed && sections.length >= 3 ? seamlessClosed : undefined,
    useSmoothing,
    mergeSolids: operation === 'ADD' ? mergeSolids : undefined,
    guideCurves: guideCurves.length > 0 ? guideCurves.map((g) => ({ ...g })) : undefined,
    centerlineRef,
    startConstraint:
      startConstraint.type !== 'NONE'
        ? { ...startConstraint, weight: clampLoftTangencyWeight(startConstraint.weight) }
        : undefined,
    endConstraint:
      endConstraint.type !== 'NONE'
        ? { ...endConstraint, weight: clampLoftTangencyWeight(endConstraint.weight) }
        : undefined,
    ...buildFeatureScopeFields(
      operation === 'ADD',
      operation === 'ADD' ? mergeSolids : undefined,
      scopeMode,
      targetSolidKeys
    ),
  });

  const previewTokenRef = useRef(0);

  // 即時產生黃色半透明放樣預覽網格
  useEffect(() => {
    if (!document || sections.length < 2) {
      setPreviewMeshPayload(null);
      setErrorMessage(null);
      return;
    }

    if (middleDatumPointError) {
      setPreviewMeshPayload(null);
      setErrorMessage(middleDatumPointError);
      return;
    }

    const currentToken = ++previewTokenRef.current;
    const tempLoft = buildLoftPayload(
      editingFeatureId ?? `loft-preview-${Date.now()}`,
      editingFeature ? editingFeature.name : '放樣預覽'
    );

    workerPool
      .getCADWorker()
      .generateFeaturePreview(document, tempLoft)
      .then((payload: TransferableMeshPayload | null) => {
        if (previewTokenRef.current === currentToken) {
          if (payload) {
            setPreviewMeshPayload(payload);
            setErrorMessage(null);
          } else {
            setPreviewMeshPayload(null);
            setErrorMessage('無法產生放樣預覽，請確認相鄰截面未重疊共面且皆為合法封閉輪廓');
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
    editingFeatureId,
    editingFeature,
    operation,
    sections,
    isSolid,
    isRuled,
    isClosed,
    seamlessClosed,
    useSmoothing,
    mergeSolids,
    guideCurves,
    centerlineRef,
    startConstraint,
    endConstraint,
    scopeMode,
    targetSolidKeys,
    middleDatumPointError,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) {
      closePropertyManager();
      return;
    }

    if (sections.length < 2) {
      const msg = '請至少加入 2 個有序截面（草圖或首尾基準點）以執行放樣';
      setErrorMessage(msg);
      setStatusMessage(msg);
      return;
    }

    if (middleDatumPointError) {
      setErrorMessage(middleDatumPointError);
      setStatusMessage(middleDatumPointError);
      return;
    }

    setPreviewMeshPayload(null);

    // 消費並隱藏所有被放樣引用之草圖
    for (const sec of sections) {
      if (sec.refType === 'SKETCH') {
        consumeSketchFeature(sec.refId);
      }
    }

    if (editingFeatureId && editingFeature) {
      const updated = buildLoftPayload(editingFeatureId, editingFeature.name);
      updateFeature(editingFeatureId, updated);
      closePropertyManager();
      setStatusMessage(`已更新放樣特徵「${editingFeature.name}」`);
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const loftCount =
      (activeBody?.features.filter((f) => f.type === 'LOFT').length ?? 0) + 1;
    const prefix = operation === 'SUBTRACT' ? '放樣除料' : '放樣填料';
    const newLoft = buildLoftPayload(`loft-${Date.now()}`, `${prefix}${loftCount}`);

    addFeature(newLoft);
    closePropertyManager();
    await recomputeDocument();
    setStatusMessage(`已建立${prefix}「${newLoft.name}」`);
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
      <PropertyManagerHeader
        title={
          activePropertyManager?.title ||
          (operation === 'SUBTRACT' ? '放樣除料 (Loft Cut)' : '放樣填料 (Loft Boss)')
        }
        onConfirm={handleConfirm}
        onCancel={handleCancel}
        confirmTestId="loft-pm-confirm"
        cancelTestId="loft-pm-cancel"
        icon={
          <Blend
            className={`w-3.5 h-3.5 ${
              operation === 'SUBTRACT' ? 'text-rose-400' : 'text-amber-300'
            }`}
          />
        }
      />

      <div className="p-3 space-y-3">
        {/* 操作模式切換 (AdditiveLoft vs SubtractiveLoft) */}
        <div className="grid grid-cols-2 gap-1.5 bg-slate-900 p-1 rounded border border-slate-750">
          <button
            type="button"
            onClick={() => setOperation('ADD')}
            className={`py-1.5 rounded text-[11px] font-medium transition-colors ${
              operation === 'ADD'
                ? 'bg-amber-600/30 border border-amber-500/60 text-amber-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            放樣填料 (Add)
          </button>
          <button
            type="button"
            onClick={() => setOperation('SUBTRACT')}
            className={`py-1.5 rounded text-[11px] font-medium transition-colors ${
              operation === 'SUBTRACT'
                ? 'bg-rose-600/30 border border-rose-500/60 text-rose-200'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            放樣除料 (Cut)
          </button>
        </div>

        {/* 有序截面清單盒 (Profile Sections Order List) */}
        <div className="border border-blue-500/60 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-blue-400" />
              輪廓截面順序 (Profile Sections)
            </span>
            <span className="text-[10px] text-blue-400 font-mono">
              {sections.length} 個截面
            </span>
          </div>

          {/* 截面順序列表 */}
          <div
            data-testid="loft-sections-list"
            className="min-h-[68px] max-h-44 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1"
          >
            <LoftSectionOrderList
              sections={sections}
              candidateById={candidateById}
              onMoveSection={handleMoveSection}
              onRemoveSection={handleRemoveSection}
            />
          </div>

          {/* 新增截面選取器 */}
          {allCandidates.length === 0 ? (
            <div className="text-[11px] text-amber-400/90 italic p-1.5 bg-amber-950/30 rounded border border-amber-500/30">
              尚無可用草圖或基準點，請先在不同基準面建立至少 2 張封閉截面草圖。
            </div>
          ) : (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="加入放樣截面"
                value={pickerValue}
                onChange={(e) => {
                  const val = e.target.value;
                  setPickerValue(val);
                  if (val) {
                    handleAddSectionById(val);
                  }
                }}
                disabled={remainingCandidates.length === 0}
                className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500 disabled:opacity-50"
              >
                <option value="">
                  {remainingCandidates.length === 0
                    ? '-- 所有可用截面均已加入 --'
                    : '-- 點選加入草圖或基準點 --'}
                </option>
                {remainingCandidates.map((cand) => (
                  <option key={cand.refId} value={cand.refId}>
                    [{cand.refType === 'DATUM_POINT' ? '基準點' : '草圖'}] {cand.name} ({cand.detail})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!pickerValue}
                onClick={() => handleAddSectionById(pickerValue)}
                className="p-1.5 rounded bg-blue-600/80 hover:bg-blue-500 text-white disabled:opacity-40 disabled:cursor-not-allowed"
                title="加入選取截面"
                aria-label="加入選取截面"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="text-[10px] text-slate-400 leading-relaxed">
            提示：亦可直接點擊左側特徵樹中的草圖或基準點加入順序清單；基準點僅可置於首段或末段。
          </div>
        </div>

        {/* 放樣過渡與曲面選項 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2.5">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Sliders className="w-3.5 h-3.5 text-amber-400" />
            放樣曲面與封閉選項 (Options)
          </div>

          <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isRuled}
              onChange={(e) => setIsRuled(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
            />
            <span>直紋曲面 (Ruled Surface)</span>
          </label>

          <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isClosed}
              disabled={sections.length < 3}
              onChange={(e) => setIsClosed(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0 disabled:opacity-40"
            />
            <span className={sections.length < 3 ? 'text-slate-500' : ''}>
              首尾閉環 (Closed Loop{sections.length < 3 ? '，需 ≥ 3 截面' : ''})
            </span>
          </label>

          {isClosed && sections.length >= 3 && (
            <label className="flex items-center space-x-2 text-[11px] font-medium text-cyan-200 cursor-pointer pl-4">
              <input
                type="checkbox"
                data-testid="loft-seamless-closed"
                checked={seamlessClosed}
                onChange={(e) => setSeamlessClosed(e.target.checked)}
                className="rounded bg-slate-900 border-slate-700 text-cyan-500 focus:ring-0"
              />
              <span>無縫週期閉環 (Seamless Closed)</span>
            </label>
          )}

          <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={useSmoothing}
              onChange={(e) => setUseSmoothing(e.target.checked)}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
            />
            <span>平滑過渡 (Smoothing)</span>
          </label>

          {operation === 'ADD' && (
            <>
              <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isSolid}
                  onChange={(e) => setIsSolid(e.target.checked)}
                  className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
                />
                <span>生成封閉實體 (Create Solid)</span>
              </label>

              <label className="flex items-center space-x-2 text-[11px] font-medium text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mergeSolids}
                  onChange={(e) => setMergeSolids(e.target.checked)}
                  className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
                />
                <span>合併結果 (Merge Result)</span>
              </label>
              {!mergeSolids && (
                <div className="text-[10px] text-amber-300/90 pl-5">
                  將保留獨立多本體複合形體，不與上游實體執行布林聯集。
                </div>
              )}
            </>
          )}
        </div>

        {/* 多導引線、中心脊線與首尾相切約束 */}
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

        {/* 特徵範圍 (Feature Scope) */}
        <FeatureScopeSection
          isAdditive={operation === 'ADD'}
          mergeSolids={operation === 'ADD' ? mergeSolids : undefined}
          scopeMode={scopeMode}
          onScopeModeChange={setScopeMode}
          targetSolidKeys={targetSolidKeys}
          onTargetSolidKeysChange={setTargetSolidKeys}
        />

        {/* 錯誤提示 */}
        {errorMessage && (
          <div className="flex items-start gap-1.5 p-2 rounded bg-rose-950/60 border border-rose-500/40 text-[11px] text-rose-300">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-400" />
            <span className="leading-snug">{errorMessage}</span>
          </div>
        )}
      </div>
    </div>
  );
};
