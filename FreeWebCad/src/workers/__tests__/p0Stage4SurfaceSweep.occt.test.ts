/**
 * P0 Stage 4 數學考卷：掃出曲面（SURFACE_SWEEP）無頭 OpenCASCADE WASM 驗收測試
 * File: FreeWebCad/src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts
 * 執行：npm run test:occt -- src/workers/__tests__/p0Stage4SurfaceSweep.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  makeSurfaceSweep,
  computeDoubleReflectionRMF,
  intersectGuideCurveWithNormalPlane,
  orderEdgesIntoSingleSpine,
  checkSweepCurvatureSafety,
} from '../cad/operations/makeSurfaceSweep';
import {
  SKETCH_PLANE_FRONT,
  SKETCH_PLANE_RIGHT,
} from '../../utils/sketchPlaneMath';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Wire,
} from '../../types/occ';
import type { Vector3D } from '../../types/math';
import type { DocumentTree } from '../../types/document';
import type {
  SketchFeature,
  PadFeature,
  SurfaceSweepFeature,
  SurfaceThickenFeature,
} from '../../types/features';

// ============================================================================
// 幾何量測與數值積分輔助函式
// ============================================================================

function measureShapeProps(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): {
  solidCount: number;
  faceCount: number;
  area: number;
  volume: number;
  isValid: boolean;
  bbox: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    minZ: number;
    maxZ: number;
  };
} {
  let solidCount = 0;
  const sExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (sExp.More()) {
    solidCount++;
    sExp.Next();
  }

  let faceCount = 0;
  const fExp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (fExp.More()) {
    faceCount++;
    fExp.Next();
  }

  const aProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, aProps, false, false);
  const vProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, vProps, false, false, false);

  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  const isValid = analyzer.IsValid_2();

  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, bnd, false);
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());

  return {
    solidCount,
    faceCount,
    area: Math.abs(aProps.Mass()),
    volume: Math.abs(vProps.Mass()),
    isValid,
    bbox: {
      minX: cMin.X(),
      maxX: cMax.X(),
      minY: cMin.Y(),
      maxY: cMax.Y(),
      minZ: cMin.Z(),
      maxZ: cMax.Z(),
    },
  };
}

function measureFreeBoundaryLength(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (!oc.BRepBuilderAPI_Sewing) {
    throw new Error('OCCT 缺少 BRepBuilderAPI_Sewing');
  }
  const sew = scope.track(new oc.BRepBuilderAPI_Sewing(1e-4, false, true, true, false));
  sew.Add(shape);
  const prog =
    typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
      ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
      : undefined;
  sew.Perform(prog);

  const nbFree = sew.NbFreeEdges();
  let totalLen = 0;
  for (let i = 1; i <= nbFree; i++) {
    const edge = sew.FreeEdge ? scope.track(sew.FreeEdge(i)) : undefined;
    if (edge) {
      const lProps = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, lProps, false, false);
      totalLen += Math.abs(lProps.Mass());
    }
  }
  return totalLen;
}

function makeLineEdge(
  oc: OpenCascadeInstance,
  p1: [number, number, number],
  p2: [number, number, number],
  scope: OCCTScope
): TopoDS_Edge {
  const gp1 = scope.track(new oc.gp_Pnt_3(p1[0], p1[1], p1[2]));
  const gp2 = scope.track(new oc.gp_Pnt_3(p2[0], p2[1], p2[2]));
  const mk = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(gp1, gp2));
  return scope.track(mk.Edge());
}

function makeWireFromEdges(
  oc: OpenCascadeInstance,
  edges: TopoDS_Edge[],
  scope: OCCTScope
): TopoDS_Wire {
  const mk = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (const e of edges) {
    mk.Add_1(e);
  }
  return scope.track(mk.Wire());
}

function makeCircleWireOnXY(
  oc: OpenCascadeInstance,
  cx: number,
  cy: number,
  cz: number,
  radius: number,
  scope: OCCTScope
): TopoDS_Wire {
  const origin = scope.track(new oc.gp_Pnt_3(cx, cy, cz));
  const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const ax2 = scope.track(new oc.gp_Ax2_3(origin, dirZ));
  const circ = scope.track(new oc.gp_Circ_2(ax2, radius));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ));
  const edge = scope.track(mkEdge.Edge());
  return makeWireFromEdges(oc, [edge], scope);
}

/** 建立 3D 三次 B-Spline Wire（用於 S 曲線與拋物線拱門） */
function makeCubicInterpolatedWire(
  oc: OpenCascadeInstance,
  pts: readonly Vector3D[],
  scope: OCCTScope
): TopoDS_Wire {
  const n = pts.length;
  const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, n));
  for (let i = 0; i < n; i++) {
    const gp = scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
    arr.SetValue(i + 1, gp);
  }
  const degree = Math.min(3, n - 1);
  const numKnots = n - degree + 1;
  const knots = scope.track(new oc.TColStd_Array1OfReal_2(1, numKnots));
  const mults = scope.track(new oc.TColStd_Array1OfInteger_2(1, numKnots));
  for (let i = 1; i <= numKnots; i++) {
    knots.SetValue(i, (i - 1) / Math.max(1, numKnots - 1));
    mults.SetValue(i, i === 1 || i === numKnots ? degree + 1 : 1);
  }
  const bspline = scope.trackTransient(
    new oc.Geom_BSplineCurve_1(arr, knots, mults, degree, false)
  );
  const handle = scope.track(new oc.Handle_Geom_Curve_2(bspline));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(handle));
  const edge = scope.track(mkEdge.Edge());
  return makeWireFromEdges(oc, [edge], scope);
}

/** 1D 辛普森數值積分 */
function simpson1D(fn: (t: number) => number, a: number, b: number, n = 200): number {
  const h = (b - a) / n;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < n; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * fn(a + i * h);
  }
  return (sum * h) / 3;
}

/** 2D 辛普森數值面積積分 ||∂S/∂u × ∂S/∂v|| */
function simpsonSurfaceArea2D(
  surface: (u: number, v: number) => Vector3D,
  u0: number,
  u1: number,
  v0: number,
  v1: number,
  nu = 60,
  nv = 60
): number {
  const eps = 1e-5;
  const integrand = (u: number, v: number): number => {
    const du1 = surface(Math.min(u1, u + eps), v);
    const du0 = surface(Math.max(u0, u - eps), v);
    const duDen = Math.min(u1, u + eps) - Math.max(u0, u - eps);
    const su: Vector3D = {
      x: (du1.x - du0.x) / duDen,
      y: (du1.y - du0.y) / duDen,
      z: (du1.z - du0.z) / duDen,
    };

    const dv1 = surface(u, Math.min(v1, v + eps));
    const dv0 = surface(u, Math.max(v0, v - eps));
    const dvDen = Math.min(v1, v + eps) - Math.max(v0, v - eps);
    const sv: Vector3D = {
      x: (dv1.x - dv0.x) / dvDen,
      y: (dv1.y - dv0.y) / dvDen,
      z: (dv1.z - dv0.z) / dvDen,
    };

    const cx = su.y * sv.z - su.z * sv.y;
    const cy = su.z * sv.x - su.x * sv.z;
    const cz = su.x * sv.y - su.y * sv.x;
    return Math.hypot(cx, cy, cz);
  };

  return simpson1D((v) => simpson1D((u) => integrand(u, v), u0, u1, nu), v0, v1, nv);
}

// ============================================================================
// 6 大題無頭數學考卷
// ============================================================================

describe('P0 Stage 4: 掃出曲面（SURFACE_SWEEP）核心數學考卷', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  // --------------------------------------------------------------------------
  // Q1: PIPE_SHELL_NATIVE 封閉圓開管 + 開放線自動對齊
  // --------------------------------------------------------------------------
  it('Q1: PIPE_SHELL_NATIVE 開管精確 Pappus 面積 (solidCount===0) 與開放線 autoAlignProfile', () => {
    const scope = new OCCTScope();
    try {
      // --- 1A: 圓 r=5 在 XY 平面，沿 YZ 平面 R=20 四分之一圓弧 (0,0,0)->(0,20,-20) 掃出開管 ---
      const r = 5;
      const R = 20;
      const profileCircle = makeCircleWireOnXY(oc, 0, 0, 0, r, scope);

      const pStart = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const pMid = scope.track(
        new oc.gp_Pnt_3(0, R * (1 - Math.SQRT1_2), -R * Math.SQRT1_2)
      );
      const pEnd = scope.track(new oc.gp_Pnt_3(0, R, -R));
      const mkArc = scope.track(new oc.GC_MakeArcOfCircle_4(pStart, pMid, pEnd));
      const arcTrimmed = scope.trackTransient(mkArc.Value());
      const arcHandle = scope.trackTransient(new oc.Handle_Geom_Curve_2(arcTrimmed.get()));
      const arcEdge = scope.track(
        scope.track(new oc.BRepBuilderAPI_MakeEdge_24(arcHandle)).Edge()
      );
      const spineArc = makeWireFromEdges(oc, [arcEdge], scope);

      const res1A = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: profileCircle,
            isClosed: true,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 1, z: 0 },
            planeNormal: { x: 0, y: 0, z: 1 },
          },
        ],
        spineWire: spineArc,
        orientationMode: 'STANDARD',
        autoAlignProfile: true,
      });
      scope.track(res1A.shape);

      expect(res1A.dispatchedPath).toBe('PIPE_SHELL_NATIVE');
      const props1A = measureShapeProps(oc, res1A.shape, scope);
      expect(props1A.solidCount).toBe(0);
      expect(props1A.isValid).toBe(true);

      // Pappus-Guldinus 理論面積：A = (2πr) * (πR/2) = π^2 * r * R = 100π^2 ≈ 986.96044
      const expectedArea1A = Math.PI * Math.PI * r * R;
      expect(Math.abs(props1A.area - expectedArea1A) / expectedArea1A).toBeLessThan(1e-3);

      // 兩端未封蓋，自由邊界總長應等於兩個端圓周長 2 * (2πr) = 20π ≈ 62.83185
      const freeLen1A = measureFreeBoundaryLength(oc, res1A.shape, scope);
      const expectedFreeLen = 4 * Math.PI * r;
      expect(Math.abs(freeLen1A - expectedFreeLen) / expectedFreeLen).toBeLessThan(2e-3);

      // --- 1B: 遠端脊線 autoAlignProfile 剛體對齊驗證 ---
      const openLineEdge = makeLineEdge(oc, [-5, 0, 0], [5, 0, 0], scope);
      const openLineWire = makeWireFromEdges(oc, [openLineEdge], scope);
      const remoteSpineEdge = makeLineEdge(oc, [30, 0, 0], [30, 0, 40], scope);
      const remoteSpineWire = makeWireFromEdges(oc, [remoteSpineEdge], scope);

      const res1B = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: openLineWire,
            isClosed: false,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 1, z: 0 },
            planeNormal: { x: 0, y: 0, z: 1 },
          },
        ],
        spineWire: remoteSpineWire,
        orientationMode: 'STANDARD',
        autoAlignProfile: true,
      });
      scope.track(res1B.shape);

      const props1B = measureShapeProps(oc, res1B.shape, scope);
      expect(props1B.solidCount).toBe(0);
      expect(props1B.isValid).toBe(true);
      expect(props1B.area).toBeCloseTo(400.0, 1);
      expect(props1B.bbox.minX).toBeCloseTo(25.0, 1);
      expect(props1B.bbox.maxX).toBeCloseTo(35.0, 1);
      expect(props1B.bbox.minZ).toBeCloseTo(0.0, 1);
      expect(props1B.bbox.maxZ).toBeCloseTo(40.0, 1);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q2: Double-Reflection RMF 反曲點無翻轉 + 閉環 Holonomy 補償 + 扭轉縮放
  // --------------------------------------------------------------------------
  it('Q2: RMF 反曲點防翻轉、閉環 Holonomy 補償與 90° 扭轉 + 2x 線性縮放 ThruSections(false)', () => {
    const scope = new OCCTScope();
    try {
      // --- 2A: 三次 S 型平面曲線 P(t) = (40t, 15(t-0.5)^3, 0)，t=0.5 為反曲點 ---
      const nS = 40;
      const sPts: Vector3D[] = [];
      const sTans: Vector3D[] = [];
      const sArcs: number[] = [0];
      for (let i = 0; i <= nS; i++) {
        const t = i / nS;
        const p: Vector3D = { x: 40 * t, y: 15 * Math.pow(t - 0.5, 3), z: 0 };
        const dx = 40;
        const dy = 45 * Math.pow(t - 0.5, 2);
        const norm = Math.hypot(dx, dy);
        sPts.push(p);
        sTans.push({ x: dx / norm, y: dy / norm, z: 0 });
        if (i > 0) {
          const prev = sPts[i - 1];
          sArcs.push(sArcs[i - 1] + Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z));
        }
      }

      const rmfS = computeDoubleReflectionRMF(sPts, sTans, sArcs, {
        initialNormal: { x: 0, y: 0, z: 1 },
        isClosedG1: false,
      });
      let minDot = 1;
      for (let i = 0; i < rmfS.frames.length - 1; i++) {
        const a = rmfS.frames[i].normal;
        const b = rmfS.frames[i + 1].normal;
        minDot = Math.min(minDot, a.x * b.x + a.y * b.y + a.z * b.z);
      }
      expect(minDot).toBeGreaterThan(0.999);

      // 精確 Bézier 對應三次 S 曲線控制點（使 OCCT Wire 精確等價 P(t)）
      const bezierPts: Vector3D[] = [
        { x: 0, y: -1.875, z: 0 },
        { x: 40 / 3, y: 1.875, z: 0 },
        { x: 80 / 3, y: -1.875, z: 0 },
        { x: 40, y: 1.875, z: 0 },
      ];
      const sCurveWire = makeCubicInterpolatedWire(oc, bezierPts, scope);
      const stripProfileEdge = makeLineEdge(oc, [0, -1.875, -5], [0, -1.875, 5], scope);
      const stripProfileWire = makeWireFromEdges(oc, [stripProfileEdge], scope);

      const res2A = makeSurfaceSweep(oc, {
        profiles: [{ wire: stripProfileWire, isClosed: false }],
        spineWire: sCurveWire,
        orientationMode: 'RMF_CUSTOM',
        autoAlignProfile: false,
        stationCount: 28,
      });
      scope.track(res2A.shape);

      expect(res2A.dispatchedPath).toBe('RMF_THRU_SECTIONS');
      const props2A = measureShapeProps(oc, res2A.shape, scope);
      expect(props2A.solidCount).toBe(0);
      expect(props2A.isValid).toBe(true);

      const exactSLength = simpson1D(
        (t) => Math.hypot(40, 45 * Math.pow(t - 0.5, 2)),
        0,
        1,
        200
      );
      const expectedArea2A = 10 * exactSLength;
      expect(Math.abs(props2A.area - expectedArea2A) / expectedArea2A).toBeLessThan(2e-3);
      expect(props2A.bbox.minZ).toBeCloseTo(-5.0, 1);
      expect(props2A.bbox.maxZ).toBeCloseTo(5.0, 1);

      // --- 2B: 非平面 3D 閉環 Holonomy 補償驗證 ---
      const nLoop = 120;
      const loopPts: Vector3D[] = [];
      const loopTans: Vector3D[] = [];
      const loopArcs: number[] = [0];
      for (let i = 0; i <= nLoop; i++) {
        const t = (2 * Math.PI * i) / nLoop;
        const p: Vector3D = {
          x: 25 * Math.cos(t),
          y: 25 * Math.sin(t),
          z: 6 * Math.sin(2 * t) + 3 * Math.cos(3 * t),
        };
        const dx = -25 * Math.sin(t);
        const dy = 25 * Math.cos(t);
        const dz = 12 * Math.cos(2 * t) - 9 * Math.sin(3 * t);
        const len = Math.hypot(dx, dy, dz);
        loopPts.push(p);
        loopTans.push({ x: dx / len, y: dy / len, z: dz / len });
        if (i > 0) {
          const prev = loopPts[i - 1];
          loopArcs.push(
            loopArcs[i - 1] + Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z)
          );
        }
      }
      const rmfClosed = computeDoubleReflectionRMF(loopPts, loopTans, loopArcs, {
        isClosedG1: true,
      });
      expect(rmfClosed.compensatedClosed).toBe(true);
      expect(Math.abs(rmfClosed.holonomyAngleRad)).toBeGreaterThan(5e-3);
      const r0 = rmfClosed.frames[0].normal;
      const rN = rmfClosed.frames[rmfClosed.frames.length - 1].normal;
      const closureDot = r0.x * rN.x + r0.y * rN.y + r0.z * rN.z;
      expect(closureDot).toBeGreaterThan(0.999999);

      // --- 2C: 扭轉 90° + 線性縮放 1 -> 2 掃出螺旋扇葉曲面 ---
      const prof2C = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [-5, 0, 0], [5, 0, 0], scope)],
        scope
      );
      const spine2C = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [0, 0, 0], [0, 0, 50], scope)],
        scope
      );
      const res2C = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: prof2C,
            isClosed: false,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 1, z: 0 },
            planeNormal: { x: 0, y: 0, z: 1 },
          },
        ],
        spineWire: spine2C,
        orientationMode: 'RMF_CUSTOM',
        twistAngleDeg: 90,
        scalingMode: 'LINEAR_UNIFORM',
        endScaleFactor: 2.0,
        stationCount: 24,
      });
      scope.track(res2C.shape);

      expect(res2C.dispatchedPath).toBe('RMF_THRU_SECTIONS');
      const props2C = measureShapeProps(oc, res2C.shape, scope);
      expect(props2C.solidCount).toBe(0);
      expect(props2C.isValid).toBe(true);

      const expectedArea2C = simpsonSurfaceArea2D(
        (u, s) => {
          const scale = 1 + s;
          const theta = (Math.PI / 2) * s;
          return {
            x: u * scale * Math.cos(theta),
            y: u * scale * Math.sin(theta),
            z: 50 * s,
          };
        },
        -5,
        5,
        0,
        1,
        40,
        60
      );
      expect(Math.abs(props2C.area - expectedArea2C) / expectedArea2C).toBeLessThan(5e-3);
      expect(props2C.bbox.minY).toBeCloseTo(-10.0, 1);
      expect(props2C.bbox.maxY).toBeCloseTo(10.0, 1);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q3: 雙引導線非等向拉寬（寬度 2x，拱高嚴格不變）+ 保底牛頓二分求交
  // --------------------------------------------------------------------------
  it('Q3: DUAL_GUIDE_ANISOTROPIC 單軸拉寬保持拱高 y_max=4.0 不變 & 牛頓二分求交精度 < 1e-8', () => {
    const scope = new OCCTScope();
    try {
      const spine = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [0, 0, 0], [0, 0, 40], scope)],
        scope
      );
      const guideLeft = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [-5, 0, 0], [-10, 0, 40], scope)],
        scope
      );
      const guideRight = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [5, 0, 0], [10, 0, 40], scope)],
        scope
      );

      // 直接測試保底牛頓－二分求交器（於 z=20 處，左導引線理論交點為 (-7.5, 0, 20)）
      const hit = intersectGuideCurveWithNormalPlane(
        oc,
        guideLeft,
        { x: 0, y: 0, z: 20 },
        { x: 0, y: 0, z: 1 },
        scope
      );
      expect(hit.converged).toBe(true);
      expect(Math.abs(hit.point.z - 20)).toBeLessThan(1e-8);
      expect(Math.abs(hit.point.x - -7.5)).toBeLessThan(1e-6);

      // 二次 Bézier 拋物線拱門：P0=(-5,0,0), P1=(0,8,0), P2=(5,0,0) => u=0.5 時精確高度 y = 4.0
      const archWire = makeCubicInterpolatedWire(
        oc,
        [
          { x: -5, y: 0, z: 0 },
          { x: 0, y: 8, z: 0 },
          { x: 5, y: 0, z: 0 },
        ],
        scope
      );

      const res3 = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: archWire,
            isClosed: false,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 1, z: 0 },
            planeNormal: { x: 0, y: 0, z: 1 },
          },
        ],
        spineWire: spine,
        guideWires: [guideLeft, guideRight],
        guideContactMode: 'CONTACT',
        scalingMode: 'DUAL_GUIDE_ANISOTROPIC',
        orientationMode: 'RMF_CUSTOM',
        stationCount: 20,
      });
      scope.track(res3.shape);

      expect(res3.dispatchedPath).toBe('RMF_THRU_SECTIONS');
      const props3 = measureShapeProps(oc, res3.shape, scope);
      expect(props3.solidCount).toBe(0);
      expect(props3.isValid).toBe(true);

      // 寬度由 10 拉寬至 20 => x ∈ [-10, +10]
      expect(props3.bbox.minX).toBeCloseTo(-10.0, 1);
      expect(props3.bbox.maxX).toBeCloseTo(10.0, 1);
      // 拱高嚴格保持 4.0mm
      expect(props3.bbox.maxY).toBeGreaterThan(3.95);
      expect(props3.bbox.maxY).toBeLessThan(4.05);

      const expectedArea3 = simpsonSurfaceArea2D(
        (u, s) => {
          const xi = 2 * u - 1;
          return {
            x: (5 + 5 * s) * xi,
            y: 4 * (1 - xi * xi),
            z: 40 * s,
          };
        },
        0,
        1,
        0,
        1,
        40,
        40
      );
      expect(Math.abs(props3.area - expectedArea3) / expectedArea3).toBeLessThan(5e-3);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q4: G0 尖角強化（策略 A 圓角 / 策略 B 斜接）+ 曲率預檢 + 分岔脊線守衛
  // --------------------------------------------------------------------------
  it('Q4: G0 尖角 ROUND_CORNER/RIGHT_CORNER 精確面積、曲率自交預檢與分岔脊線攔截', () => {
    const scope = new OCCTScope();
    try {
      // L 型 90° 脊線：(0,0,0) -> (0,0,30) -> (30,0,30)
      const leg1 = makeLineEdge(oc, [0, 0, 0], [0, 0, 30], scope);
      const leg2 = makeLineEdge(oc, [0, 0, 30], [30, 0, 30], scope);
      const barWire = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [0, -4, 0], [0, 4, 0], scope)],
        scope
      );

      // --- 4A: 策略 A ROUND_CORNER (r = 6mm) ---
      const res4A = makeSurfaceSweep(oc, {
        profiles: [{ wire: barWire, isClosed: false }],
        spineEdges: [leg1, leg2],
        orientationMode: 'STANDARD',
        transitionMode: 'ROUND_CORNER',
        cornerFilletRadius: 6,
        autoAlignProfile: false,
      });
      scope.track(res4A.shape);

      const props4A = measureShapeProps(oc, res4A.shape, scope);
      expect(props4A.solidCount).toBe(0);
      expect(props4A.isValid).toBe(true);
      const expectedArea4A = 8 * (48 + 3 * Math.PI);
      expect(Math.abs(props4A.area - expectedArea4A) / expectedArea4A).toBeLessThan(2e-3);

      // --- 4B: 策略 B RIGHT_CORNER 精確斜接 ---
      const res4B = makeSurfaceSweep(oc, {
        profiles: [{ wire: barWire, isClosed: false }],
        spineEdges: [leg1, leg2],
        orientationMode: 'STANDARD',
        transitionMode: 'RIGHT_CORNER',
        autoAlignProfile: false,
      });
      scope.track(res4B.shape);

      const props4B = measureShapeProps(oc, res4B.shape, scope);
      expect(props4B.solidCount).toBe(0);
      expect(props4B.isValid).toBe(true);
      expect(Math.abs(props4B.area - 480.0) / 480.0).toBeLessThan(5e-3);

      // --- 4C-1: 內凹曲率自交預檢 ---
      const tightArcP1 = scope.track(new oc.gp_Pnt_3(5, 0, 0));
      const tightArcPM = scope.track(
        new oc.gp_Pnt_3(5 * Math.SQRT1_2, 5 * Math.SQRT1_2, 0)
      );
      const tightArcP2 = scope.track(new oc.gp_Pnt_3(0, 5, 0));
      const mkTight = scope.track(new oc.GC_MakeArcOfCircle_4(tightArcP1, tightArcPM, tightArcP2));
      const tightTrimmed = scope.trackTransient(mkTight.Value());
      const tightHandle = scope.trackTransient(new oc.Handle_Geom_Curve_2(tightTrimmed.get()));
      const tightEdge = scope.track(
        scope.track(new oc.BRepBuilderAPI_MakeEdge_24(tightHandle)).Edge()
      );
      const tightSpine = makeWireFromEdges(oc, [tightEdge], scope);
      const wideInwardProf = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [-1, 0, 0], [5, 0, 0], scope)],
        scope
      );

      expect(() =>
        makeSurfaceSweep(oc, {
          profiles: [{ wire: wideInwardProf, isClosed: false }],
          spineWire: tightSpine,
          orientationMode: 'STANDARD',
          autoAlignProfile: false,
          enableCurvatureCheck: true,
        })
      ).toThrow(/曲率|自交/);

      const dummyFrames = [
        {
          s: 0,
          arcLength: 0,
          u: 0,
          origin: { x: 5, y: 0, z: 0 },
          tangent: { x: 0, y: 1, z: 0 },
          normal: { x: -1, y: 0, z: 0 },
          binormal: { x: 0, y: 0, z: 1 },
          curvature: 1 / 5,
        },
        {
          s: 1,
          arcLength: (Math.PI * 5) / 2,
          u: Math.PI / 2,
          origin: { x: 0, y: 5, z: 0 },
          tangent: { x: -1, y: 0, z: 0 },
          normal: { x: 0, y: -1, z: 0 },
          binormal: { x: 0, y: 0, z: 1 },
          curvature: 1 / 5,
        },
      ];
      const curvReport = checkSweepCurvatureSafety(
        dummyFrames,
        [
          { x: -1, y: 0, z: 0 },
          { x: 5, y: 0, z: 0 },
        ],
        dummyFrames[0]
      );
      expect(curvReport.safe).toBe(false);
      expect(curvReport.minJacobianRatio).toBeLessThanOrEqual(0.05);

      // --- 4C-2: T 型分岔脊線（頂點度數 = 3）拓撲守衛 ---
      const b1 = makeLineEdge(oc, [0, 0, 0], [10, 0, 0], scope);
      const b2 = makeLineEdge(oc, [10, 0, 0], [20, 0, 0], scope);
      const b3 = makeLineEdge(oc, [10, 0, 0], [10, 10, 0], scope);
      expect(() => orderEdgesIntoSingleSpine(oc, [b1, b2, b3], 1e-4, scope)).toThrow(
        /分岔|分支/
      );
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q5: DAGEngine 混合實體+曲面端到端閉環、快取命中與 SURFACE_THICKEN 連動
  // --------------------------------------------------------------------------
  it('Q5: DAGEngine 混合實體+SURFACE_SWEEP、指紋快取失效與 SURFACE_THICKEN 體積閉環', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const skPad: SketchFeature = {
      id: 'sk-pad',
      name: 'Sketch Pad',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        p1: { id: 'p1', type: 'LINE', start: { x: 50, y: 0 }, end: { x: 60, y: 0 }, isConstruction: false },
        p2: { id: 'p2', type: 'LINE', start: { x: 60, y: 0 }, end: { x: 60, y: 10 }, isConstruction: false },
        p3: { id: 'p3', type: 'LINE', start: { x: 60, y: 10 }, end: { x: 50, y: 10 }, isConstruction: false },
        p4: { id: 'p4', type: 'LINE', start: { x: 50, y: 10 }, end: { x: 50, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    const padBase: PadFeature = {
      id: 'pad-base',
      name: 'Pad Base',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-pad',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    const skSweepProf: SketchFeature = {
      id: 'sk-sweep-prof',
      name: 'Sweep Profile',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        sp1: { id: 'sp1', type: 'LINE', start: { x: -5, y: 0 }, end: { x: 5, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    const skSweepPath: SketchFeature = {
      id: 'sk-sweep-path',
      name: 'Sweep Path',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-right',
      plane: SKETCH_PLANE_RIGHT,
      entities: {
        arc1: {
          id: 'arc1',
          type: 'ARC',
          center: { x: 0, y: 20 },
          radius: 20,
          startAngle: -Math.PI / 2,
          endAngle: 0,
          isConstruction: false,
        },
      },
      constraints: {},
    };

    const surfSweep: SurfaceSweepFeature = {
      id: 'surf-sweep-1',
      name: 'Surface Sweep 1',
      type: 'SURFACE_SWEEP',
      isVisible: true,
      isSuppressed: false,
      profileSketchId: 'sk-sweep-prof',
      pathSketchId: 'sk-sweep-path',
      orientationMode: 'STANDARD',
      autoAlignProfile: true,
    };

    const doc: DocumentTree = {
      id: 'doc-p0-stage4',
      name: 'P0Stage4Hybrid',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Part1',
          tipFeatureId: null,
          placement: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          features: [skPad, padBase, skSweepProf, skSweepPath, surfSweep],
        },
      ],
    };

    // 1. 首次重算：實體 tip 不被曲面覆寫，且輸出獨立 SURFACE payload
    const payloads1 = dag.recomputeDocument(doc, oc);
    expect(doc.bodies[0].tipFeatureId).toBe('pad-base');
    expect(dag.getLastRecomputeMetadata()?.tipFeatureId).toBe('pad-base');
    const surfPayload = payloads1.find((p) => p.featureId === 'surf-sweep-1');
    expect(surfPayload?.bodyKind).toBe('SURFACE');
    expect(surfPayload!.facePositions.length).toBeGreaterThan(0);

    const checkScope = new OCCTScope();
    try {
      const surfShape = registry.get('surf-sweep-1');
      expect(surfShape).toBeDefined();
      const props = measureShapeProps(oc, surfShape!, checkScope);
      expect(props.solidCount).toBe(0);
      expect(Math.abs(props.area - 100 * Math.PI) / (100 * Math.PI)).toBeLessThan(2e-3);
    } finally {
      checkScope.dispose();
    }

    // 2. 原樣二次重算：100% 命中快取
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('surf-sweep-1')).toBe(false);

    // 3. 修改上游輪廓草圖寬度（10 -> 12）並改回 10：驗證依賴失效與指紋敏感度
    skSweepProf.entities.sp1 = {
      id: 'sp1',
      type: 'LINE',
      start: { x: -6, y: 0 },
      end: { x: 6, y: 0 },
      isConstruction: false,
    };
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('surf-sweep-1')).toBe(true);

    skSweepProf.entities.sp1 = {
      id: 'sp1',
      type: 'LINE',
      start: { x: -5, y: 0 },
      end: { x: 5, y: 0 },
      isConstruction: false,
    };
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('surf-sweep-1')).toBe(true);

    // 4. 串接下游 SURFACE_THICKEN（厚度 2.0mm 雙側加厚，合併基準實體）
    const surfThicken: SurfaceThickenFeature = {
      id: 'thicken-1',
      name: 'Thicken 1',
      type: 'SURFACE_THICKEN',
      isVisible: true,
      isSuppressed: false,
      targetSurfaceFeatureId: 'surf-sweep-1',
      thickness: 2.0,
      thicknessSide: 'BOTH_SIDES',
      mergeSolids: true,
    };
    doc.bodies[0].features.push(surfThicken);

    const payloads2 = dag.recomputeDocument(doc, oc);
    expect(payloads2.find((p) => p.featureId === 'surf-sweep-1')).toBeUndefined();
    expect(doc.bodies[0].tipFeatureId).toBe('thicken-1');

    const finalScope = new OCCTScope();
    try {
      const tipShape = registry.get('thicken-1');
      expect(tipShape).toBeDefined();
      const propsFinal = measureShapeProps(oc, tipShape!, finalScope);
      expect(propsFinal.isValid).toBe(true);
      const expectedTotalVol = 1000 + 2.0 * 100 * Math.PI;
      expect(Math.abs(propsFinal.volume - expectedTotalVol) / expectedTotalVol).toBeLessThan(1e-2);
    } finally {
      finalScope.dispose();
    }

    registry.clear();
  });

  // --------------------------------------------------------------------------
  // Q6: WASM Heap 零洩漏壓力測試
  // --------------------------------------------------------------------------
  it('Q6: 20 輪交替執行 RMF + 2-Rail 非等向掃出 + Sewing，WASM HEAPU8 成長量嚴格為 0', async () => {
    const freshOc = await loadFreshOCCT();
    let heapAfterWarmup = 0;
    const getHeapLen = (): number => {
      const mem = (freshOc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      return mem ? mem.length : 0;
    };

    for (let i = 0; i < 20; i++) {
      const loopScope = new OCCTScope();
      try {
        const spine = makeWireFromEdges(
          freshOc,
          [makeLineEdge(freshOc, [0, 0, 0], [0, 0, 40], loopScope)],
          loopScope
        );
        const guideL = makeWireFromEdges(
          freshOc,
          [makeLineEdge(freshOc, [-5, 0, 0], [-8 - (i % 3), 0, 40], loopScope)],
          loopScope
        );
        const guideR = makeWireFromEdges(
          freshOc,
          [makeLineEdge(freshOc, [5, 0, 0], [8 + (i % 3), 0, 40], loopScope)],
          loopScope
        );
        const arch = makeCubicInterpolatedWire(
          freshOc,
          [
            { x: -5, y: 0, z: 0 },
            { x: 0, y: 8, z: 0 },
            { x: 5, y: 0, z: 0 },
          ],
          loopScope
        );

        const res = makeSurfaceSweep(freshOc, {
          profiles: [{ wire: arch, isClosed: false }],
          spineWire: spine,
          guideWires: [guideL, guideR],
          guideContactMode: 'CONTACT',
          scalingMode: 'DUAL_GUIDE_ANISOTROPIC',
          orientationMode: 'RMF_CUSTOM',
          previewMode: i % 2 === 0,
          stationCount: i % 2 === 0 ? 12 : 20,
        });
        loopScope.track(res.shape);
        expect(res.shape.IsNull()).toBe(false);
        expect(res.quality.solidCount).toBe(0);
      } finally {
        loopScope.dispose();
        expect(loopScope.size).toBe(0);
      }

      if (i === 4) {
        heapAfterWarmup = getHeapLen();
      }
    }

    const heapFinal = getHeapLen();
    expect(heapFinal - heapAfterWarmup).toBe(0);
  }, 120000);

  it('Q7: 開放脊線反序時截面位於 frames[last] 不觸發錯位平移，遠離兩端時仍正常 autoAlignProfile', () => {
    const scope = new OCCTScope();
    try {
      // 反序開放脊線：frames[0] = (25, 30, 0)，frames[last] = (25, 0, 0)
      const reversedSpine = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [25, 30, 0], [25, 0, 0], scope)],
        scope
      );
      const profAtLast = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [25, 0, -10], [25, 0, 10], scope)],
        scope
      );

      // 1. planeOrigin 為 [0,0,0]，但截面實體位於 frames[last]=[25,0,0] 且法向平行
      const resEnd = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: profAtLast,
            isClosed: false,
            planeOrigin: { x: 0, y: 0, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 0, z: -1 },
            planeNormal: { x: 0, y: 1, z: 0 },
          },
        ],
        spineWire: reversedSpine,
        orientationMode: 'STANDARD',
        autoAlignProfile: true,
        enableCurvatureCheck: true,
      });
      scope.track(resEnd.shape);
      expect(resEnd.shape.IsNull()).toBe(false);
      const boxEnd = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(resEnd.shape, boxEnd, false);
      expect(boxEnd.CornerMin().X()).toBeCloseTo(25, 3);
      expect(boxEnd.CornerMax().X()).toBeCloseTo(25, 3);
      expect(boxEnd.CornerMin().Y()).toBeCloseTo(0, 3);
      expect(boxEnd.CornerMax().Y()).toBeCloseTo(30, 3);

      // 2. 截面遠離兩端 ([100,100,-10..10])，autoAlignProfile 仍須正常對齊到 frames[0]=[25,30,0]
      const profFar = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [100, 100, -10], [100, 100, 10], scope)],
        scope
      );
      const resFar = makeSurfaceSweep(oc, {
        profiles: [
          {
            wire: profFar,
            isClosed: false,
            planeOrigin: { x: 100, y: 100, z: 0 },
            planeXDir: { x: 1, y: 0, z: 0 },
            planeYDir: { x: 0, y: 0, z: -1 },
            planeNormal: { x: 0, y: 1, z: 0 },
          },
        ],
        spineWire: reversedSpine,
        orientationMode: 'STANDARD',
        autoAlignProfile: true,
        enableCurvatureCheck: true,
      });
      scope.track(resFar.shape);
      expect(resFar.shape.IsNull()).toBe(false);
      const boxFar = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(resFar.shape, boxFar, false);
      expect(boxFar.CornerMin().X()).toBeCloseTo(25, 3);
      expect(boxFar.CornerMax().X()).toBeCloseTo(25, 3);
      expect(boxFar.CornerMin().Y()).toBeCloseTo(0, 3);
      expect(boxFar.CornerMax().Y()).toBeCloseTo(30, 3);
    } finally {
      scope.dispose();
    }
  });
});
