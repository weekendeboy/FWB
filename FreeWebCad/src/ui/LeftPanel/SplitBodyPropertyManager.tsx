/**
 * SolidWorks 風格 3D 實體分割 / 切片分離 / 布林碎片屬性面板 (SplitBodyPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/SplitBodyPropertyManager.tsx
 *
 * 規格：
 * 1. 經典綠勾 ✓ 與紅叉 ✗ 確認控制列，支援確認角落與 Enter/Esc 聯動
 * 2. 三大工程模式：分割保留 (SPLIT) / 切片分離 (SLICE_APART) / 布林碎片 (BOOLEAN_FRAGMENTS)
 * 3. 支援挑選目標實體、基準面/草圖/自由曲面/實體面切割工具與自動延伸選項
 * 4. 即時預覽與碎片清單：顯示「碎片 #index (volume mm³)」、勾選保留/捨棄、滑鼠懸浮對應碎片 3D 高亮
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Check,
  X,
  Slice,
  Layers,
  Box,
  Trash2,
  AlertCircle,
  Plus,
} from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import {
  FeatureNode,
  SplitBodyFeature,
  SplitBodyMode,
  SplitBodyToolRef,
  SplitBodyChunkMetadata,
  isSolidFeature,
  isSurfaceFeature,
} from '../../types/features';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { workerPool } from '../../workers/workerPool';

interface SplitPreviewMeshPayload extends TransferableMeshPayload {
  splitChunks?: SplitBodyChunkMetadata[];
}

export const SplitBodyPropertyManager: React.FC = () => {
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
      (f): f is SplitBodyFeature => f.id === editingFeatureId && f.type === 'SPLIT_BODY'
    );
  }, [editingFeatureId, activeBody]);

  const upstreamSolids = useMemo(
    () => upstreamFeatures.filter((f) => isSolidFeature(f)),
    [upstreamFeatures]
  );

  const availableToolOptions = useMemo(() => {
    const options: Array<{
      key: string;
      toolType: 'DATUM_PLANE' | 'SKETCH' | 'SURFACE';
      featureId: string;
      label: string;
    }> = [];
    const defaultPlanes = getDefaultDatumPlanes();
    const seenIds = new Set<string>();

    for (const dp of defaultPlanes) {
      seenIds.add(dp.id);
      options.push({
        key: `DATUM_PLANE:${dp.id}`,
        toolType: 'DATUM_PLANE',
        featureId: dp.id,
        label: `[基準面] ${dp.name}`,
      });
    }
    for (const f of upstreamFeatures) {
      if (f.type === 'DATUM_PLANE' && !seenIds.has(f.id)) {
        seenIds.add(f.id);
        options.push({
          key: `DATUM_PLANE:${f.id}`,
          toolType: 'DATUM_PLANE',
          featureId: f.id,
          label: `[基準面] ${f.name}`,
        });
      } else if (f.type === 'SKETCH') {
        options.push({
          key: `SKETCH:${f.id}`,
          toolType: 'SKETCH',
          featureId: f.id,
          label: `[草圖] ${f.name}`,
        });
      } else if (isSurfaceFeature(f)) {
        options.push({
          key: `SURFACE:${f.id}`,
          toolType: 'SURFACE',
          featureId: f.id,
          label: `[曲面] ${f.name}`,
        });
      }
    }
    return options;
  }, [upstreamFeatures]);

  const [mode, setMode] = useState<SplitBodyMode>('SPLIT');
  const [targetSolidFeatureIds, setTargetSolidFeatureIds] = useState<string[]>([]);
  const [tools, setTools] = useState<SplitBodyToolRef[]>([]);
  const [keptBodyIndices, setKeptBodyIndices] = useState<number[] | undefined>(undefined);
  const [consumeCuttingSurfaces, setConsumeCuttingSurfaces] = useState<boolean>(true);
  const [autoExtendTools, setAutoExtendTools] = useState<boolean>(true);
  const [mergeCoincidentInterfaces, setMergeCoincidentInterfaces] = useState<boolean>(true);
  const [selectedToolDropdownKey, setSelectedToolDropdownKey] = useState<string>('');
  const [chunks, setChunks] = useState<SplitBodyChunkMetadata[]>([]);
  const [hoveredChunkIndex, setHoveredChunkIndex] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (editingFeature) {
      setMode(editingFeature.mode);
      setTargetSolidFeatureIds([...(editingFeature.targetSolidFeatureIds ?? [])]);
      setTools([...(editingFeature.tools ?? [])]);
      setKeptBodyIndices(
        editingFeature.keptBodyIndices ? [...editingFeature.keptBodyIndices] : undefined
      );
      setConsumeCuttingSurfaces(editingFeature.consumeCuttingSurfaces !== false);
      setAutoExtendTools(editingFeature.autoExtendTools !== false);
      setMergeCoincidentInterfaces(editingFeature.mergeCoincidentInterfaces !== false);
      if (editingFeature.chunkMetadata) {
        setChunks(editingFeature.chunkMetadata);
      }
    }
  }, [editingFeature]);

  // 同步點選的基準面/曲面/草圖作為切割工具
  useEffect(() => {
    if (editingFeature || selectedIds.length === 0) return;
    setTools((prev) => {
      const next = [...prev];
      let changed = false;
      for (const id of selectedIds) {
        const opt = availableToolOptions.find((o) => o.featureId === id);
        if (opt && !next.some((t) => t.toolType === opt.toolType && t.featureId === opt.featureId)) {
          next.push({
            id: `tool-${opt.toolType}-${opt.featureId}`,
            toolType: opt.toolType,
            featureId: opt.featureId,
          });
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [selectedIds, availableToolOptions, editingFeature]);

  useEffect(() => {
    return () => {
      setPreviewMeshPayload(null);
    };
  }, [setPreviewMeshPayload]);

  const handleAddToolFromDropdown = () => {
    const opt = availableToolOptions.find((o) => o.key === selectedToolDropdownKey);
    if (!opt) return;
    setTools((prev) => {
      if (prev.some((t) => t.toolType === opt.toolType && t.featureId === opt.featureId)) {
        return prev;
      }
      return [
        ...prev,
        {
          id: `tool-${opt.toolType}-${opt.featureId}-${Date.now()}`,
          toolType: opt.toolType,
          featureId: opt.featureId,
        },
      ];
    });
  };

  const handleCaptureSelectedFaces = () => {
    const faces = selectedSubShapes.filter((s) => s.subType === 'FACE');
    if (faces.length === 0) {
      setStatusMessage('請先在 3D 視埠點選作為切割刀片之平坦/曲面 (FACE)');
      return;
    }
    setTools((prev) => {
      const next = [...prev];
      for (const f of faces) {
        const exists = next.some(
          (t) => t.toolType === 'FACE' && t.subShapeRef?.persistentId === f.persistentId
        );
        if (!exists) {
          next.push({
            id: `tool-face-${f.persistentId}`,
            toolType: 'FACE',
            featureId: f.sourceFeatureId,
            subShapeRef: f,
          });
        }
      }
      return next;
    });
  };

  const handleRemoveTool = (toolId: string) => {
    setTools((prev) => prev.filter((t) => t.id !== toolId));
    setKeptBodyIndices(undefined);
  };

  const toggleTargetSolid = (featId: string) => {
    setTargetSolidFeatureIds((prev) =>
      prev.includes(featId) ? prev.filter((id) => id !== featId) : [...prev, featId]
    );
    setKeptBodyIndices(undefined);
  };

  const toggleKeptBodyIndex = (chunkIndex: number) => {
    setKeptBodyIndices((prev) => {
      const current = prev ?? chunks.map((c) => c.index);
      if (current.includes(chunkIndex)) {
        return current.filter((i) => i !== chunkIndex);
      }
      return [...current, chunkIndex].sort((a, b) => a - b);
    });
  };

  const previewTokenRef = useRef(0);

  useEffect(() => {
    if (!document) {
      setPreviewMeshPayload(null);
      return;
    }
    const hasTools = tools.length > 0;
    const canPreviewFragments =
      mode === 'BOOLEAN_FRAGMENTS' && (targetSolidFeatureIds.length >= 2 || hasTools || upstreamSolids.length >= 2);
    if (!hasTools && !canPreviewFragments) {
      setPreviewMeshPayload(null);
      setChunks([]);
      setErrorMessage(null);
      return;
    }

    const token = ++previewTokenRef.current;
    const isHoverPreview = hoveredChunkIndex !== null;
    const previewMode: SplitBodyMode =
      isHoverPreview && mode === 'SLICE_APART' ? 'SPLIT' : mode;
    const previewKeptIndices = isHoverPreview
      ? [hoveredChunkIndex]
      : mode === 'SLICE_APART'
      ? undefined
      : keptBodyIndices && keptBodyIndices.length > 0
      ? keptBodyIndices
      : undefined;

    const tempFeature: SplitBodyFeature = {
      id: editingFeatureId ?? `split-preview-${Date.now()}`,
      name: editingFeature ? editingFeature.name : '分割預覽',
      type: 'SPLIT_BODY',
      isVisible: true,
      isSuppressed: false,
      mode: previewMode,
      targetSolidFeatureIds: targetSolidFeatureIds.length > 0 ? targetSolidFeatureIds : undefined,
      tools,
      keptBodyIndices: previewKeptIndices,
      consumeCuttingSurfaces,
      autoExtendTools,
      mergeCoincidentInterfaces,
    };

    const timer = setTimeout(() => {
      workerPool
        .getCADWorker()
        .generateFeaturePreview(document, tempFeature)
        .then((payload: TransferableMeshPayload | null) => {
          if (previewTokenRef.current !== token) return;
          if (payload) {
            setPreviewMeshPayload(payload);
            const splitPayload = payload as SplitPreviewMeshPayload;
            if (Array.isArray(splitPayload.splitChunks)) {
              setChunks(splitPayload.splitChunks);
            }
            setErrorMessage(null);
          } else {
            setPreviewMeshPayload(null);
            setErrorMessage('無法產生分割預覽（請確認切割工具是否完全貫穿目標實體）');
          }
        })
        .catch((err: unknown) => {
          if (previewTokenRef.current !== token) return;
          const msg = err instanceof Error ? err.message : String(err);
          setErrorMessage(msg);
          setPreviewMeshPayload(null);
        });
    }, 80);

    return () => {
      clearTimeout(timer);
    };
  }, [
    document,
    mode,
    targetSolidFeatureIds,
    tools,
    keptBodyIndices,
    consumeCuttingSurfaces,
    autoExtendTools,
    mergeCoincidentInterfaces,
    hoveredChunkIndex,
    editingFeatureId,
    editingFeature,
    upstreamSolids.length,
    setPreviewMeshPayload,
  ]);

  const handleConfirm = async () => {
    if (!document) return;
    if (mode !== 'BOOLEAN_FRAGMENTS' && tools.length === 0) {
      setStatusMessage('請至少加入 1 個切割基準面、草圖或曲面工具');
      return;
    }
    if (
      mode === 'SPLIT' &&
      keptBodyIndices !== undefined &&
      keptBodyIndices.length === 0
    ) {
      setStatusMessage('至少須保留 1 個分割後的實體本體');
      return;
    }

    const effectiveKeptIndices =
      mode === 'SLICE_APART'
        ? undefined
        : keptBodyIndices && keptBodyIndices.length > 0
        ? keptBodyIndices
        : undefined;

    const keptCount =
      effectiveKeptIndices !== undefined
        ? effectiveKeptIndices.length
        : chunks.length > 0
        ? chunks.length
        : undefined;

    setPreviewMeshPayload(null);

    if (editingFeatureId && editingFeature) {
      updateFeature(editingFeatureId, {
        mode,
        targetSolidFeatureIds:
          targetSolidFeatureIds.length > 0 ? targetSolidFeatureIds : undefined,
        tools,
        keptBodyIndices: effectiveKeptIndices,
        consumeCuttingSurfaces,
        autoExtendTools,
        mergeCoincidentInterfaces,
        resultBodyCount: keptCount,
        chunkMetadata: chunks.length > 0 ? chunks : editingFeature.chunkMetadata,
      } as Partial<SplitBodyFeature>);
      closePropertyManager();
      setStatusMessage(`已更新分割特徵「${editingFeature.name}」`);
      return;
    }

    const splitCount =
      (activeBody?.features.filter((f) => f.type === 'SPLIT_BODY').length ?? 0) + 1;
    const modeLabel =
      mode === 'SLICE_APART'
        ? '切片'
        : mode === 'BOOLEAN_FRAGMENTS'
        ? '布林碎片'
        : '分割';

    const newSplit: SplitBodyFeature = {
      id: `split-${Date.now()}`,
      name: `${modeLabel}${splitCount}`,
      type: 'SPLIT_BODY',
      isVisible: true,
      isSuppressed: false,
      mode,
      targetSolidFeatureIds:
        targetSolidFeatureIds.length > 0 ? targetSolidFeatureIds : undefined,
      tools,
      keptBodyIndices: effectiveKeptIndices,
      consumeCuttingSurfaces,
      autoExtendTools,
      mergeCoincidentInterfaces,
      resultBodyCount: keptCount,
      chunkMetadata: chunks.length > 0 ? chunks : undefined,
    };

    addFeature(newSplit);
    closePropertyManager();

    try {
      await recomputeDocument();
      setStatusMessage(`已套用「${newSplit.name}」(${mode})`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMessage(`分割運算失敗: ${msg}`);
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

  const getToolDisplayLabel = (tool: SplitBodyToolRef): string => {
    if (tool.toolType === 'FACE' && tool.subShapeRef) {
      return `[表面] ${tool.subShapeRef.persistentId}`;
    }
    const found = availableToolOptions.find(
      (o) => o.toolType === tool.toolType && o.featureId === tool.featureId
    );
    return found ? found.label : `[${tool.toolType}] ${tool.featureId}`;
  };

  const activeKeptSet = useMemo(() => {
    if (keptBodyIndices !== undefined) return new Set(keptBodyIndices);
    return new Set(chunks.map((c) => c.index));
  }, [keptBodyIndices, chunks]);

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* 綠勾 ✓ / 紅叉 ✗ 頂部確認列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={() => void handleConfirm()}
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

        <div className="font-semibold text-slate-200 text-xs truncate max-w-[175px] flex items-center gap-1.5">
          <Slice className="w-4 h-4 text-orange-400" />
          <span>{activePropertyManager?.title || '分割實體 (Split Body)'}</span>
        </div>
      </div>

      <div className="p-3 space-y-3">
        {errorMessage && (
          <div className="p-2 rounded bg-rose-950/70 border border-rose-500/50 text-rose-200 text-[11px] flex items-start gap-1.5">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* 1. 分割模式切換 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="text-[11px] font-semibold text-slate-300">
            運算模式 (Split Mode)
          </div>
          <div className="grid grid-cols-3 gap-1">
            {(
              [
                { id: 'SPLIT', label: '分割保留' },
                { id: 'SLICE_APART', label: '切片分離' },
                { id: 'BOOLEAN_FRAGMENTS', label: '布林碎片' },
              ] as { id: SplitBodyMode; label: string }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setMode(item.id);
                  setHoveredChunkIndex(null);
                }}
                className={`py-1.5 px-1 rounded border text-[11px] font-medium transition-colors ${
                  mode === item.id
                    ? 'bg-orange-600/30 text-orange-200 border-orange-500'
                    : 'bg-slate-900 text-slate-400 border-slate-700 hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {/* 2. 目標實體清單 (選填，預設為當前實體) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Box className="w-3.5 h-3.5 text-amber-400" />
              目標實體 ({targetSolidFeatureIds.length || '自動'})
            </span>
          </div>
          <div className="max-h-28 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {upstreamSolids.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                尚無可分割之上游實體特徵
              </div>
            ) : (
              upstreamSolids.map((f) => {
                const checked = targetSolidFeatureIds.includes(f.id);
                return (
                  <label
                    key={f.id}
                    className={`flex items-center space-x-2 px-2 py-1 rounded cursor-pointer border text-[11px] transition-colors ${
                      checked
                        ? 'bg-amber-950/50 border-amber-500/40 text-amber-200'
                        : 'border-transparent text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTargetSolid(f.id)}
                      className="rounded border-slate-600 bg-slate-900 text-amber-500"
                    />
                    <span className="truncate">{f.name}</span>
                  </label>
                );
              })
            )}
          </div>
        </div>

        {/* 3. 切割工具清單 (基準面 / 草圖 / 曲面 / 表面) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              切割工具 ({tools.length})
            </span>
            <button
              type="button"
              onClick={handleCaptureSelectedFaces}
              className="px-2 py-0.5 rounded bg-cyan-600/30 hover:bg-cyan-600/50 text-cyan-200 border border-cyan-500/40 text-[10px]"
            >
              加入已選面
            </button>
          </div>

          <div className="flex items-center gap-1">
            <select
              aria-label="新增切割工具"
              value={selectedToolDropdownKey}
              onChange={(e) => setSelectedToolDropdownKey(e.target.value)}
              className="flex-1 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-slate-100 text-[11px] focus:outline-none focus:border-blue-500"
            >
              <option value="">-- 選擇基準面 / 草圖 / 曲面 --</option>
              {availableToolOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleAddToolFromDropdown}
              disabled={!selectedToolDropdownKey}
              className="p-1.5 rounded bg-slate-700 hover:bg-slate-600 disabled:opacity-40 text-slate-100"
              title="加入工具"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="max-h-32 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {tools.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                請點選設計樹中的基準面、草圖、曲面，或在視埠中選取平坦面...
              </div>
            ) : (
              tools.map((tool) => (
                <div
                  key={tool.id}
                  className="flex items-center justify-between px-2 py-1 rounded bg-slate-800/80 border border-slate-700 text-[11px] text-cyan-200"
                >
                  <span className="truncate pr-1">{getToolDisplayLabel(tool)}</span>
                  <button
                    type="button"
                    onClick={() => handleRemoveTool(tool.id)}
                    className="text-slate-400 hover:text-rose-400 shrink-0"
                    title="移除此切割工具"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>

          <div className="space-y-1.5 pt-1">
            <label className="flex items-center space-x-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoExtendTools}
                onChange={(e) => setAutoExtendTools(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-blue-500"
              />
              <span className="text-[11px] text-slate-300">
                自動延伸切割曲面 / 開放草圖貫穿實體
              </span>
            </label>

            <label className="flex items-center space-x-2 cursor-pointer">
              <input
                type="checkbox"
                checked={consumeCuttingSurfaces}
                onChange={(e) => setConsumeCuttingSurfaces(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900 text-blue-500"
              />
              <span className="text-[11px] text-slate-300">
                切割後消耗並隱藏工具曲面
              </span>
            </label>

            {mode !== 'SPLIT' && (
              <label className="flex items-center space-x-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mergeCoincidentInterfaces}
                  onChange={(e) => setMergeCoincidentInterfaces(e.target.checked)}
                  className="rounded border-slate-600 bg-slate-900 text-blue-500"
                />
                <span className="text-[11px] text-slate-300">
                  共用相鄰碎片介面拓撲邊界 (Conformal)
                </span>
              </label>
            )}
          </div>
        </div>

        {/* 4. 結果碎片清單 (體積統計 + 勾選保留 + 懸浮高亮) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span>結果本體 / 碎片 ({chunks.length})</span>
            {mode === 'SLICE_APART' && chunks.length > 0 && (
              <span className="text-[10px] text-emerald-400">全部切片保留</span>
            )}
          </div>

          <div className="max-h-40 overflow-y-auto rounded bg-slate-900/90 border border-slate-700/80 p-1.5 space-y-1">
            {chunks.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic p-1">
                加入切割工具或組合實體後將即時列出各碎片體積...
              </div>
            ) : (
              chunks.map((chunk) => {
                const isKept =
                  mode === 'SLICE_APART' ? true : activeKeptSet.has(chunk.index);
                const isHovered = hoveredChunkIndex === chunk.index;
                return (
                  <div
                    key={chunk.index}
                    onMouseEnter={() => setHoveredChunkIndex(chunk.index)}
                    onMouseLeave={() => setHoveredChunkIndex(null)}
                    className={`flex items-center justify-between px-2 py-1 rounded border text-[11px] transition-colors ${
                      isHovered
                        ? 'bg-orange-950/60 border-orange-400/70 text-orange-100'
                        : isKept
                        ? 'bg-slate-800/90 border-slate-700 text-slate-200'
                        : 'bg-slate-900/50 border-slate-800 text-slate-500 line-through'
                    }`}
                  >
                    <label className="flex items-center space-x-2 cursor-pointer flex-1 min-w-0">
                      <input
                        type="checkbox"
                        disabled={mode === 'SLICE_APART'}
                        checked={isKept}
                        onChange={() => toggleKeptBodyIndex(chunk.index)}
                        className="rounded border-slate-600 bg-slate-900 text-orange-500"
                      />
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0 border border-white/20"
                        style={{ backgroundColor: chunk.colorHex }}
                      />
                      <span className="truncate font-mono">
                        碎片 #{chunk.index} ({chunk.volume.toFixed(1)} mm³)
                      </span>
                    </label>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
