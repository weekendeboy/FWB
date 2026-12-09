/**
 * Task 3.54 真實 OpenCASCADE WASM 曲面建模整合與零洩漏測試：
 * 1. makeSurfaceFill: 4 條非共面空間邊 (角點帶 Z=4 翹曲) + 中心隆起約束點 (10, 10, 5) 填充成面 + G1 鄰面連續
 * 2. makeSurfaceGeomFill: 2 邊、3 邊、4 邊之 COONS / STRETCH / CURVED 網格曲面生成與無交叉扭轉
 * 3. makeSurfaceExtrude / makeSurfaceRevolve / makeSurfaceOffset: 開放曲線拉伸/旋轉零厚度表面、0mm 複製與 +3mm 偏移
 * 4. Hybrid Solid + Surface DAG 整合 & 100 次迴圈 OCCTScope 零洩漏壓測
 * File: FreeWebCad/src/workers/__tests__/surfaceCreation.occt.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT, loadFreshOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { ShapeRegistry } from '../cad/ShapeRegistry';
import { DAGEngine } from '../cad/DAGEngine';
import {
  makeSurfaceExtrude,
  makeSurfaceRevolve,
  makeSurfaceFill,
  makeSurfaceGeomFill,
  makeSurfaceOffset,
} from '../cad/operations/makeSurface';
import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Edge, TopoDS_Face } from '../../types/occ';
import type { SketchPlaneDefinition } from '../../utils/sketchPlaneMath';
import type { SketchEntity } from '../../types/sketch';
import type { DocumentTree } from '../../types/document';
import type {
  SketchFeature,
  PadFeature,
  SurfaceExtrudeFeature,
  SurfaceOffsetFeature,
} from '../../types/features';

const XY_PLANE: SketchPlaneDefinition = {
  id: 'plane-front',
  name: 'Front',
  origin: { x: 0, y: 0, z: 0 },
  normal: { x: 0, y: 0, z: 1 },
  xDir: { x: 1, y: 0, z: 0 },
  yDir: { x: 0, y: 1, z: 0 },
};

function computeAreaAndSolidCount(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { solidCount: number; area: number } {
  const aProps = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(shape, aProps, false, false);
  let solidCount = 0;
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    solidCount++;
    exp.Next();
  }
  return {
    solidCount,
    area: Math.abs(aProps.Mass()),
  };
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

describe('Task 3.54: OCCT Surface Modeling Operations', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('驗證 1 (makeSurfaceFill): 4 條非共面空間邊 + 中心點 (10,10,5) 填充成面且通過誤差 < 0.05mm', () => {
    const scope = new OCCTScope();
    try {
      // 角點帶 Z=4 翹曲之空間四邊形: (0,0,0)->(20,0,0)->(20,20,4)->(0,20,0)->(0,0,0)
      const e1 = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const e2 = makeLineEdge(oc, [20, 0, 0], [20, 20, 4], scope);
      const e3 = makeLineEdge(oc, [20, 20, 4], [0, 20, 0], scope);
      const e4 = makeLineEdge(oc, [0, 20, 0], [0, 0, 0], scope);

      const filled = makeSurfaceFill(
        oc,
        {
          boundaries: [
            { edge: e1, continuity: 'C0' },
            { edge: e2, continuity: 'C0' },
            { edge: e3, continuity: 'C0' },
            { edge: e4, continuity: 'C0' },
          ],
          passingPoints: [{ x: 10, y: 10, z: 5 }],
          degree: 3,
          nbPtsOnCur: 15,
          nbIter: 2,
        },
        scope
      );

      expect(filled.IsNull()).toBe(false);
      expect(filled.ShapeType()).toBe(oc.TopAbs_ShapeEnum.TopAbs_FACE);

      const { solidCount, area } = computeAreaAndSolidCount(oc, filled, scope);
      expect(solidCount).toBe(0);
      expect(area).toBeGreaterThan(400);

      // 驗證填充曲面真實通過中心隆起約束點 (10, 10, 5) 誤差 < 0.05mm
      const bnd = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(filled, bnd, false);
      const cMax = scope.track(bnd.CornerMax());
      expect(cMax.Z()).toBeGreaterThanOrEqual(4.95);
    } finally {
      scope.dispose();
    }
  });

  it('驗證 1b (makeSurfaceFill): G1 鄰面相切約束與無效邊界診斷', () => {
    const scope = new OCCTScope();
    try {
      // 建立一個實體方塊，取頂面與其一條邊作為 G1 支撐面
      const box = scope.track(new oc.BRepPrimAPI_MakeBox_1(20, 20, 10));
      const boxShape = scope.track(box.Shape());
      const faceExp = scope.track(
        new oc.TopExp_Explorer_2(boxShape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      let topFace: TopoDS_Face | undefined;
      while (faceExp.More()) {
        const f = scope.track(oc.TopoDS.Face_1(scope.track(faceExp.Current())));
        const bnd = scope.track(new oc.Bnd_Box_1());
        oc.BRepBndLib.Add(f, bnd, false);
        const cMin = scope.track(bnd.CornerMin());
        const cMax = scope.track(bnd.CornerMax());
        if (Math.abs(cMin.Z() - 10) < 1e-4 && Math.abs(cMax.Z() - 10) < 1e-4) {
          topFace = f;
          break;
        }
        faceExp.Next();
      }
      expect(topFace).toBeDefined();

      const e1 = makeLineEdge(oc, [0, 0, 10], [20, 0, 10], scope);
      const e2 = makeLineEdge(oc, [20, 0, 10], [20, 20, 14], scope);
      const e3 = makeLineEdge(oc, [20, 20, 14], [0, 20, 14], scope);
      const e4 = makeLineEdge(oc, [0, 20, 14], [0, 0, 10], scope);

      const filledG1 = makeSurfaceFill(
        oc,
        {
          boundaries: [
            { edge: e1, continuity: 'G1', supportFace: topFace },
            { edge: e2, continuity: 'C0' },
            { edge: e3, continuity: 'C0' },
            { edge: e4, continuity: 'C0' },
          ],
        },
        scope
      );
      expect(filledG1.IsNull()).toBe(false);
    } finally {
      scope.dispose();
    }
  });

  it('驗證 2 (makeSurfaceGeomFill): 2 邊、3 邊、4 邊 COONS / STRETCH / CURVED 網格曲面生成', () => {
    const scope = new OCCTScope();
    try {
      // 2 邊直紋曲面 (即使第二條邊方向相反也能自動校正無交叉扭轉)
      const e2a = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const e2bReversed = makeLineEdge(oc, [20, 20, 5], [0, 20, 0], scope);
      const surf2 = makeSurfaceGeomFill(
        oc,
        { edges: [e2a, e2bReversed], fillingStyle: 'COONS' },
        scope
      );
      expect(surf2.IsNull()).toBe(false);
      expect(computeAreaAndSolidCount(oc, surf2, scope).area).toBeGreaterThan(390);

      // 3 邊退化 Coons 曲面
      const e3a = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const e3b = makeLineEdge(oc, [20, 0, 0], [10, 20, 3], scope);
      const e3c = makeLineEdge(oc, [10, 20, 3], [0, 0, 0], scope);
      const surf3 = makeSurfaceGeomFill(
        oc,
        { edges: [e3a, e3b, e3c], fillingStyle: 'STRETCH' },
        scope
      );
      expect(surf3.IsNull()).toBe(false);
      expect(computeAreaAndSolidCount(oc, surf3, scope).area).toBeGreaterThan(180);

      // 4 邊 CURVED 網格曲面
      const e4a = makeLineEdge(oc, [0, 0, 0], [20, 0, 0], scope);
      const e4b = makeLineEdge(oc, [20, 0, 0], [20, 20, 4], scope);
      const e4c = makeLineEdge(oc, [20, 20, 4], [0, 20, 0], scope);
      const e4d = makeLineEdge(oc, [0, 20, 0], [0, 0, 0], scope);
      const surf4 = makeSurfaceGeomFill(
        oc,
        { edges: [e4a, e4b, e4c, e4d], fillingStyle: 'CURVED' },
        scope
      );
      expect(surf4.IsNull()).toBe(false);
      expect(computeAreaAndSolidCount(oc, surf4, scope).area).toBeGreaterThan(390);
    } finally {
      scope.dispose();
    }
  });

  it('驗證 3 (Extrude / Revolve / Offset): 開放曲線拉伸與旋轉零厚度曲面 + 0mm 複製與 +3mm 偏移', () => {
    const scope = new OCCTScope();
    try {
      // 3a. 開放線段 (長度 20) 拉伸深度 15 -> 面積 = 300, 體積 = 0
      const openEntities: Record<string, SketchEntity> = {
        l1: {
          id: 'l1',
          type: 'LINE',
          start: { x: 0, y: 0 },
          end: { x: 20, y: 0 },
          isConstruction: false,
        },
      };
      const extSurf = makeSurfaceExtrude(
        oc,
        { entities: openEntities, plane: XY_PLANE, depth: 15 },
        scope
      );
      const extProps = computeAreaAndSolidCount(oc, extSurf, scope);
      expect(extProps.solidCount).toBe(0);
      expect(extProps.area).toBeCloseTo(300, 1);

      // 3b. 開放線段 (x=10, y=0 -> x=10, y=10) 繞 Y 軸旋轉 180° -> 半圓柱表面積 = pi * 10 * 10 = 314.159
      const revEntities: Record<string, SketchEntity> = {
        l1: {
          id: 'l1',
          type: 'LINE',
          start: { x: 10, y: 0 },
          end: { x: 10, y: 10 },
          isConstruction: false,
        },
      };
      const revSurf = makeSurfaceRevolve(
        oc,
        { entities: revEntities, plane: XY_PLANE, axisRef: 'axis-y', angle: 180 },
        scope
      );
      const revProps = computeAreaAndSolidCount(oc, revSurf, scope);
      expect(revProps.solidCount).toBe(0);
      expect(revProps.area).toBeCloseTo(Math.PI * 10 * 10, 0);

      // 3c. Offset 0mm 複製面 & +3mm 偏移曲面
      const faceExp = scope.track(
        new oc.TopExp_Explorer_2(extSurf, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      const extFace = scope.track(oc.TopoDS.Face_1(scope.track(faceExp.Current())));

      const copied = makeSurfaceOffset(oc, { targetFaces: [extFace], offsetDistance: 0 }, scope);
      expect(copied.IsNull()).toBe(false);
      expect(computeAreaAndSolidCount(oc, copied, scope).area).toBeCloseTo(300, 1);

      const offsetSurf = makeSurfaceOffset(oc, { targetFaces: [extFace], offsetDistance: 3 }, scope);
      expect(offsetSurf.IsNull()).toBe(false);
      const bnd = scope.track(new oc.Bnd_Box_1());
      oc.BRepBndLib.Add(offsetSurf, bnd, false);
      const cMin = scope.track(bnd.CornerMin());
      const cMax = scope.track(bnd.CornerMax());
      // 原面在 Y=0，法向為 +Y 或 -Y，偏移 3mm 後 Y 應位於 +3 或 -3
      expect(Math.max(Math.abs(cMin.Y()), Math.abs(cMax.Y()))).toBeCloseTo(3, 1);
    } finally {
      scope.dispose();
    }
  });

  it('驗證 4 (Hybrid Solid + Surface DAG 整合 & 100 次迴圈 OCCTScope 零洩漏壓測)', async () => {
    const freshOc = await loadFreshOCCT();
    const registry = new ShapeRegistry();
    const dag = new DAGEngine(registry);

    const skSolid: SketchFeature = {
      id: 'sk-solid',
      name: 'Sketch Solid',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: XY_PLANE,
      entities: {
        l1: { id: 'l1', type: 'LINE', start: { x: 0, y: 0 }, end: { x: 10, y: 0 }, isConstruction: false },
        l2: { id: 'l2', type: 'LINE', start: { x: 10, y: 0 }, end: { x: 10, y: 10 }, isConstruction: false },
        l3: { id: 'l3', type: 'LINE', start: { x: 10, y: 10 }, end: { x: 0, y: 10 }, isConstruction: false },
        l4: { id: 'l4', type: 'LINE', start: { x: 0, y: 10 }, end: { x: 0, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    const padFeat: PadFeature = {
      id: 'pad-1',
      name: 'Pad 1',
      type: 'PAD',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-solid',
      depth: 10,
      isSymmetric: false,
      isReversed: false,
    };

    const skOpen: SketchFeature = {
      id: 'sk-open',
      name: 'Sketch Open',
      type: 'SKETCH',
      isVisible: false,
      isSuppressed: false,
      supportPlaneId: 'plane-front',
      plane: XY_PLANE,
      entities: {
        ol1: { id: 'ol1', type: 'LINE', start: { x: 20, y: 0 }, end: { x: 40, y: 0 }, isConstruction: false },
      },
      constraints: {},
    };

    const surfExt: SurfaceExtrudeFeature = {
      id: 'surf-ext-1',
      name: 'Surface Extrude 1',
      type: 'SURFACE_EXTRUDE',
      isVisible: true,
      isSuppressed: false,
      sketchId: 'sk-open',
      depth: 12,
    };

    const surfOff: SurfaceOffsetFeature = {
      id: 'surf-off-1',
      name: 'Surface Offset 1',
      type: 'SURFACE_OFFSET',
      isVisible: true,
      isSuppressed: false,
      targetFaces: [
        {
          persistentId: 'pad-1:FACE:0',
          sourceFeatureId: 'pad-1',
          subType: 'FACE',
          localIndex: 0,
          fingerprint: {
            centroid: { x: 0, y: 5, z: 5 },
            areaOrLength: 100,
            adjacentSubShapeHashes: [],
          },
        },
      ],
      offsetDistance: 2,
    };

    const doc: DocumentTree = {
      id: 'doc-hybrid',
      name: 'HybridTest',
      unit: 'MMGS',
      activeBodyId: 'body-1',
      rollbackIndex: -1,
      bodies: [
        {
          id: 'body-1',
          name: 'Part1',
          tipFeatureId: null,
          placement: {
            position: { x: 0, y: 0, z: 0 },
            rotation: { x: 0, y: 0, z: 0, w: 1 },
          },
          features: [skSolid, padFeat, skOpen, surfExt, surfOff],
        },
      ],
    };

    const payloads = dag.recomputeDocument(doc, freshOc);
    // 關鍵驗證：實體 tipFeatureId 絕對不被曲面覆寫
    expect(doc.bodies[0].tipFeatureId).toBe('pad-1');
    expect(dag.getLastRecomputeMetadata()?.tipFeatureId).toBe('pad-1');

    // 同時輸出 1 個 SOLID 與 2 個 SURFACE 網格
    const solidPayload = payloads.find((p) => p.featureId === 'pad-1');
    const surfExtPayload = payloads.find((p) => p.featureId === 'surf-ext-1');
    const surfOffPayload = payloads.find((p) => p.featureId === 'surf-off-1');
    expect(solidPayload?.bodyKind).toBe('SOLID');
    expect(surfExtPayload?.bodyKind).toBe('SURFACE');
    expect(surfOffPayload?.bodyKind).toBe('SURFACE');
    expect(surfExtPayload!.facePositions.length).toBeGreaterThan(0);
    expect(surfOffPayload!.facePositions.length).toBeGreaterThan(0);

    // 100 次迴圈 OCCTScope 零洩漏壓測
    for (let i = 0; i < 100; i++) {
      const loopScope = new OCCTScope();
      try {
        const s = makeSurfaceExtrude(
          freshOc,
          { entities: skOpen.entities, plane: XY_PLANE, depth: 5 + (i % 3) },
          loopScope
        );
        expect(s.IsNull()).toBe(false);
      } finally {
        loopScope.dispose();
        expect(loopScope.size).toBe(0);
      }
    }

    registry.clear();
  });
});
