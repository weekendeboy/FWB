/**
 * 3D 環狀陣列參數設定區塊 (CircularPatternSection)
 * File: FreeWebCad/src/ui/LeftPanel/pattern3d/CircularPatternSection.tsx
 */

import React from 'react';
import { ArrowUpDown, Crosshair } from 'lucide-react';
import { TopoSubShapeRef } from '../../../types/tnp';
import { PickTarget, formatSubShapeRefLabel } from './pattern3dUtils';

export interface CircularPatternSectionProps {
  circularIsReversed: boolean;
  setCircularIsReversed: (v: boolean) => void;
  circularAxisRef: string;
  setCircularAxisRef: (ref: string) => void;
  circularAxisSubShapeRef: TopoSubShapeRef | null;
  setCircularAxisSubShapeRef: (ref: TopoSubShapeRef | null) => void;
  activePickTarget: PickTarget;
  setActivePickTarget: (t: PickTarget) => void;
  circularAngleExpr: string;
  setCircularAngleExpr: (expr: string) => void;
  circularCount: number;
  setCircularCount: (count: number) => void;
  circularIsEqualSpacing: boolean;
  setCircularIsEqualSpacing: (v: boolean) => void;
}

export const CircularPatternSection: React.FC<CircularPatternSectionProps> = ({
  circularIsReversed,
  setCircularIsReversed,
  circularAxisRef,
  setCircularAxisRef,
  circularAxisSubShapeRef,
  setCircularAxisSubShapeRef,
  activePickTarget,
  setActivePickTarget,
  circularAngleExpr,
  setCircularAngleExpr,
  circularCount,
  setCircularCount,
  circularIsEqualSpacing,
  setCircularIsEqualSpacing,
}) => {
  return (
    <div className="space-y-2.5 border border-slate-750 rounded p-2.5 bg-slate-800/80">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold text-slate-300">旋轉軸心與參數</span>
        <button
          type="button"
          onClick={() => setCircularIsReversed(!circularIsReversed)}
          className={`p-1 rounded border transition-colors ${
            circularIsReversed
              ? 'bg-blue-600 border-blue-500 text-white'
              : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
          }`}
          title="反轉旋轉方向"
        >
          <ArrowUpDown className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* 預設旋轉軸 */}
      <div className="grid grid-cols-3 gap-1">
        {[
          { id: 'axis-x', label: 'X 軸' },
          { id: 'axis-y', label: 'Y 軸' },
          { id: 'axis-z', label: 'Z 軸' },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setCircularAxisRef(item.id);
              setCircularAxisSubShapeRef(null);
            }}
            className={`py-1 rounded text-center font-mono text-xs border transition-colors ${
              circularAxisRef === item.id && !circularAxisSubShapeRef
                ? 'bg-blue-600/40 border-blue-500 text-blue-300 font-bold'
                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-white'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* 自訂 3D 直線邊 / 圓柱面 / 圓弧邊旋轉軸選取框 */}
      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px] text-slate-400">
          <span>自訂軸線 (3D 邊線 / 圓柱面 / 草圖線)</span>
          <button
            type="button"
            onClick={() => setActivePickTarget('CIRC_AXIS')}
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] border transition-colors ${
              activePickTarget === 'CIRC_AXIS'
                ? 'bg-sky-600/30 border-sky-500 text-sky-300'
                : 'bg-slate-900 border-slate-700 text-slate-400 hover:text-slate-200'
            }`}
          >
            <Crosshair className="w-3 h-3" />
            <span>拾取中</span>
          </button>
        </div>
        <div className="min-h-[30px] rounded bg-slate-900 border border-slate-700/80 px-2 py-1 flex items-center justify-between gap-1">
          {circularAxisSubShapeRef ? (
            <>
              <span className="text-[11px] text-blue-300 truncate">
                {formatSubShapeRefLabel(circularAxisSubShapeRef)}
              </span>
              <button
                type="button"
                onClick={() => {
                  setCircularAxisSubShapeRef(null);
                  setCircularAxisRef('axis-z');
                }}
                className="text-slate-400 hover:text-rose-400 text-[10px] px-1"
                title="清除自訂軸線"
              >
                ✕
              </button>
            </>
          ) : (
            <span className="text-[11px] text-slate-400 truncate">
              目前軸向: {formatSubShapeRefLabel(circularAxisRef)}（可點擊視埠圓柱面或邊線）
            </span>
          )}
        </div>
      </div>

      {/* 總角度 Total Angle 與實例數量 */}
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <label className="text-[11px] text-slate-400">總角度 (°)</label>
          <input
            type="text"
            value={circularAngleExpr}
            onChange={(e) => setCircularAngleExpr(e.target.value)}
            className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500 font-mono"
          />
        </div>
        <div className="space-y-1">
          <label className="text-[11px] text-slate-400">實例數 (Instances)</label>
          <input
            type="number"
            min={1}
            max={100}
            value={circularCount}
            onChange={(e) => setCircularCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
            className="w-full px-2 py-1 bg-slate-900 border border-slate-700 rounded text-xs text-slate-200 focus:outline-none focus:border-blue-500 font-mono"
          />
        </div>
      </div>

      {/* 等間距分佈 Checkbox */}
      <div className="flex items-center gap-2 pt-1">
        <input
          type="checkbox"
          id="equal-spacing-checkbox"
          checked={circularIsEqualSpacing}
          onChange={(e) => setCircularIsEqualSpacing(e.target.checked)}
          className="rounded border-slate-700 text-blue-600 focus:ring-0 focus:ring-offset-0 bg-slate-900"
        />
        <label htmlFor="equal-spacing-checkbox" className="text-[11px] text-slate-300">
          等間距分佈 (Equal Spacing)
        </label>
      </div>
    </div>
  );
};
