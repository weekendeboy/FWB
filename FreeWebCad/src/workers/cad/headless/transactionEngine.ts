/**
 * Headless Geometry Transaction Pipeline — Transaction Engine
 * File: FreeWebCad/src/workers/cad/headless/transactionEngine.ts
 *
 * 串接完整交易管線：
 * Schema 驗證 → baseRevision 樂觀鎖 → previewId 快取核對 → 定位 Body / 基底實體
 * → OperationAdapter 派送 (resolveTargets → PREVIEW 沙盒試算 / COMMIT 經 DAGEngine 重算)
 * → B-Rep Evidence Gate → 失敗自動 Rollback
 */

import type { DocumentTree, PartBody } from '../../../types/document';
import { isSolidFeature } from '../../../types/features';
import type {
  AICommandEnvelope,
  BRepEvidenceReport,
  HeadlessAuditLogEntry,
  HeadlessBatchOptions,
  HeadlessBatchResult,
  HeadlessCommandMode,
  HeadlessError,
  HeadlessErrorCode,
  HeadlessModelInspection,
  HeadlessModelInspectionOptions,
  HeadlessOperation,
  HeadlessRevisionId,
  HeadlessRollbackResult,
  HeadlessTransactionResult,
  RevisionSnapshotMeta,
  SemanticResolveOutcome,
} from '../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import type { TopoSubShapeRef } from '../../../types/tnp';
import { bytesToBase64 } from '../../../io/mesh/meshExportWriters';
import { DAGEngine } from '../DAGEngine';
import { OCCTScope, isDeletableDeleted } from '../OCCTScope';
import { ShapeRegistry } from '../ShapeRegistry';
import {
  createBaselineEvidenceFromReport,
  evaluateEvidenceGate,
  extractBRepEvidence,
  type EvidenceGateRules,
} from './brepEvidence';
import { validateAICommand } from './commandSchema';
import {
  applyFeatureParamEdits,
  collectCascadeDeleteIds,
  findExplicitDependentFeatures,
  findLastActiveSolidFeatureId,
  findSuppressedExplicitUpstreamIds,
} from './featureLifecycleHelper';
import {
  createDefaultOperationRegistry,
  type HeadlessOperationAdapter,
  type HeadlessOperationRegistry,
} from './operationRegistry';
import {
  executeClearanceQuery,
  executeDraftAnalysisQuery,
  executeMeasureQuery,
} from './queryEngine';
import {
  executeCoreCavityQuery,
  executePartingLineQuery,
  executePartingSurfaceQuery,
} from './moldEngine';
import { evaluateGlobalVariableOperation } from './globalVariableHelper';
import {
  evaluateSketchOperation,
  type HeadlessSketchSolver,
} from './sketchConstraintHelper';
import { HeadlessAuditLog, summarizeEvidenceForAudit } from './auditLog';
import {
  exportVerifiedGLB,
  exportVerifiedOBJ,
  exportVerifiedSTEP,
  exportVerifiedSTL,
  exportVerifiedWCAD,
  type ExportVerifiedWCADOptions,
  type HeadlessStepExportResult,
  type HeadlessStlExportResult,
  type HeadlessWcadExportResult,
} from './exportVerified';
import { RevisionManager } from './revisionManager';
import { inspectSolidTopology } from './modelInspector';

export type { HeadlessRollbackResult };

const DEFAULT_SOLID_EVIDENCE_GATE_RULES: EvidenceGateRules = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
};

interface PreviewCacheEntry {
  previewId: string;
  baseRevision: HeadlessRevisionId;
  commandHash: string;
  resolvedRefs: TopoSubShapeRef[];
  namedRefs?: Record<string, TopoSubShapeRef>;
  resolvedOutcomes: SemanticResolveOutcome[];
  evidence: BRepEvidenceReport;
}

interface ResolvedTargetPayload {
  refs: TopoSubShapeRef[];
  namedRefs?: Record<string, TopoSubShapeRef>;
  outcomes: SemanticResolveOutcome[];
}

export interface HeadlessTransactionEngineOptions {
  oc: OpenCascadeInstance;
  initialDoc?: DocumentTree;
  shapeRegistry?: ShapeRegistry;
  dagEngine?: DAGEngine;
  revisionManager?: RevisionManager;
  registry?: HeadlessOperationRegistry;
  sketchSolver?: HeadlessSketchSolver;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

const KNOWN_OPERATION_TYPES = new Set<string>([
  'FILLET',
  'CHAMFER',
  'THICK_SOLID',
  'PAD',
  'POCKET',
  'REVOLVE',
  'GROOVE',
  'HOLE',
  'DRAFT',
  'LOFT',
  'SWEEP',
  'PATTERN',
  'DATUM_PLANE',
  'DATUM_LINE',
  'DATUM_POINT',
  'HELIX',
  'RIB',
  'BOOLEAN',
  'SPLIT',
  'MIRROR',
  'MEASURE',
  'CLEARANCE',
  'DRAFT_ANALYSIS',
  'SURFACE_EXTRUDE',
  'SURFACE_REVOLVE',
  'SURFACE_SWEEP',
  'SURFACE_LOFT',
  'SURFACE_FILL',
  'SURFACE_SEW',
  'SURFACE_TRIM',
  'SURFACE_OFFSET',
  'PARTING_LINE',
  'PARTING_SURFACE',
  'CORE_CAVITY',
  'GLOBAL_VARIABLE',
  'SKETCH',
  'EXPORT',
  'EDIT_FEATURE',
  'SUPPRESS',
  'UNSUPPRESS',
  'DELETE_FEATURE',
]);

type RefPathToken = string | number;

function isRefExpressionObject(value: unknown): value is { $ref: string } {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === '$ref';
}

function tokenizeBatchRefPath(ref: string): RefPathToken[] | null {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const tokens: RefPathToken[] = [];
  let i = 0;

  while (i < trimmed.length) {
    if (trimmed[i] === '.') {
      i += 1;
      if (i >= trimmed.length) return null;
      continue;
    }
    if (trimmed[i] === '[') {
      const closeIdx = trimmed.indexOf(']', i + 1);
      if (closeIdx === -1) return null;
      const rawIndex = trimmed.slice(i + 1, closeIdx).trim();
      if (!/^\d+$/.test(rawIndex)) return null;
      tokens.push(Number(rawIndex));
      i = closeIdx + 1;
      continue;
    }
    let end = i;
    while (end < trimmed.length && trimmed[end] !== '.' && trimmed[end] !== '[') {
      end += 1;
    }
    const segment = trimmed.slice(i, end).trim();
    if (!segment) return null;
    tokens.push(segment);
    i = end;
  }

  return tokens.length > 0 ? tokens : null;
}

function readBatchRefByTokens(
  root: unknown,
  tokens: readonly RefPathToken[]
): { found: boolean; value: unknown } {
  let cursor: unknown = root;
  for (const token of tokens) {
    if (typeof token === 'number') {
      if (!Array.isArray(cursor) || token < 0 || token >= cursor.length) {
        return { found: false, value: undefined };
      }
      cursor = cursor[token];
    } else {
      if (!isPlainObject(cursor) || !Object.prototype.hasOwnProperty.call(cursor, token)) {
        return { found: false, value: undefined };
      }
      cursor = cursor[token];
    }
  }
  return { found: cursor !== undefined, value: cursor };
}

function resolveBatchStepRefs(
  value: unknown,
  stepResultsById: ReadonlyMap<string, HeadlessTransactionResult>,
  stepResultsList: readonly HeadlessTransactionResult[],
  currentPath = ''
): { ok: true; value: unknown } | { ok: false; error: HeadlessError } {
  if (isRefExpressionObject(value)) {
    const rawRef = value.$ref;
    if (typeof rawRef !== 'string' || rawRef.trim().length === 0) {
      return {
        ok: false,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `$ref at "${currentPath || '$'}" must be a non-empty string.`,
          details: { path: currentPath || '$', ref: rawRef },
        },
      };
    }

    const tokens = tokenizeBatchRefPath(rawRef);
    if (!tokens || typeof tokens[0] !== 'string') {
      return {
        ok: false,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Invalid $ref syntax "${rawRef}" at "${currentPath || '$'}".`,
          details: { path: currentPath || '$', ref: rawRef },
        },
      };
    }

    let targetStep: HeadlessTransactionResult | undefined;
    let remainingTokens: RefPathToken[];
    if (tokens[0] === 'steps' && typeof tokens[1] === 'number') {
      targetStep = stepResultsList[tokens[1]];
      remainingTokens = tokens.slice(2);
    } else {
      targetStep = stepResultsById.get(tokens[0]);
      remainingTokens = tokens.slice(1);
    }

    if (!targetStep) {
      return {
        ok: false,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Failed to resolve $ref "${rawRef}": step "${String(tokens[0])}" not found in prior completed steps.`,
          details: {
            path: currentPath || '$',
            ref: rawRef,
            availableStepIds: Array.from(stepResultsById.keys()),
          },
        },
      };
    }

    if (remainingTokens.length === 0) {
      return {
        ok: true,
        value: structuredClone(targetStep.data ?? targetStep),
      };
    }

    const fromData = targetStep.data
      ? readBatchRefByTokens(targetStep.data, remainingTokens)
      : { found: false, value: undefined };
    const resolved = fromData.found
      ? fromData
      : readBatchRefByTokens(targetStep as unknown, remainingTokens);

    if (!resolved.found) {
      return {
        ok: false,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Failed to resolve $ref "${rawRef}": path did not match any value on step "${targetStep.commandId}".`,
          details: {
            path: currentPath || '$',
            ref: rawRef,
            stepCommandId: targetStep.commandId,
          },
        },
      };
    }

    return { ok: true, value: structuredClone(resolved.value) };
  }

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) {
      const childPath = currentPath ? `${currentPath}[${i}]` : `[${i}]`;
      const res = resolveBatchStepRefs(value[i], stepResultsById, stepResultsList, childPath);
      if (!res.ok) return res;
      out.push(res.value);
    }
    return { ok: true, value: out };
  }

  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const childPath = currentPath ? `${currentPath}.${k}` : k;
      const res = resolveBatchStepRefs(v, stepResultsById, stepResultsList, childPath);
      if (!res.ok) return res;
      out[k] = res.value;
    }
    return { ok: true, value: out };
  }

  return { ok: true, value };
}

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function extractRawMeta(rawCommand: unknown): {
  commandId: string;
  baseRevision: HeadlessRevisionId;
  mode: HeadlessCommandMode;
  operationType?: HeadlessOperation['type'];
} {
  if (!isPlainObject(rawCommand)) {
    return { commandId: '', baseRevision: '', mode: 'PREVIEW' };
  }
  const commandId = typeof rawCommand.commandId === 'string' ? rawCommand.commandId : '';
  const baseRevision = typeof rawCommand.baseRevision === 'string' ? rawCommand.baseRevision : '';
  const mode: HeadlessCommandMode = rawCommand.mode === 'COMMIT' ? 'COMMIT' : 'PREVIEW';
  let operationType: HeadlessOperation['type'] | undefined;
  if (
    isPlainObject(rawCommand.operation) &&
    typeof rawCommand.operation.type === 'string' &&
    KNOWN_OPERATION_TYPES.has(rawCommand.operation.type)
  ) {
    operationType = rawCommand.operation.type as HeadlessOperation['type'];
  }
  return operationType ? { commandId, baseRevision, mode, operationType } : { commandId, baseRevision, mode };
}

function canonicalizeValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => (item === undefined ? 'null' : canonicalizeValue(item)));
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: string[] = [];
    for (const key of keys) {
      const prop = record[key];
      if (prop === undefined || typeof prop === 'function' || typeof prop === 'symbol') {
        continue;
      }
      entries.push(`${JSON.stringify(key)}:${canonicalizeValue(prop)}`);
    }
    return `{${entries.join(',')}}`;
  }
  return 'null';
}

/**
 * 計算指令的幾何與目標語意雜湊（忽略 commandId / mode / previewId 以及非幾何命名欄位 featureId / name）。
 * 確保 PREVIEW 與後續對應 COMMIT（可附加 featureId/name）能安全重用已解析拓撲參照，
 * 而任何半徑、目標、模式、bodyId 或 baseRevision 異動皆會觸發雜湊不符。
 */
function computeCommandHash(cmd: AICommandEnvelope): string {
  const operationRecord: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(cmd.operation)) {
    if (key === 'featureId' || key === 'name' || value === undefined) {
      continue;
    }
    operationRecord[key] = value;
  }

  const normalizedPayload = {
    schemaVersion: cmd.schemaVersion,
    baseRevision: cmd.baseRevision,
    bodyId: cmd.bodyId ?? null,
    operation: operationRecord,
  };

  const serialized = canonicalizeValue(normalizedPayload);
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  const prime = 0x01000193;

  for (let i = 0; i < serialized.length; i += 1) {
    const code = serialized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, prime) >>> 0;

    h2 ^= code ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }

  return `cmd-fnv1a64-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export class HeadlessTransactionEngine {
  private readonly oc: OpenCascadeInstance;
  private readonly shapeRegistry: ShapeRegistry;
  private readonly dagEngine: DAGEngine;
  private readonly registry: HeadlessOperationRegistry;
  private readonly previewCache = new Map<string, PreviewCacheEntry>();
  private readonly revisionEvidenceCache = new Map<
    HeadlessRevisionId,
    { bodyId: string; tipShapeRef: TopoDS_Shape | null; evidence: BRepEvidenceReport }
  >();
  private readonly auditLog = new HeadlessAuditLog();
  private sketchSolver: HeadlessSketchSolver | undefined;
  private previewSeq = 0;
  private revisionManager: RevisionManager | null = null;

  private getOrExtractBaseEvidence(
    revisionId: HeadlessRevisionId,
    bodyId: string,
    baseShape: TopoDS_Shape | null,
    operationType?: HeadlessOperation['type']
  ): BRepEvidenceReport {
    const cached = this.revisionEvidenceCache.get(revisionId);
    const shapeLive =
      baseShape === null || (!isDeletableDeleted(baseShape) && !baseShape.IsNull());
    if (cached && cached.bodyId === bodyId && cached.tipShapeRef === baseShape && shapeLive) {
      return createBaselineEvidenceFromReport(cached.evidence, operationType);
    }
    const fresh = extractBRepEvidence(
      this.oc,
      baseShape,
      operationType !== undefined ? { operationType } : undefined
    );
    if (shapeLive) {
      this.revisionEvidenceCache.set(revisionId, {
        bodyId,
        tipShapeRef: baseShape,
        evidence: createBaselineEvidenceFromReport(fresh),
      });
    }
    return fresh;
  }

  constructor(options: HeadlessTransactionEngineOptions) {
    this.oc = options.oc;
    this.shapeRegistry = options.shapeRegistry ?? new ShapeRegistry();
    this.dagEngine = options.dagEngine ?? new DAGEngine(this.shapeRegistry);
    this.registry = options.registry ?? createDefaultOperationRegistry();
    this.sketchSolver = options.sketchSolver;

    if (options.revisionManager) {
      const startMs = nowMs();
      this.revisionManager = options.revisionManager;
      const doc = options.initialDoc ?? options.revisionManager.getCurrentDocument();
      this.dagEngine.recomputeDocument(doc, this.oc, { skipTessellation: true });
      const rev = options.revisionManager.getCurrentRevision();
      const targetBody = this.resolveTargetBody(doc);
      const tipSolid = targetBody ? this.resolveBaseSolid(targetBody) : null;
      const evidence = tipSolid
        ? this.getOrExtractBaseEvidence(rev, targetBody!.id, tipSolid.shape)
        : undefined;
      const evidenceSummary = summarizeEvidenceForAudit(evidence);
      this.auditLog.append({
        action: 'INIT',
        baseRevision: rev,
        newRevision: rev,
        ok: true,
        rolledBack: false,
        durationMs: Math.max(0, nowMs() - startMs),
        ...(evidenceSummary ? { evidenceSummary } : {}),
      });
    } else if (options.initialDoc) {
      this.initialize(options.initialDoc);
    }
  }

  public setSketchSolver(solver: HeadlessSketchSolver | undefined): void {
    this.sketchSolver = solver;
  }

  public initialize(initialDoc: DocumentTree): void {
    const startMs = nowMs();
    this.previewCache.clear();
    this.revisionEvidenceCache.clear();
    this.dagEngine.clearFingerprints();
    this.dagEngine.clearFeatureTools();
    this.dagEngine.clearDocumentContext();
    this.shapeRegistry.clear();

    const manager = new RevisionManager(initialDoc);
    const currentDoc = manager.getCurrentDocument();
    this.dagEngine.recomputeDocument(currentDoc, this.oc, { skipTessellation: true });
    this.revisionManager = manager;

    const rev = manager.getCurrentRevision();
    const targetBody = this.resolveTargetBody(currentDoc);
    const tipSolid = targetBody ? this.resolveBaseSolid(targetBody) : null;
    const evidence = tipSolid
      ? this.getOrExtractBaseEvidence(rev, targetBody!.id, tipSolid.shape)
      : undefined;
    const evidenceSummary = summarizeEvidenceForAudit(evidence);
    this.auditLog.append({
      action: 'INIT',
      baseRevision: rev,
      newRevision: rev,
      ok: true,
      rolledBack: false,
      durationMs: Math.max(0, nowMs() - startMs),
      ...(evidenceSummary ? { evidenceSummary } : {}),
    });
  }

  public getAuditLog(): readonly HeadlessAuditLogEntry[] {
    return this.auditLog.getEntries();
  }

  private ensureInitialized(): RevisionManager {
    if (!this.revisionManager) {
      throw new Error('HeadlessTransactionEngine has not been initialized with a DocumentTree.');
    }
    return this.revisionManager;
  }

  public getCurrentRevision(): HeadlessRevisionId {
    return this.ensureInitialized().getCurrentRevision();
  }

  public getCurrentDocument(): DocumentTree {
    return this.ensureInitialized().getCurrentDocument();
  }

  public getRevisionHistory(): readonly RevisionSnapshotMeta[] {
    return this.ensureInitialized().getHistory();
  }

  public getShapeRegistry(): ShapeRegistry {
    return this.shapeRegistry;
  }

  public getDAGEngine(): DAGEngine {
    return this.dagEngine;
  }

  public getOperationRegistry(): HeadlessOperationRegistry {
    return this.registry;
  }

  public inspectModel(
    bodyId?: string,
    options?: HeadlessModelInspectionOptions
  ): HeadlessModelInspection | null {
    const revManager = this.ensureInitialized();
    const doc = revManager.getCurrentDocument();
    const targetBody = this.resolveTargetBody(doc, bodyId);
    if (!targetBody) {
      return null;
    }
    const baseSolid = this.resolveBaseSolid(targetBody);
    if (!baseSolid) {
      return null;
    }

    const topology = inspectSolidTopology(this.oc, baseSolid.shape, baseSolid.featureId, options);
    return {
      revision: revManager.getCurrentRevision(),
      bodyId: targetBody.id,
      tipFeatureId: baseSolid.featureId,
      ...topology,
    };
  }

  public exportSTEP(bodyId?: string): HeadlessStepExportResult {
    const revManager = this.ensureInitialized();
    const doc = revManager.getCurrentDocument();
    const targetBody = this.resolveTargetBody(doc, bodyId);
    if (!targetBody) {
      return {
        ok: false,
        errorCode: bodyId !== undefined ? 'BODY_NOT_FOUND' : 'BASE_SOLID_MISSING',
        message:
          bodyId !== undefined
            ? `Target body "${bodyId}" was not found.`
            : 'Cannot export STEP: document has no active body or solid.',
      };
    }
    const baseSolid = this.resolveBaseSolid(targetBody);
    if (!baseSolid) {
      return {
        ok: false,
        errorCode: 'BASE_SOLID_MISSING',
        message: `Cannot export STEP: no valid solid shape found in ShapeRegistry for body "${targetBody.id}".`,
      };
    }
    return exportVerifiedSTEP(this.oc, baseSolid.shape);
  }

  public exportSTL(bodyId?: string, linearDeflection?: number): HeadlessStlExportResult {
    const revManager = this.ensureInitialized();
    const doc = revManager.getCurrentDocument();
    const targetBody = this.resolveTargetBody(doc, bodyId);
    if (!targetBody) {
      return {
        ok: false,
        errorCode: bodyId !== undefined ? 'BODY_NOT_FOUND' : 'BASE_SOLID_MISSING',
        message:
          bodyId !== undefined
            ? `Target body "${bodyId}" was not found.`
            : 'Cannot export STL: document has no active body or solid.',
      };
    }
    const baseSolid = this.resolveBaseSolid(targetBody);
    if (!baseSolid) {
      return {
        ok: false,
        errorCode: 'BASE_SOLID_MISSING',
        message: `Cannot export STL: no valid solid shape found in ShapeRegistry for body "${targetBody.id}".`,
      };
    }
    return exportVerifiedSTL(this.oc, baseSolid.shape, baseSolid.featureId, linearDeflection);
  }

  public exportWCAD(
    bodyId?: string,
    options?: ExportVerifiedWCADOptions
  ): HeadlessWcadExportResult {
    const revManager = this.ensureInitialized();
    const doc = revManager.getCurrentDocument();
    const targetBody = this.resolveTargetBody(doc, bodyId);
    if (!targetBody) {
      return {
        ok: false,
        errorCode: bodyId !== undefined ? 'BODY_NOT_FOUND' : 'BASE_SOLID_MISSING',
        message:
          bodyId !== undefined
            ? `Target body "${bodyId}" was not found.`
            : 'Cannot export WCAD: document has no active body or solid.',
      };
    }
    const baseSolid = this.resolveBaseSolid(targetBody);
    if (!baseSolid) {
      return {
        ok: false,
        errorCode: 'BASE_SOLID_MISSING',
        message: `Cannot export WCAD: no valid solid shape found in ShapeRegistry for body "${targetBody.id}".`,
      };
    }
    return exportVerifiedWCAD(this.oc, doc, baseSolid.shape, options);
  }

  private createPreviewId(baseRevision: HeadlessRevisionId): string {
    this.previewSeq += 1;
    return `preview-${baseRevision}-${this.previewSeq}`;
  }

  private validatePreviewBinding(
    cmd: AICommandEnvelope,
    currentRevision: HeadlessRevisionId
  ):
    | { ok: true; entry: PreviewCacheEntry }
    | { ok: false; result: HeadlessTransactionResult } {
    const requestedPreviewId = cmd.previewId;
    if (requestedPreviewId === undefined) {
      return {
        ok: false,
        result: {
          ok: false,
          mode: 'COMMIT',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'PRECHECK_FAILED',
            message: 'Missing previewId for preview binding validation.',
          },
          rolledBack: false,
        },
      };
    }

    const entry = this.previewCache.get(requestedPreviewId);
    if (!entry) {
      return {
        ok: false,
        result: {
          ok: false,
          mode: 'COMMIT',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'PRECHECK_FAILED',
            message: `Preview "${requestedPreviewId}" was not found or has expired.`,
          },
          rolledBack: false,
        },
      };
    }

    if (entry.baseRevision !== cmd.baseRevision) {
      return {
        ok: false,
        result: {
          ok: false,
          mode: 'COMMIT',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'REVISION_CONFLICT',
            message: `Preview "${requestedPreviewId}" targets baseRevision "${entry.baseRevision}", not "${cmd.baseRevision}".`,
          },
          rolledBack: false,
        },
      };
    }

    const expectedHash = computeCommandHash(cmd);
    if (entry.commandHash !== expectedHash) {
      return {
        ok: false,
        result: {
          ok: false,
          mode: 'COMMIT',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'PRECHECK_FAILED',
            message: `Preview "${requestedPreviewId}" command hash does not match the commit command.`,
          },
          rolledBack: false,
        },
      };
    }

    return { ok: true, entry };
  }

  private resolveTargetBody(doc: DocumentTree, bodyId?: string): PartBody | null {
    if (bodyId !== undefined) {
      return doc.bodies.find((b) => b.id === bodyId) ?? null;
    }
    if (doc.activeBodyId) {
      const active = doc.bodies.find((b) => b.id === doc.activeBodyId);
      if (active) return active;
    }
    return doc.bodies[0] ?? null;
  }

  private resolveBaseSolid(
    body: PartBody
  ): { featureId: string; shape: TopoDS_Shape } | null {
    const candidateIds: string[] = [];

    if (body.tipFeatureId) {
      candidateIds.push(body.tipFeatureId);
    }
    const metaTip = this.dagEngine.getLastRecomputeMetadata()?.bodyTips?.[body.id];
    if (metaTip && !candidateIds.includes(metaTip)) {
      candidateIds.push(metaTip);
    }
    for (let i = body.features.length - 1; i >= 0; i -= 1) {
      const feat = body.features[i];
      if (!feat.isSuppressed && isSolidFeature(feat) && !candidateIds.includes(feat.id)) {
        candidateIds.push(feat.id);
      }
    }

    for (const id of candidateIds) {
      const feat = body.features.find((f) => f.id === id);
      if (feat && feat.isSuppressed) continue;
      const shape = this.shapeRegistry.get(id);
      if (shape && !shape.IsNull()) {
        return { featureId: id, shape };
      }
    }

    return null;
  }

  private rollbackDagToDocument(prevDoc: DocumentTree): { ok: true } | { ok: false; message: string } {
    try {
      this.dagEngine.recomputeDocument(prevDoc, this.oc, { skipTessellation: true });
      return { ok: true };
    } catch (err) {
      return { ok: false, message: formatErrorMessage(err) };
    }
  }

  public preview(rawCommand: unknown): HeadlessTransactionResult {
    if (isPlainObject(rawCommand)) {
      if (rawCommand.mode !== undefined && rawCommand.mode !== 'PREVIEW') {
        const meta = extractRawMeta(rawCommand);
        return {
          ok: false,
          mode: 'PREVIEW',
          commandId: meta.commandId,
          baseRevision: meta.baseRevision,
          newRevision: this.revisionManager ? this.revisionManager.getCurrentRevision() : meta.baseRevision,
          error: {
            code: 'SCHEMA_VALIDATION_ERROR',
            message: `preview() requires mode "PREVIEW", received "${String(rawCommand.mode)}".`,
          },
          rolledBack: false,
        };
      }
      return this.execute({ ...rawCommand, mode: 'PREVIEW' });
    }
    return this.execute(rawCommand);
  }

  public commit(rawCommand: unknown): HeadlessTransactionResult {
    if (isPlainObject(rawCommand)) {
      if (rawCommand.mode !== undefined && rawCommand.mode !== 'COMMIT') {
        const meta = extractRawMeta(rawCommand);
        return {
          ok: false,
          mode: 'COMMIT',
          commandId: meta.commandId,
          baseRevision: meta.baseRevision,
          newRevision: this.revisionManager ? this.revisionManager.getCurrentRevision() : meta.baseRevision,
          error: {
            code: 'SCHEMA_VALIDATION_ERROR',
            message: `commit() requires mode "COMMIT", received "${String(rawCommand.mode)}".`,
          },
          rolledBack: false,
        };
      }
      return this.execute({ ...rawCommand, mode: 'COMMIT' });
    }
    return this.execute(rawCommand);
  }

  public execute(rawCommand: unknown): HeadlessTransactionResult {
    return this.executeWithAuditMode(rawCommand);
  }

  private executeWithAuditMode(
    rawCommand: unknown,
    auditActionOverride?: 'PREVIEW' | 'COMMIT'
  ): HeadlessTransactionResult {
    const startMs = nowMs();
    const rawMeta = extractRawMeta(rawCommand);
    const result = this.executeInternal(rawCommand);
    const durationMs = Math.max(0, nowMs() - startMs);
    const evidenceSummary = summarizeEvidenceForAudit(result.evidence);

    this.auditLog.append({
      action: auditActionOverride ?? result.mode,
      ...(result.commandId ? { commandId: result.commandId } : {}),
      ...(rawMeta.operationType ? { operationType: rawMeta.operationType } : {}),
      baseRevision: result.baseRevision,
      newRevision: result.newRevision,
      ok: result.ok,
      rolledBack: result.rolledBack,
      ...(result.error?.code ? { errorCode: result.error.code } : {}),
      durationMs,
      ...(evidenceSummary ? { evidenceSummary } : {}),
    });

    return result;
  }

  /**
   * 批次執行多筆 Headless 指令：
   * - autoChainRevision（預設 true）：自動將後續指令之 baseRevision 串接為前一步成功 COMMIT 之 newRevision（首步仍嚴格核對目前版本）。
   * - atomic（預設 true）：任一步驟失敗即自動 rollbackTo(startRevision) 並將 rolledBack 設為 true，完整寫入 audit log。
   * - 支援步驟間 { "$ref": "<commandId>.<fieldPath>" } 引用（例如 PATTERN.sourceFeatureIds 引用前步 featureId）。
   * - 若整批皆為 PREVIEW（且步驟數 >= 2），採沙盒循序執行並於結束後無副作用還原至 startRevision。
   */
  public executeBatch(
    commands: readonly unknown[],
    options?: HeadlessBatchOptions
  ): HeadlessBatchResult {
    const revManager = this.ensureInitialized();
    const startRevision = revManager.getCurrentRevision();
    const atomic = options?.atomic !== false;
    const autoChainRevision = options?.autoChainRevision !== false;
    const results: HeadlessTransactionResult[] = [];

    if (commands.length === 0) {
      return {
        ok: true,
        startRevision,
        finalRevision: startRevision,
        rolledBack: false,
        results,
      };
    }

    const isAllPreviewBatch =
      commands.length > 1 &&
      commands.every((step) => isPlainObject(step) && step.mode === 'PREVIEW');
    const previewCheckpoint = isAllPreviewBatch ? revManager.createCheckpoint() : null;
    const previewStartDoc = isAllPreviewBatch ? revManager.getCurrentDocument() : null;

    let expectedRevision = startRevision;
    let firstFailedIndex: number | undefined;
    let firstError: HeadlessError | undefined;
    const completedById = new Map<string, HeadlessTransactionResult>();

    try {
      for (let i = 0; i < commands.length; i += 1) {
        const rawStep = commands[i];

        const refRes = resolveBatchStepRefs(rawStep, completedById, results);
        if (!refRes.ok) {
          const meta = extractRawMeta(rawStep);
          const failedStep: HeadlessTransactionResult = {
            ok: false,
            mode: isAllPreviewBatch ? 'PREVIEW' : meta.mode,
            commandId: meta.commandId,
            baseRevision: isAllPreviewBatch ? startRevision : meta.baseRevision,
            newRevision: isAllPreviewBatch ? startRevision : revManager.getCurrentRevision(),
            error: refRes.error,
            rolledBack: false,
          };
          results.push(failedStep);
          this.auditLog.append({
            action: failedStep.mode,
            ...(failedStep.commandId ? { commandId: failedStep.commandId } : {}),
            ...(meta.operationType ? { operationType: meta.operationType } : {}),
            baseRevision: failedStep.baseRevision,
            newRevision: failedStep.newRevision,
            ok: false,
            rolledBack: false,
            errorCode: refRes.error.code,
            durationMs: 0,
          });
          if (firstFailedIndex === undefined) {
            firstFailedIndex = i;
            firstError = refRes.error;
          }
          if (atomic) {
            if (!isAllPreviewBatch) {
              const currentRevision = revManager.getCurrentRevision();
              if (currentRevision !== startRevision) {
                const rb = this.rollbackTo(startRevision);
                if (!rb.ok) {
                  return {
                    ok: false,
                    startRevision,
                    finalRevision: revManager.getCurrentRevision(),
                    rolledBack: false,
                    failedStepIndex: i,
                    results,
                    error: {
                      code: 'ROLLBACK_FAILED',
                      message: `${refRes.error.message} | Batch rollback failed: ${rb.error?.message ?? 'unknown error'}`,
                    },
                  };
                }
                return {
                  ok: false,
                  startRevision,
                  finalRevision: rb.revision,
                  rolledBack: true,
                  failedStepIndex: i,
                  results,
                  error: refRes.error,
                };
              }
            }
            return {
              ok: false,
              startRevision,
              finalRevision: startRevision,
              rolledBack: isAllPreviewBatch,
              failedStepIndex: i,
              results,
              error: refRes.error,
            };
          }
          continue;
        }

        const resolvedStep = refRes.value;
        let stepCommand: unknown = resolvedStep;
        if (isPlainObject(resolvedStep)) {
          const nextObj: Record<string, unknown> = { ...resolvedStep };
          if (autoChainRevision && i > 0) {
            nextObj.baseRevision = expectedRevision;
          }
          if (isAllPreviewBatch) {
            nextObj.mode = i < commands.length - 1 ? 'COMMIT' : 'PREVIEW';
          }
          stepCommand = nextObj;
        }

        const rawStepResult = isAllPreviewBatch
          ? this.executeWithAuditMode(stepCommand, 'PREVIEW')
          : this.execute(stepCommand);

        const reportedResult: HeadlessTransactionResult = isAllPreviewBatch
          ? {
              ...rawStepResult,
              mode: 'PREVIEW',
              baseRevision: startRevision,
              newRevision: startRevision,
              rolledBack: false,
            }
          : rawStepResult;
        results.push(reportedResult);

        if (!rawStepResult.ok) {
          if (firstFailedIndex === undefined) {
            firstFailedIndex = i;
            firstError = rawStepResult.error;
          }

          if (atomic) {
            if (!isAllPreviewBatch) {
              const currentRevision = revManager.getCurrentRevision();
              if (currentRevision !== startRevision) {
                const rb = this.rollbackTo(startRevision);
                if (!rb.ok) {
                  return {
                    ok: false,
                    startRevision,
                    finalRevision: revManager.getCurrentRevision(),
                    rolledBack: false,
                    failedStepIndex: i,
                    results,
                    error: {
                      code: 'ROLLBACK_FAILED',
                      message: `${rawStepResult.error?.message ?? 'Batch step failed.'} | Batch rollback failed: ${rb.error?.message ?? 'unknown error'}`,
                    },
                  };
                }
                return {
                  ok: false,
                  startRevision,
                  finalRevision: rb.revision,
                  rolledBack: true,
                  failedStepIndex: i,
                  results,
                  ...(rawStepResult.error ? { error: rawStepResult.error } : {}),
                };
              }
            }

            return {
              ok: false,
              startRevision,
              finalRevision: startRevision,
              rolledBack: isAllPreviewBatch ? true : rawStepResult.rolledBack,
              failedStepIndex: i,
              results,
              ...(rawStepResult.error ? { error: rawStepResult.error } : {}),
            };
          }
          continue;
        }

        if (rawStepResult.commandId) {
          completedById.set(rawStepResult.commandId, rawStepResult);
        }
        if (rawStepResult.mode === 'COMMIT') {
          expectedRevision = rawStepResult.newRevision;
        }
      }

      if (firstFailedIndex !== undefined) {
        return {
          ok: false,
          startRevision,
          finalRevision: isAllPreviewBatch ? startRevision : revManager.getCurrentRevision(),
          rolledBack: false,
          failedStepIndex: firstFailedIndex,
          results,
          ...(firstError ? { error: firstError } : {}),
        };
      }

      return {
        ok: true,
        startRevision,
        finalRevision: isAllPreviewBatch ? startRevision : revManager.getCurrentRevision(),
        rolledBack: false,
        results,
      };
    } finally {
      if (isAllPreviewBatch && previewCheckpoint && previewStartDoc) {
        revManager.restoreCheckpoint(previewCheckpoint);
        this.rollbackDagToDocument(previewStartDoc);
        this.previewCache.clear();
        this.revisionEvidenceCache.clear();
      }
    }
  }

  private executeInternal(rawCommand: unknown): HeadlessTransactionResult {
    const revManager = this.ensureInitialized();
    const currentRevision = revManager.getCurrentRevision();

    // 1. Schema 驗證
    const validation = validateAICommand(rawCommand);
    if (!validation.valid) {
      const meta = extractRawMeta(rawCommand);
      return {
        ok: false,
        mode: meta.mode,
        commandId: meta.commandId,
        baseRevision: meta.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'SCHEMA_VALIDATION_ERROR',
          message: `Command failed schema validation (${validation.issues.length} issue(s)).`,
          issues: validation.issues,
        },
        rolledBack: false,
      };
    }

    const cmd: AICommandEnvelope = validation.command;

    // 2. Revision 樂觀鎖檢查
    const revCheck = revManager.assertBaseRevision(cmd.baseRevision);
    if (!revCheck.ok) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: revCheck.currentRevision,
        error: {
          code: 'REVISION_CONFLICT',
          message: revCheck.message,
        },
        rolledBack: false,
      };
    }

    // 3. 若 COMMIT 攜帶 previewId，於執行任何 OCCT 之前核對快取與命令雜湊
    let cachedPreview: PreviewCacheEntry | null = null;
    if (cmd.mode === 'COMMIT' && cmd.previewId !== undefined) {
      const previewCheck = this.validatePreviewBinding(cmd, currentRevision);
      if (!previewCheck.ok) {
        return previewCheck.result;
      }
      cachedPreview = previewCheck.entry;
    }

    // 4. 取得操作配接器
    const adapter = this.registry.get(cmd.operation.type);
    if (!adapter) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'SCHEMA_VALIDATION_ERROR',
          message: `No operation adapter registered for type "${cmd.operation.type}".`,
        },
        rolledBack: false,
      };
    }

    // 5. 定位目標 Body 與基底實體
    const prevDoc = revManager.getCurrentDocument();
    const targetBody = this.resolveTargetBody(prevDoc, cmd.bodyId);
    if (!targetBody) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'BODY_NOT_FOUND',
          message: cmd.bodyId
            ? `Target body "${cmd.bodyId}" was not found.`
            : 'Document does not contain an active target body.',
        },
        rolledBack: false,
      };
    }

    if (cmd.operation.type === 'MEASURE') {
      return executeMeasureQuery(
        {
          oc: this.oc,
          targetBody,
          currentRevision,
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          mode: cmd.mode,
          resolveBaseSolid: (body) => this.resolveBaseSolid(body),
          getFeatureShape: (id) => this.shapeRegistry.get(id),
          getFeatureTool: (id) => this.dagEngine.getFeatureTool(id),
        },
        cmd.operation
      );
    }

    if (cmd.operation.type === 'CLEARANCE') {
      return executeClearanceQuery(
        {
          oc: this.oc,
          targetBody,
          currentRevision,
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          mode: cmd.mode,
          resolveBaseSolid: (body) => this.resolveBaseSolid(body),
          getFeatureShape: (id) => this.shapeRegistry.get(id),
          getFeatureTool: (id) => this.dagEngine.getFeatureTool(id),
        },
        cmd.operation
      );
    }

    if (cmd.operation.type === 'DRAFT_ANALYSIS') {
      return executeDraftAnalysisQuery(
        {
          oc: this.oc,
          targetBody,
          currentRevision,
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          mode: cmd.mode,
          resolveBaseSolid: (body) => this.resolveBaseSolid(body),
          getFeatureShape: (id) => this.shapeRegistry.get(id),
          getFeatureTool: (id) => this.dagEngine.getFeatureTool(id),
        },
        cmd.operation
      );
    }

    if (cmd.operation.type === 'PARTING_LINE') {
      return executePartingLineQuery(
        {
          oc: this.oc,
          targetBody,
          currentRevision,
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          mode: cmd.mode,
          resolveBaseSolid: (body) => this.resolveBaseSolid(body),
          getFeatureShape: (id) => this.shapeRegistry.get(id),
        },
        cmd.operation
      );
    }

    if (cmd.operation.type === 'PARTING_SURFACE') {
      return executePartingSurfaceQuery(
        {
          oc: this.oc,
          targetBody,
          currentRevision,
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          mode: cmd.mode,
          resolveBaseSolid: (body) => this.resolveBaseSolid(body),
          getFeatureShape: (id) => this.shapeRegistry.get(id),
        },
        cmd.operation
      );
    }

    if (cmd.operation.type === 'CORE_CAVITY') {
      return executeCoreCavityQuery(
        {
          oc: this.oc,
          targetBody,
          currentRevision,
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          mode: cmd.mode,
          resolveBaseSolid: (body) => this.resolveBaseSolid(body),
          getFeatureShape: (id) => this.shapeRegistry.get(id),
        },
        cmd.operation
      );
    }

    if (cmd.operation.type === 'GLOBAL_VARIABLE') {
      return this.executeGlobalVariableOperation(
        revManager,
        prevDoc,
        targetBody,
        currentRevision,
        cmd
      );
    }

    if (cmd.operation.type === 'SKETCH') {
      return this.executeSketchOperation(
        revManager,
        prevDoc,
        targetBody,
        currentRevision,
        cmd
      );
    }

    if (cmd.operation.type === 'EXPORT') {
      return this.executePartExportOperation(prevDoc, targetBody, currentRevision, cmd);
    }

    if (
      cmd.operation.type === 'EDIT_FEATURE' ||
      cmd.operation.type === 'SUPPRESS' ||
      cmd.operation.type === 'UNSUPPRESS' ||
      cmd.operation.type === 'DELETE_FEATURE'
    ) {
      return this.executeLifecycleOperation(
        revManager,
        prevDoc,
        targetBody,
        currentRevision,
        cmd
      );
    }

    const requiresBaseSolid = adapter.requiresBaseSolid ?? true;
    const baseSolid = this.resolveBaseSolid(targetBody);
    if (requiresBaseSolid && !baseSolid) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'BASE_SOLID_MISSING',
          message: `No valid solid shape found in ShapeRegistry for body "${targetBody.id}".`,
        },
        rolledBack: false,
      };
    }

    const baseShape: TopoDS_Shape | null = baseSolid?.shape ?? null;
    const baseFeatureId = baseSolid?.featureId ?? '';

    // 6. 擷取 beforeEvidence（優先命中 revision 基準快取，無基底實體時建立空基準）
    const beforeEvidence = this.getOrExtractBaseEvidence(
      currentRevision,
      targetBody.id,
      baseShape,
      cmd.operation.type
    );

    // 7. 語意拓撲解析（若 COMMIT 命中有效 previewId，則重用快取之 resolvedRefs）
    let resolvedPayload: ResolvedTargetPayload;
    if (cachedPreview) {
      resolvedPayload = {
        refs: structuredClone(cachedPreview.resolvedRefs),
        ...(cachedPreview.namedRefs
          ? { namedRefs: structuredClone(cachedPreview.namedRefs) }
          : {}),
        outcomes: structuredClone(cachedPreview.resolvedOutcomes),
      };
    } else {
      const resolved = adapter.resolveTargets({
        oc: this.oc,
        baseShape,
        baseFeatureId,
        operation: cmd.operation,
        bodyFeatures: targetBody.features,
        getFeatureTool: (id) => this.dagEngine.getFeatureTool(id),
        getFeatureShape: (id) => this.shapeRegistry.get(id),
      });
      if (!resolved.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          resolvedTargets: resolved.outcomes,
          evidence: beforeEvidence,
          error: {
            code: resolved.errorCode ?? 'TOPO_REF_MISSING',
            message: resolved.errorMessage ?? 'Failed to resolve target topology references.',
          },
          rolledBack: false,
        };
      }
      resolvedPayload = {
        refs: resolved.refs,
        ...(resolved.namedRefs ? { namedRefs: resolved.namedRefs } : {}),
        outcomes: resolved.outcomes,
      };
    }

    // 8. 依 mode 分流執行
    if (cmd.mode === 'PREVIEW') {
      return this.executeAdapterPreview(
        adapter,
        cmd,
        baseShape,
        beforeEvidence,
        resolvedPayload,
        targetBody.features
      );
    }

    return this.executeAdapterCommit(
      adapter,
      revManager,
      prevDoc,
      targetBody.id,
      baseFeatureId,
      baseShape,
      cmd,
      beforeEvidence,
      resolvedPayload
    );
  }

  private executeAdapterPreview(
    adapter: HeadlessOperationAdapter<HeadlessOperation, TopoDS_Shape | null>,
    cmd: AICommandEnvelope,
    baseShape: TopoDS_Shape | null,
    beforeEvidence: BRepEvidenceReport,
    resolved: ResolvedTargetPayload,
    bodyFeatures?: PartBody['features']
  ): HeadlessTransactionResult {
    const scope = new OCCTScope();
    try {
      const previewResult = adapter.preview({
        oc: this.oc,
        commandId: cmd.commandId,
        baseShape,
        operation: cmd.operation,
        resolvedRefs: resolved.refs,
        ...(resolved.namedRefs ? { namedRefs: resolved.namedRefs } : {}),
        scope,
        ...(bodyFeatures ? { bodyFeatures } : {}),
        getFeatureTool: (id) => this.dagEngine.getFeatureTool(id),
        getFeatureShape: (id) => this.shapeRegistry.get(id),
      });

      if (!previewResult.ok) {
        return {
          ok: false,
          mode: 'PREVIEW',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: cmd.baseRevision,
          resolvedTargets: resolved.outcomes,
          evidence: beforeEvidence,
          error: {
            code: previewResult.code,
            message: previewResult.message,
            ...(previewResult.details ? { details: previewResult.details } : {}),
          },
          rolledBack: false,
        };
      }

      const producesSolid =
        adapter.producesSolidForOperation?.(cmd.operation) ?? adapter.producesSolid ?? true;
      if (!producesSolid) {
        const previewId = this.createPreviewId(cmd.baseRevision);
        const commandHash = computeCommandHash(cmd);
        this.previewCache.set(previewId, {
          previewId,
          baseRevision: cmd.baseRevision,
          commandHash,
          resolvedRefs: structuredClone(resolved.refs),
          ...(resolved.namedRefs ? { namedRefs: structuredClone(resolved.namedRefs) } : {}),
          resolvedOutcomes: structuredClone(resolved.outcomes),
          evidence: structuredClone(beforeEvidence),
        });

        return {
          ok: true,
          mode: 'PREVIEW',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: cmd.baseRevision,
          previewId,
          resolvedTargets: resolved.outcomes,
          evidence: beforeEvidence,
          ...(previewResult.data ? { data: previewResult.data } : {}),
          rolledBack: false,
        };
      }

      if (!previewResult.shape || previewResult.shape.IsNull()) {
        return {
          ok: false,
          mode: 'PREVIEW',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: cmd.baseRevision,
          resolvedTargets: resolved.outcomes,
          evidence: beforeEvidence,
          error: {
            code: 'KERNEL_EXECUTION_FAILED',
            message: `Adapter "${adapter.type}" preview succeeded but returned no valid solid shape.`,
          },
          rolledBack: false,
        };
      }

      const validationIntent =
        adapter.getValidationIntent?.(cmd.operation) ??
        ('mergeSolids' in cmd.operation && cmd.operation.mergeSolids === false
          ? { expectedKind: 'MULTI_SOLID' as const, expectedSolidCount: { min: 1 } }
          : undefined);
      const evidence = extractBRepEvidence(this.oc, previewResult.shape, {
        beforeEvidence,
        operationType: cmd.operation.type,
        ...(validationIntent ? { intent: validationIntent } : {}),
      });
      const gateRules = adapter.evidenceGateRules ?? DEFAULT_SOLID_EVIDENCE_GATE_RULES;
      const gate = evaluateEvidenceGate(evidence, gateRules);

      if (!gate.passed) {
        return {
          ok: false,
          mode: 'PREVIEW',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: cmd.baseRevision,
          resolvedTargets: resolved.outcomes,
          evidence,
          error: {
            code: 'EVIDENCE_GATE_FAILED',
            message: `Preview evidence gate failed: ${gate.failedChecks.join(', ')}`,
            details: { failedChecks: gate.failedChecks },
          },
          rolledBack: false,
        };
      }

      const previewId = this.createPreviewId(cmd.baseRevision);
      const commandHash = computeCommandHash(cmd);
      this.previewCache.set(previewId, {
        previewId,
        baseRevision: cmd.baseRevision,
        commandHash,
        resolvedRefs: structuredClone(resolved.refs),
        ...(resolved.namedRefs ? { namedRefs: structuredClone(resolved.namedRefs) } : {}),
        resolvedOutcomes: structuredClone(resolved.outcomes),
        evidence: structuredClone(evidence),
      });

      return {
        ok: true,
        mode: 'PREVIEW',
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: cmd.baseRevision,
        previewId,
        resolvedTargets: resolved.outcomes,
        evidence,
        ...(previewResult.data ? { data: previewResult.data } : {}),
        rolledBack: false,
      };
    } finally {
      scope.dispose();
    }
  }

  private executeAdapterCommit(
    adapter: HeadlessOperationAdapter<HeadlessOperation, TopoDS_Shape | null>,
    revManager: RevisionManager,
    prevDoc: DocumentTree,
    targetBodyId: string,
    baseFeatureId: string,
    baseShape: TopoDS_Shape | null,
    cmd: AICommandEnvelope,
    beforeEvidence: BRepEvidenceReport,
    resolved: ResolvedTargetPayload
  ): HeadlessTransactionResult {
    const nextDoc = structuredClone(prevDoc);
    const nextBody = nextDoc.bodies.find((b) => b.id === targetBodyId);
    if (!nextBody) {
      return {
        ok: false,
        mode: 'COMMIT',
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: cmd.baseRevision,
        resolvedTargets: resolved.outcomes,
        error: {
          code: 'BODY_NOT_FOUND',
          message: `Target body "${targetBodyId}" disappeared during commit preparation.`,
        },
        rolledBack: false,
      };
    }

    const buildResult = adapter.buildFeature({
      commandId: cmd.commandId,
      baseFeatureId,
      operation: cmd.operation,
      resolvedRefs: resolved.refs,
      ...(resolved.namedRefs ? { namedRefs: resolved.namedRefs } : {}),
      oc: this.oc,
      baseShape,
      bodyFeatures: nextBody.features,
    });
    if (!buildResult.ok) {
      return {
        ok: false,
        mode: 'COMMIT',
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: cmd.baseRevision,
        resolvedTargets: resolved.outcomes,
        evidence: beforeEvidence,
        error: {
          code: buildResult.code,
          message: buildResult.message,
          ...(buildResult.details ? { details: buildResult.details } : {}),
        },
        rolledBack: false,
      };
    }

    const featureId = buildResult.featureId;
    const featuresToAppend =
      buildResult.features && buildResult.features.length > 0
        ? buildResult.features
        : buildResult.feature
          ? [buildResult.feature]
          : [];

    if (featuresToAppend.length === 0) {
      return {
        ok: false,
        mode: 'COMMIT',
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: cmd.baseRevision,
        featureId,
        resolvedTargets: resolved.outcomes,
        evidence: beforeEvidence,
        error: {
          code: 'PRECHECK_FAILED',
          message: `Adapter "${adapter.type}" returned no features to commit.`,
        },
        rolledBack: false,
      };
    }

    const producesSolid =
      adapter.producesSolidForOperation?.(cmd.operation) ?? adapter.producesSolid ?? true;
    nextBody.features.push(...featuresToAppend);
    if (producesSolid) {
      nextBody.tipFeatureId = featureId;
    }

    const failWithRollback = (
      code: HeadlessErrorCode,
      message: string,
      evidence?: BRepEvidenceReport,
      details?: Record<string, unknown>
    ): HeadlessTransactionResult => {
      const rb = this.rollbackDagToDocument(prevDoc);
      if (!rb.ok) {
        return {
          ok: false,
          mode: 'COMMIT',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: cmd.baseRevision,
          featureId,
          resolvedTargets: resolved.outcomes,
          ...(evidence ? { evidence } : {}),
          error: {
            code: 'ROLLBACK_FAILED',
            message: `${message} | Rollback failed: ${rb.message}`,
            ...(details ? { details } : {}),
          },
          rolledBack: false,
        };
      }
      return {
        ok: false,
        mode: 'COMMIT',
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: cmd.baseRevision,
        featureId,
        resolvedTargets: resolved.outcomes,
        ...(evidence ? { evidence } : {}),
        error: {
          code,
          message,
          ...(details ? { details } : {}),
        },
        rolledBack: true,
      };
    };

    try {
      this.dagEngine.recomputeDocument(nextDoc, this.oc, { skipTessellation: true });
    } catch (err) {
      return failWithRollback('KERNEL_EXECUTION_FAILED', formatErrorMessage(err), beforeEvidence);
    }

    const meta = this.dagEngine.getLastRecomputeMetadata();
    for (const appended of featuresToAppend) {
      const appendedError = meta?.featureErrors?.[appended.id];
      const appendedStatus = meta?.featureStatuses?.[appended.id];
      if (
        appendedError ||
        (appended.id === featureId ? appendedStatus !== 'SUCCESS' : appendedStatus === 'FAILED')
      ) {
        return failWithRollback(
          'KERNEL_EXECUTION_FAILED',
          appendedError ??
            `Feature "${appended.id}" did not succeed (status: ${String(appendedStatus)}).`,
          beforeEvidence
        );
      }
    }

    const extractData = (): Record<string, unknown> | undefined => {
      if (!adapter.extractCommitData) return undefined;
      const dataScope = new OCCTScope();
      try {
        return adapter.extractCommitData({
          oc: this.oc,
          featureId,
          operation: cmd.operation,
          bodyFeatures: nextBody.features,
          dagMetadata: meta,
          getFeatureShape: (id) => this.shapeRegistry.get(id),
          scope: dataScope,
        });
      } finally {
        dataScope.dispose();
      }
    };

    if (!producesSolid) {
      if (cmd.operation.type === 'HELIX') {
        const helixShape = this.shapeRegistry.get(featureId);
        if (!helixShape || helixShape.IsNull()) {
          return failWithRollback(
            'HELIX_KERNEL_FAILED',
            `Committed HELIX feature "${featureId}" produced no valid wire in ShapeRegistry.`,
            beforeEvidence
          );
        }
      } else if (cmd.operation.type.startsWith('SURFACE_')) {
        const surfShape = this.shapeRegistry.get(featureId);
        if (!surfShape || surfShape.IsNull()) {
          return failWithRollback(
            'SURFACE_KERNEL_FAILED',
            `Committed ${cmd.operation.type} feature "${featureId}" produced no valid shape in ShapeRegistry.`,
            beforeEvidence
          );
        }
      }

      const commitData = extractData();
      const committedMeta = revManager.commitNext(cmd.baseRevision, nextDoc, cmd.commandId);
      if (baseShape && !baseShape.IsNull()) {
        this.revisionEvidenceCache.set(committedMeta.revision, {
          bodyId: targetBodyId,
          tipShapeRef: baseShape,
          evidence: createBaselineEvidenceFromReport(beforeEvidence),
        });
      }
      this.previewCache.clear();

      return {
        ok: true,
        mode: 'COMMIT',
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: committedMeta.revision,
        featureId,
        ...(cmd.previewId !== undefined ? { previewId: cmd.previewId } : {}),
        resolvedTargets: resolved.outcomes,
        evidence: beforeEvidence,
        ...(commitData ? { data: commitData } : {}),
        rolledBack: false,
      };
    }

    const newTipShape = this.shapeRegistry.get(featureId);
    if (!newTipShape || newTipShape.IsNull()) {
      return failWithRollback(
        'KERNEL_EXECUTION_FAILED',
        `Committed feature "${featureId}" produced no valid shape in ShapeRegistry.`,
        beforeEvidence
      );
    }

    const validationIntent =
      adapter.getValidationIntent?.(cmd.operation) ??
      ('mergeSolids' in cmd.operation && cmd.operation.mergeSolids === false
        ? { expectedKind: 'MULTI_SOLID' as const, expectedSolidCount: { min: 1 } }
        : undefined);
    const afterEvidence = extractBRepEvidence(this.oc, newTipShape, {
      beforeEvidence,
      operationType: cmd.operation.type,
      ...(validationIntent ? { intent: validationIntent } : {}),
    });
    const gateRules = adapter.evidenceGateRules ?? DEFAULT_SOLID_EVIDENCE_GATE_RULES;
    const gate = evaluateEvidenceGate(afterEvidence, gateRules);
    if (!gate.passed) {
      return failWithRollback(
        'EVIDENCE_GATE_FAILED',
        `Commit evidence gate failed: ${gate.failedChecks.join(', ')}`,
        afterEvidence,
        { failedChecks: gate.failedChecks }
      );
    }

    const commitData = extractData();
    const committedMeta = revManager.commitNext(cmd.baseRevision, nextDoc, cmd.commandId);
    this.revisionEvidenceCache.set(committedMeta.revision, {
      bodyId: targetBodyId,
      tipShapeRef: newTipShape,
      evidence: createBaselineEvidenceFromReport(afterEvidence),
    });
    this.previewCache.clear();

    return {
      ok: true,
      mode: 'COMMIT',
      commandId: cmd.commandId,
      baseRevision: cmd.baseRevision,
      newRevision: committedMeta.revision,
      featureId,
      ...(cmd.previewId !== undefined ? { previewId: cmd.previewId } : {}),
      resolvedTargets: resolved.outcomes,
      evidence: afterEvidence,
      ...(commitData ? { data: commitData } : {}),
      rolledBack: false,
    };
  }

  public rollbackTo(targetRevision: HeadlessRevisionId): HeadlessRollbackResult {
    const startMs = nowMs();
    const revManager = this.ensureInitialized();
    const prevRevision = revManager.getCurrentRevision();
    const result = this.rollbackToInternal(revManager, prevRevision, targetRevision);
    const durationMs = Math.max(0, nowMs() - startMs);
    const evidenceSummary = summarizeEvidenceForAudit(result.evidence);

    this.auditLog.append({
      action: 'ROLLBACK',
      baseRevision: prevRevision,
      newRevision: result.revision,
      ok: result.ok,
      rolledBack: result.ok,
      ...(result.error?.code ? { errorCode: result.error.code } : {}),
      durationMs,
      ...(evidenceSummary ? { evidenceSummary } : {}),
    });

    return result;
  }

  private rollbackToInternal(
    revManager: RevisionManager,
    prevRevision: HeadlessRevisionId,
    targetRevision: HeadlessRevisionId
  ): HeadlessRollbackResult {
    if (!revManager.hasRevision(targetRevision)) {
      return {
        ok: false,
        revision: prevRevision,
        error: {
          code: 'REVISION_CONFLICT',
          message: `Cannot rollback: revision "${targetRevision}" does not exist.`,
        },
      };
    }

    const targetDoc = revManager.getDocumentAt(targetRevision);
    try {
      this.dagEngine.recomputeDocument(targetDoc, this.oc, { skipTessellation: true });
    } catch (err) {
      return {
        ok: false,
        revision: prevRevision,
        error: {
          code: 'ROLLBACK_FAILED',
          message: formatErrorMessage(err),
        },
      };
    }

    let restored: { revision: HeadlessRevisionId; document: DocumentTree };
    try {
      restored = revManager.rollbackTo(targetRevision);
    } catch (err) {
      return {
        ok: false,
        revision: prevRevision,
        error: {
          code: 'ROLLBACK_FAILED',
          message: formatErrorMessage(err),
        },
      };
    }

    this.previewCache.clear();

    const targetBody = this.resolveTargetBody(restored.document);
    const tipSolid = targetBody ? this.resolveBaseSolid(targetBody) : null;
    const evidence = tipSolid
      ? this.getOrExtractBaseEvidence(restored.revision, targetBody!.id, tipSolid.shape)
      : undefined;

    return {
      ok: true,
      revision: restored.revision,
      ...(evidence ? { evidence } : {}),
    };
  }

  private executePartExportOperation(
    prevDoc: DocumentTree,
    targetBody: PartBody,
    currentRevision: HeadlessRevisionId,
    cmd: AICommandEnvelope
  ): HeadlessTransactionResult {
    if (cmd.operation.type !== 'EXPORT') {
      throw new Error('Expected EXPORT operation');
    }
    const op = cmd.operation;
    if (typeof op.featureId === 'object') {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: 'EXPORT',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Unresolved $ref in EXPORT.featureId: "${op.featureId.$ref}".`,
        },
        rolledBack: false,
      };
    }

    let targetFeatureId: string;
    let targetShape: TopoDS_Shape | null;
    if (op.featureId !== undefined) {
      const feat = targetBody.features.find((f) => f.id === op.featureId);
      if (!feat) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'EXPORT',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'FEATURE_NOT_FOUND',
            message: `Feature "${op.featureId}" was not found in body "${targetBody.id}".`,
          },
          rolledBack: false,
        };
      }
      if (feat.isSuppressed) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'EXPORT',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'BASE_SOLID_MISSING',
            message: `Cannot export suppressed feature "${op.featureId}".`,
          },
          rolledBack: false,
        };
      }
      const shape = this.shapeRegistry.get(feat.id);
      if (!shape || shape.IsNull()) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'EXPORT',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'BASE_SOLID_MISSING',
            message: `No valid solid shape found in ShapeRegistry for feature "${op.featureId}".`,
          },
          rolledBack: false,
        };
      }
      targetFeatureId = feat.id;
      targetShape = shape;
    } else {
      const baseSolid = this.resolveBaseSolid(targetBody);
      if (!baseSolid) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'EXPORT',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'BASE_SOLID_MISSING',
            message: `Cannot export ${op.format}: no valid solid shape found in body "${targetBody.id}".`,
          },
          rolledBack: false,
        };
      }
      targetFeatureId = baseSolid.featureId;
      targetShape = baseSolid.shape;
    }

    const baseNameRaw = (prevDoc.name || targetBody.name || 'part')
      .trim()
      .replace(/[^\w.-]+/g, '_');
    const safeBaseName = baseNameRaw.length > 0 ? baseNameRaw : 'part';
    const linearDeflection = op.linearDeflection ?? 0.1;
    const delivery = op.delivery ?? 'BOTH';

    let bytes: Uint8Array;
    let mimeType: string;
    let ext: string;
    let evidence: BRepEvidenceReport;
    let triangleCount: number | undefined;
    let vertexCount: number | undefined;

    if (op.format === 'STEP') {
      const res = exportVerifiedSTEP(this.oc, targetShape);
      if (!res.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'EXPORT',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          ...(res.evidence ? { evidence: res.evidence } : {}),
          error: { code: res.errorCode, message: res.message },
          rolledBack: false,
        };
      }
      bytes = res.data;
      mimeType = 'application/step';
      ext = 'step';
      evidence = res.evidence;
    } else if (op.format === 'STL') {
      const res = exportVerifiedSTL(this.oc, targetShape, targetFeatureId, linearDeflection);
      if (!res.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'EXPORT',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          ...(res.evidence ? { evidence: res.evidence } : {}),
          error: { code: res.errorCode, message: res.message },
          rolledBack: false,
        };
      }
      bytes = new Uint8Array(res.data);
      mimeType = 'model/stl';
      ext = 'stl';
      evidence = res.evidence;
      triangleCount = bytes.byteLength >= 84 ? new DataView(res.data).getUint32(80, true) : 0;
    } else if (op.format === 'OBJ') {
      const res = exportVerifiedOBJ(
        this.oc,
        targetShape,
        targetFeatureId,
        linearDeflection,
        safeBaseName
      );
      if (!res.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'EXPORT',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          ...(res.evidence ? { evidence: res.evidence } : {}),
          error: { code: res.errorCode, message: res.message },
          rolledBack: false,
        };
      }
      bytes = res.data;
      mimeType = 'text/plain';
      ext = 'obj';
      evidence = res.evidence;
      triangleCount = res.triangleCount;
      vertexCount = res.vertexCount;
    } else {
      const res = exportVerifiedGLB(
        this.oc,
        targetShape,
        targetFeatureId,
        linearDeflection,
        safeBaseName
      );
      if (!res.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'EXPORT',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          ...(res.evidence ? { evidence: res.evidence } : {}),
          error: { code: res.errorCode, message: res.message },
          rolledBack: false,
        };
      }
      bytes = new Uint8Array(res.data);
      mimeType = 'model/gltf-binary';
      ext = 'glb';
      evidence = res.evidence;
      triangleCount = res.triangleCount;
      vertexCount = res.vertexCount;
    }

    const base64 = bytesToBase64(bytes);
    const filename = op.filename ?? `${safeBaseName}.${ext}`;

    return {
      ok: true,
      mode: cmd.mode,
      commandId: cmd.commandId,
      operationType: 'EXPORT',
      baseRevision: cmd.baseRevision,
      newRevision: currentRevision,
      featureId: targetFeatureId,
      evidence,
      data: {
        scope: 'part',
        format: op.format,
        filename,
        mimeType,
        byteLength: bytes.byteLength,
        delivery,
        base64,
        ...(delivery === 'DATA_URL' ? { dataUrl: `data:${mimeType};base64,${base64}` } : {}),
        ...(triangleCount !== undefined ? { triangleCount } : {}),
        ...(vertexCount !== undefined ? { vertexCount } : {}),
        ...(op.download !== undefined ? { downloadRequested: op.download } : {}),
      },
      rolledBack: false,
    };
  }

  private executeLifecycleOperation(
    revManager: RevisionManager,
    prevDoc: DocumentTree,
    targetBody: PartBody,
    currentRevision: HeadlessRevisionId,
    cmd: AICommandEnvelope
  ): HeadlessTransactionResult {
    const op = cmd.operation;
    if (
      op.type !== 'EDIT_FEATURE' &&
      op.type !== 'SUPPRESS' &&
      op.type !== 'UNSUPPRESS' &&
      op.type !== 'DELETE_FEATURE'
    ) {
      throw new Error(`Unexpected lifecycle operation "${op.type}".`);
    }

    if (typeof op.featureId === 'object') {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: op.type,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'REF_RESOLUTION_ERROR',
          message: `Unresolved $ref in ${op.type}.featureId: "${op.featureId.$ref}".`,
        },
        rolledBack: false,
      };
    }

    const targetFeatureId = op.featureId;
    const prevBaseSolid = this.resolveBaseSolid(targetBody);
    const beforeEvidence = this.getOrExtractBaseEvidence(
      currentRevision,
      targetBody.id,
      prevBaseSolid?.shape ?? null,
      op.type
    );

    const nextDoc = structuredClone(prevDoc);
    const nextBody = nextDoc.bodies.find((b) => b.id === targetBody.id);
    if (!nextBody) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: op.type,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'BODY_NOT_FOUND',
          message: `Target body "${targetBody.id}" disappeared during lifecycle operation.`,
        },
        rolledBack: false,
      };
    }

    const targetIdx = nextBody.features.findIndex((f) => f.id === targetFeatureId);
    if (targetIdx === -1) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: op.type,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        evidence: beforeEvidence,
        error: {
          code: 'FEATURE_NOT_FOUND',
          message: `Feature "${targetFeatureId}" was not found in body "${targetBody.id}".`,
        },
        rolledBack: false,
      };
    }

    let lifecycleData: Record<string, unknown> = { targetFeatureId };

    if (op.type === 'EDIT_FEATURE') {
      const editRes = applyFeatureParamEdits(
        nextBody.features,
        targetFeatureId,
        op.params,
        op.name
      );
      if (!editRes.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: op.type,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          evidence: beforeEvidence,
          error: {
            code: editRes.code,
            message: editRes.message,
            ...(editRes.details ? { details: editRes.details } : {}),
          },
          rolledBack: false,
        };
      }
      lifecycleData = {
        ...lifecycleData,
        updatedFields: editRes.updatedFields,
        ...(editRes.linkedSketchUpdated
          ? { linkedSketchUpdated: editRes.linkedSketchUpdated }
          : {}),
      };
    } else if (op.type === 'SUPPRESS') {
      const activeDependents = findExplicitDependentFeatures(
        nextBody.features,
        targetFeatureId,
        { excludeSuppressed: true }
      );
      if (activeDependents.length > 0) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: op.type,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          evidence: beforeEvidence,
          error: {
            code: 'FEATURE_HAS_DEPENDENTS',
            message: `Cannot suppress "${targetFeatureId}": active downstream features depend on it (${activeDependents.map((d) => d.dependentFeatureId).join(', ')}).`,
            details: {
              featureId: targetFeatureId,
              dependentFeatureIds: activeDependents.map((d) => d.dependentFeatureId),
              references: activeDependents,
            },
          },
          rolledBack: false,
        };
      }
      nextBody.features[targetIdx].isSuppressed = true;
      nextBody.tipFeatureId = findLastActiveSolidFeatureId(nextBody.features);
      lifecycleData = { ...lifecycleData, isSuppressed: true };
    } else if (op.type === 'UNSUPPRESS') {
      const targetFeat = nextBody.features[targetIdx];
      const suppressedUps = findSuppressedExplicitUpstreamIds(nextBody.features, targetFeat);
      if (suppressedUps.length > 0) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: op.type,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          evidence: beforeEvidence,
          error: {
            code: 'PRECHECK_FAILED',
            message: `Cannot unsuppress "${targetFeatureId}": upstream dependencies are suppressed (${suppressedUps.join(', ')}).`,
            details: {
              featureId: targetFeatureId,
              suppressedUpstreamIds: suppressedUps,
            },
          },
          rolledBack: false,
        };
      }
      targetFeat.isSuppressed = false;
      nextBody.tipFeatureId = findLastActiveSolidFeatureId(nextBody.features);
      lifecycleData = { ...lifecycleData, isSuppressed: false };
    } else {
      // DELETE_FEATURE
      const dependents = findExplicitDependentFeatures(nextBody.features, targetFeatureId);
      if (dependents.length > 0 && !op.cascade) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: op.type,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          evidence: beforeEvidence,
          error: {
            code: 'FEATURE_HAS_DEPENDENTS',
            message: `Cannot delete "${targetFeatureId}": downstream features depend on it (${dependents.map((d) => d.dependentFeatureId).join(', ')}).`,
            details: {
              featureId: targetFeatureId,
              dependentFeatureIds: dependents.map((d) => d.dependentFeatureId),
              references: dependents,
            },
          },
          rolledBack: false,
        };
      }
      const deleteIds = op.cascade
        ? collectCascadeDeleteIds(nextBody.features, targetFeatureId)
        : new Set([targetFeatureId]);
      const deletedFeatureIds = nextBody.features
        .filter((f) => deleteIds.has(f.id))
        .map((f) => f.id);
      nextBody.features = nextBody.features.filter((f) => !deleteIds.has(f.id));
      nextBody.tipFeatureId = findLastActiveSolidFeatureId(nextBody.features);
      lifecycleData = {
        ...lifecycleData,
        deletedFeatureIds,
        cascade: Boolean(op.cascade),
      };
    }

    const failAndRestore = (
      code: HeadlessErrorCode,
      message: string,
      evidence?: BRepEvidenceReport,
      details?: Record<string, unknown>
    ): HeadlessTransactionResult => {
      const rb = this.rollbackDagToDocument(prevDoc);
      const isCommit = cmd.mode === 'COMMIT';
      if (!rb.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: op.type,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          ...(evidence ? { evidence } : {}),
          error: {
            code: 'ROLLBACK_FAILED',
            message: `${message} | Rollback failed: ${rb.message}`,
            ...(details ? { details } : {}),
          },
          rolledBack: false,
        };
      }
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: op.type,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        featureId: targetFeatureId,
        ...(evidence ? { evidence } : {}),
        error: {
          code,
          message,
          ...(details ? { details } : {}),
        },
        rolledBack: isCommit,
      };
    };

    try {
      this.dagEngine.recomputeDocument(nextDoc, this.oc, { skipTessellation: true });
    } catch (err) {
      return failAndRestore('KERNEL_EXECUTION_FAILED', formatErrorMessage(err), beforeEvidence);
    }

    const meta = this.dagEngine.getLastRecomputeMetadata();
    for (const feat of nextBody.features) {
      if (feat.isSuppressed) continue;
      const featError = meta?.featureErrors?.[feat.id];
      const pauseReason = meta?.pausedFeatureIds?.[feat.id];
      const featStatus = meta?.featureStatuses?.[feat.id];
      if (featError || pauseReason || featStatus === 'FAILED') {
        return failAndRestore(
          'KERNEL_EXECUTION_FAILED',
          featError ??
            (pauseReason
              ? `Feature "${feat.id}" paused due to failed upstream "${pauseReason}".`
              : `Feature "${feat.id}" failed during DAG rebuild.`),
          beforeEvidence,
          { failedFeatureId: feat.id }
        );
      }
    }

    const newTipSolid = this.resolveBaseSolid(nextBody);
    if (!newTipSolid) {
      // Allow zero remaining active solids only for SUPPRESS or DELETE_FEATURE
      if (op.type === 'EDIT_FEATURE' || op.type === 'UNSUPPRESS') {
        return failAndRestore(
          'KERNEL_EXECUTION_FAILED',
          `${op.type} on "${targetFeatureId}" resulted in no valid solid shape.`,
          beforeEvidence
        );
      }
    }

    const afterEvidence = extractBRepEvidence(this.oc, newTipSolid?.shape ?? null, {
      beforeEvidence,
      operationType: op.type,
    });

    if (newTipSolid) {
      const gate = evaluateEvidenceGate(afterEvidence, DEFAULT_SOLID_EVIDENCE_GATE_RULES);
      if (!gate.passed) {
        return failAndRestore(
          'EVIDENCE_GATE_FAILED',
          `${op.type} evidence gate failed: ${gate.failedChecks.join(', ')}`,
          afterEvidence,
          { failedChecks: gate.failedChecks }
        );
      }
    }

    const tipFeatureId = newTipSolid?.featureId ?? null;
    lifecycleData.tipFeatureId = tipFeatureId;

    if (cmd.mode === 'PREVIEW') {
      const rb = this.rollbackDagToDocument(prevDoc);
      if (!rb.ok) {
        return {
          ok: false,
          mode: 'PREVIEW',
          commandId: cmd.commandId,
          operationType: op.type,
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: targetFeatureId,
          evidence: afterEvidence,
          error: {
            code: 'ROLLBACK_FAILED',
            message: `Preview sandbox restoration failed: ${rb.message}`,
          },
          rolledBack: false,
        };
      }
      const previewId = this.createPreviewId(currentRevision);
      return {
        ok: true,
        mode: 'PREVIEW',
        commandId: cmd.commandId,
        operationType: op.type,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        featureId: targetFeatureId,
        previewId,
        evidence: afterEvidence,
        data: lifecycleData,
        rolledBack: false,
      };
    }

    const committedMeta = revManager.commitNext(cmd.baseRevision, nextDoc, cmd.commandId);
    this.revisionEvidenceCache.set(committedMeta.revision, {
      bodyId: targetBody.id,
      tipShapeRef: newTipSolid?.shape ?? null,
      evidence: createBaselineEvidenceFromReport(afterEvidence),
    });
    this.previewCache.clear();

    return {
      ok: true,
      mode: 'COMMIT',
      commandId: cmd.commandId,
      operationType: op.type,
      baseRevision: cmd.baseRevision,
      newRevision: committedMeta.revision,
      featureId: targetFeatureId,
      evidence: afterEvidence,
      data: lifecycleData,
      rolledBack: false,
    };
  }

  private executeGlobalVariableOperation(
    revManager: RevisionManager,
    prevDoc: DocumentTree,
    targetBody: PartBody,
    currentRevision: HeadlessRevisionId,
    cmd: AICommandEnvelope
  ): HeadlessTransactionResult {
    const op = cmd.operation;
    if (op.type !== 'GLOBAL_VARIABLE') {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'PRECHECK_FAILED',
          message: `Unexpected operation type "${op.type}" in executeGlobalVariableOperation.`,
        },
        rolledBack: false,
      };
    }

    const applied = evaluateGlobalVariableOperation(prevDoc, op);
    if (!applied.ok) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: 'GLOBAL_VARIABLE',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: applied.code,
          message: applied.message,
          ...(applied.details ? { details: applied.details } : {}),
        },
        rolledBack: false,
      };
    }

    // Read-only actions (LIST / EVALUATE) never mutate document or advance revision
    if (!applied.mutatesDocument || !applied.nextDoc) {
      return {
        ok: true,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: 'GLOBAL_VARIABLE',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        data: applied.data,
        rolledBack: false,
      };
    }

    const nextDoc = applied.nextDoc;
    const needsDagRebuild = applied.affectedSketchIds.length > 0;
    const nextBody = nextDoc.bodies.find((b) => b.id === targetBody.id) ?? nextDoc.bodies[0];

    const failAndRestore = (
      code: HeadlessErrorCode,
      message: string,
      details?: Record<string, unknown>
    ): HeadlessTransactionResult => {
      const rb = needsDagRebuild ? this.rollbackDagToDocument(prevDoc) : { ok: true as const };
      const isCommit = cmd.mode === 'COMMIT';
      if (!rb.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'GLOBAL_VARIABLE',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          error: {
            code: 'ROLLBACK_FAILED',
            message: `${message} | Rollback failed: ${rb.message}`,
            ...(details ? { details } : {}),
          },
          rolledBack: false,
        };
      }
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: 'GLOBAL_VARIABLE',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code,
          message,
          ...(details ? { details } : {}),
        },
        rolledBack: isCommit && needsDagRebuild,
      };
    };

    let afterEvidence: BRepEvidenceReport | undefined;
    if (needsDagRebuild) {
      // 全域變數變更影響草圖公式約束時，須先透過 PlaneGCS 重新求解受影響草圖幾何，再觸發 DAG 3D 重建
      if (this.sketchSolver) {
        const affectedSet = new Set(applied.affectedSketchIds);
        for (const body of nextDoc.bodies) {
          for (const feat of body.features) {
            if (feat.type !== 'SKETCH' || !affectedSet.has(feat.id)) continue;
            try {
              const solveRes = this.sketchSolver.solve(feat.entities, feat.constraints);
              if (
                solveRes.status === 'OVER_CONSTRAINED' ||
                solveRes.status === 'FAILED' ||
                solveRes.conflictingConstraints.length > 0
              ) {
                return failAndRestore(
                  'SKETCH_SOLVE_FAILED',
                  `Sketch "${feat.id}" failed to re-solve after global variable update (${solveRes.status}).`,
                  {
                    failedSketchId: feat.id,
                    status: solveRes.status,
                    conflictingConstraints: solveRes.conflictingConstraints,
                  }
                );
              }
              feat.entities = solveRes.entities;
            } catch (err) {
              return failAndRestore(
                'SKETCH_SOLVE_FAILED',
                `Sketch "${feat.id}" solver threw after global variable update: ${formatErrorMessage(err)}`,
                { failedSketchId: feat.id }
              );
            }
          }
        }
      }

      const beforeSolid = this.resolveBaseSolid(targetBody);
      const beforeEvidence = beforeSolid
        ? this.getOrExtractBaseEvidence(currentRevision, targetBody.id, beforeSolid.shape)
        : undefined;
      try {
        this.dagEngine.recomputeDocument(nextDoc, this.oc, { skipTessellation: true });
      } catch (err) {
        return failAndRestore('KERNEL_EXECUTION_FAILED', formatErrorMessage(err));
      }

      const meta = this.dagEngine.getLastRecomputeMetadata();
      for (const body of nextDoc.bodies) {
        for (const feat of body.features) {
          if (feat.isSuppressed) continue;
          const featError = meta?.featureErrors?.[feat.id];
          const pauseReason = meta?.pausedFeatureIds?.[feat.id];
          const featStatus = meta?.featureStatuses?.[feat.id];
          if (featError || pauseReason || featStatus === 'FAILED') {
            return failAndRestore(
              'KERNEL_EXECUTION_FAILED',
              featError ??
                (pauseReason
                  ? `Feature "${feat.id}" paused due to failed upstream "${pauseReason}".`
                  : `Feature "${feat.id}" failed during DAG rebuild after variable update.`),
              { failedFeatureId: feat.id }
            );
          }
        }
      }
      const newTipSolid = nextBody ? this.resolveBaseSolid(nextBody) : null;
      if (newTipSolid) {
        afterEvidence = extractBRepEvidence(this.oc, newTipSolid.shape, {
          beforeEvidence,
          operationType: 'GLOBAL_VARIABLE',
        });
      }
    }

    if (cmd.mode === 'PREVIEW') {
      if (needsDagRebuild) {
        const rb = this.rollbackDagToDocument(prevDoc);
        if (!rb.ok) {
          return {
            ok: false,
            mode: 'PREVIEW',
            commandId: cmd.commandId,
            operationType: 'GLOBAL_VARIABLE',
            baseRevision: cmd.baseRevision,
            newRevision: currentRevision,
            error: {
              code: 'ROLLBACK_FAILED',
              message: `Preview sandbox restoration failed: ${rb.message}`,
            },
            rolledBack: false,
          };
        }
      }
      return {
        ok: true,
        mode: 'PREVIEW',
        commandId: cmd.commandId,
        operationType: 'GLOBAL_VARIABLE',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        previewId: this.createPreviewId(currentRevision),
        ...(afterEvidence ? { evidence: afterEvidence } : {}),
        data: applied.data,
        rolledBack: false,
      };
    }

    const committedMeta = revManager.commitNext(cmd.baseRevision, nextDoc, cmd.commandId);
    if (afterEvidence && nextBody) {
      const newTipSolid = this.resolveBaseSolid(nextBody);
      this.revisionEvidenceCache.set(committedMeta.revision, {
        bodyId: nextBody.id,
        tipShapeRef: newTipSolid?.shape ?? null,
        evidence: createBaselineEvidenceFromReport(afterEvidence),
      });
    }
    this.previewCache.clear();

    return {
      ok: true,
      mode: 'COMMIT',
      commandId: cmd.commandId,
      operationType: 'GLOBAL_VARIABLE',
      baseRevision: cmd.baseRevision,
      newRevision: committedMeta.revision,
      ...(afterEvidence ? { evidence: afterEvidence } : {}),
      data: applied.data,
      rolledBack: false,
    };
  }

  private executeSketchOperation(
    revManager: RevisionManager,
    prevDoc: DocumentTree,
    targetBody: PartBody,
    currentRevision: HeadlessRevisionId,
    cmd: AICommandEnvelope
  ): HeadlessTransactionResult {
    const op = cmd.operation;
    if (op.type !== 'SKETCH') {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: 'PRECHECK_FAILED',
          message: `Unexpected operation type "${op.type}" in executeSketchOperation.`,
        },
        rolledBack: false,
      };
    }

    const baseSolid = this.resolveBaseSolid(targetBody);
    const scope = new OCCTScope();
    let applied;
    try {
      applied = evaluateSketchOperation({
        doc: prevDoc,
        bodyId: targetBody.id,
        operation: op,
        commandId: cmd.commandId,
        oc: this.oc,
        baseShape: baseSolid?.shape ?? null,
        baseFeatureId: baseSolid?.featureId ?? '',
        solver: this.sketchSolver,
        scope,
      });
    } finally {
      scope.dispose();
    }

    if (!applied.ok) {
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: 'SKETCH',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        error: {
          code: applied.code,
          message: applied.message,
          ...(applied.details ? { details: applied.details } : {}),
        },
        rolledBack: false,
      };
    }

    // Read-only action (INSPECT) never mutates document or advances revision
    if (!applied.mutatesDocument || !applied.nextDoc) {
      return {
        ok: true,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: 'SKETCH',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        featureId: applied.sketchId,
        data: applied.data,
        rolledBack: false,
      };
    }

    const nextDoc = applied.nextDoc;
    const needsDagRebuild = applied.needsDagRebuild;
    const nextBody = nextDoc.bodies.find((b) => b.id === targetBody.id) ?? nextDoc.bodies[0];

    const failAndRestore = (
      code: HeadlessErrorCode,
      message: string,
      details?: Record<string, unknown>
    ): HeadlessTransactionResult => {
      const rb = needsDagRebuild ? this.rollbackDagToDocument(prevDoc) : { ok: true as const };
      const isCommit = cmd.mode === 'COMMIT';
      if (!rb.ok) {
        return {
          ok: false,
          mode: cmd.mode,
          commandId: cmd.commandId,
          operationType: 'SKETCH',
          baseRevision: cmd.baseRevision,
          newRevision: currentRevision,
          featureId: applied.sketchId,
          error: {
            code: 'ROLLBACK_FAILED',
            message: `${message} | Rollback failed: ${rb.message}`,
            ...(details ? { details } : {}),
          },
          rolledBack: false,
        };
      }
      return {
        ok: false,
        mode: cmd.mode,
        commandId: cmd.commandId,
        operationType: 'SKETCH',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        featureId: applied.sketchId,
        error: {
          code,
          message,
          ...(details ? { details } : {}),
        },
        rolledBack: isCommit && needsDagRebuild,
      };
    };

    let afterEvidence: BRepEvidenceReport | undefined;
    if (needsDagRebuild) {
      const beforeEvidence = baseSolid
        ? this.getOrExtractBaseEvidence(currentRevision, targetBody.id, baseSolid.shape)
        : undefined;
      try {
        this.dagEngine.recomputeDocument(nextDoc, this.oc, { skipTessellation: true });
      } catch (err) {
        return failAndRestore('KERNEL_EXECUTION_FAILED', formatErrorMessage(err));
      }

      const meta = this.dagEngine.getLastRecomputeMetadata();
      for (const body of nextDoc.bodies) {
        for (const feat of body.features) {
          if (feat.isSuppressed) continue;
          const featError = meta?.featureErrors?.[feat.id];
          const pauseReason = meta?.pausedFeatureIds?.[feat.id];
          const featStatus = meta?.featureStatuses?.[feat.id];
          if (featError || pauseReason || featStatus === 'FAILED') {
            return failAndRestore(
              'KERNEL_EXECUTION_FAILED',
              featError ??
                (pauseReason
                  ? `Feature "${feat.id}" paused due to failed upstream "${pauseReason}".`
                  : `Feature "${feat.id}" failed during DAG rebuild after sketch update.`),
              { failedFeatureId: feat.id }
            );
          }
        }
      }
      const newTipSolid = nextBody ? this.resolveBaseSolid(nextBody) : null;
      if (newTipSolid) {
        afterEvidence = extractBRepEvidence(this.oc, newTipSolid.shape, {
          beforeEvidence,
          operationType: 'SKETCH',
        });
      }
    }

    if (cmd.mode === 'PREVIEW') {
      if (needsDagRebuild) {
        const rb = this.rollbackDagToDocument(prevDoc);
        if (!rb.ok) {
          return {
            ok: false,
            mode: 'PREVIEW',
            commandId: cmd.commandId,
            operationType: 'SKETCH',
            baseRevision: cmd.baseRevision,
            newRevision: currentRevision,
            featureId: applied.sketchId,
            error: {
              code: 'ROLLBACK_FAILED',
              message: `Preview sandbox restoration failed: ${rb.message}`,
            },
            rolledBack: false,
          };
        }
      }
      return {
        ok: true,
        mode: 'PREVIEW',
        commandId: cmd.commandId,
        operationType: 'SKETCH',
        baseRevision: cmd.baseRevision,
        newRevision: currentRevision,
        previewId: this.createPreviewId(currentRevision),
        featureId: applied.sketchId,
        ...(afterEvidence ? { evidence: afterEvidence } : {}),
        data: applied.data,
        rolledBack: false,
      };
    }

    const committedMeta = revManager.commitNext(cmd.baseRevision, nextDoc, cmd.commandId);
    if (afterEvidence && nextBody) {
      const newTipSolid = this.resolveBaseSolid(nextBody);
      this.revisionEvidenceCache.set(committedMeta.revision, {
        bodyId: nextBody.id,
        tipShapeRef: newTipSolid?.shape ?? null,
        evidence: createBaselineEvidenceFromReport(afterEvidence),
      });
    }
    this.previewCache.clear();

    return {
      ok: true,
      mode: 'COMMIT',
      commandId: cmd.commandId,
      operationType: 'SKETCH',
      baseRevision: cmd.baseRevision,
      newRevision: committedMeta.revision,
      featureId: applied.sketchId,
      ...(afterEvidence ? { evidence: afterEvidence } : {}),
      data: applied.data,
      rolledBack: false,
    };
  }

  public dispose(): void {
    this.previewCache.clear();
    this.revisionEvidenceCache.clear();
    this.dagEngine.clearFingerprints();
    this.dagEngine.clearFeatureTools();
    this.dagEngine.clearDocumentContext();
    this.shapeRegistry.clear();
  }
}
