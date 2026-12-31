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
import { useUIStore } from '../../store/useUIStore';
import { isTabletLayout } from '../../utils/deviceProfile';
import {
  parseMathExpression,
  isFormulaExpression,
  evaluateVariableTable,
} from '../../utils/mathExpressionParser';
import type { CircleDistanceMode, SketchLineEntity } from '../../types/sketch';
import { resolvePointToLineTargets, resolveTargetCoords } from '../../viewport/dimension/dimensionMath';

export const DimensionInputPopover: React.FC = () => {
  const {
    constraints,
    entities,
    activeDimensionInput,
    closeDimensionInput,
    updateConstraint,
    updateConstraintValue,
    setDimensionOffset,
    scaleSketchOnFirstDrivingDimension,
    toggleConstraintDriving,
    removeConstraint,
    solveSketch,
  } = useSketchStore();
  const document = useCadStore((s) => s.document);
  const layoutMode = useUIStore((s) => s.layoutMode);
  const openNumericKeypad = useUIStore((s) => s.openNumericKeypad);
  const updateNumericKeypadValue = useUIStore((s) => s.updateNumericKeypadValue);
  const closeNumericKeypad = useUIStore((s) => s.closeNumericKeypad);
  const isTablet = isTabletLayout(layoutMode);

  const [value, setValue] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [useSystemKeyboard, setUseSystemKeyboard] = useState<boolean>(false);
  const [viewportBottomInset, setViewportBottomInset] = useState<number>(0);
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

  // 監聽 visualViewport，於平板系統鍵盤模式防止輸入框遭虛擬鍵盤遮擋
  useEffect(() => {
    if (!isTablet || !useSystemKeyboard || !activeDimensionInput) {
      setViewportBottomInset(0);
      return;
    }
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;

    const updateInset = () => {
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      setViewportBottomInset(inset);
    };
    updateInset();
    vv.addEventListener('resize', updateInset);
    vv.addEventListener('scroll', updateInset);
    return () => {
      vv.removeEventListener('resize', updateInset);
      vv.removeEventListener('scroll', updateInset);
    };
  }, [isTablet, useSystemKeyboard, activeDimensionInput]);

  // 透過 ref 持有最新 confirm/cancel 處理函式，避免 CadNumericKeypad 回呼讀取到過期閉包
  const confirmValueRef = useRef<(val: string) => Promise<void>>(async () => {});
  const cancelRef = useRef<() => void>(() => {});

  // 當 popover 開啟時，優先填入既有 expression 公式或初始數值並自動聚焦全選（平板自動喚出 CadNumericKeypad）
  useEffect(() => {
    if (activeDimensionInput) {
      const existing = useSketchStore.getState().constraints[activeDimensionInput.constraintId];
      const initStr =
        existing?.expression && existing.expression.trim()
          ? existing.expression
          : activeDimensionInput.initialValue.toFixed(2);
      setValue(initStr);
      setErrorMessage(null);
      setUseSystemKeyboard(false);

      if (isTablet) {
        openNumericKeypad({
          label: '修改尺寸',
          unit: activeDimensionInput.unit ?? 'mm',
          value: initStr,
          replaceAllOnFirstDigit: true,
          useSystemKeyboard: false,
          onChange: (nextVal) => {
            setValue(nextVal);
            setErrorMessage(null);
          },
          onConfirm: (nextVal) => {
            void confirmValueRef.current(nextVal);
          },
          onCancel: () => {
            cancelRef.current();
          },
          onRequestSystemKeyboard: () => {
            setUseSystemKeyboard(true);
            window.setTimeout(() => {
              inputRef.current?.focus();
              inputRef.current?.select();
            }, 20);
          },
        });
        return () => {
          closeNumericKeypad();
        };
      }

      const timer = setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus();
          inputRef.current.select();
        }
      }, 40);
      return () => clearTimeout(timer);
    }
  }, [activeDimensionInput, isTablet, openNumericKeypad, closeNumericKeypad]);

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

  const isSwitchableLinearDim = useMemo(() => {
    if (!currentConstraint) return false;
    if (
      currentConstraint.type !== 'DISTANCE' &&
      currentConstraint.type !== 'DISTANCE_X' &&
      currentConstraint.type !== 'DISTANCE_Y'
    ) {
      return false;
    }
    if (isTwoCircles) return false;
    if (currentConstraint.targets.length === 1) {
      return entities[currentConstraint.targets[0].entityId]?.type === 'LINE';
    }
    if (currentConstraint.targets.length >= 2) {
      const [t0, t1] = currentConstraint.targets;
      const isL2L =
        entities[t0.entityId]?.type === 'LINE' &&
        t0.subIndex === undefined &&
        entities[t1.entityId]?.type === 'LINE' &&
        t1.subIndex === undefined;
      if (isL2L) return false;
      if (resolvePointToLineTargets(currentConstraint.targets, entities)) return false;
      return Boolean(resolveTargetCoords(t0, entities) && resolveTargetCoords(t1, entities));
    }
    return false;
  }, [currentConstraint, entities, isTwoCircles]);

  if (!activeDimensionInput) return null;

  const { screenPosition, isNew } = activeDimensionInput;

  const handleLinearOrientationChange = (
    nextType: 'DISTANCE' | 'DISTANCE_X' | 'DISTANCE_Y'
  ) => {
    if (!currentConstraint || currentConstraint.type === nextType) return;

    let pt1: { x: number; y: number } | null = null;
    let pt2: { x: number; y: number } | null = null;
    let nextTargets = currentConstraint.targets;

    if (currentConstraint.targets.length === 1) {
      const line = entities[currentConstraint.targets[0].entityId] as SketchLineEntity | undefined;
      if (!line || line.type !== 'LINE') return;
      pt1 = line.start;
      pt2 = line.end;
      nextTargets =
        nextType === 'DISTANCE'
          ? [{ entityId: line.id }]
          : [
              { entityId: line.id, subIndex: 0 },
              { entityId: line.id, subIndex: 1 },
            ];
    } else if (currentConstraint.targets.length >= 2) {
      pt1 = resolveTargetCoords(currentConstraint.targets[0], entities);
      pt2 = resolveTargetCoords(currentConstraint.targets[1], entities);
    }

    if (!pt1 || !pt2) return;
    const dx = Math.abs(pt2.x - pt1.x);
    const dy = Math.abs(pt2.y - pt1.y);
    const nextVal =
      nextType === 'DISTANCE_X'
        ? Math.max(0.01, dx)
        : nextType === 'DISTANCE_Y'
        ? Math.max(0.01, dy)
        : Math.max(0.01, Math.hypot(dx, dy));

    const nextOffset =
      nextType === 'DISTANCE_X'
        ? Math.max(pt1.y, pt2.y) + 12
        : nextType === 'DISTANCE_Y'
        ? Math.max(pt1.x, pt2.x) + 12
        : 12;

    updateConstraint(constraintId, {
      type: nextType,
      targets: nextTargets,
      value: nextVal,
    });
    setDimensionOffset(constraintId, nextOffset);
    const formatted = nextVal.toFixed(2);
    setValue(formatted);
    setErrorMessage(null);
    if (isTablet && useUIStore.getState().numericKeypad?.isOpen) {
      updateNumericKeypadValue(formatted);
    }
  };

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

  const handleConfirmWithValue = async (targetValue: string) => {
    const targetIsFormula = isFormulaExpression(targetValue);
    if (targetIsFormula && currentConstraint) {
      const rawTable: Record<string, string> = {};
      for (const c of Object.values(constraints)) {
        if (c.id === constraintId) continue;
        if (c.expression && c.expression.trim()) {
          const key = c.name?.trim() ? c.name.trim() : c.id;
          rawTable[key] = c.expression;
        }
      }
      const selfKey = currentConstraint.name?.trim() ? currentConstraint.name.trim() : constraintId;
      rawTable[selfKey] = targetValue.trim();
      const dagCheck = evaluateVariableTable(rawTable, availableVariables);
      if (dagCheck.errors[selfKey]) {
        setErrorMessage(dagCheck.errors[selfKey]);
        return;
      }
    }

    const res = parseMathExpression(targetValue, unit, availableVariables);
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
        targetIsFormula ? targetValue.trim() : undefined
      );
    } else if (targetIsFormula) {
      updateConstraintValue(
        constraintId,
        res.value,
        targetValue.trim()
      );
    }
    if (isTablet) {
      closeNumericKeypad();
    }
    closeDimensionInput();
    try {
      await solveSketch();
    } catch (err) {
      console.error('Solve failed after dimension update:', err);
    }
  };

  const handleConfirm = async () => {
    await handleConfirmWithValue(value);
  };

  const handleCancel = () => {
    if (isTablet) {
      closeNumericKeypad();
    }
    if (isNew) {
      removeConstraint(constraintId);
    }
    closeDimensionInput();
  };

  confirmValueRef.current = handleConfirmWithValue;
  cancelRef.current = handleCancel;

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

  // 防溢出視窗邊界計算（平板模式下避開右下角 CadNumericKeypad 與系統鍵盤）
  const popoverWidth = isTablet ? 260 : 230;
  const extraRows = (isTwoCircles ? 36 : 0) + (isSwitchableLinearDim ? 36 : 0);
  const popoverHeight = (isTablet ? 148 : 115) + extraRows;
  const winW = typeof window !== 'undefined' ? window.innerWidth : 800;
  const winH = typeof window !== 'undefined' ? window.innerHeight : 600;
  const keypadReservedRight = isTablet && !useSystemKeyboard ? 316 : 0;
  const keypadReservedBottom = isTablet && !useSystemKeyboard ? 380 : viewportBottomInset;
  const maxLeft = Math.max(10, winW - popoverWidth - 10 - (screenPosition.y + popoverHeight > winH - keypadReservedBottom ? keypadReservedRight : 0));
  const isKeypadVisible = isTablet && !useSystemKeyboard;
  const keypadReserveBottom = isKeypadVisible ? (winW < 640 ? 290 : 120) : viewportBottomInset;
  const left = isKeypadVisible && winW < 640
    ? Math.max(10, Math.round((winW - 260) / 2))
    : Math.min(Math.max(10, screenPosition.x + 12), maxLeft);
  const top = Math.min(
    Math.max(10, screenPosition.y + 12),
    Math.max(10, winH - popoverHeight - 16 - keypadReserveBottom)
  );

  return (
    <div
      style={{ left: `${left}px`, top: `${top}px` }}
      className={`fixed z-50 ${isTablet ? 'w-[260px]' : 'w-[230px]'} bg-slate-900/95 border border-slate-600 rounded-md shadow-2xl text-slate-100 select-none overflow-hidden font-sans`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* SolidWorks 經典標題列 */}
      <div className="bg-slate-800 px-2 py-1.5 flex items-center justify-between border-b border-slate-700">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
          <Ruler className="w-3.5 h-3.5 text-emerald-400" />
          <span>修改尺寸</span>
        </div>
        {!isKeypadVisible ? (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleConfirm}
              title="確認 (Enter)"
              className={`${isTablet ? 'w-11 h-11 min-w-[44px] min-h-[44px]' : 'w-5 h-5'} flex items-center justify-center rounded bg-emerald-600/80 hover:bg-emerald-500 text-white transition-colors`}
            >
              <Check className={isTablet ? 'w-5 h-5 stroke-[2.5]' : 'w-3.5 h-3.5'} />
            </button>
            <button
              type="button"
              onClick={handleCancel}
              title="取消 (Esc)"
              className={`${isTablet ? 'w-11 h-11 min-w-[44px] min-h-[44px]' : 'w-5 h-5'} flex items-center justify-center rounded bg-rose-600/80 hover:bg-rose-500 text-white transition-colors`}
            >
              <X className={isTablet ? 'w-5 h-5 stroke-[2.5]' : 'w-3.5 h-3.5'} />
            </button>
          </div>
        ) : (
          <span className="text-[10px] text-slate-400">請用下方鍵盤確認／取消</span>
        )}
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
              {...(isTablet ? { inputMode: (useSystemKeyboard ? 'text' : 'none') as 'text' | 'none' } : {})}
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                if (errorMessage) setErrorMessage(null);
              }}
              onFocus={() => {
                if (isTablet && !useSystemKeyboard && !useUIStore.getState().numericKeypad?.isOpen) {
                  openNumericKeypad({
                    label: '修改尺寸',
                    unit,
                    value,
                    replaceAllOnFirstDigit: true,
                    useSystemKeyboard: false,
                    onChange: (nextVal) => {
                      setValue(nextVal);
                      setErrorMessage(null);
                    },
                    onConfirm: (nextVal) => {
                      void confirmValueRef.current(nextVal);
                    },
                    onCancel: () => {
                      cancelRef.current();
                    },
                    onRequestSystemKeyboard: () => {
                      setUseSystemKeyboard(true);
                      window.setTimeout(() => {
                        inputRef.current?.focus();
                        inputRef.current?.select();
                      }, 20);
                    },
                  });
                }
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

        {/* 兩點／斜線尺寸方向切換：對齊 / 水平 X / 垂直 Y */}
        {isSwitchableLinearDim && currentConstraint && (
          <div
            data-testid="dim-orientation-switcher"
            className="flex items-center justify-between gap-1 p-1 rounded bg-slate-950/70 border border-slate-700 text-[10px]"
          >
            <span className="text-slate-400 font-medium px-1 shrink-0">方向</span>
            <div className="flex items-center gap-0.5">
              {(
                [
                  { type: 'DISTANCE', label: '對齊', testId: 'dim-orient-aligned' },
                  { type: 'DISTANCE_X', label: '水平 X', testId: 'dim-orient-x' },
                  { type: 'DISTANCE_Y', label: '垂直 Y', testId: 'dim-orient-y' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.type}
                  type="button"
                  data-testid={opt.testId}
                  onClick={() => handleLinearOrientationChange(opt.type)}
                  className={`px-1.5 py-1 rounded transition-colors font-mono cursor-pointer ${
                    currentConstraint.type === opt.type
                      ? 'bg-sky-600 text-white font-bold'
                      : 'text-slate-300 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  {opt.label}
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
