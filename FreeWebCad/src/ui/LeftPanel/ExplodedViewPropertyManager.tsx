/**
 * 非破壞性爆炸視圖屬性面板 (ExplodedViewPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/ExplodedViewPropertyManager.tsx
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Check, Layers, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useUIStore } from '../../store/useUIStore';
import type { ExplodeStep } from '../../types/assembly';

export const ExplodedViewPropertyManager: React.FC = () => {
  const instances = useAssemblyStore((s) => s.instances);
  const explodedViews = useAssemblyStore((s) => s.explodedViews);
  const activeExplodedViewId = useAssemblyStore((s) => s.activeExplodedViewId);
  const explodeProgress = useAssemblyStore((s) => s.explodeProgress);
  const selectedInstanceIds = useAssemblyStore((s) => s.selectedInstanceIds);
  const upsertExplodedView = useAssemblyStore((s) => s.upsertExplodedView);
  const setActiveExplodedView = useAssemblyStore((s) => s.setActiveExplodedView);
  const setExplodeProgress = useAssemblyStore((s) => s.setExplodeProgress);
  const { registerPropertyManagerCallbacks, closePropertyManager, setStatusMessage } = useUIStore();

  const [targetId, setTargetId] = useState<string>(selectedInstanceIds[0] ?? '');
  const [dxStr, setDxStr] = useState('0');
  const [dyStr, setDyStr] = useState('40');
  const [dzStr, setDzStr] = useState('0');

  const instList = Object.values(instances);
  const activeView = activeExplodedViewId ? explodedViews[activeExplodedViewId] : undefined;

  useEffect(() => {
    if (!targetId && instList.length > 0) {
      setTargetId(selectedInstanceIds[0] ?? instList[0].instanceId);
    }
  }, [targetId, instList, selectedInstanceIds]);

  const handleAddStep = () => {
    const instId = targetId || instList[0]?.instanceId;
    if (!instId) return;
    const viewId = activeView?.viewId ?? 'explode-default';
    const nextStep: ExplodeStep = {
      stepId: `step-${Date.now().toString(36)}`,
      name: `Step ${(activeView?.steps.length ?? 0) + 1}`,
      instanceIds: [instId],
      translation: {
        x: parseFloat(dxStr) || 0,
        y: parseFloat(dyStr) || 0,
        z: parseFloat(dzStr) || 0,
      },
    };
    upsertExplodedView({
      viewId,
      name: activeView?.name ?? 'Exploded View 1',
      steps: [...(activeView?.steps ?? []), nextStep],
    });
    setActiveExplodedView(viewId);
    setStatusMessage('已新增爆炸步驟 (非破壞性覆寫，不影響名義位姿)');
  };

  const handleRemoveStep = (stepId: string) => {
    if (!activeView) return;
    upsertExplodedView({
      ...activeView,
      steps: activeView.steps.filter((s) => s.stepId !== stepId),
    });
  };

  const handleClose = useCallback(() => {
    closePropertyManager();
  }, [closePropertyManager]);

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: handleClose,
      onCancel: handleClose,
    });
  }, [registerPropertyManagerCallbacks, handleClose]);

  return (
    <div
      data-testid="exploded-view-pm"
      className="flex-1 flex flex-col overflow-y-auto p-3 gap-3 text-xs text-slate-200"
    >
      <div className="flex items-center justify-between border-b border-slate-700 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-amber-400">
          <Layers className="w-4 h-4" />
          <span>爆炸視圖 (Exploded View)</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleClose}
            className="p-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
            title="確定"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleClose}
            className="p-1 rounded bg-rose-600/80 hover:bg-rose-500 text-white"
            title="關閉"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Progress Slider */}
      <div className="p-2 rounded bg-slate-900/70 border border-slate-700/80 space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-slate-300 font-medium">展開進度</span>
          <span data-testid="explode-progress-label" className="font-mono text-amber-300">
            {Math.round(explodeProgress * 100)}%
          </span>
        </div>
        <input
          data-testid="explode-progress-slider"
          type="range"
          min={0}
          max={100}
          value={Math.round(explodeProgress * 100)}
          onChange={(e) => setExplodeProgress(Number(e.target.value) / 100)}
          className="w-full accent-amber-400"
        />
        <div className="flex gap-1">
          <button
            type="button"
            onClick={() => setExplodeProgress(1)}
            className="flex-1 py-1 rounded bg-amber-600/30 border border-amber-500/50 text-amber-200 hover:bg-amber-600/40"
          >
            一鍵爆炸 (100%)
          </button>
          <button
            type="button"
            onClick={() => setExplodeProgress(0)}
            className="flex items-center justify-center gap-1 flex-1 py-1 rounded bg-slate-800 border border-slate-600 text-slate-200 hover:bg-slate-700"
          >
            <RotateCcw className="w-3 h-3" />
            <span>復原 (0%)</span>
          </button>
        </div>
      </div>

      {/* Add Step */}
      <div className="space-y-2 border-t border-slate-700 pt-2">
        <div className="font-semibold text-slate-300">新增爆炸步驟</div>
        <select
          value={targetId}
          onChange={(e) => setTargetId(e.target.value)}
          className="w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100"
        >
          {instList.map((inst) => (
            <option key={inst.instanceId} value={inst.instanceId}>
              {inst.name}
            </option>
          ))}
        </select>
        <div className="grid grid-cols-3 gap-1.5">
          <label className="block">
            <span className="text-slate-400">ΔX</span>
            <input
              type="number"
              value={dxStr}
              onChange={(e) => setDxStr(e.target.value)}
              className="mt-0.5 w-full px-1.5 py-1 rounded bg-slate-900 border border-slate-700"
            />
          </label>
          <label className="block">
            <span className="text-slate-400">ΔY</span>
            <input
              type="number"
              value={dyStr}
              onChange={(e) => setDyStr(e.target.value)}
              className="mt-0.5 w-full px-1.5 py-1 rounded bg-slate-900 border border-slate-700"
            />
          </label>
          <label className="block">
            <span className="text-slate-400">ΔZ</span>
            <input
              type="number"
              value={dzStr}
              onChange={(e) => setDzStr(e.target.value)}
              className="mt-0.5 w-full px-1.5 py-1 rounded bg-slate-900 border border-slate-700"
            />
          </label>
        </div>
        <button
          type="button"
          data-testid="explode-add-step-btn"
          onClick={handleAddStep}
          className="w-full flex items-center justify-center gap-1 py-1.5 rounded bg-sky-600 hover:bg-sky-500 text-white font-medium"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>加入步驟</span>
        </button>
      </div>

      {/* Step List */}
      <div className="border-t border-slate-700 pt-2 space-y-1">
        <div className="text-slate-400 font-semibold">
          步驟序列 ({activeView?.steps.length ?? 0})
        </div>
        {(activeView?.steps ?? []).map((step) => (
          <div
            key={step.stepId}
            className="flex items-center justify-between px-2 py-1 rounded bg-slate-900/70 border border-slate-700/70"
          >
            <div className="min-w-0">
              <div className="font-medium truncate">{step.name}</div>
              <div className="text-[10px] text-slate-400 font-mono">
                Δ({step.translation.x}, {step.translation.y}, {step.translation.z})
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleRemoveStep(step.stepId)}
              className="p-0.5 rounded text-rose-400 hover:bg-rose-900/60"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};
