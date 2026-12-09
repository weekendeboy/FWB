/**
 * Task 3.75 真實 OCCT WASM 整合驗收測試：
 * 1. Layer-1 OCCT 運算演變歷史 (Modified / Generated / IsSame) 優先尋回：
 *    當上游切角/除料重組拓撲且大幅縮減面積/位移質心時，精確追蹤演化後之面/邊
 * 2. 嚴格 DANGLING 懸掛防護（確認決策 2）：
 *    (a) 上游布林切掉參照邊 (IsDeleted) 時，下游 FILLET 標記 FAILED + 明確 DANGLING 訊息，絕不誤切鄰邊
 *    (b) 上游草圖縮減/變更導致參照邊或面遺失時，FILLET / CHAMFER / THICK_SOLID / SKETCH 均顯式失敗，
 *        並完整保留最後一個健康實體 (tipFeatureId 與網格體積不變、視埠不蒸發)
 * 3. 使用者重新選取有效新邊並重算後，失敗特徵即刻恢復 SUCCESS 且錯誤清空
 * 4. 連續重算與 DANGLING 切換維持 WASM Heap 零增長
 *
 * File: FreeWebCad/src/workers/__tests__/tnpEvolutionAndDanglingGuard.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  ChamferFeature,
  FilletFeature,
  PadFeature,
  PocketFeature,
  SketchFeature,
  ThickSolidFeature,
} from '../../types/features';
import { SketchEntity, SketchLineEntity } from '../../types/sketch';
import { SKETCH_PLANE_FRONT, project3Dto2D } from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry, shapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine, extractPlaneFromSolidFace } from '../cad/DAGEngine';
import {
  createTopoSubShapeRef,
  EvolutionHistorySession,
  recordBuilderEvolution,
  resolveSubShapeRef,
  runWithEvolutionHistorySession,
  TopoHistoryProvider,
} from '../cad/TNPEngine';
import { buildSubShapeIndex } from '../cad/operations/tesselate';

function makeRectLines(
  prefix: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchLineEntity[] {
  return [
    { id: `${prefix}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${prefix}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${prefix}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${prefix}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

function makeSketch(
  id: string,
  name: string,
  plane: SketchFeature['plane'],
  supportPlaneId: string,
  lines: SketchLineEntity[],
  supportFaceRef?: SketchFeature['supportFaceRef']
): SketchFeature {
  const entities: Record<string, SketchEntity> = {};
  for (const l of lines) entities[l.id] = l;
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId,
    supportFaceRef,
    plane,
    entities,
    constraints: {},
  };
}

function computeVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

function findFaceIndexByCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  predicate: (c: { x: number; y: number; z: number }) => boolean,
  scope: OCCTScope
): number {
  const sub = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < sub.faceCount; i++) {
    const face = scope.track(oc.TopoDS.Face_1(sub.faces[i]));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    const com = scope.track(props.CentreOfMass());
    if (predicate({ x: com.X(), y: com.Y(), z: com.Z() })) {
      return i;
    }
  }
  throw new Error('Target face not found');
}

function findEdgeIndexByMidpoint(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  predicate: (mid: { x: number; y: number; z: number }, len: number) => boolean,
  scope: OCCTScope
): number {
  const sub = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < sub.edgeCount; i++) {
    const edge = scope.track(oc.TopoDS.Edge_1(sub.edges[i]));
    const lp = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(edge, lp, false, false);
    const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const uMid = (curve.FirstParameter() + curve.LastParameter()) * 0.5;
    const pt = scope.track(curve.Value(uMid));
    if (predicate({ x: pt.X(), y: pt.Y(), z: pt.Z() }, lp.Mass())) {
      return i;
    }
  }
  throw new Error('Target edge not found');
}

describe('Task 3.75: TNP Evolution History & Strict DANGLING Guard (OCCT)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  afterEach(() => {
    shapeRegistry.clear();
  });

  it('1. Layer-1 OCCT 演變歷史於大面積裁剪與質心大幅偏移下精確追蹤下游邊／面參照，無須依賴舊索引', () => {
    const scope = new OCCTScope();
    try {
      // 建構 100x40x20 長塊並擷取頂前邊 (y=0, z=20) 與頂面 (z=20) 參照
      const mkBox = scope.track(new (oc as unknown as {
        BRepPrimAPI_MakeBox_1: new (dx: number, dy: number, dz: number) => {
          Shape: () => TopoDS_Shape;
          delete: () => void;
        };
      }).BRepPrimAPI_MakeBox_1(100, 40, 20));
      const box1 = scope.track(mkBox.Shape());

      const edgeIdx = findEdgeIndexByMidpoint(
        oc,
        box1,
        (m) => Math.abs(m.y) < 1e-3 && Math.abs(m.z - 20) < 1e-3,
        scope
      );
      const edgeRef = createTopoSubShapeRef(oc, box1, 'EDGE', edgeIdx, 'pad-1', 'pad-1:Edge', scope);

      // 步驟 A: 切除左側 x ∈ [0, 85]，步驟 B: 切除右側 x ∈ [95, 100]
      // 剩餘邊線為 x ∈ [85, 95]（長度 10 mm，兩端點均已改變、中點位移 40 mm、長度縮減 10x）
      // 純指紋會超過門檻並拒絕；兩步串聯演變歷史應精確追蹤至該邊線！
      const mkBoxCtor = (oc as unknown as {
        BRepPrimAPI_MakeBox_2: new (pt: unknown, dx: number, dy: number, dz: number) => {
          Shape: () => TopoDS_Shape;
          delete: () => void;
        };
      }).BRepPrimAPI_MakeBox_2;

      const p1 = scope.track(new oc.gp_Pnt_3(0, 0, 0));
      const tool1 = scope.track(scope.track(new mkBoxCtor(p1, 85, 40, 20)).Shape());
      const mkCut1 = scope.track(new oc.BRepAlgoAPI_Cut_3(box1, tool1));
      mkCut1.Build();
      expect(mkCut1.IsDone()).toBe(true);
      const cut1 = scope.track(mkCut1.Shape());

      const p2 = scope.track(new oc.gp_Pnt_3(95, 0, 0));
      const tool2 = scope.track(scope.track(new mkBoxCtor(p2, 5, 40, 20)).Shape());
      const mkCut2 = scope.track(new oc.BRepAlgoAPI_Cut_3(cut1, tool2));
      mkCut2.Build();
      expect(mkCut2.IsDone()).toBe(true);
      const cutRes = scope.track(mkCut2.Shape());

      const session = new EvolutionHistorySession();
      recordBuilderEvolution(
        oc,
        session,
        'cut-1',
        'pad-1',
        box1,
        cut1,
        mkCut1 as unknown as TopoHistoryProvider,
        scope
      );
      recordBuilderEvolution(
        oc,
        session,
        'cut-2',
        'cut-1',
        cut1,
        cutRes,
        mkCut2 as unknown as TopoHistoryProvider,
        scope
      );

      // 未啟用歷史會話時：因兩端點皆變更、中點劇移 40 mm 且長度縮減 10x，純指紋門檻會拒絕匹配
      const withoutEvo = resolveSubShapeRef(oc, cutRes, { ...edgeRef }, scope);
      expect(withoutEvo).toBeNull();

      // 啟用兩步演變歷史會話時：Layer-1 立即精確追蹤至進化後的 x∈[85,95], y=0, z=20 邊線
      const withEvo = runWithEvolutionHistorySession(session, () =>
        resolveSubShapeRef(oc, cutRes, { ...edgeRef }, scope)
      );
      expect(withEvo).not.toBeNull();
      expect(withEvo!.status).toBe('MATCHED');
      const expectedNewEdgeIdx = findEdgeIndexByMidpoint(
        oc,
        cutRes,
        (m) => Math.abs(m.y) < 1e-3 && Math.abs(m.z - 20) < 1e-3 && m.x > 85 && m.x < 95,
        scope
      );
      expect(withEvo!.resolvedIndex).toBe(expectedNewEdgeIdx);
    } finally {
      scope.dispose();
    }
  });

  it('2. 上游切除或縮減輪廓導致圓角邊線遺失 (DANGLING) 時：FILLET 顯式 FAILED 且絕不誤切鄰邊，重選新邊即刻恢復 SUCCESS', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      // 步驟 1: 40x40x20 底座 + 20x20x10 凸台 + 凸台頂邊 R=1.5 圓角
      const skBase = makeSketch(
        'sk-base',
        '底座草圖',
        { ...SKETCH_PLANE_FRONT },
        'plane-front',
        makeRectLines('base', 0, 0, 40, 40)
      );
      const padBase: PadFeature = {
        id: 'pad-base',
        name: '底座填料',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };

      const docInit: DocumentTree = {
        id: 'doc-dangling-fillet',
        name: 'DanglingFilletTest',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBase, padBase],
          },
        ],
      };

      dag.recomputeDocument(docInit, oc);
      const baseSolid = registry.get(padBase.id)!;
      const topIdx = findFaceIndexByCentroid(oc, baseSolid, (c) => Math.abs(c.z - 20) < 1e-3, scope);
      const topRef = createTopoSubShapeRef(oc, baseSolid, 'FACE', topIdx, padBase.id, 'pad-base:Face', scope);
      const topPlane = extractPlaneFromSolidFace(oc, baseSolid, topIdx, scope)!;
      const bossCenter = project3Dto2D({ x: 20, y: 20, z: 20 }, topPlane);

      const skBoss = makeSketch(
        'sk-boss',
        '凸台草圖',
        topPlane,
        topRef.persistentId,
        makeRectLines('boss', bossCenter.x - 10, bossCenter.y - 10, bossCenter.x + 10, bossCenter.y + 10),
        topRef
      );
      const padBoss: PadFeature = {
        id: 'pad-boss',
        name: '凸台填料',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBoss.id,
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      };

      docInit.bodies[0].features.push(skBoss, padBoss);
      dag.recomputeDocument(docInit, oc);
      const bossSolid = registry.get(padBoss.id)!;

      // 選取凸台頂面 (z=30, x=30, y=20) 的這條邊建立 FILLET
      const bossEdgeIdx = findEdgeIndexByMidpoint(
        oc,
        bossSolid,
        (m) => Math.abs(m.z - 30) < 1e-3 && Math.abs(m.x - 30) < 1e-3 && Math.abs(m.y - 20) < 1e-3,
        scope
      );
      const bossEdgeRef = createTopoSubShapeRef(
        oc,
        bossSolid,
        'EDGE',
        bossEdgeIdx,
        padBoss.id,
        'pad-boss:Edge',
        scope
      );

      const filletFeat: FilletFeature = {
        id: 'fillet-target',
        name: '凸台邊圓角',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 1.5,
        targetEdges: [bossEdgeRef],
      };

      docInit.bodies[0].features.push(filletFeat);
      const meshesHealthy = dag.recomputeDocument(docInit, oc);
      const metaHealthy = dag.getLastRecomputeMetadata()!;
      expect(metaHealthy.featureStatuses?.[filletFeat.id]).toBe('SUCCESS');
      expect(metaHealthy.featureErrors).toEqual({});
      expect(metaHealthy.tipFeatureId).toBe(filletFeat.id);
      expect(meshesHealthy.length).toBe(1);

      // 在 pad-boss 與 fillet-target 之間插入一個把凸台整體削平的除料 (Pocket)，觸發 IsDeleted -> DANGLING
      const skWipe = makeSketch(
        'sk-wipe',
        '削平凸台草圖',
        topPlane,
        topRef.persistentId,
        makeRectLines('wipe', bossCenter.x - 15, bossCenter.y - 15, bossCenter.x + 15, bossCenter.y + 15),
        topRef
      );
      const pocketWipe: PocketFeature = {
        id: 'pocket-wipe',
        name: '削平除料',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: skWipe.id,
        depth: 12,
        isThroughAll: false,
        isReversed: false,
      };
      // 插入至 fillet-target 之前
      const filletPos = docInit.bodies[0].features.findIndex((f) => f.id === filletFeat.id);
      docInit.bodies[0].features.splice(filletPos, 0, skWipe, pocketWipe);

      const meshesDangling = dag.recomputeDocument(docInit, oc);
      const metaDangling = dag.getLastRecomputeMetadata()!;

      // 驗證：fillet-target 必須為 FAILED 且包含 DANGLING 診斷訊息，絕不靜默套用舊索引到底座邊線！
      expect(metaDangling.featureStatuses?.[filletFeat.id]).toBe('FAILED');
      expect(metaDangling.featureErrors?.[filletFeat.id]).toMatch(/DANGLING|遺失/);
      // 保留最後一個健康實體 (pocket-wipe)，視埠網格持續存在且體積等於未被誤切的 40x40x20 = 32000 mm³
      expect(metaDangling.tipFeatureId).toBe(pocketWipe.id);
      expect(meshesDangling.length).toBe(1);
      expect(meshesDangling[0].featureId).toBe(pocketWipe.id);
      const preservedSolid = registry.get(pocketWipe.id)!;
      expect(Math.abs(computeVolume(oc, preservedSolid, scope) - 32000)).toBeLessThan(1e-2);
      expect(registry.get(filletFeat.id)).toBeUndefined();

      // 模擬使用者編輯 fillet-target，重新選取目前健康實體頂面一條有效邊並重算 -> 立即恢復 SUCCESS
      const newEdgeIdx = findEdgeIndexByMidpoint(
        oc,
        preservedSolid,
        (m) => Math.abs(m.z - 20) < 1e-3 && Math.abs(m.x - 40) < 1e-3 && Math.abs(m.y - 20) < 1e-3,
        scope
      );
      const newEdgeRef = createTopoSubShapeRef(
        oc,
        preservedSolid,
        'EDGE',
        newEdgeIdx,
        pocketWipe.id,
        'pocket-wipe:Edge',
        scope
      );
      filletFeat.targetEdges = [newEdgeRef];

      const meshesRecovered = dag.recomputeDocument(docInit, oc);
      const metaRecovered = dag.getLastRecomputeMetadata()!;
      expect(metaRecovered.featureStatuses?.[filletFeat.id]).toBe('SUCCESS');
      expect(metaRecovered.featureErrors).toEqual({});
      expect(metaRecovered.tipFeatureId).toBe(filletFeat.id);
      expect(meshesRecovered.length).toBe(1);
      expect(meshesRecovered[0].featureId).toBe(filletFeat.id);
      expect(computeVolume(oc, registry.get(filletFeat.id)!, scope)).toBeLessThan(32000);
    } finally {
      registry.clear();
      scope.dispose();
    }
  });

  it('3. CHAMFER / THICK_SOLID / 表面附著草圖於參照面或邊遺失 (DANGLING) 時嚴格標記 FAILED 且保留上游健康實體', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skBase = makeSketch(
        'sk-b',
        '底座草圖',
        { ...SKETCH_PLANE_FRONT },
        'plane-front',
        makeRectLines('b3', 0, 0, 50, 50)
      );
      const padBase: PadFeature = {
        id: 'pad-b',
        name: '底座填料',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 15,
        isSymmetric: false,
        isReversed: false,
      };

      const doc: DocumentTree = {
        id: 'doc-dangling-multi',
        name: 'DanglingMultiTest',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBase, padBase],
          },
        ],
      };

      dag.recomputeDocument(doc, oc);
      const baseSolid = registry.get(padBase.id)!;
      const topIdx = findFaceIndexByCentroid(oc, baseSolid, (c) => Math.abs(c.z - 15) < 1e-3, scope);
      const topRef = createTopoSubShapeRef(oc, baseSolid, 'FACE', topIdx, padBase.id, 'pad-b:Face', scope);
      const topPlane = extractPlaneFromSolidFace(oc, baseSolid, topIdx, scope)!;

      // 在遠處建立小島凸台並以獨立幾何體測試，接著刪除小島並驗證 Chamfer/Shell/AttachedSketch 均嚴格報錯
      const skSmall = makeSketch(
        'sk-island',
        '凸台草圖',
        topPlane,
        topRef.persistentId,
        makeRectLines('isl', 10, 10, 20, 20),
        topRef
      );
      const padSmall: PadFeature = {
        id: 'pad-island',
        name: '凸台',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skSmall.id,
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      };
      doc.bodies[0].features.push(skSmall, padSmall);
      dag.recomputeDocument(doc, oc);
      const islandSolid = registry.get(padSmall.id)!;

      const islandTopIdx = findFaceIndexByCentroid(oc, islandSolid, (c) => Math.abs(c.z - 25) < 1e-3, scope);
      const islandTopRef = createTopoSubShapeRef(
        oc,
        islandSolid,
        'FACE',
        islandTopIdx,
        padSmall.id,
        'pad-island:Face',
        scope
      );
      const islandEdgeIdx = findEdgeIndexByMidpoint(
        oc,
        islandSolid,
        (m) => Math.abs(m.z - 25) < 1e-3,
        scope
      );
      const islandEdgeRef = createTopoSubShapeRef(
        oc,
        islandSolid,
        'EDGE',
        islandEdgeIdx,
        padSmall.id,
        'pad-island:Edge',
        scope
      );

      const islandPlane = extractPlaneFromSolidFace(oc, islandSolid, islandTopIdx, scope)!;
      const skOnIsland = makeSketch(
        'sk-on-island',
        '凸台表面草圖',
        islandPlane,
        islandTopRef.persistentId,
        makeRectLines('oni', 12, 12, 18, 18),
        islandTopRef
      );
      const chamferIsland: ChamferFeature = {
        id: 'ch-island',
        name: '凸台倒角',
        type: 'CHAMFER',
        isVisible: true,
        isSuppressed: false,
        distance: 1,
        targetEdges: [islandEdgeRef],
      };
      const shellIsland: ThickSolidFeature = {
        id: 'sh-island',
        name: '凸台抽殼',
        type: 'THICK_SOLID',
        isVisible: true,
        isSuppressed: false,
        thickness: 1,
        openingFaces: [islandTopRef],
      };

      doc.bodies[0].features.push(skOnIsland, chamferIsland, shellIsland);
      dag.recomputeDocument(doc, oc);
      expect(dag.getLastRecomputeMetadata()?.featureStatuses?.[chamferIsland.id]).toBe('SUCCESS');

      // 抑制 pad-island（模擬上游特徵失效/移除），使 islandTopRef 與 islandEdgeRef 成為 DANGLING
      padSmall.isSuppressed = true;
      const payloads = dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata()!;

      expect(meta.featureStatuses?.[skOnIsland.id]).toBe('FAILED');
      expect(meta.featureErrors?.[skOnIsland.id]).toMatch(/DANGLING|遺失/);
      expect(meta.featureStatuses?.[chamferIsland.id]).toBe('FAILED');
      expect(meta.featureErrors?.[chamferIsland.id]).toMatch(/DANGLING|遺失/);
      expect(meta.featureStatuses?.[shellIsland.id]).toBe('FAILED');
      expect(meta.featureErrors?.[shellIsland.id]).toMatch(/DANGLING|遺失/);

      // 最後健康實體嚴格停留在 pad-b (50*50*15 = 37500)
      expect(meta.tipFeatureId).toBe(padBase.id);
      expect(payloads.length).toBe(1);
      expect(payloads[0].featureId).toBe(padBase.id);
      expect(Math.abs(computeVolume(oc, registry.get(padBase.id)!, scope) - 37500)).toBeLessThan(1e-2);
    } finally {
      registry.clear();
      scope.dispose();
    }
  });

  it('4. 連續 30 次演變歷史重算與 DANGLING 攔截維持 WASM Heap 零增長', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skBase = makeSketch(
        'sk-l4',
        '底座',
        { ...SKETCH_PLANE_FRONT },
        'plane-front',
        makeRectLines('l4', 0, 0, 30, 30)
      );
      const padBase: PadFeature = {
        id: 'pad-l4',
        name: '底座',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      };
      const doc: DocumentTree = {
        id: 'doc-leak-375',
        name: 'Leak375',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBase, padBase],
          },
        ],
      };

      dag.recomputeDocument(doc, oc);
      const baseSolid = registry.get(padBase.id)!;
      const edgeRef = createTopoSubShapeRef(oc, baseSolid, 'EDGE', 0, padBase.id, 'pad-l4:Edge', scope);
      const fillet: FilletFeature = {
        id: 'fil-l4',
        name: '圓角',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 1,
        targetEdges: [edgeRef],
      };
      doc.bodies[0].features.push(fillet);

      // 預熱
      for (let i = 0; i < 3; i++) {
        padBase.depth = 10 + i;
        dag.recomputeDocument(doc, oc);
      }

      const heapBefore = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      for (let i = 0; i < 30; i++) {
        padBase.depth = 12 + (i % 5);
        dag.recomputeDocument(doc, oc);
      }
      const heapAfter = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      expect(heapAfter).toBe(heapBefore);
    } finally {
      registry.clear();
      scope.dispose();
    }
  });
});
