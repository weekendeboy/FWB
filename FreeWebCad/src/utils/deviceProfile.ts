export type UILayoutMode = 'DESKTOP' | 'TABLET_LANDSCAPE' | 'TABLET_PORTRAIT';

export type InputPreference = 'AUTO' | 'PEN_FIRST' | 'TOUCH_MODELING';

export interface LayoutDetectionParams {
  width: number;
  height: number;
  hasCoarsePointer: boolean;
  maxTouchPoints: number;
  forcedMode?: UILayoutMode | null;
}

const TABLET_MAX_WIDTH = 1366;
const NARROW_DESKTOP_BREAKPOINT = 900;

/**
 * 解析 URL query `?uiMode=tablet_landscape|tablet_portrait|desktop` 覆寫值。
 */
export function parseUIModeOverride(search: string): UILayoutMode | null {
  if (!search) {
    return null;
  }
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const raw = params.get('uiMode')?.trim().toLowerCase();
  switch (raw) {
    case 'tablet_landscape':
      return 'TABLET_LANDSCAPE';
    case 'tablet_portrait':
      return 'TABLET_PORTRAIT';
    case 'desktop':
      return 'DESKTOP';
    default:
      return null;
  }
}

/**
 * 依據視埠尺寸、指標精細度與觸控能力判定 UI 版面模式。
 * 純函式，無 DOM / window 副作用，供單元測試與狀態層共用。
 */
export function detectUILayoutMode(params: LayoutDetectionParams): UILayoutMode {
  if (params.forcedMode) {
    return params.forcedMode;
  }

  const isTouchDevice = params.hasCoarsePointer || params.maxTouchPoints > 0;
  if (isTouchDevice && params.width <= TABLET_MAX_WIDTH) {
    return params.width >= params.height ? 'TABLET_LANDSCAPE' : 'TABLET_PORTRAIT';
  }

  if (!isTouchDevice && params.width < NARROW_DESKTOP_BREAKPOINT) {
    return 'TABLET_PORTRAIT';
  }

  return 'DESKTOP';
}

export function isTabletLayout(mode: UILayoutMode): boolean {
  return mode === 'TABLET_LANDSCAPE' || mode === 'TABLET_PORTRAIT';
}

export function getInitialLayoutModeOverride(): UILayoutMode | null {
  if (typeof window === 'undefined' || !window.location) {
    return null;
  }
  return parseUIModeOverride(window.location.search ?? '');
}

export function readCurrentDeviceLayout(forcedMode?: UILayoutMode | null): UILayoutMode {
  if (forcedMode) {
    return forcedMode;
  }
  if (typeof window === 'undefined') {
    return 'DESKTOP';
  }

  const hasCoarsePointer =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false;
  const maxTouchPoints =
    typeof navigator !== 'undefined' && typeof navigator.maxTouchPoints === 'number'
      ? navigator.maxTouchPoints
      : 0;

  const width = typeof window.innerWidth === 'number' ? window.innerWidth : 1280;
  const height = typeof window.innerHeight === 'number' ? window.innerHeight : 800;

  return detectUILayoutMode({
    width,
    height,
    hasCoarsePointer,
    maxTouchPoints,
    forcedMode: null,
  });
}
