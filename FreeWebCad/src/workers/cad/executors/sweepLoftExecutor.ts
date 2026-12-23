/**
 * File: FreeWebCad/src/workers/cad/executors/sweepLoftExecutor.ts
 */

import { Vector3D } from '../../../types/math';
import {
  SweepFeature,
  LoftFeature,
} from '../../../types/features';
import {
  DAGRepairedFeatureUpdate,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import { makeSweep, makeSweepToolShape } from '../operations/makeSweep';
import {
  makeLoft,
  makeLoftToolShape,
  resolveLoftSpineAxis,
  cutLoftWithCoplanarFallback,
} from '../operations/makeLoft';
import {
  cloneShape,
} from '../operations/makeTransform';
import {
  registerStandaloneSolids,
  syncRegistryFromCompoundFallback,
} from '../solidScopeEngine';
import { FeatureExecutionContext, FeatureExecutionResult } from './executorTypes';
import { applyScopedSolidBoolean } from './scopedBooleanExecutor';
import { buildAdvancedLoftToolShape } from './advancedLoftBoundaryAdapter';

export function executeSweepLoftFeature(ctx: FeatureExecutionContext): FeatureExecutionResult | undefined {
  const {
    oc, feat, allFeatures, currentSolid, evaluatedSketchPlanes, evaluatedDatumPlanes,
    evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>(),
    evaluatedDatumPoints = new Map<string, EvaluatedDatumPointPose>(),
    evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>(),
    shapeRegistry, setFeatureTool, scope, bodyId, solidRegistry,
  } = ctx;
  switch (feat.type) {
    case 'SWEEP': {
      const sw = feat as SweepFeature;
      const datumPointsVec = new Map<string, Vector3D>();
      for (const [k, v] of evaluatedDatumPoints.entries()) {
        datumPointsVec.set(k, v.position);
      }

      if (solidRegistry && bodyId && sw.scopeMode !== undefined) {
        const { toolShape: toolRaw, repairedPathEdgeRefs } = makeSweepToolShape(
          oc,
          {
            sweep: sw,
            baseShape: currentSolid,
            allFeatures,
            evaluatedSketchPlanes,
            evaluatedDatumPlanes,
            evaluatedDatumLines,
            evaluatedDatumPoints: datumPointsVec,
            evaluatedCoordSystems,
            resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
          },
          scope
        );
        if (repairedPathEdgeRefs) {
          try {
            sw.pathEdgeRefs = repairedPathEdgeRefs;
          } catch {
            // Safe against frozen object
          }
        }
        const toolShape = scope.track(toolRaw);
        const toolCopy = cloneShape(oc, toolShape, scope);
        setFeatureTool(sw.id, sw.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);

        const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
          oc,
          featureId: sw.id,
          featureName: sw.name,
          operation: sw.operation === 'SUBTRACT' ? 'CUT' : 'FUSE',
          toolShape,
          currentSolid,
          mergeSolids: sw.mergeSolids !== false,
          scopeConfig: sw,
          bodyId,
          solidRegistry,
          scope,
        });

        if (!resultSolid || resultSolid.IsNull()) {
          throw new Error(`路徑掃掠「${sw.name}」未能產生有效的 3D 實體。`);
        }

        shapeRegistry.set(sw.id, resultSolid);
        const repairedSw: DAGRepairedFeatureUpdate | undefined =
          redirectedTargetKeys || repairedPathEdgeRefs
            ? {
                featureId: sw.id,
                ...(repairedPathEdgeRefs ? { pathEdgeRefs: repairedPathEdgeRefs } : {}),
                ...(redirectedTargetKeys ? { targetSolidKeys: redirectedTargetKeys } : {}),
              }
            : undefined;
        return {
          newSolid: resultSolid,
          lastSolidId: sw.id,
          ...(repairedSw ? { repairedFeature: repairedSw } : {}),
        };
      }

      const { toolShape, resultSolid, repairedPathEdgeRefs } = makeSweep(
        oc,
        {
          sweep: sw,
          baseShape: currentSolid,
          allFeatures,
          evaluatedSketchPlanes,
          evaluatedDatumPlanes,
          evaluatedDatumLines,
          evaluatedDatumPoints: datumPointsVec,
          evaluatedCoordSystems,
          resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
        },
        scope
      );

      if (repairedPathEdgeRefs) {
        try {
          sw.pathEdgeRefs = repairedPathEdgeRefs;
        } catch {
          // Safe against frozen object
        }
      }

      const toolCopy = cloneShape(oc, toolShape, scope);
      setFeatureTool(sw.id, sw.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);

      if (solidRegistry && bodyId) {
        if (!currentSolid || currentSolid.IsNull() || (sw.operation !== 'SUBTRACT' && sw.mergeSolids === false)) {
          registerStandaloneSolids(oc, bodyId, sw.id, sw.name, toolShape, solidRegistry, scope);
        } else {
          syncRegistryFromCompoundFallback(
            oc,
            bodyId,
            sw.id,
            sw.name,
            resultSolid,
            solidRegistry,
            scope
          );
        }
      }

      scope.untrack(resultSolid);
      shapeRegistry.set(sw.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: sw.id,
        ...(repairedPathEdgeRefs
          ? { repairedFeature: { featureId: sw.id, pathEdgeRefs: repairedPathEdgeRefs } }
          : {}),
      };
    }

    case 'LOFT': {
      const loft = feat as LoftFeature;
      const hasAdvancedLoft =
        (loft.guideCurves?.length ?? 0) > 0 ||
        Boolean(loft.centerlineRef) ||
        Boolean(loft.startConstraint && loft.startConstraint.type !== 'NONE') ||
        Boolean(loft.endConstraint && loft.endConstraint.type !== 'NONE') ||
        (loft.isClosed && Boolean(loft.seamlessClosed));

      if (!hasAdvancedLoft) {
        if (solidRegistry && bodyId && loft.scopeMode !== undefined) {
          const loftParams = {
            loft,
            baseShape: currentSolid,
            allFeatures,
            evaluatedSketchPlanes,
            evaluatedDatumPoints,
          };
          const toolRaw = makeLoftToolShape(oc, loftParams, scope);
          const toolShape = scope.track(toolRaw);
          const toolCopy = cloneShape(oc, toolShape, scope);
          setFeatureTool(loft.id, loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);
          const spineAxis =
            loft.operation === 'SUBTRACT' ? resolveLoftSpineAxis(loftParams) : undefined;

          const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
            oc,
            featureId: loft.id,
            featureName: loft.name,
            operation: loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE',
            toolShape,
            currentSolid,
            mergeSolids: loft.mergeSolids !== false && loft.isSolid !== false,
            scopeConfig: loft,
            bodyId,
            solidRegistry,
            scope,
            ...(spineAxis
              ? {
                  cutShapeFn: (ocInst, base, tool, sc) =>
                    cutLoftWithCoplanarFallback(ocInst, base, tool, spineAxis, sc),
                }
              : {}),
          });

          shapeRegistry.set(loft.id, resultSolid);
          return {
            newSolid: resultSolid,
            lastSolidId: loft.id,
            ...(redirectedTargetKeys
              ? { repairedFeature: { featureId: loft.id, targetSolidKeys: redirectedTargetKeys } }
              : {}),
          };
        }

        const { toolShape, resultSolid } = makeLoft(
          oc,
          {
            loft,
            baseShape: currentSolid,
            allFeatures,
            evaluatedSketchPlanes,
            evaluatedDatumPoints,
          },
          scope
        );

        const toolCopy = cloneShape(oc, toolShape, scope);
        setFeatureTool(loft.id, loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);

        if (solidRegistry && bodyId) {
          if (
            !currentSolid ||
            currentSolid.IsNull() ||
            (loft.operation !== 'SUBTRACT' && (loft.mergeSolids === false || loft.isSolid === false))
          ) {
            registerStandaloneSolids(oc, bodyId, loft.id, loft.name, toolShape, solidRegistry, scope);
          } else {
            syncRegistryFromCompoundFallback(
              oc,
              bodyId,
              loft.id,
              loft.name,
              resultSolid,
              solidRegistry,
              scope
            );
          }
        }

        scope.untrack(resultSolid);
        shapeRegistry.set(loft.id, resultSolid);
        return { newSolid: resultSolid, lastSolidId: loft.id };
      }

      const advLoft = buildAdvancedLoftToolShape(ctx, loft, false);
      const toolShape = advLoft.shape;

      const toolCopy = cloneShape(oc, toolShape, scope);
      setFeatureTool(loft.id, loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE', toolCopy);

      const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
        oc,
        featureId: loft.id,
        featureName: loft.name,
        operation: loft.operation === 'SUBTRACT' ? 'CUT' : 'FUSE',
        toolShape,
        currentSolid,
        mergeSolids: loft.mergeSolids !== false && loft.isSolid !== false,
        scopeConfig: loft,
        bodyId,
        solidRegistry,
        scope,
      });

      const hasLoftRepair = Boolean(
        redirectedTargetKeys ||
          advLoft.repairedGuideCurves ||
          advLoft.repairedStartConstraint ||
          advLoft.repairedEndConstraint
      );

      shapeRegistry.set(loft.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: loft.id,
        ...(hasLoftRepair
          ? {
              repairedFeature: {
                featureId: loft.id,
                ...(redirectedTargetKeys ? { targetSolidKeys: redirectedTargetKeys } : {}),
                ...(advLoft.repairedGuideCurves ? { guideCurves: advLoft.repairedGuideCurves } : {}),
                ...(advLoft.repairedStartConstraint
                  ? { startConstraint: advLoft.repairedStartConstraint }
                  : {}),
                ...(advLoft.repairedEndConstraint
                  ? { endConstraint: advLoft.repairedEndConstraint }
                  : {}),
              },
            }
          : {}),
      };
    }
    default:
      return undefined;
  }
}
