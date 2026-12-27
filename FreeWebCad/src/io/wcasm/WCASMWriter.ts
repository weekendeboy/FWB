/**
 * FreeWebCAD 原生組合檔 (.wcasm) 自包含內容尋址 ZIP 序列化輸出器
 * File: FreeWebCad/src/io/wcasm/WCASMWriter.ts
 *
 * 壓縮包結構：
 * - manifest.json: 格式版本、單位、Y-up、根組裝 ID、原型雜湊索引與參考圖
 * - assembly.json: 根組合件結構 (IEEE-754 雙精度姿態與 Mates)
 * - subassemblies/<subId>.json: 子組裝 DAG 定義
 * - parts/<sha256>.wcad: 依 SHA-256 內容雜湊去重之原始零件檔
 * - cache/<sha256>.mesh.bin: 預三角化顯示網格 (Lightweight 秒開)
 * - cache/<sha256>.entities.json: 解析幾何基準清單 (含 TNP 指紋)
 * - cache/<sha256>.brep.bin: 可選 OCCT BinTools B-Rep 快取
 */

import * as fflate from 'fflate';
import type {
  AssemblyDocument,
  AssemblyPartPrototype,
} from '../../types/assembly';
import type { SubShapePrimitiveRange, TransferableMeshPayload } from '../../types/worker-rpc';
import { WCADWriter } from '../wcad/WCADWriter';
import { detectAssemblyReferenceCycle } from './assemblyDagGuard';
import { sha256Hex } from './sha256';

export interface WCASMManifest {
  version: '1.0.0';
  application: 'FreeWebCad';
  unit: 'MMGS' | 'IPS';
  upAxis: 'Y';
  rootAssemblyId: string;
  createdAt: string;
  /** partId -> contentHash (sha256) */
  partHashes: Record<string, string>;
  /** DAG 參考圖，供讀取端進行三色 DFS 循環檢測 */
  referenceGraph: Record<string, string[]>;
}

export interface WCASMSerializeOptions {
  includeMeshCache?: boolean;
  includeBrepCache?: boolean;
  referenceGraph?: Record<string, string[]>;
}

function packRanges(ranges: SubShapePrimitiveRange[] | undefined): Uint8Array {
  if (!ranges || ranges.length === 0) {
    return new Uint8Array(0);
  }
  const u32 = new Uint32Array(ranges.length * 3);
  for (let i = 0; i < ranges.length; i++) {
    u32[i * 3] = ranges[i].id;
    u32[i * 3 + 1] = ranges[i].first;
    u32[i * 3 + 2] = ranges[i].count;
  }
  return new Uint8Array(u32.buffer);
}

/**
 * 將 TransferableMeshPayload 打包為含 faceRanges/edgeRanges 的自描述二進位串流
 */
export function packAssemblyMeshPayload(payload: TransferableMeshPayload): Uint8Array {
  // Header: 24 bytes BBox (6x Float32) + 36 bytes counts (9x Uint32) = 60 bytes
  const headerSize = 60;
  const faceRangesBytes = packRanges(payload.faceRanges);
  const edgeRangesBytes = packRanges(payload.edgeRanges);

  const fpBytes = payload.facePositions.byteLength;
  const fnBytes = payload.faceNormals.byteLength;
  const fiBytes = payload.faceIndices.byteLength;
  const fmBytes = payload.faceIdMap.byteLength;
  const epBytes = payload.edgePositions.byteLength;
  const emBytes = payload.edgeIdMap.byteLength;
  const vpBytes = payload.vertexPositions.byteLength;

  const totalSize =
    headerSize +
    fpBytes +
    fnBytes +
    fiBytes +
    fmBytes +
    epBytes +
    emBytes +
    vpBytes +
    faceRangesBytes.byteLength +
    edgeRangesBytes.byteLength;

  const buffer = new ArrayBuffer(totalSize);
  const view = new DataView(buffer);
  const u8 = new Uint8Array(buffer);

  const bb = payload.boundingBox;
  view.setFloat32(0, bb.min.x, true);
  view.setFloat32(4, bb.min.y, true);
  view.setFloat32(8, bb.min.z, true);
  view.setFloat32(12, bb.max.x, true);
  view.setFloat32(16, bb.max.y, true);
  view.setFloat32(20, bb.max.z, true);

  view.setUint32(24, payload.facePositions.length, true);
  view.setUint32(28, payload.faceNormals.length, true);
  view.setUint32(32, payload.faceIndices.length, true);
  view.setUint32(36, payload.faceIdMap.length, true);
  view.setUint32(40, payload.edgePositions.length, true);
  view.setUint32(44, payload.edgeIdMap.length, true);
  view.setUint32(48, payload.vertexPositions.length, true);
  view.setUint32(52, payload.faceRanges?.length ?? 0, true);
  view.setUint32(56, payload.edgeRanges?.length ?? 0, true);

  let offset = headerSize;
  const writeSlice = (src: Uint8Array) => {
    u8.set(src, offset);
    offset += src.byteLength;
  };

  writeSlice(new Uint8Array(payload.facePositions.buffer, payload.facePositions.byteOffset, fpBytes));
  writeSlice(new Uint8Array(payload.faceNormals.buffer, payload.faceNormals.byteOffset, fnBytes));
  writeSlice(new Uint8Array(payload.faceIndices.buffer, payload.faceIndices.byteOffset, fiBytes));
  writeSlice(new Uint8Array(payload.faceIdMap.buffer, payload.faceIdMap.byteOffset, fmBytes));
  writeSlice(new Uint8Array(payload.edgePositions.buffer, payload.edgePositions.byteOffset, epBytes));
  writeSlice(new Uint8Array(payload.edgeIdMap.buffer, payload.edgeIdMap.byteOffset, emBytes));
  writeSlice(new Uint8Array(payload.vertexPositions.buffer, payload.vertexPositions.byteOffset, vpBytes));
  writeSlice(faceRangesBytes);
  writeSlice(edgeRangesBytes);

  return u8;
}

export class WCASMWriter {
  public static serialize(
    doc: AssemblyDocument,
    prototypes: Record<string, AssemblyPartPrototype>,
    options: WCASMSerializeOptions = {}
  ): Uint8Array {
    const includeMeshCache = options.includeMeshCache ?? true;
    const includeBrepCache = options.includeBrepCache ?? true;

    const referenceGraph: Record<string, string[]> = options.referenceGraph
      ? { ...options.referenceGraph }
      : {};

    if (!options.referenceGraph) {
      const rootRefs = new Set<string>();
      for (const inst of doc.instances) {
        rootRefs.add(inst.partDocumentId);
      }
      for (const sub of doc.subAssemblies) {
        rootRefs.add(sub.subAssemblyId);
        referenceGraph[sub.subAssemblyId] = [
          ...sub.childSubAssemblyIds,
          ...sub.childInstanceIds
            .map((id) => doc.instances.find((i) => i.instanceId === id)?.partDocumentId)
            .filter((v): v is string => Boolean(v)),
        ];
      }
      referenceGraph[doc.id] = Array.from(rootRefs);
    }

    const cycleCheck = detectAssemblyReferenceCycle(referenceGraph);
    if (cycleCheck.hasCycle) {
      throw new Error(
        `Cannot serialize cyclic assembly: ${cycleCheck.cyclePath.join(' -> ')}`
      );
    }

    const zipFiles: fflate.AsyncZippable = {};
    const partHashes: Record<string, string> = {};
    const writtenHashes = new Set<string>();

    // 寫入去重原型
    for (const proto of Object.values(prototypes)) {
      const hash =
        proto.contentHash && proto.contentHash.length > 0
          ? proto.contentHash
          : sha256Hex(
              proto.wcadBytes ??
                JSON.stringify({
                  partId: proto.partId,
                  name: proto.name,
                  primitiveSpec: proto.primitiveSpec,
                  document: proto.document,
                })
            );

      partHashes[proto.partId] = hash;

      if (writtenHashes.has(hash)) {
        continue;
      }
      writtenHashes.add(hash);

      // 1. parts/<sha256>.wcad
      let wcadBytes = proto.wcadBytes;
      if (!wcadBytes && proto.document) {
        wcadBytes = WCADWriter.serialize(proto.document, [], undefined, {
          includeMeshCache: false,
        });
      }
      if (!wcadBytes) {
        // 為標準原型產生輕量可序列化 .wcad 描述檔
        wcadBytes = fflate.strToU8(
          JSON.stringify({
            kind: 'freewebcad-part-prototype',
            partId: proto.partId,
            name: proto.name,
            sourceFormat: proto.sourceFormat ?? 'PRIMITIVE',
            sourceFileName: proto.sourceFileName,
            primitiveSpec: proto.primitiveSpec,
            boundingBox: proto.boundingBox,
          })
        );
      }
      zipFiles[`parts/${hash}.wcad`] = wcadBytes;

      // 2. cache/<sha256>.entities.json
      zipFiles[`cache/${hash}.entities.json`] = fflate.strToU8(
        JSON.stringify({
          partId: proto.partId,
          contentHash: hash,
          name: proto.name,
          sourceFormat: proto.sourceFormat,
          sourceFileName: proto.sourceFileName,
          primitiveSpec: proto.primitiveSpec,
          boundingBox: proto.boundingBox,
          entityCatalog: proto.entityCatalog,
        })
      );

      // 3. cache/<sha256>.mesh.bin
      if (includeMeshCache && proto.meshPayload) {
        zipFiles[`cache/${hash}.mesh.bin`] = packAssemblyMeshPayload(proto.meshPayload);
      }

      // 4. cache/<sha256>.brep.bin
      if (includeBrepCache && proto.brepBinBytes && proto.brepBinBytes.byteLength > 0) {
        zipFiles[`cache/${hash}.brep.bin`] = proto.brepBinBytes;
      }
    }

    // 寫入子組裝 JSON
    for (const sub of doc.subAssemblies) {
      zipFiles[`subassemblies/${sub.subAssemblyId}.json`] = fflate.strToU8(
        JSON.stringify(sub)
      );
    }

    // 寫入主組裝 JSON (保持雙精度浮點數)
    zipFiles['assembly.json'] = fflate.strToU8(JSON.stringify(doc));

    // 寫入 manifest.json
    const manifest: WCASMManifest = {
      version: '1.0.0',
      application: 'FreeWebCad',
      unit: doc.unit,
      upAxis: 'Y',
      rootAssemblyId: doc.id,
      createdAt: new Date().toISOString(),
      partHashes,
      referenceGraph,
    };
    zipFiles['manifest.json'] = fflate.strToU8(JSON.stringify(manifest, null, 2));

    return fflate.zipSync(zipFiles, { level: 6 });
  }
}
