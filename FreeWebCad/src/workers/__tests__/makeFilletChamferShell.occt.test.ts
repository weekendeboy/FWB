/**
 * Task 3.4 驗收測試：3D 邊界圓角 (Fillet)、倒角 (Chamfer) 與薄殼掏空 (Shell / ThickSolid)
 * File: FreeWebCad/src/workers/__tests__/makeFilletChamferShell.occt.test.ts
 *
 * 驗收標準 (Acceptance Criteria)：
 * 1. 立方體邊線圓角 (Fillet)：
 *    在 20x20x10 mm 立方體上選取 1 條邊線 (L=20) 執行 R=2 mm 圓角，驗證表面數增至 7，體積精確減少 (4 - π)*20 ≈ 17.168 mm³。
 * 2. 立方體邊線倒角 (Chamfer)：
 *    在 20x20x10 mm 立方體上選取 1 條邊線 (L=20) 執行 d=1.5 mm 等距倒角，驗證表面數增至 7，體積精確減少 0.5*1.5²*20 = 22.5 mm³。
 * 3. 薄殼掏空 (Shell / ThickSolid)：
 *    在 20x20x10 mm 實心方塊上選取頂面 (1 個開口面，20x20，面積 400) 執行壁厚 t=1 mm 向內薄殼掏空，
 *    驗證內部挖空 18x18x9 = 2916 mm³，剩餘薄殼實體體積精確等於 4000 - 2916 = 1084 mm³。
 * 4. 過大半徑異常攔截與記憶體零洩漏：
 *    故意在 10 mm 高方塊邊線上輸入 R=25 mm 圓角，驗證系統優雅攔截失敗並完整回收 OCCTScope，不污染後續建模。
 * 5. 雙距離非對稱倒角與預覽網格：
 *    驗證非對稱倒角 (d1=1.0, d2=2.0) 能正常成形，且 cadWorkerAPI.generateFeaturePreview 可正確產生預覽負載。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { makeFilletChamfer } from '../cad/operations/makeFilletChamfer';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import { makePrism } from '../cad/operations/makePrism';
import { makeWireFaces } from '../cad/operations/makeWireFace';
import { buildSubShapeIndex } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';
import { shapeRegistry } from '../cad/ShapeRegistry';
import { cadWorkerAPI } from '../cad/cad.worker';
import { SKETCH_PLANE_FRONT } from '../../utils/sketchPlaneMath';
import { SketchEntity } from '../../types/sketch';
import { DocumentTree } from '../../types/document';
import { FilletFeature } from '../../types/features';
import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { TopoSubShapeRef } from '../../types/tnp';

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

/**
 * 依據目標長度精準查找實體邊線的 0-based localIndex
 */
function findEdgeOfLength(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetLength: number,
  scope: OCCTScope
): number {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.edgeCount; i++) {
    const e = subIndex.edges[i];
    const topoEdge = oc.TopoDS.Edge_1(e);
    const props = scope.track(new oc.GProp_GProps_1());
    (oc.BRepGProp.LinearProperties as unknown as Function)(topoEdge, props, false, false);
    const len = props.Mass();
    if (Math.abs(len - targetLength) < 1e-2) {
      return i;
    }
  }
  throw new Error(`Edge with length ${targetLength} not found`);
}

/**
 * 依據目標面積精準查找實體表面的 0-based localIndex
 */
function findFaceOfArea(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  targetArea: number,
  scope: OCCTScope
): number {
  const subIndex = buildSubShapeIndex(oc, shape, scope);
  for (let i = 0; i < subIndex.faceCount; i++) {
    const f = subIndex.faces[i];
    const topoFace = oc.TopoDS.Face_1(f);
    const props = scope.track(new oc.GProp_GProps_1());
    (oc.BRepGProp.SurfaceProperties_1 as unknown as Function)(topoFace, props, false, false);
    const area = props.Mass();
    if (Math.abs(area - targetArea) < 1e-2) {
      return i;
    }
  }
  throw new Error(`Face with area ${targetArea} not found`);
}

/**
 * 建立 20 x 20 x 10 mm 實心方塊 (底面為 20x20，厚度為 10 mm)
 */
function createBox20x20x10(
  oc: OpenCascadeInstance,
  scope: OCCTScope
): TopoDS_Shape {
  const entities = makeRectLines('box-base', 0, 0, 20, 20);
  const faces = makeWireFaces(oc, entities, SKETCH_PLANE_FRONT, scope);
  expect(faces.length).toBe(1);

  return makePrism(
    oc,
    {
      profileShape: faces[0],
      normal: SKETCH_PLANE_FRONT.normal,
      depth: 10,
    },
    scope
  );
}

describe('Task 3.4: 3D Fillet, Chamfer & ThickSolid OCCT WASM Verification', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  });

  it('1. 20x20x10 mm box Fillet (R=2 mm): verifies 7 faces and precise volume reduction (4 - π)*20 ≈ 17.168 mm³', async () => {
    const scope = new OCCTScope();

    try {
      const box = createBox20x20x10(oc, scope);
      const initialVolume = computeSolidVolume(oc, box, scope);
      expect(Math.abs(initialVolume - 4000)).toBeLessThan(1e-3);

      // 選取一條長度為 20 mm 的頂部邊線
      const edgeIndex = findEdgeOfLength(oc, box, 20, scope);
      const targetEdgeRef: TopoSubShapeRef = {
        persistentId: `box:Edge:${edgeIndex}`,
        sourceFeatureId: 'box',
        subType: 'EDGE',
        localIndex: edgeIndex,
        fingerprint: { areaOrLength: 20, centroid: { x: 10, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
      };

      const filletedShape = makeFilletChamfer(
        oc,
        {
          type: 'FILLET',
          baseShape: box,
          radius: 2,
          targetEdges: [targetEdgeRef],
        },
        scope
      );

      expect(filletedShape).toBeDefined();
      expect(filletedShape.IsNull()).toBe(false);

      const finalVolume = computeSolidVolume(oc, filletedShape, scope);
      const expectedReduction = (4 - Math.PI) * 20; // ≈ 17.1681469
      const actualReduction = initialVolume - finalVolume;

      expect(Math.abs(actualReduction - expectedReduction)).toBeLessThan(1e-2);

      const { faceCount } = countUniqueFacesAndEdges(oc, filletedShape, scope);
      expect(faceCount).toBe(7); // 原 6 面 + 1 圓角過渡曲面
    } finally {
      scope.dispose();
    }
  });

  it('2. 20x20x10 mm box Chamfer (d=1.5 mm): verifies 7 faces and volume reduction 0.5*1.5²*20 = 22.5 mm³', async () => {
    const scope = new OCCTScope();

    try {
      const box = createBox20x20x10(oc, scope);
      const initialVolume = computeSolidVolume(oc, box, scope);
      expect(Math.abs(initialVolume - 4000)).toBeLessThan(1e-3);

      const edgeIndex = findEdgeOfLength(oc, box, 20, scope);
      const targetEdgeRef: TopoSubShapeRef = {
        persistentId: `box:Edge:${edgeIndex}`,
        sourceFeatureId: 'box',
        subType: 'EDGE',
        localIndex: edgeIndex,
        fingerprint: { areaOrLength: 20, centroid: { x: 10, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
      };

      const chamferedShape = makeFilletChamfer(
        oc,
        {
          type: 'CHAMFER',
          baseShape: box,
          distance: 1.5,
          targetEdges: [targetEdgeRef],
        },
        scope
      );

      expect(chamferedShape).toBeDefined();
      expect(chamferedShape.IsNull()).toBe(false);

      const finalVolume = computeSolidVolume(oc, chamferedShape, scope);
      const expectedReduction = 0.5 * 1.5 * 1.5 * 20; // 22.5 mm³
      const actualReduction = initialVolume - finalVolume;

      expect(Math.abs(actualReduction - expectedReduction)).toBeLessThan(1e-3);

      const { faceCount } = countUniqueFacesAndEdges(oc, chamferedShape, scope);
      expect(faceCount).toBe(7); // 原 6 面 + 1 倒角平面
    } finally {
      scope.dispose();
    }
  });

  it('3. 20x20x10 mm box ThickSolid (Shell, t=1 mm inward): verifies cavity 18x18x9=2916 and shell volume 1084 mm³', async () => {
    const scope = new OCCTScope();

    try {
      const box = createBox20x20x10(oc, scope);
      const initialVolume = computeSolidVolume(oc, box, scope);
      expect(Math.abs(initialVolume - 4000)).toBeLessThan(1e-3);

      // 選取 20x20 頂面 (面積 400 mm²) 做為開口面
      const faceIndex = findFaceOfArea(oc, box, 400, scope);
      const openingFaceRef: TopoSubShapeRef = {
        persistentId: `box:Face:${faceIndex}`,
        sourceFeatureId: 'box',
        subType: 'FACE',
        localIndex: faceIndex,
        fingerprint: { areaOrLength: 400, centroid: { x: 10, y: 10, z: 10 }, adjacentSubShapeHashes: [] },
      };

      const shellShape = makeThickSolid(
        oc,
        {
          baseShape: box,
          thickness: 1.0, // 預設向內掏空
          openingFaces: [openingFaceRef],
        },
        scope
      );

      expect(shellShape).toBeDefined();
      expect(shellShape.IsNull()).toBe(false);

      const shellVolume = computeSolidVolume(oc, shellShape, scope);
      // 實心方塊 20x20x10 (4000)，開口頂面移除後掏空腔體尺寸為 (20-2)*(20-2)*(10-1) = 18*18*9 = 2916
      // 剩餘薄殼體積 = 4000 - 2916 = 1084 mm³
      expect(Math.abs(shellVolume - 1084)).toBeLessThan(1.0);
    } finally {
      scope.dispose();
    }
  });

  it('4. Excessive Fillet radius protection: R=25 mm on 10 mm box throws error gracefully without crashing', async () => {
    const scope = new OCCTScope();

    try {
      const box = createBox20x20x10(oc, scope);
      const edgeIndex = findEdgeOfLength(oc, box, 20, scope);
      const targetEdgeRef: TopoSubShapeRef = {
        persistentId: `box:Edge:${edgeIndex}`,
        sourceFeatureId: 'box',
        subType: 'EDGE',
        localIndex: edgeIndex,
        fingerprint: { areaOrLength: 20, centroid: { x: 10, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
      };

      // R = 25 mm 遠超過 10 mm 高度，必須安全拋出錯誤
      expect(() => {
        makeFilletChamfer(
          oc,
          {
            type: 'FILLET',
            baseShape: box,
            radius: 25,
            targetEdges: [targetEdgeRef],
          },
          scope
        );
      }).toThrow();

      // 驗證失敗後同一個 scope 與 WASM 核心仍能繼續執行正常運算 (R=1 mm)
      const normalFillet = makeFilletChamfer(
        oc,
        {
          type: 'FILLET',
          baseShape: box,
          radius: 1,
          targetEdges: [targetEdgeRef],
        },
        scope
      );
      expect(normalFillet).toBeDefined();
      expect(normalFillet.IsNull()).toBe(false);
    } finally {
      scope.dispose();
    }
  });

  it('5. Bi-directional asymmetric chamfer & feature preview via cadWorkerAPI', async () => {
    const scope = new OCCTScope();

    try {
      const box = createBox20x20x10(oc, scope);
      const edgeIndex = findEdgeOfLength(oc, box, 20, scope);
      const targetEdgeRef: TopoSubShapeRef = {
        persistentId: `box:Edge:${edgeIndex}`,
        sourceFeatureId: 'box',
        subType: 'EDGE',
        localIndex: edgeIndex,
        fingerprint: { areaOrLength: 20, centroid: { x: 10, y: 0, z: 0 }, adjacentSubShapeHashes: [] },
      };

      // 雙距離倒角 (d1=1.0, d2=2.0)
      const asymChamfer = makeFilletChamfer(
        oc,
        {
          type: 'CHAMFER',
          baseShape: box,
          distance: 1.0,
          distance2: 2.0,
          targetEdges: [targetEdgeRef],
        },
        scope
      );
      expect(asymChamfer).toBeDefined();
      expect(asymChamfer.IsNull()).toBe(false);

      // 註冊至 shapeRegistry 以驗證 cadWorkerAPI.generateFeaturePreview
      shapeRegistry.set('body-tip', box);

      const mockDoc: DocumentTree = {
        id: 'doc-test',
        name: 'TestDoc',
        unit: 'MMGS',
        bodies: [
          {
            id: 'body-1',
            name: 'Body',
            placement: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } },
            tipFeatureId: 'body-tip',
            features: [],
          },
        ],
        activeBodyId: 'body-1',
        rollbackIndex: -1,
      };

      const filletPreviewFeature: FilletFeature = {
        id: 'feat-fillet-preview',
        name: '圓角預覽',
        type: 'FILLET',
        isVisible: true,
        isSuppressed: false,
        radius: 1.5,
        targetEdges: [targetEdgeRef],
      };

      const previewPayload = await cadWorkerAPI.generateFeaturePreview(mockDoc, filletPreviewFeature);
      expect(previewPayload).toBeDefined();
      expect(previewPayload?.facePositions.length).toBeGreaterThan(0);
      expect(previewPayload?.edgePositions.length).toBeGreaterThan(0);

      // 清除快取
      shapeRegistry.delete('body-tip');
    } finally {
      scope.dispose();
    }
  });
});
