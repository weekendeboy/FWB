/**
 * Task 3.47 真實 OpenCASCADE WASM 整合與零洩漏測試：
 * 1. 方轉圓變徑管實心放樣（40x40 矩形 -> R=10 圓形，Z=0->30）：驗證單體 Solid、底面積 1600、頂面積 ≈ 314.16、理論體積與 DAG 上游偏移重算及預覽網格
 * 2. 帶內孔方管轉圓管中空放樣：驗證內孔貫通 (SolidClassifier)、體積精確扣減內芯、孔洞數不匹配警告與共面退化攔截
 * 3. 直紋面 (isRuled) vs 平滑過渡 (useSmoothing) 3 截面放樣、B-Spline 漸變截面、DatumPoint / 單點草圖尖錐收斂與首尾閉環 (isClosed)
 * 4. SubtractiveLoft 長方體切除梯形變圓形錐孔 + OCCTScope 200 次迴圈零記憶體洩漏驗證
 * File: FreeWebCad/src/workers/__tests__/makeLoft.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { cadWorkerAPI } from '../cad/cad.worker';
import { makeLoft, makeLoftToolShape } from '../cad/operations/makeLoft';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { SketchEntity } from '../../types/sketch';
import type { DocumentTree } from '../../types/document';
import type {
  PadFeature,
  SketchFeature,
  DatumPointFeature,
  LoftFeature,
} from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { getOcctEnumToken } from '../cad/occtCompat';

function makeZPlane(id: string, z: number): SketchPlaneDefinition {
  return {
    id,
    name: `PlaneZ${z}`,
    origin: { x: 0, y: 0, z },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
}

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

function makePolygonEntities(
  id: string,
  pts: Array<{ x: number; y: number }>
): Record<string, SketchEntity> {
  const res: Record<string, SketchEntity> = {};
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    res[`${id}-e${i}`] = {
      id: `${id}-e${i}`,
      type: 'LINE',
      start: { ...a },
      end: { ...b },
      isConstruction: false,
    };
  }
  return res;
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

function countSolids(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  let count = 0;
  while (exp.More()) {
    scope.track(exp.Current());
    count++;
    exp.Next();
  }
  return count;
}

function getFaceAreasByZ(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): Array<{ z: number; area: number }> {
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  const faces: Array<{ z: number; area: number }> = [];
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    const face = scope.track(oc.TopoDS.Face_1(cur));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    const com = scope.track(props.CentreOfMass());
    faces.push({ z: com.Z(), area: props.Mass() });
    exp.Next();
  }
  return faces;
}

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_1(shape);
}

function makeDoc(
  docId: string,
  features: DocumentTree['bodies'][0]['features']
): DocumentTree {
  return {
    id: docId,
    name: 'LoftTestPart',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features: [...getDefaultDatumPlanes(), ...features],
      },
    ],
  };
}

describe('Task 3.47 Real OCCT WASM: Multi-Section Loft (AdditiveLoft / SubtractiveLoft, Hollow, Ruled/Smooth/BSpline, Vertex & Zero-Leak)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  }, 60000);

  afterEach(async () => {
    await cadWorkerAPI.disposeAll();
  });

  it('1. 方轉圓變徑管實心放樣 (40x40 -> R=10, Z=0->30)：驗證單體 Solid、底/頂面積、理論體積、預覽網格與上游偏移即時重算', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skSquare: SketchFeature = {
        id: 'sk-loft-sq',
        name: '底面方形截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: makeZPlane('plane-front', 0),
        entities: makeRectEntities('sq', -20, -20, 20, 20),
        constraints: {},
      };

      const skCircle: SketchFeature = {
        id: 'sk-loft-circ',
        name: '頂面圓形截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        attachmentOffset: 30,
        plane: makeZPlane('plane-z30', 30),
        entities: {
          'c-top': {
            id: 'c-top',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 10,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const loftFeat: LoftFeature = {
        id: 'loft-sq-to-circ',
        name: '方變圓變徑管',
        type: 'LOFT',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        sections: [
          { refType: 'SKETCH', refId: 'sk-loft-sq' },
          { refType: 'SKETCH', refId: 'sk-loft-circ' },
        ],
        isSolid: true,
        isRuled: false,
        isClosed: false,
      };

      const doc = makeDoc('doc-loft-1', [skSquare, skCircle, loftFeat]);
      const payloads = dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata();

      expect(Object.keys(meta?.featureErrors ?? {})).toHaveLength(0);
      expect(payloads.length).toBeGreaterThan(0);

      const solid = registry.get('loft-sq-to-circ');
      expect(solid).toBeDefined();
      expect(solid!.IsNull()).toBe(false);
      expect(isShapeValid(oc, solid!, scope)).toBe(true);
      expect(countSolids(oc, solid!, scope)).toBe(1);

      const faceAreas = getFaceAreasByZ(oc, solid!, scope);
      const bottomCap = faceAreas.find((f) => Math.abs(f.z - 0) < 1e-3);
      const topCap = faceAreas.find((f) => Math.abs(f.z - 30) < 1e-3);
      expect(bottomCap).toBeDefined();
      expect(topCap).toBeDefined();
      expect(Math.abs(bottomCap!.area - 1600)).toBeLessThan(1e-2);
      expect(Math.abs(topCap!.area - Math.PI * 100)).toBeLessThan(0.1);

      // 截錐理論體積 ≈ (30/3)*(1600 + 314.16 + sqrt(1600*314.16)) ≈ 26231.4，放樣實測約 26344
      const vol30 = computeVolume(oc, solid!, scope);
      expect(vol30).toBeGreaterThan(25500);
      expect(vol30).toBeLessThan(27200);

      // 預覽網格生成檢驗
      const preview = await cadWorkerAPI.generateFeaturePreview(doc, loftFeat);
      expect(preview).not.toBeNull();
      expect(preview!.facePositions.length).toBeGreaterThan(0);
      expect(preview!.faceIndices.length).toBeGreaterThan(0);

      // 驗證 DAG 上游偏移變更自動觸發下游 LOFT 即時重算 (Z=30 -> Z=60)
      skCircle.attachmentOffset = 60;
      dag.recomputeDocument(doc, oc);
      expect(dag.wasRecomputed('loft-sq-to-circ')).toBe(true);
      const solid60 = registry.get('loft-sq-to-circ')!;
      expect(isShapeValid(oc, solid60, scope)).toBe(true);
      const vol60 = computeVolume(oc, solid60, scope);
      expect(Math.abs(vol60 - vol30 * 2) / (vol30 * 2)).toBeLessThan(0.01);
    } finally {
      scope.dispose();
    }
  });

  it('2. 帶內孔方管轉圓管中空放樣：驗證內孔貫通、體積精確扣減、孔數不匹配警告與共面退化攔截', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skHollowSq: SketchFeature = {
        id: 'sk-hollow-sq',
        name: '中空方形截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: makeZPlane('plane-z0', 0),
        entities: {
          ...makeRectEntities('out-sq', -20, -20, 20, 20),
          ...makeRectEntities('in-sq', -10, -10, 10, 10),
        },
        constraints: {},
      };

      const skHollowCirc: SketchFeature = {
        id: 'sk-hollow-circ',
        name: '中空圓形截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        attachmentOffset: 30,
        plane: makeZPlane('plane-z30', 30),
        entities: {
          'out-c': {
            id: 'out-c',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 15,
            isConstruction: false,
          },
          'in-c': {
            id: 'in-c',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 6,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const hollowLoft: LoftFeature = {
        id: 'loft-hollow-pipe',
        name: '中空方轉圓管',
        type: 'LOFT',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        sections: [
          { refType: 'SKETCH', refId: 'sk-hollow-sq' },
          { refType: 'SKETCH', refId: 'sk-hollow-circ' },
        ],
        isSolid: true,
        isRuled: false,
        isClosed: false,
      };

      const doc = makeDoc('doc-loft-2', [skHollowSq, skHollowCirc, hollowLoft]);
      dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata();
      expect(Object.keys(meta?.featureErrors ?? {})).toHaveLength(0);

      const hollowSolid = registry.get('loft-hollow-pipe');
      expect(hollowSolid).toBeDefined();
      expect(isShapeValid(oc, hollowSolid!, scope)).toBe(true);

      // 驗證單獨外實體減內芯實體之精確體積差
      const skOuterSq: SketchFeature = {
        ...skHollowSq,
        id: 'sk-outer-sq',
        entities: makeRectEntities('osq', -20, -20, 20, 20),
      };
      const skOuterCirc: SketchFeature = {
        ...skHollowCirc,
        id: 'sk-outer-c',
        entities: {
          'oc': { id: 'oc', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 15, isConstruction: false },
        },
      };
      const skInnerSq: SketchFeature = {
        ...skHollowSq,
        id: 'sk-inner-sq',
        entities: makeRectEntities('isq', -10, -10, 10, 10),
      };
      const skInnerCirc: SketchFeature = {
        ...skHollowCirc,
        id: 'sk-inner-c',
        entities: {
          'ic': { id: 'ic', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 6, isConstruction: false },
        },
      };

      const planeMap = new Map<string, SketchPlaneDefinition>([
        ['sk-outer-sq', makeZPlane('z0', 0)],
        ['sk-outer-c', makeZPlane('z30', 30)],
        ['sk-inner-sq', makeZPlane('z0', 0)],
        ['sk-inner-c', makeZPlane('z30', 30)],
        ['sk-hollow-sq', makeZPlane('z0', 0)],
        ['sk-hollow-circ', makeZPlane('z30', 30)],
      ]);

      const outerOnly = scope.track(
        makeLoftToolShape(oc, {
          loft: {
            ...hollowLoft,
            id: 'outer-only',
            sections: [
              { refType: 'SKETCH', refId: 'sk-outer-sq' },
              { refType: 'SKETCH', refId: 'sk-outer-c' },
            ],
          },
          allFeatures: [skOuterSq, skOuterCirc],
          evaluatedSketchPlanes: planeMap,
        })
      );
      const innerOnly = scope.track(
        makeLoftToolShape(oc, {
          loft: {
            ...hollowLoft,
            id: 'inner-only',
            sections: [
              { refType: 'SKETCH', refId: 'sk-inner-sq' },
              { refType: 'SKETCH', refId: 'sk-inner-c' },
            ],
          },
          allFeatures: [skInnerSq, skInnerCirc],
          evaluatedSketchPlanes: planeMap,
        })
      );

      const vOuter = computeVolume(oc, outerOnly, scope);
      const vInner = computeVolume(oc, innerOnly, scope);
      const vHollow = computeVolume(oc, hollowSolid!, scope);
      expect(Math.abs(vHollow - (vOuter - vInner)) / (vOuter - vInner)).toBeLessThan(1e-4);

      // 驗證內孔完全貫通
      expect(oc.BRepClass3d_SolidClassifier_2).toBeDefined();
      const sc = scope.track(new oc.BRepClass3d_SolidClassifier_2!(hollowSolid!));
      const pAxisCenter = scope.track(new oc.gp_Pnt_3(0, 0, 15));
      sc.Perform(pAxisCenter, 1e-6);
      expect(getOcctEnumToken(sc.State())).toBe(getOcctEnumToken(oc.TopAbs_State!.TopAbs_OUT));

      const pWall = scope.track(new oc.gp_Pnt_3(12, 0, 15));
      sc.Perform(pWall, 1e-6);
      expect(getOcctEnumToken(sc.State())).toBe(getOcctEnumToken(oc.TopAbs_State!.TopAbs_IN));

      // 驗證內孔數量不匹配時明確拋出中文錯誤
      expect(() =>
        makeLoftToolShape(oc, {
          loft: {
            ...hollowLoft,
            id: 'loft-hole-mismatch',
            sections: [
              { refType: 'SKETCH', refId: 'sk-hollow-sq' },
              { refType: 'SKETCH', refId: 'sk-outer-c' },
            ],
          },
          allFeatures: [skHollowSq, skOuterCirc],
          evaluatedSketchPlanes: planeMap,
        })
      ).toThrow(/內孔迴路數量不一致/);

      // 驗證相鄰共面截面退化前置攔截
      const skCoplanarCirc: SketchFeature = {
        ...skOuterCirc,
        id: 'sk-coplanar-c',
        attachmentOffset: 0,
        plane: makeZPlane('z0-b', 0),
      };
      planeMap.set('sk-coplanar-c', makeZPlane('z0-b', 0));
      expect(() =>
        makeLoftToolShape(oc, {
          loft: {
            ...hollowLoft,
            id: 'loft-coplanar',
            sections: [
              { refType: 'SKETCH', refId: 'sk-outer-sq' },
              { refType: 'SKETCH', refId: 'sk-coplanar-c' },
            ],
          },
          allFeatures: [skOuterSq, skCoplanarCirc],
          evaluatedSketchPlanes: planeMap,
        })
      ).toThrow(/相鄰放樣截面不可重疊在同一平面上/);
    } finally {
      scope.dispose();
    }
  });

  it('3. 直紋面 vs 平滑 B-Spline 3 截面放樣、DatumPoint / 單點草圖尖錐收斂與首尾閉環環體', () => {
    const scope = new OCCTScope();

    try {
      // 3a. 3 圓截面直紋 (isRuled: true) vs 平滑 (isRuled: false, useSmoothing: true)
      const skC1: SketchFeature = {
        id: 'sk-c1',
        name: 'C1',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'p0',
        plane: makeZPlane('p0', 0),
        entities: {
          c1: { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
        },
        constraints: {},
      };
      const skC2: SketchFeature = {
        id: 'sk-c2',
        name: 'C2',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'p15',
        plane: makeZPlane('p15', 15),
        entities: {
          c2: { id: 'c2', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 18, isConstruction: false },
        },
        constraints: {},
      };
      const skC3: SketchFeature = {
        id: 'sk-c3',
        name: 'C3',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'p30',
        plane: makeZPlane('p30', 30),
        entities: {
          c3: { id: 'c3', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 8, isConstruction: false },
        },
        constraints: {},
      };

      const planes3 = new Map<string, SketchPlaneDefinition>([
        ['sk-c1', skC1.plane],
        ['sk-c2', skC2.plane],
        ['sk-c3', skC3.plane],
      ]);

      const ruledSolid = scope.track(
        makeLoftToolShape(oc, {
          loft: {
            id: 'loft-ruled',
            name: '直紋放樣',
            type: 'LOFT',
            isVisible: true,
            isSuppressed: false,
            operation: 'ADD',
            sections: [
              { refType: 'SKETCH', refId: 'sk-c1' },
              { refType: 'SKETCH', refId: 'sk-c2' },
              { refType: 'SKETCH', refId: 'sk-c3' },
            ],
            isSolid: true,
            isRuled: true,
            isClosed: false,
          },
          allFeatures: [skC1, skC2, skC3],
          evaluatedSketchPlanes: planes3,
        })
      );
      const smoothSolid = scope.track(
        makeLoftToolShape(oc, {
          loft: {
            id: 'loft-smooth',
            name: '平滑放樣',
            type: 'LOFT',
            isVisible: true,
            isSuppressed: false,
            operation: 'ADD',
            sections: [
              { refType: 'SKETCH', refId: 'sk-c1' },
              { refType: 'SKETCH', refId: 'sk-c2' },
              { refType: 'SKETCH', refId: 'sk-c3' },
            ],
            isSolid: true,
            isRuled: false,
            isClosed: false,
            useSmoothing: true,
          },
          allFeatures: [skC1, skC2, skC3],
          evaluatedSketchPlanes: planes3,
        })
      );

      expect(isShapeValid(oc, ruledSolid, scope)).toBe(true);
      expect(isShapeValid(oc, smoothSolid, scope)).toBe(true);

      const expectedRuledVol = 5680 * Math.PI;
      const vRuled = computeVolume(oc, ruledSolid, scope);
      const vSmooth = computeVolume(oc, smoothSolid, scope);
      expect(Math.abs(vRuled - expectedRuledVol) / expectedRuledVol).toBeLessThan(1e-4);
      expect(vSmooth).toBeGreaterThan(vRuled * 1.15);

      // 3b. 3 截面週期性 B-Spline 漸變曲面放樣
      const makeBSplineSketch = (id: string, z: number, scale: number): SketchFeature => ({
        id,
        name: id,
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: `p-${z}`,
        plane: makeZPlane(`p-${z}`, z),
        entities: {
          [`bsp-${id}`]: {
            id: `bsp-${id}`,
            type: 'BSPLINE',
            degree: 3,
            periodic: true,
            poles: [
              { x: 15 * scale, y: 0 },
              { x: 10 * scale, y: 12 * scale },
              { x: -12 * scale, y: 8 * scale },
              { x: -15 * scale, y: -4 * scale },
              { x: -6 * scale, y: -13 * scale },
              { x: 10 * scale, y: -10 * scale },
            ],
            isConstruction: false,
          },
        },
        constraints: {},
      });

      const skB1 = makeBSplineSketch('sk-bsp-1', 0, 1.0);
      const skB2 = makeBSplineSketch('sk-bsp-2', 20, 1.4);
      const skB3 = makeBSplineSketch('sk-bsp-3', 40, 0.7);
      const bspPlanes = new Map<string, SketchPlaneDefinition>([
        [skB1.id, skB1.plane],
        [skB2.id, skB2.plane],
        [skB3.id, skB3.plane],
      ]);

      const bspLoft = scope.track(
        makeLoftToolShape(oc, {
          loft: {
            id: 'loft-bspline',
            name: 'BSpline漸變放樣',
            type: 'LOFT',
            isVisible: true,
            isSuppressed: false,
            operation: 'ADD',
            sections: [
              { refType: 'SKETCH', refId: skB1.id },
              { refType: 'SKETCH', refId: skB2.id },
              { refType: 'SKETCH', refId: skB3.id },
            ],
            isSolid: true,
            isRuled: false,
            isClosed: false,
            useSmoothing: true,
          },
          allFeatures: [skB1, skB2, skB3],
          evaluatedSketchPlanes: bspPlanes,
        })
      );
      expect(isShapeValid(oc, bspLoft, scope)).toBe(true);
      expect(computeVolume(oc, bspLoft, scope)).toBeGreaterThan(10000);

      // 3c. DatumPoint 與單一 POINT 草圖尖錐收斂放樣（40x40 方底至 (0,0,30) 頂點，理論體積 = 16000）
      const skSqBase: SketchFeature = {
        id: 'sk-pyr-base',
        name: '方錐底面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: makeZPlane('plane-front', 0),
        entities: makeRectEntities('pyr', -20, -20, 20, 20),
        constraints: {},
      };
      const apexDatumPoint: DatumPointFeature = {
        id: 'dp-apex',
        name: '錐頂基準點',
        type: 'DATUM_POINT',
        isVisible: true,
        isSuppressed: false,
        mode: 'COORDINATES',
        coordinates: { x: 0, y: 0, z: 30 },
        position: { x: 0, y: 0, z: 30 },
      };
      const skPointApex: SketchFeature = {
        id: 'sk-point-apex',
        name: '單點草圖錐頂',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-z30',
        plane: makeZPlane('plane-z30', 30),
        entities: {
          'pt-1': { id: 'pt-1', type: 'POINT', position: { x: 0, y: 0 }, isConstruction: false },
        },
        constraints: {},
      };

      const dagPyr = new DAGEngine(new ShapeRegistry());
      const loftPyr: LoftFeature = {
        id: 'loft-pyramid',
        name: '方錐放樣',
        type: 'LOFT',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        sections: [
          { refType: 'SKETCH', refId: 'sk-pyr-base' },
          { refType: 'DATUM_POINT', refId: 'dp-apex' },
        ],
        isSolid: true,
        isRuled: true,
        isClosed: false,
      };
      dagPyr.recomputeDocument(makeDoc('doc-loft-pyr', [skSqBase, apexDatumPoint, loftPyr]), oc);
      expect(Object.keys(dagPyr.getLastRecomputeMetadata()?.featureErrors ?? {})).toHaveLength(0);
      const pyrSolid = dagPyr.shapeRegistry.get('loft-pyramid')!;
      expect(isShapeValid(oc, pyrSolid, scope)).toBe(true);
      expect(Math.abs(computeVolume(oc, pyrSolid, scope) - 16000)).toBeLessThan(1e-2);
      dagPyr.shapeRegistry.clear();
      dagPyr.clearFeatureTools();

      // 單一 POINT 草圖作為收斂端點
      const pyrFromSkPoint = scope.track(
        makeLoftToolShape(oc, {
          loft: {
            ...loftPyr,
            id: 'loft-sk-point',
            sections: [
              { refType: 'SKETCH', refId: 'sk-pyr-base' },
              { refType: 'SKETCH', refId: 'sk-point-apex' },
            ],
          },
          allFeatures: [skSqBase, skPointApex],
          evaluatedSketchPlanes: new Map([
            ['sk-pyr-base', skSqBase.plane],
            ['sk-point-apex', skPointApex.plane],
          ]),
        })
      );
      expect(isShapeValid(oc, pyrFromSkPoint, scope)).toBe(true);
      expect(Math.abs(computeVolume(oc, pyrFromSkPoint, scope) - 16000)).toBeLessThan(1e-2);

      // 中間截面不可為頂點
      expect(() =>
        makeLoftToolShape(oc, {
          loft: {
            ...loftPyr,
            id: 'loft-mid-vertex',
            sections: [
              { refType: 'SKETCH', refId: 'sk-c1' },
              { refType: 'DATUM_POINT', refId: 'dp-apex' },
              { refType: 'SKETCH', refId: 'sk-c3' },
            ],
          },
          allFeatures: [skC1, apexDatumPoint, skC3],
          evaluatedSketchPlanes: planes3,
        })
      ).toThrow(/僅可位於放樣首段或末段/);

      // 3d. 首尾閉環放樣 (isClosed: true) 構成封閉環體
      const ringPlanes: SketchPlaneDefinition[] = [
        { id: 'rp0', name: 'R0', origin: { x: 20, y: 0, z: 0 }, normal: { x: 0, y: 1, z: 0 }, xDir: { x: 1, y: 0, z: 0 }, yDir: { x: 0, y: 0, z: 1 } },
        { id: 'rp1', name: 'R1', origin: { x: 0, y: 20, z: 0 }, normal: { x: -1, y: 0, z: 0 }, xDir: { x: 0, y: 1, z: 0 }, yDir: { x: 0, y: 0, z: 1 } },
        { id: 'rp2', name: 'R2', origin: { x: -20, y: 0, z: 0 }, normal: { x: 0, y: -1, z: 0 }, xDir: { x: -1, y: 0, z: 0 }, yDir: { x: 0, y: 0, z: 1 } },
        { id: 'rp3', name: 'R3', origin: { x: 0, y: -20, z: 0 }, normal: { x: 1, y: 0, z: 0 }, xDir: { x: 0, y: -1, z: 0 }, yDir: { x: 0, y: 0, z: 1 } },
      ];
      const ringSketches: SketchFeature[] = ringPlanes.map((pl, idx) => ({
        id: `sk-ring-${idx}`,
        name: `Ring${idx}`,
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: pl.id,
        plane: pl,
        entities: {
          [`rc-${idx}`]: { id: `rc-${idx}`, type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4, isConstruction: false },
        },
        constraints: {},
      }));
      const ringLoft = scope.track(
        makeLoftToolShape(oc, {
          loft: {
            id: 'loft-closed-ring',
            name: '閉環環體',
            type: 'LOFT',
            isVisible: true,
            isSuppressed: false,
            operation: 'ADD',
            sections: ringSketches.map((s) => ({ refType: 'SKETCH' as const, refId: s.id })),
            isSolid: true,
            isRuled: false,
            isClosed: true,
          },
          allFeatures: ringSketches,
          evaluatedSketchPlanes: new Map(ringSketches.map((s) => [s.id, s.plane])),
        })
      );
      expect(isShapeValid(oc, ringLoft, scope)).toBe(true);
      expect(computeVolume(oc, ringLoft, scope)).toBeGreaterThan(5500);
      expect(computeVolume(oc, ringLoft, scope)).toBeLessThan(7500);
    } finally {
      scope.dispose();
    }
  });

  it('4. SubtractiveLoft 在長方體內切除梯形變圓形錐孔 + OCCTScope 200 次迴圈零記憶體洩漏驗證', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      // 4a. 60x60x30 基底長方體 (V = 108,000)
      const skBlock: SketchFeature = {
        id: 'sk-block',
        name: '長方體底面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: makeZPlane('plane-front', 0),
        entities: makeRectEntities('blk', -30, -30, 30, 30),
        constraints: {},
      };
      const padBlock: PadFeature = {
        id: 'pad-block',
        name: '基礎方塊',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-block',
        depth: 30,
        isSymmetric: false,
        isReversed: false,
      };

      // 梯形底面 (Z=0，下底 30、上底 20、高 20，面積 = 500) -> 圓形頂面 (Z=30，R=8)
      const skTrap: SketchFeature = {
        id: 'sk-trap',
        name: '梯形截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: makeZPlane('plane-front', 0),
        entities: makePolygonEntities('trap', [
          { x: -15, y: -10 },
          { x: 15, y: -10 },
          { x: 10, y: 10 },
          { x: -10, y: 10 },
        ]),
        constraints: {},
      };
      const skTopCircle: SketchFeature = {
        id: 'sk-top-c',
        name: '頂面圓孔',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        attachmentOffset: 30,
        plane: makeZPlane('plane-z30', 30),
        entities: {
          'c-cut': { id: 'c-cut', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 8, isConstruction: false },
        },
        constraints: {},
      };

      const subLoft: LoftFeature = {
        id: 'loft-sub-cavity',
        name: '梯形變圓錐孔除料',
        type: 'LOFT',
        isVisible: true,
        isSuppressed: false,
        operation: 'SUBTRACT',
        sections: [
          { refType: 'SKETCH', refId: 'sk-trap' },
          { refType: 'SKETCH', refId: 'sk-top-c' },
        ],
        isSolid: true,
        isRuled: false,
        isClosed: false,
      };

      const doc = makeDoc('doc-loft-4', [skBlock, padBlock, skTrap, skTopCircle, subLoft]);
      dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata();
      expect(Object.keys(meta?.featureErrors ?? {})).toHaveLength(0);

      const cutResult = registry.get('loft-sub-cavity');
      expect(cutResult).toBeDefined();
      expect(isShapeValid(oc, cutResult!, scope)).toBe(true);

      const cachedTool = dag.getFeatureTool('loft-sub-cavity');
      expect(cachedTool).toBeDefined();
      expect(cachedTool!.op).toBe('CUT');

      const toolVol = computeVolume(oc, cachedTool!.shape, scope);
      const blockVol = 60 * 60 * 30;
      const cutVol = computeVolume(oc, cutResult!, scope);
      expect(toolVol).toBeGreaterThan(9500);
      expect(toolVol).toBeLessThan(11500);
      expect(Math.abs(blockVol - cutVol - toolVol)).toBeLessThan(1e-1);

      // 驗證中心貫穿腔室為空心 (OUT)，壁面點 (25, 0, 15) 為實體 (IN)
      const sc = scope.track(new oc.BRepClass3d_SolidClassifier_2!(cutResult!));
      const pVoid = scope.track(new oc.gp_Pnt_3(0, 0, 15));
      sc.Perform(pVoid, 1e-6);
      expect(getOcctEnumToken(sc.State())).toBe(getOcctEnumToken(oc.TopAbs_State!.TopAbs_OUT));

      const pSolidWall = scope.track(new oc.gp_Pnt_3(25, 0, 15));
      sc.Perform(pSolidWall, 1e-6);
      expect(getOcctEnumToken(sc.State())).toBe(getOcctEnumToken(oc.TopAbs_State!.TopAbs_IN));
    } finally {
      scope.dispose();
    }

    // 4b. 200 次迴圈 OCCTScope + SubtractiveLoft 零記憶體洩漏驗證
    const freshOC = await loadFreshOCCT();
    const baseScope = new OCCTScope();
    try {
      const mkBox = baseScope.track(new freshOC.BRepPrimAPI_MakeBox_1(60, 60, 30));
      const pShift = baseScope.track(new freshOC.gp_Vec_4(-30, -30, 0));
      const trsf = baseScope.track(new freshOC.gp_Trsf_1());
      trsf.SetTranslation_1(pShift);
      const shiftedMaker = baseScope.track(
        new freshOC.BRepBuilderAPI_Transform_2(baseScope.track(mkBox.Shape()), trsf, true)
      );
      const baseBox = baseScope.track(shiftedMaker.Shape());

      const skLeakSq: SketchFeature = {
        id: 'sk-leak-sq',
        name: 'LeakSq',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'p0',
        plane: makeZPlane('p0', 0),
        entities: makeRectEntities('lsq', -10, -10, 10, 10),
        constraints: {},
      };
      const skLeakCirc: SketchFeature = {
        id: 'sk-leak-c',
        name: 'LeakCirc',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'p30',
        plane: makeZPlane('p30', 30),
        entities: {
          lc: { id: 'lc', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 6, isConstruction: false },
        },
        constraints: {},
      };
      const leakLoft: LoftFeature = {
        id: 'loft-leak',
        name: 'LeakLoft',
        type: 'LOFT',
        isVisible: true,
        isSuppressed: false,
        operation: 'SUBTRACT',
        sections: [
          { refType: 'SKETCH', refId: 'sk-leak-sq' },
          { refType: 'SKETCH', refId: 'sk-leak-c' },
        ],
        isSolid: true,
        isRuled: false,
        isClosed: false,
      };
      const leakPlanes = new Map<string, SketchPlaneDefinition>([
        ['sk-leak-sq', skLeakSq.plane],
        ['sk-leak-c', skLeakCirc.plane],
      ]);

      let heapAt50 = 0;
      let heapAt200 = 0;
      for (let iter = 1; iter <= 200; iter++) {
        const iterScope = new OCCTScope();
        try {
          const res = makeLoft(
            freshOC,
            {
              loft: leakLoft,
              baseShape: baseBox,
              allFeatures: [skLeakSq, skLeakCirc],
              evaluatedSketchPlanes: leakPlanes,
            },
            iterScope
          );
          iterScope.track(res.resultSolid);
        } finally {
          iterScope.dispose();
        }
        const curHeap = (freshOC as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        if (iter === 50) heapAt50 = curHeap;
        if (iter === 200) heapAt200 = curHeap;
      }

      expect(heapAt50).toBeGreaterThan(0);
      expect(heapAt200 - heapAt50).toBe(0);
    } finally {
      baseScope.dispose();
    }
  }, 120000);
});
