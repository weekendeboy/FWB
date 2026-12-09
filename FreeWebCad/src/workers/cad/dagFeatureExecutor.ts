/**
 * CAD 幾何特徵造型執行分派管線（Coordinator Facade）
 * File: FreeWebCad/src/workers/cad/dagFeatureExecutor.ts
 */

import {
  type FeatureExecutionContext,
  type FeatureExecutionResult,
  type ResolveFeatureProfileParams,
  resolveFeatureProfileShape,
} from './executors/executorTypes';
import { executeMultiBodyBooleanFeature } from './executors/scopedBooleanExecutor';
import { executeSplitBodyFeature, resolveMoveCopyTargets } from './executors/scopedPatternAndSplitExecutor';
import { executeDatumAndCurveFeature } from './executors/datumAndCurveExecutor';
import { executeExtrudeHoleRevolveFeature, resolveExtrudeToolPrism } from './executors/extrudeHoleRevolveExecutor';
import { executeSweepLoftFeature } from './executors/sweepLoftExecutor';
import { executeDressupModifyFeature } from './executors/dressupModifyExecutor';
import { executePatternBooleanMoveFeature } from './executors/patternBooleanMoveExecutor';
import { executeSurfaceDispatchFeature, executeSurfaceFeatureShape } from './executors/surfaceEditDispatchExecutor';
import { buildAdvancedLoftToolShape } from './executors/advancedLoftBoundaryAdapter';

export {
  type FeatureExecutionContext,
  type FeatureExecutionResult,
  type ResolveFeatureProfileParams,
  resolveFeatureProfileShape,
  executeMultiBodyBooleanFeature,
  executeSplitBodyFeature,
  resolveMoveCopyTargets,
  resolveExtrudeToolPrism,
  executeSurfaceFeatureShape,
  buildAdvancedLoftToolShape,
};

export function executeFeature(ctx: FeatureExecutionContext): FeatureExecutionResult {
  return (
    executeDatumAndCurveFeature(ctx) ??
    executeExtrudeHoleRevolveFeature(ctx) ??
    executeSweepLoftFeature(ctx) ??
    executeDressupModifyFeature(ctx) ??
    executePatternBooleanMoveFeature(ctx) ??
    executeSurfaceDispatchFeature(ctx) ??
    {}
  );
}
