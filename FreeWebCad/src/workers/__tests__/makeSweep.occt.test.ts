/**
 * Task 3.46 真實 OpenCASCADE WASM 整合與零洩漏測試：
 * 1. 圓形截面沿 L 型「直線 + 1/4 圓弧」2D 草圖路徑掃掠彎管，驗證體積誤差 < 0.5% 與預覽網格生成
 * 2. 同心雙圓環截面掃掠空心圓管，驗證內孔貫通 (BRepClass3d_SolidClassifier) 與多種標架/轉角模式
 * 3. SubtractivePipe 沿封閉圓環 (O-Ring) 與開放三次 B-Spline 槽道掃掠除料，驗證體積扣減與水密拓撲
 * 4. pathEdgeRefs 沿立方體邊線掃掠並經 TNP 指紋重定址、錯誤預檢與 200 次迴圈 WASM 記憶體零洩漏驗證
 * File: FreeWebCad/src/workers/__tests__/makeSweep.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { cadWorkerAPI } from '../cad/cad.worker';
import { makeSweep } from '../cad/operations/makeSweep';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { SKETCH_PLANE_FRONT, SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { SketchEntity } from '../../types/sketch';
import type { DocumentTree } from '../../types/document';
import type {
  PadFeature,
  SketchFeature,
  SweepFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { getOcctEnumToken } from '../cad/occtCompat';

const XZ_PLANE: SketchPlaneDefinition = {
  id: 'plane-xz',
  name: 'XZ Plane',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: -1, z: 0 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 0, z: 1 },
};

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
    name: 'SweepTestPart',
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

describe('Task 3.46 Real OCCT WASM: Path Sweep (AdditivePipe / SubtractivePipe, Hollow, 3D Edges & Zero-Leak)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  }, 60000);

  afterEach(async () => {
    await cadWorkerAPI.disposeAll();
  });

  it('1. 圓形截面沿 L 型「直線 + 1/4 圓弧」2D 草圖路徑掃掠彎管，體積誤差 < 0.5% 且預覽網格合法', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skProfile: SketchFeature = {
        id: 'sk-prof-circle',
        name: '圓管截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          'c-outer': {
            id: 'c-outer',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 5,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      // XZ 平面 L 型路徑：(0,0)->(0,40) 直線 + 半徑 20 的 1/4 圓弧連接 (0,40) 至 (20,60)
      const skPath: SketchFeature = {
        id: 'sk-path-lbend',
        name: 'L型路徑',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: XZ_PLANE,
        entities: {
          'p-line': {
            id: 'p-line',
            type: 'LINE',
            start: { x: 0, y: 0 },
            end: { x: 0, y: 40 },
            isConstruction: false,
          },
          'p-arc': {
            id: 'p-arc',
            type: 'ARC',
            center: { x: 20, y: 40 },
            radius: 20,
            startAngle: Math.PI / 2,
            endAngle: Math.PI,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const sweepFeat: SweepFeature = {
        id: 'sweep-lbend',
        name: '掃掠彎管',
        type: 'SWEEP',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        profileSketchId: 'sk-prof-circle',
        pathSketchId: 'sk-path-lbend',
        orientationMode: 'STANDARD',
        transitionMode: 'TRANSFORMED',
      };

      const doc = makeDoc('doc-sweep-1', [skProfile, skPath, sweepFeat]);
      const payloads = dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata();

      expect(Object.keys(meta?.featureErrors ?? {})).toHaveLength(0);
      expect(payloads.length).toBeGreaterThan(0);

      const solid = registry.get('sweep-lbend');
      expect(solid).toBeDefined();
      expect(solid!.IsNull()).toBe(false);
      expect(isShapeValid(oc, solid!, scope)).toBe(true);

      const L_spine = 40 + (Math.PI * 20) / 2;
      const expectedVol = Math.PI * 5 * 5 * L_spine;
      const actualVol = computeVolume(oc, solid!, scope);
      const relErr = Math.abs(actualVol - expectedVol) / expectedVol;
      expect(relErr).toBeLessThan(0.005);

      // 預覽網格生成檢驗
      const preview = await cadWorkerAPI.generateFeaturePreview(doc, sweepFeat);
      expect(preview).not.toBeNull();
      expect(preview!.facePositions.length).toBeGreaterThan(0);
      expect(preview!.faceIndices.length).toBeGreaterThan(0);
    } finally {
      scope.dispose();
    }
  });

  it('2. 同心雙圓環截面掃掠空心圓管，驗證內孔貫通 (SolidClassifier) 與標架/轉角過渡模式', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skHollow: SketchFeature = {
        id: 'sk-prof-hollow',
        name: '空心雙環截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          'c-out': {
            id: 'c-out',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 6,
            isConstruction: false,
          },
          'c-in': {
            id: 'c-in',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 4,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const skPath: SketchFeature = {
        id: 'sk-path-l',
        name: 'L型路徑',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: XZ_PLANE,
        entities: {
          'p-line': {
            id: 'p-line',
            type: 'LINE',
            start: { x: 0, y: 0 },
            end: { x: 0, y: 40 },
            isConstruction: false,
          },
          'p-arc': {
            id: 'p-arc',
            type: 'ARC',
            center: { x: 20, y: 40 },
            radius: 20,
            startAngle: Math.PI / 2,
            endAngle: Math.PI,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const sweepHollow: SweepFeature = {
        id: 'sweep-hollow',
        name: '空心彎管',
        type: 'SWEEP',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        profileSketchId: 'sk-prof-hollow',
        pathSketchId: 'sk-path-l',
        orientationMode: 'STANDARD',
        transitionMode: 'TRANSFORMED',
      };

      const doc = makeDoc('doc-sweep-2', [skHollow, skPath, sweepHollow]);
      dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata();
      expect(Object.keys(meta?.featureErrors ?? {})).toHaveLength(0);

      const solid = registry.get('sweep-hollow');
      expect(solid).toBeDefined();
      expect(isShapeValid(oc, solid!, scope)).toBe(true);

      const L_spine = 40 + (Math.PI * 20) / 2;
      const expectedVol = Math.PI * (6 * 6 - 4 * 4) * L_spine;
      const actualVol = computeVolume(oc, solid!, scope);
      expect(Math.abs(actualVol - expectedVol) / expectedVol).toBeLessThan(0.005);

      // 驗證內孔確實完全貫通不封堵
      expect(oc.BRepClass3d_SolidClassifier_2).toBeDefined();
      const sc = scope.track(new oc.BRepClass3d_SolidClassifier_2!(solid!));
      const pCenter = scope.track(new oc.gp_Pnt_3(0, 0, 20));
      sc.Perform(pCenter, 1e-6);
      expect(getOcctEnumToken(sc.State())).toBe(getOcctEnumToken(oc.TopAbs_State!.TopAbs_OUT));

      const pBendCenter = scope.track(
        new oc.gp_Pnt_3(20 - 20 * Math.SQRT1_2, 0, 40 + 20 * Math.SQRT1_2)
      );
      sc.Perform(pBendCenter, 1e-6);
      expect(getOcctEnumToken(sc.State())).toBe(getOcctEnumToken(oc.TopAbs_State!.TopAbs_OUT));

      const pWall = scope.track(new oc.gp_Pnt_3(5, 0, 20));
      sc.Perform(pWall, 1e-6);
      expect(getOcctEnumToken(sc.State())).toBe(getOcctEnumToken(oc.TopAbs_State!.TopAbs_IN));

      // 測試 FRENET / FIXED / BINORMAL 標架模式與鋭角轉角 RIGHT_CORNER / ROUND_CORNER
      const evaluatedPlanes = new Map<string, SketchPlaneDefinition>([
        ['sk-prof-hollow', SKETCH_PLANE_FRONT],
        ['sk-path-l', XZ_PLANE],
      ]);
      const allFeatures: SketchFeature[] = [skHollow, skPath];
      for (const mode of ['FRENET', 'FIXED', 'BINORMAL'] as const) {
        const res = makeSweep(
          oc,
          {
            sweep: {
              ...sweepHollow,
              id: `sw-${mode}`,
              orientationMode: mode,
              binormalVector: mode === 'BINORMAL' ? { x: 0, y: 1, z: 0 } : undefined,
            },
            allFeatures,
            evaluatedSketchPlanes: evaluatedPlanes,
            resolveShapeByFeatureId: () => undefined,
          },
          scope
        );
        const sRes = scope.track(res.resultSolid);
        expect(isShapeValid(oc, sRes, scope)).toBe(true);
        expect(computeVolume(oc, sRes, scope)).toBeGreaterThan(expectedVol * 0.7);
      }

      // 鋭角 G0 轉角路徑（兩條垂直線）測試 RIGHT_CORNER 與 ROUND_CORNER
      const skSharp: SketchFeature = {
        id: 'sk-path-sharp',
        name: '直角路徑',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: XZ_PLANE,
        entities: {
          'l1': { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 40 }, isConstruction: false },
          'l2': { id: 'l2', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 40, y: 40 }, isConstruction: false },
        },
        constraints: {},
      };
      evaluatedPlanes.set('sk-path-sharp', XZ_PLANE);

      for (const trans of ['RIGHT_CORNER', 'ROUND_CORNER'] as const) {
        const res = makeSweep(
          oc,
          {
            sweep: {
              ...sweepHollow,
              id: `sw-sharp-${trans}`,
              pathSketchId: 'sk-path-sharp',
              transitionMode: trans,
            },
            allFeatures: [skHollow, skSharp],
            evaluatedSketchPlanes: evaluatedPlanes,
            resolveShapeByFeatureId: () => undefined,
          },
          scope
        );
        const sRes = scope.track(res.resultSolid);
        expect(isShapeValid(oc, sRes, scope)).toBe(true);
        expect(computeVolume(oc, sRes, scope)).toBeGreaterThan(4500);
      }
    } finally {
      scope.dispose();
    }
  });

  it('3. SubtractivePipe 沿長方體上表面封閉 O-Ring 與開放 B-Spline 溝槽除料，驗證體積扣減與水密拓撲', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      // 3a. 基底長方體 [-40, 40] x [-40, 40] x [0, 20] (V = 128,000) + O-Ring 溝槽
      const skPlate: SketchFeature = {
        id: 'sk-plate',
        name: '基板',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: makeRectEntities('plate', -40, -40, 40, 40),
        constraints: {},
      };

      const padPlate: PadFeature = {
        id: 'pad-plate',
        name: '基板實體',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-plate',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };

      const topPlane: SketchPlaneDefinition = {
        id: 'plane-top-20',
        name: 'TopZ20',
        origin: { x: 0, y: 0, z: 20 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      const oRingProfPlane: SketchPlaneDefinition = {
        id: 'plane-oring-prof',
        name: 'ORingProfilePlane',
        origin: { x: 0, y: 0, z: 20 },
        normal: { x: 0, y: 1, z: 0 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };

      const skORingProf: SketchFeature = {
        id: 'sk-oring-prof',
        name: 'O環截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-oring-prof',
        plane: oRingProfPlane,
        entities: {
          'c-oring': {
            id: 'c-oring',
            type: 'CIRCLE',
            center: { x: 25, y: 0 },
            radius: 2,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const skORingPath: SketchFeature = {
        id: 'sk-oring-path',
        name: 'O環路徑',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-top-20',
        plane: topPlane,
        entities: {
          'c-path': {
            id: 'c-path',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 25,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const sweepORing: SweepFeature = {
        id: 'sweep-oring-cut',
        name: 'O型環密封槽',
        type: 'SWEEP',
        isVisible: true,
        isSuppressed: false,
        operation: 'SUBTRACT',
        profileSketchId: 'sk-oring-prof',
        pathSketchId: 'sk-oring-path',
        orientationMode: 'STANDARD',
        transitionMode: 'TRANSFORMED',
      };

      const docA = makeDoc('doc-sweep-3a', [
        skPlate,
        padPlate,
        skORingProf,
        skORingPath,
        sweepORing,
      ]);
      dag.recomputeDocument(docA, oc);
      const metaA = dag.getLastRecomputeMetadata();
      expect(Object.keys(metaA?.featureErrors ?? {})).toHaveLength(0);

      const cutSolidA = registry.get('sweep-oring-cut');
      expect(cutSolidA).toBeDefined();
      expect(isShapeValid(oc, cutSolidA!, scope)).toBe(true);
      expect(dag.getFeatureTool('sweep-oring-cut')?.op).toBe('CUT');

      const plateVol = 80 * 80 * 20;
      const expectedHalfTorus = Math.PI * Math.PI * 25 * 2 * 2; // 0.5 * 2*pi^2 * R * r^2
      const removedA = plateVol - computeVolume(oc, cutSolidA!, scope);
      expect(Math.abs(removedA - expectedHalfTorus) / expectedHalfTorus).toBeLessThan(0.005);

      // 3b. 沿開放三次 B-Spline 路徑掃掠切除流道溝槽
      const tNorm = 1 / Math.hypot(20, 15);
      const bspTangent = { x: 20 * tNorm, y: 15 * tNorm, z: 0 };
      const bspXDir = { x: -bspTangent.y, y: bspTangent.x, z: 0 };
      const bspProfPlane: SketchPlaneDefinition = {
        id: 'plane-bsp-prof',
        name: 'BSplineProfPlane',
        origin: { x: -30, y: 0, z: 20 },
        normal: bspTangent,
        xDir: bspXDir,
        yDir: { x: 0, y: 0, z: 1 },
      };

      const skBspProf: SketchFeature = {
        id: 'sk-bsp-prof',
        name: '流道截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-bsp-prof',
        plane: bspProfPlane,
        entities: {
          'c-bsp': {
            id: 'c-bsp',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 3,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const skBspPath: SketchFeature = {
        id: 'sk-bsp-path',
        name: 'BSpline流道路徑',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-top-20',
        plane: topPlane,
        entities: {
          'bsp-1': {
            id: 'bsp-1',
            type: 'BSPLINE',
            degree: 3,
            poles: [
              { x: -30, y: 0 },
              { x: -10, y: 15 },
              { x: 10, y: -15 },
              { x: 30, y: 0 },
            ],
            periodic: false,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const sweepBsp: SweepFeature = {
        id: 'sweep-bsp-cut',
        name: 'BSpline流道切除',
        type: 'SWEEP',
        isVisible: true,
        isSuppressed: false,
        operation: 'SUBTRACT',
        profileSketchId: 'sk-bsp-prof',
        pathSketchId: 'sk-bsp-path',
        orientationMode: 'STANDARD',
        transitionMode: 'TRANSFORMED',
      };

      const docB = makeDoc('doc-sweep-3b', [
        skPlate,
        padPlate,
        skBspProf,
        skBspPath,
        sweepBsp,
      ]);
      dag.recomputeDocument(docB, oc);
      const metaB = dag.getLastRecomputeMetadata();
      expect(Object.keys(metaB?.featureErrors ?? {})).toHaveLength(0);

      const cutSolidB = registry.get('sweep-bsp-cut');
      expect(cutSolidB).toBeDefined();
      expect(isShapeValid(oc, cutSolidB!, scope)).toBe(true);
      const removedB = plateVol - computeVolume(oc, cutSolidB!, scope);
      expect(removedB).toBeGreaterThan(700);
      expect(removedB).toBeLessThan(1200);
    } finally {
      scope.dispose();
    }
  });

  it('4. pathEdgeRefs 沿立方體邊線掃掠並經 TNP 重定址、斷裂/極短路徑預檢與 200 次迴圈零洩漏驗證', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skBox: SketchFeature = {
        id: 'sk-box',
        name: '方塊草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: makeRectEntities('box', 0, 0, 40, 40),
        constraints: {},
      };

      const padBox: PadFeature = {
        id: 'pad-box',
        name: '基礎方塊',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-box',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };

      const docBase = makeDoc('doc-sweep-4-base', [skBox, padBox]);
      dag.recomputeDocument(docBase, oc);
      const boxShape = registry.get('pad-box')!;
      expect(boxShape).toBeDefined();

      // 找出上表面 z=20 沿 Y=0 的前邊與沿 X=40 的右邊兩條相連邊線，並刻意給予錯誤 localIndex 驗證 TNP
      const subIdx = buildSubShapeIndex(oc, boxShape, scope);
      const edgeRefs: TopoSubShapeRef[] = [];
      for (let i = 0; i < subIdx.edgeCount; i++) {
        const edgeShape = getSubShape(oc, subIdx, 'EDGE', i);
        const fp = computeSubShapeFingerprint(oc, edgeShape, 'EDGE', scope);
        const isFrontTop =
          Math.abs(fp.centroid.y - 0) < 1e-3 && Math.abs(fp.centroid.z - 20) < 1e-3;
        const isRightTop =
          Math.abs(fp.centroid.x - 40) < 1e-3 && Math.abs(fp.centroid.z - 20) < 1e-3;
        if (isFrontTop || isRightTop) {
          edgeRefs.push({
            persistentId: `pad-box:Edge:${i}`,
            sourceFeatureId: 'pad-box',
            subType: 'EDGE',
            localIndex: 999 - edgeRefs.length, // 刻意寫錯索引驗證 TNP 指紋重定址
            fingerprint: fp,
          });
        }
      }
      expect(edgeRefs).toHaveLength(2);

      // 建立垂直於 +X 方向位於原點 (0,0,20) 的圓形截面
      const edgeProfPlane: SketchPlaneDefinition = {
        id: 'plane-edge-prof',
        name: 'EdgeProfPlane',
        origin: { x: 0, y: 0, z: 20 },
        normal: { x: 1, y: 0, z: 0 },
        xDir: { x: 0, y: 1, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };

      const skEdgeProf: SketchFeature = {
        id: 'sk-edge-prof',
        name: '邊線掃掠截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-edge-prof',
        plane: edgeProfPlane,
        entities: {
          'c-eprof': {
            id: 'c-eprof',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 3,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const sweepEdge: SweepFeature = {
        id: 'sweep-3d-edges',
        name: '立方體邊線掃掠',
        type: 'SWEEP',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        profileSketchId: 'sk-edge-prof',
        pathEdgeRefs: edgeRefs,
        orientationMode: 'STANDARD',
        transitionMode: 'RIGHT_CORNER',
      };

      const docFull = makeDoc('doc-sweep-4-full', [skBox, padBox, skEdgeProf, sweepEdge]);
      dag.recomputeDocument(docFull, oc);
      const metaFull = dag.getLastRecomputeMetadata();
      expect(Object.keys(metaFull?.featureErrors ?? {})).toHaveLength(0);

      const sweptEdgeSolid = registry.get('sweep-3d-edges');
      expect(sweptEdgeSolid).toBeDefined();
      expect(isShapeValid(oc, sweptEdgeSolid!, scope)).toBe(true);
      expect(computeVolume(oc, sweptEdgeSolid!, scope)).toBeGreaterThan(40 * 40 * 20 + 1200);
      expect(sweepEdge.pathEdgeRefs![0].localIndex).not.toBe(999);
      expect(sweepEdge.pathEdgeRefs![1].localIndex).not.toBe(998);

      // 4b. 錯誤前置預檢：斷裂路徑 / 極短路徑 / 僅選取交會子鏈
      const skDisconnected: SketchFeature = {
        id: 'sk-disconn',
        name: '斷裂路徑',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: XZ_PLANE,
        entities: {
          'd1': { id: 'd1', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false },
          'd2': { id: 'd2', type: 'LINE', start: { x: 60, y: 0 }, end: { x: 60, y: 20 }, isConstruction: false },
        },
        constraints: {},
      };
      const skOneHit: SketchFeature = {
        id: 'sk-onehit',
        name: '單鏈交會路徑',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: XZ_PLANE,
        entities: {
          'h1': { id: 'h1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 30 }, isConstruction: false },
          'h2': { id: 'h2', type: 'LINE', start: { x: 80, y: 0 }, end: { x: 80, y: 30 }, isConstruction: false },
        },
        constraints: {},
      };
      const skTiny: SketchFeature = {
        id: 'sk-tiny',
        name: '極短路徑',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-xz',
        plane: XZ_PLANE,
        entities: {
          't1': { id: 't1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 1e-5 }, isConstruction: false },
        },
        constraints: {},
      };
      const skSmallCirc: SketchFeature = {
        id: 'sk-small-c',
        name: '小圓截面',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: {
          'c': { id: 'c', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4, isConstruction: false },
        },
        constraints: {},
      };

      const errPlaneMap = new Map<string, SketchPlaneDefinition>([
        ['sk-small-c', SKETCH_PLANE_FRONT],
        ['sk-disconn', XZ_PLANE],
        ['sk-onehit', XZ_PLANE],
        ['sk-tiny', XZ_PLANE],
      ]);

      expect(() =>
        makeSweep(
          oc,
          {
            sweep: {
              id: 'sw-err-disconn',
              name: '斷裂測試',
              type: 'SWEEP',
              isVisible: true,
              isSuppressed: false,
              operation: 'ADD',
              profileSketchId: 'sk-small-c',
              pathSketchId: 'sk-disconn',
              orientationMode: 'STANDARD',
              transitionMode: 'TRANSFORMED',
            },
            allFeatures: [skSmallCirc, skDisconnected],
            evaluatedSketchPlanes: errPlaneMap,
            resolveShapeByFeatureId: () => undefined,
          },
          scope
        )
      ).toThrow(/斷裂/);

      expect(() =>
        makeSweep(
          oc,
          {
            sweep: {
              id: 'sw-err-tiny',
              name: '極短測試',
              type: 'SWEEP',
              isVisible: true,
              isSuppressed: false,
              operation: 'ADD',
              profileSketchId: 'sk-small-c',
              pathSketchId: 'sk-tiny',
              orientationMode: 'STANDARD',
              transitionMode: 'TRANSFORMED',
            },
            allFeatures: [skSmallCirc, skTiny],
            evaluatedSketchPlanes: errPlaneMap,
            resolveShapeByFeatureId: () => undefined,
          },
          scope
        )
      ).toThrow(/過短|為空/);

      // 僅取與截面交會的連通路徑 (0,0,0)->(0,0,30)
      const hitRes = makeSweep(
        oc,
        {
          sweep: {
            id: 'sw-onehit',
            name: '單鏈交會',
            type: 'SWEEP',
            isVisible: true,
            isSuppressed: false,
            operation: 'ADD',
            profileSketchId: 'sk-small-c',
            pathSketchId: 'sk-onehit',
            orientationMode: 'STANDARD',
            transitionMode: 'TRANSFORMED',
          },
          allFeatures: [skSmallCirc, skOneHit],
          evaluatedSketchPlanes: errPlaneMap,
          resolveShapeByFeatureId: () => undefined,
        },
        scope
      );
      const hitSolid = scope.track(hitRes.resultSolid);
      expect(isShapeValid(oc, hitSolid, scope)).toBe(true);
      const expectedHitVol = Math.PI * 16 * 30;
      expect(Math.abs(computeVolume(oc, hitSolid, scope) - expectedHitVol) / expectedHitVol).toBeLessThan(0.005);
    } finally {
      scope.dispose();
    }

    // 4c. 200 次迴圈 OCCTScope + TNP 邊線掃掠記憶體零洩漏驗證
    const freshOC = await loadFreshOCCT();
    const baseScope = new OCCTScope();
    try {
      const mkBox = baseScope.track(new freshOC.BRepPrimAPI_MakeBox_1(40, 40, 20));
      const baseBox = baseScope.track(mkBox.Shape());
      const subIdx = buildSubShapeIndex(freshOC, baseBox, baseScope);
      let targetEdgeRef: TopoSubShapeRef | null = null;
      for (let i = 0; i < subIdx.edgeCount; i++) {
        const edgeShape = getSubShape(freshOC, subIdx, 'EDGE', i);
        const fp = computeSubShapeFingerprint(freshOC, edgeShape, 'EDGE', baseScope);
        if (Math.abs(fp.centroid.y - 0) < 1e-3 && Math.abs(fp.centroid.z - 20) < 1e-3) {
          targetEdgeRef = {
            persistentId: `leak-box:Edge:${i}`,
            sourceFeatureId: 'leak-box',
            subType: 'EDGE',
            localIndex: i,
            fingerprint: fp,
          };
          break;
        }
      }
      expect(targetEdgeRef).not.toBeNull();

      const leakPlane: SketchPlaneDefinition = {
        id: 'leak-prof-plane',
        name: 'LeakProf',
        origin: { x: 0, y: 0, z: 20 },
        normal: { x: 1, y: 0, z: 0 },
        xDir: { x: 0, y: 1, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };
      const leakProfSketch: SketchFeature = {
        id: 'sk-leak-prof',
        name: 'LeakProfile',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'leak-prof-plane',
        plane: leakPlane,
        entities: {
          'c': { id: 'c', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 2, isConstruction: false },
        },
        constraints: {},
      };
      const leakSweep: SweepFeature = {
        id: 'sweep-leak',
        name: 'LeakSweep',
        type: 'SWEEP',
        isVisible: true,
        isSuppressed: false,
        operation: 'ADD',
        profileSketchId: 'sk-leak-prof',
        pathEdgeRefs: [targetEdgeRef!],
        orientationMode: 'STANDARD',
        transitionMode: 'TRANSFORMED',
      };
      const leakPlanes = new Map<string, SketchPlaneDefinition>([['sk-leak-prof', leakPlane]]);

      let heapAt50 = 0;
      let heapAt200 = 0;
      for (let iter = 1; iter <= 200; iter++) {
        const iterScope = new OCCTScope();
        try {
          const res = makeSweep(
            freshOC,
            {
              sweep: leakSweep,
              baseShape: baseBox,
              allFeatures: [leakProfSketch],
              evaluatedSketchPlanes: leakPlanes,
              resolveShapeByFeatureId: () => baseBox,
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
