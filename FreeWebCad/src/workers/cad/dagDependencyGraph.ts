/**
 * CAD 特徵依賴拓撲圖與參數雜湊指紋計算器
 * File: FreeWebCad/src/workers/cad/dagFingerprint.ts
 *
 * 職責：
 * 1. buildDependencyGraph: 分析特徵依賴關係，建立有向無環圖 (DAG) 之 upstreamMap 與 downstreamMap。
 * 2. computeFingerprint: 依據特徵型別、幾何參數、上游依賴指紋產生唯一雜湊指紋，支援增量重算與快取判定。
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
  LoftGuideCurveRef,
  LoftEndConstraint,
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

export interface DAGDependencyGraph {
  upstreamMap: Map<string, string[]>;
  downstreamMap: Map<string, string[]>;
}

/**
 * 構建特徵有向依賴圖譜
 */
export function buildDependencyGraph(features: FeatureNode[]): DAGDependencyGraph {
  const upstreamMap = new Map<string, string[]>();
  const downstreamMap = new Map<string, string[]>();

  for (const f of features) {
    upstreamMap.set(f.id, []);
    downstreamMap.set(f.id, []);
  }

  const addDep = (downstreamId: string, upstreamId: string) => {
    if (!downstreamId || !upstreamId || downstreamId === upstreamId) return;
    const upList = upstreamMap.get(downstreamId);
    if (upList && !upList.includes(upstreamId)) upList.push(upstreamId);
    const downList = downstreamMap.get(upstreamId);
    if (downList && !downList.includes(downstreamId)) downList.push(downstreamId);
  };

  const extractFeatureIdFromRefString = (ref: string): string | undefined => {
    const match = ref.match(/^([^:]+):/);
    if (match && !/^(axis|u-axis|v-axis)$/i.test(match[1])) {
      return match[1];
    }
    return undefined;
  };

  const findSketchByEntityId = (entityId: string): string | undefined => {
    for (const feat of features) {
      if (feat.type === 'SKETCH') {
        const sk = feat as SketchFeature;
        if (sk.entities && entityId in sk.entities) {
          return sk.id;
        }
      }
    }
    return undefined;
  };

  const findDirectFeatureId = (ref: string): string | undefined => {
    const trimmed = ref.trim();
    const baseId = trimmed.split(':')[0];
    if (features.some((feat) => feat.id === baseId)) {
      return baseId;
    }
    return undefined;
  };

  const addAnyRefDep = (downstreamId: string, ref: unknown) => {
    if (!ref) return;
    if (typeof ref === 'string') {
      if (
        ref === 'origin' ||
        ref === 'world' ||
        ref === 'world-origin' ||
        ref === 'plane-front' ||
        ref === 'plane-top' ||
        ref === 'plane-right' ||
        ref === 'axis-x' ||
        ref === 'axis-y' ||
        ref === 'axis-z'
      ) {
        return;
      }
      const srcId =
        extractFeatureIdFromRefString(ref) ??
        findDirectFeatureId(ref) ??
        findSketchByEntityId(ref);
      if (srcId) addDep(downstreamId, srcId);
    } else if (typeof ref === 'object' && 'sourceFeatureId' in ref) {
      const srcId = (ref as { sourceFeatureId?: string }).sourceFeatureId;
      if (srcId) addDep(downstreamId, srcId);
    }
  };

  const addGuideAndConstraintDeps = (
    downstreamId: string,
    guides?: LoftGuideCurveRef[],
    centerline?: LoftGuideCurveRef,
    startC?: LoftEndConstraint,
    endC?: LoftEndConstraint
  ) => {
    const regGuide = (g?: LoftGuideCurveRef) => {
      if (!g) return;
      if (g.sketchId) addDep(downstreamId, g.sketchId);
      if (g.helixId) addDep(downstreamId, g.helixId);
      for (const ref of g.edgeRefs ?? []) {
        addAnyRefDep(downstreamId, ref);
      }
    };
    for (const g of guides ?? []) regGuide(g);
    regGuide(centerline);
    for (const c of [startC, endC]) {
      if (!c) continue;
      if (c.directionRef) addAnyRefDep(downstreamId, c.directionRef);
      for (const fRef of c.supportFaceRefs ?? []) {
        addAnyRefDep(downstreamId, fRef);
      }
    }
  };

  let lastSolidId: string | null = null;

  for (const f of features) {
    if (f.parentFeatureId) {
      addDep(f.id, f.parentFeatureId);
    }

    switch (f.type) {
      case 'HELIX': {
        const hx = f as HelixCurveFeature;
        addAnyRefDep(hx.id, hx.basePlaneOrFaceRef);
        addAnyRefDep(hx.id, hx.axisRef);
        break;
      }
      case 'SPIRAL': {
        const sp = f as SpiralCurveFeature;
        addAnyRefDep(sp.id, sp.basePlaneOrFaceRef);
        break;
      }
      case 'PROJECTED_CURVE': {
        const pc = f as ProjectedCurveFeature;
        if (pc.sourceSketchId) addDep(pc.id, pc.sourceSketchId);
        if (pc.sourceCurveFeatureId) addDep(pc.id, pc.sourceCurveFeatureId);
        for (const edgeRef of pc.sourceEdgeRefs ?? []) {
          addAnyRefDep(pc.id, edgeRef);
        }
        if (pc.secondarySketchId) addDep(pc.id, pc.secondarySketchId);
        if (pc.primaryExtrudeDirectionRef) addAnyRefDep(pc.id, pc.primaryExtrudeDirectionRef);
        if (pc.secondaryExtrudeDirectionRef) addAnyRefDep(pc.id, pc.secondaryExtrudeDirectionRef);
        for (const faceRef of pc.targetFaces ?? []) {
          addAnyRefDep(pc.id, faceRef);
        }
        if (pc.targetPlaneId) addAnyRefDep(pc.id, pc.targetPlaneId);
        if (pc.directionRef) addAnyRefDep(pc.id, pc.directionRef);
        if (pc.apexPointRef) addAnyRefDep(pc.id, pc.apexPointRef);
        break;
      }
      case 'SKETCH': {
        const sk = f as SketchFeature;
        if (sk.supportPlaneId && !['plane-front', 'plane-top', 'plane-right'].includes(sk.supportPlaneId)) {
          addDep(sk.id, sk.supportPlaneId);
        }
        if (sk.supportFaceRef?.sourceFeatureId) {
          addDep(sk.id, sk.supportFaceRef.sourceFeatureId);
        }
        break;
      }
      case 'PAD': {
        const pad = f as PadFeature;
        addDep(pad.id, pad.sketchId);
        if (pad.targetSurfaceFeatureId) addDep(pad.id, pad.targetSurfaceFeatureId);
        if (pad.targetSurfaceRef?.sourceFeatureId) {
          addDep(pad.id, pad.targetSurfaceRef.sourceFeatureId);
        }
        if (lastSolidId) addDep(pad.id, lastSolidId);
        lastSolidId = pad.id;
        break;
      }
      case 'POCKET': {
        const pocket = f as PocketFeature;
        addDep(pocket.id, pocket.sketchId);
        if (pocket.targetSurfaceFeatureId) addDep(pocket.id, pocket.targetSurfaceFeatureId);
        if (pocket.targetSurfaceRef?.sourceFeatureId) {
          addDep(pocket.id, pocket.targetSurfaceRef.sourceFeatureId);
        }
        if (lastSolidId) addDep(pocket.id, lastSolidId);
        lastSolidId = pocket.id;
        break;
      }
      case 'HOLE': {
        const hole = f as HoleFeature;
        if (hole.sketchId) addDep(hole.id, hole.sketchId);
        if (lastSolidId) addDep(hole.id, lastSolidId);
        lastSolidId = hole.id;
        break;
      }
      case 'REVOLVE': {
        const rev = f as RevolveFeature;
        addDep(rev.id, rev.sketchId);
        if (rev.axisRef) {
          const srcId =
            extractFeatureIdFromRefString(rev.axisRef) ??
            findDirectFeatureId(rev.axisRef) ??
            findSketchByEntityId(rev.axisRef);
          if (srcId) addDep(rev.id, srcId);
        }
        if (lastSolidId) addDep(rev.id, lastSolidId);
        lastSolidId = rev.id;
        break;
      }
      case 'GROOVE': {
        const grv = f as GrooveFeature;
        addDep(grv.id, grv.sketchId);
        if (grv.axisRef) {
          const srcId =
            extractFeatureIdFromRefString(grv.axisRef) ??
            findDirectFeatureId(grv.axisRef) ??
            findSketchByEntityId(grv.axisRef);
          if (srcId) addDep(grv.id, srcId);
        }
        if (lastSolidId) addDep(grv.id, lastSolidId);
        lastSolidId = grv.id;
        break;
      }
      case 'SWEEP': {
        const sw = f as SweepFeature;
        if (sw.profileSketchId) addDep(sw.id, sw.profileSketchId);
        if (sw.pathSketchId) addDep(sw.id, sw.pathSketchId);
        if (sw.pathHelixId) addDep(sw.id, sw.pathHelixId);
        if (sw.pathSpiralId) addDep(sw.id, sw.pathSpiralId);
        if (sw.pathCurveFeatureId) addDep(sw.id, sw.pathCurveFeatureId);
        if (sw.auxiliarySpineFeatureId) addDep(sw.id, sw.auxiliarySpineFeatureId);
        if (sw.pathEdgeRefs) {
          for (const edgeRef of sw.pathEdgeRefs) {
            if (edgeRef.sourceFeatureId) addDep(sw.id, edgeRef.sourceFeatureId);
          }
        }
        if (lastSolidId) addDep(sw.id, lastSolidId);
        lastSolidId = sw.id;
        break;
      }
      case 'LOFT': {
        const loft = f as LoftFeature;
        if (loft.sections) {
          for (const sec of loft.sections) {
            if (sec.refId) addDep(loft.id, sec.refId);
          }
        }
        addGuideAndConstraintDeps(
          loft.id,
          loft.guideCurves,
          loft.centerlineRef,
          loft.startConstraint,
          loft.endConstraint
        );
        if (lastSolidId) addDep(loft.id, lastSolidId);
        lastSolidId = loft.id;
        break;
      }
      case 'FILLET': {
        const fil = f as FilletFeature;
        for (const edgeRef of fil.targetEdges) {
          if (edgeRef.sourceFeatureId) addDep(fil.id, edgeRef.sourceFeatureId);
        }
        if (fil.variableSpecs) {
          for (const spec of fil.variableSpecs) {
            if (spec.edgeRef?.sourceFeatureId) addDep(fil.id, spec.edgeRef.sourceFeatureId);
          }
        }
        if (fil.setbackVertices) {
          for (const sv of fil.setbackVertices) {
            if (sv.vertexRef?.sourceFeatureId) addDep(fil.id, sv.vertexRef.sourceFeatureId);
            for (const ed of sv.edgeDistances) {
              if (ed.edgeRef?.sourceFeatureId) addDep(fil.id, ed.edgeRef.sourceFeatureId);
            }
          }
        }
        if (lastSolidId) addDep(fil.id, lastSolidId);
        lastSolidId = fil.id;
        break;
      }
      case 'CHAMFER': {
        const ch = f as ChamferFeature;
        for (const edgeRef of ch.targetEdges) {
          if (edgeRef.sourceFeatureId) addDep(ch.id, edgeRef.sourceFeatureId);
        }
        if (ch.refFaceSubShapeRef?.sourceFeatureId) {
          addDep(ch.id, ch.refFaceSubShapeRef.sourceFeatureId);
        }
        if (lastSolidId) addDep(ch.id, lastSolidId);
        lastSolidId = ch.id;
        break;
      }
      case 'THICK_SOLID': {
        const ts = f as ThickSolidFeature;
        for (const faceRef of ts.openingFaces) {
          if (faceRef.sourceFeatureId) addDep(ts.id, faceRef.sourceFeatureId);
        }
        if (lastSolidId) addDep(ts.id, lastSolidId);
        lastSolidId = ts.id;
        break;
      }
      case 'DRAFT': {
        const dr = f as DraftFeature;
        if (dr.targetFaces) {
          for (const faceRef of dr.targetFaces) {
            if (faceRef.sourceFeatureId) addDep(dr.id, faceRef.sourceFeatureId);
          }
        }
        if (dr.partingSketchId) {
          addDep(dr.id, dr.partingSketchId);
        }
        if (dr.partingEdges) {
          for (const edgeRef of dr.partingEdges) {
            if (edgeRef.sourceFeatureId) addDep(dr.id, edgeRef.sourceFeatureId);
          }
        }
        addAnyRefDep(dr.id, dr.neutralPlaneRef);
        if (dr.pullDirectionRef) {
          addAnyRefDep(dr.id, dr.pullDirectionRef);
        }
        if (lastSolidId) addDep(dr.id, lastSolidId);
        lastSolidId = dr.id;
        break;
      }
      case 'RIB': {
        const rib = f as RibFeature;
        if (rib.sketchId) addDep(rib.id, rib.sketchId);
        if (lastSolidId) addDep(rib.id, lastSolidId);
        lastSolidId = rib.id;
        break;
      }
      case 'BOOLEAN': {
        const bf = f as BooleanFeature;
        if (bf.targetBodyFeatureId) {
          addDep(bf.id, bf.targetBodyFeatureId);
        }
        if (bf.toolBodyFeatureIds) {
          for (const toolId of bf.toolBodyFeatureIds) {
            if (toolId) addDep(bf.id, toolId);
          }
        }
        if (lastSolidId) addDep(bf.id, lastSolidId);
        lastSolidId = bf.id;
        break;
      }
      case 'SPLIT_BODY': {
        const sb = f as SplitBodyFeature;
        if (sb.targetSolidFeatureIds) {
          for (const targetId of sb.targetSolidFeatureIds) {
            if (targetId) addDep(sb.id, targetId);
          }
        }
        for (const tool of sb.tools ?? []) {
          if (
            tool.featureId &&
            !['plane-front', 'plane-top', 'plane-right'].includes(tool.featureId)
          ) {
            addDep(sb.id, tool.featureId);
          }
          if (tool.subShapeRef?.sourceFeatureId) {
            addDep(sb.id, tool.subShapeRef.sourceFeatureId);
          }
        }
        if (lastSolidId) addDep(sb.id, lastSolidId);
        lastSolidId = sb.id;
        break;
      }
      case 'EMBOSS_WRAP': {
        const ew = f as EmbossWrapFeature;
        if (ew.sourceSketchId) addDep(ew.id, ew.sourceSketchId);
        if (ew.targetSolidFeatureId) {
          addDep(ew.id, ew.targetSolidFeatureId);
        } else if (lastSolidId) {
          addDep(ew.id, lastSolidId);
        }
        for (const faceRef of ew.targetFaces ?? []) {
          addAnyRefDep(ew.id, faceRef);
        }
        if (ew.pullDirectionRef) {
          addAnyRefDep(ew.id, ew.pullDirectionRef);
        }
        lastSolidId = ew.id;
        break;
      }
      case 'LINEAR_PATTERN': {
        const lp = f as LinearPatternFeature;
        for (const srcId of lp.sourceFeatureIds) {
          addDep(lp.id, srcId);
        }
        if (lp.directionRef) {
          addAnyRefDep(lp.id, lp.directionRef);
        }
        if (lp.direction2Ref) {
          addAnyRefDep(lp.id, lp.direction2Ref);
        }
        if (lastSolidId) addDep(lp.id, lastSolidId);
        lastSolidId = lp.id;
        break;
      }
      case 'CIRCULAR_PATTERN': {
        const cp = f as CircularPatternFeature;
        for (const srcId of cp.sourceFeatureIds) {
          addDep(cp.id, srcId);
        }
        if (cp.axisSubShapeRef?.sourceFeatureId) {
          addDep(cp.id, cp.axisSubShapeRef.sourceFeatureId);
        }
        if (cp.axisRef) {
          addAnyRefDep(cp.id, cp.axisRef);
        }
        if (lastSolidId) addDep(cp.id, lastSolidId);
        lastSolidId = cp.id;
        break;
      }
      case 'MIRRORED': {
        const mf = f as MirroredFeature;
        for (const srcId of mf.sourceFeatureIds) {
          addDep(mf.id, srcId);
        }
        if (typeof mf.mirrorPlaneRef === 'string') {
          const srcId = extractFeatureIdFromRefString(mf.mirrorPlaneRef);
          if (srcId) addDep(mf.id, srcId);
        } else if (typeof mf.mirrorPlaneRef === 'object' && mf.mirrorPlaneRef?.sourceFeatureId) {
          addDep(mf.id, mf.mirrorPlaneRef.sourceFeatureId);
        }
        if (lastSolidId) addDep(mf.id, lastSolidId);
        lastSolidId = mf.id;
        break;
      }
      case 'MOVE_BODY': {
        const mb = f as MoveCopyBodyFeature;
        if (mb.sourceFeatureIds) {
          for (const srcId of mb.sourceFeatureIds) {
            addDep(mb.id, srcId);
          }
        }
        if (lastSolidId) addDep(mb.id, lastSolidId);
        lastSolidId = mb.id;
        break;
      }
      case 'DATUM_PLANE': {
        const dp = f as DatumPlaneFeature;
        if (dp.referenceFace?.sourceFeatureId) addDep(dp.id, dp.referenceFace.sourceFeatureId);
        if (dp.referencePlaneId) addDep(dp.id, dp.referencePlaneId);
        if (dp.referenceEdge?.sourceFeatureId) addDep(dp.id, dp.referenceEdge.sourceFeatureId);
        if (dp.referenceFace2?.sourceFeatureId) addDep(dp.id, dp.referenceFace2.sourceFeatureId);
        if (dp.referencePlaneId2) addDep(dp.id, dp.referencePlaneId2);
        break;
      }
      case 'DATUM_LINE': {
        const dl = f as DatumLineFeature;
        addAnyRefDep(dl.id, dl.pointRef1);
        addAnyRefDep(dl.id, dl.pointRef2);
        addAnyRefDep(dl.id, dl.planeRef1);
        addAnyRefDep(dl.id, dl.planeRef2);
        addAnyRefDep(dl.id, dl.targetRef);
        addAnyRefDep(dl.id, dl.normalRef);
        break;
      }
      case 'DATUM_POINT': {
        const dpt = f as DatumPointFeature;
        if (dpt.baseCoordSystemId && dpt.baseCoordSystemId !== 'world') {
          addDep(dpt.id, dpt.baseCoordSystemId);
        }
        addAnyRefDep(dpt.id, dpt.targetRef);
        if (dpt.datumLineId) addDep(dpt.id, dpt.datumLineId);
        addAnyRefDep(dpt.id, dpt.pointRef1);
        addAnyRefDep(dpt.id, dpt.pointRef2);
        if (dpt.planeRefs) {
          for (const pr of dpt.planeRefs) {
            addAnyRefDep(dpt.id, pr);
          }
        }
        break;
      }
      case 'COORDINATE_SYSTEM': {
        const cs = f as CoordinateSystemFeature;
        if (cs.baseCoordSystemId && cs.baseCoordSystemId !== 'world') {
          addDep(cs.id, cs.baseCoordSystemId);
        }
        addAnyRefDep(cs.id, cs.originRef);
        addAnyRefDep(cs.id, cs.xAxisRef);
        addAnyRefDep(cs.id, cs.zAxisRef);
        break;
      }
      case 'SURFACE_EXTRUDE': {
        const se = f as SurfaceExtrudeFeature;
        addDep(se.id, se.sketchId);
        break;
      }
      case 'SURFACE_REVOLVE': {
        const sr = f as SurfaceRevolveFeature;
        addDep(sr.id, sr.sketchId);
        addAnyRefDep(sr.id, sr.axisRef);
        break;
      }
      case 'SURFACE_SWEEP': {
        const sw = f as SurfaceSweepFeature;
        if (sw.profileSketchId) addDep(sw.id, sw.profileSketchId);
        for (const ref of sw.profileEdgeRefs ?? []) {
          addAnyRefDep(sw.id, ref);
        }
        for (const p of sw.profiles ?? []) {
          if (p.sketchId) addDep(sw.id, p.sketchId);
          if (p.datumPointId) addDep(sw.id, p.datumPointId);
          for (const ref of p.edgeRefs ?? []) {
            addAnyRefDep(sw.id, ref);
          }
        }
        if (sw.pathSketchId) addDep(sw.id, sw.pathSketchId);
        for (const ref of sw.pathEdgeRefs ?? []) {
          addAnyRefDep(sw.id, ref);
        }
        if (sw.pathHelixId) addDep(sw.id, sw.pathHelixId);
        if (sw.pathCurveFeatureId) addDep(sw.id, sw.pathCurveFeatureId);
        if (sw.supportFaceRef) addAnyRefDep(sw.id, sw.supportFaceRef);
        if (sw.auxiliarySpineFeatureId) addDep(sw.id, sw.auxiliarySpineFeatureId);
        for (const g of sw.guideCurveRefs ?? []) {
          if (g.sketchId) addDep(sw.id, g.sketchId);
          if (g.curveFeatureId) addDep(sw.id, g.curveFeatureId);
          for (const ref of g.edgeRefs ?? []) {
            addAnyRefDep(sw.id, ref);
          }
        }
        break;
      }
      case 'SURFACE_LOFT': {
        const sl = f as SurfaceLoftFeature;
        for (const sec of sl.sections ?? []) {
          if (sec.refId) addDep(sl.id, sec.refId);
          for (const ref of sec.edgeRefs ?? []) {
            addAnyRefDep(sl.id, ref);
          }
        }
        addGuideAndConstraintDeps(
          sl.id,
          sl.guideCurves,
          sl.centerlineRef,
          sl.startConstraint,
          sl.endConstraint
        );
        break;
      }
      case 'SURFACE_BOUNDARY': {
        const sb = f as SurfaceBoundaryFeature;
        for (const spec of [...(sb.direction1Curves ?? []), ...(sb.direction2Curves ?? [])]) {
          if ('sketchId' in spec.edgeRef) {
            addDep(sb.id, spec.edgeRef.sketchId);
          } else {
            addAnyRefDep(sb.id, spec.edgeRef);
          }
          if (spec.supportFaceRef) addAnyRefDep(sb.id, spec.supportFaceRef);
        }
        for (const pt of sb.passingPoints ?? []) {
          if (pt.pointRef) addAnyRefDep(sb.id, pt.pointRef);
        }
        if (sb.tryFormSolid === true) {
          if (sb.mergeSolids !== false && lastSolidId) addDep(sb.id, lastSolidId);
          lastSolidId = sb.id;
        }
        break;
      }
      case 'SURFACE_FILL': {
        const sf = f as SurfaceFillFeature;
        for (const b of sf.boundaries ?? []) {
          if ('sketchId' in b.edgeRef) {
            addDep(sf.id, b.edgeRef.sketchId);
          } else {
            addAnyRefDep(sf.id, b.edgeRef);
          }
          if (b.supportFaceRef) {
            addAnyRefDep(sf.id, b.supportFaceRef);
          }
        }
        for (const pt of sf.passingPoints ?? []) {
          if (pt.pointRef) addAnyRefDep(sf.id, pt.pointRef);
        }
        for (const ge of sf.guideEdges ?? []) {
          addAnyRefDep(sf.id, ge);
        }
        break;
      }
      case 'SURFACE_GEOMFILL': {
        const sg = f as SurfaceGeomFillFeature;
        for (const ref of sg.boundaryRefs ?? []) {
          if ('sketchId' in ref) {
            addDep(sg.id, ref.sketchId);
          } else {
            addAnyRefDep(sg.id, ref);
          }
        }
        break;
      }
      case 'SURFACE_OFFSET': {
        const so = f as SurfaceOffsetFeature;
        for (const faceRef of so.targetFaces ?? []) {
          addAnyRefDep(so.id, faceRef);
        }
        break;
      }
      case 'SURFACE_EXTEND': {
        const se = f as SurfaceExtendFeature;
        if (se.targetSurfaceFeatureId) addDep(se.id, se.targetSurfaceFeatureId);
        for (const edgeRef of se.targetEdges ?? []) {
          addAnyRefDep(se.id, edgeRef);
        }
        break;
      }
      case 'SURFACE_TRIM': {
        const st = f as SurfaceTrimFeature;
        if (st.targetSurfaceFeatureId) addDep(st.id, st.targetSurfaceFeatureId);
        addAnyRefDep(st.id, st.trimToolRef);
        break;
      }
      case 'SURFACE_SEW': {
        const ss = f as SurfaceSewFeature;
        for (const surfId of ss.surfaceFeatureIds ?? []) {
          if (surfId) addDep(ss.id, surfId);
        }
        if (ss.tryFormSolid === true) {
          if (ss.mergeSolids && lastSolidId) addDep(ss.id, lastSolidId);
          lastSolidId = ss.id;
        }
        break;
      }
      case 'SURFACE_THICKEN': {
        const st = f as SurfaceThickenFeature;
        if (st.targetSurfaceFeatureId) addDep(st.id, st.targetSurfaceFeatureId);
        if (st.mergeSolids && lastSolidId) addDep(st.id, lastSolidId);
        lastSolidId = st.id;
        break;
      }
      case 'CUT_WITH_SURFACE': {
        const cws = f as CutWithSurfaceFeature;
        if (cws.targetSolidFeatureId) {
          addDep(cws.id, cws.targetSolidFeatureId);
        } else if (lastSolidId) {
          addDep(cws.id, lastSolidId);
        }
        if (cws.surfaceFeatureId) addDep(cws.id, cws.surfaceFeatureId);
        if (cws.surfaceFaceRef) addAnyRefDep(cws.id, cws.surfaceFaceRef);
        lastSolidId = cws.id;
        break;
      }
      case 'REPLACE_FACE': {
        const rf = f as ReplaceFaceFeature;
        for (const faceRef of rf.targetFaces ?? []) {
          addAnyRefDep(rf.id, faceRef);
        }
        if (rf.replacingSurfaceFeatureId) addDep(rf.id, rf.replacingSurfaceFeatureId);
        if (rf.replacingFaceRef) addAnyRefDep(rf.id, rf.replacingFaceRef);
        if (lastSolidId) addDep(rf.id, lastSolidId);
        lastSolidId = rf.id;
        break;
      }
      default:
        break;
    }
  }

  return { upstreamMap, downstreamMap };
}

/**
 * 依據有向依賴圖收集指定節點與其所有拓撲相依之下游子樹（不含無關實體與獨立分支）
 */
export function collectDownstreamSubtree(
  graph: DAGDependencyGraph,
  rootIds: Iterable<string>
): Set<string> {
  const affected = new Set<string>();
  const queue: string[] = [];
  for (const id of rootIds) {
    if (!id || affected.has(id)) continue;
    affected.add(id);
    queue.push(id);
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const nextList = graph.downstreamMap.get(cur);
    if (!nextList) continue;
    for (const downId of nextList) {
      if (!affected.has(downId)) {
        affected.add(downId);
        queue.push(downId);
      }
    }
  }
  return affected;
}

