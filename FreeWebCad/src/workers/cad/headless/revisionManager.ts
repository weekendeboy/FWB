import type { DocumentTree } from '../../../types/document';
import type { HeadlessRevisionId, RevisionSnapshotMeta } from '../../../types/headless';

export type BaseRevisionCheckResult =
  | { ok: true }
  | { ok: false; currentRevision: HeadlessRevisionId; message: string };

export class RevisionConflictError extends Error {
  public readonly code = 'REVISION_CONFLICT' as const;
  public readonly expectedRevision: HeadlessRevisionId;
  public readonly currentRevision: HeadlessRevisionId;

  constructor(
    expectedRevision: HeadlessRevisionId,
    currentRevision: HeadlessRevisionId,
    message: string
  ) {
    super(message);
    this.name = 'RevisionConflictError';
    this.expectedRevision = expectedRevision;
    this.currentRevision = currentRevision;
  }
}

function cloneDocument(doc: DocumentTree): DocumentTree {
  return structuredClone(doc);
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
 * 純 TypeScript 確定性雙軌 32-bit FNV-1a 雜湊（不依賴 Node crypto，可於瀏覽器 Web Worker 與 Node 同步運作）。
 */
export function computeDocumentHash(doc: DocumentTree): string {
  const serialized = canonicalizeValue(doc);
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

  return `fnv1a64-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * 不可變快照與樂觀鎖 baseRevision 管理器。
 * - 所有進出 DocumentTree 皆執行深拷貝，避免外部突變污染歷史快照。
 * - rollbackTo 僅切換當前指針，不會刪除或覆寫既有快照；後續 commitNext 仍單調遞增 revision 編號。
 */
export class RevisionManager {
  private readonly snapshots = new Map<HeadlessRevisionId, DocumentTree>();
  private readonly history: RevisionSnapshotMeta[] = [];
  private currentRevision: HeadlessRevisionId;
  private nextSeq: number;

  constructor(initialDoc: DocumentTree) {
    const snapshot = cloneDocument(initialDoc);
    const initialRevision: HeadlessRevisionId = 'rev-0';
    this.snapshots.set(initialRevision, snapshot);
    this.currentRevision = initialRevision;
    this.nextSeq = 1;
    this.history.push({
      revision: initialRevision,
      parentRevision: null,
      commandId: null,
      docHash: computeDocumentHash(snapshot),
      timestampIso: new Date().toISOString(),
    });
  }

  public getCurrentRevision(): HeadlessRevisionId {
    return this.currentRevision;
  }

  public getCurrentDocument(): DocumentTree {
    return this.getDocumentAt(this.currentRevision);
  }

  public hasRevision(revision: HeadlessRevisionId): boolean {
    return this.snapshots.has(revision);
  }

  public getDocumentAt(revision: HeadlessRevisionId): DocumentTree {
    const doc = this.snapshots.get(revision);
    if (!doc) {
      throw new Error(`Snapshot missing for revision "${revision}".`);
    }
    return cloneDocument(doc);
  }

  public getHistory(): readonly RevisionSnapshotMeta[] {
    return this.history.map((meta) => ({ ...meta }));
  }

  public assertBaseRevision(baseRevision: HeadlessRevisionId): BaseRevisionCheckResult {
    if (baseRevision === this.currentRevision) {
      return { ok: true };
    }
    return {
      ok: false,
      currentRevision: this.currentRevision,
      message: `Revision conflict: command expected "${baseRevision}", but current revision is "${this.currentRevision}".`,
    };
  }

  public commitNext(
    baseRevision: HeadlessRevisionId,
    nextDoc: DocumentTree,
    commandId: string
  ): RevisionSnapshotMeta {
    const check = this.assertBaseRevision(baseRevision);
    if (!check.ok) {
      throw new RevisionConflictError(baseRevision, check.currentRevision, check.message);
    }
    if (typeof commandId !== 'string' || commandId.trim().length === 0) {
      throw new Error('commandId must be a non-empty string.');
    }

    const newRevision: HeadlessRevisionId = `rev-${this.nextSeq}`;
    this.nextSeq += 1;

    const snapshot = cloneDocument(nextDoc);
    this.snapshots.set(newRevision, snapshot);

    const meta: RevisionSnapshotMeta = {
      revision: newRevision,
      parentRevision: baseRevision,
      commandId,
      docHash: computeDocumentHash(snapshot),
      timestampIso: new Date().toISOString(),
    };
    this.history.push(meta);
    this.currentRevision = newRevision;
    return { ...meta };
  }

  public rollbackTo(targetRevision: HeadlessRevisionId): {
    revision: HeadlessRevisionId;
    document: DocumentTree;
  } {
    const snapshot = this.snapshots.get(targetRevision);
    if (!snapshot) {
      throw new Error(`Cannot rollback: revision "${targetRevision}" does not exist.`);
    }
    this.currentRevision = targetRevision;
    return {
      revision: targetRevision,
      document: cloneDocument(snapshot),
    };
  }

  public createCheckpoint(): {
    snapshots: Map<HeadlessRevisionId, DocumentTree>;
    history: RevisionSnapshotMeta[];
    currentRevision: HeadlessRevisionId;
    nextSeq: number;
  } {
    const snapshots = new Map<HeadlessRevisionId, DocumentTree>();
    for (const [rev, doc] of this.snapshots.entries()) {
      snapshots.set(rev, cloneDocument(doc));
    }
    return {
      snapshots,
      history: this.history.map((meta) => ({ ...meta })),
      currentRevision: this.currentRevision,
      nextSeq: this.nextSeq,
    };
  }

  public restoreCheckpoint(checkpoint: {
    snapshots: Map<HeadlessRevisionId, DocumentTree>;
    history: RevisionSnapshotMeta[];
    currentRevision: HeadlessRevisionId;
    nextSeq: number;
  }): void {
    this.snapshots.clear();
    for (const [rev, doc] of checkpoint.snapshots.entries()) {
      this.snapshots.set(rev, cloneDocument(doc));
    }
    this.history.length = 0;
    for (const meta of checkpoint.history) {
      this.history.push({ ...meta });
    }
    this.currentRevision = checkpoint.currentRevision;
    this.nextSeq = checkpoint.nextSeq;
  }
}
