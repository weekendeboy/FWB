import { renderToStaticMarkup } from 'react-dom/server';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  LoftSectionOrderList,
  resolveDefaultLoftSections,
} from '../LeftPanel/LoftPropertyManager';
import { StatusBar, StatusBarModelActivity } from '../StatusBar/StatusBar';
import { useCadStore } from '../../store/useCadStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useUIStore } from '../../store/useUIStore';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { FeatureNode, SketchFeature, PadFeature } from '../../types/features';
import type { Point2D, SnapInference, SketchConstraint } from '../../types/sketch';
import { handleDrawToolsPointerDown } from '../../viewport/sketchOverlay/sketchDrawToolsHandler';
import type { SketchDrawState, SketchToolActionContext } from '../../viewport/sketchOverlay/sketchOverlayTypes';
import { EllipseTool } from '../../viewport/tools/EllipseTool';
import { PartialEllipseTool } from '../../viewport/tools/PartialEllipseTool';
import { ParabolaTool } from '../../viewport/tools/ParabolaTool';
import { BSplineTool } from '../../viewport/tools/BSplineTool';
import { PowerTrimTool } from '../../viewport/tools/PowerTrimTool';

function makeSketch(id: string, name: string): SketchFeature {
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {},
    constraints: {},
  };
}

function makePad(id: string, sketchId: string): PadFeature {
  return {
    id,
    name: id,
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId,
    depth: 10,
    isSymmetric: false,
    isReversed: false,
  };
}

function makeDummyRect3Context(overrides: {
  pt: Point2D;
  rect3Step: 0 | 1 | 2;
  rect3Pt1: Point2D | null;
  rect3Pt2: Point2D | null;
  rect3Pt1Snap: SnapInference | null;
  rect3Pt2Snap: SnapInference | null;
  activeSnapState: SnapInference | null;
}): SketchToolActionContext {
  const noop = () => {};
  const drawState: SketchDrawState = {
    lineStart: null,
    setLineStart: noop,
    lineStartSnap: null,
    setLineStartSnap: noop,
    polylineArcMode: false,
    setPolylineArcMode: noop,
    polylineLastDir: null,
    setPolylineLastDir: noop,
    polylineLastEntityId: null,
    setPolylineLastEntityId: noop,
    polylineFirstPt: null,
    setPolylineFirstPt: noop,
    rectStart: null,
    setRectStart: noop,
    rectStartSnap: null,
    setRectStartSnap: noop,
    circleCenter: null,
    setCircleCenter: noop,
    circleCenterSnap: null,
    setCircleCenterSnap: noop,
    circle3Step: 0,
    setCircle3Step: noop,
    circle3Pt1: null,
    setCircle3Pt1: noop,
    circle3Pt1Snap: null,
    setCircle3Pt1Snap: noop,
    circle3Pt2: null,
    setCircle3Pt2: noop,
    circle3Pt2Snap: null,
    setCircle3Pt2Snap: noop,
    arcStep: 0,
    setArcStep: noop,
    arcStartPt: null,
    setArcStartPt: noop,
    arcStartSnap: null,
    setArcStartSnap: noop,
    arcEndPt: null,
    setArcEndPt: noop,
    arcEndSnap: null,
    setArcEndSnap: noop,
    centerArcStep: 0,
    setCenterArcStep: noop,
    centerArcCenter: null,
    setCenterArcCenter: noop,
    centerArcCenterSnap: null,
    setCenterArcCenterSnap: noop,
    centerArcStart: null,
    setCenterArcStart: noop,
    centerArcStartSnap: null,
    setCenterArcStartSnap: noop,
    centerArcLastCursorAngleRef: { current: null },
    centerArcAccumulatedAngleRef: { current: 0 },
    tangentArcStep: 0,
    setTangentArcStep: noop,
    tangentArcStart: null,
    setTangentArcStart: noop,
    tangentArcDir: null,
    setTangentArcDir: noop,
    tangentRefEntityId: null,
    setTangentRefEntityId: noop,
    tangentRefSubIndex: 0,
    setTangentRefSubIndex: noop,
    polyCenter: null,
    setPolyCenter: noop,
    polyCenterSnap: null,
    setPolyCenterSnap: noop,
    rect3Step: overrides.rect3Step,
    setRect3Step: noop,
    rect3Pt1: overrides.rect3Pt1,
    setRect3Pt1: noop,
    rect3Pt1Snap: overrides.rect3Pt1Snap,
    setRect3Pt1Snap: noop,
    rect3Pt2: overrides.rect3Pt2,
    setRect3Pt2: noop,
    rect3Pt2Snap: overrides.rect3Pt2Snap,
    setRect3Pt2Snap: noop,
    slotStep: 0,
    setSlotStep: noop,
    slotCenter1: null,
    setSlotCenter1: noop,
    slotCenter1Snap: null,
    setSlotCenter1Snap: noop,
    slotCenter2: null,
    setSlotCenter2: noop,
    slotCenter2Snap: null,
    setSlotCenter2Snap: noop,
    slotArcEnd: null,
    setSlotArcEnd: noop,
  };
  return {
    activeTool: 'RECT',
    pt: overrides.pt,
    sx: 0,
    sy: 0,
    activeSnapState: overrides.activeSnapState,
    isConstructionMode: false,
    rectMode: '3POINT',
    rectCornerRadius: 0,
    circleMode: 'CENTER',
    arcMode: '3POINT',
    slotMode: 'STRAIGHT',
    polygonSides: 6,
    polygonMode: 'INSCRIBED',
    filletRadius: 5,
    filletPreserveCorner: false,
    chamferMode: 'EQUAL_DISTANCE',
    chamferDistance: 2,
    chamferDistance2: 2,
    chamferAngle: 45,
    entities: {},
    constraints: {},
    selectedEntityIds: [],
    drawState,
    pushSketchSnapshot: () => useSketchStore.getState().pushSketchSnapshot(),
    undoSketch: noop,
    addEntity: (e) => useSketchStore.getState().addEntity(e),
    addEntities: (es) => useSketchStore.getState().addEntities(es),
    addConstraints: (cs) => useSketchStore.getState().addConstraints(cs),
    solveSketch: async () => useSketchStore.getState().solveSketch(),
    setStatusMessage: vi.fn(),
    selectEntity: noop,
    selectEntities: noop,
    clearSketchSelection: noop,
    selectConstraint: noop,
    sketchToScreen: (p) => ({ x: p.x, y: -p.y }),
    screenToSketch: (sx, sy) => ({ x: sx, y: -sy }),
    ellipseTool: new EllipseTool(),
    partialEllipseTool: new PartialEllipseTool(),
    parabolaTool: new ParabolaTool(),
    bsplineTool: new BSplineTool(),
    trimTool: new PowerTrimTool(),
  };
}

describe('Task 3.66 UI & Sketch Tool Residual Risk Remediation', () => {
  beforeEach(() => {
    vi.spyOn(useCadStore, 'getInitialState').mockImplementation(() => useCadStore.getState());
    vi.spyOn(useUIStore, 'getInitialState').mockImplementation(() => useUIStore.getState());
    vi.spyOn(useSketchStore, 'getInitialState').mockImplementation(() => useSketchStore.getState());
    useCadStore.setState({
      document: {
        id: 'doc-366',
        name: 'Test366',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        variables: {},
        bodies: [
          {
            id: 'body-1',
            name: '零件1',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [],
          },
        ],
      },
      selectedIds: [],
      isRecomputing: false,
      featureErrors: {},
    });
    useUIStore.setState({
      activePropertyManager: { title: '放樣填料', featureType: 'LOFT', data: { operation: 'ADD' } },
      statusMessage: '',
    });
    useSketchStore.setState({
      isSketching: false,
      entities: {},
      constraints: {},
      entityDofMap: {},
      autoConstraintsEnabled: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('DEBT-366-02 / DEBT-302-1-01: LoftPropertyManager selects all unconsumed sketches in forward chronological order', () => {
    const sk1 = makeSketch('sk-1', '草圖1');
    const sk2 = makeSketch('sk-2', '草圖2');
    const sk3 = makeSketch('sk-3', '草圖3');
    const sk4 = makeSketch('sk-4', '草圖4');
    const pad1 = makePad('pad-1', 'sk-1');

    const mapAll = new Map(
      [sk1, sk2, sk3, sk4].map((s) => [
        s.id,
        { refType: 'SKETCH' as const, refId: s.id, name: s.name, detail: '0 圖元' },
      ])
    );

    // Case A: 3 unconsumed sketches -> forward order [sk1, sk2, sk3]
    const threeUnconsumed = resolveDefaultLoftSections([sk1, sk2, sk3], [sk1, sk2, sk3], mapAll, []);
    expect(threeUnconsumed.map((s) => s.refId)).toEqual(['sk-1', 'sk-2', 'sk-3']);

    // Case B: sk1 consumed by pad1 -> unconsumed [sk2, sk3, sk4] in forward order
    const mixedFeatures: FeatureNode[] = [sk1, pad1, sk2, sk3, sk4];
    const mixedSections = resolveDefaultLoftSections(
      mixedFeatures,
      [sk1, sk2, sk3, sk4],
      mapAll,
      []
    );
    expect(mixedSections.map((s) => s.refId)).toEqual(['sk-2', 'sk-3', 'sk-4']);

    // Case B2: after confirming sk-3 it remains single-selected -> still preselect all 3 unconsumed sketches in order
    const postConfirmSelected = resolveDefaultLoftSections(
      [sk1, sk2, sk3],
      [sk1, sk2, sk3],
      mapAll,
      ['sk-3']
    );
    expect(postConfirmSelected.map((s) => s.refId)).toEqual(['sk-1', 'sk-2', 'sk-3']);

    // Case C: LoftSectionOrderList renders resolved sections in exact forward order [草圖1, 草圖2, 草圖3]
    const html = renderToStaticMarkup(
      <LoftSectionOrderList
        sections={threeUnconsumed}
        candidateById={mapAll}
        onMoveSection={() => {}}
        onRemoveSection={() => {}}
      />
    );
    const i1 = html.indexOf('草圖1');
    const i2 = html.indexOf('草圖2');
    const i3 = html.indexOf('草圖3');
    expect(i1).toBeGreaterThan(-1);
    expect(i2).toBeGreaterThan(i1);
    expect(i3).toBeGreaterThan(i2);
  });

  it('DEBT-366-02 / DEBT-302-1-02: StatusBar explicitly renders recomputing indicator when isRecomputing=true', () => {
    const busyHtml = renderToStaticMarkup(<StatusBarModelActivity isRecomputing={true} />);
    expect(busyHtml).toContain('幾何運算中...');

    const idleHtml = renderToStaticMarkup(<StatusBarModelActivity isRecomputing={false} />);
    expect(idleHtml).toContain('建模就緒');
    expect(idleHtml).not.toContain('幾何運算中...');

    const barHtml = renderToStaticMarkup(<StatusBar />);
    expect(barHtml).toContain('建模就緒');
  });

  it('DEBT-366-03: 3POINT rectangle respects autoConstraintsEnabled when suppressing automatic H/V orientation constraints', () => {
    const snapHoriz: SnapInference = {
      point: { x: 40, y: 0 },
      type: 'HORIZONTAL',
      isSelfAlignment: true,
      isOriginTracking: false,
    };

    // autoConstraintsEnabled = false -> no HORIZONTAL constraint added
    useSketchStore.setState({
      isSketching: true,
      entities: {},
      constraints: {},
      autoConstraintsEnabled: false,
    });
    handleDrawToolsPointerDown(
      makeDummyRect3Context({
        pt: { x: 40, y: 20 },
        rect3Step: 2,
        rect3Pt1: { x: 0, y: 0 },
        rect3Pt2: { x: 40, y: 0 },
        rect3Pt1Snap: null,
        rect3Pt2Snap: snapHoriz,
        activeSnapState: null,
      })
    );
    const disabledConstraints = Object.values(useSketchStore.getState().constraints);
    expect(disabledConstraints.some((c: SketchConstraint) => c.type === 'PERPENDICULAR')).toBe(
      true
    );
    expect(
      disabledConstraints.some(
        (c: SketchConstraint) => c.type === 'HORIZONTAL' || c.type === 'VERTICAL'
      )
    ).toBe(false);

    // autoConstraintsEnabled = true -> HORIZONTAL constraint IS added
    useSketchStore.setState({
      isSketching: true,
      entities: {},
      constraints: {},
      autoConstraintsEnabled: true,
    });
    handleDrawToolsPointerDown(
      makeDummyRect3Context({
        pt: { x: 40, y: 20 },
        rect3Step: 2,
        rect3Pt1: { x: 0, y: 0 },
        rect3Pt2: { x: 40, y: 0 },
        rect3Pt1Snap: null,
        rect3Pt2Snap: snapHoriz,
        activeSnapState: null,
      })
    );
    const enabledConstraints = Object.values(useSketchStore.getState().constraints);
    expect(enabledConstraints.some((c: SketchConstraint) => c.type === 'HORIZONTAL')).toBe(true);
  });
});
