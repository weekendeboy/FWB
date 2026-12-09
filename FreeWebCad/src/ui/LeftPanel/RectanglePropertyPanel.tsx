/**
 * SolidWorks 風格矩形屬性面板 (RectanglePropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/RectanglePropertyPanel.tsx
 *
 * 支援「邊角矩形」與「中心矩形」雙模視覺化切換，包含 SolidWorks 標準綠勾/紅叉與圖解切換卡片。
 */

import React from 'react';
import { Check, X, CheckCircle2 } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';

export const CornerRectangleGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    {/* 矩形主體 */}
    <rect
      x="8"
      y="6"
      width="32"
      height="24"
      rx="2"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    {/* 點 1：左上角 */}
    <circle cx="8" cy="6" r="4" className="fill-red-500 stroke-slate-900 stroke-[1.5]" />
    <text x="8" y="9" textAnchor="middle" className="text-[7px] fill-white font-bold select-none">
      1
    </text>
    {/* 點 2：右下角 */}
    <circle cx="40" cy="30" r="4" className="fill-amber-400 stroke-slate-900 stroke-[1.5]" />
    <text x="40" y="33" textAnchor="middle" className="text-[7px] fill-slate-900 font-bold select-none">
      2
    </text>
  </svg>
);

export const CenterRectangleGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    {/* 對角建構虛線 */}
    <line
      x1="8"
      y1="6"
      x2="40"
      y2="30"
      strokeDasharray="2 2"
      className="stroke-slate-500 stroke-[1]"
    />
    <line
      x1="40"
      y1="6"
      x2="8"
      y2="30"
      strokeDasharray="2 2"
      className="stroke-slate-500 stroke-[1]"
    />
    {/* 矩形主體 */}
    <rect
      x="8"
      y="6"
      width="32"
      height="24"
      rx="2"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    {/* 點 1：中心點 */}
    <circle cx="24" cy="18" r="4" className="fill-red-500 stroke-slate-900 stroke-[1.5]" />
    <text x="24" y="21" textAnchor="middle" className="text-[7px] fill-white font-bold select-none">
      1
    </text>
    {/* 點 2：右下角 */}
    <circle cx="40" cy="30" r="4" className="fill-amber-400 stroke-slate-900 stroke-[1.5]" />
    <text x="40" y="33" textAnchor="middle" className="text-[7px] fill-slate-900 font-bold select-none">
      2
    </text>
  </svg>
);

export const ThreePointRectangleGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    <polygon
      points="8,24 34,12 40,26 14,34"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    <circle cx="8" cy="24" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="8" y="26.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">1</text>
    <circle cx="34" cy="12" r="3.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="34" y="14.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">2</text>
    <circle cx="40" cy="26" r="3.5" className="fill-emerald-400 stroke-slate-900 stroke-[1]" />
    <text x="40" y="28.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">3</text>
  </svg>
);

export const ParallelogramGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 36" fill="none" className="w-12 h-9">
    <polygon
      points="6,28 32,28 42,8 16,8"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-400 stroke-[1.5]'}
    />
    <circle cx="6" cy="28" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="6" y="30.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">1</text>
    <circle cx="32" cy="28" r="3.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="32" y="30.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">2</text>
    <circle cx="42" cy="8" r="3.5" className="fill-emerald-400 stroke-slate-900 stroke-[1]" />
    <text x="42" y="10.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">3</text>
  </svg>
);

export const RectanglePropertyPanel: React.FC = () => {
  const { rectMode, setRectMode, rectCornerRadius, setRectCornerRadius, setActiveTool } = useSketchStore();
  const { setStatusMessage } = useUIStore();

  const handleSelectMode = (mode: 'CORNER' | 'CENTER' | '3POINT' | 'PARALLELOGRAM') => {
    setRectMode(mode);
    setStatusMessage(
      mode === 'CORNER'
        ? '矩形：邊角矩形已啟用 (點擊左上與右下兩對角點)'
        : mode === 'CENTER'
        ? '矩形：中心矩形已啟用 (點擊中心點後向外拖曳確定對角點)'
        : mode === '3POINT'
        ? '矩形：三點矩形已啟用 (點擊兩點定義基準邊，第三點定義法向高度)'
        : '矩形：平行四邊形已啟用 (點擊兩點定義底邊，第三點定義斜邊位置)'
    );
  };

  const handleDone = () => {
    setActiveTool('SELECT');
    setStatusMessage('已完成矩形繪製');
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
            title="完成矩形工具 (Enter / ✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleDone}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="離開矩形工具 (Esc / ✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>

        <div className="font-semibold text-slate-200 text-xs">矩形 (Rectangle)</div>
      </div>

      <div className="p-3 space-y-4">
        {/* 矩形類型卡片群組 (Rectangle Type) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="text-[11px] font-semibold text-slate-300 mb-2">
            矩形類型 (Rectangle Type)
          </div>

          <div className="grid grid-cols-2 gap-2">
            {/* 1. 邊角矩形 */}
            <button
              type="button"
              onClick={() => handleSelectMode('CORNER')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                rectMode === 'CORNER'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <CornerRectangleGraphic active={rectMode === 'CORNER'} />
              <span className="mt-1.5 text-xs font-semibold">邊角矩形</span>
              <span className="text-[10px] text-slate-400">兩對角頂點</span>
              {rectMode === 'CORNER' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>

            {/* 2. 中心矩形 */}
            <button
              type="button"
              onClick={() => handleSelectMode('CENTER')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                rectMode === 'CENTER'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <CenterRectangleGraphic active={rectMode === 'CENTER'} />
              <span className="mt-1.5 text-xs font-semibold">中心矩形</span>
              <span className="text-[10px] text-slate-400">中心 + 對角點</span>
              {rectMode === 'CENTER' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>

            {/* 3. 三點矩形 */}
            <button
              type="button"
              onClick={() => handleSelectMode('3POINT')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                rectMode === '3POINT'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <ThreePointRectangleGraphic active={rectMode === '3POINT'} />
              <span className="mt-1.5 text-xs font-semibold">三點矩形</span>
              <span className="text-[10px] text-slate-400">底邊兩點 + 高</span>
              {rectMode === '3POINT' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>

            {/* 4. 平行四邊形 */}
            <button
              type="button"
              onClick={() => handleSelectMode('PARALLELOGRAM')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                rectMode === 'PARALLELOGRAM'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <ParallelogramGraphic active={rectMode === 'PARALLELOGRAM'} />
              <span className="mt-1.5 text-xs font-semibold">平行四邊形</span>
              <span className="text-[10px] text-slate-400">底邊兩點 + 斜點</span>
              {rectMode === 'PARALLELOGRAM' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>
          </div>
        </div>

        {/* 角隅圓角參數 (Corner Fillet Radius) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="text-[11px] font-semibold text-slate-300 mb-1.5 flex items-center justify-between">
            <span>角隅圓角半徑 (Corner Fillet)</span>
            {rectCornerRadius > 0 && (
              <span className="text-[10px] text-blue-400 font-normal">自動建立圓角矩形</span>
            )}
          </div>
          <div className="flex items-center space-x-2">
            <input
              type="number"
              min={0}
              step={0.5}
              value={rectCornerRadius}
              onChange={(e) => {
                const val = Math.max(0, parseFloat(e.target.value) || 0);
                setRectCornerRadius(val);
              }}
              className="w-full bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-200 text-xs focus:outline-none focus:border-blue-500 font-mono"
              placeholder="0 (無圓角)"
            />
            <span className="text-slate-400 text-xs shrink-0">mm</span>
          </div>
          <div className="text-[10px] text-slate-500 mt-1">
            設定大於 0 時，建立矩形將自動產生 4 段等半徑相切圓角。
          </div>
        </div>

        {/* 幾何繪製步驟提示 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 text-[11px] space-y-1.5 text-slate-400">
          <div className="font-semibold text-slate-300">操作指引</div>
          {rectMode === 'CORNER' ? (
            <ol className="list-decimal list-inside space-y-1 text-slate-300">
              <li>在草圖視埠中點選第一個角隅點</li>
              <li>移動游標預覽矩形輪廓</li>
              <li>再次點擊以建立邊角矩形</li>
            </ol>
          ) : (
            <ol className="list-decimal list-inside space-y-1 text-slate-300">
              <li>在草圖視埠中點選矩形中心位置</li>
              <li>移動游標對稱擴展矩形輪廓</li>
              <li>再次點擊以建立中心矩形</li>
            </ol>
          )}
        </div>
      </div>
    </div>
  );
};
