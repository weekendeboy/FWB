/**
 * File: FreeWebCad/src/workers/cad/executors/datumAndCurveExecutor.ts
 */

import { Vector3D } from '../../../types/math';
import {
  SketchFeature,
  DatumPlaneFeature,
  DatumLineFeature,
  DatumPointFeature,
  CoordinateSystemFeature,
  HelixCurveFeature,
  SpiralCurveFeature,
  ProjectedCurveFeature,
} from '../../../types/features';
import {
  SketchPlaneDefinition,
} from '../../../utils/sketchPlaneMath';
import {
  computeMidPlane,
  computeOffsetDatumPlane,
  computeRotationFromNormalAndXDir,
} from '../../../utils/datumPlanes';
import {
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import {
  evaluateDatumLine,
  evaluateDatumPoint,
  evaluateCoordinateSystem,
  DatumEvalContext,
} from '../operations/makeDatum';
import { TopoSubShapeRef } from '../../../types/tnp';
import { makeHelix } from '../operations/makeHelix';
import { makeSpiral } from '../operations/makeSpiral';
import { makeProjectedCurve } from '../operations/makeProjectedCurve';
import {
  requireMatchingSubShape,
} from '../TNPEngine';
import {
  extractPlaneFromSolidFace,
} from '../dagReferenceResolver';
import { FeatureExecutionContext, FeatureExecutionResult, datumPlaneToSketchPlane, resolveTopoSubShape } from './executorTypes';

export function executeDatumAndCurveFeature(ctx: FeatureExecutionContext): FeatureExecutionResult | undefined {
  const {
    oc, feat, allFeatures, currentSolid, evaluatedSketchPlanes, evaluatedDatumPlanes,
    evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>(),
    evaluatedDatumPoints = new Map<string, EvaluatedDatumPointPose>(),
    evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>(),
    shapeRegistry, scope,
  } = ctx;
  const buildDatumEvalContext = (): DatumEvalContext => ({
    oc, allFeatures, currentSolid, evaluatedDatumPlanes, evaluatedDatumLines,
    evaluatedDatumPoints, evaluatedCoordSystems, evaluatedSketchPlanes,
    getShape: (id: string) => shapeRegistry.get(id), scope,
  });
  switch (feat.type) {
    case 'DATUM_PLANE': {
      const dp = feat as DatumPlaneFeature;
      const refMode = dp.referenceMode ?? 'OFFSET';

      if (refMode === 'MIDPLANE') {
        if (dp.referenceFace && dp.referenceFace2 && currentSolid && !currentSolid.IsNull()) {
          const m1 = requireMatchingSubShape(
            oc,
            currentSolid,
            dp.referenceFace,
            dp.name || dp.id,
            scope
          );
          const m2 = requireMatchingSubShape(
            oc,
            currentSolid,
            dp.referenceFace2,
            dp.name || dp.id,
            scope
          );
          const r1 = m1.resolvedIndex;
          const r2 = m2.resolvedIndex;

          const p1 = extractPlaneFromSolidFace(oc, currentSolid, r1, scope);
          const p2 = extractPlaneFromSolidFace(oc, currentSolid, r2, scope);
          if (p1 && p2) {
            const mid = computeMidPlane(
              { origin: p1.origin, normal: p1.normal, xDir: p1.xDir },
              { origin: p2.origin, normal: p2.normal, xDir: p2.xDir },
              Boolean(dp.isReversed)
            );
            dp.placement.position = mid.position;
            dp.placement.rotation = mid.rotation;
            dp.referenceFace2 = { ...dp.referenceFace2, localIndex: r2 };
            evaluatedDatumPlanes.set(dp.id, {
              id: dp.id,
              name: dp.name,
              origin: mid.position,
              normal: mid.normal,
              xDir: mid.xDir,
              yDir: mid.yDir,
            });
            return {
              repairedFeature: {
                featureId: dp.id,
                placement: dp.placement,
                referenceFace: { ...dp.referenceFace, localIndex: r1 },
              },
            };
          }
        } else if (
          dp.referencePlaneId &&
          dp.referencePlaneId2 &&
          evaluatedDatumPlanes.has(dp.referencePlaneId) &&
          evaluatedDatumPlanes.has(dp.referencePlaneId2)
        ) {
          const p1 = evaluatedDatumPlanes.get(dp.referencePlaneId)!;
          const p2 = evaluatedDatumPlanes.get(dp.referencePlaneId2)!;
          const mid = computeMidPlane(
            { origin: p1.origin, normal: p1.normal, xDir: p1.xDir },
            { origin: p2.origin, normal: p2.normal, xDir: p2.xDir },
            Boolean(dp.isReversed)
          );
          dp.placement.position = mid.position;
          dp.placement.rotation = mid.rotation;
          evaluatedDatumPlanes.set(dp.id, {
            id: dp.id,
            name: dp.name,
            origin: mid.position,
            normal: mid.normal,
            xDir: mid.xDir,
            yDir: mid.yDir,
          });
          return {
            repairedFeature: {
              featureId: dp.id,
              placement: dp.placement,
            },
          };
        } else {
          evaluatedDatumPlanes.set(dp.id, datumPlaneToSketchPlane(dp));
        }
      } else if (dp.referenceFace && currentSolid && !currentSolid.IsNull()) {
        const match = requireMatchingSubShape(
          oc,
          currentSolid,
          dp.referenceFace,
          dp.name || dp.id,
          scope
        );
        const refIdx = match.resolvedIndex;
        const extractedPln = extractPlaneFromSolidFace(
          oc,
          currentSolid,
          refIdx,
          dp.offsetDistance,
          dp.isReversed,
          scope
        );
        if (extractedPln) {
          dp.placement.position = extractedPln.origin;
          dp.placement.rotation = computeRotationFromNormalAndXDir(
            extractedPln.normal,
            extractedPln.xDir
          );
          evaluatedDatumPlanes.set(dp.id, extractedPln);
          return {
            repairedFeature: {
              featureId: dp.id,
              placement: dp.placement,
              referenceFace: { ...dp.referenceFace, localIndex: refIdx },
            },
          };
        }
      } else if (dp.referencePlaneId && evaluatedDatumPlanes.has(dp.referencePlaneId)) {
        const basePln = evaluatedDatumPlanes.get(dp.referencePlaneId)!;
        if (refMode === 'ANGLE') {
          const rotPln = datumPlaneToSketchPlane(dp);
          evaluatedDatumPlanes.set(dp.id, rotPln);
          return {};
        }
        const offPln = computeOffsetDatumPlane(
          basePln.origin,
          basePln.normal,
          dp.offsetDistance,
          Boolean(dp.isReversed),
          basePln.xDir
        );
        const effPln: SketchPlaneDefinition = {
          id: dp.id,
          name: dp.name,
          origin: offPln.position,
          normal: offPln.normal,
          xDir: offPln.xDir,
          yDir: offPln.yDir,
        };
        dp.placement.position = effPln.origin;
        dp.placement.rotation = offPln.rotation;
        evaluatedDatumPlanes.set(dp.id, effPln);
        return {
          repairedFeature: {
            featureId: dp.id,
            placement: dp.placement,
          },
        };
      } else {
        evaluatedDatumPlanes.set(dp.id, datumPlaneToSketchPlane(dp));
      }
      return {};
    }

    case 'DATUM_LINE': {
      const dl = feat as DatumLineFeature;
      const evaluated = evaluateDatumLine(dl, buildDatumEvalContext());
      dl.origin = evaluated.origin;
      dl.direction = evaluated.direction;
      evaluatedDatumLines.set(dl.id, evaluated);
      return {
        repairedFeature: {
          featureId: dl.id,
          origin: evaluated.origin,
          direction: evaluated.direction,
        },
      };
    }

    case 'DATUM_POINT': {
      const dpt = feat as DatumPointFeature;
      const evaluated = evaluateDatumPoint(dpt, buildDatumEvalContext());
      dpt.position = evaluated.position;
      evaluatedDatumPoints.set(dpt.id, evaluated);
      return {
        repairedFeature: {
          featureId: dpt.id,
          position: evaluated.position,
        },
      };
    }

    case 'COORDINATE_SYSTEM': {
      const cs = feat as CoordinateSystemFeature;
      const evaluated = evaluateCoordinateSystem(cs, buildDatumEvalContext());
      cs.placement = evaluated.placement;
      cs.xDir = evaluated.xDir;
      cs.yDir = evaluated.yDir;
      cs.zDir = evaluated.zDir;
      evaluatedCoordSystems.set(cs.id, evaluated);
      return {
        repairedFeature: {
          featureId: cs.id,
          placement: evaluated.placement,
          xDir: evaluated.xDir,
          yDir: evaluated.yDir,
          zDir: evaluated.zDir,
        },
      };
    }

    case 'HELIX': {
      const hx = feat as HelixCurveFeature;
      const helixRes = makeHelix(
        hx,
        {
          oc,
          currentSolid,
          evaluatedDatumPlanes,
          evaluatedDatumLines,
          evaluatedCoordSystems,
          resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
        },
        scope
      );
      shapeRegistry.set(hx.id, helixRes.wire);
      if (helixRes.repairedBasePlaneOrFaceRef) {
        try {
          hx.basePlaneOrFaceRef = helixRes.repairedBasePlaneOrFaceRef;
        } catch {
          // Safe against frozen object
        }
        return {
          repairedFeature: {
            featureId: hx.id,
            basePlaneOrFaceRef: helixRes.repairedBasePlaneOrFaceRef,
          },
        };
      }
      return {};
    }

    case 'SPIRAL': {
      const sp = feat as SpiralCurveFeature;
      const spiralRes = makeSpiral(
        sp,
        {
          oc,
          currentSolid,
          evaluatedDatumPlanes,
          resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
        },
        scope
      );
      shapeRegistry.set(sp.id, spiralRes.wire);
      if (spiralRes.repairedBasePlaneOrFaceRef) {
        try {
          sp.basePlaneOrFaceRef = spiralRes.repairedBasePlaneOrFaceRef;
        } catch {
          // Safe against frozen object
        }
        return {
          repairedFeature: {
            featureId: sp.id,
            basePlaneOrFaceRef: spiralRes.repairedBasePlaneOrFaceRef,
          },
        };
      }
      return {};
    }

    case 'PROJECTED_CURVE': {
      const pc = feat as ProjectedCurveFeature;
      const sketchMap = new Map<string, SketchFeature>();
      for (const f of allFeatures) {
        if (f.type === 'SKETCH') {
          const sk = f as SketchFeature;
          sketchMap.set(sk.id, {
            ...sk,
            plane: evaluatedSketchPlanes.get(sk.id) ?? sk.plane,
          });
        }
      }
      const datumPointsVec = new Map<string, Vector3D>();
      for (const [k, v] of evaluatedDatumPoints.entries()) {
        datumPointsVec.set(k, v.position);
      }

      let hasRepairedSourceEdges = false;
      const resolvedSourceEdgeRefs: TopoSubShapeRef[] | undefined = pc.sourceEdgeRefs
        ? pc.sourceEdgeRefs.map((ref) => {
            const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
            if (res?.updatedRef) {
              hasRepairedSourceEdges = true;
              return res.updatedRef;
            }
            return ref;
          })
        : undefined;

      let repairedDirectionRef: TopoSubShapeRef | undefined;
      if (pc.directionRef && typeof pc.directionRef === 'object') {
        const dRes = resolveTopoSubShape(oc, pc.directionRef, currentSolid, shapeRegistry, scope);
        if (dRes?.updatedRef) {
          repairedDirectionRef = dRes.updatedRef;
        }
      }

      const effectivePc: ProjectedCurveFeature =
        hasRepairedSourceEdges || repairedDirectionRef
          ? {
              ...pc,
              ...(hasRepairedSourceEdges && resolvedSourceEdgeRefs
                ? { sourceEdgeRefs: resolvedSourceEdgeRefs }
                : {}),
              ...(repairedDirectionRef ? { directionRef: repairedDirectionRef } : {}),
            }
          : pc;

      const prevTargetFaceIndices = pc.targetFaces?.map((f) => f.localIndex) ?? [];

      const projRes = makeProjectedCurve(
        effectivePc,
        {
          oc,
          allFeatures,
          sketchMap,
          currentSolid,
          evaluatedDatumPlanes,
          evaluatedDatumLines,
          evaluatedDatumPoints: datumPointsVec,
          resolveShapeByFeatureId: (id: string) => shapeRegistry.get(id),
        },
        scope
      );
      shapeRegistry.set(pc.id, projRes.shape);
      const mutRepairedTargetFaces =
        !projRes.repairedTargetFaces &&
        pc.targetFaces &&
        pc.targetFaces.some((f, idx) => f.localIndex !== prevTargetFaceIndices[idx])
          ? pc.targetFaces.map((f) => ({ ...f }))
          : undefined;
      const repairedTargetFaces = projRes.repairedTargetFaces ?? mutRepairedTargetFaces;

      if (repairedTargetFaces || hasRepairedSourceEdges || repairedDirectionRef) {
        if (repairedTargetFaces) {
          try {
            pc.targetFaces = repairedTargetFaces;
          } catch {
            // Safe against frozen object
          }
        }
        return {
          repairedFeature: {
            featureId: pc.id,
            ...(repairedTargetFaces ? { targetFaces: repairedTargetFaces } : {}),
            ...(hasRepairedSourceEdges && resolvedSourceEdgeRefs
              ? { sourceEdgeRefs: resolvedSourceEdgeRefs }
              : {}),
            ...(repairedDirectionRef ? { directionRef: repairedDirectionRef } : {}),
          },
        };
      }
      return {};
    }
    default:
      return undefined;
  }
}
