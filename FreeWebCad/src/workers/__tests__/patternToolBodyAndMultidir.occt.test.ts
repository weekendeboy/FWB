/**
 * Task 3.31 真實 OpenCASCADE WASM 整合測試：
 * 1. P0-03 (U-3D-03): featureToolRegistry 工具體分離 (PAD/REVOLVE -> FUSE, POCKET/GROOVE -> CUT)，除料孔陣列正確減材不填平
 * 2. P1-14: 3D 線性陣列方向 2 (2D 矩陣)、雙向反轉與跳過實例 (skippedInstances)
 * 3. P0-04 & N-12: 3D 直線邊 / 圓弧邊 / 圓柱面中心軸萃取 (extractAxisFromSubShapeRef) 與 DAG 依賴圖譜聯動
 * 4. P1-04: 合併結果開關 (mergeSolids: false) 產生 TopoDS_Compound 獨立多實體與即時預覽
 * 5. 記憶體零洩漏閘門：featureToolRegistry 連續覆寫與 clearFeatureTools / disposeAll 零堆積增長驗證
 * File: FreeWebCad/src/workers/__tests__/patternToolBodyAndMultidir.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import {
  makeLinearPattern,
  makeCircularPattern,
  makeMirrored,
} from '../cad/operations/makeTransform';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint, createTopoSubShapeRef } from '../cad/TNPEngine';
import { OCCTScope } from '../cad/OCCTScope';
import { DAGEngine, extractAxisFromSubShapeRef } from '../cad/DAGEngine';
import { ShapeRegistry, shapeRegistry } from '../cad/ShapeRegistry';
import { cadWorkerAPI } from '../cad/cad.worker';
import { SKETCH_PLANE_FRONT, SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { SketchEntity } from '../../types/sketch';
import type { DocumentTree } from '../../types/document';
import type {
  SketchFeature,
  PadFeature,
  PocketFeature,
  RevolveFeature,
  GrooveFeature,
  LinearPatternFeature,
  CircularPatternFeature,
  MirroredFeature,
} from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function makeRectEntities(
  id: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): Record<string, SketchEntity> {
  return {
    [`${id}-l1`]: { id: `${id}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    [`${id}-l2`]: { id: `${id}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    [`${id}-l3`]: { id: `${id}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    [`${id}-l4`]: { id: `${id}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  };
}

function makeCircleEntities(
  id: string,
  cx: number,
  cy: number,
  r: number
): Record<string, SketchEntity> {
  return {
    [`${id}-c1`]: { id: `${id}-c1`, type: 'CIRCLE', center: { x: cx, y: cy }, radius: r, isConstruction: false },
  };
}

function computeVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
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
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull()) {
      count++;
    }
    exp.Next();
  }
  return count;
}

describe('Task 3.31 Real OCCT WASM: featureToolRegistry, Multi-Dir Pattern, Custom Axis & Multi-Body', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  }, 60000);

  afterEach(async () => {
    await cadWorkerAPI.disposeAll();
  });

  // ---------------------------------------------------------------------------
  // 1. P0-03 (U-3D-03): featureToolRegistry 分離除料孔陣列 (Pocket / Groove)
  // ---------------------------------------------------------------------------
  it('1. P0-03: 除料孔 (Pocket) 線性陣列、環狀陣列與鏡射真正切除多處孔洞（非填平）', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      // A. 線性陣列除料孔：100x60x10 基板 (體積 60,000) + R=5 貫穿孔 (250π) -> 沿 X 陣列 4 孔 (間距 20)
      const docLin: DocumentTree = {
        id: 'doc-cut-lin',
        name: 'Cut Linear Pattern',
        activeBodyId: 'body-1',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [
              {
                id: 'sk-base',
                name: '底板草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeRectEntities('base', 0, 0, 100, 60),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-base',
                name: '底板',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-base',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-hole',
                name: '孔草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeCircleEntities('hole', 20, 30, 5),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pocket-hole',
                name: '貫穿孔',
                type: 'POCKET',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-hole',
                depth: 10,
                isThroughAll: true,
                isReversed: false,
              } as PocketFeature,
              {
                id: 'pat-lin-hole',
                name: '線性孔陣列',
                type: 'LINEAR_PATTERN',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['pocket-hole'],
                direction: { x: 1, y: 0, z: 0 },
                count: 4,
                spacing: 20,
              } as LinearPatternFeature,
            ],
          },
        ],
      };

      dag.recomputeDocument(docLin, oc);

      expect(dag.getFeatureTool('pad-base')?.op).toBe('FUSE');
      expect(dag.getFeatureTool('pocket-hole')?.op).toBe('CUT');

      const singleHoleShape = registry.get('pocket-hole')!;
      const patHoleShape = registry.get('pat-lin-hole')!;
      expect(singleHoleShape).toBeDefined();
      expect(patHoleShape).toBeDefined();

      const singleHoleVol = Math.PI * 25 * 10;
      expect(computeVolume(oc, singleHoleShape, scope)).toBeCloseTo(60000 - singleHoleVol, 1);
      // 4 個獨立貫穿孔皆成功切出，體積應為 60000 - 4 * 250π
      expect(computeVolume(oc, patHoleShape, scope)).toBeCloseTo(60000 - 4 * singleHoleVol, 1);

      // B. 環狀陣列除料孔：圓盤 R=40, H=10 + 偏心孔 (25, 0) R=3 -> 繞 Z 軸 N=6
      const docCirc: DocumentTree = {
        id: 'doc-cut-circ',
        name: 'Cut Circular Pattern',
        activeBodyId: 'body-1',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [
              {
                id: 'sk-disc',
                name: '圓盤草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeCircleEntities('disc', 0, 0, 40),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-disc',
                name: '圓盤',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-disc',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-ecc-hole',
                name: '偏心孔草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeCircleEntities('ecc', 25, 0, 3),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pocket-ecc',
                name: '偏心孔',
                type: 'POCKET',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-ecc-hole',
                depth: 10,
                isThroughAll: true,
                isReversed: false,
              } as PocketFeature,
              {
                id: 'pat-circ-hole',
                name: '環狀孔陣列',
                type: 'CIRCULAR_PATTERN',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['pocket-ecc'],
                axisRef: 'axis-z',
                count: 6,
                totalAngle: 360,
                isEqualSpacing: true,
              } as CircularPatternFeature,
            ],
          },
        ],
      };

      dag.recomputeDocument(docCirc, oc);
      const discVol = Math.PI * 1600 * 10;
      const eccHoleVol = Math.PI * 9 * 10;
      const circShape = registry.get('pat-circ-hole')!;
      expect(computeVolume(oc, circShape, scope)).toBeCloseTo(discVol - 6 * eccHoleVol, 0);

      // C. 鏡射除料孔：對稱板 X ∈ [-50, 50], Y ∈ [0, 40], H=10，孔位於 (25, 20) R=4 -> 對 X=0 鏡射
      const docMirror: DocumentTree = {
        id: 'doc-cut-mir',
        name: 'Cut Mirror',
        activeBodyId: 'body-1',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [
              {
                id: 'sk-sym-plate',
                name: '對稱板草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeRectEntities('sym', -50, 0, 50, 40),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-sym-plate',
                name: '對稱板',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-sym-plate',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-side-hole',
                name: '單側孔草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeCircleEntities('sh', 25, 20, 4),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pocket-side',
                name: '單側孔',
                type: 'POCKET',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-side-hole',
                depth: 10,
                isThroughAll: true,
                isReversed: false,
              } as PocketFeature,
              {
                id: 'mir-hole',
                name: '鏡射孔',
                type: 'MIRRORED',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['pocket-side'],
                mirrorPlaneRef: 'plane-right',
              } as MirroredFeature,
            ],
          },
        ],
      };

      dag.recomputeDocument(docMirror, oc);
      const mirShape = registry.get('mir-hole')!;
      const sideHoleVol = Math.PI * 16 * 10;
      expect(computeVolume(oc, mirShape, scope)).toBeCloseTo(40000 - 2 * sideHoleVol, 1);

      // D. 旋轉切除 (GROOVE) 工具體陣列 + 多特徵混合 (FUSE + CUT)
      const docMixed: DocumentTree = {
        id: 'doc-mixed-tools',
        name: 'Mixed Fuse & Cut Pattern',
        activeBodyId: 'body-1',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [
              {
                id: 'sk-m-base',
                name: '底板草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeRectEntities('mb', 0, 0, 100, 40),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-m-base',
                name: '底板',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-m-base',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-m-boss',
                name: '凸台草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeRectEntities('mboss', 10, 10, 20, 20),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-m-boss',
                name: '凸台',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-m-boss',
                depth: 15,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-m-hole',
                name: '凸台孔草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeCircleEntities('mh', 15, 15, 2),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pocket-m-hole',
                name: '凸台孔',
                type: 'POCKET',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-m-hole',
                depth: 15,
                isThroughAll: true,
                isReversed: false,
              } as PocketFeature,
              {
                id: 'pat-mixed',
                name: '複合特徵陣列',
                type: 'LINEAR_PATTERN',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['pad-m-boss', 'pocket-m-hole'],
                direction: { x: 1, y: 0, z: 0 },
                count: 2,
                spacing: 40,
              } as LinearPatternFeature,
            ],
          },
        ],
      };

      dag.recomputeDocument(docMixed, oc);
      const mixedShape = registry.get('pat-mixed')!;
      // 底板 100*40*10 = 40000; 兩個凸台新增體積各 10*10*5 = 500; 兩個貫穿孔各切除 π*2²*15 = 60π
      const expectedMixedVol = 40000 + 2 * 500 - 2 * (Math.PI * 4 * 15);
      expect(computeVolume(oc, mixedShape, scope)).toBeCloseTo(expectedMixedVol, 0);

      // E. Groove 工具體登記測試 (旋轉軸 X=0 沿 Y 軸, 繞 Y 旋轉切出環槽)
      const grooveSketchPlane: SketchPlaneDefinition = SKETCH_PLANE_FRONT;
      const docGroove: DocumentTree = {
        id: 'doc-groove',
        name: 'Groove Tool Registry',
        activeBodyId: 'body-1',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [
              {
                id: 'sk-g-block',
                name: '長方塊草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: grooveSketchPlane,
                entities: makeRectEntities('gb', -20, 0, 60, 40),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-g-block',
                name: '長方塊',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-g-block',
                depth: 40,
                isSymmetric: true,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-groove',
                name: '環槽草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: grooveSketchPlane,
                entities: makeRectEntities('grv', 5, 15, 10, 20),
                constraints: {},
              } as SketchFeature,
              {
                id: 'groove-1',
                name: '旋轉切除1',
                type: 'GROOVE',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-groove',
                axisRef: 'axis-y',
                angle: 360,
                isReversed: false,
              } as GrooveFeature,
              {
                id: 'pat-groove',
                name: '環槽陣列',
                type: 'LINEAR_PATTERN',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['groove-1'],
                direction: { x: 0, y: 1, z: 0 },
                count: 2,
                spacing: 10,
              } as LinearPatternFeature,
            ],
          },
        ],
      };

      dag.recomputeDocument(docGroove, oc);
      expect(dag.getFeatureTool('groove-1')?.op).toBe('CUT');
      const grooveSingleVol = computeVolume(oc, registry.get('groove-1')!, scope);
      const groovePatVol = computeVolume(oc, registry.get('pat-groove')!, scope);
      // 第二道環槽會切出額外環狀體積，使總體積進一步減少
      expect(groovePatVol).toBeLessThan(grooveSingleVol - 500);
    } finally {
      dag.clearFeatureTools();
      registry.clear();
      scope.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 2. P1-14: 線性陣列方向 2 (2D 矩陣)、反向與跳過實例 (skippedInstances)
  // ---------------------------------------------------------------------------
  it('2. P1-14: 2D 矩陣線性陣列 (方向 1 & 2)、雙向反轉與跳過實例 (skippedInstances) 精確驗證', () => {
    const scope = new OCCTScope();
    try {
      // 建立 10x10x10 立方體 (體積 1000 mm³)
      const faces = makeWireFaces(oc, makeRectEntities('mat', 0, 0, 10, 10), SKETCH_PLANE_FRONT, scope);
      const cube = scope.track(
        makePrism(
          oc,
          { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 },
          scope
        )
      );

      // 3x2 矩陣 (X 間距 20, Y 間距 20)，跳過 (1,1) -> 共 5 個實例，總體積 5000 mm³
      const matrixBoss = scope.track(
        makeLinearPattern(
          oc,
          {
            type: 'LINEAR_PATTERN',
            baseShape: cube,
            direction: { x: 1, y: 0, z: 0 },
            count: 3,
            spacing: 20,
            direction2: { x: 0, y: 1, z: 0 },
            count2: 2,
            spacing2: 20,
            skippedInstances: ['1,1'],
            mergeSolids: true,
          },
          scope
        )
      );
      expect(computeVolume(oc, matrixBoss, scope)).toBeCloseTo(5000, 1);

      // 反向方向 2 (isReversed2: true) 驗證實例進入 -Y 半空間
      const reversedBoss = scope.track(
        makeLinearPattern(
          oc,
          {
            type: 'LINEAR_PATTERN',
            baseShape: cube,
            direction: { x: 1, y: 0, z: 0 },
            count: 2,
            spacing: 20,
            direction2: { x: 0, y: 1, z: 0 },
            count2: 2,
            spacing2: 25,
            isReversed2: true,
            mergeSolids: false,
          },
          scope
        )
      );
      expect(countSolids(oc, reversedBoss, scope)).toBe(4);
      const bndBoxProps = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(reversedBoss, bndBoxProps, false, false, false);
      const com = scope.track(bndBoxProps.CentreOfMass());
      // Y 位於 [0, 10] 與 [-25, -15]，總質心 Y 為 -7.5
      expect(com.Y()).toBeCloseTo(-7.5, 1);

      // 環狀陣列跳過實例驗證：偏心圓柱 N=6 跳過 #2 與 #4 -> 剩 4 個實例
      const cylFaces = makeWireFaces(oc, makeCircleEntities('cskip', 20, 0, 3), SKETCH_PLANE_FRONT, scope);
      const cyl = scope.track(
        makePrism(oc, { profileShape: cylFaces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope)
      );
      const circSkipped = scope.track(
        makeCircularPattern(
          oc,
          {
            type: 'CIRCULAR_PATTERN',
            baseShape: cyl,
            axisOrigin: { x: 0, y: 0, z: 0 },
            axisDirection: { x: 0, y: 0, z: 1 },
            count: 6,
            totalAngle: 360,
            isEqualSpacing: true,
            skippedInstances: ['2', '4'],
            mergeSolids: false,
          },
          scope
        )
      );
      expect(countSolids(oc, circSkipped, scope)).toBe(4);
      expect(computeVolume(oc, circSkipped, scope)).toBeCloseTo(4 * Math.PI * 9 * 10, 0);
    } finally {
      scope.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 3. P0-04 & N-12: 3D 邊線/圓弧/圓柱面軸線萃取與 DAG 依賴圖連動
  // ---------------------------------------------------------------------------
  it('3. P0-04 & N-12: extractAxisFromSubShapeRef 萃取圓柱面/圓弧/直線邊軸心並與 DAG 依賴圖譜連動', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      // 建立位於 (15, 25, 0) 之圓柱凸台 (R=6, H=20)，驗證圓柱面 CYLINDER 與圓弧邊 CIRCLE 軸心萃取
      const cylFaces = makeWireFaces(
        oc,
        makeCircleEntities('axcyl', 15, 25, 6),
        SKETCH_PLANE_FRONT,
        scope
      );
      const cylPin = scope.track(
        makePrism(oc, { profileShape: cylFaces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 }, scope)
      );
      const subIdx = buildSubShapeIndex(oc, cylPin, scope);

      let cylFaceIdx = -1;
      for (let f = 0; f < subIdx.faceCount; f++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, subIdx, 'FACE', f), 'FACE', scope);
        if (fp.surfaceType === 'CYLINDER') {
          cylFaceIdx = f;
          break;
        }
      }
      expect(cylFaceIdx).toBeGreaterThanOrEqual(0);

      const cylFaceRef = createTopoSubShapeRef(oc, cylPin, 'FACE', cylFaceIdx, 'pad-pin', 'Pin:CylFace', scope);
      const extractedCylAxis = extractAxisFromSubShapeRef(oc, cylPin, cylFaceRef, scope);
      expect(extractedCylAxis).not.toBeNull();
      expect(extractedCylAxis!.origin.x).toBeCloseTo(15, 3);
      expect(extractedCylAxis!.origin.y).toBeCloseTo(25, 3);
      expect(Math.abs(extractedCylAxis!.direction.z)).toBeCloseTo(1, 3);

      let circleEdgeIdx = -1;
      for (let e = 0; e < subIdx.edgeCount; e++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, subIdx, 'EDGE', e), 'EDGE', scope);
        if (fp.curveType === 'CIRCLE') {
          circleEdgeIdx = e;
          break;
        }
      }
      expect(circleEdgeIdx).toBeGreaterThanOrEqual(0);
      const circleEdgeRef = createTopoSubShapeRef(oc, cylPin, 'EDGE', circleEdgeIdx, 'pad-pin', 'Pin:CircleEdge', scope);
      const extractedCircleAxis = extractAxisFromSubShapeRef(oc, cylPin, circleEdgeRef, scope);
      expect(extractedCircleAxis).not.toBeNull();
      expect(extractedCircleAxis!.origin.x).toBeCloseTo(15, 3);
      expect(extractedCircleAxis!.origin.y).toBeCloseTo(25, 3);
      expect(Math.abs(extractedCircleAxis!.direction.z)).toBeCloseTo(1, 3);

      // 驗證直線邊 LINE EDGE 軸心萃取
      const boxFaces = makeWireFaces(oc, makeRectEntities('axline', 0, 0, 30, 10), SKETCH_PLANE_FRONT, scope);
      const boxSolid = scope.track(
        makePrism(oc, { profileShape: boxFaces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope)
      );
      const boxIdx = buildSubShapeIndex(oc, boxSolid, scope);
      let lineEdgeIdx = -1;
      for (let e = 0; e < boxIdx.edgeCount; e++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, boxIdx, 'EDGE', e), 'EDGE', scope);
        if (fp.curveType === 'LINE' && Math.abs(fp.areaOrLength - 30) < 1e-2) {
          lineEdgeIdx = e;
          break;
        }
      }
      expect(lineEdgeIdx).toBeGreaterThanOrEqual(0);
      const lineEdgeRef = createTopoSubShapeRef(oc, boxSolid, 'EDGE', lineEdgeIdx, 'pad-box', 'Box:Edge', scope);
      const extractedLineAxis = extractAxisFromSubShapeRef(oc, boxSolid, lineEdgeRef, scope);
      expect(extractedLineAxis).not.toBeNull();
      expect(Math.abs(extractedLineAxis!.direction.x)).toBeCloseTo(1, 3);

      // 建立長方塊 Pad1 + 圓柱軸 Pin (獨立實體) + 偏心孔 Pocket1 + 繞圓柱面軸心之環狀陣列 + 依賴線段之線性陣列
      const doc: DocumentTree = {
        id: 'doc-dag-dep',
        name: 'DAG Dependency & Custom Axis',
        activeBodyId: 'body-1',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [
              {
                id: 'sk-block',
                name: '方塊草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeRectEntities('blk', 0, 0, 80, 80),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-block',
                name: '方塊',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-block',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-pin',
                name: '圓柱軸草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeCircleEntities('pin', 40, 40, 5),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-pin',
                name: '中心圓柱',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-pin',
                depth: 20,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-hole-c',
                name: '孔草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeCircleEntities('hc', 60, 40, 3),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pocket-c',
                name: '孔特徵',
                type: 'POCKET',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-hole-c',
                depth: 10,
                isThroughAll: true,
                isReversed: false,
              } as PocketFeature,
              {
                id: 'sk-guide',
                name: '導引線草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: {
                  'guide-line-1': {
                    id: 'guide-line-1',
                    type: 'LINE',
                    start: { x: 0, y: 0 },
                    end: { x: 0, y: 50 },
                    isConstruction: true,
                  },
                },
                constraints: {},
              } as SketchFeature,
              {
                id: 'pat-circ-cyl',
                name: '圓柱軸環狀陣列',
                type: 'CIRCULAR_PATTERN',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['pocket-c'],
                axisRef: 'pad-pin:Face:0',
                axisSubShapeRef: {
                  persistentId: 'pad-pin:Face:0',
                  sourceFeatureId: 'pad-pin',
                  subType: 'FACE',
                  localIndex: 0,
                  fingerprint: {
                    surfaceType: 'CYLINDER',
                    areaOrLength: 0,
                    centroid: { x: 40, y: 40, z: 10 },
                    adjacentSubShapeHashes: [],
                  },
                },
                count: 4,
                totalAngle: 360,
                isEqualSpacing: true,
              } as CircularPatternFeature,
              {
                id: 'pat-lin-dirref',
                name: '自訂邊線方向線性陣列',
                type: 'LINEAR_PATTERN',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['pad-pin'],
                direction: { x: 1, y: 0, z: 0 },
                directionRef: 'guide-line-1',
                count: 2,
                spacing: 20,
                mergeSolids: false,
              } as LinearPatternFeature,
            ],
          },
        ],
      };

      // 先對 pad-pin 找真實圓柱面索引供 axisSubShapeRef 指向
      dag.recomputeDocument(doc, oc);
      const pinSolid = registry.get('pad-pin')!;
      const pinIdx = buildSubShapeIndex(oc, pinSolid, scope);
      let pinCylFaceIdx = -1;
      for (let f = 0; f < pinIdx.faceCount; f++) {
        const fp = computeSubShapeFingerprint(oc, getSubShape(oc, pinIdx, 'FACE', f), 'FACE', scope);
        if (fp.surfaceType === 'CYLINDER' && Math.hypot(fp.centroid.x - 40, fp.centroid.y - 40) < 1) {
          pinCylFaceIdx = f;
          break;
        }
      }
      expect(pinCylFaceIdx).toBeGreaterThanOrEqual(0);
      const circFeat = doc.bodies[0].features.find((f) => f.id === 'pat-circ-cyl') as CircularPatternFeature;
      circFeat.axisSubShapeRef = createTopoSubShapeRef(oc, pinSolid, 'FACE', pinCylFaceIdx, 'pad-pin', 'Pin:Cyl', scope);

      // 驗證 buildDependencyGraph 包含 sourceFeatureIds 與 directionRef / axisSubShapeRef
      const { upstreamMap, downstreamMap } = dag.buildDependencyGraph(doc.bodies[0].features);
      expect(upstreamMap.get('pat-circ-cyl')).toContain('pocket-c');
      expect(upstreamMap.get('pat-circ-cyl')).toContain('pad-pin');
      expect(upstreamMap.get('pat-lin-dirref')).toContain('pad-pin');
      expect(upstreamMap.get('pat-lin-dirref')).toContain('sk-guide');
      expect(downstreamMap.get('pocket-c')).toContain('pat-circ-cyl');
      expect(downstreamMap.get('sk-guide')).toContain('pat-lin-dirref');

      dag.recomputeDocument(doc, oc);
      const circShape = registry.get('pat-circ-cyl')!;
      // 80x80x10 (64000) + 突出部分 π*25*10 (250π) - 4 個半徑 3 貫穿孔 (4*90π = 360π)
      expect(computeVolume(oc, circShape, scope)).toBeCloseTo(64000 + Math.PI * 25 * 10 - 4 * Math.PI * 9 * 10, 0);

      // 修改 sk-guide 方向 (從 Y 軸改為 X 軸)，驗證 pat-lin-dirref 自動被標記 dirty 並重算，同時 sk-block 命中快取
      const skGuide = doc.bodies[0].features.find((f) => f.id === 'sk-guide') as SketchFeature;
      skGuide.entities['guide-line-1'] = {
        id: 'guide-line-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 50, y: 0 },
        isConstruction: true,
      };
      dag.recomputeDocument(doc, oc);
      expect(dag.wasRecomputed('sk-guide')).toBe(true);
      expect(dag.wasRecomputed('pat-lin-dirref')).toBe(true);
      expect(dag.wasRecomputed('sk-block')).toBe(false);
    } finally {
      dag.clearFeatureTools();
      registry.clear();
      scope.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 4. P1-04: mergeSolids === false 獨立多本體 (TopoDS_Compound) 與即時預覽
  // ---------------------------------------------------------------------------
  it('4. P1-04: mergeSolids=false 產生獨立多本體 Compound 並通過 CADWorker 即時預覽', async () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const doc: DocumentTree = {
        id: 'doc-multibody',
        name: 'Multi-Body Compound Doc',
        activeBodyId: 'body-1',
        unit: 'MMGS',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: '主實體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [
              {
                id: 'sk-mb-1',
                name: '方塊1草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeRectEntities('mb1', 0, 0, 10, 10),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-mb-1',
                name: '方塊1',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-mb-1',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
              } as PadFeature,
              {
                id: 'sk-mb-2',
                name: '方塊2草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeRectEntities('mb2', 5, 0, 15, 10),
                constraints: {},
              } as SketchFeature,
              {
                id: 'pad-mb-2',
                name: '方塊2_不合併',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-mb-2',
                depth: 10,
                isSymmetric: false,
                isReversed: false,
                mergeSolids: false,
              } as PadFeature,
              {
                id: 'sk-mb-rev',
                name: '旋轉草圖',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: SKETCH_PLANE_FRONT,
                entities: makeRectEntities('mbrev', 30, 0, 35, 10),
                constraints: {},
              } as SketchFeature,
              {
                id: 'rev-mb-3',
                name: '旋轉_不合併',
                type: 'REVOLVE',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-mb-rev',
                axisRef: 'axis-y',
                angle: 180,
                isReversed: false,
                mergeSolids: false,
              } as RevolveFeature,
              {
                id: 'pat-mb-4',
                name: '線性陣列_不合併',
                type: 'LINEAR_PATTERN',
                isVisible: true,
                isSuppressed: false,
                sourceFeatureIds: ['pad-mb-1'],
                direction: { x: 1, y: 0, z: 0 },
                count: 3,
                spacing: 100,
                mergeSolids: false,
              } as LinearPatternFeature,
            ],
          },
        ],
      };

      dag.recomputeDocument(doc, oc);

      // pad-mb-2 不合併 (雖幾何重疊於 x∈[5,10]，仍保持 2 個獨立實體，總體積為 1000+1000=2000)
      const pad2Shape = registry.get('pad-mb-2')!;
      expect(countSolids(oc, pad2Shape, scope)).toBe(2);
      expect(computeVolume(oc, pad2Shape, scope)).toBeCloseTo(2000, 1);

      // rev-mb-3 不合併 -> 3 個獨立實體
      const rev3Shape = registry.get('rev-mb-3')!;
      expect(countSolids(oc, rev3Shape, scope)).toBe(3);

      // pat-mb-4 將 pad-mb-1 複製出額外 2 個實例且不合併 -> 3 + 2 = 5 個獨立實體
      const pat4Shape = registry.get('pat-mb-4')!;
      expect(countSolids(oc, pat4Shape, scope)).toBe(5);

      // 直接驗證 makeMirrored 在 mergeSolids=false 下產生 2 個獨立實體
      const pad1Shape = registry.get('pad-mb-1')!;
      const mirroredCompound = scope.track(
        makeMirrored(
          oc,
          {
            type: 'MIRRORED',
            baseShape: pad1Shape,
            mirrorPlaneOrigin: { x: 0, y: 0, z: 0 },
            mirrorPlaneNormal: { x: 1, y: 0, z: 0 },
            mergeSolids: false,
          },
          scope
        )
      );
      expect(countSolids(oc, mirroredCompound, scope)).toBe(2);
      expect(computeVolume(oc, mirroredCompound, scope)).toBeCloseTo(2000, 1);

      // CADWorker 即時預覽檢驗 (含 sourceFeatureIds, direction2, skippedInstances, mergeSolids: false)
      await cadWorkerAPI.recomputeDocument(doc);
      const previewPayload = await cadWorkerAPI.generateFeaturePreview(doc, {
        id: 'temp-preview-2d',
        name: '預覽',
        type: 'LINEAR_PATTERN',
        isVisible: true,
        isSuppressed: false,
        sourceFeatureIds: ['pad-mb-1'],
        direction: { x: 1, y: 0, z: 0 },
        count: 2,
        spacing: 25,
        direction2: { x: 0, y: 1, z: 0 },
        count2: 2,
        spacing2: 25,
        skippedInstances: ['1,1'],
        mergeSolids: false,
      } as LinearPatternFeature);

      expect(previewPayload).not.toBeNull();
      expect(previewPayload!.facePositions.length).toBeGreaterThan(0);
    } finally {
      dag.clearFeatureTools();
      registry.clear();
      scope.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 5. 記憶體零洩漏閘門：featureToolRegistry 覆寫與 disposeAll
  // ---------------------------------------------------------------------------
  it('5. 記憶體零洩漏閘門：連續 50 次重算覆寫 featureToolRegistry 與 clearFeatureTools 後 WASM 堆積零增長', async () => {
    const dag = new DAGEngine(shapeRegistry);

    const doc: DocumentTree = {
      id: 'doc-leak-check',
      name: 'FeatureToolRegistry Leak Check',
      activeBodyId: 'body-1',
      unit: 'MMGS',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主實體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [
            {
              id: 'sk-leak-base',
              name: '草圖1',
              type: 'SKETCH',
              isVisible: false,
              isSuppressed: false,
              supportPlaneId: 'plane-front',
              plane: SKETCH_PLANE_FRONT,
              entities: makeRectEntities('lb', 0, 0, 80, 40),
              constraints: {},
            } as SketchFeature,
            {
              id: 'pad-leak-base',
              name: '伸長1',
              type: 'PAD',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-leak-base',
              depth: 10,
              isSymmetric: false,
              isReversed: false,
            } as PadFeature,
            {
              id: 'sk-leak-hole',
              name: '草圖2',
              type: 'SKETCH',
              isVisible: false,
              isSuppressed: false,
              supportPlaneId: 'plane-front',
              plane: SKETCH_PLANE_FRONT,
              entities: makeCircleEntities('lh', 15, 20, 4),
              constraints: {},
            } as SketchFeature,
            {
              id: 'pocket-leak-hole',
              name: '除料1',
              type: 'POCKET',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-leak-hole',
              depth: 10,
              isThroughAll: false,
              isReversed: false,
            } as PocketFeature,
            {
              id: 'pat-leak',
              name: '陣列1',
              type: 'LINEAR_PATTERN',
              isVisible: true,
              isSuppressed: false,
              sourceFeatureIds: ['pocket-leak-hole'],
              direction: { x: 1, y: 0, z: 0 },
              count: 3,
              spacing: 20,
            } as LinearPatternFeature,
          ],
        },
      ],
    };

    // 暖身數次穩定 WASM 線性堆積
    for (let w = 0; w < 5; w++) {
      (doc.bodies[0].features[1] as PadFeature).depth = 10 + w;
      dag.recomputeDocument(doc, oc);
    }

    const ocHeap = oc as unknown as { HEAPU8: Uint8Array };
    const heapAfterWarmup = ocHeap.HEAPU8.length;

    // 連續 50 次修改參數覆寫 shapeRegistry 與 featureToolRegistry
    for (let i = 0; i < 50; i++) {
      (doc.bodies[0].features[1] as PadFeature).depth = 15 + (i % 5);
      (doc.bodies[0].features[3] as PocketFeature).depth = 10 + (i % 4);
      dag.recomputeDocument(doc, oc);
    }

    const heapAfter50 = ocHeap.HEAPU8.length;
    expect(heapAfter50 - heapAfterWarmup).toBe(0);
    expect(dag.featureToolRegistry.size).toBe(2);

    // 驗證移除特徵時 Orphan Sweeper 自動清理 featureToolRegistry
    doc.bodies[0].features = doc.bodies[0].features.slice(0, 2);
    dag.recomputeDocument(doc, oc);
    expect(dag.featureToolRegistry.size).toBe(1);
    expect(dag.getFeatureTool('pocket-leak-hole')).toBeUndefined();

    // 驗證 clearFeatureTools 與 cadWorkerAPI.disposeAll 徹底歸零
    dag.clearFeatureTools();
    shapeRegistry.clear();
    expect(dag.featureToolRegistry.size).toBe(0);
    expect(shapeRegistry.size).toBe(0);

    await cadWorkerAPI.recomputeDocument(doc);
    await cadWorkerAPI.disposeAll();
    expect(shapeRegistry.size).toBe(0);
  }, 60000);
});
