/**
 * 平板多點觸控與觸控筆手勢純函式／常數工具 (touchGestureState)
 * File: FreeWebCad/src/viewport/interaction/touchGestureState.ts
 *
 * 無 DOM / Three.js 副作用，便於單元測試與跨層共用：
 * 1. Pointer 拖曳防抖門檻常數（滑鼠 4px、手指 10px、觸控筆 5px）
 * 2. 長按快顯與防掌壓時間窗常數（450ms）
 * 3. 動態螢幕像素拾取半徑計算
 * 4. 防掌壓判定（僅針對單指 touch；雙指導覽永不阻斷）
 * 5. 雙指 Pinch/Pan 幾何計算（嚴禁三指手勢）
 */

import type { InputPreference } from '../../utils/deviceProfile';

export const MOUSE_DRAG_THRESHOLD_PX = 4;
export const TOUCH_DRAG_THRESHOLD_PX = 10;
export const MATE_TOUCH_DRAG_THRESHOLD_PX = 16;
export const PEN_DRAG_THRESHOLD_PX = 5;

export const LONG_PRESS_DELAY_MS = 450;
export const PALM_REJECTION_WINDOW_MS = 450;
export const TOUCH_NAV_COOLDOWN_MS = 180;

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface PalmRejectionParams {
  pointerType: string;
  activeTouchCount: number;
  inputPreference: InputPreference;
  nowMs: number;
  lastPenActiveMs: number;
}

export interface TwoFingerGestureDelta {
  isValid: boolean;
  panDelta: { dx: number; dy: number };
  pinchScale: number;
  prevMidpoint: ScreenPoint;
  midpoint: ScreenPoint;
  prevDistance: number;
  currDistance: number;
}

/**
 * 依據指標類型取得防手震拖曳啟動門檻（螢幕像素）
 */
export function getDragThresholdPx(pointerType: string): number {
  if (pointerType === 'touch') {
    return TOUCH_DRAG_THRESHOLD_PX;
  }
  if (pointerType === 'pen') {
    return PEN_DRAG_THRESHOLD_PX;
  }
  return MOUSE_DRAG_THRESHOLD_PX;
}

/**
 * 依據指標類型動態計算拾取像素半徑：
 * - touch: 放大至 Math.max(20, baseRadius * 2.6)（預設 7 -> 20px）
 * - mouse / pen: 維持原 baseRadius（預設 7px）
 */
export function getPickPixelRadius(pointerType: string, baseRadius = 7): number {
  if (pointerType === 'touch') {
    return Math.max(20, baseRadius * 2.6);
  }
  return baseRadius;
}

/**
 * 防掌壓判定：
 * - 僅抑制單指 `touch`（activeTouchCount === 1）誤觸選取／框選
 * - 雙指導覽（activeTouchCount === 2）或多指永不攔截
 * - 若使用者偏好為 PEN_FIRST，或距上次觸控筆活動仍在 PALM_REJECTION_WINDOW_MS 內，則回傳 true
 */
export function shouldRejectPalmTouch(params: PalmRejectionParams): boolean {
  if (params.pointerType !== 'touch') {
    return false;
  }
  if (params.activeTouchCount !== 1) {
    return false;
  }
  if (params.inputPreference === 'PEN_FIRST') {
    return true;
  }
  if (
    Number.isFinite(params.lastPenActiveMs) &&
    params.lastPenActiveMs >= 0 &&
    params.nowMs - params.lastPenActiveMs >= 0 &&
    params.nowMs - params.lastPenActiveMs <= PALM_REJECTION_WINDOW_MS
  ) {
    return true;
  }
  return false;
}

/**
 * 計算兩指前後螢幕座標對應之中點位移 (Pan) 與距離比 (Pinch Zoom)
 * 注意：僅供 2 指手勢使用，嚴禁實作三指以上手勢。
 */
export function computeTwoFingerGesture(
  prevP1: ScreenPoint,
  prevP2: ScreenPoint,
  currP1: ScreenPoint,
  currP2: ScreenPoint
): TwoFingerGestureDelta {
  const prevMidpoint: ScreenPoint = {
    x: (prevP1.x + prevP2.x) * 0.5,
    y: (prevP1.y + prevP2.y) * 0.5,
  };
  const midpoint: ScreenPoint = {
    x: (currP1.x + currP2.x) * 0.5,
    y: (currP1.y + currP2.y) * 0.5,
  };
  const panDelta = {
    dx: midpoint.x - prevMidpoint.x,
    dy: midpoint.y - prevMidpoint.y,
  };
  const prevDistance = Math.hypot(prevP2.x - prevP1.x, prevP2.y - prevP1.y);
  const currDistance = Math.hypot(currP2.x - currP1.x, currP2.y - currP1.y);
  const isValid =
    Number.isFinite(prevDistance) &&
    Number.isFinite(currDistance) &&
    prevDistance > 1e-4 &&
    currDistance > 1e-4;
  const pinchScale = isValid ? currDistance / prevDistance : 1;

  return {
    isValid,
    panDelta,
    pinchScale,
    prevMidpoint,
    midpoint,
    prevDistance,
    currDistance,
  };
}

/**
 * 視埠內懸浮工具列防溢位箝位
 */
export function clampContextToolbarPosition(
  rawX: number,
  rawY: number,
  containerWidth: number,
  containerHeight: number,
  toolbarWidth = 300,
  toolbarHeight = 56,
  margin = 10
): ScreenPoint {
  const maxX = Math.max(margin, containerWidth - toolbarWidth - margin);
  const maxY = Math.max(margin, containerHeight - toolbarHeight - margin);
  return {
    x: Math.min(Math.max(margin, rawX), maxX),
    y: Math.min(Math.max(margin, rawY), maxY),
  };
}
