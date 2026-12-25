/**
 * FreeWebCad 原生格式 (.wcad) 反序列化讀取器
 * File: FreeWebCad/src/io/wcad/WCADReader.ts
 *
 * 依據 docs/ARCHITECTURE_MAPPING.md 規範：
 * 解析 .wcad ZIP 封裝，快速還原 DocumentTree 與 TransferableMeshPayload 網格快取。
 */

import * as fflate from 'fflate';
import type { DocumentTree, PartBody } from '../../types/document';
import type { TopoSubShapeRef } from '../../types/tnp';
import type { TransferableMeshPayload } from '../../types/worker-rpc';
import type { WCADMetadata } from './WCADWriter';

export interface WCADLegacyUpgradeSummary {
  isLegacyIndexOnly: boolean;
  sourceVersion: string;
  refsNeedingBackfill: number;
  refsWithoutVerifiableSource: number;
}

export interface WCADPackage {
  document: DocumentTree;
  meshes: TransferableMeshPayload[];
  metadata: WCADMetadata;
  legacyUpgradeSummary?: WCADLegacyUpgradeSummary;
}

const TOPO_SUB_SHAPE_TYPES: ReadonlySet<string> = new Set([
  'SOLID',
  'SHELL',
  'FACE',
  'WIRE',
  'EDGE',
  'VERTEX',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteVector3D(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.x === 'number' &&
    Number.isFinite(value.x) &&
    typeof value.y === 'number' &&
    Number.isFinite(value.y) &&
    typeof value.z === 'number' &&
    Number.isFinite(value.z)
  );
}

function isTopoSubShapeRef(value: unknown): value is TopoSubShapeRef {
  if (!isRecord(value)) return false;
  return (
    typeof value.sourceFeatureId === 'string' &&
    typeof value.subType === 'string' &&
    TOPO_SUB_SHAPE_TYPES.has(value.subType) &&
    typeof value.localIndex === 'number' &&
    Number.isFinite(value.localIndex)
  );
}

function hasValidFingerprint(ref: TopoSubShapeRef): boolean {
  const fp: unknown = ref.fingerprint;
  if (!isRecord(fp)) return false;
  if (!isFiniteVector3D(fp.centroid)) return false;

  const areaOrLength = fp.areaOrLength;
  const hasPositiveMeasure =
    typeof areaOrLength === 'number' && Number.isFinite(areaOrLength) && areaOrLength > 0;

  if (ref.subType === 'FACE') {
    const hasSurfaceType =
      typeof fp.surfaceType === 'string' && fp.surfaceType.trim().length > 0;
    return hasPositiveMeasure && hasSurfaceType;
  }

  if (ref.subType === 'EDGE') {
    const hasCurveType =
      typeof fp.curveType === 'string' && fp.curveType.trim().length > 0;
    return hasPositiveMeasure && hasCurveType;
  }

  if (ref.subType === 'VERTEX') {
    return true;
  }

  return hasPositiveMeasure;
}

function isVerifiableUpstreamSource(
  bodies: PartBody[],
  currentBodyIndex: number,
  currentFeatureIndex: number,
  sourceFeatureId: string
): boolean {
  const trimmed = sourceFeatureId.trim();
  if (!trimmed) return false;

  const currentBody = bodies[currentBodyIndex];
  const currentFeatures = Array.isArray(currentBody.features) ? currentBody.features : [];
  const sameBodyIdx = currentFeatures.findIndex((f) => f.id === trimmed);
  if (sameBodyIdx !== -1) {
    return sameBodyIdx < currentFeatureIndex && !currentFeatures[sameBodyIdx].isSuppressed;
  }

  for (let bIdx = 0; bIdx < currentBodyIndex; bIdx++) {
    const otherFeatures = Array.isArray(bodies[bIdx].features) ? bodies[bIdx].features : [];
    const otherFeat = otherFeatures.find((f) => f.id === trimmed);
    if (otherFeat) {
      return !otherFeat.isSuppressed;
    }
  }

  return false;
}

function collectTopoSubShapeRefs(
  value: unknown,
  out: TopoSubShapeRef[],
  visited: WeakSet<object>
): void {
  if (typeof value !== 'object' || value === null) return;
  if (visited.has(value)) return;
  visited.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      collectTopoSubShapeRefs(item, out, visited);
    }
    return;
  }

  if (isTopoSubShapeRef(value)) {
    out.push(value);
    return;
  }

  if (isRecord(value)) {
    for (const child of Object.values(value)) {
      collectTopoSubShapeRefs(child, out, visited);
    }
  }
}

function inspectLegacyUpgrade(
  document: DocumentTree,
  metadata: WCADMetadata
): WCADLegacyUpgradeSummary | undefined {
  const hasV2Schema =
    typeof metadata.tnpSchemaVersion === 'number' && metadata.tnpSchemaVersion >= 2;
  if (hasV2Schema) {
    return undefined;
  }

  const sourceVersion =
    typeof metadata.version === 'string' && metadata.version.trim().length > 0
      ? metadata.version
      : '1.0.0';

  let refsNeedingBackfill = 0;
  let refsWithoutVerifiableSource = 0;

  const bodies = Array.isArray(document.bodies) ? document.bodies : [];
  for (let bIdx = 0; bIdx < bodies.length; bIdx++) {
    const features = Array.isArray(bodies[bIdx].features) ? bodies[bIdx].features : [];
    for (let fIdx = 0; fIdx < features.length; fIdx++) {
      const feature = features[fIdx];
      const refs: TopoSubShapeRef[] = [];
      collectTopoSubShapeRefs(feature, refs, new WeakSet<object>());

      for (const ref of refs) {
        if (hasValidFingerprint(ref)) continue;

        refsNeedingBackfill++;
        const sourceVerifiable = isVerifiableUpstreamSource(
          bodies,
          bIdx,
          fIdx,
          ref.sourceFeatureId
        );
        if (!sourceVerifiable) {
          if (ref.status !== 'DELETED') {
            ref.status = 'MISSING';
          }
          refsWithoutVerifiableSource++;
        }
      }
    }
  }

  return {
    isLegacyIndexOnly: refsNeedingBackfill > 0,
    sourceVersion,
    refsNeedingBackfill,
    refsWithoutVerifiableSource,
  };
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

    // 2. 讀取 meta.json (可選；舊版未含 tnpSchemaVersion 時不自行補入 2)
    let metadata: WCADMetadata = {
      version: '1.0.0',
      createdAt: new Date().toISOString(),
      application: 'FreeWebCad',
      unit: document.unit || 'MMGS',
    };
    if (unzipped['meta.json']) {
      try {
        const parsedMeta: unknown = JSON.parse(fflate.strFromU8(unzipped['meta.json']));
        if (isRecord(parsedMeta)) {
          metadata = {
            ...metadata,
            ...parsedMeta,
          };
        }
      } catch {
        // 使用預設 metadata
      }
    }

    // 3. 偵測舊版 index-only 拓撲參照並檢查上游來源是否可驗證
    const legacyUpgradeSummary = inspectLegacyUpgrade(document, metadata);

    // 4. 讀取 meshes/ 底下之網格二進位（移除 meshes/*.bin 後仍回傳 meshes: []）
    const meshes: TransferableMeshPayload[] = [];
    for (const [filePath, fileBytes] of Object.entries(unzipped)) {
      if (filePath.startsWith('meshes/') && filePath.endsWith('.bin')) {
        const featureId = filePath.substring('meshes/'.length, filePath.length - '.bin'.length);
        const payload = WCADReader.unpackMeshPayload(featureId, fileBytes);
        meshes.push(payload);
      }
    }

    return legacyUpgradeSummary !== undefined
      ? {
          document,
          meshes,
          metadata,
          legacyUpgradeSummary,
        }
      : {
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

    const totalPayloadBytes =
      headerSize + (fpLen + fnLen + fiLen + fmLen + epLen + emLen + vpLen) * 4;
    if (bytes.byteLength < totalPayloadBytes) {
      throw new Error(`網格快取檔案資料不完整 (feature: ${featureId})`);
    }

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
