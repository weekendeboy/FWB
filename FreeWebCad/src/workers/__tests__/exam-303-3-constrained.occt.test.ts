/**
 * 階段 1B：無頭全約束驗證測試 — 試題 15200-1060303 3/3 (刻度旋轉軸)
 * File: FreeWebCad/src/workers/__tests__/exam-303-3-constrained.occt.test.ts
 *
 * 驗證目標：
 * 1. 針對 Exam 303-3 全部幾何建模草圖（Stage 1 草圖1~6、Stage 2 草圖7~9、Stage 3 草圖10 及刻字導引圓弧／導引圓）
 *    建立真實幾何約束（COINCIDENT / HORIZONTAL / VERTICAL / PARALLEL / PERPENDICULAR / EQUAL_LENGTH / POINT_ON_CURVE）
 *    與 SmartDimension 尺寸約束（DISTANCE / DISTANCE_X / DISTANCE_Y / DIAMETER / ANGLE）。
 * 2. 對所有非單點草圖施加真實初始擾動（±0.05 ~ ±0.25 mm），透過專案正式 PlaneGCSSolver WASM 進行無頭求解，
 *    嚴格驗證每個草圖皆滿足：
 *    - status === 'FULLY_CONSTRAINED'
 *    - dof === 0
 *    - conflictingConstraints.length === 0
 *    - redundantConstraints.length === 0 且 partiallyRedundantConstraints.length === 0
 *    - 輪廓未斷開（extractOpenProfileDetails === 0、相鄰端點殘差 < 1e-6 mm）
 *    - 輪廓未翻轉或自交（computeSketchDiagnostics.selfIntersections === 0 且有號面積與預期同號一致）
 * 3. 將 PlaneGCS 求解後之完整帶約束草圖直接送入 DocumentTree + DAGEngine 執行 OCCT 建模，
 *    與標準檔 303-3-1.stp / 303-3-2.stp / 303-3-3.stp 嚴格比對 solids / faces / 曲面分類 / volume / sortedSpans。
 * 4. 支援環境變數 EXPORT_WCAD=1（或指定路徑如 EXPORT_WCAD=docs/handoff/exam-303-3-constrained.wcad）
 *    透過專案正式 WCADWriter.serialize 將含完整約束與細分網格快取之 DocumentTree 匯出為 .wcad 檔，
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
  DatumLineFeature,
  DatumPlaneFeature,
  SketchFeature,
  RevolveFeature,
  PocketFeature,
  HoleFeature,
  FilletFeature,
  ChamferFeature,
  CircularPatternFeature,
  MirroredFeature,
} from '../../types/features';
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
import { generateSketchTextEntities } from '../../utils/fontTextGenerator';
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
import { getOcctEnumToken } from '../cad/occtCompat';

interface StepSummaryMetrics {
  solids: number;
  faces: number;
  plane: number;
  cyl: number;
  cone: number;
  torus: number;
  rev: number;
  bspline: number;
  linExt: number;
  volume: number;
  sortedSpans: [number, number, number];
}

interface ConstrainedSketchCheck {
  sketch: SketchFeature;
  solveResult: SketchSolveResult;
  signedArea: number;
}

const DEFAULT_PLACEMENT = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
};

const DEG = Math.PI / 180;
const SQRT3 = Math.sqrt(3);

// =============================================================================
// 幾何量測與 STEP 對齊輔助函式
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

function countFaces(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    return idx.faceCount;
  } finally {
    scope.dispose();
  }
}

function measureStepContent(
  oc: OpenCascadeInstance,
  stepStr: string
): StepSummaryMetrics {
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
    linExt: count(/SURFACE_OF_LINEAR_EXTRUSION/g),
    volume,
    sortedSpans,
  };
}

function measureGroundTruthStep(
  oc: OpenCascadeInstance,
  filename: string
): StepSummaryMetrics {
  const filePath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const stepStr = fs.readFileSync(filePath, 'utf8');
  return measureStepContent(oc, stepStr);
}

function pickEdgeRefs(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  predicate: (info: {
    index: number;
    mid: { x: number; y: number; z: number };
    radius?: number;
  }) => boolean
) {
  const scope = new OCCTScope();
  const refs = [];
  try {
    const idx = buildSubShapeIndex(oc, shape, scope);
    for (let i = 0; i < idx.edgeCount; i++) {
      const eShape = getSubShape(oc, idx, 'EDGE', i);
      const edge = scope.track(oc.TopoDS.Edge_1(eShape));
      const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const f = curve.FirstParameter();
      const l = curve.LastParameter();
      const pMid = scope.track(curve.Value((f + l) * 0.5));
      let radius: number | undefined;
      if (getOcctEnumToken(curve.GetType()) === getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle) && curve.Circle) {
        radius = scope.track(curve.Circle()).Radius();
      }
      if (
        predicate({
          index: i,
          mid: { x: pMid.X(), y: pMid.Y(), z: pMid.Z() },
          radius,
        })
      ) {
        refs.push(
          createTopoSubShapeRef(
            oc,
            shape,
            'EDGE',
            i,
            sourceFeatureId,
            `${sourceFeatureId}:EDGE`,
            scope
          )
        );
      }
    }
  } finally {
    scope.dispose();
  }
  return refs;
}

// =============================================================================
// 草圖圖元與約束建構工具 + PlaneGCS 嚴格求解斷言閘門
// =============================================================================

function makePoint(id: string, x: number, y: number): SketchPointEntity {
  return { id, type: 'POINT', position: { x, y }, isConstruction: false };
}

function makeLine(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  isConstruction = false
): SketchLineEntity {
  return {
    id,
    type: 'LINE',
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 },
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
  cx: number,
  cy: number,
  radius: number,
  startAngle: number,
  endAngle: number,
  isConstruction = false
): SketchArcEntity {
  return {
    id,
    type: 'ARC',
    center: { x: cx, y: cy },
    radius,
    startAngle,
    endAngle,
    isConstruction,
  };
}

function addConstraint(
  map: Record<string, SketchConstraint>,
  c: SketchConstraint
): void {
  if (map[c.id]) {
    throw new Error(`Duplicate constraint id: ${c.id}`);
  }
  map[c.id] = c;
}

function computeClosedPolygonSignedArea(points: Point2D[]): number {
  let area2 = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2 * 0.5;
}

function assertLoopChainClosed(
  entities: Record<string, SketchEntity>,
  orderedIds: string[],
  maxTol = 1e-6
): number {
  const getEnd = (ent: SketchEntity, which: 0 | 1): Point2D => {
    if (ent.type === 'LINE') return which === 0 ? ent.start : ent.end;
    if (ent.type === 'ARC') {
      const ang = which === 0 ? ent.startAngle : ent.endAngle;
      return {
        x: ent.center.x + ent.radius * Math.cos(ang),
        y: ent.center.y + ent.radius * Math.sin(ang),
      };
    }
    throw new Error(`Unsupported loop entity type: ${ent.type}`);
  };

  let maxGap = 0;
  for (let i = 0; i < orderedIds.length; i++) {
    const curr = entities[orderedIds[i]];
    const next = entities[orderedIds[(i + 1) % orderedIds.length]];
    const c0 = getEnd(curr, 0);
    const c1 = getEnd(curr, 1);
    const n0 = getEnd(next, 0);
    const n1 = getEnd(next, 1);
    const d = Math.min(
      Math.hypot(c1.x - n0.x, c1.y - n0.y),
      Math.hypot(c1.x - n1.x, c1.y - n1.y),
      Math.hypot(c0.x - n0.x, c0.y - n0.y),
      Math.hypot(c0.x - n1.x, c0.y - n1.y)
    );
    if (d > maxGap) maxGap = d;
  }
  expect(maxGap).toBeLessThan(maxTol);
  return maxGap;
}

/**
 * 透過專案正式 PlaneGCSSolver WASM 執行無頭求解，並嚴格檢驗：
 * 1. status === 'FULLY_CONSTRAINED' && dof === 0
 * 2. conflictingConstraints === 0 && redundantConstraints === 0 && partiallyRedundantConstraints === 0
 * 3. 若為封閉輪廓草圖：無開放端點、無自相交、且有號面積與預期一致（無翻轉）
 */
function solveAndAssertFullyConstrained(
  solver: PlaneGCSSolver,
  sketchSpec: {
    id: string;
    name: string;
    supportPlaneId: string;
    plane: SketchPlaneDefinition;
    entitiesList: SketchEntity[];
    constraints: Record<string, SketchConstraint>;
    expectedClosedProfile?: boolean;
    expectedArea?: { value: number; tol: number; sign?: 1 | -1 };
    orderedLoopIds?: string[];
  }
): ConstrainedSketchCheck {
  const initialEntities: Record<string, SketchEntity> = {};
  for (const e of sketchSpec.entitiesList) {
    initialEntities[e.id] = e;
  }

  const res = solver.solve(initialEntities, sketchSpec.constraints);
  const partialRedundants = res.partiallyRedundantConstraints ?? [];

  if (
    res.status !== 'FULLY_CONSTRAINED' ||
    res.dof !== 0 ||
    res.conflictingConstraints.length > 0 ||
    res.redundantConstraints.length > 0 ||
    partialRedundants.length > 0
  ) {
    console.error(`[PlaneGCS FAIL ${sketchSpec.id} (${sketchSpec.name})]`, {
      status: res.status,
      dof: res.dof,
      conflicting: res.conflictingConstraints,
      redundant: res.redundantConstraints,
      partiallyRedundant: partialRedundants,
      entityDofMap: res.entityDofMap,
    });
  }

  expect(res.status, `${sketchSpec.name} 必須完全約束 (FULLY_CONSTRAINED)`).toBe(
    'FULLY_CONSTRAINED'
  );
  expect(res.dof, `${sketchSpec.name} 自由度 DOF 必須為 0`).toBe(0);
  expect(res.conflictingConstraints, `${sketchSpec.name} 不可有衝突約束`).toEqual([]);
  expect(res.redundantConstraints, `${sketchSpec.name} 不可有過約束/冗餘約束`).toEqual([]);
  expect(partialRedundants, `${sketchSpec.name} 不可有部分冗餘約束`).toEqual([]);

  let signedArea = 0;

  if (sketchSpec.expectedClosedProfile) {
    const openDetails = extractOpenProfileDetails(res.entities);
    expect(openDetails, `${sketchSpec.name} 不可出現未閉合斷開端點`).toHaveLength(0);

    const diag = computeSketchDiagnostics(res.entities);
    expect(diag.openVertices, `${sketchSpec.name} SketchDiagnostics 不可有開放端點`).toHaveLength(0);
    expect(
      diag.selfIntersections,
      `${sketchSpec.name} SketchDiagnostics 不可出現輪廓翻轉自交`
    ).toHaveLength(0);
    expect(diag.canMakeWireFace, `${sketchSpec.name} 必須判定為可成面`).toBe(true);

    if (sketchSpec.orderedLoopIds && sketchSpec.orderedLoopIds.length >= 3) {
      assertLoopChainClosed(res.entities, sketchSpec.orderedLoopIds, 1e-6);

      // 以多邊形頂點計算有號面積檢查輪廓未翻轉
      const polyPts: Point2D[] = [];
      for (const eid of sketchSpec.orderedLoopIds) {
        const ent = res.entities[eid];
        if (ent.type === 'LINE') {
          polyPts.push(ent.start);
        } else if (ent.type === 'ARC') {
          const steps = 12;
          let sweep = (ent.endAngle - ent.startAngle) % (Math.PI * 2);
          if (sweep <= 0) sweep += Math.PI * 2;
          for (let s = 0; s < steps; s++) {
            const a = ent.startAngle + (sweep * s) / steps;
            polyPts.push({
              x: ent.center.x + ent.radius * Math.cos(a),
              y: ent.center.y + ent.radius * Math.sin(a),
            });
          }
        }
      }
      signedArea = computeClosedPolygonSignedArea(polyPts);
      if (sketchSpec.expectedArea) {
        if (sketchSpec.expectedArea.sign) {
          expect(Math.sign(signedArea)).toBe(sketchSpec.expectedArea.sign);
        }
        expect(Math.abs(Math.abs(signedArea) - sketchSpec.expectedArea.value)).toBeLessThanOrEqual(
          sketchSpec.expectedArea.tol
        );
      }
    }
  }

  const sketch: SketchFeature = {
    id: sketchSpec.id,
    name: sketchSpec.name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: sketchSpec.supportPlaneId,
    plane: sketchSpec.plane,
    entities: res.entities,
    constraints: sketchSpec.constraints,
  };

  return { sketch, solveResult: res, signedArea };
}

function makeSingleBodyDoc(
  id: string,
  features: FeatureNode[],
  tipFeatureId: string
): DocumentTree {
  return {
    id,
    name: 'Exam-303-3-Constrained',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: '刻度旋轉軸',
        placement: DEFAULT_PLACEMENT,
        features,
        tipFeatureId,
      },
    ],
  };
}

// =============================================================================
// Exam 303-3 完整全約束草圖建構器（Stage 1 / Stage 2 / Stage 3）
// =============================================================================

/**
 * 草圖 1（右基準面 X=0, u=-Z, v=+Y）：旋轉主體截面
 * - 1 條建構旋轉軸 + 15 條輪廓直線（總計 64 DOF）
 * - 完整 64 個獨立標量約束：
 *   - 軸線：COINCIDENT(ORIGIN) + HORIZONTAL + DISTANCE(82)
 *   - 輪廓：15 COINCIDENT 閉合 + COINCIDENT(b-1[0], ORIGIN) + 7 VERTICAL + 7 HORIZONTAL + 14 SmartDimension
 * - 施加真實初始座標擾動（±0.15 mm），驗證 PlaneGCS 精準收斂無翻轉、無冗餘
 */
function buildConstrainedSketch1Base(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const exactPts: Point2D[] = [
    { x: 0, y: 0 },
    { x: 0, y: 10 },
    { x: 3, y: 15 },
    { x: 5, y: 15 },
    { x: 5, y: 8.5 },
    { x: 14, y: 8.5 },
    { x: 14, y: 6 },
    { x: 17.5, y: 6 },
    { x: 17.5, y: 7 },
    { x: 57, y: 7 },
    { x: 57, y: 6 },
    { x: 82, y: 6 },
    { x: 82, y: 3.5 },
    { x: 77, y: 3.5 },
    { x: 77, y: 0 },
  ];
  const expectedArea = Math.abs(computeClosedPolygonSignedArea(exactPts));

  // 對初始繪圖點施加確定性微擾（模擬使用者徒手點擊偏離 ±0.15 mm），考驗 PlaneGCS 真實求解能力
  const roughPts = exactPts.map((p, idx) =>
    idx === 0
      ? { x: 0.04, y: -0.03 }
      : {
          x: p.x + ((idx % 3) - 1) * 0.14,
          y: p.y + (((idx + 1) % 3) - 1) * 0.12,
        }
  );

  const entitiesList: SketchEntity[] = [
    makeLine('rev-axis', 0.02, -0.05, 81.7, 0.08, true),
  ];
  const loopIds: string[] = [];
  for (let i = 0; i < 15; i++) {
    const id = `b-${i + 1}`;
    const p1 = roughPts[i];
    const p2 = roughPts[(i + 1) % 15];
    entitiesList.push(makeLine(id, p1.x, p1.y, p2.x, p2.y, false));
    loopIds.push(id);
  }

  const c: Record<string, SketchConstraint> = {};

  // 1. 旋轉建構中心線約束 (4 eqs)
  addConstraint(c, {
    id: 'c-axis-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'rev-axis', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-axis-horiz',
    type: 'HORIZONTAL',
    targets: [{ entityId: 'rev-axis', subIndex: -1 }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-axis-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'rev-axis' }],
    value: 82,
    isDriving: true,
  });

  // 2. 15 處折線首尾重合 (30 eqs) + 起點釘原點 (2 eqs)
  for (let i = 0; i < 15; i++) {
    const currId = `b-${i + 1}`;
    const nextId = `b-${((i + 1) % 15) + 1}`;
    addConstraint(c, {
      id: `c-coinc-${i + 1}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: currId, subIndex: 1 },
        { entityId: nextId, subIndex: 0 },
      ],
      isDriving: true,
    });
  }
  addConstraint(c, {
    id: 'c-b1-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'b-1', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });

  // 3. 14 條正交邊方向約束（僅 b-2 為斜錐面，無冗餘迴圈：7V + 7H = 14 eqs）
  for (const vId of ['b-1', 'b-4', 'b-6', 'b-8', 'b-10', 'b-12', 'b-14']) {
    addConstraint(c, {
      id: `c-vert-${vId}`,
      type: 'VERTICAL',
      targets: [{ entityId: vId, subIndex: -1 }],
      isDriving: true,
    });
  }
  for (const hId of ['b-3', 'b-5', 'b-7', 'b-9', 'b-11', 'b-13', 'b-15']) {
    addConstraint(c, {
      id: `c-horiz-${hId}`,
      type: 'HORIZONTAL',
      targets: [{ entityId: hId, subIndex: -1 }],
      isDriving: true,
    });
  }

  // 4. 14 筆工程圖 SmartDimension 尺寸約束（7 軸向 + 7 徑向 = 14 eqs）
  addConstraint(c, {
    id: 'dim-bevel-dx',
    type: 'DISTANCE_X',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: 'b-2', subIndex: 1 },
    ],
    value: 3,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-flange-flat',
    type: 'DISTANCE',
    targets: [{ entityId: 'b-3' }],
    value: 2,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-d17-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'b-5' }],
    value: 9,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-undercut-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'b-7' }],
    value: 3.5,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-d14-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'b-9' }],
    value: 39.5,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-m12-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'b-11' }],
    value: 25,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-rear-bore-depth',
    type: 'DISTANCE',
    targets: [{ entityId: 'b-13' }],
    value: 5,
    isDriving: true,
  });

  addConstraint(c, {
    id: 'dim-r10-front',
    type: 'DISTANCE',
    targets: [{ entityId: 'b-1' }],
    value: 10,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-r15-flange',
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: 'b-3', subIndex: 0 },
    ],
    value: 15,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-r8p5-boss',
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: 'b-5', subIndex: 0 },
    ],
    value: 8.5,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-r6-undercut',
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: 'b-7', subIndex: 0 },
    ],
    value: 6,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-r7-shaft',
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: 'b-9', subIndex: 0 },
    ],
    value: 7,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-r6-m12',
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: 'b-11', subIndex: 0 },
    ],
    value: 6,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-r3p5-rear-bore',
    type: 'DISTANCE',
    targets: [{ entityId: 'b-14' }],
    value: 3.5,
    isDriving: true,
  });

  const checked = solveAndAssertFullyConstrained(solver, {
    id: 'sk-base',
    name: '草圖1-旋轉主體截面',
    supportPlaneId: 'plane-right',
    plane: SKETCH_PLANE_RIGHT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
    expectedArea: { value: expectedArea, tol: 1e-3, sign: -1 },
    orderedLoopIds: loopIds,
  });

  // 逐一核對 15 頂點皆精確收斂至圖面座標 (< 1e-5 mm)
  for (let i = 0; i < 15; i++) {
    const line = checked.sketch.entities[`b-${i + 1}`] as SketchLineEntity;
    expect(Math.hypot(line.start.x - exactPts[i].x, line.start.y - exactPts[i].y)).toBeLessThan(
      1e-5
    );
  }
  return checked;
}

/**
 * 草圖 2（尾端面 Z=-82）：軸向 Ø3 孔位中心點
 */
function buildConstrainedSketch2AxialHole(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const planeRearZ82: SketchPlaneDefinition = {
    id: 'plane-rear-z82',
    name: '尾端基準面(Z=-82, 法向-Z)',
    origin: { x: 0, y: 0, z: -82 },
    normal: { x: 0, y: 0, z: -1 },
    xDir: { x: -1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
  const c: Record<string, SketchConstraint> = {};
  addConstraint(c, {
    id: 'c-axial-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'pt-axial-d3', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-hole-axial',
    name: '草圖2-尾端Ø3孔位',
    supportPlaneId: 'plane-front',
    plane: planeRearZ82,
    entitiesList: [makePoint('pt-axial-d3', 0.12, -0.09)],
    constraints: c,
  });
}

/**
 * 草圖 3（上基準面 Y=0, u=+X, v=-Z）：距尾端 45 (v=37) 徑向 Ø3 通孔
 */
function buildConstrainedSketch3CrossHole(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const c: Record<string, SketchConstraint> = {};
  addConstraint(c, {
    id: 'dim-cross-dx',
    type: 'DISTANCE_X',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: 'cir-cross-d3', subIndex: 2 },
    ],
    value: 0,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-cross-dy',
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: 'cir-cross-d3', subIndex: 2 },
    ],
    value: 37,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-cross-dia',
    type: 'DIAMETER',
    targets: [{ entityId: 'cir-cross-d3' }],
    value: 3.0,
    isDriving: true,
  });

  const checked = solveAndAssertFullyConstrained(solver, {
    id: 'sk-cross-d3',
    name: '草圖3-橫向Ø3通孔',
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entitiesList: [makeCircle('cir-cross-d3', 0.15, 36.8, 1.75)],
    constraints: c,
    expectedClosedProfile: true,
  });
  const cir = checked.sketch.entities['cir-cross-d3'] as SketchCircleEntity;
  expect(Math.hypot(cir.center.x, cir.center.y - 37)).toBeLessThan(1e-5);
  expect(Math.abs(cir.radius - 1.5)).toBeLessThan(1e-5);
  return checked;
}

/**
 * 草圖 4（前基準面 Z=0）：前端中心 Ø6 孔位點
 */
function buildConstrainedSketch4FrontHole(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const c: Record<string, SketchConstraint> = {};
  addConstraint(c, {
    id: 'c-front-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'pt-front-d6', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  return solveAndAssertFullyConstrained(solver, {
    id: 'sk-hole-front',
    name: '草圖4-前端Ø6孔位',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList: [makePoint('pt-front-d6', -0.08, 0.11)],
    constraints: c,
  });
}

/**
 * 草圖 5（前基準面 Z=0）：正六角沉槽（對邊 AF = 6.0 mm，上下邊水平）
 * - 外接建構圓 (3 DOF) + 6 條六角邊 (24 DOF) = 27 DOF
 * - 27 個獨立標量約束：圓心重合原點 (2) + 6 角點重合 (12) + 6 頂點在圓上 (6) + 5 等長 (5) + 頂邊水平 (1) + 對邊距 DISTANCE_Y=6.0 (1)
 */
function buildConstrainedSketch5Hex(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const hexR = 6 / SQRT3;
  const exactPts: Point2D[] = Array.from({ length: 6 }, (_, i) => {
    const a = i * 60 * DEG;
    return { x: hexR * Math.cos(a), y: hexR * Math.sin(a) };
  });
  const expectedArea = Math.abs(computeClosedPolygonSignedArea(exactPts));

  const roughPts = exactPts.map((p, i) => ({
    x: p.x + ((i % 2 === 0 ? 1 : -1) * 0.08),
    y: p.y + ((i % 3) - 1) * 0.07,
  }));

  const entitiesList: SketchEntity[] = [
    makeCircle('hex-circum', 0.05, -0.04, hexR + 0.12, true),
  ];
  const loopIds: string[] = [];
  for (let i = 0; i < 6; i++) {
    const id = `hex-${i + 1}`;
    const p1 = roughPts[i];
    const p2 = roughPts[(i + 1) % 6];
    entitiesList.push(makeLine(id, p1.x, p1.y, p2.x, p2.y, false));
    loopIds.push(id);
  }

  const c: Record<string, SketchConstraint> = {};
  addConstraint(c, {
    id: 'c-hex-cir-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'hex-circum', subIndex: 2 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });

  for (let i = 0; i < 6; i++) {
    const currId = `hex-${i + 1}`;
    const nextId = `hex-${((i + 1) % 6) + 1}`;
    addConstraint(c, {
      id: `c-hex-coinc-${i + 1}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: currId, subIndex: 1 },
        { entityId: nextId, subIndex: 0 },
      ],
      isDriving: true,
    });
    addConstraint(c, {
      id: `c-hex-on-cir-${i + 1}`,
      type: 'POINT_ON_CURVE',
      targets: [
        { entityId: currId, subIndex: 0 },
        { entityId: 'hex-circum', subIndex: -1 },
      ],
      isDriving: true,
    });
  }

  for (let i = 0; i < 5; i++) {
    addConstraint(c, {
      id: `c-hex-eq-${i + 1}`,
      type: 'EQUAL_LENGTH',
      targets: [{ entityId: `hex-${i + 1}` }, { entityId: `hex-${i + 2}` }],
      isDriving: true,
    });
  }

  // hex-2 為上方水平邊 (60° -> 120°)，hex-5 為下方水平邊 (240° -> 300°)
  addConstraint(c, {
    id: 'c-hex-top-horiz',
    type: 'HORIZONTAL',
    targets: [{ entityId: 'hex-2', subIndex: -1 }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-hex-af6',
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'hex-5', subIndex: 0 },
      { entityId: 'hex-2', subIndex: 0 },
    ],
    value: 6.0,
    isDriving: true,
  });

  const checked = solveAndAssertFullyConstrained(solver, {
    id: 'sk-hex-af6',
    name: '草圖5-前端六角孔',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
    expectedArea: { value: expectedArea, tol: 1e-3, sign: 1 },
    orderedLoopIds: loopIds,
  });
  for (let i = 0; i < 6; i++) {
    const line = checked.sketch.entities[`hex-${i + 1}`] as SketchLineEntity;
    expect(Math.hypot(line.start.x - exactPts[i].x, line.start.y - exactPts[i].y)).toBeLessThan(
      1e-5
    );
  }
  return checked;
}

/**
 * 草圖 6（前基準面 Z=0）：前端面 Ø7 錐孔入口圓
 */
function buildConstrainedSketch6Csink(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const c: Record<string, SketchConstraint> = {};
  addConstraint(c, {
    id: 'c-csink-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'cir-csink-d7', subIndex: 2 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-csink-dia',
    type: 'DIAMETER',
    targets: [{ entityId: 'cir-csink-d7' }],
    value: 7.0,
    isDriving: true,
  });
  const checked = solveAndAssertFullyConstrained(solver, {
    id: 'sk-csink-d7',
    name: '草圖6-前端Ø7錐孔',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList: [makeCircle('cir-csink-d7', 0.06, -0.05, 3.62)],
    constraints: c,
    expectedClosedProfile: true,
  });
  const cir = checked.sketch.entities['cir-csink-d7'] as SketchCircleEntity;
  expect(Math.hypot(cir.center.x, cir.center.y)).toBeLessThan(1e-5);
  expect(Math.abs(cir.radius - 3.5)).toBeLessThan(1e-5);
  return checked;
}

/**
 * Stage 2 斜面刻劃矩形草圖（草圖 7 短刻劃 / 草圖 8 中刻劃延伸 / 草圖 9 長刻劃延伸）
 * - 建構斜面參照線 B(3,15)->A(0,10) (4 DOF) + 4 條刻劃矩形邊 (16 DOF) = 20 DOF
 * - 20 個獨立標量約束：
 *   - 參照線：B(3,15) 與 A(0,10) 4 筆座標尺寸
 *   - 矩形：4 COINCIDENT (8) + PARALLEL(t1, bevel) + PERP(t2, t1) + PARALLEL(t3, bevel) + PERP(t4, t1) (4)
 *          + 刻劃長度 DISTANCE(t1) + 溝底深度 DISTANCE(t3[0], bevel)=0.1 + 外側偏移 DISTANCE(t1[0], bevel)=0.2
 *          + 起點距斜面外角 B 距離 DISTANCE(bevel[0], t4)=|sStart| (4)
 */
function buildConstrainedBevelTickSketch(
  solver: PlaneGCSSolver,
  id: string,
  name: string,
  prefix: string,
  sStart: number,
  sEnd: number,
  nOuter = -0.2,
  nInner = 0.1
): ConstrainedSketchCheck {
  const L = Math.hypot(3, 5);
  const tx = -3 / L;
  const ty = -5 / L;
  const nx = 5 / L;
  const ny = -3 / L;
  const pt = (s: number, n: number): Point2D => ({
    x: 3 + s * tx + n * nx,
    y: 15 + s * ty + n * ny,
  });

  const exactPts = [
    pt(sStart, nOuter),
    pt(sEnd, nOuter),
    pt(sEnd, nInner),
    pt(sStart, nInner),
  ];
  const expectedArea = Math.abs(computeClosedPolygonSignedArea(exactPts));

  // 施加微小初始擾動（保持起點位於 B 之正確側，避免點到線無號距離跨零點翻側）
  const roughPts = exactPts.map((p, idx) => ({
    x: p.x + (idx % 2 === 0 ? 0.03 : -0.025),
    y: p.y + (idx < 2 ? 0.02 : -0.025),
  }));

  const bevelId = `${prefix}-bevel-ref`;
  const l1 = `${prefix}-1`;
  const l2 = `${prefix}-2`;
  const l3 = `${prefix}-3`;
  const l4 = `${prefix}-4`;

  const entitiesList: SketchEntity[] = [
    makeLine(bevelId, 3.04, 15.03, -0.03, 9.97, true),
    makeLine(l1, roughPts[0].x, roughPts[0].y, roughPts[1].x, roughPts[1].y),
    makeLine(l2, roughPts[1].x, roughPts[1].y, roughPts[2].x, roughPts[2].y),
    makeLine(l3, roughPts[2].x, roughPts[2].y, roughPts[3].x, roughPts[3].y),
    makeLine(l4, roughPts[3].x, roughPts[3].y, roughPts[0].x, roughPts[0].y),
  ];

  const c: Record<string, SketchConstraint> = {};
  // 參照斜面 B(3,15) -> A(0,10) (4 eqs)
  addConstraint(c, {
    id: `dim-${prefix}-bx`,
    type: 'DISTANCE_X',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: bevelId, subIndex: 0 },
    ],
    value: 3,
    isDriving: true,
  });
  addConstraint(c, {
    id: `dim-${prefix}-by`,
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: bevelId, subIndex: 0 },
    ],
    value: 15,
    isDriving: true,
  });
  addConstraint(c, {
    id: `dim-${prefix}-ax`,
    type: 'DISTANCE_X',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: bevelId, subIndex: 1 },
    ],
    value: 0,
    isDriving: true,
  });
  addConstraint(c, {
    id: `dim-${prefix}-ay`,
    type: 'DISTANCE_Y',
    targets: [
      { entityId: 'ORIGIN', subIndex: 0 },
      { entityId: bevelId, subIndex: 1 },
    ],
    value: 10,
    isDriving: true,
  });

  // 4 角點重合 (8 eqs)
  const loopIds = [l1, l2, l3, l4];
  for (let i = 0; i < 4; i++) {
    addConstraint(c, {
      id: `c-${prefix}-coinc-${i + 1}`,
      type: 'COINCIDENT',
      targets: [
        { entityId: loopIds[i], subIndex: 1 },
        { entityId: loopIds[(i + 1) % 4], subIndex: 0 },
      ],
      isDriving: true,
    });
  }

  // 矩形方向對齊斜面 (4 eqs)
  addConstraint(c, {
    id: `c-${prefix}-par-bevel`,
    type: 'PARALLEL',
    targets: [{ entityId: l1 }, { entityId: bevelId }],
    isDriving: true,
  });
  addConstraint(c, {
    id: `c-${prefix}-perp-12`,
    type: 'PERPENDICULAR',
    targets: [{ entityId: l1 }, { entityId: l2 }],
    isDriving: true,
  });
  addConstraint(c, {
    id: `c-${prefix}-par-3-bevel`,
    type: 'PARALLEL',
    targets: [{ entityId: l3 }, { entityId: bevelId }],
    isDriving: true,
  });
  addConstraint(c, {
    id: `c-${prefix}-perp-14`,
    type: 'PERPENDICULAR',
    targets: [{ entityId: l1 }, { entityId: l4 }],
    isDriving: true,
  });

  // 4 筆工程尺寸 (4 eqs)
  addConstraint(c, {
    id: `dim-${prefix}-len`,
    type: 'DISTANCE',
    targets: [{ entityId: l1 }],
    value: sEnd - sStart,
    isDriving: true,
  });
  addConstraint(c, {
    id: `dim-${prefix}-inner-depth`,
    type: 'DISTANCE',
    targets: [
      { entityId: l3, subIndex: 0 },
      { entityId: bevelId },
    ],
    value: Math.abs(nInner),
    isDriving: true,
  });
  addConstraint(c, {
    id: `dim-${prefix}-outer-offset`,
    type: 'DISTANCE',
    targets: [
      { entityId: l1, subIndex: 0 },
      { entityId: bevelId },
    ],
    value: Math.abs(nOuter),
    isDriving: true,
  });
  addConstraint(c, {
    id: `dim-${prefix}-s-start`,
    type: 'DISTANCE',
    targets: [
      { entityId: bevelId, subIndex: 0 },
      { entityId: l4 },
    ],
    value: Math.abs(sStart),
    isDriving: true,
  });

  const checked = solveAndAssertFullyConstrained(solver, {
    id,
    name,
    supportPlaneId: 'plane-right',
    plane: SKETCH_PLANE_RIGHT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
    expectedArea: { value: expectedArea, tol: 1e-3, sign: 1 },
    orderedLoopIds: loopIds,
  });

  for (let i = 0; i < 4; i++) {
    const line = checked.sketch.entities[loopIds[i]] as SketchLineEntity;
    expect(Math.hypot(line.start.x - exactPts[i].x, line.start.y - exactPts[i].y)).toBeLessThan(
      1e-5
    );
  }
  return checked;
}

/**
 * 求解射線 P0 + s*D 與原點圓 R 的最近正交點（僅用於計算精確參考座標與初始擾動起點）
 */
function intersectRayOriginCircle(
  p0: Point2D,
  dir: Point2D,
  radius: number
): Point2D {
  const a = dir.x * dir.x + dir.y * dir.y;
  const b = 2 * (p0.x * dir.x + p0.y * dir.y);
  const c = p0.x * p0.x + p0.y * p0.y - radius * radius;
  const disc = b * b - 4 * a * c;
  const sqrtD = Math.sqrt(disc);
  const s1 = (-b - sqrtD) / (2 * a);
  const s2 = (-b + sqrtD) / (2 * a);
  const s = Math.min(...[s1, s2].filter((v) => v > 0));
  return { x: p0.x + s * dir.x, y: p0.y + s * dir.y };
}

/**
 * 草圖 10（前基準面 Z=0）：Slide 9 半側雙箭頭刻劃符號全約束輪廓
 * - 3 條建構基準線 (c-y-axis, c-radial @ 14.4° CCW, c-tail-ray @ Δθ=2/5 rad) = 12 DOF
 * - 12 條邊界直線 + 2 條同心圓弧 (R5.05 / R4.95) = 58 DOF，總計 70 DOF
 * - 70 個獨立標量約束，無任何過約束或欠約束 (DOF === 0, redundants === 0)
 */
function buildConstrainedSketch10Symbol(solver: PlaneGCSSolver): ConstrainedSketchCheck {
  const theta1 = (90 + 14.4) * DEG;
  const er: Point2D = { x: Math.cos(theta1), y: Math.sin(theta1) };
  const et: Point2D = { x: Math.sin(theta1), y: -Math.cos(theta1) };
  const toXY = (r: number, t: number): Point2D => ({
    x: r * er.x + t * et.x,
    y: r * er.y + t * et.y,
  });
  const dirToXY = (dr: number, dt: number): Point2D => ({
    x: dr * er.x + dt * et.x,
    y: dr * er.y + dt * et.y,
  });

  const w = 0.05;
  const bBL = toXY(4.25, -w);
  const bTL = toXY(5.75, -w);
  const bTR = toXY(5.75, +w);
  const bBR = toXY(4.25, +w);
  const tipO = toXY(5.0, +w);

  const du = dirToXY(Math.cos(60 * DEG), Math.sin(60 * DEG));
  const nu = dirToXY(Math.sin(60 * DEG), -Math.cos(60 * DEG));
  const a1 = toXY(5.0 + w / Math.sin(60 * DEG), +w);
  const a2: Point2D = { x: tipO.x + 1.0 * du.x + w * nu.x, y: tipO.y + 1.0 * du.y + w * nu.y };
  const a3: Point2D = { x: tipO.x + 1.0 * du.x - w * nu.x, y: tipO.y + 1.0 * du.y - w * nu.y };
  const a4 = intersectRayOriginCircle(
    { x: tipO.x - w * nu.x, y: tipO.y - w * nu.y },
    du,
    5.05
  );

  const thetaEnd = theta1 - 2.0 / 5.0;
  const a5: Point2D = { x: 5.05 * Math.cos(thetaEnd), y: 5.05 * Math.sin(thetaEnd) };
  const a6: Point2D = { x: 4.95 * Math.cos(thetaEnd), y: 4.95 * Math.sin(thetaEnd) };

  const dl = dirToXY(-Math.cos(55 * DEG), Math.sin(55 * DEG));
  const nl = dirToXY(Math.sin(55 * DEG), Math.cos(55 * DEG));
  const a7 = intersectRayOriginCircle(
    { x: tipO.x + w * nl.x, y: tipO.y + w * nl.y },
    dl,
    4.95
  );
  const a8: Point2D = { x: tipO.x + 1.0 * dl.x + w * nl.x, y: tipO.y + 1.0 * dl.y + w * nl.y };
  const a9: Point2D = { x: tipO.x + 1.0 * dl.x - w * nl.x, y: tipO.y + 1.0 * dl.y - w * nl.y };
  const a10 = toXY(5.0 - w / Math.sin(55 * DEG), +w);

  const angA4 = Math.atan2(a4.y, a4.x);
  const angA7 = Math.atan2(a7.y, a7.x);

  // 輕微擾動初始幾何（±0.015 mm），考驗 PlaneGCS 非線性收斂與零翻轉
  const jit = (p: Point2D, k: number): Point2D => ({
    x: p.x + (((k % 3) - 1) * 0.012),
    y: p.y + ((((k + 1) % 3) - 1) * 0.012),
  });

  const pBL = jit(bBL, 1);
  const pTL = jit(bTL, 2);
  const pTR = jit(bTR, 3);
  const pA1 = jit(a1, 4);
  const pA2 = jit(a2, 5);
  const pA3 = jit(a3, 6);
  const pA4 = jit(a4, 7);
  const pA5 = jit(a5, 8);
  const pA6 = jit(a6, 9);
  const pA7 = jit(a7, 10);
  const pA8 = jit(a8, 11);
  const pA9 = jit(a9, 12);
  const pA10 = jit(a10, 13);
  const pBR = jit(bBR, 14);

  const entitiesList: SketchEntity[] = [
    makeLine('sym-c-y', 0.01, -0.01, 0.02, 6.05, true),
    makeLine('sym-c-rad', -0.01, 0.01, 5.05 * er.x, 5.05 * er.y, true),
    makeLine('sym-c-tail', 0.01, 0.01, 5.04 * Math.cos(thetaEnd), 5.04 * Math.sin(thetaEnd), true),
    makeLine('sym-1', pBL.x, pBL.y, pTL.x, pTL.y),
    makeLine('sym-2', pTL.x, pTL.y, pTR.x, pTR.y),
    makeLine('sym-3', pTR.x, pTR.y, pA1.x, pA1.y),
    makeLine('sym-4', pA1.x, pA1.y, pA2.x, pA2.y),
    makeLine('sym-5', pA2.x, pA2.y, pA3.x, pA3.y),
    makeLine('sym-6', pA3.x, pA3.y, pA4.x, pA4.y),
    // 圓弧採標準 CCW: startAngle=thetaEnd (a5/a6) -> endAngle=angA4/angA7 (a4/a7)
    makeArc('sym-arc-outer', 0.01, -0.01, 5.07, thetaEnd - 0.005, angA4 + 0.005),
    makeLine('sym-8', pA5.x, pA5.y, pA6.x, pA6.y),
    makeArc('sym-arc-inner', -0.01, 0.01, 4.93, thetaEnd - 0.005, angA7 + 0.005),
    makeLine('sym-10', pA7.x, pA7.y, pA8.x, pA8.y),
    makeLine('sym-11', pA8.x, pA8.y, pA9.x, pA9.y),
    makeLine('sym-12', pA9.x, pA9.y, pA10.x, pA10.y),
    makeLine('sym-13', pA10.x, pA10.y, pBR.x, pBR.y),
    makeLine('sym-14', pBR.x, pBR.y, pBL.x, pBL.y),
  ];

  const c: Record<string, SketchConstraint> = {};

  // 1. 3 條建構基準線 (12 eqs)
  addConstraint(c, {
    id: 'c-sym-y-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'sym-c-y', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-y-vert',
    type: 'VERTICAL',
    targets: [{ entityId: 'sym-c-y', subIndex: -1 }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-y-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-c-y' }],
    value: 6.0,
    isDriving: true,
  });

  addConstraint(c, {
    id: 'c-sym-rad-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'sym-c-rad', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-rad-ang',
    type: 'ANGLE',
    targets: [{ entityId: 'sym-c-y' }, { entityId: 'sym-c-rad' }],
    value: 14.4,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-rad-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-c-rad' }],
    value: 5.0,
    isDriving: true,
  });

  addConstraint(c, {
    id: 'c-sym-tail-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'sym-c-tail', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-tail-ang',
    type: 'ANGLE',
    targets: [{ entityId: 'sym-c-tail' }, { entityId: 'sym-c-rad' }],
    value: (2.0 / 5.0) / DEG, // 弧長 2.0 mm @ R5 => 22.9183118°
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-tail-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-c-tail' }],
    value: 5.0,
    isDriving: true,
  });

  // 2. 14 處封閉迴路端點重合 (28 eqs)
  const loopConns: Array<[{ entityId: string; subIndex: number }, { entityId: string; subIndex: number }]> = [
    [{ entityId: 'sym-1', subIndex: 1 }, { entityId: 'sym-2', subIndex: 0 }],
    [{ entityId: 'sym-2', subIndex: 1 }, { entityId: 'sym-3', subIndex: 0 }],
    [{ entityId: 'sym-3', subIndex: 1 }, { entityId: 'sym-4', subIndex: 0 }],
    [{ entityId: 'sym-4', subIndex: 1 }, { entityId: 'sym-5', subIndex: 0 }],
    [{ entityId: 'sym-5', subIndex: 1 }, { entityId: 'sym-6', subIndex: 0 }],
    [{ entityId: 'sym-6', subIndex: 1 }, { entityId: 'sym-arc-outer', subIndex: 1 }], // a4 = arc outer end
    [{ entityId: 'sym-arc-outer', subIndex: 0 }, { entityId: 'sym-8', subIndex: 0 }], // a5 = arc outer start
    [{ entityId: 'sym-8', subIndex: 1 }, { entityId: 'sym-arc-inner', subIndex: 0 }], // a6 = arc inner start
    [{ entityId: 'sym-arc-inner', subIndex: 1 }, { entityId: 'sym-10', subIndex: 0 }], // a7 = arc inner end
    [{ entityId: 'sym-10', subIndex: 1 }, { entityId: 'sym-11', subIndex: 0 }],
    [{ entityId: 'sym-11', subIndex: 1 }, { entityId: 'sym-12', subIndex: 0 }],
    [{ entityId: 'sym-12', subIndex: 1 }, { entityId: 'sym-13', subIndex: 0 }],
    [{ entityId: 'sym-13', subIndex: 1 }, { entityId: 'sym-14', subIndex: 0 }],
    [{ entityId: 'sym-14', subIndex: 1 }, { entityId: 'sym-1', subIndex: 0 }],
  ];
  for (let i = 0; i < loopConns.length; i++) {
    addConstraint(c, {
      id: `c-sym-coinc-${i + 1}`,
      type: 'COINCIDENT',
      targets: loopConns[i],
      isDriving: true,
    });
  }

  // 3. 兩條同心圓弧 (R5.05 / R4.95，圓心釘原點：6 eqs)
  addConstraint(c, {
    id: 'c-sym-arc-out-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'sym-arc-outer', subIndex: 2 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-arc-out-r',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-arc-outer' }],
    value: 5.05,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-arc-in-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'sym-arc-inner', subIndex: 2 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-arc-in-r',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-arc-inner' }],
    value: 4.95,
    isDriving: true,
  });

  // 4. 箭桿尾端點 a5, a6 位於 c-tail-ray 上 (2 eqs)
  addConstraint(c, {
    id: 'c-sym-a5-on-tail',
    type: 'POINT_ON_CURVE',
    targets: [
      { entityId: 'sym-8', subIndex: 0 },
      { entityId: 'sym-c-tail', subIndex: -1 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-a6-on-tail',
    type: 'POINT_ON_CURVE',
    targets: [
      { entityId: 'sym-8', subIndex: 1 },
      { entityId: 'sym-c-tail', subIndex: -1 },
    ],
    isDriving: true,
  });

  // 5. 徑向直條寬 0.1 (±0.05)、長 1.5 (r∈[4.25, 5.75]) (10 eqs)
  addConstraint(c, {
    id: 'c-sym-1-par',
    type: 'PARALLEL',
    targets: [{ entityId: 'sym-1' }, { entityId: 'sym-c-rad' }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-1-off',
    type: 'DISTANCE',
    targets: [
      { entityId: 'sym-1', subIndex: 0 },
      { entityId: 'sym-c-rad' },
    ],
    value: 0.05,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-2-perp',
    type: 'PERPENDICULAR',
    targets: [{ entityId: 'sym-2' }, { entityId: 'sym-c-rad' }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-2-dist',
    type: 'DISTANCE',
    targets: [
      { entityId: 'sym-c-rad', subIndex: 1 },
      { entityId: 'sym-2' },
    ],
    value: 0.75,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-14-perp',
    type: 'PERPENDICULAR',
    targets: [{ entityId: 'sym-14' }, { entityId: 'sym-c-rad' }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-14-dist',
    type: 'DISTANCE',
    targets: [
      { entityId: 'sym-c-rad', subIndex: 1 },
      { entityId: 'sym-14' },
    ],
    value: 0.75,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-3-par',
    type: 'PARALLEL',
    targets: [{ entityId: 'sym-3' }, { entityId: 'sym-c-rad' }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-3-off',
    type: 'DISTANCE',
    targets: [
      { entityId: 'sym-3', subIndex: 0 },
      { entityId: 'sym-c-rad' },
    ],
    value: 0.05,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-13-par',
    type: 'PARALLEL',
    targets: [{ entityId: 'sym-13' }, { entityId: 'sym-c-rad' }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-13-off',
    type: 'DISTANCE',
    targets: [
      { entityId: 'sym-13', subIndex: 1 },
      { entityId: 'sym-c-rad' },
    ],
    value: 0.05,
    isDriving: true,
  });

  // 6. 上箭翼 (60° CW from +radial, 長 1.0, 寬 0.1) (6 eqs)
  addConstraint(c, {
    id: 'dim-sym-3-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-3' }],
    value: 0.75 - w / Math.sin(60 * DEG),
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-upper-ang',
    type: 'ANGLE',
    targets: [{ entityId: 'sym-4' }, { entityId: 'sym-c-rad' }],
    value: 60,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-4-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-4' }],
    value: 1.0 - w / Math.tan(60 * DEG),
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-5-perp',
    type: 'PERPENDICULAR',
    targets: [{ entityId: 'sym-5' }, { entityId: 'sym-4' }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-5-width',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-5' }],
    value: 0.1,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-6-par',
    type: 'PARALLEL',
    targets: [{ entityId: 'sym-6' }, { entityId: 'sym-4' }],
    isDriving: true,
  });

  // 7. 下箭翼 (55° CW from -radial, 長 1.0, 寬 0.1) (6 eqs)
  addConstraint(c, {
    id: 'dim-sym-13-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-13' }],
    value: 0.75 - w / Math.sin(55 * DEG),
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-lower-ang',
    type: 'ANGLE',
    targets: [{ entityId: 'sym-c-rad' }, { entityId: 'sym-12' }],
    value: 55,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-12-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-12' }],
    value: 1.0 - w / Math.tan(55 * DEG),
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-11-perp',
    type: 'PERPENDICULAR',
    targets: [{ entityId: 'sym-11' }, { entityId: 'sym-12' }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-sym-11-width',
    type: 'DISTANCE',
    targets: [{ entityId: 'sym-11' }],
    value: 0.1,
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-sym-10-par',
    type: 'PARALLEL',
    targets: [{ entityId: 'sym-10' }, { entityId: 'sym-12' }],
    isDriving: true,
  });

  const loopIds = [
    'sym-1',
    'sym-2',
    'sym-3',
    'sym-4',
    'sym-5',
    'sym-6',
    'sym-arc-outer',
    'sym-8',
    'sym-arc-inner',
    'sym-10',
    'sym-11',
    'sym-12',
    'sym-13',
    'sym-14',
  ];

  const checked = solveAndAssertFullyConstrained(solver, {
    id: 'sk-symbol-half',
    name: '草圖10-雙箭頭符號半側',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList,
    constraints: c,
    expectedClosedProfile: true,
    orderedLoopIds: loopIds,
  });

  // 核對關鍵頂點精確收斂 (< 1e-4 mm)
  const s1 = checked.sketch.entities['sym-1'] as SketchLineEntity;
  const s4 = checked.sketch.entities['sym-4'] as SketchLineEntity;
  const s8 = checked.sketch.entities['sym-8'] as SketchLineEntity;
  expect(Math.hypot(s1.start.x - bBL.x, s1.start.y - bBL.y)).toBeLessThan(1e-4);
  expect(Math.hypot(s4.end.x - a2.x, s4.end.y - a2.y)).toBeLessThan(1e-4);
  expect(Math.hypot(s8.start.x - a5.x, s8.start.y - a5.y)).toBeLessThan(1e-4);
  return checked;
}

/**
 * 草圖 11（「0.01」沿 R4 導引圓弧刻字）：先對導引建構圓弧做全約束求解 (DOF=0, redundants=0)，
 * 再以求解後之導引圓弧透過 generateSketchTextEntities 產生向量刻字
 */
function buildConstrainedSketch11Text001(solver: PlaneGCSSolver): SketchFeature {
  const c: Record<string, SketchConstraint> = {};
  const guideArcInit = makeArc('guide-arc-001', 0.03, -0.02, 4.08, 28 * DEG, 77 * DEG, true);
  const ray30 = makeLine(
    'guide-ray-30',
    0.01,
    0.01,
    4.0 * Math.cos(30 * DEG) + 0.05,
    4.0 * Math.sin(30 * DEG) - 0.04,
    true
  );
  const ray75 = makeLine(
    'guide-ray-75',
    -0.01,
    0.01,
    4.0 * Math.cos(75 * DEG) - 0.04,
    4.0 * Math.sin(75 * DEG) + 0.05,
    true
  );
  const refX = makeLine('guide-ref-x', 0.01, 0.01, 5.05, -0.02, true);

  // refX (4 eqs)
  addConstraint(c, {
    id: 'c-t001-x-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'guide-ref-x', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-t001-x-h',
    type: 'HORIZONTAL',
    targets: [{ entityId: 'guide-ref-x', subIndex: -1 }],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-t001-x-len',
    type: 'DISTANCE',
    targets: [{ entityId: 'guide-ref-x' }],
    value: 5.0,
    isDriving: true,
  });

  // guide-arc-001 (5 DOF): center@ORIGIN (2) + R=4 (1) + start on ray30 + end on ray75
  addConstraint(c, {
    id: 'c-t001-arc-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'guide-arc-001', subIndex: 2 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-t001-arc-r',
    type: 'DISTANCE',
    targets: [{ entityId: 'guide-arc-001' }],
    value: 4.0,
    isDriving: true,
  });

  // ray30 (4 DOF): start@ORIGIN (2) + end@arc.start (2) + angle 30° (1) => 4+1=5? Wait: arc.start only has 1 angular DOF on the circle, so COINCIDENT(ray30[1], arc[0]) locks ray30[1] (2 eqs -> 1 fixes ray length=R, 1 couples ray angle to arc startAngle), plus ANGLE(refX, ray30)=30 (1 eq) locks both!
  addConstraint(c, {
    id: 'c-t001-r30-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'guide-ray-30', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-t001-r30-end',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'guide-ray-30', subIndex: 1 },
      { entityId: 'guide-arc-001', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-t001-r30-ang',
    type: 'ANGLE',
    targets: [{ entityId: 'guide-ref-x' }, { entityId: 'guide-ray-30' }],
    value: 30,
    isDriving: true,
  });

  addConstraint(c, {
    id: 'c-t001-r75-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'guide-ray-75', subIndex: 0 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'c-t001-r75-end',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'guide-ray-75', subIndex: 1 },
      { entityId: 'guide-arc-001', subIndex: 1 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-t001-r75-ang',
    type: 'ANGLE',
    targets: [{ entityId: 'guide-ref-x' }, { entityId: 'guide-ray-75' }],
    value: 75,
    isDriving: true,
  });

  const checkedGuide = solveAndAssertFullyConstrained(solver, {
    id: 'sk-text-001-guide',
    name: '草圖11-刻字0.01導引弧',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList: [refX, ray30, ray75, guideArcInit],
    constraints: c,
  });

  const solvedArc = checkedGuide.sketch.entities['guide-arc-001'] as SketchArcEntity;
  const text001Gen = generateSketchTextEntities(
    {
      id: 'txt-grp-001',
      text: '0.01',
      origin: { x: 0, y: 0 },
      height: 2.0,
      charSpacingFactor: 0.72,
      alignment: 'CENTER',
      guideEntityId: 'guide-arc-001',
      fontSource: 'BUILTIN_ISO_SANS',
    },
    { 'guide-arc-001': solvedArc }
  );

  const entities: Record<string, SketchEntity> = { ...checkedGuide.sketch.entities };
  for (const e of text001Gen.entities) entities[e.id] = e;

  return {
    id: 'sk-text-001',
    name: '草圖11-刻字0.01',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities,
    constraints: c,
  };
}

/**
 * 草圖 12（「0~9」環列於 Ø13.6 導引圓）：先對 Ø13.6 導引圓做全約束求解 (DOF=0, redundants=0)，
 * 再以求解半徑產生 0~9 向量刻字
 */
function buildConstrainedSketch12Digits(solver: PlaneGCSSolver): SketchFeature {
  const c: Record<string, SketchConstraint> = {};
  addConstraint(c, {
    id: 'c-digits-cir-orig',
    type: 'COINCIDENT',
    targets: [
      { entityId: 'guide-circle-digits', subIndex: 2 },
      { entityId: 'ORIGIN', subIndex: 0 },
    ],
    isDriving: true,
  });
  addConstraint(c, {
    id: 'dim-digits-cir-dia',
    type: 'DIAMETER',
    targets: [{ entityId: 'guide-circle-digits' }],
    value: 13.6,
    isDriving: true,
  });

  const checkedGuide = solveAndAssertFullyConstrained(solver, {
    id: 'sk-text-digits-guide',
    name: '草圖12-刻度數字導引圓',
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entitiesList: [makeCircle('guide-circle-digits', 0.04, -0.03, 6.92, true)],
    constraints: c,
  });

  const solvedCir = checkedGuide.sketch.entities['guide-circle-digits'] as SketchCircleEntity;
  const entities: Record<string, SketchEntity> = { ...checkedGuide.sketch.entities };
  for (let d = 0; d < 10; d++) {
    const phi = (90 - d * 36) * DEG;
    const tangentDeg = -d * 36;
    const gen = generateSketchTextEntities({
      id: `txt-grp-digit-${d}`,
      text: String(d),
      origin: {
        x: solvedCir.center.x + solvedCir.radius * Math.cos(phi),
        y: solvedCir.center.y + solvedCir.radius * Math.sin(phi),
      },
      height: 2.5,
      charSpacingFactor: 0.8,
      alignment: 'CENTER',
      angleDeg: tangentDeg,
      fontSource: 'BUILTIN_ISO_SANS',
    });
    for (const e of gen.entities) entities[e.id] = e;
  }

  return {
    id: 'sk-text-digits',
    name: '草圖12-刻度數字0至9',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities,
    constraints: c,
  };
}

// =============================================================================
// 三階段帶全約束特徵樹組裝與 OCCT 驗證
// =============================================================================

function buildConstrainedStage1(
  oc: OpenCascadeInstance,
  solver: PlaneGCSSolver,
  engine: DAGEngine,
  _registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string; doc: DocumentTree } {
  const skBase = buildConstrainedSketch1Base(solver).sketch;
  const revBase: RevolveFeature = {
    id: 'rev-base',
    name: '旋轉填料1-軸體主幹',
    type: 'REVOLVE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base',
    axisRef: 'rev-axis',
    angle: 360,
    isReversed: false,
    mergeSolids: true,
  };

  const skHoleAxial = buildConstrainedSketch2AxialHole(solver).sketch;
  const holeAxial: HoleFeature = {
    id: 'hole-axial-d3',
    name: '異型孔1-尾端軸向Ø3深50',
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hole-axial',
    holeCutType: 'NONE',
    threadStandard: 'NONE',
    diameter: 3.0,
    depthType: 'DIMENSION',
    depth: 50.0,
    drillPoint: 'ANGLED',
    drillPointAngle: 118,
    threaded: false,
  };

  const skCrossHole = buildConstrainedSketch3CrossHole(solver).sketch;
  const pocketCrossHole: PocketFeature = {
    id: 'pocket-cross-d3',
    name: '伸長除料1-橫向Ø3通孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-cross-d3',
    depth: 20,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
    endCondition: 'MID_PLANE',
  };

  const skHoleFront = buildConstrainedSketch4FrontHole(solver).sketch;
  const holeFront: HoleFeature = {
    id: 'hole-front-d6',
    name: '異型孔2-前端中心Ø6深8',
    type: 'HOLE',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hole-front',
    holeCutType: 'NONE',
    threadStandard: 'NONE',
    diameter: 6.0,
    depthType: 'DIMENSION',
    depth: 8.0,
    drillPoint: 'ANGLED',
    drillPointAngle: 118,
    threaded: false,
  };

  const skHex = buildConstrainedSketch5Hex(solver).sketch;
  const pocketHex: PocketFeature = {
    id: 'pocket-hex-af6',
    name: '伸長除料2-前端六角孔深8',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-hex-af6',
    depth: 8.0,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  const skCsink = buildConstrainedSketch6Csink(solver).sketch;
  const pocketCsink: PocketFeature = {
    id: 'pocket-csink-d7',
    name: '伸長除料3-前端Ø7x30度錐孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-csink-d7',
    depth: 8.0,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
    draftAngle: 15.0,
  };

  const features: FeatureNode[] = [
    skBase,
    revBase,
    skHoleAxial,
    holeAxial,
    skCrossHole,
    pocketCrossHole,
    skHoleFront,
    holeFront,
    skHex,
    pocketHex,
    skCsink,
    pocketCsink,
  ];
  const doc = makeSingleBodyDoc('doc-303-3-constrained-s1', features, 'pocket-csink-d7');
  engine.recomputeDocument(doc, oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  return { features, tipId: 'pocket-csink-d7', doc };
}

function buildConstrainedStage2(
  oc: OpenCascadeInstance,
  solver: PlaneGCSSolver,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string; doc: DocumentTree } {
  const { features: s1Features } = buildConstrainedStage1(oc, solver, engine, registry);

  const axisZ: DatumLineFeature = {
    id: 'axis-z',
    name: '基準軸1-Z主軸',
    type: 'DATUM_LINE',
    isVisible: false,
    isSuppressed: false,
    mode: 'TWO_POINTS',
    pointRef1: { x: 0, y: 0, z: 0 },
    pointRef2: { x: 0, y: 0, z: -82 },
    origin: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: -1 },
    displayLength: 90,
  };

  const skTickShort = buildConstrainedBevelTickSketch(
    solver,
    'sk-tick-short',
    '草圖7-短刻劃種子',
    'ts',
    -0.35,
    3.0
  ).sketch;
  const pocketTickShort: PocketFeature = {
    id: 'pocket-tick-short',
    name: '伸長除料4-短刻劃種子',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-tick-short',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
    endCondition: 'MID_PLANE',
  };
  const patternTick100: CircularPatternFeature = {
    id: 'pattern-tick-100',
    name: '環狀陣列1-100短刻劃',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-tick-short'],
    axisRef: 'axis-z',
    count: 100,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };

  const skTickMed = buildConstrainedBevelTickSketch(
    solver,
    'sk-tick-med',
    '草圖8-中刻劃延伸',
    'tm',
    2.95,
    4.5
  ).sketch;
  const pocketTickMed: PocketFeature = {
    id: 'pocket-tick-med',
    name: '伸長除料5-中刻劃延伸',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-tick-med',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
    endCondition: 'MID_PLANE',
  };
  const patternTick20: CircularPatternFeature = {
    id: 'pattern-tick-20',
    name: '環狀陣列2-20中刻劃',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-tick-med'],
    axisRef: 'axis-z',
    count: 20,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };

  const skTickLong = buildConstrainedBevelTickSketch(
    solver,
    'sk-tick-long',
    '草圖9-長刻劃延伸',
    'tl',
    4.45,
    5.5
  ).sketch;
  const pocketTickLong: PocketFeature = {
    id: 'pocket-tick-long',
    name: '伸長除料6-長刻劃延伸',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-tick-long',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
    endCondition: 'MID_PLANE',
  };
  const patternTick10: CircularPatternFeature = {
    id: 'pattern-tick-10',
    name: '環狀陣列3-10長刻劃',
    type: 'CIRCULAR_PATTERN',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-tick-long'],
    axisRef: 'axis-z',
    count: 10,
    totalAngle: 360,
    isEqualSpacing: true,
    mergeSolids: true,
  };

  const features: FeatureNode[] = [
    ...s1Features,
    axisZ,
    skTickShort,
    pocketTickShort,
    patternTick100,
    skTickMed,
    pocketTickMed,
    patternTick20,
    skTickLong,
    pocketTickLong,
    patternTick10,
  ];
  const doc = makeSingleBodyDoc('doc-303-3-constrained-s2', features, 'pattern-tick-10');
  engine.recomputeDocument(doc, oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  return { features, tipId: 'pattern-tick-10', doc };
}

function buildConstrainedStage3(
  oc: OpenCascadeInstance,
  solver: PlaneGCSSolver,
  engine: DAGEngine,
  registry: ShapeRegistry
): { features: FeatureNode[]; tipId: string; doc: DocumentTree } {
  const { features: s2Features } = buildConstrainedStage2(oc, solver, engine, registry);

  const skSymbolHalf = buildConstrainedSketch10Symbol(solver).sketch;
  const pocketSymbolHalf: PocketFeature = {
    id: 'pocket-symbol-half',
    name: '伸長除料7-符號半側',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-symbol-half',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  const mirrorAngle = 16.2 * DEG;
  const mirrorNormal = { x: Math.cos(mirrorAngle), y: Math.sin(mirrorAngle), z: 0 };
  const mirrorXDir = { x: 0, y: 0, z: -1 };
  const planeMirror16p2: DatumPlaneFeature = {
    id: 'plane-mirror-16p2',
    name: '基準面4-16.2度鏡射面',
    type: 'DATUM_PLANE',
    isVisible: false,
    isSuppressed: false,
    referenceMode: 'ANGLE',
    referencePlaneId: 'plane-right',
    offsetDistance: 0,
    angle: 16.2,
    placement: {
      position: { x: 0, y: 0, z: 0 },
      rotation: computeRotationFromNormalAndXDir(mirrorNormal, mirrorXDir),
    },
  };
  const mirrorSymbol: MirroredFeature = {
    id: 'mirror-symbol',
    name: '鏡射1-雙箭頭符號',
    type: 'MIRRORED',
    isVisible: true,
    isSuppressed: false,
    sourceFeatureIds: ['pocket-symbol-half'],
    mirrorPlaneRef: 'plane-mirror-16p2',
    mergeSolids: true,
  };

  const skText001 = buildConstrainedSketch11Text001(solver);
  const pocketText001: PocketFeature = {
    id: 'pocket-text-001',
    name: '伸長除料8-刻字0.01',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-text-001',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  const skTextDigits = buildConstrainedSketch12Digits(solver);
  const pocketTextDigits: PocketFeature = {
    id: 'pocket-text-digits',
    name: '伸長除料9-刻度數字0至9',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-text-digits',
    depth: 0.1,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  const preDressFeatures: FeatureNode[] = [
    ...s2Features,
    skSymbolHalf,
    pocketSymbolHalf,
    planeMirror16p2,
    mirrorSymbol,
    skText001,
    pocketText001,
    skTextDigits,
    pocketTextDigits,
  ];
  engine.recomputeDocument(
    makeSingleBodyDoc('doc-303-3-constrained-s3-pre-dress', preDressFeatures, 'pocket-text-digits'),
    oc,
    { skipTessellation: true }
  );
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  const preDressShape = registry.get('pocket-text-digits')!;
  const filletEdges = pickEdgeRefs(oc, preDressShape, 'pocket-text-digits', (e) => {
    if (e.radius === undefined) return false;
    const atFlangeRoot = Math.abs(e.mid.z - -5) < 0.05 && Math.abs(e.radius - 8.5) < 0.05;
    const atBossRoot = Math.abs(e.mid.z - -14) < 0.05 && Math.abs(e.radius - 6.0) < 0.05;
    return atFlangeRoot || atBossRoot;
  });
  expect(filletEdges.length).toBe(2);

  const filletR05: FilletFeature = {
    id: 'fillet-r05',
    name: '圓角1-雙內角R0.5',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    radius: 0.5,
    targetEdges: filletEdges,
    tangentPropagation: false,
  };

  const postFilletFeatures: FeatureNode[] = [...preDressFeatures, filletR05];
  engine.recomputeDocument(
    makeSingleBodyDoc('doc-303-3-constrained-s3-post-fillet', postFilletFeatures, 'fillet-r05'),
    oc,
    { skipTessellation: true }
  );
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});

  const postFilletShape = registry.get('fillet-r05')!;
  const chamferTargets: Array<{ z: number; r: number }> = [
    { z: -5, r: 15.0 },
    { z: -14, r: 8.5 },
    { z: -17.5, r: 7.0 },
    { z: -57, r: 7.0 },
    { z: -82, r: 6.0 },
    { z: -82, r: 3.5 },
  ];
  const chamferEdges = pickEdgeRefs(oc, postFilletShape, 'fillet-r05', (e) => {
    if (e.radius === undefined) return false;
    return chamferTargets.some(
      (t) => Math.abs(e.mid.z - t.z) < 0.05 && Math.abs(e.radius! - t.r) < 0.05
    );
  });
  expect(chamferEdges.length).toBe(6);

  const chamfer05: ChamferFeature = {
    id: 'chamfer-05',
    name: '倒角1-六處0.5x45度',
    type: 'CHAMFER',
    isVisible: true,
    isSuppressed: false,
    distance: 0.5,
    targetEdges: chamferEdges,
  };

  const features: FeatureNode[] = [...postFilletFeatures, chamfer05];
  const doc = makeSingleBodyDoc('doc-303-3-constrained-s3-final', features, 'chamfer-05');
  engine.recomputeDocument(doc, oc, { skipTessellation: true });
  expect(engine.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
  return { features, tipId: 'chamfer-05', doc };
}

// =============================================================================
// 測試主體：階段 1B 無頭全約束 PlaneGCS + OCCT + .wcad 驗證
// =============================================================================

describe('Exam 303-3 刻度旋轉軸 — 階段 1B 無頭全約束驗證 (PlaneGCS + OCCT + .wcad)', () => {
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

  it('1. 全部 12 份草圖 PlaneGCS 求解皆達 DOF=0、redundants=0、無翻轉與無斷開', () => {
    const s1 = buildConstrainedSketch1Base(solver);
    const s2 = buildConstrainedSketch2AxialHole(solver);
    const s3 = buildConstrainedSketch3CrossHole(solver);
    const s4 = buildConstrainedSketch4FrontHole(solver);
    const s5 = buildConstrainedSketch5Hex(solver);
    const s6 = buildConstrainedSketch6Csink(solver);
    const s7 = buildConstrainedBevelTickSketch(
      solver,
      'sk-tick-short',
      '草圖7-短刻劃種子',
      'ts',
      -0.35,
      3.0
    );
    const s8 = buildConstrainedBevelTickSketch(
      solver,
      'sk-tick-med',
      '草圖8-中刻劃延伸',
      'tm',
      2.95,
      4.5
    );
    const s9 = buildConstrainedBevelTickSketch(
      solver,
      'sk-tick-long',
      '草圖9-長刻劃延伸',
      'tl',
      4.45,
      5.5
    );
    const s10 = buildConstrainedSketch10Symbol(solver);
    const s11 = buildConstrainedSketch11Text001(solver);
    const s12 = buildConstrainedSketch12Digits(solver);

    console.info('[Phase 1B PlaneGCS 全約束摘要]', {
      sk1BaseConstraints: Object.keys(s1.sketch.constraints).length,
      sk5HexConstraints: Object.keys(s5.sketch.constraints).length,
      sk7ShortTickConstraints: Object.keys(s7.sketch.constraints).length,
      sk10SymbolConstraints: Object.keys(s10.sketch.constraints).length,
      sk11Text001Entities: Object.keys(s11.entities).length,
      sk12DigitsEntities: Object.keys(s12.entities).length,
      allDofZero: [s1, s2, s3, s4, s5, s6, s7, s8, s9, s10].every(
        (x) =>
          x.solveResult.dof === 0 &&
          x.solveResult.redundantConstraints.length === 0 &&
          (x.solveResult.partiallyRedundantConstraints?.length ?? 0) === 0
      ),
    });

    expect(Object.keys(s1.sketch.constraints).length).toBe(47);
    expect(Object.keys(s10.sketch.constraints).length).toBe(51);
    expect(Object.keys(s11.entities).length).toBeGreaterThan(20);
    expect(Object.keys(s12.entities).length).toBeGreaterThan(50);
  }, 30000);

  it('2. Stage 1 全約束草圖 -> OCCT 建模對齊 303-3-1.stp (含 S1.1 旋轉主體 14F 驗證)', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const { tipId } = buildConstrainedStage1(oc, solver, engine, registry);

      // 驗證 S1.1 旋轉主體單獨指標
      const revShape = registry.get('rev-base')!;
      expect(countFaces(oc, revShape)).toBe(14);
      const revMeas = measureSolidBRep(oc, revShape);
      expect(Math.abs(revMeas.volume - 14060.198) / 14060.198).toBeLessThan(0.0005);

      // 驗證 Stage 1 整體對齊 303-3-1.stp
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '303-3-1.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1B Stage 1 對齊 303-3-1.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        P_C_K: `${modeled.plane}/${modeled.cyl}/${modeled.cone} vs ${truth.plane}/${truth.cyl}/${truth.cone}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
      expect(modeled.bspline).toBe(truth.bspline);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 120000);

  it('3. Stage 2 全約束草圖 -> OCCT 建模對齊 303-3-2.stp (100/20/10 斜面刻劃陣列)', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const { tipId } = buildConstrainedStage2(oc, solver, engine, registry);
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '303-3-2.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1B Stage 2 對齊 303-3-2.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        P_C_K: `${modeled.plane}/${modeled.cyl}/${modeled.cone} vs ${truth.plane}/${truth.cyl}/${truth.cone}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.faces).toBe(truth.faces);
      expect(modeled.plane).toBe(truth.plane);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
      expect(modeled.bspline).toBe(truth.bspline);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }
    } finally {
      registry.clear();
    }
  }, 240000);

  it('4. Stage 3 完整全約束成品對齊 303-3-3.stp + .wcad 封裝往返（支援 EXPORT_WCAD 匯出）', async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    try {
      const { tipId, doc } = buildConstrainedStage3(oc, solver, engine, registry);
      const shape = registry.get(tipId)!;
      const stepStr = Buffer.from(exportStepFromShapes(oc, [shape])).toString('utf8');
      const modeled = measureStepContent(oc, stepStr);
      const truth = measureGroundTruthStep(oc, '303-3-3.stp');
      const volErr = Math.abs(modeled.volume - truth.volume) / truth.volume;

      console.info('[Phase 1B Stage 3 對齊 303-3-3.stp]', {
        solids: `${modeled.solids}/${truth.solids}`,
        faces: `${modeled.faces}/${truth.faces}`,
        C_K_T: `${modeled.cyl}/${modeled.cone}/${modeled.torus + modeled.rev} vs ${truth.cyl}/${truth.cone}/${truth.torus + truth.rev}`,
        vol: `${modeled.volume.toFixed(3)} vs ${truth.volume.toFixed(3)}`,
        volErrPct: +(volErr * 100).toFixed(4),
      });

      expect(modeled.solids).toBe(1);
      expect(modeled.cyl).toBe(truth.cyl);
      expect(modeled.cone).toBe(truth.cone);
      expect(modeled.torus + modeled.rev).toBe(truth.torus + truth.rev);
      expect(volErr).toBeLessThanOrEqual(0.015);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(modeled.sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }

      // 打包為 FreeWebCad 原生 .wcad（含完整約束 DocumentTree 與成品網格快取）並驗證無損解包
      const tipMesh = tesselateShape(oc, shape, tipId, 0.05, 0.25);
      const wcadBytes = WCADWriter.serialize(doc, [tipMesh], {
        exam: '15200-1060303-3/3',
        stage: 'Phase-1B-Constrained',
      });
      expect(wcadBytes.byteLength).toBeGreaterThan(1024);

      const unpacked = WCADReader.deserialize(wcadBytes);
      expect(unpacked.document.bodies[0].features.length).toBe(doc.bodies[0].features.length);
      const unpackedSk1 = unpacked.document.bodies[0].features.find(
        (f): f is SketchFeature => f.id === 'sk-base'
      );
      expect(unpackedSk1).toBeDefined();
      expect(Object.keys(unpackedSk1!.constraints).length).toBe(47);
      expect(unpacked.meshes.length).toBe(1);

      // 若環境變數 EXPORT_WCAD 啟用（EXPORT_WCAD=1 或自訂路徑），寫出 .wcad 檔供 UI 開啟檢查
      const exportWcadEnv = process.env.EXPORT_WCAD?.trim();
      if (exportWcadEnv && exportWcadEnv !== '0' && exportWcadEnv.toLowerCase() !== 'false') {
        const outPath =
          exportWcadEnv === '1' || exportWcadEnv.toLowerCase() === 'true'
            ? path.resolve(__dirname, '../../../../docs/handoff/exam-303-3-constrained.wcad')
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
