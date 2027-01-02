/**
 * 純 TypeScript 多格式 3D 網格匯出寫入器（STL / Wavefront OBJ / glTF 2.0 Binary GLB + Base64 工具）
 * File: FreeWebCad/src/io/mesh/meshExportWriters.ts
 *
 * 設計原則：
 * - 零 OCCT / DOM / Node Buffer 依賴：可於 CAD Web Worker、主執行緒組合件、與 Node Vitest 執行環境通用。
 * - 採用 Column-Major Matrix4x4（與 Three.js / assemblyMath 一致），支援多實例世界座標烘焙。
 * - 嚴格驗證有限浮點數與非空三角網格，確保產生結構合規的二進位與文字檔案。
 */

import type { Matrix4x4 } from '../../types/math';
import type { TransferableMeshPayload } from '../../types/worker-rpc';

export interface MeshExportEntry {
  name: string;
  mesh: Pick<TransferableMeshPayload, 'facePositions' | 'faceNormals' | 'faceIndices'>;
  /** Column-Major 4x4 剛體/等比例變換矩陣（選填，預設單位矩陣） */
  transformMatrix?: Matrix4x4;
  /** 選填線性 sRGB/RGB [0..1, 0..1, 0..1] 顏色（主要供 GLB 材質使用） */
  color?: readonly [number, number, number];
}

export interface ObjExportOutput {
  text: string;
  bytes: Uint8Array;
  vertexCount: number;
  triangleCount: number;
  objectCount: number;
}

export interface GlbExportOutput {
  buffer: ArrayBuffer;
  bytes: Uint8Array;
  vertexCount: number;
  triangleCount: number;
  nodeCount: number;
}

const BASE64_CHUNK_SIZE = 0x8000;

export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '';
  if (typeof btoa === 'function') {
    let binary = '';
    for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
      const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + BASE64_CHUNK_SIZE));
      binary += String.fromCharCode(...slice);
    }
    return btoa(binary);
  }
  const maybeBuffer = (globalThis as { Buffer?: { from(data: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (maybeBuffer) {
    return maybeBuffer.from(bytes).toString('base64');
  }
  throw new Error('Base64 encoding is unavailable in this runtime.');
}

export function base64ToUint8Array(base64: string): Uint8Array {
  if (!base64) return new Uint8Array(0);
  if (typeof atob === 'function') {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const maybeBuffer = (
    globalThis as { Buffer?: { from(data: string, enc: string): Uint8Array } }
  ).Buffer;
  if (maybeBuffer) {
    const buf = maybeBuffer.from(base64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  throw new Error('Base64 decoding is unavailable in this runtime.');
}

function sanitizeObjName(name: string, fallbackIndex: number): string {
  const cleaned = name.trim().replace(/\s+/g, '_').replace(/[^\w.-]/g, '_');
  return cleaned.length > 0 ? cleaned : `part_${fallbackIndex}`;
}

function transformPosition(
  x: number,
  y: number,
  z: number,
  m?: Matrix4x4
): [number, number, number] {
  if (!m) return [x, y, z];
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}

function transformNormal(
  nx: number,
  ny: number,
  nz: number,
  m?: Matrix4x4
): [number, number, number] {
  const tx = m ? m[0] * nx + m[4] * ny + m[8] * nz : nx;
  const ty = m ? m[1] * nx + m[5] * ny + m[9] * nz : ny;
  const tz = m ? m[2] * nx + m[6] * ny + m[10] * nz : nz;
  const len = Math.hypot(tx, ty, tz);
  if (!Number.isFinite(len) || len <= 1e-12) {
    return [0, 1, 0];
  }
  return [tx / len, ty / len, tz / len];
}

function formatNum(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const rounded = Object.is(v, -0) || Math.abs(v) < 1e-12 ? 0 : v;
  return Number(rounded.toFixed(6)).toString();
}

function validateNonEmptyEntries(entries: readonly MeshExportEntry[]): number {
  let totalTris = 0;
  for (const entry of entries) {
    const posLen = entry.mesh.facePositions.length;
    const idxLen = entry.mesh.faceIndices.length;
    if (posLen === 0 || idxLen < 3) continue;
    totalTris += Math.floor(idxLen / 3);
  }
  if (totalTris === 0) {
    throw new Error('Cannot export mesh: zero triangles found across all mesh entries.');
  }
  return totalTris;
}

/**
 * 將一或多筆 MeshExportEntry（可含剛體 transformMatrix）序列化為標準二進位 STL（84 + 50*N bytes）
 */
export function writeBinaryStlFromMeshEntries(
  entries: readonly MeshExportEntry[],
  headerText = 'FreeWebCad Binary STL Export'
): ArrayBuffer {
  const totalTriangles = validateNonEmptyEntries(entries);
  const byteLength = 84 + totalTriangles * 50;
  const buffer = new ArrayBuffer(byteLength);
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  const encoder = new TextEncoder();
  const headerBytes = encoder.encode(headerText);
  const copyLen = Math.min(80, headerBytes.length);
  for (let i = 0; i < copyLen; i++) {
    bytes[i] = headerBytes[i];
  }
  for (let i = copyLen; i < 80; i++) {
    bytes[i] = 0x20;
  }
  view.setUint32(80, totalTriangles, true);

  let offset = 84;
  for (const entry of entries) {
    const { facePositions, faceNormals, faceIndices } = entry.mesh;
    const m = entry.transformMatrix;
    const vertCount = Math.floor(facePositions.length / 3);
    const triCount = Math.floor(faceIndices.length / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = faceIndices[t * 3];
      const i1 = faceIndices[t * 3 + 1];
      const i2 = faceIndices[t * 3 + 2];
      if (i0 >= vertCount || i1 >= vertCount || i2 >= vertCount) {
        throw new Error(`Invalid triangle vertex index out of range in "${entry.name}".`);
      }

      const [x1, y1, z1] = transformPosition(
        facePositions[i0 * 3],
        facePositions[i0 * 3 + 1],
        facePositions[i0 * 3 + 2],
        m
      );
      const [x2, y2, z2] = transformPosition(
        facePositions[i1 * 3],
        facePositions[i1 * 3 + 1],
        facePositions[i1 * 3 + 2],
        m
      );
      const [x3, y3, z3] = transformPosition(
        facePositions[i2 * 3],
        facePositions[i2 * 3 + 1],
        facePositions[i2 * 3 + 2],
        m
      );

      if (
        !Number.isFinite(x1 + y1 + z1 + x2 + y2 + z2 + x3 + y3 + z3)
      ) {
        throw new Error(`Non-finite vertex coordinate detected while exporting "${entry.name}".`);
      }

      const ux = x2 - x1;
      const uy = y2 - y1;
      const uz = z2 - z1;
      const vx = x3 - x1;
      const vy = y3 - y1;
      const vz = z3 - z1;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);

      if (len > 1e-12) {
        nx /= len;
        ny /= len;
        nz /= len;
      } else if (faceNormals.length === facePositions.length) {
        const ax =
          (faceNormals[i0 * 3] + faceNormals[i1 * 3] + faceNormals[i2 * 3]) / 3;
        const ay =
          (faceNormals[i0 * 3 + 1] + faceNormals[i1 * 3 + 1] + faceNormals[i2 * 3 + 1]) / 3;
        const az =
          (faceNormals[i0 * 3 + 2] + faceNormals[i1 * 3 + 2] + faceNormals[i2 * 3 + 2]) / 3;
        [nx, ny, nz] = transformNormal(ax, ay, az, m);
      } else {
        nx = 0;
        ny = 1;
        nz = 0;
      }

      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);

      view.setFloat32(offset + 12, x1, true);
      view.setFloat32(offset + 16, y1, true);
      view.setFloat32(offset + 20, z1, true);

      view.setFloat32(offset + 24, x2, true);
      view.setFloat32(offset + 28, y2, true);
      view.setFloat32(offset + 32, z2, true);

      view.setFloat32(offset + 36, x3, true);
      view.setFloat32(offset + 40, y3, true);
      view.setFloat32(offset + 44, z3, true);

      view.setUint16(offset + 48, 0, true);
      offset += 50;
    }
  }

  return buffer;
}

/**
 * 將一或多筆 MeshExportEntry 序列化為標準 Wavefront OBJ（含頂點、法線與物件分組）
 */
export function writeObjFromMeshEntries(entries: readonly MeshExportEntry[]): ObjExportOutput {
  validateNonEmptyEntries(entries);

  const lines: string[] = [
    '# FreeWebCad Wavefront OBJ Export',
    '# Units: mm, Coordinate System: right-handed +Y up',
  ];

  let globalVertexOffset = 1;
  let totalVertices = 0;
  let totalTriangles = 0;
  let objectCount = 0;

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    const { facePositions, faceNormals, faceIndices } = entry.mesh;
    const vertCount = Math.floor(facePositions.length / 3);
    const triCount = Math.floor(faceIndices.length / 3);
    if (vertCount === 0 || triCount === 0) continue;

    objectCount += 1;
    lines.push(`o ${sanitizeObjName(entry.name, idx + 1)}`);
    const m = entry.transformMatrix;
    const hasNormals = faceNormals.length >= vertCount * 3;

    for (let v = 0; v < vertCount; v++) {
      const [px, py, pz] = transformPosition(
        facePositions[v * 3],
        facePositions[v * 3 + 1],
        facePositions[v * 3 + 2],
        m
      );
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
        throw new Error(`Non-finite vertex coordinate detected while writing OBJ "${entry.name}".`);
      }
      lines.push(`v ${formatNum(px)} ${formatNum(py)} ${formatNum(pz)}`);
    }

    for (let v = 0; v < vertCount; v++) {
      const nxRaw = hasNormals ? faceNormals[v * 3] : 0;
      const nyRaw = hasNormals ? faceNormals[v * 3 + 1] : 1;
      const nzRaw = hasNormals ? faceNormals[v * 3 + 2] : 0;
      const [nx, ny, nz] = transformNormal(nxRaw, nyRaw, nzRaw, m);
      lines.push(`vn ${formatNum(nx)} ${formatNum(ny)} ${formatNum(nz)}`);
    }

    for (let t = 0; t < triCount; t++) {
      const i0 = faceIndices[t * 3];
      const i1 = faceIndices[t * 3 + 1];
      const i2 = faceIndices[t * 3 + 2];
      if (i0 >= vertCount || i1 >= vertCount || i2 >= vertCount) {
        throw new Error(`Invalid triangle index out of range in OBJ "${entry.name}".`);
      }
      const a = i0 + globalVertexOffset;
      const b = i1 + globalVertexOffset;
      const c = i2 + globalVertexOffset;
      lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
    }

    globalVertexOffset += vertCount;
    totalVertices += vertCount;
    totalTriangles += triCount;
  }

  const text = `${lines.join('\n')}\n`;
  const bytes = new TextEncoder().encode(text);
  return {
    text,
    bytes,
    vertexCount: totalVertices,
    triangleCount: totalTriangles,
    objectCount,
  };
}

/**
 * 將一或多筆 MeshExportEntry 序列化為標準 glTF 2.0 二進位 (.glb)
 * 符合 GLB 2.0 規格：12-byte header (magic=0x46546C67, version=2) + JSON chunk + BIN chunk，均採 4-byte 對齊。
 */
export function writeGlbFromMeshEntries(entries: readonly MeshExportEntry[]): GlbExportOutput {
  validateNonEmptyEntries(entries);

  interface GlbPrimitiveBuild {
    name: string;
    positions: Float32Array;
    normals: Float32Array;
    indices: Uint32Array;
    min: [number, number, number];
    max: [number, number, number];
    materialIndex?: number;
  }

  const builtPrimitives: GlbPrimitiveBuild[] = [];
  const materials: Array<Record<string, unknown>> = [];
  const materialKeyToIdx = new Map<string, number>();

  let totalVertices = 0;
  let totalTriangles = 0;
  let binTotalBytes = 0;

  const align4 = (n: number): number => (n + 3) & ~3;

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    const { facePositions, faceNormals, faceIndices } = entry.mesh;
    const vertCount = Math.floor(facePositions.length / 3);
    const triCount = Math.floor(faceIndices.length / 3);
    if (vertCount === 0 || triCount === 0) continue;

    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const indices = new Uint32Array(triCount * 3);
    const m = entry.transformMatrix;
    const hasNormals = faceNormals.length >= vertCount * 3;

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let v = 0; v < vertCount; v++) {
      const [px, py, pz] = transformPosition(
        facePositions[v * 3],
        facePositions[v * 3 + 1],
        facePositions[v * 3 + 2],
        m
      );
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
        throw new Error(`Non-finite vertex coordinate detected while writing GLB "${entry.name}".`);
      }
      positions[v * 3] = px;
      positions[v * 3 + 1] = py;
      positions[v * 3 + 2] = pz;

      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (pz < minZ) minZ = pz;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (pz > maxZ) maxZ = pz;

      const nxRaw = hasNormals ? faceNormals[v * 3] : 0;
      const nyRaw = hasNormals ? faceNormals[v * 3 + 1] : 1;
      const nzRaw = hasNormals ? faceNormals[v * 3 + 2] : 0;
      const [nx, ny, nz] = transformNormal(nxRaw, nyRaw, nzRaw, m);
      normals[v * 3] = nx;
      normals[v * 3 + 1] = ny;
      normals[v * 3 + 2] = nz;
    }

    for (let t = 0; t < triCount * 3; t++) {
      const vi = faceIndices[t];
      if (vi >= vertCount) {
        throw new Error(`Invalid triangle index out of range in GLB "${entry.name}".`);
      }
      indices[t] = vi;
    }

    let materialIndex: number | undefined;
    if (entry.color) {
      const r = Math.min(1, Math.max(0, entry.color[0]));
      const g = Math.min(1, Math.max(0, entry.color[1]));
      const b = Math.min(1, Math.max(0, entry.color[2]));
      const key = `${r.toFixed(4)},${g.toFixed(4)},${b.toFixed(4)}`;
      materialIndex = materialKeyToIdx.get(key);
      if (materialIndex === undefined) {
        materialIndex = materials.length;
        materialKeyToIdx.set(key, materialIndex);
        materials.push({
          name: `Material_${materialIndex}`,
          pbrMetallicRoughness: {
            baseColorFactor: [r, g, b, 1],
            metallicFactor: 0.2,
            roughnessFactor: 0.55,
          },
        });
      }
    }

    builtPrimitives.push({
      name: entry.name || `part_${idx + 1}`,
      positions,
      normals,
      indices,
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      ...(materialIndex !== undefined ? { materialIndex } : {}),
    });

    totalVertices += vertCount;
    totalTriangles += triCount;
    binTotalBytes +=
      align4(positions.byteLength) + align4(normals.byteLength) + align4(indices.byteLength);
  }

  const binBuffer = new Uint8Array(align4(binTotalBytes));
  const bufferViews: Array<Record<string, unknown>> = [];
  const accessors: Array<Record<string, unknown>> = [];
  const meshes: Array<Record<string, unknown>> = [];
  const nodes: Array<Record<string, unknown>> = [];

  let binOffset = 0;

  for (let i = 0; i < builtPrimitives.length; i++) {
    const prim = builtPrimitives[i];

    // POSITION (array buffer target 34962)
    const posOffset = binOffset;
    binBuffer.set(
      new Uint8Array(prim.positions.buffer, prim.positions.byteOffset, prim.positions.byteLength),
      posOffset
    );
    binOffset += align4(prim.positions.byteLength);
    const posViewIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: posOffset,
      byteLength: prim.positions.byteLength,
      target: 34962,
    });
    const posAccIdx = accessors.length;
    accessors.push({
      bufferView: posViewIdx,
      componentType: 5126, // FLOAT
      count: prim.positions.length / 3,
      type: 'VEC3',
      min: prim.min,
      max: prim.max,
    });

    // NORMAL (array buffer target 34962)
    const normOffset = binOffset;
    binBuffer.set(
      new Uint8Array(prim.normals.buffer, prim.normals.byteOffset, prim.normals.byteLength),
      normOffset
    );
    binOffset += align4(prim.normals.byteLength);
    const normViewIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: normOffset,
      byteLength: prim.normals.byteLength,
      target: 34962,
    });
    const normAccIdx = accessors.length;
    accessors.push({
      bufferView: normViewIdx,
      componentType: 5126, // FLOAT
      count: prim.normals.length / 3,
      type: 'VEC3',
    });

    // INDICES (element array buffer target 34963)
    const idxOffset = binOffset;
    binBuffer.set(
      new Uint8Array(prim.indices.buffer, prim.indices.byteOffset, prim.indices.byteLength),
      idxOffset
    );
    binOffset += align4(prim.indices.byteLength);
    const idxViewIdx = bufferViews.length;
    bufferViews.push({
      buffer: 0,
      byteOffset: idxOffset,
      byteLength: prim.indices.byteLength,
      target: 34963,
    });
    const idxAccIdx = accessors.length;
    accessors.push({
      bufferView: idxViewIdx,
      componentType: 5125, // UNSIGNED_INT
      count: prim.indices.length,
      type: 'SCALAR',
    });

    const meshIdx = meshes.length;
    meshes.push({
      name: prim.name,
      primitives: [
        {
          attributes: {
            POSITION: posAccIdx,
            NORMAL: normAccIdx,
          },
          indices: idxAccIdx,
          mode: 4, // TRIANGLES
          ...(prim.materialIndex !== undefined ? { material: prim.materialIndex } : {}),
        },
      ],
    });
    nodes.push({
      name: prim.name,
      mesh: meshIdx,
    });
  }

  const gltfJsonObj: Record<string, unknown> = {
    asset: {
      version: '2.0',
      generator: 'FreeWebCad-Headless',
    },
    scene: 0,
    scenes: [
      {
        name: 'Scene',
        nodes: nodes.map((_, i) => i),
      },
    ],
    nodes,
    meshes,
    ...(materials.length > 0 ? { materials } : {}),
    accessors,
    bufferViews,
    buffers: [
      {
        byteLength: binBuffer.byteLength,
      },
    ],
  };

  const jsonRawBytes = new TextEncoder().encode(JSON.stringify(gltfJsonObj));
  const jsonPaddedLen = align4(jsonRawBytes.byteLength);
  const binPaddedLen = align4(binBuffer.byteLength);
  const totalGlbLen = 12 + 8 + jsonPaddedLen + 8 + binPaddedLen;

  const glbBuffer = new ArrayBuffer(totalGlbLen);
  const glbBytes = new Uint8Array(glbBuffer);
  const view = new DataView(glbBuffer);

  // Header
  view.setUint32(0, 0x46546c67, true); // 'glTF'
  view.setUint32(4, 2, true); // version 2
  view.setUint32(8, totalGlbLen, true);

  // JSON Chunk (0x4E4F534A = 'JSON', padded with 0x20 space)
  let offset = 12;
  view.setUint32(offset, jsonPaddedLen, true);
  view.setUint32(offset + 4, 0x4e4f534a, true);
  offset += 8;
  glbBytes.set(jsonRawBytes, offset);
  for (let i = jsonRawBytes.byteLength; i < jsonPaddedLen; i++) {
    glbBytes[offset + i] = 0x20;
  }
  offset += jsonPaddedLen;

  // BIN Chunk (0x004E4942 = 'BIN\0', zero padded)
  view.setUint32(offset, binPaddedLen, true);
  view.setUint32(offset + 4, 0x004e4942, true);
  offset += 8;
  glbBytes.set(binBuffer, offset);

  return {
    buffer: glbBuffer,
    bytes: glbBytes,
    vertexCount: totalVertices,
    triangleCount: totalTriangles,
    nodeCount: nodes.length,
  };
}
