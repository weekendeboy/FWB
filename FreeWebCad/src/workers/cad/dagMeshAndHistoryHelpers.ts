/**
 * DAG 網格快取、血統重放與非活躍歷史三角網格清理輔助
 * File: FreeWebCad/src/workers/cad/dagMeshAndHistoryHelpers.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  PadFeature,
  PocketFeature,
  SketchFeature,
  DatumPlaneFeature,
  RevolveFeature,
  GrooveFeature,
  LinearPatternFeature,
  CircularPatternFeature,
  SweepFeature,
  LoftFeature,
  SurfaceExtendFeature,
  SurfaceTrimFeature,
  SurfaceSewFeature,
  SurfaceThickenFeature,
  SplitBodyFeature,
  isSolidFeature,
  isReferenceCurveFeature,
  isSurfaceFeature,
} from '../../types/features';
import {
  SketchPlaneDefinition,
  rotateVecByQuaternion,
  normalizeVec,
} from '../../utils/sketchPlaneMath';
import {
  DAGFeatureStatus,
  MeshQualityDiagnostics,
  TransferableMeshPayload,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
} from '../../types/worker-rpc';
import { ShapeRegistry } from './ShapeRegistry';
import { OCCTScope, isDeletableDeleted } from './OCCTScope';
import {
  tesselateShape,
  cleanShapeTriangulation,
} from './operations/tesselate';
import { SolidIdentityRegistry, registerStandaloneSolids, syncRegistryFromCompoundFallback } from './solidScopeEngine';
import type { FeatureToolItem } from './operations/makeTransform';
import { isKernelProfilerEnabled, profileProcedure, recordCacheEvent } from './profiler';
import {
  type SolidMeshCacheEntry,
  seedSingleSolidMeshCache,
  tryTesselateMultiSolidWithCache,
} from './multiSolidMeshCache';

export type { SolidMeshCacheEntry };

export interface TipMeshCacheEntry {
  tipFeatureId: string;
  tipFingerprint: string;
  tipShapeRef: TopoDS_Shape;
  solidKeysSig: string;
  payload: TransferableMeshPayload;
}

export type AuxMeshCacheKind = 'SURFACE' | 'CURVE' | 'SKETCH';

export interface AuxMeshCacheEntry {
  featureId: string;
  bodyId: string;
  kind: AuxMeshCacheKind;
  fingerprint: string;
  shapeRef: TopoDS_Shape;
  payload: TransferableMeshPayload;
}

function hasIntactMeshPayloadBuffers(p: TransferableMeshPayload): boolean {
  if (p.facePositions.length > 0 && p.facePositions.buffer.byteLength === 0) return false;
  if (p.faceNormals.length > 0 && p.faceNormals.buffer.byteLength === 0) return false;
  if (p.faceIndices.length > 0 && p.faceIndices.buffer.byteLength === 0) return false;
  if (p.edgePositions.length > 0 && p.edgePositions.buffer.byteLength === 0) return false;
  if (p.vertexPositions.length > 0 && p.vertexPositions.buffer.byteLength === 0) return false;
  return true;
}

function tesselateAuxFeatureWithCache(params: {
  oc: OpenCascadeInstance;
  bodyId: string;
  featureId: string;
  kind: AuxMeshCacheKind;
  shape: TopoDS_Shape;
  featureStatus: DAGFeatureStatus | undefined;
  featureFingerprints: Map<string, string>;
  auxMeshCache?: Map<string, AuxMeshCacheEntry>;
  payloads: TransferableMeshPayload[];
  onAuxMeshCacheHit?: (kind: AuxMeshCacheKind) => void;
}): void {
  const {
    oc,
    bodyId,
    featureId,
    kind,
    shape,
    featureStatus,
    featureFingerprints,
    auxMeshCache,
    payloads,
    onAuxMeshCacheHit,
  } = params;
  const isFailed = featureStatus === 'FAILED';
  const featFp = featureFingerprints.get(featureId) ?? '';
  const cached = auxMeshCache?.get(featureId);

  const isCacheHit =
    !isFailed &&
    cached !== undefined &&
    cached.featureId === featureId &&
    cached.bodyId === bodyId &&
    cached.kind === kind &&
    featFp.length > 0 &&
    cached.fingerprint === featFp &&
    cached.shapeRef === shape &&
    !isDeletableDeleted(cached.shapeRef) &&
    !cached.payload.qualityDiagnostics?.isIncomplete &&
    hasIntactMeshPayloadBuffers(cached.payload);

  if (isCacheHit && cached) {
    onAuxMeshCacheHit?.(kind);
    payloads.push(cloneMeshPayload(cached.payload));
    return;
  }

  try {
    const mesh = tesselateShape(oc, shape, featureId, {
      expectedClosedSolid: false,
    });
    if (kind === 'SURFACE') {
      mesh.bodyKind = 'SURFACE';
      if (mesh.qualityDiagnostics?.isIncomplete) {
        console.warn(`DAGEngine: incomplete surface mesh for ${featureId}:`, {
          missingFaceIndices: mesh.qualityDiagnostics.missingFaceIndices,
          nonFiniteCount: mesh.qualityDiagnostics.nonFiniteCount,
          degenerateTriangleCount: mesh.qualityDiagnostics.degenerateTriangleCount,
          flippedTriangleCount: mesh.qualityDiagnostics.flippedTriangleCount,
        });
      }
    } else if (kind === 'CURVE') {
      mesh.bodyKind = 'CURVE';
    }

    const isIncompleteMesh = mesh.qualityDiagnostics?.isIncomplete === true;
    if (auxMeshCache) {
      if (isFailed || isIncompleteMesh || featFp.length === 0) {
        auxMeshCache.delete(featureId);
      } else {
        auxMeshCache.set(featureId, {
          featureId,
          bodyId,
          kind,
          fingerprint: featFp,
          shapeRef: shape,
          payload: cloneMeshPayload(mesh),
        });
      }
    }
    payloads.push(mesh);
  } catch (meshErr) {
    auxMeshCache?.delete(featureId);
    if (kind === 'SURFACE') {
      console.warn(`DAGEngine: failed to tesselate surface ${featureId}:`, meshErr);
    } else if (kind === 'CURVE') {
      console.warn(`DAGEngine: failed to tesselate curve ${featureId}:`, meshErr);
    } else {
      console.warn(`DAGEngine: failed to tesselate visible sketch ${featureId}:`, meshErr);
    }
  }
}

function cloneMeshQualityDiagnostics(
  diag: MeshQualityDiagnostics | undefined
): MeshQualityDiagnostics | undefined {
  if (!diag) return undefined;
  return {
    ...diag,
    missingFaceIndices: [...diag.missingFaceIndices],
    nonFiniteFaceIndices: [...diag.nonFiniteFaceIndices],
    degenerateFaceIndices: [...diag.degenerateFaceIndices],
    openEdgeFaceIndices: [...diag.openEdgeFaceIndices],
    flippedFaceIndices: [...diag.flippedFaceIndices],
    refinedFaceIndices: [...diag.refinedFaceIndices],
  };
}

export function cloneMeshPayload(src: TransferableMeshPayload): TransferableMeshPayload {
  return {
    ...src,
    boundingBox: {
      min: { ...src.boundingBox.min },
      max: { ...src.boundingBox.max },
    },
    solidSubRanges: src.solidSubRanges?.map((r) => ({ ...r, faceIndices: [...r.faceIndices] })),
    faceRanges: src.faceRanges?.map((r) => ({ ...r })),
    edgeRanges: src.edgeRanges?.map((r) => ({ ...r })),
    tessellationMeta: src.tessellationMeta ? { ...src.tessellationMeta } : undefined,
    qualityDiagnostics: cloneMeshQualityDiagnostics(src.qualityDiagnostics),
    facePositions: new Float32Array(src.facePositions),
    faceNormals: new Float32Array(src.faceNormals),
    faceIndices: new Uint32Array(src.faceIndices),
    faceIdMap: new Uint32Array(src.faceIdMap),
    edgePositions: new Float32Array(src.edgePositions),
    edgeIdMap: new Uint32Array(src.edgeIdMap),
    vertexPositions: new Float32Array(src.vertexPositions),
  };
}

/**
 * 將 DatumPlaneFeature 依據其 placement.position 與 placement.rotation 四元數還原為 SketchPlaneDefinition
 */
export function datumPlaneFeatureToSketchPlane(
  dp: DatumPlaneFeature
): SketchPlaneDefinition {
  const rot = dp.placement.rotation;
  const normal = normalizeVec(rotateVecByQuaternion({ x: 0, y: 0, z: 1 }, rot));
  const xDir = normalizeVec(rotateVecByQuaternion({ x: 1, y: 0, z: 0 }, rot));
  const yDir = normalizeVec(rotateVecByQuaternion({ x: 0, y: 1, z: 0 }, rot));
  return {
    id: dp.id,
    name: dp.name,
    origin: { ...dp.placement.position },
    normal,
    xDir,
    yDir,
  };
}

export function replayCachedSolidBloodline(
  oc: OpenCascadeInstance,
  bodyId: string,
  feat: FeatureNode,
  cachedShape: TopoDS_Shape,
  hadPriorSolid: boolean,
  solidRegistry: SolidIdentityRegistry,
  getFeatureTool: (id: string) => FeatureToolItem | undefined
): void {
  if (!cachedShape || isDeletableDeleted(cachedShape) || cachedShape.IsNull()) {
    return;
  }
  const runReplay = (): void => {
  const replayScope = new OCCTScope();
  try {
    const isStandaloneMergeFalse =
      (feat.type === 'PAD' && (feat as PadFeature).mergeSolids === false) ||
      (feat.type === 'REVOLVE' && (feat as RevolveFeature).mergeSolids === false) ||
      (feat.type === 'SWEEP' &&
        (feat as SweepFeature).operation !== 'SUBTRACT' &&
        (feat as SweepFeature).mergeSolids === false) ||
      (feat.type === 'LOFT' &&
        (feat as LoftFeature).operation !== 'SUBTRACT' &&
        ((feat as LoftFeature).mergeSolids === false ||
          (feat as LoftFeature).isSolid === false));

    if (!hadPriorSolid || solidRegistry.getBodySolids(bodyId).length === 0) {
      registerStandaloneSolids(oc, bodyId, feat.id, feat.name, cachedShape, solidRegistry, replayScope);
    } else if (isStandaloneMergeFalse) {
      const tool = getFeatureTool(feat.id);
      if (tool && tool.op === 'FUSE' && tool.shape && !isDeletableDeleted(tool.shape) && !tool.shape.IsNull()) {
        registerStandaloneSolids(oc, bodyId, feat.id, feat.name, tool.shape, solidRegistry, replayScope);
      } else {
        syncRegistryFromCompoundFallback(oc, bodyId, feat.id, feat.name, cachedShape, solidRegistry, replayScope);
      }
    } else {
      syncRegistryFromCompoundFallback(oc, bodyId, feat.id, feat.name, cachedShape, solidRegistry, replayScope);
    }
  } finally {
    replayScope.dispose();
  }
  };
  if (isKernelProfilerEnabled()) {
    profileProcedure('replayCachedSolidBloodline', 'BLOODLINE', 'dagMeshAndHistoryHelpers', runReplay, {
      inputShapes: [cachedShape],
      params: { featureId: feat.id, featureType: feat.type },
    });
    return;
  }
  runReplay();
}

export function tesselateBodyOutputs(params: {
  oc: OpenCascadeInstance;
  bodyId: string;
  lastSolidId: string | null;
  bodyHasFailedFeature: boolean;
  effectiveFeatures: FeatureNode[];
  featureStatuses: Record<string, DAGFeatureStatus>;
  shapeRegistry: ShapeRegistry;
  solidRegistry: SolidIdentityRegistry;
  featureFingerprints: Map<string, string>;
  tipMeshCache: Map<string, TipMeshCacheEntry>;
  auxMeshCache?: Map<string, AuxMeshCacheEntry>;
  solidMeshCache?: Map<string, Map<string, SolidMeshCacheEntry>>;
  recomputedFeatureIds?: ReadonlySet<string>;
  payloads: TransferableMeshPayload[];
  onMeshCacheHit: () => void;
  onAuxMeshCacheHit?: (kind: AuxMeshCacheKind) => void;
  onSolidMeshCacheHit?: () => void;
}): void {
  if (isKernelProfilerEnabled()) {
    profileProcedure('tesselateBodyOutputs', 'TESSELLATION', 'dagMeshAndHistoryHelpers', () => {
      tesselateBodyOutputsInner(params);
    }, { params: { bodyId: params.bodyId, lastSolidId: params.lastSolidId } });
    return;
  }
  tesselateBodyOutputsInner(params);
}

function tesselateBodyOutputsInner(params: {
  oc: OpenCascadeInstance;
  bodyId: string;
  lastSolidId: string | null;
  bodyHasFailedFeature: boolean;
  effectiveFeatures: FeatureNode[];
  featureStatuses: Record<string, DAGFeatureStatus>;
  shapeRegistry: ShapeRegistry;
  solidRegistry: SolidIdentityRegistry;
  featureFingerprints: Map<string, string>;
  tipMeshCache: Map<string, TipMeshCacheEntry>;
  auxMeshCache?: Map<string, AuxMeshCacheEntry>;
  solidMeshCache?: Map<string, Map<string, SolidMeshCacheEntry>>;
  recomputedFeatureIds?: ReadonlySet<string>;
  payloads: TransferableMeshPayload[];
  onMeshCacheHit: () => void;
  onAuxMeshCacheHit?: (kind: AuxMeshCacheKind) => void;
  onSolidMeshCacheHit?: () => void;
}): void {
  const {
    oc, bodyId, lastSolidId, bodyHasFailedFeature, effectiveFeatures, featureStatuses,
    shapeRegistry, solidRegistry, featureFingerprints, tipMeshCache, auxMeshCache,
    solidMeshCache, recomputedFeatureIds, payloads, onMeshCacheHit, onAuxMeshCacheHit, onSolidMeshCacheHit,
  } = params;
  const body = { id: bodyId };
      // 5. 網格化輸出（Tip 未變更直接命中快取跳過 tesselateShape；失敗回滾狀態不寫入最新健康快取）
      if (lastSolidId) {
        const tipShape = shapeRegistry.get(lastSolidId);
        if (tipShape && !isDeletableDeleted(tipShape) && !tipShape.IsNull()) {
          try {
            const bodySolids = solidRegistry.getBodySolids(body.id);
            const solidKeysSig = bodySolids
              .map((rec) => `${rec.solidKey}:${rec.volume.toFixed(4)}`)
              .join('|');
            const tipFp = featureFingerprints.get(lastSolidId) ?? '';
            const cachedTip = tipMeshCache.get(body.id);

            const isTipMeshCacheHit =
              !bodyHasFailedFeature &&
              cachedTip !== undefined &&
              cachedTip.tipFeatureId === lastSolidId &&
              cachedTip.tipFingerprint === tipFp &&
              cachedTip.tipShapeRef === tipShape &&
              !isDeletableDeleted(cachedTip.tipShapeRef) &&
              cachedTip.solidKeysSig === solidKeysSig &&
              !cachedTip.payload.qualityDiagnostics?.isIncomplete &&
              cachedTip.payload.facePositions.buffer.byteLength > 0;

            if (isTipMeshCacheHit && cachedTip) {
              recordCacheEvent('tipMeshCache', true);
              onMeshCacheHit();
              payloads.push(cloneMeshPayload(cachedTip.payload));
            } else {
              recordCacheEvent('tipMeshCache', false);
              let mesh: TransferableMeshPayload | null = null;
              let usedMultiSolidCache = false;
              if (!bodyHasFailedFeature && solidMeshCache && bodySolids.length >= 2) {
                mesh = tryTesselateMultiSolidWithCache({
                  oc,
                  bodyId: body.id,
                  lastSolidId,
                  tipShape,
                  bodySolids,
                  solidMeshCache,
                  recomputedFeatureIds,
                  clonePayload: cloneMeshPayload,
                  onSolidMeshCacheHit,
                });
                usedMultiSolidCache = mesh !== null;
              }
              if (!mesh) {
                mesh = tesselateShape(oc, tipShape, lastSolidId, {
                  quality: 'QUALITY',
                  expectedClosedSolid: true,
                  solidMetadata: bodySolids.map((rec) => ({
                    solidKey: rec.solidKey,
                    volume: rec.volume,
                    centroid: rec.centroid,
                    boundingBox: rec.boundingBox,
                  })),
                });
              }
              mesh.bodyKind = 'SOLID';
              const isIncompleteMesh = mesh.qualityDiagnostics?.isIncomplete === true;
              if (isIncompleteMesh) {
                console.warn(`DAGEngine: incomplete tip solid mesh for ${lastSolidId}:`, {
                  missingFaceIndices: mesh.qualityDiagnostics?.missingFaceIndices,
                  nonFiniteCount: mesh.qualityDiagnostics?.nonFiniteCount,
                  degenerateTriangleCount: mesh.qualityDiagnostics?.degenerateTriangleCount,
                  openEdgeCount: mesh.qualityDiagnostics?.openEdgeCount,
                  flippedTriangleCount: mesh.qualityDiagnostics?.flippedTriangleCount,
                });
              }
              if (bodyHasFailedFeature) {
                solidMeshCache?.delete(body.id);
              } else if (!usedMultiSolidCache && !isIncompleteMesh && solidMeshCache && bodySolids.length === 1) {
                seedSingleSolidMeshCache({
                  oc,
                  bodyId: body.id,
                  record: bodySolids[0],
                  mesh,
                  solidMeshCache,
                  clonePayload: cloneMeshPayload,
                });
              }
              if (bodyHasFailedFeature || isIncompleteMesh) {
                // 本體含失敗特徵或網格存在未修復缺陷時僅輸出網格，絕不寫入健康 tipMeshCache
                tipMeshCache.delete(body.id);
              } else {
                tipMeshCache.set(body.id, {
                  tipFeatureId: lastSolidId,
                  tipFingerprint: tipFp,
                  tipShapeRef: tipShape,
                  solidKeysSig,
                  payload: cloneMeshPayload(mesh),
                });
              }
              payloads.push(mesh);
            }
          } catch (meshErr) {
            tipMeshCache.delete(body.id);
            solidMeshCache?.delete(body.id);
            console.warn(`DAGEngine: failed to tesselate tip solid ${lastSolidId}:`, meshErr);
          }
        } else {
          tipMeshCache.delete(body.id);
          solidMeshCache?.delete(body.id);
        }
      } else {
        tipMeshCache.delete(body.id);
        solidMeshCache?.delete(body.id);
      }

      // 輸出可見且未被下游消耗之獨立曲面本體網格 (bodyKind: 'SURFACE')
      const consumedSurfaceIds = new Set<string>();
      for (const feat of effectiveFeatures) {
        if (feat.isSuppressed || featureStatuses[feat.id] === 'FAILED') continue;
        if (feat.type === 'SURFACE_EXTEND') {
          const se = feat as SurfaceExtendFeature;
          if (se.targetSurfaceFeatureId) consumedSurfaceIds.add(se.targetSurfaceFeatureId);
        } else if (feat.type === 'SURFACE_TRIM') {
          const st = feat as SurfaceTrimFeature;
          if (st.targetSurfaceFeatureId) consumedSurfaceIds.add(st.targetSurfaceFeatureId);
        } else if (feat.type === 'SURFACE_SEW') {
          const ss = feat as SurfaceSewFeature;
          for (const sid of ss.surfaceFeatureIds ?? []) {
            if (sid) consumedSurfaceIds.add(sid);
          }
        } else if (feat.type === 'SURFACE_THICKEN') {
          const st = feat as SurfaceThickenFeature;
          if (st.targetSurfaceFeatureId) consumedSurfaceIds.add(st.targetSurfaceFeatureId);
        } else if (feat.type === 'SPLIT_BODY') {
          const sb = feat as SplitBodyFeature;
          if (sb.consumeCuttingSurfaces !== false) {
            for (const tool of sb.tools ?? []) {
              if (tool.toolType === 'SURFACE' && tool.featureId) {
                consumedSurfaceIds.add(tool.featureId);
              }
            }
          }
        }
      }
      for (const feat of effectiveFeatures) {
        if (
          isSurfaceFeature(feat) &&
          feat.isVisible !== false &&
          !feat.isSuppressed &&
          !consumedSurfaceIds.has(feat.id)
        ) {
          const surfShape = shapeRegistry.get(feat.id);
          if (surfShape && !isDeletableDeleted(surfShape) && !surfShape.IsNull()) {
            tesselateAuxFeatureWithCache({
              oc,
              bodyId: body.id,
              featureId: feat.id,
              kind: 'SURFACE',
              shape: surfShape,
              featureStatus: featureStatuses[feat.id],
              featureFingerprints,
              auxMeshCache,
              payloads,
              onAuxMeshCacheHit,
            });
          } else {
            auxMeshCache?.delete(feat.id);
          }
        }
      }

      // 輸出可見之 3D 參考曲線網格 (如 HELIX)
      for (const feat of effectiveFeatures) {
        if (isReferenceCurveFeature(feat) && feat.isVisible && !feat.isSuppressed) {
          const curveShape = shapeRegistry.get(feat.id);
          if (curveShape && !isDeletableDeleted(curveShape) && !curveShape.IsNull()) {
            tesselateAuxFeatureWithCache({
              oc,
              bodyId: body.id,
              featureId: feat.id,
              kind: 'CURVE',
              shape: curveShape,
              featureStatus: featureStatuses[feat.id],
              featureFingerprints,
              auxMeshCache,
              payloads,
              onAuxMeshCacheHit,
            });
          } else {
            auxMeshCache?.delete(feat.id);
          }
        }
      }

      // 輸出可見之獨立草圖網格 (非吸收之可見草圖)
      for (const feat of effectiveFeatures) {
        if (feat.type === 'SKETCH' && feat.isVisible && !feat.isSuppressed) {
          const skShape = shapeRegistry.get(feat.id);
          if (skShape && !isDeletableDeleted(skShape) && !skShape.IsNull()) {
            tesselateAuxFeatureWithCache({
              oc,
              bodyId: body.id,
              featureId: feat.id,
              kind: 'SKETCH',
              shape: skShape,
              featureStatus: featureStatuses[feat.id],
              featureFingerprints,
              auxMeshCache,
              payloads,
              onAuxMeshCacheHit,
            });
          } else {
            auxMeshCache?.delete(feat.id);
          }
        }
      }
    }

export function cleanInactiveHistoryTriangulations(
  oc: OpenCascadeInstance,
  doc: DocumentTree,
  bodyTips: Record<string, string | null>,
  shapeRegistry: ShapeRegistry,
  solidRegistry: SolidIdentityRegistry
): number {
  let cleanedCount = 0;
    // 6. 非活躍歷史節點 Poly_Triangulation 安全回收（嚴守 IsPartner 跨子面保護，不傷及活躍 Tip）
    const activeProtectedShapes: TopoDS_Shape[] = [];
    const activeTipIds = new Set<string>();
    for (const body of doc.bodies) {
      const tId = bodyTips[body.id];
      if (tId) {
        activeTipIds.add(tId);
        const tShape = shapeRegistry.get(tId);
        if (tShape && !isDeletableDeleted(tShape) && !tShape.IsNull()) {
          activeProtectedShapes.push(tShape);
        }
      }
      for (const rec of solidRegistry.getBodySolids(body.id)) {
        if (rec.solid && !isDeletableDeleted(rec.solid) && !rec.solid.IsNull()) {
          activeProtectedShapes.push(rec.solid);
        }
      }
      for (const feat of body.features) {
        if (feat.isVisible !== false && !feat.isSuppressed && (isSurfaceFeature(feat) || isReferenceCurveFeature(feat) || feat.type === 'SKETCH')) {
          const s = shapeRegistry.get(feat.id);
          if (s && !isDeletableDeleted(s) && !s.IsNull()) {
            activeProtectedShapes.push(s);
          }
        }
      }
    }

    const cleanScope = new OCCTScope();
    try {
      for (const body of doc.bodies) {
        const bodyTipId = bodyTips[body.id];
        for (const feat of body.features) {
          if (!isSolidFeature(feat) || feat.id === bodyTipId || activeTipIds.has(feat.id)) {
            continue;
          }
          const histShape = shapeRegistry.get(feat.id);
          if (histShape && !isDeletableDeleted(histShape) && !histShape.IsNull()) {
            const cleanRes = cleanShapeTriangulation(
              oc,
              histShape,
              activeProtectedShapes,
              cleanScope
            );
            if (cleanRes.cleaned) {
              cleanedCount += 1;
            }
          }
        }
      }
  } finally {
    cleanScope.dispose();
  }
  return cleanedCount;
}

export function buildUpstreamRefFingerprint(params: {
  feat: FeatureNode;
  upstreamDeps: string[];
  upstreamSolidFingerprint: string;
  featureFingerprints: Map<string, string>;
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  evaluatedDatumLines: Map<string, EvaluatedDatumLinePose>;
  evaluatedDatumPoints: Map<string, EvaluatedDatumPointPose>;
  evaluatedCoordSystems: Map<string, EvaluatedCoordSystemPose>;
}): string {
  const {
    feat,
    upstreamDeps,
    upstreamSolidFingerprint,
    featureFingerprints,
    evaluatedSketchPlanes,
    evaluatedDatumPlanes,
    evaluatedDatumLines,
    evaluatedDatumPoints,
    evaluatedCoordSystems,
  } = params;

  let upstreamRefFp = upstreamSolidFingerprint;
  const roundPlanePose = (pln: SketchPlaneDefinition) => {
    const r = (n: number) => (Math.abs(n) < 1e-9 ? 0 : Math.round(n * 1e6) / 1e6);
    return [
      r(pln.origin.x), r(pln.origin.y), r(pln.origin.z),
      r(pln.normal.x), r(pln.normal.y), r(pln.normal.z),
      r(pln.xDir.x), r(pln.xDir.y), r(pln.xDir.z),
      r(pln.yDir.x), r(pln.yDir.y), r(pln.yDir.z),
    ];
  };

  if (feat.type === 'SKETCH') {
    const sk = feat as SketchFeature;
    if (sk.supportPlaneId && evaluatedDatumPlanes.has(sk.supportPlaneId)) {
      upstreamRefFp += JSON.stringify(
        roundPlanePose(evaluatedDatumPlanes.get(sk.supportPlaneId)!)
      );
    }
  } else if (
    feat.type === 'PAD' ||
    feat.type === 'POCKET' ||
    feat.type === 'REVOLVE' ||
    feat.type === 'GROOVE'
  ) {
    const skId = (feat as PadFeature).sketchId;
    upstreamRefFp += featureFingerprints.get(skId) ?? '';
    if (feat.type === 'PAD' || feat.type === 'POCKET') {
      const scoped = feat as PadFeature | PocketFeature;
      if (
        scoped.scopeMode !== undefined ||
        (scoped.targetSolidKeys && scoped.targetSolidKeys.length > 0)
      ) {
        upstreamRefFp += `|scope:${scoped.scopeMode ?? ''}:${JSON.stringify(
          scoped.targetSolidKeys ?? []
        )}`;
      }
    }
    if (feat.type === 'REVOLVE' || feat.type === 'GROOVE') {
      const axisRef = (feat as RevolveFeature | GrooveFeature).axisRef;
      if (axisRef) {
        const baseAxisId = axisRef.split(':')[0];
        if (evaluatedDatumLines.has(axisRef)) {
          upstreamRefFp += JSON.stringify(evaluatedDatumLines.get(axisRef));
        } else if (evaluatedCoordSystems.has(baseAxisId)) {
          upstreamRefFp += JSON.stringify(evaluatedCoordSystems.get(baseAxisId));
        }
      }
    }
  } else if (feat.type === 'LINEAR_PATTERN') {
    const lp = feat as LinearPatternFeature;
    for (const ref of [lp.directionRef, lp.direction2Ref]) {
      if (typeof ref === 'string') {
        const baseId = ref.split(':')[0];
        if (evaluatedDatumLines.has(ref)) {
          upstreamRefFp += JSON.stringify(evaluatedDatumLines.get(ref));
        } else if (evaluatedCoordSystems.has(baseId)) {
          upstreamRefFp += JSON.stringify(evaluatedCoordSystems.get(baseId));
        }
      }
    }
  } else if (feat.type === 'CIRCULAR_PATTERN') {
    const cp = feat as CircularPatternFeature;
    if (cp.axisRef) {
      const baseId = cp.axisRef.split(':')[0];
      if (evaluatedDatumLines.has(cp.axisRef)) {
        upstreamRefFp += JSON.stringify(evaluatedDatumLines.get(cp.axisRef));
      } else if (evaluatedCoordSystems.has(baseId)) {
        upstreamRefFp += JSON.stringify(evaluatedCoordSystems.get(baseId));
      }
    }
  } else if (feat.type === 'SWEEP') {
    const sw = feat as SweepFeature;
    if (sw.profileSketchId) {
      upstreamRefFp += featureFingerprints.get(sw.profileSketchId) ?? '';
    }
    if (sw.pathSketchId) {
      upstreamRefFp += featureFingerprints.get(sw.pathSketchId) ?? '';
    }
    if (sw.pathHelixId) {
      upstreamRefFp += featureFingerprints.get(sw.pathHelixId) ?? '';
    }
    if (sw.pathSpiralId) {
      upstreamRefFp += featureFingerprints.get(sw.pathSpiralId) ?? '';
    }
    if (sw.pathCurveFeatureId) {
      upstreamRefFp += featureFingerprints.get(sw.pathCurveFeatureId) ?? '';
    }
    if (sw.auxiliarySpineFeatureId) {
      upstreamRefFp += featureFingerprints.get(sw.auxiliarySpineFeatureId) ?? '';
    }
  } else if (
    feat.type === 'DATUM_LINE' ||
    feat.type === 'DATUM_POINT' ||
    feat.type === 'COORDINATE_SYSTEM' ||
    feat.type === 'HELIX' ||
    feat.type === 'SPIRAL' ||
    feat.type === 'PROJECTED_CURVE'
  ) {
    for (const depId of upstreamDeps) {
      upstreamRefFp += featureFingerprints.get(depId) ?? '';
      if (evaluatedSketchPlanes.has(depId)) {
        upstreamRefFp += JSON.stringify(roundPlanePose(evaluatedSketchPlanes.get(depId)!));
      }
      if (evaluatedDatumPlanes.has(depId)) {
        upstreamRefFp += JSON.stringify(roundPlanePose(evaluatedDatumPlanes.get(depId)!));
      }
      if (evaluatedDatumLines.has(depId)) {
        upstreamRefFp += JSON.stringify(evaluatedDatumLines.get(depId));
      }
      if (evaluatedDatumPoints.has(depId)) {
        upstreamRefFp += JSON.stringify(evaluatedDatumPoints.get(depId));
      }
      if (evaluatedCoordSystems.has(depId)) {
        upstreamRefFp += JSON.stringify(evaluatedCoordSystems.get(depId));
      }
    }
  } else if (
    feat.type === 'SURFACE_SEW' ||
    feat.type === 'SURFACE_THICKEN' ||
    feat.type === 'CUT_WITH_SURFACE' ||
    feat.type === 'REPLACE_FACE' ||
    feat.type === 'SPLIT_BODY' ||
    isSurfaceFeature(feat)
  ) {
    for (const depId of upstreamDeps) {
      upstreamRefFp += featureFingerprints.get(depId) ?? '';
      if (evaluatedSketchPlanes.has(depId)) {
        upstreamRefFp += JSON.stringify(roundPlanePose(evaluatedSketchPlanes.get(depId)!));
      }
      if (evaluatedDatumPlanes.has(depId)) {
        upstreamRefFp += JSON.stringify(roundPlanePose(evaluatedDatumPlanes.get(depId)!));
      }
      if (evaluatedDatumLines.has(depId)) {
        upstreamRefFp += JSON.stringify(evaluatedDatumLines.get(depId));
      }
      if (evaluatedCoordSystems.has(depId)) {
        upstreamRefFp += JSON.stringify(evaluatedCoordSystems.get(depId));
      }
    }
  }

  return upstreamRefFp;
}

