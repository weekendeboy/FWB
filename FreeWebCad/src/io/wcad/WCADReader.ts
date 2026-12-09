/**
 * FreeWebCad 原生格式 (.wcad) 反序列化讀取器
 * File: FreeWebCad/src/io/wcad/WCADReader.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 規範：
 * 解析 .wcad ZIP 封裝，快速還原 DocumentTree 與 TransferableMeshPayload 網格快取。
 */

import * as fflate from 'fflate';
import { DocumentTree } from '../../types/document';
import { TransferableMeshPayload } from '../../types/worker-rpc';
import { WCADMetadata } from './WCADWriter';

export interface WCADPackage {
  document: DocumentTree;
  meshes: TransferableMeshPayload[];
  metadata: WCADMetadata;
}

export class WCADReader {
  /**
   * 解壓並讀取 .wcad 檔案緩衝區
   */
  public static deserialize(data: ArrayBuffer | Uint8Array): WCADPackage {
    const uint8 = data instanceof Uint8Array ? data : new Uint8Array(data);

    let unzipped: Record<string, Uint8Array>;
    try {
      unzipped = fflate.unzipSync(uint8);
    } catch (err) {
      throw new Error(`無法解壓 .wcad 檔案: ${err instanceof Error ? err.message : String(err)}`);
    }

    // 1. 讀取 doc.json
    if (!unzipped['doc.json']) {
      throw new Error('.wcad 封裝缺少 doc.json 特徵描述檔');
    }
    const docJsonStr = fflate.strFromU8(unzipped['doc.json']);
    const document: DocumentTree = JSON.parse(docJsonStr);

    // 2. 讀取 meta.json (可選)
    let metadata: WCADMetadata = {
      version: '1.0.0',
      createdAt: new Date().toISOString(),
      application: 'FreeWebCad',
      unit: document.unit || 'MMGS',
    };
    if (unzipped['meta.json']) {
      try {
        metadata = JSON.parse(fflate.strFromU8(unzipped['meta.json']));
      } catch {
        // 使用預設 metadata
      }
    }

    // 3. 讀取 meshes/ 底下之網格二進位
    const meshes: TransferableMeshPayload[] = [];
    for (const [filePath, fileBytes] of Object.entries(unzipped)) {
      if (filePath.startsWith('meshes/') && filePath.endsWith('.bin')) {
        const featureId = filePath.substring('meshes/'.length, filePath.length - '.bin'.length);
        const payload = WCADReader.unpackMeshPayload(featureId, fileBytes);
        meshes.push(payload);
      }
    }

    return {
      document,
      meshes,
      metadata,
    };
  }

  /**
   * 將單一二進位串流解構為 TransferableMeshPayload
   */
  private static unpackMeshPayload(featureId: string, bytes: Uint8Array): TransferableMeshPayload {
    const headerSize = 52;
    if (bytes.byteLength < headerSize) {
      throw new Error(`網格快取檔案長度過短 (feature: ${featureId})`);
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // 讀取 BoundingBox
    const minX = view.getFloat32(0, true);
    const minY = view.getFloat32(4, true);
    const minZ = view.getFloat32(8, true);
    const maxX = view.getFloat32(12, true);
    const maxY = view.getFloat32(16, true);
    const maxZ = view.getFloat32(20, true);

    // 讀取各陣列元素個數
    const fpLen = view.getUint32(24, true);
    const fnLen = view.getUint32(28, true);
    const fiLen = view.getUint32(32, true);
    const fmLen = view.getUint32(36, true);
    const epLen = view.getUint32(40, true);
    const emLen = view.getUint32(44, true);
    const vpLen = view.getUint32(48, true);

    let offset = bytes.byteOffset + headerSize;

    // 複製或切片生成獨立的 TypedArray
    const facePositions = new Float32Array(bytes.buffer.slice(offset, offset + fpLen * 4));
    offset += fpLen * 4;

    const faceNormals = new Float32Array(bytes.buffer.slice(offset, offset + fnLen * 4));
    offset += fnLen * 4;

    const faceIndices = new Uint32Array(bytes.buffer.slice(offset, offset + fiLen * 4));
    offset += fiLen * 4;

    const faceIdMap = new Uint32Array(bytes.buffer.slice(offset, offset + fmLen * 4));
    offset += fmLen * 4;

    const edgePositions = new Float32Array(bytes.buffer.slice(offset, offset + epLen * 4));
    offset += epLen * 4;

    const edgeIdMap = new Uint32Array(bytes.buffer.slice(offset, offset + emLen * 4));
    offset += emLen * 4;

    const vertexPositions = new Float32Array(bytes.buffer.slice(offset, offset + vpLen * 4));

    return {
      featureId,
      boundingBox: {
        min: { x: minX, y: minY, z: minZ },
        max: { x: maxX, y: maxY, z: maxZ },
      },
      facePositions,
      faceNormals,
      faceIndices,
      faceIdMap,
      edgePositions,
      edgeIdMap,
      vertexPositions,
    };
  }
}
