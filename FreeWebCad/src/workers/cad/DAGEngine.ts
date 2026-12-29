/**
 * 參數化特徵樹有向無環圖 (DAG) 重算執行引擎
 * File: FreeWebCad/src/workers/cad/DAGEngine.ts
 *
 * 嚴格遵守 GEMINI.md 五大鐵律：
 * 1. 隔離於背景 CAD Worker 執行緒運算，UI 主執行緒零重度運算。
 * 2. 嚴格使用 OCCTScope RAII 管理所有臨時 C++ 實例，形體覆寫/清空時明確呼叫 .delete()。
 * 3. 嚴格模式，零 any。
 * 4. 增量重算快取 (Fingerprint) 與 Rollback 回溯棒切片，杜絕無效全樹重算。
 * 5. TNP 拓撲修復閉環與單特徵例外容錯 (P13-BOUND-03)。
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../types/occ';
import { DocumentTree } from '../../types/document';
import {
  FeatureNode,
  SolidCatalogEntry,
  SketchFeature,
  ThickSolidFeature,
  DatumPlaneFeature,
  DatumLineFeature,
  DatumPointFeature,
  CoordinateSystemFeature,
  isSolidFeature,
} from '../../types/features';
import {
  SketchPlaneDefinition,
} from '../../utils/sketchPlaneMath';
import { getDefaultDatumPlanes } from '../../utils/datumPlanes';
import {
  DAGRecomputeMetadata,
  DAGRepairedFeatureUpdate,
  DAGFeatureStatus,
  TransferableMeshPayload,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
  ShellSandboxInputPayload,
  ShellSandboxFailureReason,
  ShellTransferFaceAnchor,
  ShellTransferSolidAnchor,
  ShellTransferThicknessOverride,
  StlExportOptions,
} from '../../types/worker-rpc';
import { getCoordSystemAxesFromPlacement } from './operations/makeDatum';
import { ShapeRegistry } from './ShapeRegistry';
import { FeatureToolRegistry } from './featureToolRegistry';
import { OCCTScope, isDeletableDeleted, safeDeleteWasmObject } from './OCCTScope';
import {
  SolidIdentityRegistry,
  exportSingleSolidSTEP,
  exportSingleSolidSTL,
  syncRegistryFromCompoundFallback,
} from './solidScopeEngine';
import {
  ensureCompoundConstructors,
  FeatureToolItem,
} from './operations/makeTransform';
import {
  getPersistentImmutableSolidMetrics,
  runWithImmutableSolidMetricsCache,
} from './operations/booleanOps/booleanTypesAndConfig';
import {
  extractPlaneFromSolidFace,
  extractEdgeAxisFromSolid,
  extractAxisFromSubShapeRef,
  resolveDirectionFromRef,
  resolveCircularPatternAxis,
  RevolutionAxis,
} from './dagReferenceResolver';
import {
  buildDependencyGraph,
  computeFingerprint,
  DAGDependencyGraph,
} from './dagFingerprint';
import { collectDownstreamSubtree } from './dagDependencyGraph';
import { computeFingerprintWithRepair } from './dagFeatureHasher';
import { executeFeature, FeatureExecutionResult } from './dagFeatureExecutor';
import {
  EvolutionHistorySession,
  FeatureTopoEvolution,
  EvolutionForwardTrace,
  EvolutionBackwardOrigin,
  recordBuilderEvolution,
  requireMatchingSubShape,
  runWithEvolutionHistorySession,
  runWithFeatureEvolutionContext,
  queryEvolutionForward,
  queryEvolutionBackward,
} from './TNPEngine';
import { beginEvolutionTransaction } from './tnpEvolutionHistory';
import {
  encodeShapeForSandboxTransfer,
  extractShellFaceAnchor,
  extractShellSolidAnchor,
} from './operations/thickSolid/shellBinTransfer';
import { buildSubShapeIndex, getSubShape } from './operations/tesselate';
import {
  getKernelProfiler,
  getOrAssignShapeIdentity,
  installOCCTProfilerHooks,
  isKernelProfilerEnabled,
  profileFeature,
  profileProcedure,
  recordCacheEvent,
  recordFeatureDependency,
} from './profiler';

export {
  extractPlaneFromSolidFace,
  extractEdgeAxisFromSolid,
  extractAxisFromSubShapeRef,
  resolveDirectionFromRef,
  resolveCircularPatternAxis,
  buildDependencyGraph,
  computeFingerprint,
  type RevolutionAxis,
  type DAGDependencyGraph,
};

export interface DAGExecutionStats {
  totalFeatures: number;
  evaluatedFeatures: number;
  recomputedCount: number;
  cacheHitCount: number;
  skippedSuppressedCount: number;
  meshCacheHitCount?: number;
  auxMeshCacheHitCount?: number;
  solidMeshCacheHitCount?: number;
  cleanedHistoryShapesCount?: number;
}

import {
  type TipMeshCacheEntry,
  type AuxMeshCacheEntry,
  type SolidMeshCacheEntry,
  datumPlaneFeatureToSketchPlane,
  replayCachedSolidBloodline,
  tesselateBodyOutputs,
  cleanInactiveHistoryTriangulations,
  buildUpstreamRefFingerprint,
} from './dagMeshAndHistoryHelpers';
export { datumPlaneFeatureToSketchPlane };

const SELF_MANAGED_SCOPE_FEATURES = new Set<string>([
  'PAD',
  'POCKET',
  'HOLE',
  'REVOLVE',
  'GROOVE',
  'SWEEP',
  'LOFT',
  'RIB',
  'LINEAR_PATTERN',
  'CIRCULAR_PATTERN',
  'MIRRORED',
]);

function hasSuppressedExplicitRef(
  feat: FeatureNode,
  featureById: Map<string, FeatureNode>
): boolean {
  const isSuppressedId = (id?: string): boolean =>
    Boolean(id && featureById.get(id)?.isSuppressed);
  const hasSuppressedRefList = (refs?: ReadonlyArray<{ sourceFeatureId?: string }>): boolean =>
    Boolean(refs?.some((r) => isSuppressedId(r.sourceFeatureId)));

  if (feat.type === 'CHAMFER' || feat.type === 'FILLET') {
    return hasSuppressedRefList(feat.targetEdges);
  }
  if (feat.type === 'THICK_SOLID') {
    return hasSuppressedRefList(feat.openingFaces);
  }
  if (feat.type === 'DRAFT') {
    return hasSuppressedRefList(feat.targetFaces);
  }
  if (feat.type === 'SKETCH') {
    return (
      isSuppressedId(feat.supportFaceRef?.sourceFeatureId) ||
      isSuppressedId(feat.supportPlaneId)
    );
  }
  return false;
}

import {
  isGlobalShellSandboxEnforced,
  setGlobalShellSandboxEnforced,
} from './shellSandboxGuard';
export { isGlobalShellSandboxEnforced, setGlobalShellSandboxEnforced };

const SNAPSHOT_NUMERIC_EPS = 1e-9;
const SNAPSHOT_ERROR_STATUSES = new Set<string>(['AMBIGUOUS', 'MISSING', 'DELETED', 'DANGLING']);
const TRACKED_REF_FIELDS: ReadonlyArray<string> = [
  'supportFaceRef',
  'plane',
  'referenceFace',
  'placement',
  'origin',
  'direction',
  'position',
  'xDir',
  'yDir',
  'zDir',
  'targetEdges',
  'variableSpecs',
  'openingFaces',
  'faceThicknessOverrides',
  'mirrorPlaneRef',
  'basePlaneOrFaceRef',
  'targetFaces',
  'partingEdges',
  'pullDirectionRef',
  'neutralPlaneRef',
  'refFaceSubShapeRef',
  'targetSurfaceRef',
  'boundaries',
  'boundaryRefs',
  'guideEdges',
  'sourceEdgeRefs',
  'directionRef',
  'profileEdgeRefs',
  'pathEdgeRefs',
  'guideCurveRefs',
  'guideCurves',
  'startConstraint',
  'endConstraint',
  'direction1Curves',
  'direction2Curves',
  'setbackVertices',
  'targetSolidKeys',
  'tools',
];

type FeatureRefSnapshot = Record<string, { present: boolean; value: unknown }>;

function cloneJsonValue(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item));
  }
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    if (key === 'persistentFingerprint') continue;
    out[key] = cloneJsonValue(src[key]);
  }
  return out;
}

function snapshotFeatureRefs(feat: FeatureNode): FeatureRefSnapshot {
  const rec = feat as unknown as Record<string, unknown>;
  const snap: FeatureRefSnapshot = {};
  for (const key of TRACKED_REF_FIELDS) {
    if (key in rec) {
      snap[key] = { present: true, value: cloneJsonValue(rec[key]) };
    } else {
      snap[key] = { present: false, value: undefined };
    }
  }
  return snap;
}

function restoreFeatureRefs(feat: FeatureNode, snapshot: FeatureRefSnapshot): void {
  if (Object.isFrozen(feat)) return;
  const rec = feat as unknown as Record<string, unknown>;
  try {
    for (const key of Object.keys(snapshot)) {
      const entry = snapshot[key];
      if (entry.present) {
        rec[key] = cloneJsonValue(entry.value);
      } else if (key in rec) {
        delete rec[key];
      }
    }
  } catch {
    // Safe against non-configurable properties
  }
}

function areRefValuesSubstantivelyEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    return Math.abs(a - b) <= SNAPSHOT_NUMERIC_EPS;
  }
  if (a === null || b === null || a === undefined || b === undefined) {
    return a === b;
  }
  if (typeof a !== 'object' || typeof b !== 'object') {
    return a === b;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!areRefValuesSubstantivelyEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keys = new Set<string>([...Object.keys(objA), ...Object.keys(objB)]);
  for (const key of keys) {
    if (key === 'persistentFingerprint') continue;
    const valA = objA[key];
    const valB = objB[key];
    if (key === 'status') {
      const isErrRecovery =
        typeof valA === 'string' && SNAPSHOT_ERROR_STATUSES.has(valA) && valB === 'MATCHED';
      if (isErrRecovery) return false;
      const isBenignMatchA = valA === undefined || valA === 'MATCHED';
      const isBenignMatchB = valB === undefined || valB === 'MATCHED';
      if (isBenignMatchA && isBenignMatchB) continue;
    }
    if (valA === undefined && valB === undefined) continue;
    if (!areRefValuesSubstantivelyEqual(valA, valB)) return false;
  }
  return true;
}

function hasSubstantiveRepairUpdate(
  snapshot: FeatureRefSnapshot,
  update: DAGRepairedFeatureUpdate
): boolean {
  const updRec = update as unknown as Record<string, unknown>;
  for (const key of Object.keys(updRec)) {
    if (key === 'featureId' || key === 'repairVersion') continue;
    const nextVal = updRec[key];
    if (nextVal === undefined) continue;
    const prevEntry = snapshot[key];
    const prevVal = prevEntry?.present ? prevEntry.value : undefined;
    if (!areRefValuesSubstantivelyEqual(prevVal, nextVal)) {
      return true;
    }
  }
  return false;
}

function resolveEffectiveUpstreamSolidFingerprint(
  feat: FeatureNode,
  upstreamDeps: ReadonlyArray<string>,
  lastSolidId: string | null,
  upstreamSolidFingerprint: string,
  featureFingerprints: ReadonlyMap<string, string>,
  featureById?: ReadonlyMap<string, FeatureNode>
): string {
  if (isSolidFeature(feat)) {
    return upstreamSolidFingerprint;
  }
  if (lastSolidId !== null && upstreamDeps.includes(lastSolidId)) {
    return upstreamSolidFingerprint;
  }
  if (feat.type === 'SKETCH' && feat.supportFaceRef?.sourceFeatureId) {
    if (featureById?.get(feat.supportFaceRef.sourceFeatureId)?.isSuppressed) {
      return '__SUPPRESSED_SUPPORT__';
    }
    return featureFingerprints.get(feat.supportFaceRef.sourceFeatureId) ?? '';
  }
  return '';
}

function resolveTargetSolidAnchorForShell(
  oc: OpenCascadeInstance,
  baseSolid: TopoDS_Shape,
  referencedFaceIndices: number[],
  scope: OCCTScope
): ShellTransferSolidAnchor | undefined {
  const solids: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(
      baseSolid,
      oc.TopAbs_ShapeEnum.TopAbs_SOLID,
      oc.TopAbs_ShapeEnum.TopAbs_SHAPE
    )
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull()) {
      const exists = solids.some((prev) => (prev.IsSame ? prev.IsSame(cur) : prev === cur));
      if (!exists) {
        solids.push(cur);
      }
    }
    exp.Next();
  }

  if (solids.length <= 1) {
    return extractShellSolidAnchor(oc, baseSolid, 0, scope);
  }

  if (referencedFaceIndices.length === 0) {
    return undefined;
  }

  const baseSubIdx = buildSubShapeIndex(oc, baseSolid, scope);
  let matchedSolidIdx: number | null = null;
  for (let sIdx = 0; sIdx < solids.length; sIdx++) {
    const solidSubIdx = buildSubShapeIndex(oc, solids[sIdx], scope);
    let ownsAny = false;
    let ownsAll = true;
    for (const fIdx of referencedFaceIndices) {
      const faceShape = getSubShape(oc, baseSubIdx, 'FACE', fIdx);
      const owned = solidSubIdx.faces.some((sf) =>
        sf.IsSame ? sf.IsSame(faceShape) : sf === faceShape
      );
      if (owned) ownsAny = true;
      else ownsAll = false;
    }
    if (ownsAny && ownsAll) {
      matchedSolidIdx = sIdx;
      break;
    }
  }

  if (matchedSolidIdx === null) {
    return undefined;
  }
  return extractShellSolidAnchor(oc, baseSolid, matchedSolidIdx, scope);
}

export interface RecomputeDocumentOptions {
  /** 無頭模式／不需網格輸出時跳過 B-Rep 三角網格化（同時正確清除已失效之 tipMeshCache）。 */
  skipTessellation?: boolean;
}

export class DAGEngine {
  public shapeRegistry: ShapeRegistry;
  public featureToolRegistry = new FeatureToolRegistry();
  public solidRegistry = new SolidIdentityRegistry();
  private featureFingerprints = new Map<string, string>();
  private featurePreRepairEntries = new Map<
    string,
    { fp: string; repair: DAGRepairedFeatureUpdate }
  >();
  private openSketchIds = new Set<string>();
  private bodyEffectiveSignatures = new Map<string, string>();
  private recomputedThisRun = new Set<string>();
  private recomputeTotals = new Map<string, number>();

  private stats: DAGExecutionStats = {
    totalFeatures: 0,
    evaluatedFeatures: 0,
    recomputedCount: 0,
    cacheHitCount: 0,
    skippedSuppressedCount: 0,
    meshCacheHitCount: 0,
    auxMeshCacheHitCount: 0,
    solidMeshCacheHitCount: 0,
    cleanedHistoryShapesCount: 0,
  };

  private lastMetadata: DAGRecomputeMetadata | null = null;
  private recomputeVersion = 0;
  private lastDocument: DocumentTree | null = null;
  private tipMeshCache = new Map<string, TipMeshCacheEntry>();
  private auxMeshCache = new Map<string, AuxMeshCacheEntry>();
  private solidMeshCache = new Map<string, Map<string, SolidMeshCacheEntry>>();
  private lastEvolutionSteps: FeatureTopoEvolution[] = [];
  private precomputedShellResults = new Map<
    string,
    {
      fingerprint: string;
      shape?: TopoDS_Shape;
      errorMessage?: string;
      failureReason?: ShellSandboxFailureReason;
      timedOut?: boolean;
    }
  >();
  private shellSandboxEnforced = false;

  constructor(shapeRegistry: ShapeRegistry) {
    this.shapeRegistry = shapeRegistry;
  }

  public getExecutionStats(): DAGExecutionStats {
    return { ...this.stats };
  }

  public getRecomputedCount(id: string): number {
    return this.recomputeTotals.get(id) ?? 0;
  }

  public wasRecomputed(id: string): boolean {
    return this.recomputedThisRun.has(id);
  }

  public resetStats(): void {
    this.stats = {
      totalFeatures: 0,
      evaluatedFeatures: 0,
      recomputedCount: 0,
      cacheHitCount: 0,
      skippedSuppressedCount: 0,
      meshCacheHitCount: 0,
      auxMeshCacheHitCount: 0,
      solidMeshCacheHitCount: 0,
      cleanedHistoryShapesCount: 0,
    };
    this.recomputedThisRun.clear();
  }

  public clearFingerprints(options?: { preservePrecomputedShells?: boolean }): void {
    this.featureFingerprints.clear();
    this.featurePreRepairEntries.clear();
    this.openSketchIds.clear();
    this.solidRegistry.clearAll();
    this.bodyEffectiveSignatures.clear();
    this.tipMeshCache.clear();
    this.auxMeshCache.clear();
    this.solidMeshCache.clear();
    this.lastEvolutionSteps = [];
    if (!options?.preservePrecomputedShells) {
      this.clearPrecomputedShellResults();
    }
  }

  /**
   * 僅失效指定特徵與其拓撲相依之下游子樹快取，不影響無關實體與獨立分支
   */
  public invalidateSubtree(featureId: string, features?: FeatureNode[]): string[] {
    let targetFeatures = features;
    let affectedBodyId: string | null = null;
    if (this.lastDocument) {
      const ownerBody = this.lastDocument.bodies.find((b) =>
        b.features.some((f) => f.id === featureId)
      );
      if (ownerBody) {
        affectedBodyId = ownerBody.id;
        if (!targetFeatures) {
          targetFeatures = ownerBody.features;
        }
      }
    }
    if (!targetFeatures || targetFeatures.length === 0) {
      this.featureFingerprints.delete(featureId);
      this.featurePreRepairEntries.delete(featureId);
      this.auxMeshCache.delete(featureId);
      if (affectedBodyId) {
        this.tipMeshCache.delete(affectedBodyId);
        this.solidMeshCache.delete(affectedBodyId);
      }
      return [featureId];
    }

    const graph = this.buildDependencyGraph(targetFeatures);
    const affectedSet = collectDownstreamSubtree(graph, [featureId]);
    const invalidated: string[] = [];
    for (const id of affectedSet) {
      this.featureFingerprints.delete(id);
      this.featurePreRepairEntries.delete(id);
      this.auxMeshCache.delete(id);
      invalidated.push(id);
    }
    if (affectedBodyId && invalidated.length > 0) {
      const cachedTip = this.tipMeshCache.get(affectedBodyId);
      if (cachedTip && affectedSet.has(cachedTip.tipFeatureId)) {
        this.tipMeshCache.delete(affectedBodyId);
      }
      const bodySolidCache = this.solidMeshCache.get(affectedBodyId);
      if (bodySolidCache) {
        for (const [sKey, entry] of Array.from(bodySolidCache.entries())) {
          if (affectedSet.has(entry.sourceFeatureId)) {
            bodySolidCache.delete(sKey);
          }
        }
        if (bodySolidCache.size === 0) {
          this.solidMeshCache.delete(affectedBodyId);
        }
      }
    }
    return invalidated;
  }

  public setShellSandboxEnforced(enforced: boolean): void {
    this.shellSandboxEnforced = enforced;
  }

  public isShellSandboxEnforced(): boolean {
    return this.shellSandboxEnforced;
  }

  /**
   * 存入來自隔離抽殼沙盒之預計算結果（或失敗診斷），覆寫舊形體時強制 .delete() 防止 WASM 洩漏
   */
  public setPrecomputedShellResult(
    featureId: string,
    fingerprint: string,
    shape: TopoDS_Shape | null,
    errorMessage?: string,
    failureMeta?: { failureReason?: ShellSandboxFailureReason; timedOut?: boolean }
  ): void {
    const existing = this.precomputedShellResults.get(featureId);
    if (existing?.shape && existing.shape !== shape) {
      safeDeleteWasmObject(existing.shape, `DAGEngine.setPrecomputedShellResult("${featureId}")`);
    }
    this.precomputedShellResults.set(featureId, {
      fingerprint,
      ...(shape && !shape.IsNull() ? { shape } : {}),
      ...(errorMessage ? { errorMessage } : {}),
      ...(failureMeta?.failureReason ? { failureReason: failureMeta.failureReason } : {}),
      ...(failureMeta?.timedOut !== undefined ? { timedOut: failureMeta.timedOut } : {}),
    });
  }

  /**
   * 釋放所有尚未被消費之隔離沙盒預計算形體
   */
  public clearPrecomputedShellResults(): void {
    for (const entry of this.precomputedShellResults.values()) {
      safeDeleteWasmObject(entry.shape, 'DAGEngine.clearPrecomputedShellResults');
    }
    this.precomputedShellResults.clear();
  }

  /**
   * 擷取指定 THICK_SOLID 特徵上游基底實體與 0-based 開口面索引，封裝為無網格二進位流供隔離沙盒執行。
   * 若目標特徵已存在於文件中且其指紋與上游皆命中快取，回傳 null 以跳過重複計算。
   */
  public prepareShellSandboxInput(
    doc: DocumentTree,
    targetFeature: FeatureNode,
    oc: OpenCascadeInstance
  ): ShellSandboxInputPayload | null {
    if (targetFeature.type !== 'THICK_SOLID' || targetFeature.isSuppressed) {
      return null;
    }
    const ts = targetFeature as ThickSolidFeature;

    const activeBodyId = doc.activeBodyId ?? doc.bodies[0]?.id;
    const targetBody =
      doc.bodies.find((b) => b.features.some((f) => f.id === ts.id)) ??
      doc.bodies.find((b) => b.id === activeBodyId) ??
      doc.bodies[0];
    if (!targetBody) return null;

    const isBodyActive = targetBody.id === activeBodyId;
    const rIdx = isBodyActive ? (doc.rollbackIndex ?? -1) : -1;
    const effective = rIdx >= 0 ? targetBody.features.slice(0, rIdx + 1) : targetBody.features;
    const existingIdx = effective.findIndex((f) => f.id === ts.id);
    const upstreamFeatures = existingIdx >= 0 ? effective.slice(0, existingIdx) : effective;

    // 找出上游最後一個未抑制實體特徵 ID
    let baseSolid: TopoDS_Shape | undefined;
    let baseSolidId: string | null = null;
    for (let i = upstreamFeatures.length - 1; i >= 0; i--) {
      const f = upstreamFeatures[i];
      if (!f.isSuppressed && isSolidFeature(f)) {
        baseSolidId = f.id;
        const candidate = this.shapeRegistry.get(f.id);
        if (candidate && !candidate.IsNull()) {
          baseSolid = candidate;
        }
        break;
      }
    }

    if (!baseSolidId) {
      return null;
    }

    // 逐一核對上游前綴所有未抑制特徵（含草圖、基準幾何、擠出、圓角與更早之 THICK_SOLID）
    // 只要任一上游節點缺快取或指紋過期，必須先同步重建上游前綴，確保取得最新且指紋完全對齊之 baseSolid
    const upSketchPlanes = new Map<string, SketchPlaneDefinition>();
    const upDatumPlanes = new Map<string, SketchPlaneDefinition>();
    const upDatumLines = new Map<string, EvaluatedDatumLinePose>();
    const upDatumPoints = new Map<string, EvaluatedDatumPointPose>();
    const upCoordSystems = new Map<string, EvaluatedCoordSystemPose>();
    for (const defaultPlane of getDefaultDatumPlanes()) {
      upDatumPlanes.set(defaultPlane.id, datumPlaneFeatureToSketchPlane(defaultPlane));
    }

    const { upstreamMap: upMap } = this.buildDependencyGraph(upstreamFeatures);
    const upFeatureById = new Map<string, FeatureNode>();
    for (const f of upstreamFeatures) upFeatureById.set(f.id, f);
    let upstreamSolidFpCheck = '';
    let upLastSolidId: string | null = null;
    let upstreamNeedsRebuild = !baseSolid;
    const simulatedDirtyIds = new Set<string>();

    for (const uf of upstreamFeatures) {
      if (uf.isSuppressed) continue;

      const uDeps = upMap.get(uf.id) ?? [];
      const uHasDirty = uDeps.some((dId) => simulatedDirtyIds.has(dId));
      const uEffectiveSolidFp = resolveEffectiveUpstreamSolidFingerprint(
        uf,
        uDeps,
        upLastSolidId,
        upstreamSolidFpCheck,
        this.featureFingerprints,
        upFeatureById
      );
      const uRefFp = buildUpstreamRefFingerprint({
        feat: uf,
        upstreamDeps: uDeps,
        upstreamSolidFingerprint: uEffectiveSolidFp,
        featureFingerprints: this.featureFingerprints,
        evaluatedSketchPlanes: upSketchPlanes,
        evaluatedDatumPlanes: upDatumPlanes,
        evaluatedDatumLines: upDatumLines,
        evaluatedDatumPoints: upDatumPoints,
        evaluatedCoordSystems: upCoordSystems,
      });
      const uCurrentFp = this.computeFingerprint(uf, uRefFp);
      const uCachedFp = this.featureFingerprints.get(uf.id);

      const isNonShapeDatum =
        uf.type === 'DATUM_PLANE' ||
        uf.type === 'DATUM_LINE' ||
        uf.type === 'DATUM_POINT' ||
        uf.type === 'COORDINATE_SYSTEM';
      const hasCachedShape =
        isNonShapeDatum ||
        this.shapeRegistry.has(uf.id) ||
        (uf.type === 'SKETCH' && this.openSketchIds.has(uf.id));

      if (uHasDirty || uCachedFp !== uCurrentFp || !hasCachedShape) {
        upstreamNeedsRebuild = true;
        simulatedDirtyIds.add(uf.id);
        break;
      }

      if (uf.type === 'SKETCH') {
        const sk = uf as SketchFeature;
        upSketchPlanes.set(sk.id, sk.plane);
      } else if (uf.type === 'DATUM_PLANE') {
        const dp = uf as DatumPlaneFeature;
        upDatumPlanes.set(dp.id, datumPlaneFeatureToSketchPlane(dp));
      } else if (uf.type === 'DATUM_LINE') {
        const dl = uf as DatumLineFeature;
        upDatumLines.set(dl.id, {
          origin: { ...dl.origin },
          direction: { ...dl.direction },
        });
      } else if (uf.type === 'DATUM_POINT') {
        const dpt = uf as DatumPointFeature;
        upDatumPoints.set(dpt.id, {
          position: { ...dpt.position },
        });
      } else if (uf.type === 'COORDINATE_SYSTEM') {
        const cs = uf as CoordinateSystemFeature;
        upCoordSystems.set(cs.id, getCoordSystemAxesFromPlacement(cs.placement));
      } else if (isSolidFeature(uf)) {
        const cachedSolid = this.shapeRegistry.get(uf.id);
        if (!cachedSolid || cachedSolid.IsNull()) {
          upstreamNeedsRebuild = true;
          simulatedDirtyIds.add(uf.id);
          break;
        }
        upLastSolidId = uf.id;
        upstreamSolidFpCheck = uCurrentFp;
      }
    }

    if (upstreamNeedsRebuild) {
      const upstreamRollbackIndex = existingIdx >= 0 ? existingIdx - 1 : rIdx;
      const upstreamDoc: DocumentTree = {
        ...doc,
        activeBodyId: targetBody.id,
        rollbackIndex: upstreamRollbackIndex,
      };
      const prevLastDoc = this.lastDocument;
      const prevLastMeta = this.lastMetadata;
      try {
        this.recomputeDocumentImpl(upstreamDoc, oc, targetBody.id);
      } finally {
        this.lastDocument = prevLastDoc;
        this.lastMetadata = prevLastMeta;
      }
      const refreshed = this.shapeRegistry.get(baseSolidId);
      baseSolid = refreshed && !refreshed.IsNull() ? refreshed : undefined;
    }

    if (!baseSolid || baseSolid.IsNull()) {
      return null;
    }

    // 計算與 recomputeDocument 一致的指紋；若目標已在樹中且快取未失效則無需呼叫沙盒
    const upstreamSolidFp = this.featureFingerprints.get(baseSolidId) ?? '';
    const featuresForGraph =
      existingIdx >= 0 ? effective.slice(0, existingIdx + 1) : [...upstreamFeatures, ts];
    const { upstreamMap } = this.buildDependencyGraph(featuresForGraph);
    const upstreamDeps = upstreamMap.get(ts.id) ?? [];
    const upstreamRefFp = buildUpstreamRefFingerprint({
      feat: ts,
      upstreamDeps,
      upstreamSolidFingerprint: upstreamSolidFp,
      featureFingerprints: this.featureFingerprints,
      evaluatedSketchPlanes: new Map(),
      evaluatedDatumPlanes: new Map(),
      evaluatedDatumLines: new Map(),
      evaluatedDatumPoints: new Map(),
      evaluatedCoordSystems: new Map(),
    });
    const currentFp = this.computeFingerprint(ts, upstreamRefFp);

    if (
      existingIdx >= 0 &&
      this.featureFingerprints.get(ts.id) === currentFp &&
      this.shapeRegistry.has(ts.id)
    ) {
      return null;
    }

    const scope = new OCCTScope();
    try {
      const openingFaceIndices: number[] = [];
      const openingFaceAnchors: ShellTransferFaceAnchor[] = [];
      for (const faceRef of ts.openingFaces) {
        const match = requireMatchingSubShape(
          oc,
          baseSolid,
          faceRef,
          ts.name || ts.id,
          scope
        );
        openingFaceIndices.push(match.resolvedIndex);
        openingFaceAnchors.push(
          extractShellFaceAnchor(
            oc,
            baseSolid,
            match.resolvedIndex,
            match.updatedRef.persistentId ?? faceRef.persistentId,
            scope
          )
        );
      }

      let faceThicknessOverrides: ShellTransferThicknessOverride[] | undefined;
      if (ts.faceThicknessOverrides && ts.faceThicknessOverrides.length > 0) {
        const builtOverrides: ShellTransferThicknessOverride[] = [];
        for (const ov of ts.faceThicknessOverrides) {
          if (!ov.faces || ov.faces.length === 0) continue;
          const faceIndices: number[] = [];
          const faceAnchors: ShellTransferFaceAnchor[] = [];
          for (const faceRef of ov.faces) {
            const match = requireMatchingSubShape(
              oc,
              baseSolid,
              faceRef,
              ts.name || ts.id,
              scope
            );
            faceIndices.push(match.resolvedIndex);
            faceAnchors.push(
              extractShellFaceAnchor(
                oc,
                baseSolid,
                match.resolvedIndex,
                match.updatedRef.persistentId ?? faceRef.persistentId,
                scope
              )
            );
          }
          builtOverrides.push({
            thickness: ov.thickness,
            faceIndices,
            faceAnchors,
          });
        }
        if (builtOverrides.length > 0) {
          faceThicknessOverrides = builtOverrides;
        }
      }

      const referencedFaceIndices: number[] = [
        ...openingFaceIndices,
        ...(faceThicknessOverrides?.flatMap((ov) => ov.faceIndices) ?? []),
      ];
      const targetSolidAnchor = resolveTargetSolidAnchorForShell(
        oc,
        baseSolid,
        referencedFaceIndices,
        scope
      );

      const encoded = encodeShapeForSandboxTransfer(oc, baseSolid, scope);
      const signedOffset = ts.isOutward ? Math.abs(ts.thickness) : -Math.abs(ts.thickness);
      const hasFaceOverrides = Boolean(
        faceThicknessOverrides && faceThicknessOverrides.length > 0
      );
      return {
        featureId: ts.id,
        fingerprint: currentFp,
        shapeBuffer: encoded.buffer,
        format: encoded.format,
        openingFaceIndices,
        openingFaceAnchors,
        ...(targetSolidAnchor ? { targetSolidAnchor } : {}),
        ...(hasFaceOverrides ? { faceThicknessOverrides } : {}),
        signedOffset,
        closingTolerance: 1e-3,
        hasFaceOverrides,
      };
    } finally {
      scope.dispose();
    }
  }

  public getLastEvolutionSteps(): readonly FeatureTopoEvolution[] {
    return this.lastEvolutionSteps;
  }

  public queryEvolutionForward(
    sourceFeatureId: string,
    subType: 'FACE' | 'EDGE',
    parentLocalIndex: number
  ): EvolutionForwardTrace {
    return queryEvolutionForward(this.lastEvolutionSteps, sourceFeatureId, subType, parentLocalIndex);
  }

  public queryEvolutionBackward(
    targetFeatureId: string,
    subType: 'FACE' | 'EDGE',
    childLocalIndex: number
  ): EvolutionBackwardOrigin {
    return queryEvolutionBackward(this.lastEvolutionSteps, targetFeatureId, subType, childLocalIndex);
  }

  /** 取得指定 Body 當前所有獨立實體目錄（純資料，供查詢與驗收） */
  public getSolidCatalog(bodyId: string): SolidCatalogEntry[] {
    return this.solidRegistry.toCatalog(bodyId);
  }

  /** 匯出指定 Body 內單一 solidKey 為 STEP AP214 ArrayBuffer */
  public exportSolidSTEP(
    bodyId: string,
    solidKey: string,
    oc: OpenCascadeInstance
  ): ArrayBuffer {
    if (this.lastMetadata?.isGeometryStale === true) {
      throw new Error('模型特徵樹存在錯誤或幾何已陳舊（stale），禁止匯出單體 STEP');
    }
    return exportSingleSolidSTEP(oc, this.solidRegistry, bodyId, solidKey);
  }

  /** 匯出指定 Body 內單一 solidKey 為 Binary STL ArrayBuffer（含前後雙重驗證與版本核實） */
  public exportSolidSTL(
    bodyId: string,
    solidKey: string,
    linearDeflection: number,
    oc: OpenCascadeInstance,
    options?: StlExportOptions
  ): ArrayBuffer {
    const currentVersion = this.lastMetadata?.recomputeVersion ?? this.recomputeVersion;
    const isGeometryStale =
      options?.isGeometryStale === true || this.lastMetadata?.isGeometryStale === true;
    return exportSingleSolidSTL(oc, this.solidRegistry, bodyId, solidKey, linearDeflection, {
      ...options,
      isGeometryStale,
      currentRecomputeVersion: currentVersion,
    });
  }

  private replayCachedSolidBloodline(
    oc: OpenCascadeInstance,
    bodyId: string,
    feat: FeatureNode,
    cachedShape: TopoDS_Shape,
    hadPriorSolid: boolean
  ): void {
    replayCachedSolidBloodline(
      oc, bodyId, feat, cachedShape, hadPriorSolid, this.solidRegistry, (id) => this.getFeatureTool(id)
    );
  }

  public getRecomputeVersion(): number {
    return this.recomputeVersion;
  }

  public clearDocumentContext(): void {
    this.lastMetadata = null;
    this.lastDocument = null;
  }

  public getLastRecomputeMetadata(): DAGRecomputeMetadata | null {
    return this.lastMetadata;
  }

  public getLastDocument(): DocumentTree | null {
    return this.lastDocument;
  }

  public buildDependencyGraph(features: FeatureNode[]): DAGDependencyGraph {
    return buildDependencyGraph(features);
  }

  public setFeatureTool(featureId: string, op: 'FUSE' | 'CUT', shape: TopoDS_Shape): void {
    this.featureToolRegistry.set(featureId, op, shape);
  }

  public getFeatureTool(featureId: string): FeatureToolItem | undefined {
    return this.featureToolRegistry.get(featureId);
  }

  public deleteFeatureTool(featureId: string): boolean {
    return this.featureToolRegistry.delete(featureId);
  }

  public clearFeatureTools(): void {
    this.featureToolRegistry.clear();
  }

  public computeFingerprint(feat: FeatureNode, upstreamFingerprint?: string): string {
    return computeFingerprint(feat, upstreamFingerprint);
  }

  public recomputeDocument(
    doc: DocumentTree,
    oc: OpenCascadeInstance,
    options?: RecomputeDocumentOptions
  ): TransferableMeshPayload[] {
    if (isKernelProfilerEnabled()) {
      installOCCTProfilerHooks(oc);
      return profileProcedure(
        'DAGEngine.recomputeDocument',
        'DAG_RECOMPUTE',
        'DAGEngine',
        () => this.recomputeDocumentImpl(doc, oc, undefined, options),
        { params: { docId: doc.id ?? null, bodyCount: doc.bodies?.length ?? 0 } }
      );
    }
    return this.recomputeDocumentImpl(doc, oc, undefined, options);
  }

  private recomputeDocumentImpl(
    doc: DocumentTree,
    oc: OpenCascadeInstance,
    targetBodyOnlyId?: string,
    options?: RecomputeDocumentOptions
  ): TransferableMeshPayload[] {
    const prevGlobalEnforced = isGlobalShellSandboxEnforced();
    setGlobalShellSandboxEnforced(this.shellSandboxEnforced);
    try {
    ensureCompoundConstructors(oc);
    this.resetStats();
    this.lastDocument = doc;
    const runVersion = ++this.recomputeVersion;

    if (!doc.bodies || doc.bodies.length === 0) {
      this.lastMetadata = {
        bodyId: doc.activeBodyId ?? '',
        tipFeatureId: null,
        repairedFeatures: [],
        featureErrors: {},
        featureStatuses: {},
        pausedFeatureIds: {},
        recomputeVersion: runVersion,
        isGeometryStale: false,
        bodyTips: {},
        solidCatalog: {},
      };
      return [];
    }

    // 1. 孤兒清理器 (Orphan Sweeper)
    const validIds = new Set(doc.bodies.flatMap((b) => b.features.map((f) => f.id)));
    for (const key of Array.from(this.shapeRegistry.keys())) {
      if (!validIds.has(key)) {
        this.shapeRegistry.delete(key);
        this.featureFingerprints.delete(key);
        this.featurePreRepairEntries.delete(key);
        this.openSketchIds.delete(key);
      }
    }
    for (const key of Array.from(this.openSketchIds)) {
      if (!validIds.has(key)) {
        this.featureFingerprints.delete(key);
        this.featurePreRepairEntries.delete(key);
        this.openSketchIds.delete(key);
      }
    }
    for (const key of Array.from(this.featurePreRepairEntries.keys())) {
      if (!validIds.has(key)) {
        this.featurePreRepairEntries.delete(key);
      }
    }
    for (const key of Array.from(this.featureToolRegistry.keys())) {
      if (!validIds.has(key)) {
        this.deleteFeatureTool(key);
      }
    }
    const validBodyIds = new Set(doc.bodies.map((b) => b.id));
    for (const bId of this.solidRegistry.getBodyIds()) {
      if (!validBodyIds.has(bId)) {
        this.solidRegistry.clearBody(bId);
        this.bodyEffectiveSignatures.delete(bId);
        this.tipMeshCache.delete(bId);
      }
    }
    for (const bId of Array.from(this.tipMeshCache.keys())) {
      if (!validBodyIds.has(bId)) {
        this.tipMeshCache.delete(bId);
      }
    }
    for (const bId of Array.from(this.solidMeshCache.keys())) {
      if (!validBodyIds.has(bId)) {
        this.solidMeshCache.delete(bId);
      }
    }
    for (const [featId, entry] of Array.from(this.auxMeshCache.entries())) {
      if (!validIds.has(featId) || !validBodyIds.has(entry.bodyId)) {
        this.auxMeshCache.delete(featId);
      }
    }

    const payloads: TransferableMeshPayload[] = [];
    const repairedFeatures: DAGRepairedFeatureUpdate[] = [];
    const featureErrors: Record<string, string> = {};
    const featureStatuses: Record<string, DAGFeatureStatus> = {};
    const pausedFeatureIds: Record<string, string> = {};
    const bodyTips: Record<string, string | null> = {};
    const solidCatalog: Record<string, SolidCatalogEntry[]> = {};
    const allEvaluatedDatumLines: Record<string, EvaluatedDatumLinePose> = {};
    const allEvaluatedDatumPoints: Record<string, EvaluatedDatumPointPose> = {};
    const allEvaluatedCoordSystems: Record<string, EvaluatedCoordSystemPose> = {};

    let totalFeatCount = 0;
    let evalFeatCount = 0;
    const activeBodyId = doc.activeBodyId ?? doc.bodies[0]?.id;
    let activeBodyTipId: string | null = null;
    let anyBodyFailed = false;
    const evolutionSession = new EvolutionHistorySession();

    runWithEvolutionHistorySession(evolutionSession, () => {
    for (const body of doc.bodies) {
      if (targetBodyOnlyId && body.id !== targetBodyOnlyId) {
        continue;
      }
      evolutionSession.clear();
      // 2. 特徵切片 (Rollback Bar Slicing)
      const allFeatures = body.features;
      totalFeatCount += allFeatures.length;

      const isBodyActive = body.id === activeBodyId;
      const rIdx = isBodyActive ? (doc.rollbackIndex ?? -1) : -1;
      const effectiveFeatures = rIdx >= 0 ? allFeatures.slice(0, rIdx + 1) : allFeatures;
      evalFeatCount += effectiveFeatures.length;

      const evaluatedSketchPlanes = new Map<string, SketchPlaneDefinition>();
      const evaluatedDatumPlanes = new Map<string, SketchPlaneDefinition>();
      const evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>();
      const evaluatedDatumPoints = new Map<string, EvaluatedDatumPointPose>();
      const evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>();
      for (const defaultPlane of getDefaultDatumPlanes()) {
        evaluatedDatumPlanes.set(
          defaultPlane.id,
          datumPlaneFeatureToSketchPlane(defaultPlane)
        );
      }

      let currentSolid: TopoDS_Shape | undefined = undefined;
      let lastSolidId: string | null = null;
      let upstreamSolidFingerprint = '';
      const dirtyFeatureIds = new Set<string>();

      const bodyEffectiveSig = effectiveFeatures
        .map((f) => `${f.id}:${f.isSuppressed ? 1 : 0}`)
        .join('|');
      const prevBodySig = this.bodyEffectiveSignatures.get(body.id);
      const isSameOrAppend =
        prevBodySig !== undefined &&
        (prevBodySig === bodyEffectiveSig ||
          (prevBodySig.length > 0 && bodyEffectiveSig.startsWith(`${prevBodySig}|`)));
      const prevFeatureCount =
        isSameOrAppend && prevBodySig && prevBodySig.length > 0
          ? prevBodySig.split('|').length
          : 0;
      let bloodlineRebuilt = false;
      if (!isSameOrAppend) {
        this.solidRegistry.clearBody(body.id);
        bloodlineRebuilt = true;
      }
      let bodyHasFailedFeature = false;
      const blockedFeatureSources = new Map<string, string>();
      runWithImmutableSolidMetricsCache((metricsCache) => {
      for (const rec of this.solidRegistry.getBodySolids(body.id)) {
        if (rec.solid && !isDeletableDeleted(rec.solid) && !rec.solid.IsNull()) {
          metricsCache.set(oc, rec.solid, {
            signedVolume: rec.volume,
            volume: rec.volume,
            centroid: rec.centroid,
            boundingBox: rec.boundingBox,
            brepValid: true,
          });
        }
      }
      for (const key of this.shapeRegistry.keys()) {
        const liveShape = this.shapeRegistry.get(key);
        if (!liveShape || isDeletableDeleted(liveShape) || liveShape.IsNull()) {
          continue;
        }
        const persisted = getPersistentImmutableSolidMetrics(liveShape);
        if (persisted) {
          metricsCache.set(oc, liveShape, persisted);
        }
      }
      let blockedByFailedSolidId: string | null = null;
      const featureById = new Map(effectiveFeatures.map((f) => [f.id, f]));

      const { upstreamMap } = this.buildDependencyGraph(effectiveFeatures);

      // 3. 特徵序列重算走訪
      for (let i = 0; i < effectiveFeatures.length; i++) {
        const feat = effectiveFeatures[i];

        if (feat.isSuppressed) {
          this.stats.skippedSuppressedCount++;
          featureStatuses[feat.id] = 'SUPPRESSED';
          if (isKernelProfilerEnabled()) {
            getKernelProfiler().recordInstantSpan({
              layer: 'FEATURE',
              operation: `${feat.type}:${feat.id}`,
              opType: feat.type,
              featureId: feat.id,
              featureType: feat.type,
              callerSource: 'DAGEngine.recomputeDocument',
              status: 'SKIPPED',
              cacheStatus: 'N/A',
            });
          }
          continue;
        }

        // 計算上游依賴；若上游失敗（或同 Body 失敗實體流尚未排除），暫停此下游未抑制特徵，避免無效重算
        // 例外：若特徵自身顯式參照已受抑制之上游特徵，仍允許其直接診斷 DANGLING 錯誤（避免掩蓋獨立失效原因）
        const upstreamDeps = upstreamMap.get(feat.id) ?? [];
        const blockedUpstreamId = upstreamDeps.find((uId) => blockedFeatureSources.has(uId));
        const pauseSourceId =
          blockedUpstreamId !== undefined
            ? blockedFeatureSources.get(blockedUpstreamId)
            : blockedByFailedSolidId !== null && isSolidFeature(feat)
              ? blockedByFailedSolidId
              : undefined;
        if (pauseSourceId !== undefined && !hasSuppressedExplicitRef(feat, featureById)) {
          featureStatuses[feat.id] = 'PAUSED';
          pausedFeatureIds[feat.id] = pauseSourceId;
          blockedFeatureSources.set(feat.id, pauseSourceId);
          if (isKernelProfilerEnabled()) {
            getKernelProfiler().recordInstantSpan({
              layer: 'FEATURE',
              operation: `${feat.type}:${feat.id}`,
              opType: feat.type,
              featureId: feat.id,
              featureType: feat.type,
              callerSource: 'DAGEngine.recomputeDocument',
              upstreamFeatureIds: upstreamDeps,
              status: 'PAUSED',
              cacheStatus: 'N/A',
              params: { pauseSourceId },
            });
          }
          continue;
        }
        const effectiveUpstreamSolidFp = resolveEffectiveUpstreamSolidFingerprint(
          feat,
          upstreamDeps,
          lastSolidId,
          upstreamSolidFingerprint,
          this.featureFingerprints,
          featureById
        );
        const upstreamRefFp = buildUpstreamRefFingerprint({
          feat,
          upstreamDeps,
          upstreamSolidFingerprint: effectiveUpstreamSolidFp,
          featureFingerprints: this.featureFingerprints,
          evaluatedSketchPlanes,
          evaluatedDatumPlanes,
          evaluatedDatumLines,
          evaluatedDatumPoints,
          evaluatedCoordSystems,
        });

        const currentFp = this.computeFingerprint(feat, upstreamRefFp);
        const cachedFp = this.featureFingerprints.get(feat.id);
        const cachedPreRepair = this.featurePreRepairEntries.get(feat.id);
        const isPreRepairHit =
          cachedFp !== currentFp && cachedPreRepair?.fp === currentFp;
        const hasDirtyUpstream = upstreamDeps.some((uId) => dirtyFeatureIds.has(uId));

        const isNonShapeDatum =
          feat.type === 'DATUM_PLANE' ||
          feat.type === 'DATUM_LINE' ||
          feat.type === 'DATUM_POINT' ||
          feat.type === 'COORDINATE_SYSTEM';

        const isCached =
          !hasDirtyUpstream &&
          !hasSuppressedExplicitRef(feat, featureById) &&
          (cachedFp === currentFp || isPreRepairHit) &&
          (isNonShapeDatum ||
            this.shapeRegistry.has(feat.id) ||
            (feat.type === 'SKETCH' && this.openSketchIds.has(feat.id)));

        if (isCached) {
          this.stats.cacheHitCount++;
          featureStatuses[feat.id] = 'SUCCESS';
          if (isPreRepairHit && cachedPreRepair) {
            const preSnap = snapshotFeatureRefs(feat);
            if (hasSubstantiveRepairUpdate(preSnap, cachedPreRepair.repair)) {
              repairedFeatures.push(
                JSON.parse(JSON.stringify(cachedPreRepair.repair)) as DAGRepairedFeatureUpdate
              );
            }
          }
          if (isKernelProfilerEnabled()) {
            recordCacheEvent('dagFeatureCache', true);
            const profiler = getKernelProfiler();
            const cachedSpanId = profiler.recordInstantSpan({
              layer: 'FEATURE',
              operation: `${feat.type}:${feat.id}`,
              opType: feat.type,
              featureId: feat.id,
              featureType: feat.type,
              callerSource: 'DAGEngine.recomputeDocument',
              upstreamFeatureIds: upstreamDeps,
              status: 'CACHE_HIT',
              cacheStatus: 'HIT',
            });
            recordFeatureDependency({
              featureId: feat.id,
              featureType: feat.type,
              stageSpanId: profiler.getCurrentStageSpanId(),
              upstreamFeatureIds: upstreamDeps,
              hasDirtyUpstream,
              upstreamChanged: false,
              fingerprintMatched: cachedFp === currentFp,
              recomputed: false,
              cacheHit: true,
              spanId: cachedSpanId,
            });
          }

        if (feat.type === 'SKETCH') {
            const sk = feat as SketchFeature;
            evaluatedSketchPlanes.set(sk.id, sk.plane);
          } else if (feat.type === 'DATUM_PLANE') {
            const dp = feat as DatumPlaneFeature;
            evaluatedDatumPlanes.set(dp.id, datumPlaneFeatureToSketchPlane(dp));
          } else if (feat.type === 'DATUM_LINE') {
            const dl = feat as DatumLineFeature;
            evaluatedDatumLines.set(dl.id, {
              origin: { ...dl.origin },
              direction: { ...dl.direction },
            });
          } else if (feat.type === 'DATUM_POINT') {
            const dpt = feat as DatumPointFeature;
            evaluatedDatumPoints.set(dpt.id, {
              position: { ...dpt.position },
            });
          } else if (feat.type === 'COORDINATE_SYSTEM') {
            const cs = feat as CoordinateSystemFeature;
            evaluatedCoordSystems.set(
              cs.id,
              getCoordSystemAxesFromPlacement(cs.placement)
            );
          } else if (isSolidFeature(feat)) {
            const cachedShape = this.shapeRegistry.get(feat.id);
            if (cachedShape && !cachedShape.IsNull()) {
              const hadPriorSolid = lastSolidId !== null;
              if (bloodlineRebuilt || (isSameOrAppend && i >= prevFeatureCount)) {
                this.replayCachedSolidBloodline(oc, body.id, feat, cachedShape, hadPriorSolid);
              }
              currentSolid = cachedShape;
              lastSolidId = feat.id;
              upstreamSolidFingerprint = cachedFp ?? currentFp;
            }
          }
          continue;
        }

        // 若本 Body 先前有特徵命中快取但從此處開始有實體特徵失效重算：
        // - 若為純尾端追加且前綴皆命中快取，solidRegistry 已完整對應 i-1 狀態，無須清空重放
        // - 否則從第一個有效實體特徵重建 solidRegistry 血統
        if (isSolidFeature(feat) && !bloodlineRebuilt) {
          bloodlineRebuilt = true;
          if (!(isSameOrAppend && i >= prevFeatureCount)) {
            this.solidRegistry.clearBody(body.id);
            let hadPrior = false;
            for (let j = 0; j < i; j++) {
              const prevFeat = effectiveFeatures[j];
              if (
                prevFeat.isSuppressed ||
                featureStatuses[prevFeat.id] === 'FAILED' ||
                !isSolidFeature(prevFeat)
              ) {
                continue;
              }
              const cachedPrev = this.shapeRegistry.get(prevFeat.id);
              if (cachedPrev && !cachedPrev.IsNull()) {
                this.replayCachedSolidBloodline(oc, body.id, prevFeat, cachedPrev, hadPrior);
                hadPrior = true;
              }
            }
          }
        }

        // 快取失效或相依上游變更，必須重算（僅標記此特徵於拓撲 dirtyFeatureIds，不鎖存無關分支）
        const prevUpstreamChanged = hasDirtyUpstream;
        const fpMatchedBeforeRun = cachedFp === currentFp;
        const prevDirtyFlag = dirtyFeatureIds.has(feat.id);
        this.stats.recomputedCount++;
        if (isKernelProfilerEnabled()) {
          recordCacheEvent('dagFeatureCache', false);
        }
        const prevRecomputedFlag = this.recomputedThisRun.has(feat.id);
        this.recomputedThisRun.add(feat.id);
        this.recomputeTotals.set(feat.id, (this.recomputeTotals.get(feat.id) ?? 0) + 1);

        const runFeatureRecompute = (featSpanId: number): void => {
        if (isKernelProfilerEnabled() && featSpanId > 0) {
          const profiler = getKernelProfiler();
          recordFeatureDependency({
            featureId: feat.id,
            featureType: feat.type,
            stageSpanId: profiler.getCurrentStageSpanId(),
            upstreamFeatureIds: upstreamDeps,
            hasDirtyUpstream,
            upstreamChanged: prevUpstreamChanged,
            fingerprintMatched: fpMatchedBeforeRun,
            recomputed: true,
            cacheHit: false,
            spanId: featSpanId,
          });
          if (currentSolid && !currentSolid.IsNull()) {
            const inRef = getOrAssignShapeIdentity(currentSolid);
            if (inRef) {
              profiler.annotateSpan(featSpanId, { inputShapes: [inRef] });
            }
          }
        }

        // 特徵級延遲釋放交易快照：確保失敗時原子回滾識別碼、工具快取、指紋、演化歷史與形體指標
        const scope = new OCCTScope();
        const prevCurrentSolid: TopoDS_Shape | undefined = currentSolid;
        const prevLastSolidId: string | null = lastSolidId;
        const prevUpstreamSolidFingerprint = upstreamSolidFingerprint;
        const prevOpenSketchHad = this.openSketchIds.has(feat.id);
        const prevFeatureFingerprint = this.featureFingerprints.get(feat.id);
        const prevPreRepairEntry = this.featurePreRepairEntries.get(feat.id);
        const prevRepairedCount = repairedFeatures.length;
        // 僅複製 JSON 參照欄位之修改前快照（絕不複製 WASM Shape），供修復實質差異比對與失敗原子回滾
        const beforeRefSnapshot = snapshotFeatureRefs(feat);

        const shapeTx = this.shapeRegistry.beginTransaction();
        const toolTx = this.featureToolRegistry.beginTransaction();
        const solidTx = this.solidRegistry.beginTransaction();
        const evoTx = beginEvolutionTransaction(evolutionSession);
        let txCommitted = false;

        try {
          let execRes: FeatureExecutionResult;
          let recorded = false;
          let inputTipShape: TopoDS_Shape | undefined = prevCurrentSolid;

          const precomputedShell =
            feat.type === 'THICK_SOLID' ? this.precomputedShellResults.get(feat.id) : undefined;
          if (precomputedShell && precomputedShell.fingerprint === currentFp) {
            this.precomputedShellResults.delete(feat.id);
            if (precomputedShell.errorMessage) {
              safeDeleteWasmObject(precomputedShell.shape, `DAGEngine.precomputedShell("${feat.id}")`);
              throw new Error(precomputedShell.errorMessage);
            }
            if (!precomputedShell.shape || precomputedShell.shape.IsNull()) {
              if (precomputedShell.shape) {
                safeDeleteWasmObject(
                  precomputedShell.shape,
                  `DAGEngine.precomputedShellEmpty("${feat.id}")`
                );
              }
              throw new Error(`THICK_SOLID ${feat.id}: Sandbox returned empty shell shape`);
            }
            this.shapeRegistry.set(feat.id, precomputedShell.shape);
            execRes = {
              newSolid: precomputedShell.shape,
              lastSolidId: feat.id,
            };
          } else {
            if (feat.type === 'THICK_SOLID' && this.shellSandboxEnforced) {
              if (precomputedShell) {
                this.precomputedShellResults.delete(feat.id);
                safeDeleteWasmObject(
                  precomputedShell.shape,
                  `DAGEngine.precomputedShellMismatch("${feat.id}")`
                );
                throw new Error(
                  `THICK_SOLID ${feat.id}: 預計算薄殼結果指紋失配 (expected=${currentFp}, actual=${precomputedShell.fingerprint})，已禁止在主 CAD Worker 直接執行 makeThickSolid`
                );
              }
              throw new Error(
                `THICK_SOLID ${feat.id}: 缺少隔離沙盒預計算薄殼結果，已禁止在主 CAD Worker 直接執行 makeThickSolid`
              );
            }
            const evoRun: {
              result: FeatureExecutionResult;
              recorded: boolean;
              inputTipShape?: TopoDS_Shape;
            } =
              runWithFeatureEvolutionContext<FeatureExecutionResult>(
                evolutionSession,
                feat.id,
                prevLastSolidId,
                prevCurrentSolid,
                () =>
                  executeFeature({
                    oc,
                    feat,
                    allFeatures,
                    currentSolid,
                    evaluatedSketchPlanes,
                    evaluatedDatumPlanes,
                    evaluatedDatumLines,
                    evaluatedDatumPoints,
                    evaluatedCoordSystems,
                    shapeRegistry: this.shapeRegistry,
                    getFeatureTool: (id) => this.getFeatureTool(id),
                    setFeatureTool: (id, op, shape) => this.setFeatureTool(id, op, shape),
                    scope,
                    bodyId: body.id,
                    solidRegistry: this.solidRegistry,
                  })
              );
            execRes = evoRun.result;
            recorded = evoRun.recorded;
            inputTipShape = evoRun.inputTipShape;
          }

          if (
            !recorded &&
            prevCurrentSolid &&
            prevLastSolidId &&
            execRes.newSolid &&
            execRes.lastSolidId === feat.id
          ) {
            recordBuilderEvolution(
              oc,
              evolutionSession,
              feat.id,
              prevLastSolidId,
              inputTipShape ?? prevCurrentSolid,
              execRes.newSolid,
              undefined,
              scope
            );
          }

          // 比對修改前 JSON 快照，僅於真正產生實質欄位/索引/指紋變更時回寫 repairedFeatures
          const filteredRepair =
            execRes.repairedFeature &&
            hasSubstantiveRepairUpdate(beforeRefSnapshot, execRes.repairedFeature)
              ? execRes.repairedFeature
              : undefined;

          if (filteredRepair) {
            repairedFeatures.push(filteredRepair);
          }
          if (execRes.newSolid) {
            currentSolid = execRes.newSolid;
            if (isSolidFeature(feat) && !SELF_MANAGED_SCOPE_FEATURES.has(feat.type)) {
              syncRegistryFromCompoundFallback(
                oc,
                body.id,
                feat.id,
                feat.name,
                execRes.newSolid,
                this.solidRegistry,
                scope
              );
            }
          }
          if (execRes.lastSolidId) {
            lastSolidId = execRes.lastSolidId;
          }

          let finalUpstreamRefFp = upstreamRefFp;
          if (
            filteredRepair &&
            filteredRepair.targetSolidKeys !== undefined &&
            (feat.type === 'PAD' || feat.type === 'POCKET')
          ) {
            finalUpstreamRefFp = buildUpstreamRefFingerprint({
              feat: { ...feat, targetSolidKeys: filteredRepair.targetSolidKeys },
              upstreamDeps,
              upstreamSolidFingerprint: effectiveUpstreamSolidFp,
              featureFingerprints: this.featureFingerprints,
              evaluatedSketchPlanes,
              evaluatedDatumPlanes,
              evaluatedDatumLines,
              evaluatedDatumPoints,
              evaluatedCoordSystems,
            });
          }
          // 以修復後之最終特徵參照與指紋計算並寫入 featureFingerprints，避免下一輪假性修復
          const finalFp = filteredRepair
            ? computeFingerprintWithRepair(feat, filteredRepair, finalUpstreamRefFp)
            : currentFp;
          if (feat.type === 'SKETCH') {
            if (this.shapeRegistry.has(feat.id)) {
              this.openSketchIds.delete(feat.id);
            } else {
              this.openSketchIds.add(feat.id);
            }
          }

          // 僅於執行、實體登錄與演化紀錄全數成功後才正式提交四項交易並釋放被取代之舊 WASM 實例
          shapeTx.commit();
          toolTx.commit();
          solidTx.commit();
          evoTx.commit();
          txCommitted = true;

          featureStatuses[feat.id] = 'SUCCESS';
          this.featureFingerprints.set(feat.id, finalFp);
          if (filteredRepair) {
            this.featurePreRepairEntries.set(feat.id, {
              fp: currentFp,
              repair: JSON.parse(JSON.stringify(filteredRepair)) as DAGRepairedFeatureUpdate,
            });
          } else {
            this.featurePreRepairEntries.delete(feat.id);
          }
          dirtyFeatureIds.add(feat.id);
          if (isSolidFeature(feat)) {
            upstreamSolidFingerprint = finalFp;
          }
          if (isKernelProfilerEnabled() && featSpanId > 0) {
            const outShape = this.shapeRegistry.get(feat.id) ?? execRes.newSolid;
            if (outShape) {
              const outRef = getOrAssignShapeIdentity(outShape);
              if (outRef) {
                getKernelProfiler().annotateSpan(featSpanId, { outputShapes: [outRef] });
              }
            }
          }
        } catch (featErr) {
          // 單特徵原子回滾防護 (P13-BOUND-03 + S1-6b + S3-4)：依序回滾四項延遲釋放交易與參照欄位快照
          evoTx.rollback();
          solidTx.rollback();
          toolTx.rollback();
          shapeTx.rollback();
          restoreFeatureRefs(feat, beforeRefSnapshot);
          txCommitted = true;

          currentSolid = prevCurrentSolid;
          lastSolidId = prevLastSolidId;
          upstreamSolidFingerprint = prevUpstreamSolidFingerprint;
          repairedFeatures.length = prevRepairedCount;

          if (prevDirtyFlag) {
            dirtyFeatureIds.add(feat.id);
          } else {
            dirtyFeatureIds.delete(feat.id);
          }
          if (prevOpenSketchHad) {
            this.openSketchIds.add(feat.id);
          } else {
            this.openSketchIds.delete(feat.id);
          }
          if (prevRecomputedFlag) {
            this.recomputedThisRun.add(feat.id);
          } else {
            this.recomputedThisRun.delete(feat.id);
          }
          if (feat.id !== lastSolidId) {
            this.featureFingerprints.delete(feat.id);
            this.featurePreRepairEntries.delete(feat.id);
            const rolledBackFeatShape = this.shapeRegistry.get(feat.id);
            if (rolledBackFeatShape && rolledBackFeatShape !== prevCurrentSolid) {
              this.shapeRegistry.delete(feat.id);
            }
          } else if (prevFeatureFingerprint !== undefined) {
            this.featureFingerprints.set(feat.id, prevFeatureFingerprint);
            if (prevPreRepairEntry !== undefined) {
              this.featurePreRepairEntries.set(feat.id, prevPreRepairEntry);
            } else {
              this.featurePreRepairEntries.delete(feat.id);
            }
          } else {
            this.featureFingerprints.delete(feat.id);
            this.featurePreRepairEntries.delete(feat.id);
          }
          this.tipMeshCache.delete(body.id);
          this.auxMeshCache.delete(feat.id);
          this.solidMeshCache.delete(body.id);

          const errMsg = featErr instanceof Error ? featErr.message : String(featErr);
          console.warn(`DAGEngine: feature ${feat.id} (${feat.name}) computation failed:`, errMsg);
          featureErrors[feat.id] = errMsg;
          featureStatuses[feat.id] = 'FAILED';
          blockedFeatureSources.set(feat.id, feat.id);
          if (isSolidFeature(feat)) {
            blockedByFailedSolidId = feat.id;
          }
          bodyHasFailedFeature = true;
        } finally {
          if (!txCommitted) {
            evoTx.rollback();
            solidTx.rollback();
            toolTx.rollback();
            shapeTx.rollback();
            restoreFeatureRefs(feat, beforeRefSnapshot);
          }
          scope.dispose();
        }
        };
        if (isKernelProfilerEnabled()) {
          profileFeature(feat.id, feat.type, upstreamDeps, runFeatureRecompute);
        } else {
          runFeatureRecompute(-1);
        }
      }

      if (bodyHasFailedFeature) {
        anyBodyFailed = true;
        this.bodyEffectiveSignatures.delete(body.id);
      } else {
        this.bodyEffectiveSignatures.set(body.id, bodyEffectiveSig);
      }
      if (!lastSolidId) {
        this.solidRegistry.clearBody(body.id);
      }
      });

      // 4. 更新 Tip 指針
      try {
        body.tipFeatureId = lastSolidId;
      } catch {
        // Safe against frozen object
      }
      bodyTips[body.id] = lastSolidId;
      if (isBodyActive) {
        activeBodyTipId = lastSolidId;
      }

      if (options?.skipTessellation) {
        if (!lastSolidId || bodyHasFailedFeature) {
          this.tipMeshCache.delete(body.id);
          this.solidMeshCache.delete(body.id);
        } else {
          const cachedTip = this.tipMeshCache.get(body.id);
          if (cachedTip) {
            const tipShape = this.shapeRegistry.get(lastSolidId);
            const tipFp = this.featureFingerprints.get(lastSolidId) ?? '';
            if (
              cachedTip.tipFeatureId !== lastSolidId ||
              cachedTip.tipShapeRef !== tipShape ||
              cachedTip.tipFingerprint !== tipFp
            ) {
              this.tipMeshCache.delete(body.id);
            }
          }
          const bodySolidCache = this.solidMeshCache.get(body.id);
          if (bodySolidCache) {
            const liveSolids = this.solidRegistry.getBodySolids(body.id);
            const liveByKey = new Map(liveSolids.map((r) => [r.solidKey, r]));
            for (const [sKey, entry] of Array.from(bodySolidCache.entries())) {
              const liveRec = liveByKey.get(sKey);
              if (!liveRec || liveRec.solid !== entry.solidRef) {
                bodySolidCache.delete(sKey);
              }
            }
            if (bodySolidCache.size === 0) {
              this.solidMeshCache.delete(body.id);
            }
          }
        }
        for (const [featId, entry] of Array.from(this.auxMeshCache.entries())) {
          if (entry.bodyId !== body.id) continue;
          const liveShape = this.shapeRegistry.get(featId);
          const liveFp = this.featureFingerprints.get(featId) ?? '';
          if (
            featureStatuses[featId] === 'FAILED' ||
            liveShape !== entry.shapeRef ||
            liveFp !== entry.fingerprint
          ) {
            this.auxMeshCache.delete(featId);
          }
        }
      } else {
        tesselateBodyOutputs({
          oc,
          bodyId: body.id,
          lastSolidId,
          bodyHasFailedFeature,
          effectiveFeatures,
          featureStatuses,
          shapeRegistry: this.shapeRegistry,
          solidRegistry: this.solidRegistry,
          featureFingerprints: this.featureFingerprints,
          tipMeshCache: this.tipMeshCache,
          auxMeshCache: this.auxMeshCache,
          solidMeshCache: this.solidMeshCache,
          recomputedFeatureIds: this.recomputedThisRun,
          payloads,
          onMeshCacheHit: () => {
            this.stats.meshCacheHitCount = (this.stats.meshCacheHitCount ?? 0) + 1;
          },
          onAuxMeshCacheHit: () => {
            this.stats.auxMeshCacheHitCount = (this.stats.auxMeshCacheHitCount ?? 0) + 1;
          },
          onSolidMeshCacheHit: () => {
            this.stats.solidMeshCacheHitCount = (this.stats.solidMeshCacheHitCount ?? 0) + 1;
          },
        });
      }
      for (const [k, v] of evaluatedDatumLines.entries()) {
        allEvaluatedDatumLines[k] = v;
      }
      for (const [k, v] of evaluatedDatumPoints.entries()) {
        allEvaluatedDatumPoints[k] = v;
      }
      for (const [k, v] of evaluatedCoordSystems.entries()) {
        allEvaluatedCoordSystems[k] = v;
      }
      solidCatalog[body.id] = this.getSolidCatalog(body.id);
    }

    if (!targetBodyOnlyId) {
      const cleanedCount = cleanInactiveHistoryTriangulations(
        oc,
        doc,
        bodyTips,
        this.shapeRegistry,
        this.solidRegistry
      );
      this.stats.cleanedHistoryShapesCount = (this.stats.cleanedHistoryShapesCount ?? 0) + cleanedCount;

      const committedEvolutionSteps = evolutionSession.cloneSteps();
      if (committedEvolutionSteps.length > 0 || !anyBodyFailed) {
        this.lastEvolutionSteps = committedEvolutionSteps;
      }
    }
    });

    this.stats.totalFeatures = totalFeatCount;
    this.stats.evaluatedFeatures = evalFeatCount;

    this.lastMetadata = {
      bodyId: activeBodyId,
      tipFeatureId: activeBodyTipId,
      repairedFeatures,
      featureErrors,
      featureStatuses,
      pausedFeatureIds,
      recomputeVersion: runVersion,
      isGeometryStale: anyBodyFailed,
      bodyTips,
      solidCatalog,
      evaluatedDatumLines: allEvaluatedDatumLines,
      evaluatedDatumPoints: allEvaluatedDatumPoints,
      evaluatedCoordSystems: allEvaluatedCoordSystems,
    };

    return payloads;
    } finally {
      setGlobalShellSandboxEnforced(prevGlobalEnforced);
    }
  }
}
