/**
 * 薄殼薄邊法蘭修剪與口袋退路求解
 * File: FreeWebCad/src/workers/cad/operations/thickSolid/thickSolidPocketAndFlangeFallback.ts
 */


import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Face,
  TopoDS_Wire,
} from '../../../../types/occ';
import { OCCTScope } from '../../OCCTScope';
import {
  createConfiguredBooleanOp,
  unifySameDomain,
} from '../booleanOps';
import {
  type FaceTopologyInfo,
  type ShellExecutionBudget,
  computeShapeVolume,
  computeFaceAreaAndCentroid,
  isShapeValid,
  countUniqueSolids,
  collectFacesWithTopology,
  getPlaneEnumValue,
  matchFacesOnShape,
  isBudgetExhausted,
  tryMakeThickSolidWithSanityCheck,
  verifyDefeaturedIntermediateSolid,
  verifyFallbackShellGeometry,
} from './thickSolidGeometryCheck';

export interface PruneFlangesResult {
  coreSolid: TopoDS_Shape;
  flanges: TopoDS_Shape[];
  hasDefeaturedPrune: boolean;
  flangeExtractionValid: boolean;
}

/**
 * 偵測並透過 BRepAlgoAPI_Defeaturing 暫時抽離厚度 <= 2 * |thickness| 之外部薄凸緣
 * （支援平行平面薄凸緣與同心環面薄曲臂）
 */
export function pruneThinExternalFlanges(
  oc: OpenCascadeInstance,
  inputSolid: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  absThickness: number,
  scope: OCCTScope,
  budget?: ShellExecutionBudget
): PruneFlangesResult {
  if (typeof oc.BRepAlgoAPI_Defeaturing !== 'function' || isBudgetExhausted(budget)) {
    return {
      coreSolid: inputSolid,
      flanges: [],
      hasDefeaturedPrune: false,
      flangeExtractionValid: true,
    };
  }

  let current = inputSolid;
  const flanges: TopoDS_Shape[] = [];
  let hasDefeaturedPrune = false;
  let flangeExtractionValid = true;
  const planeEnumVal = getPlaneEnumValue(oc);
  const torusEnumVal = oc.GeomAbs_SurfaceType?.GeomAbs_Torus?.value;

  const tryDefeatureCandidate = (
    facesToRemove: TopoDS_Face[],
    curVol: number
  ): boolean => {
    if (!oc.BRepAlgoAPI_Defeaturing || isBudgetExhausted(budget)) return false;

    const runDefeatureOnShape = (
      targetShape: TopoDS_Shape,
      targetFaces: TopoDS_Face[]
    ): TopoDS_Shape | null => {
      if (!oc.BRepAlgoAPI_Defeaturing || isBudgetExhausted(budget)) return null;
      const df = scope.track(new oc.BRepAlgoAPI_Defeaturing());
      df.SetShape(targetShape);
      for (const rf of targetFaces) df.AddFaceToRemove(rf);
      df.Build();
      if (!df.IsDone()) return null;
      return scope.track(df.Shape());
    };

    let sourceForCut = current;
    let effectiveTargets = facesToRemove;
    let next = runDefeatureOnShape(current, facesToRemove);

    // 部分單次完整重算產生之未網格化 B-Rep 在 Defeaturing 時需先補齊邊線/曲面三角網格快取方可收斂
    if (
      !next &&
      !isBudgetExhausted(budget) &&
      typeof oc.BRepBuilderAPI_Copy_2 === 'function' &&
      typeof oc.BRepMesh_IncrementalMesh_2 === 'function'
    ) {
      const copier = scope.track(new oc.BRepBuilderAPI_Copy_2(current, true, false));
      if (copier.IsDone()) {
        const meshed = scope.track(copier.Shape());
        scope.track(new oc.BRepMesh_IncrementalMesh_2(meshed, 0.2, false, 0.5, false));
        const matchedFaces = matchFacesOnShape(oc, meshed, facesToRemove, scope);
        if (matchedFaces.length === facesToRemove.length) {
          const retried = runDefeatureOnShape(meshed, matchedFaces);
          if (retried) {
            sourceForCut = meshed;
            effectiveTargets = matchedFaces;
            next = retried;
          }
        }
      }
    }

    if (!next) return false;

    const sourceFaces = collectFacesWithTopology(oc, sourceForCut, scope);
    const protectedFaces = sourceFaces
      .map((fi) => fi.face)
      .filter((f) => !effectiveTargets.some((tf) => tf.IsSame?.(f)));
    const gateA = verifyDefeaturedIntermediateSolid(
      oc,
      sourceForCut,
      next,
      effectiveTargets,
      protectedFaces,
      scope
    );
    if (!gateA.ok) {
      return false;
    }

    const nextVol = gateA.defeaturedVolume;
    if (
      nextVol > 1e-3 &&
      nextVol < curVol - 1e-2 &&
      gateA.defeaturedSolidCount === 1
    ) {
      const expectedRemoved = curVol - nextVol;
      let extractedValid = false;
      if (!isBudgetExhausted(budget)) {
        const mkCut = createConfiguredBooleanOp(oc, 'CUT', sourceForCut, next, undefined, scope);
        if (mkCut.IsDone()) {
          const flangePart = scope.track(mkCut.Shape());
          const flangeVol = computeShapeVolume(oc, flangePart, scope);
          const volTol = Math.max(50, expectedRemoved * 0.15);
          if (
            flangeVol > 1e-3 &&
            Math.abs(flangeVol - expectedRemoved) <= volTol &&
            isShapeValid(oc, flangePart, scope)
          ) {
            flanges.push(flangePart);
            extractedValid = true;
          }
        }
      }
      if (!extractedValid) {
        // 當共面皮膚導致 Cut(current, next) 失真時，仍保留有效 coreSolid 以利內腔差集路徑接手
        flangeExtractionValid = false;
      }
      current = next;
      hasDefeaturedPrune = true;
      return true;
    }
    return false;
  };

  for (let pass = 0; pass < 4; pass++) {
    if (isBudgetExhausted(budget)) break;
    const faceInfos = collectFacesWithTopology(oc, current, scope);
    const curOpen = matchFacesOnShape(oc, current, openFaces, scope);
    const curVol = computeShapeVolume(oc, current, scope);

    const planars: Array<{
      idx: number;
      info: FaceTopologyInfo;
      normal: [number, number, number];
      outwardNormal: [number, number, number];
    }> = [];
    const toruses: Array<{
      idx: number;
      info: FaceTopologyInfo;
      majorR: number;
      minorR: number;
      loc: [number, number, number];
      axis: [number, number, number];
    }> = [];

    const revRaw = oc.TopAbs_Orientation?.TopAbs_REVERSED as unknown;
    const revVal =
      typeof revRaw === 'number'
        ? revRaw
        : typeof revRaw === 'object' && revRaw !== null && 'value' in revRaw
          ? (revRaw as { value: number }).value
          : 1;

    for (let i = 0; i < faceInfos.length; i++) {
      if (curOpen.some((of) => of.IsSame?.(faceInfos[i].face))) continue;
      const surf = scope.track(new oc.BRepAdaptor_Surface_2(faceInfos[i].face, true));
      const sType = surf.GetType().value;
      if (sType === planeEnumVal) {
        const pln = scope.track(surf.Plane());
        const ax = scope.track(pln.Axis());
        const dir = scope.track(ax.Direction());
        const oriRaw = faceInfos[i].face.Orientation_1?.() as unknown;
        const oriVal =
          typeof oriRaw === 'number'
            ? oriRaw
            : typeof oriRaw === 'object' && oriRaw !== null && 'value' in oriRaw
              ? (oriRaw as { value: number }).value
              : 0;
        const oriSign = (oriVal === revVal ? -1 : 1) * (curVol < 0 ? -1 : 1);
        const nx = dir.X();
        const ny = dir.Y();
        const nz = dir.Z();
        let outNx = nx * oriSign;
        let outNy = ny * oriSign;
        let outNz = nz * oriSign;
        if (
          typeof oc.BRepGProp_Face_2 === 'function' &&
          typeof oc.gp_Pnt_1 === 'function' &&
          typeof oc.gp_Vec_1 === 'function'
        ) {
          const bf = scope.track(new oc.BRepGProp_Face_2(faceInfos[i].face, false));
          const uMid =
            typeof surf.FirstUParameter === 'function' && typeof surf.LastUParameter === 'function'
              ? 0.5 * (surf.FirstUParameter() + surf.LastUParameter())
              : 0;
          const vMid =
            typeof surf.FirstVParameter === 'function' && typeof surf.LastVParameter === 'function'
              ? 0.5 * (surf.FirstVParameter() + surf.LastVParameter())
              : 0;
          const pt = scope.track(new oc.gp_Pnt_1());
          const vn = scope.track(new oc.gp_Vec_1());
          bf.Normal(uMid, vMid, pt, vn);
          const vLen = Math.hypot(vn.X(), vn.Y(), vn.Z());
          if (vLen > 1e-9) {
            const volSign = curVol < 0 ? -1 : 1;
            outNx = (vn.X() / vLen) * volSign;
            outNy = (vn.Y() / vLen) * volSign;
            outNz = (vn.Z() / vLen) * volSign;
          }
        }
        planars.push({
          idx: i,
          info: faceInfos[i],
          normal: [nx, ny, nz],
          outwardNormal: [outNx, outNy, outNz],
        });
      } else if (torusEnumVal !== undefined && sType === torusEnumVal && surf.Torus) {
        const tor = scope.track(surf.Torus());
        const ax = scope.track(tor.Axis());
        const loc = scope.track(ax.Location());
        const dir = scope.track(ax.Direction());
        toruses.push({
          idx: i,
          info: faceInfos[i],
          majorR: tor.MajorRadius(),
          minorR: tor.MinorRadius(),
          loc: [loc.X(), loc.Y(), loc.Z()],
          axis: [dir.X(), dir.Y(), dir.Z()],
        });
      }
    }

    const findBridgingFaces = (
      aIdx: number,
      bIdx: number,
      aInfo: FaceTopologyInfo,
      bInfo: FaceTopologyInfo
    ): TopoDS_Face[] => {
      const bridging: TopoDS_Face[] = [];
      for (let k = 0; k < faceInfos.length; k++) {
        if (k === aIdx || k === bIdx) continue;
        if (curOpen.some((of) => of.IsSame?.(faceInfos[k].face))) continue;
        const fk = faceInfos[k];
        const sharesA = fk.edges.some((e) => aInfo.edges.some((ea) => ea.IsSame?.(e)));
        const sharesB = fk.edges.some((e) => bInfo.edges.some((eb) => eb.IsSame?.(e)));
        const allVertsInAB =
          fk.verts.length > 0 &&
          fk.verts.every(
            (v) =>
              aInfo.verts.some((va) => va.IsSame?.(v)) ||
              bInfo.verts.some((vb) => vb.IsSame?.(v))
          );
        if (sharesA && sharesB && allVertsInAB) {
          bridging.push(fk.face);
        }
      }
      return bridging;
    };

    let prunedThisPass = false;
    for (let i = 0; i < planars.length && !prunedThisPass && !isBudgetExhausted(budget); i++) {
      for (let j = i + 1; j < planars.length && !prunedThisPass && !isBudgetExhausted(budget); j++) {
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

        // 必須為雙側外法向相反且背對背夾住實心薄壁（排除同向階梯面與面向空氣之凹槽）
        const outDot =
          a.outwardNormal[0] * b.outwardNormal[0] +
          a.outwardNormal[1] * b.outwardNormal[1] +
          a.outwardNormal[2] * b.outwardNormal[2];
        if (outDot > -0.99) continue;

        const signedSepFromA =
          (b.info.centroid[0] - a.info.centroid[0]) * a.outwardNormal[0] +
          (b.info.centroid[1] - a.info.centroid[1]) * a.outwardNormal[1] +
          (b.info.centroid[2] - a.info.centroid[2]) * a.outwardNormal[2];
        if (signedSepFromA >= -1e-3) continue;

        const bridging = findBridgingFaces(a.idx, b.idx, a.info, b.info);
        if (bridging.length === 0) continue;

        if (tryDefeatureCandidate([a.info.face, b.info.face, ...bridging], curVol)) {
          prunedThisPass = true;
        }
      }
    }

    for (let i = 0; i < toruses.length && !prunedThisPass && !isBudgetExhausted(budget); i++) {
      for (let j = i + 1; j < toruses.length && !prunedThisPass && !isBudgetExhausted(budget); j++) {
        const a = toruses[i];
        const b = toruses[j];
        if (Math.abs(a.majorR - b.majorR) > 0.1) continue;
        const axisDot = Math.abs(
          a.axis[0] * b.axis[0] + a.axis[1] * b.axis[1] + a.axis[2] * b.axis[2]
        );
        if (axisDot < 0.999) continue;
        const centerDist = Math.hypot(
          a.loc[0] - b.loc[0],
          a.loc[1] - b.loc[1],
          a.loc[2] - b.loc[2]
        );
        if (centerDist > 0.1) continue;

        const radialSep = Math.abs(a.minorR - b.minorR);
        if (radialSep <= 1e-3 || radialSep > 2 * absThickness + 0.05) continue;

        const bridging = findBridgingFaces(a.idx, b.idx, a.info, b.info);
        if (bridging.length === 0) continue;

        // 優先移除較小面積（僅位於薄凸緣側）之環面與橋接側壁，保留共用於母體頂蓋之大環面
        const [smaller, larger] = a.info.area <= b.info.area ? [a, b] : [b, a];
        if (
          tryDefeatureCandidate([smaller.info.face, ...bridging], curVol) ||
          tryDefeatureCandidate([larger.info.face, ...bridging], curVol) ||
          tryDefeatureCandidate([a.info.face, b.info.face, ...bridging], curVol)
        ) {
          prunedThisPass = true;
        }
      }
    }

    if (!prunedThisPass) break;
  }

  return { coreSolid: current, flanges, hasDefeaturedPrune, flangeExtractionValid };
}

export function getTrueOutwardNormal(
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
  const probePt = scope.track(
    new oc.gp_Pnt_3(centroid[0] + nx * 0.05, centroid[1] + ny * 0.05, centroid[2] + nz * 0.05)
  );
  cls.Perform(probePt, 1e-5);
  return cls.State().value === oc.TopAbs_State.TopAbs_OUT.value ? [nx, ny, nz] : [-nx, -ny, -nz];
}

/**
 * 凹陷口袋容錯管線：Defeaturing 抽離口袋 -> 核心抽殼 -> 2D 線框外擴重建口袋壁
 */
export function shellCoreWithPocketFallback(
  oc: OpenCascadeInstance,
  coreSolid: TopoDS_Shape,
  openFaces: TopoDS_Face[],
  effectiveOffset: number,
  closingTolerance: number,
  scope: OCCTScope,
  joinTypesOverride?: ReadonlyArray<OpenCascadeInstance['GeomAbs_JoinType']['GeomAbs_Arc']>,
  budget?: ShellExecutionBudget
): TopoDS_Shape | null {
  if (isBudgetExhausted(budget)) {
    return null;
  }

  const direct = tryMakeThickSolidWithSanityCheck(
    oc,
    coreSolid,
    openFaces,
    effectiveOffset,
    closingTolerance,
    scope,
    joinTypesOverride,
    budget
  );
  if (direct) return direct;

  if (
    isBudgetExhausted(budget) ||
    effectiveOffset >= 0 ||
    typeof oc.BRepAlgoAPI_Defeaturing !== 'function' ||
    typeof oc.BRepOffsetAPI_MakeOffset_2 !== 'function'
  ) {
    return null;
  }

  const faceInfos = collectFacesWithTopology(oc, coreSolid, scope);
  const coreVol = computeShapeVolume(oc, coreSolid, scope);
  const planeEnumVal = getPlaneEnumValue(oc);

  for (const candOpen of openFaces) {
    if (isBudgetExhausted(budget)) {
      return null;
    }
    const surf = scope.track(new oc.BRepAdaptor_Surface_2(candOpen, true));
    if (surf.GetType().value !== planeEnumVal) continue;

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

    if (isBudgetExhausted(budget)) return null;
    const dfP = scope.track(new oc.BRepAlgoAPI_Defeaturing());
    dfP.SetShape(coreSolid);
    for (const pf of pocketFaces) dfP.AddFaceToRemove(pf);
    dfP.Build();
    if (!dfP.IsDone()) continue;

    const outerSolid = scope.track(dfP.Shape());
    const pocketProtectedFaces = faceInfos
      .map((fi) => fi.face)
      .filter((f) => !pocketFaces.some((pf) => pf.IsSame?.(f)));
    const pocketGateA = verifyDefeaturedIntermediateSolid(
      oc,
      coreSolid,
      outerSolid,
      pocketFaces,
      pocketProtectedFaces,
      scope
    );
    if (!pocketGateA.ok || pocketGateA.defeaturedVolume <= coreVol + 1e-2) {
      continue;
    }

    if (isBudgetExhausted(budget)) return null;
    const mkCutPocket = createConfiguredBooleanOp(oc, 'CUT', outerSolid, coreSolid, undefined, scope);
    if (!mkCutPocket.IsDone()) continue;
    const pocketSolid = scope.track(mkCutPocket.Shape());

    const remainingOpen = matchFacesOnShape(
      oc,
      outerSolid,
      openFaces.filter((of) => !of.IsSame?.(candOpen)),
      scope
    );
    if (isBudgetExhausted(budget)) return null;
    const shelledOuterRaw = tryMakeThickSolidWithSanityCheck(
      oc,
      outerSolid,
      remainingOpen,
      effectiveOffset,
      closingTolerance,
      scope,
      undefined,
      budget
    );
    if (!shelledOuterRaw) continue;
    const shelledOuter = scope.track(shelledOuterRaw);

    const absT = Math.abs(effectiveOffset);
    const outNorm = getTrueOutwardNormal(oc, coreSolid, candOpen, scope);
    const origArea = candInfo.area;

    const bndP = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(pocketSolid, bndP, false);
    const pMin = scope.track(bndP.CornerMin());
    const pMax = scope.track(bndP.CornerMax());
    const normDepthSpan =
      Math.abs(outNorm[0]) * (pMax.X() - pMin.X()) +
      Math.abs(outNorm[1]) * (pMax.Y() - pMin.Y()) +
      Math.abs(outNorm[2]) * (pMax.Z() - pMin.Z());
    const pocketExtent = Math.max(absT * 2, normDepthSpan);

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
        const w: TopoDS_Wire = scope.track(oc.TopoDS.Wire_1(scope.track(expW.Current())));
        const mkFace = scope.track(new oc.BRepBuilderAPI_MakeFace_15(w, true));
        let fOff = scope.track(mkFace.Face());
        const fOffProps = computeFaceAreaAndCentroid(oc, fOff, scope);
        if (fOffProps.area > origArea + 1e-2) {
          // 校正 BRepOffsetAPI_MakeOffset_2 在帶 TopLoc_Location 平面上可能產生的法向位移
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

    if (isBudgetExhausted(budget)) return null;
    const mkClip = createConfiguredBooleanOp(oc, 'COMMON', rawBoss, outerSolid, undefined, scope);
    if (!mkClip.IsDone()) continue;
    const clippedBoss = scope.track(mkClip.Shape());

    if (isBudgetExhausted(budget)) return null;
    const mkFuseBoss = createConfiguredBooleanOp(oc, 'FUSE', shelledOuter, clippedBoss, undefined, scope);
    if (!mkFuseBoss.IsDone()) continue;
    const withBoss = scope.track(mkFuseBoss.Shape());

    // 建立上下兩端皆突出至少 1.5 mm 之局部有限貫穿切除工具體，嚴格限制沿法向深度避免在凹型/L 型實體誤穿對向壁面
    const overshoot = Math.max(1.5, absT * 0.5);
    const backVec = scope.track(
      new oc.gp_Vec_4(-outNorm[0] * overshoot, -outNorm[1] * overshoot, -outNorm[2] * overshoot)
    );
    const backTrsf = scope.track(new oc.gp_Trsf_1());
    backTrsf.SetTranslation_1(backVec);
    const mkShift = scope.track(new oc.BRepBuilderAPI_Transform_2(candOpen, backTrsf, true));
    const shiftedOpenFace = scope.track(mkShift.Shape());

    const cutSpan = Math.max(pocketExtent, absT) + overshoot * 2;
    const cutVec = scope.track(
      new oc.gp_Vec_4(outNorm[0] * cutSpan, outNorm[1] * cutSpan, outNorm[2] * cutSpan)
    );
    const mkThroughCutter = scope.track(
      new oc.BRepPrimAPI_MakePrism_1(shiftedOpenFace, cutVec, false, true)
    );
    mkThroughCutter.Build();
    if (!mkThroughCutter.IsDone()) continue;
    const throughCutter = scope.track(mkThroughCutter.Shape());

    if (isBudgetExhausted(budget)) return null;
    const mkFinalCut = createConfiguredBooleanOp(oc, 'CUT', withBoss, throughCutter, undefined, scope);
    if (!mkFinalCut.IsDone()) continue;
    const cutRaw = scope.track(mkFinalCut.Shape());
    const combined = unifySameDomain(oc, cutRaw, scope, true, true, false);
    if (combined !== cutRaw) {
      scope.track(combined);
    }

    if (isShapeValid(oc, combined, scope) && countUniqueSolids(oc, combined, scope) === 1) {
      const gateB = verifyFallbackShellGeometry(
        oc,
        coreSolid,
        combined,
        openFaces,
        effectiveOffset,
        undefined,
        scope
      );
      if (gateB.ok) {
        scope.untrack(combined);
        return combined;
      }
    }
  }
  return null;
}

/**
 * 偵測在向內偏移時會因半徑收斂至小於壁厚而自我反轉的小半徑凸圓角曲面 (CYLINDER / CONE / TORUS)
 */