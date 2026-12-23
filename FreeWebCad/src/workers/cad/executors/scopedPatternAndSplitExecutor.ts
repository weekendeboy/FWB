/**
 * File: FreeWebCad/src/workers/cad/executors/scopedPatternAndSplitExecutor.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../types/occ';
import {
  FeatureNode,
  FeatureScopeConfig,
  SplitBodyFeature,
  SplitBodyToolRef,
  SplitBodyChunkMetadata,
  MoveCopyBodyFeature,
  SketchFeature,
  DatumPlaneFeature,
} from '../../../types/features';
import {
  SketchPlaneDefinition,
} from '../../../utils/sketchPlaneMath';
import {
  getDefaultDatumPlanes,
} from '../../../utils/datumPlanes';
import { OCCTScope } from '../OCCTScope';
import {
  FeatureToolItem,
  cloneShape,
  combineShapesIntoCompound,
} from '../operations/makeTransform';
import {
  extractSolidsFromShape,
} from '../operations/booleanOps';
import { makeSplit, SplitToolInput } from '../operations/makeSplit';
import {
  resolveSubShapeRef,
} from '../TNPEngine';
import {
  SolidIdentityRegistry,
  computeSolidGeometryMetrics,
  deepCopySolid,
  registerStandaloneSolids,
  syncRegistryFromCompoundFallback,
} from '../solidScopeEngine';
import { datumPlaneToSketchPlane } from './executorTypes';
import {
  SolidMassCache,
  areSolidsMatching,
  resolveFeatureStandaloneSolids,
  resolveSelectedScopeTargets,
} from './scopedBooleanExecutor';

export function executeSplitBodyFeature(
  oc: OpenCascadeInstance,
  sb: SplitBodyFeature,
  currentSolid: TopoDS_Shape | undefined,
  allFeatures: FeatureNode[],
  evaluatedSketchPlanes: Map<string, SketchPlaneDefinition>,
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>,
  getShape: (id: string) => TopoDS_Shape | undefined,
  getFeatureTool: (id: string) => FeatureToolItem | undefined,
  scope: OCCTScope
): {
  shape: TopoDS_Shape;
  chunks: SplitBodyChunkMetadata[];
  allChunkCount: number;
  keptBodyCount: number;
  repairedTools?: SplitBodyToolRef[];
} {
  const currentSolids =
    currentSolid && !currentSolid.IsNull()
      ? extractSolidsFromShape(oc, currentSolid, scope)
      : [];

  let targetSolids: TopoDS_Shape[] = [];
  let uninvolvedSolids: TopoDS_Shape[] = [];

  if (sb.targetSolidFeatureIds && sb.targetSolidFeatureIds.length > 0) {
    const massCache = new SolidMassCache();
    for (const targetId of sb.targetSolidFeatureIds) {
      const resolved = resolveFeatureStandaloneSolids(
        oc,
        targetId,
        allFeatures,
        getShape,
        getFeatureTool,
        scope,
        massCache
      );
      if (resolved.length === 0) {
        throw new Error(`SPLIT_BODY ${sb.id}: 找不到目標實體特徵 (${targetId})`);
      }
      const matchedInCurrent = currentSolids.filter((cs) =>
        resolved.some((rs) => areSolidsMatching(oc, cs, rs, scope, massCache))
      );
      const candidates = matchedInCurrent.length > 0 ? matchedInCurrent : resolved;
      for (const s of candidates) {
        if (!targetSolids.some((existing) => areSolidsMatching(oc, existing, s, scope, massCache))) {
          targetSolids.push(s);
        }
      }
    }
    uninvolvedSolids = currentSolids.filter(
      (cs) => !targetSolids.some((ts) => areSolidsMatching(oc, cs, ts, scope, massCache))
    );
  } else if (currentSolids.length > 0) {
    targetSolids = currentSolids;
  } else if (currentSolid && !currentSolid.IsNull()) {
    targetSolids = [currentSolid];
  } else {
    throw new Error(`SPLIT_BODY ${sb.id}: 找不到可用的目標 3D 實體`);
  }

  const defaultPlanes = getDefaultDatumPlanes();
  const toolInputs: SplitToolInput[] = [];
  const repairedTools: SplitBodyToolRef[] = [];
  let hasRepairedTools = false;

  for (const tool of sb.tools ?? []) {
    if (tool.toolType === 'DATUM_PLANE') {
      let plane = evaluatedDatumPlanes.get(tool.featureId);
      if (!plane) {
        const dpFeat = allFeatures.find(
          (f): f is DatumPlaneFeature => f.type === 'DATUM_PLANE' && f.id === tool.featureId
        );
        if (dpFeat) {
          plane = datumPlaneToSketchPlane(dpFeat);
        } else {
          const defPlane = defaultPlanes.find((d) => d.id === tool.featureId);
          if (defPlane) {
            plane = datumPlaneToSketchPlane(defPlane);
          }
        }
      }
      if (!plane) {
        throw new Error(`SPLIT_BODY ${sb.id}: 找不到切割基準面 (${tool.featureId})`);
      }
      toolInputs.push({ kind: 'DATUM_PLANE', plane });
      repairedTools.push(tool);
    } else if (tool.toolType === 'SKETCH') {
      const skFeat = allFeatures.find(
        (f): f is SketchFeature => f.type === 'SKETCH' && f.id === tool.featureId
      );
      if (!skFeat) {
        throw new Error(`SPLIT_BODY ${sb.id}: 找不到切割草圖 (${tool.featureId})`);
      }
      const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
      toolInputs.push({ kind: 'SKETCH', entities: skFeat.entities, plane });
      repairedTools.push(tool);
    } else if (tool.toolType === 'SURFACE') {
      const surfShape = getShape(tool.featureId);
      if (!surfShape || surfShape.IsNull()) {
        throw new Error(`SPLIT_BODY ${sb.id}: 找不到切割曲面 (${tool.featureId})`);
      }
      toolInputs.push({ kind: 'SURFACE', shape: surfShape });
      repairedTools.push(tool);
    } else if (tool.toolType === 'FACE') {
      if (tool.subShapeRef) {
        const targetShape =
          (tool.subShapeRef.sourceFeatureId && getShape(tool.subShapeRef.sourceFeatureId)) ||
          currentSolid;
        if (!targetShape || targetShape.IsNull()) {
          throw new Error(
            `SPLIT_BODY ${sb.id}: 找不到切割表面來源形體 (${tool.subShapeRef.persistentId})`
          );
        }
        const resolved = resolveSubShapeRef(oc, targetShape, tool.subShapeRef, scope);
        if (!resolved) {
          throw new Error(
            `SPLIT_BODY ${sb.id}: 無法解析切割表面參照 (${tool.subShapeRef.persistentId})`
          );
        }
        toolInputs.push({ kind: 'FACE', shape: resolved.resolvedShape });
        if (resolved.resolvedIndex !== tool.subShapeRef.localIndex) {
          hasRepairedTools = true;
          repairedTools.push({
            ...tool,
            subShapeRef: resolved.updatedRef,
          });
        } else {
          repairedTools.push(tool);
        }
      } else {
        const faceShape = getShape(tool.featureId);
        if (!faceShape || faceShape.IsNull()) {
          throw new Error(`SPLIT_BODY ${sb.id}: 找不到切割表面 (${tool.featureId})`);
        }
        toolInputs.push({ kind: 'FACE', shape: faceShape });
        repairedTools.push(tool);
      }
    }
  }

  const splitRes = makeSplit(
    oc,
    {
      mode: sb.mode,
      targetSolids,
      tools: toolInputs,
      keptBodyIndices: sb.keptBodyIndices,
      autoExtendTools: sb.autoExtendTools,
      mergeCoincidentInterfaces: sb.mergeCoincidentInterfaces,
    },
    scope
  );

  const keptSet =
    sb.keptBodyIndices !== undefined ? new Set(sb.keptBodyIndices) : null;
  const keptBodyCount =
    sb.mode === 'SLICE_APART' || keptSet === null
      ? splitRes.chunks.length
      : splitRes.chunks.filter((_, idx) => keptSet.has(idx)).length;

  let finalShape = splitRes.shape;
  if (uninvolvedSolids.length > 0) {
    scope.track(splitRes.shape);
    finalShape = combineShapesIntoCompound(oc, [splitRes.shape, ...uninvolvedSolids], scope);
  }

  return {
    shape: finalShape,
    chunks: splitRes.chunks,
    allChunkCount: splitRes.allChunkCount,
    keptBodyCount: keptBodyCount + uninvolvedSolids.length,
    repairedTools: hasRepairedTools ? repairedTools : undefined,
  };
}

/**
 * 解析 MOVE_BODY 特徵之目標子本體與未參與獨立本體（供 dagFeatureExecutor 與 cad.worker 預覽共用）
 */
export function resolveMoveCopyTargets(
  oc: OpenCascadeInstance,
  mb: MoveCopyBodyFeature,
  currentSolid: TopoDS_Shape | undefined,
  allFeatures: FeatureNode[],
  getShape: (id: string) => TopoDS_Shape | undefined,
  getFeatureTool: (id: string) => FeatureToolItem | undefined,
  scope: OCCTScope
): { baseShape: TopoDS_Shape; targetShape: TopoDS_Shape; uninvolvedShapes: TopoDS_Shape[] } {
  const sourceIds = (mb.sourceFeatureIds ?? []).filter(Boolean);
  if (sourceIds.length === 0) {
    if (!currentSolid || currentSolid.IsNull()) {
      throw new Error(`MOVE_BODY ${mb.id}: 找不到可用的目標實體`);
    }
    return {
      baseShape: currentSolid,
      targetShape: currentSolid,
      uninvolvedShapes: [],
    };
  }

  const massCache = new SolidMassCache();
  const requestedSolids: TopoDS_Shape[] = [];
  for (const srcId of sourceIds) {
    const resolved = resolveFeatureStandaloneSolids(
      oc,
      srcId,
      allFeatures,
      getShape,
      getFeatureTool,
      scope,
      massCache
    );
    for (const s of resolved) {
      if (!requestedSolids.some((existing) => areSolidsMatching(oc, existing, s, scope, massCache))) {
        requestedSolids.push(s);
      }
    }
  }

  if (requestedSolids.length === 0) {
    throw new Error(`MOVE_BODY ${mb.id}: 找不到指定來源特徵 (${sourceIds.join(', ')}) 之有效 3D 實體`);
  }

  const currentSolids =
    currentSolid && !currentSolid.IsNull()
      ? extractSolidsFromShape(oc, currentSolid, scope)
      : [];

  const matchedTargets =
    currentSolids.length > 0
      ? currentSolids.filter((cs) =>
          requestedSolids.some((rs) => areSolidsMatching(oc, cs, rs, scope, massCache))
        )
      : [];

  const targetSolids = matchedTargets.length > 0 ? matchedTargets : requestedSolids;
  const uninvolvedShapes = currentSolids.filter(
    (cs) => !targetSolids.some((ts) => areSolidsMatching(oc, cs, ts, scope, massCache))
  );

  const targetShape =
    targetSolids.length === 1
      ? targetSolids[0]
      : scope.track(combineShapesIntoCompound(oc, targetSolids, scope));

  const baseShape = currentSolid && !currentSolid.IsNull() ? currentSolid : targetShape;
  return { baseShape, targetShape, uninvolvedShapes };
}

export function applyScopedTransformPattern(params: {
  oc: OpenCascadeInstance;
  featureId: string;
  featureName: string;
  mergeSolids: boolean;
  scopeConfig: FeatureScopeConfig;
  currentSolid: TopoDS_Shape | undefined;
  fallbackBaseShape: TopoDS_Shape;
  runTransform: (targetBaseShape: TopoDS_Shape) => TopoDS_Shape;
  bodyId?: string;
  solidRegistry?: SolidIdentityRegistry;
  scope: OCCTScope;
}): { resultSolid: TopoDS_Shape; redirectedTargetKeys?: string[] } {
  const {
    oc,
    featureId,
    featureName,
    mergeSolids,
    scopeConfig,
    currentSolid,
    fallbackBaseShape,
    runTransform,
    bodyId,
    solidRegistry,
    scope,
  } = params;

  if (!solidRegistry || !bodyId) {
    const res = runTransform(fallbackBaseShape);
    scope.untrack(res);
    return { resultSolid: res };
  }

  if (scopeConfig.scopeMode === 'SELECTED_BODIES' && currentSolid && !currentSolid.IsNull()) {
    const { targeted, untouched, redirectedTargetKeys } = resolveSelectedScopeTargets(
      bodyId,
      featureId,
      scopeConfig,
      solidRegistry
    );

    const targetedBase =
      targeted.length === 1
        ? targeted[0].solid
        : scope.track(
            combineShapesIntoCompound(
              oc,
              targeted.map((t) => t.solid),
              scope
            )
          );

    const rawOpRes = runTransform(targetedBase);
    const opRes = scope.track(rawOpRes);
    const opSolids = extractSolidsFromShape(oc, opRes, scope);
    if (opSolids.length === 0) {
      throw new Error(`特徵 ${featureId} 在目標實體作用域內未產生有效 3D 實體`);
    }

    const measuredOp = opSolids.map((s) => ({
      shape: s,
      metrics: computeSolidGeometryMetrics(oc, s, scope),
    }));

    const matchedTargetIdx = new Array<number>(measuredOp.length).fill(-1);
    const usedTargeted = new Set<number>();

    for (let ni = 0; ni < measuredOp.length; ni++) {
      const m = measuredOp[ni];
      for (let ti = 0; ti < targeted.length; ti++) {
        if (usedTargeted.has(ti)) continue;
        const t = targeted[ti];
        const samePtr = typeof t.solid.IsSame === 'function' && t.solid.IsSame(m.shape);
        const maxVol = Math.max(1e-6, t.volume, m.metrics.volume);
        const relDiff = Math.abs(t.volume - m.metrics.volume) / maxVol;
        const cDist = Math.hypot(
          t.centroid.x - m.metrics.centroid.x,
          t.centroid.y - m.metrics.centroid.y,
          t.centroid.z - m.metrics.centroid.z
        );
        if (samePtr || (relDiff < 1e-4 && cDist < 1e-3)) {
          matchedTargetIdx[ni] = ti;
          usedTargeted.add(ti);
          break;
        }
      }
    }

    const remainingTargetedIndices = targeted
      .map((_, ti) => ti)
      .filter((ti) => !usedTargeted.has(ti));
    const remainingOpIndices = matchedTargetIdx
      .map((ti, ni) => (ti === -1 ? ni : -1))
      .filter((ni) => ni !== -1);

    if (remainingTargetedIndices.length > 0 && remainingOpIndices.length === 1 && matchedTargetIdx.every((ti) => ti === -1)) {
      // N -> 1 合併吸收
      const sortedRemain = [...remainingTargetedIndices].sort(
        (a, b) => targeted[b].volume - targeted[a].volume
      );
      const hostIdx = sortedRemain[0];
      const hostRec = targeted[hostIdx];
      const opIdx = remainingOpIndices[0];
      const m = measuredOp[opIdx];
      solidRegistry.setSolid(bodyId, {
        solidKey: hostRec.solidKey,
        sourceFeatureId: featureId,
        name: hostRec.name,
        solid: deepCopySolid(oc, m.shape, scope),
        volume: m.metrics.volume,
        centroid: m.metrics.centroid,
        boundingBox: m.metrics.boundingBox,
      });
      for (const ti of sortedRemain.slice(1)) {
        solidRegistry.deleteSolid(bodyId, targeted[ti].solidKey);
        solidRegistry.recordAbsorption(bodyId, targeted[ti].solidKey, hostRec.solidKey);
      }
    } else if (remainingTargetedIndices.length === 1 && remainingOpIndices.length > 1 && mergeSolids) {
      // 1 -> N 分裂
      const oldRec = targeted[remainingTargetedIndices[0]];
      const splitList = remainingOpIndices
        .map((ni) => measuredOp[ni])
        .sort((a, b) => {
          if (Math.abs(a.metrics.centroid.x - b.metrics.centroid.x) > 1e-4) {
            return a.metrics.centroid.x - b.metrics.centroid.x;
          }
          if (Math.abs(a.metrics.centroid.y - b.metrics.centroid.y) > 1e-4) {
            return a.metrics.centroid.y - b.metrics.centroid.y;
          }
          return a.metrics.centroid.z - b.metrics.centroid.z;
        });
      solidRegistry.deleteSolid(bodyId, oldRec.solidKey);
      for (let k = 0; k < splitList.length; k++) {
        const item = splitList[k];
        solidRegistry.setSolid(bodyId, {
          solidKey: `${oldRec.solidKey}#${k}`,
          sourceFeatureId: featureId,
          name: `${oldRec.name}#${k}`,
          solid: deepCopySolid(oc, item.shape, scope),
          volume: item.metrics.volume,
          centroid: item.metrics.centroid,
          boundingBox: item.metrics.boundingBox,
        });
      }
    } else {
      // 1 -> 1 原位更新 + 獨立衍生實例（如 mergeSolids === false）
      const pairCount = Math.min(remainingTargetedIndices.length, remainingOpIndices.length);
      for (let p = 0; p < pairCount; p++) {
        const t = targeted[remainingTargetedIndices[p]];
        const m = measuredOp[remainingOpIndices[p]];
        solidRegistry.setSolid(bodyId, {
          solidKey: t.solidKey,
          sourceFeatureId: featureId,
          name: t.name,
          solid: deepCopySolid(oc, m.shape, scope),
          volume: m.metrics.volume,
          centroid: m.metrics.centroid,
          boundingBox: m.metrics.boundingBox,
        });
      }
      for (let p = pairCount; p < remainingTargetedIndices.length; p++) {
        solidRegistry.deleteSolid(bodyId, targeted[remainingTargetedIndices[p]].solidKey);
      }
      const extraOps = remainingOpIndices.slice(pairCount).map((ni) => measuredOp[ni]);
      for (let k = 0; k < extraOps.length; k++) {
        const m = extraOps[k];
        const key = extraOps.length === 1 ? featureId : `${featureId}#${k}`;
        const name = extraOps.length === 1 ? featureName : `${featureName}#${k}`;
        solidRegistry.setSolid(bodyId, {
          solidKey: key,
          sourceFeatureId: featureId,
          name,
          solid: deepCopySolid(oc, m.shape, scope),
          volume: m.metrics.volume,
          centroid: m.metrics.centroid,
          boundingBox: m.metrics.boundingBox,
        });
      }
    }

    const allPieces: TopoDS_Shape[] = [...opSolids, ...untouched.map((u) => u.solid)];
    const resultSolid =
      allPieces.length === 1
        ? cloneShape(oc, allPieces[0], scope)
        : combineShapesIntoCompound(oc, allPieces, scope);

    return {
      resultSolid,
      redirectedTargetKeys,
    };
  }

  const resultSolid = runTransform(fallbackBaseShape);
  if (!currentSolid || currentSolid.IsNull()) {
    registerStandaloneSolids(oc, bodyId, featureId, featureName, resultSolid, solidRegistry, scope);
  } else {
    syncRegistryFromCompoundFallback(
      oc,
      bodyId,
      featureId,
      featureName,
      resultSolid,
      solidRegistry,
      scope
    );
  }
  scope.untrack(resultSolid);
  return { resultSolid };
}
