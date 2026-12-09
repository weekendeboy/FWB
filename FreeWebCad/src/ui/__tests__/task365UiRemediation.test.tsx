import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach } from 'vitest';
import {
  DraftPropertyManager,
  areSubShapeRefsEqual,
} from '../LeftPanel/DraftPropertyManager';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import type { TopoSubShapeRef } from '../../types/tnp';

function makeFaceRef(id: string): TopoSubShapeRef {
  return {
    persistentId: id,
    sourceFeatureId: 'pad-1',
    subType: 'FACE',
    localIndex: 1,
    fingerprint: {
      surfaceType: 'PLANE',
      centroid: { x: 0, y: 0, z: 0 },
      normalOrDirection: { x: 0, y: 1, z: 0 },
      areaOrLength: 100,
      adjacentSubShapeHashes: [],
    },
  };
}

describe('Task 3.65 (DEBT-308-3-03): DraftPropertyManager 狀態比對與安全渲染回歸測試', () => {
  beforeEach(() => {
    useUIStore.setState({
      activePropertyManager: { title: '拔模', featureType: 'DRAFT' },
      leftPanelMode: 'PROPERTY_MANAGER',
    });
  });

  it('areSubShapeRefsEqual prevents redundant setState allocation loops on identical subshapes', () => {
    const a1 = [makeFaceRef('f1'), makeFaceRef('f2')];
    const a2 = [makeFaceRef('f1'), makeFaceRef('f2')];
    const b = [makeFaceRef('f1'), makeFaceRef('f3')];

    expect(areSubShapeRefsEqual(a1, a2)).toBe(true);
    expect(areSubShapeRefsEqual(a1, b)).toBe(false);
    expect(areSubShapeRefsEqual(a1, [makeFaceRef('f1')])).toBe(false);
  });

  it('renders DraftPropertyManager SSR markup cleanly with neutral plane and pull direction sections', () => {
    const html = renderToStaticMarkup(<DraftPropertyManager />);
    expect(html).toContain('中性平面');
    expect(html).toContain('拔模角度');
    expect(html).toContain('拔模側面');
  });

  it('clearSketchSelection resets stale single selection cleanly before entering modification tools', () => {
    useSketchStore.getState().selectEntity('line-1', false);
    expect(useSketchStore.getState().selectedEntityIds).toEqual(['line-1']);
    useSketchStore.getState().clearSketchSelection();
    expect(useSketchStore.getState().selectedEntityIds).toEqual([]);
  });
});
