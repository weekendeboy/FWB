/**
 * SolidWorks 風格槽口屬性面板 (SlotPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/SlotPropertyPanel.tsx
 *
 * 支援「直槽口」、「中心點直槽口」、「圓弧槽口」與「三點圓弧槽口」4 種模式視覺化切換，
 * 包含 SolidWorks 標準綠勾/紅叉與圖解切換卡片。
 */

import React from 'react';
import { Check, X, CheckCircle2 } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';

export const StraightSlotGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    {/* 槽口外輪廓 */}
    <path
      d="M16 11 H32 A7 7 0 0 1 32 25 H16 A7 7 0 0 1 16 11 Z"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    {/* 中心導引虛線 */}
    <line x1="16" y1="18" x2="32" y2="18" strokeDasharray="2 2" className="stroke-slate-500 stroke-[1]" />
    {/* 點 1：左圓心 */}
    <circle cx="16" cy="18" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="16" y="20.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">1</text>
    {/* 點 2：右圓心 */}
    <circle cx="32" cy="18" r="3.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="32" y="20.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">2</text>
  </svg>
);

export const CenterStraightSlotGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    <path
      d="M16 11 H32 A7 7 0 0 1 32 25 H16 A7 7 0 0 1 16 11 Z"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    <line x1="16" y1="18" x2="32" y2="18" strokeDasharray="2 2" className="stroke-slate-500 stroke-[1]" />
    {/* 點 1：幾何中心 */}
    <circle cx="24" cy="18" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="24" y="20.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">1</text>
    {/* 點 2：端部圓心 */}
    <circle cx="32" cy="18" r="3.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="32" y="20.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">2</text>
  </svg>
);

export const ArcSlotGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    {/* 圓弧槽口路徑示意 */}
    <path
      d="M14 26 C16 14 32 14 34 26"
      strokeDasharray="2 2"
      className="stroke-slate-500 stroke-[1]"
    />
    <path
      d="M10 26 C12 10 36 10 38 26 A4 4 0 0 1 30 26 C28 17 20 17 18 26 A4 4 0 0 1 10 26 Z"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    {/* 點 1：圓心 */}
    <circle cx="24" cy="27" r="3" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="24" y="29.5" textAnchor="middle" className="text-[6px] fill-white font-bold select-none">1</text>
    {/* 點 2：起點 */}
    <circle cx="14" cy="26" r="3" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="14" y="28.5" textAnchor="middle" className="text-[6px] fill-slate-900 font-bold select-none">2</text>
    {/* 點 3：終點 */}
    <circle cx="34" cy="26" r="3" className="fill-emerald-400 stroke-slate-900 stroke-[1]" />
    <text x="34" y="28.5" textAnchor="middle" className="text-[6px] fill-slate-900 font-bold select-none">3</text>
  </svg>
);

export const ThreePointArcSlotGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    {/* 三點中心弧 */}
    <path
      d="M12 26 Q24 8 36 26"
      strokeDasharray="2 2"
      className="stroke-slate-500 stroke-[1]"
    />
    <path
      d="M8 26 Q24 4 40 26 A4 4 0 0 1 32 26 Q24 14 16 26 A4 4 0 0 1 8 26 Z"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    {/* 點 1：弧起點 */}
    <circle cx="12" cy="26" r="3" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="12" y="28.5" textAnchor="middle" className="text-[6px] fill-white font-bold select-none">1</text>
    {/* 點 2：弧終點 */}
    <circle cx="36" cy="26" r="3" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="36" y="28.5" textAnchor="middle" className="text-[6px] fill-slate-900 font-bold select-none">2</text>
    {/* 點 3：通過點 (決定曲率) */}
    <circle cx="24" cy="14" r="3" className="fill-emerald-400 stroke-slate-900 stroke-[1]" />
    <text x="24" y="16.5" textAnchor="middle" className="text-[6px] fill-slate-900 font-bold select-none">3</text>
  </svg>
);

export const SlotPropertyPanel: React.FC = () => {
  const { slotMode, setSlotMode, setActiveTool } = useSketchStore();
  const { setStatusMessage } = useUIStore();

  const handleSelectMode = (mode: 'STRAIGHT' | 'CENTER_STRAIGHT' | 'ARC' | '3POINT_ARC') => {
    setSlotMode(mode);
    setStatusMessage(
      mode === 'STRAIGHT'
        ? '槽口：直槽口已啟用 (點選兩端圓心後展開槽寬)'
        : mode === 'CENTER_STRAIGHT'
        ? '槽口：中心點直槽口已啟用 (點選幾何中心與端點圓心後展開槽寬)'
        : mode === 'ARC'
        ? '槽口：圓弧槽口已啟用 (點選圓心、起點與終點後展開槽寬)'
        : '槽口：三點圓弧槽口已啟用 (點選兩端點與曲率通過點後展開槽寬)'
    );
  };

  const handleDone = () => {
    setActiveTool('SELECT');
    setStatusMessage('已完成槽口工具');
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleDone}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="完成槽口工具 (Enter / ✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleDone}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="離開槽口工具 (Esc / ✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>

        <div className="font-semibold text-slate-200 text-xs">槽口 (Slot)</div>
      </div>

      <div className="p-3 space-y-4">
        {/* 槽口類型卡片群組 (Slot Type) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="text-[11px] font-semibold text-slate-300 mb-2">
            槽口類型 (Slot Type)
          </div>

          <div className="grid grid-cols-2 gap-2">
            {/* 1. 直槽口 */}
            <button
              type="button"
              onClick={() => handleSelectMode('STRAIGHT')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                slotMode === 'STRAIGHT'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <StraightSlotGraphic active={slotMode === 'STRAIGHT'} />
              <span className="mt-1.5 text-xs font-semibold">直槽口</span>
              <span className="text-[10px] text-slate-400">兩端圓心</span>
              {slotMode === 'STRAIGHT' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>

            {/* 2. 中心點直槽口 */}
            <button
              type="button"
              onClick={() => handleSelectMode('CENTER_STRAIGHT')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                slotMode === 'CENTER_STRAIGHT'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <CenterStraightSlotGraphic active={slotMode === 'CENTER_STRAIGHT'} />
              <span className="mt-1.5 text-xs font-semibold">中心點直槽口</span>
              <span className="text-[10px] text-slate-400">中心 + 端點</span>
              {slotMode === 'CENTER_STRAIGHT' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>

            {/* 3. 圓弧槽口 */}
            <button
              type="button"
              onClick={() => handleSelectMode('ARC')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                slotMode === 'ARC'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <ArcSlotGraphic active={slotMode === 'ARC'} />
              <span className="mt-1.5 text-xs font-semibold">圓弧槽口</span>
              <span className="text-[10px] text-slate-400">圓心起訖弧</span>
              {slotMode === 'ARC' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>

            {/* 4. 三點圓弧槽口 */}
            <button
              type="button"
              onClick={() => handleSelectMode('3POINT_ARC')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                slotMode === '3POINT_ARC'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <ThreePointArcSlotGraphic active={slotMode === '3POINT_ARC'} />
              <span className="mt-1.5 text-xs font-semibold">三點圓弧槽口</span>
              <span className="text-[10px] text-slate-400">三點定弧</span>
              {slotMode === '3POINT_ARC' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>
          </div>
        </div>

        {/* 幾何繪製步驟指引 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 text-[11px] space-y-1.5 text-slate-400">
          <div className="font-semibold text-slate-300">操作指引</div>
          {slotMode === 'STRAIGHT' ? (
            <ol className="list-decimal list-inside space-y-1 text-slate-300">
              <li>點選第一圓心位置</li>
              <li>移動游標並點選第二圓心位置</li>
              <li>向外拖曳以確定槽口半徑</li>
            </ol>
          ) : slotMode === 'CENTER_STRAIGHT' ? (
            <ol className="list-decimal list-inside space-y-1 text-slate-300">
              <li>點選槽口中心對稱點</li>
              <li>點選單側端點圓心</li>
              <li>向外拖曳以確定槽口半徑</li>
            </ol>
          ) : slotMode === 'ARC' ? (
            <ol className="list-decimal list-inside space-y-1 text-slate-300">
              <li>點選導引圓弧之中心點</li>
              <li>點選圓弧起點 (確定導引半徑)</li>
              <li>點選圓弧終點 (確定掃掠角)</li>
              <li>移動游標確定槽寬半徑</li>
            </ol>
          ) : (
            <ol className="list-decimal list-inside space-y-1 text-slate-300">
              <li>點選導引弧起點</li>
              <li>點選導引弧終點</li>
              <li>點選弧上任一點以確定曲率</li>
              <li>移動游標確定槽寬半徑</li>
            </ol>
          )}
        </div>
      </div>
    </div>
  );
};
