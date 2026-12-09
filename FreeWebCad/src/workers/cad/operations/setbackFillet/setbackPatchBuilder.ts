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
  addVec,
  scaleVec,
  dotVec,
  vecDist,
} from './setbackValidation';
import { buildBSplineEdge3D } from './setbackFaceAndStripSplitter';
import type { OpenCascadeInstance } from '../../../../types/occ';
import type { Vector3D } from '../../../../types/math';
import { type Deletable, type SetbackPatchStrategy, copyShapeClean, getEdgeEndpointsAndLength } from './setbackValidation';
import { collectFacesOfShape, computeFaceOutwardNormalAtPoint, buildTrimmedEdgePortion } from './setbackFaceAndStripSplitter';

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
  forceRefinedDeg4 = false
): { patchFace: TopoDS_Face; strategy: SetbackPatchStrategy } {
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
    maxSpan = Math.max(
      10,
      Math.hypot(cMax.X() - cMin.X(), cMax.Y() - cMin.Y(), cMax.Z() - cMin.Z()) * 1.5
    );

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
    const initPlaneFace = inner.track(
      new oc.BRepBuilderAPI_MakeFace_9(pln, -maxSpan, maxSpan, -maxSpan, maxSpan).Face()
    );

    const MakeFilling = oc.BRepOffsetAPI_MakeFilling;
    if (typeof MakeFilling !== 'function') {
      throw new Error('build2NSetbackFillingPatch: 缺乏 BRepOffsetAPI_MakeFilling。');
    }

    const runFillingAttempt = (useG2: boolean): TopoDS_Face => {
      const deg = previewMode ? 3 : useG2 || forceRefinedDeg4 ? 4 : 3;
      const nbPts = previewMode ? 10 : forceRefinedDeg4 ? 25 : 21;
      const nbIter = previewMode ? 1 : forceRefinedDeg4 ? 5 : useG2 ? 3 : 4;
      const tolAng = previewMode ? 1e-2 : forceRefinedDeg4 ? 1e-3 : 5e-3;
      const tolCurv = useG2 && !previewMode ? 0.05 : forceRefinedDeg4 ? 0.02 : 0.1;

      const mf = inner.track(
        new MakeFilling(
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
      if (centerGuide.useCenterPoint) {
        const gpC = inner.track(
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
      const resShape = inner.track(mf.Shape());
      const faces = collectFacesOfShape(oc, resShape, inner);
      if (faces.length === 0) {
        throw new Error('MakeFilling 結果不含任何面片。');
      }
      let face = faces[0];
      const patchN = computeFaceOutwardNormalAtPoint(
        oc,
        face,
        centerGuide.centerPoint,
        inner
      );
      if (dotVec(patchN, centerGuide.averageNormal) < 0 && typeof face.Reversed === 'function') {
        face = inner.track(oc.TopoDS.Face_1(inner.track(face.Reversed())));
      }
      return face;
    };

    const tryG2 = continuity === 'G2' && !previewMode;
    if (tryG2) {
      try {
        const g2Face = runFillingAttempt(true);
        return {
          patchFace: scope.track(
            oc.TopoDS.Face_1(
              copyShapeClean(oc, g2Face, typeof oc.BRepBuilderAPI_Copy_2 === 'function', inner)
            )
          ),
          strategy: 'VARIATIONAL_2N_G2',
        };
      } catch {
        // G2 失敗自動降級為 G1
      }
    }

    const g1Face = runFillingAttempt(false);
    return {
      patchFace: scope.track(
        oc.TopoDS.Face_1(
          copyShapeClean(oc, g1Face, typeof oc.BRepBuilderAPI_Copy_2 === 'function', inner)
        )
      ),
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
  scope: OCCTScope
): { faces: TopoDS_Face[]; strategy: SetbackPatchStrategy } {
  const inner = new OCCTScope();
  try {
    const m = orderedItems.length; // 2N edges
    const edgeMetas = orderedItems.map((it) => ({
      ...it,
      ...getEdgeEndpointsAndLength(oc, it.edge, inner),
    }));

    // 以幾何首尾順接各邊取得外圍 2N 個角點與 2N 個中點，並與 centerPt 連線形成 2N 條徑向輻條
    const cornerPts: Vector3D[] = [];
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
      midPts.push(cur.midpoint);
      halfEdges.push({
        first: buildTrimmedEdgePortion(oc, cur.edge, p0, cur.midpoint, inner),
        second: buildTrimmedEdgePortion(oc, cur.edge, cur.midpoint, p1, inner),
        support: cur.supportFace,
      });
    }

    // 對每個奇數/偶數中點組 2N 條由 cornerPts[k] -> centerPt 之徑向弧線
    const spokeEdges: TopoDS_Edge[] = cornerPts.map((cp) => {
      const midSpoke = addVec(
        scaleVec(addVec(cp, centerPt), 0.5),
        scaleVec(averageNormal, 0.05 * vecDist(cp, centerPt))
      );
      return buildBSplineEdge3D(oc, [cp, midSpoke, centerPt], inner);
    });

    const faces: TopoDS_Face[] = [];
    let usedCoonsFallback = false;

    for (let k = 0; k < m; k++) {
      const prev = (k - 1 + m) % m;
      // 第 k 個四邊形邊界：[centerPt -> cornerPts[k], cornerPts[k] -> midPts[k], midPts[k] -> prev?...]
      // 每個四邊形繞行四邊：[spokeEdges[k] (cp_k->center), spokeEdges[(k+1)%m] (cp_{k+1}->center), halfEdges[k].second, halfEdges[k].first]
      // 為精確對齊 2N 放射四邊形 (center -> corner_k, corner_k -> mid_k, mid_k -> corner_{k+1}, corner_{k+1} -> center):
      // 改取沿中點 midPts[k] 分裂：四邊形 Q_k = [spoke_from_mid_{prev}, half_prev.second, half_k.first, spoke_from_mid_k]
      // 這裡為每個角點 k 建立四邊形：
      // eA = spoke from midPts[prev] to centerPt
      // eB = halfEdges[prev].second (midPts[prev] -> cornerPts[k])
      // eC = halfEdges[k].first (cornerPts[k] -> midPts[k])
      // eD = spoke from midPts[k] to centerPt
      void spokeEdges;
      const spokePrev = buildBSplineEdge3D(oc, [centerPt, midPts[prev]], inner);
      const spokeCur = buildBSplineEdge3D(oc, [midPts[k], centerPt], inner);
      const eB = halfEdges[prev].second;
      const eC = halfEdges[k].first;

      let quadFace: TopoDS_Face | null = null;
      if (typeof oc.BRepOffsetAPI_MakeFilling === 'function') {
        try {
          const mf = inner.track(
            new oc.BRepOffsetAPI_MakeFilling(3, 10, 2, false, 1e-4, 1e-4, 0.02, 0.1, 8, 9)
          );
          const g1 = oc.GeomAbs_Shape?.GeomAbs_G1 ?? 1;
          const c0 = oc.GeomAbs_Shape?.GeomAbs_C0 ?? 0;
          mf.Add_1(spokePrev, c0, true);
          try {
            mf.Add_2(eB, halfEdges[prev].support, g1, true);
          } catch {
            mf.Add_1(eB, c0, true);
          }
          try {
            mf.Add_2(eC, halfEdges[k].support, g1, true);
          } catch {
            mf.Add_1(eC, c0, true);
          }
          mf.Add_1(spokeCur, c0, true);
          mf.Build();
          if (mf.IsDone()) {
            const fs = collectFacesOfShape(oc, inner.track(mf.Shape()), inner);
            if (fs.length > 0) quadFace = fs[0];
          }
        } catch {
          quadFace = null;
        }
      }

      if (!quadFace && typeof oc.GeomFill_BSplineCurves_1 === 'function' && typeof oc.BRepBuilderAPI_MakeFace_8 === 'function') {
        usedCoonsFallback = true;
        const sampleEdgePts = (edge: TopoDS_Edge, fromPt: Vector3D, toPt: Vector3D): Vector3D[] => {
          const ad = inner.track(new oc.BRepAdaptor_Curve_2(edge));
          const u0 = ad.FirstParameter();
          const u1 = ad.LastParameter();
          const p0 = inner.track(ad.Value(u0));
          const forward =
            vecDist({ x: p0.X(), y: p0.Y(), z: p0.Z() }, fromPt) <=
            vecDist({ x: p0.X(), y: p0.Y(), z: p0.Z() }, toPt);
          const out: Vector3D[] = [];
          for (let i = 0; i <= 8; i++) {
            const frac = forward ? i / 8 : 1 - i / 8;
            const p = inner.track(ad.Value(u0 + (u1 - u0) * frac));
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
          const arr = inner.track(new oc.TColgp_Array1OfPnt_2(1, pts.length));
          for (let i = 0; i < pts.length; i++) {
            arr.SetValue(i + 1, inner.track(new oc.gp_Pnt_3(pts[i].x, pts[i].y, pts[i].z)));
          }
          const fit = inner.track(
            new oc.GeomAPI_PointsToBSpline_2(arr, 1, 5, oc.GeomAbs_Shape?.GeomAbs_C2 ?? 2, 1e-4)
          );
          const h = inner.track(fit.Curve() as unknown as Deletable);
          return h as unknown as Handle_Geom_BSplineCurve;
        });
        const gf = inner.track(new oc.GeomFill_BSplineCurves_1());
        gf.Init_1(
          handles[0],
          handles[1],
          handles[2],
          handles[3],
          oc.GeomFill_FillingStyle?.GeomFill_StretchStyle ?? 0
        );
        const surfW = gf.Surface();
        if (typeof surfW.delete === 'function') inner.track(surfW as unknown as Deletable);
        const hSurf = inner.track(new oc.Handle_Geom_Surface_2(surfW.get()));
        const mkF = inner.track(new oc.BRepBuilderAPI_MakeFace_8(hSurf, 1e-6));
        if (mkF.IsDone()) quadFace = inner.track(mkF.Face());
      }

      if (!quadFace) {
        throw new Error(`buildQuadRadialFallbackPatches: 第 ${k + 1} 塊四邊形放射補丁建構失敗。`);
      }
      const qN = computeFaceOutwardNormalAtPoint(oc, quadFace, centerPt, inner);
      if (dotVec(qN, averageNormal) < 0 && typeof quadFace.Reversed === 'function') {
        quadFace = inner.track(oc.TopoDS.Face_1(inner.track(quadFace.Reversed())));
      }
      faces.push(
        scope.track(
          oc.TopoDS.Face_1(
            copyShapeClean(oc, quadFace, typeof oc.BRepBuilderAPI_Copy_2 === 'function', inner)
          )
        )
      );
    }

    return {
      faces,
      strategy: usedCoonsFallback ? 'QUAD_RADIAL_COONS_FALLBACK' : 'QUAD_RADIAL_FILLING',
    };
  } finally {
    inner.dispose();
  }
}

// ============================================================================
// 11. 主入口：七階段圓角頂點縮進混合重建引擎 (makeSetbackFillet)
// ============================================================================
