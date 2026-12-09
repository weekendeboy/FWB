import { describe, it, expect } from 'vitest';
import { writeBinaryStlFromPayloads } from '../cad/io/stlWriter';
import { TransferableMeshPayload } from '../../types/worker-rpc';

describe('CAD Worker STL Binary Serialization', () => {
  it('serializes single triangle to standard 80-byte header binary STL with facet normal and vertices', () => {
    // 建立 1 個三角形: (0,0,0) -> (10,0,0) -> (0,10,0), 法向量 (0, 0, 1)
    const mockPayload: TransferableMeshPayload = {
      featureId: 'feat-stl-test',
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 0 } },
      facePositions: new Float32Array([
        0, 0, 0,
        10, 0, 0,
        0, 10, 0,
      ]),
      faceNormals: new Float32Array([
        0, 0, 1,
        0, 0, 1,
        0, 0, 1,
      ]),
      faceIndices: new Uint32Array([0, 1, 2]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array(0),
      edgeIdMap: new Uint32Array(0),
      vertexPositions: new Float32Array(0),
    };

    const stlBuffer = writeBinaryStlFromPayloads([mockPayload]);

    // 格式驗證：80 bytes 標頭 + 4 bytes 面數 + 1 * 50 bytes 三角形 = 134 bytes
    expect(stlBuffer.byteLength).toBe(80 + 4 + 50);

    const view = new DataView(stlBuffer);

    // 驗證標頭 ASCII 格式
    const uint8 = new Uint8Array(stlBuffer);
    const headerStr = String.fromCharCode(...Array.from(uint8.slice(0, 37)));
    expect(headerStr).toBe('FreeWebCad Binary STL 3D Model Export');

    // 驗證三角形數量
    const numTriangles = view.getUint32(80, true);
    expect(numTriangles).toBe(1);

    // 驗證法向量 (0, 0, 1)
    const nx = view.getFloat32(84, true);
    const ny = view.getFloat32(88, true);
    const nz = view.getFloat32(92, true);
    expect(nx).toBeCloseTo(0);
    expect(ny).toBeCloseTo(0);
    expect(nz).toBeCloseTo(1);

    // 驗證頂點 1: (0, 0, 0)
    expect(view.getFloat32(96, true)).toBeCloseTo(0);
    expect(view.getFloat32(100, true)).toBeCloseTo(0);
    expect(view.getFloat32(104, true)).toBeCloseTo(0);

    // 驗證頂點 2: (10, 0, 0)
    expect(view.getFloat32(108, true)).toBeCloseTo(10);
    expect(view.getFloat32(112, true)).toBeCloseTo(0);
    expect(view.getFloat32(116, true)).toBeCloseTo(0);

    // 驗證頂點 3: (0, 10, 0)
    expect(view.getFloat32(120, true)).toBeCloseTo(0);
    expect(view.getFloat32(124, true)).toBeCloseTo(10);
    expect(view.getFloat32(128, true)).toBeCloseTo(0);

    // 驗證屬性字元組 count (0)
    expect(view.getUint16(132, true)).toBe(0);
  });

  it('correctly handles empty payload, outputting valid 84-byte STL with 0 triangles', () => {
    const emptyPayload: TransferableMeshPayload = {
      featureId: 'empty',
      boundingBox: { min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 } },
      facePositions: new Float32Array(0),
      faceNormals: new Float32Array(0),
      faceIndices: new Uint32Array(0),
      faceIdMap: new Uint32Array(0),
      edgePositions: new Float32Array(0),
      edgeIdMap: new Uint32Array(0),
      vertexPositions: new Float32Array(0),
    };

    const buffer = writeBinaryStlFromPayloads([emptyPayload]);
    expect(buffer.byteLength).toBe(84);

    const view = new DataView(buffer);
    expect(view.getUint32(80, true)).toBe(0);
  });
});
