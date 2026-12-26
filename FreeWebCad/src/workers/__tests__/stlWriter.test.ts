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

  it('preserves writeBinaryStlFromPayloads([]) 84-byte header contract and rejects it in validateBinaryStlBuffer', async () => {
    const { validateBinaryStlBuffer } = await import('../cad/io/stlValidation');
    const emptyBuf = writeBinaryStlFromPayloads([]);
    expect(emptyBuf.byteLength).toBe(84);
    expect(new DataView(emptyBuf).getUint32(80, true)).toBe(0);

    const res = validateBinaryStlBuffer(emptyBuf);
    expect(res.valid).toBe(false);
    expect(res.triangleCount).toBe(0);
    expect(res.defects.some((d) => d.kind === 'ZERO_TRIANGLES')).toBe(true);
  });
});

import { validateBinaryStlBuffer } from '../cad/io/stlValidation';

type Vec3 = [number, number, number];
interface FacetSpec {
  v1: Vec3;
  v2: Vec3;
  v3: Vec3;
  normal?: Vec3;
}

function computeUnitNormal(v1: Vec3, v2: Vec3, v3: Vec3): Vec3 {
  const ax = v2[0] - v1[0];
  const ay = v2[1] - v1[1];
  const az = v2[2] - v1[2];
  const bx = v3[0] - v1[0];
  const by = v3[1] - v1[1];
  const bz = v3[2] - v1[2];
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  const len = Math.hypot(cx, cy, cz);
  if (len <= 1e-12) return [0, 0, 1];
  return [cx / len, cy / len, cz / len];
}

function buildBinaryStlFromFacets(facets: FacetSpec[]): ArrayBuffer {
  const buffer = new ArrayBuffer(84 + facets.length * 50);
  const view = new DataView(buffer);
  const uint8 = new Uint8Array(buffer);
  const hdr = 'FreeWebCad S6A-3 Test STL';
  for (let i = 0; i < hdr.length; i++) {
    uint8[i] = hdr.charCodeAt(i);
  }
  view.setUint32(80, facets.length, true);

  let offset = 84;
  for (const f of facets) {
    const n = f.normal ?? computeUnitNormal(f.v1, f.v2, f.v3);
    view.setFloat32(offset, n[0], true);
    view.setFloat32(offset + 4, n[1], true);
    view.setFloat32(offset + 8, n[2], true);

    view.setFloat32(offset + 12, f.v1[0], true);
    view.setFloat32(offset + 16, f.v1[1], true);
    view.setFloat32(offset + 20, f.v1[2], true);

    view.setFloat32(offset + 24, f.v2[0], true);
    view.setFloat32(offset + 28, f.v2[1], true);
    view.setFloat32(offset + 32, f.v2[2], true);

    view.setFloat32(offset + 36, f.v3[0], true);
    view.setFloat32(offset + 40, f.v3[1], true);
    view.setFloat32(offset + 44, f.v3[2], true);

    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }
  return buffer;
}

/** 建立封閉軸對齊長方體（12 三角形；outward=true 外法向正體積，false 內法向負體積） */
function makeBoxFacets(
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
  outward: boolean = true
): FacetSpec[] {
  const p000: Vec3 = [minX, minY, minZ];
  const p100: Vec3 = [maxX, minY, minZ];
  const p110: Vec3 = [maxX, maxY, minZ];
  const p010: Vec3 = [minX, maxY, minZ];
  const p001: Vec3 = [minX, minY, maxZ];
  const p101: Vec3 = [maxX, minY, maxZ];
  const p111: Vec3 = [maxX, maxY, maxZ];
  const p011: Vec3 = [minX, maxY, maxZ];

  const outwardTris: [Vec3, Vec3, Vec3][] = [
    // -Z
    [p000, p010, p110],
    [p000, p110, p100],
    // +Z
    [p001, p101, p111],
    [p001, p111, p011],
    // -Y
    [p000, p100, p101],
    [p000, p101, p001],
    // +Y
    [p010, p011, p111],
    [p010, p111, p110],
    // -X
    [p000, p001, p011],
    [p000, p011, p010],
    // +X
    [p100, p110, p111],
    [p100, p111, p101],
  ];

  return outwardTris.map(([a, b, c]) =>
    outward ? { v1: a, v2: b, v3: c } : { v1: a, v2: c, v3: b }
  );
}

describe('S6A-3: Manufacturing-grade Binary STL Watertight & Multi-Shell Validation', () => {
  it('passes valid closed watertight solid with exact Float32 topology, normal dot > 0.999, and zero self-intersection', () => {
    const buf = buildBinaryStlFromFacets(makeBoxFacets(0, 0, 0, 10, 10, 10, true));
    const res = validateBinaryStlBuffer(buf);

    expect(res.valid).toBe(true);
    expect(res.triangleCount).toBe(12);
    expect(res.shellCount).toBe(1);
    expect(res.shellVolumesMm3).toHaveLength(1);
    expect(res.shellVolumesMm3[0]).toBeCloseTo(1000, 4);
    expect(res.signedVolumeMm3).toBeCloseTo(1000, 4);
    expect(res.openEdgeCount).toBe(0);
    expect(res.nonManifoldEdgeCount).toBe(0);
    expect(res.sameDirectionEdgeCount).toBe(0);
    expect(res.pinchVertexCount).toBe(0);
    expect(res.normalMismatchCount).toBe(0);
    expect(res.minNormalDot).toBeGreaterThan(0.999);
    expect(res.selfIntersectingPairCount).toBe(0);
    expect(res.defects).toEqual([]);
  });

  it('rejects missing triangle (缺一片) with OPEN_EDGE defect and edge coordinates', () => {
    const facets = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    facets.pop(); // 移除最後一片三角形，留下 3 條開放邊
    const res = validateBinaryStlBuffer(buildBinaryStlFromFacets(facets));

    expect(res.valid).toBe(false);
    expect(res.openEdgeCount).toBe(3);
    const openDefect = res.defects.find((d) => d.kind === 'OPEN_EDGE');
    expect(openDefect).toBeDefined();
    expect(openDefect?.shellIndex).toBe(0);
    expect(openDefect?.count).toBe(3);
    expect(openDefect?.edgePositions).toHaveLength(2);
  });

  it('does not mask sub-micron cracks and preserves ultra-thin valid walls without false vertex welding', () => {
    // 1. 極細裂縫（單側頂點偏移 0.001 mm）不可被大公差焊接掩蓋
    const cracked = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    cracked[0] = {
      ...cracked[0],
      v1: [0, 0, 0.001],
    };
    const rCrack = validateBinaryStlBuffer(buildBinaryStlFromFacets(cracked));
    expect(rCrack.valid).toBe(false);
    expect(rCrack.openEdgeCount).toBeGreaterThan(0);

    // 2. 合法超薄壁 (0.002 mm) 不可跨薄壁焊接
    const thinWall = makeBoxFacets(0, 0, 0, 10, 10, 0.002, true);
    const rThin = validateBinaryStlBuffer(buildBinaryStlFromFacets(thinWall));
    expect(rThin.valid).toBe(true);
    expect(rThin.openEdgeCount).toBe(0);
    expect(rThin.nonManifoldEdgeCount).toBe(0);
    expect(rThin.selfIntersectingPairCount).toBe(0);
    expect(rThin.signedVolumeMm3).toBeCloseTo(0.2, 4);
  });

  it('rejects reversed triangle winding (反繞序) via SAME_DIRECTION_EDGE even when facet normal matches reversed winding', () => {
    const facets = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    // 翻轉第 0 片三角形繞序並同步翻轉其儲存法向，專門考驗拓撲共邊方向檢查
    const f0 = facets[0];
    facets[0] = {
      v1: f0.v1,
      v2: f0.v3,
      v3: f0.v2,
    };
    const res = validateBinaryStlBuffer(buildBinaryStlFromFacets(facets));

    expect(res.valid).toBe(false);
    expect(res.openEdgeCount).toBe(0);
    expect(res.nonManifoldEdgeCount).toBe(0);
    expect(res.sameDirectionEdgeCount).toBe(3);
    const d = res.defects.find((item) => item.kind === 'SAME_DIRECTION_EDGE');
    expect(d).toBeDefined();
    expect(d?.shellIndex).toBe(0);
    expect(d?.count).toBe(3);
    expect(d?.edgePositions).toHaveLength(2);
  });

  it('rejects a single Float32-quantized degenerate triangle (Float32 量化退化) among valid faces', () => {
    const facets = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    // 在 Float64 下面積為 0.5e-7 > 0，但在 Float32 下 100 + 1e-7 === 100，量化後兩頂點重合退化
    facets.push({
      v1: [100, 0, 0],
      v2: [100 + 1e-7, 0, 0],
      v3: [100, 1, 0],
      normal: [0, 0, 1],
    });
    const res = validateBinaryStlBuffer(buildBinaryStlFromFacets(facets));

    expect(res.valid).toBe(false);
    expect(res.degenerateTriangleCount).toBe(1);
    const degDefect = res.defects.find((d) => d.kind === 'DEGENERATE_TRIANGLE');
    expect(degDefect).toBeDefined();
    expect(degDefect?.count).toBe(1);
    expect(degDefect?.position).toBeDefined();
  });

  it('rejects non-manifold pinch vertex (僅共一點的雙殼非流形) while all edges have 2 opposite uses', () => {
    // Box A: [0, 10]^3, Box B: [-10, 0]^3 -> 僅共用單一頂點 (0, 0, 0)
    const boxA = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    const boxB = makeBoxFacets(-10, -10, -10, 0, 0, 0, true);
    const res = validateBinaryStlBuffer(buildBinaryStlFromFacets([...boxA, ...boxB]));

    expect(res.valid).toBe(false);
    expect(res.openEdgeCount).toBe(0);
    expect(res.nonManifoldEdgeCount).toBe(0);
    expect(res.sameDirectionEdgeCount).toBe(0);
    expect(res.pinchVertexCount).toBe(1);
    const pinchDefect = res.defects.find((d) => d.kind === 'PINCH_VERTEX');
    expect(pinchDefect).toBeDefined();
    expect(pinchDefect?.count).toBe(1);
    expect(pinchDefect?.position).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('rejects non-manifold edge shared by 4 triangles', () => {
    // Box A: [0, 10]^3, Box B: [10, 20] x [10, 20] x [0, 10] -> 共用垂直邊 x=10, y=10, z in [0,10]
    const boxA = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    const boxB = makeBoxFacets(10, 10, 0, 20, 20, 10, true);
    const res = validateBinaryStlBuffer(buildBinaryStlFromFacets([...boxA, ...boxB]));

    expect(res.valid).toBe(false);
    expect(res.nonManifoldEdgeCount).toBeGreaterThan(0);
    expect(res.defects.some((d) => d.kind === 'NON_MANIFOLD_EDGE')).toBe(true);
  });

  it('accepts valid multi-shell hollow solid (外殼正體積 + 內腔負體積) and rejects uncontained negative shell', () => {
    // 1. 合法中空立方體：外殼 [0,10]^3 (+1000)，內腔 [2,8]^3 朝向空腔 (-216)，淨體積 +784
    const outer = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    const innerCavity = makeBoxFacets(2, 2, 2, 8, 8, 8, false);
    const resValid = validateBinaryStlBuffer(buildBinaryStlFromFacets([...outer, ...innerCavity]));

    expect(resValid.valid).toBe(true);
    expect(resValid.shellCount).toBe(2);
    expect(resValid.shellVolumesMm3[0]).toBeCloseTo(1000, 3);
    expect(resValid.shellVolumesMm3[1]).toBeCloseTo(-216, 3);
    expect(resValid.signedVolumeMm3).toBeCloseTo(784, 3);
    expect(resValid.openEdgeCount).toBe(0);
    expect(resValid.pinchVertexCount).toBe(0);
    expect(resValid.selfIntersectingPairCount).toBe(0);
    expect(resValid.defects).toEqual([]);

    // 2. 錯誤分離雙殼：外殼 [0,10]^3 (+1000) 與外側獨立反轉殼 [20,26]^3 (-216)
    //    雖然淨體積為正 (+784)，但負體積殼未被外殼包圍，必須拒絕
    const outsideInverted = makeBoxFacets(20, 20, 20, 26, 26, 26, false);
    const resInvalid = validateBinaryStlBuffer(
      buildBinaryStlFromFacets([...outer, ...outsideInverted])
    );

    expect(resInvalid.valid).toBe(false);
    expect(resInvalid.shellCount).toBe(2);
    const volDefect = resInvalid.defects.find((d) => d.kind === 'INVALID_SHELL_VOLUME');
    expect(volDefect).toBeDefined();
    expect(volDefect?.shellIndex).toBe(1);
  });

  it('rejects stored facet normal with dot product <= 0.999 against winding normal', () => {
    const facets = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    // 第 0 片為 -Z 底面，幾何法向應為 (0, 0, -1)；刻意偏轉 5 度 (cos(5°) ≈ 0.99619 < 0.999)
    const rad = (5 * Math.PI) / 180;
    facets[0] = {
      ...facets[0],
      normal: [Math.sin(rad), 0, -Math.cos(rad)],
    };
    const res = validateBinaryStlBuffer(buildBinaryStlFromFacets(facets));

    expect(res.valid).toBe(false);
    expect(res.minNormalDot).toBeLessThan(0.999);
    expect(res.normalMismatchCount).toBe(1);
    const normDefect = res.defects.find((d) => d.kind === 'NORMAL_MISMATCH');
    expect(normDefect).toBeDefined();
    expect(normDefect?.shellIndex).toBe(0);
    expect(normDefect?.count).toBe(1);
  });

  it('detects non-adjacent self-intersecting triangles via AABB + exact 3D intersection and reports coordinates', () => {
    // 兩個相互貫穿的封閉長方體：Box A [0,10]^3 與 Box B [5,15] x [2,8] x [2,8]
    const boxA = makeBoxFacets(0, 0, 0, 10, 10, 10, true);
    const boxB = makeBoxFacets(5, 2, 2, 15, 8, 8, true);
    const res = validateBinaryStlBuffer(buildBinaryStlFromFacets([...boxA, ...boxB]));

    expect(res.valid).toBe(false);
    expect(res.selfIntersectingPairCount).toBeGreaterThan(0);
    expect(res.intersectionPoints.length).toBeGreaterThan(0);
    // 貫穿平面位於 x = 10 處
    expect(res.intersectionPoints.some((pt) => Math.abs(pt.x - 10) < 1e-4)).toBe(true);
    const selfIntDefect = res.defects.find((d) => d.kind === 'SELF_INTERSECTING_TRIANGLES');
    expect(selfIntDefect).toBeDefined();
    expect(selfIntDefect?.count).toBe(res.selfIntersectingPairCount);
    expect(selfIntDefect?.position).toBeDefined();
    expect(selfIntDefect?.intersectionPoints?.length).toBeGreaterThan(0);
  });
});

