/**
 * 跨裝置共用 CAD 數值／算式輸入框薄包裝元件 (CadNumberInput)
 * File: FreeWebCad/src/ui/LeftPanel/components/CadNumberInput.tsx
 *
 * - 桌機模式 (!isTabletLayout): 原樣渲染原生 <input>，零額外屬性、零行為改變，100% 相容既有 66 支桌機 E2E。
 * - 平板模式 (isTabletLayout): 預設 inputMode="none" 阻止系統虛擬鍵盤彈出，聚焦/點擊時喚出 CadNumericKeypad。
 *   若使用者按下小鍵盤的系統鍵盤切換鍵，則切為 inputMode="text" 允許輸入全域變數公式（如 =Width_A）。
 */

import React, { useEffect, useId, useRef, useState } from 'react';
import { useUIStore } from '../../../store/useUIStore';
import { isTabletLayout } from '../../../utils/deviceProfile';

export interface CadNumberInputProps
  extends React.InputHTMLAttributes<HTMLInputElement> {
  keypadLabel?: string;
  keypadUnit?: string;
  onKeypadConfirm?: (value: string) => void;
  onKeypadCancel?: () => void;
  ref?: React.Ref<HTMLInputElement>;
}

export const CadNumberInput: React.FC<CadNumberInputProps> = ({
  keypadLabel,
  keypadUnit = 'mm',
  onKeypadConfirm,
  onKeypadCancel,
  onFocus,
  onBlur,
  onClick,
  onChange,
  value,
  ref,
  ...rest
}) => {
  const layoutMode = useUIStore((s) => s.layoutMode);
  const openNumericKeypad = useUIStore((s) => s.openNumericKeypad);
  const isTablet = isTabletLayout(layoutMode);

  const instanceId = useId();
  const localRef = useRef<HTMLInputElement | null>(null);
  const [useSystemKeyboard, setUseSystemKeyboard] = useState(false);
  const isKeypadOwnerRef = useRef(false);
  const originalValueRef = useRef<string>('');

  const setMergedRef = (el: HTMLInputElement | null) => {
    localRef.current = el;
    if (typeof ref === 'function') {
      ref(el);
    } else if (ref && typeof ref === 'object') {
      (ref as React.MutableRefObject<HTMLInputElement | null>).current = el;
    }
  };

  const emitChange = (nextVal: string) => {
    if (!onChange) return;
    const syntheticEvent = {
      target: { value: nextVal },
      currentTarget: { value: nextVal },
    } as React.ChangeEvent<HTMLInputElement>;
    onChange(syntheticEvent);
  };

  // 平板系統鍵盤模式下監聽 visualViewport，確保輸入欄位不被系統鍵盤遮擋
  useEffect(() => {
    if (!isTablet || !useSystemKeyboard) return;
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    if (!vv) return;

    const handleResize = () => {
      localRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    };
    vv.addEventListener('resize', handleResize);
    return () => vv.removeEventListener('resize', handleResize);
  }, [isTablet, useSystemKeyboard]);

  // 桌機模式：零額外屬性、零行為改變
  if (!isTablet) {
    return (
      <input
        ref={ref}
        value={value}
        onChange={onChange}
        onFocus={onFocus}
        onBlur={onBlur}
        onClick={onClick}
        {...rest}
      />
    );
  }

  const label =
    keypadLabel ??
    rest['aria-label'] ??
    (typeof rest.placeholder === 'string' && rest.placeholder.trim() ? rest.placeholder : '數值輸入');

  const openKeypadForThisInput = () => {
    isKeypadOwnerRef.current = true;
    const currentValue = value === undefined || value === null ? '' : String(value);
    originalValueRef.current = currentValue;
    openNumericKeypad({
      label,
      unit: keypadUnit,
      value: currentValue,
      replaceAllOnFirstDigit: true,
      useSystemKeyboard: false,
      onChange: (nextVal) => {
        emitChange(nextVal);
      },
      onConfirm: (nextVal) => {
        isKeypadOwnerRef.current = false;
        emitChange(nextVal);
        onKeypadConfirm?.(nextVal);
      },
      onCancel: () => {
        isKeypadOwnerRef.current = false;
        emitChange(originalValueRef.current);
        onKeypadCancel?.();
      },
      onRequestSystemKeyboard: () => {
        setUseSystemKeyboard(true);
        window.setTimeout(() => {
          localRef.current?.focus();
          localRef.current?.select();
        }, 20);
      },
    });
  };

  return (
    <input
      ref={setMergedRef}
      data-cad-input-id={instanceId}
      inputMode={useSystemKeyboard ? 'text' : 'none'}
      value={value}
      onChange={onChange}
      onFocus={(e) => {
        onFocus?.(e);
        if (!useSystemKeyboard) {
          openKeypadForThisInput();
        }
      }}
      onClick={(e) => {
        onClick?.(e);
        if (!useSystemKeyboard && !useUIStore.getState().numericKeypad?.isOpen) {
          openKeypadForThisInput();
        }
      }}
      onBlur={(e) => {
        onBlur?.(e);
        if (useSystemKeyboard) {
          setUseSystemKeyboard(false);
        }
      }}
      {...rest}
    />
  );
};
