import { describe, it, expect } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { tesselateShape, buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { OCCTScope } from '../cad/OCCTScope';

describe('Real OCCT Tesselation & SubShape Unique Index Pipeline', () => {
  it('correctly extracts unique sub-shapes, faces, edges, and vertices for a Box', async () => {
    const oc = await loadRealOCCT();
    const scope = new OCCTScope();

    try {
      // 建立 10x10x10mm 立方體
      const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10));
      const boxShape = mkBox.Shape();

      // 1. 驗證 buildSubShapeIndex 索引契約
      const subIndex = buildSubShapeIndex(oc, boxShape, scope);
      expect(subIndex.faceCount).toBe(6);
      expect(subIndex.edgeCount).toBe(12);
      expect(subIndex.vertexCount).toBe(8);

      // 驗證 getSubShape
      const f0 = getSubShape(oc, subIndex, 'FACE', 0);
      expect(f0).toBeDefined();
      expect(f0.IsNull()).toBe(false);

      const e0 = getSubShape(oc, subIndex, 'EDGE', 0);
      expect(e0).toBeDefined();
      expect(e0.IsNull()).toBe(false);

      const v0 = getSubShape(oc, subIndex, 'VERTEX', 0);
      expect(v0).toBeDefined();
      expect(v0.IsNull()).toBe(false);

      // 2. 驗證網格細分與三角化
      const payload = tesselateShape(oc, boxShape, 'feat-box');

      // 立方體面驗證
      const uniqueFaceIds = Array.from(new Set(payload.faceIdMap)).sort((a, b) => a - b);
      expect(uniqueFaceIds.length).toBe(6);
      expect(uniqueFaceIds).toEqual([0, 1, 2, 3, 4, 5]);

      // 立方體邊線驗證
      const uniqueEdgeIds = Array.from(new Set(payload.edgeIdMap)).sort((a, b) => a - b);
      expect(uniqueEdgeIds.length).toBe(12);
      expect(uniqueEdgeIds).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      // 直線每邊 1 個 segment，12 邊共 12 segments
      expect(payload.edgePositions.length / 6).toBe(12);

      // 頂點驗證：精確 8 個唯一頂點
      expect(payload.vertexPositions.length / 3).toBe(8);

      // 3. 驗證所有三角面法線朝外 (Outward-pointing normals)
      // 立方體中心為 (5, 5, 5)
      const center = { x: 5, y: 5, z: 5 };
      const numTriangles = payload.faceIndices.length / 3;
      expect(numTriangles).toBe(12); // 立方體 6 面，每面 2 個三角形

      for (let t = 0; t < numTriangles; t++) {
        const i1 = payload.faceIndices[t * 3];
        const i2 = payload.faceIndices[t * 3 + 1];
        const i3 = payload.faceIndices[t * 3 + 2];

        // 三角形幾何重心
        const triCenterX = (payload.facePositions[i1 * 3] + payload.facePositions[i2 * 3] + payload.facePositions[i3 * 3]) / 3;
        const triCenterY = (payload.facePositions[i1 * 3 + 1] + payload.facePositions[i2 * 3 + 1] + payload.facePositions[i3 * 3 + 1]) / 3;
        const triCenterZ = (payload.facePositions[i1 * 3 + 2] + payload.facePositions[i2 * 3 + 2] + payload.facePositions[i3 * 3 + 2]) / 3;

        // 三角形向外向量
        const dirX = triCenterX - center.x;
        const dirY = triCenterY - center.y;
        const dirZ = triCenterZ - center.z;

        // 三角形頂點法向量均值
        const normX = (payload.faceNormals[i1 * 3] + payload.faceNormals[i2 * 3] + payload.faceNormals[i3 * 3]) / 3;
        const normY = (payload.faceNormals[i1 * 3 + 1] + payload.faceNormals[i2 * 3 + 1] + payload.faceNormals[i3 * 3 + 1]) / 3;
        const normZ = (payload.faceNormals[i1 * 3 + 2] + payload.faceNormals[i2 * 3 + 2] + payload.faceNormals[i3 * 3 + 2]) / 3;

        const dot = dirX * normX + dirY * normY + dirZ * normZ;
        expect(dot).toBeGreaterThan(0);
      }
    } finally {
      scope.dispose();
    }
  });

  it('correctly extracts sub-shapes for a Cylinder (3 faces, 3 edges, 2 vertices)', async () => {
    const oc = await loadRealOCCT();
    const scope = new OCCTScope();

    try {
      // 建立半徑 5mm、高 20mm 圓柱
      const mkCyl = scope.track(new (oc as any).BRepPrimAPI_MakeCylinder_1(5, 20));
      const cylShape = mkCyl.Shape();

      const subIndex = buildSubShapeIndex(oc, cylShape, scope);
      // 實測確認：圓柱包含頂面、底面、側曲面共 3 面；頂圓、底圓、側縫共 3 邊；頂點 2 個
      expect(subIndex.faceCount).toBe(3);
      expect(subIndex.edgeCount).toBe(3);
      expect(subIndex.vertexCount).toBe(2);

      const payload = tesselateShape(oc, cylShape, 'feat-cyl');
      const uniqueFaceIds = new Set(payload.faceIdMap);
      const uniqueEdgeIds = new Set(payload.edgeIdMap);

      expect(uniqueFaceIds.size).toBe(3);
      expect(uniqueEdgeIds.size).toBe(3);
      expect(payload.vertexPositions.length / 3).toBe(2);
    } finally {
      scope.dispose();
    }
  });

  it('demonstrates non-linear WASM memory growth across 200 consecutive tesselation runs', async () => {
    const oc = await loadRealOCCT();
    const scope = new OCCTScope();

    const mkBox = scope.track(new (oc as any).BRepPrimAPI_MakeBox_1(10, 10, 10));
    const shape = mkBox.Shape();

    const initialHeap = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
    const snapshots: Record<number, number> = {};

    for (let i = 1; i <= 200; i++) {
      tesselateShape(oc, shape, `run-${i}`);
      if (i === 1 || i === 50 || i === 100 || i === 200) {
        const wasmMem = (oc as unknown as { HEAPU8: Uint8Array }).HEAPU8.length;
        snapshots[i] = wasmMem;
      }
    }

    console.log('=== [修補後連續 200 次細分 WASM 記憶體量測] ===', snapshots);

    // 門檻依據：WASM 記憶體在 200 次迭代中無膨脹，第 200 次與第 1 次 / 初始堆積完全相同
    expect(snapshots[200]).toBe(snapshots[1]);
    expect(snapshots[200]).toBeLessThanOrEqual(initialHeap);

    scope.dispose();
  });
});
