/**
 * Task 3.44 驗收測試：參考基準幾何擴充 (DatumLine, DatumPoint, CoordinateSystem) 真實 OCCT WASM 驗證
 * File: FreeWebCad/src/workers/__tests__/datumGeometry.occt.test.ts
 *
 * 驗收項目：
 * 1. 兩相交基準面 (TWO_PLANES) 產出精準交線；平行平面顯式拋出錯誤。
 * 2. 三正交偏移基準面 (THREE_PLANES) 產出精準交點；共面/奇異平面顯式拋出錯誤。
 * 3. 圓柱側面自動提取中心軸線 (CYLINDER_AXIS)、面質心 (CENTER_OF_MASS) 與邊線參數比例點 (ON_CURVE_RATIO)。
 * 4. 獨立基準軸 (DatumLine) 與局部座標系 (CoordinateSystem) 驅動 REVOLVE / LINEAR_PATTERN / CIRCULAR_PATTERN 與 DAG 上游連動重算。
 * 5. DatumGeometryRenderer Three.js 雙點劃線、十字星號、RGB 三色座標系渲染、射線拾取與 GPU 資源釋放。
 * 6. OCCTScope 500 次求值零記憶體洩漏驗證 (HEAPU8.length 成長 === 0)。
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  evaluateDatumLine,
  evaluateDatumPoint,
  evaluateCoordinateSystem,
  DatumEvalContext,
} from '../cad/operations/makeDatum';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { DocumentTree } from '../../types/document';
import {
  DatumPlaneFeature,
  DatumLineFeature,
  DatumPointFeature,
  CoordinateSystemFeature,
  SketchFeature,
  RevolveFeature,
  PadFeature,
  LinearPatternFeature,
  CircularPatternFeature,
} from '../../types/features';
import { TopoSubShapeRef } from '../../types/tnp';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DatumGeometryRenderer } from '../../viewport/scene/DatumGeometryRenderer';

function computeSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  const fn = oc.BRepGProp.VolumeProperties_1 as unknown as (
    s: TopoDS_Shape,
    p: unknown,
    a?: boolean,
    b?: boolean,
    c?: boolean
  ) => number;
  try {
    fn(shape, props, false, false, false);
  } catch {
    fn(shape, props, false, false);
  }
  return props.Mass();
}

function makeBaseDoc(extraFeatures: DocumentTree['bodies'][0]['features']): DocumentTree {
  return {
    id: 'doc-datum-test',
    name: 'DatumTestPart',
    unit: 'MMGS',
    activeBodyId: 'body-main',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-main',
        name: 'Body',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features: [...getDefaultDatumPlanes(), ...extraFeatures],
      },
    ],
  };
}

describe('Task 3.44: DatumLine, DatumPoint & CoordinateSystem OCCT Verification', () => {
  it('1. 兩相交偏移基準面 (TWO_PLANES) 產出精準交線；平行平面應顯式拋出錯誤', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const dpFrontOffset: DatumPlaneFeature = {
      id: 'dp-front-10',
      name: '基準面1',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-front',
      offsetDistance: 10,
      placement: { position: { x: 0, y: 0, z: 10 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };

    const dpRightOffset: DatumPlaneFeature = {
      id: 'dp-right-5',
      name: '基準面2',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-right',
      offsetDistance: 5,
      placement: {
        position: { x: 5, y: 0, z: 0 },
        rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
      },
    };

    const datumLine: DatumLineFeature = {
      id: 'dl-intersect',
      name: '基準軸1',
      type: 'DATUM_LINE',
      isVisible: true,
      isSuppressed: false,
      mode: 'TWO_PLANES',
      planeRef1: 'dp-front-10',
      planeRef2: 'dp-right-5',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
    };

    const parallelLine: DatumLineFeature = {
      id: 'dl-parallel-fail',
      name: '基準軸平行錯誤',
      type: 'DATUM_LINE',
      isVisible: true,
      isSuppressed: false,
      mode: 'TWO_PLANES',
      planeRef1: 'plane-front',
      planeRef2: 'dp-front-10',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
    };

    const doc = makeBaseDoc([dpFrontOffset, dpRightOffset, datumLine, parallelLine]);
    engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata();
    expect(meta).not.toBeNull();
    expect(meta?.featureStatuses?.['dl-intersect']).toBe('SUCCESS');

    const evaluatedLine = meta?.evaluatedDatumLines?.['dl-intersect'];
    expect(evaluatedLine).toBeDefined();
    // Front (Z=10) 與 Right (X=5) 交線為 (5, t, 10)，方向平行 Y 軸 (0, ±1, 0)
    expect(evaluatedLine!.origin.x).toBeCloseTo(5, 4);
    expect(evaluatedLine!.origin.z).toBeCloseTo(10, 4);
    expect(Math.abs(evaluatedLine!.direction.x)).toBeLessThan(1e-5);
    expect(Math.abs(evaluatedLine!.direction.y)).toBeCloseTo(1, 5);
    expect(Math.abs(evaluatedLine!.direction.z)).toBeLessThan(1e-5);

    // 平行平面應顯式標記 FAILED
    expect(meta?.featureStatuses?.['dl-parallel-fail']).toBe('FAILED');
    expect(meta?.featureErrors?.['dl-parallel-fail']).toContain('平行');

    registry.clear();
  });

  it('2. 三正交偏移基準面 (THREE_PLANES) 產出精準交點；共面平面顯式失敗', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const dpX: DatumPlaneFeature = {
      id: 'dp-x12',
      name: 'X=12',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-right',
      offsetDistance: 12,
      placement: { position: { x: 12, y: 0, z: 0 }, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } },
    };
    const dpY: DatumPlaneFeature = {
      id: 'dp-y24',
      name: 'Y=24',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-top',
      offsetDistance: 24,
      placement: { position: { x: 0, y: 24, z: 0 }, rotation: { x: -Math.SQRT1_2, y: 0, z: 0, w: Math.SQRT1_2 } },
    };
    const dpZ: DatumPlaneFeature = {
      id: 'dp-zn8',
      name: 'Z=-8',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-front',
      offsetDistance: -8,
      placement: { position: { x: 0, y: 0, z: -8 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };

    const datumPoint: DatumPointFeature = {
      id: 'dpt-3planes',
      name: '基準點1',
      type: 'DATUM_POINT',
      isVisible: true,
      isSuppressed: false,
      mode: 'THREE_PLANES',
      planeRefs: ['dp-x12', 'dp-y24', 'dp-zn8'],
      position: { x: 0, y: 0, z: 0 },
    };

    const badPoint: DatumPointFeature = {
      id: 'dpt-singular',
      name: '奇異交點',
      type: 'DATUM_POINT',
      isVisible: true,
      isSuppressed: false,
      mode: 'THREE_PLANES',
      planeRefs: ['plane-front', 'dp-zn8', 'dp-x12'],
      position: { x: 0, y: 0, z: 0 },
    };

    const doc = makeBaseDoc([dpX, dpY, dpZ, datumPoint, badPoint]);
    engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata();
    expect(meta?.featureStatuses?.['dpt-3planes']).toBe('SUCCESS');
    const pos = meta?.evaluatedDatumPoints?.['dpt-3planes']?.position;
    expect(pos).toBeDefined();
    expect(pos!.x).toBeCloseTo(12, 4);
    expect(pos!.y).toBeCloseTo(24, 4);
    expect(pos!.z).toBeCloseTo(-8, 4);

    expect(meta?.featureStatuses?.['dpt-singular']).toBe('FAILED');
    registry.clear();
  });

  it('3. 圓柱側面自動提取中心軸線 (CYLINDER_AXIS)、面質心 (CENTER_OF_MASS) 與邊線比例點 (ON_CURVE_RATIO)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 建立圓心於 (15, -10, 0)、半徑 8、沿 +Z 伸長 30 的圓柱體
      const faces = makeWireFaces(
        oc,
        [{ id: 'c1', type: 'CIRCLE', center: { x: 15, y: -10 }, radius: 8, isConstruction: false }],
        SKETCH_PLANE_FRONT,
        scope
      );
      expect(faces.length).toBe(1);

      const cylSolid = scope.track(
        makePrism(
          oc,
          { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 30 },
          scope
        )
      );

      const subIndex = buildSubShapeIndex(oc, cylSolid, scope);
      let cylFaceIdx = -1;
      for (let i = 0; i < subIndex.faceCount; i++) {
        const fp = computeSubShapeFingerprint(oc, subIndex.faces[i], 'FACE', scope);
        if (fp.surfaceType === 'CYLINDER') {
          cylFaceIdx = i;
          break;
        }
      }
      expect(cylFaceIdx).toBeGreaterThanOrEqual(0);

      const cylFaceFp = computeSubShapeFingerprint(oc, subIndex.faces[cylFaceIdx], 'FACE', scope);
      const cylFaceRef: TopoSubShapeRef = {
        persistentId: `pad-cyl:Face:${cylFaceIdx}`,
        sourceFeatureId: 'pad-cyl',
        subType: 'FACE',
        localIndex: cylFaceIdx,
        fingerprint: cylFaceFp,
      };

      const edgeFp = computeSubShapeFingerprint(oc, subIndex.edges[0], 'EDGE', scope);
      const edgeRef: TopoSubShapeRef = {
        persistentId: `pad-cyl:Edge:0`,
        sourceFeatureId: 'pad-cyl',
        subType: 'EDGE',
        localIndex: 0,
        fingerprint: edgeFp,
      };

      const ctx: DatumEvalContext = {
        oc,
        allFeatures: [],
        currentSolid: cylSolid,
        evaluatedDatumPlanes: new Map(),
        evaluatedDatumLines: new Map(),
        evaluatedDatumPoints: new Map(),
        evaluatedCoordSystems: new Map(),
        getShape: (id) => (id === 'pad-cyl' ? cylSolid : undefined),
        scope,
      };

      // A. 提取圓柱面中心軸
      const axisPose = evaluateDatumLine(
        {
          id: 'dl-cyl',
          name: '圓柱軸',
          type: 'DATUM_LINE',
          isVisible: true,
          isSuppressed: false,
          mode: 'CYLINDER_AXIS',
          targetRef: cylFaceRef,
          origin: { x: 0, y: 0, z: 0 },
          direction: { x: 0, y: 0, z: 1 },
        },
        ctx
      );
      expect(axisPose.origin.x).toBeCloseTo(15, 4);
      expect(axisPose.origin.y).toBeCloseTo(-10, 4);
      expect(Math.abs(axisPose.direction.z)).toBeCloseTo(1, 5);

      // B. 圓柱面質心 (應落在 (15, -10, 15))
      const comPose = evaluateDatumPoint(
        {
          id: 'dpt-com',
          name: '質心',
          type: 'DATUM_POINT',
          isVisible: true,
          isSuppressed: false,
          mode: 'CENTER_OF_MASS',
          targetRef: cylFaceRef,
          position: { x: 0, y: 0, z: 0 },
        },
        ctx
      );
      expect(comPose.position.x).toBeCloseTo(15, 3);
      expect(comPose.position.y).toBeCloseTo(-10, 3);
      expect(comPose.position.z).toBeCloseTo(15, 3);

      // C. 圓弧/直線邊線比例點 (t=0.25 距離軸心應等於半徑 8)
      const curvePt = evaluateDatumPoint(
        {
          id: 'dpt-curve',
          name: '邊線比例點',
          type: 'DATUM_POINT',
          isVisible: true,
          isSuppressed: false,
          mode: 'ON_CURVE_RATIO',
          targetRef: edgeRef,
          ratio: 0.25,
          position: { x: 0, y: 0, z: 0 },
        },
        ctx
      );
      const radialDist = Math.hypot(curvePt.position.x - 15, curvePt.position.y + 10);
      expect(radialDist).toBeCloseTo(8, 3);
    } finally {
      scope.dispose();
    }
  });

  it('4. 獨立基準軸 (DatumLine) 驅動 REVOLVE 旋轉與局部座標系驅動 LINEAR_PATTERN 與上游重算連動', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // 偏移平面 X = 5 與前平面 Z = 0 相交，產生通過 (5, 0, 0) 平行 Y 軸的基準軸
    const dpX5: DatumPlaneFeature = {
      id: 'dp-x5',
      name: 'X=5',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referencePlaneId: 'plane-right',
      offsetDistance: 5,
      placement: { position: { x: 5, y: 0, z: 0 }, rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 } },
    };

    const dlRevolAxis: DatumLineFeature = {
      id: 'dl-revol',
      name: '旋轉基準軸',
      type: 'DATUM_LINE',
      isVisible: true,
      isSuppressed: false,
      mode: 'TWO_PLANES',
      planeRef1: 'dp-x5',
      planeRef2: 'plane-front',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
    };

    // 草圖矩形 X in [10, 15], Y in [0, 10] -> 相對於基準軸 X=5，內半徑 = 5，外半徑 = 10，高度 = 10
    // 預期旋轉體積 = π * (10² - 5²) * 10 = 750π ≈ 2356.1945 mm³
    const skRevol: SketchFeature = {
      id: 'sk-revol',
      name: '草圖1',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        l1: { id: 'l1', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 15, y: 0 }, isConstruction: false },
        l2: { id: 'l2', type: 'LINE', start: { x: 15, y: 0 }, end: { x: 15, y: 10 }, isConstruction: false },
        l3: { id: 'l3', type: 'LINE', start: { x: 15, y: 10 }, end: { x: 10, y: 10 }, isConstruction: false },
        l4: { id: 'l4', type: 'LINE', start: { x: 10, y: 10 }, end: { x: 10, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    const revolFeat: RevolveFeature = {
      id: 'revol-1',
      name: '旋轉1',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-revol',
      axisRef: 'dl-revol',
      angle: 360,
      isReversed: false,
    };

    const doc = makeBaseDoc([dpX5, dlRevolAxis, skRevol, revolFeat]);
    engine.recomputeDocument(doc, oc);

    const revShape = registry.get('revol-1');
    expect(revShape).toBeDefined();
    expect(revShape!.IsNull()).toBe(false);

    const scope1 = new OCCTScope();
    try {
      const vol1 = computeSolidVolume(oc, revShape!, scope1);
      const expected1 = Math.PI * (10 * 10 - 5 * 5) * 10;
      expect(Math.abs(vol1 - expected1) / expected1).toBeLessThan(1e-3);
    } finally {
      scope1.dispose();
    }

    // 修改上游基準面 dpX5 偏移為 0 -> 內半徑變為 10，外半徑變為 15 -> 體積 = π*(15² - 10²)*10 = 1250π
    dpX5.offsetDistance = 0;
    engine.recomputeDocument(doc, oc);
    const revShapeUpdated = registry.get('revol-1');
    const scope2 = new OCCTScope();
    try {
      const vol2 = computeSolidVolume(oc, revShapeUpdated!, scope2);
      const expected2 = Math.PI * (15 * 15 - 10 * 10) * 10;
      expect(Math.abs(vol2 - expected2) / expected2).toBeLessThan(1e-3);
    } finally {
      scope2.dispose();
    }

    // 測試局部座標系驅動 LINEAR_PATTERN 與 CIRCULAR_PATTERN
    const cs1: CoordinateSystemFeature = {
      id: 'cs-1',
      name: '座標系1',
      type: 'COORDINATE_SYSTEM',
      isVisible: true,
      isSuppressed: false,
      mode: 'OFFSET_EULER',
      offsetX: 50,
      offsetY: 0,
      offsetZ: 0,
      rotX: 0,
      rotY: 0,
      rotZ: 45,
      placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };

    const skBox: SketchFeature = {
      id: 'sk-box',
      name: '草圖方塊',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        b1: { id: 'b1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isConstruction: false },
        b2: { id: 'b2', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 }, isConstruction: false },
        b3: { id: 'b3', type: 'LINE', start: { x: 10, y: 10 }, end: { x: 0, y: 10 }, isConstruction: false },
        b4: { id: 'b4', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };
    const padBox: PadFeature = {
      id: 'pad-box',
      name: '伸長1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-box',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };
    const linPat: LinearPatternFeature = {
      id: 'lp-cs',
      name: '線性陣列1',
      type: 'LINEAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['pad-box'],
      direction: { x: 1, y: 0, z: 0 },
      directionRef: 'cs-1:X',
      count: 2,
      spacing: 25,
      mergeSolids: false,
    };
    const circPat: CircularPatternFeature = {
      id: 'cp-cs',
      name: '環狀陣列1',
      type: 'CIRCULAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['pad-box'],
      axisRef: 'cs-1:Z',
      count: 2,
      totalAngle: 180,
      isEqualSpacing: true,
      mergeSolids: false,
    };

    const docPat = makeBaseDoc([cs1, skBox, padBox, linPat, circPat]);
    engine.recomputeDocument(docPat, oc);
    const patMeta = engine.getLastRecomputeMetadata();
    expect(patMeta?.featureStatuses?.['cs-1']).toBe('SUCCESS');
    expect(patMeta?.featureStatuses?.['lp-cs']).toBe('SUCCESS');
    expect(patMeta?.featureStatuses?.['cp-cs']).toBe('SUCCESS');

    const csPose = patMeta?.evaluatedCoordSystems?.['cs-1'];
    expect(csPose?.xDir.x).toBeCloseTo(Math.SQRT1_2, 4);
    expect(csPose?.xDir.y).toBeCloseTo(Math.SQRT1_2, 4);

    registry.clear();
  });

  it('5. DatumGeometryRenderer Three.js 渲染、射線拾取與 GPU 資源釋放驗證', () => {
    const scene = new THREE.Scene();
    const renderer = new DatumGeometryRenderer(scene);

    const dl: DatumLineFeature = {
      id: 'dl-render',
      name: '基準軸1',
      type: 'DATUM_LINE',
      isVisible: true,
      isSuppressed: false,
      mode: 'TWO_POINTS',
      origin: { x: 0, y: 0, z: 0 },
      direction: { x: 0, y: 1, z: 0 },
      displayLength: 100,
    };
    const dpt: DatumPointFeature = {
      id: 'dpt-render',
      name: '基準點1',
      type: 'DATUM_POINT',
      isVisible: true,
      isSuppressed: false,
      mode: 'COORDINATES',
      position: { x: 20, y: 10, z: 0 },
    };
    const cs: CoordinateSystemFeature = {
      id: 'cs-render',
      name: '座標系1',
      type: 'COORDINATE_SYSTEM',
      isVisible: true,
      isSuppressed: false,
      mode: 'OFFSET_EULER',
      placement: { position: { x: -20, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      xDir: { x: 1, y: 0, z: 0 },
      yDir: { x: 0, y: 1, z: 0 },
      zDir: { x: 0, y: 0, z: 1 },
    };

    renderer.updateGeometries({
      lines: [dl],
      points: [dpt],
      coordSystems: [cs],
      visibleAxes: true,
      visiblePoints: true,
      visibleCoordSystems: true,
    });

    // 驗證射線擊中基準點 (20, 10, 0)
    const raycaster = new THREE.Raycaster(
      new THREE.Vector3(20, 10, 50),
      new THREE.Vector3(0, 0, -1)
    );
    const ptHit = renderer.raycast(raycaster, 3, 4);
    expect(ptHit).not.toBeNull();
    expect(ptHit?.featureId).toBe('dpt-render');
    expect(ptHit?.datumType).toBe('DATUM_POINT');

    // 驗證射線擊中基準軸 (0, 25, 0)
    raycaster.set(new THREE.Vector3(0, 25, 50), new THREE.Vector3(0, 0, -1));
    const lineHit = renderer.raycast(raycaster, 3, 4);
    expect(lineHit).not.toBeNull();
    expect(lineHit?.featureId).toBe('dl-render');
    expect(lineHit?.datumType).toBe('DATUM_LINE');

    // 驗證選取高亮切換為天藍色 #38bdf8
    renderer.setSelectedIds(['dl-render']);
    const lineMesh = renderer
      .getRootGroup()
      .getObjectByName('DatumGeometryRenderer_Axes')?.children[0]?.children[0] as THREE.Line;
    expect(lineMesh).toBeDefined();
    expect((lineMesh.material as THREE.LineDashedMaterial).color.getHex()).toBe(0x38bdf8);

    // 釋放 GPU 資源應從場景移除 rootGroup
    renderer.dispose();
    expect(scene.children.includes(renderer.getRootGroup())).toBe(false);
  });

  it('6. OCCTScope 500 次基準幾何求值零記憶體洩漏驗證', async () => {
    const oc = await loadFreshOCCT();
    const setupScope = new OCCTScope();

    try {
      const faces = makeWireFaces(
        oc,
        [{ id: 'c1', type: 'CIRCLE', center: { x: 10, y: 5 }, radius: 6, isConstruction: false }],
        SKETCH_PLANE_FRONT,
        setupScope
      );
      const cylSolid = setupScope.track(
        makePrism(oc, { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 }, setupScope)
      );
      const subIndex = buildSubShapeIndex(oc, cylSolid, setupScope);
      let cylFaceIdx = 0;
      for (let i = 0; i < subIndex.faceCount; i++) {
        const fp = computeSubShapeFingerprint(oc, subIndex.faces[i], 'FACE', setupScope);
        if (fp.surfaceType === 'CYLINDER') {
          cylFaceIdx = i;
          break;
        }
      }
      const cylFaceRef: TopoSubShapeRef = {
        persistentId: `pad:Face:${cylFaceIdx}`,
        sourceFeatureId: 'pad',
        subType: 'FACE',
        localIndex: cylFaceIdx,
        fingerprint: computeSubShapeFingerprint(oc, subIndex.faces[cylFaceIdx], 'FACE', setupScope),
      };
      const edgeRef: TopoSubShapeRef = {
        persistentId: 'pad:Edge:0',
        sourceFeatureId: 'pad',
        subType: 'EDGE',
        localIndex: 0,
        fingerprint: computeSubShapeFingerprint(oc, subIndex.edges[0], 'EDGE', setupScope),
      };

      const snapshots: Record<number, number> = {};
      const milestones = [100, 300, 500];

      for (let iter = 1; iter <= 500; iter++) {
        const iterScope = new OCCTScope();
        try {
          const ctx: DatumEvalContext = {
            oc,
            allFeatures: [],
            currentSolid: cylSolid,
            evaluatedDatumPlanes: new Map(),
            evaluatedDatumLines: new Map(),
            evaluatedDatumPoints: new Map(),
            evaluatedCoordSystems: new Map(),
            getShape: () => cylSolid,
            scope: iterScope,
          };

          const lineRes = evaluateDatumLine(
            {
              id: 'dl',
              name: 'dl',
              type: 'DATUM_LINE',
              isVisible: true,
              isSuppressed: false,
              mode: 'CYLINDER_AXIS',
              targetRef: cylFaceRef,
              origin: { x: 0, y: 0, z: 0 },
              direction: { x: 0, y: 0, z: 1 },
            },
            ctx
          );
          expect(lineRes.origin.x).toBeCloseTo(10, 3);

          const ptRes = evaluateDatumPoint(
            {
              id: 'dpt',
              name: 'dpt',
              type: 'DATUM_POINT',
              isVisible: true,
              isSuppressed: false,
              mode: 'ON_CURVE_RATIO',
              targetRef: edgeRef,
              ratio: 0.5,
              position: { x: 0, y: 0, z: 0 },
            },
            ctx
          );
          expect(Number.isFinite(ptRes.position.x)).toBe(true);

          const csRes = evaluateCoordinateSystem(
            {
              id: 'cs',
              name: 'cs',
              type: 'COORDINATE_SYSTEM',
              isVisible: true,
              isSuppressed: false,
              mode: 'ORIGIN_AXES',
              originRef: cylFaceRef,
              xAxisRef: edgeRef,
              zAxisRef: cylFaceRef,
              placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            },
            ctx
          );
          expect(Math.hypot(csRes.zDir.x, csRes.zDir.y, csRes.zDir.z)).toBeCloseTo(1, 5);
        } finally {
          iterScope.dispose();
        }

        if (milestones.includes(iter)) {
          snapshots[iter] = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        }
      }

      const heapGrowth = snapshots[500] - snapshots[100];
      console.log(`[Task 3.44 Leak Check] Iter 100 -> 500 HEAPU8 growth: ${heapGrowth} bytes`);
      expect(heapGrowth).toBe(0);
    } finally {
      setupScope.dispose();
    }
  });
});
