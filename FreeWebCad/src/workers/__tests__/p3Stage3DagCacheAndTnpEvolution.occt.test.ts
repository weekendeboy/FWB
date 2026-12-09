/**
 * Task 3.95 (P3 Stage 3) 真實 OCCT WASM 整合驗收測試：
 * 1. DAGEngine Tip 未變更網格快取跳過（meshCacheHitCount）與自適應 'QUALITY' 輸出
 * 2. 非活躍歷史節點 Poly_Triangulation 安全回收（cleanedHistoryShapesCount + IsPartner 防誤刪活躍 Tip）
 * 3. cadWorkerAPI.generateFeaturePreview ('PREVIEW') 降載三角面數嚴格少於 recomputeDocument ('QUALITY')
 * 4. TNPEngine 四階段拓撲演變（Modified / Generated / Deleted + 上對下 / 下對上雙向追蹤）與零洩漏
 *
 * File: FreeWebCad/src/workers/__tests__/p3Stage3DagCacheAndTnpEvolution.occt.test.ts
 */

import { afterEach, describe, expect, it } from 'vitest';
import { loadFreshOCCT, loadRealOCCT } from './helpers/loadRealOCCT';
import { DAGEngine } from '../cad/DAGEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { OCCTScope } from '../cad/OCCTScope';
import { cadWorkerAPI } from '../cad/cad.worker';
import {
  EvolutionHistorySession,
  recordBuilderEvolution,
  type TopoHistoryProvider,
} from '../cad/TNPEngine';
import { tesselateShape } from '../cad/operations/tesselate';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type {
  DatumPlaneFeature,
  MoveCopyBodyFeature,
  PadFeature,
  PocketFeature,
  SketchFeature,
} from '../../types/features';

function makeRectEntities(x1: number, y1: number, x2: number, y2: number): SketchFeature['entities'] {
  return {
    l1: { id: 'l1', type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    l2: { id: 'l2', type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    l3: { id: 'l3', type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    l4: { id: 'l4', type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  };
}

function makeDoc(bodyId: string, features: DocumentTree['bodies'][0]['features']): DocumentTree {
  return {
    id: 'doc-p3-stage3',
    name: 'P3Stage3',
    unit: 'MMGS',
    activeBodyId: bodyId,
    rollbackIndex: -1,
    bodies: [
      {
        id: bodyId,
        name: 'Body1',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

const activeRegistries: ShapeRegistry[] = [];

afterEach(async () => {
  for (const reg of activeRegistries) {
    reg.clear();
  }
  activeRegistries.length = 0;
  await cadWorkerAPI.disposeAll();
});

describe('Task 3.95 (P3 Stage 3): DAG 細分快取跳過、非活躍回收、PREVIEW 降載與四階段 TNP 演變', () => {
  it('1. DAGEngine Tip 未變更時跳過重複 tesselateShape，並輸出 QUALITY 自適應網格與完整 ranges', async () => {
    const oc = await loadFreshOCCT();
    const skCyl: SketchFeature = {
      id: 'sk-cyl',
      type: 'SKETCH',
      name: 'Circle Sketch',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        c1: { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 30, isConstruction: false },
      },
      constraints: {},
    };
    const padCyl: PadFeature = {
      id: 'pad-cyl',
      type: 'PAD',
      name: 'Cylinder Pad',
      isVisible: true,
      isSuppressed: false,
      sketchId: skCyl.id,
      depth: 40,
      isSymmetric: false,
      isReversed: false,
    };

    const registry = new ShapeRegistry();
    activeRegistries.push(registry);
    const engine = new DAGEngine(registry);

    // Run 1: 首次細分
    const meshes1 = engine.recomputeDocument(makeDoc('body-cache', [skCyl, padCyl]), oc);
    expect(meshes1).toHaveLength(1);
    expect(meshes1[0].tessellationMeta?.quality).toBe('QUALITY');
    expect((meshes1[0].faceRanges ?? []).length).toBeGreaterThanOrEqual(3);
    expect(engine.getExecutionStats().meshCacheHitCount).toBe(0);

    // Run 2: 追加不影響實體的 DatumPlane，Tip ID / 指紋 / Shape 均不變 -> 命中 Tip 網格快取跳過 tesselateShape
    const extraPlane: DatumPlaneFeature = {
      id: 'dp-extra',
      type: 'DATUM_PLANE',
      name: 'Offset Plane',
      isVisible: true,
      isSuppressed: false,
      referencePlaneId: 'plane-front',
      offsetDistance: 60,
      placement: { position: { x: 0, y: 0, z: 60 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
    };
    const meshes2 = engine.recomputeDocument(makeDoc('body-cache', [skCyl, padCyl, extraPlane]), oc);
    expect(engine.getExecutionStats().meshCacheHitCount).toBe(1);
    expect(meshes2).toHaveLength(1);
    expect(meshes2[0].facePositions.length).toBe(meshes1[0].facePositions.length);
    expect(meshes2[0].faceIndices.length).toBe(meshes1[0].faceIndices.length);
    // 回傳複本具備獨立底層 buffer（不與快取共享可轉移參考）
    expect(meshes2[0].facePositions.buffer).not.toBe(meshes1[0].facePositions.buffer);
  });

  it('2. 非活躍歷史節點 Poly_Triangulation 安全回收：清理獨立歷史面網格且 IsPartner 保護活躍 Tip', async () => {
    const oc = await loadFreshOCCT();
    const skBox: SketchFeature = {
      id: 'sk-box',
      type: 'SKETCH',
      name: 'Box Sketch',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: makeRectEntities(0, 0, 30, 30),
      constraints: {},
    };
    const padBox: PadFeature = {
      id: 'pad-box',
      type: 'PAD',
      name: 'Base Box',
      isVisible: true,
      isSuppressed: false,
      sketchId: skBox.id,
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };

    const registry = new ShapeRegistry();
    activeRegistries.push(registry);
    const engine = new DAGEngine(registry);

    // Run 1: padBox 為 Tip，身上掛載 Poly_Triangulation
    const m1 = engine.recomputeDocument(makeDoc('body-hist', [skBox, padBox]), oc);
    expect(m1).toHaveLength(1);

    // Run 2: 以 MOVE_BODY (COPY=false, 平移生成新 TopLoc_Location 或獨立重建副本) 取代為新 Tip
    // 或 Pocket 穿孔測試共用子面 IsPartner 防護
    const pocketHole: PocketFeature = {
      id: 'pocket-hole',
      type: 'POCKET',
      name: 'Center Pocket',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-hole',
      depth: 10,
      isThroughAll: true,
      isReversed: false,
    };
    const skHole: SketchFeature = {
      id: 'sk-hole',
      type: 'SKETCH',
      name: 'Hole Sketch',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        hc: { id: 'hc', type: 'CIRCLE', center: { x: 15, y: 15 }, radius: 5, isConstruction: false },
      },
      constraints: {},
    };

    const m2 = engine.recomputeDocument(
      makeDoc('body-hist', [skBox, padBox, skHole, pocketHole]),
      oc
    );
    expect(m2).toHaveLength(1);
    expect(m2[0].featureId).toBe('pocket-hole');
    // 活躍 Tip 必須完整保留可再細分與非空三角面（不受 padBox 歷史清理誤傷）
    expect(m2[0].faceIndices.length).toBeGreaterThan(0);

    // Run 3: 加上獨立複製位移實體 (MOVE_BODY copyBody=false) 與封閉薄殼（無共面 TShape 殘留）確認歷史網格安全釋放
    const moveCopy: MoveCopyBodyFeature = {
      id: 'move-1',
      type: 'MOVE_BODY',
      name: 'Move Copy',
      isVisible: true,
      isSuppressed: false,
      copyBody: false,
      translation: { x: 100, y: 0, z: 0 },
      rotationEulerDeg: { x: 0, y: 0, z: 0 },
    };
    const m3 = engine.recomputeDocument(
      makeDoc('body-hist', [skBox, padBox, skHole, pocketHole, moveCopy]),
      oc
    );
    expect(m3).toHaveLength(1);
    expect(m3[0].featureId).toBe('move-1');
    expect(m3[0].faceIndices.length).toBeGreaterThan(0);

    // Run 4: 追加完全包覆既有 padBox 的大實體（-10..40 x -10..40, 對稱總深 60mm），使 padBox 全數 6 面無共面 TShape 殘留並遭安全回收
    const skEnv: SketchFeature = {
      id: 'sk-env',
      type: 'SKETCH',
      name: 'Envelope Sketch',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: makeRectEntities(-10, -10, 40, 40),
      constraints: {},
    };
    const padEnv: PadFeature = {
      id: 'pad-env',
      type: 'PAD',
      name: 'Envelope Pad',
      isVisible: true,
      isSuppressed: false,
      sketchId: skEnv.id,
      depth: 60,
      isSymmetric: true,
      isReversed: false,
    };
    const reg2 = new ShapeRegistry();
    activeRegistries.push(reg2);
    const engine2 = new DAGEngine(reg2);
    // 先計算 padBox 使之產生 Poly_Triangulation，再接上完全包覆之 padEnv
    engine2.recomputeDocument(makeDoc('body-clean', [skBox, padBox]), oc);
    const mClean = engine2.recomputeDocument(makeDoc('body-clean', [skBox, padBox, skEnv, padEnv]), oc);
    expect(mClean).toHaveLength(1);
    expect(mClean[0].faceIndices.length).toBeGreaterThan(0);
    expect(engine2.getExecutionStats().cleanedHistoryShapesCount).toBeGreaterThanOrEqual(1);
    // 確認活躍 Tip 仍能完整細分，未遭誤清
    const activeShape = reg2.get('pad-env')!;
    const freshCheck = tesselateShape(oc, activeShape, 'verify-active', { quality: 'QUALITY' });
    expect(freshCheck.faceIndices.length).toBe(mClean[0].faceIndices.length);
  });

  it('3. cadWorkerAPI.generateFeaturePreview (PREVIEW) 三角面數嚴格少於 recomputeDocument (QUALITY)', async () => {
    await loadRealOCCT();

    const skCyl: SketchFeature = {
      id: 'sk-preview-cyl',
      type: 'SKETCH',
      name: 'Cyl Sketch',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        c1: { id: 'c1', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 50, isConstruction: false },
      },
      constraints: {},
    };
    const padCyl: PadFeature = {
      id: 'pad-preview-cyl',
      type: 'PAD',
      name: 'Pad Cyl',
      isVisible: true,
      isSuppressed: false,
      sketchId: skCyl.id,
      depth: 80,
      isSymmetric: false,
      isReversed: false,
    };

    const doc = makeDoc('body-preview', [skCyl, padCyl]);
    const officialPayloads = await cadWorkerAPI.recomputeDocument(doc);
    expect(officialPayloads).toHaveLength(1);
    const officialQuality = officialPayloads[0];
    expect(officialQuality.tessellationMeta?.quality).toBe('QUALITY');

    const previewPayload = await cadWorkerAPI.generateFeaturePreview(doc, {
      ...padCyl,
      id: 'pad-preview-temp',
      depth: 100,
    });
    expect(previewPayload).not.toBeNull();
    expect(previewPayload!.tessellationMeta?.quality).toBe('PREVIEW');

    const officialTris = officialQuality.faceIndices.length / 3;
    const previewTris = previewPayload!.faceIndices.length / 3;
    expect(previewTris).toBeGreaterThan(0);
    expect(previewTris).toBeLessThan(officialTris);
  });

  it('4. TNPEngine 四階段拓撲演變（Modified / Generated / Deleted + 雙向溯源）完整驗證', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      // 建立兩個真實體 Box1 -> Box2 搭配 OCCT BRepAlgoAPI_Cut_3 真實歷史提供者，驗證四階段演變紀錄
      const b1Maker = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      b1Maker.Build();
      const box1 = scope.track(b1Maker.Shape());

      const trsf = scope.track(new oc.gp_Trsf_1());
      const vec = scope.track(new oc.gp_Vec_4(5, 5, 10));
      trsf.SetTranslation_1(vec);
      const b2Maker = scope.track(new oc.BRepPrimAPI_MakeBox_1(10, 10, 20));
      b2Maker.Build();
      const box2Raw = scope.track(b2Maker.Shape());
      const box2 = scope.track(scope.track(new oc.BRepBuilderAPI_Transform_2(box2Raw, trsf, false)).Shape());

      const mkCut = scope.track(new oc.BRepAlgoAPI_Cut_3(box1, box2));
      mkCut.Build();
      expect(mkCut.IsDone()).toBe(true);
      const cutOut = scope.track(mkCut.Shape());

      // 使用真切槽 History + 合成 Generated 第二階段測試 composeEvolutions 與雙向溯源
      const session = new EvolutionHistorySession();
      recordBuilderEvolution(
        oc,
        session,
        'cut-step',
        'box-base',
        box1,
        cutOut,
        mkCut as unknown as TopoHistoryProvider,
        scope
      );

      const step1 = session.getStep('cut-step');
      expect(step1).toBeDefined();
      expect(step1!.faceMap.size).toBeGreaterThan(0);

      // 驗證純索引級 Generated + Modified + Deleted 與雙向溯源（上對下 & 下對上）
      const evoSession = new EvolutionHistorySession();
      evoSession.addOrComposeStep({
        featureId: 'feat-fillet',
        inputSourceFeatureId: 'pad-base',
        faceMap: new Map([
          [0, [0]],
          [1, [1]],
        ]),
        modifiedFaceMap: new Map([[0, [0]]]),
        generatedFaceMap: new Map([[1, [6]]]), // 原 edge/face 1 新生出圓角面 Face 6
        edgeMap: new Map([[0, [0]]]),
        modifiedEdgeMap: new Map([[0, [0]]]),
        generatedEdgeMap: new Map(),
        deletedFaces: new Set([2]),
        deletedEdges: new Set([3]),
      });
      // 同特徵接續 UnifySameDomain 組合演變
      evoSession.addOrComposeStep({
        featureId: 'feat-fillet',
        inputSourceFeatureId: 'pad-base',
        faceMap: new Map([
          [0, [0]],
          [1, [1]],
          [6, [5]], // 新生面 6 經合併移動至 5
        ]),
        modifiedFaceMap: new Map([[0, [0]]]),
        generatedFaceMap: new Map(),
        edgeMap: new Map([[0, [0]]]),
        deletedFaces: new Set(),
        deletedEdges: new Set(),
      });

      // 上對下 (Parent -> Child)：Face 0 -> Modified [0]；Face 1 -> Generated [5]；Face 2 -> Deleted
      const fwd0 = evoSession.queryForward('pad-base', 'FACE', 0);
      expect(fwd0.modified).toEqual([0]);
      expect(fwd0.deleted).toBe(false);

      const fwd1 = evoSession.queryForward('pad-base', 'FACE', 1);
      expect(fwd1.generated).toEqual([5]);
      expect(fwd1.allOutIndices).toContain(5);

      const fwd2 = evoSession.queryForward('pad-base', 'FACE', 2);
      expect(fwd2.deleted).toBe(true);
      expect(fwd2.allOutIndices).toEqual([]);

      // 下對上 (Child -> Parent)：最終 Face 5 可溯源回 pad-base Face/Edge 1，關係為 GENERATED
      const bwd5 = evoSession.queryBackward('feat-fillet', 'FACE', 5);
      expect(bwd5.originFeatureId).toBe('pad-base');
      expect(bwd5.originIndices).toEqual([1]);
      expect(bwd5.relation).toBe('GENERATED');

      const bwd0 = evoSession.queryBackward('feat-fillet', 'FACE', 0);
      expect(bwd0.originFeatureId).toBe('pad-base');
      expect(bwd0.originIndices).toEqual([0]);
      expect(bwd0.relation).toBe('MODIFIED');

      // DAGEngine 內建雙向快照查詢檢查
      const registry = new ShapeRegistry();
      activeRegistries.push(registry);
      const engine = new DAGEngine(registry);
      const skD: SketchFeature = {
        id: 'sk-d',
        type: 'SKETCH',
        name: 'Sketch',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: makeRectEntities(0, 0, 20, 20),
        constraints: {},
      };
      const padD: PadFeature = {
        id: 'pad-d',
        type: 'PAD',
        name: 'Pad',
        isVisible: true,
        isSuppressed: false,
        sketchId: skD.id,
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };
      const pocketD: PocketFeature = {
        id: 'pocket-d',
        type: 'POCKET',
        name: 'Pocket',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-cut',
        depth: 10,
        isThroughAll: false,
        isReversed: false,
      };
      const skCut: SketchFeature = {
        id: 'sk-cut',
        type: 'SKETCH',
        name: 'Cut Sketch',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: 'plane-front',
        plane: SKETCH_PLANE_FRONT,
        entities: makeRectEntities(5, 5, 15, 15),
        constraints: {},
      };

      engine.recomputeDocument(makeDoc('body-evo', [skD, padD, skCut, pocketD]), oc);
      expect(engine.getLastEvolutionSteps().length).toBeGreaterThanOrEqual(1);
      const trace = engine.queryEvolutionForward('pad-d', 'FACE', 0);
      expect(trace.terminalFeatureId).toBe('pocket-d');
    } finally {
      scope.dispose();
    }
  });
});
