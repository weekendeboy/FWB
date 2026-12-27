/**
 * FreeWebCAD 原生組合檔 (.wcasm) 反序列化讀取器
 * File: FreeWebCad/src/io/wcasm/WCASMReader.ts
 */

import * as fflate from 'fflate';
import type {
  AssemblyDatumEntity,
  AssemblyDocument,
  AssemblyPartPrototype,
  AssemblyPartSourceFormat,
  AssemblyPrimitiveSpec,
  AssemblySubAssemblyNode,
} from '../../types/assembly';
import type { BoundingBox3D } from '../../types/math';
import type { SubShapePrimitiveRange, TransferableMeshPayload } from '../../types/worker-rpc';
import { detectAssemblyReferenceCycle } from './assemblyDagGuard';
import type { WCASMManifest } from './WCASMWriter';

export interface WCASMPackage {
  manifest: WCASMManifest;
  document: AssemblyDocument;
  prototypes: Record<string, AssemblyPartPrototype>;
  deduplicatedPartCount: number;
}

interface EntityCacheFile {
  partId: string;
  contentHash: string;
  name: string;
  sourceFormat?: AssemblyPartSourceFormat;
  sourceFileName?: string;
  primitiveSpec?: AssemblyPrimitiveSpec;
  boundingBox: BoundingBox3D;
  entityCatalog: AssemblyDatumEntity[];
}

function readRanges(view: Uint8Array, offset: number, count: number): SubShapePrimitiveRange[] {
  if (count <= 0) return [];
  const aligned = new Uint32Array(count * 3);
  const dst = new Uint8Array(aligned.buffer);
  dst.set(view.subarray(offset, offset + count * 12));
  const out: SubShapePrimitiveRange[] = new Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = {
      id: aligned[i * 3],
      first: aligned[i * 3 + 1],
      count: aligned[i * 3 + 2],
    };
  }
  return out;
}

export function unpackAssemblyMeshPayload(
  featureId: string,
  bytes: Uint8Array
): TransferableMeshPayload {
  const headerSize = 60;
  if (bytes.byteLength < headerSize) {
    throw new Error(`WCASMReader: corrupted mesh cache for ${featureId}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const boundingBox: BoundingBox3D = {
    min: {
      x: view.getFloat32(0, true),
      y: view.getFloat32(4, true),
      z: view.getFloat32(8, true),
    },
    max: {
      x: view.getFloat32(12, true),
      y: view.getFloat32(16, true),
      z: view.getFloat32(20, true),
    },
  };

  const fpCount = view.getUint32(24, true);
  const fnCount = view.getUint32(28, true);
  const fiCount = view.getUint32(32, true);
  const fmCount = view.getUint32(36, true);
  const epCount = view.getUint32(40, true);
  const emCount = view.getUint32(44, true);
  const vpCount = view.getUint32(48, true);
  const frCount = view.getUint32(52, true);
  const erCount = view.getUint32(56, true);

  let offset = headerSize;
  const copyFloat32 = (count: number): Float32Array => {
    const out = new Float32Array(count);
    if (count > 0) {
      new Uint8Array(out.buffer).set(bytes.subarray(offset, offset + count * 4));
      offset += count * 4;
    }
    return out;
  };
  const copyUint32 = (count: number): Uint32Array => {
    const out = new Uint32Array(count);
    if (count > 0) {
      new Uint8Array(out.buffer).set(bytes.subarray(offset, offset + count * 4));
      offset += count * 4;
    }
    return out;
  };

  const facePositions = copyFloat32(fpCount);
  const faceNormals = copyFloat32(fnCount);
  const faceIndices = copyUint32(fiCount);
  const faceIdMap = copyUint32(fmCount);
  const edgePositions = copyFloat32(epCount);
  const edgeIdMap = copyUint32(emCount);
  const vertexPositions = copyFloat32(vpCount);
  const faceRanges = readRanges(bytes, offset, frCount);
  offset += frCount * 12;
  const edgeRanges = readRanges(bytes, offset, erCount);

  return {
    featureId,
    boundingBox,
    facePositions,
    faceNormals,
    faceIndices,
    faceIdMap,
    edgePositions,
    edgeIdMap,
    vertexPositions,
    faceRanges: faceRanges.length > 0 ? faceRanges : undefined,
    edgeRanges: edgeRanges.length > 0 ? edgeRanges : undefined,
  };
}

export class WCASMReader {
  public static deserialize(input: ArrayBuffer | Uint8Array): WCASMPackage {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const files = fflate.unzipSync(bytes);

    const manifestRaw = files['manifest.json'];
    const assemblyRaw = files['assembly.json'];
    if (!manifestRaw || !assemblyRaw) {
      throw new Error('WCASMReader: missing manifest.json or assembly.json');
    }

    const manifest = JSON.parse(fflate.strFromU8(manifestRaw)) as WCASMManifest;
    if (manifest.referenceGraph) {
      const cycle = detectAssemblyReferenceCycle(manifest.referenceGraph);
      if (cycle.hasCycle) {
        throw new Error(
          `WCASMReader: cyclic assembly reference detected (${cycle.cyclePath.join(' -> ')})`
        );
      }
    }

    const document = JSON.parse(fflate.strFromU8(assemblyRaw)) as AssemblyDocument;

    // 還原外部 subassemblies/*.json (若 assembly.json 尚未包含)
    const existingSubIds = new Set(document.subAssemblies.map((s) => s.subAssemblyId));
    for (const [path, data] of Object.entries(files)) {
      if (path.startsWith('subassemblies/') && path.endsWith('.json')) {
        const sub = JSON.parse(fflate.strFromU8(data)) as AssemblySubAssemblyNode;
        if (!existingSubIds.has(sub.subAssemblyId)) {
          document.subAssemblies.push(sub);
          existingSubIds.add(sub.subAssemblyId);
        }
      }
    }

    // 依內容雜湊還原去重原型
    const prototypes: Record<string, AssemblyPartPrototype> = {};
    let deduplicatedPartCount = 0;

    for (const [path, data] of Object.entries(files)) {
      if (!path.startsWith('parts/') || !path.endsWith('.wcad')) {
        continue;
      }
      deduplicatedPartCount++;
      const hash = path.slice('parts/'.length, -'.wcad'.length);

      const entitiesRaw = files[`cache/${hash}.entities.json`];
      const meshRaw = files[`cache/${hash}.mesh.bin`];
      const brepRaw = files[`cache/${hash}.brep.bin`];

      let meta: EntityCacheFile | null = null;
      if (entitiesRaw) {
        meta = JSON.parse(fflate.strFromU8(entitiesRaw)) as EntityCacheFile;
      } else {
        // 嘗試從輕量原型 JSON 解析
        try {
          const parsed = JSON.parse(fflate.strFromU8(data)) as Partial<EntityCacheFile>;
          if (parsed && parsed.partId) {
            meta = {
              partId: parsed.partId,
              contentHash: hash,
              name: parsed.name ?? parsed.partId,
              sourceFormat: parsed.sourceFormat,
              sourceFileName: parsed.sourceFileName,
              primitiveSpec: parsed.primitiveSpec,
              boundingBox: parsed.boundingBox ?? {
                min: { x: 0, y: 0, z: 0 },
                max: { x: 0, y: 0, z: 0 },
              },
              entityCatalog: parsed.entityCatalog ?? [],
            };
          }
        } catch {
          // Binary .wcad without entities.json fallback
        }
      }

      const partId = meta?.partId ?? hash;
      const proto: AssemblyPartPrototype = {
        partId,
        contentHash: hash,
        name: meta?.name ?? partId,
        sourceFormat: meta?.sourceFormat,
        sourceFileName: meta?.sourceFileName,
        primitiveSpec: meta?.primitiveSpec,
        boundingBox: meta?.boundingBox ?? {
          min: { x: 0, y: 0, z: 0 },
          max: { x: 0, y: 0, z: 0 },
        },
        entityCatalog: meta?.entityCatalog ?? [],
        wcadBytes: new Uint8Array(data),
        meshPayload: meshRaw ? unpackAssemblyMeshPayload(partId, meshRaw) : undefined,
        brepBinBytes: brepRaw ? new Uint8Array(brepRaw) : undefined,
      };
      prototypes[hash] = proto;
    }

    return {
      manifest,
      document,
      prototypes,
      deduplicatedPartCount,
    };
  }
}
