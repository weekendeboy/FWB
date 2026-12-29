/**
 * 階段 1B：無頭 PlaneGCS 全約束驗證測試 — 試題 15200-1060304 1/3 (果菜機本體)
 * File: FreeWebCad/src/workers/__tests__/exam-304-1-constrained.occt.test.ts
 *
 * 嚴格驗證規範：
 * 1. 全部 17 張建模草圖一律透過專案正式 PlaneGCSSolver (WASM) 進行無頭求解，
 *    並嚴格斷言每張草圖皆滿足：
 *    - status === 'FULLY_CONSTRAINED'
 *    - dof === 0
 *    - conflictingConstraints.length === 0
 *    - redundantConstraints.length === 0 且 partiallyRedundantConstraints.length === 0
 *    - 除原點錨定 (pt-origin) 外，嚴禁任何非原點 FIXED / LOCK / BLOCK 約束
 *    - 封閉輪廓草圖：無未閉合端點 (extractOpenProfileDetails === 0) 且無自相交 (selfIntersections === 0)
 * 2. 強制初始座標微擾（±0.30 ~ ±0.50 mm）：送入 PlaneGCSSolver 前對所有非原點頂點／圓心／半徑施加確定性偏移，
 *    驗證求解器確實能自偏離初值收斂回精確工程尺寸，並真實重現微米級殘差輸入 3D DAGEngine。
 * 3. 將 PlaneGCS 求解後之完整帶約束草圖依 Stage 1 → Stage 2 (路線 A1 精確 5mm 內腔除料) → Stage 3
 *    送入正式 DocumentTree + DAGEngine，嚴格對齊 304-1-1.stp / 304-1-2.stp / 304-1-3.stp。
 * 4. 支援環境變數 EXPORT_WCAD=1（或自訂路徑）匯出完整帶約束之 docs/handoff/exam-304-1-constrained.wcad
 *    並以 WCADReader.deserialize 驗證往返完整性。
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
  DatumPlaneFeature,
  SketchFeature,
  RevolveFeature,
  PadFeature,
  PocketFeature,
  SweepFeature,
  CircularPatternFeature,
  BooleanFeature,
  ChamferFeature,
  FilletFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import {
  Point2D,
  SketchEntity,
  SketchPointEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchConstraint,
  SketchPlaneDefinition,
  SketchSolveResult,
} from '../../types/sketch';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
} from '../../utils/sketchPlaneMath';
import { computeRotationFromNormalAndXDir } from '../../utils/datumPlanes';
import { computeSketchDiagnostics } from '../../viewport/SketchDiagnostics';
import { WCADWriter } from '../../io/wcad/WCADWriter';
import { WCADReader } from '../../io/wcad/WCADReader';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape, tesselateShape } from '../cad/operations/tesselate';
import { extractOpenProfileDetails } from '../cad/operations/wireEdge/sketchLoopBuilder2D';
import { readStepStream } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';

interface StepSummaryMetrics {
  solids: number;
  faces: number;
  plane: number;
  cyl: number;
  cone: number;
  torus: number;
  rev: number;
  bspline: number;
  volume: number;
  sortedSpans: [number, number, number];
}

interface ConstrainedSketchCheck {
  sketch: SketchFeature;
  solveResult: SketchSolveResult;
  entityCount: number;
  constraintCount: number;
  maxPerturbMm: number;
}

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

const DEG = Math.PI / 180;
const SQRT2 = Math.SQRT2;
const ORIGIN_ID = 'pt-origin';

// =============================================================================
// 基礎幾何與 STEP 量測工具
// =============================================================================

function measureSolidBRep(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): {
  volume: number;
  sortedSpans: [number, number, number];
} {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = Math.abs(props.Mass());

    scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.05, false, 0.5, false));
    const box = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, box, true);
    const minPnt = scope.track(box.CornerMin());
    const maxPnt = scope.track(box.CornerMax());
    const spans: [number, number, number] = [
      maxPnt.X() - minPnt.X(),
      maxPnt.Y() - minPnt.Y(),
      maxPnt.Z() - minPnt.Z(),
    ];
    spans.sort((a, b) => b - a);
    return { volume, sortedSpans: spans };
  } finally {
    scope.dispose();
  }
}

function measureStepContent(oc: OpenCascadeInstance, stepStr: string): StepSummaryMetrics {
  const count = (re: RegExp) => (stepStr.match(re) || []).length;
  const shape = readStepStream(oc, new Uint8Array(Buffer.from(stepStr, 'utf8')));
  let volume = 0;
  let sortedSpans: [number, number, number] = [0, 0, 0];
  try {
    const m = measureSolidBRep(oc, shape);
    volume = m.volume;
    sortedSpans = m.sortedSpans;
  } finally {
    shape.delete();
  }

  return {
    solids: count(/MANIFOLD_SOLID_BREP/g),
    faces: count(/ADVANCED_FACE/g),
    plane: count(/PLANE\(/g),
    cyl: count(/CYLINDRICAL_SURFACE/g),
    cone: count(/CONICAL_SURFACE/g),
    torus: count(/TOROIDAL_SURFACE/g),
    rev: count(/SURFACE_OF_REVOLUTION/g),
    bspline: count(/B_SPLINE_SURFACE_WITH_KNOTS/g),
    volume,
    sortedSpans,
  };
}

function measureGroundTruthStep(oc: OpenCascadeInstance, filename: string): StepSummaryMetrics {
  const filePath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const stepStr = fs.readFileSync(filePath, 'utf8');
  return measureStepContent(oc, stepStr);
}

function makeOriginPoint(): SketchPointEntity {
  return {
    id: ORIGIN_ID,
    type: 'POINT',
    position: { x: 0, y: 0 },
    isConstruction: true,
  };
}

function makePoint(id: string, x: number, y: number, isConstruction = true): SketchPointEntity {
  return {
    id,
    type: 'POINT',
    position: { x, y },
    isConstruction,
  };
}

function makeLine(
  id: string,
  start: Point2D,
  end: Point2D,
  isConstruction = false
): SketchLineEntity {
  return {
    id,
    type: 'LINE',
    start: { x: start.x, y: start.y },
    end: { x: end.x, y: end.y },
    isConstruction,
  };
}

function makeCircle(
  id: string,
  cx: number,
  cy: number,
  radius: number,
  isConstruction = false
): SketchCircleEntity {
  return {
    id,
    type: 'CIRCLE',
    center: { x: cx, y: cy },
    radius,
    isConstruction,
  };
}

function makeArc(
  id: string,
  center: Point2D,
  radius: number,
  startAngle: number,
  endAngle: number,
  isConstruction = false
): SketchArcEntity {
  return {
    id,
    type: 'ARC',
    center: { x: center.x, y: center.y },
    radius,
    startAngle,
    endAngle,
    isConstruction,
  };
}

function makeArcBetween(
  id: string,
  center: Point2D,
  radius: number,
  pStart: Point2D,
  pEnd: Point2D,
  isConstruction = false
): SketchArcEntity {
  const a0 = Math.atan2(pStart.y - center.y, pStart.x - center.x);
  let a1 = Math.atan2(pEnd.y - center.y, pEnd.x - center.x);
  while (a1 <= a0) a1 += 2 * Math.PI;
  return makeArc(id, center, radius, a0, a1, isConstruction);
}

function makeOffsetTopPlane(yOffset: number): SketchPlaneDefinition {
  return {
    id: `plane-top-y-${yOffset}`,
    name: `Top Y=${yOffset}`,
    origin: { x: 0, y: yOffset, z: 0 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 0, z: -1 },
    normal: { x: 0, y: 1, z: 0 },
  };
}

function makeDatumPlaneOffsetTop(
  id: string,
  name: string,
  yOffset: number
): DatumPlaneFeature {
  return {
    id,
    name,
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    referenceMode: 'OFFSET',
    referencePlaneId: 'plane-top',
    offsetDistance: yOffset,
    angle: 0,
    placement: {
      position: { x: 0, y: yOffset, z: 0 },
      rotation: computeRotationFromNormalAndXDir(
        { x: 0, y: 1, z: 0 },
        { x: 1, y: 0, z: 0 }
      ),
    },
  };
}

function addC(map: Record<string, SketchConstraint>, c: SketchConstraint): void {
  if (map[c.id]) {
    throw new Error(`Duplicate constraint id: ${c.id}`);
  }
  map[c.id] = c;
}

/**
 * 確定性初始微擾產生器（±0.30 ~ ±0.50 mm）：
 * 對所有非原點 (pt-origin) 圖元座標與半徑施加嚴格落於 [0.30, 0.50] mm 區間的雙向擾動，
 * 驗證 PlaneGCSSolver 確實從偏離初值收斂回精確尺寸。
 */
function perturbEntitiesDeterministic(
  entitiesList: SketchEntity[],
  seedStr: string
): { perturbed: Record<string, SketchEntity>; maxPerturbMm: number } {
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const nextDelta = (): number => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
    const u = ((h >>> 0) % 10000) / 10000; // [0, 1)
    const sign = (h & 1) === 0 ? 1 : -1;
    return sign * (0.3 + u * 0.2); // ±[0.30, 0.50] mm
  };

  const out: Record<string, SketchEntity> = {};
  let maxPerturbMm = 0;
  const track = (d: number) => {
    const a = Math.abs(d);
    if (a > maxPerturbMm) maxPerturbMm = a;
    return d;
  };

  for (const ent of entitiesList) {
    if (ent.id === ORIGIN_ID && ent.type === 'POINT') {
      out[ent.id] = { ...ent, position: { ...ent.position } };
      continue;
    }
    if (ent.type === 'POINT') {
      out[ent.id] = {
        ...ent,
        position: {
          x: ent.position.x + track(nextDelta()),
          y: ent.position.y + track(nextDelta()),
        },
      };
    } else if (ent.type === 'LINE') {
      out[ent.id] = {
        ...ent,
        start: {
          x: ent.start.x + track(nextDelta()),
          y: ent.start.y + track(nextDelta()),
        },
        end: {
          x: ent.end.x + track(nextDelta()),
          y: ent.end.y + track(nextDelta()),
        },
      };
    } else if (ent.type === 'CIRCLE') {
      out[ent.id] = {
        ...ent,
        center: {
          x: ent.center.x + track(nextDelta()),
          y: ent.center.y + track(nextDelta()),
        },
        radius: Math.max(0.5, ent.radius + track(nextDelta())),
      };
    } else if (ent.type === 'ARC') {
      const rPert = Math.max(0.5, ent.radius + track(nextDelta()));
      // 端點弧長偏移約 ±0.35 mm，避免超大半徑 (R300.5/R155) 角度大幅跳脫吸引域
      const dAng0 = track(nextDelta()) / Math.max(ent.radius, 10);
      const dAng1 = track(nextDelta()) / Math.max(ent.radius, 10);
      out[ent.id] = {
        ...ent,
        center: {
          x: ent.center.x + track(nextDelta()),
          y: ent.center.y + track(nextDelta()),
        },
        radius: rPert,
        startAngle: ent.startAngle + dAng0,
        endAngle: ent.endAngle + dAng1,
      };
    } else {
      out[ent.id] = ent;
    }
  }
  return { perturbed: out, maxPerturbMm };
}

/**
 * 強制檢查：嚴禁對非原點使用 FIXED / LOCK / BLOCK，施加 ±0.3~0.5 mm 微擾後送入 PlaneGCSSolver WASM，
 * 嚴格斷言 DOF === 0、FULLY_CONSTRAINED、redundants === 0、conflicting === 0 與輪廓無斷口無自交。
 */
function solveAndAssertFullyConstrained(
  solver: PlaneGCSSolver,
  spec: {
    id: string;
    name: string;
    supportPlaneId: string;
    plane: SketchPlaneDefinition;
    entitiesList: SketchEntity[];
    constraints: Record<string, SketchConstraint>;
    expectedClosedProfile: boolean;
  }
): ConstrainedSketchCheck {
  // 嚴禁濫用 FIXED / LOCK / BLOCK：僅允許原點 pt-origin 使用 FIXED
  for (const c of Object.values(spec.constraints)) {
    expect(c.type, `${spec.id} 禁用 LOCK 約束`).not.toBe('LOCK');
    expect(c.type, `${spec.id} 禁用 BLOCK 約束`).not.toBe('BLOCK');
    if (c.type === 'FIXED') {
      expect(
        c.targets.length === 1 && c.targets[0].entityId === ORIGIN_ID,
        `${spec.id} FIXED 約束僅限錨定原點 ${ORIGIN_ID}，禁止鎖定 ${JSON.stringify(c.targets)}`
      ).toBe(true);
    }
  }

  const { perturbed, maxPerturbMm } = perturbEntitiesDeterministic(spec.entitiesList, spec.id);
  expect(maxPerturbMm, `${spec.id} 必須施加 >= 0.30 mm 初始微擾`).toBeGreaterThanOrEqual(0.3);
  expect(maxPerturbMm, `${spec.id} 初始微擾應 <= 0.50 mm`).toBeLessThanOrEqual(0.5);

  const res = solver.solve(perturbed, spec.constraints);
  const partialRedundants = res.partiallyRedundantConstraints ?? [];

  if (
    res.status !== 'FULLY_CONSTRAINED' ||
    res.dof !== 0 ||
    res.conflictingConstraints.length > 0 ||
    res.redundantConstraints.length > 0 ||
    partialRedundants.length > 0
  ) {
    console.error(`[PlaneGCS FAIL ${spec.id} (${spec.name})]`, {
      status: res.status,
      dof: res.dof,
      conflicting: res.conflictingConstraints,
      redundant: res.redundantConstraints,
      partiallyRedundant: partialRedundants,
      entityDofMap: res.entityDofMap,
    });
  }

  expect(res.status, `${spec.id} 必須 FULLY_CONSTRAINED`).toBe('FULLY_CONSTRAINED');
  expect(res.dof, `${spec.id} DOF 必須為 0`).toBe(0);
  expect(res.conflictingConstraints, `${spec.id} 不可有衝突約束`).toEqual([]);
  expect(res.redundantConstraints, `${spec.id} 不可有冗餘約束`).toEqual([]);
  expect(partialRedundants, `${spec.id} 不可有部分冗餘約束`).toEqual([]);

  if (spec.expectedClosedProfile) {
    const openDetails = extractOpenProfileDetails(res.entities);
    expect(openDetails, `${spec.id} 不可出現未閉合斷開端點`).toHaveLength(0);

    const diag = computeSketchDiagnostics(res.entities);
    expect(diag.openVertices, `${spec.id} 不可有開放端點`).toHaveLength(0);
    expect(diag.selfIntersections, `${spec.id} 不可有自相交翻轉`).toHaveLength(0);
    expect(diag.canMakeWireFace, `${spec.id} 必須可成面`).toBe(true);
  }

  const sketch: SketchFeature = {
    id: spec.id,
    name: spec.name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: spec.supportPlaneId,
    plane: spec.plane,
    entities: res.entities,
    constraints: spec.constraints,
  };

  return {
    sketch,
    solveResult: res,
    entityCount: Object.keys(res.entities).length,
    constraintCount: Object.keys(spec.constraints).length,
    maxPerturbMm,
  };
}

// =============================================================================
// TNP 子圖元挑選與 DAGEngine 評估輔助
// =============================================================================

function findMatchingFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (info: {
    index: number;
    surfType: OcctEnumToken | undefined;
    cx: number;
    cy: number;
    cz: number;
    nx: number;
    ny: number;
    nz: number;
    area: number;
  }) => boolean
): TopoSubShapeRef[] {
  const scope = new OCCTScope();
  const refs: TopoSubShapeRef[] = [];
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    for (let i = 0; i < idx.faceCount; i++) {
      const fShape = getSubShape(oc, idx, 'FACE', i);
      if (!fShape || fShape.IsNull()) continue;
      const face = scope.track(oc.TopoDS.Face_1(fShape));
      const ad = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const surfType = getOcctEnumToken(ad.GetType());
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const area = Math.abs(props.Mass());
      const com = scope.track(props.CentreOfMass());
      let nx = 0;
      let ny = 0;
      let nz = 0;
      if (surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane)) {
        const pln = scope.track(ad.Plane());
        const dir = scope.track(scope.track(pln.Axis()).Direction());
        const rawOrient = face.Orientation_1?.();
        const orientVal = typeof rawOrient === 'number' ? rawOrient : rawOrient?.value;
        const revEnum = oc.TopAbs_Orientation.TopAbs_REVERSED;
        const revVal = typeof revEnum === 'number' ? revEnum : revEnum.value;
        const rev = orientVal === revVal ? -1 : 1;
        nx = dir.X() * rev;
        ny = dir.Y() * rev;
        nz = dir.Z() * rev;
      }
      if (
        predicate({
          index: i,
          surfType,
          cx: com.X(),
          cy: com.Y(),
          cz: com.Z(),
          nx,
          ny,
          nz,
          area,
        })
      ) {
        refs.push(
          createTopoSubShapeRef(oc, shape, 'FACE', i, sourceFeatureId, `f-${sourceFeatureId}-${i}`, scope)
        );
      }
    }
  } finally {
    scope.dispose();
  }
  return refs;
}

function findMatchingEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (info: {
    index: number;
    curveType: OcctEnumToken | undefined;
    mx: number;
    my: number;
    mz: number;
    len: number;
    p0: { x: number; y: number; z: number };
    p1: { x: number; y: number; z: number };
  }) => boolean
): TopoSubShapeRef[] {
  const scope = new OCCTScope();
  const refs: TopoSubShapeRef[] = [];
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    for (let i = 0; i < idx.edgeCount; i++) {
      const eShape = getSubShape(oc, idx, 'EDGE', i);
      if (!eShape || eShape.IsNull()) continue;
      const edge = scope.track(oc.TopoDS.Edge_1(eShape));
      const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const u0 = curve.FirstParameter();
      const u1 = curve.LastParameter();
      const p0 = scope.track(curve.Value(u0));
      const p1 = scope.track(curve.Value(u1));
      const pm = scope.track(curve.Value(0.5 * (u0 + u1)));
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      const len = Math.abs(props.Mass());
      if (len < 1e-5) continue;
      if (
        predicate({
          index: i,
          curveType: getOcctEnumToken(curve.GetType()),
          mx: pm.X(),
          my: pm.Y(),
          mz: pm.Z(),
          len,
          p0: { x: p0.X(), y: p0.Y(), z: p0.Z() },
          p1: { x: p1.X(), y: p1.Y(), z: p1.Z() },
        })
      ) {
        refs.push(
          createTopoSubShapeRef(oc, shape, 'EDGE', i, sourceFeatureId, `e-${sourceFeatureId}-${i}`, scope)
        );
      }
    }
  } finally {
    scope.dispose();
  }
  return refs;
}

function makeDoc(features: FeatureNode[]): DocumentTree {
  const tipId = features[features.length - 1]?.id ?? null;
  return {
    id: 'doc-exam-304-1-constrained',
    name: '果菜機本體 (15200-1060304 1/3)',
    unit: 'MMGS',
    activeBodyId: 'body-main',
    bodies: [
      {
        id: 'body-main',
        name: '本體1',
        placement: DEFAULT_PLACEMENT,
        features,
        tipFeatureId: tipId,
      },
    ],
    rollbackIndex: -1,
  };
}

function evalAndAssertOk(
  oc: OpenCascadeInstance,
  engine: DAGEngine,
  registry: ShapeRegistry,
  features: FeatureNode[],
  label: string
): { shape: TopoDS_Shape; tipId: string; doc: DocumentTree } {
  const doc = makeDoc(features);
  engine.recomputeDocument(doc, oc, { skipTessellation: true });
  const meta = engine.getLastRecomputeMetadata();
  const errs = meta?.featureErrors ?? {};
  if (Object.keys(errs).length > 0) {
    throw new Error(`[${label}] Feature errors: ${JSON.stringify(errs)}`);
  }
  const tipId = [...features]
    .reverse()
    .find((f) => f.type !== 'SKETCH' && f.type !== 'DATUM_PLANE')!.id;
  const shape = registry.get(tipId);
  if (!shape || shape.IsNull()) {
    throw new Error(`[${label}] Tip feature ${tipId} produced empty shape`);
  }
  return { shape, tipId, doc };
}

// =============================================================================
// 全部 17 張全約束草圖建構器（嚴格遵守 ±0.3~0.5 mm 微擾 + 零非原點 FIXED）
// =============================================================================

function buildConstrainedSkCupRevolve(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const cxArc = 70 - 300.5;
  const cyArc = 120;
  const aStart = Math.atan2(0 - cyArc, 45 - cxArc);
  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeLine('rev-bot', { x: 0, y: 0 }, { x: 45, y: 0 }),
    makeArc('rev-arc', { x: cxArc, y: cyArc }, 300.5, aStart, 0),
    makeLine('rev-v1', { x: 70, y: 120 }, { x: 70, y: 165 }),
    makeLine('rev-step', { x: 70, y: 165 }, { x: 74, y: 165 }),
    makeLine('rev-v2', { x: 74, y: 165 }, { x: 74, y: 195 }),
    makeLine('rev-top', { x: 74, y: 195 }, { x: 0, y: 195 }),
    makeLine('rev-axis', { x: 0, y: 195 }, { x: 0, y: 0 }),
  ];

  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-o0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'rev-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'rev-bot', subIndex: 1 }, { entityId: 'rev-arc', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k2', type: 'COINCIDENT', targets: [{ entityId: 'rev-arc', subIndex: 1 }, { entityId: 'rev-v1', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k3', type: 'COINCIDENT', targets: [{ entityId: 'rev-v1', subIndex: 1 }, { entityId: 'rev-step', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k4', type: 'COINCIDENT', targets: [{ entityId: 'rev-step', subIndex: 1 }, { entityId: 'rev-v2', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k5', type: 'COINCIDENT', targets: [{ entityId: 'rev-v2', subIndex: 1 }, { entityId: 'rev-top', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k6', type: 'COINCIDENT', targets: [{ entityId: 'rev-top', subIndex: 1 }, { entityId: 'rev-axis', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k7', type: 'COINCIDENT', targets: [{ entityId: 'rev-axis', subIndex: 1 }, { entityId: 'rev-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-h1', type: 'HORIZONTAL', targets: [{ entityId: 'rev-bot', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-v1', type: 'VERTICAL', targets: [{ entityId: 'rev-v1', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-h2', type: 'HORIZONTAL', targets: [{ entityId: 'rev-step', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-v2', type: 'VERTICAL', targets: [{ entityId: 'rev-v2', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-h3', type: 'HORIZONTAL', targets: [{ entityId: 'rev-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-v3', type: 'VERTICAL', targets: [{ entityId: 'rev-axis', subIndex: -1 }], isDriving: true });
  // 圓弧於 (70, 120) 與垂直壁 rev-v1 相切 -> 圓心 y = 120，自動解得 (R300.5)
  addC(c, { id: 'c-tan', type: 'TANGENT', targets: [{ entityId: 'rev-arc', subIndex: -1 }, { entityId: 'rev-v1', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-dx1', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'rev-bot', subIndex: 1 }], value: 45, isDriving: true });
  addC(c, { id: 'c-dx2', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'rev-v1', subIndex: 0 }], value: 70, isDriving: true });
  addC(c, { id: 'c-dx3', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'rev-v2', subIndex: 0 }], value: 74, isDriving: true });
  addC(c, { id: 'c-dy1', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'rev-top', subIndex: 1 }], value: 195, isDriving: true });
  addC(c, { id: 'c-dy2', type: 'DISTANCE_Y', targets: [{ entityId: 'rev-v1', subIndex: 0 }, { entityId: 'rev-top', subIndex: 0 }], value: 75, isDriving: true });
  addC(c, { id: 'c-dy3', type: 'DISTANCE_Y', targets: [{ entityId: 'rev-step', subIndex: 1 }, { entityId: 'rev-top', subIndex: 0 }], value: 30, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-cup-revolve',
    name: '草圖1-杯體旋轉截面',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkSpout(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeLine('spout-top', { x: -30, y: 195 }, { x: 30, y: 195 }),
    makeArc('spout-arc', { x: 0, y: 195 }, 30, Math.PI, 2 * Math.PI),
  ];
  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'spout-top', subIndex: 0 }, { entityId: 'spout-arc', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k2', type: 'COINCIDENT', targets: [{ entityId: 'spout-top', subIndex: 1 }, { entityId: 'spout-arc', subIndex: 1 }], isDriving: true });
  addC(c, { id: 'c-h1', type: 'HORIZONTAL', targets: [{ entityId: 'spout-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-poc', type: 'POINT_ON_CURVE', targets: [{ entityId: 'spout-arc', subIndex: 2 }, { entityId: 'spout-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-vc', type: 'VERTICAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'spout-arc', subIndex: 2 }], isDriving: true });
  addC(c, { id: 'c-dy', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'spout-arc', subIndex: 2 }], value: 195, isDriving: true });
  addC(c, { id: 'c-r', type: 'DISTANCE', targets: [{ entityId: 'spout-arc', subIndex: -1 }], value: 30, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-spout',
    name: '草圖2-倒水口半圓R30',
    supportPlaneId: 'plane-right',
    plane: SKETCH_PLANE_RIGHT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkTopSlope(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const slopeY80 = 195 - (20 * 140) / 134;
  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makePoint('pt-lip', 74, 175, true),
    makeLine('sl-bot', { x: -60, y: 195 }, { x: 80, y: slopeY80 }),
    makeLine('sl-r', { x: 80, y: slopeY80 }, { x: 80, y: 210 }),
    makeLine('sl-top', { x: 80, y: 210 }, { x: -60, y: 210 }),
    makeLine('sl-l', { x: -60, y: 210 }, { x: -60, y: 195 }),
  ];
  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'sl-bot', subIndex: 1 }, { entityId: 'sl-r', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k2', type: 'COINCIDENT', targets: [{ entityId: 'sl-r', subIndex: 1 }, { entityId: 'sl-top', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k3', type: 'COINCIDENT', targets: [{ entityId: 'sl-top', subIndex: 1 }, { entityId: 'sl-l', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k4', type: 'COINCIDENT', targets: [{ entityId: 'sl-l', subIndex: 1 }, { entityId: 'sl-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-vr', type: 'VERTICAL', targets: [{ entityId: 'sl-r', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-ht', type: 'HORIZONTAL', targets: [{ entityId: 'sl-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-vl', type: 'VERTICAL', targets: [{ entityId: 'sl-l', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-lip-x', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'pt-lip', subIndex: 0 }], value: 74, isDriving: true });
  addC(c, { id: 'c-lip-y', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'pt-lip', subIndex: 0 }], value: 175, isDriving: true });
  addC(c, { id: 'c-poc', type: 'POINT_ON_CURVE', targets: [{ entityId: 'pt-lip', subIndex: 0 }, { entityId: 'sl-bot', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-134', type: 'DISTANCE_X', targets: [{ entityId: 'sl-bot', subIndex: 0 }, { entityId: 'pt-lip', subIndex: 0 }], value: 134, isDriving: true });
  addC(c, { id: 'c-y195', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'sl-bot', subIndex: 0 }], value: 195, isDriving: true });
  addC(c, { id: 'c-x80', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'sl-r', subIndex: 0 }], value: 80, isDriving: true });
  addC(c, { id: 'c-y210', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'sl-top', subIndex: 0 }], value: 210, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-top-slope',
    name: '草圖3-頂部斜切輪廓',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedFlutePath(
  solver: PlaneGCSSolver,
  id: string,
  name: string,
  dp45Plane: SketchPlaneDefinition,
  rStart: number,
  yKnee: number,
  yTop: number
): ConstrainedSketchCheck {
  const r1 = rStart + yKnee * Math.tan(5 * DEG);
  const r2 = r1 + (yTop - yKnee) / Math.tan(60 * DEG);
  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeLine('ref-h', { x: 0, y: 0 }, { x: 100, y: 0 }, true),
    makeLine('fp-1', { x: rStart, y: 0 }, { x: r1, y: yKnee }),
    makeLine('fp-2', { x: r1, y: yKnee }, { x: r2, y: yTop }),
  ];
  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rh0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ref-h', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rhh', type: 'HORIZONTAL', targets: [{ entityId: 'ref-h', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rhl', type: 'DISTANCE_X', targets: [{ entityId: 'ref-h', subIndex: 0 }, { entityId: 'ref-h', subIndex: 1 }], value: 100, isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'fp-1', subIndex: 1 }, { entityId: 'fp-2', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-y0', type: 'HORIZONTAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'fp-1', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-r0', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'fp-1', subIndex: 0 }], value: rStart, isDriving: true });
  addC(c, { id: 'c-yk', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'fp-1', subIndex: 1 }], value: yKnee, isDriving: true });
  addC(c, { id: 'c-yt', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'fp-2', subIndex: 1 }], value: yTop, isDriving: true });
  addC(c, { id: 'c-a1', type: 'ANGLE', targets: [{ entityId: 'ref-h', subIndex: -1 }, { entityId: 'fp-1', subIndex: -1 }], value: 85, isDriving: true });
  addC(c, { id: 'c-a2', type: 'ANGLE', targets: [{ entityId: 'ref-h', subIndex: -1 }, { entityId: 'fp-2', subIndex: -1 }], value: 60, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id,
    name,
    supportPlaneId: 'dp-45',
    plane: dp45Plane,
    entitiesList,
    constraints: c,
    expectedClosedProfile: false,
  });
}

function buildConstrainedFluteProfile(
  solver: PlaneGCSSolver,
  id: string,
  name: string,
  rStart: number,
  sideLen: number
): ConstrainedSketchCheck {
  const u0 = rStart / SQRT2;
  const v0 = -rStart / SQRT2;
  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeLine('ref-h', { x: 0, y: 0 }, { x: 50, y: 0 }, true),
    makeLine('ref-diag', { x: 0, y: 0 }, { x: u0, y: v0 }, true),
    makeLine('fprof-1', { x: u0, y: v0 }, { x: u0 + sideLen, y: v0 }),
    makeLine('fprof-2', { x: u0 + sideLen, y: v0 }, { x: u0 + sideLen, y: v0 - sideLen }),
    makeLine('fprof-3', { x: u0 + sideLen, y: v0 - sideLen }, { x: u0, y: v0 - sideLen }),
    makeLine('fprof-4', { x: u0, y: v0 - sideLen }, { x: u0, y: v0 }),
  ];
  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rh0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ref-h', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rhh', type: 'HORIZONTAL', targets: [{ entityId: 'ref-h', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rhl', type: 'DISTANCE_X', targets: [{ entityId: 'ref-h', subIndex: 0 }, { entityId: 'ref-h', subIndex: 1 }], value: 50, isDriving: true });
  addC(c, { id: 'c-d0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ref-diag', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-d1', type: 'COINCIDENT', targets: [{ entityId: 'ref-diag', subIndex: 1 }, { entityId: 'fprof-1', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-da', type: 'ANGLE', targets: [{ entityId: 'ref-diag', subIndex: -1 }, { entityId: 'ref-h', subIndex: -1 }], value: 45, isDriving: true });
  addC(c, { id: 'c-dr', type: 'DISTANCE', targets: [{ entityId: 'ref-diag', subIndex: 0 }, { entityId: 'ref-diag', subIndex: 1 }], value: rStart, isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'fprof-1', subIndex: 1 }, { entityId: 'fprof-2', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k2', type: 'COINCIDENT', targets: [{ entityId: 'fprof-2', subIndex: 1 }, { entityId: 'fprof-3', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k3', type: 'COINCIDENT', targets: [{ entityId: 'fprof-3', subIndex: 1 }, { entityId: 'fprof-4', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k4', type: 'COINCIDENT', targets: [{ entityId: 'fprof-4', subIndex: 1 }, { entityId: 'fprof-1', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-h1', type: 'HORIZONTAL', targets: [{ entityId: 'fprof-1', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-v2', type: 'VERTICAL', targets: [{ entityId: 'fprof-2', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-h3', type: 'HORIZONTAL', targets: [{ entityId: 'fprof-3', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-v4', type: 'VERTICAL', targets: [{ entityId: 'fprof-4', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-w', type: 'DISTANCE_X', targets: [{ entityId: 'fprof-1', subIndex: 0 }, { entityId: 'fprof-1', subIndex: 1 }], value: sideLen, isDriving: true });
  addC(c, { id: 'c-h', type: 'DISTANCE_Y', targets: [{ entityId: 'fprof-2', subIndex: 1 }, { entityId: 'fprof-2', subIndex: 0 }], value: sideLen, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id,
    name,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkCavityRevolve(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const rInArc = 295.5;
  const cxArc = 70 - 300.5;
  const cyArc = 120;
  const xCavBotIn = cxArc + Math.sqrt(rInArc * rInArc - (cyArc - 5) * (cyArc - 5));
  const aInStart = Math.atan2(5 - cyArc, xCavBotIn - cxArc);
  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeLine('cr-bot', { x: 0, y: 5 }, { x: xCavBotIn, y: 5 }),
    makeArc('cr-arc', { x: cxArc, y: cyArc }, rInArc, aInStart, 0),
    makeLine('cr-v1', { x: 65, y: 120 }, { x: 65, y: 170 }),
    makeLine('cr-step', { x: 65, y: 170 }, { x: 69, y: 170 }),
    makeLine('cr-v2', { x: 69, y: 170 }, { x: 69, y: 205 }),
    makeLine('cr-top', { x: 69, y: 205 }, { x: 0, y: 205 }),
    makeLine('cr-axis', { x: 0, y: 205 }, { x: 0, y: 5 }),
  ];

  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'cr-bot', subIndex: 1 }, { entityId: 'cr-arc', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k2', type: 'COINCIDENT', targets: [{ entityId: 'cr-arc', subIndex: 1 }, { entityId: 'cr-v1', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k3', type: 'COINCIDENT', targets: [{ entityId: 'cr-v1', subIndex: 1 }, { entityId: 'cr-step', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k4', type: 'COINCIDENT', targets: [{ entityId: 'cr-step', subIndex: 1 }, { entityId: 'cr-v2', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k5', type: 'COINCIDENT', targets: [{ entityId: 'cr-v2', subIndex: 1 }, { entityId: 'cr-top', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k6', type: 'COINCIDENT', targets: [{ entityId: 'cr-top', subIndex: 1 }, { entityId: 'cr-axis', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k7', type: 'COINCIDENT', targets: [{ entityId: 'cr-axis', subIndex: 1 }, { entityId: 'cr-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-h1', type: 'HORIZONTAL', targets: [{ entityId: 'cr-bot', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-v1', type: 'VERTICAL', targets: [{ entityId: 'cr-v1', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-h2', type: 'HORIZONTAL', targets: [{ entityId: 'cr-step', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-v2', type: 'VERTICAL', targets: [{ entityId: 'cr-v2', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-h3', type: 'HORIZONTAL', targets: [{ entityId: 'cr-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-v3', type: 'VERTICAL', targets: [{ entityId: 'cr-axis', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-vx0', type: 'VERTICAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cr-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-dy0', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cr-bot', subIndex: 0 }], value: 5, isDriving: true });
  addC(c, { id: 'c-tan', type: 'TANGENT', targets: [{ entityId: 'cr-arc', subIndex: -1 }, { entityId: 'cr-v1', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rad', type: 'DISTANCE', targets: [{ entityId: 'cr-arc', subIndex: -1 }], value: 295.5, isDriving: true });
  addC(c, { id: 'c-dx1', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cr-v1', subIndex: 0 }], value: 65, isDriving: true });
  addC(c, { id: 'c-dx2', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cr-v2', subIndex: 0 }], value: 69, isDriving: true });
  addC(c, { id: 'c-dy1', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cr-v1', subIndex: 0 }], value: 120, isDriving: true });
  addC(c, { id: 'c-dy2', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cr-step', subIndex: 0 }], value: 170, isDriving: true });
  addC(c, { id: 'c-dy3', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cr-top', subIndex: 0 }], value: 205, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-cavity-revolve',
    name: '草圖5A-內腔旋轉截面5mm等距',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkCavitySpout(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeArc('cs-arc', { x: 0, y: 195 }, 25, Math.PI, 2 * Math.PI),
    makeLine('cs-r', { x: 25, y: 195 }, { x: 25, y: 205 }),
    makeLine('cs-top', { x: 25, y: 205 }, { x: -25, y: 205 }),
    makeLine('cs-l', { x: -25, y: 205 }, { x: -25, y: 195 }),
  ];
  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'cs-arc', subIndex: 1 }, { entityId: 'cs-r', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k2', type: 'COINCIDENT', targets: [{ entityId: 'cs-r', subIndex: 1 }, { entityId: 'cs-top', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k3', type: 'COINCIDENT', targets: [{ entityId: 'cs-top', subIndex: 1 }, { entityId: 'cs-l', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k4', type: 'COINCIDENT', targets: [{ entityId: 'cs-l', subIndex: 1 }, { entityId: 'cs-arc', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-vr', type: 'VERTICAL', targets: [{ entityId: 'cs-r', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-ht', type: 'HORIZONTAL', targets: [{ entityId: 'cs-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-vl', type: 'VERTICAL', targets: [{ entityId: 'cs-l', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-vc', type: 'VERTICAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cs-arc', subIndex: 2 }], isDriving: true });
  addC(c, { id: 'c-dyc', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cs-arc', subIndex: 2 }], value: 195, isDriving: true });
  addC(c, { id: 'c-ha0', type: 'HORIZONTAL', targets: [{ entityId: 'cs-arc', subIndex: 2 }, { entityId: 'cs-arc', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-ha1', type: 'HORIZONTAL', targets: [{ entityId: 'cs-arc', subIndex: 2 }, { entityId: 'cs-arc', subIndex: 1 }], isDriving: true });
  addC(c, { id: 'c-rad', type: 'DISTANCE', targets: [{ entityId: 'cs-arc', subIndex: -1 }], value: 25, isDriving: true });
  addC(c, { id: 'c-dyt', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'cs-top', subIndex: 0 }], value: 205, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-cavity-spout',
    name: '草圖5B-倒水口內腔R25',
    supportPlaneId: 'plane-right',
    plane: SKETCH_PLANE_RIGHT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedBaseLoop(
  solver: PlaneGCSSolver,
  id: string,
  name: string,
  planeNeg20: SketchPlaneDefinition,
  rSide: number,
  rCorner: number,
  prefix: string
): ConstrainedSketchCheck {
  const cArc = (Math.sqrt(155 * 155 - 46.5 * 46.5) - 46.5) / SQRT2;
  const dFil = Math.sqrt(143 * 143 - cArc * cArc) - cArc;

  const ptOn = (cCorner: Point2D, cSide: Point2D): Point2D => {
    const dx = cCorner.x - cSide.x;
    const dy = cCorner.y - cSide.y;
    const d = Math.hypot(dx, dy);
    return { x: cCorner.x + (dx / d) * rCorner, y: cCorner.y + (dy / d) * rCorner };
  };

  const cNE: Point2D = { x: -cArc, y: -cArc };
  const cNW: Point2D = { x: cArc, y: -cArc };
  const cSW: Point2D = { x: cArc, y: cArc };
  const cSE: Point2D = { x: -cArc, y: cArc };
  const fE: Point2D = { x: dFil, y: 0 };
  const fN: Point2D = { x: 0, y: dFil };
  const fW: Point2D = { x: -dFil, y: 0 };
  const fS: Point2D = { x: 0, y: -dFil };

  const pE0 = ptOn(fE, cSE);
  const pE1 = ptOn(fE, cNE);
  const pN0 = ptOn(fN, cNE);
  const pN1 = ptOn(fN, cNW);
  const pW0 = ptOn(fW, cNW);
  const pW1 = ptOn(fW, cSW);
  const pS0 = ptOn(fS, cSW);
  const pS1 = ptOn(fS, cSE);

  const ids = [
    `${prefix}-e`,
    `${prefix}-ne`,
    `${prefix}-n`,
    `${prefix}-nw`,
    `${prefix}-w`,
    `${prefix}-sw`,
    `${prefix}-s`,
    `${prefix}-se`,
  ];

  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeArcBetween(ids[0], fE, rCorner, pE0, pE1),
    makeArcBetween(ids[1], cNE, rSide, pE1, pN0),
    makeArcBetween(ids[2], fN, rCorner, pN0, pN1),
    makeArcBetween(ids[3], cNW, rSide, pN1, pW0),
    makeArcBetween(ids[4], fW, rCorner, pW0, pW1),
    makeArcBetween(ids[5], cSW, rSide, pW1, pS0),
    makeArcBetween(ids[6], fS, rCorner, pS0, pS1),
    makeArcBetween(ids[7], cSE, rSide, pS1, pE0),
  ];

  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });

  for (let i = 0; i < 8; i++) {
    const a = ids[i];
    const b = ids[(i + 1) % 8];
    addC(c, { id: `c-k${i}`, type: 'COINCIDENT', targets: [{ entityId: a, subIndex: 1 }, { entityId: b, subIndex: 0 }], isDriving: true });
    addC(c, { id: `c-t${i}`, type: 'TANGENT', targets: [{ entityId: a, subIndex: -1 }, { entityId: b, subIndex: -1 }], isDriving: true });
  }

  // 四大弧等半徑 rSide、四隅圓角弧等半徑 rCorner
  addC(c, { id: 'c-rs0', type: 'DISTANCE', targets: [{ entityId: ids[1], subIndex: -1 }], value: rSide, isDriving: true });
  addC(c, { id: 'c-rs1', type: 'EQUAL_RADIUS', targets: [{ entityId: ids[1], subIndex: -1 }, { entityId: ids[3], subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rs2', type: 'EQUAL_RADIUS', targets: [{ entityId: ids[1], subIndex: -1 }, { entityId: ids[5], subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rs3', type: 'EQUAL_RADIUS', targets: [{ entityId: ids[1], subIndex: -1 }, { entityId: ids[7], subIndex: -1 }], isDriving: true });

  addC(c, { id: 'c-rc0', type: 'DISTANCE', targets: [{ entityId: ids[0], subIndex: -1 }], value: rCorner, isDriving: true });
  addC(c, { id: 'c-rc1', type: 'EQUAL_RADIUS', targets: [{ entityId: ids[0], subIndex: -1 }, { entityId: ids[2], subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rc2', type: 'EQUAL_RADIUS', targets: [{ entityId: ids[0], subIndex: -1 }, { entityId: ids[4], subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rc3', type: 'EQUAL_RADIUS', targets: [{ entityId: ids[0], subIndex: -1 }, { entityId: ids[6], subIndex: -1 }], isDriving: true });

  // 四隅圓角中心落於正交座標軸，距原點皆為 dFil（由 93×93 45° 外切與 R155/R12 相切唯一決定）
  addC(c, { id: 'c-he', type: 'HORIZONTAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: ids[0], subIndex: 2 }], isDriving: true });
  addC(c, { id: 'c-hw', type: 'HORIZONTAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: ids[4], subIndex: 2 }], isDriving: true });
  addC(c, { id: 'c-vn', type: 'VERTICAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: ids[2], subIndex: 2 }], isDriving: true });
  addC(c, { id: 'c-vs', type: 'VERTICAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: ids[6], subIndex: 2 }], isDriving: true });

  addC(c, { id: 'c-de', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: ids[0], subIndex: 2 }], value: dFil, isDriving: true });
  addC(c, { id: 'c-dw', type: 'DISTANCE_X', targets: [{ entityId: ids[4], subIndex: 2 }, { entityId: ORIGIN_ID, subIndex: 0 }], value: dFil, isDriving: true });
  addC(c, { id: 'c-dn', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: ids[2], subIndex: 2 }], value: dFil, isDriving: true });
  addC(c, { id: 'c-ds', type: 'DISTANCE_Y', targets: [{ entityId: ids[6], subIndex: 2 }, { entityId: ORIGIN_ID, subIndex: 0 }], value: dFil, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id,
    name,
    supportPlaneId: 'dp-y-neg20',
    plane: planeNeg20,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkHandleWeb(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const cx70 = 90 + Math.sqrt(4375);
  const thetaTan = Math.atan2(80 - 125, cx70 - 90);
  const ptTanOut: Point2D = {
    x: 90 + 8.5 * Math.cos(thetaTan),
    y: 125 + 8.5 * Math.sin(thetaTan),
  };
  const xBotOut = cx70 - Math.sqrt(71.5 * 71.5 - (80 - 43.5) * (80 - 43.5));
  const ang71Top = Math.atan2(ptTanOut.y - 80, ptTanOut.x - cx70);
  const ang71Bot = Math.atan2(43.5 - 80, xBotOut - cx70) + 2 * Math.PI;
  const xEmbed = 67;

  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeLine('hw-top', { x: xEmbed, y: 146.5 }, { x: 95, y: 146.5 }),
    makeArc('hw-r165', { x: 95, y: 130 }, 16.5, 0, Math.PI / 2),
    makeLine('hw-right', { x: 111.5, y: 130 }, { x: 111.5, y: 43.5 }),
    makeLine('hw-bot', { x: 111.5, y: 43.5 }, { x: xBotOut, y: 43.5 }),
    makeArc('hw-r715', { x: cx70, y: 80 }, 71.5, ang71Top, ang71Bot),
    makeArc('hw-r85', { x: 90, y: 125 }, 8.5, thetaTan, Math.PI / 2),
    makeLine('hw-arm-bot', { x: 90, y: 133.5 }, { x: xEmbed, y: 133.5 }),
    makeLine('hw-left', { x: xEmbed, y: 133.5 }, { x: xEmbed, y: 146.5 }),
  ];

  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'hw-top', subIndex: 1 }, { entityId: 'hw-r165', subIndex: 1 }], isDriving: true });
  addC(c, { id: 'c-k2', type: 'COINCIDENT', targets: [{ entityId: 'hw-r165', subIndex: 0 }, { entityId: 'hw-right', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k3', type: 'COINCIDENT', targets: [{ entityId: 'hw-right', subIndex: 1 }, { entityId: 'hw-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k4', type: 'COINCIDENT', targets: [{ entityId: 'hw-bot', subIndex: 1 }, { entityId: 'hw-r715', subIndex: 1 }], isDriving: true });
  addC(c, { id: 'c-k5', type: 'COINCIDENT', targets: [{ entityId: 'hw-r715', subIndex: 0 }, { entityId: 'hw-r85', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k6', type: 'COINCIDENT', targets: [{ entityId: 'hw-r85', subIndex: 1 }, { entityId: 'hw-arm-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k7', type: 'COINCIDENT', targets: [{ entityId: 'hw-arm-bot', subIndex: 1 }, { entityId: 'hw-left', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k8', type: 'COINCIDENT', targets: [{ entityId: 'hw-left', subIndex: 1 }, { entityId: 'hw-top', subIndex: 0 }], isDriving: true });

  addC(c, { id: 'c-ht', type: 'HORIZONTAL', targets: [{ entityId: 'hw-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-vr', type: 'VERTICAL', targets: [{ entityId: 'hw-right', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-hb', type: 'HORIZONTAL', targets: [{ entityId: 'hw-bot', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-ha', type: 'HORIZONTAL', targets: [{ entityId: 'hw-arm-bot', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-vl', type: 'VERTICAL', targets: [{ entityId: 'hw-left', subIndex: -1 }], isDriving: true });

  addC(c, { id: 'c-t1', type: 'TANGENT', targets: [{ entityId: 'hw-top', subIndex: -1 }, { entityId: 'hw-r165', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-t2', type: 'TANGENT', targets: [{ entityId: 'hw-r165', subIndex: -1 }, { entityId: 'hw-right', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-t3', type: 'TANGENT', targets: [{ entityId: 'hw-arm-bot', subIndex: -1 }, { entityId: 'hw-r85', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-t4', type: 'TANGENT', targets: [{ entityId: 'hw-r85', subIndex: -1 }, { entityId: 'hw-r715', subIndex: -1 }], isDriving: true });

  addC(c, { id: 'c-dxl', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hw-left', subIndex: 0 }], value: xEmbed, isDriving: true });
  addC(c, { id: 'c-dyt', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hw-top', subIndex: 0 }], value: 146.5, isDriving: true });
  addC(c, { id: 'c-r165', type: 'DISTANCE', targets: [{ entityId: 'hw-r165', subIndex: -1 }], value: 16.5, isDriving: true });
  addC(c, { id: 'c-dxr', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hw-right', subIndex: 0 }], value: 111.5, isDriving: true });
  addC(c, { id: 'c-dyb', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hw-bot', subIndex: 0 }], value: 43.5, isDriving: true });
  addC(c, { id: 'c-dya', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hw-arm-bot', subIndex: 0 }], value: 133.5, isDriving: true });
  addC(c, { id: 'c-dx90', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hw-r85', subIndex: 2 }], value: 90, isDriving: true });
  addC(c, { id: 'c-r85', type: 'DISTANCE', targets: [{ entityId: 'hw-r85', subIndex: -1 }], value: 8.5, isDriving: true });
  addC(c, { id: 'c-r715', type: 'DISTANCE', targets: [{ entityId: 'hw-r715', subIndex: -1 }], value: 71.5, isDriving: true });
  addC(c, { id: 'c-dy80', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hw-r715', subIndex: 2 }], value: 80, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-handle-web',
    name: '草圖8-把手中心腹板',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkHandleFlange(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const cx70 = 90 + Math.sqrt(4375);
  const thetaTan = Math.atan2(80 - 125, cx70 - 90);
  const ptTanOut: Point2D = {
    x: 90 + 8.5 * Math.cos(thetaTan),
    y: 125 + 8.5 * Math.sin(thetaTan),
  };
  const ptTanIn: Point2D = {
    x: 90 + 11.5 * Math.cos(thetaTan),
    y: 125 + 11.5 * Math.sin(thetaTan),
  };
  const xBotOut = cx70 - Math.sqrt(71.5 * 71.5 - (80 - 43.5) * (80 - 43.5));
  const xBotIn = cx70 - Math.sqrt(68.5 * 68.5 - (80 - 43.5) * (80 - 43.5));
  const ang71Top = Math.atan2(ptTanOut.y - 80, ptTanOut.x - cx70);
  const ang71Bot = Math.atan2(43.5 - 80, xBotOut - cx70) + 2 * Math.PI;
  const ang68Top = Math.atan2(ptTanIn.y - 80, ptTanIn.x - cx70);
  const ang68Bot = Math.atan2(43.5 - 80, xBotIn - cx70) + 2 * Math.PI;
  const xEmbed = 67;

  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    // 輪廓 A：外 L 翼緣
    makeLine('hfo-top', { x: xEmbed, y: 146.5 }, { x: 95, y: 146.5 }),
    makeArc('hfo-r165', { x: 95, y: 130 }, 16.5, 0, Math.PI / 2),
    makeLine('hfo-right', { x: 111.5, y: 130 }, { x: 111.5, y: 43.5 }),
    makeLine('hfo-bot', { x: 111.5, y: 43.5 }, { x: 108.5, y: 43.5 }),
    makeLine('hfo-in-r', { x: 108.5, y: 43.5 }, { x: 108.5, y: 130 }),
    makeArc('hfo-r135', { x: 95, y: 130 }, 13.5, 0, Math.PI / 2),
    makeLine('hfo-in-t', { x: 95, y: 143.5 }, { x: xEmbed, y: 143.5 }),
    makeLine('hfo-left', { x: xEmbed, y: 143.5 }, { x: xEmbed, y: 146.5 }),
    // 輪廓 B：內 C 翼緣
    makeLine('hfi-top', { x: xEmbed, y: 136.5 }, { x: 90, y: 136.5 }),
    makeArc('hfi-r115', { x: 90, y: 125 }, 11.5, thetaTan, Math.PI / 2),
    makeArc('hfi-r685', { x: cx70, y: 80 }, 68.5, ang68Top, ang68Bot),
    makeLine('hfi-bot', { x: xBotIn, y: 43.5 }, { x: xBotOut, y: 43.5 }),
    makeArc('hfi-r715', { x: cx70, y: 80 }, 71.5, ang71Top, ang71Bot),
    makeArc('hfi-r85', { x: 90, y: 125 }, 8.5, thetaTan, Math.PI / 2),
    makeLine('hfi-bot-arm', { x: 90, y: 133.5 }, { x: xEmbed, y: 133.5 }),
    makeLine('hfi-left', { x: xEmbed, y: 133.5 }, { x: xEmbed, y: 136.5 }),
  ];

  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });

  // 輪廓 A 約束
  addC(c, { id: 'a-k1', type: 'COINCIDENT', targets: [{ entityId: 'hfo-top', subIndex: 1 }, { entityId: 'hfo-r165', subIndex: 1 }], isDriving: true });
  addC(c, { id: 'a-k2', type: 'COINCIDENT', targets: [{ entityId: 'hfo-r165', subIndex: 0 }, { entityId: 'hfo-right', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'a-k3', type: 'COINCIDENT', targets: [{ entityId: 'hfo-right', subIndex: 1 }, { entityId: 'hfo-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'a-k4', type: 'COINCIDENT', targets: [{ entityId: 'hfo-bot', subIndex: 1 }, { entityId: 'hfo-in-r', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'a-k5', type: 'COINCIDENT', targets: [{ entityId: 'hfo-in-r', subIndex: 1 }, { entityId: 'hfo-r135', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'a-k6', type: 'COINCIDENT', targets: [{ entityId: 'hfo-r135', subIndex: 1 }, { entityId: 'hfo-in-t', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'a-k7', type: 'COINCIDENT', targets: [{ entityId: 'hfo-in-t', subIndex: 1 }, { entityId: 'hfo-left', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'a-k8', type: 'COINCIDENT', targets: [{ entityId: 'hfo-left', subIndex: 1 }, { entityId: 'hfo-top', subIndex: 0 }], isDriving: true });

  addC(c, { id: 'a-ht', type: 'HORIZONTAL', targets: [{ entityId: 'hfo-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-vr', type: 'VERTICAL', targets: [{ entityId: 'hfo-right', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-hb', type: 'HORIZONTAL', targets: [{ entityId: 'hfo-bot', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-vir', type: 'VERTICAL', targets: [{ entityId: 'hfo-in-r', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-hit', type: 'HORIZONTAL', targets: [{ entityId: 'hfo-in-t', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-vl', type: 'VERTICAL', targets: [{ entityId: 'hfo-left', subIndex: -1 }], isDriving: true });

  addC(c, { id: 'a-cc', type: 'CONCENTRIC', targets: [{ entityId: 'hfo-r165', subIndex: -1 }, { entityId: 'hfo-r135', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-t1', type: 'TANGENT', targets: [{ entityId: 'hfo-top', subIndex: -1 }, { entityId: 'hfo-r165', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-t2', type: 'TANGENT', targets: [{ entityId: 'hfo-r165', subIndex: -1 }, { entityId: 'hfo-right', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-t3', type: 'TANGENT', targets: [{ entityId: 'hfo-in-r', subIndex: -1 }, { entityId: 'hfo-r135', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'a-t4', type: 'TANGENT', targets: [{ entityId: 'hfo-r135', subIndex: -1 }, { entityId: 'hfo-in-t', subIndex: -1 }], isDriving: true });

  addC(c, { id: 'a-dxl', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfo-left', subIndex: 0 }], value: xEmbed, isDriving: true });
  addC(c, { id: 'a-dyt', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfo-top', subIndex: 0 }], value: 146.5, isDriving: true });
  addC(c, { id: 'a-r165', type: 'DISTANCE', targets: [{ entityId: 'hfo-r165', subIndex: -1 }], value: 16.5, isDriving: true });
  addC(c, { id: 'a-r135', type: 'DISTANCE', targets: [{ entityId: 'hfo-r135', subIndex: -1 }], value: 13.5, isDriving: true });
  addC(c, { id: 'a-dxr', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfo-right', subIndex: 0 }], value: 111.5, isDriving: true });
  addC(c, { id: 'a-dyb', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfo-bot', subIndex: 0 }], value: 43.5, isDriving: true });

  // 輪廓 B 約束
  addC(c, { id: 'b-k1', type: 'COINCIDENT', targets: [{ entityId: 'hfi-top', subIndex: 1 }, { entityId: 'hfi-r115', subIndex: 1 }], isDriving: true });
  addC(c, { id: 'b-k2', type: 'COINCIDENT', targets: [{ entityId: 'hfi-r115', subIndex: 0 }, { entityId: 'hfi-r685', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'b-k3', type: 'COINCIDENT', targets: [{ entityId: 'hfi-r685', subIndex: 1 }, { entityId: 'hfi-bot', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'b-k4', type: 'COINCIDENT', targets: [{ entityId: 'hfi-bot', subIndex: 1 }, { entityId: 'hfi-r715', subIndex: 1 }], isDriving: true });
  addC(c, { id: 'b-k5', type: 'COINCIDENT', targets: [{ entityId: 'hfi-r715', subIndex: 0 }, { entityId: 'hfi-r85', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'b-k6', type: 'COINCIDENT', targets: [{ entityId: 'hfi-r85', subIndex: 1 }, { entityId: 'hfi-bot-arm', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'b-k7', type: 'COINCIDENT', targets: [{ entityId: 'hfi-bot-arm', subIndex: 1 }, { entityId: 'hfi-left', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'b-k8', type: 'COINCIDENT', targets: [{ entityId: 'hfi-left', subIndex: 1 }, { entityId: 'hfi-top', subIndex: 0 }], isDriving: true });

  addC(c, { id: 'b-ht', type: 'HORIZONTAL', targets: [{ entityId: 'hfi-top', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'b-hb', type: 'HORIZONTAL', targets: [{ entityId: 'hfi-bot', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'b-ha', type: 'HORIZONTAL', targets: [{ entityId: 'hfi-bot-arm', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'b-vl', type: 'VERTICAL', targets: [{ entityId: 'hfi-left', subIndex: -1 }], isDriving: true });

  addC(c, { id: 'b-cc1', type: 'CONCENTRIC', targets: [{ entityId: 'hfi-r115', subIndex: -1 }, { entityId: 'hfi-r85', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'b-cc2', type: 'CONCENTRIC', targets: [{ entityId: 'hfi-r685', subIndex: -1 }, { entityId: 'hfi-r715', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'b-t1', type: 'TANGENT', targets: [{ entityId: 'hfi-top', subIndex: -1 }, { entityId: 'hfi-r115', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'b-t2', type: 'TANGENT', targets: [{ entityId: 'hfi-bot-arm', subIndex: -1 }, { entityId: 'hfi-r85', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'b-t3', type: 'TANGENT', targets: [{ entityId: 'hfi-r85', subIndex: -1 }, { entityId: 'hfi-r715', subIndex: -1 }], isDriving: true });

  addC(c, { id: 'b-dxl', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfi-left', subIndex: 0 }], value: xEmbed, isDriving: true });
  addC(c, { id: 'b-dya', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfi-bot-arm', subIndex: 0 }], value: 133.5, isDriving: true });
  addC(c, { id: 'b-dx90', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfi-r85', subIndex: 2 }], value: 90, isDriving: true });
  addC(c, { id: 'b-r85', type: 'DISTANCE', targets: [{ entityId: 'hfi-r85', subIndex: -1 }], value: 8.5, isDriving: true });
  addC(c, { id: 'b-r115', type: 'DISTANCE', targets: [{ entityId: 'hfi-r115', subIndex: -1 }], value: 11.5, isDriving: true });
  addC(c, { id: 'b-r715', type: 'DISTANCE', targets: [{ entityId: 'hfi-r715', subIndex: -1 }], value: 71.5, isDriving: true });
  addC(c, { id: 'b-r685', type: 'DISTANCE', targets: [{ entityId: 'hfi-r685', subIndex: -1 }], value: 68.5, isDriving: true });
  addC(c, { id: 'b-dy80', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfi-r715', subIndex: 2 }], value: 80, isDriving: true });
  addC(c, { id: 'b-dyb', type: 'DISTANCE_Y', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hfi-bot', subIndex: 0 }], value: 43.5, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-handle-flange',
    name: '草圖9-把手周邊3mm翼緣',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkHandleBoss(
  solver: PlaneGCSSolver,
  plane1465: SketchPlaneDefinition
): ConstrainedSketchCheck {
  const rBoss = 18;
  const rCup = 67.5;
  const xBoss = 70;
  const xInt = (xBoss * xBoss + rCup * rCup - rBoss * rBoss) / (2 * xBoss);
  const yInt = Math.sqrt(rCup * rCup - xInt * xInt);
  const aBossStart = Math.atan2(-yInt, xInt - xBoss);
  const aBossEnd = Math.atan2(yInt, xInt - xBoss);
  const aCupStart = Math.atan2(-yInt, xInt);
  const aCupEnd = Math.atan2(yInt, xInt);

  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeArc('hb-boss', { x: xBoss, y: 0 }, rBoss, aBossStart, aBossEnd),
    makeArc('hb-cup', { x: 0, y: 0 }, rCup, aCupStart, aCupEnd),
  ];

  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k1', type: 'COINCIDENT', targets: [{ entityId: 'hb-boss', subIndex: 0 }, { entityId: 'hb-cup', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-k2', type: 'COINCIDENT', targets: [{ entityId: 'hb-boss', subIndex: 1 }, { entityId: 'hb-cup', subIndex: 1 }], isDriving: true });
  addC(c, { id: 'c-cc', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hb-cup', subIndex: 2 }], isDriving: true });
  addC(c, { id: 'c-hb', type: 'HORIZONTAL', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hb-boss', subIndex: 2 }], isDriving: true });
  addC(c, { id: 'c-dx', type: 'DISTANCE_X', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'hb-boss', subIndex: 2 }], value: xBoss, isDriving: true });
  addC(c, { id: 'c-rb', type: 'DISTANCE', targets: [{ entityId: 'hb-boss', subIndex: -1 }], value: rBoss, isDriving: true });
  addC(c, { id: 'c-rc', type: 'DISTANCE', targets: [{ entityId: 'hb-cup', subIndex: -1 }], value: rCup, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-handle-boss',
    name: '草圖10-把手頂部Ø36凸耳',
    supportPlaneId: 'dp-y-1465',
    plane: plane1465,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkLugs(
  solver: PlaneGCSSolver,
  planeNeg10: SketchPlaneDefinition
): ConstrainedSketchCheck {
  const c45 = 1 / SQRT2;
  // 局部座標 (u=X, v=-Z)：45° 徑向單位向量 rHat = (c45, -c45)，切向單位向量 wHat = (c45, c45)
  const toUV = (r: number, w: number): Point2D => ({
    x: (r + w) * c45,
    y: (-r + w) * c45,
  });

  const lugSpecs = [
    { prefix: 'lm', r0: 38, r1: 51, w0: -2.5, w1: 2.5 },
    { prefix: 'lp', r0: 38, r1: 49.5, w0: 18.5, w1: 21.5 },
    { prefix: 'ln', r0: 38, r1: 49.5, w0: -21.5, w1: -18.5 },
  ];

  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeLine('ref-h', { x: 0, y: 0 }, { x: 50, y: 0 }, true),
    makeLine('ref-rad', { x: 0, y: 0 }, toUV(50, 0), true),
    makeLine('ref-perp', { x: 0, y: 0 }, toUV(0, 50), true),
  ];

  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rh0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ref-h', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rhh', type: 'HORIZONTAL', targets: [{ entityId: 'ref-h', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rhl', type: 'DISTANCE_X', targets: [{ entityId: 'ref-h', subIndex: 0 }, { entityId: 'ref-h', subIndex: 1 }], value: 50, isDriving: true });

  addC(c, { id: 'c-rr0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ref-rad', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rra', type: 'ANGLE', targets: [{ entityId: 'ref-rad', subIndex: -1 }, { entityId: 'ref-h', subIndex: -1 }], value: 45, isDriving: true });
  addC(c, { id: 'c-rrl', type: 'DISTANCE', targets: [{ entityId: 'ref-rad', subIndex: 0 }, { entityId: 'ref-rad', subIndex: 1 }], value: 50, isDriving: true });

  addC(c, { id: 'c-rp0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ref-perp', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rpp', type: 'PERPENDICULAR', targets: [{ entityId: 'ref-rad', subIndex: -1 }, { entityId: 'ref-perp', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rpl', type: 'DISTANCE', targets: [{ entityId: 'ref-perp', subIndex: 0 }, { entityId: 'ref-perp', subIndex: 1 }], value: 50, isDriving: true });

  for (const s of lugSpecs) {
    const p0 = toUV(s.r0, s.w0);
    const p1 = toUV(s.r1, s.w0);
    const p2 = toUV(s.r1, s.w1);
    const p3 = toUV(s.r0, s.w1);
    const l0 = `${s.prefix}-0`; // 沿 rHat (w=w0)
    const l1 = `${s.prefix}-1`; // 沿 wHat (r=r1)
    const l2 = `${s.prefix}-2`; // 沿 rHat (w=w1)
    const l3 = `${s.prefix}-3`; // 沿 wHat (r=r0)
    entitiesList.push(
      makeLine(l0, p0, p1),
      makeLine(l1, p1, p2),
      makeLine(l2, p2, p3),
      makeLine(l3, p3, p0)
    );
    addC(c, { id: `${s.prefix}-k0`, type: 'COINCIDENT', targets: [{ entityId: l0, subIndex: 1 }, { entityId: l1, subIndex: 0 }], isDriving: true });
    addC(c, { id: `${s.prefix}-k1`, type: 'COINCIDENT', targets: [{ entityId: l1, subIndex: 1 }, { entityId: l2, subIndex: 0 }], isDriving: true });
    addC(c, { id: `${s.prefix}-k2`, type: 'COINCIDENT', targets: [{ entityId: l2, subIndex: 1 }, { entityId: l3, subIndex: 0 }], isDriving: true });
    addC(c, { id: `${s.prefix}-k3`, type: 'COINCIDENT', targets: [{ entityId: l3, subIndex: 1 }, { entityId: l0, subIndex: 0 }], isDriving: true });

    addC(c, { id: `${s.prefix}-p0`, type: 'PARALLEL', targets: [{ entityId: l0, subIndex: -1 }, { entityId: 'ref-rad', subIndex: -1 }], isDriving: true });
    addC(c, { id: `${s.prefix}-p2`, type: 'PARALLEL', targets: [{ entityId: l2, subIndex: -1 }, { entityId: 'ref-rad', subIndex: -1 }], isDriving: true });
    addC(c, { id: `${s.prefix}-q1`, type: 'PERPENDICULAR', targets: [{ entityId: l1, subIndex: -1 }, { entityId: 'ref-rad', subIndex: -1 }], isDriving: true });
    addC(c, { id: `${s.prefix}-q3`, type: 'PERPENDICULAR', targets: [{ entityId: l3, subIndex: -1 }, { entityId: 'ref-rad', subIndex: -1 }], isDriving: true });

    addC(c, { id: `${s.prefix}-dr0`, type: 'DISTANCE', targets: [{ entityId: l0, subIndex: 0 }, { entityId: 'ref-perp', subIndex: -1 }], value: s.r0, isDriving: true });
    addC(c, { id: `${s.prefix}-dr1`, type: 'DISTANCE', targets: [{ entityId: l0, subIndex: 1 }, { entityId: 'ref-perp', subIndex: -1 }], value: s.r1, isDriving: true });
    addC(c, { id: `${s.prefix}-dw0`, type: 'DISTANCE', targets: [{ entityId: l0, subIndex: 0 }, { entityId: 'ref-rad', subIndex: -1 }], value: Math.abs(s.w0), isDriving: true });
    addC(c, { id: `${s.prefix}-dw1`, type: 'DISTANCE', targets: [{ entityId: l2, subIndex: 1 }, { entityId: 'ref-rad', subIndex: -1 }], value: Math.abs(s.w1), isDriving: true });
  }

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-lugs',
    name: '草圖11-底座內側3卡榫',
    supportPlaneId: 'dp-y-neg10',
    plane: planeNeg10,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkSplitRing(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const rOut = 30;
  const rIn = 24;
  const halfSlot = 4;
  const theta0 = -Math.PI / 4;
  const dOut = Math.asin(halfSlot / rOut);
  const dIn = Math.asin(halfSlot / rIn);
  const ptAt = (r: number, ang: number): Point2D => ({
    x: r * Math.cos(ang),
    y: r * Math.sin(ang),
  });

  const a1Out0 = theta0 + dOut;
  const a1Out1 = theta0 + Math.PI - dOut;
  const a1In0 = theta0 + dIn;
  const a1In1 = theta0 + Math.PI - dIn;

  const a2Out0 = theta0 + Math.PI + dOut;
  const a2Out1 = theta0 + 2 * Math.PI - dOut;
  const a2In0 = theta0 + Math.PI + dIn;
  const a2In1 = theta0 + 2 * Math.PI - dIn;

  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeLine('ref-h', { x: 0, y: 0 }, { x: 40, y: 0 }, true),
    makeLine('ref-rad', { x: 0, y: 0 }, { x: 40 / SQRT2, y: -40 / SQRT2 }, true),
    // 半環 A
    makeArc('sr1-out', { x: 0, y: 0 }, rOut, a1Out0, a1Out1),
    makeLine('sr1-c1', ptAt(rOut, a1Out1), ptAt(rIn, a1In1)),
    makeArc('sr1-in', { x: 0, y: 0 }, rIn, a1In0, a1In1),
    makeLine('sr1-c0', ptAt(rIn, a1In0), ptAt(rOut, a1Out0)),
    // 半環 B
    makeArc('sr2-out', { x: 0, y: 0 }, rOut, a2Out0, a2Out1),
    makeLine('sr2-c1', ptAt(rOut, a2Out1), ptAt(rIn, a2In1)),
    makeArc('sr2-in', { x: 0, y: 0 }, rIn, a2In0, a2In1),
    makeLine('sr2-c0', ptAt(rIn, a2In0), ptAt(rOut, a2Out0)),
  ];

  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rh0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ref-h', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rhh', type: 'HORIZONTAL', targets: [{ entityId: 'ref-h', subIndex: -1 }], isDriving: true });
  addC(c, { id: 'c-rhl', type: 'DISTANCE_X', targets: [{ entityId: 'ref-h', subIndex: 0 }, { entityId: 'ref-h', subIndex: 1 }], value: 40, isDriving: true });
  addC(c, { id: 'c-rr0', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ref-rad', subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-rra', type: 'ANGLE', targets: [{ entityId: 'ref-rad', subIndex: -1 }, { entityId: 'ref-h', subIndex: -1 }], value: 45, isDriving: true });
  addC(c, { id: 'c-rrl', type: 'DISTANCE', targets: [{ entityId: 'ref-rad', subIndex: 0 }, { entityId: 'ref-rad', subIndex: 1 }], value: 40, isDriving: true });

  for (const p of ['sr1', 'sr2']) {
    addC(c, { id: `${p}-k1`, type: 'COINCIDENT', targets: [{ entityId: `${p}-out`, subIndex: 1 }, { entityId: `${p}-c1`, subIndex: 0 }], isDriving: true });
    addC(c, { id: `${p}-k2`, type: 'COINCIDENT', targets: [{ entityId: `${p}-c1`, subIndex: 1 }, { entityId: `${p}-in`, subIndex: 1 }], isDriving: true });
    addC(c, { id: `${p}-k3`, type: 'COINCIDENT', targets: [{ entityId: `${p}-in`, subIndex: 0 }, { entityId: `${p}-c0`, subIndex: 0 }], isDriving: true });
    addC(c, { id: `${p}-k4`, type: 'COINCIDENT', targets: [{ entityId: `${p}-c0`, subIndex: 1 }, { entityId: `${p}-out`, subIndex: 0 }], isDriving: true });
    addC(c, { id: `${p}-co`, type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: `${p}-out`, subIndex: 2 }], isDriving: true });
    addC(c, { id: `${p}-ci`, type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: `${p}-in`, subIndex: 2 }], isDriving: true });
    addC(c, { id: `${p}-ro`, type: 'DISTANCE', targets: [{ entityId: `${p}-out`, subIndex: -1 }], value: rOut, isDriving: true });
    addC(c, { id: `${p}-ri`, type: 'DISTANCE', targets: [{ entityId: `${p}-in`, subIndex: -1 }], value: rIn, isDriving: true });
    addC(c, { id: `${p}-p0`, type: 'PARALLEL', targets: [{ entityId: `${p}-c0`, subIndex: -1 }, { entityId: 'ref-rad', subIndex: -1 }], isDriving: true });
    addC(c, { id: `${p}-p1`, type: 'PARALLEL', targets: [{ entityId: `${p}-c1`, subIndex: -1 }, { entityId: 'ref-rad', subIndex: -1 }], isDriving: true });
    addC(c, { id: `${p}-d0`, type: 'DISTANCE', targets: [{ entityId: `${p}-c0`, subIndex: 0 }, { entityId: 'ref-rad', subIndex: -1 }], value: halfSlot, isDriving: true });
    addC(c, { id: `${p}-d1`, type: 'DISTANCE', targets: [{ entityId: `${p}-c1`, subIndex: 0 }, { entityId: 'ref-rad', subIndex: -1 }], value: halfSlot, isDriving: true });
  }

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-split-ring',
    name: '草圖12-底部雙缺口軸套環',
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

function buildConstrainedSkCenterHole(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const entitiesList: SketchEntity[] = [
    makeOriginPoint(),
    makeCircle('ch-1', 0, 0, 5),
  ];
  const c: Record<string, SketchConstraint> = {};
  addC(c, { id: 'c-org', type: 'FIXED', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }], isDriving: true });
  addC(c, { id: 'c-cc', type: 'COINCIDENT', targets: [{ entityId: ORIGIN_ID, subIndex: 0 }, { entityId: 'ch-1', subIndex: 2 }], isDriving: true });
  addC(c, { id: 'c-dia', type: 'DIAMETER', targets: [{ entityId: 'ch-1', subIndex: -1 }], value: 10, isDriving: true });

  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-center-hole',
    name: '草圖13-底板中心Ø10貫穿孔',
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
  });
}

// =============================================================================
// 階段 1 / 2 / 3 全約束特徵樹組裝
// =============================================================================

function buildConstrainedStage1(
  solver: PlaneGCSSolver,
  checks: ConstrainedSketchCheck[]
): FeatureNode[] {
  const features: FeatureNode[] = [];

  const c1 = buildConstrainedSkCupRevolve(solver);
  checks.push(c1);
  features.push(c1.sketch);

  const revCup: RevolveFeature = {
    id: 'rev-cup-body',
    name: '旋轉1-杯體主體',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cup-revolve',
    axisRef: 'rev-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };
  features.push(revCup);

  const c2 = buildConstrainedSkSpout(solver);
  checks.push(c2);
  features.push(c2.sketch);

  const padSpout: PadFeature = {
    id: 'pad-spout',
    name: '伸長1-倒水口',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-spout',
    depth: 95,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: true,
  };
  features.push(padSpout);

  const c3 = buildConstrainedSkTopSlope(solver);
  checks.push(c3);
  features.push(c3.sketch);

  const pocketSlope: PocketFeature = {
    id: 'pocket-top-slope',
    name: '除料1-頂部斜面',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-top-slope',
    depth: 200,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
  };
  features.push(pocketSlope);

  const dp45Plane: SketchPlaneDefinition = {
    id: 'dp-45',
    name: '45deg Flute Plane',
    origin: { x: 0, y: 0, z: 0 },
    xDir: { x: 1 / SQRT2, y: 0, z: 1 / SQRT2 },
    yDir: { x: 0, y: 1, z: 0 },
    normal: { x: -1 / SQRT2, y: 0, z: 1 / SQRT2 },
  };
  const dp45: DatumPlaneFeature = {
    id: 'dp-45',
    name: '基準面4-45度導流面',
    type: 'DATUM_PLANE',
    isVisible: true,
    isSuppressed: false,
    referenceMode: 'ANGLE',
    referencePlaneId: 'plane-front',
    angle: -45,
    offsetDistance: 0,
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: computeRotationFromNormalAndXDir(dp45Plane.normal, dp45Plane.xDir),
    },
  };
  features.push(dp45);

  const c4 = buildConstrainedFlutePath(solver, 'sk-flute-path', '草圖4-導流槽路徑', dp45Plane, 46, 110, 150);
  checks.push(c4);
  features.push(c4.sketch);

  const c5 = buildConstrainedFluteProfile(solver, 'sk-flute-profile', '草圖5-導流槽50x50截面', 46, 50);
  checks.push(c5);
  features.push(c5.sketch);

  const sweepFlute: SweepFeature = {
    id: 'sweep-flute',
    name: '掃掠除料1-導流凹槽',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'SUBTRACT',
    profileSketchId: 'sk-flute-profile',
    pathSketchId: 'sk-flute-path',
    orientationMode: 'FIXED',
    transitionMode: 'RIGHT_CORNER',
  };
  features.push(sweepFlute);

  const patternFlute: CircularPatternFeature = {
    id: 'pattern-flute-4',
    name: '環狀陣列1-4向導流凹槽',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['sweep-flute'],
    axisRef: 'axis-y',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };
  features.push(patternFlute);

  return features;
}

function buildConstrainedStage2(
  oc: OpenCascadeInstance,
  solver: PlaneGCSSolver,
  engine: DAGEngine,
  registry: ShapeRegistry,
  checks: ConstrainedSketchCheck[]
): { features: FeatureNode[]; tipId: string } {
  const features = buildConstrainedStage1(solver, checks);
  const s1 = evalAndAssertOk(oc, engine, registry, features, 'C-S1');

  // 路線 A1：標準特徵精確 5 mm 內腔工具體 + 布林除料
  const cCavRev = buildConstrainedSkCavityRevolve(solver);
  checks.push(cCavRev);
  features.push(cCavRev.sketch);

  const revCavityBody: RevolveFeature = {
    id: 'rev-cavity-body',
    name: '旋轉2-主內腔工具體',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cavity-revolve',
    axisRef: 'cr-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: false,
  };
  features.push(revCavityBody);

  const cCavSpout = buildConstrainedSkCavitySpout(solver);
  checks.push(cCavSpout);
  features.push(cCavSpout.sketch);

  const padCavitySpout: PadFeature = {
    id: 'pad-cavity-spout',
    name: '伸長2A-倒水口內腔',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cavity-spout',
    depth: 105,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: true,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['rev-cavity-body'],
  };
  features.push(padCavitySpout);

  const tan5 = Math.tan(5 * DEG);
  const tan30 = Math.tan(30 * DEG);
  const dr1 = 5 * Math.sqrt(2 + tan5 * tan5);
  const dr2 = 5 * Math.sqrt(2 + tan30 * tan30);
  const yKneeIn = 110 + (dr2 - dr1) / (tan30 - tan5);
  const rIn0 = 46 - dr1;

  const dp45Plane: SketchPlaneDefinition = {
    id: 'dp-45',
    name: '45deg Flute Plane',
    origin: { x: 0, y: 0, z: 0 },
    xDir: { x: 1 / SQRT2, y: 0, z: 1 / SQRT2 },
    yDir: { x: 0, y: 1, z: 0 },
    normal: { x: -1 / SQRT2, y: 0, z: 1 / SQRT2 },
  };
  const cCavFP = buildConstrainedFlutePath(
    solver,
    'sk-cavity-flute-path',
    '草圖5C-內腔導流肋5mm偏置路徑',
    dp45Plane,
    rIn0,
    yKneeIn,
    160
  );
  checks.push(cCavFP);
  features.push(cCavFP.sketch);

  const cCavFProf = buildConstrainedFluteProfile(
    solver,
    'sk-cavity-flute-profile',
    '草圖5D-內腔導流肋截面',
    rIn0,
    60
  );
  checks.push(cCavFProf);
  features.push(cCavFProf.sketch);

  const sweepCavFlute: SweepFeature = {
    id: 'sweep-cavity-flute',
    name: '掃掠除料2-內腔導流內肋',
    type: 'SWEEP',
    isVisible: true,
    isSuppressed: false,
    operation: 'SUBTRACT',
    profileSketchId: 'sk-cavity-flute-profile',
    pathSketchId: 'sk-cavity-flute-path',
    orientationMode: 'FIXED',
    transitionMode: 'RIGHT_CORNER',
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['rev-cavity-body'],
  };
  features.push(sweepCavFlute);

  const patternCavFlute: CircularPatternFeature = {
    id: 'pattern-cavity-flute-4',
    name: '環狀陣列2-4向內腔導流內肋',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['sweep-cavity-flute'],
    axisRef: 'axis-y',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['rev-cavity-body'],
  };
  features.push(patternCavFlute);

  const boolCutCavity: BooleanFeature = {
    id: 'bool-cut-cavity',
    name: '布林0-5mm精確內腔掏空',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'CUT',
    targetBodyFeatureId: s1.tipId,
    toolBodyFeatureIds: ['pattern-cavity-flute-4'],
    simplifyResult: true,
  };
  features.push(boolCutCavity);
  const sShell = evalAndAssertOk(oc, engine, registry, features, 'C-S2.1-shell-cavity');

  // 底座外殼 (R155 + R12) + 內腔除料 (R150 + R7) + 聯集
  const dpNeg20 = makeDatumPlaneOffsetTop('dp-y-neg20', '基準面5-底座底面Y-20', -20);
  features.push(dpNeg20);
  const planeNeg20 = makeOffsetTopPlane(-20);

  const cBaseOut = buildConstrainedBaseLoop(
    solver,
    'sk-base-outer',
    '草圖6-底座外廓R155_R12',
    planeNeg20,
    155,
    12,
    'bo'
  );
  checks.push(cBaseOut);
  features.push(cBaseOut.sketch);

  const padBaseOuter: PadFeature = {
    id: 'pad-base-outer',
    name: '伸長2-底座獨立外殼R155_R12',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base-outer',
    depth: 30,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: false,
  };
  features.push(padBaseOuter);

  const cBaseIn = buildConstrainedBaseLoop(
    solver,
    'sk-base-inner',
    '草圖7-底座內腔R150_R7',
    planeNeg20,
    150,
    7,
    'bi'
  );
  checks.push(cBaseIn);
  features.push(cBaseIn.sketch);

  const pocketBaseInner: PocketFeature = {
    id: 'pocket-base-inner',
    name: '除料2-底座5mm空腔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base-inner',
    depth: 25,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: false,
    scopeMode: 'SELECTED_BODIES',
    targetSolidKeys: ['pad-base-outer'],
  };
  features.push(pocketBaseInner);

  const boolFuseBase: BooleanFeature = {
    id: 'bool-fuse-base',
    name: '布林1-杯體底座聯集',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: sShell.tipId,
    toolBodyFeatureIds: ['pocket-base-inner'],
    simplifyResult: true,
  };
  features.push(boolFuseBase);

  // 把手腹板 + 翼緣 + 頂部 Ø36 凸耳
  const cWeb = buildConstrainedSkHandleWeb(solver);
  checks.push(cWeb);
  features.push(cWeb.sketch);

  const padHandleWeb: PadFeature = {
    id: 'pad-handle-web',
    name: '伸長3-把手中心腹板3mm',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-handle-web',
    depth: 3,
    isSymmetric: true,
    isReversed: false,
    mergeSolids: true,
  };
  features.push(padHandleWeb);

  const cFlange = buildConstrainedSkHandleFlange(solver);
  checks.push(cFlange);
  features.push(cFlange.sketch);

  const padHandleFlange: PadFeature = {
    id: 'pad-handle-flange',
    name: '伸長4-把手翼緣20mm',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-handle-flange',
    depth: 20,
    isSymmetric: true,
    isReversed: false,
    mergeSolids: true,
  };
  features.push(padHandleFlange);

  const dp1465 = makeDatumPlaneOffsetTop('dp-y-1465', '基準面6-把手頂面Y146.5', 146.5);
  features.push(dp1465);
  const plane1465 = makeOffsetTopPlane(146.5);

  const cBoss = buildConstrainedSkHandleBoss(solver, plane1465);
  checks.push(cBoss);
  features.push(cBoss.sketch);

  const padHandleBoss: PadFeature = {
    id: 'pad-handle-boss',
    name: '伸長5-把手頂部Ø36凸耳',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-handle-boss',
    depth: 3,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: true,
  };
  features.push(padHandleBoss);

  const s2End = evalAndAssertOk(oc, engine, registry, features, 'C-S2-end');
  return { features, tipId: s2End.tipId };
}

function buildConstrainedStage3(
  oc: OpenCascadeInstance,
  solver: PlaneGCSSolver,
  engine: DAGEngine,
  registry: ShapeRegistry,
  checks: ConstrainedSketchCheck[]
): { features: FeatureNode[]; tipId: string; doc: DocumentTree } {
  const { features } = buildConstrainedStage2(oc, solver, engine, registry, checks);

  const dpNeg10 = makeDatumPlaneOffsetTop('dp-y-neg10', '基準面7-卡榫底面Y-10', -10);
  features.push(dpNeg10);
  const planeNeg10 = makeOffsetTopPlane(-10);

  const cLugs = buildConstrainedSkLugs(solver, planeNeg10);
  checks.push(cLugs);
  features.push(cLugs.sketch);

  const padLugs: PadFeature = {
    id: 'pad-lugs',
    name: '伸長6-底座內側3卡榫',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-lugs',
    depth: 15,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: true,
  };
  features.push(padLugs);

  const patternLugs: CircularPatternFeature = {
    id: 'pattern-lugs-4',
    name: '環狀陣列3-4向12卡榫',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pad-lugs'],
    axisRef: 'axis-y',
    count: 4,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };
  features.push(patternLugs);
  let cur = evalAndAssertOk(oc, engine, registry, features, 'C-S3.2-lugs');

  // 4 個中間卡榫底部內邊 5×30° 非對稱倒角
  const c45 = 1 / SQRT2;
  const quadDirs: Array<[number, number]> = [
    [c45, c45],
    [-c45, c45],
    [-c45, -c45],
    [c45, -c45],
  ];
  for (let qi = 0; qi < 4; qi++) {
    const [dx, dz] = quadDirs[qi];
    const ex = 38 * dx;
    const ez = 38 * dz;
    const edgeRefs = findMatchingEdges(oc, cur.shape, cur.tipId, (e) => {
      const isLine = e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line);
      return (
        isLine &&
        Math.abs(e.my - -10) < 0.2 &&
        Math.abs(e.len - 5) < 0.3 &&
        Math.hypot(e.mx - ex, e.mz - ez) < 0.6
      );
    });
    expect(edgeRefs.length).toBe(1);

    const refFaceRefs = findMatchingFaces(oc, cur.shape, cur.tipId, (f) => {
      const isPlane = f.surfType === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
      if (!isPlane) return false;
      const dot = f.nx * -dx + f.nz * -dz;
      return (
        dot > 0.98 &&
        Math.abs(f.ny) < 0.05 &&
        Math.hypot(f.cx - ex, f.cz - ez) < 0.6 &&
        f.cy > -10 &&
        f.cy < 5
      );
    });
    expect(refFaceRefs.length).toBe(1);

    const ch: ChamferFeature = {
      id: `chamfer-lug-${qi + 1}`,
      name: `倒角${qi + 1}-中間卡榫5x30deg`,
      type: 'CHAMFER',
      isVisible: true,
      isSuppressed: false,
      distance: 5,
      distance2: 5 / Math.sqrt(3),
      targetEdges: edgeRefs,
      refFaceSubShapeRef: refFaceRefs[0],
    };
    features.push(ch);
    cur = evalAndAssertOk(oc, engine, registry, features, `C-S3.3-chamfer-${qi + 1}`);
  }

  // 底部雙缺口軸套環
  const cSplitRing = buildConstrainedSkSplitRing(solver);
  checks.push(cSplitRing);
  features.push(cSplitRing.sketch);

  const padSplitRing: PadFeature = {
    id: 'pad-split-ring',
    name: '伸長7-底部雙缺口軸套環',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-split-ring',
    depth: 18,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: true,
  };
  features.push(padSplitRing);

  // 底板中心 Ø10 貫穿孔
  const cHole = buildConstrainedSkCenterHole(solver);
  checks.push(cHole);
  features.push(cHole.sketch);

  const pocketCenterHole: PocketFeature = {
    id: 'pocket-center-hole',
    name: '除料3-底板中心Ø10孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-center-hole',
    depth: 15,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: false,
  };
  features.push(pocketCenterHole);
  cur = evalAndAssertOk(oc, engine, registry, features, 'C-S3.5-center-hole');

  // 底座外頂緣 R3 圓角（8 條圓弧邊 -> 8 個圓環面）
  const baseTopRimEdges = findMatchingEdges(oc, cur.shape, cur.tipId, (e) => {
    const isCircle = e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle);
    if (!isCircle) return false;
    const r = Math.hypot(e.mx, e.mz);
    return Math.abs(e.my - 10) < 0.2 && r > 51.5;
  });
  expect(baseTopRimEdges.length).toBe(8);

  const filletBaseTopR3: FilletFeature = {
    id: 'fillet-base-top-r3',
    name: '圓角2-底座頂緣R3',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 3,
    targetEdges: baseTopRimEdges,
    tangentPropagation: false,
  };
  features.push(filletBaseTopR3);
  cur = evalAndAssertOk(oc, engine, registry, features, 'C-S3.6-fillet-r3');

  // 把手交界處 4 條垂直內角邊 R15 圓角
  const handleR15Edges = findMatchingEdges(oc, cur.shape, cur.tipId, (e) => {
    const isLine = e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line);
    if (!isLine) return false;
    const isVertical = Math.abs(e.p1.x - e.p0.x) < 0.05 && Math.abs(e.p1.z - e.p0.z) < 0.05;
    if (!isVertical) return false;
    const nearTopBoss =
      Math.abs(e.len - 3) < 0.2 &&
      Math.abs(e.my - 145) < 0.3 &&
      Math.abs(Math.abs(e.mz) - 10) < 0.2 &&
      e.mx > 80 &&
      e.mx < 88;
    const nearLowerCup =
      Math.abs(e.len - 3) < 0.2 &&
      Math.abs(e.my - 135) < 0.3 &&
      Math.abs(Math.abs(e.mz) - 10) < 0.2 &&
      e.mx > 67 &&
      e.mx < 72;
    return nearTopBoss || nearLowerCup;
  });
  expect(handleR15Edges.length).toBe(4);

  const filletHandleR15: FilletFeature = {
    id: 'fillet-handle-r15',
    name: '圓角3-把手交界R15',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 15,
    targetEdges: handleR15Edges,
    tangentPropagation: false,
  };
  features.push(filletHandleR15);
  cur = evalAndAssertOk(oc, engine, registry, features, 'C-S3.7-fillet-r15');

  // 把手底部 4 條水平側緣 R5 圓角
  const handleR5Edges = findMatchingEdges(oc, cur.shape, cur.tipId, (e) => {
    const isLine = e.curveType === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Line);
    if (!isLine) return false;
    const isAlongX = Math.abs(e.p1.y - e.p0.y) < 0.05 && Math.abs(e.p1.z - e.p0.z) < 0.05;
    return (
      isAlongX &&
      Math.abs(e.my - 43.5) < 0.2 &&
      Math.abs(Math.abs(e.mz) - 10) < 0.2 &&
      e.mx > 90 &&
      e.mx < 115 &&
      e.len >= 2.5 &&
      e.len <= 4.5
    );
  });
  expect(handleR5Edges.length).toBe(4);

  const filletHandleR5: FilletFeature = {
    id: 'fillet-handle-r5',
    name: '圓角4-把手底緣R5',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 5,
    targetEdges: handleR5Edges,
    tangentPropagation: false,
  };
  features.push(filletHandleR5);
  const s3End = evalAndAssertOk(oc, engine, registry, features, 'C-S3-end');

  return { features, tipId: s3End.tipId, doc: s3End.doc };
}

// =============================================================================
// 階段 1B 主測試套件
// =============================================================================

describe('Exam 304-1 (果菜機本體 15200-1060304 1/3) 階段 1B 無頭 PlaneGCS 全約束驗證', () => {
  let oc: OpenCascadeInstance;
  let solver: PlaneGCSSolver;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    solver = new PlaneGCSSolver();
    await solver.init();
  }, 120000);

  afterAll(() => {
    solver?.dispose();
  });

  it('1. 全部 17 張建模草圖於 ±0.30~0.50 mm 微擾後經 PlaneGCS WASM 全數收斂至 DOF=0', () => {
    const checks: ConstrainedSketchCheck[] = [];
    const dp45Plane: SketchPlaneDefinition = {
      id: 'dp-45',
      name: '45deg Flute Plane',
      origin: { x: 0, y: 0, z: 0 },
      xDir: { x: 1 / SQRT2, y: 0, z: 1 / SQRT2 },
      yDir: { x: 0, y: 1, z: 0 },
      normal: { x: -1 / SQRT2, y: 0, z: 1 / SQRT2 },
    };
    const tan5 = Math.tan(5 * DEG);
    const tan30 = Math.tan(30 * DEG);
    const dr1 = 5 * Math.sqrt(2 + tan5 * tan5);
    const dr2 = 5 * Math.sqrt(2 + tan30 * tan30);
    const yKneeIn = 110 + (dr2 - dr1) / (tan30 - tan5);
    const rIn0 = 46 - dr1;

    checks.push(buildConstrainedSkCupRevolve(solver));
    checks.push(buildConstrainedSkSpout(solver));
    checks.push(buildConstrainedSkTopSlope(solver));
    checks.push(buildConstrainedFlutePath(solver, 'sk-flute-path', '草圖4-導流槽路徑', dp45Plane, 46, 110, 150));
    checks.push(buildConstrainedFluteProfile(solver, 'sk-flute-profile', '草圖5-導流槽50x50截面', 46, 50));
    checks.push(buildConstrainedSkCavityRevolve(solver));
    checks.push(buildConstrainedSkCavitySpout(solver));
    checks.push(buildConstrainedFlutePath(solver, 'sk-cavity-flute-path', '草圖5C-內腔導流肋5mm偏置路徑', dp45Plane, rIn0, yKneeIn, 160));
    checks.push(buildConstrainedFluteProfile(solver, 'sk-cavity-flute-profile', '草圖5D-內腔導流肋截面', rIn0, 60));
    checks.push(buildConstrainedBaseLoop(solver, 'sk-base-outer', '草圖6-底座外廓R155_R12', makeOffsetTopPlane(-20), 155, 12, 'bo'));
    checks.push(buildConstrainedBaseLoop(solver, 'sk-base-inner', '草圖7-底座內腔R150_R7', makeOffsetTopPlane(-20), 150, 7, 'bi'));
    checks.push(buildConstrainedSkHandleWeb(solver));
    checks.push(buildConstrainedSkHandleFlange(solver));
    checks.push(buildConstrainedSkHandleBoss(solver, makeOffsetTopPlane(146.5)));
    checks.push(buildConstrainedSkLugs(solver, makeOffsetTopPlane(-10)));
    checks.push(buildConstrainedSkSplitRing(solver));
    checks.push(buildConstrainedSkCenterHole(solver));

    expect(checks.length).toBe(17);
    const summary = checks.map((c) => ({
      id: c.sketch.id,
      ents: c.entityCount,
      cons: c.constraintCount,
      dof: c.solveResult.dof,
      perturbMm: +c.maxPerturbMm.toFixed(3),
    }));
    console.info('[Phase 1B 17 張草圖 PlaneGCS 求解摘要]', summary);
  }, 60000);

  it('2. Stage 1 全約束草圖 -> OCCT 建模對齊 304-1-1.stp', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const checks: ConstrainedSketchCheck[] = [];
    try {
      const features = buildConstrainedStage1(solver, checks);
      const { shape } = evalAndAssertOk(oc, engine, registry, features, 'C-Stage1');
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '304-1-1.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1B Stage 1 對齊 304-1-1.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        P_C_K_TR_REV_B: `${modeled.plane}/${modeled.cyl}/${modeled.cone}/${modeled.torus}/${modeled.rev}/${modeled.bspline} vs ${truth.plane}/${truth.cyl}/${truth.cone}/${truth.torus}/${truth.rev}/${truth.bspline}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus).toBe(truth.torus);
      expect(modeled.rev + modeled.bspline).toBe(truth.rev + truth.bspline);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 180000);

  it('3. Stage 2 全約束草圖 -> OCCT 建模對齊 304-1-2.stp', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const checks: ConstrainedSketchCheck[] = [];
    try {
      const { tipId } = buildConstrainedStage2(oc, solver, engine, registry, checks);
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '304-1-2.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1B Stage 2 對齊 304-1-2.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        P_C_K_TR_REV_B: `${modeled.plane}/${modeled.cyl}/${modeled.cone}/${modeled.torus}/${modeled.rev}/${modeled.bspline} vs ${truth.plane}/${truth.cyl}/${truth.cone}/${truth.torus}/${truth.rev}/${truth.bspline}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus).toBe(truth.torus);
      expect(modeled.rev + modeled.bspline).toBe(truth.rev + truth.bspline);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 240000);

  it('4. Stage 3 完整全約束成品對齊 304-1-3.stp + .wcad 封裝往返（支援 EXPORT_WCAD=1 匯出）', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const checks: ConstrainedSketchCheck[] = [];
    try {
      const { tipId, doc } = buildConstrainedStage3(oc, solver, engine, registry, checks);
      expect(checks.length).toBe(17);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '304-1-3.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1B Stage 3 對齊 304-1-3.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        P_C_K_TR_REV_B: `${modeled.plane}/${modeled.cyl}/${modeled.cone}/${modeled.torus}/${modeled.rev}/${modeled.bspline} vs ${truth.plane}/${truth.cyl}/${truth.cone}/${truth.torus}/${truth.rev}/${truth.bspline}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
        spans: modeled.sortedSpans.map((v) => +v.toFixed(3)),
        truthSpans: truth.sortedSpans.map((v) => +v.toFixed(3)),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus).toBe(truth.torus);
      expect(modeled.rev + modeled.bspline).toBe(truth.rev + truth.bspline);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }

      // 封裝 .wcad 並執行 WCADReader.deserialize 往返健檢
      const tipMesh = tesselateShape(oc, shape, tipId, 0.05, 0.25);
      const wcadBytes = WCADWriter.serialize(doc, [tipMesh], {
        exam: '15200-1060304-1/3',
        stage: 'Phase-1B-Constrained',
      });
      expect(wcadBytes.byteLength).toBeGreaterThan(2048);

      const unpacked = WCADReader.deserialize(wcadBytes);
      expect(unpacked.document.bodies[0].features.length).toBe(doc.bodies[0].features.length);
      const unpackedSketches = unpacked.document.bodies[0].features.filter(
        (f): f is SketchFeature => f.type === 'SKETCH'
      );
      expect(unpackedSketches.length).toBe(17);
      for (const sk of unpackedSketches) {
        expect(Object.keys(sk.entities).length).toBeGreaterThanOrEqual(2);
        expect(Object.keys(sk.constraints).length).toBeGreaterThanOrEqual(3);
        const reSolved = solver.solve(sk.entities, sk.constraints);
        expect(reSolved.status, `.wcad 讀回 ${sk.id} 必須 FULLY_CONSTRAINED`).toBe('FULLY_CONSTRAINED');
        expect(reSolved.dof, `.wcad 讀回 ${sk.id} DOF 必須為 0`).toBe(0);
      }
      expect(unpacked.meshes.length).toBe(1);

      const exportWcadEnv = process.env.EXPORT_WCAD?.trim();
      if (exportWcadEnv && exportWcadEnv !== '0' && exportWcadEnv.toLowerCase() !== 'false') {
        const outPath =
          exportWcadEnv === '1' || exportWcadEnv.toLowerCase() === 'true'
            ? path.resolve(__dirname, '../../../../docs/handoff/exam-304-1-constrained.wcad')
            : path.resolve(process.cwd(), exportWcadEnv);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, wcadBytes);
        console.info(
          `[Phase 1B EXPORT_WCAD] Exported ${wcadBytes.byteLength} bytes -> ${outPath}`
        );
      }
    } finally {
      registry.clear();
    }
  }, 240000);
});
