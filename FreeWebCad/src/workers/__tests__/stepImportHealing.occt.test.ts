/**
 * Task 3.72 真實 OCCT WASM 整合驗收測試：
 * 1. 健康 STEP 實體零額外開銷直通 (HEALTHY_SOLID)
 * 2. 含微小縫隙與開放面集合之 STEP 經漸進容差 Sewing + MakeSolid + OrientClosedSolid 自動修復 (HEALED_SOLID)
 *    並支援下游草圖附著 POCKET 除料與 FILLET 圓角
 * 3. 方向異常之 STEP 實體經 ShapeFix / OrientClosedSolid 修正為正向有效實體
 * 4. 嚴重缺面之開放殼層安全降級為可視曲面 (OPEN_SURFACE_FALLBACK) 且不崩潰
 * 5. 連續 100 次 STEP 修復流程 WASM Heap 零增長
 *
 * File: FreeWebCad/src/workers/__tests__/stepImportHealing.occt.test.ts
 */

import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FilletFeature,
  ImportedSolidFeature,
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
import { makePrism } from '../cad/operations/makePrism';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { collectFaces } from '../cad/operations/makeSurfaceOps';
import { exportStepFromShapes } from '../cad/io/stepWriter';
import {
  healImportedStepShape,
  loadStepToMesh,
  readStepStreamWithHealing,
} from '../cad/io/stepReader';
import { cadWorkerAPI } from '../cad/cad.worker';
import { workerPool } from '../workerPool';
import { importStepFileBuffer } from '../../ui/Dialogs/OpenFileDialog';
import { useUIStore } from '../../store/useUIStore';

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

function computeSignedSolidVolume(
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

function buildCompoundFromShapes(
  oc: OpenCascadeInstance,
  shapes: TopoDS_Shape[],
  scope: OCCTScope
): TopoDS_Shape {
  const rec = oc as unknown as Record<string, unknown>;
  const BuilderCtor = (rec.BRep_Builder_1 ?? rec.BRep_Builder) as new () => {
    MakeCompound: (c: TopoDS_Shape) => void;
    Add: (c: TopoDS_Shape, s: TopoDS_Shape) => void;
    delete: () => void;
  };
  const CompoundCtor = (rec.TopoDS_Compound_1 ?? rec.TopoDS_Compound) as new () => TopoDS_Shape;
  const builder = scope.track(new BuilderCtor());
  const comp = scope.track(new CompoundCtor());
  builder.MakeCompound(comp);
  for (const s of shapes) {
    builder.Add(comp, s);
  }
  return comp;
}

function translateShapeZ(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  dz: number,
  scope: OCCTScope
): TopoDS_Shape {
  const trsf = scope.track(new oc.gp_Trsf_1());
  const vec = scope.track(new oc.gp_Vec_4(0, 0, dz));
  trsf.SetTranslation_1(vec);
  const mkTrsf = scope.track(new oc.BRepBuilderAPI_Transform_2(shape, trsf, true));
  return scope.track(mkTrsf.Shape());
}

function findPlanarTopFaceIndex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  let bestIdx = 0;
  let bestZ = -Infinity;
  for (let i = 0; i < subIndex.faceCount; i++) {
    const face = scope.track(oc.TopoDS.Face_1(subIndex.faces[i]));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
    const pnt = scope.track(props.CentreOfMass());
    if (pnt.Z() > bestZ) {
      bestZ = pnt.Z();
      bestIdx = i;
    }
  }
  return bestIdx;
}

function findLongEdgeIndex(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  minLength: number,
  scope: OCCTScope
): number {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const topoEdge = scope.track(oc.TopoDS.Edge_1(subIndex.edges[i]));
    const props = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.LinearProperties(topoEdge, props, false, false);
    if (props.Mass() >= minLength) {
      return i;
    }
  }
  return 0;
}

describe('Task 3.72: STEP Import Healing & Watertight Solid Pipeline (OCCT)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 60_000);

  afterEach(() => {
    shapeRegistry.clear();
    vi.restoreAllMocks();
  });

  it('1. 健康 STEP 實體應零額外修復直通並回報 HEALTHY_SOLID', () => {
    const scope = new OCCTScope();
    try {
      const faces = makeWireFaces(oc, makeRectLines('healthy', 0, 0, 40, 40), SKETCH_PLANE_FRONT, scope);
      const box = scope.track(
        makePrism(oc, { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 }, scope)
      );
      const stepBytes = exportStepFromShapes(oc, [box]);

      const res = readStepStreamWithHealing(oc, stepBytes);
      scope.track(res.shape);

      expect(res.health.status).toBe('HEALTHY_SOLID');
      expect(res.health.repaired).toBe(false);
      expect(res.health.isValid).toBe(true);
      expect(res.health.solidCount).toBe(1);
      expect(res.health.faceCount).toBe(6);
      expect(res.health.freeEdgeCount).toBe(0);
    } finally {
      scope.dispose();
    }
  });

  it('2. 含 4e-4 mm 縫隙之開放面集合 STEP 經自動縫合升格 Solid 後可通過 BRepCheck 並完成 Pocket 與 Fillet', async () => {
    const scope = new OCCTScope();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    try {
      // 建構 40x40x20 方塊並拆解為 6 個獨立 TopoDS_Face，將頂面微抬 4e-4 mm 模擬商業 CAD 匯出縫隙與開放殼層
      const faces = makeWireFaces(oc, makeRectLines('gap', 0, 0, 40, 40), SKETCH_PLANE_FRONT, scope);
      const box = scope.track(
        makePrism(oc, { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 20 }, scope)
      );
      const boxFaces = collectFaces(oc, box, scope);
      expect(boxFaces.length).toBe(6);

      const shiftedFaces: TopoDS_Shape[] = [];
      for (const f of boxFaces) {
        const props = scope.track(new oc.GProp_GProps_1());
        oc.BRepGProp.SurfaceProperties_1(f, props, false, false);
        const c = scope.track(props.CentreOfMass());
        if (Math.abs(c.Z() - 20) < 1e-3) {
          shiftedFaces.push(translateShapeZ(oc, f, 4e-4, scope));
        } else {
          shiftedFaces.push(f);
        }
      }
      const looseCompound = buildCompoundFromShapes(oc, shiftedFaces, scope);
      const brokenStepBytes = exportStepFromShapes(oc, [looseCompound]);

      // 透過 loadStepToMesh 執行匯入健檢、修復、快取與網格細分
      const payload = loadStepToMesh(oc, 'step-healed-1', brokenStepBytes, false);
      expect(payload.facePositions.length).toBeGreaterThan(0);
      expect(payload.importHealth).toBeDefined();
      expect(payload.importHealth!.status).toBe('HEALED_SOLID');
      expect(payload.importHealth!.repaired).toBe(true);
      expect(payload.importHealth!.solidCount).toBe(1);
      expect(payload.importHealth!.freeEdgeCount).toBe(0);
      expect(payload.importHealth!.isValid).toBe(true);

      // 進一步透過 readStepStreamWithHealing 取得實體存入獨立 DAG registry 進行二次加工
      const healed = readStepStreamWithHealing(oc, brokenStepBytes);
      registry.set('step-healed-1', healed.shape);

      const checker = scope.track(new oc.BRepCheck_Analyzer(healed.shape, true));
      expect(checker.IsValid_1(healed.shape)).toBe(true);

      const topFaceIdx = findPlanarTopFaceIndex(oc, healed.shape, scope);
      const topFaceRef = createTopoSubShapeRef(
        oc,
        healed.shape,
        'FACE',
        topFaceIdx,
        'step-healed-1',
        `step-healed-1:Face:${topFaceIdx}`,
        scope
      );
      const topPlane = extractPlaneFromSolidFace(oc, healed.shape, topFaceIdx, scope);
      expect(topPlane).not.toBeNull();

      const center2D = project3Dto2D({ x: 20, y: 20, z: 20 }, topPlane!);
      const skEntities: Record<string, SketchEntity> = {};
      for (const l of makeRectLines(
        'cut',
        center2D.x - 5,
        center2D.y - 5,
        center2D.x + 5,
        center2D.y + 5
      )) {
        skEntities[l.id] = l;
      }

      const skFeat: SketchFeature = {
        id: 'sk-on-healed',
        name: '表面草圖',
        type: 'SKETCH',
        isVisible: false,
        isSuppressed: false,
        supportPlaneId: topFaceRef.persistentId,
        supportFaceRef: topFaceRef,
        plane: topPlane!,
        entities: skEntities,
        constraints: {},
      };

      const pocketFeat: PocketFeature = {
        id: 'pocket-on-healed',
        name: '盲孔除料',
        type: 'POCKET',
        isVisible: true,
        isSuppressed: false,
        sketchId: skFeat.id,
        depth: 10,
        isThroughAll: false,
        isReversed: true,
      };

      const edgeIdx = findLongEdgeIndex(oc, healed.shape, 35, scope);
      const edgeRef = createTopoSubShapeRef(
        oc,
        healed.shape,
        'EDGE',
        edgeIdx,
        'step-healed-1',
        `step-healed-1:Edge:${edgeIdx}`,
        scope
      );
      const filletFeat: FilletFeature = {
        id: 'fillet-on-healed',
        name: '邊線圓角',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 2,
        targetEdges: [edgeRef],
      };

      const importedFeat: ImportedSolidFeature = {
        id: 'step-healed-1',
        name: 'BrokenGap.step',
        type: 'IMPORTED_SOLID',
        isVisible: true,
        isSuppressed: false,
        sourceFormat: 'STEP',
        sourceFileName: 'BrokenGap.step',
      };

      const doc: DocumentTree = {
        id: 'doc-healed-test',
        name: 'HealedStepTest',
        unit: 'MMGS',
        activeBodyId: 'body-1',
        rollbackIndex: -1,
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: filletFeat.id,
            features: [...getDefaultDatumPlanes(), importedFeat, skFeat, pocketFeat, filletFeat],
          },
        ],
      };

      const meshes = dag.recomputeDocument(doc, oc);
      const meta = dag.getLastRecomputeMetadata();
      expect(meta?.featureErrors ?? {}).toEqual({});
      expect(meta?.featureStatuses?.[pocketFeat.id]).toBe('SUCCESS');
      expect(meta?.featureStatuses?.[filletFeat.id]).toBe('SUCCESS');
      expect(meshes.length).toBe(1);

      const finalSolid = registry.get(filletFeat.id);
      expect(finalSolid).toBeDefined();
      const finalChk = scope.track(new oc.BRepCheck_Analyzer(finalSolid!, true));
      expect(finalChk.IsValid_1(finalSolid!)).toBe(true);

      const finalVol = computeSignedSolidVolume(oc, finalSolid!, scope);
      // 理論：40*40*20 - 10*10*10 - (1 - pi/4)*2^2*40 ≈ 32000 - 1000 - 34.336 ≈ 30965.66
      expect(finalVol).toBeGreaterThan(30800);
      expect(finalVol).toBeLessThan(31100);
    } finally {
      registry.clear();
      scope.dispose();
    }
  });

  it('3. 反向法向之實體應經 OrientClosedSolid / ShapeFix 修正為正向有效實體', () => {
    const scope = new OCCTScope();
    try {
      const faces = makeWireFaces(oc, makeRectLines('inv', 0, 0, 20, 20), SKETCH_PLANE_FRONT, scope);
      const box = scope.track(
        makePrism(oc, { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope)
      );
      const reversedBox = scope.track(box.Reversed!());
      expect(computeSignedSolidVolume(oc, reversedBox, scope)).toBeLessThan(0);

      const res = healImportedStepShape(oc, reversedBox, scope);
      if (res.shape !== reversedBox) {
        scope.track(res.shape);
      }
      expect(res.health.isValid).toBe(true);
      expect(res.health.solidCount).toBe(1);
      expect(computeSignedSolidVolume(oc, res.shape, scope)).toBeGreaterThan(3999);
    } finally {
      scope.dispose();
    }
  });

  it('4. 嚴重缺面之開放殼層 STEP 應安全降級載入為 OPEN_SURFACE_FALLBACK 且不崩潰，並回饋狀態訊息', async () => {
    const scope = new OCCTScope();
    let openStepBytes: Uint8Array;

    try {
      const faces = makeWireFaces(oc, makeRectLines('open', 0, 0, 30, 30), SKETCH_PLANE_FRONT, scope);
      const box = scope.track(
        makePrism(oc, { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 15 }, scope)
      );
      const allFaces = collectFaces(oc, box, scope);
      expect(allFaces.length).toBe(6);

      // 故意抽掉最後 1 面，形成無法封閉的 5 面開放殼層
      const openComp = buildCompoundFromShapes(oc, allFaces.slice(0, 5), scope);
      openStepBytes = exportStepFromShapes(oc, [openComp]);
    } finally {
      scope.dispose();
    }

    vi.spyOn(workerPool, 'getCADWorker').mockReturnValue(
      cadWorkerAPI as unknown as ReturnType<typeof workerPool.getCADWorker>
    );

    const stepBuf = openStepBytes.buffer.slice(
      openStepBytes.byteOffset,
      openStepBytes.byteOffset + openStepBytes.byteLength
    ) as ArrayBuffer;

    const payload = await importStepFileBuffer('OpenShell5Faces.step', stepBuf);
    expect(payload).not.toBeNull();
    expect(payload!.facePositions.length).toBeGreaterThan(0);
    expect(payload!.importHealth?.status).toBe('OPEN_SURFACE_FALLBACK');
    expect(payload!.importHealth?.solidCount).toBe(0);
    expect(payload!.importHealth?.faceCount).toBe(5);
    expect(payload!.importHealth?.freeEdgeCount).toBeGreaterThan(0);
    expect(payload!.importHealth?.isValid).toBe(false);
    expect(useUIStore.getState().statusMessage).toContain('開放殼層');
  });

  it('5. 連續 100 次含縫隙 STEP 匯入修復流程維持 WASM Heap 零增長', () => {
    const scope = new OCCTScope();
    let brokenStepBytes: Uint8Array;

    try {
      const faces = makeWireFaces(oc, makeRectLines('leak', 0, 0, 20, 20), SKETCH_PLANE_FRONT, scope);
      const box = scope.track(
        makePrism(oc, { profileShape: faces[0], normal: { x: 0, y: 0, z: 1 }, depth: 10 }, scope)
      );
      const boxFaces = collectFaces(oc, box, scope);
      const shiftedFaces = boxFaces.map((f, idx) =>
        idx === 0 ? translateShapeZ(oc, f, 3e-4, scope) : f
      );
      const loose = buildCompoundFromShapes(oc, shiftedFaces, scope);
      brokenStepBytes = exportStepFromShapes(oc, [loose]);
    } finally {
      scope.dispose();
    }

    // 預熱 3 次穩定 WASM 緩衝區與記憶體池
    for (let i = 0; i < 3; i++) {
      const res = readStepStreamWithHealing(oc, brokenStepBytes);
      expect(res.health.status).toBe('HEALED_SOLID');
      res.shape.delete();
    }

    const heapBefore = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
    for (let i = 0; i < 100; i++) {
      const res = readStepStreamWithHealing(oc, brokenStepBytes);
      expect(res.health.status).toBe('HEALED_SOLID');
      res.shape.delete();
    }
    const heapAfter = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
    expect(heapAfter).toBe(heapBefore);
  }, 60_000);
});
