/**
 * 旋轉／旋轉除料預設軸線推論工具
 * File: FreeWebCad/src/ui/LeftPanel/revolveAxisInference.ts
 */

import { SketchLineEntity } from '../../types/sketch';

/**
 * 推論旋轉／旋轉除料特徵預設旋轉軸 (DEBT-308-1-04)：
 * 1. 若草圖內已有建構中心線，優先採用第一條建構中心線 ID。
 * 2. 若無建構中心線，檢查是否存在貼齊 y = 0 的實線段（|start.y| < 1e-3 && |end.y| < 1e-3 且長度 > 1e-3），
 *    且全部實線頂點位於單側半平面（y >= -1e-3 或 y <= 1e-3），則智慧推薦草圖局部水平軸 'u-axis'。
 * 3. 其餘情境退回呼叫端指定之預設軸（Groove 為 'v-axis'，Revolve 為 'axis-y'）。
 */
export function inferDefaultRevolveAxis(
  centerlines: SketchLineEntity[],
  regularLines: SketchLineEntity[],
  fallbackAxis: 'v-axis' | 'axis-y' = 'v-axis'
): string {
  if (centerlines.length > 0) {
    return centerlines[0].id;
  }

  if (regularLines.length > 0) {
    const hasYZeroLine = regularLines.some(
      (l) =>
        Math.abs(l.start.y) < 1e-3 &&
        Math.abs(l.end.y) < 1e-3 &&
        Math.hypot(l.end.x - l.start.x, l.end.y - l.start.y) > 1e-3
    );
    if (hasYZeroLine) {
      let allNonNegY = true;
      let allNonPosY = true;
      for (const l of regularLines) {
        if (l.start.y < -1e-3 || l.end.y < -1e-3) allNonNegY = false;
        if (l.start.y > 1e-3 || l.end.y > 1e-3) allNonPosY = false;
      }
      if (allNonNegY || allNonPosY) {
        return 'u-axis';
      }
    }
  }

  return fallbackAxis;
}
