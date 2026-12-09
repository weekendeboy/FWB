/**
 * SolidWorks 風格圓弧屬性面板 (ArcPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/ArcPropertyPanel.tsx
 *
 * 支援「圓心弧」、「相切弧」、「三點圓弧」3 種模式視覺化切換，包含 SolidWorks 標準綠勾/紅叉與圖解切換卡片。
 */

import React from 'react';
import { Check, X, CheckCircle2 } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';

export const CenterArcGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    {/* 圓心到兩端點之半徑虛線 */}
    <line x1="14" y1="24" x2="14" y2="8" strokeDasharray="2 2" className="stroke-slate-500 stroke-[1]" />
    <line x1="14" y1="24" x2="36" y2="24" strokeDasharray="2 2" className="stroke-slate-500 stroke-[1]" />
    {/* 圓弧路徑 (從正上方至正右方 90 度圓心弧) */}
    <path
      d="M 14 8 A 16 16 0 0 1 30 24"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    {/* 點 1: 圓心 */}
    <circle cx="14" cy="24" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="14" y="26.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">
      1
    </text>
    {/* 點 2: 起點 */}
    <circle cx="14" cy="8" r="3.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="14" y="10.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">
      2
    </text>
    {/* 點 3: 終點 */}
    <circle cx="30" cy="24" r="3.5" className="fill-emerald-400 stroke-slate-900 stroke-[1]" />
    <text x="30" y="26.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">
      3
    </text>
  </svg>
);

export const TangentArcGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    {/* 既有基準線段 */}
    <line x1="6" y1="26" x2="20" y2="26" className="stroke-slate-400 stroke-[1.5]" />
    {/* 相切銜接圓弧 */}
    <path
      d="M 20 26 C 26 26 36 22 38 10"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-blue-300 stroke-[1.5]'}
    />
    {/* 端點 1: 連接點 */}
    <circle cx="20" cy="26" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="20" y="28.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">
      1
    </text>
    {/* 端點 2: 弧端點 */}
    <circle cx="38" cy="10" r="3.5" className="fill-emerald-400 stroke-slate-900 stroke-[1]" />
    <text x="38" y="12.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">
      2
    </text>
  </svg>
);

export const ThreePointArcGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    {/* 三點圓弧路徑 */}
    <path
      d="M 8 26 A 20 20 0 0 1 40 26"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    {/* 點 1: 起點 */}
    <circle cx="8" cy="26" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="8" y="28.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">
      1
    </text>
    {/* 點 2: 終點 */}
    <circle cx="40" cy="26" r="3.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="40" y="28.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">
      2
    </text>
    {/* 點 3: 弧上點 */}
    <circle cx="24" cy="12" r="3.5" className="fill-emerald-400 stroke-slate-900 stroke-[1]" />
    <text x="24" y="14.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">
      3
    </text>
  </svg>
);

export const ArcPropertyPanel: React.FC = () => {
  const { arcMode, setArcMode, setActiveTool } = useSketchStore();
  const { setLeftPanelMode } = useUIStore();

  const handleConfirm = () => {
    setActiveTool('SELECT');
    setLeftPanelMode('FEATURE_MANAGER');
  };

  const handleCancel = () => {
    setActiveTool('SELECT');
    setLeftPanelMode('FEATURE_MANAGER');
  };

  const handleSelectMode = (mode: '3POINT' | 'CENTER' | 'TANGENT') => {
    setArcMode(mode);
    setActiveTool('ARC');
    if (mode === 'CENTER') {
      useUIStore.getState().setStatusMessage('圓心弧：點選圓心，接著點選起點與終點 (Center Point Arc)');
    } else if (mode === 'TANGENT') {
      useUIStore.getState().setStatusMessage('相切弧：點選既有線段或圓弧端點以建立相切弧 (Tangent Arc)');
    } else {
      useUIStore.getState().setStatusMessage('三點圓弧：點選起點、終點與圓弧上一點 (3-Point Arc)');
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-850 select-none overflow-y-auto">
      {/* 頂部標題與確認/取消 (SolidWorks Confirmation Corner) */}
      <div className="flex items-center justify-between p-2.5 bg-slate-800 border-b border-slate-700">
        <div className="flex items-center space-x-1">
          <button
            type="button"
            onClick={handleConfirm}
            className="p-1 rounded hover:bg-emerald-600/30 text-emerald-400 hover:text-emerald-300 transition-colors"
            title="確定 (Enter)"
          >
            <Check className="w-4 h-4 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            className="p-1 rounded hover:bg-rose-600/30 text-rose-400 hover:text-rose-300 transition-colors"
            title="取消 (Esc)"
          >
            <X className="w-4 h-4 stroke-[2.5]" />
          </button>
        </div>

        <div className="font-semibold text-slate-200 text-xs">圓弧 (Arc)</div>
      </div>

      <div className="p-3 space-y-4">
        {/* 圓弧類型卡片群組 (Arc Type) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="text-[11px] font-semibold text-slate-300 mb-2">
            圓弧類型 (Arc Type)
          </div>

          <div className="grid grid-cols-1 gap-2">
            {/* 1. 圓心弧 (Center Point Arc) */}
            <button
              type="button"
              onClick={() => handleSelectMode('CENTER')}
              className={`flex items-center p-2 rounded-lg border text-left transition-all relative ${
                arcMode === 'CENTER'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <CenterArcGraphic active={arcMode === 'CENTER'} />
              <div className="ml-3 flex-1">
                <div className="text-xs font-semibold">圓心弧 (Center Point Arc)</div>
                <div className="text-[10px] text-slate-400 mt-0.5">點 1 圓心，點 2 起點，點 3 終點</div>
              </div>
              {arcMode === 'CENTER' && (
                <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0 mr-1" />
              )}
            </button>

            {/* 2. 相切弧 (Tangent Arc) */}
            <button
              type="button"
              onClick={() => handleSelectMode('TANGENT')}
              className={`flex items-center p-2 rounded-lg border text-left transition-all relative ${
                arcMode === 'TANGENT'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <TangentArcGraphic active={arcMode === 'TANGENT'} />
              <div className="ml-3 flex-1">
                <div className="text-xs font-semibold">相切弧 (Tangent Arc)</div>
                <div className="text-[10px] text-slate-400 mt-0.5">自既有端點建立平滑相切過渡弧</div>
              </div>
              {arcMode === 'TANGENT' && (
                <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0 mr-1" />
              )}
            </button>

            {/* 3. 三點圓弧 (3-Point Arc) */}
            <button
              type="button"
              onClick={() => handleSelectMode('3POINT')}
              className={`flex items-center p-2 rounded-lg border text-left transition-all relative ${
                arcMode === '3POINT'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <ThreePointArcGraphic active={arcMode === '3POINT'} />
              <div className="ml-3 flex-1">
                <div className="text-xs font-semibold">三點圓弧 (3-Point Arc)</div>
                <div className="text-[10px] text-slate-400 mt-0.5">點 1 起點，點 2 終點，點 3 弧上點</div>
              </div>
              {arcMode === '3POINT' && (
                <CheckCircle2 className="w-4 h-4 text-blue-400 shrink-0 mr-1" />
              )}
            </button>
          </div>
        </div>

        {/* 操作導引提示卡片 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/50 text-[11px] text-slate-400 space-y-1.5">
          <div className="font-semibold text-slate-300">操作提示：</div>
          <p>• 繪製圓弧後，可使用「智慧型尺寸」標註半徑 R 或圓心位置。</p>
          <p>• 若與直線相交，可施加「相切 (Tangent)」幾何約束以平滑過渡。</p>
        </div>
      </div>
    </div>
  );
};
