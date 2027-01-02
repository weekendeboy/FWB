import { getOcctEnumToken, OcctEnumToken } from '../occtCompat';
/**
 * OpenCASCADE 雙向自由曲面與消失角尖點混合圓角重建引擎
 * File: FreeWebCad/src/workers/cad/operations/filletHybridRecovery.ts
 *
 * Task 3.70 (Pillar 3):
 * 當原生 BRepFilletAPI_MakeFillet 在同一連續 G1 邊線迴圈上同時遭遇解析邊與
 * BSpline 自由曲面 / 零二面角奇異尖點 (Vanishing-Angle Cusp) 而發散時，
 * 執行 4 階段通用 B-Rep 分治與滾球曲面 (ComputedSurface) 縫合重建：
 * 1. Stage A — 規則/自由曲面邊分類，縫合開放規則子殼層執行原生圓角 (mkReg)。
 * 2. Stage B — 橫向切分橋接面產生局部半實體，擷取奇異條帶之 ComputedSurface (mkSing)。
 * 3. Stage C — 結合 mkReg 橋接圓角面與 singFilletFaces 串接導軌，裁切未變形支撐面，
 *              並將 G1 相切分裂之 BSpline 支撐面以 BRepOffsetAPI_MakeFilling 合併為單一曲面。
 * 4. Stage D — 水密縫合、實體重建、法向翻正與 ShapeFix / XSAlgo STEP 退化極邊癒合驗證。
 *
 * 嚴格遵守 GEMINI.md 鐵律一、二、三：
 * - 零硬編碼題目座標或特定面數
 * - 嚴格模式，零 any
 * - 100% 透過內部 OCCTScope 釋放所有暫存 C++ 實例
 */

import {
  OpenCascadeInstance,
  TopoDS_Shape,
  TopoDS_Edge,
  TopoDS_Face,
} from '../../../types/occ';
import { Vector3D } from '../../../types/math';
import { OCCTScope } from '../OCCTScope';
import { isKernelProfilerEnabled, recordCacheEvent } from '../profiler';
import { measureMaxVertexEdgeTolerance } from './booleanOps';
import {
  getActiveImmutableSolidMetricsCache,
  measureSignedVolumeAndCentroid,
} from './booleanOps/booleanTypesAndConfig';
import {
  collectFaces,
  collectSolids,
  computeSolidCentroid,
} from './makeSurfaceOps';
import {
  type EdgeGeometrySummary,
  type RailSample,
  type OrientedRail,
  type ToTrimSupportEntry,
  vecScale,
  vecDist,
  collectUniqueEdges,
  summarizeEdge,
  measureFaceAreaAndCentroid,
  measureFaceAbsArea,
  measurePointToShapeDist,
  createProgressIndicator,
  healShapeWithShapeFix,
  healViaStepRoundTrip,
  healFilletedSolidIfInvalid,
  buildBladeFaceFromSamples,
  extractIsoRailSamples,
  consolidateSmoothSplitBSplineFaces,
  tryPreconditionedNativeFillet,
  sanitizeFilletTolerance,
  removeDegenerateZeroAreaFilletFaces,
  isImmutableShapeBrepValid,
} from './filletRecovery/filletShapeHealer';
import {
  assembleSolidsFromClosedShells,
  collectUniqueShellsFromShape,
  combineSolidsIntoShape,
} from './shellAssembly';

import { runHybridFilletStageAB } from './filletRecovery/filletHybridStageAB';
export {
  healFilletedSolidIfInvalid,
  tryPreconditionedNativeFillet,
  sanitizeFilletTolerance,
  removeDegenerateZeroAreaFilletFaces,
};

export function tryHybridFilletRecovery(
  oc: OpenCascadeInstance,
  baseShape: TopoDS_Shape,
  activeEdges: TopoDS_Edge[],
  radius: number,
  scope: OCCTScope
): TopoDS_Shape | null {
  void scope;
  if (
    activeEdges.length < 2 ||
    typeof oc.BRepBuilderAPI_Sewing !== 'function' ||
    typeof oc.BRepAlgoAPI_Splitter_1 !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeSolid_3 !== 'function' ||
    typeof oc.BRepBuilderAPI_MakeFace_8 !== 'function' ||
    typeof oc.GeomFill_BSplineCurves_1 !== 'function' ||
    typeof oc.BRepExtrema_DistShapeShape_2 !== 'function'
  ) {
    return null;
  }

  const bsplineVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface);
  const bezierVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_BezierSurface);
  const offsetVal = getOcctEnumToken(oc.GeomAbs_SurfaceType.GeomAbs_OffsetSurface);
  const freeformSet = new Set<OcctEnumToken>();
  if (bsplineVal !== undefined) freeformSet.add(bsplineVal);
  if (bezierVal !== undefined) freeformSet.add(bezierVal);
  if (offsetVal !== undefined) freeformSet.add(offsetVal);

  const internalScope = new OCCTScope();
  try {
    // 0. 取得底體基礎體積並對有輕微容差缺陷的實體進行前置癒合
    const activeCache = getActiveImmutableSolidMetricsCache();
    const cachedBase = activeCache?.get(baseShape);
    let baseMass: number;
    let measuredBase: { signedVolume: number; centroid?: Vector3D } | null = null;
    if (cachedBase && cachedBase.signedVolume !== undefined && Number.isFinite(cachedBase.signedVolume)) {
      if (isKernelProfilerEnabled()) {
        recordCacheEvent('solidMassCache', true);
      }
      baseMass = cachedBase.signedVolume;
    } else if (cachedBase && Number.isFinite(cachedBase.volume) && cachedBase.volume > 0) {
      if (isKernelProfilerEnabled()) {
        recordCacheEvent('solidMassCache', true);
      }
      baseMass = cachedBase.volume;
    } else {
      if (activeCache && isKernelProfilerEnabled()) {
        recordCacheEvent('solidMassCache', false);
      }
      measuredBase = measureSignedVolumeAndCentroid(oc, baseShape, internalScope);
      baseMass = measuredBase
        ? measuredBase.signedVolume
        : computeSolidCentroid(oc, baseShape, internalScope).mass;
    }
    if (!Number.isFinite(baseMass) || baseMass <= 1e-6) {
      return null;
    }
    const baseSolidCount = collectSolids(oc, baseShape, internalScope).length;

    let workShape = baseShape;
    let workEdges = activeEdges;
    const baseBrepValid = isImmutableShapeBrepValid(oc, baseShape, internalScope, false);
    if (baseBrepValid) {
      if (activeCache) {
        activeCache.set(oc, baseShape, {
          ...(measuredBase && Number.isFinite(measuredBase.signedVolume)
            ? {
                signedVolume: measuredBase.signedVolume,
                volume: Math.abs(measuredBase.signedVolume),
                centroid: measuredBase.centroid,
              }
            : {}),
          brepValid: true,
        });
      }
    } else {
      const healed = healShapeWithShapeFix(oc, baseShape, internalScope);
      if (healed !== baseShape) {
        const healedEdges = collectUniqueEdges(oc, healed, internalScope).map((e) =>
          summarizeEdge(oc, e, internalScope)
        );
        const mapped: TopoDS_Edge[] = [];
        for (const srcEdge of activeEdges) {
          const sInfo = summarizeEdge(oc, srcEdge, internalScope);
          let best: EdgeGeometrySummary | null = null;
          let bestDist = 2e-2;
          for (const cand of healedEdges) {
            if (Math.abs(cand.length - sInfo.length) > 5e-2) continue;
            const d = vecDist(cand.mid, sInfo.mid);
            if (d < bestDist) {
              bestDist = d;
              best = cand;
            }
          }
          if (best) mapped.push(best.edge);
        }
        if (mapped.length === activeEdges.length) {
          workShape = healed;
          workEdges = mapped;
        }
      }
    }

    const abRes = runHybridFilletStageAB(oc, workShape, workEdges, radius, freeformSet, internalScope);
    if (!abRes) return null;
    const { baseFaces, faceSurfTypes, edgeOnBaseFace, exclFaceIdx, bridgeFaceIdx, singTargetEdges, bridgeRegEdges, regFilletedShape, singFilletFaces } = abRes;

    // ---- Stage C: 分離橋接圓角面、對齊橫向截斷線、裁切未變形支撐面並合併 G1 分裂 BSpline ----
    const regOutFaces = collectFaces(oc, regFilletedShape, internalScope);
    const bridgeFilletFacesInReg: TopoDS_Face[] = [];
    const otherFacesInReg: TopoDS_Face[] = [];

    for (const rf of regOutFaces) {
      const ad = internalScope.track(new oc.BRepAdaptor_Surface_2(rf, true));
      const rt = getOcctEnumToken(ad.GetType());
      const { centroid } = measureFaceAreaAndCentroid(oc, rf, internalScope);

      let dToBridgeReg = Infinity;
      for (const be of bridgeRegEdges) {
        const d = measurePointToShapeDist(oc, centroid, be.edge, internalScope);
        if (d < dToBridgeReg) dToBridgeReg = d;
      }

      if (bsplineVal !== undefined && rt === bsplineVal && dToBridgeReg < 2.2 * radius) {
        bridgeFilletFacesInReg.push(rf);
        continue;
      }

      // mkReg 會在缺少自由曲面鄰面的橋接面上外插直切，捨棄此變形橋接副本並改用未裁切原始橋接面
      const isModifiedBridgeSupport = bridgeFaceIdx.some(
        (bi) =>
          faceSurfTypes[bi] === rt &&
          measurePointToShapeDist(oc, centroid, baseFaces[bi], internalScope) < 1e-3
      );
      if (isModifiedBridgeSupport) {
        continue;
      }

      otherFacesInReg.push(rf);
    }

    const toTrimEntries: ToTrimSupportEntry[] = [
      ...[...exclFaceIdx].map((fi) => ({
        face: baseFaces[fi],
        isExclBsp: bsplineVal !== undefined && faceSurfTypes[fi] === bsplineVal,
        removedEdges: singTargetEdges.filter((se) => edgeOnBaseFace(se.edge, fi)),
      })),
      ...bridgeFaceIdx.map((fi) => ({
        face: baseFaces[fi],
        isExclBsp: false,
        removedEdges: [
          ...singTargetEdges.filter((se) => edgeOnBaseFace(se.edge, fi)),
          ...bridgeRegEdges.filter((re) => edgeOnBaseFace(re.edge, fi)),
        ],
      })),
    ];

    const railMatchTol = Math.max(0.25, 0.2 * radius);
    const sampleCountPerRail = 28;
    const probeIndices = [4, 9, 14, 19, 23];
    const allRails: OrientedRail[] = [];
    const singCrossArcs: RailSample[][] = [];

    const addRailsAndCrossFromFillet = (ff: TopoDS_Face, collectCross: boolean): boolean => {
      const ad = internalScope.track(new oc.BRepAdaptor_Surface_2(ff, true));
      if (
        typeof ad.FirstUParameter !== 'function' ||
        typeof ad.LastUParameter !== 'function' ||
        typeof ad.FirstVParameter !== 'function' ||
        typeof ad.LastVParameter !== 'function' ||
        typeof ad.Value !== 'function' ||
        typeof ad.D1 !== 'function'
      ) {
        return false;
      }
      const u1 = ad.FirstUParameter();
      const u2 = ad.LastUParameter();
      const v1 = ad.FirstVParameter();
      const v2 = ad.LastVParameter();
      const uMid = 0.5 * (u1 + u2);
      const vMid = 0.5 * (v1 + v2);

      const toVec = (pt: ReturnType<typeof ad.Value>): Vector3D => ({
        x: pt.X(),
        y: pt.Y(),
        z: pt.Z(),
      });
      const pU1 = toVec(internalScope.track(ad.Value(u1, vMid)));
      const pU2 = toVec(internalScope.track(ad.Value(u2, vMid)));
      const pV1 = toVec(internalScope.track(ad.Value(uMid, v1)));
      const pV2 = toVec(internalScope.track(ad.Value(uMid, v2)));

      const closestSupport = (pt: Vector3D): { idx: number; dist: number } => {
        let bestIdx = -1;
        let bestDist = Infinity;
        for (let si = 0; si < toTrimEntries.length; si++) {
          const d = measurePointToShapeDist(oc, pt, toTrimEntries[si].face, internalScope);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = si;
          }
        }
        return { idx: bestIdx, dist: bestDist };
      };

      const sU1 = closestSupport(pU1);
      const sU2 = closestSupport(pU2);
      const sV1 = closestSupport(pV1);
      const sV2 = closestSupport(pV2);

      let uIsCross = vecDist(pU1, pU2) < vecDist(pV1, pV2);
      const uDiffSupports =
        sU1.idx >= 0 &&
        sU2.idx >= 0 &&
        sU1.idx !== sU2.idx &&
        sU1.dist < railMatchTol * 2 &&
        sU2.dist < railMatchTol * 2;
      const vDiffSupports =
        sV1.idx >= 0 &&
        sV2.idx >= 0 &&
        sV1.idx !== sV2.idx &&
        sV1.dist < railMatchTol * 2 &&
        sV2.dist < railMatchTol * 2;
      if (uDiffSupports && !vDiffSupports) uIsCross = true;
      else if (vDiffSupports && !uDiffSupports) uIsCross = false;

      const crossRange: [number, number] = uIsCross ? [u1, u2] : [v1, v2];
      const spineMin = uIsCross ? v1 : u1;
      const spineMax = uIsCross ? v2 : u2;
      const crossSpan = crossRange[1] - crossRange[0];
      const spineSpan = spineMax - spineMin;

      for (let side = 0; side < 2; side++) {
        const crossVal = crossRange[side];
        const fallbackCross =
          side === 0 ? crossVal + 0.05 * crossSpan : crossVal - 0.05 * crossSpan;
        const rawSamples = extractIsoRailSamples(
          oc,
          ad,
          uIsCross,
          crossVal,
          spineMin,
          spineMax,
          fallbackCross,
          sampleCountPerRail,
          internalScope
        );

        let bestSi = -1;
        let bestAvg3 = railMatchTol;
        for (let si = 0; si < toTrimEntries.length; si++) {
          const dists = probeIndices
            .map((pi) =>
              measurePointToShapeDist(oc, rawSamples[pi].p, toTrimEntries[si].face, internalScope)
            )
            .sort((a, b) => a - b);
          const avg3 = (dists[0] + dists[1] + dists[2]) / 3;
          if (avg3 < bestAvg3) {
            bestAvg3 = avg3;
            bestSi = si;
          }
        }
        if (bestSi >= 0) {
          allRails.push({
            samples: rawSamples,
            supportFaceIndex: bestSi,
          });
        }
      }

      if (collectCross) {
        for (let end = 0; end < 2; end++) {
          const spineEnd = end === 0 ? spineMin : spineMax;
          const fallbackSpine =
            end === 0 ? spineMin + 0.05 * spineSpan : spineMax - 0.05 * spineSpan;
          const crossSamples = extractIsoRailSamples(
            oc,
            ad,
            !uIsCross,
            spineEnd,
            crossRange[0],
            crossRange[1],
            fallbackSpine,
            16,
            internalScope
          );
          singCrossArcs.push(crossSamples);
        }
      }
      return true;
    };

    for (const ff of singFilletFaces) {
      if (!addRailsAndCrossFromFillet(ff, true)) {
        return null;
      }
    }

    // 修剪 mkReg 橋接圓角面在交接端之微突外插段，並匯入其在橋接面上之導軌
    const trimmedBridgeFilletFaces: TopoDS_Face[] = [];
    for (const bff of bridgeFilletFacesInReg) {
      let bestCrossArc: RailSample[] | null = null;
      let bestCrossDist = Math.max(0.5, 0.25 * radius);
      for (const ca of singCrossArcs) {
        const midCross = ca[Math.floor(ca.length / 2)].p;
        const d = measurePointToShapeDist(oc, midCross, bff, internalScope);
        if (d < bestCrossDist) {
          bestCrossDist = d;
          bestCrossArc = ca;
        }
      }

      let finalBff = bff;
      if (bestCrossArc) {
        const crossBlade = buildBladeFaceFromSamples(
          oc,
          bestCrossArc,
          Math.max(0.8, 0.4 * radius),
          Math.max(1.2, 0.6 * radius),
          internalScope
        );
        if (crossBlade) {
          const spBff = internalScope.track(new oc.BRepAlgoAPI_Splitter_1());
          const argBff = internalScope.track(new oc.TopTools_ListOfShape_1());
          argBff.Append_1(bff);
          const toolCross = internalScope.track(new oc.TopTools_ListOfShape_1());
          toolCross.Append_1(crossBlade);
          spBff.SetArguments(argBff);
          spBff.SetTools(toolCross);
          spBff.Build();
          if (spBff.IsDone()) {
            const pcs = collectFaces(oc, internalScope.track(spBff.Shape()), internalScope);
            if (pcs.length >= 2) {
              const pcsWithArea = pcs.map((face) => ({
                face,
                area: measureFaceAbsArea(oc, face, internalScope),
              }));
              pcsWithArea.sort((a, b) => b.area - a.area);
              finalBff = pcsWithArea[0].face;
            }
          }
        }
      }

      trimmedBridgeFilletFaces.push(finalBff);
      addRailsAndCrossFromFillet(finalBff, false);
    }

    // 逐支撐面串接相鄰導軌並建構法向切刀面裁切
    const joinTol = Math.max(0.5, 0.25 * radius);
    const bladeHalfWidth = Math.max(1.5, 0.75 * radius);
    const trimmedExclBspFaces: TopoDS_Face[] = [];
    const trimmedOtherFaces: TopoDS_Face[] = [];

    for (let si = 0; si < toTrimEntries.length; si++) {
      const entry = toTrimEntries[si];
      const railsOnFace = allRails.filter((r) => r.supportFaceIndex === si);
      if (railsOnFace.length === 0) {
        if (entry.isExclBsp) trimmedExclBspFaces.push(entry.face);
        else trimmedOtherFaces.push(entry.face);
        continue;
      }

      const used = new Array<boolean>(railsOnFace.length).fill(false);
      const chains: RailSample[][] = [];
      for (let i = 0; i < railsOnFace.length; i++) {
        if (used[i]) continue;
        used[i] = true;
        let seq: RailSample[] = [...railsOnFace[i].samples];
        let grew = true;
        while (grew) {
          grew = false;
          for (let j = 0; j < railsOnFace.length; j++) {
            if (used[j]) continue;
            const cand = railsOnFace[j].samples;
            const head = seq[0].p;
            const tail = seq[seq.length - 1].p;
            const cHead = cand[0].p;
            const cTail = cand[cand.length - 1].p;

            const alignChainNormals = (base: RailSample, adding: RailSample[]): RailSample[] => {
              const first = adding[0].n;
              if (base.n.x * first.x + base.n.y * first.y + base.n.z * first.z < 0) {
                return adding.map((s) => ({ p: s.p, n: vecScale(s.n, -1) }));
              }
              return adding;
            };

            if (vecDist(tail, cHead) < joinTol) {
              const aligned = alignChainNormals(seq[seq.length - 1], cand.slice(1));
              seq = [...seq, ...aligned];
              used[j] = true;
              grew = true;
            } else if (vecDist(tail, cTail) < joinTol) {
              const rev = [...cand].reverse();
              const aligned = alignChainNormals(seq[seq.length - 1], rev.slice(1));
              seq = [...seq, ...aligned];
              used[j] = true;
              grew = true;
            } else if (vecDist(head, cTail) < joinTol) {
              const aligned = alignChainNormals(seq[0], cand.slice(0, -1));
              seq = [...aligned, ...seq];
              used[j] = true;
              grew = true;
            } else if (vecDist(head, cHead) < joinTol) {
              const rev = [...cand].reverse();
              const aligned = alignChainNormals(seq[0], rev.slice(0, -1));
              seq = [...aligned, ...seq];
              used[j] = true;
              grew = true;
            }
          }
        }
        chains.push(seq);
      }

      if (entry.removedEdges.length === 0) {
        if (entry.isExclBsp) trimmedExclBspFaces.push(entry.face);
        else trimmedOtherFaces.push(entry.face);
        continue;
      }

      let trimmedResultForFace: TopoDS_Face[] | null = null;
      const extAttempts = [Math.max(1.2, 0.6 * radius), Math.max(2.0, 1.1 * radius)];

      for (const extLen of extAttempts) {
        const bladesForFace: TopoDS_Face[] = [];
        let bladeFailed = false;

        for (const chain of chains) {
          const bladeFace = buildBladeFaceFromSamples(
            oc,
            chain,
            extLen,
            bladeHalfWidth,
            internalScope
          );
          if (!bladeFace) {
            bladeFailed = true;
            break;
          }
          bladesForFace.push(bladeFace);
        }

        if (bladeFailed || bladesForFace.length === 0) continue;

        const spFace = internalScope.track(new oc.BRepAlgoAPI_Splitter_1());
        const argF = internalScope.track(new oc.TopTools_ListOfShape_1());
        argF.Append_1(entry.face);
        const toolB = internalScope.track(new oc.TopTools_ListOfShape_1());
        for (const bf of bladesForFace) toolB.Append_1(bf);
        spFace.SetArguments(argF);
        spFace.SetTools(toolB);
        spFace.Build();
        if (!spFace.IsDone()) continue;

        const pieces = collectFaces(oc, internalScope.track(spFace.Shape()), internalScope);
        if (pieces.length < 2) continue;

        const stripTouchTol = Math.min(8e-2, 0.05 * radius);
        const survived: TopoDS_Face[] = [];
        for (const piece of pieces) {
          const touchesRemovedEdgeMid = entry.removedEdges.some(
            (re) => measurePointToShapeDist(oc, re.mid, piece, internalScope) < stripTouchTol
          );
          if (!touchesRemovedEdgeMid) {
            const area = measureFaceAbsArea(oc, piece, internalScope, 1e-4);
            if (area > 1e-4) {
              survived.push(piece);
            }
          }
        }

        if (survived.length > 0 && survived.length < pieces.length) {
          trimmedResultForFace = survived;
          break;
        }
      }

      if (!trimmedResultForFace) {
        return null;
      }
      if (entry.isExclBsp) {
        trimmedExclBspFaces.push(...trimmedResultForFace);
      } else {
        trimmedOtherFaces.push(...trimmedResultForFace);
      }
    }

    // 合併因上游週期接縫分裂且內部呈 G1/G2 連續的自由曲面支撐面
    const consolidatedExclBspFaces = consolidateSmoothSplitBSplineFaces(
      oc,
      trimmedExclBspFaces,
      internalScope
    );

    // ---- Stage D: 水密縫合、實體重建與 ShapeFix / XSAlgo STEP 退化極邊癒合 ----
    const sewTolerances = [1e-3, 5e-3, 1.5e-2, 3e-2, 6e-2, 1e-1];
    for (const tol of sewTolerances) {
      const progD = createProgressIndicator(oc, internalScope);
      const sewer = internalScope.track(new oc.BRepBuilderAPI_Sewing(tol, true, true, true, false));
      for (const f of otherFacesInReg) sewer.Add(f);
      for (const f of trimmedBridgeFilletFaces) sewer.Add(f);
      for (const f of trimmedOtherFaces) sewer.Add(f);
      for (const f of consolidatedExclBspFaces) sewer.Add(f);
      for (const f of singFilletFaces) sewer.Add(f);
      sewer.Perform(progD);

      if (sewer.NbFreeEdges() !== 0) {
        continue;
      }

      const sewed = internalScope.track(sewer.SewedShape());
      if (!sewed || sewed.IsNull()) continue;

      const sewedShells = collectUniqueShellsFromShape(oc, sewed, internalScope);
      if (sewedShells.length === 0) continue;

      const builtSolids = assembleSolidsFromClosedShells(oc, sewedShells, internalScope);
      if (builtSolids.length === 0) continue;
      for (const s of builtSolids) {
        internalScope.track(s);
      }
      const assembled = combineSolidsIntoShape(oc, builtSolids, internalScope);
      if (!assembled || assembled.IsNull()) continue;
      if (assembled !== builtSolids[0]) {
        internalScope.track(assembled);
      }
      const rawSolid = assembled;
      let finalShape = healShapeWithShapeFix(oc, rawSolid, internalScope, tol);

      const postCheck = internalScope.track(new oc.BRepCheck_Analyzer(finalShape, true));
      if (!postCheck.IsValid_1(finalShape)) {
        // 若縫合於零角尖點壓縮極小邊但未自動標記 Degenerated，交由 STEPControl XSAlgo C++ 管線癒合
        const stepHealed = healViaStepRoundTrip(oc, rawSolid, internalScope);
        if (!stepHealed) {
          continue;
        }
        finalShape = stepHealed;
        if (!isImmutableShapeBrepValid(oc, finalShape, internalScope, true)) {
          continue;
        }
      }

      const finalSolids = collectSolids(oc, finalShape, internalScope);
      if (
        finalSolids.length === 0 ||
        (baseSolidCount > 0 && finalSolids.length !== baseSolidCount)
      ) {
        continue;
      }
      const finalMaxTol = measureMaxVertexEdgeTolerance(oc, finalShape);
      if (!Number.isFinite(finalMaxTol) || finalMaxTol > 0.5) {
        continue;
      }
      let solidMass = 0;
      let singleSolidCentroid: Vector3D | undefined;
      for (const s of finalSolids) {
        const measured = measureSignedVolumeAndCentroid(oc, s, internalScope);
        if (measured) {
          solidMass += measured.signedVolume;
          if (finalSolids.length === 1) {
            singleSolidCentroid = measured.centroid;
          }
        } else {
          const stats = computeSolidCentroid(oc, s, internalScope);
          solidMass += stats.mass;
          if (finalSolids.length === 1) {
            singleSolidCentroid = stats.centroid;
          }
        }
      }
      if (
        !Number.isFinite(solidMass) ||
        solidMass <= 1e-6 ||
        Math.abs(solidMass - baseMass) / baseMass > 0.25
      ) {
        continue;
      }

      if (activeCache) {
        activeCache.set(oc, finalShape, {
          signedVolume: solidMass,
          volume: Math.abs(solidMass),
          ...(singleSolidCentroid ? { centroid: singleSolidCentroid } : {}),
          brepValid: true,
        });
      }

      const tolSanitized = sanitizeFilletTolerance(oc, finalShape, internalScope, 0.05);
      if (tolSanitized !== finalShape) {
        const sanValid = isImmutableShapeBrepValid(oc, tolSanitized, internalScope, false);
        const sanSolids = collectSolids(oc, tolSanitized, internalScope);
        let sanMass = 0;
        let sanSingleCentroid: Vector3D | undefined;
        const cachedSan = sanSolids.length === 1 ? activeCache?.get(tolSanitized) : undefined;
        if (
          cachedSan &&
          cachedSan.signedVolume !== undefined &&
          Number.isFinite(cachedSan.signedVolume)
        ) {
          if (isKernelProfilerEnabled()) {
            recordCacheEvent('solidMassCache', true);
          }
          sanMass = cachedSan.signedVolume;
          sanSingleCentroid = cachedSan.centroid;
        } else {
          for (const s of sanSolids) {
            const measured = measureSignedVolumeAndCentroid(oc, s, internalScope);
            if (measured) {
              sanMass += measured.signedVolume;
              if (sanSolids.length === 1) {
                sanSingleCentroid = measured.centroid;
              }
            } else {
              const stats = computeSolidCentroid(oc, s, internalScope);
              sanMass += stats.mass;
              if (sanSolids.length === 1) {
                sanSingleCentroid = stats.centroid;
              }
            }
          }
        }
        if (
          sanValid &&
          sanSolids.length > 0 &&
          Number.isFinite(sanMass) &&
          sanMass > 1e-6 &&
          Math.abs(sanMass - baseMass) / baseMass <= 0.25
        ) {
          if (activeCache) {
            activeCache.set(oc, tolSanitized, {
              signedVolume: sanMass,
              volume: Math.abs(sanMass),
              ...(sanSingleCentroid ? { centroid: sanSingleCentroid } : {}),
              brepValid: true,
            });
          }
          return tolSanitized;
        }
        internalScope.track(tolSanitized);
      }

      internalScope.untrack(finalShape);
      return finalShape;
    }

    return null;
  } catch {
    return null;
  } finally {
    internalScope.dispose();
  }
}
