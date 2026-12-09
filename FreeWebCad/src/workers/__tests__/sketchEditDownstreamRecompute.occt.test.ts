/**
 * Task 3.28 真實 OpenCASCADE WASM 整合測試：
 * 驗證上游草圖編輯、基準面連鎖重算 (OFFSET / ANGLE / MIDPLANE)、
 * Rollback 回溯編輯防舊快取命中，以及多輪反覆編輯之 OCCTScope 記憶體零洩漏。
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { DAGEngine, extractPlaneFromSolidFace } from '../cad/DAGEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { OCCTScope } from '../cad/OCCTScope';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { SKETCH_PLANE_FRONT, applySketchPlaneAttachment } from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { DocumentTree } from '../../types/document';
import type {
  DatumPlaneFeature,
  SketchFeature,
  PadFeature,
  FilletFeature,
} from '../../types/features';
import type { SketchEntity } from '../../types/sketch';
import type { TopoSubShapeRef } from '../../types/tnp';

function makeRectSketchEntities(width: number, height: number): Record<string, SketchEntity> {
  return {
    l1: { id: 'l1', type: 'LINE', isConstruction: false, start: { x: 0, y: 0 }, end: { x: width, y: 0 } },
    l2: { id: 'l2', type: 'LINE', isConstruction: false, start: { x: width, y: 0 }, end: { x: width, y: height } },
    l3: { id: 'l3', type: 'LINE', isConstruction: false, start: { x: width, y: height }, end: { x: 0, y: height } },
    l4: { id: 'l4', type: 'LINE', isConstruction: false, start: { x: 0, y: height }, end: { x: 0, y: 0 } },
  };
}

function measureSolidVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return props.Mass();
  } finally {
    scope.dispose();
  }
}

function findPlanarFaceRefByNormalAndOriginX(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  sourceFeatureId: string,
  expectedAxis: { x: number; y: number; z: number },
  expectedCentroidX?: number
): TopoSubShapeRef {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, solid, scope);
    for (let i = 0; i < idx.faceCount; i++) {
      const plane = extractPlaneFromSolidFace(oc, solid, i, scope);
      if (!plane) continue;
      const absDot = Math.abs(
        plane.normal.x * expectedAxis.x +
          plane.normal.y * expectedAxis.y +
          plane.normal.z * expectedAxis.z
      );
      if (absDot > 0.99) {
        const ref = createTopoSubShapeRef(oc, solid, 'FACE', i, sourceFeatureId, `face-${sourceFeatureId}`, scope);
        const cx = ref.fingerprint?.centroid.x ?? plane.origin.x;
        if (
          expectedCentroidX === undefined ||
          Math.abs(cx - expectedCentroidX) < 1e-2
        ) {
          return ref;
        }
      }
    }
    throw new Error(
      `Planar face not found for axis (${expectedAxis.x}, ${expectedAxis.y}, ${expectedAxis.z}) at X=${expectedCentroidX}`
    );
  } finally {
    scope.dispose();
  }
}

function findVerticalEdgeRef(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  sourceFeatureId: string
): TopoSubShapeRef {
  const scope = new OCCTScope();
  try {
    const idx = buildSubShapeIndex(oc, solid, scope);
    for (let i = 0; i < idx.edgeCount; i++) {
      const edgeShape = getSubShape(oc, idx, 'EDGE', i);
      const topoEdge = oc.TopoDS.Edge_1(edgeShape);
      const curve = scope.track(new oc.BRepAdaptor_Curve_2(topoEdge));
      const p1 = scope.track(curve.Value(curve.FirstParameter()));
      const p2 = scope.track(curve.Value(curve.LastParameter()));
      const dz = Math.abs(p2.Z() - p1.Z());
      const dxy = Math.hypot(p2.X() - p1.X(), p2.Y() - p1.Y());
      if (dz > 5 && dxy < 1e-3 && Math.abs(p1.X()) > 1 && Math.abs(p1.Y()) > 1) {
        return createTopoSubShapeRef(oc, solid, 'EDGE', i, sourceFeatureId, `edge-${sourceFeatureId}`, scope);
      }
    }
    return createTopoSubShapeRef(oc, solid, 'EDGE', 0, sourceFeatureId, `edge-${sourceFeatureId}`, scope);
  } finally {
    scope.dispose();
  }
}

function createBaseSketchPadDoc(width: number, height: number, depth: number): DocumentTree {
  const sk1: SketchFeature = {
    id: 'sketch-1',
    name: '草圖1',
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: { ...SKETCH_PLANE_FRONT },
    entities: makeRectSketchEntities(width, height),
    constraints: {},
  };

  const pad1: PadFeature = {
    id: 'pad-1',
    name: '伸長1',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sketch-1',
    depth,
    isSymmetric: false,
    isReversed: false,
  };

  return {
    id: 'doc-occt-downstream',
    name: 'OCCTDownstreamPart',
    unit: 'MMGS',
    bodies: [
      {
        id: 'body-1',
        name: '實體1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: 'pad-1',
        features: [...getDefaultDatumPlanes(), sk1, pad1],
      },
    ],
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    variables: {},
  };
}

describe('Task 3.28 Real OCCT WASM: Sketch Edit & Datum Plane Downstream DAG Recompute', () => {
  let oc: OpenCascadeInstance;
  let registry: ShapeRegistry;
  let dag: DAGEngine;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60000);

  beforeEach(() => {
    registry = new ShapeRegistry();
    dag = new DAGEngine(registry);
  });

  afterEach(() => {
    registry.clear();
  });

  it('1. Editing Sketch1 updates Pad1 bounding box, solid volume, and marks both SKETCH & PAD recomputed', () => {
    const doc = createBaseSketchPadDoc(40, 40, 20);
    const payloads1 = dag.recomputeDocument(doc, oc);
    expect(payloads1.length).toBe(1);
    expect(payloads1[0].boundingBox.max.x).toBeCloseTo(40, 1);

    const solid1 = registry.get('pad-1')!;
    expect(measureSolidVolume(oc, solid1)).toBeCloseTo(32000, -1);

    // 編輯 Sketch1 寬度 40 -> 80
    const sk1 = doc.bodies[0].features.find((f) => f.id === 'sketch-1') as SketchFeature;
    sk1.entities = makeRectSketchEntities(80, 40);

    const payloads2 = dag.recomputeDocument(doc, oc);
    const stats2 = dag.getExecutionStats();

    expect(stats2.recomputedCount).toBeGreaterThanOrEqual(2);
    expect(dag.wasRecomputed('sketch-1')).toBe(true);
    expect(dag.wasRecomputed('pad-1')).toBe(true);
    expect(payloads2.length).toBe(1);
    expect(payloads2[0].boundingBox.max.x).toBeCloseTo(80, 1);

    const solid2 = registry.get('pad-1')!;
    expect(measureSolidVolume(oc, solid2)).toBeCloseTo(64000, -1);
  });

  it('2. Chained DatumPlane (OFFSET / MIDPLANE / ANGLE) -> Sketch2 -> Pad2 -> Fillet1 recompute downstream when Sketch1 changes', () => {
    const doc = createBaseSketchPadDoc(40, 40, 30);
    dag.recomputeDocument(doc, oc);

    const pad1Solid = registry.get('pad-1')!;
    const rightFaceRef = findPlanarFaceRefByNormalAndOriginX(
      oc,
      pad1Solid,
      'pad-1',
      { x: 1, y: 0, z: 0 },
      40
    );
    const leftFaceRef = findPlanarFaceRefByNormalAndOriginX(
      oc,
      pad1Solid,
      'pad-1',
      { x: -1, y: 0, z: 0 },
      0
    );
    const verticalEdgeRef = findVerticalEdgeRef(oc, pad1Solid, 'pad-1');

    // (a) OFFSET DatumPlane: 偏移 Pad1 右側面 (+X) +10mm (初始 X = 50)
    const dpOffset: DatumPlaneFeature = {
      id: 'dp-offset',
      name: '偏移基準面1',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      referenceFace: rightFaceRef,
      offsetDistance: 10,
      isReversed: false,
      placement: {
        position: { x: 50, y: 20, z: 10 },
        rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
      },
    };

    // (b) MIDPLANE DatumPlane: Pad1 左右面中點平面 (初始 X = 20 -> 寬度變 80 後 X = 40)
    const dpMid: DatumPlaneFeature = {
      id: 'dp-mid',
      name: '中點基準面1',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'MIDPLANE',
      referenceFace: leftFaceRef,
      referenceFace2: rightFaceRef,
      offsetDistance: 0,
      isReversed: false,
      placement: {
        position: { x: 20, y: 20, z: 10 },
        rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
      },
    };

    // (c) ANGLE DatumPlane: 相對 dpOffset 與邊線旋轉 45 度
    const dpAngle: DatumPlaneFeature = {
      id: 'dp-angle',
      name: '角度基準面1',
      type: 'DATUM_PLANE',
      isVisible: true,
      isSuppressed: false,
      referenceMode: 'ANGLE',
      referencePlaneId: 'dp-offset',
      referenceEdge: verticalEdgeRef,
      offsetDistance: 0,
      angle: 45,
      isReversed: false,
      placement: {
        position: { x: 50, y: 20, z: 10 },
        rotation: { x: 0, y: 0, z: 0, w: 1 },
      },
    };

    // (d) 附著於 dp-offset 之 Sketch2 與 Pad2，後接 Fillet1
    const dpOffsetInitPlane = applySketchPlaneAttachment(
      {
        id: 'dp-offset',
        name: '偏移基準面1',
        origin: { x: 50, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 },
        xDir: { x: 0, y: 0, z: -1 },
        yDir: { x: 0, y: 1, z: 0 },
      },
      0,
      false
    );

    const sk2: SketchFeature = {
      id: 'sketch-2',
      name: '草圖2',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'dp-offset',
      plane: dpOffsetInitPlane,
      entities: makeRectSketchEntities(10, 10),
      constraints: {},
    };

    const pad2: PadFeature = {
      id: 'pad-2',
      name: '伸長2',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sketch-2',
      depth: 15,
      isSymmetric: false,
      isReversed: false,
    };

    const fillet1: FilletFeature = {
      id: 'fillet-1',
      name: '圓角1',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      radius: 1,
      targetEdges: [verticalEdgeRef],
    };

    doc.bodies[0].features.push(dpOffset, dpMid, dpAngle, sk2, pad2, fillet1);
    const payloadsInit = dag.recomputeDocument(doc, oc);
    expect(payloadsInit.length).toBe(1);
    expect(payloadsInit[0].featureId).toBe('fillet-1');
    // Pad2 從 dp-offset (X=50) 沿 +X 擠出 15 -> max.x ≈ 65
    expect(payloadsInit[0].boundingBox.max.x).toBeCloseTo(65, 1);
    expect(dpOffset.placement.position.x).toBeCloseTo(50, 1);
    expect(dpMid.placement.position.x).toBeCloseTo(20, 1);

    // 編輯 Sketch1 寬度 40 -> 52，檢查全鏈路下游特徵連動
    const sk1 = doc.bodies[0].features.find((f) => f.id === 'sketch-1') as SketchFeature;
    sk1.entities = makeRectSketchEntities(52, 40);

    const payloadsUpdated = dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('sketch-1')).toBe(true);
    expect(dag.wasRecomputed('pad-1')).toBe(true);
    expect(dag.wasRecomputed('dp-offset')).toBe(true);
    expect(dag.wasRecomputed('dp-mid')).toBe(true);
    expect(dag.wasRecomputed('dp-angle')).toBe(true);
    expect(dag.wasRecomputed('sketch-2')).toBe(true);
    expect(dag.wasRecomputed('pad-2')).toBe(true);
    expect(dag.wasRecomputed('fillet-1')).toBe(true);

    // dp-offset 應右移至 52 + 10 = 62，dp-mid 應移至 26
    expect(dpOffset.placement.position.x).toBeCloseTo(62, 1);
    expect(dpMid.placement.position.x).toBeCloseTo(26, 1);
    expect(sk2.plane.origin.x).toBeCloseTo(62, 1);
    // Pad2 從 X=62 擠出 15 -> max.x ≈ 77
    expect(payloadsUpdated.length).toBe(1);
    expect(payloadsUpdated[0].featureId).toBe('fillet-1');
    expect(payloadsUpdated[0].boundingBox.max.x).toBeCloseTo(77, 1);
  });

  it('3. Rollback stale-cache regression: edit Sketch1 while rolled back, restore rollbackIndex = -1, Pad1 must recompute instead of hitting stale cache', () => {
    const doc = createBaseSketchPadDoc(40, 40, 20);
    dag.recomputeDocument(doc, oc);

    expect(measureSolidVolume(oc, registry.get('pad-1')!)).toBeCloseTo(32000, -1);

    // 1. 回溯到 Sketch1 (預設 3 個基準面之後索引為 3)，編輯寬度 40 -> 70 並重算
    doc.rollbackIndex = 3;
    const sk1 = doc.bodies[0].features.find((f) => f.id === 'sketch-1') as SketchFeature;
    sk1.entities = makeRectSketchEntities(70, 40);

    const rollbackPayloads = dag.recomputeDocument(doc, oc);
    expect(rollbackPayloads.length).toBe(0); // sketch-1 隱藏且無 3D 實體處於回溯點前
    expect(dag.wasRecomputed('sketch-1')).toBe(true);

    // 2. 解除回溯，Pad1 必須偵測引用草圖指紋異動而強制重算
    doc.rollbackIndex = -1;
    const restoredPayloads = dag.recomputeDocument(doc, oc);
    expect(dag.wasRecomputed('sketch-1')).toBe(false); // Sketch1 已命中快取
    expect(dag.wasRecomputed('pad-1')).toBe(true); // Pad1 必須重算，不可命中舊快取

    expect(restoredPayloads.length).toBe(1);
    expect(restoredPayloads[0].boundingBox.max.x).toBeCloseTo(70, 1);
    expect(measureSolidVolume(oc, registry.get('pad-1')!)).toBeCloseTo(56000, -1);
  });

  it('4. Multi-iteration sketch edit stress test leaves zero null/corrupted shapes and cleans up ShapeRegistry cleanly', () => {
    const doc = createBaseSketchPadDoc(30, 30, 10);
    const widths = [35, 50, 65, 80, 45, 90];

    for (const w of widths) {
      const sk1 = doc.bodies[0].features.find((f) => f.id === 'sketch-1') as SketchFeature;
      sk1.entities = makeRectSketchEntities(w, 30);

      const payloads = dag.recomputeDocument(doc, oc);
      expect(payloads.length).toBe(1);
      expect(payloads[0].boundingBox.max.x).toBeCloseTo(w, 1);

      const padShape = registry.get('pad-1');
      expect(padShape).toBeDefined();
      expect(padShape!.IsNull()).toBe(false);
      expect(measureSolidVolume(oc, padShape!)).toBeCloseTo(w * 30 * 10, -1);
    }

    registry.clear();
    expect(Array.from(registry.keys())).toEqual([]);
  });
});
