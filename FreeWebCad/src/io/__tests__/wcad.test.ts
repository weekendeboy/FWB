import { describe, it, expect } from 'vitest';
import { WCADWriter } from '../wcad/WCADWriter';
import { WCADReader } from '../wcad/WCADReader';
import { createDefaultDocument } from '../../store/useCadStore';
import { TransferableMeshPayload } from '../../types/worker-rpc';

describe('WCADWriter & WCADReader native format roundtrip', () => {
  it('correctly serializes and deserializes DocumentTree with full binary meshes', () => {
    const doc = createDefaultDocument('BracketPart');

    const mockMesh1: TransferableMeshPayload = {
      featureId: 'feat-pad-01',
      boundingBox: {
        min: { x: -10, y: -20, z: -30 },
        max: { x: 50, y: 60, z: 70 },
      },
      facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 10, 10, 0]),
      faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      faceIndices: new Uint32Array([0, 1, 2]),
      faceIdMap: new Uint32Array([0]),
      edgePositions: new Float32Array([0, 0, 0, 10, 0, 0]),
      edgeIdMap: new Uint32Array([1]),
      vertexPositions: new Float32Array([0, 0, 0, 10, 0, 0]),
    };

    const mockMesh2: TransferableMeshPayload = {
      featureId: 'feat-pocket-02',
      boundingBox: {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 1, y: 1, z: 1 },
      },
      facePositions: new Float32Array([1, 2, 3]),
      faceNormals: new Float32Array([0, 1, 0]),
      faceIndices: new Uint32Array([0]),
      faceIdMap: new Uint32Array([2]),
      edgePositions: new Float32Array([1, 2, 3, 4, 5, 6]),
      edgeIdMap: new Uint32Array([3]),
      vertexPositions: new Float32Array([1, 2, 3]),
    };

    // 1. 序列化
    const serializedBytes = WCADWriter.serialize(doc, [mockMesh1, mockMesh2], {
      author: 'TestEngineer',
    });
    expect(serializedBytes.byteLength).toBeGreaterThan(0);

    // 2. 反序列化
    const pkg = WCADReader.deserialize(serializedBytes);

    expect(pkg.document.name).toBe('BracketPart');
    expect(pkg.document.bodies.length).toBe(1);
    expect(pkg.metadata.author).toBe('TestEngineer');
    expect(pkg.metadata.application).toBe('FreeWebCad');

    // 3. 網格二進位資料比對
    expect(pkg.meshes.length).toBe(2);

    const restoredMesh1 = pkg.meshes.find((m) => m.featureId === 'feat-pad-01');
    expect(restoredMesh1).toBeDefined();
    expect(restoredMesh1?.boundingBox).toEqual(mockMesh1.boundingBox);
    expect(Array.from(restoredMesh1?.facePositions || [])).toEqual(Array.from(mockMesh1.facePositions));
    expect(Array.from(restoredMesh1?.faceNormals || [])).toEqual(Array.from(mockMesh1.faceNormals));
    expect(Array.from(restoredMesh1?.faceIndices || [])).toEqual(Array.from(mockMesh1.faceIndices));
    expect(Array.from(restoredMesh1?.edgePositions || [])).toEqual(Array.from(mockMesh1.edgePositions));
    expect(Array.from(restoredMesh1?.edgeIdMap || [])).toEqual(Array.from(mockMesh1.edgeIdMap));
    expect(Array.from(restoredMesh1?.vertexPositions || [])).toEqual(Array.from(mockMesh1.vertexPositions));
  });

  it('throws descriptive error on invalid or corrupted data', () => {
    const corrupted = new Uint8Array([1, 2, 3, 4, 5]);
    expect(() => WCADReader.deserialize(corrupted)).toThrow('無法解壓 .wcad 檔案');
  });
});
