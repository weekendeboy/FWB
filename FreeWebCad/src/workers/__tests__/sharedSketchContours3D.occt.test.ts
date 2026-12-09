/**
 * Task 3.92 (P1 Stage 2) 真實 OCCT WASM 整合測試：
 * 共用草圖多輪廓選取接入 3D 特徵管線與 DAG（Pad / Pocket / Revolve / Groove / SurfaceExtrude / Preview / RPC）
 * File: FreeWebCad/src/workers/__tests__/sharedSketchContours3D.occt.test.ts
 */

import { describe, it, expect, afterEach } from 'vitest';
import { loadFreshOCCT, loadRealOCCT } from './helpers/loadRealOCCT';
import { resolveSketchContours2D } from '../../utils/contourResolver2D';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { DAGEngine } from '../cad/DAGEngine';
import { ShapeRegistry, shapeRegistry } from '../cad/ShapeRegistry';
import { OCCTScope } from '../cad/OCCTScope';
import { cadWorkerAPI } from '../cad/cad.worker';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { SketchEntity, SketchLineEntity } from '../../types/sketch';
import type {
  PadFeature,
  PocketFeature,
  RevolveFeature,
  GrooveFeature,
  SketchFeature,
  SurfaceExtrudeFeature,
} from '../../types/features';
import type { DocumentTree } from '../../types/document';

function measureVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return props.Mass();
  } finally {
    scope.dispose();
  }
}

function measureArea(oc: OpenCascadeInstance, shape: TopoDS_Shape): number {
  const scope = new OCCTScope();
  try {
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(shape, props, false, false);
    return props.Mass();
  } finally {
    scope.dispose();
  }
}

function makeBaseDoc(bodyId: string, features: DocumentTree['bodies'][0]['features']): DocumentTree {
  return {
    id: 'doc-shared-contours',
    name: 'SharedContours3DTest',
    unit: 'MMGS',
    activeBodyId: bodyId,
    rollbackIndex: -1,
    bodies: [
      {
        id: bodyId,
        name: 'Body 1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

function buildSharedTGridEntities(): Record<string, SketchEntity> {
  // 20x10 外框 [0..20, 0..10]，中間 x=10 隔牆一分為二，外加一條懸掛毛刺 [20,5]->[26,5]
  const ents: SketchLineEntity[] = [
    { id: 'bottom', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
    { id: 'right', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 10 }, isConstruction: false },
    { id: 'top', type: 'LINE', start: { x: 20, y: 10 }, end: { x: 0, y: 10 }, isConstruction: false },
    { id: 'left', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false },
    { id: 'mid-wall', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 }, isConstruction: false },
    { id: 'whisker', type: 'LINE', start: { x: 20, y: 5 }, end: { x: 26, y: 5 }, isConstruction: false },
  ];
  return Object.fromEntries(ents.map((e) => [e.id, e]));
}

const activeRegistries: ShapeRegistry[] = [];

afterEach(async () => {
  for (const reg of activeRegistries) {
    reg.clear();
  }
  activeRegistries.length = 0;
  await cadWorkerAPI.disposeAll();
});

describe('Task 3.92: 共用草圖多輪廓選取接入 3D 特徵與 DAG 管線 (OCCT)', () => {
  it('1. 同一張 T 型交叉+毛刺草圖共用於兩次 Pad 與後續 Pocket，體積精確符合解析值', async () => {
    const oc = await loadFreshOCCT();
    const entities = buildSharedTGridEntities();
    const { regions, diagnostics } = resolveSketchContours2D(entities);

    expect(diagnostics.danglingEntityIds).toContain('whisker');
    expect(regions).toHaveLength(2);
    const leftRegion = regions.find((r) => r.interiorPoint.x < 10)!;
    const rightRegion = regions.find((r) => r.interiorPoint.x > 10)!;
    expect(leftRegion).toBeDefined();
    expect(rightRegion).toBeDefined();
    expect(leftRegion.area).toBeCloseTo(100, 3);
    expect(rightRegion.area).toBeCloseTo(100, 3);

    const sk1: SketchFeature = {
      id: 'sk-shared',
      type: 'SKETCH',
      name: 'Shared Sketch',
      isSuppressed: false,
      isVisible: true,
      supportPlaneId: 'Front',
      plane: SKETCH_PLANE_FRONT,
      entities,
      constraints: {},
    };
    const padLeft: PadFeature = {
      id: 'pad-left',
      type: 'PAD',
      name: 'Pad Left',
      isSuppressed: false,
      isVisible: true,
      sketchId: sk1.id,
      depth: 10,
      isSymmetric: false,
      isReversed: false,
      selectedContourIds: [leftRegion.id],
    };
    const padRight: PadFeature = {
      id: 'pad-right',
      type: 'PAD',
      name: 'Pad Right',
      isSuppressed: false,
      isVisible: true,
      sketchId: sk1.id,
      depth: 20,
      isSymmetric: false,
      isReversed: false,
      selectedContourIds: [rightRegion.id],
    };
    const pocketRight: PocketFeature = {
      id: 'pocket-right',
      type: 'POCKET',
      name: 'Pocket Right Step',
      isSuppressed: false,
      isVisible: true,
      sketchId: sk1.id,
      depth: 5,
      isThroughAll: false,
      isReversed: false,
      selectedContourIds: [rightRegion.id],
    };

    const registry = new ShapeRegistry();
    activeRegistries.push(registry);
    const engine = new DAGEngine(registry);
    const doc = makeBaseDoc('body-1', [sk1, padLeft, padRight, pocketRight]);

    const payloads = engine.recomputeDocument(doc, oc);
    expect(payloads.length).toBeGreaterThanOrEqual(1);
    const meta = engine.getLastRecomputeMetadata();
    expect(meta?.featureErrors ?? {}).toEqual({});
    expect(meta?.tipFeatureId).toBe('pocket-right');

    // 左塊 10*10*10 = 1000，右塊 10*10*20 = 2000，扣除右塊 10*10*5 = 500 => 總體積 2500 mm³
    const padLeftSolid = registry.get('pad-left')!;
    const padRightSolid = registry.get('pad-right')!;
    const finalSolid = registry.get('pocket-right')!;
    expect(measureVolume(oc, padLeftSolid)).toBeCloseTo(1000, 2);
    expect(measureVolume(oc, padRightSolid)).toBeCloseTo(3000, 2);
    expect(measureVolume(oc, finalSolid)).toBeCloseTo(2500, 2);
  });

  it('2. 弦割圓共用草圖選取子區域執行 360° Revolve 與局部 Groove 除料，精確符合 Pappus 體積公式', async () => {
    const oc = await loadFreshOCCT();
    // 圓心 (15, 0), R = 5；由 x = 15 弦線分割為左半圓 [10..15] 與右半圓 [15..20]；旋轉軸為 Y 軸 (x = 0)
    const entities: Record<string, SketchEntity> = {
      circle: { id: 'circle', type: 'CIRCLE', center: { x: 15, y: 0 }, radius: 5, isConstruction: false },
      chord: { id: 'chord', type: 'LINE', start: { x: 15, y: -8 }, end: { x: 15, y: 8 }, isConstruction: false },
      axis: { id: 'axis', type: 'LINE', start: { x: 0, y: -12 }, end: { x: 0, y: 12 }, isConstruction: true },
    };

    const { regions } = resolveSketchContours2D(entities);
    expect(regions).toHaveLength(2);
    const leftHalf = regions.find((r) => r.interiorPoint.x < 15)!;
    const rightHalf = regions.find((r) => r.interiorPoint.x > 15)!;
    expect(leftHalf).toBeDefined();
    expect(rightHalf).toBeDefined();

    // 先以全圓 [leftHalf, rightHalf] Revolve 360° => 環面體積 2*pi*15 * pi*5^2 = 750 * pi^2
    // 再對同一張草圖選取 rightHalf 執行 360° Groove => 剩餘左半圓環體積 pi^2 * 5^2 * 15 - (4/3) * pi * 5^3
    const skRev: SketchFeature = {
      id: 'sk-chord',
      type: 'SKETCH',
      name: 'Chord Circle Sketch',
      isSuppressed: false,
      isVisible: true,
      supportPlaneId: 'Front',
      plane: SKETCH_PLANE_FRONT,
      entities,
      constraints: {},
    };
    const revFull: RevolveFeature = {
      id: 'rev-full',
      type: 'REVOLVE',
      name: 'Revolve Torus',
      isSuppressed: false,
      isVisible: true,
      sketchId: skRev.id,
      axisRef: 'axis',
      angle: 360,
      isReversed: false,
      selectedContourIds: [leftHalf.id, rightHalf.id],
    };
    const grooveRightHalf: GrooveFeature = {
      id: 'grv-right',
      type: 'GROOVE',
      name: 'Groove Right Half',
      isSuppressed: false,
      isVisible: true,
      sketchId: skRev.id,
      axisRef: 'axis',
      angle: 360,
      isReversed: false,
      selectedContourIds: [rightHalf.id],
    };

    const registry = new ShapeRegistry();
    activeRegistries.push(registry);
    const engine = new DAGEngine(registry);
    const doc = makeBaseDoc('body-rev', [skRev, revFull, grooveRightHalf]);

    engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata();
    expect(meta?.featureErrors ?? {}).toEqual({});

    const r = 5;
    const expectedFullVol = 2 * Math.PI * 15 * (Math.PI * r * r);
    const expectedLeftHalfVol = Math.PI * Math.PI * r * r * 15 - (4 / 3) * Math.PI * r * r * r;

    expect(measureVolume(oc, registry.get('rev-full')!)).toBeCloseTo(expectedFullVol, 1);
    expect(measureVolume(oc, registry.get('grv-right')!)).toBeCloseTo(expectedLeftHalfVol, 1);
  });

  it('3. Bullseye 同心三環分離與 selectedContours interiorPoint 拓撲後備追蹤 + SurfaceExtrude 支援', async () => {
    const oc = await loadFreshOCCT();
    const entities: Record<string, SketchEntity> = {
      cOuter: { id: 'cOuter', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 20, isConstruction: false },
      cMid: { id: 'cMid', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 10, isConstruction: false },
      cInner: { id: 'cInner', type: 'CIRCLE', center: { x: 0, y: 0 }, radius: 4, isConstruction: false },
    };

    const { regions } = resolveSketchContours2D(entities);
    expect(regions).toHaveLength(2);
    const annulus = regions.find((r) => r.depth === 0)!;
    const island = regions.find((r) => r.depth === 2)!;
    expect(annulus.area).toBeCloseTo(Math.PI * (400 - 100), 2);
    expect(island.area).toBeCloseTo(Math.PI * 16, 2);

    const skBullseye: SketchFeature = {
      id: 'sk-bullseye',
      type: 'SKETCH',
      name: 'Bullseye Sketch',
      isSuppressed: false,
      isVisible: true,
      supportPlaneId: 'Front',
      plane: SKETCH_PLANE_FRONT,
      entities,
      constraints: {},
    };
    const padAnnulusByPoint: PadFeature = {
      id: 'pad-annulus',
      type: 'PAD',
      name: 'Pad Annulus',
      isSuppressed: false,
      isVisible: true,
      sketchId: skBullseye.id,
      depth: 5,
      isSymmetric: false,
      isReversed: false,
      // 故意使用失效 ID 測試 interiorPoint 後備精準匹配外環
      selectedContours: {
        sketchId: skBullseye.id,
        regions: [{ ...annulus, id: 'stale-region-id', interiorPoint: { x: 15, y: 0 } }],
      },
    };
    const padIsland: PadFeature = {
      id: 'pad-island',
      type: 'PAD',
      name: 'Pad Island',
      isSuppressed: false,
      isVisible: true,
      sketchId: skBullseye.id,
      depth: 12,
      isSymmetric: false,
      isReversed: false,
      selectedContourIds: [island.id],
    };
    const surfIsland: SurfaceExtrudeFeature = {
      id: 'surf-island',
      type: 'SURFACE_EXTRUDE',
      name: 'Surface Island',
      isSuppressed: false,
      isVisible: true,
      sketchId: skBullseye.id,
      depth: 10,
      selectedContourIds: [island.id],
    };

    const registry = new ShapeRegistry();
    activeRegistries.push(registry);
    const engine = new DAGEngine(registry);
    const doc = makeBaseDoc('body-bullseye', [skBullseye, padAnnulusByPoint, padIsland, surfIsland]);

    engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata();
    expect(meta?.featureErrors ?? {}).toEqual({});

    const expectedAnnulusVol = Math.PI * (400 - 100) * 5;
    const expectedIslandVol = Math.PI * 16 * 12;
    expect(measureVolume(oc, registry.get('pad-annulus')!)).toBeCloseTo(expectedAnnulusVol, 1);
    expect(measureVolume(oc, registry.get('pad-island')!)).toBeCloseTo(
      expectedAnnulusVol + expectedIslandVol,
      1
    );
    // 半徑 4 的外環拉伸 10 mm 側面面積 = 2 * pi * 4 * 10 = 80*pi
    expect(measureArea(oc, registry.get('surf-island')!)).toBeCloseTo(2 * Math.PI * 4 * 10, 1);
  });

  it('4. DAG 指紋切換防護與 Bridge/Worker RPC：僅重算受影響特徵、不損耗上游、OCCTScope 零洩漏', async () => {
    const oc = await loadRealOCCT();
    const entities = buildSharedTGridEntities();
    const { regions } = resolveSketchContours2D(entities);
    const leftRegion = regions.find((r) => r.interiorPoint.x < 10)!;
    const rightRegion = regions.find((r) => r.interiorPoint.x > 10)!;

    // 驗證 makeWireFaces 橋接：帶 options 直接選單一輪廓；無 options 的 T-junction 亦能透明橋接產出 2 面
    const scope = new OCCTScope();
    try {
      const bridgedAll = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(bridgedAll).toHaveLength(2);
      const bridgedLeft = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope, {
        selectedContourIds: [leftRegion.id],
      });
      expect(bridgedLeft).toHaveLength(1);
    } finally {
      scope.dispose();
    }

    const sk1: SketchFeature = {
      id: 'sk-dag',
      type: 'SKETCH',
      name: 'Shared Sketch',
      isSuppressed: false,
      isVisible: true,
      supportPlaneId: 'Front',
      plane: SKETCH_PLANE_FRONT,
      entities,
      constraints: {},
    };
    const pad1: PadFeature = {
      id: 'pad-1',
      type: 'PAD',
      name: 'Pad Left',
      isSuppressed: false,
      isVisible: true,
      sketchId: sk1.id,
      depth: 10,
      isSymmetric: false,
      isReversed: false,
      selectedContourIds: [leftRegion.id],
    };
    const pad2: PadFeature = {
      id: 'pad-2',
      type: 'PAD',
      name: 'Pad Second',
      isSuppressed: false,
      isVisible: true,
      sketchId: sk1.id,
      depth: 15,
      isSymmetric: false,
      isReversed: false,
      selectedContourIds: [rightRegion.id],
    };

    const registry = new ShapeRegistry();
    activeRegistries.push(registry);
    const engine = new DAGEngine(registry);
    const doc1 = makeBaseDoc('body-dag', [sk1, pad1, pad2]);

    engine.recomputeDocument(doc1, oc);
    expect(engine.wasRecomputed('sk-dag')).toBe(true);
    expect(engine.wasRecomputed('pad-1')).toBe(true);
    expect(engine.wasRecomputed('pad-2')).toBe(true);
    expect(measureVolume(oc, registry.get('pad-2')!)).toBeCloseTo(1000 + 1500, 2);

    // 變更 pad2 選取的輪廓 (改為選雙格並伸長 -> 體積變化；草圖與 pad1 不重算)
    const pad2Updated: PadFeature = {
      ...pad2,
      selectedContourIds: [leftRegion.id, rightRegion.id],
      depth: 20,
    };
    const doc2 = makeBaseDoc('body-dag', [sk1, pad1, pad2Updated]);
    engine.recomputeDocument(doc2, oc);

    expect(engine.wasRecomputed('sk-dag')).toBe(false);
    expect(engine.wasRecomputed('pad-1')).toBe(false);
    expect(engine.wasRecomputed('pad-2')).toBe(true);
    // 左 10*10*20 (含原 10*10*10) + 右 10*10*20 => 總體積 4000 mm³
    expect(measureVolume(oc, registry.get('pad-2')!)).toBeCloseTo(4000, 2);

    // 驗證 cadWorkerAPI.recomputeDocument + resolveSketchContours + generateFeaturePreview
    await cadWorkerAPI.recomputeDocument(doc1);
    const rpcRes = await cadWorkerAPI.resolveSketchContours('sk-dag');
    expect(rpcRes.regions).toHaveLength(2);
    const directRpcRes = await cadWorkerAPI.resolveSketchContours(entities);
    expect(directRpcRes.regions).toHaveLength(2);

    const previewPayload = await cadWorkerAPI.generateFeaturePreview(doc1, {
      ...pad2,
      selectedContourIds: [rightRegion.id],
      depth: 12,
    });
    expect(previewPayload).not.toBeNull();
    expect(previewPayload!.facePositions.length).toBeGreaterThan(0);

    // 驗證 ShapeRegistry 清空無洩漏
    expect(shapeRegistry.get('sk-dag')).toBeDefined();
    await cadWorkerAPI.disposeAll();
    expect(shapeRegistry.get('sk-dag')).toBeUndefined();
  });
});
