import { describe, it, expect, beforeEach } from 'vitest';
import {
  clamp01,
  computeJoystickVelocity,
  distanceToNormalizedZoom,
  normalizedZoomToDistance,
  orthoZoomToNormalized,
  normalizedToOrthoZoom,
  computeFitFrustum,
} from '../interaction/touchNavMath';
import {
  getSketchToolPrompt,
  getDimensionPlacementPrompt,
  isInitStatusMessage,
  shouldApplyStatusMessage,
} from '../../utils/sketchToolPrompts';
import { findCircleCenterLockConstraints } from '../sketchOverlay/SketchSelectionActionBar';
import { useUIStore } from '../../store/useUIStore';
import { useCadStore, createDefaultDocument } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { tryStartSketch } from '../../ui/CommandManager/sketchRibbon/sketchStarter';
import type { SketchConstraint } from '../../types/sketch';

describe('touchNavMath', () => {
  it('clamp01 handles NaN, negative, and >1 values', () => {
    expect(clamp01(Number.NaN)).toBe(0);
    expect(clamp01(-0.5)).toBe(0);
    expect(clamp01(0.42)).toBe(0.42);
    expect(clamp01(1.8)).toBe(1);
  });

  it('computeJoystickVelocity zeroes velocity inside deadzone', () => {
    const res = computeJoystickVelocity(3, 2, 40, 0.14);
    expect(res.vx).toBe(0);
    expect(res.vy).toBe(0);
    expect(res.magnitude).toBe(0);
    expect(Math.hypot(res.normX, res.normY)).toBeLessThanOrEqual(0.14);
  });

  it('computeJoystickVelocity is monotonic and clamped at max radius', () => {
    const low = computeJoystickVelocity(15, 0, 40, 0.14, 1.65);
    const mid = computeJoystickVelocity(28, 0, 40, 0.14, 1.65);
    const full = computeJoystickVelocity(40, 0, 40, 0.14, 1.65);
    const beyond = computeJoystickVelocity(120, 0, 40, 0.14, 1.65);

    expect(low.vx).toBeGreaterThan(0);
    expect(mid.vx).toBeGreaterThan(low.vx);
    expect(full.vx).toBeCloseTo(1, 5);
    expect(beyond.vx).toBeCloseTo(1, 5);
    expect(beyond.normX).toBeCloseTo(1, 5);
  });

  it('perspective distance <-> normalized zoom round-trips accurately', () => {
    const minD = 5;
    const maxD = 1200;
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const d = normalizedZoomToDistance(t, minD, maxD);
      const back = distanceToNormalizedZoom(d, minD, maxD);
      expect(back).toBeCloseTo(t, 6);
    }
    expect(normalizedZoomToDistance(0, minD, maxD)).toBeCloseTo(maxD, 4);
    expect(normalizedZoomToDistance(1, minD, maxD)).toBeCloseTo(minD, 4);
  });

  it('ortho zoom <-> normalized zoom round-trips accurately', () => {
    const minZ = 0.05;
    const maxZ = 25;
    for (const t of [0, 0.2, 0.5, 0.8, 1]) {
      const z = normalizedToOrthoZoom(t, minZ, maxZ);
      const back = orthoZoomToNormalized(z, minZ, maxZ);
      expect(back).toBeCloseTo(t, 6);
    }
    expect(normalizedToOrthoZoom(0, minZ, maxZ)).toBeCloseTo(minZ, 4);
    expect(normalizedToOrthoZoom(1, minZ, maxZ)).toBeCloseTo(maxZ, 4);
  });

  it('computeFitFrustum keeps full object width visible in portrait viewport', () => {
    const portrait = computeFitFrustum({
      sizeX: 100,
      sizeY: 60,
      sizeZ: 40,
      aspect: 390 / 844,
      vFovRad: (45 * Math.PI) / 180,
      margin: 1.3,
      perspectiveMargin: 1.5,
    });
    const landscape = computeFitFrustum({
      sizeX: 100,
      sizeY: 60,
      sizeZ: 40,
      aspect: 1440 / 900,
      vFovRad: (45 * Math.PI) / 180,
      margin: 1.3,
      perspectiveMargin: 1.5,
    });

    expect(portrait.orthoWidth).toBeGreaterThanOrEqual(100 * 1.3 - 1e-4);
    expect(portrait.orthoHeight).toBeGreaterThan(portrait.orthoWidth);
    expect(portrait.perspectiveDistance).toBeGreaterThan(landscape.perspectiveDistance);
  });

  it('computeFitFrustum uses 3D bounding-sphere radius for perspective distance', () => {
    const vFovRad = (45 * Math.PI) / 180;
    const cubeFit = computeFitFrustum({
      sizeX: 20,
      sizeY: 20,
      sizeZ: 20,
      aspect: 1280 / 720,
      vFovRad,
      margin: 1.3,
      perspectiveMargin: 1.5,
    });
    const expectedMinDist =
      ((Math.hypot(20, 20, 20) / 2) / Math.tan(vFovRad / 2)) * 1.5;
    expect(cubeFit.perspectiveDistance).toBeGreaterThanOrEqual(expectedMinDist - 1e-4);
  });
});

describe('sketchToolPrompts & status severity guard', () => {
  it('touch prompts omit desktop-only mouse/cursor wording', () => {
    const tools = [
      'SELECT',
      'LINE',
      'RECT',
      'CIRCLE',
      'ARC',
      'SMART_DIMENSION',
      'TRIM',
      'EXTEND',
      'SPLIT',
      'FILLET',
      'CHAMFER',
    ];
    for (const tool of tools) {
      const text = getSketchToolPrompt(tool, { isTouch: true, rectMode: 'CORNER', circleMode: 'CENTER' });
      expect(text).not.toContain('滑鼠');
      expect(text).not.toContain('游標');
    }
    const dimKinds = ['PARALLEL_LINES', 'ANGLE', 'TWO_CIRCLES', 'DIRECTIONAL', 'SINGLE'] as const;
    for (const kind of dimKinds) {
      const text = getDimensionPlacementPrompt(kind, true, 12.345);
      expect(text).not.toContain('滑鼠');
      expect(text).not.toContain('游標');
    }
  });

  it('shouldApplyStatusMessage blocks init messages while sketching', () => {
    expect(isInitStatusMessage('幾何核心已就緒')).toBe(true);
    expect(
      shouldApplyStatusMessage(
        { currentSeverity: 'info', lockedUntilMs: 0, activeSketchId: 'sk-1' },
        '幾何核心已就緒',
        'info',
        1000
      )
    ).toBe(false);
    expect(
      shouldApplyStatusMessage(
        { currentSeverity: 'info', lockedUntilMs: 0, activeSketchId: null },
        '幾何核心已就緒',
        'info',
        1000
      )
    ).toBe(true);
  });

  it('shouldApplyStatusMessage protects warning/error from info overwrite during lock window', () => {
    const state = { currentSeverity: 'warning' as const, lockedUntilMs: 5000, activeSketchId: 'sk-1' };
    expect(shouldApplyStatusMessage(state, '一般提示', 'info', 4000)).toBe(false);
    expect(shouldApplyStatusMessage(state, '一般提示', 'info', 6000)).toBe(true);
    expect(shouldApplyStatusMessage(state, '新錯誤', 'error', 4000)).toBe(true);
  });
});

describe('findCircleCenterLockConstraints', () => {
  it('finds active FIXED and COINCIDENT constraints locking circle center only', () => {
    const constraints: Record<string, SketchConstraint> = {
      c1: {
        id: 'c1',
        type: 'FIXED',
        targets: [{ entityId: 'circle-1', subIndex: 2 }],
        isDriving: false,
        isActive: true,
      },
      c2: {
        id: 'c2',
        type: 'COINCIDENT',
        targets: [
          { entityId: 'origin', subIndex: 0 },
          { entityId: 'circle-1', subIndex: 0 },
        ],
        isDriving: false,
        isActive: true,
      },
      c3: {
        id: 'c3',
        type: 'FIXED',
        targets: [{ entityId: 'circle-1', subIndex: 2 }],
        isDriving: false,
        isActive: false,
      },
      c4: {
        id: 'c4',
        type: 'DIAMETER',
        targets: [{ entityId: 'circle-1', subIndex: -1 }],
        value: 40,
        isDriving: true,
        isActive: true,
      },
      c5: {
        id: 'c5',
        type: 'COINCIDENT',
        targets: [{ entityId: 'circle-1', subIndex: 3 }],
        isDriving: false,
        isActive: true,
      },
      c6: {
        id: 'c6',
        type: 'COINCIDENT',
        targets: [{ entityId: 'other-line', subIndex: 0 }],
        isDriving: false,
        isActive: true,
      },
    };
    const matched = findCircleCenterLockConstraints('circle-1', constraints).map((c) => c.id);
    expect(matched).toEqual(['c1', 'c2']);
  });
});

describe('tryStartSketch touch vs desktop & status severity store', () => {
  beforeEach(() => {
    useCadStore.setState({
      document: createDefaultDocument('Test Part'),
      meshPayloads: [],
      selectedIds: [],
      selectedSubShapes: [],
    });
    useSketchStore.getState().cancelSketch();
    useHistoryStore.getState().clearHistory();
    useUIStore.setState({
      isWaitingForSketchPlane: false,
      sketchPlanePicker: null,
      statusSeverity: 'info',
      statusLockedUntilMs: 0,
      statusMessage: '就緒',
      layoutMode: 'DESKTOP',
    });
  });

  it('touch mode on empty doc opens SketchPlanePickerModal and returns false', () => {
    useUIStore.setState({ layoutMode: 'TABLET_PORTRAIT' });
    const started = tryStartSketch('CIRCLE');
    expect(started).toBe(false);
    expect(useUIStore.getState().isWaitingForSketchPlane).toBe(true);
    expect(useUIStore.getState().sketchPlanePicker?.requestedTool).toBe('CIRCLE');
    expect(useSketchStore.getState().isSketching).toBe(false);
  });

  it('desktop mode on empty doc auto-starts on plane-front and returns true', () => {
    useUIStore.setState({ layoutMode: 'DESKTOP' });
    const started = tryStartSketch('SELECT');
    expect(started).toBe(true);
    expect(useSketchStore.getState().isSketching).toBe(true);
    expect(useSketchStore.getState().supportPlaneId).toBe('plane-front');
  });

  it('confirmSketch pushes history snapshot on new sketch creation', () => {
    useSketchStore.getState().startSketch('sk-hist-1', 'plane-front');
    useSketchStore.getState().addEntity({
      id: 'c-hist-1',
      type: 'CIRCLE',
      center: { x: 0, y: 0 },
      radius: 15,
      isConstruction: false,
    });
    const beforePast = useHistoryStore.getState().past.length;
    useSketchStore.getState().confirmSketch();
    expect(useHistoryStore.getState().past.length).toBeGreaterThan(beforePast);
  });

  it('useUIStore status severity lock suppresses immediate info overwrite', () => {
    useUIStore.getState().setStatusMessage('圓心已被鎖定', { severity: 'warning', lockMs: 5000 });
    expect(useUIStore.getState().statusSeverity).toBe('warning');
    useUIStore.getState().setStatusMessage('一般提示訊息');
    expect(useUIStore.getState().statusMessage).toBe('圓心已被鎖定');
  });
});
