/**
 * SolidWorks 風格正多邊形屬性面板 (PolygonPropertyPanel)
 * File: FreeWebCad/src/ui/LeftPanel/PolygonPropertyPanel.tsx
 *
 * 規格說明：
 * 1. 邊數輸入框 (3～32)。
 * 2. 內切圓 (Inscribed) / 外接圓 (Circumscribed) 切換卡片。
 * 3. SolidWorks 綠勾 ✓ (Enter) 確認、紅叉 ✗ (Esc) 取消。
 */

import React, { useEffect, useRef } from 'react';
import { Check, X, Hexagon, CheckCircle2 } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';

export const InscribedPolygonGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 40" fill="none" className="w-12 h-10">
    {/* 虛線內切圓 */}
    <circle
      cx="24"
      cy="20"
      r="13"
      strokeDasharray="2 2"
      className={active ? 'stroke-blue-400 stroke-[1.2]' : 'stroke-slate-500 stroke-[1]'}
    />
    {/* 外圍六邊形 */}
    <polygon
      points="24,5 37,12.5 37,27.5 24,35 11,27.5 11,12.5"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-300 stroke-[1.5]'}
    />
    {/* 中心點 1 */}
    <circle cx="24" cy="20" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="24" y="22.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">
      1
    </text>
    {/* 邊切點 2 */}
    <circle cx="24" cy="7" r="3.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="24" y="9.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">
      2
    </text>
  </svg>
);

export const CircumscribedPolygonGraphic: React.FC<{ active?: boolean }> = ({ active }) => (
  <svg viewBox="0 0 48 40" fill="none" className="w-12 h-10">
    {/* 虛線外接圓 */}
    <circle
      cx="24"
      cy="20"
      r="16"
      strokeDasharray="2 2"
      className={active ? 'stroke-blue-400 stroke-[1.2]' : 'stroke-slate-500 stroke-[1]'}
    />
    {/* 內部六邊形 */}
    <polygon
      points="24,4 37.8,12 37.8,28 24,36 10.2,28 10.2,12"
      className={active ? 'stroke-blue-400 stroke-[2]' : 'stroke-slate-300 stroke-[1.5]'}
    />
    {/* 中心點 1 */}
    <circle cx="24" cy="20" r="3.5" className="fill-red-500 stroke-slate-900 stroke-[1]" />
    <text x="24" y="22.5" textAnchor="middle" className="text-[6.5px] fill-white font-bold select-none">
      1
    </text>
    {/* 頂點 2 */}
    <circle cx="24" cy="4" r="3.5" className="fill-amber-400 stroke-slate-900 stroke-[1]" />
    <text x="24" y="6.5" textAnchor="middle" className="text-[6.5px] fill-slate-900 font-bold select-none">
      2
    </text>
  </svg>
);

export const PolygonPropertyPanel: React.FC = () => {
  const {
    polygonSides,
    setPolygonSides,
    polygonMode,
    setPolygonMode,
    setActiveTool,
  } = useSketchStore();

  const { setStatusMessage, registerSecondaryToolCallbacks } = useUIStore();

  const doneRef = useRef<() => void>(() => {});

  // 註冊次級工具回呼至 ConfirmationCorner (P13-NAV-05)
  useEffect(() => {
    registerSecondaryToolCallbacks({
      onConfirm: () => {
        doneRef.current();
      },
      onCancel: () => {
        doneRef.current();
      },
    });
    return () => {
      registerSecondaryToolCallbacks(null);
    };
  }, [registerSecondaryToolCallbacks]);

  // 鍵盤快捷鍵 (使用穩定依賴陣列避免抖動 - P13-SYNTAX-05)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        doneRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleDone = () => {
    setActiveTool('SELECT');
    setStatusMessage('已離開正多邊形工具');
  };

  doneRef.current = handleDone;

  return (
    <div className="flex-1 flex flex-col h-full bg-slate-850 text-slate-200 select-none font-sans text-xs overflow-y-auto">
      {/* SolidWorks 經典綠勾 ✓ / 紅叉 ✗ 控制列 */}
      <div className="flex items-center justify-between px-3 py-2 bg-slate-900 border-b border-slate-750">
        <div className="flex items-center space-x-1.5">
          <button
            type="button"
            onClick={handleDone}
            className="w-7 h-7 flex items-center justify-center rounded bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
            title="完成多邊形 (Enter / ✓)"
          >
            <Check className="w-5 h-5 stroke-[2.5]" />
          </button>
          <button
            type="button"
            onClick={handleDone}
            className="w-7 h-7 flex items-center justify-center rounded bg-rose-600 hover:bg-rose-500 text-white shadow transition-colors"
            title="離開工具 (Esc / ✗)"
          >
            <X className="w-5 h-5 stroke-[2.5]" />
          </button>
        </div>
        <div className="font-semibold text-slate-200 text-xs">正多邊形 (Polygon)</div>
      </div>

      <div className="p-3 space-y-4">
        {/* 邊數設定 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-slate-300">
            <span className="flex items-center gap-1.5">
              <Hexagon className="w-3.5 h-3.5 text-blue-400" />
              多邊形邊數 (Number of Sides)
            </span>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="number"
              step="1"
              min="3"
              max="32"
              value={polygonSides}
              onChange={(e) =>
                setPolygonSides(Math.max(3, Math.min(32, parseInt(e.target.value, 10) || 3)))
              }
              className="flex-1 bg-slate-900 border border-slate-700 rounded px-2.5 py-1 text-slate-100 font-mono text-xs focus:outline-none focus:border-blue-500"
            />
            <span className="text-slate-400 font-mono text-[11px]">邊 (3~32)</span>
          </div>
        </div>

        {/* 圓類型卡片 (Inscribed vs Circumscribed) */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80">
          <div className="text-[11px] font-semibold text-slate-300 mb-2">
            基準圓類型 (Reference Circle)
          </div>

          <div className="grid grid-cols-2 gap-2">
            {/* 1. 內切圓 */}
            <button
              type="button"
              onClick={() => setPolygonMode('INSCRIBED')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                polygonMode === 'INSCRIBED'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <InscribedPolygonGraphic active={polygonMode === 'INSCRIBED'} />
              <span className="mt-1.5 text-xs font-semibold">內切圓</span>
              <span className="text-[10px] text-slate-400">邊線切點半徑</span>
              {polygonMode === 'INSCRIBED' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>

            {/* 2. 外接圓 */}
            <button
              type="button"
              onClick={() => setPolygonMode('CIRCUMSCRIBED')}
              className={`flex flex-col items-center justify-center p-2 rounded-lg border text-center transition-all relative ${
                polygonMode === 'CIRCUMSCRIBED'
                  ? 'bg-blue-950/60 border-blue-500 text-white shadow-md shadow-blue-500/20 ring-1 ring-blue-500/50'
                  : 'bg-slate-900/60 border-slate-750 text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 hover:border-slate-600'
              }`}
            >
              <CircumscribedPolygonGraphic active={polygonMode === 'CIRCUMSCRIBED'} />
              <span className="mt-1.5 text-xs font-semibold">外接圓</span>
              <span className="text-[10px] text-slate-400">頂點外接半徑</span>
              {polygonMode === 'CIRCUMSCRIBED' && (
                <CheckCircle2 className="w-3.5 h-3.5 text-blue-400 absolute top-1.5 right-1.5" />
              )}
            </button>
          </div>
        </div>

        {/* 操作指引 */}
        <div className="border border-slate-750 rounded p-2.5 bg-slate-800/80 text-[11px] space-y-1.5 text-slate-400">
          <div className="font-semibold text-slate-300">操作指引</div>
          <ol className="list-decimal list-inside space-y-1 text-slate-300">
            <li>在草圖視埠中單擊以確定多邊形中心點</li>
            <li>移動滑鼠向外拖曳調整多邊形半徑與角度</li>
            <li>再次單擊以建立具有首尾閉合幾何約束的正多邊形</li>
          </ol>
        </div>
      </div>
    </div>
  );
};
