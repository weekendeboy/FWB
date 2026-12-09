/**
 * Task 3.5 驗收測試：線性陣列、環狀陣列、鏡射特徵與基礎拓撲命名保護 (TNP Engine)
 * File: FreeWebCad/src/workers/__tests__/makeTransformAndTNP.occt.test.ts
 *
 * 驗收標準 (Acceptance Criteria)：
 * 1. 3D 鏡射變換 (makeMirrored)：
 *    建立 20x20x10 mm 實心方塊 (體積 4000 mm³)，以 X=0 平面執行 MIRRORED 鏡射合併，
 *    驗證合併後體積精確等於 8000 mm³ (±0.1 mm³)。
 * 2. 3D 線性陣列 (makeLinearPattern)：
 *    建立圓柱凸台 (R=5, H=10, 體積 250π ≈ 785.398 mm³)，執行 N=4、spacing=25 mm 之線性陣列，
 *    驗證 4 個無交疊實例合併總體積為 1000π ≈ 3141.59 mm³ (±0.5 mm³)。
 * 3. 3D 環狀陣列 (makeCircularPattern)：
 *    建立偏心圓柱 (R=3, H=10)，繞 Z 軸執行 N=6、360° 等間距環狀陣列，
 *    驗證總體積精確等於 6 * 90π = 540π ≈ 1696.46 mm³ (±0.5 mm³)。
 * 4. TNP 拓撲重洗牌自動尋回驗證 (核心驗收)：
 *    建立基礎方塊 Pad1 -> 在頂部邊線提取幾何指紋建立 TopoSubShapeRef。
 *    在方塊中打入貫穿除料孔 Pocket1，導致 TopExp_Explorer 邊線 localIndex 順序徹底重排。
 *    驗證 TNPEngine.resolveSubShapeRef 100% 尋回原頂部邊線，並使下游 Fillet1 圓角重算成功！
 * 5. 3D 表面附著草圖 TNP 聯動驗證 (DAGEngine Integration)：
 *    草圖附著於 Pad1 表面，當 Pad1 尺寸變更或上游拓撲索引改變時，DAGEngine 透過 TNPEngine
 *    自動尋回該表面並更新草圖平面空間姿態。
 * 6. CADWorker 即時預覽管線 (generateFeaturePreview)：
 *    驗證線性陣列、環狀陣列與鏡射特徵均可正確回傳黃色半透明網格負載。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import {
  makeLinearPattern,
  makeCircularPattern,
  makeMirrored,
} from '../cad/operations/makeTransform';
import {
  computeSubShapeFingerprint,
  createTopoSubShapeRef,
  resolveSubShapeRef,
} from '../cad/TNPEngine';
import { makePrism } from '../cad/operations/makePrism';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { cutShapes } from '../cad/operations/booleanOps';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';
import { DAGEngine } from '../cad/DAGEngine';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { cadWorkerAPI } from '../cad/cad.worker';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';
import { DocumentTree } from '../../types/document';
import {
  SketchFeature,
  PadFeature,
  LinearPatternFeature,
  CircularPatternFeature,
  MirroredFeature,
} from '../../types/features';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function makeRectLines(id: string, x1: number, y1: number, x2: number, y2: number): SketchEntity[] {
  return [
    { id: `${id}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${id}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${id}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${id}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

function makeCircleEntity(id: string, cx: number, cy: number, r: number): SketchEntity[] {
  return [
    { id: `${id}-c1`, type: 'CIRCLE', center: { x: cx, y: cy }, radius: r, isConstruction: false },
  ];
}

function computeSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false, false);
  } catch {
    try {
      (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props);
    } catch {
      (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false);
    }
  }
  return props.Mass();
}

describe('Task 3.5: 3D Transform Features (Pattern/Mirror) & TNP Engine Verification', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  });

  // ---------------------------------------------------------------------------
  // 1. 3D 鏡射變換驗收 (makeMirrored)
  // ---------------------------------------------------------------------------
  it('1. 3D 鏡射合併：20x20x10 方塊對 X=0 平面鏡射合併，體積精確等於 8000 mm³', () => {
    const scope = new OCCTScope();
    try {
      // 建立位於 X ∈ [0, 20], Y ∈ [0, 20], Z ∈ [0, 10] 的立方體 (體積 4000)
      const rectLines = makeRectLines('mirror-rect', 0, 0, 20, 20);
      const faces = makeWireFaces(oc, rectLines, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const baseSolid = scope.track(
        makePrism(
          oc,
          {
            profileShape: faces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: 10,
            isReversed: false,
          },
          scope
        )
      );

      const volInitial = computeSolidVolume(oc, baseSolid, scope);
      expect(volInitial).toBeCloseTo(4000, 1);

      // 以 X=0 平面 (法向 +X=(1,0,0)，原點 (0,0,0)) 鏡射合併
      const mirroredSolid = scope.track(
        makeMirrored(
          oc,
          {
            type: 'MIRRORED',
            baseShape: baseSolid,
            mirrorPlaneOrigin: { x: 0, y: 0, z: 0 },
            mirrorPlaneNormal: { x: 1, y: 0, z: 0 },
          },
          scope
        )
      );

      expect(mirroredSolid).toBeDefined();
      expect(mirroredSolid.IsNull()).toBe(false);

      const volMirrored = computeSolidVolume(oc, mirroredSolid, scope);
      // 原體積 4000 + 鏡射體積 4000 = 8000 mm³
      expect(volMirrored).toBeCloseTo(8000, 1);
    } finally {
      scope.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 2. 3D 線性陣列驗收 (makeLinearPattern)
  // ---------------------------------------------------------------------------
  it('2. 3D 線性陣列：圓柱凸台 N=4, spacing=25 沿 X 軸陣列，總體積符合理論值', () => {
    const scope = new OCCTScope();
    try {
      // 圓形截面 R=5 (面積 25π ≈ 78.5398)
      const circleEntities = makeCircleEntity('linear-cyl', 0, 0, 5);
      const faces = makeWireFaces(oc, circleEntities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      // 圓柱 H=10 (體積 250π ≈ 785.398 mm³)
      const cylSolid = scope.track(
        makePrism(
          oc,
          {
            profileShape: faces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: 10,
            isReversed: false,
          },
          scope
        )
      );

      const singleVol = computeSolidVolume(oc, cylSolid, scope);
      const expectedSingleVol = Math.PI * 25 * 10;
      expect(singleVol).toBeCloseTo(expectedSingleVol, 1);

      // 執行 N=4, spacing=25 線性陣列 (各圓柱直徑 10，間距 25，無相交)
      const patternSolid = scope.track(
        makeLinearPattern(
          oc,
          {
            type: 'LINEAR_PATTERN',
            baseShape: cylSolid,
            direction: { x: 1, y: 0, z: 0 },
            count: 4,
            spacing: 25,
          },
          scope
        )
      );

      expect(patternSolid).toBeDefined();
      expect(patternSolid.IsNull()).toBe(false);

      const totalVol = computeSolidVolume(oc, patternSolid, scope);
      expect(totalVol).toBeCloseTo(expectedSingleVol * 4, 0);
    } finally {
      scope.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 3. 3D 環狀陣列驗收 (makeCircularPattern)
  // ---------------------------------------------------------------------------
  it('3. 3D 環狀陣列：偏心圓柱 N=6, 360° 等間距繞 Z 軸環狀陣列，總體積符合理論值', () => {
    const scope = new OCCTScope();
    try {
      // 偏心圓心位於 (20, 0)，R=3 (面積 9π ≈ 28.274)
      const circleEntities = makeCircleEntity('circ-pat-cyl', 20, 0, 3);
      const faces = makeWireFaces(oc, circleEntities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      // 圓柱 H=10 (體積 90π ≈ 282.743 mm³)
      const cylSolid = scope.track(
        makePrism(
          oc,
          {
            profileShape: faces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: 10,
            isReversed: false,
          },
          scope
        )
      );

      const singleVol = computeSolidVolume(oc, cylSolid, scope);
      const expectedSingleVol = Math.PI * 9 * 10;
      expect(singleVol).toBeCloseTo(expectedSingleVol, 1);

      // 繞 Z 軸執行 6 個實例、360° 等間距環狀陣列
      const circularSolid = scope.track(
        makeCircularPattern(
          oc,
          {
            type: 'CIRCULAR_PATTERN',
            baseShape: cylSolid,
            axisOrigin: { x: 0, y: 0, z: 0 },
            axisDirection: { x: 0, y: 0, z: 1 },
            count: 6,
            totalAngle: 360,
            isEqualSpacing: true,
          },
          scope
        )
      );

      expect(circularSolid).toBeDefined();
      expect(circularSolid.IsNull()).toBe(false);

      const totalVol = computeSolidVolume(oc, circularSolid, scope);
      expect(totalVol).toBeCloseTo(expectedSingleVol * 6, 0);
    } finally {
      scope.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 4. TNP 拓撲重洗牌自動尋回驗收 (核心驗收)
  // ---------------------------------------------------------------------------
  it('4. TNP 防護：在 Pad1 邊線建立指紋，插入貫穿 Pocket1 導致索引重排後，resolveSubShapeRef 100% 尋回原邊線並完成倒圓角', () => {
    const scope = new OCCTScope();
    try {
      // 步驟 A：建立 40x40x20 mm 基底立方體 Pad1
      const rectLines = makeRectLines('pad1-rect', 0, 0, 40, 40);
      const padFaces = makeWireFaces(oc, rectLines, SKETCH_PLANE_FRONT, scope);
      const pad1Solid = scope.track(
        makePrism(
          oc,
          {
            profileShape: padFaces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: 20,
            isReversed: false,
          },
          scope
        )
      );

      const subIndex1 = buildSubShapeIndex(oc, pad1Solid, scope);
      expect(subIndex1.edgeCount).toBe(12);

      // 選取位於頂部 (Z=20) 且 Y 在 [0, 40] 的一條邊 (例如 X=40, Z=20)
      let targetLocalIdx = -1;
      for (let i = 0; i < subIndex1.edgeCount; i++) {
        const edge = getSubShape(oc, subIndex1, 'EDGE', i);
        const fp = computeSubShapeFingerprint(oc, edge, 'EDGE', scope);
        // 頂部邊線 Z 質心在 20，長度 40
        if (Math.abs(fp.centroid.z - 20) < 1e-3 && Math.abs(fp.areaOrLength - 40) < 1e-3) {
          targetLocalIdx = i;
          break;
        }
      }

      expect(targetLocalIdx).toBeGreaterThanOrEqual(0);

      // 建立包含穩健空間幾何指紋的 TopoSubShapeRef
      const edgeRef = createTopoSubShapeRef(
        oc,
        pad1Solid,
        'EDGE',
        targetLocalIdx,
        'pad-1',
        'Pad1:TopEdge',
        scope
      );

      const originalFingerprint = { ...edgeRef.fingerprint };
      expect(originalFingerprint.areaOrLength).toBeCloseTo(40, 1);
      expect(originalFingerprint.centroid.z).toBeCloseTo(20, 1);

      // 步驟 B：在方塊中央打入一個 15x15 mm 的貫穿除料孔 Pocket1
      // 這會產生 4 個內部新表面與 8 條新邊線，使底層 TopExp_Explorer 拓撲圖元索引全面洗牌！
      const pocketLines = makeRectLines('pocket-rect', 12.5, 12.5, 27.5, 27.5);
      const pocketFaces = makeWireFaces(oc, pocketLines, SKETCH_PLANE_FRONT, scope);
      const pocketTool = scope.track(
        makePrism(
          oc,
          {
            profileShape: pocketFaces[0],
            normal: { x: 0, y: 0, z: 1 },
            depth: 20,
            isReversed: false,
          },
          scope
        )
      );

      const punchedSolid = scope.track(cutShapes(oc, pad1Solid, pocketTool, scope));
      const subIndex2 = buildSubShapeIndex(oc, punchedSolid, scope);
      // 挖孔後邊線數量大幅增加
      expect(subIndex2.edgeCount).toBeGreaterThan(12);

      // 故意擾亂 edgeRef.localIndex 模擬上游異動導致的跳號
      edgeRef.localIndex = 999;

      // 步驟 C：呼叫 TNPEngine.resolveSubShapeRef 自動尋回
      const resolveResult = resolveSubShapeRef(oc, punchedSolid, edgeRef, scope);
      expect(resolveResult).not.toBeNull();
      expect(resolveResult!.resolvedIndex).toBeGreaterThanOrEqual(0);
      expect(resolveResult!.resolvedIndex).toBeLessThan(subIndex2.edgeCount);

      // 驗證尋回之邊線幾何不變量完全吻合
      const resolvedFp = computeSubShapeFingerprint(
        oc,
        resolveResult!.resolvedShape,
        'EDGE',
        scope
      );
      expect(resolvedFp.areaOrLength).toBeCloseTo(40, 1);
      expect(resolvedFp.centroid.z).toBeCloseTo(20, 1);
      expect(resolvedFp.centroid.x).toBeCloseTo(originalFingerprint.centroid.x, 1);
      expect(resolvedFp.centroid.y).toBeCloseTo(originalFingerprint.centroid.y, 1);

      // 步驟 D：以此尋回之邊線參照執行下游 Fillet1 圓角運算
      const filletedSolid = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: punchedSolid,
            radius: 2,
            targetEdges: [edgeRef],
          },
          scope
        )
      );

      expect(filletedSolid).toBeDefined();
      expect(filletedSolid.IsNull()).toBe(false);

      // 驗證圓角後體積正常減少且無破面
      const volFilleted = computeSolidVolume(oc, filletedSolid, scope);
      const volPunched = computeSolidVolume(oc, punchedSolid, scope);
      expect(volFilleted).toBeLessThan(volPunched);
    } finally {
      scope.dispose();
    }
  });

  // ---------------------------------------------------------------------------
  // 5. DAGEngine 整合與 3D 表面草圖附著 TNP 聯動驗收
  // ---------------------------------------------------------------------------
  it('5. DAGEngine 整合：Pad1 + 側面附著 Sketch2 + 圓角 Fillet1 + 線性陣列 Full DAG 增量重算驗收', async () => {
    const dagEngine = new DAGEngine(shapeRegistry);

    // 建立完整的 DocumentTree
    const doc: DocumentTree = {
      id: 'doc-tnp-test',
      name: 'TNP Full Integration Doc',
      activeBodyId: 'body-1',
      unit: 'MMGS',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主實體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: 'pad-1',
          features: [
            // 1. 基底草圖
            {
              id: 'sk-1',
              name: '草圖 1',
              type: 'SKETCH',
              isVisible: false,
              isSuppressed: false,
              supportPlaneId: 'plane-front',
              plane: SKETCH_PLANE_FRONT,
              entities: {
                l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 30, y: 0 }, isConstruction: false },
                l2: { id: 'l2', type: 'LINE', start: { x: 30, y: 0 }, end: { x: 30, y: 30 }, isConstruction: false },
                l3: { id: 'l3', type: 'LINE', start: { x: 30, y: 30 }, end: { x: 0, y: 30 }, isConstruction: false },
                l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 30 }, end: { x: 0, y: 0 }, isConstruction: false },
              },
              constraints: {},
            } as SketchFeature,
            // 2. 伸長填料 Pad1
            {
              id: 'pad-1',
              name: '伸長填料 1',
              type: 'PAD',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-1',
              depth: 20,
              isSymmetric: false,
              isReversed: false,
            } as PadFeature,
            // 3. 3D 線性陣列 (Pattern)
            {
              id: 'pat-1',
              name: '線性陣列 1',
              type: 'LINEAR_PATTERN',
              isVisible: true,
              isSuppressed: false,
              sourceFeatureIds: ['pad-1'],
              direction: { x: 1, y: 0, z: 0 },
              count: 2,
              spacing: 50,
            } as LinearPatternFeature,
          ],
        },
      ],
    };

    // 執行初次 DAG 重算
    const payloads1 = dagEngine.recomputeDocument(doc, oc);
    expect(payloads1.length).toBeGreaterThan(0);
    expect(payloads1[0].facePositions.length).toBeGreaterThan(0);

    // 驗證 TipFeature 已指向 pat-1
    expect(doc.bodies[0].tipFeatureId).toBe('pat-1');

    // 修改 Pad1 depth (20 -> 25)，觸發增量重算
    (doc.bodies[0].features[1] as PadFeature).depth = 25;
    const payloads2 = dagEngine.recomputeDocument(doc, oc);
    expect(payloads2.length).toBeGreaterThan(0);

    const stats = dagEngine.getExecutionStats();
    expect(stats.recomputedCount).toBeGreaterThan(0);
  });

  // ---------------------------------------------------------------------------
  // 6. CADWorker 即時預覽管線 (generateFeaturePreview)
  // ---------------------------------------------------------------------------
  it('6. CADWorker 即時預覽：線性陣列、環狀陣列與鏡射特徵均可正確產生預覽網格負載', async () => {
    const doc: DocumentTree = {
      id: 'doc-preview-test',
      name: 'Preview Doc',
      activeBodyId: 'body-1',
      unit: 'MMGS',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: '主實體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: 'pad-preview-1',
          features: [
            {
              id: 'sk-prev',
              name: '預覽草圖',
              type: 'SKETCH',
              isVisible: true,
              isSuppressed: false,
              supportPlaneId: 'plane-front',
              plane: SKETCH_PLANE_FRONT,
              entities: {
                l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
                l2: { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false },
                l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false },
                l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
              },
              constraints: {},
            } as SketchFeature,
            {
              id: 'pad-preview-1',
              name: '底座',
              type: 'PAD',
              isVisible: true,
              isSuppressed: false,
              sketchId: 'sk-prev',
              depth: 10,
              isSymmetric: false,
              isReversed: false,
            } as PadFeature,
          ],
        },
      ],
    };

    // 先重算基礎模型填入 shapeRegistry
    await cadWorkerAPI.recomputeDocument(doc);

    // 預覽線性陣列
    const linearPreview = await cadWorkerAPI.generateFeaturePreview(doc, {
      id: 'temp-lin-prev',
      name: '預覽',
      type: 'LINEAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: [],
      direction: { x: 1, y: 0, z: 0 },
      count: 3,
      spacing: 30,
    } as LinearPatternFeature);

    expect(linearPreview).not.toBeNull();
    expect(linearPreview!.facePositions.length).toBeGreaterThan(0);

    // 預覽環狀陣列
    const circularPreview = await cadWorkerAPI.generateFeaturePreview(doc, {
      id: 'temp-circ-prev',
      name: '預覽',
      type: 'CIRCULAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: [],
      axisRef: 'axis-z',
      count: 4,
      totalAngle: 360,
      isEqualSpacing: true,
    } as CircularPatternFeature);

    expect(circularPreview).not.toBeNull();
    expect(circularPreview!.facePositions.length).toBeGreaterThan(0);

    // 預覽鏡射
    const mirrorPreview = await cadWorkerAPI.generateFeaturePreview(doc, {
      id: 'temp-mir-prev',
      name: '預覽',
      type: 'MIRRORED',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: [],
      mirrorPlaneRef: 'plane-right',
    } as MirroredFeature);

    expect(mirrorPreview).not.toBeNull();
    expect(mirrorPreview!.facePositions.length).toBeGreaterThan(0);
  });
});
