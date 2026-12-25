/**
 * 2N 邊 MakeFilling 補丁與 2N 四邊形放射降級曲面建構器
 * File: FreeWebCad/src/workers/cad/operations/setbackFillet/setbackPatchBuilder.ts
 */

import {
  TopoDS_Face,
  TopoDS_Edge,
  Handle_Geom_BSplineCurve,
} from '../../../../types/occ';
import type {
  SetbackPatchContinuity,
} from '../../../../types/features';
import { OCCTScope } from '../../OCCTScope';
import {
  type SetbackCenterGuideResult,
  type VertexCornerConvexity,
  addVec,
  scaleVec,
  dotVec,
  vecDist,
  normalizeVec,
} from './setbackValidation';
import { buildBSplineEdge3D } from './setbackFaceAndStripSplitter';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import { type Deletable, type SetbackPatchStrategy, copyShapeClean, getEdgeEndpointsAndLength } from './setbackValidation';
import { collectFacesOfShape, computeFaceOutwardNormalAtPoint, buildTrimmedEdgePortion } from './setbackFaceAndStripSplitter';
import type { MultiPatchContinuityEntry, PatchInternalSeamItem } from './setbackUVAndBridge';

export interface QuadRadialFallbackOptions {
  continuity?: SetbackPatchContinuity;
  previewMode?: boolean;
  cornerConvexity?: VertexCornerConvexity;
  anisotropie?: boolean;
}

export interface QuadRadialFallbackResult {
  faces: TopoDS_Face[];
  strategy: SetbackPatchStrategy;
  quadConstraints: MultiPatchContinuityEntry[];
  internalSeams: PatchInternalSeamItem[];
}

export function build2NSetbackFillingPatch(
  oc: OpenCascadeInstance,
  orderedItems: ReadonlyArray<{
    edge: TopoDS_Edge;
    supportFace: TopoDS_Face;
  }>,
  centerGuide: SetbackCenterGuideResult,
  continuity: SetbackPatchContinuity,
  anisotropie: boolean,
  previewMode: boolean,
  scope: OCCTScope,
  refinementLevel: 0 | 1 | 2 = 0,
  useCenterPointOverride?: boolean
): { patchFace: TopoDS_Face; strategy: SetbackPatchStrategy } {
  if (orderedItems.length < 3) {
    throw new Error('build2NSetbackFillingPatch: 邊界至少需要 3 條連續邊線。');
  }
  if (typeof oc.BRepOffsetAPI_MakeFilling !== 'function' || !oc.BRepBuilderAPI_MakeFace_9) {
    throw new Error('build2NSetbackFillingPatch: 缺乏 BRepOffsetAPI_MakeFilling 或 MakeFace_9。');
  }

  const inner = new OCCTScope();
  try {
    // 計算嚴格正交平面作為 LoadInitSurface 初值基底
    let maxSpan = 10;
    const bnd = inner.track(new oc.Bnd_Box_1());
    for (const item of orderedItems) oc.BRepBndLib.Add(item.edge, bnd, false);
    const cMin = inner.track(bnd.CornerMin());
    const cMax = inner.track(bnd.CornerMax());
    const halfDiag =
      0.5 *
      Math.hypot(cMax.X() - cMin.X(), cMax.Y() - cMin.Y(), cMax.Z() - cMin.Z());
    maxSpan = Math.max(3, halfDiag * 1.15);

    const gpO = inner.track(
      new oc.gp_Pnt_3(
        centerGuide.boundaryCentroid.x,
        centerGuide.boundaryCentroid.y,
        centerGuide.boundaryCentroid.z
      )
    );
    const gpN = inner.track(
      new oc.gp_Dir_4(
        centerGuide.averageNormal.x,
        centerGuide.averageNormal.y,
        centerGuide.averageNormal.z
      )
    );
    const pln = inner.track(new oc.gp_Pln_3(gpO, gpN));
    const mkInitFace = inner.track(
      new oc.BRepBuilderAPI_MakeFace_9(pln, -maxSpan, maxSpan, -maxSpan, maxSpan)
    );
    if (!mkInitFace.IsDone()) {
      throw new Error('build2NSetbackFillingPatch: 建立 MakeFilling 初值平面失敗。');
    }
    const initPlaneFace = inner.track(mkInitFace.Face());

    const MakeFilling = oc.BRepOffsetAPI_MakeFilling;
    if (typeof MakeFilling !== 'function') {
      throw new Error('build2NSetbackFillingPatch: 缺乏 BRepOffsetAPI_MakeFilling。');
    }

    const runFillingAttempt = (useG2: boolean): TopoDS_Face => {
      const attemptScope = new OCCTScope();
      try {
        const deg = previewMode
          ? 3
          : refinementLevel === 2
          ? 5
          : useG2 || refinementLevel === 1
          ? 4
          : 3;
        const nbPts = previewMode ? 10 : refinementLevel === 2 ? 31 : refinementLevel === 1 ? 25 : 21;
        const nbIter = previewMode
          ? 1
          : refinementLevel === 2
          ? 6
          : refinementLevel === 1
          ? 5
          : useG2
          ? 3
          : 4;
        const tolAng = previewMode
          ? 1e-2
          : refinementLevel === 2
          ? 5e-4
          : refinementLevel === 1
          ? 5e-4
          : 5e-3;
        const tolCurv =
          useG2 && !previewMode
            ? 0.05
            : refinementLevel === 2
            ? 0.01
            : refinementLevel === 1
            ? 0.02
            : 0.1;
        const maxDeg = refinementLevel === 2 ? 10 : refinementLevel === 1 ? 8 : 8;
        const maxSeg = refinementLevel === 2 ? 16 : refinementLevel === 1 ? 12 : 9;

        const mf = attemptScope.track(
          new MakeFilling(
            deg,
            nbPts,
            nbIter,
            anisotropie,
            1e-4,
            1e-4,
            tolAng,
            tolCurv,
            maxDeg,
            maxSeg
          )
        );
        if (typeof mf.LoadInitSurface === 'function') {
          mf.LoadInitSurface(initPlaneFace);
        }

        const geomAbs = oc.GeomAbs_Shape;
        const orderEnum =
          useG2 && !previewMode
            ? (geomAbs?.GeomAbs_G2 ?? geomAbs?.GeomAbs_G1 ?? 1)
            : (geomAbs?.GeomAbs_G1 ?? 1);

        for (const item of orderedItems) {
          mf.Add_2(item.edge, item.supportFace, orderEnum, true);
        }
        const applyCenter = useCenterPointOverride ?? centerGuide.useCenterPoint;
        if (applyCenter) {
          const gpC = attemptScope.track(
            new oc.gp_Pnt_3(
              centerGuide.centerPoint.x,
              centerGuide.centerPoint.y,
              centerGuide.centerPoint.z
            )
          );
          mf.Add_4(gpC);
        }

        mf.Build();
        if (!mf.IsDone()) {
          throw new Error('MakeFilling::Build() 未收斂。');
        }
        const resShape = attemptScope.track(mf.Shape());
        const faces = collectFacesOfShape(oc, resShape, attemptScope);
        if (faces.length === 0) {
          throw new Error('MakeFilling 結果不含任何面片。');
        }
        let face = faces[0];
        const patchN = computeFaceOutwardNormalAtPoint(
          oc,
          face,
          centerGuide.centerPoint,
          attemptScope
        );
        if (dotVec(patchN, centerGuide.averageNormal) < 0 && typeof face.Reversed === 'function') {
          face = attemptScope.track(oc.TopoDS.Face_1(attemptScope.track(face.Reversed())));
        }
        const cleanCopy = scope.track(
          oc.TopoDS.Face_1(
            copyShapeClean(oc, face, typeof oc.BRepBuilderAPI_Copy_2 === 'function', attemptScope)
          )
        );
        if (cleanCopy.IsNull()) {
          throw new Error('MakeFilling 複製結果面片為空。');
        }
        return cleanCopy;
      } finally {
        attemptScope.dispose();
      }
    };

    const tryG2 = continuity === 'G2' && !previewMode;
    if (tryG2) {
      try {
        const g2Face = runFillingAttempt(true);
        return {
          patchFace: g2Face,
          strategy: 'VARIATIONAL_2N_G2',
        };
      } catch {
        // G2 單片嘗試失敗後釋放失敗中間體，再改試 G1；若呼叫端要求嚴格連續性將由驗收閘門攔截
      }
    }

    const g1Face = runFillingAttempt(false);
    return {
      patchFace: g1Face,
      strategy: 'VARIATIONAL_2N_G1',
    };
  } finally {
    inner.dispose();
  }
}

export function buildQuadRadialFallbackPatches(
  oc: OpenCascadeInstance,
  orderedItems: ReadonlyArray<{
    edge: TopoDS_Edge;
    supportFace: TopoDS_Face;
  }>,
  centerPt: Vector3D,
  averageNormal: Vector3D,
  scope: OCCTScope,
  options?: QuadRadialFallbackOptions
): QuadRadialFallbackResult {
  const m = orderedItems.length; // 2N edges
  if (m < 3) {
    throw new Error('buildQuadRadialFallbackPatches: 邊界至少需要 3 條連續邊線。');
  }
  const requestedCont: SetbackPatchContinuity = options?.continuity ?? 'G1';
  const previewMode = Boolean(options?.previewMode);
  const anisotropie = Boolean(options?.anisotropie);
  const useG2 = requestedCont === 'G2' && !previewMode;
  const geomAbs = oc.GeomAbs_Shape;
  const boundaryOrder = useG2
    ? (geomAbs?.GeomAbs_G2 ?? geomAbs?.GeomAbs_G1 ?? 1)
    : (geomAbs?.GeomAbs_G1 ?? 1);
  const c0Order = geomAbs?.GeomAbs_C0 ?? 0;
  const g1Order = geomAbs?.GeomAbs_G1 ?? 1;

  const inner = new OCCTScope();
  try {
    const edgeMetas = orderedItems.map((it) => ({
      ...it,
      ...getEdgeEndpointsAndLength(oc, it.edge, inner),
    }));

    // 以幾何首尾順接各邊取得外圍 2N 個角點與 2N 個中點
    const cornerPts: Vector3D[] = [];
    const endPts: Vector3D[] = [];
    const midPts: Vector3D[] = [];
    const halfEdges: Array<{ first: TopoDS_Edge; second: TopoDS_Edge; support: TopoDS_Face }> = [];

    for (let k = 0; k < m; k++) {
      const cur = edgeMetas[k];
      const next = edgeMetas[(k + 1) % m];
      const shareEndWithNext =
        Math.min(vecDist(cur.end, next.start), vecDist(cur.end, next.end)) <=
        Math.min(vecDist(cur.start, next.start), vecDist(cur.start, next.end));
      const p0 = shareEndWithNext ? cur.start : cur.end;
      const p1 = shareEndWithNext ? cur.end : cur.start;
      cornerPts.push(p0);
      endPts.push(p1);
      midPts.push(cur.midpoint);
      halfEdges.push({
        first: buildTrimmedEdgePortion(oc, cur.edge, p0, cur.midpoint, inner),
        second: buildTrimmedEdgePortion(oc, cur.edge, cur.midpoint, p1, inner),
        support: cur.supportFace,
      });
    }

    // 驗證外環首尾拓撲連續性
    for (let k = 0; k < m; k++) {
      const gap = vecDist(endPts[k], cornerPts[(k + 1) % m]);
      if (gap > 0.25) {
        throw new Error(
          `buildQuadRadialFallbackPatches: 外邊界迴路在第 ${k} -> ${(k + 1) % m} 段不連續（間隙=${gap.toFixed(4)} mm）。`
        );
      }
    }

    // 共用 2N 條由 midPts[k] -> centerPt 之徑向輻條，確保相鄰四邊形精確共邊無縫
    const sharedSpokes: TopoDS_Edge[] = midPts.map((mp) =>
      buildBSplineEdge3D(oc, [mp, centerPt], inner)
    );

    const hasCopy2 = typeof oc.BRepBuilderAPI_Copy_2 === 'function';
    const rawQuads: TopoDS_Face[] = [];
    let usedCoonsFallback = false;

    for (let k = 0; k < m; k++) {
      const prev = (k - 1 + m) % m;
      const spokePrev = sharedSpokes[prev];
      const spokeCur = sharedSpokes[k];
      const eB = halfEdges[prev].second;
      const eC = halfEdges[k].first;
      const quadCentroid = scaleVec(
        addVec(addVec(centerPt, midPts[prev]), addVec(cornerPts[k], midPts[k])),
        0.25
      );

      // 依相鄰兩外邊局部外法向平均決定該四邊形朝向（避免混合鞍角誤翻）
      const nPrev = computeFaceOutwardNormalAtPoint(oc, halfEdges[prev].support, midPts[prev], inner);
      const nCur = computeFaceOutwardNormalAtPoint(oc, halfEdges[k].support, midPts[k], inner);
      const localAvgRaw = addVec(nPrev, nCur);
      const localAvgLen = Math.hypot(localAvgRaw.x, localAvgRaw.y, localAvgRaw.z);
      const expectedQuadNormal =
        localAvgLen > 0.15 ? normalizeVec(localAvgRaw) : normalizeVec(averageNormal);

      let quadFace: TopoDS_Face | null = null;
      if (typeof oc.BRepOffsetAPI_MakeFilling === 'function') {
        const quadAttempt = new OCCTScope();
        try {
          const deg = useG2 ? 4 : 3;
          const nbPts = previewMode ? 10 : 15;
          const nbIter = previewMode ? 1 : useG2 ? 3 : 2;
          const tolAng = previewMode ? 1e-2 : useG2 ? 2e-3 : 5e-3;
          const tolCurv = useG2 ? 0.05 : 0.1;
          const mf = quadAttempt.track(
            new oc.BRepOffsetAPI_MakeFilling(
              deg,
              nbPts,
              nbIter,
              anisotropie,
              1e-4,
              1e-4,
              tolAng,
              tolCurv,
              8,
              9
            )
          );
          // 優先嘗試與前一片四邊形保持 G1 切向連續，否則退回共邊 C0 約束
          if (k > 0) {
            try {
              mf.Add_2(spokePrev, rawQuads[k - 1], g1Order, true);
            } catch {
              mf.Add_1(spokePrev, c0Order, true);
            }
          } else {
            mf.Add_1(spokePrev, c0Order, true);
          }

          // 嚴格套用指定連續性於兩條外邊界（嚴禁靜默降級為 C0 矇混）
          mf.Add_2(eB, halfEdges[prev].support, boundaryOrder, true);
          mf.Add_2(eC, halfEdges[k].support, boundaryOrder, true);
          mf.Add_1(spokeCur, c0Order, true);
          mf.Build();
          if (mf.IsDone()) {
            const fs = collectFacesOfShape(oc, quadAttempt.track(mf.Shape()), quadAttempt);
            if (fs.length > 0) {
              quadFace = inner.track(
                oc.TopoDS.Face_1(copyShapeClean(oc, fs[0], hasCopy2, quadAttempt))
              );
            }
          }
        } catch {
          quadFace = null;
        } finally {
          quadAttempt.dispose();
        }
      }

      if (
        !quadFace &&
        !useG2 &&
        typeof oc.GeomFill_BSplineCurves_1 === 'function' &&
        typeof oc.BRepBuilderAPI_MakeFace_8 === 'function'
      ) {
        const coonsScope = new OCCTScope();
        try {
          usedCoonsFallback = true;
          const sampleEdgePts = (edge: TopoDS_Edge, fromPt: Vector3D, toPt: Vector3D): Vector3D[] => {
            const ad = coonsScope.track(new oc.BRepAdaptor_Curve_2(edge));
            const u0 = ad.FirstParameter();
            const u1 = ad.LastParameter();
            const p0 = coonsScope.track(ad.Value(u0));
            const forward =
              vecDist({ x: p0.X(), y: p0.Y(), z: p0.Z() }, fromPt) <=
              vecDist({ x: p0.X(), y: p0.Y(), z: p0.Z() }, toPt);
            const out: Vector3D[] = [];
            for (let i = 0; i <= 8; i++) {
              const frac = forward ? i / 8 : 1 - i / 8;
              const p = coonsScope.track(ad.Value(u0 + (u1 - u0) * frac));
              out.push({ x: p.X(), y: p.Y(), z: p.Z() });
            }
            out[0] = fromPt;
            out[out.length - 1] = toPt;
            return out;
          };
          const ptsList = [
            [centerPt, midPts[prev]],
            sampleEdgePts(eB, midPts[prev], cornerPts[k]),
            sampleEdgePts(eC, cornerPts[k], midPts[k]),
            [midPts[k], centerPt],
          ];
          const handles: Handle_Geom_BSplineCurve[] = ptsList.map((pts) => {
            const arr = coonsScope.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
            for (let i = 0; i < pts.length; i++) {
              arr.SetValue(i + 1, coonsScope.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z)));
            }
            const fit = coonsScope.track(
              new oc.GeomAPI_PointsToBSpline_2(arr, 1, 5, oc.GeomAbs_Shape?.GeomAbs_C2 ?? 2, 1e-4)
            );
            const h = coonsScope.track(fit.Curve() as unknown as Deletable);
            return h as unknown as Handle_Geom_BSplineCurve;
          });
          const gf = coonsScope.track(new oc.GeomFill_BSplineCurves_1());
          gf.Init_1(
            handles[0],
            handles[1],
            handles[2],
            handles[3],
            oc.GeomFill_FillingStyle?.GeomFill_StretchStyle ?? 0
          );
          const surfW = gf.Surface();
          if (typeof surfW.delete === 'function') coonsScope.track(surfW as unknown as Deletable);
          const hSurf = coonsScope.track(new oc.Handle_Geom_Surface_2(surfW.get()));
          const mkF = coonsScope.track(new oc.BRepBuilderAPI_MakeFace_8(hSurf, 1e-6));
          if (mkF.IsDone()) {
            const f = coonsScope.track(mkF.Face());
            quadFace = inner.track(oc.TopoDS.Face_1(copyShapeClean(oc, f, hasCopy2, coonsScope)));
          }
        } finally {
          coonsScope.dispose();
        }
      }

      if (!quadFace || quadFace.IsNull()) {
        throw new Error(
          `buildQuadRadialFallbackPatches: 第 ${k + 1} 塊四邊形放射補丁建構失敗（要求連續性=${requestedCont}）。`
        );
      }
      const qN = computeFaceOutwardNormalAtPoint(oc, quadFace, quadCentroid, inner);
      if (dotVec(qN, expectedQuadNormal) < 0 && typeof quadFace.Reversed === 'function') {
        quadFace = inner.track(oc.TopoDS.Face_1(inner.track(quadFace.Reversed())));
      }
      rawQuads.push(quadFace);
    }

    // 僅於所有 2N 塊四邊分片全數建構成功後，才將最終幾何所有權移交呼叫端 scope
    const finalFaces: TopoDS_Face[] = [];
    const quadConstraints: MultiPatchContinuityEntry[] = [];
    const internalSeams: PatchInternalSeamItem[] = [];

    for (const qf of rawQuads) {
      inner.transferOwnership(qf, scope);
      finalFaces.push(qf);
    }
    for (let k = 0; k < m; k++) {
      const prev = (k - 1 + m) % m;
      const eB = halfEdges[prev].second;
      const eC = halfEdges[k].first;
      inner.transferOwnership(eB, scope);
      inner.transferOwnership(eC, scope);
      quadConstraints.push({
        patchFace: finalFaces[k],
        constraints: [
          { edge: eB, supportFace: halfEdges[prev].support },
          { edge: eC, supportFace: halfEdges[k].support },
        ],
      });
      const spoke = sharedSpokes[k];
      inner.transferOwnership(spoke, scope);
      internalSeams.push({
        edge: spoke,
        faceA: finalFaces[k],
        faceB: finalFaces[(k + 1) % m],
      });
    }

    return {
      faces: finalFaces,
      strategy: usedCoonsFallback ? 'QUAD_RADIAL_COONS_FALLBACK' : 'QUAD_RADIAL_FILLING',
      quadConstraints,
      internalSeams,
    };
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 11. 主入口：七階段圓角頂點縮進混合重建引擎 (makeSetbackFillet)
// ============================================================================
