/**
 * 多實體作用域解析器與拓撲碰撞匹配
 * File: FreeWebCad/src/workers/cad/solidScopeResolver.ts
 */

import type { BoundingBox3D } from '../../types/math';
import type { FeatureScopeConfig, FeatureScopeMode } from '../../types/features';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope } from './OCCTScope';
import {
  createConfiguredBooleanOp,
  extractSolidsFromShape,
} from './operations/booleanOps';
import {
  SolidIdentityRegistry,
  SolidIdentityRecord,
  areBoundingBoxesIntersecting,
  compareCentroids,
  computeSolidGeometryMetrics,
  deepCopySolid,
  registerStandaloneSolids,
} from './solidIdentityRegistry';

/** 作用域解析輸出：嚴格切分為目標實體與未受影響實體 */
export interface ResolvedFeatureScope {
  effectiveMode: FeatureScopeMode;
  targeted: SolidIdentityRecord[];
  untouched: SolidIdentityRecord[];
  /** 若 targetSolidKeys 含已被上游吸收之舊鍵，回傳轉址後的新鍵清單供特徵修復 */
  redirectedTargetKeys?: string[];
}

function measureCommonOverlapVolume(
  oc: OpenCascadeInstance,
  a: TopoDS_Shape,
  b: TopoDS_Shape
): number {
  const innerScope = new OCCTScope();
  try {
    const mkCommon = createConfiguredBooleanOp(
      oc,
      'COMMON',
      a,
      b,
      'OFF',
      innerScope,
      { fillHistory: false }
    );
    if (!mkCommon.IsDone()) {
      return 0;
    }
    const commonShape = innerScope.track(mkCommon.Shape());
    if (!commonShape || commonShape.IsNull()) {
      return 0;
    }
    const props = innerScope.track(new oc.GProp_GProps_1());
    try {
      oc.BRepGProp.VolumeProperties_1(commonShape, props, false, false, false);
    } catch {
      oc.BRepGProp.VolumeProperties_1(commonShape, props, false, false);
    }
    const mass = props.Mass();
    return Number.isFinite(mass) ? Math.abs(mass) : 0;
  } catch {
    return 0;
  } finally {
    innerScope.dispose();
  }
}

/**
 * 同步非作用域感知特徵（如舊有未改造特徵或外部匯入）之結果回 Registry（Fallback 幾何配對）
 * 規則：AABB 快篩 -> BRepAlgoAPI_Common_3 最大 IoU 體積比 -> 質心最近距離降級
 */
export function syncRegistryFromCompoundFallback(
  oc: OpenCascadeInstance,
  bodyId: string,
  featureId: string,
  featureName: string,
  shape: TopoDS_Shape,
  registry: SolidIdentityRegistry,
  scope: OCCTScope
): void {
  const existing = registry.getBodySolids(bodyId);
  if (existing.length === 0) {
    registerStandaloneSolids(oc, bodyId, featureId, featureName, shape, registry, scope);
    return;
  }

  const rawSolids = extractSolidsFromShape(oc, shape, scope);
  if (rawSolids.length === 0) {
    registry.clearBody(bodyId);
    return;
  }

  const measured = rawSolids.map((s) => ({
    shape: s,
    metrics: computeSolidGeometryMetrics(oc, s, scope),
  }));
  measured.sort((a, b) => compareCentroids(a.metrics.centroid, b.metrics.centroid));

  // 為每個新實體找出最佳匹配的舊紀錄索引
  const matchedOldIndices: number[] = new Array(measured.length).fill(-1);
  const oldToNewIndices = new Map<number, number[]>();
  const usedExactOld = new Set<number>();

  // Pass 1 (O(1) 快配): 優先以 IsSame 或幾何指標完全一致 (體積/質心誤差 < 1e-4) 配對未變動單體，免除高成本 BRepAlgoAPI_Common_3
  for (let ni = 0; ni < measured.length; ni++) {
    const nm = measured[ni];
    for (let oi = 0; oi < existing.length; oi++) {
      if (usedExactOld.has(oi)) continue;
      const oldRec = existing[oi];
      const samePtr =
        typeof oldRec.solid.IsSame === 'function' && oldRec.solid.IsSame(nm.shape);
      const maxVol = Math.max(1e-6, oldRec.volume, nm.metrics.volume);
      const relVolDiff = Math.abs(oldRec.volume - nm.metrics.volume) / maxVol;
      const cDist = Math.hypot(
        oldRec.centroid.x - nm.metrics.centroid.x,
        oldRec.centroid.y - nm.metrics.centroid.y,
        oldRec.centroid.z - nm.metrics.centroid.z
      );
      if (samePtr || (relVolDiff < 1e-4 && cDist < 1e-3)) {
        matchedOldIndices[ni] = oi;
        usedExactOld.add(oi);
        const list = oldToNewIndices.get(oi) ?? [];
        list.push(ni);
        oldToNewIndices.set(oi, list);
        break;
      }
    }
  }

  // Pass 2: 僅在仍有未配對新實體且存在歧義多候選時才執行 AABB + Common IoU
  const unmatchedNewCount = matchedOldIndices.filter((idx) => idx === -1).length;
  const unmatchedOldIndices = existing
    .map((_, oi) => oi)
    .filter((oi) => !usedExactOld.has(oi));

  for (let ni = 0; ni < measured.length; ni++) {
    if (matchedOldIndices[ni] !== -1) continue;
    const nm = measured[ni];
    const bboxCandidates = unmatchedOldIndices.filter((oi) =>
      areBoundingBoxesIntersecting(existing[oi].boundingBox, nm.metrics.boundingBox, 1e-4)
    );

    let bestOldIdx = -1;
    let bestIoU = 0;

    if (bboxCandidates.length === 1 && (unmatchedNewCount === 1 || unmatchedOldIndices.length === 1)) {
      bestOldIdx = bboxCandidates[0];
    } else if (unmatchedNewCount === 1 && bboxCandidates.length > 1) {
      // 多進一出合併為單一新實體：直接以體積最大之候選作為主鍵，不需跑昂貴 Common
      bestOldIdx = bboxCandidates.reduce((best, oi) =>
        existing[oi].volume > existing[best].volume ? oi : best
      );
    } else if (bboxCandidates.length > 1 && unmatchedNewCount > 1) {
      for (const oi of bboxCandidates) {
        const oldRec = existing[oi];
        const interVol = measureCommonOverlapVolume(oc, oldRec.solid, nm.shape);
        const unionVol = oldRec.volume + nm.metrics.volume - interVol;
        const iou = unionVol > 1e-9 ? interVol / unionVol : 0;
        if (iou > bestIoU && iou > 1e-4) {
          bestIoU = iou;
          bestOldIdx = oi;
        }
      }
    }

    // 質心最近距離降級（限定未被配對的舊紀錄）
    if (bestOldIdx === -1) {
      let bestDist = Infinity;
      for (const oi of unmatchedOldIndices) {
        if (oldToNewIndices.has(oi)) continue;
        const c = existing[oi].centroid;
        const d = Math.hypot(
          c.x - nm.metrics.centroid.x,
          c.y - nm.metrics.centroid.y,
          c.z - nm.metrics.centroid.z
        );
        if (d < bestDist) {
          bestDist = d;
          bestOldIdx = oi;
        }
      }
    }

    if (bestOldIdx !== -1) {
      matchedOldIndices[ni] = bestOldIdx;
      const list = oldToNewIndices.get(bestOldIdx) ?? [];
      list.push(ni);
      oldToNewIndices.set(bestOldIdx, list);
    }
  }

  // 構建新的紀錄清單（全部先深拷貝好，再取代 Registry 內舊紀錄）
  const nextRecords: SolidIdentityRecord[] = [];
  const nextKeys = new Set<string>();
  const pendingAbsorptions: Array<{ absorbed: string; host: string }> = [];

  for (let ni = 0; ni < measured.length; ni++) {
    const nm = measured[ni];
    const oi = matchedOldIndices[ni];
    let solidKey: string;
    let name: string;

    if (oi !== -1) {
      const oldRec = existing[oi];
      const siblings = oldToNewIndices.get(oi) ?? [ni];
      if (siblings.length === 1) {
        solidKey = oldRec.solidKey;
        name = oldRec.name;
      } else {
        const subIdx = siblings.indexOf(ni);
        solidKey = `${oldRec.solidKey}#${subIdx}`;
        name = `${oldRec.name}#${subIdx}`;
      }
    } else {
      const baseKey = featureId;
      solidKey = nextKeys.has(baseKey) ? `${baseKey}#${ni}` : baseKey;
      name = nextKeys.has(baseKey) ? `${featureName}#${ni}` : featureName;
    }

    while (nextKeys.has(solidKey)) {
      solidKey = `${solidKey}_${ni}`;
    }
    nextKeys.add(solidKey);

    nextRecords.push({
      solidKey,
      sourceFeatureId: featureId,
      name,
      solid: deepCopySolid(oc, nm.shape, scope),
      volume: nm.metrics.volume,
      centroid: nm.metrics.centroid,
      boundingBox: nm.metrics.boundingBox,
    });
  }

  // 若為單一新實體且多個舊實體皆對齊至同一鍵或僅 1 個新實體吸收多個舊實體，登記吸收關係
  if (nextRecords.length === 1 && existing.length > 1) {
    const hostKey = nextRecords[0].solidKey;
    for (const oldRec of existing) {
      if (oldRec.solidKey !== hostKey) {
        pendingAbsorptions.push({ absorbed: oldRec.solidKey, host: hostKey });
      }
    }
  }

  // 清空舊表並寫入新表（preserve previous absorptions + append new）
  for (const oldRec of existing) {
    if (!nextKeys.has(oldRec.solidKey)) {
      registry.deleteSolid(bodyId, oldRec.solidKey);
    }
  }
  for (const rec of nextRecords) {
    registry.setSolid(bodyId, rec);
  }
  for (const abs of pendingAbsorptions) {
    registry.recordAbsorption(bodyId, abs.absorbed, abs.host);
  }
}

function areShapesTouching(
  oc: OpenCascadeInstance,
  solidA: TopoDS_Shape,
  bboxA: BoundingBox3D,
  shapeB: TopoDS_Shape,
  bboxB: BoundingBox3D,
  tol = 1e-4
): boolean {
  if (!areBoundingBoxesIntersecting(bboxA, bboxB, tol)) {
    return false;
  }

  if (
    typeof oc.BRepExtrema_DistShapeShape_2 === 'function' &&
    oc.Extrema_ExtFlag &&
    oc.Extrema_ExtAlgo
  ) {
    const innerScope = new OCCTScope();
    try {
      const subShapes = extractSolidsFromShape(oc, shapeB, innerScope);
      const targets = subShapes.length > 0 ? subShapes : [shapeB];
      for (const sub of targets) {
        const dss = innerScope.track(
          new oc.BRepExtrema_DistShapeShape_2(
            solidA,
            sub,
            oc.Extrema_ExtFlag.Extrema_ExtFlag_MINMAX,
            oc.Extrema_ExtAlgo.Extrema_ExtAlgo_Grad
          )
        );
        if (dss.IsDone() && dss.Value() <= tol) {
          return true;
        }
      }
      return false;
    } catch {
      // 若極值計算例外則保留 AABB 重疊判定結果
    } finally {
      innerScope.dispose();
    }
  }
  return true;
}

/**
 * 解析特徵作用目標與未受影響實體集合：
 * - ALL_BODIES：全體納入 targeted
 * - AUTO_SELECTED：AABB 重疊預檢 + BRepExtrema_DistShapeShape_2 距離 <= 1e-4 mm 精確接觸判定
 * - SELECTED_BODIES：先查 resolveAbsorbedKey；若目標鍵不存在，必須明確 throw Error（禁止靜默回退全域！）
 */
export function resolveFeatureScope(
  oc: OpenCascadeInstance,
  bodyId: string,
  operation: 'FUSE' | 'CUT',
  toolShape: TopoDS_Shape,
  scopeConfig: FeatureScopeConfig | undefined,
  registry: SolidIdentityRegistry,
  scope: OCCTScope
): ResolvedFeatureScope {
  const effectiveMode: FeatureScopeMode =
    scopeConfig?.scopeMode ?? (operation === 'FUSE' ? 'AUTO_SELECTED' : 'ALL_BODIES');

  const allRecords = registry.getBodySolids(bodyId);

  if (effectiveMode === 'ALL_BODIES') {
    return {
      effectiveMode,
      targeted: allRecords,
      untouched: [],
    };
  }

  if (effectiveMode === 'SELECTED_BODIES') {
    const rawKeys = scopeConfig?.targetSolidKeys ?? [];
    if (rawKeys.length === 0) {
      throw new Error(
        `特徵範圍錯誤 (SELECTED_BODIES)：targetSolidKeys 為空，無法決定目標實體`
      );
    }

    const resolvedKeys: string[] = [];
    const seen = new Set<string>();
    let anyRedirected = false;

    for (const rawKey of rawKeys) {
      const resolvedKey = registry.resolveAbsorbedKey(bodyId, rawKey);
      if (resolvedKey !== rawKey) {
        anyRedirected = true;
      }
      const record = registry.getSolid(bodyId, resolvedKey);
      if (!record) {
        throw new Error(
          `特徵範圍錯誤 (SELECTED_BODIES)：指定的目標實體 "${rawKey}"` +
            (resolvedKey !== rawKey ? `（已轉址為 "${resolvedKey}"）` : '') +
            ` 不存在或已被抑制／刪除，拒絕靜默回退至全域實體。`
        );
      }
      if (!seen.has(resolvedKey)) {
        seen.add(resolvedKey);
        resolvedKeys.push(resolvedKey);
      }
    }

    const targetSet = new Set(resolvedKeys);
    const targeted: SolidIdentityRecord[] = [];
    const untouched: SolidIdentityRecord[] = [];
    for (const rec of allRecords) {
      if (targetSet.has(rec.solidKey)) {
        targeted.push(rec);
      } else {
        untouched.push(rec);
      }
    }

    return {
      effectiveMode,
      targeted,
      untouched,
      ...(anyRedirected ? { redirectedTargetKeys: resolvedKeys } : {}),
    };
  }

  // AUTO_SELECTED：AABB 重疊預檢 + BRepExtrema_DistShapeShape_2 精確接觸判定
  const toolMetrics = computeSolidGeometryMetrics(oc, toolShape, scope);
  const targeted: SolidIdentityRecord[] = [];
  const untouched: SolidIdentityRecord[] = [];

  for (const rec of allRecords) {
    if (areShapesTouching(oc, rec.solid, rec.boundingBox, toolShape, toolMetrics.boundingBox, 1e-4)) {
      targeted.push(rec);
    } else {
      untouched.push(rec);
    }
  }

  return {
    effectiveMode,
    targeted,
    untouched,
  };
}
