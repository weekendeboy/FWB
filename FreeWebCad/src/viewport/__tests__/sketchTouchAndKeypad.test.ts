/**
 * 平板 2D 草圖觸控輔助函式與 CAD 數字小鍵盤狀態單元測試
 * File: FreeWebCad/src/viewport/__tests__/sketchTouchAndKeypad.test.ts
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  getSketchHitPixelRadius,
  getSketchSnapPixelRadius,
  computeTouchLoupeAnchor,
  isMultiTouchPassThroughActive,
  applyKeypadToken,
} from '../sketchOverlay/sketchTouchHelpers';
import { useUIStore } from '../../store/useUIStore';

describe('sketchTouchHelpers', () => {
  describe('getSketchHitPixelRadius', () => {
    it('returns enlarged hit radius for touch pointers', () => {
      expect(getSketchHitPixelRadius('touch')).toBe(18);
      expect(getSketchHitPixelRadius('touch', 10)).toBe(22.5);
      expect(getSketchHitPixelRadius('touch', 4)).toBe(18);
    });

    it('preserves base radius for mouse and pen pointers', () => {
      expect(getSketchHitPixelRadius('mouse')).toBe(8);
      expect(getSketchHitPixelRadius('pen')).toBe(8);
      expect(getSketchHitPixelRadius('mouse', 12)).toBe(12);
      expect(getSketchHitPixelRadius('pen', 10)).toBe(10);
    });
  });

  describe('getSketchSnapPixelRadius', () => {
    it('returns enlarged snap radius for touch pointers', () => {
      expect(getSketchSnapPixelRadius('touch')).toBeCloseTo(22.2, 5);
      expect(getSketchSnapPixelRadius('touch', 6)).toBe(22);
      expect(getSketchSnapPixelRadius('touch', 20)).toBeCloseTo(37, 5);
    });

    it('preserves base radius for mouse and pen pointers', () => {
      expect(getSketchSnapPixelRadius('mouse')).toBe(12);
      expect(getSketchSnapPixelRadius('pen')).toBe(12);
      expect(getSketchSnapPixelRadius('mouse', 16)).toBe(16);
      expect(getSketchSnapPixelRadius('pen', 9)).toBe(9);
    });
  });

  describe('computeTouchLoupeAnchor', () => {
    it('positions loupe above touch point by default offsetY=52', () => {
      expect(computeTouchLoupeAnchor({ x: 300, y: 200 }, 800, 600)).toEqual({
        x: 300,
        y: 148,
      });
    });

    it('flips loupe below touch point when close to top edge', () => {
      expect(computeTouchLoupeAnchor({ x: 300, y: 30 }, 800, 600, 52)).toEqual({
        x: 300,
        y: 82,
      });
    });

    it('clamps horizontally and vertically within canvas margins', () => {
      expect(computeTouchLoupeAnchor({ x: 2, y: 598 }, 800, 600, 52)).toEqual({
        x: 20,
        y: 546,
      });
      expect(computeTouchLoupeAnchor({ x: 798, y: 598 }, 800, 600, 52)).toEqual({
        x: 780,
        y: 546,
      });
    });
  });

  describe('isMultiTouchPassThroughActive', () => {
    it('activates pass-through only when two or more touches are active', () => {
      expect(isMultiTouchPassThroughActive(0)).toBe(false);
      expect(isMultiTouchPassThroughActive(1)).toBe(false);
      expect(isMultiTouchPassThroughActive(2)).toBe(true);
      expect(isMultiTouchPassThroughActive(3)).toBe(true);
    });
  });

  describe('applyKeypadToken', () => {
    it('replaces existing default value on first digit or decimal point', () => {
      expect(applyKeypadToken('25.00', '8', true)).toBe('8');
      expect(applyKeypadToken('25.00', '.', true)).toBe('0.');
    });

    it('appends digits and prevents duplicate decimals in the same number segment', () => {
      expect(applyKeypadToken('8', '0', false)).toBe('80');
      expect(applyKeypadToken('12.5', '.', false)).toBe('12.5');
      expect(applyKeypadToken('12.5+', '.', false)).toBe('12.5+0.');
      expect(applyKeypadToken('12.5+3', '.', false)).toBe('12.5+3.');
    });

    it('concatenates math operators onto existing value even when replaceAllOnFirstDigit is true', () => {
      let expr = applyKeypadToken('50', '/', true);
      expr = applyKeypadToken(expr, '2', false);
      expect(expr).toBe('50/2');

      let addExpr = applyKeypadToken('10', '+', true);
      addExpr = applyKeypadToken(addExpr, '5', false);
      expect(addExpr).toBe('10+5');

      expect(applyKeypadToken('10+5', '=', false)).toBe('=10+5');
      expect(applyKeypadToken('=10+5', '=', false)).toBe('=10+5');
    });

    it('toggles sign for numbers, expressions, and empty strings', () => {
      expect(applyKeypadToken('', '±', false)).toBe('-');
      expect(applyKeypadToken('-', '±', false)).toBe('');
      expect(applyKeypadToken('42.5', '±', false)).toBe('-42.5');
      expect(applyKeypadToken('-42.5', '±', false)).toBe('42.5');
      expect(applyKeypadToken('10+5', '±', false)).toBe('-(10+5)');
      expect(applyKeypadToken('-(10+5)', '±', false)).toBe('10+5');
    });

    it('handles backspace and clear', () => {
      expect(applyKeypadToken('123', 'BACKSPACE', false)).toBe('12');
      expect(applyKeypadToken('', 'BACKSPACE', false)).toBe('');
      expect(applyKeypadToken('123+45', 'CLEAR', false)).toBe('');
    });
  });
});

describe('useUIStore numericKeypad lifecycle', () => {
  beforeEach(() => {
    useUIStore.getState().closeNumericKeypad();
  });

  it('opens keypad, syncs value changes, and confirms with callback', () => {
    const onChange = vi.fn<(val: string) => void>();
    const onConfirm = vi.fn<(val: string) => void>();
    const onCancel = vi.fn<() => void>();

    useUIStore.getState().openNumericKeypad({
      label: '深度',
      unit: 'mm',
      value: '20',
      replaceAllOnFirstDigit: true,
      onChange,
      onConfirm,
      onCancel,
    });

    expect(useUIStore.getState().numericKeypad).toEqual({
      isOpen: true,
      label: '深度',
      unit: 'mm',
      value: '20',
      replaceAllOnFirstDigit: true,
      useSystemKeyboard: false,
    });

    useUIStore.getState().updateNumericKeypadValue('25', { replaceAllOnFirstDigit: false });
    expect(onChange).toHaveBeenCalledWith('25');
    expect(useUIStore.getState().numericKeypad?.value).toBe('25');
    expect(useUIStore.getState().numericKeypad?.replaceAllOnFirstDigit).toBe(false);

    useUIStore.getState().updateNumericKeypadValue('30', { silent: true });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(useUIStore.getState().numericKeypad?.value).toBe('30');

    useUIStore.getState().confirmNumericKeypad();
    expect(onConfirm).toHaveBeenCalledWith('30');
    expect(onCancel).not.toHaveBeenCalled();
    expect(useUIStore.getState().numericKeypad).toBeNull();
  });

  it('switches to system keyboard and invokes onRequestSystemKeyboard', () => {
    const onRequestSystemKeyboard = vi.fn<() => void>();

    useUIStore.getState().openNumericKeypad({
      label: '修改尺寸',
      unit: 'mm',
      value: '50',
      onRequestSystemKeyboard,
    });

    useUIStore.getState().setNumericKeypadSystemKeyboard(true);
    expect(onRequestSystemKeyboard).toHaveBeenCalledTimes(1);
    expect(useUIStore.getState().numericKeypad?.useSystemKeyboard).toBe(true);
  });

  it('cancels keypad, invokes onCancel, and clears state', () => {
    const onCancel = vi.fn<() => void>();

    useUIStore.getState().openNumericKeypad({
      label: '半徑',
      unit: 'mm',
      value: '5',
      onCancel,
    });

    useUIStore.getState().cancelNumericKeypad();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(useUIStore.getState().numericKeypad).toBeNull();
  });
});
