/**
 * 獨立可展開垂直縮放滑桿 (ExpandableZoomSlider)
 * File: FreeWebCad/src/viewport/ExpandableZoomSlider.tsx
 *
 * 規格：
 * - 預設收合為單顆 >= 44×44px 放大鏡按鈕
 * - 點擊後向上展開垂直縮放條（含 ＋／－、對數滑桿、百分比讀數、最適大小鈕）
 * - 再點一次或點擊外部自動收合
 * - 即時與滾輪／雙指縮放／Fit 同步
 */

import React, { useState, useEffect, useRef } from 'react';
import { ZoomIn, ZoomOut, Search, Maximize2, X } from 'lucide-react';
import type { ViewportController } from './ViewportController';

export interface ExpandableZoomSliderProps {
  controllerRef: React.RefObject<ViewportController | null>;
}

export const ExpandableZoomSlider: React.FC<ExpandableZoomSliderProps> = ({
  controllerRef,
}) => {
  const [expanded, setExpanded] = useState(false);
  const [zoomNorm, setZoomNorm] = useState(0.5);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    setZoomNorm(controller.getNormalizedZoom());
    const unsub = controller.subscribeZoomChange((nextT) => {
      setZoomNorm(nextT);
    });
    return unsub;
  }, [controllerRef, expanded]);

  useEffect(() => {
    if (!expanded) return;
    const handleOutside = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setExpanded(false);
      }
    };
    window.addEventListener('pointerdown', handleOutside, true);
    return () => window.removeEventListener('pointerdown', handleOutside, true);
  }, [expanded]);

  const stopEvent = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
  };

  const applyZoom = (nextT: number) => {
    const clamped = Math.max(0, Math.min(1, nextT));
    setZoomNorm(clamped);
    controllerRef.current?.setNormalizedZoom(clamped);
  };

  const handleStep = (delta: number) => {
    applyZoom(zoomNorm + delta);
  };

  const handleFit = () => {
    controllerRef.current?.zoomToFit();
    if (controllerRef.current) {
      setZoomNorm(controllerRef.current.getNormalizedZoom());
    }
  };

  const displayPercent = Math.round(25 + zoomNorm * 375);

  return (
    <div
      ref={containerRef}
      className="relative flex flex-col items-center select-none pointer-events-auto"
      onPointerDown={stopEvent}
      onMouseDown={stopEvent}
      onClick={stopEvent}
    >
      {/* 展開後的垂直縮放面板 */}
      {expanded && (
        <div
          data-testid="zoom-slider-panel"
          role="group"
          aria-label="縮放滑桿控制"
          className="absolute bottom-[54px] left-1/2 -translate-x-1/2 w-[52px] py-2 px-1 rounded-2xl bg-slate-900/95 border border-slate-600/90 shadow-2xl flex flex-col items-center gap-1.5"
        >
          <span
            data-testid="zoom-slider-readout"
            className="text-[10px] font-mono tabular-nums font-semibold text-sky-300 leading-none"
          >
            {displayPercent}%
          </span>

          <button
            type="button"
            data-testid="zoom-slider-in"
            onClick={() => handleStep(0.08)}
            aria-label="放大"
            title="放大"
            className="w-10 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 flex items-center justify-center transition-colors cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>

          {/* 垂直滑桿區域 */}
          <div className="relative h-[132px] w-10 flex items-center justify-center">
            <input
              type="range"
              data-testid="zoom-slider-input"
              aria-label="視角縮放比例"
              min={0}
              max={1}
              step={0.01}
              value={zoomNorm}
              onChange={(e) => applyZoom(parseFloat(e.target.value))}
              className="w-[120px] h-7 -rotate-90 accent-sky-400 cursor-pointer touch-none"
            />
          </div>

          <button
            type="button"
            data-testid="zoom-slider-out"
            onClick={() => handleStep(-0.08)}
            aria-label="縮小"
            title="縮小"
            className="w-10 h-10 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 flex items-center justify-center transition-colors cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>

          <button
            type="button"
            data-testid="zoom-slider-fit"
            onClick={handleFit}
            aria-label="最適大小"
            title="最適大小 (F)"
            className="w-10 h-10 rounded-xl bg-sky-900/70 hover:bg-sky-800/80 border border-sky-500/50 text-sky-200 flex items-center justify-center transition-colors cursor-pointer"
          >
            <Maximize2 className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* 預設收合的單顆 >=44×44px 放大鏡按鈕 */}
      <button
        type="button"
        data-testid="zoom-slider-toggle"
        aria-expanded={expanded}
        aria-label={expanded ? '收合縮放滑桿' : '展開縮放滑桿'}
        title={expanded ? '收合縮放滑桿' : '展開縮放滑桿'}
        onClick={() => setExpanded((prev) => !prev)}
        className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full border-2 shadow-2xl flex items-center justify-center transition-colors cursor-pointer ${
          expanded
            ? 'bg-sky-600/90 border-sky-300 text-white'
            : 'bg-slate-900/90 border-slate-600/85 text-slate-100 hover:bg-slate-800 hover:border-slate-500'
        }`}
      >
        {expanded ? <X className="w-4 h-4" /> : <Search className="w-4 h-4" />}
      </button>
    </div>
  );
};
