/**
 * 3D 薄殼容錯強化隔離驗證測試（階段 2：薄凸緣吞沒 ＋ 銳角多瓣口袋 ＋ 體積水密防線）
 * File: FreeWebCad/src/workers/__tests__/thickSolidResilience.occt.test.ts
 *
 * 驗證項目：
 * 1. 防線一：攔截 MakeThickSolidByJoin 在銳角凹邊產生的「IsDone()=true 但體積異常膨脹／非有效實體」靜默損壞。
 * 2. 難題一：通用薄凸緣偵測（成對平行平面間距 d <= 2 * |thickness| + tol）並透過 BRepAlgoAPI_Defeaturing 自動抽離與復原。
 * 3. 難題二：四葉草銳角口袋（Ø56 + 4× Ø14）透過 Defeaturing + 2D 線框偏移 BRepOffsetAPI_MakeOffset_2 + 擠出聯集完成無自交薄殼。
 * 4. 完整 304-3-3 幾何驗收（含 Ø154×3mm 凸緣、四葉草通孔、R10 圓角、-3mm 薄殼與底部雙密封齒），對齊 304-3-3.stp 基準指標：
 *    solids === 1, bbox === 154 × 62 × 154 mm (±0.5 mm), volume ≈ 129,876.48 mm³ (<= 2%)。
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { loadRealOCCT } from './helpers/loadRealOCCT';
import { OCCTScope } from '../cad/OCCTScope';
import { makeThickSolid } from '../cad/operations/makeThickSolid';
import { buildSubShapeIndex, getSubShape } from '../cad/operations/tesselate';
import { computeSubShapeFingerprint } from '../cad/TNPEngine';
import { TopoSubShapeRef } from '../../types/tnp';
import {
  OpenCascadeInstance,
  TopoDS_Face,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Wire,
  TopoDS_Vertex,
} from '../../types/occ';
import { getOcctEnumToken, OcctEnumToken } from '../cad/occtCompat';

interface FaceWithTopology {
  face: TopoDS_Face;
  edges: TopoDS_Edge[];
  verts: TopoDS_Vertex[];
  area: number;
  centroid: [number, number, number];
}

function computeVolume(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const props = scope.track(new oc.GProp_GProps_1());
  try {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
  } catch {
    oc.BRepGProp.VolumeProperties_1(shape, props, false, false);
  }
  return props.Mass();
}

function computeFaceAreaAndCentroid(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
  scope: OCCTScope
): { area: number; centroid: [number, number, number] } {
  const props = scope.track(new oc.GProp_GProps_1());
  oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
  const cm = scope.track(props.CentreOfMass());
  return { area: props.Mass(), centroid: [cm.X(), cm.Y(), cm.Z()] };
}

function isShapeValid(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): boolean {
  const analyzer = scope.track(new oc.BRepCheck_Analyzer(shape, true));
  return analyzer.IsValid_2();
}

function countSolids(oc: OpenCascadeInstance, shape: TopoDS_Shape, scope: OCCTScope): number {
  const seen: TopoDS_Shape[] = [];
  const exp = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_SOLID, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (exp.More()) {
    const cur = scope.track(exp.Current());
    if (cur && !cur.IsNull() && !seen.some((s) => s.IsSame?.(cur))) {
      seen.push(cur);
    }
    exp.Next();
  }
  return seen.length;
}

function getPlaneEnumValue(oc: OpenCascadeInstance): OcctEnumToken | undefined {
  return getOcctEnumToken(oc.GeomAbs_SurfaceType?.GeomAbs_Plane);
}

function getBoundingBoxSpans(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): [number, number, number] {
  const bnd = scope.track(new oc.Bnd_Box_1());
  oc.BRepBndLib.Add(shape, bnd, false);
  const cMin = scope.track(bnd.CornerMin());
  const cMax = scope.track(bnd.CornerMax());
  return [cMax.X() - cMin.X(), cMax.Y() - cMin.Y(), cMax.Z() - cMin.Z()];
}

function collectFacesWithTopology(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  scope: OCCTScope
): FaceWithTopology[] {
  const result: FaceWithTopology[] = [];
  const expF = scope.track(
    new oc.TopExp_Explorer_2(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
  );
  while (expF.More()) {
    const rawF = scope.track(expF.Current());
    const f = scope.track(oc.TopoDS.Face_1(rawF));
    if (!result.some((item) => item.face.IsSame?.(f))) {
      const edges: TopoDS_Edge[] = [];
      const expE = scope.track(
        new oc.TopExp_Explorer_2(f, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (expE.More()) {
        const rawE = scope.track(expE.Current());
        edges.push(scope.track(oc.TopoDS.Edge_1(rawE)));
        expE.Next();
      }
      const verts: TopoDS_Vertex[] = [];
      const expV = scope.track(
        new oc.TopExp_Explorer_2(f, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (expV.More()) {
        const rawV = scope.track(expV.Current());
        verts.push(scope.track(oc.TopoDS.Vertex_1(rawV)));
        expV.Next();
      }
      const { area, centroid } = computeFaceAreaAndCentroid(oc, f, scope);
      result.push({ face: f, edges, verts, area, centroid });
    }
    expF.Next();
  }
  return result;
}

function matchFacesOnShape(
  oc: OpenCascadeInstance,
  targetShape: TopoDS_Shape,
  refFaces: TopoDS_Face[],
  scope: OCCTScope
): TopoDS_Face[] {
  const candidates = collectFacesWithTopology(oc, targetShape, scope);
  const matched: TopoDS_Face[] = [];
  const planeEnumVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);

  for (const rf of refFaces) {
    const rProps = computeFaceAreaAndCentroid(oc, rf, scope);
    const rSurf = scope.track(new oc.BRepAdaptor_Surface_2(rf, true));
    const rIsPlane = getOcctEnumToken(rSurf.GetType()) === planeEnumVal;
    let rDir: [number, number, number] | null = null;
    if (rIsPlane) {
      const rPln = scope.track(rSurf.Plane());
      const rAx = scope.track(rPln.Axis());
      const d = scope.track(rAx.Direction());
      rDir = [d.X(), d.Y(), d.Z()];
    }

    let best: TopoDS_Face | null = null;
    let bestDist = Infinity;
    for (const c of candidates) {
      if (rIsPlane && rDir) {
        const cSurf = scope.track(new oc.BRepAdaptor_Surface_2(c.face, true));
        if (getOcctEnumToken(cSurf.GetType()) !== planeEnumVal) continue;
        const cPln = scope.track(cSurf.Plane());
        const cAx = scope.track(cPln.Axis());
        const d = scope.track(cAx.Direction());
        const dot = Math.abs(d.X() * rDir[0] + d.Y() * rDir[1] + d.Z() * rDir[2]);
        if (dot < 0.999) continue;
        const planeDist = Math.abs(
          (c.centroid[0] - rProps.centroid[0]) * rDir[0] +
            (c.centroid[1] - rProps.centroid[1]) * rDir[1] +
            (c.centroid[2] - rProps.centroid[2]) * rDir[2]
        );
        if (planeDist > 0.05) continue;
      }
      const dist = Math.hypot(
        c.centroid[0] - rProps.centroid[0],
        c.centroid[1] - rProps.centroid[1],
        c.centroid[2] - rProps.centroid[2]
      );
      if (dist < bestDist) {
        bestDist = dist;
        best = c.face;
      }
    }
    if (best && !matched.some((m) => m.IsSame?.(best))) {
      matched.push(best);
    }
  }
  return matched;
}

/**
 * 防線一：安全執行 MakeThickSolidByJoin，若回傳無效實體或向內抽殼體積膨脹／異常則傳回 null
 */
function tryMakeThickSolidWithSanityCheck(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  effectiveOffset: number,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Shape | null {
  const origVol = computeVolume(oc, solid, scope);
  const allFaces = collectFacesWithTopology(oc, solid, scope);
  let totalKeptArea = 0;
  for (const item of allFaces) {
    if (!openFaces.some((of) => of.IsSame?.(item.face))) {
      totalKeptArea += item.area;
    }
  }

  const list = scope.track(new oc.TopTools_ListOfShape_1());
  for (const of of openFaces) list.Append_1(of);

  const mkShell = scope.track(
    new (oc.BRepOffsetAPI_MakeThickSolid ?? oc.BRepOffsetAPI_MakeThickSolid_1!)()
  );
  mkShell.MakeThickSolidByJoin(
    solid,
    list,
    effectiveOffset,
    tolerance,
    oc.BRepOffset_Mode.BRepOffset_Skin,
    false,
    false,
    oc.GeomAbs_JoinType.GeomAbs_Arc,
    false
  );
  if (!mkShell.IsDone()) return null;

  const sh = scope.track(mkShell.Shape());
  if (!sh || sh.IsNull()) return null;
  if (countSolids(oc, sh, scope) !== 1) return null;
  if (!isShapeValid(oc, sh, scope)) return null;

  const shVol = computeVolume(oc, sh, scope);
  if (shVol <= 1e-6) return null;
  if (effectiveOffset < 0) {
    if (shVol >= origVol) return null;
    if (totalKeptArea > 0 && shVol > totalKeptArea * Math.abs(effectiveOffset) * 2.5) {
      return null;
    }
  }

  const planeEnumVal = getPlaneEnumValue(oc);
  const resFaces = collectFacesWithTopology(oc, sh, scope);
  for (const openFace of openFaces) {
    const openSurf = scope.track(new oc.BRepAdaptor_Surface_2(openFace, true));
    if (getOcctEnumToken(openSurf.GetType()) !== planeEnumVal) continue;
    const openProps = computeFaceAreaAndCentroid(oc, openFace, scope);
    for (const rf of resFaces) {
      const rfSurf = scope.track(new oc.BRepAdaptor_Surface_2(rf.face, true));
      if (getOcctEnumToken(rfSurf.GetType()) !== planeEnumVal) continue;
      const dist = Math.hypot(
        rf.centroid[0] - openProps.centroid[0],
        rf.centroid[1] - openProps.centroid[1],
        rf.centroid[2] - openProps.centroid[2]
      );
      if (dist < 0.25 && rf.area >= openProps.area * 0.9) {
        return null;
      }
    }
  }

  scope.untrack(sh);
  return sh;
}

/**
 * 難題一：通用偵測並暫時抽離外部薄凸緣 (d <= 2 * |thickness| + tol)
 */
function pruneThinExternalFlanges(
  oc: OpenCascadeInstance,
  inputSolid: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  absThickness: number,
  scope: OCCTScope
): { coreSolid: TopoDS_Shape; flanges: TopoDS_Shape[] } {
  if (typeof oc.BRepAlgoAPI_Defeaturing !== 'function') {
    return { coreSolid: inputSolid, flanges: [] };
  }

  let current = inputSolid;
  const flanges: TopoDS_Shape[] = [];
  const planeEnumVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);

  for (let pass = 0; pass < 4; pass++) {
    const faceInfos = collectFacesWithTopology(oc, current, scope);
    const curOpen = matchFacesOnShape(oc, current, openFaces, scope);
    const curVol = computeVolume(oc, current, scope);

    const planars: Array<{
      idx: number;
      info: FaceWithTopology;
      normal: [number, number, number];
    }> = [];

    for (let i = 0; i < faceInfos.length; i++) {
      if (curOpen.some((of) => of.IsSame?.(faceInfos[i].face))) continue;
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(faceInfos[i].face, true));
      if (getOcctEnumToken(surf.GetType()) !== planeEnumVal) continue;
      const pln = scope.track(surf.Plane());
      const ax = scope.track(pln.Axis());
      const dir = scope.track(ax.Direction());
      planars.push({ idx: i, info: faceInfos[i], normal: [dir.X(), dir.Y(), dir.Z()] });
    }

    let prunedThisPass = false;
    for (let i = 0; i < planars.length && !prunedThisPass; i++) {
      for (let j = i + 1; j < planars.length && !prunedThisPass; j++) {
        const a = planars[i];
        const b = planars[j];
        const dot = Math.abs(
          a.normal[0] * b.normal[0] + a.normal[1] * b.normal[1] + a.normal[2] * b.normal[2]
        );
        if (dot < 0.999) continue;

        const sep = Math.abs(
          (b.info.centroid[0] - a.info.centroid[0]) * a.normal[0] +
            (b.info.centroid[1] - a.info.centroid[1]) * a.normal[1] +
            (b.info.centroid[2] - a.info.centroid[2]) * a.normal[2]
        );
        if (sep <= 1e-3 || sep > 2 * absThickness + 0.05) continue;

        const bridging: TopoDS_Face[] = [];
        for (let k = 0; k < faceInfos.length; k++) {
          if (k === a.idx || k === b.idx) continue;
          if (curOpen.some((of) => of.IsSame?.(faceInfos[k].face))) continue;
          const fk = faceInfos[k];
          const sharesA = fk.edges.some((e) => a.info.edges.some((ea) => ea.IsSame?.(e)));
          const sharesB = fk.edges.some((e) => b.info.edges.some((eb) => eb.IsSame?.(e)));
          const allVertsInAB =
            fk.verts.length > 0 &&
            fk.verts.every(
              (v) =>
                a.info.verts.some((va) => va.IsSame?.(v)) ||
                b.info.verts.some((vb) => vb.IsSame?.(v))
            );
          if (sharesA && sharesB && allVertsInAB) {
            bridging.push(fk.face);
          }
        }
        if (bridging.length === 0) continue;

        const df = scope.track(new oc.BRepAlgoAPI_Defeaturing());
        df.SetShape(current);
        df.AddFaceToRemove(a.info.face);
        df.AddFaceToRemove(b.info.face);
        for (const bf of bridging) df.AddFaceToRemove(bf);
        df.Build();
        if (!df.IsDone()) continue;

        const next = scope.track(df.Shape());
        const nextVol = computeVolume(oc, next, scope);
        if (nextVol > 1e-3 && nextVol < curVol - 1e-2 && isShapeValid(oc, next, scope)) {
          const mkCut = scope.track(new oc.BRepAlgoAPI_Cut_3(current, next));
          mkCut.Build();
          if (mkCut.IsDone()) {
            const flangePart = scope.track(mkCut.Shape());
            if (computeVolume(oc, flangePart, scope) > 1e-3) {
              scope.untrack(flangePart);
              scope.untrack(next);
              flanges.push(flangePart);
              current = next;
              prunedThisPass = true;
            }
          }
        }
      }
    }
    if (!prunedThisPass) break;
  }

  return { coreSolid: current, flanges };
}

function getTrueOutwardNormal(
  oc: OpenCascadeInstance,
  solidShape: TopoDS_Shape,
  planarFace: TopoDS_Face,
  scope: OCCTScope
): [number, number, number] {
  const surf = scope.track(new oc.BRepAdaptor_Surface_2(planarFace, true));
  const pln = scope.track(surf.Plane());
  const ax = scope.track(pln.Axis());
  const dir = scope.track(ax.Direction());
  const nx = dir.X();
  const ny = dir.Y();
  const nz = dir.Z();

  if (typeof oc.BRepClass3d_SolidClassifier_2 !== 'function' || !oc.TopAbs_State) {
    return [nx, ny, nz];
  }

  const { centroid } = computeFaceAreaAndCentroid(oc, planarFace, scope);
  const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(solidShape));
  const eps = 0.05;
  const probePt = scope.track(
    new oc.gp_Pnt_3(centroid[0] + nx * eps, centroid[1] + ny * eps, centroid[2] + nz * eps)
  );
  cls.Perform(probePt, 1e-5);
  return getOcctEnumToken(cls.State()) === getOcctEnumToken(oc.TopAbs_State.TopAbs_OUT) ? [nx, ny, nz] : [-nx, -ny, -nz];
}

/**
 * 難題二：凹陷口袋抽離 -> 核心外殼抽殼 -> 2D 線框外擴重建口袋壁
 */
function shellCoreWithPocketFallback(
  oc: OpenCascadeInstance,
  coreSolid: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  effectiveOffset: number,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Shape | null {
  const direct = tryMakeThickSolidWithSanityCheck(oc, coreSolid, openFaces, effectiveOffset, tolerance, scope);
  if (direct) return direct;

  if (
    typeof oc.BRepAlgoAPI_Defeaturing !== 'function' ||
    typeof oc.BRepOffsetAPI_MakeOffset_2 !== 'function'
  ) {
    return null;
  }

  const faceInfos = collectFacesWithTopology(oc, coreSolid, scope);
  const coreVol = computeVolume(oc, coreSolid, scope);
  const planeEnumVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_Plane);

  for (const candOpen of openFaces) {
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(candOpen, true));
    if (getOcctEnumToken(surf.GetType()) !== planeEnumVal) continue;

    const candInfo = faceInfos.find((fi) => fi.face.IsSame?.(candOpen));
    if (!candInfo) continue;

    const pocketFaces: TopoDS_Face[] = [candOpen];
    for (const fi of faceInfos) {
      if (fi.face.IsSame?.(candOpen)) continue;
      if (fi.edges.some((e) => candInfo.edges.some((ce) => ce.IsSame?.(e)))) {
        pocketFaces.push(fi.face);
      }
    }
    if (pocketFaces.length < 2) continue;

    const dfP = scope.track(new oc.BRepAlgoAPI_Defeaturing());
    dfP.SetShape(coreSolid);
    for (const pf of pocketFaces) dfP.AddFaceToRemove(pf);
    dfP.Build();
    if (!dfP.IsDone()) continue;

    const outerSolid = scope.track(dfP.Shape());
    const outerVol = computeVolume(oc, outerSolid, scope);
    if (outerVol <= coreVol + 1e-2 || !isShapeValid(oc, outerSolid, scope)) continue;

    const mkCutPocket = scope.track(new oc.BRepAlgoAPI_Cut_3(outerSolid, coreSolid));
    mkCutPocket.Build();
    if (!mkCutPocket.IsDone()) continue;
    const pocketSolid = scope.track(mkCutPocket.Shape());

    const remainingOpen = matchFacesOnShape(
      oc,
      outerSolid,
      openFaces.filter((of) => !of.IsSame?.(candOpen)),
      scope
    );
    const shelledOuter = tryMakeThickSolidWithSanityCheck(
      oc,
      outerSolid,
      remainingOpen,
      effectiveOffset,
      tolerance,
      scope
    );
    if (!shelledOuter) continue;
    scope.track(shelledOuter);

    const absT = Math.abs(effectiveOffset);
    const outNorm = getTrueOutwardNormal(oc, coreSolid, candOpen, scope);
    const origArea = candInfo.area;

    const bndP = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(pocketSolid, bndP, false);
    const pMin = scope.track(bndP.CornerMin());
    const pMax = scope.track(bndP.CornerMax());
    const pocketExtent = Math.hypot(pMax.X() - pMin.X(), pMax.Y() - pMin.Y(), pMax.Z() - pMin.Z());

    let bossFace: TopoDS_Face | null = null;
    for (const sign of [1, -1]) {
      const mkOff2d = scope.track(
        new oc.BRepOffsetAPI_MakeOffset_2(candOpen, oc.GeomAbs_JoinType.GeomAbs_Arc, false)
      );
      mkOff2d.Perform(sign * absT, 0.0);
      if (!mkOff2d.IsDone()) continue;
      const sh2d = scope.track(mkOff2d.Shape());
      const expW = scope.track(
        new oc.TopExp_Explorer_2(sh2d, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (expW.More()) {
        const rawW = scope.track(expW.Current());
        const w: TopoDS_Wire = scope.track(oc.TopoDS.Wire_1(rawW));
        const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(w, true));
        let fOff = scope.track(mkFace.Face());
        const fOffProps = computeFaceAreaAndCentroid(oc, fOff, scope);
        if (fOffProps.area > origArea + 1e-2) {
          const normalShift =
            (candInfo.centroid[0] - fOffProps.centroid[0]) * outNorm[0] +
            (candInfo.centroid[1] - fOffProps.centroid[1]) * outNorm[1] +
            (candInfo.centroid[2] - fOffProps.centroid[2]) * outNorm[2];
          if (Math.abs(normalShift) > 1e-4) {
            const fixVec = scope.track(
              new oc.gp_Vec_4(outNorm[0] * normalShift, outNorm[1] * normalShift, outNorm[2] * normalShift)
            );
            const fixTrsf = scope.track(new oc.gp_Trsf_1());
            fixTrsf.SetTranslation_1(fixVec);
            const mkFix = scope.track(new oc.BRepBuilderAPI_Transform_2(fOff, fixTrsf, true));
            fOff = scope.track(oc.TopoDS.Face_1(scope.track(mkFix.Shape())));
          }
          bossFace = fOff;
          break;
        }
        expW.Next();
      }
      if (bossFace) break;
    }
    if (!bossFace) continue;

    const extVec = scope.track(
      new oc.gp_Vec_4(outNorm[0] * pocketExtent, outNorm[1] * pocketExtent, outNorm[2] * pocketExtent)
    );
    const mkBoss = scope.track(new oc.BRepPrimAPI_MakePrism_1(bossFace, extVec, false, true));
    mkBoss.Build();
    if (!mkBoss.IsDone()) continue;
    const rawBoss = scope.track(mkBoss.Shape());

    const mkClip = scope.track(new oc.BRepAlgoAPI_Common_3(rawBoss, outerSolid));
    mkClip.Build();
    if (!mkClip.IsDone()) continue;
    const clippedBoss = scope.track(mkClip.Shape());

    const mkFuseBoss = scope.track(new oc.BRepAlgoAPI_Fuse_3(shelledOuter, clippedBoss));
    mkFuseBoss.Build();
    if (!mkFuseBoss.IsDone()) continue;
    const withBoss = scope.track(mkFuseBoss.Shape());

    // 建立上下兩端皆突出至少 1.0 mm 之貫穿切除工具體，避免與 Y=42 槽底面或頂面共面殘留 0 厚度薄膜
    const overshoot = Math.max(1.5, absT * 0.5);
    const backVec = scope.track(
      new oc.gp_Vec_4(-outNorm[0] * overshoot, -outNorm[1] * overshoot, -outNorm[2] * overshoot)
    );
    const backTrsf = scope.track(new oc.gp_Trsf_1());
    backTrsf.SetTranslation_1(backVec);
    const mkShift = scope.track(new oc.BRepBuilderAPI_Transform_2(candOpen, backTrsf, true));
    const shiftedOpenFace = scope.track(mkShift.Shape());

    const cutSpan = pocketExtent + overshoot * 2;
    const cutVec = scope.track(
      new oc.gp_Vec_4(outNorm[0] * cutSpan, outNorm[1] * cutSpan, outNorm[2] * cutSpan)
    );
    const mkThroughCutter = scope.track(
      new oc.BRepPrimAPI_MakePrism_1(shiftedOpenFace, cutVec, false, true)
    );
    mkThroughCutter.Build();
    if (!mkThroughCutter.IsDone()) continue;
    const throughCutter = scope.track(mkThroughCutter.Shape());

    const mkFinalCut = scope.track(new oc.BRepAlgoAPI_Cut_3(withBoss, throughCutter));
    mkFinalCut.Build();
    if (!mkFinalCut.IsDone()) continue;
    let combined: TopoDS_Shape = scope.track(mkFinalCut.Shape());
    if (typeof oc.ShapeUpgrade_UnifySameDomain_2 === 'function') {
      const unifyCut = scope.track(new oc.ShapeUpgrade_UnifySameDomain_2(combined, true, true, true));
      unifyCut.Build();
      const unifiedCut: TopoDS_Shape = unifyCut.Shape();
      combined = scope.track(unifiedCut);
    }

    if (isShapeValid(oc, combined, scope) && countSolids(oc, combined, scope) === 1) {
      scope.untrack(combined);
      return combined;
    }
  }
  return null;
}

function resilientShell(
  oc: OpenCascadeInstance,
  baseSolid: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  effectiveOffset: number,
  tolerance: number,
  scope: OCCTScope
): TopoDS_Shape {
  const fastResult = tryMakeThickSolidWithSanityCheck(
    oc,
    baseSolid,
    openFaces,
    effectiveOffset,
    tolerance,
    scope
  );
  if (fastResult) return fastResult;

  let working = baseSolid;
  if (typeof oc.ShapeUpgrade_UnifySameDomain_2 === 'function') {
    const unify0 = scope.track(new oc.ShapeUpgrade_UnifySameDomain_2(baseSolid, true, true, true));
    unify0.Build();
    working = scope.track(unify0.Shape());
  }
  const unifiedOpen = matchFacesOnShape(oc, working, openFaces, scope);

  const { coreSolid, flanges } = pruneThinExternalFlanges(
    oc,
    working,
    unifiedOpen,
    Math.abs(effectiveOffset),
    scope
  );
  for (const fl of flanges) scope.track(fl);
  if (coreSolid !== working) scope.track(coreSolid);

  const coreOpen = matchFacesOnShape(oc, coreSolid, unifiedOpen, scope);
  const res = shellCoreWithPocketFallback(oc, coreSolid, coreOpen, effectiveOffset, tolerance, scope);
  if (!res) {
    throw new Error('resilientShell failed to produce a valid shelled solid');
  }
  let fused: TopoDS_Shape = scope.track(res);

  for (const fl of flanges) {
    const mkFuse = scope.track(new oc.BRepAlgoAPI_Fuse_3(fused, fl));
    mkFuse.Build();
    if (mkFuse.IsDone()) {
      const nextShape: TopoDS_Shape = mkFuse.Shape();
      fused = scope.track(nextShape);
    }
  }

  if (typeof oc.ShapeUpgrade_UnifySameDomain_2 === 'function') {
    const unifyFinal = scope.track(new oc.ShapeUpgrade_UnifySameDomain_2(fused, true, true, true));
    unifyFinal.Build();
    const unifiedShape: TopoDS_Shape = unifyFinal.Shape();
    fused = scope.track(unifiedShape);
  }

  scope.untrack(fused);
  return fused;
}

function build304PreShellSolid(
  oc: OpenCascadeInstance,
  opts: { withFlange: boolean; withEars: boolean; withFillet: boolean },
  scope: OCCTScope
): TopoDS_Shape {
  const pts: Array<[number, number]> = opts.withFlange
    ? [
        [0, 0],
        [70, 0],
        [68.1612903225806, 19],
        [77, 19],
        [77, 22],
        [67.8709677419355, 22],
        [64, 62],
        [0, 62],
      ]
    : [
        [0, 0],
        [70, 0],
        [64, 62],
        [0, 62],
      ];

  const mkWire = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    const p1 = scope.track(new oc.gp_Pnt_3(x1, y1, 0));
    const p2 = scope.track(new oc.gp_Pnt_3(x2, y2, 0));
    const mkE = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
    mkWire.Add_1(scope.track(mkE.Edge()));
  }
  const mkF = scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkWire.Wire()), true));
  const ax = scope.track(
    new oc.gp_Ax1_2(
      scope.track(new oc.gp_Pnt_3(0, 0, 0)),
      scope.track(new oc.gp_Dir_4(0, 1, 0))
    )
  );
  const mkRev = scope.track(new oc.BRepPrimAPI_MakeRevol_2(scope.track(mkF.Face()), ax, true));
  mkRev.Build();
  let solid = scope.track(mkRev.Shape());

  const cutCircle = (cx: number, cz: number, r: number) => {
    const axC = scope.track(
      new oc.gp_Ax2_3(
        scope.track(new oc.gp_Pnt_3(cx, 62, cz)),
        scope.track(new oc.gp_Dir_4(0, 1, 0))
      )
    );
    const circ = scope.track(new oc.gp_Circ_2(axC, r));
    const edge = scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_8(circ)).Edge());
    const mkW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
    mkW.Add_1(edge);
    const wire = scope.track(mkW.Wire());
    const face = scope.track(scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true)).Face());
    const vec = scope.track(new oc.gp_Vec_4(0, -20, 0));
    const prism = scope.track(scope.track(new oc.BRepPrimAPI_MakePrism_1(face, vec, false, true)).Shape());
    const mkCut = scope.track(new oc.BRepAlgoAPI_Cut_3(solid, prism));
    mkCut.Build();
    solid = scope.track(mkCut.Shape());
  };

  cutCircle(0, 0, 28);
  if (opts.withEars) {
    for (const [cx, cz] of [
      [-28, 0],
      [28, 0],
      [0, -28],
      [0, 28],
    ]) {
      cutCircle(cx, cz, 7);
    }
  }

  if (opts.withFillet) {
    const mkFil = scope.track(new oc.BRepFilletAPI_MakeFillet(solid, oc.ChFi3d_FilletShape.ChFi3d_Rational));
    const expE = scope.track(
      new oc.TopExp_Explorer_2(solid, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
    );
    while (expE.More()) {
      const edge = scope.track(oc.TopoDS.Edge_1(scope.track(expE.Current())));
      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      const cm = scope.track(props.CentreOfMass());
      if (Math.abs(props.Mass() - 2 * Math.PI * 64) < 1 && Math.abs(cm.Y() - 62) < 0.1) {
        mkFil.Add_2(10, edge);
        break;
      }
      expE.Next();
    }
    mkFil.Build();
    solid = scope.track(mkFil.Shape());
  }

  scope.untrack(solid);
  return solid;
}

function find304OpeningFaces(
  oc: OpenCascadeInstance,
  solid: TopoDS_Shape,
  scope: OCCTScope
): TopoDS_Face[] {
  const found: TopoDS_Face[] = [];
  for (const item of collectFacesWithTopology(oc, solid, scope)) {
    if (
      (Math.abs(item.centroid[1] - 0) < 0.1 && item.area > 10000) ||
      (Math.abs(item.centroid[1] - 42) < 0.1 && item.area > 1000)
    ) {
      found.push(item.face);
    }
  }
  return found;
}

describe('ThickSolid Resilience Isolation Suite (Stage 2: 304-3-3 Thin Flange & Cloverleaf)', () => {
  let oc: OpenCascadeInstance;

  beforeAll(async () => {
    oc = await loadRealOCCT();
  }, 120000);

  it('防線一：攔截四葉草銳角交線下 MakeThickSolidByJoin 靜默產生之體積膨脹/無效殼體', () => {
    const scope = new OCCTScope();
    try {
      const solidNoFlange = scope.track(
        build304PreShellSolid(oc, { withFlange: false, withEars: true, withFillet: false }, scope)
      );
      const openFaces = find304OpeningFaces(oc, solidNoFlange, scope);
      expect(openFaces.length).toBe(2);

      // 直接呼叫原始 MakeThickSolidByJoin 會回傳損壞殼體 (vol≈576530, isValid=false)
      // 經由防線一健檢應回傳 null 並觸發容錯，不可靜默放行
      const guarded = tryMakeThickSolidWithSanityCheck(oc, solidNoFlange, openFaces, -3.0, 1e-3, scope);
      expect(guarded).toBeNull();
    } finally {
      scope.dispose();
    }
  });

  it('難題一：純薄凸緣件 (Ø154×3mm 凸緣, 無四耳) 經 Thin-Flange Pruning 成功向內抽殼 -3 mm', () => {
    const scope = new OCCTScope();
    try {
      const solidWithFlange = scope.track(
        build304PreShellSolid(oc, { withFlange: true, withEars: false, withFillet: true }, scope)
      );
      const openFaces = find304OpeningFaces(oc, solidWithFlange, scope);
      expect(openFaces.length).toBe(2);

      const shelled = scope.track(resilientShell(oc, solidWithFlange, openFaces, -3.0, 1e-3, scope));
      expect(countSolids(oc, shelled, scope)).toBe(1);
      expect(isShapeValid(oc, shelled, scope)).toBe(true);

      const spans = getBoundingBoxSpans(oc, shelled, scope);
      expect(spans[0]).toBeCloseTo(154.0, 0);
      expect(spans[1]).toBeCloseTo(62.0, 0);
      expect(spans[2]).toBeCloseTo(154.0, 0);

      const vol = computeVolume(oc, shelled, scope);
      expect(vol).toBeGreaterThan(115_000);
      expect(vol).toBeLessThan(130_000);
    } finally {
      scope.dispose();
    }
  });

  it('難題二＋完整 304-3-3：含薄凸緣＋四葉草孔＋R10 執行 -3mm 薄殼與雙密封齒旋轉，精確對齊 304-3-3.stp', () => {
    const scope = new OCCTScope();
    try {
      const fullPreShell = scope.track(
        build304PreShellSolid(oc, { withFlange: true, withEars: true, withFillet: true }, scope)
      );
      const openFaces = find304OpeningFaces(oc, fullPreShell, scope);
      expect(openFaces.length).toBe(2);

      const shelled = scope.track(resilientShell(oc, fullPreShell, openFaces, -3.0, 1e-3, scope));
      expect(countSolids(oc, shelled, scope)).toBe(1);
      expect(isShapeValid(oc, shelled, scope)).toBe(true);

      const shellSpans = getBoundingBoxSpans(oc, shelled, scope);
      expect(Math.abs(shellSpans[0] - 154.0)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(shellSpans[1] - 62.0)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(shellSpans[2] - 154.0)).toBeLessThanOrEqual(0.5);

      // 加上草圖 4 雙密封齒旋轉 360°
      // 先以 0.5 mm 安全內縮埋入 3 mm 實心壁 (66.99..70.0) 避免 BRepAlgoAPI_Fuse 共錐面 0 厚度切觸退化
      const toothPts: Array<[number, number]> = [
        [70, 0],
        [73, 3],
        [69.6220861991908, 3.90510927502878],
        [72.7678809285388, 7.05090400437681],
        [69.2258064516129, 8],
        [68.7, 8],
        [69.5, 0],
      ];
      const mkW = scope.track(new oc.BRepBuilderAPI_MakeWire_1());
      for (let i = 0; i < toothPts.length; i++) {
        const [x1, y1] = toothPts[i];
        const [x2, y2] = toothPts[(i + 1) % toothPts.length];
        const p1 = scope.track(new oc.gp_Pnt_3(x1, y1, 0));
        const p2 = scope.track(new oc.gp_Pnt_3(x2, y2, 0));
        mkW.Add_1(scope.track(scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2)).Edge()));
      }
      const toothFace = scope.track(
        scope.track(new oc.BRepBuilderAPI_MakeFace_15(scope.track(mkW.Wire()), true)).Face()
      );
      const axY = scope.track(
        new oc.gp_Ax1_2(
          scope.track(new oc.gp_Pnt_3(0, 0, 0)),
          scope.track(new oc.gp_Dir_4(0, 1, 0))
        )
      );
      const toothSolid = scope.track(
        scope.track(new oc.BRepPrimAPI_MakeRevol_2(toothFace, axY, true)).Shape()
      );
      const mkFuseTeeth = scope.track(new oc.BRepAlgoAPI_Fuse_3(shelled, toothSolid));
      mkFuseTeeth.Build();
      expect(mkFuseTeeth.IsDone()).toBe(true);
      let finalSolid: TopoDS_Shape = scope.track(mkFuseTeeth.Shape());
      if (typeof oc.ShapeUpgrade_UnifySameDomain_2 === 'function') {
        const unifyTeeth = scope.track(new oc.ShapeUpgrade_UnifySameDomain_2(finalSolid, true, true, false));
        unifyTeeth.Build();
        const unifiedFinal: TopoDS_Shape = unifyTeeth.Shape();
        finalSolid = scope.track(unifiedFinal);
      }

      expect(countSolids(oc, finalSolid, scope)).toBe(1);
      expect(isShapeValid(oc, finalSolid, scope)).toBe(true);

      // 硬斷言：最終總面數精準對齊 304-3-3.stp (faces === 32, planes === 6)，且 Y=42 僅有 1 個帶內孔環狀平面 (2 wires)、中心 (0,42,0) 為外部通孔無薄膜
      const finalFaces = collectFacesWithTopology(oc, finalSolid, scope);
      const planeVal = getPlaneEnumValue(oc);
      const planarFaces = finalFaces.filter((fi) => {
        const surf = scope.track(new oc.BRepAdaptor_Surface_2(fi.face, true));
        return getOcctEnumToken(surf.GetType()) === planeVal;
      });
      expect(finalFaces.length).toBe(32);
      expect(planarFaces.length).toBe(6);

      const y42Planes = planarFaces.filter((fi) => Math.abs(fi.centroid[1] - 42.0) < 0.2);
      expect(y42Planes.length).toBe(1);
      expect(y42Planes[0].area).toBeLessThan(1500); // 3mm 環形壁底緣面積 ~1190 mm² (非 2787 mm² 實心封膜)
      let y42WireCount = 0;
      const expY42W = scope.track(
        new oc.TopExp_Explorer_2(y42Planes[0].face, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)
      );
      while (expY42W.More()) {
        y42WireCount++;
        expY42W.Next();
      }
      expect(y42WireCount).toBe(2);

      if (typeof oc.BRepClass3d_SolidClassifier_2 === 'function' && oc.TopAbs_State) {
        const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(finalSolid));
        const centerHolePt = scope.track(new oc.gp_Pnt_3(0, 42, 0));
        cls.Perform(centerHolePt, 1e-4);
        expect(getOcctEnumToken(cls.State())).toBe(getOcctEnumToken(oc.TopAbs_State.TopAbs_OUT));
      }

      const finalSpans = getBoundingBoxSpans(oc, finalSolid, scope);
      expect(Math.abs(finalSpans[0] - 154.0)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(finalSpans[1] - 62.0)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(finalSpans[2] - 154.0)).toBeLessThanOrEqual(0.5);

      // 對齊 304-3-3.stp 基準體積 129,876.48 mm³ (誤差 <= 2%)
      const finalVol = computeVolume(oc, finalSolid, scope);
      const truthVol = 129876.48074463285;
      const relErr = Math.abs(finalVol - truthVol) / truthVol;
      expect(relErr).toBeLessThanOrEqual(0.02);
    } finally {
      scope.dispose();
    }
  });

  it('階段 3 整合驗證：正式函式 makeThickSolid(oc, params, scope) 直接對完整 304-3-3 實體執行 3mm 雙開口薄殼成功', () => {
    const scope = new OCCTScope();
    try {
      const fullPreShell = scope.track(
        build304PreShellSolid(oc, { withFlange: true, withEars: true, withFillet: true }, scope)
      );
      const index = buildSubShapeIndex(oc, fullPreShell, scope);
      const openingRefs: TopoSubShapeRef[] = [];
      for (let i = 0; i < index.faces.length; i++) {
        const faceShape = getSubShape(oc, index, 'FACE', i);
        if (!faceShape) continue;
        const face = oc.TopoDS.Face_1(faceShape);
        const { centroid } = computeFaceAreaAndCentroid(oc, face, scope);
        const isBottom = Math.abs(centroid[1]) < 0.1;
        const isPocketFloor = Math.abs(centroid[1] - 42) < 0.1;
        if (isBottom || isPocketFloor) {
          const fp = computeSubShapeFingerprint(oc, faceShape, 'FACE', scope);
          openingRefs.push({
            persistentId: `test:face:${i}`,
            sourceFeatureId: 'pre-shell',
            subType: 'FACE',
            localIndex: i,
            fingerprint: fp,
          });
        }
      }
      expect(openingRefs.length).toBeGreaterThanOrEqual(2);

      const shelled = scope.track(
        makeThickSolid(
          oc,
          {
            baseShape: fullPreShell,
            thickness: 3,
            openingFaces: openingRefs,
            isOutward: false,
          },
          scope
        )
      );
      expect(countSolids(oc, shelled, scope)).toBe(1);
      expect(isShapeValid(oc, shelled, scope)).toBe(true);

      const shellSpans = getBoundingBoxSpans(oc, shelled, scope);
      expect(Math.abs(shellSpans[0] - 154.0)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(shellSpans[1] - 62.0)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(shellSpans[2] - 154.0)).toBeLessThanOrEqual(0.5);

      const shelledVol = computeVolume(oc, shelled, scope);
      expect(shelledVol).toBeGreaterThan(118_000);
      expect(shelledVol).toBeLessThan(128_000);

      // 驗證 makeThickSolid 產出之平面數為 6 (無 Y=42 殘留 0 厚度薄膜)，且中心點 (0,42,0) 完全貫通
      const shelledFaces = collectFacesWithTopology(oc, shelled, scope);
      const planeVal = getPlaneEnumValue(oc);
      const planarFaces = shelledFaces.filter((fi) => {
        const surf = scope.track(new oc.BRepAdaptor_Surface_2(fi.face, true));
        return getOcctEnumToken(surf.GetType()) === planeVal;
      });
      expect(planarFaces.length).toBe(6);
      const y42Planes = planarFaces.filter((fi) => Math.abs(fi.centroid[1] - 42.0) < 0.2);
      expect(y42Planes.length).toBe(1);
      expect(y42Planes[0].area).toBeLessThan(1500);
      if (typeof oc.BRepClass3d_SolidClassifier_2 === 'function' && oc.TopAbs_State) {
        const cls = scope.track(new oc.BRepClass3d_SolidClassifier_2(shelled));
        cls.Perform(scope.track(new oc.gp_Pnt_3(0, 42, 0)), 1e-4);
        expect(getOcctEnumToken(cls.State())).toBe(getOcctEnumToken(oc.TopAbs_State.TopAbs_OUT));
      }
    } finally {
      scope.dispose();
    }
  });
});
