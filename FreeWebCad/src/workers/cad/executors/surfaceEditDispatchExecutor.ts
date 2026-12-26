/**
 * File: FreeWebCad/src/workers/cad/executors/surfaceEditDispatchExecutor.ts
 */

import { Vector3D } from '../../../types/math';
import {
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
} from '../../../types/occ';
import {
  SurfaceBoundaryFeature,
  SketchFeature,
  SurfaceFillFeature,
  SurfaceGeomFillFeature,
  SurfaceOffsetFeature,
  SurfaceExtendFeature,
  SurfaceTrimFeature,
  SurfaceSewFeature,
  SurfaceThickenFeature,
  CutWithSurfaceFeature,
  ReplaceFaceFeature,
  SurfaceBodyFeature,
} from '../../../types/features';
import {
  DAGRepairedFeatureUpdate,
} from '../../../types/worker-rpc';
import {
  makeSurfaceExtrude,
  makeSurfaceFill,
  makeSurfaceGeomFill,
  makeSurfaceOffset,
  SurfaceFillBoundaryInput,
} from '../operations/makeSurface';
import {
  buildPlaneEnvelopeFace,
  extendSurface,
  trimSurface,
  sewSurfaces,
  thickenSurface,
  cutSolidWithSurface,
  replaceFaceOnSolid,
} from '../operations/makeSurfaceOps';
import {
  cloneShape,
  combineShapesIntoCompound,
} from '../operations/makeTransform';
import {
  fuseShapes,
  extractSolidsFromShape,
} from '../operations/booleanOps';
import { FeatureExecutionContext, FeatureExecutionResult, resolveTopoSubShape, resolveEdgeRefOrSketchEntity } from './executorTypes';
import { areSolidsMatching, resolveFeatureStandaloneSolids } from './scopedBooleanExecutor';
import { resolveAndBuildBoundarySurface } from './advancedLoftBoundaryAdapter';
import { executeSurfaceCreateShape } from './surfaceCreateExecutor';
import { prepareWorkingShapeWithSubShapes } from '../operations/featureInputGuard';
import {
  type SweepGeometryValidationReport,
  SweepGeometryValidationError,
} from '../operations/sweepGeometryValidation';

export function executeSurfaceFeatureShape(
  ctx: FeatureExecutionContext,
  feat: SurfaceBodyFeature,
  previewMode = false
): {
  shape: TopoDS_Shape;
  repairedFeature?: DAGRepairedFeatureUpdate;
  validation?: SweepGeometryValidationReport;
} {
  const created = executeSurfaceCreateShape(ctx, feat, previewMode);
  if (created) return created;
  const {
    oc, allFeatures, currentSolid, evaluatedSketchPlanes,
    evaluatedDatumPlanes, shapeRegistry, scope,
  } = ctx;
  if (feat.type === 'SURFACE_FILL') {
    const sf = feat as SurfaceFillFeature;
    const boundaries: SurfaceFillBoundaryInput[] = [];
    let hasRepaired = false;
    const repairedBoundaries = sf.boundaries.map((b) => ({ ...b }));

    for (let i = 0; i < sf.boundaries.length; i++) {
      const b = sf.boundaries[i];
      const { edge, updatedRef } = resolveEdgeRefOrSketchEntity(ctx, b.edgeRef);
      if (updatedRef) {
        repairedBoundaries[i] = { ...repairedBoundaries[i], edgeRef: updatedRef };
        hasRepaired = true;
      }
      let supportFace: TopoDS_Face | undefined;
      if (b.supportFaceRef) {
        const faceRes = resolveTopoSubShape(oc, b.supportFaceRef, currentSolid, shapeRegistry, scope);
        if (faceRes) {
          supportFace = scope.track(oc.TopoDS.Face_1(faceRes.shape));
          if (faceRes.updatedRef) {
            repairedBoundaries[i] = {
              ...repairedBoundaries[i],
              supportFaceRef: faceRes.updatedRef,
            };
            hasRepaired = true;
          }
        }
      }
      boundaries.push({ edge, continuity: b.continuity, supportFace });
    }

    const passingPoints: Vector3D[] = [];
    for (const pt of sf.passingPoints ?? []) {
      if (pt.pointRef) {
        const pRes = resolveTopoSubShape(oc, pt.pointRef, currentSolid, shapeRegistry, scope);
        if (pRes) {
          const vert = scope.track(oc.TopoDS.Vertex_1(pRes.shape));
          const gpPt = scope.track(oc.BRep_Tool.Pnt(vert));
          passingPoints.push({ x: gpPt.X(), y: gpPt.Y(), z: gpPt.Z() });
          continue;
        }
      }
      if (pt.coords) {
        passingPoints.push(pt.coords);
      }
    }

    const guideEdges: TopoDS_Edge[] = [];
    for (const ge of sf.guideEdges ?? []) {
      const gRes = resolveTopoSubShape(oc, ge, currentSolid, shapeRegistry, scope);
      if (gRes) {
        guideEdges.push(scope.track(oc.TopoDS.Edge_1(gRes.shape)));
      }
    }

    const shape = makeSurfaceFill(
      oc,
      {
        boundaries,
        passingPoints,
        guideEdges,
        degree: sf.degree,
        nbPtsOnCur: sf.nbPtsOnCur,
        nbIter: sf.nbIter,
      },
      scope
    );

    if (hasRepaired) {
      sf.boundaries = repairedBoundaries;
      return {
        shape,
        repairedFeature: { featureId: sf.id, boundaries: repairedBoundaries },
      };
    }
    return { shape };
  }

  if (feat.type === 'SURFACE_GEOMFILL') {
    const sg = feat as SurfaceGeomFillFeature;
    const edges: TopoDS_Edge[] = [];
    let hasRepaired = false;
    const repairedRefs = [...sg.boundaryRefs];

    for (let i = 0; i < sg.boundaryRefs.length; i++) {
      const { edge, updatedRef } = resolveEdgeRefOrSketchEntity(ctx, sg.boundaryRefs[i]);
      edges.push(edge);
      if (updatedRef) {
        repairedRefs[i] = updatedRef;
        hasRepaired = true;
      }
    }

    const shape = makeSurfaceGeomFill(
      oc,
      {
        edges,
        fillingStyle: sg.fillingStyle,
      },
      scope
    );

    if (hasRepaired) {
      sg.boundaryRefs = repairedRefs;
      return {
        shape,
        repairedFeature: { featureId: sg.id, boundaryRefs: repairedRefs },
      };
    }
    return { shape };
  }

  if (feat.type === 'SURFACE_EXTEND') {
    const se = feat as SurfaceExtendFeature;
    const targetSurface = shapeRegistry.get(se.targetSurfaceFeatureId);
    if (!targetSurface || targetSurface.IsNull()) {
      throw new Error(`SURFACE_EXTEND ${se.id}: 找不到目標曲面 (${se.targetSurfaceFeatureId})`);
    }
    const targetEdges: TopoDS_Edge[] = [];
    for (const edgeRef of se.targetEdges ?? []) {
      const eRes = resolveTopoSubShape(oc, edgeRef, targetSurface, shapeRegistry, scope);
      if (eRes) {
        targetEdges.push(scope.track(oc.TopoDS.Edge_1(eRes.shape)));
      }
    }
    const shape = extendSurface(
      oc,
      {
        targetSurface,
        distance: se.distance,
        targetEdges,
        uMin: se.uMin,
        uMax: se.uMax,
        vMin: se.vMin,
        vMax: se.vMax,
      },
      scope
    );
    return { shape };
  }

  if (feat.type === 'SURFACE_TRIM') {
    const st = feat as SurfaceTrimFeature;
    const targetSurface = shapeRegistry.get(st.targetSurfaceFeatureId);
    if (!targetSurface || targetSurface.IsNull()) {
      throw new Error(`SURFACE_TRIM ${st.id}: 找不到目標曲面 (${st.targetSurfaceFeatureId})`);
    }
    let toolShape: TopoDS_Shape | undefined;
    if (st.trimToolType === 'SURFACE') {
      if (typeof st.trimToolRef === 'string') {
        toolShape = shapeRegistry.get(st.trimToolRef);
      } else if (st.trimToolRef) {
        const res = resolveTopoSubShape(oc, st.trimToolRef, currentSolid, shapeRegistry, scope);
        toolShape = res?.shape;
      }
    } else if (st.trimToolType === 'DATUM_PLANE') {
      const planeId = typeof st.trimToolRef === 'string' ? st.trimToolRef : '';
      const plane = evaluatedDatumPlanes.get(planeId);
      if (plane) {
        toolShape = buildPlaneEnvelopeFace(oc, plane, 500, scope);
      }
    } else if (st.trimToolType === 'SKETCH') {
      const skId = typeof st.trimToolRef === 'string' ? st.trimToolRef : '';
      const skFeat = allFeatures.find(
        (f): f is SketchFeature => f.type === 'SKETCH' && f.id === skId
      );
      if (skFeat) {
        const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
        toolShape = makeSurfaceExtrude(
          oc,
          {
            entities: skFeat.entities,
            plane,
            depth: 1000,
            isSymmetric: true,
          },
          scope
        );
      }
    }
    if (!toolShape || toolShape.IsNull()) {
      throw new Error(`SURFACE_TRIM ${st.id}: 找不到有效的修剪工具`);
    }
    const shape = trimSurface(
      oc,
      {
        targetSurface,
        toolShape,
        keepSeedPoint: st.keepSeedPoint,
        keepRegionIndex: st.keepRegionIndex,
        isReversed: st.isReversed,
      },
      scope
    );
    return { shape };
  }

  if (feat.type === 'SURFACE_SEW') {
    const ss = feat as SurfaceSewFeature;
    const surfaces: TopoDS_Shape[] = [];
    for (const sid of ss.surfaceFeatureIds ?? []) {
      const s = shapeRegistry.get(sid);
      if (!s || s.IsNull()) {
        throw new Error(`SURFACE_SEW ${ss.id}: 找不到曲面本體 (${sid})`);
      }
      surfaces.push(s);
    }
    const shape = sewSurfaces(
      oc,
      {
        surfaces,
        tolerance: ss.tolerance,
        tryFormSolid: false,
      },
      scope
    );
    return { shape };
  }

  const so = feat as SurfaceOffsetFeature;
  const targetFaces: TopoDS_Face[] = [];
  let hasRepaired = false;
  const repairedFaces = [...so.targetFaces];

  for (let i = 0; i < so.targetFaces.length; i++) {
    const fRes = resolveTopoSubShape(oc, so.targetFaces[i], currentSolid, shapeRegistry, scope);
    if (!fRes) {
      throw new Error(`SURFACE_OFFSET ${so.id}: 找不到目標表面 (${so.targetFaces[i].persistentId})`);
    }
    targetFaces.push(scope.track(oc.TopoDS.Face_1(fRes.shape)));
    if (fRes.updatedRef) {
      repairedFaces[i] = fRes.updatedRef;
      hasRepaired = true;
    }
  }

  const shape = makeSurfaceOffset(
    oc,
    {
      targetFaces,
      offsetDistance: so.offsetDistance,
      isReversed: so.isReversed,
    },
    scope
  );

  if (hasRepaired) {
    so.targetFaces = repairedFaces;
    return {
      shape,
      repairedFeature: { featureId: so.id, targetFaces: repairedFaces },
    };
  }
  return { shape };
}

export function executeSurfaceDispatchFeature(ctx: FeatureExecutionContext): FeatureExecutionResult | undefined {
  const {
    oc, feat, allFeatures, currentSolid,
    evaluatedDatumPlanes, shapeRegistry, getFeatureTool, setFeatureTool, scope,
  } = ctx;
  switch (feat.type) {
    case 'SURFACE_EXTRUDE':
    case 'SURFACE_REVOLVE':
    case 'SURFACE_SWEEP':
    case 'SURFACE_LOFT':
    case 'SURFACE_FILL':
    case 'SURFACE_GEOMFILL':
    case 'SURFACE_OFFSET':
    case 'SURFACE_EXTEND':
    case 'SURFACE_TRIM': {
      const { shape, repairedFeature, validation } = executeSurfaceFeatureShape(
        ctx,
        feat as SurfaceBodyFeature
      );
      if (feat.type === 'SURFACE_SWEEP') {
        if (!validation) {
          throw new Error(
            `SURFACE_SWEEP ${feat.id}: 缺少幾何驗證報告 [INCOMPLETE]，已拒絕寫入 shapeRegistry。`
          );
        }
        if (validation.status !== 'PASSED') {
          throw new SweepGeometryValidationError(validation, `SURFACE_SWEEP ${feat.id}`);
        }
      } else if (validation && validation.status !== 'PASSED') {
        throw new SweepGeometryValidationError(validation, `${feat.type} ${feat.id}`);
      }
      scope.untrack(shape);
      shapeRegistry.set(feat.id, shape);
      return repairedFeature ? { repairedFeature } : {};
    }

    case 'SURFACE_BOUNDARY': {
      const sb = feat as SurfaceBoundaryFeature;
      if (sb.tryFormSolid === true) {
        const bndRes = resolveAndBuildBoundarySurface(ctx, sb, true, false);
        const solidCore = bndRes.shape;
        let resultSolid = solidCore;
        if (sb.mergeSolids !== false && currentSolid && !currentSolid.IsNull()) {
          resultSolid = fuseShapes(oc, currentSolid, solidCore, scope);
        } else if (sb.mergeSolids === false && currentSolid && !currentSolid.IsNull()) {
          resultSolid = combineShapesIntoCompound(oc, [currentSolid, solidCore], scope);
        }
        scope.untrack(resultSolid);
        shapeRegistry.set(sb.id, resultSolid);
        return {
          newSolid: resultSolid,
          lastSolidId: sb.id,
          ...(bndRes.repairedFeature ? { repairedFeature: bndRes.repairedFeature } : {}),
        };
      }
      const { shape, repairedFeature } = executeSurfaceFeatureShape(ctx, sb);
      scope.untrack(shape);
      shapeRegistry.set(sb.id, shape);
      return repairedFeature ? { repairedFeature } : {};
    }

    case 'SURFACE_SEW': {
      const ss = feat as SurfaceSewFeature;
      if (ss.tryFormSolid === true) {
        const surfaces: TopoDS_Shape[] = [];
        for (const sid of ss.surfaceFeatureIds ?? []) {
          const s = shapeRegistry.get(sid);
          if (!s || s.IsNull()) {
            throw new Error(`SURFACE_SEW ${ss.id}: 找不到曲面本體 (${sid})`);
          }
          surfaces.push(s);
        }
        const solidShape = sewSurfaces(
          oc,
          {
            surfaces,
            tolerance: ss.tolerance,
            tryFormSolid: true,
            currentSolid,
            mergeSolids: ss.mergeSolids,
          },
          scope
        );
        scope.untrack(solidShape);
        shapeRegistry.set(ss.id, solidShape);
        return { newSolid: solidShape, lastSolidId: ss.id };
      }
      const { shape, repairedFeature } = executeSurfaceFeatureShape(ctx, ss);
      scope.untrack(shape);
      shapeRegistry.set(ss.id, shape);
      return repairedFeature ? { repairedFeature } : {};
    }

    case 'SURFACE_THICKEN': {
      const st = feat as SurfaceThickenFeature;
      const surfShape = shapeRegistry.get(st.targetSurfaceFeatureId);
      if (!surfShape || surfShape.IsNull()) {
        throw new Error(`SURFACE_THICKEN ${st.id}: 找不到目標曲面 (${st.targetSurfaceFeatureId})`);
      }
      const solidShape = thickenSurface(
        oc,
        {
          surface: surfShape,
          thickness: st.thickness,
          thicknessSide: st.thicknessSide,
          currentSolid,
          mergeSolids: st.mergeSolids,
        },
        scope
      );
      scope.untrack(solidShape);
      shapeRegistry.set(st.id, solidShape);
      return { newSolid: solidShape, lastSolidId: st.id };
    }

    case 'CUT_WITH_SURFACE': {
      const cws = feat as CutWithSurfaceFeature;
      let targetSolid: TopoDS_Shape | undefined;
      let targetStandaloneSolids: TopoDS_Shape[] = [];
      if (cws.targetSolidFeatureId) {
        targetStandaloneSolids = resolveFeatureStandaloneSolids(
          oc,
          cws.targetSolidFeatureId,
          allFeatures,
          (id) => shapeRegistry.get(id),
          getFeatureTool,
          scope
        );
        if (targetStandaloneSolids.length === 1) {
          targetSolid = targetStandaloneSolids[0];
        } else if (targetStandaloneSolids.length > 1) {
          targetSolid = scope.track(combineShapesIntoCompound(oc, targetStandaloneSolids, scope));
        } else {
          targetSolid = shapeRegistry.get(cws.targetSolidFeatureId);
        }
      }
      if (!targetSolid || targetSolid.IsNull()) {
        targetSolid = currentSolid;
      }
      if (!targetSolid || targetSolid.IsNull()) {
        throw new Error(`CUT_WITH_SURFACE ${cws.id}: 找不到待切除之目標實體`);
      }

      let toolSurface: TopoDS_Shape | undefined;

      if (cws.surfaceFeatureId) {
        toolSurface = shapeRegistry.get(cws.surfaceFeatureId);
        if (!toolSurface && evaluatedDatumPlanes.has(cws.surfaceFeatureId)) {
          toolSurface = buildPlaneEnvelopeFace(oc, evaluatedDatumPlanes.get(cws.surfaceFeatureId)!, 500, scope);
        }
      } else if (cws.surfaceFaceRef) {
        const fRes = resolveTopoSubShape(oc, cws.surfaceFaceRef, targetSolid, shapeRegistry, scope);
        if (fRes) {
          toolSurface = fRes.shape;
          if (fRes.updatedRef) {
            cws.surfaceFaceRef = fRes.updatedRef;
          }
        }
      }

      if (!toolSurface || toolSurface.IsNull()) {
        throw new Error(`CUT_WITH_SURFACE ${cws.id}: 找不到有效的切割曲面或基準面`);
      }

      const cutResult = cutSolidWithSurface(
        oc,
        {
          baseSolid: targetSolid,
          toolSurface,
          isReversed: cws.isReversed,
          autoExtendSurface: cws.autoExtendSurface,
        },
        scope
      );

      // 保存切除後的獨立實體副本，供後續鏡射/布林組合使用
      const cutToolCopy = cloneShape(oc, cutResult, scope);
      setFeatureTool(cws.id, 'FUSE', cutToolCopy);

      let finalShape: TopoDS_Shape = cutResult;
      if (cws.targetSolidFeatureId && currentSolid && !currentSolid.IsNull()) {
        const currentSolids = extractSolidsFromShape(oc, currentSolid, scope);
        const remainingSolids = currentSolids.filter(
          (cs) => !targetStandaloneSolids.some((ts) => areSolidsMatching(oc, cs, ts, scope))
        );
        if (remainingSolids.length > 0) {
          const trackedCut = scope.track(cutResult);
          finalShape = combineShapesIntoCompound(oc, [...remainingSolids, trackedCut], scope);
        }
      }

      scope.untrack(finalShape);
      shapeRegistry.set(cws.id, finalShape);
      return { newSolid: finalShape, lastSolidId: cws.id };
    }

    case 'REPLACE_FACE': {
      const rf = feat as ReplaceFaceFeature;
      if (!currentSolid || currentSolid.IsNull()) {
        throw new Error(`REPLACE_FACE ${rf.id}: 找不到目標實體`);
      }
      const targetFaces: TopoDS_Face[] = [];
      let hasRepaired = false;
      const repairedFaces = [...(rf.targetFaces ?? [])];

      for (let i = 0; i < repairedFaces.length; i++) {
        const fRes = resolveTopoSubShape(oc, repairedFaces[i], currentSolid, shapeRegistry, scope);
        if (!fRes) {
          throw new Error(`REPLACE_FACE ${rf.id}: 找不到目標實體面 (${repairedFaces[i].persistentId})`);
        }
        targetFaces.push(scope.track(oc.TopoDS.Face_1(fRes.shape)));
        if (fRes.updatedRef) {
          repairedFaces[i] = fRes.updatedRef;
          hasRepaired = true;
        }
      }

      let replacingSurface: TopoDS_Shape | undefined;
      if (rf.replacingSurfaceFeatureId) {
        replacingSurface = shapeRegistry.get(rf.replacingSurfaceFeatureId);
      } else if (rf.replacingFaceRef) {
        const rRes = resolveTopoSubShape(oc, rf.replacingFaceRef, currentSolid, shapeRegistry, scope);
        if (rRes) {
          replacingSurface = rRes.shape;
        }
      }

      if (!replacingSurface || replacingSurface.IsNull()) {
        throw new Error(`REPLACE_FACE ${rf.id}: 找不到替換用自由曲面`);
      }

      const {
        workingSolid: replaceBaseSolid,
        remappedSubShapes: remappedTargetFaces,
      } = prepareWorkingShapeWithSubShapes(
        oc,
        scope,
        currentSolid,
        targetFaces,
        false,
        (s) => oc.TopoDS.Face_1(s)
      );

      const replacedSolid = replaceFaceOnSolid(
        oc,
        {
          baseSolid: replaceBaseSolid,
          targetFaces: remappedTargetFaces,
          replacingSurface,
          isReversed: rf.isReversed,
        },
        scope
      );
      scope.untrack(replacedSolid);
      shapeRegistry.set(rf.id, replacedSolid);

      if (hasRepaired) {
        rf.targetFaces = repairedFaces;
        return {
          newSolid: replacedSolid,
          lastSolidId: rf.id,
          repairedFeature: { featureId: rf.id, targetFaces: repairedFaces },
        };
      }
      return { newSolid: replacedSolid, lastSolidId: rf.id };
    }
    default:
      return undefined;
  }
}
