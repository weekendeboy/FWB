/**
 * P0 Stage 3 數學考卷：3D 空間投影曲線四模式核心、BFGS-LM 法向求解、曲面跟隨掃掠與 WASM 零洩漏壓測
 * File: FreeWebCad/src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts
 * 執行指令: npm run test:occt -- src/workers/__tests__/p0Stage3ProjectedCurve.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  makeProjectedCurve,
  projectPointOntoSurfaceBFGSLM,
  type ProjectedCurveEvalContext,
} from '../cad/operations/makeProjectedCurve';
import { buildSubShapeIndex, getSubShape, tesselateShape } from '../cad/operations/tesselate';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_TOP,
  SKETCH_PLANE_RIGHT,
  type SketchPlaneDefinition,
} from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  FeatureNode,
  PadFeature,
  ProjectedCurveFeature,
  SketchFeature,
  SweepFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Shape,
} from '../../types/occ';

/** 複合辛普森數值積分（供高階精確比對橢圓周長與圓柱斜線法向投影弧長，誤差 < 1e-12） */
function simpsonIntegrate(fn: (t: number) => number, a: number, b: number, panels = 400): number {
  const n = panels % 2 === 0 ? panels : panels + 1;
  const h = (b - a) / n;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < n; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * fn(a + i * h);
  }
  return (sum * h) / 3;
}

/** Q2 3D 空間橢圓周長：x = R cos t, y = R sin t, z = R cos t => ds/dt = R * sqrt(1 + sin^2 t) */
function exactTiltedCylinderEllipsePerimeter(radius: number): number {
  return simpsonIntegrate((t) => radius * Math.sqrt(1 + Math.sin(t) ** 2), 0, 2 * Math.PI, 400);
}

/** Q3A 空間斜線 (30, -15+30s, 5+30s) 法向投影至半徑 R 圓柱之精確弧長 */
function exactCylinderNormalProjectedSegmentLength(radius: number): number {
  return simpsonIntegrate(
    (s) => {
      const y = -15 + 30 * s;
      const dThetaDs = (30 * 30) / (30 * 30 + y * y);
      return Math.hypot(radius * dThetaDs, 30);
    },
    0,
    1,
    400
  );
}

function measureCurveLength(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(shape, props, false, false);
  return props.Mass();
}

function measureSolidVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

/** 找出實體中第一個圓柱側面（GeomAbs_Cylinder）之 TopoDS_Face 與 0-based Face Ref */
function findCylindricalFaceRef(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  sourceFeatureId: string,
  scope: OCCTScope
): { face: TopoDS_Face; ref: TopoSubShapeRef } {
  const idx = buildSubShapeIndex(oc, solid, scope);
  for (let i = 0; i < idx.faceCount; i++) {
    const face = scope.track(oc.TopoDS.Face_1(getSubShape(oc, idx, 'FACE', i)));
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (surf.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) {
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const area = Math.abs(props.Mass());
      const c = scope.track(props.CentreOfMass());
      return {
        face,
        ref: {
          persistentId: `${sourceFeatureId}:CylFace:${i}`,
          sourceFeatureId,
          subType: 'FACE',
          localIndex: i,
          fingerprint: {
            surfaceType: 'CYLINDER',
            areaOrLength: area,
            centroid: { x: c.X(), y: c.Y(), z: c.Z() },
            adjacentSubShapeHashes: [],
          },
        },
      };
    }
  }
  throw new Error('Test setup failed: cylindrical face not found');
}

/** 找出實體中位於指定 Z 高度之平坦頂面（GeomAbs_Plane）之 TopoDS_Face 與 0-based Face Ref */
function findPlanarFaceAtZRef(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  targetZ: number,
  sourceFeatureId: string,
  scope: OCCTScope
): { face: TopoDS_Face; ref: TopoSubShapeRef } {
  const idx = buildSubShapeIndex(oc, solid, scope);
  for (let i = 0; i < idx.faceCount; i++) {
    const face = scope.track(oc.TopoDS.Face_1(getSubShape(oc, idx, 'FACE', i)));
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (surf.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Plane) {
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const area = Math.abs(props.Mass());
      const c = scope.track(props.CentreOfMass());
      if (Math.abs(c.Z() - targetZ) < 1e-2) {
        return {
          face,
          ref: {
            persistentId: `${sourceFeatureId}:PlanarFace:${i}`,
            sourceFeatureId,
            subType: 'FACE',
            localIndex: i,
            fingerprint: {
              surfaceType: 'PLANE',
              areaOrLength: area,
              centroid: { x: c.X(), y: c.Y(), z: c.Z() },
              adjacentSubShapeHashes: [],
            },
          },
        };
      }
    }
  }
  throw new Error(`Test setup failed: planar face at z=${targetZ} not found`);
}

function makeLineSketch(
  id: string,
  plane: SketchPlaneDefinition,
  start: { x: number; y: number },
  end: { x: number; y: number }
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start, end },
    },
    constraints: {},
  };
}

function makeCircleSketch(
  id: string,
  plane: SketchPlaneDefinition,
  radius: number,
  center = { x: 0, y: 0 }
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      c1: { id: 'c1', type: 'CIRCLE', isConstruction: false, center, radius },
    },
    constraints: {},
  };
}

function makeRectSketch(
  id: string,
  plane: SketchPlaneDefinition,
  widthU: number,
  heightV: number
): SketchFeature {
  const hw = widthU / 2;
  const hh = heightV / 2;
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: -hw, y: -hh }, end: { x: hw, y: -hh } },
      l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: hw, y: -hh }, end: { x: hw, y: hh } },
      l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: hw, y: hh }, end: { x: -hw, y: hh } },
      l4: { id: 'l4', type: 'LINE', isConstruction: false, start: { x: -hw, y: hh }, end: { x: -hw, y: -hh } },
    },
    constraints: {},
  };
}

function makeBaseEvalCtx(
  oc: OpenCascadeInstance,
  sketches: SketchFeature[],
  extra?: Partial<ProjectedCurveEvalContext>
): ProjectedCurveEvalContext {
  const sketchMap = new Map<string, SketchFeature>();
  for (const sk of sketches) {
    sketchMap.set(sk.id, sk);
  }
  const planes = new Map<string, SketchPlaneDefinition>([
    ['plane-front', SKETCH_PLANE_FRONT],
    ['plane-top', SKETCH_PLANE_TOP],
    ['plane-right', SKETCH_PLANE_RIGHT],
  ]);
  return {
    oc,
    allFeatures: [...sketches],
    sketchMap,
    evaluatedDatumPlanes: planes,
    evaluatedDatumLines: new Map(),
    evaluatedDatumPoints: new Map(),
    resolveShapeByFeatureId: () => undefined,
    ...extra,
  };
}

function makeDoc(id: string, features: FeatureNode[]): DocumentTree {
  return {
    id,
    name: id,
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body 1',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

describe('P0 Stage 3 數學考卷：3D 空間投影曲線四模式核心與曲面跟隨掃掠連動', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('Q1: SKETCH_ON_FACE 圓柱穿透濾波（20π/3 vs 40π/3）、有界基準面投影（10√2）與空投防呆', () => {
    const scope = new OCCTScope();
    try {
      // 建立半徑 R=20, H=40 圓柱體（軸沿 +Z）
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(20, 40));
      const cylSolid = scope.track(mkCyl.Shape());
      const { ref: cylFaceRef } = findCylindricalFaceRef(oc, cylSolid, 'cyl-1', scope);

      // 來源草圖位於 y = -35 平面：2D (u, v) -> 3D (u, -35, v)，水平線段 x ∈ [-10, 10], z = 20
      const srcPlaneYNeg: SketchPlaneDefinition = {
        id: 'plane-y-neg-35',
        name: 'YNeg35',
        origin: { x: 0, y: -35, z: 0 },
        normal: { x: 0, y: 1, z: 0 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };
      const skLine = makeLineSketch('sk-q1-line', srcPlaneYNeg, { x: -10, y: 20 }, { x: 10, y: 20 });
      const skMiss = makeLineSketch('sk-q1-miss', srcPlaneYNeg, { x: 50, y: 20 }, { x: 60, y: 20 });

      // 1B 傾斜平面：origin=(0,0,20), xDir=(1,0,0), yDir=(0, 1/√2, 1/√2) -> (0,0)->(0,0,20), (10,10√2)->(10,10,30)
      const invSqrt2 = Math.SQRT1_2;
      const tiltedPlane: SketchPlaneDefinition = {
        id: 'plane-tilted-q1',
        name: 'TiltedQ1',
        origin: { x: 0, y: 0, z: 20 },
        normal: { x: 0, y: -invSqrt2, z: invSqrt2 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: invSqrt2, z: invSqrt2 },
      };
      const skTilted = makeLineSketch(
        'sk-q1-tilted',
        tiltedPlane,
        { x: 0, y: 0 },
        { x: 10, y: 10 * Math.SQRT2 }
      );

      const ctx = makeBaseEvalCtx(oc, [skLine, skMiss, skTilted], {
        currentSolid: cylSolid,
        resolveShapeByFeatureId: (id) => (id === 'cyl-1' ? cylSolid : undefined),
      });

      // 1A-i. CLOSEST_TO_SOURCE：僅保留近側前壁 (y < 0)，精確弧長 20π/3
      const featClosest: ProjectedCurveFeature = {
        id: 'pc-q1-closest',
        name: 'ProjClosest',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'SKETCH_ON_FACE',
        sourceSketchId: 'sk-q1-line',
        targetFaces: [cylFaceRef],
        customDirection: { x: 0, y: 1, z: 0 },
        bidirectional: true,
        resultFilter: 'CLOSEST_TO_SOURCE',
      };
      const resClosest = makeProjectedCurve(featClosest, ctx, scope);
      scope.track(resClosest.shape);

      expect(resClosest.wireCount).toBe(1);
      const chkClosest = scope.track(new oc.BRepCheck_Analyzer(resClosest.shape, true));
      expect(chkClosest.IsValid_2()).toBe(true);

      const expectedSingleArc = (20 * Math.PI) / 3;
      const measuredSingleArc = measureCurveLength(oc, resClosest.shape, scope);
      expect(Math.abs(measuredSingleArc - expectedSingleArc) / expectedSingleArc).toBeLessThan(1e-3);
      expect(resClosest.samplePoints.length).toBeGreaterThanOrEqual(8);

      for (const p of resClosest.samplePoints) {
        expect(p.y).toBeLessThan(0);
        expect(Math.abs(Math.hypot(p.x, p.y) - 20)).toBeLessThan(1e-3);
        expect(Math.abs(p.z - 20)).toBeLessThan(1e-3);
      }
      // 驗證方向一致性：起點 x < 終點 x（對應來源 (-10 -> +10)）
      const firstPt = resClosest.samplePoints[0];
      const lastPt = resClosest.samplePoints[resClosest.samplePoints.length - 1];
      expect(firstPt.x).toBeLessThan(lastPt.x);

      // 1A-ii. BOTH_DIRECTIONS_ALL：保留前後雙壁，共 2 條線框，總弧長 40π/3
      const featAll: ProjectedCurveFeature = {
        ...featClosest,
        id: 'pc-q1-all',
        resultFilter: 'BOTH_DIRECTIONS_ALL',
      };
      const resAll = makeProjectedCurve(featAll, ctx, scope);
      scope.track(resAll.shape);

      expect(resAll.wireCount).toBe(2);
      const measuredDoubleArc = measureCurveLength(oc, resAll.shape, scope);
      expect(Math.abs(measuredDoubleArc - 2 * expectedSingleArc) / (2 * expectedSingleArc)).toBeLessThan(1e-3);

      // 1B. 投影至無限基準面 plane-front (z = 0)：自動建置有界平面，結果長度精確為 10√2
      const featPlane: ProjectedCurveFeature = {
        id: 'pc-q1-plane',
        name: 'ProjToFrontPlane',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'SKETCH_ON_FACE',
        sourceSketchId: 'sk-q1-tilted',
        targetPlaneId: 'plane-front',
        customDirection: { x: 0, y: 0, z: -1 },
        resultFilter: 'CLOSEST_TO_SOURCE',
      };
      const resPlane = makeProjectedCurve(featPlane, ctx, scope);
      scope.track(resPlane.shape);

      expect(resPlane.wireCount).toBe(1);
      const expectedDiag = 10 * Math.SQRT2;
      const measuredDiag = measureCurveLength(oc, resPlane.shape, scope);
      expect(Math.abs(measuredDiag - expectedDiag) / expectedDiag).toBeLessThan(1e-3);
      expect(Math.max(...resPlane.samplePoints.map((p) => Math.abs(p.z)))).toBeLessThan(1e-5);

      // 1C. 完全偏離目標圓柱面 -> 必須明確拋錯
      const featMiss: ProjectedCurveFeature = {
        ...featClosest,
        id: 'pc-q1-miss',
        sourceSketchId: 'sk-q1-miss',
      };
      expect(() => makeProjectedCurve(featMiss, ctx, scope)).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('Q2: SKETCH_ON_SKETCH 圓柱面與 45° 斜面交線為封閉 3D 橢圓（周長 4aE(√2/2)）與平行平面防呆', () => {
    const scope = new OCCTScope();
    try {
      // 草圖 1 (plane-front, z=0): 圓 x^2 + y^2 = 10^2
      const skCircle = makeCircleSketch('sk-q2-circle', SKETCH_PLANE_FRONT, 10);
      // 草圖 2 (plane-top, y=0, xDir=(1,0,0), yDir=(0,0,-1)): 2D (-20,20)->(20,-20) 對應 3D (-20,0,-20)->(20,0,20)，即 z = x
      const skSlope = makeLineSketch('sk-q2-slope', SKETCH_PLANE_TOP, { x: -20, y: 20 }, { x: 20, y: -20 });

      // 平行平面草圖（法向同為 +Z）供防呆測試
      const parallelPlane: SketchPlaneDefinition = {
        ...SKETCH_PLANE_FRONT,
        id: 'plane-front-z20',
        origin: { x: 0, y: 0, z: 20 },
      };
      const skParallel = makeLineSketch('sk-q2-parallel', parallelPlane, { x: -10, y: 0 }, { x: 10, y: 0 });

      const ctx = makeBaseEvalCtx(oc, [skCircle, skSlope, skParallel]);

      // 2A. 雙草圖合成封閉 3D 橢圓
      const featEllipse: ProjectedCurveFeature = {
        id: 'pc-q2-ellipse',
        name: 'SketchOnSketchEllipse',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'SKETCH_ON_SKETCH',
        sourceSketchId: 'sk-q2-circle',
        secondarySketchId: 'sk-q2-slope',
      };
      const res = makeProjectedCurve(featEllipse, ctx, scope);
      scope.track(res.shape);

      expect(res.wireCount).toBe(1);
      expect(res.isClosed).toBe(true);
      const chk = scope.track(new oc.BRepCheck_Analyzer(res.shape, true));
      expect(chk.IsValid_2()).toBe(true);

      const expectedPerimeter = exactTiltedCylinderEllipsePerimeter(10);
      const measuredPerimeter = measureCurveLength(oc, res.shape, scope);
      expect(Math.abs(measuredPerimeter - expectedPerimeter) / expectedPerimeter).toBeLessThan(1e-3);

      for (const p of res.samplePoints) {
        expect(Math.abs(Math.hypot(p.x, p.y) - 10)).toBeLessThan(1e-3);
        expect(Math.abs(p.z - p.x)).toBeLessThan(1e-3);
      }

      // 2B. 兩草圖平面法向平行 -> 必須主動拋錯
      const featParallel: ProjectedCurveFeature = {
        id: 'pc-q2-parallel',
        name: 'ParallelError',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'SKETCH_ON_SKETCH',
        sourceSketchId: 'sk-q2-circle',
        secondarySketchId: 'sk-q2-parallel',
      };
      expect(() => makeProjectedCurve(featParallel, ctx, scope)).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('Q3: NORMAL_TO_FACE 跨圓柱接縫連續投影 + 凹面焦點 BFGS-LM 單測 + 帶孔裁剪面自動斷開 (18.0 mm)', () => {
    const scope = new OCCTScope();
    try {
      // 3A. 半徑 R=15 圓柱（u = 0 / 2π 接縫位於 +X 軸）
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(15, 40));
      const cylSolid = scope.track(mkCyl.Shape());
      const { face: cylFace, ref: cylFaceRef } = findCylindricalFaceRef(oc, cylSolid, 'cyl-q3', scope);

      // 直接單測純 TS D1-only BFGS-LM 求解器：查詢點位於圓柱內部近軸凹面焦點區 (1.0, 0.5, 20.0)
      const focalRes = projectPointOntoSurfaceBFGSLM(oc, cylFace, { x: 1.0, y: 0.5, z: 20.0 });
      expect(focalRes.converged).toBe(true);
      expect(focalRes.iterations).toBeLessThanOrEqual(15);
      const expectedFocalDist = 15 - Math.hypot(1.0, 0.5);
      expect(Math.abs(focalRes.distance - expectedFocalDist)).toBeLessThan(1e-5);
      expect(Math.abs(Math.hypot(focalRes.point.x, focalRes.point.y) - 15)).toBeLessThan(1e-5);
      expect(Math.abs(focalRes.point.z - 20.0)).toBeLessThan(1e-5);

      // 空間斜線跨越 +X 軸接縫：x = 30, y ∈ [-15, 15], z ∈ [5, 35]
      const planeX30: SketchPlaneDefinition = {
        id: 'plane-x30',
        name: 'PlaneX30',
        origin: { x: 30, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 },
        xDir: { x: 0, y: 1, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };
      const skSeamLine = makeLineSketch('sk-q3-seam', planeX30, { x: -15, y: 5 }, { x: 15, y: 35 });

      const ctxSeam = makeBaseEvalCtx(oc, [skSeamLine], {
        currentSolid: cylSolid,
        resolveShapeByFeatureId: (id) => (id === 'cyl-q3' ? cylSolid : undefined),
      });

      const featSeam: ProjectedCurveFeature = {
        id: 'pc-q3-seam',
        name: 'NormalAcrossSeam',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'NORMAL_TO_FACE',
        sourceSketchId: 'sk-q3-seam',
        targetFaces: [cylFaceRef],
        approximationTolerance: 1e-3,
        sampleDensity: 48,
        splitAtDiscontinuity: true,
      };
      const resSeam = makeProjectedCurve(featSeam, ctxSeam, scope);
      scope.track(resSeam.shape);

      expect(resSeam.wireCount).toBe(1);
      const chkSeam = scope.track(new oc.BRepCheck_Analyzer(resSeam.shape, true));
      expect(chkSeam.IsValid_2()).toBe(true);

      const expectedSeamLen = exactCylinderNormalProjectedSegmentLength(15);
      const measuredSeamLen = measureCurveLength(oc, resSeam.shape, scope);
      expect(Math.abs(measuredSeamLen - expectedSeamLen) / expectedSeamLen).toBeLessThan(2e-3);

      for (const p of resSeam.samplePoints) {
        expect(Math.abs(Math.hypot(p.x, p.y) - 15)).toBeLessThan(1e-3);
        expect(p.z).toBeGreaterThanOrEqual(5 - 1e-3);
        expect(p.z).toBeLessThanOrEqual(35 + 1e-3);
      }

      // 3B. 帶中心 r=6 圓孔之 [0,40]x[0,40] 平板 (頂面 z = 10)
      const mkPlate = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 10));
      const plateSolid = scope.track(mkPlate.Shape());
      const holeOrigin = scope.track(new oc.gp_Pnt_3(20, 20, -5));
      const holeDir = scope.track(new oc.gp_Dir_4(0, 0, 1));
      const holeAx2 = scope.track(new oc.gp_Ax2_3(holeOrigin, holeDir));
      const mkHoleCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(holeAx2, 6, 20));
      const holeSolid = scope.track(mkHoleCyl.Shape());
      const mkCut = scope.track(new oc.BRepAlgoAPI_Cut_3(plateSolid, holeSolid));
      const holedPlate = scope.track(mkCut.Shape());
      const { ref: topFaceRef } = findPlanarFaceAtZRef(oc, holedPlate, 10, 'plate-holed', scope);

      // 來源線段位於 z = 25：(5, 20, 25) -> (35, 20, 25)，貫穿 (20, 20) r=6 圓孔 => 有效殘長 9 + 9 = 18 mm
      const planeZ25: SketchPlaneDefinition = {
        ...SKETCH_PLANE_FRONT,
        id: 'plane-z25',
        origin: { x: 0, y: 0, z: 25 },
      };
      const skHoleLine = makeLineSketch('sk-q3-hole-line', planeZ25, { x: 5, y: 20 }, { x: 35, y: 20 });

      const ctxHole = makeBaseEvalCtx(oc, [skHoleLine], {
        currentSolid: holedPlate,
        resolveShapeByFeatureId: (id) => (id === 'plate-holed' ? holedPlate : undefined),
      });

      const featHole: ProjectedCurveFeature = {
        id: 'pc-q3-hole',
        name: 'NormalAcrossHole',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'NORMAL_TO_FACE',
        sourceSketchId: 'sk-q3-hole-line',
        targetFaces: [topFaceRef],
        approximationTolerance: 1e-3,
        sampleDensity: 60,
        splitAtDiscontinuity: true,
      };
      const resHole = makeProjectedCurve(featHole, ctxHole, scope);
      scope.track(resHole.shape);

      expect(resHole.wireCount).toBe(2);
      expect(resHole.shape.ShapeType()).toBe(oc.TopAbs_ShapeEnum.TopAbs_COMPOUND);
      const measuredHoleLen = measureCurveLength(oc, resHole.shape, scope);
      expect(Math.abs(measuredHoleLen - 18.0)).toBeLessThan(0.05);

      for (const p of resHole.samplePoints) {
        expect(Math.abs(p.z - 10)).toBeLessThan(1e-3);
        expect(Math.hypot(p.x - 20, p.y - 20)).toBeGreaterThanOrEqual(6 - 0.05);
      }
    } finally {
      scope.dispose();
    }
  });

  it('Q4: CONICAL_TO_FACE 3 倍透視放大圓周長 (30π) 與錐頂重合防呆', () => {
    const scope = new OCCTScope();
    try {
      // 目標平板：[-30,30]x[-30,30]x[20,30]，取頂面 z = 30
      const pMin = scope.track(new oc.gp_Pnt_3(-30, -30, 20));
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(pMin, 60, 60, 10));
      const targetBox = scope.track(mkBox.Shape());
      const { ref: z30FaceRef } = findPlanarFaceAtZRef(oc, targetBox, 30, 'box-z30', scope);

      // 來源圓：r1 = 5 位於 z = 10，錐頂位於 (0, 0, 0) => z=30 處應精準放大 3 倍成 r2 = 15
      const planeZ10: SketchPlaneDefinition = {
        ...SKETCH_PLANE_FRONT,
        id: 'plane-z10',
        origin: { x: 0, y: 0, z: 10 },
      };
      const skCircle = makeCircleSketch('sk-q4-circle', planeZ10, 5);

      const ctx = makeBaseEvalCtx(oc, [skCircle], {
        currentSolid: targetBox,
        evaluatedDatumPoints: new Map([['dp-origin', { x: 0, y: 0, z: 0 }]]),
        resolveShapeByFeatureId: (id) => (id === 'box-z30' ? targetBox : undefined),
      });

      const featConical: ProjectedCurveFeature = {
        id: 'pc-q4-conical',
        name: 'ConicalMagnify3x',
        type: 'PROJECTED_CURVE',
        isVisible: true,
        isSuppressed: false,
        mode: 'CONICAL_TO_FACE',
        sourceSketchId: 'sk-q4-circle',
        targetFaces: [z30FaceRef],
        apexPointRef: 'dp-origin',
      };
      const res = makeProjectedCurve(featConical, ctx, scope);
      scope.track(res.shape);

      expect(res.wireCount).toBe(1);
      expect(res.isClosed).toBe(true);
      const chk = scope.track(new oc.BRepCheck_Analyzer(res.shape, true));
      expect(chk.IsValid_2()).toBe(true);

      const expectedCircumference = 2 * Math.PI * 15;
      const measuredCircumference = measureCurveLength(oc, res.shape, scope);
      expect(Math.abs(measuredCircumference - expectedCircumference) / expectedCircumference).toBeLessThan(1e-3);

      for (const p of res.samplePoints) {
        expect(Math.abs(p.z - 30)).toBeLessThan(1e-3);
        expect(Math.abs(Math.hypot(p.x, p.y) - 15)).toBeLessThan(1e-3);
      }

      // 4B. 錐頂重合來源圓上點 (5, 0, 10) -> 必須主動拋錯
      const featBadApex: ProjectedCurveFeature = {
        ...featConical,
        id: 'pc-q4-bad-apex',
        apexPointRef: undefined,
        apexPoint: { x: 5, y: 0, z: 10 },
      };
      expect(() => makeProjectedCurve(featBadApex, ctx, scope)).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('Q5: DAGEngine CURVE 隔離 + 下游 SWEEP 曲面跟隨 (SetMode_5) 精確體積與零扭轉 + 10 輪 WASM 零洩漏壓測', async () => {
    // --- 5A & 5B: 完整 DAGEngine 管線整合 ---
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const skCyl = makeCircleSketch('sk-cyl', SKETCH_PLANE_FRONT, 20);
    const padCyl: PadFeature = {
      id: 'pad-cyl',
      name: 'BaseCylinder',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-cyl',
      depth: 40,
      isSymmetric: false,
      isReversed: false,
    };

    // 先算基礎圓柱以取得精確圓柱側面 TNP Ref
    engine.recomputeDocument(makeDoc('doc-q5-init', [skCyl, padCyl]), oc);
    const initScope = new OCCTScope();
    let cylFaceRef: TopoSubShapeRef;
    try {
      const baseSolid = registry.get('pad-cyl')!;
      expect(baseSolid).toBeDefined();
      cylFaceRef = findCylindricalFaceRef(oc, baseSolid, 'pad-cyl', initScope).ref;
    } finally {
      initScope.dispose();
    }

    const srcPlaneYNeg: SketchPlaneDefinition = {
      id: 'plane-q5-yneg',
      name: 'YNeg35',
      origin: { x: 0, y: -35, z: 0 },
      normal: { x: 0, y: 1, z: 0 },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 0, z: 1 },
    };
    const skSrcLine = makeLineSketch('sk-q5-src', srcPlaneYNeg, { x: -10, y: 20 }, { x: 10, y: 20 });

    const projFeat: ProjectedCurveFeature = {
      id: 'pc-q5-arc',
      name: 'CylProjectedArc',
      type: 'PROJECTED_CURVE',
      isVisible: true,
      isSuppressed: false,
      mode: 'SKETCH_ON_FACE',
      sourceSketchId: 'sk-q5-src',
      targetFaces: [cylFaceRef],
      customDirection: { x: 0, y: 1, z: 0 },
      bidirectional: true,
      resultFilter: 'CLOSEST_TO_SOURCE',
    };

    // 5A. 僅有 PAD + PROJECTED_CURVE：驗證 CURVE 輸出且不覆寫 pad-cyl 之 tipFeatureId
    const curvePayloads = engine.recomputeDocument(
      makeDoc('doc-q5-curve', [skCyl, padCyl, skSrcLine, projFeat]),
      oc
    );
    const curveMeta = engine.getLastRecomputeMetadata();
    expect(curveMeta?.featureErrors).toEqual({});
    expect(curveMeta?.tipFeatureId).toBe('pad-cyl');

    const projPayload = curvePayloads.find((p) => p.featureId === 'pc-q5-arc');
    expect(projPayload).toBeDefined();
    expect(projPayload!.bodyKind).toBe('CURVE');
    expect(projPayload!.facePositions.length).toBe(0);
    expect(projPayload!.edgePositions.length).toBeGreaterThan(0);

    // 5B. 下游 SWEEP 引用 pathCurveFeatureId + AUXILIARY_SPINE（觸發 buildSurfaceNormalAuxSpineWire + SetMode_5）
    const startNormalPlane: SketchPlaneDefinition = {
      id: 'plane-q5-sweep-profile',
      name: 'SweepProfileNormal',
      origin: { x: -10, y: -10 * Math.sqrt(3), z: 20 },
      normal: { x: Math.sqrt(3) / 2, y: -0.5, z: 0 },
      xDir: { x: 0, y: 0, z: 1 },
      yDir: { x: -0.5, y: -Math.sqrt(3) / 2, z: 0 },
    };
    const skProfile = makeRectSketch('sk-q5-profile', startNormalPlane, 2.0, 4.0);
    const sweepFeat: SweepFeature = {
      id: 'sw-q5-rib',
      name: 'SurfaceFollowRib',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-q5-profile',
      pathCurveFeatureId: 'pc-q5-arc',
      orientationMode: 'AUXILIARY_SPINE',
      transitionMode: 'TRANSFORMED',
      mergeSolids: false,
    };

    const sweepPayloads = engine.recomputeDocument(
      makeDoc('doc-q5-sweep', [skCyl, padCyl, skSrcLine, projFeat, skProfile, sweepFeat]),
      oc
    );
    expect(engine.getLastRecomputeMetadata()?.featureErrors).toEqual({});
    expect(sweepPayloads.some((p) => p.featureId === 'sw-q5-rib' && p.bodyKind === 'SOLID')).toBe(true);

    const sweepScope = new OCCTScope();
    try {
      const tipShape = registry.get('sw-q5-rib')!;
      expect(tipShape).toBeDefined();
      const ribSolid = engine.getFeatureTool('sw-q5-rib')?.shape ?? tipShape;
      expect(ribSolid).toBeDefined();
      const chk = sweepScope.track(new oc.BRepCheck_Analyzer(ribSolid, true));
      expect(chk.IsValid_1(ribSolid)).toBe(true);

      // 依帕普斯質心定理：矩形質心沿 R=20 圓弧行進 20π/3，無扭轉精確體積 V = (2 * 4) * (20π/3)
      const expectedVol = 2.0 * 4.0 * ((20 * Math.PI) / 3);
      const measuredVol = measureSolidVolume(oc, ribSolid, sweepScope);
      expect(Math.abs(measuredVol - expectedVol) / expectedVol).toBeLessThan(5e-3);

      // 零扭轉鐵證：掃掠後全肋條網格 Z 範圍嚴格維持在 [19.0, 21.0] ± 0.05 mm
      const mesh = tesselateShape(oc, ribSolid, 'sw-q5-rib', 0.25);
      let zMin = Infinity;
      let zMax = -Infinity;
      for (let i = 2; i < mesh.facePositions.length; i += 3) {
        const z = mesh.facePositions[i];
        if (z < zMin) zMin = z;
        if (z > zMax) zMax = z;
      }
      expect(Math.abs(zMin - 19.0)).toBeLessThan(0.05);
      expect(Math.abs(zMax - 21.0)).toBeLessThan(0.05);
    } finally {
      sweepScope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }

    // --- 5C: 獨立新鮮 WASM 實例連續 10 輪四模式全流程零洩漏壓測 ---
    const freshOc = await loadFreshOCCT();
    let baselineHeap = 0;
    const getHeapLen = () => {
      const mem = (freshOc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      return mem ? mem.length : 0;
    };

    for (let round = 1; round <= 10; round++) {
      const iterScope = new OCCTScope();
      try {
        const cyl = iterScope.track(iterScope.track(new freshOc.BRepPrimAPI_MakeCylinder_1(15, 40)).Shape());
        const { ref: cylRef } = findCylindricalFaceRef(freshOc, cyl, 'cyl-stress', iterScope);

        const pMin = iterScope.track(new freshOc.gp_Pnt_3(-30, -30, 20));
        const box = iterScope.track(iterScope.track(new freshOc.BRepPrimAPI_MakeBox_2(pMin, 60, 60, 10)).Shape());
        const { ref: boxRef } = findPlanarFaceAtZRef(freshOc, box, 30, 'box-stress', iterScope);

        const skA = makeLineSketch(
          'sk-a',
          {
            id: 'p-a',
            name: 'PA',
            origin: { x: 0, y: -30, z: 0 },
            normal: { x: 0, y: 1, z: 0 },
            xDir: { x: 1, y: 0, z: 0 },
            yDir: { x: 0, y: 0, z: 1 },
          },
          { x: -7, y: 20 },
          { x: 7, y: 20 }
        );
        const skB1 = makeCircleSketch('sk-b1', SKETCH_PLANE_FRONT, 8);
        const skB2 = makeLineSketch('sk-b2', SKETCH_PLANE_TOP, { x: -15, y: 15 }, { x: 15, y: -15 });
        const skD = makeCircleSketch(
          'sk-d',
          { ...SKETCH_PLANE_FRONT, id: 'p-z10', origin: { x: 0, y: 0, z: 10 } },
          4
        );

        const ctx = makeBaseEvalCtx(freshOc, [skA, skB1, skB2, skD], {
          currentSolid: cyl,
          resolveShapeByFeatureId: (id) => (id === 'cyl-stress' ? cyl : id === 'box-stress' ? box : undefined),
        });

        const r1 = makeProjectedCurve(
          {
            id: `pc-a-${round}`,
            name: 'A',
            type: 'PROJECTED_CURVE',
            isVisible: true,
            isSuppressed: false,
            mode: 'SKETCH_ON_FACE',
            sourceSketchId: 'sk-a',
            targetFaces: [cylRef],
            customDirection: { x: 0, y: 1, z: 0 },
            resultFilter: 'CLOSEST_TO_SOURCE',
          },
          ctx,
          iterScope
        );
        iterScope.track(r1.shape);

        const r2 = makeProjectedCurve(
          {
            id: `pc-b-${round}`,
            name: 'B',
            type: 'PROJECTED_CURVE',
            isVisible: true,
            isSuppressed: false,
            mode: 'SKETCH_ON_SKETCH',
            sourceSketchId: 'sk-b1',
            secondarySketchId: 'sk-b2',
          },
          ctx,
          iterScope
        );
        iterScope.track(r2.shape);

        const r3 = makeProjectedCurve(
          {
            id: `pc-c-${round}`,
            name: 'C',
            type: 'PROJECTED_CURVE',
            isVisible: true,
            isSuppressed: false,
            mode: 'NORMAL_TO_FACE',
            sourceSketchId: 'sk-a',
            targetFaces: [cylRef],
            sampleDensity: 32,
          },
          ctx,
          iterScope
        );
        iterScope.track(r3.shape);

        const r4 = makeProjectedCurve(
          {
            id: `pc-d-${round}`,
            name: 'D',
            type: 'PROJECTED_CURVE',
            isVisible: true,
            isSuppressed: false,
            mode: 'CONICAL_TO_FACE',
            sourceSketchId: 'sk-d',
            targetFaces: [boxRef],
            apexPoint: { x: 0, y: 0, z: 0 },
          },
          ctx,
          iterScope
        );
        iterScope.track(r4.shape);

        expect(r1.totalLength).toBeGreaterThan(10);
        expect(r2.totalLength).toBeGreaterThan(50);
        // 徑向/法向投影將 y = -30, x ∈ [-7, 7] 收縮投至 R=15 圓柱：精確弧長 30 * atan(7/30) ≈ 6.877 mm
        expect(r3.totalLength).toBeGreaterThan(6);
        expect(r4.totalLength).toBeGreaterThan(60);
      } finally {
        iterScope.dispose();
      }

      if (round === 3) {
        baselineHeap = getHeapLen();
      }
    }

    expect(getHeapLen() - baselineHeap).toBe(0);
  }, 180000);
});
