import { getOcctEnumToken, OcctEnumToken } from '../../occtCompat';
/**
 * 混合圓角修復 Stage A & B：規則子殼層圓角與對稱橫向切割奇異區段擷取
 * File: FreeWebCad/src/workers/cad/operations/filletRecovery/filletHybridStageAB.ts
 */

import type {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
  Handle_Geom_Surface,
} from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import type { SketchPlaneDefinition } from '../../../../utils/sketchPlaneMath';
import { OCCTScope } from '../../OCCTScope';
import { collectFaces, getShapeBoundingBox, buildPlaneEnvelopeFace, collectSolids } from '../makeSurfaceOps';
import {
  type EdgeGeometrySummary,
  isSameShape,
  vecAdd,
  vecSub,
  vecScale,
  vecLen,
  vecNorm,
  vecCross,
  vecDist,
  collectUniqueEdges,
  summarizeEdge,
  measureFaceAreaAndCentroid,
  measurePointToShapeDist,
  createProgressIndicator,
} from './filletShapeHealer';

export interface HybridStageABResult {
  baseFaces: TopoDS_Face[];
  faceSurfTypes: Array<OcctEnumToken | undefined>;
  edgeOnBaseFace: (edge: TopoDS_Edge, faceIdx: number) => boolean;
  exclFaceIdx: Set<number>;
  bridgeFaceIdx: number[];
  singTargetEdges: EdgeGeometrySummary[];
  bridgeRegEdges: EdgeGeometrySummary[];
  regFilletedShape: TopoDS_Shape;
  singFilletFaces: TopoDS_Face[];
}

export function runHybridFilletStageAB(
  oc: OpenCascadeInstance,
  workShape: TopoDS_Shape,
  workEdges: TopoDS_Edge[],
  radius: number,
  freeformSet: Set<OcctEnumToken>,
  internalScope: OCCTScope
): HybridStageABResult | null {
    if (
      typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
      typeof oc.BRepAlgoAPI_Splitter_1 !== 'function' ||
      typeof oc.BRepBuilderAPI_MakeFace_8 !== 'function'
    ) {
      return null;
    }
    // ---- Stage A: 分類目標邊與面，對開放規則子殼層建立原生圓角 ----
    const baseFaces = collectFaces(oc, workShape, internalScope);
    const faceSurfTypes: Array<OcctEnumToken | undefined> = baseFaces.map((f) => {
      const ad = internalScope.track(new oc.BRepAdaptor_Surface_2(f, true));
      return getOcctEnumToken(ad.GetType());
    });
    const faceEdgeSets: TopoDS_Edge[][] = baseFaces.map((f) =>
      collectUniqueEdges(oc, f, internalScope)
    );

    const edgeOnBaseFace = (edge: TopoDS_Edge, faceIdx: number): boolean =>
      faceEdgeSets[faceIdx].some((fe) => isSameShape(fe, edge));

    const singTargetEdges: EdgeGeometrySummary[] = [];
    const regTargetEdges: EdgeGeometrySummary[] = [];
    for (const te of workEdges) {
      const summary = summarizeEdge(oc, te, internalScope);
      let touchesFreeform = false;
      for (let fi = 0; fi < baseFaces.length; fi++) {
        const fst = faceSurfTypes[fi];
        if (edgeOnBaseFace(te, fi) && fst !== undefined && freeformSet.has(fst)) {
          touchesFreeform = true;
          break;
        }
      }
      if (touchesFreeform) {
        singTargetEdges.push(summary);
      } else {
        regTargetEdges.push(summary);
      }
    }

    if (singTargetEdges.length === 0 || regTargetEdges.length === 0) {
      return null;
    }

    const exclFaceIdx = new Set<number>();
    const bridgeFaceIdx: number[] = [];
    for (let fi = 0; fi < baseFaces.length; fi++) {
      const hasSing = singTargetEdges.some((se) => edgeOnBaseFace(se.edge, fi));
      const hasReg = regTargetEdges.some((re) => edgeOnBaseFace(re.edge, fi));
      if (hasSing && !hasReg) {
        exclFaceIdx.add(fi);
      } else if (hasSing && hasReg) {
        bridgeFaceIdx.push(fi);
      }
    }

    if (exclFaceIdx.size === 0 || bridgeFaceIdx.length === 0) {
      return null;
    }

    const bridgeRegEdges = regTargetEdges.filter((re) =>
      bridgeFaceIdx.some((fi) => edgeOnBaseFace(re.edge, fi))
    );
    if (bridgeRegEdges.length === 0) {
      return null;
    }

    // 縫合規則子殼層 (排除僅連接奇異邊的面)
    const progA = createProgressIndicator(oc, internalScope);
    const sewReg = internalScope.track(new oc.BRepBuilderAPI_Sewing(1e-5, true, true, true, false));
    for (let fi = 0; fi < baseFaces.length; fi++) {
      if (!exclFaceIdx.has(fi)) {
        sewReg.Add(baseFaces[fi]);
      }
    }
    sewReg.Perform(progA);
    const regShell = internalScope.track(sewReg.SewedShape());
    if (!regShell || regShell.IsNull()) {
      return null;
    }

    const regShellEdges = collectUniqueEdges(oc, regShell, internalScope).map((e) =>
      summarizeEdge(oc, e, internalScope)
    );
    const mappedRegEdges: TopoDS_Edge[] = [];
    for (const re of regTargetEdges) {
      let matched: EdgeGeometrySummary | null = null;
      let bestDist = 2e-2;
      for (const cand of regShellEdges) {
        if (Math.abs(cand.length - re.length) > 2e-2) continue;
        const d = vecDist(cand.mid, re.mid);
        if (d < bestDist) {
          bestDist = d;
          matched = cand;
        }
      }
      if (!matched) return null;
      mappedRegEdges.push(matched.edge);
    }

    const rationalMode = oc.ChFi3d_FilletShape.ChFi3d_Rational;
    const mkReg = internalScope.track(new oc.BRepFilletAPI_MakeFillet(regShell, rationalMode));
    for (const e of mappedRegEdges) {
      mkReg.Add_2(radius, e);
    }
    mkReg.Build();
    if (!mkReg.IsDone()) {
      return null;
    }
    const regFilletedShape = internalScope.track(mkReg.Shape());
    if (!regFilletedShape || regFilletedShape.IsNull()) {
      return null;
    }

    // ---- Stage B: 對稱橫向切割橋接邊產生局部半實體並擷取奇異區段 ComputedSurface ----
    let sumMid: Vector3D = { x: 0, y: 0, z: 0 };
    let sumTan: Vector3D = { x: 0, y: 0, z: 0 };

    for (const be of bridgeRegEdges) {
      const c = internalScope.track(new oc.BRepAdaptor_Curve_2(be.edge));
      const uMid = 0.5 * (c.FirstParameter() + c.LastParameter());
      const gpP = internalScope.track(new oc.gp_Pnt_1());
      const gpV = internalScope.track(new oc.gp_Vec_1());
      if (typeof c.D1 === 'function') {
        c.D1(uMid, gpP, gpV);
      } else {
        const pTmp = internalScope.track(c.Value(uMid));
        gpP.SetX(pTmp.X());
        gpP.SetY(pTmp.Y());
        gpP.SetZ(pTmp.Z());
      }
      const pVec: Vector3D = { x: gpP.X(), y: gpP.Y(), z: gpP.Z() };
      const vVec = vecNorm({ x: gpV.X(), y: gpV.Y(), z: gpV.Z() });

      // 與同一橋接面上的最近奇異目標邊配對，保持雙側切平面方向對稱
      const sameBridgeSing = singTargetEdges.filter((se) =>
        bridgeFaceIdx.some((bi) => edgeOnBaseFace(be.edge, bi) && edgeOnBaseFace(se.edge, bi))
      );
      const refPool = sameBridgeSing.length > 0 ? sameBridgeSing : singTargetEdges;
      let nearestRef = refPool[0];
      let nearestDist = vecDist(pVec, nearestRef.mid);
      for (let i = 1; i < refPool.length; i++) {
        const d = vecDist(pVec, refPool[i].mid);
        if (d < nearestDist) {
          nearestDist = d;
          nearestRef = refPool[i];
        }
      }

      const rel = vecSub(pVec, nearestRef.mid);
      const sign = rel.x * vVec.x + rel.y * vVec.y + rel.z * vVec.z >= 0 ? 1 : -1;
      sumMid = vecAdd(sumMid, pVec);
      sumTan = vecAdd(sumTan, vecScale(vVec, sign));
    }

    const cutOrigin = vecScale(sumMid, 1 / bridgeRegEdges.length);
    const cutNormal = vecNorm(sumTan);
    const upRef: Vector3D =
      Math.abs(cutNormal.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
    const cutXDir = vecNorm(vecCross(upRef, cutNormal));
    const cutYDir = vecNorm(vecCross(cutNormal, cutXDir));

    const baseBBox = getShapeBoundingBox(oc, workShape, internalScope);
    const diag = baseBBox ? vecLen(vecSub(baseBBox.max, baseBBox.min)) : 200;
    const halfPlaneSize = Math.max(200, diag * 2.0);
    const cutPlaneDef: SketchPlaneDefinition = {
      id: 'fillet-hybrid-cut',
      name: 'HybridCut',
      origin: cutOrigin,
      normal: cutNormal,
      xDir: cutXDir,
      yDir: cutYDir,
    };
    const cutPlnFace = buildPlaneEnvelopeFace(oc, cutPlaneDef, halfPlaneSize, internalScope);

    const spHalf = internalScope.track(new oc.BRepAlgoAPI_Splitter_1());
    const argHalfList = internalScope.track(new oc.TopTools_ListOfShape_1());
    argHalfList.Append_1(workShape);
    const toolHalfList = internalScope.track(new oc.TopTools_ListOfShape_1());
    toolHalfList.Append_1(cutPlnFace);
    spHalf.SetArguments(argHalfList);
    spHalf.SetTools(toolHalfList);
    spHalf.Build();
    if (!spHalf.IsDone()) {
      return null;
    }
    const splitHalfShape = internalScope.track(spHalf.Shape());
    const halfSolids = collectSolids(oc, splitHalfShape, internalScope);
    if (halfSolids.length < 2) {
      return null;
    }

    let singHalf: TopoDS_Shape | null = null;
    let bestSingEdgeHits = 0;
    for (const hs of halfSolids) {
      const hsEdges = collectUniqueEdges(oc, hs, internalScope).map((e) =>
        summarizeEdge(oc, e, internalScope)
      );
      let hits = 0;
      for (const se of singTargetEdges) {
        if (
          hsEdges.some(
            (he) => Math.abs(he.length - se.length) < 2e-2 && vecDist(he.mid, se.mid) < 2e-2
          )
        ) {
          hits++;
        }
      }
      if (hits > bestSingEdgeHits) {
        bestSingEdgeHits = hits;
        singHalf = hs;
      }
    }
    if (!singHalf || bestSingEdgeHits === 0) {
      return null;
    }

    const halfEdges = collectUniqueEdges(oc, singHalf, internalScope).map((e) =>
      summarizeEdge(oc, e, internalScope)
    );
    const halfTargetEdges: TopoDS_Edge[] = [];
    const addHalfEdge = (e: TopoDS_Edge) => {
      if (!halfTargetEdges.some((x) => isSameShape(x, e))) {
        halfTargetEdges.push(e);
      }
    };

    for (const se of singTargetEdges) {
      for (const he of halfEdges) {
        if (Math.abs(he.length - se.length) < 2e-2 && vecDist(he.mid, se.mid) < 2e-2) {
          addHalfEdge(he.edge);
          break;
        }
      }
    }
    for (const he of halfEdges) {
      if (he.length < 1e-3) continue;
      for (const be of bridgeRegEdges) {
        const dMid = measurePointToShapeDist(oc, he.mid, be.edge, internalScope);
        if (dMid < 1e-3) {
          addHalfEdge(he.edge);
          break;
        }
      }
    }

    const mkSing = internalScope.track(new oc.BRepFilletAPI_MakeFillet(singHalf, rationalMode));
    for (const he of halfTargetEdges) {
      mkSing.Add_2(radius, he);
    }
    try {
      mkSing.Build();
    } catch {
      // 由 IsDone/NbContours/ComputedSurface 回收部分成功條帶
    }

    if (
      typeof mkSing.NbContours !== 'function' ||
      typeof mkSing.NbComputedSurfaces !== 'function' ||
      typeof mkSing.ComputedSurface !== 'function'
    ) {
      return null;
    }

    const singFilletFaces: TopoDS_Face[] = [];
    const nContours = mkSing.NbContours();
    for (let ic = 1; ic <= nContours; ic++) {
      const nSurf = mkSing.NbComputedSurfaces(ic);
      for (let is = 1; is <= nSurf; is++) {
        const hSurf: Handle_Geom_Surface = internalScope.track(mkSing.ComputedSurface(ic, is));
        if (!hSurf || hSurf.IsNull()) continue;
        const mkFace = internalScope.track(new oc.BRepBuilderAPI_MakeFace_8(hSurf, 1e-5));
        if (!mkFace.IsDone()) continue;
        const ff = internalScope.track(mkFace.Face());
        if (!ff || ff.IsNull()) continue;

        const { area, centroid } = measureFaceAreaAndCentroid(oc, ff, internalScope);
        if (!Number.isFinite(area) || area < 1e-4) continue;

        let dSing = Infinity;
        for (const se of singTargetEdges) {
          const d = measurePointToShapeDist(oc, centroid, se.edge, internalScope);
          if (d < dSing) dSing = d;
        }
        let dBridge = Infinity;
        for (const be of bridgeRegEdges) {
          const d = measurePointToShapeDist(oc, centroid, be.edge, internalScope);
          if (d < dBridge) dBridge = d;
        }
        if (dSing < dBridge) {
          singFilletFaces.push(ff);
        }
      }
    }

    if (singFilletFaces.length < singTargetEdges.length) {
      return null;
    }

  return {
    baseFaces,
    faceSurfTypes,
    edgeOnBaseFace,
    exclFaceIdx,
    bridgeFaceIdx,
    singTargetEdges,
    bridgeRegEdges,
    regFilletedShape,
    singFilletFaces,
  };
}