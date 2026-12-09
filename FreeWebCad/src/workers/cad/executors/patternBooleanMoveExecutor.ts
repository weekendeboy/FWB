/**
 * File: FreeWebCad/src/workers/cad/executors/patternBooleanMoveExecutor.ts
 */

import { Vector3D } from '../../../types/math';
import {
  TopoDS_Shape,
} from '../../../types/occ';
import {
  BooleanFeature,
  LinearPatternFeature,
  CircularPatternFeature,
  MirroredFeature,
  MoveCopyBodyFeature,
} from '../../../types/features';
import {
  getDefaultDatumPlanes,
} from '../../../utils/datumPlanes';
import {
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import {
  makeLinearPattern,
  makeCircularPattern,
  makeMirrored,
  makeMoveCopyBody,
  FeatureToolItem,
} from '../operations/makeTransform';
import {
  resolveSubShapeRef,
} from '../TNPEngine';
import {
  extractPlaneFromSolidFace,
  resolveDirectionFromRef,
  resolveCircularPatternAxis,
} from '../dagReferenceResolver';
import { FeatureExecutionContext, FeatureExecutionResult, datumPlaneToSketchPlane } from './executorTypes';
import { executeMultiBodyBooleanFeature } from './scopedBooleanExecutor';
import { applyScopedTransformPattern, resolveMoveCopyTargets } from './scopedPatternAndSplitExecutor';

export function executePatternBooleanMoveFeature(ctx: FeatureExecutionContext): FeatureExecutionResult | undefined {
  const {
    oc, feat, allFeatures, currentSolid, evaluatedSketchPlanes, evaluatedDatumPlanes,
    evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>(),
    evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>(),
    shapeRegistry, getFeatureTool, setFeatureTool, scope, bodyId, solidRegistry,
  } = ctx;
  switch (feat.type) {
    case 'BOOLEAN': {
      const bf = feat as BooleanFeature;
      const resultSolid = executeMultiBodyBooleanFeature(
        oc,
        bf,
        currentSolid,
        allFeatures,
        (id: string) => shapeRegistry.get(id),
        getFeatureTool,
        scope
      );

      scope.untrack(resultSolid);
      shapeRegistry.set(bf.id, resultSolid);
      return { newSolid: resultSolid, lastSolidId: bf.id };
    }

    case 'LINEAR_PATTERN': {
      const lp = feat as LinearPatternFeature;
      const toolBodies: FeatureToolItem[] = [];
      for (const srcId of lp.sourceFeatureIds) {
        const tool = getFeatureTool(srcId);
        if (tool && tool.shape && !tool.shape.IsNull()) {
          toolBodies.push(tool);
        } else {
          const s = shapeRegistry.get(srcId);
          if (s && !s.IsNull()) toolBodies.push({ op: 'FUSE', shape: s });
        }
      }

      const baseShape = currentSolid ?? toolBodies[0]?.shape;
      if (!baseShape || baseShape.IsNull()) {
        throw new Error(`LINEAR_PATTERN ${lp.id}: No base shape or tool bodies`);
      }

      const resolveSolidForRef = (sourceFeatureId: string | undefined): TopoDS_Shape | null => {
        if (sourceFeatureId) {
          const s = shapeRegistry.get(sourceFeatureId);
          if (s && !s.IsNull()) return s;
        }
        return baseShape && !baseShape.IsNull() ? baseShape : null;
      };

      const dir1 = resolveDirectionFromRef(
        oc,
        lp.directionRef,
        lp.direction ?? { x: 1, y: 0, z: 0 },
        allFeatures,
        evaluatedSketchPlanes,
        resolveSolidForRef,
        scope,
        evaluatedDatumLines,
        evaluatedCoordSystems
      );
      const dir2 =
        lp.count2 && lp.count2 > 1
          ? resolveDirectionFromRef(
              oc,
              lp.direction2Ref,
              lp.direction2 ?? { x: 0, y: 1, z: 0 },
              allFeatures,
              evaluatedSketchPlanes,
              resolveSolidForRef,
              scope,
              evaluatedDatumLines,
              evaluatedCoordSystems
            )
          : lp.direction2;

      const { resultSolid, redirectedTargetKeys } = applyScopedTransformPattern({
        oc,
        featureId: lp.id,
        featureName: lp.name,
        mergeSolids: lp.mergeSolids !== false,
        scopeConfig: lp,
        currentSolid,
        fallbackBaseShape: baseShape,
        bodyId,
        solidRegistry,
        scope,
        runTransform: (targetBase) =>
          makeLinearPattern(
            oc,
            {
              type: 'LINEAR_PATTERN',
              baseShape: targetBase,
              toolBodies: toolBodies.length > 0 ? toolBodies : undefined,
              direction: dir1,
              isReversed: lp.isReversed,
              count: lp.count,
              spacing: lp.spacing,
              direction2: dir2,
              count2: lp.count2,
              spacing2: lp.spacing2,
              isReversed2: lp.isReversed2,
              skippedInstances: lp.skippedInstances,
              mergeSolids: lp.mergeSolids,
            },
            scope
          ),
      });

      shapeRegistry.set(lp.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: lp.id,
        ...(redirectedTargetKeys
          ? { repairedFeature: { featureId: lp.id, targetSolidKeys: redirectedTargetKeys } }
          : {}),
      };
    }

    case 'CIRCULAR_PATTERN': {
      const cp = feat as CircularPatternFeature;
      const toolBodies: FeatureToolItem[] = [];
      for (const srcId of cp.sourceFeatureIds) {
        const tool = getFeatureTool(srcId);
        if (tool && tool.shape && !tool.shape.IsNull()) {
          toolBodies.push(tool);
        } else {
          const s = shapeRegistry.get(srcId);
          if (s && !s.IsNull()) toolBodies.push({ op: 'FUSE', shape: s });
        }
      }

      const baseShape = currentSolid ?? toolBodies[0]?.shape;
      if (!baseShape || baseShape.IsNull()) {
        throw new Error(`CIRCULAR_PATTERN ${cp.id}: No base shape or tool bodies`);
      }

      const resolveSolidForRef = (sourceFeatureId: string | undefined): TopoDS_Shape | null => {
        if (sourceFeatureId) {
          const s = shapeRegistry.get(sourceFeatureId);
          if (s && !s.IsNull()) return s;
        }
        return baseShape && !baseShape.IsNull() ? baseShape : null;
      };

      const revAxis = resolveCircularPatternAxis(
        oc,
        cp,
        allFeatures,
        evaluatedSketchPlanes,
        resolveSolidForRef,
        baseShape,
        scope,
        evaluatedDatumLines,
        evaluatedCoordSystems
      );

      const { resultSolid, redirectedTargetKeys } = applyScopedTransformPattern({
        oc,
        featureId: cp.id,
        featureName: cp.name,
        mergeSolids: cp.mergeSolids !== false,
        scopeConfig: cp,
        currentSolid,
        fallbackBaseShape: baseShape,
        bodyId,
        solidRegistry,
        scope,
        runTransform: (targetBase) =>
          makeCircularPattern(
            oc,
            {
              type: 'CIRCULAR_PATTERN',
              baseShape: targetBase,
              toolBodies: toolBodies.length > 0 ? toolBodies : undefined,
              axisOrigin: revAxis.origin,
              axisDirection: revAxis.direction,
              isReversed: cp.isReversed,
              count: cp.count,
              totalAngle: cp.totalAngle,
              isEqualSpacing: cp.isEqualSpacing,
              skippedInstances: cp.skippedInstances,
              mergeSolids: cp.mergeSolids,
            },
            scope
          ),
      });

      shapeRegistry.set(cp.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: cp.id,
        ...(redirectedTargetKeys
          ? { repairedFeature: { featureId: cp.id, targetSolidKeys: redirectedTargetKeys } }
          : {}),
      };
    }

    case 'MIRRORED': {
      const mf = feat as MirroredFeature;
      const toolBodies: FeatureToolItem[] = [];
      for (const srcId of mf.sourceFeatureIds) {
        const tool = getFeatureTool(srcId);
        if (tool && tool.shape && !tool.shape.IsNull()) {
          toolBodies.push(tool);
        } else {
          const s = shapeRegistry.get(srcId);
          if (s && !s.IsNull()) toolBodies.push({ op: 'FUSE', shape: s });
        }
      }

      const baseShape = currentSolid ?? toolBodies[0]?.shape;
      if (!baseShape || baseShape.IsNull()) {
        throw new Error(`MIRRORED ${mf.id}: No base shape or tool bodies`);
      }

      let origin: Vector3D = { x: 0, y: 0, z: 0 };
      let normal: Vector3D = { x: 1, y: 0, z: 0 };

      if (typeof mf.mirrorPlaneRef === 'string') {
        if (evaluatedDatumPlanes.has(mf.mirrorPlaneRef)) {
          const p = evaluatedDatumPlanes.get(mf.mirrorPlaneRef)!;
          origin = p.origin;
          normal = p.normal;
        } else {
          const p = evaluatedSketchPlanes.get(mf.mirrorPlaneRef);
          if (p) {
            origin = p.origin;
            normal = p.normal;
          } else {
            const defPlane = getDefaultDatumPlanes().find((dp) => dp.id === mf.mirrorPlaneRef);
            if (defPlane) {
              const converted = datumPlaneToSketchPlane(defPlane);
              origin = converted.origin;
              normal = converted.normal;
            }
          }
        }
      } else if (typeof mf.mirrorPlaneRef === 'object' && mf.mirrorPlaneRef) {
        const targetSolid =
          (mf.mirrorPlaneRef.sourceFeatureId &&
            shapeRegistry.get(mf.mirrorPlaneRef.sourceFeatureId)) ||
          baseShape;
        const resolved = resolveSubShapeRef(oc, targetSolid, mf.mirrorPlaneRef, scope);
        const resolvedIdx = resolved ? resolved.resolvedIndex : mf.mirrorPlaneRef.localIndex;
        if (resolved && resolvedIdx !== mf.mirrorPlaneRef.localIndex) {
          mf.mirrorPlaneRef = {
            ...mf.mirrorPlaneRef,
            localIndex: resolvedIdx,
          };
        }
        const extracted = extractPlaneFromSolidFace(
          oc,
          targetSolid,
          resolvedIdx,
          scope
        );
        if (extracted) {
          origin = extracted.origin;
          normal = extracted.normal;
        }
      }

      const { resultSolid, redirectedTargetKeys } = applyScopedTransformPattern({
        oc,
        featureId: mf.id,
        featureName: mf.name,
        mergeSolids: mf.mergeSolids !== false,
        scopeConfig: mf,
        currentSolid,
        fallbackBaseShape: baseShape,
        bodyId,
        solidRegistry,
        scope,
        runTransform: (targetBase) =>
          makeMirrored(
            oc,
            {
              type: 'MIRRORED',
              baseShape: targetBase,
              toolBodies: toolBodies.length > 0 ? toolBodies : undefined,
              mirrorPlaneOrigin: origin,
              mirrorPlaneNormal: normal,
              mergeSolids: mf.mergeSolids,
            },
            scope
          ),
      });

      shapeRegistry.set(mf.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: mf.id,
        ...(redirectedTargetKeys
          ? { repairedFeature: { featureId: mf.id, targetSolidKeys: redirectedTargetKeys } }
          : {}),
      };
    }

    case 'MOVE_BODY': {
      const mb = feat as MoveCopyBodyFeature;
      const { baseShape, targetShape, uninvolvedShapes } = resolveMoveCopyTargets(
        oc,
        mb,
        currentSolid,
        allFeatures,
        (id: string) => shapeRegistry.get(id),
        getFeatureTool,
        scope
      );

      const { resultShape, transformedTarget } = makeMoveCopyBody(
        oc,
        {
          type: 'MOVE_BODY',
          baseShape,
          targetShape,
          uninvolvedShapes,
          translation: mb.translation ?? { x: 0, y: 0, z: 0 },
          rotationEulerDeg: mb.rotationEulerDeg,
          pivot: mb.pivot,
          copyBody: mb.copyBody,
        },
        scope
      );

      setFeatureTool(mb.id, 'FUSE', transformedTarget);
      shapeRegistry.set(mb.id, resultShape);
      return { newSolid: resultShape, lastSolidId: mb.id };
    }

    case 'IMPORTED_SOLID': {
      const s = shapeRegistry.get(feat.id);
      if (s && !s.IsNull()) {
        return { newSolid: s, lastSolidId: feat.id };
      }
      return {};
    }
    default:
      return undefined;
  }
}
