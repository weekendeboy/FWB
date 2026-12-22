/**
 * Sprint 1 — 優先止損任務 S1-SL3（計畫 6A.3）：禁止匯出 84-byte 空 STL、陳舊/失敗模型 STL 與非實體開曲面 STL
 * File: FreeWebCad/src/workers/__tests__/stlExportStopLossGuard.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { exportStlFromDoc } from '../cad/io/stlWriter';
import {
  validateBinaryStlBuffer,
  hasExportableSolid,
} from '../cad/io/stlValidation';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import type { OpenCascadeInstance, TopoDS_Face } from '../../types/occ';
import type { DocumentTree } from '../../types/document';
import type {
  FeatureNode,
  FilletFeature,
  PadFeature,
  SketchFeature,
  SurfaceExtrudeFeature,
} from '../../types/features';

function createBoxSketchAndPad(
  sketchId: string,
  padId: string,
  width: number,
  height: number,
  depth: number
): { sketch: SketchFeature; pad: PadFeature } {
  const sketch: SketchFeature = {
    id: sketchId,
    name: `Sketch_${sketchId}`,
    type: 'SKETCH',
    supportPlaneId: SKETCH_PLANE_FRONT.id,
    plane: SKETCH_PLANE_FRONT,
    entities: {
      [`${sketchId}-l1`]: {
        id: `${sketchId}-l1`,
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: width, y: 0 },
        isConstruction: false,
      },
      [`${sketchId}-l2`]: {
        id: `${sketchId}-l2`,
        type: 'LINE',
        start: { x: width, y: 0 },
        end: { x: width, y: height },
        isConstruction: false,
      },
      [`${sketchId}-l3`]: {
        id: `${sketchId}-l3`,
        type: 'LINE',
        start: { x: width, y: height },
        end: { x: 0, y: height },
        isConstruction: false,
      },
      [`${sketchId}-l4`]: {
        id: `${sketchId}-l4`,
        type: 'LINE',
        start: { x: 0, y: height },
        end: { x: 0, y: 0 },
        isConstruction: false,
      },
    },
    constraints: {},
    isVisible: true,
    isSuppressed: false,
  };

  const pad: PadFeature = {
    id: padId,
    name: `Pad_${padId}`,
    type: 'PAD',
    sketchId,
    depth,
    depth2: 0,
    isSymmetric: false,
    isReversed: false,
    isVisible: true,
    isSuppressed: false,
  };

  return { sketch, pad };
}

function makeDoc(
  docId: string,
  bodyId: string,
  features: FeatureNode[],
  tipFeatureId: string | null = null
): DocumentTree {
  return {
    id: docId,
    name: 'StlStopLossPart',
    unit: 'MMGS',
    activeBodyId: bodyId,
    rollbackIndex: -1,
    bodies: [
      {
        id: bodyId,
        name: 'Body1',
        placement: {
          position: { x: 0, y: 0, z: 0 },
          rotation: { x: 0, y: 0, z: 0, w: 1 },
        },
        tipFeatureId,
        features,
      },
    ],
  };
}

function makeOpenPlanarFace(
  oc: OpenCascadeInstance,
  w: number,
  h: number,
  scope: OCCTScope
): TopoDS_Face {
  const pts: Array<[number, number, number]> = [
    [0, 0, 0],
    [w, 0, 0],
    [w, h, 0],
    [0, h, 0],
  ];
  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const p1 = scope.track(new oc.gp_Pnt_3(a[0], a[1], a[2]));
    const p2 = scope.track(new oc.gp_Pnt_3(b[0], b[1], b[2]));
    const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkEdge.Edge()));
  }
  const wire = scope.track(mkWire.Wire());
  const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
  return mkFace.Face();
}

/** 寫入一個最小手動 Binary STL（供純二進位驗證器測試用） */
function buildSyntheticBinaryStl(
  triangles: Array<
    [[number, number, number], [number, number, number], [number, number, number]]
  >,
  headerTriangleCountOverride?: number
): ArrayBuffer {
  const buf = new ArrayBuffer(84 + triangles.length * 50);
  const view = new DataView(buf);
  view.setUint32(80, headerTriangleCountOverride ?? triangles.length, true);
  let offset = 84;
  for (const [v1, v2, v3] of triangles) {
    view.setFloat32(offset, 0, true);
    view.setFloat32(offset + 4, 0, true);
    view.setFloat32(offset + 8, 1, true);
    view.setFloat32(offset + 12, v1[0], true);
    view.setFloat32(offset + 16, v1[1], true);
    view.setFloat32(offset + 20, v1[2], true);
    view.setFloat32(offset + 24, v2[0], true);
    view.setFloat32(offset + 28, v2[1], true);
    view.setFloat32(offset + 32, v2[2], true);
    view.setFloat32(offset + 36, v3[0], true);
    view.setFloat32(offset + 40, v3[1], true);
    view.setFloat32(offset + 44, v3[2], true);
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }
  return buf;
}

describe('S1-SL3（計畫 6A.3）：Binary STL 匯出止損防護（空檔 / 陳舊 / 開曲面 / 壞二進位）', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  afterEach(() => {
    shapeRegistry.clear();
  });

  it('Case 1：合法 20×20×10 封閉實體整份文件 exportStlFromDoc 與單體 exportSolidSTL 皆通過且體積誤差 < 1%', () => {
    const engine = new DAGEngine(shapeRegistry);
    const { sketch, pad } = createBoxSketchAndPad('sk-box-ok', 'pad-box-ok', 20, 20, 10);
    const doc = makeDoc('doc-stl-ok', 'body-1', [sketch, pad], pad.id);

    engine.recomputeDocument(doc, oc);
    expect(engine.getLastRecomputeMetadata()?.isGeometryStale).toBe(false);

    const padShape = shapeRegistry.get(pad.id);
    expect(padShape).toBeDefined();
    if (padShape) {
      expect(hasExportableSolid(oc, padShape)).toBe(true);
    }

    const docStl = exportStlFromDoc(oc, doc, 0.1, { isGeometryStale: false });
    const docReport = validateBinaryStlBuffer(docStl, { requirePositiveVolume: true });
    expect(docReport.valid).toBe(true);
    expect(docReport.triangleCount).toBeGreaterThan(0);
    expect(docStl.byteLength).toBe(84 + docReport.triangleCount * 50);
    expect(Math.abs(docReport.signedVolumeMm3 - 4000) / 4000).toBeLessThan(0.01);

    const catalog = engine.getSolidCatalog('body-1');
    expect(catalog.length).toBe(1);
    const solidStl = engine.exportSolidSTL('body-1', catalog[0].solidKey, 0.1, oc);
    const solidReport = validateBinaryStlBuffer(solidStl, { requirePositiveVolume: true });
    expect(solidReport.valid).toBe(true);
    expect(solidReport.triangleCount).toBeGreaterThan(0);
    expect(solidStl.byteLength).toBe(84 + solidReport.triangleCount * 50);
    expect(Math.abs(solidReport.signedVolumeMm3 - 4000) / 4000).toBeLessThan(0.01);
  });

  it('Case 2：空文件（0 bodies / 0 shapes）呼叫 exportStlFromDoc 必須拋錯拒絕 84-byte 空 STL', () => {
    const emptyDoc = makeDoc('doc-empty', 'body-empty', []);
    expect(() => exportStlFromDoc(oc, emptyDoc, 0.1)).toThrow(/84-byte|空 STL|實體/);

    const zeroBodyDoc: DocumentTree = {
      id: 'doc-zero-body',
      name: 'ZeroBody',
      unit: 'MMGS',
      activeBodyId: '',
      rollbackIndex: -1,
      bodies: [],
    };
    expect(() => exportStlFromDoc(oc, zeroBodyDoc, 0.1)).toThrow(/84-byte|空 STL|實體/);
  });

  it('Case 3：純開曲面（單一平面 BRepBuilderAPI_MakeFace，無 TopAbs_SOLID）必須拋錯拒絕匯出 STL', () => {
    const scope = new OCCTScope();
    try {
      const openFace = makeOpenPlanarFace(oc, 20, 20, scope);
      expect(hasExportableSolid(oc, openFace)).toBe(false);
      // 交由 shapeRegistry 接管生命週期（afterEach 會呼叫 shapeRegistry.clear()）
      shapeRegistry.set('surf-open-1', openFace);

      const surfFeat: SurfaceExtrudeFeature = {
        id: 'surf-open-1',
        name: 'OpenSurface',
        type: 'SURFACE_EXTRUDE',
        sketchId: 'sk-none',
        depth: 10,
        depth2: 0,
        isSymmetric: false,
        isReversed: false,
        isVisible: true,
        isSuppressed: false,
      };
      const doc = makeDoc('doc-open-surf', 'body-surf', [surfFeat], surfFeat.id);

      expect(() => exportStlFromDoc(oc, doc, 0.1)).toThrow(
        /開曲面|TopAbs_SOLID|84-byte|空 STL/
      );
    } finally {
      scope.dispose();
    }
  });

  it('Case 4：特徵重算失敗進入 isGeometryStale=true 時，exportStlFromDoc / exportSolidSTL / exportSolidSTEP 皆必須拋錯拒絕', () => {
    const engine = new DAGEngine(shapeRegistry);
    const { sketch, pad } = createBoxSketchAndPad('sk-stale', 'pad-stale', 20, 20, 10);
    const badFillet: FilletFeature = {
      id: 'fillet-bad-stale',
      name: 'OversizedFillet',
      type: 'FILLET',
      radius: 9999,
      targetEdges: [
        {
          persistentId: 'missing-edge-ref',
          sourceFeatureId: pad.id,
          subType: 'EDGE',
          localIndex: 0,
          fingerprint: {
            centroid: { x: 10, y: 0, z: 5 },
            areaOrLength: 20,
            curveType: 'LINE',
            adjacentSubShapeHashes: [],
          },
        },
      ],
      isVisible: true,
      isSuppressed: false,
    };
    const staleDoc = makeDoc('doc-stale', 'body-1', [sketch, pad, badFillet], badFillet.id);

    engine.recomputeDocument(staleDoc, oc);
    expect(engine.getLastRecomputeMetadata()?.isGeometryStale).toBe(true);

    const catalog = engine.getSolidCatalog('body-1');
    expect(catalog.length).toBeGreaterThanOrEqual(1);
    const solidKey = catalog[0].solidKey;

    expect(() =>
      exportStlFromDoc(oc, staleDoc, 0.1, { isGeometryStale: true })
    ).toThrow(/stale|陳舊|錯誤/);
    expect(() => engine.exportSolidSTL('body-1', solidKey, 0.1, oc)).toThrow(
      /stale|陳舊|錯誤/
    );
    expect(() => engine.exportSolidSTEP('body-1', solidKey, oc)).toThrow(
      /stale|陳舊|錯誤/
    );
  });

  it('Case 5：validateBinaryStlBuffer 拒絕 0-byte、84-byte、長度截斷、NaN 頂點、全退化與反向法線負體積', () => {
    // 1. 0-byte
    const rZero = validateBinaryStlBuffer(new ArrayBuffer(0));
    expect(rZero.valid).toBe(false);
    expect(rZero.reason).toBeTruthy();

    // 2. 84-byte (0 triangles)
    const r84 = validateBinaryStlBuffer(new ArrayBuffer(84));
    expect(r84.valid).toBe(false);
    expect(r84.triangleCount).toBe(0);
    expect(r84.reason).toBeTruthy();

    // 3. Truncated (header claims 2 triangles, buffer only holds 1)
    const truncated = buildSyntheticBinaryStl(
      [
        [
          [0, 0, 0],
          [10, 0, 0],
          [0, 10, 0],
        ],
      ],
      2
    );
    const rTrunc = validateBinaryStlBuffer(truncated);
    expect(rTrunc.valid).toBe(false);
    expect(rTrunc.reason).toContain('長度不符');

    // 4. NaN vertex
    const nanBuf = buildSyntheticBinaryStl([
      [
        [Number.NaN, 0, 0],
        [10, 0, 0],
        [0, 10, 0],
      ],
    ]);
    const rNan = validateBinaryStlBuffer(nanBuf);
    expect(rNan.valid).toBe(false);
    expect(rNan.nonFiniteValueCount).toBeGreaterThan(0);
    expect(rNan.reason).toContain('NaN');

    // 5. Inverted winding (box with swapped v2/v3 -> negative signed volume)
    const scope = new OCCTScope();
    try {
      const box = scope.track(new oc.BRepPrimAPI_MakeBox_2(10, 10, 10));
      const boxShape = box.Shape();
      shapeRegistry.set('pad-inv', boxShape);
      const { pad } = createBoxSketchAndPad('sk-inv', 'pad-inv', 10, 10, 10);
      const doc = makeDoc('doc-inv', 'body-inv', [pad], pad.id);
      const validStl = exportStlFromDoc(oc, doc, 0.2);

      // 原地交換每個三角形的 v2 與 v3，造成法線內外翻轉、有號體積變負
      const flipped = validStl.slice(0);
      const view = new DataView(flipped);
      const triCount = view.getUint32(80, true);
      for (let t = 0; t < triCount; t++) {
        const base = 84 + t * 50;
        const v2x = view.getFloat32(base + 24, true);
        const v2y = view.getFloat32(base + 28, true);
        const v2z = view.getFloat32(base + 32, true);
        const v3x = view.getFloat32(base + 36, true);
        const v3y = view.getFloat32(base + 40, true);
        const v3z = view.getFloat32(base + 44, true);
        view.setFloat32(base + 24, v3x, true);
        view.setFloat32(base + 28, v3y, true);
        view.setFloat32(base + 32, v3z, true);
        view.setFloat32(base + 36, v2x, true);
        view.setFloat32(base + 40, v2y, true);
        view.setFloat32(base + 44, v2z, true);
      }
      const rInv = validateBinaryStlBuffer(flipped, { requirePositiveVolume: true });
      expect(rInv.valid).toBe(false);
      expect(rInv.signedVolumeMm3).toBeLessThan(0);
      expect(rInv.reason).toContain('有號體積');
    } finally {
      scope.dispose();
    }

    // 6. All degenerate triangles
    const degBuf = buildSyntheticBinaryStl([
      [
        [1, 1, 1],
        [1, 1, 1],
        [1, 1, 1],
      ],
    ]);
    const rDeg = validateBinaryStlBuffer(degBuf);
    expect(rDeg.valid).toBe(false);
    expect(rDeg.degenerateTriangleCount).toBe(1);
    expect(rDeg.reason).toContain('退化');
  });
});
