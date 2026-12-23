/**
 * Binary STL 匯出驗證與實體存在性止損檢查（純 TS，無執行期 OCCT / React 依賴）
 * File: FreeWebCad/src/workers/cad/io/stlValidation.ts
 *
 * 對應計畫 6A.3 / S1-SL3 優先止損：
 * 1. 嚴格拒絕 0-byte、84-byte 空 STL（0 三角形）及長度不符 `84 + 50 * N` 的截斷/損壞檔；
 * 2. 逐面讀回實際 Float32 二進位內容，攔截 NaN / Infinity、全退化三角形與有號體積 <= 0；
 * 3. 提供 `hasExportableSolid` 檢查 shape 是否至少包含一個非空 TopAbs_SOLID。
 */

import type { OpenCascadeInstance, TopoDS_Shape } from '../../../types/occ';
import { OCCTScope } from '../OCCTScope';

export const BINARY_STL_HEADER_BYTES = 84;
export const BINARY_STL_FACET_BYTES = 50;

export interface BinaryStlValidationResult {
  valid: boolean;
  triangleCount: number;
  byteLength: number;
  signedVolumeMm3: number;
  degenerateTriangleCount: number;
  nonFiniteValueCount: number;
  reason?: string;
}

export interface BinaryStlValidationOptions {
  /** 是否要求封閉實體有號體積大於 minVolumeMm3（預設 true） */
  requirePositiveVolume?: boolean;
  /** 最小合法體積閾值 (mm³)，預設 1e-9 */
  minVolumeMm3?: number;
}

/**
 * 驗證 Binary STL ArrayBuffer 的標頭完整性、實際 Float32 數值有限性、退化面比例與有號體積。
 */
export function validateBinaryStlBuffer(
  buffer: ArrayBuffer,
  options?: BinaryStlValidationOptions
): BinaryStlValidationResult {
  const requirePositiveVolume = options?.requirePositiveVolume !== false;
  const minVolumeMm3 = options?.minVolumeMm3 ?? 1e-9;
  const byteLength = buffer ? buffer.byteLength : 0;

  if (!buffer || byteLength === 0) {
    return {
      valid: false,
      triangleCount: 0,
      byteLength,
      signedVolumeMm3: 0,
      degenerateTriangleCount: 0,
      nonFiniteValueCount: 0,
      reason: 'STL 緩衝區為空 (0 bytes)',
    };
  }

  if (byteLength < BINARY_STL_HEADER_BYTES) {
    return {
      valid: false,
      triangleCount: 0,
      byteLength,
      signedVolumeMm3: 0,
      degenerateTriangleCount: 0,
      nonFiniteValueCount: 0,
      reason: `STL 長度不足 84-byte 標頭 (實際 ${byteLength} bytes)`,
    };
  }

  const view = new DataView(buffer);
  const triangleCount = view.getUint32(80, true);

  if (byteLength === BINARY_STL_HEADER_BYTES || triangleCount === 0) {
    return {
      valid: false,
      triangleCount,
      byteLength,
      signedVolumeMm3: 0,
      degenerateTriangleCount: 0,
      nonFiniteValueCount: 0,
      reason: `拒絕匯出空 STL：三角形數量為 0 (${byteLength} bytes)`,
    };
  }

  const expectedByteLength =
    BINARY_STL_HEADER_BYTES + triangleCount * BINARY_STL_FACET_BYTES;
  if (byteLength !== expectedByteLength) {
    return {
      valid: false,
      triangleCount,
      byteLength,
      signedVolumeMm3: 0,
      degenerateTriangleCount: 0,
      nonFiniteValueCount: 0,
      reason: `STL 位元組長度不符：header 宣告 ${triangleCount} 個三角形，預期 ${expectedByteLength} bytes，實際 ${byteLength} bytes`,
    };
  }

  let signedVolumeMm3 = 0;
  let degenerateTriangleCount = 0;
  let nonFiniteValueCount = 0;

  let offset = BINARY_STL_HEADER_BYTES;
  for (let t = 0; t < triangleCount; t++) {
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);

    const v1x = view.getFloat32(offset + 12, true);
    const v1y = view.getFloat32(offset + 16, true);
    const v1z = view.getFloat32(offset + 20, true);

    const v2x = view.getFloat32(offset + 24, true);
    const v2y = view.getFloat32(offset + 28, true);
    const v2z = view.getFloat32(offset + 32, true);

    const v3x = view.getFloat32(offset + 36, true);
    const v3y = view.getFloat32(offset + 40, true);
    const v3z = view.getFloat32(offset + 44, true);

    offset += BINARY_STL_FACET_BYTES;

    if (!Number.isFinite(nx)) nonFiniteValueCount++;
    if (!Number.isFinite(ny)) nonFiniteValueCount++;
    if (!Number.isFinite(nz)) nonFiniteValueCount++;
    if (!Number.isFinite(v1x)) nonFiniteValueCount++;
    if (!Number.isFinite(v1y)) nonFiniteValueCount++;
    if (!Number.isFinite(v1z)) nonFiniteValueCount++;
    if (!Number.isFinite(v2x)) nonFiniteValueCount++;
    if (!Number.isFinite(v2y)) nonFiniteValueCount++;
    if (!Number.isFinite(v2z)) nonFiniteValueCount++;
    if (!Number.isFinite(v3x)) nonFiniteValueCount++;
    if (!Number.isFinite(v3y)) nonFiniteValueCount++;
    if (!Number.isFinite(v3z)) nonFiniteValueCount++;

    if (
      !Number.isFinite(v1x) ||
      !Number.isFinite(v1y) ||
      !Number.isFinite(v1z) ||
      !Number.isFinite(v2x) ||
      !Number.isFinite(v2y) ||
      !Number.isFinite(v2z) ||
      !Number.isFinite(v3x) ||
      !Number.isFinite(v3y) ||
      !Number.isFinite(v3z)
    ) {
      continue;
    }

    const ax = v2x - v1x;
    const ay = v2y - v1y;
    const az = v2z - v1z;
    const bx = v3x - v1x;
    const by = v3y - v1y;
    const bz = v3z - v1z;

    const crossX = ay * bz - az * by;
    const crossY = az * bx - ax * bz;
    const crossZ = ax * by - ay * bx;
    const areaDouble = Math.hypot(crossX, crossY, crossZ);
    if (areaDouble <= 1e-12) {
      degenerateTriangleCount++;
    }

    // 有號四面體體積：dot(v1, cross(v2, v3)) / 6
    const v2xv3x = v2y * v3z - v2z * v3y;
    const v2xv3y = v2z * v3x - v2x * v3z;
    const v2xv3z = v2x * v3y - v2y * v3x;
    signedVolumeMm3 += (v1x * v2xv3x + v1y * v2xv3y + v1z * v2xv3z) / 6;
  }

  if (nonFiniteValueCount > 0) {
    return {
      valid: false,
      triangleCount,
      byteLength,
      signedVolumeMm3,
      degenerateTriangleCount,
      nonFiniteValueCount,
      reason: `STL 含非有限浮點數 (NaN/Infinity)，共 ${nonFiniteValueCount} 個欄位異常`,
    };
  }

  if (degenerateTriangleCount === triangleCount) {
    return {
      valid: false,
      triangleCount,
      byteLength,
      signedVolumeMm3,
      degenerateTriangleCount,
      nonFiniteValueCount,
      reason: `STL 所有 ${triangleCount} 個三角形皆為退化零面積面`,
    };
  }

  if (requirePositiveVolume && signedVolumeMm3 <= minVolumeMm3) {
    return {
      valid: false,
      triangleCount,
      byteLength,
      signedVolumeMm3,
      degenerateTriangleCount,
      nonFiniteValueCount,
      reason: `STL 有號體積不合法 (${signedVolumeMm3.toFixed(6)} mm³ <= ${minVolumeMm3} mm³)，可能為開曲面或法線內外翻轉`,
    };
  }

  return {
    valid: true,
    triangleCount,
    byteLength,
    signedVolumeMm3,
    degenerateTriangleCount,
    nonFiniteValueCount,
  };
}

/**
 * 檢查指定 TopoDS_Shape 是否至少包含 1 個非空 TopAbs_SOLID（嚴格以 OCCTScope 釋放）。
 */
export function hasExportableSolid(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape
): boolean {
  if (!shape || (typeof shape.IsNull === 'function' && shape.IsNull())) {
    return false;
  }
  const scope = new OCCTScope();
  try {
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        shape,
        oc.TopAbs_ShapeEnum.TopAbs_SOLID,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      )
    );
    while (exp.More()) {
      const cur = scope.track(exp.Current());
      if (cur && (typeof cur.IsNull !== 'function' || !cur.IsNull())) {
        return true;
      }
      exp.Next();
    }
    return false;
  } finally {
    scope.dispose();
  }
}
