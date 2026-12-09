/**
 * Task 3.73 真實 OCCT WASM 整合驗收測試：
 * 1. 附著表面共面 POCKET 起點微偏移 (0.05 mm) 消除共面重疊且不改變盲孔底深
 * 2. 中剖基準面 POCKET 不誤啟反向微偏移，保護起點後方實體
 * 3. POCKET UP_TO_SURFACE 共面起點精準截止並通過 BRepCheck
 * 4. 含共面碎邊／接縫實體之 CHAMFER / FILLET 前置 UnifySameDomain 重映射與多邊倒角分批降級及 BRepCheck 驗證
 * 5. 條件式 SetGlue (COINCIDENT / SHIFT) 在純平面與非平面實體之 <=0.01% 體積守衛
 * 6. 連續運算 WASM Heap 零增長驗證
 *
 * File: FreeWebCad/src/workers/__tests__/coplanarPocketAndChamferResilience.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  DatumPlaneFeature,
  PadFeature,
  PocketFeature,
  SketchFeature,
} from '../../types/features';
import { SketchEntity, SketchLineEntity } from '../../types/sketch';
import { SKETCH_PLANE_FRONT, project3Dto2D } from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry, shapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine, extractPlaneFromSolidFace } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { computePocketStartClearance, makePrism } from '../cad/operations/makePrism';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { fuseShapes } from '../cad/operations/booleanOps';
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

function makeSketchFromLines(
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

function findTopFaceIndex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  expectedZ: number,
  scope: OCCTScope
): number {
  const sub = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < sub.faceCount; i++) {
    const face = scope.track(oc.TopoDS.Face_1(sub.faces[i]));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    const c = scope.track(props.CentreOfMass());
    if (Math.abs(c.Z() - expectedZ) < 1e-3) {
      return i;
    }
  }
  throw new Error(`No face at z=${expectedZ}`);
}

describe('Task 3.73: Coplanar Pocket Clearance, Pre-Unify & Chamfer Resilience (OCCT)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  afterEach(() => {
    shapeRegistry.clear();
  });

  it('1. 附著表面共面盲孔 POCKET 自動啟用 0.05 mm 起點裕度，無薄皮殘留且底深體積 100% 精確', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skBase = makeSketchFromLines(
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

      const doc1: DocumentTree = {
        id: 'doc-pocket-1',
        name: 'PocketClearanceTest',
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

      dag.recomputeDocument(doc1, oc);
      const baseSolid = registry.get(padBase.id)!;
      expect(baseSolid).toBeDefined();

      const topIdx = findTopFaceIndex(oc, baseSolid, 20, scope);
      const topRef = createTopoSubShapeRef(
        oc,
        baseSolid,
        'FACE',
        topIdx,
        padBase.id,
        `${padBase.id}:Face:${topIdx}`,
        scope
      );
      const topPlane = extractPlaneFromSolidFace(oc, baseSolid, topIdx, scope)!;
      expect(topPlane).not.toBeNull();

      const c2 = project3Dto2D({ x: 20, y: 20, z: 20 }, topPlane);
      const skCut = makeSketchFromLines(
        'sk-cut',
        '頂面除料草圖',
        topPlane,
        topRef.persistentId,
        makeRectLines('cut', c2.x - 5, c2.y - 5, c2.x + 5, c2.y + 5),
        topRef
      );
      const cutFace = makeWireFaces(oc, Object.values(skCut.entities), topPlane, scope)[0];
      // 驗證在頂面外部起點應自動啟用 0.05 mm 裕度
      expect(
        computePocketStartClearance(oc, cutFace, topPlane.normal, true, baseSolid, scope)
      ).toBeCloseTo(0.05, 6);

      // 驗證埋於實體內部 (z=10) 的草圖不應啟用反向裕度，保護起點後方材料
      const midPlane = {
        ...topPlane,
        origin: { ...topPlane.origin, z: 10 },
      };
      const midFace = makeWireFaces(oc, Object.values(skCut.entities), midPlane, scope)[0];
      expect(
        computePocketStartClearance(oc, midFace, midPlane.normal, true, baseSolid, scope)
      ).toBe(0);

      const pocket: PocketFeature = {
        id: 'pocket-blind',
        name: '盲孔除料',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: skCut.id,
        depth: 8,
        isThroughAll: false,
        isReversed: true,
      };

      doc1.bodies[0].features.push(skCut, pocket);
      dag.recomputeDocument(doc1, oc);
      const meta = dag.getLastRecomputeMetadata();
      expect(meta?.featureErrors ?? {}).toEqual({});
      expect(meta?.featureStatuses?.[pocket.id]).toBe('SUCCESS');

      const outSolid = registry.get(pocket.id)!;
      expect(outSolid).toBeDefined();
      const chk = scope.track(new oc.BRepCheck_Analyzer(outSolid, true));
      expect(chk.IsValid_1(outSolid)).toBe(true);

      // 理論體積 = 40*40*20 - 10*10*8 = 32000 - 800 = 31200 mm³（起點裕度絕不影響底深）
      const vol = computeVolume(oc, outSolid, scope);
      expect(Math.abs(vol - 31200)).toBeLessThan(1e-3);
    } finally {
      registry.clear();
      scope.dispose();
    }
  });

  it('2. 共面附著 POCKET UP_TO_SURFACE 正確結合起點裕度與目標基準面精準止步', () => {
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);
    const scope = new OCCTScope();

    try {
      const skBase = makeSketchFromLines(
        'sk-base-2',
        '底座草圖',
        { ...SKETCH_PLANE_FRONT },
        'plane-front',
        makeRectLines('base2', 0, 0, 40, 40)
      );
      const padBase: PadFeature = {
        id: 'pad-base-2',
        name: '底座填料',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skBase.id,
        depth: 20,
        isSymmetric: false,
        isReversed: false,
      };
      const datumStop: DatumPlaneFeature = {
        id: 'datum-stop',
        name: '止步基準面',
        type: 'DATUM_PLANE',
        isVisible: false,
        isSuppressed: false,
        offsetDistance: 5,
        referencePlaneId: 'plane-front',
        placement: { position: { x: 0, y: 0, z: 5 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      };

      const doc: DocumentTree = {
        id: 'doc-pocket-upto',
        name: 'PocketUpToSurface',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skBase, padBase, datumStop],
          },
        ],
      };

      dag.recomputeDocument(doc, oc);
      const baseSolid = registry.get(padBase.id)!;
      const topIdx = findTopFaceIndex(oc, baseSolid, 20, scope);
      const topRef = createTopoSubShapeRef(
        oc,
        baseSolid,
        'FACE',
        topIdx,
        padBase.id,
        `${padBase.id}:Face:${topIdx}`,
        scope
      );
      const topPlane = extractPlaneFromSolidFace(oc, baseSolid, topIdx, scope)!;
      const c2 = project3Dto2D({ x: 20, y: 20, z: 20 }, topPlane);
      const skCut = makeSketchFromLines(
        'sk-cut-2',
        '頂面草圖',
        topPlane,
        topRef.persistentId,
        makeRectLines('cut2', c2.x - 5, c2.y - 5, c2.x + 5, c2.y + 5),
        topRef
      );
      const pocketUpTo: PocketFeature = {
        id: 'pocket-upto',
        name: '成形到基準面除料',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: skCut.id,
        depth: 10,
        endCondition: 'UP_TO_SURFACE',
        targetSurfaceFeatureId: datumStop.id,
        isThroughAll: false,
        isReversed: true,
      };

      doc.bodies[0].features.push(skCut, pocketUpTo);
      dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata();
      expect(meta?.featureErrors ?? {}).toEqual({});
      expect(meta?.featureStatuses?.[pocketUpTo.id]).toBe('SUCCESS');

      const outSolid = registry.get(pocketUpTo.id)!;
      const chk = scope.track(new oc.BRepCheck_Analyzer(outSolid, true));
      expect(chk.IsValid_1(outSolid)).toBe(true);
      // 40*40*20 - 10*10*(20-5) = 32000 - 1500 = 30500
      expect(Math.abs(computeVolume(oc, outSolid, scope) - 30500)).toBeLessThan(1e-2);
    } finally {
      registry.clear();
      scope.dispose();
    }
  });

  it('3. 共面碎邊拼接實體之 CHAMFER / FILLET 前置 UnifySameDomain 與多邊倒角降級通過 BRepCheck', () => {
    const scope = new OCCTScope();
    try {
      // 將兩塊共面相接方塊 [0,20]x[0,20]x[0,20] 與 [20,40]x[0,20]x[0,20] 直接 Fuse（不呼叫 UnifySameDomain），
      // 故意保留共面分割線與兩段共線頂邊
      const f1 = makeWireFaces(oc, makeRectLines('left', 0, 0, 20, 20), SKETCH_PLANE_FRONT, scope)[0];
      const f2 = makeWireFaces(oc, makeRectLines('right', 20, 0, 40, 20), SKETCH_PLANE_FRONT, scope)[0];
      const b1 = scope.track(makePrism(oc, { profileShape: f1, normal: { x: 0, y: 0, z: 1 }, depth: 20 }, scope));
      const b2 = scope.track(makePrism(oc, { profileShape: f2, normal: { x: 0, y: 0, z: 1 }, depth: 20 }, scope));

      const mkFuse = scope.track(new oc.BRepAlgoAPI_Fuse_3(b1, b2));
      mkFuse.Build();
      expect(mkFuse.IsDone()).toBe(true);
      const splitBox = scope.track(mkFuse.Shape());
      const splitSub = buildSubShapeIndex(oc, splitBox, scope);
      expect(splitSub.faceCount).toBeGreaterThan(6); // 未統一前有共面分割面

      // 選取頂面 y=0 側被切分為兩段的兩條共線頂邊，以及對側邊執行多邊倒角
      const topFrontEdges: number[] = [];
      for (let i = 0; i < splitSub.edgeCount; i++) {
        const edge = scope.track(oc.TopoDS.Edge_1(splitSub.edges[i]));
        const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const uMid = (curve.FirstParameter() + curve.LastParameter()) * 0.5;
        const pMid = scope.track(curve.Value(uMid));
        if (Math.abs(pMid.Z() - 20) < 1e-3 && Math.abs(pMid.Y()) < 1e-3) {
          topFrontEdges.push(i);
        }
      }
      expect(topFrontEdges.length).toBeGreaterThanOrEqual(2);

      const refs = topFrontEdges.map((idx) =>
        createTopoSubShapeRef(oc, splitBox, 'EDGE', idx, 'split-box', `split-box:Edge:${idx}`, scope)
      );

      const chamfered = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'CHAMFER',
            baseShape: splitBox,
            distance: 2,
            targetEdges: refs,
          },
          scope
        )
      );
      const chChk = scope.track(new oc.BRepCheck_Analyzer(chamfered, true));
      expect(chChk.IsValid_1(chamfered)).toBe(true);
      // 40*20*20 - 0.5*2*2*40 = 16000 - 80 = 15920
      expect(Math.abs(computeVolume(oc, chamfered, scope) - 15920)).toBeLessThan(1e-2);

      // 同步驗證對同一共面碎邊集執行 FILLET 亦能通過 BRepCheck
      const filleted = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: splitBox,
            radius: 2,
            targetEdges: refs,
          },
          scope
        )
      );
      const flChk = scope.track(new oc.BRepCheck_Analyzer(filleted, true));
      expect(flChk.IsValid_1(filleted)).toBe(true);
      // 16000 - (1 - pi/4)*4*40 ≈ 16000 - 34.336 = 15965.664
      expect(Math.abs(computeVolume(oc, filleted, scope) - 15965.664)).toBeLessThan(0.5);
    } finally {
      scope.dispose();
    }
  });

  it('4. 多邊與雙距離倒角執行與過大倒角距離拒收驗證', () => {
    const scope = new OCCTScope();
    try {
      const f = makeWireFaces(oc, makeRectLines('ch', 0, 0, 20, 20), SKETCH_PLANE_FRONT, scope)[0];
      const box = scope.track(makePrism(oc, { profileShape: f, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope));
      const sub = buildSubShapeIndex(oc, box, scope);

      // 選取頂面 (z=10) 全 4 條邊進行雙距離倒角 (d1=1, d2=2, 參照面為頂面)
      const topIdx = findTopFaceIndex(oc, box, 10, scope);
      const topFaceRef = createTopoSubShapeRef(oc, box, 'FACE', topIdx, 'box', `box:Face:${topIdx}`, scope);
      const topEdgeIndices: number[] = [];
      for (let i = 0; i < sub.edgeCount; i++) {
        const edge = scope.track(oc.TopoDS.Edge_1(sub.edges[i]));
        const curve = scope.track(new oc.BRepAdaptor_Curve_2(edge));
        const uMid = (curve.FirstParameter() + curve.LastParameter()) * 0.5;
        const pMid = scope.track(curve.Value(uMid));
        if (Math.abs(pMid.Z() - 10) < 1e-3 && (Math.abs(pMid.X() - 10) < 1e-3 || Math.abs(pMid.Y() - 10) < 1e-3)) {
          topEdgeIndices.push(i);
        }
      }
      expect(topEdgeIndices.length).toBe(4);

      const edgeRefs = topEdgeIndices.map((idx) =>
        createTopoSubShapeRef(oc, box, 'EDGE', idx, 'box', `box:Edge:${idx}`, scope)
      );

      const chamfered = scope.track(
        makeFilletChamfer(
          oc,
          {
            type: 'CHAMFER',
            baseShape: box,
            distance: 1,
            distance2: 2,
            targetEdges: edgeRefs,
            refFaceSubShapeRef: topFaceRef,
          },
          scope
        )
      );
      const chk = scope.track(new oc.BRepCheck_Analyzer(chamfered, true));
      expect(chk.IsValid_1(chamfered)).toBe(true);
      expect(computeVolume(oc, chamfered, scope)).toBeLessThan(4000);
      expect(computeVolume(oc, chamfered, scope)).toBeGreaterThan(3700);

      // 過大倒角距離 (50 mm > 10 mm) 必須明確報錯，絕不靜默回傳錯誤拓撲
      expect(() =>
        makeFilletChamfer(
          oc,
          {
            type: 'CHAMFER',
            baseShape: box,
            distance: 50,
            targetEdges: [edgeRefs[0]],
          },
          scope
        )
      ).toThrow(/Chamfer operation/);
    } finally {
      scope.dispose();
    }
  });

  it('5. 條件式 SetGlue 守衛：純平面共面對接保持 <= 0.01% 精度，曲面組合絕不誤啟 GlueShift', () => {
    const scope = new OCCTScope();
    try {
      const f1 = makeWireFaces(oc, makeRectLines('g1', 0, 0, 20, 20), SKETCH_PLANE_FRONT, scope)[0];
      const f2 = makeWireFaces(oc, makeRectLines('g2', 20, 0, 40, 20), SKETCH_PLANE_FRONT, scope)[0];
      const b1 = scope.track(makePrism(oc, { profileShape: f1, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope));
      const b2 = scope.track(makePrism(oc, { profileShape: f2, normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope));

      const fusedCoincident = scope.track(
        fuseShapes(oc, b1, b2, scope, { glueMode: 'COINCIDENT' })
      );
      const chk1 = scope.track(new oc.BRepCheck_Analyzer(fusedCoincident, true));
      expect(chk1.IsValid_1(fusedCoincident)).toBe(true);
      expect(Math.abs(computeVolume(oc, fusedCoincident, scope) - 8000) / 8000).toBeLessThan(1e-4);

      // 曲面圓柱與方塊聯集即使傳入 glueMode: 'SHIFT'，isPlanarOnlyShape 守衛會阻擋誤啟並維持精確體積
      const cylMaker = scope.track(new oc.BRepPrimAPI_MakeCylinder_1(8, 15));
      const cyl = scope.track(cylMaker.Shape());
      const fusedStd = scope.track(fuseShapes(oc, b1, cyl, scope, { glueMode: 'NONE' }));
      const fusedGuarded = scope.track(fuseShapes(oc, b1, cyl, scope, { glueMode: 'SHIFT' }));
      const vStd = computeVolume(oc, fusedStd, scope);
      const vGuarded = computeVolume(oc, fusedGuarded, scope);
      expect(Math.abs(vGuarded - vStd) / vStd).toBeLessThan(1e-4);
    } finally {
      scope.dispose();
    }
  });

  it('6. 連續 50 次共面 Pocket 與多邊 Chamfer 維持 WASM Heap 零增長', () => {
    const scope = new OCCTScope();
    try {
      const fBase = makeWireFaces(oc, makeRectLines('hb', 0, 0, 30, 30), SKETCH_PLANE_FRONT, scope)[0];
      const base = scope.track(makePrism(oc, { profileShape: fBase, normal: { x: 0, y: 0, z: 1 }, depth: 15 }, scope));
      const topPlane = {
        ...SKETCH_PLANE_FRONT,
        origin: { x: 0, y: 0, z: 15 },
      };
      const fCut = makeWireFaces(oc, makeRectLines('hc', 10, 10, 20, 20), topPlane, scope)[0];
      const baseSub = buildSubShapeIndex(oc, base, scope);
      const edgeRef = createTopoSubShapeRef(oc, base, 'EDGE', 0, 'base', 'base:Edge:0', scope);
      void baseSub;

      const runOnce = () => {
        const inner = new OCCTScope();
        try {
          const tool = inner.track(
            makePrism(
              oc,
              {
                profileShape: fCut,
                normal: topPlane.normal,
                depth: 6,
                isReversed: true,
                startClearance: 0.05,
              },
              inner
            )
          );
          const ch = inner.track(
            makeFilletChamfer(
              oc,
              { type: 'CHAMFER', baseShape: base, distance: 1.5, targetEdges: [edgeRef] },
              inner
            )
          );
          expect(tool.IsNull()).toBe(false);
          expect(ch.IsNull()).toBe(false);
        } finally {
          inner.dispose();
        }
      };

      for (let i = 0; i < 3; i++) runOnce();
      const heapBefore = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      for (let i = 0; i < 50; i++) runOnce();
      const heapAfter = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      expect(heapAfter).toBe(heapBefore);
    } finally {
      scope.dispose();
    }
  });
});
