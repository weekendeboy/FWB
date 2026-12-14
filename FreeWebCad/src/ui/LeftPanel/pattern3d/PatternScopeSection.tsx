/**
 * 3D 陣列/鏡射操作對象選擇區塊 (PatternScopeSection)
 * File: FreeWebCad/src/ui/LeftPanel/pattern3d/PatternScopeSection.tsx
 */

import React from 'react';
import { Layers } from 'lucide-react';
import { FeatureNode } from '../../../types/features';

export interface PatternScopeSectionProps {
  scopeMode: 'FEATURES' | 'BODY';
  setScopeMode: (mode: 'FEATURES' | 'BODY') => void;
  patternableFeatures: FeatureNode[];
  selectedSourceFeatureIds: string[];
  preselectedSourceCount?: number;
  toggleSourceFeature: (featId: string) => void;
  clearSourceFeatures?: () => void;
  selectAllSourceFeatures?: () => void;
}

export const PatternScopeSection: React.FC<PatternScopeSectionProps> = ({
  scopeMode,
  setScopeMode,
  patternableFeatures,
  selectedSourceFeatureIds,
  preselectedSourceCount = 0,
  toggleSourceFeature,
  clearSourceFeatures,
  selectAllSourceFeatures,
}) => {
  return (
    <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
      <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
        <span className="flex items-center gap-1.5">
          <Layers className="w-3.5 h-3.5 text-sky-400" />
          操作對象 (Scope & Features)
        </span>
        {scopeMode === 'FEATURES' && (
          <div className="flex items-center gap-2 text-[10px] font-normal">
            <span className="text-sky-400">{selectedSourceFeatureIds.length} 項已選</span>
            {selectAllSourceFeatures && patternableFeatures.length > 0 && (
              <button
                type="button"
                onClick={selectAllSourceFeatures}
                className="text-slate-400 hover:text-sky-300 hover:underline"
                data-testid="pattern-scope-select-all"
              >
                全選
              </button>
            )}
            {clearSourceFeatures && selectedSourceFeatureIds.length > 0 && (
              <button
                type="button"
                onClick={clearSourceFeatures}
                className="text-slate-400 hover:text-rose-400 hover:underline"
                data-testid="pattern-scope-clear"
              >
                清除
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-900 rounded border border-slate-750">
        <button
          type="button"
          onClick={() => setScopeMode('FEATURES')}
          className={`py-1 rounded text-[11px] font-medium transition-colors ${
            scopeMode === 'FEATURES'
              ? 'bg-sky-600/80 text-white'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          特徵 (Features)
        </button>
        <button
          type="button"
          onClick={() => setScopeMode('BODY')}
          className={`py-1 rounded text-[11px] font-medium transition-colors ${
            scopeMode === 'BODY'
              ? 'bg-sky-600/80 text-white'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          整個實體 (Bodies)
        </button>
      </div>

      {scopeMode === 'FEATURES' && (
        <>
          {preselectedSourceCount > 0 && selectedSourceFeatureIds.length > 0 && (
            <div className="text-[10px] text-sky-300/85 bg-sky-950/35 border border-sky-500/25 rounded px-2 py-1">
              已依特徵樹選取自動帶入 {preselectedSourceCount} 項特徵，可依需要勾選或清除。
            </div>
          )}
          <div className="max-h-28 overflow-y-auto space-y-1 rounded bg-slate-900/90 border border-slate-700/80 p-1.5">
            {patternableFeatures.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic px-1 py-1">
                尚無可選 3D 特徵，將退回對整個實體操作。
              </div>
            ) : (
              patternableFeatures.map((feat) => {
                const checked = selectedSourceFeatureIds.includes(feat.id);
                const isCut = feat.type === 'POCKET' || feat.type === 'GROOVE';
                return (
                  <label
                    key={feat.id}
                    data-testid={`pattern-source-${feat.id}`}
                    className={`flex items-center justify-between px-2 py-1 rounded cursor-pointer text-[11px] transition-colors ${
                      checked
                        ? 'bg-blue-950/70 border border-blue-500/40 text-blue-200'
                        : 'hover:bg-slate-800 text-slate-300'
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSourceFeature(feat.id)}
                        className="rounded bg-slate-900 border-slate-600 text-blue-500 focus:ring-0"
                      />
                      <span className="truncate">{feat.name}</span>
                    </span>
                    <span
                      className={`text-[9px] px-1.5 py-0.5 rounded font-mono ${
                        isCut
                          ? 'bg-rose-950/70 text-rose-300 border border-rose-500/30'
                          : 'bg-emerald-950/70 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      {isCut ? 'CUT' : 'FUSE'}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
};
