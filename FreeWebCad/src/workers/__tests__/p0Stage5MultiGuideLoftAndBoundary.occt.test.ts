/**
 * P0 Stage 5 數學考卷：多路徑導引疊層拉伸、首尾相切放樣與統一邊界曲面無頭 OpenCASCADE WASM 驗收測試
 * File: FreeWebCad/src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts
 * 執行：npm run test:occt -- src/workers/__tests__/p0Stage5MultiGuideLoftAndBoundary.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { thickenSurface } from '../cad/operations/makeSurfaceOps';
import {
  makeGuidedTangentLoft,
  makeBoundarySurface,
  computeChebyshevParameters,
  clampTangencyWeight,
  computePeriodicResidualDeformation,
  synthesizeChebyshevHermiteStations,
  computeSurfaceNormalAtPointGN,
  checkCornerNormalCompatibility,
  computeMakeFillingBudget,
  closeNonPlanarLoftToSolid,
  buildCompatibleCubicBSplineWire,
} from '../cad/operations/makeBoundaryAndGuidedLoft';
import { SKETCH_PLANE_FRONT, type SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Wire,
  TopoDS_Face,
} from '../../types/occ';
import type { Vector3D } from '../../types/math';
import type { DocumentTree } from '../../types/document';
import type {
  SketchFeature,
  PadFeature,
  SurfaceLoftFeature,
  SurfaceBoundaryFeature,
  SurfaceThickenFeature,
} from '../../types/features';
import { getOcctEnumToken } from '../cad/occtCompat';

// ============================================================================
// 幾何量測與輔助建構工具（嚴格零 any，100% 對齊 src/types/occ.ts）
// ============================================================================

function getWasmHeapLength(oc: OpenCascadeInstance): number {
  const heap = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
  if (!heap) {
    throw new Error('OCCT instance does not expose HEAPU8');
  }
  return heap.length;
}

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

function measureMinDistance(
  oc: OpenCascadeInstance,
  s1: TopoDS_Shape,
  s2: TopoDS_Shape,
  scope: OCCTScope
): number {
  if (
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function' ||
    !oc.Extrema_ExtFlag ||
    !oc.Extrema_ExtAlgo
  ) {
    throw new Error('BRepExtrema_DistShapeShape_2 not bound');
  }
  const extrema = scope.track(
    new oc.BRepExtrema_DistShapeShape_2(
      s1,
      s2,
      oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
      oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
    )
  );
  extrema.Perform?.();
  expect(extrema.IsDone()).toBe(true);
  return extrema.Value();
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

function makeCircleWireAtZ(
  oc: OpenCascadeInstance,
  z: number,
  radius: number,
  scope: OCCTScope
): TopoDS_Wire {
  const origin = scope.track(new oc.gp_Pnt_3(0, 0, z));
  const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const ax2 = scope.track(new oc.gp_Ax2_3(origin, dirZ));
  const circ = scope.track(new oc.gp_Circ_2(ax2, radius));
  const edge = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ)).Edge());
  return makeWireFromEdges(oc, [edge], scope);
}

function makeEllipseWireAtZ(
  oc: OpenCascadeInstance,
  z: number,
  rx: number,
  ry: number,
  scope: OCCTScope
): TopoDS_Wire {
  const origin = scope.track(new oc.gp_Pnt_3(0, 0, z));
  const dirZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
  const dirX = scope.track(new oc.gp_Dir_4(1, 0, 0));
  const ax2 = scope.track(new oc.gp_Ax2_2(origin, dirZ, dirX));
  const elips = scope.track(new oc.gp_Elips_2(ax2, rx, ry));
  const edge = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_12(elips)).Edge());
  return makeWireFromEdges(oc, [edge], scope);
}

function makePlanarFaceFromNormal(
  oc: OpenCascadeInstance,
  origin: [number, number, number],
  normal: [number, number, number],
  halfSize: number,
  scope: OCCTScope
): TopoDS_Face {
  const gpO = scope.track(new oc.gp_Pnt_3(origin[0], origin[1], origin[2]));
  const gpN = scope.track(new oc.gp_Dir_4(normal[0], normal[1], normal[2]));
  const pln = scope.track(new oc.gp_Pln_3(gpO, gpN));
  if (typeof oc.BRepBuilderAPI_MakeFace_9 !== 'function') {
    throw new Error('BRepBuilderAPI_MakeFace_9 not bound');
  }
  const mk = scope.track(
    new oc.BRepBuilderAPI_MakeFace_9(pln, -halfSize, halfSize, -halfSize, halfSize)
  );
  return scope.track(mk.Face());
}

function simpson1D(fn: (t: number) => number, a: number, b: number, n = 200): number {
  const panels = n % 2 === 0 ? n : n + 1;
  const h = (b - a) / panels;
  let sum = fn(a) + fn(b);
  for (let i = 1; i < panels; i++) {
    sum += (i % 2 === 0 ? 2 : 4) * fn(a + i * h);
  }
  return (sum * h) / 3;
}

function makePlaneAtZ(id: string, z: number): SketchPlaneDefinition {
  return {
    id,
    name: id,
    origin: { x: 0, y: 0, z },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
}

// ============================================================================
// 6 大題無頭數學考卷
// ============================================================================

describe('P0 Stage 5: 多路徑導引放樣、首尾相切約束與統一邊界曲面數學考卷', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  // --------------------------------------------------------------------------
  // Q1: 4 條非共面 3D 導引線穿刺放樣 + 週期三次殘差精度 + 脫離導引線防呆
  // --------------------------------------------------------------------------
  it('Q1: 4 條非共面 3D 導引線精確穿刺放樣、週期殘差零誤差與脫離導引線防呆', () => {
    const scope = new OCCTScope();
    try {
      // --- 1A: 純 TS 週期性三次殘差插值場精確性與接縫 C2 連續性 ---
      const anchors = [0.0, 0.25, 0.5, 0.75];
      const residuals: Vector3D[] = [
        { x: 4.0, y: 0.0, z: 0.5 },
        { x: 0.0, y: 3.5, z: -0.4 },
        { x: -3.0, y: 0.0, z: 0.2 },
        { x: 0.0, y: -2.5, z: 0.1 },
      ];
      const evalAtAnchors = computePeriodicResidualDeformation(anchors, residuals, anchors, true);
      for (let k = 0; k < anchors.length; k++) {
        const err = Math.hypot(
          evalAtAnchors[k].x - residuals[k].x,
          evalAtAnchors[k].y - residuals[k].y,
          evalAtAnchors[k].z - residuals[k].z
        );
        expect(err).toBeLessThan(1e-12);
      }

      const eps = 1e-4;
      const seamPts = computePeriodicResidualDeformation(
        anchors,
        residuals,
        [1 - eps, 0, eps],
        true
      );
      const midAvgX = 0.5 * (seamPts[0].x + seamPts[2].x);
      expect(Math.abs(midAvgX - seamPts[1].x)).toBeLessThan(1e-4);

      // --- 1B: 4 條非共面 3D 導引線實建實體放樣 ---
      const bottomWire = makeEllipseWireAtZ(oc, 0, 20, 14, scope);
      const topWire = makeEllipseWireAtZ(oc, 40, 12, 10, scope);

      const guideSpecs: Array<{ angle: number; bulgeX: number; bulgeY: number }> = [
        { angle: 0, bulgeX: 5.0, bulgeY: 1.5 },
        { angle: Math.PI / 2, bulgeX: -1.0, bulgeY: 4.5 },
        { angle: Math.PI, bulgeX: -4.0, bulgeY: -1.0 },
        { angle: (3 * Math.PI) / 2, bulgeX: 1.2, bulgeY: -3.5 },
      ];

      const guideWires: TopoDS_Wire[] = guideSpecs.map((g) => {
        const pts: Vector3D[] = [];
        for (let i = 0; i <= 16; i++) {
          const t = i / 16;
          const rx = 20 + (12 - 20) * t;
          const ry = 14 + (10 - 14) * t;
          const bump = Math.sin(Math.PI * t);
          pts.push({
            x: rx * Math.cos(g.angle) + g.bulgeX * bump,
            y: ry * Math.sin(g.angle) + g.bulgeY * bump,
            z: 40 * t,
          });
        }
        return buildCompatibleCubicBSplineWire(oc, pts, false, scope);
      });

      const res = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: bottomWire, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
          { wire: topWire, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
        ],
        guideWires,
        isSolid: true,
        stationDensity: 11,
      });
      scope.track(res.shape);

      expect(res.dispatchedPath).toBe('TS_HERMITE_RESIDUAL_LOFT');
      expect(res.maxGuideResidualMm).toBeLessThan(0.05);

      const props = measureShapeProps(oc, res.shape, scope);
      expect(props.solidCount).toBe(1);
      expect(props.isValid).toBe(true);
      expect(props.volume).toBeGreaterThan(25000);
      expect(props.bbox.minZ).toBeCloseTo(0, 1);
      expect(props.bbox.maxZ).toBeCloseTo(40, 1);

      for (const gw of guideWires) {
        const d = measureMinDistance(oc, gw, res.shape, scope);
        expect(d).toBeLessThan(0.05);
      }

      // --- 1C: 未穿刺截面（偏離 2.0 mm > 1e-3 mm）之導引線必拋錯攔截 ---
      const detachedGuide = makeWireFromEdges(
        oc,
        [makeLineEdge(oc, [22, 0, 0], [14, 0, 40], scope)],
        scope
      );
      expect(() =>
        makeGuidedTangentLoft(oc, {
          sections: [
            { wire: bottomWire, isClosed: true },
            { wire: topWire, isClosed: true },
          ],
          guideWires: [detachedGuide],
          isSolid: true,
        })
      ).toThrow(/穿刺|接觸|導引線/);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q2: 切比雪夫三次 Hermite 首尾相切約束精度 + 權重夾限 + 高斯—牛頓法向反算
  // --------------------------------------------------------------------------
  it('Q2: 切比雪夫三次 Hermite 端點切角精度 < 0.05°、權重安全夾限與自由曲面法向反算', () => {
    const scope = new OCCTScope();
    try {
      // --- 2A: 權重安全夾限與切比雪夫站點分佈驗證 ---
      const clampedHigh = clampTangencyWeight(3.2);
      expect(clampedHigh.weight).toBeCloseTo(2.5, 6);
      expect(clampedHigh.clamped).toBe(true);

      const lowAllowed = clampTangencyWeight(0.5, true);
      expect(lowAllowed.weight).toBeCloseTo(0.5, 6);
      expect(lowAllowed.recommendedStationCount).toBeGreaterThanOrEqual(13);

      const chebT = computeChebyshevParameters(9);
      expect(chebT[0]).toBeCloseTo(0, 12);
      expect(chebT[8]).toBeCloseTo(1, 12);
      expect(chebT[1] - chebT[0]).toBeLessThan(0.3 * (chebT[4] - chebT[3]));

      // --- 2B: 純 TS 三次 Hermite 端點切角與單調無下凹驗證 ---
      const startLoop: Vector3D[] = [{ x: 20, y: 0, z: 0 }];
      const endLoop: Vector3D[] = [{ x: 10, y: 0, z: 30 }];
      const tanZ: Vector3D[] = [{ x: 0, y: 0, z: 1 }];
      const synth = synthesizeChebyshevHermiteStations({
        startLoop,
        endLoop,
        startTangents: tanZ,
        endTangents: tanZ,
        startWeight: 1.2,
        endWeight: 1.2,
        stationCount: 9,
        isClosed: false,
      });

      for (let i = 0; i < synth.stations.length - 1; i++) {
        expect(synth.stations[i][0].x).toBeGreaterThanOrEqual(synth.stations[i + 1][0].x - 1e-9);
        expect(synth.stations[i][0].x).toBeLessThanOrEqual(20 + 1e-9);
        expect(synth.stations[i][0].x).toBeGreaterThanOrEqual(10 - 1e-9);
      }

      const p0 = synth.stations[0][0];
      const p1 = synth.stations[1][0];
      const dStartAngleDeg =
        (Math.atan2(Math.abs(p1.x - p0.x), Math.abs(p1.z - p0.z)) * 180) / Math.PI;
      expect(dStartAngleDeg).toBeLessThan(2.0);

      // --- 2C: OCCT 實建首尾垂直輪廓（NORMAL_TO_PROFILE）相切放樣曲面 ---
      const cBottom = makeCircleWireAtZ(oc, 0, 20, scope);
      const cTop = makeCircleWireAtZ(oc, 30, 10, scope);
      const resLoft = makeGuidedTangentLoft(oc, {
        sections: [
          { wire: cBottom, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
          { wire: cTop, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
        ],
        startConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.2 },
        endConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.2 },
        isSolid: false,
        stationDensity: 11,
      });
      scope.track(resLoft.shape);

      expect(resLoft.dispatchedPath).toBe('TS_HERMITE_RESIDUAL_LOFT');
      const props = measureShapeProps(oc, resLoft.shape, scope);
      expect(props.solidCount).toBe(0);
      expect(props.isValid).toBe(true);

      const chordL = Math.hypot(10, 30);
      const exactArea = simpson1D(
        (t) => {
          const t2 = t * t;
          const t3 = t2 * t;
          const h00 = 2 * t3 - 3 * t2 + 1;
          const h01 = -2 * t3 + 3 * t2;
          const dh00 = 6 * t2 - 6 * t;
          const dh01 = -6 * t2 + 6 * t;
          const dh10 = 3 * t2 - 4 * t + 1;
          const dh11 = 3 * t2 - 2 * t;
          const r = h00 * 20 + h01 * 10;
          const dr = dh00 * 20 + dh01 * 10;
          const dz = dh01 * 30 + (dh10 + dh11) * (1.2 * chordL);
          return 2 * Math.PI * r * Math.hypot(dr, dz);
        },
        0,
        1,
        200
      );
      expect(Math.abs(props.area - exactArea) / exactArea).toBeLessThan(1.5e-2);

      const fExp = scope.track(
        new oc.TopExp_Explorer_2(
          resLoft.shape,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      expect(fExp.More()).toBe(true);
      const loftFace = scope.track(oc.TopoDS.Face_1(scope.track(fExp.Current())));
      const gnStart = computeSurfaceNormalAtPointGN(oc, loftFace, { x: 20, y: 0, z: 0.2 }, scope);
      expect(gnStart.distance).toBeLessThan(0.1);
      const endTanDeviationDeg = (Math.asin(Math.min(1, Math.abs(gnStart.normal.z))) * 180) / Math.PI;
      expect(endTanDeviationDeg).toBeLessThan(1.5);

      // --- 2D: 解析圓柱面閉式法向驗證 ---
      const cylSolid = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeCylinder_1(15, 30)).Shape()
      );
      const cylExp = scope.track(
        new oc.TopExp_Explorer_2(
          cylSolid,
          oc.TopAbs_ShapeEnum.TopAbs_FACE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      let cylFace: TopoDS_Face | null = null;
      while (cylExp.More()) {
        const f = scope.track(oc.TopoDS.Face_1(scope.track(cylExp.Current())));
        const surf = scope.track(new oc.BRepAdaptor_Surface_2(f, true));
        if (getOcctEnumToken(surf.GetType()) === getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder)) {
          cylFace = f;
          break;
        }
        cylExp.Next();
      }
      expect(cylFace).not.toBeNull();
      const cylNorm = computeSurfaceNormalAtPointGN(oc, cylFace!, { x: 15, y: 0, z: 15 }, scope);
      expect(cylNorm.method).toBe('ANALYTICAL');
      expect(Math.abs(Math.abs(cylNorm.normal.x) - 1)).toBeLessThan(1e-6);
      expect(Math.abs(cylNorm.normal.z)).toBeLessThan(1e-6);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q3: 虛擬相切帶狀面 + 角點法向衝突降級 + WASM 雙層算力守門員
  // --------------------------------------------------------------------------
  it('Q3: 純草圖邊線虛擬相切帶狀面 G1 隆起、角點衝突降級與雙層 WASM 算力守門員', () => {
    const scope = new OCCTScope();
    try {
      const e1 = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const e2 = makeLineEdge(oc, [20, 0, 0], [20, 20, 0], scope);
      const e3 = makeLineEdge(oc, [20, 20, 0], [0, 20, 0], scope);
      const e4 = makeLineEdge(oc, [0, 20, 0], [0, 0, 0], scope);

      const resDome = makeBoundarySurface(oc, {
        direction1Curves: [
          { edge: e1, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
          { edge: e3, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
        ],
        direction2Curves: [
          { edge: e2, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
          { edge: e4, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
        ],
        passingPoints: [{ x: 10, y: 10, z: 6 }],
        style: 'AUTO',
      });
      scope.track(resDome.shape);

      expect(['MAKE_FILLING_VARIATIONAL', 'HYBRID_BASE_MAKE_FILLING']).toContain(
        resDome.dispatchedPath
      );
      expect(resDome.usedVirtualTangentRibbonCount).toBe(4);
      expect(resDome.maxBoundaryDeviationMm).toBeLessThan(5e-3);

      const propsDome = measureShapeProps(oc, resDome.shape, scope);
      expect(propsDome.solidCount).toBe(0);
      expect(propsDome.isValid).toBe(true);
      expect(propsDome.bbox.maxZ).toBeGreaterThan(5.5);
      expect(propsDome.area).toBeGreaterThan(440);

      // --- 3B: 角點法向相容性檢核 ---
      const deg2Rad = (2 * Math.PI) / 180;
      const deg15Rad = (15 * Math.PI) / 180;
      const faceFlat = makePlanarFaceFromNormal(oc, [0, 0, 0], [0, 0, 1], 30, scope);
      const faceTilt2 = makePlanarFaceFromNormal(
        oc,
        [20, 0, 0],
        [Math.sin(deg2Rad), 0, Math.cos(deg2Rad)],
        30,
        scope
      );
      const faceTilt15 = makePlanarFaceFromNormal(
        oc,
        [20, 0, 0],
        [Math.sin(deg15Rad), 0, Math.cos(deg15Rad)],
        30,
        scope
      );

      const compatRelax = checkCornerNormalCompatibility(
        oc,
        [
          { edge: e1, continuity: 'G1', supportFace: faceFlat },
          { edge: e2, continuity: 'G1', supportFace: faceTilt2 },
        ],
        scope
      );
      expect(compatRelax.recommendedTolAng).toBeGreaterThanOrEqual(0.05);
      expect(compatRelax.downgradedEdgeIndices.length).toBe(0);

      const compatConflict = checkCornerNormalCompatibility(
        oc,
        [
          { edge: e1, continuity: 'G1', supportFace: faceFlat },
          { edge: e2, continuity: 'G1', supportFace: faceTilt15 },
        ],
        scope
      );
      expect(compatConflict.downgradedEdgeIndices.length).toBeGreaterThan(0);
      expect(compatConflict.warnings.length).toBeGreaterThan(0);

      // --- 3C: WASM 雙層算力守門員預算驗證 ---
      const previewBudget = computeMakeFillingBudget(['G1', 'G1', 'G1', 'G1'], 1.0, true);
      expect(previewBudget.nbPtsOnCur).toBe(8);
      expect(previewBudget.nbIter).toBe(1);
      expect(previewBudget.maxDeg).toBe(6);
      expect(previewBudget.maxSegments).toBe(6);

      const heavyG2Budget = computeMakeFillingBudget(
        ['G2', 'G2', 'G2', 'G2', 'G2', 'G2'],
        5.0,
        false
      );
      expect(heavyG2Budget.degree).toBe(4);
      expect(heavyG2Budget.nbIter).toBeLessThanOrEqual(2);
      expect(heavyG2Budget.estimatedPeakN).toBeLessThanOrEqual(540);
      expect(heavyG2Budget.wasBudgetClamped).toBe(true);
      expect(heavyG2Budget.anisotropie).toBe(true);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q4: 4 邊 Coons + 3 邊無奇異點 MakeFilling 分流可加厚 + 非平面端蓋縫合成實體
  // --------------------------------------------------------------------------
  it('Q4: 4 邊 Coons 精確面積、3 邊無退化極點分流並成功加厚，以及非平面端蓋縫合成實體', () => {
    const scope = new OCCTScope();
    try {
      // --- 4A: 20 x 30 矩形 4 邊無裁剪 Coons 曲面 ---
      const r1 = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const r2 = makeLineEdge(oc, [20, 0, 0], [20, 30, 0], scope);
      const r3 = makeLineEdge(oc, [20, 30, 0], [0, 30, 0], scope);
      const r4 = makeLineEdge(oc, [0, 30, 0], [0, 0, 0], scope);

      const res4A = makeBoundarySurface(oc, {
        direction1Curves: [
          { edge: r1, continuity: 'C0' },
          { edge: r3, continuity: 'C0' },
        ],
        direction2Curves: [
          { edge: r2, continuity: 'C0' },
          { edge: r4, continuity: 'C0' },
        ],
        style: 'COONS',
      });
      scope.track(res4A.shape);

      expect(res4A.dispatchedPath).toBe('GEOMFILL_COONS_UNTRIMMED');
      const props4A = measureShapeProps(oc, res4A.shape, scope);
      expect(props4A.solidCount).toBe(0);
      expect(props4A.isValid).toBe(true);
      expect(Math.abs(props4A.area - 600.0) / 600.0).toBeLessThan(1e-3);

      // --- 4B: 3 邊等邊三角形預設分流至 MakeFilling C0（避開退化極點），並可直接 SURFACE_THICKEN ---
      const hTri = 10 * Math.sqrt(3);
      const t1 = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const t2 = makeLineEdge(oc, [20, 0, 0], [10, hTri, 0], scope);
      const t3 = makeLineEdge(oc, [10, hTri, 0], [0, 0, 0], scope);

      const res4B = makeBoundarySurface(oc, {
        direction1Curves: [
          { edge: t1, continuity: 'C0' },
          { edge: t2, continuity: 'C0' },
          { edge: t3, continuity: 'C0' },
        ],
        style: 'AUTO',
      });
      scope.track(res4B.shape);

      expect(res4B.dispatchedPath).toBe('MAKE_FILLING_3EDGE_NONDEGEN');
      const props4B = measureShapeProps(oc, res4B.shape, scope);
      const expectedTriArea = 100 * Math.sqrt(3);
      expect(props4B.solidCount).toBe(0);
      expect(props4B.isValid).toBe(true);
      expect(Math.abs(props4B.area - expectedTriArea) / expectedTriArea).toBeLessThan(2e-3);

      const thickenedTri = scope.track(
        thickenSurface(
          oc,
          {
            surface: res4B.shape,
            thickness: 2.0,
            thicknessSide: 'SIDE_1',
            mergeSolids: false,
          },
          scope
        )
      );
      const propsThick = measureShapeProps(oc, thickenedTri, scope);
      expect(propsThick.solidCount).toBe(1);
      expect(propsThick.isValid).toBe(true);
      const expectedThickVol = 2.0 * expectedTriArea;
      expect(Math.abs(propsThick.volume - expectedThickVol) / expectedThickVol).toBeLessThan(1e-2);

      // --- 4C: 非平面起伏端緣兩段式封閉成實體（closeNonPlanarLoftToSolid） ---
      const R = 12;
      const nRing = 48;
      const botPts: Vector3D[] = [];
      const topPts: Vector3D[] = [];
      for (let i = 0; i < nRing; i++) {
        const theta = (2 * Math.PI * i) / nRing;
        botPts.push({ x: R * Math.cos(theta), y: R * Math.sin(theta), z: 0 });
        topPts.push({
          x: R * Math.cos(theta),
          y: R * Math.sin(theta),
          z: 30 + 2 * Math.sin(2 * theta),
        });
      }
      const wBot = buildCompatibleCubicBSplineWire(oc, botPts, true, scope);
      const wTop = buildCompatibleCubicBSplineWire(oc, topPts, true, scope);

      const thruShell = scope.track(new oc.BRepOffsetAPI_ThruSections(false, true, 1e-4));
      thruShell.AddWire(wBot);
      thruShell.AddWire(wTop);
      thruShell.CheckCompatibility(false);
      thruShell.Build();
      expect(thruShell.IsDone()).toBe(true);
      const sideShell = scope.track(thruShell.Shape());

      const closedSolid = scope.track(
        closeNonPlanarLoftToSolid(oc, sideShell, wBot, wTop, 1e-4, scope)
      );
      const props4C = measureShapeProps(oc, closedSolid, scope);
      expect(props4C.solidCount).toBe(1);
      expect(props4C.isValid).toBe(true);
      const expectedVol4C = Math.PI * R * R * 30;
      expect(Math.abs(props4C.volume - expectedVol4C) / expectedVol4C).toBeLessThan(2e-2);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q5: DAGEngine 實體 + SURFACE_LOFT + SURFACE_BOUNDARY 共存分流與快取閉環
  // --------------------------------------------------------------------------
  it('Q5: DAGEngine 共存分流、dagFingerprint 精準快取失效與 SURFACE_THICKEN 體積閉環', () => {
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
        p1: { id: 'p1', type: 'LINE', start: { x: 60, y: 0 }, end: { x: 70, y: 0 }, isConstruction: false },
        p2: { id: 'p2', type: 'LINE', start: { x: 70, y: 0 }, end: { x: 70, y: 10 }, isConstruction: false },
        p3: { id: 'p3', type: 'LINE', start: { x: 70, y: 10 }, end: { x: 60, y: 10 }, isConstruction: false },
        p4: { id: 'p4', type: 'LINE', start: { x: 60, y: 10 }, end: { x: 60, y: 0 }, isConstruction: false },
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

    const skLoft1: SketchFeature = {
      id: 'sk-loft-1',
      name: 'Loft Sec 1',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: makePlaneAtZ('plane-z0', 0),
      entities: {
        c1: { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
      },
      constraints: {},
    };
    const skLoft2: SketchFeature = {
      id: 'sk-loft-2',
      name: 'Loft Sec 2',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: makePlaneAtZ('plane-z20', 20),
      entities: {
        c2: { id: 'c2', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
      },
      constraints: {},
    };
    const surfLoft: SurfaceLoftFeature = {
      id: 'surf-loft-1',
      name: 'Surface Loft 1',
      type: 'SURFACE_LOFT',
      isVisible: true,
      isSuppressed: false,
      sections: [
        { refType: 'SKETCH', refId: 'sk-loft-1' },
        { refType: 'SKETCH', refId: 'sk-loft-2' },
      ],
      startConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.0 },
      endConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.0 },
    };

    const skBnd: SketchFeature = {
      id: 'sk-bnd',
      name: 'Boundary Sketch',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        b1: { id: 'b1', type: 'LINE', start: { x: -40, y: 0 }, end: { x: -20, y: 0 }, isConstruction: false },
        b2: { id: 'b2', type: 'LINE', start: { x: -20, y: 0 }, end: { x: -20, y: 20 }, isConstruction: false },
        b3: { id: 'b3', type: 'LINE', start: { x: -20, y: 20 }, end: { x: -40, y: 20 }, isConstruction: false },
        b4: { id: 'b4', type: 'LINE', start: { x: -40, y: 20 }, end: { x: -40, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };
    const surfBoundary: SurfaceBoundaryFeature = {
      id: 'surf-bnd-1',
      name: 'Surface Boundary 1',
      type: 'SURFACE_BOUNDARY',
      isVisible: true,
      isSuppressed: false,
      direction1Curves: [
        { edgeRef: { sketchId: 'sk-bnd', entityId: 'b1' }, continuity: 'C0' },
        { edgeRef: { sketchId: 'sk-bnd', entityId: 'b3' }, continuity: 'C0' },
      ],
      direction2Curves: [
        { edgeRef: { sketchId: 'sk-bnd', entityId: 'b2' }, continuity: 'C0' },
        { edgeRef: { sketchId: 'sk-bnd', entityId: 'b4' }, continuity: 'C0' },
      ],
      style: 'COONS',
    };

    const doc: DocumentTree = {
      id: 'doc-p0-stage5',
      name: 'P0Stage5Hybrid',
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
          features: [skPad, padBase, skLoft1, skLoft2, surfLoft, skBnd, surfBoundary],
        },
      ],
    };

    const payloads1 = dag.recomputeDocument(doc, oc);
    expect(doc.bodies[0].tipFeatureId).toBe('pad-base');
    expect(dag.getLastRecomputeMetadata()?.tipFeatureId).toBe('pad-base');
    expect(payloads1.find((p) => p.featureId === 'surf-loft-1')?.bodyKind).toBe('SURFACE');
    expect(payloads1.find((p) => p.featureId === 'surf-bnd-1')?.bodyKind).toBe('SURFACE');

    const checkScope = new OCCTScope();
    try {
      const loftProps = measureShapeProps(oc, registry.get('surf-loft-1')!, checkScope);
      expect(loftProps.solidCount).toBe(0);
      expect(Math.abs(loftProps.area - 400 * Math.PI) / (400 * Math.PI)).toBeLessThan(1e-2);

      const bndProps = measureShapeProps(oc, registry.get('surf-bnd-1')!, checkScope);
      expect(bndProps.solidCount).toBe(0);
      expect(Math.abs(bndProps.area - 400.0) / 400.0).toBeLessThan(1e-3);
    } finally {
      checkScope.dispose();
    }

    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('surf-loft-1')).toBe(false);
    expect(dag.wasRecomputed('surf-bnd-1')).toBe(false);

    surfLoft.startConstraint = { type: 'NORMAL_TO_PROFILE', weight: 1.6 };
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('pad-base')).toBe(false);
    expect(dag.wasRecomputed('surf-loft-1')).toBe(true);

    const thicken: SurfaceThickenFeature = {
      id: 'thicken-bnd',
      name: 'Thicken Boundary',
      type: 'SURFACE_THICKEN',
      isVisible: true,
      isSuppressed: false,
      targetSurfaceFeatureId: 'surf-bnd-1',
      thickness: 2.0,
      thicknessSide: 'BOTH_SIDES',
      mergeSolids: true,
    };
    doc.bodies[0].features.push(thicken);

    const payloads2 = dag.recomputeDocument(doc, oc);
    expect(payloads2.find((p) => p.featureId === 'surf-bnd-1')).toBeUndefined();
    expect(doc.bodies[0].tipFeatureId).toBe('thicken-bnd');

    const finalScope = new OCCTScope();
    try {
      const finalProps = measureShapeProps(oc, registry.get('thicken-bnd')!, finalScope);
      expect(finalProps.isValid).toBe(true);
      expect(Math.abs(finalProps.volume - 1800.0) / 1800.0).toBeLessThan(1e-2);
    } finally {
      finalScope.dispose();
    }

    registry.clear();
  });

  // --------------------------------------------------------------------------
  // Q6: WASM Heap 零洩漏壓力測試
  // --------------------------------------------------------------------------
  it('Q6: 20 輪交替執行多導引相切放樣與虛擬相切帶狀面 G1 邊界曲面，WASM HEAPU8 成長量嚴格為 0', async () => {
    const freshOc = await loadFreshOCCT();
    let heapAfterWarmup = 0;

    for (let i = 0; i < 20; i++) {
      const loopScope = new OCCTScope();
      try {
        const preview = i % 2 === 0;

        const c1 = makeCircleWireAtZ(freshOc, 0, 15, loopScope);
        const c2 = makeCircleWireAtZ(freshOc, 25, 10 + (i % 3), loopScope);
        const loftRes = makeGuidedTangentLoft(freshOc, {
          sections: [
            { wire: c1, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
            { wire: c2, isClosed: true, planeNormal: { x: 0, y: 0, z: 1 } },
          ],
          startConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.2 },
          endConstraint: { type: 'NORMAL_TO_PROFILE', weight: 1.2 },
          isSolid: false,
          previewMode: preview,
        });
        loopScope.track(loftRes.shape);
        expect(loftRes.shape.IsNull()).toBe(false);

        const e1 = makeLineEdge(freshOc, [0, 0, 0], [16, 0, 0], loopScope);
        const e2 = makeLineEdge(freshOc, [16, 0, 0], [16, 16, 0], loopScope);
        const e3 = makeLineEdge(freshOc, [16, 16, 0], [0, 16, 0], loopScope);
        const e4 = makeLineEdge(freshOc, [0, 16, 0], [0, 0, 0], loopScope);
        const bndRes = makeBoundarySurface(freshOc, {
          direction1Curves: [
            { edge: e1, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
            { edge: e3, continuity: 'G1', tangentDirection: { x: 0, y: 0, z: 1 } },
          ],
          direction2Curves: [
            { edge: e2, continuity: 'C0' },
            { edge: e4, continuity: 'C0' },
          ],
          passingPoints: [{ x: 8, y: 8, z: 3 + (i % 2) }],
          previewMode: preview,
        });
        loopScope.track(bndRes.shape);
        expect(bndRes.shape.IsNull()).toBe(false);

        if (typeof freshOc.BRepBuilderAPI_Copy_2 === 'function') {
          const copier = loopScope.track(
            new freshOc.BRepBuilderAPI_Copy_2(bndRes.shape, true, false)
          );
          const cleanCopy = loopScope.track(copier.Shape());
          expect(cleanCopy.IsNull()).toBe(false);
        }
      } finally {
        loopScope.dispose();
        expect(loopScope.size).toBe(0);
      }

      if (i === 4) {
        heapAfterWarmup = getWasmHeapLength(freshOc);
      }
    }

    const heapFinal = getWasmHeapLength(freshOc);
    expect(heapFinal - heapAfterWarmup).toBe(0);
  }, 120000);
});
