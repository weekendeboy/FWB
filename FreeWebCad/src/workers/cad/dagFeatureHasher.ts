/**
 * CAD 特徵參數雜湊指紋計算器
 * File: FreeWebCad/src/workers/cad/dagFeatureHasher.ts
 */

import {
  FeatureNode,
  PadFeature,
  PocketFeature,
  HoleFeature,
  RevolveFeature,
  GrooveFeature,
  SweepFeature,
  LoftFeature,
  FilletFeature,
  ChamferFeature,
  ThickSolidFeature,
  DraftFeature,
  RibFeature,
  BooleanFeature,
  SplitBodyFeature,
  EmbossWrapFeature,
  LinearPatternFeature,
  CircularPatternFeature,
  MirroredFeature,
  MoveCopyBodyFeature,
  SketchFeature,
  DatumPlaneFeature,
  DatumLineFeature,
  DatumPointFeature,
  CoordinateSystemFeature,
  HelixCurveFeature,
  SpiralCurveFeature,
  ProjectedCurveFeature,
  SurfaceExtrudeFeature,
  SurfaceRevolveFeature,
  SurfaceSweepFeature,
  SurfaceLoftFeature,
  SurfaceBoundaryFeature,
  SurfaceFillFeature,
  SurfaceGeomFillFeature,
  SurfaceOffsetFeature,
  SurfaceExtendFeature,
  SurfaceTrimFeature,
  SurfaceSewFeature,
  SurfaceThickenFeature,
  CutWithSurfaceFeature,
  ReplaceFaceFeature,
} from '../../types/features';
import type { TopoFingerprint, TopoSubShapeRef } from '../../types/tnp';
import type { SketchPlaneDefinition } from '../../types/sketch';
import type { DAGRepairedFeatureUpdate } from '../../types/worker-rpc';
import type { Vector3D } from '../../types/math';

function hashUpstreamFingerprint(input: string): string {
  // Dual 32-bit FNV-1a digest keeps nested upstream fingerprints constant-size,
  // avoiding exponential JSON.stringify escaping growth across deep feature trees.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (c + i) & 0xffff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `h:${h1.toString(16)}:${h2.toString(16)}:${input.length}`;
}

function appendContourSelectionFingerprint(
  parts: unknown[],
  feat: {
    selectedContourIds?: string[];
    selectedContours?: { sketchId: string; regions: Array<{ id: string }> };
  }
): void {
  if (feat.selectedContourIds !== undefined) {
    parts.push('selectedContourIds', feat.selectedContourIds);
  }
  if (feat.selectedContours !== undefined) {
    parts.push(
      'selectedContours',
      feat.selectedContours.sketchId,
      feat.selectedContours.regions.map((r) => r.id)
    );
  }
}

function roundHashNum(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const rounded = Math.round(n * 1e6) / 1e6;
  return Object.is(rounded, -0) || Math.abs(rounded) < 1e-9 ? 0 : rounded;
}

function normalizeHashVec(v: Vector3D | undefined): Vector3D | undefined {
  if (!v) return undefined;
  return { x: roundHashNum(v.x), y: roundHashNum(v.y), z: roundHashNum(v.z) };
}

function normalizeHashFingerprint(fp: TopoFingerprint | undefined): TopoFingerprint | undefined {
  if (!fp) return undefined;
  return {
    ...(fp.surfaceType !== undefined ? { surfaceType: fp.surfaceType } : {}),
    ...(fp.curveType !== undefined ? { curveType: fp.curveType } : {}),
    areaOrLength: roundHashNum(fp.areaOrLength),
    centroid: {
      x: roundHashNum(fp.centroid.x),
      y: roundHashNum(fp.centroid.y),
      z: roundHashNum(fp.centroid.z),
    },
    ...(fp.normalOrDirection !== undefined
      ? { normalOrDirection: normalizeHashVec(fp.normalOrDirection) }
      : {}),
    adjacentSubShapeHashes: fp.adjacentSubShapeHashes,
    ...(fp.curvatureExtrema !== undefined
      ? { curvatureExtrema: normalizeHashVec(fp.curvatureExtrema) }
      : {}),
    ...(fp.adjacentSupportFaces !== undefined
      ? { adjacentSupportFaces: fp.adjacentSupportFaces }
      : {}),
    ...(fp.incidentEdgeHints !== undefined
      ? { incidentEdgeHints: fp.incidentEdgeHints }
      : {}),
  };
}

function stableTopoSubRef(r: TopoSubShapeRef | undefined): Record<string, unknown> | undefined {
  if (!r) return undefined;
  const out: Record<string, unknown> = {
    persistentId: r.persistentId,
    sourceFeatureId: r.sourceFeatureId,
    subType: r.subType,
    localIndex: r.localIndex,
    fingerprint: normalizeHashFingerprint(r.fingerprint),
  };
  if (r.sourceSolidKey !== undefined) out.sourceSolidKey = r.sourceSolidKey;
  if (r.sketchEntityId !== undefined) out.sketchEntityId = r.sketchEntityId;
  if (r.selectionIntent !== undefined) out.selectionIntent = r.selectionIntent;
  if (r.adjacentSupportFaces !== undefined) out.adjacentSupportFaces = r.adjacentSupportFaces;
  if (r.incidentEdgeHints !== undefined) out.incidentEdgeHints = r.incidentEdgeHints;
  return out;
}

function stableRefOrString(
  r: string | TopoSubShapeRef | undefined
): string | Record<string, unknown> | undefined {
  if (r === undefined) return undefined;
  return typeof r === 'string' ? r : stableTopoSubRef(r);
}

function roundPlanePoseForHash(pln: SketchPlaneDefinition | undefined): number[] | undefined {
  if (!pln) return undefined;
  return [
    roundHashNum(pln.origin.x),
    roundHashNum(pln.origin.y),
    roundHashNum(pln.origin.z),
    roundHashNum(pln.normal.x),
    roundHashNum(pln.normal.y),
    roundHashNum(pln.normal.z),
    roundHashNum(pln.xDir.x),
    roundHashNum(pln.xDir.y),
    roundHashNum(pln.xDir.z),
    roundHashNum(pln.yDir.x),
    roundHashNum(pln.yDir.y),
    roundHashNum(pln.yDir.z),
  ];
}

/**
 * 計算特徵幾何雜湊指紋
 */
export function computeFingerprint(feat: FeatureNode, upstreamFingerprint?: string): string {
  const normalizedUpstream =
    upstreamFingerprint && upstreamFingerprint.length > 64
      ? hashUpstreamFingerprint(upstreamFingerprint)
      : (upstreamFingerprint ?? '');
  const parts: unknown[] = [feat.id, feat.type, feat.isSuppressed, normalizedUpstream];
  switch (feat.type) {
    case 'HELIX': {
      const hx = feat as HelixCurveFeature;
      parts.push(
        hx.definitionMode,
        hx.basePlaneOrFaceRef,
        hx.axisRef,
        hx.centerOffset,
        hx.radius,
        hx.pitch,
        hx.height,
        hx.revolutions,
        hx.startAngleDeg,
        hx.handedness,
        hx.taperAngleDeg,
        hx.taperOutward,
        hx.isVariablePitch,
        hx.variablePitchRegions,
        hx.isReversed
      );
      break;
    }
    case 'SPIRAL': {
      const sp = feat as SpiralCurveFeature;
      parts.push(
        sp.lawType,
        sp.basePlaneOrFaceRef,
        sp.centerOffset,
        sp.startRadius,
        sp.pitch,
        sp.growthRate,
        sp.revolutions,
        sp.startAngleDeg,
        sp.direction,
        sp.handedness,
        sp.isReversed
      );
      break;
    }
    case 'PROJECTED_CURVE': {
      const pc = feat as ProjectedCurveFeature;
      parts.push(
        pc.mode,
        pc.sourceSketchId,
        pc.sourceCurveFeatureId,
        pc.sourceEdgeRefs,
        pc.secondarySketchId,
        pc.primaryExtrudeDirectionRef,
        pc.secondaryExtrudeDirectionRef,
        pc.targetFaces,
        pc.targetPlaneId,
        pc.directionRef,
        pc.customDirection,
        pc.reverseDirection,
        pc.bidirectional,
        pc.resultFilter,
        pc.apexPointRef,
        pc.apexPoint,
        pc.approximationTolerance,
        pc.sampleDensity,
        pc.splitAtDiscontinuity
      );
      break;
    }
    case 'SKETCH': {
      const sk = feat as SketchFeature;
      parts.push(sk.supportPlaneId);
      parts.push(sk.attachmentOffset ?? 0);
      parts.push(sk.isPlaneReversed ?? false);
      if (sk.supportFaceRef) {
        parts.push(stableTopoSubRef(sk.supportFaceRef));
        parts.push(roundPlanePoseForHash(sk.plane));
      }
      parts.push(sk.entities);
      parts.push(sk.constraints);
      break;
    }
    case 'PAD': {
      const pad = feat as PadFeature;
      parts.push(
        pad.sketchId,
        pad.depth,
        pad.depth2,
        pad.isSymmetric,
        pad.isReversed,
        pad.draftAngle,
        pad.mergeSolids,
        pad.scopeMode,
        pad.targetSolidKeys,
        pad.endCondition ?? (pad.isSymmetric ? 'MID_PLANE' : 'BLIND'),
        pad.targetSurfaceFeatureId,
        pad.targetSurfaceRef?.persistentId,
        pad.targetSurfaceRef?.localIndex,
        pad.targetSurfaceRef?.fingerprint,
        pad.surfaceOffset,
        pad.surfaceOffsetMode,
        pad.reverseSurfaceOffset,
        pad.autoExtendSurface
      );
      appendContourSelectionFingerprint(parts, pad);
      break;
    }
    case 'POCKET': {
      const pocket = feat as PocketFeature;
      parts.push(
        pocket.sketchId,
        pocket.depth,
        pocket.isThroughAll,
        pocket.isSymmetric,
        pocket.isReversed,
        pocket.draftAngle ?? 0,
        pocket.scopeMode,
        pocket.targetSolidKeys,
        pocket.endCondition ??
          (pocket.isThroughAll ? 'THROUGH_ALL' : pocket.isSymmetric ? 'MID_PLANE' : 'BLIND'),
        pocket.targetSurfaceFeatureId,
        pocket.targetSurfaceRef?.persistentId,
        pocket.targetSurfaceRef?.localIndex,
        pocket.targetSurfaceRef?.fingerprint,
        pocket.surfaceOffset,
        pocket.surfaceOffsetMode,
        pocket.reverseSurfaceOffset,
        pocket.autoExtendSurface
      );
      appendContourSelectionFingerprint(parts, pocket);
      break;
    }
    case 'HOLE': {
      const hole = feat as HoleFeature;
      parts.push(
        hole.sketchId,
        hole.placementPoints,
        hole.holeCutType,
        hole.threadStandard,
        hole.threadSize,
        hole.fitType,
        hole.diameter,
        hole.depthType,
        hole.depth,
        hole.holeCutDiameter,
        hole.holeCutDepth,
        hole.holeCutAngle,
        hole.drillPoint,
        hole.drillPointAngle,
        hole.threaded,
        hole.modelThreadRelief,
        hole.threadPitch,
        hole.threadDepth,
        hole.isReversed,
        hole.scopeMode,
        hole.targetSolidKeys
      );
      break;
    }
    case 'REVOLVE': {
      const rev = feat as RevolveFeature;
      parts.push(
        rev.sketchId,
        rev.axisRef,
        rev.angle,
        rev.isReversed,
        rev.mergeSolids,
        rev.scopeMode,
        rev.targetSolidKeys
      );
      appendContourSelectionFingerprint(parts, rev);
      break;
    }
    case 'GROOVE': {
      const grv = feat as GrooveFeature;
      parts.push(grv.sketchId, grv.axisRef, grv.angle, grv.isReversed, grv.scopeMode, grv.targetSolidKeys);
      appendContourSelectionFingerprint(parts, grv);
      break;
    }
    case 'SWEEP': {
      const sw = feat as SweepFeature;
      parts.push(
        sw.operation,
        sw.profileSketchId,
        sw.pathSketchId,
        sw.pathHelixId,
        sw.pathSpiralId,
        sw.pathCurveFeatureId,
        sw.auxiliarySpineFeatureId,
        sw.pathEdgeRefs,
        sw.orientationMode,
        sw.binormalVector,
        sw.transitionMode,
        sw.mergeSolids,
        sw.scopeMode,
        sw.targetSolidKeys
      );
      break;
    }
    case 'LOFT': {
      const loft = feat as LoftFeature;
      parts.push(
        loft.operation,
        loft.sections,
        loft.isSolid,
        loft.isRuled,
        loft.isClosed,
        loft.useSmoothing,
        loft.mergeSolids,
        loft.guideCurves,
        loft.centerlineRef,
        loft.startConstraint,
        loft.endConstraint,
        loft.stationDensity,
        loft.seamlessClosed,
        loft.scopeMode,
        loft.targetSolidKeys
      );
      break;
    }
    case 'FILLET': {
      const fil = feat as FilletFeature;
      parts.push(
        fil.mode ?? 'CONSTANT',
        fil.radius,
        fil.targetEdges.map((e) => stableTopoSubRef(e)),
        fil.variableSpecs?.map((sp) => ({
          ...sp,
          edgeRef: stableTopoSubRef(sp.edgeRef),
        })),
        fil.tangentPropagation,
        fil.setbackVertices?.map((sv) => ({
          ...sv,
          vertexRef: stableTopoSubRef(sv.vertexRef),
          edgeDistances: sv.edgeDistances.map((ed) => ({
            ...ed,
            edgeRef: stableTopoSubRef(ed.edgeRef),
          })),
        }))
      );
      break;
    }
    case 'CHAMFER': {
      const ch = feat as ChamferFeature;
      parts.push(
        ch.distance,
        ch.distance2,
        ch.targetEdges.map((e) => stableTopoSubRef(e)),
        stableTopoSubRef(ch.refFaceSubShapeRef)
      );
      break;
    }
    case 'THICK_SOLID': {
      const ts = feat as ThickSolidFeature;
      parts.push(
        ts.thickness,
        Boolean(ts.isOutward),
        ts.openingFaces.map((f) => stableTopoSubRef(f)),
        (ts.faceThicknessOverrides ?? []).map((ov) => ({
          ...ov,
          faces: ov.faces.map((f) => stableTopoSubRef(f)),
        }))
      );
      break;
    }
    case 'DRAFT': {
      const dr = feat as DraftFeature;
      parts.push(
        dr.targetFaces.map((f) => stableTopoSubRef(f)),
        stableRefOrString(dr.neutralPlaneRef),
        stableRefOrString(dr.pullDirectionRef),
        dr.angle,
        dr.isReversed,
        dr.draftMode ?? 'NEUTRAL_PLANE',
        (dr.partingEdges ?? []).map((e) => stableTopoSubRef(e)),
        dr.partingSketchId ?? '',
        dr.allowFaceSplit ?? true,
        dr.bothSidesMode ?? 'SINGLE_SIDE',
        dr.angle2 ?? dr.angle,
        Boolean(dr.reversePull),
        dr.stepTransition ?? 'TAPERED_STEP'
      );
      break;
    }
    case 'RIB': {
      const rib = feat as RibFeature;
      parts.push(
        rib.sketchId,
        rib.thickness,
        rib.thicknessMode,
        rib.extrudeMode,
        rib.draftAngle,
        rib.isReversed,
        rib.scopeMode,
        rib.targetSolidKeys
      );
      break;
    }
    case 'BOOLEAN': {
      const bf = feat as BooleanFeature;
      parts.push(
        bf.operation,
        bf.targetBodyFeatureId,
        bf.toolBodyFeatureIds,
        bf.simplifyResult
      );
      break;
    }
    case 'SPLIT_BODY': {
      const sb = feat as SplitBodyFeature;
      parts.push(
        sb.mode,
        sb.targetSolidFeatureIds,
        sb.tools,
        sb.keptBodyIndices,
        sb.consumeCuttingSurfaces,
        sb.autoExtendTools,
        sb.mergeCoincidentInterfaces
      );
      break;
    }
    case 'EMBOSS_WRAP': {
      const ew = feat as EmbossWrapFeature;
      parts.push(
        ew.sourceSketchId,
        ew.targetSolidFeatureId,
        ew.targetFaces,
        ew.wrapType,
        ew.wrapMethod,
        ew.depth,
        ew.pullDirectionRef,
        ew.isReversed,
        ew.originOffsetX,
        ew.originOffsetY,
        ew.rotationDeg,
        ew.scaleU
      );
      break;
    }
    case 'LINEAR_PATTERN': {
      const lp = feat as LinearPatternFeature;
      parts.push(
        lp.sourceFeatureIds,
        lp.direction,
        lp.directionRef,
        lp.count,
        lp.spacing,
        lp.isReversed,
        lp.direction2,
        lp.direction2Ref,
        lp.count2,
        lp.spacing2,
        lp.isReversed2,
        lp.skippedInstances,
        lp.mergeSolids,
        lp.scopeMode,
        lp.targetSolidKeys
      );
      break;
    }
    case 'CIRCULAR_PATTERN': {
      const cp = feat as CircularPatternFeature;
      parts.push(
        cp.sourceFeatureIds,
        cp.axisRef,
        cp.axisSubShapeRef,
        cp.count,
        cp.totalAngle,
        cp.isEqualSpacing,
        cp.isReversed,
        cp.skippedInstances,
        cp.mergeSolids,
        cp.scopeMode,
        cp.targetSolidKeys
      );
      break;
    }
    case 'MIRRORED': {
      const mf = feat as MirroredFeature;
      parts.push(
        mf.sourceFeatureIds,
        mf.mirrorPlaneRef,
        mf.mergeSolids,
        mf.scopeMode,
        mf.targetSolidKeys
      );
      break;
    }
    case 'MOVE_BODY': {
      const mb = feat as MoveCopyBodyFeature;
      parts.push(
        mb.sourceFeatureIds,
        mb.translation,
        mb.rotationEulerDeg,
        mb.pivot,
        mb.copyBody
      );
      break;
    }
    case 'DATUM_PLANE': {
      const dp = feat as DatumPlaneFeature;
      parts.push(
        dp.referenceMode,
        dp.offsetDistance,
        dp.angle,
        dp.isReversed,
        dp.referenceFace,
        dp.referencePlaneId,
        dp.referenceEdge,
        dp.referenceFace2,
        dp.referencePlaneId2,
        dp.placement
      );
      break;
    }
    case 'DATUM_LINE': {
      const dl = feat as DatumLineFeature;
      parts.push(
        dl.mode,
        dl.pointRef1,
        dl.pointRef2,
        dl.planeRef1,
        dl.planeRef2,
        dl.targetRef,
        dl.normalRef,
        dl.isReversed,
        dl.displayLength
      );
      break;
    }
    case 'DATUM_POINT': {
      const dpt = feat as DatumPointFeature;
      parts.push(
        dpt.mode,
        dpt.coordinates,
        dpt.baseCoordSystemId,
        dpt.targetRef,
        dpt.datumLineId,
        dpt.pointRef1,
        dpt.pointRef2,
        dpt.ratio,
        dpt.planeRefs
      );
      break;
    }
    case 'COORDINATE_SYSTEM': {
      const cs = feat as CoordinateSystemFeature;
      parts.push(
        cs.mode,
        cs.originRef,
        cs.xAxisRef,
        cs.zAxisRef,
        cs.baseCoordSystemId,
        cs.offsetX,
        cs.offsetY,
        cs.offsetZ,
        cs.rotX,
        cs.rotY,
        cs.rotZ
      );
      break;
    }
    case 'SURFACE_EXTRUDE': {
      const se = feat as SurfaceExtrudeFeature;
      parts.push(se.sketchId, se.depth, se.depth2, se.isSymmetric, se.isReversed, se.draftAngle);
      appendContourSelectionFingerprint(parts, se);
      break;
    }
    case 'SURFACE_REVOLVE': {
      const sr = feat as SurfaceRevolveFeature;
      parts.push(sr.sketchId, sr.axisRef, sr.angle, sr.isReversed);
      appendContourSelectionFingerprint(parts, sr);
      break;
    }
    case 'SURFACE_SWEEP': {
      const sw = feat as SurfaceSweepFeature;
      parts.push(
        sw.profileSketchId,
        sw.profileEdgeRefs,
        sw.profiles,
        sw.pathSketchId,
        sw.pathEdgeRefs,
        sw.pathHelixId,
        sw.pathCurveFeatureId,
        sw.orientationMode,
        sw.binormalVector,
        sw.supportFaceRef,
        sw.auxiliarySpineFeatureId,
        sw.guideCurveRefs,
        sw.guideContactMode,
        sw.guideCurvilinearEquivalence,
        sw.twistAngleDeg,
        sw.scalingMode,
        sw.endScaleFactor,
        sw.autoAlignProfile,
        sw.transitionMode,
        sw.cornerFilletRadius,
        sw.forceApproxC1,
        sw.preserveTangency,
        sw.flipNormal,
        sw.tolerance,
        sw.stationCount,
        sw.enableCurvatureCheck,
        sw.enableSelfIntersectionCheck
      );
      break;
    }
    case 'SURFACE_LOFT': {
      const sl = feat as SurfaceLoftFeature;
      parts.push(
        sl.sections,
        sl.guideCurves,
        sl.centerlineRef,
        sl.startConstraint,
        sl.endConstraint,
        sl.isRuled,
        sl.isClosed,
        sl.seamlessClosed,
        sl.useSmoothing,
        sl.stationDensity,
        sl.tolerance
      );
      break;
    }
    case 'SURFACE_BOUNDARY': {
      const sb = feat as SurfaceBoundaryFeature;
      parts.push(
        sb.direction1Curves,
        sb.direction2Curves,
        sb.passingPoints,
        sb.style,
        sb.tryFormSolid,
        sb.mergeSolids,
        sb.tolerance
      );
      break;
    }
    case 'SURFACE_FILL': {
      const sf = feat as SurfaceFillFeature;
      parts.push(sf.boundaries, sf.passingPoints, sf.guideEdges, sf.degree, sf.nbPtsOnCur, sf.nbIter);
      break;
    }
    case 'SURFACE_GEOMFILL': {
      const sg = feat as SurfaceGeomFillFeature;
      parts.push(sg.boundaryRefs, sg.fillingStyle);
      break;
    }
    case 'SURFACE_OFFSET': {
      const so = feat as SurfaceOffsetFeature;
      parts.push(so.targetFaces, so.offsetDistance, so.isReversed);
      break;
    }
    case 'SURFACE_EXTEND': {
      const se = feat as SurfaceExtendFeature;
      parts.push(
        se.targetSurfaceFeatureId,
        se.targetEdges,
        se.distance,
        se.extendType,
        se.uMin,
        se.uMax,
        se.vMin,
        se.vMax
      );
      break;
    }
    case 'SURFACE_TRIM': {
      const st = feat as SurfaceTrimFeature;
      parts.push(
        st.targetSurfaceFeatureId,
        st.trimToolType,
        st.trimToolRef,
        st.keepSeedPoint,
        st.keepRegionIndex,
        st.isReversed
      );
      break;
    }
    case 'SURFACE_SEW': {
      const ss = feat as SurfaceSewFeature;
      parts.push(ss.surfaceFeatureIds, ss.tolerance, ss.tryFormSolid, ss.mergeSolids);
      break;
    }
    case 'SURFACE_THICKEN': {
      const st = feat as SurfaceThickenFeature;
      parts.push(st.targetSurfaceFeatureId, st.thickness, st.thicknessSide, st.mergeSolids);
      break;
    }
    case 'CUT_WITH_SURFACE': {
      const cws = feat as CutWithSurfaceFeature;
      parts.push(
        cws.targetSolidFeatureId,
        cws.surfaceFeatureId,
        cws.surfaceFaceRef,
        cws.isReversed,
        cws.autoExtendSurface
      );
      break;
    }
    case 'REPLACE_FACE': {
      const rf = feat as ReplaceFaceFeature;
      parts.push(
        rf.targetFaces,
        rf.replacingSurfaceFeatureId,
        rf.replacingFaceRef,
        rf.isReversed
      );
      break;
    }
    default:
      parts.push(JSON.stringify(feat));
      break;
  }
  return JSON.stringify(parts);
}

/**
 * 合併 TNP 修復更新至特徵複本（不更動原始特徵）並以修復後之最終參照與指紋計算雜湊
 */
export function applyRepairedFeatureUpdateForHash(
  feat: FeatureNode,
  repairedUpdate: DAGRepairedFeatureUpdate | undefined
): FeatureNode {
  if (!repairedUpdate) return feat;
  const merged: Record<string, unknown> = { ...(feat as unknown as Record<string, unknown>) };
  const updRecord = repairedUpdate as unknown as Record<string, unknown>;
  for (const key of Object.keys(updRecord)) {
    if (key === 'featureId') continue;
    if (updRecord[key] !== undefined) {
      merged[key] = updRecord[key];
    }
  }
  return merged as unknown as FeatureNode;
}

export function computeFingerprintWithRepair(
  feat: FeatureNode,
  repairedUpdate: DAGRepairedFeatureUpdate | undefined,
  upstreamFingerprint?: string
): string {
  const target = applyRepairedFeatureUpdateForHash(feat, repairedUpdate);
  return computeFingerprint(target, upstreamFingerprint);
}

