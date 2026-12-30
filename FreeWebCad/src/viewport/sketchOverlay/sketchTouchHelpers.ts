/**
 * 2D 草圖觸控互動純邏輯輔助工具 (sketchTouchHelpers)
 * File: FreeWebCad/src/viewport/sketchOverlay/sketchTouchHelpers.ts
 *
 * 無 DOM / Three.js / WASM 副作用，供草圖互動 Hook、Canvas 渲染層與數字小鍵盤共用。
 */

export interface ScreenPoint2D {
  x: number;
  y: number;
}

export interface TouchLoupeState {
  screenPt: ScreenPoint2D;
  sketchPt: { x: number; y: number };
  snapType: string | null;
}

/**
 * 依據指標類型取得 2D 草圖選取／SmartDimension 命中半徑（螢幕像素）
 * - touch: Math.max(18, baseRadius * 2.25)（預設 8 -> 18px）
 * - mouse / pen: 維持原 baseRadius（預設 8px）
 */
export function getSketchHitPixelRadius(pointerType: string, baseRadius = 8): number {
  if (pointerType === 'touch') {
    return Math.max(18, baseRadius * 2.25);
  }
  return baseRadius;
}

/**
 * 依據指標類型取得 2D 草圖推論鎖點吸附半徑（螢幕像素）
 * - touch: Math.max(22, baseRadius * 1.85)（預設 12 -> 22px）
 * - mouse / pen: 維持原 baseRadius（預設 12px）
 */
export function getSketchSnapPixelRadius(pointerType: string, baseRadius = 12): number {
  if (pointerType === 'touch') {
    return Math.max(22, baseRadius * 1.85);
  }
  return baseRadius;
}

/**
 * 計算手指上方防遮擋準星／座標氣泡錨點並執行畫布邊界防溢位箝位。
 * 當手指過於貼近上邊緣時自動翻轉至觸點下方，避免被頂部邊界裁切或遭手指遮擋。
 */
export function computeTouchLoupeAnchor(
  screenPt: ScreenPoint2D,
  width: number,
  height: number,
  offsetY = 52
): ScreenPoint2D {
  const safeWidth = Math.max(0, width);
  const safeHeight = Math.max(0, height);
  const marginX = Math.min(20, safeWidth * 0.1);
  const marginY = Math.min(20, safeHeight * 0.1);

  const rawX = screenPt.x;
  const rawYAbove = screenPt.y - offsetY;
  const yCandidate = rawYAbove >= marginY ? rawYAbove : screenPt.y + offsetY;

  const x = Math.min(Math.max(marginX, rawX), Math.max(marginX, safeWidth - marginX));
  const y = Math.min(Math.max(marginY, yCandidate), Math.max(marginY, safeHeight - marginY));

  return { x, y };
}

/**
 * 判斷目前多指狀態是否需要啟用雙指穿透過濾
 */
export function isMultiTouchPassThroughActive(activeTouchCount: number): boolean {
  return activeTouchCount >= 2;
}

const OPERATOR_TOKENS = new Set(['+', '-', '*', '/', '(', ')']);
const DIGIT_TOKENS = new Set(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
const SIMPLE_NUMBER_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

/**
 * 數字小鍵盤算式按鍵拼接純函式
 * 支援：'0'-'9', '.', '+', '-', '*', '/', '(', ')', '=', '±', 'BACKSPACE', 'CLEAR'
 * - 首次鍵入數字或 '.' 且 replaceAllOnFirstDigit === true 時取代舊預設值
 * - 鍵入運算子（+ - * / ( )）則直接串接於現有數值後
 */
export function applyKeypadToken(
  current: string,
  token: string,
  replaceAllOnFirstDigit: boolean
): string {
  if (token === 'CLEAR') {
    return '';
  }

  if (token === 'BACKSPACE') {
    return current.length > 0 ? current.slice(0, -1) : '';
  }

  if (token === '±') {
    const trimmed = current.trim();
    if (!trimmed) {
      return '-';
    }
    if (trimmed === '-') {
      return '';
    }
    if (SIMPLE_NUMBER_RE.test(trimmed)) {
      return trimmed.startsWith('-') ? trimmed.slice(1) : `-${trimmed}`;
    }
    if (trimmed.startsWith('-(') && trimmed.endsWith(')')) {
      return trimmed.slice(2, -1);
    }
    return `-(${trimmed})`;
  }

  if (token === '=') {
    if (current.startsWith('=')) {
      return current;
    }
    return `=${current}`;
  }

  if (DIGIT_TOKENS.has(token)) {
    if (replaceAllOnFirstDigit) {
      return token;
    }
    return current + token;
  }

  if (token === '.') {
    if (replaceAllOnFirstDigit) {
      return '0.';
    }
    const segments = current.split(/[+\-*/()\s=]/);
    const lastSeg = segments[segments.length - 1] ?? '';
    if (lastSeg.includes('.')) {
      return current;
    }
    return lastSeg.length === 0 ? `${current}0.` : `${current}.`;
  }

  if (OPERATOR_TOKENS.has(token)) {
    return current + token;
  }

  return current;
}
