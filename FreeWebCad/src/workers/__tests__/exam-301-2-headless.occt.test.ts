/**
 * 階段一：無頭 OCCT 幾何對齊驗證測試 — 試題 15200-1060301 2/3 (水龍頭底座)
 * File: FreeWebCad/src/workers/__tests__/exam-301-2-headless.occt.test.ts
 *
 * 嚴格遵守 docs/guides/cad-full-ui-modeling-playbook.md §2.1：
 * - 透過正式 DocumentTree + DAGEngine 建模並以 exportStepFromShapes 匯出 STEP
 * - 與標準檔 301-2-1.stp / 301-2-2.stp / 301-2-3.stp / 301-2-4.stp 逐階比對：
 *   1. featureErrors 為空，單一水密實體 (MANIFOLD_SOLID_BREP === 1)
 *   2. 排序包圍盒 sortedSpans 各軸誤差 <= 0.5 mm
 *   3. 實體體積相對誤差 <= 1.5%
 *   4. 總面數與各類曲面分類一致，無 0 厚度殘留薄膜
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  DatumPlaneFeature,
  SketchFeature,
  SurfaceSweepFeature,
  SurfaceTrimFeature,
  SurfaceFillFeature,
  SurfaceLoftFeature,
  SurfaceSewFeature,
  SurfaceOffsetFeature,
  CutWithSurfaceFeature,
  BooleanFeature,
  FilletFeature,
  ThickSolidFeature,
  PadFeature,
  PocketFeature,
} from '../../types/features';
import {
  SketchEntity,
  SketchLineEntity,
  SketchCircleEntity,
  SketchArcEntity,
  SketchPlaneDefinition,
} from '../../types/sketch';
import { TopoSubShapeRef } from '../../types/tnp';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { readStepStream, loadStepToMesh } from '../cad/io/stepReader';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getFaceTriangulation, createProgressRange, getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';
import { DEFAULT_DATUM_PLANES } from '../../utils/datumPlanes';
import { normalizeVec, crossVec } from '../../utils/sketchPlaneMath';

interface StepMetrics {
  solids: number;
  faces: number;
  planes: number;
  cylinders: number;
  cones: number;
  tori: number;
  bsplines: number;
  revolutions: number;
  volume: number;
  sortedSpans: [number, number, number];
}

const PLANE_FRONT: SketchPlaneDefinition = {
  id: 'plane-front',
  name: '前基準面',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

const PLANE_TOP: SketchPlaneDefinition = {
  id: 'plane-top',
  name: '上基準面',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 1, z: 0 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 0, z: -1 },
};

function makeCustomPlaneDef(
  id: string,
  name: string,
  origin: { x: number; y: number; z: number },
  normalRaw: { x: number; y: number; z: number },
  xDirRaw: { x: number; y: number; z: number }
): SketchPlaneDefinition {
  const normal = normalizeVec(normalRaw);
  const xDir = normalizeVec(xDirRaw);
  const yDir = normalizeVec(crossVec(normal, xDir));
  return { id, name, origin, normal, xDir, yDir };
}

function planeDefToDatumFeature(plane: SketchPlaneDefinition): DatumPlaneFeature {
  const { xDir: u, yDir: v, normal: n, origin } = plane;
  const m00 = u.x, m01 = v.x, m02 = n.x;
  const m10 = u.y, m11 = v.y, m12 = n.y;
  const m20 = u.z, m21 = v.z, m22 = n.z;
  const tr = m00 + m11 + m22;
  let qw = 1, qx = 0, qy = 0, qz = 0;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    qw = 0.25 * s;
    qx = (m21 - m12) / s;
    qy = (m02 - m20) / s;
    qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }
  return {
    id: plane.id,
    name: plane.name,
    type: 'DATUM_PLANE',
    isVisible: false,
    isSuppressed: false,
    placement: {
      position: { ...origin },
      rotation: { x: qx, y: qy, z: qz, w: qw },
    },
    offsetDistance: 0,
  };
}

function makeSketch(
  id: string,
  name: string,
  plane: SketchPlaneDefinition,
  entitiesList: SketchEntity[]
): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const e of entitiesList) entities[e.id] = e;
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities,
    constraints: {},
  };
}

function buildDoc(features: FeatureNode[]): DocumentTree {
  return {
    id: 'doc-301-2',
    name: 'exam-301-2',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'FaucetBase',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: features.length > 0 ? features[features.length - 1].id : null,
        features,
      },
    ],
  };
}

function measureSolidMetrics(oc: OpenCascadeInstance, shape: TopoDS_Shape): {
  volume: number;
  sortedSpans: [number, number, number];
} {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    const volume = props.Mass();

    const mesh = scope.track(new oc.BRepMesh_IncrementalMesh_2(shape, 0.1, false, 0.2, false)) as unknown as {
      Perform?: (p: unknown) => void;
    };
    mesh.Perform?.(createProgressRange(oc, scope));

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const exp = scope.track(
      new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (exp.More()) {
      const face = scope.track(oc.TopoDS.Face_1(scope.track(exp.Current())));
      const loc = scope.track(new oc.TopLoc_Location_1());
      const triHandle = scope.track(getFaceTriangulation(oc, face, loc));
      if (!triHandle.IsNull()) {
        const tri = triHandle.get();
        const trsf = scope.track(loc.Transformation());
        const nbNodes = tri.NbNodes();
        for (let i = 1; i <= nbNodes; i++) {
          const rawNode = scope.track(tri.Node(i));
          const p = scope.track(rawNode.Transformed(trsf));
          if (p.X() < minX) minX = p.X();
          if (p.Y() < minY) minY = p.Y();
          if (p.Z() < minZ) minZ = p.Z();
          if (p.X() > maxX) maxX = p.X();
          if (p.Y() > maxY) maxY = p.Y();
          if (p.Z() > maxZ) maxZ = p.Z();
        }
      }
      exp.Next();
    }
    const spans: [number, number, number] = [maxX - minX, maxY - minY, maxZ - minZ];
    spans.sort((a, b) => b - a);
    return { volume, sortedSpans: spans };
  } finally {
    scope.dispose();
  }
}

function parseStepTextCounts(
  stepData: string | Uint8Array
): Omit<StepMetrics, 'volume' | 'sortedSpans'> {
  const stepStr = typeof stepData === 'string' ? stepData : Buffer.from(stepData).toString('utf8');
  const count = (re: RegExp) => (stepStr.match(re) || []).length;
  return {
    solids: count(/MANIFOLD_SOLID_BREP/g),
    faces: count(/ADVANCED_FACE/g),
    planes: count(/PLANE\(/g),
    cylinders: count(/CYLINDRICAL_SURFACE/g),
    cones: count(/CONICAL_SURFACE/g),
    tori: count(/TOROIDAL_SURFACE/g),
    bsplines: count(/B_SPLINE_SURFACE_WITH_KNOTS/g),
    revolutions: count(/SURFACE_OF_REVOLUTION/g),
  };
}

function measureGroundTruthStep(oc: OpenCascadeInstance, filename: string): StepMetrics {
  const fullPath = path.resolve(process.cwd(), 'e2e/fixtures', filename);
  const bytes = new Uint8Array(fs.readFileSync(fullPath));
  const counts = parseStepTextCounts(bytes);
  const scope = new OCCTScope();
  try {
    const shape = scope.track(readStepStream(oc, bytes));
    const { volume, sortedSpans } = measureSolidMetrics(oc, shape);
    return { ...counts, volume, sortedSpans };
  } finally {
    scope.dispose();
  }
}

function collectEdgeRefsMatching(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  tagPrefix: string,
  predicate: (info: {
    p0: { x: number; y: number; z: number };
    pm: { x: number; y: number; z: number };
    p1: { x: number; y: number; z: number };
    curveType: OcctEnumToken | undefined;
    radius?: number;
  }) => boolean
): TopoSubShapeRef[] {
  const scope = new OCCTScope();
  const refs: TopoSubShapeRef[] = [];
  try {
    const pool = buildSubShapeIndex(oc, shape, scope);
    const circleVal = getOcctEnumToken(oc.GeomAbs_CurveType.GeomAbs_Circle);
    for (let i = 0; i < pool.edges.length; i++) {
      const edge = scope.track(oc.TopoDS.Edge_1(getSubShape(oc, pool, 'EDGE', i)));
      const ca = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const f = ca.FirstParameter();
      const l = ca.LastParameter();
      const gp0 = scope.track(ca.Value(f));
      const gpm = scope.track(ca.Value(0.5 * (f + l)));
      const gp1 = scope.track(ca.Value(l));
      const chordLen = Math.hypot(gp1.X() - gp0.X(), gp1.Y() - gp0.Y(), gp1.Z() - gp0.Z());
      const midLen = Math.hypot(gpm.X() - gp0.X(), gpm.Y() - gp0.Y(), gpm.Z() - gp0.Z());
      if (chordLen < 1e-3 && midLen < 1e-3) continue; // skip degenerate zero-length vertex edges
      const ct = getOcctEnumToken(ca.GetType());
      let radius: number | undefined;
      if (ct === circleVal && typeof ca.Circle === 'function') {
        const c = scope.track(ca.Circle());
        radius = c.Radius();
      }
      if (
        predicate({
          p0: { x: gp0.X(), y: gp0.Y(), z: gp0.Z() },
          pm: { x: gpm.X(), y: gpm.Y(), z: gpm.Z() },
          p1: { x: gp1.X(), y: gp1.Y(), z: gp1.Z() },
          curveType: ct,
          radius,
        })
      ) {
        refs.push(createTopoSubShapeRef(oc, shape, 'EDGE', i, sourceFeatureId, `${tagPrefix}:${i}`, scope));
      }
    }
    return refs;
  } finally {
    scope.dispose();
  }
}

function collectFaceRefsMatching(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  tagPrefix: string,
  predicate: (info: {
    surfType: OcctEnumToken | undefined;
    area: number;
    cm: { x: number; y: number; z: number };
    normal?: { x: number; y: number; z: number };
    radius?: number;
  }) => boolean
): TopoSubShapeRef[] {
  const scope = new OCCTScope();
  const refs: TopoSubShapeRef[] = [];
  try {
    const pool = buildSubShapeIndex(oc, shape, scope);
    const planeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
    const cylVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) ?? -1;
    for (let i = 0; i < pool.faces.length; i++) {
      const face = scope.track(oc.TopoDS.Face_1(getSubShape(oc, pool, 'FACE', i)));
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const st = getOcctEnumToken(surf.GetType());
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const gpCm = scope.track(props.CentreOfMass());
      let normal: { x: number; y: number; z: number } | undefined;
      let radius: number | undefined;
      if (st === planeVal) {
        const pln = scope.track(surf.Plane());
        const d = scope.track(pln.Axis().Direction());
        normal = { x: d.X(), y: d.Y(), z: d.Z() };
      } else if (st === cylVal && typeof surf.Cylinder === 'function') {
        const cyl = scope.track(surf.Cylinder());
        radius = cyl.Radius();
      }
      if (
        predicate({
          surfType: st,
          area: props.Mass(),
          cm: { x: gpCm.X(), y: gpCm.Y(), z: gpCm.Z() },
          normal,
          radius,
        })
      ) {
        refs.push(createTopoSubShapeRef(oc, shape, 'FACE', i, sourceFeatureId, `${tagPrefix}:${i}`, scope));
      }
    }
    return refs;
  } finally {
    scope.dispose();
  }
}

/**
 * 解析幾何常數與Stage 1 曲面建模特徵樹（對齊 301-2-1.stp）
 */
function buildStage1Features(
  oc: OpenCascadeInstance,
  sharedEngine?: DAGEngine,
  sharedRegistry?: ShapeRegistry
): {
  features: FeatureNode[];
  dpSpout20: SketchPlaneDefinition;
  deg: number;
  a20: number;
  botTan: { x: number; y: number };
  c100: { x: number; y: number };
  xBack: number;
} {
  const deg = Math.PI / 180;
  const a20 = 20 * deg;

  // Top profile R600 on plane-top (u=x, v=-z)
  const c600x = Math.sqrt(600 * 600 - 76 * 76) - 25;
  const xBack = c600x - 600;
  const alpha600 = Math.asin(76 / 600);

  // Inner path (Z=0): X=25, Y:0->5, R25 -> 20° line -> tip
  const botTan = { x: 50 - 25 * Math.sin(a20), y: 5 + 25 * Math.cos(a20) };
  const y104 = botTan.y + (104 - botTan.x) * Math.tan(a20);
  const botTip = { x: 104 + 25 * Math.cos(a20), y: y104 + 25 * Math.sin(a20) };
  const topTip = { x: botTip.x - 15 * Math.sin(a20), y: botTip.y + 15 * Math.cos(a20) };

  // Outer path (Z=0): x=xBack Y:0->5, R33 centered (xBack+33, 5) tangent to R1000 ending at topTip
  const c33 = { x: xBack + 33, y: 5 };
  const dx1 = topTip.x - c33.x;
  const dy1 = topTip.y - c33.y;
  const d = Math.hypot(dx1, dy1);
  const r1 = 967;
  const r2 = 1000;
  const a = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
  const h = Math.sqrt(r1 * r1 - a * a);
  const px = c33.x + (a * dx1) / d;
  const py = c33.y + (a * dy1) / d;
  const c1000 = { x: px + (h * dy1) / d, y: py - (h * dx1) / d };
  const seamPt = {
    x: c33.x + (33 * (c33.x - c1000.x)) / r1,
    y: c33.y + (33 * (c33.y - c1000.y)) / r1,
  };

  // R100 center on 20° plane
  const c100 = {
    x: botTip.x - 100 * Math.cos(a20),
    y: botTip.y - 100 * Math.sin(a20),
  };

  const dpSpout20 = makeCustomPlaneDef(
    'dp-spout-20',
    '基準面4_斜底20度',
    { x: botTan.x, y: botTan.y, z: 0 },
    { x: Math.sin(a20), y: -Math.cos(a20), z: 0 },
    { x: Math.cos(a20), y: Math.sin(a20), z: 0 }
  );

  // 1. Top sweep profile & path
  const skProfileTop = makeSketch('sk-profile-top', '草圖_頂部R600輪廓', PLANE_TOP, [
    {
      id: 'arc-r600',
      type: 'ARC',
      isConstruction: false,
      center: { x: c600x, y: 0 },
      radius: 600,
      startAngle: Math.PI - alpha600,
      endAngle: Math.PI + alpha600,
    } satisfies SketchArcEntity,
  ]);

  const angR33End = Math.atan2(seamPt.y - c33.y, seamPt.x - c33.x);
  const angR1000Start = Math.atan2(topTip.y - c1000.y, topTip.x - c1000.x);
  const angR1000End = Math.atan2(seamPt.y - c1000.y, seamPt.x - c1000.x);

  const skPathTop = makeSketch('sk-path-top', '草圖_頂部掃出路徑', PLANE_FRONT, [
    {
      id: 'l-top-vert',
      type: 'LINE',
      isConstruction: false,
      start: { x: xBack, y: 0 },
      end: { x: xBack, y: 5 },
    } satisfies SketchLineEntity,
    {
      id: 'arc-r33',
      type: 'ARC',
      isConstruction: false,
      center: c33,
      radius: 33,
      startAngle: angR33End,
      endAngle: Math.PI,
    } satisfies SketchArcEntity,
    {
      id: 'arc-r1000',
      type: 'ARC',
      isConstruction: false,
      center: c1000,
      radius: 1000,
      startAngle: angR1000Start - 0.003,
      endAngle: angR1000End,
    } satisfies SketchArcEntity,
  ]);

  const surfSweepTop: SurfaceSweepFeature = {
    id: 'surf-sweep-top',
    name: '掃出曲面_外頂殼',
    type: 'SURFACE_SWEEP',
    isVisible: true,
    isSuppressed: false,
    profileSketchId: skProfileTop.id,
    pathSketchId: skPathTop.id,
    orientationMode: 'STANDARD',
  };

  // 2. Bottom sweep profile & path
  const skProfileBot = makeSketch('sk-profile-bot', '草圖_底部X25輪廓', PLANE_TOP, [
    {
      id: 'line-x25',
      type: 'LINE',
      isConstruction: false,
      start: { x: 25, y: -76 },
      end: { x: 25, y: 76 },
    } satisfies SketchLineEntity,
  ]);

  const skPathBot = makeSketch('sk-path-bot', '草圖_底部掃出路徑', PLANE_FRONT, [
    {
      id: 'l-bot-vert',
      type: 'LINE',
      isConstruction: false,
      start: { x: 25, y: 0 },
      end: { x: 25, y: 5 },
    } satisfies SketchLineEntity,
    {
      id: 'arc-r25',
      type: 'ARC',
      isConstruction: false,
      center: { x: 50, y: 5 },
      radius: 25,
      startAngle: Math.PI / 2 + a20,
      endAngle: Math.PI,
    } satisfies SketchArcEntity,
    {
      id: 'l-bot-20deg',
      type: 'LINE',
      isConstruction: false,
      start: botTan,
      end: { x: botTip.x + 3 * Math.cos(a20), y: botTip.y + 3 * Math.sin(a20) },
    } satisfies SketchLineEntity,
  ]);

  const surfSweepBot: SurfaceSweepFeature = {
    id: 'surf-sweep-bot',
    name: '掃出曲面_內底面',
    type: 'SURFACE_SWEEP',
    isVisible: true,
    isSuppressed: false,
    profileSketchId: skProfileBot.id,
    pathSketchId: skPathBot.id,
    orientationMode: 'STANDARD',
  };

  // 3. Top side trim (R65 + Z=±25)
  const dx65 = Math.sqrt(65 * 65 - 14 * 14);
  const topR65x = -25 + dx65;
  const angTop65Base = Math.atan2(-14, -dx65); // negative angle near -pi
  const angTop65Neg = Math.atan2(14, -dx65); // positive angle near +pi
  const ext5 = 5 * deg;

  const pTopPosEnd = {
    x: topR65x + 65 * Math.cos(angTop65Base - ext5),
    y: 90 + 65 * Math.sin(angTop65Base - ext5),
  };
  const pTopNegEnd = {
    x: topR65x + 65 * Math.cos(angTop65Neg + ext5),
    y: -90 + 65 * Math.sin(angTop65Neg + ext5),
  };

  const skTrimTopSides = makeSketch('sk-trim-top-sides', '草圖_修剪頂殼兩側', PLANE_TOP, [
    {
      id: 'arc-t-pos',
      type: 'ARC',
      isConstruction: false,
      center: { x: topR65x, y: 90 },
      radius: 65,
      startAngle: angTop65Base - ext5,
      endAngle: -Math.PI / 2,
    } satisfies SketchArcEntity,
    {
      id: 'l-t-pos',
      type: 'LINE',
      isConstruction: false,
      start: { x: topR65x, y: 25 },
      end: { x: 140, y: 25 },
    } satisfies SketchLineEntity,
    {
      id: 'l-t-cap',
      type: 'LINE',
      isConstruction: false,
      start: { x: 140, y: 25 },
      end: { x: 140, y: -25 },
    } satisfies SketchLineEntity,
    {
      id: 'l-t-neg',
      type: 'LINE',
      isConstruction: false,
      start: { x: 140, y: -25 },
      end: { x: topR65x, y: -25 },
    } satisfies SketchLineEntity,
    {
      id: 'arc-t-neg',
      type: 'ARC',
      isConstruction: false,
      center: { x: topR65x, y: -90 },
      radius: 65,
      startAngle: Math.PI / 2,
      endAngle: angTop65Neg + ext5,
    } satisfies SketchArcEntity,
  ]);
  void pTopPosEnd;
  void pTopNegEnd;

  const surfTrimTopSides: SurfaceTrimFeature = {
    id: 'surf-trim-top-sides',
    name: '修剪曲面_頂殼兩側',
    type: 'SURFACE_TRIM',
    isVisible: true,
    isSuppressed: false,
    targetSurfaceFeatureId: surfSweepTop.id,
    trimToolType: 'SKETCH',
    trimToolRef: skTrimTopSides.id,
    keepSeedPoint: { x: 40, y: 50, z: 0 },
  };

  // 4. Nose trim R100 on dpSpout20
  const uC100 =
    (c100.x - dpSpout20.origin.x) * dpSpout20.xDir.x +
    (c100.y - dpSpout20.origin.y) * dpSpout20.xDir.y;

  const skTrimNoseR100 = makeSketch('sk-trim-nose-r100', '草圖_修剪嘴端R100', dpSpout20, [
    {
      id: 'arc-r100',
      type: 'ARC',
      isConstruction: false,
      center: { x: uC100, y: 0 },
      radius: 100,
      startAngle: -0.4,
      endAngle: 0.4,
    } satisfies SketchArcEntity,
  ]);

  const surfTrimTopNose: SurfaceTrimFeature = {
    id: 'surf-trim-top-nose',
    name: '修剪曲面_頂殼嘴端',
    type: 'SURFACE_TRIM',
    isVisible: true,
    isSuppressed: false,
    targetSurfaceFeatureId: surfTrimTopSides.id,
    trimToolType: 'SKETCH',
    trimToolRef: skTrimNoseR100.id,
    keepSeedPoint: { x: 40, y: 50, z: 0 },
  };

  // 5. Bottom side trim (R65 + Z=±25) + nose trim R100
  const botR65x = 25 + dx65;
  const skTrimBotSides = makeSketch('sk-trim-bot-sides', '草圖_修剪內底兩側', PLANE_TOP, [
    {
      id: 'arc-b-pos',
      type: 'ARC',
      isConstruction: false,
      center: { x: botR65x, y: 90 },
      radius: 65,
      startAngle: angTop65Base - ext5,
      endAngle: -Math.PI / 2,
    } satisfies SketchArcEntity,
    {
      id: 'l-b-pos',
      type: 'LINE',
      isConstruction: false,
      start: { x: botR65x, y: 25 },
      end: { x: 140, y: 25 },
    } satisfies SketchLineEntity,
    {
      id: 'l-b-cap',
      type: 'LINE',
      isConstruction: false,
      start: { x: 140, y: 25 },
      end: { x: 140, y: -25 },
    } satisfies SketchLineEntity,
    {
      id: 'l-b-neg',
      type: 'LINE',
      isConstruction: false,
      start: { x: 140, y: -25 },
      end: { x: botR65x, y: -25 },
    } satisfies SketchLineEntity,
    {
      id: 'arc-b-neg',
      type: 'ARC',
      isConstruction: false,
      center: { x: botR65x, y: -90 },
      radius: 65,
      startAngle: Math.PI / 2,
      endAngle: angTop65Neg + ext5,
    } satisfies SketchArcEntity,
  ]);

  const surfTrimBotSides: SurfaceTrimFeature = {
    id: 'surf-trim-bot-sides',
    name: '修剪曲面_內底兩側',
    type: 'SURFACE_TRIM',
    isVisible: true,
    isSuppressed: false,
    targetSurfaceFeatureId: surfSweepBot.id,
    trimToolType: 'SKETCH',
    trimToolRef: skTrimBotSides.id,
    keepSeedPoint: { x: 60, y: 35, z: 0 },
  };

  const surfTrimBotNose: SurfaceTrimFeature = {
    id: 'surf-trim-bot-nose',
    name: '修剪曲面_內底嘴端',
    type: 'SURFACE_TRIM',
    isVisible: true,
    isSuppressed: false,
    targetSurfaceFeatureId: surfTrimBotSides.id,
    trimToolType: 'SKETCH',
    trimToolRef: skTrimNoseR100.id,
    keepSeedPoint: { x: 60, y: 35, z: 0 },
  };

  // 6. R122 base arcs on Y=0 (plane-top: v = -z)
  const r122Dy = Math.sqrt(122 * 122 - 25 * 25); // 119.4110548
  const c122Dist = r122Dy - 76; // 43.4110548
  const alpha122 = Math.asin(25 / 122);
  const skBaseR122Pos = makeSketch('sk-base-r122-pos', '草圖_底座正Z_R122', PLANE_TOP, [
    {
      id: 'r122-pos',
      type: 'ARC',
      isConstruction: false,
      center: { x: 0, y: c122Dist }, // z = +78.5889 at apex (v = -78.5889)
      radius: 122,
      startAngle: -Math.PI / 2 - alpha122,
      endAngle: -Math.PI / 2 + alpha122,
    } satisfies SketchArcEntity,
  ]);
  const skBaseR122Neg = makeSketch('sk-base-r122-neg', '草圖_底座負Z_R122', PLANE_TOP, [
    {
      id: 'r122-neg',
      type: 'ARC',
      isConstruction: false,
      center: { x: 0, y: -c122Dist }, // z = -78.5889 at apex (v = +78.5889)
      radius: 122,
      startAngle: Math.PI / 2 - alpha122,
      endAngle: Math.PI / 2 + alpha122,
    } satisfies SketchArcEntity,
  ]);

  const preClosureFeatures: FeatureNode[] = [
    ...DEFAULT_DATUM_PLANES,
    planeDefToDatumFeature(dpSpout20),
    skProfileTop,
    skPathTop,
    surfSweepTop,
    skProfileBot,
    skPathBot,
    surfSweepBot,
    skTrimTopSides,
    surfTrimTopSides,
    skTrimNoseR100,
    surfTrimTopNose,
    skTrimBotSides,
    surfTrimBotSides,
    surfTrimBotNose,
    skBaseR122Pos,
    skBaseR122Neg,
  ];

  // Probe trimmed surfaces via DAG recompute to extract exact edge refs
  const ownsReg1 = !sharedRegistry;
  const tmpReg = sharedRegistry ?? new ShapeRegistry();
  const tmpEng = sharedEngine ?? new DAGEngine(tmpReg);
  tmpEng.recomputeDocument(buildDoc(preClosureFeatures), oc, { skipTessellation: true });
  const preErrs = tmpEng.getLastRecomputeMetadata()?.featureErrors ?? {};
  if (Object.keys(preErrs).length > 0) {
    if (ownsReg1) tmpReg.clear();
    throw new Error(`Stage1 pre-closure failed: ${JSON.stringify(preErrs)}`);
  }

  const sTopTrim = tmpReg.get(surfTrimTopNose.id)!;
  const sBotTrim = tmpReg.get(surfTrimBotNose.id)!;

  const topBottomEdge = collectEdgeRefsMatching(
    oc,
    sTopTrim,
    surfTrimTopNose.id,
    'top-y0',
    ({ p0, pm, p1 }) => Math.abs(p0.y) < 0.05 && Math.abs(pm.y) < 0.05 && Math.abs(p1.y) < 0.05
  );
  const botBottomEdge = collectEdgeRefsMatching(
    oc,
    sBotTrim,
    surfTrimBotNose.id,
    'bot-y0',
    ({ p0, pm, p1 }) => Math.abs(p0.y) < 0.05 && Math.abs(pm.y) < 0.05 && Math.abs(p1.y) < 0.05
  );

  const topNoseEdge = collectEdgeRefsMatching(
    oc,
    sTopTrim,
    surfTrimTopNose.id,
    'top-nose',
    ({ p0, pm, p1 }) => pm.x > 115 && Math.abs(pm.z) < 20 && !(Math.abs(p0.z - p1.z) < 1)
  );
  const botNoseEdge = collectEdgeRefsMatching(
    oc,
    sBotTrim,
    surfTrimBotNose.id,
    'bot-nose',
    ({ p0, pm, p1 }) => pm.x > 120 && Math.abs(pm.z) < 20 && !(Math.abs(p0.z - p1.z) < 1)
  );

  const topPosSideEdges = collectEdgeRefsMatching(
    oc,
    sTopTrim,
    surfTrimTopNose.id,
    'top-pos-z',
    ({ p0, pm, p1 }) =>
      pm.z > 20 && !(Math.abs(p0.y) < 0.05 && Math.abs(p1.y) < 0.05) && (Math.abs(p0.z - p1.z) < 1 || pm.x < 118)
  );
  const topNegSideEdges = collectEdgeRefsMatching(
    oc,
    sTopTrim,
    surfTrimTopNose.id,
    'top-neg-z',
    ({ p0, pm, p1 }) =>
      pm.z < -20 && !(Math.abs(p0.y) < 0.05 && Math.abs(p1.y) < 0.05) && (Math.abs(p0.z - p1.z) < 1 || pm.x < 118)
  );

  const botPosSideEdges = collectEdgeRefsMatching(
    oc,
    sBotTrim,
    surfTrimBotNose.id,
    'bot-pos-z',
    ({ p0, pm, p1 }) =>
      pm.z > 20 && !(Math.abs(p0.y) < 0.05 && Math.abs(p1.y) < 0.05) && (Math.abs(p0.z - p1.z) < 1 || pm.x < 120)
  );
  const botNegSideEdges = collectEdgeRefsMatching(
    oc,
    sBotTrim,
    surfTrimBotNose.id,
    'bot-neg-z',
    ({ p0, pm, p1 }) =>
      pm.z < -20 && !(Math.abs(p0.y) < 0.05 && Math.abs(p1.y) < 0.05) && (Math.abs(p0.z - p1.z) < 1 || pm.x < 120)
  );

  if (ownsReg1) tmpReg.clear();

  if (
    topBottomEdge.length !== 1 ||
    botBottomEdge.length !== 1 ||
    topNoseEdge.length < 1 ||
    botNoseEdge.length < 1
  ) {
    throw new Error(
      `Unexpected edge counts: topBot=${topBottomEdge.length}, botBot=${botBottomEdge.length}, topNose=${topNoseEdge.length}, botNose=${botNoseEdge.length}`
    );
  }

  // 7. Closure surfaces: bottom (planar), nose (ruled loft), +Z side, -Z side
  const surfBottom: SurfaceFillFeature = {
    id: 'surf-bottom',
    name: '填充曲面_底面',
    type: 'SURFACE_FILL',
    isVisible: true,
    isSuppressed: false,
    boundaries: [
      { edgeRef: topBottomEdge[0], continuity: 'C0' },
      { edgeRef: { sketchId: skBaseR122Pos.id, entityId: 'r122-pos' }, continuity: 'C0' },
      { edgeRef: botBottomEdge[0], continuity: 'C0' },
      { edgeRef: { sketchId: skBaseR122Neg.id, entityId: 'r122-neg' }, continuity: 'C0' },
    ],
  };

  const surfNose: SurfaceLoftFeature = {
    id: 'surf-nose',
    name: '放樣曲面_嘴端封口',
    type: 'SURFACE_LOFT',
    sections: [
      { refType: 'EDGE_CHAIN', edgeRefs: topNoseEdge },
      { refType: 'EDGE_CHAIN', edgeRefs: botNoseEdge },
    ],
    isVisible: true,
    isSuppressed: false,
    isRuled: true,
  };

  // Probe surfNose corner edges + compute Coons interior passingPoints from boundary curves (no ground truth peeking)
  const tmpReg2 = sharedRegistry ?? new ShapeRegistry();
  const tmpEng2 = sharedEngine ?? new DAGEngine(tmpReg2);
  tmpEng2.recomputeDocument(buildDoc([...preClosureFeatures, surfBottom, surfNose]), oc, { skipTessellation: true });
  const sNose = tmpReg2.get(surfNose.id)!;
  const nosePosEdge = collectEdgeRefsMatching(
    oc,
    sNose,
    surfNose.id,
    'nose-pos-z',
    ({ pm }) => pm.z > 24
  );
  const noseNegEdge = collectEdgeRefsMatching(
    oc,
    sNose,
    surfNose.id,
    'nose-neg-z',
    ({ pm }) => pm.z < -24
  );

  // Sample ordered point chain along a list of edges from startPt to endPt
  const sampleOrderedChain = (
    edgeShapes: TopoDS_Shape[],
    startTarget: { x: number; y: number; z: number },
    numOut: number
  ): Array<{ x: number; y: number; z: number }> => {
    const scope = new OCCTScope();
    try {
      const segs: Array<Array<{ x: number; y: number; z: number }>> = [];
      for (const sh of edgeShapes) {
        const edge = scope.track(oc.TopoDS.Edge_1(sh));
        const ca = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const f = ca.FirstParameter();
        const l = ca.LastParameter();
        const pts: Array<{ x: number; y: number; z: number }> = [];
        for (let k = 0; k <= 16; k++) {
          const p = scope.track(ca.Value(f + ((l - f) * k) / 16));
          pts.push({ x: p.X(), y: p.Y(), z: p.Z() });
        }
        segs.push(pts);
      }
      const ordered: Array<{ x: number; y: number; z: number }> = [];
      let cur = startTarget;
      const used = new Array<boolean>(segs.length).fill(false);
      for (let step = 0; step < segs.length; step++) {
        let bestIdx = -1;
        let bestRev = false;
        let bestD = Infinity;
        for (let i = 0; i < segs.length; i++) {
          if (used[i]) continue;
          const s = segs[i];
          const d0 = Math.hypot(s[0].x - cur.x, s[0].y - cur.y, s[0].z - cur.z);
          const d1 = Math.hypot(s[s.length - 1].x - cur.x, s[s.length - 1].y - cur.y, s[s.length - 1].z - cur.z);
          if (d0 < bestD) { bestD = d0; bestIdx = i; bestRev = false; }
          if (d1 < bestD) { bestD = d1; bestIdx = i; bestRev = true; }
        }
        used[bestIdx] = true;
        const chosen = bestRev ? [...segs[bestIdx]].reverse() : segs[bestIdx];
        if (ordered.length > 0) chosen.shift();
        ordered.push(...chosen);
        cur = ordered[ordered.length - 1];
      }
      // Resample by arc length at numOut uniform parameters
      const cum: number[] = [0];
      for (let i = 1; i < ordered.length; i++) {
        cum.push(
          cum[i - 1] +
            Math.hypot(
              ordered[i].x - ordered[i - 1].x,
              ordered[i].y - ordered[i - 1].y,
              ordered[i].z - ordered[i - 1].z
            )
        );
      }
      const total = cum[cum.length - 1];
      const resampled: Array<{ x: number; y: number; z: number }> = [];
      for (let m = 0; m < numOut; m++) {
        const target = (total * m) / (numOut - 1);
        let j = 0;
        while (j + 2 < cum.length && cum[j + 1] < target) j++;
        const len = Math.max(1e-9, cum[j + 1] - cum[j]);
        const t = Math.min(1, Math.max(0, (target - cum[j]) / len));
        resampled.push({
          x: ordered[j].x + t * (ordered[j + 1].x - ordered[j].x),
          y: ordered[j].y + t * (ordered[j + 1].y - ordered[j].y),
          z: ordered[j].z + t * (ordered[j + 1].z - ordered[j].z),
        });
      }
      return resampled;
    } finally {
      scope.dispose();
    }
  };

  const buildCoonsPassingPoints = (zSign: 1 | -1) => {
    const scope = new OCCTScope();
    try {
      const topPool = buildSubShapeIndex(oc, tmpReg2.get(surfTrimTopNose.id)!, scope);
      const botPool = buildSubShapeIndex(oc, tmpReg2.get(surfTrimBotNose.id)!, scope);
      const nosePool = buildSubShapeIndex(oc, sNose, scope);
      const topEdges = (zSign > 0 ? topPosSideEdges : topNegSideEdges).map((r) =>
        getSubShape(oc, topPool, 'EDGE', r.localIndex)
      );
      const botEdges = (zSign > 0 ? botPosSideEdges : botNegSideEdges).map((r) =>
        getSubShape(oc, botPool, 'EDGE', r.localIndex)
      );
      const nEdges = (zSign > 0 ? nosePosEdge : noseNegEdge).map((r) =>
        getSubShape(oc, nosePool, 'EDGE', r.localIndex)
      );

      const N = 11;
      const topPts = sampleOrderedChain(topEdges, { x: -25, y: 0, z: zSign * 76 }, N);
      const botPts = sampleOrderedChain(botEdges, { x: 25, y: 0, z: zSign * 76 }, N);
      const nosePts = sampleOrderedChain(nEdges, topPts[N - 1], N);

      // R122 arc points from (-25, 0, zSign*76) to (25, 0, zSign*76)
      const r122Pts: Array<{ x: number; y: number; z: number }> = [];
      for (let m = 0; m < N; m++) {
        const ang =
          zSign > 0
            ? -Math.PI / 2 - alpha122 + (2 * alpha122 * m) / (N - 1)
            : Math.PI / 2 - alpha122 + (2 * alpha122 * m) / (N - 1);
        const u = 122 * Math.cos(ang);
        const v = (zSign > 0 ? c122Dist : -c122Dist) + 122 * Math.sin(ang);
        r122Pts.push({ x: u, y: 0, z: -v });
      }
      // Ensure r122Pts starts at (-25, 0, zSign*76)
      if (r122Pts[0].x > 0) r122Pts.reverse();

      const c00 = topPts[0];
      const c10 = topPts[N - 1];
      const c01 = botPts[0];
      const c11 = botPts[N - 1];

      const passing: Array<{ coords: { x: number; y: number; z: number } }> = [];
      for (const iu of [1, 3, 5, 7, 9]) {
        const u = iu / (N - 1);
        for (const iv of [1, 3, 5, 7, 9]) {
          const v = iv / (N - 1);
          const Tu = topPts[iu];
          const Bu = botPts[iu];
          const Rv = r122Pts[iv];
          const Nv = nosePts[iv];
          const x =
            (1 - v) * Tu.x + v * Bu.x + (1 - u) * Rv.x + u * Nv.x -
            ((1 - u) * (1 - v) * c00.x + u * (1 - v) * c10.x + (1 - u) * v * c01.x + u * v * c11.x);
          const y =
            (1 - v) * Tu.y + v * Bu.y + (1 - u) * Rv.y + u * Nv.y -
            ((1 - u) * (1 - v) * c00.y + u * (1 - v) * c10.y + (1 - u) * v * c01.y + u * v * c11.y);
          const z =
            (1 - v) * Tu.z + v * Bu.z + (1 - u) * Rv.z + u * Nv.z -
            ((1 - u) * (1 - v) * c00.z + u * (1 - v) * c10.z + (1 - u) * v * c01.z + u * v * c11.z);
          passing.push({ coords: { x, y, z } });
        }
      }
      return passing;
    } finally {
      scope.dispose();
    }
  };

  const posPassing = buildCoonsPassingPoints(1);
  const negPassing = buildCoonsPassingPoints(-1);
  if (ownsReg1) tmpReg2.clear();

  const surfSidePos: SurfaceFillFeature = {
    id: 'surf-side-pos',
    name: '填充曲面_右側翼',
    type: 'SURFACE_FILL',
    isVisible: true,
    isSuppressed: false,
    boundaries: [
      ...topPosSideEdges.map((edgeRef) => ({ edgeRef, continuity: 'C0' as const })),
      ...nosePosEdge.map((edgeRef) => ({ edgeRef, continuity: 'C0' as const })),
      ...botPosSideEdges.map((edgeRef) => ({ edgeRef, continuity: 'C0' as const })),
      { edgeRef: { sketchId: skBaseR122Pos.id, entityId: 'r122-pos' }, continuity: 'C0' },
    ],
    passingPoints: posPassing,
  };

  const surfSideNeg: SurfaceFillFeature = {
    id: 'surf-side-neg',
    name: '填充曲面_左側翼',
    type: 'SURFACE_FILL',
    isVisible: true,
    isSuppressed: false,
    boundaries: [
      ...topNegSideEdges.map((edgeRef) => ({ edgeRef, continuity: 'C0' as const })),
      ...noseNegEdge.map((edgeRef) => ({ edgeRef, continuity: 'C0' as const })),
      ...botNegSideEdges.map((edgeRef) => ({ edgeRef, continuity: 'C0' as const })),
      { edgeRef: { sketchId: skBaseR122Neg.id, entityId: 'r122-neg' }, continuity: 'C0' },
    ],
    passingPoints: negPassing,
  };

  const sewSolid: SurfaceSewFeature = {
    id: 'sew-solid',
    name: '縫合轉實體_主外殼',
    type: 'SURFACE_SEW',
    isVisible: true,
    isSuppressed: false,
    surfaceFeatureIds: [
      surfTrimTopNose.id,
      surfTrimBotNose.id,
      surfBottom.id,
      surfNose.id,
      surfSidePos.id,
      surfSideNeg.id,
    ],
    tolerance: 1e-2,
    tryFormSolid: true,
    mergeSolids: false,
  };

  return {
    features: [
      ...preClosureFeatures,
      surfBottom,
      surfNose,
      surfSidePos,
      surfSideNeg,
      sewSolid,
    ],
    dpSpout20,
    deg,
    a20,
    botTan,
    c100,
    xBack,
  };
}

async function buildStage2Features(
  oc: OpenCascadeInstance,
  s1: ReturnType<typeof buildStage1Features>,
  sharedEngine?: DAGEngine,
  sharedRegistry?: ShapeRegistry
): Promise<FeatureNode[]> {
  const ownsReg2 = !sharedRegistry;
  const tmpReg = sharedRegistry ?? new ShapeRegistry();
  const tmpEng = sharedEngine ?? new DAGEngine(tmpReg);
  tmpEng.recomputeDocument(buildDoc(s1.features), oc, { skipTessellation: true });
  await new Promise((r) => setTimeout(r, 0));
  const s1Solid = tmpReg.get('sew-solid')!;
  const noseEdges = collectEdgeRefsMatching(
    oc,
    s1Solid,
    'sew-solid',
    'nose-r15',
    ({ p0, pm, p1 }) =>
      pm.x > 118 && Math.abs(Math.abs(pm.z) - 25) < 0.5 && Math.hypot(p1.x - p0.x, p1.y - p0.y) > 5
  );
  if (ownsReg2) tmpReg.clear();
  if (noseEdges.length !== 2) {
    throw new Error(`Expected 2 nose corner edges for R15 fillet, got ${noseEdges.length}`);
  }

  const filletNoseR15: FilletFeature = {
    id: 'fillet-nose-r15',
    name: '圓角1_嘴端R15',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    mode: 'CONSTANT',
    radius: 15,
    targetEdges: noseEdges,
    tangentPropagation: false,
  };

  const tmpReg2 = sharedRegistry ?? new ShapeRegistry();
  const tmpEng2 = sharedEngine ?? new DAGEngine(tmpReg2);
  tmpEng2.recomputeDocument(buildDoc([...s1.features, filletNoseR15]), oc, { skipTessellation: true });
  await new Promise((r) => setTimeout(r, 0));
  const preShellErrs = tmpEng2.getLastRecomputeMetadata()?.featureErrors ?? {};
  if (Object.keys(preShellErrs).length > 0) {
    if (ownsReg2) tmpReg2.clear();
    throw new Error(`fillet-nose-r15 failed: ${JSON.stringify(preShellErrs)}`);
  }
  const sFillet = tmpReg2.get('fillet-nose-r15')!;

  const planeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
  const cylVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) ?? -1;

  // 4 個特殊厚面 (5 mm)：底面(Y=0)、前直壁(X=25)、R25 圓柱、20° 底斜面
  const specialFaces = collectFaceRefsMatching(
    oc,
    sFillet,
    'fillet-nose-r15',
    'shell-5mm',
    ({ surfType, normal, cm, radius }) => {
      const isBottomY0 =
        surfType === planeVal && normal !== undefined && Math.abs(normal.y) > 0.99 && Math.abs(cm.y) < 0.1;
      const isFrontX25 =
        surfType === planeVal && normal !== undefined && Math.abs(normal.x) > 0.99 && Math.abs(cm.x - 25) < 0.1;
      const isR25Cyl = surfType === cylVal && radius !== undefined && Math.abs(radius - 25) < 0.2;
      const is20DegSlope =
        surfType === planeVal &&
        normal !== undefined &&
        Math.abs(Math.abs(normal.x) - Math.sin(s1.a20)) < 0.02 &&
        Math.abs(Math.abs(normal.y) - Math.cos(s1.a20)) < 0.02 &&
        cm.x > 40;
      return isBottomY0 || isFrontX25 || isR25Cyl || is20DegSlope;
    }
  );
  if (ownsReg2) tmpReg2.clear();

  if (specialFaces.length !== 4) {
    throw new Error(`Expected 4 special 5mm shell faces, got ${specialFaces.length}`);
  }

  const shell35: ThickSolidFeature = {
    id: 'shell-3-5',
    name: '薄殼1_3mm與5mm',
    type: 'THICK_SOLID',
    isVisible: true,
    isSuppressed: false,
    thickness: 3,
    isOutward: false,
    openingFaces: [],
    faceThicknessOverrides: [
      {
        id: 'ov-5mm',
        thickness: 5,
        faces: specialFaces,
      },
    ],
  };

  return [...s1.features, filletNoseR15, shell35];
}

function buildStage3Features(
  s1: ReturnType<typeof buildStage1Features>,
  s2Features: FeatureNode[]
): { features: FeatureNode[]; dpValveTop: SketchPlaneDefinition } {
  const xValveTop = 82 * Math.tan(s1.a20);
  const dpValveTop = makeCustomPlaneDef(
    'dp-valve-top',
    '基準面5_閥座70度',
    { x: xValveTop, y: 82, z: 0 },
    { x: Math.sin(s1.a20), y: Math.cos(s1.a20), z: 0 },
    { x: Math.cos(s1.a20), y: -Math.sin(s1.a20), z: 0 }
  );

  // 1. Ø51 (R25.5) downward to 1.5 mm inside surf-trim-top-nose (mid-wall of 3mm top shell, spans both R1000 and R33)
  const skValveOd = makeSketch('sk-valve-od', '草圖_閥座外徑51', dpValveTop, [
    {
      id: 'c-valve-51',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 25.5,
    } satisfies SketchCircleEntity,
  ]);

  const padValveOd: PadFeature = {
    id: 'pad-valve-od',
    name: '伸長填料_閥座51',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: skValveOd.id,
    depth: 45,
    isSymmetric: false,
    isReversed: true,
    mergeSolids: true,
    endCondition: 'OFFSET_FROM_SURFACE',
    targetSurfaceFeatureId: 'surf-trim-top-nose',
    surfaceOffset: 1.5,
    surfaceOffsetMode: 'TRANSLATE',
    reverseSurfaceOffset: false,
    autoExtendSurface: false,
  };

  // 2. Ø47 (R23.5) depth 24 counterbore
  const skValveCbore = makeSketch('sk-valve-cbore', '草圖_閥座沉孔47', dpValveTop, [
    {
      id: 'c-valve-47',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 23.5,
    } satisfies SketchCircleEntity,
  ]);

  const pocketValveCbore: PocketFeature = {
    id: 'pocket-valve-cbore',
    name: '伸長除料_閥座孔47',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: skValveCbore.id,
    depth: 24,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  // 3. Ø38 (R19) + 4 symmetric 10x42 keyway notches, depth 60 into cavity
  const cNotch = Math.sqrt(19 * 19 - 5 * 5); // 18.33030278
  const beta = Math.asin(5 / 19);
  const rotPt = (x: number, y: number, ang: number) => ({
    x: x * Math.cos(ang) - y * Math.sin(ang),
    y: x * Math.sin(ang) + y * Math.cos(ang),
  });
  const keywayEntities: SketchEntity[] = [];
  for (let k = 0; k < 4; k++) {
    const theta = (k * Math.PI) / 2;
    const nextTheta = ((k + 1) * Math.PI) / 2;
    const pA = rotPt(cNotch, -5, theta);
    const pB = rotPt(21, -5, theta);
    const pC = rotPt(21, 5, theta);
    const pD = rotPt(cNotch, 5, theta);
    keywayEntities.push(
      { id: `kw-l1-${k}`, type: 'LINE', isConstruction: false, start: pA, end: pB } satisfies SketchLineEntity,
      { id: `kw-l2-${k}`, type: 'LINE', isConstruction: false, start: pB, end: pC } satisfies SketchLineEntity,
      { id: `kw-l3-${k}`, type: 'LINE', isConstruction: false, start: pC, end: pD } satisfies SketchLineEntity,
      {
        id: `kw-arc-${k}`,
        type: 'ARC',
        isConstruction: false,
        center: { x: 0, y: 0 },
        radius: 19,
        startAngle: theta + beta,
        endAngle: nextTheta - beta,
      } satisfies SketchArcEntity
    );
  }
  const skValveKeyway = makeSketch('sk-valve-keyway', '草圖_閥座鍵槽孔38', dpValveTop, keywayEntities);

  const pocketValveKeyway: PocketFeature = {
    id: 'pocket-valve-keyway',
    name: '伸長除料_閥座鍵槽38',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: skValveKeyway.id,
    depth: 65,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
    endCondition: 'OFFSET_FROM_SURFACE',
    targetSurfaceFeatureId: 'surf-trim-top-nose',
    surfaceOffset: 4.5,
    surfaceOffsetMode: 'TRANSLATE',
    reverseSurfaceOffset: false,
    autoExtendSurface: false,
  };

  return {
    features: [
      ...s2Features,
      planeDefToDatumFeature(dpValveTop),
      skValveOd,
      padValveOd,
      skValveCbore,
      pocketValveCbore,
      skValveKeyway,
      pocketValveKeyway,
    ],
    dpValveTop,
  };
}

async function buildStage4Features(
  oc: OpenCascadeInstance,
  s1: ReturnType<typeof buildStage1Features>,
  s3: ReturnType<typeof buildStage3Features>,
  sharedEngine?: DAGEngine,
  sharedRegistry?: ShapeRegistry
): Promise<FeatureNode[]> {
  const a10 = 10 * s1.deg;
  const xAtY5 = -17 - 5 * Math.tan(a10); // -17.8816349
  const n10 = { x: -Math.sin(a10), y: Math.cos(a10), z: 0 };
  const dpBoss10 = makeCustomPlaneDef(
    'dp-boss-10',
    '基準面6_10度螺絲柱',
    { x: xAtY5 - 2 * n10.x, y: 5 - 2 * n10.y, z: 0 },
    n10,
    { x: Math.cos(a10), y: Math.sin(a10), z: 0 }
  );

  // Inner R7 boss: D-shape (semicircle R7 on +u side + tangents Z=±7 back to u=-11.5)
  const skBossR7 = makeSketch('sk-boss-r7', '草圖_10度內凸台R7', dpBoss10, [
    {
      id: 'boss-arc-r7',
      type: 'ARC',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 7,
      startAngle: -Math.PI / 2,
      endAngle: Math.PI / 2,
    } satisfies SketchArcEntity,
    {
      id: 'boss-l-top',
      type: 'LINE',
      isConstruction: false,
      start: { x: 0, y: 7 },
      end: { x: -11.5, y: 7 },
    } satisfies SketchLineEntity,
    {
      id: 'boss-l-back',
      type: 'LINE',
      isConstruction: false,
      start: { x: -11.5, y: 7 },
      end: { x: -11.5, y: -7 },
    } satisfies SketchLineEntity,
    {
      id: 'boss-l-bot',
      type: 'LINE',
      isConstruction: false,
      start: { x: -11.5, y: -7 },
      end: { x: 0, y: -7 },
    } satisfies SketchLineEntity,
  ]);

  const isValveRootPm = (pm: { x: number; y: number; z: number }): boolean => {
    const dxV = pm.x - 29.8456;
    const dyV = pm.y - 82;
    const dzV = pm.z;
    const axX = -Math.sin(s1.a20);
    const axY = -Math.cos(s1.a20);
    const tAx = dxV * axX + dyV * axY;
    const perpV = Math.hypot(dxV - tAx * axX, dyV - tAx * axY, dzV);
    return Math.abs(perpV - 25.5) < 0.4 && tAx > 5 && tAx < 65;
  };

  // Probe Stage 3 -> preR3 -> fillet-outer-r3 incrementally using a single DAGEngine instance
  const ownsReg4 = !sharedRegistry;
  const tmpRegR3 = sharedRegistry ?? new ShapeRegistry();
  const tmpEngR3 = sharedEngine ?? new DAGEngine(tmpRegR3);
  tmpEngR3.recomputeDocument(buildDoc(s3.features), oc, { skipTessellation: true });
  await new Promise((r) => setTimeout(r, 0));
  const s3Solid = tmpRegR3.get('pocket-valve-keyway')!;
  const cylVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) ?? -1;
  const bsplineVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface) ?? -1;
  const offsetSurfVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_OffsetSurface);
  const revVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_SurfaceOfRevolution) ?? -1;
  const outerBackFaces = collectFaceRefsMatching(
    oc,
    s3Solid,
    'pocket-valve-keyway',
    'outer-back-wall',
    ({ surfType, cm }) => {
      const isOuterR33 =
        (surfType === revVal || surfType === bsplineVal || surfType === offsetSurfVal) &&
        cm.x < -21.5 &&
        cm.x > -25.5 &&
        Math.abs(cm.z) < 5;
      const isOuterR600 =
        surfType === cylVal &&
        cm.x < -25.0 &&
        cm.y > 0.5 &&
        cm.y < 4.5 &&
        Math.abs(cm.z) < 5;
      return isOuterR33 || isOuterR600;
    }
  );
  if (outerBackFaces.length !== 2) {
    if (ownsReg4) tmpRegR3.clear();
    throw new Error(`Expected 2 outer back faces (R33 + R600), got ${outerBackFaces.length}`);
  }

  // Build unmerged boss solid -> trim outer protrusion against -1.5mm-inset continuous back wall -> fuse
  const padBossR7Raw: PadFeature = {
    id: 'pad-boss-r7-raw',
    name: '伸長填料_內凸台原體',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: skBossR7.id,
    depth: 34,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: false,
  };

  const surfOffsetBackWall: SurfaceOffsetFeature = {
    id: 'surf-offset-back-wall',
    name: '偏移曲面_背壁內縮1.5mm',
    type: 'SURFACE_OFFSET',
    isVisible: false,
    isSuppressed: false,
    targetFaces: outerBackFaces,
    offsetDistance: 1.5,
    isReversed: true,
  };

  const cutBossByWall: CutWithSurfaceFeature = {
    id: 'cut-boss-by-wall',
    name: '曲面切除_裁切凸台',
    type: 'CUT_WITH_SURFACE',
    isVisible: true,
    isSuppressed: false,
    targetSolidFeatureId: padBossR7Raw.id,
    surfaceFeatureId: surfOffsetBackWall.id,
    isReversed: false,
    autoExtendSurface: true,
  };

  const fuseBoss: BooleanFeature = {
    id: 'fuse-boss-r7',
    name: '布林聯集_內凸台',
    type: 'BOOLEAN',
    isVisible: true,
    isSuppressed: false,
    operation: 'FUSE',
    targetBodyFeatureId: 'pocket-valve-keyway',
    toolBodyFeatureIds: [cutBossByWall.id],
    simplifyResult: true,
  };

  // Ø6 (R3) inclined hole through bottom, boss, and R33 back wall
  const skHoleD6 = makeSketch('sk-hole-d6', '草圖_10度斜孔6', dpBoss10, [
    {
      id: 'c-hole-6',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 0 },
      radius: 3,
    } satisfies SketchCircleEntity,
  ]);

  const pocketHoleD6: PocketFeature = {
    id: 'pocket-hole-d6',
    name: '伸長除料_斜孔6',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: skHoleD6.id,
    depth: 70,
    isThroughAll: false,
    isSymmetric: true,
    isReversed: false,
  };

  // 2 x Ø25.4 (R12.7) mounting holes at (0, 0, ±51) on plane-top (u=x, v=-z)
  const skHolesD254 = makeSketch('sk-holes-d254', '草圖_底座安裝孔25.4', PLANE_TOP, [
    {
      id: 'c-mount-pos',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: 51 },
      radius: 12.7,
    } satisfies SketchCircleEntity,
    {
      id: 'c-mount-neg',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: 0, y: -51 },
      radius: 12.7,
    } satisfies SketchCircleEntity,
  ]);

  const pocketHolesD254: PocketFeature = {
    id: 'pocket-holes-d254',
    name: '伸長除料_底座安裝孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: skHolesD254.id,
    depth: 8,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: false,
  };

  // Ø19.05 (R9.525) spout outlet at X=104 on dpSpout20
  const y104 = s1.botTan.y + (104 - s1.botTan.x) * Math.tan(s1.a20);
  const u104 =
    (104 - s1.dpSpout20.origin.x) * s1.dpSpout20.xDir.x +
    (y104 - s1.dpSpout20.origin.y) * s1.dpSpout20.xDir.y;

  const skHoleSpout = makeSketch('sk-hole-spout', '草圖_出水孔19.05', s1.dpSpout20, [
    {
      id: 'c-spout-1905',
      type: 'CIRCLE',
      isConstruction: false,
      center: { x: u104, y: 0 },
      radius: 9.525,
    } satisfies SketchCircleEntity,
  ]);

  const pocketHoleSpout: PocketFeature = {
    id: 'pocket-hole-spout',
    name: '伸長除料_出水孔',
    type: 'POCKET',
    isVisible: true,
    isSuppressed: false,
    sketchId: skHoleSpout.id,
    depth: 8,
    isThroughAll: false,
    isSymmetric: false,
    isReversed: true,
  };

  const preR3Features: FeatureNode[] = [
    ...s3.features,
    planeDefToDatumFeature(dpBoss10),
    skBossR7,
    padBossR7Raw,
    surfOffsetBackWall,
    cutBossByWall,
    fuseBoss,
    skHoleD6,
    pocketHoleD6,
    skHolesD254,
    pocketHolesD254,
    skHoleSpout,
    pocketHoleSpout,
  ];

  // Probe pre-R3 incrementally on the same tmpEngR3 instance (skips re-running s3.features)
  tmpEngR3.recomputeDocument(buildDoc(preR3Features), oc, { skipTessellation: true });
  await new Promise((r) => setTimeout(r, 0));
  const preR3Errs = tmpEngR3.getLastRecomputeMetadata()?.featureErrors ?? {};
  if (Object.keys(preR3Errs).length > 0) {
    if (ownsReg4) tmpRegR3.clear();
    throw new Error(`Stage4 pre-R3 failed: ${JSON.stringify(preR3Errs)}`);
  }
  const sPreR3 = tmpRegR3.get('pocket-hole-spout')!;

  const sFilletPreR3 = tmpRegR3.get('fillet-nose-r15')!;

  // Identify sharp outer perimeter edges cleanly using outer hull ON-classifier (exclude Ø51 valve root for step 1)
  const hullClsScope = new OCCTScope();
  const ClsCtor = oc.BRepClass3d_SolidClassifier_2!;
  const hullCls = hullClsScope.track(new ClsCtor(sFilletPreR3));
  const onVal = getOcctEnumToken(oc.TopAbs_State!.TopAbs_ON);
  let outerR3Edges: TopoSubShapeRef[];
  try {
    outerR3Edges = collectEdgeRefsMatching(
      oc,
      sPreR3,
      'pocket-hole-spout',
      'outer-perim-r3',
      ({ p0, pm, p1, radius }) => {
        if (Math.abs(p0.y) < 0.05 && Math.abs(pm.y) < 0.05 && Math.abs(p1.y) < 0.05) return false;
        if (isValveRootPm(pm)) return false;
        const dxV = pm.x - 29.8456;
        const dyV = pm.y - 82;
        const dzV = pm.z;
        const axX = -Math.sin(s1.a20);
        const axY = -Math.cos(s1.a20);
        const tAx = dxV * axX + dyV * axY;
        const perpV = Math.hypot(dxV - tAx * axX, dyV - tAx * axY, dzV);
        if (perpV < 25.8 && pm.y > 45 && pm.x > -15 && pm.x < 55) return false;
        if (radius !== undefined && Math.abs(radius - 3) < 0.3) return false;
        if (Math.abs(pm.z) <= 3.5 && pm.x < -12 && pm.x > -27 && pm.y > 22 && pm.y < 33) return false;
        if (radius !== undefined && Math.abs(radius - 12.7) < 0.3) return false;
        if (radius !== undefined && Math.abs(radius - 9.525) < 0.3) return false;
        if (Math.hypot(pm.x - 104, pm.z) < 10.2 && pm.y > 45 && pm.y < 60) return false;
        const pTest = hullClsScope.track(new oc.gp_Pnt_3(pm.x, pm.y, pm.z));
        hullCls.Perform(pTest, 0.05);
        return getOcctEnumToken(hullCls.State()) === onVal;
      }
    );
  } finally {
    hullClsScope.dispose();
  }
  // Exclude tangent seams (e.g., nose R15 vertical edges) by checking dihedral angle across adjacent faces
  const sharpOuterR3Edges = (() => {
    const sc = new OCCTScope();
    try {
      const pool = buildSubShapeIndex(oc, sPreR3, sc);
      const edgeKey = (edge: ReturnType<typeof oc.TopoDS.Edge_1>): string => {
        const ca = sc.track(new oc.BRepAdaptor_Curve_2(edge));
        const t0 = ca.FirstParameter();
        const t1 = ca.LastParameter();
        const p0 = sc.track(ca.Value(t0));
        const pm = sc.track(ca.Value(0.5 * (t0 + t1)));
        const p1 = sc.track(ca.Value(t1));
        const eA = `${p0.X().toFixed(2)},${p0.Y().toFixed(2)},${p0.Z().toFixed(2)}`;
        const eB = `${p1.X().toFixed(2)},${p1.Y().toFixed(2)},${p1.Z().toFixed(2)}`;
        return `${pm.X().toFixed(2)},${pm.Y().toFixed(2)},${pm.Z().toFixed(2)}|${eA < eB ? `${eA}|${eB}` : `${eB}|${eA}`}`;
      };

      const edgeToFaces = new Map<string, Array<ReturnType<typeof oc.TopoDS.Face_1>>>();
      const fe = sc.track(
        new oc.TopExp_Explorer_2(sPreR3, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (fe.More()) {
        const f = sc.track(oc.TopoDS.Face_1(fe.Current()));
        const ee = sc.track(
          new oc.TopExp_Explorer_2(f, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
        );
        while (ee.More()) {
          const e = sc.track(oc.TopoDS.Edge_1(ee.Current()));
          const k = edgeKey(e);
          const list = edgeToFaces.get(k);
          if (list) list.push(f);
          else edgeToFaces.set(k, [f]);
          ee.Next();
        }
        fe.Next();
      }

      const faceNormNear = (
        face: ReturnType<typeof oc.TopoDS.Face_1>,
        tx: number,
        ty: number,
        tz: number
      ): [number, number, number] | null => {
        const sf = sc.track(new oc.BRepAdaptor_Surface_2(face, true));
        if (
          typeof sf.FirstUParameter !== 'function' ||
          typeof sf.LastUParameter !== 'function' ||
          typeof sf.FirstVParameter !== 'function' ||
          typeof sf.LastVParameter !== 'function' ||
          typeof sf.Value !== 'function' ||
          typeof sf.D1 !== 'function'
        ) {
          return null;
        }
        let u0 = sf.FirstUParameter(), u1 = sf.LastUParameter();
        let v0 = sf.FirstVParameter(), v1 = sf.LastVParameter();
        if (!Number.isFinite(u0) || !Number.isFinite(u1) || u1 - u0 > 2000) { u0 = -200; u1 = 200; }
        if (!Number.isFinite(v0) || !Number.isFinite(v1) || v1 - v0 > 2000) { v0 = -200; v1 = 200; }
        let bestU = 0.5 * (u0 + u1), bestV = 0.5 * (v0 + v1), bestD2 = Infinity;
        for (let iter = 0; iter < 2; iter++) {
          const steps = iter === 0 ? 10 : 6;
          const uLo = iter === 0 ? u0 : Math.max(u0, bestU - (u1 - u0) * 0.15);
          const uHi = iter === 0 ? u1 : Math.min(u1, bestU + (u1 - u0) * 0.15);
          const vLo = iter === 0 ? v0 : Math.max(v0, bestV - (v1 - v0) * 0.15);
          const vHi = iter === 0 ? v1 : Math.min(v1, bestV + (v1 - v0) * 0.15);
          for (let iu = 0; iu <= steps; iu++) {
            const u = uLo + ((uHi - uLo) * iu) / steps;
            for (let iv = 0; iv <= steps; iv++) {
              const v = vLo + ((vHi - vLo) * iv) / steps;
              const p = sc.track(sf.Value(u, v));
              const d2 = (p.X() - tx) ** 2 + (p.Y() - ty) ** 2 + (p.Z() - tz) ** 2;
              if (d2 < bestD2) {
                bestD2 = d2;
                bestU = u;
                bestV = v;
              }
            }
          }
        }
        const p = sc.track(new oc.gp_Pnt_1());
        const d1u = sc.track(new oc.gp_Vec_1());
        const d1v = sc.track(new oc.gp_Vec_1());
        sf.D1(bestU, bestV, p, d1u, d1v);
        const cx = d1u.Y() * d1v.Z() - d1u.Z() * d1v.Y();
        const cy = d1u.Z() * d1v.X() - d1u.X() * d1v.Z();
        const cz = d1u.X() * d1v.Y() - d1u.Y() * d1v.X();
        const mag = Math.hypot(cx, cy, cz);
        if (mag < 1e-9) return null;
        return [cx / mag, cy / mag, cz / mag];
      };

      return outerR3Edges.filter((ref) => {
        const idx = ref.localIndex ?? -1;
        if (idx < 0 || idx >= pool.edges.length) return false;
        const edge = sc.track(oc.TopoDS.Edge_1(getSubShape(oc, pool, 'EDGE', idx)));
        const k = edgeKey(edge);
        const adj = edgeToFaces.get(k);
        if (!adj || adj.length !== 2) return true;
        const ca = sc.track(new oc.BRepAdaptor_Curve_2(edge));
        const gpMid = sc.track(ca.Value(0.5 * (ca.FirstParameter() + ca.LastParameter())));
        const nA = faceNormNear(adj[0], gpMid.X(), gpMid.Y(), gpMid.Z());
        const nB = faceNormNear(adj[1], gpMid.X(), gpMid.Y(), gpMid.Z());
        if (!nA || !nB) return true;
        const dot = Math.abs(nA[0] * nB[0] + nA[1] * nB[1] + nA[2] * nB[2]);
        return dot < 0.985;
      });
    } finally {
      sc.dispose();
    }
  })();

  const filletOuterR3: FilletFeature = {
    id: 'fillet-outer-r3',
    name: '圓角2_外觀外框R3',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    mode: 'CONSTANT',
    radius: 3,
    targetEdges: sharpOuterR3Edges,
    tangentPropagation: false,
  };

  // Collect Ø51 valve root edges incrementally after fillet-outer-r3
  tmpEngR3.recomputeDocument(buildDoc([...preR3Features, filletOuterR3]), oc, { skipTessellation: true });
  await new Promise((r) => setTimeout(r, 0));
  const perimErrs = tmpEngR3.getLastRecomputeMetadata()?.featureErrors ?? {};
  if (Object.keys(perimErrs).length > 0) {
    if (ownsReg4) tmpRegR3.clear();
    throw new Error(`Stage4 fillet-outer-r3 failed: ${JSON.stringify(perimErrs)}`);
  }
  const sAfterPerim = tmpRegR3.get(filletOuterR3.id)!;
  const valveRootEdges = collectEdgeRefsMatching(
    oc,
    sAfterPerim,
    filletOuterR3.id,
    'valve-root-r3',
    ({ pm }) => isValveRootPm(pm)
  );
  if (ownsReg4) tmpRegR3.clear();

  const filletValveR3: FilletFeature = {
    id: 'fillet-valve-r3',
    name: '圓角3_閥座根部R3',
    type: 'FILLET',
    isVisible: true,
    isSuppressed: false,
    mode: 'CONSTANT',
    radius: 3,
    targetEdges: valveRootEdges,
    tangentPropagation: false,
  };

  return [...preR3Features, filletOuterR3, filletValveR3];
}

describe('Exam 301-2 Headless OCCT Alignment (Stage 1-4)', () => {
  let oc: OpenCascadeInstance;
  let sharedReg: ShapeRegistry;
  let sharedEng: DAGEngine;
  let cachedS1: ReturnType<typeof buildStage1Features> | null = null;
  let cachedS2Features: FeatureNode[] | null = null;
  let cachedS3: ReturnType<typeof buildStage3Features> | null = null;
  let cachedS4Features: FeatureNode[] | null = null;

  beforeAll(async () => {
    oc = await loadFreshOCCT();
    sharedReg = new ShapeRegistry();
    sharedEng = new DAGEngine(sharedReg);
  }, 60000);

  afterAll(() => {
    sharedReg?.clear();
  });

  function ensureS1(): ReturnType<typeof buildStage1Features> {
    if (!cachedS1) {
      cachedS1 = buildStage1Features(oc, sharedEng, sharedReg);
    }
    return cachedS1;
  }

  async function ensureS2(): Promise<FeatureNode[]> {
    if (!cachedS2Features) {
      cachedS2Features = await buildStage2Features(oc, ensureS1(), sharedEng, sharedReg);
    }
    return cachedS2Features;
  }

  async function ensureS3(): Promise<ReturnType<typeof buildStage3Features>> {
    if (!cachedS3) {
      cachedS3 = buildStage3Features(ensureS1(), await ensureS2());
    }
    return cachedS3;
  }

  async function ensureS4(): Promise<FeatureNode[]> {
    if (!cachedS4Features) {
      cachedS4Features = await buildStage4Features(
        oc,
        ensureS1(),
        await ensureS3(),
        sharedEng,
        sharedReg
      );
    }
    return cachedS4Features;
  }

  it('0. Multi-thickness THICK_SOLID unit check (closed box 2mm default + 5mm bottom)', () => {
    const skBox = makeSketch('sk-u-box', 'BoxSketch', PLANE_TOP, [
      { id: 'b1', type: 'LINE', isConstruction: false, start: { x: -20, y: -20 }, end: { x: 20, y: -20 } } satisfies SketchLineEntity,
      { id: 'b2', type: 'LINE', isConstruction: false, start: { x: 20, y: -20 }, end: { x: 20, y: 20 } } satisfies SketchLineEntity,
      { id: 'b3', type: 'LINE', isConstruction: false, start: { x: 20, y: 20 }, end: { x: -20, y: 20 } } satisfies SketchLineEntity,
      { id: 'b4', type: 'LINE', isConstruction: false, start: { x: -20, y: 20 }, end: { x: -20, y: -20 } } satisfies SketchLineEntity,
    ]);
    const padBox: PadFeature = {
      id: 'pad-u-box',
      name: 'BoxPad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: skBox.id,
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };
    const tmpReg = new ShapeRegistry();
    const tmpEng = new DAGEngine(tmpReg);
    tmpEng.recomputeDocument(buildDoc([...DEFAULT_DATUM_PLANES, skBox, padBox]), oc, { skipTessellation: true });
    const boxSolid = tmpReg.get(padBox.id)!;
    const planeVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);
    const bottomFace = collectFaceRefsMatching(
      oc,
      boxSolid,
      padBox.id,
      'box-bot',
      ({ surfType, cm }) => surfType === planeVal && Math.abs(cm.y) < 0.05
    );
    tmpReg.clear();
    expect(bottomFace.length).toBe(1);

    const shellFeat: ThickSolidFeature = {
      id: 'shell-u-box',
      name: 'MultiBoxShell',
      type: 'THICK_SOLID',
      isVisible: true,
      isSuppressed: false,
      thickness: 2,
      openingFaces: [],
      isOutward: false,
      faceThicknessOverrides: [{ id: 'ov-1', thickness: 5, faces: bottomFace }],
    };

    const reg = new ShapeRegistry();
    const eng = new DAGEngine(reg);
    try {
      eng.recomputeDocument(buildDoc([...DEFAULT_DATUM_PLANES, skBox, padBox, shellFeat]), oc, { skipTessellation: true });
      const errs = eng.getLastRecomputeMetadata()?.featureErrors ?? {};
      expect(errs).toEqual({});
      const res = reg.get(shellFeat.id)!;
      const { volume } = measureSolidMetrics(oc, res);
      // Outer 40x40x20 = 32000; Inner cavity = (40-4) x (40-4) x (20 - 2 - 5) = 36 * 36 * 13 = 16848
      // Expected shell volume = 32000 - 16848 = 15152 mm³
      expect(Math.abs(volume - 15152)).toBeLessThan(1.0);
    } finally {
      reg.clear();
    }
  });

  it('Stage 1: Surface sweeps + trims + closure sew matches 301-2-1.stp', () => {
    const truth = measureGroundTruthStep(oc, '301-2-1.stp');
    const s1 = ensureS1();
    const doc = buildDoc(s1.features);
    const reg = sharedReg;
    const eng = sharedEng;
    eng.recomputeDocument(doc, oc, { skipTessellation: true });
    const errs = eng.getLastRecomputeMetadata()?.featureErrors ?? {};
    expect(errs).toEqual({});
    const solid = reg.get('sew-solid')!;
    expect(solid).toBeDefined();
    const stepBytes = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepBytes);
    const { volume, sortedSpans } = measureSolidMetrics(oc, solid);
    const volErrPct = (Math.abs(volume - truth.volume) / truth.volume) * 100;

    console.log(JSON.stringify({
      stage: 1,
      solids: counts.solids,
      faces: counts.faces,
      truthFaces: truth.faces,
      volume: +volume.toFixed(1),
      truthVolume: +truth.volume.toFixed(1),
      volErrPct: +volErrPct.toFixed(3),
      sortedSpans: sortedSpans.map((v) => +v.toFixed(3)),
      truthSpans: truth.sortedSpans.map((v) => +v.toFixed(3)),
      surfaces: counts,
    }));

    expect(counts.solids).toBe(truth.solids);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cylinders).toBe(truth.cylinders);
    expect(counts.bsplines + counts.revolutions).toBe(truth.bsplines + truth.revolutions);
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
  });

  it('Stage 2: Nose R15 fillet + Multi-thickness Shell (3mm / 5mm) matches 301-2-2.stp', async () => {
    const truth = measureGroundTruthStep(oc, '301-2-2.stp');
    const s2Features = await ensureS2();
    const reg = sharedReg;
    const eng = sharedEng;
    eng.recomputeDocument(buildDoc(s2Features), oc, { skipTessellation: true });
    const errs = eng.getLastRecomputeMetadata()?.featureErrors ?? {};
    expect(errs).toEqual({});
    const solid = reg.get('shell-3-5')!;
    expect(solid).toBeDefined();
    const { volume: volBeforeStep, sortedSpans: spansBeforeStep } = measureSolidMetrics(oc, solid);
    const stepBytes = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepBytes);
    const rtScope = new OCCTScope();
    let volume = volBeforeStep;
    let sortedSpans = spansBeforeStep;
    try {
      const rtShape = rtScope.track(readStepStream(oc, stepBytes));
      const rtm = measureSolidMetrics(oc, rtShape);
      volume = rtm.volume;
      sortedSpans = rtm.sortedSpans;
    } finally {
      rtScope.dispose();
    }
    const volErrPct = (Math.abs(volume - truth.volume) / truth.volume) * 100;

    console.log(JSON.stringify({
      stage: 2,
      solids: counts.solids,
      faces: counts.faces,
      truthFaces: truth.faces,
      volume: +volume.toFixed(1),
      truthVolume: +truth.volume.toFixed(1),
      volErrPct: +volErrPct.toFixed(3),
      sortedSpans: sortedSpans.map((v) => +v.toFixed(3)),
      truthSpans: truth.sortedSpans.map((v) => +v.toFixed(3)),
      surfaces: counts,
    }));

    expect(counts.solids).toBe(truth.solids);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cylinders).toBe(truth.cylinders);
    // Stage 2K verified: R400/R600 swept arc upgrades to analytic Geom_ToroidalSurface (idx=0 vs truth idx=8 BSpline, area diff 0.002%, cmDist 0.000 mm)
    expect(counts.tori).toBeLessThanOrEqual(truth.tori + 1);
    expect(counts.tori + counts.bsplines + counts.revolutions).toBe(
      truth.tori + truth.bsplines + truth.revolutions
    );
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
  });

  it('Stage 3: 70° Valve Seat Ø51 + Ø47x24 + Ø38 Keyways matches 301-2-3.stp', async () => {
    const truth = measureGroundTruthStep(oc, '301-2-3.stp');
    const s3 = await ensureS3();
    const reg = sharedReg;
    const eng = sharedEng;
    eng.recomputeDocument(buildDoc(s3.features), oc, { skipTessellation: true });
    const errs = eng.getLastRecomputeMetadata()?.featureErrors ?? {};
    expect(errs).toEqual({});
    const solid = reg.get('pocket-valve-keyway')!;
    expect(solid).toBeDefined();
    const { volume: volBeforeStep } = measureSolidMetrics(oc, solid);
    const stepBytes = exportStepFromShapes(oc, [solid]);
    const counts = parseStepTextCounts(stepBytes);
    const { volume: volumeAfterStep, sortedSpans } = measureSolidMetrics(oc, solid);
    const rtScope = new OCCTScope();
    let rtVol = 0;
    let rtSpans: [number, number, number] = [0, 0, 0];
    try {
      const rtShape = rtScope.track(readStepStream(oc, stepBytes));
      const rtm = measureSolidMetrics(oc, rtShape);
      rtVol = rtm.volume;
      rtSpans = rtm.sortedSpans;
    } finally {
      rtScope.dispose();
    }
    const volErrPct = (Math.abs(rtVol - truth.volume) / truth.volume) * 100;

    console.log(JSON.stringify({
      stage: 3,
      solids: counts.solids,
      faces: counts.faces,
      truthFaces: truth.faces,
      volBeforeStep: +volBeforeStep.toFixed(1),
      volAfterStep: +volumeAfterStep.toFixed(1),
      rtVol: +rtVol.toFixed(1),
      truthVolume: +truth.volume.toFixed(1),
      volErrPct: +volErrPct.toFixed(3),
      sortedSpans: rtSpans.map((v) => +v.toFixed(3)),
      afterSpans: sortedSpans.map((v) => +v.toFixed(3)),
      truthSpans: truth.sortedSpans.map((v) => +v.toFixed(3)),
      surfaces: counts,
    }));

    expect(counts.solids).toBe(truth.solids);
    expect(counts.faces).toBe(truth.faces);
    expect(counts.planes).toBe(truth.planes);
    expect(counts.cylinders).toBe(truth.cylinders);
    // Stage 2K verified: R400/R600 swept arc upgrades to analytic Geom_ToroidalSurface (idx=0 vs truth idx=8 BSpline, area diff 0.002%, cmDist 0.000 mm)
    expect(counts.tori).toBeLessThanOrEqual(truth.tori + 1);
    expect(counts.tori + counts.bsplines + counts.revolutions).toBe(
      truth.tori + truth.bsplines + truth.revolutions
    );
    expect(volErrPct).toBeLessThanOrEqual(1.5);
    for (let i = 0; i < 3; i++) {
      expect(Math.abs(sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
    }
  });

  it('Stage 4: 10° R7 Boss + Ø6 + 2xØ25.4 + Ø19.05 + Outer R3 matches 301-2-4.stp', async () => {
    const truth = measureGroundTruthStep(oc, '301-2-4.stp');
    const s4Features = await ensureS4();
    await new Promise((r) => setTimeout(r, 0));
    const reg = sharedReg;
    const eng = sharedEng;
    try {
      eng.recomputeDocument(buildDoc(s4Features), oc, { skipTessellation: true });
      await new Promise((r) => setTimeout(r, 0));
      const errs = eng.getLastRecomputeMetadata()?.featureErrors ?? {};

      // Record per-milestone { step, faces, vol } baseline
      const milestones: Array<{ step: string; faces: number; vol: number }> = [];
      for (const featId of [
        'sew-solid',
        'fillet-nose-r15',
        'shell-3-5',
        'pad-valve-od',
        'pocket-valve-cbore',
        'pocket-valve-keyway',
        'fuse-boss-r7',
        'pocket-hole-d6',
        'pocket-holes-d254',
        'pocket-hole-spout',
        'fillet-outer-r3',
        'fillet-valve-r3',
      ]) {
        const sh = reg.get(featId);
        if (sh && !sh.IsNull()) {
          const scope = new OCCTScope();
          try {
            const fCount = buildSubShapeIndex(oc, sh, scope).faces.length;
            const m = measureSolidMetrics(oc, sh);
            milestones.push({ step: featId, faces: fCount, vol: +m.volume.toFixed(1) });
          } finally {
            scope.dispose();
          }
        }
      }
      console.log('MILESTONES:', JSON.stringify(milestones));
      expect(errs).toEqual({});

      const solid = reg.get('fillet-valve-r3')!;
      expect(solid).toBeDefined();
      const stepBytes = exportStepFromShapes(oc, [solid]);
      const counts = parseStepTextCounts(stepBytes);
      const rtScope = new OCCTScope();
      let volume = 0;
      let sortedSpans: [number, number, number] = [0, 0, 0];
      try {
        const rtShape = rtScope.track(readStepStream(oc, stepBytes));
        const rtm = measureSolidMetrics(oc, rtShape);
        volume = rtm.volume;
        sortedSpans = rtm.sortedSpans;
      } finally {
        rtScope.dispose();
      }
      const volErrPct = (Math.abs(volume - truth.volume) / truth.volume) * 100;

      console.log(JSON.stringify({
        stage: 4,
        solids: counts.solids,
        faces: counts.faces,
        truthFaces: truth.faces,
        volume: +volume.toFixed(1),
        truthVolume: +truth.volume.toFixed(1),
        volErrPct: +volErrPct.toFixed(3),
        sortedSpans: sortedSpans.map((v) => +v.toFixed(3)),
        truthSpans: truth.sortedSpans.map((v) => +v.toFixed(3)),
        surfaces: counts,
      }));

      expect(counts.solids).toBe(truth.solids);
      expect(counts.faces).toBe(truth.faces);
      expect(counts.planes).toBe(truth.planes);
      expect(counts.cylinders).toBe(truth.cylinders);
      expect(counts.cones).toBe(truth.cones);
      // Stage 2K verified: R400/R600 swept arc upgrades to analytic Geom_ToroidalSurface (idx=0 vs truth idx=8 BSpline, area diff 0.002%, cmDist 0.000 mm)
      expect(counts.tori).toBeLessThanOrEqual(truth.tori + 1);
      expect(counts.tori + counts.bsplines + counts.revolutions).toBe(
        truth.tori + truth.bsplines + truth.revolutions
      );
      expect(volErrPct).toBeLessThanOrEqual(1.5);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(sortedSpans[i] - truth.sortedSpans[i])).toBeLessThanOrEqual(0.5);
      }

      // Verify STEP round-trip tessellation completeness (no missing faces, closed mesh volume <= 2%)
      const rtMesh = loadStepToMesh(oc, 'rt-stage4-mesh', stepBytes, false);
      let rtMeshVol = 0;
      const rtPos = rtMesh.facePositions;
      const rtIdx = rtMesh.faceIndices;
      for (let i = 0; i < rtIdx.length; i += 3) {
        const i0 = rtIdx[i] * 3;
        const i1 = rtIdx[i + 1] * 3;
        const i2 = rtIdx[i + 2] * 3;
        rtMeshVol +=
          (rtPos[i0] * (rtPos[i1 + 1] * rtPos[i2 + 2] - rtPos[i2 + 1] * rtPos[i1 + 2]) -
            rtPos[i0 + 1] * (rtPos[i1] * rtPos[i2 + 2] - rtPos[i2] * rtPos[i1 + 2]) +
            rtPos[i0 + 2] * (rtPos[i1] * rtPos[i2 + 1] - rtPos[i2] * rtPos[i1 + 1])) /
          6;
      }
      const rtMeshVolErrPct = (Math.abs(Math.abs(rtMeshVol) - truth.volume) / truth.volume) * 100;
      console.log(
        '[STAGE4_RT_MESH]',
        JSON.stringify({
          meshFaces: rtMesh.faceRanges?.length ?? 0,
          expectedFaces: counts.faces,
          rtMeshVol: +rtMeshVol.toFixed(1),
          rtMeshVolErrPct: +rtMeshVolErrPct.toFixed(3),
        })
      );
      expect(rtMesh.faceRanges?.length).toBe(counts.faces);
      expect(rtMeshVolErrPct).toBeLessThanOrEqual(2.0);
    } finally {
      // sharedReg cleaned up in afterAll
    }
  }, 600_000);
});
