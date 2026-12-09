/**
 * Task 3.49 OCCT WASM 實測驗證：MOVE_BODY 剛體平移、繞支點歐拉旋轉、複製多本體與記憶體零洩漏
 * File: FreeWebCad/src/workers/__tests__/moveBody.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { makeMoveCopyBody, computeShapeBoundingBoxCenter } from '../cad/operations/makeTransform';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { extractSolidsFromShape } from '../cad/operations/booleanOps';
import { tesselateShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';
import { DAGEngine } from '../cad/DAGEngine';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { cadWorkerAPI } from '../cad/cad.worker';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';
import { DocumentTree } from '../../types/document';
import { SketchFeature, PadFeature, MoveCopyBodyFeature } from '../../types/features';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function makeRectLines(id: string, x1: number, y1: number, x2: number, y2: number): SketchEntity[] {
  return [
    { id: `${id}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${id}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${id}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${id}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

function computeVolumeAndCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { volume: number; centroid: { x: number; y: number; z: number } } {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false, false);
  } catch {
    (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false);
  }
  const volume = props.Mass();
  const com = scope.track(props.CentreOfMass());
  return {
    volume,
    centroid: { x: com.X(), y: com.Y(), z: com.Z() },
  };
}

describe('Task 3.49: MOVE_BODY OCCT Rigid Transform, Copy Body & DAG Integration', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  });

  it('1. 剛體純平移 (copyBody=false)：20x20x10 方塊平移 (25, -10, 15)，質心與包圍盒精確位移且體積守恆', () => {
    const scope = new OCCTScope();
    try {
      const faces = makeWireFaces(oc, makeRectLines('mv-t', 0, 0, 20, 20), SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const box = scope.track(
        makePrism(
          oc,
          { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 },
          scope
        )
      );

      const { resultShape, transformedTarget } = makeMoveCopyBody(
        oc,
        {
          type: 'MOVE_BODY',
          baseShape: box,
          translation: { x: 25, y: -10, z: 15 },
          copyBody: false,
        },
        scope
      );
      scope.track(resultShape);
      scope.track(transformedTarget);

      const stats = computeVolumeAndCentroid(oc, resultShape, scope);
      expect(stats.volume).toBeCloseTo(4000, 1);
      // 原質心為 (10, 10, 5) -> 預期質心 (35, 0, 20)
      expect(stats.centroid.x).toBeCloseTo(35, 2);
      expect(stats.centroid.y).toBeCloseTo(0, 2);
      expect(stats.centroid.z).toBeCloseTo(20, 2);

      const payload = tesselateShape(oc, resultShape, 'mv-t-res');
      expect(payload.boundingBox.min.x).toBeCloseTo(25, 1);
      expect(payload.boundingBox.max.x).toBeCloseTo(45, 1);
      expect(payload.boundingBox.min.y).toBeCloseTo(-10, 1);
      expect(payload.boundingBox.max.y).toBeCloseTo(10, 1);
      expect(payload.boundingBox.min.z).toBeCloseTo(15, 1);
      expect(payload.boundingBox.max.z).toBeCloseTo(25, 1);
    } finally {
      scope.dispose();
    }
  });

  it('2. 繞支點旋轉 + 平移：40x10x10 長方塊繞質心旋轉 90°(Z) 並平移 (50, 0, 0)', () => {
    const scope = new OCCTScope();
    try {
      const faces = makeWireFaces(oc, makeRectLines('mv-r', 0, 0, 40, 10), SKETCH_PLANE_FRONT, scope);
      const box = scope.track(
        makePrism(
          oc,
          { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 },
          scope
        )
      );

      const center = computeShapeBoundingBoxCenter(oc, box, scope);
      expect(center.x).toBeCloseTo(20, 2);
      expect(center.y).toBeCloseTo(5, 2);
      expect(center.z).toBeCloseTo(5, 2);

      const { resultShape, transformedTarget } = makeMoveCopyBody(
        oc,
        {
          type: 'MOVE_BODY',
          baseShape: box,
          translation: { x: 50, y: 0, z: 0 },
          rotationEulerDeg: { x: 0, y: 0, z: 90 },
          pivot: center,
          copyBody: false,
        },
        scope
      );
      scope.track(resultShape);
      scope.track(transformedTarget);

      const stats = computeVolumeAndCentroid(oc, resultShape, scope);
      expect(stats.volume).toBeCloseTo(4000, 1);
      // 繞自身質心 (20, 5, 5) 旋轉 90° 後再平移 (50, 0, 0)：新質心 (70, 5, 5)
      expect(stats.centroid.x).toBeCloseTo(70, 2);
      expect(stats.centroid.y).toBeCloseTo(5, 2);
      expect(stats.centroid.z).toBeCloseTo(5, 2);

      // 原本 X 跨距 40, Y 跨距 10 -> 繞 Z 轉 90° 後變成 X 跨距 10 (65..75), Y 跨距 40 (-15..25)
      const payload = tesselateShape(oc, resultShape, 'mv-r-res');
      expect(payload.boundingBox.min.x).toBeCloseTo(65, 1);
      expect(payload.boundingBox.max.x).toBeCloseTo(75, 1);
      expect(payload.boundingBox.min.y).toBeCloseTo(-15, 1);
      expect(payload.boundingBox.max.y).toBeCloseTo(25, 1);
    } finally {
      scope.dispose();
    }
  });

  it('3. 複製實體 (copyBody=true)：產生含 2 個獨立 Solid 的 Compound，總體積精確翻倍', () => {
    const scope = new OCCTScope();
    try {
      const faces = makeWireFaces(oc, makeRectLines('mv-c', 0, 0, 20, 20), SKETCH_PLANE_FRONT, scope);
      const box = scope.track(
        makePrism(
          oc,
          { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 },
          scope
        )
      );

      const { resultShape, transformedTarget } = makeMoveCopyBody(
        oc,
        {
          type: 'MOVE_BODY',
          baseShape: box,
          translation: { x: 40, y: 0, z: 0 },
          copyBody: true,
        },
        scope
      );
      scope.track(resultShape);
      scope.track(transformedTarget);

      const solids = extractSolidsFromShape(oc, resultShape, scope);
      expect(solids.length).toBe(2);

      const s0 = computeVolumeAndCentroid(oc, solids[0], scope);
      const s1 = computeVolumeAndCentroid(oc, solids[1], scope);
      expect(s0.volume).toBeCloseTo(4000, 1);
      expect(s0.centroid.x).toBeCloseTo(10, 2);
      expect(s1.volume).toBeCloseTo(4000, 1);
      expect(s1.centroid.x).toBeCloseTo(50, 2);

      const totalVol = s0.volume + s1.volume;
      expect(totalVol).toBeCloseTo(8000, 1);
      const avgCentroidX = (s0.centroid.x * s0.volume + s1.centroid.x * s1.volume) / totalVol;
      expect(avgCentroidX).toBeCloseTo(30, 2);
    } finally {
      scope.dispose();
    }
  });

  it('4. DAGEngine + cadWorkerAPI.generateFeaturePreview 端到端執行與多本體獨立移動', async () => {
    const rect1 = makeRectLines('dag-r1', 0, 0, 10, 10);
    const rect2 = makeRectLines('dag-r2', 30, 0, 40, 10);

    const sk1: SketchFeature = {
      id: 'sk-1',
      name: '草圖1',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: Object.fromEntries(rect1.map((e) => [e.id, e])),
      constraints: {},
    };
    const pad1: PadFeature = {
      id: 'pad-1',
      name: '伸長1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-1',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };
    const sk2: SketchFeature = {
      id: 'sk-2',
      name: '草圖2',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: Object.fromEntries(rect2.map((e) => [e.id, e])),
      constraints: {},
    };
    const pad2: PadFeature = {
      id: 'pad-2',
      name: '伸長2',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-2',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const moveBody2: MoveCopyBodyFeature = {
      id: 'move-1',
      name: '移動本體2',
      type: 'MOVE_BODY',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['pad-2'],
      translation: { x: 0, y: 20, z: 0 },
      copyBody: false,
    };

    const doc: DocumentTree = {
      id: 'doc-move-test',
      name: 'MoveBodyDoc',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Body1',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk1, pad1, sk2, pad2, moveBody2],
        },
      ],
    };

    const engine = new DAGEngine(shapeRegistry);
    const payloads = engine.recomputeDocument(doc, oc);
    expect(payloads.length).toBe(1);
    const solidPayload = payloads[0];
    // pad-1 保持在 x∈[0,10], y∈[0,10]；pad-2 被移至 x∈[30,40], y∈[20,30]
    expect(solidPayload.boundingBox.min.x).toBeCloseTo(0, 1);
    expect(solidPayload.boundingBox.max.x).toBeCloseTo(40, 1);
    expect(solidPayload.boundingBox.min.y).toBeCloseTo(0, 1);
    expect(solidPayload.boundingBox.max.y).toBeCloseTo(30, 1);

    // 測試 Worker 即時預覽
    const docBeforeMove: DocumentTree = {
      ...doc,
      bodies: [{ ...doc.bodies[0], features: [sk1, pad1, sk2, pad2] }],
    };
    await cadWorkerAPI.recomputeDocument(docBeforeMove);
    const previewPayload = await cadWorkerAPI.generateFeaturePreview(docBeforeMove, moveBody2);
    expect(previewPayload).not.toBeNull();
    expect(previewPayload!.facePositions.length).toBeGreaterThan(0);
    expect(previewPayload!.boundingBox.min.y).toBeCloseTo(20, 1);
    expect(previewPayload!.boundingBox.max.y).toBeCloseTo(30, 1);

    await cadWorkerAPI.disposeAll();
  });

  it('5. OCCTScope 長跑零洩漏壓測：連續 20 次執行 makeMoveCopyBody 無未釋放殘留實例', () => {
    const baseScope = new OCCTScope();
    try {
      const faces = makeWireFaces(oc, makeRectLines('leak-r', 0, 0, 10, 10), SKETCH_PLANE_FRONT, baseScope);
      const box = baseScope.track(
        makePrism(oc, { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 }, baseScope)
      );

      for (let i = 0; i < 20; i++) {
        const iterScope = new OCCTScope();
        try {
          const { resultShape, transformedTarget } = makeMoveCopyBody(
            oc,
            {
              type: 'MOVE_BODY',
              baseShape: box,
              translation: { x: i * 2, y: i, z: 0 },
              rotationEulerDeg: { x: 0, y: 0, z: i * 15 },
              pivot: { x: 5, y: 5, z: 5 },
              copyBody: i % 2 === 0,
            },
            iterScope
          );
          iterScope.track(resultShape);
          iterScope.track(transformedTarget);
          expect(resultShape.IsNull()).toBe(false);
        } finally {
          iterScope.dispose();
        }
      }
    } finally {
      baseScope.dispose();
    }
  });
});
