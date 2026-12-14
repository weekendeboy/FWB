/**
 * Task 3.84 無頭 OpenCASCADE WASM 驗收測試：
 * 全實體特徵作用域擴充 (HOLE / REVOLVE / GROOVE / SWEEP / LOFT / RIB / PATTERN / MIRRORED / FILLET)
 * 與 CAD Worker 零拷貝單體 STEP / Binary STL 匯出 RPC (getSolidCatalog / exportSolidSTEP / exportSolidSTL)
 *
 * File: FreeWebCad/src/workers/__tests__/solidScopeExpansion.occt.test.ts
 * 執行：npm run test:occt -- src/workers/__tests__/solidScopeExpansion.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { cadWorkerAPI } from '../cad/cad.worker';
import { readStepStream } from '../cad/io/stepReader';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import type { DocumentTree } from '../../types/document';
import type {
  CircularPatternFeature,
  FeatureNode,
  FilletFeature,
  GrooveFeature,
  HoleFeature,
  LinearPatternFeature,
  LoftFeature,
  MirroredFeature,
  PadFeature,
  RevolveFeature,
  RibFeature,
  SketchFeature,
  SweepFeature,
} from '../../types/features';
import type { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

const TOP_XY_PLANE: SketchPlaneDefinition = {
  id: 'plane-xy',
  name: 'XY Plane',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

const XZ_PLANE: SketchPlaneDefinition = {
  id: 'plane-xz',
  name: 'XZ Plane',
  origin: { x: 0, y: 10, z: 0 },
  normal: { x: 0, y: 1, z: 0 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 0, z: 1 },
};

function makeZPlane(id: string, z: number): SketchPlaneDefinition {
  return {
    id,
    name: id,
    origin: { x: 0, y: 0, z },
    normal: { x: 0, y: 0, z: 1 },
    xDir: { x: 1, y: 0, z: 0 },
    yDir: { x: 0, y: 1, z: 0 },
  };
}

function makeXPlane(id: string, x: number): SketchPlaneDefinition {
  return {
    id,
    name: id,
    type: 'DATUM',
    origin: { x, y: 10, z: 10 },
    normal: { x: 1, y: 0, z: 0 },
    xDir: { x: 0, y: 1, z: 0 },
    yDir: { x: 0, y: 0, z: 1 },
  } as SketchPlaneDefinition;
}

function makeRectEntities(
  prefix: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Record<string, SketchEntity> {
  return {
    [`${prefix}_l1`]: {
      id: `${prefix}_l1`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x0, y: y0 },
      end: { x: x1, y: y0 },
    },
    [`${prefix}_l2`]: {
      id: `${prefix}_l2`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x1, y: y0 },
      end: { x: x1, y: y1 },
    },
    [`${prefix}_l3`]: {
      id: `${prefix}_l3`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x1, y: y1 },
      end: { x: x0, y: y1 },
    },
    [`${prefix}_l4`]: {
      id: `${prefix}_l4`,
      type: 'LINE',
      isConstruction: false,
      start: { x: x0, y: y1 },
      end: { x: x0, y: y0 },
    },
  };
}

function makeRectSketch(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  plane: SketchPlaneDefinition = TOP_XY_PLANE
): SketchFeature {
  return {
    id,
    name: id,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: plane.id,
    plane,
    entities: makeRectEntities(id, x0, y0, x1, y1),
    constraints: {},
  };
}

function makeDoc(features: FeatureNode[]): DocumentTree {
  return {
    id: 'doc-task384',
    name: 'Task 3.84 Scope Expansion',
    unit: 'MMGS',
    activeBodyId: 'body-1',
    rollbackIndex: -1,
    bodies: [
      {
        id: 'body-1',
        name: 'Body 1',
        placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
        tipFeatureId: null,
        features,
      },
    ],
  };
}

function measureShapeVolume(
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
  return Math.abs(props.Mass());
}

function countShapeFaces(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  let count = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    count++;
    exp.Next();
  }
  return count;
}

function inspectBinarySTL(buffer: ArrayBuffer): {
  triCount: number;
  signedVolume: number;
  minNormalDot: number;
} {
  expect(buffer.byteLength).toBeGreaterThanOrEqual(84);
  const view = new DataView(buffer);
  const triCount = view.getUint32(80, true);
  expect(buffer.byteLength).toBe(84 + triCount * 50);

  let signedVol6 = 0;
  let minNormalDot = 1;
  let offset = 84;

  for (let i = 0; i < triCount; i++) {
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);

    const v1x = view.getFloat32(offset + 12, true);
    const v1y = view.getFloat32(offset + 16, true);
    const v1z = view.getFloat32(offset + 20, true);

    const v2x = view.getFloat32(offset + 24, true);
    const v2y = view.getFloat32(offset + 28, true);
    const v2z = view.getFloat32(offset + 32, true);

    const v3x = view.getFloat32(offset + 36, true);
    const v3y = view.getFloat32(offset + 40, true);
    const v3z = view.getFloat32(offset + 44, true);

    const cx = v2y * v3z - v2z * v3y;
    const cy = v2z * v3x - v2x * v3z;
    const cz = v2x * v3y - v2y * v3x;
    signedVol6 += v1x * cx + v1y * cy + v1z * cz;

    const ax = v2x - v1x;
    const ay = v2y - v1y;
    const az = v2z - v1z;
    const bx = v3x - v1x;
    const by = v3y - v1y;
    const bz = v3z - v1z;
    const fx = ay * bz - az * by;
    const fy = az * bx - ax * bz;
    const fz = ax * by - ay * bx;
    const fLen = Math.hypot(fx, fy, fz);
    if (fLen > 1e-7) {
      const dot = (nx * fx + ny * fy + nz * fz) / fLen;
      if (dot < minNormalDot) minNormalDot = dot;
    }

    offset += 50;
  }

  return {
    triCount,
    signedVolume: signedVol6 / 6,
    minNormalDot,
  };
}

function makeDualCoplanarPads(): FeatureNode[] {
  const padA: PadFeature = {
    id: 'pad_a',
    name: 'Pad A',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk_a',
    depth: 10,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: true,
  };
  const padB: PadFeature = {
    id: 'pad_b',
    name: 'Pad B',
    type: 'PAD',
    isVisible: true,
    isSuppressed: false,
    sketchId: 'sk_b',
    depth: 10,
    isSymmetric: false,
    isReversed: false,
    mergeSolids: false,
  };
  return [
    makeRectSketch('sk_a', 0, 0, 20, 20),
    padA,
    makeRectSketch('sk_b', 20, 0, 40, 20),
    padB,
  ];
}

describe('Task 3.84: 全實體 Feature Scope 擴充與單體匯出 RPC 無頭 OCCT 驗收', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('T1: HOLE 與 LINEAR_PATTERN / CIRCULAR_PATTERN / MIRRORED 之 SELECTED_BODIES 嚴格單體隔離', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    const holeA: HoleFeature = {
      id: 'hole_a',
      name: 'Hole A',
      type: 'HOLE',
      isVisible: true,
      isSuppressed: false,
      placementPoints: [{ point: { x: 15, y: 10, z: 10 }, normal: { x: 0, y: 0, z: 1 } }],
      holeCutType: 'NONE',
      threadStandard: 'NONE',
      diameter: 4,
      depthType: 'THROUGH_ALL',
      depth: 10,
      drillPoint: 'FLAT',
      drillPointAngle: 118,
      threaded: false,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_a'],
    };

    // 線性陣列沿 +X 間距 12mm (x=15 -> x=27)，第二孔位直接重疊 pad_b ([20,40])，
    // 因 SELECTED_BODIES 指定 ['pad_a']，絕不可誤切到 pad_b
    const lpHoles: LinearPatternFeature = {
      id: 'lp_holes',
      name: 'Pattern Holes',
      type: 'LINEAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['hole_a'],
      direction: { x: 1, y: 0, z: 0 },
      count: 2,
      spacing: 12,
      mergeSolids: true,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_a'],
    };

    // 在 pad_b 上建立獨立凸台並對其執行環狀陣列與鏡射，同時指定 scopeMode
    const cpBossSk = makeRectSketch('sk_boss_b', 24, 4, 28, 8, makeZPlane('pl_z10', 10));
    const cpBoss: PadFeature = {
      id: 'pad_boss_b',
      name: 'Boss B',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_boss_b',
      depth: 4,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: true,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_b'],
    };
    const cpBossPat: CircularPatternFeature = {
      id: 'cp_boss_b',
      name: 'Circular Boss B',
      type: 'CIRCULAR_PATTERN',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['pad_boss_b'],
      axisRef: 'axis-z-30',
      count: 2,
      totalAngle: 180,
      isEqualSpacing: false,
      mergeSolids: true,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_b'],
    };

    const datumAxisZ30: FeatureNode = {
      id: 'axis-z-30',
      name: 'Axis Z@30',
      type: 'DATUM_LINE',
      isVisible: false,
      isSuppressed: false,
      mode: 'TWO_POINTS',
      pointRef1: { x: 30, y: 10, z: 0 },
      pointRef2: { x: 30, y: 10, z: 10 },
      origin: { x: 30, y: 10, z: 0 },
      direction: { x: 0, y: 0, z: 1 },
    };

    const mirPlaneX50: FeatureNode = {
      id: 'plane-x50',
      name: 'Mirror Plane X=50',
      type: 'DATUM_PLANE',
      isVisible: false,
      isSuppressed: false,
      referenceMode: 'OFFSET',
      offsetDistance: 50,
      isReversed: false,
      placement: {
        position: { x: 50, y: 0, z: 0 },
        rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
      },
    };

    const mirrorB: MirroredFeature = {
      id: 'mirror_b',
      name: 'Mirror Pad B',
      type: 'MIRRORED',
      isVisible: true,
      isSuppressed: false,
      sourceFeatureIds: ['pad_b'],
      mirrorPlaneRef: 'plane-x50',
      mergeSolids: false,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_b'],
    };

    const doc = makeDoc([
      ...makeDualCoplanarPads(),
      datumAxisZ30,
      mirPlaneX50,
      holeA,
      lpHoles,
      cpBossSk,
      cpBoss,
      cpBossPat,
      mirrorB,
    ]);

    engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata()!;
    expect(meta.featureStatuses?.['hole_a']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['lp_holes']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['cp_boss_b']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['mirror_b']).toBe('SUCCESS');

    const catalog = meta.solidCatalog?.['body-1'] ?? [];
    expect(catalog.length).toBe(3);

    const recA = catalog.find((c) => c.solidKey === 'pad_a')!;
    const recB = catalog.find((c) => c.solidKey === 'pad_b')!;
    const recMir = catalog.find((c) => c.solidKey === 'mirror_b')!;
    expect(recA).toBeDefined();
    expect(recB).toBeDefined();
    expect(recMir).toBeDefined();

    // pad_a 僅被第一孔 (x=15) 貫穿 (x=27 越界不切到 pad_b)：4000 - pi*2^2*10 ≈ 3874.336 mm^3
    const expectedVolA = 4000 - Math.PI * 4 * 10;
    expect(Math.abs(recA.volume - expectedVolA)).toBeLessThan(0.2);

    // pad_b 含有兩塊 boss (4*4*4*2 = 128)，總體積應為 4128 且完全不受 lp_holes 跨界孔損害
    expect(Math.abs(recB.volume - 4128)).toBeLessThan(0.5);

    // 修改 scopeMode 應精準觸發 fingerprint 失效重算
    engine.recomputeDocument(doc, oc);
    expect(engine.wasRecomputed('hole_a')).toBe(false);
    expect(engine.wasRecomputed('lp_holes')).toBe(false);

    holeA.scopeMode = 'ALL_BODIES';
    engine.recomputeDocument(doc, oc);
    expect(engine.wasRecomputed('pad_a')).toBe(false);
    expect(engine.wasRecomputed('hole_a')).toBe(true);

    registry.clear();
    engine.clearFingerprints();
  });

  it('T2: REVOLVE 橋接 N->1 吸收轉址回報與 GROOVE 指定舊鍵自動轉址切割', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // 旋轉橋接塊：在 z=10 上方沿 X 軸旋轉，涵蓋 x=[15, 30] 橫跨並聯集 pad_a 與 pad_b，觸發 N->1 吸收 (pad_b -> pad_a)
    const skRev: SketchFeature = {
      id: 'sk_rev',
      name: 'Rev Bridge Sketch',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: XZ_PLANE.id,
      plane: XZ_PLANE,
      entities: {
        ...makeRectEntities('rev', 15, 11, 30, 16),
      },
      constraints: {},
    };
    const datumAxisRev: FeatureNode = {
      id: 'axis-rev-x',
      name: 'Axis X@10',
      type: 'DATUM_LINE',
      isVisible: false,
      isSuppressed: false,
      mode: 'TWO_POINTS',
      pointRef1: { x: 0, y: 10, z: 10 },
      pointRef2: { x: 10, y: 10, z: 10 },
      origin: { x: 0, y: 10, z: 10 },
      direction: { x: 1, y: 0, z: 0 },
    };

    const revBridge: RevolveFeature = {
      id: 'rev_bridge',
      name: 'Revolve Bridge',
      type: 'REVOLVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_rev',
      axisRef: 'axis-rev-x',
      angle: 180,
      isReversed: false,
      mergeSolids: true,
      scopeMode: 'AUTO_SELECTED',
    };

    // 下游 GROOVE 仍舊指定吸收前的 ['pad_b']，執行器必須追蹤吸收鏈轉址至 ['pad_a'] 並透過 repairedFeatures 回報
    const skGrv: SketchFeature = {
      id: 'sk_grv',
      name: 'Groove Sketch',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: XZ_PLANE.id,
      plane: XZ_PLANE,
      entities: {
        ...makeRectEntities('grv', 32, 5, 38, 9),
      },
      constraints: {},
    };
    const datumAxisGrv: FeatureNode = {
      id: 'axis-grv-x',
      name: 'Axis Grv',
      type: 'DATUM_LINE',
      isVisible: false,
      isSuppressed: false,
      mode: 'TWO_POINTS',
      pointRef1: { x: 0, y: 10, z: 10 },
      pointRef2: { x: 10, y: 10, z: 10 },
      origin: { x: 0, y: 10, z: 10 },
      direction: { x: 1, y: 0, z: 0 },
    };
    const grooveCut: GrooveFeature = {
      id: 'grv_cut',
      name: 'Groove Cut',
      type: 'GROOVE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_grv',
      axisRef: 'axis-grv-x',
      angle: 90,
      isReversed: false,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_b'],
    };

    const doc = makeDoc([
      ...makeDualCoplanarPads(),
      datumAxisRev,
      skRev,
      revBridge,
      datumAxisGrv,
      skGrv,
      grooveCut,
    ]);

    engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata()!;
    expect(meta.featureStatuses?.['rev_bridge']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['grv_cut']).toBe('SUCCESS');

    const catalog = meta.solidCatalog?.['body-1'] ?? [];
    expect(catalog.length).toBe(1);
    expect(catalog[0].solidKey).toBe('pad_a');

    const grvRepair = meta.repairedFeatures.find((r) => r.featureId === 'grv_cut');
    expect(grvRepair).toBeDefined();
    expect(grvRepair?.targetSolidKeys).toEqual(['pad_a']);

    // 聯集前總體積 8000 + revolve (pi*6^2/2 * 10 = 180*pi ≈ 565.49) - grooveCut 有效切除
    expect(catalog[0].volume).toBeGreaterThan(8000);
    expect(catalog[0].volume).toBeLessThan(8565);

    registry.clear();
    engine.clearFingerprints();
  });

  it('T3: SWEEP 除料、LOFT 增料與 RIB 加強肋在 SELECTED_BODIES 下精準單體隔離', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // Sweep CUT: 沿 X 路徑從 x=10 掃至 x=30 (截面於 x=10 YZ 平面)，橫跨 pad_a 與 pad_b，僅指定 ['pad_a']
    const sweepPathSk: SketchFeature = {
      id: 'sk_sw_path',
      name: 'Sweep Path',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: TOP_XY_PLANE.id,
      plane: TOP_XY_PLANE,
      entities: {
        swp1: {
          id: 'swp1',
          type: 'LINE',
          isConstruction: false,
          start: { x: 10, y: 10 },
          end: { x: 30, y: 10 },
        },
      },
      constraints: {},
    };
    const sweepProfPln = makeXPlane('pl_x10', 10);
    const sweepProfSk = makeRectSketch('sk_sw_prof', -2, -6, 2, 2, sweepProfPln);
    const sweepCut: SweepFeature = {
      id: 'sweep_cut_a',
      name: 'Sweep Cut A',
      type: 'SWEEP',
      isVisible: true,
      isSuppressed: false,
      operation: 'SUBTRACT',
      profileSketchId: 'sk_sw_prof',
      pathSketchId: 'sk_sw_path',
      orientationMode: 'STANDARD',
      transitionMode: 'TRANSFORMED',
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_a'],
    };

    // Loft ADD: 在 pad_b 上方 (z=10..16) 且略微橫跨 x=18..28，僅指定融合至 ['pad_b']
    const skLoft1 = makeRectSketch('sk_loft1', 18, 4, 28, 14, makeZPlane('pl_z10', 10));
    const skLoft2 = makeRectSketch('sk_loft2', 20, 6, 26, 12, makeZPlane('pl_z16', 16));
    const loftAddB: LoftFeature = {
      id: 'loft_add_b',
      name: 'Loft Add B',
      type: 'LOFT',
      isVisible: true,
      isSuppressed: false,
      operation: 'ADD',
      sections: [
        { refType: 'SKETCH', refId: 'sk_loft1' },
        { refType: 'SKETCH', refId: 'sk_loft2' },
      ],
      isSolid: true,
      isRuled: true,
      isClosed: false,
      mergeSolids: true,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_b'],
    };

    const doc = makeDoc([
      ...makeDualCoplanarPads(),
      sweepPathSk,
      sweepProfSk,
      sweepCut,
      skLoft1,
      skLoft2,
      loftAddB,
    ]);

    engine.recomputeDocument(doc, oc);
    const meta = engine.getLastRecomputeMetadata()!;
    expect(meta.featureStatuses?.['sweep_cut_a']).toBe('SUCCESS');
    expect(meta.featureStatuses?.['loft_add_b']).toBe('SUCCESS');

    const catalog = meta.solidCatalog?.['body-1'] ?? [];
    expect(catalog.length).toBe(2);
    const recA = catalog.find((c) => c.solidKey === 'pad_a')!;
    const recB = catalog.find((c) => c.solidKey === 'pad_b')!;

    // pad_a 被 Sweep CUT (10..20 長 10 × 截面 4 × 4 = 160 mm^3 位於實心內，z 在 [4, 12] -> 與 [0,10] 重疊高度 6 -> 10*4*6 = 240)
    // 注意 pad_a 體積顯著減少且未因 x=18 loft_add_b 而吸收或膨脹
    expect(recA.volume).toBeLessThan(3900);
    expect(recA.volume).toBeGreaterThan(3600);
    // pad_b 應完整保留 4000 + loft_add_b (且未被 x=10..30 的 sweep_cut_a 切除)
    expect(recB.volume).toBeGreaterThan(4300);

    // 另測 RIB 在 L 型支架 (pad_lbase + pad_lwall) 與共面隔離塊 (pad_iso) 之間僅加強至 pad_lbase
    const reg2 = new ShapeRegistry();
    const eng2 = new DAGEngine(reg2);
    const padLBase: PadFeature = {
      id: 'pad_lbase',
      name: 'L Base',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_lbase',
      depth: 6,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: true,
    };
    const padLWall: PadFeature = {
      id: 'pad_lwall',
      name: 'L Wall',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_lwall',
      depth: 18,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: true,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_lbase'],
    };
    const padIso: PadFeature = {
      id: 'pad_iso',
      name: 'Isolated Block',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_iso',
      depth: 20,
      isSymmetric: false,
      isReversed: false,
      mergeSolids: false,
    };
    const skRibLine: SketchFeature = {
      id: 'sk_rib',
      name: 'Rib Line',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: XZ_PLANE.id,
      plane: XZ_PLANE,
      entities: {
        r1: {
          id: 'r1',
          type: 'LINE',
          isConstruction: false,
          start: { x: 6, y: 18 },
          end: { x: 18, y: 6 },
        },
      },
      constraints: {},
    };
    const ribA: RibFeature = {
      id: 'rib_a',
      name: 'Rib A',
      type: 'RIB',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk_rib',
      thickness: 4,
      thicknessMode: 'BOTH_SIDES',
      extrudeMode: 'PARALLEL_TO_SKETCH',
      isReversed: false,
      scopeMode: 'SELECTED_BODIES',
      targetSolidKeys: ['pad_lbase'],
    };

    const docRib = makeDoc([
      makeRectSketch('sk_lbase', 0, 0, 20, 20),
      padLBase,
      makeRectSketch('sk_lwall', 0, 0, 6, 20, makeZPlane('pl_z6', 6)),
      padLWall,
      makeRectSketch('sk_iso', 20, 0, 40, 20),
      padIso,
      skRibLine,
      ribA,
    ]);
    eng2.recomputeDocument(docRib, oc);
    const metaRib = eng2.getLastRecomputeMetadata()!;
    expect(metaRib.featureStatuses?.['rib_a']).toBe('SUCCESS');
    const ribCat = metaRib.solidCatalog?.['body-1'] ?? [];
    expect(ribCat.length).toBe(2);
    const lSolid = ribCat.find((c) => c.solidKey === 'pad_lbase')!;
    const isoSolid = ribCat.find((c) => c.solidKey === 'pad_iso')!;
    // pad_lbase (2400) + pad_lwall (2160) = 4560 + rib (288) = 4848
    expect(lSolid.volume).toBeGreaterThan(4800);
    // pad_iso 體積 20*20*20 = 8000 必須 100% 未變
    expect(Math.abs(isoSolid.volume - 8000)).toBeLessThan(0.1);

    registry.clear();
    engine.clearFingerprints();
    reg2.clear();
    eng2.clearFingerprints();
  });

  it('T4: FILLET 修飾多體目錄同步與 CAD Worker RPC (getSolidCatalog / exportSolidSTEP / exportSolidSTL) 零拷貝零洩漏驗證', async () => {
    const doc = makeDoc(makeDualCoplanarPads());
    await cadWorkerAPI.recomputeDocument(doc);
    const preShape = (await cadWorkerAPI.getSolidCatalog?.('body-1')) ?? [];
    expect(preShape.length).toBe(2);

    // 挑選僅屬於 pad_a ([0,20]x[0,20]x[0,10]) 的邊線 (x=0, y=0, z in [0,10]) 進行圓角
    const reg = new ShapeRegistry();
    const eng = new DAGEngine(reg);
    eng.recomputeDocument(doc, oc);
    const preCompound = reg.get('pad_b')!;
    let edgeRefA: TopoSubShapeRef;
    const pickScope = new OCCTScope();
    try {
      const subIdx = buildSubShapeIndex(oc, preCompound, pickScope);
      let found: TopoSubShapeRef | null = null;
      for (let i = 0; i < subIdx.edgeCount; i++) {
        const edge = pickScope.track(oc.TopoDS.Edge_1(subIdx.edges[i]));
        const ad = pickScope.track(new oc.BRepAdaptor_Curve_2(edge));
        const p0 = pickScope.track(ad.Value(ad.FirstParameter()));
        const p1 = pickScope.track(ad.Value(ad.LastParameter()));
        const midX = 0.5 * (p0.X() + p1.X());
        const midY = 0.5 * (p0.Y() + p1.Y());
        if (Math.abs(midX) < 1e-3 && Math.abs(midY) < 1e-3) {
          found = {
            persistentId: `pad_b:Edge:${i}`,
            sourceFeatureId: 'pad_b',
            subType: 'EDGE',
            localIndex: i,
            fingerprint: computeSubShapeFingerprint(oc, subIdx.edges[i], 'EDGE', pickScope),
          };
          break;
        }
      }
      if (!found) throw new Error('找不到 pad_a 垂直角邊 (x=0, y=0)');
      edgeRefA = found;
    } finally {
      pickScope.dispose();
    }
    reg.clear();
    eng.clearFingerprints();

    const filletA: FilletFeature = {
      id: 'fillet_a',
      name: 'Fillet A',
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      mode: 'CONSTANT',
      radius: 2,
      targetEdges: [edgeRefA],
    };
    doc.bodies[0].features.push(filletA);

    await cadWorkerAPI.recomputeDocument(doc);
    const meta = await cadWorkerAPI.getLastRecomputeMetadata();
    expect(meta?.solidCatalog?.['body-1']?.length).toBe(2);

    const workerCatalog = await cadWorkerAPI.getSolidCatalog!('body-1');
    expect(workerCatalog.length).toBe(2);
    const catA = workerCatalog.find((c) => c.solidKey === 'pad_a')!;
    const catB = workerCatalog.find((c) => c.solidKey === 'pad_b')!;
    expect(catA.volume).toBeLessThan(4000);
    expect(catA.volume).toBeGreaterThan(3950);
    expect(Math.abs(catB.volume - 4000)).toBeLessThan(0.05);

    const massPreCompound = await cadWorkerAPI.getBRepMassProperties?.('pad_b');
    expect(massPreCompound).not.toBeNull();
    expect(Math.abs((massPreCompound?.volume ?? 0) - 8000)).toBeLessThan(0.05);
    expect(Math.abs((massPreCompound?.surfaceArea ?? 0) - 3200)).toBeLessThan(0.1);

    const massTip = await cadWorkerAPI.getBRepMassProperties?.();
    expect(massTip).not.toBeNull();
    expect(Math.abs((massTip?.volume ?? 0) - (catA.volume + catB.volume))).toBeLessThan(0.05);

    // 驗證 Worker RPC 單體匯出 (Comlink.transfer ArrayBuffer)：STEP 回讀僅 1 Solid + Binary STL 外法向帶號體積精確
    const stepBufA = await cadWorkerAPI.exportSolidSTEP('body-1', 'pad_a');
    const stepBufB = await cadWorkerAPI.exportSolidSTEP('body-1', 'pad_b');
    expect(stepBufA.byteLength).toBeGreaterThan(100);
    expect(stepBufB.byteLength).toBeGreaterThan(100);

    const readScope = new OCCTScope();
    try {
      const shapeB = readScope.track(readStepStream(oc, stepBufB));
      expect(countShapeFaces(oc, shapeB, readScope)).toBe(6);
      expect(Math.abs(measureShapeVolume(oc, shapeB, readScope) - 4000)).toBeLessThan(0.1);
    } finally {
      readScope.dispose();
    }

    const stlBufB = await cadWorkerAPI.exportSolidSTL('body-1', 'pad_b', 0.1);
    const stlCheck = inspectBinarySTL(stlBufB);
    expect(stlCheck.triCount).toBeGreaterThanOrEqual(12);
    expect(Math.abs(stlCheck.signedVolume - 4000)).toBeLessThan(0.5);
    expect(stlCheck.minNormalDot).toBeGreaterThan(0.999);

    // 連續 15 次交替匯出壓測，確認 WASM Heap 與 MEMFS 無異常或洩漏增長
    const getHeapLen = () => (oc as unknown as { HEAPU8?: Uint8Array }).HEAPU8?.length ?? 0;
    let heapWarmup = 0;
    for (let i = 0; i < 15; i++) {
      const sBuf = await cadWorkerAPI.exportSolidSTEP('body-1', 'pad_a');
      const lBuf = await cadWorkerAPI.exportSolidSTL('body-1', 'pad_b', 0.1);
      expect(sBuf.byteLength).toBeGreaterThan(100);
      expect(lBuf.byteLength).toBeGreaterThanOrEqual(84);
      if (i === 2) heapWarmup = getHeapLen();
    }
    expect(getHeapLen() - heapWarmup).toBe(0);

    await cadWorkerAPI.disposeAll();
  });
});
