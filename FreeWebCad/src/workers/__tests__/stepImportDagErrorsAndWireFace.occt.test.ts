/**
 * Task 3.32 真實 OCCT WASM 整合驗收測試：
 * 1. [N-01] STEP 匯入實體持久化 (IMPORTED_SOLID)，經 setDocument / recomputeDocument 不消失且支援下游草圖/除料/圓角/Rollback
 * 2. [N-09 & N-10] WCAD 網格快取讀寫閉環與多 PartBody 文件完整重算 (視埠網格與 STEP/STL 匯出一致)
 * 3. [N-06 & N-11] DAG 特徵級錯誤顯式回報 (featureErrors / featureStatuses / FeatureManagerTree 警示) 與拔模 (DraftAngle) 失敗禁止靜默吞錯
 * 4. [P0-07, P2-07, P2-08] makeWireFaces 相交圓預檢攔截與相切凹孔區域內縮防護
 *
 * File: FreeWebCad/src/workers/__tests__/stepImportDagErrorsAndWireFace.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  SketchFeature,
  PadFeature,
  PocketFeature,
  FilletFeature,
  ImportedSolidFeature,
  isSolidFeature,
} from '../../types/features';
import { SketchEntity, SketchLineEntity, SketchCircleEntity } from '../../types/sketch';
import { SKETCH_PLANE_FRONT, project3Dto2D } from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry, shapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine, extractPlaneFromSolidFace } from '../cad/DAGEngine';
import { createTopoSubShapeRef } from '../cad/TNPEngine';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { makePrism } from '../cad/operations/makePrism';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { exportStepFromShapes, exportStepFromDoc } from '../cad/io/stepWriter';
import { readStepStream } from '../cad/io/stepReader';
import { exportStlFromDoc } from '../cad/io/stlWriter';
import { cadWorkerAPI } from '../cad/cad.worker';
import { workerPool } from '../workerPool';
import { useCadStore } from '../../store/useCadStore';
import { useUIStore } from '../../store/useUIStore';
import { useSketchStore } from '../../store/useSketchStore';
import { useHistoryStore } from '../../store/useHistoryStore';
import { importStepFileBuffer, importWcadFileBuffer } from '../../ui/Dialogs/OpenFileDialog';
import { serializeDocumentToWcad } from '../../ui/Dialogs/ExportDialog';
import { FeatureManagerTree } from '../../ui/LeftPanel/FeatureManagerTree';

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

function makeRectSketch(
  id: string,
  name: string,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): SketchFeature {
  const lines = makeRectLines(id, x1, y1, x2, y2);
  const entities: Record<string, SketchEntity> = {};
  for (const l of lines) entities[l.id] = l;
  return {
    id,
    name,
    type: 'SKETCH',
    isVisible: false,
    isSuppressed: false,
    supportPlaneId: 'plane-front',
    plane: { ...SKETCH_PLANE_FRONT },
    entities,
    constraints: {},
  };
}

function computeSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    (oc.BRepGProp.VolumeProperties_1 as unknown as (...args: unknown[]) => number)(
      shape,
      props,
      false,
      false,
      false
    );
  } catch {
    (oc.BRepGProp.VolumeProperties_1 as unknown as (...args: unknown[]) => number)(
      shape,
      props,
      false,
      false
    );
  }
  return props.Mass();
}

function findPlanarTopFaceIndex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const index = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < index.faceCount; i++) {
    const pln = extractPlaneFromSolidFace(oc, shape, i, scope);
    if (pln && Math.abs(pln.normal.z - 1) < 1e-3 && Math.abs(pln.origin.z - 20) < 1e-2) {
      return i;
    }
  }
  for (let i = 0; i < index.faceCount; i++) {
    const pln = extractPlaneFromSolidFace(oc, shape, i, scope);
    if (pln) return i;
  }
  throw new Error('No planar face found on STEP solid');
}

function findEdgeOfLength(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetLength: number,
  scope: OCCTScope
): number {
  const index = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < index.edgeCount; i++) {
    const topoEdge = oc.TopoDS.Edge_1(index.edges[i]);
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(topoEdge, props, false, false);
    if (Math.abs(props.Mass() - targetLength) < 1e-2) {
      return i;
    }
  }
  throw new Error(`No edge with length ${targetLength} found`);
}

describe('Task 3.32: STEP/WCAD Import Closure, Multi-Body Recompute, Explicit DAG Errors & WireFace Safety', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
    await cadWorkerAPI.initKernel();
  }, 120000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await cadWorkerAPI.disposeAll();
    shapeRegistry.clear();
    useHistoryStore.getState().clearHistory();
    useSketchStore.getState().resetSketch();
    useUIStore.getState().closePropertyManager();
    useCadStore.getState().createNewDocument('ResetPart');
  });

  // =========================================================================
  // 1. N-01: STEP 匯入實體持久化 (IMPORTED_SOLID) 與後續參數化編輯閉環
  // =========================================================================
  describe('1. N-01: STEP Import Persistence & Downstream Parametric Editing', () => {
    it('1.1 importStepFileBuffer 建立 IMPORTED_SOLID 並經 setDocument + recomputeDocument 後網格不消失', async () => {
      const scope = new OCCTScope();
      let stepBytes: Uint8Array;
      try {
        const faces = makeWireFaces(oc, makeRectLines('step-src', 0, 0, 40, 40), SKETCH_PLANE_FRONT, scope);
        const box = makePrism(
          oc,
          { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 },
          scope
        );
        stepBytes = exportStepFromShapes(oc, [box]);
        expect(stepBytes.byteLength).toBeGreaterThan(100);
      } finally {
        scope.dispose();
      }

      // 將 workerPool.getCADWorker() 指向真實 cadWorkerAPI，驗證完整前端匯入流程
      vi.spyOn(workerPool, 'getCADWorker').mockReturnValue(
        cadWorkerAPI as unknown as ReturnType<typeof workerPool.getCADWorker>
      );

      const stepBuffer = stepBytes.buffer.slice(
        stepBytes.byteOffset,
        stepBytes.byteOffset + stepBytes.byteLength
      ) as ArrayBuffer;

      const importedPayload = await importStepFileBuffer('TestBlock.step', stepBuffer);
      expect(importedPayload).not.toBeNull();
      expect(importedPayload!.facePositions.length).toBeGreaterThan(0);

      const doc = useCadStore.getState().document;
      expect(doc).not.toBeNull();
      const body = doc!.bodies[0];
      const importedFeat = body.features.find((f) => f.type === 'IMPORTED_SOLID') as
        | ImportedSolidFeature
        | undefined;
      expect(importedFeat).toBeDefined();
      expect(importedFeat!.sourceFormat).toBe('STEP');
      expect(importedFeat!.sourceFileName).toBe('TestBlock.step');
      expect(isSolidFeature(importedFeat!)).toBe(true);
      expect(body.tipFeatureId).toBe(importedFeat!.id);

      // 模擬 setDocument() 觸發背景 recomputeDocument() 後，實體必須依然穩固存在於視埠與 DAG 中
      await useCadStore.getState().recomputeDocument();
      const payloadsAfterRecompute = useCadStore.getState().meshPayloads;
      expect(payloadsAfterRecompute.length).toBe(1);
      expect(payloadsAfterRecompute[0].featureId).toBe(importedFeat!.id);
      expect(payloadsAfterRecompute[0].facePositions.length).toBeGreaterThan(0);
      expect(useCadStore.getState().featureErrors).toEqual({});
    });

    it('1.2 匯入之 STEP 實體支援表面開草圖除料 (Pocket)、邊線倒圓角 (Fillet) 與 Rollback 回溯', async () => {
      const registry = new ShapeRegistry();
      const dag = new DAGEngine(registry);
      const scope = new OCCTScope();

      try {
        const faces = makeWireFaces(oc, makeRectLines('step-base', 0, 0, 40, 40), SKETCH_PLANE_FRONT, scope);
        const box = makePrism(
          oc,
          { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 },
          scope
        );
        const stepBytes = exportStepFromShapes(oc, [box]);

        // 將 STEP 載入獨立 registry，模擬 CAD Worker 已載入 B-Rep
        const loadedShape = readStepStream(oc, stepBytes);
        registry.set('step-feat-1', loadedShape);

        const topFaceIdx = findPlanarTopFaceIndex(oc, loadedShape, scope);
        const topFaceRef = createTopoSubShapeRef(
          oc,
          loadedShape,
          'FACE',
          topFaceIdx,
          'step-feat-1',
          `step-feat-1:Face:${topFaceIdx}`,
          scope
        );
        const topPlane = extractPlaneFromSolidFace(oc, loadedShape, topFaceIdx, scope)!;
        expect(topPlane).not.toBeNull();

        const center2D = project3Dto2D({ x: 20, y: 20, z: 20 }, topPlane);
        const pocketSketch: SketchFeature = {
          id: 'sk-on-step',
          name: 'STEP表面草圖',
          type: 'SKETCH',
          isVisible: false,
          isSuppressed: false,
          supportPlaneId: topFaceRef.persistentId,
          supportFaceRef: topFaceRef,
          plane: topPlane,
          entities: Object.fromEntries(
            makeRectLines(
              'hole',
              center2D.x - 10,
              center2D.y - 10,
              center2D.x + 10,
              center2D.y + 10
            ).map((l) => [l.id, l])
          ),
          constraints: {},
        };

        const pocketFeat: PocketFeature = {
          id: 'pocket-on-step',
          name: '貫穿除料',
          type: 'POCKET',
          isVisible: true,
          isSuppressed: false,
          sketchId: pocketSketch.id,
          depth: 20,
          isThroughAll: true,
          isReversed: true,
        };

        const edgeIdx = findEdgeOfLength(oc, loadedShape, 40, scope);
        const edgeRef = createTopoSubShapeRef(
          oc,
          loadedShape,
          'EDGE',
          edgeIdx,
          'step-feat-1',
          `step-feat-1:Edge:${edgeIdx}`,
          scope
        );

        const filletFeat: FilletFeature = {
          id: 'fillet-on-step',
          name: '邊線圓角',
          type: 'FILLET',
          isVisible: true,
          isSuppressed: false,
          radius: 2,
          targetEdges: [edgeRef],
        };

        const importedFeat: ImportedSolidFeature = {
          id: 'step-feat-1',
          name: 'Block.step',
          type: 'IMPORTED_SOLID',
          isVisible: true,
          isSuppressed: false,
          sourceFormat: 'STEP',
          sourceFileName: 'Block.step',
        };

        const doc: DocumentTree = {
          id: 'doc-step-parametric',
          name: 'StepParametric',
          unit: 'MMGS',
          bodies: [
            {
              id: 'body-main',
              name: 'PartBody',
              placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
              tipFeatureId: null,
              features: [...getDefaultDatumPlanes(), importedFeat, pocketSketch, pocketFeat, filletFeat],
            },
          ],
          activeBodyId: 'body-main',
          rollbackIndex: -1,
        };

        const payloadsFull = dag.recomputeDocument(doc, oc);
        expect(payloadsFull.length).toBe(1);
        expect(payloadsFull[0].featureId).toBe('fillet-on-step');
        expect(doc.bodies[0].tipFeatureId).toBe('fillet-on-step');
        const metaFull = dag.getLastRecomputeMetadata();
        expect(metaFull?.featureErrors).toEqual({});

        const filletedShape = registry.get('fillet-on-step')!;
        expect(filletedShape).toBeDefined();
        const volFilleted = computeSolidVolume(oc, filletedShape, scope);
        // 原體積 40*40*20=32000，扣除 20*20*20=8000 後為 24000，再經 R=2 圓角略微減少
        expect(volFilleted).toBeLessThan(24000);
        expect(volFilleted).toBeGreaterThan(23500);

        // 回溯至 STEP 原始特徵 (index 3)
        doc.rollbackIndex = 3;
        const payloadsRollback = dag.recomputeDocument(doc, oc);
        expect(payloadsRollback.length).toBe(1);
        expect(payloadsRollback[0].featureId).toBe('step-feat-1');
        expect(doc.bodies[0].tipFeatureId).toBe('step-feat-1');

        // 恢復至末端 (-1)
        doc.rollbackIndex = -1;
        const payloadsRestored = dag.recomputeDocument(doc, oc);
        expect(payloadsRestored.length).toBe(1);
        expect(payloadsRestored[0].featureId).toBe('fillet-on-step');
      } finally {
        registry.clear();
        scope.dispose();
      }
    });
  });

  // =========================================================================
  // 2. N-09 & N-10: WCAD 網格快取閉環與多 Body 文件完整重算
  // =========================================================================
  describe('2. N-09 & N-10: WCAD Mesh Cache Roundtrip & Multi-Body Recompute', () => {
    it('2.1 ExportDialog 匯出 .wcad 包含 meshPayloads，OpenFileDialog 匯入即時回填網格快取', async () => {
      vi.spyOn(workerPool, 'getCADWorker').mockReturnValue(
        cadWorkerAPI as unknown as ReturnType<typeof workerPool.getCADWorker>
      );

      const sk = makeRectSketch('sk-wcad', '草圖1', 0, 0, 30, 30);
      const pad: PadFeature = {
        id: 'pad-wcad',
        name: '伸長1',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: sk.id,
        depth: 15,
        isSymmetric: false,
        isReversed: false,
      };

      const doc: DocumentTree = {
        id: 'doc-wcad-roundtrip',
        name: 'WcadRoundtripPart',
        unit: 'MMGS',
        bodies: [
          {
            id: 'body-main',
            name: 'PartBody',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: pad.id,
            features: [...getDefaultDatumPlanes(), sk, pad],
          },
        ],
        activeBodyId: 'body-main',
        rollbackIndex: -1,
      };

      useCadStore.getState().setDocument(doc);
      await useCadStore.getState().recomputeDocument();
      const originalPayloads = useCadStore.getState().meshPayloads;
      expect(originalPayloads.length).toBe(1);
      expect(originalPayloads[0].facePositions.length).toBeGreaterThan(0);

      // 匯出 .wcad (應打包 meshPayloads)
      const wcadBytes = serializeDocumentToWcad(doc);
      expect(wcadBytes.byteLength).toBeGreaterThan(0);

      // 清空後模擬無 Worker 立即回填，驗證 wcadPkg.meshes 即時恢復不為空
      vi.restoreAllMocks();
      useCadStore.getState().createNewDocument('EmptyPart');
      expect(useCadStore.getState().meshPayloads).toHaveLength(0);

      const wcadBuffer = wcadBytes.buffer.slice(
        wcadBytes.byteOffset,
        wcadBytes.byteOffset + wcadBytes.byteLength
      ) as ArrayBuffer;
      importWcadFileBuffer(wcadBuffer);

      const restoredPayloads = useCadStore.getState().meshPayloads;
      expect(restoredPayloads.length).toBe(1);
      expect(restoredPayloads[0].featureId).toBe(pad.id);
      expect(restoredPayloads[0].facePositions.length).toBe(originalPayloads[0].facePositions.length);
    });

    it('2.2 多 Body 文件重算：activeBody 與其餘未抑制 PartBody 全數重算並與 STEP/STL 匯出一致', () => {
      const sk1 = makeRectSketch('sk-b1', '草圖B1', 0, 0, 20, 20);
      const pad1: PadFeature = {
        id: 'pad-b1',
        name: '本體1伸長',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: sk1.id,
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      };

      const sk2 = makeRectSketch('sk-b2', '草圖B2', 50, 0, 80, 30);
      const pad2: PadFeature = {
        id: 'pad-b2',
        name: '本體2伸長',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: sk2.id,
        depth: 10,
        isSymmetric: false,
        isReversed: false,
      };

      const multiDoc: DocumentTree = {
        id: 'doc-multi-body',
        name: 'MultiBodyPart',
        unit: 'MMGS',
        bodies: [
          {
            id: 'body-1',
            name: '本體1',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), sk1, pad1],
          },
          {
            id: 'body-2',
            name: '本體2',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [sk2, pad2],
          },
        ],
        activeBodyId: 'body-1',
        rollbackIndex: -1,
      };

      const dag = new DAGEngine(shapeRegistry);
      const payloads = dag.recomputeDocument(multiDoc, oc);

      expect(payloads.map((p) => p.featureId).sort()).toEqual(['pad-b1', 'pad-b2']);
      expect(multiDoc.bodies[0].tipFeatureId).toBe('pad-b1');
      expect(multiDoc.bodies[1].tipFeatureId).toBe('pad-b2');

      const meta = dag.getLastRecomputeMetadata();
      expect(meta?.bodyTips).toEqual({ 'body-1': 'pad-b1', 'body-2': 'pad-b2' });
      expect(meta?.featureErrors).toEqual({});

      // 驗證 STEP 匯出包含雙本體總體積 (20*20*10 + 30*30*10 = 4000 + 9000 = 13000 mm³)
      const stepBytes = exportStepFromDoc(oc, multiDoc);
      expect(stepBytes.byteLength).toBeGreaterThan(100);
      const scope = new OCCTScope();
      try {
        const reimported = scope.track(readStepStream(oc, stepBytes));
        const totalVol = computeSolidVolume(oc, reimported, scope);
        expect(Math.abs(totalVol - 13000)).toBeLessThan(1.0);
      } finally {
        scope.dispose();
      }

      // 驗證 STL 匯出包含雙本體三角面
      const stlBuf = exportStlFromDoc(oc, multiDoc, 0.1);
      expect(stlBuf.byteLength).toBeGreaterThan(84);
      const triCount = new DataView(stlBuf).getUint32(80, true);
      expect(triCount).toBeGreaterThanOrEqual(24);
    });
  });

  // =========================================================================
  // 3. N-06 & N-11: DAG 特徵級錯誤顯式標記、UI 渲染與拔模失敗拋錯
  // =========================================================================
  describe('3. N-06 & N-11: Explicit DAG Feature Errors, UI Error Rendering & Draft Failure', () => {
    it('3.1 makePrism 拔模角失效或自交時直接拋出明確錯誤，嚴禁靜默退回直壁實體', () => {
      const scope = new OCCTScope();
      try {
        const faces = makeWireFaces(oc, makeRectLines('draft-fail', -5, -5, 5, 5), SKETCH_PLANE_FRONT, scope);
        expect(faces).toHaveLength(1);

        // 超出幾何範圍角度 (>= 89.9°)
        expect(() =>
          makePrism(
            oc,
            { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20, draftAngle: 95 },
            scope
          )
        ).toThrow(/拔模角度/);

        // 向內收縮角度過大導致於深度 50mm 前壁面自交塌陷 (10x10 矩形向內拔模 60°)
        expect(() =>
          makePrism(
            oc,
            { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 50, draftAngle: 60 },
            scope
          )
        ).toThrow(/拔模/);
      } finally {
        scope.dispose();
      }
    });

    it('3.2 DAG 特徵失敗記錄於 featureErrors / featureStatuses，Store 同步並在 FeatureManagerTree 渲染紅色警示', async () => {
      vi.spyOn(workerPool, 'getCADWorker').mockReturnValue(
        cadWorkerAPI as unknown as ReturnType<typeof workerPool.getCADWorker>
      );

      const skValid = makeRectSketch('sk-ok', '底板草圖', 0, 0, 20, 20);
      const padValid: PadFeature = {
        id: 'pad-ok',
        name: '底板伸長',
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: skValid.id,
        depth: 15,
        isSymmetric: false,
        isReversed: false,
      };
      const badFillet: FilletFeature = {
        id: 'fillet-fail',
        name: '過大圓角',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 5000,
        targetEdges: [
          {
            sourceFeatureId: 'pad-ok',
            subType: 'EDGE',
            localIndex: 0,
            persistentId: 'pad-ok:Edge:0',
            fingerprint: {
              curveType: 'LINE',
              areaOrLength: 20,
              centroid: { x: 10, y: 0, z: 0 },
              normalOrDirection: { x: 1, y: 0, z: 0 },
              adjacentSubShapeHashes: [],
            },
          },
        ],
      };

      const doc: DocumentTree = {
        id: 'doc-dag-err',
        name: 'ErrorReportPart',
        unit: 'MMGS',
        bodies: [
          {
            id: 'body-main',
            name: 'PartBody',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: null,
            features: [...getDefaultDatumPlanes(), skValid, padValid, badFillet],
          },
        ],
        activeBodyId: 'body-main',
        rollbackIndex: -1,
      };

      useCadStore.getState().setDocument(doc);
      await useCadStore.getState().recomputeDocument();

      // 上游實體網格必須保留（無白屏）
      const payloads = useCadStore.getState().meshPayloads;
      expect(payloads.length).toBe(1);
      expect(payloads[0].featureId).toBe('pad-ok');

      // Worker metadata 與 Store featureErrors 必須明確標記失敗特徵
      const meta = await cadWorkerAPI.getLastRecomputeMetadata();
      expect(meta?.featureStatuses?.['pad-ok']).toBe('SUCCESS');
      expect(meta?.featureStatuses?.['fillet-fail']).toBe('FAILED');
      expect(meta?.featureErrors?.['fillet-fail']).toBeTruthy();

      const storeErrors = useCadStore.getState().featureErrors;
      expect(storeErrors['fillet-fail']).toBeTruthy();
      expect(useCadStore.getState().statusMessage).toContain('過大圓角');

      // FeatureManagerTree 必須渲染紅色警示標誌與錯誤訊息文字
      // React 19 renderToStaticMarkup 使用 getServerSnapshot，故傳入當前真實 Store 狀態以驗證 UI 渲染結果
      const currentState = useCadStore.getState();
      const treeHtml = renderToStaticMarkup(
        React.createElement(FeatureManagerTree, {
          documentOverride: currentState.document,
          featureErrorsOverride: currentState.featureErrors,
        })
      );
      expect(treeHtml).toContain('feature-error-icon-fillet-fail');
      expect(treeHtml).toContain('feature-error-msg-fillet-fail');
      expect(treeHtml).toContain('text-red-400');
    });
  });

  // =========================================================================
  // 4. P0-07, P2-07, P2-08: makeWireFaces 相交圓預檢與凹孔相切安全內縮
  // =========================================================================
  describe('4. P0-07, P2-07 & P2-08: makeWireFaces Circle Intersections & Concave Tangent Hole', () => {
    it('4.1 P0-07: 相交雙圓、重疊圓、外切圓與圓交線/圓弧於預檢階段主動拋錯攔截', () => {
      const scope = new OCCTScope();
      try {
        // 1. 交錯雙圓 (Venn diagram)
        const c1: SketchCircleEntity = {
          id: 'c1',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 20,
          isConstruction: false,
        };
        const c2: SketchCircleEntity = {
          id: 'c2',
          type: 'CIRCLE',
          center: { x: 25, y: 0 },
          radius: 20,
          isConstruction: false,
        };
        expect(() => makeWireFaces(oc, [c1, c2], SKETCH_PLANE_FRONT, scope)).toThrow(
          /Self-intersecting wire detected/i
        );

        // 2. 重疊同心等半徑圓
        const cOverlap: SketchCircleEntity = {
          id: 'c-overlap',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 20,
          isConstruction: false,
        };
        expect(() => makeWireFaces(oc, [c1, cOverlap], SKETCH_PLANE_FRONT, scope)).toThrow(
          /Self-intersecting wire detected/i
        );

        // 3. 外切雙圓 (單點 pinch)
        const cExtTan: SketchCircleEntity = {
          id: 'c-ext-tan',
          type: 'CIRCLE',
          center: { x: 40, y: 0 },
          radius: 20,
          isConstruction: false,
        };
        expect(() => makeWireFaces(oc, [c1, cExtTan], SKETCH_PLANE_FRONT, scope)).toThrow(
          /Self-intersecting wire detected/i
        );

        // 4. 圓與矩形邊線交叉
        const rectCrossing = makeRectLines('cross', 5, -10, 50, 30);
        expect(() =>
          makeWireFaces(oc, [c1, ...rectCrossing], SKETCH_PLANE_FRONT, scope)
        ).toThrow(/Self-intersecting wire detected/i);

        // 5. 圓與圓弧交叉
        const crossingArc: SketchEntity = {
          id: 'arc-cross',
          type: 'ARC',
          center: { x: 25, y: 0 },
          radius: 20,
          startAngle: Math.PI * 0.5,
          endAngle: Math.PI * 1.5,
          isConstruction: false,
        };
        expect(() =>
          makeWireFaces(oc, [c1, crossingArc], SKETCH_PLANE_FRONT, scope)
        ).toThrow(/Self-intersecting wire detected/i);
      } finally {
        scope.dispose();
      }
    });

    it('4.2 P2-07: 相切於外框之 L 型凹多邊形內孔安全內縮成面並通過 BRepCheck_Analyzer', () => {
      const scope = new OCCTScope();
      try {
        // 外圍 L 型輪廓：垂直臂 [0..65]x[0..100]，水平足部 [0..100]x[0..30]
        const outerPts = [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
          { x: 100, y: 30 },
          { x: 65, y: 30 },
          { x: 65, y: 100 },
          { x: 0, y: 100 },
        ];
        const outerLines: SketchEntity[] = outerPts.map((p, idx) => ({
          id: `outer-l-${idx}`,
          type: 'LINE',
          start: p,
          end: outerPts[(idx + 1) % outerPts.length],
          isConstruction: false,
        }));

        // 內部 L 型凹孔：重心位於 (53.33, 43.33)（y > 30），且水平足部與外框上邊 y=30 相切於 (60,30)-(95,30)
        // 若採對重心等比縮放，(95, 30) 會向上移動至 y > 30 穿出外框；區域向內法向偏移可保證全頂點位於外框內
        const holePts = [
          { x: 5, y: 5 },
          { x: 95, y: 5 },
          { x: 95, y: 30 },
          { x: 60, y: 30 },
          { x: 60, y: 95 },
          { x: 5, y: 95 },
        ];
        const holeLines: SketchEntity[] = holePts.map((p, idx) => ({
          id: `hole-l-${idx}`,
          type: 'LINE',
          start: p,
          end: holePts[(idx + 1) % holePts.length],
          isConstruction: false,
        }));

        const faces = makeWireFaces(oc, [...outerLines, ...holeLines], SKETCH_PLANE_FRONT, scope);
        expect(faces).toHaveLength(1);
        expect(faces[0].IsNull()).toBe(false);

        const analyzer = scope.track(new oc.BRepCheck_Analyzer(faces[0], true));
        expect(analyzer.IsValid_1(faces[0])).toBe(true);
      } finally {
        scope.dispose();
      }
    });
  });
});
