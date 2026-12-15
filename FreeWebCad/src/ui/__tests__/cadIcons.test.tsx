import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { StateCreator, StoreApi, UseBoundStore } from 'zustand';

vi.mock('zustand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zustand')>();
  const makeBoundStore = <T,>(
    initializer: StateCreator<T, [], []>
  ): UseBoundStore<StoreApi<T>> => {
    const api = actual.createStore<T>()(initializer);
    api.getInitialState = api.getState;
    const useBoundStore = ((selector?: (state: T) => unknown) =>
      actual.useStore(api, selector ?? ((s) => s))) as UseBoundStore<StoreApi<T>>;
    Object.assign(useBoundStore, api);
    return useBoundStore;
  };
  const customCreate = (<T,>(initializer?: StateCreator<T, [], []>) =>
    initializer !== undefined
      ? makeBoundStore(initializer)
      : makeBoundStore) as typeof actual.create;
  return {
    ...actual,
    create: customCreate,
    default: customCreate,
  };
});

import {
  CAD_ICON_PALETTE,
  FeatureTypeIcon,
  PadBossIcon,
  PocketCutIcon,
  RevolveBossIcon,
  RevolveCutIcon,
  SweepBossIcon,
  SweepCutIcon,
  LoftBossIcon,
  LoftCutIcon,
} from '../../components/icons/CadIcons';
import { CommandManager } from '../CommandManager/CommandManager';
import { HeadsUpViewToolbar } from '../../viewport/HeadsUpViewToolbar';
import { FaceContextToolbar } from '../../viewport/FaceContextToolbar';
import { FeatureManagerTree } from '../LeftPanel/FeatureManagerTree';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore } from '../../store/useCadStore';
import type { FeatureNode, FeatureType } from '../../types/features';

const ALL_FEATURE_TYPES: FeatureType[] = [
  'DATUM_PLANE',
  'DATUM_LINE',
  'DATUM_POINT',
  'COORDINATE_SYSTEM',
  'HELIX',
  'SPIRAL',
  'PROJECTED_CURVE',
  'SKETCH',
  'PAD',
  'POCKET',
  'HOLE',
  'REVOLVE',
  'GROOVE',
  'SWEEP',
  'LOFT',
  'FILLET',
  'CHAMFER',
  'THICK_SOLID',
  'DRAFT',
  'RIB',
  'BOOLEAN',
  'SPLIT_BODY',
  'EMBOSS_WRAP',
  'LINEAR_PATTERN',
  'CIRCULAR_PATTERN',
  'MIRRORED',
  'MOVE_BODY',
  'IMPORTED_SOLID',
  'SURFACE_EXTRUDE',
  'SURFACE_REVOLVE',
  'SURFACE_SWEEP',
  'SURFACE_LOFT',
  'SURFACE_BOUNDARY',
  'SURFACE_FILL',
  'SURFACE_GEOMFILL',
  'SURFACE_OFFSET',
  'SURFACE_EXTEND',
  'SURFACE_TRIM',
  'SURFACE_SEW',
  'SURFACE_THICKEN',
  'CUT_WITH_SURFACE',
  'REPLACE_FACE',
];

describe('Custom 24x24 Duotone Isometric CAD SVG Icon System', () => {
  beforeEach(() => {
    useCadStore.getState().createNewDocument('CadIconTestPart');
    useUIStore.getState().setActiveRibbonTab('FEATURES');
  });

  it('distinguishes Boss vs Cut semantic duotone colors across Pad/Revolve/Sweep/Loft', () => {
    const bossHtml = [
      renderToStaticMarkup(<PadBossIcon />),
      renderToStaticMarkup(<RevolveBossIcon />),
      renderToStaticMarkup(<SweepBossIcon />),
      renderToStaticMarkup(<LoftBossIcon />),
    ];
    const cutHtml = [
      renderToStaticMarkup(<PocketCutIcon />),
      renderToStaticMarkup(<RevolveCutIcon />),
      renderToStaticMarkup(<SweepCutIcon />),
      renderToStaticMarkup(<LoftCutIcon />),
    ];

    for (const html of bossHtml) {
      expect(html).toContain('viewBox="0 0 24 24"');
      expect(html).toContain(CAD_ICON_PALETTE.bossMid);
    }
    for (const html of cutHtml) {
      expect(html).toContain('viewBox="0 0 24 24"');
      expect(html).toContain(CAD_ICON_PALETTE.cutRed);
      expect(html).toContain(CAD_ICON_PALETTE.stockFill);
    }

    // 旋轉、掃掠與放樣應具備彼此獨立的 SVG 幾何路徑
    expect(new Set([...bossHtml, ...cutHtml]).size).toBe(8);
  });

  it('maps every FeatureType (plus Sweep/Loft Subtract and Scribe variants) to a 24x24 SVG', () => {
    const rendered = ALL_FEATURE_TYPES.map((type) =>
      renderToStaticMarkup(
        <FeatureTypeIcon feature={{ id: `f-${type}`, name: type, type, isVisible: true, isSuppressed: false } as FeatureNode} />
      )
    );
    for (const html of rendered) {
      expect(html).toContain('<svg');
      expect(html).toContain('viewBox="0 0 24 24"');
    }
    expect(new Set(rendered).size).toBe(ALL_FEATURE_TYPES.length);

    const sweepSub = renderToStaticMarkup(
      <FeatureTypeIcon
        feature={{ id: 'sw-cut', name: 'SWCut', type: 'SWEEP', operation: 'SUBTRACT', isVisible: true, isSuppressed: false } as FeatureNode}
      />
    );
    expect(sweepSub).toContain(CAD_ICON_PALETTE.cutRed);

    const loftSub = renderToStaticMarkup(
      <FeatureTypeIcon
        feature={{ id: 'lf-cut', name: 'LFCut', type: 'LOFT', operation: 'SUBTRACT', isVisible: true, isSuppressed: false } as FeatureNode}
      />
    );
    expect(loftSub).toContain(CAD_ICON_PALETTE.cutRed);
  });

  it('preserves CommandManager, FeatureManagerTree, HeadsUpViewToolbar, and FaceContextToolbar selectors', () => {
    const tabs = ['FEATURES', 'SKETCH', 'SURFACES', 'ASSEMBLY', 'EVALUATE'] as const;
    for (const tab of tabs) {
      useUIStore.getState().setActiveRibbonTab(tab);
      const html = renderToStaticMarkup(<CommandManager />);
      expect(html).toContain('viewBox="0 0 24 24"');
      expect(html).toContain('data-testid="btn-new-document"');
    }

    const treeHtml = renderToStaticMarkup(<FeatureManagerTree />);
    expect(treeHtml).toContain('data-testid="solid-bodies-toggle"');
    expect(treeHtml).toContain('data-testid="rollback-bar-handle"');

    const headsUpHtml = renderToStaticMarkup(<HeadsUpViewToolbar />);
    expect(headsUpHtml).toContain('aria-label="視角方位"');
    expect(headsUpHtml).toContain('title="整頁模式 / 最適大小 (快捷鍵: F)"');

    const faceCtxHtml = renderToStaticMarkup(
      <FaceContextToolbar
        visible
        position={{ x: 100, y: 100 }}
        planeDef={{
          id: 'plane-front',
          name: '前視基準面',
          origin: { x: 0, y: 0, z: 0 },
          normal: { x: 0, y: 0, z: 1 },
          xDir: { x: 1, y: 0, z: 0 },
          yDir: { x: 0, y: 1, z: 0 },
        }}
        featureId="pad-1"
        onStartSketch={() => {}}
        onNormalTo={() => {}}
        onEditFeature={() => {}}
      />
    );
    expect(faceCtxHtml).toContain('data-testid="context-btn-sketch"');
    expect(faceCtxHtml).toContain('data-testid="context-btn-normal-to"');
    expect(faceCtxHtml).toContain('data-testid="context-btn-edit-feature"');
  });
});
