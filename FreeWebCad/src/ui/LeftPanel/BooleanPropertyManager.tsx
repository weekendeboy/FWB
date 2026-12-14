/**
 * SolidWorks 風格 3D 多實體布林組合屬性面板 (BooleanPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/BooleanPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列
 * 2. 布林操作模式切換：聯集 (FUSE / Add) / 差集 (CUT / Subtract) / 交集 (COMMON / Intersect)
 * 3. 基底主體 (Target Body) 選擇器：預設自動追蹤首個主實體，或指定任意上游實體特徵
 * 4. 工具本體清單 (Tool Bodies)：多選勾選上游獨立本體特徵 (如 mergeSolids: false 的 Pad/Revolve/Pattern/ImportedSolid)
 * 5. 同域面統一與簡化 (`simplifyResult`) 選項
 * 6. 即時琥珀色半透明預覽 (CADWorker.generateFeaturePreview)
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Check,
  X,
  Box,
  Layers,
  AlertCircle,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  BooleanFeature,
  BooleanOperationType,
  FeatureNode,
  SolidCatalogEntry,
  isSolidFeature,
} from '../../types/features';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { workerPool } from '../../workers/workerPool';

const NON_SUPERSEDING_PATTERN_TYPES = new Set([
  'LINEAR_PATTERN',
  'CIRCULAR_PATTERN',
  'MIRRORED',
]);

/**
 * 計算多實體布林預設工具本體清單與被取代特徵：
 * 1) 排除已被上游 BOOLEAN / SPLIT_BODY 特徵合併消耗的獨立本體；
 * 2) 追蹤具 scopeMode === 'SELECTED_BODIES' 之局部編修特徵（如僅裁切獨立本體的 Pocket/Fillet），
 *    將原獨立本體標記為已取代，並由最後改寫該實體的特徵繼承為預設獨立工具體。
 */
export function analyzeBooleanToolCandidates(
  upstreamFeatures: FeatureNode[],
  upstreamSolidFeatures: FeatureNode[],
  solidCatalogEntries?: SolidCatalogEntry[]
): {
  defaultToolIds: string[];
  supersededFeatureIds: Set<string>;
} {
  const consumedToolIds = new Set<string>();
  const supersededFeatureIds = new Set<string>();
  const unmergedFeatureIds = new Set<string>();
  const solidOwnerByKey = new Map<string, string>();

  for (const feat of upstreamFeatures) {
    if (feat.isSuppressed) continue;

    if (
      ('mergeSolids' in feat && (feat as { mergeSolids?: boolean }).mergeSolids === false) ||
      feat.type === 'IMPORTED_SOLID'
    ) {
      unmergedFeatureIds.add(feat.id);
      solidOwnerByKey.set(feat.id, feat.id);
    }

    if (feat.type === 'BOOLEAN') {
      for (const toolId of feat.toolBodyFeatureIds) {
        consumedToolIds.add(toolId);
      }
      continue;
    }

    if (feat.type === 'SPLIT_BODY') {
      if (feat.targetSolidFeatureIds) {
        for (const targetId of feat.targetSolidFeatureIds) {
          consumedToolIds.add(targetId);
        }
      }
      if (feat.consumeCuttingSurfaces !== false) {
        for (const tool of feat.tools) {
          consumedToolIds.add(tool.featureId);
        }
      }
      continue;
    }

    const scopeMode = 'scopeMode' in feat ? feat.scopeMode : undefined;
    const targetKeys = 'targetSolidKeys' in feat ? feat.targetSolidKeys : undefined;
    if (
      scopeMode === 'SELECTED_BODIES' &&
      Array.isArray(targetKeys) &&
      targetKeys.length > 0 &&
      !NON_SUPERSEDING_PATTERN_TYPES.has(feat.type)
    ) {
      for (const key of targetKeys) {
        const prevOwner = solidOwnerByKey.get(key) ?? key.split('#')[0];
        if (prevOwner && prevOwner !== feat.id) {
          supersededFeatureIds.add(prevOwner);
          consumedToolIds.add(prevOwner);
          if (unmergedFeatureIds.has(prevOwner)) {
            unmergedFeatureIds.add(feat.id);
          }
          solidOwnerByKey.set(key, feat.id);
        }
      }
    }
  }

  const targetId = upstreamSolidFeatures[0]?.id;
  const liveCatalogSources =
    solidCatalogEntries && solidCatalogEntries.length > 0
      ? new Set(solidCatalogEntries.map((e) => e.sourceFeatureId))
      : null;

  const unmerged = upstreamSolidFeatures.filter(
    (f, idx) =>
      idx > 0 &&
      f.id !== targetId &&
      !consumedToolIds.has(f.id) &&
      unmergedFeatureIds.has(f.id) &&
      (!liveCatalogSources || liveCatalogSources.has(f.id))
  );
  if (unmerged.length > 0) {
    return {
      defaultToolIds: unmerged.map((f) => f.id),
      supersededFeatureIds,
    };
  }

  const remaining = upstreamSolidFeatures.filter(
    (f, idx) => idx > 0 && f.id !== targetId && !consumedToolIds.has(f.id)
  );
  if (remaining.length > 0) {
    return {
      defaultToolIds: [remaining[remaining.length - 1].id],
      supersededFeatureIds,
    };
  }
  return { defaultToolIds: [], supersededFeatureIds };
}

export function computeDefaultBooleanToolIds(
  upstreamFeatures: FeatureNode[],
  upstreamSolidFeatures: FeatureNode[],
  solidCatalogEntries?: SolidCatalogEntry[]
): string[] {
  return analyzeBooleanToolCandidates(
    upstreamFeatures,
    upstreamSolidFeatures,
    solidCatalogEntries
  ).defaultToolIds;
}

export const BooleanPropertyManager: React.FC = () => {
  const {
    activePropertyManager,
    closePropertyManager,
    registerPropertyManagerCallbacks,
    setStatusMessage,
  } = useUIStore();
  const {
    document,
    solidCatalog,
    selectedIds,
    addFeature,
    updateFeature,
    recomputeDocument,
    setPreviewMeshPayload,
  } = useCadStore();

  const editingFeatureId = activePropertyManager?.editingFeatureId;
  const editingFeature = useMemo(() => {
    if (!editingFeatureId || !document) return undefined;
    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    return activeBody?.features.find(
      (f): f is BooleanFeature => f.id === editingFeatureId && f.type === 'BOOLEAN'
    );
  }, [editingFeatureId, document]);

  const upstreamFeatures = useMemo<FeatureNode[]>(() => {
    if (!document) return [];
    const body =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    if (!body) return [];
    const rIdx = document.rollbackIndex;
    const effective =
      rIdx >= 0 && rIdx < body.features.length ? body.features.slice(0, rIdx + 1) : body.features;
    const limitIdx = editingFeatureId
      ? effective.findIndex((f) => f.id === editingFeatureId)
      : effective.length;
    return limitIdx >= 0 ? effective.slice(0, limitIdx) : effective;
  }, [document, editingFeatureId]);

  const upstreamSolidFeatures = useMemo<FeatureNode[]>(() => {
    return upstreamFeatures.filter((f) => isSolidFeature(f) && !f.isSuppressed);
  }, [upstreamFeatures]);

  const defaultTargetId = useMemo(() => {
    return upstreamSolidFeatures[0]?.id ?? '';
  }, [upstreamSolidFeatures]);

  const activeBodyId =
    document?.activeBodyId ?? document?.bodies[0]?.id ?? 'body-main';

  const activeSolidCatalog = useMemo<SolidCatalogEntry[]>(
    () => solidCatalog[activeBodyId] ?? [],
    [solidCatalog, activeBodyId]
  );

  const { defaultToolIds, supersededFeatureIds } = useMemo(() => {
    return analyzeBooleanToolCandidates(
      upstreamFeatures,
      upstreamSolidFeatures,
      activeSolidCatalog
    );
  }, [upstreamFeatures, upstreamSolidFeatures, activeSolidCatalog]);

  const [operation, setOperation] = useState<BooleanOperationType>('FUSE');
  const [targetBodyFeatureId, setTargetBodyFeatureId] = useState<string>(defaultTargetId);
  const [toolBodyFeatureIds, setToolBodyFeatureIds] = useState<string[]>(defaultToolIds);
  const [simplifyResult, setSimplifyResult] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (editingFeature) {
      setOperation(editingFeature.operation);
      setTargetBodyFeatureId(editingFeature.targetBodyFeatureId ?? defaultTargetId);
      setToolBodyFeatureIds([...(editingFeature.toolBodyFeatureIds ?? [])]);
      setSimplifyResult(editingFeature.simplifyResult !== false);
    }
  }, [editingFeature, defaultTargetId]);

  // 同步使用者在設計樹點選的特徵加入工具實體
  useEffect(() => {
    if (editingFeature || selectedIds.length === 0) return;
    const validSelected = selectedIds.filter(
      (id) =>
        id !== targetBodyFeatureId && upstreamSolidFeatures.some((f) => f.id === id)
    );
    if (validSelected.length > 0) {
      setToolBodyFeatureIds((prev) => Array.from(new Set([...prev, ...validSelected])));
    }
  }, [selectedIds, targetBodyFeatureId, upstreamSolidFeatures, editingFeature]);

  useEffect(() => {
    return () => {
      setPreviewMeshPayload(null);
    };
  }, [setPreviewMeshPayload]);

  const toggleToolFeature = (featureId: string) => {
    setToolBodyFeatureIds((prev) =>
      prev.includes(featureId) ? prev.filter((id) => id !== featureId) : [...prev, featureId]
    );
  };

  const effectiveTools = useMemo(() => {
    return toolBodyFeatureIds.filter((id) => id !== targetBodyFeatureId);
  }, [toolBodyFeatureIds, targetBodyFeatureId]);

  const previewTokenRef = useRef(0);

  useEffect(() => {
    if (!document || effectiveTools.length === 0) {
      setPreviewMeshPayload(null);
      return;
    }

    const currentToken = ++previewTokenRef.current;

    const tempBoolean: BooleanFeature = {
      id: editingFeatureId ?? `boolean-preview-${Date.now()}`,
      name: editingFeature ? editingFeature.name : '布林預覽',
      type: 'BOOLEAN',
      isVisible: true,
      isSuppressed: false,
      operation,
      targetBodyFeatureId: targetBodyFeatureId || undefined,
      toolBodyFeatureIds: effectiveTools,
      simplifyResult,
    };

    const timer = window.setTimeout(() => {
      if (previewTokenRef.current !== currentToken) return;
      workerPool
        .scheduleFeaturePreview(document, tempBoolean)
        .then((payload: TransferableMeshPayload | null) => {
          if (previewTokenRef.current === currentToken) {
            if (payload) {
              setPreviewMeshPayload(payload);
              setErrorMessage(null);
            } else {
              setPreviewMeshPayload(null);
              setErrorMessage('布林組合結果為空（請確認目標實體與工具實體之間是否具有重疊區域）');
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
    }, 200);

    return () => {
      window.clearTimeout(timer);
      workerPool.cancelPendingPreviews();
    };
  }, [
    document,
    operation,
    targetBodyFeatureId,
    effectiveTools,
    simplifyResult,
    editingFeatureId,
    editingFeature,
    setPreviewMeshPayload,
  ]);

  const confirmRef = useRef<() => void>(() => {});
  const cancelRef = useRef<() => void>(() => {});

  const handleConfirm = async () => {
    if (!document) return;
    if (effectiveTools.length === 0) {
      setStatusMessage('請至少勾選一個工具實體 (Tool Body) 以執行布林組合');
      return;
    }

    setPreviewMeshPayload(null);

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        operation,
        targetBodyFeatureId: targetBodyFeatureId || undefined,
        toolBodyFeatureIds: effectiveTools,
        simplifyResult,
      });
      closePropertyManager();
      setStatusMessage(`已更新布林組合「${editingFeature.name}」 (${operation})`);
      return;
    }

    const activeBody =
      document.bodies.find((b) => b.id === document.activeBodyId) ?? document.bodies[0];
    const boolCount = activeBody
      ? activeBody.features.filter((f) => f.type === 'BOOLEAN').length + 1
      : 1;

    const opLabel =
      operation === 'FUSE' ? '聯集' : operation === 'CUT' ? '差集' : '交集';

    const newBoolean: BooleanFeature = {
      id: `boolean-${Date.now()}`,
      name: `布林${opLabel}${boolCount}`,
      type: 'BOOLEAN',
      isVisible: true,
      isSuppressed: false,
      operation,
      targetBodyFeatureId: targetBodyFeatureId || undefined,
      toolBodyFeatureIds: effectiveTools,
      simplifyResult,
    };

    addFeature(newBoolean);
    closePropertyManager();

    try {
      await recomputeDocument();
      setStatusMessage(`已成功執行多實體布林${opLabel} (${operation})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`布林組合失敗: ${msg}`);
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
          <Box className="w-4 h-4 text-purple-400" />
          <span>{activePropertyManager?.title || '布林組合 (Boolean)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-3.5">
        {errorMessage && (
          <div className="p-2 rounded bg-rose-950/70 border border-rose-500/50 text-rose-200 text-[11px] flex items-start gap-1.5">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 1. 布林運算類型 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300">
            運算類型 (Operation Type)
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { id: 'FUSE', label: '聯集 (Fuse)' },
                { id: 'CUT', label: '差集 (Cut)' },
                { id: 'COMMON', label: '交集 (Common)' },
              ] as { id: BooleanOperationType; label: string }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setOperation(item.id)}
                className={`py-1.5 px-1.5 rounded border text-[11px] font-medium transition-colors ${
                  operation === item.id
                    ? 'bg-purple-600/30 text-purple-200 border-purple-500'
                    : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {/* 2. 基底主體 (Target Body) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Box className="w-3.5 h-3.5 text-amber-400" />
            <span>基底主體 (Target Body)</span>
          </div>
          <select
            aria-label="基底主體"
            value={targetBodyFeatureId}
            onChange={(e) => setTargetBodyFeatureId(e.target.value)}
            className="w-full bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-xs focus:outline-none focus:border-blue-500"
          >
            <option value="">自動 (複合體內首個主實體)</option>
            {upstreamSolidFeatures.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name} ({f.type})
              </option>
            ))}
          </select>
        </div>

        {/* 3. 工具本體清單 (Tool Bodies) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              工具本體 ({effectiveTools.length})
            </span>
            <div className="flex items-center gap-2 text-[10px] font-normal">
              {defaultToolIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setToolBodyFeatureIds(defaultToolIds)}
                  className="text-cyan-400 hover:text-cyan-300 hover:underline"
                  data-testid="boolean-reset-tools"
                >
                  重設預設
                </button>
              )}
              {effectiveTools.length > 0 && (
                <button
                  type="button"
                  onClick={() => setToolBodyFeatureIds([])}
                  className="text-slate-400 hover:text-rose-400 hover:underline"
                  data-testid="boolean-clear-tools"
                >
                  清除
                </button>
              )}
            </div>
          </div>

          <div className="max-h-44 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {upstreamSolidFeatures.filter((f) => f.id !== targetBodyFeatureId).length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1.5">
                尚無其他獨立實體特徵（建立伸長/旋轉/陣列時取消勾選「合併結果」即可產生多實體本體）
              </div>
            ) : (
              upstreamSolidFeatures
                .filter((f) => f.id !== targetBodyFeatureId)
                .map((f) => {
                  const isChecked = effectiveTools.includes(f.id);
                  const isUnmerged =
                    ('mergeSolids' in f &&
                      (f as { mergeSolids?: boolean }).mergeSolids === false) ||
                    f.type === 'IMPORTED_SOLID';
                  const isSuperseded = supersededFeatureIds.has(f.id);
                  return (
                    <label
                      key={f.id}
                      data-testid={`boolean-tool-option-${f.id}`}
                      className={`flex items-center justify-between px-2 py-1 rounded cursor-pointer border text-[11px] transition-colors ${
                        isChecked
                          ? 'bg-purple-950/60 border-purple-500/50 text-purple-200'
                          : isSuperseded
                          ? 'bg-slate-900/40 border-transparent text-slate-500 hover:bg-slate-800/70'
                          : 'bg-slate-850/60 border-transparent text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      <div className="flex items-center space-x-2 truncate">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleToolFeature(f.id)}
                          className="rounded border-slate-600 bg-slate-900 text-purple-500"
                        />
                        <span className="truncate">{f.name}</span>
                      </div>
                      {isSuperseded ? (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-slate-700/60 text-slate-400 border border-slate-600/40 shrink-0 ml-1">
                          已取代
                        </span>
                      ) : isUnmerged ? (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/30 shrink-0 ml-1">
                          獨立本體
                        </span>
                      ) : null}
                    </label>
                  );
                })
            )}
          </div>

          <label className="flex items-center space-x-2 pt-1 cursor-pointer">
            <input
              type="checkbox"
              checked={simplifyResult}
              onChange={(e) => setSimplifyResult(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 text-blue-500"
            />
            <span className="text-[11px] text-slate-300">
              自動消除共面與共線內部接縫 (Unify Same Domain)
            </span>
          </label>
        </div>
      </div>
    </div>
  );
};
