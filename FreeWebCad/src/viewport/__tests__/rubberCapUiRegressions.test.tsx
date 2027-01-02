import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StateCreator, StoreApi, UseBoundStore } from 'zustand';

vi.mock('zustand', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zustand')>();
  const makeBoundStore = <T,>(
    initializer: StateCreator<T, [], []>
  ): UseBoundStore<StoreApi<T>> => {
    const api = actual.createStore<T>()(initializer);
    api.getInitialState = api.getState;
    const useBoundStore = ((selector?: (state: T) => unknown) =>
      actual.useStore(api, selector ?? ((s) => s))) as UseBoundStore<
      StoreApi<T>
    >;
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

import { BSplineTool } from '../tools/BSplineTool';
import { evaluateBSpline } from '../../utils/bsplineMath';
import { computeSketchBoundingBox } from '../utils/viewportBoundingBox';
import { handleDimensionPlacement } from '../dimension/dimensionPlacementHandlers';
import { BSplinePropertyPanel } from '../../ui/LeftPanel/BSplinePropertyPanel';
import { useSketchStore } from '../../store/useSketchStore';
import type { SketchBSplineEntity, SketchEntity } from '../../types/sketch';

const FRONT_PLANE = {
  id: 'plane-front',
  name: 'Front',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

describe('Rubber-cap UI & geometry helper regressions', () => {
  beforeEach(() => {
    useSketchStore.setState({
      entities: {},
      selectedEntityIds: [],
    });
  });

  it('Item 1: BSplineTool closes back to P0 as periodic curve without duplicating P0', () => {
    const tool = new BSplineTool({ degree: 3 });
    tool.onMouseDown({ x: 20, y: 0 });
    tool.onMouseDown({ x: 0, y: 20 });
    tool.onMouseDown({ x: -20, y: 0 });
    tool.onMouseDown({ x: 0, y: -20 });
    const closedRes = tool.onMouseDown({ x: 20.04, y: 0.02 });
    expect(closedRes.finished).toBe(true);
    expect(closedRes.entity?.periodic).toBe(true);
    expect(closedRes.entity?.poles).toHaveLength(4);

    if (closedRes.entity) {
      const start = evaluateBSpline(closedRes.entity, 0);
      const end = evaluateBSpline(closedRes.entity, 1);
      expect(Math.hypot(end.x - start.x, end.y - start.y)).toBeLessThan(1e-6);
    }
  });

  it('Item 3: handleDimensionPlacement rejects coincident duplicate corner points (prevents 0.00 dim)', () => {
    const entities: Record<string, SketchEntity> = {
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: 0, y: 0 }, end: { x: 50, y: 0 } },
      l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: 50, y: 0 }, end: { x: 50, y: 40 } },
    };
    const addConstraint = vi.fn();
    const handled = handleDimensionPlacement({
      target1: { type: 'POINT', entityId: 'l1', subIndex: 1, point: { x: 50, y: 0 } },
      target2: { type: 'POINT', entityId: 'l2', subIndex: 0, point: { x: 50, y: 0 } },
      currentTarget: null,
      pt: { x: 70, y: 10 },
      sx: 200,
      sy: 200,
      placingType: null,
      entities,
      pushSketchSnapshot: vi.fn(),
      addConstraint,
      setDimensionOffsets: vi.fn(),
      setDimensionOffset: vi.fn(),
      setDimensionAngles: vi.fn(),
      setDimensionAngle: vi.fn(),
      openDimensionInput: vi.fn(),
      setTarget1: vi.fn(),
      setTarget2: vi.fn(),
      setIsPlacing: vi.fn(),
      setPlacingType: vi.fn(),
      setStatusMessage: vi.fn(),
    });
    expect(handled).toBe(false);
    expect(addConstraint).not.toHaveBeenCalled();
  });

  it('Item 5: computeSketchBoundingBox includes BSPLINE and ELLIPSE bounds', () => {
    const bsp: SketchBSplineEntity = {
      id: 'bsp-fit',
      type: 'BSPLINE',
      degree: 3,
      poles: [
        { x: 100, y: 120 },
        { x: 160, y: 180 },
        { x: 220, y: 110 },
        { x: 250, y: 170 },
      ],
      periodic: false,
      isConstruction: false,
    };
    const box = computeSketchBoundingBox({ [bsp.id]: bsp }, FRONT_PLANE);
    expect(box.min.x).toBeLessThanOrEqual(100);
    expect(box.max.x).toBeGreaterThanOrEqual(250);
    expect(box.min.y).toBeLessThanOrEqual(110);
    expect(box.max.y).toBeGreaterThanOrEqual(180);
  });

  it('Item 6: BSplinePropertyPanel renders editable numeric X/Y inputs for control points', () => {
    const bsp: SketchBSplineEntity = {
      id: 'bsp-ui',
      type: 'BSPLINE',
      degree: 3,
      poles: [
        { x: 10, y: 20 },
        { x: 30, y: 40 },
        { x: 50, y: 20 },
        { x: 70, y: 0 },
      ],
      periodic: false,
      isConstruction: false,
    };
    useSketchStore.setState({
      entities: { [bsp.id]: bsp },
      selectedEntityIds: [bsp.id],
    });
    const html = renderToStaticMarkup(<BSplinePropertyPanel />);
    expect(html).toContain('data-testid="bspline-pole-x-0"');
    expect(html).toContain('data-testid="bspline-pole-y-0"');
    expect(html).toContain('data-testid="bspline-pole-x-3"');
    expect(html).toContain('value="10"');
    expect(html).toContain('value="20"');
  });

  it('Item 7: default sketch gridSize is 1mm and gridSnapEnabled defaults false', () => {
    const state = useSketchStore.getState();
    expect(state.gridSnapEnabled).toBe(false);
    expect(state.gridSize).toBe(1);
  });
});
