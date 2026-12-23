/**
 * 特徵工具體註冊表與產生器 (Feature Tool Registry & Factory)
 * File: FreeWebCad/src/workers/cad/featureToolRegistry.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二與鐵律三：
 * 1. 隔離於背景 CAD Worker 執行緒內運算。
 * 2. 獨立管理特徵工具體 (Tool Body) 快取與生命週期，覆寫或刪除時呼叫 .delete() 釋放 WASM 記憶體。
 * 3. 支援以圓錐曲線 (橢圓、橢圓弧、雙曲線、拋物線) 與 B-Spline 草圖輪廓建立伸長/除料與旋轉填料/除料工具體。
 * 4. 支援後續 3D 線性陣列、環狀陣列與鏡射 (Pattern/Mirror) 獨立布林運算重用。
 */

import { OpenCascadeInstance, TopoDS_Shape } from '../../types/occ';
import { OCCTScope, type DeferredTransaction, safeDeleteWasmObject } from './OCCTScope';
import { makePrism, MakePrismParams } from './operations/makePrism';
import { makeRevol, MakeRevolParams } from './operations/makeRevol';
import { cloneShape, FeatureToolItem } from './operations/makeTransform';
import { isKernelProfilerEnabled, tagToolShape } from './profiler';

export type { FeatureToolItem };

interface FeatureToolTransactionState {
  preTxEntries: Map<string, FeatureToolItem | undefined>;
  txAllocatedShapes: Set<TopoDS_Shape>;
  finalized: boolean;
}

export class FeatureToolRegistry {
  private registry = new Map<string, FeatureToolItem>();
  private activeTx: FeatureToolTransactionState | null = null;

  /**
   * 查詢目前是否處於活動中的延遲釋放交易
   */
  public isInTransaction(): boolean {
    return this.activeTx !== null;
  }

  /**
   * 開啟延遲釋放交易（Deferred-Disposal Transaction）
   * 交易期間 set / delete 保留舊工具體指標與 op 快照，
   * commit() 時釋放不再存活之舊工具體，rollback() 時完整還原 op 與工具體並釋放交易期新工具體。
   */
  public beginTransaction(): DeferredTransaction {
    if (this.activeTx !== null) {
      throw new Error('FeatureToolRegistry: transaction already active');
    }
    const tx: FeatureToolTransactionState = {
      preTxEntries: new Map<string, FeatureToolItem | undefined>(),
      txAllocatedShapes: new Set<TopoDS_Shape>(),
      finalized: false,
    };
    this.activeTx = tx;

    return {
      commit: () => this.commitActiveTransaction(tx),
      rollback: () => this.rollbackActiveTransaction(tx),
    };
  }

  private commitActiveTransaction(tx: FeatureToolTransactionState): void {
    if (tx.finalized || this.activeTx !== tx) {
      return;
    }
    tx.finalized = true;
    this.activeTx = null;

    const liveShapes = new Set<TopoDS_Shape>();
    for (const entry of this.registry.values()) {
      liveShapes.add(entry.shape);
    }

    const candidates = new Set<TopoDS_Shape>();
    for (const prev of tx.preTxEntries.values()) {
      if (prev) candidates.add(prev.shape);
    }
    for (const alloc of tx.txAllocatedShapes) {
      candidates.add(alloc);
    }
    tx.preTxEntries.clear();
    tx.txAllocatedShapes.clear();

    for (const shape of candidates) {
      if (!liveShapes.has(shape)) {
        safeDeleteWasmObject(shape, 'FeatureToolRegistry.commit');
      }
    }
  }

  private rollbackActiveTransaction(tx: FeatureToolTransactionState): void {
    if (tx.finalized || this.activeTx !== tx) {
      return;
    }
    tx.finalized = true;
    this.activeTx = null;

    for (const [featureId, prev] of tx.preTxEntries.entries()) {
      if (prev === undefined) {
        this.registry.delete(featureId);
      } else {
        this.registry.set(featureId, { op: prev.op, shape: prev.shape });
      }
    }

    const liveShapes = new Set<TopoDS_Shape>();
    for (const entry of this.registry.values()) {
      liveShapes.add(entry.shape);
    }
    const allocated = Array.from(tx.txAllocatedShapes);
    tx.preTxEntries.clear();
    tx.txAllocatedShapes.clear();

    for (const shape of allocated) {
      if (!liveShapes.has(shape)) {
        safeDeleteWasmObject(shape, 'FeatureToolRegistry.rollback');
      }
    }
  }

  /**
   * 寫入或更新特徵工具體快取
   * 若無活動交易且 featureId 已存在舊形體，先明確釋放其 C++ 記憶體；
   * 若位於交易中，則延遲釋放至 commit() / rollback()。
   */
  public set(featureId: string, op: 'FUSE' | 'CUT', shape: TopoDS_Shape): void {
    const existing = this.registry.get(featureId);
    const tx = this.activeTx;
    if (tx) {
      if (!tx.preTxEntries.has(featureId)) {
        tx.preTxEntries.set(
          featureId,
          existing ? { op: existing.op, shape: existing.shape } : undefined
        );
      }
      if (existing && existing.shape !== shape) {
        tx.txAllocatedShapes.add(existing.shape);
      }
      tx.txAllocatedShapes.add(shape);
      this.registry.set(featureId, { op, shape });
      if (isKernelProfilerEnabled()) {
        tagToolShape(featureId, op, shape);
      }
      return;
    }

    if (existing && existing.shape !== shape) {
      safeDeleteWasmObject(existing.shape, `FeatureToolRegistry.set("${featureId}")`);
    }
    this.registry.set(featureId, { op, shape });
    if (isKernelProfilerEnabled()) {
      tagToolShape(featureId, op, shape);
    }
  }

  /**
   * 取得指定特徵的工具體
   */
  public get(featureId: string): FeatureToolItem | undefined {
    return this.registry.get(featureId);
  }

  /**
   * 檢查是否存在指定特徵的工具體
   */
  public has(featureId: string): boolean {
    return this.registry.has(featureId);
  }

  /**
   * 刪除指定特徵的工具體並釋放其 C++ 記憶體（交易期間延遲釋放）
   */
  public delete(featureId: string): boolean {
    if (!this.registry.has(featureId)) {
      return false;
    }
    const existing = this.registry.get(featureId);
    const tx = this.activeTx;
    if (tx) {
      if (!tx.preTxEntries.has(featureId)) {
        tx.preTxEntries.set(
          featureId,
          existing ? { op: existing.op, shape: existing.shape } : undefined
        );
      }
      return this.registry.delete(featureId);
    }

    safeDeleteWasmObject(existing?.shape, `FeatureToolRegistry.delete("${featureId}")`);
    return this.registry.delete(featureId);
  }

  /**
   * 清空所有工具體並釋放記憶體（若存在活動交易，一併安全清理並終止交易）
   */
  public clear(): void {
    const toDispose = new Set<TopoDS_Shape>();
    for (const entry of this.registry.values()) {
      toDispose.add(entry.shape);
    }
    const tx = this.activeTx;
    if (tx) {
      tx.finalized = true;
      this.activeTx = null;
      for (const prev of tx.preTxEntries.values()) {
        if (prev) toDispose.add(prev.shape);
      }
      for (const alloc of tx.txAllocatedShapes) {
        toDispose.add(alloc);
      }
      tx.preTxEntries.clear();
      tx.txAllocatedShapes.clear();
    }
    this.registry.clear();

    for (const shape of toDispose) {
      safeDeleteWasmObject(shape, 'FeatureToolRegistry.clear');
    }
  }

  public get size(): number {
    return this.registry.size;
  }

  public keys(): IterableIterator<string> {
    return this.registry.keys();
  }

  public entries(): IterableIterator<[string, FeatureToolItem]> {
    return this.registry.entries();
  }
}

export const featureToolRegistry = new FeatureToolRegistry();

/**
 * 產生 3D 伸長填料/除料工具體 (支援圓錐曲線與 B-Spline)
 */
export function createPrismToolBody(
  oc: OpenCascadeInstance,
  params: MakePrismParams,
  scope: OCCTScope
): TopoDS_Shape {
  return makePrism(oc, params, scope);
}

/**
 * 產生 3D 旋轉填料/除料工具體 (支援圓錐曲線與 B-Spline)
 */
export function createRevolToolBody(
  oc: OpenCascadeInstance,
  params: MakeRevolParams,
  scope: OCCTScope
): TopoDS_Shape {
  return makeRevol(oc, params, scope);
}

/**
 * 複製特徵工具體供陣列與鏡射變換重用
 */
export function cloneToolBody(
  oc: OpenCascadeInstance,
  tool: FeatureToolItem,
  scope: OCCTScope
): FeatureToolItem {
  const cloned = cloneShape(oc, tool.shape, scope);
  return {
    op: tool.op,
    shape: cloned,
  };
}
