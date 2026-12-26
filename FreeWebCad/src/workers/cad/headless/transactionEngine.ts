/**
 * Headless Geometry Transaction Pipeline — Transaction Engine
 * File: FreeWebCad/src/workers/cad/headless/transactionEngine.ts
 *
 * 串接完整交易管線：
 * Schema 驗證 → baseRevision 樂觀鎖 → 定位 Body / 基底實體 → Semantic TopoReference Resolver
 * → (PREVIEW 純沙盒試算 / COMMIT 經 DAGEngine 重算) → B-Rep Evidence Gate → 失敗自動 Rollback
 */

import type { DocumentTree, PartBody } from '../../../types/document';
import { isSolidFeature, type FilletFeature } from '../../../types/features';
import type {
  AICommandEnvelope,
  BRepEvidenceReport,
  HeadlessCommandMode,
  HeadlessErrorCode,
  HeadlessRevisionId,
  HeadlessTransactionResult,
  RevisionSnapshotMeta,
} from '../../../types/headless';
import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { DAGEngine } from '../DAGEngine';
import { OCCTScope } from '../OCCTScope';
import { ShapeRegistry } from '../ShapeRegistry';
import { validateAndPrecheckFilletInput } from '../executors/dressupModifyExecutor';
import { makeFilletChamfer } from '../operations/makeFilletChamfer';
import { cloneShapeWithoutTriangulation } from '../operations/tessellation/triangulationCleaner';
import { evaluateEvidenceGate, extractBRepEvidence } from './brepEvidence';
import { validateAICommand } from './commandSchema';
import { RevisionManager } from './revisionManager';
import { resolveSemanticSelectors } from './semanticTopoResolver';

const SOLID_EVIDENCE_GATE_RULES = {
  requireValidBRep: true,
  requirePositiveVolume: true,
  forbidOpenEdges: true,
  forbidNonManifoldEdges: true,
} as const;

export interface HeadlessTransactionEngineOptions {
  oc: OpenCascadeInstance;
  initialDoc?: DocumentTree;
  shapeRegistry?: ShapeRegistry;
  dagEngine?: DAGEngine;
  revisionManager?: RevisionManager;
}

export interface HeadlessRollbackResult {
  ok: boolean;
  revision: HeadlessRevisionId;
  evidence?: BRepEvidenceReport;
  error?: {
    code: HeadlessErrorCode;
    message: string;
  };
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

function extractRawMeta(rawCommand: unknown): {
  commandId: string;
  baseRevision: HeadlessRevisionId;
  mode: HeadlessCommandMode;
} {
  if (!isPlainObject(rawCommand)) {
    return { commandId: '', baseRevision: '', mode: 'PREVIEW' };
  }
  const commandId = typeof rawCommand.commandId === 'string' ? rawCommand.commandId : '';
  const baseRevision = typeof rawCommand.baseRevision === 'string' ? rawCommand.baseRevision : '';
  const mode: HeadlessCommandMode = rawCommand.mode === 'COMMIT' ? 'COMMIT' : 'PREVIEW';
  return { commandId, baseRevision, mode };
}

export class HeadlessTransactionEngine {
  private readonly oc: OpenCascadeInstance;
  private readonly shapeRegistry: ShapeRegistry;
  private readonly dagEngine: DAGEngine;
  private revisionManager: RevisionManager | null = null;

  constructor(options: HeadlessTransactionEngineOptions) {
    this.oc = options.oc;
    this.shapeRegistry = options.shapeRegistry ?? new ShapeRegistry();
    this.dagEngine = options.dagEngine ?? new DAGEngine(this.shapeRegistry);

    if (options.revisionManager) {
      this.revisionManager = options.revisionManager;
      const doc = options.initialDoc ?? options.revisionManager.getCurrentDocument();
      this.dagEngine.recomputeDocument(doc, this.oc);
    } else if (options.initialDoc) {
      this.initialize(options.initialDoc);
    }
  }

  public initialize(initialDoc: DocumentTree): void {
    this.dagEngine.clearFingerprints();
    this.dagEngine.clearFeatureTools();
    this.dagEngine.clearDocumentContext();
    this.shapeRegistry.clear();

    const manager = new RevisionManager(initialDoc);
    this.dagEngine.recomputeDocument(manager.getCurrentDocument(), this.oc);
    this.revisionManager = manager;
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
      this.dagEngine.recomputeDocument(prevDoc, this.oc);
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

    // 3. 定位目標 Body 與基底實體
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

    const baseSolid = this.resolveBaseSolid(targetBody);
    if (!baseSolid) {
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

    // 4. 擷取 beforeEvidence
    const beforeEvidence = extractBRepEvidence(this.oc, baseSolid.shape);

    // 5. Semantic 拓撲解析
    const resolved = resolveSemanticSelectors(
      this.oc,
      baseSolid.shape,
      baseSolid.featureId,
      cmd.operation.targets
    );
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

    // 6. 依 mode 分流執行
    if (cmd.mode === 'PREVIEW') {
      return this.executeFilletPreview(cmd, baseSolid.shape, beforeEvidence, resolved);
    }

    return this.executeFilletCommit(
      revManager,
      prevDoc,
      targetBody.id,
      baseSolid.featureId,
      cmd,
      beforeEvidence,
      resolved
    );
  }

  private executeFilletPreview(
    cmd: AICommandEnvelope,
    baseShape: TopoDS_Shape,
    beforeEvidence: BRepEvidenceReport,
    resolved: ReturnType<typeof resolveSemanticSelectors>
  ): HeadlessTransactionResult {
    const scope = new OCCTScope();
    try {
      const clonedBase = cloneShapeWithoutTriangulation(this.oc, baseShape, scope);
      const filletOp = cmd.operation;

      try {
        validateAndPrecheckFilletInput(this.oc, {
          baseShape: clonedBase,
          mode: filletOp.mode ?? 'CONSTANT',
          radius: filletOp.radius,
          targetEdges: resolved.refs,
          scope,
          prefix: `HeadlessFilletPreview(${cmd.commandId})`,
          resolveTnpRefs: true,
        });
      } catch (err) {
        return {
          ok: false,
          mode: 'PREVIEW',
          commandId: cmd.commandId,
          baseRevision: cmd.baseRevision,
          newRevision: cmd.baseRevision,
          resolvedTargets: resolved.outcomes,
          evidence: beforeEvidence,
          error: {
            code: 'PRECHECK_FAILED',
            message: formatErrorMessage(err),
          },
          rolledBack: false,
        };
      }

      let previewSolid: TopoDS_Shape;
      try {
        previewSolid = makeFilletChamfer(
          this.oc,
          {
            type: 'FILLET',
            baseShape: clonedBase,
            mode: filletOp.mode ?? 'CONSTANT',
            radius: filletOp.radius,
            targetEdges: resolved.refs,
            ...(filletOp.tangentPropagation !== undefined
              ? { tangentPropagation: filletOp.tangentPropagation }
              : {}),
          },
          scope
        );
      } catch (err) {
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
            message: formatErrorMessage(err),
          },
          rolledBack: false,
        };
      }

      const evidence = extractBRepEvidence(this.oc, previewSolid, { beforeEvidence });
      const gate = evaluateEvidenceGate(evidence, SOLID_EVIDENCE_GATE_RULES);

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

      return {
        ok: true,
        mode: 'PREVIEW',
        commandId: cmd.commandId,
        baseRevision: cmd.baseRevision,
        newRevision: cmd.baseRevision,
        resolvedTargets: resolved.outcomes,
        evidence,
        rolledBack: false,
      };
    } finally {
      scope.dispose();
    }
  }

  private executeFilletCommit(
    revManager: RevisionManager,
    prevDoc: DocumentTree,
    targetBodyId: string,
    baseFeatureId: string,
    cmd: AICommandEnvelope,
    beforeEvidence: BRepEvidenceReport,
    resolved: ReturnType<typeof resolveSemanticSelectors>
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

    const filletOp = cmd.operation;
    const featureId = filletOp.featureId ?? `fillet-${cmd.commandId}`;
    const newFeature: FilletFeature = {
      id: featureId,
      name: filletOp.name ?? `Fillet_${featureId}`,
      type: 'FILLET',
      isVisible: true,
      isSuppressed: false,
      parentFeatureId: baseFeatureId,
      mode: filletOp.mode ?? 'CONSTANT',
      radius: filletOp.radius,
      targetEdges: resolved.refs,
      ...(filletOp.tangentPropagation !== undefined
        ? { tangentPropagation: filletOp.tangentPropagation }
        : {}),
    };

    nextBody.features.push(newFeature);
    nextBody.tipFeatureId = featureId;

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
      this.dagEngine.recomputeDocument(nextDoc, this.oc);
    } catch (err) {
      return failWithRollback('KERNEL_EXECUTION_FAILED', formatErrorMessage(err), beforeEvidence);
    }

    const meta = this.dagEngine.getLastRecomputeMetadata();
    const featureStatus = meta?.featureStatuses?.[featureId];
    const featureError = meta?.featureErrors?.[featureId];

    if (featureError || featureStatus !== 'SUCCESS') {
      return failWithRollback(
        'KERNEL_EXECUTION_FAILED',
        featureError ?? `Feature "${featureId}" did not succeed (status: ${String(featureStatus)}).`,
        beforeEvidence
      );
    }

    const newTipShape = this.shapeRegistry.get(featureId);
    if (!newTipShape || newTipShape.IsNull()) {
      return failWithRollback(
        'KERNEL_EXECUTION_FAILED',
        `Committed feature "${featureId}" produced no valid shape in ShapeRegistry.`,
        beforeEvidence
      );
    }

    const afterEvidence = extractBRepEvidence(this.oc, newTipShape, { beforeEvidence });
    const gate = evaluateEvidenceGate(afterEvidence, SOLID_EVIDENCE_GATE_RULES);
    if (!gate.passed) {
      return failWithRollback(
        'EVIDENCE_GATE_FAILED',
        `Commit evidence gate failed: ${gate.failedChecks.join(', ')}`,
        afterEvidence,
        { failedChecks: gate.failedChecks }
      );
    }

    const committedMeta = revManager.commitNext(cmd.baseRevision, nextDoc, cmd.commandId);
    return {
      ok: true,
      mode: 'COMMIT',
      commandId: cmd.commandId,
      baseRevision: cmd.baseRevision,
      newRevision: committedMeta.revision,
      featureId,
      resolvedTargets: resolved.outcomes,
      evidence: afterEvidence,
      rolledBack: false,
    };
  }

  public rollbackTo(targetRevision: HeadlessRevisionId): HeadlessRollbackResult {
    const revManager = this.ensureInitialized();
    const prevRevision = revManager.getCurrentRevision();

    let restored: { revision: HeadlessRevisionId; document: DocumentTree };
    try {
      restored = revManager.rollbackTo(targetRevision);
    } catch (err) {
      return {
        ok: false,
        revision: prevRevision,
        error: {
          code: 'REVISION_CONFLICT',
          message: formatErrorMessage(err),
        },
      };
    }

    try {
      this.dagEngine.recomputeDocument(restored.document, this.oc);
    } catch (err) {
      return {
        ok: false,
        revision: restored.revision,
        error: {
          code: 'ROLLBACK_FAILED',
          message: formatErrorMessage(err),
        },
      };
    }

    const targetBody = this.resolveTargetBody(restored.document);
    const tipSolid = targetBody ? this.resolveBaseSolid(targetBody) : null;
    const evidence = tipSolid ? extractBRepEvidence(this.oc, tipSolid.shape) : undefined;

    return {
      ok: true,
      revision: restored.revision,
      ...(evidence ? { evidence } : {}),
    };
  }

  public dispose(): void {
    this.dagEngine.clearFingerprints();
    this.dagEngine.clearFeatureTools();
    this.dagEngine.clearDocumentContext();
    this.shapeRegistry.clear();
  }
}
