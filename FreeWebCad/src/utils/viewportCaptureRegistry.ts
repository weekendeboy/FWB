/**
 * 視埠多視角 PNG 截圖回呼註冊表 (供 Headless asm.captureInspectionViews 使用)
 * File: FreeWebCad/src/utils/viewportCaptureRegistry.ts
 */

export type InspectionViewPreset = 'iso' | 'front' | 'top' | 'right';

export interface CaptureInspectionViewOptions {
  presets: InspectionViewPreset[];
  width?: number;
  height?: number;
}

export interface CapturedInspectionView {
  preset: InspectionViewPreset;
  width: number;
  height: number;
  dataUrl: string;
}

export type ViewportCaptureHandler = (
  options: CaptureInspectionViewOptions
) => Promise<CapturedInspectionView[]>;

let activeCaptureHandler: ViewportCaptureHandler | null = null;

export function registerViewportCaptureHandler(handler: ViewportCaptureHandler | null): void {
  activeCaptureHandler = handler;
}

export function getViewportCaptureHandler(): ViewportCaptureHandler | null {
  return activeCaptureHandler;
}
