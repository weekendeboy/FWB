/**
 * 自由度計算與部分冗餘/衝突分析器 (DOFCalculator / DOFAnalyzer)
 * File: FreeWebCad/src/workers/sketch/dofCalculator.ts
 *
 * 職責：
 * 1. 精確計算各草圖圖元本徵自由度 (Intrinsic Degrees of Freedom)：
 *    - 點 (POINT): 2 DOF (X, Y)
 *    - 線 (LINE): 4 DOF (x1, y1, x2, y2)
 *    - 圓 (CIRCLE): 3 DOF (cx, cy, r)
 *    - 圓弧 (ARC): 5 DOF (cx, cy, r, startAngle, endAngle)
 *    - 槽口 (SLOT): 5 DOF (c1x, c1y, c2x, c2y, r)
 *    - 自由橢圓 (ELLIPSE): 5 DOF (中心 X, Y + 長半軸 a + 短半軸 b + 旋轉角 θ)
 *    - 自由橢圓弧 (ARC_OF_ELLIPSE): 7 DOF (5 + 起始角 + 結束角)
 *    - 自由拋物線 (PARABOLA): 4 DOF (頂點 X, Y + 焦距 p + 旋轉角 θ)
 *    - 自由拋物弧 (ARC_OF_PARABOLA): 6 DOF (4 + 起始參數 + 結束參數)
 *    - 自由雙曲線 (HYPERBOLA): 5 DOF (中心 X, Y + 實半軸 a + 虛半軸 b + 旋轉角 θ)
 *    - 自由雙曲弧 (ARC_OF_HYPERBOLA): 7 DOF (5 + 起始參數 + 結束參數)
 *    - 自由 n 階 B-Spline (m 個控制點): 2m DOF (每個控制點 X, Y)
 * 2. 結合 PlaneGCS 求解器診斷方法 (dof, has_redundant, get_conflicting, get_redundant, get_partially_redundant)
 *    進行雅可比奇異性與冗餘分析。
 * 3. 欠定義特徵著色分析 (entityDofMap)：
 *    - 識別每個圖元是否處於完全定義狀態 (true, 深黑著色) 或欠定義狀態 (false, 亮藍著色)。
 * 4. 100% RAII 例外安全管理，測試標籤 (99999) 求解後即時清理。
 */

import type { GcsSystem } from '@salusoft89/planegcs';
import { Algorithm } from '@salusoft89/planegcs';
import { SketchEntity, SketchBSplineEntity } from '../../types/sketch';
import { GCSWrapper } from './gcsWrapper';

export class DOFCalculator {
  private static readonly TEST_TAG = 99999;

  /**
   * 計算個別圖元之本徵自由度 (Intrinsic DOF)
   */
  static getEntityIntrinsicDof(entity: SketchEntity): number {
    switch (entity.type) {
      case 'POINT':
        return 2;
      case 'LINE':
        return 4;
      case 'CIRCLE':
        return 3;
      case 'ARC':
        return 5;
      case 'SLOT':
        return 5;
      case 'ELLIPSE':
        return 5;
      case 'ARC_OF_ELLIPSE':
        return 7;
      case 'PARABOLA':
        return 4;
      case 'ARC_OF_PARABOLA':
        return 6;
      case 'HYPERBOLA':
        return 5;
      case 'ARC_OF_HYPERBOLA':
        return 7;
      case 'BSPLINE': {
        const bs = entity as SketchBSplineEntity;
        return bs.poles ? bs.poles.length * 2 : 6;
      }
      default:
        return 2;
    }
  }

  /**
   * 計算草圖中所有圖元之未加約束初始總自由度
   */
  static calculateInitialDof(entities: Record<string, SketchEntity>): number {
    let totalDof = 0;
    for (const entity of Object.values(entities)) {
      if (!entity.isConstruction) {
        totalDof += DOFCalculator.getEntityIntrinsicDof(entity);
      }
    }
    return totalDof;
  }

  /**
   * 分析求解後各圖元個別定義狀態 (entityDofMap)
   * true: 完全定義 (Fully Constrained)
   * false: 欠定義 (Under Constrained)
   */
  static analyze(
    sys: GcsSystem,
    entities: Record<string, SketchEntity>,
    wrapper: GCSWrapper,
    systemDof: number
  ): Record<string, boolean> {
    const entityDofMap: Record<string, boolean> = {};

    // 1. 若全域系統剩餘自由度為 0，所有圖元皆為完全定義
    if (systemDof === 0) {
      for (const id of Object.keys(entities)) {
        entityDofMap[id] = true;
      }
      return entityDofMap;
    }

    const testTag = DOFCalculator.TEST_TAG;
    const testFix = sys.push_p_param(0, true);
    const paramFixedCache = new Map<number, boolean>();

    try {
      for (const id of Object.keys(entities)) {
        const params = wrapper.getEntityParams(id);
        if (!params || Object.keys(params).length === 0) {
          entityDofMap[id] = false;
          continue;
        }

        let allParamsFixed = true;

        for (const pIdx of Object.values(params)) {
          let isFixed = paramFixedCache.get(pIdx);

          if (isFixed === undefined) {
            try {
              const curVal = sys.get_p_param(pIdx);
              sys.set_p_param(testFix, curVal, true);
              sys.add_constraint_equal(pIdx, testFix, testTag, true, 0, 1.0);

              sys.solve_system(Algorithm.LevenbergMarquardt);

              // 若加入該參數固定約束後系統產生冗餘 (has_redundant) 或系統 dof 未減少，
              // 代表該參數原本已被現有約束鎖定
              isFixed = sys.has_redundant() || sys.dof() === systemDof;
            } catch {
              isFixed = false;
            } finally {
              try {
                sys.clear_by_id(testTag);
              } catch {
                // ignore
              }
            }

            paramFixedCache.set(pIdx, isFixed);
          }

          if (!isFixed) {
            allParamsFixed = false;
            break;
          }
        }

        entityDofMap[id] = allParamsFixed;
      }
    } finally {
      try {
        sys.clear_by_id(testTag);
      } catch {
        // ignore
      }
    }

    return entityDofMap;
  }
}
