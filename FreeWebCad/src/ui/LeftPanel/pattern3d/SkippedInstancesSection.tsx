/**
 * 3D 陣列跳過實例設定區塊 (SkippedInstancesSection)
 * File: FreeWebCad/src/ui/LeftPanel/pattern3d/SkippedInstancesSection.tsx
 */

import React from 'react';
import { Ban, ChevronDown, ChevronRight } from 'lucide-react';
import { Pattern3DType } from './pattern3dUtils';

export interface SkippedInstancesSectionProps {
  patternType: Pattern3DType;
  showSkipPanel: boolean;
  setShowSkipPanel: (v: boolean) => void;
  parsedSkippedInstances: string[];
  skippedInstancesText: string;
  setSkippedInstancesText: (t: string) => void;
  linearCount: number;
  enableDirection2: boolean;
  linearCount2: number;
  circularCount: number;
  toggleSkippedInstanceKey: (key: string) => void;
}

export const SkippedInstancesSection: React.FC<SkippedInstancesSectionProps> = ({
  patternType,
  showSkipPanel,
  setShowSkipPanel,
  parsedSkippedInstances,
  skippedInstancesText,
  setSkippedInstancesText,
  linearCount,
  enableDirection2,
  linearCount2,
  circularCount,
  toggleSkippedInstanceKey,
}) => {
  return (
    <div className="border border-slate-750 rounded bg-slate-800/80">
      <button
        type="button"
        onClick={() => setShowSkipPanel(!showSkipPanel)}
        className="w-full flex items-center justify-between px-2.5 py-2 text-[11px] font-semibold text-slate-300 hover:bg-slate-800/60"
      >
        <span className="flex items-center gap-1.5">
          <Ban className="w-3.5 h-3.5 text-amber-400" />
          <span>跳過實例 (Skip Instances)</span>
          {parsedSkippedInstances.length > 0 && (
            <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 font-mono">
              {parsedSkippedInstances.length}
            </span>
          )}
        </span>
        {showSkipPanel ? (
          <ChevronDown className="w-4 h-4 text-slate-400" />
        ) : (
          <ChevronRight className="w-4 h-4 text-slate-400" />
        )}
      </button>

      {showSkipPanel && (
        <div className="px-2.5 pb-2.5 pt-1 border-t border-slate-750/70 space-y-2">
          <div className="space-y-1">
            <label className="text-[10px] text-slate-400">
              輸入排除索引 (格式: {patternType === 'LINEAR_PATTERN' ? '1,0; 1,1' : '1; 3'})
            </label>
            <input
              type="text"
              value={skippedInstancesText}
              onChange={(e) => setSkippedInstancesText(e.target.value)}
              placeholder={patternType === 'LINEAR_PATTERN' ? '例如 1,1; 2,0' : '例如 2; 4'}
              className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500 font-mono"
            />
          </div>

          {/* 點選式實例索引矩陣切換器 */}
          {patternType === 'LINEAR_PATTERN' && linearCount <= 8 && (enableDirection2 ? linearCount2 : 1) <= 6 && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {Array.from({ length: linearCount }).map((_, i) =>
                Array.from({ length: enableDirection2 ? linearCount2 : 1 }).map((__, j) => {
                  if (i === 0 && j === 0) return null;
                  const key = `${i},${j}`;
                  const isSkipped =
                    parsedSkippedInstances.includes(key) ||
                    (j === 0 && parsedSkippedInstances.includes(`${i}`));
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => toggleSkippedInstanceKey(key)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors ${
                        isSkipped
                          ? 'bg-rose-950/80 border-rose-500/60 text-rose-300 line-through'
                          : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-500/60'
                      }`}
                      title={isSkipped ? '點擊恢復此實例' : '點擊跳過此實例'}
                    >
                      ({key})
                    </button>
                  );
                })
              )}
            </div>
          )}

          {patternType === 'CIRCULAR_PATTERN' && circularCount <= 24 && (
            <div className="flex flex-wrap gap-1 pt-0.5">
              {Array.from({ length: Math.max(0, circularCount - 1) }).map((_, idx) => {
                const k = idx + 1;
                const key = `${k}`;
                const isSkipped =
                  parsedSkippedInstances.includes(key) ||
                  parsedSkippedInstances.includes(`${k},0`);
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => toggleSkippedInstanceKey(key)}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-mono border transition-colors ${
                      isSkipped
                        ? 'bg-rose-950/80 border-rose-500/60 text-rose-300 line-through'
                        : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-500/60'
                    }`}
                  >
                    #{k}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
