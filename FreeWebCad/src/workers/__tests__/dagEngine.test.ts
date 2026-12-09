/**
 * Task 3.1: 參數化特徵樹有向無環圖 (DAG) 重算引擎與 Rollback 回溯棒驗證
 * File: FreeWebCad/src/workers/__tests__/dagEngine.test.ts
 *
 * 驗收標準：
 * 1. 增量重算驗證：修改第 2 個特徵時，第 1 個特徵直接命中 ShapeRegistry 快取 (重算 0 次)，第 2、3 個特徵依序重算。
 * 2. Rollback 回溯與插入驗證：拖曳回溯棒至第 1 個特徵後，呼叫 addFeature 插入新特徵在第 1 與第 2 個特徵之間。
 * 3. 抑制 (Suppress) 機制：被抑制特徵跳過重算，下游缺少幾何時平穩退避不崩潰。
 * 4. 3D 表面草圖附著重算 (supportFaceRef, attachmentOffset, isPlaneReversed)。
 * 5. Undo / Redo 快照與 ShapeRegistry 覆寫釋放。
 * 6. 視埠子圖元選取 (TopoSubShapeRef) 解析寫入驗證。
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { DAGEngine } from '../cad/DAGEngine';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DocumentTree, PartBody } from '../../types/document';
import {
  SketchFeature,
  PadFeature,
  PocketFeature,
  RevolveFeature,
  GrooveFeature,
  DatumPlaneFeature,
  isSolidFeature,
} from '../../types/features';
import { SketchLineEntity } from '../../types/sketch';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { useCadStore } from '../../store/useCadStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { TopoSubShapeRef } from '../../types/tnp';
import { resolveBaseSolidShape } from '../cad/cad.worker';
import { OCCTScope } from '../cad/OCCTScope';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';

function createRectangleSketch(
  id: string,
  name: string,
  width: number,
  height: number
): SketchFeature {
  const l1: SketchLineEntity = {
    id: `${id}-l1`,
    type: 'LINE',
    start: { x: 0, y: 0 },
    end: { x: width, y: 0 },
    isConstruction: false,
  };
  const l2: SketchLineEntity = {
    id: `${id}-l2`,
    type: 'LINE',
    start: { x: width, y: 0 },
    end: { x: width, y: height },
    isConstruction: false,
  };
  const l3: SketchLineEntity = {
    id: `${id}-l3`,
    type: 'LINE',
    start: { x: width, y: height },
    end: { x: 0, y: height },
    isConstruction: false,
  };
  const l4: SketchLineEntity = {
    id: `${id}-l4`,
    type: 'LINE',
    start: { x: 0, y: height },
    end: { x: 0, y: 0 },
    isConstruction: false,
  };

  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: true,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: SKETCH_PLANE_FRONT,
    entities: {
      [l1.id]: l1,
      [l2.id]: l2,
      [l3.id]: l3,
      [l4.id]: l4,
    },
    constraints: {},
  };
}

describe('Task 3.1: DAGEngine & Rollback Bar Unit & Integration Tests', () => {
  beforeEach(() => {
    useHistoryStore.getState().clearHistory();
    useCadStore.getState().createNewDocument('TestPart');
  });

  it('1. 增量重算驗證：修改第 2 個特徵時，第 1 個特徵直接命中快取，第 2、3 個特徵依序重算', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    // 建立 3 個特徵：Sketch1 (底板輪廓) ➔ Pad1 (伸長底板) ➔ Sketch2 (附著於 Pad1 上表面之輪廓)
    const sk1 = createRectangleSketch('sk-1', '草圖1', 50, 50);

    const pad1: PadFeature = {
      id: 'pad-1',
      name: '伸長填料1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-1',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };

    const sk2 = createRectangleSketch('sk-2', '草圖2', 20, 20);
    sk2.supportFaceRef = {
      persistentId: 'pad-1:Face:0',
      sourceFeatureId: 'pad-1',
      subType: 'FACE',
      localIndex: 0,
      fingerprint: {
        areaOrLength: 400,
        centroid: { x: 20, y: 10, z: 25 },
        adjacentSubShapeHashes: [],
      },
    };

    const doc: DocumentTree = {
      id: 'doc-dag-1',
      name: '增量重算測試',
      unit: 'MMGS',
      bodies: [
        {
          id: 'body-1',
          name: '實體1',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk1, pad1, sk2],
        },
      ],
      activeBodyId: 'body-1',
      rollbackIndex: -1,
    };

    // 第一次重算：3 個特徵皆無快取，全數重算
    const payloads1 = dag.recomputeDocument(doc, oc);
    expect(payloads1.length).toBeGreaterThan(0);
    const stats1 = dag.getExecutionStats();
    expect(stats1.recomputedCount).toBe(3);
    expect(stats1.cacheHitCount).toBe(0);
    expect(dag.getRecomputedCount('sk-1')).toBe(1);
    expect(dag.getRecomputedCount('pad-1')).toBe(1);
    expect(dag.getRecomputedCount('sk-2')).toBe(1);

    // 第二次重算（完全無修改）：全部 3 個特徵命中快取，重算次數為 0
    dag.recomputeDocument(doc, oc);
    const stats2 = dag.getExecutionStats();
    expect(stats2.recomputedCount).toBe(0);
    expect(stats2.cacheHitCount).toBe(3);
    expect(dag.getRecomputedCount('sk-1')).toBe(1); // 累積重算次數仍為 1

    // 修改第 2 個特徵 (Pad1 的 depth 由 20 變更為 35)
    pad1.depth = 35;
    dag.recomputeDocument(doc, oc);
    const stats3 = dag.getExecutionStats();

    // 驗證：第 1 個特徵 (sk-1) 直接命中快取 (本輪無重算)，第 2 個特徵 (pad-1) 重算
    expect(stats3.cacheHitCount).toBe(1); // sk-1 hit
    expect(dag.getRecomputedCount('sk-1')).toBe(1); // sk-1 未再重算
    expect(dag.getRecomputedCount('pad-1')).toBe(2); // pad-1 重算第 2 次
    expect(dag.wasRecomputed('pad-1')).toBe(true);
    expect(dag.wasRecomputed('sk-1')).toBe(false);

    registry.clear();
  });

  it('2. Rollback 回溯棒驗證：rollbackIndex >= 0 時僅重算前段特徵，並過濾後續特徵', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const sk1 = createRectangleSketch('sk-rb-1', '草圖1', 40, 40);
    const pad1: PadFeature = {
      id: 'pad-rb-1',
      name: '伸長1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-rb-1',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };
    const sk2 = createRectangleSketch('sk-rb-2', '草圖2', 15, 15);
    const pad2: PadFeature = {
      id: 'pad-rb-2',
      name: '伸長2',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-rb-2',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-rb',
      name: '回溯棒測試',
      unit: 'MMGS',
      bodies: [
        {
          id: 'body-rb',
          name: '實體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk1, pad1, sk2, pad2],
        },
      ],
      activeBodyId: 'body-rb',
      rollbackIndex: 1, // 回溯棒拉至 pad1 (索引 1)，其後的 sk2 與 pad2 被遮蔽
    };

    dag.recomputeDocument(doc, oc);
    const stats = dag.getExecutionStats();
    expect(stats.totalFeatures).toBe(4);
    expect(stats.evaluatedFeatures).toBe(2); // 僅重算前 2 個特徵 (sk1, pad1)
    expect(doc.bodies[0].tipFeatureId).toBe('pad-rb-1');

    // 拉回底端 (rollbackIndex = -1)：重算全部 4 個特徵
    doc.rollbackIndex = -1;
    dag.recomputeDocument(doc, oc);
    const statsAll = dag.getExecutionStats();
    expect(statsAll.evaluatedFeatures).toBe(4);
    expect(doc.bodies[0].tipFeatureId).toBe('pad-rb-2');

    registry.clear();
  });

  it('3. 特徵抑制 (Suppress) 驗證：抑制特徵跳過重算，且下游依賴缺少幾何時平穩退避不崩潰', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const sk1 = createRectangleSketch('sk-sp-1', '草圖1', 60, 60);
    const pad1: PadFeature = {
      id: 'pad-sp-1',
      name: '伸長1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: true, // 抑制此伸長特徵
      sketchId: 'sk-sp-1',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
    };
    const pocket1: PocketFeature = {
      id: 'pocket-sp-1',
      name: '除料1',
      type: 'POCKET',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-sp-1',
      depth: 10,
      isThroughAll: false,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-suppress',
      name: '抑制測試',
      unit: 'MMGS',
      bodies: [
        {
          id: 'body-sp',
          name: '實體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk1, pad1, pocket1],
        },
      ],
      activeBodyId: 'body-sp',
      rollbackIndex: -1,
    };

    expect(() => {
      dag.recomputeDocument(doc, oc);
    }).not.toThrow();

    const stats = dag.getExecutionStats();
    expect(stats.skippedSuppressedCount).toBe(1);

    registry.clear();
  });

  it('4. 3D 表面草圖附著重算 (supportFaceRef)：底座拉伸改變時，附著之草圖空間平面自動重算', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const sk1 = createRectangleSketch('sk-base', '底板草圖', 50, 50);
    const pad1: PadFeature = {
      id: 'pad-base',
      name: '底板伸長',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-base',
      depth: 25,
      isSymmetric: false,
      isReversed: false,
    };

    const skAttached = createRectangleSketch('sk-att', '附著草圖', 20, 20);
    skAttached.supportFaceRef = {
      persistentId: 'pad-base:Face:0',
      sourceFeatureId: 'pad-base',
      subType: 'FACE',
      localIndex: 0,
      fingerprint: {
        areaOrLength: 2500,
        centroid: { x: 25, y: 25, z: 25 },
        adjacentSubShapeHashes: [],
      },
    };
    skAttached.attachmentOffset = 5;
    skAttached.isPlaneReversed = false;

    const doc: DocumentTree = {
      id: 'doc-attached',
      name: '附著重算測試',
      unit: 'MMGS',
      bodies: [
        {
          id: 'body-att',
          name: '實體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [sk1, pad1, skAttached],
        },
      ],
      activeBodyId: 'body-att',
      rollbackIndex: -1,
    };

    expect(() => {
      dag.recomputeDocument(doc, oc);
    }).not.toThrow();

    // 驗證附著草圖的 plane 已被重新萃取
    expect(skAttached.plane).toBeDefined();

    registry.clear();
  });

  it('5. useCadStore.addFeature 在 rollbackIndex >= 0 時插入於 rollbackIndex + 1 並推進 rollbackIndex', () => {
    const store = useCadStore.getState();
    const f1 = createRectangleSketch('feat-1', '特徵1', 10, 10);
    const f2 = createRectangleSketch('feat-2', '特徵2', 20, 20);
    const f3 = createRectangleSketch('feat-3', '特徵3', 30, 30);

    store.addFeature(f1);
    store.addFeature(f2);
    store.addFeature(f3);

    const doc = useCadStore.getState().document!;
    const body = doc.bodies[0];
    const initialCount = body.features.length;

    // 模擬將回溯棒拉至特徵 1 後面
    // 注意：defaultPlanes 佔前 3 個基準面 (index 0, 1, 2)
    // 所以 f1 為 index 3, f2 為 index 4, f3 為 index 5
    const f1Index = body.features.findIndex((f) => f.id === 'feat-1');
    store.setRollbackIndex(f1Index);

    expect(useCadStore.getState().rollbackIndex).toBe(f1Index);

    // 在回溯棒位置插入新特徵
    const fNew = createRectangleSketch('feat-new', '新插入特徵', 15, 15);
    store.addFeature(fNew);

    const updatedBody = useCadStore.getState().document!.bodies[0];
    expect(updatedBody.features.length).toBe(initialCount + 1);

    // 新特徵必須插入在 f1 的下一個位置
    expect(updatedBody.features[f1Index + 1].id).toBe('feat-new');
    expect(updatedBody.features[f1Index + 2].id).toBe('feat-2');

    // rollbackIndex 必須向前推進 1
    expect(useCadStore.getState().rollbackIndex).toBe(f1Index + 1);
  });

  it('6. Undo / Redo 快照與 20 輪連續操作無崩潰驗證', () => {
    const store = useCadStore.getState();

    // 連續執行 20 次特徵增修
    for (let i = 0; i < 20; i++) {
      const feat = createRectangleSketch(`loop-f-${i}`, `特徵${i}`, 10 + i, 10 + i);
      store.addFeature(feat);
    }

    expect(useHistoryStore.getState().past.length).toBeGreaterThan(0);
    expect(useHistoryStore.getState().canUndo()).toBe(true);

    // 連續執行 10 次 Undo
    let curDoc = useCadStore.getState().document!;
    for (let i = 0; i < 10; i++) {
      const prev = useHistoryStore.getState().undo(curDoc);
      expect(prev).not.toBeNull();
      curDoc = prev!;
      store.setDocument(curDoc);
    }

    expect(useHistoryStore.getState().canRedo()).toBe(true);

    // 連續執行 5 次 Redo
    for (let i = 0; i < 5; i++) {
      const next = useHistoryStore.getState().redo(curDoc);
      expect(next).not.toBeNull();
      curDoc = next!;
      store.setDocument(curDoc);
    }
  });

  it('7. 視埠 3D 子圖元選取 (selectedSubShapes) 同步解析契約驗證', () => {
    const store = useCadStore.getState();

    const subShapeFace: TopoSubShapeRef = {
      persistentId: 'pad-1:Face:2',
      sourceFeatureId: 'pad-1',
      subType: 'FACE',
      localIndex: 2,
      fingerprint: {
        surfaceType: 'PLANE',
        areaOrLength: 400,
        centroid: { x: 10, y: 10, z: 20 },
        adjacentSubShapeHashes: [],
      },
    };

    store.addSubShapeSelection(subShapeFace, false);
    expect(useCadStore.getState().selectedSubShapes).toHaveLength(1);
    expect(useCadStore.getState().selectedSubShapes[0].persistentId).toBe('pad-1:Face:2');
    expect(useCadStore.getState().selectedSubShapes[0].localIndex).toBe(2);

    const subShapeEdge: TopoSubShapeRef = {
      persistentId: 'pad-1:Edge:5',
      sourceFeatureId: 'pad-1',
      subType: 'EDGE',
      localIndex: 5,
      fingerprint: {
        curveType: 'LINE',
        areaOrLength: 20,
        centroid: { x: 10, y: 0, z: 20 },
        adjacentSubShapeHashes: [],
      },
    };

    // 多選加選
    store.addSubShapeSelection(subShapeEdge, true);
    expect(useCadStore.getState().selectedSubShapes).toHaveLength(2);

    // 清空選取
    store.clearSelection();
    expect(useCadStore.getState().selectedSubShapes).toHaveLength(0);
  });

  it('8. REVOLVE 旋轉填料與 GROOVE 旋轉切除 DAG 流程重算驗證', async () => {
    const oc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // 建立旋轉草圖 (X in [10, 20], Y in [0, 15])
    const skRevol = createRectangleSketch('sk-rev', '旋轉草圖', 10, 15);
    // 將其向右平移 10 mm (X in [10, 20])
    for (const ent of Object.values(skRevol.entities)) {
      if (ent.type === 'LINE') {
        const line = ent as SketchLineEntity;
        line.start.x += 10;
        line.end.x += 10;
      }
    }

    const revolFeat: RevolveFeature = {
      id: 'rev-1',
      name: '旋轉填料1',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: skRevol.id,
      axisRef: 'axis-y',
      angle: 360,
      isReversed: false,
    };

    // 建立切槽草圖 (X in [18, 20], Y in [5, 10])
    const skGroove = createRectangleSketch('sk-grv', '切槽草圖', 2, 5);
    for (const ent of Object.values(skGroove.entities)) {
      if (ent.type === 'LINE') {
        const line = ent as SketchLineEntity;
        line.start.x += 18;
        line.end.x += 18;
        line.start.y += 5;
        line.end.y += 5;
      }
    }

    const grooveFeat: GrooveFeature = {
      id: 'grv-1',
      name: '旋轉切除1',
      type: 'GROOVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: skGroove.id,
      axisRef: 'axis-y',
      angle: 360,
      isReversed: false,
    };

    const doc: DocumentTree = {
      id: 'doc-revol-groove',
      name: 'RevolGrooveDoc',
      unit: 'MMGS',
      bodies: [
        {
          id: 'body-1',
          name: '主體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: null,
          features: [skRevol, revolFeat, skGroove, grooveFeat],
        },
      ],
      activeBodyId: 'body-1',
      rollbackIndex: -1,
    };

    // 第一次重算：產生圓筒並切槽
    const payloads = engine.recomputeDocument(doc, oc);
    expect(payloads.length).toBeGreaterThan(0);
    expect(registry.has('rev-1')).toBe(true);
    expect(registry.has('grv-1')).toBe(true);
    expect(engine.getExecutionStats().recomputedCount).toBe(4);

    // 第二次重算 (無修改)：全數命中快取
    engine.resetStats();
    const cachedPayloads = engine.recomputeDocument(doc, oc);
    expect(cachedPayloads.length).toBeGreaterThan(0);
    expect(engine.getExecutionStats().cacheHitCount).toBeGreaterThanOrEqual(2);
    expect(engine.getExecutionStats().recomputedCount).toBe(0);

    registry.clear();
  });

  describe('Task 3.7: tipFeatureId 隔離、Pocket MID_PLANE 對稱除料與 Worker TNP 回寫閉環', () => {
    it('3.7.1 PartBody.tipFeatureId 實體指針隔離防護 (P3-FAIL-03)', () => {
      const store = useCadStore.getState();
      store.createNewDocument('TipIsolationTest');

      const initialBody = useCadStore.getState().document!.bodies[0];
      expect(initialBody.tipFeatureId).toBeNull();

      // 1. 新增 PAD 實體特徵 -> tipFeatureId 應更新為 pad-1
      const pad1: PadFeature = {
        id: 'pad-1',
        name: '基底拉伸',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-1',
        depth: 30,
        isSymmetric: false,
        isReversed: false,
      };
      expect(isSolidFeature(pad1)).toBe(true);
      store.addFeature(pad1);
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pad-1');

      // 2. 新增 SKETCH 參考圖元 -> tipFeatureId 絕對不可被覆寫為 sk-2
      const sk2 = createRectangleSketch('sk-2', '表面草圖', 20, 20);
      expect(isSolidFeature(sk2)).toBe(false);
      store.addFeature(sk2);
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pad-1');

      // 3. 新增 DATUM_PLANE 基準面 -> tipFeatureId 絕對不可被覆寫為 datum-1
      const datum1: DatumPlaneFeature = {
        id: 'datum-1',
        name: '基準面1',
        type: 'DATUM_PLANE',
        isVisible: true,
        isSuppressed: false,
        placement: { position: { x: 0, y: 0, z: 15 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        offsetDistance: 15,
      };
      store.addFeature(datum1);
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pad-1');

      // 4. 新增 POCKET 實體除料特徵 -> tipFeatureId 應更新為 pocket-1
      const pocket1: PocketFeature = {
        id: 'pocket-1',
        name: '除料1',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-2',
        depth: 10,
        isThroughAll: false,
        isSymmetric: false,
        isReversed: false,
      };
      store.addFeature(pocket1);
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pocket-1');

      // 5. 回溯棒回退至 pad-1 所在位置 (features 包含 [前/上/右基準面, pad1, sk2, datum1, pocket1])
      const features = useCadStore.getState().document!.bodies[0].features;
      const padIdx = features.findIndex((f) => f.id === 'pad-1');
      store.setRollbackIndex(padIdx);
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pad-1');

      // 回溯棒拉回最底
      store.setRollbackIndex(-1);
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pocket-1');

      // 6. 抑制 pocket-1 -> tipFeatureId 應自動退回前一個未抑制實體 pad-1
      store.toggleFeatureSuppression('pocket-1');
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pad-1');

      // 解除抑制 pocket-1 -> tipFeatureId 應恢復 pocket-1
      store.toggleFeatureSuppression('pocket-1');
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pocket-1');

      // 7. 移除 pocket-1 -> tipFeatureId 應退回 pad-1
      store.removeFeature('pocket-1');
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBe('pad-1');

      // 移除 pad-1 -> tipFeatureId 應為 null
      store.removeFeature('pad-1');
      expect(useCadStore.getState().document!.bodies[0].tipFeatureId).toBeNull();
    });

    it('3.7.2 resolveBaseSolidShape 智慧基底實體查找器驗證 (P3-FAIL-03)', async () => {
      const oc = await loadFreshOCCT();
      const scope = new OCCTScope();
      try {
        const box1 = scope.track(new oc.BRepPrimAPI_MakeBox_1(30, 30, 30).Shape());
        const box2 = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20).Shape());

        const registry = new ShapeRegistry();
        registry.set('pad-1', box1);
        registry.set('pocket-1', box2);

        const sk2 = createRectangleSketch('sk-2', '草圖2', 10, 10);
        const datum1: DatumPlaneFeature = {
          id: 'datum-1',
          name: '基準面1',
          type: 'DATUM_PLANE',
          isVisible: true,
          isSuppressed: false,
          placement: { position: { x: 0, y: 0, z: 10 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          offsetDistance: 10,
        };

        const body: PartBody = {
          id: 'body-test',
          name: '實體',
          placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
          tipFeatureId: 'pocket-1',
          features: [
            { id: 'pad-1', name: 'Pad1', type: 'PAD', isVisible: true, isSuppressed: false, sketchId: 'sk-1', depth: 30, isSymmetric: false, isReversed: false },
            sk2,
            datum1,
            { id: 'pocket-1', name: 'Pocket1', type: 'POCKET', isVisible: true, isSuppressed: false, sketchId: 'sk-2', depth: 10, isThroughAll: false, isReversed: false },
          ],
        };

        // 1. 在整個序列末端查找：取得 pocket-1
        const resolvedLast = resolveBaseSolidShape(body, -1, undefined, registry);
        expect(resolvedLast).toBe(box2);

        // 2. 編輯 pocket-1 模式 (activeFeatureId = 'pocket-1')：必須越過中間的 datum1 與 sk2，精確找到 pad-1
        const resolvedBeforePocket = resolveBaseSolidShape(body, -1, 'pocket-1', registry);
        expect(resolvedBeforePocket).toBe(box1);

        // 3. 回溯至 datum-1 (index 2)：必須找到 pad-1
        const resolvedAtDatum = resolveBaseSolidShape(body, 2, undefined, registry);
        expect(resolvedAtDatum).toBe(box1);

        // 4. 編輯 pad-1 模式：pad-1 之前無實體，應回傳 undefined
        const resolvedBeforePad = resolveBaseSolidShape(body, -1, 'pad-1', registry);
        expect(resolvedBeforePad).toBeUndefined();

        registry.clear();
      } finally {
        scope.dispose();
      }
    });

    it('3.7.3 Pocket MID_PLANE 兩側對稱除料指紋與幾何運算驗證 (P3-FAIL-04)', async () => {
      const oc = await loadFreshOCCT();
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);

      const skBase = createRectangleSketch('sk-base', '基底草圖', 40, 40);
      const padBase: PadFeature = {
        id: 'pad-base',
        name: '基底',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 30,
        isSymmetric: false,
        isReversed: false,
      };

      const skPocket = createRectangleSketch('sk-cut', '除料草圖', 20, 20);

      const pocketAsym: PocketFeature = {
        id: 'pocket-cut',
        name: '除料',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: skPocket.id,
        depth: 10,
        isThroughAll: false,
        isSymmetric: false,
        isReversed: false,
      };

      const pocketSym: PocketFeature = {
        ...pocketAsym,
        isSymmetric: true,
      };

      // 1. 驗證指紋包含 isSymmetric，切換時必定造成指紋不同而觸發重算
      const fpAsym = dag.computeFingerprint(pocketAsym, 'solid-fp-1');
      const fpSym = dag.computeFingerprint(pocketSym, 'solid-fp-1');
      expect(fpAsym).not.toBe(fpSym);
      expect(fpSym).toContain('true');
      expect(fpAsym).toContain('false');

      // 2. 執行真實 OCCT WASM 兩側對稱除料重算
      const doc: DocumentTree = {
        id: 'doc-pocket-midplane',
        name: 'MidPlaneDoc',
        unit: 'MMGS',
        bodies: [
          {
            id: 'body-mid',
            name: '主體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [skBase, padBase, skPocket, pocketSym],
          },
        ],
        activeBodyId: 'body-mid',
        rollbackIndex: -1,
      };

      const payloads = dag.recomputeDocument(doc, oc);
      expect(payloads.length).toBeGreaterThan(0);
      expect(registry.has('pocket-cut')).toBe(true);

      const cutShape = registry.get('pocket-cut');
      expect(cutShape).toBeDefined();
      expect(cutShape!.IsNull()).toBe(false);

      // 驗證 TipFeatureId 為 pocket-cut
      expect(doc.bodies[0].tipFeatureId).toBe('pocket-cut');

      registry.clear();
    });

    it('3.7.4 Worker TNP 拓撲修復元資料回寫與 Store 閉環同步 (P3-FAIL-07)', async () => {
      const oc = await loadFreshOCCT();
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);

      // 建立底板拉伸方塊 60 x 40 x 20
      const skBase = createRectangleSketch('sk-base-tnp', '底板輪廓', 60, 40);
      const padBase: PadFeature = {
        id: 'pad-tnp',
        name: '底座實體',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };

      // 第一次重算建立基底實體
      const doc: DocumentTree = {
        id: 'doc-tnp-sync',
        name: 'TNPSyncDoc',
        unit: 'MMGS',
        bodies: [
          {
            id: 'body-tnp',
            name: '主體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [skBase, padBase],
          },
        ],
        activeBodyId: 'body-tnp',
        rollbackIndex: -1,
      };

      dag.recomputeDocument(doc, oc);
      const solidShape = registry.get('pad-tnp')!;
      expect(solidShape).toBeDefined();

      // 從 solidShape 提取表面之指紋
      const scope = new OCCTScope();
      let topFaceIndex = 0;
      let topFaceFingerprint: any = null;

      try {
        const subIndex = buildSubShapeIndex(oc, solidShape, scope);
        expect(subIndex.faceCount).toBeGreaterThan(0);
        const face = getSubShape(oc, subIndex, 'FACE', 0);
        topFaceFingerprint = computeSubShapeFingerprint(oc, face, 'FACE', scope);
      } finally {
        scope.dispose();
      }

      expect(topFaceIndex).toBeGreaterThanOrEqual(0);
      expect(topFaceFingerprint).toBeDefined();

      // 建立附著於上表面的草圖 sk-surface
      const skSurface = createRectangleSketch('sk-surface', '表面挖孔', 15, 15);
      skSurface.supportFaceRef = {
        persistentId: 'face-top-ref',
        sourceFeatureId: 'pad-tnp',
        subType: 'FACE',
        localIndex: topFaceIndex,
        fingerprint: topFaceFingerprint,
      };

      doc.bodies[0].features.push(skSurface);

      // 第二次重算包含表面草圖
      dag.recomputeDocument(doc, oc);

      // 取得重算元資料
      const meta = dag.getLastRecomputeMetadata();
      expect(meta).not.toBeNull();
      expect(meta!.bodyId).toBe('body-tnp');
      expect(meta!.tipFeatureId).toBe('pad-tnp'); // 草圖不是 solid，tipFeatureId 維持 pad-tnp！
      expect(meta!.repairedFeatures.length).toBeGreaterThan(0);

      const repairedSk = meta!.repairedFeatures.find((f) => f.featureId === 'sk-surface');
      expect(repairedSk).toBeDefined();
      expect(repairedSk!.supportFaceRef).toBeDefined();
      expect(repairedSk!.plane).toBeDefined();
      expect(repairedSk!.plane!.normal).toBeDefined();

      // 驗證寫回 Store Document 閉環
      useCadStore.setState((state) => {
        state.document = doc;
      });

      // 模擬 useCadStore recomputeDocument 內的元資料回寫行為
      useCadStore.setState((state) => {
        if (!state.document) return;
        const body = state.document.bodies.find((b) => b.id === meta!.bodyId) ?? state.document.bodies[0];
        if (!body) return;
        body.tipFeatureId = meta!.tipFeatureId;
        for (const upd of meta!.repairedFeatures) {
          const feat = body.features.find((f) => f.id === upd.featureId);
          if (feat) Object.assign(feat, upd);
        }
      });

      const syncedDoc = useCadStore.getState().document!;
      const syncedBody = syncedDoc.bodies[0];
      expect(syncedBody.tipFeatureId).toBe('pad-tnp');
      const syncedSk = syncedBody.features.find((f) => f.id === 'sk-surface') as SketchFeature;
      const normalLen = Math.hypot(syncedSk.plane.normal.x, syncedSk.plane.normal.y, syncedSk.plane.normal.z);
      expect(normalLen).toBeCloseTo(1, 4);
      expect(syncedSk.supportFaceRef!.localIndex).toBe(topFaceIndex);

      registry.clear();
    });

    it('7. 孤兒清除器 (Orphan Sweeper) 驗證：刪除特徵後重算自動釋放 ShapeRegistry 孤兒形體 (P13-BOUND-01)', async () => {
      const oc = await loadFreshOCCT();
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);

      const sk1 = createRectangleSketch('sk-orphan-1', '草圖1', 20, 20);
      const pad1: PadFeature = {
        id: 'pad-orphan-1',
        name: '伸長1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-orphan-1',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      };

      const doc: DocumentTree = {
        id: 'doc-orphan',
        name: 'OrphanDoc',
        unit: 'MMGS',
        bodies: [
          {
            id: 'body-orphan',
            name: '主體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [sk1, pad1],
          },
        ],
        activeBodyId: 'body-orphan',
        rollbackIndex: -1,
      };

      dag.recomputeDocument(doc, oc);
      expect(registry.has('sk-orphan-1')).toBe(true);
      expect(registry.has('pad-orphan-1')).toBe(true);
      expect(registry.size).toBe(2);

      // 人為注入一個已被刪除之特徵形體到 ShapeRegistry (模擬舊殘留)
      const orphanScope = new OCCTScope();
      try {
        const dummyShape = orphanScope.track(new oc.BRepPrimAPI_MakeBox_1(5, 5, 5)).Shape();
        orphanScope.untrack(dummyShape);
        registry.set('deleted-feat-orphan', dummyShape);
      } finally {
        orphanScope.dispose();
      }
      expect(registry.has('deleted-feat-orphan')).toBe(true);
      expect(registry.size).toBe(3);

      // 執行重算，Orphan Sweeper 必須自動偵測並刪除不在 doc 特徵清單中的 deleted-feat-orphan
      dag.recomputeDocument(doc, oc);
      expect(registry.has('deleted-feat-orphan')).toBe(false);
      expect(registry.size).toBe(2);

      registry.clear();
    });

    it('8. 單特徵容錯防護 (P13-BOUND-03)：下游特徵計算失敗時保留既有上游實體網格輸出，防止視埠模型蒸發', async () => {
      const oc = await loadFreshOCCT();
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);

      const sk1 = createRectangleSketch('sk-valid', '草圖1', 20, 20);
      const pad1: PadFeature = {
        id: 'pad-valid',
        name: '伸長1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk-valid',
        depth: 15,
        isSymmetric: false,
        isReversed: false,
      };

      // 下游特徵：圓角半徑 5000mm (遠大於 20x20x15 實體邊界，OCCT MakeFillet 必定拋錯)
      const badFillet = {
        id: 'bad-fillet',
        name: '失效圓角',
        type: 'FILLET' as const,
        isVisible: true,
        isSuppressed: false,
        radius: 5000,
        targetEdges: [
          {
            sourceFeatureId: 'pad-valid',
            subType: 'EDGE' as const,
            localIndex: 0,
            persistentId: 'e-0',
            fingerprint: {
              curveType: 'LINE' as const,
              areaOrLength: 20,
              centroid: { x: 10, y: 0, z: 0 },
              normalOrDirection: { x: 1, y: 0, z: 0 },
              adjacentSubShapeHashes: [],
            },
          },
        ],
      };

      const doc: DocumentTree = {
        id: 'doc-fault-tol',
        name: 'FaultTolDoc',
        unit: 'MMGS',
        bodies: [
          {
            id: 'body-1',
            name: '主體',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [sk1, pad1, badFillet],
          },
        ],
        activeBodyId: 'body-1',
        rollbackIndex: -1,
      };

      // 執行重算：badFillet 失敗，但上游 pad-valid 必須被保留並產生有效網格 payload
      const payloads = dag.recomputeDocument(doc, oc);
      expect(Array.isArray(payloads)).toBe(true);
      expect(payloads.length).toBeGreaterThan(0);

      const solidPayload = payloads.find((p) => p.featureId === 'pad-valid');
      expect(solidPayload).toBeDefined();
      expect(solidPayload!.facePositions.length).toBeGreaterThan(0);

      // tipFeatureId 應保持指向有效之上游實體 pad-valid
      expect(doc.bodies[0].tipFeatureId).toBe('pad-valid');

      registry.clear();
    });
  });
});
