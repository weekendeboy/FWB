/**
 * SolidWorks 草圖線性與環狀陣列 (Linear / Circular Pattern) 幾何引擎
 * File: FreeWebCad/src/viewport/tools/PatternEntitiesTool.ts
 */

import {
  SketchEntity,
  LinearPatternConfig,
  CircularPatternConfig,
} from '../../types/sketch';
import {
  PatternResult,
  PatternPreviewListener,
  setActivePatternPreview,
  getActivePatternPreview,
  subscribePatternPreview,
} from './pattern/patternHelpers';
import { executeLinearPattern } from './pattern/linearPattern';
import { executeCircularPattern } from './pattern/circularPattern';

export type { PatternResult, PatternPreviewListener };
export {
  setActivePatternPreview,
  getActivePatternPreview,
  subscribePatternPreview,
  executeLinearPattern,
  executeCircularPattern,
};

export class PatternEntitiesTool {
  public static executeLinear(
    sourceEntities: SketchEntity[],
    config: LinearPatternConfig
  ): PatternResult {
    return executeLinearPattern(sourceEntities, config);
  }

  public static executeCircular(
    sourceEntities: SketchEntity[],
    config: CircularPatternConfig
  ): PatternResult {
    return executeCircularPattern(sourceEntities, config);
  }

  public static executeLinearPattern = executeLinearPattern;
  public static executeCircularPattern = executeCircularPattern;
  public static setActivePatternPreview = setActivePatternPreview;
  public static getActivePatternPreview = getActivePatternPreview;
  public static subscribePatternPreview = subscribePatternPreview;
}
