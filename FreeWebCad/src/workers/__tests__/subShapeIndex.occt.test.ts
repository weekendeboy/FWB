import { describe, it, expect } from 'vitest';
import { loadFreshOCCT } from './helpers/loadRealOCCT';
import { buildSubShapeIndex, getSubShape, tesselateShape, SubShapeKind } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';

describe('V3 SubShape Unique Index Contract Verification', () => {
  it('verifies roundtrip and payload indexing for Box (6/12/8)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10));
      const box = mkBox.Shape();

      const index = buildSubShapeIndex(oc, box, scope);
      console.log('=== [V3 立方體 (Box) 子圖元統計] ===');
      console.log(`Faces: ${index.faceCount}, Edges: ${index.edgeCount}, Vertices: ${index.vertexCount}`);

      expect(index.faceCount).toBe(6);
      expect(index.edgeCount).toBe(12);
      expect(index.vertexCount).toBe(8);

      // 往返驗證
      const kinds: SubShapeKind[] = ['FACE', 'EDGE', 'VERTEX'];
      for (const kind of kinds) {
        const count = kind === 'FACE' ? index.faceCount : kind === 'EDGE' ? index.edgeCount : index.vertexCount;
        const list = kind === 'FACE' ? index.faces : kind === 'EDGE' ? index.edges : index.vertices;
        const expectedType =
          kind === 'FACE'
            ? oc.TopAbs_ShapeEnum.TopAbs_FACE
            : kind === 'EDGE'
              ? oc.TopAbs_ShapeEnum.TopAbs_EDGE
              : oc.TopAbs_ShapeEnum.TopAbs_VERTEX;

        for (let i = 0; i < count; i++) {
          const s = getSubShape(oc, index, kind, i)!;
          expect(s).toBeDefined();

          // 驗證 ShapeType
          const sType = typeof s.ShapeType === 'function' ? s.ShapeType() : (s as any).ShapeType;
          const sTypeVal = typeof sType === 'object' && sType !== null && 'value' in sType ? (sType as any).value : Number(sType);
          const expVal = typeof expectedType === 'object' && expectedType !== null && 'value' in expectedType ? (expectedType as any).value : Number(expectedType);
          expect(sTypeVal).toBe(expVal);

          // 驗證反查索引
          const reverseIndex = list.findIndex((item) => item.IsSame!(s));
          expect(reverseIndex).toBe(i);
        }
      }

      // 與 payload faceIdMap / edgeIdMap 一致性驗證
      const payload = tesselateShape(oc, box, 'box-test');
      for (let i = 0; i < payload.faceIdMap.length; i++) {
        const fId = payload.faceIdMap[i];
        expect(fId).toBeGreaterThanOrEqual(0);
        expect(fId).toBeLessThan(index.faceCount);
      }
      for (let i = 0; i < payload.edgeIdMap.length; i++) {
        const eId = payload.edgeIdMap[i];
        expect(eId).toBeGreaterThanOrEqual(0);
        expect(eId).toBeLessThan(index.edgeCount);
      }
      console.log('Box payload ID maps match index range [0, count)');
    } finally {
      scope.dispose();
    }
  });

  it('verifies roundtrip and payload indexing for Cylinder (3/3/2)', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      const mkCyl = scope.track(new (oc as any).BRepPrimAPI_MakeCylinder_1(5, 10));
      const cyl = mkCyl.Shape();

      const index = buildSubShapeIndex(oc, cyl, scope);
      console.log('=== [V3 圓柱 (Cylinder) 子圖元統計] ===');
      console.log(`Faces: ${index.faceCount}, Edges: ${index.edgeCount}, Vertices: ${index.vertexCount}`);

      expect(index.faceCount).toBe(3);
      expect(index.edgeCount).toBe(3);
      expect(index.vertexCount).toBe(2);

      // 往返驗證
      const kinds: SubShapeKind[] = ['FACE', 'EDGE', 'VERTEX'];
      for (const kind of kinds) {
        const count = kind === 'FACE' ? index.faceCount : kind === 'EDGE' ? index.edgeCount : index.vertexCount;
        const list = kind === 'FACE' ? index.faces : kind === 'EDGE' ? index.edges : index.vertices;

        for (let i = 0; i < count; i++) {
          const s = getSubShape(oc, index, kind, i)!;
          expect(s).toBeDefined();

          // 驗證反查索引 (以 IsSame 忽略 Orientation)
          const reverseIndex = list.findIndex((item) => item.IsSame!(s));
          expect(reverseIndex).toBe(i);
        }
      }

      // 驗證縫合邊 (Seam edge) 經不同走訪方向是否唯一化為同一索引
      // 在圓柱中，縫合邊在側面上以 FORWARD 與 REVERSED 兩次出現
      let seamCountInExplorer = 0;
      const seamExp = scope.track(new oc.TopExp_Explorer_2(cyl, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
      while (seamExp.More()) {
        seamCountInExplorer++;
        seamExp.Next();
      }
      console.log(`Cylinder raw edges encountered by explorer: ${seamCountInExplorer}, unique indexed: ${index.edgeCount}`);
      expect(seamCountInExplorer).toBeGreaterThan(index.edgeCount);

      const payload = tesselateShape(oc, cyl, 'cyl-test');
      for (let i = 0; i < payload.faceIdMap.length; i++) {
        expect(payload.faceIdMap[i]).toBeLessThan(index.faceCount);
      }
      for (let i = 0; i < payload.edgeIdMap.length; i++) {
        expect(payload.edgeIdMap[i]).toBeLessThan(index.edgeCount);
      }
    } finally {
      scope.dispose();
    }
  });

  it('verifies roundtrip and topology for Box cut with Through Hole', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 1. 立方體 20x20x10，放置於中心 (-10, -10, 0) 到 (10, 10, 10)
      const pntCorner = scope.track(new oc.gp_Pnt_3(-10, -10, 0));
      const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_2(pntCorner, 20, 20, 10));
      const box = mkBox.Shape();

      // 2. 貫穿圓柱 r=5, h=10，位於原點 (0, 0, 0) 沿 +Z 軸貫穿立方體
      const mkCyl = scope.track(new (oc as any).BRepPrimAPI_MakeCylinder_1(5, 10));
      const cyl = mkCyl.Shape();

      // 3. 布林差集 Cut
      const mkCut = scope.track(new (oc as any).BRepAlgoAPI_Cut_3(box, cyl));
      mkCut.Build();
      expect(mkCut.IsDone()).toBe(true);
      const cutShape = mkCut.Shape();

      // 4. 建立子圖元索引
      const index = buildSubShapeIndex(oc, cutShape, scope);
      console.log('=== [V3 立方體貫穿圓孔 (Box with Through Hole) 子圖元統計] ===');
      console.log(`Faces: ${index.faceCount}, Edges: ${index.edgeCount}, Vertices: ${index.vertexCount}`);

      // 往返驗證
      const kinds: SubShapeKind[] = ['FACE', 'EDGE', 'VERTEX'];
      for (const kind of kinds) {
        const count = kind === 'FACE' ? index.faceCount : kind === 'EDGE' ? index.edgeCount : index.vertexCount;
        const list = kind === 'FACE' ? index.faces : kind === 'EDGE' ? index.edges : index.vertices;

        for (let i = 0; i < count; i++) {
          const s = getSubShape(oc, index, kind, i)!;
          const reverseIndex = list.findIndex((item) => item.IsSame!(s));
          expect(reverseIndex).toBe(i);
        }
      }

      // 拓撲幾何預期驗證：
      // 立方體外表面 (6面，頂面與底面各帶一個孔洞) + 圓柱孔內壁 (1面) = 7面
      // 邊：立方體原 12 邊 + 頂面圓周邊 (1或2段) + 底面圓周邊 (1或2段) + 圓柱縫合邊 (1條) = 15 邊
      // 頂點：立方體原 8 頂點 + 頂面圓周縫合頂點 (1個) + 底面圓周縫合頂點 (1個) = 10 頂點
      console.log(
        `實測結果: Face=${index.faceCount} (預期約 7), Edge=${index.edgeCount} (預期約 15), Vertex=${index.vertexCount} (預期約 10)`
      );
      expect(index.faceCount).toBe(7);
      expect(index.edgeCount).toBe(15);
      expect(index.vertexCount).toBe(10);

      // payload 驗證
      const payload = tesselateShape(oc, cutShape, 'cut-shape-test');
      expect(payload.facePositions.length).toBeGreaterThan(0);
      expect(payload.edgePositions.length).toBeGreaterThan(0);
      expect(payload.vertexPositions.length).toBeGreaterThan(0);
    } finally {
      scope.dispose();
    }
  });

  it('Task 3.74: 大型模型 (>1,000 邊) 雙軌 O(N) 索引順序與原始 TopExp_Explorer 100% 一致且顯著提速，並驗證同 Scope 重用與 SetToFillHistory(false) 零洩漏', async () => {
    const oc = await loadFreshOCCT();
    const scope = new OCCTScope();

    try {
      // 建構 110 個獨立相鄰方塊之 Compound（660 Faces / 1,320 Edges / 880 Vertices）
      const rec = oc as unknown as Record<string, unknown>;
      const BuilderCtor = (rec.BRep_Builder_1 ?? rec.BRep_Builder) as new () => {
        MakeCompound: (c: unknown) => void;
        Add: (c: unknown, s: unknown) => void;
        delete: () => void;
      };
      const CompoundCtor = (rec.TopoDS_Compound_1 ?? rec.TopoDS_Compound) as new () => unknown;
      const builder = scope.track(new BuilderCtor() as unknown as import('../cad/OCCTScope').Deletable) as unknown as {
        MakeCompound: (c: unknown) => void;
        Add: (c: unknown, s: unknown) => void;
      };
      const compound = scope.track(new CompoundCtor() as unknown as import('../cad/OCCTScope').Deletable) as unknown as import('../../types/occ').TopoDS_Shape;
      builder.MakeCompound(compound);

      for (let i = 0; i < 110; i++) {
        const p = scope.track(new oc.gp_Pnt_3((i % 11) * 15, Math.floor(i / 11) * 15, 0));
        const mkBox = scope.track(new (oc as unknown as { BRepPrimAPI_MakeBox_2: new (pt: unknown, dx: number, dy: number, dz: number) => { Shape: () => import('../../types/occ').TopoDS_Shape; delete: () => void } }).BRepPrimAPI_MakeBox_2(p, 10, 10, 10));
        const b = scope.track(mkBox.Shape());
        builder.Add(compound, b);
      }

      // 1. 取得參考 O(N^2) TopExp_Explorer_2 走訪順序（僅記錄用於比對）
      const refFaces: import('../../types/occ').TopoDS_Shape[] = [];
      const refEdges: import('../../types/occ').TopoDS_Shape[] = [];
      const refVerts: import('../../types/occ').TopoDS_Shape[] = [];

      const tNaiveStart = performance.now();
      const collectNaive = (shapeType: number, target: import('../../types/occ').TopoDS_Shape[]) => {
        const exp = scope.track(new oc.TopExp_Explorer_2(compound, shapeType, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
        while (exp.More()) {
          const cur = scope.track(exp.Current());
          if (!target.some((x) => (x.IsSame ? x.IsSame(cur) : x === cur))) {
            target.push(cur);
          }
          exp.Next();
        }
      };
      collectNaive(oc.TopAbs_ShapeEnum.TopAbs_FACE as unknown as number, refFaces);
      collectNaive(oc.TopAbs_ShapeEnum.TopAbs_EDGE as unknown as number, refEdges);
      collectNaive(oc.TopAbs_ShapeEnum.TopAbs_VERTEX as unknown as number, refVerts);
      const tNaiveMs = performance.now() - tNaiveStart;

      expect(refEdges.length).toBeGreaterThan(1000);

      // 2. 量測 Task 3.74 雙軌 O(N) buildSubShapeIndex 與同 Scope 快取命中
      const fastScope = new OCCTScope();
      const tFastStart = performance.now();
      const fastIndex = buildSubShapeIndex(oc, compound, fastScope);
      const tFastMs = performance.now() - tFastStart;

      const tCachedStart = performance.now();
      const cachedIndex = buildSubShapeIndex(oc, compound, fastScope);
      const tCachedMs = performance.now() - tCachedStart;

      expect(cachedIndex).toBe(fastIndex);
      expect(fastIndex.faceCount).toBe(refFaces.length);
      expect(fastIndex.edgeCount).toBe(refEdges.length);
      expect(fastIndex.vertexCount).toBe(refVerts.length);

      // 逐一驗證 0-based 編號順序 100% 一致
      for (let i = 0; i < refFaces.length; i++) {
        expect(fastIndex.faces[i].IsSame!(refFaces[i])).toBe(true);
      }
      for (let i = 0; i < refEdges.length; i++) {
        expect(fastIndex.edges[i].IsSame!(refEdges[i])).toBe(true);
      }
      for (let i = 0; i < refVerts.length; i++) {
        expect(fastIndex.vertices[i].IsSame!(refVerts[i])).toBe(true);
      }

      console.log(
        `[Task 3.74 Benchmark (>1000 edges: ${refEdges.length})] Naive=${tNaiveMs.toFixed(1)}ms, Fast=${tFastMs.toFixed(1)}ms, Cached=${tCachedMs.toFixed(3)}ms`
      );
      expect(tFastMs).toBeLessThan(tNaiveMs);

      fastScope.dispose();
      // 驗證 dispose 後重新建立，不會回傳已釋放之快取實例
      const freshIndex = buildSubShapeIndex(oc, compound, fastScope);
      expect(freshIndex).not.toBe(fastIndex);
      expect(freshIndex.edgeCount).toBe(refEdges.length);
      fastScope.dispose();

      // 3. 驗證 SetToFillHistory(false) 預覽模式布林差集維持精確幾何且無 Heap 洩漏
      const { cutShapes, runWithBooleanFillHistory } = await import('../cad/operations/booleanOps');
      const mkB1 = scope.track(new (oc as unknown as { BRepPrimAPI_MakeBox_1: new (dx: number, dy: number, dz: number) => { Shape: () => import('../../types/occ').TopoDS_Shape; delete: () => void } }).BRepPrimAPI_MakeBox_1(20, 20, 20));
      const box1 = scope.track(mkB1.Shape());
      const mkB2 = scope.track(new (oc as unknown as { BRepPrimAPI_MakeBox_1: new (dx: number, dy: number, dz: number) => { Shape: () => import('../../types/occ').TopoDS_Shape; delete: () => void } }).BRepPrimAPI_MakeBox_1(10, 10, 20));
      const box2 = scope.track(mkB2.Shape());

      const runPreviewCut = () => {
        const inner = new OCCTScope();
        try {
          const cutRes = inner.track(
            runWithBooleanFillHistory(false, () => cutShapes(oc, box1, box2, inner))
          );
          expect(cutRes.IsNull()).toBe(false);
        } finally {
          inner.dispose();
        }
      };

      for (let i = 0; i < 3; i++) runPreviewCut();
      const heapBefore = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      for (let i = 0; i < 50; i++) runPreviewCut();
      const heapAfter = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.byteLength;
      expect(heapAfter).toBe(heapBefore);
    } finally {
      scope.dispose();
    }
  }, 60_000);
});
