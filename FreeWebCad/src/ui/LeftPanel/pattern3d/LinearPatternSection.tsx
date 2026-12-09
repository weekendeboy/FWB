/**
 * 3D 線性陣列參數設定區塊 (LinearPatternSection)
 * File: FreeWebCad/src/ui/LeftPanel/pattern3d/LinearPatternSection.tsx
 */

import React from 'react';
import { ArrowUpDown, Crosshair, ChevronDown, ChevronRight } from 'lucide-react';
import { TopoSubShapeRef } from '../../../types/tnp';
import { SketchFeature } from '../../../types/features';
import { AxisPreset, PickTarget, formatSubShapeRefLabel } from './pattern3dUtils';

export interface LinearPatternSectionProps {
  // 方向 1
  linearIsReversed: boolean;
  setLinearIsReversed: (v: boolean) => void;
  linearDirPreset: AxisPreset;
  setLinearDirPreset: (p: AxisPreset) => void;
  linearDirectionRef: string | TopoSubShapeRef | null;
  setLinearDirectionRef: (ref: string | TopoSubShapeRef | null) => void;
  activePickTarget: PickTarget;
  setActivePickTarget: (target: PickTarget) => void;
  availableSketches: SketchFeature[];
  referenceSketchId: string;
  setReferenceSketchId: (id: string) => void;
  sketchLines: Array<{ sketchId: string; sketchName: string; lineId: string; isConstruction: boolean }>;
  linearSpacingExpr: string;
  setLinearSpacingExpr: (expr: string) => void;
  linearCount: number;
  setLinearCount: (count: number) => void;

  // 方向 2
  enableDirection2: boolean;
  setEnableDirection2: (v: boolean) => void;
  showDirection2Panel: boolean;
  setShowDirection2Panel: (v: boolean) => void;
  linearIsReversed2: boolean;
  setLinearIsReversed2: (v: boolean) => void;
  linearDir2Preset: AxisPreset;
  setLinearDir2Preset: (p: AxisPreset) => void;
  linearDirection2Ref: string | TopoSubShapeRef | null;
  setLinearDirection2Ref: (ref: string | TopoSubShapeRef | null) => void;
  linearSpacing2Expr: string;
  setLinearSpacing2Expr: (expr: string) => void;
  linearCount2: number;
  setLinearCount2: (count: number) => void;
}

export const LinearPatternSection: React.FC<LinearPatternSectionProps> = ({
  linearIsReversed,
  setLinearIsReversed,
  linearDirPreset,
  setLinearDirPreset,
  linearDirectionRef,
  setLinearDirectionRef,
  activePickTarget,
  setActivePickTarget,
  availableSketches,
  referenceSketchId,
  setReferenceSketchId,
  sketchLines,
  linearSpacingExpr,
  setLinearSpacingExpr,
  linearCount,
  setLinearCount,

  enableDirection2,
  setEnableDirection2,
  showDirection2Panel,
  setShowDirection2Panel,
  linearIsReversed2,
  setLinearIsReversed2,
  linearDir2Preset,
  setLinearDir2Preset,
  linearDirection2Ref,
  setLinearDirection2Ref,
  linearSpacing2Expr,
  setLinearSpacing2Expr,
  linearCount2,
  setLinearCount2,
}) => {
  return (
    <>
      <div className="space-y-2.5 border border-slate-750 rounded p-2.5 bg-slate-800/80">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold text-slate-300">
            方向 1 (Direction 1)
          </span>
          <button
            type="button"
            onClick={() => setLinearIsReversed(!linearIsReversed)}
            className={`p-1 rounded border transition-colors ${
              linearIsReversed
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
            }`}
            title="反轉方向 1"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* 預設軸向選擇 */}
        <div className="grid grid-cols-3 gap-1">
          {(['X', 'Y', 'Z'] as const).map((axis) => (
            <button
              key={axis}
              type="button"
              onClick={() => {
                setLinearDirPreset(axis);
                setLinearDirectionRef(null);
              }}
              className={`py-1 rounded text-center font-mono text-xs border transition-colors ${
                linearDirPreset === axis && !linearDirectionRef
                  ? 'bg-blue-600/40 border-blue-500 text-blue-300 font-bold'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
              }`}
            >
              {axis} 軸
            </button>
          ))}
        </div>

        {/* 自訂 3D 邊線 / 草圖線拾取框 */}
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-slate-400">
            <span>方向 1 參照 (點選 3D 邊線/草圖線)</span>
            <button
              type="button"
              onClick={() => setActivePickTarget('DIR1')}
              className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border transition-colors ${
                activePickTarget === 'DIR1'
                  ? 'bg-sky-600/30 border-sky-500 text-sky-300'
                  : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Crosshair className="w-3 h-3" />
              <span>{activePickTarget === 'DIR1' ? '拾取中' : '點選拾取'}</span>
            </button>
          </div>
          <div className="min-h-[30px] rounded bg-slate-900 border border-slate-700/80 px-2 py-1 flex items-center justify-between gap-1">
            {linearDirectionRef ? (
              <>
                <span className="text-[11px] text-blue-300 truncate">
                  {formatSubShapeRefLabel(linearDirectionRef)}
                </span>
                <button
                  type="button"
                  onClick={() => setLinearDirectionRef(null)}
                  className="text-slate-400 hover:text-rose-400 text-[10px] px-1"
                  title="清除自訂方向"
                >
                  ✕
                </button>
              </>
            ) : (
              <span className="text-[11px] text-slate-500 italic">
                使用預設 {linearDirPreset} 軸（可直接點擊視埠邊線）
              </span>
            )}
          </div>
        </div>

        {/* 可選草圖參考線快速下拉 */}
        {availableSketches.length > 0 && (
          <div className="grid grid-cols-2 gap-1.5">
            <select
              value={referenceSketchId}
              onChange={(e) => setReferenceSketchId(e.target.value)}
              className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[10px] text-slate-300 focus:outline-none focus:border-blue-500"
              title="在視埠顯示草圖線段供點選"
            >
              <option value="">顯示參考草圖...</option>
              {availableSketches.map((sk) => (
                <option key={sk.id} value={sk.id}>
                  {sk.name}
                </option>
              ))}
            </select>
            <select
              value={typeof linearDirectionRef === 'string' ? linearDirectionRef : ''}
              onChange={(e) => setLinearDirectionRef(e.target.value || null)}
              className="bg-slate-900 border border-slate-700 rounded px-1.5 py-1 text-[10px] text-slate-300 focus:outline-none focus:border-blue-500"
              title="直接選取草圖直線作為方向 1"
            >
              <option value="">套用草圖直線...</option>
              {sketchLines.map((item) => (
                <option key={`${item.sketchId}-${item.lineId}`} value={item.lineId}>
                  {item.sketchName}: {item.lineId}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* 間距與數量 */}
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label className="text-[11px] text-slate-400">間距 (mm)</label>
            <input
              type="text"
              value={linearSpacingExpr}
              onChange={(e) => setLinearSpacingExpr(e.target.value)}
              className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500 font-mono"
            />
          </div>
          <div className="space-y-1">
            <label className="text-[11px] text-slate-400">實例數 (Count)</label>
            <input
              type="number"
              min={1}
              max={100}
              value={linearCount}
              onChange={(e) => setLinearCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
              className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500 font-mono"
            />
          </div>
        </div>
      </div>

      {/* 方向 2 (2D 矩陣折疊設定區) */}
      <div className="border border-slate-750 rounded bg-slate-800/80">
        <div className="flex items-center justify-between px-2.5 py-2">
          <label className="flex items-center space-x-2 text-[11px] font-semibold text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={enableDirection2}
              onChange={(e) => {
                const next = e.target.checked;
                setEnableDirection2(next);
                setShowDirection2Panel(next);
                if (!next && activePickTarget === 'DIR2') {
                  setActivePickTarget('DIR1');
                }
              }}
              className="rounded bg-slate-900 border-slate-700 text-blue-500 focus:ring-0"
            />
            <span>方向 2 (Direction 2)</span>
          </label>
          <button
            type="button"
            onClick={() => setShowDirection2Panel(!showDirection2Panel)}
            className="text-slate-400 hover:text-slate-200 p-0.5"
            aria-label="展開或折疊方向 2"
          >
            {showDirection2Panel ? (
              <ChevronDown className="w-4 h-4" />
            ) : (
              <ChevronRight className="w-4 h-4" />
            )}
          </button>
        </div>

        {showDirection2Panel && enableDirection2 && (
          <div className="px-2.5 pb-2.5 pt-1 border-t border-slate-750/70 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-400">方向 2 基準軸</span>
              <button
                type="button"
                onClick={() => setLinearIsReversed2(!linearIsReversed2)}
                className={`p-1 rounded border transition-colors ${
                  linearIsReversed2
                    ? 'bg-blue-600 border-blue-500 text-white'
                    : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                }`}
                title="反轉方向 2"
              >
                <ArrowUpDown className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {(['X', 'Y', 'Z'] as const).map((axis) => (
                <button
                  key={axis}
                  type="button"
                  onClick={() => {
                    setLinearDir2Preset(axis);
                    setLinearDirection2Ref(null);
                  }}
                  className={`py-1 rounded text-center font-mono text-xs border transition-colors ${
                    linearDir2Preset === axis && !linearDirection2Ref
                      ? 'bg-indigo-600/40 border-indigo-500 text-indigo-300 font-bold'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
                  }`}
                >
                  {axis} 軸
                </button>
              ))}
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-slate-400">
                <span>方向 2 參照邊線</span>
                <button
                  type="button"
                  onClick={() => setActivePickTarget('DIR2')}
                  className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border transition-colors ${
                    activePickTarget === 'DIR2'
                      ? 'bg-indigo-600/30 border-indigo-500 text-indigo-300'
                      : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Crosshair className="w-3 h-3" />
                  <span>{activePickTarget === 'DIR2' ? '拾取中' : '點選拾取'}</span>
                </button>
              </div>
              <div className="min-h-[28px] rounded bg-slate-900 border border-slate-700/80 px-2 py-1 flex items-center justify-between gap-1">
                {linearDirection2Ref ? (
                  <>
                    <span className="text-[11px] text-indigo-300 truncate">
                      {formatSubShapeRefLabel(linearDirection2Ref)}
                    </span>
                    <button
                      type="button"
                      onClick={() => setLinearDirection2Ref(null)}
                      className="text-slate-400 hover:text-rose-400 text-[10px] px-1"
                      title="清除方向 2 參照"
                    >
                      ✕
                    </button>
                  </>
                ) : (
                  <span className="text-[11px] text-slate-500 italic">
                    使用預設 {linearDir2Preset} 軸
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">間距 2 (mm)</label>
                <input
                  type="text"
                  value={linearSpacing2Expr}
                  onChange={(e) => setLinearSpacing2Expr(e.target.value)}
                  className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500 font-mono"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">實例數 2</label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={linearCount2}
                  onChange={(e) =>
                    setLinearCount2(Math.max(1, parseInt(e.target.value, 10) || 1))
                  }
                  className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500 font-mono"
                />
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
};
