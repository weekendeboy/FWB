/**
 * Headless Geometry Transaction Pipeline — 不可變交易稽核日誌
 * File: FreeWebCad/src/workers/cad/headless/auditLog.ts
 *
 * 所有紀錄皆為純 JSON 可序列化物件，並於寫入與讀取時進行深拷貝，防止外部突變。
 */

import type {
  BRepEvidenceReport,
  HeadlessAuditAction,
  HeadlessAuditEvidenceSummary,
  HeadlessAuditLogEntry,
  HeadlessErrorCode,
  HeadlessOperation,
  HeadlessRevisionId,
} from '../../../types/headless';

export interface HeadlessAuditLogAppendInput {
  timestampIso?: string;
  action: HeadlessAuditAction;
  commandId?: string;
  operationType?: HeadlessOperation['type'];
  baseRevision: HeadlessRevisionId;
  newRevision: HeadlessRevisionId;
  ok: boolean;
  rolledBack: boolean;
  errorCode?: HeadlessErrorCode;
  durationMs: number;
  evidenceSummary?: HeadlessAuditEvidenceSummary;
}

function sanitizeFiniteNumber(value: number, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Object.is(value, -0) ? 0 : value;
}

function cloneEntry(entry: HeadlessAuditLogEntry): HeadlessAuditLogEntry {
  const copy: HeadlessAuditLogEntry = {
    seq: entry.seq,
    timestampIso: entry.timestampIso,
    action: entry.action,
    baseRevision: entry.baseRevision,
    newRevision: entry.newRevision,
    ok: entry.ok,
    rolledBack: entry.rolledBack,
    durationMs: entry.durationMs,
  };
  if (entry.commandId !== undefined) {
    copy.commandId = entry.commandId;
  }
  if (entry.operationType !== undefined) {
    copy.operationType = entry.operationType;
  }
  if (entry.errorCode !== undefined) {
    copy.errorCode = entry.errorCode;
  }
  if (entry.evidenceSummary !== undefined) {
    copy.evidenceSummary = {
      valid: entry.evidenceSummary.valid,
      solidCount: entry.evidenceSummary.solidCount,
      faceCount: entry.evidenceSummary.faceCount,
      volume: entry.evidenceSummary.volume,
      volumeDelta: entry.evidenceSummary.volumeDelta,
    };
  }
  return copy;
}

/**
 * 將完整 BRepEvidenceReport 壓縮為稽核日誌摘要（保證純 JSON 且無 NaN / Infinity）。
 */
export function summarizeEvidenceForAudit(
  evidence: BRepEvidenceReport | undefined
): HeadlessAuditEvidenceSummary | undefined {
  if (!evidence) {
    return undefined;
  }
  return {
    valid: Boolean(evidence.valid ?? evidence.passed),
    solidCount: sanitizeFiniteNumber(evidence.solidCount ?? evidence.after.solidCount, 0),
    faceCount: sanitizeFiniteNumber(evidence.faceCount ?? evidence.after.faceCount, 0),
    volume: sanitizeFiniteNumber(evidence.volume ?? evidence.after.volume, 0),
    volumeDelta: sanitizeFiniteNumber(evidence.delta.volumeDelta, 0),
  };
}

export class HeadlessAuditLog {
  private entries: HeadlessAuditLogEntry[] = [];
  private seqCounter = 0;

  public append(input: HeadlessAuditLogAppendInput): HeadlessAuditLogEntry {
    this.seqCounter += 1;
    const rawDuration = sanitizeFiniteNumber(input.durationMs, 0);
    const entry: HeadlessAuditLogEntry = {
      seq: this.seqCounter,
      timestampIso: input.timestampIso ?? new Date().toISOString(),
      action: input.action,
      baseRevision: input.baseRevision,
      newRevision: input.newRevision,
      ok: input.ok,
      rolledBack: input.rolledBack,
      durationMs: rawDuration >= 0 ? rawDuration : 0,
    };

    if (input.commandId !== undefined) {
      entry.commandId = input.commandId;
    }
    if (input.operationType !== undefined) {
      entry.operationType = input.operationType;
    }
    if (input.errorCode !== undefined) {
      entry.errorCode = input.errorCode;
    }
    if (input.evidenceSummary !== undefined) {
      entry.evidenceSummary = {
        valid: Boolean(input.evidenceSummary.valid),
        solidCount: sanitizeFiniteNumber(input.evidenceSummary.solidCount, 0),
        faceCount: sanitizeFiniteNumber(input.evidenceSummary.faceCount, 0),
        volume: sanitizeFiniteNumber(input.evidenceSummary.volume, 0),
        volumeDelta: sanitizeFiniteNumber(input.evidenceSummary.volumeDelta, 0),
      };
    }

    this.entries.push(entry);
    return cloneEntry(entry);
  }

  public getEntries(): readonly HeadlessAuditLogEntry[] {
    return this.entries.map((entry) => cloneEntry(entry));
  }

  public toJSON(): HeadlessAuditLogEntry[] {
    return this.entries.map((entry) => cloneEntry(entry));
  }

  public clear(): void {
    this.entries = [];
    this.seqCounter = 0;
  }
}
