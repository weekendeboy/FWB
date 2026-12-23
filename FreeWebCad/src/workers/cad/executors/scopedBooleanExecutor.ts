/**
 * File: FreeWebCad/src/workers/cad/executors/scopedBooleanExecutor.ts
 */

import { Vector3D } from '../../../types/math';
import {
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../types/occ';
import {
  FeatureNode,
  FeatureScopeConfig,
  BooleanFeature,
  isSolidFeature,
} from '../../../types/features';
import { OCCTScope, isDeletableDeleted } from '../OCCTScope';
import {
  FeatureToolItem,
  cloneShape,
  combineShapesIntoCompound,
} from '../operations/makeTransform';
import {
  batchBooleanShapes,
  classifySingleBooleanOutcome,
  executeClassifiedBooleanOp,
  extractSolidsFromShape,
} from '../operations/booleanOps';
import { getActiveImmutableSolidMetricsCache } from '../operations/booleanOps/booleanTypesAndConfig';
import { validateGeometry } from '../operations/geometryValidation';
import {
  SolidIdentityRegistry,
  SolidIdentityRecord,
  executeScopedBoolean,
  registerStandaloneSolids,
  syncRegistryFromCompoundFallback,
} from '../solidScopeEngine';
import { isKernelProfilerEnabled, profileProcedure, recordCacheEvent } from '../profiler';

export function computeSolidMassAndCentroid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): { mass: number; centroid: Vector3D } | null {
  if (!oc.BRepGProp || typeof oc.BRepGProp.VolumeProperties_1 !== 'function') {
    return null;
  }
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  const mass = props.Mass();
  const com = scope.track(props.CentreOfMass());
  return {
    mass,
    centroid: { x: com.X(), y: com.Y(), z: com.Z() },
  };
}


const SOLID_MASS_HASH_BOUND = 1_048_573;

export interface SolidMassInfo {
  mass: number;
  centroid: Vector3D;
}

/**
 * Per-operation memoization cache for solid volume & centroid lookups.
 * Caller owns the OCCTScope lifetime covering all cached TopoDS_Shape references.
 */
export class SolidMassCache {
  private buckets = new Map<number, Array<{ shape: TopoDS_Shape; info: SolidMassInfo | null }>>();

  public getCached(shape: TopoDS_Shape): SolidMassInfo | null | undefined {
    if (!shape || isDeletableDeleted(shape) || shape.IsNull()) {
      return undefined;
    }
    const hash =
      typeof shape.HashCode === 'function' ? shape.HashCode(SOLID_MASS_HASH_BOUND) : 0;
    const bucket = this.buckets.get(hash);
    if (bucket) {
      for (const entry of bucket) {
        if (isDeletableDeleted(entry.shape)) {
          continue;
        }
        const match =
          entry.shape === shape ||
          (typeof entry.shape.IsEqual === 'function'
            ? entry.shape.IsEqual(shape)
            : typeof entry.shape.IsSame === 'function'
              ? entry.shape.IsSame(shape)
              : false);
        if (match) {
          return entry.info;
        }
      }
    }
    const activeCached = getActiveImmutableSolidMetricsCache()?.get(shape);
    if (activeCached && activeCached.signedVolume !== undefined && activeCached.centroid) {
      return {
        mass: activeCached.signedVolume,
        centroid: {
          x: activeCached.centroid.x,
          y: activeCached.centroid.y,
          z: activeCached.centroid.z,
        },
      };
    }
    return undefined;
  }

  public getOrCompute(
    oc: OpenCascadeInstance,
    shape: TopoDS_Shape,
    scope: OCCTScope
  ): SolidMassInfo | null {
    const hash =
      typeof shape.HashCode === 'function' ? shape.HashCode(SOLID_MASS_HASH_BOUND) : 0;
    let bucket = this.buckets.get(hash);
    if (bucket) {
      for (const entry of bucket) {
        if (isDeletableDeleted(entry.shape)) {
          continue;
        }
        const match =
          entry.shape === shape ||
          (typeof entry.shape.IsEqual === 'function'
            ? entry.shape.IsEqual(shape)
            : typeof entry.shape.IsSame === 'function'
              ? entry.shape.IsSame(shape)
              : false);
        if (match) {
          if (isKernelProfilerEnabled()) {
            recordCacheEvent('solidMassCache', true);
          }
          return entry.info;
        }
      }
    }
    const activeCache = getActiveImmutableSolidMetricsCache();
    const activeCached = activeCache?.get(shape);
    if (activeCached && activeCached.signedVolume !== undefined && activeCached.centroid) {
      if (isKernelProfilerEnabled()) {
        recordCacheEvent('solidMassCache', true);
      }
      const info: SolidMassInfo = {
        mass: activeCached.signedVolume,
        centroid: {
          x: activeCached.centroid.x,
          y: activeCached.centroid.y,
          z: activeCached.centroid.z,
        },
      };
      if (!bucket) {
        bucket = [];
        this.buckets.set(hash, bucket);
      }
      bucket.push({ shape, info });
      return info;
    }
    if (isKernelProfilerEnabled()) {
      recordCacheEvent('solidMassCache', false);
    }
    const info = computeSolidMassAndCentroid(oc, shape, scope);
    if (info && Number.isFinite(info.mass) && activeCache) {
      activeCache.set(oc, shape, {
        signedVolume: info.mass,
        volume: Math.abs(info.mass),
        centroid: info.centroid,
      });
    }
    if (!bucket) {
      bucket = [];
      this.buckets.set(hash, bucket);
    }
    bucket.push({ shape, info });
    return info;
  }
}

export function areSolidsMatching(
  oc: OpenCascadeInstance,
  a: TopoDS_Shape,
  b: TopoDS_Shape,
  scope: OCCTScope,
  massCache?: SolidMassCache
): boolean {
  if (a === b) return true;
  if (typeof a.IsSame === 'function' && a.IsSame(b)) return true;

  const infoA = massCache
    ? massCache.getOrCompute(oc, a, scope)
    : computeSolidMassAndCentroid(oc, a, scope);
  const infoB = massCache
    ? massCache.getOrCompute(oc, b, scope)
    : computeSolidMassAndCentroid(oc, b, scope);
  if (!infoA || !infoB) return false;

  const maxMass = Math.max(1e-6, Math.abs(infoA.mass), Math.abs(infoB.mass));
  const relMassDiff = Math.abs(infoA.mass - infoB.mass) / maxMass;
  const dist = Math.hypot(
    infoA.centroid.x - infoB.centroid.x,
    infoA.centroid.y - infoB.centroid.y,
    infoA.centroid.z - infoB.centroid.z
  );
  return relMassDiff < 1e-3 && dist < 1e-2;
}

/**
 * 解析特定特徵所產生之獨立 Solid 本體清單（排除其上游已存在的 Compound 分身）
 */

export function resolveFeatureStandaloneSolids(
  oc: OpenCascadeInstance,
  featureId: string,
  allFeatures: FeatureNode[],
  getShape: (id: string) => TopoDS_Shape | undefined,
  getFeatureTool: (id: string) => FeatureToolItem | undefined,
  scope: OCCTScope,
  massCache?: SolidMassCache
): TopoDS_Shape[] {
  const tool = getFeatureTool(featureId);
  if (tool && tool.op === 'FUSE' && tool.shape && !tool.shape.IsNull()) {
    const toolSolids = extractSolidsFromShape(oc, tool.shape, scope);
    if (toolSolids.length > 0) {
      return toolSolids;
    }
  }

  const regShape = getShape(featureId);
  if (!regShape || regShape.IsNull()) {
    return [];
  }

  const regSolids = extractSolidsFromShape(oc, regShape, scope);
  if (regSolids.length <= 1) {
    return regSolids;
  }

  // 若 regShape 是 mergeSolids=false 累積之 Compound，比對前一個實體特徵以剝離出該特徵新增的 Solid
  const featIdx = allFeatures.findIndex((f) => f.id === featureId);
  if (featIdx > 0) {
    for (let i = featIdx - 1; i >= 0; i--) {
      const prev = allFeatures[i];
      if (!prev.isSuppressed && isSolidFeature(prev)) {
        const prevShape = getShape(prev.id);
        if (prevShape && !prevShape.IsNull()) {
          const prevSolids = extractSolidsFromShape(oc, prevShape, scope);
          const addedSolids = regSolids.filter(
            (s) => !prevSolids.some((ps) => areSolidsMatching(oc, s, ps, scope, massCache))
          );
          if (addedSolids.length > 0) {
            const feat = allFeatures[featIdx];
            const isUnmergedPattern =
              (feat.type === 'CIRCULAR_PATTERN' ||
                feat.type === 'LINEAR_PATTERN' ||
                feat.type === 'MIRRORED') &&
              feat.mergeSolids === false &&
              Array.isArray(feat.sourceFeatureIds) &&
              feat.sourceFeatureIds.length > 0;
            if (!isUnmergedPattern) {
              return addedSolids;
            }
            const combined: TopoDS_Shape[] = [...addedSolids];
            for (const srcId of feat.sourceFeatureIds) {
              const srcTool = getFeatureTool(srcId);
              if (!srcTool || srcTool.op !== 'FUSE' || !srcTool.shape || srcTool.shape.IsNull()) {
                continue;
              }
              const srcSolids = extractSolidsFromShape(oc, srcTool.shape, scope);
              for (const rs of regSolids) {
                if (
                  srcSolids.some((ss) => areSolidsMatching(oc, rs, ss, scope, massCache)) &&
                  !combined.some((cs) => areSolidsMatching(oc, rs, cs, scope, massCache))
                ) {
                  combined.push(rs);
                }
              }
            }
            return combined;
          }
        }
        break;
      }
    }
  }

  return regSolids;
}

/**
 * 執行多實體 BOOLEAN 特徵（供 dagFeatureExecutor 與 cad.worker 預覽共用）
 * 自動從累積 Compound 中分離基底本體、消費之工具本體與未參與之獨立本體，
 * 確保工具本體做完布林後不會殘留重複分身。
 */
export function executeMultiBodyBooleanFeature(
  oc: OpenCascadeInstance,
  bf: BooleanFeature,
  currentSolid: TopoDS_Shape | undefined,
  allFeatures: FeatureNode[],
  getShape: (id: string) => TopoDS_Shape | undefined,
  getFeatureTool: (id: string) => FeatureToolItem | undefined,
  scope: OCCTScope
): TopoDS_Shape {
  if (isKernelProfilerEnabled()) {
    return profileProcedure(
      'executeMultiBodyBooleanFeature',
      'BOOLEAN_PIPELINE',
      'scopedBooleanExecutor',
      () =>
        executeMultiBodyBooleanFeatureImpl(
          oc,
          bf,
          currentSolid,
          allFeatures,
          getShape,
          getFeatureTool,
          scope
        ),
      {
        ...(currentSolid ? { inputShapes: [currentSolid] } : {}),
        params: {
          featureId: bf.id,
          operation: bf.operation,
          toolCount: bf.toolBodyFeatureIds?.length ?? 0,
        },
      }
    );
  }
  return executeMultiBodyBooleanFeatureImpl(
    oc,
    bf,
    currentSolid,
    allFeatures,
    getShape,
    getFeatureTool,
    scope
  );
}

function executeMultiBodyBooleanFeatureImpl(
  oc: OpenCascadeInstance,
  bf: BooleanFeature,
  currentSolid: TopoDS_Shape | undefined,
  allFeatures: FeatureNode[],
  getShape: (id: string) => TopoDS_Shape | undefined,
  getFeatureTool: (id: string) => FeatureToolItem | undefined,
  scope: OCCTScope
): TopoDS_Shape {
  if (!bf.toolBodyFeatureIds || bf.toolBodyFeatureIds.length === 0) {
    throw new Error(`BOOLEAN ${bf.id}: 至少需要指定一個工具實體 (toolBodyFeatureIds)`);
  }

  const massCache = new SolidMassCache();
  const toolSolids: TopoDS_Shape[] = [];
  for (const toolId of bf.toolBodyFeatureIds) {
    if (bf.targetBodyFeatureId && toolId === bf.targetBodyFeatureId) {
      throw new Error(`BOOLEAN ${bf.id}: 基底實體 (${toolId}) 不可同時作為工具實體`);
    }
    const resolved = resolveFeatureStandaloneSolids(
      oc,
      toolId,
      allFeatures,
      getShape,
      getFeatureTool,
      scope,
      massCache
    );
    if (resolved.length === 0) {
      throw new Error(`BOOLEAN ${bf.id}: 找不到工具實體特徵 (${toolId}) 之有效 3D 幾何`);
    }
    for (const s of resolved) {
      if (!toolSolids.some((existing) => areSolidsMatching(oc, existing, s, scope, massCache))) {
        toolSolids.push(s);
      }
    }
  }

  const currentSolids =
    currentSolid && !currentSolid.IsNull()
      ? extractSolidsFromShape(oc, currentSolid, scope)
      : [];

  let targetSolids: TopoDS_Shape[] = [];
  if (bf.targetBodyFeatureId) {
    const explicitTargets = resolveFeatureStandaloneSolids(
      oc,
      bf.targetBodyFeatureId,
      allFeatures,
      getShape,
      getFeatureTool,
      scope,
      massCache
    );
    if (explicitTargets.length === 0) {
      throw new Error(
        `BOOLEAN ${bf.id}: 找不到指定基底實體 (${bf.targetBodyFeatureId}) 之有效 3D 幾何`
      );
    }
    // 優先從 currentSolids 對應最新實體，若無則使用該特徵獨立實體
    const matchedInCurrent = currentSolids.filter((cs) =>
      explicitTargets.some((et) => areSolidsMatching(oc, cs, et, scope, massCache))
    );
    targetSolids = matchedInCurrent.length > 0 ? matchedInCurrent : explicitTargets;
  } else {
    // 預設追蹤當前累積實體或複合體內首個非工具之 Solid
    const nonToolCurrent = currentSolids.filter(
      (cs) => !toolSolids.some((ts) => areSolidsMatching(oc, cs, ts, scope, massCache))
    );
    if (nonToolCurrent.length > 0) {
      targetSolids = [nonToolCurrent[0]];
    } else if (currentSolids.length > 0) {
      targetSolids = [currentSolids[0]];
    } else {
      throw new Error(`BOOLEAN ${bf.id}: 找不到可用的基底主體 (Base Solid)`);
    }
  }

  // 記錄 currentSolids 中既非 target 亦非 tool 的未參與獨立實體，於布林完成後保留
  const uninvolvedSolids = currentSolids.filter(
    (cs) =>
      !targetSolids.some((t) => areSolidsMatching(oc, cs, t, scope, massCache)) &&
      !toolSolids.some((ts) => areSolidsMatching(oc, cs, ts, scope, massCache))
  );

  const targetBaseShape =
    targetSolids.length === 1
      ? targetSolids[0]
      : scope.track(combineShapesIntoCompound(oc, targetSolids, scope));

  const simplify = bf.simplifyResult !== false;
  let boolOut: TopoDS_Shape;

  if (toolSolids.length === 1) {
    const knownBaseInfo =
      targetSolids.length === 1 ? massCache.getCached(targetBaseShape) : undefined;
    const knownToolInfo = massCache.getCached(toolSolids[0]);
    const report = executeClassifiedBooleanOp(
      oc,
      bf.operation,
      targetBaseShape,
      toolSolids[0],
      scope,
      {
        simplify,
        forbidCrossSolidContact: true,
        allowFullCut: false,
        ...(knownBaseInfo && Number.isFinite(knownBaseInfo.mass)
          ? { knownBaseVolume: Math.abs(knownBaseInfo.mass) }
          : {}),
        ...(knownToolInfo && Number.isFinite(knownToolInfo.mass)
          ? { knownToolVolume: Math.abs(knownToolInfo.mass) }
          : {}),
      }
    );

    if (bf.operation === 'COMMON') {
      if (report.status !== 'VALID_CHANGE' || !report.shape || report.shape.IsNull()) {
        if (report.shape) {
          scope.track(report.shape);
        }
        throw new Error(`BOOLEAN COMMON (${bf.id}) 失敗 [${report.status}]：${report.reason}`);
      }
      boolOut = report.shape;
    } else if (bf.operation === 'FUSE') {
      if (report.status !== 'VALID_CHANGE' || !report.shape || report.shape.IsNull()) {
        if (report.shape) {
          scope.track(report.shape);
        }
        throw new Error(`BOOLEAN FUSE (${bf.id}) 失敗 [${report.status}]：${report.reason}`);
      }
      boolOut = report.shape;
    } else {
      // CUT：接受 VALID_CHANGE；證實無交集 (PROVEN_NO_INTERSECTION) 保留原目標不誤刪；
      // INDETERMINATE / EXPECTED_CUT_NO_VOLUME_LOSS / INVALID 一律拒絕提交
      if (
        (report.status !== 'VALID_CHANGE' && report.status !== 'PROVEN_NO_INTERSECTION') ||
        !report.shape ||
        report.shape.IsNull()
      ) {
        if (report.shape) {
          scope.track(report.shape);
        }
        throw new Error(`BOOLEAN CUT (${bf.id}) 失敗 [${report.status}]：${report.reason}`);
      }
      boolOut = report.shape;
    }
  } else {
    const batchRes = batchBooleanShapes(
      oc,
      targetBaseShape,
      toolSolids,
      bf.operation,
      simplify,
      scope,
      { useBatch: true }
    );
    boolOut = batchRes.shape;
  }

  if (uninvolvedSolids.length > 0) {
    scope.track(boolOut);
    return combineShapesIntoCompound(oc, [boolOut, ...uninvolvedSolids], scope);
  }

  return boolOut;
}

interface SelectedScopeResolution {
  targeted: SolidIdentityRecord[];
  untouched: SolidIdentityRecord[];
  redirectedTargetKeys?: string[];
}

export function resolveSelectedScopeTargets(
  bodyId: string,
  featureId: string,
  scopeConfig: FeatureScopeConfig,
  solidRegistry: SolidIdentityRegistry
): SelectedScopeResolution {
  const allRecords = solidRegistry.getBodySolids(bodyId);
  const rawKeys = scopeConfig.targetSolidKeys ?? [];
  if (rawKeys.length === 0) {
    throw new Error(
      `特徵 ${featureId} 設定 SELECTED_BODIES，但 targetSolidKeys 為空，無法靜默回退全域實體`
    );
  }

  const resolvedKeys: string[] = [];
  let anyRedirected = false;
  for (const rawKey of rawKeys) {
    const resolvedKey = solidRegistry.resolveAbsorbedKey(bodyId, rawKey);
    if (resolvedKey !== rawKey) anyRedirected = true;
    if (!solidRegistry.getSolid(bodyId, resolvedKey)) {
      throw new Error(
        `特徵 ${featureId} 指定之目標實體「${rawKey}」（轉址後「${resolvedKey}」）不存在或已被上游抑制/刪除`
      );
    }
    if (!resolvedKeys.includes(resolvedKey)) {
      resolvedKeys.push(resolvedKey);
    }
  }

  const targetSet = new Set(resolvedKeys);
  const targeted: SolidIdentityRecord[] = [];
  const untouched: SolidIdentityRecord[] = [];
  for (const rec of allRecords) {
    if (targetSet.has(rec.solidKey)) targeted.push(rec);
    else untouched.push(rec);
  }

  return {
    targeted,
    untouched,
    ...(anyRedirected ? { redirectedTargetKeys: resolvedKeys } : {}),
  };
}

/**
 * 當單一本體內僅有 <= 1 個實體且 scopeMode 為未指定、ALL_BODIES 或 AUTO_SELECTED 時，
 * 直接走原生 fuseShapes / cutShapes 並保留原始 B-Rep 拓撲與圓柱縫線方位，避免不必要之 deepCopySolid 擾動。
 */

export function canBypassScopedBooleanForSingleSolid(
  scopeConfig: FeatureScopeConfig | undefined,
  solidRegistry: SolidIdentityRegistry,
  bodyId: string
): boolean {
  if (solidRegistry.getBodySolids(bodyId).length > 1) {
    return false;
  }
  const mode = scopeConfig?.scopeMode;
  return mode === undefined || mode === 'ALL_BODIES' || mode === 'AUTO_SELECTED';
}

function validateSolidShapeOrThrow(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  operation: 'FUSE' | 'CUT',
  featureId: string,
  label: string
): void {
  const checkScope = new OCCTScope();
  try {
    const val = validateGeometry(oc, shape, checkScope, {
      expectedKind: 'MULTI_SOLID',
      operation,
      allowEmpty: false,
      forbidCrossSolidContact: true,
      allowMultipleShellsPerSolid: true,
    });
    if (!val.valid) {
      throw new Error(
        `${label} (${featureId}) 幾何驗證失敗：${val.reasons.join(', ') || 'INVALID'}`
      );
    }
  } finally {
    checkScope.dispose();
  }
}

function executeVerifiedSingleSolidBoolean(
  oc: OpenCascadeInstance,
  operation: 'FUSE' | 'CUT',
  baseSolid: TopoDS_Shape,
  toolShape: TopoDS_Shape,
  featureId: string,
  scope: OCCTScope,
  cutShapeFn?: (
    oc: OpenCascadeInstance,
    baseShape: TopoDS_Shape,
    toolShape: TopoDS_Shape,
    scope: OCCTScope
  ) => TopoDS_Shape
): TopoDS_Shape {
  if (operation === 'CUT') {
    if (cutShapeFn) {
      const rawCut = cutShapeFn(oc, baseSolid, toolShape, scope);
      const report = classifySingleBooleanOutcome(oc, 'CUT', baseSolid, toolShape, rawCut, scope, {
        allowFullCut: false,
        forbidCrossSolidContact: true,
      });
      if (
        (report.status !== 'VALID_CHANGE' && report.status !== 'PROVEN_NO_INTERSECTION') ||
        !rawCut ||
        rawCut.IsNull() ||
        extractSolidsFromShape(oc, rawCut, scope).length === 0
      ) {
        if (rawCut) {
          scope.track(rawCut);
        }
        throw new Error(`特徵 ${featureId} 除料失敗 [${report.status}]：${report.reason}`);
      }
      return rawCut;
    }

    const report = executeClassifiedBooleanOp(oc, 'CUT', baseSolid, toolShape, scope, {
      simplify: true,
      allowFullCut: false,
      forbidCrossSolidContact: true,
    });
    if (
      (report.status !== 'VALID_CHANGE' && report.status !== 'PROVEN_NO_INTERSECTION') ||
      !report.shape ||
      report.shape.IsNull()
    ) {
      if (report.shape) {
        scope.track(report.shape);
      }
      throw new Error(`特徵 ${featureId} 除料失敗 [${report.status}]：${report.reason}`);
    }
    return report.shape;
  }

  const report = executeClassifiedBooleanOp(oc, 'FUSE', baseSolid, toolShape, scope, {
    simplify: true,
    forbidCrossSolidContact: true,
  });
  if (report.status !== 'VALID_CHANGE' || !report.shape || report.shape.IsNull()) {
    if (report.shape) {
      scope.track(report.shape);
    }
    throw new Error(`特徵 ${featureId} 融合失敗 [${report.status}]：${report.reason}`);
  }
  return report.shape;
}

/**
 * 通用增減料特徵作用域執行器（統一接管 solidRegistry 註冊、局部布林、獨立本體登記與吸收轉址回報）
 * 回傳之 resultSolid 一律為 untracked，供直接存入 ShapeRegistry。
 */

export function applyScopedSolidBoolean(params: {
  oc: OpenCascadeInstance;
  featureId: string;
  featureName: string;
  operation: 'FUSE' | 'CUT';
  toolShape: TopoDS_Shape;
  currentSolid: TopoDS_Shape | undefined;
  mergeSolids?: boolean;
  scopeConfig?: FeatureScopeConfig;
  bodyId?: string;
  solidRegistry?: SolidIdentityRegistry;
  scope: OCCTScope;
  allowFullCutRemoval?: boolean;
  cutShapeFn?: (
    oc: OpenCascadeInstance,
    baseShape: TopoDS_Shape,
    toolShape: TopoDS_Shape,
    scope: OCCTScope
  ) => TopoDS_Shape;
}): { resultSolid: TopoDS_Shape; redirectedTargetKeys?: string[] } {
  const {
    oc,
    featureId,
    featureName,
    operation,
    toolShape,
    currentSolid,
    mergeSolids = true,
    scopeConfig,
    bodyId,
    solidRegistry,
    scope,
    allowFullCutRemoval,
    cutShapeFn,
  } = params;

  if (solidRegistry && bodyId) {
    if (!currentSolid || currentSolid.IsNull()) {
      if (operation === 'CUT') {
        throw new Error(`特徵 ${featureId}: No base solid to cut from`);
      }
      validateSolidShapeOrThrow(oc, toolShape, 'FUSE', featureId, '獨立增料工具');
      registerStandaloneSolids(oc, bodyId, featureId, featureName, toolShape, solidRegistry, scope);
      return { resultSolid: cloneShape(oc, toolShape, scope) };
    }

    if (operation === 'FUSE' && mergeSolids === false) {
      validateSolidShapeOrThrow(oc, toolShape, 'FUSE', featureId, '獨立增料工具');
      const combined = combineShapesIntoCompound(oc, [currentSolid, toolShape], scope);
      registerStandaloneSolids(oc, bodyId, featureId, featureName, toolShape, solidRegistry, scope);
      return { resultSolid: combined };
    }

    if (!canBypassScopedBooleanForSingleSolid(scopeConfig, solidRegistry, bodyId)) {
      const scopedRes = executeScopedBoolean({
        oc,
        bodyId,
        featureId,
        featureName,
        operation,
        toolShape,
        scopeConfig,
        registry: solidRegistry,
        scope,
        allowFullCutRemoval,
        cutShapeFn,
      });
      return {
        resultSolid: scopedRes.resultShape,
        redirectedTargetKeys: scopedRes.redirectedTargetKeys,
      };
    }

    const resultSolid = executeVerifiedSingleSolidBoolean(
      oc,
      operation,
      currentSolid,
      toolShape,
      featureId,
      scope,
      cutShapeFn
    );
    syncRegistryFromCompoundFallback(
      oc,
      bodyId,
      featureId,
      featureName,
      resultSolid,
      solidRegistry,
      scope
    );
    return { resultSolid };
  }

  if (operation === 'CUT') {
    if (!currentSolid || currentSolid.IsNull()) {
      throw new Error(`特徵 ${featureId}: No base solid to cut from`);
    }
    return {
      resultSolid: executeVerifiedSingleSolidBoolean(
        oc,
        'CUT',
        currentSolid,
        toolShape,
        featureId,
        scope,
        cutShapeFn
      ),
    };
  }

  if (currentSolid && !currentSolid.IsNull()) {
    if (mergeSolids === false) {
      validateSolidShapeOrThrow(oc, toolShape, 'FUSE', featureId, '獨立增料工具');
      return { resultSolid: combineShapesIntoCompound(oc, [currentSolid, toolShape], scope) };
    }
    return {
      resultSolid: executeVerifiedSingleSolidBoolean(
        oc,
        'FUSE',
        currentSolid,
        toolShape,
        featureId,
        scope
      ),
    };
  }
  validateSolidShapeOrThrow(oc, toolShape, 'FUSE', featureId, '獨立增料工具');
  return { resultSolid: cloneShape(oc, toolShape, scope) };
}
