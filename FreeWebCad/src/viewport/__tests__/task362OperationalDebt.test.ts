/**
 * Task 3.62 單元與UI契約回歸測試（DEBT-308-1-01 ~ DEBT-308-1-08）
 * File: FreeWebCad/src/viewport/__tests__/task362OperationalDebt.test.ts
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { computeDefaultBooleanToolIds } from '../../ui/LeftPanel/BooleanPropertyManager';
import { inferDefaultRevolveAxis } from '../../ui/LeftPanel/revolveAxisInference';
import { findSnapInference } from '../interaction/snapInference';
import { handleDrawToolsPointerDown } from '../sketchOverlay/sketchDrawToolsHandler';
import { computeFingerprint } from '../../workers/cad/dagFingerprint';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { handleGlobalKeyDown } from '../../utils/hotkeys';
import { FeatureNode, PocketFeature } from '../../types/features';
import { Point2D, SketchConstraint, SketchEntity, SketchLineEntity } from '../../types/sketch';
import { EllipseTool } from '../tools/EllipseTool';
import { PartialEllipseTool } from '../tools/PartialEllipseTool';
import { ParabolaTool } from '../tools/ParabolaTool';
import { BSplineTool } from '../tools/BSplineTool';
import { PowerTrimTool } from '../tools/PowerTrimTool';
import type { SketchDrawState, SketchToolActionContext } from '../sketchOverlay/sketchOverlayTypes';

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number, isConstruction = false): SketchLineEntity {
  return {
    id,
    type: 'LINE',
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 },
    isConstruction,
  };
}

function createDrawContext(overrides: Partial<SketchToolActionContext> & {
  lineStart?: Point2D | null;
  addedConstraints?: SketchConstraint[];
  addedEntities?: SketchEntity[];
}): SketchToolActionContext {
  const addedConstraints = overrides.addedConstraints ?? [];
  const addedEntities = overrides.addedEntities ?? [];
  const noopSet = vi.fn();

  const drawState: SketchDrawState = {
    lineStart: overrides.lineStart ?? null,
    setLineStart: noopSet,
    lineStartSnap: null,
    setLineStartSnap: noopSet,
    polylineArcMode: false,
    setPolylineArcMode: noopSet,
    polylineLastDir: null,
    setPolylineLastDir: noopSet,
    polylineLastEntityId: null,
    setPolylineLastEntityId: noopSet,
    polylineFirstPt: null,
    setPolylineFirstPt: noopSet,
    rectStart: null,
    setRectStart: noopSet,
    rectStartSnap: null,
    setRectStartSnap: noopSet,
    circleCenter: null,
    setCircleCenter: noopSet,
    circleCenterSnap: null,
    setCircleCenterSnap: noopSet,
    circle3Step: 0,
    setCircle3Step: noopSet,
    circle3Pt1: null,
    setCircle3Pt1: noopSet,
    circle3Pt1Snap: null,
    setCircle3Pt1Snap: noopSet,
    circle3Pt2: null,
    setCircle3Pt2: noopSet,
    circle3Pt2Snap: null,
    setCircle3Pt2Snap: noopSet,
    arcStep: 0,
    setArcStep: noopSet,
    arcStartPt: null,
    setArcStartPt: noopSet,
    arcStartSnap: null,
    setArcStartSnap: noopSet,
    arcEndPt: null,
    setArcEndPt: noopSet,
    arcEndSnap: null,
    setArcEndSnap: noopSet,
    centerArcStep: 0,
    setCenterArcStep: noopSet,
    centerArcCenter: null,
    setCenterArcCenter: noopSet,
    centerArcCenterSnap: null,
    setCenterArcCenterSnap: noopSet,
    centerArcStart: null,
    setCenterArcStart: noopSet,
    centerArcStartSnap: null,
    setCenterArcStartSnap: noopSet,
    centerArcLastCursorAngleRef: { current: null },
    centerArcAccumulatedAngleRef: { current: 0 },
    tangentArcStep: 0,
    setTangentArcStep: noopSet,
    tangentArcStart: null,
    setTangentArcStart: noopSet,
    tangentArcDir: null,
    setTangentArcDir: noopSet,
    tangentRefEntityId: null,
    setTangentRefEntityId: noopSet,
    tangentRefSubIndex: 0,
    setTangentRefSubIndex: noopSet,
    polyCenter: null,
    setPolyCenter: noopSet,
    polyCenterSnap: null,
    setPolyCenterSnap: noopSet,
    rect3Step: 0,
    setRect3Step: noopSet,
    rect3Pt1: null,
    setRect3Pt1: noopSet,
    rect3Pt1Snap: null,
    setRect3Pt1Snap: noopSet,
    rect3Pt2: null,
    setRect3Pt2: noopSet,
    rect3Pt2Snap: null,
    setRect3Pt2Snap: noopSet,
    slotStep: 0,
    setSlotStep: noopSet,
    slotCenter1: null,
    setSlotCenter1: noopSet,
    slotCenter1Snap: null,
    setSlotCenter1Snap: noopSet,
    slotCenter2: null,
    setSlotCenter2: noopSet,
    slotCenter2Snap: null,
    setSlotCenter2Snap: noopSet,
    slotArcEnd: null,
    setSlotArcEnd: noopSet,
  };

  return {
    activeTool: 'LINE',
    pt: { x: 50, y: 0 },
    sx: 500,
    sy: 300,
    activeSnapState: null,
    isConstructionMode: false,
    rectMode: 'CORNER',
    rectCornerRadius: 2,
    circleMode: 'CENTER_RADIUS',
    arcMode: 'THREE_POINT',
    slotMode: 'STRAIGHT_CENTER_TO_CENTER',
    polygonSides: 6,
    polygonMode: 'CIRCUMSCRIBED',
    filletRadius: 5,
    filletPreserveCorner: false,
    chamferMode: 'EQUAL_DISTANCE',
    chamferDistance: 5,
    chamferDistance2: 5,
    chamferAngle: 45,
    entities: {},
    constraints: {},
    selectedEntityIds: [],
    drawState,
    pushSketchSnapshot: vi.fn(),
    undoSketch: vi.fn(),
    addEntity: (e) => {
      addedEntities.push(e);
    },
    addEntities: (es) => {
      addedEntities.push(...es);
    },
    addConstraints: (cs) => {
      addedConstraints.push(...cs);
    },
    solveSketch: vi.fn().mockResolvedValue({ converged: true, dof: 0, redundantConstraints: [], conflictingConstraints: [] }),
    setStatusMessage: vi.fn(),
    selectEntity: vi.fn(),
    selectEntities: vi.fn(),
    clearSketchSelection: vi.fn(),
    selectConstraint: vi.fn(),
    sketchToScreen: (p) => ({ x: 400 + p.x * 4, y: 300 - p.y * 4 }),
    screenToSketch: (sx, sy) => ({ x: (sx - 400) / 4, y: (300 - sy) / 4 }),
    ellipseTool: new EllipseTool(),
    partialEllipseTool: new PartialEllipseTool(),
    parabolaTool: new ParabolaTool(),
    bsplineTool: new BSplineTool(),
    trimTool: new PowerTrimTool(),
    ...overrides,
  };
}

describe('Task 3.62: Operational Debt Remediation (DEBT-308-1-01 ~ 08)', () => {
  beforeEach(() => {
    useSketchStore.getState().exitSketch();
    useSketchStore.getState().setAutoConstraintsEnabled(true);
    useUIStore.getState().setOrientationDialogOpen(false);
  });

  it('DEBT-308-1-01: computeFingerprint differentiates POCKET draftAngle changes', () => {
    const basePocket: PocketFeature = {
      id: 'pocket-1',
      name: 'Pocket1',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-1',
      depth: 10,
      isThroughAll: false,
      isSymmetric: false,
      isReversed: true,
    };
    const draftedPos: PocketFeature = { ...basePocket, draftAngle: 6 };
    const draftedNeg: PocketFeature = { ...basePocket, draftAngle: -6 };

    expect(computeFingerprint(basePocket)).not.toBe(computeFingerprint(draftedPos));
    expect(computeFingerprint(draftedPos)).not.toBe(computeFingerprint(draftedNeg));
  });

  it('DEBT-308-1-02: computeDefaultBooleanToolIds excludes previously consumed BOOLEAN/SPLIT_BODY tool bodies', () => {
    const revBase: FeatureNode = {
      id: 'rev-1',
      name: 'Base',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-1',
      axisRef: 'u-axis',
      angle: 360,
      isReversed: false,
    };
    const padRib1: FeatureNode = {
      id: 'pad-rib-1',
      name: 'Rib1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-2',
      depth: 12,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const bool1: FeatureNode = {
      id: 'bool-1',
      name: 'Union1',
      type: 'BOOLEAN',
      isVisible: true,
      isSuppressed: false,
      operation: 'FUSE',
      targetBodyFeatureId: 'rev-1',
      toolBodyFeatureIds: ['pad-rib-1'],
      simplifyResult: true,
    };
    const padCutTool: FeatureNode = {
      id: 'pad-cut-2',
      name: 'CutTool',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-3',
      depth: 8,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const splitConsumed: FeatureNode = {
      id: 'pad-split-victim',
      name: 'SplitVictim',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-4',
      depth: 5,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const splitFeat: FeatureNode = {
      id: 'split-1',
      name: 'Split1',
      type: 'SPLIT_BODY',
      isVisible: true,
      isSuppressed: false,
      mode: 'SPLIT',
      targetSolidFeatureIds: ['pad-split-victim'],
      tools: [],
      consumeCuttingSurfaces: true,
    };

    const allUpstream = [revBase, padRib1, bool1, splitConsumed, splitFeat, padCutTool];
    const solids = allUpstream.filter((f) => f.type !== 'SPLIT_BODY');
    const defaults = computeDefaultBooleanToolIds(allUpstream, solids);
    expect(defaults).toEqual(['pad-cut-2']);

    // When bool1 is suppressed, pad-rib-1 is still unconsumed
    const withSuppressedBool = [
      revBase,
      padRib1,
      { ...bool1, isSuppressed: true },
      padCutTool,
    ];
    expect(computeDefaultBooleanToolIds(withSuppressedBool, withSuppressedBool)).toEqual([
      'pad-rib-1',
      'pad-cut-2',
    ]);
  });

  it('DEBT-308-1-03: findSnapInference rejects 1.0° oblique lines at 0.75° tol and respects autoConstraintsEnabled=false', () => {
    const sketchToScreen = (p: Point2D) => ({ x: 400 + p.x * 4, y: 300 - p.y * 4 });
    const refPoint = { x: 10, y: 20 };

    // 71.5 mm horizontal, 1.25 mm vertical => ~1.00° (5 px screen dy < 6 px, rejected by 0.75° angle tol)
    const obliquePt = { x: 81.5, y: 21.25 };
    const obliqueScr = sketchToScreen(obliquePt);
    const obliqueSnap = findSnapInference(
      obliquePt,
      {},
      { refPoint, sketchToScreen },
      obliqueScr.x,
      obliqueScr.y
    );
    expect(obliqueSnap?.type).not.toBe('HORIZONTAL');

    // Without sketchToScreen (world fallback): 1.03° should NOT snap even though dy=1.8 <= thresholdWorld=2.0
    const worldObliqueSnap = findSnapInference(
      { x: 110, y: 21.8 },
      {},
      { refPoint, thresholdWorld: 2.0 }
    );
    expect(worldObliqueSnap?.type).not.toBe('HORIZONTAL');

    // True horizontal within 0.4° STILL snaps in both modes
    const trueHorizPt = { x: 81.5, y: 20.45 };
    const trueHorizScr = sketchToScreen(trueHorizPt);
    const trueHorizSnap = findSnapInference(
      trueHorizPt,
      {},
      { refPoint, sketchToScreen },
      trueHorizScr.x,
      trueHorizScr.y
    );
    expect(trueHorizSnap?.type).toBe('HORIZONTAL');

    // autoConstraintsEnabled = false suppresses LINE HORIZONTAL auto-constraint even when snap guide is true
    useSketchStore.getState().setAutoConstraintsEnabled(false);
    const addedConstraints: SketchConstraint[] = [];
    const addedEntities: SketchEntity[] = [];
    const ctx = createDrawContext({
      activeTool: 'LINE',
      lineStart: { x: 0, y: 0 },
      pt: { x: 50, y: 0 },
      activeSnapState: { point: { x: 50, y: 0 }, type: 'HORIZONTAL', isSelfAlignment: true },
      addedConstraints,
      addedEntities,
    });
    const handled = handleDrawToolsPointerDown(ctx);
    expect(handled).toBe(true);
    expect(addedEntities).toHaveLength(1);
    expect(addedConstraints).toEqual([]);
  });

  it('DEBT-308-1-04: inferDefaultRevolveAxis prefers centerlines, else y=0 one-sided regular line -> u-axis, else fallback', () => {
    const cl = makeLine('cl-1', 0, -10, 0, 10, true);
    const regY0 = makeLine('l-1', 10, 0, 50, 0, false);
    const regTop = makeLine('l-2', 50, 0, 50, 20, false);
    const regCross = makeLine('l-3', 50, -5, 10, 10, false);

    // 1. Centerline always wins
    expect(inferDefaultRevolveAxis([cl], [regY0, regTop], 'v-axis')).toBe('cl-1');

    // 2. No centerline + y=0 edge + all vertices y >= 0 -> 'u-axis'
    expect(inferDefaultRevolveAxis([], [regY0, regTop], 'v-axis')).toBe('u-axis');
    expect(inferDefaultRevolveAxis([], [regY0, regTop], 'axis-y')).toBe('u-axis');

    // 3. No centerline + y=0 edge + all vertices y <= 0 -> 'u-axis'
    const regBot = makeLine('l-bot', 50, 0, 50, -15, false);
    expect(inferDefaultRevolveAxis([], [regY0, regBot], 'axis-y')).toBe('u-axis');

    // 4. Crossing both sides of y=0 -> fallback
    expect(inferDefaultRevolveAxis([], [regY0, regCross], 'v-axis')).toBe('v-axis');
    expect(inferDefaultRevolveAxis([], [regY0, regCross], 'axis-y')).toBe('axis-y');
  });

  it('DEBT-308-1-05 & 07 & 08: Space key toggles orientation dialog and static architecture/UI wiring matches contract', () => {
    expect(useUIStore.getState().isOrientationDialogOpen).toBe(false);
    handleGlobalKeyDown({
      key: ' ',
      code: 'Space',
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      target: null,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(useUIStore.getState().isOrientationDialogOpen).toBe(true);

    const srcRoot = path.resolve(__dirname, '../..');
    const toolbarSrc = fs.readFileSync(path.join(srcRoot, 'viewport/HeadsUpViewToolbar.tsx'), 'utf8');
    expect(toolbarSrc).toContain('isOrientationDialogOpen');
    expect(toolbarSrc).toContain("new CustomEvent('fwc-set-orientation'");
    expect(toolbarSrc).not.toContain('onClick={() => {}}');

    const threeSceneSrc = fs.readFileSync(path.join(srcRoot, 'viewport/hooks/useThreeScene.ts'), 'utf8');
    expect(threeSceneSrc).toContain("window.addEventListener('fwc-set-orientation'");
    expect(threeSceneSrc).toContain('controller.setOrientation(');

    const ribbonSrc = fs.readFileSync(path.join(srcRoot, 'ui/CommandManager/SketchRibbon.tsx'), 'utf8');
    expect(ribbonSrc).toContain('自動約束');
    expect(ribbonSrc).toContain('setAutoConstraintsEnabled');

    const draftSrc = fs.readFileSync(path.join(srcRoot, 'ui/LeftPanel/DraftPropertyManager.tsx'), 'utf8');
    expect(draftSrc).toContain('previewTimerRef');
    expect(draftSrc).toContain('clearPendingPreview();');

    const padSrc = fs.readFileSync(path.join(srcRoot, 'ui/LeftPanel/PadPropertyManager.tsx'), 'utf8');
    expect(padSrc).toContain('Math.abs(editingFeature.draftAngle) > 1e-4');

    const pocketSrc = fs.readFileSync(path.join(srcRoot, 'ui/LeftPanel/PocketPropertyManager.tsx'), 'utf8');
    expect(pocketSrc).toContain('Math.max(-60, Math.min(60, res.value))');

    const helperSrc = fs.readFileSync(
      path.resolve(srcRoot, '../e2e/helpers/fullUiCadHelper.ts'),
      'utf8'
    );
    expect(helperSrc).toContain('surfaceOfRevolution');
    expect(helperSrc).toContain('assertClean');
    expect(helperSrc).toContain('setStandardViewUI');
  });
});
