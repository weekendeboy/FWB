/**
 * CAD Worker 端 STL 檔案輸出器
 * File: FreeWebCad/src/workers/cad/io/stlWriter.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 與 task-1.4 規格：
 * 將目前模型頂點與三角網格以標準二進位 STL 格式
 * (包含 80 字元標頭、4 位元組三角形數量與 50 位元組面結構) 序列化輸出。
 */

import { OpenCascadeInstance } from '../../../types/occ';
import { TransferableMeshPayload } from '../../../types/worker-rpc';
import { DocumentTree } from '../../../types/document';
import { shapeRegistry } from '../ShapeRegistry';
import { tesselateShape } from '../operations/tesselate';
import { hasExportableSolid, validateBinaryStlBuffer } from './stlValidation';

export interface ExportStlFromDocOptions {
  /** 文件目前幾何是否因重算失敗而處於陳舊狀態 */
  isGeometryStale?: boolean;
  /** 是否要求至少存在可匯出封閉實體（預設 true） */
  requireSolid?: boolean;
}

/**
 * 從 TransferableMeshPayload 陣列直接序列化為標準二進位 STL 緩衝區
 * （保留既有契約：空 payload 仍回傳 84-byte 標頭以向下相容 stlWriter.test.ts）
 */
export function writeBinaryStlFromPayloads(payloads: TransferableMeshPayload[]): ArrayBuffer {
  // 1. 計算所有三角網格總面數
  let totalTriangles = 0;
  for (const payload of payloads) {
    totalTriangles += Math.floor(payload.faceIndices.length / 3);
  }

  // 二進位 STL 長度: 80 (Header) + 4 (NbTriangles) + totalTriangles * 50 (Facet)
  const bufferLength = 80 + 4 + totalTriangles * 50;
  const buffer = new ArrayBuffer(bufferLength);
  const view = new DataView(buffer);
  const uint8 = new Uint8Array(buffer);

  // 2. 寫入 80 字元標頭
  const headerStr = 'FreeWebCad Binary STL 3D Model Export';
  for (let i = 0; i < 80; i++) {
    uint8[i] = i < headerStr.length ? headerStr.charCodeAt(i) : 0;
  }

  // 3. 寫入三角形數量 (Little-Endian Uint32)
  view.setUint32(80, totalTriangles, true);

  // 4. 寫入每個三角形面資料 (50 位元組: 12 bytes Normal + 36 bytes Vertices + 2 bytes Attr)
  let offset = 84;

  for (const payload of payloads) {
    const { facePositions, faceIndices, faceNormals } = payload;
    const numTriangles = Math.floor(faceIndices.length / 3);

    for (let t = 0; t < numTriangles; t++) {
      const i0 = faceIndices[t * 3];
      const i1 = faceIndices[t * 3 + 1];
      const i2 = faceIndices[t * 3 + 2];

      const v1x = facePositions[i0 * 3];
      const v1y = facePositions[i0 * 3 + 1];
      const v1z = facePositions[i0 * 3 + 2];

      const v2x = facePositions[i1 * 3];
      const v2y = facePositions[i1 * 3 + 1];
      const v2z = facePositions[i1 * 3 + 2];

      const v3x = facePositions[i2 * 3];
      const v3y = facePositions[i2 * 3 + 1];
      const v3z = facePositions[i2 * 3 + 2];

      // 計算三角面真實幾何法向量（叉積優先，僅退化三角形才回退頂點法向）
      let nx = 0;
      let ny = 0;
      let nz = 1;

      const ax = v2x - v1x;
      const ay = v2y - v1y;
      const az = v2z - v1z;
      const bx = v3x - v1x;
      const by = v3y - v1y;
      const bz = v3z - v1z;

      const cx = ay * bz - az * by;
      const cy = az * bx - ax * bz;
      const cz = ax * by - ay * bx;
      const len = Math.hypot(cx, cy, cz);
      if (len > 1e-9) {
        nx = cx / len;
        ny = cy / len;
        nz = cz / len;
      } else if (faceNormals && faceNormals.length >= (i0 + 1) * 3) {
        nx = faceNormals[i0 * 3];
        ny = faceNormals[i0 * 3 + 1];
        nz = faceNormals[i0 * 3 + 2];
      }

      // Normal
      view.setFloat32(offset, nx, true);
      view.setFloat32(offset + 4, ny, true);
      view.setFloat32(offset + 8, nz, true);

      // Vertex 1
      view.setFloat32(offset + 12, v1x, true);
      view.setFloat32(offset + 16, v1y, true);
      view.setFloat32(offset + 20, v1z, true);

      // Vertex 2
      view.setFloat32(offset + 24, v2x, true);
      view.setFloat32(offset + 28, v2y, true);
      view.setFloat32(offset + 32, v2z, true);

      // Vertex 3
      view.setFloat32(offset + 36, v3x, true);
      view.setFloat32(offset + 40, v3y, true);
      view.setFloat32(offset + 44, v3z, true);

      // Attribute byte count (0)
      view.setUint16(offset + 48, 0, true);

      offset += 50;
    }
  }

  return buffer;
}

/**
 * 依據 DocumentTree DAG 與指定細分精度匯出二進位 STL（含 S1-SL3 止損防護）
 */
export function exportStlFromDoc(
  oc: OpenCascadeInstance,
  doc: DocumentTree,
  linearDeflection: number = 0.1,
  options?: ExportStlFromDocOptions
): ArrayBuffer {
  if (options?.isGeometryStale === true) {
    throw new Error('模型特徵樹存在錯誤或幾何已陳舊（stale），禁止匯出 STL');
  }

  const requireSolid = options?.requireSolid !== false;
  const payloads: TransferableMeshPayload[] = [];
  let sawNonSolidShape = false;
  const tessOpts =
    Number.isFinite(linearDeflection) && linearDeflection > 0
      ? { linearDeflection }
      : undefined;

  for (const body of doc.bodies) {
    if (body.tipFeatureId) {
      const shape = shapeRegistry.get(body.tipFeatureId);
      if (shape && (typeof shape.IsNull !== 'function' || !shape.IsNull())) {
        if (requireSolid && !hasExportableSolid(oc, shape)) {
          sawNonSolidShape = true;
          continue;
        }
        const payload = tesselateShape(oc, shape, body.tipFeatureId, tessOpts);
        payloads.push(payload);
        continue;
      }
    }

    for (let i = body.features.length - 1; i >= 0; i--) {
      const feat = body.features[i];
      const shape = shapeRegistry.get(feat.id);
      if (shape && (typeof shape.IsNull !== 'function' || !shape.IsNull())) {
        if (requireSolid && !hasExportableSolid(oc, shape)) {
          sawNonSolidShape = true;
          break;
        }
        const payload = tesselateShape(oc, shape, feat.id, tessOpts);
        payloads.push(payload);
        break;
      }
    }
  }

  if (payloads.length === 0) {
    if (sawNonSolidShape) {
      throw new Error(
        '未找到可製造封閉實體（模型僅包含開曲面、草圖或無 TopAbs_SOLID 形體），拒絕匯出 84-byte 空 STL'
      );
    }
    throw new Error(
      '未找到任何可匯出的有效 3D 實體形體（模型為空或尚未產生實體），拒絕匯出 84-byte 空 STL'
    );
  }

  const buffer = writeBinaryStlFromPayloads(payloads);
  const validation = validateBinaryStlBuffer(buffer, {
    requirePositiveVolume: requireSolid,
  });
  if (!validation.valid) {
    throw new Error(
      `STL 匯出驗證失敗：${validation.reason ?? '二進位內容無效'}`
    );
  }

  return buffer;
}
