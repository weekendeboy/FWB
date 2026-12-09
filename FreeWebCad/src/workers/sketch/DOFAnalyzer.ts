/**
 * 個別圖元自由度分析引擎 (DOFAnalyzer)
 * File: FreeWebCad/src/workers/sketch/DOFAnalyzer.ts
 *
 * 職責：
 * 委託 DOFCalculator 執行圖元自由度與定義狀態分析，保留 DOFAnalyzer 公開介面以達 100% 舊相容性。
 */

import type { GcsSystem } from '@salusoft89/planegcs';
import { SketchEntity } from '../../types/sketch';
import { DOFCalculator } from './dofCalculator';
import type { GCSWrapper } from './gcsWrapper';

export class DOFAnalyzer {
  /**
   * 分析所有圖元之個別自由度狀態
   */
  static analyze(
    sys: GcsSystem,
    entities: Record<string, SketchEntity>,
    mapper: { getEntityParams: (id: string) => Record<string, number> | undefined },
    systemDof: number
  ): Record<string, boolean> {
    return DOFCalculator.analyze(sys, entities, mapper as unknown as GCSWrapper, systemDof);
  }
}
