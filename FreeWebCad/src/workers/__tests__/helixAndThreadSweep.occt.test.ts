/**
 * Task 3.53 驗收測試：3D 螺旋曲線 (Helix Curve) 與真實實體螺紋掃掠 (Helical Screw Thread Sweep)
 * File: FreeWebCad/src/workers/__tests__/helixAndThreadSweep.occt.test.ts
 *
 * 驗收項目：
 * 1. 解析圓柱螺旋線弧長精度 (R=10, P=4, N=2)、左右旋符號、錐度螺旋 (5°) 與變螺距 B-Spline 螺旋。
 * 2. SUBTRACT M12 外螺紋真實切削 (AUXILIARY_SPINE / SetMode_5)、BRepCheck_Analyzer 合法性、體積扣減與 STEP 匯出重讀誤差 <= 0.1 mm。
 * 3. ADD 瓶蓋凸出螺旋牙熔接水密性與牙型過寬自交主動拋錯保護。
 * 4. OCCTScope 100 次螺旋生成與螺紋掃掠迴圈零洩漏壓測 (HEAPU8.length 成長 === 0)。
 */

import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { makeHelix } from '../cad/operations/makeHelix';
import { makeSweep } from '../cad/operations/makeSweep';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { readStepStream } from '../cad/io/stepReader';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  HelixCurveFeature,
  SketchFeature,
  PadFeature,
  SweepFeature,
} from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function computeSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

function computeWireLength(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.LinearProperties(shape, props, false, false);
  return props.Mass();
}

function buildTriangleThreadSketch(
  id: string,
  name: string,
  innerRadius: number,
  outerRadius: number,
  halfWidth: number,
  yOffset = 0
): SketchFeature {
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      l1: {
        id: 'l1',
        type: 'LINE',
        isConstruction: false,
        start: { x: innerRadius, y: yOffset },
        end: { x: outerRadius, y: yOffset + halfWidth },
      },
      l2: {
        id: 'l2',
        type: 'LINE',
        isConstruction: false,
        start: { x: outerRadius, y: yOffset + halfWidth },
        end: { x: outerRadius, y: yOffset - halfWidth },
      },
      l3: {
        id: 'l3',
        type: 'LINE',
        isConstruction: false,
        start: { x: outerRadius, y: yOffset - halfWidth },
        end: { x: innerRadius, y: yOffset },
      },
    },
    constraints: {},
  };
}

function buildCirclePadSketch(id: string, name: string, radius: number): SketchFeature {
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-top',
    plane: SKETCH_PLANE_TOP,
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

describe('Task 3.53: 3D Helix Curve & Helical Screw Thread Sweep OCCT Verification', () => {
  it('1. 解析圓柱螺旋線弧長精度、左右旋方向、錐度螺旋 (5°) 與變螺距 B-Spline 螺旋', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const datumPlanes = new Map(
        getDefaultDatumPlanes().map((dp) => [
          dp.id,
          {
            id: dp.id,
            name: dp.name,
            origin: dp.placement.position,
            normal: dp.id === 'plane-top' ? { x: 0, y: 1, z: 0 } : dp.id === 'plane-right' ? { x: 1, y: 0, z: 0 } : { x: 0, y: 0, z: 1 },
            xDir: dp.id === 'plane-right' ? { x: 0, y: 0, z: -1 } : { x: 1, y: 0, z: 0 },
            yDir: dp.id === 'plane-top' ? { x: 0, y: 0, z: -1 } : { x: 0, y: 1, z: 0 },
          },
        ])
      );

      // 1a. 解析圓柱螺旋 R=10, P=4, N=2
      const rhHelix: HelixCurveFeature = {
        id: 'hx-rh',
        name: 'Helix-RH',
        type: 'HELIX',
        isVisible: true,
        isSuppressed: false,
        definitionMode: 'PITCH_AND_REVOLUTIONS',
        basePlaneOrFaceRef: 'plane-top',
        radius: 10,
        pitch: 4,
        height: 8,
        revolutions: 2,
        startAngleDeg: 0,
        handedness: 'RIGHT_HAND',
      };

      const rhRes = makeHelix(
        rhHelix,
        {
          oc,
          evaluatedDatumPlanes: datumPlanes,
          resolveShapeByFeatureId: () => undefined,
        },
        scope
      );
      scope.track(rhRes.wire);

      const expectedLen = 2 * Math.hypot(2 * Math.PI * 10, 4);
      const actualLen = computeWireLength(oc, rhRes.wire, scope);
      expect(Math.abs(actualLen - expectedLen)).toBeLessThanOrEqual(0.05);

      // 1b. 左旋螺旋驗證相反手性符號
      const lhHelix: HelixCurveFeature = {
        ...rhHelix,
        id: 'hx-lh',
        name: 'Helix-LH',
        handedness: 'LEFT_HAND',
      };
      const lhRes = makeHelix(
        lhHelix,
        {
          oc,
          evaluatedDatumPlanes: datumPlanes,
          resolveShapeByFeatureId: () => undefined,
        },
        scope
      );
      scope.track(lhRes.wire);

      // 在四分之一圈處 (約索引 1/8 處)，右旋與左旋的 Z 分量應符號相反
      const quarterIdx = Math.floor(rhRes.samplePoints.length / 8);
      expect(rhRes.samplePoints[quarterIdx].z * lhRes.samplePoints[quarterIdx].z).toBeLessThan(0);

      // 1c. 錐度螺旋 (taperAngle = 5°, 向外擴張)
      const taperedHelix: HelixCurveFeature = {
        ...rhHelix,
        id: 'hx-taper',
        name: 'Helix-Taper',
        taperAngleDeg: 5,
        taperOutward: true,
      };
      const taperRes = makeHelix(
        taperedHelix,
        {
          oc,
          evaluatedDatumPlanes: datumPlanes,
          resolveShapeByFeatureId: () => undefined,
        },
        scope
      );
      scope.track(taperRes.wire);
      const endPt = taperRes.samplePoints[taperRes.samplePoints.length - 1];
      const endRadius = Math.hypot(endPt.x, endPt.z);
      const expectedEndRadius = 10 + 8 * Math.tan((5 * Math.PI) / 180);
      expect(Math.abs(endRadius - expectedEndRadius)).toBeLessThanOrEqual(0.1);

      // 1d. 變螺距 B-Spline 螺旋
      const varHelix: HelixCurveFeature = {
        ...rhHelix,
        id: 'hx-var',
        name: 'Helix-Var',
        isVariablePitch: true,
        variablePitchRegions: [
          { revolution: 0, pitch: 2, radius: 8 },
          { revolution: 1, pitch: 4, radius: 10 },
          { revolution: 2, pitch: 6, radius: 12 },
        ],
      };
      const varRes = makeHelix(
        varHelix,
        {
          oc,
          evaluatedDatumPlanes: datumPlanes,
          resolveShapeByFeatureId: () => undefined,
        },
        scope
      );
      scope.track(varRes.wire);
      const varEndPt = varRes.samplePoints[varRes.samplePoints.length - 1];
      expect(Math.abs(Math.hypot(varEndPt.x, varEndPt.z) - 12)).toBeLessThanOrEqual(0.1);
      expect(Math.abs(varEndPt.y - 8)).toBeLessThanOrEqual(0.1);
    } finally {
      scope.dispose();
    }
  });

  it('2. SUBTRACT M12 外螺紋真實切削 (AUXILIARY_SPINE)、單一合法實體與 STEP 匯出重讀驗證', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const cylSketch = buildCirclePadSketch('sk-cyl', 'CylSketch', 6);
    const cylPad: PadFeature = {
      id: 'pad-cyl',
      name: 'M12-Shaft',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-cyl',
      depth: 12,
      isSymmetric: false,
      isReversed: false,
    };

    const helix: HelixCurveFeature = {
      id: 'hx-m12',
      name: 'M12-Helix',
      type: 'HELIX',
      isVisible: true,
      isSuppressed: false,
      definitionMode: 'PITCH_AND_REVOLUTIONS',
      basePlaneOrFaceRef: 'plane-top',
      radius: 6,
      pitch: 1.75,
      height: 7,
      revolutions: 4,
      startAngleDeg: 0,
      handedness: 'RIGHT_HAND',
    };

    // 60° ISO 牙型切削截面 (於 R=5.1 ~ R=6.2，軸向寬度 1.2 < 1.75)
    const threadSketch = buildTriangleThreadSketch('sk-thread', 'ThreadProfile', 5.1, 6.2, 0.6, 1.0);

    const threadCut: SweepFeature = {
      id: 'sweep-m12-cut',
      name: 'M12-ExternalThread',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'SUBTRACT',
      profileSketchId: 'sk-thread',
      pathHelixId: 'hx-m12',
      orientationMode: 'AUXILIARY_SPINE',
      transitionMode: 'TRANSFORMED',
    };

    const doc: DocumentTree = {
      id: 'doc-m12',
      name: 'M12-Bolt',
      activeBodyId: 'body-1',
      bodies: [
        {
          id: 'body-1',
          name: 'Body',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [cylSketch, cylPad, helix, threadSketch, threadCut],
        },
      ],
      variables: {},
      unit: 'MMGS',
      rollbackIndex: -1,
    };

    const payloads = engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata();

    expect(meta?.featureErrors).toEqual({});
    // 確認 HELIX 未污染 tipFeatureId，tip 仍為最終實體特徵 SWEEP
    expect(meta?.tipFeatureId).toBe('sweep-m12-cut');
    // 輸出應包含 SOLID 與可見的 CURVE (HELIX)
    expect(payloads.some((p) => p.featureId === 'sweep-m12-cut' && p.bodyKind === 'SOLID')).toBe(true);
    expect(payloads.some((p) => p.featureId === 'hx-m12' && p.bodyKind === 'CURVE')).toBe(true);

    const scope = new OCCTScope();
    try {
      const cylShape = registry.get('pad-cyl')!;
      const threadedShape = registry.get('sweep-m12-cut')!;
      expect(threadedShape).toBeDefined();

      const analyzer = scope.track(new oc.BRepCheck_Analyzer(threadedShape, true));
      expect(analyzer.IsValid_1(threadedShape)).toBe(true);

      const baseVol = computeSolidVolume(oc, cylShape, scope);
      const cutVol = computeSolidVolume(oc, threadedShape, scope);
      expect(cutVol).toBeGreaterThan(0);
      expect(cutVol).toBeLessThan(baseVol - 10);

      // STEP 匯出與重讀誤差 <= 0.1 mm (體積相對誤差)
      const stepBuf = exportStepFromShapes(oc, [threadedShape]);
      expect(stepBuf.byteLength).toBeGreaterThan(200);

      const reimported = scope.track(readStepStream(oc, stepBuf));
      expect(reimported.IsNull()).toBe(false);
      const reVol = computeSolidVolume(oc, reimported, scope);
      expect(Math.abs(reVol - cutVol) / cutVol).toBeLessThan(1e-3);
    } finally {
      scope.dispose();
      registry.clear();
      engine.clearFeatureTools();
    }
  });

  it('3. ADD 瓶蓋凸出螺旋牙熔接水密性與牙型過寬自交主動拋錯保護', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const cylSketch = buildCirclePadSketch('sk-cap', 'CapSketch', 8);
    const cylPad: PadFeature = {
      id: 'pad-cap',
      name: 'BottleCapBase',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-cap',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    const helix: HelixCurveFeature = {
      id: 'hx-cap',
      name: 'CapThreadHelix',
      type: 'HELIX',
      isVisible: false,
      isSuppressed: false,
      definitionMode: 'PITCH_AND_REVOLUTIONS',
      basePlaneOrFaceRef: 'plane-top',
      radius: 8,
      pitch: 2.5,
      height: 5,
      revolutions: 2,
      startAngleDeg: 0,
      handedness: 'RIGHT_HAND',
    };

    // 凸出外牙截面 (由 R=7.8 凸出至 R=9.0，軸向寬度 1.4 < pitch 2.5)
    const addThreadSketch = buildTriangleThreadSketch('sk-add-tooth', 'ToothSketch', 9.0, 7.8, 0.7, 1.5);

    const threadAdd: SweepFeature = {
      id: 'sweep-cap-add',
      name: 'CapExternalThread',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-add-tooth',
      pathHelixId: 'hx-cap',
      orientationMode: 'AUXILIARY_SPINE',
      transitionMode: 'TRANSFORMED',
      mergeSolids: true,
    };

    const doc: DocumentTree = {
      id: 'doc-cap',
      name: 'CapThread',
      activeBodyId: 'body-1',
      bodies: [
        {
          id: 'body-1',
          name: 'Body',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [cylSketch, cylPad, helix, addThreadSketch, threadAdd],
        },
      ],
      variables: {},
      unit: 'MMGS',
      rollbackIndex: -1,
    };

    engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata();
    expect(meta?.featureErrors).toEqual({});

    const scope = new OCCTScope();
    try {
      const baseShape = registry.get('pad-cap')!;
      const fusedShape = registry.get('sweep-cap-add')!;
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(fusedShape, true));
      expect(analyzer.IsValid_1(fusedShape)).toBe(true);

      const baseVol = computeSolidVolume(oc, baseShape, scope);
      const fusedVol = computeSolidVolume(oc, fusedShape, scope);
      expect(fusedVol).toBeGreaterThan(baseVol + 5);

      // 牙型過寬自交保護：halfWidth = 1.5 -> 總寬 3.0 mm >= pitch 2.5 mm，應主動拋錯
      const wideSketch = buildTriangleThreadSketch('sk-wide', 'WideTooth', 9.0, 7.8, 1.5, 1.5);
      const wideSweep: SweepFeature = {
        ...threadAdd,
        id: 'sweep-wide-fail',
        profileSketchId: 'sk-wide',
      };
      expect(() =>
        makeSweep(
          oc,
          {
            sweep: wideSweep,
            baseShape,
            allFeatures: [cylSketch, cylPad, helix, wideSketch, wideSweep],
            evaluatedSketchPlanes: new Map([['sk-wide', SKETCH_PLANE_FRONT]]),
            resolveShapeByFeatureId: (id) => registry.get(id),
          },
          scope
        )
      ).toThrow(/自交/);
    } finally {
      scope.dispose();
      registry.clear();
      engine.clearFeatureTools();
    }
  });

  it('4. OCCTScope 10 次螺旋生成與螺紋掃掠迴圈零洩漏冒煙檢查 (100x 壓測於 test:occt:stress)', async () => {
    const oc = await loadFreshOCCT();

    const helix: HelixCurveFeature = {
      id: 'hx-leak',
      name: 'HelixLeakTest',
      type: 'HELIX',
      isVisible: true,
      isSuppressed: false,
      definitionMode: 'PITCH_AND_REVOLUTIONS',
      basePlaneOrFaceRef: 'plane-top',
      radius: 6,
      pitch: 2.0,
      height: 4,
      revolutions: 2,
      startAngleDeg: 0,
      handedness: 'RIGHT_HAND',
    };

    const toothSketch = buildTriangleThreadSketch('sk-leak-tooth', 'ToothLeak', 5.5, 6.5, 0.5, 1.0);
    const sweepFeat: SweepFeature = {
      id: 'sw-leak',
      name: 'SweepLeakTest',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      profileSketchId: 'sk-leak-tooth',
      pathHelixId: 'hx-leak',
      orientationMode: 'AUXILIARY_SPINE',
      transitionMode: 'TRANSFORMED',
    };

    const cylSketch = buildCirclePadSketch('sk-leak-cyl', 'CylLeak', 6);
    const cylPad: PadFeature = {
      id: 'pad-leak-cyl',
      name: 'LeakShaft',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-leak-cyl',
      depth: 8,
      isSymmetric: false,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-leak',
      name: 'LeakDoc',
      activeBodyId: 'body-1',
      bodies: [
        {
          id: 'body-1',
          name: 'Body',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [cylSketch, cylPad, helix, toothSketch, sweepFeat],
        },
      ],
      variables: {},
      unit: 'MMGS',
      rollbackIndex: -1,
    };

    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const getHeapLen = () => {
      const mem = (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      return mem ? mem.length : 0;
    };

    let heapAfterWarmup = 0;
    for (let i = 0; i < 10; i++) {
      engine.clearFingerprints();
      const payloads = engine.recomputeDocument(doc, oc);
      expect(payloads.length).toBeGreaterThan(0);

      registry.clear();
      engine.clearFeatureTools();

      if (i === 2) {
        heapAfterWarmup = getHeapLen();
      }
    }

    const heapFinal = getHeapLen();
    const growth = heapFinal - heapAfterWarmup;
    expect(growth).toBe(0);
  });
});
