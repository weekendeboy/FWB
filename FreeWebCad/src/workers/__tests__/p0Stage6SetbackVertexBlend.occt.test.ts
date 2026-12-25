/**
 * P0 Stage 6 數學考卷：圓角頂點縮進（Setback Vertex Blend）無頭 OpenCASCADE WASM 驗收測試
 * File: FreeWebCad/src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts
 * 執行：npm run test:occt -- src/workers/__tests__/p0Stage6SetbackVertexBlend.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import {
  makeSetbackFillet,
  computeNaturalStopDistanceOnFace,
  validateVertexSetbackDistances,
  computeCubicBezierBridge2D,
  computeSetbackCenterGuidePoint,
  computeQuadRadialSubdivisionTopology,
  invertSurfaceUVDampedLM,
  buildSetbackBridgeEdgeOnFace,
} from '../cad/operations/makeSetbackFillet';
import { SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Compound,
  TopoDS_Solid,
  TopoDS_Face,
  TopoDS_Edge,
  BRep_Builder,
} from '../../types/occ';
import type { Vector3D } from '../../types/math';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { DocumentTree } from '../../types/document';
import type { SketchFeature, PadFeature, FilletFeature } from '../../types/features';

// ============================================================================
// 幾何量測與無 TopExp.MapShapesAndAncestors 輔助函式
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
  const bndLib = oc.BRepBndLib as unknown as {
    Add: (s: TopoDS_Shape, b: unknown, useTri?: boolean) => void;
    AddOptimal?: (s: TopoDS_Shape, b: unknown, useTri?: boolean, useShapeTol?: boolean) => void;
  };
  if (typeof bndLib.AddOptimal === 'function') {
    bndLib.AddOptimal(shape, bnd, false, false);
  } else {
    bndLib.Add(shape, bnd, false);
  }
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

function collectSolidsList(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Solid[] {
  const out: TopoDS_Solid[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    out.push(scope.track(oc.TopoDS.Solid_1(scope.track(exp.Current()))));
    exp.Next();
  }
  return out;
}

function findVertexRefNear(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  target: Vector3D,
  tol: number,
  scope: OCCTScope
): TopoSubShapeRef {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.vertexCount; i++) {
    const vtx = scope.track(oc.TopoDS.Vertex_1(subIndex.vertices[i]));
    const pt = scope.track(oc.BRep_Tool.Pnt(vtx));
    const d = Math.hypot(pt.X() - target.x, pt.Y() - target.y, pt.Z() - target.z);
    if (d <= tol) {
      return {
        persistentId: `${sourceFeatureId}:Vertex:${i}`,
        sourceFeatureId,
        subType: 'VERTEX',
        localIndex: i,
        fingerprint: computeSubShapeFingerprint(oc, subIndex.vertices[i], 'VERTEX', scope),
      };
    }
  }
  throw new Error(
    `測試輔助錯誤：找不到座標接近 (${target.x}, ${target.y}, ${target.z}) 的頂點`
  );
}

function findIncidentEdgeRefsAtVertex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceFeatureId: string,
  vertexPt: Vector3D,
  tol: number,
  scope: OCCTScope
): TopoSubShapeRef[] {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  const refs: TopoSubShapeRef[] = [];
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const edge = scope.track(oc.TopoDS.Edge_1(subIndex.edges[i]));
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const p1 = scope.track(curve.Value(curve.FirstParameter()));
    const p2 = scope.track(curve.Value(curve.LastParameter()));
    const d1 = Math.hypot(p1.X() - vertexPt.x, p1.Y() - vertexPt.y, p1.Z() - vertexPt.z);
    const d2 = Math.hypot(p2.X() - vertexPt.x, p2.Y() - vertexPt.y, p2.Z() - vertexPt.z);
    if (d1 <= tol || d2 <= tol) {
      refs.push({
        persistentId: `${sourceFeatureId}:Edge:${i}`,
        sourceFeatureId,
        subType: 'EDGE',
        localIndex: i,
        fingerprint: computeSubShapeFingerprint(oc, subIndex.edges[i], 'EDGE', scope),
      });
    }
  }
  return refs;
}

function makePrismSolidFromPolygon2D(
  oc: OpenCascadeInstance,
  pts2d: ReadonlyArray<[number, number]>,
  heightZ: number,
  scope: OCCTScope
): TopoDS_Shape {
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < pts2d.length; i++) {
    const a = pts2d[i];
    const b = pts2d[(i + 1) % pts2d.length];
    const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], 0));
    const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], 0));
    const mkE = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkE.Edge()));
  }
  const face = scope.track(
    new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkWire.Wire()), true).Face()
  );
  const vec = scope.track(new oc.gp_Vec_4(0, 0, heightZ));
  const prism = scope.track(new oc.BRepPrimAPI_MakePrism_1(face, vec, true, true));
  return scope.track(prism.Shape());
}

function makeRectSketchFeature(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
    entities: {
      [`${id}-l1`]: {
        id: `${id}-l1`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x0, y: y0 },
        end: { x: x1, y: y0 },
      },
      [`${id}-l2`]: {
        id: `${id}-l2`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x1, y: y0 },
        end: { x: x1, y: y1 },
      },
      [`${id}-l3`]: {
        id: `${id}-l3`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x1, y: y1 },
        end: { x: x0, y: y1 },
      },
      [`${id}-l4`]: {
        id: `${id}-l4`,
        type: 'LINE',
        isConstruction: false,
        start: { x: x0, y: y1 },
        end: { x: x0, y: y0 },
      },
    },
    constraints: {},
  };
}

function getWasmHeapLength(oc: OpenCascadeInstance): number {
  const heap = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
  return heap ? heap.length : 0;
}

function measureEdgeToShapeDistance(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
  targetShape: TopoDS_Shape,
  samples: number,
  scope: OCCTScope
): number {
  const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
  const u0 = curve.FirstParameter();
  const u1 = curve.LastParameter();
  let maxDist = 0;
  for (let i = 0; i <= samples; i++) {
    const u = u0 + ((u1 - u0) * i) / samples;
    const pt = scope.track(curve.Value(u));
    const vtx = scope.track(new oc.BRepBuilderAPI_MakeVertex(pt).Vertex());
    const dss = scope.track(
      new oc.BRepExtrema_DistShapeShape_2!(
        vtx,
        targetShape,
        oc.Extrema_ExtFlag?.Extrema_ExtFlag_MIN,
        oc.Extrema_ExtAlgo?.Extrema_ExtAlgo_Grad
      )
    );
    expect(dss.IsDone()).toBe(true);
    maxDist = Math.max(maxDist, dss.Value());
  }
  return maxDist;
}

// ============================================================================
// P0 Stage 6 數學考卷主體（6 大題）
// ============================================================================

describe('P0 Stage 6 數學考卷：圓角頂點縮進（Setback Vertex Blend）無頭 WASM 驗收', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  // --------------------------------------------------------------------------
  // Q1: 自然停止距離公式、肩比曲率解析、等徑與不等徑正交 3 邊角縮進重建
  // --------------------------------------------------------------------------
  it('Q1: 自然停止距離與肩比解析真值精確，且等徑／不等徑正交 3 邊角縮進實體 G0/G1 達標', () => {
    // 1A-1: 不等徑正交角 (R_i = 3, R_j = 8, α = 90°) => s_i = 8.000, s_j = 3.000
    const unequalStop = computeNaturalStopDistanceOnFace({
      radiusI: 3,
      radiusJ: 8,
      dihedralI: Math.PI / 2,
      dihedralJ: Math.PI / 2,
      inFaceAngleRad: Math.PI / 2,
    });
    expect(unequalStop.stopI).toBeCloseTo(8.0, 6);
    expect(unequalStop.stopJ).toBeCloseTo(3.0, 6);

    // 1A-2: 60° 銳角等徑 (R = 5) => s = 5*sqrt(3) ≈ 8.660254 mm
    const acuteStop = computeNaturalStopDistanceOnFace({
      radiusI: 5,
      radiusJ: 5,
      dihedralI: Math.PI / 2,
      dihedralJ: Math.PI / 2,
      inFaceAngleRad: Math.PI / 3,
    });
    expect(acuteStop.stopI).toBeCloseTo(5 * Math.sqrt(3), 5);
    expect(acuteStop.stopJ).toBeCloseTo(5 * Math.sqrt(3), 5);

    // 1A-2b: 自然停止距離與同邊雙端總長預檢防呆
    const invalidReport = validateVertexSetbackDistances(
      [
        { edgeIndex: 0, edgeLength: 40, filletRadius: 3, internalDihedralRad: Math.PI / 2, requestedSetback: 6.0 },
        { edgeIndex: 1, edgeLength: 40, filletRadius: 8, internalDihedralRad: Math.PI / 2, requestedSetback: 12.0 },
        { edgeIndex: 2, edgeLength: 40, filletRadius: 5, internalDihedralRad: Math.PI / 2, requestedSetback: 12.0 },
      ],
      [Math.PI / 2, Math.PI / 2, Math.PI / 2]
    );
    expect(invalidReport.allValid).toBe(false);
    expect(invalidReport.entries[0].naturalStopDistance).toBeCloseTo(8.0, 5);
    expect(invalidReport.entries[0].valid).toBe(false);

    // 1A-3: 肩比曲率對比 (R=[4,6], d=[10,12] => P0=(10,4), P3=(6,12), Q=(6,4))
    const bez045 = computeCubicBezierBridge2D({
      p0: { u: 10, v: 4 },
      t0: { u: -1, v: 0 },
      p3: { u: 6, v: 12 },
      t3: { u: 0, v: -1 },
      shoulderRatio: 0.45,
    });
    const bez065 = computeCubicBezierBridge2D({
      p0: { u: 10, v: 4 },
      t0: { u: -1, v: 0 },
      p3: { u: 6, v: 12 },
      t3: { u: 0, v: -1 },
      shoulderRatio: 0.65,
    });
    const bez085 = computeCubicBezierBridge2D({
      p0: { u: 10, v: 4 },
      t0: { u: -1, v: 0 },
      p3: { u: 6, v: 12 },
      t3: { u: 0, v: -1 },
      shoulderRatio: 0.85,
    });
    expect(bez045.usedRayIntersection).toBe(true);
    expect(bez045.startCurvature2D).toBeCloseTo(0.90535, 3);
    expect(bez065.minRadiusOfCurvature2D).toBeGreaterThan(2.5);
    expect(bez065.minRadiusOfCurvature2D).toBeGreaterThan(bez045.minRadiusOfCurvature2D);
    expect(bez065.minRadiusOfCurvature2D).toBeGreaterThan(bez085.minRadiusOfCurvature2D);

    // 1A-4: R = 5 等徑正交角自然極限中心估計點距理論球面點 (2.1132, 2.1132, 2.1132) < 0.25 mm
    const dArc = 5 - 5 / Math.SQRT2;
    const invSqrt2 = 1 / Math.SQRT2;
    const guideRes = computeSetbackCenterGuidePoint({
      cornerConvexity: 'ALL_CONVEX',
      arcMidpoints: [
        { x: 5, y: dArc, z: dArc },
        { x: dArc, y: 5, z: dArc },
        { x: dArc, y: dArc, z: 5 },
      ],
      arcMidNormals: [
        { x: 0, y: -invSqrt2, z: -invSqrt2 },
        { x: -invSqrt2, y: 0, z: -invSqrt2 },
        { x: -invSqrt2, y: -invSqrt2, z: 0 },
      ],
      boundaryKeypoints: [
        { x: 5, y: dArc, z: dArc },
        { x: dArc, y: 5, z: dArc },
        { x: dArc, y: dArc, z: 5 },
        { x: 5, y: 5, z: 0 },
        { x: 5, y: 0, z: 5 },
        { x: 0, y: 5, z: 5 },
      ],
    });
    expect(guideRes.useCenterPoint).toBe(true);
    expect(guideRes.bijectiveProjectionSafe).toBe(true);
    const theo = 5 - 5 / Math.sqrt(3);
    const errToSphere = Math.hypot(
      guideRes.centerPoint.x - theo,
      guideRes.centerPoint.y - theo,
      guideRes.centerPoint.z - theo
    );
    expect(errToSphere).toBeLessThan(0.25);

    // 1B: 40x40x40 立方體等徑正交角 (R = 5, d = [10, 10, 10]) 3D 重建與防呆
    const scope = new OCCTScope();
    try {
      const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 40).Shape());
      const cornerPt: Vector3D = { x: 0, y: 0, z: 0 };
      const vRef = findVertexRefNear(oc, box, 'box', cornerPt, 1e-4, scope);
      const incidentEdges = findIncidentEdgeRefsAtVertex(oc, box, 'box', cornerPt, 1e-4, scope);
      expect(incidentEdges.length).toBe(3);

      // 低於自然停止距離下限 (d = 4.0 < 5.25) 必拋明確錯誤
      expect(() =>
        makeSetbackFillet(oc, {
          baseShape: box,
          radius: 5,
          targetEdges: incidentEdges,
          setbackVertices: [
            {
              vertexRef: vRef,
              edgeDistances: incidentEdges.map((edgeRef) => ({
                edgeRef,
                setbackDistance: 4.0,
              })),
            },
          ],
        })
      ).toThrow(/縮進|自然停止/);

      // 合法縮進 d = [10, 10, 10]
      const res = makeSetbackFillet(oc, {
        baseShape: box,
        radius: 5,
        targetEdges: incidentEdges,
        setbackVertices: [
          {
            vertexRef: vRef,
            edgeDistances: incidentEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 10.0,
            })),
            continuity: 'G1',
            shoulderRatio: 0.65,
          },
        ],
      });
      scope.track(res.shape);

      const props = measureShapeProps(oc, res.shape, scope);
      expect(props.solidCount).toBe(1);
      expect(props.isValid).toBe(true);
      expect(props.volume).toBeGreaterThan(60000);
      expect(props.volume).toBeLessThan(64000);

      // 對照標準滾球圓角體積，證實縮進角點幾何確實不同
      const mkStd = scope.track(
        new oc.BRepFilletAPI_MakeFillet(box, oc.ChFi3d_FilletShape.ChFi3d_Rational)
      );
      const subIdx = buildSubShapeIndex(oc, box, scope);
      for (const er of incidentEdges) {
        mkStd.Add_2(5, scope.track(oc.TopoDS.Edge_1(subIdx.edges[er.localIndex])));
      }
      mkStd.Build();
      expect(mkStd.IsDone()).toBe(true);
      const stdProps = measureShapeProps(oc, scope.track(mkStd.Shape()), scope);
      expect(Math.abs(props.volume - stdProps.volume)).toBeGreaterThan(5.0);

      // 檢核補丁連續性、剩餘圓角條帶長度與橋接線弧長
      expect(res.vertexReports.length).toBe(1);
      const rep = res.vertexReports[0];
      expect(rep.valenceN).toBe(3);
      expect(rep.cornerConvexity).toBe('ALL_CONVEX');
      expect(rep.continuity.maxG0GapMm).toBeLessThan(0.01);
      expect(rep.continuity.maxG1AngleDeg).toBeLessThan(0.5);
      // 補丁面積必大於八分之一球面積 (π/2 * R^2 ≈ 39.27 mm^2)
      expect(rep.patchAreaMm2).toBeGreaterThan((Math.PI / 2) * 25);
      for (const remLen of rep.filletStripRemainingLengthsMm) {
        expect(Math.abs(remLen - 30.0)).toBeLessThan(0.25);
      }
      // 彈簧點直線弦長為 sqrt((10-5)^2 + (10-5)^2) = 5*sqrt(2) ≈ 7.071 mm，平滑橋接線必更長
      for (const bridgeLen of rep.bridgeLengthsMm) {
        expect(bridgeLen).toBeGreaterThan(5 * Math.SQRT2 + 0.15);
      }

      // 1C: 不等徑正交 3 邊角 (R = [3, 5, 8], d = [12, 12, 12])
      const unequalRadii = [3, 5, 8];
      const unequalRes = makeSetbackFillet(oc, {
        baseShape: box,
        mode: 'VARIABLE',
        radius: 5,
        targetEdges: incidentEdges,
        variableSpecs: incidentEdges.map((edgeRef, idx) => ({
          edgeRef,
          startRadius: unequalRadii[idx],
          endRadius: unequalRadii[idx],
        })),
        setbackVertices: [
          {
            vertexRef: vRef,
            edgeDistances: incidentEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 12.0,
            })),
            continuity: 'G1',
          },
        ],
      });
      scope.track(unequalRes.shape);
      const unequalProps = measureShapeProps(oc, unequalRes.shape, scope);
      expect(unequalProps.solidCount).toBe(1);
      expect(unequalProps.isValid).toBe(true);
      expect(unequalRes.vertexReports[0].continuity.maxG0GapMm).toBeLessThan(0.01);
      expect(unequalRes.vertexReports[0].continuity.maxG1AngleDeg).toBeLessThan(1.0);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q2: 無 GeomProjLib 之阻尼 LM UV 反算、圓柱跨接縫解包與自由曲面 G1 橋接邊
  // --------------------------------------------------------------------------
  it('Q2: 阻尼 LM UV 反算收斂至 1e-10 mm、圓柱跨 350°→15° 接縫無反繞且雙曲自由曲面橋接 G1 達標', () => {
    const scope = new OCCTScope();
    try {
      // 2A: R = 20 圓柱面，跨 u = 350° -> 15° (弧長約 20 * 25° = 8.7266 mm)
      const cylOrigin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const cylZ = scope.track(new oc.gp_Dir_4(0, 0, 1));
      const cylX = scope.track(new oc.gp_Dir_4(1, 0, 0));
      const cylAx3 = scope.track(new oc.gp_Ax3_3(cylOrigin, cylZ, cylX));
      const cylGeom = scope.trackTransient(new oc.Geom_CylindricalSurface_1(cylAx3, 20));
      const hCyl = scope.track(new oc.Handle_Geom_Surface_2(cylGeom));
      const cylFace = scope.track(new oc.BRepBuilderAPI_MakeFace_8!(hCyl, 1e-6).Face());
      const cylAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(cylFace, true));

      const thA = (350 * Math.PI) / 180;
      const thB = (15 * Math.PI) / 180;
      const pA: Vector3D = { x: 20 * Math.cos(thA), y: 20 * Math.sin(thA), z: 10 };
      const pB: Vector3D = { x: 20 * Math.cos(thB), y: 20 * Math.sin(thB), z: 18 };
      const tA: Vector3D = { x: -Math.sin(thA), y: Math.cos(thA), z: 0 }; // 沿 +u 朝向接縫
      const tB: Vector3D = { x: 0, y: 0, z: -1 }; // 沿 -z 朝向轉角

      const invA = invertSurfaceUVDampedLM(oc, cylAdaptor, pA, scope);
      expect(invA.converged).toBe(true);
      expect(invA.residualMm).toBeLessThan(1e-10);

      const bridgeCyl = buildSetbackBridgeEdgeOnFace(
        oc,
        cylFace,
        pA,
        tA,
        pB,
        tB,
        0.65,
        scope
      );
      expect(bridgeCyl.unwrappedPeriodicSeam).toBe(true);
      // 最短路徑應約 11~15 mm，絕不可反繞整圈 (> 100 mm)
      expect(bridgeCyl.arcLengthMm).toBeGreaterThan(8.5);
      expect(bridgeCyl.arcLengthMm).toBeLessThan(20.0);
      expect(bridgeCyl.startTangentErrorDeg).toBeLessThan(0.05);
      expect(bridgeCyl.endTangentErrorDeg).toBeLessThan(0.05);

      const cylDist = measureEdgeToShapeDistance(oc, bridgeCyl.edge, cylFace, 10, scope);
      expect(cylDist).toBeLessThan(1e-3);

      // 驗證附掛之 PCurve 可直接被 MakeFilling.Add_2(..., G1) 接受而不拋 ConstructionError
      const mkCheckFill = scope.track(
        new oc.BRepOffsetAPI_MakeFilling!(3, 10, 1, false, 1e-5, 1e-4, 1e-2, 0.1, 8, 9)
      );
      expect(() =>
        mkCheckFill.Add_2(bridgeCyl.edge, cylFace, oc.GeomAbs_Shape.GeomAbs_G1, true)
      ).not.toThrow();

      // 2B: 雙曲鞍形自由 B-Spline 曲面 z(x, y) = 0.01 * (x^2 - y^2) 上建構不對稱橋接邊
      const mkEdgeBsp = (pts: Vector3D[]) => {
        const arr = scope.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
        for (let i = 0; i < pts.length; i++) {
          arr.SetValue(i + 1, scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z)));
        }
        const fit = scope.track(
          new oc.GeomAPI_PointsToBSpline_2(arr, 3, 5, oc.GeomAbs_Shape.GeomAbs_C2, 1e-9)
        );
        expect(fit.IsDone()).toBe(true);
        return scope.track(fit.Curve());
      };
      const gridCoords = Array.from({ length: 21 }, (_, idx) => -20 + idx * 2);
      const sampleRow = (y: number): Vector3D[] =>
        gridCoords.map((x) => ({ x, y, z: 0.01 * (x * x - y * y) }));
      const sampleCol = (x: number): Vector3D[] =>
        gridCoords.map((y) => ({ x, y, z: 0.01 * (x * x - y * y) }));

      const c1 = mkEdgeBsp(sampleRow(-20));
      const c2 = mkEdgeBsp(sampleCol(20));
      const c3 = mkEdgeBsp(sampleRow(20));
      const c4 = mkEdgeBsp(sampleCol(-20));
      const gf = scope.track(new oc.GeomFill_BSplineCurves_1!());
      gf.Init_1(
        c1 as never,
        c2 as never,
        c3 as never,
        c4 as never,
        oc.GeomFill_FillingStyle!.GeomFill_CoonsStyle
      );
      const rawSurf = gf.Surface();
      const hFreeSurf = scope.track(new oc.Handle_Geom_Surface_2(rawSurf.get()));
      const freeFace = scope.track(new oc.BRepBuilderAPI_MakeFace_8!(hFreeSurf, 1e-6).Face());
      const freeAdaptor = scope.track(new oc.BRepAdaptor_Surface_2(freeFace, true));

      const fPt = (x: number, y: number): Vector3D => ({ x, y, z: 0.01 * (x * x - y * y) });
      const fTanX = (x: number): Vector3D => {
        const dz = 0.02 * x;
        const len = Math.hypot(1, dz);
        return { x: -1 / len, y: 0, z: -dz / len };
      };
      const fTanY = (y: number): Vector3D => {
        const dz = -0.02 * y;
        const len = Math.hypot(1, dz);
        return { x: 0, y: -1 / len, z: -dz / len };
      };

      const fpA = fPt(14, -4);
      const fpB = fPt(-4, 6);
      const invFree = invertSurfaceUVDampedLM(oc, freeAdaptor, fpA, scope);
      if (!invFree.converged) {
        const u0 = freeAdaptor.FirstUParameter?.();
        const u1 = freeAdaptor.LastUParameter?.();
        const v0 = freeAdaptor.FirstVParameter?.();
        const v1 = freeAdaptor.LastVParameter?.();
        throw new Error(
          `invFree debug: bounds=[${u0},${u1}]x[${v0},${v1}] res=${invFree.residualMm} u=${invFree.u} v=${invFree.v} pt=${JSON.stringify(invFree.point3D)} target=${JSON.stringify(fpA)}`
        );
      }
      expect(invFree.converged).toBe(true);
      expect(invFree.residualMm).toBeLessThan(1e-8);

      const bridgeFree = buildSetbackBridgeEdgeOnFace(
        oc,
        freeFace,
        fpA,
        fTanX(14),
        fpB,
        fTanY(6),
        0.65,
        scope
      );
      expect(bridgeFree.startTangentErrorDeg).toBeLessThan(0.1);
      expect(bridgeFree.endTangentErrorDeg).toBeLessThan(0.1);
      const freeDist = measureEdgeToShapeDistance(oc, bridgeFree.edge, freeFace, 10, scope);
      expect(freeDist).toBeLessThan(1e-3);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q3: 2 凸 + 1 凹混合鞍角防誤注凸頂點 + 4 邊高價金字塔頂點 8 邊補丁與備援
  // --------------------------------------------------------------------------
  it('Q3: 混合凹凸鞍角嚴禁注入凸頂點無包圍盒超衝，且 4 邊高價頂點滿足歐拉示性數 χ=1 並產出有效實體', () => {
    // 3A-1: 純數學驗證 MIXED_SADDLE 不啟用切面交點
    const saddleGuide = computeSetbackCenterGuidePoint({
      cornerConvexity: 'MIXED_SADDLE',
      arcMidpoints: [
        { x: 5, y: 1.464, z: 1.464 },
        { x: 1.464, y: 5, z: 1.464 },
        { x: -1.464, y: -1.464, z: 5 },
      ],
      arcMidNormals: [
        { x: 0, y: -Math.SQRT1_2, z: -Math.SQRT1_2 },
        { x: -Math.SQRT1_2, y: 0, z: -Math.SQRT1_2 },
        { x: Math.SQRT1_2, y: Math.SQRT1_2, z: 0 },
      ],
      boundaryKeypoints: [
        { x: 5, y: 5, z: 0 },
        { x: 5, y: 0, z: 5 },
        { x: 0, y: 5, z: 5 },
      ],
    });
    expect(saddleGuide.useCenterPoint).toBe(false);

    // 3B-1: 2N 四邊形放射細分歐拉示性數驗證 (N = 3, 4, 5, 6)
    for (const n of [3, 4, 5, 6]) {
      const topo = computeQuadRadialSubdivisionTopology(n);
      expect(topo.vertexCount).toBe(4 * n + 1);
      expect(topo.edgeCount).toBe(6 * n);
      expect(topo.faceCount).toBe(2 * n);
      expect(topo.eulerCharacteristic).toBe(1);
    }

    const scope = new OCCTScope();
    try {
      // 3A-2: L 型台階實體（底塊 [0,50]x[0,50]x[0,20] + 上塊 [0,25]x[0,25]x[20,45]）
      // 內轉角頂點 (25, 25, 20) 匯聚 2 條凸邊與 1 條凹邊（沿 Z 向上）
      const baseBlock = scope.track(new oc.BRepPrimAPI_MakeBox_1(50, 50, 20).Shape());
      const topOrigin = scope.track(new oc.gp_Pnt_3(0, 0, 20));
      const topBlock = scope.track(new oc.BRepPrimAPI_MakeBox_2(topOrigin, 25, 25, 25).Shape());
      const fused = scope.track(new oc.BRepAlgoAPI_Fuse_3(baseBlock, topBlock).Shape());
      const baseBBox = measureShapeProps(oc, fused, scope).bbox;

      const saddlePt: Vector3D = { x: 25, y: 25, z: 20 };
      const saddleVRef = findVertexRefNear(oc, fused, 'l-step', saddlePt, 1e-3, scope);
      const saddleEdges = findIncidentEdgeRefsAtVertex(oc, fused, 'l-step', saddlePt, 1e-3, scope);
      expect(saddleEdges.length).toBe(3);

      const saddleRes = makeSetbackFillet(oc, {
        baseShape: fused,
        radius: 3.0,
        targetEdges: saddleEdges,
        setbackVertices: [
          {
            vertexRef: saddleVRef,
            edgeDistances: saddleEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 8.0,
            })),
            continuity: 'G1',
          },
        ],
      });
      scope.track(saddleRes.shape);
      const saddleProps = measureShapeProps(oc, saddleRes.shape, scope);
      expect(saddleProps.solidCount).toBe(1);
      expect(saddleProps.isValid).toBe(true);
      expect(saddleRes.vertexReports[0].cornerConvexity).toBe('MIXED_SADDLE');
      expect(saddleRes.vertexReports[0].usedCenterGuidePoint).toBe(false);
      // 包圍盒嚴格不超衝出原實體邊界框
      expect(saddleProps.bbox.minX).toBeGreaterThanOrEqual(baseBBox.minX - 0.05);
      expect(saddleProps.bbox.maxX).toBeLessThanOrEqual(baseBBox.maxX + 0.05);
      expect(saddleProps.bbox.minY).toBeGreaterThanOrEqual(baseBBox.minY - 0.05);
      expect(saddleProps.bbox.maxY).toBeLessThanOrEqual(baseBBox.maxY + 0.05);
      expect(saddleProps.bbox.minZ).toBeGreaterThanOrEqual(baseBBox.minZ - 0.05);
      expect(saddleProps.bbox.maxZ).toBeLessThanOrEqual(baseBBox.maxZ + 0.05);

      // 3B-2: 4 邊高價四角錐金字塔（底面 [-20,20]^2 於 z=0，頂點 (0,0,35)）
      const mkTriFace = (a: Vector3D, b: Vector3D, c: Vector3D): TopoDS_Face => {
        const w = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
        const pts = [a, b, c];
        for (let i = 0; i < 3; i++) {
          const p1 = scope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z));
          const p2 = scope.track(
            new oc.gp_Pnt_3(pts[(i + 1) % 3].x, pts[(i + 1) % 3].y, pts[(i + 1) % 3].z)
          );
          w.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2).Edge()));
        }
        return scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(w.Wire()), true).Face());
      };
      const apex: Vector3D = { x: 0, y: 0, z: 35 };
      const b0: Vector3D = { x: -20, y: -20, z: 0 };
      const b1: Vector3D = { x: 20, y: -20, z: 0 };
      const b2: Vector3D = { x: 20, y: 20, z: 0 };
      const b3: Vector3D = { x: -20, y: 20, z: 0 };
      const sewer = scope.track(new oc.BRepBuilderAPI_Sewing!(1e-5, true, true, true, false));
      sewer.Add(mkTriFace(b0, b1, apex));
      sewer.Add(mkTriFace(b1, b2, apex));
      sewer.Add(mkTriFace(b2, b3, apex));
      sewer.Add(mkTriFace(b3, b0, apex));
      // 底面
      const baseW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      const basePts = [b0, b3, b2, b1];
      for (let i = 0; i < 4; i++) {
        const p1 = scope.track(new oc.gp_Pnt_3(basePts[i].x, basePts[i].y, basePts[i].z));
        const p2 = scope.track(
          new oc.gp_Pnt_3(basePts[(i + 1) % 4].x, basePts[(i + 1) % 4].y, basePts[(i + 1) % 4].z)
        );
        baseW.Add_1(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2).Edge()));
      }
      sewer.Add(
        scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(baseW.Wire()), true).Face())
      );
      const prog =
        typeof oc.Handle_Message_ProgressIndicator_1 === 'function'
          ? scope.track(new oc.Handle_Message_ProgressIndicator_1())
          : undefined;
      sewer.Perform(prog);
      expect(sewer.NbFreeEdges()).toBe(0);
      const pyrShell = scope.track(oc.TopoDS.Shell_1(scope.track(sewer.SewedShape())));
      const pyrSolid = scope.track(new oc.BRepBuilderAPI_MakeSolid_3!(pyrShell).Solid());
      oc.BRepLib.OrientClosedSolid(pyrSolid);

      const apexRef = findVertexRefNear(oc, pyrSolid, 'pyr', apex, 1e-3, scope);
      const apexEdges = findIncidentEdgeRefsAtVertex(oc, pyrSolid, 'pyr', apex, 1e-3, scope);
      expect(apexEdges.length).toBe(4);

      const pyrRes = makeSetbackFillet(oc, {
        baseShape: pyrSolid,
        radius: 2.5,
        targetEdges: apexEdges,
        setbackVertices: [
          {
            vertexRef: apexRef,
            edgeDistances: apexEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 9.0,
            })),
            continuity: 'G1',
            allowQuadFallback: true,
          },
        ],
      });
      scope.track(pyrRes.shape);
      const pyrProps = measureShapeProps(oc, pyrRes.shape, scope);
      expect(pyrProps.solidCount).toBe(1);
      expect(pyrProps.isValid).toBe(true);
      expect(pyrRes.vertexReports[0].valenceN).toBe(4);
      expect(pyrRes.vertexReports[0].patchAreaMm2).toBeGreaterThan(1.0);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q4: 60° 銳角菱柱自然停止距離防呆 + 含既有貫穿內孔之原面裁切保留
  // --------------------------------------------------------------------------
  it('Q4: 60° 銳角菱柱嚴格套用 4*sqrt(3) 停止距離下限，且含貫穿圓孔之原面裁切 100% 保留內孔', () => {
    const scope = new OCCTScope();
    try {
      // 4A: 60° 菱柱底面 (邊長 40, 高 40)
      const side = 40;
      const rhombSolid = makePrismSolidFromPolygon2D(
        oc,
        [
          [0, 0],
          [side, 0],
          [side + side * 0.5, side * (Math.sqrt(3) / 2)],
          [side * 0.5, side * (Math.sqrt(3) / 2)],
        ],
        40,
        scope
      );
      const acuteCorner: Vector3D = { x: 0, y: 0, z: 0 };
      const acuteVRef = findVertexRefNear(oc, rhombSolid, 'rhomb', acuteCorner, 1e-3, scope);
      const acuteEdges = findIncidentEdgeRefsAtVertex(
        oc,
        rhombSolid,
        'rhomb',
        acuteCorner,
        1e-3,
        scope
      );
      expect(acuteEdges.length).toBe(3);

      // R = 4 於 60° 面角自然停止距離 s_nat = 4*sqrt(3) ≈ 6.928 mm => d = 6.0 必被攔截
      expect(() =>
        makeSetbackFillet(oc, {
          baseShape: rhombSolid,
          radius: 4.0,
          targetEdges: acuteEdges,
          setbackVertices: [
            {
              vertexRef: acuteVRef,
              edgeDistances: acuteEdges.map((edgeRef) => ({
                edgeRef,
                setbackDistance: 6.0,
              })),
            },
          ],
        })
      ).toThrow(/縮進|自然停止/);

      // 合法 d = 10.0 成功產出有效實體
      const rhombRes = makeSetbackFillet(oc, {
        baseShape: rhombSolid,
        radius: 4.0,
        targetEdges: acuteEdges,
        setbackVertices: [
          {
            vertexRef: acuteVRef,
            edgeDistances: acuteEdges.map((edgeRef) => ({
              edgeRef,
              setbackDistance: 10.0,
            })),
          },
        ],
      });
      scope.track(rhombRes.shape);
      const rhombProps = measureShapeProps(oc, rhombRes.shape, scope);
      expect(rhombProps.solidCount).toBe(1);
      expect(rhombProps.isValid).toBe(true);

      // 4B: 40x40x40 立方體中央貫穿圓孔 r = 6 (孔體積 = π * 36 * 40 ≈ 4523.893 mm^3)
      const solidBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(40, 40, 40).Shape());
      const holeAxis = scope.track(
        new oc.gp_Ax2_3(
          scope.track(new oc.gp_Pnt_3(20, 20, -2)),
          scope.track(new oc.gp_Dir_4(0, 0, 1))
        )
      );
      const holeCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(holeAxis, 6, 44).Shape());
      const holedBox = scope.track(new oc.BRepAlgoAPI_Cut_3(solidBox, holeCyl).Shape());

      const corner: Vector3D = { x: 0, y: 0, z: 40 };
      const plainVRef = findVertexRefNear(oc, solidBox, 'plain', corner, 1e-3, scope);
      const plainEdges = findIncidentEdgeRefsAtVertex(oc, solidBox, 'plain', corner, 1e-3, scope);
      const holedVRef = findVertexRefNear(oc, holedBox, 'holed', corner, 1e-3, scope);
      const holedEdges = findIncidentEdgeRefsAtVertex(oc, holedBox, 'holed', corner, 1e-3, scope);

      const plainSetback = makeSetbackFillet(oc, {
        baseShape: solidBox,
        radius: 4.0,
        targetEdges: plainEdges,
        setbackVertices: [
          {
            vertexRef: plainVRef,
            edgeDistances: plainEdges.map((edgeRef) => ({ edgeRef, setbackDistance: 10.0 })),
          },
        ],
      });
      scope.track(plainSetback.shape);

      const holedSetback = makeSetbackFillet(oc, {
        baseShape: holedBox,
        radius: 4.0,
        targetEdges: holedEdges,
        setbackVertices: [
          {
            vertexRef: holedVRef,
            edgeDistances: holedEdges.map((edgeRef) => ({ edgeRef, setbackDistance: 10.0 })),
          },
        ],
      });
      scope.track(holedSetback.shape);

      const plainProps = measureShapeProps(oc, plainSetback.shape, scope);
      const holedProps = measureShapeProps(oc, holedSetback.shape, scope);
      expect(holedProps.solidCount).toBe(1);
      expect(holedProps.isValid).toBe(true);
      const expectedHoleVol = Math.PI * 36 * 40;
      const actualDiff = plainProps.volume - holedProps.volume;
      expect(Math.abs(actualDiff - expectedHoleVol) / expectedHoleVol).toBeLessThan(0.01);
    } finally {
      scope.dispose();
    }
  });

  // --------------------------------------------------------------------------
  // Q5: 多實體 TopoDS_Compound 單體嚴格隔離 + DAGEngine 增量快取與指紋精準失效
  // --------------------------------------------------------------------------
  it('Q5: 3 獨立實體複合體僅修改目標實體（另兩體零異動），且 DAGEngine 快取與縮進參數失效精準', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const skA = makeRectSketchFeature('sk-a', 0, 0, 40, 40);
    const padA: PadFeature = {
      id: 'pad-a',
      name: 'Body A',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-a',
      depth: 40,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const skB = makeRectSketchFeature('sk-b', 100, 0, 130, 30);
    const padB: PadFeature = {
      id: 'pad-b',
      name: 'Body B',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-b',
      depth: 30,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const skC = makeRectSketchFeature('sk-c', 200, 0, 220, 20);
    const padC: PadFeature = {
      id: 'pad-c',
      name: 'Body C',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-c',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };

    const doc: DocumentTree = {
      id: 'doc-stage6',
      name: 'Stage 6 Multi-Body Setback',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Part',
          tipFeatureId: null,
          placement: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          features: [skA, padA, skB, padB, skC, padC],
        },
      ],
    };

    dag.recomputeDocument(doc, oc);
    const preShape = registry.get('pad-c')!;
    expect(preShape).toBeDefined();

    // 擷取 Body A 頂點 (0,0,0) 與其 3 條匯聚邊參照
    let vRefA: TopoSubShapeRef;
    let edgeRefsA: TopoSubShapeRef[];
    const pickScope = new OCCTScope();
    try {
      vRefA = findVertexRefNear(oc, preShape, 'pad-c', { x: 0, y: 0, z: 0 }, 1e-3, pickScope);
      edgeRefsA = findIncidentEdgeRefsAtVertex(
        oc,
        preShape,
        'pad-c',
        { x: 0, y: 0, z: 0 },
        1e-3,
        pickScope
      );
      expect(edgeRefsA.length).toBe(3);
    } finally {
      pickScope.dispose();
    }

    const filletFeat: FilletFeature = {
      id: 'fillet-setback-1',
      name: 'Setback Fillet A',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      mode: 'CONSTANT',
      radius: 5,
      targetEdges: edgeRefsA,
      setbackVertices: [
        {
          vertexRef: vRefA,
          edgeDistances: edgeRefsA.map((edgeRef) => ({ edgeRef, setbackDistance: 10.0 })),
          continuity: 'G1',
          shoulderRatio: 0.65,
        },
      ],
    };
    doc.bodies[0].features.push(filletFeat);

    dag.recomputeDocument(doc, oc);
    expect(doc.bodies[0].tipFeatureId).toBe('fillet-setback-1');

    let volA10 = 0;
    const inspectScope1 = new OCCTScope();
    try {
      const resultCompound = registry.get('fillet-setback-1')!;
      const allProps = measureShapeProps(oc, resultCompound, inspectScope1);
      expect(allProps.solidCount).toBe(3);
      expect(allProps.isValid).toBe(true);

      const solids = collectSolidsList(oc, resultCompound, inspectScope1).map((s) =>
        measureShapeProps(oc, s, inspectScope1)
      );
      const bodyA = solids.find((s) => s.bbox.maxX < 50)!;
      const bodyB = solids.find((s) => s.bbox.minX > 90 && s.bbox.maxX < 140)!;
      const bodyC = solids.find((s) => s.bbox.minX > 190)!;

      // Body B 與 Body C 嚴格零異動（精確原始體積與 6 個面）
      expect(bodyB.faceCount).toBe(6);
      expect(Math.abs(bodyB.volume - 27000.0)).toBeLessThan(1e-4);
      expect(bodyC.faceCount).toBe(6);
      expect(Math.abs(bodyC.volume - 8000.0)).toBeLessThan(1e-4);

      // 僅 Body A 產生圓角與縮進補丁
      expect(bodyA.faceCount).toBeGreaterThan(6);
      expect(bodyA.volume).toBeLessThan(64000.0);
      volA10 = bodyA.volume;
    } finally {
      inspectScope1.dispose();
    }

    // 二次重算 100% 命中快取
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('pad-a')).toBe(false);
    expect(dag.wasRecomputed('pad-b')).toBe(false);
    expect(dag.wasRecomputed('pad-c')).toBe(false);
    expect(dag.wasRecomputed('fillet-setback-1')).toBe(false);

    // 僅修改縮進距離 10 -> 13：上游三實體全命中快取，僅 fillet-setback-1 精準重算
    filletFeat.setbackVertices![0].edgeDistances = filletFeat.setbackVertices![0].edgeDistances.map(
      (ed) => ({ ...ed, setbackDistance: 13.0 })
    );
    dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('pad-a')).toBe(false);
    expect(dag.wasRecomputed('pad-b')).toBe(false);
    expect(dag.wasRecomputed('pad-c')).toBe(false);
    expect(dag.wasRecomputed('fillet-setback-1')).toBe(true);

    const inspectScope2 = new OCCTScope();
    try {
      const updatedCompound = registry.get('fillet-setback-1')!;
      const solids2 = collectSolidsList(oc, updatedCompound, inspectScope2).map((s) =>
        measureShapeProps(oc, s, inspectScope2)
      );
      const bodyA2 = solids2.find((s) => s.bbox.maxX < 50)!;
      expect(bodyA2.isValid).toBe(true);
      // 縮進距離由 10 增至 13，角點平滑削去量增大 => 體積嚴格小於 d = 10
      expect(bodyA2.volume).toBeLessThan(volA10);
    } finally {
      inspectScope2.dispose();
    }

    registry.clear();
  });

  // --------------------------------------------------------------------------
  // Q6: 多實體連續重算 WASM Heap 零洩漏與零 Double-Free 壓力測試
  // --------------------------------------------------------------------------
  it('Q6: 3 實體複合體連續 25 輪（50 次）預覽／正式縮進重建，WASM HEAPU8 成長量嚴格為 0', async () => {
    const freshOc = await loadFreshOCCT();
    let heapAfterWarmup = 0;

    // 預建 3 實體 TopoDS_Compound 作為不變基底
    const baseScope = new OCCTScope();
    try {
      const rec = freshOc as unknown as {
        TopoDS_Compound_1?: new () => TopoDS_Compound;
        TopoDS_Compound?: new () => TopoDS_Compound;
        BRep_Builder_1?: new () => BRep_Builder;
        BRep_Builder?: new () => BRep_Builder;
      };
      const CompoundCtor = rec.TopoDS_Compound_1 ?? rec.TopoDS_Compound;
      const BuilderCtor = rec.BRep_Builder_1 ?? rec.BRep_Builder;
      if (!CompoundCtor || !BuilderCtor) {
        throw new Error('缺少 TopoDS_Compound 或 BRep_Builder 建構子');
      }
      const comp = baseScope.track(new CompoundCtor());
      const builder = baseScope.track(new BuilderCtor());
      builder.MakeCompound(comp);
      builder.Add(comp, baseScope.track(new freshOc.BRepPrimAPI_MakeBox_1(40, 40, 40).Shape()));
      builder.Add(
        comp,
        baseScope.track(
          new freshOc.BRepPrimAPI_MakeBox_2(
            baseScope.track(new freshOc.gp_Pnt_3(100, 0, 0)),
            30,
            30,
            30
          ).Shape()
        )
      );
      builder.Add(
        comp,
        baseScope.track(
          new freshOc.BRepPrimAPI_MakeBox_2(
            baseScope.track(new freshOc.gp_Pnt_3(200, 0, 0)),
            20,
            20,
            20
          ).Shape()
        )
      );

      const vRef = findVertexRefNear(freshOc, comp, 'multi', { x: 0, y: 0, z: 0 }, 1e-3, baseScope);
      const eRefs = findIncidentEdgeRefsAtVertex(
        freshOc,
        comp,
        'multi',
        { x: 0, y: 0, z: 0 },
        1e-3,
        baseScope
      );
      expect(eRefs.length).toBe(3);

      for (let i = 0; i < 25; i++) {
        for (const previewMode of [true, false]) {
          const loopScope = new OCCTScope();
          try {
            const setbackDist = 10 + (i % 4);
            const res = makeSetbackFillet(freshOc, {
              baseShape: comp,
              radius: 4.5,
              targetEdges: eRefs,
              setbackVertices: [
                {
                  vertexRef: vRef,
                  edgeDistances: eRefs.map((edgeRef) => ({
                    edgeRef,
                    setbackDistance: setbackDist,
                  })),
                  continuity: 'G1',
                },
              ],
              previewMode,
            });
            loopScope.track(res.shape);
            const props = measureShapeProps(freshOc, res.shape, loopScope);
            expect(props.solidCount).toBe(3);
            expect(props.isValid).toBe(true);
          } finally {
            loopScope.dispose();
            expect(loopScope.size).toBe(0);
          }
        }

        if (i === 4) {
          heapAfterWarmup = getWasmHeapLength(freshOc);
        }
      }

      const heapFinal = getWasmHeapLength(freshOc);
      expect(heapFinal - heapAfterWarmup).toBe(0);
    } finally {
      baseScope.dispose();
    }
  }, 180000);
});
