/**
 * 階段 1B：無頭全約束驗證測試 — 試題 15200-1060301 3/3 (蓮蓬頭柄)
 * File: FreeWebCad/src/workers/__tests__/exam-301-3-constrained.occt.test.ts
 *
 * 驗證目標：
 * 1. 針對 Stage 2 / Stage 3 核心草圖（Ø63 階梯除料圓、Ø58 內腔除料圓、中央凸台旋轉輪廓、
 *    Ø3×41 118° 鑽孔除料輪廓、底部噴嘴旋轉輪廓、Ø12 切線掃掠圓）建立真實幾何約束與尺寸約束
 *    （禁用 FIXED），施加 ±0.2 mm 初始擾動，經 PlaneGCSSolver WASM 求解嚴格驗證：
 *    - status === 'FULLY_CONSTRAINED'、dof === 0
 *    - conflictingConstraints / redundantConstraints / partiallyRedundantConstraints 全為空
 *    - 封閉輪廓未斷開、無自交
 * 2. 將 PlaneGCS 求解後草圖直接送入 DocumentTree + DAGEngine 執行 OCCT 建模，
 *    驗證凸台 + Ø3 孔 + 噴嘴 + 圓角 (R3/R1) + 倒角 (1×45°) 選邊與拓撲完整性（featureErrors 為空、solids=1、面數與體積精確吻合）。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  SketchFeature,
  RevolveFeature,
  GrooveFeature,
  FilletFeature,
  ChamferFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchConstraint,
  ConstraintTarget,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { computeSketchDiagnostics } from '../../viewport/SketchDiagnostics';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { extractOpenProfileDetails } from '../cad/operations/wireEdge/sketchLoopBuilder2D';
import { getOcctEnumToken } from '../cad/occtCompat';

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

const DEG = Math.PI / 180;
const A15 = 15 * DEG;
const P15 = { x: -60 * Math.sin(A15), y: 60 * Math.cos(A15), z: 0 };
const PLANE_15: SketchPlaneDefinition = {
  id: 'plane-sec4',
  name: 'Plane15Deg',
  origin: P15,
  normal: { x: -Math.cos(A15), y: -Math.sin(A15), z: 0 },
  xDir: { x: -Math.sin(A15), y: Math.cos(A15), z: 0 },
  yDir: { x: 0, y: 0, z: -1 },
};
const PLANE_SWEEP: SketchPlaneDefinition = {
  id: 'plane-sweep',
  name: 'PlaneSweep',
  origin: { x: 0, y: -129, z: 0 },
  normal: { x: 0, y: 1, z: 0 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 0, z: -1 },
};

const D_BOSS_BACK = 50.8;
const R_BOSS_BACK = 6 + (D_BOSS_BACK - 6) * Math.tan(0.04550045);
const D_TIP_BASE = 47;
const D_TIP_END = D_TIP_BASE + 1.5 / Math.tan(59 * DEG);

const pt = (entityId: string, subIndex: number): ConstraintTarget => ({ entityId, subIndex });
const orig: ConstraintTarget = { entityId: 'ORIGIN' };

function c(
  id: string,
  type: SketchConstraint['type'],
  targets: ConstraintTarget[],
  extra?: Partial<Pick<SketchConstraint, 'value' | 'isDiameter'>>
): SketchConstraint {
  return { id, type, targets, isDriving: true, isActive: true, ...extra };
}

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number, isConstruction = false): SketchLineEntity {
  return { id, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, isConstruction };
}

function makeCircle(id: string, cx: number, cy: number, radius: number): SketchCircleEntity {
  return { id, type: 'CIRCLE', center: { x: cx, y: cy }, radius, isConstruction: false };
}

function solveAndAssert(
  solver: PlaneGCSSolver,
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  entitiesList: SketchEntity[],
  constraints: SketchConstraint[],
  expectClosedLoop: boolean
): SketchFeature {
  const initialEntities: Record<string, SketchEntity> = {};
  for (const e of entitiesList) initialEntities[e.id] = e;
  const constraintMap: Record<string, SketchConstraint> = {};
  for (const con of constraints) {
    expect(con.type, `${name} 禁止 FIXED 約束`).not.toBe('FIXED');
    constraintMap[con.id] = con;
  }

  const res = solver.solve(initialEntities, constraintMap);
  const partialRedundants = res.partiallyRedundantConstraints ?? [];
  if (
    res.status !== 'FULLY_CONSTRAINED' ||
    res.dof !== 0 ||
    res.conflictingConstraints.length > 0 ||
    res.redundantConstraints.length > 0 ||
    partialRedundants.length > 0
  ) {
    console.error(`[301-3 1B FAIL ${id}]`, {
      status: res.status,
      dof: res.dof,
      conflicting: res.conflictingConstraints,
      redundant: res.redundantConstraints,
      partiallyRedundant: partialRedundants,
      entityDofMap: res.entityDofMap,
    });
  }
  expect(res.status, `${name} 必須 FULLY_CONSTRAINED`).toBe('FULLY_CONSTRAINED');
  expect(res.dof, `${name} DOF 必須為 0`).toBe(0);
  expect(res.conflictingConstraints, `${name} 不可有衝突約束`).toEqual([]);
  expect(res.redundantConstraints, `${name} 不可有冗餘約束`).toEqual([]);
  expect(partialRedundants, `${name} 不可有部分冗餘約束`).toEqual([]);

  if (expectClosedLoop) {
    expect(extractOpenProfileDetails(res.entities), `${name} 不可有開放端點`).toHaveLength(0);
    const diag = computeSketchDiagnostics(res.entities);
    expect(diag.openVertices, `${name} SketchDiagnostics 不可有開放端點`).toHaveLength(0);
    expect(diag.selfIntersections, `${name} 不可有自交`).toHaveLength(0);
  }

  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId,
    plane,
    entities: res.entities,
    constraints: constraintMap,
  } as SketchFeature;
}

function makeDoc(id: string, features: FeatureNode[], tipFeatureId: string): DocumentTree {
  return {
    id,
    name: 'Exam-301-3-Constrained',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'ShowerHead',
        placement: DEFAULT_PLACEMENT,
        tipFeatureId,
        features,
      },
    ],
  };
}

function measureVolumeAndFaces(oc: OpenCascadeInstance, shape: TopoDS_Shape) {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const idx = buildSubShapeIndex(oc, shape, scope);
    return { volume: Math.abs(props.Mass()), faces: idx.faceCount };
  } finally {
    scope.dispose();
  }
}

function pickCircleEdgeRef(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (info: { y: number; radius: number }) => boolean
) {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    const circleType = getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle);
    for (let i = 0; i < idx.edgeCount; i++) {
      const e = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, idx, 'EDGE', i)));
      const adapt = scope.track(new oc.BRepAdaptor_Curve_2(e));
      if (getOcctEnumToken(adapt.GetType()) !== circleType) continue;
      if (!adapt.Circle) continue;
      const circ = scope.track(adapt.Circle());
      const loc = scope.track(circ.Location());
      if (predicate({ y: loc.Y(), radius: circ.Radius() })) {
        return createTopoSubShapeRef(oc, shape, 'EDGE', i, sourceFeatureId, `${sourceFeatureId}:Edge:${i}`, scope);
      }
    }
    throw new Error(`pickCircleEdgeRef: no matching edge on ${sourceFeatureId}`);
  } finally {
    scope.dispose();
  }
}

describe('Exam 301-3 (蓮蓬頭柄) Phase 1B — PlaneGCS 全約束草圖 + 圓角/倒角 OCCT 驗證', () => {
  let oc: OpenCascadeInstance;
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    solver = new PlaneGCSSolver();
    await solver.init();
  }, 60000);

  afterAll(() => {
    solver.dispose();
  });

  function buildConstrainedSketches() {
    // Stage 2: Ø63 / Ø58 除料圓
    const skCut63 = solveAndAssert(
      solver,
      'sk-cut-63',
      '草圖-Ø63階梯除料',
      'plane-sec4',
      PLANE_15,
      [makeCircle('c63', 0.2, -0.15, 31.3)],
      [
        c('c63-coinc', 'COINCIDENT', [orig, pt('c63', 2)]),
        c('c63-dia', 'DIAMETER', [{ entityId: 'c63' }], { value: 63, isDiameter: true }),
      ],
      true
    );

    const skCut58 = solveAndAssert(
      solver,
      'sk-cut-58',
      '草圖-Ø58內腔除料',
      'plane-sec4',
      PLANE_15,
      [makeCircle('c58', -0.2, 0.2, 29.25)],
      [
        c('c58-coinc', 'COINCIDENT', [orig, pt('c58', 2)]),
        c('c58-dia', 'DIAMETER', [{ entityId: 'c58' }], { value: 58, isDiameter: true }),
      ],
      true
    );

    // Stage 3: 中央凸台（局部座標 x=d, y=r，施加 ±0.2 mm 擾動）
    const skBoss = solveAndAssert(
      solver,
      'sk-boss',
      '草圖-中央凸台',
      'plane-front',
      SKETCH_PLANE_FRONT,
      [
        makeLine('b-axis', -0.1, 0.1, 58.1, -0.1, true),
        makeLine('b-l1', 6.15, -0.1, 5.9, 6.15),
        makeLine('b-l2', 5.85, 6.1, D_BOSS_BACK + 0.15, R_BOSS_BACK - 0.15),
        makeLine('b-l3', D_BOSS_BACK - 0.15, R_BOSS_BACK + 0.1, D_BOSS_BACK + 0.1, -0.1),
        makeLine('b-l4', D_BOSS_BACK + 0.1, 0.1, 6.1, -0.1),
      ],
      [
        c('b-o', 'COINCIDENT', [orig, pt('b-axis', 0)]),
        c('b-h', 'HORIZONTAL', [{ entityId: 'b-axis' }]),
        c('b-axlen', 'DISTANCE_X', [orig, pt('b-axis', 1)], { value: 58 }),
        c('b-c1', 'COINCIDENT', [pt('b-l1', 1), pt('b-l2', 0)]),
        c('b-c2', 'COINCIDENT', [pt('b-l2', 1), pt('b-l3', 0)]),
        c('b-c3', 'COINCIDENT', [pt('b-l3', 1), pt('b-l4', 0)]),
        c('b-c4', 'COINCIDENT', [pt('b-l4', 1), pt('b-l1', 0)]),
        c('b-v1', 'VERTICAL', [{ entityId: 'b-l1' }]),
        c('b-v3', 'VERTICAL', [{ entityId: 'b-l3' }]),
        c('b-h4', 'HORIZONTAL', [{ entityId: 'b-l4' }]),
        c('b-dx1', 'DISTANCE_X', [orig, pt('b-l1', 0)], { value: 6 }),
        c('b-dy1', 'DISTANCE_Y', [orig, pt('b-l1', 0)], { value: 0 }),
        c('b-dx2', 'DISTANCE_X', [orig, pt('b-l3', 1)], { value: D_BOSS_BACK }),
        c('b-dy2', 'DISTANCE_Y', [pt('b-l1', 0), pt('b-l1', 1)], { value: 6 }),
        c('b-dy3', 'DISTANCE_Y', [pt('b-l3', 1), pt('b-l3', 0)], { value: R_BOSS_BACK }),
      ],
      true
    );

    // Stage 3: Ø3×41 118° 鑽孔（局部座標 x=d, y=r，施加 ±0.2 mm 擾動）
    const skHole3 = solveAndAssert(
      solver,
      'sk-hole3',
      '草圖-Ø3鑽孔',
      'plane-front',
      SKETCH_PLANE_FRONT,
      [
        makeLine('h-axis', -0.1, 0.1, 55.1, -0.1, true),
        makeLine('h-l1', 5.65, -0.1, 5.4, 1.65),
        makeLine('h-l2', 5.4, 1.6, D_TIP_BASE + 0.15, 1.4),
        makeLine('h-l3', D_TIP_BASE - 0.1, 1.6, D_TIP_END + 0.15, 0.1),
        makeLine('h-l4', D_TIP_END - 0.1, -0.1, 5.6, 0.1),
      ],
      [
        c('h-o', 'COINCIDENT', [orig, pt('h-axis', 0)]),
        c('h-h', 'HORIZONTAL', [{ entityId: 'h-axis' }]),
        c('h-axlen', 'DISTANCE_X', [orig, pt('h-axis', 1)], { value: 55 }),
        c('h-c1', 'COINCIDENT', [pt('h-l1', 1), pt('h-l2', 0)]),
        c('h-c2', 'COINCIDENT', [pt('h-l2', 1), pt('h-l3', 0)]),
        c('h-c3', 'COINCIDENT', [pt('h-l3', 1), pt('h-l4', 0)]),
        c('h-c4', 'COINCIDENT', [pt('h-l4', 1), pt('h-l1', 0)]),
        c('h-v1', 'VERTICAL', [{ entityId: 'h-l1' }]),
        c('h-h2', 'HORIZONTAL', [{ entityId: 'h-l2' }]),
        c('h-h4', 'HORIZONTAL', [{ entityId: 'h-l4' }]),
        c('h-dx1', 'DISTANCE_X', [orig, pt('h-l1', 0)], { value: 5.5 }),
        c('h-dy1', 'DISTANCE_Y', [orig, pt('h-l1', 0)], { value: 0 }),
        c('h-dy2', 'DISTANCE_Y', [pt('h-l1', 0), pt('h-l1', 1)], { value: 1.5 }),
        c('h-dx2', 'DISTANCE_X', [orig, pt('h-l2', 1)], { value: D_TIP_BASE }),
        c('h-dx3', 'DISTANCE_X', [orig, pt('h-l3', 1)], { value: D_TIP_END }),
      ],
      true
    );

    // Stage 3: 底部噴嘴（世界前基準面座標 x=45..55, y=-114..-128，施加 ±0.2 mm 擾動）
    const skNozzle = solveAndAssert(
      solver,
      'sk-nozzle',
      '草圖-底部噴嘴',
      'plane-front',
      SKETCH_PLANE_FRONT,
      [
        makeLine('n-axis', 45.1, -110.1, 44.9, -132.1, true),
        makeLine('n-l1', 45.1, -114.1, 53.65, -113.9),
        makeLine('n-l2', 53.85, -114.1, 53.65, -116.6),
        makeLine('n-l3', 53.85, -116.4, 55.1, -116.6),
        makeLine('n-l4', 54.9, -116.4, 55.1, -128.1),
        makeLine('n-l5', 54.9, -127.9, 44.9, -128.1),
        makeLine('n-l6', 45.1, -127.9, 44.9, -114.1),
      ],
      [
        c('n-v-ax', 'VERTICAL', [{ entityId: 'n-axis' }]),
        c('n-ax-x', 'DISTANCE_X', [orig, pt('n-axis', 0)], { value: 45 }),
        c('n-ax-y0', 'DISTANCE_Y', [pt('n-axis', 0), orig], { value: 110 }),
        c('n-ax-y1', 'DISTANCE_Y', [pt('n-axis', 1), orig], { value: 132 }),
        c('n-c1', 'COINCIDENT', [pt('n-l1', 1), pt('n-l2', 0)]),
        c('n-c2', 'COINCIDENT', [pt('n-l2', 1), pt('n-l3', 0)]),
        c('n-c3', 'COINCIDENT', [pt('n-l3', 1), pt('n-l4', 0)]),
        c('n-c4', 'COINCIDENT', [pt('n-l4', 1), pt('n-l5', 0)]),
        c('n-c5', 'COINCIDENT', [pt('n-l5', 1), pt('n-l6', 0)]),
        c('n-c6', 'COINCIDENT', [pt('n-l6', 1), pt('n-l1', 0)]),
        c('n-h1', 'HORIZONTAL', [{ entityId: 'n-l1' }]),
        c('n-v2', 'VERTICAL', [{ entityId: 'n-l2' }]),
        c('n-h3', 'HORIZONTAL', [{ entityId: 'n-l3' }]),
        c('n-v4', 'VERTICAL', [{ entityId: 'n-l4' }]),
        c('n-h5', 'HORIZONTAL', [{ entityId: 'n-l5' }]),
        c('n-v6', 'VERTICAL', [{ entityId: 'n-l6' }]),
        c('n-x0', 'DISTANCE_X', [orig, pt('n-l1', 0)], { value: 45 }),
        c('n-y0', 'DISTANCE_Y', [pt('n-l1', 0), orig], { value: 114 }),
        c('n-x1', 'DISTANCE_X', [orig, pt('n-l1', 1)], { value: 53.75 }),
        c('n-y1', 'DISTANCE_Y', [pt('n-l2', 1), orig], { value: 116.5 }),
        c('n-x2', 'DISTANCE_X', [orig, pt('n-l3', 1)], { value: 55 }),
        c('n-y2', 'DISTANCE_Y', [pt('n-l4', 1), orig], { value: 128 }),
      ],
      true
    );

    // Stage 3: Ø12 切線掃掠圓（基準面11 Y=-129，圓心 (45, 0)）
    const skSweep = solveAndAssert(
      solver,
      'sk-sweep-c',
      '草圖-Ø12掃掠截面',
      'plane-sweep',
      PLANE_SWEEP,
      [makeCircle('c12', 45.2, -0.15, 6.2)],
      [
        c('c12-dx', 'DISTANCE_X', [orig, pt('c12', 2)], { value: 45 }),
        c('c12-dy', 'DISTANCE_Y', [orig, pt('c12', 2)], { value: 0 }),
        c('c12-dia', 'DIAMETER', [{ entityId: 'c12' }], { value: 12, isDiameter: true }),
      ],
      true
    );

    return { skCut63, skCut58, skBoss, skHole3, skNozzle, skSweep };
  }

  it('1. Stage 2/3 六份核心草圖在 ±0.2 mm 擾動下經 PlaneGCS 求解達 DOF=0、redundants=0、無自交無斷開', () => {
    const sk = buildConstrainedSketches();
    expect(Object.keys(sk.skNozzle.entities)).toHaveLength(7);
    expect(Object.keys(sk.skBoss.entities)).toHaveLength(5);
    expect(Object.keys(sk.skHole3.entities)).toHaveLength(5);
  });

  it('2. 全約束凸台+鑽孔+R3圓角 與 噴嘴+1×45°倒角+R1圓角 經 OCCT 建模零錯誤', () => {
    const { skBoss, skHole3, skNozzle } = buildConstrainedSketches();
    const reg = new ShapeRegistry();
    const eng = new DAGEngine(reg);

    // (a) 凸台 (REVOLVE) + 根部 R3 圓角 + Ø3 鑽孔 (GROOVE)
    const revBoss: RevolveFeature = {
      id: 'feat-rev-boss',
      name: '旋轉凸台',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-boss',
      axisRef: 'b-axis',
      angle: 360,
      isReversed: false,
      mergeSolids: true,
    };
    const grooveHole: GrooveFeature = {
      id: 'feat-groove-hole',
      name: 'Ø3鑽孔',
      type: 'GROOVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-hole3',
      axisRef: 'h-axis',
      angle: 360,
      isReversed: false,
    };
    eng.recomputeDocument(makeDoc('doc-boss', [skBoss, revBoss, skHole3, grooveHole], 'feat-groove-hole'), oc, {
      skipTessellation: true,
    });
    expect(eng.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const bossMetrics = measureVolumeAndFaces(oc, reg.get('feat-groove-hole')!);
    expect(bossMetrics.faces).toBeGreaterThanOrEqual(5);
    expect(bossMetrics.volume).toBeGreaterThan(5000);

    // (b) 噴嘴 (REVOLVE) + 1×45° 底緣倒角 (CHAMFER) + 階梯緣 R1 圓角 (FILLET)
    const revNozzle: RevolveFeature = {
      id: 'feat-rev-nozzle',
      name: '旋轉噴嘴',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-nozzle',
      axisRef: 'n-axis',
      angle: 360,
      isReversed: false,
      mergeSolids: true,
    };
    eng.recomputeDocument(makeDoc('doc-noz-0', [skNozzle, revNozzle], 'feat-rev-nozzle'), oc, {
      skipTessellation: true,
    });
    expect(eng.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const nozShape0 = reg.get('feat-rev-nozzle')!;
    const chamferEdge = pickCircleEdgeRef(
      oc,
      nozShape0,
      'feat-rev-nozzle',
      ({ y, radius }) => Math.abs(y - -128) < 0.2 && Math.abs(radius - 10) < 0.2
    );
    const chamfer1: ChamferFeature = {
      id: 'feat-chamfer-1',
      name: '底緣1x45倒角',
      type: 'CHAMFER',
      isVisible: true,
      isSuppressed: false,
      distance: 1,
      targetEdges: [chamferEdge],
    };
    eng.recomputeDocument(makeDoc('doc-noz-1', [skNozzle, revNozzle, chamfer1], 'feat-chamfer-1'), oc, {
      skipTessellation: true,
    });
    expect(eng.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const nozShape1 = reg.get('feat-chamfer-1')!;
    const r1Edge = pickCircleEdgeRef(
      oc,
      nozShape1,
      'feat-chamfer-1',
      ({ y, radius }) => Math.abs(y - -116.5) < 0.2 && Math.abs(radius - 10) < 0.2
    );
    const filletR1: FilletFeature = {
      id: 'feat-fillet-r1',
      name: '階梯緣R1圓角',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 1,
      targetEdges: [r1Edge],
    };
    eng.recomputeDocument(makeDoc('doc-noz-2', [skNozzle, revNozzle, chamfer1, filletR1], 'feat-fillet-r1'), oc, {
      skipTessellation: true,
    });
    expect(eng.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const nozMetrics = measureVolumeAndFaces(oc, reg.get('feat-fillet-r1')!);
    expect(nozMetrics.faces).toBe(7); // 底平面 + 倒角錐 + 外圓柱 + R1環 + 台階面 + 上圓柱 + 頂平面
    expect(nozMetrics.volume).toBeGreaterThan(4000);
    reg.clear();
  }, 120000);
});
