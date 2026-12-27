/**
 * 組合件干涉與間隙檢查對話框 (InterferenceModal)
 * File: FreeWebCad/src/ui/Dialogs/InterferenceModal.tsx
 */

import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, ShieldAlert, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useAssemblyStore } from '../../store/useAssemblyStore';
import { assemblyController } from '../../utils/assemblyController';

export const InterferenceModal: React.FC = () => {
  const activeDialog = useUIStore((s) => s.activeDialog);
  const closeDialog = useUIStore((s) => s.closeDialog);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const instances = useAssemblyStore((s) => s.instances);
  const lastReport = useAssemblyStore((s) => s.lastInterferenceReport);

  const [treatCoincidence, setTreatCoincidence] = useState(false);
  const [minClearanceStr, setMinClearanceStr] = useState('0');
  const [isRunning, setIsRunning] = useState(false);

  if (activeDialog !== 'INTERFERENCE') return null;

  const handleRun = async () => {
    setIsRunning(true);
    try {
      const minClearance = Math.max(0, parseFloat(minClearanceStr) || 0);
      const report = await assemblyController.checkInterference({
        scope: 'all',
        treatCoincidenceAsInterference: treatCoincidence,
        minClearance,
        includeMesh: true,
      });
      setStatusMessage(
        `干涉檢驗完成：${report.interferenceCount} 干涉 / ${report.touchingCount} 貼合 / 候選 ${report.broadPhaseCandidateCount} 對 (${report.elapsedMs.toFixed(1)} ms)`
      );
    } catch (err) {
      setStatusMessage(`干涉檢查失敗: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div
      data-testid="interference-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs"
    >
      <div className="w-[520px] max-h-[80vh] flex flex-col rounded-lg bg-slate-900 border border-slate-700 shadow-2xl text-slate-200 text-xs">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-700">
          <div className="flex items-center gap-2 font-semibold text-sm text-rose-300">
            <ShieldAlert className="w-4 h-4" />
            <span>干涉與間隙檢查 (Sandbox OCCT)</span>
          </div>
          <button
            type="button"
            onClick={closeDialog}
            className="p-1 rounded hover:bg-slate-800 text-slate-400 hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Options */}
        <div className="p-4 border-b border-slate-800 flex flex-col gap-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={treatCoincidence}
              onChange={(e) => setTreatCoincidence(e.target.checked)}
            />
            <span>將重合／貼合接觸視為干涉 (Treat Coincidence as Interference)</span>
          </label>
          <div className="flex items-center justify-between">
            <span className="text-slate-300">最小安全間隙檢查 (mm，0 為僅查干涉)</span>
            <input
              type="number"
              min="0"
              step="0.5"
              value={minClearanceStr}
              onChange={(e) => setMinClearanceStr(e.target.value)}
              className="w-24 px-2 py-1 rounded bg-slate-950 border border-slate-700 text-right font-mono"
            />
          </div>
          <button
            type="button"
            data-testid="interference-run-btn"
            disabled={isRunning}
            onClick={() => {
              void handleRun();
            }}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-medium"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{isRunning ? '沙盒運算中...' : '執行計算'}</span>
          </button>
        </div>

        {/* Results */}
        <div className="p-4 overflow-y-auto flex-1 space-y-2">
          {!lastReport ? (
            <div className="text-center text-slate-500 py-6">
              點擊「執行計算」以啟動雙階段 AABB+OBB → 隔離沙盒 B-Rep 精確檢驗
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-[11px] bg-slate-950/70 px-3 py-2 rounded border border-slate-800">
                <span>
                  候選配對: <b className="font-mono">{lastReport.broadPhaseCandidateCount}</b>
                </span>
                <span className="text-rose-300">
                  真實干涉: <b className="font-mono">{lastReport.interferenceCount}</b>
                </span>
                <span className="text-amber-300">
                  貼合接觸: <b className="font-mono">{lastReport.touchingCount}</b>
                </span>
                <span className="text-slate-400 font-mono">
                  {lastReport.elapsedMs.toFixed(0)} ms
                </span>
              </div>

              {lastReport.pairs.length === 0 ? (
                <div className="flex items-center justify-center gap-1.5 text-emerald-400 py-4">
                  <CheckCircle2 className="w-4 h-4" />
                  <span>未偵測到任何干涉或相鄰接觸</span>
                </div>
              ) : (
                lastReport.pairs.map((p, idx) => {
                  const n1 = instances[p.instance1Id]?.name ?? p.instance1Id;
                  const n2 = instances[p.instance2Id]?.name ?? p.instance2Id;
                  const badge =
                    p.classification === 'INTERFERENCE'
                      ? 'bg-rose-900/70 text-rose-200 border-rose-600/50'
                      : p.classification === 'TOUCHING'
                      ? 'bg-amber-900/60 text-amber-200 border-amber-600/50'
                      : p.classification === 'TIMEOUT_FALLBACK'
                      ? 'bg-purple-900/60 text-purple-200 border-purple-600/50'
                      : 'bg-emerald-950/50 text-emerald-300 border-emerald-700/50';
                  return (
                    <div
                      key={`${p.instance1Id}-${p.instance2Id}-${idx}`}
                      className={`p-2 rounded border ${badge} flex flex-col gap-0.5`}
                    >
                      <div className="flex items-center justify-between font-medium">
                        <span className="flex items-center gap-1 truncate">
                          {p.classification === 'INTERFERENCE' && (
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          )}
                          {n1} ⇄ {n2}
                        </span>
                        <span className="font-mono text-[10px] shrink-0">
                          {p.classification}
                        </span>
                      </div>
                      <div className="text-[11px] opacity-90 font-mono flex gap-3">
                        {p.volumeMm3 > 0 && <span>體積: {p.volumeMm3.toFixed(3)} mm³</span>}
                        {p.clearanceMm !== undefined && (
                          <span>間隙: {p.clearanceMm.toFixed(4)} mm</span>
                        )}
                        {p.degradedNote && <span className="truncate">{p.degradedNote}</span>}
                      </div>
                    </div>
                  );
                })
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
