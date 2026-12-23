/**
 * OpenCASCADE TopoDS_Shape 拓撲實體快取池
 * File: FreeWebCad/src/workers/cad/ShapeRegistry.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二 與 docs/ARCHITECTURE_MAPPING.md 第 5.3 節：
 * 依據 featureId 儲存拓撲形體快取，防止重算時頻繁重複建模。
 * 實作覆寫防洩漏：當相同 featureId 被重新計算並賦值時，
 * 必須先明確呼叫舊實例的 .delete() 釋放 WASM 記憶體，再存入新形體！
 */

import { TopoDS_Shape } from '../../types/occ';
import { type DeferredTransaction, safeDeleteWasmObject } from './OCCTScope';
import { isKernelProfilerEnabled, tagRegistryShape } from './profiler';

interface ShapeRegistryTransactionState {
  preTxEntries: Map<string, TopoDS_Shape | undefined>;
  txAllocatedShapes: Set<TopoDS_Shape>;
  finalized: boolean;
}

export class ShapeRegistry {
  private shapes: Map<string, TopoDS_Shape> = new Map();
  private activeTx: ShapeRegistryTransactionState | null = null;

  /**
   * 查詢目前是否處於活動中的延遲釋放交易
   */
  public isInTransaction(): boolean {
    return this.activeTx !== null;
  }

  /**
   * 開啟延遲釋放交易（Deferred-Disposal Transaction）
   * 交易期間 set / delete 不立即呼叫舊 C++ 形體 .delete()，
   * 僅於 commit() 時釋放不再存活之舊形體與被覆寫中間形體；
   * 若呼叫 rollback()，則完整還原交易前形體指標並僅釋放交易期新建立之形體。
   */
  public beginTransaction(): DeferredTransaction {
    if (this.activeTx !== null) {
      throw new Error('ShapeRegistry: transaction already active');
    }
    const tx: ShapeRegistryTransactionState = {
      preTxEntries: new Map<string, TopoDS_Shape | undefined>(),
      txAllocatedShapes: new Set<TopoDS_Shape>(),
      finalized: false,
    };
    this.activeTx = tx;

    return {
      commit: () => this.commitActiveTransaction(tx),
      rollback: () => this.rollbackActiveTransaction(tx),
    };
  }

  private commitActiveTransaction(tx: ShapeRegistryTransactionState): void {
    if (tx.finalized || this.activeTx !== tx) {
      return;
    }
    tx.finalized = true;
    this.activeTx = null;

    const liveShapes = new Set<TopoDS_Shape>(this.shapes.values());
    const candidates = new Set<TopoDS_Shape>();
    for (const prev of tx.preTxEntries.values()) {
      if (prev) candidates.add(prev);
    }
    for (const alloc of tx.txAllocatedShapes) {
      candidates.add(alloc);
    }
    tx.preTxEntries.clear();
    tx.txAllocatedShapes.clear();

    for (const shape of candidates) {
      if (!liveShapes.has(shape)) {
        safeDeleteWasmObject(shape, 'ShapeRegistry.commit');
      }
    }
  }

  private rollbackActiveTransaction(tx: ShapeRegistryTransactionState): void {
    if (tx.finalized || this.activeTx !== tx) {
      return;
    }
    tx.finalized = true;
    this.activeTx = null;

    for (const [featureId, prev] of tx.preTxEntries.entries()) {
      if (prev === undefined) {
        this.shapes.delete(featureId);
      } else {
        this.shapes.set(featureId, prev);
      }
    }

    const liveShapes = new Set<TopoDS_Shape>(this.shapes.values());
    const allocated = Array.from(tx.txAllocatedShapes);
    tx.preTxEntries.clear();
    tx.txAllocatedShapes.clear();

    for (const shape of allocated) {
      if (!liveShapes.has(shape)) {
        safeDeleteWasmObject(shape, 'ShapeRegistry.rollback');
      }
    }
  }

  /**
   * 寫入或更新特徵形體快取
   * 若無活動交易且 featureId 已存在舊形體，立即呼叫舊形體的 .delete() 避免 WASM OOM 洩漏；
   * 若位於交易中，則延遲釋放至 commit() / rollback()。
   * @param featureId 特徵 ID
   * @param shape TopoDS_Shape 實例
   */
  public set(featureId: string, shape: TopoDS_Shape): void {
    const existing = this.shapes.get(featureId);
    const tx = this.activeTx;
    if (tx) {
      if (!tx.preTxEntries.has(featureId)) {
        tx.preTxEntries.set(featureId, existing);
      }
      if (existing && existing !== shape) {
        tx.txAllocatedShapes.add(existing);
      }
      tx.txAllocatedShapes.add(shape);
      this.shapes.set(featureId, shape);
      if (isKernelProfilerEnabled()) {
        tagRegistryShape(featureId, shape);
      }
      return;
    }

    if (existing && existing !== shape) {
      safeDeleteWasmObject(existing, `ShapeRegistry.set("${featureId}")`);
    }
    this.shapes.set(featureId, shape);
    if (isKernelProfilerEnabled()) {
      tagRegistryShape(featureId, shape);
    }
  }

  /**
   * 取得指定特徵的形體快取
   */
  public get(featureId: string): TopoDS_Shape | undefined {
    return this.shapes.get(featureId);
  }

  /**
   * 檢查指定特徵是否存在於快取池
   */
  public has(featureId: string): boolean {
    return this.shapes.has(featureId);
  }

  /**
   * 刪除指定特徵的形體快取並釋放其 C++ 記憶體（交易期間延遲釋放）
   * @param featureId 特徵 ID
   * @returns 若存在且成功刪除回傳 true，否則 false
   */
  public delete(featureId: string): boolean {
    if (!this.shapes.has(featureId)) {
      return false;
    }
    const shape = this.shapes.get(featureId);
    const tx = this.activeTx;
    if (tx) {
      if (!tx.preTxEntries.has(featureId)) {
        tx.preTxEntries.set(featureId, shape);
      }
      return this.shapes.delete(featureId);
    }

    safeDeleteWasmObject(shape, `ShapeRegistry.delete("${featureId}")`);
    return this.shapes.delete(featureId);
  }

  /**
   * 清空所有快取形體並釋放其 C++ 記憶體（若存在活動交易，一併安全清理並終止交易）
   */
  public clear(): void {
    const toDispose = new Set<TopoDS_Shape>(this.shapes.values());
    const tx = this.activeTx;
    if (tx) {
      tx.finalized = true;
      this.activeTx = null;
      for (const prev of tx.preTxEntries.values()) {
        if (prev) toDispose.add(prev);
      }
      for (const alloc of tx.txAllocatedShapes) {
        toDispose.add(alloc);
      }
      tx.preTxEntries.clear();
      tx.txAllocatedShapes.clear();
    }
    this.shapes.clear();

    for (const shape of toDispose) {
      safeDeleteWasmObject(shape, 'ShapeRegistry.clear');
    }
  }

  /**
   * 批次移除指定特徵清單（例如特徵樹 Rollback 回溯或下游特徵失效時）
   * @param featureIds 特徵 ID 陣列
   */
  public removeSubsequent(featureIds: string[]): void {
    for (const id of featureIds) {
      this.delete(id);
    }
  }

  /**
   * 快取池內當前形體數量
   */
  public get size(): number {
    return this.shapes.size;
  }

  /**
   * 走訪當前快取之特徵 ID 迭代器
   */
  public keys(): IterableIterator<string> {
    return this.shapes.keys();
  }
}

/** 全域單例 ShapeRegistry 快取池 */
export const shapeRegistry = new ShapeRegistry();
