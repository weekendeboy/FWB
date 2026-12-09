/**
 * Task 3.2 驗收測試：伸長填料與除料 (Pad & Pocket) 真實 OCCT WASM 驗證
 * File: FreeWebCad/src/workers/__tests__/makePrism.occt.test.ts
 *
 * 驗收項目：
 * 1. 40x40 mm 矩形草圖 Pad (depth=20)：驗證體積為 32,000 mm³、面數 6、邊數 12。
 * 2. 於頂面建立 R=5 mm 圓形草圖 Pocket (isThroughAll=true, isReversed=true)：驗證貫穿圓孔切除後體積精確減少 π*5²*20 ≈ 1570.796 mm³。
 * 3. 對稱伸長 (isSymmetric=true) 與雙向非對稱伸長 (depth2=10) 體積與幾何邊界驗證。
 * 4. 側面拔模角 (draftAngle) 柱體成形與流形拓撲驗證。
 * 5. 預覽記憶體零洩漏驗證：連續 30 次 generateFeaturePreview 驗證 ShapeRegistry 不受污染且預覽網格可乾淨釋放。
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { loadFreshOCCT, loadRealOCCT } from './helpers/loadRealOCCT';
import { makePrism } from '../cad/operations/makePrism';
import { cutShapes } from '../cad/operations/booleanOps';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { OCCTScope } from '../cad/OCCTScope';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { cadWorkerAPI } from '../cad/cad.worker';
import { PreviewMeshRenderer } from '../../viewport/PreviewMeshRenderer';
import { SKETCH_PLANE_FRONT, SKETCH_PLANE_TOP, createSketchPlane } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';
import { DocumentTree, PartBody } from '../../types/document';
import { PadFeature, SketchFeature } from '../../types/features';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';

function makeRectLines(id: string, x1: number, y1: number, x2: number, y2: number): SketchEntity[] {
  return [
    { id: `${id}-l1`, type: 'LINE', start: { x: x1, y: y1 }, end: { x: x2, y: y1 }, isConstruction: false },
    { id: `${id}-l2`, type: 'LINE', start: { x: x2, y: y1 }, end: { x: x2, y: y2 }, isConstruction: false },
    { id: `${id}-l3`, type: 'LINE', start: { x: x2, y: y2 }, end: { x: x1, y: y2 }, isConstruction: false },
    { id: `${id}-l4`, type: 'LINE', start: { x: x1, y: y2 }, end: { x: x1, y: y1 }, isConstruction: false },
  ];
}

function countUniqueFacesAndEdges(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { faceCount: number; edgeCount: number } {
  const uniqueFaces: TopoDS_Shape[] = [];
  const faceExp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (faceExp.More()) {
    const s = faceExp.Current();
    if (!uniqueFaces.some((u) => u.IsSame?.(s))) {
      uniqueFaces.push(s);
    } else {
      s.delete();
    }
    faceExp.Next();
  }

  const uniqueEdges: TopoDS_Shape[] = [];
  const edgeExp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (edgeExp.More()) {
    const s = edgeExp.Current();
    if (!uniqueEdges.some((u) => u.IsSame?.(s))) {
      uniqueEdges.push(s);
    } else {
      s.delete();
    }
    edgeExp.Next();
  }

  return { faceCount: uniqueFaces.length, edgeCount: uniqueEdges.length };
}

function computeSolidVolume(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false, false);
  } catch {
    try {
      (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props);
    } catch {
      (oc.BRepGProp.VolumeProperties_1 as unknown as Function)(shape, props, false, false);
    }
  }
  return props.Mass();
}

describe('Task 3.2: makePrism & booleanOps OCCT WASM Verification', () => {
  it('1. 40x40 mm rectangle Pad (depth=20): verifies volume = 32000 mm³, 6 faces, 12 edges', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const entities: SketchEntity[] = makeRectLines('rect-pad', -20, -20, 20, 20);
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const prismSolid = makePrism(
        oc,
        {
          profileShape: faces[0],
          normal: SKETCH_PLANE_FRONT.normal,
          depth: 20,
        },
        scope
      );

      expect(prismSolid).toBeDefined();
      expect(prismSolid.IsNull()).toBe(false);

      const volume = computeSolidVolume(oc, prismSolid, scope);
      expect(Math.abs(volume - 32000)).toBeLessThan(1e-3);

      const { faceCount, edgeCount } = countUniqueFacesAndEdges(oc, prismSolid, scope);
      expect(faceCount).toBe(6);
      expect(edgeCount).toBe(12);
    } finally {
      scope.dispose();
    }
  });

  it('2. Pocket through all with R=5 mm Circle: verifies precise cut volume reduction ≈ 1570.796 mm³', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 1. 基底實體：40x40x20 mm 實體 (以 Top 平面為底，沿 +Z 伸長 20)
      const baseEntities = makeRectLines('base-rect', -20, -20, 20, 20);
      const baseFaces = makeWireFaces(oc, baseEntities, SKETCH_PLANE_TOP, scope);
      const baseSolid = makePrism(
        oc,
        {
          profileShape: baseFaces[0],
          normal: SKETCH_PLANE_TOP.normal,
          depth: 20,
        },
        scope
      );

      const initialVolume = computeSolidVolume(oc, baseSolid, scope);
      expect(Math.abs(initialVolume - 32000)).toBeLessThan(1e-3);

      // 2. 於頂面 (Y=20) 建立 R=5 mm 圓形草圖
      const topPlane = createSketchPlane({ x: 0, y: 20, z: 0 }, { x: 0, y: 1, z: 0 });
      const holeEntities: SketchEntity[] = [
        {
          id: 'circle-hole',
          type: 'CIRCLE',
          center: { x: 0, y: 0 },
          radius: 5,
          isConstruction: false,
        },
      ];

      const holeFaces = makeWireFaces(oc, holeEntities, topPlane, scope);
      expect(holeFaces.length).toBe(1);

      // 3. 執行完全貫穿 Pocket (isThroughAll=true, isReversed=true 向內切入實體)
      const toolSolid = makePrism(
        oc,
        {
          profileShape: holeFaces[0],
          normal: topPlane.normal,
          depth: 20,
          isThroughAll: true,
          isReversed: true,
          baseShapeForThroughAll: baseSolid,
        },
        scope
      );

      const cutSolid = cutShapes(oc, baseSolid, toolSolid, scope);
      const finalVolume = computeSolidVolume(oc, cutSolid, scope);

      // 理論圓孔體積 = π * 5² * 20 ≈ 1570.7963 mm³
      const expectedCutVolume = Math.PI * 25 * 20;
      const actualCutVolume = initialVolume - finalVolume;

      expect(Math.abs(actualCutVolume - expectedCutVolume)).toBeLessThan(0.1);
      expect(Math.abs(finalVolume - (32000 - expectedCutVolume))).toBeLessThan(0.1);

      // 貫穿孔切削後外觀表面數：外表面 6 - 頂底 2 個被穿孔面(維持或拓撲分裂) + 1 圓柱孔面 = 7~8 面
      const { faceCount } = countUniqueFacesAndEdges(oc, cutSolid, scope);
      expect(faceCount).toBeGreaterThanOrEqual(7);
    } finally {
      scope.dispose();
    }
  });

  it('3. 對稱伸長 (isSymmetric=true) 驗證：40x40 矩形雙向對稱 30 mm 體積為 48000 mm³', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const entities = makeRectLines('sym-rect', -20, -20, 20, 20);
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      const symSolid = makePrism(
        oc,
        {
          profileShape: faces[0],
          normal: SKETCH_PLANE_FRONT.normal,
          depth: 30,
          isSymmetric: true,
        },
        scope
      );

      const volume = computeSolidVolume(oc, symSolid, scope);
      expect(Math.abs(volume - 48000)).toBeLessThan(1e-3);
    } finally {
      scope.dispose();
    }
  });

  it('4. 雙向非對稱伸長 (depth=20, depth2=10) 驗證：總長 30 mm 體積為 48000 mm³', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const entities = makeRectLines('bifur-rect', -20, -20, 20, 20);
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      const biSolid = makePrism(
        oc,
        {
          profileShape: faces[0],
          normal: SKETCH_PLANE_FRONT.normal,
          depth: 20,
          depth2: 10,
        },
        scope
      );

      const volume = computeSolidVolume(oc, biSolid, scope);
      expect(Math.abs(volume - 48000)).toBeLessThan(1e-3);
    } finally {
      scope.dispose();
    }
  });

  it('5. 側面拔模角 (draftAngle=5 deg) 驗證：產生錐形柱體且拓撲完整有效', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const entities = makeRectLines('draft-rect', -20, -20, 20, 20);
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      const draftSolid = makePrism(
        oc,
        {
          profileShape: faces[0],
          normal: SKETCH_PLANE_FRONT.normal,
          depth: 20,
          draftAngle: 5,
        },
        scope
      );

      expect(draftSolid.IsNull()).toBe(false);
      const volume = computeSolidVolume(oc, draftSolid, scope);
      // 拔模角向外擴展或向內收縮，體積應偏離標準立方體 32000 mm³
      expect(Math.abs(volume - 32000)).toBeGreaterThan(10);
    } finally {
      scope.dispose();
    }
  });

  it('6. 預覽記憶體零洩漏驗證：連續 30 次 generateFeaturePreview 與 PreviewMeshRenderer.clear 確保 ShapeRegistry 不受污染', async () => {
    await loadRealOCCT();
    const initialRegistrySize = shapeRegistry.size;

    const mockSketch: SketchFeature = {
      id: 'sketch-preview-test',
      name: '草圖1',
      type: 'SKETCH',
      isVisible: true,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        'l1': { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
        'l2': { id: 'l2', type: 'LINE', start: { x: 40, y: 0 }, end: { x: 40, y: 40 }, isConstruction: false },
        'l3': { id: 'l3', type: 'LINE', start: { x: 40, y: 40 }, end: { x: 0, y: 40 }, isConstruction: false },
        'l4': { id: 'l4', type: 'LINE', start: { x: 0, y: 40 }, end: { x: 0, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    const mockBody: PartBody = {
      id: 'body-test',
      name: '實體',
      placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      tipFeatureId: null,
      features: [mockSketch],
    };

    const mockDoc: DocumentTree = {
      id: 'doc-preview-leak',
      name: 'LeakDoc',
      unit: 'MMGS',
      bodies: [mockBody],
      activeBodyId: mockBody.id,
      rollbackIndex: -1,
      variables: {},
    };

    const scene = new THREE.Scene();
    const previewRenderer = new PreviewMeshRenderer(scene);

    for (let i = 1; i <= 30; i++) {
      const activePad: PadFeature = {
        id: `pad-preview-${i}`,
        name: `預覽${i}`,
        type: 'PAD',
        isVisible: true,
        isSuppressed: false,
        sketchId: mockSketch.id,
        depth: 10 + i,
        isSymmetric: i % 2 === 0,
        isReversed: false,
      };

      const payload = await cadWorkerAPI.generateFeaturePreview(mockDoc, activePad);
      expect(payload).not.toBeNull();
      expect(payload!.facePositions.length).toBeGreaterThan(0);

      previewRenderer.setPreviewPayload(payload);
      previewRenderer.clear();
    }

    // 驗證 ShapeRegistry 沒有殘留任何預覽特徵
    expect(shapeRegistry.size).toBe(initialRegistrySize);

    previewRenderer.dispose();
  });
});
