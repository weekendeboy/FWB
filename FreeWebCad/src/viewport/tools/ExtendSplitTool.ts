/**
 * SolidWorks Extend (延伸) 與 Split (分割) 圖元幾何處理工具
 * File: FreeWebCad/src/viewport/tools/ExtendSplitTool.ts
 */

import { extendEntity } from './trim/extendEntity';
import { splitEntityAtPoint } from './trim/splitAtPoint';

export type { ExtendResult } from './trim/extendEntity';
export type { SplitResult } from './trim/splitAtPoint';

export {
  extendEntity,
  distancePointToLineOrArc,
  buildExtendTargets,
} from './trim/extendEntity';

export {
  splitEntityAtPoint,
  resolvePartnerContactAngle,
} from './trim/splitAtPoint';

export class ExtendSplitTool {
  /**
   * 延伸線段、圓弧或 SLOT 邊界至最接近之草圖實體交點
   */
  public static extendEntity = extendEntity;

  /**
   * 分割線段、圓弧、整圓、橢圓、橢圓弧、B-Spline 或 SLOT 邊界為兩段 (P1-10, P2-04)
   */
  public static splitEntity = splitEntityAtPoint;
}
