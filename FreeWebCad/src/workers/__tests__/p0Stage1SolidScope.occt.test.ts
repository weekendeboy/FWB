/**
 * P0 Stage 1 數學考卷：多實體 Feature Scope（PAD / POCKET）與單體 STEP / Binary STL 匯出
 * File: FreeWebCad/src/workers/__tests__/p0Stage1SolidScope.occt.test.ts
 * 執行指令: npm run test:occt -- src/workers/__tests__/p0Stage1SolidScope.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { extractSolidsFromShape } from '../cad/operations/booleanOps';
import { readStepStream } from '../cad/io/stepReader';
import type { DocumentTree } from '../../types/document';
import type { FeatureNode, SketchFeature } from '../../types/features';
import type { SketchEntity, SketchPlaneDefinition } from '../../types/sketch';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

const FRONT_PLANE: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'Front Plane',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

const TOP_Z10_PLANE: SketchPlaneDefinition = {
  id: 'plane-z10',
  name: 'Offset Z=10 Plane',
  origin: { x: 0, y: 0, z: 10 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

function makeRectEntities(
  prefix: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Record<string, SketchEntity> {
  return {
    [`${prefix}_l1`]: { id: `${prefix}_l1`, type: 'LINE', isConstruction: false, start: { x: x0, y: y0 }, end: { x: x1, y: y0 } },
    [`${prefix}_l2`]: { id: `${prefix}_l2`, type: 'LINE', isConstruction: false, start: { x: x1, y: y0 }, end: { x: x1, y: y1 } },
    [`${prefix}_l3`]: { id: `${prefix}_l3`, type: 'LINE', isConstruction: false, start: { x: x1, y: y1 }, end: { x: x0, y: y1 } },
    [`${prefix}_l4`]: { id: `${prefix}_l4`, type: 'LINE', isConstruction: false, start: { x: x0, y: y1 }, end: { x: x0, y: y0 } },
  };
}

function makeRectSketch(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  plane: SketchPlaneDefinition = FRONT_PLANE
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
    id: 'doc-p0-stage1',
    name: 'P0 Stage 1 Scope Test',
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
  return props.Mass();
}

/**
 * 以散度定理從 Binary STL ArrayBuffer 獨立驗算帶號體積與法向一致性：
 * V = (1/6) * sum(v1 · (v2 × v3))
 * 正值代表所有面頂點繞序符合右手外法向；若 TopAbs_REVERSED 未翻轉將導致負值或體積錯誤。
 */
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

    // v1 · (v2 × v3)
    const cx = v2y * v3z - v2z * v3y;
    const cy = v2z * v3x - v2x * v3z;
    const cz = v2x * v3y - v2y * v3x;
    signedVol6 += v1x * cx + v1y * cy + v1z * cz;

    // 幾何外積法向 vs 寫入法向點積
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

describe('P0 Stage 1 數學考卷：多實體 Feature Scope 與單體匯出', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('Q1: 共面貼合雙實體 + SELECTED_BODIES 局部除料，必須精準只切到 pad_a 且 pad_b 毫髮無傷', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const doc = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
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
      },
      makeRectSketch('sk_b', 20, 0, 40, 20), // 與 pad_a 在 x=20 完全共面貼合
      {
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
      },
      makeRectSketch('sk_cut', 10, 5, 30, 15), // 同時橫跨 A ([10,20]) 與 B ([20,30])
      {
        id: 'pocket_only_a',
        name: 'Pocket Only A',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_cut',
        depth: 10,
        isThroughAll: true,
        isReversed: false,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(doc, oc);
    const catalog = engine.getSolidCatalog('body-1');
    expect(catalog).toHaveLength(2);

    const entryA = catalog.find((c) => c.solidKey === 'pad_a');
    const entryB = catalog.find((c) => c.solidKey === 'pad_b');
    expect(entryA).toBeDefined();
    expect(entryB).toBeDefined();

    // pad_a 被切除 [10,20]x[5,15]x[0,10] = 1000 mm³ -> 剩 3000 mm³，質心 x = 25/3
    expect(Math.abs(entryA!.volume - 3000)).toBeLessThan(0.05);
    expect(Math.abs(entryA!.centroid.x - 25 / 3)).toBeLessThan(0.02);
    expect(Math.abs(entryA!.centroid.y - 10)).toBeLessThan(0.02);
    expect(Math.abs(entryA!.centroid.z - 5)).toBeLessThan(0.02);

    // pad_b 完全不受影響 -> 維持 4000 mm³，質心 (30, 10, 5)
    expect(Math.abs(entryB!.volume - 4000)).toBeLessThan(0.05);
    expect(Math.abs(entryB!.centroid.x - 30)).toBeLessThan(0.01);
    expect(Math.abs(entryB!.centroid.y - 10)).toBeLessThan(0.01);
    expect(Math.abs(entryB!.centroid.z - 5)).toBeLessThan(0.01);

    // 總形體體積必為 7000 mm³ 且含 2 個獨立 Solid
    const scope = new OCCTScope();
    try {
      const tipShape = registry.get('pocket_only_a')!;
      expect(extractSolidsFromShape(oc, tipShape, scope)).toHaveLength(2);
      expect(Math.abs(measureShapeVolume(oc, tipShape, scope) - 7000)).toBeLessThan(0.1);
    } finally {
      scope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }
  });

  it('Q2: 共面雙實體上跨界增料 PAD 僅指定 pad_a，絕不可把接觸到的 pad_b 串連黏合', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const doc = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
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
      },
      makeRectSketch('sk_b', 20, 0, 40, 20),
      {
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
      },
      makeRectSketch('sk_bridge', 10, 0, 30, 20, TOP_Z10_PLANE), // z=10 往上伸長 5mm，頂面同時壓在 A 與 B 上
      {
        id: 'pad_bridge_a',
        name: 'Pad Bridge Only A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_bridge',
        depth: 5,
        isSymmetric: false,
        isReversed: false,
        mergeSolids: true,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(doc, oc);
    const catalog = engine.getSolidCatalog('body-1');
    expect(catalog).toHaveLength(2);

    const entryA = catalog.find((c) => c.solidKey === 'pad_a')!;
    const entryB = catalog.find((c) => c.solidKey === 'pad_b')!;
    expect(Math.abs(entryA.volume - 6000)).toBeLessThan(0.1);
    expect(Math.abs(entryB.volume - 4000)).toBeLessThan(0.05);

    const scope = new OCCTScope();
    try {
      const tipShape = registry.get('pad_bridge_a')!;
      const solids = extractSolidsFromShape(oc, tipShape, scope);
      expect(solids).toHaveLength(2);
      for (const s of solids) {
        const chk = scope.track(new oc.BRepCheck_Analyzer(s, true));
        expect(chk.IsValid_1(s)).toBe(true);
      }
    } finally {
      scope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }
  });

  it('Q3: (A) 單實體一刀兩斷衍生 #0/#1 血統；(B) 目標實體被抑制時明確報錯 FAILED，嚴禁靜默回退切到 pad_b', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);

    // 3A: 一刀切斷 pad_a ([8,12] x [-5,25]) -> 左塊 [0,8] (1600) + 右塊 [12,20] (1600)
    const docSplit = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Pad A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      },
      makeRectSketch('sk_b', 25, 0, 45, 20),
      {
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
      },
      makeRectSketch('sk_bisect', 8, -5, 12, 25),
      {
        id: 'pocket_bisect',
        name: 'Bisect A',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_bisect',
        depth: 10,
        isThroughAll: true,
        isReversed: false,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(docSplit, oc);
    const splitCatalog = engine.getSolidCatalog('body-1');
    expect(splitCatalog).toHaveLength(3);

    const chunk0 = splitCatalog.find((c) => c.solidKey === 'pad_a#0');
    const chunk1 = splitCatalog.find((c) => c.solidKey === 'pad_a#1');
    const intactB = splitCatalog.find((c) => c.solidKey === 'pad_b');
    expect(chunk0).toBeDefined();
    expect(chunk1).toBeDefined();
    expect(intactB).toBeDefined();

    expect(Math.abs(chunk0!.volume - 1600)).toBeLessThan(0.05);
    expect(Math.abs(chunk0!.centroid.x - 4)).toBeLessThan(0.02);
    expect(Math.abs(chunk1!.volume - 1600)).toBeLessThan(0.05);
    expect(Math.abs(chunk1!.centroid.x - 16)).toBeLessThan(0.02);
    expect(Math.abs(intactB!.volume - 4000)).toBeLessThan(0.05);

    // 3B: 抑制 pad_a，讓 pocket_only_a 指向已消失之 ['pad_a']，但草圖空間覆蓋 pad_b
    const docOrphan = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Pad A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: true, // 被抑制！
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      },
      makeRectSketch('sk_b', 20, 0, 40, 20),
      {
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
      },
      makeRectSketch('sk_cut', 10, 5, 30, 15),
      {
        id: 'pocket_only_a',
        name: 'Pocket Only A',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_cut',
        depth: 10,
        isThroughAll: true,
        isReversed: false,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(docOrphan, oc);
    const meta = engine.getLastRecomputeMetadata();
    expect(meta?.featureStatuses?.['pocket_only_a']).toBe('FAILED');
    expect(meta?.featureErrors?.['pocket_only_a']).toBeTruthy();

    // pad_b 必須保持完整 4000 mm³，絕未被靜默切除
    const orphanCatalog = engine.getSolidCatalog('body-1');
    expect(orphanCatalog).toHaveLength(1);
    expect(orphanCatalog[0].solidKey).toBe('pad_b');
    expect(Math.abs(orphanCatalog[0].volume - 4000)).toBeLessThan(0.05);

    engine.clearFingerprints();
    engine.clearFeatureTools();
    registry.clear();
  });

  it('Q4: 單體 STEP / Binary STL 獨立匯出：回讀體積精準、散度定理帶號體積為正、20 次壓測無洩漏', () => {
    const registry = new ShapeRegistry();
    const engine = new DAGEngine(registry);
    const doc = makeDoc([
      makeRectSketch('sk_a', 0, 0, 20, 20),
      {
        id: 'pad_a',
        name: 'Pad A',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_a',
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      },
      makeRectSketch('sk_b', 20, 0, 40, 20),
      {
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
      },
      makeRectSketch('sk_cut', 10, 5, 30, 15),
      {
        id: 'pocket_only_a',
        name: 'Pocket Only A',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: 'sk_cut',
        depth: 10,
        isThroughAll: true,
        isReversed: false,
        scopeMode: 'SELECTED_BODIES',
        targetSolidKeys: ['pad_a'],
      },
    ]);

    engine.recomputeDocument(doc, oc);

    const scope = new OCCTScope();
    try {
      // 1. 單體 STEP 匯出與重讀驗證（僅各含 1 個 Solid，體積精準對齊）
      const stepA = engine.exportSolidSTEP('body-1', 'pad_a', oc);
      const stepB = engine.exportSolidSTEP('body-1', 'pad_b', oc);
      expect(stepA.byteLength).toBeGreaterThan(200);
      expect(stepB.byteLength).toBeGreaterThan(200);

      const reloadedA = scope.track(readStepStream(oc, stepA));
      const reloadedB = scope.track(readStepStream(oc, stepB));
      expect(extractSolidsFromShape(oc, reloadedA, scope)).toHaveLength(1);
      expect(extractSolidsFromShape(oc, reloadedB, scope)).toHaveLength(1);
      expect(Math.abs(measureShapeVolume(oc, reloadedA, scope) - 3000)).toBeLessThan(0.1);
      expect(Math.abs(measureShapeVolume(oc, reloadedB, scope) - 4000)).toBeLessThan(0.1);

      // 2. 單體 Binary STL 匯出與散度定理帶號體積 + 外法向繞序檢驗
      const stlA = engine.exportSolidSTL('body-1', 'pad_a', 0.2, oc);
      const stlB = engine.exportSolidSTL('body-1', 'pad_b', 0.2, oc);

      const statA = inspectBinarySTL(stlA);
      const statB = inspectBinarySTL(stlB);

      expect(statA.triCount).toBeGreaterThanOrEqual(12);
      expect(statB.triCount).toBeGreaterThanOrEqual(12);
      // 帶號體積必為正且精準等於真實實體體積（證實 TopAbs_REVERSED 面繞序翻轉正確）
      expect(statA.signedVolume).toBeGreaterThan(0);
      expect(Math.abs(statA.signedVolume - 3000)).toBeLessThan(1.0);
      expect(statA.minNormalDot).toBeGreaterThan(0.999);

      expect(statB.signedVolume).toBeGreaterThan(0);
      expect(Math.abs(statB.signedVolume - 4000)).toBeLessThan(1.0);
      expect(statB.minNormalDot).toBeGreaterThan(0.999);

      // 3. 連續 20 次單體匯出壓測（驗證無 MEMFS 檔名衝突與 WASM Heap 損毀）
      for (let i = 0; i < 20; i++) {
        const sBuf = engine.exportSolidSTEP('body-1', i % 2 === 0 ? 'pad_a' : 'pad_b', oc);
        const mBuf = engine.exportSolidSTL('body-1', i % 2 === 0 ? 'pad_a' : 'pad_b', 0.2, oc);
        expect(sBuf.byteLength).toBeGreaterThan(200);
        expect(mBuf.byteLength).toBeGreaterThanOrEqual(84 + 12 * 50);
      }
    } finally {
      scope.dispose();
      engine.clearFingerprints();
      engine.clearFeatureTools();
      registry.clear();
    }
  });
});
