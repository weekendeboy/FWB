/**
 * SolidWorks 風格尺寸修改浮動視窗 (DimensionInputPopover)
 * File: FreeWebCad/src/ui/Dialogs/DimensionInputPopover.tsx
 *
 * 規格說明：
 * 1. 放置智慧型尺寸或雙擊尺寸標註時，於滑鼠位置彈出修改小視窗。
 * 2. 支援即時數值輸入、全選反白、Spinner 上下微調按鈕、正負切換 (±)。
 * 3. 綠勾 (✓) 確認 / Enter 鍵即時觸發 solveSketch 更新幾何模型。
 * 4. 紅叉 (✗) 取消 / Esc 鍵取消標註。
 * 5. 具備視窗邊界自適應防溢出保護。
 */

import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Check, X, ChevronUp, ChevronDown, Ruler, AlertCircle, CircleDot } from 'lucide-react';
import { useSketchStore } from '../../store/useSketchStore';
import { useCadStore } from '../../store/useCadStore';
import {
  parseMathExpression,
  isFormulaExpression,
  evaluateVariableTable,
} from '../../utils/mathExpressionParser';
import type { CircleDistanceMode } from '../../types/sketch';

export const DimensionInputPopover: React.FC = () => {
  const {
    constraints,
    entities,
    activeDimensionInput,
    closeDimensionInput,
    updateConstraint,
    updateConstraintValue,
    scaleSketchOnFirstDrivingDimension,
    toggleConstraintDriving,
    removeConstraint,
    solveSketch,
  } = useSketchStore();
  const document = useCadStore((s) => s.document);

  const [value, setValue] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const constraintId = activeDimensionInput?.constraintId ?? '';
  const unit = activeDimensionInput?.unit ?? 'mm';

  // 收集全域設計變數與同草圖內其他已命名約束數值，供公式即時查表
  const availableVariables = useMemo(() => {
    const vars: Record<string, number> = {};
    if (document?.variables) {
      for (const [k, v] of Object.entries(document.variables)) {
        if (isFinite(v.value)) {
          vars[k] = v.value;
        }
      }
    }
    for (const c of Object.values(constraints)) {
      if (c.id === constraintId) continue;
      if (c.value !== undefined && isFinite(c.value)) {
        if (c.name?.trim()) {
          vars[c.name.trim()] = c.value;
        }
        vars[c.id] = c.value;
      }
    }
    return vars;
  }, [document?.variables, constraints, constraintId]);

  // 當 popover 開啟時，優先填入既有 expression 公式或初始數值並自動聚焦全選
  useEffect(() => {
    if (activeDimensionInput) {
      const existing = useSketchStore.getState().constraints[activeDimensionInput.constraintId];
      if (existing?.expression && existing.expression.trim()) {
        setValue(existing.expression);
      } else {
        setValue(activeDimensionInput.initialValue.toFixed(2));
      }
      setErrorMessage(null);
      const timer = setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select();
        }
      }, 40);
      return () => clearTimeout(timer);
    }
  }, [activeDimensionInput]);

  const currentConstraint = constraints[constraintId];
  const isDiameter = currentConstraint?.type === 'DIAMETER' || currentConstraint?.isDiameter === true;
  const isFormula = isFormulaExpression(value);
  const liveEval = isFormula ? parseMathExpression(value, unit, availableVariables) : null;

  const isTwoCircles = useMemo(() => {
    if (!currentConstraint || currentConstraint.targets.length < 2) return false;
    const t1 = currentConstraint.targets[0];
    const t2 = currentConstraint.targets[1];
    const ent1 = entities[t1.entityId];
    const ent2 = entities[t2.entityId];
    return (
      (ent1?.type === 'CIRCLE' || ent1?.type === 'ARC') &&
      (ent2?.type === 'CIRCLE' || ent2?.type === 'ARC') &&
      ent1.id !== ent2.id
    );
  }, [currentConstraint, entities]);

  if (!activeDimensionInput) return null;

  const { screenPosition, isNew } = activeDimensionInput;

  const circleDistanceMode: CircleDistanceMode = currentConstraint?.circleDistanceMode ?? 'CENTER';

  const handleCircleModeChange = (newMode: CircleDistanceMode) => {
    if (!currentConstraint || newMode === circleDistanceMode) return;
    const t1 = currentConstraint.targets[0];
    const t2 = currentConstraint.targets[1];
    const ent1 = entities[t1.entityId] as { radius: number } | undefined;
    const ent2 = entities[t2.entityId] as { radius: number } | undefined;
    const r1 = ent1?.radius ?? 0;
    const r2 = ent2?.radius ?? 0;

    const parsed = parseMathExpression(value, unit, availableVariables);
    const curVal = parsed.success ? parsed.value : parseFloat(value) || currentConstraint.value || 0;

    // 將當前數值還原為圓心距 Dc
    let dc = curVal;
    if (circleDistanceMode === 'MIN') {
      dc = curVal + r1 + r2;
    } else if (circleDistanceMode === 'MAX') {
      dc = Math.max(1e-3, curVal - r1 - r2);
    }

    // 由 Dc 轉換為新模式對應的數值
    let nextVal = dc;
    if (newMode === 'MIN') {
      nextVal = Math.max(0.01, dc - r1 - r2);
    } else if (newMode === 'MAX') {
      nextVal = dc + r1 + r2;
    }

    updateConstraint(constraintId, {
      circleDistanceMode: newMode,
      value: nextVal,
    });
    setValue(nextVal.toFixed(2));
    setErrorMessage(null);
  };

  const handleConfirm = async () => {
    if (isFormula && currentConstraint) {
      const rawTable: Record<string, string> = {};
      for (const c of Object.values(constraints)) {
        if (c.id === constraintId) continue;
        if (c.expression && c.expression.trim()) {
          const key = c.name?.trim() ? c.name.trim() : c.id;
          rawTable[key] = c.expression;
        }
      }
      const selfKey = currentConstraint.name?.trim() ? currentConstraint.name.trim() : constraintId;
      rawTable[selfKey] = value.trim();
      const dagCheck = evaluateVariableTable(rawTable, availableVariables);
      if (dagCheck.errors[selfKey]) {
        setErrorMessage(dagCheck.errors[selfKey]);
        return;
      }
    }

    const res = parseMathExpression(value, unit, availableVariables);
    if (!res.success) {
      setErrorMessage(res.error ?? '算式語法錯誤');
      return;
    }
    if (res.value <= 0) {
      setErrorMessage('尺寸數值必須大於 0');
      return;
    }

    setErrorMessage(null);
    // 優先嘗試首個驅動尺寸等比例縮放全草圖 (P2-01, U-2D-05)
    const isScaled = scaleSketchOnFirstDrivingDimension(
      constraintId,
      res.value,
      currentConstraint?.value
    );
    if (!isScaled) {
      updateConstraintValue(
        constraintId,
        res.value,
        isFormula ? value.trim() : undefined
      );
    } else if (isFormula) {
      updateConstraintValue(
        constraintId,
        res.value,
        value.trim()
      );
    }
    closeDimensionInput();
    try {
      await solveSketch();
    } catch (err) {
      console.error('Solve failed after dimension update:', err);
    }
  };

  const handleCancel = () => {
    if (isNew) {
      removeConstraint(constraintId);
    }
    closeDimensionInput();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleConfirm();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleCancel();
    }
  };

  const handleStep = (delta: number) => {
    const parsed = parseMathExpression(value, unit, availableVariables);
    const current = parsed.success ? parsed.value : parseFloat(value) || 0;
    const next = Math.max(0.01, current + delta);
    setValue(next.toFixed(2));
    setErrorMessage(null);
  };

  const handleToggleSign = () => {
    if (currentConstraint?.type === 'DISTANCE_X' || currentConstraint?.type === 'DISTANCE_Y') {
      const nextDir: 1 | -1 = currentConstraint.direction === -1 ? 1 : -1;
      updateConstraint(constraintId, { direction: nextDir });
    }
    const parsed = parseMathExpression(value, unit, availableVariables);
    const current = parsed.success ? parsed.value : parseFloat(value) || 0;
    const next = -current;
    setValue(next.toFixed(2));
    setErrorMessage(null);
  };

  // 防溢出視窗邊界計算
  const popoverWidth = 230;
  const popoverHeight = isTwoCircles ? 150 : 115;
  const left = Math.min(
    Math.max(10, screenPosition.x + 12),
    (typeof window !== 'undefined' ? window.innerWidth : 800) - popoverWidth - 10
  );
  const top = Math.min(
    Math.max(10, screenPosition.y + 12),
    (typeof window !== 'undefined' ? window.innerHeight : 600) - popoverHeight - 10
  );

  return (
    <div
      style={{ left: `${left}px`, top: `${top}px` }}
      className="fixed z-50 w-[230px] bg-slate-900/95 border border-slate-600 rounded-md shadow-2xl backdrop-blur-md text-slate-100 select-none overflow-hidden font-sans"
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* SolidWorks 經典標題列 */}
      <div className="bg-slate-800 px-2 py-1.5 flex items-center justify-between border-b border-slate-700">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <Ruler className="w-3.5 h-3.5 text-emerald-400" />
          <span>修改尺寸</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleConfirm}
            title="確認 (Enter)"
            className="w-5 h-5 flex items-center justify-center rounded bg-emerald-600/80 hover:bg-emerald-500 text-white transition-colors"
          >
            <Check className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleCancel}
            title="取消 (Esc)"
            className="w-5 h-5 flex items-center justify-center rounded bg-rose-600/80 hover:bg-rose-500 text-white transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 數值輸入與控制群 */}
      <div className="p-2.5 space-y-2">
        <div className="flex items-center gap-1.5">
          {/* 輸入框 (支援算式如 100/2, 25.4*3, 2 in, 50+sqrt(100)) */}
          <div className="relative flex-1 flex items-center">
            {isDiameter && (
              <span className="absolute left-2.5 top-1.5 text-sm font-bold text-emerald-400 font-mono pointer-events-none select-none z-10">
                Ø
              </span>
            )}
            <input
              ref={inputRef}
              type="text"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              onKeyDown={handleKeyDown}
              className={`w-full h-8 ${isDiameter ? 'pl-7' : 'px-2'} pr-9 bg-slate-950 border rounded text-right font-mono text-sm text-white focus:outline-none transition-colors ${
                errorMessage
                  ? 'border-rose-500 ring-1 ring-rose-500/50'
                  : 'border-slate-600 focus:border-blue-500'
              }`}
            />
            <span className="absolute right-2 top-1.5 text-xs text-slate-400 font-mono pointer-events-none">
              {unit}
            </span>
          </div>

          {/* 上下 Spinner 微調按鈕 */}
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => handleStep(1)}
              title="增加 (+1 mm)"
              className="w-6 h-3.5 bg-slate-700 hover:bg-slate-600 flex items-center justify-center rounded-t text-slate-200 transition-colors"
            >
              <ChevronUp className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={() => handleStep(-1)}
              title="減少 (-1 mm)"
              className="w-6 h-3.5 bg-slate-700 hover:bg-slate-600 flex items-center justify-center rounded-b text-slate-200 transition-colors"
            >
              <ChevronDown className="w-3 h-3" />
            </button>
          </div>

          {/* 正負反向切換按鈕 */}
          <button
            type="button"
            onClick={handleToggleSign}
            title="切換方向"
            className="w-7 h-8 bg-slate-700 hover:bg-slate-600 rounded flex items-center justify-center text-xs font-bold text-slate-200 transition-colors"
          >
            ±
          </button>
        </div>

        {/* 公式即時求值預覽 */}
        {isFormula && liveEval?.success && (
          <div className="flex items-center justify-between px-2 py-1 rounded bg-purple-950/50 border border-purple-500/40 text-[11px] font-mono text-purple-200">
            <span className="text-[10px] font-semibold text-purple-300">fx 公式求值</span>
            <span>
              = {liveEval.value.toFixed(2)} {unit}
            </span>
          </div>
        )}

        {/* 算式錯誤提示 */}
        {errorMessage && (
          <div className="flex items-center gap-1 text-[11px] text-rose-400 font-medium px-1 animate-fadeIn">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate" title={errorMessage}>{errorMessage}</span>
          </div>
        )}

        {/* 雙圓外/內切距與圓心距模式切換 (P3-03) */}
        {isTwoCircles && (
          <div className="flex items-center justify-between gap-1 p-1 rounded bg-slate-950/70 border border-slate-700 text-[10px]">
            <span className="text-slate-400 font-medium px-1 flex items-center gap-1">
              <CircleDot className="w-3 h-3 text-cyan-400" />
              圓距
            </span>
            <div className="flex items-center gap-0.5">
              {(['CENTER', 'MIN', 'MAX'] as CircleDistanceMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => handleCircleModeChange(mode)}
                  className={`px-1.5 py-0.5 rounded transition-colors font-mono ${
                    circleDistanceMode === mode
                      ? 'bg-blue-600 text-white font-bold'
                      : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  {mode === 'CENTER' ? '圓心' : mode === 'MIN' ? '最小' : '最大'}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 從動參考尺寸切換 */}
        {constraints[constraintId] && (
          <label className="flex items-center gap-1.5 text-[11px] text-slate-300 hover:text-white cursor-pointer pt-0.5">
            <input
              type="checkbox"
              checked={!constraints[constraintId].isDriving}
              onChange={() => {
                void toggleConstraintDriving(constraintId);
              }}
              className="rounded border-slate-600 bg-slate-950 text-amber-500 focus:ring-0 w-3.5 h-3.5"
            />
            <span>設為從動參考尺寸 (Driven)</span>
          </label>
        )}

        {/* 底部輔助提示 */}
        <div className="flex items-center justify-between text-[10px] text-slate-400">
          <span>Enter 確認 | Esc 取消</span>
          <span className="text-emerald-400 font-medium">即時求解</span>
        </div>
      </div>
    </div>
  );
};
