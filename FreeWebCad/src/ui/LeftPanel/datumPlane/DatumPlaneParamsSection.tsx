/**
 * 基準面參數輸入與計算結果呈現區塊 (DatumPlaneParamsSection)
 * File: FreeWebCad/src/ui/LeftPanel/datumPlane/DatumPlaneParamsSection.tsx
 */

import React from 'react';
import { Sliders, Compass, Split, ArrowUpDown } from 'lucide-react';
import { DatumPlaneReferenceMode } from '../../../types/features';
import { ComputedDatumPlaneResult } from '../../../utils/datumPlanes';

export interface DatumPlaneParamsSectionProps {
  referenceMode: DatumPlaneReferenceMode;
  offsetExpr: string;
  setOffsetExpr: (expr: string) => void;
  parsedOffsetResult: { success: boolean; value: number; error?: string };
  parsedOffset: number;
  angleExpr: string;
  setAngleExpr: (expr: string) => void;
  parsedAngleResult: { success: boolean; value: number; error?: string };
  parsedAngle: number;
  isReversed: boolean;
  setIsReversed: (v: boolean) => void;
  computedResult: ComputedDatumPlaneResult;
}

export const DatumPlaneParamsSection: React.FC<DatumPlaneParamsSectionProps> = ({
  referenceMode,
  offsetExpr,
  setOffsetExpr,
  parsedOffsetResult,
  parsedOffset,
  angleExpr,
  setAngleExpr,
  parsedAngleResult,
  parsedAngle,
  isReversed,
  setIsReversed,
  computedResult,
}) => {
  return (
    <>
      {/* 參數輸入群：平移模式之偏移距離 */}
      {referenceMode === 'OFFSET' && (
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Sliders className="w-3.5 h-3.5 text-sky-400" />
              偏移距離 (Offset Distance)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed(!isReversed)}
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                isReversed
                  ? 'bg-amber-500/30 text-amber-300 border border-amber-500/50'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
              title="反轉偏移方向"
            >
              <ArrowUpDown className="w-3 h-3" />
              <span>反轉方向</span>
            </button>
          </div>

          <div className="space-y-1">
            <div className="relative flex items-center">
              <input
                type="text"
                data-testid="datum-offset-input"
                value={offsetExpr}
                onChange={(e) => setOffsetExpr(e.target.value)}
                className={`w-full bg-slate-900 border rounded px-2.5 py-1 text-slate-200 text-xs pr-10 focus:outline-none ${
                  parsedOffsetResult.success
                    ? 'border-slate-700 focus:border-sky-500'
                    : 'border-rose-500 focus:border-rose-400'
                }`}
                placeholder="20"
                title="輸入偏移距離或算式 (支援 mm, in, 全域變數)"
              />
              <span className="absolute right-2 text-[10px] text-slate-500 font-mono pointer-events-none">
                mm
              </span>
            </div>

            <div className="text-[10px] text-slate-400 flex items-center justify-between px-0.5">
              <span>
                {parsedOffsetResult.success
                  ? `= ${parsedOffset.toFixed(2)} mm`
                  : parsedOffsetResult.error || '無效算式'}
              </span>
              {isReversed && (
                <span className="text-amber-400 font-medium">(反向偏移)</span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 參數輸入群：旋轉模式之旋轉夾角 */}
      {referenceMode === 'ANGLE' && (
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-3">
          <div className="text-[11px] font-semibold text-slate-300 flex items-center justify-between">
            <span className="flex items-center gap-1.5">
              <Compass className="w-3.5 h-3.5 text-amber-400" />
              旋轉夾角 (Angle)
            </span>
            <button
              type="button"
              onClick={() => setIsReversed(!isReversed)}
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] transition-colors ${
                isReversed
                  ? 'bg-amber-500/30 text-amber-300 border border-amber-500/50'
                  : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
              }`}
              title="反轉旋轉方向"
            >
              <ArrowUpDown className="w-3 h-3" />
              <span>反轉方向</span>
            </button>
          </div>

          <div className="space-y-1">
            <div className="relative flex items-center">
              <input
                type="text"
                data-testid="datum-angle-input"
                value={angleExpr}
                onChange={(e) => setAngleExpr(e.target.value)}
                className={`w-full bg-slate-900 border rounded px-2.5 py-1 text-slate-200 text-xs pr-10 focus:outline-none ${
                  parsedAngleResult.success
                    ? 'border-slate-700 focus:border-amber-500'
                    : 'border-rose-500 focus:border-rose-400'
                }`}
                placeholder="45"
                title="輸入旋轉角度或算式 (支援 deg, rad, 全域變數)"
              />
              <span className="absolute right-2 text-[10px] text-slate-500 font-mono pointer-events-none">
                deg
              </span>
            </div>

            <div className="text-[10px] text-slate-400 flex items-center justify-between px-0.5">
              <span>
                {parsedAngleResult.success
                  ? `= ${parsedAngle.toFixed(2)}°`
                  : parsedAngleResult.error || '無效算式'}
              </span>
              {isReversed && (
                <span className="text-amber-400 font-medium">(反向旋轉)</span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 參數輸入群：中性面模式之反向法向開關 */}
      {referenceMode === 'MIDPLANE' && (
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 flex items-center justify-between">
          <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Split className="w-3.5 h-3.5 text-sky-400" />
            法向翻轉 (Flip Normal)
          </span>
          <button
            type="button"
            onClick={() => setIsReversed(!isReversed)}
            className={`flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
              isReversed
                ? 'bg-amber-500/30 text-amber-300 border border-amber-500/50'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-700/50'
            }`}
          >
            <ArrowUpDown className="w-3 h-3" />
            <span>{isReversed ? '已翻轉法向' : '正向'}</span>
          </button>
        </div>
      )}

      {/* 基準面計算結果位置與法向資訊卡 */}
      <div className="border border-slate-750/70 rounded p-2.5 bg-slate-900/50 space-y-1.5 text-[10px] text-slate-400 font-mono">
        <div className="text-slate-300 font-sans font-semibold text-[11px] flex items-center justify-between">
          <span>計算結果 (Spatial Transform)</span>
          <span className="text-[10px] text-sky-400 font-mono">
            Mode: {referenceMode}
          </span>
        </div>
        <div>
          原點: ({computedResult.position.x.toFixed(2)},{' '}
          {computedResult.position.y.toFixed(2)},{' '}
          {computedResult.position.z.toFixed(2)}) mm
        </div>
        <div>
          法向: ({computedResult.normal.x.toFixed(3)},{' '}
          {computedResult.normal.y.toFixed(3)},{' '}
          {computedResult.normal.z.toFixed(3)})
        </div>
        <div className="text-slate-500 text-[9px]">
          四元數: ({computedResult.rotation.x.toFixed(3)},{' '}
          {computedResult.rotation.y.toFixed(3)},{' '}
          {computedResult.rotation.z.toFixed(3)},{' '}
          {computedResult.rotation.w.toFixed(3)})
        </div>
      </div>
    </>
  );
};
