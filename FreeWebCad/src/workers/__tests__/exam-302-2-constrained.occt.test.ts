/**
 * 階段 1B：無頭全約束驗證測試 — 試題 15200-1060302 2/2 (塑膠瓶旋蓋)
 * File: FreeWebCad/src/workers/__tests__/exam-302-2-constrained.occt.test.ts
 *
 * 驗證目標：
 * 1. 針對 Stage 1 核心草圖（草圖1 基底穹頂、草圖2 中央拱帶、草圖3 -Z 指握凹槽）
 *    建立真實幾何約束與尺寸約束（禁用 FIXED），施加初始座標擾動（±0.2~0.3 mm），
 *    透過正式 PlaneGCSSolver WASM 求解並斷言：
 *    - status === 'FULLY_CONSTRAINED'、dof === 0
 *    - conflictingConstraints / redundantConstraints / partiallyRedundantConstraints 全數為空
 *    - 封閉輪廓未斷開（extractOpenProfileDetails === 0、端點殘差 < 1e-6 mm）
 *    - 無自交（computeSketchDiagnostics.selfIntersections === 0）
 * 2. 將 PlaneGCS 求解後的草圖直接送入 DocumentTree + DAGEngine 執行 OCCT 建模：
 *    - 明確驗證中繼里程碑 S1.3-pad-band === 10 面（消除 y=0 月牙碎片回歸）
 *    - 驗證 Stage 1 (302-2-1.stp) 完整對齊：solids=1、faces=15、P/C/K/S=3/2/7/3、volErr<=1.5%、sortedSpans<=0.5mm
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { PlaneGCSSolver } from '../sketch/PlaneGCSSolver';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  SketchFeature,
  RevolveFeature,
  SurfaceOffsetFeature,
  PadFeature,
  PocketFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchArcEntity,
  SketchConstraint,
  ConstraintTarget,
  SketchPlaneDefinition,
  SketchSolveResult,
} from '../../types/sketch';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import { computeSketchDiagnostics } from '../../viewport/SketchDiagnostics';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { extractOpenProfileDetails } from '../cad/operations/wireEdge/sketchLoopBuilder2D';
import { readStepStream } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

const DEG = Math.PI / 180;
const TAN2 = Math.tan(2 * DEG);
const R_BASE = 31.5;
const H_OUTER = 17.0;
const R_OUTER_TOP = R_BASE - H_OUTER * TAN2;
const R_DOME = 65.0;
const DOME_CY = H_OUTER - Math.sqrt(R_DOME * R_DOME - R_OUTER_TOP * R_OUTER_TOP);
const APEX_Y = DOME_CY + R_DOME;
const CX_END = -112.75 / 17.0;
const R_SIDE = 107.05;
const R_END = Math.hypot(23 - CX_END, 24);

interface StepMetrics {
  solids: number;
  faces: number;
  plane: number;
  cyl: number;
  cone: number;
  torus: number;
  sphere: number;
  rev: number;
  bspline: number;
  volume: number;
  sortedSpans: [number, number, number];
}

function measureSolidBRep(oc: OpenCascadeInstance, shape: TopoDS_Shape) {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = Math.abs(props.Mass());
    scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.05, false, 0.5, false));
    const box = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, box, true);
    const mn = scope.track(box.CornerMin());
    const mx = scope.track(box.CornerMax());
    const spans: [number, number, number] = [
      mx.X() - mn.X(),
      mx.Y() - mn.Y(),
      mx.Z() - mn.Z(),
    ];
    spans.sort((a, b) => b - a);
    return { volume, sortedSpans: spans };
  } finally {
    scope.dispose();
  }
}

function measureStepContent(oc: OpenCascadeInstance, stepStr: string): StepMetrics {
  const count = (re: RegExp) => (stepStr.match(re) || []).length;
  const shape = readStepStream(oc, new Uint8Array(Buffer.from(stepStr, 'utf8')));
  try {
    const m = measureSolidBRep(oc, shape);
    return {
      solids: count(/MANIFOLD_SOLID_BREP/g),
      faces: count(/ADVANCED_FACE/g),
      plane: count(/PLANE\(/g),
      cyl: count(/CYLINDRICAL_SURFACE/g),
      cone: count(/CONICAL_SURFACE/g),
      torus: count(/TOROIDAL_SURFACE/g),
      sphere: count(/SPHERICAL_SURFACE/g),
      rev: count(/SURFACE_OF_REVOLUTION/g),
      bspline: count(/B_SPLINE_SURFACE_WITH_KNOTS/g),
      volume: m.volume,
      sortedSpans: m.sortedSpans,
    };
  } finally {
    shape.delete();
  }
}

function countFaces(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const subIdx = buildSubShapeIndex(oc, shape, scope);
    return subIdx.faceCount;
  } finally {
    scope.dispose();
  }
}

function pickFaceRef(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (info: {
    index: number;
    surfType: OcctEnumToken | number;
    centroid: { x: number; y: number; z: number };
    minZ: number;
    radius?: number;
  }) => boolean
) {
  const scope = new OCCTScope();
  try {
    const subIdx = buildSubShapeIndex(oc, shape, scope);
    for (let i = 0; i < subIdx.faceCount; i++) {
      const f = scope.track(oc.TopoDS.Face_1(getSubShape(oc, subIdx, 'FACE', i)));
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
      const surfType = getOcctEnumToken(surf.GetType()) ?? -1;
      const gp = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(f, gp, false, false);
      const com = scope.track(gp.CentreOfMass());
      const bx = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(f, bx, true);
      const minZ = scope.track(bx.CornerMin()).Z();
      let radius: number | undefined;
      if (surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Sphere) && surf.Sphere) {
        radius = scope.track(surf.Sphere()).Radius();
      } else if (surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cone) && surf.Cone) {
        const cone = scope.track(surf.Cone());
        const apex = scope.track(cone.Apex());
        const axis = scope.track(cone.Axis());
        const dir = scope.track(axis.Direction());
        const v = (com.X() - apex.X()) * dir.X() + (com.Y() - apex.Y()) * dir.Y() + (com.Z() - apex.Z()) * dir.Z();
        radius = Math.abs(v * Math.tan(cone.SemiAngle()));
      }
      const centroid = { x: com.X(), y: com.Y(), z: com.Z() };
      if (predicate({ index: i, surfType, centroid, minZ, radius })) {
        return createTopoSubShapeRef(oc, shape, 'FACE', i, sourceFeatureId, `${sourceFeatureId}:Face`, scope);
      }
    }
    throw new Error(`pickFaceRef: no matching face on ${sourceFeatureId}`);
  } finally {
    scope.dispose();
  }
}

function makeLine(id: string, x1: number, y1: number, x2: number, y2: number, isConstruction = false): SketchLineEntity {
  return { id, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, isConstruction };
}

function makeArcByStartEnd(
  id: string,
  cx: number,
  cy: number,
  sx: number,
  sy: number,
  ex: number,
  ey: number,
  ccw: boolean
): SketchArcEntity {
  const radius = Math.hypot(sx - cx, sy - cy);
  let startAngle = Math.atan2(sy - cy, sx - cx);
  let endAngle = Math.atan2(ey - cy, ex - cx);
  if (ccw) {
    while (endAngle <= startAngle) endAngle += Math.PI * 2;
  } else {
    while (endAngle >= startAngle) endAngle -= Math.PI * 2;
  }
  return { id, type: 'ARC', center: { x: cx, y: cy }, radius, startAngle, endAngle, isConstruction: false };
}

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

function solveAndAssert(
  solver: PlaneGCSSolver,
  id: string,
  name: string,
  supportPlaneId: string,
  plane: SketchPlaneDefinition,
  entitiesList: SketchEntity[],
  constraints: SketchConstraint[]
): { sketch: SketchFeature; res: SketchSolveResult } {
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
    console.error(`[302-2 1B FAIL ${id}]`, {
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

  const openDetails = extractOpenProfileDetails(res.entities);
  expect(openDetails, `${name} 不可出現開放端點`).toHaveLength(0);
  const diag = computeSketchDiagnostics(res.entities);
  expect(diag.openVertices, `${name} SketchDiagnostics 不可有開放端點`).toHaveLength(0);
  expect(diag.selfIntersections, `${name} 不可出現自交`).toHaveLength(0);

  return {
    sketch: {
      id,
      name,
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId,
      plane,
      entities: res.entities,
      constraints: constraintMap,
    } as SketchFeature,
    res,
  };
}

function makeDoc(id: string, features: FeatureNode[], tipFeatureId: string): DocumentTree {
  return {
    id,
    name: 'Exam-302-2-Constrained',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Cap',
        placement: DEFAULT_PLACEMENT,
        tipFeatureId,
        features,
      },
    ],
  };
}

function buildConstrainedStage1Sketches(solver: PlaneGCSSolver) {
  // 草圖1：基底穹頂（施加 ±0.25 mm 擾動）
  const sk1 = solveAndAssert(
    solver,
    'sk-base',
    '草圖1-基底穹頂',
    'plane-front',
    SKETCH_PLANE_FRONT,
    [
      makeLine('base-axis', 0.1, -0.1, -0.1, APEX_Y + 0.1, true),
      makeLine('base-bot', 0.2, -0.2, R_BASE + 0.25, 0.2),
      makeLine('base-wall', R_BASE - 0.15, 0.15, R_OUTER_TOP + 0.2, H_OUTER - 0.2),
      makeArcByStartEnd('base-dome', 0.15, DOME_CY - 0.2, R_OUTER_TOP - 0.15, H_OUTER + 0.15, 0.15, APEX_Y - 0.2, true),
      makeLine('base-close', -0.15, APEX_Y + 0.15, 0.1, -0.1),
    ],
    [
      c('s1-oa1', 'COINCIDENT', [orig, pt('base-axis', 0)]),
      c('s1-va1', 'VERTICAL', [{ entityId: 'base-axis' }]),
      c('s1-ca1', 'COINCIDENT', [pt('base-axis', 1), pt('base-close', 0)]),
      c('s1-o1', 'COINCIDENT', [orig, pt('base-bot', 0)]),
      c('s1-h1', 'HORIZONTAL', [{ entityId: 'base-bot' }]),
      c('s1-c1', 'COINCIDENT', [pt('base-bot', 1), pt('base-wall', 0)]),
      c('s1-c2', 'COINCIDENT', [pt('base-wall', 1), pt('base-dome', 0)]),
      c('s1-c3', 'COINCIDENT', [pt('base-dome', 1), pt('base-close', 0)]),
      c('s1-o2', 'COINCIDENT', [orig, pt('base-close', 1)]),
      c('s1-dx1', 'DISTANCE_X', [orig, pt('base-bot', 1)], { value: R_BASE }),
      c('s1-dx2', 'DISTANCE_X', [orig, pt('base-wall', 1)], { value: R_OUTER_TOP }),
      c('s1-dy1', 'DISTANCE_Y', [orig, pt('base-wall', 1)], { value: H_OUTER }),
      c('s1-r1', 'DIAMETER', [{ entityId: 'base-dome' }], { value: R_DOME * 2, isDiameter: true }),
      c('s1-dx3', 'DISTANCE_X', [orig, pt('base-dome', 2)], { value: 0 }),
    ]
  );

  // 草圖2：中央拱帶 46×48/43（R107.05 / R38.132353，施加 ±0.2 mm 擾動）
  const sk2 = solveAndAssert(
    solver,
    'sk-band',
    '草圖2-中央拱帶',
    'plane-top',
    SKETCH_PLANE_TOP,
    [
      makeArcByStartEnd('band-top', 0.15, 128.55 + 0.15, -22.85, 23.85, 23.15, 24.15, true),
      makeArcByStartEnd('band-left', -CX_END + 0.15, 0.15, -23.1, 24.1, -22.9, -23.85, true),
      makeArcByStartEnd('band-bot', -0.15, -128.55 - 0.15, 22.9, -23.9, -23.15, -24.1, true),
      makeArcByStartEnd('band-right', CX_END - 0.15, -0.15, 23.1, -24.15, 22.9, 24.1, true),
    ],
    [
      c('s2-c1', 'COINCIDENT', [pt('band-top', 0), pt('band-left', 0)]),
      c('s2-c2', 'COINCIDENT', [pt('band-left', 1), pt('band-bot', 1)]),
      c('s2-c3', 'COINCIDENT', [pt('band-bot', 0), pt('band-right', 0)]),
      c('s2-c4', 'COINCIDENT', [pt('band-right', 1), pt('band-top', 1)]),
      c('s2-eq1', 'EQUAL_RADIUS', [{ entityId: 'band-top' }, { entityId: 'band-bot' }]),
      c('s2-eq2', 'EQUAL_RADIUS', [{ entityId: 'band-left' }, { entityId: 'band-right' }]),
      c('s2-r1', 'DIAMETER', [{ entityId: 'band-top' }], { value: R_SIDE * 2, isDiameter: true }),
      c('s2-r2', 'DIAMETER', [{ entityId: 'band-right' }], { value: R_END * 2, isDiameter: true }),
      c('s2-dx1', 'DISTANCE_X', [orig, pt('band-top', 1)], { value: 23 }),
      c('s2-dx2', 'DISTANCE_X', [pt('band-top', 0), orig], { value: 23 }),
      c('s2-dy1', 'DISTANCE_Y', [orig, pt('band-top', 1)], { value: 24 }),
      c('s2-dy2', 'DISTANCE_Y', [pt('band-bot', 1), orig], { value: 24 }),
      c('s2-dy3', 'DISTANCE_Y', [orig, pt('band-top', 0)], { value: 24 }),
      c('s2-dy4', 'DISTANCE_Y', [pt('band-bot', 0), orig], { value: 24 }),
      c('s2-dx3', 'DISTANCE_X', [pt('band-bot', 1), orig], { value: 23 }),
      c('s2-dx4', 'DISTANCE_X', [orig, pt('band-bot', 0)], { value: 23 }),
    ]
  );

  // 草圖3：-Z 指握凹槽（寬 32、Y=6..12、R65 弧，施加 ±0.2 mm 擾動）
  const planeRecessNegZ: SketchPlaneDefinition = {
    id: 'plane-recess-negz',
    name: 'PlaneRecessNegZ',
    origin: { x: 0, y: 0, z: -40 },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
  const sk3 = solveAndAssert(
    solver,
    'sk-recess',
    '草圖3-指握凹槽',
    'plane-front',
    planeRecessNegZ,
    [
      makeLine('rec-left', -16.15, 5.85, -15.85, 12.15),
      makeArcByStartEnd('rec-top', 0.15, -51.15, 16.15, 11.9, -16.1, 12.1, true),
      makeLine('rec-right', 16.15, 12.1, 15.85, 5.9),
      makeArcByStartEnd('rec-bot', -0.15, 69.15, -16.15, 6.1, 16.1, 5.9, true),
    ],
    [
      c('s3-c1', 'COINCIDENT', [pt('rec-left', 1), pt('rec-top', 1)]),
      c('s3-c2', 'COINCIDENT', [pt('rec-top', 0), pt('rec-right', 0)]),
      c('s3-c3', 'COINCIDENT', [pt('rec-right', 1), pt('rec-bot', 1)]),
      c('s3-c4', 'COINCIDENT', [pt('rec-bot', 0), pt('rec-left', 0)]),
      c('s3-v1', 'VERTICAL', [{ entityId: 'rec-left' }]),
      c('s3-v2', 'VERTICAL', [{ entityId: 'rec-right' }]),
      c('s3-eq1', 'EQUAL_RADIUS', [{ entityId: 'rec-top' }, { entityId: 'rec-bot' }]),
      c('s3-r1', 'DIAMETER', [{ entityId: 'rec-top' }], { value: 65 * 2, isDiameter: true }),
      c('s3-dx1', 'DISTANCE_X', [pt('rec-left', 0), orig], { value: 16 }),
      c('s3-dx2', 'DISTANCE_X', [orig, pt('rec-right', 1)], { value: 16 }),
      c('s3-dy1', 'DISTANCE_Y', [orig, pt('rec-left', 0)], { value: 6 }),
      c('s3-dy2', 'DISTANCE_Y', [orig, pt('rec-left', 1)], { value: 12 }),
      c('s3-dy3', 'DISTANCE_Y', [orig, pt('rec-right', 0)], { value: 12 }),
      c('s3-dy4', 'DISTANCE_Y', [orig, pt('rec-right', 1)], { value: 6 }),
    ]
  );

  return { sk1: sk1.sketch, sk2: sk2.sketch, sk3: sk3.sketch };
}

describe('Exam 302-2 (塑膠瓶旋蓋) Phase 1B — PlaneGCS 全約束 + S1.3-pad-band 10 面斷言', () => {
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

  it('1. Stage 1 三份核心草圖經 PlaneGCS 求解達 DOF=0、redundants=0、無自交無斷開', () => {
    const { sk1, sk2, sk3 } = buildConstrainedStage1Sketches(solver);
    const bot = sk1.entities['base-bot'] as SketchLineEntity;
    expect(Math.abs(bot.start.x)).toBeLessThan(1e-6);
    expect(Math.abs(bot.start.y)).toBeLessThan(1e-6);
    expect(Math.abs(bot.end.x - R_BASE)).toBeLessThan(1e-6);
    expect(Math.abs(bot.end.y)).toBeLessThan(1e-6);
    expect(Object.keys(sk2.entities)).toHaveLength(4);
    expect(Object.keys(sk3.entities)).toHaveLength(4);
  });

  it('2. 全約束草圖建模 S1.3-pad-band 精確 10 面且 Stage 1 對齊 302-2-1.stp', () => {
    const { sk1, sk2, sk3 } = buildConstrainedStage1Sketches(solver);
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const revBase: RevolveFeature = {
      id: 'rev-base',
      name: '旋轉填料1',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-base',
      axisRef: 'base-axis',
      angle: 360,
      isReversed: false,
      mergeSolids: true,
    };

    engine.recomputeDocument(makeDoc('doc-s1-p1', [sk1, revBase], 'rev-base'), oc, { skipTessellation: true });
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const revBaseShape = registry.get('rev-base')!;
    const domeFaceRef = pickFaceRef(
      oc,
      revBaseShape,
      'rev-base',
      ({ surfType, centroid }) =>
        surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Sphere) && centroid.y > 18
    );

    const surfOffsetDome: SurfaceOffsetFeature = {
      id: 'surf-offset-dome',
      name: '偏移曲面1',
      type: 'SURFACE_OFFSET',
      isVisible: false,
      isSuppressed: false,
      targetFaces: [domeFaceRef],
      offsetDistance: 1.0,
      isReversed: false,
    };

    const padBand: PadFeature = {
      id: 'pad-band',
      name: '伸長1-中央拱帶',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-band',
      depth: 30,
      isSymmetric: false,
      isReversed: false,
      draftAngle: 2.0,
      mergeSolids: true,
      endCondition: 'UP_TO_SURFACE',
      targetSurfaceFeatureId: 'surf-offset-dome',
      autoExtendSurface: true,
    };

    // 中繼里程碑斷言：PlaneGCS 精確解下左右 2° 端錐與外錐同軸合併為 8 面（UI 亞像素下為 10 面），且 y=0 底面必唯一（嚴禁殘留月牙碎片）
    engine.recomputeDocument(
      makeDoc('doc-s1-p2', [sk1, revBase, surfOffsetDome, sk2, padBand], 'pad-band'),
      oc,
      { skipTessellation: true }
    );
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
    const bandShape = registry.get('pad-band')!;
    const bandFaces = countFaces(oc, bandShape);
    console.info('[302-2 1B S1.3-pad-band]', { faces: bandFaces });
    expect(bandFaces, 'S1.3-pad-band 總面數必須精確 10 面').toBe(10);
    expect(
      (() => {
        const sc = new OCCTScope();
        try {
          const si = buildSubShapeIndex(oc, bandShape, sc);
          let y0Count = 0;
          for (let i = 0; i < si.faceCount; i++) {
            const f = sc.track(oc.TopoDS.Face_1(getSubShape(oc, si, 'FACE', i)));
            const ad = sc.track(new oc.BRepAdaptor_Surface_2(f, true));
            if (getOcctEnumToken(ad.GetType()) !== getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane)) continue;
            const bx = sc.track(new oc.Bnd_Box_1());
            oc.BRepBndLib.Add(f, bx, true);
            if (Math.abs(sc.track(bx.CornerMax()).Y()) < 0.01) y0Count++;
          }
          return y0Count;
        } finally {
          sc.dispose();
        }
      })(),
      'S1.3-pad-band y=0 底面必須唯一（零月牙碎片）'
    ).toBe(1);

    // Stage 1 終點：-Z 指握凹槽並對齊 302-2-1.stp
    const negZConeRef = pickFaceRef(
      oc,
      bandShape,
      'pad-band',
      ({ surfType, minZ }) =>
        surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cone) && minZ < -30
    );
    const pocketRecess: PocketFeature = {
      id: 'pocket-recess-negz',
      name: '伸長除料1-指握凹槽',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-recess',
      depth: 20,
      isThroughAll: false,
      isSymmetric: false,
      isReversed: false,
      endCondition: 'OFFSET_FROM_SURFACE',
      targetSurfaceRef: negZConeRef,
      surfaceOffset: 0.6,
      surfaceOffsetMode: 'NORMAL',
      reverseSurfaceOffset: true,
      autoExtendSurface: true,
    };

    engine.recomputeDocument(
      makeDoc('doc-s1-final', [sk1, revBase, surfOffsetDome, sk2, padBand, sk3, pocketRecess], 'pocket-recess-negz'),
      oc,
      { skipTessellation: true }
    );
    expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

    const finalShape = registry.get('pocket-recess-negz')!;
    const stepBytes = exportStepFromShapes(oc, [finalShape]);
    const modeled = measureStepContent(oc, Buffer.from(stepBytes).toString('utf8'));
    const truth = measureStepContent(
      oc,
      fs.readFileSync(path.resolve(process.cwd(), 'e2e/fixtures/302-2-1.stp'), 'utf8')
    );
    const volErrPct = (Math.abs(modeled.volume - truth.volume) / truth.volume) * 100;
    console.info('[302-2 1B Stage 1]', { modeled, truth, volErrPct: +volErrPct.toFixed(4) });

    expect(modeled.solids).toBe(1);
    expect(modeled.faces).toBe(truth.faces);
    expect(modeled.plane).toBe(truth.plane);
    expect(modeled.cyl).toBe(truth.cyl);
    expect(modeled.cone).toBe(truth.cone);
    expect(modeled.sphere).toBe(truth.sphere);
    expect(modeled.bspline).toBe(0);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    registry.clear();
  }, 120000);
});
