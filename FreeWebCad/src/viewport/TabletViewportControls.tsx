/**
 * 平板專用視埠浮動快捷／修飾動作條 (TabletViewportControls)
 * File: FreeWebCad/src/viewport/TabletViewportControls.tsx
 *
 * 僅在 isTabletLayout(layoutMode) && !isSketching 時渲染於視埠右下側，
 * 避開 ConfirmationCorner (右上)、HeadsUpViewToolbar (中上/左上)、
 * CoordinateGizmo (左下) 與 tablet-drawer-toggle (左上)。
 * 所有按鈕觸控熱區 >= 44×44px。
 */

import React from 'react';
import {
  BoxSelect,
  CheckSquare,
  Hand,
  Maximize2,
  PenTool,
  Redo2,
  Sparkles,
  Undo2,
} from 'lucide-react';
import { useUIStore } from '../store/useUIStore';
import { useCadStore } from '../store/useCadStore';
import { useHistoryStore } from '../store/useHistoryStore';
import { useSketchStore } from '../store/useSketchStore';
import { useAssemblyStore } from '../store/useAssemblyStore';
import { isTabletLayout, type InputPreference } from '../utils/deviceProfile';

export interface TabletViewportControlsProps {
  onZoomToFit: () => void;
}

const INPUT_PREF_ORDER: InputPreference[] = ['AUTO', 'PEN_FIRST', 'TOUCH_MODELING'];

const INPUT_PREF_LABELS: Record<InputPreference, string> = {
  AUTO: '自動',
  PEN_FIRST: '筆優先',
  TOUCH_MODELING: '觸控',
};

const INPUT_PREF_TITLES: Record<InputPreference, string> = {
  AUTO: '輸入模式：自動（點擊切換至筆優先）',
  PEN_FIRST: '輸入模式：筆優先／防掌壓（點擊切換至觸控建模）',
  TOUCH_MODELING: '輸入模式：觸控建模（點擊切換至自動）',
};

export const TabletViewportControls: React.FC<TabletViewportControlsProps> = ({
  onZoomToFit,
}) => {
  const layoutMode = useUIStore((s) => s.layoutMode);
  const inputPreference = useUIStore((s) => s.inputPreference);
  const setInputPreference = useUIStore((s) => s.setInputPreference);
  const isMultiSelectMode = useUIStore((s) => s.isMultiSelectMode);
  const toggleMultiSelectMode = useUIStore((s) => s.toggleMultiSelectMode);
  const isBoxSelectMode = useUIStore((s) => s.isBoxSelectMode);
  const toggleBoxSelectMode = useUIStore((s) => s.toggleBoxSelectMode);
  const setStatusMessage = useUIStore((s) => s.setStatusMessage);
  const mateBottomSheetHeightPx = useUIStore((s) => s.mateBottomSheetHeightPx);

  const isSketching = useSketchStore((s) => s.isSketching);
  const pastLength = useHistoryStore((s) => s.past.length);
  const futureLength = useHistoryStore((s) => s.future.length);
  const isAssemblyMode = useAssemblyStore((s) => s.isAssemblyMode);
  const asmPastLength = useAssemblyStore((s) => s.assemblyPast.length);
  const asmFutureLength = useAssemblyStore((s) => s.assemblyFuture.length);

  if (!isTabletLayout(layoutMode) || isSketching) {
    return null;
  }

  const canUndo = isAssemblyMode ? asmPastLength > 0 : pastLength > 0;
  const canRedo = isAssemblyMode ? asmFutureLength > 0 : futureLength > 0;

  const handleCycleInputPreference = () => {
    const idx = INPUT_PREF_ORDER.indexOf(inputPreference);
    const next = INPUT_PREF_ORDER[(idx + 1) % INPUT_PREF_ORDER.length];
    setInputPreference(next);
    setStatusMessage(`輸入模式已切換為：${INPUT_PREF_LABELS[next]}`);
  };

  const handleUndo = () => {
    if (isAssemblyMode) {
      if (useAssemblyStore.getState().undoAssembly()) {
        setStatusMessage('組合件已復原 (Undo)');
      }
      return;
    }
    const { document, setDocument } = useCadStore.getState();
    const { undo, canUndo: checkUndo } = useHistoryStore.getState();
    if (document && checkUndo()) {
      const prev = undo(document);
      if (prev) {
        setDocument(prev);
        setStatusMessage('已復原 (Undo)');
      }
    }
  };

  const handleRedo = () => {
    if (isAssemblyMode) {
      if (useAssemblyStore.getState().redoAssembly()) {
        setStatusMessage('組合件已重做 (Redo)');
      }
      return;
    }
    const { document, setDocument } = useCadStore.getState();
    const { redo, canRedo: checkRedo } = useHistoryStore.getState();
    if (document && checkRedo()) {
      const next = redo(document);
      if (next) {
        setDocument(next);
        setStatusMessage('已重做 (Redo)');
      }
    }
  };

  const stopEvent = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
  };

  const baseBtnClass =
    'min-w-[44px] min-h-[44px] px-2 flex flex-col items-center justify-center rounded-lg border text-[10px] font-semibold transition-colors cursor-pointer select-none';

  const rightBottomOffsetPx = mateBottomSheetHeightPx > 0 ? mateBottomSheetHeightPx + 12 : 16;

  return (
    <aside
      data-testid="tablet-viewport-controls"
      data-viewport-overlay="true"
      aria-label="平板快捷操作列"
      style={{ bottom: `${rightBottomOffsetPx}px` }}
      className="absolute right-2.5 z-20 flex flex-col gap-1.5 p-1.5 rounded-xl bg-slate-900/90 border border-slate-700/80 shadow-2xl safe-area-pr transition-[bottom] duration-150"
      onPointerDown={stopEvent}
      onPointerUp={stopEvent}
      onPointerMove={stopEvent}
      onPointerCancel={stopEvent}
      onMouseDown={stopEvent}
      onMouseUp={stopEvent}
      onClick={stopEvent}
    >
      {/* 多選鎖定 (取代鍵盤 Ctrl/Meta) */}
      <button
        type="button"
        data-testid="tablet-btn-multiselect"
        aria-pressed={isMultiSelectMode}
        onClick={toggleMultiSelectMode}
        title="多選鎖定（取代 Ctrl 連續選取）"
        className={`${baseBtnClass} ${
          isMultiSelectMode
            ? 'bg-sky-600/90 border-sky-400 text-white shadow-inner'
            : 'bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700/80'
        }`}
      >
        <CheckSquare className="w-4 h-4 shrink-0" />
        <span className="mt-0.5 leading-none">多選</span>
      </button>

      {/* 框選模式 (單指拖曳切換為藍綠框選) */}
      <button
        type="button"
        data-testid="tablet-btn-boxselect"
        aria-pressed={isBoxSelectMode}
        onClick={toggleBoxSelectMode}
        title="框選模式（單指拖曳改為框選）"
        className={`${baseBtnClass} ${
          isBoxSelectMode
            ? 'bg-emerald-600/90 border-emerald-400 text-white shadow-inner'
            : 'bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700/80'
        }`}
      >
        <BoxSelect className="w-4 h-4 shrink-0" />
        <span className="mt-0.5 leading-none">框選</span>
      </button>

      {/* 輸入模式循環切換 */}
      <button
        type="button"
        data-testid="tablet-btn-input-pref"
        data-input-pref={inputPreference}
        onClick={handleCycleInputPreference}
        title={INPUT_PREF_TITLES[inputPreference]}
        className={`${baseBtnClass} ${
          inputPreference === 'PEN_FIRST'
            ? 'bg-amber-600/85 border-amber-400 text-white'
            : inputPreference === 'TOUCH_MODELING'
            ? 'bg-indigo-600/85 border-indigo-400 text-white'
            : 'bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700/80'
        }`}
      >
        {inputPreference === 'PEN_FIRST' ? (
          <PenTool className="w-4 h-4 shrink-0" />
        ) : inputPreference === 'TOUCH_MODELING' ? (
          <Hand className="w-4 h-4 shrink-0" />
        ) : (
          <Sparkles className="w-4 h-4 shrink-0" />
        )}
        <span className="mt-0.5 leading-none">{INPUT_PREF_LABELS[inputPreference]}</span>
      </button>

      <div className="h-[1px] bg-slate-700/80 mx-1 my-0.5" />

      {/* Undo */}
      <button
        type="button"
        data-testid="tablet-btn-undo"
        disabled={!canUndo}
        onClick={handleUndo}
        title="復原 (Undo)"
        aria-label="復原"
        className={`${baseBtnClass} ${
          canUndo
            ? 'bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700/80'
            : 'bg-slate-800/40 border-slate-800 text-slate-500 cursor-not-allowed'
        }`}
      >
        <Undo2 className="w-4 h-4 shrink-0" />
      </button>

      {/* Redo */}
      <button
        type="button"
        data-testid="tablet-btn-redo"
        disabled={!canRedo}
        onClick={handleRedo}
        title="重做 (Redo)"
        aria-label="重做"
        className={`${baseBtnClass} ${
          canRedo
            ? 'bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700/80'
            : 'bg-slate-800/40 border-slate-800 text-slate-500 cursor-not-allowed'
        }`}
      >
        <Redo2 className="w-4 h-4 shrink-0" />
      </button>

      {/* Fit */}
      <button
        type="button"
        data-testid="tablet-btn-fit"
        onClick={onZoomToFit}
        title="整頁最適大小 (F)"
        aria-label="整頁最適大小"
        className={`${baseBtnClass} bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700/80`}
      >
        <Maximize2 className="w-4 h-4 shrink-0" />
      </button>
    </aside>
  );
};
