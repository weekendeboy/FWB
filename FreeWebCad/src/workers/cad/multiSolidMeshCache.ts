/**
 * 多實體子實體網格快取與精準拓撲索引縫合引擎（Wave 3C-3）
 * File: FreeWebCad/src/workers/cad/multiSolidMeshCache.ts
 *
 * 無循環依賴（Leaf module）：不匯入 DAGEngine 或 dagMeshAndHistoryHelpers。
 *
 * 設計保證：
 * 1. 每顆獨立實體仍以正式 `tesselateShape(oc, subSolid, ..., { quality: 'QUALITY', expectedClosedSolid: true })` 細分，
 *    零精度降級、零公差放寬。
 * 2. 以 `buildSubShapeIndex(oc, tipShape, scope)` 建立全域 0-based 索引池，驗證各子實體間
 *    Face / Edge / Vertex 嚴格互斥且完整覆蓋 tipShape；若存在共用拓撲或游離 Shell/Wire，
 *    立即回傳 null 安全退回整顆 `tesselateShape`。
 * 3. 縫合時精準重映射 `faceIdMap`、`edgeIdMap`、`faceRanges`、`edgeRanges`、`solidSubRanges`、
 *    `tessellationMeta` 與 `qualityDiagnostics`，確保 O(log F) 二分反查、高亮切片與拾取 100% 一致。
 */

import type { BoundingBox3D, Vector3D } from '../../types/math';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type {
  MeshQualityDiagnostics,
  MeshSolidSubRange,
  SubShapePrimitiveRange,
  TessellationMetrics,
  TransferableMeshPayload,
} from '../../types/worker-rpc';
import { OCCTScope, isDeletableDeleted } from './OCCTScope';
import { tesselateShape, buildSubShapeIndex } from './operations/tesselate';
import { HASH_UPPER_BOUND, measureSolidProps } from './operations/tessellation/subShapeIndexer';
import type { SolidIdentityRecord } from './solidIdentityRegistry';

export interface SolidMeshCacheEntry {
  bodyId: string;
  solidKey: string;
  solidRef: TopoDS_Shape;
  sourceFeatureId: string;
  volume: number;
  centroidSig: string;
  bboxSig: string;
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  payload: TransferableMeshPayload;
}

function formatCentroidSig(c: Vector3D): string {
  return `${c.x.toFixed(5)},${c.y.toFixed(5)},${c.z.toFixed(5)}`;
}

function formatBboxSig(b: BoundingBox3D): string {
  return `${b.min.x.toFixed(5)},${b.min.y.toFixed(5)},${b.min.z.toFixed(5)}|${b.max.x.toFixed(5)},${b.max.y.toFixed(5)},${b.max.z.toFixed(5)}`;
}

function hasIntactMeshPayloadBuffers(p: TransferableMeshPayload): boolean {
  if (p.facePositions.length > 0 && p.facePositions.buffer.byteLength === 0) return false;
  if (p.faceNormals.length > 0 && p.faceNormals.buffer.byteLength === 0) return false;
  if (p.faceIndices.length > 0 && p.faceIndices.buffer.byteLength === 0) return false;
  if (p.faceIdMap.length > 0 && p.faceIdMap.buffer.byteLength === 0) return false;
  if (p.edgePositions.length > 0 && p.edgePositions.buffer.byteLength === 0) return false;
  if (p.edgeIdMap.length > 0 && p.edgeIdMap.buffer.byteLength === 0) return false;
  if (p.vertexPositions.length > 0 && p.vertexPositions.buffer.byteLength === 0) return false;
  return true;
}

function shapeHash(shape: TopoDS_Shape): number {
  if (typeof shape.HashCode !== 'function') return 0;
  try {
    return shape.HashCode(HASH_UPPER_BOUND);
  } catch {
    return 0;
  }
}

function buildShapeHashBuckets(
  shapes: readonly TopoDS_Shape[]
): Map<number, Array<{ idx: number; shape: TopoDS_Shape }>> {
  const buckets = new Map<number, Array<{ idx: number; shape: TopoDS_Shape }>>();
  for (let idx = 0; idx < shapes.length; idx++) {
    const s = shapes[idx];
    const h = shapeHash(s);
    const list = buckets.get(h);
    if (list) {
      list.push({ idx, shape: s });
    } else {
      buckets.set(h, [{ idx, shape: s }]);
    }
  }
  return buckets;
}

function lookupGlobalShapeIndex(
  buckets: Map<number, Array<{ idx: number; shape: TopoDS_Shape }>>,
  target: TopoDS_Shape
): number {
  const list = buckets.get(shapeHash(target));
  if (!list) return -1;
  for (const item of list) {
    if (item.shape.IsSame ? item.shape.IsSame(target) : item.shape === target) {
      return item.idx;
    }
  }
  return -1;
}

function pushRemappedFaceIndices(
  target: Set<number>,
  localIndices: readonly number[] | undefined,
  localToGlobalFace: Int32Array
): void {
  if (!localIndices) return;
  for (let i = 0; i < localIndices.length; i++) {
    const lf = localIndices[i];
    if (lf >= 0 && lf < localToGlobalFace.length) {
      target.add(localToGlobalFace[lf]);
    }
  }
}

/**
 * 單實體健康網格完成後播種至 solidMeshCache（僅建立 subShapeIndex，零額外細分），
 * 使後續透過 `mergeSolids: false` 新增第二顆獨立實體時可立即命中快取。
 */
export function seedSingleSolidMeshCache(params: {
  oc: OpenCascadeInstance;
  bodyId: string;
  record: SolidIdentityRecord;
  mesh: TransferableMeshPayload;
  solidMeshCache: Map<string, Map<string, SolidMeshCacheEntry>>;
  clonePayload: (src: TransferableMeshPayload) => TransferableMeshPayload;
}): void {
  const { oc, bodyId, record, mesh, solidMeshCache, clonePayload } = params;
  if (
    !record.solid ||
    isDeletableDeleted(record.solid) ||
    record.solid.IsNull() ||
    mesh.qualityDiagnostics?.isIncomplete === true ||
    mesh.facePositions.length === 0 ||
    mesh.faceIndices.length === 0 ||
    !hasIntactMeshPayloadBuffers(mesh)
  ) {
    solidMeshCache.delete(bodyId);
    return;
  }

  const scope = new OCCTScope();
  try {
    const recSub = buildSubShapeIndex(oc, record.solid, scope);
    if (
      recSub.faceCount === 0 ||
      recSub.faceCount !== (mesh.qualityDiagnostics?.totalFaceCount ?? -1)
    ) {
      solidMeshCache.delete(bodyId);
      return;
    }

    let bodyCache = solidMeshCache.get(bodyId);
    if (!bodyCache) {
      bodyCache = new Map<string, SolidMeshCacheEntry>();
      solidMeshCache.set(bodyId, bodyCache);
    } else {
      for (const existingKey of Array.from(bodyCache.keys())) {
        if (existingKey !== record.solidKey) {
          bodyCache.delete(existingKey);
        }
      }
    }

    bodyCache.set(record.solidKey, {
      bodyId,
      solidKey: record.solidKey,
      solidRef: record.solid,
      sourceFeatureId: record.sourceFeatureId,
      volume: record.volume,
      centroidSig: formatCentroidSig(record.centroid),
      bboxSig: formatBboxSig(record.boundingBox),
      faceCount: recSub.faceCount,
      edgeCount: recSub.edgeCount,
      vertexCount: recSub.vertexCount,
      payload: clonePayload(mesh),
    });
  } catch {
    solidMeshCache.delete(bodyId);
  } finally {
    scope.dispose();
  }
}

interface MatchedSolidPlan {
  solidShape: TopoDS_Shape;
  record: SolidIdentityRecord;
  faceCount: number;
  edgeCount: number;
  vertexCount: number;
  localToGlobalFace: Int32Array;
  localToGlobalEdge: Int32Array;
}

/**
 * 嘗試以逐子實體快取組裝多實體 Tip 網格。
 * 若拓撲非嚴格互斥、含游離非實體幾何、或無法唯一對齊 SolidIdentityRecord，
 * 一律回傳 null 讓呼叫端安全退回整顆 `tesselateShape`。
 */
export function tryTesselateMultiSolidWithCache(params: {
  oc: OpenCascadeInstance;
  bodyId: string;
  lastSolidId: string;
  tipShape: TopoDS_Shape;
  bodySolids: SolidIdentityRecord[];
  solidMeshCache: Map<string, Map<string, SolidMeshCacheEntry>>;
  recomputedFeatureIds?: ReadonlySet<string>;
  clonePayload: (src: TransferableMeshPayload) => TransferableMeshPayload;
  onSolidMeshCacheHit?: () => void;
}): TransferableMeshPayload | null {
  const {
    oc,
    bodyId,
    lastSolidId,
    tipShape,
    bodySolids,
    solidMeshCache,
    recomputedFeatureIds,
    clonePayload,
    onSolidMeshCacheHit,
  } = params;

  if (bodySolids.length < 2 || !tipShape || isDeletableDeleted(tipShape) || tipShape.IsNull()) {
    return null;
  }

  const scope = new OCCTScope();
  try {
    // 1. 抽出 tipShape 內所有唯一 TopoDS_Solid
    const rawSolids: TopoDS_Shape[] = [];
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        tipShape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (exp.More()) {
      const cur = scope.track(exp.Current());
      const dup = rawSolids.some((s) => (s.IsSame ? s.IsSame(cur) : s === cur));
      if (!dup) rawSolids.push(cur);
      exp.Next();
    }

    if (rawSolids.length < 2 || rawSolids.length !== bodySolids.length) {
      return null;
    }

    // 2. 對齊每個 rawSolid 至唯一的 SolidIdentityRecord（優先 O(1) IsSame）
    const matchedRecords = new Array<SolidIdentityRecord | null>(rawSolids.length).fill(null);
    const usedRecordIndices = new Set<number>();

    for (let sIdx = 0; sIdx < rawSolids.length; sIdx++) {
      const solidShape = rawSolids[sIdx];
      for (let rIdx = 0; rIdx < bodySolids.length; rIdx++) {
        if (usedRecordIndices.has(rIdx)) continue;
        const rec = bodySolids[rIdx];
        if (!rec.solid || isDeletableDeleted(rec.solid) || rec.solid.IsNull()) continue;
        const same = rec.solid.IsSame ? rec.solid.IsSame(solidShape) : rec.solid === solidShape;
        if (same) {
          matchedRecords[sIdx] = rec;
          usedRecordIndices.add(rIdx);
          break;
        }
      }
    }

    for (let sIdx = 0; sIdx < rawSolids.length; sIdx++) {
      if (matchedRecords[sIdx] !== null) continue;
      const solidShape = rawSolids[sIdx];
      const props = measureSolidProps(oc, solidShape, scope);
      let bestIdx = -1;
      let bestScore = Infinity;
      for (let rIdx = 0; rIdx < bodySolids.length; rIdx++) {
        if (usedRecordIndices.has(rIdx)) continue;
        const rec = bodySolids[rIdx];
        if (!rec.solid || isDeletableDeleted(rec.solid) || rec.solid.IsNull()) continue;
        const dist = Math.hypot(
          props.centroid.x - rec.centroid.x,
          props.centroid.y - rec.centroid.y,
          props.centroid.z - rec.centroid.z
        );
        const volDiff = Math.abs(props.volume - rec.volume);
        const score = dist + volDiff * 0.01;
        if (score < bestScore) {
          bestScore = score;
          bestIdx = rIdx;
        }
      }
      if (bestIdx < 0) return null;
      matchedRecords[sIdx] = bodySolids[bestIdx];
      usedRecordIndices.add(bestIdx);
    }

    // 3. 建立 tipShape 全域 0-based 拓撲索引，並驗證所有子實體嚴格互斥且完整覆蓋
    const tipSubIndex = buildSubShapeIndex(oc, tipShape, scope);
    if (tipSubIndex.faceCount === 0) return null;

    const tipFaceBuckets = buildShapeHashBuckets(tipSubIndex.faces);
    const tipEdgeBuckets = buildShapeHashBuckets(tipSubIndex.edges);
    const usedGlobalFaces = new Uint8Array(tipSubIndex.faceCount);
    const usedGlobalEdges = new Uint8Array(tipSubIndex.edgeCount);

    let totalMappedFaces = 0;
    let totalMappedEdges = 0;
    let totalSolidVertices = 0;
    const plans: MatchedSolidPlan[] = [];

    for (let sIdx = 0; sIdx < rawSolids.length; sIdx++) {
      const solidShape = rawSolids[sIdx];
      const record = matchedRecords[sIdx];
      if (!record) return null;

      const subIdx = buildSubShapeIndex(oc, solidShape, scope);
      if (subIdx.faceCount === 0) return null;

      const localToGlobalFace = new Int32Array(subIdx.faceCount);
      for (let lf = 0; lf < subIdx.faceCount; lf++) {
        const gF = lookupGlobalShapeIndex(tipFaceBuckets, subIdx.faces[lf]);
        if (gF < 0 || usedGlobalFaces[gF] === 1) {
          return null;
        }
        usedGlobalFaces[gF] = 1;
        localToGlobalFace[lf] = gF;
      }

      const localToGlobalEdge = new Int32Array(subIdx.edgeCount);
      for (let le = 0; le < subIdx.edgeCount; le++) {
        const gE = lookupGlobalShapeIndex(tipEdgeBuckets, subIdx.edges[le]);
        if (gE < 0 || usedGlobalEdges[gE] === 1) {
          return null;
        }
        usedGlobalEdges[gE] = 1;
        localToGlobalEdge[le] = gE;
      }

      totalMappedFaces += subIdx.faceCount;
      totalMappedEdges += subIdx.edgeCount;
      totalSolidVertices += subIdx.vertexCount;

      plans.push({
        solidShape,
        record,
        faceCount: subIdx.faceCount,
        edgeCount: subIdx.edgeCount,
        vertexCount: subIdx.vertexCount,
        localToGlobalFace,
        localToGlobalEdge,
      });
    }

    if (
      totalMappedFaces !== tipSubIndex.faceCount ||
      totalMappedEdges !== tipSubIndex.edgeCount ||
      totalSolidVertices !== tipSubIndex.vertexCount
    ) {
      return null;
    }

    // 4. 逐實體命中快取或正式 QUALITY 細分
    let bodyCache = solidMeshCache.get(bodyId);
    if (!bodyCache) {
      bodyCache = new Map<string, SolidMeshCacheEntry>();
      solidMeshCache.set(bodyId, bodyCache);
    }

    const activeKeys = new Set<string>(bodySolids.map((r) => r.solidKey));
    for (const existingKey of Array.from(bodyCache.keys())) {
      if (!activeKeys.has(existingKey)) {
        bodyCache.delete(existingKey);
      }
    }

    const solidPayloads: TransferableMeshPayload[] = [];
    for (let sIdx = 0; sIdx < plans.length; sIdx++) {
      const plan = plans[sIdx];
      const rec = plan.record;
      const centroidSig = formatCentroidSig(rec.centroid);
      const bboxSig = formatBboxSig(rec.boundingBox);
      const cached = bodyCache.get(rec.solidKey);

      const sameSolidPtr =
        cached !== undefined &&
        cached.solidRef === rec.solid &&
        !isDeletableDeleted(cached.solidRef);
      const validReplayMatch =
        cached !== undefined &&
        cached.sourceFeatureId === rec.sourceFeatureId &&
        recomputedFeatureIds !== undefined &&
        !recomputedFeatureIds.has(rec.sourceFeatureId);

      const isHit =
        cached !== undefined &&
        cached.solidKey === rec.solidKey &&
        (sameSolidPtr || validReplayMatch) &&
        Math.abs(cached.volume - rec.volume) <= 1e-6 * Math.max(1, Math.abs(rec.volume)) &&
        cached.centroidSig === centroidSig &&
        cached.bboxSig === bboxSig &&
        cached.faceCount === plan.faceCount &&
        cached.edgeCount === plan.edgeCount &&
        cached.vertexCount === plan.vertexCount &&
        !cached.payload.qualityDiagnostics?.isIncomplete &&
        hasIntactMeshPayloadBuffers(cached.payload);

      if (isHit && cached) {
        if (!sameSolidPtr) {
          cached.solidRef = rec.solid;
        }
        onSolidMeshCacheHit?.();
        solidPayloads.push(cached.payload);
      } else {
        const mesh = tesselateShape(oc, plan.solidShape, `${lastSolidId}::${rec.solidKey}`, {
          quality: 'QUALITY',
          expectedClosedSolid: true,
        });
        if (mesh.facePositions.length === 0 || mesh.faceIndices.length === 0) {
          return null;
        }
        if (mesh.qualityDiagnostics?.isIncomplete === true) {
          bodyCache.delete(rec.solidKey);
        } else {
          bodyCache.set(rec.solidKey, {
            bodyId,
            solidKey: rec.solidKey,
            solidRef: rec.solid,
            sourceFeatureId: rec.sourceFeatureId,
            volume: rec.volume,
            centroidSig,
            bboxSig,
            faceCount: plan.faceCount,
            edgeCount: plan.edgeCount,
            vertexCount: plan.vertexCount,
            payload: clonePayload(mesh),
          });
        }
        solidPayloads.push(mesh);
      }
    }

    // 5. 單次預配置精準縫合所有子實體網格與全域索引
    let totalFacePosLen = 0;
    let totalFaceIdxLen = 0;
    let totalFaceIdLen = 0;
    let totalEdgePosLen = 0;
    let totalEdgeIdLen = 0;
    let totalVertPosLen = 0;

    for (const p of solidPayloads) {
      totalFacePosLen += p.facePositions.length;
      totalFaceIdxLen += p.faceIndices.length;
      totalFaceIdLen += p.faceIdMap.length;
      totalEdgePosLen += p.edgePositions.length;
      totalEdgeIdLen += p.edgeIdMap.length;
      totalVertPosLen += p.vertexPositions.length;
    }

    const facePositions = new Float32Array(totalFacePosLen);
    const faceNormals = new Float32Array(totalFacePosLen);
    const faceIndices = new Uint32Array(totalFaceIdxLen);
    const faceIdMap = new Uint32Array(totalFaceIdLen);
    const edgePositions = new Float32Array(totalEdgePosLen);
    const edgeIdMap = new Uint32Array(totalEdgeIdLen);
    const vertexPositions = new Float32Array(totalVertPosLen);

    const faceRanges: SubShapePrimitiveRange[] = [];
    const edgeRanges: SubShapePrimitiveRange[] = [];
    const solidSubRanges: MeshSolidSubRange[] = [];

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    let maxLinDef = 0;
    let maxAngDef = 0;
    let analyticalNormalFaces = 0;
    let fallbackNormalFaces = 0;
    let identityTransformFaces = 0;

    const missingFaceSet = new Set<number>();
    const nonFiniteFaceSet = new Set<number>();
    const degenerateFaceSet = new Set<number>();
    const openEdgeFaceSet = new Set<number>();
    const flippedFaceSet = new Set<number>();
    const refinedFaceSet = new Set<number>();

    let nonFiniteCount = 0;
    let degenerateTriangleCount = 0;
    let openEdgeCount = 0;
    let flippedTriangleCount = 0;
    let localRefinementAttempted = false;
    let sharedEdgeConsistencyVerified = true;
    let isIncomplete = false;

    let facePosOffset = 0;
    let faceIdxOffset = 0;
    let faceIdOffset = 0;
    let edgePosOffset = 0;
    let edgeIdOffset = 0;
    let vertPosOffset = 0;
    let vertexOffset = 0;

    for (let sIdx = 0; sIdx < plans.length; sIdx++) {
      const plan = plans[sIdx];
      const p = solidPayloads[sIdx];
      const l2gFace = plan.localToGlobalFace;
      const l2gEdge = plan.localToGlobalEdge;

      facePositions.set(p.facePositions, facePosOffset);
      faceNormals.set(p.faceNormals, facePosOffset);

      for (let i = 0; i < p.faceIndices.length; i++) {
        faceIndices[faceIdxOffset + i] = p.faceIndices[i] + vertexOffset;
      }

      const triStart = faceIdOffset;
      const solidTriCount = p.faceIdMap.length;
      for (let t = 0; t < solidTriCount; t++) {
        const lf = p.faceIdMap[t];
        if (lf >= l2gFace.length) return null;
        faceIdMap[faceIdOffset + t] = l2gFace[lf];
      }

      if (p.faceRanges) {
        for (let r = 0; r < p.faceRanges.length; r++) {
          const rng = p.faceRanges[r];
          if (rng.id >= l2gFace.length) return null;
          faceRanges.push({
            id: l2gFace[rng.id],
            first: triStart + rng.first,
            count: rng.count,
          });
        }
      }

      edgePositions.set(p.edgePositions, edgePosOffset);
      const edgeSegStart = edgeIdOffset;
      for (let e = 0; e < p.edgeIdMap.length; e++) {
        const le = p.edgeIdMap[e];
        if (le >= l2gEdge.length) return null;
        edgeIdMap[edgeIdOffset + e] = l2gEdge[le];
      }

      if (p.edgeRanges) {
        for (let r = 0; r < p.edgeRanges.length; r++) {
          const rng = p.edgeRanges[r];
          if (rng.id >= l2gEdge.length) return null;
          edgeRanges.push({
            id: l2gEdge[rng.id],
            first: edgeSegStart + rng.first,
            count: rng.count,
          });
        }
      }

      vertexPositions.set(p.vertexPositions, vertPosOffset);

      const sortedGlobalFaces = Array.from(l2gFace).sort((a, b) => a - b);
      solidSubRanges.push({
        solidKey: plan.record.solidKey,
        solidIndex: sIdx,
        faceIndices: sortedGlobalFaces,
        triangleStart: triStart,
        triangleCount: solidTriCount,
      });

      const bb = p.boundingBox;
      if (bb.min.x < minX) minX = bb.min.x;
      if (bb.min.y < minY) minY = bb.min.y;
      if (bb.min.z < minZ) minZ = bb.min.z;
      if (bb.max.x > maxX) maxX = bb.max.x;
      if (bb.max.y > maxY) maxY = bb.max.y;
      if (bb.max.z > maxZ) maxZ = bb.max.z;

      if (p.tessellationMeta) {
        if (p.tessellationMeta.linearDeflection > maxLinDef) {
          maxLinDef = p.tessellationMeta.linearDeflection;
        }
        if (p.tessellationMeta.angularDeflection > maxAngDef) {
          maxAngDef = p.tessellationMeta.angularDeflection;
        }
        analyticalNormalFaces += p.tessellationMeta.analyticalNormalFaces;
        fallbackNormalFaces += p.tessellationMeta.fallbackNormalFaces;
        identityTransformFaces += p.tessellationMeta.identityTransformFaces;
      }

      const diag = p.qualityDiagnostics;
      if (diag) {
        nonFiniteCount += diag.nonFiniteCount;
        degenerateTriangleCount += diag.degenerateTriangleCount;
        openEdgeCount += diag.openEdgeCount;
        flippedTriangleCount += diag.flippedTriangleCount;
        localRefinementAttempted = localRefinementAttempted || diag.localRefinementAttempted;
        sharedEdgeConsistencyVerified =
          sharedEdgeConsistencyVerified && diag.sharedEdgeConsistencyVerified;
        isIncomplete = isIncomplete || diag.isIncomplete;
        pushRemappedFaceIndices(missingFaceSet, diag.missingFaceIndices, l2gFace);
        pushRemappedFaceIndices(nonFiniteFaceSet, diag.nonFiniteFaceIndices, l2gFace);
        pushRemappedFaceIndices(degenerateFaceSet, diag.degenerateFaceIndices, l2gFace);
        pushRemappedFaceIndices(openEdgeFaceSet, diag.openEdgeFaceIndices, l2gFace);
        pushRemappedFaceIndices(flippedFaceSet, diag.flippedFaceIndices, l2gFace);
        pushRemappedFaceIndices(refinedFaceSet, diag.refinedFaceIndices, l2gFace);
      }

      facePosOffset += p.facePositions.length;
      faceIdxOffset += p.faceIndices.length;
      faceIdOffset += solidTriCount;
      edgePosOffset += p.edgePositions.length;
      edgeIdOffset += p.edgeIdMap.length;
      vertPosOffset += p.vertexPositions.length;
      vertexOffset += Math.floor(p.facePositions.length / 3);
    }

    if (!Number.isFinite(minX)) {
      minX = minY = minZ = maxX = maxY = maxZ = 0;
    }

    const boundingBox: BoundingBox3D = {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ },
    };
    const diagonalLength = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ);

    const tessellationMeta: TessellationMetrics = {
      quality: 'QUALITY',
      linearDeflection: maxLinDef,
      angularDeflection: maxAngDef,
      diagonalLength,
      analyticalNormalFaces,
      fallbackNormalFaces,
      identityTransformFaces,
    };

    const sortNums = (s: Set<number>): number[] => Array.from(s).sort((a, b) => a - b);
    const qualityDiagnostics: MeshQualityDiagnostics = {
      totalFaceCount: tipSubIndex.faceCount,
      missingFaceIndices: sortNums(missingFaceSet),
      nonFiniteCount,
      nonFiniteFaceIndices: sortNums(nonFiniteFaceSet),
      degenerateTriangleCount,
      degenerateFaceIndices: sortNums(degenerateFaceSet),
      openEdgeCount,
      openEdgeFaceIndices: sortNums(openEdgeFaceSet),
      flippedTriangleCount,
      flippedFaceIndices: sortNums(flippedFaceSet),
      localRefinementAttempted,
      refinedFaceIndices: sortNums(refinedFaceSet),
      sharedEdgeConsistencyVerified,
      isIncomplete,
    };

    return {
      featureId: lastSolidId,
      bodyKind: 'SOLID',
      boundingBox,
      solidSubRanges,
      faceRanges,
      edgeRanges,
      tessellationMeta,
      qualityDiagnostics,
      facePositions,
      faceNormals,
      faceIndices,
      faceIdMap,
      edgePositions,
      edgeIdMap,
      vertexPositions,
    };
  } finally {
    scope.dispose();
  }
}
