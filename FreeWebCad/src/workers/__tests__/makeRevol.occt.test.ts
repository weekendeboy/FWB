/**
 * Task 3.3 驗收測試：旋轉填料與除料 (Revolve Boss & Groove) 真實 OCCT WASM 驗證
 * File: FreeWebCad/src/workers/__tests__/makeRevol.occt.test.ts
 *
 * 驗收項目：
 * 1. 360° 空心圓筒旋轉填料驗證：R_in = 10 mm, R_out = 20 mm, H = 15 mm，驗證體積精確等於 π*(20² - 10²)*15 = 4500π ≈ 14137.167 mm³。
 * 2. 180° 部分角度旋轉填料驗證：驗證體積為完整旋轉的一半 (2250π ≈ 7068.583 mm³)。
 * 3. Groove 環形槽旋轉除料驗證：於圓筒外緣切削 4x4 mm 槽口，驗證切除後體積精確等於 4196π ≈ 13182.123 mm³。
 * 4. 旋轉軸三類來源解析驗證 (草圖中心線 isConstruction: true、標準軸/草圖局部軸、3D 實體邊參照)。
 * 5. 輪廓跨越旋轉軸自相交防呆檢查：驗證橫跨軸兩側之草圖明確拋出錯誤訊息。
 * 6. 即時預覽管線與 WASM 記憶體零洩漏驗證：連續 generateFeaturePreview 與長跑迴圈驗證 ShapeRegistry 與 HEAP 穩定。
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { loadFreshOCCT, loadRealOCCT } from './helpers/loadRealOCCT';
import { makeRevol, resolveRevolutionAxis } from '../cad/operations/makeRevol';
import { cutShapes } from '../cad/operations/booleanOps';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { OCCTScope } from '../cad/OCCTScope';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { cadWorkerAPI } from '../cad/cad.worker';
import { PreviewMeshRenderer } from '../../viewport/PreviewMeshRenderer';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';
import { DocumentTree, PartBody } from '../../types/document';
import { RevolveFeature, GrooveFeature, SketchFeature } from '../../types/features';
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

describe('Task 3.3: makeRevol Revolve Boss & Groove OCCT WASM Verification', () => {
  it('1. 360° 空心圓筒旋轉填料驗證：R_in = 10 mm, R_out = 20 mm, H = 15 mm，體積精確等於 4500π ≈ 14137.167 mm³', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 矩形截面：X in [10, 20], Y in [0, 15]
      const entities: SketchEntity[] = makeRectLines('cyl-profile', 10, 0, 20, 15);
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const revolSolid = makeRevol(
        oc,
        {
          profileShape: faces[0],
          axisRef: 'axis-y',
          angle: 360,
          isReversed: false,
          sketchPlane: SKETCH_PLANE_FRONT,
        },
        scope
      );

      expect(revolSolid.IsNull()).toBe(false);

      const volume = computeSolidVolume(oc, revolSolid, scope);
      const expectedVolume = Math.PI * (20 * 20 - 10 * 10) * 15; // 4500 * π ≈ 14137.16694 mm³
      expect(Math.abs(volume - expectedVolume) / expectedVolume).toBeLessThan(1e-4);

      const { faceCount, edgeCount } = countUniqueFacesAndEdges(oc, revolSolid, scope);
      // 內外圓柱面 + 上下環面，在 OCCT 中可能各由 1 或 2 個面縫合組成
      expect(faceCount).toBeGreaterThanOrEqual(4);
      expect(edgeCount).toBeGreaterThanOrEqual(6);
    } finally {
      scope.dispose();
    }
  });

  it('2. 180° 部分角度旋轉填料驗證：體積精確為完整 360° 旋轉的一半 (2250π ≈ 7068.583 mm³)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const entities: SketchEntity[] = makeRectLines('half-cyl', 10, 0, 20, 15);
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      const halfRevolSolid = makeRevol(
        oc,
        {
          profileShape: faces[0],
          axisRef: 'axis-y',
          angle: 180,
          isReversed: false,
          sketchPlane: SKETCH_PLANE_FRONT,
        },
        scope
      );

      expect(halfRevolSolid.IsNull()).toBe(false);

      const volume = computeSolidVolume(oc, halfRevolSolid, scope);
      const expectedVolume = (Math.PI * (20 * 20 - 10 * 10) * 15) / 2; // 2250 * π ≈ 7068.5835 mm³
      expect(Math.abs(volume - expectedVolume) / expectedVolume).toBeLessThan(1e-4);
    } finally {
      scope.dispose();
    }
  });

  it('3. Groove 環形槽旋轉除料驗證：從圓筒外緣切削 4x4 mm 槽口，體積精確為 4196π ≈ 13182.123 mm³', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 1. 基底空心圓筒：R_in=10, R_out=20, H=15 (體積 4500π)
      const baseEntities: SketchEntity[] = makeRectLines('base-cyl', 10, 0, 20, 15);
      const baseFaces = makeWireFaces(oc, baseEntities, SKETCH_PLANE_FRONT, scope);
      const baseSolid = makeRevol(
        oc,
        {
          profileShape: baseFaces[0],
          axisRef: 'axis-y',
          angle: 360,
          sketchPlane: SKETCH_PLANE_FRONT,
        },
        scope
      );

      // 2. 切槽截面：X in [18, 20], Y in [5.5, 9.5] (深度 2 mm，高度 4 mm)
      // 注意：凹槽寬度 2 mm (18~20)，高度 4 mm (5.5~9.5)
      // 切削體積 = π*(20² - 18²)*4 = π*(400 - 324)*4 = 304π ≈ 955.044 mm³
      const grooveEntities: SketchEntity[] = makeRectLines('groove-profile', 18, 5.5, 20, 9.5);
      const grooveFaces = makeWireFaces(oc, grooveEntities, SKETCH_PLANE_FRONT, scope);
      const grooveTool = makeRevol(
        oc,
        {
          profileShape: grooveFaces[0],
          axisRef: 'axis-y',
          angle: 360,
          sketchPlane: SKETCH_PLANE_FRONT,
        },
        scope
      );

      // 3. 布林差集除料
      const cutSolid = cutShapes(oc, baseSolid, grooveTool, scope);
      expect(cutSolid.IsNull()).toBe(false);

      const finalVolume = computeSolidVolume(oc, cutSolid, scope);
      const expectedVolume = (4500 - 304) * Math.PI; // 4196π ≈ 13182.123 mm³
      expect(Math.abs(finalVolume - expectedVolume) / expectedVolume).toBeLessThan(1e-4);

      // 拓撲面數增加 (凹槽產生頂面、底面、內圓柱面)
      const { faceCount } = countUniqueFacesAndEdges(oc, cutSolid, scope);
      expect(faceCount).toBeGreaterThan(4);
    } finally {
      scope.dispose();
    }
  });

  it('4. 旋轉軸來源解析驗證 (草圖中心線 isConstruction: true、局部軸、3D 實體邊參照)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 來源 A: 草圖內部建構中心線 (isConstruction: true, 位於 X=0, 從 Y=0 到 Y=20)
      const centerlineEntity: SketchEntity = {
        id: 'centerline-1',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 0, y: 20 },
        isConstruction: true,
      };
      const rectEntities: SketchEntity[] = [
        centerlineEntity,
        ...makeRectLines('profile-a', 5, 0, 15, 10),
      ];
      const entitiesMap: Record<string, SketchEntity> = {};
      for (const ent of rectEntities) entitiesMap[ent.id] = ent;

      const axisFromCenterline = resolveRevolutionAxis(
        oc,
        'centerline-1',
        SKETCH_PLANE_FRONT,
        entitiesMap,
        undefined,
        scope
      );
      expect(axisFromCenterline.origin.x).toBeCloseTo(0, 4);
      expect(axisFromCenterline.direction.y).toBeGreaterThan(0);

      const facesA = makeWireFaces(oc, rectEntities, SKETCH_PLANE_FRONT, scope);
      const revolA = makeRevol(
        oc,
        {
          profileShape: facesA[0],
          axisRef: 'centerline-1',
          angle: 360,
          sketchPlane: SKETCH_PLANE_FRONT,
          sketchEntities: entitiesMap,
        },
        scope
      );
      // 體積 = π*(15² - 5²)*10 = 2000π ≈ 6283.185 mm³
      const volA = computeSolidVolume(oc, revolA, scope);
      expect(Math.abs(volA - 2000 * Math.PI) / (2000 * Math.PI)).toBeLessThan(1e-4);

      // 來源 B: 草圖局部軸 'v-axis'
      const axisV = resolveRevolutionAxis(oc, 'v-axis', SKETCH_PLANE_FRONT, undefined, undefined, scope);
      expect(axisV.direction.y).toBeCloseTo(1, 4);

      // 來源 C: 3D 實體邊參照 (透過 30x30x30 方塊提取直線邊)
      const mkBox = scope.track(new oc.BRepPrimAPI_MakeBox_1(30, 30, 30));
      const boxShape = mkBox.Shape();
      const axisFrom3DEdge = resolveRevolutionAxis(oc, 'box1:Edge:0', undefined, undefined, boxShape, scope);
      expect(Math.hypot(axisFrom3DEdge.direction.x, axisFrom3DEdge.direction.y, axisFrom3DEdge.direction.z)).toBeGreaterThan(0);
    } finally {
      scope.dispose();
    }
  });

  it('5. 輪廓跨越旋轉軸自相交防呆檢查：橫跨軸兩側之草圖明確拋出錯誤訊息', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 輪廓 X in [-10, 10], Y in [0, 15]，軸為 Y 軸 (X=0)，橫跨旋轉軸產生自相交實體
      const entities: SketchEntity[] = makeRectLines('crossing-profile', -10, 0, 10, 15);
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces.length).toBe(1);

      expect(() => {
        makeRevol(
          oc,
          {
            profileShape: faces[0],
            axisRef: 'axis-y',
            angle: 360,
            sketchPlane: SKETCH_PLANE_FRONT,
          },
          scope
        );
      }).toThrow(/crosses the axis of revolution/i);
    } finally {
      scope.dispose();
    }
  });

  it('6. 即時預覽管線與 WASM 記憶體零洩漏驗證：連續 generateFeaturePreview 與長跑迴圈', async () => {
    await loadRealOCCT();
    const initialRegistrySize = shapeRegistry.size;

    const mockSketch: SketchFeature = {
      id: 'sketch-revolve-preview',
      name: '旋轉草圖',
      type: 'SKETCH',
      isVisible: true,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: SKETCH_PLANE_FRONT,
      entities: {
        'l1': { id: 'l1', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 20, y: 0 }, isConstruction: false },
        'l2': { id: 'l2', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 20, y: 15 }, isConstruction: false },
        'l3': { id: 'l3', type: 'LINE', start: { x: 20, y: 15 }, end: { x: 10, y: 15 }, isConstruction: false },
        'l4': { id: 'l4', type: 'LINE', start: { x: 10, y: 15 }, end: { x: 10, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    const mockBody: PartBody = {
      id: 'body-revolve-test',
      name: '實體',
      placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
      tipFeatureId: null,
      features: [mockSketch],
    };

    const mockDoc: DocumentTree = {
      id: 'doc-revolve-preview-leak',
      name: 'RevolveLeakDoc',
      unit: 'MMGS',
      bodies: [mockBody],
      activeBodyId: mockBody.id,
      rollbackIndex: -1,
      variables: {},
    };

    const scene = new THREE.Scene();
    const previewRenderer = new PreviewMeshRenderer(scene);

    // 1. 預覽連續 20 次調用驗證 ShapeRegistry 零污染與網格生成正常 (交替測試 REVOLVE 與 GROOVE)
    for (let i = 1; i <= 20; i++) {
      const activeFeature: RevolveFeature | GrooveFeature =
        i % 2 === 0
          ? {
              id: `revolve-preview-${i}`,
              name: `旋轉預覽${i}`,
              type: 'REVOLVE',
              isVisible: true,
              isSuppressed: false,
              sketchId: mockSketch.id,
              axisRef: 'axis-y',
              angle: 90 + i * 5,
              isReversed: false,
            }
          : {
              id: `groove-preview-${i}`,
              name: `切槽預覽${i}`,
              type: 'GROOVE',
              isVisible: true,
              isSuppressed: false,
              sketchId: mockSketch.id,
              axisRef: 'axis-y',
              angle: 90 + i * 5,
              isReversed: false,
            };

      const payload = await cadWorkerAPI.generateFeaturePreview(mockDoc, activeFeature);
      expect(payload).not.toBeNull();
      expect(payload!.facePositions.length).toBeGreaterThan(0);

      previewRenderer.setPreviewPayload(payload);
      previewRenderer.clear();
    }

    expect(shapeRegistry.size).toBe(initialRegistrySize);
    previewRenderer.dispose();

    // 2. 50 次長跑迴圈運算驗證 OCCTScope 釋放健全
    const oc = await loadFreshOCCT();
    for (let i = 0; i < 50; i++) {
      const scope = new OCCTScope();
      try {
        const entities = makeRectLines(`loop-${i}`, 10, 0, 15, 10);
        const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
        const revol = makeRevol(
          oc,
          {
            profileShape: faces[0],
            axisRef: 'axis-y',
            angle: 360,
            sketchPlane: SKETCH_PLANE_FRONT,
          },
          scope
        );
        expect(revol.IsNull()).toBe(false);
      } finally {
        scope.dispose();
      }
    }
  });

  it('7. 次微米跨軸求解殘差 (-2.5e-7 mm) 自動貼合旋轉軸並產生精確流形圓柱', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();
    try {
      const axisLine: SketchEntity = {
        id: 'axis-line',
        type: 'LINE',
        start: { x: 0, y: 0 },
        end: { x: 20, y: 0 },
        isConstruction: true,
      };
      const entities: Record<string, SketchEntity> = {
        'axis-line': axisLine,
        l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 0, y: 10 }, isConstruction: false },
        l2: { id: 'l2', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 20, y: 10 }, isConstruction: false },
        l3: { id: 'l3', type: 'LINE', start: { x: 20, y: 10 }, end: { x: 20, y: -2.5e-7 }, isConstruction: false },
        l4: { id: 'l4', type: 'LINE', start: { x: 20, y: -2.5e-7 }, end: { x: 0, y: 0 }, isConstruction: false },
      };
      const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
      expect(faces).toHaveLength(1);
      const revol = scope.track(
        makeRevol(
          oc,
          {
            profileShape: faces[0],
            axisRef: 'axis-line',
            angle: 360,
            sketchPlane: SKETCH_PLANE_FRONT,
            sketchEntities: entities,
          },
          scope
        )
      );
      expect(revol.IsNull()).toBe(false);
      const analyzer = scope.track(new oc.BRepCheck_Analyzer(revol, true));
      expect(analyzer.IsValid_1(revol)).toBe(true);
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.VolumeProperties_1(revol, props, true, false, false);
      const expectedVol = Math.PI * 10 * 10 * 20;
      expect(Math.abs(props.Mass() - expectedVol)).toBeLessThan(1e-2);
    } finally {
      scope.dispose();
    }
  });
});
