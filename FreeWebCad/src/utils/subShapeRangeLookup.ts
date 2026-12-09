/**
 * 純 TypeScript 拓撲圖元區間反查與快速索引工具（Zero OCCT / Worker 依賴）
 * File: FreeWebCad/src/utils/subShapeRangeLookup.ts
 *
 * 職責：
 * 1. findSubShapeRangeByPrimitive：對嚴格遞增之 SubShapePrimitiveRange[] 執行 O(log F) 二分反查。
 * 2. buildSubShapeRangeMap / findSubShapeRangeById：建構 O(1) 區間快取字典，供高亮網格切片與視埠拾取使用。
 */

import type { SubShapePrimitiveRange } from '../types/worker-rpc';

/**
 * O(log F) 二分搜尋反查：
 * 依據三角形索引或邊線段索引，於嚴格遞增之 SubShapePrimitiveRange[] 中定位對應拓撲區間；
 * 越界或無命中時回傳 null。
 */
export function findSubShapeRangeByPrimitive(
  ranges: readonly SubShapePrimitiveRange[] | undefined,
  primitiveIndex: number
): SubShapePrimitiveRange | null {
  if (!ranges || !Number.isInteger(primitiveIndex) || primitiveIndex < 0 || ranges.length === 0) {
    return null;
  }

  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = ranges[mid];
    if (primitiveIndex < range.first) {
      hi = mid - 1;
    } else if (primitiveIndex >= range.first + range.count) {
      lo = mid + 1;
    } else {
      return range;
    }
  }

  return null;
}

/**
 * 建立以拓撲索引 ID (0-based face/edge index) 為鍵之 O(1) 查詢映射表
 */
export function buildSubShapeRangeMap(
  ranges: readonly SubShapePrimitiveRange[] | undefined
): Map<number, SubShapePrimitiveRange> | undefined {
  if (!ranges || ranges.length === 0) {
    return undefined;
  }
  const map = new Map<number, SubShapePrimitiveRange>();
  for (const r of ranges) {
    map.set(r.id, r);
  }
  return map;
}

/**
 * 依據拓撲 ID 查詢對應之連續圖元區間（優先走 O(1) Map）
 */
export function findSubShapeRangeById(
  ranges: readonly SubShapePrimitiveRange[] | undefined,
  rangeMap: ReadonlyMap<number, SubShapePrimitiveRange> | undefined,
  targetId: number
): SubShapePrimitiveRange | null {
  if (targetId < 0 || !Number.isInteger(targetId)) {
    return null;
  }
  if (rangeMap) {
    return rangeMap.get(targetId) ?? null;
  }
  if (!ranges || ranges.length === 0) {
    return null;
  }
  if (targetId < ranges.length && ranges[targetId].id === targetId) {
    return ranges[targetId];
  }
  return ranges.find((r) => r.id === targetId) ?? null;
}
