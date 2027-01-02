/**
 * 3D 非阻斷式幾何測量懸浮面板 (MeasurePanel)
 * File: FreeWebCad/src/ui/Dialogs/MeasurePanel.tsx
 *
 * 當 activeDialog === 'MEASURE' 時渲染於視埠右上側，不覆蓋 3D 模型中央，
 * 讓使用者可直接點選 1～2 個實體面、邊線、頂點或基準面即時計算面積、間距與夾角。
 */

import React, { useMemo } from 'react';
import { Ruler, Trash2, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { computeMeasureSummary, useMeasureStore } from '../../store/useMeasureStore';

export const MeasurePanel: React.FC = () => {
  const activeDialog = useUIStore((s) => s.activeDialog);
  const closeDialog = useUIStore((s) => s.closeDialog);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const targets = useMeasureStore((s) => s.targets);
  const clearMeasureTargets = useMeasureStore((s) => s.clearMeasureTargets);
  const removeMeasureTarget = useMeasureStore((s) => s.removeMeasureTarget);

  const summary = useMemo(() => computeMeasureSummary(targets), [targets]);

  if (activeDialog !== 'MEASURE') return null;

  const stopEvent = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
  };

  const handleClose = () => {
    clearMeasureTargets();
    closeDialog();
    setStatusMessage('已關閉測量工具');
  };

  return (
    <aside
      data-testid="measure-panel"
      aria-label="幾何測量工具"
      onPointerDown={stopEvent}
      onPointerUp={stopEvent}
      onClick={stopEvent}
      className="fixed top-[108px] right-3 z-40 w-[min(320px,calc(100vw-24px))] rounded-xl border border-sky-500/50 bg-slate-900/95 text-slate-100 shadow-2xl backdrop-blur-sm overflow-hidden"
    >
      <div className="flex items-center justify-between px-3 py-2 bg-slate-800/95 border-b border-slate-700">
        <div className="flex items-center gap-2">
          <Ruler className="w-4 h-4 text-sky-400 shrink-0" />
          <span className="text-xs font-semibold text-white">測量工具 (Measure)</span>
        </div>
        <div className="flex items-center gap-1">
          {targets.length > 0 && (
            <button
              type="button"
              data-testid="measure-clear-btn"
              onClick={() => {
                clearMeasureTargets();
                setStatusMessage('已清除測量選取，請重新點選幾何面、邊線或頂點');
              }}
              title="清除選取"
              className="min-w-[32px] min-h-[32px] px-1.5 rounded hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            data-testid="measure-close-btn"
            onClick={handleClose}
            aria-label="關閉測量工具"
            className="min-w-[32px] min-h-[32px] rounded hover:bg-slate-700 text-slate-300 hover:text-white flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="p-3 space-y-2.5 text-xs">
        {targets.length === 0 ? (
          <p className="text-[11px] text-slate-400 leading-relaxed">
            請直接點選 3D 模型上的平坦表面、邊線、頂點或基準面。點選 2 個面時將自動計算平行法向間距與夾角。
          </p>
        ) : (
          <>
            <div className="space-y-1">
              {targets.map((t, idx) => (
                <div
                  key={t.id}
                  data-testid={`measure-target-${idx}`}
                  className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg bg-slate-800/80 border border-slate-700/80"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-sky-300 truncate">
                      {idx + 1}. {t.label}
                    </div>
                    <div className="text-[10px] font-mono text-slate-400">
                      ({t.point.x.toFixed(2)}, {t.point.y.toFixed(2)}, {t.point.z.toFixed(2)})
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeMeasureTarget(t.id)}
                    aria-label={`移除目標 ${idx + 1}`}
                    className="p-1 rounded hover:bg-slate-700 text-slate-400 hover:text-rose-300 cursor-pointer shrink-0"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>

            <div
              data-testid="measure-result-box"
              className="rounded-lg bg-slate-950/90 border border-slate-700/80 p-2.5 space-y-1.5 font-mono"
            >
              {targets.length === 1 && (
                <>
                  {summary.singleArea !== undefined && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-sans text-[11px]">表面積</span>
                      <span className="text-emerald-300 font-semibold">
                        {summary.singleArea.toFixed(2)} mm²
                      </span>
                    </div>
                  )}
                  {summary.singleLength !== undefined && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-sans text-[11px]">邊線長度</span>
                      <span className="text-emerald-300 font-semibold">
                        {summary.singleLength.toFixed(2)} mm
                      </span>
                    </div>
                  )}
                  {targets[0].normal && (
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400 font-sans">法向量</span>
                      <span className="text-slate-200">
                        ({targets[0].normal.x.toFixed(2)}, {targets[0].normal.y.toFixed(2)},{' '}
                        {targets[0].normal.z.toFixed(2)})
                      </span>
                    </div>
                  )}
                  <div className="text-[10px] text-sky-400/90 font-sans pt-0.5">
                    再點選第 2 個面或點以量測距離／夾角
                  </div>
                </>
              )}

              {targets.length === 2 && (
                <>
                  {summary.parallelPlaneDistance !== undefined && (
                    <div className="flex items-center justify-between">
                      <span className="text-sky-300 font-sans text-[11px] font-semibold">
                        法向間距 (平行面)
                      </span>
                      <span
                        data-testid="measure-parallel-distance"
                        className="text-emerald-300 text-sm font-bold"
                      >
                        {summary.parallelPlaneDistance.toFixed(2)} mm
                      </span>
                    </div>
                  )}
                  {summary.pointToPlaneDistance !== undefined && (
                    <div className="flex items-center justify-between">
                      <span className="text-sky-300 font-sans text-[11px] font-semibold">
                        點至平面法向距
                      </span>
                      <span className="text-emerald-300 text-sm font-bold">
                        {summary.pointToPlaneDistance.toFixed(2)} mm
                      </span>
                    </div>
                  )}
                  {summary.distance !== undefined && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-sans text-[11px]">質心／點距</span>
                      <span data-testid="measure-distance" className="text-slate-100 font-semibold">
                        {summary.distance.toFixed(2)} mm
                      </span>
                    </div>
                  )}
                  {summary.delta && (
                    <div className="flex items-center justify-between text-[11px] text-slate-300">
                      <span className="text-slate-400 font-sans">ΔX / ΔY / ΔZ</span>
                      <span>
                        {summary.delta.x.toFixed(2)} / {summary.delta.y.toFixed(2)} /{' '}
                        {summary.delta.z.toFixed(2)}
                      </span>
                    </div>
                  )}
                  {summary.angleDeg !== undefined && (
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-sans text-[11px]">兩面夾角</span>
                      <span data-testid="measure-angle" className="text-amber-300 font-semibold">
                        {summary.angleDeg.toFixed(2)}°
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
