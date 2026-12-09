import { useState, useMemo, useCallback } from 'react';
import { parseMathExpression, UnitType } from '../../../utils/mathExpressionParser';

export interface UseNumericExpressionInputOptions {
  initialExpr?: string;
  variableMap?: Record<string, number>;
  defaultUnit?: UnitType;
  min?: number;
  max?: number;
}

export interface UseNumericExpressionInputResult {
  expr: string;
  setExpr: (expr: string) => void;
  value: number;
  isValid: boolean;
  error?: string;
  reset: (expr?: string) => void;
}

export function useNumericExpressionInput(
  initialExpr = '0',
  variableMap: Record<string, number> = {},
  defaultUnit: UnitType = 'mm',
  options?: { min?: number; max?: number }
): UseNumericExpressionInputResult {
  const [expr, setExpr] = useState<string>(initialExpr);

  const parsed = useMemo(() => {
    const res = parseMathExpression(expr, defaultUnit, variableMap);
    if (!res.success) {
      return { value: 0, isValid: false, error: res.error || '算式不合法' };
    }
    const val = res.value;
    if (options?.min !== undefined && val < options.min) {
      return { value: val, isValid: false, error: `數值不可小於 ${options.min}` };
    }
    if (options?.max !== undefined && val > options.max) {
      return { value: val, isValid: false, error: `數值不可大於 ${options.max}` };
    }
    return { value: val, isValid: true, error: undefined };
  }, [expr, defaultUnit, variableMap, options?.min, options?.max]);

  const reset = useCallback((newExpr?: string) => {
    setExpr(newExpr ?? initialExpr);
  }, [initialExpr]);

  return {
    expr,
    setExpr,
    value: parsed.value,
    isValid: parsed.isValid,
    error: parsed.error,
    reset,
  };
}
