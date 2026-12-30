/**
 * 平板 WebGL 初始化、閒置節流與邊緣防誤觸純函式政策模組
 * File: FreeWebCad/src/viewport/webglTabletPolicy.ts
 *
 * 無 React / DOM 副作用，供 useThreeScene 與單元測試共用。
 */

import { isTabletLayout, type UILayoutMode } from '../utils/deviceProfile';

export const TABLET_EDGE_SWIPE_GUARD_PX = 24;
export const TABLET_IDLE_RENDER_TIMEOUT_MS = 1500;
export const TABLET_RESIZE_DEBOUNCE_MS = 120;

export interface WebGLDevicePolicy {
  isTablet: boolean;
  powerPreference: WebGLPowerPreference;
  antialias: boolean;
  shadowMapEnabled: boolean;
  maxPixelRatio: number;
  resizeDebounceMs: number;
  enableIdleThrottling: boolean;
}

/**
 * 依據當前版面模式決定 Three.js WebGLRenderer 與渲染排程政策。
 * - DESKTOP 維持原狀零回歸：high-performance、antialias、shadowMap、DPR<=2、連續渲染、即時 resize。
 * - TABLET_LANDSCAPE / TABLET_PORTRAIT：default、關閉 MSAA/shadowMap、DPR<=1.5、120ms resize 防抖、閒置停幀。
 */
export function resolveWebGLDevicePolicy(layoutMode: UILayoutMode): WebGLDevicePolicy {
  if (isTabletLayout(layoutMode)) {
    return {
      isTablet: true,
      powerPreference: 'default',
      antialias: false,
      shadowMapEnabled: false,
      maxPixelRatio: 1.5,
      resizeDebounceMs: TABLET_RESIZE_DEBOUNCE_MS,
      enableIdleThrottling: true,
    };
  }

  return {
    isTablet: false,
    powerPreference: 'high-performance',
    antialias: true,
    shadowMapEnabled: true,
    maxPixelRatio: 2,
    resizeDebounceMs: 0,
    enableIdleThrottling: false,
  };
}

/**
 * 判定觸點是否落於螢幕左右邊緣側滑返回保護區。
 */
export function isInEdgeSwipeGuardZone(
  clientX: number,
  viewportWidth: number,
  guardPx: number = TABLET_EDGE_SWIPE_GUARD_PX
): boolean {
  return clientX <= guardPx || clientX >= viewportWidth - guardPx;
}
