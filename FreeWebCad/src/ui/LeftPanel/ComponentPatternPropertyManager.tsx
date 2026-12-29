/**
 * 組件陣列屬性面板 (ComponentPatternPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/ComponentPatternPropertyManager.tsx
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Check, Grid3x3, Trash2, X } from 'lucide-react';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useUIStore } from '../../store/useUIStore';
import type { ComponentPatternType } from '../../types/assembly';
import { assemblyController } from '../../utils/assemblyController';

export const ComponentPatternPropertyManager: React.FC = () => {
  const instances = useAssemblyStore((s) => s.instances);
  const patterns = useAssemblyStore((s) => s.patterns);
  const selectedInstanceIds = useAssemblyStore((s) => s.selectedInstanceIds);
  const removePattern = useAssemblyStore((s) => s.removePattern);
  const { registerPropertyManagerCallbacks, closePropertyManager, setStatusMessage } = useUIStore();

  const [patternType, setPatternType] = useState<ComponentPatternType>('LINEAR');
  const [name, setName] = useState('Pattern1');
  const [seedId, setSeedId] = useState<string>(selectedInstanceIds[0] ?? '');
  const [countStr, setCountStr] = useState('3');
  const [spacingStr, setSpacingStr] = useState('30');
  const [angleStr, setAngleStr] = useState('90');
  const [equalSpacing, setEqualSpacing] = useState(true);
  const [skippedStr, setSkippedStr] = useState('');

  const availableSeeds = Object.values(instances).filter((i) => !i.isDrivenPatternInstance);
  const patternList = Object.values(patterns);

  useEffect(() => {
    if (!seedId && availableSeeds.length > 0) {
      setSeedId(selectedInstanceIds[0] ?? availableSeeds[0].instanceId);
    }
  }, [seedId, availableSeeds, selectedInstanceIds]);

  const handleConfirm = useCallback(() => {
    const chosenSeed = seedId || availableSeeds[0]?.instanceId;
    if (!chosenSeed) {
      setStatusMessage('請先插入至少一個零組件作為陣列種子');
      return;
    }
    const count = Math.max(2, Math.floor(parseFloat(countStr) || 2));
    const spacing = parseFloat(spacingStr) || 30;
    const angleStepDeg = parseFloat(angleStr) || 90;
    const skippedIndices = skippedStr
      .split(',')
      .map((s) => parseInt(s.trim(), 10))
      .filter((n) => Number.isFinite(n) && n > 0);

    const patternId = `pat-${Date.now().toString(36)}`;
    assemblyController.addComponentPattern({
      patternId,
      name: name.trim() || `Pattern-${patternList.length + 1}`,
      type: patternType,
      seedInstanceIds: [chosenSeed],
      skippedIndices,
      count,
      direction: { x: 1, y: 0, z: 0 },
      spacing,
      axisOrigin: { x: 0, y: 0, z: 0 },
      axisDirection: { x: 0, y: 1, z: 0 },
      equalSpacing,
      angleStepDeg,
    });
    setStatusMessage(`已建立 ${patternType} 組件陣列 (${count} 個槽位，零額外求解變數)`);
  }, [
    seedId,
    availableSeeds,
    countStr,
    spacingStr,
    angleStr,
    skippedStr,
    name,
    patternList.length,
    patternType,
    equalSpacing,
    setStatusMessage,
  ]);

  const handleCancel = useCallback(() => {
    closePropertyManager();
  }, [closePropertyManager]);

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: handleConfirm,
      onCancel: handleCancel,
    });
  }, [registerPropertyManagerCallbacks, handleConfirm, handleCancel]);

  return (
    <div
      data-testid="component-pattern-pm"
      className="flex-1 flex flex-col overflow-y-auto p-3 gap-3 text-xs text-slate-200"
    >
      <div className="flex items-center justify-between border-b border-slate-700 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-sky-400">
          <Grid3x3 className="w-4 h-4" />
          <span>組件陣列 (Component Pattern)</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="pattern-pm-confirm"
            onClick={handleConfirm}
            className="p-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
            title="建立陣列"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="p-1 rounded bg-rose-600/80 hover:bg-rose-500 text-white"
            title="關閉"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <label className="block">
          <span className="text-slate-400">名稱</span>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100"
          />
        </label>

        <div className="flex gap-1">
          {(['LINEAR', 'CIRCULAR'] as ComponentPatternType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setPatternType(t)}
              className={`flex-1 py-1 rounded border ${
                patternType === t
                  ? 'bg-sky-600/30 border-sky-400 text-sky-200'
                  : 'bg-slate-900 border-slate-700 text-slate-400'
              }`}
            >
              {t === 'LINEAR' ? '線性陣列' : '圓周陣列'}
            </button>
          ))}
        </div>

        <label className="block">
          <span className="text-slate-400">種子實例</span>
          <select
            value={seedId}
            onChange={(e) => setSeedId(e.target.value)}
            className="mt-1 w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100"
          >
            {availableSeeds.map((inst) => (
              <option key={inst.instanceId} value={inst.instanceId}>
                {inst.name}
              </option>
            ))}
          </select>
        </label>

        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-slate-400">數量</span>
            <input
              type="number"
              min={2}
              value={countStr}
              onChange={(e) => setCountStr(e.target.value)}
              className="mt-1 w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100"
            />
          </label>
          {patternType === 'LINEAR' ? (
            <label className="block">
              <span className="text-slate-400">間距 (mm)</span>
              <input
                type="number"
                value={spacingStr}
                onChange={(e) => setSpacingStr(e.target.value)}
                className="mt-1 w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100"
              />
            </label>
          ) : (
            <label className="block">
              <span className="text-slate-400">步進角 (°)</span>
              <input
                type="number"
                disabled={equalSpacing}
                value={angleStr}
                onChange={(e) => setAngleStr(e.target.value)}
                className="mt-1 w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100 disabled:opacity-50"
              />
            </label>
          )}
        </div>

        {patternType === 'CIRCULAR' && (
          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={equalSpacing}
              onChange={(e) => setEqualSpacing(e.target.checked)}
            />
            <span>360° 等距分布</span>
          </label>
        )}

        <label className="block">
          <span className="text-slate-400">跳過索引 (逗號分隔，如 2,4)</span>
          <input
            type="text"
            value={skippedStr}
            onChange={(e) => setSkippedStr(e.target.value)}
            placeholder="無"
            className="mt-1 w-full px-2 py-1 rounded bg-slate-900 border border-slate-700 text-slate-100"
          />
        </label>
      </div>

      {patternList.length > 0 && (
        <div className="border-t border-slate-700 pt-2 space-y-1">
          <div className="text-slate-400 font-semibold">現有陣列 ({patternList.length})</div>
          {patternList.map((pat) => (
            <div
              key={pat.patternId}
              className="flex items-center justify-between px-2 py-1 rounded bg-slate-900/70 border border-slate-700/70"
            >
              <span className="truncate">
                {pat.name} ({pat.type})
              </span>
              <button
                type="button"
                title="刪除陣列"
                onClick={() => removePattern(pat.patternId)}
                className="p-0.5 text-rose-400 hover:bg-rose-900/60 rounded"
              >
                <Trash2 className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
