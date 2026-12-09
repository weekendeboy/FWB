/**
 * P0 Stage 2 數學考卷：平面蝸線幾何核心（Planar Spiral）、等寬條帶建面與無扭轉掃掠連動
 * File: FreeWebCad/src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts
 * 執行指令: npm run test:occt -- src/workers/__tests__/p0Stage2PlanarSpiral.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  makeSpiral,
  makeSpiralStripFace,
  type SpiralEvalContext,
} from '../cad/operations/makeSpiral';
import { makeSweep } from '../cad/operations/makeSweep';
import { tesselateShape } from '../cad/operations/tesselate';
import {
  SKETCH_PLANE_FRONT,
  crossVec,
  normalizeVec,
  type SketchPlaneDefinition,
} from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  FeatureNode,
  PadFeature,
  SketchFeature,
  SpiralCurveFeature,
  SweepFeature,
} from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Edge, TopoDS_Shape } from '../../types/occ';

/** 阿基米德蝸線精確解析弧長：L = (1 / 2a) * |[r*sqrt(r^2+a^2) + a^2*asinh(r/a)]_{r0}^{r1}| */
function exactArchimedeanArcLength(r0: number, pitch: number, revolutions: number, outward = true): number {
  const a = pitch / (2 * Math.PI);
  const r1 = outward ? r0 + pitch * revolutions : r0 - pitch * revolutions;
  const antideriv = (r: number) =>
    0.5 * (r * Math.hypot(r, a) + a * a * Math.asinh(r / a));
  return Math.abs(antideriv(r1) - antideriv(r0)) / a;
}

/** 對數蝸線精確解析弧長：L = (sqrt(1 + k^2) / k) * |r0 * exp(±k * 2πN) - r0| */
function exactLogarithmicArcLength(r0: number, k: number, revolutions: number, outward = true): number {
  const sign = outward ? 1 : -1;
  const r1 = r0 * Math.exp(sign * k * 2 * Math.PI * revolutions);
  return (Math.hypot(1, k) / k) * Math.abs(r1 - r0);
}

/** 圓漸開線精確解析弧長：L = 0.5 * r0 * (2πN)^2 */
function exactInvoluteArcLength(r0: number, revolutions: number): number {
  const theta = 2 * Math.PI * revolutions;
  return 0.5 * r0 * theta * theta;
}

function measureWireLength(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(shape, props, false, false);
  return props.Mass();
}

function measureSurfaceArea(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
  return Math.abs(props.Mass());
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

function makeFrontEvalCtx(oc: OpenCascadeInstance): SpiralEvalContext {
  return {
    oc,
    evaluatedDatumPlanes: new Map<string, SketchPlaneDefinition>([
      ['plane-front', SKETCH_PLANE_FRONT],
    ]),
    resolveShapeByFeatureId: () => undefined,
  };
}

/** 建立垂直於平面蝸線起點切線之截面草圖平面（原點位於 (r0, 0, 0)，yDir 嚴格平行 +Z 法向） */
function makeSpiralStartNormalPlane(r0: number, pitch: number): SketchPlaneDefinition {
  const a = pitch / (2 * Math.PI);
  const tangent = normalizeVec({ x: a, y: r0, z: 0 });
  const zAxis = { x: 0, y: 0, z: 1 };
  const xDir = normalizeVec(crossVec(zAxis, tangent));
  return {
    id: 'plane-spiral-start-normal',
    name: 'SpiralStartNormal',
    origin: { x: r0, y: 0, z: 0 },
    normal: tangent,
    xDir,
    yDir: zAxis,
  };
}

function makeCircleProfileSketch(id: string, plane: SketchPlaneDefinition, radius: number): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: {
      c1: {
        id: 'c1',
        type: 'CIRCLE',
        isConstruction: false,
        center: { x: 0, y: 0 },
        radius,
      },
    },
    constraints: {},
  };
}

function makeRectProfileSketch(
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

describe('P0 Stage 2 數學考卷：平面蝸線幾何核心與無扭轉掃掠連動', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('Q1: 阿基米德、對數、圓漸開線之弧長精度 (<0.05%)、嚴格共面性 (<1e-5 mm) 與手性符號驗證', () => {
    const scope = new OCCTScope();
    try {
      const ctx = makeFrontEvalCtx(oc);

      // 1A. 阿基米德蝸線 (r0=10, p=4, N=3, OUTWARD, CCW)
      const archFeat: SpiralCurveFeature = {
        id: 'sp-arch',
        name: 'Archimedean-3T',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'ARCHIMEDEAN',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 10,
        pitch: 4,
        revolutions: 3,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };
      const archRes = makeSpiral(archFeat, ctx, scope);
      scope.track(archRes.wire);

      const archCheck = scope.track(new oc.BRepCheck_Analyzer(archRes.wire, true));
      expect(archCheck.IsValid_2()).toBe(true);

      const archExpected = exactArchimedeanArcLength(10, 4, 3, true);
      const archMeasured = measureWireLength(oc, archRes.wire, scope);
      expect(Math.abs(archMeasured - archExpected) / archExpected).toBeLessThan(5e-4);
      expect(Math.abs(archRes.arcLength - archMeasured)).toBeLessThan(1e-3);

      // 嚴格共面性：全取樣點皆位於 z = 0 平面
      const maxAbsZArch = Math.max(...archRes.samplePoints.map((p) => Math.abs(p.z)));
      expect(maxAbsZArch).toBeLessThan(1e-5);

      // 1B. 對數蝸線 (r0=5, k=0.15, N=2, OUTWARD, CCW)
      const logFeat: SpiralCurveFeature = {
        id: 'sp-log',
        name: 'Logarithmic-2T',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'LOGARITHMIC',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 5,
        pitch: 1,
        growthRate: 0.15,
        revolutions: 2,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };
      const logRes = makeSpiral(logFeat, ctx, scope);
      scope.track(logRes.wire);

      const logCheck = scope.track(new oc.BRepCheck_Analyzer(logRes.wire, true));
      expect(logCheck.IsValid_2()).toBe(true);

      const logExpected = exactLogarithmicArcLength(5, 0.15, 2, true);
      const logMeasured = measureWireLength(oc, logRes.wire, scope);
      expect(Math.abs(logMeasured - logExpected) / logExpected).toBeLessThan(5e-4);
      expect(Math.max(...logRes.samplePoints.map((p) => Math.abs(p.z)))).toBeLessThan(1e-5);

      // 1C. 圓漸開線 (r0=10, N=1, OUTWARD, CCW) — 檢驗 θ=0 奇異點不退化且弧長對齊 0.5*r0*(2π)^2
      const invFeat: SpiralCurveFeature = {
        id: 'sp-inv',
        name: 'Involute-1T',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'INVOLUTE',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 10,
        pitch: 1,
        revolutions: 1,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };
      const invRes = makeSpiral(invFeat, ctx, scope);
      scope.track(invRes.wire);

      const invCheck = scope.track(new oc.BRepCheck_Analyzer(invRes.wire, true));
      expect(invCheck.IsValid_2()).toBe(true);

      const invExpected = exactInvoluteArcLength(10, 1);
      const invMeasured = measureWireLength(oc, invRes.wire, scope);
      expect(Math.abs(invMeasured - invExpected) / invExpected).toBeLessThan(5e-4);
      expect(Math.max(...invRes.samplePoints.map((p) => Math.abs(p.z)))).toBeLessThan(1e-5);

      // 1D. CW vs CCW 手性對照：於前 1/4 圈位置，CCW (y > 0) 與 CW (y < 0) 必符號相反
      const cwFeat: SpiralCurveFeature = {
        ...archFeat,
        id: 'sp-arch-cw',
        handedness: 'CW',
      };
      const cwRes = makeSpiral(cwFeat, ctx, scope);
      scope.track(cwRes.wire);

      const qIdx = Math.max(1, Math.floor(archRes.samplePoints.length / 12));
      expect(archRes.samplePoints[qIdx].y * cwRes.samplePoints[qIdx].y).toBeLessThan(0);
    } finally {
      scope.dispose();
    }
  });

  it('Q2: (A) 8 圈長蝸線自動分段 C¹ 銜接；(B) INWARD 穿越原點主動拋錯並於 DAG 標記 FAILED', () => {
    const scope = new OCCTScope();
    try {
      const ctx = makeFrontEvalCtx(oc);

      // 2A. 8 圈阿基米德蝸線 (r0=5, p=3, N=8) -> 必自動切分 >= 2 段且相接處 C¹ 連續
      const longFeat: SpiralCurveFeature = {
        id: 'sp-long-8t',
        name: 'Archimedean-8T',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'ARCHIMEDEAN',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 5,
        pitch: 3,
        revolutions: 8,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };
      const longRes = makeSpiral(longFeat, ctx, scope);
      scope.track(longRes.wire);

      expect(longRes.edgeCount).toBeGreaterThanOrEqual(2);
      const longCheck = scope.track(new oc.BRepCheck_Analyzer(longRes.wire, true));
      expect(longCheck.IsValid_2()).toBe(true);

      const longExpected = exactArchimedeanArcLength(5, 3, 8, true);
      const longMeasured = measureWireLength(oc, longRes.wire, scope);
      expect(Math.abs(longMeasured - longExpected) / longExpected).toBeLessThan(5e-4);

      // 逐段檢查相鄰 Edge 之端點重合 (<1e-5 mm) 與切線同向 (dot > 0.9999)
      const edges: TopoDS_Edge[] = [];
      const exp = scope.track(
        new oc.TopExp_Explorer_2(
          longRes.wire,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (exp.More()) {
        const cur = scope.track(exp.Current());
        edges.push(scope.track(oc.TopoDS.Edge_1(cur)));
        exp.Next();
      }
      expect(edges.length).toBe(longRes.edgeCount);

      for (let i = 0; i + 1 < edges.length; i++) {
        const adA = scope.track(new oc.BRepAdaptor_Curve_2(edges[i]));
        const adB = scope.track(new oc.BRepAdaptor_Curve_2(edges[i + 1]));

        const pA = scope.track(new oc.gp_Pnt_1());
        const vA = scope.track(new oc.gp_Vec_1());
        adA.D1?.(adA.LastParameter(), pA, vA);

        const pB = scope.track(new oc.gp_Pnt_1());
        const vB = scope.track(new oc.gp_Vec_1());
        adB.D1?.(adB.FirstParameter(), pB, vB);

        const gap = Math.hypot(pA.X() - pB.X(), pA.Y() - pB.Y(), pA.Z() - pB.Z());
        expect(gap).toBeLessThan(1e-5);

        const tA = normalizeVec({ x: vA.X(), y: vA.Y(), z: vA.Z() });
        const tB = normalizeVec({ x: vB.X(), y: vB.Y(), z: vB.Z() });
        const dot = tA.x * tB.x + tA.y * tB.y + tA.z * tB.z;
        expect(dot).toBeGreaterThan(0.9999);
      }

      // 2B. INWARD 穿越原點 (r0=10, p=4, N=3 => r_end = -2 <= 0) 必須主動拋錯
      const invalidInward: SpiralCurveFeature = {
        id: 'sp-inward-bad',
        name: 'InvalidInward',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'ARCHIMEDEAN',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 10,
        pitch: 4,
        revolutions: 3,
        startAngleDeg: 0,
        direction: 'INWARD',
        handedness: 'CCW',
      };
      expect(() => makeSpiral(invalidInward, ctx, scope)).toThrow();

      const registry = new ShapeRegistry();
      const engine = new DAGEngine(registry);
      engine.recomputeDocument(makeDoc('doc-bad-spiral', [invalidInward]), oc);
      const meta = engine.getLastRecomputeMetadata();
      expect(meta?.featureStatuses?.['sp-inward-bad']).toBe('FAILED');
      expect(meta?.featureErrors?.['sp-inward-bad']).toBeTruthy();

      engine.clearFingerprints();
      registry.clear();
    } finally {
      scope.dispose();
    }
  });

  it('Q3: 2D 等寬封閉蝸線條帶面積驗證（平頭 w*L、圓頭 w*L + π(w/2)²）、拉伸成體與過寬自交防呆', () => {
    const scope = new OCCTScope();
    try {
      const ctx = makeFrontEvalCtx(oc);
      const spiralFeat: SpiralCurveFeature = {
        id: 'sp-strip',
        name: 'StripSpiral',
        type: 'SPIRAL',
        isVisible: true,
        isSuppressed: false,
        lawType: 'ARCHIMEDEAN',
        basePlaneOrFaceRef: 'plane-front',
        startRadius: 10,
        pitch: 6,
        revolutions: 2.5,
        startAngleDeg: 0,
        direction: 'OUTWARD',
        handedness: 'CCW',
      };

      const width = 2.0;
      const expectedLen = exactArchimedeanArcLength(10, 6, 2.5, true);

      // 3A. 平頭條帶：精確面積 A = w * L
      const flatRes = makeSpiralStripFace(spiralFeat, width, 'FLAT', ctx, scope);
      scope.track(flatRes.face);

      const flatCheck = scope.track(new oc.BRepCheck_Analyzer(flatRes.face, true));
      expect(flatCheck.IsValid_2()).toBe(true);

      const flatArea = measureSurfaceArea(oc, flatRes.face, scope);
      const expectedFlatArea = width * expectedLen;
      expect(Math.abs(flatArea - expectedFlatArea) / expectedFlatArea).toBeLessThan(2e-3);

      // 3B. 圓頭條帶：精確面積 A = w * L + π * (w / 2)^2
      const roundRes = makeSpiralStripFace(spiralFeat, width, 'ROUND', ctx, scope);
      scope.track(roundRes.face);

      const roundCheck = scope.track(new oc.BRepCheck_Analyzer(roundRes.face, true));
      expect(roundCheck.IsValid_2()).toBe(true);

      const roundArea = measureSurfaceArea(oc, roundRes.face, scope);
      const expectedRoundArea = width * expectedLen + Math.PI * (width / 2) ** 2;
      expect(Math.abs(roundArea - expectedRoundArea) / expectedRoundArea).toBeLessThan(2e-3);

      // 3C. 條帶 Face 直接沿 +Z 拉伸 h=5 mm 產出合法 3D 實體，體積 V = A_flat * 5
      const prismVec = scope.track(new oc.gp_Vec_4(0, 0, 5));
      const mkPrism = scope.track(new oc.BRepPrimAPI_MakePrism_1(flatRes.face, prismVec, false, true));
      const solid = scope.track(mkPrism.Shape());
      const solidCheck = scope.track(new oc.BRepCheck_Analyzer(solid, true));
      expect(solidCheck.IsValid_1(solid)).toBe(true);

      const solidVol = measureSolidVolume(oc, solid, scope);
      expect(Math.abs(solidVol - expectedFlatArea * 5) / (expectedFlatArea * 5)).toBeLessThan(2e-3);

      // 3D. 過寬條帶 (w = 6 >= pitch = 6) 必主動拋錯防止自交
      expect(() => makeSpiralStripFace(spiralFeat, 6.0, 'FLAT', ctx, scope)).toThrow();
    } finally {
      scope.dispose();
    }
  });

  it('Q4: DAGEngine CURVE 分流不污染 tipFeatureId + 圓管與矩形扁彈簧無扭轉掃掠（SetMode_3）與過寬自交預檢', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // 建立一個不接觸蝸線之遠端方塊，驗證 SPIRAL 絕不覆寫其 tipFeatureId
    const baseSk: SketchFeature = {
      id: 'sk-base',
      name: 'BaseSk',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: -80, y: -10 }, end: { x: -70, y: -10 } },
        l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: -70, y: -10 }, end: { x: -70, y: 10 } },
        l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: -70, y: 10 }, end: { x: -80, y: 10 } },
        l4: { id: 'l4', type: 'LINE', isConstruction: false, start: { x: -80, y: 10 }, end: { x: -80, y: -10 } },
      },
      constraints: {},
    };
    const basePad: PadFeature = {
      id: 'pad-base',
      name: 'BasePad',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-base',
      depth: 5,
      isSymmetric: false,
      isReversed: false,
    };

    const spiral: SpiralCurveFeature = {
      id: 'sp-sweep-3t',
      name: 'PlanarSpiral-3T',
      type: 'SPIRAL',
      isVisible: true,
      isSuppressed: false,
      lawType: 'ARCHIMEDEAN',
      basePlaneOrFaceRef: 'plane-front',
      startRadius: 10,
      pitch: 6,
      revolutions: 3,
      startAngleDeg: 0,
      direction: 'OUTWARD',
      handedness: 'CCW',
    };

    // 4A. 僅有 PAD + SPIRAL 時，驗證 CURVE 輸出且 tipFeatureId 仍為 pad-base
    const docCurveOnly = makeDoc('doc-curve-only', [baseSk, basePad, spiral]);
    const curvePayloads = engine.recomputeDocument(docCurveOnly, oc);
    const curveMeta = engine.getLastRecomputeMetadata();
    expect(curveMeta?.featureErrors).toEqual({});
    expect(curveMeta?.tipFeatureId).toBe('pad-base');

    const spiralPayload = curvePayloads.find((p) => p.featureId === 'sp-sweep-3t');
    expect(spiralPayload).toBeDefined();
    expect(spiralPayload!.bodyKind).toBe('CURVE');
    expect(spiralPayload!.facePositions.length).toBe(0);
    expect(spiralPayload!.edgePositions.length).toBeGreaterThan(0);

    // 4B. 圓形截面掃掠 (r_c = 1.2 mm) -> 體積精準對齊 Weyl 管狀公式 V = π * r_c^2 * L
    const normalPlane = makeSpiralStartNormalPlane(10, 6);
    const circleSk = makeCircleProfileSketch('sk-circle', normalPlane, 1.2);
    const circleSweep: SweepFeature = {
      id: 'sw-circle',
      name: 'SpiralTube',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-circle',
      pathSpiralId: 'sp-sweep-3t',
      orientationMode: 'STANDARD', // 測試 makeSweep 對 SPIRAL 自動升級為 BINORMAL + 法向鎖定
      transitionMode: 'TRANSFORMED',
      mergeSolids: false,
    };

    const expectedLen = exactArchimedeanArcLength(10, 6, 3, true);
    const docCircle = makeDoc('doc-circle-sweep', [spiral, circleSk, circleSweep]);
    engine.clearFingerprints();
    registry.clear();
    engine.clearFeatureTools();

    const circlePayloads = engine.recomputeDocument(docCircle, oc);
    expect(engine.getLastRecomputeMetadata()?.featureErrors).toEqual({});
    expect(circlePayloads.some((p) => p.featureId === 'sw-circle' && p.bodyKind === 'SOLID')).toBe(true);

    const scope = new OCCTScope();
    try {
      const tubeShape = registry.get('sw-circle')!;
      expect(tubeShape).toBeDefined();
      const tubeCheck = scope.track(new oc.BRepCheck_Analyzer(tubeShape, true));
      expect(tubeCheck.IsValid_1(tubeShape)).toBe(true);

      const expectedTubeVol = Math.PI * 1.2 * 1.2 * expectedLen;
      const measuredTubeVol = measureSolidVolume(oc, tubeShape, scope);
      expect(Math.abs(measuredTubeVol - expectedTubeVol) / expectedTubeVol).toBeLessThan(5e-3);

      // 4C. 矩形扁彈簧截面 (1.5 mm 徑向寬 x 4.0 mm 法向高) -> 驗證零扭轉 (Z 邊界嚴格維持 [-2, +2])
      const rectSk = makeRectProfileSketch('sk-rect', normalPlane, 1.5, 4.0);
      const rectSweep: SweepFeature = {
        id: 'sw-rect',
        name: 'SpiralFlatSpring',
        type: 'SWEEP',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        profileSketchId: 'sk-rect',
        pathSpiralId: 'sp-sweep-3t',
        orientationMode: 'BINORMAL',
        transitionMode: 'TRANSFORMED',
        mergeSolids: false,
      };
      const docRect = makeDoc('doc-rect-sweep', [spiral, rectSk, rectSweep]);
      engine.clearFingerprints();
      registry.clear();
      engine.clearFeatureTools();

      engine.recomputeDocument(docRect, oc);
      expect(engine.getLastRecomputeMetadata()?.featureErrors).toEqual({});

      const springShape = registry.get('sw-rect')!;
      const springCheck = scope.track(new oc.BRepCheck_Analyzer(springShape, true));
      expect(springCheck.IsValid_1(springShape)).toBe(true);

      const expectedSpringVol = 1.5 * 4.0 * expectedLen;
      const measuredSpringVol = measureSolidVolume(oc, springShape, scope);
      expect(Math.abs(measuredSpringVol - expectedSpringVol) / expectedSpringVol).toBeLessThan(5e-3);

      const springMesh = tesselateShape(oc, springShape, 'sw-rect', 0.1, 0.4);
      expect(Math.abs(springMesh.boundingBox.min.z - -2.0)).toBeLessThan(0.05);
      expect(Math.abs(springMesh.boundingBox.max.z - 2.0)).toBeLessThan(0.05);

      // 4D. 截面徑向寬度 (6.5 mm >= pitch 6.0 mm) 必主動拋出含「自交」之錯誤
      const wideSk = makeRectProfileSketch('sk-wide', normalPlane, 6.5, 2.0);
      const wideSweep: SweepFeature = {
        ...rectSweep,
        id: 'sw-wide-fail',
        profileSketchId: 'sk-wide',
      };
      expect(() =>
        makeSweep(
          oc,
          {
            sweep: wideSweep,
            allFeatures: [spiral, wideSk, wideSweep],
            evaluatedSketchPlanes: new Map([['sk-wide', normalPlane]]),
            evaluatedDatumPlanes: new Map([['plane-front', SKETCH_PLANE_FRONT]]),
            resolveShapeByFeatureId: (id) => registry.get(id),
          },
          scope
        )
      ).toThrow(/自交/);
    } finally {
      scope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }
  });

  it('Q5: 連續 10 輪平面蝸線、條帶建面與掃掠重算零洩漏冒煙壓測（HEAPU8.length 成長 === 0）', async () => {
    const freshOc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const spiral: SpiralCurveFeature = {
      id: 'sp-leak',
      name: 'SpiralLeak',
      type: 'SPIRAL',
      isVisible: true,
      isSuppressed: false,
      lawType: 'ARCHIMEDEAN',
      basePlaneOrFaceRef: 'plane-front',
      startRadius: 10,
      pitch: 6,
      revolutions: 2,
      startAngleDeg: 0,
      direction: 'OUTWARD',
      handedness: 'CCW',
    };
    const normalPlane = makeSpiralStartNormalPlane(10, 6);
    const circleSk = makeCircleProfileSketch('sk-leak', normalPlane, 1.0);
    const sweepFeat: SweepFeature = {
      id: 'sw-leak',
      name: 'SpiralSweepLeak',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-leak',
      pathSpiralId: 'sp-leak',
      orientationMode: 'BINORMAL',
      transitionMode: 'TRANSFORMED',
    };
    const doc = makeDoc('doc-spiral-leak', [spiral, circleSk, sweepFeat]);
    const ctx = makeFrontEvalCtx(freshOc);

    const getHeapLen = () => {
      const mem = (freshOc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      return mem ? mem.length : 0;
    };

    let heapAfterWarmup = 0;
    for (let i = 0; i < 10; i++) {
      engine.clearFingerprints();
      const payloads = engine.recomputeDocument(doc, freshOc);
      expect(payloads.length).toBeGreaterThanOrEqual(2);

      const stripScope = new OCCTScope();
      try {
        const strip = makeSpiralStripFace(spiral, 1.5, 'FLAT', ctx, stripScope);
        stripScope.track(strip.face);
        expect(strip.area).toBeGreaterThan(100);
      } finally {
        stripScope.dispose();
      }

      registry.clear();
      engine.clearFeatureTools();

      if (i === 2) {
        heapAfterWarmup = getHeapLen();
      }
    }

    const heapFinal = getHeapLen();
    expect(heapFinal - heapAfterWarmup).toBe(0);
  }, 120000);
});
