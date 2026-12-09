/**
 * OpenCASCADE C++ WASM 記憶體回收管家 (RAII Disposer)
 * File: FreeWebCad/src/workers/cad/OCCTScope.ts
 *
 * 嚴格遵守 GEMINI.md 鐵律二：
 * JavaScript GC 不會自動釋放 Emscripten C++ 堆積實例，
 * 凡建立之 gp_*、BRep*、TopExp_*、臨時 TopoDS_* 必須透過 OCCTScope 逆序呼叫 .delete() 釋放。
 */

export interface Deletable {
  delete(): void;
  isDeleted?: boolean | (() => boolean);
}

export class OCCTScope {
  private tracker: Set<Deletable> = new Set<Deletable>();
  private disposeListeners: Array<() => void> = [];

  /**
   * 註冊生命週期結束回呼（用於清理綁定於當前 Scope 之暫存快取）
   */
  public onDispose(cb: () => void): void {
    this.disposeListeners.push(cb);
  }

  /**
   * 追蹤並登記一個需在生命週期結束時銷毀的 C++ 實例
   * @param obj 具備 delete() 方法的 C++ 綁定物件
   * @returns 原物件
   */
  public track<T extends Deletable>(obj: T): T {
    if (obj && typeof obj.delete === 'function') {
      this.tracker.add(obj);
    }
    return obj;
  }

  /**
   * 批次追蹤多個 C++ 實例
   * @param objs 物件陣列
   * @returns 原物件陣列
   */
  public trackAll<T extends Deletable>(objs: T[]): T[] {
    for (const obj of objs) {
      this.track(obj);
    }
    return objs;
  }

  /**
   * 登記 Standard_Transient C++ 實例（由後續 Handle_* 託管生命週期，其底層記憶體隨 Handle 釋放）
   * @param obj Standard_Transient 實例
   * @returns 原物件
   */
  public trackTransient<T>(obj: T): T {
    return obj;
  }

  /**
   * 從管家追蹤池中解除登記（例如運算產生之最終 Shape 需交予 ShapeRegistry 快取，不在此處銷毀）
   * @param obj 欲解除追蹤的物件
   * @returns 原物件
   */
  public untrack<T extends Deletable>(obj: T): T {
    this.tracker.delete(obj);
    return obj;
  }

  /**
   * 當前追蹤中的物件數量
   */
  public get size(): number {
    return this.tracker.size;
  }

  /**
   * 釋放所有被追蹤的 C++ 實例 (逆序銷毀 LIFO，確保依賴項先於底層幾何解構)
   */
  public dispose(): void {
    while (this.disposeListeners.length > 0) {
      const cb = this.disposeListeners.pop();
      try {
        cb?.();
      } catch {
        // ignore listener cleanup errors
      }
    }
    const items = Array.from(this.tracker);
    this.tracker.clear();
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      try {
        if (item && typeof item.delete === 'function') {
          const alreadyDeleted =
            typeof item.isDeleted === 'function'
              ? item.isDeleted()
              : Boolean(item.isDeleted);
          if (!alreadyDeleted) {
            item.delete();
            if (typeof item.isDeleted !== 'function') {
              item.isDeleted = true;
            }
          }
        }
      } catch (err) {
        console.warn('OCCTScope.dispose error encountered:', err);
      }
    }
  }

  /**
   * 同步 RAII 輔助函式：自動建立 Scope 並於函式執行完畢後無條件 dispose()
   */
  public static run<R>(fn: (scope: OCCTScope) => R): R {
    const scope = new OCCTScope();
    try {
      return fn(scope);
    } finally {
      scope.dispose();
    }
  }

  /**
   * 非同步 RAII 輔助函式：自動建立 Scope 並於 Promise 完成後無條件 dispose()
   */
  public static async runAsync<R>(fn: (scope: OCCTScope) => Promise<R>): Promise<R> {
    const scope = new OCCTScope();
    try {
      return await fn(scope);
    } finally {
      scope.dispose();
    }
  }
}
