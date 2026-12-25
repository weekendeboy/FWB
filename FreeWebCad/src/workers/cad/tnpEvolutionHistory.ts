/**
 * OCCT 拓撲演變歷史追蹤與前後向查詢器
 * File: FreeWebCad/src/workers/cad/tnpEvolutionHistory.ts
 */

import type { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import type { TopoSubShapeRef } from '../../types/tnp';
import { OCCTScope } from './OCCTScope';
import { buildSubShapeIndex } from './operations/tesselate';

export interface TopoListLike {
  Size(): number;
  First_1(): TopoDS_Shape;
  Assign?(other: TopoListLike): void;
  RemoveFirst?(): void;
  Clear?(): void;
  delete(): void;
}

export interface TopoHistoryProvider {
  Modified?(s: TopoDS_Shape): TopoListLike;
  Generated?(s: TopoDS_Shape): TopoListLike;
  IsDeleted?(s: TopoDS_Shape): boolean;
  IsRemoved?(s: TopoDS_Shape): boolean;
}

export type TopoEvolutionSubType = 'FACE' | 'EDGE' | 'VERTEX';

export type TopoEvolutionRelationKind =
  | 'PRESERVED'
  | 'MODIFIED'
  | 'GENERATED'
  | 'SPLIT'
  | 'MERGE'
  | 'DELETED';

export interface TopoEvolutionRelationRecord {
  subType: TopoEvolutionSubType;
  kind: TopoEvolutionRelationKind;
  parentIndices: number[];
  childIndices: number[];
}

export interface FeatureTopoEvolution {
  featureId: string;
  inputSourceFeatureId: string;
  faceMap: Map<number, number[]>;
  edgeMap: Map<number, number[]>;
  vertexMap?: Map<number, number[]>;
  /** 四階段細分映射：由 Modified() 產出之變形後代索引 */
  modifiedFaceMap?: Map<number, number[]>;
  /** 四階段細分映射：由 Generated() 產出之新生後代索引（例如切槽/圓角側壁） */
  generatedFaceMap?: Map<number, number[]>;
  modifiedEdgeMap?: Map<number, number[]>;
  generatedEdgeMap?: Map<number, number[]>;
  modifiedVertexMap?: Map<number, number[]>;
  generatedVertexMap?: Map<number, number[]>;
  deletedFaces: Set<number>;
  deletedEdges: Set<number>;
  deletedVertices?: Set<number>;
  /** 歷史拓撲關係紀錄（與解析是否成功分開儲存） */
  relations?: TopoEvolutionRelationRecord[];
}

export interface EvolutionForwardTrace {
  parentIndex: number;
  modified: number[];
  generated: number[];
  deleted: boolean;
  allOutIndices: number[];
  terminalFeatureId: string;
  relationKind?: TopoEvolutionRelationKind;
  splitIntoCount?: number;
  mergedFromCount?: number;
}

export interface EvolutionBackwardOrigin {
  childIndex: number;
  originFeatureId: string;
  originIndices: number[];
  relation: 'MODIFIED' | 'GENERATED' | 'PRESERVED' | 'UNKNOWN';
  relationKind?: TopoEvolutionRelationKind;
  splitIntoCount?: number;
  mergedFromCount?: number;
}

const EMPTY_NUMBER_MAP: ReadonlyMap<number, number[]> = new Map<number, number[]>();
const EMPTY_NUMBER_SET: ReadonlySet<number> = new Set<number>();

function cloneNumberArrayMap(src?: ReadonlyMap<number, number[]>): Map<number, number[]> | undefined {
  if (!src) return undefined;
  const out = new Map<number, number[]>();
  for (const [k, v] of src.entries()) {
    out.set(k, [...v]);
  }
  return out;
}

function cloneRelationRecords(
  src?: readonly TopoEvolutionRelationRecord[]
): TopoEvolutionRelationRecord[] | undefined {
  if (!src) return undefined;
  return src.map((r) => ({
    subType: r.subType,
    kind: r.kind,
    parentIndices: [...r.parentIndices],
    childIndices: [...r.childIndices],
  }));
}

function cloneEvolutionStep(s: FeatureTopoEvolution): FeatureTopoEvolution {
  return {
    featureId: s.featureId,
    inputSourceFeatureId: s.inputSourceFeatureId,
    faceMap: cloneNumberArrayMap(s.faceMap) ?? new Map<number, number[]>(),
    edgeMap: cloneNumberArrayMap(s.edgeMap) ?? new Map<number, number[]>(),
    vertexMap: cloneNumberArrayMap(s.vertexMap),
    modifiedFaceMap: cloneNumberArrayMap(s.modifiedFaceMap),
    generatedFaceMap: cloneNumberArrayMap(s.generatedFaceMap),
    modifiedEdgeMap: cloneNumberArrayMap(s.modifiedEdgeMap),
    generatedEdgeMap: cloneNumberArrayMap(s.generatedEdgeMap),
    modifiedVertexMap: cloneNumberArrayMap(s.modifiedVertexMap),
    generatedVertexMap: cloneNumberArrayMap(s.generatedVertexMap),
    deletedFaces: new Set(s.deletedFaces),
    deletedEdges: new Set(s.deletedEdges),
    deletedVertices: s.deletedVertices ? new Set(s.deletedVertices) : undefined,
    relations: cloneRelationRecords(s.relations),
  };
}

function getSubTypeMaps(
  step: FeatureTopoEvolution,
  subType: TopoEvolutionSubType
): {
  allMap: ReadonlyMap<number, number[]>;
  modMap?: ReadonlyMap<number, number[]>;
  genMap?: ReadonlyMap<number, number[]>;
  delSet: ReadonlySet<number>;
  hasExplicitMap: boolean;
} {
  if (subType === 'FACE') {
    return {
      allMap: step.faceMap,
      modMap: step.modifiedFaceMap,
      genMap: step.generatedFaceMap,
      delSet: step.deletedFaces,
      hasExplicitMap: true,
    };
  }
  if (subType === 'EDGE') {
    return {
      allMap: step.edgeMap,
      modMap: step.modifiedEdgeMap,
      genMap: step.generatedEdgeMap,
      delSet: step.deletedEdges,
      hasExplicitMap: true,
    };
  }
  return {
    allMap: step.vertexMap ?? EMPTY_NUMBER_MAP,
    modMap: step.modifiedVertexMap,
    genMap: step.generatedVertexMap,
    delSet: step.deletedVertices ?? EMPTY_NUMBER_SET,
    hasExplicitMap: step.vertexMap !== undefined || step.deletedVertices !== undefined,
  };
}

function buildReverseParentLookup(
  allMap: ReadonlyMap<number, number[]>
): Map<number, Set<number>> {
  const childToParents = new Map<number, Set<number>>();
  for (const [parentIdx, children] of allMap.entries()) {
    for (const childIdx of children) {
      let set = childToParents.get(childIdx);
      if (!set) {
        set = new Set<number>();
        childToParents.set(childIdx, set);
      }
      set.add(parentIdx);
    }
  }
  return childToParents;
}

function sortUniqueNumbers(values: Iterable<number>): number[] {
  return Array.from(new Set(values)).sort((a, b) => a - b);
}

function buildSubTypeRelations(
  subType: TopoEvolutionSubType,
  allMap: ReadonlyMap<number, number[]>,
  modMap: ReadonlyMap<number, number[]> | undefined,
  genMap: ReadonlyMap<number, number[]> | undefined,
  delSet: ReadonlySet<number>
): TopoEvolutionRelationRecord[] {
  const records: TopoEvolutionRelationRecord[] = [];
  const childToParents = buildReverseParentLookup(allMap);

  // 1. 多對一 (MERGE)：> 1 個父元素映射到同一子元素
  for (const [childIdx, parentSet] of childToParents.entries()) {
    if (parentSet.size > 1) {
      records.push({
        subType,
        kind: 'MERGE',
        parentIndices: sortUniqueNumbers(parentSet),
        childIndices: [childIdx],
      });
    }
  }

  // 2. 一對多 (SPLIT) 與個別演變關係 (GENERATED / MODIFIED / PRESERVED)
  for (const [parentIdx, rawChildren] of allMap.entries()) {
    const children = sortUniqueNumbers(rawChildren);
    if (children.length === 0) continue;

    if (children.length > 1) {
      records.push({
        subType,
        kind: 'SPLIT',
        parentIndices: [parentIdx],
        childIndices: children,
      });
    }

    const genSet = new Set(genMap?.get(parentIdx) ?? []);
    const modSet = new Set(modMap?.get(parentIdx) ?? []);
    const genChildren: number[] = [];
    const modChildren: number[] = [];
    const preservedChildren: number[] = [];

    for (const cIdx of children) {
      if (genSet.has(cIdx)) {
        genChildren.push(cIdx);
      } else if (modSet.has(cIdx)) {
        modChildren.push(cIdx);
      } else if (children.length === 1 && (childToParents.get(cIdx)?.size ?? 0) === 1) {
        preservedChildren.push(cIdx);
      }
    }

    if (genChildren.length > 0) {
      records.push({
        subType,
        kind: 'GENERATED',
        parentIndices: [parentIdx],
        childIndices: genChildren,
      });
    }
    if (modChildren.length > 0) {
      records.push({
        subType,
        kind: 'MODIFIED',
        parentIndices: [parentIdx],
        childIndices: modChildren,
      });
    }
    if (preservedChildren.length > 0) {
      records.push({
        subType,
        kind: 'PRESERVED',
        parentIndices: [parentIdx],
        childIndices: preservedChildren,
      });
    }
  }

  // 3. 刪除 (DELETED)
  for (const parentIdx of sortUniqueNumbers(delSet)) {
    const mapped = allMap.get(parentIdx);
    if (!mapped || mapped.length === 0) {
      records.push({
        subType,
        kind: 'DELETED',
        parentIndices: [parentIdx],
        childIndices: [],
      });
    }
  }

  return records;
}

function buildEvolutionRelations(step: FeatureTopoEvolution): TopoEvolutionRelationRecord[] {
  const faceRels = buildSubTypeRelations(
    'FACE',
    step.faceMap,
    step.modifiedFaceMap,
    step.generatedFaceMap,
    step.deletedFaces
  );
  const edgeRels = buildSubTypeRelations(
    'EDGE',
    step.edgeMap,
    step.modifiedEdgeMap,
    step.generatedEdgeMap,
    step.deletedEdges
  );
  const vertexRels =
    step.vertexMap || step.deletedVertices
      ? buildSubTypeRelations(
          'VERTEX',
          step.vertexMap ?? EMPTY_NUMBER_MAP,
          step.modifiedVertexMap,
          step.generatedVertexMap,
          step.deletedVertices ?? EMPTY_NUMBER_SET
        )
      : [];

  return [...faceRels, ...edgeRels, ...vertexRels];
}

function pickForwardRelationKind(params: {
  isDeleted: boolean;
  maxSplitCount: number;
  maxMergedCount: number;
  outCount: number;
  hasGenerated: boolean;
  hasModified: boolean;
}): TopoEvolutionRelationKind | undefined {
  if (params.isDeleted) return 'DELETED';
  if (params.maxSplitCount > 1 && (params.maxMergedCount <= 1 || params.outCount > 1)) {
    return 'SPLIT';
  }
  if (params.maxMergedCount > 1) return 'MERGE';
  if (params.hasGenerated) return 'GENERATED';
  if (params.hasModified) return 'MODIFIED';
  if (params.outCount > 0) return 'PRESERVED';
  return undefined;
}

/**
 * 上對下（Parent → Child）四階段拓撲演變查詢：區分 Modified、Generated、Split、Merge 與 Deleted
 */
export function queryEvolutionForward(
  steps: readonly FeatureTopoEvolution[],
  sourceFeatureId: string,
  subType: TopoEvolutionSubType,
  parentLocalIndex: number
): EvolutionForwardTrace {
  let currentOwnerId = sourceFeatureId;
  let currentAll = new Set<number>([parentLocalIndex]);
  let currentMod = new Set<number>();
  let currentGen = new Set<number>();
  let isDeleted = false;
  let maxSplitCount = 0;
  let maxMergedCount = 0;
  let sawAnyModified = false;
  let sawAnyGenerated = false;

  for (const step of steps) {
    if (step.inputSourceFeatureId !== currentOwnerId) continue;
    const { allMap, modMap, genMap, delSet } = getSubTypeMaps(step, subType);
    const childToParents = buildReverseParentLookup(allMap);

    const nextAll = new Set<number>();
    const nextMod = new Set<number>();
    const nextGen = new Set<number>();
    let stepAllDeleted = currentAll.size > 0;

    for (const idx of currentAll) {
      const modArr = modMap?.get(idx) ?? [];
      const genArr = genMap?.get(idx) ?? [];
      const allArr = allMap.get(idx) ?? [];

      const uniqueAll = new Set<number>([...allArr, ...modArr, ...genArr]);
      if (uniqueAll.size > 0) {
        stepAllDeleted = false;
        if (uniqueAll.size > maxSplitCount) {
          maxSplitCount = uniqueAll.size;
        }
        for (const o of allArr) nextAll.add(o);
        for (const m of modArr) {
          nextAll.add(m);
          nextMod.add(m);
          sawAnyModified = true;
        }
        for (const g of genArr) {
          nextAll.add(g);
          nextGen.add(g);
          sawAnyGenerated = true;
        }
      } else if (!delSet.has(idx)) {
        stepAllDeleted = false;
      }
    }

    for (const outIdx of nextAll) {
      const mergeCount = childToParents.get(outIdx)?.size ?? 0;
      if (mergeCount > maxMergedCount) {
        maxMergedCount = mergeCount;
      }
    }

    if (step.relations) {
      for (const rel of step.relations) {
        if (rel.subType !== subType) continue;
        if (rel.kind === 'SPLIT' && rel.parentIndices.some((p) => currentAll.has(p))) {
          if (rel.childIndices.length > maxSplitCount) {
            maxSplitCount = rel.childIndices.length;
          }
        }
        if (rel.kind === 'MERGE' && rel.childIndices.some((c) => nextAll.has(c))) {
          if (rel.parentIndices.length > maxMergedCount) {
            maxMergedCount = rel.parentIndices.length;
          }
        }
      }
    }

    currentOwnerId = step.featureId;
    currentAll = nextAll;
    currentMod = nextMod;
    currentGen = nextGen;
    isDeleted = nextAll.size === 0 && stepAllDeleted;
    if (isDeleted) break;
  }

  const allOutIndices = Array.from(currentAll);
  const relationKind = pickForwardRelationKind({
    isDeleted,
    maxSplitCount,
    maxMergedCount,
    outCount: allOutIndices.length,
    hasGenerated: sawAnyGenerated || currentGen.size > 0,
    hasModified: sawAnyModified || currentMod.size > 0,
  });

  return {
    parentIndex: parentLocalIndex,
    modified: Array.from(currentMod),
    generated: Array.from(currentGen),
    deleted: isDeleted,
    allOutIndices,
    terminalFeatureId: currentOwnerId,
    ...(relationKind ? { relationKind } : {}),
    ...(maxSplitCount > 0 ? { splitIntoCount: maxSplitCount } : {}),
    ...(maxMergedCount > 0 ? { mergedFromCount: maxMergedCount } : {}),
  };
}

/**
 * 下對上（Child → Parent）四階段拓撲演變溯源查詢
 */
export function queryEvolutionBackward(
  steps: readonly FeatureTopoEvolution[],
  targetFeatureId: string,
  subType: TopoEvolutionSubType,
  childLocalIndex: number
): EvolutionBackwardOrigin {
  let currentFeatureId = targetFeatureId;
  let currentIndices = new Set<number>([childLocalIndex]);
  let relation: EvolutionBackwardOrigin['relation'] = 'UNKNOWN';
  let maxMergedCount = 0;
  let maxSplitCount = 0;

  for (let s = steps.length - 1; s >= 0; s--) {
    const step = steps[s];
    if (step.featureId !== currentFeatureId) continue;

    const { allMap, modMap, genMap } = getSubTypeMaps(step, subType);
    const childToParents = buildReverseParentLookup(allMap);

    const prevIndices = new Set<number>();
    for (const childIdx of currentIndices) {
      const mergedFrom = childToParents.get(childIdx)?.size ?? 0;
      if (mergedFrom > maxMergedCount) {
        maxMergedCount = mergedFrom;
      }

      if (genMap) {
        for (const [pIdx, outs] of genMap.entries()) {
          if (outs.includes(childIdx)) {
            prevIndices.add(pIdx);
            relation = 'GENERATED';
          }
        }
      }
      if (modMap) {
        for (const [pIdx, outs] of modMap.entries()) {
          if (outs.includes(childIdx)) {
            prevIndices.add(pIdx);
            if (relation !== 'GENERATED') relation = 'MODIFIED';
          }
        }
      }
      if (prevIndices.size === 0) {
        for (const [pIdx, outs] of allMap.entries()) {
          if (outs.includes(childIdx)) {
            prevIndices.add(pIdx);
            if (relation === 'UNKNOWN') relation = 'PRESERVED';
          }
        }
      }
    }

    for (const pIdx of prevIndices) {
      const splitCount = new Set(allMap.get(pIdx) ?? []).size;
      if (splitCount > maxSplitCount) {
        maxSplitCount = splitCount;
      }
    }

    if (step.relations) {
      for (const rel of step.relations) {
        if (rel.subType !== subType) continue;
        if (rel.kind === 'MERGE' && rel.childIndices.some((c) => currentIndices.has(c))) {
          if (rel.parentIndices.length > maxMergedCount) {
            maxMergedCount = rel.parentIndices.length;
          }
        }
        if (rel.kind === 'SPLIT' && rel.parentIndices.some((p) => prevIndices.has(p))) {
          if (rel.childIndices.length > maxSplitCount) {
            maxSplitCount = rel.childIndices.length;
          }
        }
      }
    }

    if (prevIndices.size === 0) {
      break;
    }
    currentIndices = prevIndices;
    currentFeatureId = step.inputSourceFeatureId;
  }

  let relationKind: TopoEvolutionRelationKind | undefined = undefined;
  if (maxMergedCount > 1) {
    relationKind = 'MERGE';
  } else if (maxSplitCount > 1) {
    relationKind = 'SPLIT';
  } else if (relation !== 'UNKNOWN') {
    relationKind = relation;
  }

  return {
    childIndex: childLocalIndex,
    originFeatureId: currentFeatureId,
    originIndices: Array.from(currentIndices),
    relation,
    ...(relationKind ? { relationKind } : {}),
    ...(maxMergedCount > 0 ? { mergedFromCount: maxMergedCount } : {}),
    ...(maxSplitCount > 0 ? { splitIntoCount: maxSplitCount } : {}),
  };
}

/**
 * 單次 DAG 重算週期內之純 JS 拓撲演變對照會話（僅保存整數索引映射，不滯留 C++ 指標）
 */
export class EvolutionHistorySession {
  private steps: FeatureTopoEvolution[] = [];
  private stepByFeature = new Map<string, FeatureTopoEvolution>();

  public addOrComposeStep(step: FeatureTopoEvolution): void {
    const normalized: FeatureTopoEvolution = {
      ...step,
      relations: step.relations ? cloneRelationRecords(step.relations) : buildEvolutionRelations(step),
    };
    const existing = this.stepByFeature.get(normalized.featureId);
    if (!existing) {
      this.steps.push(normalized);
      this.stepByFeature.set(normalized.featureId, normalized);
      return;
    }
    const composed = composeEvolutions(existing, normalized);
    const idx = this.steps.indexOf(existing);
    if (idx !== -1) {
      this.steps[idx] = composed;
    }
    this.stepByFeature.set(normalized.featureId, composed);
  }

  public getSteps(): readonly FeatureTopoEvolution[] {
    return this.steps;
  }

  public getStep(featureId: string): FeatureTopoEvolution | undefined {
    return this.stepByFeature.get(featureId);
  }

  public queryForward(
    sourceFeatureId: string,
    subType: TopoEvolutionSubType,
    parentLocalIndex: number
  ): EvolutionForwardTrace {
    return queryEvolutionForward(this.steps, sourceFeatureId, subType, parentLocalIndex);
  }

  public queryBackward(
    targetFeatureId: string,
    subType: TopoEvolutionSubType,
    childLocalIndex: number
  ): EvolutionBackwardOrigin {
    return queryEvolutionBackward(this.steps, targetFeatureId, subType, childLocalIndex);
  }

  public cloneSteps(): FeatureTopoEvolution[] {
    return this.steps.map(cloneEvolutionStep);
  }

  public clear(): void {
    this.steps.length = 0;
    this.stepByFeature.clear();
  }

  public restoreSteps(steps: FeatureTopoEvolution[]): void {
    this.steps = steps.map(cloneEvolutionStep);
    this.stepByFeature.clear();
    for (const s of this.steps) {
      this.stepByFeature.set(s.featureId, s);
    }
  }
}

interface ActiveEvolutionContext {
  session: EvolutionHistorySession;
  featureId: string;
  inputSourceFeatureId: string;
  currentTipShape: TopoDS_Shape;
  recorded: boolean;
}

const evolutionSessionStack: EvolutionHistorySession[] = [];
const activeFeatureContextStack: ActiveEvolutionContext[] = [];

export function runWithEvolutionHistorySession<T>(
  session: EvolutionHistorySession,
  fn: () => T
): T {
  evolutionSessionStack.push(session);
  try {
    return fn();
  } finally {
    evolutionSessionStack.pop();
    session.clear();
  }
}

export function getActiveEvolutionHistorySession(): EvolutionHistorySession | undefined {
  return evolutionSessionStack.length > 0
    ? evolutionSessionStack[evolutionSessionStack.length - 1]
    : undefined;
}

export interface ActiveEvolutionCheckpoint {
  ctx: ActiveEvolutionContext;
  steps: FeatureTopoEvolution[];
  currentTipShape: TopoDS_Shape;
  recorded: boolean;
}

export function captureActiveEvolutionCheckpoint(): ActiveEvolutionCheckpoint | null {
  if (activeFeatureContextStack.length === 0) return null;
  const ctx = activeFeatureContextStack[activeFeatureContextStack.length - 1];
  return {
    ctx,
    steps: ctx.session.cloneSteps(),
    currentTipShape: ctx.currentTipShape,
    recorded: ctx.recorded,
  };
}

export function restoreActiveEvolutionCheckpoint(
  checkpoint: ActiveEvolutionCheckpoint | null
): void {
  if (!checkpoint) return;
  const { ctx, steps, currentTipShape, recorded } = checkpoint;
  ctx.session.restoreSteps(steps);
  ctx.currentTipShape = currentTipShape;
  ctx.recorded = recorded;
}

interface EvolutionTransactionState {
  checkpoint: ActiveEvolutionCheckpoint | null;
  session: EvolutionHistorySession | null;
  sessionStepsSnapshot: FeatureTopoEvolution[] | null;
  deferredCallbacks: Array<() => void>;
  finalized: boolean;
}

export interface EvolutionTransactionHandle {
  defer(cb: () => void): void;
  commit(): void;
  rollback(): void;
}

const activeEvolutionTxStack: EvolutionTransactionState[] = [];

function removeEvolutionTx(state: EvolutionTransactionState): boolean {
  const idx = activeEvolutionTxStack.lastIndexOf(state);
  if (idx === -1) return false;
  activeEvolutionTxStack.splice(idx, 1);
  return true;
}

function finalizeCommitEvolutionTx(state: EvolutionTransactionState): void {
  if (state.finalized) return;
  state.finalized = true;
  removeEvolutionTx(state);

  const callbacks = state.deferredCallbacks.splice(0, state.deferredCallbacks.length);
  if (callbacks.length === 0) return;

  // 若尚有外層交易，將延遲回呼上移至外層交易，確保外層 rollback 仍可完整丟棄
  if (activeEvolutionTxStack.length > 0) {
    activeEvolutionTxStack[activeEvolutionTxStack.length - 1].deferredCallbacks.push(...callbacks);
    return;
  }

  for (const cb of callbacks) {
    cb();
  }
}

function finalizeRollbackEvolutionTx(state: EvolutionTransactionState): void {
  if (state.finalized) return;
  state.finalized = true;
  removeEvolutionTx(state);

  state.deferredCallbacks.length = 0;
  if (state.checkpoint) {
    restoreActiveEvolutionCheckpoint(state.checkpoint);
  } else if (state.session && state.sessionStepsSnapshot) {
    state.session.restoreSteps(state.sessionStepsSnapshot);
  }
  state.sessionStepsSnapshot = null;
}

/**
 * 查詢目前是否存在活動中之延遲演化歷史交易
 */
export function isInEvolutionTransaction(): boolean {
  return activeEvolutionTxStack.length > 0;
}

/**
 * 開啟延遲演化歷史交易（Deferred Evolution Transaction）：
 * 同步擷取當前特徵演化 checkpoint（或會話步驟快照），並緩衝單次嘗試期間的演化回呼；
 * commit() 時正式執行回呼並保留演化步驟，rollback() 時丟棄回呼並還原演化點。
 */
export function beginEvolutionTransaction(
  sessionOverride?: EvolutionHistorySession
): EvolutionTransactionHandle {
  const checkpoint = captureActiveEvolutionCheckpoint();
  const session =
    sessionOverride ?? checkpoint?.ctx.session ?? getActiveEvolutionHistorySession() ?? null;
  const sessionStepsSnapshot =
    !checkpoint && session ? session.cloneSteps() : null;

  const state: EvolutionTransactionState = {
    checkpoint,
    session,
    sessionStepsSnapshot,
    deferredCallbacks: [],
    finalized: false,
  };
  activeEvolutionTxStack.push(state);

  return {
    defer: (cb: () => void) => {
      if (state.finalized) return;
      state.deferredCallbacks.push(cb);
    },
    commit: () => finalizeCommitEvolutionTx(state),
    rollback: () => finalizeRollbackEvolutionTx(state),
  };
}

/**
 * 註冊延遲演化歷史回呼：
 * 若處於活動交易內，回呼將緩衝至最頂層交易 commit() 時執行；若無活動交易則立即執行。
 */
export function deferEvolutionCallback(cb: () => void): void {
  if (activeEvolutionTxStack.length > 0) {
    const top = activeEvolutionTxStack[activeEvolutionTxStack.length - 1];
    if (!top.finalized) {
      top.deferredCallbacks.push(cb);
      return;
    }
  }
  cb();
}

/**
 * 提交最頂層延遲演化歷史交易
 */
export function commitEvolutionTransaction(): void {
  if (activeEvolutionTxStack.length === 0) return;
  finalizeCommitEvolutionTx(activeEvolutionTxStack[activeEvolutionTxStack.length - 1]);
}

/**
 * 回滾最頂層延遲演化歷史交易：丟棄延遲回呼並還原快照演化點
 */
export function rollbackEvolutionTransaction(): void {
  if (activeEvolutionTxStack.length === 0) return;
  finalizeRollbackEvolutionTx(activeEvolutionTxStack[activeEvolutionTxStack.length - 1]);
}

export function remapActiveEvolutionInputShape(
  prevShape: TopoDS_Shape,
  workingShape: TopoDS_Shape
): void {
  if (activeFeatureContextStack.length === 0) return;
  const ctx = activeFeatureContextStack[activeFeatureContextStack.length - 1];
  try {
    if (
      ctx.currentTipShape === prevShape ||
      (typeof ctx.currentTipShape?.IsSame === 'function' && ctx.currentTipShape.IsSame(prevShape))
    ) {
      ctx.currentTipShape = workingShape;
    }
  } catch {
    // 若先前暫存指標已釋放則安全略過
  }
}

export function runWithFeatureEvolutionContext<T>(
  session: EvolutionHistorySession,
  featureId: string,
  inputSourceFeatureId: string | null,
  inputSolid: TopoDS_Shape | undefined,
  fn: () => T
): { result: T; recorded: boolean; inputTipShape?: TopoDS_Shape } {
  if (!inputSourceFeatureId || !inputSolid || inputSolid.IsNull()) {
    return { result: fn(), recorded: false, inputTipShape: inputSolid };
  }
  const ctx: ActiveEvolutionContext = {
    session,
    featureId,
    inputSourceFeatureId,
    currentTipShape: inputSolid,
    recorded: false,
  };
  activeFeatureContextStack.push(ctx);
  try {
    const result = fn();
    return { result, recorded: ctx.recorded, inputTipShape: ctx.currentTipShape };
  } finally {
    activeFeatureContextStack.pop();
  }
}

function composeIndexMaps(
  firstMap: Map<number, number[]>,
  firstDeleted: Set<number>,
  secondMap: Map<number, number[]>,
  secondDeleted: Set<number>
): { map: Map<number, number[]>; deleted: Set<number> } {
  const map = new Map<number, number[]>();
  const deleted = new Set<number>(firstDeleted);

  for (const [inIdx, midList] of firstMap.entries()) {
    const outSet = new Set<number>();
    let allDeletedInSecond = midList.length > 0;
    for (const midIdx of midList) {
      const mapped = secondMap.get(midIdx);
      if (mapped && mapped.length > 0) {
        allDeletedInSecond = false;
        for (const o of mapped) outSet.add(o);
      } else if (!secondDeleted.has(midIdx)) {
        allDeletedInSecond = false;
      }
    }
    if (outSet.size > 0) {
      map.set(inIdx, Array.from(outSet));
    } else if (allDeletedInSecond) {
      deleted.add(inIdx);
    }
  }

  return { map, deleted };
}

function composeRoleMap(
  firstAll: ReadonlyMap<number, number[]>,
  firstRole: ReadonlyMap<number, number[]> | undefined,
  secondAll: ReadonlyMap<number, number[]>,
  secondRole: ReadonlyMap<number, number[]> | undefined
): Map<number, number[]> {
  const out = new Map<number, number[]>();
  if (firstRole) {
    for (const [inIdx, midList] of firstRole.entries()) {
      const set = new Set<number>();
      for (const midIdx of midList) {
        const next = secondAll.get(midIdx);
        if (next) for (const o of next) set.add(o);
      }
      if (set.size > 0) out.set(inIdx, Array.from(set));
    }
  }
  if (secondRole) {
    for (const [inIdx, midList] of firstAll.entries()) {
      const set = new Set<number>(out.get(inIdx) ?? []);
      for (const midIdx of midList) {
        const next = secondRole.get(midIdx);
        if (next) for (const o of next) set.add(o);
      }
      if (set.size > 0) out.set(inIdx, Array.from(set));
    }
  }
  return out;
}

function composeEvolutions(
  first: FeatureTopoEvolution,
  second: FeatureTopoEvolution
): FeatureTopoEvolution {
  const fComp = composeIndexMaps(
    first.faceMap,
    first.deletedFaces,
    second.faceMap,
    second.deletedFaces
  );
  const eComp = composeIndexMaps(
    first.edgeMap,
    first.deletedEdges,
    second.edgeMap,
    second.deletedEdges
  );

  const hasVertex =
    first.vertexMap !== undefined ||
    second.vertexMap !== undefined ||
    first.deletedVertices !== undefined ||
    second.deletedVertices !== undefined;

  const firstVertexMap = first.vertexMap ?? new Map<number, number[]>();
  const secondVertexMap = second.vertexMap ?? new Map<number, number[]>();
  const firstDeletedVertices = first.deletedVertices ?? new Set<number>();
  const secondDeletedVertices = second.deletedVertices ?? new Set<number>();
  const vComp = hasVertex
    ? composeIndexMaps(firstVertexMap, firstDeletedVertices, secondVertexMap, secondDeletedVertices)
    : undefined;

  const composed: FeatureTopoEvolution = {
    featureId: first.featureId,
    inputSourceFeatureId: first.inputSourceFeatureId,
    faceMap: fComp.map,
    edgeMap: eComp.map,
    ...(vComp ? { vertexMap: vComp.map } : {}),
    modifiedFaceMap: composeRoleMap(
      first.faceMap,
      first.modifiedFaceMap,
      second.faceMap,
      second.modifiedFaceMap
    ),
    generatedFaceMap: composeRoleMap(
      first.faceMap,
      first.generatedFaceMap,
      second.faceMap,
      second.generatedFaceMap
    ),
    modifiedEdgeMap: composeRoleMap(
      first.edgeMap,
      first.modifiedEdgeMap,
      second.edgeMap,
      second.modifiedEdgeMap
    ),
    generatedEdgeMap: composeRoleMap(
      first.edgeMap,
      first.generatedEdgeMap,
      second.edgeMap,
      second.generatedEdgeMap
    ),
    ...(vComp
      ? {
          modifiedVertexMap: composeRoleMap(
            firstVertexMap,
            first.modifiedVertexMap,
            secondVertexMap,
            second.modifiedVertexMap
          ),
          generatedVertexMap: composeRoleMap(
            firstVertexMap,
            first.generatedVertexMap,
            secondVertexMap,
            second.generatedVertexMap
          ),
        }
      : {}),
    deletedFaces: fComp.deleted,
    deletedEdges: eComp.deleted,
    ...(vComp ? { deletedVertices: vComp.deleted } : {}),
  };

  composed.relations = buildEvolutionRelations(composed);
  return composed;
}

const EVO_HASH_UPPER = 0x3fffffff;

function buildReverseHashBuckets(shapes: TopoDS_Shape[]): Map<number, Array<{ idx: number; shape: TopoDS_Shape }>> {
  const buckets = new Map<number, Array<{ idx: number; shape: TopoDS_Shape }>>();
  for (let i = 0; i < shapes.length; i++) {
    const s = shapes[i];
    let h = 0;
    if (typeof s.HashCode === 'function') {
      try {
        h = s.HashCode(EVO_HASH_UPPER);
      } catch {
        h = 0;
      }
    }
    const list = buckets.get(h);
    if (list) {
      list.push({ idx: i, shape: s });
    } else {
      buckets.set(h, [{ idx: i, shape: s }]);
    }
  }
  return buckets;
}

function findIndexInBuckets(
  buckets: Map<number, Array<{ idx: number; shape: TopoDS_Shape }>>,
  target: TopoDS_Shape
): number {
  let h = 0;
  if (typeof target.HashCode === 'function') {
    try {
      h = target.HashCode(EVO_HASH_UPPER);
    } catch {
      h = 0;
    }
  }
  const cand = buckets.get(h);
  if (!cand) return -1;
  for (const item of cand) {
    if (item.shape.IsSame ? item.shape.IsSame(target) : item.shape === target) {
      return item.idx;
    }
  }
  return -1;
}

function extractShapesFromList(
  oc: OpenCascadeInstance,
  listObj: TopoListLike | undefined,
  scope: OCCTScope
): TopoDS_Shape[] {
  if (!listObj) return [];
  scope.track(listObj);
  const out: TopoDS_Shape[] = [];
  const size = typeof listObj.Size === 'function' ? listObj.Size() : 0;
  if (size <= 0) return out;

  if (size === 1 && typeof listObj.First_1 === 'function') {
    const first = listObj.First_1();
    if (first && !first.IsNull()) {
      out.push(scope.track(first));
    }
    return out;
  }

  if (
    typeof oc.TopTools_ListOfShape_1 === 'function' &&
    typeof listObj.Assign === 'function' &&
    typeof listObj.RemoveFirst === 'function'
  ) {
    const copy = scope.track(new oc.TopTools_ListOfShape_1()) as unknown as TopoListLike;
    if (typeof copy.Assign === 'function' && typeof copy.RemoveFirst === 'function') {
      copy.Assign(listObj);
      while (copy.Size() > 0) {
        const item = copy.First_1();
        if (item && !item.IsNull()) {
          out.push(scope.track(item));
        }
        copy.RemoveFirst();
      }
      return out;
    }
  }

  if (typeof listObj.First_1 === 'function') {
    const first = listObj.First_1();
    if (first && !first.IsNull()) {
      out.push(scope.track(first));
    }
  }
  return out;
}

function extractSubTypeEvolution(
  oc: OpenCascadeInstance,
  inShapes: TopoDS_Shape[],
  outBuckets: Map<number, Array<{ idx: number; shape: TopoDS_Shape }>>,
  history: TopoHistoryProvider | undefined,
  scope: OCCTScope
): {
  map: Map<number, number[]>;
  modifiedMap: Map<number, number[]>;
  generatedMap: Map<number, number[]>;
  deleted: Set<number>;
} {
  const map = new Map<number, number[]>();
  const modifiedMap = new Map<number, number[]>();
  const generatedMap = new Map<number, number[]>();
  const deleted = new Set<number>();

  for (let i = 0; i < inShapes.length; i++) {
    const inShape = inShapes[i];
    const directIdx = findIndexInBuckets(outBuckets, inShape);
    const outIndices = new Set<number>();
    const modIndices = new Set<number>();
    const genIndices = new Set<number>();
    if (directIdx >= 0) {
      outIndices.add(directIdx);
    }

    let isMarkedDeleted = false;
    if (history) {
      try {
        if (typeof history.IsDeleted === 'function') {
          isMarkedDeleted = Boolean(history.IsDeleted(inShape));
        } else if (typeof history.IsRemoved === 'function') {
          isMarkedDeleted = Boolean(history.IsRemoved(inShape));
        }
      } catch {
        isMarkedDeleted = false;
      }

      if (typeof history.Modified === 'function') {
        try {
          const modShapes = extractShapesFromList(oc, history.Modified(inShape), scope);
          for (const ms of modShapes) {
            const idx = findIndexInBuckets(outBuckets, ms);
            if (idx >= 0) {
              outIndices.add(idx);
              modIndices.add(idx);
            }
          }
        } catch {
          // ignore Modified errors on unsupported shapes
        }
      }

      if (typeof history.Generated === 'function') {
        try {
          const genShapes = extractShapesFromList(oc, history.Generated(inShape), scope);
          for (const gs of genShapes) {
            const idx = findIndexInBuckets(outBuckets, gs);
            if (idx >= 0) {
              outIndices.add(idx);
              genIndices.add(idx);
            }
          }
        } catch {
          // ignore Generated errors on unsupported shapes
        }
      }
    }

    if (outIndices.size > 0) {
      map.set(i, Array.from(outIndices));
    } else if (isMarkedDeleted) {
      deleted.add(i);
    }
    if (modIndices.size > 0) {
      modifiedMap.set(i, Array.from(modIndices));
    }
    if (genIndices.size > 0) {
      generatedMap.set(i, Array.from(genIndices));
    }
  }

  return { map, modifiedMap, generatedMap, deleted };
}

/**
 * 從 OCCT Builder（或 UnifySameDomain History）擷取輸入與輸出實體之純整數演變對照（含 FACE / EDGE / VERTEX 與 SPLIT / MERGE 關係）
 */
export function recordBuilderEvolution(
  oc: OpenCascadeInstance,
  session: EvolutionHistorySession,
  featureId: string,
  inputSourceFeatureId: string,
  inputShape: TopoDS_Shape,
  outputShape: TopoDS_Shape,
  history: TopoHistoryProvider | undefined,
  scope: OCCTScope
): void {
  if (!inputShape || inputShape.IsNull() || !outputShape || outputShape.IsNull()) {
    return;
  }
  const inSub = buildSubShapeIndex(oc, inputShape, scope);
  const outSub = buildSubShapeIndex(oc, outputShape, scope);

  const outFaceBuckets = buildReverseHashBuckets(outSub.faces);
  const outEdgeBuckets = buildReverseHashBuckets(outSub.edges);
  const outVertexBuckets = buildReverseHashBuckets(outSub.vertices);

  const faceEvo = extractSubTypeEvolution(oc, inSub.faces, outFaceBuckets, history, scope);
  const edgeEvo = extractSubTypeEvolution(oc, inSub.edges, outEdgeBuckets, history, scope);
  const vertexEvo = extractSubTypeEvolution(oc, inSub.vertices, outVertexBuckets, history, scope);

  const step: FeatureTopoEvolution = {
    featureId,
    inputSourceFeatureId,
    faceMap: faceEvo.map,
    edgeMap: edgeEvo.map,
    vertexMap: vertexEvo.map,
    modifiedFaceMap: faceEvo.modifiedMap,
    generatedFaceMap: faceEvo.generatedMap,
    modifiedEdgeMap: edgeEvo.modifiedMap,
    generatedEdgeMap: edgeEvo.generatedMap,
    modifiedVertexMap: vertexEvo.modifiedMap,
    generatedVertexMap: vertexEvo.generatedMap,
    deletedFaces: faceEvo.deleted,
    deletedEdges: edgeEvo.deleted,
    deletedVertices: vertexEvo.deleted,
  };
  step.relations = buildEvolutionRelations(step);

  session.addOrComposeStep(step);
}

/**
 * 供運算函式（如 booleanOps / makeFilletChamfer）在目前活躍的特徵歷史上下文中登記建構器演變
 */
export function captureActiveBuilderEvolution(
  oc: OpenCascadeInstance,
  inputShape: TopoDS_Shape,
  outputShape: TopoDS_Shape,
  history: TopoHistoryProvider | undefined,
  scope: OCCTScope
): void {
  if (activeFeatureContextStack.length === 0) return;
  if (!inputShape || inputShape.IsNull() || !outputShape || outputShape.IsNull()) return;
  const ctx = activeFeatureContextStack[activeFeatureContextStack.length - 1];
  try {
    const matchesTip =
      inputShape === ctx.currentTipShape ||
      (typeof inputShape.IsSame === 'function' && inputShape.IsSame(ctx.currentTipShape));
    if (!matchesTip) return;

    recordBuilderEvolution(
      oc,
      ctx.session,
      ctx.featureId,
      ctx.inputSourceFeatureId,
      inputShape,
      outputShape,
      history,
      scope
    );
    ctx.currentTipShape = outputShape;
    ctx.recorded = true;
  } catch {
    // 歷史追蹤為增益層，不得中斷幾何建構主流程
  }
}

export function resolveEvolutionCandidateIndices(
  session: EvolutionHistorySession,
  ref: TopoSubShapeRef
): {
  candidateIndices: number[] | null;
  explicitlyDeleted: boolean;
  relationKind?: TopoEvolutionRelationKind;
  mergedFromCount?: number;
  splitIntoCount?: number;
} {
  if (
    !ref.sourceFeatureId ||
    (ref.subType !== 'FACE' && ref.subType !== 'EDGE' && ref.subType !== 'VERTEX')
  ) {
    return { candidateIndices: null, explicitlyDeleted: false };
  }
  const steps = session.getSteps();
  if (steps.length === 0) {
    return { candidateIndices: null, explicitlyDeleted: false };
  }

  let currentOwnerId = ref.sourceFeatureId;
  let currentSet = new Set<number>([ref.localIndex]);
  let tracedAnyStep = false;
  let maxSplitCount = 0;
  let maxMergedCount = 0;
  let sawModified = false;
  let sawGenerated = false;

  for (const step of steps) {
    if (step.inputSourceFeatureId !== currentOwnerId) continue;
    const { allMap, modMap, genMap, delSet, hasExplicitMap } = getSubTypeMaps(step, ref.subType);
    if (!hasExplicitMap) {
      return { candidateIndices: null, explicitlyDeleted: false };
    }
    tracedAnyStep = true;
    const childToParents = buildReverseParentLookup(allMap);

    const nextSet = new Set<number>();
    let allExplicitlyDeleted = currentSet.size > 0;
    let hasUnmappedUnknown = false;

    for (const idx of currentSet) {
      const mapped = allMap.get(idx);
      const modArr = modMap?.get(idx);
      const genArr = genMap?.get(idx);
      if (modArr && modArr.length > 0) sawModified = true;
      if (genArr && genArr.length > 0) sawGenerated = true;

      if (mapped && mapped.length > 0) {
        allExplicitlyDeleted = false;
        const uniqueMapped = new Set<number>(mapped);
        if (uniqueMapped.size > maxSplitCount) {
          maxSplitCount = uniqueMapped.size;
        }
        for (const outIdx of uniqueMapped) nextSet.add(outIdx);
      } else if (!delSet.has(idx)) {
        allExplicitlyDeleted = false;
        hasUnmappedUnknown = true;
      }
    }

    for (const outIdx of nextSet) {
      const mergeCount = childToParents.get(outIdx)?.size ?? 0;
      if (mergeCount > maxMergedCount) {
        maxMergedCount = mergeCount;
      }
    }

    if (step.relations) {
      for (const rel of step.relations) {
        if (rel.subType !== ref.subType) continue;
        if (rel.kind === 'SPLIT' && rel.parentIndices.some((p) => currentSet.has(p))) {
          if (rel.childIndices.length > maxSplitCount) {
            maxSplitCount = rel.childIndices.length;
          }
        }
        if (rel.kind === 'MERGE' && rel.childIndices.some((c) => nextSet.has(c))) {
          if (rel.parentIndices.length > maxMergedCount) {
            maxMergedCount = rel.parentIndices.length;
          }
        }
      }
    }

    if (nextSet.size === 0 && allExplicitlyDeleted) {
      return {
        candidateIndices: [],
        explicitlyDeleted: true,
        relationKind: 'DELETED',
      };
    }
    if (nextSet.size === 0 || hasUnmappedUnknown) {
      // 該步有未涵蓋分支（例如跨獨立重建特徵），安全交回幾何指紋層處理
      return { candidateIndices: null, explicitlyDeleted: false };
    }

    currentSet = nextSet;
    currentOwnerId = step.featureId;
  }

  if (!tracedAnyStep) {
    return { candidateIndices: null, explicitlyDeleted: false };
  }

  const candidateIndices = Array.from(currentSet);
  const relationKind = pickForwardRelationKind({
    isDeleted: false,
    maxSplitCount,
    maxMergedCount,
    outCount: candidateIndices.length,
    hasGenerated: sawGenerated,
    hasModified: sawModified,
  });

  return {
    candidateIndices,
    explicitlyDeleted: false,
    ...(relationKind ? { relationKind } : {}),
    ...(maxMergedCount > 0 ? { mergedFromCount: maxMergedCount } : {}),
    ...(maxSplitCount > 0 ? { splitIntoCount: maxSplitCount } : {}),
  };
}
