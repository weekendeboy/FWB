/**
 * 平板專用 2D 草圖無鍵盤浮動收尾條 (SketchTouchActionBar)
 * File: FreeWebCad/src/viewport/sketchOverlay/SketchTouchActionBar.tsx
 *
 * 僅在 isTabletLayout(layoutMode) && isSketching 時渲染於視埠下方偏右，
 * 避開 ConfirmationCorner (右上)、HeadsUpViewToolbar (中上)、
 * CoordinateGizmo (左下) 與 CadNumericKeypad (右下)。
 * 所有按鈕觸控熱區 >= 44×44px。
 */

import React from 'react';
import { Check, MousePointer2, Ruler, Undo2, X } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';

export interface SketchTouchActionBarProps {
  isDrawingActive: boolean;
  onFinishDrawing: () => void;
  onCancelDrawing: () => void;
}

export const SketchTouchActionBar: React.FC<SketchTouchActionBarProps> = ({
  isDrawingActive,
  onFinishDrawing,
  onCancelDrawing,
}) => {
  const layoutMode = useUIStore((s) => s.layoutMode);
  const numericKeypad = useUIStore((s) => s.numericKeypad);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);

  const isSketching = useSketchStore((s) => s.isSketching);
  const activeTool = useSketchStore((s) => s.activeTool);
  const setActiveTool = useSketchStore((s) => s.setActiveTool);
  const undoSketch = useSketchStore((s) => s.undoSketch);

  if (!isTabletLayout(layoutMode) || !isSketching) {
    return null;
  }

  const isKeypadVisible = Boolean(numericKeypad?.isOpen && !numericKeypad.useSystemKeyboard);

  const stopEvent = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
  };

  const baseBtnClass =
    'min-w-[44px] min-h-[44px] px-2.5 flex items-center justify-center gap-1.5 rounded-lg border text-[11px] font-semibold transition-colors cursor-pointer select-none whitespace-nowrap';

  return (
    <aside
      data-testid="tablet-sketch-action-bar"
      aria-label="平板草圖快捷列"
      className={`absolute bottom-4 z-30 flex items-center gap-1.5 p-1.5 rounded-xl bg-slate-900/90 backdrop-blur-md border border-slate-700/80 shadow-2xl safe-area-pr ${
        isKeypadVisible ? 'right-[316px]' : 'right-2.5'
      }`}
      onPointerDown={stopEvent}
      onPointerUp={stopEvent}
      onPointerMove={stopEvent}
      onMouseDown={stopEvent}
      onMouseUp={stopEvent}
      onClick={stopEvent}
    >
      <button
        type="button"
        data-testid="tablet-sketch-select"
        aria-pressed={activeTool === 'SELECT' || activeTool === null}
        onClick={() => {
          setActiveTool('SELECT');
          setStatusMessage('已切換至選取工具');
        }}
        title="選取工具"
        className={`${baseBtnClass} ${
          activeTool === 'SELECT' || activeTool === null
            ? 'bg-sky-600/90 border-sky-400 text-white'
            : 'bg-slate-800/85 border-slate-700 text-slate-200 hover:bg-slate-700/85'
        }`}
      >
        <MousePointer2 className="w-4 h-4 shrink-0" />
        <span>選取</span>
      </button>

      <button
        type="button"
        data-testid="tablet-sketch-smart-dim"
        aria-pressed={activeTool === 'SMART_DIMENSION'}
        onClick={() => {
          setActiveTool('SMART_DIMENSION');
          setStatusMessage('智慧型尺寸：點選線段、圓弧或兩點標註');
        }}
        title="智慧型尺寸"
        className={`${baseBtnClass} ${
          activeTool === 'SMART_DIMENSION'
            ? 'bg-emerald-600/90 border-emerald-400 text-white'
            : 'bg-slate-800/85 border-slate-700 text-slate-200 hover:bg-slate-700/85'
        }`}
      >
        <Ruler className="w-4 h-4 shrink-0" />
        <span>尺寸</span>
      </button>

      <button
        type="button"
        data-testid="tablet-sketch-undo"
        onClick={() => {
          const undone = undoSketch();
          if (undone) {
            setStatusMessage('已復原草圖步驟');
          }
        }}
        title="復原草圖"
        aria-label="復原草圖"
        className={`${baseBtnClass} bg-slate-800/85 border-slate-700 text-slate-200 hover:bg-slate-700/85`}
      >
        <Undo2 className="w-4 h-4 shrink-0" />
        <span>復原</span>
      </button>

      {isDrawingActive && (
        <>
          <div className="w-[1px] h-7 bg-slate-700/80 mx-0.5" />
          <button
            type="button"
            data-testid="tablet-sketch-finish"
            onClick={onFinishDrawing}
            title="完成線段 (Enter)"
            className={`${baseBtnClass} bg-emerald-600/90 border-emerald-400 text-white hover:bg-emerald-500`}
          >
            <Check className="w-4 h-4 shrink-0" />
            <span>完成線段</span>
          </button>

          <button
            type="button"
            data-testid="tablet-sketch-cancel-tool"
            onClick={onCancelDrawing}
            title="取消本段 (Esc)"
            className={`${baseBtnClass} bg-rose-600/90 border-rose-400 text-white hover:bg-rose-500`}
          >
            <X className="w-4 h-4 shrink-0" />
            <span>取消本段</span>
          </button>
        </>
      )}
    </aside>
  );
};
