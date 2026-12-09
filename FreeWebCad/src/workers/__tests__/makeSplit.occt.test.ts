/**
 * Task 3.57 真實 OpenCASCADE WASM 實體分割與布林碎片化驗收套件：
 * 1. SPLIT 單刀切除與保留切換：斜基準面 & 翹曲 MakeFilling 曲面切割 20x20x20 方塊，
 *    驗證 chunks=2、體積和=8000±0.1 mm³、分別保留 #0 / #1 匯出 STEP AP214 並重讀檢驗
 * 2. SLICE_APART 多正交面與開放草圖直線象限切片：驗證 4 塊各 2000±0.1 mm³ 獨立合法實心、
 *    STEP MANIFOLD_SOLID_BREP 計數=4 與重讀還原
 * 3. BOOLEAN_FRAGMENTS 重疊實體拓撲拆解（方塊+方塊、方塊+圓柱）與 DAGEngine 整合（含消耗切割曲面隱藏）
 * 4. OCCTScope 100 次迴圈壓測 WASM 記憶體零洩漏
 * File: FreeWebCad/src/workers/__tests__/makeSplit.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import { makeSplit } from '../cad/operations/makeSplit';
import { makeSurfaceFill } from '../cad/operations/makeSurface';
import { fuseShapes, extractSolidsFromShape } from '../cad/operations/booleanOps';
import { exportStepFromShapes, exportStepFromDoc } from '../cad/io/stepWriter';
import { loadStepToMesh, readStepStream } from '../cad/io/stepReader';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { DocumentTree } from '../../types/document';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge } from '../../types/occ';

function computeSignedVolume(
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

function makeLineEdge(
  oc: OpenCascadeInstance,
  p1: [number, number, number],
  p2: [number, number, number],
  scope: OCCTScope
): TopoDS_Edge {
  const gp1 = scope.track(new oc.gp_Pnt_3(p1[0], p1[1], p1[2]));
  const gp2 = scope.track(new oc.gp_Pnt_3(p2[0], p2[1], p2[2]));
  const mkEdge = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(gp1, gp2));
  return scope.track(mkEdge.Edge());
}

function collectEdgeHandles(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Shape[] {
  const edges: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    edges.push(scope.track(exp.Current()));
    exp.Next();
  }
  return edges;
}

describe('Task 3.57: OCCT Split Body / Slice Apart / Boolean Fragments', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('1. SPLIT 單刀切除與保留切換 (斜基準面與翹曲 MakeFilling 曲面)', () => {
    const scope = new OCCTScope();
    try {
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      const box = scope.track(mkBox.Shape());

      // A. 以斜基準面分割 20x20x20 方塊
      const normLen = Math.hypot(1, 0, 0.3);
      const tiltedPlane: SketchPlaneDefinition = {
        id: 'plane-tilted',
        name: 'Tilted Plane',
        origin: { x: 10, y: 10, z: 10 },
        normal: { x: 1 / normLen, y: 0, z: 0.3 / normLen },
        xDir: { x: 0, y: 1, z: 0 },
        yDir: { x: -0.3 / normLen, y: 0, z: 1 / normLen },
      };

      const fullSplit = makeSplit(
        oc,
        {
          mode: 'SPLIT',
          targetSolids: [box],
          tools: [{ kind: 'DATUM_PLANE', plane: tiltedPlane }],
        },
        scope
      );
      scope.track(fullSplit.shape);

      expect(fullSplit.chunks).toHaveLength(2);
      const sumVol = fullSplit.chunks.reduce((acc, c) => acc + c.volume, 0);
      expect(Math.abs(sumVol - 8000.0)).toBeLessThan(0.1);

      const splitSolids = extractSolidsFromShape(oc, fullSplit.shape, scope);
      expect(splitSolids).toHaveLength(2);
      for (const s of splitSolids) {
        const chk = scope.track(new oc.BRepCheck_Analyzer(s, true));
        expect(chk.IsValid_1(s)).toBe(true);
      }

      // 僅保留 Chunk #0 vs 僅保留 Chunk #1 + STEP AP214 匯出與重讀
      const keep0 = makeSplit(
        oc,
        {
          mode: 'SPLIT',
          targetSolids: [box],
          tools: [{ kind: 'DATUM_PLANE', plane: tiltedPlane }],
          keptBodyIndices: [0],
        },
        scope
      );
      scope.track(keep0.shape);
      expect(extractSolidsFromShape(oc, keep0.shape, scope)).toHaveLength(1);
      const vol0 = Math.abs(computeSignedVolume(oc, keep0.shape, scope));
      expect(Math.abs(vol0 - fullSplit.chunks[0].volume)).toBeLessThan(0.05);

      const keep1 = makeSplit(
        oc,
        {
          mode: 'SPLIT',
          targetSolids: [box],
          tools: [{ kind: 'DATUM_PLANE', plane: tiltedPlane }],
          keptBodyIndices: [1],
        },
        scope
      );
      scope.track(keep1.shape);
      expect(extractSolidsFromShape(oc, keep1.shape, scope)).toHaveLength(1);
      const vol1 = Math.abs(computeSignedVolume(oc, keep1.shape, scope));
      expect(Math.abs(vol1 - fullSplit.chunks[1].volume)).toBeLessThan(0.05);
      expect(Math.abs(vol0 + vol1 - 8000.0)).toBeLessThan(0.1);

      for (const [label, keptShape, expectedVol] of [
        ['chunk0', keep0.shape, vol0],
        ['chunk1', keep1.shape, vol1],
      ] as const) {
        const stepBytes = exportStepFromShapes(oc, [keptShape]);
        expect(stepBytes.byteLength).toBeGreaterThan(200);
        const reloadedShape = scope.track(readStepStream(oc, stepBytes));
        expect(extractSolidsFromShape(oc, reloadedShape, scope)).toHaveLength(1);
        const reloadedVol = Math.abs(computeSignedVolume(oc, reloadedShape, scope));
        expect(Math.abs(reloadedVol - expectedVol)).toBeLessThan(0.1);
        const mesh = loadStepToMesh(oc, `reloaded-${label}`, stepBytes, false);
        expect(mesh.facePositions.length).toBeGreaterThan(0);
        expect(mesh.faceIndices.length).toBeGreaterThan(0);
      }

      // B. 以尺寸較小的翹曲 MakeFilling 自由曲面配合 autoExtendTools=true 分割方塊
      const e1 = makeLineEdge(oc, [2, 2, 10], [18, 2, 11], scope);
      const e2 = makeLineEdge(oc, [18, 2, 11], [18, 18, 10], scope);
      const e3 = makeLineEdge(oc, [18, 18, 10], [2, 18, 11], scope);
      const e4 = makeLineEdge(oc, [2, 18, 11], [2, 2, 10], scope);
      const warpedSurf = scope.track(
        makeSurfaceFill(
          oc,
          {
            boundaries: [
              { edge: e1, continuity: 'C0' },
              { edge: e2, continuity: 'C0' },
              { edge: e3, continuity: 'C0' },
              { edge: e4, continuity: 'C0' },
            ],
            passingPoints: [{ x: 10, y: 10, z: 13 }],
            degree: 3,
            nbPtsOnCur: 15,
            nbIter: 2,
          },
          scope
        )
      );

      const warpedSplit = makeSplit(
        oc,
        {
          mode: 'SPLIT',
          targetSolids: [box],
          tools: [{ kind: 'SURFACE', shape: warpedSurf }],
          autoExtendTools: true,
        },
        scope
      );
      scope.track(warpedSplit.shape);
      expect(warpedSplit.chunks).toHaveLength(2);
      const warpedVolSum = warpedSplit.chunks.reduce((acc, c) => acc + c.volume, 0);
      expect(Math.abs(warpedVolSum - 8000.0)).toBeLessThan(0.1);

      // C. 未貫穿防呆與全部刪除防呆
      const missPlane: SketchPlaneDefinition = {
        id: 'plane-miss',
        name: 'Miss Plane',
        origin: { x: 100, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 },
        xDir: { x: 0, y: 1, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };
      expect(() =>
        makeSplit(
          oc,
          {
            mode: 'SPLIT',
            targetSolids: [box],
            tools: [{ kind: 'DATUM_PLANE', plane: missPlane }],
          },
          scope
        )
      ).toThrow(/未能完全貫穿/);

      expect(() =>
        makeSplit(
          oc,
          {
            mode: 'SPLIT',
            targetSolids: [box],
            tools: [{ kind: 'DATUM_PLANE', plane: tiltedPlane }],
            keptBodyIndices: [],
          },
          scope
        )
      ).toThrow(/至少須保留/);
    } finally {
      scope.dispose();
    }
  });

  it('2. SLICE_APART 多正交面 (X=0) 與開放草圖直線 (Y=0) 四象限切片與 STEP 4 實心輸出', () => {
    const scope = new OCCTScope();
    try {
      const originPnt = scope.track(new oc.gp_Pnt_3(-10, -10, -10));
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_2(originPnt, 20, 20, 20));
      const box = scope.track(mkBox.Shape());

      const planeX0: SketchPlaneDefinition = {
        id: 'plane-x0',
        name: 'X=0',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 },
        xDir: { x: 0, y: 1, z: 0 },
        yDir: { x: 0, y: 0, z: 1 },
      };

      const sketchXYPlane: SketchPlaneDefinition = {
        id: 'plane-xy',
        name: 'XY',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      // 開放草圖直線 Y=0（故意短於方塊測試 autoExtendTools 自動延伸）
      const openCutSketchEntities = [
        {
          id: 'cut-line-y0',
          type: 'LINE' as const,
          start: { x: -4, y: 0 },
          end: { x: 4, y: 0 },
          isConstruction: false,
        },
      ];

      const sliceRes = makeSplit(
        oc,
        {
          mode: 'SLICE_APART',
          targetSolids: [box],
          tools: [
            { kind: 'DATUM_PLANE', plane: planeX0 },
            { kind: 'SKETCH', entities: openCutSketchEntities, plane: sketchXYPlane },
          ],
          autoExtendTools: true,
        },
        scope
      );
      scope.track(sliceRes.shape);

      expect(sliceRes.chunks).toHaveLength(4);
      const solids = extractSolidsFromShape(oc, sliceRes.shape, scope);
      expect(solids).toHaveLength(4);

      for (let i = 0; i < solids.length; i++) {
        const chk = scope.track(new oc.BRepCheck_Analyzer(solids[i], true));
        expect(chk.IsValid_1(solids[i])).toBe(true);
        const vol = Math.abs(computeSignedVolume(oc, solids[i], scope));
        expect(Math.abs(vol - 2000.0)).toBeLessThan(0.1);
        expect(Math.abs(sliceRes.chunks[i].volume - 2000.0)).toBeLessThan(0.1);
      }

      // STEP AP214 匯出檢驗 MANIFOLD_SOLID_BREP 計數 === 4，且 loadStepToMesh / readStepStream 完整還原 4 個實心
      const stepBytes = exportStepFromShapes(oc, [sliceRes.shape]);
      const stepTxt = new TextDecoder().decode(stepBytes);
      const manifoldMatches = stepTxt.match(/MANIFOLD_SOLID_BREP/g) ?? [];
      expect(manifoldMatches).toHaveLength(4);

      const reloaded = scope.track(readStepStream(oc, stepBytes));
      expect(extractSolidsFromShape(oc, reloaded, scope)).toHaveLength(4);
      const reloadedMesh = loadStepToMesh(oc, 'slice-apart-step', stepBytes, false);
      expect(reloadedMesh.facePositions.length).toBeGreaterThan(0);
    } finally {
      scope.dispose();
    }
  });

  it('3. BOOLEAN_FRAGMENTS 兩重疊實體拓撲拆解與 DAGEngine 消耗切割曲面整合', () => {
    const scope = new OCCTScope();
    try {
      // A. 兩重疊方塊 A & B
      const mkBoxA = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 20));
      const boxA = scope.track(mkBoxA.Shape());

      const pB = scope.track(new oc.gp_Pnt_3(10, 0, 0));
      const mkBoxB = scope.track(new oc.BRepPrimAPI_MakeBox_2(pB, 20, 20, 20));
      const boxB = scope.track(mkBoxB.Shape());

      const fragBoxRes = makeSplit(
        oc,
        {
          mode: 'BOOLEAN_FRAGMENTS',
          targetSolids: [boxA, boxB],
        },
        scope
      );
      scope.track(fragBoxRes.shape);

      expect(fragBoxRes.chunks).toHaveLength(3);
      const fragSolids = extractSolidsFromShape(oc, fragBoxRes.shape, scope);
      expect(fragSolids).toHaveLength(3);

      const fusedBoxes = scope.track(fuseShapes(oc, boxA, boxB, scope));
      const fusedBoxVol = Math.abs(computeSignedVolume(oc, fusedBoxes, scope));
      const totalFragBoxVol = fragBoxRes.chunks.reduce((acc, c) => acc + c.volume, 0);
      expect(Math.abs(totalFragBoxVol - fusedBoxVol)).toBeLessThan(0.05);

      for (const s of fragSolids) {
        const chk = scope.track(new oc.BRepCheck_Analyzer(s, true));
        expect(chk.IsValid_1(s)).toBe(true);
      }

      // 確認相鄰碎片 (Chunk #0 與 #1、#1 與 #2) 共享拓撲邊界
      const e0 = collectEdgeHandles(oc, fragSolids[0], scope);
      const e1 = collectEdgeHandles(oc, fragSolids[1], scope);
      const e2 = collectEdgeHandles(oc, fragSolids[2], scope);
      const shared01 = e0.some((a) => e1.some((b) => a.IsSame?.(b)));
      const shared12 = e1.some((a) => e2.some((b) => a.IsSame?.(b)));
      expect(shared01).toBe(true);
      expect(shared12).toBe(true);

      // B. 方塊 A + 重疊偏心圓柱 B
      const cylAx = scope.track(
        new oc.gp_Ax2_3(
          scope.track(new oc.gp_Pnt_3(20, 10, 0)),
          scope.track(new oc.gp_Dir_4(0, 0, 1))
        )
      );
      const mkCyl = scope.track(new oc.BRepPrimAPI_MakeCylinder_3!(cylAx, 8, 20));
      const cylB = scope.track(mkCyl.Shape());

      const fragCylRes = makeSplit(
        oc,
        {
          mode: 'BOOLEAN_FRAGMENTS',
          targetSolids: [boxA, cylB],
        },
        scope
      );
      scope.track(fragCylRes.shape);

      expect(fragCylRes.chunks).toHaveLength(3);
      const cylFragSolids = extractSolidsFromShape(oc, fragCylRes.shape, scope);
      expect(cylFragSolids).toHaveLength(3);
      const fusedBoxCyl = scope.track(fuseShapes(oc, boxA, cylB, scope));
      const fusedBoxCylVol = Math.abs(computeSignedVolume(oc, fusedBoxCyl, scope));
      const totalCylFragVol = fragCylRes.chunks.reduce((acc, c) => acc + c.volume, 0);
      expect(Math.abs(totalCylFragVol - fusedBoxCylVol)).toBeLessThan(0.05);

      // C. DAGEngine 整合：Pad 方塊 + SURFACE_EXTRUDE 切刀 + SPLIT_BODY (consumeCuttingSurfaces=true)
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);
      const doc: DocumentTree = {
        id: 'doc-split-dag',
        name: 'SplitDAG',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: {
              position: { x: 0, y: 0, z: 0 },
              rotation: { x: 0, y: 0, z: 0, w: 1 },
            },
            tipFeatureId: null,
            features: [
              ...getDefaultDatumPlanes(),
              {
                id: 'sk-box',
                name: 'SketchBox',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: {
                  id: 'plane-front',
                  name: 'Front',
                  origin: { x: 0, y: 0, z: 0 },
                  normal: { x: 0, y: 0, z: 1 },
                  xDir: { x: 1, y: 0, z: 0 },
                  yDir: { x: 0, y: 1, z: 0 },
                },
                entities: {
                  l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
                  l2: { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 20 }, isConstruction: false },
                  l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 20 }, end: { x: 0, y: 20 }, isConstruction: false },
                  l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 20 }, end: { x: 0, y: 0 }, isConstruction: false },
                },
                constraints: {},
              },
              {
                id: 'pad-1',
                name: 'Pad1',
                type: 'PAD',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-box',
                depth: 20,
                isSymmetric: false,
                isReversed: false,
              },
              {
                id: 'sk-cut',
                name: 'SketchCut',
                type: 'SKETCH',
                isVisible: false,
                isSuppressed: false,
                supportPlaneId: 'plane-front',
                plane: {
                  id: 'plane-front',
                  name: 'Front',
                  origin: { x: 0, y: 0, z: 0 },
                  normal: { x: 0, y: 0, z: 1 },
                  xDir: { x: 1, y: 0, z: 0 },
                  yDir: { x: 0, y: 1, z: 0 },
                },
                entities: {
                  c1: { id: 'c1', type: 'LINE', start: { x: 10, y: -5 }, end: { x: 10, y: 25 }, isConstruction: false },
                },
                constraints: {},
              },
              {
                id: 'surf-cut',
                name: 'CutSurf1',
                type: 'SURFACE_EXTRUDE',
                isVisible: true,
                isSuppressed: false,
                sketchId: 'sk-cut',
                depth: 25,
                isSymmetric: true,
              },
              {
                id: 'split-1',
                name: 'Split1',
                type: 'SPLIT_BODY',
                isVisible: true,
                isSuppressed: false,
                mode: 'SLICE_APART',
                tools: [
                  {
                    id: 'tool-surf-cut',
                    toolType: 'SURFACE',
                    featureId: 'surf-cut',
                  },
                ],
                consumeCuttingSurfaces: true,
                autoExtendTools: true,
              },
            ],
          },
        ],
      };

      const payloads = dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata();
      expect(meta?.featureErrors).toEqual({});
      expect(meta?.tipFeatureId).toBe('split-1');
      // 消耗的曲面不得出現在獨立曲面網格輸出中
      expect(payloads.some((p) => p.featureId === 'surf-cut')).toBe(false);
      expect(payloads.some((p) => p.featureId === 'split-1')).toBe(true);

      const splitTip = registry.get('split-1');
      expect(splitTip).toBeDefined();
      expect(extractSolidsFromShape(oc, splitTip!, scope)).toHaveLength(2);

      const docStepBytes = exportStepFromShapes(oc, [splitTip!]);
      const docStepText = new TextDecoder().decode(docStepBytes);
      expect(docStepText.match(/MANIFOLD_SOLID_BREP/g) ?? []).toHaveLength(2);
      // 順便確認 exportStepFromDoc 在無全域 registry 寫入時不會崩潰
      expect(exportStepFromDoc(oc, doc)).toBeInstanceOf(Uint8Array);

      registry.clear();
      dag.clearFeatureTools();
    } finally {
      scope.dispose();
    }
  });

  it('4. OCCTScope 100 次迴圈壓測 WASM 記憶體零洩漏', async () => {
    const freshOc = await loadFreshOCCT();
    const getHeapUsed = () => {
      const wasmMem = (freshOc as unknown as { HEAPU8?: Uint8Array }).HEAPU8;
      return wasmMem ? wasmMem.byteLength : 0;
    };

    const runIteration = () => {
      const scope = new OCCTScope();
      try {
        const mkA = scope.track(new freshOc.BRepPrimAPI_MakeBox_1(20, 20, 20));
        const boxA = scope.track(mkA.Shape());
        const pB = scope.track(new freshOc.gp_Pnt_3(10, 0, 0));
        const mkB = scope.track(new freshOc.BRepPrimAPI_MakeBox_2(pB, 20, 20, 20));
        const boxB = scope.track(mkB.Shape());

        const cutPlane: SketchPlaneDefinition = {
          id: 'p-iter',
          name: 'IterPlane',
          origin: { x: 10, y: 10, z: 10 },
          normal: { x: 1, y: 0, z: 0 },
          xDir: { x: 0, y: 1, z: 0 },
          yDir: { x: 0, y: 0, z: 1 },
        };

        const splitRes = makeSplit(
          freshOc,
          {
            mode: 'SPLIT',
            targetSolids: [boxA],
            tools: [{ kind: 'DATUM_PLANE', plane: cutPlane }],
            keptBodyIndices: [0],
          },
          scope
        );
        scope.track(splitRes.shape);
        expect(splitRes.chunks).toHaveLength(2);

        const fragRes = makeSplit(
          freshOc,
          {
            mode: 'BOOLEAN_FRAGMENTS',
            targetSolids: [boxA, boxB],
          },
          scope
        );
        scope.track(fragRes.shape);
        expect(fragRes.chunks).toHaveLength(3);
      } finally {
        scope.dispose();
      }
    };

    // Warm-up 5 rounds
    for (let w = 0; w < 5; w++) {
      runIteration();
    }

    const heapBefore = getHeapUsed();
    for (let i = 0; i < 100; i++) {
      runIteration();
    }
    const heapAfter = getHeapUsed();
    expect(heapAfter).toBe(heapBefore);
  }, 180000);
});
