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

export class ShapeRegistry {
  private shapes: Map<string, TopoDS_Shape> = new Map();

  /**
   * 寫入或更新特徵形體快取
   * 若該 featureId 已存在舊形體，必須先呼叫舊形體的 .delete() 避免 WASM OOM 洩漏
   * @param featureId 特徵 ID
   * @param shape TopoDS_Shape 實例
   */
  public set(featureId: string, shape: TopoDS_Shape): void {
    const existing = this.shapes.get(featureId);
    if (existing && existing !== shape) {
      try {
        if (typeof existing.delete === 'function') {
          const alreadyDeleted =
            typeof existing.isDeleted === 'function'
              ? existing.isDeleted()
              : Boolean(existing.isDeleted);
          if (!alreadyDeleted) {
            existing.delete();
            if (typeof existing.isDeleted !== 'function') {
              existing.isDeleted = true;
            }
          }
        }
      } catch (err) {
        console.warn(`ShapeRegistry: failed to dispose previous shape for feature "${featureId}":`, err);
      }
    }
    this.shapes.set(featureId, shape);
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
   * 刪除指定特徵的形體快取並釋放其 C++ 記憶體
   * @param featureId 特徵 ID
   * @returns 若存在且成功刪除回傳 true，否則 false
   */
  public delete(featureId: string): boolean {
    const shape = this.shapes.get(featureId);
    if (shape) {
      try {
        if (typeof shape.delete === 'function') {
          const alreadyDeleted =
            typeof shape.isDeleted === 'function'
              ? shape.isDeleted()
              : Boolean(shape.isDeleted);
          if (!alreadyDeleted) {
            shape.delete();
            if (typeof shape.isDeleted !== 'function') {
              shape.isDeleted = true;
            }
          }
        }
      } catch (err) {
        console.warn(`ShapeRegistry: failed to delete shape for feature "${featureId}":`, err);
      }
      return this.shapes.delete(featureId);
    }
    return false;
  }

  /**
   * 清空所有快取形體並釋放其 C++ 記憶體
   */
  public clear(): void {
    for (const [featureId, shape] of this.shapes.entries()) {
      try {
        if (shape && typeof shape.delete === 'function') {
          const alreadyDeleted =
            typeof shape.isDeleted === 'function'
              ? shape.isDeleted()
              : Boolean(shape.isDeleted);
          if (!alreadyDeleted) {
            shape.delete();
            if (typeof shape.isDeleted !== 'function') {
              shape.isDeleted = true;
            }
          }
        }
      } catch (err) {
        console.warn(`ShapeRegistry: failed to dispose shape for "${featureId}" during clear():`, err);
      }
    }
    this.shapes.clear();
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
