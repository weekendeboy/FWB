/**
 * File: FreeWebCad/src/workers/cad/executors/surfaceCreateExecutor.ts
 */

import { isSameOcctEnum } from '../occtCompat';

import {
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
  TopoDS_Wire,
} from '../../../types/occ';
import {
  LoftGuideCurveRef,
  SurfaceLoftFeature,
  SurfaceBoundaryFeature,
  SketchFeature,
  DatumPointFeature,
  SurfaceExtrudeFeature,
  SurfaceRevolveFeature,
  SurfaceSweepFeature,
  SurfaceSweepGuideRef,
  SurfaceSweepProfileRef,
  SurfaceBodyFeature,
} from '../../../types/features';
import {
  DAGRepairedFeatureUpdate,
  EvaluatedDatumLinePose,
  EvaluatedDatumPointPose,
  EvaluatedCoordSystemPose,
} from '../../../types/worker-rpc';
import { TopoSubShapeRef } from '../../../types/tnp';
import { buildSketchPathWire } from '../operations/wireEdgeBuilder';
import {
  makeSurfaceExtrude,
  makeSurfaceRevolve,
} from '../operations/makeSurface';
import {
  makeSurfaceSweep,
  orderEdgesIntoSingleSpine,
  SurfaceSweepProfileInput,
} from '../operations/makeSurfaceSweep';
import {
  makeGuidedTangentLoft,
} from '../operations/makeBoundaryAndGuidedLoft';
import {
  type SweepGeometryValidationReport,
  SweepGeometryValidationError,
} from '../operations/sweepGeometryValidation';
import { FeatureExecutionContext, resolveTopoSubShape } from './executorTypes';
import { resolveAdvancedLoftSections, resolveLoftGuideCurveWire, resolveLoftEndConstraintInput, resolveAndBuildBoundarySurface } from './advancedLoftBoundaryAdapter';

export function executeSurfaceCreateShape(
  ctx: FeatureExecutionContext,
  feat: SurfaceBodyFeature,
  previewMode = false
):
  | {
      shape: TopoDS_Shape;
      repairedFeature?: DAGRepairedFeatureUpdate;
      validation?: SweepGeometryValidationReport;
    }
  | undefined {
  const {
    oc, allFeatures, currentSolid, evaluatedSketchPlanes,
    evaluatedDatumLines = new Map<string, EvaluatedDatumLinePose>(),
    evaluatedDatumPoints = new Map<string, EvaluatedDatumPointPose>(),
    evaluatedCoordSystems = new Map<string, EvaluatedCoordSystemPose>(),
    shapeRegistry, scope,
  } = ctx;
  if (feat.type === 'SURFACE_EXTRUDE') {
    const se = feat as SurfaceExtrudeFeature;
    const skFeat = allFeatures.find(
      (f): f is SketchFeature => f.type === 'SKETCH' && f.id === se.sketchId
    );
    if (!skFeat) {
      throw new Error(`SURFACE_EXTRUDE ${se.id}: 找不到草圖 (${se.sketchId})`);
    }
    const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
    const shape = makeSurfaceExtrude(
      oc,
      {
        entities: skFeat.entities,
        plane,
        depth: se.depth,
        depth2: se.depth2,
        isSymmetric: se.isSymmetric,
        isReversed: se.isReversed,
        selectedContourIds: se.selectedContourIds,
        selectedContours: se.selectedContours,
      },
      scope
    );
    return { shape };
  }

  if (feat.type === 'SURFACE_REVOLVE') {
    const sr = feat as SurfaceRevolveFeature;
    const skFeat = allFeatures.find(
      (f): f is SketchFeature => f.type === 'SKETCH' && f.id === sr.sketchId
    );
    if (!skFeat) {
      throw new Error(`SURFACE_REVOLVE ${sr.id}: 找不到草圖 (${sr.sketchId})`);
    }
    const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
    const shape = makeSurfaceRevolve(
      oc,
      {
        entities: skFeat.entities,
        plane,
        axisRef: sr.axisRef,
        angle: sr.angle,
        isReversed: sr.isReversed,
        selectedContourIds: sr.selectedContourIds,
        selectedContours: sr.selectedContours,
        baseShape: currentSolid,
        allFeatures,
        evaluatedSketchPlanes,
        evaluatedDatumLines,
        evaluatedCoordSystems,
      },
      scope
    );
    return { shape };
  }

  if (feat.type === 'SURFACE_SWEEP') {
    const sw = feat as SurfaceSweepFeature;

    const extractSingleWireFromShape = (shape: TopoDS_Shape, label: string): TopoDS_Wire => {
      if (isSameOcctEnum(shape.ShapeType(), oc.TopAbs_ShapeEnum.TopAbs_WIRE)) {
        return scope.track(oc.TopoDS.Wire_1(shape));
      }
      const wExp = scope.track(
        new oc.TopExp_Explorer_2(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_WIRE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      if (wExp.More()) {
        return scope.track(oc.TopoDS.Wire_1(scope.track(wExp.Current())));
      }
      const edges: TopoDS_Edge[] = [];
      const eExp = scope.track(
        new oc.TopExp_Explorer_2(
          shape,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        )
      );
      while (eExp.More()) {
        edges.push(scope.track(oc.TopoDS.Edge_1(scope.track(eExp.Current()))));
        eExp.Next();
      }
      if (edges.length === 0) {
        throw new Error(`SURFACE_SWEEP ${sw.id}: ${label} 未包含可用的線框或邊線`);
      }
      return orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope).wire;
    };

    const resolveSketchWire = (sketchId: string, label: string) => {
      const skFeat = allFeatures.find(
        (f): f is SketchFeature => f.type === 'SKETCH' && f.id === sketchId
      );
      if (!skFeat) {
        throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到${label}草圖 (${sketchId})`);
      }
      const plane = evaluatedSketchPlanes.get(skFeat.id) ?? skFeat.plane;
      return {
        wireRes: buildSketchPathWire(oc, skFeat.entities, plane, scope),
        plane,
      };
    };

    const profileSpecs: SurfaceSweepProfileRef[] =
      sw.profiles && sw.profiles.length > 0
        ? sw.profiles
        : sw.profileSketchId
          ? [{ refType: 'SKETCH', sketchId: sw.profileSketchId }]
          : sw.profileEdgeRefs && sw.profileEdgeRefs.length > 0
            ? [{ refType: 'EDGE_CHAIN', edgeRefs: sw.profileEdgeRefs }]
            : [];

    if (profileSpecs.length === 0) {
      throw new Error(`SURFACE_SWEEP ${sw.id}: 至少需指定一個掃出輪廓截面`);
    }

    const profileInputs: SurfaceSweepProfileInput[] = [];
    let hasRepairedProfileEdges = false;
    const resolvedProfileEdgeRefs: TopoSubShapeRef[] | undefined = sw.profileEdgeRefs
      ? sw.profileEdgeRefs.map((ref) => ({ ...ref }))
      : undefined;

    for (let pIdx = 0; pIdx < profileSpecs.length; pIdx++) {
      const p = profileSpecs[pIdx];
      if (p.refType === 'DATUM_POINT') {
        const dpId = p.datumPointId ?? '';
        const pose = evaluatedDatumPoints?.get(dpId);
        const dpFeat = allFeatures.find(
          (f): f is DatumPointFeature => f.type === 'DATUM_POINT' && f.id === dpId
        );
        const pos = pose?.position ?? dpFeat?.position ?? dpFeat?.coordinates;
        if (!pos) {
          throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到基準點 (${dpId})`);
        }
        const gpPnt = scope.track(new oc.gp_Pnt_3(pos.x, pos.y, pos.z));
        const mkV = scope.track(new oc.BRepBuilderAPI_MakeVertex(gpPnt));
        const vertex = scope.track(mkV.Vertex());
        profileInputs.push({
          vertex,
          isClosed: true,
          stationRatio: p.stationRatio,
        });
      } else if (p.refType === 'EDGE_CHAIN') {
        const edges: TopoDS_Edge[] = [];
        const srcEdgeRefs = p.edgeRefs ?? [];
        for (let rIdx = 0; rIdx < srcEdgeRefs.length; rIdx++) {
          const ref = srcEdgeRefs[rIdx];
          const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
          if (!res) {
            throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到截面邊線參照 (${ref.persistentId})`);
          }
          if (res.updatedRef && resolvedProfileEdgeRefs && pIdx === 0 && !sw.profiles && rIdx < resolvedProfileEdgeRefs.length) {
            resolvedProfileEdgeRefs[rIdx] = res.updatedRef;
            hasRepairedProfileEdges = true;
          }
          edges.push(scope.track(oc.TopoDS.Edge_1(res.shape)));
        }
        if (edges.length === 0) {
          throw new Error(`SURFACE_SWEEP ${sw.id}: EDGE_CHAIN 截面未包含任何邊線`);
        }
        const ordered = orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope);
        profileInputs.push({
          wire: ordered.wire,
          isClosed: ordered.isClosed,
          stationRatio: p.stationRatio,
        });
      } else {
        const skId = p.sketchId ?? '';
        const { wireRes, plane } = resolveSketchWire(skId, '截面');
        profileInputs.push({
          wire: wireRes.wire,
          isClosed: wireRes.isClosed,
          stationRatio: p.stationRatio,
          planeOrigin: plane.origin,
          planeXDir: plane.xDir,
          planeYDir: plane.yDir,
          planeNormal: plane.normal,
        });
      }
    }

    let spineWire: TopoDS_Wire;
    let hasRepairedPathEdges = false;
    const resolvedPathEdgeRefs: TopoSubShapeRef[] | undefined = sw.pathEdgeRefs
      ? sw.pathEdgeRefs.map((ref) => ({ ...ref }))
      : undefined;

    if (sw.pathCurveFeatureId) {
      const curveShape = shapeRegistry.get(sw.pathCurveFeatureId);
      if (!curveShape || curveShape.IsNull()) {
        throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到脊線曲線特徵 (${sw.pathCurveFeatureId})`);
      }
      spineWire = extractSingleWireFromShape(curveShape, `脊線曲線 (${sw.pathCurveFeatureId})`);
    } else if (sw.pathHelixId) {
      const helixShape = shapeRegistry.get(sw.pathHelixId);
      if (!helixShape || helixShape.IsNull()) {
        throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到脊線螺旋曲線 (${sw.pathHelixId})`);
      }
      spineWire = extractSingleWireFromShape(helixShape, `脊線螺旋 (${sw.pathHelixId})`);
    } else if (sw.pathEdgeRefs && sw.pathEdgeRefs.length > 0) {
      const spineEdges: TopoDS_Edge[] = [];
      for (let i = 0; i < sw.pathEdgeRefs.length; i++) {
        const ref = sw.pathEdgeRefs[i];
        const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
        if (!res) {
          throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到脊線邊線參照 (${ref.persistentId})`);
        }
        if (res.updatedRef && resolvedPathEdgeRefs) {
          resolvedPathEdgeRefs[i] = res.updatedRef;
          hasRepairedPathEdges = true;
        }
        spineEdges.push(scope.track(oc.TopoDS.Edge_1(res.shape)));
      }
      spineWire = orderEdgesIntoSingleSpine(oc, spineEdges, 1e-4, scope).wire;
    } else if (sw.pathSketchId) {
      spineWire = resolveSketchWire(sw.pathSketchId, '脊線').wireRes.wire;
    } else {
      throw new Error(`SURFACE_SWEEP ${sw.id}: 必須指定掃出脊線路徑`);
    }

    let supportFace: TopoDS_Face | undefined;
    let repairedSupportFaceRef: TopoSubShapeRef | undefined;
    if (sw.supportFaceRef) {
      const fRes = resolveTopoSubShape(oc, sw.supportFaceRef, currentSolid, shapeRegistry, scope);
      if (!fRes) {
        throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到支撐曲面 (${sw.supportFaceRef.persistentId})`);
      }
      supportFace = scope.track(oc.TopoDS.Face_1(fRes.shape));
      if (fRes.updatedRef) {
        repairedSupportFaceRef = fRes.updatedRef;
        try {
          sw.supportFaceRef = fRes.updatedRef;
        } catch {
          // Safe against frozen object
        }
      }
    }

    let auxiliarySpineWire: TopoDS_Wire | undefined;
    if (sw.auxiliarySpineFeatureId) {
      const auxShape = shapeRegistry.get(sw.auxiliarySpineFeatureId);
      if (auxShape && !auxShape.IsNull()) {
        auxiliarySpineWire = extractSingleWireFromShape(
          auxShape,
          `輔助脊線 (${sw.auxiliarySpineFeatureId})`
        );
      } else {
        auxiliarySpineWire = resolveSketchWire(sw.auxiliarySpineFeatureId, '輔助脊線').wireRes.wire;
      }
    }

    const guideWires: TopoDS_Wire[] = [];
    let hasRepairedGuideCurveRefs = false;
    const resolvedGuideCurveRefs: SurfaceSweepGuideRef[] | undefined = sw.guideCurveRefs
      ? sw.guideCurveRefs.map((g) => ({
          ...g,
          edgeRefs: g.edgeRefs ? g.edgeRefs.map((r) => ({ ...r })) : undefined,
        }))
      : undefined;

    const rawGuideRefs = sw.guideCurveRefs ?? [];
    for (let gIdx = 0; gIdx < rawGuideRefs.length; gIdx++) {
      const g = rawGuideRefs[gIdx];
      if (g.refType === 'CURVE_FEATURE') {
        const cId = g.curveFeatureId ?? '';
        const gShape = shapeRegistry.get(cId);
        if (!gShape || gShape.IsNull()) {
          throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到導引曲線特徵 (${cId})`);
        }
        guideWires.push(extractSingleWireFromShape(gShape, `導引曲線 (${cId})`));
      } else if (g.refType === 'EDGE_CHAIN') {
        const edges: TopoDS_Edge[] = [];
        const srcRefs = g.edgeRefs ?? [];
        for (let rIdx = 0; rIdx < srcRefs.length; rIdx++) {
          const ref = srcRefs[rIdx];
          const res = resolveTopoSubShape(oc, ref, currentSolid, shapeRegistry, scope);
          if (!res) {
            throw new Error(`SURFACE_SWEEP ${sw.id}: 找不到導引邊線參照 (${ref.persistentId})`);
          }
          if (res.updatedRef && resolvedGuideCurveRefs?.[gIdx]?.edgeRefs) {
            resolvedGuideCurveRefs[gIdx].edgeRefs![rIdx] = res.updatedRef;
            hasRepairedGuideCurveRefs = true;
          }
          edges.push(scope.track(oc.TopoDS.Edge_1(res.shape)));
        }
        if (edges.length === 0) {
          throw new Error(`SURFACE_SWEEP ${sw.id}: EDGE_CHAIN 導引曲線未包含任何邊線`);
        }
        guideWires.push(orderEdgesIntoSingleSpine(oc, edges, 1e-4, scope).wire);
      } else {
        const skId = g.sketchId ?? '';
        guideWires.push(resolveSketchWire(skId, '導引').wireRes.wire);
      }
    }

    const previewStationCount =
      sw.stationCount !== undefined ? Math.min(Math.max(sw.stationCount, 12), 16) : 14;

    const sweepRes = makeSurfaceSweep(oc, {
      profiles: profileInputs,
      spineWire,
      orientationMode: sw.orientationMode,
      binormalVector: sw.binormalVector,
      supportFace,
      auxiliarySpineWire,
      guideWires: guideWires.length > 0 ? guideWires : undefined,
      guideContactMode: sw.guideContactMode,
      guideCurvilinearEquivalence: sw.guideCurvilinearEquivalence,
      twistAngleDeg: sw.twistAngleDeg,
      scalingMode: sw.scalingMode,
      endScaleFactor: sw.endScaleFactor,
      autoAlignProfile: sw.autoAlignProfile,
      transitionMode: sw.transitionMode,
      cornerFilletRadius: sw.cornerFilletRadius,
      forceApproxC1: sw.forceApproxC1,
      preserveTangency: sw.preserveTangency,
      flipNormal: sw.flipNormal,
      tolerance: sw.tolerance,
      stationCount: previewMode ? previewStationCount : sw.stationCount,
      previewMode,
      enableCurvatureCheck: sw.enableCurvatureCheck,
      enableSelfIntersectionCheck: previewMode ? false : true,
    });
    const shape = scope.track(sweepRes.shape);
    const validation = sweepRes.validation;
    if (sweepRes.quality.checkStatus === 'FAILED') {
      throw new Error(
        `SURFACE_SWEEP ${sw.id}: 品質檢查失敗 [FAILED]：${sweepRes.quality.failureReason ?? '曲面拓撲無效或存在自相交。'}`
      );
    }
    if (validation.status === 'FAILED') {
      throw new SweepGeometryValidationError(validation, `SURFACE_SWEEP ${sw.id}`);
    }
    if (!previewMode && sweepRes.quality.checkStatus !== 'PASSED') {
      throw new Error(
        `SURFACE_SWEEP ${sw.id}: 品質檢查未完成 [${sweepRes.quality.checkStatus}]：${sweepRes.quality.failureReason ?? sweepRes.quality.checkError ?? '無法確認曲面安全性，已拒絕提交。'}`
      );
    }
    if (!previewMode && validation.status !== 'PASSED') {
      throw new SweepGeometryValidationError(validation, `SURFACE_SWEEP ${sw.id}`);
    }
    if (
      repairedSupportFaceRef ||
      hasRepairedProfileEdges ||
      hasRepairedPathEdges ||
      hasRepairedGuideCurveRefs
    ) {
      return {
        shape,
        validation,
        repairedFeature: {
          featureId: sw.id,
          ...(hasRepairedProfileEdges && resolvedProfileEdgeRefs
            ? { profileEdgeRefs: resolvedProfileEdgeRefs }
            : {}),
          ...(hasRepairedPathEdges && resolvedPathEdgeRefs
            ? { pathEdgeRefs: resolvedPathEdgeRefs }
            : {}),
          ...(repairedSupportFaceRef ? { supportFaceRef: repairedSupportFaceRef } : {}),
          ...(hasRepairedGuideCurveRefs && resolvedGuideCurveRefs
            ? { guideCurveRefs: resolvedGuideCurveRefs }
            : {}),
        },
      };
    }
    return { shape, validation };
  }

  if (feat.type === 'SURFACE_LOFT') {
    const sl = feat as SurfaceLoftFeature;
    const sectionInputs = resolveAdvancedLoftSections(
      ctx,
      sl.sections,
      false,
      `SURFACE_LOFT ${sl.id}`
    );
    const guideWires: TopoDS_Wire[] = [];
    let hasRepairedGuides = false;
    const repairedGuideCurves: LoftGuideCurveRef[] | undefined = sl.guideCurves
      ? sl.guideCurves.map((g) => {
          const res = resolveLoftGuideCurveWire(ctx, g, `SURFACE_LOFT ${sl.id}`);
          guideWires.push(res.wire);
          if (res.repairedGuide) {
            hasRepairedGuides = true;
            return res.repairedGuide;
          }
          return g;
        })
      : undefined;

    const centerlineWire = sl.centerlineRef
      ? resolveLoftGuideCurveWire(ctx, sl.centerlineRef, `SURFACE_LOFT ${sl.id}`).wire
      : undefined;
    const startRes = resolveLoftEndConstraintInput(ctx, sl.startConstraint);
    const endRes = resolveLoftEndConstraintInput(ctx, sl.endConstraint);

    const loftRes = makeGuidedTangentLoft(oc, {
      sections: sectionInputs,
      guideWires: guideWires.length > 0 ? guideWires : undefined,
      centerlineWire,
      startConstraint: startRes.constraint,
      endConstraint: endRes.constraint,
      isSolid: false,
      isRuled: sl.isRuled,
      isClosed: sl.isClosed,
      seamlessClosed: sl.seamlessClosed,
      useSmoothing: sl.useSmoothing,
      stationDensity: previewMode ? 5 : sl.stationDensity,
      tolerance: sl.tolerance,
      previewMode,
    });
    const hasRepairs = Boolean(
      hasRepairedGuides || startRes.repairedConstraint || endRes.repairedConstraint
    );
    return {
      shape: scope.track(loftRes.shape),
      ...(hasRepairs
        ? {
            repairedFeature: {
              featureId: sl.id,
              ...(hasRepairedGuides && repairedGuideCurves ? { guideCurves: repairedGuideCurves } : {}),
              ...(startRes.repairedConstraint ? { startConstraint: startRes.repairedConstraint } : {}),
              ...(endRes.repairedConstraint ? { endConstraint: endRes.repairedConstraint } : {}),
            },
          }
        : {}),
    };
  }

  if (feat.type === 'SURFACE_BOUNDARY') {
    const sb = feat as SurfaceBoundaryFeature;
    return resolveAndBuildBoundarySurface(ctx, sb, false, previewMode);
  }
  return undefined;
}
