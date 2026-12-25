/**
 * FreeWebCad 原生格式 (.wcad) 序列化輸出器
 * File: FreeWebCad/src/io/wcad/WCADWriter.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 規範：
 * 原生高速檔案格式包含 JSON 參數化特徵樹與預細分之網格二進位快取 (TransferableMeshPayload)，
 * 使用 fflate ZIP 封裝，達成零解析延遲的瞬間載入。
 */

import * as fflate from 'fflate';
import { DocumentTree } from '../../types/document';
import { TransferableMeshPayload } from '../../types/worker-rpc';

export interface WCADMetadata {
  version: string;
  tnpSchemaVersion?: number;
  createdAt: string;
  application: string;
  unit: 'MMGS' | 'IPS';
  author?: string;
  [key: string]: unknown;
}

export interface WCADSerializeOptions {
  /** 是否封裝 meshes/*.bin 網格快取（預設 true；設為 false 可供 T02/T04 驗證無快取重算） */
  includeMeshCache?: boolean;
}

export class WCADWriter {
  /**
   * 將 DocumentTree 與網格快取打包為 .wcad 二進位封裝
   */
  public static serialize(
    doc: DocumentTree,
    meshes: TransferableMeshPayload[] = [],
    customMeta?: Partial<WCADMetadata>,
    options?: WCADSerializeOptions
  ): Uint8Array {
    const zipFiles: fflate.AsyncZippable = {};
    const includeMeshCache = options?.includeMeshCache ?? true;

    // 1. 特徵樹主文件 (doc.json) — 完整保留 DocumentTree 內所有 TNP 欄位
    //    (sourceSolidKey, sketchEntityId, pickPoint, edgePickParam,
    //     selectionIntent, adjacentSupportFaces, incidentEdgeHints, status)
    const docJsonStr = JSON.stringify(doc, null, 2);
    zipFiles['doc.json'] = fflate.strToU8(docJsonStr);

    // 2. 描述資訊 (meta.json)
    const metadata: WCADMetadata = {
      version: '1.0.0',
      tnpSchemaVersion: 2,
      createdAt: new Date().toISOString(),
      application: 'FreeWebCad',
      unit: doc.unit,
      ...customMeta,
    };
    if (metadata.tnpSchemaVersion === undefined) {
      metadata.tnpSchemaVersion = 2;
    }
    zipFiles['meta.json'] = fflate.strToU8(JSON.stringify(metadata, null, 2));

    // 3. 網格二進位快取 (meshes/*.bin)
    if (includeMeshCache) {
      for (const mesh of meshes) {
        const binData = WCADWriter.packMeshPayload(mesh);
        zipFiles[`meshes/${mesh.featureId}.bin`] = binData;
      }
    }

    return fflate.zipSync(zipFiles, { level: 6 });
  }

  /**
   * 將單一 TransferableMeshPayload 打包為自描述二進位串流
   */
  private static packMeshPayload(payload: TransferableMeshPayload): Uint8Array {
    // 檔頭規格:
    // 24 bytes: 6 個 Float32 代表 BoundingBox (minX, minY, minZ, maxX, maxY, maxZ)
    // 28 bytes: 7 個 Uint32 代表各 TypedArray 之元素數量 (count)
    // 總檔頭大小: 52 bytes
    const headerSize = 52;

    const fpBytes = payload.facePositions.byteLength;
    const fnBytes = payload.faceNormals.byteLength;
    const fiBytes = payload.faceIndices.byteLength;
    const fmBytes = payload.faceIdMap.byteLength;
    const epBytes = payload.edgePositions.byteLength;
    const emBytes = payload.edgeIdMap.byteLength;
    const vpBytes = payload.vertexPositions.byteLength;

    const totalSize = headerSize + fpBytes + fnBytes + fiBytes + fmBytes + epBytes + emBytes + vpBytes;
    const buffer = new ArrayBuffer(totalSize);
    const view = new DataView(buffer);
    const uint8 = new Uint8Array(buffer);

    // 寫入 BoundingBox
    const bb = payload.boundingBox;
    view.setFloat32(0, bb.min.x, true);
    view.setFloat32(4, bb.min.y, true);
    view.setFloat32(8, bb.min.z, true);
    view.setFloat32(12, bb.max.x, true);
    view.setFloat32(16, bb.max.y, true);
    view.setFloat32(20, bb.max.z, true);

    // 寫入各 TypedArray 之元素個數
    view.setUint32(24, payload.facePositions.length, true);
    view.setUint32(28, payload.faceNormals.length, true);
    view.setUint32(32, payload.faceIndices.length, true);
    view.setUint32(36, payload.faceIdMap.length, true);
    view.setUint32(40, payload.edgePositions.length, true);
    view.setUint32(44, payload.edgeIdMap.length, true);
    view.setUint32(48, payload.vertexPositions.length, true);

    // 依序拷貝 TypedArray 內容
    let offset = headerSize;

    uint8.set(new Uint8Array(payload.facePositions.buffer, payload.facePositions.byteOffset, fpBytes), offset);
    offset += fpBytes;

    uint8.set(new Uint8Array(payload.faceNormals.buffer, payload.faceNormals.byteOffset, fnBytes), offset);
    offset += fnBytes;

    uint8.set(new Uint8Array(payload.faceIndices.buffer, payload.faceIndices.byteOffset, fiBytes), offset);
    offset += fiBytes;

    uint8.set(new Uint8Array(payload.faceIdMap.buffer, payload.faceIdMap.byteOffset, fmBytes), offset);
    offset += fmBytes;

    uint8.set(new Uint8Array(payload.edgePositions.buffer, payload.edgePositions.byteOffset, epBytes), offset);
    offset += epBytes;

    uint8.set(new Uint8Array(payload.edgeIdMap.buffer, payload.edgeIdMap.byteOffset, emBytes), offset);
    offset += emBytes;

    uint8.set(new Uint8Array(payload.vertexPositions.buffer, payload.vertexPositions.byteOffset, vpBytes), offset);

    return uint8;
  }
}
