import React from 'react';
import { ArrowUp, ArrowDown, X, Crosshair, Layers } from 'lucide-react';
import type { LoftSectionRef } from '../../../types/features';

export interface CandidateSectionItem {
  refType: 'SKETCH' | 'DATUM_POINT';
  refId: string;
  name: string;
  detail: string;
}

export interface LoftSectionOrderListProps {
  sections: LoftSectionRef[];
  candidateById: ReadonlyMap<string, CandidateSectionItem>;
  onMoveSection: (index: number, delta: -1 | 1) => void;
  onRemoveSection: (index: number) => void;
}

export const LoftSectionOrderList: React.FC<LoftSectionOrderListProps> = ({
  sections,
  candidateById,
  onMoveSection,
  onRemoveSection,
}) => {
  if (sections.length === 0) {
    return (
      <div className="text-[11px] text-slate-500 italic p-2 text-center">
        請從下方清單加入至少 2 個草圖或首尾基準點...
      </div>
    );
  }
  return (
    <>
      {sections.map((sec, idx) => {
        const info = candidateById.get(sec.refId);
        const isMiddleDatum =
          sec.refType === 'DATUM_POINT' && idx > 0 && idx < sections.length - 1;
        return (
          <div
            key={`${sec.refType}-${sec.refId}`}
            data-testid={`loft-section-row-${idx}`}
            className={`flex items-center justify-between px-2 py-1 rounded text-[11px] border ${
              isMiddleDatum
                ? 'bg-rose-950/50 border-rose-500/60 text-rose-200'
                : sec.refType === 'DATUM_POINT'
                ? 'bg-amber-950/40 border-amber-500/40 text-amber-200'
                : 'bg-slate-800 border-slate-700/80 text-blue-200'
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0 pr-1">
              <span className="w-4 h-4 rounded-full bg-slate-900 border border-slate-600 text-[10px] font-mono flex items-center justify-center shrink-0 text-slate-300">
                {idx + 1}
              </span>
              {sec.refType === 'DATUM_POINT' ? (
                <Crosshair className="w-3.5 h-3.5 text-amber-300 shrink-0" />
              ) : (
                <Layers className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              )}
              <span className="truncate font-medium">{info?.name ?? sec.refId}</span>
            </div>

            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                disabled={idx === 0}
                onClick={() => onMoveSection(idx, -1)}
                className="p-0.5 rounded hover:bg-slate-700 text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed"
                title="上移截面"
                aria-label={`上移截面 ${idx + 1}`}
              >
                <ArrowUp className="w-3 h-3" />
              </button>
              <button
                type="button"
                disabled={idx === sections.length - 1}
                onClick={() => onMoveSection(idx, 1)}
                className="p-0.5 rounded hover:bg-slate-700 text-slate-300 disabled:opacity-30 disabled:cursor-not-allowed"
                title="下移截面"
                aria-label={`下移截面 ${idx + 1}`}
              >
                <ArrowDown className="w-3 h-3" />
              </button>
              <button
                type="button"
                onClick={() => onRemoveSection(idx)}
                className="p-0.5 rounded hover:bg-rose-900/60 text-slate-400 hover:text-rose-300"
                title="移除截面"
                aria-label={`移除截面 ${idx + 1}`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          </div>
        );
      })}
    </>
  );
};