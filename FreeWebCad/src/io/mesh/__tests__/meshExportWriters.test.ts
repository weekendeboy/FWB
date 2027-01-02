import { describe, expect, it } from 'vitest';
import type { Matrix4x4 } from '../../../types/math';
import type { TransferableMeshPayload } from '../../../types/worker-rpc';
import {
  base64ToUint8Array,
  bytesToBase64,
  writeBinaryStlFromMeshEntries,
  writeGlbFromMeshEntries,
  writeObjFromMeshEntries,
} from '../meshExportWriters';

function makeSingleTriangleMesh(): Pick<
  TransferableMeshPayload,
  'facePositions' | 'faceNormals' | 'faceIndices'
> {
  return {
    facePositions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
    faceNormals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    faceIndices: new Uint32Array([0, 1, 2]),
  };
}

function makeTranslatedMatrix(tx: number, ty: number, tz: number): Matrix4x4 {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1,
  ];
}

describe('meshExportWriters', () => {
  it('roundtrips bytes through base64 encoding/decoding without Buffer', () => {
    const src = new Uint8Array(257);
    for (let i = 0; i < src.length; i++) {
      src[i] = (i * 37 + 11) & 0xff;
    }
    const b64 = bytesToBase64(src);
    const decoded = base64ToUint8Array(b64);
    expect(decoded.byteLength).toBe(src.byteLength);
    expect(Array.from(decoded)).toEqual(Array.from(src));
  });

  it('writes standard 84+50*N binary STL with transformed vertices', () => {
    const buf = writeBinaryStlFromMeshEntries(
      [
        {
          name: 'TriA',
          mesh: makeSingleTriangleMesh(),
          transformMatrix: makeTranslatedMatrix(5, 0, 0),
        },
        {
          name: 'TriB',
          mesh: makeSingleTriangleMesh(),
        },
      ],
      'UnitTestAssembly'
    );

    expect(buf.byteLength).toBe(84 + 50 * 2);
    const view = new DataView(buf);
    expect(view.getUint32(80, true)).toBe(2);
    // First triangle vertex 0 X = 0 + 5 = 5
    expect(view.getFloat32(84 + 12, true)).toBeCloseTo(5, 5);
    // Second triangle vertex 0 X = 0
    expect(view.getFloat32(84 + 50 + 12, true)).toBeCloseTo(0, 5);
  });

  it('writes valid 1-based indexed OBJ with multiple object groups', () => {
    const out = writeObjFromMeshEntries([
      {
        name: 'Part One',
        mesh: makeSingleTriangleMesh(),
        transformMatrix: makeTranslatedMatrix(2, 3, 4),
      },
      {
        name: 'Part Two',
        mesh: makeSingleTriangleMesh(),
      },
    ]);

    expect(out.vertexCount).toBe(6);
    expect(out.triangleCount).toBe(2);
    expect(out.text).toContain('o Part_One');
    expect(out.text).toContain('o Part_Two');
    expect(out.text).toContain('v 2 3 4');
    expect(out.text).toContain('f 1//1 2//2 3//3');
    expect(out.text).toContain('f 4//4 5//5 6//6');
  });

  it('writes valid 4-byte-aligned glTF 2.0 binary (GLB) with materials and bounds', () => {
    const out = writeGlbFromMeshEntries([
      {
        name: 'ColoredPart',
        mesh: makeSingleTriangleMesh(),
        transformMatrix: makeTranslatedMatrix(1, 2, 3),
        color: [0.2, 0.5, 0.8],
      },
    ]);

    expect(out.vertexCount).toBe(3);
    expect(out.triangleCount).toBe(1);
    expect(out.buffer.byteLength % 4).toBe(0);

    const view = new DataView(out.buffer);
    expect(view.getUint32(0, true)).toBe(0x46546c67); // "glTF"
    expect(view.getUint32(4, true)).toBe(2);
    expect(view.getUint32(8, true)).toBe(out.buffer.byteLength);

    const jsonChunkLen = view.getUint32(12, true);
    expect(jsonChunkLen % 4).toBe(0);
    expect(view.getUint32(16, true)).toBe(0x4e4f534a); // "JSON"

    const jsonBytes = new Uint8Array(out.buffer, 20, jsonChunkLen);
    const gltf = JSON.parse(new TextDecoder().decode(jsonBytes).trim()) as {
      asset: { version: string };
      meshes: Array<{ name: string; primitives: unknown[] }>;
      materials?: Array<{ pbrMetallicRoughness: { baseColorFactor: number[] } }>;
      accessors: Array<{ min?: number[]; max?: number[] }>;
    };
    expect(gltf.asset.version).toBe('2.0');
    expect(gltf.meshes[0].name).toBe('ColoredPart');
    expect(gltf.materials?.[0].pbrMetallicRoughness.baseColorFactor).toEqual([0.2, 0.5, 0.8, 1]);
    expect(gltf.accessors[0].min).toEqual([1, 2, 3]);
    expect(gltf.accessors[0].max).toEqual([11, 12, 3]);

    const binOffset = 20 + jsonChunkLen;
    const binChunkLen = view.getUint32(binOffset, true);
    expect(binChunkLen % 4).toBe(0);
    expect(view.getUint32(binOffset + 4, true)).toBe(0x004e4942); // "BIN\0"
  });
});
