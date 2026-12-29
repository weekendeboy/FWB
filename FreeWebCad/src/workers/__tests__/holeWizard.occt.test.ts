/**
 * Task 3.45 真實 OpenCASCADE WASM 整合與洩漏測試：
 * 1. M6 沉頭孔 (COUNTERBORE) 體積扣減與理論公式 V_cut 誤差 < 0.2%
 * 2. M10 皿頭孔 (COUNTERSINK 90°) 體積扣減與圓錐面 (GeomAbs_Cone) 拓撲驗證
 * 3. 118° / 135° 鑽尖錐角 (ANGLED) 產生合法 GeomAbs_Cone 底尖與精準體積驗證
 * 4. 多孔草圖一次切除 4 孔 (含 POINT、非建構 CIRCLE/ARC 圓心，忽略建構圓) 與直接 3D 表面座標打孔
 * 5. 螺紋孔實體 3D 牙型 (modelThreadRelief) 切割驗證
 * 6. HOLE 後接 LINEAR_PATTERN 正確陣列 3 排螺紋孔 (featureToolRegistry CUT 工具體)
 * 7. CADWorkerAPI 即時預覽網格生成 (generateFeaturePreview)
 * 8. OCCTScope 零記憶體洩漏驗證 (HEAPU8.length 成長 === 0)
 * File: FreeWebCad/src/workers/__tests__/holeWizard.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { cadWorkerAPI } from '../cad/cad.worker';
import { makeHole } from '../cad/operations/makeHole';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { computeHoleCutVolume, resolveHoleStandardValues } from '../../utils/holeStandards';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { SKETCH_PLANE_FRONT, SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { SketchEntity } from '../../types/sketch';
import type { DocumentTree } from '../../types/document';
import type {
  HoleFeature,
  LinearPatternFeature,
  PadFeature,
  SketchFeature,
} from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { getOcctEnumToken } from '../cad/occtCompat';

function makeRectEntities(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): Record<string, SketchEntity> {
  return {
    [`${id}-l1`]: {
      id: `${id}-l1`,
      type: 'LINE',
      start: { x: x1, y: y1 },
      end: { x: x2, y: y1 },
      isConstruction: false,
    },
    [`${id}-l2`]: {
      id: `${id}-l2`,
      type: 'LINE',
      start: { x: x2, y: y1 },
      end: { x: x2, y: y2 },
      isConstruction: false,
    },
    [`${id}-l3`]: {
      id: `${id}-l3`,
      type: 'LINE',
      start: { x: x2, y: y2 },
      end: { x: x1, y: y2 },
      isConstruction: false,
    },
    [`${id}-l4`]: {
      id: `${id}-l4`,
      type: 'LINE',
      start: { x: x1, y: y2 },
      end: { x: x1, y: y1 },
      isConstruction: false,
    },
  };
}

function computeVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

function countSurfaceTypes(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { cones: number; cylinders: number; planes: number } {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  const surfEnum = oc.GeomAbs_SurfaceType as Record<string, unknown>;
  const coneVal = getOcctEnumToken(surfEnum.GeomAbs_Cone);
  const cylVal = getOcctEnumToken(surfEnum.GeomAbs_Cylinder);
  const planeVal = getOcctEnumToken(surfEnum.GeomAbs_Plane);

  const seen: TopoDS_Shape[] = [];
  let cones = 0;
  let cylinders = 0;
  let planes = 0;

  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (!seen.some((s) => s.IsSame?.(cur))) {
      seen.push(cur);
      const face = scope.track(oc.TopoDS.Face_1(cur));
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
      const t = getOcctEnumToken(surf.GetType());
      if (t === coneVal) cones++;
      else if (t === cylVal) cylinders++;
      else if (t === planeVal) planes++;
    }
    exp.Next();
  }
  return { cones, cylinders, planes };
}

function createBasePlateDoc(
  docId: string,
  extraFeatures: DocumentTree['bodies'][0]['features'],
  plateW = 120,
  plateH = 80,
  plateThick = 30
): DocumentTree {
  const topFacePlane: SketchPlaneDefinition = {
    id: 'top-face-plane',
    name: 'TopFace',
    origin: { x: 0, y: 0, z: plateThick },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };

  const baseSketch: SketchFeature = {
    id: 'sk-base',
    name: '基板草圖',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: makeRectEntities('plate', 0, 0, plateW, plateH),
    constraints: {},
  };

  const basePad: PadFeature = {
    id: 'pad-base',
    name: '基板',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk-base',
    depth: plateThick,
    isSymmetric: false,
    isReversed: false,
  };

  void topFacePlane;

  return {
    id: docId,
    name: 'HoleWizardTestPart',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features: [...getDefaultDatumPlanes(), baseSketch, basePad, ...extraFeatures],
      },
    ],
  };
}

describe('Task 3.45 Real OCCT WASM: Hole Wizard (Counterbore, Countersink, Drill Point, Pattern & Zero-Leak)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  }, 60000);

  afterEach(async () => {
    await cadWorkerAPI.disposeAll();
  });

  it('1. M6 沉頭孔 (COUNTERBORE) + 118° 鑽尖體積扣減與理論 V_cut 誤差 < 0.2% 且產生合法圓錐底尖', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const m6Cb = resolveHoleStandardValues({
        threadStandard: 'ISO_METRIC_COARSE',
        threadSize: 'M6',
        fitType: 'NORMAL',
        threaded: false,
        holeCutType: 'COUNTERBORE',
      });

      const topPlane: SketchPlaneDefinition = {
        id: 'sk-top',
        name: 'TopFace',
        origin: { x: 0, y: 0, z: 30 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      const skHole: SketchFeature = {
        id: 'sk-hole-m6',
        name: 'M6 孔位草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: topPlane,
        entities: {
          'pt-1': { id: 'pt-1', type: 'POINT', position: { x: 60, y: 40 }, isConstruction: false },
        },
        constraints: {},
      };

      const holeFeat: HoleFeature = {
        id: 'hole-m6-cb',
        name: 'M6 沉頭孔',
        type: 'HOLE',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-hole-m6',
        holeCutType: 'COUNTERBORE',
        threadStandard: 'ISO_METRIC_COARSE',
        threadSize: 'M6',
        fitType: 'NORMAL',
        diameter: m6Cb.diameter,
        depthType: 'DIMENSION',
        depth: 18,
        holeCutDiameter: m6Cb.holeCutDiameter,
        holeCutDepth: m6Cb.holeCutDepth,
        drillPoint: 'ANGLED',
        drillPointAngle: 118,
        threaded: false,
      };

      const doc = createBasePlateDoc('doc-m6-cb', [skHole, holeFeat], 120, 80, 30);
      dag.recomputeDocument(doc, oc);

      const meta = dag.getLastRecomputeMetadata();
      expect(meta?.featureStatuses?.['hole-m6-cb']).toBe('SUCCESS');

      const resultShape = registry.get('hole-m6-cb')!;
      expect(resultShape).toBeDefined();
      expect(resultShape.IsNull()).toBe(false);

      const baseVol = 120 * 80 * 30;
      const actualVol = computeVolume(oc, resultShape, scope);
      const actualCutVol = baseVol - actualVol;
      const expectedCutVol = computeHoleCutVolume({
        diameter: m6Cb.diameter,
        depth: 18,
        depthType: 'DIMENSION',
        holeCutType: 'COUNTERBORE',
        holeCutDiameter: m6Cb.holeCutDiameter,
        holeCutDepth: m6Cb.holeCutDepth,
        drillPoint: 'ANGLED',
        drillPointAngle: 118,
      });

      const relErr = Math.abs(actualCutVol - expectedCutVol) / expectedCutVol;
      expect(relErr).toBeLessThan(0.002);

      // 確認 118° 鑽尖產生至少 1 個 GeomAbs_Cone 圓錐面與沉頭/主孔 2 個圓柱面
      const surfCounts = countSurfaceTypes(oc, resultShape, scope);
      expect(surfCounts.cones).toBeGreaterThanOrEqual(1);
      expect(surfCounts.cylinders).toBeGreaterThanOrEqual(2);
    } finally {
      scope.dispose();
      dag.clearFeatureTools();
      registry.clear();
    }
  });

  it('2. M10 皿頭孔 (COUNTERSINK 90°) + 135° 鑽尖體積誤差 < 0.2% 且產生雙圓錐面 (皿頭錐 + 鑽尖錐)', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const m10Cs = resolveHoleStandardValues({
        threadStandard: 'ISO_METRIC_COARSE',
        threadSize: 'M10',
        fitType: 'NORMAL',
        threaded: false,
        holeCutType: 'COUNTERSINK',
      });

      const holeFeat: HoleFeature = {
        id: 'hole-m10-cs',
        name: 'M10 皿頭孔',
        type: 'HOLE',
        isVisible: true,
        isSuppressed: false,
        placementPoints: [{ point: { x: 60, y: 40, z: 30 }, normal: { x: 0, y: 0, z: 1 } }],
        holeCutType: 'COUNTERSINK',
        threadStandard: 'ISO_METRIC_COARSE',
        threadSize: 'M10',
        fitType: 'NORMAL',
        diameter: m10Cs.diameter,
        depthType: 'DIMENSION',
        depth: 20,
        holeCutDiameter: m10Cs.holeCutDiameter,
        holeCutAngle: 90,
        drillPoint: 'ANGLED',
        drillPointAngle: 135,
        threaded: false,
      };

      const doc = createBasePlateDoc('doc-m10-cs', [holeFeat], 120, 80, 30);
      dag.recomputeDocument(doc, oc);

      const meta = dag.getLastRecomputeMetadata();
      expect(meta?.featureStatuses?.['hole-m10-cs']).toBe('SUCCESS');

      const resultShape = registry.get('hole-m10-cs')!;
      const baseVol = 120 * 80 * 30;
      const actualCutVol = baseVol - computeVolume(oc, resultShape, scope);
      const expectedCutVol = computeHoleCutVolume({
        diameter: m10Cs.diameter,
        depth: 20,
        depthType: 'DIMENSION',
        holeCutType: 'COUNTERSINK',
        holeCutDiameter: m10Cs.holeCutDiameter,
        holeCutAngle: 90,
        drillPoint: 'ANGLED',
        drillPointAngle: 135,
      });

      const relErr = Math.abs(actualCutVol - expectedCutVol) / expectedCutVol;
      expect(relErr).toBeLessThan(0.002);

      // 皿頭圓錐面 + 135° 鑽尖圓錐面 => 至少 2 個 GeomAbs_Cone
      const surfCounts = countSurfaceTypes(oc, resultShape, scope);
      expect(surfCounts.cones).toBeGreaterThanOrEqual(2);
    } finally {
      scope.dispose();
      dag.clearFeatureTools();
      registry.clear();
    }
  });

  it('3. 多孔草圖一次切除 4 孔 (POINT + 非建構 CIRCLE + ARC，忽略建構圓)', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const topPlane: SketchPlaneDefinition = {
        id: 'sk-top',
        name: 'TopFace',
        origin: { x: 0, y: 0, z: 20 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      const skMulti: SketchFeature = {
        id: 'sk-multi-holes',
        name: '4孔定位草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: topPlane,
        entities: {
          'pt-1': { id: 'pt-1', type: 'POINT', position: { x: 25, y: 20 }, isConstruction: false },
          'pt-2': { id: 'pt-2', type: 'POINT', position: { x: 95, y: 20 }, isConstruction: true },
          'cir-3': { id: 'cir-3', type: 'CIRCLE', center: { x: 25, y: 60 }, radius: 3, isConstruction: false },
          'arc-4': {
            id: 'arc-4',
            type: 'ARC',
            center: { x: 95, y: 60 },
            radius: 3,
            startAngle: 0,
            endAngle: Math.PI,
            isConstruction: false,
          },
          'cir-ignore': { id: 'cir-ignore', type: 'CIRCLE', center: { x: 60, y: 40 }, radius: 5, isConstruction: true },
        },
        constraints: {},
      };

      const holeMulti: HoleFeature = {
        id: 'hole-multi-4',
        name: '4孔貫穿孔',
        type: 'HOLE',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-multi-holes',
        holeCutType: 'NONE',
        threadStandard: 'ISO_METRIC_COARSE',
        threadSize: 'M6',
        fitType: 'NORMAL',
        diameter: 6.6,
        depthType: 'THROUGH_ALL',
        depth: 20,
        drillPoint: 'FLAT',
        drillPointAngle: 118,
        threaded: false,
      };

      const doc = createBasePlateDoc('doc-multi-4', [skMulti, holeMulti], 120, 80, 20);
      dag.recomputeDocument(doc, oc);

      expect(dag.getLastRecomputeMetadata()?.featureStatuses?.['hole-multi-4']).toBe('SUCCESS');

      const resultShape = registry.get('hole-multi-4')!;
      const baseVol = 120 * 80 * 20;
      const singleCut = Math.PI * 3.3 * 3.3 * 20;
      const expectedCut = 4 * singleCut;
      const actualCut = baseVol - computeVolume(oc, resultShape, scope);
      const relErr = Math.abs(actualCut - expectedCut) / expectedCut;
      expect(relErr).toBeLessThan(0.002);
    } finally {
      scope.dispose();
      dag.clearFeatureTools();
      registry.clear();
    }
  });

  it('4. 螺紋孔 (M8 攻牙 + modelThreadRelief) 與 HOLE 後接 LINEAR_PATTERN (3排) 正確切除陣列孔', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const m8Tapped = resolveHoleStandardValues({
        threadStandard: 'ISO_METRIC_COARSE',
        threadSize: 'M8',
        threaded: true,
        holeCutType: 'NONE',
      });

      const skSeed: SketchFeature = {
        id: 'sk-seed-hole',
        name: '種子孔草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: {
          id: 'sk-top',
          name: 'TopFace',
          origin: { x: 0, y: 0, z: 25 },
          normal: { x: 0, y: 0, z: 1 },
          xDir: { x: 1, y: 0, z: 0 },
          yDir: { x: 0, y: 1, z: 0 },
        },
        entities: {
          'pt-seed': { id: 'pt-seed', type: 'POINT', position: { x: 25, y: 40 }, isConstruction: false },
        },
        constraints: {},
      };

      const holeFeat: HoleFeature = {
        id: 'hole-m8-tap',
        name: 'M8 螺紋孔',
        type: 'HOLE',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-seed-hole',
        holeCutType: 'NONE',
        threadStandard: 'ISO_METRIC_COARSE',
        threadSize: 'M8',
        diameter: m8Tapped.diameter,
        depthType: 'DIMENSION',
        depth: 16,
        drillPoint: 'ANGLED',
        drillPointAngle: 118,
        threaded: true,
        modelThreadRelief: true,
        threadPitch: m8Tapped.threadPitch,
        threadDepth: 12,
      };

      const linPattern: LinearPatternFeature = {
        id: 'pat-holes-3',
        name: '螺紋孔陣列',
        type: 'LINEAR_PATTERN',
        isVisible: true,
        isSuppressed: false,
        sourceFeatureIds: ['hole-m8-tap'],
        direction: { x: 1, y: 0, z: 0 },
        count: 3,
        spacing: 30,
      };

      const doc = createBasePlateDoc('doc-hole-pattern', [skSeed, holeFeat, linPattern], 120, 80, 25);
      dag.recomputeDocument(doc, oc);

      expect(dag.getLastRecomputeMetadata()?.featureStatuses?.['hole-m8-tap']).toBe('SUCCESS');
      expect(dag.getLastRecomputeMetadata()?.featureStatuses?.['pat-holes-3']).toBe('SUCCESS');
      expect(dag.getFeatureTool('hole-m8-tap')?.op).toBe('CUT');

      const singleHoleShape = registry.get('hole-m8-tap')!;
      const patShape = registry.get('pat-holes-3')!;
      const baseVol = 120 * 80 * 25;
      const oneHoleCut = baseVol - computeVolume(oc, singleHoleShape, scope);
      const threeHoleCut = baseVol - computeVolume(oc, patShape, scope);

      expect(oneHoleCut).toBeGreaterThan(500);
      expect(threeHoleCut).toBeCloseTo(3 * oneHoleCut, 0);

      // 測試 CADWorkerAPI 即時黃色預覽網格生成
      await cadWorkerAPI.recomputeDocument(doc);
      const previewPayload = await cadWorkerAPI.generateFeaturePreview(doc, holeFeat);
      expect(previewPayload).not.toBeNull();
      expect(previewPayload!.faceIndices.length).toBeGreaterThan(0);
    } finally {
      scope.dispose();
      dag.clearFeatureTools();
      registry.clear();
    }
  });

  it('5. OCCTScope 記憶體零洩漏驗證：連續執行 60 次 makeHole 後 WASM HEAPU8.length 成長 === 0', () => {
    const setupScope = new OCCTScope();
    let baseSolid: TopoDS_Shape;
    const holeFeat: HoleFeature = {
      id: 'hole-leak-test',
      name: 'LeakHole',
      type: 'HOLE',
      isVisible: true,
      isSuppressed: false,
      placementPoints: [{ point: { x: 30, y: 30, z: 20 }, normal: { x: 0, y: 0, z: 1 } }],
      holeCutType: 'COUNTERBORE',
      threadStandard: 'ISO_METRIC_COARSE',
      threadSize: 'M6',
      diameter: 6.6,
      depthType: 'DIMENSION',
      depth: 14,
      holeCutDiameter: 11.0,
      holeCutDepth: 6.4,
      drillPoint: 'ANGLED',
      drillPointAngle: 118,
      threaded: false,
    };

    try {
      const faces = makeWireFaces(oc, makeRectEntities('r', 0, 0, 60, 60), SKETCH_PLANE_FRONT, setupScope);
      const rawSolid = makePrism(
        oc,
        { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 },
        setupScope
      );
      setupScope.untrack(rawSolid);
      baseSolid = rawSolid;
    } finally {
      setupScope.dispose();
    }

    try {
      const emptyPlanes = new Map<string, SketchPlaneDefinition>();
      let heapAfterWarmup = 0;

      for (let i = 1; i <= 60; i++) {
        const iterScope = new OCCTScope();
        try {
          const { resultSolid } = makeHole(
            oc,
            {
              hole: holeFeat,
              baseShape: baseSolid,
              allFeatures: [],
              evaluatedSketchPlanes: emptyPlanes,
            },
            iterScope
          );
          iterScope.track(resultSolid);
        } finally {
          iterScope.dispose();
        }
        if (i === 15) {
          heapAfterWarmup = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        }
      }

      const heapEnd = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
      expect(heapEnd - heapAfterWarmup).toBe(0);
    } finally {
      baseSolid.delete();
    }
  }, 120000);
});
