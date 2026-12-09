/**
 * File: FreeWebCad/src/workers/cad/executors/extrudeHoleRevolveExecutor.ts
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
} from '../../../types/occ';
import {
  PadFeature,
  PocketFeature,
  HoleFeature,
  RevolveFeature,
  GrooveFeature,
  SketchFeature,
  SurfaceExtrudeFeature,
  SurfaceRevolveFeature,
} from '../../../types/features';
import {
  SketchPlaneDefinition,
  applySketchPlaneAttachment,
} from '../../../utils/sketchPlaneMath';
import {
  DAGRepairedFeatureUpdate,
  EvaluatedDatumLinePose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import { TopoSubShapeRef } from '../../../types/tnp';
import { ShapeRegistry } from '../ShapeRegistry';
import { OCCTScope } from '../OCCTScope';
import { createBRepBuilder, createTopoDSCompound } from '../occtCompat';
import { makeWireFaces } from '../operations/makeWireFace';
import {
  makePrism,
  makePrismToSurface,
  computePocketStartClearance,
} from '../operations/makePrism';
import { makeHole, makeHoleToolShape } from '../operations/makeHole';
import { makeRevol } from '../operations/makeRevol';
import {
  buildPlaneEnvelopeFace,
} from '../operations/makeSurfaceOps';
import {
  cloneShape,
  combineShapesIntoCompound,
} from '../operations/makeTransform';
import {
  fuseShapes,
  cutShapes,
} from '../operations/booleanOps';
import {
  requireMatchingSubShape,
} from '../TNPEngine';
import {
  executeScopedBoolean,
  registerStandaloneSolids,
  syncRegistryFromCompoundFallback,
} from '../solidScopeEngine';
import {
  extractPlaneFromSolidFace,
} from '../dagReferenceResolver';
import { FeatureExecutionContext, FeatureExecutionResult, resolveFeatureProfileShape, resolveTopoSubShape } from './executorTypes';
import { applyScopedSolidBoolean, canBypassScopedBooleanForSingleSolid } from './scopedBooleanExecutor';

export function resolveExtrudeToolPrism(args: {
  oc: OpenCascadeInstance;
  feat: PadFeature | PocketFeature;
  profileShape: TopoDS_Shape;
  plane: SketchPlaneDefinition;
  baseSolid: TopoDS_Shape | undefined;
  evaluatedDatumPlanes: Map<string, SketchPlaneDefinition>;
  shapeRegistry: ShapeRegistry;
  scope: OCCTScope;
}): { toolPrism: TopoDS_Shape; repairedTargetRef?: TopoSubShapeRef } {
  const { oc, feat, profileShape, plane, baseSolid, evaluatedDatumPlanes, shapeRegistry, scope } = args;
  const endCondition =
    feat.endCondition ??
    (feat.type === 'POCKET' && feat.isThroughAll
      ? 'THROUGH_ALL'
      : feat.isSymmetric
      ? 'MID_PLANE'
      : 'BLIND');

  const startClearance =
    feat.type === 'POCKET' && !feat.isSymmetric
      ? computePocketStartClearance(oc, profileShape, plane.normal, feat.isReversed, baseSolid, scope)
      : 0;

  if (endCondition === 'UP_TO_SURFACE' || endCondition === 'OFFSET_FROM_SURFACE') {
    let terminatingSurface: TopoDS_Shape | undefined;
    let targetDatumPlane: SketchPlaneDefinition | undefined;
    let repairedTargetRef: TopoSubShapeRef | undefined;

    if (feat.targetSurfaceFeatureId) {
      const regShape = shapeRegistry.get(feat.targetSurfaceFeatureId);
      if (regShape && !regShape.IsNull()) {
        terminatingSurface = regShape;
      } else if (evaluatedDatumPlanes.has(feat.targetSurfaceFeatureId)) {
        targetDatumPlane = evaluatedDatumPlanes.get(feat.targetSurfaceFeatureId)!;
        terminatingSurface = buildPlaneEnvelopeFace(oc, targetDatumPlane, 500, scope);
      }
    } else if (feat.targetSurfaceRef) {
      const fRes = resolveTopoSubShape(oc, feat.targetSurfaceRef, baseSolid, shapeRegistry, scope);
      if (fRes) {
        terminatingSurface = fRes.shape;
        if (fRes.updatedRef) {
          repairedTargetRef = fRes.updatedRef;
        }
      }
    }

    if (!terminatingSurface || terminatingSurface.IsNull()) {
      throw new Error(`${feat.type} ${feat.id}: 找不到有效的目標曲面、實體表面或基準面`);
    }

    const toolPrism = scope.track(
      makePrismToSurface(
        oc,
        {
          profileShape,
          normal: plane.normal,
          planeOrigin: plane.origin,
          terminatingSurface,
          targetDatumPlane,
          endCondition,
          surfaceOffset: feat.surfaceOffset ?? 0,
          surfaceOffsetMode: feat.surfaceOffsetMode ?? 'NORMAL',
          reverseSurfaceOffset: Boolean(feat.reverseSurfaceOffset),
          autoExtendSurface: feat.autoExtendSurface !== false,
          isReversed: feat.isReversed,
          depth2: feat.type === 'PAD' ? feat.depth2 : undefined,
          draftAngle: feat.draftAngle,
          startClearance,
        }
      )
    );
    return { toolPrism, repairedTargetRef };
  }

  const toolPrism = scope.track(
    makePrism(
      oc,
      {
        profileShape,
        normal: plane.normal,
        depth: feat.depth,
        depth2: feat.type === 'PAD' ? feat.depth2 : undefined,
        isThroughAll: feat.type === 'POCKET' ? feat.isThroughAll : false,
        isSymmetric: feat.isSymmetric,
        isReversed: feat.isReversed,
        draftAngle: feat.draftAngle,
        planeOrigin: plane.origin,
        baseShapeForThroughAll: baseSolid,
        startClearance,
      },
      scope
    )
  );
  return { toolPrism };
}

export function executeExtrudeHoleRevolveFeature(ctx: FeatureExecutionContext): FeatureExecutionResult | undefined {
  const {
    oc, feat, allFeatures, currentSolid, evaluatedSketchPlanes, evaluatedDatumPlanes,
    evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>(),
    evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>(),
    shapeRegistry, setFeatureTool, scope, bodyId, solidRegistry,
  } = ctx;
  switch (feat.type) {
    case 'SKETCH': {
      const sk = feat as SketchFeature;
      let repairedFeature: DAGRepairedFeatureUpdate | undefined = undefined;

      // 3D 表面草圖附著重算 (TNP 嚴格保護：懸掛參照直接報錯中止，絕不誤貼鄰面)
      if (sk.supportFaceRef && currentSolid && !currentSolid.IsNull()) {
        const match = requireMatchingSubShape(
          oc,
          currentSolid,
          sk.supportFaceRef,
          sk.name || sk.id,
          scope
        );
        const targetIdx = match.resolvedIndex;
        const extractedPln = extractPlaneFromSolidFace(
          oc,
          currentSolid,
          targetIdx,
          sk.attachmentOffset,
          sk.isPlaneReversed,
          scope
        );
        if (!extractedPln) {
          throw new Error(
            `參照懸掛 (DANGLING)：草圖「${sk.name || sk.id}」附著的表面 (${sk.supportFaceRef.persistentId}) 已非有效平坦表面，請重新選取支撐面。`
          );
        }
        if (!Object.isFrozen(sk)) {
          sk.plane = extractedPln;
          sk.supportFaceRef = {
            ...match.updatedRef,
            localIndex: targetIdx,
          };
        }
        repairedFeature = {
          featureId: sk.id,
          supportFaceRef: { ...match.updatedRef, localIndex: targetIdx },
          plane: extractedPln,
        };
      } else if (sk.supportPlaneId && evaluatedDatumPlanes.has(sk.supportPlaneId)) {
        const baseDatumPlane = evaluatedDatumPlanes.get(sk.supportPlaneId)!;
        const hasAttachment =
          (typeof sk.attachmentOffset === 'number' && Math.abs(sk.attachmentOffset) > 1e-9) ||
          Boolean(sk.isPlaneReversed);
        const isStaticDefault =
          sk.supportPlaneId === 'plane-front' ||
          sk.supportPlaneId === 'plane-top' ||
          sk.supportPlaneId === 'plane-right';
        if (hasAttachment || !isStaticDefault) {
          const effPln = hasAttachment
            ? applySketchPlaneAttachment(
                baseDatumPlane,
                sk.attachmentOffset ?? 0,
                Boolean(sk.isPlaneReversed)
              )
            : baseDatumPlane;
          sk.plane = effPln;
          repairedFeature = {
            featureId: sk.id,
            plane: sk.plane,
          };
        }
      }

      evaluatedSketchPlanes.set(sk.id, sk.plane);

      const usesSharedContourSelection = allFeatures.some((downstream) => {
        if (downstream.isSuppressed) return false;
        if (
          downstream.type === 'PAD' ||
          downstream.type === 'POCKET' ||
          downstream.type === 'REVOLVE' ||
          downstream.type === 'GROOVE' ||
          downstream.type === 'SURFACE_EXTRUDE' ||
          downstream.type === 'SURFACE_REVOLVE'
        ) {
          const cf = downstream as
            | PadFeature
            | PocketFeature
            | RevolveFeature
            | GrooveFeature
            | SurfaceExtrudeFeature
            | SurfaceRevolveFeature;
          return (
            cf.sketchId === sk.id &&
            (cf.selectedContourIds !== undefined || cf.selectedContours !== undefined)
          );
        }
        return false;
      });

      const faces = makeWireFaces(
        oc,
        sk.entities,
        sk.plane,
        scope,
        usesSharedContourSelection ? { useContourResolver: true } : undefined
      );
      if (faces.length > 0) {
        let sketchShape: TopoDS_Shape;
        if (faces.length === 1) {
          sketchShape = faces[0];
          scope.untrack(sketchShape);
        } else {
          const compBuilder = scope.track(createBRepBuilder(oc));
          const comp = scope.track(createTopoDSCompound(oc));
          compBuilder.MakeCompound(comp);
          for (const f of faces) {
            compBuilder.Add(comp, f);
            scope.untrack(f);
          }
          scope.untrack(comp);
          sketchShape = comp;
        }
        shapeRegistry.set(sk.id, sketchShape);
      }
      return { repairedFeature };
    }

    case 'PAD': {
      const pad = feat as PadFeature;
      const skFeat = allFeatures.find((f) => f.id === pad.sketchId) as SketchFeature | undefined;
      const plane = evaluatedSketchPlanes.get(pad.sketchId) ?? skFeat?.plane ?? {
        id: 'fallback-plane',
        name: 'Fallback',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      const profileShape = resolveFeatureProfileShape({
        oc,
        sketchId: pad.sketchId,
        selectedContourIds: pad.selectedContourIds,
        selectedContours: pad.selectedContours,
        skFeat,
        plane,
        shapeRegistry,
        scope,
      });

      if (!profileShape || profileShape.IsNull()) {
        throw new Error(`PAD ${pad.id}: Profile shape from sketch ${pad.sketchId} is null`);
      }

      const { toolPrism, repairedTargetRef } = resolveExtrudeToolPrism({
        oc,
        feat: pad,
        profileShape,
        plane,
        baseSolid: currentSolid,
        evaluatedDatumPlanes,
        shapeRegistry,
        scope,
      });

      // 儲存獨立工具體副本 (FUSE)
      const toolCopy = cloneShape(oc, toolPrism, scope);
      setFeatureTool(pad.id, 'FUSE', toolCopy);

      let resultSolid: TopoDS_Shape;
      let redirectedTargetKeys: string[] | undefined;
      if (solidRegistry && bodyId) {
        if (!currentSolid || currentSolid.IsNull()) {
          registerStandaloneSolids(oc, bodyId, pad.id, pad.name, toolPrism, solidRegistry, scope);
          resultSolid = toolPrism;
        } else if (pad.mergeSolids === false) {
          registerStandaloneSolids(oc, bodyId, pad.id, pad.name, toolPrism, solidRegistry, scope);
          resultSolid = combineShapesIntoCompound(oc, [currentSolid, toolPrism], scope);
        } else if (canBypassScopedBooleanForSingleSolid(pad, solidRegistry, bodyId)) {
          resultSolid = fuseShapes(oc, currentSolid, toolPrism, scope);
          syncRegistryFromCompoundFallback(
            oc,
            bodyId,
            pad.id,
            pad.name,
            resultSolid,
            solidRegistry,
            scope
          );
        } else {
          const scopedRes = executeScopedBoolean({
            oc,
            bodyId,
            featureId: pad.id,
            featureName: pad.name,
            operation: 'FUSE',
            toolShape: toolPrism,
            scopeConfig: pad,
            registry: solidRegistry,
            scope,
          });
          resultSolid = scopedRes.resultShape;
          redirectedTargetKeys = scopedRes.redirectedTargetKeys;
        }
      } else if (currentSolid && !currentSolid.IsNull()) {
        if (pad.mergeSolids === false) {
          resultSolid = combineShapesIntoCompound(oc, [currentSolid, toolPrism], scope);
        } else {
          resultSolid = fuseShapes(oc, currentSolid, toolPrism, scope);
        }
      } else {
        resultSolid = toolPrism;
      }

      scope.untrack(resultSolid);
      shapeRegistry.set(pad.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: pad.id,
        ...(repairedTargetRef || redirectedTargetKeys
          ? {
              repairedFeature: {
                featureId: pad.id,
                ...(repairedTargetRef ? { targetSurfaceRef: repairedTargetRef } : {}),
                ...(redirectedTargetKeys ? { targetSolidKeys: redirectedTargetKeys } : {}),
              },
            }
          : {}),
      };
    }

    case 'POCKET': {
      const pocket = feat as PocketFeature;
      const skFeat = allFeatures.find((f) => f.id === pocket.sketchId) as SketchFeature | undefined;
      const plane = evaluatedSketchPlanes.get(pocket.sketchId) ?? skFeat?.plane ?? {
        id: 'fallback-plane',
        name: 'Fallback',
        origin: { x: 0, y: 0, z: 0 },
        normal: { x: 0, y: 0, z: 1 },
        xDir: { x: 1, y: 0, z: 0 },
        yDir: { x: 0, y: 1, z: 0 },
      };

      const profileShape = resolveFeatureProfileShape({
        oc,
        sketchId: pocket.sketchId,
        selectedContourIds: pocket.selectedContourIds,
        selectedContours: pocket.selectedContours,
        skFeat,
        plane,
        shapeRegistry,
        scope,
      });

      if (!profileShape || profileShape.IsNull()) {
        throw new Error(`POCKET ${pocket.id}: Profile shape from sketch ${pocket.sketchId} is null`);
      }

      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`POCKET ${pocket.id}: No base solid to cut from`);
      }

      const { toolPrism, repairedTargetRef } = resolveExtrudeToolPrism({
        oc,
        feat: pocket,
        profileShape,
        plane,
        baseSolid: currentSolid,
        evaluatedDatumPlanes,
        shapeRegistry,
        scope,
      });

      // 儲存獨立工具體副本 (CUT)
      const toolCopy = cloneShape(oc, toolPrism, scope);
      setFeatureTool(pocket.id, 'CUT', toolCopy);

      let resultSolid: TopoDS_Shape;
      let redirectedTargetKeys: string[] | undefined;
      if (solidRegistry && bodyId) {
        if (canBypassScopedBooleanForSingleSolid(pocket, solidRegistry, bodyId)) {
          resultSolid = cutShapes(oc, currentSolid, toolPrism, scope);
          syncRegistryFromCompoundFallback(
            oc,
            bodyId,
            pocket.id,
            pocket.name,
            resultSolid,
            solidRegistry,
            scope
          );
        } else {
          const scopedRes = executeScopedBoolean({
            oc,
            bodyId,
            featureId: pocket.id,
            featureName: pocket.name,
            operation: 'CUT',
            toolShape: toolPrism,
            scopeConfig: pocket,
            registry: solidRegistry,
            scope,
          });
          resultSolid = scopedRes.resultShape;
          redirectedTargetKeys = scopedRes.redirectedTargetKeys;
        }
      } else {
        resultSolid = cutShapes(oc, currentSolid, toolPrism, scope);
      }
      scope.untrack(resultSolid);
      shapeRegistry.set(pocket.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: pocket.id,
        ...(repairedTargetRef || redirectedTargetKeys
          ? {
              repairedFeature: {
                featureId: pocket.id,
                ...(repairedTargetRef ? { targetSurfaceRef: repairedTargetRef } : {}),
                ...(redirectedTargetKeys ? { targetSolidKeys: redirectedTargetKeys } : {}),
              },
            }
          : {}),
      };
    }

    case 'HOLE': {
      const hole = feat as HoleFeature;
      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`HOLE ${hole.id}: No base solid to cut hole from`);
      }

      if (solidRegistry && bodyId && hole.scopeMode !== undefined) {
        const toolRaw = makeHoleToolShape(
          oc,
          {
            hole,
            baseShape: currentSolid,
            allFeatures,
            evaluatedSketchPlanes,
          },
          scope
        );
        if (!toolRaw || toolRaw.IsNull()) {
          throw new Error(
            `HOLE ${hole.id}: 找不到有效的打孔定位點（請選擇含點/圓之草圖或直接點選 3D 表面座標）`
          );
        }
        const toolShape = scope.track(toolRaw);
        const toolCopy = cloneShape(oc, toolShape, scope);
        setFeatureTool(hole.id, 'CUT', toolCopy);

        const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
          oc,
          featureId: hole.id,
          featureName: hole.name,
          operation: 'CUT',
          toolShape,
          currentSolid,
          scopeConfig: hole,
          bodyId,
          solidRegistry,
          scope,
        });

        shapeRegistry.set(hole.id, resultSolid);
        return {
          newSolid: resultSolid,
          lastSolidId: hole.id,
          ...(redirectedTargetKeys
            ? { repairedFeature: { featureId: hole.id, targetSolidKeys: redirectedTargetKeys } }
            : {}),
        };
      }

      const { toolShape, resultSolid } = makeHole(
        oc,
        {
          hole,
          baseShape: currentSolid,
          allFeatures,
          evaluatedSketchPlanes,
        },
        scope
      );

      // 儲存獨立工具體副本 (CUT) 供後續線性/環狀陣列與鏡射複製孔特徵
      const toolCopy = cloneShape(oc, toolShape, scope);
      setFeatureTool(hole.id, 'CUT', toolCopy);

      if (solidRegistry && bodyId) {
        syncRegistryFromCompoundFallback(
          oc,
          bodyId,
          hole.id,
          hole.name,
          resultSolid,
          solidRegistry,
          scope
        );
      }

      scope.untrack(resultSolid);
      shapeRegistry.set(hole.id, resultSolid);
      return { newSolid: resultSolid, lastSolidId: hole.id };
    }

    case 'REVOLVE': {
      const rev = feat as RevolveFeature;
      const skFeat = allFeatures.find((f) => f.id === rev.sketchId) as SketchFeature | undefined;
      const plane = evaluatedSketchPlanes.get(rev.sketchId) ?? skFeat?.plane;

      const profileShape = resolveFeatureProfileShape({
        oc,
        sketchId: rev.sketchId,
        selectedContourIds: rev.selectedContourIds,
        selectedContours: rev.selectedContours,
        skFeat,
        plane,
        shapeRegistry,
        scope,
      });

      if (!profileShape || profileShape.IsNull()) {
        throw new Error(`REVOLVE ${rev.id}: Profile shape from sketch ${rev.sketchId} is null`);
      }

      const toolRevol = scope.track(
        makeRevol(
          oc,
          {
            profileShape,
            axisRef: rev.axisRef,
            angle: rev.angle,
            isReversed: rev.isReversed,
            sketchPlane: plane,
            sketchEntities: skFeat?.entities,
            baseShape: currentSolid,
            allFeatures,
            evaluatedSketchPlanes,
            evaluatedDatumLines,
            evaluatedCoordSystems,
          },
          scope
        )
      );

      // 儲存獨立工具體副本 (FUSE)
      const toolCopy = cloneShape(oc, toolRevol, scope);
      setFeatureTool(rev.id, 'FUSE', toolCopy);

      const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
        oc,
        featureId: rev.id,
        featureName: rev.name,
        operation: 'FUSE',
        toolShape: toolRevol,
        currentSolid,
        mergeSolids: rev.mergeSolids !== false,
        scopeConfig: rev,
        bodyId,
        solidRegistry,
        scope,
      });

      shapeRegistry.set(rev.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: rev.id,
        ...(redirectedTargetKeys
          ? { repairedFeature: { featureId: rev.id, targetSolidKeys: redirectedTargetKeys } }
          : {}),
      };
    }

    case 'GROOVE': {
      const grv = feat as GrooveFeature;
      const skFeat = allFeatures.find((f) => f.id === grv.sketchId) as SketchFeature | undefined;
      const plane = evaluatedSketchPlanes.get(grv.sketchId) ?? skFeat?.plane;

      const profileShape = resolveFeatureProfileShape({
        oc,
        sketchId: grv.sketchId,
        selectedContourIds: grv.selectedContourIds,
        selectedContours: grv.selectedContours,
        skFeat,
        plane,
        shapeRegistry,
        scope,
      });

      if (!profileShape || profileShape.IsNull()) {
        throw new Error(`GROOVE ${grv.id}: Profile shape from sketch ${grv.sketchId} is null`);
      }

      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`GROOVE ${grv.id}: No base solid to cut from`);
      }

      const toolGroove = scope.track(
        makeRevol(
          oc,
          {
            profileShape,
            axisRef: grv.axisRef,
            angle: grv.angle,
            isReversed: grv.isReversed,
            sketchPlane: plane,
            sketchEntities: skFeat?.entities,
            baseShape: currentSolid,
            allFeatures,
            evaluatedSketchPlanes,
            evaluatedDatumLines,
            evaluatedCoordSystems,
          },
          scope
        )
      );

      // 儲存獨立工具體副本 (CUT)
      const toolCopy = cloneShape(oc, toolGroove, scope);
      setFeatureTool(grv.id, 'CUT', toolCopy);

      const { resultSolid, redirectedTargetKeys } = applyScopedSolidBoolean({
        oc,
        featureId: grv.id,
        featureName: grv.name,
        operation: 'CUT',
        toolShape: toolGroove,
        currentSolid,
        scopeConfig: grv,
        bodyId,
        solidRegistry,
        scope,
      });

      shapeRegistry.set(grv.id, resultSolid);
      return {
        newSolid: resultSolid,
        lastSolidId: grv.id,
        ...(redirectedTargetKeys
          ? { repairedFeature: { featureId: grv.id, targetSolidKeys: redirectedTargetKeys } }
          : {}),
      };
    }
    default:
      return undefined;
  }
}
