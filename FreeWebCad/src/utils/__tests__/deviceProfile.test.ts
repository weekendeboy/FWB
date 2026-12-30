import { describe, it, expect, beforeEach } from 'vitest';
import {
  detectUILayoutMode,
  isTabletLayout,
  parseUIModeOverride,
} from '../deviceProfile';
import { useUIStore } from '../../store/useUIStore';

describe('deviceProfile', () => {
  describe('detectUILayoutMode', () => {
    it('returns DESKTOP for standard desktop viewport (1280x800, no touch)', () => {
      expect(
        detectUILayoutMode({
          width: 1280,
          height: 800,
          hasCoarsePointer: false,
          maxTouchPoints: 0,
        })
      ).toBe('DESKTOP');
    });

    it('returns TABLET_LANDSCAPE for tablet landscape viewport (1194x834, touch)', () => {
      expect(
        detectUILayoutMode({
          width: 1194,
          height: 834,
          hasCoarsePointer: true,
          maxTouchPoints: 5,
        })
      ).toBe('TABLET_LANDSCAPE');
    });

    it('returns TABLET_PORTRAIT for tablet portrait viewport (834x1194, touch)', () => {
      expect(
        detectUILayoutMode({
          width: 834,
          height: 1194,
          hasCoarsePointer: false,
          maxTouchPoints: 5,
        })
      ).toBe('TABLET_PORTRAIT');
    });

    it('returns TABLET_LANDSCAPE at 1366px width boundary for touch devices', () => {
      expect(
        detectUILayoutMode({
          width: 1366,
          height: 1024,
          hasCoarsePointer: true,
          maxTouchPoints: 10,
        })
      ).toBe('TABLET_LANDSCAPE');
    });

    it('returns DESKTOP for large touch screens wider than 1366px', () => {
      expect(
        detectUILayoutMode({
          width: 1440,
          height: 900,
          hasCoarsePointer: true,
          maxTouchPoints: 10,
        })
      ).toBe('DESKTOP');
    });

    it('returns TABLET_PORTRAIT for narrow non-touch viewports (< 900px)', () => {
      expect(
        detectUILayoutMode({
          width: 850,
          height: 900,
          hasCoarsePointer: false,
          maxTouchPoints: 0,
        })
      ).toBe('TABLET_PORTRAIT');
    });

    it('respects forcedMode override regardless of dimensions or pointer', () => {
      expect(
        detectUILayoutMode({
          width: 1280,
          height: 800,
          hasCoarsePointer: false,
          maxTouchPoints: 0,
          forcedMode: 'TABLET_PORTRAIT',
        })
      ).toBe('TABLET_PORTRAIT');

      expect(
        detectUILayoutMode({
          width: 834,
          height: 1194,
          hasCoarsePointer: true,
          maxTouchPoints: 5,
          forcedMode: 'DESKTOP',
        })
      ).toBe('DESKTOP');
    });
  });

  describe('isTabletLayout', () => {
    it('identifies tablet modes correctly', () => {
      expect(isTabletLayout('DESKTOP')).toBe(false);
      expect(isTabletLayout('TABLET_LANDSCAPE')).toBe(true);
      expect(isTabletLayout('TABLET_PORTRAIT')).toBe(true);
    });
  });

  describe('parseUIModeOverride', () => {
    it('parses valid query parameter overrides case-insensitively', () => {
      expect(parseUIModeOverride('?uiMode=tablet_landscape')).toBe('TABLET_LANDSCAPE');
      expect(parseUIModeOverride('?uiMode=TABLET_PORTRAIT')).toBe('TABLET_PORTRAIT');
      expect(parseUIModeOverride('?foo=1&uiMode=desktop')).toBe('DESKTOP');
      expect(parseUIModeOverride('uiMode=tablet_landscape')).toBe('TABLET_LANDSCAPE');
    });

    it('returns null for missing or invalid values', () => {
      expect(parseUIModeOverride('')).toBeNull();
      expect(parseUIModeOverride('?uiMode=phone')).toBeNull();
      expect(parseUIModeOverride('?other=value')).toBeNull();
    });
  });

  describe('useUIStore adaptive UI integration', () => {
    beforeEach(() => {
      useUIStore.setState({
        layoutMode: 'DESKTOP',
        layoutModeOverride: null,
        isLeftDrawerOpen: true,
        inputPreference: 'AUTO',
        activePropertyManager: null,
        leftPanelMode: 'FEATURE_MANAGER',
      });
    });

    it('collapses left drawer when entering tablet mode without active PropertyManager', () => {
      useUIStore.getState().setLayoutMode('TABLET_LANDSCAPE');
      expect(useUIStore.getState().layoutMode).toBe('TABLET_LANDSCAPE');
      expect(useUIStore.getState().isLeftDrawerOpen).toBe(false);

      useUIStore.getState().toggleLeftDrawer();
      expect(useUIStore.getState().isLeftDrawerOpen).toBe(true);

      useUIStore.getState().setLeftDrawerOpen(false);
      expect(useUIStore.getState().isLeftDrawerOpen).toBe(false);
    });

    it('automatically opens left drawer when openPropertyManager is called in tablet mode', () => {
      useUIStore.getState().setLayoutMode('TABLET_PORTRAIT');
      expect(useUIStore.getState().isLeftDrawerOpen).toBe(false);

      useUIStore.getState().openPropertyManager({
        title: '伸長填料 (Pad)',
        featureType: 'PAD',
      });

      expect(useUIStore.getState().leftPanelMode).toBe('PROPERTY_MANAGER');
      expect(useUIStore.getState().isLeftDrawerOpen).toBe(true);
    });

    it('updates layoutModeOverride and inputPreference cleanly', () => {
      useUIStore.getState().setLayoutModeOverride('TABLET_LANDSCAPE');
      expect(useUIStore.getState().layoutModeOverride).toBe('TABLET_LANDSCAPE');
      expect(useUIStore.getState().layoutMode).toBe('TABLET_LANDSCAPE');
      expect(useUIStore.getState().isLeftDrawerOpen).toBe(false);

      useUIStore.getState().setInputPreference('PEN_FIRST');
      expect(useUIStore.getState().inputPreference).toBe('PEN_FIRST');

      useUIStore.getState().setInputPreference('TOUCH_MODELING');
      expect(useUIStore.getState().inputPreference).toBe('TOUCH_MODELING');
    });

    it('restores left drawer open state when switching back to DESKTOP', () => {
      useUIStore.getState().setLayoutMode('TABLET_LANDSCAPE');
      expect(useUIStore.getState().isLeftDrawerOpen).toBe(false);

      useUIStore.getState().setLayoutMode('DESKTOP');
      expect(useUIStore.getState().isLeftDrawerOpen).toBe(true);
    });
  });
});
