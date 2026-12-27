/**
 * 動態剖面檢視屬性面板 (SectionViewPropertyManager)
 * File: FreeWebCad/src/ui/LeftPanel/SectionViewPropertyManager.tsx
 */

import React, { useCallback, useEffect } from 'react';
import { Check, FlipHorizontal, Scissors, X } from 'lucide-react';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { useUIStore } from '../../store/useUIStore';
import type { SectionPlaneConfig } from '../../types/assembly';

const DEFAULT_PLANES: SectionPlaneConfig[] = [
  { id: 'sec-1', enabled: true, normal: { x: 0, y: 0, z: -1 }, offset: 0, flipped: false },
  { id: 'sec-2', enabled: false, normal: { x: -1, y: 0, z: 0 }, offset: 0, flipped: false },
  { id: 'sec-3', enabled: false, normal: { x: 0, y: -1, z: 0 }, offset: 0, flipped: false },
];

const PLANE_LABELS = ['剖面 1 (Front/Z)', '剖面 2 (Right/X)', '剖面 3 (Top/Y)'];

export const SectionViewPropertyManager: React.FC = () => {
  const sectionPlanes = useAssemblyStore((s) => s.sectionPlanes);
  const setSectionPlanes = useAssemblyStore((s) => s.setSectionPlanes);
  const setSectionViewActive = useUIStore((s) => s.setSectionViewActive);
  const closePropertyManager = useUIStore((s) => s.closePropertyManager);
  const registerPropertyManagerCallbacks = useUIStore((s) => s.registerPropertyManagerCallbacks);

  const planes = sectionPlanes.length === 3 ? sectionPlanes : DEFAULT_PLANES;

  useEffect(() => {
    if (sectionPlanes.length === 0) {
      setSectionPlanes(DEFAULT_PLANES);
    }
    setSectionViewActive(true);
  }, [sectionPlanes.length, setSectionPlanes, setSectionViewActive]);

  const updatePlane = useCallback(
    (idx: number, patch: Partial<SectionPlaneConfig>) => {
      const next = planes.map((p, i) => (i === idx ? { ...p, ...patch } : p));
      setSectionPlanes(next);
    },
    [planes, setSectionPlanes]
  );

  const handleConfirm = useCallback(() => {
    setSectionViewActive(planes.some((p) => p.enabled));
    closePropertyManager();
  }, [planes, setSectionViewActive, closePropertyManager]);

  const handleCancel = useCallback(() => {
    setSectionViewActive(false);
    setSectionPlanes([]);
    closePropertyManager();
  }, [setSectionViewActive, setSectionPlanes, closePropertyManager]);

  useEffect(() => {
    registerPropertyManagerCallbacks({
      onConfirm: handleConfirm,
      onCancel: handleCancel,
    });
  }, [registerPropertyManagerCallbacks, handleConfirm, handleCancel]);

  return (
    <div
      data-testid="section-view-property-manager"
      className="flex-1 flex flex-col overflow-y-auto p-3 gap-3 text-xs text-slate-200"
    >
      <div className="flex items-center justify-between border-b border-slate-700 pb-2">
        <div className="flex items-center gap-1.5 font-semibold text-amber-400">
          <Scissors className="w-4 h-4" />
          <span>動態剖面檢視 (Stencil)</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleConfirm}
            className="p-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white"
            title="確認"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="p-1 rounded bg-rose-600/80 hover:bg-rose-500 text-white"
            title="取消並關閉剖面"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {planes.map((p, idx) => (
        <section
          key={p.id}
          className={`p-2 rounded border flex flex-col gap-2 ${
            p.enabled
              ? 'bg-slate-800/80 border-amber-500/50'
              : 'bg-slate-900/50 border-slate-700/70 opacity-75'
          }`}
        >
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 cursor-pointer font-medium">
              <input
                type="checkbox"
                checked={p.enabled}
                onChange={(e) => updatePlane(idx, { enabled: e.target.checked })}
              />
              <span>{PLANE_LABELS[idx] ?? p.id}</span>
            </label>
            <button
              type="button"
              onClick={() => updatePlane(idx, { flipped: !p.flipped })}
              className="p-1 rounded bg-slate-700/70 hover:bg-slate-600 text-slate-200"
              title="反轉剖面方向"
            >
              <FlipHorizontal className="w-3 h-3" />
            </button>
          </div>
          {p.enabled && (
            <label className="flex items-center justify-between gap-2">
              <span className="text-slate-400">偏移 (mm)</span>
              <input
                type="number"
                step="1"
                value={p.offset}
                onChange={(e) =>
                  updatePlane(idx, { offset: parseFloat(e.target.value) || 0 })
                }
                className="w-24 px-2 py-1 rounded bg-slate-950 border border-slate-600 text-right font-mono"
              />
            </label>
          )}
        </section>
      ))}
    </div>
  );
};
