/**
 * 3D 空間投影曲線引擎（Facade）
 * File: FreeWebCad/src/workers/cad/operations/makeProjectedCurve.ts
 */

export * from './projectedCurve/projectionMathSolver';
export * from './projectedCurve/projectionWireChainer';
import type { ProjectedCurveFeature } from '../../../types/features';
import type { ProjectedCurveEvalContext, MakeProjectedCurveResult } from './projectedCurve/projectionMathSolver';
import { executeSketchOnFace, executeSketchOnSketch } from './projectedCurve/projectionSketchModes';
import { executeNormalToFace, executeConicalToFace } from './projectedCurve/projectionNormalConicalModes';
import { OCCTScope } from '../OCCTScope';
import { ensureCompoundConstructors } from './makeTransform';

export function makeProjectedCurve(
  feature: ProjectedCurveFeature,
  ctx: ProjectedCurveEvalContext,
  scope: OCCTScope
): MakeProjectedCurveResult {
  ensureCompoundConstructors(ctx.oc);
  switch (feature.mode) {
    case 'SKETCH_ON_FACE':
      return executeSketchOnFace(feature, ctx, scope);
    case 'SKETCH_ON_SKETCH':
      return executeSketchOnSketch(feature, ctx, scope);
    case 'NORMAL_TO_FACE':
      return executeNormalToFace(feature, ctx, scope);
    case 'CONICAL_TO_FACE':
      return executeConicalToFace(feature, ctx, scope);
    default:
      throw new Error(`不支援的 3D 投影曲線模式：${String(feature.mode)}`);
  }
}
