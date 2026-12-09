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
import { OCCTScope } from './OCCTScope';
import { makePrism, MakePrismParams } from './operations/makePrism';
import { makeRevol, MakeRevolParams } from './operations/makeRevol';
import { cloneShape, FeatureToolItem } from './operations/makeTransform';

export type { FeatureToolItem };

export class FeatureToolRegistry {
  private registry = new Map<string, FeatureToolItem>();

  /**
   * 寫入或更新特徵工具體快取
   * 若該 featureId 已存在舊形體，先明確釋放其 C++ 記憶體
   */
  public set(featureId: string, op: 'FUSE' | 'CUT', shape: TopoDS_Shape): void {
    const existing = this.registry.get(featureId);
    if (existing && existing.shape !== shape) {
      try {
        if (typeof existing.shape.delete === 'function') {
          const isDel =
            typeof existing.shape.isDeleted === 'function'
              ? existing.shape.isDeleted()
              : Boolean(existing.shape.isDeleted);
          if (!isDel) {
            existing.shape.delete();
            if (typeof existing.shape.isDeleted !== 'function') {
              existing.shape.isDeleted = true;
            }
          }
        }
      } catch (err) {
        console.warn(`FeatureToolRegistry: failed to dispose tool shape for "${featureId}":`, err);
      }
    }
    this.registry.set(featureId, { op, shape });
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
   * 刪除指定特徵的工具體並釋放其 C++ 記憶體
   */
  public delete(featureId: string): boolean {
    const existing = this.registry.get(featureId);
    if (existing) {
      try {
        if (typeof existing.shape.delete === 'function') {
          const isDel =
            typeof existing.shape.isDeleted === 'function'
              ? existing.shape.isDeleted()
              : Boolean(existing.shape.isDeleted);
          if (!isDel) {
            existing.shape.delete();
            if (typeof existing.shape.isDeleted !== 'function') {
              existing.shape.isDeleted = true;
            }
          }
        }
      } catch (err) {
        console.warn(`FeatureToolRegistry: failed to delete tool shape for "${featureId}":`, err);
      }
      return this.registry.delete(featureId);
    }
    return false;
  }

  /**
   * 清空所有工具體並釋放記憶體
   */
  public clear(): void {
    for (const [featureId, entry] of this.registry.entries()) {
      try {
        if (entry.shape && typeof entry.shape.delete === 'function') {
          const isDel =
            typeof entry.shape.isDeleted === 'function'
              ? entry.shape.isDeleted()
              : Boolean(entry.shape.isDeleted);
          if (!isDel) {
            entry.shape.delete();
            if (typeof entry.shape.isDeleted !== 'function') {
              entry.shape.isDeleted = true;
            }
          }
        }
      } catch (err) {
        console.warn(`FeatureToolRegistry: failed to clear tool shape for "${featureId}":`, err);
      }
    }
    this.registry.clear();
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
