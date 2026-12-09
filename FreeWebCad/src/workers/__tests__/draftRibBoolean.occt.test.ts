/**
 * Task 3.48 真實 OpenCASCADE WASM 整合與零洩漏測試：
 * 1. Draft (獨立拔模斜度)：對 20x20x20 方塊四個側面施加 5° 拔模斜度 (中性面 Z=0)，
 *    驗證頂面面積縮小、側面法向傾角為 5° ± 0.05°、單體水密 Solid，以及誤選平行中性面時明確拋出中文錯誤。
 * 2. Rib (加強肋)：在 L 型底座夾角平面上繪製一條 45° 開放單一直線草圖，施加厚度 6mm 加強肋，
 *    驗證體積精確增加對應三角形肋板體積 (+1200 mm³)、與底座完全聯集單體且包圍盒無外溢穿出面；並驗證 NORMAL_TO_SKETCH 模式。
 * 3. Boolean (多實體布林組合)：對兩個 mergeSolids=false 的重疊立方體分別執行 FUSE / CUT / COMMON，
 *    驗證輸出體積精確符合集合公式 (12000 / 4000 / 4000 mm³)、工具體被消費不殘留分身，以及 OCCTScope 200 次迴圈零記憶體洩漏。
 * File: FreeWebCad/src/workers/__tests__/draftRibBoolean.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { cadWorkerAPI } from '../cad/cad.worker';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { makeDraft } from '../cad/operations/makeDraft';
import { makeRib } from '../cad/operations/makeRib';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { fuseShapes, multiBooleanShapes } from '../cad/operations/booleanOps';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { SketchEntity } from '../../types/sketch';
import type { DocumentTree } from '../../types/document';
import type {
  PadFeature,
  SketchFeature,
  DraftFeature,
  RibFeature,
  BooleanFeature,
} from '../../types/features';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

const PLANE_Z0: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'Front Plane (Z=0)',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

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

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_1(shape);
}

describe('Task 3.48: Draft / Rib / Multi-Body Boolean Real OCCT WASM Tests', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  });

  afterEach(async () => {
    await cadWorkerAPI.disposeAll();
  });

  // =========================================================================
  // 驗證 1：獨立拔模斜度 (Draft)
  // =========================================================================
  it('1. Draft: 對 20x20x20 方塊四個側面施加 5° 拔模斜度 (中性面 Z=0)，驗證頂面面積縮小、側面傾角 5° ± 0.05° 且誤選頂面時拋出中文提示', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skBox: SketchFeature = {
        id: 'sk-draft-box',
        name: '方塊草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: PLANE_Z0,
        entities: makeRectEntities('db', -10, -10, 10, 10),
        constraints: {},
      };
      const padBox: PadFeature = {
        id: 'pad-draft-box',
        name: '方塊本體',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-draft-box',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };

      const doc: DocumentTree = {
        id: 'doc-draft-test',
        name: 'Draft Test Doc',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBox, padBox],
          },
        ],
      };

      dag.recomputeDocument(doc, oc);
      const boxShape = registry.get('pad-draft-box')!;
      expect(boxShape).toBeDefined();
      expect(computeVolume(oc, boxShape, scope)).toBeCloseTo(8000, 1);

      // 找出四個側面 (法向 Z 分量 ≈ 0) 與頂面 (Z ≈ 20)
      const subIdx = buildSubShapeIndex(oc, boxShape, scope);
      const lateralRefs: TopoSubShapeRef[] = [];
      let topFaceRef: TopoSubShapeRef | undefined;

      for (let i = 0; i < subIdx.faceCount; i++) {
        const ref = createTopoSubShapeRef(
          oc,
          boxShape,
          'FACE',
          i,
          'pad-draft-box',
          'pad-draft-box:Face',
          scope
        );
        const nz = ref.fingerprint.normalOrDirection?.z ?? 0;
        if (Math.abs(nz) < 0.1) {
          lateralRefs.push(ref);
        } else if (ref.fingerprint.centroid.z > 19) {
          topFaceRef = ref;
        }
      }

      expect(lateralRefs.length).toBe(4);
      expect(topFaceRef).toBeDefined();

      // 誤選平行於中性面的頂面時，應明確拋出中文錯誤，禁止 C++ Abort
      const invalidDraftFeat: DraftFeature = {
        id: 'draft-invalid',
        name: '錯誤拔模',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: [topFaceRef!],
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 5,
      };
      expect(() =>
        makeDraft(
          oc,
          {
            draft: invalidDraftFeat,
            baseShape: boxShape,
            allFeatures: doc.bodies[0].features,
            evaluatedDatumPlanes: new Map([['plane-front', PLANE_Z0]]),
          },
          scope
        )
      ).toThrow(/平行於中性平面/);

      // 對四個側面施加 5° 拔模斜度 (中性面 Z=0, 拉拔方向 +Z)
      const draftFeat: DraftFeature = {
        id: 'draft-5deg',
        name: '拔模1',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: lateralRefs,
        neutralPlaneRef: 'plane-front',
        pullDirectionRef: 'axis-z',
        angle: 5,
        isReversed: false,
      };
      doc.bodies[0].features.push(draftFeat);
      dag.recomputeDocument(doc, oc);

      const draftedShape = registry.get('draft-5deg')!;
      expect(draftedShape).toBeDefined();
      expect(draftedShape.IsNull()).toBe(false);
      expect(countSolids(oc, draftedShape, scope)).toBe(1);
      expect(isShapeValid(oc, draftedShape, scope)).toBe(true);

      // 理論尺寸驗證：
      // 底面 (Z=0) 維持 20x20 = 400 mm²
      // 頂面 (Z=20) 邊長縮小為 20 - 2 * 20 * tan(5°) ≈ 16.50045 mm，面積 ≈ 272.265 mm²
      const delta = 20 * Math.tan((5 * Math.PI) / 180);
      const expectedTopSide = 20 - 2 * delta;
      const expectedTopArea = expectedTopSide * expectedTopSide;
      const expectedBottomArea = 400;
      const expectedFrustumVol =
        (20 / 3) *
        (expectedBottomArea +
          expectedTopArea +
          Math.sqrt(expectedBottomArea * expectedTopArea));

      const actualVol = computeVolume(oc, draftedShape, scope);
      expect(actualVol).toBeCloseTo(expectedFrustumVol, 1);

      const draftedSub = buildSubShapeIndex(oc, draftedShape, scope);
      let foundTopArea = 0;
      let foundBottomArea = 0;
      const lateralTiltAnglesDeg: number[] = [];

      for (let i = 0; i < draftedSub.faceCount; i++) {
        const fShape = getSubShape(oc, draftedSub, 'FACE', i);
        const face = scope.track(oc.TopoDS.Face_1(fShape));
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
        const area = props.Mass();
        const com = scope.track(props.CentreOfMass());

        const surf = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
        const pln = scope.track(surf.Plane());
        const pos = scope.track(pln.Position());
        const dir = scope.track(pos.Direction());
        const nzAbs = Math.abs(dir.Z());

        if (com.Z() > 19.9) {
          foundTopArea = area;
        } else if (com.Z() < 0.1) {
          foundBottomArea = area;
        } else {
          // 側面法向與水平面夾角 = asin(|nz|)
          const tiltDeg = (Math.asin(Math.min(1, nzAbs)) * 180) / Math.PI;
          lateralTiltAnglesDeg.push(tiltDeg);
        }
      }

      expect(foundBottomArea).toBeCloseTo(400, 1);
      expect(foundTopArea).toBeCloseTo(expectedTopArea, 1);
      expect(foundTopArea).toBeLessThan(400);
      expect(lateralTiltAnglesDeg.length).toBe(4);
      for (const ang of lateralTiltAnglesDeg) {
        expect(Math.abs(ang - 5.0)).toBeLessThan(0.05);
      }

      // 驗證 CADWorker 即時預覽
      await cadWorkerAPI.recomputeDocument(doc);
      const preview = await cadWorkerAPI.generateFeaturePreview(doc, draftFeat);
      expect(preview).not.toBeNull();
      expect(preview!.facePositions.length).toBeGreaterThan(0);
    } finally {
      dag.clearFeatureTools();
      registry.clear();
      scope.dispose();
    }
  });

  // =========================================================================
  // 驗證 2：開放單線骨架加強肋 (Rib)
  // =========================================================================
  it('2. Rib: 在 L 型底座夾角平面上繪製一條 45° 開放單一直線草圖，施加 6mm 加強肋，驗證體積精確增加三角形肋板體積 (+1200 mm³)、單體水密且無外溢穿出面', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      // L 型底座：水平板 [0..40]x[0..10] 聯集 垂直牆 [0..10]x[0..40]，沿 Z 伸長 30mm (體積 = 700 * 30 = 21000 mm³)
      const skLBase: SketchFeature = {
        id: 'sk-l-base',
        name: 'L型底座草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: PLANE_Z0,
        entities: makePolygonEntities('lbase', [
          { x: 0, y: 0 },
          { x: 40, y: 0 },
          { x: 40, y: 10 },
          { x: 10, y: 10 },
          { x: 10, y: 40 },
          { x: 0, y: 40 },
        ]),
        constraints: {},
      };

      const padLBase: PadFeature = {
        id: 'pad-l-base',
        name: 'L型底座',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-l-base',
        depth: 30,
        isSymmetric: false,
        isReversed: false,
      };

      // 在 Z=15 中分面上繪製單一開放 45° 直線：(10, 30) -> (30, 10)
      const planeZ15 = makeZPlane('plane-rib-mid', 15);
      const skRibOpenLine: SketchFeature = {
        id: 'sk-rib-open',
        name: '開放肋骨線草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        attachmentOffset: 15,
        plane: planeZ15,
        entities: {
          'rib-line-1': {
            id: 'rib-line-1',
            type: 'LINE',
            start: { x: 10, y: 30 },
            end: { x: 30, y: 10 },
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const ribFeat: RibFeature = {
        id: 'rib-1',
        name: '加強肋1',
        type: 'RIB',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-rib-open',
        thickness: 6,
        thicknessMode: 'BOTH_SIDES',
        extrudeMode: 'PARALLEL_TO_SKETCH',
        isReversed: false,
      };

      const doc: DocumentTree = {
        id: 'doc-rib-test',
        name: 'Rib Test Doc',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skLBase, padLBase, skRibOpenLine, ribFeat],
          },
        ],
      };

      dag.recomputeDocument(doc, oc);

      const baseShape = registry.get('pad-l-base')!;
      const ribSolid = registry.get('rib-1')!;
      expect(baseShape).toBeDefined();
      expect(ribSolid).toBeDefined();
      expect(ribSolid.IsNull()).toBe(false);

      const baseVol = computeVolume(oc, baseShape, scope);
      const finalVol = computeVolume(oc, ribSolid, scope);
      // L 底座體積 = 21000 mm³；直角三角形肋板面積 = 0.5 * 20 * 20 = 200 mm²，厚度 6mm => +1200 mm³
      expect(baseVol).toBeCloseTo(21000, 1);
      expect(finalVol - baseVol).toBeCloseTo(1200, 1);
      expect(finalVol).toBeCloseTo(22200, 1);

      // 驗證完全聯集為單一水密 Solid
      expect(countSolids(oc, ribSolid, scope)).toBe(1);
      expect(isShapeValid(oc, ribSolid, scope)).toBe(true);

      // 驗證無外溢穿出面：包圍盒嚴格維持在 [0..40] x [0..40] x [0..30]
      const bnd = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(ribSolid, bnd, false);
      const cMin = scope.track(bnd.CornerMin());
      const cMax = scope.track(bnd.CornerMax());
      expect(cMin.X()).toBeGreaterThanOrEqual(-1e-3);
      expect(cMin.Y()).toBeGreaterThanOrEqual(-1e-3);
      expect(cMin.Z()).toBeGreaterThanOrEqual(-1e-3);
      expect(cMax.X()).toBeLessThanOrEqual(40 + 1e-3);
      expect(cMax.Y()).toBeLessThanOrEqual(40 + 1e-3);
      expect(cMax.Z()).toBeLessThanOrEqual(30 + 1e-3);

      // 同時驗證 NORMAL_TO_SKETCH 模式：在 Y=25 平面繪製長 20mm 單線 (x: 10->30, z: 15) 垂直向下延伸至水平底板 (y=10)
      const planeY25: SketchPlaneDefinition = {
        id: 'plane-y25',
        name: 'PlaneY25',
        origin: { x: 0, y: 25, z: 0 },
        normal: { x: 0, y: 1, z: 0 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };
      const skNormalRib: SketchFeature = {
        id: 'sk-normal-rib',
        name: '法向肋草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-top',
        plane: planeY25,
        entities: {
          'nr-l1': {
            id: 'nr-l1',
            type: 'LINE',
            start: { x: 10, y: 15 },
            end: { x: 30, y: 15 },
            isConstruction: false,
          },
        },
        constraints: {},
      };
      const normalRibRes = makeRib(
        oc,
        {
          rib: {
            id: 'rib-normal',
            name: '法向肋',
            type: 'RIB',
            isVisible: true,
            isSuppressed: false,
            sketchId: 'sk-normal-rib',
            thickness: 4,
            thicknessMode: 'BOTH_SIDES',
            extrudeMode: 'NORMAL_TO_SKETCH',
          },
          baseShape,
          allFeatures: [skNormalRib],
          evaluatedSketchPlanes: new Map([['sk-normal-rib', planeY25]]),
        },
        scope
      );
      scope.track(normalRibRes.resultSolid);
      // 長 20 * 寬 4 * 高 (25 - 10 = 15) = 1200 mm³
      expect(computeVolume(oc, normalRibRes.resultSolid, scope) - baseVol).toBeCloseTo(1200, 1);

      // 驗證 CADWorker 即時預覽
      await cadWorkerAPI.recomputeDocument(doc);
      const preview = await cadWorkerAPI.generateFeaturePreview(doc, ribFeat);
      expect(preview).not.toBeNull();
      expect(preview!.facePositions.length).toBeGreaterThan(0);
    } finally {
      dag.clearFeatureTools();
      registry.clear();
      scope.dispose();
    }
  });

  // =========================================================================
  // 驗證 3：多實體布林組合 (PartDesign::Boolean) 與 200 次迴圈零記憶體洩漏
  // =========================================================================
  it('3. Boolean: 兩個 mergeSolids=false 重疊立方體分別執行 FUSE / CUT / COMMON，體積精確符合集合公式且 OCCTScope 200 次迴圈零洩漏', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skCube1: SketchFeature = {
        id: 'sk-cube-1',
        name: '立方體1草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: PLANE_Z0,
        entities: makeRectEntities('c1', 0, 0, 20, 20),
        constraints: {},
      };
      const padCube1: PadFeature = {
        id: 'pad-cube-1',
        name: '立方體1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-cube-1',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
      };

      // 第二個立方體平移 X∈[10, 30]，重疊體積為 10x20x20 = 4000 mm³，且 mergeSolids = false
      const skCube2: SketchFeature = {
        id: 'sk-cube-2',
        name: '立方體2草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: PLANE_Z0,
        entities: makeRectEntities('c2', 10, 0, 30, 20),
        constraints: {},
      };
      const padCube2: PadFeature = {
        id: 'pad-cube-2',
        name: '立方體2_獨立',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-cube-2',
        depth: 20,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: false,
      };

      const runBooleanCase = (op: 'FUSE' | 'CUT' | 'COMMON'): { vol: number; solids: number } => {
        const boolFeat: BooleanFeature = {
          id: `bool-${op.toLowerCase()}`,
          name: `布林_${op}`,
          type: 'BOOLEAN',
          isVisible: true,
          isSuppressed: false,
          operation: op,
          targetBodyFeatureId: 'pad-cube-1',
          toolBodyFeatureIds: ['pad-cube-2'],
          simplifyResult: true,
        };
        const doc: DocumentTree = {
          id: `doc-bool-${op}`,
          name: `Boolean ${op}`,
          unit: 'MMGS',
          activeBodyId: 'body-1',
          rollbackIndex: -1,
          bodies: [
            {
              id: 'body-1',
              name: '主實體',
              placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
              tipFeatureId: null,
              features: [skCube1, padCube1, skCube2, padCube2, boolFeat],
            },
          ],
        };
        dag.recomputeDocument(doc, oc);
        const resShape = registry.get(boolFeat.id)!;
        expect(resShape).toBeDefined();
        expect(resShape.IsNull()).toBe(false);
        expect(isShapeValid(oc, resShape, scope)).toBe(true);
        return {
          vol: computeVolume(oc, resShape, scope),
          solids: countSolids(oc, resShape, scope),
        };
      };

      // 1. FUSE: 8000 + 8000 - 4000 = 12000 mm³，且消費工具體後為單一 Solid
      const fuseRes = runBooleanCase('FUSE');
      expect(fuseRes.solids).toBe(1);
      expect(fuseRes.vol).toBeCloseTo(12000, 1);

      // 2. CUT: 8000 - 4000 = 4000 mm³，工具體不殘留
      const cutRes = runBooleanCase('CUT');
      expect(cutRes.solids).toBe(1);
      expect(cutRes.vol).toBeCloseTo(4000, 1);

      // 3. COMMON: 8000 ∩ 8000 = 4000 mm³，工具體不殘留
      const commonRes = runBooleanCase('COMMON');
      expect(commonRes.solids).toBe(1);
      expect(commonRes.vol).toBeCloseTo(4000, 1);

      // 4. OCCTScope 200 次迴圈零記憶體洩漏測試
      const getHeapSize = (): number => {
        const anyOc = oc as unknown as { HEAPU8?: Uint8Array };
        return anyOc.HEAPU8 ? anyOc.HEAPU8.byteLength : 0;
      };

      // 預熱 10 次
      for (let i = 0; i < 10; i++) {
        const iterScope = new OCCTScope();
        try {
          const b1 = iterScope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
          const s1 = iterScope.track(b1.Shape());
          const p2 = iterScope.track(new oc.gp_Pnt_3(10, 0, 0));
          const b2 = iterScope.track(new oc.BRepPrimAPI_MakeBox_2(p2, 20, 20, 20));
          const s2 = iterScope.track(b2.Shape());
          const out = iterScope.track(multiBooleanShapes(oc, s1, [s2], 'FUSE', true, iterScope));
          expect(out.IsNull()).toBe(false);
        } finally {
          iterScope.dispose();
        }
      }

      const heapBefore = getHeapSize();
      for (let i = 0; i < 200; i++) {
        const iterScope = new OCCTScope();
        try {
          const b1 = iterScope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
          const s1 = iterScope.track(b1.Shape());
          const p2 = iterScope.track(new oc.gp_Pnt_3(10, 0, 0));
          const b2 = iterScope.track(new oc.BRepPrimAPI_MakeBox_2(p2, 20, 20, 20));
          const s2 = iterScope.track(b2.Shape());
          const op = i % 3 === 0 ? 'FUSE' : i % 3 === 1 ? 'CUT' : 'COMMON';
          const out = iterScope.track(multiBooleanShapes(oc, s1, [s2], op, true, iterScope));
          expect(out.IsNull()).toBe(false);
        } finally {
          iterScope.dispose();
        }
      }
      const heapAfter = getHeapSize();
      expect(heapAfter).toBe(heapBefore);
    } finally {
      dag.clearFeatureTools();
      registry.clear();
      scope.dispose();
    }
  });

  // =========================================================================
  // 驗證 4：圓柱體加強肋邊界收斂與 STEP CARTESIAN_POINT 零外溢回歸測試 (Task 3.51+)
  // =========================================================================
  it('4. Rib Regression: Ø40 階梯圓柱施加 PARALLEL_TO_SKETCH 加強肋後，實體包圍盒與匯出 STEP 所有 CARTESIAN_POINT 跨度皆 <= 42.5 mm', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skBarrel: SketchFeature = {
        id: 'sk-cyl-barrel',
        name: '筒身圓柱草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-right',
        plane: {
          id: 'plane-right',
          name: 'Right Plane (YZ)',
          origin: { x: 0, y: 0, z: 0 },
          normal: { x: 1, y: 0, z: 0 },
          xDir: { x: 0, y: 1, z: 0 },
          yDir: { x: 0, y: 0, z: 1 },
        },
        entities: {
          'cyl-c1': {
            id: 'cyl-c1',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 16,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const padBarrel: PadFeature = {
        id: 'pad-cyl-barrel',
        name: '筒身擠出',
        type: 'PAD',
        isVisible: false,
        isSuppressed: false,
        sketchId: 'sk-cyl-barrel',
        depth: 25,
        isSymmetric: false,
        isReversed: true,
      };

      const skFlange: SketchFeature = {
        id: 'sk-cyl-flange',
        name: '法蘭圓柱草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-right',
        plane: {
          id: 'plane-right',
          name: 'Right Plane (YZ)',
          origin: { x: 0, y: 0, z: 0 },
          normal: { x: 1, y: 0, z: 0 },
          xDir: { x: 0, y: 1, z: 0 },
          yDir: { x: 0, y: 0, z: 1 },
        },
        entities: {
          'flange-c1': {
            id: 'flange-c1',
            type: 'CIRCLE',
            center: { x: 0, y: 0 },
            radius: 20,
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const padFlange: PadFeature = {
        id: 'pad-cyl-flange',
        name: '法蘭擠出',
        type: 'PAD',
        isVisible: false,
        isSuppressed: false,
        sketchId: 'sk-cyl-flange',
        depth: 15,
        isSymmetric: false,
        isReversed: false,
      };

      const skRib: SketchFeature = {
        id: 'sk-cyl-rib',
        name: '圓柱加強肋草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: PLANE_Z0,
        entities: {
          'cyl-rib-l1': {
            id: 'cyl-rib-l1',
            type: 'LINE',
            start: { x: -20, y: 17.5 },
            end: { x: 0, y: 19.2 },
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const ribCyl: RibFeature = {
        id: 'rib-cyl',
        name: '圓柱加強肋',
        type: 'RIB',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-cyl-rib',
        thickness: 3,
        thicknessMode: 'BOTH_SIDES',
        extrudeMode: 'PARALLEL_TO_SKETCH',
        isReversed: false,
      };

      const doc: DocumentTree = {
        id: 'doc-cyl-rib-reg',
        name: 'Cyl Rib Regression',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [
              ...getDefaultDatumPlanes(),
              skBarrel,
              padBarrel,
              skFlange,
              padFlange,
              skRib,
              ribCyl,
            ],
          },
        ],
      };

      const payloads = dag.recomputeDocument(doc, oc);
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      expect(payloads.length).toBeGreaterThan(0);

      const ribSolid = registry.get('rib-cyl')!;
      expect(ribSolid).toBeDefined();
      expect(ribSolid.IsNull()).toBe(false);
      expect(countSolids(oc, ribSolid, scope)).toBe(1);

      const bnd = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(ribSolid, bnd, false);
      const cMin = scope.track(bnd.CornerMin());
      const cMax = scope.track(bnd.CornerMax());
      expect(cMax.Y() - cMin.Y()).toBeLessThanOrEqual(42.5);
      expect(cMax.Z() - cMin.Z()).toBeLessThanOrEqual(42.5);

      const stepBytes = exportStepFromShapes(oc, [ribSolid]);
      const stepText = new TextDecoder().decode(stepBytes);
      expect(stepText).toContain('MANIFOLD_SOLID_BREP');

      // 解析所有 3D CARTESIAN_POINT，嚴禁出現 makeRib 舊版的 ±98.315 mm 外溢基準面原點
      const ptRegex = /CARTESIAN_POINT\([^,]*,\(([^)]+)\)\)/g;
      let minY = Infinity;
      let maxY = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      let m: RegExpExecArray | null;
      while ((m = ptRegex.exec(stepText)) !== null) {
        const nums = m[1].split(',').map((s) => Number(s.trim()));
        if (nums.length === 3 && nums.every((n) => Number.isFinite(n))) {
          minY = Math.min(minY, nums[1]);
          maxY = Math.max(maxY, nums[1]);
          minZ = Math.min(minZ, nums[2]);
          maxZ = Math.max(maxZ, nums[2]);
        }
      }
      expect(maxY - minY).toBeLessThanOrEqual(42.5);
      expect(maxZ - minZ).toBeLessThanOrEqual(42.5);
    } finally {
      dag.clearFeatureTools();
      registry.clear();
      scope.dispose();
    }
  });

  // =========================================================================
  // 驗證 5：圓柱面 + 導出口複合輪廓拔模 1.5° -> 真實 CONICAL_SURFACE 驗證 (Task 3.51+)
  // =========================================================================
  it('5. Draft Cylinder: Ø112 圓柱與導出口複合側牆施加 1.5° 拔模斜度，必須於 STEP 產生真實 CONICAL_SURFACE', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const yArc = 56 * Math.sin((2 * Math.PI) / 3);
      const xArc = 56 * Math.cos((2 * Math.PI) / 3); // -28
      const skBase: SketchFeature = {
        id: 'sk-housing-draft',
        name: '上座底座輪廓',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: PLANE_Z0,
        entities: {
          'hd-arc': {
            id: 'hd-arc',
            type: 'ARC',
            center: { x: 0, y: 0 },
            radius: 56,
            startAngle: (-2 * Math.PI) / 3,
            endAngle: (2 * Math.PI) / 3,
            isConstruction: false,
          },
          'hd-l1': {
            id: 'hd-l1',
            type: 'LINE',
            start: { x: xArc, y: yArc },
            end: { x: -72, y: 37.5 },
            isConstruction: false,
          },
          'hd-l2': {
            id: 'hd-l2',
            type: 'LINE',
            start: { x: -72, y: 37.5 },
            end: { x: -72, y: -37.5 },
            isConstruction: false,
          },
          'hd-l3': {
            id: 'hd-l3',
            type: 'LINE',
            start: { x: -72, y: -37.5 },
            end: { x: xArc, y: -yArc },
            isConstruction: false,
          },
        },
        constraints: {},
      };

      const padBase: PadFeature = {
        id: 'pad-housing-draft',
        name: '上座擠出',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-housing-draft',
        depth: 35,
        isSymmetric: false,
        isReversed: false,
      };

      const doc: DocumentTree = {
        id: 'doc-housing-draft',
        name: 'Housing Draft Test',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBase, padBase],
          },
        ],
      };

      dag.recomputeDocument(doc, oc);
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const baseShape = registry.get('pad-housing-draft')!;
      expect(baseShape).toBeDefined();

      // 找出所有側面 (4 個側面：1 個圓柱面 + 3 個導出口平面)
      const subIdx = buildSubShapeIndex(oc, baseShape, scope);
      const sideRefs: TopoSubShapeRef[] = [];
      let topFaceRef: TopoSubShapeRef | undefined;
      for (let i = 0; i < subIdx.faceCount; i++) {
        const ref = createTopoSubShapeRef(
          oc,
          baseShape,
          'FACE',
          i,
          'pad-housing-draft',
          'pad-housing-draft:Face',
          scope
        );
        const nz = ref.fingerprint.normalOrDirection?.z ?? 0;
        if (Math.abs(nz) < 0.1) {
          sideRefs.push(ref);
        } else if (ref.fingerprint.centroid.z > 34) {
          topFaceRef = ref;
        }
      }
      expect(sideRefs.length).toBe(4);
      expect(topFaceRef).toBeDefined();

      const draftFeat: DraftFeature = {
        id: 'draft-housing-sides',
        name: '外牆拔模1.5度',
        type: 'DRAFT',
        isVisible: true,
        isSuppressed: false,
        targetFaces: sideRefs,
        neutralPlaneRef: topFaceRef!,
        pullDirectionRef: 'axis-z',
        angle: 1.5,
        isReversed: false,
      };

      doc.bodies[0].features.push(draftFeat);
      dag.recomputeDocument(doc, oc);
      expect(dag.getLastRecomputeMetadata()?.featureErrors ?? {}).toEqual({});
      const draftedShape = registry.get('draft-housing-sides')!;
      expect(draftedShape).toBeDefined();
      expect(draftedShape.IsNull()).toBe(false);
      expect(countSolids(oc, draftedShape, scope)).toBe(1);
      expect(isShapeValid(oc, draftedShape, scope)).toBe(true);

      const stepBytes = exportStepFromShapes(oc, [draftedShape]);
      const stepText = new TextDecoder().decode(stepBytes);
      expect(stepText).toContain('CONICAL_SURFACE');
      const coneMatches = stepText.match(/CONICAL_SURFACE\(/g) ?? [];
      expect(coneMatches.length).toBeGreaterThanOrEqual(1);
    } finally {
      dag.clearFeatureTools();
      registry.clear();
      scope.dispose();
    }
  });

  it('Test 6 (Zero-Area Wire & Degenerate Fuse Guard): 零面積來回重疊草圖線框不得產出退化面，且 fuseShapes 不得吞噬有效基底實體', () => {
    const scope = new OCCTScope();
    try {
      const collapsedLoop: SketchEntity[] = [
        {
          id: 'l-fwd',
          type: 'LINE',
          start: { x: 20, y: 50 },
          end: { x: 40, y: 50 },
          isConstruction: false,
        },
        {
          id: 'l-back',
          type: 'LINE',
          start: { x: 40, y: 50 },
          end: { x: 20, y: 50 },
          isConstruction: false,
        },
      ];
      const degenerateFaces = makeWireFaces(oc, collapsedLoop, PLANE_Z0, scope);
      expect(degenerateFaces.length).toBe(0);

      // 構造合法 20x20x20 基底實體與零體積退化工具體，驗證 fuseShapes 拒絕吞噬實體
      const boxMaker = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      const baseSolid = scope.track(boxMaker.Shape());
      const p1 = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const p2 = scope.track(new oc.gp_Pnt_3(10, 0, 0));
      const edgeMaker = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
      const degenerateEdge = scope.track(edgeMaker.Edge());
      const prismVec = scope.track(new oc.gp_Vec_4(0, 0, 10));
      const degenerateShell = scope.track(
        scope.track(new oc.BRepPrimAPI_MakePrism_1(degenerateEdge, prismVec, false, true)).Shape()
      );

      expect(() => fuseShapes(oc, baseSolid, degenerateShell, scope)).toThrow(/degenerate volume|zero/i);
    } finally {
      scope.dispose();
    }
  });
});
