/**
 * 平板內建浮動 CAD 數字與算式小鍵盤 (CadNumericKeypad)
 * File: FreeWebCad/src/ui/Dialogs/CadNumericKeypad.tsx
 *
 * 僅在 isTabletLayout(layoutMode) && numericKeypad?.isOpen && !numericKeypad.useSystemKeyboard 時渲染。
 * 取代系統虛擬鍵盤，固定於視埠右下角不遮擋中央 3D/2D 幾何模型與標註。
 */

import React, { useMemo } from 'react';
import { Check, Delete, Keyboard, X } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import { parseMathExpression, type UnitType } from '../../utils/mathExpressionParser';
import { applyKeypadToken } from '../../viewport/sketchOverlay/sketchTouchHelpers';

export const CadNumericKeypad: React.FC = () => {
  const layoutMode = useUIStore((s) => s.layoutMode);
  const numericKeypad = useUIStore((s) => s.numericKeypad);
  const updateNumericKeypadValue = useUIStore((s) => s.updateNumericKeypadValue);
  const setNumericKeypadSystemKeyboard = useUIStore((s) => s.setNumericKeypadSystemKeyboard);
  const confirmNumericKeypad = useUIStore((s) => s.confirmNumericKeypad);
  const cancelNumericKeypad = useUIStore((s) => s.cancelNumericKeypad);

  const document = useCadStore((s) => s.document);
  const constraints = useSketchStore((s) => s.constraints);

  const availableVariables = useMemo(() => {
    const vars: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        if (Number.isFinite(v.value)) {
          vars[k] = v.value;
        }
      }
    }
    for (const c of Object.values(constraints)) {
      if (c.value !== undefined && Number.isFinite(c.value)) {
        if (c.name?.trim()) {
          vars[c.name.trim()] = c.value;
        }
        vars[c.id] = c.value;
      }
    }
    return vars;
  }, [document?.variables, constraints]);

  if (!isTabletLayout(layoutMode) || !numericKeypad?.isOpen || numericKeypad.useSystemKeyboard) {
    return null;
  }

  const unitType: UnitType = numericKeypad.unit === 'deg' ? 'deg' : 'mm';
  const trimmedVal = numericKeypad.value.trim();
  const evalResult =
    trimmedVal.length > 0
      ? parseMathExpression(trimmedVal, unitType, availableVariables)
      : null;

  const handleToken = (token: string) => {
    const latest = useUIStore.getState().numericKeypad;
    if (!latest) return;
    const nextValue = applyKeypadToken(
      latest.value,
      token,
      latest.replaceAllOnFirstDigit
    );
    updateNumericKeypadValue(nextValue, { replaceAllOnFirstDigit: false });
  };

  const stopEvent = (e: React.PointerEvent | React.MouseEvent) => {
    e.stopPropagation();
  };

  const keyBase =
    'min-w-[44px] min-h-[44px] h-11 rounded-lg border font-mono text-sm font-semibold flex items-center justify-center transition-colors cursor-pointer select-none active:scale-[0.97]';
  const digitKey = `${keyBase} bg-slate-800/95 border-slate-600/80 text-slate-100 hover:bg-slate-700`;
  const opKey = `${keyBase} bg-slate-700/90 border-slate-500/80 text-cyan-200 hover:bg-slate-600`;
  const utilKey = `${keyBase} bg-slate-750 border-slate-600 text-amber-200 hover:bg-slate-700`;

  return (
    <aside
      data-testid="cad-numeric-keypad"
      aria-label="CAD 數字小鍵盤"
      className={`fixed z-50 w-[292px] max-w-[calc(100vw-24px)] rounded-xl bg-slate-900/95 border border-slate-600/90 shadow-2xl text-slate-100 select-none overflow-hidden font-sans safe-area-pb ${
        layoutMode === 'TABLET_PORTRAIT' ? 'left-1/2 -translate-x-1/2 bottom-9' : 'right-3 bottom-9'
      }`}
      onPointerDown={stopEvent}
      onPointerUp={stopEvent}
      onMouseDown={stopEvent}
      onClick={stopEvent}
    >
      {/* 標題與即時算式顯示列 */}
      <div className="px-2.5 pt-2 pb-1.5 bg-slate-800/90 border-b border-slate-700/90 space-y-1">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-semibold text-slate-200 truncate">{numericKeypad.label}</span>
          <span className="font-mono text-[10px] text-slate-400 shrink-0 ml-2">
            {numericKeypad.unit}
          </span>
        </div>

        <div className="flex items-baseline justify-between gap-2 px-2 py-1.5 rounded-md bg-slate-950/90 border border-slate-700">
          <span
            data-testid="keypad-display-value"
            className={`font-mono text-base font-bold truncate ${
              numericKeypad.replaceAllOnFirstDigit ? 'text-sky-300' : 'text-white'
            }`}
          >
            {numericKeypad.value || '0'}
          </span>
          <span className="font-mono text-[11px] shrink-0">
            {evalResult ? (
              evalResult.success ? (
                <span className="text-emerald-400">
                  = {evalResult.value.toFixed(2)} {numericKeypad.unit}
                </span>
              ) : (
                <span className="text-rose-400">語法錯誤</span>
              )
            ) : null}
          </span>
        </div>
      </div>

      {/* 5×5 觸控友善按鍵區（每顆 >= 44×44px） */}
      <div className="p-2 grid grid-cols-5 gap-1.5">
        {/* Row 1 */}
        <button
          type="button"
          data-testid="keypad-key-lparen"
          onClick={() => handleToken('(')}
          className={opKey}
          aria-label="左括號"
        >
          (
        </button>
        <button
          type="button"
          data-testid="keypad-key-rparen"
          onClick={() => handleToken(')')}
          className={opKey}
          aria-label="右括號"
        >
          )
        </button>
        <button
          type="button"
          data-testid="keypad-key-sign"
          onClick={() => handleToken('±')}
          className={opKey}
          aria-label="正負切換"
        >
          ±
        </button>
        <button
          type="button"
          data-testid="keypad-key-backspace"
          onClick={() => handleToken('BACKSPACE')}
          className={utilKey}
          aria-label="退格"
          title="退格"
        >
          <Delete className="w-4 h-4" />
        </button>
        <button
          type="button"
          data-testid="keypad-key-clear"
          onClick={() => handleToken('CLEAR')}
          className={utilKey}
          aria-label="清除"
          title="清除"
        >
          C
        </button>

        {/* Row 2 */}
        <button type="button" data-testid="keypad-key-7" onClick={() => handleToken('7')} className={digitKey}>
          7
        </button>
        <button type="button" data-testid="keypad-key-8" onClick={() => handleToken('8')} className={digitKey}>
          8
        </button>
        <button type="button" data-testid="keypad-key-9" onClick={() => handleToken('9')} className={digitKey}>
          9
        </button>
        <button type="button" data-testid="keypad-key-div" onClick={() => handleToken('/')} className={opKey} aria-label="除以">
          /
        </button>
        <button
          type="button"
          data-testid="keypad-key-syskbd"
          onClick={() => setNumericKeypadSystemKeyboard(true)}
          className={`${keyBase} bg-indigo-700/85 border-indigo-400/80 text-white hover:bg-indigo-600 text-[10px]`}
          title="切換為系統鍵盤（輸入變數名）"
          aria-label="切換系統鍵盤"
        >
          <Keyboard className="w-4 h-4" />
        </button>

        {/* Row 3 */}
        <button type="button" data-testid="keypad-key-4" onClick={() => handleToken('4')} className={digitKey}>
          4
        </button>
        <button type="button" data-testid="keypad-key-5" onClick={() => handleToken('5')} className={digitKey}>
          5
        </button>
        <button type="button" data-testid="keypad-key-6" onClick={() => handleToken('6')} className={digitKey}>
          6
        </button>
        <button type="button" data-testid="keypad-key-mul" onClick={() => handleToken('*')} className={opKey} aria-label="乘以">
          *
        </button>
        <button
          type="button"
          data-testid="keypad-key-cancel"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            cancelNumericKeypad();
          }}
          className={`${keyBase} bg-rose-600/90 border-rose-400/90 text-white hover:bg-rose-500`}
          title="取消"
          aria-label="取消"
        >
          <X className="w-5 h-5 stroke-[2.5]" />
        </button>

        {/* Row 4 */}
        <button type="button" data-testid="keypad-key-1" onClick={() => handleToken('1')} className={digitKey}>
          1
        </button>
        <button type="button" data-testid="keypad-key-2" onClick={() => handleToken('2')} className={digitKey}>
          2
        </button>
        <button type="button" data-testid="keypad-key-3" onClick={() => handleToken('3')} className={digitKey}>
          3
        </button>
        <button type="button" data-testid="keypad-key-minus" onClick={() => handleToken('-')} className={opKey} aria-label="減去">
          -
        </button>
        <button
          type="button"
          data-testid="keypad-key-confirm"
          onPointerDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            confirmNumericKeypad();
          }}
          className={`${keyBase} row-span-2 h-full bg-emerald-600/90 border-emerald-400/90 text-white hover:bg-emerald-500`}
          title="確認"
          aria-label="確認"
        >
          <Check className="w-5 h-5 stroke-[2.5]" />
        </button>

        {/* Row 5 */}
        <button
          type="button"
          data-testid="keypad-key-0"
          onClick={() => handleToken('0')}
          className={`${digitKey} col-span-2`}
        >
          0
        </button>
        <button type="button" data-testid="keypad-key-dot" onClick={() => handleToken('.')} className={digitKey} aria-label="小數點">
          .
        </button>
        <button type="button" data-testid="keypad-key-plus" onClick={() => handleToken('+')} className={opKey} aria-label="加上">
          +
        </button>
      </div>
    </aside>
  );
};
