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

const SOFTWARE_WEBGL_RENDERER_PATTERN =
  /swiftshader|llvmpipe|softpipe|software rasterizer|mesa offscreen|microsoft basic render/i;

let cachedSoftwareWebGL: boolean | null = null;

/**
 * 判斷 WebGL 渲染器名稱是否屬於純 CPU 軟體光柵化渲染器。
 */
export function isSoftwareWebGLRendererName(rendererName: string | null | undefined): boolean {
  if (!rendererName) return false;
  return SOFTWARE_WEBGL_RENDERER_PATTERN.test(rendererName);
}

/**
 * 一次性偵測目前執行環境是否使用軟體 WebGL 渲染器（如 CI SwiftShader / llvmpipe）。
 * 結果快取於模組層級，探測完成後立即釋放臨時 WebGL context（SSR / jsdom 安全）。
 */
export function detectSoftwareWebGLRenderer(): boolean {
  if (cachedSoftwareWebGL !== null) {
    return cachedSoftwareWebGL;
  }
  if (typeof document === 'undefined') {
    cachedSoftwareWebGL = false;
    return false;
  }
  try {
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 1;
    probeCanvas.height = 1;
    const gl =
      (probeCanvas.getContext('webgl2', { antialias: false }) as WebGL2RenderingContext | null) ??
      (probeCanvas.getContext('webgl', { antialias: false }) as WebGLRenderingContext | null);
    if (!gl) {
      cachedSoftwareWebGL = false;
      return false;
    }
    try {
      const debugExt = gl.getExtension('WEBGL_debug_renderer_info');
      const rawRenderer = debugExt
        ? gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL)
        : gl.getParameter(gl.RENDERER);
      const rendererName = typeof rawRenderer === 'string' ? rawRenderer : '';
      cachedSoftwareWebGL = isSoftwareWebGLRendererName(rendererName);
    } finally {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    return cachedSoftwareWebGL;
  } catch {
    cachedSoftwareWebGL = false;
    return false;
  }
}

/**
 * 依據當前版面模式與渲染器類型決定 Three.js WebGLRenderer 與渲染排程政策。
 * - DESKTOP（硬體 GPU）：維持原狀零回歸（high-performance、antialias、shadowMap、DPR<=2、連續渲染、即時 resize）。
 * - DESKTOP（軟體 WebGL）：關閉 MSAA/shadowMap、DPR=1、啟用閒置停幀，避免純 CPU 光柵化空轉。
 * - TABLET_LANDSCAPE / TABLET_PORTRAIT：default、關閉 MSAA/shadowMap、DPR<=1.5（軟體 <=1）、120ms resize 防抖、閒置停幀。
 */
export function resolveWebGLDevicePolicy(
  layoutMode: UILayoutMode,
  isSoftwareRenderer = false
): WebGLDevicePolicy {
  if (isTabletLayout(layoutMode)) {
    return {
      isTablet: true,
      powerPreference: 'default',
      antialias: false,
      shadowMapEnabled: false,
      maxPixelRatio: isSoftwareRenderer ? 1 : 1.5,
      resizeDebounceMs: TABLET_RESIZE_DEBOUNCE_MS,
      enableIdleThrottling: true,
    };
  }

  if (isSoftwareRenderer) {
    return {
      isTablet: false,
      powerPreference: 'default',
      antialias: false,
      shadowMapEnabled: false,
      maxPixelRatio: 1,
      resizeDebounceMs: 0,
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
